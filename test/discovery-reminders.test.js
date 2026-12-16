const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const { createAuthService } = require('../auth');
const { createDueDiscoveryReminder } = require('../discovery-reminders');

test('discovery reminder preferences, scheduling and notification queue', async t => {
  const db = new PGlite();
  const query = async (sql, params) => {
    if (!params && sql.includes(';')) {
      const results = await db.exec(sql);
      return results[results.length - 1];
    }
    return db.query(sql, params);
  };
  const pool = { query, async connect() { return { query, release() {} }; } };
  const pg = require('pg');
  const originalPool = pg.Pool;
  const previousUrl = process.env.DATABASE_URL;
  pg.Pool = class { constructor() { return pool; } };
  process.env.DATABASE_URL = 'postgresql://test.invalid/test';
  const app = require('../server');
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    pg.Pool = originalPool;
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    await db.close();
  });
  await createAuthService(pool).ensureSchema();
  await createAuthService(pool).ensureSchema();
  const users = {};
  for (const [index, role] of ['senior', 'aidant', 'pro'].entries()) {
    const id = randomUUID();
    const profile = randomUUID();
    const token = String(index + 1).repeat(64);
    await query('INSERT INTO senior_profiles (id, name) VALUES ($1, $2)', [profile, role]);
    await query(`INSERT INTO app_users (id, senior_id, name, email, role, verification_status,
      verification_reviewed_at, password_salt, password_hash)
      VALUES ($1, $2, $3, $4, $3, 'approved', CURRENT_TIMESTAMP, $5, $6)`,
    [id, profile, role, `${role}@example.test`, '0'.repeat(32), '0'.repeat(128)]);
    await query(`INSERT INTO app_sessions (token_hash, user_id, expires_at)
      VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
    [createHash('sha256').update(token).digest('hex'), id]);
    users[role] = { id, token };
  }
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(role, method = 'GET', body, path = '/api/account/discovery-reminder') {
    const response = await fetch(base + path, { method,
      headers: { ...(role ? { Authorization: `Bearer ${users[role].token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, cache: response.headers.get('cache-control'), data: await response.json() };
  }
  assert.equal((await request(null)).status, 401);
  assert.equal((await request('pro')).status, 403);
  assert.equal((await request('senior', 'PUT', { frequency: 'monthly' })).status, 400);
  for (const role of ['senior', 'aidant']) {
    assert.deepEqual(await request(role), { status: 200, cache: 'private, no-store', data: { frequency: 'off' } });
  }
  const interests = await request('senior', 'PUT', { interests: ['jeux', 'nature'], text: '' }, '/api/account/daily-interests');
  assert.equal(interests.status, 200);
  assert.deepEqual(interests.data.interests, ['jeux', 'nature']);
  assert.equal((await request('senior', 'PUT', { frequency: 'daily' })).status, 200);
  assert.equal((await request('aidant', 'PUT', { frequency: 'weekly' })).status, 200);
  const next = async role => (await query(`SELECT discovery_reminder_next_date::text AS next
    FROM app_users WHERE id = $1`, [users[role].id])).rows[0].next;
  const initial = await next('senior');
  await request('senior', 'PUT', { frequency: 'daily' });
  assert.equal(await next('senior'), initial);

  await query("UPDATE app_users SET discovery_reminder_next_date = '2028-03-26' WHERE id = $1", [users.senior.id]);
  await query("UPDATE app_users SET discovery_reminder_next_date = '2028-04-04' WHERE id = $1", [users.aidant.id]);
  const notify = async (client, id, type, title, message, entityType, entityId) => {
    const notification = randomUUID();
    await client.query(`INSERT INTO app_notifications
      (id, user_id, notification_type, title, message, entity_type, entity_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [notification, id, type, title, message, entityType, entityId]);
    for (const channel of ['push', 'sms', 'email']) {
      await client.query(`INSERT INTO app_notification_deliveries (id, notification_id, user_id, channel)
        VALUES ($1,$2,$3,$4)`, [randomUUID(), notification, id, channel]);
    }
  };
  assert.equal(await createDueDiscoveryReminder(pool, notify, new Date('2028-03-26T07:59:00Z')), false);
  assert.equal(await createDueDiscoveryReminder(pool, notify, new Date('2028-03-26T08:00:00Z')), true);
  assert.equal(await createDueDiscoveryReminder(pool, notify, new Date('2028-03-26T08:01:00Z')), false);
  assert.equal(await next('senior'), '2028-03-27');
  let queued = await query(`SELECT n.user_id, n.title, n.message, count(d.id)::int AS count
    FROM app_notifications n JOIN app_notification_deliveries d ON d.notification_id = n.id
    GROUP BY n.id`);
  assert.equal(queued.rows[0].count, 3);
  assert.equal(queued.rows[0].user_id, users.senior.id);
  assert.doesNotMatch(queued.rows[0].message, /senior@example|nature/);
  assert.equal(await createDueDiscoveryReminder(pool, notify, new Date('2028-03-27T08:00:00Z')), true);
  assert.equal((await query("SELECT count(*)::int AS count FROM app_notifications WHERE notification_type = 'discovery_reminder'")).rows[0].count, 1);
  assert.equal((await query('SELECT count(*)::int AS count FROM app_notification_deliveries')).rows[0].count, 3);
  await request('senior', 'PUT', { frequency: 'off' });
  queued = await query('SELECT * FROM app_notification_deliveries');
  assert.equal(queued.rows.length, 0);
  assert.equal(await next('senior'), null);
  assert.equal((await request('aidant')).data.frequency, 'weekly');
  assert.equal(await createDueDiscoveryReminder(pool, notify, new Date('2028-04-04T16:00:00Z')), false);
  await assert.rejects(createDueDiscoveryReminder(pool, async () => { throw new Error('test'); },
    new Date('2028-04-05T08:00:00Z')), /test/);
  assert.equal(await next('aidant'), '2028-04-04');
  assert.equal(await createDueDiscoveryReminder(pool, notify, new Date('2028-04-05T08:00:00Z')), true);
  assert.equal(await next('aidant'), '2028-04-12');
  assert.equal(await createDueDiscoveryReminder(pool, notify, new Date('2028-04-05T08:01:00Z')), false);
  await request('aidant', 'PUT', { frequency: 'daily' });
  assert.equal((await query('SELECT * FROM app_notification_deliveries')).rows.length, 0);
});
