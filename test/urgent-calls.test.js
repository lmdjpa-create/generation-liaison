const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { randomUUID, createHash } = require('node:crypto');
const express = require('express');
const twilio = require('twilio');
const { PGlite } = require('@electric-sql/pglite');
const { createAuthService, AuthError } = require('../auth');
const { registerUrgentCalls, configuration } = require('../urgent-calls');

const env = {
  URGENT_CALLS_ENABLED: 'true',
  URGENT_CALL_PUBLIC_URL: 'https://calls.example.test',
  TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`,
  TWILIO_AUTH_TOKEN: 'isolated-test-secret',
  TWILIO_FROM_NUMBER: '+33123456789',
  TWILIO_API_KEY: `SK${'b'.repeat(32)}`,
  TWILIO_API_SECRET: 'isolated-api-secret',
  TWILIO_VOICE_APP_SID: `AP${'c'.repeat(32)}`,
  TWILIO_VERIFY_SERVICE_SID: `VA${'d'.repeat(32)}`
};
let db, server, origin;
let verificationStatus = 'approved';
let failProvider = false;
const providerCalls = [];
const hash = token => createHash('sha256').update(token).digest('hex');

before(async () => {
  db = new PGlite();
  await db.waitReady;
  const pool = {
    async query(sql, args) {
      // PGlite has no competing connections; production uses PostgreSQL advisory locks.
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('CREATE TABLE IF NOT EXISTS senior_profiles')) {
        await db.exec(sql);
        return { rows: [] };
      }
      return db.query(sql, args);
    },
    async connect() { return { query: this.query.bind(this), release() {} }; }
  };
  await createAuthService(pool).authenticate('0'.repeat(64));
  const app = express();
  app.use(express.json());
  registerUrgentCalls(app, {
    pool, env,
    requireAuth: async (req, res, next) => {
      const token = req.get('Authorization')?.replace(/^Bearer /, '');
      if (!token) return res.sendStatus(401);
      const { rows } = await db.query(`SELECT u.* FROM app_users u JOIN app_sessions s ON s.user_id = u.id
        WHERE s.token_hash = $1 AND u.is_active = TRUE AND s.expires_at > CURRENT_TIMESTAMP`, [hash(token)]);
      if (!rows.length) return res.sendStatus(401);
      req.authUser = rows[0];
      req.authToken = token;
      next();
    },
    sendApiError(res, error, message) {
      if (!(error instanceof AuthError) && !failProvider) console.error(error.message);
      res.status(error instanceof AuthError ? error.status : 500).json({
        error: error instanceof AuthError ? error.message : message
      });
    },
    clientFactory: () => ({
      verify: { v2: { services: () => ({
        verifications: { create: async options => {
          providerCalls.push(options);
          if (failProvider) throw new Error('private provider failure');
        } },
        verificationChecks: { create: async () => ({ status: verificationStatus }) }
      }) } },
      calls: sid => ({ update: async options => { providerCalls.push({ sid, ...options }); } })
    })
  });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise(resolve => server.close(resolve));
  await db.close();
});
async function user(role) {
  const id = randomUUID(), profile = randomUUID(), token = randomUUID().replaceAll('-', '').repeat(2);
  await db.query('INSERT INTO senior_profiles (id, name) VALUES ($1, $2)', [profile, 'Marie & <Paul>']);
  await db.query(`INSERT INTO app_users (id, senior_id, name, email, role, password_salt, password_hash)
    VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, profile, 'Marie & <Paul>', `${id}@example.test`, role, '0'.repeat(32), '0'.repeat(128)]);
  await db.query(`INSERT INTO app_sessions (token_hash, user_id, expires_at)
    VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 day')`, [hash(token), id]);
  return { id, profile, token };
}
async function fixture() {
  const senior = await user('senior'), first = await user('aidant'), second = await user('aidant');
  for (const [index, aidant] of [first, second].entries()) {
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $3)`, [aidant.id, senior.profile, senior.id]);
    await db.query(`INSERT INTO app_urgent_call_preferences (user_id, phone, enabled, verified_at, challenge_id)
      VALUES ($1, $2, TRUE, CURRENT_TIMESTAMP, $3)`, [aidant.id, `+3312345678${index}`, randomUUID()]);
  }
  return { senior, first, second };
}
async function api(path, account, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(`${origin}/api/urgent-calls${path}`, {
    method, headers: { ...(account ? { Authorization: `Bearer ${account.token}` } : {}),
      'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  return { status: response.status, data: text.startsWith('{') ? JSON.parse(text) : text };
}
const sid = () => `CA${randomUUID().replaceAll('-', '')}`;
async function hook(path, params, signature = true) {
  const body = { AccountSid: env.TWILIO_ACCOUNT_SID, ...params };
  const url = `${env.URGENT_CALL_PUBLIC_URL}/api/urgent-call-hooks${path}`;
  const response = await fetch(`${origin}/api/urgent-call-hooks${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded',
      'X-Twilio-Signature': signature ? twilio.getExpectedTwilioSignature(env.TWILIO_AUTH_TOKEN, url, body) : 'invalid' },
    body: new URLSearchParams(body)
  });
  return { status: response.status, xml: await response.text() };
}
async function prepare(f) {
  const result = await api('', f.senior, { aidantIds: [f.first.id, f.second.id], confirmed: true });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data.callId;
}

