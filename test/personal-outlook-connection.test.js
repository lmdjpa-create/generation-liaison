const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { createHash, randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createAuthService } = require('../auth');
const { decryptRefreshToken, encryptCalendarSecret } = require('../google-calendar');
const { createPersonalOutlookConnection } = require('../personal-outlook-connection');

let db;
let pool;
const previousKey = process.env.CALENDAR_TOKEN_ENCRYPTION_KEY;

before(async () => {
  process.env.CALENDAR_TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);
  db = new PGlite();
  await db.waitReady;
  pool = {
    async query(sql, params) {
      if (!params && sql.includes(';')) {
        const results = await db.exec(sql);
        return results[results.length - 1];
      }
      return db.query(sql, params);
    },
    async connect() { return { query: this.query.bind(this), release() {} }; }
  };
  await createAuthService(pool).ensureSchema();
});

after(async () => {
  await db.close();
  if (previousKey === undefined) delete process.env.CALENDAR_TOKEN_ENCRYPTION_KEY;
  else process.env.CALENDAR_TOKEN_ENCRYPTION_KEY = previousKey;
});

async function fixture() {
  const userId = randomUUID();
  const profile = randomUUID();
  const sessionHash = createHash('sha256').update(randomUUID()).digest('hex');
  await pool.query(`INSERT INTO senior_profiles (id, name) VALUES ($1, 'Alice')`, [profile]);
  await pool.query(`INSERT INTO app_users (id, senior_id, name, email, role, password_salt, password_hash)
    VALUES ($1, $2, 'Alice', $3, 'senior', $4, $5)`,
  [userId, profile, `${userId}@example.test`, '0'.repeat(32), '0'.repeat(128)]);
  await pool.query(`INSERT INTO app_sessions (token_hash, user_id, expires_at)
    VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 hour')`, [sessionHash, userId]);
  let duringExchange = async () => {};
  let homeAccountId = 'outlook-account';
  let exchangeCalls = 0;
  const oauth = {
    async begin({ state, saveAttemptSecrets }) {
      await saveAttemptSecrets({ verifier: 'v'.repeat(43), nonce: 'nonce-example' });
      return { authorizationUrl: `https://login.example.test/?state=${state}` };
    },
    async complete({ verifier, nonce, saveCredentials }) {
      exchangeCalls++;
      assert.equal(verifier, 'v'.repeat(43));
      assert.equal(nonce, 'nonce-example');
      await duringExchange();
      await saveCredentials({ homeAccountId, serializedCache: '{"refresh":"private-token"}' });
    }
  };
  const service = createPersonalOutlookConnection({ pool, oauth });
  const begin = async () => {
    const result = await service.begin({ userId, sessionHash, consent: true });
    return new URL(result.authorizationUrl).searchParams.get('state');
  };
  return {
    userId, sessionHash, service, begin,
    setDuringExchange(value) { duringExchange = value; },
    setHomeAccountId(value) { homeAccountId = value; },
    getExchangeCalls() { return exchangeCalls; }
  };
}

test('Outlook attempts require consent and a live session and store encrypted secrets', async () => {
  const f = await fixture();
  await assert.rejects(f.service.begin({ userId: f.userId, sessionHash: f.sessionHash, consent: false }),
    error => error.status === 400);
  await assert.rejects(f.service.begin({ userId: randomUUID(), sessionHash: f.sessionHash, consent: true }),
    error => error.status === 401);
  const state = await f.begin();
  const result = await pool.query(`SELECT state_hash, encrypted_secrets FROM app_personal_outlook_oauth_states
    WHERE owner_user_id = $1`, [f.userId]);
  assert.equal(result.rows.length, 1);
  assert.notEqual(result.rows[0].state_hash, state);
  assert.equal(result.rows[0].encrypted_secrets.includes('nonce-example'), false);
  assert.equal(result.rows[0].encrypted_secrets.includes('v'.repeat(43)), false);
  const protectedSecrets = JSON.parse(decryptRefreshToken(result.rows[0].encrypted_secrets));
  assert.equal(protectedSecrets.stateHash, result.rows[0].state_hash);
  assert.equal(protectedSecrets.userId, f.userId);
  assert.equal(protectedSecrets.sessionHash, f.sessionHash);
});

