const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createAuthService } = require('../auth');
const googleCalendar = require('../google-calendar');
const {
  stageGoogleCalendarImport, stageGoogleCalendarChanges, stageGoogleCalendarRecovery,
  commitReadyGoogleImport, cleanupExpiredGoogleImports
} = require('../personal-google-import');
const { applyInitialPersonalGoogleImport } = require('../personal-google-initial-import');
const { applyPersonalGoogleChanges } = require('../personal-google-changes-import');
const { inspectReadyGoogleImport, inspectMissingGoogleRecovery } = require('../personal-google-review');
const { inspectCurrentGoogleEvent } = require('../personal-google-current-review');
const {
  previewSimpleGoogleConflict, previewSimpleGoogleDeletion,
  recordSimpleGoogleConflictDecision, verifySimpleGoogleConflictDecision
} = require('../personal-google-conflict-preview');
const {
  listGoogleConflictDecisions, cancelGoogleConflictDecision, listGooglePendingConflicts
} = require('../personal-google-decisions');

let db;
let pool;
let userId;
const sessionHash = 'a'.repeat(64);
const calendarClient = {
  ...googleCalendar,
  decryptRefreshToken: token => token.replace(/^protected:/, ''),
  async getPersonalAccessToken() { return 'access'; }
};

before(async () => {
  db = new PGlite();
  await db.waitReady;
  pool = {
    async query(sql, params) {
      if (!params && sql.includes(';')) {
        const results = await db.exec(sql);
        return results[results.length - 1];
      }
      const result = await db.query(sql, params);
      return { ...result, rowCount: result.affectedRows };
    },
    async connect() { return { query: this.query.bind(this), release() {} }; }
  };
  await createAuthService(pool).ensureSchema();
  userId = randomUUID();
  const seniorId = randomUUID();
  await pool.query('INSERT INTO senior_profiles (id, name) VALUES ($1, $2)', [seniorId, 'Alice']);
  await pool.query(`INSERT INTO app_users (id, senior_id, name, email, role, password_salt, password_hash)
    VALUES ($1, $2, 'Alice', 'stage@example.test', 'senior', $3, $4)`,
  [userId, seniorId, '0'.repeat(32), '0'.repeat(128)]);
  await pool.query(`INSERT INTO app_personal_google_connections (owner_user_id, google_subject, refresh_token)
    VALUES ($1, 'subject', 'protected:refresh')`, [userId]);
  await pool.query(`INSERT INTO app_sessions (token_hash, user_id, expires_at)
    VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 hour')`, [sessionHash, userId]);
  for (const id of ['calendar-a', 'calendar-failure', 'uncertain', 'invalid', 'interrupted', 'changed',
    'readonly', 'expired', 'heartbeat', 'delayed-page', 'delayed-completion', 'atomic', 'rollback',
    'stale', 'uncertain-apply', 'incremental', 'simple-import', 'unsupported-import', 'changes-import',
    'recovery-review', 'current-review', 'conflict-preview']) {
    await pool.query(`INSERT INTO app_personal_google_calendars (owner_user_id, calendar_id, consent_id)
      VALUES ($1, $2, $3)`, [userId, id, randomUUID()]);
  }
});

after(async () => db.close());

test('Google pages are isolated until a complete run receives its final token', async () => {
  const previousFetch = global.fetch;
  const responsePages = [
    { accessRole: 'owner', items: [{ id: 'old', start: { date: '1999-01-01' }, recurrence: ['RRULE:FREQ=YEARLY'] }],
      nextPageToken: 'next' },
    { accessRole: 'owner', items: [{ id: 'cancelled', status: 'cancelled' }], nextSyncToken: 'new-sync' }
  ];
  let observedCollecting = false;
  global.fetch = async () => {
    if (responsePages.length === 1) {
      const current = await pool.query(`SELECT state, next_sync_token FROM app_personal_google_import_runs
        WHERE owner_user_id = $1 AND calendar_id = 'calendar-a'`, [userId]);
      assert.deepEqual(current.rows, [{ state: 'collecting', next_sync_token: null }]);
      observedCollecting = true;
    }
    return Response.json(responsePages.shift());
  };
  try {
    const { runId } = await stageGoogleCalendarImport({
      pool, calendar: calendarClient, ownerUserId: userId, calendarId: 'calendar-a'
    });
    assert.equal(observedCollecting, true);
    const run = await pool.query(`SELECT state, previous_sync_token, next_sync_token, completed_at
      FROM app_personal_google_import_runs WHERE id = $1`, [runId]);
    assert.equal(run.rows[0].state, 'ready');
    assert.equal(run.rows[0].previous_sync_token, null);
    assert.equal(run.rows[0].next_sync_token, 'new-sync');
    assert.ok(run.rows[0].completed_at);
    const items = await pool.query(`SELECT event_id, payload FROM app_personal_google_import_items
      WHERE run_id = $1 ORDER BY event_id`, [runId]);
    assert.deepEqual(items.rows, [
      { event_id: 'cancelled', payload: { id: 'cancelled', status: 'cancelled' } },
      { event_id: 'old', payload: { id: 'old', start: { date: '1999-01-01' }, recurrence: ['RRULE:FREQ=YEARLY'] } }
    ]);
  } finally {
    global.fetch = previousFetch;
  }
});

test('a later Google failure or duplicate id removes only the incomplete run', async () => {
  const previousFetch = global.fetch;
  const calendarId = 'calendar-failure';
  try {
    let calls = 0;
    global.fetch = async () => ++calls === 1
      ? Response.json({ accessRole: 'writer', items: [{ id: 'one' }], nextPageToken: 'next' })
      : { ok: false, status: 503 };
    await assert.rejects(stageGoogleCalendarImport({
      pool, calendar: calendarClient, ownerUserId: userId, calendarId
    }), error => error.status === 503);
    assert.equal((await pool.query('SELECT id FROM app_personal_google_import_runs WHERE calendar_id = $1',
      [calendarId])).rows.length, 0);

    calls = 0;
    global.fetch = async () => ++calls === 1
      ? Response.json({ accessRole: 'owner', items: [{ id: 'duplicate' }], nextPageToken: 'next' })
      : Response.json({ accessRole: 'owner', items: [{ id: 'duplicate' }], nextSyncToken: 'new' });
    await assert.rejects(stageGoogleCalendarImport({
      pool, calendar: calendarClient, ownerUserId: userId, calendarId
    }));
    assert.equal((await pool.query('SELECT id FROM app_personal_google_import_runs WHERE calendar_id = $1',
      [calendarId])).rows.length, 0);
    assert.equal((await pool.query(`SELECT count(*)::int AS count FROM app_personal_google_import_items
      WHERE event_id IN ('one', 'duplicate')`)).rows[0].count, 0);
  } finally {
    global.fetch = previousFetch;
  }
});

test('a failed final acknowledgement never deletes a run already marked ready', async () => {
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ id: 'kept' }], { accessRole: 'owner' });
      return 'new-sync';
    }
  };
  const uncertainPool = {
    query: pool.query.bind(pool),
    async connect() {
      let completing = false;
      return {
        async query(sql, params) {
          const result = await pool.query(sql, params);
          if (sql.includes("SET state = 'ready'")) completing = true;
          if (sql === 'COMMIT' && completing) throw new Error('connection lost after commit');
          return result;
        },
        release() {}
      };
    }
  };
  await assert.rejects(stageGoogleCalendarImport({
    pool: uncertainPool, calendar, ownerUserId: userId, calendarId: 'uncertain'
  }), /connection lost/);
  const runs = await pool.query(`SELECT id, state FROM app_personal_google_import_runs
    WHERE owner_user_id = $1 AND calendar_id = 'uncertain'`, [userId]);
  assert.equal(runs.rows[0].state, 'ready');
  assert.equal((await pool.query('SELECT event_id FROM app_personal_google_import_items WHERE run_id = $1',
    [runs.rows[0].id])).rows[0].event_id, 'kept');
});

