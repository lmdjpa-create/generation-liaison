const { AuthError } = require('./auth');
const { assertPersonalEventVersion, isPersonalEventVersion } = require('./google-calendar');
const { eligibleAccount } = require('./personal-google-connection');

async function readContext(pool, { ownerUserId, sessionHash, calendarId, runId, eventId }) {
  const { rows } = await pool.query(
    `SELECT connection.google_subject, connection.refresh_token, account.personal_google_generation,
            selected.consent_id, selected.sync_token, selected.sync_generation,
            item.event_id AS staged_event_id, item.payload->>'id' AS staged_payload_id,
            CASE WHEN jsonb_typeof(item.payload->'etag') = 'string' THEN item.payload->>'etag' END AS staged_etag
     FROM app_users account
     JOIN app_sessions session ON session.user_id = account.id
     JOIN app_personal_google_connections connection ON connection.owner_user_id = account.id
     JOIN app_personal_google_calendars selected ON selected.owner_user_id = account.id
     JOIN app_personal_google_import_runs run
       ON run.owner_user_id = account.id AND run.calendar_id = selected.calendar_id
     LEFT JOIN app_personal_google_import_items item ON item.run_id = run.id AND item.event_id = $5
     WHERE account.id = $1 AND session.token_hash = $2 AND session.expires_at > clock_timestamp()
       AND selected.calendar_id = $3 AND run.id = $4 AND run.state = 'ready'
       AND run.google_subject = connection.google_subject AND run.consent_id = selected.consent_id
       AND run.previous_sync_token IS NOT DISTINCT FROM selected.sync_token
       AND run.previous_generation = selected.sync_generation
       AND run.completed_at > clock_timestamp() - INTERVAL '7 days' AND ${eligibleAccount}
       AND (
         item.event_id IS NOT NULL
         OR (run.run_kind = 'recovery' AND EXISTS (
           SELECT 1 FROM app_personal_google_event_links link
           WHERE link.owner_user_id = account.id AND link.google_subject = connection.google_subject
             AND link.calendar_id = selected.calendar_id AND link.google_event_id = $5
         ))
       )`,
    [ownerUserId, sessionHash, calendarId, runId, eventId]
  );
  if (!rows.length) throw new AuthError(409, 'La session, la collecte ou l’événement ne sont plus disponibles.');
  if (rows[0].staged_event_id && rows[0].staged_payload_id !== eventId) {
    throw new Error('Un événement Google temporaire est invalide.');
  }
  return rows[0];
}

async function inspectCurrentGoogleEvent({ pool, calendar, ownerUserId, sessionHash, calendarId, runId, eventId }) {
  if (typeof sessionHash !== 'string' || !/^[a-f0-9]{64}$/i.test(sessionHash)) {
    throw new AuthError(401, 'Votre session est invalide.');
  }
  for (const [value, name] of [[ownerUserId, 'compte'], [calendarId, 'agenda'],
    [runId, 'collecte'], [eventId, 'événement']]) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`Le ${name} est obligatoire.`);
  }
  const options = { ownerUserId, sessionHash, calendarId, runId, eventId };
  const before = await readContext(pool, options);
  const refreshToken = calendar.decryptRefreshToken(before.refresh_token);
  const accessToken = await calendar.getPersonalAccessToken(refreshToken);
  await checkContext(pool, options, before);
  const event = await calendar.getPersonalEvent(accessToken, calendarId, eventId);
  if (!event || event.id !== eventId) throw new Error('Google n’a pas confirmé l’identité de l’événement.');
  assertPersonalEventVersion(event.etag);
  await checkContext(pool, options, before);
  const stagedVersion = isPersonalEventVersion(before.staged_etag)
    ? (before.staged_etag === event.etag ? 'same' : 'different')
    : 'unavailable';
  return { event, stagedVersion };
}

async function checkContext(pool, options, before) {
  const after = await readContext(pool, options);
  for (const key of ['google_subject', 'refresh_token', 'personal_google_generation',
    'consent_id', 'sync_token', 'sync_generation', 'staged_event_id', 'staged_payload_id', 'staged_etag']) {
    if (before[key] !== after[key]) {
      throw new AuthError(409, 'La connexion ou l’autorisation Google a changé pendant la lecture.');
    }
  }
}

module.exports = { inspectCurrentGoogleEvent };