test('Outlook callback is session-bound, one-use and encrypts the account cache', async () => {
  const f = await fixture();
  const other = await fixture();
  const state = await f.begin();
  await assert.rejects(other.service.complete({ userId: other.userId, sessionHash: other.sessionHash, state, code: 'code' }),
    error => error.status === 409);
  assert.equal(other.getExchangeCalls(), 0);
  assert.deepEqual(await f.service.complete({ userId: f.userId, sessionHash: f.sessionHash, state, code: 'code' }),
    { userId: f.userId });
  await assert.rejects(f.service.complete({ userId: f.userId, sessionHash: f.sessionHash, state, code: 'code' }),
    error => error.status === 409);
  const { rows } = await pool.query(`SELECT home_account_id, encrypted_cache FROM app_personal_outlook_connections
    WHERE owner_user_id = $1`, [f.userId]);
  assert.equal(rows[0].home_account_id, 'outlook-account');
  assert.equal(rows[0].encrypted_cache.includes('private-token'), false);
  assert.deepEqual(JSON.parse(decryptRefreshToken(rows[0].encrypted_cache)), {
    kind: 'outlook-cache-v1', userId: f.userId, homeAccountId: 'outlook-account',
    serializedCache: '{"refresh":"private-token"}'
  });
  assert.equal(f.getExchangeCalls(), 1);
});

test('Outlook cache snapshot requires a live eligible session and preserves its encrypted version', async () => {
  const f = await fixture();
  const args = { userId: f.userId, sessionHash: f.sessionHash };
  await assert.rejects(f.service.readCacheSnapshot(args), error => error.status === 401);
  await f.service.complete({ ...args, state: await f.begin(), code: 'code' });
  const { rows } = await pool.query(`SELECT encrypted_cache FROM app_personal_outlook_connections
    WHERE owner_user_id = $1`, [f.userId]);
  const snapshot = await f.service.readCacheSnapshot(args);
  assert.equal(snapshot.homeAccountId, 'outlook-account');
  assert.equal(snapshot.serializedCache, '{"refresh":"private-token"}');
  assert.equal(snapshot.encryptedCache, rows[0].encrypted_cache);
  assert.equal(String(snapshot.connectionGeneration), '0');
  await assert.rejects(f.service.readCacheSnapshot({ ...args, sessionHash: 'invalid' }),
    error => error.status === 401);
  await pool.query(`UPDATE app_sessions SET expires_at = clock_timestamp() WHERE token_hash = $1`, [f.sessionHash]);
  await assert.rejects(f.service.readCacheSnapshot(args), error => error.status === 401);
  await pool.query(`UPDATE app_sessions SET expires_at = clock_timestamp() + INTERVAL '1 hour' WHERE token_hash = $1`,
    [f.sessionHash]);
  await pool.query('UPDATE app_users SET is_active = FALSE WHERE id = $1', [f.userId]);
  await assert.rejects(f.service.readCacheSnapshot(args), error => error.status === 401);
});

test('Outlook cache snapshot rejects substituted or malformed encrypted envelopes', async () => {
  const first = await fixture();
  const second = await fixture();
  const args = { userId: first.userId, sessionHash: first.sessionHash };
  await first.service.complete({ ...args, state: await first.begin(), code: 'code' });
  await second.service.complete({
    userId: second.userId, sessionHash: second.sessionHash, state: await second.begin(), code: 'code'
  });
  const other = await pool.query(`SELECT encrypted_cache FROM app_personal_outlook_connections
    WHERE owner_user_id = $1`, [second.userId]);
  for (const encrypted of [
    other.rows[0].encrypted_cache,
    encryptCalendarSecret(JSON.stringify({
      kind: 'outlook-cache-v1', userId: first.userId, homeAccountId: 'other', serializedCache: '{"cache":1}'
    })),
    encryptCalendarSecret(JSON.stringify({
      kind: 'outlook-cache-v1', userId: first.userId, homeAccountId: 'outlook-account', serializedCache: ''
    })),
    encryptCalendarSecret('sensitive malformed value')
  ]) {
    await pool.query(`UPDATE app_personal_outlook_connections SET encrypted_cache = $2 WHERE owner_user_id = $1`,
      [first.userId, encrypted]);
    await assert.rejects(first.service.readCacheSnapshot(args), error =>
      error.message === 'Le cache de connexion Outlook est invalide.');
  }
});

test('Outlook cache save encrypts the update and rejects a stale snapshot', async () => {
  const f = await fixture();
  const args = { userId: f.userId, sessionHash: f.sessionHash };
  await f.service.complete({ ...args, state: await f.begin(), code: 'code' });
  const snapshot = await f.service.readCacheSnapshot(args);
  const save = serializedCache => f.service.saveCacheSnapshot({ ...args, snapshot, serializedCache });
  assert.deepEqual(await save('{"refresh":"updated-token"}'), { saved: true });
  const updated = await f.service.readCacheSnapshot(args);
  assert.equal(updated.serializedCache, '{"refresh":"updated-token"}');
  assert.notEqual(updated.encryptedCache, snapshot.encryptedCache);
  assert.equal(updated.encryptedCache.includes('updated-token'), false);
  await assert.rejects(save('{"refresh":"stale-token"}'), error => error.status === 409);
  assert.equal((await f.service.readCacheSnapshot(args)).serializedCache, '{"refresh":"updated-token"}');
});

