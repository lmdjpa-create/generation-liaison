const { randomUUID } = require('node:crypto');
const { eligibleAccount } = require('./personal-google-connection');

async function lockCollectingRun(client, runId, ownerUserId) {
  await client.query(
    `SELECT id FROM app_personal_google_import_runs
     WHERE id = $1 AND owner_user_id = $2 AND state = 'collecting'
     FOR UPDATE`,
    [runId, ownerUserId]
  );
}

async function storePage(pool, runId, ownerUserId, events) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockCollectingRun(client, runId, ownerUserId);
    const { rows } = await client.query(
      `UPDATE app_personal_google_import_runs
       SET lease_expires_at = clock_timestamp() + INTERVAL '30 minutes'
       WHERE id = $1 AND owner_user_id = $2 AND state = 'collecting'
         AND lease_expires_at > clock_timestamp()
       RETURNING id`,
      [runId, ownerUserId]
    );
    if (!rows.length) throw new Error('La collecte temporaire Google a expiré ou a été annulée.');
    if (events.length) {
      await client.query(
        `INSERT INTO app_personal_google_import_items (run_id, event_id, payload)
         SELECT $1, event->>'id', event FROM jsonb_array_elements($2::jsonb) AS event`,
        [runId, JSON.stringify(events)]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'La sauvegarde temporaire Google et son annulation ont échoué.');
    }
    throw error;
  } finally {
    client.release();
  }
}

async function stageGoogleCalendarSnapshot(
  { pool, calendar, ownerUserId, calendarId, accessToken: suppliedToken, syncToken }, kind
) {
  if (suppliedToken !== undefined || syncToken !== undefined) {
    throw new TypeError('La collecte utilise uniquement la connexion Google enregistrée.');
  }
  for (const [value, name] of [[ownerUserId, 'compte'], [calendarId, 'agenda']]) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`Le ${name} est obligatoire.`);
  }
  const { rows: connections } = await pool.query(
    `SELECT connection.google_subject, connection.refresh_token, selected.consent_id,
            selected.sync_token, selected.sync_generation
     FROM app_users account
     JOIN app_personal_google_connections connection ON connection.owner_user_id = account.id
     JOIN app_personal_google_calendars selected ON selected.owner_user_id = account.id
     WHERE account.id = $1 AND selected.calendar_id = $2 AND selected.consent_id IS NOT NULL
       AND ${kind === 'initial' ? 'selected.sync_token IS NULL' : "selected.sync_token IS NOT NULL AND selected.sync_token <> ''"}
       AND ${eligibleAccount}`,
    [ownerUserId, calendarId]
  );
  if (!connections.length) throw new Error('Cet agenda Google n’est pas connecté et sélectionné.');
  const connection = connections[0];
  const refreshToken = calendar.decryptRefreshToken(connection.refresh_token);
  const accessToken = await calendar.getPersonalAccessToken(refreshToken);
  const runId = randomUUID();
  const { rows: owners } = await pool.query(
    `INSERT INTO app_personal_google_import_runs
       (id, owner_user_id, calendar_id, google_subject, consent_id, previous_sync_token, previous_generation, run_kind)
     SELECT $1, account.id, selected.calendar_id, connection.google_subject, selected.consent_id,
            selected.sync_token, selected.sync_generation, $9
     FROM app_users account
     JOIN app_personal_google_connections connection ON connection.owner_user_id = account.id
     JOIN app_personal_google_calendars selected ON selected.owner_user_id = account.id
     WHERE account.id = $2 AND selected.calendar_id = $3 AND ${eligibleAccount}
       AND connection.google_subject = $4 AND connection.refresh_token = $5 AND selected.consent_id = $6
       AND selected.sync_token IS NOT DISTINCT FROM $7 AND selected.sync_generation = $8
     FOR SHARE OF account, connection, selected
     RETURNING id`,
    [runId, ownerUserId, calendarId, connection.google_subject, connection.refresh_token, connection.consent_id,
      connection.sync_token, connection.sync_generation, kind]
  );
  if (!owners.length) throw new Error('La connexion ou l’autorisation Google a changé.');
  try {
    const nextSyncToken = await calendar.stagePersonalEvents(accessToken, calendarId, async (events, metadata) => {
      if (!['owner', 'writer'].includes(metadata?.accessRole)) {
        throw new Error('Cet agenda Google ne permet plus la synchronisation dans les deux sens.');
      }
      if (!Array.isArray(events) || events.some(event =>
        !event || typeof event !== 'object' || Array.isArray(event) ||
        typeof event.id !== 'string' || !event.id)) {
        throw new Error('Un événement Google ne possède pas d’identifiant valide.');
      }
      await storePage(pool, runId, ownerUserId, events);
    }, kind === 'incremental' ? { syncToken: connection.sync_token } : {});
    if (typeof nextSyncToken !== 'string' || !nextSyncToken) {
      throw new Error('Le jeton de synchronisation Google est absent.');
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: current } = await client.query(
        `SELECT account.id FROM app_users account
         JOIN app_personal_google_connections connection ON connection.owner_user_id = account.id
         JOIN app_personal_google_calendars selected ON selected.owner_user_id = account.id
         WHERE account.id = $1 AND selected.calendar_id = $2 AND ${eligibleAccount}
           AND connection.google_subject = $3 AND connection.refresh_token = $4 AND selected.consent_id = $5
           AND selected.sync_token IS NOT DISTINCT FROM $6 AND selected.sync_generation = $7
         FOR SHARE OF account, connection, selected`,
        [ownerUserId, calendarId, connection.google_subject, connection.refresh_token, connection.consent_id,
          connection.sync_token, connection.sync_generation]
      );
      if (!current.length) throw new Error('La connexion ou l’autorisation Google a changé.');
      await lockCollectingRun(client, runId, ownerUserId);
      const { rows } = await client.query(
        `UPDATE app_personal_google_import_runs
         SET state = 'ready', next_sync_token = $2, completed_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND owner_user_id = $3 AND state = 'collecting'
           AND lease_expires_at > clock_timestamp()
           AND google_subject = $4 AND consent_id = $5
         RETURNING id`,
        [runId, nextSyncToken, ownerUserId, connection.google_subject, connection.consent_id]
      );
      if (!rows.length) throw new Error('La collecte temporaire de l’agenda est indisponible.');
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'La collecte Google et son annulation ont échoué.');
      }
      throw error;
    } finally {
      client.release();
    }
    return { runId };
  } catch (error) {
    try {
      await pool.query(
        `DELETE FROM app_personal_google_import_runs
         WHERE id = $1 AND owner_user_id = $2 AND state = 'collecting'`,
        [runId, ownerUserId]
      );
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'La collecte Google et son nettoyage ont échoué.');
    }
    throw error;
  }
}

