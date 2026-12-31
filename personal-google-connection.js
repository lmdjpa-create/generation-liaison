const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { AuthError } = require('./auth');

const stateHash = state => createHash('sha256').update(state).digest('hex');
const eligibleAccount = `account.is_active = TRUE
  AND account.role IN ('senior', 'aidant', 'pro')
  AND (account.role <> 'pro' OR account.verification_status = 'approved')
  AND (account.role <> 'aidant' OR account.is_legal_guardian = FALSE
       OR account.guardian_verification_status = 'approved')`;

function createPersonalGoogleConnection({ pool, calendar }) {
  async function currentConnection(userId, sessionHash) {
    const { rows } = await pool.query(
      `SELECT connection.google_subject, connection.refresh_token, account.personal_google_generation
       FROM app_users account
       JOIN app_sessions session ON session.user_id = account.id
       JOIN app_personal_google_connections connection ON connection.owner_user_id = account.id
       WHERE account.id = $1 AND session.token_hash = $2
         AND session.expires_at > CURRENT_TIMESTAMP AND ${eligibleAccount}`,
      [userId, sessionHash]
    );
    if (!rows.length) throw new AuthError(401, 'Votre session ou connexion Google est indisponible.');
    return rows[0];
  }

  async function availableCalendars({ userId, sessionHash }) {
    const connection = await currentConnection(userId, sessionHash);
    const refreshToken = calendar.decryptRefreshToken(connection.refresh_token);
    const accessToken = await calendar.getPersonalAccessToken(refreshToken);
    const calendars = await calendar.listPersonalCalendars(accessToken);
    const current = await currentConnection(userId, sessionHash);
    if (current.google_subject !== connection.google_subject || current.refresh_token !== connection.refresh_token ||
        current.personal_google_generation !== connection.personal_google_generation) {
      throw new AuthError(409, 'La connexion Google a changé. Rechargez la liste des agendas.');
    }
    return { calendars, connection };
  }

  async function listCalendars(options) {
    const { calendars } = await availableCalendars(options);
    return { calendars };
  }

  async function selectCalendar({ userId, sessionHash, calendarId, consent }) {
    if (consent !== true) throw new AuthError(400, 'Votre accord est nécessaire pour choisir cet agenda.');
    if (typeof calendarId !== 'string' || !calendarId.trim()) {
      throw new AuthError(400, 'Choisissez un agenda Google valide.');
    }
    const { calendars, connection } = await availableCalendars({ userId, sessionHash });
    const selected = calendars.find(item => item.id === calendarId);
    if (!selected || !selected.canSync) {
      throw new AuthError(409, 'Cet agenda Google ne permet pas la synchronisation dans les deux sens.');
    }
    const { rows } = await pool.query(
      `INSERT INTO app_personal_google_calendars (owner_user_id, calendar_id, consent_id)
       SELECT account.id, $3, $6 FROM app_users account
       JOIN app_sessions session ON session.user_id = account.id
       JOIN app_personal_google_connections connection ON connection.owner_user_id = account.id
       WHERE account.id = $1 AND session.token_hash = $2
         AND session.expires_at > CURRENT_TIMESTAMP AND ${eligibleAccount}
         AND connection.google_subject = $4 AND connection.refresh_token = $5
         AND account.personal_google_generation = $7
       FOR SHARE OF account, session, connection
       ON CONFLICT (owner_user_id, calendar_id) DO UPDATE
         SET consent_id = EXCLUDED.consent_id, selected_at = CURRENT_TIMESTAMP
       RETURNING calendar_id`,
      [userId, sessionHash, calendarId, connection.google_subject, connection.refresh_token,
        randomUUID(), connection.personal_google_generation]
    );
    if (!rows.length) throw new AuthError(409, 'La session ou la connexion Google a changé.');
    return { calendarId: rows[0].calendar_id };
  }

  async function begin({ userId, sessionHash, consent }) {
    if (consent !== true) throw new AuthError(400, 'Votre accord est nécessaire pour connecter Google.');
    if (typeof sessionHash !== 'string' || !/^[a-f0-9]{64}$/i.test(sessionHash)) {
      throw new AuthError(401, 'Votre session est invalide.');
    }
    const state = randomBytes(32).toString('base64url');
    const authorizationUrl = calendar.personalAuthorizationUrl(state);
    await pool.query('DELETE FROM app_personal_google_oauth_states WHERE expires_at <= CURRENT_TIMESTAMP');
    const { rows } = await pool.query(
      `INSERT INTO app_personal_google_oauth_states
         (state_hash, owner_user_id, session_token_hash, expires_at, connection_generation)
       SELECT $1, account.id, session.token_hash, CURRENT_TIMESTAMP + INTERVAL '10 minutes',
              account.personal_google_generation
       FROM app_users account
       JOIN app_sessions session ON session.user_id = account.id
       WHERE account.id = $2 AND session.token_hash = $3
         AND session.expires_at > CURRENT_TIMESTAMP AND ${eligibleAccount}
       FOR SHARE OF account, session
       RETURNING state_hash`,
      [stateHash(state), userId, sessionHash]
    );
    if (!rows.length) throw new AuthError(401, 'Votre session ou votre compte est indisponible.');
    return { authorizationUrl };
  }

  async function complete({ state, code }) {
    if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(state) ||
        typeof code !== 'string' || !code || code.length > 4096) {
      throw new AuthError(400, 'La réponse Google est invalide.');
    }
    const { rows } = await pool.query(
      `DELETE FROM app_personal_google_oauth_states
       WHERE state_hash = $1 AND expires_at > CURRENT_TIMESTAMP
       RETURNING owner_user_id, session_token_hash, connection_generation`,
      [stateHash(state)]
    );
    if (!rows.length) throw new AuthError(409, 'Cette demande de connexion a expiré ou a déjà été utilisée.');
    const { owner_user_id: userId, session_token_hash: sessionHash, connection_generation: generation } = rows[0];
    const identity = await calendar.exchangePersonalAuthorizationCode(code);
    if (typeof identity?.subject !== 'string' || !identity.subject.trim() ||
        identity.subject.length > 255 || typeof identity.refreshToken !== 'string' || !identity.refreshToken) {
      throw new Error('Google n’a pas confirmé le compte et son autorisation.');
    }
    const encryptedToken = calendar.encryptRefreshToken(identity.refreshToken);
    const { rows: saved } = await pool.query(
      `INSERT INTO app_personal_google_connections (owner_user_id, google_subject, refresh_token)
       SELECT account.id, $3, $4 FROM app_users account
       JOIN app_sessions session ON session.user_id = account.id
       WHERE account.id = $1 AND session.token_hash = $2
         AND session.expires_at > CURRENT_TIMESTAMP AND ${eligibleAccount}
         AND account.personal_google_generation = $5
       FOR SHARE OF account, session
       ON CONFLICT (owner_user_id) DO UPDATE
         SET refresh_token = EXCLUDED.refresh_token, updated_at = CURRENT_TIMESTAMP
       WHERE app_personal_google_connections.google_subject = EXCLUDED.google_subject
       RETURNING owner_user_id`,
      [userId, sessionHash, identity.subject, encryptedToken, generation]
    );
    if (!saved.length) {
      throw new AuthError(409, 'La session a expiré ou un autre compte Google est déjà associé.');
    }
    return { userId };
  }

  async function revoke({ userId, sessionHash, calendarId, confirmed }) {
    if (confirmed !== true) throw new AuthError(400, 'Confirmez votre choix avant de continuer.');
    if (calendarId !== undefined && (typeof calendarId !== 'string' || !calendarId.trim())) {
      throw new AuthError(400, 'Choisissez un agenda Google valide.');
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT account.id FROM app_users account
         JOIN app_sessions session ON session.user_id = account.id
         WHERE account.id = $1 AND account.is_active = TRUE AND session.token_hash = $2
           AND session.expires_at > CURRENT_TIMESTAMP
         FOR UPDATE OF account FOR SHARE OF session`,
        [userId, sessionHash]
      );
      if (!rows.length) throw new AuthError(401, 'Votre session ou votre compte est indisponible.');
      await client.query(
        'UPDATE app_users SET personal_google_generation = personal_google_generation + 1 WHERE id = $1',
        [userId]
      );
      if (calendarId !== undefined) {
        const removed = await client.query(
          `DELETE FROM app_personal_google_calendars
           WHERE owner_user_id = $1 AND calendar_id = $2 RETURNING calendar_id`,
          [userId, calendarId]
        );
        if (!removed.rows.length) throw new AuthError(404, 'Cet agenda Google n’est pas sélectionné.');
        await client.query(
          'DELETE FROM app_personal_google_import_runs WHERE owner_user_id = $1 AND calendar_id = $2',
          [userId, calendarId]
        );
      } else {
        await client.query('DELETE FROM app_personal_google_oauth_states WHERE owner_user_id = $1', [userId]);
        await client.query('DELETE FROM app_personal_google_import_runs WHERE owner_user_id = $1', [userId]);
        await client.query('DELETE FROM app_personal_google_connections WHERE owner_user_id = $1', [userId]);
      }
      await client.query('COMMIT');
      return calendarId === undefined
        ? { disconnected: true, providerAuthorizationRevoked: false }
        : { calendarId, selected: false };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'La déconnexion Google et son annulation ont échoué.');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return { begin, complete, listCalendars, selectCalendar, revoke };
}

module.exports = { createPersonalGoogleConnection, eligibleAccount };
