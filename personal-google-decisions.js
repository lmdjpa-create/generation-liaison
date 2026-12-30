const { AuthError } = require('./auth');

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function withDecisionSession({ pool, ownerUserId, sessionHash, calendarId }, exclusive, action) {
  if (typeof sessionHash !== 'string' || !/^[a-f0-9]{64}$/i.test(sessionHash)) {
    throw new AuthError(401, 'Votre session est invalide.');
  }
  if (typeof ownerUserId !== 'string' || !uuidPattern.test(ownerUserId) ||
      typeof calendarId !== 'string' || !calendarId.trim()) {
    throw new TypeError('Le compte et l’agenda sont obligatoires.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT account.id FROM app_users account
       JOIN app_sessions session ON session.user_id = account.id
       WHERE account.id = $1 AND account.is_active = TRUE AND session.token_hash = $2
       ${exclusive ? 'FOR UPDATE' : 'FOR SHARE'} OF account FOR SHARE OF session`,
      [ownerUserId, sessionHash]
    );
    if (!rows.length) throw new AuthError(401, 'Votre session ou votre compte est indisponible.');
    const session = await client.query(
      `SELECT token_hash FROM app_sessions
       WHERE token_hash = $1 AND user_id = $2 AND expires_at > clock_timestamp()`,
      [sessionHash, ownerUserId]
    );
    if (!session.rows.length) throw new AuthError(401, 'Votre session a expiré.');
    const result = await action(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'La gestion des décisions et son annulation ont échoué.');
    }
    throw error;
  } finally {
    client.release();
  }
}

async function listGoogleConflictDecisions(options) {
  const { ownerUserId, calendarId, after, limit = 25 } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (after !== undefined && (typeof after !== 'string' || !uuidPattern.test(after)))) {
    throw new TypeError('La pagination des décisions est invalide.');
  }
  return withDecisionSession(options, false, async client => {
    const { rows } = await client.query(
      `SELECT decision.decision_id, decision.run_id, decision.event_id, decision.choice, decision.created_at,
              decision.local_snapshot, decision.baseline_snapshot, decision.google_snapshot
       FROM app_personal_google_conflict_decisions decision
       JOIN app_personal_google_import_runs run ON run.id = decision.run_id
       WHERE run.owner_user_id = $1 AND run.calendar_id = $2
         AND ($3::uuid IS NULL OR decision.decision_id > $3::uuid)
       ORDER BY decision.decision_id LIMIT $4`,
      [ownerUserId, calendarId, after === undefined ? null : after, limit + 1]
    );
    const page = rows.slice(0, limit);
    return {
      items: page.map(row => ({
        decisionId: row.decision_id, runId: row.run_id, eventId: row.event_id,
        choice: row.choice, recordedAt: row.created_at, local: row.local_snapshot,
        baseline: row.baseline_snapshot, google: row.google_snapshot
      })),
      nextPageCursor: rows.length > limit ? page[page.length - 1].decision_id : null
    };
  });
}

async function getGoogleConflictDecision(options) {
  const { ownerUserId, calendarId, decisionId } = options;
  if (typeof decisionId !== 'string' || !uuidPattern.test(decisionId)) {
    throw new TypeError('La décision est obligatoire.');
  }
  return withDecisionSession(options, false, async client => {
    const { rows } = await client.query(
      `SELECT decision.decision_id, decision.run_id, decision.event_id, decision.choice,
              decision.local_snapshot, decision.baseline_snapshot, decision.google_snapshot, decision.staged_snapshot
       FROM app_personal_google_conflict_decisions decision
       JOIN app_personal_google_import_runs run ON run.id = decision.run_id
       WHERE run.owner_user_id = $1 AND run.calendar_id = $2 AND decision.decision_id = $3`,
      [ownerUserId, calendarId, decisionId]
    );
    if (!rows.length) throw new AuthError(409, 'Cette décision n’est plus disponible.');
    const row = rows[0];
    return {
      decisionId: row.decision_id, runId: row.run_id, eventId: row.event_id, choice: row.choice,
      local: row.local_snapshot, baseline: row.baseline_snapshot,
      google: row.google_snapshot, staged: row.staged_snapshot
    };
  });
}

async function cancelGoogleConflictDecision(options) {
  const { ownerUserId, sessionHash, calendarId, decisionId, confirmed } = options;
  if (confirmed !== true || typeof decisionId !== 'string' || !uuidPattern.test(decisionId)) {
    throw new TypeError('La décision et sa confirmation sont obligatoires.');
  }
  return withDecisionSession(options, true, async client => {
    const target = await client.query(
      `SELECT decision.decision_id FROM app_personal_google_conflict_decisions decision
       JOIN app_personal_google_import_runs run ON run.id = decision.run_id
       WHERE decision.decision_id = $3 AND run.owner_user_id = $1 AND run.calendar_id = $2
       FOR UPDATE OF decision`,
      [ownerUserId, calendarId, decisionId]
    );
    if (!target.rows.length) throw new AuthError(409, 'Cette décision n’est plus disponible.');
    const session = await client.query(
      `SELECT token_hash FROM app_sessions
       WHERE token_hash = $1 AND user_id = $2 AND expires_at > clock_timestamp()`,
      [sessionHash, ownerUserId]
    );
    if (!session.rows.length) throw new AuthError(401, 'Votre session a expiré.');
    const { rows } = await client.query(
      `DELETE FROM app_personal_google_conflict_decisions decision
       USING app_personal_google_import_runs run
       WHERE decision.run_id = run.id AND decision.decision_id = $3
         AND run.owner_user_id = $1 AND run.calendar_id = $2
       RETURNING decision.decision_id`,
      [ownerUserId, calendarId, decisionId]
    );
    if (!rows.length) throw new AuthError(409, 'Cette décision n’est plus disponible.');
    return { decisionId: rows[0].decision_id, cancelled: true };
  });
}

async function listGooglePendingConflicts(options) {
  const { ownerUserId, calendarId, after, limit = 25 } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (after !== undefined && (!after || typeof after !== 'object' || Array.isArray(after) ||
       typeof after.runId !== 'string' || !uuidPattern.test(after.runId) ||
       typeof after.eventId !== 'string' || !after.eventId))) {
    throw new TypeError('La pagination des conflits est invalide.');
  }
  return withDecisionSession(options, false, async client => {
    const { rows } = await client.query(
      `SELECT conflict.run_id, conflict.event_id,
              EXISTS (
                SELECT 1 FROM app_personal_google_conflict_decisions decision
                JOIN app_personal_google_import_runs source ON source.id = decision.run_id
                WHERE source.owner_user_id = $1 AND source.calendar_id = $2
                  AND decision.event_id = conflict.event_id
              ) AS has_decision
       FROM app_personal_google_pending_conflicts conflict
       JOIN app_personal_google_import_runs run ON run.id = conflict.run_id
       WHERE run.owner_user_id = $1 AND run.calendar_id = $2
         AND ($3::uuid IS NULL OR conflict.run_id > $3::uuid OR
              (conflict.run_id = $3::uuid AND conflict.event_id COLLATE "C" > $4::text COLLATE "C"))
       ORDER BY conflict.run_id, conflict.event_id COLLATE "C" LIMIT $5`,
      [ownerUserId, calendarId, after === undefined ? null : after.runId,
        after === undefined ? null : after.eventId, limit + 1]
    );
    const page = rows.slice(0, limit);
    const items = page.map(row => ({ runId: row.run_id, eventId: row.event_id, hasDecision: row.has_decision }));
    return {
      items,
      nextPageCursor: rows.length > limit ? { runId: page[page.length - 1].run_id, eventId: page[page.length - 1].event_id } : null
    };
  });
}

module.exports = {
  listGoogleConflictDecisions, getGoogleConflictDecision, cancelGoogleConflictDecision, listGooglePendingConflicts
};
