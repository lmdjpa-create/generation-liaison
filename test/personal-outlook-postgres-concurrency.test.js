const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { test } = require('node:test');
const { Pool } = require('pg');
const { encryptCalendarSecret } = require('../google-calendar');
const { createPersonalOutlookConnection } = require('../personal-outlook-connection');
const { observeLocalOutlookCreation } = require('../personal-outlook-local');

const connectionString = process.env.OUTLOOK_TEST_DATABASE_URL;

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function observedPool(pool, onClient, afterQuery) {
  return {
    query: pool.query.bind(pool),
    async connect() {
      const client = await pool.connect();
      try {
        const { rows } = await client.query('SELECT pg_backend_pid() AS pid');
        onClient(rows[0].pid);
        return {
          async query(sql, params) {
            const result = await client.query(sql, params);
            await afterQuery(sql);
            return result;
          },
          release(discard) { client.release(discard); }
        };
      } catch (error) {
        client.release(error);
        throw error;
      }
    }
  };
}

async function waitForLock(pool, pid) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { rows } = await pool.query('SELECT cardinality(pg_blocking_pids($1)) AS count', [pid]);
    if (rows[0].count > 0) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('The competing PostgreSQL transaction did not wait for a lock');
}

async function fixture(pool) {
  const userId = randomUUID();
  const sessionHash = randomBytes(32).toString('hex');
  const homeAccountId = 'outlook-account';
  const encrypted = encryptCalendarSecret(JSON.stringify({
    kind: 'outlook-cache-v1', userId, homeAccountId, serializedCache: '{"refresh":"original"}'
  }));
  await pool.query(`INSERT INTO app_users (id, role) VALUES ($1, 'senior')`, [userId]);
  await pool.query(`INSERT INTO app_sessions (token_hash, user_id, expires_at)
    VALUES ($1, $2, clock_timestamp() + INTERVAL '1 hour')`, [sessionHash, userId]);
  await pool.query(`INSERT INTO app_personal_outlook_connections (owner_user_id, home_account_id, encrypted_cache)
    VALUES ($1, $2, $3)`, [userId, homeAccountId, encrypted]);
  return { userId, sessionHash };
}

