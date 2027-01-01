const { AuthError } = require('./auth');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { eligibleAccount } = require('./personal-google-connection');
const { inspectCurrentGoogleEvent } = require('./personal-google-current-review');
const { getGoogleConflictDecision } = require('./personal-google-decisions');
const { localChanged, remoteChanged } = require('./personal-google-changes-import');
const { parseSimpleEvent } = require('./personal-google-initial-import');

async function previewSimpleGoogleConflict(options) {
  return inspectSimpleGoogleConflict(options);
}

async function previewSimpleGoogleDeletion(options) {
  return inspectSimpleGoogleConflict(options, undefined, 'deletion');
}

async function recordSimpleGoogleConflictDecision(options) {
  const { choice, confirmed, expected, reviewType = 'conflict' } = options;
  if (confirmed !== true || !['keep_local', 'keep_google'].includes(choice) ||
      !expected || typeof expected !== 'object' || Array.isArray(expected) ||
      !['conflict', 'deletion'].includes(reviewType)) {
    throw new TypeError('Une décision explicite et les versions examinées sont obligatoires.');
  }
  return inspectSimpleGoogleConflict(options, { type: 'record', choice, expected }, reviewType);
}

async function verifySimpleGoogleConflictDecision(options) {
  const saved = await getGoogleConflictDecision(options);
  return inspectSimpleGoogleConflict({ ...options, runId: saved.runId, eventId: saved.eventId },
    { type: 'verify', decisionId: saved.decisionId },
    saved.staged?.status === 'cancelled' ? 'deletion' : 'conflict');
}

