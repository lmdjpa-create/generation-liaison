const assert = require('node:assert/strict');
const { before, after, beforeEach, test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createDueAgendaReminder } = require('../agenda-reminders');

let db;
let pool;
const owner = randomUUID();

before(async () => {
  db = new PGlite();
  await db.waitReady;
  await db.exec(`
    CREATE TABLE app_users (id UUID PRIMARY KEY, is_active BOOLEAN NOT NULL);
    CREATE TABLE app_personal_events (
      id UUID PRIMARY KEY, owner_user_id UUID NOT NULL REFERENCES app_users(id),
      title TEXT NOT NULL, starts_at TIMESTAMPTZ NOT NULL, recurrence TEXT NOT NULL,
      reminder_minutes INTEGER, reminder_last_occurrence TIMESTAMPTZ, reminder_last_notification_id UUID
    );
    CREATE TABLE app_notifications (
      id UUID PRIMARY KEY, user_id UUID, notification_type TEXT, title TEXT,
      message TEXT, entity_type TEXT, entity_id UUID
    );
  `);
  await db.query('INSERT INTO app_users VALUES ($1, TRUE)', [owner]);
  pool = { connect: async () => ({ query: db.query.bind(db), release() {} }) };
});

beforeEach(async () => {
  await db.exec('DELETE FROM app_notifications; DELETE FROM app_personal_events');
});

after(async () => { if (db) await db.close(); });

async function addEvent(start, reminderMinutes, recurrence = 'none') {
  const id = randomUUID();
  await db.query(
    `INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, recurrence, reminder_minutes)
     VALUES ($1, $2, 'Rendez-vous privé', $3, $4, $5)`,
    [id, owner, start, recurrence, reminderMinutes]
  );
  return id;
}

async function notify(client, userId, type, title, message, entityType, entityId) {
  const id = randomUUID();
  await client.query('INSERT INTO app_notifications VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [id, userId, type, title, message, entityType, entityId]);
  return id;
}

test('each selected delay creates one owner-only reminder at the correct time', async () => {
  for (const minutes of [60, 120, 480, 720, 1440]) {
    await db.exec('DELETE FROM app_notifications; DELETE FROM app_personal_events');
    const start = new Date('2027-06-15T12:00:00Z');
    const id = await addEvent(start, minutes);
    const due = start.getTime() - minutes * 60 * 1000;
    assert.equal(await createDueAgendaReminder(pool, notify, new Date(due - 1000)), false);
    assert.equal(await createDueAgendaReminder(pool, notify, new Date(due)), true);
    assert.equal(await createDueAgendaReminder(pool, notify, new Date(due + 1000)), false);
    const { rows } = await db.query('SELECT * FROM app_notifications');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user_id, owner);
    assert.equal(rows[0].entity_id, id);
    assert.equal(rows[0].notification_type, 'agenda_reminder');
    assert.equal(rows[0].message, 'Votre rendez-vous « Rendez-vous privé » est prévu le 15/06/2027 à 14:00 (heure de Paris).');
  }
});

test('failed insertion rolls back, and past or disabled events do not alert', async () => {
  const start = new Date('2027-06-15T12:00:00Z');
  await addEvent(start, null);
  assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-06-15T11:00:00Z')), false);
  await addEvent(start, 60);
  await assert.rejects(createDueAgendaReminder(pool, async () => { throw new Error('insertion failed'); },
    new Date('2027-06-15T11:00:00Z')), /insertion failed/u);
  assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-06-15T11:00:00Z')), true);
  await addEvent(start, 60);
  assert.equal(await createDueAgendaReminder(pool, notify, start), false);
});

test('inactive owners do not receive reminders', async () => {
  const inactive = randomUUID();
  await db.query('INSERT INTO app_users VALUES ($1, FALSE)', [inactive]);
  await db.query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, recurrence, reminder_minutes)
    VALUES ($1, $2, 'Rendez-vous', '2027-06-15T12:00:00Z', 'none', 60)`, [randomUUID(), inactive]);
  assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-06-15T11:00:00Z')), false);
});

test('weekly and month-end reminders follow the Paris-time calendar', async () => {
  await addEvent('2027-03-21T09:00:00Z', 60, 'weekly');
  assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-03-28T06:59:59Z')), false);
  assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-03-28T07:00:00Z')), true);
  assert.match((await db.query('SELECT message FROM app_notifications')).rows[0].message, /28\/03\/2027 à 10:00 \(heure de Paris\)/u);
  assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-03-28T07:30:00Z')), false);
  assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-04-04T07:00:00Z')), true);
  await db.exec('DELETE FROM app_notifications; DELETE FROM app_personal_events');
  await addEvent('2027-01-31T09:00:00Z', 120, 'monthly');
  assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-02-28T07:00:00Z')), true);
  assert.match((await db.query('SELECT message FROM app_notifications')).rows[0].message, /28\/02\/2027 à 10:00 \(heure de Paris\)/u);
});