test('urgent calls are opt-in, HTTPS-only and require all server credentials', () => {
  assert.ok(configuration(env));
  for (const change of [{ URGENT_CALLS_ENABLED: 'false' }, { TWILIO_API_SECRET: '' },
    { URGENT_CALL_PUBLIC_URL: 'http://calls.example.test' },
    { URGENT_CALL_PUBLIC_URL: 'https://calls.example.test/route' },
    { URGENT_CALL_PUBLIC_URL: 'https://user:password@calls.example.test' }]) {
    assert.equal(configuration({ ...env, ...change }), null);
  }
});

test('verification requires explicit consent, throttles sends, and invalidates old challenges', async () => {
  const aidant = await user('aidant');
  assert.equal((await api('/verification', aidant, { phone: '+33123456789', consent: false })).status, 400);
  assert.equal((await api('/verification', aidant, { phone: '0612345678', consent: true })).status, 400);
  const sent = await api('/verification', aidant, { phone: '+33123456789', consent: true });
  assert.equal(sent.status, 200);
  assert.equal((await api('/config', aidant)).data.consent, false);
  assert.equal((await api('/verification', aidant, { phone: '+33123456789', consent: true })).status, 429);
  verificationStatus = 'pending';
  assert.equal((await api('/verification/confirm', aidant, {
    challengeId: sent.data.challengeId, code: '123456', consent: true
  })).status, 400);
  verificationStatus = 'approved';
  const verified = await api('/verification/confirm', aidant, {
    challengeId: sent.data.challengeId, code: '123456', consent: true
  });
  assert.equal(verified.status, 200);
  assert.equal((await api('/config', aidant)).data.verified, true);
  await api('/preferences', aidant, undefined, 'DELETE');
  assert.equal((await api('/config', aidant)).data.phone, '');
  assert.equal((await api('/verification/confirm', aidant, {
    challengeId: sent.data.challengeId, code: '123456', consent: true
  })).status, 409);
});

test('provider failure never enables an unverified telephone', async () => {
  const aidant = await user('aidant');
  failProvider = true;
  try {
    const response = await api('/verification', aidant, { phone: '+33123456789', consent: true });
    assert.equal(response.status, 503);
    assert.doesNotMatch(response.data.error, /private provider/);
    assert.equal((await api('/config', aidant)).data.consent, false);
  } finally { failProvider = false; }
});