test('temporary collection leases and seven-day completed runs expire without deleting agenda events', async () => {
  const stale = randomUUID();
  const active = randomUUID();
  const oldReady = randomUUID();
  const recentReady = randomUUID();
  const eventId = randomUUID();
  await pool.query(`INSERT INTO app_personal_google_import_runs
    (id, owner_user_id, calendar_id, lease_expires_at)
    VALUES ($1, $3, 'expired', CURRENT_TIMESTAMP - INTERVAL '1 second'),
           ($2, $3, 'expired', CURRENT_TIMESTAMP + INTERVAL '29 minutes')`, [stale, active, userId]);
  await pool.query(`INSERT INTO app_personal_google_import_runs
    (id, owner_user_id, calendar_id, state, next_sync_token, completed_at)
    VALUES ($1, $3, 'expired', 'ready', 'old', CURRENT_TIMESTAMP - INTERVAL '8 days'),
           ($2, $3, 'expired', 'ready', 'recent', CURRENT_TIMESTAMP - INTERVAL '6 days')`,
  [oldReady, recentReady, userId]);
  await pool.query(`INSERT INTO app_personal_google_import_items (run_id, event_id, payload)
    VALUES ($1, 'stale', '{"id":"stale"}'), ($2, 'old', '{"id":"old"}')`, [stale, oldReady]);
  await pool.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
    VALUES ($1, $2, 'Conservé', '2030-01-01T10:00:00Z', 30)`, [eventId, userId]);
  assert.equal(await cleanupExpiredGoogleImports(pool), 2);
  const runs = await pool.query(`SELECT id FROM app_personal_google_import_runs
    WHERE id = ANY($1::uuid[]) ORDER BY id`, [[stale, active, oldReady, recentReady]]);
  assert.deepEqual(new Set(runs.rows.map(row => row.id)), new Set([active, recentReady]));
  assert.equal((await pool.query(`SELECT run_id FROM app_personal_google_import_items
    WHERE run_id = ANY($1::uuid[])`, [[stale, oldReady]])).rows.length, 0);
  assert.equal((await pool.query('SELECT id FROM app_personal_events WHERE id = $1', [eventId])).rows.length, 1);
});

test('every page renews a live lease and an expired collection cannot be revived', async () => {
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      const { rows } = await pool.query(`SELECT id FROM app_personal_google_import_runs
        WHERE owner_user_id = $1 AND calendar_id = $2 AND state = 'collecting'`, [userId, id]);
      await pool.query(`UPDATE app_personal_google_import_runs
        SET lease_expires_at = CURRENT_TIMESTAMP + INTERVAL '1 second' WHERE id = $1`, [rows[0].id]);
      await stage([], { accessRole: 'owner' });
      const renewed = await pool.query(`SELECT lease_expires_at > CURRENT_TIMESTAMP + INTERVAL '29 minutes' AS valid
        FROM app_personal_google_import_runs WHERE id = $1`, [rows[0].id]);
      assert.equal(renewed.rows[0].valid, true);
      await pool.query(`UPDATE app_personal_google_import_runs
        SET lease_expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE id = $1`, [rows[0].id]);
      await stage([{ id: 'late' }], { accessRole: 'owner' });
      return 'new-sync';
    }
  };
  await assert.rejects(stageGoogleCalendarImport({
    pool, calendar, ownerUserId: userId, calendarId: 'heartbeat'
  }), /expiré ou a été annulée/);
  assert.equal((await pool.query(`SELECT id FROM app_personal_google_import_runs
    WHERE owner_user_id = $1 AND calendar_id = 'heartbeat'`, [userId])).rows.length, 0);

  const expiredBeforeCompletion = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ id: 'stored-before-expiry' }], { accessRole: 'owner' });
      await pool.query(`UPDATE app_personal_google_import_runs
        SET lease_expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second'
        WHERE owner_user_id = $1 AND calendar_id = $2 AND state = 'collecting'`, [userId, id]);
      return 'new-sync';
    }
  };
  await assert.rejects(stageGoogleCalendarImport({
    pool, calendar: expiredBeforeCompletion, ownerUserId: userId, calendarId: 'heartbeat'
  }), /collecte temporaire de l’agenda est indisponible/);
  assert.equal((await pool.query(`SELECT id FROM app_personal_google_import_runs
    WHERE owner_user_id = $1 AND calendar_id = 'heartbeat'`, [userId])).rows.length, 0);
});

test('a lease that expires while a transaction is waiting cannot be renewed or completed', async () => {
  for (const [calendarId, delayedLock] of [['delayed-page', 1], ['delayed-completion', 2]]) {
    let locks = 0;
    const delayedPool = {
      query: pool.query.bind(pool),
      async connect() {
        return {
          async query(sql, params) {
            if (sql.includes('FOR UPDATE') && sql.includes('app_personal_google_import_runs')) {
              locks++;
              if (locks === delayedLock) {
                await pool.query(`UPDATE app_personal_google_import_runs
                  SET lease_expires_at = clock_timestamp() + INTERVAL '300 milliseconds'
                  WHERE id = $1`, [params[0]]);
                const result = await pool.query(sql, params);
                await new Promise(resolve => setTimeout(resolve, 600));
                return result;
              }
            }
            return pool.query(sql, params);
          },
          release() {}
        };
      }
    };
    const calendar = {
      ...calendarClient,
      async stagePersonalEvents(token, id, stage) {
        await stage([{ id: 'test-event' }], { accessRole: 'owner' });
        return 'new-sync';
      }
    };
    await assert.rejects(stageGoogleCalendarImport({
      pool: delayedPool, calendar, ownerUserId: userId, calendarId
    }), /expiré ou a été annulée|collecte temporaire de l’agenda est indisponible/);
    assert.equal((await pool.query(`SELECT id FROM app_personal_google_import_runs
      WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId])).rows.length, 0);
    assert.equal((await pool.query(`SELECT event_id FROM app_personal_google_import_items
      WHERE event_id = 'test-event'`)).rows.length, 0);
  }
});

test('completed pages and their cursor commit together and an older competing run cannot apply', async () => {
  const events = Array.from({ length: 101 }, (_, index) => ({ id: `event-${String(index).padStart(3, '0')}` }));
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage(events, { accessRole: 'owner' });
      return 'new-cursor';
    }
  };
  const options = { pool, calendar, ownerUserId: userId, calendarId: 'atomic' };
  const first = await stageGoogleCalendarImport(options);
  const competing = await stageGoogleCalendarImport(options);
  const eventId = randomUUID();
  const seen = [];
  await commitReadyGoogleImport({
    ...options, runId: first.runId,
    async handleEvent({ client, event, eventId: googleId }) {
      seen.push(event.id);
      assert.equal(event.id, googleId);
      if (seen.length === 1) {
        await client.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
          VALUES ($1, $2, 'Import test', '2030-01-01T10:00:00Z', 30)`, [eventId, userId]);
      }
      return true;
    }
  });
  assert.deepEqual(seen, events.map(event => event.id));
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = 'atomic'`, [userId])).rows[0].sync_token, 'new-cursor');
  assert.equal((await pool.query('SELECT is_private FROM app_personal_events WHERE id = $1', [eventId])).rows[0].is_private, true);
  assert.equal((await pool.query('SELECT id FROM app_personal_google_import_runs WHERE id = $1', [first.runId])).rows.length, 0);
  let called = false;
  await assert.rejects(commitReadyGoogleImport({
    ...options, runId: competing.runId, async handleEvent() { called = true; return true; }
  }), /curseur/);
  assert.equal(called, false);
  await assert.rejects(stageGoogleCalendarImport(options), /n’est pas connecté et sélectionné/);
});