async function stageGoogleCalendarImport(options) {
  return stageGoogleCalendarSnapshot(options, 'initial');
}

async function stageGoogleCalendarChanges(options) {
  return stageGoogleCalendarSnapshot(options, 'incremental');
}

async function stageGoogleCalendarRecovery(options) {
  return stageGoogleCalendarSnapshot(options, 'recovery');
}

async function cleanupExpiredGoogleImports(pool) {
  const { rowCount } = await pool.query(
    `DELETE FROM app_personal_google_import_runs
     WHERE (state = 'collecting' AND lease_expires_at <= CURRENT_TIMESTAMP)
        OR (state = 'ready' AND completed_at <= CURRENT_TIMESTAMP - INTERVAL '7 days')`
  );
  return rowCount;
}

async function commitReadyGoogleImport({
  pool, ownerUserId, calendarId, runId, handleEvent, expectedKind, allowResolvedConflicts = false
}) {
  for (const [value, name] of [[ownerUserId, 'compte'], [calendarId, 'agenda'], [runId, 'collecte']]) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`Le ${name} est obligatoire.`);
  }
  if (typeof handleEvent !== 'function') throw new TypeError('Le traitement des événements est obligatoire.');
  if (expectedKind !== undefined && !['initial', 'incremental'].includes(expectedKind)) {
    throw new TypeError('Le type de collecte attendu est invalide.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: selections } = await client.query(
      `SELECT connection.google_subject, selected.consent_id, selected.sync_token, selected.sync_generation
       FROM app_users account
       JOIN app_personal_google_connections connection ON connection.owner_user_id = account.id
       JOIN app_personal_google_calendars selected ON selected.owner_user_id = account.id
       WHERE account.id = $1 AND selected.calendar_id = $2 AND ${eligibleAccount}
       FOR SHARE OF account, connection FOR UPDATE OF selected`,
      [ownerUserId, calendarId]
    );
    if (!selections.length) throw new Error('Cet agenda Google n’est plus connecté et sélectionné.');
    await client.query(
      `SELECT id FROM app_personal_google_import_runs
       WHERE id = $1 AND owner_user_id = $2 AND calendar_id = $3 AND state = 'ready'
       FOR UPDATE`,
      [runId, ownerUserId, calendarId]
    );
    const selection = selections[0];
    const { rows: runs } = await client.query(
      `SELECT next_sync_token, run_kind FROM app_personal_google_import_runs
       WHERE id = $1 AND owner_user_id = $2 AND calendar_id = $3 AND state = 'ready'
         AND google_subject = $4 AND consent_id = $5
         AND previous_sync_token IS NOT DISTINCT FROM $6
         AND previous_generation = $7
         AND completed_at > clock_timestamp() - INTERVAL '7 days'`,
      [runId, ownerUserId, calendarId, selection.google_subject, selection.consent_id, selection.sync_token,
        selection.sync_generation]
    );
    if (!runs.length || typeof runs[0].next_sync_token !== 'string' || !runs[0].next_sync_token) {
      throw new Error('La collecte Google a expiré ou ne correspond plus à la connexion et au curseur.');
    }
    if (!['initial', 'incremental'].includes(runs[0].run_kind)) {
      throw new Error('La comparaison des collectes complètes après expiration n’est pas encore disponible.');
    }
    if (expectedKind !== undefined && runs[0].run_kind !== expectedKind) {
      throw new Error('Le type de collecte Google ne correspond pas au traitement demandé.');
    }
    const decisions = await client.query(
      `SELECT conflict.run_id, conflict.event_id, decision.choice,
              decision.local_snapshot, decision.baseline_snapshot, decision.google_snapshot,
              decision.staged_snapshot
       FROM app_personal_google_pending_conflicts conflict
       JOIN app_personal_google_import_runs pending ON pending.id = conflict.run_id
       LEFT JOIN app_personal_google_conflict_decisions decision
         ON decision.run_id = conflict.run_id AND decision.event_id = conflict.event_id
       WHERE pending.owner_user_id = $1 AND pending.calendar_id = $2
       ORDER BY conflict.run_id, conflict.event_id COLLATE "C"`,
      [ownerUserId, calendarId]
    );
    if (decisions.rows.length && (!allowResolvedConflicts || decisions.rows.some(row =>
      row.run_id !== runId || !row.choice || !row.local_snapshot || !row.baseline_snapshot ||
      !row.google_snapshot || !row.staged_snapshot))) {
      throw new Error('Les décisions enregistrées ou conflits en attente nécessitent un traitement dédié avant tout rapprochement.');
    }
    const decisionsByEvent = new Map(decisions.rows.map(row => [row.event_id, row]));
    let lastId = null;
    for (;;) {
      const { rows } = await client.query(
        `SELECT event_id, payload FROM app_personal_google_import_items
         WHERE run_id = $1 AND ($2::text IS NULL OR event_id COLLATE "C" > $2::text COLLATE "C")
         ORDER BY event_id COLLATE "C" LIMIT 100`,
        [runId, lastId]
      );
      if (!rows.length) break;
      for (const row of rows) {
        if (!row.payload || row.payload.id !== row.event_id) {
          throw new Error('Un événement Google temporaire est invalide.');
        }
        if (await handleEvent({
          client, event: row.payload, eventId: row.event_id, googleSubject: selection.google_subject,
          decision: decisionsByEvent.get(row.event_id) || null
        }) !== true) {
          throw new Error('Un événement Google n’a pas été traité entièrement.');
        }
      }
      lastId = rows[rows.length - 1].event_id;
    }
    const updated = await client.query(
      `UPDATE app_personal_google_calendars SET sync_token = $3, sync_generation = sync_generation + 1
       WHERE owner_user_id = $1 AND calendar_id = $2 AND consent_id = $4
         AND sync_token IS NOT DISTINCT FROM $5 AND sync_generation = $6 RETURNING calendar_id`,
      [ownerUserId, calendarId, runs[0].next_sync_token, selection.consent_id, selection.sync_token,
        selection.sync_generation]
    );
    if (!updated.rows.length) throw new Error('L’autorisation ou le curseur Google a changé.');
    const removed = await client.query(
      `DELETE FROM app_personal_google_import_runs
       WHERE id = $1 AND owner_user_id = $2 AND calendar_id = $3 AND state = 'ready' RETURNING id`,
      [runId, ownerUserId, calendarId]
    );
    if (!removed.rows.length) throw new Error('La collecte Google est indisponible.');
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'Le traitement Google et son annulation ont échoué.');
    }
    throw error;
  } finally {
    client.release();
  }
}

function startPersonalGoogleImportCleanup(pool) {
  let running = false;
  const cleanup = async () => {
    if (running) return;
    running = true;
    try {
      await cleanupExpiredGoogleImports(pool);
    } catch (error) {
      console.error('Nettoyage des collectes Google temporaires impossible :', error);
    } finally {
      running = false;
    }
  };
  cleanup();
  const timer = setInterval(cleanup, 60 * 60 * 1000);
  timer.unref();
  return timer;
}

module.exports = {
  stageGoogleCalendarImport, stageGoogleCalendarChanges, stageGoogleCalendarRecovery, commitReadyGoogleImport,
  cleanupExpiredGoogleImports, startPersonalGoogleImportCleanup
};
