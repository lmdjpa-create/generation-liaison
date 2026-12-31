const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { randomUUID, createHash } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createAuthService } = require('../auth');
const { createPersonalGoogleConnection } = require('../personal-google-connection');

let db;
let pool;

before(async () => {
  db = new PGlite();
  await db.waitReady;
  pool = {
    async query(sql, params) {
      if (!params && sql.includes(';')) {
        const results = await db.exec(sql);
        return results[results.length - 1];
      }
      return db.query(sql, params);
    },
    async connect() { return { query: this.query.bind(this), release() {} }; }
  };
  await createAuthService(pool).ensureSchema();
});

after(async () => db.close());

async function fixture() {
  const userId = randomUUID();
  const profile = randomUUID();
  const sessionHash = createHash('sha256').update(randomUUID()).digest('hex');
  await pool.query(`INSERT INTO senior_profiles (id, name) VALUES ($1, 'Alice')`, [profile]);
  await pool.query(`INSERT INTO app_users (id, senior_id, name, email, role, password_salt, password_hash,
      google_calendar_refresh_token)
    VALUES ($1, $2, 'Alice', $3, 'senior', $4, $5, 'professional-token')`,
  [userId, profile, `${userId}@example.test`, '0'.repeat(32), '0'.repeat(128)]);
  await pool.query(`INSERT INTO app_sessions (token_hash, user_id, expires_at)
    VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 hour')`, [sessionHash, userId]);
  let identity = { subject: 'google-subject', refreshToken: 'first-token' };
  let duringExchange = async () => {};
  let duringList = async () => {};
  const calendar = {
    personalAuthorizationUrl: state => `https://accounts.example.test/auth?state=${state}`,
    async exchangePersonalAuthorizationCode() { await duringExchange(); return identity; },
    encryptRefreshToken: token => `protected:${token}`,
    decryptRefreshToken: token => token.replace(/^protected:/, ''),
    async getPersonalAccessToken(token) { return `access:${token}`; },
    async listPersonalCalendars() {
      await duringList();
      return [
        { id: 'my-calendar', name: 'Personnel', accessRole: 'owner', canSync: true },
        { id: 'read-only', name: 'Famille', accessRole: 'reader', canSync: false }
      ];
    }
  };
  const service = createPersonalGoogleConnection({ pool, calendar });
  const begin = async () => {
    const result = await service.begin({ userId, sessionHash, consent: true });
    return new URL(result.authorizationUrl).searchParams.get('state');
  };
  return {
    userId, sessionHash, service, begin,
    setIdentity(value) { identity = value; },
    setDuringExchange(value) { duringExchange = value; },
    setDuringList(value) { duringList = value; }
  };
}

test('personal Google connection requires consent and the owner’s live session', async () => {
  const f = await fixture();
  await assert.rejects(f.service.begin({ userId: f.userId, sessionHash: f.sessionHash, consent: false }),
    error => error.status === 400);
  await assert.rejects(f.service.begin({ userId: randomUUID(), sessionHash: f.sessionHash, consent: true }),
    error => error.status === 401);
  await pool.query('UPDATE app_sessions SET expires_at = CURRENT_TIMESTAMP WHERE token_hash = $1', [f.sessionHash]);
  await assert.rejects(f.begin(), error => error.status === 401);
  assert.equal((await pool.query('SELECT state_hash FROM app_personal_google_oauth_states WHERE owner_user_id = $1',
    [f.userId])).rows.length, 0);
});

test('expired authorization and ineligible accounts cannot connect', async () => {
  const f = await fixture();
  const state = await f.begin();
  await pool.query(`UPDATE app_personal_google_oauth_states SET expires_at = CURRENT_TIMESTAMP
    WHERE owner_user_id = $1`, [f.userId]);
  await assert.rejects(f.service.complete({ state, code: 'code' }), error => error.status === 409);
  await pool.query(`UPDATE app_users SET role = 'aidant', is_legal_guardian = TRUE,
    guardian_verification_status = 'pending' WHERE id = $1`, [f.userId]);
  await assert.rejects(f.begin(), error => error.status === 401);
  assert.equal((await pool.query('SELECT owner_user_id FROM app_personal_google_connections WHERE owner_user_id = $1',
    [f.userId])).rows.length, 0);
});

