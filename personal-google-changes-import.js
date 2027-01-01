const { commitReadyGoogleImport } = require('./personal-google-import');
const { insertSimpleGoogleEvent, parseSimpleEvent } = require('./personal-google-initial-import');
const { isDeepStrictEqual } = require('node:util');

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

async function applyPersonalGoogleChanges({
  pool, ownerUserId, calendarId, runId, allowResolvedConflicts = false
}) {
  return commitReadyGoogleImport({
    pool, ownerUserId, calendarId, runId, expectedKind: 'incremental',
    allowResolvedConflicts,
    async handleEvent({ client, event, eventId, googleSubject, decision }) {
      if (event.status === 'cancelled') {
        const deletionError = message => {
          const error = new Error(message);
          error.eventId = eventId;
          return error;
        };
        const { rows: links } = await client.query(
          `SELECT google_subject, local_event_id FROM app_personal_google_event_links
           WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = $3`,
          [ownerUserId, calendarId, eventId]
        );
        if (links.length === 1 && links[0].google_subject === googleSubject && !links[0].local_event_id) {
          await client.query(
            `DELETE FROM app_personal_google_event_links
             WHERE owner_user_id = $1 AND google_subject = $2 AND calendar_id = $3 AND google_event_id = $4`,
            [ownerUserId, googleSubject, calendarId, eventId]
          );
          return true;
        }
        if (links.length !== 1 || links[0].google_subject !== googleSubject || !links[0].local_event_id) {
          throw deletionError('Une suppression Google nécessite une décision avant toute modification locale.');
        }
        const localId = links[0].local_event_id;
        const { rows: locals } = await client.query(
          `SELECT to_jsonb(event) AS snapshot FROM app_personal_events event
           WHERE event.id = $1 AND event.owner_user_id = $2 FOR UPDATE`,
          [localId, ownerUserId]
        );
        const { rows: currentLinks } = await client.query(
          `SELECT to_jsonb(link) AS snapshot FROM app_personal_google_event_links link
           WHERE link.owner_user_id = $1 AND link.google_subject = $2
             AND link.calendar_id = $3 AND link.google_event_id = $4 FOR UPDATE OF link`,
          [ownerUserId, googleSubject, calendarId, eventId]
        );
        if (!locals.length || !currentLinks.length ||
            currentLinks[0].snapshot.local_event_id !== localId) {
          throw deletionError('Le rendez-vous lié à la suppression Google a changé.');
        }
        if (!allowResolvedConflicts || !decision ||
            !['keep_local', 'keep_google'].includes(decision.choice) ||
            !isDeepStrictEqual(decision.local_snapshot, locals[0].snapshot) ||
            !isDeepStrictEqual(decision.baseline_snapshot, currentLinks[0].snapshot) ||
            !isDeepStrictEqual(decision.staged_snapshot, event) ||
            decision.google_snapshot?.status !== 'cancelled' ||
            decision.google_snapshot?.etag !== event.etag) {
          throw deletionError('Une suppression Google nécessite une décision avant toute modification locale.');
        }
        await client.query(
          `DELETE FROM app_personal_google_event_links
           WHERE owner_user_id = $1 AND google_subject = $2 AND calendar_id = $3
             AND google_event_id = $4 AND local_event_id = $5`,
          [ownerUserId, googleSubject, calendarId, eventId, localId]
        );
        if (decision.choice === 'keep_google') {
          const { rows: removed } = await client.query(
            `WITH removed AS (
               DELETE FROM app_personal_events WHERE id = $1 AND owner_user_id = $2 RETURNING id
             ), deleted_notifications AS (
               DELETE FROM app_notifications notification USING removed
               WHERE notification.user_id = $2 AND notification.entity_type IN ('birthday', 'personal_event')
                 AND notification.entity_id = removed.id
             )
             SELECT id FROM removed`,
            [localId, ownerUserId]
          );
          if (!removed.length) throw deletionError('Le rendez-vous local a changé pendant sa suppression.');
        }
        return true;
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
        const error = new Error('Cet événement Google nécessite une décision avant le rapprochement.');
        error.eventId = eventId;
        throw error;
      }
      const localId = links[0].local_event_id;
      const { rows: locals } = await client.query(
        `SELECT to_jsonb(event) AS snapshot FROM app_personal_events event
         WHERE event.id = $1 AND event.owner_user_id = $2 FOR UPDATE`,
        [localId, ownerUserId]
      );
      const { rows: current } = await client.query(
        `SELECT local_event_id, to_jsonb(link) AS snapshot
         FROM app_personal_google_event_links link
         WHERE owner_user_id = $1 AND google_subject = $2 AND calendar_id = $3 AND google_event_id = $4
         FOR UPDATE OF link`,
        [ownerUserId, googleSubject, calendarId, eventId]
      );
      if (!locals.length || !current.length || current[0].local_event_id !== localId) {
        const error = new Error('Cet événement Google nécessite une décision avant le rapprochement.');
        error.eventId = eventId;
        throw error;
      }
      const local = locals[0].snapshot;
      const link = current[0].snapshot;
      const parsed = parseSimpleEvent(event);
      const changedLocally = localChanged(local, link);
      const changedRemotely = remoteChanged(parsed, link);
      if (decision) {
        if (!allowResolvedConflicts || !['keep_local', 'keep_google'].includes(decision.choice) ||
            !isDeepStrictEqual(decision.local_snapshot, local) ||
            !isDeepStrictEqual(decision.baseline_snapshot, link) ||
            !isDeepStrictEqual(decision.staged_snapshot, event) ||
            decision.google_snapshot?.etag !== event.etag ||
            !changedLocally || !changedRemotely) {
          const error = new Error('Les versions examinées ont changé. Examinez-les à nouveau.');
          error.eventId = eventId;
          error.status = 409;
          throw error;
        }
        if (decision.choice === 'keep_google') {
          await client.query(
            `UPDATE app_personal_events SET title = $3, starts_at = $4, duration_minutes = $5
             WHERE id = $1 AND owner_user_id = $2`,
            [localId, ownerUserId, parsed.title, parsed.start, parsed.durationMinutes]
          );
        }
        await client.query(
          `UPDATE app_personal_google_event_links
           SET google_etag = $5, base_title = $6, base_starts_at = $7, base_duration_minutes = $8
           WHERE owner_user_id = $1 AND google_subject = $2 AND calendar_id = $3 AND google_event_id = $4`,
          [ownerUserId, googleSubject, calendarId, eventId, parsed.etag, parsed.title, parsed.start, parsed.durationMinutes]
        );
        return true;
      }
      if (changedLocally && changedRemotely) {
        const error = new Error('Les deux versions de cet événement ont changé et nécessitent une décision.');
        error.eventId = eventId;
        throw error;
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
