const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { randomBytes, randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createAuthService } = require('../auth');
const { observeLocalOutlookCreation } = require('../personal-outlook-local');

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

after(async () => { await db.close(); });

async function fixture() {
  const ownerUserId = randomUUID();
  const profileId = randomUUID();
  const sessionHash = randomBytes(32).toString('hex');
  const eventId = randomUUID();
  const transactionId = randomUUID();
  await pool.query(`INSERT INTO senior_profiles (id, name) VALUES ($1, 'Alice')`, [profileId]);
  await pool.query(`INSERT INTO app_users (id, senior_id, name, email, role, password_salt, password_hash)
    VALUES ($1, $2, 'Alice', $3, 'senior', $4, $5)`,
  [ownerUserId, profileId, `${ownerUserId}@example.test`, '0'.repeat(32), '0'.repeat(128)]);
  await pool.query(`INSERT INTO app_sessions (token_hash, user_id, expires_at)
    VALUES ($1, $2, clock_timestamp() + INTERVAL '1 hour')`, [sessionHash, ownerUserId]);
  await pool.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes, is_private)
    VALUES ($1, $2, 'Privé', '2024-02-29T23:59:30.123456Z', 60, TRUE)`, [eventId, ownerUserId]);
  return { pool, ownerUserId, sessionHash, eventId, transactionId };
}

test('Outlook local observation preserves the owner and database microseconds without writing', async () => {
  const f = await fixture();
  const result = await observeLocalOutlookCreation(f);
  assert.equal(result.localSnapshot.id, f.eventId);
  assert.equal(result.localSnapshot.owner_user_id, f.ownerUserId);
  assert.equal(result.localSnapshot.starts_at, '2024-02-29T23:59:30.123456');
  assert.deepEqual(result.details, {
    transactionId: f.transactionId, title: 'Privé',
    start: '2024-02-29T23:59:30.123456', end: '2024-03-01T00:59:30.123456'
  });
  const { rows } = await pool.query('SELECT title, is_private FROM app_personal_events WHERE id = $1', [f.eventId]);
  assert.deepEqual(rows, [{ title: 'Privé', is_private: true }]);
});

test('Outlook local observation requires an eligible owner, live session and owned event', async () => {
  const f = await fixture();
  const other = await fixture();
  await assert.rejects(observeLocalOutlookCreation({ ...f, sessionHash: 'invalid' }), error => error.status === 401);
  await assert.rejects(observeLocalOutlookCreation({ ...f, transactionId: 'invalid' }), TypeError);
  await assert.rejects(observeLocalOutlookCreation({ ...f, eventId: other.eventId }), error => error.status === 409);
  await assert.rejects(observeLocalOutlookCreation({ ...f, sessionHash: other.sessionHash }), error => error.status === 409);
  await pool.query('UPDATE app_sessions SET expires_at = clock_timestamp() WHERE token_hash = $1', [f.sessionHash]);
  await assert.rejects(observeLocalOutlookCreation(f), error => error.status === 409);
  await pool.query(`UPDATE app_sessions SET expires_at = clock_timestamp() + INTERVAL '1 hour' WHERE token_hash = $1`,
    [f.sessionHash]);
  await pool.query('UPDATE app_users SET is_active = FALSE WHERE id = $1', [f.ownerUserId]);
  await assert.rejects(observeLocalOutlookCreation(f), error => error.status === 409);
});

test('Outlook local observation refuses unsupported events instead of discarding fields', async () => {
  const f = await fixture();
  for (const [column, value] of [
    ['is_private', false], ['recurrence', 'weekly'], ['reminder_minutes', 5], ['birth_date', '1990-01-01']
  ]) {
    await pool.query(`UPDATE app_personal_events SET ${column} = $2 WHERE id = $1`, [f.eventId, value]);
    await assert.rejects(observeLocalOutlookCreation(f), /sans perte/);
    await pool.query(`UPDATE app_personal_events SET ${column} = $2 WHERE id = $1`,
      [f.eventId, column === 'is_private' ? true : column === 'recurrence' ? 'none' : null]);
  }
  for (const date of ['0001-01-01 00:00:00+00 BC', '10000-01-01 00:00:00+00']) {
    await pool.query('UPDATE app_personal_events SET starts_at = $2::timestamptz WHERE id = $1', [f.eventId, date]);
    await assert.rejects(observeLocalOutlookCreation(f), /sans perte/);
  }
});

test('Outlook local observation fails if the session expires before the snapshot is returned', async () => {
  const f = await fixture();
  const wrappedPool = {
    async connect() {
      const client = await pool.connect();
      return {
        async query(sql, params) {
          const result = await client.query(sql, params);
          if (sql.startsWith('SELECT event.id::text')) {
            await client.query('UPDATE app_sessions SET expires_at = clock_timestamp() WHERE token_hash = $1',
              [f.sessionHash]);
          }
          return result;
        },
        release: client.release.bind(client)
      };
    }
  };
  await assert.rejects(observeLocalOutlookCreation({ ...f, pool: wrappedPool }), error => error.status === 409);
  assert.equal((await observeLocalOutlookCreation(f)).localSnapshot.id, f.eventId);
});

test('Outlook local observation propagates database failures and discards uncertain connections', async () => {
  const f = await fixture();
  for (const scenario of ['read', 'commit', 'rollback']) {
    const failure = new Error(`${scenario} failed`);
    const rollbackFailure = new Error('rollback failed');
    let discarded;
    const wrappedPool = {
      async connect() {
        const client = await pool.connect();
        return {
          async query(sql, params) {
            if (sql.startsWith('SELECT event.id::text') && scenario !== 'commit') throw failure;
            const result = await client.query(sql, params);
            if (sql === 'COMMIT' && scenario === 'commit') throw failure;
            if (sql === 'ROLLBACK' && scenario === 'rollback') throw rollbackFailure;
            return result;
          },
          release(discard) { discarded = discard; client.release(discard); }
        };
      }
    };
    await assert.rejects(observeLocalOutlookCreation({ ...f, pool: wrappedPool }), error => {
      if (scenario === 'rollback') {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(error.errors, [failure, rollbackFailure]);
      } else {
        assert.equal(error, failure);
      }
      return true;
    });
    assert.equal(discarded, scenario !== 'read');
  }
  assert.equal((await observeLocalOutlookCreation(f)).localSnapshot.id, f.eventId);
});