test('failure or an unhandled event rolls back changes and leaves the cursor and run intact', async () => {
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ id: 'one' }, { id: 'two' }], { accessRole: 'owner' });
      return 'rollback-cursor';
    }
  };
  const options = { pool, calendar, ownerUserId: userId, calendarId: 'rollback' };
  const { runId } = await stageGoogleCalendarImport(options);
  const eventId = randomUUID();
  for (const fail of ['exception', 'unhandled']) {
    await assert.rejects(commitReadyGoogleImport({
      ...options, runId,
      async handleEvent({ client, event }) {
        if (event.id === 'one') {
          await client.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
            VALUES ($1, $2, 'Import annulé', '2030-01-01T10:00:00Z', 30)`, [eventId, userId]);
          return true;
        }
        if (fail === 'exception') throw new Error('impossible de traiter');
        return false;
      }
    }));
    assert.equal((await pool.query('SELECT id FROM app_personal_events WHERE id = $1', [eventId])).rows.length, 0);
    assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
      WHERE owner_user_id = $1 AND calendar_id = 'rollback'`, [userId])).rows[0].sync_token, null);
    assert.equal((await pool.query('SELECT id FROM app_personal_google_import_runs WHERE id = $1', [runId])).rows.length, 1);
    assert.equal((await pool.query('SELECT event_id FROM app_personal_google_import_items WHERE run_id = $1',
      [runId])).rows.length, 2);
  }
  const failingPool = {
    query: pool.query.bind(pool),
    async connect() {
      return {
        async query(sql, params) {
          if (sql.includes('DELETE FROM app_personal_google_import_runs')) throw new Error('delete failed');
          return pool.query(sql, params);
        },
        release() {}
      };
    }
  };
  await assert.rejects(commitReadyGoogleImport({
    ...options, pool: failingPool, runId,
    async handleEvent({ client, event }) {
      if (event.id === 'one') {
        await client.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
          VALUES ($1, $2, 'Import annulé', '2030-01-01T10:00:00Z', 30)`, [eventId, userId]);
      }
      return true;
    }
  }), /delete failed/);
  assert.equal((await pool.query('SELECT id FROM app_personal_events WHERE id = $1', [eventId])).rows.length, 0);
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = 'rollback'`, [userId])).rows[0].sync_token, null);
  assert.equal((await pool.query('SELECT id FROM app_personal_google_import_runs WHERE id = $1', [runId])).rows.length, 1);
});

test('an uncertain commit does not apply the same completed run twice', async () => {
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ id: 'one' }], { accessRole: 'owner' });
      return 'uncertain-cursor';
    }
  };
  const options = { pool, calendar, ownerUserId: userId, calendarId: 'uncertain-apply' };
  const { runId } = await stageGoogleCalendarImport(options);
  const uncertainPool = {
    query: pool.query.bind(pool),
    async connect() {
      return {
        async query(sql, params) {
          const result = await pool.query(sql, params);
          if (sql === 'COMMIT') throw new Error('connection lost after commit');
          return result;
        },
        release() {}
      };
    }
  };
  let count = 0;
  const handleEvent = async () => { count++; return true; };
  await assert.rejects(commitReadyGoogleImport({ ...options, pool: uncertainPool, runId, handleEvent }), /connection lost/);
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = 'uncertain-apply'`, [userId])).rows[0].sync_token, 'uncertain-cursor');
  await assert.rejects(commitReadyGoogleImport({ ...options, runId, handleEvent }), /collecte Google/);
  assert.equal(count, 1);
});

test('incremental pages use the stored cursor and identical returned tokens do not allow replay', async () => {
  const calls = [];
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage, options) {
      calls.push(options);
      await stage(options.syncToken ? [
        { id: 'exception', recurringEventId: 'series' }, { id: 'removed', status: 'cancelled' }
      ] : [{ id: 'initial' }], { accessRole: 'owner' });
      return 'same-cursor';
    }
  };
  const options = { pool, calendar, ownerUserId: userId, calendarId: 'incremental' };
  await assert.rejects(stageGoogleCalendarChanges(options), /n’est pas connecté et sélectionné/);
  const initial = await stageGoogleCalendarImport(options);
  await commitReadyGoogleImport({ ...options, runId: initial.runId, async handleEvent() { return true; } });
  const first = await stageGoogleCalendarChanges(options);
  const competing = await stageGoogleCalendarChanges(options);
  assert.deepEqual(calls, [{}, { syncToken: 'same-cursor' }, { syncToken: 'same-cursor' }]);
  const staged = await pool.query(`SELECT previous_sync_token, previous_generation
    FROM app_personal_google_import_runs WHERE id = $1`, [first.runId]);
  assert.equal(staged.rows[0].previous_sync_token, 'same-cursor');
  assert.equal(Number(staged.rows[0].previous_generation), 1);
  const events = [];
  await commitReadyGoogleImport({
    ...options, runId: first.runId,
    async handleEvent({ event }) { events.push(event); return true; }
  });
  assert.deepEqual(events, [
    { id: 'exception', recurringEventId: 'series' }, { id: 'removed', status: 'cancelled' }
  ]);
  const current = await pool.query(`SELECT sync_token, sync_generation FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = 'incremental'`, [userId]);
  assert.equal(current.rows[0].sync_token, 'same-cursor');
  assert.equal(Number(current.rows[0].sync_generation), 2);
  let called = false;
  await assert.rejects(commitReadyGoogleImport({
    ...options, runId: competing.runId, async handleEvent() { called = true; return true; }
  }), /curseur/);
  assert.equal(called, false);
  for (const extra of [{ syncToken: 'untrusted' }, { accessToken: 'untrusted' }]) {
    await assert.rejects(stageGoogleCalendarChanges({ ...options, ...extra }), /connexion Google enregistrée/);
  }
});

test('an expired or superseded incremental cursor cannot change the local agenda', async () => {
  const eventId = randomUUID();
  await pool.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
    VALUES ($1, $2, 'Conservé', '2030-01-01T10:00:00Z', 30)`, [eventId, userId]);
  const options = { pool, ownerUserId: userId, calendarId: 'incremental' };
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage, args) {
      assert.equal(args.syncToken, 'same-cursor');
      await stage([{ id: 'deleted', status: 'cancelled' }], { accessRole: 'owner' });
      const error = new Error('expired');
      error.status = 410;
      throw error;
    }
  };
  await assert.rejects(stageGoogleCalendarChanges({ ...options, calendar }), error => error.status === 410);
  assert.equal((await pool.query('SELECT id FROM app_personal_events WHERE id = $1', [eventId])).rows.length, 1);
  let state = await pool.query(`SELECT sync_token, sync_generation FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, options.calendarId]);
  assert.equal(state.rows[0].sync_token, 'same-cursor');
  assert.equal(Number(state.rows[0].sync_generation), 2);
  assert.equal((await pool.query(`SELECT event_id FROM app_personal_google_import_items
    WHERE event_id = 'deleted'`)).rows.length, 0);

  const changedCalendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ id: 'before-cursor-change' }], { accessRole: 'owner' });
      await pool.query(`UPDATE app_personal_google_calendars SET sync_generation = sync_generation + 1
        WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, id]);
      return 'same-cursor';
    }
  };
  await assert.rejects(stageGoogleCalendarChanges({ ...options, calendar: changedCalendar }), /a changé/);
  state = await pool.query(`SELECT sync_token, sync_generation FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, options.calendarId]);
  assert.equal(state.rows[0].sync_token, 'same-cursor');
  assert.equal(Number(state.rows[0].sync_generation), 3);
  assert.equal((await pool.query(`SELECT event_id FROM app_personal_google_import_items
    WHERE event_id = 'before-cursor-change'`)).rows.length, 0);
});

test('incremental collection sends the recorded cursor through every Google page', async () => {
  const previousFetch = global.fetch;
  const urls = [];
  const pages = [
    { accessRole: 'owner', items: [{ id: 'one' }], nextPageToken: 'next-page' },
    { accessRole: 'owner', items: [{ id: 'two' }], nextSyncToken: 'next-cursor' }
  ];
  global.fetch = async url => { urls.push(new URL(url)); return Response.json(pages.shift()); };
  try {
    const { runId } = await stageGoogleCalendarChanges({
      pool, calendar: calendarClient, ownerUserId: userId, calendarId: 'incremental'
    });
    assert.deepEqual(urls.map(url => url.searchParams.get('syncToken')), ['same-cursor', 'same-cursor']);
    assert.deepEqual(urls.map(url => url.searchParams.get('pageToken')), [null, 'next-page']);
    for (const url of urls) {
      assert.equal(url.searchParams.get('singleEvents'), 'false');
      assert.equal(url.searchParams.get('showDeleted'), 'true');
      assert.equal(url.searchParams.has('timeMin'), false);
      assert.equal(url.searchParams.has('timeMax'), false);
    }
    const run = await pool.query(`SELECT previous_sync_token, next_sync_token, state
      FROM app_personal_google_import_runs WHERE id = $1`, [runId]);
    assert.deepEqual(run.rows, [{ previous_sync_token: 'same-cursor', next_sync_token: 'next-cursor', state: 'ready' }]);
    assert.equal((await pool.query('SELECT event_id FROM app_personal_google_import_items WHERE run_id = $1',
      [runId])).rows.length, 2);
    await assert.rejects(applyInitialPersonalGoogleImport({
      pool, ownerUserId: userId, calendarId: 'incremental', runId
    }), /type de collecte/);
    assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
      WHERE owner_user_id = $1 AND calendar_id = 'incremental'`, [userId])).rows[0].sync_token, 'same-cursor');
  } finally {
    global.fetch = previousFetch;
  }
});

test('full recovery omits the expired cursor and cannot be applied as incremental changes', async () => {
  const previousFetch = global.fetch;
  const urls = [];
  const eventId = randomUUID();
  await pool.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
    VALUES ($1, $2, 'À conserver', '2030-01-01T10:00:00Z', 30)`, [eventId, userId]);
  const pages = [
    { accessRole: 'owner', items: [], nextPageToken: 'next-page' },
    { accessRole: 'owner', items: [{ id: 'existing', start: { date: '1999-01-01' } }],
      nextSyncToken: 'replacement-cursor' }
  ];
  global.fetch = async url => { urls.push(new URL(url)); return Response.json(pages.shift()); };
  try {
    const options = { pool, calendar: calendarClient, ownerUserId: userId, calendarId: 'incremental' };
    const { runId } = await stageGoogleCalendarRecovery(options);
    for (const url of urls) {
      assert.equal(url.searchParams.has('syncToken'), false);
      assert.equal(url.searchParams.has('timeMin'), false);
      assert.equal(url.searchParams.has('timeMax'), false);
      assert.equal(url.searchParams.get('showDeleted'), 'true');
    }
    assert.deepEqual(urls.map(url => url.searchParams.get('pageToken')), [null, 'next-page']);
    const run = await pool.query(`SELECT run_kind, previous_sync_token, next_sync_token, state
      FROM app_personal_google_import_runs WHERE id = $1`, [runId]);
    assert.deepEqual(run.rows, [{ run_kind: 'recovery', previous_sync_token: 'same-cursor',
      next_sync_token: 'replacement-cursor', state: 'ready' }]);
    let called = false;
    await assert.rejects(commitReadyGoogleImport({
      ...options, runId, async handleEvent() { called = true; return true; }
    }), /comparaison des collectes complètes/);
    assert.equal(called, false);
    assert.equal((await pool.query('SELECT id FROM app_personal_events WHERE id = $1', [eventId])).rows.length, 1);
    assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
      WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, options.calendarId])).rows[0].sync_token, 'same-cursor');
    assert.equal((await pool.query('SELECT id FROM app_personal_google_import_runs WHERE id = $1', [runId])).rows.length, 1);
  } finally {
    global.fetch = previousFetch;
  }
});

function simpleGoogleEvent(id) {
  return {
    id, etag: '"version-1"', status: 'confirmed', summary: `Test ${id}`,
    start: { dateTime: '2030-01-01T10:00:00+01:00', timeZone: 'Europe/Paris' },
    end: { dateTime: '2030-01-01T10:30:00+01:00', timeZone: 'Europe/Paris' },
    reminders: { useDefault: false }
  };
}

test('a complete initial run imports representable events privately with an origin link', async () => {
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([simpleGoogleEvent('one'), simpleGoogleEvent('two')], { accessRole: 'owner' });
      return 'initial-cursor';
    }
  };
  const options = { pool, calendar, ownerUserId: userId, calendarId: 'simple-import' };
  const { runId } = await stageGoogleCalendarImport(options);
  await applyInitialPersonalGoogleImport({ ...options, runId });
  const { rows } = await pool.query(`SELECT link.google_event_id, link.google_etag, link.google_subject,
      event.title, event.starts_at, event.duration_minutes, event.is_private
    FROM app_personal_google_event_links link
    JOIN app_personal_events event ON event.id = link.local_event_id
    WHERE link.owner_user_id = $1 AND link.calendar_id = 'simple-import' ORDER BY link.google_event_id`, [userId]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => [row.google_event_id, row.title, row.google_etag, row.google_subject,
    new Date(row.starts_at).toISOString(), row.duration_minutes, row.is_private]), [
    ['one', 'Test one', '"version-1"', 'subject', '2030-01-01T09:00:00.000Z', 30, true],
    ['two', 'Test two', '"version-1"', 'subject', '2030-01-01T09:00:00.000Z', 30, true]
  ]);
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = 'simple-import'`, [userId])).rows[0].sync_token, 'initial-cursor');

  await pool.query(`DELETE FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = 'simple-import'`, [userId]);
  await pool.query(`INSERT INTO app_personal_google_calendars (owner_user_id, calendar_id, consent_id)
    VALUES ($1, 'simple-import', $2)`, [userId, randomUUID()]);
  const repeated = await stageGoogleCalendarImport(options);
  await assert.rejects(applyInitialPersonalGoogleImport({ ...options, runId: repeated.runId }), /déjà été lié/);
  assert.equal((await pool.query(`SELECT google_event_id FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = 'simple-import'`, [userId])).rows.length, 2);
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = 'simple-import'`, [userId])).rows[0].sync_token, null);
  const localId = (await pool.query(`SELECT local_event_id FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = 'simple-import' AND google_event_id = 'one'`, [userId])).rows[0].local_event_id;
  await pool.query('DELETE FROM app_personal_events WHERE id = $1', [localId]);
  assert.equal((await pool.query(`SELECT local_event_id FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = 'simple-import' AND google_event_id = 'one'`, [userId])).rows[0].local_event_id, null);
  await assert.rejects(applyInitialPersonalGoogleImport({ ...options, runId: repeated.runId }), /déjà été lié/);
  await pool.query(`UPDATE app_personal_google_connections SET google_subject = 'other-subject' WHERE owner_user_id = $1`, [userId]);
  try {
    const otherAccount = await stageGoogleCalendarImport(options);
    await assert.rejects(applyInitialPersonalGoogleImport({ ...options, runId: otherAccount.runId }), /déjà été lié/);
  } finally {
    await pool.query(`UPDATE app_personal_google_connections SET google_subject = 'subject' WHERE owner_user_id = $1`, [userId]);
  }
});

test('an unsupported event blocks the whole initial import and leaves no cursor or partial events', async () => {
  const basic = simpleGoogleEvent('z-unsupported');
  for (const unsupportedEvent of [
    { ...basic, start: { date: '2030-01-01' }, end: { date: '2030-01-02' } },
    { ...basic, recurrence: ['RRULE:FREQ=DAILY'] },
    { ...basic, description: 'Information non représentable' },
    { ...basic, attendees: [{ email: 'guest@example.test' }] },
    { ...basic, reminders: { useDefault: true } },
    { ...basic, start: { dateTime: '2030-02-30T10:00:00Z' } },
    { ...basic, start: { dateTime: '2030-01-01T10:00:30Z' } },
    { ...basic, status: 'cancelled' }
  ]) {
    const calendar = {
      ...calendarClient,
      async stagePersonalEvents(token, id, stage) {
        await stage([simpleGoogleEvent('a-supported'), unsupportedEvent], { accessRole: 'owner' });
        return 'must-not-commit';
      }
    };
    const options = { pool, calendar, ownerUserId: userId, calendarId: 'unsupported-import' };
    const { runId } = await stageGoogleCalendarImport(options);
    await assert.rejects(applyInitialPersonalGoogleImport({ ...options, runId }), /sans perte/);
    assert.equal((await pool.query(`SELECT google_event_id FROM app_personal_google_event_links
      WHERE owner_user_id = $1 AND calendar_id = 'unsupported-import'`, [userId])).rows.length, 0);
    assert.equal((await pool.query(`SELECT id FROM app_personal_events
      WHERE owner_user_id = $1 AND title = 'Test a-supported'`, [userId])).rows.length, 0);
    assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
      WHERE owner_user_id = $1 AND calendar_id = 'unsupported-import'`, [userId])).rows[0].sync_token, null);
  }
});