test('personal connection is one-use and cannot replace another Google account', async () => {
  const f = await fixture();
  const state = await f.begin();
  assert.deepEqual(await f.service.complete({ state, code: 'code' }), { userId: f.userId });
  await assert.rejects(f.service.complete({ state, code: 'code' }), error => error.status === 409);
  let stored = await pool.query('SELECT google_subject, refresh_token FROM app_personal_google_connections WHERE owner_user_id = $1',
    [f.userId]);
  assert.deepEqual(stored.rows, [{ google_subject: 'google-subject', refresh_token: 'protected:first-token' }]);
  f.setIdentity({ subject: 'different-account', refreshToken: 'other-token' });
  await assert.rejects(f.service.complete({ state: await f.begin(), code: 'code' }), error => error.status === 409);
  f.setIdentity({ subject: 'google-subject', refreshToken: 'second-token' });
  await f.service.complete({ state: await f.begin(), code: 'code' });
  stored = await pool.query('SELECT google_subject, refresh_token FROM app_personal_google_connections WHERE owner_user_id = $1',
    [f.userId]);
  assert.deepEqual(stored.rows, [{ google_subject: 'google-subject', refresh_token: 'protected:second-token' }]);
  assert.equal((await pool.query('SELECT google_calendar_refresh_token FROM app_users WHERE id = $1',
    [f.userId])).rows[0].google_calendar_refresh_token, 'professional-token');
});

test('sign-out during Google authorization prevents saving the connection', async () => {
  const f = await fixture();
  const state = await f.begin();
  f.setDuringExchange(() => pool.query('DELETE FROM app_sessions WHERE token_hash = $1', [f.sessionHash]));
  await assert.rejects(f.service.complete({ state, code: 'code' }), error => error.status === 409);
  assert.equal((await pool.query('SELECT owner_user_id FROM app_personal_google_connections WHERE owner_user_id = $1',
    [f.userId])).rows.length, 0);
});

test('calendar selection requires explicit consent and write access to the current account', async () => {
  const f = await fixture();
  await f.service.complete({ state: await f.begin(), code: 'code' });
  const args = { userId: f.userId, sessionHash: f.sessionHash };
  const available = await f.service.listCalendars(args);
  assert.deepEqual(available.calendars.map(item => item.id), ['my-calendar', 'read-only']);
  assert.equal('connection' in available, false);
  await assert.rejects(f.service.selectCalendar({ ...args, calendarId: 'my-calendar', consent: false }),
    error => error.status === 400);
  for (const calendarId of ['read-only', 'another-account']) {
    await assert.rejects(f.service.selectCalendar({ ...args, calendarId, consent: true }),
      error => error.status === 409);
  }
  await assert.rejects(f.service.listCalendars({ ...args, userId: randomUUID() }),
    error => error.status === 401);
  assert.deepEqual(await f.service.selectCalendar({ ...args, calendarId: 'my-calendar', consent: true }),
    { calendarId: 'my-calendar' });
  await f.service.selectCalendar({ ...args, calendarId: 'my-calendar', consent: true });
  assert.deepEqual((await pool.query(`SELECT calendar_id FROM app_personal_google_calendars WHERE owner_user_id = $1`,
    [f.userId])).rows, [{ calendar_id: 'my-calendar' }]);
});

test('a session or Google connection change during listing prevents selection', async () => {
  const f = await fixture();
  await f.service.complete({ state: await f.begin(), code: 'code' });
  const args = { userId: f.userId, sessionHash: f.sessionHash, calendarId: 'my-calendar', consent: true };
  f.setDuringList(() => pool.query(`UPDATE app_personal_google_connections SET refresh_token = 'protected:new'
    WHERE owner_user_id = $1`, [f.userId]));
  await assert.rejects(f.service.selectCalendar(args), error => error.status === 409);
  assert.equal((await pool.query(`SELECT calendar_id FROM app_personal_google_calendars WHERE owner_user_id = $1`,
    [f.userId])).rows.length, 0);
  f.setDuringList(() => pool.query('DELETE FROM app_sessions WHERE token_hash = $1', [f.sessionHash]));
  await assert.rejects(f.service.selectCalendar(args), error => error.status === 401);
});