test('only seniors can prepare confirmed calls to verified actively associated aidants', async () => {
  const f = await fixture(), outsider = await user('aidant');
  assert.equal((await api('', null, {})).status, 401);
  assert.equal((await api('', f.first, { aidantIds: [f.second.id], confirmed: true })).status, 403);
  assert.equal((await api('', f.senior, { aidantIds: [f.first.id], confirmed: false })).status, 400);
  assert.equal((await api('', f.senior, { aidantIds: [outsider.id], confirmed: true })).status, 409);
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1`, [f.first.id]);
  assert.equal((await api('', f.senior, { aidantIds: [f.first.id], confirmed: true })).status, 409);
  assert.deepEqual((await api('/config', f.senior)).data.aidants.map(row => row.id), [f.second.id]);
});

test('signed call announces escaped name and requires key 1 before acceptance', async () => {
  const f = await fixture(), id = await prepare(f), parent = sid();
  assert.equal((await api('', f.senior, { aidantIds: [f.first.id], confirmed: true })).status, 429);
  assert.equal((await hook('/voice', { RequestId: id, From: `client:urgent-${f.senior.id}`, CallSid: parent }, false)).status, 403);
  assert.match((await hook('/voice', { RequestId: id, From: `client:urgent-${f.senior.id}`, CallSid: parent })).xml, /<Dial.*answerOnBridge="true".*<Number/);
  const whisper = await hook(`/${id}/0/whisper`, { CallSid: sid() });
  assert.match(whisper.xml, /Appel urgent de Marie &amp; &lt;Paul&gt;/);
  assert.match(whisper.xml, /<Gather.*numDigits="1"/);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'calling');
  assert.match((await hook(`/${id}/0/accept`, { Digits: '1', CallSid: sid() })).xml, /mis en relation/);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'accepted');
  assert.match((await hook(`/${id}/0/next`, { CallSid: parent })).xml, /<Hangup/);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'ended');
  assert.equal((await api(`/${id}`, f.first)).status, 403);
});

test('voicemail, refusal and no acceptance advance without falsely reporting success', async () => {
  const f = await fixture(), id = await prepare(f), parent = sid();
  await hook('/voice', { RequestId: id, From: `client:urgent-${f.senior.id}`, CallSid: parent });
  assert.match((await hook(`/${id}/0/accept`, { Digits: '2', CallSid: sid() })).xml, /<Hangup/);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'calling');
  assert.match((await hook(`/${id}/0/next`, { CallSid: parent })).xml, /\/1\/whisper/);
  assert.match((await hook(`/${id}/0/next`, { CallSid: parent })).xml, /<Hangup/);
  assert.match((await hook(`/${id}/0/accept`, { Digits: '1', CallSid: sid() })).xml, /<Hangup/);
  const exhausted = await hook(`/${id}/1/next`, { CallSid: parent });
  assert.match(exhausted.xml, /Aucun aidant/);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'unanswered');
});

test('expired preparations, revoked originating sessions and the hourly cap block further calls', async () => {
  const f = await fixture(), id = await prepare(f);
  await db.query(`UPDATE app_urgent_calls SET created_at = CURRENT_TIMESTAMP - INTERVAL '3 minutes' WHERE id = $1`, [id]);
  assert.match((await hook('/voice', {
    RequestId: id, From: `client:urgent-${f.senior.id}`, CallSid: sid()
  })).xml, /<Hangup/);
  await db.query(`UPDATE app_urgent_calls SET status = 'ended' WHERE id = $1`, [id]);
  for (let index = 0; index < 2; index++) {
    const next = await prepare(f);
    await db.query(`UPDATE app_urgent_calls SET status = 'ended',
      created_at = CURRENT_TIMESTAMP - INTERVAL '2 minutes' WHERE id = $1`, [next]);
  }
  assert.equal((await api('', f.senior, { aidantIds: [f.first.id], confirmed: true })).status, 429);
  const other = await fixture(), otherId = await prepare(other), parent = sid();
  await hook('/voice', { RequestId: otherId, From: `client:urgent-${other.senior.id}`, CallSid: parent });
  await db.query('DELETE FROM app_sessions WHERE user_id = $1', [other.senior.id]);
  assert.match((await hook(`/${otherId}/0/accept`, { Digits: '1', CallSid: sid() })).xml, /<Hangup/);
});

test('an expired unused preparation no longer prevents another urgent call', async () => {
  const f = await fixture(), id = await prepare(f);
  await db.query(`UPDATE app_urgent_calls SET created_at = CURRENT_TIMESTAMP - INTERVAL '3 minutes' WHERE id = $1`, [id]);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'ended');
  const next = await api('', f.senior, { aidantIds: [f.first.id], confirmed: true });
  assert.equal(next.status, 201);
  assert.notEqual(next.data.callId, id);
});

test('an ongoing call continues to block another urgent call after preparation expiry', async () => {
  const f = await fixture(), id = await prepare(f), parent = sid();
  await hook('/voice', { RequestId: id, From: `client:urgent-${f.senior.id}`, CallSid: parent });
  await db.query(`UPDATE app_urgent_calls SET created_at = CURRENT_TIMESTAMP - INTERVAL '3 minutes' WHERE id = $1`, [id]);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'calling');
  assert.equal((await api('', f.senior, { aidantIds: [f.second.id], confirmed: true })).status, 429);
});

test('an accepted call remains active beyond ten minutes from preparation', async () => {
  const f = await fixture(), id = await prepare(f), parent = sid();
  await hook('/voice', { RequestId: id, From: `client:urgent-${f.senior.id}`, CallSid: parent });
  assert.match((await hook(`/${id}/0/accept`, { Digits: '1', CallSid: sid() })).xml, /mis en relation/);
  await db.query(`UPDATE app_urgent_calls SET created_at = CURRENT_TIMESTAMP - INTERVAL '22 minutes' WHERE id = $1`, [id]);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'accepted');
  assert.equal((await api('', f.senior, { aidantIds: [f.second.id], confirmed: true })).status, 429);
  await hook(`/${id}/0/next`, { CallSid: parent });
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'ended');
  assert.equal((await api('', f.senior, { aidantIds: [f.second.id], confirmed: true })).status, 201);
});

test('stale accepted calls expire using acceptance time, including legacy records', async () => {
  const f = await fixture(), id = await prepare(f), parent = sid();
  await hook('/voice', { RequestId: id, From: `client:urgent-${f.senior.id}`, CallSid: parent });
  await hook(`/${id}/0/accept`, { Digits: '1', CallSid: sid() });
  await db.query(`UPDATE app_urgent_calls SET created_at = CURRENT_TIMESTAMP - INTERVAL '12 minutes',
    accepted_at = CURRENT_TIMESTAMP - INTERVAL '11 minutes 30 seconds' WHERE id = $1`, [id]);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'ended');
  await db.query(`UPDATE app_urgent_calls SET accepted_at = NULL WHERE id = $1`, [id]);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'accepted');
  assert.equal((await api('', f.senior, { aidantIds: [f.first.id], confirmed: true })).status, 429);
  await db.query(`UPDATE app_urgent_calls SET created_at = CURRENT_TIMESTAMP - INTERVAL '22 minutes' WHERE id = $1`, [id]);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'ended');
  assert.equal((await api('', f.senior, { aidantIds: [f.first.id], confirmed: true })).status, 201);
});

test('verification permits no more than five guesses or five sends within one hour', async () => {
  const aidant = await user('aidant');
  const sent = await api('/verification', aidant, { phone: '+33123456789', consent: true });
  verificationStatus = 'pending';
  try {
    for (let index = 0; index < 5; index++) {
      assert.equal((await api('/verification/confirm', aidant, {
        challengeId: sent.data.challengeId, code: '000000', consent: true
      })).status, 400);
    }
    assert.equal((await api('/verification/confirm', aidant, {
      challengeId: sent.data.challengeId, code: '000000', consent: true
    })).status, 409);
    await db.query(`UPDATE app_urgent_call_preferences SET request_count = 5,
      requested_at = CURRENT_TIMESTAMP - INTERVAL '2 minutes' WHERE user_id = $1`, [aidant.id]);
    assert.equal((await api('/verification', aidant, { phone: '+33123456789', consent: true })).status, 429);
  } finally { verificationStatus = 'approved'; }
});

test('phone or consent changes are rechecked before dial and before acceptance', async () => {
  const f = await fixture(), id = await prepare(f), parent = sid();
  await db.query('UPDATE app_urgent_call_preferences SET phone = $2 WHERE user_id = $1', [f.first.id, '+33987654321']);
  const started = await hook('/voice', { RequestId: id, From: `client:urgent-${f.senior.id}`, CallSid: parent });
  assert.match(started.xml, /\/1\/whisper/);
  await api('/preferences', f.second, undefined, 'DELETE');
  assert.match((await hook(`/${id}/1/accept`, { Digits: '1', CallSid: sid() })).xml, /<Hangup/);
  assert.equal((await api(`/${id}`, f.senior)).data.status, 'calling');
});

test('a call cannot be claimed by another identity, replayed, or started after logout', async () => {
  const f = await fixture(), id = await prepare(f), parent = sid();
  assert.match((await hook('/voice', { RequestId: id, From: `client:urgent-${f.first.id}`, CallSid: parent })).xml, /<Hangup/);
  await db.query('DELETE FROM app_sessions WHERE user_id = $1', [f.senior.id]);
  assert.match((await hook('/voice', { RequestId: id, From: `client:urgent-${f.senior.id}`, CallSid: parent })).xml, /<Hangup/);
  const second = await fixture(), secondId = await prepare(second);
  await hook('/voice', { RequestId: secondId, From: `client:urgent-${second.senior.id}`, CallSid: parent });
  assert.match((await hook('/voice', { RequestId: secondId, From: `client:urgent-${second.senior.id}`, CallSid: sid() })).xml, /<Hangup/);
});

test('cancel stops the provider call and prevents further failover', async () => {
  const f = await fixture(), id = await prepare(f), parent = sid();
  await hook('/voice', { RequestId: id, From: `client:urgent-${f.senior.id}`, CallSid: parent });
  const cancelled = await api(`/${id}/cancel`, f.senior, {}, 'POST');
  assert.equal(cancelled.status, 200);
  assert.deepEqual(providerCalls.at(-1), { sid: parent, status: 'completed' });
  assert.match((await hook(`/${id}/0/next`, { CallSid: parent })).xml, /<Hangup/);
  const stranger = await user('senior');
  assert.equal((await api(`/${id}/cancel`, stranger, {})).status, 404);
});
