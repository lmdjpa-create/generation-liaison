const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Pool } = require('pg');
const {
  setLostPersonConsent, createLostPersonDeviceGrant: issueLostPersonDeviceGrant, cancelLostPersonDeviceGrantAttempt,
  getLostPersonDeviceGrant, revokeLostPersonDeviceGrant,
  recordLostPersonDevicePosition, closeLostPersonEvent
} = require('../lost-person-store');

const createLostPersonDeviceGrant = (pool, seniorId, session, subscription, attempt = randomUUID()) =>
  issueLostPersonDeviceGrant(pool, seniorId, session, subscription, attempt);

const connectionString = process.env.LOST_PERSON_TEST_DATABASE_URL;

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function observedPool(pool, onClient, afterQuery) {
  return {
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
          release() { client.release(); }
        };
      } catch (error) {
        client.release();
        throw error;
      }
    },
    async query(sql, params) {
      const client = await this.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query(sql, params);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
  };
}

async function waitForLock(pool, pid) {
  const deadline = Date.now() + 5000;
  do {
    const { rows } = await pool.query('SELECT cardinality(pg_blocking_pids($1)) AS count', [pid]);
    if (rows[0].count > 0) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  } while (Date.now() < deadline);
  throw new Error('The competing PostgreSQL transaction did not wait for a lock');
}

async function createFixture(pool) {
  const senior = randomUUID();
  const event = randomUUID();
  const subscription = randomUUID();
  const session = randomUUID().replaceAll('-', '').repeat(2);
  await pool.query(`INSERT INTO app_users (id, senior_id, name, role) VALUES ($1, $2, 'Senior', 'senior')`,
    [senior, randomUUID()]);
  await pool.query(`INSERT INTO app_sessions VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 hour')`, [session, senior]);
  await pool.query(`INSERT INTO app_push_subscriptions VALUES ($1, $2, 'android', $3)`, [subscription, senior, session]);
  await setLostPersonConsent(pool, senior, true, 'v1');
  await pool.query(`INSERT INTO app_lost_person_events (id, senior_user_id, status) VALUES ($1, $2, 'active')`,
    [event, senior]);
  const credential = await createLostPersonDeviceGrant(pool, senior, session, subscription);
  assert.ok(credential);
  return { senior, event, credential, session, subscription };
}