test('incremental import applies simple remote changes privately and blocks concurrent changes and deletions', async () => {
  let events = [simpleGoogleEvent('a'), simpleGoogleEvent('b')];
  let nextToken = 'first-cursor';
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage(events, { accessRole: 'owner' });
      return nextToken;
    }
  };
  const options = { pool, calendar, ownerUserId: userId, calendarId: 'changes-import' };
  const initial = await stageGoogleCalendarImport(options);
  await applyInitialPersonalGoogleImport({ ...options, runId: initial.runId });
  const links = await pool.query(`SELECT google_event_id, local_event_id FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = $2 ORDER BY google_event_id`, [userId, options.calendarId]);
  const [a, b] = links.rows.map(row => row.local_event_id);
  events = [
    { ...simpleGoogleEvent('a'), etag: '"version-2"', summary: 'Modifié sur Google',
      start: { dateTime: '2030-01-01T11:00:00+01:00' }, end: { dateTime: '2030-01-01T11:30:00+01:00' } },
    simpleGoogleEvent('c')
  ];
  nextToken = 'second-cursor';
  const changes = await stageGoogleCalendarChanges(options);
  await applyPersonalGoogleChanges({ ...options, runId: changes.runId });
  let local = await pool.query('SELECT title, starts_at, is_private FROM app_personal_events WHERE id = $1', [a]);
  assert.equal(local.rows[0].title, 'Modifié sur Google');
  assert.equal(new Date(local.rows[0].starts_at).toISOString(), '2030-01-01T10:00:00.000Z');
  assert.equal(local.rows[0].is_private, true);
  const added = await pool.query(`SELECT event.is_private FROM app_personal_google_event_links link
    JOIN app_personal_events event ON event.id = link.local_event_id
    WHERE link.owner_user_id = $1 AND link.calendar_id = $2 AND link.google_event_id = 'c'`, [userId, options.calendarId]);
  assert.deepEqual(added.rows, [{ is_private: true }]);
  let cursor = await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, options.calendarId]);
  assert.equal(cursor.rows[0].sync_token, 'second-cursor');

  await pool.query(`UPDATE app_personal_events SET title = 'Modifié localement' WHERE id = $1`, [b]);
  events = [
    { ...simpleGoogleEvent('a'), etag: '"version-3"', summary: 'Ne doit pas être appliqué' },
    { ...simpleGoogleEvent('b'), etag: '"version-2"', summary: 'Modifié aussi sur Google' }
  ];
  nextToken = 'third-cursor';
  const conflict = await stageGoogleCalendarChanges(options);
  await assert.rejects(applyPersonalGoogleChanges({ ...options, runId: conflict.runId }), /deux versions/);
  local = await pool.query('SELECT title FROM app_personal_events WHERE id = ANY($1::uuid[]) ORDER BY title', [[a, b]]);
  assert.deepEqual(local.rows.map(row => row.title), ['Modifié localement', 'Modifié sur Google']);
  const retained = await pool.query(`SELECT payload FROM app_personal_google_import_items
    WHERE run_id = $1 AND event_id = 'b'`, [conflict.runId]);
  assert.equal(retained.rows[0].payload.summary, 'Modifié aussi sur Google');
  cursor = await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, options.calendarId]);
  assert.equal(cursor.rows[0].sync_token, 'second-cursor');

  events = [{ id: 'b', status: 'cancelled' }];
  const deletedRemote = await stageGoogleCalendarChanges(options);
  await assert.rejects(applyPersonalGoogleChanges({ ...options, runId: deletedRemote.runId }), /décision/);
  assert.equal((await pool.query('SELECT title FROM app_personal_events WHERE id = $1', [b])).rows[0].title,
    'Modifié localement');
  await pool.query('DELETE FROM app_personal_events WHERE id = $1', [b]);
  events = [{ ...simpleGoogleEvent('b'), etag: '"version-2"', summary: 'Ne pas restaurer' }];
  const deletedLocal = await stageGoogleCalendarChanges(options);
  await assert.rejects(applyPersonalGoogleChanges({ ...options, runId: deletedLocal.runId }), /décision/);
  assert.equal((await pool.query('SELECT id FROM app_personal_events WHERE id = $1', [b])).rows.length, 0);
  assert.equal((await pool.query(`SELECT local_event_id FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = 'b'`, [userId, options.calendarId])).rows[0].local_event_id, null);
});

test('Google deletions require a reviewed choice and apply it atomically with the cursor', async () => {
  const calendarId = 'deletion-review';
  await pool.query(`INSERT INTO app_personal_google_calendars (owner_user_id, calendar_id, consent_id)
    VALUES ($1, $2, $3)`, [userId, calendarId, randomUUID()]);
  let events = [simpleGoogleEvent('keep-here'), simpleGoogleEvent('delete-too')];
  let nextToken = 'deletion-initial';
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage(events, { accessRole: 'owner' });
      return nextToken;
    },
    async getPersonalEvent(token, id, eventId) {
      return events.find(event => event.id === eventId) || null;
    }
  };
  const options = { pool, calendar, ownerUserId: userId, calendarId };
  let run = await stageGoogleCalendarImport(options);
  await applyInitialPersonalGoogleImport({ ...options, runId: run.runId });
  const linked = await pool.query(`SELECT google_event_id, local_event_id
    FROM app_personal_google_event_links WHERE owner_user_id = $1 AND calendar_id = $2`,
  [userId, calendarId]);
  const localIds = new Map(linked.rows.map(row => [row.google_event_id, row.local_event_id]));

  events = [{ id: 'keep-here', status: 'cancelled', etag: '"delete-keep-local"' }];
  nextToken = 'deletion-keep-local';
  run = await stageGoogleCalendarChanges(options);
  await assert.rejects(applyPersonalGoogleChanges({ ...options, runId: run.runId }), /décision/);
  const keepPreview = await previewSimpleGoogleDeletion({
    ...options, sessionHash, runId: run.runId, eventId: 'keep-here'
  });
  assert.equal(keepPreview.local.id, localIds.get('keep-here'));
  const keepDecision = await recordSimpleGoogleConflictDecision({
    ...options, sessionHash, runId: run.runId, eventId: 'keep-here',
    choice: 'keep_local', confirmed: true, expected: keepPreview, reviewType: 'deletion'
  });
  await verifySimpleGoogleConflictDecision({ ...options, sessionHash, decisionId: keepDecision.decisionId });
  await applyPersonalGoogleChanges({ ...options, runId: run.runId, allowResolvedConflicts: true });
  assert.equal((await pool.query('SELECT id FROM app_personal_events WHERE id = $1',
    [localIds.get('keep-here')])).rows.length, 1);
  assert.equal((await pool.query(`SELECT local_event_id FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = 'keep-here'`,
  [userId, calendarId])).rows.length, 0);

  events = [{ id: 'delete-too', status: 'cancelled', etag: '"delete-keep-google"' }];
  nextToken = 'deletion-keep-google';
  run = await stageGoogleCalendarChanges(options);
  const deletePreview = await previewSimpleGoogleDeletion({
    ...options, sessionHash, runId: run.runId, eventId: 'delete-too'
  });
  const deleteDecision = await recordSimpleGoogleConflictDecision({
    ...options, sessionHash, runId: run.runId, eventId: 'delete-too',
    choice: 'keep_google', confirmed: true, expected: deletePreview, reviewType: 'deletion'
  });
  await verifySimpleGoogleConflictDecision({ ...options, sessionHash, decisionId: deleteDecision.decisionId });
  await applyPersonalGoogleChanges({ ...options, runId: run.runId, allowResolvedConflicts: true });
  assert.equal((await pool.query('SELECT id FROM app_personal_events WHERE id = $1',
    [localIds.get('delete-too')])).rows.length, 0);
  assert.equal((await pool.query(`SELECT local_event_id FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = 'delete-too'`,
  [userId, calendarId])).rows.length, 0);
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId])).rows[0].sync_token,
  'deletion-keep-google');
});

