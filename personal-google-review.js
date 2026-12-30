const { AuthError } = require('./auth');
const { eligibleAccount } = require('./personal-google-connection');

async function inspectGoogleImport({ pool, ownerUserId, sessionHash, calendarId, runId, after, limit = 25 }, missing) {
  if (typeof sessionHash !== 'string' || !/^[a-f0-9]{64}$/i.test(sessionHash)) {
    throw new AuthError(401, 'Votre session est invalide.');
  }
  for (const [value, name] of [[ownerUserId, 'compte'], [calendarId, 'agenda'], [runId, 'collecte']]) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`Le ${name} est obligatoire.`);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (after !== undefined && (typeof after !== 'string' || !after))) {
    throw new TypeError('La pagination de la collecte Google est invalide.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: selections } = await client.query(
      `SELECT connection.google_subject, selected.consent_id, selected.sync_token, selected.sync_generation
       FROM app_users account
       JOIN app_sessions session ON session.user_id = account.id
       JOIN app_personal_google_connections connection ON connection.owner_user_id = account.id
       JOIN app_personal_google_calendars selected ON selected.owner_user_id = account.id
       WHERE account.id = $1 AND session.token_hash = $2 AND selected.calendar_id = $3 AND ${eligibleAccount}
       FOR SHARE OF account, session, connection, selected`,
      [ownerUserId, sessionHash, calendarId]
    );
    if (!selections.length) throw new AuthError(401, 'Votre session ou connexion Google est indisponible.');
    const session = await client.query(
      `SELECT token_hash FROM app_sessions
       WHERE token_hash = $1 AND user_id = $2 AND expires_at > clock_timestamp()`,
      [sessionHash, ownerUserId]
    );
    if (!session.rows.length) throw new AuthError(401, 'Votre session a expiré.');
    await client.query(
      `SELECT id FROM app_personal_google_import_runs
       WHERE id = $1 AND owner_user_id = $2 AND calendar_id = $3 AND state = 'ready'
       FOR SHARE`,
      [runId, ownerUserId, calendarId]
    );
    const selection = selections[0];
    const { rows: runs } = await client.query(
      `SELECT run_kind FROM app_personal_google_import_runs
       WHERE id = $1 AND owner_user_id = $2 AND calendar_id = $3 AND state = 'ready'
         AND google_subject = $4 AND consent_id = $5
         AND previous_sync_token IS NOT DISTINCT FROM $6 AND previous_generation = $7
         AND completed_at > clock_timestamp() - INTERVAL '7 days'`,
      [runId, ownerUserId, calendarId, selection.google_subject, selection.consent_id,
        selection.sync_token, selection.sync_generation]
    );
    if (!runs.length) throw new AuthError(409, 'La collecte Google a expiré ou n’est plus disponible.');
    if (missing) {
      if (runs[0].run_kind !== 'recovery') {
        throw new AuthError(409, 'Cette comparaison nécessite une collecte complète de reprise.');
      }
      const { rows } = await client.query(
        `SELECT link.google_event_id, link.google_subject, link.google_etag, link.local_event_id,
                link.base_title, link.base_starts_at, link.base_duration_minutes,
                event.id AS existing_local_id, event.title, event.starts_at, event.duration_minutes,
                event.recurrence, event.recurrence_timezone, event.recurrence_start_date,
                event.recurrence_local_time, event.birth_date, event.reminder_minutes, event.is_private
         FROM app_personal_google_event_links link
         LEFT JOIN app_personal_events event ON event.id = link.local_event_id AND event.owner_user_id = $1
         WHERE link.owner_user_id = $1 AND link.google_subject = $2 AND link.calendar_id = $3
           AND ($5::text IS NULL OR link.google_event_id COLLATE "C" > $5::text COLLATE "C")
           AND NOT EXISTS (
             SELECT 1 FROM app_personal_google_import_items item
             WHERE item.run_id = $4 AND item.event_id = link.google_event_id
           )
         ORDER BY link.google_event_id COLLATE "C" LIMIT $6`,
        [ownerUserId, selection.google_subject, calendarId, runId, after === undefined ? null : after, limit + 1]
      );
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit);
      const items = page.map(link => ({
        eventId: link.google_event_id,
        ...describeLink(link, selection.google_subject)
      }));
      await client.query('COMMIT');
      return {
        items,
        nextPageCursor: hasMore ? page[page.length - 1].google_event_id : null
      };
    }
    const { rows } = await client.query(
      `SELECT event_id, payload FROM app_personal_google_import_items
       WHERE run_id = $1 AND ($2::text IS NULL OR event_id COLLATE "C" > $2::text COLLATE "C")
       ORDER BY event_id COLLATE "C" LIMIT $3`,
      [runId, after === undefined ? null : after, limit + 1]
    );
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    if (page.some(row => !row.payload || row.payload.id !== row.event_id)) {
      throw new Error('Un événement Google temporaire est invalide.');
    }
    const { rows: links } = page.length ? await client.query(
      `SELECT link.google_event_id, link.google_subject, link.google_etag,
              link.local_event_id, link.base_title, link.base_starts_at, link.base_duration_minutes,
              event.id AS existing_local_id, event.title, event.starts_at, event.duration_minutes,
              event.recurrence, event.recurrence_timezone, event.recurrence_start_date,
              event.recurrence_local_time, event.birth_date, event.reminder_minutes, event.is_private
       FROM app_personal_google_event_links link
       LEFT JOIN app_personal_events event ON event.id = link.local_event_id AND event.owner_user_id = $1
       WHERE link.owner_user_id = $1 AND link.calendar_id = $2 AND link.google_event_id = ANY($3::text[])
       ORDER BY link.google_subject COLLATE "C"`,
      [ownerUserId, calendarId, page.map(row => row.event_id)]
    ) : { rows: [] };
    const items = page.map(row => ({
      eventId: row.event_id,
      remote: row.payload,
      links: links.filter(link => link.google_event_id === row.event_id)
        .map(link => describeLink(link, selection.google_subject))
    }));
    await client.query('COMMIT');
    return {
      kind: runs[0].run_kind,
      requiresFullComparison: runs[0].run_kind === 'recovery',
      items,
      nextPageCursor: hasMore ? page[page.length - 1].event_id : null
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'La consultation Google et son annulation ont échoué.');
    }
    throw error;
  } finally {
    client.release();
  }
}

function describeLink(link, googleSubject) {
  return {
    sameGoogleAccount: link.google_subject === googleSubject,
    googleEtag: link.google_etag,
    baseline: {
      title: link.base_title, startsAt: link.base_starts_at, durationMinutes: link.base_duration_minutes
    },
    local: link.existing_local_id ? {
      id: link.existing_local_id, title: link.title, startsAt: link.starts_at,
      durationMinutes: link.duration_minutes, recurrence: link.recurrence,
      recurrenceTimeZone: link.recurrence_timezone, recurrenceStartDate: link.recurrence_start_date,
      recurrenceLocalTime: link.recurrence_local_time, birthDate: link.birth_date,
      reminderMinutes: link.reminder_minutes, isPrivate: link.is_private
    } : null,
    localReferenceMissing: Boolean(link.local_event_id && !link.existing_local_id)
  };
}

function inspectReadyGoogleImport(options) {
  return inspectGoogleImport(options, false);
}

function inspectMissingGoogleRecovery(options) {
  return inspectGoogleImport(options, true);
}

module.exports = { inspectReadyGoogleImport, inspectMissingGoogleRecovery };