test('deselecting an agenda clears only its staged data and leaves personal events intact', async () => {
  const f = await fixture();
  await f.service.complete({ state: await f.begin(), code: 'code' });
  const args = { userId: f.userId, sessionHash: f.sessionHash };
  await f.service.selectCalendar({ ...args, calendarId: 'my-calendar', consent: true });
  await pool.query(`INSERT INTO app_personal_google_calendars (owner_user_id, calendar_id, consent_id)
    VALUES ($1, 'another', $2)`, [f.userId, randomUUID()]);
  const eventId = randomUUID();
  await pool.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
    VALUES ($1, $2, 'Rendez-vous', '2030-01-01T10:00:00Z', 30)`, [eventId, f.userId]);
  const removedRun = randomUUID();
  const keptRun = randomUUID();
  await pool.query(`INSERT INTO app_personal_google_import_runs (id, owner_user_id, calendar_id)
    VALUES ($1, $3, 'my-calendar'), ($2, $3, 'another')`, [removedRun, keptRun, f.userId]);
  await pool.query(`INSERT INTO app_personal_google_import_items (run_id, event_id, payload)
    VALUES ($1, 'remote', '{"id":"remote"}')`, [removedRun]);

  await assert.rejects(f.service.revoke({ ...args, calendarId: 'my-calendar', confirmed: false }),
    error => error.status === 400);
  await assert.rejects(f.service.revoke({ ...args, userId: randomUUID(), calendarId: 'my-calendar', confirmed: true }),
    error => error.status === 401);
  assert.deepEqual(await f.service.revoke({ ...args, calendarId: 'my-calendar', confirmed: true }),
    { calendarId: 'my-calendar', selected: false });
  assert.deepEqual((await pool.query('SELECT calendar_id FROM app_personal_google_calendars WHERE owner_user_id = $1',
    [f.userId])).rows, [{ calendar_id: 'another' }]);
  assert.deepEqual((await pool.query('SELECT id FROM app_personal_google_import_runs WHERE owner_user_id = $1',
    [f.userId])).rows, [{ id: keptRun }]);
  assert.equal((await pool.query('SELECT run_id FROM app_personal_google_import_items WHERE run_id = $1',
    [removedRun])).rows.length, 0);
  assert.equal((await pool.query('SELECT id FROM app_personal_events WHERE id = $1', [eventId])).rows.length, 1);
});

test('disconnect prevents an authorization already in flight from reconnecting', async () => {
  const f = await fixture();
  await f.service.complete({ state: await f.begin(), code: 'code' });
  const args = { userId: f.userId, sessionHash: f.sessionHash };
  await f.service.selectCalendar({ ...args, calendarId: 'my-calendar', consent: true });
  const runId = randomUUID();
  await pool.query(`INSERT INTO app_personal_google_import_runs (id, owner_user_id, calendar_id)
    VALUES ($1, $2, 'my-calendar')`, [runId, f.userId]);
  const state = await f.begin();
  f.setDuringExchange(async () => {
    assert.deepEqual(await f.service.revoke({ ...args, confirmed: true }), {
      disconnected: true, providerAuthorizationRevoked: false
    });
  });
  await assert.rejects(f.service.complete({ state, code: 'code' }), error => error.status === 409);
  for (const table of ['app_personal_google_connections', 'app_personal_google_calendars',
    'app_personal_google_import_runs', 'app_personal_google_oauth_states']) {
    assert.equal((await pool.query(`SELECT owner_user_id FROM ${table} WHERE owner_user_id = $1`,
      [f.userId])).rows.length, 0);
  }
  assert.equal((await pool.query('SELECT google_calendar_refresh_token FROM app_users WHERE id = $1',
    [f.userId])).rows[0].google_calendar_refresh_token, 'professional-token');
  f.setDuringExchange(async () => {});
  f.setIdentity({ subject: 'another-google-account', refreshToken: 'new-token' });
  await f.service.complete({ state: await f.begin(), code: 'code' });
  assert.equal((await pool.query('SELECT google_subject FROM app_personal_google_connections WHERE owner_user_id = $1',
    [f.userId])).rows[0].google_subject, 'another-google-account');
});

test('deselecting an agenda cannot be undone by an earlier selection request', async () => {
  const f = await fixture();
  await f.service.complete({ state: await f.begin(), code: 'code' });
  const args = { userId: f.userId, sessionHash: f.sessionHash, calendarId: 'my-calendar' };
  await f.service.selectCalendar({ ...args, consent: true });
  f.setDuringList(() => f.service.revoke({ ...args, confirmed: true }));
  await assert.rejects(f.service.selectCalendar({ ...args, consent: true }), error => error.status === 409);
  assert.equal((await pool.query('SELECT calendar_id FROM app_personal_google_calendars WHERE owner_user_id = $1',
    [f.userId])).rows.length, 0);
});

test('closing the account removes personal credentials and pending authorization', async () => {
  const f = await fixture();
  await f.service.complete({ state: await f.begin(), code: 'code' });
  await f.service.selectCalendar({ userId: f.userId, sessionHash: f.sessionHash,
    calendarId: 'my-calendar', consent: true });
  const state = await f.begin();
  await createAuthService(pool).requestAccountClosure(f.userId, null, {
    actorId: null, adminEmails: new Set(), reason: 'test'
  });
  assert.equal((await pool.query('SELECT owner_user_id FROM app_personal_google_connections WHERE owner_user_id = $1',
    [f.userId])).rows.length, 0);
  assert.equal((await pool.query('SELECT owner_user_id FROM app_personal_google_calendars WHERE owner_user_id = $1',
    [f.userId])).rows.length, 0);
  await assert.rejects(f.service.complete({ state, code: 'code' }), error => error.status === 409);
});