test('real PostgreSQL serializes Outlook cache writes, disconnection and local observation', {
  skip: !connectionString,
  timeout: 60000
}, async () => {
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
      url.username !== 'lia_test' || url.pathname !== '/lia_test' || url.search || url.hash) {
    throw new Error('Use only a disposable local lia_test database and lia_test user');
  }
  const previousKey = process.env.CALENDAR_TOKEN_ENCRYPTION_KEY;
  process.env.CALENDAR_TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);
  const admin = new Pool({ connectionString, max: 1 });
  const schema = `outlook_test_${randomUUID().replaceAll('-', '')}`;
  let pool;
  let created = false;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    pool = new Pool({ connectionString, max: 6, options: `-c search_path=${schema} -c statement_timeout=10000` });
    await pool.query(`
      CREATE TABLE app_users (
        id uuid PRIMARY KEY, role text NOT NULL, is_active boolean NOT NULL DEFAULT TRUE,
        verification_status text, is_legal_guardian boolean NOT NULL DEFAULT FALSE,
        guardian_verification_status text, personal_outlook_generation bigint NOT NULL DEFAULT 0
      );
      CREATE TABLE app_sessions (
        token_hash char(64) PRIMARY KEY, user_id uuid NOT NULL REFERENCES app_users(id),
        expires_at timestamptz NOT NULL
      );
      CREATE TABLE app_personal_outlook_connections (
        owner_user_id uuid PRIMARY KEY REFERENCES app_users(id), home_account_id text NOT NULL,
        encrypted_cache text NOT NULL
      );
      CREATE TABLE app_personal_outlook_oauth_states (
        owner_user_id uuid NOT NULL REFERENCES app_users(id)
      );
      CREATE TABLE app_personal_events (
        id uuid PRIMARY KEY, owner_user_id uuid NOT NULL REFERENCES app_users(id),
        title text NOT NULL, starts_at timestamptz NOT NULL, duration_minutes integer NOT NULL,
        recurrence text NOT NULL DEFAULT 'none', recurrence_timezone text,
        recurrence_start_date date, recurrence_local_time time, birth_date date,
        reminder_minutes integer, is_private boolean NOT NULL DEFAULT TRUE
      );
    `);

    for (const action of ['write', 'disconnect-after-write', 'disconnect-before-write']) {
      const args = await fixture(pool);
      const service = createPersonalOutlookConnection({ pool, oauth: {} });
      const snapshot = await service.readCacheSnapshot(args);
      const held = deferred();
      const release = deferred();
      const secondPid = deferred();
      let heldOnce = false;
      const firstPool = observedPool(pool, () => {}, async sql => {
        const target = action === 'disconnect-before-write'
          ? 'UPDATE app_users SET personal_outlook_generation'
          : 'UPDATE app_personal_outlook_connections SET encrypted_cache';
        if (!heldOnce && sql.startsWith(target)) {
          heldOnce = true;
          held.resolve();
          await release.promise;
        }
      });
      const secondPool = observedPool(pool, pid => secondPid.resolve(pid), async () => {});
      const firstService = createPersonalOutlookConnection({ pool: firstPool, oauth: {} });
      const secondService = createPersonalOutlookConnection({ pool: secondPool, oauth: {} });
      const save = (target, value) => target.saveCacheSnapshot({
        ...args, snapshot, serializedCache: `{"refresh":"${value}"}`
      });
      const disconnect = target => target.disconnect({ ...args, confirmed: true });
      let first;
      let second;
      try {
        first = (action === 'disconnect-before-write' ? disconnect(firstService) : save(firstService, 'first'))
          .then(value => ({ value }), error => ({ error }));
        await Promise.race([
          held.promise,
          first.then(result => { throw result.error || new Error('First operation did not acquire the expected lock'); })
        ]);
        second = (action === 'disconnect-after-write' ? disconnect(secondService) : save(secondService, 'second'))
          .then(value => ({ value }), error => ({ error }));
        const pid = await Promise.race([
          secondPid.promise,
          second.then(result => { throw result.error || new Error('Second operation did not acquire a connection'); })
        ]);
        await waitForLock(pool, pid);
        release.resolve();
        const firstResult = await first;
        const secondResult = await second;
        assert.ifError(firstResult.error);
        if (action === 'disconnect-after-write') {
          assert.ifError(secondResult.error);
          await assert.rejects(service.readCacheSnapshot(args), error => error.status === 401);
        } else {
          assert.equal(secondResult.error?.status, 409);
          if (action === 'write') {
            assert.equal((await service.readCacheSnapshot(args)).serializedCache, '{"refresh":"first"}');
          } else {
            await assert.rejects(service.readCacheSnapshot(args), error => error.status === 401);
          }
        }
      } finally {
        release.resolve();
        await Promise.all([first, second].filter(Boolean));
      }
    }

    for (const target of ['account', 'session', 'event']) {
      const { userId, sessionHash } = await fixture(pool);
      const eventId = randomUUID();
      await pool.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
        VALUES ($1, $2, 'Avant', '2024-02-29T23:59:30.123456Z', 60)`, [eventId, userId]);
      const held = deferred();
      const release = deferred();
      const readerPool = observedPool(pool, () => {}, async sql => {
        if (sql.startsWith('SELECT event.id::text')) {
          held.resolve();
          await release.promise;
        }
      });
      const writer = await pool.connect();
      const { rows } = await writer.query('SELECT pg_backend_pid() AS pid');
      let reading;
      let writing;
      try {
        reading = observeLocalOutlookCreation({
          pool: readerPool, ownerUserId: userId, sessionHash, eventId, transactionId: randomUUID()
        }).then(value => ({ value }), error => ({ error }));
        await Promise.race([
          held.promise,
          reading.then(result => { throw result.error || new Error('Observation did not acquire the expected locks'); })
        ]);
        const sql = {
          account: 'UPDATE app_users SET is_active = FALSE WHERE id = $1',
          session: 'DELETE FROM app_sessions WHERE token_hash = $1',
          event: "UPDATE app_personal_events SET title = 'Après' WHERE id = $1"
        }[target];
        writing = writer.query(sql, [target === 'account' ? userId : target === 'session' ? sessionHash : eventId])
          .then(value => ({ value }), error => ({ error }));
        await Promise.race([
          waitForLock(pool, rows[0].pid),
          writing.then(result => { throw result.error || new Error('Change did not wait for observation'); })
        ]);
        release.resolve();
        const observation = await reading;
        const change = await writing;
        assert.ifError(observation.error);
        assert.ifError(change.error);
        assert.equal(observation.value.localSnapshot.title, 'Avant');
        assert.equal(observation.value.localSnapshot.starts_at, '2024-02-29T23:59:30.123456');
        if (target === 'event') {
          assert.equal((await pool.query('SELECT title FROM app_personal_events WHERE id = $1', [eventId])).rows[0].title,
            'Après');
        } else {
          await assert.rejects(observeLocalOutlookCreation({
            pool, ownerUserId: userId, sessionHash, eventId, transactionId: randomUUID()
          }), error => error.status === 409);
        }
      } finally {
        release.resolve();
        await Promise.all([reading, writing].filter(Boolean));
        writer.release();
      }
    }

    {
      const { userId, sessionHash } = await fixture(pool);
      const eventId = randomUUID();
      await pool.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
        VALUES ($1, $2, 'Avant', '2024-02-29T23:59:30.123456Z', 60)`, [eventId, userId]);
      const blocker = await pool.connect();
      const readerPid = deferred();
      let reading;
      try {
        await blocker.query('BEGIN');
        await blocker.query("UPDATE app_personal_events SET title = 'Après' WHERE id = $1", [eventId]);
        await pool.query(`UPDATE app_sessions SET expires_at = clock_timestamp() + INTERVAL '5 seconds'
          WHERE token_hash = $1`, [sessionHash]);
        const readerPool = observedPool(pool, pid => readerPid.resolve(pid), async () => {});
        reading = observeLocalOutlookCreation({
          pool: readerPool, ownerUserId: userId, sessionHash, eventId, transactionId: randomUUID()
        }).then(value => ({ value }), error => ({ error }));
        const pid = await Promise.race([
          readerPid.promise,
          reading.then(result => { throw result.error || new Error('Observation did not acquire a connection'); })
        ]);
        await Promise.race([
          waitForLock(pool, pid),
          reading.then(result => { throw result.error || new Error('Observation did not wait for the event'); })
        ]);
        await pool.query(`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM
          (expires_at - clock_timestamp())) + 0.1)::double precision)
          FROM app_sessions WHERE token_hash = $1`, [sessionHash]);
        await blocker.query('COMMIT');
        assert.equal((await reading).error?.status, 409);
      } finally {
        await blocker.query('ROLLBACK');
        if (reading) await reading;
        blocker.release();
      }
    }
  } finally {
    try {
      if (pool) await pool.end();
      if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await admin.end();
      if (previousKey === undefined) delete process.env.CALENDAR_TOKEN_ENCRYPTION_KEY;
      else process.env.CALENDAR_TOKEN_ENCRYPTION_KEY = previousKey;
    }
  }
});