test('Outlook cache save rejects disconnected, reconnected, expired and ineligible sessions', async () => {
  for (const action of ['disconnect', 'reconnect', 'logout', 'expiry', 'ineligible']) {
    const f = await fixture();
    const args = { userId: f.userId, sessionHash: f.sessionHash };
    await f.service.complete({ ...args, state: await f.begin(), code: 'code' });
    const snapshot = await f.service.readCacheSnapshot(args);
    if (action === 'disconnect' || action === 'reconnect') {
      await f.service.disconnect({ ...args, confirmed: true });
      if (action === 'reconnect') await f.service.complete({ ...args, state: await f.begin(), code: 'code' });
    } else if (action === 'logout') {
      await pool.query('DELETE FROM app_sessions WHERE token_hash = $1', [f.sessionHash]);
    } else if (action === 'expiry') {
      await pool.query('UPDATE app_sessions SET expires_at = clock_timestamp() WHERE token_hash = $1', [f.sessionHash]);
    } else {
      await pool.query('UPDATE app_users SET is_active = FALSE WHERE id = $1', [f.userId]);
    }
    await assert.rejects(f.service.saveCacheSnapshot({ ...args, snapshot, serializedCache: '{"refresh":"stale"}' }),
      error => error.status === 409);
    const { rows } = await pool.query('SELECT encrypted_cache FROM app_personal_outlook_connections WHERE owner_user_id = $1',
      [f.userId]);
    if (action === 'disconnect') assert.equal(rows.length, 0);
    else {
      assert.equal(rows.length, 1);
      assert.equal(JSON.parse(decryptRefreshToken(rows[0].encrypted_cache)).serializedCache,
        '{"refresh":"private-token"}');
    }
  }
});

test('Outlook cache save rolls back if the session expires before the update completes', async () => {
  const f = await fixture();
  const args = { userId: f.userId, sessionHash: f.sessionHash };
  await f.service.complete({ ...args, state: await f.begin(), code: 'code' });
  const snapshot = await f.service.readCacheSnapshot(args);
  const wrappedPool = {
    query: pool.query.bind(pool),
    async connect() {
      const client = await pool.connect();
      return {
        async query(sql, params) {
          const result = await client.query(sql, params);
          if (sql.startsWith('UPDATE app_personal_outlook_connections SET encrypted_cache')) {
            await client.query('UPDATE app_sessions SET expires_at = clock_timestamp() WHERE token_hash = $1',
              [f.sessionHash]);
          }
          return result;
        },
        release: client.release.bind(client)
      };
    }
  };
  const service = createPersonalOutlookConnection({ pool: wrappedPool, oauth: {} });
  await assert.rejects(service.saveCacheSnapshot({ ...args, snapshot, serializedCache: '{"refresh":"new"}' }),
    error => error.status === 409);
  assert.equal((await f.service.readCacheSnapshot(args)).serializedCache, snapshot.serializedCache);
});

test('Outlook cache save rejects invalid snapshots and cache values', async () => {
  const f = await fixture();
  const args = { userId: f.userId, sessionHash: f.sessionHash };
  await f.service.complete({ ...args, state: await f.begin(), code: 'code' });
  const snapshot = await f.service.readCacheSnapshot(args);
  for (const invalid of [
    { snapshot: null, serializedCache: 'cache' },
    { snapshot: { ...snapshot, connectionGeneration: '9223372036854775808' }, serializedCache: 'cache' },
    { snapshot: { ...snapshot, connectionGeneration: '-1' }, serializedCache: 'cache' },
    { snapshot: { ...snapshot, encryptedCache: '' }, serializedCache: 'cache' },
    { snapshot, serializedCache: '{}' }
  ]) await assert.rejects(f.service.saveCacheSnapshot({ ...args, ...invalid }), TypeError);
});