test('a local-only edit is preserved for a future outbound sync and unsupported changes abort', async () => {
  const calendarId = 'changes-import';
  const link = (await pool.query(`SELECT local_event_id FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = 'a'`, [userId, calendarId])).rows[0];
  await pool.query(`UPDATE app_personal_events SET title = 'Modification locale seule' WHERE id = $1`, [link.local_event_id]);
  let events = [{ ...simpleGoogleEvent('a'), etag: '"version-2"', summary: 'Modifié sur Google',
    start: { dateTime: '2030-01-01T11:00:00+01:00' }, end: { dateTime: '2030-01-01T11:30:00+01:00' } }];
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage(events, { accessRole: 'owner' });
      return 'fourth-cursor';
    }
  };
  const options = { pool, calendar, ownerUserId: userId, calendarId };
  const unchangedRemote = await stageGoogleCalendarChanges(options);
  await applyPersonalGoogleChanges({ ...options, runId: unchangedRemote.runId });
  assert.equal((await pool.query('SELECT title FROM app_personal_events WHERE id = $1', [link.local_event_id])).rows[0].title,
    'Modification locale seule');
  assert.equal((await pool.query(`SELECT base_title FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = 'a'`, [userId, calendarId])).rows[0].base_title,
  'Modifié sur Google');
  events = [{ ...simpleGoogleEvent('a'), etag: '"version-3"', description: 'Non représentable' }];
  const unsupported = await stageGoogleCalendarChanges(options);
  await assert.rejects(applyPersonalGoogleChanges({ ...options, runId: unsupported.runId }), /sans perte/);
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId])).rows[0].sync_token, 'fourth-cursor');
  assert.equal((await pool.query('SELECT title FROM app_personal_events WHERE id = $1', [link.local_event_id])).rows[0].title,
    'Modification locale seule');
});

test('only the owner can inspect staged and local versions in bounded pages without changing them', async () => {
  const events = [
    { ...simpleGoogleEvent('a'), etag: '"version-3"', summary: 'Proposition distante' },
    { id: 'b', status: 'cancelled' }
  ];
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage(events, { accessRole: 'owner' });
      return 'review-cursor';
    }
  };
  const options = { pool, calendar, ownerUserId: userId, calendarId: 'changes-import' };
  const { runId } = await stageGoogleCalendarChanges(options);
  const review = { ...options, runId, sessionHash, limit: 1 };
  const first = await inspectReadyGoogleImport(review);
  assert.equal(first.kind, 'incremental');
  assert.equal(first.requiresFullComparison, false);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].eventId, 'a');
  assert.equal(first.items[0].remote.summary, 'Proposition distante');
  assert.equal(first.items[0].links[0].baseline.title, 'Modifié sur Google');
  assert.equal(first.items[0].links[0].local.title, 'Modification locale seule');
  assert.equal(first.items[0].links[0].local.isPrivate, true);
  assert.equal(first.items[0].links[0].sameGoogleAccount, true);
  assert.equal(first.nextPageCursor, 'a');
  const second = await inspectReadyGoogleImport({ ...review, after: first.nextPageCursor });
  assert.equal(second.items[0].eventId, 'b');
  assert.equal(second.items[0].remote.status, 'cancelled');
  assert.equal(second.items[0].links[0].local, null);
  assert.equal(second.items[0].links[0].localReferenceMissing, false);
  assert.equal(second.nextPageCursor, null);
  assert.equal(JSON.stringify(first).includes('protected:refresh'), false);
  assert.equal(JSON.stringify(first).includes('fourth-cursor'), false);
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, options.calendarId])).rows[0].sync_token, 'fourth-cursor');
  assert.equal((await pool.query('SELECT id FROM app_personal_google_import_runs WHERE id = $1', [runId])).rows.length, 1);
  await assert.rejects(inspectReadyGoogleImport({ ...review, ownerUserId: randomUUID() }), error => error.status === 401);
  await assert.rejects(inspectReadyGoogleImport({ ...review, sessionHash: 'b'.repeat(64) }), error => error.status === 401);
  const otherUser = randomUUID();
  const otherSenior = randomUUID();
  const otherSession = 'c'.repeat(64);
  await pool.query('INSERT INTO senior_profiles (id, name) VALUES ($1, $2)', [otherSenior, 'Bob']);
  await pool.query(`INSERT INTO app_users (id, senior_id, name, email, role, password_salt, password_hash)
    VALUES ($1, $2, 'Bob', 'other-review@example.test', 'senior', $3, $4)`,
  [otherUser, otherSenior, '0'.repeat(32), '0'.repeat(128)]);
  await pool.query(`INSERT INTO app_sessions (token_hash, user_id, expires_at)
    VALUES ($1, $2, clock_timestamp() + INTERVAL '1 hour')`, [otherSession, otherUser]);
  await assert.rejects(inspectReadyGoogleImport({ ...review, sessionHash: otherSession }), error => error.status === 401);
  await assert.rejects(inspectReadyGoogleImport({ ...review, ownerUserId: otherUser }), error => error.status === 401);
  await assert.rejects(inspectReadyGoogleImport({ ...review, limit: 101 }), /pagination/);
  const selected = (await pool.query(`SELECT consent_id, sync_token, sync_generation
    FROM app_personal_google_calendars WHERE owner_user_id = $1 AND calendar_id = $2`,
  [userId, options.calendarId])).rows[0];
  await pool.query('UPDATE app_personal_google_connections SET google_subject = $2 WHERE owner_user_id = $1',
    [userId, 'different-subject']);
  await assert.rejects(inspectReadyGoogleImport(review), error => error.status === 409);
  await pool.query('UPDATE app_personal_google_connections SET google_subject = $2 WHERE owner_user_id = $1',
    [userId, 'subject']);
  await pool.query(`UPDATE app_personal_google_calendars SET consent_id = $3
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, options.calendarId, randomUUID()]);
  await assert.rejects(inspectReadyGoogleImport(review), error => error.status === 409);
  await pool.query(`UPDATE app_personal_google_calendars SET consent_id = $3, sync_token = 'different-cursor'
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, options.calendarId, selected.consent_id]);
  await assert.rejects(inspectReadyGoogleImport(review), error => error.status === 409);
  await pool.query(`UPDATE app_personal_google_calendars SET sync_token = $3, sync_generation = sync_generation + 1
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, options.calendarId, selected.sync_token]);
  await assert.rejects(inspectReadyGoogleImport(review), error => error.status === 409);
  await pool.query(`UPDATE app_personal_google_calendars SET sync_generation = $3
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, options.calendarId, selected.sync_generation]);
  assert.equal((await inspectReadyGoogleImport(review)).items[0].eventId, 'a');
  await pool.query(`UPDATE app_sessions SET expires_at = clock_timestamp() - INTERVAL '1 second'
    WHERE token_hash = $1`, [sessionHash]);
  await assert.rejects(inspectReadyGoogleImport(review), error => error.status === 401);
  await pool.query(`UPDATE app_sessions SET expires_at = clock_timestamp() + INTERVAL '1 hour'
    WHERE token_hash = $1`, [sessionHash]);
  await pool.query(`UPDATE app_personal_google_import_runs SET completed_at = clock_timestamp() - INTERVAL '8 days'
    WHERE id = $1`, [runId]);
  await assert.rejects(inspectReadyGoogleImport(review), error => error.status === 409);
});

test('recovery previews do not claim that unseen local events have been compared', async () => {
  const run = await pool.query(`SELECT id FROM app_personal_google_import_runs
    WHERE owner_user_id = $1 AND calendar_id = 'incremental' AND run_kind = 'recovery'`, [userId]);
  const preview = await inspectReadyGoogleImport({
    pool, ownerUserId: userId, sessionHash, calendarId: 'incremental', runId: run.rows[0].id
  });
  assert.equal(preview.kind, 'recovery');
  assert.equal(preview.requiresFullComparison, true);
  assert.equal(preview.items[0].eventId, 'existing');
});

