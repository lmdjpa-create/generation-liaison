const { AuthError } = require('./auth');
const { eligibleAccount } = require('./personal-google-connection');
const { prepareSimpleOutlookCreation } = require('./personal-outlook-events');

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function observeLocalOutlookCreation({ pool, ownerUserId, sessionHash, eventId, transactionId }) {
  if (typeof ownerUserId !== 'string' || !uuidPattern.test(ownerUserId) ||
      typeof sessionHash !== 'string' || !/^[a-f0-9]{64}$/i.test(sessionHash)) {
    throw new AuthError(401, 'Votre session est invalide.');
  }
  if (typeof eventId !== 'string' || !uuidPattern.test(eventId) ||
      typeof transactionId !== 'string' || !uuidPattern.test(transactionId)) {
    throw new TypeError('L’événement et l’identifiant de création Outlook sont obligatoires.');
  }
  const client = await pool.connect();
  let discard = false;
  let committing = false;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT event.id::text, event.owner_user_id::text, event.title,
              CASE WHEN event.starts_at >= TIMESTAMPTZ '0001-01-01 00:00:00+00'
                     AND event.starts_at < TIMESTAMPTZ '10000-01-01 00:00:00+00'
                   THEN to_char(event.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
              END AS starts_at,
              event.duration_minutes, event.recurrence, event.recurrence_timezone,
              event.recurrence_start_date::text, event.recurrence_local_time::text,
              event.birth_date::text, event.reminder_minutes, event.is_private
       FROM app_users account
       JOIN app_sessions session ON session.user_id = account.id
       JOIN app_personal_events event ON event.owner_user_id = account.id
       WHERE account.id = $1 AND session.token_hash = $2 AND event.id = $3
         AND session.expires_at > clock_timestamp() AND ${eligibleAccount}
       FOR SHARE OF account, session, event`,
      [ownerUserId, sessionHash, eventId]
    );
    if (!rows.length) throw new AuthError(409, 'La session ou l’événement local est indisponible.');
    const prepared = prepareSimpleOutlookCreation({ localEvent: rows[0], transactionId });
    const { rows: active } = await client.query(
      `SELECT token_hash FROM app_sessions
       WHERE user_id = $1 AND token_hash = $2 AND expires_at > clock_timestamp()`,
      [ownerUserId, sessionHash]
    );
    if (!active.length) throw new AuthError(409, 'Votre session a expiré.');
    committing = true;
    await client.query('COMMIT');
    return prepared;
  } catch (error) {
    discard = committing;
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      discard = true;
      throw new AggregateError([error, rollbackError], 'La lecture locale Outlook et son annulation ont échoué.');
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

module.exports = { observeLocalOutlookCreation };