test('Outlook cache save propagates database failures and discards a client after an uncertain commit', async () => {
  for (const failAt of ['update', 'commit']) {
    const f = await fixture();
    const args = { userId: f.userId, sessionHash: f.sessionHash };
    await f.service.complete({ ...args, state: await f.begin(), code: 'code' });
    const snapshot = await f.service.readCacheSnapshot(args);
    const failure = new Error('database unavailable');
    let discarded;
    const wrappedPool = {
      async connect() {
        const client = await pool.connect();
        return {
          async query(sql, params) {
            if ((failAt === 'update' && sql.startsWith('UPDATE app_personal_outlook_connections SET encrypted_cache')) ||
                (failAt === 'commit' && sql === 'COMMIT')) throw failure;
            return client.query(sql, params);
          },
          release(value) { discarded = value; client.release(); }
        };
      }
    };
    const service = createPersonalOutlookConnection({ pool: wrappedPool, oauth: {} });
    await assert.rejects(service.saveCacheSnapshot({ ...args, snapshot, serializedCache: '{"refresh":"new"}' }),
      error => error === failure);
    assert.equal(discarded, failAt === 'commit');
    assert.equal((await f.service.readCacheSnapshot(args)).serializedCache, snapshot.serializedCache);
  }
});

test('Outlook rejects expired or swapped attempts before exchanging a code', async () => {
  const first = await fixture();
  const second = await fixture();
  const expired = await first.begin();
  await pool.query(`UPDATE app_personal_outlook_oauth_states SET expires_at = CURRENT_TIMESTAMP
    WHERE owner_user_id = $1`, [first.userId]);
  await assert.rejects(first.service.complete({
    userId: first.userId, sessionHash: first.sessionHash, state: expired, code: 'code'
  }), error => error.status === 409);
  const state = await first.begin();
  await second.begin();
  const secondSecrets = await pool.query(`SELECT encrypted_secrets FROM app_personal_outlook_oauth_states
    WHERE owner_user_id = $1`, [second.userId]);
  await pool.query(`UPDATE app_personal_outlook_oauth_states SET encrypted_secrets = $2
    WHERE owner_user_id = $1`, [first.userId, secondSecrets.rows[0].encrypted_secrets]);
  await assert.rejects(first.service.complete({
    userId: first.userId, sessionHash: first.sessionHash, state, code: 'code'
  }), /demande Outlook enregistrée est invalide/);
  assert.equal(first.getExchangeCalls(), 0);
});

test('Outlook cannot reconnect after disconnect or logout during code exchange', async () => {
  for (const action of ['disconnect', 'logout']) {
    const f = await fixture();
    const state = await f.begin();
    f.setDuringExchange(async () => {
      if (action === 'disconnect') {
        assert.deepEqual(await f.service.disconnect({ userId: f.userId, sessionHash: f.sessionHash, confirmed: true }),
          { disconnected: true, providerAuthorizationRevoked: false });
      } else {
        await pool.query('DELETE FROM app_sessions WHERE token_hash = $1', [f.sessionHash]);
      }
    });
    await assert.rejects(f.service.complete({ userId: f.userId, sessionHash: f.sessionHash, state, code: 'code' }),
      error => error.status === 409);
    assert.equal((await pool.query('SELECT owner_user_id FROM app_personal_outlook_connections WHERE owner_user_id = $1',
      [f.userId])).rows.length, 0);
  }
});

test('Outlook does not replace an existing connection and disconnect preserves local events', async () => {
  const f = await fixture();
  const args = { userId: f.userId, sessionHash: f.sessionHash };
  await f.service.complete({ ...args, state: await f.begin(), code: 'code' });
  f.setHomeAccountId('different-account');
  await assert.rejects(f.service.complete({ ...args, state: await f.begin(), code: 'code' }),
    error => error.status === 409);
  assert.equal((await pool.query('SELECT home_account_id FROM app_personal_outlook_connections WHERE owner_user_id = $1',
    [f.userId])).rows[0].home_account_id, 'outlook-account');
  const eventId = randomUUID();
  await pool.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
    VALUES ($1, $2, 'Privé', '2030-01-01T10:00:00Z', 30)`, [eventId, f.userId]);
  await assert.rejects(f.service.disconnect({ ...args, confirmed: false }), error => error.status === 400);
  await f.service.disconnect({ ...args, confirmed: true });
  assert.equal((await pool.query('SELECT owner_user_id FROM app_personal_outlook_connections WHERE owner_user_id = $1',
    [f.userId])).rows.length, 0);
  assert.equal((await pool.query('SELECT id FROM app_personal_events WHERE id = $1', [eventId])).rows.length, 1);
});

test('account closure removes the Outlook cache and outstanding attempts', async () => {
  const f = await fixture();
  await f.service.complete({ userId: f.userId, sessionHash: f.sessionHash, state: await f.begin(), code: 'code' });
  await f.begin();
  await createAuthService(pool).requestAccountClosure(f.userId, null, {
    actorId: null, adminEmails: new Set(), reason: 'test'
  });
  for (const table of ['app_personal_outlook_connections', 'app_personal_outlook_oauth_states']) {
    assert.equal((await pool.query(`SELECT owner_user_id FROM ${table} WHERE owner_user_id = $1`, [f.userId]))
      .rows.length, 0);
  }
});