test('recovery comparison pages only links absent from the complete staged collection for this Google account', async () => {
  const calendarId = 'recovery-review';
  await pool.query(`UPDATE app_personal_google_calendars SET sync_token = 'old-cursor'
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId]);
  const localId = randomUUID();
  await pool.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
    VALUES ($1, $2, 'Local', '2030-01-01T10:00:00Z', 30)`, [localId, userId]);
  for (const [subject, id, local] of [
    ['subject', 'a', localId], ['subject', 'b', null], ['subject', 'present', null],
    ['subject', 'cancelled', null], ['other-subject', 'other', null]
  ]) {
    await pool.query(`INSERT INTO app_personal_google_event_links
      (owner_user_id, google_subject, calendar_id, google_event_id, google_etag,
       local_event_id, base_title, base_starts_at, base_duration_minutes)
      VALUES ($1, $2, $3, $4, '"base"', $5, 'Base', '2030-01-01T10:00:00Z', 30)`,
    [userId, subject, calendarId, id, local]);
  }
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ id: 'present' }], { accessRole: 'owner' });
      await stage([{ id: 'cancelled', status: 'cancelled' }], { accessRole: 'owner' });
      return 'new-cursor';
    }
  };
  const options = { pool, calendar, ownerUserId: userId, sessionHash, calendarId };
  const { runId } = await stageGoogleCalendarRecovery(options);
  const review = { ...options, runId, limit: 1 };
  const first = await inspectMissingGoogleRecovery(review);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].eventId, 'a');
  assert.equal(first.items[0].baseline.title, 'Base');
  assert.equal(first.items[0].local.title, 'Local');
  assert.equal(first.items[0].sameGoogleAccount, true);
  assert.equal(first.nextPageCursor, 'a');
  const current = await inspectCurrentGoogleEvent({
    ...review, eventId: 'a', calendar: {
      ...calendar,
      async getPersonalEvent(token, id, eventId) {
        return { id: eventId, etag: '"fresh"', summary: 'Version actuelle' };
      }
    }
  });
  assert.equal(current.event.summary, 'Version actuelle');
  assert.equal(current.stagedVersion, 'unavailable');
  const second = await inspectMissingGoogleRecovery({ ...review, after: first.nextPageCursor });
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].eventId, 'b');
  assert.equal(second.items[0].local, null);
  assert.equal(second.nextPageCursor, null);
  assert.equal((await pool.query('SELECT id FROM app_personal_events WHERE id = $1', [localId])).rows.length, 1);
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId])).rows[0].sync_token, 'old-cursor');
  await assert.rejects(inspectMissingGoogleRecovery({ ...review, sessionHash: 'b'.repeat(64) }),
    error => error.status === 401);
  const incremental = await stageGoogleCalendarChanges(options);
  await assert.rejects(inspectMissingGoogleRecovery({ ...review, runId: incremental.runId }),
    error => error.status === 409);
  await pool.query(`UPDATE app_personal_google_calendars SET sync_generation = sync_generation + 1
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId]);
  await assert.rejects(inspectMissingGoogleRecovery(review), error => error.status === 409);
});

test('current Google versions are returned only for live authorized review contexts', async () => {
  const calendarId = 'current-review';
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ id: 'one', etag: '"staged"' }, { id: 'unknown', etag: 'W/"weak"' },
        { id: 'cancelled', status: 'cancelled' }], { accessRole: 'owner' });
      return 'new-cursor';
    },
    async getPersonalEvent(token, id, eventId) {
      assert.equal(token, 'access');
      assert.equal(id, calendarId);
      return { id: eventId, etag: '"fresh"', summary: 'Actualisé' };
    }
  };
  const options = { pool, calendar, ownerUserId: userId, sessionHash, calendarId };
  const { runId } = await stageGoogleCalendarImport(options);
  const review = { ...options, runId, eventId: 'one' };
  assert.deepEqual(await inspectCurrentGoogleEvent(review),
    { event: { id: 'one', etag: '"fresh"', summary: 'Actualisé' }, stagedVersion: 'different' });
  const same = await inspectCurrentGoogleEvent({
    ...review, calendar: { ...calendar, async getPersonalEvent() { return { id: 'one', etag: '"staged"' }; } }
  });
  assert.equal(same.stagedVersion, 'same');
  for (const eventId of ['unknown', 'cancelled']) {
    assert.equal((await inspectCurrentGoogleEvent({ ...review, eventId })).stagedVersion, 'unavailable');
  }
  await assert.rejects(inspectCurrentGoogleEvent({ ...review, eventId: 'not-in-run' }), error => error.status === 409);
  await assert.rejects(inspectCurrentGoogleEvent({ ...review, sessionHash: 'b'.repeat(64) }),
    error => error.status === 409);
  for (const result of [{ id: 'wrong', etag: '"fresh"' }, { id: 'one', etag: 'W/"weak"' }]) {
    await assert.rejects(inspectCurrentGoogleEvent({
      ...review, calendar: { ...calendar, async getPersonalEvent() { return result; } }
    }));
  }
  const providerError = Object.assign(new Error('Google unavailable'), { status: 404 });
  await assert.rejects(inspectCurrentGoogleEvent({
    ...review, calendar: { ...calendar, async getPersonalEvent() { throw providerError; } }
  }), error => error === providerError);
  let fetched = false;
  await assert.rejects(inspectCurrentGoogleEvent({
    ...review, calendar: {
      ...calendar,
      async getPersonalAccessToken() {
        await pool.query(`UPDATE app_personal_google_connections SET refresh_token = 'protected:new'
          WHERE owner_user_id = $1`, [userId]);
        return 'access';
      },
      async getPersonalEvent() { fetched = true; }
    }
  }), error => error.status === 409);
  assert.equal(fetched, false);
  await pool.query(`UPDATE app_personal_google_connections SET refresh_token = 'protected:refresh'
    WHERE owner_user_id = $1`, [userId]);
  await assert.rejects(inspectCurrentGoogleEvent({
    ...review, calendar: { ...calendar, async getPersonalEvent(token, id, eventId) {
      await pool.query(`UPDATE app_personal_google_import_items
        SET payload = jsonb_set(payload, '{etag}', to_jsonb($3::text))
        WHERE run_id = $1 AND event_id = $2`, [runId, eventId, '"changed"']);
      return { id: eventId, etag: '"fresh"' };
    } }
  }), error => error.status === 409);
  await assert.rejects(inspectCurrentGoogleEvent({
    ...review, calendar: { ...calendar, async getPersonalEvent(token, id, eventId) {
      await pool.query(`UPDATE app_personal_google_calendars SET sync_generation = sync_generation + 1
        WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId]);
      return { id: eventId, etag: '"fresh"', summary: 'Ne pas exposer' };
    } }
  }), error => error.status === 409);
  await pool.query(`UPDATE app_personal_google_calendars SET sync_generation = sync_generation - 1
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId]);
  await assert.rejects(inspectCurrentGoogleEvent({
    ...review, calendar: { ...calendar, async getPersonalEvent(token, id, eventId) {
      await pool.query(`UPDATE app_sessions SET expires_at = clock_timestamp() - INTERVAL '1 second'
        WHERE token_hash = $1`, [sessionHash]);
      return { id: eventId, etag: '"fresh"', summary: 'Ne pas exposer' };
    } }
  }), error => error.status === 409);
  await pool.query(`UPDATE app_sessions SET expires_at = clock_timestamp() + INTERVAL '1 hour'
    WHERE token_hash = $1`, [sessionHash]);
});

test('conflict previews preserve complete local and staged versions without making a decision', async () => {
  const calendarId = 'conflict-preview';
  let events = [simpleGoogleEvent('conflict')];
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage(events, { accessRole: 'owner' });
      return 'cursor';
    },
    async getPersonalEvent() { return events[0]; }
  };
  const options = { pool, calendar, ownerUserId: userId, sessionHash, calendarId };
  const initial = await stageGoogleCalendarImport(options);
  await applyInitialPersonalGoogleImport({ ...options, runId: initial.runId });
  const link = (await pool.query(`SELECT local_event_id FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = 'conflict'`,
  [userId, calendarId])).rows[0];
  await pool.query(`UPDATE app_personal_events SET title = 'Choix local', reminder_minutes = 15
    WHERE id = $1`, [link.local_event_id]);
  events = [{ ...simpleGoogleEvent('conflict'), etag: '"version-2"', summary: 'Choix Google' }];
  const { runId } = await stageGoogleCalendarChanges(options);
  const review = { ...options, runId, eventId: 'conflict' };
  const result = await previewSimpleGoogleConflict(review);
  assert.equal(result.local.id, link.local_event_id);
  assert.equal(result.local.title, 'Choix local');
  assert.equal(result.local.reminder_minutes, 15);
  assert.equal(result.baseline.base_title, 'Test conflict');
  assert.equal(result.staged.summary, 'Choix Google');
  assert.equal(result.current.etag, '"version-2"');
  assert.equal((await pool.query('SELECT title FROM app_personal_events WHERE id = $1',
    [link.local_event_id])).rows[0].title, 'Choix local');
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId])).rows[0].sync_token, 'cursor');
  const decision = { ...review, choice: 'keep_local', confirmed: true, expected: result };
  await assert.rejects(recordSimpleGoogleConflictDecision({ ...decision, confirmed: false }), /explicite/);
  await assert.rejects(recordSimpleGoogleConflictDecision({ ...decision, choice: 'delete' }), /explicite/);
  await assert.rejects(recordSimpleGoogleConflictDecision({ ...decision, sessionHash: 'b'.repeat(64) }),
    error => error.status === 409);
  await assert.rejects(recordSimpleGoogleConflictDecision({
    ...decision, calendar: { ...calendar, async getPersonalEvent() { return { ...events[0], etag: '"version-3"' }; } }
  }), error => error.status === 409);
  await assert.rejects(recordSimpleGoogleConflictDecision({
    ...decision, calendar: { ...calendar, async getPersonalEvent() {
      await pool.query(`UPDATE app_personal_events SET title = 'Autre modification' WHERE id = $1`,
        [link.local_event_id]);
      return events[0];
    } }
  }), error => error.status === 409);
  assert.equal((await pool.query(`SELECT run_id FROM app_personal_google_conflict_decisions
    WHERE run_id = $1`, [runId])).rows.length, 0);
  await pool.query(`UPDATE app_personal_events SET title = 'Choix local' WHERE id = $1`, [link.local_event_id]);
  const saved = await recordSimpleGoogleConflictDecision(decision);
  assert.equal(saved.eventId, 'conflict');
  assert.equal(saved.choice, 'keep_local');
  assert.match(saved.decisionId, /^[0-9a-f-]{36}$/);
  const verify = { ...options, decisionId: saved.decisionId };
  assert.deepEqual(await verifySimpleGoogleConflictDecision(verify),
    { decisionId: saved.decisionId, eventId: 'conflict', choice: 'keep_local' });
  await assert.rejects(verifySimpleGoogleConflictDecision({ ...verify, sessionHash: 'b'.repeat(64) }),
    error => error.status === 401);
  await assert.rejects(verifySimpleGoogleConflictDecision({
    ...verify, calendar: { ...calendar, async getPersonalEvent() { return { ...events[0], etag: '"version-3"' }; } }
  }), error => error.status === 409);
  await pool.query(`UPDATE app_personal_events SET title = 'Changement ultérieur' WHERE id = $1`, [link.local_event_id]);
  await assert.rejects(verifySimpleGoogleConflictDecision(verify), error => error.status === 409);
  await pool.query(`UPDATE app_personal_events SET title = 'Choix local' WHERE id = $1`, [link.local_event_id]);
  await pool.query(`UPDATE app_personal_google_conflict_decisions SET staged_snapshot = NULL
    WHERE decision_id = $1`, [saved.decisionId]);
  await assert.rejects(verifySimpleGoogleConflictDecision(verify), error => error.status === 409);
  await pool.query(`UPDATE app_personal_google_conflict_decisions SET staged_snapshot = $2::jsonb
    WHERE decision_id = $1`, [saved.decisionId, JSON.stringify(result.staged)]);
  assert.equal((await verifySimpleGoogleConflictDecision(verify)).choice, 'keep_local');
  const stored = await pool.query(`SELECT choice, local_snapshot, baseline_snapshot, google_snapshot
    FROM app_personal_google_conflict_decisions WHERE run_id = $1 AND event_id = $2`, [runId, 'conflict']);
  assert.equal(stored.rows[0].choice, 'keep_local');
  assert.equal(stored.rows[0].local_snapshot.title, 'Choix local');
  assert.equal(stored.rows[0].baseline_snapshot.base_title, 'Test conflict');
  assert.equal(stored.rows[0].google_snapshot.summary, 'Choix Google');
  await assert.rejects(recordSimpleGoogleConflictDecision(decision), error => error.status === 409);
  const competing = await stageGoogleCalendarChanges(options);
  await assert.rejects(recordSimpleGoogleConflictDecision({
    ...decision, runId: competing.runId, choice: 'keep_google'
  }), error => error.status === 409);
  const listed = await listGoogleConflictDecisions({ ...options, limit: 1 });
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].decisionId, saved.decisionId);
  assert.equal(listed.items[0].google.summary, 'Choix Google');
  assert.equal(listed.nextPageCursor, null);
  assert.deepEqual((await listGooglePendingConflicts(options)).items,
    [{ runId, eventId: 'conflict', hasDecision: true }]);
  await pool.query(`INSERT INTO app_personal_google_import_items (run_id, event_id, payload)
    VALUES ($1, 'other', '{"id":"other"}'::jsonb)`, [runId]);
  await pool.query(`INSERT INTO app_personal_google_conflict_decisions
    (run_id, event_id, decision_id, choice, local_snapshot, baseline_snapshot, google_snapshot)
    SELECT run_id, 'other', $2, choice, local_snapshot, baseline_snapshot, google_snapshot
    FROM app_personal_google_conflict_decisions WHERE run_id = $1 AND event_id = 'conflict'`,
  [runId, randomUUID()]);
  await pool.query(`INSERT INTO app_personal_google_pending_conflicts (run_id, event_id) VALUES ($1, 'other')`, [runId]);
  const firstDecision = await listGoogleConflictDecisions({ ...options, limit: 1 });
  const secondDecision = await listGoogleConflictDecisions({ ...options, limit: 1, after: firstDecision.nextPageCursor });
  assert.equal(new Set([firstDecision.items[0].eventId, secondDecision.items[0].eventId]).size, 2);
  assert.equal(secondDecision.nextPageCursor, null);
  const firstPending = await listGooglePendingConflicts({ ...options, limit: 1 });
  const secondPending = await listGooglePendingConflicts({ ...options, limit: 1, after: firstPending.nextPageCursor });
  assert.equal(firstPending.items[0].eventId, 'conflict');
  assert.equal(secondPending.items[0].eventId, 'other');
  assert.equal(secondPending.nextPageCursor, null);
  await pool.query(`DELETE FROM app_personal_google_import_items WHERE run_id = $1 AND event_id = 'other'`, [runId]);
  await assert.rejects(listGoogleConflictDecisions({ ...options, sessionHash: 'b'.repeat(64) }),
    error => error.status === 401);
  await assert.rejects(listGoogleConflictDecisions({ ...options, after: 'bad' }), /pagination/);
  const cancel = { ...options, decisionId: saved.decisionId, confirmed: true };
  await assert.rejects(cancelGoogleConflictDecision({ ...cancel, confirmed: false }), /confirmation/);
  await assert.rejects(cancelGoogleConflictDecision({ ...cancel, sessionHash: 'b'.repeat(64) }),
    error => error.status === 401);
  await assert.rejects(cancelGoogleConflictDecision({ ...cancel, calendarId: 'incremental' }),
    error => error.status === 409);
  const delayedPool = {
    async connect() {
      return {
        async query(sql, params) {
          if (sql.includes('FOR UPDATE OF decision')) {
            await pool.query(`UPDATE app_sessions SET expires_at = clock_timestamp() + INTERVAL '300 milliseconds'
              WHERE token_hash = $1`, [sessionHash]);
            const result = await pool.query(sql, params);
            await new Promise(resolve => setTimeout(resolve, 600));
            return result;
          }
          return pool.query(sql, params);
        },
        release() {}
      };
    }
  };
  await assert.rejects(cancelGoogleConflictDecision({ ...cancel, pool: delayedPool }), error => error.status === 401);
  assert.equal((await listGoogleConflictDecisions(options)).items[0].decisionId, saved.decisionId);
  assert.deepEqual(await cancelGoogleConflictDecision(cancel), { decisionId: saved.decisionId, cancelled: true });
  assert.equal((await listGoogleConflictDecisions(options)).items.length, 0);
  assert.deepEqual((await listGooglePendingConflicts(options)).items,
    [{ runId, eventId: 'conflict', hasDecision: false }]);
  await assert.rejects(listGooglePendingConflicts({ ...options, after: { runId, eventId: '' } }), /pagination/);
  await assert.rejects(applyPersonalGoogleChanges({ ...options, runId: competing.runId }), /conflits en attente/);
  const replacement = await recordSimpleGoogleConflictDecision({ ...decision, choice: 'keep_google' });
  assert.notEqual(replacement.decisionId, saved.decisionId);
  await assert.rejects(cancelGoogleConflictDecision(cancel), error => error.status === 409);
  assert.equal((await listGoogleConflictDecisions(options)).items[0].choice, 'keep_google');
  assert.deepEqual((await listGooglePendingConflicts(options)).items,
    [{ runId, eventId: 'conflict', hasDecision: true }]);
  await assert.rejects(verifySimpleGoogleConflictDecision({
    ...options, decisionId: replacement.decisionId, calendar: {
      ...calendar,
      async getPersonalEvent() {
        await cancelGoogleConflictDecision({ ...options, decisionId: replacement.decisionId, confirmed: true });
        return events[0];
      }
    }
  }), error => error.status === 409);
  assert.equal((await listGooglePendingConflicts(options)).items[0].hasDecision, false);
  const lastDecision = await recordSimpleGoogleConflictDecision({ ...decision, choice: 'keep_google' });
  assert.equal((await verifySimpleGoogleConflictDecision({ ...options, decisionId: lastDecision.decisionId })).choice,
    'keep_google');
  assert.equal((await pool.query('SELECT title FROM app_personal_events WHERE id = $1',
    [link.local_event_id])).rows[0].title, 'Choix local');
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId])).rows[0].sync_token, 'cursor');
  await assert.rejects(previewSimpleGoogleConflict({
    ...review, calendar: { ...calendar, async getPersonalEvent() { return { ...events[0], etag: '"version-3"' }; } }
  }), error => error.status === 409);
  await pool.query(`UPDATE app_personal_events SET title = 'Test conflict', reminder_minutes = NULL
    WHERE id = $1`, [link.local_event_id]);
  await assert.rejects(previewSimpleGoogleConflict(review), error => error.status === 409);
  await assert.rejects(applyPersonalGoogleChanges({ ...options, runId }), /décisions enregistrées/);
  assert.equal((await pool.query('SELECT title FROM app_personal_events WHERE id = $1',
    [link.local_event_id])).rows[0].title, 'Test conflict');
  assert.equal((await pool.query(`SELECT choice FROM app_personal_google_conflict_decisions
    WHERE run_id = $1 AND event_id = $2`, [runId, 'conflict'])).rows[0].choice, 'keep_google');
  await assert.rejects(applyPersonalGoogleChanges({ ...options, runId: competing.runId }), /décisions enregistrées/);
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId])).rows[0].sync_token, 'cursor');
  await pool.query('DELETE FROM app_personal_events WHERE id = $1', [link.local_event_id]);
  await assert.rejects(previewSimpleGoogleConflict(review), error => error.status === 409);
  events = [{ ...simpleGoogleEvent('conflict'), etag: '"version-3"', description: 'Non pris en charge' }];
  const unsupported = await stageGoogleCalendarChanges(options);
  await assert.rejects(previewSimpleGoogleConflict({ ...review, runId: unsupported.runId }), /sans perte/);
  await pool.query('DELETE FROM app_personal_google_import_runs WHERE id = $1', [runId]);
  assert.equal((await pool.query(`SELECT run_id FROM app_personal_google_conflict_decisions
    WHERE run_id = $1`, [runId])).rows.length, 0);
  assert.equal((await listGooglePendingConflicts(options)).items.length, 0);
});

test('explicit conflict choices are atomically applied before the sync cursor advances', async () => {
  const calendarId = 'apply-conflict-decisions';
  await pool.query(`INSERT INTO app_personal_google_calendars (owner_user_id, calendar_id, consent_id)
    VALUES ($1, $2, $3)`, [userId, calendarId, randomUUID()]);
  let events = [simpleGoogleEvent('apply-choice')];
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage(events, { accessRole: 'owner' });
      return `cursor-${events[0].etag}`;
    },
    async getPersonalEvent() { return events[0]; }
  };
  const options = { pool, calendar, ownerUserId: userId, sessionHash, calendarId };
  const initial = await stageGoogleCalendarImport(options);
  await applyInitialPersonalGoogleImport({ ...options, runId: initial.runId });
  const { rows: linked } = await pool.query(`SELECT local_event_id FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = 'apply-choice'`, [userId, calendarId]);
  const localId = linked[0].local_event_id;

  await pool.query(`UPDATE app_personal_events SET title = 'Choix local' WHERE id = $1`, [localId]);
  events = [{ ...simpleGoogleEvent('apply-choice'), etag: '"version-2"', summary: 'Choix Google' }];
  let run = await stageGoogleCalendarChanges(options);
  let preview = await previewSimpleGoogleConflict({ ...options, runId: run.runId, eventId: 'apply-choice' });
  let decision = await recordSimpleGoogleConflictDecision({
    ...options, runId: run.runId, eventId: 'apply-choice', choice: 'keep_google',
    confirmed: true, expected: preview
  });
  await verifySimpleGoogleConflictDecision({ ...options, decisionId: decision.decisionId });
  await applyPersonalGoogleChanges({ ...options, runId: run.runId, allowResolvedConflicts: true });
  assert.equal((await pool.query('SELECT title FROM app_personal_events WHERE id = $1', [localId])).rows[0].title,
    'Choix Google');
  assert.equal((await pool.query(`SELECT base_title FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = 'apply-choice'`,
  [userId, calendarId])).rows[0].base_title, 'Choix Google');

  await pool.query(`UPDATE app_personal_events SET title = 'Autre choix local' WHERE id = $1`, [localId]);
  events = [{ ...simpleGoogleEvent('apply-choice'), etag: '"version-3"', summary: 'Autre choix Google' }];
  run = await stageGoogleCalendarChanges(options);
  preview = await previewSimpleGoogleConflict({ ...options, runId: run.runId, eventId: 'apply-choice' });
  decision = await recordSimpleGoogleConflictDecision({
    ...options, runId: run.runId, eventId: 'apply-choice', choice: 'keep_local',
    confirmed: true, expected: preview
  });
  await verifySimpleGoogleConflictDecision({ ...options, decisionId: decision.decisionId });
  await applyPersonalGoogleChanges({ ...options, runId: run.runId, allowResolvedConflicts: true });
  assert.equal((await pool.query('SELECT title FROM app_personal_events WHERE id = $1', [localId])).rows[0].title,
    'Autre choix local');
  assert.equal((await pool.query(`SELECT base_title, google_etag FROM app_personal_google_event_links
    WHERE owner_user_id = $1 AND calendar_id = $2 AND google_event_id = 'apply-choice'`,
  [userId, calendarId])).rows[0].base_title, 'Autre choix Google');
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId])).rows[0].sync_token,
  'cursor-"version-3"');

  await pool.query(`UPDATE app_personal_events SET title = 'Local avant nouvelle décision' WHERE id = $1`, [localId]);
  events = [{ ...simpleGoogleEvent('apply-choice'), etag: '"version-4"', summary: 'Google nouvelle version' }];
  run = await stageGoogleCalendarChanges(options);
  preview = await previewSimpleGoogleConflict({ ...options, runId: run.runId, eventId: 'apply-choice' });
  await recordSimpleGoogleConflictDecision({
    ...options, runId: run.runId, eventId: 'apply-choice', choice: 'keep_google',
    confirmed: true, expected: preview
  });
  await pool.query(`UPDATE app_personal_events SET title = 'Modification après examen' WHERE id = $1`, [localId]);
  const cursorBeforeStaleApply = (await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId])).rows[0].sync_token;
  await assert.rejects(
    applyPersonalGoogleChanges({ ...options, runId: run.runId, allowResolvedConflicts: true }),
    error => error.status === 409
  );
  assert.equal((await pool.query(`SELECT sync_token FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, calendarId])).rows[0].sync_token,
  cursorBeforeStaleApply);
  assert.equal((await pool.query('SELECT title FROM app_personal_events WHERE id = $1', [localId])).rows[0].title,
    'Modification après examen');
  await pool.query('DELETE FROM app_personal_google_import_runs WHERE id = $1', [run.runId]);
});

