const { commitReadyGoogleImport } = require('./personal-google-import');
const { insertSimpleGoogleEvent, parseSimpleEvent } = require('./personal-google-initial-import');

function localChanged(local, link) {
  return local.title !== link.base_title ||
    new Date(local.starts_at).getTime() !== new Date(link.base_starts_at).getTime() ||
    local.duration_minutes !== link.base_duration_minutes ||
    local.recurrence !== 'none' || local.recurrence_timezone !== null ||
    local.recurrence_start_date !== null || local.recurrence_local_time !== null ||
    local.birth_date !== null || local.reminder_minutes !== null ||
    local.reminder_last_occurrence !== null || local.reminder_last_notification_id !== null ||
    local.is_private !== true;
}

function remoteChanged(parsed, link) {
  return parsed.etag !== link.google_etag || parsed.title !== link.base_title ||
    parsed.start.getTime() !== new Date(link.base_starts_at).getTime() ||
    parsed.durationMinutes !== link.base_duration_minutes;
}

async function applyPersonalGoogleChanges({ pool, ownerUserId, calendarId, runId }) {
  return commitReadyGoogleImport({
    pool, ownerUserId, calendarId, runId, expectedKind: 'incremental',
    async handleEvent({ client, event, eventId, googleSubject }) {
      if (event.status === 'cancelled') {
        throw new Error('Une suppression Google nécessite une confirmation avant toute modification locale.');
      }
      const { rows: links } = await client.query(
        `SELECT google_subject, local_event_id FROM app_personal_google_event_links
         WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = $3`,
        [ownerUserId, calendarId, eventId]
      );
      if (!links.length) {
        return insertSimpleGoogleEvent({ client, event, eventId, googleSubject, ownerUserId, calendarId });
      }
      if (links.length !== 1 || links[0].google_subject !== googleSubject || !links[0].local_event_id) {
        throw new Error('Cet événement Google nécessite une décision avant le rapprochement.');
      }
      const localId = links[0].local_event_id;
      const { rows: locals } = await client.query(
        `SELECT title, starts_at, duration_minutes, recurrence, recurrence_timezone,
                recurrence_start_date, recurrence_local_time, birth_date, reminder_minutes,
                reminder_last_occurrence, reminder_last_notification_id, is_private
         FROM app_personal_events WHERE id = $1 AND owner_user_id = $2 FOR UPDATE`,
        [localId, ownerUserId]
      );
      const { rows: current } = await client.query(
        `SELECT local_event_id, google_etag, base_title, base_starts_at, base_duration_minutes
         FROM app_personal_google_event_links
         WHERE owner_user_id = $1 AND google_subject = $2 AND calendar_id = $3 AND google_event_id = $4
         FOR UPDATE`,
        [ownerUserId, googleSubject, calendarId, eventId]
      );
      if (!locals.length || !current.length || current[0].local_event_id !== localId) {
        throw new Error('Cet événement Google nécessite une décision avant le rapprochement.');
      }
      const link = current[0];
      const parsed = parseSimpleEvent(event);
      const changedLocally = localChanged(locals[0], link);
      const changedRemotely = remoteChanged(parsed, link);
      if (changedLocally && changedRemotely) {
        throw new Error('Les deux versions de cet événement ont changé et nécessitent une décision.');
      }
      if (changedRemotely) {
        await client.query(
          `UPDATE app_personal_events SET title = $3, starts_at = $4, duration_minutes = $5
           WHERE id = $1 AND owner_user_id = $2`,
          [localId, ownerUserId, parsed.title, parsed.start, parsed.durationMinutes]
        );
        await client.query(
          `UPDATE app_personal_google_event_links
           SET google_etag = $5, base_title = $6, base_starts_at = $7, base_duration_minutes = $8
           WHERE owner_user_id = $1 AND google_subject = $2 AND calendar_id = $3 AND google_event_id = $4`,
          [ownerUserId, googleSubject, calendarId, eventId, parsed.etag, parsed.title, parsed.start, parsed.durationMinutes]
        );
      }
      return true;
    }
  });
}

module.exports = { applyPersonalGoogleChanges, localChanged, remoteChanged };