async function inspectSimpleGoogleConflict(options, operation, reviewType = 'conflict') {
  const { pool, ownerUserId, sessionHash, calendarId, runId, eventId } = options;
  const current = await inspectCurrentGoogleEvent(options);
  if (current.stagedVersion !== 'same') {
    throw new AuthError(409, 'La version Google a changé ou ne peut pas être comparée. Rechargez la collecte.');
  }
  if (reviewType === 'deletion' && current.event.status !== 'cancelled') {
    throw new AuthError(409, 'Google ne confirme plus la suppression de cet événement.');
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
       FOR SHARE OF account, session, connection ${operation?.type === 'record' ? 'FOR UPDATE' : 'FOR SHARE'} OF selected`,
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
       FOR SHARE`, [runId, ownerUserId, calendarId]
    );
    const selected = selections[0];
    const { rows: staged } = await client.query(
      `SELECT item.payload FROM app_personal_google_import_runs run
       JOIN app_personal_google_import_items item ON item.run_id = run.id
       WHERE run.id = $1 AND run.owner_user_id = $2 AND run.calendar_id = $3 AND run.state = 'ready'
         AND run.run_kind = 'incremental' AND run.google_subject = $4 AND run.consent_id = $5
         AND run.previous_sync_token IS NOT DISTINCT FROM $6 AND run.previous_generation = $7
         AND run.completed_at > clock_timestamp() - INTERVAL '7 days'
         AND item.event_id = $8
       FOR SHARE OF item`,
      [runId, ownerUserId, calendarId, selected.google_subject, selected.consent_id,
        selected.sync_token, selected.sync_generation, eventId]
    );
    if (!staged.length || staged[0].payload?.id !== eventId || staged[0].payload?.etag !== current.event.etag) {
      throw new AuthError(409, 'La collecte ou la version Google a changé.');
    }
    if (reviewType === 'deletion' && staged[0].payload.status !== 'cancelled') {
      throw new AuthError(409, 'La collecte ne contient pas une suppression Google.');
    }
    const parsed = reviewType === 'conflict' ? parseSimpleEvent(staged[0].payload) : null;
    const { rows: links } = await client.query(
      `SELECT google_subject, local_event_id FROM app_personal_google_event_links
       WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = $3`,
      [ownerUserId, calendarId, eventId]
    );
    if (links.length !== 1 || links[0].google_subject !== selected.google_subject || !links[0].local_event_id) {
      throw new AuthError(409, 'Le lien de cet événement nécessite un autre rapprochement.');
    }
    const localId = links[0].local_event_id;
    const { rows: locals } = await client.query(
      `SELECT to_jsonb(event) AS snapshot FROM app_personal_events event
       WHERE event.id = $1 AND event.owner_user_id = $2 FOR SHARE OF event`,
      [localId, ownerUserId]
    );
    const { rows: currentLinks } = await client.query(
      `SELECT to_jsonb(link) AS snapshot FROM app_personal_google_event_links link
       WHERE link.owner_user_id = $1 AND link.google_subject = $2
         AND link.calendar_id = $3 AND link.google_event_id = $4 FOR SHARE OF link`,
      [ownerUserId, selected.google_subject, calendarId, eventId]
    );
    if (!locals.length || !currentLinks.length || currentLinks[0].snapshot.local_event_id !== localId) {
      throw new AuthError(409, 'La copie locale ou son lien a changé.');
    }
    const local = locals[0].snapshot;
    const link = currentLinks[0].snapshot;
    if (reviewType === 'conflict' && (!localChanged(local, link) || !remoteChanged(parsed, link))) {
      throw new AuthError(409, 'Cet événement ne présente plus deux modifications concurrentes.');
    }
    const snapshot = { staged: staged[0].payload, current: current.event, local, baseline: link };
    let decisionId;
    let verifiedChoice;
    if (operation?.type === 'record' && !isDeepStrictEqual(snapshot, operation.expected)) {
      throw new AuthError(409, 'Les versions examinées ont changé. Examinez-les à nouveau.');
    }
    if (operation?.type === 'record') {
      const { rows: existing } = await client.query(
        `SELECT 1 FROM app_personal_google_conflict_decisions decision
         JOIN app_personal_google_import_runs pending ON pending.id = decision.run_id
         WHERE pending.owner_user_id = $1 AND pending.calendar_id = $2 AND decision.event_id = $3 LIMIT 1`,
        [ownerUserId, calendarId, eventId]
      );
      if (existing.length) throw new AuthError(409, 'Une décision existe déjà pour cet événement.');
      await client.query(
        `INSERT INTO app_personal_google_pending_conflicts (run_id, event_id)
         VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [runId, eventId]
      );
      const { rows: saved } = await client.query(
        `INSERT INTO app_personal_google_conflict_decisions
           (run_id, event_id, choice, local_snapshot, baseline_snapshot, google_snapshot, decision_id, staged_snapshot)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8::jsonb)
         ON CONFLICT (run_id, event_id) DO NOTHING RETURNING decision_id`,
        [runId, eventId, operation.choice, JSON.stringify(local), JSON.stringify(link),
          JSON.stringify(current.event), randomUUID(), JSON.stringify(staged[0].payload)]
      );
      if (!saved.length) throw new AuthError(409, 'Une décision existe déjà pour cette collecte.');
      decisionId = saved[0].decision_id;
    }
    if (operation?.type === 'verify') {
      const { rows: decisions } = await client.query(
        `SELECT decision.choice, decision.local_snapshot, decision.baseline_snapshot,
                decision.google_snapshot, decision.staged_snapshot
         FROM app_personal_google_conflict_decisions decision
         JOIN app_personal_google_pending_conflicts pending
           ON pending.run_id = decision.run_id AND pending.event_id = decision.event_id
         WHERE decision.run_id = $1 AND decision.event_id = $2 AND decision.decision_id = $3
         FOR SHARE OF decision, pending`,
        [runId, eventId, operation.decisionId]
      );
      if (!decisions.length) throw new AuthError(409, 'Cette décision n’est plus disponible.');
      const saved = decisions[0];
      if (!saved.staged_snapshot || !isDeepStrictEqual(snapshot, {
        staged: saved.staged_snapshot, current: saved.google_snapshot,
        local: saved.local_snapshot, baseline: saved.baseline_snapshot
      })) {
        throw new AuthError(409, 'Les versions enregistrées ont changé. Examinez-les à nouveau.');
      }
      decisionId = operation.decisionId;
      verifiedChoice = saved.choice;
    }
    if (operation) {
      const { rows: live } = await client.query(
        `SELECT run.id FROM app_personal_google_import_runs run
         JOIN app_sessions session ON session.user_id = run.owner_user_id
         WHERE run.id = $1 AND run.state = 'ready' AND run.completed_at > clock_timestamp() - INTERVAL '7 days'
           AND session.token_hash = $2 AND session.expires_at > clock_timestamp()`,
        [runId, sessionHash]
      );
      if (!live.length) throw new AuthError(409, 'La session ou la collecte a expiré.');
    }
    await client.query('COMMIT');
    if (operation?.type === 'record') return { decisionId, eventId, choice: operation.choice };
    if (operation?.type === 'verify') return { decisionId, eventId, choice: verifiedChoice };
    return snapshot;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'La consultation du conflit et son annulation ont échoué.');
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  previewSimpleGoogleConflict, previewSimpleGoogleDeletion,
  recordSimpleGoogleConflictDecision, verifySimpleGoogleConflictDecision
};
