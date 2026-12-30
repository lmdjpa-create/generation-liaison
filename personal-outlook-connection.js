const { createHash, randomBytes } = require('node:crypto');
const { AuthError } = require('./auth');
const { eligibleAccount } = require('./personal-google-connection');
const { encryptCalendarSecret, decryptCalendarSecret } = require('./google-calendar');

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const statePattern = /^[A-Za-z0-9_-]{43}$/;
const hashState = state => createHash('sha256').update(state).digest('hex');

function assertSession(userId, sessionHash) {
  if (typeof userId !== 'string' || !uuidPattern.test(userId) ||
      typeof sessionHash !== 'string' || !/^[a-f0-9]{64}$/i.test(sessionHash)) {
    throw new AuthError(401, 'Votre session est invalide.');
  }
}

function createPersonalOutlookConnection({ pool, oauth }) {
  async function readCacheSnapshot({ userId, sessionHash }) {
    assertSession(userId, sessionHash);
    const { rows } = await pool.query(
      `SELECT connection.home_account_id, connection.encrypted_cache, account.personal_outlook_generation
       FROM app_users account
       JOIN app_sessions session ON session.user_id = account.id
       JOIN app_personal_outlook_connections connection ON connection.owner_user_id = account.id
       WHERE account.id = $1 AND session.token_hash = $2
         AND session.expires_at > clock_timestamp() AND ${eligibleAccount}`,
      [userId, sessionHash]
    );
    if (!rows.length) throw new AuthError(401, 'Votre session ou connexion Outlook est indisponible.');
    const connection = rows[0];
    let envelope;
    try {
      envelope = JSON.parse(decryptCalendarSecret(connection.encrypted_cache));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new Error('Le cache de connexion Outlook est invalide.');
    }
    if (!envelope || envelope.kind !== 'outlook-cache-v1' || envelope.userId !== userId ||
        typeof connection.home_account_id !== 'string' || !connection.home_account_id.trim() ||
        envelope.homeAccountId !== connection.home_account_id ||
        typeof envelope.serializedCache !== 'string' || !envelope.serializedCache) {
      throw new Error('Le cache de connexion Outlook est invalide.');
    }
    return {
      homeAccountId: connection.home_account_id,
      serializedCache: envelope.serializedCache,
      encryptedCache: connection.encrypted_cache,
      connectionGeneration: connection.personal_outlook_generation
    };
  }

  async function saveCacheSnapshot({ userId, sessionHash, snapshot, serializedCache }) {
    assertSession(userId, sessionHash);
    const generation = snapshot?.connectionGeneration;
    if (!snapshot || typeof snapshot.homeAccountId !== 'string' || !snapshot.homeAccountId.trim() ||
        typeof snapshot.encryptedCache !== 'string' || !snapshot.encryptedCache ||
        !((typeof generation === 'string' && /^(0|[1-9]\d{0,18})$/.test(generation)) ||
          (typeof generation === 'number' && Number.isSafeInteger(generation) && generation >= 0)) ||
        BigInt(generation) > 9223372036854775807n ||
        typeof serializedCache !== 'string' || !serializedCache || serializedCache === '{}') {
      throw new TypeError('La version et le cache Outlook à enregistrer sont obligatoires.');
    }
    const encrypted = encryptCalendarSecret(JSON.stringify({
      kind: 'outlook-cache-v1', userId, homeAccountId: snapshot.homeAccountId, serializedCache
    }));
    const client = await pool.connect();
    let discard = false;
    let committing = false;
    try {
      await client.query('BEGIN');
      const { rows: locked } = await client.query(
        `SELECT account.id FROM app_users account
         JOIN app_sessions session ON session.user_id = account.id
         WHERE account.id = $1 AND session.token_hash = $2
           AND session.expires_at > clock_timestamp() AND ${eligibleAccount}
           AND account.personal_outlook_generation = $3
         FOR SHARE OF account, session`,
        [userId, sessionHash, String(generation)]
      );
      if (!locked.length) throw new AuthError(409, 'La session ou la connexion Outlook a changé.');
      const { rows: updated } = await client.query(
        `UPDATE app_personal_outlook_connections SET encrypted_cache = $4
         WHERE owner_user_id = $1 AND home_account_id = $2 AND encrypted_cache = $3
         RETURNING owner_user_id`,
        [userId, snapshot.homeAccountId, snapshot.encryptedCache, encrypted]
      );
      if (!updated.length) throw new AuthError(409, 'La connexion Outlook a changé.');
      const { rows: active } = await client.query(
        `SELECT token_hash FROM app_sessions
         WHERE user_id = $1 AND token_hash = $2 AND expires_at > clock_timestamp()`,
        [userId, sessionHash]
      );
      if (!active.length) throw new AuthError(409, 'La session Outlook a expiré.');
      committing = true;
      await client.query('COMMIT');
      return { saved: true };
    } catch (error) {
      discard = committing;
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        discard = true;
        throw new AggregateError([error, rollbackError], 'La sauvegarde Outlook et son annulation ont échoué.');
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async function begin({ userId, sessionHash, consent }) {
    if (consent !== true) throw new AuthError(400, 'Votre accord est nécessaire pour connecter Outlook.');
    assertSession(userId, sessionHash);
    const state = randomBytes(32).toString('base64url');
    const stateHash = hashState(state);
    await pool.query('DELETE FROM app_personal_outlook_oauth_states WHERE expires_at <= clock_timestamp()');
    return oauth.begin({
      state,
      async saveAttemptSecrets({ verifier, nonce }) {
        const encrypted = encryptCalendarSecret(JSON.stringify({
          kind: 'outlook-attempt-v1', userId, sessionHash, stateHash, verifier, nonce
        }));
        const { rows } = await pool.query(
          `INSERT INTO app_personal_outlook_oauth_states
             (state_hash, owner_user_id, session_token_hash, encrypted_secrets, connection_generation, expires_at)
           SELECT $1, account.id, session.token_hash, $4, account.personal_outlook_generation,
                  clock_timestamp() + INTERVAL '10 minutes'
           FROM app_users account JOIN app_sessions session ON session.user_id = account.id
           WHERE account.id = $2 AND session.token_hash = $3
             AND session.expires_at > clock_timestamp() AND ${eligibleAccount}
           FOR SHARE OF account, session RETURNING state_hash`,
          [stateHash, userId, sessionHash, encrypted]
        );
        if (!rows.length) throw new AuthError(401, 'Votre session ou votre compte est indisponible.');
      }
    });
  }

  async function complete({ userId, sessionHash, state, code }) {
    assertSession(userId, sessionHash);
    if (typeof state !== 'string' || !statePattern.test(state) ||
        typeof code !== 'string' || !code.trim() || code.length > 8192) {
      throw new AuthError(400, 'La réponse Outlook est invalide.');
    }
    const stateHash = hashState(state);
    const { rows } = await pool.query(
      `DELETE FROM app_personal_outlook_oauth_states attempt
       USING app_users account, app_sessions session
       WHERE attempt.state_hash = $1 AND attempt.owner_user_id = $2 AND attempt.session_token_hash = $3
         AND attempt.expires_at > clock_timestamp()
         AND account.id = attempt.owner_user_id AND session.user_id = account.id
         AND session.token_hash = attempt.session_token_hash AND session.expires_at > clock_timestamp()
         AND account.personal_outlook_generation = attempt.connection_generation AND ${eligibleAccount}
       RETURNING attempt.encrypted_secrets, attempt.connection_generation, attempt.expires_at`,
      [stateHash, userId, sessionHash]
    );
    if (!rows.length) throw new AuthError(409, 'Cette demande Outlook a expiré ou a déjà été utilisée.');
    const attempt = rows[0];
    const secrets = JSON.parse(decryptCalendarSecret(attempt.encrypted_secrets));
    if (!secrets || secrets.kind !== 'outlook-attempt-v1' || secrets.userId !== userId ||
        secrets.sessionHash !== sessionHash || secrets.stateHash !== stateHash) {
      throw new Error('La demande Outlook enregistrée est invalide.');
    }
    let saved = false;
    await oauth.complete({
      code, verifier: secrets.verifier, nonce: secrets.nonce,
      async saveCredentials({ homeAccountId, serializedCache }) {
        if (typeof homeAccountId !== 'string' || !homeAccountId.trim() ||
            typeof serializedCache !== 'string' || !serializedCache) {
          throw new Error('Le compte Outlook ou son cache est invalide.');
        }
        const encrypted = encryptCalendarSecret(JSON.stringify({
          kind: 'outlook-cache-v1', userId, homeAccountId, serializedCache
        }));
        const { rows: inserted } = await pool.query(
          `INSERT INTO app_personal_outlook_connections (owner_user_id, home_account_id, encrypted_cache)
           SELECT account.id, $4, $5 FROM app_users account
           JOIN app_sessions session ON session.user_id = account.id
           WHERE account.id = $1 AND session.token_hash = $2
             AND session.expires_at > clock_timestamp() AND ${eligibleAccount}
             AND account.personal_outlook_generation = $3 AND $6::timestamptz > clock_timestamp()
           FOR SHARE OF account, session
           ON CONFLICT (owner_user_id) DO NOTHING RETURNING owner_user_id`,
          [userId, sessionHash, attempt.connection_generation, homeAccountId, encrypted, attempt.expires_at]
        );
        if (!inserted.length) throw new AuthError(409, 'La session, la demande ou la connexion Outlook a changé.');
        saved = true;
      }
    });
    if (!saved) throw new Error('La connexion Outlook n’a pas été enregistrée.');
    return { userId };
  }

  async function disconnect({ userId, sessionHash, confirmed }) {
    if (confirmed !== true) throw new AuthError(400, 'Confirmez votre choix avant de continuer.');
    assertSession(userId, sessionHash);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT account.id FROM app_users account
         JOIN app_sessions session ON session.user_id = account.id
         WHERE account.id = $1 AND account.is_active = TRUE AND session.token_hash = $2
           AND session.expires_at > clock_timestamp()
         FOR UPDATE OF account FOR SHARE OF session`,
        [userId, sessionHash]
      );
      if (!rows.length) throw new AuthError(401, 'Votre session ou votre compte est indisponible.');
      await client.query(
        'UPDATE app_users SET personal_outlook_generation = personal_outlook_generation + 1 WHERE id = $1',
        [userId]
      );
      await client.query('DELETE FROM app_personal_outlook_oauth_states WHERE owner_user_id = $1', [userId]);
      await client.query('DELETE FROM app_personal_outlook_connections WHERE owner_user_id = $1', [userId]);
      await client.query('COMMIT');
      return { disconnected: true, providerAuthorizationRevoked: false };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'La déconnexion Outlook et son annulation ont échoué.');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return { begin, complete, disconnect, readCacheSnapshot, saveCacheSnapshot };
}

module.exports = { createPersonalOutlookConnection };
