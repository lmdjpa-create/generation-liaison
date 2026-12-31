const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createAuthService } = require('../auth');
const { getAgendaCountries, getCountryTimeZones, resolveAgendaOccurrence, convertParisPublicEvent } = require('../agenda-timezone');
const { personalOccurrencesQuery, resolveAgendaOccurrenceSql } = require('../agenda-occurrence-sql');

test('country selection offers the available local zones including overseas territories', () => {
  assert.deepEqual(getCountryTimeZones('FR'), ['Europe/Paris']);
  assert.ok(getCountryTimeZones('CA').includes('America/Toronto'));
  assert.ok(getCountryTimeZones('CA').includes('America/Vancouver'));
  assert.ok(getCountryTimeZones('GF').includes('America/Cayenne'));
  assert.ok(getCountryTimeZones('PF').includes('Pacific/Tahiti'));
  assert.deepEqual(getCountryTimeZones('ZZ'), []);
  assert.throws(() => getCountryTimeZones('fr'), RangeError);
  const countries = getAgendaCountries('fr');
  assert.deepEqual(countries.filter(country => country.name === 'France').map(country => country.code), ['FR']);
  assert.equal(new Set(countries.map(country => country.name)).size, countries.length);
  assert.ok(countries.some(country => country.code === 'CA' && country.timeZones.length > 1));
  assert.throws(() => getAgendaCountries('invalid'), RangeError);
});

test('new recurring events use the first occurrence of repeated local times', () => {
  assert.equal(resolveAgendaOccurrence('2027-10-31', '02:30', 'Europe/Paris').toISOString(),
    '2027-10-31T00:30:00.000Z');
  assert.equal(resolveAgendaOccurrence('2027-11-07', '01:30', 'America/New_York').toISOString(),
    '2027-11-07T05:30:00.000Z');
  assert.equal(resolveAgendaOccurrence('2027-04-04', '01:45', 'Australia/Lord_Howe').toISOString(),
    '2027-04-03T14:45:00.000Z');
});

test('missing local times move forward exactly one hour', () => {
  assert.equal(resolveAgendaOccurrence('2027-03-28', '02:30', 'Europe/Paris').toISOString(),
    '2027-03-28T01:30:00.000Z');
  assert.equal(resolveAgendaOccurrence('2027-10-03', '02:15', 'Australia/Lord_Howe').toISOString(),
    '2027-10-02T16:15:00.000Z');
  assert.throws(() => resolveAgendaOccurrence('2011-12-30', '12:00', 'Pacific/Apia'),
    /reste inexistante/);
});

test('normal local times and invalid inputs are handled explicitly', () => {
  assert.equal(resolveAgendaOccurrence('2027-01-15', '10:00', 'America/New_York').toISOString(),
    '2027-01-15T15:00:00.000Z');
  assert.throws(() => resolveAgendaOccurrence('2027-02-29', '10:00', 'Europe/Paris'), RangeError);
  assert.throws(() => resolveAgendaOccurrence('2027-01-15', '24:00', 'Europe/Paris'), RangeError);
  assert.throws(() => resolveAgendaOccurrence('2027-01-15', '10:00', 'Not/A_Timezone'), RangeError);
});

test('public Paris outings convert to the same instant, including across day boundaries', () => {
  const la = convertParisPublicEvent('2027-06-15', '01:30', 'America/Los_Angeles');
  assert.equal(la.date, '2027-06-14');
  assert.equal(la.time, '16:30');
  assert.equal(la.instant.toISOString(), '2027-06-14T23:30:00.000Z');
  const kiribati = convertParisPublicEvent('2027-01-15', '20:30', 'Pacific/Kiritimati');
  assert.equal(kiribati.date, '2027-01-16');
  assert.equal(kiribati.time, '09:30');
  assert.equal(kiribati.instant.toISOString(), '2027-01-15T19:30:00.000Z');
  const india = convertParisPublicEvent('2027-06-15', '14:30', 'Asia/Kolkata');
  assert.equal(india.time, '18:00');
});

test('public outing conversion rejects missing and repeated times and lost precision', () => {
  assert.throws(() => convertParisPublicEvent('2027-03-28', '02:30', 'Europe/Paris'), /inexistante ou ambiguë/);
  assert.throws(() => convertParisPublicEvent('2027-10-31', '02:30', 'Europe/Paris'), /inexistante ou ambiguë/);
  assert.throws(() => convertParisPublicEvent('2027-11-07', '07:30', 'America/New_York'), /dans votre fuseau est ambiguë/);
  assert.throws(() => convertParisPublicEvent('1900-01-01', '10:00', 'Europe/London'), /précisément/);
});

test('database occurrence resolution agrees on repeated and missing hours', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const sql = `SELECT ${resolveAgendaOccurrenceSql('$1::timestamp', '$2::text')} AS instant`;
  for (const [date, time, zone] of [
    ['2027-10-31', '02:30', 'Europe/Paris'],
    ['2027-03-28', '02:30', 'Europe/Paris'],
    ['2027-11-07', '01:30', 'America/New_York'],
    ['2027-04-04', '01:45', 'Australia/Lord_Howe'],
    ['2027-10-03', '02:15', 'Australia/Lord_Howe'],
    ['2027-01-15', '10:00', 'Asia/Kolkata']
  ]) {
    const result = await db.query(sql, [`${date} ${time}:00`, zone]);
    assert.equal(new Date(result.rows[0].instant).toISOString(),
      resolveAgendaOccurrence(date, time, zone).toISOString(), `${date} ${time} ${zone}`);
  }
  const skippedDay = await db.query(sql, ['2011-12-30 12:00:00', 'Pacific/Apia']);
  assert.equal(skippedDay.rows[0].instant, null);
});