test('a completed run requires the same owner, account, consent and unexpired data', async () => {
  const calendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ id: 'private' }], { accessRole: 'owner' });
      return 'cursor';
    }
  };
  const options = { pool, calendar, ownerUserId: userId, calendarId: 'stale' };
  const { runId } = await stageGoogleCalendarImport(options);
  let called = false;
  const commit = extra => commitReadyGoogleImport({
    ...options, runId, async handleEvent() { called = true; return true; }, ...extra
  });
  await assert.rejects(commit({ ownerUserId: randomUUID() }));
  await pool.query(`UPDATE app_personal_google_connections SET google_subject = 'other' WHERE owner_user_id = $1`, [userId]);
  await assert.rejects(commit(), /curseur/);
  await pool.query(`UPDATE app_personal_google_connections SET google_subject = 'subject' WHERE owner_user_id = $1`, [userId]);
  const consent = (await pool.query(`SELECT consent_id FROM app_personal_google_calendars
    WHERE owner_user_id = $1 AND calendar_id = 'stale'`, [userId])).rows[0].consent_id;
  await pool.query(`UPDATE app_personal_google_calendars SET consent_id = $2
    WHERE owner_user_id = $1 AND calendar_id = 'stale'`, [userId, randomUUID()]);
  await assert.rejects(commit(), /curseur/);
  await pool.query(`UPDATE app_personal_google_calendars SET consent_id = $2
    WHERE owner_user_id = $1 AND calendar_id = 'stale'`, [userId, consent]);
  await pool.query(`UPDATE app_personal_google_import_runs SET completed_at = clock_timestamp() - INTERVAL '8 days'
    WHERE id = $1`, [runId]);
  await assert.rejects(commit(), /expiré/);
  assert.equal(called, false);
});

