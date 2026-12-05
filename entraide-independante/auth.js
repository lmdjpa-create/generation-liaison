const { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { fail, object, email, password, offset, uuid } = require('./validation');

const derive = promisify(scrypt);
const SESSION_MS = 7 * 86400000;
const CODE_MS = 15 * 60000;
const MAX_PASSWORD_OPERATIONS = 4;
let passwordOperations = 0;
const hashToken = value => createHash('sha256').update(value).digest('hex');

function limitPasswordWork(fn) {
  return async (...args) => {
    if (passwordOperations >= MAX_PASSWORD_OPERATIONS) {
      fail(503, 'authentication_busy', 'Service d’authentification occupé. Réessayez dans un instant.', 1);
    }
    passwordOperations++;
    try {
      return await fn(...args);
    } finally {
      passwordOperations--;
    }
  };
}

async function hashPassword(value) {
  const salt = randomBytes(16).toString('hex');
  const hash = await derive(value, Buffer.from(salt, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  return { salt, hash: hash.toString('hex') };
}

async function verifyPassword(value, row) {
  const actual = await derive(value, Buffer.from(row.password_salt, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(row.password_hash, 'hex');
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

function createAuth(store, { mail = null, requireVerifiedEmail = false } = {}) {
  const { db, now, transaction, rateSecret } = store;
  const pendingMail = new Set();
  const dummy = { password_salt: randomBytes(16).toString('hex'), password_hash: randomBytes(64).toString('hex') };
  function user(row) {
    return { id: row.id, email: row.email, role: row.role,
      identitySource: 'local', accessScope: 'local-exchange-only',
      emailVerified: Boolean(row.email_verified), verificationRequired: requireVerifiedEmail, emailAvailable: Boolean(mail),
      participating: Boolean(db.prepare('SELECT account_id FROM participation WHERE account_id = ?').get(row.id)) };
  }
  function throttle(action, ip, address) {
    const rules = action === 'browse'
      ? [{ value: `browse-ip:${ip}`, max: 120, window: 300000 }]
      : action === 'register'
      ? [{ value: `register-ip:${ip}`, max: 5, window: 3600000 }]
      : action === 'mail-send'
      ? [{ value: `mail-send-ip:${ip}`, max: 12, window: 3600000 },
        { value: `mail-send-email:${address}`, max: 3, window: 3600000 }]
      : action === 'mail-code'
      ? [{ value: `mail-code-ip:${ip}`, max: 20, window: 900000 },
        { value: `mail-code-email:${address}`, max: 10, window: 900000 }]
      : [{ value: `login-ip:${ip}`, max: 20, window: 900000 },
        { value: `login-email:${address}`, max: 10, window: 900000 }];
    transaction(() => {
      store.purge();
      for (const rule of rules) {
        rule.key = hashToken(`${rateSecret}:${rule.value}`);
        const row = db.prepare(
          'SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM auth_attempts WHERE key = ? AND created_at > ?'
        ).get(rule.key, now() - rule.window);
        if (row.count >= rule.max) {
          fail(429, 'rate_limit', 'Trop de tentatives. Réessayez plus tard.',
            Math.max(1, Math.ceil((row.oldest + rule.window - now()) / 1000)));
        }
      }
      for (const rule of rules) db.prepare('INSERT INTO auth_attempts(key, created_at) VALUES (?, ?)').run(rule.key, now());
    });
  }
  function session(row) {
    const token = randomBytes(32).toString('hex');
    const createdAt = new Date(now()).toISOString();
    const expiresAt = new Date(now() + SESSION_MS).toISOString();
    // Limit stolen old sessions without retaining unbounded successful logins.
    db.prepare(`DELETE FROM sessions WHERE token_hash IN (
      SELECT token_hash FROM sessions WHERE account_id = ? ORDER BY created_at DESC LIMIT -1 OFFSET 9
    )`).run(row.id);
    db.prepare('INSERT INTO sessions(token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(hashToken(token), row.id, createdAt, expiresAt);
    return { token, expiresAt, user: user(row) };
  }
  async function register(value, ip) {
    const input = object(value, ['email', 'password']);
    const address = email(input.email);
    const secret = password(input.password);
    throttle('register', ip, address);
    const hashed = await hashPassword(secret);
    return transaction(() => {
      if (db.prepare('SELECT id FROM accounts WHERE email = ?').get(address)) {
        fail(409, 'account_exists', 'Un compte utilise déjà cet email.');
      }
      const row = { id: randomUUID(), email: address, role: 'member' };
      db.prepare(`INSERT INTO accounts(id, email, password_salt, password_hash, role, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(row.id, address, hashed.salt, hashed.hash, row.role, new Date(now()).toISOString());
      return session(row);
    });
  }
  async function login(value, ip) {
    const input = object(value, ['email', 'password']);
    const address = email(input.email);
    const secret = password(input.password);
    throttle('login', ip, address);
    const row = db.prepare('SELECT * FROM accounts WHERE email = ?').get(address);
    const matches = await verifyPassword(secret, row || dummy);
    if (!row || !matches || row.suspended) fail(401, 'invalid_credentials', 'Email ou mot de passe incorrect.');
    return transaction(() => {
      const current = db.prepare('SELECT * FROM accounts WHERE id = ?').get(row.id);
      if (!current || current.suspended || current.password_hash !== row.password_hash) fail(401, 'invalid_credentials', 'Compte indisponible.');
      return session(current);
    });
  }
  function authenticate(header) {
    const match = (header || '').match(/^Bearer ([a-f0-9]{64})$/i);
    if (!match) fail(401, 'authentication_required', 'Connectez-vous à votre compte Entraide.');
    const tokenHash = hashToken(match[1]);
    const row = db.prepare(
      `SELECT a.* FROM accounts a JOIN sessions s ON s.account_id = a.id
       WHERE s.token_hash = ? AND s.expires_at > ? AND a.suspended = 0`).get(tokenHash, new Date(now()).toISOString());
    if (!row) fail(401, 'invalid_session', 'Session expirée ou invalide.');
    return { account: row, tokenHash };
  }
  function logout(tokenHash) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return { loggedOut: true };
  }
  async function changePassword(account, tokenHash, value, ip) {
    const input = object(value, ['currentPassword', 'newPassword']);
    const currentPassword = password(input.currentPassword);
    const newPassword = password(input.newPassword);
    throttle('login', ip, account.email);
    if (!await verifyPassword(currentPassword, account)) {
      fail(401, 'invalid_credentials', 'Mot de passe actuel incorrect.');
    }
    const hashed = await hashPassword(newPassword);
    return transaction(() => {
      const current = db.prepare(`SELECT a.password_hash, a.password_salt FROM accounts a
        JOIN sessions s ON s.account_id = a.id
        WHERE a.id = ? AND s.token_hash = ? AND s.expires_at > ?`)
        .get(account.id, tokenHash, new Date(now()).toISOString());
      if (!current || current.password_hash !== account.password_hash || current.password_salt !== account.password_salt) {
        fail(401, 'invalid_session', 'Session expirée ou invalide.');
      }
      db.prepare('UPDATE accounts SET password_salt = ?, password_hash = ? WHERE id = ?')
        .run(hashed.salt, hashed.hash, account.id);
      db.prepare('DELETE FROM sessions WHERE account_id = ?').run(account.id);
      db.prepare("DELETE FROM email_challenges WHERE account_id = ? AND purpose = 'reset'").run(account.id);
      return { changed: true };
    });
  }
  function requireMail() {
    if (!mail) fail(503, 'mail_unavailable', 'L’envoi d’emails est indisponible pour ce service.');
  }
  function codeValue(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(value)) {
      fail(400, 'invalid_input', 'Code invalide.');
    }
    return value;
  }
  function issueCode(accountId, purpose) {
    const code = randomBytes(32).toString('base64url');
    const codeHash = hashToken(code);
    db.prepare(`INSERT INTO email_challenges(account_id, purpose, code_hash, expires_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(account_id, purpose) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at`)
      .run(accountId, purpose, codeHash, new Date(now() + CODE_MS).toISOString());
    return { code, codeHash };
  }
  async function sendVerification(account, tokenHash, ip) {
    requireMail();
    throttle('mail-send', ip, account.email);
    const challenge = transaction(() => {
      const current = db.prepare(`SELECT a.email_verified FROM accounts a JOIN sessions s ON s.account_id = a.id
        WHERE a.id = ? AND s.token_hash = ? AND s.expires_at > ?`)
        .get(account.id, tokenHash, new Date(now()).toISOString());
      if (!current) fail(401, 'invalid_session', 'Session expirée ou invalide.');
      if (current.email_verified) fail(409, 'already_verified', 'Cet email est déjà vérifié.');
      return issueCode(account.id, 'verify');
    });
    try {
      await mail.sendCode(account.email, 'verify', challenge.code);
    } catch (error) {
      db.prepare("DELETE FROM email_challenges WHERE account_id = ? AND purpose = 'verify' AND code_hash = ?")
        .run(account.id, challenge.codeHash);
      console.error('Échec de l’envoi de vérification email.');
      fail(503, 'mail_unavailable', 'L’envoi de l’email a échoué. Réessayez plus tard.');
    }
    return { sent: true };
  }
  function verifyEmail(account, tokenHash, value, ip) {
    const code = codeValue(object(value, ['code']).code);
    throttle('mail-code', ip, account.email);
    return transaction(() => {
      const current = db.prepare(`SELECT a.* FROM accounts a JOIN sessions s ON s.account_id = a.id
        WHERE a.id = ? AND s.token_hash = ? AND s.expires_at > ?`)
        .get(account.id, tokenHash, new Date(now()).toISOString());
      if (!current) fail(401, 'invalid_session', 'Session expirée ou invalide.');
      const challenge = db.prepare(`SELECT code_hash FROM email_challenges
        WHERE account_id = ? AND purpose = 'verify' AND expires_at > ?`)
        .get(account.id, new Date(now()).toISOString());
      if (!challenge || challenge.code_hash !== hashToken(code)) fail(400, 'invalid_code', 'Code invalide ou expiré.');
      db.prepare('UPDATE accounts SET email_verified = 1 WHERE id = ?').run(account.id);
      db.prepare("DELETE FROM email_challenges WHERE account_id = ? AND purpose = 'verify'").run(account.id);
      current.email_verified = 1;
      return { user: user(current) };
    });
  }
  function requestReset(value, ip) {
    requireMail();
    const address = email(object(value, ['email']).email);
    throttle('mail-send', ip, address);
    const account = db.prepare('SELECT id FROM accounts WHERE email = ? AND email_verified = 1 AND suspended = 0').get(address);
    const challenge = account ? transaction(() => issueCode(account.id, 'reset')) : null;
    const delivery = Promise.resolve().then(async () => {
      if (!challenge) return;
      try {
        await mail.sendCode(address, 'reset', challenge.code);
      } catch (error) {
        db.prepare("DELETE FROM email_challenges WHERE account_id = ? AND purpose = 'reset' AND code_hash = ?")
          .run(account.id, challenge.codeHash);
        console.error('Échec de l’envoi de récupération email.');
      }
    }).catch(error => console.error('Erreur interne de récupération email.', error.code || error.name || 'Error'));
    pendingMail.add(delivery);
    delivery.finally(() => pendingMail.delete(delivery));
    return { accepted: true };
  }
  async function resetPassword(value, ip) {
    const input = object(value, ['email', 'code', 'newPassword']);
    const address = email(input.email);
    const code = codeValue(input.code);
    const newPassword = password(input.newPassword);
    throttle('mail-code', ip, address);
    const hashed = await hashPassword(newPassword);
    return transaction(() => {
      const current = db.prepare(`SELECT a.id FROM accounts a JOIN email_challenges c ON c.account_id = a.id
        WHERE a.email = ? AND a.email_verified = 1 AND a.suspended = 0 AND c.purpose = 'reset'
        AND c.code_hash = ? AND c.expires_at > ?`).get(address, hashToken(code), new Date(now()).toISOString());
      if (!current) fail(400, 'invalid_code', 'Code invalide ou expiré.');
      db.prepare('UPDATE accounts SET password_salt = ?, password_hash = ? WHERE id = ?')
        .run(hashed.salt, hashed.hash, current.id);
      db.prepare('DELETE FROM sessions WHERE account_id = ?').run(current.id);
      db.prepare('DELETE FROM email_challenges WHERE account_id = ?').run(current.id);
      return { changed: true };
    });
  }
  async function remove(account, tokenHash, value, ip) {
    const input = object(value, ['password']);
    const secret = password(input.password);
    throttle('login', ip, account.email);
    if (!await verifyPassword(secret, account)) fail(401, 'invalid_credentials', 'Mot de passe incorrect.');
    return transaction(() => {
      const current = db.prepare(`SELECT a.password_hash FROM accounts a JOIN sessions s ON s.account_id = a.id
        WHERE a.id = ? AND a.suspended = 0 AND s.token_hash = ? AND s.expires_at > ?`)
        .get(account.id, tokenHash, new Date(now()).toISOString());
      if (!current || current.password_hash !== account.password_hash) fail(401, 'invalid_session', 'Compte indisponible.');
      db.prepare('DELETE FROM accounts WHERE id = ?').run(account.id);
      db.prepare('DELETE FROM auth_attempts WHERE key = ?').run(hashToken(`${rateSecret}:login-email:${account.email}`));
      return { deleted: true };
    });
  }
  async function createAdmin(address, secret) {
    address = email(address);
    secret = password(secret);
    const hashed = await hashPassword(secret);
    return transaction(() => {
      if (db.prepare('SELECT id FROM accounts WHERE email = ?').get(address)) {
        fail(409, 'account_exists', 'Compte existant : aucune promotion ou modification automatique.');
      }
      const row = { id: randomUUID(), email: address, role: 'admin' };
      db.prepare(`INSERT INTO accounts(id, email, password_salt, password_hash, role, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(row.id, address, hashed.salt, hashed.hash, row.role, new Date(now()).toISOString());
      return user(row);
    });
  }
  function accounts(search, filter = '') {
    const rows = db.prepare(`SELECT a.id, a.email, a.role, a.created_at, a.suspended,
      EXISTS (SELECT 1 FROM participation p WHERE p.account_id = a.id) AS participating
      FROM accounts a WHERE instr(a.email, ?) > 0
      ORDER BY a.created_at DESC, a.id LIMIT 200 OFFSET ?`).all(filter, offset(search));
    return { accounts: rows.map(row => ({
      id: row.id, email: row.email, role: row.role, createdAt: row.created_at,
      participating: Boolean(row.participating), suspended: Boolean(row.suspended)
    })) };
  }
  function searchAccounts(value) {
    const input = object(value, ['email', 'offset']);
    if (typeof input.email !== 'string' || input.email.length > 254 || /[\u0000-\u001f\u007f]/u.test(input.email) ||
        !Number.isInteger(input.offset) || input.offset < 0 || input.offset > 999999) {
      fail(400, 'invalid_input', 'Recherche de compte invalide.');
    }
    return accounts(new URLSearchParams({ offset: String(input.offset) }), input.email.trim().toLowerCase());
  }
  function moderateAccount(actor, value, input) {
    const id = uuid(value);
    const action = object(input, ['action']).action;
    if (!['suspend', 'reinstate'].includes(action)) fail(400, 'invalid_input', 'Action de compte invalide.');
    return transaction(() => {
      const target = db.prepare('SELECT role, suspended FROM accounts WHERE id = ?').get(id);
      if (!target) fail(404, 'not_found', 'Compte introuvable.');
      if (target.role === 'admin' || id === actor.id) fail(403, 'admin_protected', 'Un compte administrateur ne peut pas être suspendu ici.');
      const suspended = action === 'suspend';
      if (Boolean(target.suspended) === suspended) fail(409, 'invalid_state', 'Le compte est déjà dans cet état.');
      db.prepare('UPDATE accounts SET suspended = ? WHERE id = ?').run(suspended ? 1 : 0, id);
      if (suspended) {
        db.prepare('DELETE FROM sessions WHERE account_id = ?').run(id);
        db.prepare('DELETE FROM email_challenges WHERE account_id = ?').run(id);
        db.prepare("UPDATE listings SET status = 'pending', revision = revision + 1 WHERE owner_id = ?").run(id);
      }
      db.prepare('INSERT INTO account_moderation(id, account_id, actor_id, action, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(randomUUID(), id, actor.id, action, new Date(now()).toISOString());
      return { suspended };
    });
  }
  return { register: limitPasswordWork(register), login: limitPasswordWork(login), authenticate, user, logout,
    changePassword: limitPasswordWork(changePassword), remove: limitPasswordWork(remove), createAdmin: limitPasswordWork(createAdmin),
    sendVerification, verifyEmail, requestReset, resetPassword: limitPasswordWork(resetPassword), drainMail: () => Promise.all([...pendingMail]),
    accounts, searchAccounts, moderateAccount, throttlePublic: ip => throttle('browse', ip) };
}

module.exports = { createAuth };
