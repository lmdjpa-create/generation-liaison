const express = require('express');
const twilio = require('twilio');
const { createHash, randomUUID } = require('node:crypto');
const { AuthError } = require('./auth');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PHONE = /^\+[1-9][0-9]{7,14}$/;

function configuration(env) {
  let origin;
  try {
    const url = new URL(env.URGENT_CALL_PUBLIC_URL);
    if (url.protocol !== 'https:' || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) return null;
    origin = url.origin;
  } catch { return null; }
  if (env.URGENT_CALLS_ENABLED !== 'true' ||
      !['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_API_KEY',
        'TWILIO_API_SECRET', 'TWILIO_VOICE_APP_SID', 'TWILIO_VERIFY_SERVICE_SID']
        .every(key => env[key]) ||
      ![['TWILIO_ACCOUNT_SID', 'AC'], ['TWILIO_API_KEY', 'SK'],
        ['TWILIO_VOICE_APP_SID', 'AP'], ['TWILIO_VERIFY_SERVICE_SID', 'VA']]
        .every(([key, prefix]) => new RegExp(`^${prefix}[0-9a-f]{32}$`, 'i').test(env[key])) ||
      !PHONE.test(env.TWILIO_FROM_NUMBER || '')) return null;
  return { origin };
}

function registerUrgentCalls(app, { pool, requireAuth, sendApiError, env = process.env,
  clientFactory = () => twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN,
    { timeout: 10000, autoRetry: false }) }) {
  const wrap = handler => async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try { await handler(req, res); }
    catch (error) {
      if (error instanceof AuthError) return sendApiError(res, error, error.message);
      console.error('Échec du service d’appel urgent.', {
        code: Number.isInteger(error.code) ? error.code : null
      });
      sendApiError(res, new AuthError(503, 'L’appel urgent n’a pas pu être confirmé. Vérifiez la situation avant de réessayer.'));
    }
  };
  function configured() {
    const config = configuration(env);
    if (!config) throw new AuthError(503, 'Les appels urgents ne sont pas activés. Appelez directement votre aidant ou les secours.');
    return config;
  }
  function role(req, value) {
    if (req.authUser.role !== value) throw new AuthError(403, 'Cette fonction n’est pas disponible pour ce compte.');
  }
  const eligible = `
    JOIN app_users aidant ON aidant.id = preference.user_id
    JOIN app_aidant_senior_links link ON link.aidant_user_id = aidant.id
    JOIN app_users senior ON senior.senior_id = link.senior_profile_id
    WHERE senior.id = $1 AND senior.role = 'senior' AND senior.is_active = TRUE
      AND link.suspended_at IS NULL AND aidant.role = 'aidant' AND aidant.is_active = TRUE
      AND (NOT aidant.is_legal_guardian OR aidant.guardian_verification_status = 'approved')
      AND preference.enabled = TRUE AND preference.verified_at IS NOT NULL`;

  app.get('/api/urgent-calls/config', requireAuth, wrap(async (req, res) => {
    if (!['senior', 'aidant'].includes(req.authUser.role)) throw new AuthError(403, 'Compte non autorisé.');
    const enabled = Boolean(configuration(env));
    if (req.authUser.role === 'senior') {
      const { rows } = await pool.query(`SELECT aidant.id, aidant.name
        FROM app_urgent_call_preferences preference ${eligible} ORDER BY aidant.name, aidant.id`,
      [req.authUser.id]);
      return res.json({ enabled, aidants: rows });
    }
    const { rows } = await pool.query(
      'SELECT phone, enabled, verified_at FROM app_urgent_call_preferences WHERE user_id = $1',
      [req.authUser.id]);
    res.json({ enabled, phone: rows[0]?.phone || '', consent: rows[0]?.enabled === true,
      verified: Boolean(rows[0]?.verified_at),
      serviceNumber: enabled ? env.TWILIO_FROM_NUMBER : null });
  }));

  app.post('/api/urgent-calls/verification', requireAuth, wrap(async (req, res) => {
    role(req, 'aidant');
    configured();
    const { phone, consent } = req.body || {};
    if (typeof phone !== 'string' || !PHONE.test(phone) || consent !== true) {
      throw new AuthError(400, 'Indiquez votre numéro international et acceptez les appels urgents.');
    }
    const challengeId = randomUUID();
    const { rows } = await pool.query(`
      INSERT INTO app_urgent_call_preferences (user_id, phone, challenge_id)
      VALUES ($1, $2, $3)
      ON CONFLICT (user_id) DO UPDATE SET phone = $2, challenge_id = $3,
        enabled = FALSE, verified_at = NULL, verification_attempts = 0,
        requested_at = CURRENT_TIMESTAMP,
        request_count = CASE WHEN app_urgent_call_preferences.window_started_at < CURRENT_TIMESTAMP - INTERVAL '1 hour'
          THEN 1 ELSE app_urgent_call_preferences.request_count + 1 END,
        window_started_at = CASE WHEN app_urgent_call_preferences.window_started_at < CURRENT_TIMESTAMP - INTERVAL '1 hour'
          THEN CURRENT_TIMESTAMP ELSE app_urgent_call_preferences.window_started_at END
      WHERE app_urgent_call_preferences.requested_at < CURRENT_TIMESTAMP - INTERVAL '1 minute'
        AND (app_urgent_call_preferences.window_started_at < CURRENT_TIMESTAMP - INTERVAL '1 hour'
          OR app_urgent_call_preferences.request_count < 5)
      RETURNING user_id`, [req.authUser.id, phone, challengeId]);
    if (!rows.length) throw new AuthError(429, 'Attendez avant de demander un autre code.');
    await clientFactory().verify.v2.services(env.TWILIO_VERIFY_SERVICE_SID)
      .verifications.create({ to: phone, channel: 'sms' });
    res.json({ challengeId });
  }));

  app.post('/api/urgent-calls/verification/confirm', requireAuth, wrap(async (req, res) => {
    role(req, 'aidant');
    configured();
    const { challengeId, code, consent } = req.body || {};
    if (typeof challengeId !== 'string' || !UUID.test(challengeId) ||
        typeof code !== 'string' || !/^\d{6}$/.test(code) || consent !== true) {
      throw new AuthError(400, 'Saisissez les six chiffres reçus et confirmez votre accord.');
    }
    const { rows } = await pool.query(`
      UPDATE app_urgent_call_preferences SET verification_attempts = verification_attempts + 1
      WHERE user_id = $1 AND challenge_id = $2 AND verified_at IS NULL
        AND requested_at > CURRENT_TIMESTAMP - INTERVAL '10 minutes' AND verification_attempts < 5
      RETURNING phone`, [req.authUser.id, challengeId]);
    if (!rows.length) throw new AuthError(409, 'Demandez un nouveau code de vérification.');
    const check = await clientFactory().verify.v2.services(env.TWILIO_VERIFY_SERVICE_SID)
      .verificationChecks.create({ to: rows[0].phone, code });
    if (check.status !== 'approved') throw new AuthError(400, 'Code incorrect ou expiré.');
    const saved = await pool.query(`
      UPDATE app_urgent_call_preferences SET enabled = TRUE, verified_at = CURRENT_TIMESTAMP
      WHERE user_id = $1 AND challenge_id = $2 AND phone = $3 RETURNING user_id`,
    [req.authUser.id, challengeId, rows[0].phone]);
    if (!saved.rows.length) throw new AuthError(409, 'Votre choix a changé. Recommencez la vérification.');
    res.json({ verified: true });
  }));

  app.delete('/api/urgent-calls/preferences', requireAuth, wrap(async (req, res) => {
    role(req, 'aidant');
    await pool.query(`UPDATE app_urgent_call_preferences SET enabled = FALSE,
      phone = '', verified_at = NULL, challenge_id = $2 WHERE user_id = $1`,
    [req.authUser.id, randomUUID()]);
    res.json({ disabled: true });
  }));

  app.post('/api/urgent-calls', requireAuth, wrap(async (req, res) => {
    role(req, 'senior');
    const config = configured();
    const { aidantIds, confirmed } = req.body || {};
    if (confirmed !== true || !Array.isArray(aidantIds) || aidantIds.length < 1 || aidantIds.length > 3 ||
        aidantIds.some(id => typeof id !== 'string' || !UUID.test(id)) ||
        new Set(aidantIds).size !== aidantIds.length) {
      throw new AuthError(400, 'Choisissez de un à trois aidants dans l’ordre d’appel et confirmez.');
    }
    const db = await pool.connect();
    let callId;
    try {
      await db.query('BEGIN');
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`urgent:${req.authUser.id}`]);
      await db.query(`DELETE FROM app_urgent_calls WHERE created_at < CURRENT_TIMESTAMP - INTERVAL '1 day'`);
      const recent = await db.query(`SELECT id FROM app_urgent_calls WHERE senior_user_id = $1
        AND (created_at > CURRENT_TIMESTAMP - INTERVAL '1 minute'
          OR (created_at > CURRENT_TIMESTAMP - INTERVAL '2 minutes' AND status = 'prepared')
          OR (created_at > CURRENT_TIMESTAMP - INTERVAL '10 minutes' AND status = 'calling')
          OR (status = 'accepted' AND COALESCE(accepted_at, created_at + INTERVAL '10 minutes')
            > CURRENT_TIMESTAMP - INTERVAL '11 minutes'))`,
      [req.authUser.id]);
      const count = await db.query(`SELECT COUNT(*)::int AS count FROM app_urgent_calls
        WHERE senior_user_id = $1 AND created_at > CURRENT_TIMESTAMP - INTERVAL '1 hour'`, [req.authUser.id]);
      if (recent.rows.length || count.rows[0].count >= 3) {
        throw new AuthError(429, 'Un appel est déjà en cours ou la limite est atteinte. Appelez directement votre aidant ou les secours.');
      }
      const targets = await db.query(`SELECT aidant.id, preference.phone
        FROM app_urgent_call_preferences preference ${eligible} AND aidant.id = ANY($2::uuid[])
        FOR SHARE OF preference, aidant, senior, link`, [req.authUser.id, aidantIds]);
      if (targets.rows.length !== aidantIds.length) throw new AuthError(409, 'Un aidant n’est plus disponible ou n’a pas accepté les appels.');
      callId = randomUUID();
      await db.query(`INSERT INTO app_urgent_calls (id, senior_user_id, session_token_hash) VALUES ($1, $2, $3)`,
      [callId, req.authUser.id, createHash('sha256').update(req.authToken).digest('hex')]);
      for (const [position, id] of aidantIds.entries()) {
        await db.query(`INSERT INTO app_urgent_call_targets (call_id, position, aidant_user_id, phone)
          VALUES ($1, $2, $3, $4)`, [callId, position, id, targets.rows.find(row => row.id === id).phone]);
      }
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally { db.release(); }
    const token = new twilio.jwt.AccessToken(env.TWILIO_ACCOUNT_SID, env.TWILIO_API_KEY,
      env.TWILIO_API_SECRET, { identity: `urgent-${req.authUser.id}`, ttl: 600 });
    token.addGrant(new twilio.jwt.AccessToken.VoiceGrant({ outgoingApplicationSid: env.TWILIO_VOICE_APP_SID }));
    res.status(201).json({ callId, token: token.toJwt(), origin: config.origin });
  }));

  app.get('/api/urgent-calls/:id', requireAuth, wrap(async (req, res) => {
    role(req, 'senior');
    if (!UUID.test(req.params.id)) throw new AuthError(400, 'Appel invalide.');
    const { rows } = await pool.query(`SELECT CASE
      WHEN status = 'prepared' AND created_at <= CURRENT_TIMESTAMP - INTERVAL '2 minutes' THEN 'ended'
      WHEN status <> 'accepted' AND created_at < CURRENT_TIMESTAMP - INTERVAL '10 minutes' THEN 'ended'
      WHEN status = 'accepted' AND COALESCE(accepted_at, created_at + INTERVAL '10 minutes')
        <= CURRENT_TIMESTAMP - INTERVAL '11 minutes' THEN 'ended'
      ELSE status END AS status
      FROM app_urgent_calls WHERE id = $1 AND senior_user_id = $2`, [req.params.id, req.authUser.id]);
    if (!rows.length) throw new AuthError(404, 'Appel introuvable.');
    res.json({ status: rows[0].status });
  }));

  app.post('/api/urgent-calls/:id/cancel', requireAuth, wrap(async (req, res) => {
    role(req, 'senior');
    if (!UUID.test(req.params.id)) throw new AuthError(400, 'Appel invalide.');
    const { rows } = await pool.query(`UPDATE app_urgent_calls SET status = 'ended'
      WHERE id = $1 AND senior_user_id = $2 RETURNING parent_sid`, [req.params.id, req.authUser.id]);
    if (!rows.length) throw new AuthError(404, 'Appel introuvable.');
    if (rows[0].parent_sid) {
      configured();
      await clientFactory().calls(rows[0].parent_sid).update({ status: 'completed' });
    }
    res.json({ ended: true });
  }));

  const webhook = express.Router();
  webhook.use(express.urlencoded({ extended: false, limit: '8kb' }));
  webhook.use((req, res, next) => {
    const config = configuration(env);
    if (!config) return res.sendStatus(503);
    if (!req.is('application/x-www-form-urlencoded') || !req.body ||
        req.body.AccountSid !== env.TWILIO_ACCOUNT_SID ||
        !twilio.validateRequest(env.TWILIO_AUTH_TOKEN, req.get('X-Twilio-Signature') || '',
          `${config.origin}${req.originalUrl}`, req.body)) return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    next();
  });
  const xml = (res, response) => res.type('text/xml').send(response.toString());
  const stop = res => {
    const response = new twilio.twiml.VoiceResponse();
    response.hangup();
    return xml(res, response);
  };
  const hook = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      console.error('Échec du traitement d’un appel urgent.', { name: error.name });
      res.sendStatus(503);
    }
  };
  const targetSql = `SELECT target.*, senior.name, call.parent_sid, call.status
      FROM app_urgent_call_targets target
      JOIN app_urgent_calls call ON call.id = target.call_id
      JOIN app_users senior ON senior.id = call.senior_user_id
      JOIN app_urgent_call_preferences preference ON preference.user_id = target.aidant_user_id
      JOIN app_users aidant ON aidant.id = target.aidant_user_id
      JOIN app_aidant_senior_links link ON link.aidant_user_id = aidant.id AND link.senior_profile_id = senior.senior_id
      WHERE call.id = $1 AND target.position = $2 AND call.status = 'calling'
        AND call.created_at > CURRENT_TIMESTAMP - INTERVAL '10 minutes'
        AND EXISTS (SELECT 1 FROM app_sessions session WHERE session.token_hash = call.session_token_hash
          AND session.user_id = senior.id AND session.expires_at > CURRENT_TIMESTAMP)
        AND senior.is_active = TRUE AND aidant.is_active = TRUE AND link.suspended_at IS NULL
        AND aidant.role = 'aidant'
        AND (NOT aidant.is_legal_guardian OR aidant.guardian_verification_status = 'approved')
        AND preference.enabled = TRUE AND preference.verified_at IS NOT NULL AND preference.phone = target.phone`;
  const targetFor = async (id, position) => {
    if (!UUID.test(id || '') || !/^[0-2]$/.test(String(position))) return null;
    const { rows } = await pool.query(targetSql, [id, Number(position)]);
    return rows[0];
  };
  const hookUrl = (id, position, action) =>
    `${configured().origin}/api/urgent-call-hooks/${id}/${position}/${action}`;
  async function dial(res, id, start) {
    for (let position = start; position < 3; position++) {
      const target = await targetFor(id, position);
      if (!target) continue;
      const claimed = await pool.query(`UPDATE app_urgent_calls SET dial_position = $2
        WHERE id = $1 AND status = 'calling' AND dial_position < $2 RETURNING id`, [id, position]);
      if (!claimed.rows.length) return stop(res);
      const response = new twilio.twiml.VoiceResponse();
      response.dial({ callerId: env.TWILIO_FROM_NUMBER, timeout: 25, timeLimit: 600,
        answerOnBridge: true, action: hookUrl(id, position, 'next'), method: 'POST' })
        .number({ url: hookUrl(id, position, 'whisper'), method: 'POST' }, target.phone);
      return xml(res, response);
    }
    await pool.query(`UPDATE app_urgent_calls SET status = 'unanswered'
      WHERE id = $1 AND status = 'calling'`, [id]);
    const response = new twilio.twiml.VoiceResponse();
    response.say({ language: 'fr-FR' }, 'Aucun aidant n’a accepté. En cas de danger immédiat, appelez les secours.');
    response.hangup();
    xml(res, response);
  }
  webhook.post('/voice', hook(async (req, res) => {
    const { RequestId, From, CallSid } = req.body;
    if (!UUID.test(RequestId || '') || !/^CA[0-9a-f]{32}$/i.test(CallSid || '')) return stop(res);
    const { rows } = await pool.query(`UPDATE app_urgent_calls call SET parent_sid = $2, status = 'calling'
      FROM app_users senior WHERE call.id = $1 AND senior.id = call.senior_user_id
        AND senior.is_active = TRUE AND $3 = 'client:urgent-' || senior.id::text
        AND call.status = 'prepared' AND call.parent_sid IS NULL
        AND EXISTS (SELECT 1 FROM app_sessions session WHERE session.token_hash = call.session_token_hash
          AND session.user_id = senior.id AND session.expires_at > CURRENT_TIMESTAMP)
        AND call.created_at > CURRENT_TIMESTAMP - INTERVAL '2 minutes' RETURNING call.id`,
    [RequestId, CallSid, From]);
    if (!rows.length) return stop(res);
    await dial(res, RequestId, 0);
  }));
  webhook.post('/:id/:position/whisper', hook(async (req, res) => {
    const target = await targetFor(req.params.id, req.params.position);
    if (!target) return stop(res);
    const current = await pool.query(`SELECT id FROM app_urgent_calls
      WHERE id = $1 AND dial_position = $2 AND status = 'calling'`, [req.params.id, Number(req.params.position)]);
    if (!current.rows.length) return stop(res);
    const response = new twilio.twiml.VoiceResponse();
    response.gather({ numDigits: 1, timeout: 8, action: hookUrl(req.params.id, req.params.position, 'accept'),
      method: 'POST' }).say({ language: 'fr-FR' },
    `Appel urgent de ${target.name}. Appuyez sur 1 pour parler avec cette personne.`);
    response.hangup();
    xml(res, response);
  }));
  webhook.post('/:id/:position/accept', hook(async (req, res) => {
    const target = await targetFor(req.params.id, req.params.position);
    if (!target || req.body.Digits !== '1') return stop(res);
    const { rows } = await pool.query(`UPDATE app_urgent_calls SET status = 'accepted', accepted_by = $3,
      accepted_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND status = 'calling' AND dial_position = $2
        AND EXISTS (SELECT 1 FROM (${targetSql}) eligible) RETURNING id`,
    [req.params.id, Number(req.params.position), target.aidant_user_id]);
    if (!rows.length) return stop(res);
    const response = new twilio.twiml.VoiceResponse();
    response.say({ language: 'fr-FR' }, 'Vous allez être mis en relation.');
    xml(res, response);
  }));
  webhook.post('/:id/:position/next', hook(async (req, res) => {
    if (!UUID.test(req.params.id) || !/^[0-2]$/.test(req.params.position)) return stop(res);
    const { rows } = await pool.query(`SELECT status FROM app_urgent_calls
      WHERE id = $1 AND parent_sid = $2 AND dial_position = $3`,
    [req.params.id, req.body.CallSid, Number(req.params.position)]);
    if (!rows.length) return stop(res);
    if (rows[0].status === 'accepted') {
      await pool.query(`UPDATE app_urgent_calls SET status = 'ended' WHERE id = $1 AND status = 'accepted'`, [req.params.id]);
      return stop(res);
    }
    if (rows[0].status !== 'calling') return stop(res);
    await dial(res, req.params.id, Number(req.params.position) + 1);
  }));
  app.use('/api/urgent-call-hooks', webhook);
}

module.exports = { registerUrgentCalls, configuration };