test('real PostgreSQL serializes location writes and device grant changes', {
  skip: !connectionString,
  timeout: 60000
}, async () => {
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
      url.username !== 'lia_test' || url.pathname !== '/lia_test' || url.search || url.hash) {
    throw new Error('Use only a disposable local lia_test database and lia_test user');
  }
  const admin = new Pool({ connectionString, max: 1 });
  const schema = `lost_person_test_${randomUUID().replaceAll('-', '')}`;
  let pool;
  let created = false;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    pool = new Pool({ connectionString, max: 5, options: `-c search_path=${schema} -c statement_timeout=10000` });
    await pool.query(`
      CREATE TABLE app_users (
        id uuid PRIMARY KEY, senior_id uuid NOT NULL, name text NOT NULL, role text NOT NULL,
        is_active boolean NOT NULL DEFAULT TRUE, is_legal_guardian boolean NOT NULL DEFAULT FALSE,
        guardian_verification_status text NOT NULL DEFAULT 'not_required',
        establishment_subscription_active boolean NOT NULL DEFAULT FALSE,
        admin_password_change_required boolean NOT NULL DEFAULT FALSE
      );
      CREATE TABLE app_aidant_senior_links (
        aidant_user_id uuid NOT NULL, senior_profile_id uuid NOT NULL, suspended_at timestamptz, linked_at timestamptz
      );
      CREATE TABLE establishment_resident_accounts (
        resident_user_id uuid NOT NULL, establishment_user_id uuid NOT NULL,
        password_change_required boolean NOT NULL DEFAULT FALSE
      );
      CREATE TABLE establishment_care_consent (
        resident_user_id uuid NOT NULL, establishment_user_id uuid NOT NULL, consented_at timestamptz, revoked_at timestamptz
      );
      CREATE TABLE app_lost_person_consent (
        senior_user_id uuid PRIMARY KEY, consented boolean NOT NULL, consented_at timestamptz,
        revoked_at timestamptz, consent_version text NOT NULL, updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE app_lost_person_allowed_recipients (
        senior_user_id uuid NOT NULL, recipient_user_id uuid NOT NULL, relationship_at timestamptz
      );
      CREATE TABLE app_sessions (
        token_hash char(64) PRIMARY KEY, user_id uuid NOT NULL REFERENCES app_users(id), expires_at timestamptz NOT NULL
      );
      CREATE TABLE app_push_subscriptions (
        id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES app_users(id), platform text NOT NULL,
        session_token_hash char(64) REFERENCES app_sessions(token_hash) ON DELETE CASCADE
      );
      CREATE TABLE app_lost_person_grant_attempts (
        subscription_id uuid NOT NULL REFERENCES app_push_subscriptions(id) ON UPDATE CASCADE ON DELETE CASCADE,
        session_token_hash char(64) NOT NULL REFERENCES app_sessions(token_hash) ON DELETE CASCADE,
        attempt_id uuid NOT NULL, senior_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
        status text NOT NULL CHECK (status IN ('issued', 'cancelled')),
        created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (subscription_id, session_token_hash, attempt_id)
      );
      CREATE TABLE app_lost_person_device_grants (
        subscription_id uuid PRIMARY KEY REFERENCES app_push_subscriptions(id) ON UPDATE CASCADE ON DELETE CASCADE,
        issued_subscription_id uuid NOT NULL, senior_user_id uuid NOT NULL REFERENCES app_lost_person_consent(senior_user_id),
        session_token_hash char(64) NOT NULL REFERENCES app_sessions(token_hash) ON DELETE CASCADE,
        credential_hash char(64) NOT NULL UNIQUE, attempt_id uuid, consent_version text NOT NULL, consented_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE app_lost_person_events (
        id uuid PRIMARY KEY, senior_user_id uuid NOT NULL, status text NOT NULL,
        opened_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP, closed_at timestamptz,
        closed_by uuid, close_reason text, expires_at timestamptz, consent_version text
      );
      CREATE TABLE app_lost_person_positions (
        id uuid PRIMARY KEY, event_id uuid NOT NULL, latitude double precision NOT NULL,
        longitude double precision NOT NULL, accuracy_meters double precision, captured_at timestamptz NOT NULL,
        source text NOT NULL, created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE app_lost_person_recipients (
        event_id uuid NOT NULL, recipient_user_id uuid NOT NULL, recipient_kind text,
        delivery_status text NOT NULL DEFAULT 'pending'
      );
    `);

    for (const action of ['close', 'withdraw', 'revoke']) {
      for (const positionFirst of [true, false]) {
        const fixture = await createFixture(pool);
        const held = deferred();
        const release = deferred();
        const secondPid = deferred();
        const holdQuery = positionFirst ? 'INSERT INTO app_lost_person_positions' :
          action === 'close' ? 'UPDATE app_lost_person_events event' :
            action === 'withdraw' ? 'INSERT INTO app_lost_person_consent' : 'DELETE FROM app_lost_person_device_grants';
        let heldOnce = false;
        const firstPool = observedPool(pool, () => {}, async sql => {
          if (!heldOnce && sql.includes(holdQuery)) {
            heldOnce = true;
            held.resolve();
            await release.promise;
          }
        });
        const secondPool = observedPool(pool, pid => secondPid.resolve(pid), async () => {});
        const position = target => recordLostPersonDevicePosition(target, fixture.credential, fixture.event, {
          latitude: 0, longitude: 0, accuracyMeters: 12, capturedAt: new Date().toISOString()
        });
        const finish = target => {
          if (action === 'close') return closeLostPersonEvent(target, fixture.event, fixture.senior, 'found');
          if (action === 'withdraw') return setLostPersonConsent(target, fixture.senior, false, 'v1');
          return revokeLostPersonDeviceGrant(target, fixture.credential);
        };
        let first;
        let second;
        try {
          first = positionFirst ? position(firstPool) : finish(firstPool);
          await Promise.race([
            held.promise,
            first.then(() => { throw new Error('First operation did not reach the expected lock'); })
          ]);
          second = positionFirst ? finish(secondPool) : position(secondPool);
          second.catch(() => {});
          const pid = await Promise.race([
            secondPid.promise,
            second.then(() => { throw new Error('Second operation did not start a transaction'); })
          ]);
          await waitForLock(admin, pid);
        } finally {
          release.resolve();
          await Promise.allSettled([first, second].filter(Boolean));
        }
        const firstResult = await first;
        const secondResult = await second;
        const positionResult = positionFirst ? firstResult : secondResult;
        if (positionFirst) assert.ok(positionResult.positionId);
        else if (action === 'close') assert.deepEqual(positionResult, { error: 'inactive_event' });
        else assert.equal(positionResult, null);
        const { rows: eventRows } = await pool.query(
          'SELECT status, close_reason FROM app_lost_person_events WHERE id = $1', [fixture.event]
        );
        assert.deepEqual(eventRows[0], action === 'revoke'
          ? { status: 'active', close_reason: null }
          : { status: 'closed', close_reason: action === 'close' ? 'found' : 'consent_revoked' });
        if (action === 'withdraw') {
          const { rows: consentRows } = await pool.query(
            'SELECT consented FROM app_lost_person_consent WHERE senior_user_id = $1', [fixture.senior]
          );
          assert.equal(consentRows[0].consented, false);
        }
        if (action === 'revoke') {
          assert.equal(positionFirst ? secondResult : firstResult, true);
          assert.equal(await getLostPersonDeviceGrant(pool, fixture.credential), null);
          assert.equal(await position(pool), null);
        }
        const { rows } = await pool.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1',
          [fixture.event]);
        assert.equal(rows[0].count, action === 'revoke' && positionFirst ? 1 : 0,
          `${action}: unexpected number of retained positions`);
      }
    }

    for (const rotateFirst of [true, false]) {
      const fixture = await createFixture(pool);
      const held = deferred();
      const release = deferred();
      const secondPid = deferred();
      let heldOnce = false;
      const holdQuery = rotateFirst ? 'INSERT INTO app_lost_person_device_grants' : 'DELETE FROM app_lost_person_device_grants';
      const firstPool = observedPool(pool, () => {}, async sql => {
        if (!heldOnce && sql.includes(holdQuery)) {
          heldOnce = true;
          held.resolve();
          await release.promise;
        }
      });
      const secondPool = observedPool(pool, pid => secondPid.resolve(pid), async () => {});
      const rotate = target => createLostPersonDeviceGrant(target, fixture.senior, fixture.session, fixture.subscription);
      const revoke = target => revokeLostPersonDeviceGrant(target, fixture.credential);
      let first;
      let second;
      try {
        first = rotateFirst ? rotate(firstPool) : revoke(firstPool);
        await Promise.race([
          held.promise,
          first.then(() => { throw new Error('First operation did not reach the expected lock'); })
        ]);
        second = rotateFirst ? revoke(secondPool) : rotate(secondPool);
        second.catch(() => {});
        const pid = await Promise.race([
          secondPid.promise,
          second.then(() => { throw new Error('Second operation did not start a transaction'); })
        ]);
        await waitForLock(admin, pid);
      } finally {
        release.resolve();
        await Promise.allSettled([first, second].filter(Boolean));
      }
      const firstResult = await first;
      const secondResult = await second;
      const replacement = rotateFirst ? firstResult : secondResult;
      const revoked = rotateFirst ? secondResult : firstResult;
      assert.equal(revoked, !rotateFirst);
      assert.notEqual(replacement, fixture.credential);
      assert.equal(await getLostPersonDeviceGrant(pool, fixture.credential), null);
      assert.deepEqual(await getLostPersonDeviceGrant(pool, replacement), {
        senior_user_id: fixture.senior, subscription_id: fixture.subscription
      });
    }

    for (const issuanceFirst of [true, false]) {
      const fixture = await createFixture(pool);
      const attempt = randomUUID();
      const held = deferred();
      const release = deferred();
      const secondPid = deferred();
      let heldOnce = false;
      const firstPool = observedPool(pool, () => {}, async sql => {
        if (!heldOnce && sql.includes('INSERT INTO app_lost_person_grant_attempts')) {
          heldOnce = true;
          held.resolve();
          await release.promise;
        }
      });
      const secondPool = observedPool(pool, pid => secondPid.resolve(pid), async () => {});
      const issue = target => createLostPersonDeviceGrant(target, fixture.senior, fixture.session, fixture.subscription, attempt);
      const cancel = target => cancelLostPersonDeviceGrantAttempt(target, fixture.senior, fixture.session, fixture.subscription, attempt);
      let first;
      let second;
      try {
        first = issuanceFirst ? issue(firstPool) : cancel(firstPool);
        await Promise.race([
          held.promise,
          first.then(() => { throw new Error('First operation did not reach the expected lock'); })
        ]);
        second = issuanceFirst ? cancel(secondPool) : issue(secondPool);
        second.catch(() => {});
        const pid = await Promise.race([
          secondPid.promise,
          second.then(() => { throw new Error('Second operation did not start a transaction'); })
        ]);
        await waitForLock(admin, pid);
      } finally {
        release.resolve();
        await Promise.allSettled([first, second].filter(Boolean));
      }
      const issued = issuanceFirst ? await first : await second;
      const cancelled = issuanceFirst ? await second : await first;
      assert.equal(cancelled, true);
      if (issuanceFirst) {
        assert.ok(issued);
        assert.equal(await getLostPersonDeviceGrant(pool, issued), null);
      } else {
        assert.equal(issued, null);
        assert.ok(await getLostPersonDeviceGrant(pool, fixture.credential));
      }
      assert.equal(await issue(pool), null);
    }
  } finally {
    if (pool) await pool.end();
    if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