test('only selected writable calendars can be staged, and consent changes invalidate a run', async () => {
  let fetched = false;
  const readonlyCalendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      fetched = true;
      await stage([{ id: 'hidden-details' }], { accessRole: 'writerWithoutPrivateAccess' });
      return 'new-sync';
    }
  };
  await assert.rejects(stageGoogleCalendarImport({
    pool, calendar: readonlyCalendar, ownerUserId: userId, calendarId: 'not-selected'
  }), /n’est pas connecté et sélectionné/);
  assert.equal(fetched, false);
  for (const extra of [{ accessToken: 'untrusted' }, { syncToken: 'untrusted' }]) {
    await assert.rejects(stageGoogleCalendarImport({
      pool, calendar: readonlyCalendar, ownerUserId: userId, calendarId: 'readonly', ...extra
    }), /connexion Google enregistrée/);
  }
  await assert.rejects(stageGoogleCalendarImport({
    pool, calendar: readonlyCalendar, ownerUserId: userId, calendarId: 'readonly'
  }), /ne permet plus/);

  const changedCalendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ id: 'before-consent-change' }], { accessRole: 'owner' });
      await pool.query(`UPDATE app_personal_google_calendars SET consent_id = $3
        WHERE owner_user_id = $1 AND calendar_id = $2`, [userId, id, randomUUID()]);
      return 'new-sync';
    }
  };
  await assert.rejects(stageGoogleCalendarImport({
    pool, calendar: changedCalendar, ownerUserId: userId, calendarId: 'changed'
  }), /autorisation Google a changé/);
  const rotatedCalendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ id: 'before-token-change' }], { accessRole: 'owner' });
      await pool.query(`UPDATE app_personal_google_connections SET refresh_token = 'protected:new'
        WHERE owner_user_id = $1`, [userId]);
      return 'new-sync';
    }
  };
  try {
    await assert.rejects(stageGoogleCalendarImport({
      pool, calendar: rotatedCalendar, ownerUserId: userId, calendarId: 'changed'
    }), /autorisation Google a changé/);
  } finally {
    await pool.query(`UPDATE app_personal_google_connections SET refresh_token = 'protected:refresh'
      WHERE owner_user_id = $1`, [userId]);
  }
  assert.equal((await pool.query(`SELECT id FROM app_personal_google_import_runs
    WHERE owner_user_id = $1 AND calendar_id IN ('readonly', 'changed')`, [userId])).rows.length, 0);
});

test('invalid data is rejected and account closure removes and blocks staged content', async () => {
  const badCalendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ summary: 'missing id' }], { accessRole: 'owner' });
      return 'new-sync';
    }
  };
  await assert.rejects(stageGoogleCalendarImport({
    pool, calendar: badCalendar, ownerUserId: userId, calendarId: 'invalid'
  }), /identifiant valide/);
  assert.equal((await pool.query(`SELECT id FROM app_personal_google_import_runs WHERE calendar_id = 'invalid'`)).rows.length, 0);
  const interruptedCalendar = {
    ...calendarClient,
    async stagePersonalEvents(token, id, stage) {
      await stage([{ id: 'before-closure' }], { accessRole: 'owner' });
      await createAuthService(pool).requestAccountClosure(userId, null, {
        actorId: null, adminEmails: new Set(), reason: 'test'
      });
      await stage([{ id: 'after-closure' }], { accessRole: 'owner' });
      return 'new-sync';
    }
  };
  await assert.rejects(stageGoogleCalendarImport({
    pool, calendar: interruptedCalendar, ownerUserId: userId, calendarId: 'interrupted'
  }));
  assert.equal((await pool.query('SELECT id FROM app_personal_google_import_runs')).rows.length, 0);
  assert.equal((await pool.query('SELECT run_id FROM app_personal_google_import_items')).rows.length, 0);
  assert.equal((await pool.query('SELECT owner_user_id FROM app_personal_google_event_links WHERE owner_user_id = $1',
    [userId])).rows.length, 0);
  await assert.rejects(stageGoogleCalendarImport({
    pool, calendar: badCalendar, ownerUserId: userId, calendarId: 'interrupted'
  }), /n’est pas connecté et sélectionné/);
});
