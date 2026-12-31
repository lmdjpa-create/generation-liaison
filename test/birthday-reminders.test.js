const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const { createDueBirthdayReminder } = require('../birthday-reminders');

test('birthday reminders use the owner local day and 09:00, with Paris for legacy accounts', async t => {
  const db = new PGlite();
  await db.waitReady;
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE app_users (id TEXT PRIMARY KEY, is_active BOOLEAN NOT NULL, agenda_timezone TEXT);
    CREATE TABLE app_personal_events (
      id TEXT PRIMARY KEY, owner_user_id TEXT REFERENCES app_users(id), title TEXT,
      birth_date DATE, birthday_last_reminded_year INTEGER
    );
    INSERT INTO app_users VALUES
      ('east', TRUE, 'Pacific/Kiritimati'), ('legacy', TRUE, NULL), ('west', TRUE, 'America/Los_Angeles');
    INSERT INTO app_personal_events VALUES
      ('east-event', 'east', 'Est', '2000-01-02', NULL),
      ('legacy-event', 'legacy', 'Paris', '2000-01-02', NULL),
      ('west-event', 'west', 'Ouest', '2000-01-02', NULL);
  `);
  const pool = { connect: async () => ({ query: db.query.bind(db), release() {} }) };
  const sent = [];
  const notify = async (client, userId, type, title, message, entityType, entityId) =>
    sent.push({ userId, message, entityId });
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2027-01-01T18:59:59Z')), false);
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2027-01-01T19:00:00Z')), true);
  assert.deepEqual(sent.map(item => item.userId), ['east']);
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2027-01-02T07:59:59Z')), false);
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2027-01-02T08:00:00Z')), true);
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2027-01-02T16:59:59Z')), false);
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2027-01-02T17:00:00Z')), true);
  assert.deepEqual(sent.map(item => item.userId), ['east', 'legacy', 'west']);
  assert.ok(sent.every(item => /27 ans aujourd’hui/.test(item.message)));
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2027-01-02T18:00:00Z')), false);
});
