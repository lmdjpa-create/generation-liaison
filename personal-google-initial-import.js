const { randomUUID } = require('node:crypto');
const { isValidIsoDate, isValidTimeZone } = require('./directory');
const { assertPersonalEventVersion } = require('./google-calendar');
const { commitReadyGoogleImport } = require('./personal-google-import');

const allowedFields = new Set([
  'kind', 'id', 'etag', 'status', 'htmlLink', 'created', 'updated', 'summary',
  'creator', 'organizer', 'start', 'end', 'iCalUID', 'sequence', 'eventType',
  'visibility', 'transparency', 'reminders'
]);

function unsupported() {
  throw new Error('Cet événement Google ne peut pas encore être importé sans perte.');
}

function eventInstant(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['dateTime', 'timeZone'].includes(key)) ||
      typeof value.dateTime !== 'string' ||
      (value.timeZone !== undefined && !isValidTimeZone(value.timeZone))) unsupported();
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:00(?:\.0{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/
    .exec(value.dateTime);
  if (!match || match[1].startsWith('0000-') || !isValidIsoDate(match[1])) unsupported();
  const instant = new Date(value.dateTime);
  if (!Number.isFinite(instant.getTime()) || instant.getTime() % 60000 !== 0) unsupported();
  return instant;
}

function parseSimpleEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event) ||
      Object.keys(event).some(key => !allowedFields.has(key)) ||
      event.status !== 'confirmed' || (event.eventType !== undefined && event.eventType !== 'default') ||
      (event.transparency !== undefined && event.transparency !== 'opaque') ||
      typeof event.summary !== 'string' || !event.summary.trim() || Array.from(event.summary).length > 120 ||
      (event.creator !== undefined && event.creator?.self !== true) ||
      (event.organizer !== undefined && event.organizer?.self !== true)) unsupported();
  const reminders = event.reminders;
  if (!reminders || typeof reminders !== 'object' || Array.isArray(reminders) ||
      Object.keys(reminders).some(key => !['useDefault', 'overrides'].includes(key)) ||
      reminders.useDefault !== false ||
      (reminders.overrides !== undefined &&
       (!Array.isArray(reminders.overrides) || reminders.overrides.length !== 0))) unsupported();
  assertPersonalEventVersion(event.etag);
  const start = eventInstant(event.start);
  const end = eventInstant(event.end);
  const durationMinutes = (end.getTime() - start.getTime()) / 60000;
  if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 1440) unsupported();
  return { title: event.summary, start, durationMinutes, etag: event.etag };
}

async function insertSimpleGoogleEvent({ client, event, eventId, googleSubject, ownerUserId, calendarId }) {
  const { rows } = await client.query(
    `SELECT google_event_id FROM app_personal_google_event_links
     WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = $3`,
    [ownerUserId, calendarId, eventId]
  );
  if (rows.length) throw new Error('Cet événement Google a déjà été lié et doit être rapproché.');
  const parsed = parseSimpleEvent(event);
  const localId = randomUUID();
  await client.query(
    `INSERT INTO app_personal_events
       (id, owner_user_id, title, starts_at, duration_minutes, recurrence, is_private)
     VALUES ($1, $2, $3, $4, $5, 'none', TRUE)`,
    [localId, ownerUserId, parsed.title, parsed.start, parsed.durationMinutes]
  );
  await client.query(
    `INSERT INTO app_personal_google_event_links
       (owner_user_id, google_subject, calendar_id, google_event_id, google_etag,
        local_event_id, base_title, base_starts_at, base_duration_minutes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [ownerUserId, googleSubject, calendarId, eventId, parsed.etag, localId,
      parsed.title, parsed.start, parsed.durationMinutes]
  );
  return true;
}

async function applyInitialPersonalGoogleImport({ pool, ownerUserId, calendarId, runId }) {
  return commitReadyGoogleImport({
    pool, ownerUserId, calendarId, runId, expectedKind: 'initial',
    handleEvent: args => insertSimpleGoogleEvent({ ...args, ownerUserId, calendarId })
  });
}

module.exports = { applyInitialPersonalGoogleImport, insertSimpleGoogleEvent, parseSimpleEvent };