test('recurring events retain their own zone while legacy events keep Paris rules', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE events (
    owner_id TEXT, title TEXT, starts_at TIMESTAMPTZ, recurrence TEXT, recurrence_timezone TEXT,
    recurrence_start_date DATE, recurrence_local_time TIME, birth_date DATE
  )`);
  await db.query(`INSERT INTO events (owner_id, title, starts_at, recurrence, recurrence_timezone) VALUES
    ('u', 'New York', '2027-03-07T07:30:00Z', 'weekly', 'America/New_York'),
    ('u', 'Paris legacy', '2027-10-24T00:30:00Z', 'weekly', NULL),
    ('u', 'Paris new', '2027-10-24T00:30:00Z', 'weekly', 'Europe/Paris'),
    ('u', 'Kiritimati', '2027-03-06T10:15:00Z', 'weekly', 'Pacific/Kiritimati')`);
  const query = personalOccurrencesQuery('SELECT * FROM events WHERE owner_id = $1');
  const spring = await db.query(query, ['u', '2027-03-13', '2027-03-15']);
  const springTimes = Object.fromEntries(spring.rows.map(row => [row.title, new Date(row.occurrence_at).toISOString()]));
  assert.equal(springTimes['New York'], '2027-03-14T07:30:00.000Z');
  assert.equal(springTimes.Kiritimati, '2027-03-13T10:15:00.000Z');
  const autumn = await db.query(query, ['u', '2027-10-31', '2027-11-01']);
  const autumnTimes = Object.fromEntries(autumn.rows.map(row => [row.title, new Date(row.occurrence_at).toISOString()]));
  assert.equal(autumnTimes['Paris legacy'], '2027-10-31T01:30:00.000Z');
  assert.equal(autumnTimes['Paris new'], '2027-10-31T00:30:00.000Z');
  const viewerQuery = personalOccurrencesQuery('SELECT * FROM events WHERE owner_id = $1', '$4::text');
  const viewer = await db.query(viewerQuery, ['u', '2027-03-13', '2027-03-14', 'America/Los_Angeles']);
  const viewerTimes = Object.fromEntries(viewer.rows.map(row => [row.title, new Date(row.occurrence_at).toISOString()]));
  assert.equal(viewerTimes.Kiritimati, '2027-03-13T10:15:00.000Z');
  assert.equal(viewerTimes['New York'], '2027-03-14T07:30:00.000Z');
});

test('agenda migration preserves existing events and defaults new records to private', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (sql, params) => {
    if (!params && sql.includes(';')) {
      const results = await db.exec(sql);
      return results[results.length - 1];
    }
    return db.query(sql, params);
  };
  const pool = { query };
  await createAuthService(pool).ensureSchema();
  const user = randomUUID();
  const profile = randomUUID();
  const event = randomUUID();
  await query('INSERT INTO senior_profiles (id, name) VALUES ($1, $2)', [profile, 'Alice']);
  await query(`INSERT INTO app_users (id, senior_id, name, email, role, password_salt, password_hash)
    VALUES ($1, $2, 'Alice', 'alice@example.test', 'senior', $3, $4)`,
  [user, profile, '0'.repeat(32), '0'.repeat(128)]);
  await query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes, recurrence)
    VALUES ($1, $2, 'Rendez-vous', '2027-03-21T09:00:00Z', 60, 'weekly')`, [event, user]);
  await db.exec(`ALTER TABLE app_users DROP COLUMN agenda_country, DROP COLUMN agenda_timezone;
    ALTER TABLE app_personal_events DROP COLUMN recurrence_timezone, DROP COLUMN recurrence_start_date,
      DROP COLUMN recurrence_local_time, DROP COLUMN is_private;`);
  await createAuthService(pool).ensureSchema();
  const privateEvent = randomUUID();
  await query(`INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
    VALUES ($1, $2, 'Privé', '2027-03-21T12:00:00Z', 30)`, [privateEvent, user]);
  await createAuthService(pool).ensureSchema();
  const result = await query(`SELECT u.agenda_country, u.agenda_timezone, e.recurrence_timezone,
    e.recurrence_start_date, e.recurrence_local_time, e.is_private,
    e.starts_at, e.recurrence FROM app_users u JOIN app_personal_events e ON e.owner_user_id = u.id
    WHERE u.id = $1 AND e.id = $2`, [user, event]);
  assert.equal(result.rows[0].agenda_country, null);
  assert.equal(result.rows[0].agenda_timezone, null);
  assert.equal(result.rows[0].recurrence_timezone, null);
  assert.equal(result.rows[0].recurrence_start_date, null);
  assert.equal(result.rows[0].recurrence_local_time, null);
  assert.equal(result.rows[0].is_private, false);
  assert.equal(new Date(result.rows[0].starts_at).toISOString(), '2027-03-21T09:00:00.000Z');
  assert.equal(result.rows[0].recurrence, 'weekly');
  assert.equal((await query('SELECT is_private FROM app_personal_events WHERE id = $1', [privateEvent])).rows[0].is_private, true);
});
