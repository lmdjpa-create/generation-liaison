const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { test } = require('node:test');
const { Pool } = require('pg');
const { encryptCalendarSecret } = require('../google-calendar');
const { createPersonalOutlookConnection } = require('../personal-outlook-connection');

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

test('real PostgreSQL serializes Outlook cache writes and local disconnection', {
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
