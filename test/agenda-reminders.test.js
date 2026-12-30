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
    CREATE TABLE app_users (id UUID PRIMARY KEY, is_active BOOLEAN NOT NULL, agenda_timezone TEXT);
    CREATE TABLE app_personal_events (
      id UUID PRIMARY KEY, owner_user_id UUID NOT NULL REFERENCES app_users(id),
      title TEXT NOT NULL, starts_at TIMESTAMPTZ NOT NULL, recurrence TEXT NOT NULL, recurrence_timezone TEXT,
      recurrence_start_date DATE, recurrence_local_time TIME,
      reminder_minutes INTEGER, reminder_last_occurrence TIMESTAMPTZ, reminder_last_notification_id UUID
    );
    CREATE TABLE app_notifications (
      id UUID PRIMARY KEY, user_id UUID, notification_type TEXT, title TEXT,
      message TEXT, entity_type TEXT, entity_id UUID
    );
  `);
  await db.query('INSERT INTO app_users (id, is_active) VALUES ($1, TRUE)', [owner]);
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
  await db.query('INSERT INTO app_users (id, is_active) VALUES ($1, FALSE)', [inactive]);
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

test('new recurring reminders use their event zone and the owner display zone', async () => {
  await db.query("UPDATE app_users SET agenda_timezone = 'Asia/Tokyo' WHERE id = $1", [owner]);
  try {
    const id = await addEvent('2027-10-31T05:30:00Z', 60, 'weekly');
    await db.query("UPDATE app_personal_events SET recurrence_timezone = 'America/New_York' WHERE id = $1", [id]);
    assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-11-07T04:30:00Z')), true);
    const rows = (await db.query('SELECT message FROM app_notifications')).rows;
    assert.equal(rows.length, 1);
    assert.match(rows[0].message, /07\/11\/2027 à 14:30 \(Asia\/Tokyo\)/u);
    assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-11-07T04:45:00Z')), false);
  } finally {
    await db.query('UPDATE app_users SET agenda_timezone = NULL WHERE id = $1', [owner]);
  }
});

test('a shifted spring occurrence does not change the following weekly reminder time', async () => {
  const id = await addEvent('2027-03-28T01:30:00Z', 60, 'weekly');
  await db.query(`UPDATE app_personal_events
    SET recurrence_timezone = 'Europe/Paris', recurrence_start_date = '2027-03-28',
        recurrence_local_time = '02:30' WHERE id = $1`, [id]);
  assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-03-28T00:30:00Z')), true);
  assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-04-03T23:29:59Z')), false);
  assert.equal(await createDueAgendaReminder(pool, notify, new Date('2027-04-03T23:30:00Z')), true);
  const messages = (await db.query('SELECT message FROM app_notifications ORDER BY message')).rows.map(row => row.message);
  assert.match(messages[0], /04\/04\/2027 à 02:30/u);
  assert.match(messages[1], /28\/03\/2027 à 03:30/u);
});

test('an unresolvable occurrence is reported without blocking an eligible reminder', async () => {
  const missing = await addEvent('2011-12-23T22:00:00Z', 60, 'weekly');
  await db.query("UPDATE app_personal_events SET recurrence_timezone = 'Pacific/Apia' WHERE id = $1", [missing]);
  const due = await addEvent('2011-12-30T01:00:00Z', 60);
  const now = new Date('2011-12-30T00:00:00Z');
  assert.equal(await createDueAgendaReminder(pool, notify, now), true);
  const rows = (await db.query('SELECT entity_id FROM app_notifications')).rows;
  assert.equal(rows[0].entity_id, due);
  await assert.rejects(createDueAgendaReminder(pool, notify, now), /occurrence reste impossible/);
});
