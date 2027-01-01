const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const pg = require('pg');
const delivery = require('../notification-delivery');
const { TERMS_VERSION, createAuthService } = require('../auth');
const { assertScheduleAvailable, lockScheduleParticipants } = require('../schedule-conflicts');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createDueTaskReminder } = require('../task-reminders');
const { createDueBirthdayReminder } = require('../birthday-reminders');
const { createSiteMonitor } = require('../site-monitor');
const { createSiteAlerts } = require('../site-monitor-alerts');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const adminCode = 'test-administrator-code-at-least-32-characters';
let db;
let authSchemaSql;
let server;
let baseUrl;
let sentCode;
let failEmail = false;
let emailConfigured = true;
let failInvitation = false;
let failRegistrationInvitation = false;
let failAdministrativeActivation = false;
const sentInvitations = [];
const sentRegistrationInvitations = [];
const sentAdministrativeActivations = [];
const sentTabletMails = [];
let failTabletMail = false;
let checkedOutClients = 0;
let failConsentListing = false;
let beforePushInsert = null;
let beforePushLanguageUpdate = null;
let beforePushDelete = null;
let failCareHistoryInsert = false;
let failAccountAuditInsert = false;
let failRegistrationLocationConsent = false;
let schemaSql;
const wellbeingAdvisoryLockKeys = [];

before(async () => {
  db = new PGlite();
  await db.waitReady;
  pg.Pool = class {
    async query(sql, values) {
      if (failRegistrationLocationConsent && sql.includes('INSERT INTO app_lost_person_consent')) {
        throw new Error('test registration location consent failure');
      }
      if (failCareHistoryInsert && sql.includes('INSERT INTO establishment_care_consultations')) {
        throw new Error('test care history write failure');
      }
      if (failAccountAuditInsert && sql.includes('INSERT INTO establishment_account_audit')) {
        throw new Error('test account audit write failure');
      }
      if (sql.includes('pg_advisory_xact_lock')) {
        wellbeingAdvisoryLockKeys.push(values[0]);
        return { rows: [] };
      }
      if (beforePushInsert && sql.includes('INSERT INTO app_push_subscriptions') && sql.includes('session_token_hash')) {
        await beforePushInsert();
      }
      if (beforePushLanguageUpdate && sql.includes('UPDATE app_push_subscriptions') && sql.includes('SET language')) {
        await beforePushLanguageUpdate();
      }
      if (beforePushDelete && sql.includes('DELETE FROM app_push_subscriptions') && sql.includes('RETURNING id')) {
        await beforePushDelete();
      }
      if (failConsentListing && sql.includes('SELECT recipient.id, recipient.name, organization.name AS organization_name')) {
        throw new Error('test consent listing failure');
      }
      if (sql.includes('CREATE TABLE IF NOT EXISTS senior_profiles')) {
        schemaSql = sql;
        authSchemaSql = sql;
        await db.exec(sql);
        return { rows: [] };
      }
      const result = await db.query(sql, values);
      return { ...result, rowCount: result.affectedRows };
    }
    async connect() {
      checkedOutClients++;
      return { query: this.query.bind(this), release() { checkedOutClients--; } };
    }
  };
  process.env.DATABASE_URL = 'postgresql://isolated-test';
  process.env.NODE_ENV = 'test';
  process.env.LOST_PERSON_REAL_FEATURE_ENABLED = 'true';
  process.env.ADMIN_EMAILS = 'admin@example.test,chat-admin@example.test,photo-admin@example.test,monitor-admin@example.test,establishment-admin@example.test,establishment-admin-2@example.test,care-admin@example.test,closure-admin@example.test,access-admin@example.test,account-manager-admin@example.test,provision-admin@example.test,overview-admin@example.test,broadcast-admin@example.test,tablet-admin@example.test,tablet-details-admin@example.test';
  process.env.ADMIN_ACCESS_CODE = adminCode;
  process.env.ADMIN_READONLY_EMAILS = 'rights-read@example.test,rights-pending@example.test';
  process.env.ADMIN_ACCOUNTS_EMAILS = 'rights-accounts@example.test';
  process.env.ADMIN_TABLETS_EMAILS = 'rights-tablets@example.test';
  process.env.ADMIN_EMAILS += ',external-directory-admin@example.test,service-race-admin@example.test,visit-reschedule-admin@example.test';
  process.env.ADMIN_EMAILS += ',independent-admin@example.test';
  process.env.ADMIN_EMAILS += ',establishment-doc-admin@example.test';
  process.env.ADMIN_READONLY_EMAILS += ',external-directory-read@example.test,rights-independent-read@example.test';
  process.env.ADMIN_READONLY_EMAILS += ',establishment-doc-read@example.test';
  process.env.PLANNING_COORDINATOR_EMAILS = 'paris-coordinator@example.test';
  process.env.VISUAL_CROSSING_API_KEY = '';
  delivery.isConfigured = () => ({ email: emailConfigured });
  delivery.sendSeniorUnlinkCode = async (email, code) => {
    if (failEmail) throw new Error('test delivery failure');
    sentCode = { email, code };
  };
  delivery.sendSeniorInvitation = async (email, url) => {
    if (failInvitation) throw new Error('test invitation delivery failure');
    sentInvitations.push({ email, url });
  };
  delivery.sendRegistrationInvitation = async (email, url, role) => {
    if (failRegistrationInvitation) throw new Error('test registration invitation failure');
    sentRegistrationInvitations.push({ email, url, role });
  };
  delivery.sendAdministrativeActivation = async (email, url) => {
    if (failAdministrativeActivation) throw new Error('test activation delivery failure');
    sentAdministrativeActivations.push({ email, url });
  };
  delivery.sendTabletStatusEmail = async (email, details) => {
    if (failTabletMail) throw new Error('test tablet email failure');
    sentTabletMails.push({ email, details });
  };
  const app = require('../server');
  const testApp = require('express')();
  for (const file of ['app-mobile.html', 'language.js']) {
    testApp.get(`/${file}`, (req, res) => res.sendFile(file, { root: path.resolve(__dirname, '..') }));
  }
  testApp.use(app);
  server = testApp.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (db) await db.close();
});

async function request(path, { user, body, method = body === undefined ? 'GET' : 'POST', seniorId, admin } = {}) {
  const headers = {};
  if (user) headers.Authorization = `Bearer ${user.token}`;
  if (seniorId) headers['X-Senior-Profile-Id'] = seniorId;
  if (admin) headers['X-Admin-Access-Code'] = adminCode;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, data: await response.json() };
}

// Six months away from today, so automatic birthdays never fall in date-relative calendar assertions.
const SAFE_BIRTH_DATE = `1950-${new Date(Date.now() + 180 * 86400000).toISOString().slice(5, 10)}`.replace('02-29', '02-28');
const TEST_ADDRESS = { street: '10 rue des Lilas', postalCode: '75001', city: 'Paris', country: 'France' };

async function register(email, role, isLegalGuardian = false) {
  const result = await request('/api/auth/register', {
    body: {
      name: email, email, password: 'a-test-password-123', role, isLegalGuardian,
      ...(role === 'pro' ? { homeLatitude: 48.8566, homeLongitude: 2.3522, serviceRadiusKm: 30 } : {}),
      ...(role !== 'pro' ? { accountCommune: { name: 'Paris', code: '75056', latitude: 48.86, longitude: 2.35 } } : {}),
      acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION, birthDate: SAFE_BIRTH_DATE, postalAddress: TEST_ADDRESS
    }
  });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
}

test('lost-person registration agreement is optional, versioned and grants no automatic access', async () => {
  const { LOST_PERSON_WEB_CONSENT_VERSION: version } = require('../lost-person-feature');
  const payload = {
    name: 'Inscription localisation', password: 'a-test-password-123', role: 'senior',
    birthDate: SAFE_BIRTH_DATE, postalAddress: TEST_ADDRESS,
    acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION
  };
  const submit = (email, extra = {}) => request('/api/auth/register', { body: { ...payload, email, ...extra } });
  for (const choice of [undefined, false, true]) {
    const email = `location-registration-${choice}@example.test`;
    const result = await submit(email, {
      locationSharingConsent: choice,
      ...(choice ? { locationSharingConsentVersion: version } : {})
    });
    assert.equal(result.status, 201);
    const user = result.data;
    const consent = await request('/api/lost-person/consent', { user });
    assert.equal(consent.data.consented, choice === true);
    const { rows } = await db.query(
      `SELECT (SELECT COUNT(*) FROM app_lost_person_events WHERE senior_user_id = $1)::int AS events,
              (SELECT COUNT(*) FROM app_lost_person_allowed_recipients WHERE senior_user_id = $1)::int AS recipients`,
      [user.user.id]
    );
    assert.deepEqual(rows[0], { events: 0, recipients: 0 });
    if (choice) {
      const stored = await db.query('SELECT consent_version, consented_at FROM app_lost_person_consent WHERE senior_user_id = $1', [user.user.id]);
      assert.equal(stored.rows[0].consent_version, version);
      assert.ok(stored.rows[0].consented_at);
      assert.equal((await request('/api/lost-person/consent', {
        user, method: 'PUT', body: { consented: false, consentVersion: version }
      })).status, 200);
      assert.equal((await request('/api/lost-person/consent', { user })).data.consented, false);
    }
  }
  for (const [index, extra] of [
    { locationSharingConsent: 'true', locationSharingConsentVersion: version },
    { locationSharingConsent: true },
    { locationSharingConsent: true, locationSharingConsentVersion: 'old-choice' },
    { role: 'aidant', locationSharingConsent: true, locationSharingConsentVersion: version }
  ].entries()) {
    const email = `invalid-location-registration-${index}@example.test`;
    assert.equal((await submit(email, extra)).status, 400);
    assert.equal((await db.query('SELECT id FROM app_users WHERE email = $1', [email])).rows.length, 0);
  }
});

test('lost-person registration consent failure rolls back account creation', async () => {
  const { LOST_PERSON_WEB_CONSENT_VERSION: version } = require('../lost-person-feature');
  const email = 'location-registration-rollback@example.test';
  failRegistrationLocationConsent = true;
  try {
    const result = await request('/api/auth/register', { body: {
      name: 'Inscription interrompue', email, password: 'a-test-password-123', role: 'senior',
      birthDate: SAFE_BIRTH_DATE, postalAddress: TEST_ADDRESS,
      acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION,
      locationSharingConsent: true, locationSharingConsentVersion: version
    } });
    assert.equal(result.status, 500);
    assert.equal((await db.query('SELECT id FROM app_users WHERE email = $1', [email])).rows.length, 0);
    assert.equal((await db.query("SELECT id FROM senior_profiles WHERE name = 'Inscription interrompue'")).rows.length, 0);
  } finally {
    failRegistrationLocationConsent = false;
  }
});

test('lost-person web mode does not enable unfinished Android device routes', async () => {
  const senior = await register('lost-person-disabled@example.test', 'senior');
  const eventId = randomUUID();
  const status = await request('/api/lost-person/status', { user: senior });
  assert.equal(status.status, 200);
  assert.equal(status.data.enabled, true);
  assert.equal(status.data.mode, 'web');
  assert.equal(status.data.active, false);
  assert.equal((await request('/api/lost-person/consent', { user: senior })).data.consented, false);

  for (const [path, method, body] of [
    ['/api/lost-person/device-grants', 'POST', { registrationId: randomUUID(), attemptId: randomUUID() }],
    ['/api/lost-person/device-grants/cancel', 'POST', { registrationId: randomUUID(), attemptId: randomUUID() }],
    ['/api/lost-person/device/grant', 'DELETE'],
    ['/api/lost-person/device/search', 'GET'],
    [`/api/lost-person/device/events/${eventId}/positions`, 'POST', {}]
  ]) {
    const response = await request(path, { user: senior, method, body });
    assert.equal(response.status, 503, path);
    assert.equal(response.data.enabled, false, path);
  }
  const { rows } = await db.query(
    `SELECT (SELECT COUNT(*) FROM app_lost_person_events WHERE senior_user_id = $1)::int AS events,
            (SELECT COUNT(*) FROM app_lost_person_consent WHERE senior_user_id = $1)::int AS consents`,
    [senior.user.id]
  );
  assert.deepEqual(rows[0], { events: 0, consents: 0 });
});

test('lost-person web positions require fresh consent, selected recipients and current relationships', async () => {
  const senior = await register('lost-person-web-senior@example.test', 'senior');
  const aidant = await register('lost-person-web-aidant@example.test', 'aidant');
  const outsider = await register('lost-person-web-outsider@example.test', 'aidant');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  const consentVersion = (await request('/api/lost-person/status', { user: senior })).data.consentVersion;
  const remote = () => request('/api/lost-person/requests', { user: aidant, body: { seniorUserId: senior.user.id } });
  assert.equal((await remote()).status, 403);
  assert.equal((await request('/api/lost-person/consent', {
    user: aidant, method: 'PUT', body: { consented: true, consentVersion }
  })).status, 403);
  assert.equal((await request('/api/lost-person/consent', {
    user: senior, method: 'PUT', body: { consented: true, consentVersion: 'old-android-choice' }
  })).status, 400);
  assert.equal((await request('/api/lost-person/consent', {
    user: senior, method: 'PUT', body: { consented: true, consentVersion }
  })).status, 200);
  assert.equal((await remote()).status, 403);
  assert.equal((await request('/api/lost-person/recipients', {
    user: senior, method: 'PUT', body: { recipientIds: [aidant.user.id, outsider.user.id] }
  })).status, 400);
  assert.equal((await remote()).status, 403);
  assert.equal((await request('/api/lost-person/recipients', {
    user: senior, method: 'PUT', body: { recipientIds: [aidant.user.id] }
  })).status, 200);
  const started = await remote();
  assert.equal(started.status, 201, JSON.stringify(started.data));
  const path = `/api/lost-person/events/${started.data.eventId}`;
  assert.equal((await request(`${path}/position`, { user: aidant })).data.position, null);
  const position = { latitude: 48, longitude: 2, accuracyMeters: 18, capturedAt: new Date().toISOString(), source: 'device' };
  assert.equal((await request(`${path}/positions`, { user: aidant, body: position })).status, 403);
  assert.equal((await request(`${path}/positions`, { user: senior, body: { ...position, source: 'address' } })).status, 400);
  assert.equal((await request(`${path}/positions`, {
    user: senior, body: { ...position, capturedAt: new Date(Date.now() - 121000).toISOString() }
  })).status, 400);
  assert.equal((await request(`${path}/positions`, { user: senior, body: position })).status, 201);
  const read = await request(`${path}/position`, { user: aidant });
  assert.equal(read.status, 200);
  assert.deepEqual(read.data.position, position);
  assert.equal((await request(`${path}/position`, { user: outsider })).status, 404);
  await db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1', [aidant.user.id]);
  assert.equal((await request(`${path}/position`, { user: aidant })).status, 404);
  assert.equal((await remote()).status, 403);
  await db.query('UPDATE app_aidant_senior_links SET suspended_at = NULL WHERE aidant_user_id = $1', [aidant.user.id]);
  assert.equal((await request('/api/lost-person/recipients', {
    user: senior, method: 'PUT', body: { recipientIds: [] }
  })).status, 200);
  assert.equal((await request(`${path}/position`, { user: aidant })).status, 404);
  assert.equal((await remote()).status, 403);
  assert.equal((await request('/api/lost-person/consent', {
    user: senior, method: 'PUT', body: { consented: false, consentVersion }
  })).status, 200);
  assert.equal((await request(`${path}/position`, { user: senior })).status, 404);
  assert.equal((await request(`${path}/positions`, { user: senior, body: position })).status, 403);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1',
    [started.data.eventId])).rows[0].count, 0);
});

test('lost-person web search closure removes positions and rejects later updates', async () => {
  const senior = await register('lost-person-web-close@example.test', 'senior');
  const consentVersion = (await request('/api/lost-person/status', { user: senior })).data.consentVersion;
  await request('/api/lost-person/consent', { user: senior, method: 'PUT', body: { consented: true, consentVersion } });
  const started = await request('/api/lost-person/events', { user: senior, body: {} });
  assert.equal(started.status, 201);
  const path = `/api/lost-person/events/${started.data.eventId}`;
  const position = { latitude: 48, longitude: 2, accuracyMeters: 10, capturedAt: new Date().toISOString(), source: 'device' };
  assert.equal((await request(`${path}/positions`, { user: senior, body: position })).status, 201);
  assert.equal((await request(`${path}/close`, { user: senior, body: { reason: 'found' } })).status, 200);
  assert.equal((await request(`${path}/positions`, { user: senior, body: position })).status, 409);
  assert.equal((await request(`${path}/position`, { user: senior })).status, 404);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1',
    [started.data.eventId])).rows[0].count, 0);
});

test('lost-person status follows the selected person and never leaks another authorized search', async () => {
  const seniors = [
    await register('lost-person-first@example.test', 'senior'),
    await register('lost-person-second@example.test', 'senior')
  ];
  const aidant = await register('lost-person-multiple@example.test', 'aidant');
  const outsider = await register('lost-person-selection-outsider@example.test', 'aidant');
  const eventIds = [];
  for (const senior of seniors) {
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
    const consentVersion = (await request('/api/lost-person/status', { user: senior })).data.consentVersion;
    await request('/api/lost-person/consent', { user: senior, method: 'PUT', body: { consented: true, consentVersion } });
    await request('/api/lost-person/recipients', { user: senior, method: 'PUT', body: { recipientIds: [aidant.user.id] } });
    const started = await request('/api/lost-person/events', { user: senior, body: {} });
    assert.equal(started.status, 201);
    eventIds.push(started.data.eventId);
  }
  for (const [index, senior] of seniors.entries()) {
    const path = `/api/lost-person/status?seniorUserId=${senior.user.id}`;
    const status = await request(path, { user: aidant });
    assert.equal(status.status, 200);
    assert.equal(status.data.event.id, eventIds[index]);
    const denied = await request(path, { user: outsider });
    assert.equal(denied.status, 200);
    assert.equal(denied.data.active, false);
    assert.equal(denied.data.event, null);
  }
  assert.equal((await request(`/api/lost-person/status?seniorUserId=${seniors[1].user.id}`,
    { user: seniors[0] })).status, 403);
  assert.equal((await request('/api/lost-person/status?seniorUserId=not-a-uuid', { user: aidant })).status, 400);
  assert.equal((await request(`/api/lost-person/events/${eventIds[1]}/close`,
    { user: seniors[1], body: { reason: 'found' } })).status, 200);
  assert.equal((await request('/api/lost-person/status', { user: aidant })).data.event.id, eventIds[0]);
});

test('account closure removes lost-person location data and recipient grants', async () => {
  const senior = await register('lost-person-closure-senior@example.test', 'senior');
  const aidant = await register('lost-person-closure-aidant@example.test', 'aidant');
  const eventId = randomUUID();
  await db.query(
    `INSERT INTO app_lost_person_consent (senior_user_id, consented, consent_version)
     VALUES ($1, TRUE, '1')`,
    [senior.user.id]
  );
  await db.query(
    `INSERT INTO app_lost_person_allowed_recipients (senior_user_id, recipient_user_id) VALUES ($1, $2)`,
    [senior.user.id, aidant.user.id]
  );
  await db.query(
    `INSERT INTO app_lost_person_events (id, senior_user_id, consent_version) VALUES ($1, $2, '1')`,
    [eventId, senior.user.id]
  );
  await db.query(
    `INSERT INTO app_lost_person_positions (id, event_id, latitude, longitude, captured_at, source)
     VALUES ($1, $2, 48, 2, CURRENT_TIMESTAMP, 'device')`,
    [randomUUID(), eventId]
  );
  await db.query(
    `INSERT INTO app_lost_person_recipients (event_id, recipient_user_id, recipient_kind) VALUES ($1, $2, 'aidant')`,
    [eventId, aidant.user.id]
  );
  assert.equal((await request('/api/account/closure-request', {
    user: aidant, body: { password: 'a-test-password-123' }
  })).status, 200);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM app_lost_person_allowed_recipients WHERE recipient_user_id = $1', [aidant.user.id])).rows[0].count, 0);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM app_lost_person_recipients WHERE recipient_user_id = $1', [aidant.user.id])).rows[0].count, 0);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1', [eventId])).rows[0].count, 1);
  assert.equal((await request('/api/account/closure-request', {
    user: senior, body: { password: 'a-test-password-123' }
  })).status, 200);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1', [eventId])).rows[0].count, 0);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM app_lost_person_consent WHERE senior_user_id = $1', [senior.user.id])).rows[0].count, 0);
});

test('Lia playback controls work in the browser with explicitly enabled microphone commands',
  { skip: !browserPath, timeout: 60000 }, async () => {
    const senior = await register('lia-playback-browser@example.test', 'senior');
    await db.query("UPDATE app_users SET premium_status = 'active', premium_until = NULL WHERE id = $1", [senior.user.id]);
    await db.query(`INSERT INTO app_notifications (id, user_id, notification_type, title, message, created_at)
      VALUES ($1, $3, 'test', 'Premier rappel', 'Bonjour à tous.', CURRENT_TIMESTAMP),
             ($2, $3, 'test', 'Deuxième rappel', 'Rendez-vous demain.', CURRENT_TIMESTAMP - INTERVAL '1 minute')`,
    [randomUUID(), randomUUID(), senior.user.id]);
    const browser = await launchBrowser();
    try {
      const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
      await page.evaluate(`localStorage.setItem('generation-liaison-louis-auto-open-${senior.user.id}', 'false');
        localStorage.setItem('generation-liaison-louis-micro-${senior.user.id}', 'true');`);
      await page.fill('#auth-email', senior.user.email);
      await page.fill('#auth-password', 'a-test-password-123');
      await page.click('#login-submit');
      await page.wait("document.querySelector('#screen-senior.active') && connectedUser?.isPremium", 30000);
      await page.evaluate(`(() => {
        window.testUtterances = [];
        window.testRecognitions = [];
        window.SpeechSynthesisUtterance = function(text) { this.text = text; };
        Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
          speak(utterance) { window.testUtterances.push(utterance); },
          cancel() {}, getVoices() { return []; }
        }});
        window.SpeechRecognition = class {
          constructor() { window.testRecognitions.push(this); }
          start() {}
          abort() { this.onend?.(); }
          respond(text) { this.onresult({ results: [[{ transcript: text }]], resultIndex: 0 }); this.onend?.(); }
        };
        document.getElementById('louis-listen-while-speaking').click();
        document.getElementById('louis-automatic-panel').hidden = false;
        const details = document.getElementById('senior-auto-louis-details');
        details.hidden = false;
        details.open = true;
        [...details.querySelectorAll('button')].find(button => button.textContent === 'Lire mes messages et notifications').click();
      })()`);
      await page.wait("window.testUtterances.length === 1 && window.testRecognitions.length === 1");
      assert.match(await page.evaluate('window.testUtterances[0].text'), /Premier rappel/);
      await page.evaluate(`testRecognitions[0].onresult({ results: [[{ transcript: 'stop' }]], resultIndex: 0 })`);
      assert.match(await page.text('#senior-louis-welcome-status'), /Lecture en pause/);
      await page.evaluate("testRecognitions[1].respond('reprendre')");
      assert.match(await page.evaluate('testUtterances[1].text'), /Premier rappel/);
      await page.evaluate(`testRecognitions[2].onresult({ results: [[{ transcript: 'passe au message suivant' }]], resultIndex: 0 })`);
      assert.match(await page.evaluate('testUtterances[2].text'), /Deuxième rappel/);
      assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM app_notifications WHERE user_id = $1 AND read_at IS NOT NULL', [senior.user.id])).rows[0].count, 0);
    } finally {
      await browser.close();
    }
  });

test('full senior home exposes meal responses and video calls even with a saved simplified preference',
  { skip: !browserPath, timeout: 60000 }, async t => {
    const senior = await register('browser-senior-meal-video@example.test', 'senior');
    const contact = await register('browser-senior-video-contact@example.test', 'aidant');
    assert.equal((await request('/api/contacts', { user: senior, body: { contactUserId: contact.user.id } })).status, 201);
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.viewport(375, 800);
    await page.evaluate(`localStorage.setItem('generation-liaison-senior-simple-${senior.user.id}', 'true')`);
    await page.fill('#auth-email', senior.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.querySelector('#screen-senior.active') && getComputedStyle(document.getElementById('main-app-senior')).display !== 'none'", 30000);
    assert.equal(await page.evaluate("document.body.classList.contains('senior-simple') || document.body.classList.contains('simple-mode')"), false);
    assert.equal(await page.evaluate(`localStorage.getItem('generation-liaison-senior-simple-${senior.user.id}')`), 'true');
    if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
      await page.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
    }
    assert.equal(await page.evaluate("document.querySelector('.meal-delivery-card').checkVisibility()"), true);
    assert.equal(await page.evaluate("document.querySelector('#main-app-senior [onclick=\"ouvrirVisioSenior()\"]').checkVisibility()"), true);
    await page.click('#main-app-senior [onclick="ouvrirVisioSenior()"]');
    await page.wait("document.querySelector('#screen-contacts.active') && document.querySelector('#contacts-list').closest('details').open");
    await page.wait("document.querySelector('#contacts-list').textContent.includes('browser-senior-video-contact@example.test')");
    assert.equal(await page.evaluate("[...document.querySelectorAll('#contacts-list button')].some(button => button.textContent.includes('Appeler en visio'))"), true);
    assert.equal(await page.evaluate("document.activeElement === document.querySelector('#contacts-list').closest('details').querySelector('summary')"), true);
    assert.equal(page.requests.some(item => item.url.includes('/api/video/token')), false);
    await page.click('#screen-contacts .section-navigation button');
    for (const [index, expected] of [[1, 'Repas livré avec succès'], [2, 'Alerte : Repas non reçu']]) {
      await page.click(`.meal-delivery-card .action-tiles button:nth-of-type(${index})`);
      await page.wait("document.getElementById('toast').textContent === 'Action enregistrée' && document.getElementById('toast').style.display === 'block'");
      const logs = await request('/api/logs/all', { user: senior });
      assert.equal(logs.status, 200);
      assert.ok(logs.data.some(item => item.log_type === 'meal_delivery' && item.content === expected));
      await page.evaluate("document.getElementById('toast').style.display = 'none'");
    }
    await page.click('#senior-key-contacts-shortcut');
    await page.wait("document.querySelector('#screen-contacts.active') && document.getElementById('senior-key-contacts-details').open");
    assert.equal(await page.evaluate("document.getElementById('senior-key-contacts-section').hidden"), false);
    await page.fill('#senior-key-contact-name', 'Pharmacie Exemple');
    await page.fill('#senior-key-contact-description', 'Pharmacie');
    await page.fill('#senior-key-contact-phone', '0123456789');
    await page.click('#senior-key-contacts-form button[type="submit"]');
    await page.wait("document.getElementById('senior-key-contacts-list').textContent.includes('Pharmacie Exemple')");
    const sharedContacts = await request('/api/key-contacts', { user: senior });
    assert.equal(sharedContacts.status, 200);
    assert.ok(sharedContacts.data.contacts.some(item => item.name === 'Pharmacie Exemple'));
    await page.click('#screen-contacts .section-navigation button');
    await page.click('#senior-communication-actions button:last-child');
    await page.wait("document.querySelector('#screen-contacts.active') && document.getElementById('senior-key-contacts-list').textContent.includes('Pharmacie Exemple')");
    assert.equal(await page.evaluate("document.getElementById('contacts-list').textContent.includes('Pharmacie Exemple')"), false);
    await page.click('#screen-contacts .section-navigation button');
    assert.equal(await page.evaluate("document.querySelector('#settings-senior-display [onclick^=\"changerVueSenior\"]')"), null);
    await page.click('#nav-agenda');
    await page.click('#agenda-calendar-details > summary');
    await page.wait("document.querySelector('#calendar-title').textContent.length > 0");
    assert.equal(await page.evaluate("document.querySelector('#calendar-selected-day').dataset.today"), 'true');
    await page.click('#calendar-month');
    await page.wait("document.querySelector('#calendar-grid button[aria-current=\"date\"]')");
    assert.equal(await page.evaluate("document.querySelectorAll('#calendar-grid button[aria-current=\"date\"]').length"), 1);
    assert.notEqual(await page.evaluate("getComputedStyle(document.querySelector('#calendar-grid .today')).backgroundColor"),
      await page.evaluate("getComputedStyle(document.querySelector('#calendar-grid .calendar-day:not(.today):not(.outside)')).backgroundColor"));
    await page.click('#calendar-grid .calendar-day:not(.today):not(.outside)');
    assert.equal(await page.evaluate("document.querySelector('#calendar-grid button[aria-current=\"date\"]').getAttribute('aria-pressed')"), 'false');
    assert.equal(await page.evaluate("document.querySelector('#calendar-selected-day').dataset.today"), 'false');
    await page.evaluate("switchScreen('settings')");
    await page.click('#settings-logout');
    await page.wait("document.getElementById('auth-box').style.display === 'block'", 15000);
    await page.fill('#auth-email', contact.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.querySelector('#screen-aidant.active')", 30000);
    if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
      await page.click('#device-permission-intro [onclick=\"terminerAutorisationsAppareil()\"]');
    }
    await page.click('#nav-contacts');
    await page.wait("document.querySelector('#screen-contacts.active')");
    assert.equal(await page.evaluate("document.getElementById('senior-key-contacts-section').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('senior-key-contacts-list').textContent"), '');
  });

test('urgent calls remain disabled until the provider is enabled in the real application', async () => {
  const senior = await register('urgent-disabled-senior@example.test', 'senior');
  const aidant = await register('urgent-disabled-aidant@example.test', 'aidant');
  const previous = process.env.URGENT_CALLS_ENABLED;
  process.env.URGENT_CALLS_ENABLED = 'false';
  try {
    const config = await request('/api/urgent-calls/config', { user: senior });
    assert.equal(config.status, 200);
    assert.equal(config.data.enabled, false);
    assert.deepEqual(config.data.aidants, []);
    assert.equal((await request('/api/urgent-calls/config', { user: aidant })).data.consent, false);
    assert.equal((await request('/api/urgent-calls', {
      user: senior, body: { aidantIds: [aidant.user.id], confirmed: true }
    })).status, 503);
  } finally {
    if (previous === undefined) delete process.env.URGENT_CALLS_ENABLED;
    else process.env.URGENT_CALLS_ENABLED = previous;
  }
});

test('senior urgent-call controls report disabled service in a real browser',
  { skip: !browserPath, timeout: 60000 }, async t => {
    const account = await register('urgent-browser-senior@example.test', 'senior');
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.fill('#auth-email', account.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.querySelector('#screen-senior.active') && document.getElementById('main-app-senior').getClientRects().length > 0 && !document.getElementById('senior-urgent-aidant').hidden && document.getElementById('urgent-aidant-status').textContent.includes('ne sont pas activés')", 30000);
    await page.reduceMotion();
    if (await page.evaluate("document.querySelector('#device-permission-intro [onclick=\"terminerAutorisationsAppareil()\"]')?.getClientRects().length > 0")) {
      await page.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
    }
    assert.equal(await page.evaluate("document.getElementById('urgent-aidant-start').disabled"), true);
    assert.equal(await page.evaluate("document.getElementById('urgent-aidant-end').hidden"), true);
    assert.equal(await page.evaluate(`(() => {
      const weather = document.getElementById('senior-weather-card');
      return weather.nextElementSibling.querySelector('a[onclick="ouvrirAgendaPublic(event)"]')?.textContent.trim() === 'Agenda des sorties';
    })()`), true);
    assert.equal(await page.evaluate(`(() => {
      const home = document.getElementById('main-app-senior');
      return home.lastElementChild.id === 'senior-passport-section' &&
        home.lastElementChild.previousElementSibling.classList.contains('emergency-call-card') &&
        home.lastElementChild.previousElementSibling.previousElementSibling.id === 'senior-pro-button';
    })()`), true);
    const alertRequests = () => page.requests.filter(request =>
      request.method === 'POST' && /\/api\/(?:emergency-alert|lost-person\/|urgent-calls)/.test(request.url)).length;
    const beforeAlerts = alertRequests();
    assert.equal(await page.evaluate("document.getElementById('emergency-call-details').open"), false);
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo-link').closest('#emergency-call-details') !== null"), true);
    await page.click('#senior-sos-shortcut');
    assert.equal(await page.evaluate("document.getElementById('emergency-call-details').open"), true);
    assert.equal(await page.evaluate("document.activeElement.id"), 'emergency-call-heading');
    assert.equal(alertRequests(), beforeAlerts);
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      assert.equal(await page.evaluate("document.querySelector('.emergency-primary').children.length"), 4);
      const controls = await page.evaluate("[...document.querySelector('.emergency-primary').children].map(element => ({ id: element.id, tag: element.tagName, visible: element.getClientRects().length > 0, display: getComputedStyle(element).display }))");
      assert.equal(controls.every(element => element.visible), true, JSON.stringify(controls));
      const heights = await page.evaluate(`[
        ...document.querySelectorAll('.emergency-primary > button'),
        document.querySelector('#senior-lost-guidance summary'),
        document.getElementById('urgent-aidant-start')
      ].map(element => element.getBoundingClientRect().height)`);
      assert.ok(heights.every(height => height >= 80 && Math.abs(height - heights[0]) < 1), JSON.stringify(heights));
      assert.equal(await page.evaluate("document.getElementById('urgent-aidant-status').getBoundingClientRect().left < document.getElementById('urgent-aidant-start').getBoundingClientRect().left || innerWidth <= 480"), true);
      assert.equal(await page.evaluate("document.querySelector('.emergency-call-card').scrollWidth <= document.querySelector('.emergency-call-card').clientWidth"), true);
    }
    await page.click('#emergency-call-heading');
    assert.equal(await page.evaluate("document.getElementById('emergency-call-details').open"), false);
    await page.click('#senior-sos-shortcut');
    assert.equal(await page.evaluate("document.getElementById('emergency-call-details').open"), true);
    assert.equal(await page.evaluate("document.activeElement.id"), 'emergency-call-heading');
    assert.equal(alertRequests(), beforeAlerts);
    await page.click('#senior-lost-guidance summary');
    assert.equal(await page.evaluate("document.getElementById('senior-lost-guidance').open"), true);
    assert.match(await page.text('#senior-lost-guidance'), /Aucun proche n’est prévenu automatiquement et aucune position n’est envoyée/);
    await page.click('#senior-lost-guidance summary');
    for (const number of ['112', '15']) {
      await page.click(`[data-emergency-number="${number}"]`);
      assert.equal(await page.evaluate("document.getElementById('emergency-call-confirmation').hidden"), false);
      await page.click('#emergency-call-cancel');
      assert.equal(await page.evaluate("document.getElementById('emergency-call-confirmation').hidden"), true);
    }
    assert.equal(alertRequests(), beforeAlerts);
    await page.evaluate(`window.urgentRefreshRequests = 0;
      window.originalUrgentFetch = window.fetch;
      window.fetch = (...args) => {
        if (String(args[0]).includes('/api/urgent-calls/config')) window.urgentRefreshRequests++;
        return window.originalUrgentFetch(...args);
      };`);
    await page.evaluate("document.getElementById('urgent-aidant-refresh').click()");
    await page.wait("window.urgentRefreshRequests === 1 && !document.getElementById('urgent-aidant-refresh').disabled");
    assert.match(await page.text('#urgent-aidant-status'), /ne sont pas activés/);
  });

test('a senior accepts a named sharing request directly from the notification',
  { skip: !browserPath, timeout: 60000 }, async t => {
    const senior = await register('sharing-notice-senior@example.test', 'senior');
    const aidant = await register('sharing-notice-aidant@example.test', 'aidant');
    assert.equal((await request('/api/senior-links/requests', {
      user: aidant, body: { email: senior.user.email }
    })).status, 202);
    const id = (await request('/api/senior-links', { user: senior })).data.requests[0].id;
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.fill('#auth-email', senior.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.querySelector('#notifications-senior .notification-card button')", 30000);
    assert.match(await page.text('#notifications-senior'), /Vérifiez son identité/);
    await page.evaluate("Array.from(document.querySelectorAll('#notifications-senior button')).find(b => b.textContent === 'Accepter').click()");
    await page.wait("!document.querySelector('#notifications-senior .notification-card button')", 30000);
    assert.deepEqual((await request('/api/senior-links', { user: senior })).data.requests, []);
    assert.ok(!(await request('/api/notifications', { user: senior })).data.notifications.some(item => item.entityId === id));
  });

test('association notices open the actionable settings and disappear after a decision',
  { skip: !browserPath, timeout: 90000 }, async t => {
    const senior = await register('sharing-settings-senior@example.test', 'senior');
    const aidant = await register('sharing-settings-aidant@example.test', 'aidant');
    assert.equal((await request('/api/senior-links/requests', {
      user: aidant, body: { email: senior.user.email }
    })).status, 202);
    const requestId = (await request('/api/senior-links', { user: senior })).data.requests[0].id;
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.viewport(375, 700);
    await page.fill('#auth-email', senior.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("Array.from(document.querySelectorAll('#notifications-senior button')).some(b => b.textContent === 'Gérer mes associations')", 30000);
    await page.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
    await page.evaluate(`window.generationLiaisonScrollBehavior = () => 'instant';
      Array.from(document.querySelectorAll('#notifications-senior button')).find(b => b.textContent === 'Gérer mes associations').click()`);
    await page.wait("document.querySelector('#screen-settings.active') && document.querySelector('#senior-link-management button')", 30000);
    assert.equal(await page.evaluate("document.getElementById('senior-links-details').open"), true);
    assert.equal(await page.evaluate("document.activeElement.id"), 'senior-link-management');
    assert.equal(await page.evaluate("(() => { const r = document.getElementById('senior-link-management').getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; })()"), true);
    await page.evaluate("Array.from(document.querySelectorAll('#senior-link-management button')).find(b => b.textContent === 'Accepter').click()");
    await page.wait("!document.querySelector('#senior-link-management button') || !document.querySelector('#senior-link-management').textContent.includes('Accepter')", 30000);
    assert.deepEqual((await request('/api/senior-links', { user: senior })).data.requests, []);
    assert.ok(!(await request('/api/notifications', { user: senior })).data.notifications.some(item => item.entityId === requestId));
    await page.evaluate("switchScreen('senior')");
    await page.wait("!document.querySelector('#notifications-senior .notification-card')", 30000);
    await page.evaluate("chargerNotifications()");
    await page.wait("!document.querySelector('#notifications-senior .notification-card')", 30000);

    const secondBrowser = await launchBrowser();
    t.after(() => secondBrowser.close());
    const aidantPage = await secondBrowser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await aidantPage.viewport(375, 700);
    await aidantPage.fill('#auth-email', aidant.user.email);
    await aidantPage.fill('#auth-password', 'a-test-password-123');
    await aidantPage.click('#login-submit');
    await aidantPage.wait("Array.from(document.querySelectorAll('#notifications-aidant button')).some(b => b.textContent === 'Gérer mes associations')", 30000);
    await aidantPage.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
    await aidantPage.evaluate(`window.generationLiaisonScrollBehavior = () => 'instant';
      Array.from(document.querySelectorAll('#notifications-aidant button')).find(b => b.textContent === 'Gérer mes associations').click()`);
    assert.equal(await aidantPage.evaluate("document.querySelector('#screen-settings.active') !== null && document.getElementById('aidant-links-details').open"), true);
    assert.equal(await aidantPage.evaluate("document.activeElement.id"), 'aidant-link-form');
    assert.equal(await aidantPage.evaluate("(() => { const r = document.getElementById('aidant-link-form').getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; })()"), true);
    assert.equal(await aidantPage.evaluate("!document.getElementById('aidant-link-email').disabled"), true);
    await aidantPage.wait("!document.querySelector('#notifications-aidant .notification-card')", 30000);
    const notice = (await request('/api/notifications', { user: aidant })).data.notifications
      .find(item => item.type === 'senior_link_decision' && item.entityId === requestId);
    assert.equal(notice.associationReviewed, true);
    assert.equal(notice.read, true);
    await aidantPage.evaluate("switchScreen('aidant'); chargerNotifications()");
    await aidantPage.wait("!document.querySelector('#notifications-aidant .notification-card')", 30000);
  });

test('association review affects only the owner and the selected decision notification', async () => {
  const owner = await register('review-notice-owner@example.test', 'aidant');
  const other = await register('review-notice-other@example.test', 'aidant');
  const decision = randomUUID();
  const requestId = randomUUID();
  await db.query(`INSERT INTO app_notifications
    (id, user_id, notification_type, title, message)
    VALUES ($1, $3, 'senior_link_decision', 'Réponse', 'Réponse'),
           ($2, $3, 'senior_link_request', 'Demande', 'Demande')`,
  [decision, requestId, owner.user.id]);
  const mark = (user, id) => request(`/api/notifications/${id}/association-reviewed`, { user, body: {} });
  assert.equal((await mark(other, decision)).status, 404);
  assert.equal((await mark(owner, requestId)).status, 404);
  assert.equal((await mark(owner, decision)).status, 200);
  assert.equal((await mark(owner, decision)).status, 200);
  const { rows } = await db.query('SELECT id, read_at, association_reviewed_at FROM app_notifications WHERE id = ANY($1)', [[decision, requestId]]);
  assert.ok(rows.find(row => row.id === decision).read_at);
  assert.ok(rows.find(row => row.id === decision).association_reviewed_at);
  assert.equal(rows.find(row => row.id === requestId).read_at, null);
  assert.equal(rows.find(row => row.id === requestId).association_reviewed_at, null);
});

test('senior discovers an activity, prepares sharing and controls reminders in a real browser',
  { skip: !browserPath, timeout: 60000 }, async t => {
    const account = await register('discovery-browser-senior@example.test', 'senior');
    const close = await register('discovery-browser-aidant@example.test', 'aidant');
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.viewport(375, 750);
    await page.fill('#auth-email', account.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.querySelector('#screen-senior.active') && document.querySelector('#senior-discovery-choices button')", 30000);
    await page.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
    await page.click('#senior-recipe-search summary');
    await page.fill('#senior-recipe-query', 'epinards');
    await page.wait("document.querySelectorAll('#senior-recipe-results button').length === 1");
    assert.match(await page.text('#senior-recipe-count'), /1 recette trouvée/);
    await page.click('#senior-recipe-results button');
    assert.equal(await page.text('#senior-discovery-result h3'), 'Omelette aux épinards');
    assert.equal(await page.evaluate("document.getElementById('senior-recipe-search').open"), false);
    assert.equal(await page.evaluate("document.activeElement === document.querySelector('#senior-discovery-result h3')"), true);
    await page.click("#senior-discovery-choices button[onclick=\"choisirDecouverte('recette')\"]");
    assert.equal(await page.text('#senior-discovery-result'), '');
    await page.click("#senior-discovery-choices button[onclick=\"choisirDecouverte('recette')\"]");
    assert.match(await page.text('#senior-discovery-result'), /allergies/);
    const firstRecipe = await page.text('#senior-discovery-result h3');
    await page.clickText('#senior-discovery-result', 'Non, passer à la suite');
    assert.notEqual(await page.text('#senior-discovery-result h3'), firstRecipe);
    assert.match(await page.text('#senior-discovery-result'), /Quel plat aimez-vous partager/);
    await page.click("#senior-discovery-choices button[onclick=\"choisirDecouverte('photo')\"]");
    const firstPhoto = await page.evaluate("document.querySelector('#senior-discovery-result img').src");
    await page.wait("!document.querySelector('#senior-discovery-result [data-discovery-like]').disabled");
    await page.click('#senior-discovery-result [data-discovery-like]');
    await page.wait("document.querySelector('#senior-discovery-result [data-discovery-like]').getAttribute('aria-pressed') === 'true'");
    const savedPhotos = (await request('/api/account/discovery-favorites', { user: account })).data.favorites;
    assert.equal(savedPhotos.length, 1);
    assert.equal(savedPhotos[0].kind, 'photo');
    await page.clickText('#senior-discovery-result', 'Non, passer à la suite');
    assert.notEqual(await page.evaluate("document.querySelector('#senior-discovery-result img').src"), firstPhoto);
    assert.deepEqual((await request('/api/account/discovery-favorites', { user: account })).data.favorites, savedPhotos);
    await page.click("#senior-discovery-choices button[onclick=\"choisirDecouverte('photo')\"]");
    assert.equal(await page.text('#senior-discovery-result'), '');
    await page.click("#senior-discovery-choices button[onclick=\"choisirDecouverte('photo')\"]");
    assert.equal(await page.evaluate("document.querySelector('#senior-discovery-result img').src"), firstPhoto);
    assert.equal(await page.evaluate("document.querySelector('#senior-discovery-result [data-discovery-like]').getAttribute('aria-pressed')"), 'true');
    const reopened = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await reopened.wait("document.querySelector('#screen-senior.active') && document.querySelector('#senior-discovery-choices button')", 30000);
    await reopened.wait("favorisDecouvertesEtat === 'ready'");
    await reopened.click("#senior-discovery-choices button[onclick=\"choisirDecouverte('photo')\"]");
    await reopened.wait("!document.querySelector('#senior-discovery-result [data-discovery-like]').disabled");
    assert.equal(await reopened.evaluate("document.querySelector('#senior-discovery-result img').src"), firstPhoto);
    assert.equal(await reopened.evaluate("document.querySelector('#senior-discovery-result [data-discovery-like]').getAttribute('aria-pressed')"), 'true');
    await reopened.click('#senior-discovery-result [data-discovery-like]');
    await reopened.wait("document.querySelector('#senior-discovery-result [data-discovery-like]').getAttribute('aria-pressed') === 'false'");
    assert.deepEqual((await request('/api/account/discovery-favorites', { user: account })).data.favorites, []);
    await reopened.close();
    await page.click("#senior-discovery-choices button[onclick=\"choisirDecouverte('musique')\"]");
    const firstMusic = await page.evaluate("document.querySelector('#senior-discovery-result a').href");
    await page.clickText('#senior-discovery-result', 'Non, passer à la suite');
    assert.notEqual(await page.evaluate("document.querySelector('#senior-discovery-result a').href"), firstMusic);
    assert.equal(await page.evaluate("document.querySelector('#senior-discovery-result audio')"), null);
    await page.click("#senior-discovery-choices button[onclick=\"choisirDecouverte('recette')\"]");
    await page.clickText('#senior-discovery-result', 'Partager avec un proche');
    assert.equal(await page.evaluate("document.getElementById('message-discovery-senior').hidden"), false);
    await page.wait("document.getElementById('message-status-senior').textContent.includes('Aucun contact')");
    await page.evaluate("document.getElementById('message-discovery-senior').scrollIntoView({block:'center',behavior:'instant'})");
    await page.click('#message-discovery-senior');
    assert.match(await page.text('#message-status-senior'), /Choisissez un correspondant/);
    assert.equal(await page.evaluate("document.getElementById('message-text-senior').value"), '');
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $1)`, [close.user.id, account.user.seniorId]);
    assert.equal(await page.evaluate("chargerCorrespondants('senior')"), true);
    await page.select('#message-contact-senior', close.user.id);
    await page.fill('#message-text-senior', 'Bonjour');
    await page.click('#message-discovery-senior');
    assert.match(await page.evaluate("document.getElementById('message-text-senior').value"), /^Bonjour\n\nUne recette à découvrir/);
    assert.equal((await request(`/api/messages/${account.user.id}`, { user: close })).data.messages.length, 0);
    assert.equal((await request('/api/account/discovery-reminder', { user: account })).data.frequency, 'off');
    await page.evaluate("switchScreen('senior')");
    await page.click('[onclick="ouvrirReglagesDecouvertes()"]');
    await page.wait("!document.getElementById('discovery-reminder-save').disabled");
    await page.select('#discovery-reminder-frequency', 'weekly');
    await page.evaluate("document.getElementById('discovery-reminder-save').scrollIntoView({block:'center',behavior:'instant'})");
    await page.wait("(() => { const e=document.getElementById('discovery-reminder-save'),r=e.getBoundingClientRect(); return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2) === e; })()");
    await page.click('#discovery-reminder-save');
    await page.wait("document.getElementById('discovery-reminder-status').textContent.includes('enregistré')");
    assert.equal((await request('/api/account/discovery-reminder', { user: account })).data.frequency, 'weekly');
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('#discovery-reminder-status'), 'Your reminder is saved.');
    assert.equal(await page.evaluate("document.getElementById('discovery-reminder-frequency').value"), 'weekly');
    await page.evaluate("window.generationLiaisonSetLanguage('fr')");
    assert.equal(await page.text('#discovery-reminder-status'), 'Votre rappel est enregistré.');
    await page.select('#discovery-reminder-frequency', 'off');
    await page.click('#discovery-reminder-save');
    await page.wait("document.getElementById('discovery-reminder-status').textContent.includes('enregistré')");
    assert.equal((await request('/api/account/discovery-reminder', { user: account })).data.frequency, 'off');
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  });

test('messages between mutual contacts do not grant profile access',
  { skip: !browserPath, timeout: 90000 }, async t => {
    const senior = await register('messaging-senior@example.test', 'senior');
    const relative = await register('messaging-relative@example.test', 'aidant');
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.viewport(375, 750);
    await page.fill('#auth-email', senior.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.querySelector('#screen-senior.active') && !document.getElementById('device-permission-intro').hidden", 30000);
    await page.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
    assert.equal((await request('/api/contacts', { user: senior, body: { contactUserId: relative.user.id } })).status, 201);
    assert.equal((await request('/api/contacts', { user: relative, body: { contactUserId: senior.user.id } })).status, 201);
    assert.deepEqual((await request('/api/shopping-list/shared', { user: relative })).data.lists, []);
    await page.evaluate('ouvrirNotifications()');
    assert.equal(await page.evaluate("chargerCorrespondants('senior')"), true);
    await page.select('#message-contact-senior', relative.user.id);
    await page.fill('#message-text-senior', 'Bonjour');
    assert.equal((await request(`/api/messages/${senior.user.id}`, { user: relative })).data.messages.length, 0);
    await page.click('#message-form-senior button[type="submit"]');
    await page.wait("document.getElementById('message-text-senior').value === ''");
    await page.wait("Array.from(document.querySelectorAll('#message-list-senior [data-message-id]')).some(message => message.querySelector('p')?.textContent === 'Bonjour')");
    assert.equal((await request(`/api/messages/${senior.user.id}`, { user: relative })).data.messages[0].body,
      'Bonjour');

    await page.evaluate("switchScreen('contacts')");
    assert.equal(await page.evaluate("document.getElementById('screen-contacts').classList.contains('active')"), true);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);

    const relativeBrowser = await launchBrowser();
    t.after(() => relativeBrowser.close());
    const relativePage = await relativeBrowser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await relativePage.viewport(375, 750);
    await relativePage.fill('#auth-email', relative.user.email);
    await relativePage.fill('#auth-password', 'a-test-password-123');
    await relativePage.click('#login-submit');
    await relativePage.wait("document.querySelector('#screen-aidant.active') && !document.getElementById('device-permission-intro').hidden", 30000);
    await relativePage.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
    await relativePage.evaluate("window.generationLiaisonSetLanguage('en')");
    await relativePage.evaluate('ouvrirNotifications()');
    await relativePage.wait(`Array.from(document.getElementById('message-contact-aidant').options).some(option => option.value === ${JSON.stringify(senior.user.id)})`);
    await relativePage.select('#message-contact-aidant', senior.user.id);
    await relativePage.fill('#message-text-aidant', 'Hello');
    assert.equal((await request(`/api/messages/${relative.user.id}`, { user: senior })).data.messages.length, 1);
    assert.equal(await relativePage.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  });

test('caregivers can search and select a recipe on narrow and wide screens',
  { skip: !browserPath, timeout: 60000 }, async t => {
    const account = await register('recipe-layout-aidant@example.test', 'aidant');
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.fill('#auth-email', account.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.querySelector('#screen-aidant.active') && document.querySelector('#aidant-discovery-choices button')", 30000);
    if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
      await page.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
    }
    await page.click('#aidant-recipe-search summary');
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      await page.fill('#aidant-recipe-query', '');
      await page.wait("document.querySelectorAll('#aidant-recipe-results button').length === 50");
      assert.match(await page.text('#aidant-recipe-count'), /50 recettes trouvées/);
      assert.equal(await page.evaluate("document.getElementById('aidant-discovery-choice-card').scrollWidth <= document.getElementById('aidant-discovery-choice-card').clientWidth"), true);
      assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-discovery-choices')).display"), 'grid');
      assert.equal(await page.evaluate(`(() => {
        const summary = document.querySelector('#aidant-recipe-search > summary');
        const bounds = summary.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(summary);
        const text = range.getBoundingClientRect();
        return Math.abs((text.left + text.right - bounds.left - bounds.right) / 2) <= 12;
      })()`), true);
      await page.fill('#aidant-recipe-query', 'epinards');
      await page.wait("document.querySelectorAll('#aidant-recipe-results button').length === 1");
    }
    await page.click('#aidant-recipe-results button');
    assert.equal(await page.text('#aidant-discovery-result h3'), 'Omelette aux épinards');
    assert.equal(await page.evaluate("document.getElementById('aidant-recipe-search').open"), false);
  });

test('caregivers can explicitly view a discovery photo with or without photo interests',
  { skip: !browserPath, timeout: 90000 }, async t => {
    const senior = await register('discovery-photo-senior@example.test', 'senior');
    for (const [linked, interests] of [[false, ['musique']], [true, ['musique']], [true, ['nature']]]) {
      const browser = await launchBrowser();
      t.after(() => browser.close());
      const account = await register(`discovery-photo-${linked}-${interests[0]}@example.test`, 'aidant');
      if (linked) {
        await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
          VALUES ($1, $2, $1)`, [account.user.id, senior.user.seniorId]);
      }
      assert.equal((await request('/api/account/daily-interests', {
        user: account, method: 'PUT', body: { interests, text: '' }
      })).status, 200);
      const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
      await page.viewport(375, 750);
      await page.fill('#auth-email', account.user.email);
      await page.fill('#auth-password', 'a-test-password-123');
      await page.click('#login-submit');
      await page.wait("document.querySelector('#screen-aidant.active') && document.querySelector('#aidant-discovery-choices button')", 30000);
      await page.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
      const sourceRole = linked ? 'aidant' : 'aidant-no-senior';
      const sourcePhoto = await page.evaluate(`document.querySelector('#daily-discoveries-${sourceRole} img.daily-photo')?.getAttribute('src') || null`);
      assert.equal(Boolean(sourcePhoto), interests.includes('nature'));
      await page.click("#aidant-discovery-choices button[onclick=\"choisirDecouverte('photo')\"]");
      await page.wait("document.querySelector('#aidant-discovery-result img.daily-photo')?.naturalWidth > 0", 10000);
      assert.equal(await page.evaluate("document.querySelector('#aidant-discovery-result img.daily-photo').alt.length > 0"), true);
      assert.equal(await page.evaluate("Boolean(document.querySelector('#aidant-discovery-result a[href=\"/riddle-images/credits.html\"]'))"), true);
      assert.equal(await page.evaluate("document.getElementById('aidant-today-card').classList.contains('has-daily-photo')"), interests.includes('nature'));
      assert.equal(await page.evaluate("Boolean(document.querySelector('#aidant-discovery-result button'))"), true);
      if (sourcePhoto) {
        assert.equal(await page.evaluate("document.querySelector('#aidant-discovery-result img.daily-photo').getAttribute('src')"), sourcePhoto);
      }
      const firstPhoto = await page.evaluate("document.querySelector('#aidant-discovery-result img.daily-photo').getAttribute('src')");
      await page.clickText('#aidant-discovery-result', 'Non, passer à la suite');
      await page.wait(`document.querySelector('#aidant-discovery-result img.daily-photo')?.getAttribute('src') !== ${JSON.stringify(firstPhoto)}`);
      const nextPhoto = await page.evaluate("document.querySelector('#aidant-discovery-result img.daily-photo').getAttribute('src')");
      assert.notEqual(nextPhoto, firstPhoto);
      assert.deepEqual((await request('/api/account/daily-interests', { user: account })).data.interests, interests);
      if (linked && interests.includes('musique')) {
        const photoUrl = await page.evaluate("document.querySelector('#aidant-discovery-result img.daily-photo').src");
        await page.clickText('#aidant-discovery-result', 'Partager avec un proche');
        await page.wait(`Array.from(document.getElementById('message-contact-aidant').options).some(option => option.value === ${JSON.stringify(senior.user.id)})`);
        await page.select('#message-contact-aidant', senior.user.id);
        await page.fill('#message-text-aidant', 'Bonjour');
        await page.click('#message-discovery-aidant');
        const draft = await page.evaluate("document.getElementById('message-text-aidant').value");
        assert.match(draft, /^Bonjour\n\nUne photo à découvrir :/);
        assert.ok(draft.includes(photoUrl));
        assert.equal((await request(`/api/messages/${account.user.id}`, { user: senior })).data.messages.length, 0);
      }
    }
  });

test('signing out revokes the session and clears private content before switching accounts',
  { skip: !browserPath, timeout: 90000 }, async t => {
    const approvedPro = await register('browser-logout-approved-pro@example.test', 'pro');
    await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [approvedPro.user.id]);
    const staff = await register('browser-logout-staff@example.test', 'aidant');
    await db.query("UPDATE app_users SET role = 'staff' WHERE id = $1", [staff.user.id]);
    staff.user.role = 'staff';
    const accounts = [
      await register('browser-logout-aidant@example.test', 'aidant'),
      await register('browser-logout-senior@example.test', 'senior'),
      await register('browser-logout-pending-pro@example.test', 'pro'),
      approvedPro,
      staff,
      await register('browser-logout-establishment@example.test', 'establishment')
    ];
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    for (const account of accounts) {
      await page.fill('#auth-email', account.user.email);
      await page.fill('#auth-password', 'a-test-password-123');
      await page.click('#login-submit');
      await page.wait(`localStorage.getItem('generation-liaison-mobile-session') && document.querySelector('#screen-${account.user.role}.active')`, 30000);
      if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
        await page.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
      }
      const agendaScope = account.user.role === 'senior' ? '#main-app-senior' : `#screen-${account.user.role}.active`;
      const agenda = await page.evaluate(`(() => {
        const link = [...document.querySelectorAll('${agendaScope} .public-agenda-link')]
          .find(candidate => candidate.href.includes('lmdjpa-create.github.io/generation-liaison'));
        const rect = link.getBoundingClientRect();
        return { href: link.href, visible: rect.width > 0 && rect.height > 0 };
      })()`);
      assert.equal(agenda.href, 'https://lmdjpa-create.github.io/generation-liaison/?application=https%3A%2F%2Fgeneration-liaison.fr');
      assert.equal(agenda.visible, true, `outings agenda visible for ${account.user.email}`);
      if (account.user.role === 'senior') {
        assert.equal(await page.evaluate("document.body.classList.contains('senior-simple')"), false);
      }
      const token = await page.evaluate("localStorage.getItem('generation-liaison-mobile-session')");
      assert.ok(token);
      await page.evaluate("document.getElementById('aidant-today-inbox').textContent = 'Private test message'");
      await page.evaluate("switchScreen('settings')");
      await page.click('#settings-logout');
      await page.wait("document.getElementById('auth-box').style.display === 'block'", 15000);
      assert.equal(await page.evaluate("localStorage.getItem('generation-liaison-mobile-session')"), null);
      assert.equal(await page.text('#aidant-today-inbox'), '');
      assert.equal(await page.evaluate("document.getElementById('main-app-senior').style.display"), 'none');
      assert.equal(await page.evaluate("document.body.classList.contains('staff-mode') || document.body.classList.contains('establishment-mode')"), false);
      assert.equal((await request('/api/account/daily-interests', { user: { token } })).status, 401);
    }
  });

test('an already revoked session returns to sign-in and clears private content',
  { skip: !browserPath, timeout: 60000 }, async t => {
    const account = await register('browser-expired-senior@example.test', 'senior');
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.fill('#auth-email', account.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("localStorage.getItem('generation-liaison-mobile-session') && document.querySelector('#screen-senior.active')", 30000);
    const token = await page.evaluate("localStorage.getItem('generation-liaison-mobile-session')");
    const response = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 204);
    await page.evaluate("document.getElementById('senior-today-inbox').textContent = 'Private test message'");
    await page.evaluate("deconnecterUtilisateur({ sessionAlreadyRevoked: true, successMessage: 'Session expirée' })");
    assert.equal(await page.evaluate("localStorage.getItem('generation-liaison-mobile-session')"), null);
    assert.equal(await page.evaluate("document.getElementById('auth-box').style.display"), 'block');
    assert.equal(await page.text('#senior-today-inbox'), '');
    assert.equal(page.requests.filter(request => request.url.endsWith('/api/auth/logout')).length, 0);
    assert.equal((await request('/api/account/daily-interests', { user: { token } })).status, 401);
  });

test('a guardian awaiting verification can access the outings agenda',
  { skip: !browserPath, timeout: 60000 }, async t => {
    const guardian = await register('browser-agenda-guardian@example.test', 'aidant', true);
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.fill('#auth-email', guardian.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.getElementById('legal-guardian-verification-panel').style.display === 'block'", 30000);
    const link = await page.evaluate(`(() => {
      const link = document.querySelector('#legal-guardian-verification-panel .public-agenda-link');
      const rect = link.getBoundingClientRect();
      return { href: link.href, visible: rect.width > 0 && rect.height > 0 };
    })()`);
    assert.equal(link.href, 'https://lmdjpa-create.github.io/generation-liaison/?application=https%3A%2F%2Fgeneration-liaison.fr');
    assert.equal(link.visible, true);
  });

test('caregiver shortcuts open authorized tasks and shared updates in a real browser',
  { skip: !browserPath, timeout: 60000 }, async t => {
    const senior = await register('discovery-shortcuts-senior@example.test', 'senior');
    const aidant = await register('discovery-shortcuts-aidant@example.test', 'aidant');
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.viewport(375, 750);
    await page.fill('#auth-email', aidant.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.querySelector('#screen-aidant.active') && !document.getElementById('aidant-tasks-shortcut').hidden", 30000);
    await page.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
    await page.click('#aidant-tasks-shortcut');
    assert.equal(await page.evaluate("document.getElementById('aidant-tasks-details').open"), true);
    await page.click('#aidant-news-shortcut');
    assert.equal(await page.evaluate("document.getElementById('aidant-checkins-details').open"), true);
  });

test('independent administration links require full admin rights and a safe configured URL', async () => {
  const adminUser = await register('independent-admin@example.test', 'senior');
  const member = await register('independent-member@example.test', 'senior');
  const readonly = await register('rights-independent-read@example.test', 'senior');
  const key = 'INDEPENDENT_EXCHANGE_ADMIN_URL';
  const previous = process.env[key];
  try {
    delete process.env[key];
    assert.equal((await request('/api/admin/independent-services')).status, 401);
    assert.equal((await request('/api/admin/independent-services', { user: member, admin: true })).status, 403);
    assert.equal((await request('/api/admin/independent-services', { user: readonly, admin: true })).status, 403);
    assert.equal((await request('/api/admin/independent-services', { user: adminUser })).status, 403);
    let response = await request('/api/admin/independent-services', { user: adminUser, admin: true });
    assert.equal(response.status, 200);
    assert.equal(response.data.services[0].url, null);
    process.env[key] = 'https://exchange.example.test/admin';
    response = await request('/api/admin/independent-services', { user: adminUser, admin: true });
    assert.equal(response.data.services[0].url, 'https://exchange.example.test/admin');
    for (const unsafe of ['http://example.test/', 'https://user:pass@example.test/', 'https://example.test/?token=secret']) {
      process.env[key] = unsafe;
      assert.equal((await request('/api/admin/independent-services', { user: adminUser, admin: true })).status, 503);
    }
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

test('public independent service links expose only configured safe public addresses', async () => {
  const keys = ['INDEPENDENT_EXCHANGE_PUBLIC_URL', 'INDEPENDENT_SOCIAL_PUBLIC_URL', 'INDEPENDENT_AGENDA_PUBLIC_URL', 'INDEPENDENT_EXCHANGE_ADMIN_URL'];
  const previous = keys.map(key => process.env[key]);
  try {
    keys.forEach(key => { delete process.env[key]; });
    process.env.INDEPENDENT_EXCHANGE_ADMIN_URL = 'https://admin.example.test/private';
    let response = await request('/api/independent-services');
    assert.equal(response.status, 200);
    assert.deepEqual(response.data.services, []);
    process.env.INDEPENDENT_EXCHANGE_PUBLIC_URL = 'https://exchange.example.test/';
    response = await request('/api/independent-services');
    assert.deepEqual(response.data.services, [{ id: 'exchange', name: 'Dons et troc', url: 'https://exchange.example.test/' }]);
    for (const unsafe of ['http://example.test/', 'https://user:pass@example.test/', 'https://example.test/?token=secret', 'https://example.test/#secret']) {
      process.env.INDEPENDENT_EXCHANGE_PUBLIC_URL = unsafe;
      assert.equal((await request('/api/independent-services')).status, 503);
    }
  } finally {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
});

test('account logout and push removal do not require a selected senior', async () => {
  const aidant = await register('logout-unlinked-aidant@example.test', 'aidant');
  const staleSenior = randomUUID();
  await db.query(
    "INSERT INTO app_push_subscriptions (id, user_id, platform, token) VALUES ($1, $2, 'android', 'logout-test-token')",
    [randomUUID(), aidant.user.id]
  );
  const body = { platform: 'android', token: 'logout-test-token' };
  assert.equal((await request('/api/notifications/push-subscriptions', {
    user: aidant, seniorId: staleSenior, method: 'DELETE', body
  })).status, 403);
  assert.equal((await request('/api/notifications/push-subscriptions', {
    user: aidant, method: 'DELETE', body
  })).status, 200);
  assert.equal((await request('/api/auth/logout', { user: aidant, seniorId: staleSenior, body: {} })).status, 403);
  const logout = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST', headers: { Authorization: `Bearer ${aidant.token}` }
  });
  assert.equal(logout.status, 204);
  assert.equal((await request('/api/auth/me', { user: aidant })).status, 401);
});

test('listing planning consents does not retain database connections', async () => {
  const senior = await register('consent-list-senior@example.test', 'senior');
  const otherSenior = await register('consent-list-other@example.test', 'senior');
  const organization = randomUUID();
  const recipient = randomUUID();
  await db.query('INSERT INTO planning_organizations (id, name, coordinator_user_id) VALUES ($1, $2, $3)',
    [organization, 'Equipe test', senior.user.id]);
  await db.query(`INSERT INTO planning_recipients (id, organization_id, senior_id, name, created_by)
    VALUES ($1, $2, $3, $4, $5)`, [recipient, organization, senior.user.seniorId, 'Personne test', senior.user.id]);
  const baseline = checkedOutClients;
  for (let i = 0; i < 3; i++) {
    const result = await request('/api/planning/consents', { user: senior });
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, [{ id: recipient, name: 'Personne test', organizationName: 'Equipe test', consented: false }]);
    assert.equal(checkedOutClients, baseline);
  }
  assert.deepEqual((await request('/api/planning/consents', { user: otherSenior })).data, []);
  failConsentListing = true;
  try {
    assert.equal((await request('/api/planning/consents', { user: senior })).status, 500);
    assert.equal(checkedOutClients, baseline);
  } finally {
    failConsentListing = false;
  }
});

test('external directory edits need full admin access, not a SIRET, and imports report rejected rows without truncation', async () => {
  const admin = await register('external-directory-admin@example.test', 'senior');
  const reader = await register('external-directory-read@example.test', 'senior');
  const endpoint = '/api/admin/external-professionals';
  const record = { name: 'External Example', activity: 'Test extérieur', email: 'external-contact@example.test', city: 'Ville test' };
  assert.equal((await request(endpoint, { user: reader, admin: true })).status, 403);
  assert.equal((await request(endpoint, { body: record })).status, 401);
  assert.equal((await request(endpoint, { user: reader, admin: true, body: record })).status, 403);
  assert.equal((await request(endpoint, { user: admin, body: record })).status, 403);
  assert.equal((await request(endpoint, { user: admin, admin: true, body: record })).status, 201);
  const listing = await request(endpoint, { user: admin, admin: true });
  const pro = listing.data.professionals.find(item => item.email === record.email);
  assert.ok(pro);
  const changed = { ...record, name: 'External Updated', phone: '+32 123456789', email: '' };
  assert.equal((await request(`${endpoint}/${pro.id}`, { user: reader, admin: true, method: 'PATCH', body: changed })).status, 403);
  assert.equal((await request(`${endpoint}/invalid`, { user: admin, admin: true, method: 'PATCH', body: changed })).status, 400);
  assert.equal((await request(`${endpoint}/${randomUUID()}`, { user: admin, admin: true, method: 'PATCH', body: changed })).status, 404);
  assert.equal((await request(`${endpoint}/${pro.id}`, { user: admin, admin: true, method: 'PATCH', body: { ...changed, phone: '' } })).status, 400);
  assert.equal((await request(`${endpoint}/${pro.id}`, { user: admin, admin: true, method: 'PATCH', body: changed })).status, 200);
  const updated = (await request(endpoint, { user: admin, admin: true })).data.professionals.find(item => item.id === pro.id);
  assert.equal(updated.name, changed.name);
  assert.equal(updated.email, null);
  const previewItems = [{ ...record, name: `  ${record.name}  ` }, { name: 'No contact', activity: 'Test' }, changed];
  const previewPath = `${endpoint}/import-preview`;
  const beforePreview = (await db.query('SELECT COUNT(*)::int AS count FROM app_external_professionals')).rows[0].count;
  assert.equal((await request(previewPath, { body: { items: previewItems } })).status, 401);
  assert.equal((await request(previewPath, { user: reader, admin: true, body: { items: previewItems } })).status, 403);
  assert.equal((await request(previewPath, { user: admin, body: { items: previewItems } })).status, 403);
  const previewResponse = await fetch(`${baseUrl}${previewPath}`, {
    method: 'POST', headers: { Authorization: `Bearer ${admin.token}`, 'X-Admin-Access-Code': adminCode, 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: previewItems })
  });
  assert.equal(previewResponse.status, 200);
  assert.equal(previewResponse.headers.get('cache-control'), 'private, no-store');
  const preview = await previewResponse.json();
  assert.equal(preview.ready, 2);
  assert.equal(preview.rejected, 1);
  assert.equal(preview.rows[0].professional.name, record.name);
  assert.equal(preview.rows[2].professional.email, null);
  assert.deepEqual(preview.rows[1], { line: 2, professional: null, error: 'Indiquez au moins un téléphone ou un e-mail.' });
  assert.equal((await request(previewPath, { user: admin, admin: true, body: { items: [] } })).status, 400);
  const maximumPreview = await request(previewPath, { user: admin, admin: true, body: { items: Array(500).fill(record) } });
  assert.equal(maximumPreview.status, 200);
  assert.equal(maximumPreview.data.rows.length, 500);
  assert.equal(maximumPreview.data.ready, 500);
  assert.equal((await request(previewPath, { user: admin, admin: true, body: { items: Array(501).fill(record) } })).status, 400);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM app_external_professionals')).rows[0].count, beforePreview);
  const imported = await request(`${endpoint}/import`, { user: admin, admin: true, body: { items: [record, { name: 'No contact', activity: 'Test' }, changed] } });
  assert.equal(imported.status, 201, JSON.stringify(imported.data));
  assert.equal(imported.data.imported, 2);
  assert.equal(imported.data.rejected, 1);
  assert.deepEqual(imported.data.rejectedLines, [{ line: 2, error: 'Indiquez au moins un téléphone ou un e-mail.' }]);
  assert.deepEqual(imported.data.rejectedLines, preview.rows.filter(row => row.error).map(({ line, error }) => ({ line, error })));
  const count = (await db.query('SELECT COUNT(*)::int AS count FROM app_external_professionals')).rows[0].count;
  assert.equal((await request(`${endpoint}/import`, { user: admin, admin: true, body: { items: Array(501).fill(record) } })).status, 400);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM app_external_professionals')).rows[0].count, count);
  await db.exec("ALTER TABLE app_external_professionals ADD CONSTRAINT test_external_import_failure CHECK (name != 'Failure fixture')");
  try {
    const failed = await request(`${endpoint}/import`, { user: admin, admin: true, body: { items: [record, { ...record, name: 'Failure fixture' }] } });
    assert.equal(failed.status, 500);
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM app_external_professionals')).rows[0].count, count);
  } finally {
    await db.exec('ALTER TABLE app_external_professionals DROP CONSTRAINT test_external_import_failure');
  }
  await db.exec(`INSERT INTO app_external_professionals(id,name,activity,email)
    SELECT md5('external-list-fixture-' || entry)::uuid, 'List fixture ' || entry,
      'Complete list fixture', 'fixture@example.test' FROM generate_series(1,501) entry`);
  try {
    const complete = await request(endpoint, { user: admin, admin: true });
    assert.equal(complete.data.professionals.filter(item => item.activity === 'Complete list fixture').length, 501);
  } finally {
    await db.exec("DELETE FROM app_external_professionals WHERE activity = 'Complete list fixture'");
  }
});

    test('administrative account details include establishment residents, staff and their caregivers without private content', async () => {
      const admin = await register('tablet-details-admin@example.test', 'senior');
      const owner = await register('tablet-details-owner@example.test', 'establishment');
      const resident = await register('tablet-details-resident@example.test', 'senior');
      const caregiver = await register('tablet-details-caregiver@example.test', 'aidant');
      const staff = await register('tablet-details-staff@example.test', 'senior');
      await db.query("UPDATE app_users SET role = 'staff' WHERE id = $1", [staff.user.id]);
      await db.query('UPDATE app_users SET establishment_subscription_active = TRUE WHERE id = $1', [owner.user.id]);
      await db.query(`INSERT INTO establishment_profiles (user_id, name, tablet_interest, tablet_quantity)
        VALUES ($1, 'Residence test', 'purchase', 5)`, [owner.user.id]);
      for (const person of [resident, staff]) {
        await db.query(`INSERT INTO establishment_resident_accounts (resident_user_id, establishment_user_id, identifier, birth_date, password_change_required)
          VALUES ($1, $2, $3, '2000-01-01', FALSE)`, [person.user.id, owner.user.id, randomUUID().replaceAll('-', '')]);
      }
      await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
        VALUES ($1, $2, $3)`, [caregiver.user.id, resident.user.seniorId, admin.user.id]);
      const endpoint = `/api/admin/accounts/${owner.user.id}/details`;
      assert.equal((await request(endpoint)).status, 401);
      assert.equal((await request(endpoint, { user: owner, admin: true })).status, 403);
      assert.equal((await request(endpoint, { user: admin })).status, 403);
      assert.equal((await request('/api/admin/accounts/not-a-uuid/details', { user: admin, admin: true })).status, 400);
      assert.equal((await request(`/api/admin/accounts/${randomUUID()}/details`, { user: admin, admin: true })).status, 404);
      const result = await request(endpoint, { user: admin, admin: true });
      assert.equal(result.status, 200, JSON.stringify(result.data));
      assert.equal(result.data.account.company.name, 'Residence test');
      assert.equal(result.data.account.tablet.status, 'unknown');
      assert.equal(result.data.account.tablet.quantityRequested, 5);
      assert.equal(result.data.peopleCount, 3);
      assert.deepEqual(result.data.people.map(person => person.id).sort(), [resident.user.id, staff.user.id, caregiver.user.id].sort());
      assert.equal(result.data.people.find(person => person.id === caregiver.user.id).relationships[0].kind, 'establishment_caregiver');
      assert.equal(result.data.account.premiumStartedAt, null);
      const overview = (await request('/api/admin/overview', { user: admin, admin: true })).data;
      assert.equal(overview.accounts.find(person => person.id === owner.user.id).establishmentSubscriptionActive, true);
      assert.equal(overview.accounts.find(person => person.id === staff.user.id).establishmentSubscriptionActive, true);
      assert.doesNotMatch(JSON.stringify(result.data), /password|token|care_entries|file_data/);
    });

test('administrative roles enforce scopes on the server without allowing public privilege escalation', async () => {
  const reader = await register('rights-read@example.test', 'senior');
  const accounts = await register('rights-accounts@example.test', 'senior');
  const tablets = await register('rights-tablets@example.test', 'senior');
  const ordinary = await register('rights-ordinary@example.test', 'senior');
  const pending = await register('rights-pending@example.test', 'pro');
  const person = await register('rights-person@example.test', 'senior');
  const base = `/api/admin/accounts/${person.user.id}`;
  const read = await request('/api/admin/overview', { user: reader, admin: true });
  assert.equal(read.status, 200);
  assert.deepEqual(read.data.permissions, { read: true, accounts: false, tablets: false, full: false });
  assert.deepEqual(read.data.careVisits, []);
  assert.deepEqual(read.data.redEvaluations, []);
  assert.equal((await request(`${base}/details`, { user: reader, admin: true })).status, 200);
  assert.equal((await request('/api/admin/site-monitor', { user: reader, admin: true })).status, 403);
  assert.equal((await request('/api/admin/overview', { user: reader })).status, 403);
  assert.equal((await request('/api/admin/overview', { user: pending, admin: true })).status, 403);
  for (const user of [reader, accounts, tablets, ordinary, pending]) {
    assert.equal((await request('/api/admin/external-professionals/import-preview', {
      user, admin: true, body: { items: [{ name: 'Test preview', activity: 'Transport', email: 'preview@example.test' }] }
    })).status, 403);
  }
  for (const user of [reader, tablets, ordinary]) {
    assert.equal((await request(base, { user, admin: true, method: 'PATCH',
      body: { active: false, adminPermissions: { full: true } } })).status, 403);
  }
  const metadata = { country: 'France', tabletStatus: 'ordered', tabletOrderedOn: '2020-01-01',
    tabletShippedOn: null, tabletReceivedOn: null, tabletReturnedOn: null, tabletModel: 'Test', tabletReference: 'REF' };
  assert.equal((await request(`${base}/administrative`, { user: accounts, admin: true, method: 'PATCH', body: metadata })).status, 403);
  assert.equal((await request(`${base}/administrative`, { user: tablets, admin: true, method: 'PATCH', body: metadata })).status, 200);
  assert.equal((await request(base, { user: accounts, admin: true, method: 'PATCH', body: { active: false } })).status, 200);
});

test('monthly registrations and net confirmed tablet quantities survive erasure and schema refresh with anonymous CSV export', async () => {
  const admin = (await request('/api/auth/login', { body: { email: 'tablet-details-admin@example.test', password: 'a-test-password-123' } })).data;
  const overview = async () => (await request('/api/admin/overview', { user: admin, admin: true })).data;
  const before = await overview();
  const person = await register('monthly-history-person@example.test', 'senior');
  const registeredMonth = (await db.query("SELECT to_char(created_at AT TIME ZONE 'Europe/Paris', 'YYYY-MM') AS month FROM app_users WHERE id = $1", [person.user.id])).rows[0].month;
  const count = (data, month, field) => data.monthlyStatistics.find(row => row.month === month)?.[field] || 0;
  assert.equal(count(await overview(), registeredMonth, 'registrations'), count(before, registeredMonth, 'registrations') + 1);
  const endpoint = `/api/admin/accounts/${person.user.id}/tablet-transactions`;
  const first = { id: randomUUID(), kind: 'sale', quantity: 3, startedOn: '2011-03-31', confirmed: true };
  assert.equal((await request(endpoint, { user: admin, admin: true, body: first })).status, 201);
  assert.equal((await request(endpoint, { user: admin, admin: true, body: first })).status, 200);
  assert.equal(count(await overview(), '2011-03', 'sales'), 3);
  assert.equal((await request(`${endpoint}/${first.id}`, { user: admin, admin: true, method: 'PATCH', body: { action: 'cancel', confirmed: true } })).status, 200);
  assert.equal(count(await overview(), '2011-03', 'sales'), 0);
  assert.equal((await request(endpoint, { user: admin, admin: true, body: { ...first, id: randomUUID(), quantity: 4, startedOn: '2011-04-03' } })).status, 201);
  assert.equal((await request('/api/account/closure-request', { user: person, body: { password: 'a-test-password-123' } })).status, 200);
  await db.query('DELETE FROM app_users WHERE id = $1', [person.user.id]);
  const preserved = await overview();
  assert.equal(count(preserved, '2011-04', 'sales'), 4);
  assert.equal(count(preserved, registeredMonth, 'registrations'), count(before, registeredMonth, 'registrations') + 1);
  await db.exec(authSchemaSql);
  assert.deepEqual((await overview()).monthlyStatistics, preserved.monthlyStatistics);
  assert.doesNotMatch(JSON.stringify(preserved.monthlyStatistics), /user_id|email|name|monthly-history-person/);
  const reader = (await request('/api/auth/login', { body: { email: 'rights-read@example.test', password: 'a-test-password-123' } })).data;
  const url = `${baseUrl}/api/admin/monthly-statistics/export?from=2011-03&to=2011-04`;
  const csv = await fetch(url, { headers: { Authorization: `Bearer ${reader.token}`, 'X-Admin-Access-Code': adminCode } });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  const text = await csv.text();
  assert.match(text.split('\r\n')[0], /Quantité de tablettes vendues/);
  assert.match(text, /2011-04;0;4;0/);
  assert.doesNotMatch(text, /@|monthly-history-person|user_id/);
  assert.equal((await request('/api/admin/monthly-statistics/export?from=2020-13&to=2020-12', { user: reader, admin: true })).status, 400);
});

    test('tablet tracking validates real dates and sends only after confirmation with duplicate and failure protection', async () => {
      const login = await request('/api/auth/login', { body: { email: 'tablet-details-admin@example.test', password: 'a-test-password-123' } });
      const admin = login.data;
      assert.equal(login.status, 200);
      const person = await register('tablet-tracking-person@example.test', 'senior');
      const base = `/api/admin/accounts/${person.user.id}`;
      const metadata = { country: 'France', tabletStatus: 'ordered', tabletOrderedOn: '2020-01-01',
        tabletShippedOn: null, tabletReceivedOn: null, tabletReturnedOn: null, tabletModel: 'Modele test', tabletReference: 'REF-TEST' };
      const save = body => request(`${base}/administrative`, { user: admin, admin: true, method: 'PATCH', body });
      assert.equal((await save({ ...metadata, tabletOrderedOn: '2020-02-30' })).status, 400);
      assert.equal((await save({ ...metadata, tabletOrderedOn: '2099-01-01' })).status, 400);
      assert.equal((await save(metadata)).status, 200);
      assert.equal((await request(`${base}/tablet-mail`, { user: admin, admin: true, body: {} })).status, 400);
      assert.equal(sentTabletMails.length, 0);
      emailConfigured = false;
      try {
        assert.equal((await request(`${base}/tablet-mail`, { user: admin, admin: true, body: { confirmed: true } })).status, 503);
      } finally { emailConfigured = true; }
      const mailed = await request(`${base}/tablet-mail`, { user: admin, admin: true, body: { confirmed: true, email: 'wrong@example.test' } });
      assert.equal(mailed.status, 200, JSON.stringify(mailed.data));
      assert.equal(sentTabletMails.length, 1);
      assert.equal(sentTabletMails[0].email, 'tablet-tracking-person@example.test');
      assert.equal(sentTabletMails[0].details.status, 'ordered');
      assert.equal((await request(`${base}/tablet-mail`, { user: admin, admin: true, body: { confirmed: true } })).status, 409);
      assert.equal(sentTabletMails.length, 1);
      assert.equal((await save({ ...metadata, tabletStatus: 'shipped', tabletShippedOn: '2019-01-01' })).status, 400);
      assert.equal((await save({ ...metadata, tabletStatus: 'shipped', tabletShippedOn: '2020-01-02' })).status, 200);
      failTabletMail = true;
      try {
        assert.equal((await request(`${base}/tablet-mail`, { user: admin, admin: true, body: { confirmed: true } })).status, 500);
        assert.equal((await request('/api/admin/overview', { user: admin, admin: true })).data.accounts
          .find(account => account.id === person.user.id).tabletEmailUnconfirmed, true);
      } finally { failTabletMail = false; }
      assert.equal((await request(`${base}/tablet-mail`, { user: admin, admin: true, body: { confirmed: true } })).status, 200);
      assert.equal((await request('/api/admin/overview', { user: admin, admin: true })).data.accounts
        .find(account => account.id === person.user.id).tabletEmailUnconfirmed, false);
      const details = await request(`${base}/details`, { user: admin, admin: true });
      assert.equal(details.data.account.country, 'France');
      assert.equal(details.data.account.tablet.shippedOn, '2020-01-02');
      assert.equal(details.data.account.tablet.emailStatus, 'shipped');
      assert.ok(details.data.account.tablet.emailSentAt);
    });

    test('tablet commerce counts confirmed quantities, excludes interests, and ends or cancels entries without duplicate sales', async () => {
      const admin = (await request('/api/auth/login', { body: { email: 'tablet-details-admin@example.test', password: 'a-test-password-123' } })).data;
      const person = await register('tablet-commerce-person@example.test', 'senior');
      const base = `/api/admin/accounts/${person.user.id}/tablet-transactions`;
      const overview = async () => (await request('/api/admin/overview', { user: admin, admin: true })).data;
      await db.query("UPDATE app_users SET tablet_purchase_interest = 'purchase_premium' WHERE id = $1", [person.user.id]);
      const before = (await overview()).summary;
      const monthCounts = (summary, month) => {
        const row = summary.tabletTransactionMonths.find(item => item.month === month);
        return row ? { sales: row.sales, rentals: row.rentals } : { sales: 0, rentals: 0 };
      };
      const sale = { id: randomUUID(), kind: 'sale', quantity: 4, startedOn: '2020-01-01', confirmed: true };
      const post = body => request(base, { user: admin, admin: true, body });
      assert.equal((await request(base, { user: person, admin: true, body: sale })).status, 403);
      assert.equal((await post({ ...sale, confirmed: false })).status, 400);
      assert.equal((await post({ ...sale, quantity: 0 })).status, 400);
      assert.equal((await post({ ...sale, quantity: 1.5 })).status, 400);
      assert.equal((await post(sale)).status, 201);
      assert.equal((await post(sale)).status, 200);
      assert.equal((await post({ ...sale, quantity: 5 })).status, 409);
      const rental = { ...sale, id: randomUUID(), kind: 'rental', quantity: 3, startedOn: '2020-02-01' };
      assert.equal((await post(rental)).status, 201);
      let totals = (await overview()).summary;
      assert.deepEqual(totals.tabletTransactionRecords, {
        total: before.tabletTransactionRecords.total + 2,
        sales: before.tabletTransactionRecords.sales + 1,
        rentals: before.tabletTransactionRecords.rentals + 1
      });
      assert.equal(totals.tabletSales, before.tabletSales + 4);
      assert.equal(totals.tabletRentals, before.tabletRentals + 3);
      assert.deepEqual(monthCounts(totals, '2020-01'), {
        sales: monthCounts(before, '2020-01').sales + 1,
        rentals: monthCounts(before, '2020-01').rentals
      });
      assert.deepEqual(monthCounts(totals, '2020-02'), {
        sales: monthCounts(before, '2020-02').sales,
        rentals: monthCounts(before, '2020-02').rentals + 1
      });
      assert.ok(totals.tabletTransactionMonths.every((row, i, rows) =>
        Object.keys(row).sort().join(',') === 'month,rentals,sales' && (!i || rows[i - 1].month < row.month)));
      const change = (id, body) => request(`${base}/${id}`, { user: admin, admin: true, method: 'PATCH', body });
      assert.equal((await change(rental.id, { action: 'end', endedOn: '2019-12-31', confirmed: true })).status, 409);
      assert.equal((await change(rental.id, { action: 'end', endedOn: '2020-02-02', confirmed: true })).status, 200);
      assert.equal((await change(sale.id, { action: 'cancel', confirmed: true })).status, 200);
      totals = (await overview()).summary;
      assert.deepEqual(totals.tabletTransactionRecords, {
        total: before.tabletTransactionRecords.total + 1,
        sales: before.tabletTransactionRecords.sales,
        rentals: before.tabletTransactionRecords.rentals + 1
      });
      assert.equal(totals.tabletSales, before.tabletSales);
      assert.equal(totals.tabletRentals, before.tabletRentals);
      assert.deepEqual(monthCounts(totals, '2020-01'), monthCounts(before, '2020-01'));
      assert.equal(monthCounts(totals, '2020-02').rentals, monthCounts(before, '2020-02').rentals + 1);
      assert.equal((await request(`/api/admin/accounts/${person.user.id}/details`, { user: admin, admin: true })).data.tabletTransactions.length, 2);
      const closure = await request('/api/account/closure-request', {
        user: person, body: { password: 'a-test-password-123', confirmed: true }
      });
      assert.equal(closure.status, 200, JSON.stringify(closure.data));
      assert.equal((await db.query('SELECT id FROM app_admin_tablet_transactions WHERE user_id = $1', [person.user.id])).rows.length, 0);
      assert.deepEqual((await overview()).summary.tabletTransactionMonths, before.tabletTransactionMonths);
    });

test('recorded closure counts exclude suspensions, group Paris months and survive erasure and schema refresh', async () => {
  const admin = (await request('/api/auth/login', {
    body: { email: 'tablet-details-admin@example.test', password: 'a-test-password-123' }
  })).data;
  const statistics = async () => (await request('/api/admin/overview', { user: admin, admin: true })).data.summary.accountClosures;
  const before = await statistics();
  const suspended = await register('monthly-suspended@example.test', 'senior');
  const closed = await register('monthly-closed@example.test', 'senior');
  assert.equal((await request(`/api/admin/accounts/${suspended.user.id}`, {
    user: admin, admin: true, method: 'PATCH', body: { active: false }
  })).status, 200);
  assert.equal((await statistics()).total, before.total);
  assert.equal((await request('/api/account/closure-request', {
    user: closed, body: { password: 'a-test-password-123', confirmed: true }
  })).status, 200);
  const currentMonth = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' }).slice(0, 7);
  let after = await statistics();
  assert.equal(after.total, before.total + 1);
  assert.equal(after.months.find(entry => entry.month === currentMonth).count,
    (before.months.find(entry => entry.month === currentMonth)?.count || 0) + 1);
  await db.query('DELETE FROM app_account_closure_requests WHERE user_id = $1', [closed.user.id]);
  assert.equal((await statistics()).total, before.total + 1);
  await db.query(`INSERT INTO app_account_closure_requests (id, user_id, status, requested_at)
    VALUES ($1, $2, 'completed', '2020-09-01T12:00:00Z')`, [randomUUID(), closed.user.id]);
  assert.equal((await statistics()).total, before.total + 1);
  await db.query(`INSERT INTO app_account_closure_requests (id, user_id, status, requested_at)
    VALUES ($1, $2, 'completed', '2020-03-31T22:30:00Z')`, [randomUUID(), suspended.user.id]);
  await db.query(`INSERT INTO app_account_closure_requests (id, user_id, status, requested_at)
    VALUES ($1, $2, 'completed', '2020-05-01T00:00:00Z')`, [randomUUID(), suspended.user.id]);
  after = await statistics();
  assert.equal(after.total, before.total + 2);
  assert.equal(after.months.find(entry => entry.month === '2020-04').count, 1);
  assert.equal(after.months.some(entry => entry.month === '2020-03' || entry.month === '2020-05'), false);
  const bulk = await register('monthly-bulk@example.test', 'senior');
  await db.query(`INSERT INTO app_account_closure_requests (id, user_id, status, requested_at)
    VALUES ($1, $3, 'completed', '2020-06-01T12:00:00Z'), ($2, $3, 'completed', '2020-07-01T12:00:00Z')`,
    [randomUUID(), randomUUID(), bulk.user.id]);
  const ignoredId = randomUUID();
  await db.query(`INSERT INTO app_account_closure_requests (id, user_id, status, requested_at)
    VALUES ($1, $2, 'completed', '2020-08-01T12:00:00Z') ON CONFLICT (id) DO NOTHING`,
    [ignoredId, bulk.user.id]);
  const ignored = await register('monthly-ignored@example.test', 'senior');
  await db.query(`INSERT INTO app_account_closure_requests (id, user_id, status, requested_at)
    VALUES ($1, $2, 'completed', '2020-08-01T12:00:00Z') ON CONFLICT (id) DO NOTHING`,
    [ignoredId, ignored.user.id]);
  after = await statistics();
  assert.equal(after.total, before.total + 3);
  assert.equal(after.months.find(entry => entry.month === '2020-06').count, 1);
  assert.equal(after.months.some(entry => entry.month === '2020-07' || entry.month === '2020-08'), false);
  await db.exec(authSchemaSql);
  assert.deepEqual(await statistics(), after);
  assert.doesNotMatch(JSON.stringify(after), /monthly-closed|userId|email/);
});

test('coordinator visits interpret local input in Paris and preserve explicit offsets', async () => {
  const coordinator = await register('paris-coordinator@example.test', 'pro');
  const professional = await register('paris-professional@example.test', 'pro');
  const senior = await register('paris-recipient@example.test', 'senior');
  await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = ANY($1::uuid[])",
    [[coordinator.user.id, professional.user.id]]);
  const organization = randomUUID();
  const recipient = randomUUID();
  await db.query('INSERT INTO planning_organizations (id, name, coordinator_user_id) VALUES ($1, $2, $3)',
    [organization, 'Équipe', coordinator.user.id]);
  await db.query("INSERT INTO planning_org_members (organization_id, user_id, role) VALUES ($1, $2, 'professional')",
    [organization, professional.user.id]);
  await db.query(`INSERT INTO planning_recipients (id, organization_id, senior_id, name, consent_at, created_by)
    VALUES ($1, $2, $3, 'Personne', CURRENT_TIMESTAMP, $4)`,
  [recipient, organization, senior.user.seniorId, coordinator.user.id]);
  const year = new Date().getUTCFullYear() + 2;
  const body = scheduledAt => ({ recipientId: recipient, assignedUserId: professional.user.id,
    scheduledAt, durationMinutes: 30, visitType: 'Visite' });
  for (const [input, expected] of [
    [`${year}-01-15T10:00`, `${year}-01-15T09:00:00.000Z`],
    [`${year}-07-15T10:00`, `${year}-07-15T08:00:00.000Z`],
    [`${year}-07-15T10:00:00+05:00`, `${year}-07-15T05:00:00.000Z`]
  ]) {
    const result = await request('/api/planning/visits', { user: coordinator, body: body(input) });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    const row = (await db.query('SELECT scheduled_at FROM planning_visits WHERE id = $1', [result.data.visitId])).rows[0];
    assert.equal(new Date(row.scheduled_at).toISOString(), expected);
    const notification = (await db.query('SELECT message FROM app_notifications WHERE entity_id = $1', [result.data.visitId])).rows[0];
    assert.match(notification.message, /heure de Paris/);
  }
  const march31 = new Date(Date.UTC(year, 2, 31));
  const lastSunday = 31 - march31.getUTCDay();
  for (const invalid of [`${year}-03-${lastSunday}T02:30`, `${year}-02-30T10:00`, `${year}-01-15T25:00`]) {
    const result = await request('/api/planning/visits', { user: coordinator, body: body(invalid) });
    assert.equal(result.status, 400, invalid);
  }
  const october31 = new Date(Date.UTC(year, 9, 31));
  const octoberSunday = 31 - october31.getUTCDay();
  const ambiguous = await request('/api/planning/visits', {
    user: coordinator, body: body(`${year}-10-${octoberSunday}T02:30`)
  });
  assert.equal(ambiguous.status, 400);
  assert.match(ambiguous.data.error, /existe deux fois/);
  const explicit = await request('/api/planning/visits', {
    user: coordinator, body: body(`${year}-10-${octoberSunday}T02:30:00+02:00`)
  });
  assert.equal(explicit.status, 201);
});

test('Lia daily journal is private for every account role and expires without sharing', async () => {
  const senior = await register('louis-journal-senior@example.test', 'senior');
  const aidant = await register('louis-journal-aidant@example.test', 'aidant');
  const pro = await register('louis-journal-pro@example.test', 'pro');
  const staff = await register('louis-journal-staff@example.test', 'aidant');
  const director = await register('louis-journal-director@example.test', 'establishment');
  await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [pro.user.id]);
  await db.query("UPDATE app_users SET role = 'staff' WHERE id = $1", [staff.user.id]);
  const endpoint = '/api/assistant/daily-journal';
  assert.equal((await request(endpoint)).status, 401);
  assert.equal((await request(endpoint, { user: senior })).status, 402);
  assert.equal((await request(endpoint, { user: director })).status, 402);
  assert.equal((await request(endpoint, { user: senior, body: { message: 'Bien.' } })).status, 402);
  await db.query("UPDATE app_users SET premium_status = 'active' WHERE id = ANY($1::uuid[])",
    [[senior.user.id, aidant.user.id, pro.user.id, staff.user.id, director.user.id]]);
  for (const account of [senior, aidant, pro, staff, director]) {
    assert.deepEqual((await request(endpoint, { user: account })).data.entries, []);
    const result = await request(endpoint, { user: account, body: { message: 'Je vais bien. "Texte conservé".', userId: senior.user.id } });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    assert.equal(result.data.entry.response, 'Je vais bien. "Texte conservé".');
    const list = await request(`${endpoint}?userId=${senior.user.id}`, { user: account });
    assert.equal(list.status, 200, JSON.stringify(list.data));
    assert.equal(list.data.entries.length, 1);
    assert.equal(list.data.entries[0].id, result.data.entry.id);
    const owner = await db.query('SELECT user_id FROM app_louis_daily_entries WHERE id = $1', [result.data.entry.id]);
    assert.equal(owner.rows[0].user_id, account.user.id);
  }
  assert.equal((await request('/api/notifications', { user: director })).status, 200);
  const directorInbox = await request('/api/messages/inbox', { user: director });
  assert.equal(directorInbox.status, 200);
  assert.deepEqual(directorInbox.data.messages, []);
  assert.equal((await request(endpoint, { user: senior, body: { message: ' ' } })).status, 400);
  assert.equal((await request(endpoint, { user: senior, body: { message: 'x'.repeat(1201) } })).status, 400);
  await db.query("UPDATE app_louis_daily_entries SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE user_id = $1", [senior.user.id]);
  assert.deepEqual((await request(endpoint, { user: senior })).data.entries, []);
  await db.query("UPDATE app_users SET premium_until = CURRENT_TIMESTAMP - INTERVAL '1 day' WHERE id = $1", [senior.user.id]);
  assert.equal((await request(endpoint, { user: senior })).status, 402);
  assert.equal((await request(endpoint, { user: senior, body: { message: 'Bien.' } })).status, 402);
  assert.equal((await request('/api/account/closure-request', {
    user: aidant, body: { password: 'a-test-password-123' }
  })).status, 200);
  assert.equal((await db.query('SELECT count(*)::integer AS count FROM app_louis_daily_entries WHERE user_id = $1', [aidant.user.id])).rows[0].count, 0);
  assert.equal((await request(endpoint, { user: aidant })).status, 401);
});

test('daily interests are private, validated, optional and cleared on account closure', async () => {
  const senior = await register('interests-senior@example.test', 'senior');
  const aidant = await register('interests-aidant@example.test', 'aidant');
  const endpoint = '/api/account/daily-interests';
  assert.equal((await request(endpoint)).status, 401);
  assert.deepEqual((await request(endpoint, { user: senior })).data, { interests: null, text: '' });
  assert.equal((await request(endpoint, { user: senior, method: 'PUT', body: { interests: ['nature', 'unknown'], text: '' } })).status, 400);
  assert.equal((await request(endpoint, { user: senior, method: 'PUT', body: { interests: ['nature', 'nature'], text: '' } })).status, 400);
  assert.equal((await request(endpoint, { user: senior, method: 'PUT', body: { interests: [], text: 'a'.repeat(201) } })).status, 400);
  assert.equal((await request(endpoint, { user: senior, method: 'PUT', body: { interests: ['nature', 'musique'], text: ' chat et pomme ' } })).status, 200);
  assert.deepEqual((await request(endpoint, { user: senior })).data, { interests: ['nature', 'musique'], text: 'chat et pomme' });
  assert.deepEqual((await request(endpoint, { user: aidant })).data.interests, null);
  assert.equal((await request(endpoint, { user: aidant, method: 'PUT', body: { interests: [], text: '' } })).status, 200);
  assert.deepEqual((await request(endpoint, { user: aidant })).data.interests, []);
  await db.query("UPDATE app_users SET role = 'pro', verification_status = 'approved' WHERE id = $1", [aidant.user.id]);
  assert.equal((await request(endpoint, { user: aidant })).status, 403);
  assert.equal((await request('/api/account/closure-request', {
    user: senior, body: { password: 'a-test-password-123' }
  })).status, 200);
  const closed = (await db.query('SELECT daily_interests, daily_interest_text FROM app_users WHERE id = $1', [senior.user.id])).rows[0];
  assert.equal(closed.daily_interests, null);
  assert.equal(closed.daily_interest_text, null);
});

test('liked discoveries are private, idempotent and deleted on account closure', async () => {
  const senior = await register('favorites-senior@example.test', 'senior');
  const aidant = await register('favorites-aidant@example.test', 'aidant');
  const endpoint = '/api/account/discovery-favorites';
  assert.equal((await request(endpoint)).status, 401);
  assert.deepEqual((await request(endpoint, { user: senior })).data.favorites, []);
  const body = { kind: 'photo', id: 'chat', favorite: true };
  assert.equal((await request(endpoint, { user: senior, method: 'PUT', body })).status, 200);
  assert.equal((await request(endpoint, { user: senior, method: 'PUT', body })).status, 200);
  assert.deepEqual((await request(endpoint, { user: senior })).data.favorites, [{ kind: 'photo', id: 'chat' }]);
  assert.deepEqual((await request(endpoint, { user: aidant })).data.favorites, []);
  for (const invalid of [
    { ...body, id: 'unknown' }, { ...body, kind: '__proto__' }, { ...body, favorite: 'yes' },
    { kind: 'recette', id: 'chat', favorite: true }
  ]) assert.equal((await request(endpoint, { user: senior, method: 'PUT', body: invalid })).status, 400);
  assert.equal((await request(endpoint, { user: senior, method: 'PUT', body: { ...body, favorite: false } })).status, 200);
  assert.deepEqual((await request(endpoint, { user: senior })).data.favorites, []);
  assert.equal((await request(endpoint, { user: senior, method: 'PUT', body })).status, 200);
  await db.query("UPDATE app_users SET role = 'pro', verification_status = 'approved' WHERE id = $1", [aidant.user.id]);
  assert.equal((await request(endpoint, { user: aidant })).status, 403);
  assert.equal((await request('/api/account/closure-request', {
    user: senior, body: { password: 'a-test-password-123' }
  })).status, 200);
  assert.equal((await db.query('SELECT count(*)::integer AS count FROM app_discovery_favorites WHERE user_id = $1', [senior.user.id])).rows[0].count, 0);
});

test('announcements are authorized, role-targeted and confined to the director’s establishment', async () => {
  const admin = await register('broadcast-admin@example.test', 'aidant');
  const senior = await register('broadcast-senior@example.test', 'senior');
  const caregiver = await register('broadcast-caregiver@example.test', 'aidant');
  const staff = await register('broadcast-staff@example.test', 'aidant');
  const otherSenior = await register('broadcast-other-senior@example.test', 'senior');
  const inactive = await register('broadcast-inactive@example.test', 'senior');
  const director = await register('broadcast-director@example.test', 'establishment');
  const otherDirector = await register('broadcast-other-director@example.test', 'establishment');
  const pendingPro = await register('broadcast-pending-pro@example.test', 'pro');
  const pendingGuardian = await register('broadcast-pending-guardian@example.test', 'aidant', true);
  await db.query("UPDATE app_users SET role = 'staff' WHERE id = $1", [staff.user.id]);
  await db.query('UPDATE app_users SET is_active = FALSE WHERE id = $1', [inactive.user.id]);
  for (const [user, owner] of [[senior, director], [staff, director], [inactive, director], [otherSenior, otherDirector]]) {
    await db.query(
      `INSERT INTO establishment_resident_accounts
       (resident_user_id, establishment_user_id, identifier, birth_date, password_change_required)
       VALUES ($1, $2, $3, '1950-01-01', FALSE)`,
      [user.user.id, owner.user.id, randomUUID().replace(/-/g, '')]
    );
  }
  const payload = { audience: 'senior', title: 'Annonce test senior', message: 'Bonjour aux seniors' };
  assert.equal((await request('/api/admin/announcements', { body: payload })).status, 401);
  assert.equal((await request('/api/admin/announcements', { user: caregiver, admin: true, body: payload })).status, 403);
  assert.equal((await request('/api/admin/announcements', { user: admin, body: payload })).status, 403);
  assert.equal((await request('/api/admin/announcements', { user: admin, admin: true, body: { ...payload, audience: 'admin' } })).status, 400);
  assert.equal((await request('/api/admin/announcements', { user: admin, admin: true, body: { ...payload, message: ' ' } })).status, 400);
  assert.equal((await request('/api/admin/announcements', { user: admin, admin: true, body: payload })).status, 201);
  const adminRows = await db.query("SELECT user_id FROM app_notifications WHERE title = $1", [payload.title]);
  assert.ok(adminRows.rows.some(row => row.user_id === senior.user.id));
  assert.ok(adminRows.rows.some(row => row.user_id === otherSenior.user.id));
  assert.ok(!adminRows.rows.some(row => [caregiver.user.id, inactive.user.id, staff.user.id].includes(row.user_id)));

  const directorPayload = { audience: 'all', title: 'Annonce établissement test', message: 'Bonjour à notre établissement' };
  assert.equal((await request('/api/establishment/announcements', { user: caregiver, body: directorPayload })).status, 403);
  assert.equal((await request('/api/establishment/announcements', { user: director, body: directorPayload })).status, 403);
  await db.query('UPDATE app_users SET establishment_subscription_active = TRUE WHERE id = $1', [director.user.id]);
  assert.equal((await request('/api/establishment/announcements', { user: director, body: { ...directorPayload, audience: 'aidant' } })).status, 400);
  const sent = await request('/api/establishment/announcements', { user: director, body: directorPayload });
  assert.equal(sent.status, 201);
  assert.equal(sent.data.recipients, 2);
  const directorRows = await db.query('SELECT id, user_id FROM app_notifications WHERE title = $1', [directorPayload.title]);
  assert.deepEqual(new Set(directorRows.rows.map(row => row.user_id)), new Set([senior.user.id, staff.user.id]));
  const list = await request('/api/announcements', { user: senior });
  assert.ok(list.data.announcements.some(item => item.title === directorPayload.title && !item.read && item.type === 'establishment_announcement'));
  assert.ok((await request('/api/announcements', { user: staff })).data.announcements.some(item => item.title === directorPayload.title));
  assert.equal((await request('/api/announcements', { user: otherDirector })).status, 200);
  assert.equal((await request('/api/announcements', { user: pendingPro })).status, 200);
  assert.equal((await request('/api/announcements', { user: pendingGuardian })).status, 200);
  assert.equal((await request('/api/admin/announcements', { user: admin, admin: true, body: {
    audience: 'all', title: 'Annonce globale test', message: 'Information générale'
  } })).status, 201);
  assert.ok((await request('/api/announcements', { user: pendingPro })).data.announcements.some(item => item.title === 'Annonce globale test'));
  assert.ok((await request('/api/announcements', { user: pendingGuardian })).data.announcements.some(item => item.title === 'Annonce globale test'));
  const notification = directorRows.rows.find(row => row.user_id === senior.user.id);
  const staffNotification = directorRows.rows.find(row => row.user_id === staff.user.id);
  assert.equal((await request(`/api/announcements/${notification.id}`, { user: senior, method: 'DELETE' })).status, 404);
  assert.equal((await request(`/api/announcements/${notification.id}`, { user: caregiver, method: 'DELETE' })).status, 404);
  assert.equal((await request(`/api/announcements/${staffNotification.id}`, { user: staff, method: 'PATCH', body: { read: true } })).status, 200);
  assert.equal((await request(`/api/announcements/${staffNotification.id}`, { user: staff, method: 'DELETE' })).status, 200);
  assert.equal((await request('/api/announcements', { user: staff })).data.announcements.some(item => item.id === staffNotification.id), false);
  assert.equal((await request(`/api/announcements/${notification.id}`, { user: caregiver, method: 'PATCH', body: { read: true } })).status, 404);
  assert.equal((await request(`/api/announcements/${notification.id}`, { user: senior, method: 'PATCH', body: { read: true } })).status, 200);
  assert.ok((await request('/api/announcements', { user: senior })).data.announcements.some(item => item.id === notification.id && item.read));
  const staffOnly = await request('/api/establishment/announcements', { user: director, body: { ...directorPayload, audience: 'staff', title: 'Soignants uniquement' } });
  assert.equal(staffOnly.data.recipients, 1);

  assert.equal((await request('/api/establishment/announcements/recipients', { user: caregiver })).status, 403);
  assert.equal((await request('/api/establishment/announcements/recipients', { user: otherDirector })).status, 403);
  await db.query("UPDATE app_users SET room_number = '12B', wing = 'Est' WHERE id = $1", [senior.user.id]);
  const recipients = await request('/api/establishment/announcements/recipients', { user: director });
  assert.equal(recipients.status, 200);
  assert.deepEqual(new Set(recipients.data.recipients.map(item => item.id)), new Set([senior.user.id, staff.user.id]));
  assert.equal(recipients.data.recipients.find(item => item.id === senior.user.id).roomNumber, '12B');

  const selectedPayload = { ...directorPayload, audience: 'selected', title: 'Sélection nominative', recipientIds: [staff.user.id, staff.user.id] };
  const selected = await request('/api/establishment/announcements', { user: director, body: selectedPayload });
  assert.equal(selected.status, 201);
  assert.equal(selected.data.recipients, 1);
  assert.ok(Number.isFinite(Date.parse(selected.data.expiresAt)));
  const selectedRows = await db.query('SELECT id, user_id, created_at FROM app_notifications WHERE title = $1', [selectedPayload.title]);
  assert.equal(selectedRows.rows.length, 1);
  assert.equal(selectedRows.rows[0].user_id, staff.user.id);
  assert.equal(Date.parse(selected.data.expiresAt) - new Date(selectedRows.rows[0].created_at).getTime(), 5 * 24 * 60 * 60 * 1000);
  assert.ok(!(await request('/api/announcements', { user: senior })).data.announcements.some(item => item.title === selectedPayload.title));
  const selectedId = selectedRows.rows[0].id;
  await request(`/api/announcements/${selectedId}`, { user: staff, method: 'PATCH', body: { read: true } });
  const selectedMessage = (await request('/api/announcements', { user: staff })).data.announcements.find(item => item.id === selectedId);
  assert.equal(selectedMessage.read, true);
  assert.ok(selectedMessage.remainingMs > 0 && selectedMessage.remainingMs <= 5 * 24 * 60 * 60 * 1000);

  for (const [recipientIds, status] of [
    [undefined, 400], [[], 400], [['invalid'], 400], [staff.user.id, 400],
    [[senior.user.id, otherSenior.user.id], 403], [[senior.user.id, inactive.user.id], 403],
    [[caregiver.user.id], 403]
  ]) {
    const invalid = { ...selectedPayload, title: 'Aucune insertion partielle', recipientIds };
    assert.equal((await request('/api/establishment/announcements', { user: director, body: invalid })).status, status);
    assert.equal((await db.query('SELECT id FROM app_notifications WHERE title = $1', [invalid.title])).rows.length, 0);
  }
  assert.equal((await request('/api/establishment/announcements', { user: director, body: { ...selectedPayload, audience: 'senior', title: 'Mauvaise catégorie' } })).status, 403);

  await db.query("UPDATE app_notifications SET created_at = CURRENT_TIMESTAMP - INTERVAL '4 days 23 hours 59 minutes 50 seconds' WHERE id = $1", [selectedId]);
  const almostExpired = (await request('/api/announcements', { user: staff })).data.announcements.find(item => item.id === selectedId);
  assert.ok(almostExpired.remainingMs > 0 && almostExpired.remainingMs <= 10000);
  await db.query("UPDATE app_notifications SET created_at = CURRENT_TIMESTAMP - INTERVAL '5 days' WHERE id = $1", [selectedId]);
  assert.ok(!(await request('/api/announcements', { user: staff })).data.announcements.some(item => item.id === selectedId));
  assert.equal((await db.query('SELECT id FROM app_notifications WHERE id = $1', [selectedId])).rows.length, 1);
  await db.query("UPDATE app_notifications SET created_at = CURRENT_TIMESTAMP - INTERVAL '3 days' WHERE user_id = $1 AND notification_type = 'admin_announcement'", [senior.user.id]);
  assert.ok((await request('/api/announcements', { user: senior })).data.announcements.some(item => item.title === payload.title));
  await db.query("UPDATE app_notifications SET created_at = CURRENT_TIMESTAMP - INTERVAL '6 days' WHERE user_id = $1 AND notification_type = 'admin_announcement'", [senior.user.id]);
  assert.ok(!(await request('/api/announcements', { user: senior })).data.announcements.some(item => item.title === payload.title));
  await db.query("UPDATE app_notifications SET created_at = CURRENT_TIMESTAMP WHERE id = $1", [selectedId]);
  for (const [type, count] of [['admin_announcement', 51], ['establishment_announcement', 51]]) {
    await db.query(
      `INSERT INTO app_notifications (id, user_id, notification_type, title, message)
       SELECT id, $2, $3, 'Nombreux messages', 'Information' FROM unnest($1::uuid[]) AS id`,
      [Array.from({ length: count }, () => randomUUID()), staff.user.id, type]
    );
  }
  const crowded = (await request('/api/announcements', { user: staff })).data.announcements;
  assert.ok(crowded.some(item => item.id === selectedId && item.read));
  assert.ok(crowded.filter(item => item.type === 'admin_announcement').length >= 51);
  assert.ok(crowded.filter(item => item.type === 'establishment_announcement').length > 50);
});

test('Lia shares daily context with AI only when requested and uses the selected linked senior', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T01:00:00Z') });
  const senior = await register('louis-context-senior@example.test', 'senior');
  const other = await register('louis-context-other@example.test', 'senior');
  const aidant = await register('louis-context-aidant@example.test', 'aidant');
  const seniorId = senior.user.seniorId;
  await db.query("UPDATE app_users SET premium_status = 'active', premium_until = NULL WHERE id = $1", [aidant.user.id]);
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, seniorId]);
  assert.equal((await request('/api/agenda/timezone', {
    user: aidant, method: 'PUT', body: { country: 'US', timeZone: 'America/Los_Angeles' }
  })).status, 200);
  await db.query(`INSERT INTO app_personal_events
    (id, owner_user_id, title, starts_at, duration_minutes, recurrence, is_private)
    VALUES ($1, $2, 'Consultation autorisée', '2027-01-01T07:00:00Z', 30, 'none', FALSE),
           ($3, $2, 'Rendez-vous privé du senior', '2027-01-01T08:00:00Z', 30, 'none', TRUE)`,
  [randomUUID(), senior.user.id, randomUUID()]);
  assert.equal((await request('/api/shared-tasks', { user: senior, body: { title: 'Courses autorisées' } })).status, 201);
  assert.equal((await request('/api/shared-tasks', { user: other, body: { title: 'Tâche privée autre personne' } })).status, 201);
  assert.equal((await request('/api/assistant/profile', { user: aidant, method: 'PATCH',
    body: { enabled: true, consent: true, language: 'fr', customInstructions: 'Préférence privée de test.' } })).status, 200);
  const originalFetch = global.fetch, oldKey = process.env.OPENAI_API_KEY;
  const originalEnabled = (await db.query('SELECT enabled FROM app_ai_settings WHERE id = 1')).rows[0].enabled;
  let payload, openAiCalls = 0;
  global.fetch = async (url, options) => {
    if (url === 'https://api.openai.com/v1/responses') {
      openAiCalls++;
      payload = JSON.parse(options.body);
      return new Response(JSON.stringify({
        output_text: 'Réponse de test.',
        ...(payload.tools ? {
          output: [{
            content: [{
              annotations: [{
                type: 'url_citation',
                url: 'https://example.test/actualites',
                title: 'Source actuelle'
              }]
            }]
          }]
        } : {})
      }), { status: 200 });
    }
    return originalFetch(url, options);
  };
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    await db.query('UPDATE app_ai_settings SET enabled = TRUE WHERE id = 1');
    const withoutCalendarShare = await request('/api/assistant/context/today', { user: aidant, seniorId });
    assert.equal(withoutCalendarShare.status, 200);
    assert.doesNotMatch(withoutCalendarShare.data.text, /Consultation autorisée|Rendez-vous privé du senior/);

    const agendaShare = await request('/api/agenda/shares', {
      user: aidant, body: { ownerUserId: senior.user.id }
    });
    assert.equal(agendaShare.status, 201);
    assert.equal((await request(`/api/agenda/shares/${agendaShare.data.id}`, {
      user: senior, body: { decision: 'accept' }
    })).status, 200);

    const summary = await request('/api/assistant/context/today', { user: aidant, seniorId });
    assert.equal(summary.status, 200);
    assert.match(summary.data.text, /Courses autorisées/);
    assert.match(summary.data.text, /Consultation autorisée/);
    assert.match(summary.data.text, /23:00/);
    assert.doesNotMatch(summary.data.text, /Rendez-vous privé du senior/);
    assert.doesNotMatch(summary.data.text, /Tâche privée autre personne/);
    const noSenior = await request('/api/assistant/context/today', { user: aidant });
    assert.match(noSenior.data.text, /Aucune personne accompagnée sélectionnée/);
    assert.doesNotMatch(noSenior.data.text, /Courses autorisées/);
    const question = 'Aide-moi à préparer un message pour demain';
    const noHistory = await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: 'oui', includePreviousContext: true } });
    assert.equal(noHistory.status, 409);
    assert.match(noHistory.data.error, /Aucun échange récent de Lia/);
    assert.equal(payload, undefined);
    const ordinary = await request('/api/assistant/message', { user: aidant, seniorId, body: { message: question } });
    assert.equal(ordinary.status, 200, JSON.stringify(ordinary.data));
    assert.equal(payload.input[0].content, question);
    assert.match(payload.instructions, /suggère spontanément une seule prochaine étape/);
    const invalidPreviousContext = await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: 'oui', includePreviousContext: 'true' } });
    assert.equal(invalidPreviousContext.status, 400);
    const followup = await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: 'oui', includePreviousContext: true } });
    assert.equal(followup.status, 200, JSON.stringify(followup.data));
    assert.deepEqual(payload.input.map(message => message.role), ['user', 'assistant', 'user']);
    assert.equal(payload.input[0].content, question);
    assert.equal(payload.input[1].content, 'Réponse de test.');
    assert.equal(payload.input[2].content, 'oui');
    assert.match(payload.instructions, /Un « oui » ne vaut accord que s’il répond directement/);
    const invalid = await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: question, includeTodayContext: 'true' } });
    assert.equal(invalid.status, 400);
    const invalidSuggestion = await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: question, suggestNextStep: 'true' } });
    assert.equal(invalidSuggestion.status, 400);
    const noSuggestion = await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: question, suggestNextStep: false } });
    assert.equal(noSuggestion.status, 200, JSON.stringify(noSuggestion.data));
    assert.equal(payload.input.length, 1);
    assert.equal(payload.input[0].content, question);
    assert.match(payload.instructions, /without proactively suggesting a next step/);
    const shared = await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: question, includeTodayContext: true } });
    assert.equal(shared.status, 200, JSON.stringify(shared.data));
    assert.match(payload.input[0].content, /Courses autorisées/);
    assert.doesNotMatch(payload.input[0].content, /Tâche privée autre personne/);
    const webQuestion = 'Quelle est la dernière information publique ?';
    const webResponse = await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: webQuestion, webSearch: true } });
    assert.equal(webResponse.status, 200, JSON.stringify(webResponse.data));
    assert.deepEqual(payload.tools, [{ type: 'web_search', search_context_size: 'low' }]);
    assert.deepEqual(payload.input, [{ role: 'user', content: webQuestion }]);
    assert.doesNotMatch(payload.instructions, /Préférence privée de test/);
    assert.deepEqual(webResponse.data.sources, [
      { title: 'Source actuelle', url: 'https://example.test/actualites' }
    ]);
    const conversation = await request('/api/assistant/conversation', { user: aidant, seniorId });
    assert.deepEqual(conversation.data.messages.at(-1).sources, webResponse.data.sources);
    const callsBeforeInvalidSearch = openAiCalls;
    const conflictingSearch = await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: webQuestion, webSearch: true, includePreviousContext: true } });
    assert.equal(conflictingSearch.status, 400);
    const conflictingSummarySearch = await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: webQuestion, webSearch: true, includeTodayContext: true } });
    assert.equal(conflictingSummarySearch.status, 400);
    const invalidSearchChoice = await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: webQuestion, webSearch: 'true' } });
    assert.equal(invalidSearchChoice.status, 400);
    assert.equal(openAiCalls, callsBeforeInvalidSearch);
    await db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1 AND senior_profile_id = $2', [aidant.user.id, seniorId]);
    assert.equal((await request('/api/assistant/context/today', { user: aidant, seniorId })).status, 403);
    assert.equal((await request('/api/assistant/message', { user: aidant, seniorId,
      body: { message: question, includeTodayContext: true } })).status, 403);
  } finally {
    global.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    await db.query('UPDATE app_ai_settings SET enabled = $1 WHERE id = 1', [originalEnabled]);
  }
});

test('personal Lia requires paid access and explicit consent before human handoff', async () => {
  const senior = await register('disabled-chat-senior@example.test', 'senior');
  const aidant = await register('disabled-chat-aidant@example.test', 'aidant');
  const admin = await register('chat-admin@example.test', 'aidant');
  await db.query('UPDATE app_ai_settings SET enabled = TRUE WHERE id = 1');
  assert.equal((await request('/api/assistant/message', { body: { message: 'Bonjour' } })).status, 401);
  assert.equal((await request('/api/assistant/message', { user: aidant, body: { message: 'Bonjour' } })).status, 402);
  const disabled = await request('/api/assistant/message', { user: senior, body: { message: 'Bonjour' } });
  assert.equal(disabled.status, 402);
  const before = await request('/api/assistant/conversation', { user: senior });
  assert.equal(before.status, 402);
  assert.equal((await request('/api/assistant/handoff', { user: senior, body: {} })).status, 402);

  await db.query("UPDATE app_users SET premium_status = 'active', premium_until = NULL WHERE id = $1", [senior.user.id]);
  senior.user.premiumStatus = 'active';
  senior.user.premiumUntil = null;
  senior.user.isPremium = true;
  const noConsent = await request('/api/assistant/message', { user: senior, body: { message: 'Bonjour' } });
  assert.equal(noConsent.status, 403);
  const profile = await request('/api/assistant/profile', {
    user: senior,
    method: 'PATCH',
    body: { enabled: true, consent: true, language: 'fr', customInstructions: 'Réponds brièvement.' }
  });
  assert.equal(profile.status, 200);
  assert.equal(profile.data.enabled, true);
  assert.equal(profile.data.consented, true);
  assert.equal(profile.data.generativeChatAvailable, false);
  const context = await request('/api/assistant/context/today', { user: senior });
  assert.equal(context.status, 200);
  assert.match(context.data.text, /Aujourd’hui/);
  assert.match(context.data.text, /Aucun rendez-vous|rendez-vous/i);
  const rows = await db.query('SELECT id FROM app_ai_conversations WHERE user_id = $1', [senior.user.id]);
  assert.equal(rows.rows.length, 0);

  assert.equal((await request('/api/assistant/handoff', { user: senior, body: {} })).status, 200);
  const handoffs = await request('/api/admin/assistant/handoffs', { user: admin, admin: true });
  const handoff = handoffs.data.handoffs.find(item => item.seniorName === senior.user.name);
  assert.ok(handoff);
  assert.equal((await request(`/api/admin/assistant/handoffs/${handoff.id}/reply`, {
    user: admin, admin: true, body: { message: 'Nous sommes là.' }
  })).status, 200);
  const after = await request('/api/assistant/conversation', { user: senior });
  assert.equal(after.data.assistantEnabled, false);
  assert.equal(after.data.generativeChatAvailable, false);
  assert.equal(after.data.personalConsent, true);
  assert.ok(after.data.messages.some(message => message.role === 'team' && message.content === 'Nous sommes là.'));
  const originalFetch = global.fetch, oldKey = process.env.OPENAI_API_KEY;
  let modelRequests = 0;
  global.fetch = async (url, options) => {
    if (url === 'https://api.openai.com/v1/responses') {
      modelRequests++;
      return new Response(JSON.stringify({ output_text: 'Réponse de test.' }), { status: 200 });
    }
    return originalFetch(url, options);
  };
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    const blocked = await request('/api/assistant/message', { user: senior, body: { message: 'Encore' } });
    assert.equal(blocked.status, 503);
    assert.match(blocked.data.error, /chat génératif.*désactivé/);
    assert.equal(modelRequests, 0);
  } finally {
    global.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  }
  const retained = await request('/api/assistant/conversation', { user: senior });
  assert.deepEqual(retained.data.messages, after.data.messages);
  const withdrawn = await request('/api/assistant/profile', {
    user: senior,
    method: 'PATCH',
    body: { enabled: false, consent: false, language: 'fr', customInstructions: 'Préférence à supprimer' }
  });
  assert.equal(withdrawn.status, 200);
  assert.equal(withdrawn.data.enabled, false);
  assert.equal(withdrawn.data.consented, false);
  assert.equal(withdrawn.data.customInstructions, '');
});

test('security alerts create private automatic messages only for active caregiver contacts', async () => {
  const senior = await register('safety-senior@example.test', 'senior');
  const recipient = await register('safety-recipient@example.test', 'aidant');
  const inactive = await register('safety-inactive@example.test', 'aidant');
  const outsider = await register('safety-outsider@example.test', 'aidant');
  for (const contact of [recipient, inactive]) {
    await db.query('INSERT INTO app_user_contacts (id, user_id, contact_user_id) VALUES ($1, $2, $3)',
      [randomUUID(), senior.user.id, contact.user.id]);
  }
  await db.query('UPDATE app_users SET is_active = FALSE WHERE id = $1', [inactive.user.id]);
  const id = randomUUID();
  await db.query(
    `INSERT INTO app_wellbeing_checkins (id, user_id, checkin_date, response, assistant_reply, safety_concern, safety_check_status)
     VALUES ($1, $2, CURRENT_DATE, 'Texte privé', 'Réponse privée', TRUE, 'awaiting_response')`,
    [id, senior.user.id]
  );
  assert.equal((await request(`/api/wellbeing/check-in/${id}/safety-response`, {
    user: senior, body: { response: 'no_response' }
  })).status, 409);
  assert.equal((await db.query('SELECT safety_check_status FROM app_wellbeing_checkins WHERE id = $1', [id]))
    .rows[0].safety_check_status, 'awaiting_response');
  assert.deepEqual((await request('/api/messages/safety-alerts', { user: recipient })).data.messages, []);
  await db.query(
    `UPDATE app_wellbeing_checkins
     SET created_at = CURRENT_TIMESTAMP - INTERVAL '61 seconds'
     WHERE id = $1`,
    [id]
  );
  await db.exec(
    `ALTER TABLE app_safety_messages
     ADD CONSTRAINT test_safety_alert_failure
     CHECK (body <> 'Le senior n’a pas répondu à la question de sécurité après sa vérification de bien-être. Veuillez essayer de le joindre. L’application n’a pas appelé les secours et ne peut pas vérifier son état.')`
  );
  try {
    const failed = await request(`/api/wellbeing/check-in/${id}/safety-response`, {
      user: senior, body: { response: 'no_response' }
    });
    assert.equal(failed.status, 500);
    assert.equal((await db.query('SELECT safety_check_status FROM app_wellbeing_checkins WHERE id = $1', [id]))
      .rows[0].safety_check_status, 'awaiting_response');
    assert.equal((await db.query(
      `SELECT count(*)::int AS count FROM app_notifications
       WHERE user_id = $1 AND notification_type = 'wellbeing_safety_check'`,
      [recipient.user.id]
    )).rows[0].count, 0);
  } finally {
    await db.exec('ALTER TABLE app_safety_messages DROP CONSTRAINT test_safety_alert_failure');
  }
  const response = await request(`/api/wellbeing/check-in/${id}/safety-response`, {
    user: senior, body: { response: 'no_response' }
  });
  assert.equal(response.status, 200);
  assert.equal(response.data.notifiedAidants, 1);
  const retried = await request(`/api/wellbeing/check-in/${id}/safety-response`, {
    user: senior, body: { response: 'no_response' }
  });
  assert.equal(retried.status, 200);
  assert.deepEqual(retried.data, { safetyCheckStatus: 'no_response', notifiedAidants: 1 });
  assert.equal((await request(`/api/wellbeing/check-in/${id}/safety-response`, {
    user: senior, body: { response: 'safe' }
  })).status, 409);
  const messages = await request('/api/messages/safety-alerts', { user: recipient });
  assert.equal(messages.status, 200);
  assert.equal(messages.data.messages.length, 1);
  assert.match(messages.data.messages[0].body, /n’a pas répondu/);
  assert.doesNotMatch(messages.data.messages[0].body, /Texte privé|Réponse privée/);
  const notifications = await request('/api/notifications', { user: recipient });
  const alert = notifications.data.notifications.find(item => item.type === 'wellbeing_safety_check');
  assert.equal(alert.safetyMessageId, messages.data.messages[0].id);
  const delivery = await db.query(
    "SELECT channel FROM app_notification_deliveries WHERE notification_id = $1 AND channel = 'push'", [alert.id]
  );
  assert.equal(delivery.rows.length, 1);
  const opened = await request(`/api/notifications/open/${alert.id}`, { user: recipient });
  assert.equal(opened.data.safetyMessageId, messages.data.messages[0].id);
  assert.equal((await request(`/api/notifications/open/${alert.id}`, { user: outsider })).status, 404);
  assert.deepEqual((await request('/api/messages/safety-alerts', { user: outsider })).data.messages, []);
  assert.equal((await request(`/api/messages/${senior.user.id}`, { user: recipient })).status, 403);
  assert.equal((await request('/api/emergency-alert', {
    user: senior, body: { number: '112', confirmationMethod: 'click', confirmed: true }
  })).status, 201);
  const withEmergency = (await request('/api/messages/safety-alerts', { user: recipient })).data.messages;
  assert.equal(withEmergency.length, 2);
  assert.match(withEmergency.find(item => item.body.includes('appel au 112')).body, /\(heure de Paris\)/);
  await db.query("UPDATE app_wellbeing_checkins SET safety_check_status = 'needs_help' WHERE id = $1", [id]);
  assert.equal((await request(`/api/wellbeing/check-in/${id}/emergency-alert`, {
    user: senior, body: { number: '18', confirmationMethod: 'click', confirmed: true }
  })).status, 201);
  const emergencyRetry = await request(`/api/wellbeing/check-in/${id}/emergency-alert`, {
    user: senior, body: { number: '18', confirmationMethod: 'click', confirmed: true }
  });
  assert.equal(emergencyRetry.status, 200);
  assert.deepEqual(emergencyRetry.data, { notificationsQueued: 1 });
  assert.equal((await request(`/api/wellbeing/check-in/${id}/emergency-alert`, {
    user: senior, body: { number: '112', confirmationMethod: 'click', confirmed: true }
  })).status, 409);
  const checkinEmergency = (await request('/api/messages/safety-alerts', { user: recipient })).data.messages;
  assert.equal(checkinEmergency.length, 3);
  assert.match(checkinEmergency.find(item => item.body.includes('appel au 18')).body, /\(heure de Paris\)/);
  const deliveryCount = (await db.query('SELECT count(*)::int AS count FROM app_notification_deliveries WHERE notification_id = $1', [alert.id])).rows[0].count;
  const safetyPath = `/api/messages/safety-alerts/${messages.data.messages[0].id}`;
  assert.equal((await request(safetyPath, { user: recipient, method: 'DELETE' })).status, 404);
  assert.equal((await request(`${safetyPath}/read`, { user: outsider, method: 'PATCH' })).status, 404);
  assert.equal((await request(`${safetyPath}/read`, { user: recipient, method: 'PATCH' })).status, 200);
  assert.equal((await request('/api/messages/safety-alerts', { user: recipient })).data.messages
    .find(item => item.id === messages.data.messages[0].id).read, true);
  assert.equal((await request(safetyPath, { user: outsider, method: 'DELETE' })).status, 404);
  assert.equal((await request(safetyPath, { user: recipient, method: 'DELETE' })).status, 200);
  assert.equal((await request('/api/messages/safety-alerts', { user: recipient })).data.messages.length, 2);
  assert.equal((await request('/api/notifications', { user: recipient })).data.notifications
    .find(item => item.id === alert.id).safetyMessageId, null);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM app_notification_deliveries WHERE notification_id = $1', [alert.id])).rows[0].count, deliveryCount);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM app_safety_messages WHERE id = $1', [messages.data.messages[0].id])).rows[0].count, 1);
  await db.query(`UPDATE app_safety_messages SET created_at = CURRENT_TIMESTAMP - INTERVAL '31 days'
                  WHERE recipient_id = $1`, [recipient.user.id]);
  assert.deepEqual((await request('/api/messages/safety-alerts', { user: recipient })).data.messages, []);
});

test('a caregiver can mark and hide a safety message without hiding another recipient’s copy',
  { skip: !browserPath, timeout: 60000 }, async t => {
    const senior = await register('safety-ui-senior@example.test', 'senior');
    const aidant = await register('safety-ui-aidant@example.test', 'aidant');
    const other = await register('safety-ui-other@example.test', 'aidant');
    for (const recipient of [aidant, other]) {
      await db.query(`INSERT INTO app_safety_messages (id, senior_user_id, recipient_id, body)
        VALUES ($1, $2, $3, $4)`, [randomUUID(), senior.user.id, recipient.user.id, 'Message de sécurité']);
    }
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.fill('#auth-email', aidant.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.querySelector('#screen-aidant.active')", 30000);
    await page.evaluate("switchScreen('messages'); document.getElementById('safety-messages-details').open = true");
    await page.wait("document.querySelector('#safety-messages-aidant button')?.textContent === 'Marquer comme lu'");
    await page.evaluate("document.querySelector('#safety-messages-aidant button').click()");
    await page.wait("document.querySelector('#safety-messages-aidant button')?.textContent === 'Effacer ce message'");
    await page.evaluate("window.confirm = () => true; document.querySelector('#safety-messages-aidant button').click()");
    await page.wait("document.getElementById('safety-messages-aidant').textContent.includes('Aucun message de sécurité')");
    assert.equal((await request('/api/messages/safety-alerts', { user: aidant })).data.messages.length, 0);
    assert.equal((await request('/api/messages/safety-alerts', { user: other })).data.messages.length, 1);
  });

test('administrators provision all email account roles without accepting terms or granting private access', async () => {
  const admin = await register('provision-admin@example.test', 'aidant');
  const other = await register('provision-other@example.test', 'aidant');
  const create = '/api/admin/accounts';
  const fields = { firstName: 'Camille', lastName: 'Exemple', email: 'new-provision@example.test',
    role: 'senior', confirmed: true };
  assert.equal((await request(create, { user: other, admin: true, body: fields })).status, 403);
  assert.equal((await request(create, { user: admin, body: fields })).status, 403);
  assert.equal((await request(create, { user: admin, admin: true, body: { ...fields, confirmed: false } })).status, 400);
  assert.equal((await request(create, { user: admin, admin: true, body: { ...fields, role: 'staff' } })).status, 400);
  emailConfigured = false;
  assert.equal((await request(create, { user: admin, admin: true, body: fields })).status, 503);
  emailConfigured = true;

  for (const role of ['senior', 'aidant', 'pro', 'establishment']) {
    const email = `admin-provision-${role}@example.test`;
    const created = await request(create, { user: admin, admin: true, body: { ...fields, email, role } });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.activationEmailSent, true);
    assert.equal(sentAdministrativeActivations.at(-1).email, email);
    const token = new URL(sentAdministrativeActivations.at(-1).url).hash.slice(1);
    const row = (await db.query('SELECT terms_accepted_at, created_by_admin, verification_status FROM app_users WHERE id = $1', [created.data.id])).rows[0];
    assert.equal(row.terms_accepted_at, null);
    assert.equal(row.created_by_admin, admin.user.id);
    assert.equal(row.verification_status, role === 'pro' ? 'pending' : 'approved');
    assert.equal((await request(create, { user: admin, admin: true, body: { ...fields, email, role } })).status, 409);

    assert.equal((await request('/api/auth/login', { body: { email, password: 'mot-personnel-456' } })).status, 401);
    const activate = '/api/auth/password-reset/confirm';
    const body = { token, password: 'mot-personnel-456', acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION };
    assert.equal((await request(activate, { body: { ...body, acceptedTerms: false } })).status, 400);
    assert.equal((await request(activate, { body: { ...body, acceptedTermsVersion: 'obsolete' } })).status, 400);
    assert.equal((await request(activate, { body })).status, 200);
    assert.equal((await request(activate, { body })).status, 400);
    const login = await request('/api/auth/login', { body: { email, password: body.password } });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.passwordChangeRequired, false);
    const accepted = (await db.query('SELECT terms_accepted_at FROM app_users WHERE id = $1', [created.data.id])).rows[0];
    assert.ok(accepted.terms_accepted_at);
  }
  failAdministrativeActivation = true;
  const failedDelivery = await request(create, { user: admin, admin: true, body: { ...fields, email: 'delivery-failure@example.test' } });
  failAdministrativeActivation = false;
  assert.equal(failedDelivery.status, 201);
  assert.equal(failedDelivery.data.activationEmailSent, false);
});

test('administrators can manage accounts beyond the former 500-account limit', async () => {
  const admin = await register('overview-admin@example.test', 'aidant');
  const prefix = randomUUID();
  const { rows } = await db.query(
    `WITH profiles AS (
       INSERT INTO senior_profiles (id, name)
       SELECT gen_random_uuid(), $1 || '-' || number FROM generate_series(1, 501) number
       RETURNING id, name
     )
     INSERT INTO app_users (id, senior_id, name, email, role, password_salt, password_hash, created_at)
     SELECT gen_random_uuid(), profiles.id, profiles.name, profiles.name || '@example.test', 'senior',
            admin.password_salt, admin.password_hash, CURRENT_TIMESTAMP
     FROM profiles CROSS JOIN app_users admin WHERE admin.id = $2
     RETURNING id, senior_id`,
    [prefix, admin.user.id]
  );
  try {
    const result = await request('/api/admin/overview', { user: admin, admin: true });
    assert.equal(result.status, 200);
    const listed = new Set(result.data.accounts.map(account => account.id));
    assert.ok(rows.every(row => listed.has(row.id)));
    assert.ok(listed.has(admin.user.id));
  } finally {
    await db.query('DELETE FROM app_users WHERE id = ANY($1::uuid[])', [rows.map(row => row.id)]);
    await db.query('DELETE FROM senior_profiles WHERE id = ANY($1::uuid[])', [rows.map(row => row.senior_id)]);
  }
});

test('administrators invite registration and initiate a traceable closure without accessing private data', async () => {
  const admin = await register('closure-admin@example.test', 'senior');
  const target = await register('admin-closure-target@example.test', 'senior');
  const other = await register('admin-closure-other@example.test', 'aidant');
  const invite = '/api/admin/account-invitations';
  assert.equal((await request(invite, { user: other, admin: true, body: { email: 'new@example.test' } })).status, 403);
  assert.equal((await request(invite, { user: admin, body: { email: 'new@example.test' } })).status, 403);
  assert.equal((await request(invite, { user: admin, admin: true, body: { email: 'bad' } })).status, 400);
  emailConfigured = false;
  assert.equal((await request(invite, { user: admin, admin: true, body: { email: 'new@example.test' } })).status, 503);
  emailConfigured = true;
  failRegistrationInvitation = true;
  assert.equal((await request(invite, { user: admin, admin: true, body: { email: 'new@example.test' } })).status, 500);
  failRegistrationInvitation = false;
  assert.equal((await request(invite, { user: admin, admin: true, body: { email: 'new@example.test' } })).status, 202);
  assert.equal(sentRegistrationInvitations.at(-1).email, 'new@example.test');
  assert.equal((await db.query("SELECT id FROM app_users WHERE email = 'new@example.test'")).rows.length, 0);

  const path = `/api/admin/accounts/${target.user.id}/closure`;
  const body = { confirmed: true, reason: 'Traitement administratif documenté' };
  assert.equal((await request(path, { user: other, admin: true, body })).status, 403);
  assert.equal((await request(path, { user: admin, admin: true, body: { ...body, confirmed: false } })).status, 400);
  assert.equal((await request(`/api/admin/accounts/${admin.user.id}/closure`, { user: admin, admin: true, body })).status, 409);
  assert.equal((await request(path, { user: admin, admin: true, body })).status, 201);
  assert.equal((await request('/api/auth/me', { user: target })).status, 401);
  const row = (await db.query('SELECT initiated_by, initiation_reason FROM app_account_closure_requests WHERE user_id = $1', [target.user.id])).rows[0];
  assert.equal(row.initiated_by, admin.user.id);
  assert.equal(row.initiation_reason, body.reason);
  assert.equal((await request(path, { user: admin, admin: true, body })).status, 409);
  assert.equal((await request(`/api/admin/accounts/${target.user.id}`, { user: admin, admin: true, method: 'PATCH', body: { active: true } })).status, 409);
});

test('administrators invite establishments and create new associated accounts without granting journal access', async () => {
  const admin = await register('account-manager-admin@example.test', 'senior');
  const owner = await register('access-company@example.test', 'establishment');
  const outsider = await register('access-outsider@example.test', 'aidant');
  const invite = '/api/admin/account-invitations';
  assert.equal((await request(invite, { user: admin, admin: true, body: { email: 'business@example.test', role: 'senior' } })).status, 400);
  assert.equal((await request(invite, { user: admin, admin: true, body: { email: 'business@example.test', role: 'establishment' } })).status, 202);
  assert.equal(sentRegistrationInvitations.at(-1).role, 'establishment');
  assert.match(sentRegistrationInvitations.at(-1).url, /\/app-mobile\.html#inscription$/);
  const path = `/api/admin/establishments/${owner.user.id}/accounts`;
  const body = { role: 'senior', confirmed: true, firstName: 'Camille', lastName: 'Test',
    birthDate: '1940-05-01', password: 'mot-provisoire-123' };
  assert.equal((await request(path, { user: outsider, admin: true, body })).status, 403);
  assert.equal((await request(path, { user: admin, body })).status, 403);
  assert.equal((await request(path, { user: admin, admin: true, body: { ...body, confirmed: false } })).status, 400);
  assert.equal((await request(path, { user: admin, admin: true, body: { ...body, role: 'aidant' } })).status, 400);
  assert.equal((await request(path, { user: admin, admin: true, body })).status, 403);
  assert.equal((await request(`/api/admin/establishments/${owner.user.id}/subscription`, {
    user: admin, admin: true, method: 'PATCH', body: { active: true }
  })).status, 200);
  const resident = await request(path, { user: admin, admin: true, body });
  assert.equal(resident.status, 201);
  assert.match(resident.data.identifier, /^[0-9a-f]{24}$/);
  const staff = await request(path, { user: admin, admin: true, body: { ...body, role: 'staff' } });
  assert.equal(staff.status, 201);
  assert.equal((await db.query('SELECT * FROM establishment_care_consent WHERE resident_user_id = $1', [resident.data.id])).rows.length, 0);
  assert.equal((await request('/api/establishment/residents', { user: owner })).data.residents[0].id, resident.data.id);
  assert.equal((await request('/api/establishment/staff', { user: owner })).data.staff[0].id, staff.data.id);
  const login = await request('/api/auth/resident-login', { body: { ...body, identifier: resident.data.identifier } });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.passwordChangeRequired, true);
  assert.equal((await request('/api/care/entries', { user: login.data })).status, 403);
});

test('establishment registration documents are private, replaceable and removed at closure', async () => {
  const admin = await register('establishment-doc-admin@example.test', 'senior');
  const owner = await register('document-establishment@example.test', 'establishment');
  const other = await register('document-other@example.test', 'establishment');
  const senior = await register('document-senior@example.test', 'senior');
  const readonly = await register('establishment-doc-read@example.test', 'senior');
  const url = '/api/establishment/registration-document';
  const adminUrl = `/api/admin/establishments/${owner.user.id}/registration-document`;
  const put = async (user, country, content, type = 'application/pdf', fileName) => fetch(
    `${baseUrl}${url}?country=${encodeURIComponent(country)}`, {
      method: 'PUT', headers: { Authorization: `Bearer ${user.token}`, 'Content-Type': type,
        ...(fileName !== undefined ? { 'X-Document-Name': encodeURIComponent(fileName) } : {}) }, body: content
    });
  const pdf = Buffer.from('%PDF-1.4\njustificatif');
  assert.equal((await put(owner, '', pdf)).status, 400);
  assert.equal((await put(owner, 'France', Buffer.from('not a pdf'))).status, 400);
  assert.equal((await put(owner, 'France', pdf, 'text/plain')).status, 400);
  assert.equal((await put(senior, 'France', pdf)).status, 403);
  assert.equal((await put(owner, 'Belgique', pdf, 'application/pdf', '../document.pdf')).status, 400);
  assert.equal((await put(owner, 'Belgique', pdf, 'application/pdf', 'a'.repeat(256))).status, 400);
  assert.equal((await put(owner, 'Belgique', pdf, 'application/pdf', 'registre-équipe.pdf')).status, 200);
  assert.equal((await request(url, { user: owner })).data.document.country, 'Belgique');
  const metadata = (await request(url, { user: owner })).data.document;
  assert.equal(metadata.file_name, 'registre-équipe.pdf');
  assert.equal(metadata.verification_status, 'pending');
  assert.equal(metadata.verified_at, null);
  assert.equal(metadata.verified_by, undefined);
  assert.ok(Number.isFinite(Date.parse(metadata.uploaded_at)));
  assert.equal((await request(url, { user: other })).data.document, null);
  assert.equal((await request(url, { user: senior })).status, 403);
  assert.equal((await fetch(`${baseUrl}${adminUrl}`, { headers: { Authorization: `Bearer ${senior.token}`, 'X-Admin-Access-Code': adminCode } })).status, 403);
  assert.equal((await fetch(`${baseUrl}${adminUrl}`, { headers: { Authorization: `Bearer ${readonly.token}`, 'X-Admin-Access-Code': adminCode } })).status, 403);
  assert.equal((await fetch(`${baseUrl}${adminUrl}`, { headers: { Authorization: `Bearer ${admin.token}` } })).status, 403);
  const downloaded = await fetch(`${baseUrl}${adminUrl}`, { headers: { Authorization: `Bearer ${admin.token}`, 'X-Admin-Access-Code': adminCode } });
  assert.equal(downloaded.status, 200);
  assert.match(downloaded.headers.get('cache-control'), /no-store/);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), pdf);
  const list = () => request('/api/admin/establishments', { user: admin, admin: true });
  const first = (await list()).data.establishments.find(item => item.id === owner.user.id);
  assert.equal(first.registration_country, 'Belgique');
  assert.equal(first.active, false);
  assert.equal(first.registration_document_name, 'registre-équipe.pdf');
  const verificationUrl = `${adminUrl}/verification`;
  const verification = { revision: first.registration_document_revision, status: 'approved', confirmed: true };
  for (const body of [{ ...verification, confirmed: false }, { ...verification, status: 'pending' }, { ...verification, revision: 'invalid' }]) {
    assert.equal((await request(verificationUrl, { user: admin, admin: true, method: 'PATCH', body })).status, 400);
  }
  for (const user of [owner, other, readonly]) {
    assert.equal((await request(verificationUrl, { user, admin: true, method: 'PATCH', body: verification })).status, 403);
  }
  const verified = await request(verificationUrl, { user: admin, admin: true, method: 'PATCH', body: verification });
  assert.equal(verified.status, 200);
  const approved = (await request(url, { user: owner })).data.document;
  assert.equal(approved.verification_status, 'approved');
  assert.ok(Number.isFinite(Date.parse(approved.verified_at)));
  assert.equal((await db.query('SELECT verified_by FROM establishment_registration_documents WHERE user_id = $1', [owner.user.id])).rows[0].verified_by, admin.user.id);
  assert.equal((await list()).data.establishments.find(item => item.id === owner.user.id).active, false);
  assert.equal((await put(owner, 'France', pdf)).status, 200);
  const second = (await list()).data.establishments.find(item => item.id === owner.user.id);
  assert.equal(second.registration_document_name, null);
  assert.equal(second.registration_document_verification_status, 'pending');
  assert.equal(second.registration_document_verified_at, null);
  assert.notEqual(first.registration_document_revision, second.registration_document_revision);
  assert.equal((await request(verificationUrl, { user: admin, admin: true, method: 'PATCH', body: verification })).status, 409);
  assert.equal((await request(verificationUrl, { user: admin, admin: true, method: 'PATCH',
    body: { ...verification, revision: second.registration_document_revision, status: 'rejected' } })).status, 200);
  assert.equal((await request(url, { user: owner })).data.document.verification_status, 'rejected');
  assert.equal((await request(adminUrl, { user: admin, admin: true, method: 'DELETE', body: { revision: first.registration_document_revision } })).status, 409);
  assert.equal((await request(adminUrl, { user: admin, admin: true, method: 'DELETE', body: { revision: second.registration_document_revision } })).status, 200);
  assert.equal((await request(url, { user: owner })).data.document, null);
  assert.equal((await put(owner, 'France', pdf)).status, 200);
  assert.equal((await request('/api/account/closure-request', { user: owner, body: { password: 'a-test-password-123' } })).status, 200);
  assert.equal((await db.query('SELECT * FROM establishment_registration_documents WHERE user_id = $1', [owner.user.id])).rows.length, 0);
});

test('establishment profiles stay private and require manual subscription activation to edit', async () => {
  const admin = await register('establishment-admin@example.test', 'senior');
  const establishment = await register('establishment@example.test', 'establishment');
  const other = await register('other-establishment@example.test', 'establishment');
  const senior = await register('private-profile-senior@example.test', 'senior');
  const profile = {
    name: 'Résidence des Lilas', description: 'Présentation', address: '1 rue du Parc',
    phone: '0123456789', email: 'contact@example.test', tablet_interest: 'rental', tablet_quantity: 2
  };
  assert.equal((await request('/api/establishment', { user: establishment })).data.active, false);
  assert.equal((await request('/api/establishment', { user: establishment, method: 'PUT', body: profile })).status, 403);
  const person = { category: 'resident', name: 'Personne test', phone: '0123456789', email: 'personne@example.test' };
  assert.equal((await request('/api/establishment/contacts', { user: establishment, body: person })).status, 403);
  assert.equal((await request('/api/admin/establishments', { user: senior, admin: true })).status, 403);
  assert.equal((await request('/api/admin/establishments', { user: admin })).status, 403);
  assert.equal((await request('/api/notifications', { user: establishment })).status, 403);
  assert.equal((await request('/api/contacts', { user: senior, body: { email: 'establishment@example.test' } })).status, 404);
  assert.equal((await request('/api/contacts', { user: senior, body: { contactUserId: establishment.user.id } })).status, 404);
  const endpoint = `/api/admin/establishments/${establishment.user.id}`;
  assert.equal((await request(`${endpoint}/users`, { user: admin, admin: true, method: 'PATCH', body: { count: 25 } })).status, 200);
  assert.equal((await request(`${endpoint}/users`, { user: admin, admin: true, method: 'PATCH', body: { count: 0 } })).status, 400);
  assert.equal((await request(`${endpoint}/subscription`, { user: admin, admin: true, method: 'PATCH', body: { active: true } })).status, 200);
  assert.equal((await request('/api/establishment', { user: establishment, method: 'PUT', body: profile })).status, 200);
  const created = await request('/api/establishment/contacts', { user: establishment, body: person });
  assert.equal(created.status, 201);
  const contactPath = `/api/establishment/contacts/${created.data.id}`;
  assert.equal((await request(`/api/admin/establishments/${other.user.id}/subscription`, {
    user: admin, admin: true, method: 'PATCH', body: { active: true }
  })).status, 200);
  assert.equal((await request('/api/establishment/contacts', { user: other })).data.contacts.length, 0);
  assert.equal((await request('/api/establishment/contacts', { user: senior })).status, 403);
  assert.equal((await request(contactPath, { user: other, method: 'PUT', body: person })).status, 404);
  assert.equal((await request(contactPath, { user: establishment, method: 'PUT', body: { ...person, category: 'caregiver' } })).status, 200);
  assert.equal((await request('/api/establishment/contacts', { user: establishment })).data.contacts[0].category, 'caregiver');
  const worker = await request('/api/establishment/contacts', {
    user: establishment, body: { category: 'intervenant', name: 'Visiteur', phone: '', email: '' }
  });
  assert.equal(worker.status, 201);
  assert.equal((await request('/api/establishment/contacts', { user: establishment })).data.contacts.some(contact => contact.category === 'intervenant'), true);
  assert.equal((await request('/api/establishment', { user: other })).data.profile, null);
  assert.deepEqual((await request('/api/establishment', { user: establishment })).data.profile, profile);
  assert.equal((await request('/api/admin/establishments', { user: admin, admin: true })).data.establishments
    .find(item => item.id === establishment.user.id).user_count, 25);
  assert.equal((await request(`${endpoint}/subscription`, { user: admin, admin: true, method: 'PATCH', body: { active: false } })).status, 200);
  assert.equal((await request('/api/establishment', { user: establishment })).data.profile.name, profile.name);
  assert.equal((await request('/api/establishment', { user: establishment, method: 'PUT', body: profile })).status, 403);
  assert.equal((await request('/api/establishment/contacts', { user: establishment })).data.contacts.length, 2);
  assert.equal((await request(contactPath, { user: establishment, method: 'DELETE' })).status, 404);
  const closed = await request('/api/account/closure-request', {
    user: establishment, body: { password: 'a-test-password-123' }
  });
  assert.equal(closed.status, 200);
  assert.equal((await request('/api/establishment', { user: establishment })).status, 401);
  assert.equal((await db.query('SELECT * FROM establishment_profiles WHERE user_id = $1', [establishment.user.id])).rows.length, 0);
  assert.equal((await db.query('SELECT * FROM establishment_contacts WHERE user_id = $1', [establishment.user.id])).rows.length, 0);
});

test('director-created resident signs in without email and must change the temporary password', async () => {
  const admin = await register('establishment-admin-2@example.test', 'senior');
  const director = await register('resident-owner@example.test', 'establishment');
  const other = await register('resident-other@example.test', 'establishment');
  for (const owner of [director, other]) {
    assert.equal((await request(`/api/admin/establishments/${owner.user.id}/subscription`, {
      user: admin, admin: true, method: 'PATCH', body: { active: true }
    })).status, 200);
  }
  const details = { firstName: 'Camille', lastName: 'Exemple', birthDate: '1940-05-01', password: 'mot-provisoire-123' };
  const created = await request('/api/establishment/residents', { user: director, body: details });
  assert.equal(created.status, 201);
  assert.match(created.data.identifier, /^[0-9a-f]{24}$/);
  assert.equal((await request('/api/establishment/residents', { user: other })).data.residents.length, 0);
  assert.equal((await request('/api/establishment/residents', { user: director })).data.residents[0].active, true);
  const reset = `/api/establishment/residents/${created.data.id}/reset-password`;
  assert.equal((await request(reset, { user: other, body: { password: 'autre-provisoire-123' } })).status, 404);
  const credentials = { ...details, identifier: created.data.identifier };
  assert.equal((await request('/api/auth/resident-login', { body: { ...credentials, birthDate: '1941-05-01' } })).status, 401);
  const login = await request('/api/auth/resident-login', { body: credentials });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.email, null);
  assert.equal(login.data.user.passwordChangeRequired, true);
  const resident = login.data;
  assert.equal((await request('/api/logs/all', { user: resident })).status, 403);
  assert.equal((await request('/api/auth/change-resident-password', {
    user: resident, body: { currentPassword: details.password, newPassword: 'nouveau-mot-de-passe-123' }
  })).status, 400);
  const changed = await request('/api/auth/change-resident-password', {
    user: resident, body: { currentPassword: details.password, newPassword: 'nouveau-mot-de-passe-123',
      acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION }
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.user.passwordChangeRequired, false);
  assert.equal((await request('/api/auth/me', { user: resident })).status, 401);
  assert.equal((await request('/api/auth/me', { user: changed.data })).status, 200);
  assert.equal((await request(reset, { user: director, body: { password: 'second-provisoire-123' } })).status, 200);
  assert.equal((await request('/api/auth/me', { user: changed.data })).status, 401);
  const relogin = await request('/api/auth/resident-login', { body: { ...credentials, password: 'second-provisoire-123' } });
  assert.equal(relogin.status, 200);
  assert.equal(relogin.data.user.passwordChangeRequired, true);
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal((await request('/api/auth/resident-login', { body: { ...credentials, password: 'incorrect-password' } })).status, 401);
  }
  assert.equal((await request('/api/auth/resident-login', { body: { ...credentials, password: 'second-provisoire-123' } })).status, 401);
  await db.query("UPDATE establishment_resident_accounts SET locked_until = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE resident_user_id = $1", [created.data.id]);
  assert.equal((await request('/api/auth/resident-login', { body: { ...credentials, password: 'second-provisoire-123' } })).status, 200);

  const statusPath = `/api/establishment/residents/${created.data.id}/status`;
  failAccountAuditInsert = true;
  try {
    assert.equal((await request(statusPath, { user: director, method: 'PATCH', body: { active: false } })).status, 500);
    assert.equal((await db.query('SELECT is_active FROM app_users WHERE id = $1', [created.data.id])).rows[0].is_active, true);
  } finally {
    failAccountAuditInsert = false;
  }
  const invalidStatus = await request(statusPath, { user: director, method: 'PATCH', body: { active: 'false' } });
  assert.equal(invalidStatus.status, 400, JSON.stringify(invalidStatus.data));
  assert.equal((await request(statusPath, { user: other, method: 'PATCH', body: { active: false } })).status, 404);
  assert.equal((await request('/api/establishment/residents/not-a-uuid/status', {
    user: director, method: 'PATCH', body: { active: false }
  })).status, 403);
  const suspended = await request(statusPath, { user: director, method: 'PATCH', body: { active: false } });
  assert.equal(suspended.status, 200);
  assert.equal(suspended.data.active, false);
  assert.equal((await request('/api/establishment/residents', { user: director })).data.residents[0].active, false);
  assert.equal((await request('/api/auth/me', { user: relogin.data })).status, 401);
  assert.equal((await db.query('SELECT is_active FROM app_users WHERE id = $1', [created.data.id])).rows[0].is_active, false);
  assert.equal((await db.query('SELECT token_hash FROM app_sessions WHERE user_id = $1', [created.data.id])).rows.length, 0);
  assert.equal((await request('/api/auth/resident-login', {
    body: { ...credentials, password: 'second-provisoire-123' }
  })).status, 401);
  const reactivated = await request(statusPath, { user: director, method: 'PATCH', body: { active: true } });
  assert.equal(reactivated.status, 200);
  assert.equal(reactivated.data.active, true);
  assert.equal((await request('/api/establishment/residents', { user: director })).data.residents[0].active, true);
  assert.equal((await request('/api/auth/me', { user: relogin.data })).status, 401);
  assert.equal((await request('/api/auth/resident-login', {
    body: { ...credentials, password: 'second-provisoire-123' }
  })).status, 200);
  const audit = await request('/api/establishment/account-audit', { user: director });
  assert.equal(audit.status, 200, JSON.stringify(audit.data));
  assert.deepEqual(audit.data.events.map(event => event.action), ['reactivate', 'suspend', 'reset_password', 'create']);
  assert.ok(audit.data.events.every(event => event.targetName === 'Camille Exemple'));
  assert.ok(!JSON.stringify(audit.data).includes('provisoire'));
  assert.equal((await request('/api/establishment/account-audit', { user: other })).data.events.length, 0);
  assert.equal((await request(`/api/establishment/account-audit?before=${audit.data.events[1].id}`, { user: other })).status, 400);
});

test('establishment access managers are limited to account management', async () => {
  const suffix = randomUUID();
  const admin = await register('access-admin@example.test', 'senior');
  const director = await register(`account-manager-director-${suffix}@example.test`, 'establishment');
  assert.equal((await request(`/api/admin/establishments/${director.user.id}/subscription`, {
    user: admin, admin: true, method: 'PATCH', body: { active: true }
  })).status, 200);

  const managerDetails = {
    firstName: 'Gestionnaire', lastName: 'Accès', birthDate: SAFE_BIRTH_DATE,
    password: 'manager-temporary-password-123'
  };
  const managerCreated = await request('/api/establishment/staff', {
    user: director, body: { ...managerDetails, staffAccessRole: 'access_manager' }
  });
  assert.equal(managerCreated.status, 201, JSON.stringify(managerCreated.data));
  const careCreated = await request('/api/establishment/staff', {
    user: director, body: { ...managerDetails, firstName: 'Soignant' }
  });
  assert.equal(careCreated.status, 201);
  const residentCreated = await request('/api/establishment/residents', {
    user: director, body: { ...managerDetails, firstName: 'Résident', roomNumber: '12A' }
  });
  assert.equal(residentCreated.status, 201);

  const managerLogin = await request('/api/auth/resident-login', {
    body: { ...managerDetails, identifier: managerCreated.data.identifier }
  });
  assert.equal(managerLogin.status, 200);
  assert.equal(managerLogin.data.user.establishmentStaffRole, 'access_manager');
  const managerPassword = 'manager-updated-password-456';
  const managerActivation = await request('/api/auth/change-resident-password', {
    user: managerLogin.data,
    body: {
      currentPassword: managerDetails.password, newPassword: managerPassword,
      acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION
    }
  });
  assert.equal(managerActivation.status, 200);
  const manager = managerActivation.data;

  const residents = await request('/api/establishment/residents', { user: manager });
  assert.equal(residents.status, 200, JSON.stringify(residents.data));
  assert.equal(residents.data.residents[0].roomNumber, undefined);
  assert.equal(residents.data.residents[0].floor, undefined);
  assert.equal(residents.data.residents[0].wing, undefined);
  assert.equal(residents.data.residents[0].careConsent, undefined);
  assert.equal((await request('/api/establishment/staff', { user: manager })).data.staff.length, 2);
  assert.equal((await request('/api/establishment/residents', {
    user: manager, body: { ...managerDetails, firstName: 'Nouvelle' }
  })).status, 201);
  const accountEvents = await request('/api/establishment/account-audit', { user: director });
  assert.equal(accountEvents.status, 200);
  assert.ok(accountEvents.data.events.some(event => event.targetName === 'Nouvelle Accès' && event.actorName === 'Gestionnaire Accès'));
  await db.query(
    `INSERT INTO establishment_account_audit (id, establishment_user_id, target_user_id, actor_user_id, action)
     SELECT gen_random_uuid(), $1, $2, $3, 'reset_password' FROM generate_series(1, 101)`,
    [director.user.id, residentCreated.data.id, manager.user.id]
  );
  const firstPage = await request('/api/establishment/account-audit', { user: director });
  assert.equal(firstPage.data.events.length, 100);
  assert.ok(firstPage.data.nextCursor);
  const secondPage = await request(`/api/establishment/account-audit?before=${firstPage.data.nextCursor}`, { user: director });
  assert.equal(secondPage.status, 200);
  const ids = [...firstPage.data.events, ...secondPage.data.events].map(event => event.id);
  assert.equal(ids.length, new Set(ids).size);
  assert.equal((await request('/api/establishment/staff', {
    user: manager, body: { ...managerDetails, firstName: 'Autre', staffAccessRole: 'access_manager' }
  })).status, 403);

  for (const path of [
    '/api/care/residents',
    '/api/care/entries',
    '/api/messages/inbox',
    '/api/establishment/account-audit',
    '/api/establishment/consent-audit',
    '/api/establishment/announcements/recipients'
  ]) {
    assert.equal((await request(path, { user: manager })).status, 403, path);
  }
  const rolePath = `/api/establishment/staff/${careCreated.data.id}/role`;
  const managerRolePath = `/api/establishment/staff/${managerCreated.data.id}/role`;
  assert.equal((await request(rolePath, {
    user: manager, method: 'PATCH', body: { accessRole: 'access_manager' }
  })).status, 403);

  const statusPath = `/api/establishment/staff/${careCreated.data.id}/status`;
  assert.equal((await request(statusPath, { user: manager, method: 'PATCH', body: { active: false } })).status, 200);
  assert.equal((await request('/api/auth/resident-login', {
    body: { ...managerDetails, firstName: 'Soignant', identifier: careCreated.data.identifier }
  })).status, 401);
  assert.equal((await request(statusPath, { user: manager, method: 'PATCH', body: { active: true } })).status, 200);

  assert.equal((await request(managerRolePath, {
    user: director, method: 'PATCH', body: { accessRole: 'care' }
  })).status, 200);
  assert.equal((await request('/api/auth/me', { user: manager })).status, 401);
  const demotedLogin = await request('/api/auth/resident-login', {
    body: { ...managerDetails, identifier: managerCreated.data.identifier, password: managerPassword }
  });
  assert.equal(demotedLogin.status, 200);
  assert.equal(demotedLogin.data.user.establishmentStaffRole, 'care');
  assert.equal((await request('/api/establishment/residents', { user: demotedLogin.data })).status, 403);
  assert.equal((await request('/api/care/residents', { user: demotedLogin.data })).status, 200);
  assert.equal((await request(`/api/admin/accounts/${manager.user.id}/closure`, {
    user: admin, admin: true, body: { confirmed: true, reason: 'Traitement administratif documenté' }
  })).status, 201);
  assert.equal((await db.query('SELECT id FROM establishment_account_audit WHERE target_user_id = $1 OR actor_user_id = $1', [manager.user.id])).rows.length, 0);
  assert.ok((await db.query(
    `SELECT id FROM establishment_account_audit WHERE establishment_user_id = $1 AND target_user_id = $2 AND actor_user_id IS NULL`,
    [director.user.id, residentCreated.data.id]
  )).rows.length > 0);
});

test('establishment care requires consent and isolates staff, family messages and private notes', async () => {
  const adminLogin = await register('care-admin@example.test', 'senior');
  const owner = await register('care-owner@example.test', 'establishment');
  const outsider = await register('care-other-owner@example.test', 'establishment');
  for (const establishment of [owner, outsider]) {
    assert.equal((await request(`/api/admin/establishments/${establishment.user.id}/subscription`, {
      user: adminLogin, admin: true, method: 'PATCH', body: { active: true }
    })).status, 200);
  }
  const residentDetails = { firstName: 'Resident', lastName: 'Test', birthDate: '1945-01-02', password: 'temporary-password-123',
    roomNumber: ' 12B ', floor: ' 2 ', wing: ' Est ' };
  const staffDetails = { firstName: 'Staff', lastName: 'Test', birthDate: '1980-03-04', password: 'temporary-password-456' };
  for (const invalid of [{ roomNumber: 12 }, { roomNumber: 'x'.repeat(41) }, { floor: 'x'.repeat(41) }, { wing: 'x'.repeat(81) }, { wing: 'Est\nOuest' }]) {
    assert.equal((await request('/api/establishment/residents', { user: owner, body: { ...residentDetails, ...invalid } })).status, 400);
  }
  assert.equal((await request('/api/establishment/staff', { user: owner, body: { ...staffDetails, roomNumber: '12' } })).status, 400);
  const residentCreated = await request('/api/establishment/residents', { user: owner, body: residentDetails });
  const staffCreated = await request('/api/establishment/staff', { user: owner, body: staffDetails });
  const otherCreated = await request('/api/establishment/staff', { user: outsider, body: staffDetails });
  assert.equal(staffCreated.status, 201);
  async function activate(details, created) {
    const login = await request('/api/auth/resident-login', { body: { ...details, identifier: created.data.identifier } });
    assert.equal(login.status, 200);
    const changed = await request('/api/auth/change-resident-password', { user: login.data, body: {
      currentPassword: details.password, newPassword: 'a-different-password-456', acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION
    } });
    assert.equal(changed.status, 200);
    return changed.data;
  }
  const resident = await activate(residentDetails, residentCreated);
  const staff = await activate(staffDetails, staffCreated);
  const otherStaff = await activate(staffDetails, otherCreated);
  const aidant = await register('care-family@example.test', 'aidant');
  const guardian = await register('care-guardian@example.test', 'aidant', true);
  await db.query("UPDATE app_users SET guardian_verification_status = 'approved' WHERE id = $1", [guardian.user.id]);
  assert.equal((await request(`/api/admin/accounts/${guardian.user.id}/senior-links`, {
    user: adminLogin, admin: true, body: { seniorUserId: resident.user.id }
  })).status, 201);
  await db.query(
    'INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by) VALUES ($1, $2, $3)',
    [aidant.user.id, resident.user.seniorId, resident.user.id]
  );
  const residentId = resident.user.id;
  assert.deepEqual([resident.user.roomNumber, resident.user.floor, resident.user.wing], ['12B', '2', 'Est']);
  assert.equal((await request('/api/auth/me', { user: resident })).data.user.roomNumber, '12B');
  assert.equal((await request('/api/establishment/residents', { user: owner })).data.residents[0].roomNumber, '12B');
  assert.equal((await request('/api/establishment/residents', { user: owner })).data.residents[0].name, 'Resident Test');
  const locationPath = `/api/establishment/residents/${residentId}/location`;
  assert.equal((await request(locationPath, { user: outsider, method: 'PUT', body: { roomNumber: '99' } })).status, 403);
  assert.equal((await request(locationPath, { user: resident, method: 'PUT', body: { roomNumber: '99' } })).status, 403);
  assert.equal((await request(locationPath, { user: owner, method: 'PUT', body: [] })).status, 400);
  assert.deepEqual((await request(locationPath, { user: owner, method: 'PUT', body: { roomNumber: '14A', floor: 'RDC', wing: '' } })).data,
    { roomNumber: '14A', floor: 'RDC', wing: null });
  assert.equal((await request('/api/auth/me', { user: resident })).data.user.roomNumber, '14A');
  assert.equal((await request('/api/aidant/seniors', { user: aidant })).data.seniors[0].roomNumber, '14A');
  for (const reader of [aidant, staff, outsider]) {
    await db.query('INSERT INTO app_user_contacts (id, user_id, contact_user_id) VALUES ($1, $2, $3)',
      [randomUUID(), reader.user.id, residentId]);
  }
  assert.equal((await request('/api/contacts', { user: aidant })).data.contacts[0].roomNumber, '14A');
  assert.equal((await request('/api/contacts', { user: staff })).data.contacts[0].roomNumber, null);
  assert.equal((await request('/api/contacts', { user: outsider })).data.contacts[0].roomNumber, null);
  assert.equal((await request('/api/care/residents', { user: staff })).data.residents.length, 0);
  assert.equal((await request(`/api/care/entries?residentId=${residentId}`, { user: staff })).status, 403);
  assert.equal((await request('/api/care/consent', { user: aidant, seniorId: resident.user.seniorId, body: { consented: true } })).status, 403);
  assert.equal((await request('/api/care/consent', { user: resident })).data.establishment.decided, false);
  assert.equal((await request('/api/care/consent', { user: guardian, seniorId: resident.user.seniorId, body: { consented: true } })).status, 200);
  assert.equal((await request('/api/care/consent', { user: guardian, seniorId: resident.user.seniorId, body: { consented: false } })).status, 200);
  assert.equal((await request('/api/care/consent', { user: resident })).data.establishment.decided, true);
  assert.equal((await request('/api/establishment/residents', { user: owner })).data.residents[0].careConsent, 'refused');
  assert.equal((await request('/api/care/consent', { user: resident, body: { consented: true } })).status, 200);
  assert.equal((await request('/api/establishment/residents', { user: owner })).data.residents[0].careConsent, 'granted');
  const decisions = await request('/api/establishment/consent-audit', { user: owner });
  assert.equal(decisions.status, 200, JSON.stringify(decisions.data));
  assert.deepEqual(decisions.data.events.map(event => event.action), ['consent', 'revoke', 'consent']);
  assert.equal((await request('/api/establishment/consent-audit', { user: outsider })).data.events.length, 0);
  assert.equal((await request(`/api/establishment/consent-audit?before=${decisions.data.events[1].id}`, { user: outsider })).status, 400);
  assert.equal((await request('/api/care/residents', { user: staff })).data.residents.length, 1);
  assert.deepEqual((await request('/api/care/residents', { user: staff })).data.residents.map(person => [person.roomNumber, person.floor, person.wing]), [['14A', 'RDC', null]]);
  assert.equal((await request('/api/contacts', { user: staff })).data.contacts[0].roomNumber, '14A');
  assert.equal((await request(`/api/care/entries?residentId=${residentId}`, { user: otherStaff })).status, 403);
  assert.equal((await request('/api/care/entries', { user: staff, body: { residentId, kind: 'transmission', content: 'Transmission' } })).status, 400);
  assert.equal((await request('/api/care/entries', { user: staff, body: { residentId, kind: 'transmission', content: 'Transmission', nonMedical: true } })).status, 201);
  const careMessage = await request('/api/care/entries', { user: aidant, seniorId: resident.user.seniorId, body: { kind: 'message', content: 'Message privé', nonMedical: true } });
  assert.equal(careMessage.status, 201);
  const careMessageId = careMessage.data.entries[0].id;
  assert.equal((await request(`/api/care/entries/${careMessageId}?residentId=${residentId}`, { user: staff, method: 'DELETE' })).status, 404);
  assert.equal((await request(`/api/care/entries/${careMessageId}?residentId=${residentId}`, { user: otherStaff, method: 'DELETE' })).status, 403);
  assert.equal((await request('/api/care/entries', { user: staff, body: { residentId, kind: 'message', content: 'Réponse', nonMedical: true } })).status, 201);
  assert.equal((await request('/api/care/entries', { user: resident, body: { kind: 'message', content: 'Interdit', nonMedical: true } })).status, 400);
  assert.equal((await request('/api/care/entries', { user: aidant, seniorId: resident.user.seniorId, body: { kind: 'transmission', content: 'Interdit', nonMedical: true } })).status, 400);
  const residentEntries = await request('/api/care/entries', { user: resident });
  assert.deepEqual(residentEntries.data.entries.map(entry => entry.content), ['Transmission']);
  const familyEntries = await request('/api/care/entries', { user: aidant, seniorId: resident.user.seniorId });
  assert.equal(familyEntries.data.entries.length, 3);
  assert.equal(familyEntries.data.entries.find(entry => entry.content === 'Message privé').mine, true);
  assert.equal(familyEntries.data.entries.find(entry => entry.content === 'Réponse').mine, false);
  const staffEntries = await request(`/api/care/entries?residentId=${residentId}`, { user: staff });
  assert.equal(staffEntries.data.entries.find(entry => entry.content === 'Message privé').mine, false);
  assert.equal(staffEntries.data.entries.find(entry => entry.content === 'Réponse').mine, true);
  const historyPath = `/api/establishment/residents/${residentId}/care-history`;
  const history = await request(historyPath, { user: owner });
  assert.equal(history.status, 200);
  assert.equal(history.data.consultations.length, 3);
  const staffConsultation = history.data.consultations.find(entry => entry.user_role === 'staff');
  assert.equal(staffConsultation.user_name, 'Staff Test');
  assert.ok(Number.isFinite(Date.parse(staffConsultation.created_at)));
  assert.doesNotMatch(JSON.stringify(history.data), /Transmission|Message privé|Réponse/);
  for (const unauthorized of [outsider, staff, aidant, resident]) {
    assert.equal((await request(historyPath, { user: unauthorized })).status, 403);
  }
  assert.equal((await request(`${historyPath}?before=${randomUUID()}`, { user: owner })).status, 400);
  const foreignCursor = randomUUID();
  await db.query(
    `INSERT INTO establishment_care_consultations (id, resident_user_id, establishment_user_id, user_id, user_name, user_role)
     VALUES ($1, $2, $3, $4, 'Other Staff', 'staff')`, [foreignCursor, randomUUID(), outsider.user.id, otherStaff.user.id]
  );
  assert.equal((await request(`${historyPath}?before=${foreignCursor}`, { user: owner })).status, 400);
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    assert.equal((await fetch(`${baseUrl}${historyPath}`, { method, headers: { Authorization: `Bearer ${owner.token}` } })).status, 404);
  }
  await db.query('UPDATE app_users SET name = $1 WHERE id = $2', ['Nouveau nom du soignant', staff.user.id]);
  assert.equal((await request(historyPath, { user: owner })).data.consultations.find(entry => entry.id === staffConsultation.id).user_name, 'Staff Test');
  for (const statement of [
    'UPDATE establishment_care_consultations SET user_name = $1 WHERE id = $2',
    'DELETE FROM establishment_care_consultations WHERE user_name = $1 AND id = $2'
  ]) {
    await assert.rejects(db.query(statement, ['Staff Test', staffConsultation.id]), /ne peut être modifié ni supprimé/);
  }
  await assert.rejects(db.query('TRUNCATE establishment_care_consultations'), /ne peut être modifié ni supprimé/);
  await db.exec(schemaSql);
  assert.equal((await request(historyPath, { user: owner })).data.consultations.length, 3);
  await assert.rejects(db.query('DELETE FROM establishment_care_consultations'), /ne peut être modifié ni supprimé/);
  const countBeforeFailure = history.data.consultations.length;
  failCareHistoryInsert = true;
  try {
    const failed = await request(`/api/care/entries?residentId=${residentId}`, { user: staff });
    assert.equal(failed.status, 500);
    assert.equal(failed.data.entries, undefined);
  } finally {
    failCareHistoryInsert = false;
  }
  assert.equal((await request(historyPath, { user: owner })).data.consultations.length, countBeforeFailure);
  await db.query(
    `INSERT INTO establishment_care_consultations (id, resident_user_id, establishment_user_id, user_id, user_name, user_role, created_at)
     SELECT gen_random_uuid(), $1, $2, $3, 'Staff Test', 'staff', CURRENT_TIMESTAMP + series * INTERVAL '1 second'
     FROM generate_series(1, 105) series`, [residentId, owner.user.id, staff.user.id]
  );
  const firstHistoryPage = await request(historyPath, { user: owner });
  assert.equal(firstHistoryPage.data.consultations.length, 100);
  const secondHistoryPage = await request(`${historyPath}?before=${firstHistoryPage.data.nextCursor}`, { user: owner });
  assert.equal(secondHistoryPage.data.consultations.length, 8);
  assert.equal(secondHistoryPage.data.nextCursor, null);
  assert.equal(new Set([...firstHistoryPage.data.consultations, ...secondHistoryPage.data.consultations].map(entry => entry.id)).size, 108);
  const transmissionId = staffEntries.data.entries.find(entry => entry.kind === 'transmission').id;
  assert.equal(staffEntries.data.entries.find(entry => entry.id === careMessageId).read, false);
  assert.equal((await request(`/api/care/entries/${careMessageId}?residentId=${residentId}`, { user: staff, method: 'DELETE' })).status, 404);
  assert.equal((await request(`/api/care/entries/${transmissionId}/read?residentId=${residentId}`, { user: staff, method: 'PATCH' })).status, 404);
  assert.equal((await request(`/api/care/entries/${careMessageId}/read?residentId=${residentId}`, { user: otherStaff, method: 'PATCH' })).status, 403);
  assert.equal((await request(`/api/care/entries/${careMessageId}/read?residentId=${residentId}`, { user: staff, method: 'PATCH' })).status, 200);
  assert.equal((await request(`/api/care/entries/${transmissionId}?residentId=${residentId}`, { user: staff, method: 'DELETE' })).status, 404);
  assert.equal((await request(`/api/care/entries/${careMessageId}?residentId=${residentId}`, { user: staff, method: 'DELETE' })).status, 200);
  assert.equal((await request(`/api/care/entries?residentId=${residentId}`, { user: staff })).data.entries.some(entry => entry.id === careMessageId), false);
  assert.equal((await request('/api/care/entries', { user: aidant, seniorId: resident.user.seniorId })).data.entries.some(entry => entry.id === careMessageId), true);
  assert.equal((await request('/api/logs/all', { user: staff })).status, 403);
  assert.equal((await request('/api/care/entries', { user: adminLogin })).status, 403);
  assert.equal((await request(`/api/admin/establishments/${owner.user.id}/subscription`, {
    user: adminLogin, admin: true, method: 'PATCH', body: { active: false }
  })).status, 200);
  assert.equal((await request(`/api/care/entries?residentId=${residentId}`, { user: staff })).status, 403);
  assert.equal((await request(historyPath, { user: owner })).status, 403);
  assert.equal((await request(locationPath, { user: owner, method: 'PUT', body: { roomNumber: '99' } })).status, 403);
  assert.equal((await request(`/api/admin/establishments/${owner.user.id}/subscription`, {
    user: adminLogin, admin: true, method: 'PATCH', body: { active: true }
  })).status, 200);
  await db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1 AND senior_profile_id = $2',
    [aidant.user.id, resident.user.seniorId]);
  assert.equal((await request('/api/care/entries', { user: aidant, seniorId: resident.user.seniorId })).status, 403);
  assert.equal((await request('/api/contacts', { user: aidant })).data.contacts[0].roomNumber, null);
  assert.equal((await request('/api/care/consent', { user: resident, body: { consented: false } })).status, 200);
  assert.equal((await request(historyPath, { user: owner })).status, 200);
  assert.equal((await request(`/api/care/entries?residentId=${residentId}`, { user: staff })).status, 403);
  assert.equal((await request('/api/care/consent', { user: resident, body: { consented: true } })).status, 200);
  assert.equal((await request(`/api/establishment/staff/${staff.user.id}/disable`, { user: owner, body: {} })).status, 200);
  assert.equal((await request('/api/auth/me', { user: staff })).status, 401);
  assert.ok((await request(`${historyPath}?before=${firstHistoryPage.data.nextCursor}`, { user: owner })).data.consultations.some(entry => entry.id === staffConsultation.id));
  assert.equal((await request('/api/account/closure-request', {
    user: resident, body: { password: 'a-different-password-456' }
  })).status, 200);
  assert.equal((await db.query('SELECT id FROM establishment_care_entries WHERE resident_user_id = $1', [residentId])).rows.length, 0);
  assert.equal((await db.query('SELECT id FROM establishment_care_audit WHERE resident_user_id = $1', [residentId])).rows.length, 0);
  assert.equal((await db.query('SELECT id FROM establishment_account_audit WHERE target_user_id = $1', [residentId])).rows.length, 0);
  assert.equal((await request('/api/establishment/consent-audit', { user: owner })).data.events.length, 0);
  assert.ok((await db.query('SELECT id FROM establishment_care_consultations WHERE resident_user_id = $1', [residentId])).rows.length >= 108);
});

test('doctor recommendations cannot be added to liaison updates', async () => {
  const professional = await register('liaison-pro@example.test', 'pro');
  await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [professional.user.id]);
  const result = await request(`/api/planning/visits/${randomUUID()}/notes`, {
    user: professional,
    body: { type: 'doctor_recommendation', importance: 'information', content: 'Test' }
  });
  assert.equal(result.status, 400);
  assert.match(result.data.error, /nouvelles de liaison/);
});

test('iOS native push registration is rejected but existing registrations can be removed', async () => {
  const user = await register('ios-push-test@example.test', 'senior');
  const previous = delivery.isConfigured;
  delivery.isConfigured = () => ({ email: true, nativePush: true, webPush: true });
  try {
    const ios = await request('/api/notifications/push-subscriptions', {
      user, body: { platform: 'ios', token: 'apns-token' }
    });
    assert.equal(ios.status, 503);
    assert.match(ios.data.error, /iPhone.*pas encore disponibles/);
    const android = await request('/api/notifications/push-subscriptions', {
      user, body: { platform: 'android', token: 'fcm-token', language: 'en' }
    });
    assert.equal(android.status, 201);
    const savedLanguage = await db.query(
      'SELECT language FROM app_push_subscriptions WHERE user_id = $1 AND platform = $2 AND token = $3',
      [user.user.id, 'android', 'fcm-token']
    );
    assert.equal(savedLanguage.rows[0].language, 'en');
    const legacy = await request('/api/notifications/push-subscriptions', {
      user, body: { platform: 'android', token: 'legacy-fcm-token' }
    });
    assert.equal(legacy.status, 201);
    const legacyLanguage = await db.query(
      'SELECT language FROM app_push_subscriptions WHERE user_id = $1 AND platform = $2 AND token = $3',
      [user.user.id, 'android', 'legacy-fcm-token']
    );
    assert.equal(legacyLanguage.rows[0].language, 'fr');
    const invalidLanguage = await request('/api/notifications/push-subscriptions', {
      user, body: { platform: 'android', token: 'invalid-language-token', language: 'en-US' }
    });
    assert.equal(invalidLanguage.status, 400);
    await db.query('INSERT INTO app_push_subscriptions (id, user_id, platform, token) VALUES ($1, $2, $3, $4)',
      [randomUUID(), user.user.id, 'ios', 'legacy-apns-token']);
    const removed = await request('/api/notifications/push-subscriptions', {
      user, method: 'DELETE', body: { platform: 'ios', token: 'legacy-apns-token' }
    });
    assert.equal(removed.status, 200);
    assert.equal(removed.data.registered, false);
  } finally {
    delivery.isConfigured = previous;
  }
});

test('push subscriptions follow the session that last registered the device', async () => {
  const email = 'session-push-owner@example.test';
  const first = await register(email, 'senior');
  const login = await request('/api/auth/login', { body: { email, password: 'a-test-password-123' } });
  assert.equal(login.status, 200);
  const second = login.data;
  const original = delivery.isConfigured;
  delivery.isConfigured = () => ({ nativePush: true });
  const body = { platform: 'android', token: 'session-device' };
  const subscription = async () => (await db.query(
    'SELECT id, user_id, session_token_hash FROM app_push_subscriptions WHERE platform = $1 AND token = $2',
    [body.platform, body.token]
  )).rows;
  try {
    assert.equal((await request('/api/notifications/push-subscriptions', { user: first, body })).status, 201);
    const originalId = (await subscription())[0].id;
    assert.equal((await request('/api/notifications/push-subscriptions', { user: second, body })).status, 201);
    assert.notEqual((await subscription())[0].id, originalId);
    const staleRemoval = await request('/api/notifications/push-subscriptions', { user: first, method: 'DELETE', body });
    assert.equal(staleRemoval.status, 409);
    assert.match(staleRemoval.data.error, /autre session/);
    assert.equal((await subscription()).length, 1);
    const logoutFirst = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${first.token}` } });
    assert.equal(logoutFirst.status, 204);
    assert.equal((await subscription()).length, 1);
    assert.equal((await request('/api/notifications/push-subscriptions', { user: first, body })).status, 401);
    const logoutSecond = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${second.token}` } });
    assert.equal(logoutSecond.status, 204);
    assert.equal((await subscription()).length, 0);
  } finally {
    delivery.isConfigured = original;
  }
});

test('push removal protects a device reassigned to another account and remains idempotent', async () => {
  const first = await register('push-first-account@example.test', 'senior');
  const second = await register('push-second-account@example.test', 'senior');
  const original = delivery.isConfigured;
  delivery.isConfigured = () => ({ nativePush: true });
  const body = { platform: 'android', token: 'shared-device' };
  try {
    assert.equal((await request('/api/notifications/push-subscriptions', { user: first, body })).status, 201);
    assert.equal((await request('/api/notifications/push-subscriptions', { user: second, body })).status, 201);
    assert.equal((await request('/api/notifications/push-subscriptions', { user: first, method: 'DELETE', body })).status, 409);
    assert.equal((await request('/api/notifications/push-subscriptions', { user: second, method: 'DELETE', body })).status, 200);
    assert.equal((await request('/api/notifications/push-subscriptions', { user: first, method: 'DELETE', body })).status, 200);
  } finally {
    delivery.isConfigured = original;
  }
});

test('a late push deletion cannot remove a newer registration in the same session', async () => {
  const user = await register('push-same-session-race@example.test', 'senior');
  const previous = delivery.isConfigured;
  delivery.isConfigured = () => ({ nativePush: true });
  const body = { platform: 'android', token: 'same-session-device' };
  let release, reached;
  const blocked = new Promise(resolve => { release = resolve; });
  const atDelete = new Promise(resolve => { reached = resolve; });
  try {
    const first = await request('/api/notifications/push-subscriptions', { user, body });
    assert.equal(first.status, 201);
    beforePushDelete = async () => { reached(); await blocked; };
    const deletion = request('/api/notifications/push-subscriptions', {
      user, method: 'DELETE', body: { ...body, registrationId: first.data.registrationId }
    });
    await atDelete;
    const second = await request('/api/notifications/push-subscriptions', { user, body });
    assert.equal(second.status, 201);
    assert.notEqual(second.data.registrationId, first.data.registrationId);
    release();
    assert.equal((await deletion).status, 409);
    beforePushDelete = null;
    const { rows } = await db.query('SELECT id FROM app_push_subscriptions WHERE token = $1', [body.token]);
    assert.equal(rows[0].id, second.data.registrationId);
    assert.equal((await request('/api/notifications/push-subscriptions', {
      user, method: 'DELETE', body: { ...body, registrationId: 'invalid' }
    })).status, 400);
    assert.equal((await request('/api/notifications/push-subscriptions', {
      user, method: 'DELETE', body: { ...body, registrationId: second.data.registrationId }
    })).status, 200);
  } finally {
    release();
    beforePushDelete = null;
    delivery.isConfigured = previous;
  }
});

test('a late language update cannot change a newer registration in the same session', async () => {
  const user = await register('push-language-same-session@example.test', 'senior');
  const previous = delivery.isConfigured;
  delivery.isConfigured = () => ({ nativePush: true });
  const body = { platform: 'android', token: 'language-same-session-device', language: 'fr' };
  let release, reached;
  const blocked = new Promise(resolve => { release = resolve; });
  const atUpdate = new Promise(resolve => { reached = resolve; });
  try {
    const first = await request('/api/notifications/push-subscriptions', { user, body });
    assert.equal(first.status, 201);
    beforePushLanguageUpdate = async () => { reached(); await blocked; };
    const updating = request('/api/notifications/push-subscriptions', {
      user, method: 'PATCH', body: { ...body, registrationId: first.data.registrationId, language: 'en' }
    });
    await atUpdate;
    const second = await request('/api/notifications/push-subscriptions', { user, body });
    assert.equal(second.status, 201);
    assert.notEqual(first.data.registrationId, second.data.registrationId);
    release();
    assert.equal((await updating).status, 404);
    beforePushLanguageUpdate = null;
    const { rows } = await db.query('SELECT id, language FROM app_push_subscriptions WHERE token = $1', [body.token]);
    assert.equal(rows[0].id, second.data.registrationId);
    assert.equal(rows[0].language, 'fr');
    assert.equal((await request('/api/notifications/push-subscriptions', {
      user, method: 'PATCH', body: { ...body, registrationId: 'invalid' }
    })).status, 400);
    assert.equal((await request('/api/notifications/push-subscriptions', {
      user, method: 'PATCH', body: { ...body, registrationId: second.data.registrationId, language: 'en' }
    })).status, 200);
  } finally {
    release();
    beforePushLanguageUpdate = null;
    delivery.isConfigured = previous;
  }
});

test('push language updates only an existing subscription of the owning session', async () => {
  const first = await register('push-language-first@example.test', 'senior');
  const second = (await request('/api/auth/login', {
    body: { email: 'push-language-first@example.test', password: 'a-test-password-123' }
  })).data;
  const other = await register('push-language-other@example.test', 'senior');
  const original = delivery.isConfigured;
  delivery.isConfigured = () => ({ nativePush: true });
  const body = { platform: 'android', token: 'language-device', language: 'en' };
  const getSubscription = async token => (await db.query(
    'SELECT id, user_id, session_token_hash, language FROM app_push_subscriptions WHERE platform = $1 AND token = $2',
    ['android', token]
  )).rows;
  try {
    assert.equal((await request('/api/notifications/push-subscriptions', { user: first, body })).status, 201);
    const ownedId = (await getSubscription(body.token))[0].id;
    assert.equal((await request('/api/notifications/push-subscriptions', {
      user: first, method: 'PATCH', body: { ...body, language: 'fr' }
    })).status, 200);
    assert.equal((await getSubscription(body.token))[0].language, 'fr');
    assert.equal((await getSubscription(body.token))[0].id, ownedId);
    for (const user of [second, other]) {
      assert.equal((await request('/api/notifications/push-subscriptions', { user, method: 'PATCH', body })).status, 404);
      assert.equal((await getSubscription(body.token))[0].language, 'fr');
    }
    assert.equal((await request('/api/notifications/push-subscriptions', {
      user: first, method: 'PATCH', body: { ...body, language: 'en-US' }
    })).status, 400);
    assert.equal((await request('/api/notifications/push-subscriptions', {
      method: 'PATCH', body
    })).status, 401);
    assert.equal((await request('/api/notifications/push-subscriptions', { user: second, body })).status, 201);
    assert.equal((await request('/api/notifications/push-subscriptions', {
      user: first, method: 'PATCH', body: { ...body, language: 'fr' }
    })).status, 404);
    assert.equal((await getSubscription(body.token))[0].language, 'en');
    assert.equal((await request('/api/notifications/push-subscriptions', { user: second, method: 'DELETE', body })).status, 200);
    assert.equal((await request('/api/notifications/push-subscriptions', { user: second, method: 'PATCH', body })).status, 404);
    assert.equal((await getSubscription(body.token)).length, 0);

    const legacyId = randomUUID();
    await db.query(
      "INSERT INTO app_push_subscriptions (id, user_id, platform, token) VALUES ($1, $2, 'android', $3)",
      [legacyId, first.user.id, 'legacy-language-device']
    );
    const legacy = { ...body, token: 'legacy-language-device' };
    assert.equal((await request('/api/notifications/push-subscriptions', { user: other, method: 'PATCH', body: legacy })).status, 404);
    const legacyUpdate = await request('/api/notifications/push-subscriptions', { user: first, method: 'PATCH', body: legacy });
    assert.equal(legacyUpdate.status, 200);
    const legacyRow = (await getSubscription(legacy.token))[0];
    assert.notEqual(legacyRow.id, legacyId);
    assert.equal(legacyUpdate.data.registrationId, legacyRow.id);
    assert.equal(legacyRow.language, 'en');
    assert.equal(legacyRow.session_token_hash, createHash('sha256').update(first.token).digest('hex'));
    assert.equal((await request('/api/notifications/push-subscriptions', { user: first, method: 'PATCH', body: legacy })).status, 200);
    assert.equal((await getSubscription(legacy.token))[0].id, legacyRow.id);
    assert.equal((await request('/api/notifications/push-subscriptions', { user: second, method: 'PATCH', body: legacy })).status, 404);
    const logout = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${first.token}` } });
    assert.equal(logout.status, 204);
    assert.equal((await getSubscription(legacy.token)).length, 0);
  } finally {
    delivery.isConfigured = original;
  }
});

test('a late provider rejection cannot delete a newly attached legacy subscription', async () => {
  const user = await register('push-legacy-provider-race@example.test', 'senior');
  const oldId = randomUUID();
  const token = 'legacy-provider-race';
  await db.query(
    "INSERT INTO app_push_subscriptions (id, user_id, platform, token) VALUES ($1, $2, 'android', $3)",
    [oldId, user.user.id, token]
  );
  let release, reached;
  const blocked = new Promise(resolve => { release = resolve; });
  const providerStarted = new Promise(resolve => { reached = resolve; });
  const context = {
    require: name => {
      if (name === 'firebase-admin/app') return { applicationDefault: () => ({}), getApps: () => [{}] };
      if (name === 'firebase-admin/messaging') return { getMessaging: () => ({
        sendEachForMulticast: () => { reached(); return blocked; }
      }) };
      return require(name);
    },
    process: { env: {} }, module: { exports: {} }, URL, console
  };
  vm.runInNewContext(`${fs.readFileSync(path.join(__dirname, '..', 'notification-delivery.js'), 'utf8')}
    this.sendPush = sendPush;`, context);
  const sending = context.sendPush({
    user_id: user.user.id, notification_id: randomUUID(),
    subscriptions: [{ id: oldId, platform: 'android', token, language: 'fr' }], pool: db
  });
  const rejected = assert.rejects(sending, /FCM/);
  try {
    await providerStarted;
    const updated = await request('/api/notifications/push-subscriptions', {
      user, method: 'PATCH', body: { platform: 'android', token, language: 'en' }
    });
    assert.equal(updated.status, 200);
  } finally {
    release({ responses: [{ success: false, error: { code: 'messaging/registration-token-not-registered' } }], failureCount: 1 });
    await rejected;
  }
  const { rows } = await db.query('SELECT id, session_token_hash, language FROM app_push_subscriptions WHERE token = $1', [token]);
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].id, oldId);
  assert.equal(rows[0].session_token_hash, createHash('sha256').update(user.token).digest('hex'));
  assert.equal(rows[0].language, 'en');
});

test('a late language update cannot attach a legacy subscription to a logged-out session', async () => {
  const user = await register('push-legacy-late-logout@example.test', 'senior');
  const token = 'legacy-language-late-logout';
  await db.query(
    "INSERT INTO app_push_subscriptions (id, user_id, platform, token) VALUES ($1, $2, 'android', $3)",
    [randomUUID(), user.user.id, token]
  );
  let release, reached;
  const blocked = new Promise(resolve => { release = resolve; });
  const atUpdate = new Promise(resolve => { reached = resolve; });
  beforePushLanguageUpdate = async () => { reached(); await blocked; };
  try {
    const updating = request('/api/notifications/push-subscriptions', {
      user, method: 'PATCH', body: { platform: 'android', token, language: 'en' }
    });
    await atUpdate;
    const logout = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${user.token}` } });
    assert.equal(logout.status, 204);
    release();
    assert.equal((await updating).status, 401);
    const { rows } = await db.query('SELECT session_token_hash, language FROM app_push_subscriptions WHERE token = $1', [token]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].session_token_hash, null);
    assert.equal(rows[0].language, 'fr');
  } finally {
    release();
    beforePushLanguageUpdate = null;
  }
});

test('a session expiring during a push language update returns an authentication error', async () => {
  const user = await register('push-language-expired@example.test', 'senior');
  const previous = delivery.isConfigured;
  delivery.isConfigured = () => ({ nativePush: true });
  const body = { platform: 'android', token: 'language-expired-device', language: 'fr' };
  try {
    const registration = await request('/api/notifications/push-subscriptions', { user, body });
    assert.equal(registration.status, 201);
    beforePushLanguageUpdate = async () => {
      await db.query("UPDATE app_sessions SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE token_hash = $1",
        [createHash('sha256').update(user.token).digest('hex')]);
    };
    const response = await request('/api/notifications/push-subscriptions', {
      user, method: 'PATCH', body: { ...body, registrationId: registration.data.registrationId, language: 'en' }
    });
    assert.equal(response.status, 401);
    assert.match(response.data.error, /session a expiré/);
    const { rows } = await db.query('SELECT id, language FROM app_push_subscriptions WHERE token = $1', [body.token]);
    assert.equal(rows[0].id, registration.data.registrationId);
    assert.equal(rows[0].language, 'fr');
  } finally {
    beforePushLanguageUpdate = null;
    delivery.isConfigured = previous;
  }
});

test('a session revoked during legacy push attachment returns an authentication error', async () => {
  const user = await register('push-legacy-foreign-key@example.test', 'senior');
  beforePushLanguageUpdate = async () => {
    const error = new Error('session was removed');
    error.code = '23503';
    error.constraint = 'app_push_subscriptions_session_token_hash_fkey';
    throw error;
  };
  try {
    const response = await request('/api/notifications/push-subscriptions', {
      user, method: 'PATCH', body: { platform: 'android', token: 'legacy-device', language: 'en' }
    });
    assert.equal(response.status, 401);
    assert.match(response.data.error, /session a expiré/);
  } finally {
    beforePushLanguageUpdate = null;
  }
});

test('a late push language update cannot restore or reclaim a device', async () => {
  const first = await register('push-language-race-first@example.test', 'senior');
  const second = await register('push-language-race-second@example.test', 'senior');
  const original = delivery.isConfigured;
  delivery.isConfigured = () => ({ nativePush: true });
  try {
    for (const action of ['delete', 'reassign']) {
      const body = { platform: 'android', token: `language-race-${action}`, language: 'fr' };
      assert.equal((await request('/api/notifications/push-subscriptions', { user: first, body })).status, 201);
      let release, reached;
      const blocked = new Promise(resolve => { release = resolve; });
      const atUpdate = new Promise(resolve => { reached = resolve; });
      beforePushLanguageUpdate = async () => { reached(); await blocked; };
      try {
        const updating = request('/api/notifications/push-subscriptions', {
          user: first, method: 'PATCH', body: { ...body, language: 'en' }
        });
        await atUpdate;
        const replacement = action === 'delete'
          ? await request('/api/notifications/push-subscriptions', { user: first, method: 'DELETE', body })
          : await request('/api/notifications/push-subscriptions', { user: second, body });
        assert.equal(replacement.status, action === 'delete' ? 200 : 201);
        release();
        assert.equal((await updating).status, 404);
        const rows = (await db.query(
          'SELECT user_id, language FROM app_push_subscriptions WHERE platform = $1 AND token = $2',
          [body.platform, body.token]
        )).rows;
        if (action === 'delete') assert.equal(rows.length, 0);
        else {
          assert.equal(rows.length, 1);
          assert.equal(rows[0].user_id, second.user.id);
          assert.equal(rows[0].language, 'fr');
        }
      } finally {
        release();
        beforePushLanguageUpdate = null;
      }
    }
  } finally {
    delivery.isConfigured = original;
  }
});

test('a pending professional can update the language of their device', async () => {
  const professional = await register('push-language-pending-pro@example.test', 'pro');
  await db.query(
    "INSERT INTO app_push_subscriptions (id, user_id, platform, token) VALUES ($1, $2, 'android', $3)",
    [randomUUID(), professional.user.id, 'pending-pro-language-device']
  );
  const response = await request('/api/notifications/push-subscriptions', {
    user: professional, method: 'PATCH',
    body: { platform: 'android', token: 'pending-pro-language-device', language: 'en' }
  });
  assert.equal(response.status, 200);
  const result = await db.query(
    'SELECT language FROM app_push_subscriptions WHERE user_id = $1 AND token = $2',
    [professional.user.id, 'pending-pro-language-device']
  );
  assert.equal(result.rows[0].language, 'en');
});

test('a push registration arriving after logout cannot restore the subscription', async () => {
  const user = await register('push-late-logout@example.test', 'senior');
  const original = delivery.isConfigured;
  delivery.isConfigured = () => ({ nativePush: true });
  let release, reached;
  const blocked = new Promise(resolve => { release = resolve; });
  const atInsert = new Promise(resolve => { reached = resolve; });
  beforePushInsert = async () => { reached(); await blocked; };
  try {
    const registration = request('/api/notifications/push-subscriptions', {
      user, body: { platform: 'android', token: 'late-device' }
    });
    await atInsert;
    const logout = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${user.token}` } });
    assert.equal(logout.status, 204);
    release();
    assert.equal((await registration).status, 401);
    assert.equal((await db.query('SELECT id FROM app_push_subscriptions WHERE token = $1', ['late-device'])).rows.length, 0);
  } finally {
    release();
    beforePushInsert = null;
    delivery.isConfigured = original;
  }
});

test('revoking all sessions removes their push subscriptions but keeps legacy subscriptions', async () => {
  const user = await register('push-revoke-all@example.test', 'senior');
  const original = delivery.isConfigured;
  delivery.isConfigured = () => ({ nativePush: true });
  try {
    assert.equal((await request('/api/notifications/push-subscriptions', {
      user, body: { platform: 'android', token: 'bound-device' }
    })).status, 201);
    await db.query(
      `INSERT INTO app_push_subscriptions (id, user_id, platform, token)
       VALUES ($1, $2, 'android', 'legacy-device')`,
      [randomUUID(), user.user.id]
    );
    await db.query('DELETE FROM app_sessions WHERE user_id = $1', [user.user.id]);
    const remaining = await db.query(
      'SELECT token FROM app_push_subscriptions WHERE user_id = $1 ORDER BY token',
      [user.user.id]
    );
    assert.deepEqual(remaining.rows.map(row => row.token), ['legacy-device']);
  } finally {
    delivery.isConfigured = original;
  }
});

test('service booking times use Paris time and preserve explicit offsets', async () => {
  const senior = await register('paris-service-senior@example.test', 'senior');
  const professional = await register('paris-service-pro@example.test', 'pro');
  await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [professional.user.id]);
  const organizationId = randomUUID();
  const partnerId = randomUUID();
  await db.query('INSERT INTO planning_organizations (id, name, coordinator_user_id) VALUES ($1, $2, $3)',
    [organizationId, 'Paris service team', professional.user.id]);
  await db.query("INSERT INTO planning_org_members (organization_id, user_id, role) VALUES ($1, $2, 'professional')",
    [organizationId, professional.user.id]);
  await db.query(`INSERT INTO planning_recipients (id, organization_id, senior_id, name, consent_at, created_by)
    VALUES ($1, $2, $3, 'Personne', CURRENT_TIMESTAMP, $4)`,
  [randomUUID(), organizationId, senior.user.seniorId, professional.user.id]);
  await db.query(`INSERT INTO planning_service_partners (id, organization_id, user_id, service_type, display_name)
    VALUES ($1, $2, $3, 'hairdresser', 'Coiffure')`, [partnerId, organizationId, professional.user.id]);
  const year = new Date().getUTCFullYear() + 2;
  for (const [scheduledAt, expected] of [
    [`${year}-01-15T10:00`, `${year}-01-15T09:00:00.000Z`],
    [`${year}-07-15T10:00`, `${year}-07-15T08:00:00.000Z`],
    [`${year}-07-15T10:00:00+05:00`, `${year}-07-15T05:00:00.000Z`]
  ]) {
    const result = await request('/api/planning/services/bookings', { user: senior, body: { partnerId, scheduledAt } });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    const row = (await db.query('SELECT requested_at FROM planning_service_bookings WHERE id = $1',
      [result.data.bookingId])).rows[0];
    assert.equal(new Date(row.requested_at).toISOString(), expected);
    const notification = (await db.query('SELECT message FROM app_notifications WHERE entity_id = $1',
      [result.data.bookingId])).rows[0];
    assert.match(notification.message, /heure de Paris/);
  }
  const marchSunday = 31 - new Date(Date.UTC(year, 2, 31)).getUTCDay();
  const octoberSunday = 31 - new Date(Date.UTC(year, 9, 31)).getUTCDay();
  for (const scheduledAt of [`${year}-03-${marchSunday}T02:30`, `${year}-10-${octoberSunday}T02:30`,
    `${year}-02-30T10:00`, `${year}-01-15T25:00`, '2000-01-15T10:00']) {
    const result = await request('/api/planning/services/bookings', { user: senior, body: { partnerId, scheduledAt } });
    assert.equal(result.status, 400, scheduledAt);
  }
  const explicit = await request('/api/planning/services/bookings', {
    user: senior, body: { partnerId, scheduledAt: `${year}-10-${octoberSunday}T02:30:00+02:00` }
  });
  assert.equal(explicit.status, 201);
});

test('service ratings require a completed shared booking and publish only aggregate verified scores', async () => {
  const senior = await register('service-review-senior@example.test', 'senior');
  const otherSenior = await register('service-review-other@example.test', 'senior');
  const professional = await register('service-review-pro@example.test', 'pro');
  await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [professional.user.id]);
  const organizationId = randomUUID();
  const partnerId = randomUUID();
  const recipientIds = [randomUUID(), randomUUID()];
  const bookingIds = [randomUUID(), randomUUID(), randomUUID()];
  await db.query('INSERT INTO planning_organizations (id, name, coordinator_user_id) VALUES ($1, $2, $3)',
    [organizationId, 'Service review team', professional.user.id]);
  await db.query("INSERT INTO planning_org_members (organization_id, user_id, role) VALUES ($1, $2, 'professional')",
    [organizationId, professional.user.id]);
  await db.query(`INSERT INTO planning_recipients (id, organization_id, senior_id, name, consent_at, created_by)
    VALUES ($1, $2, $3, 'Review senior', CURRENT_TIMESTAMP, $5),
           ($4, $2, $6, 'Other review senior', CURRENT_TIMESTAMP, $5)`,
  [recipientIds[0], organizationId, senior.user.seniorId, recipientIds[1], professional.user.id, otherSenior.user.seniorId]);
  await db.query(`INSERT INTO planning_service_partners
    (id, organization_id, user_id, service_type, display_name)
    VALUES ($1, $2, $3, 'hairdresser', 'Service review provider')`,
  [partnerId, organizationId, professional.user.id]);
  await db.query(`INSERT INTO planning_service_bookings
    (id, organization_id, recipient_id, partner_id, created_by, requested_at, status)
    VALUES ($1, $2, $3, $6, $4, CURRENT_TIMESTAMP, 'completed'),
           ($5, $2, $7, $6, $8, CURRENT_TIMESTAMP, 'completed'),
           ($9, $2, $3, $6, $4, CURRENT_TIMESTAMP, 'requested')`,
  [bookingIds[0], organizationId, recipientIds[0], senior.user.id, bookingIds[1], partnerId,
    recipientIds[1], otherSenior.user.id, bookingIds[2]]);

  assert.equal((await request(`/api/planning/services/bookings/${bookingIds[0]}/review`, {
    user: senior, body: { rating: 0 }
  })).status, 400);
  const review = await request(`/api/planning/services/bookings/${bookingIds[0]}/review`, {
    user: senior, body: { rating: 5 }
  });
  assert.equal(review.status, 201, JSON.stringify(review.data));
  assert.deepEqual(review.data, { rating: 5, verified: true });
  assert.equal((await request(`/api/planning/services/bookings/${bookingIds[0]}/review`, {
    user: senior, body: { rating: 4 }
  })).status, 409);
  assert.equal((await request(`/api/planning/services/bookings/${bookingIds[2]}/review`, {
    user: senior, body: { rating: 3 }
  })).status, 404);
  assert.equal((await request(`/api/planning/services/bookings/${bookingIds[0]}/review`, {
    user: otherSenior, body: { rating: 1 }
  })).status, 404);
  assert.equal((await request(`/api/planning/services/bookings/${bookingIds[0]}/review`, {
    user: professional, body: { rating: 1 }
  })).status, 403);

  let catalog = await request('/api/planning/services/catalog', { user: senior });
  assert.equal(catalog.data.partners[0].ratingAverage, 5);
  assert.equal(catalog.data.partners[0].ratingCount, 1);
  assert.equal(JSON.stringify(catalog.data.partners[0]).includes('service-review-senior'), false);
  const bookings = await request('/api/planning/services/bookings', { user: senior });
  assert.equal(bookings.data.bookings.find(item => item.id === bookingIds[0]).familyRating, 5);

  assert.equal((await request(`/api/planning/services/bookings/${bookingIds[1]}/review`, {
    user: otherSenior, body: { rating: 1 }
  })).status, 201);
  catalog = await request('/api/planning/services/catalog', { user: senior });
  assert.equal(catalog.data.partners[0].ratingAverage, 3);
  assert.equal(catalog.data.partners[0].ratingCount, 2);
  await db.query('UPDATE planning_recipients SET consent_revoked_at = CURRENT_TIMESTAMP WHERE id = $1',
    [recipientIds[1]]);
  catalog = await request('/api/planning/services/catalog', { user: senior });
  assert.equal(catalog.data.partners[0].ratingAverage, 5);
  assert.equal(catalog.data.partners[0].ratingCount, 1);
});

test('home visit QR codes reveal no profile data and record arrival only for the assigned professional', async () => {
  const senior = await register('visit-qr-senior@example.test', 'senior');
  const professional = await register('visit-qr-professional@example.test', 'pro');
  const otherProfessional = await register('visit-qr-other@example.test', 'pro');
  await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = ANY($1::uuid[])",
    [[professional.user.id, otherProfessional.user.id]]);
  const organizationId = randomUUID();
  const recipientId = randomUUID();
  const visitId = randomUUID();
  await db.query('INSERT INTO planning_organizations (id, name, coordinator_user_id) VALUES ($1, $2, $3)',
    [organizationId, 'QR visit team', professional.user.id]);
  await db.query("INSERT INTO planning_org_members (organization_id, user_id, role) VALUES ($1, $2, 'professional')",
    [organizationId, professional.user.id]);
  await db.query(`INSERT INTO planning_recipients (id, organization_id, senior_id, name, consent_at, created_by)
    VALUES ($1, $2, $3, 'QR profile fixture', CURRENT_TIMESTAMP, $4)`,
  [recipientId, organizationId, senior.user.seniorId, professional.user.id]);
  await db.query(`INSERT INTO planning_visits
    (id, organization_id, recipient_id, assigned_user_id, scheduled_at, duration_minutes, visit_type, created_by, acceptance_status)
    VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, 30, 'Visite', $4, 'accepted')`,
  [visitId, organizationId, recipientId, professional.user.id]);

  assert.equal((await request('/api/home-visit-qr/rotate', { user: professional, method: 'POST' })).status, 403);
  const rotated = await request('/api/home-visit-qr/rotate', { user: senior, method: 'POST' });
  assert.equal(rotated.status, 200, JSON.stringify(rotated.data));
  assert.equal(rotated.data.token.length, 43);
  assert.equal(rotated.data.token.includes(senior.user.id), false);
  assert.equal(rotated.data.token.includes(senior.user.seniorId), false);
  const storedTokenHash = (await db.query(
    'SELECT token_hash FROM app_home_visit_qr_tokens WHERE senior_user_id = $1', [senior.user.id]
  )).rows[0].token_hash.trim();
  assert.match(storedTokenHash, /^[a-f0-9]{64}$/);
  assert.notEqual(storedTokenHash, rotated.data.token);
  assert.equal((await request('/api/planning/visits/qr-arrival', {
    user: senior, method: 'POST', body: { token: rotated.data.token }
  })).status, 403);
  assert.equal((await request('/api/planning/visits/qr-arrival', {
    user: professional, method: 'POST', body: { token: 'bad' }
  })).status, 400);
  assert.equal((await request('/api/planning/visits/qr-arrival', {
    user: otherProfessional, method: 'POST', body: { token: rotated.data.token }
  })).status, 409);

  const concurrentArrivals = await Promise.all([
    request('/api/planning/visits/qr-arrival', {
      user: professional, method: 'POST', body: { token: rotated.data.token }
    }),
    request('/api/planning/visits/qr-arrival', {
      user: professional, method: 'POST', body: { token: rotated.data.token }
    })
  ]);
  assert.deepEqual(concurrentArrivals.map(result => result.status).sort(), [200, 409]);
  assert.deepEqual(concurrentArrivals.find(result => result.status === 200).data, { stage: 'arrived' });
  assert.equal((await db.query(
    `SELECT practical_note FROM planning_visit_events WHERE visit_id = $1 AND event_type = 'arrived'`,
    [visitId]
  )).rows[0].practical_note, null);
  assert.equal((await request('/api/planning/visits/qr-arrival', {
    user: professional, method: 'POST', body: { token: rotated.data.token }
  })).status, 409);

  const oldToken = rotated.data.token;
  const replaced = await request('/api/home-visit-qr/rotate', { user: senior, method: 'POST' });
  assert.equal(replaced.status, 200);
  assert.equal((await request('/api/planning/visits/qr-arrival', {
    user: professional, method: 'POST', body: { token: oldToken }
  })).status, 404);
  assert.equal((await request('/api/home-visit-qr', { user: senior, method: 'DELETE' })).data.revoked, true);
  assert.equal((await request('/api/planning/visits/qr-arrival', {
    user: professional, method: 'POST', body: { token: replaced.data.token }
  })).status, 404);
});

test('visit comments stay private from seniors and are shared with authorized colleagues only by choice', async () => {
  const senior = await register('team-progress-senior@example.test', 'senior');
  const otherSenior = await register('team-progress-other-senior@example.test', 'senior');
  const aidant = await register('team-progress-aidant@example.test', 'aidant');
  const unrelatedAidant = await register('team-progress-unrelated-aidant@example.test', 'aidant');
  const own = await register('team-progress-own@example.test', 'pro');
  const colleague = await register('team-progress-colleague@example.test', 'pro');
  const stranger = await register('team-progress-stranger@example.test', 'pro');
  await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = ANY($1::uuid[])",
    [[own.user.id, colleague.user.id, stranger.user.id]]);
  const organization = randomUUID();
  const otherOrganization = randomUUID();
  const recipient = randomUUID();
  const otherRecipient = randomUUID();
  const otherOrganizationRecipient = randomUUID();
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  await db.query('INSERT INTO planning_organizations (id, name, coordinator_user_id) VALUES ($1, $2, $3)',
    [organization, 'Équipe fictive', own.user.id]);
  await db.query('INSERT INTO planning_organizations (id, name, coordinator_user_id) VALUES ($1, $2, $3)',
    [otherOrganization, 'Autre équipe fictive', colleague.user.id]);
  await db.query("INSERT INTO planning_org_members (organization_id, user_id, role) VALUES ($1, $2, 'professional')",
    [otherOrganization, colleague.user.id]);
  await db.query(`INSERT INTO planning_recipients (id, organization_id, senior_id, name, consent_at, created_by)
    VALUES ($1, $2, $3, 'Personne fictive', CURRENT_TIMESTAMP, $4)`,
  [otherOrganizationRecipient, otherOrganization, senior.user.seniorId, colleague.user.id]);
  for (const professional of [own, colleague, stranger]) {
    await db.query("INSERT INTO planning_org_members (organization_id, user_id, role) VALUES ($1, $2, 'professional')",
      [organization, professional.user.id]);
  }
  for (const [id, person] of [[recipient, senior], [otherRecipient, otherSenior]]) {
    await db.query(`INSERT INTO planning_recipients (id, organization_id, senior_id, name, consent_at, created_by)
      VALUES ($1, $2, $3, 'Personne fictive', CURRENT_TIMESTAMP, $4)`,
    [id, organization, person.user.seniorId, own.user.id]);
  }
  const ownVisit = randomUUID();
  const colleagueVisit = randomUUID();
  const otherVisit = randomUUID();
  const pendingVisit = randomUUID();
  const plannedVisit = randomUUID();
  const finishedVisit = randomUUID();
  const otherOrganizationVisit = randomUUID();
  await db.query(`INSERT INTO planning_visits
    (id, organization_id, recipient_id, assigned_user_id, scheduled_at, duration_minutes, visit_type, created_by, acceptance_status)
    VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, 30, 'Visite', $4, 'accepted')`,
  [otherOrganizationVisit, otherOrganization, otherOrganizationRecipient, colleague.user.id]);
  await db.query(`INSERT INTO planning_visit_events
    (id, visit_id, organization_id, recipient_id, user_id, event_type, practical_note, share_with_team)
    VALUES ($1, $2, $3, $4, $5, 'arrived', 'Autre équipe', TRUE)`,
  [randomUUID(), otherOrganizationVisit, otherOrganization, otherOrganizationRecipient, colleague.user.id]);
  for (const [id, personId, professional, status] of [
    [ownVisit, recipient, own, 'accepted'],
    [colleagueVisit, recipient, colleague, 'accepted'],
    [otherVisit, otherRecipient, colleague, 'accepted'],
    [pendingVisit, recipient, colleague, 'pending'],
    [plannedVisit, recipient, colleague, 'accepted'],
    [finishedVisit, recipient, colleague, 'accepted']
  ]) {
    await db.query(`INSERT INTO planning_visits
      (id, organization_id, recipient_id, assigned_user_id, scheduled_at, duration_minutes, visit_type, created_by, acceptance_status)
      VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, 30, 'Visite', $4, $5)`,
    [id, organization, personId, professional.user.id, status]);
  }
  await db.query("UPDATE planning_visits SET status = 'completed', completed_at = CURRENT_TIMESTAMP WHERE id = $1", [finishedVisit]);
  for (const [visitId, personId, type, note] of [
    [colleagueVisit, recipient, 'arrived', 'Note privée'],
    [otherVisit, otherRecipient, 'started', 'Autre personne'],
    [pendingVisit, recipient, 'completed', 'Visite non acceptée'],
    [finishedVisit, recipient, 'completed', 'Note confidentielle']
  ]) {
    await db.query(`INSERT INTO planning_visit_events
      (id, visit_id, organization_id, recipient_id, user_id, event_type, practical_note)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [randomUUID(), visitId, organization, personId, colleague.user.id, type, note]);
  }
  const progressPath = `/api/planning/visits/${colleagueVisit}/progress`;
  assert.equal((await request(progressPath, { user: colleague, body: {
    stage: 'started', note: 'Commentaire partagé', shareWithTeam: 'true'
  } })).status, 400);
  assert.equal((await request(progressPath, { user: colleague, body: {
    stage: 'started', note: 'Commentaire partagé', shareWithTeam: true
  } })).status, 200);
  const path = '/api/planning/today';
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, { user: senior })).status, 403);
  assert.deepEqual((await request(path, { user: stranger })).data.visits, []);
  let response = await request(path, { user: own });
  assert.equal(response.status, 200);
  assert.equal(response.data.visits.length, 1);
  const shared = response.data.visits[0].teamProgress;
  assert.equal(shared.length, 3);
  assert.deepEqual(new Set(shared.map(item => item.type)), new Set(['arrived', 'started', 'completed']));
  assert.deepEqual(Object.keys(shared[0]).sort(), ['createdAt', 'note', 'type']);
  assert.equal(shared.find(item => item.type === 'arrived').note, null);
  assert.equal(shared.find(item => item.type === 'started').note, 'Commentaire partagé');
  assert.doesNotMatch(JSON.stringify(shared), /Note privée|Autre personne|Visite non acceptée|Note confidentielle|Autre équipe/);
  const seniorFollowing = await request('/api/planning/following', { user: senior });
  const aidantFollowing = await request('/api/planning/following', { user: aidant, seniorId: senior.user.seniorId });
  assert.equal((await request('/api/planning/following', { user: unrelatedAidant, seniorId: senior.user.seniorId })).status, 403);
  const seniorProgress = seniorFollowing.data.visits.find(item => item.id === colleagueVisit).progress;
  const aidantProgress = aidantFollowing.data.visits.find(item => item.id === colleagueVisit).progress;
  assert.ok(seniorProgress.every(item => item.note === null));
  assert.equal(aidantProgress.find(item => item.type === 'arrived').note, 'Note privée');
  assert.equal(aidantProgress.find(item => item.type === 'started').note, 'Commentaire partagé');
  const visits = response.data.visits[0].teamVisits;
  assert.equal(visits.length, 3);
  assert.deepEqual(new Set(visits.map(item => item.status)), new Set(['planned', 'in_progress', 'completed']));
  assert.deepEqual(Object.keys(visits[0]).sort(), ['scheduledAt', 'status']);
  await db.query('DELETE FROM planning_org_members WHERE organization_id = $1 AND user_id = $2',
    [organization, colleague.user.id]);
  response = await request(path, { user: own });
  assert.deepEqual(response.data.visits[0].teamProgress, []);
  assert.deepEqual(response.data.visits[0].teamVisits, []);
  await db.query('UPDATE planning_recipients SET consent_revoked_at = CURRENT_TIMESTAMP WHERE id = $1', [recipient]);
  assert.deepEqual((await request(path, { user: own })).data.visits, []);
});

test('weather requires a valid session and valid coordinates and reports missing configuration', async () => {
  const senior = await register('weather-senior@example.test', 'senior');
  const aidant = await register('weather-aidant@example.test', 'aidant');
  const coordinates = { latitude: 48.86, longitude: 2.35 };
  assert.equal((await request('/api/weather', { body: coordinates })).status, 401);
  assert.equal((await request('/api/weather', { user: { token: 'a'.repeat(64) }, body: coordinates })).status, 401);
  assert.equal((await request('/api/weather', { user: senior, body: { latitude: 91, longitude: 2 } })).status, 400);
  for (const user of [senior, aidant]) {
    const response = await request('/api/weather', { user, body: coordinates });
    assert.equal(response.status, 503);
    assert.match(response.data.error, /pas encore configurée/);
  }
});

test('weather location is private, durable, validated, migrates once and is erased on closure', async () => {
  const senior = await register('weather-location@example.test', 'senior');
  const other = await register('weather-location-other@example.test', 'aidant');
  const professional = await register('weather-location-pro@example.test', 'pro');
  const location = { name: 'Lyon', latitude: 45.76, longitude: 4.84 };
  const put = (user, body) => request('/api/weather/location', { user, body, method: 'PUT' });
  assert.equal((await put(null, { location })).status, 401);
  assert.equal((await put({ token: 'a'.repeat(64) }, { location })).status, 401);
  assert.equal((await put(professional, { location })).status, 403);
  assert.equal((await put(senior, { location: { ...location, latitude: 91 } })).status, 400);
  assert.equal((await put(senior, {})).status, 400);
  assert.deepEqual((await put(senior, { location, migrate: true })).data.location, location);
  assert.deepEqual((await request('/api/auth/me', { user: senior })).data.user.weatherCommune, location);
  const login = await request('/api/auth/login', { body: { email: 'weather-location@example.test', password: 'a-test-password-123' } });
  assert.deepEqual(login.data.user.weatherCommune, location);
  assert.equal((await request('/api/auth/me', { user: other })).data.user.weatherCommune, null);
  assert.deepEqual((await put(senior, { location: { ...location, name: 'Paris' }, migrate: true })).data.location, location);
  assert.equal((await put(senior, { location: null })).data.location, null);
  assert.equal((await put(senior, { location, migrate: true })).data.location, null);
  assert.equal((await request('/api/auth/me', { user: senior })).data.user.weatherCommuneConfigured, true);
  await put(senior, { location });
  assert.equal((await request('/api/account/closure-request', { user: senior, body: { password: 'a-test-password-123' } })).status, 200);
  const saved = await db.query('SELECT weather_commune_name, weather_commune_latitude, weather_commune_longitude, weather_commune_updated_at FROM app_users WHERE id = $1', [senior.user.id]);
  assert.ok(Object.values(saved.rows[0]).every(value => value === null));
});

test('account municipality is required, private, validated and cleared on account closure', async () => {
  const accountCommune = { name: 'Lyon', code: '69123', latitude: 45.76, longitude: 4.84 };
  const base = {
    name: 'Compte météo', email: 'account-weather@example.test', password: 'a-test-password-123',
    role: 'senior', birthDate: '1950-06-15', acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION, requireAccountCommune: true,
    postalAddress: TEST_ADDRESS
  };
  const invalid = await request('/api/auth/register', {
    body: { ...base, email: 'invalid-weather@example.test', accountCommune: { ...accountCommune, latitude: 91 } }
  });
  assert.equal(invalid.status, 400);
  assert.equal((await request('/api/auth/register', { body: base })).status, 400);
  const created = await request('/api/auth/register', { body: { ...base, accountCommune } });
  assert.equal(created.status, 201);
  assert.deepEqual(created.data.user.accountCommune, accountCommune);
  const user = created.data;
  assert.deepEqual((await request('/api/auth/me', { user })).data.user.accountCommune, accountCommune);
  const login = await request('/api/auth/login', { body: { email: base.email, password: base.password } });
  assert.equal(login.status, 200);
  assert.deepEqual(login.data.user.accountCommune, accountCommune);
  const other = await register('other-weather@example.test', 'aidant');
  assert.equal((await request('/api/auth/me', { user: other })).data.user.accountCommune.name, 'Paris');
  assert.equal((await request('/api/account/closure-request', { user, body: { password: base.password } })).status, 200);
  const saved = await db.query(
    'SELECT account_commune_name, account_commune_code, account_commune_latitude, account_commune_longitude FROM app_users WHERE id = $1',
    [user.user.id]
  );
  assert.ok(Object.values(saved.rows[0]).every(value => value === null));
  const legacy = await request('/api/auth/register', {
    body: { ...base, email: 'legacy-weather@example.test', requireAccountCommune: undefined }
  });
  assert.equal(legacy.status, 201);
  assert.equal(legacy.data.user.accountCommune, null);
});

test('senior and caregiver accounts can register without a French municipality', async () => {
  for (const role of ['senior', 'aidant']) {
    const email = `without-municipality-${role}@example.test`;
    const body = {
      name: 'Compte sans commune', email, password: 'a-test-password-123',
      role, birthDate: '1950-06-15', acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION, requireAccountCommune: false,
      postalAddress: TEST_ADDRESS
    };
    const created = await request('/api/auth/register', { body });
    assert.equal(created.status, 201);
    assert.equal(created.data.user.accountCommune, null);
    const login = await request('/api/auth/login', { body: { email, password: body.password } });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.accountCommune, null);
  }
});

test('public registration requires a complete address for every account role', async () => {
  for (const role of ['senior', 'aidant', 'pro', 'establishment']) {
    const body = {
      name: 'Adresse Test', email: `address-required-${role}@example.test`,
      password: 'a-test-password-123', role, birthDate: '1950-06-15',
      acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION,
      ...(role === 'pro' ? { homeLatitude: 48.86, homeLongitude: 2.35, serviceRadiusKm: 30 } : {})
    };
    for (const postalAddress of [undefined, null, { ...TEST_ADDRESS, city: '' }]) {
      const result = await request('/api/auth/register', { body: { ...body, postalAddress, tabletInterest: 'none' } });
      assert.equal(result.status, 400);
      assert.match(result.data.error, /adresse postale/i);
    }
    const created = await request('/api/auth/register', { body: { ...body, postalAddress: TEST_ADDRESS } });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.deepEqual((await request('/api/account/tablet-interest', { user: created.data })).data.postalAddress, TEST_ADDRESS);
  }
});

test('tablet interest and address are private, editable and cleared on closure', async () => {
  const base = {
    name: 'Client tablette', email: 'tablet-buyer@example.test', password: 'a-test-password-123',
    role: 'establishment', birthDate: '1950-06-15', acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION
  };
  const postalAddress = { street: '  10 rue des Lilas  ', postalCode: '75001', city: 'Paris', country: 'France' };
  const expected = { ...postalAddress, street: '10 rue des Lilas' };
  for (const tabletInterest of ['none', 'purchase', 'purchase_premium', 'rental_premium']) {
    assert.equal((await request('/api/auth/register', { body: { ...base, tabletInterest } })).status, 400);
  }
  assert.equal((await request('/api/auth/register', {
    body: { ...base, tabletInterest: 'purchase', postalAddress: { ...postalAddress, country: '' } }
  })).status, 400);
  const created = await request('/api/auth/register', {
    body: { ...base, tabletInterest: 'purchase_premium', postalAddress }
  });
  assert.equal(created.status, 201);
  const user = created.data;
  assert.equal(user.user.postalAddress, undefined);
  assert.equal((await request('/api/account/tablet-interest')).status, 401);
  assert.deepEqual((await request('/api/account/tablet-interest', { user })).data, {
    tabletInterest: 'purchase_premium', postalAddress: expected
  });
  const other = await register('tablet-other@example.test', 'aidant');
  const admin = await register('tablet-admin@example.test', 'aidant');
  await db.query('UPDATE app_users SET delivery_street = NULL WHERE id = $1', [other.user.id]);
  const partialAddress = { ...TEST_ADDRESS, street: null };
  assert.deepEqual((await request('/api/account/tablet-interest', { user: other })).data.postalAddress, partialAddress);
  const details = await request(`/api/admin/accounts/${other.user.id}/details`, { user: admin, admin: true });
  assert.equal(details.status, 200);
  assert.deepEqual(details.data.account.deliveryAddress, partialAddress);
  await db.query('UPDATE app_users SET delivery_street = NULL, delivery_postal_code = NULL, delivery_city = NULL, delivery_country = NULL WHERE id = $1', [other.user.id]);
  assert.equal((await request('/api/auth/login', { body: { email: 'tablet-other@example.test', password: 'a-test-password-123' } })).status, 200);
  assert.equal((await request('/api/account/tablet-interest', { user: other })).data.postalAddress, null);
  assert.equal((await request('/api/account/tablet-interest', { user: other, body: { tabletInterest: 'none', postalAddress: null }, method: 'PUT' })).status, 200);
  assert.equal((await request('/api/admin/tablet-interests', { user: other })).status, 403);
  const list = await request('/api/admin/tablet-interests', { user: admin, admin: true });
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.interests.find(item => item.email === base.email).postalAddress, expected);
  const put = body => request('/api/account/tablet-interest', { user, body, method: 'PUT' });
  assert.equal((await put({ tabletInterest: 'rental_premium', postalAddress: null })).status, 400);
  assert.equal((await put({ tabletInterest: 'rental_premium', postalAddress: { ...postalAddress, city: '\u0000' } })).status, 400);
  assert.equal((await put({ tabletInterest: 'rental_premium', postalAddress })).status, 200);
  assert.equal((await request('/api/account/tablet-interest', { user })).data.tabletInterest, 'rental_premium');
  assert.equal((await put({ tabletInterest: 'none', postalAddress: null })).status, 200);
  assert.equal((await put({ tabletInterest: 'none', postalAddress: expected })).status, 200);
  assert.deepEqual((await request('/api/account/tablet-interest', { user })).data.postalAddress, expected);
  assert.equal((await request('/api/admin/tablet-interests', { user: admin, admin: true })).data.interests.some(item => item.email === base.email), false);
  assert.equal((await put({ tabletInterest: 'purchase', postalAddress })).status, 200);
  assert.equal((await request('/api/account/closure-request', { user, body: { password: base.password } })).status, 200);
  const saved = await db.query(
    'SELECT tablet_purchase_interest, delivery_street, delivery_postal_code, delivery_city, delivery_country FROM app_users WHERE id = $1',
    [user.user.id]
  );
  assert.equal(saved.rows[0].tablet_purchase_interest, 'none');
  assert.ok(Object.entries(saved.rows[0]).filter(([key]) => key.startsWith('delivery_')).every(([, value]) => value === null));
});

test('technical alerts require repeated server errors and deduplicate across processes', async () => {
  const admin = await register('alerts-admin@example.test', 'senior');
  const pool = { async connect() { return { query: db.query.bind(db), release() {} }; } };
  const monitor = createSiteMonitor();
  const sent = [];
  const notify = async (client, id, type, title, message, entityType, entityId) => {
    sent.push({ id, type, title, message, entityType, entityId });
  };
  const emails = new Set(['alerts-admin@example.test']);
  const now = new Date('2026-01-01T10:00:00Z');
  monitor.record(500, 'messagerie');
  monitor.record(503, 'messagerie');
  monitor.record(403, 'messagerie');
  assert.equal(await createSiteAlerts(pool, monitor, emails, notify, now), 0);
  monitor.record(502, 'messagerie');
  assert.equal(await createSiteAlerts(pool, monitor, emails, notify, now), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, admin.user.id);
  assert.equal(sent[0].type, 'site_error_alert');
  assert.match(sent[0].message, /messagerie/);
  assert.doesNotMatch(JSON.stringify(sent), /private|@|\/api\//);
  const secondProcess = createSiteMonitor();
  for (let i = 0; i < 3; i++) secondProcess.record(500, 'messagerie');
  assert.equal(await createSiteAlerts(pool, secondProcess, emails, notify, new Date('2026-01-01T10:29:00Z')), 0);
  assert.equal(await createSiteAlerts(pool, secondProcess, emails, notify, new Date('2026-01-01T10:30:00Z')), 1);
  const failingMonitor = createSiteMonitor();
  for (let i = 0; i < 3; i++) failingMonitor.record(500, 'agenda');
  await assert.rejects(createSiteAlerts(pool, failingMonitor, emails, async () => {
    throw new Error('Insertion impossible');
  }, now), /Insertion impossible/);
  assert.equal((await db.query("SELECT area FROM app_site_alert_state WHERE area = 'agenda'")).rows.length, 0);
  assert.equal(await createSiteAlerts(pool, failingMonitor, emails, notify, now), 1);
  await assert.rejects(createSiteAlerts(pool, secondProcess, new Set(['unknown@example.test']), notify),
    /Aucun compte administrateur actif/);
});

test('site diagnostics are restricted to administrators and share only anonymous counts', async () => {
  const admin = await register('monitor-admin@example.test', 'senior');
  const senior = await register('monitor-senior@example.test', 'senior');
  const path = '/api/admin/site-monitor';
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, { user: senior, admin: true })).status, 403);
  assert.equal((await request(path, { user: admin })).status, 403);
  assert.equal((await request('/api/messages/private-identifier')).status, 401);
  const metrics = await request(path, { user: admin, admin: true });
  assert.ok(metrics.data.byArea.messagerie.clientErrors >= 1);
  assert.doesNotMatch(JSON.stringify(metrics.data), /private-identifier/);
  assert.equal((await request(`${path}/review`, { user: admin, admin: true, body: {} })).status, 400);
  const capacityPath = '/api/admin/resource-capacity';
  assert.equal((await request(capacityPath)).status, 401);
  assert.equal((await request(capacityPath, { user: senior, admin: true })).status, 403);
  assert.equal((await request(capacityPath, { user: admin })).status, 403);
  const previousDatabaseLimit = process.env.DATABASE_STORAGE_LIMIT_BYTES;
  try {
    delete process.env.DATABASE_STORAGE_LIMIT_BYTES;
    const capacity = await request(capacityPath, { user: admin, admin: true });
    assert.equal(capacity.status, 200);
    assert.ok(Number.isFinite(Date.parse(capacity.data.sampledAt)));
    assert.match(capacity.data.processMemory.rssBytes, /^\d+$/);
    assert.match(capacity.data.processMemory.heapUsedBytes, /^\d+$/);
    assert.match(capacity.data.processMemory.heapTotalBytes, /^\d+$/);
    assert.match(capacity.data.database.usedBytes, /^\d+$/);
    assert.match(capacity.data.liaStorage.usedBytes, /^\d+$/);
    assert.match(capacity.data.liaStorage.conversationsBytes, /^\d+$/);
    assert.match(capacity.data.liaStorage.voiceJournalBytes, /^\d+$/);
    assert.match(capacity.data.liaStorage.wellbeingBytes, /^\d+$/);
    assert.match(capacity.data.liaStorage.profilesDocumentsBytes, /^\d+$/);
    assert.match(capacity.data.liaStorage.otherTablesBytes, /^\d+$/);
    assert.equal(
      BigInt(capacity.data.liaStorage.usedBytes),
      BigInt(capacity.data.liaStorage.conversationsBytes) +
        BigInt(capacity.data.liaStorage.voiceJournalBytes) +
        BigInt(capacity.data.liaStorage.wellbeingBytes) +
        BigInt(capacity.data.liaStorage.profilesDocumentsBytes) +
        BigInt(capacity.data.liaStorage.otherTablesBytes)
    );
    assert.equal(capacity.data.database.limitBytes, null);
    assert.equal(capacity.data.database.availableBytes, null);

    process.env.DATABASE_STORAGE_LIMIT_BYTES = String(BigInt(capacity.data.database.usedBytes) + 1000n);
    const configuredCapacity = await request(capacityPath, { user: admin, admin: true });
    assert.equal(configuredCapacity.status, 200);
    assert.equal(configuredCapacity.data.database.limitBytes, process.env.DATABASE_STORAGE_LIMIT_BYTES);
    assert.equal(configuredCapacity.data.database.availableBytes, '1000');
  } finally {
    if (previousDatabaseLimit === undefined) delete process.env.DATABASE_STORAGE_LIMIT_BYTES;
    else process.env.DATABASE_STORAGE_LIMIT_BYTES = previousDatabaseLimit;
  }

  const originalFetch = global.fetch;
  const oldKey = process.env.OPENAI_API_KEY;
  let payload;
  global.fetch = async (url, options) => {
    if (url === 'https://api.openai.com/v1/responses') {
      payload = JSON.parse(options.body);
      return new Response(JSON.stringify({ output_text: 'Vérifier les journaux techniques.' }), { status: 200 });
    }
    return originalFetch(url, options);
  };
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    const result = await request(`${path}/review`, {
      user: admin, admin: true, body: { confirmed: true, privateText: 'Ne pas transmettre' }
    });
    assert.equal(result.status, 200);
    assert.equal(result.data.review, 'Vérifier les journaux techniques.');
    assert.equal(payload.store, false);
    assert.deepEqual(JSON.parse(payload.input[0].content), result.data.metrics);
    assert.deepEqual(Object.keys(result.data.metrics).sort(),
      ['byArea', 'clientErrors', 'observedSince', 'requests', 'serverErrors', 'windowMinutes']);
    assert.deepEqual(Object.keys(result.data.metrics.byArea).sort(),
      ['agenda', 'annuaire', 'autres', 'connexion', 'messagerie', 'notifications']);
    assert.doesNotMatch(JSON.stringify(payload), /Ne pas transmettre|monitor-senior/);
  } finally {
    global.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  }
});

test('wellbeing check-in validates language and sends the selected language to the assistant', async () => {
  const senior = await register('english-wellbeing@example.test', 'senior');
  const legacySenior = await register('legacy-wellbeing@example.test', 'senior');
  const originalFetch = global.fetch;
  const oldKey = process.env.OPENAI_API_KEY;
  const originalEnabled = (await db.query('SELECT enabled FROM app_ai_settings WHERE id = 1')).rows[0].enabled;
  let payload;
  global.fetch = async (url, options) => {
    if (url === 'https://api.openai.com/v1/responses') {
      payload = JSON.parse(options.body);
      return new Response(JSON.stringify({ output_text: JSON.stringify({ safetyConcern: false }) }), { status: 200 });
    }
    return originalFetch(url, options);
  };
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    const body = { message: 'I feel okay.', recipientUserIds: [], shareConfirmed: false };
    const invalid = await request('/api/wellbeing/check-in', { user: senior, body: { ...body, language: 'xx' } });
    assert.equal(invalid.status, 400);
    await db.query('UPDATE app_ai_settings SET enabled = TRUE WHERE id = 1');
    const result = await request('/api/wellbeing/check-in', { user: senior, body: { ...body, language: 'en' } });
    assert.equal(result.status, 201);
    assert.equal(result.data.checkin.assistantReply,
      'Thank you for sharing how you feel. This automatic message is not medical advice. If you wish, you can talk it over with someone you trust.');
    assert.match(payload.instructions, /Analyze the check-in text only/);
    assert.deepEqual(payload.input, [{ role: 'user', content: 'I feel okay.' }]);
    const legacy = await request('/api/wellbeing/check-in', { user: legacySenior, body });
    assert.equal(legacy.status, 201);
    assert.match(payload.instructions, /Tu analyses uniquement le texte d’un check-in/);
  } finally {
    global.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    await db.query('UPDATE app_ai_settings SET enabled = $1 WHERE id = 1', [originalEnabled]);
  }
});

test('duplicate daily wellbeing check-ins are rejected before another AI assessment', async () => {
  const senior = await register('duplicate-wellbeing@example.test', 'senior');
  const originalFetch = global.fetch;
  const oldKey = process.env.OPENAI_API_KEY;
  const originalEnabled = (await db.query('SELECT enabled FROM app_ai_settings WHERE id = 1')).rows[0].enabled;
  const initialLockCount = wellbeingAdvisoryLockKeys.length;
  let modelRequests = 0;
  let lockCountWhenModelCalled = 0;
  global.fetch = async (url, options) => {
    if (url === 'https://api.openai.com/v1/responses') {
      modelRequests++;
      lockCountWhenModelCalled = wellbeingAdvisoryLockKeys.length;
      return new Response(JSON.stringify({
        output_text: JSON.stringify({ safetyConcern: false })
      }), { status: 200 });
    }
    return originalFetch(url, options);
  };
  process.env.OPENAI_API_KEY = 'test-key';
  await db.query('UPDATE app_ai_settings SET enabled = TRUE WHERE id = 1');
  try {
    const body = { message: 'Je me sens bien.', recipientUserIds: [], shareConfirmed: false };
    const first = await request('/api/wellbeing/check-in', { user: senior, body });
    const duplicate = await request('/api/wellbeing/check-in', { user: senior, body });

    assert.equal(first.status, 201);
    assert.equal(duplicate.status, 409);
    assert.equal(modelRequests, 1);
    assert.equal(lockCountWhenModelCalled, initialLockCount + 1);
    const lockKeys = wellbeingAdvisoryLockKeys.slice(initialLockCount);
    assert.equal(lockKeys.length, 2);
    assert.equal(lockKeys[0], lockKeys[1]);
    assert.match(lockKeys[0], new RegExp(`^wellbeing-checkin:${senior.user.id}:\\d{4}-\\d{2}-\\d{2}$`));
  } finally {
    global.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    await db.query('UPDATE app_ai_settings SET enabled = $1 WHERE id = 1', [originalEnabled]);
  }
});

test('a failed wellbeing assessment rolls back and allows a later retry', async () => {
  const senior = await register('retry-wellbeing@example.test', 'senior');
  const originalFetch = global.fetch;
  const oldKey = process.env.OPENAI_API_KEY;
  const originalEnabled = (await db.query('SELECT enabled FROM app_ai_settings WHERE id = 1')).rows[0].enabled;
  let modelRequests = 0;
  global.fetch = async (url, options) => {
    if (url === 'https://api.openai.com/v1/responses') {
      modelRequests++;
      if (modelRequests === 1) return new Response('', { status: 500 });
      return new Response(JSON.stringify({
        output_text: JSON.stringify({ safetyConcern: false })
      }), { status: 200 });
    }
    return originalFetch(url, options);
  };
  process.env.OPENAI_API_KEY = 'test-key';
  await db.query('UPDATE app_ai_settings SET enabled = TRUE WHERE id = 1');
  try {
    const body = { message: 'Je me sens bien.', recipientUserIds: [], shareConfirmed: false };
    const failed = await request('/api/wellbeing/check-in', { user: senior, body });
    const retried = await request('/api/wellbeing/check-in', { user: senior, body });

    assert.equal(failed.status, 502);
    assert.equal(retried.status, 201);
    assert.equal(modelRequests, 2);
    assert.equal((await db.query(
      'SELECT count(*)::int AS count FROM app_wellbeing_checkins WHERE user_id = $1',
      [senior.user.id]
    )).rows[0].count, 1);
  } finally {
    global.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    await db.query('UPDATE app_ai_settings SET enabled = $1 WHERE id = 1', [originalEnabled]);
  }
});

test('flagged wellbeing responses store fixed emergency guidance instead of model text', async () => {
  const senior = await register('flagged-wellbeing-senior@example.test', 'senior');
  const originalFetch = global.fetch;
  const oldKey = process.env.OPENAI_API_KEY;
  const originalEnabled = (await db.query('SELECT enabled FROM app_ai_settings WHERE id = 1')).rows[0].enabled;
  global.fetch = async (url, options) => {
    if (url === 'https://api.openai.com/v1/responses') {
      return new Response(JSON.stringify({
        output_text: JSON.stringify({
          safetyConcern: true
        })
      }), { status: 200 });
    }
    return originalFetch(url, options);
  };
  process.env.OPENAI_API_KEY = 'test-key';
  await db.query('UPDATE app_ai_settings SET enabled = TRUE WHERE id = 1');
  try {
    const result = await request('/api/wellbeing/check-in', {
      user: senior,
      body: { message: 'Je suis en danger.', recipientUserIds: [], shareConfirmed: false }
    });
    assert.equal(result.status, 201);
    assert.equal(result.data.checkin.safetyConcern, true);
    assert.equal(result.data.checkin.safetyCheckStatus, 'awaiting_response');
    assert.equal(result.data.checkin.assistantReply,
      'Si vous-même ou une autre personne est en danger immédiat, contactez les secours locaux ou demandez à une personne proche de le faire. L’application ne passe pas d’appel automatiquement.');
    assert.doesNotMatch(result.data.checkin.assistantReply, /112|médicament|appelé/i);

    await db.query(
      'UPDATE app_wellbeing_checkins SET assistant_reply = $1 WHERE id = $2',
      ['Unsafe legacy generated advice with an unverified phone number: 000-000-0000.', result.data.checkin.id]
    );
    const saved = await request('/api/wellbeing/check-in?language=en', { user: senior });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.checkin.assistantReply,
      'If you or someone else is in immediate danger, contact local emergency services or ask someone nearby to do so. The app will not place a call automatically.');
  } finally {
    global.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    await db.query('UPDATE app_ai_settings SET enabled = $1 WHERE id = 1', [originalEnabled]);
  }
});

test('caregivers can read only explicitly shared check-in text, never the AI reply', async () => {
  const senior = await register('shared-wellbeing-senior@example.test', 'senior');
  const aidant = await register('shared-wellbeing-aidant@example.test', 'aidant');
  await db.query(
    'INSERT INTO app_user_contacts (id, user_id, contact_user_id) VALUES ($1, $2, $3)',
    [randomUUID(), senior.user.id, aidant.user.id]
  );
  await db.query(
    `INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
     VALUES ($1, $2, $1)`,
    [aidant.user.id, senior.user.seniorId]
  );
  const privateCheckinId = randomUUID();
  const sharedCheckinId = randomUUID();
  await db.query(
    `INSERT INTO app_wellbeing_checkins
       (id, user_id, checkin_date, response, assistant_reply)
     VALUES
       ($1, $2, CURRENT_DATE - INTERVAL '1 day', 'Texte non partagé', 'Réponse IA privée'),
       ($3, $2, CURRENT_DATE, 'Texte partagé', 'Autre réponse IA privée')`,
    [privateCheckinId, senior.user.id, sharedCheckinId]
  );
  await db.query(
    'INSERT INTO app_wellbeing_checkin_shares (checkin_id, recipient_user_id) VALUES ($1, $2)',
    [sharedCheckinId, aidant.user.id]
  );

  const result = await request('/api/wellbeing/shared-check-ins', {
    user: aidant, seniorId: senior.user.seniorId
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.checkins.map(({ id, response }) => ({ id, response })), [
    { id: sharedCheckinId, response: 'Texte partagé' }
  ]);
  assert.deepEqual(Object.keys(result.data.checkins[0]).sort(), ['createdAt', 'id', 'response', 'seniorName']);
  assert.doesNotMatch(JSON.stringify(result.data), /Texte non partagé|Réponse IA privée|Autre réponse IA privée/);
});

test('a wellbeing response is shared with caregivers only after explicit confirmation', async () => {
  const senior = await register('confirm-wellbeing-senior@example.test', 'senior');
  const aidant = await register('confirm-wellbeing-aidant@example.test', 'aidant');
  await db.query(
    'INSERT INTO app_user_contacts (id, user_id, contact_user_id) VALUES ($1, $2, $3)',
    [randomUUID(), senior.user.id, aidant.user.id]
  );
  const originalFetch = global.fetch;
  const oldKey = process.env.OPENAI_API_KEY;
  const originalEnabled = (await db.query('SELECT enabled FROM app_ai_settings WHERE id = 1')).rows[0].enabled;
  let modelRequests = 0;
  global.fetch = async (url, options) => {
    if (url === 'https://api.openai.com/v1/responses') {
      modelRequests++;
      return new Response(JSON.stringify({
        output_text: JSON.stringify({ safetyConcern: false })
      }), { status: 200 });
    }
    return originalFetch(url, options);
  };
  process.env.OPENAI_API_KEY = 'test-key';
  await db.query('UPDATE app_ai_settings SET enabled = TRUE WHERE id = 1');
  try {
    const body = {
      message: 'Je me sens triste.',
      recipientUserIds: [aidant.user.id],
      shareConfirmed: false
    };
    const unconfirmed = await request('/api/wellbeing/check-in', { user: senior, body });
    assert.equal(unconfirmed.status, 400);
    assert.equal(modelRequests, 0);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM app_wellbeing_checkins WHERE user_id = $1',
      [senior.user.id])).rows[0].count, 0);

    const confirmed = await request('/api/wellbeing/check-in', {
      user: senior, body: { ...body, shareConfirmed: true }
    });
    assert.equal(confirmed.status, 201);
    assert.equal(confirmed.data.sharedWithCount, 1);
    assert.equal(modelRequests, 1);
    const share = await db.query(
      'SELECT checkin_id FROM app_wellbeing_checkin_shares WHERE recipient_user_id = $1',
      [aidant.user.id]
    );
    assert.equal(share.rows.length, 1);
    const notification = await db.query(
      'SELECT message FROM app_notifications WHERE user_id = $1 AND entity_id = $2',
      [aidant.user.id, confirmed.data.checkin.id]
    );
    assert.equal(notification.rows.length, 1);
    assert.equal(notification.rows[0].message, 'Un nouveau message est disponible dans l’application.');
    assert.doesNotMatch(notification.rows[0].message, /triste|confiance/i);
  } finally {
    global.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    await db.query('UPDATE app_ai_settings SET enabled = $1 WHERE id = 1', [originalEnabled]);
  }
});

test('task suggestion requires consent and an authorized profile without creating a task', async () => {
  const senior = await register('task-suggest-senior@example.test', 'senior');
  const aidant = await register('task-suggest-aidant@example.test', 'aidant');
  const unlinked = await register('task-suggest-unlinked@example.test', 'aidant');
  const pro = await register('task-suggest-pro@example.test', 'pro');
  await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [pro.user.id]);
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  const originalFetch = global.fetch, oldKey = process.env.OPENAI_API_KEY;
  const originalEnabled = (await db.query('SELECT enabled FROM app_ai_settings WHERE id = 1')).rows[0].enabled;
  let payload, count = 0;
  global.fetch = async (url, options) => {
    if (url === 'https://api.openai.com/v1/responses') {
      count++;
      payload = JSON.parse(options.body);
      return new Response(JSON.stringify({ output_text: JSON.stringify({ title: 'Acheter du pain', dueDate: null }) }), { status: 200 });
    }
    return originalFetch(url, options);
  };
  process.env.OPENAI_API_KEY = 'test-key';
  const endpoint = '/api/shared-tasks/suggestion';
  try {
    assert.equal((await request(endpoint, { body: { text: 'Pain', confirmed: true } })).status, 401);
    assert.equal((await request(endpoint, { user: pro, body: { text: 'Pain', confirmed: true } })).status, 403);
    assert.equal((await request(endpoint, { user: unlinked, body: { text: 'Pain', confirmed: true } })).status, 409);
    assert.equal((await request(endpoint, { user: unlinked, seniorId: senior.user.seniorId,
      body: { text: 'Pain', confirmed: true } })).status, 403);
    assert.equal((await request(endpoint, { user: senior, body: { text: 'Pain' } })).status, 400);
    assert.equal((await request(endpoint, { user: senior, body: { text: 'x'.repeat(1201), confirmed: true } })).status, 400);
    assert.equal(count, 0);
    await db.query('UPDATE app_ai_settings SET enabled = FALSE WHERE id = 1');
    assert.equal((await request(endpoint, { user: senior, body: { text: 'Pain', confirmed: true } })).status, 503);
    await db.query('UPDATE app_ai_settings SET enabled = TRUE WHERE id = 1');
    const before = (await db.query('SELECT COUNT(*)::int AS count FROM app_shared_tasks')).rows[0].count;
    for (const user of [senior, aidant]) {
      const response = await request(endpoint, { user, seniorId: senior.user.seniorId,
        body: { text: 'Acheter du pain', confirmed: true } });
      assert.equal(response.status, 200, JSON.stringify(response.data));
      assert.deepEqual(response.data.suggestion, { title: 'Acheter du pain', dueDate: null });
      assert.equal(payload.store, false);
      assert.deepEqual(payload.input, [{ role: 'user', content: 'Acheter du pain' }]);
    }
    const longNote = 'x'.repeat(1200);
    const longResponse = await request(endpoint, { user: senior, body: { text: longNote, confirmed: true } });
    assert.equal(longResponse.status, 200);
    assert.deepEqual(payload.input, [{ role: 'user', content: longNote }]);
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM app_shared_tasks')).rows[0].count, before);
  } finally {
    global.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    await db.query('UPDATE app_ai_settings SET enabled = $1 WHERE id = 1', [originalEnabled]);
  }
});

test('message writing assistance requires explicit confirmation and never sends the draft', async () => {
  const senior = await register('rewrite-senior@example.test', 'senior');
  const aidant = await register('rewrite-aidant@example.test', 'aidant');
  const professional = await register('rewrite-pro@example.test', 'pro');
  const originalFetch = global.fetch;
  const oldKey = process.env.OPENAI_API_KEY;
  let sentPayload;
  global.fetch = async (url, options) => {
    if (url === 'https://api.openai.com/v1/responses') {
      sentPayload = JSON.parse(options.body);
      return new Response(JSON.stringify({ output_text: 'Bonjour, comment allez-vous ?' }), { status: 200 });
    }
    return originalFetch(url, options);
  };
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    const path = '/api/messages/rewrite';
    const messageCount = (await db.query('SELECT COUNT(*)::int AS count FROM app_private_messages')).rows[0].count;
    assert.equal((await request(path, { user: aidant, body: { message: 'Bonjour', confirmed: true } })).status, 403);
    assert.equal((await request(path, { user: senior, body: { message: 'Bonjour' } })).status, 400);
    assert.equal((await request(path, { user: professional, body: { message: 'Bonjour', confirmed: true } })).status, 403);
    await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [professional.user.id]);
    assert.equal((await request(path, { user: professional, body: { message: 'Bonjour' } })).status, 400);
    assert.equal((await request(path, { user: senior, body: { message: 'a'.repeat(2001), confirmed: true } })).status, 400);
    await db.query('UPDATE app_ai_settings SET enabled = FALSE WHERE id = 1');
    assert.equal((await request(path, { user: senior, body: { message: 'Bonjour', confirmed: true } })).status, 503);
    await db.query('UPDATE app_ai_settings SET enabled = TRUE WHERE id = 1');
    const result = await request(path, { user: senior, body: { message: 'Bonjour, ça va ?', confirmed: true } });
    assert.equal(result.status, 200);
    assert.equal(result.data.suggestion, 'Bonjour, comment allez-vous ?');
    assert.equal(sentPayload.store, false);
    assert.deepEqual(sentPayload.input, [{ role: 'user', content: 'Bonjour, ça va ?' }]);
    const proResult = await request(path, { user: professional, body: { message: 'Je passe demain.', confirmed: true } });
    assert.equal(proResult.status, 200);
    assert.equal(proResult.data.suggestion, 'Bonjour, comment allez-vous ?');
    assert.equal(sentPayload.store, false);
    assert.deepEqual(sentPayload.input, [{ role: 'user', content: 'Je passe demain.' }]);
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM app_private_messages')).rows[0].count, messageCount);
  } finally {
    global.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    await db.query('UPDATE app_ai_settings SET enabled = TRUE WHERE id = 1');
  }
});

test('weekly family notes exclude other records and profiles and report truncation', async () => {
  const senior = await register('weekly-senior@example.test', 'senior');
  const aidant = await register('weekly-aidant@example.test', 'aidant');
  const unlinked = await register('weekly-unlinked@example.test', 'aidant');
  const stranger = await register('weekly-stranger@example.test', 'senior');
  const pro = await register('weekly-pro@example.test', 'pro');
  const seniorId = senior.user.seniorId;
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, seniorId]);
  await db.query(`INSERT INTO app_logs (senior_id, author_id, content, log_type, created_at)
    SELECT $1, 2, 'Nouvelle ' || n, 'family_note', CURRENT_TIMESTAMP
    FROM generate_series(1, 105) n`, [seniorId]);
  await db.query(`INSERT INTO app_logs (senior_id, author_id, content, log_type, created_at)
    SELECT $1, 3, 'Transmission', 'medical_report', CURRENT_TIMESTAMP
    FROM generate_series(1, 101)`, [seniorId]);
  await db.query(`INSERT INTO app_logs (senior_id, author_id, content, log_type, created_at)
    VALUES ($1, 2, 'Ancienne', 'family_note', CURRENT_TIMESTAMP - INTERVAL '8 days'),
           ($1, 2, 'Future', 'family_note', CURRENT_TIMESTAMP + INTERVAL '2 days'),
           ($2, 1, 'Autre profil', 'family_note', CURRENT_TIMESTAMP)`, [seniorId, stranger.user.seniorId]);
  await db.query(`INSERT INTO app_logs (senior_id, author_id, content, log_type, created_at)
    VALUES ($1, 2, 'Début semaine', 'family_note',
              (((CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Paris')::date - 6)::timestamp AT TIME ZONE 'Europe/Paris')),
           ($1, 2, 'Avant semaine', 'family_note',
              (((CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Paris')::date - 6)::timestamp AT TIME ZONE 'Europe/Paris') - INTERVAL '1 second')`, [seniorId]);

  assert.equal((await request('/api/logs/weekly-family')).status, 401);
  assert.equal((await request('/api/logs/weekly-family', { user: pro })).status, 403);
  assert.equal((await request('/api/logs/weekly-family', { user: unlinked, seniorId })).status, 403);
  const response = await request('/api/logs/weekly-family', { user: aidant, seniorId });
  assert.equal(response.status, 200);
  assert.equal(response.data.notes.length, 106);
  assert.equal(response.data.truncated, false);
  assert.ok(response.data.notes.some(note => note.content === 'Début semaine'));
  assert.ok(response.data.notes.every(note => note.log_type === 'family_note' && (note.content.startsWith('Nouvelle ') || note.content === 'Début semaine')));
  assert.match(response.data.start, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(response.data.end, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal((Date.parse(response.data.end) - Date.parse(response.data.start)) / 86400000, 6);
  assert.equal((await request('/api/logs/weekly-family', { user: stranger })).data.notes.length, 1);
  await db.query(`INSERT INTO app_logs (senior_id, author_id, content, log_type)
    SELECT $1, 2, 'Nouvelle supplémentaire', 'family_note' FROM generate_series(1, 894)`, [seniorId]);
  assert.equal((await request('/api/logs/weekly-family', { user: senior })).data.truncated, false);
  await db.query(`INSERT INTO app_logs (senior_id, author_id, content, log_type)
    VALUES ($1, 2, 'Dernière nouvelle', 'family_note')`, [seniorId]);
  const truncated = await request('/api/logs/weekly-family', { user: senior });
  assert.equal(truncated.data.notes.length, 1000);
  assert.equal(truncated.data.truncated, true);
  await db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1 AND senior_profile_id = $2', [aidant.user.id, seniorId]);
  assert.equal((await request('/api/logs/weekly-family', { user: aidant, seniorId })).status, 403);
});

test('journal attributes authenticated authors and pages privately through equal timestamps', async () => {
  const senior = await register('journal-author-senior@example.test', 'senior');
  const other = await register('journal-author-other@example.test', 'senior');
  const aidant = await register('journal-author-aidant@example.test', 'aidant');
  const seniorId = senior.user.seniorId;
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, seniorId]);
  await db.query(`INSERT INTO app_logs (senior_id, author_id, content, log_type, created_at)
    SELECT $1, 2, 'Ancienne ' || n, 'family_note', '2020-01-01T10:00:00Z'::timestamptz
    FROM generate_series(1, 101) n`, [seniorId]);
  const foreign = await db.query(`INSERT INTO app_logs (senior_id, author_id, content, log_type)
    VALUES ($1, 1, 'Autre carnet', 'family_note') RETURNING id`, [other.user.seniorId]);
  const created = await request('/api/logs', {
    user: aidant, seniorId, body: { content: 'Nouvelle authentifiée', log_type: 'family_note', author_user_id: other.user.id }
  });
  assert.equal(created.status, 201);
  const first = await request('/api/logs/all', { user: aidant, seniorId });
  assert.equal(first.status, 200);
  assert.equal(first.data.length, 100);
  assert.equal(first.data[0].author_name, aidant.user.name);
  assert.equal(first.data[0].author_photo_contact_id, aidant.user.id);
  assert.equal(first.data[1].author_name, null);
  assert.equal(first.data[1].author_id, 2);
  const next = await request(`/api/logs/all?before=${first.data[99].id}`, { user: aidant, seniorId });
  assert.equal(next.status, 200);
  assert.equal(next.data.length, 2);
  assert.equal(new Set([...first.data, ...next.data].map(item => String(item.id))).size, 102);
  assert.ok(next.data.every(item => item.author_name === null));
  const seniorBefore = await request('/api/logs/all', { user: senior });
  assert.equal(seniorBefore.data[0].author_photo_contact_id, null);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX4AAAAASUVORK5CYII=', 'base64');
  assert.equal((await fetch(`${baseUrl}/api/account/profile-photo`, {
    method: 'PUT', headers: { Authorization: `Bearer ${aidant.token}`, 'Content-Type': 'image/png' }, body: image
  })).status, 200);
  assert.equal((await request('/api/logs/all', { user: senior })).data[0].author_photo_contact_id, null);
  assert.equal((await request('/api/contacts', { user: senior, body: { contactUserId: aidant.user.id } })).status, 201);
  assert.equal((await request('/api/logs/all', { user: senior })).data[0].author_photo_contact_id, aidant.user.id);
  assert.equal((await request('/api/account/profile', {
    user: aidant, method: 'PUT', body: { civility: 'unspecified', shareAccountPhoto: false }
  })).status, 200);
  assert.equal((await request('/api/logs/all', { user: senior })).data[0].author_photo_contact_id, null);
  assert.equal((await request(`/api/logs/all?before=${foreign.rows[0].id}`, { user: aidant, seniorId })).status, 400);
  for (const cursor of ['-1', '0', '1.1', '9223372036854775808', 'abc']) {
    assert.equal((await request(`/api/logs/all?before=${cursor}`, { user: aidant, seniorId })).status, 400);
  }
  const weekly = await request('/api/logs/weekly-family', { user: senior });
  assert.equal(weekly.data.notes.find(note => note.content === 'Nouvelle authentifiée').author_name, aidant.user.name);
  const video = await request('/api/video/urgency', { user: aidant, seniorId, body: {} });
  assert.equal(video.status, 201);
  const videoLog = await db.query('SELECT author_user_id FROM app_logs WHERE senior_id = $1 AND content = $2',
    [seniorId, `Demande d’appel vidéo urgent : ${video.data.url}`]);
  assert.equal(videoLog.rows[0].author_user_id, aidant.user.id);
  await db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1 AND senior_profile_id = $2', [aidant.user.id, seniorId]);
  assert.equal((await request(`/api/logs/all?before=${first.data[99].id}`, { user: aidant, seniorId })).status, 403);
  assert.equal((await request('/api/account/closure-request', {
    user: aidant, body: { password: 'a-test-password-123' }
  })).status, 200);
  const stored = await db.query('SELECT author_user_id FROM app_logs WHERE id = $1', [created.data.id]);
  assert.equal(stored.rows[0].author_user_id, null);
  const erased = await db.query('SELECT author_user_id FROM app_logs WHERE senior_id = $1 AND content = $2',
    [seniorId, `Demande d’appel vidéo urgent : ${video.data.url}`]);
  assert.equal(erased.rows[0].author_user_id, null);
  const afterClosure = await request('/api/logs/all', { user: senior });
  assert.equal(afterClosure.data.find(note => note.content === 'Nouvelle authentifiée').author_name, null);
});

test('family photos require senior approval, active links and remain private between profiles', async () => {
  const senior = await register('album-senior@example.test', 'senior');
  const aidant = await register('album-aidant@example.test', 'aidant');
  const other = await register('album-other@example.test', 'aidant');
  const stranger = await register('album-stranger@example.test', 'senior');
  const seniorId = senior.user.seniorId;
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1), ($3, $2, $3)`, [aidant.user.id, seniorId, other.user.id]);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX4AAAAASUVORK5CYII=', 'base64');
  const headers = user => ({
    Authorization: `Bearer ${user.token}`,
    ...(user.user.role === 'aidant' ? { 'X-Senior-Profile-Id': seniorId } : {})
  });
  const upload = (user, body = image) => fetch(`${baseUrl}/api/family-album`, {
    method: 'POST', headers: { ...headers(user), 'Content-Type': 'image/png' }, body
  });
  assert.equal((await upload(aidant, Buffer.from('not an image'))).status, 400);
  assert.equal((await upload(aidant, Buffer.alloc(2 * 1024 * 1024 + 1))).status, 413);
  const response = await upload(aidant);
  assert.equal(response.status, 201);
  const photo = await response.json();
  assert.equal(photo.approved, false);
  const pendingAlbum = await request('/api/family-album', { user: aidant, seniorId });
  assert.equal(pendingAlbum.data.photos[0].authorRole, 'aidant');
  const path = `/api/family-album/${photo.id}/photo`;
  assert.equal((await request('/api/family-album', { user: other, seniorId })).data.photos.length, 0);
  assert.equal((await fetch(`${baseUrl}${path}`, { headers: headers(other) })).status, 404);
  assert.equal((await fetch(`${baseUrl}${path}`, { headers: headers(stranger) })).status, 404);
  assert.equal((await request(`/api/family-album/${photo.id}/approve`, { user: aidant, seniorId, body: {} })).status, 403);
  assert.equal((await request(`/api/family-album/${photo.id}/approve`, { user: senior, body: {} })).status, 200);
  const shared = await fetch(`${baseUrl}${path}`, { headers: headers(other) });
  assert.equal(shared.status, 200);
  assert.equal(shared.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await shared.arrayBuffer()), image);
  assert.equal((await request(`/api/family-album/${photo.id}`, { user: other, seniorId, method: 'DELETE' })).status, 404);
  await db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1 AND senior_profile_id = $2', [other.user.id, seniorId]);
  assert.equal((await fetch(`${baseUrl}${path}`, { headers: headers(other) })).status, 403);
  assert.equal((await request(`/api/family-album/${photo.id}`, { user: senior, method: 'DELETE' })).status, 200);
  assert.equal((await fetch(`${baseUrl}${path}`, { headers: headers(aidant) })).status, 404);
  const next = await (await upload(senior)).json();
  assert.equal(next.approved, true);
  await db.query(
    `INSERT INTO app_family_photos (id, senior_profile_id, author_user_id, content_type, file_data, approved)
     SELECT gen_random_uuid(), $1, $2, 'image/png', $3, TRUE FROM generate_series(1, 49)`,
    [seniorId, senior.user.id, image]
  );
  assert.equal((await upload(senior)).status, 409);
  assert.equal((await request('/api/account/closure-request', {
    user: senior, body: { password: 'a-test-password-123' }
  })).status, 200);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM app_family_photos WHERE senior_profile_id = $1', [seniorId])).rows[0].count, 0);
});

test('civility and private profile photos are saved, isolated and removed on account closure', async () => {
  const senior = await register('profile-senior@example.test', 'senior');
  const other = await register('profile-other@example.test', 'senior');
  const path = '/api/account/profile-photo';
  const headers = { Authorization: `Bearer ${senior.token}` };
  assert.equal(senior.user.civility, 'unspecified');
  assert.equal(senior.user.hasAccountPhoto, false);
  assert.equal((await request('/api/account/profile', { user: senior, method: 'PUT', body: { civility: 'invalid' } })).status, 400);
  assert.equal((await request('/api/account/profile', { user: senior, method: 'PUT', body: { civility: 'mrs' } })).status, 200);
  assert.equal((await request('/api/auth/me', { user: senior })).data.user.civility, 'mrs');
  const login = await request('/api/auth/login', { body: { email: 'profile-senior@example.test', password: 'a-test-password-123' } });
  assert.equal(login.data.user.civility, 'mrs');
  assert.equal((await fetch(`${baseUrl}${path}`)).status, 401);
  assert.equal((await fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${other.token}` } })).status, 404);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX4AAAAASUVORK5CYII=', 'base64');
  const upload = (body, contentType) => fetch(`${baseUrl}${path}`, {
    method: 'PUT', headers: { ...headers, 'Content-Type': contentType }, body
  });
  assert.equal((await upload(Buffer.from('not a photo'), 'image/png')).status, 400);
  assert.equal((await upload(image, 'image/svg+xml')).status, 400);
  assert.equal((await upload(Buffer.alloc(2 * 1024 * 1024 + 1), 'image/png')).status, 413);
  assert.equal((await upload(image, 'image/png')).status, 200);
  assert.equal((await request('/api/auth/me', { user: senior })).data.user.hasAccountPhoto, true);
  const photo = await fetch(`${baseUrl}${path}`, { headers });
  assert.equal(photo.headers.get('cache-control'), 'private, no-store');
  assert.equal(photo.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), image);
  assert.equal((await fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${other.token}` } })).status, 404);
  assert.equal((await fetch(`${baseUrl}${path}`, { method: 'DELETE', headers })).status, 200);
  assert.equal((await request('/api/auth/me', { user: senior })).data.user.hasAccountPhoto, false);
  assert.equal((await upload(image, 'image/png')).status, 200);
  assert.equal((await request('/api/account/closure-request', {
    user: senior, body: { password: 'a-test-password-123' }
  })).status, 200);
  const stored = await db.query('SELECT account_photo, account_photo_content_type, civility FROM app_users WHERE id = $1', [senior.user.id]);
  assert.deepEqual(stored.rows[0], { account_photo: null, account_photo_content_type: null, civility: 'unspecified' });
});

test('contact photos require sharing and a saved contact, and respect revocation', async () => {
  const owner = await register('photo-owner@example.test', 'aidant');
  const viewer = await register('photo-viewer@example.test', 'senior');
  const stranger = await register('photo-stranger@example.test', 'senior');
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX4AAAAASUVORK5CYII=', 'base64');
  const path = `/api/contacts/${owner.user.id}/photo`;
  const get = user => fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${user.token}` } });
  assert.equal(owner.user.shareAccountPhoto, true);
  assert.equal((await request('/api/auth/me', { user: owner })).data.user.shareAccountPhoto, true);
  assert.equal((await fetch(`${baseUrl}/api/account/profile-photo`, {
    method: 'PUT', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'image/png' }, body: image
  })).status, 200);
  assert.equal((await request('/api/contacts', { user: viewer, body: { contactUserId: owner.user.id } })).status, 201);
  assert.equal((await request('/api/contacts', { user: viewer })).data.contacts[0].hasSharedPhoto, true);
  const response = await get(viewer);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), image);
  assert.equal((await get(stranger)).status, 404);
  assert.equal((await request('/api/account/profile', {
    user: owner, method: 'PUT', body: { civility: 'mr', shareAccountPhoto: false }
  })).status, 200);
  assert.equal((await get(viewer)).status, 404);
  await createAuthService(new pg.Pool()).ensureSchema();
  assert.equal((await request('/api/auth/me', { user: owner })).data.user.shareAccountPhoto, false);
  const login = await request('/api/auth/login', { body: { email: 'photo-owner@example.test', password: 'a-test-password-123' } });
  assert.equal(login.data.user.shareAccountPhoto, false);
});

test('a professional photo is required for approval and is visible only to saved contacts', async () => {
  const admin = await register('photo-admin@example.test', 'senior');
  const professional = await register('photo-pro@example.test', 'pro');
  const senior = await register('photo-pro-viewer@example.test', 'senior');
  const stranger = await register('photo-pro-stranger@example.test', 'senior');
  const decision = () => request(`/api/admin/accounts/${professional.user.id}/verification`, {
    user: admin, admin: true, method: 'PATCH', body: { verificationStatus: 'approved' }
  });
  assert.equal((await decision()).status, 409);
  for (const type of ['identity', 'kbis']) {
    await db.query(
      `INSERT INTO app_professional_verification_documents (id, user_id, document_type, content_type, file_data)
       VALUES ($1, $2, $3, 'application/pdf', $4)`,
      [randomUUID(), professional.user.id, type, Buffer.from('%PDF-test')]
    );
  }
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX4AAAAASUVORK5CYII=', 'base64');
  const headers = { Authorization: `Bearer ${professional.token}` };
  assert.equal((await fetch(`${baseUrl}/api/account/profile-photo`, {
    method: 'PUT', headers: { ...headers, 'Content-Type': 'image/png' }, body: image
  })).status, 200);
  assert.equal((await decision()).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/account/profile-photo`, { method: 'DELETE', headers })).status, 403);
  assert.equal((await request('/api/contacts', { user: senior, body: { contactUserId: professional.user.id } })).status, 201);
  const photoPath = `${baseUrl}/api/contacts/${professional.user.id}/photo`;
  assert.equal((await fetch(photoPath, { headers: { Authorization: `Bearer ${senior.token}` } })).status, 200);
  assert.equal((await fetch(photoPath, { headers: { Authorization: `Bearer ${stranger.token}` } })).status, 404);
});

test('task reminders are opt-in, due in Paris, deduplicated and limited to active associations', async () => {
  const senior = await register('reminder-senior@example.test', 'senior');
  const aidant = await register('reminder-aidant@example.test', 'aidant');
  const other = await register('reminder-other@example.test', 'aidant');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1), ($3, $2, $3)`, [aidant.user.id, senior.user.seniorId, other.user.id]);
  const path = '/api/account/task-reminders';
  assert.equal((await request(path, { user: aidant })).data.enabled, false);
  assert.equal((await request(path, { user: senior })).status, 403);
  assert.equal((await request(path, { user: aidant, method: 'PUT', body: { enabled: 'yes' } })).status, 400);
  assert.equal((await request(path, { user: aidant, method: 'PUT', body: { enabled: true } })).status, 200);
  const task = await request('/api/shared-tasks', {
    user: senior, body: { title: 'Courses', dueDate: '2028-02-29' }
  });
  const pool = new pg.Pool();
  const sent = [];
  const notify = async (client, userId, type, title, message, entityType, entityId) =>
    sent.push({ userId, type, title, message, entityType, entityId });
  assert.equal(await createDueTaskReminder(pool, notify, new Date('2028-02-29T07:59:00Z')), false);
  await assert.rejects(createDueTaskReminder(pool, async () => { throw new Error('insertion failed'); },
    new Date('2028-02-29T08:00:00Z')), /insertion failed/);
  assert.equal(await createDueTaskReminder(pool, notify, new Date('2028-02-29T08:00:00Z')), true);
  assert.equal(await createDueTaskReminder(pool, notify, new Date('2028-02-29T08:01:00Z')), false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].userId, aidant.user.id);
  assert.equal(sent[0].entityId, task.data.id);
  assert.doesNotMatch(sent[0].message, /Courses/);
  await request(path, { user: other, method: 'PUT', body: { enabled: true } });
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP
    WHERE aidant_user_id = $1 AND senior_profile_id = $2`, [other.user.id, senior.user.seniorId]);
  assert.equal(await createDueTaskReminder(pool, notify, new Date('2028-02-29T10:00:00Z')), false);
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = NULL
    WHERE aidant_user_id = $1 AND senior_profile_id = $2`, [other.user.id, senior.user.seniorId]);
  await request(`/api/shared-tasks/${task.data.id}/claim`, {
    user: aidant, seniorId: senior.user.seniorId, method: 'POST'
  });
  assert.equal(await createDueTaskReminder(pool, notify, new Date('2028-02-29T10:00:00Z')), false);
  await request(`/api/shared-tasks/${task.data.id}`, { user: senior, method: 'PATCH', body: { completed: true } });
  assert.equal(await createDueTaskReminder(pool, notify, new Date('2028-02-29T10:00:00Z')), false);
});

test('unread message counts exclude inaccessible contacts and other accounts', async () => {
  const senior = await register('summary-senior@example.test', 'senior');
  const aidant = await register('summary-aidant@example.test', 'aidant');
  const other = await register('summary-other@example.test', 'aidant');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  await db.query(`INSERT INTO app_private_messages (id, sender_id, recipient_id, body)
    VALUES ($1, $2, $3, 'test'), ($4, $5, $3, 'inaccessible')`,
  [randomUUID(), senior.user.id, aidant.user.id, randomUUID(), other.user.id]);
  const path = '/api/messages/unread-count';
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, { user: aidant })).data.count, 1);
  assert.equal((await request(path, { user: senior })).data.count, 0);
  const inbox = await request('/api/messages/inbox', { user: aidant });
  assert.equal(inbox.status, 200);
  assert.deepEqual(inbox.data.messages.map(message => message.body), ['test']);
  assert.equal(inbox.data.messages[0].senderUserId, senior.user.id);
  assert.equal(inbox.data.messages[0].read, false);
  assert.equal((await request('/api/messages/inbox')).status, 401);
  assert.deepEqual((await request('/api/messages/inbox', { user: other })).data.messages, []);
  await db.query('UPDATE app_private_messages SET read_at = CURRENT_TIMESTAMP WHERE id = $1', [inbox.data.messages[0].id]);
  const openedMessage = (await request('/api/messages/inbox', { user: aidant })).data.messages[0];
  assert.equal(openedMessage.read, true);
  assert.ok(openedMessage.readAt);
  for (let index = 0; index < 21; index++) {
    await db.query(`INSERT INTO app_private_messages (id, sender_id, recipient_id, body, created_at)
                    VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP + $5::integer * INTERVAL '1 second')`,
      [randomUUID(), senior.user.id, aidant.user.id, `Message ${index}`, index]);
  }
  const recent = (await request('/api/messages/inbox', { user: aidant })).data.messages;
  assert.equal(recent.length, 20);
  assert.equal(recent[0].body, 'Message 20');
  assert.equal(recent[19].body, 'Message 1');
  const secondSenior = await register('summary-second-senior@example.test', 'senior');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, secondSenior.user.seniorId]);
  await db.query(`INSERT INTO app_private_messages (id, sender_id, recipient_id, body, created_at, read_at)
    VALUES ($1, $2, $3, 'Conversation précédente', CURRENT_TIMESTAMP - INTERVAL '1 day', NULL),
           ($4, $2, $3, 'Réponse lue', CURRENT_TIMESTAMP - INTERVAL '1 hour', CURRENT_TIMESTAMP)`,
  [randomUUID(), secondSenior.user.id, aidant.user.id, randomUUID()]);
  const conversations = await request('/api/messages/inbox?view=conversations', { user: aidant });
  assert.equal(conversations.status, 200);
  assert.equal(conversations.data.hasMore, false);
  assert.deepEqual(conversations.data.messages.map(message => message.body), ['Message 20', 'Réponse lue']);
  assert.equal(conversations.data.messages[0].unreadCount, 21);
  assert.equal(conversations.data.messages[1].read, true);
  assert.equal(conversations.data.messages[1].unreadCount, 1);
  assert.deepEqual((await request('/api/messages/inbox?view=conversations', { user: other })).data.messages, []);
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP
    WHERE aidant_user_id = $1`, [aidant.user.id]);
  assert.equal((await request(path, { user: aidant })).data.count, 0);
  assert.deepEqual((await request('/api/messages/inbox', { user: aidant })).data.messages, []);
});

test('inbox can prioritize older unread conversations without exposing inaccessible messages', async () => {
  const senior = await register('priority-inbox-senior@example.test', 'senior');
  const contacts = [];
  for (let index = 0; index < 21; index++) {
    const contact = await register(`priority-inbox-${index}@example.test`, 'aidant');
    contacts.push(contact);
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $1)`, [contact.user.id, senior.user.seniorId]);
    await db.query(`INSERT INTO app_private_messages (id, sender_id, recipient_id, body, created_at, read_at)
      VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP + $5::integer * INTERVAL '1 second',
        CASE WHEN $5::integer = 0 THEN NULL ELSE CURRENT_TIMESTAMP END)`,
    [randomUUID(), contact.user.id, senior.user.id, `Message ${index}`, index]);
  }
  const defaultInbox = await request('/api/messages/inbox?view=conversations', { user: senior });
  assert.equal(defaultInbox.data.hasMore, true);
  assert.equal(defaultInbox.data.messages.some(message => message.senderUserId === contacts[0].user.id), false);
  const priorityInbox = await request('/api/messages/inbox?view=conversations&unreadFirst=1', { user: senior });
  assert.equal(priorityInbox.status, 200);
  assert.equal(priorityInbox.data.hasMore, true);
  assert.equal(priorityInbox.data.messages.length, 20);
  assert.equal(priorityInbox.data.messages[0].senderUserId, contacts[0].user.id);
  assert.equal(priorityInbox.data.messages[0].unreadCount, 1);
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP
    WHERE aidant_user_id = $1 AND senior_profile_id = $2`, [contacts[0].user.id, senior.user.seniorId]);
  const suspended = await request('/api/messages/inbox?view=conversations&unreadFirst=1', { user: senior });
  assert.equal(suspended.data.messages.some(message => message.senderUserId === contacts[0].user.id), false);
});

test('key contacts are private to the senior and active caregivers, validated and removed on senior closure', async () => {
  const senior = await register('key-senior@example.test', 'senior');
  const other = await register('key-other@example.test', 'senior');
  const aidant = await register('key-aidant@example.test', 'aidant');
  const stranger = await register('key-stranger@example.test', 'aidant');
  const professional = await register('key-pro@example.test', 'pro');
  const options = { user: aidant, seniorId: senior.user.seniorId };
  const body = { name: '  Marie  ', description: '  Voisine ', phone: '+33 1 23-45.67.89' };
  assert.equal((await request('/api/key-contacts')).status, 401);
  assert.equal((await request('/api/key-contacts', { user: professional })).status, 403);
  assert.equal((await request('/api/key-contacts', options)).status, 403);
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1), ($1, $3, $1)`, [aidant.user.id, senior.user.seniorId, other.user.seniorId]);
  for (const phone of ['javascript:123', '12', '123#456', '+123+456', '+33 (0)1 23 45 67 89']) {
    assert.equal((await request('/api/key-contacts', { user: senior, body: { ...body, phone } })).status, 400);
  }
  assert.equal((await request('/api/key-contacts', { user: senior, body: { ...body, name: ' ' } })).status, 400);
  const created = await request('/api/key-contacts', { user: senior, body });
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.deepEqual((await request('/api/key-contacts', options)).data.contacts,
    [{ id, name: 'Marie', description: 'Voisine', phone: '+33123456789' }]);
  assert.deepEqual((await request('/api/key-contacts', { user: aidant, seniorId: other.user.seniorId })).data.contacts, []);
  assert.equal((await request(`/api/key-contacts/${id}`, {
    user: aidant, seniorId: other.user.seniorId, method: 'DELETE'
  })).status, 404);
  assert.equal((await request('/api/key-contacts', { user: stranger, seniorId: senior.user.seniorId })).status, 403);
  const aidantCreated = await request('/api/key-contacts', { ...options, body });
  assert.equal(aidantCreated.status, 201);
  assert.equal((await request(`/api/key-contacts/${aidantCreated.data.id}`, { ...options, method: 'DELETE' })).status, 200);
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP
    WHERE aidant_user_id = $1 AND senior_profile_id = $2`, [aidant.user.id, senior.user.seniorId]);
  assert.equal((await request('/api/key-contacts', options)).status, 403);
  assert.equal((await request(`/api/key-contacts/${id}`, { ...options, method: 'DELETE' })).status, 403);
  assert.equal((await request('/api/account/closure-request', {
    user: senior, body: { password: 'a-test-password-123' }
  })).status, 200);
  const remaining = await db.query('SELECT id FROM app_key_contacts WHERE senior_id = $1', [senior.user.seniorId]);
  assert.equal(remaining.rows.length, 0);
});

test('shared tasks are isolated by senior and require an active association', async () => {
  const senior = await register('task-senior@example.test', 'senior');
  const other = await register('task-other@example.test', 'senior');
  const aidant = await register('task-aidant@example.test', 'aidant');
  const stranger = await register('task-stranger@example.test', 'aidant');
  const guardian = await register('task-guardian@example.test', 'aidant', true);
  const options = { user: aidant, seniorId: senior.user.seniorId };
  assert.equal((await request('/api/shared-tasks')).status, 401);
  assert.equal((await request('/api/shared-tasks', { user: aidant })).status, 409);
  assert.equal((await request('/api/shared-tasks', options)).status, 403);
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1), ($1, $3, $1), ($4, $2, $4)`,
  [aidant.user.id, senior.user.seniorId, other.user.seniorId, guardian.user.id]);
  assert.equal((await request('/api/shared-tasks', { user: guardian, seniorId: senior.user.seniorId })).status, 403);
  assert.equal((await request('/api/shared-tasks', { user: senior, body: { title: '  ' } })).status, 400);
  assert.equal((await request('/api/shared-tasks', { user: senior, body: { title: 'x'.repeat(121) } })).status, 400);
  const created = await request('/api/shared-tasks', { user: senior, body: { title: '  Acheter du pain  ' } });
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.deepEqual((await request('/api/shared-tasks', options)).data.tasks,
    [{ id, title: 'Acheter du pain', completed: false, dueDate: null,
      assigned: false, assignedToMe: false, assignedToProfessional: null, assigneeName: null,
      assignmentStatus: 'unassigned', assignmentProposalId: null }]);
  const aidantCreated = await request('/api/shared-tasks', { ...options, body: { title: 'Appeler le voisin' } });
  assert.equal(aidantCreated.status, 201);
  assert.equal((await request('/api/shared-tasks', { user: senior })).data.tasks.length, 2);
  assert.equal((await request(`/api/shared-tasks/${aidantCreated.data.id}`, { ...options, method: 'DELETE' })).status, 200);
  assert.deepEqual((await request('/api/shared-tasks', { user: aidant, seniorId: other.user.seniorId })).data.tasks, []);
  assert.equal((await request(`/api/shared-tasks/${id}`, {
    user: aidant, seniorId: other.user.seniorId, method: 'PATCH', body: { completed: true }
  })).status, 404);
  assert.equal((await request(`/api/shared-tasks/${id}`, {
    ...options, method: 'PATCH', body: { completed: 'true' }
  })).status, 400);
  assert.equal((await request(`/api/shared-tasks/${id}`, {
    ...options, method: 'PATCH', body: { completed: true }
  })).status, 200);
  assert.equal((await request('/api/shared-tasks', { user: senior })).data.tasks[0].completed, true);
  assert.equal((await request('/api/shared-tasks', { user: stranger, seniorId: senior.user.seniorId })).status, 403);
  await db.query("UPDATE app_sessions SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE user_id = $1", [stranger.user.id]);
  assert.equal((await request('/api/shared-tasks', { user: stranger })).status, 401);
  await db.query('UPDATE app_users SET is_active = FALSE WHERE id = $1', [senior.user.id]);
  assert.equal((await request('/api/shared-tasks', options)).status, 403);
  await db.query('UPDATE app_users SET is_active = TRUE WHERE id = $1', [senior.user.id]);
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP
    WHERE aidant_user_id = $1 AND senior_profile_id = $2`, [aidant.user.id, senior.user.seniorId]);
  assert.equal((await request('/api/shared-tasks', options)).status, 403);
  assert.equal((await request(`/api/shared-tasks/${id}`, { ...options, method: 'DELETE' })).status, 403);
  assert.equal((await request(`/api/shared-tasks/${id}`, { user: senior, method: 'DELETE' })).status, 200);
  assert.equal((await request('/api/shared-tasks', { user: senior })).data.tasks.length, 0);
});

test('shared tasks can be claimed voluntarily without overwriting another person', async () => {
  const senior = await register('task-claim-senior@example.test', 'senior');
  const other = await register('task-claim-other@example.test', 'senior');
  const aidant = await register('task-claim-aidant@example.test', 'aidant');
  const second = await register('task-claim-second@example.test', 'aidant');
  for (const user of [aidant, second]) {
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $1), ($1, $3, $1)`, [user.user.id, senior.user.seniorId, other.user.seniorId]);
  }
  const firstOpts = { user: aidant, seniorId: senior.user.seniorId };
  const secondOpts = { user: second, seniorId: senior.user.seniorId };
  const id = (await request('/api/shared-tasks', { user: senior, body: { title: 'Faire les courses' } })).data.id;
  const claimPath = `/api/shared-tasks/${id}/claim`;
  assert.equal((await request(claimPath, { ...firstOpts, method: 'POST' })).status, 200);
  let task = (await request('/api/shared-tasks', firstOpts)).data.tasks[0];
  assert.equal(task.assigned, true);
  assert.equal(task.assignedToMe, true);
  assert.equal(task.assigneeName, aidant.user.name);
  task = (await request('/api/shared-tasks', secondOpts)).data.tasks[0];
  assert.equal(task.assignedToMe, false);
  assert.equal((await request(claimPath, { ...secondOpts, method: 'POST' })).status, 409);
  assert.equal((await request(claimPath, { ...secondOpts, method: 'DELETE' })).status, 409);
  assert.equal((await request(claimPath, { user: second, seniorId: other.user.seniorId, method: 'DELETE' })).status, 409);
  assert.equal((await request(claimPath, { ...firstOpts, method: 'DELETE' })).status, 200);
  assert.equal((await request(claimPath, { ...secondOpts, method: 'POST' })).status, 200);
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP
    WHERE aidant_user_id = $1 AND senior_profile_id = $2`, [second.user.id, senior.user.seniorId]);
  task = (await request('/api/shared-tasks', { user: senior })).data.tasks[0];
  assert.equal(task.assigned, true);
  assert.equal(task.assigneeName, null);
  assert.equal((await request(claimPath, { ...secondOpts, method: 'DELETE' })).status, 403);
  assert.equal((await request(claimPath, { user: senior, method: 'DELETE' })).status, 200);
  assert.equal((await request(claimPath, { user: senior, method: 'POST' })).status, 200);
  assert.equal((await request(`/api/shared-tasks/${id}`, {
    user: senior, method: 'PATCH', body: { completed: true }
  })).status, 200);
  assert.equal((await request(claimPath, { user: senior, method: 'DELETE' })).status, 200);
  assert.equal((await request(claimPath, { ...firstOpts, method: 'POST' })).status, 409);
});

test('shared task assignment only targets active associated accounts and does not overwrite assignments', async () => {
  const senior = await register('assign-senior@example.test', 'senior');
  const other = await register('assign-other@example.test', 'senior');
  const aidant = await register('assign-aidant@example.test', 'aidant');
  const second = await register('assign-second@example.test', 'aidant');
  const stranger = await register('assign-stranger@example.test', 'aidant');
  const guardian = await register('assign-guardian@example.test', 'aidant', true);
  const pro = await register('assign-pro@example.test', 'pro');
  for (const user of [aidant, second, guardian]) {
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $1)`, [user.user.id, senior.user.seniorId]);
  }
  const opts = { user: aidant, seniorId: senior.user.seniorId };
  const assignees = await request('/api/shared-tasks/assignees', opts);
  assert.equal(assignees.status, 200);
  assert.deepEqual(new Set(assignees.data.assignees.map(person => person.id)),
    new Set([senior.user.id, aidant.user.id, second.user.id]));
  assert.equal((await request('/api/shared-tasks/assignees', { user: stranger, seniorId: senior.user.seniorId })).status, 403);
  const id = (await request('/api/shared-tasks', { user: senior, body: { title: 'Courses' } })).data.id;
  const path = `/api/shared-tasks/${id}/assign`;
  const assign = (user, assigneeId, seniorId = senior.user.seniorId) =>
    request(path, { user, seniorId, body: { assigneeId } });
  assert.equal((await assign(aidant, 'bad-id')).status, 400);
  for (const user of [stranger, guardian, pro, other]) {
    assert.equal((await assign(aidant, user.user.id)).status, 403);
  }
  assert.equal((await assign(stranger, second.user.id)).status, 403);
  assert.equal((await assign(aidant, second.user.id)).status, 200);
  assert.equal((await assign(aidant, aidant.user.id)).status, 409);
  let task = (await request('/api/shared-tasks', { user: second, seniorId: senior.user.seniorId })).data.tasks[0];
  assert.equal(task.assignedToMe, true);
  assert.equal(task.assigneeName, second.user.name);
  assert.equal((await request(`/api/shared-tasks/${id}/claim`, {
    user: second, seniorId: senior.user.seniorId, method: 'DELETE'
  })).status, 200);
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP
    WHERE aidant_user_id = $1 AND senior_profile_id = $2`, [second.user.id, senior.user.seniorId]);
  assert.equal((await assign(aidant, second.user.id)).status, 403);
  assert.equal((await assign(aidant, senior.user.id)).status, 200);
  assert.equal((await request(`/api/shared-tasks/${id}/claim`, { user: senior, method: 'DELETE' })).status, 200);
  assert.equal((await request(`/api/shared-tasks/${id}`, {
    user: senior, method: 'PATCH', body: { completed: true }
  })).status, 200);
  assert.equal((await assign(aidant, aidant.user.id)).status, 409);
  task = (await request('/api/shared-tasks', opts)).data.tasks[0];
  assert.equal(task.assigned, false);
});

test('caregiver task proposals require an explicit current response and respect notification access', async () => {
  const senior = await register('proposal-senior@example.test', 'senior');
  const aidant = await register('proposal-aidant@example.test', 'aidant');
  const other = await register('proposal-other@example.test', 'aidant');
  for (const user of [aidant, other]) {
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $1)`, [user.user.id, senior.user.seniorId]);
  }
  const opts = { user: aidant, seniorId: senior.user.seniorId };
  const otherOpts = { user: other, seniorId: senior.user.seniorId };
  const id = (await request('/api/shared-tasks', { user: senior, body: { title: 'Tâche privée', dueDate: '2028-04-04' } })).data.id;
  const assign = () => request(`/api/shared-tasks/${id}/assign`, { user: senior, body: { assigneeId: aidant.user.id } });
  const respond = (options, proposalId, decision) => request(`/api/shared-tasks/${id}/respond`,
    { ...options, body: { proposalId, decision } });
  const list = async options => (await request('/api/shared-tasks', options)).data.tasks.find(task => task.id === id);
  const notices = async () => (await db.query(`SELECT id, title, message FROM app_notifications
    WHERE notification_type = 'task_assignment' AND entity_id = $1`, [id])).rows;
  assert.equal((await assign()).data.assignmentStatus, 'pending');
  assert.equal((await assign()).status, 409);
  assert.equal((await notices()).length, 1);
  const proposal = (await list(opts)).assignmentProposalId;
  assert.ok(proposal);
  assert.equal((await list(opts)).assignmentStatus, 'pending');
  assert.equal((await list(otherOpts)).assignmentProposalId, null);
  assert.doesNotMatch(JSON.stringify(await notices()), /Tâche privée/);
  assert.equal((await respond(otherOpts, proposal, 'accept')).status, 409);
  assert.equal((await respond(opts, proposal, 'yes')).status, 400);
  assert.equal((await respond({ user: senior }, proposal, 'accept')).status, 403);
  await request(`/api/shared-tasks/${id}`, { user: senior, method: 'PATCH', body: { completed: true } });
  assert.equal((await respond(opts, proposal, 'accept')).status, 409);
  await request(`/api/shared-tasks/${id}`, { user: senior, method: 'PATCH', body: { completed: false } });

  const context = {
    require: name => name === 'twilio' ? () => ({ messages: { create: async () => {} } }) : require(name),
    process: { env: { TWILIO_ACCOUNT_SID: 'test', TWILIO_AUTH_TOKEN: 'test',
      TWILIO_FROM_NUMBER: '+33123456789', PUBLIC_APP_URL: 'https://example.test' } },
    module: { exports: {} }, URL, console
  };
  vm.runInNewContext(`${fs.readFileSync(path.join(__dirname, '..', 'notification-delivery.js'), 'utf8')}
    this.checkDelivery = deliver;`, context);
  await db.query('UPDATE app_users SET sms_notifications_enabled = TRUE, notification_phone = $2 WHERE id = $1',
    [aidant.user.id, '+33612345678']);
  const check = notice => context.checkDelivery({ notification_type: 'task_assignment', notification_id: notice,
    entity_id: id, user_id: aidant.user.id, channel: 'sms', pool: { query: (sql, params) => db.query(sql, params) } });
  assert.equal(await check(proposal), true);
  await request('/api/account/task-reminders', { user: aidant, method: 'PUT', body: { enabled: true } });
  const sent = [];
  const notify = async (client, userId, type, title, message, entityType, entityId) => sent.push(entityId);
  assert.equal(await createDueTaskReminder(new pg.Pool(), notify, new Date('2028-04-04T08:00:00Z')), false);
  assert.equal((await respond(opts, proposal, 'decline')).data.assignmentStatus, 'declined');
  assert.equal((await list(opts)).assignmentStatus, 'declined');
  assert.equal((await list(opts)).assigned, false);
  assert.equal((await respond(opts, proposal, 'accept')).status, 409);
  assert.equal(await check(proposal), false);
  assert.equal((await assign()).status, 200);
  const secondProposal = (await list(opts)).assignmentProposalId;
  assert.notEqual(secondProposal, proposal);
  assert.equal(await check(proposal), false);
  assert.equal((await respond(opts, proposal, 'accept')).status, 409);
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP
    WHERE aidant_user_id = $1 AND senior_profile_id = $2`, [aidant.user.id, senior.user.seniorId]);
  assert.equal(await check(secondProposal), false);
  assert.equal((await respond(opts, secondProposal, 'accept')).status, 403);
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = NULL
    WHERE aidant_user_id = $1 AND senior_profile_id = $2`, [aidant.user.id, senior.user.seniorId]);
  assert.equal((await respond(opts, secondProposal, 'accept')).data.assignmentStatus, 'accepted');
  assert.equal(await check(secondProposal), false);
  assert.equal((await list(opts)).assignmentStatus, 'accepted');
  assert.equal(await createDueTaskReminder(new pg.Pool(), notify, new Date('2028-04-04T08:00:00Z')), true);
  assert.equal(await createDueTaskReminder(new pg.Pool(), notify, new Date('2028-04-04T08:01:00Z')), false);
  assert.deepEqual(sent, [id]);
  await request(`/api/shared-tasks/${id}/claim`, { user: senior, method: 'DELETE' });
  await db.query('UPDATE app_shared_tasks SET assignee_user_id = $1, assignment_status = NULL WHERE id = $2', [aidant.user.id, id]);
  await db.exec(authSchemaSql);
  assert.equal((await list(opts)).assignmentStatus, 'unknown');
  assert.equal((await respond(opts, secondProposal, 'accept')).status, 409);
  await request(`/api/shared-tasks/${id}/claim`, { user: senior, method: 'DELETE' });
  assert.equal((await request(`/api/shared-tasks/${id}/claim`, { ...opts, method: 'POST' })).status, 200);
  assert.equal((await list(opts)).assignmentStatus, 'accepted');
});

test('a senior shopping list is private by default and supports explicitly shared, versioned access', async () => {
  const senior = await register('shopping-senior@example.test', 'senior');
  const other = await register('shopping-other@example.test', 'senior');
  const aidant = await register('shopping-aidant@example.test', 'aidant');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  assert.equal((await request('/api/shopping-list')).status, 401);
  assert.equal((await request('/api/shopping-list', { user: aidant, seniorId: senior.user.seniorId })).status, 403);
  assert.equal((await request('/api/shopping-list', { user: senior, method: 'PUT', body: { content: 'x'.repeat(1801) } })).status, 400);
  assert.deepEqual((await request('/api/shopping-list/shared', { user: aidant })).data.lists, []);
  await request('/api/contacts', { user: senior, body: { contactUserId: aidant.user.id } });
  const saved = await request('/api/shopping-list', { user: senior, method: 'PUT', body: { content: 'Pain\nPommes', expectedRevision: 0 } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.revision, 1);
  assert.equal((await request('/api/shopping-list', { user: senior })).data.content, 'Pain\nPommes');
  assert.equal((await request('/api/shopping-list', { user: other })).data.content, '');
  assert.equal((await request('/api/shopping-list/shares', { user: aidant })).status, 403);
  assert.equal((await request('/api/shopping-list/shares', { user: senior, method: 'PUT', body: { recipientIds: [other.user.id] } })).status, 403);
  const shared = await request('/api/shopping-list/shares', { user: senior, method: 'PUT', body: { recipientIds: [aidant.user.id] } });
  assert.equal(shared.status, 200, JSON.stringify(shared.data));
  assert.deepEqual(shared.data.recipientIds, [aidant.user.id]);
  const aidantLists = await request('/api/shopping-list/shared', { user: aidant });
  assert.equal(aidantLists.status, 200);
  assert.equal(aidantLists.data.lists[0].seniorProfileId, senior.user.seniorId);
  assert.equal(aidantLists.data.lists[0].content, 'Pain\nPommes');
  assert.equal(aidantLists.data.lists[0].revision, 1);
  const collaborativeEdit = await request(`/api/shopping-list/shared/${senior.user.id}`, {
    user: aidant, method: 'PUT', body: { content: 'Pain\nPommes\nLait', expectedRevision: 1 }
  });
  assert.equal(collaborativeEdit.status, 200);
  assert.equal(collaborativeEdit.data.revision, 2);
  assert.equal((await request('/api/shopping-list', { user: senior })).data.content, 'Pain\nPommes\nLait');
  assert.equal((await request('/api/shopping-list', {
    user: senior, method: 'PUT', body: { content: 'Pain', expectedRevision: 1 }
  })).status, 409);
  assert.equal((await request('/api/shopping-list/shares', {
    user: senior, method: 'PUT', body: { recipientIds: [] }
  })).status, 200);
  assert.deepEqual((await request('/api/shopping-list/shared', { user: aidant })).data.lists, []);
  assert.equal((await request(`/api/shopping-list/shared/${senior.user.id}`, {
    user: aidant, method: 'PUT', body: { content: 'Lait', expectedRevision: 2 }
  })).status, 403);
  const sent = await request('/api/messages/multiple', { user: senior, body: {
    recipients: [aidant.user.id], message: 'Liste de courses :\nPain\nPommes\nLait'
  } });
  assert.equal(sent.status, 201);
  assert.equal((await request('/api/shopping-list', { user: senior, method: 'PUT', body: { content: 'Thé', expectedRevision: 2 } })).status, 200);
  const messages = await request(`/api/messages/${senior.user.id}`, { user: aidant });
  assert.equal(messages.data.messages[0].body, 'Liste de courses :\nPain\nPommes\nLait');
  assert.equal((await request('/api/account/closure-request', {
    user: senior, body: { password: 'a-test-password-123' }
  })).status, 200);
  assert.equal((await db.query('SELECT user_id FROM app_shopping_lists WHERE user_id = $1', [senior.user.id])).rows.length, 0);
  assert.equal((await db.query('SELECT owner_user_id FROM app_shopping_list_shares WHERE owner_user_id = $1', [senior.user.id])).rows.length, 0);
});

test('only tasks explicitly assigned to an available saved professional are shared', async () => {
  const senior = await register('professional-tasks-senior@example.test', 'senior');
  const other = await register('professional-tasks-other@example.test', 'senior');
  const aidant = await register('professional-tasks-aidant@example.test', 'aidant');
  const pro = await register('professional-tasks-pro@example.test', 'pro');
  const stranger = await register('professional-tasks-stranger@example.test', 'pro');
  await db.query("UPDATE app_users SET verification_status = 'approved', directory_listed = TRUE WHERE id = ANY($1::uuid[])",
    [[pro.user.id, stranger.user.id]]);
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  const opts = { user: aidant, seniorId: senior.user.seniorId };
  const task = await request('/api/shared-tasks', { ...opts, body: { title: 'Laver le sol', dueDate: '2028-03-01' } });
  const privateTask = await request('/api/shared-tasks', { user: senior, body: { title: 'Tâche familiale privée' } });
  const otherTask = await request('/api/shared-tasks', { user: other, body: { title: 'Autre personne' } });
  const assignPath = `/api/shared-tasks/${task.data.id}/assign`;
  assert.equal((await request(assignPath, { ...opts, body: { assigneeId: pro.user.id } })).status, 403);
  const taskNotices = () => db.query(
    `SELECT id, user_id, title, message FROM app_notifications
     WHERE notification_type = 'task_assignment' AND entity_id = $1`, [task.data.id]);
  assert.equal((await taskNotices()).rows.length, 0);
  assert.equal((await request(`/api/shared-directory/${pro.user.id}`, { user: senior, method: 'POST' })).status, 200);
  assert.ok((await request('/api/shared-tasks/assignees', opts)).data.assignees.some(person => person.id === pro.user.id));
  assert.equal((await request(assignPath, { ...opts, body: { assigneeId: pro.user.id } })).status, 200);
  const notices = (await taskNotices()).rows;
  assert.equal(notices.length, 1);
  assert.equal(notices[0].user_id, pro.user.id);
  assert.doesNotMatch(`${notices[0].title} ${notices[0].message}`, /Laver|professional-tasks/);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM app_notification_deliveries WHERE notification_id = $1',
    [notices[0].id])).rows[0].count, 3);
  assert.equal((await request(assignPath, { ...opts, body: { assigneeId: pro.user.id } })).status, 409);
  assert.equal((await taskNotices()).rows.length, 1);
  assert.ok((await request('/api/notifications', { user: pro })).data.notifications.some(item => item.id === notices[0].id));
  assert.ok(!(await request('/api/notifications', { user: stranger })).data.notifications.some(item => item.id === notices[0].id));
  const sent = [];
  const deliveryContext = {
    require: name => name === 'twilio' ? () => ({ messages: { create: async message => sent.push(message) } }) : require(name),
    process: { env: { TWILIO_ACCOUNT_SID: 'test', TWILIO_AUTH_TOKEN: 'test',
      TWILIO_FROM_NUMBER: '+33123456789', PUBLIC_APP_URL: 'https://example.test' } },
    module: { exports: {} }, URL, console
  };
  vm.runInNewContext(`${fs.readFileSync(path.join(__dirname, '..', 'notification-delivery.js'), 'utf8')}
    this.checkDelivery = deliver;`, deliveryContext);
  await db.query(
    'UPDATE app_users SET sms_notifications_enabled = TRUE, notification_phone = $2 WHERE id = $1',
    [pro.user.id, '+33612345678']
  );
  const checkDelivery = () => deliveryContext.checkDelivery({
    notification_type: 'task_assignment', notification_id: notices[0].id, entity_id: task.data.id,
    user_id: pro.user.id, channel: 'sms',
    pool: { query: (sql, params) => db.query(sql, params) }
  });
  assert.equal(await checkDelivery(), true);
  assert.doesNotMatch(sent[0].body, /Laver|professional-tasks/);
  assert.equal((await request(`/api/shared-tasks/${task.data.id}/claim`, { user: senior, method: 'DELETE' })).status, 200);
  assert.equal(await checkDelivery(), false);
  assert.equal((await request(assignPath, { ...opts, body: { assigneeId: pro.user.id } })).status, 200);
  assert.equal((await taskNotices()).rows.length, 2);
  await db.query('UPDATE app_users SET is_active = FALSE WHERE id = $1', [pro.user.id]);
  assert.equal(await checkDelivery(), false);
  await db.query('UPDATE app_users SET is_active = TRUE WHERE id = $1', [pro.user.id]);
  assert.equal((await request(`/api/shared-tasks/${privateTask.data.id}/assign`, {
    user: senior, body: { assigneeId: aidant.user.id }
  })).status, 200);
  assert.equal((await db.query(`SELECT count(*)::int AS count FROM app_notifications
    WHERE notification_type = 'task_assignment' AND entity_id = $1`, [privateTask.data.id])).rows[0].count, 1);
  let visible = await request('/api/intervention-tasks', { user: pro });
  assert.equal(visible.status, 200);
  assert.deepEqual(visible.data.tasks.map(item => item.id), [task.data.id]);
  assert.equal(visible.data.tasks[0].seniorName, senior.user.name);
  assert.deepEqual((await request('/api/intervention-tasks', { user: stranger })).data.tasks, []);
  assert.equal((await request('/api/shared-tasks', { user: pro })).status, 403);
  const update = id => request(`/api/intervention-tasks/${id}`, { user: pro, method: 'PATCH', body: { completed: true } });
  assert.equal((await update(privateTask.data.id)).status, 404);
  assert.equal((await update(otherTask.data.id)).status, 404);
  assert.equal((await update(task.data.id)).status, 200);
  assert.equal(await checkDelivery(), false);
  assert.equal((await request('/api/shared-tasks', opts)).data.tasks.find(item => item.id === task.data.id).completed, true);
  assert.equal((await request(`/api/shared-directory/${pro.user.id}`, { user: senior, method: 'DELETE' })).status, 200);
  assert.deepEqual((await request('/api/intervention-tasks', { user: pro })).data.tasks, []);
  assert.equal((await update(task.data.id)).status, 404);
  assert.equal((await request('/api/shared-tasks', opts)).data.tasks.find(item => item.id === task.data.id).assigned, false);
  assert.equal((await request(`/api/shared-directory/${pro.user.id}`, { user: senior, method: 'POST' })).status, 200);
  assert.deepEqual((await request('/api/intervention-tasks', { user: pro })).data.tasks, []);
  assert.equal((await request('/api/intervention-tasks', { user: senior })).status, 403);
});

test('shared task dates are optional, validated, editable and ordered by urgency', async () => {
  const senior = await register('task-date-senior@example.test', 'senior');
  const other = await register('task-date-other@example.test', 'senior');
  const aidant = await register('task-date-aidant@example.test', 'aidant');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1), ($1, $3, $1)`, [aidant.user.id, senior.user.seniorId, other.user.seniorId]);
  const opts = { user: aidant, seniorId: senior.user.seniorId };
  for (const dueDate of ['2025-02-29', '0000-01-01', '', 10]) {
    assert.equal((await request('/api/shared-tasks', { ...opts, body: { title: 'Tâche', dueDate } })).status, 400);
  }
  const makeTask = async (title, dueDate) =>
    (await request('/api/shared-tasks', { ...opts, body: { title, dueDate } })).data.id;
  const undated = await makeTask('Sans date', null);
  const later = await makeTask('Plus tard', '2028-03-01');
  const earlier = await makeTask('D’abord', '2028-02-29');
  let tasks = (await request('/api/shared-tasks', opts)).data.tasks;
  assert.deepEqual(tasks.map(task => [task.id, task.dueDate]),
    [[earlier, '2028-02-29'], [later, '2028-03-01'], [undated, null]]);
  const patch = (id, body, selected = opts) => request(`/api/shared-tasks/${id}`, {
    ...selected, method: 'PATCH', body
  });
  assert.equal((await patch(earlier, { dueDate: '2027-02-29' })).status, 400);
  assert.equal((await patch(earlier, { dueDate: '2027-01-01' },
    { user: aidant, seniorId: other.user.seniorId })).status, 404);
  assert.equal((await patch(earlier, { completed: true })).status, 200);
  assert.equal((await patch(later, { dueDate: null })).status, 200);
  assert.equal((await patch(undated, { dueDate: '2026-01-15' })).status, 200);
  tasks = (await request('/api/shared-tasks', { user: senior })).data.tasks;
  assert.deepEqual(tasks.map(task => [task.id, task.dueDate, task.completed]),
    [[undated, '2026-01-15', false], [later, null, false], [earlier, '2028-02-29', true]]);
});

test('all account roles store separate names without altering legacy accounts', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const email = `separate-name-${role}@example.test`;
    const body = {
      firstName: ' Marie Claire ', lastName: ' Dupont Martin ', email,
      password: 'a-test-password-123', role, birthDate: '1950-06-15', acceptedTerms: true,
      acceptedTermsVersion: TERMS_VERSION, postalAddress: TEST_ADDRESS
    };
    if (role === 'pro') Object.assign(body, { homeLatitude: 43.7, homeLongitude: 0.1, serviceRadiusKm: 30 });
    else body.accountCommune = { name: 'Paris', code: '75056', latitude: 48.86, longitude: 2.35 };
    const created = await request('/api/auth/register', { body });
    assert.equal(created.status, 201);
    assert.equal(created.data.user.name, 'Marie Claire Dupont Martin');
    assert.equal(created.data.user.firstName, 'Marie Claire');
    assert.equal(created.data.user.lastName, 'Dupont Martin');
    const authenticated = await request('/api/auth/me', { user: created.data });
    assert.equal(authenticated.data.user.firstName, 'Marie Claire');
    assert.equal(authenticated.data.user.lastName, 'Dupont Martin');
    const loggedIn = await request('/api/auth/login', { body: { email, password: body.password } });
    assert.equal(loggedIn.data.user.firstName, 'Marie Claire');
    assert.equal(loggedIn.data.user.lastName, 'Dupont Martin');
  }
  const legacy = await register('legacy-name@example.test', 'senior');
  assert.equal(legacy.user.name, 'legacy-name@example.test');
  assert.equal(legacy.user.firstName, null);
  assert.equal(legacy.user.lastName, null);
  for (const names of [{ firstName: 'Marie' }, { firstName: 'Marie', lastName: '  ' }]) {
    const result = await request('/api/auth/register', {
      body: { name: 'Ignored', ...names, email: 'invalid-name@example.test', password: 'a-test-password-123',
        role: 'senior', birthDate: '1950-06-15', acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION }
    });
    assert.equal(result.status, 400);
  }
});

test('invites seniors by email without granting access and reports delivery problems', async () => {
  const aidant = await register('invite-aidant@example.test', 'aidant');
  const existing = await register('invite-senior@example.test', 'senior');
  const path = '/api/senior-links/requests';
  const invite = email => request(path, { user: aidant, body: { email } });

  const missing = await invite('invite-new@example.test');
  const registered = await invite('invite-senior@example.test');
  assert.equal(missing.status, 202);
  assert.deepEqual(missing.data, registered.data);
  assert.deepEqual(sentInvitations.slice(-2), [
    { email: 'invite-new@example.test', url: 'https://generation-liaison.onrender.com/app-mobile.html#inscription' },
    { email: 'invite-senior@example.test', url: 'https://generation-liaison.onrender.com/app-mobile.html#inscription' }
  ]);
  assert.equal((await request('/api/senior-links', { user: existing })).data.requests.length, 1);
  assert.equal((await request('/api/logs/all', { user: aidant, seniorId: existing.user.seniorId })).status, 403);

  const count = sentInvitations.length;
  assert.match((await invite('invite-new@example.test')).data.message, /déjà été demandée récemment/);
  assert.equal(sentInvitations.length, count);

  emailConfigured = false;
  assert.match((await invite('invite-unconfigured@example.test')).data.message, /n’a pas été envoyé.*pas configuré/);
  emailConfigured = true;
  failInvitation = true;
  assert.match((await invite('invite-failure@example.test')).data.message, /n’a pas pu être envoyé/);
  failInvitation = false;
  const anotherAidant = await register('invite-retry-aidant@example.test', 'aidant');
  const retry = await request(path, { user: anotherAidant, body: { email: 'invite-failure@example.test' } });
  assert.match(retry.data.message, /transmis au service d’envoi/);

  const newSenior = await register('invite-new@example.test', 'senior');
  assert.equal((await request('/api/senior-links', { user: newSenior })).data.requests.length, 0);
  await request(path, { user: anotherAidant, body: { email: 'invite-new@example.test' } });
  assert.equal((await request('/api/senior-links', { user: newSenior })).data.requests.length, 1);
  assert.equal((await request('/api/logs/all', { user: anotherAidant, seniorId: newSenior.user.seniorId })).status, 403);
});

test('private messages require an active senior link and confirm reading only to the sender', async () => {
  const senior = await register('message-senior@example.test', 'senior');
  const aidant = await register('message-aidant@example.test', 'aidant');
  const stranger = await register('message-stranger@example.test', 'aidant');
  const messages = `/api/messages/${senior.user.id}`;
  assert.equal((await request(messages, { user: aidant, body: { message: 'Bonjour' } })).status, 403);
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  const contact = (await request('/api/messages/contacts', { user: senior })).data.contacts[0];
  assert.equal(contact.id, aidant.user.id);
  assert.equal(contact.canSend, true);
  assert.equal((await request(messages, { user: aidant, body: { message: '  ' } })).status, 400);
  assert.equal((await request(messages, { user: aidant, body: { message: 'x'.repeat(2001) } })).status, 400);
  const sent = await request(messages, { user: aidant, body: { message: ' Bonjour ! ' } });
  assert.equal(sent.status, 201);
  const own = (await request(messages, { user: aidant })).data.messages[0];
  assert.equal(own.body, 'Bonjour !');
  assert.equal(own.readAt, null);
  const inbox = await request('/api/notifications', { user: senior });
  const notification = inbox.data.notifications.find(item => item.entityId === sent.data.id);
  assert.equal(notification.senderUserId, aidant.user.id);
  assert.equal(notification.read, false);
  assert.equal((await request(`/api/notifications/open/${notification.id}`, { user: stranger })).status, 404);
  assert.equal((await request(`/api/notifications/open/${notification.id}`, { user: senior })).data.entityId, sent.data.id);
  const deliveries = await db.query('SELECT channel FROM app_notification_deliveries WHERE notification_id = $1', [notification.id]);
  assert.deepEqual(new Set(deliveries.rows.map(row => row.channel)), new Set(['push', 'sms', 'email']));
  assert.equal((await request(`/api/messages/${aidant.user.id}`, { user: stranger })).status, 403);
  assert.equal((await request(`/api/messages/${aidant.user.id}`, { user: senior })).data.messages[0].readAt, null);
  await db.query(`UPDATE app_private_messages SET created_at = CURRENT_TIMESTAMP - INTERVAL '1 day' WHERE id = $1`, [sent.data.id]);
  await db.query(`INSERT INTO app_private_messages (id, sender_id, recipient_id, body)
    SELECT gen_random_uuid(), $1, $2, 'nouveau' FROM generate_series(1, 100)`,
  [aidant.user.id, senior.user.id]);
  const focused = await request(`/api/messages/${aidant.user.id}?focus=${sent.data.id}`, { user: senior });
  assert.equal(focused.data.messages.length, 100);
  assert.equal(focused.data.hasMore, true);
  assert.ok(focused.data.messages.some(message => message.id === sent.data.id));
  const unreadPage = await request(`/api/messages/${aidant.user.id}?view=unread`, { user: senior });
  assert.equal(unreadPage.data.messages.length, 100);
  assert.equal(unreadPage.data.hasMore, true);
  assert.equal(unreadPage.data.messages.some(message => message.id === sent.data.id), false);
  assert.equal((await request(`/api/messages/${aidant.user.id}/read`, {
    user: senior, method: 'PATCH', body: { ids: [unreadPage.data.messages[0].id] }
  })).status, 200);
  const exactlyOnePage = await request(`/api/messages/${aidant.user.id}?view=unread`, { user: senior });
  assert.equal(exactlyOnePage.data.messages.length, 100);
  assert.equal(exactlyOnePage.data.hasMore, false);
  assert.ok(exactlyOnePage.data.messages.some(message => message.id === sent.data.id));
  assert.equal((await request(`/api/messages/${aidant.user.id}/read`, {
    user: senior, method: 'PATCH', body: { ids: unreadPage.data.messages.slice(1).map(message => message.id) }
  })).status, 200);
  await db.query(`INSERT INTO app_private_messages (id, sender_id, recipient_id, body)
    SELECT gen_random_uuid(), $1, $2, 'réponse' FROM generate_series(1, 101)`,
  [senior.user.id, aidant.user.id]);
  const oldForAidant = (await db.query(`SELECT id FROM app_private_messages
    WHERE sender_id = $1 AND recipient_id = $2 LIMIT 1`, [senior.user.id, aidant.user.id])).rows[0].id;
  await db.query(`UPDATE app_private_messages SET
    read_at = CASE WHEN id = $3 THEN NULL ELSE CURRENT_TIMESTAMP END,
    created_at = CASE WHEN id = $3 THEN CURRENT_TIMESTAMP - INTERVAL '2 days' ELSE created_at END
    WHERE sender_id = $1 AND recipient_id = $2`, [senior.user.id, aidant.user.id, oldForAidant]);
  const recentForAidant = await request(messages, { user: aidant });
  assert.equal(recentForAidant.data.messages.some(message => message.id === oldForAidant), false);
  const unreadForAidant = await request(`${messages}?view=unread`, { user: aidant });
  assert.deepEqual(unreadForAidant.data.messages.map(message => message.id), [oldForAidant]);
  assert.equal((await request(`${messages}?view=unread`, { user: stranger })).status, 403);
  const recentForSenior = await request(`/api/messages/${aidant.user.id}`, { user: senior });
  assert.equal(recentForSenior.data.messages.some(message => message.id === sent.data.id), false);
  const unreadForSenior = await request(`/api/messages/${aidant.user.id}?view=unread`, { user: senior });
  assert.deepEqual(unreadForSenior.data.messages.map(message => message.id), [sent.data.id]);
  assert.equal(unreadForSenior.data.hasMore, false);
  assert.equal((await request(`/api/messages/${aidant.user.id}?view=unread`, { user: stranger })).status, 403);
  assert.equal((await request(`/api/messages/${senior.user.id}/read`, {
    user: aidant, method: 'PATCH', body: { ids: [sent.data.id] }
  })).status, 200);
  assert.equal((await request(`${messages}?focus=${sent.data.id}`, { user: aidant })).data.messages.find(message => message.id === sent.data.id).readAt, null);
  assert.equal((await request(`/api/messages/${aidant.user.id}/read`, {
    user: senior, method: 'PATCH', body: { ids: [sent.data.id] }
  })).status, 200);
  const readFocus = await request(`/api/messages/${aidant.user.id}?focus=${sent.data.id}&view=unread`, { user: senior });
  assert.equal(readFocus.data.messages[0].id, sent.data.id);
  assert.ok(readFocus.data.messages[0].readAt);
  assert.ok((await request(`${messages}?focus=${sent.data.id}`, { user: aidant })).data.messages.find(message => message.id === sent.data.id).readAt);
  assert.equal((await request('/api/notifications', { user: senior })).data.notifications.find(item => item.id === notification.id).read, true);
  await db.query(`UPDATE app_users SET premium_status = 'active', premium_until = CURRENT_TIMESTAMP - INTERVAL '1 day' WHERE id = $1`, [senior.user.id]);
  assert.equal((await request(messages, { user: aidant, body: { message: 'Premium expiré' } })).status, 201);
  assert.equal((await request(`${messages}?focus=${sent.data.id}`, { user: aidant })).status, 200);
  await db.query(`UPDATE app_users SET premium_until = NULL WHERE id = $1`, [senior.user.id]);
  const reply = await request(`/api/messages/${aidant.user.id}`, { user: senior, body: { message: 'À bientôt' } });
  assert.equal(reply.status, 201);
  await db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1 AND senior_profile_id = $2',
    [aidant.user.id, senior.user.seniorId]);
  assert.deepEqual((await request('/api/messages/contacts', { user: senior })).data.contacts, []);
  assert.equal((await request(messages, { user: aidant })).status, 403);
  assert.equal((await request(messages, { user: aidant, body: { message: 'Après retrait' } })).status, 403);
  assert.equal((await request(`/api/messages/${senior.user.id}/read`, {
    user: aidant, method: 'PATCH', body: { ids: [reply.data.id] }
  })).status, 403);
});

test('read private messages can be removed only from each participant account', async () => {
  const senior = await register('delete-message-senior@example.test', 'senior');
  const aidant = await register('delete-message-aidant@example.test', 'aidant');
  const stranger = await register('delete-message-stranger@example.test', 'aidant');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  const sent = await request(`/api/messages/${senior.user.id}`, { user: aidant, body: { message: 'Bonjour' } });
  assert.equal(sent.status, 201);
  const id = sent.data.id;
  const recipientDelete = `/api/messages/${aidant.user.id}/${id}`;
  const senderDelete = `/api/messages/${senior.user.id}/${id}`;
  assert.equal((await request(recipientDelete, { user: senior, method: 'DELETE' })).status, 404);
  assert.equal((await request(senderDelete, { user: aidant, method: 'DELETE' })).status, 404);
  assert.equal((await request(recipientDelete, { user: stranger, method: 'DELETE' })).status, 403);
  assert.equal((await request(`/api/messages/${aidant.user.id}/read`, {
    user: senior, method: 'PATCH', body: { ids: [id] }
  })).status, 200);
  assert.equal((await request(recipientDelete, { user: senior, method: 'DELETE' })).status, 200);
  assert.deepEqual((await request(`/api/messages/${aidant.user.id}`, { user: senior })).data.messages, []);
  assert.deepEqual((await request('/api/messages/inbox', { user: senior })).data.messages, []);
  assert.equal((await request('/api/notifications', { user: senior })).data.notifications.some(item => item.entityId === id), false);
  assert.equal((await request(`/api/messages/${senior.user.id}`, { user: aidant })).data.messages[0].id, id);
  assert.equal((await request(recipientDelete, { user: senior, method: 'DELETE' })).status, 404);
  assert.equal((await request(senderDelete, { user: aidant, method: 'DELETE' })).status, 200);
  assert.deepEqual((await request(`/api/messages/${senior.user.id}`, { user: aidant })).data.messages, []);
});

test('a caregiver can scroll and remove a read message without removing the sender copy',
  { skip: !browserPath, timeout: 60000 }, async t => {
    const senior = await register('scroll-message-senior@example.test', 'senior');
    const aidant = await register('scroll-message-aidant@example.test', 'aidant');
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
    for (let i = 0; i < 12; i++) {
      assert.equal((await request(`/api/messages/${aidant.user.id}`, {
        user: senior, body: { message: `Message ${i} ${'texte '.repeat(20)}` }
      })).status, 201);
    }
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.viewport(375, 750);
    await page.fill('#auth-email', aidant.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.querySelector('#screen-aidant.active')", 30000);
    await page.evaluate("switchScreen('messages'); document.getElementById('message-details-aidant').open = true");
    await page.wait(`Array.from(document.getElementById('message-contact-aidant').options).some(o => o.value === '${senior.user.id}')`);
    await page.select('#message-contact-aidant', senior.user.id);
    await page.evaluate("ouvrirConversation('aidant')");
    await page.wait("document.querySelectorAll('#message-list-aidant [data-delete-message]').length === 12");
    assert.equal(await page.evaluate("(() => { const e = document.getElementById('message-list-aidant'); return e.scrollHeight > e.clientHeight && e.tabIndex === 0 && getComputedStyle(e).overflowY === 'auto'; })()"), true);
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('message-list-aidant')).overscrollBehaviorY"), 'auto');
    await page.evaluate(`window.confirm = () => true;
      window.originalMessageFetch = window.fetch;
      window.fetch = (...args) => {
        if (args[1]?.method === 'DELETE' && String(args[0]).includes('/api/messages/')) {
          return new Promise((resolve, reject) => {
            window.finishMessageDelete = () => window.originalMessageFetch(...args).then(resolve, reject);
          });
        }
        return window.originalMessageFetch(...args);
      };
      document.querySelector('#message-list-aidant [data-delete-message]').click();`);
    await page.wait("typeof window.finishMessageDelete === 'function'");
    await page.evaluate("ouvrirConversation('aidant')");
    await page.wait("document.querySelectorAll('#message-list-aidant [data-delete-message]').length === 12");
    await page.evaluate("window.finishMessageDelete()");
    await page.wait("document.querySelectorAll('#message-list-aidant [data-delete-message]').length === 11");
    assert.equal((await request(`/api/messages/${senior.user.id}`, { user: aidant })).data.messages.length, 11);
    assert.equal((await request(`/api/messages/${aidant.user.id}`, { user: senior })).data.messages.length, 12);
    await page.evaluate('window.fetch = window.originalMessageFetch');
    for (let remaining = 10; remaining >= 0; remaining--) {
      await page.evaluate("document.querySelector('#message-list-aidant [data-delete-message]').click()");
      await page.wait(`document.querySelectorAll('#message-list-aidant [data-delete-message]').length === ${remaining}`);
    }
    assert.match(await page.text('#message-list-aidant'), /Aucun message pour le moment/);
    assert.equal((await request(`/api/messages/${aidant.user.id}`, { user: senior })).data.messages.length, 12);
  });

test('all associated aidants exchange freely even as mutual contacts, without bypassing restrictions', async () => {
  const senior = await register('free-message-senior@example.test', 'senior');
  const aidant = await register('free-message-aidant@example.test', 'aidant');
  const second = await register('free-message-second@example.test', 'aidant');
  const guardian = await register('free-message-guardian@example.test', 'aidant', true);
  for (const person of [aidant, second, guardian]) {
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $1)`, [person.user.id, senior.user.seniorId]);
  }
  for (const [user, other] of [[senior, aidant], [aidant, senior]]) {
    await db.query('INSERT INTO app_user_contacts (id, user_id, contact_user_id) VALUES ($1, $2, $3)',
      [randomUUID(), user.user.id, other.user.id]);
  }
  const contacts = (await request('/api/messages/contacts', { user: senior })).data.contacts;
  assert.deepEqual(new Set(contacts.map(item => item.id)), new Set([aidant.user.id, second.user.id]));
  assert.ok(contacts.every(item => item.canSend));
  const aidantContact = (await request('/api/messages/contacts', { user: aidant })).data.contacts.find(item => item.id === senior.user.id);
  assert.equal(aidantContact.seniorProfileId, senior.user.seniorId);
  assert.equal((await request('/api/messages/contacts', { user: guardian })).status, 403);
  for (const person of [aidant, second]) {
    assert.equal((await request(`/api/messages/${person.user.id}`, {
      user: senior, body: { message: 'Bonjour' }
    })).status, 201);
    assert.equal((await request(`/api/messages/${senior.user.id}`, {
      user: person, body: { message: 'Bonjour' }
    })).status, 201);
  }
  assert.equal((await request(`/api/messages/${senior.user.id}`, {
    user: guardian, body: { message: 'Bonjour' }
  })).status, 403);
  assert.equal((await request(`/api/messages/${guardian.user.id}`, {
    user: senior, body: { message: 'Bonjour' }
  })).status, 403);
  await db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1', [aidant.user.id]);
  const suspendedContact = (await request('/api/messages/contacts', { user: senior })).data.contacts.find(item => item.id === aidant.user.id);
  assert.equal(suspendedContact.canSend, true);
  assert.equal((await request(`/api/messages/${aidant.user.id}`, {
    user: senior, body: { message: 'Lien suspendu' }
  })).status, 201);
  assert.equal((await request(`/api/contacts/${aidant.user.id}`, { user: senior, method: 'DELETE' })).status, 200);
  assert.equal((await request(`/api/messages/${aidant.user.id}`, {
    user: senior, body: { message: 'Contact retiré' }
  })).status, 403);
  await db.query('UPDATE app_users SET is_active = FALSE WHERE id = $1', [second.user.id]);
  assert.equal((await request(`/api/messages/${second.user.id}`, { user: senior })).status, 403);
  assert.equal((await request(`/api/messages/${senior.user.id}`, {
    user: second, body: { message: 'Compte désactivé' }
  })).status, 401);
});

test('contacts can exchange messages for free only after mutually adding each other', async () => {
  const senior = await register('message-contact-senior@example.test', 'senior');
  const professional = await register('message-contact-pro@example.test', 'senior');
  const stranger = await register('message-contact-outsider@example.test', 'senior');
  await db.query(`UPDATE app_users SET role = 'pro', verification_status = 'approved'
    WHERE id = $1`, [professional.user.id]);
  assert.equal((await request('/api/contacts', {
    user: senior, body: { email: ' MESSAGE-CONTACT-PRO@EXAMPLE.TEST ' }
  })).status, 201);
  assert.equal((await request(`/api/messages/${professional.user.id}`, {
    user: senior, body: { message: 'Bonjour' }
  })).status, 403);
  assert.equal((await request('/api/contacts', {
    user: professional, body: { email: 'message-contact-senior@example.test' }
  })).status, 201);
  assert.equal((await request('/api/messages/contacts', { user: professional })).data.contacts[0].canSend, true);
  const sent = await request(`/api/messages/${professional.user.id}`, { user: senior, body: { message: 'Bonjour' } });
  assert.equal(sent.status, 201);
  assert.equal((await request(`/api/messages/${senior.user.id}`, { user: professional, body: { message: 'Bonjour également' } })).status, 201);
  await db.query(`UPDATE app_users SET premium_until = CURRENT_TIMESTAMP - INTERVAL '1 day' WHERE id = $1`, [senior.user.id]);
  assert.equal((await request('/api/messages/contacts', { user: professional })).data.contacts[0].canSend, true);
  assert.equal((await request(`/api/messages/${senior.user.id}`, { user: professional, body: { message: 'Premium expiré' } })).status, 201);
  assert.equal((await request(`/api/messages/${senior.user.id}`, { user: stranger })).status, 403);
  assert.equal((await request(`/api/contacts/${professional.user.id}`, { user: senior, method: 'DELETE' })).status, 200);
  assert.equal((await request(`/api/messages/${professional.user.id}`, { user: senior })).status, 403);
});

test('a senior sends private copies only to explicitly authorized recipients', async () => {
  const senior = await register('group-senior@example.test', 'senior');
  const aidant1 = await register('group-aidant1@example.test', 'aidant');
  const aidant2 = await register('group-aidant2@example.test', 'aidant');
  const contact = await register('group-contact@example.test', 'senior');
  const stranger = await register('group-stranger@example.test', 'senior');
  for (const aidant of [aidant1, aidant2]) {
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  }
  assert.equal((await request('/api/contacts', { user: senior, body: { email: 'group-contact@example.test' } })).status, 201);
  assert.equal((await request('/api/contacts', { user: contact, body: { email: 'group-senior@example.test' } })).status, 201);
  const path = '/api/messages/multiple';
  const send = (user, recipients, message = 'Bonjour à tous') => request(path, { user, body: { recipients, message } });
  assert.equal((await send(aidant1, [senior.user.id])).status, 403);
  assert.equal((await send(senior, [])).status, 400);
  assert.equal((await send(senior, Array(21).fill(aidant1.user.id))).status, 400);
  assert.equal((await send(senior, [aidant1.user.id], ' ')).status, 400);
  assert.equal((await send(senior, [aidant1.user.id, aidant1.user.id])).status, 400);
  assert.equal((await send(senior, [aidant1.user.id, stranger.user.id])).status, 403);
  assert.equal((await send(senior, [aidant1.user.id, contact.user.id, stranger.user.id])).status, 403);
  let rows = await db.query('SELECT id FROM app_private_messages WHERE sender_id = $1', [senior.user.id]);
  assert.equal(rows.rows.length, 0);
  const result = await send(senior, [aidant1.user.id, aidant2.user.id]);
  assert.equal(result.status, 201);
  assert.equal(result.data.sent, 2);
  rows = await db.query('SELECT recipient_id, body FROM app_private_messages WHERE sender_id = $1', [senior.user.id]);
  assert.deepEqual(rows.rows.map(row => row.recipient_id).sort(), [aidant1.user.id, aidant2.user.id].sort());
  assert.ok(rows.rows.every(row => row.body === 'Bonjour à tous'));
  const conversation = await request(`/api/messages/${senior.user.id}`, { user: aidant1 });
  assert.equal(conversation.data.messages.length, 1);
  assert.equal(JSON.stringify(conversation.data).includes(aidant2.user.id), false);
  await db.query(`UPDATE app_users SET premium_status = 'active' WHERE id = ANY($1::uuid[])`,
    [[senior.user.id, contact.user.id]]);
  assert.equal((await send(senior, [aidant1.user.id, contact.user.id], 'Bonjour')).status, 201);
  await db.query(`UPDATE app_users SET premium_until = CURRENT_TIMESTAMP - INTERVAL '1 day' WHERE id = $1`, [contact.user.id]);
  assert.equal((await send(senior, [aidant1.user.id, contact.user.id], 'Accès expiré')).status, 201);
  assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM app_private_messages WHERE body = 'Accès expiré'")).rows[0].count, 2);
  await db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1', [aidant2.user.id]);
  assert.equal((await send(senior, [aidant1.user.id, aidant2.user.id], 'Refusé')).status, 403);
  assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM app_private_messages WHERE body = 'Refusé'")).rows[0].count, 0);
});

test('birthdays validate dates, recur annually and remind only the owner with their age', async () => {
  const senior = await register('birthday-senior@example.test', 'senior');
  const other = await register('birthday-other@example.test', 'senior');
  const create = body => request('/api/agenda/birthdays', { user: senior, body });
  assert.equal((await create({ name: '', birthDate: '2000-02-29' })).status, 400);
  assert.equal((await create({ name: 'Alice', birthDate: '2001-02-29' })).status, 400);
  assert.equal((await create({ name: 'Alice', birthDate: '9999-01-01' })).status, 400);
  assert.equal((await request('/api/agenda/birthdays', { body: { name: 'Alice', birthDate: '2000-02-29' } })).status, 401);
  const birthday = await create({ name: 'Alice', birthDate: '2000-02-29' });
  assert.equal(birthday.status, 201);
  const calendar = user => request('/api/planning/calendar?start=2025-02-27&end=2025-03-02', { user });
  const events = (await calendar(senior)).data.events;
  assert.equal(events.length, 1);
  assert.equal(events[0].title, 'Anniversaire de Alice');
  assert.equal(events[0].scheduledAt, '2025-02-28T08:00:00.000Z');
  assert.equal(events[0].conflict, false);
  assert.equal('birth_date' in events[0], false);
  assert.deepEqual((await calendar(other)).data.events, []);
  const pool = new pg.Pool();
  const sent = [];
  const notify = async (client, userId, type, title, message, entityType, entityId) => {
    await client.query(`INSERT INTO app_notifications
      (id, user_id, notification_type, title, message, entity_type, entity_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [randomUUID(), userId, type, title, message, entityType, entityId]);
    sent.push({ userId, type, title, message, entityType, entityId });
  };
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2025-02-28T07:59:00Z')), false);
  await assert.rejects(createDueBirthdayReminder(pool, async () => { throw new Error('insertion failed'); },
    new Date('2025-02-28T08:00:00Z')), /insertion failed/);
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2025-02-28T08:00:00Z')), true);
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2025-02-28T09:00:00Z')), false);
  assert.equal(sent[0].userId, senior.user.id);
  assert.equal(sent[0].entityId, birthday.data.id);
  assert.match(sent[0].message, /Alice.*25 ans/);
  assert.match((await request('/api/notifications', { user: senior })).data.notifications[0].message, /Alice.*25 ans/);
  assert.equal((await request('/api/notifications', { user: other })).data.notifications.length, 0);
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2028-02-28T09:00:00Z')), false);
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2028-02-29T08:00:00Z')), true);
  assert.match(sent[1].message, /28 ans/);
  assert.equal((await request(`/api/agenda/events/${birthday.data.id}`, { user: other, method: 'DELETE' })).status, 404);
  assert.equal((await request(`/api/agenda/events/${birthday.data.id}`, { user: senior, method: 'DELETE' })).status, 200);
  assert.equal((await request('/api/notifications', { user: senior })).data.notifications.length, 0);
  assert.equal(await createDueBirthdayReminder(pool, notify, new Date('2029-02-28T08:00:00Z')), false);
});

test('birthday creation checks the current civil date in the owner time zone', async t => {
  const east = await register('birthday-east-today@example.test', 'senior');
  const west = await register('birthday-west-today@example.test', 'senior');
  const legacy = await register('birthday-paris-today@example.test', 'senior');
  assert.equal((await request('/api/agenda/timezone', { user: east, method: 'PUT',
    body: { country: 'KI', timeZone: 'Pacific/Kiritimati' } })).status, 200);
  assert.equal((await request('/api/agenda/timezone', { user: west, method: 'PUT',
    body: { country: 'US', timeZone: 'America/Los_Angeles' } })).status, 200);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T10:00:00Z') });
  const create = (user, birthDate) => request('/api/agenda/birthdays', { user, body: { name: 'Alice', birthDate } });
  assert.equal((await create(east, '2027-01-02')).status, 201);
  assert.equal((await create(west, '2027-01-02')).status, 400);
  assert.equal((await create(legacy, '2027-01-02')).status, 400);
  t.mock.timers.setTime(Date.parse('2027-01-01T01:00:00Z'));
  assert.equal((await create(west, '2027-01-01')).status, 400);
  assert.equal((await create(legacy, '2027-01-01')).status, 201);
});

test('shared birthdays retain their civil date in each viewer time zone', async () => {
  const senior = await register('birthday-zone-owner@example.test', 'senior');
  const aidant = await register('birthday-zone-viewer@example.test', 'aidant');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  const created = await request('/api/agenda/birthdays', {
    user: senior, body: { name: 'Alice', birthDate: '2000-01-02' }
  });
  assert.equal(created.status, 201);
  const original = await db.query('SELECT starts_at FROM app_personal_events WHERE id = $1', [created.data.id]);
  assert.equal((await request('/api/agenda/timezone', { user: senior, method: 'PUT',
    body: { country: 'KI', timeZone: 'Pacific/Kiritimati' } })).status, 200);
  assert.equal((await request('/api/agenda/timezone', { user: aidant, method: 'PUT',
    body: { country: 'US', timeZone: 'America/Los_Angeles' } })).status, 200);
  const share = await request('/api/agenda/shares', { user: aidant, body: { ownerUserId: senior.user.id } });
  assert.equal(share.status, 201);
  assert.equal((await request(`/api/agenda/shares/${share.data.id}`, {
    user: senior, body: { decision: 'accept' }
  })).status, 200);
  const calendar = user => request('/api/planning/calendar?start=2027-01-02&end=2027-01-03', { user });
  const own = (await calendar(senior)).data.events.find(event => event.id === created.data.id);
  const shared = (await calendar(aidant)).data.events.find(event => event.id === created.data.id);
  assert.equal(own.scheduledAt, '2027-01-01T19:00:00.000Z');
  assert.equal(shared.scheduledAt, '2027-01-02T17:00:00.000Z');
  const previous = await request('/api/planning/calendar?start=2027-01-01&end=2027-01-02', { user: aidant });
  assert.equal(previous.data.events.some(event => event.id === created.data.id), false);
  const stored = await db.query('SELECT starts_at FROM app_personal_events WHERE id = $1', [created.data.id]);
  assert.equal(new Date(stored.rows[0].starts_at).toISOString(), new Date(original.rows[0].starts_at).toISOString());
});

test('personal appointments validate and store the requested reminder delay', async () => {
  const user = await register('agenda-reminders@example.test', 'senior');
  const base = { title: 'Rendez-vous', start: '2027-06-15T12:00:00Z', durationMinutes: 60 };
  for (const reminderMinutes of [0, 30, 61, '60', -60, 2880]) {
    assert.equal((await request('/api/agenda/events', { user, body: { ...base, reminderMinutes } })).status, 400);
  }
  for (const reminderMinutes of [null, 60, 120, 480, 720, 1440]) {
    const result = await request('/api/agenda/events', { user, body: { ...base, reminderMinutes } });
    assert.equal(result.status, 201);
    const { rows } = await db.query('SELECT reminder_minutes FROM app_personal_events WHERE id = $1', [result.data.id]);
    assert.equal(rows[0].reminder_minutes, reminderMinutes);
  }
  const legacy = await request('/api/agenda/events', { user, body: base });
  assert.equal(legacy.status, 201);
  assert.equal((await db.query('SELECT reminder_minutes FROM app_personal_events WHERE id = $1', [legacy.data.id])).rows[0].reminder_minutes, null);
});

test('a personal agenda reminder is visible and can be closed on the senior home page',
  { skip: !browserPath, timeout: 60000 }, async t => {
    const owner = await register('agenda-visible-owner@example.test', 'senior');
    const other = await register('agenda-visible-other@example.test', 'senior');
    const id = randomUUID();
    await db.query(`INSERT INTO app_notifications
      (id, user_id, notification_type, title, message, entity_type, entity_id)
      VALUES ($1, $2, 'agenda_reminder', 'Rappel de rendez-vous',
              'Votre rendez-vous « Consultation » est prévu le 15/06/2027 à 14:00 (heure de Paris).', 'personal_event', $3)`,
    [id, owner.user.id, randomUUID()]);
    assert.equal((await request('/api/notifications', { user: other })).data.notifications.some(item => item.id === id), false);
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
    await page.fill('#auth-email', owner.user.email);
    await page.fill('#auth-password', 'a-test-password-123');
    await page.click('#login-submit');
    await page.wait("document.querySelector('#notifications-senior .notification-card')?.textContent.includes('Consultation')", 30000);
    assert.match(await page.text('#notifications-senior'), /Rappel de rendez-vous/);
    assert.match(await page.text('#notifications-senior'), /Voir mon agenda/);
    assert.match(await page.text('#notifications-senior'), /15\/06\/2027 à 14:00 \(heure de Paris\)/);
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.match(await page.text('#notifications-senior'), /Appointment reminder/);
    assert.match(await page.text('#notifications-senior'), /Consultation/);
    assert.match(await page.text('#notifications-senior'), /View my calendar/);
    assert.match(await page.text('#notifications-senior'), /15\/06\/2027 at 14:00 \(Paris time\)/);
    await page.evaluate("window.generationLiaisonSetLanguage('fr')");
    if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
      await page.click('#device-permission-intro [onclick="terminerAutorisationsAppareil()"]');
    }
    await page.evaluate("document.querySelector('#notifications-senior .notification-card-close').click()");
    await page.wait("!document.querySelector('#notifications-senior .notification-card')", 30000);
    assert.equal((await request('/api/notifications', { user: owner })).data.notifications.find(item => item.id === id).read, true);
    await page.evaluate('chargerNotifications()');
    await page.wait("!document.querySelector('#notifications-senior .notification-card')", 30000);
  });

test('deleting a personal appointment removes its reminders only for its owner', async () => {
  const owner = await register('agenda-reminder-owner@example.test', 'senior');
  const other = await register('agenda-reminder-other@example.test', 'senior');
  const event = await request('/api/agenda/events', {
    user: owner, body: { title: 'Rendez-vous', start: '2027-06-15T12:00:00Z', durationMinutes: 60, reminderMinutes: 60 }
  });
  const notificationId = randomUUID();
  await db.query(`INSERT INTO app_notifications
    (id, user_id, notification_type, title, message, entity_type, entity_id)
    VALUES ($1, $2, 'agenda_reminder', 'Rappel', 'Rendez-vous', 'personal_event', $3)`,
  [notificationId, owner.user.id, event.data.id]);
  assert.equal((await request(`/api/agenda/events/${event.data.id}`, { user: other, method: 'DELETE' })).status, 404);
  assert.equal((await db.query('SELECT id FROM app_notifications WHERE id = $1', [notificationId])).rows.length, 1);
  assert.equal((await request(`/api/agenda/events/${event.data.id}`, { user: owner, method: 'DELETE' })).status, 200);
  assert.equal((await db.query('SELECT id FROM app_notifications WHERE id = $1', [notificationId])).rows.length, 0);
});

test('registration requires a birth date and adds it to the agenda and shared agenda', async () => {
  const base = {
    name: 'Naissance Test', email: 'birth-required@example.test', password: 'a-test-password-123',
    role: 'senior', acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION, postalAddress: TEST_ADDRESS
  };
  for (const birthDate of [undefined, '', '2001-02-29', '1899-12-31', '9999-01-01']) {
    assert.equal((await request('/api/auth/register', { body: { ...base, birthDate } })).status, 400);
  }
  const senior = await request('/api/auth/register', { body: { ...base, birthDate: '1950-06-15' } });
  assert.equal(senior.status, 201);
  const stored = await db.query('SELECT birth_date::text AS birth_date FROM app_users WHERE id = $1', [senior.data.user.id]);
  assert.equal(stored.rows[0].birth_date, '1950-06-15');
  const aidant = await register('birth-aidant@example.test', 'aidant');
  const path = '/api/planning/calendar?start=2031-06-14&end=2031-06-17';
  const own = (await request(path, { user: senior.data })).data.events;
  assert.deepEqual(own.map(event => [event.kind, event.title, event.recurrence]),
    [['personal', 'Anniversaire de Naissance Test', 'yearly']]);
  assert.equal('birth_date' in own[0], false);
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.data.user.seniorId]);
  const share = await request('/api/agenda/shares', { user: aidant, body: { ownerUserId: senior.data.user.id } });
  assert.equal((await request(`/api/agenda/shares/${share.data.id}`, { user: senior.data, body: { decision: 'accept' } })).status, 200);
  const shared = (await request(path, { user: aidant })).data.events.filter(event => event.kind === 'shared');
  assert.deepEqual(shared.map(event => event.title), ['Anniversaire de Naissance Test']);
});

test('recurring personal dates preserve Paris time, privacy and series deletion', async () => {
  const senior = await register('recurring-senior@example.test', 'senior');
  const other = await register('recurring-other@example.test', 'senior');
  const create = (title, start, recurrence) => request('/api/agenda/events', {
    user: senior, body: { title, start, durationMinutes: 30, recurrence }
  });
  assert.equal((await create('Invalide', '2024-01-01T10:00:00Z', 'daily')).status, 400);
  assert.equal((await create('Heure inexistante', '2024-03-31T02:30', 'weekly')).status, 400);
  const local = await create('Heure de Paris', '2024-03-25T10:00', 'none');
  assert.equal(local.status, 201);
  const weekly = await create('Rendez-vous régulier', '2024-03-24T09:00:00Z', 'weekly');
  const birthday = await create('Anniversaire', '2024-02-29T09:00:00Z', 'yearly');
  const monthly = await create('Fin du mois', '2024-01-31T09:00:00Z', 'monthly');
  assert.equal(weekly.status, 201);
  assert.equal(birthday.status, 201);
  assert.equal(monthly.status, 201);
  const calendar = (user, start, end) => request(`/api/planning/calendar?start=${start}&end=${end}`, { user });
  let result = await calendar(senior, '2024-03-24', '2024-04-02');
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.events.filter(event => event.id === weekly.data.id).map(event => event.scheduledAt),
    ['2024-03-24T09:00:00.000Z', '2024-03-31T08:00:00.000Z']);
  assert.equal(result.data.events.find(event => event.id === local.data.id).scheduledAt, '2024-03-25T09:00:00.000Z');
  assert.deepEqual((await calendar(other, '2024-03-24', '2024-04-02')).data.events, []);
  result = await calendar(senior, '2025-02-27', '2025-03-02');
  assert.deepEqual(result.data.events.filter(event => event.id === birthday.data.id).map(event => event.scheduledAt),
    ['2025-02-28T09:00:00.000Z']);
  assert.deepEqual(result.data.events.filter(event => event.id === monthly.data.id).map(event => event.scheduledAt),
    ['2025-02-28T09:00:00.000Z']);
  assert.equal((await request(`/api/agenda/events/${weekly.data.id}`, { user: other, method: 'DELETE' })).status, 404);
  assert.equal((await request(`/api/agenda/events/${weekly.data.id}`, { user: senior, method: 'DELETE' })).status, 200);
  assert.equal((await calendar(senior, '2024-03-24', '2024-04-02')).data.events.some(event => event.id === weekly.data.id), false);
  result = await request('/api/planning/calendar?next=1', { user: senior });
  assert.equal(result.status, 200);
  assert.ok(result.data.events[0]);
  assert.ok(new Date(result.data.events[0].scheduledAt) >= new Date());
});

test('next senior appointment uses confirmed own events without a 42-day limit', async () => {
  const senior = await register('next-senior@example.test', 'senior');
  const other = await register('next-other@example.test', 'senior');
  const aidant = await register('next-aidant@example.test', 'aidant');
  const pro = await register('next-pro@example.test', 'senior');
  await db.query(`UPDATE app_users SET role = 'pro', verification_status = 'approved'
    WHERE id = $1`, [pro.user.id]);
  await db.query('DELETE FROM app_personal_events WHERE owner_user_id = ANY($1)', [[senior.user.id, other.user.id]]);
  const path = '/api/planning/calendar?next=1';
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, { user: aidant })).status, 403);
  assert.deepEqual((await request(path, { user: senior })).data.events, []);
  const when = days => new Date(Date.now() + days * 86400000);
  const addEvent = (user, title, days) => db.query(
    `INSERT INTO app_personal_events (id, owner_user_id, title, starts_at, duration_minutes)
     VALUES ($1, $2, $3, $4, 30)`, [randomUUID(), user.user.id, title, when(days)]
  );
  await addEvent(senior, 'Passé', -1);
  await addEvent(other, 'Privé', 1);
  await addEvent(senior, 'Dans deux mois', 70);
  assert.equal((await request(path, { user: senior })).data.events[0].title, 'Dans deux mois');

  const pendingId = randomUUID();
  const confirmedId = randomUUID();
  await db.query(`INSERT INTO app_directory_bookings
    (id, requester_user_id, professional_user_id, senior_profile_id, scheduled_at, duration_minutes, status, hold_expires_at)
    VALUES ($1, $3, $4, $5, $6, 30, 'pending', CURRENT_TIMESTAMP + INTERVAL '1 day'),
           ($2, $3, $4, $5, $7, 30, 'confirmed', NULL)`,
    [pendingId, confirmedId, senior.user.id, pro.user.id, senior.user.seniorId, when(2), when(3)]);
  let result = await request(path, { user: senior });
  assert.equal(result.status, 200);
  assert.equal(result.data.events.length, 1);
  assert.equal(result.data.events[0].id, confirmedId);
  await addEvent(senior, 'Plus tôt', 1);
  result = await request(path, { user: senior });
  assert.equal(result.data.events[0].title, 'Plus tôt');
  assert.deepEqual((await request(path, { user: other })).data.events.map(event => event.title), ['Privé']);

  const organization = randomUUID();
  const recipient = randomUUID();
  const partner = randomUUID();
  const visit = randomUUID();
  const service = randomUUID();
  await db.query(`INSERT INTO planning_organizations (id, name, coordinator_user_id) VALUES ($1, 'Equipe', $2)`,
    [organization, pro.user.id]);
  await db.query(`INSERT INTO planning_org_members (organization_id, user_id, role) VALUES ($1, $2, 'professional')`,
    [organization, pro.user.id]);
  await db.query(`INSERT INTO planning_recipients (id, organization_id, senior_id, name, consent_at, created_by)
    VALUES ($1, $2, $3, 'Personne', CURRENT_TIMESTAMP, $4)`,
    [recipient, organization, senior.user.seniorId, pro.user.id]);
  await db.query(`INSERT INTO planning_visits
    (id, organization_id, recipient_id, assigned_user_id, scheduled_at, duration_minutes, visit_type, created_by, acceptance_status)
    VALUES ($1, $2, $3, $4, $5, 30, 'Visite prévue', $4, 'accepted')`,
    [visit, organization, recipient, pro.user.id, when(0.5)]);
  assert.equal((await request(path, { user: senior })).data.events[0].id, visit);
  await db.query(`INSERT INTO planning_service_partners
    (id, organization_id, user_id, service_type, display_name) VALUES ($1, $2, $3, 'hairdresser', 'Coiffure')`,
    [partner, organization, pro.user.id]);
  await db.query(`INSERT INTO planning_service_bookings
    (id, organization_id, recipient_id, partner_id, created_by, requested_at, status)
    VALUES ($1, $2, $3, $4, $5, $6, 'confirmed')`,
    [service, organization, recipient, partner, pro.user.id, when(0.25)]);
  assert.equal((await request(path, { user: senior })).data.events[0].id, service);
  await db.query('UPDATE planning_recipients SET consent_revoked_at = CURRENT_TIMESTAMP WHERE id = $1', [recipient]);
  assert.equal((await request(path, { user: senior })).data.events[0].title, 'Plus tôt');
});

async function verifyPublicOutingSaved(t, role) {
  const email = `outing-owner-${role}@example.test`;
  const user = await register(email, role);
  const other = await register(`outing-other-${role}@example.test`, 'senior');
  if (role === 'senior') {
    assert.equal((await request('/api/agenda/timezone', { user, method: 'PUT',
      body: { country: 'US', timeZone: 'America/Los_Angeles' } })).status, 200);
  }
  if (role === 'pro') {
    await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [user.user.id]);
  }
  if (role === 'aidant') {
    await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
      VALUES ($1, $2, $1)`, [user.user.id, other.user.seniorId]);
  }
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const hash = new URLSearchParams({ sortie: '1', titre: 'Vide-grenier', commune: 'Auch', jour: '2099-07-15' }).toString();
  const page = await browser.page(`${baseUrl}/app-mobile.html#${hash}`, "document.readyState === 'complete'");
  await page.viewport(390, 844);
  await page.reduceMotion();
  assert.equal(await page.evaluate("document.getElementById('public-event-login-hint').hidden"), false);
  assert.match(await page.text('#public-event-login-hint'), /Connectez-vous.*sortie choisie/u);
  await page.fill('#auth-email', email);
  await page.fill('#auth-password', 'a-test-password-123');
  await page.click('#login-submit');
  await page.wait("document.getElementById('public-event-offer')?.hidden === false && document.getElementById('screen-agenda')?.classList.contains('active')", 30000);
  if (role === 'senior') {
    assert.equal((await request('/api/auth/me', { user })).data.user.agendaTimeZone, 'America/Los_Angeles');
    assert.equal(await page.evaluate('connectedUser.agendaTimeZone'), 'America/Los_Angeles');
  }
  if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
    await page.click('#device-permission-intro button[onclick="terminerAutorisationsAppareil()"]');
  }
  assert.equal(await page.evaluate("document.getElementById('public-event-date').value"), '2099-07-15');
  assert.equal(await page.evaluate("document.getElementById('public-event-time').value"), '');
  const calendar = '/api/planning/calendar?start=2099-07-15&end=2099-07-16';
  assert.equal((await request(calendar, { user })).data.events.length, 0);
  await page.evaluate("document.getElementById('public-event-time').value = '14:30'");
  await page.fill('#public-event-duration', '90');
  await page.click('#public-event-offer-form button[type=submit]');
  await page.wait("document.getElementById('public-event-offer').hidden === true", 30000);
  const prepared = await page.evaluate(`(() => ({
    title: document.getElementById('personal-event-title').value,
    status: document.getElementById('public-event-offer-status').textContent,
    valid: document.getElementById('public-event-offer-form').checkValidity(),
    date: document.getElementById('public-event-date').value,
    time: document.getElementById('public-event-time').value,
    hidden: document.getElementById('public-event-offer').hidden
  }))()`);
  assert.equal(prepared.title, 'Vide-grenier — Auch', JSON.stringify({ prepared, errors: page.errors }));
  assert.equal(await page.evaluate("document.getElementById('personal-event-start').value"),
    role === 'senior' ? '2099-07-15T05:30' : '2099-07-15T14:30');
  assert.equal(await page.evaluate("document.getElementById('personal-event-duration').value"), '90');
  await page.click('#personal-event-date-button');
  assert.equal(await page.evaluate("document.activeElement.getAttribute('aria-pressed')"), 'true');
  assert.equal(await page.evaluate("document.activeElement.textContent"), '15');
  await page.pressKey('Escape', 27);
  assert.equal(await page.evaluate("document.getElementById('personal-event-datepicker').hidden"), true);
  assert.equal(await page.evaluate("document.activeElement.id"), 'personal-event-date-button');
  assert.equal(await page.evaluate("document.getElementById('personal-event-reminder').value"), '60');
  await page.evaluate("document.getElementById('personal-event-reminder').value = '120'");
  await page.fill('#personal-event-description', 'Documents à apporter');
  assert.equal((await request(calendar, { user })).data.events.length, 0);
  assert.equal(await page.evaluate("document.getElementById('agenda-calendar-details').open"), false);
  await page.click('#personal-event-form button[type=submit]');
  await page.wait("document.getElementById('personal-event-message').textContent.includes('Rendez-vous ajouté')", 30000);
  assert.equal(await page.evaluate("document.getElementById('personal-event-duration').value"), '60');
  await page.wait("document.getElementById('agenda-calendar-details').open && document.getElementById('calendar-selected-day').textContent.includes('Vide-grenier — Auch')", 30000);
  assert.match(await page.text('#calendar-selected-day'), /90 min/);
  assert.match(await page.text('#calendar-selected-day'), /Documents à apporter/);
  const saved = (await request(calendar, { user })).data.events;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].title, 'Vide-grenier — Auch');
  assert.equal(saved[0].scheduledAt, '2099-07-15T12:30:00.000Z');
  assert.equal(saved[0].durationMinutes, 90);
  assert.equal(saved[0].description, 'Documents à apporter');
  assert.equal((await db.query('SELECT reminder_minutes FROM app_personal_events WHERE id = $1', [saved[0].id])).rows[0].reminder_minutes, 120);
  assert.equal((await request(calendar, { user: other })).data.events.length, 0);
  let expectedEvents = 1;
  if (role === 'senior') {
    await page.click('#calendar-week');
    await page.wait("document.getElementById('calendar-week').getAttribute('aria-pressed') === 'true' && document.getElementById('calendar-selected-day').textContent.includes('Vide-grenier — Auch')");
    const calendarState = await page.evaluate("({ date: calendarDate, view: calendarView, title: document.getElementById('calendar-title').textContent })");
    await page.evaluate(`calendarEvents.push({ ...calendarEvents.find(event => event.title === 'Vide-grenier — Auch'), id: 'test-other-event', title: 'Autre rendez-vous' });
      renderCalendar();
      window.confirm = text => { window.agendaConfirm = text; return true; };
      window.originalAgendaFetch = window.fetch;
      window.fetch = (...args) => {
        if (String(args[0]).includes('/api/agenda/events/') && args[1]?.method === 'DELETE') {
          return new Promise((resolve, reject) => { window.rejectAgendaDelete = reject; });
        }
        return window.originalAgendaFetch(...args);
      };
      const remove = document.querySelector('#calendar-selected-day button[data-personal-event-id]');
      remove.focus();
      remove.click();`);
    assert.match(await page.evaluate('window.agendaConfirm'), /Supprimer ce rendez-vous/);
    assert.equal(await page.evaluate("document.activeElement.id"), 'calendar-title');
    assert.equal(await page.evaluate("document.querySelector('#calendar-selected-day button[data-personal-event-id]').getAttribute('aria-busy')"), 'true');
    assert.equal(await page.text('#calendar-selected-day button[data-personal-event-id]'), 'Suppression en cours…');
    await page.evaluate('renderCalendar()');
    assert.equal(await page.evaluate("(() => { const button = document.querySelector('#calendar-selected-day button[data-personal-event-id]'); return button.disabled && button.getAttribute('aria-busy') === 'true' && button.textContent === 'Suppression en cours…'; })()"), true);
    await page.evaluate("document.querySelector('#calendar-selected-day button[data-personal-event-id=\"test-other-event\"]').focus()");
    await page.evaluate("window.rejectAgendaDelete(new Error('Réseau interrompu')); window.fetch = window.originalAgendaFetch");
    await page.wait("document.getElementById('calendar-message').textContent.includes('n’a pas pu être confirmé')");
    assert.match(await page.text('#calendar-message'), /Réseau interrompu.*Actualiser/);
    assert.equal(await page.evaluate("document.querySelector('#calendar-selected-day button[data-personal-event-id]').disabled"), false);
    assert.equal(await page.evaluate("document.activeElement.dataset.personalEventId"), 'test-other-event');
    assert.equal(await page.evaluate(`(() => {
      const ack = document.querySelector('#calendar-selected-day button[data-deletion-ack]');
      const remove = document.querySelector('#calendar-selected-day button[data-personal-event-id="${saved[0].id}"]');
      return !!ack && ack.getAttribute('aria-describedby') === remove.getAttribute('aria-describedby') &&
        !!document.getElementById(ack.getAttribute('aria-describedby'));
    })()`), true);
    await db.query('UPDATE app_personal_events SET title = $1 WHERE id = $2', ['Vide-grenier actualisé', saved[0].id]);
    await page.click('#calendar-refresh');
    await page.wait("document.getElementById('calendar-selected-day').textContent.includes('Vide-grenier actualisé')");
    assert.deepEqual(await page.evaluate("({ date: calendarDate, view: calendarView, title: document.getElementById('calendar-title').textContent })"), calendarState);
    assert.equal(await page.evaluate("document.getElementById('calendar-week').getAttribute('aria-pressed')"), 'true');
    assert.equal(await page.evaluate(`calendarUncertainDeletions.has('${saved[0].id}')`), true);
    await page.click('#calendar-selected-day button[data-deletion-ack]');
    assert.equal(await page.evaluate(`calendarUncertainDeletions.has('${saved[0].id}')`), false);
    assert.equal(await page.evaluate("document.activeElement.id"), 'calendar-title');
    assert.deepEqual(await page.evaluate("({ date: calendarDate, view: calendarView, title: document.getElementById('calendar-title').textContent })"), calendarState);
    assert.equal((await request(calendar, { user })).data.events.length, 1);
    await page.evaluate(`window.fetch = (...args) => {
      if (String(args[0]).includes('/api/agenda/events/') && args[1]?.method === 'DELETE') {
        return new Promise((resolve, reject) => { window.rejectAgendaDelete = reject; });
      }
      return window.originalAgendaFetch(...args);
    };
    document.querySelector('#calendar-selected-day button[data-personal-event-id]').click();
    document.querySelector('#calendar-grid button[data-calendar-day="2099-07-16"]').focus();
    window.rejectAgendaDelete(new Error('Connexion interrompue'));`);
    await page.wait("!!document.querySelector('#calendar-selected-day button[data-deletion-ack]')");
    assert.equal(await page.evaluate("document.activeElement?.dataset.calendarDay"), '2099-07-16');
    await page.evaluate("document.querySelector('#calendar-selected-day button[data-deletion-ack]').click()");
    await page.evaluate(`window.fetch = (...args) => {
      if (String(args[0]).includes('/api/agenda/events/') && args[1]?.method === 'DELETE')
        return new Promise((resolve, reject) => { window.rejectDuringRefresh = reject; });
      if (String(args[0]).includes('/api/planning/calendar?')) {
        const result = window.originalAgendaFetch(...args);
        return new Promise((resolve, reject) => { window.releaseCalendarRefresh = () => result.then(resolve, reject); });
      }
      return window.originalAgendaFetch(...args);
    };
    document.querySelector('#calendar-selected-day button[data-personal-event-id]').click();
    window.refreshDuringDeletion = chargerCalendrier();
    window.rejectDuringRefresh(new Error('Connexion interrompue'));`);
    await page.wait(`calendarUncertainDeletions.has('${saved[0].id}')`);
    assert.equal(await page.evaluate("document.getElementById('calendar-selected-day').children.length"), 0);
    assert.ok(await page.evaluate("document.getElementById('calendar-selected-day').dataset.calendarLoading"));
    await page.evaluate("window.releaseCalendarRefresh()");
    await page.wait("!!document.querySelector('#calendar-selected-day button[data-deletion-ack]')");
    assert.equal(await page.evaluate("Boolean(document.getElementById('calendar-selected-day').dataset.calendarLoading)"), false);
    await page.evaluate(`document.querySelector('#calendar-selected-day button[data-deletion-ack]').click();
      window.fetch = (...args) => {
        if (String(args[0]).includes('/api/agenda/events/') && args[1]?.method === 'DELETE')
          return new Promise((resolve, reject) => { window.rejectAfterFailedRefresh = reject; });
        if (String(args[0]).includes('/api/planning/calendar?')) return Promise.reject(new Error('Actualisation impossible'));
        return window.originalAgendaFetch(...args);
      };
      document.querySelector('#calendar-selected-day button[data-personal-event-id]').click();
      window.failedRefresh = chargerCalendrier();`);
    await page.wait("document.getElementById('calendar-message').textContent.includes('Actualisation impossible')");
    await page.evaluate("window.rejectAfterFailedRefresh(new Error('Suppression interrompue'))");
    await page.wait(`calendarUncertainDeletions.has('${saved[0].id}')`);
    assert.match(await page.text('#calendar-message'), /Actualisation impossible/);
    assert.equal(await page.evaluate("document.getElementById('calendar-selected-day').children.length"), 0);
    await page.evaluate("window.fetch = window.originalAgendaFetch");
    await page.click('#calendar-refresh');
    await page.wait("!!document.querySelector('#calendar-selected-day button[data-deletion-ack]')");
    await page.evaluate("document.querySelector('#calendar-selected-day button[data-deletion-ack]').click()");
    await page.click('#calendar-selected-day button[aria-label="Supprimer le rendez-vous « Vide-grenier actualisé »"]');
    await page.wait("!document.getElementById('calendar-selected-day').textContent.includes('Vide-grenier actualisé')");
    assert.equal((await request(calendar, { user })).data.events.length, 0);
    await page.fill('#personal-event-title', 'Réponse perdue');
    await page.evaluate(`window.originalAgendaFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await window.originalAgendaFetch(...args);
        if (String(args[0]).endsWith('/api/agenda/events') && args[1]?.method === 'POST') {
          window.fetch = window.originalAgendaFetch;
          throw new Error('Réponse perdue');
        }
        return response;
      };`);
    await page.click('#personal-event-form button[type=submit]');
    await page.wait("document.getElementById('personal-event-message').textContent.includes('n’a pas pu être confirmé')");
    assert.match(await page.text('#personal-event-message'), /15 Juillet 2099/);
    assert.equal(await page.evaluate("document.getElementById('personal-event-title').value"), 'Réponse perdue');
    const afterLostResponse = (await request(calendar, { user })).data.events;
    assert.equal(afterLostResponse.length, 1);
    assert.ok(afterLostResponse.some(event => event.title === 'Réponse perdue'));
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('#personal-event-view-date'), 'View this date in the calendar');
    assert.match(await page.text('#personal-event-message'), /July 15, 2099/);
    await page.evaluate("window.generationLiaisonSetLanguage('fr')");
    await page.evaluate(`window.confirm = text => { window.retryQuestion = text; return false; };
      window.retryPosts = 0;
      window.originalAgendaFetch = window.fetch;
      window.fetch = (...args) => {
        if (String(args[0]).endsWith('/api/agenda/events') && args[1]?.method === 'POST') window.retryPosts++;
        return window.originalAgendaFetch(...args);
      };`);
    await page.click('#personal-event-form button[type=submit]');
    assert.match(await page.evaluate('window.retryQuestion'), /vérifié l’agenda/);
    assert.equal(await page.evaluate('window.retryPosts'), 0);
    assert.match(await page.text('#personal-event-message'), /15 Juillet 2099/);
    await page.evaluate(`window.confirm = () => true;
      window.fetch = (...args) => String(args[0]).endsWith('/api/agenda/events') && args[1]?.method === 'POST'
        ? new Promise(resolve => { window.releaseRetry = () => resolve(new Response(JSON.stringify({ error: 'Conflict' }), { status: 409, headers: { 'Content-Type': 'application/json' } })); })
        : window.originalAgendaFetch(...args);`);
    await page.click('#personal-event-form button[type=submit]');
    await page.wait("typeof window.releaseRetry === 'function'");
    assert.match(await page.text('#personal-event-message'), /Enregistrement en cours.*15 Juillet 2099/);
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.match(await page.text('#personal-event-message'), /Saving.*July 15, 2099/);
    await page.evaluate("window.releaseRetry()");
    await page.wait("!document.querySelector('#personal-event-form button[type=submit]').disabled");
    assert.match(await page.text('#personal-event-message'), /July 15, 2099/);
    assert.equal((await request(calendar, { user })).data.events.length, 1);
    await page.evaluate("window.generationLiaisonSetLanguage('fr')");
    await page.evaluate(`document.getElementById('personal-event-date').value = '2099-07-16';
      actualiserJourRendezVousSaisi();
      definirVueCalendrier('month');
      window.fetch = (...args) => String(args[0]).includes('/api/planning/calendar?')
        ? new Promise((resolve, reject) => { window.rejectCalendarLoad = reject; })
        : window.originalAgendaFetch(...args);`);
    await page.click('#personal-event-view-date');
    assert.equal(await page.text('#calendar-title'), 'Agenda');
    assert.equal(await page.evaluate('document.activeElement.id'), 'calendar-title');
    await page.evaluate("window.rejectCalendarLoad(new Error('Connexion indisponible'))");
    await page.wait("document.getElementById('calendar-message').textContent.includes('Connexion indisponible')");
    assert.equal(await page.text('#calendar-title'), 'Agenda');
    await page.evaluate('window.fetch = window.originalAgendaFetch');
    await page.click('#calendar-refresh');
    await page.wait("document.getElementById('calendar-selected-day').textContent.includes('Réponse perdue')");
    assert.equal(await page.evaluate('calendarDate'), '2099-07-15');
    assert.equal(await page.evaluate('calendarView'), 'month');
    assert.equal(await page.evaluate("document.getElementById('personal-event-date').value"), '2099-07-16');
    assert.equal(await page.evaluate("document.getElementById('personal-event-title').value"), 'Réponse perdue');
    assert.match(await page.text('#personal-event-message'), /15 Juillet 2099/);
    await page.evaluate(`window.generationLiaisonSetLanguage('en');
      window.savedCalendarRequest = window.planningRequest;
      window.planningRequest = (path, options) => path.startsWith('/api/planning/calendar?')
        ? Promise.resolve({ events: [{ scheduledAt: 'invalid' }] })
        : window.savedCalendarRequest(path, options);`);
    await page.click('#calendar-refresh');
    await page.wait("document.getElementById('calendar-message').textContent === 'Unable to load the calendar.'");
    assert.equal(await page.evaluate("document.getElementById('calendar-selected-day').children.length"), 0);
    assert.equal(await page.evaluate("Boolean(document.getElementById('calendar-selected-day').dataset.calendarLoading)"), false);
    assert.equal(await page.evaluate("document.getElementById('personal-event-title').value"), 'Réponse perdue');
    assert.match(await page.text('#personal-event-message'), /July 15, 2099/);
    await page.evaluate("window.planningRequest = window.savedCalendarRequest");
    await page.click('#calendar-refresh');
    await page.wait("document.getElementById('calendar-selected-day').textContent.includes('Réponse perdue')");
    assert.equal(await page.evaluate('calendarDate'), '2099-07-15');
    assert.equal(await page.evaluate('calendarView'), 'month');
    expectedEvents = 1;
  }
  const returned = await browser.page(`${baseUrl}/app-mobile.html#${hash}`,
    "document.getElementById('public-event-offer')?.hidden === false && document.getElementById('screen-agenda')?.classList.contains('active')");
  await returned.viewport(390, 844);
  await returned.reduceMotion();
  await returned.wait("!document.querySelector('.gl-links-bar').classList.contains('gl-nav-auto-active') && parseFloat(getComputedStyle(document.querySelector('.gl-links-bar')).paddingBottom) === 0");
  await returned.evaluate("window.scrollTo({ top: window.scrollY, behavior: 'instant' })");
  assert.equal(await returned.evaluate("document.getElementById('auth-box').style.display"), 'none');
  await returned.click('#public-event-cancel');
  assert.equal(await returned.evaluate("document.getElementById('public-event-offer').hidden"), true);
  assert.equal(await returned.evaluate('location.hash'), '');
  assert.equal((await request(calendar, { user })).data.events.length, expectedEvents);
  assert.equal((await request(calendar, { user: other })).data.events.length, 0);
}

test('a public outing is confirmed and saved only to the signed-in personal agenda', {
  skip: !browserPath, timeout: 120000
}, async t => {
  for (const role of ['senior', 'aidant', 'pro']) {
    await t.test(role, t => verifyPublicOutingSaved(t, role));
  }
});

test('a caregiver changing person keeps an uncertain personal appointment result', {
  skip: !browserPath, timeout: 60000
}, async t => {
  const email = 'calendar-context-caregiver@example.test';
  const user = await register(email, 'aidant');
  const first = await register('calendar-context-first@example.test', 'senior');
  const second = await register('calendar-context-second@example.test', 'senior');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1), ($1, $3, $1)`, [user.user.id, first.user.seniorId, second.user.seniorId]);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
  await page.viewport(390, 844);
  await page.reduceMotion();
  await page.fill('#auth-email', email);
  await page.fill('#auth-password', 'a-test-password-123');
  await page.click('#login-submit');
  await page.wait("connectedUser?.role === 'aidant' && document.getElementById('aidant-senior-select').options.length >= 2", 30000);
  if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
    await page.click('#device-permission-intro button[onclick="terminerAutorisationsAppareil()"]');
  }
  await page.evaluate(`switchScreen('agenda');
    document.querySelector('#personal-event-card details').open = true;
    document.getElementById('personal-event-date').value = '2099-07-15';
    document.getElementById('personal-event-time').value = '10:00';
    actualiserJourRendezVousSaisi();
    window.originalAgendaFetch = window.fetch;
    window.appointmentPosts = 0;
    window.fetch = async (...args) => {
      if (String(args[0]).endsWith('/api/agenda/events') && args[1]?.method === 'POST') {
        window.appointmentPosts++;
        await window.originalAgendaFetch(...args);
        await new Promise(resolve => { window.releaseAppointment = resolve; });
        throw new Error('Connexion interrompue.');
      }
      return window.originalAgendaFetch(...args);
    };`);
  await page.fill('#personal-event-title', 'Rendez-vous personnel');
  await page.click('#personal-event-form button[type=submit]');
  await page.wait("typeof window.releaseAppointment === 'function'", 30000);
  const previousRevision = await page.evaluate('calendarRevision');
  await page.evaluate(`const select = document.getElementById('aidant-senior-select');
    select.value = [...select.options].find(option => option.value && option.value !== activeSeniorProfileId).value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('personal-event-form').dispatchEvent(new Event('submit', { cancelable: true }));`);
  assert.ok(await page.evaluate('calendarRevision') > previousRevision);
  assert.equal(await page.evaluate("document.querySelector('#personal-event-form button[type=submit]').disabled"), true);
  assert.equal(await page.evaluate('window.appointmentPosts'), 1);
  await page.evaluate('window.releaseAppointment()');
  await page.wait("document.getElementById('personal-event-message').textContent.includes('n’a pas pu être confirmé')", 30000);
  assert.equal(await page.evaluate("document.querySelector('#personal-event-form button[type=submit]').disabled"), false);
  assert.equal(await page.evaluate("document.getElementById('personal-event-title').value"), 'Rendez-vous personnel');
  assert.match(await page.text('#personal-event-message'), /15 Juillet 2099/);
  assert.equal(await page.evaluate("document.getElementById('agenda-calendar-details').open"), false);
  const calendar = '/api/planning/calendar?start=2099-07-15&end=2099-07-16';
  assert.equal((await request(calendar, { user })).data.events.filter(event => event.title === 'Rendez-vous personnel').length, 1);
  for (const kind of ['event', 'birthday']) {
    await page.evaluate(`window.fetch = async (...args) => {
      const response = await window.originalAgendaFetch(...args);
      if (String(args[0]).endsWith('/api/agenda/${kind === 'event' ? 'events' : 'birthdays'}') && args[1]?.method === 'POST') {
        await new Promise(resolve => { window.releaseSuccess = resolve; });
      }
      return response;
    };
    window.confirm = () => true;
    delete window.releaseSuccess;
    document.getElementById('personal-event-title').value = 'Second rendez-vous';
    document.getElementById('birthday-name').value = 'Anniversaire personnel';
    document.getElementById('birthday-date').value = '1950-02-28';
    document.getElementById('${kind === 'event' ? 'personal-event-form' : 'birthday-form'}')
      .dispatchEvent(new Event('submit', { cancelable: true }));`);
    await page.wait("typeof window.releaseSuccess === 'function'", 30000);
    await page.evaluate(`(() => { const select = document.getElementById('aidant-senior-select');
      select.value = [...select.options].find(option => option.value && option.value !== activeSeniorProfileId).value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      calendarDate = '2030-01-01'; })()`);
    assert.equal(await page.evaluate(`document.querySelector('#${kind === 'event' ? 'personal-event-form' : 'birthday-form'} button[type=submit]').disabled`), true);
    await page.evaluate('window.releaseSuccess()');
    await page.wait(`!document.querySelector('#${kind === 'event' ? 'personal-event-form' : 'birthday-form'} button[type=submit]').disabled`, 30000);
    assert.equal(await page.evaluate('calendarDate'), '2030-01-01');
    assert.equal(await page.evaluate("document.getElementById('agenda-calendar-details').open"), false);
    assert.match(await page.text(kind === 'event' ? '#personal-event-message' : '#birthday-message'), /ajouté/);
  }
});

test('a lost birthday response retains submitted details and prevents an accidental retry', {
  skip: !browserPath, timeout: 60000
}, async t => {
  const email = 'uncertain-birthday@example.test';
  const user = await register(email, 'senior');
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
  await page.viewport(390, 844);
  await page.reduceMotion();
  await page.fill('#auth-email', email);
  await page.fill('#auth-password', 'a-test-password-123');
  await page.click('#login-submit');
  await page.wait("connectedUser?.role === 'senior'", 30000);
  if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
    await page.click('#device-permission-intro button[onclick="terminerAutorisationsAppareil()"]');
  }
  await page.evaluate(`switchScreen('agenda');
    document.querySelector('#birthday-card details').open = true;
    document.getElementById('birthday-date').value = '2000-02-29';
    window.originalBirthdayFetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await window.originalBirthdayFetch(...args);
      if (String(args[0]).endsWith('/api/agenda/birthdays') && args[1]?.method === 'POST') {
        await new Promise(resolve => { window.releaseBirthday = resolve; });
        throw new Error('Connexion interrompue.');
      }
      return response;
    };`);
  await page.fill('#birthday-name', 'Alice');
  await page.click('#birthday-form button[type=submit]');
  await page.wait("typeof window.releaseBirthday === 'function'", 30000);
  assert.match(await page.text('#birthday-message'), /Enregistrement en cours/);
  await page.evaluate("window.generationLiaisonSetLanguage('en')");
  assert.match(await page.text('#birthday-message'), /Saving/);
  await page.evaluate("window.generationLiaisonSetLanguage('fr')");
  await page.fill('#birthday-name', 'Bob');
  await page.evaluate("document.getElementById('birthday-date').value = '2001-01-01'; window.releaseBirthday()");
  await page.wait("document.getElementById('birthday-message').textContent.includes('n’a pas pu être confirmé')", 30000);
  assert.match(await page.text('#birthday-message'), /Alice.*29 Février 2000.*cette année/);
  assert.equal(await page.evaluate("document.getElementById('birthday-name').value"), 'Bob');
  assert.equal(await page.evaluate("document.getElementById('birthday-date').value"), '2001-01-01');
  await page.evaluate("switchScreen('senior'); window.generationLiaisonSetLanguage('en')");
  assert.match(await page.text('#birthday-message'), /Alice.*February 29, 2000.*this year/);
  await page.evaluate("switchScreen('agenda'); document.querySelector('#birthday-card details').open = true");
  await page.evaluate("definirVueCalendrier('month')");
  assert.equal(await page.text('#birthday-view-date'), 'View this date in the calendar');
  await page.click('#birthday-view-date');
  assert.equal(await page.evaluate("document.activeElement.id"), 'calendar-title');
  await page.wait("document.getElementById('calendar-selected-day').textContent.includes('Alice')", 30000);
  assert.equal(await page.evaluate('calendarDate'), await page.evaluate("occurrenceAnniversaireCetteAnnee('2000-02-29')"));
  assert.equal(await page.evaluate('calendarView'), 'month');
  assert.equal(await page.evaluate("document.getElementById('birthday-name').value"), 'Bob');
  assert.equal(await page.evaluate("document.getElementById('birthday-date').value"), '2001-01-01');
  assert.match(await page.text('#birthday-message'), /Alice.*February 29, 2000/);
  await page.evaluate(`window.confirm = text => { window.birthdayQuestion = text; return false; };
    window.retryBirthdayPosts = 0;
    window.fetch = (...args) => {
      if (String(args[0]).endsWith('/api/agenda/birthdays') && args[1]?.method === 'POST') window.retryBirthdayPosts++;
      return window.originalBirthdayFetch(...args);
    };`);
  await page.click('#birthday-form button[type=submit]');
  assert.match(await page.evaluate('window.birthdayQuestion'), /Have you checked the calendar/);
  assert.equal(await page.evaluate('window.retryBirthdayPosts'), 0);
  assert.match(await page.text('#birthday-message'), /Alice.*February 29, 2000/);
  const calendar = '/api/planning/calendar?start=2025-02-27&end=2025-03-02';
  assert.equal((await request(calendar, { user })).data.events.filter(event => event.title === 'Anniversaire de Alice').length, 1);
});

test('birthday edits restored during a save remain in the draft, including picker changes', {
  skip: !browserPath, timeout: 60000
}, async t => {
  const email = 'birthday-draft-revision@example.test';
  await register(email, 'senior');
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
  await page.viewport(390, 844);
  await page.reduceMotion();
  await page.fill('#auth-email', email);
  await page.fill('#auth-password', 'a-test-password-123');
  await page.click('#login-submit');
  await page.wait("connectedUser?.role === 'senior'", 30000);
  if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
    await page.click('#device-permission-intro button[onclick="terminerAutorisationsAppareil()"]');
  }
  await page.evaluate(`switchScreen('agenda'); document.querySelector('#birthday-card details').open = true;
    window.originalBirthdayFetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await window.originalBirthdayFetch(...args);
      if (String(args[0]).endsWith('/api/agenda/birthdays') && args[1]?.method === 'POST') {
        await new Promise(resolve => { window.releaseBirthdaySuccess = resolve; });
      }
      return response;
    };`);
  for (const kind of ['input', 'picker']) {
    await page.evaluate(`delete window.releaseBirthdaySuccess;
      document.getElementById('birthday-name').value = '${kind === 'input' ? 'Alice' : 'Charles'}';
      document.getElementById('birthday-date').value = '2000-02-29';
      document.getElementById('birthday-form').dispatchEvent(new Event('submit', { cancelable: true }));`);
    await page.wait("typeof window.releaseBirthdaySuccess === 'function'", 30000);
    if (kind === 'input') {
      await page.fill('#birthday-name', 'Bob');
      await page.fill('#birthday-name', 'Alice');
    } else {
      await page.evaluate(`birthdayPickerMonth = '2000-02'; afficherCalendrierAnniversaire();
        [...document.querySelectorAll('#birthday-picker-grid button')].find(button => button.textContent === '28').click();
        [...document.querySelectorAll('#birthday-picker-grid button')].find(button => button.textContent === '29').click();`);
    }
    await page.evaluate('window.releaseBirthdaySuccess()');
    await page.wait("!document.querySelector('#birthday-form button[type=submit]').disabled", 30000);
    assert.equal(await page.evaluate("document.getElementById('birthday-name').value"), kind === 'input' ? 'Alice' : 'Charles');
    assert.equal(await page.evaluate("document.getElementById('birthday-date').value"), '2000-02-29');
    assert.match(await page.text('#birthday-message'), /Anniversaire ajouté/);
  }
});

test('late personal form responses cannot change a newly signed-in account', {
  skip: !browserPath, timeout: 90000
}, async t => {
  const firstEmail = 'calendar-session-first@example.test';
  const secondEmail = 'calendar-session-second@example.test';
  await register(firstEmail, 'senior');
  await register(secondEmail, 'senior');
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
  await page.viewport(390, 844);
  await page.reduceMotion();
  await page.fill('#auth-email', firstEmail);
  await page.fill('#auth-password', 'a-test-password-123');
  await page.click('#login-submit');
  await page.wait("connectedUser?.email === 'calendar-session-first@example.test'", 30000);
  if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
    await page.click('#device-permission-intro button[onclick="terminerAutorisationsAppareil()"]');
  }
  await page.evaluate(`switchScreen('agenda');
    document.getElementById('personal-event-title').value = 'Ancien rendez-vous';
    document.getElementById('personal-event-date').value = '2099-07-15';
    document.getElementById('personal-event-time').value = '10:00';
    actualiserJourRendezVousSaisi();
    document.getElementById('birthday-name').value = 'Ancien anniversaire';
    document.getElementById('birthday-date').value = '1950-02-28';
    window.originalAgendaFetch = window.fetch;
    window.releaseOld = {};
    window.finishedOld = 0;
    window.fetch = async (...args) => {
      const path = String(args[0]);
      if (args[1]?.method === 'POST' && (path.endsWith('/api/agenda/events') || path.endsWith('/api/agenda/birthdays'))) {
        const response = await window.originalAgendaFetch(...args);
        const key = path.endsWith('/events') ? 'event' : 'birthday';
        await new Promise(resolve => { window.releaseOld[key] = resolve; });
        window.finishedOld++;
        if (key === 'event') throw new Error('Réponse perdue');
        return response;
      }
      return window.originalAgendaFetch(...args);
    };
    document.getElementById('personal-event-form').dispatchEvent(new Event('submit', { cancelable: true }));
    document.getElementById('birthday-form').dispatchEvent(new Event('submit', { cancelable: true }));`);
  await page.wait("window.releaseOld.event && window.releaseOld.birthday", 30000);
  assert.equal(await page.evaluate("document.querySelector('#personal-event-form button[type=submit]').disabled"), true);
  assert.equal(await page.evaluate("document.querySelector('#birthday-form button[type=submit]').disabled"), true);
  await page.evaluate("switchScreen('settings')");
  await page.click('#settings-logout');
  await page.wait("document.getElementById('auth-box').style.display === 'block'", 15000);
  await page.fill('#auth-email', secondEmail);
  await page.fill('#auth-password', 'a-test-password-123');
  await page.click('#login-submit');
  await page.wait("connectedUser?.email === 'calendar-session-second@example.test'", 30000);
  await page.evaluate(`document.getElementById('personal-event-title').value = 'Nouveau brouillon';
    document.getElementById('birthday-name').value = 'Nouveau nom';
    document.getElementById('personal-event-message').textContent = 'Nouvelle session';
    document.getElementById('birthday-message').textContent = 'Nouvelle session';
    window.releaseOld.event(); window.releaseOld.birthday();`);
  await page.wait('window.finishedOld === 2');
  await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
  assert.equal(await page.evaluate("document.getElementById('personal-event-title').value"), 'Nouveau brouillon');
  assert.equal(await page.evaluate("document.getElementById('birthday-name').value"), 'Nouveau nom');
  assert.equal(await page.text('#personal-event-message'), 'Nouvelle session');
  assert.equal(await page.text('#birthday-message'), 'Nouvelle session');
  assert.equal(await page.evaluate("document.getElementById('personal-event-view-date').hidden"), true);
  assert.equal(await page.evaluate("document.querySelector('#personal-event-form button[type=submit]').disabled"), false);
  assert.equal(await page.evaluate("document.querySelector('#birthday-form button[type=submit]').disabled"), false);
});

test('unused game photos and video SDK do not load at sign-in', {
  skip: !browserPath, timeout: 60000
}, async t => {
  await register('lazy-riddle-player@example.test', 'senior');
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${baseUrl}/app-mobile.html`, "document.readyState === 'complete'");
  await page.viewport(390, 844);
  await page.reduceMotion();
  assert.equal(page.requests.filter(({ url }) =>
    /\/riddle-images\/(?:chat|chien|cheval|mouton)\.jpg$/.test(url)).length, 0,
  'Hidden game photos must not be downloaded on the sign-in screen');
  assert.equal(page.requests.filter(({ url }) =>
    url.startsWith('https://unpkg.com/@daily-co/daily-js@')).length, 0,
  'The video SDK must not be downloaded on the sign-in screen');
  await page.fill('#auth-email', 'lazy-riddle-player@example.test');
  await page.fill('#auth-password', 'a-test-password-123');
  await page.click('#login-submit');
  await page.wait("document.getElementById('screen-senior').classList.contains('active') && getComputedStyle(document.getElementById('main-app-senior')).display !== 'none'", 30000);
  if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
    await page.click('#device-permission-intro button[onclick="terminerAutorisationsAppareil()"]');
  }
  await page.click('#senior-more-button');
  await page.click('#senior-games-summary');
  await page.click('#senior-games-details .game-level-easy > summary');
  await page.click('#senior-games-details .game-level-easy > details:nth-of-type(3) > summary');
  await page.wait(`[...document.querySelectorAll('.riddle-choice img')]
    .every(image => image.checkVisibility() && image.complete && image.naturalWidth > 0)`);
  await page.click('#riddle-game-choice-0');
  assert.match(await page.text('#riddle-game-status'), /Bravo/);
  await page.click('#riddle-game-next');
  await page.wait(`[...document.querySelectorAll('.riddle-choice img')]
    .every(image => image.checkVisibility() && image.complete && image.naturalWidth > 0)`);
  assert.equal(await page.text('#riddle-game-status'), '');
  assert.ok(page.requests.some(({ url }) => /\/riddle-images\/chat\.jpg$/.test(url)));
});

test('personal agenda events can be compared only after the linked owner accepts', async () => {
  const senior = await register('agenda-senior@example.test', 'senior');
  const aidant = await register('agenda-aidant@example.test', 'aidant');
  const stranger = await register('agenda-stranger@example.test', 'aidant');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const path = `/api/planning/calendar?start=${day}&end=${new Date(Date.parse(day) + 2 * 86400000).toISOString().slice(0, 10)}`;
  const at = hour => `${day}T${hour}:00:00.000Z`;
  const own = { title: 'Mon rendez-vous', description: 'Documents à apporter', start: at('10'), durationMinutes: 60 };
  assert.equal((await request('/api/agenda/events', {
    user: aidant, body: { ...own, description: 'x'.repeat(501) }
  })).status, 400);
  assert.equal((await request('/api/agenda/events', {
    user: aidant, body: { ...own, description: { text: 'invalide' } }
  })).status, 400);
  assert.equal((await request('/api/agenda/events', { user: aidant, body: { ...own, title: ' ' } })).status, 400);
  assert.equal((await request('/api/agenda/events', { user: aidant, body: own })).status, 201);
  const seniorEvent = await request('/api/agenda/events', {
    user: senior, body: { title: 'Médecin', description: 'Note privée', start: at('10'), durationMinutes: 30 }
  });
  assert.equal(seniorEvent.status, 201);

  const before = await request(path, { user: aidant });
  assert.deepEqual(before.data.events.map(event => event.kind), ['personal']);

  assert.equal((await request('/api/agenda/shares', { user: stranger, body: { ownerUserId: senior.user.id } })).status, 403);
  const shareRequest = await request('/api/agenda/shares', { user: aidant, body: { ownerUserId: senior.user.id } });
  assert.equal(shareRequest.status, 201);
  assert.equal((await request('/api/agenda/shares', { user: aidant, body: { ownerUserId: senior.user.id } })).status, 409);
  assert.equal((await request(path, { user: aidant })).data.events.length, 1);
  const shareId = shareRequest.data.id;
  assert.equal((await request(`/api/agenda/shares/${shareId}`, { user: aidant, body: { decision: 'accept' } })).status, 404);
  assert.equal((await request(`/api/agenda/shares/${shareId}`, { user: senior, body: { decision: 'accept' } })).status, 200);

  const compared = await request(path, { user: aidant });
  assert.deepEqual(compared.data.events.map(event => [event.kind, event.conflict]).sort(), [['personal', true], ['shared', true]]);
  assert.equal(compared.data.events.find(event => event.kind === 'personal').description, own.description);
  assert.equal(compared.data.events.find(event => event.kind === 'shared').description, undefined);
  assert.deepEqual((await request(path, { user: senior })).data.events.map(event => event.kind), ['personal']);
  const series = await request('/api/agenda/events', {
    user: senior, body: { title: 'Régulier', start: at('12'), durationMinutes: 30, recurrence: 'weekly' }
  });
  const nextWeek = new Date(Date.parse(day) + 7 * 86400000).toISOString().slice(0, 10);
  const afterNextWeek = new Date(Date.parse(day) + 8 * 86400000).toISOString().slice(0, 10);
  const weeklyPath = `/api/planning/calendar?start=${nextWeek}&end=${afterNextWeek}`;
  assert.equal((await request(weeklyPath, { user: aidant })).data.events.find(event => event.id === series.data.id).kind, 'shared');

  assert.equal((await request(`/api/agenda/shares/${shareId}`, { user: aidant, body: { decision: 'revoke' } })).status, 200);
  assert.deepEqual((await request(weeklyPath, { user: aidant })).data.events, []);
  assert.equal((await request(path, { user: aidant })).data.events.length, 1);
  const mine = compared.data.events.find(event => event.kind === 'personal');
  assert.equal((await request(`/api/agenda/events/${mine.id}`, { user: stranger, method: 'DELETE' })).status, 404);
  assert.equal((await request(`/api/agenda/events/${mine.id}`, { user: aidant, method: 'DELETE' })).status, 200);
});

test('default-private events stay visible only to their owner even with mutual agenda sharing', async () => {
  const senior = await register('agenda-private-senior@example.test', 'senior');
  const aidant = await register('agenda-private-aidant@example.test', 'aidant');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  for (const [requester, owner] of [[aidant, senior], [senior, aidant]]) {
    const share = await request('/api/agenda/shares', { user: requester, body: { ownerUserId: owner.user.id } });
    assert.equal(share.status, 201);
    assert.equal((await request(`/api/agenda/shares/${share.data.id}`, {
      user: owner, body: { decision: 'accept' }
    })).status, 200);
  }
  const visibleSenior = await request('/api/agenda/events', {
    user: senior, body: { title: 'Senior partagé', start: '2099-06-15T12:00:00Z', durationMinutes: 30 }
  });
  const visibleAidant = await request('/api/agenda/events', {
    user: aidant, body: { title: 'Aidant partagé', start: '2099-06-15T14:00:00Z', durationMinutes: 30 }
  });
  assert.equal(visibleSenior.status, 201);
  assert.equal(visibleAidant.status, 201);
  const seniorPrivate = randomUUID();
  const aidantPrivate = randomUUID();
  for (const [id, owner, title, time] of [
    [seniorPrivate, senior, 'Senior privé', '14:00'],
    [aidantPrivate, aidant, 'Aidant privé', '12:00']
  ]) {
    await db.query(`INSERT INTO app_personal_events
      (id, owner_user_id, title, starts_at, duration_minutes, recurrence)
      VALUES ($1, $2, $3, $4, 30, 'weekly')`, [id, owner.user.id, title, `2099-06-15T${time}:00Z`]);
  }
  for (const [owner, ownPrivate, otherPrivate, visibleOwn, visibleOther] of [
    [senior, seniorPrivate, aidantPrivate, visibleSenior.data.id, visibleAidant.data.id],
    [aidant, aidantPrivate, seniorPrivate, visibleAidant.data.id, visibleSenior.data.id]
  ]) {
    const response = await request('/api/planning/calendar?start=2099-06-15&end=2099-06-16', { user: owner });
    assert.equal(response.status, 200);
    assert.equal(response.data.events.find(event => event.id === ownPrivate)?.kind, 'personal');
    assert.equal(response.data.events.some(event => event.id === otherPrivate), false);
    assert.equal(response.data.events.find(event => event.id === visibleOther)?.kind, 'shared');
    assert.equal(response.data.events.find(event => event.id === visibleOwn)?.conflict, false);
    const nextWeek = await request('/api/planning/calendar?start=2099-06-22&end=2099-06-23', { user: owner });
    assert.equal(nextWeek.data.events.some(event => event.id === ownPrivate), true);
    assert.equal(nextWeek.data.events.some(event => event.id === otherPrivate), false);
  }
});

test('agenda time zone preferences are private, validated and persist across sessions', async () => {
  const first = await register('agenda-zone-settings-first@example.test', 'senior');
  const second = await register('agenda-zone-settings-second@example.test', 'aidant');
  assert.equal((await request('/api/agenda/timezone')).status, 401);
  assert.deepEqual((await request('/api/agenda/timezone', { user: first })).data, { country: null, timeZone: null });
  const options = await request('/api/agenda/timezone-options', { user: first });
  assert.equal(options.status, 200);
  const canada = options.data.countries.find(country => country.code === 'CA');
  assert.ok(canada.timeZones.includes('America/Toronto'));
  assert.ok(canada.timeZones.includes('America/Vancouver'));
  const save = body => request('/api/agenda/timezone', { user: first, method: 'PUT', body });
  assert.equal((await save({ country: 'CA', timeZone: 'Europe/Paris' })).status, 400);
  assert.equal((await save({ country: 'ZZ', timeZone: 'America/Toronto' })).status, 400);
  const appointment = { title: 'Rendez-vous', start: '2027-03-01T10:00', durationMinutes: 60, timeZone: null };
  assert.equal((await request('/api/agenda/events', { user: first, body: appointment })).status, 201);
  assert.equal((await save({ country: 'CA', timeZone: 'America/Toronto' })).status, 200);
  assert.equal((await request('/api/agenda/events', { user: first, body: appointment })).status, 400);
  assert.deepEqual((await request('/api/agenda/timezone', { user: first })).data, { country: 'CA', timeZone: 'America/Toronto' });
  assert.deepEqual((await request('/api/agenda/timezone', { user: second })).data, { country: null, timeZone: null });
  const firstSession = await request('/api/auth/me', { user: first });
  const secondSession = await request('/api/auth/me', { user: second });
  assert.equal(firstSession.data.user.agendaCountry, 'CA');
  assert.equal(firstSession.data.user.agendaTimeZone, 'America/Toronto');
  assert.equal(secondSession.data.user.agendaTimeZone, null);
});

test('public outings convert Paris time into the signed-in user zone without ambiguous imports', async () => {
  const user = await register('public-outing-timezone@example.test', 'senior');
  const convert = body => request('/api/agenda/convert-public-event', { user, body });
  assert.equal((await request('/api/agenda/convert-public-event', { body: {} })).status, 401);
  assert.deepEqual((await convert({ date: '2027-06-15', time: '14:30', timeZone: null })).data,
    { date: '2027-06-15', time: '14:30', timeZone: null });
  assert.equal((await convert({ date: '2027-10-31', time: '02:30', timeZone: null })).status, 400);
  assert.equal((await convert({ date: '1900-01-01', time: '10:00', timeZone: null })).status, 400);
  assert.equal((await request('/api/agenda/timezone', { user, method: 'PUT',
    body: { country: 'US', timeZone: 'America/Los_Angeles' } })).status, 200);
  assert.equal((await convert({ date: '2027-06-15', time: '01:30', timeZone: null })).status, 400);
  const converted = await convert({ date: '2027-06-15', time: '01:30', timeZone: 'America/Los_Angeles' });
  assert.deepEqual(converted.data, { date: '2027-06-14', time: '16:30', timeZone: 'America/Los_Angeles' });
  const saved = await request('/api/agenda/events', { user, body: {
    title: 'Sortie', start: `${converted.data.date}T${converted.data.time}`,
    durationMinutes: 60, timeZone: converted.data.timeZone
  } });
  assert.equal(saved.status, 201);
  const stored = await db.query('SELECT starts_at FROM app_personal_events WHERE id = $1', [saved.data.id]);
  assert.equal(new Date(stored.rows[0].starts_at).toISOString(), '2027-06-14T23:30:00.000Z');
  assert.equal((await request('/api/agenda/timezone', { user, method: 'PUT',
    body: { country: 'US', timeZone: 'America/New_York' } })).status, 200);
  const ambiguous = await convert({ date: '2027-11-07', time: '07:30', timeZone: 'America/New_York' });
  assert.equal(ambiguous.status, 400);
  assert.match(ambiguous.data.error, /ambiguë/);
});

test('registration saves a validated agenda time zone atomically and preserves legacy clients', async () => {
  const options = await request('/api/auth/agenda-timezone-options?lang=en');
  assert.equal(options.status, 200);
  const canada = options.data.countries.find(country => country.code === 'CA');
  assert.equal(canada.name, 'Canada');
  assert.ok(canada.timeZones.includes('America/Toronto'));
  assert.equal((await request('/api/agenda/timezone-options')).status, 401);
  const base = {
    name: 'Inscription fuseau', password: 'a-test-password-123', role: 'senior',
    birthDate: SAFE_BIRTH_DATE, postalAddress: TEST_ADDRESS,
    acceptedTerms: true, acceptedTermsVersion: TERMS_VERSION
  };
  const valid = await request('/api/auth/register', { body: {
    ...base, email: 'registration-timezone-valid@example.test',
    agendaCountry: 'CA', agendaTimeZone: 'America/Toronto'
  } });
  assert.equal(valid.status, 201);
  assert.equal(valid.data.user.agendaCountry, 'CA');
  assert.equal(valid.data.user.agendaTimeZone, 'America/Toronto');
  const session = await request('/api/auth/me', { user: valid.data });
  assert.equal(session.data.user.agendaCountry, 'CA');
  assert.equal(session.data.user.agendaTimeZone, 'America/Toronto');
  const birthdays = await db.query('SELECT birth_date FROM app_personal_events WHERE owner_user_id = $1', [valid.data.user.id]);
  assert.equal(birthdays.rows.length, 1);
  for (const [index, preference] of [
    { agendaCountry: 'CA' },
    { agendaTimeZone: 'America/Toronto' },
    { agendaCountry: 'ZZ', agendaTimeZone: 'America/Toronto' },
    { agendaCountry: 'CA', agendaTimeZone: 'Europe/Paris' }
  ].entries()) {
    const email = `registration-timezone-invalid-${index}@example.test`;
    const result = await request('/api/auth/register', { body: { ...base, email, ...preference } });
    assert.equal(result.status, 400);
    assert.equal((await db.query('SELECT id FROM app_users WHERE email = $1', [email])).rows.length, 0);
  }
  const legacy = await request('/api/auth/register', { body: {
    ...base, email: 'registration-timezone-legacy@example.test'
  } });
  assert.equal(legacy.status, 201);
  assert.equal(legacy.data.user.agendaCountry, null);
  assert.equal(legacy.data.user.agendaTimeZone, null);
});

test('new recurring events keep the chosen wall time after a missing first occurrence', async () => {
  const user = await register('agenda-zone-new-events@example.test', 'senior');
  const save = await request('/api/agenda/timezone', { user, method: 'PUT',
    body: { country: 'FR', timeZone: 'Europe/Paris' } });
  assert.equal(save.status, 200);
  const event = { title: 'Rendez-vous au changement d’heure', start: '2027-03-28T02:30',
    durationMinutes: 30, recurrence: 'weekly', timeZone: 'Europe/Paris', reminderMinutes: 60 };
  assert.equal((await request('/api/agenda/events', {
    user, body: { ...event, recurrence: 'none' }
  })).status, 400);
  assert.equal((await request('/api/agenda/events', {
    user, body: { ...event, timeZone: 'America/Toronto' }
  })).status, 400);
  const created = await request('/api/agenda/events', { user, body: event });
  assert.equal(created.status, 201);
  const stored = await db.query(`SELECT starts_at, recurrence_start_date, recurrence_local_time, recurrence_timezone
    FROM app_personal_events WHERE id = $1`, [created.data.id]);
  assert.equal(new Date(stored.rows[0].starts_at).toISOString(), '2027-03-28T01:30:00.000Z');
  assert.equal(stored.rows[0].recurrence_local_time, '02:30:00');
  assert.equal(stored.rows[0].recurrence_timezone, 'Europe/Paris');
  const next = await request('/api/planning/calendar?start=2027-04-04&end=2027-04-05', { user });
  assert.equal(next.status, 200);
  assert.equal(new Date(next.data.events.find(item => item.id === created.data.id).scheduledAt).toISOString(),
    '2027-04-04T00:30:00.000Z');
});

test('shared recurring agenda events are returned for each viewer local day', async () => {
  const senior = await register('agenda-zone-senior@example.test', 'senior');
  const aidant = await register('agenda-zone-aidant@example.test', 'aidant');
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1)`, [aidant.user.id, senior.user.seniorId]);
  await db.query("UPDATE app_users SET agenda_timezone = 'America/Los_Angeles' WHERE id = $1", [senior.user.id]);
  await db.query("UPDATE app_users SET agenda_timezone = 'Asia/Tokyo' WHERE id = $1", [aidant.user.id]);
  const share = await request('/api/agenda/shares', { user: aidant, body: { ownerUserId: senior.user.id } });
  assert.equal(share.status, 201);
  assert.equal((await request(`/api/agenda/shares/${share.data.id}`, {
    user: senior, body: { decision: 'accept' }
  })).status, 200);
  const created = await request('/api/agenda/events', { user: senior, body: {
    title: 'Rendez-vous international', start: '2027-10-31T05:30:00Z', durationMinutes: 30, recurrence: 'weekly'
  } });
  assert.equal(created.status, 201);
  await db.query("UPDATE app_personal_events SET recurrence_timezone = 'America/New_York' WHERE id = $1", [created.data.id]);
  const ownerDay = await request('/api/planning/calendar?start=2027-11-06&end=2027-11-07', { user: senior });
  const sharedDay = await request('/api/planning/calendar?start=2027-11-07&end=2027-11-08', { user: aidant });
  assert.equal(ownerDay.status, 200);
  assert.equal(sharedDay.status, 200);
  const owned = ownerDay.data.events.find(event => event.id === created.data.id);
  const shared = sharedDay.data.events.find(event => event.id === created.data.id);
  assert.equal(owned.kind, 'personal');
  assert.equal(shared.kind, 'shared');
  assert.equal(new Date(owned.scheduledAt).toISOString(), '2027-11-07T05:30:00.000Z');
  assert.equal(new Date(shared.scheduledAt).toISOString(), '2027-11-07T05:30:00.000Z');
  const previousDay = await request('/api/planning/calendar?start=2027-11-06&end=2027-11-07', { user: aidant });
  assert.equal(previousDay.data.events.some(event => event.id === created.data.id), false);
});

test('free accounts can add several contacts of the same role', async () => {
  const senior = await register('contacts-senior@example.test', 'senior');
  const first = await register('contacts-aidant-1@example.test', 'aidant');
  const second = await register('contacts-aidant-2@example.test', 'aidant');
  const add = user => request('/api/contacts', { user: senior, body: { contactUserId: user.user.id } });
  assert.equal((await add(first)).status, 201);
  assert.equal((await add(first)).status, 201);
  assert.equal((await add(second)).status, 201);
  assert.equal((await request('/api/contacts', { user: senior })).data.contacts.length, 2);
});

test('all account roles can save private phone numbers for their own contacts', async () => {
  const target = await register('private-contact-target@example.test', 'aidant');
  const roles = ['senior', 'aidant', 'pro', 'establishment', 'staff'];
  const owners = [];
  for (const role of roles) {
    const owner = await register(`private-contact-${role}@example.test`, role === 'staff' ? 'senior' : role);
    if (role === 'staff') {
      await db.query("UPDATE app_users SET role = 'staff' WHERE id = $1", [owner.user.id]);
    } else if (role === 'pro') {
      await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [owner.user.id]);
    }
    owners.push(owner);
    assert.equal((await request('/api/contacts', {
      user: owner, body: { contactUserId: target.user.id }
    })).status, 201);

    const path = `/api/contacts/${target.user.id}`;
    const phone = `+33 6 12 34 56 ${70 + roles.indexOf(role)}`;
    assert.equal((await request(path, { user: owner, method: 'PUT', body: { phone } })).status, 200);
    assert.equal((await request('/api/contacts', { user: owner })).data.contacts[0].phone, phone);
    assert.equal((await request(path, { user: target, method: 'PUT', body: { phone: '0612345678' } })).status, 404);
    assert.equal((await request(path, { user: owner, method: 'PUT', body: { phone: '06xx123' } })).status, 400);
    assert.equal((await request(path, { user: owner, method: 'PUT', body: { phone: '1'.repeat(41) } })).status, 400);
  }
  assert.equal((await request('/api/contacts', { user: owners[0] })).data.contacts[0].phone, '+33 6 12 34 56 70');
  assert.equal((await request('/api/contacts', { user: owners[4] })).data.contacts[0].phone, '+33 6 12 34 56 74');
  assert.deepEqual((await request('/api/contacts', { user: target })).data.contacts, []);
});

test('existing accounts can add or change their date of birth and the agenda birthday follows', async () => {
  const user = await register('late-birth@example.test', 'senior');
  await db.query('UPDATE app_users SET birth_date = NULL, birth_event_id = NULL WHERE id = $1', [user.user.id]);
  await db.query('DELETE FROM app_personal_events WHERE owner_user_id = $1', [user.user.id]);
  assert.equal((await request('/api/account/birth-date', { user })).data.birthDate, '');
  assert.equal((await request('/api/account/birth-date', { user, method: 'PUT', body: { birthDate: '2999-01-01' } })).status, 400);
  assert.equal((await request('/api/account/birth-date', { user, method: 'PUT', body: { birthDate: '1948-02-03' } })).status, 200);
  assert.equal((await request('/api/account/birth-date', { user, method: 'PUT', body: { birthDate: '1949-04-05' } })).status, 200);
  assert.equal((await request('/api/account/birth-date', { user })).data.birthDate, '1949-04-05');
  const { rows } = await db.query(
    'SELECT birth_date::text AS d FROM app_personal_events WHERE owner_user_id = $1', [user.user.id]);
  assert.deepEqual(rows, [{ d: '1949-04-05' }]);
});

test('private contact cards store identity details and a private photo for the owner only', async () => {
  const owner = await register('card-owner@example.test', 'senior');
  const contact = await register('card-contact@example.test', 'aidant');
  const stranger = await register('card-stranger@example.test', 'senior');
  assert.equal((await request('/api/contacts', { user: owner, body: { contactUserId: contact.user.id } })).status, 201);
  const path = `/api/contacts/${contact.user.id}`;
  const card = { firstName: 'Marie', lastName: 'Durand', phone: '0612345678', email: 'marie@example.test',
    birthDate: '1950-05-04', city: 'Lyon', postalCode: '69001' };
  const saved = await request(path, { user: owner, method: 'PUT', body: card });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data, card);
  const listed = (await request('/api/contacts', { user: owner })).data.contacts[0];
  assert.equal(listed.name, 'Marie Durand');
  assert.equal(listed.city, 'Lyon');
  assert.equal(listed.birthDate, '1950-05-04');
  assert.equal((await request(path, { user: owner, method: 'PUT', body: { city: 'Paris' } })).data.firstName, 'Marie');
  for (const bad of [{ email: 'nope' }, { birthDate: '2999-01-01' }, { postalCode: '<script>' }, { firstName: 'a'.repeat(121) }, {}]) {
    assert.equal((await request(path, { user: owner, method: 'PUT', body: bad })).status, 400);
  }
  assert.equal((await request(path, { user: stranger, method: 'PUT', body: { city: 'Nice' } })).status, 404);

  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX4AAAAASUVORK5CYII=', 'base64');
  const photo = (user, method, body, type = 'image/png') => fetch(`${baseUrl}${path}/photo`, {
    method, headers: { Authorization: `Bearer ${user.token}`, 'Content-Type': type }, body
  });
  assert.equal((await photo(owner, 'PUT', Buffer.from('not an image'))).status, 400);
  assert.equal((await photo(stranger, 'PUT', image)).status, 404);
  assert.equal((await photo(owner, 'PUT', image)).status, 200);
  assert.equal((await request('/api/contacts', { user: owner })).data.contacts[0].hasSharedPhoto, true);
  assert.deepEqual(Buffer.from(await (await photo(owner, 'GET')).arrayBuffer()), image);
  assert.equal((await photo(stranger, 'GET')).status, 404);
  assert.equal((await photo(owner, 'DELETE')).status, 200);
  assert.equal((await photo(owner, 'GET')).status, 404);
});

test('five saved contacts can each start a video room and useful phone contacts are not capped at five', async () => {
  const senior = await register('five-video-senior@example.test', 'senior');
  const contacts = [];
  for (let i = 0; i < 5; i++) {
    const contact = await register(`five-video-contact-${i}@example.test`, 'aidant');
    contacts.push(contact);
    assert.equal((await request('/api/contacts', { user: senior, body: { contactUserId: contact.user.id } })).status, 201);
  }
  const originalFetch = global.fetch;
  const originalKey = process.env.DAILY_API_KEY;
  process.env.DAILY_API_KEY = 'test-key';
  global.fetch = async (url, options) => {
    if (url === 'https://api.daily.co/v1/rooms') {
      return { ok: true, json: async () => ({ url: 'https://example.test/room' }) };
    }
    if (url === 'https://api.daily.co/v1/meeting-tokens') {
      return { ok: true, json: async () => ({ token: 'test-token' }) };
    }
    return originalFetch(url, options);
  };
  try {
    for (const contact of contacts) {
      assert.equal((await request('/api/video/token', { user: senior, body: { contactId: contact.user.id } })).status, 200);
    }
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = originalKey;
  }
  for (let i = 0; i < 10; i++) {
    const result = await request('/api/key-contacts', { user: senior, body: {
      name: `Contact ${i}`, description: 'Proche', phone: `01020304${String(i).padStart(2, '0')}`
    } });
    assert.equal(result.status, 201);
  }
  assert.equal((await request('/api/key-contacts', { user: senior })).data.contacts.length, 10);
});

test('video calls are free for saved contacts but reject unauthorized callers and contacts', async () => {
  const senior = await register('video-free-senior@example.test', 'senior');
  const contact = await register('video-free-contact@example.test', 'aidant');
  const stranger = await register('video-free-stranger@example.test', 'aidant');
  const call = (user, contactId) => request('/api/video/token', { user, body: { contactId } });
  assert.equal((await call(null, contact.user.id)).status, 401);
  assert.equal((await call(senior, stranger.user.id)).status, 403);
  assert.equal((await request('/api/contacts', { user: senior, body: { contactUserId: contact.user.id } })).status, 201);
  const originalFetch = global.fetch;
  const originalKey = process.env.DAILY_API_KEY;
  process.env.DAILY_API_KEY = 'test-key';
  global.fetch = async (url, options) => {
    if (url === 'https://api.daily.co/v1/rooms') {
      return { ok: true, json: async () => ({ url: 'https://example.test/room' }) };
    }
    if (url === 'https://api.daily.co/v1/meeting-tokens') {
      return { ok: true, json: async () => ({ token: 'test-token' }) };
    }
    return originalFetch(url, options);
  };
  try {
    const result = await call(senior, contact.user.id);
    assert.equal(result.status, 200);
    assert.equal(result.data.token, 'test-token');
    assert.equal(result.data.contactName, contact.user.name);
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = originalKey;
  }
});

test('video invitations allow only the intended contact to join an active private room', async () => {
  const caller = await register('video-invite-caller@example.test', 'senior');
  const callee = await register('video-invite-callee@example.test', 'aidant');
  const stranger = await register('video-invite-stranger@example.test', 'aidant');
  await request('/api/contacts', { user: caller, body: { contactUserId: callee.user.id } });
  const originalFetch = global.fetch;
  const originalKey = process.env.DAILY_API_KEY;
  const providerRequests = [];
  process.env.DAILY_API_KEY = 'test-key';
  global.fetch = async (url, options) => {
    if (url.startsWith('https://api.daily.co/v1/')) {
      providerRequests.push({ url, options });
      if (options.method === 'DELETE') return { ok: true };
      if (url.endsWith('/rooms')) return { ok: true, json: async () => ({ url: 'https://example.test/room' }) };
      return { ok: true, json: async () => ({ token: 'test-token' }) };
    }
    return originalFetch(url, options);
  };
  try {
    const create = () => request('/api/video/token', { user: caller, body: { contactId: callee.user.id } });
    const created = await create();
    assert.equal(created.status, 200);
    const room = JSON.parse(providerRequests[0].options.body);
    assert.equal(room.privacy, 'private');
    assert.equal(room.properties.max_participants, 2);
    assert.equal(room.properties.eject_at_room_exp, true);
    assert.deepEqual(room.properties.enable_recording, []);
    assert.ok(room.properties.exp > Date.now() / 1000 && room.properties.exp <= Date.now() / 1000 + 3600);
    assert.ok(created.data.roomName);
    assert.equal(JSON.parse(providerRequests[1].options.body).properties.is_owner, false);
    const invite = (await request('/api/notifications', { user: callee })).data.notifications
      .find(item => item.entityId === created.data.callId);
    assert.equal(invite.type, 'video_call_invite');
    assert.equal(invite.entityStatus, 'ringing');
    const deliveries = await db.query('SELECT id FROM app_notification_deliveries WHERE notification_id = $1', [invite.id]);
    assert.equal(deliveries.rows.length, 0);
    const joinPath = `/api/video/calls/${created.data.callId}/join`;
    const endPath = `/api/video/calls/${created.data.callId}/end`;
    const statusPath = `/api/video/calls/${created.data.callId}`;
    assert.equal((await request(statusPath)).status, 401);
    assert.equal((await request(statusPath, { user: stranger })).status, 404);
    assert.equal((await request(statusPath, { user: caller })).data.status, 'ringing');
    assert.equal((await request(statusPath, { user: callee })).data.status, 'ringing');
    assert.equal((await request(joinPath, { user: stranger, body: {} })).status, 404);
    assert.equal((await request(joinPath, { user: caller, body: {} })).status, 404);
    assert.equal((await request(endPath, { user: stranger, body: {} })).status, 404);
    const joined = await request(joinPath, { user: callee, body: {} });
    assert.equal(joined.status, 200);
    assert.equal(joined.data.token, 'test-token');
    assert.equal(joined.data.contactName, caller.user.name);
    assert.equal((await request(statusPath, { user: caller })).data.status, 'connected');
    assert.equal(JSON.parse(providerRequests.at(-1).options.body).properties.is_owner, false);
    assert.equal((await request(joinPath, { user: callee, body: {} })).status, 404);
    assert.equal((await request(endPath, { user: caller, body: {} })).status, 200);
    assert.equal((await request(statusPath, { user: callee })).data.status, 'ended');
    assert.equal(providerRequests.at(-1).options.method, 'DELETE');
    assert.equal((await request(endPath, { user: callee, body: {} })).status, 200);

    const expired = await create();
    await db.query("UPDATE app_video_calls SET created_at = CURRENT_TIMESTAMP - INTERVAL '6 minutes' WHERE id = $1", [expired.data.callId]);
    assert.equal((await request(`/api/video/calls/${expired.data.callId}`, { user: caller })).data.status, 'expired');
    assert.equal((await request(`/api/video/calls/${expired.data.callId}/join`, { user: callee, body: {} })).status, 404);
    const removed = await create();
    const connectedRemoved = await create();
    assert.equal((await request(`/api/video/calls/${connectedRemoved.data.callId}/join`, { user: callee, body: {} })).status, 200);
    await request(`/api/contacts/${callee.user.id}`, { user: caller, method: 'DELETE' });
    assert.equal((await request(`/api/video/calls/${removed.data.callId}`, { user: caller })).data.status, 'unavailable');
    assert.equal((await request(`/api/video/calls/${connectedRemoved.data.callId}`, { user: callee })).data.status, 'unavailable');
    const removedInvite = (await request('/api/notifications', { user: callee })).data.notifications
      .find(item => item.entityId === removed.data.callId);
    assert.equal(removedInvite.entityStatus, null);
    assert.equal((await request(`/api/video/calls/${removed.data.callId}/join`, { user: callee, body: {} })).status, 404);

    const professional = await register('video-invite-pro@example.test', 'pro');
    await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [professional.user.id]);
    assert.equal((await request('/api/contacts', { user: professional, body: { contactUserId: callee.user.id } })).status, 201);
    const proCall = await request('/api/video/token', { user: professional, body: { contactId: callee.user.id } });
    assert.equal(proCall.status, 200);
    await db.query("UPDATE app_users SET verification_status = 'pending' WHERE id = $1", [professional.user.id]);
    assert.equal((await request(`/api/video/calls/${proCall.data.callId}`, { user: callee })).data.status, 'unavailable');
    assert.equal((await request(`/api/video/calls/${proCall.data.callId}/join`, { user: callee, body: {} })).status, 404);
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = originalKey;
  }
});

test('unread counts exclude video invitations that can no longer be answered', async () => {
  const caller = await register('video-count-caller@example.test', 'aidant');
  const callee = await register('video-count-callee@example.test', 'senior');
  await db.query("UPDATE app_users SET premium_status = 'active', premium_until = NULL WHERE id = $1", [callee.user.id]);
  await request('/api/contacts', { user: caller, body: { contactUserId: callee.user.id } });
  const callId = randomUUID();
  const inviteId = randomUUID();
  await db.query(
    `INSERT INTO app_video_calls (id, caller_user_id, callee_user_id, room_name, status)
     VALUES ($1, $2, $3, 'test-room', 'ringing')`, [callId, caller.user.id, callee.user.id]
  );
  await db.query(
    `INSERT INTO app_notifications (id, user_id, notification_type, title, message, entity_type, entity_id)
     VALUES ($1, $2, 'video_call_invite', 'Appel', 'Invitation', 'video_call', $3)`,
    [inviteId, callee.user.id, callId]
  );
  await db.query(
    `INSERT INTO app_notifications (id, user_id, notification_type, title, message)
     VALUES ($1, $2, 'care_visit_changed', 'Rendez-vous', 'Modifié')`,
    [randomUUID(), callee.user.id]
  );
  async function checkCount(count) {
    const list = await request('/api/notifications', { user: callee });
    assert.equal(list.status, 200);
    assert.equal(list.data.unreadCount, count);
    const context = await request('/api/assistant/context/today', { user: callee });
    assert.equal(context.status, 200);
    assert.match(context.data.text, new RegExp(`${count} notification\\(s\\) non lue\\(s\\)`));
    return list.data.notifications.find(item => item.id === inviteId);
  }
  assert.equal((await checkCount(2)).entityStatus, 'ringing');
  await db.query('UPDATE app_notifications SET read_at = CURRENT_TIMESTAMP WHERE id = $1', [inviteId]);
  await checkCount(1);
  await db.query('UPDATE app_notifications SET read_at = NULL WHERE id = $1', [inviteId]);
  await db.query("UPDATE app_video_calls SET status = 'connected' WHERE id = $1", [callId]);
  assert.equal((await checkCount(1)).entityStatus, 'connected');
  await db.query("UPDATE app_video_calls SET status = 'ended' WHERE id = $1", [callId]);
  await checkCount(1);
  await db.query("UPDATE app_video_calls SET status = 'ringing', created_at = CURRENT_TIMESTAMP - INTERVAL '6 minutes' WHERE id = $1", [callId]);
  assert.equal((await checkCount(1)).entityStatus, null);
  await db.query("UPDATE app_video_calls SET created_at = CURRENT_TIMESTAMP WHERE id = $1", [callId]);
  await checkCount(2);
  await request(`/api/contacts/${callee.user.id}`, { user: caller, method: 'DELETE' });
  assert.equal((await checkCount(1)).entityStatus, null);
});

test('removing a contact while Daily creates a room cancels the invitation and closes that room', async () => {
  const caller = await register('video-race-caller@example.test', 'senior');
  const callee = await register('video-race-callee@example.test', 'aidant');
  await request('/api/contacts', { user: caller, body: { contactUserId: callee.user.id } });
  const originalFetch = global.fetch;
  const originalKey = process.env.DAILY_API_KEY;
  let releaseRoom;
  let startedRoom;
  const roomStarted = new Promise(resolve => { startedRoom = resolve; });
  const deletedRooms = [];
  process.env.DAILY_API_KEY = 'test-key';
  global.fetch = async (url, options) => {
    if (url === 'https://api.daily.co/v1/rooms') {
      startedRoom();
      await new Promise(resolve => { releaseRoom = resolve; });
      return { ok: true, json: async () => ({ url: 'https://example.test/room' }) };
    }
    if (url === 'https://api.daily.co/v1/meeting-tokens') {
      return { ok: true, json: async () => ({ token: 'test-token' }) };
    }
    if (url.startsWith('https://api.daily.co/v1/rooms/')) {
      deletedRooms.push(url);
      return { ok: true };
    }
    return originalFetch(url, options);
  };
  try {
    const pending = request('/api/video/token', { user: caller, body: { contactId: callee.user.id } });
    await roomStarted;
    assert.equal((await request(`/api/contacts/${callee.user.id}`, { user: caller, method: 'DELETE' })).status, 200);
    releaseRoom();
    const result = await pending;
    assert.equal(result.status, 403);
    assert.equal(result.data.error, 'Ce contact n’est plus disponible pour la visio.');
    assert.equal(deletedRooms.length, 1);
    assert.equal((await request('/api/notifications', { user: callee })).data.notifications
      .filter(item => item.type === 'video_call_invite').length, 0);
    assert.equal((await db.query('SELECT id FROM app_video_calls WHERE caller_user_id = $1', [caller.user.id])).rows.length, 0);
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = originalKey;
  }
});

test('video provider failures do not leave a usable invitation and failed room closure can be retried', async () => {
  const caller = await register('video-failure-caller@example.test', 'senior');
  const callee = await register('video-failure-callee@example.test', 'aidant');
  await request('/api/contacts', { user: caller, body: { contactUserId: callee.user.id } });
  const originalFetch = global.fetch;
  const originalKey = process.env.DAILY_API_KEY;
  let tokenFails = true;
  let deleteFails = false;
  let deleteCount = 0;
  process.env.DAILY_API_KEY = 'test-key';
  global.fetch = async (url, options) => {
    if (url === 'https://api.daily.co/v1/rooms') {
      return { ok: true, json: async () => ({ url: 'https://example.test/room' }) };
    }
    if (url === 'https://api.daily.co/v1/meeting-tokens') {
      return tokenFails
        ? { ok: false, json: async () => ({ error: 'provider error' }) }
        : { ok: true, json: async () => ({ token: 'test-token' }) };
    }
    if (url.startsWith('https://api.daily.co/v1/rooms/') && options.method === 'DELETE') {
      deleteCount++;
      return { ok: !deleteFails, status: deleteFails ? 503 : 200 };
    }
    return originalFetch(url, options);
  };
  try {
    const create = () => request('/api/video/token', { user: caller, body: { contactId: callee.user.id } });
    delete process.env.DAILY_API_KEY;
    assert.equal((await create()).status, 500);
    assert.equal(deleteCount, 0);
    process.env.DAILY_API_KEY = 'test-key';
    assert.equal((await create()).status, 500);
    assert.equal(deleteCount, 1);
    assert.equal((await request('/api/notifications', { user: callee })).data.notifications
      .filter(item => item.type === 'video_call_invite').length, 0);
    tokenFails = false;
    const created = await create();
    assert.equal(created.status, 200);
    const endPath = `/api/video/calls/${created.data.callId}/end`;
    deleteFails = true;
    assert.equal((await request(endPath, { user: callee, body: {} })).status, 500);
    assert.equal((await request(`/api/video/calls/${created.data.callId}`, { user: caller })).data.status, 'ended');
    assert.equal((await request(`/api/video/calls/${created.data.callId}/join`, { user: callee, body: {} })).status, 404);
    deleteFails = false;
    assert.equal((await request(endPath, { user: callee, body: {} })).status, 200);
    assert.equal(deleteCount, 3);
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = originalKey;
  }
});

test('calendar and conflicts isolate identified bookings and conservatively cover legacy multi-profile bookings', async () => {
      const first = await register('calendar-first@example.test', 'senior');
      const second = await register('calendar-second@example.test', 'senior');
      const outsider = await register('calendar-outsider@example.test', 'senior');
      const aidant = await register('calendar-aidant@example.test', 'aidant');
      const pro = await register('calendar-pro@example.test', 'senior');
      const firstCoordinates = await request('/api/senior/home-address', { user: first, method: 'PUT', body: {
        city: 'Lyon', address: '12 rue des Lilas', shareAddressAfterAcceptance: true
      } });
      const secondCoordinates = await request('/api/senior/home-address', { user: second, method: 'PUT', body: {
        city: 'Nantes', address: '8 avenue du Parc', shareAddressAfterAcceptance: true
      } });
      assert.equal(firstCoordinates.status, 200);
      assert.equal(secondCoordinates.status, 200);
      assert.equal((await request('/api/senior/home-address', { user: aidant })).status, 403);
      assert.equal((await request('/api/senior/home-address', { user: outsider, method: 'PUT', body: {
        city: 'Lille', address: '', shareAddressAfterAcceptance: true
      } })).status, 400);
      await db.query(`UPDATE app_users SET role = 'pro', verification_status = 'approved', verification_reviewed_at = CURRENT_TIMESTAMP
        WHERE id = $1`, [pro.user.id]);
      assert.equal((await request('/api/senior/home-address', { user: pro })).status, 403);
      await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
        VALUES ($1, $2, $1), ($1, $3, $1)`, [aidant.user.id, first.user.seniorId, second.user.seniorId]);
      const start = new Date(Date.now() + 5 * 86400000);
      start.setUTCHours(10, 0, 0, 0);
      const firstTime = new Date(start.getTime() + 2 * 3600000);
      const secondTime = new Date(start.getTime() + 4 * 3600000);
      const legacy = randomUUID();
      const booking1 = randomUUID();
      const booking2 = randomUUID();
      await db.query(`INSERT INTO app_directory_bookings
        (id, requester_user_id, professional_user_id, senior_profile_id, scheduled_at, duration_minutes, google_event_id, status)
        VALUES ($1, $4, $5, NULL, $6, 60, 'legacy', 'confirmed'),
               ($2, $4, $5, $7, $8, 60, 'first', 'confirmed'),
               ($3, $4, $5, $9, $10, 60, 'second', 'confirmed')`,
        [legacy, booking1, booking2, aidant.user.id, pro.user.id, start, first.user.seniorId,
          firstTime, second.user.seniorId, secondTime]);
      const from = new Date(start.getTime() - 86400000).toISOString().slice(0, 10);
      const to = new Date(start.getTime() + 2 * 86400000).toISOString().slice(0, 10);
      const path = `/api/planning/calendar?start=${from}&end=${to}`;
      const firstView = await request(path, { user: aidant, seniorId: first.user.seniorId });
      const secondView = await request(path, { user: aidant, seniorId: second.user.seniorId });
      assert.equal(firstView.status, 200);
      assert.deepEqual(firstView.data.events.map(event => event.id), [null, booking1]);
      assert.deepEqual(secondView.data.events.map(event => event.id), [null, booking2]);
      assert.match(firstView.data.events[0].title, /personne non identifiée/);
      const directory = await request('/api/directory/bookings', { user: aidant, seniorId: first.user.seniorId });
      assert.deepEqual(new Set(directory.data.bookings.map(booking => booking.id)), new Set([null, booking1]));
      assert.equal(directory.data.bookings.find(booking => booking.id === null).professionalId, null);
      assert.equal((await request(path, { user: aidant, seniorId: outsider.user.seniorId })).status, 403);
      const withoutSenior = await request(path, { user: aidant });
      assert.equal(withoutSenior.status, 200);
      assert.deepEqual(withoutSenior.data.events, []);
      assert.deepEqual((await request('/api/calendar/planning/requests', { user: aidant })).data.requests, []);
      assert.deepEqual((await request(path, { user: outsider })).data.events, []);
      const client = { query: (sql, params) => db.query(sql, params) };
      for (const seniorId of [first.user.seniorId, second.user.seniorId]) {
        await assert.rejects(assertScheduleAvailable(client, {
          professionalId: randomUUID(), seniorId, start, durationMinutes: 30
        }), error => error.status === 409);
      }
      await assertScheduleAvailable(client, {
        professionalId: randomUUID(), seniorId: outsider.user.seniorId, start, durationMinutes: 30
      });
      await assertScheduleAvailable(client, {
        professionalId: randomUUID(), seniorId: second.user.seniorId, start: firstTime, durationMinutes: 30
      });
      const calendar = require('../google-calendar');
      const methods = ['decryptRefreshToken', 'getAccessToken', 'getBusyIntervals', 'createHoldEvent', 'confirmHoldEvent', 'deleteHoldEvent'];
      const originals = Object.fromEntries(methods.map(name => [name, calendar[name]]));
      const confirmedAttendees = [];
      Object.assign(calendar, {
        decryptRefreshToken: () => 'token',
        getAccessToken: async () => 'access',
        getBusyIntervals: async () => [],
        createHoldEvent: async () => randomUUID(),
        confirmHoldEvent: async (_accessToken, _eventId, attendeeEmail) => confirmedAttendees.push(attendeeEmail),
        deleteHoldEvent: async () => {}
      });
      try {
        const weekly = Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, startTime: '08:00', endTime: '20:00' }));
        await db.query(`UPDATE app_users SET directory_listed = TRUE, home_latitude = 48,
          home_longitude = 2, google_calendar_refresh_token = 'token', appointment_timezone = 'UTC',
          appointment_weekly_hours = $2::jsonb, appointment_duration_minutes = 60 WHERE id = $1`,
          [pro.user.id, JSON.stringify(weekly)]);
        const newTime = new Date(start.getTime() + 6 * 3600000);
        const route = `/api/directory/${pro.user.id}/bookings`;
        assert.equal((await request(route, { user: aidant, body: { start: newTime.toISOString() } })).status, 409);
        assert.equal((await request(route, { user: outsider, body: { start: newTime.toISOString() } })).status, 400);
        assert.equal((await request(route, { user: aidant, seniorId: outsider.user.seniorId,
          body: { start: newTime.toISOString() } })).status, 403);
        const created = await request(route, { user: aidant, seniorId: second.user.seniorId,
          body: { start: newTime.toISOString() } });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        const saved = await db.query('SELECT senior_profile_id FROM app_directory_bookings WHERE id = $1', [created.data.id]);
        assert.equal(saved.rows[0].senior_profile_id, second.user.seniorId);

        const contacts = await request('/api/directory/booking-contacts', { user: pro });
        assert.equal(contacts.status, 200);
        assert.deepEqual(new Set(contacts.data.clients.map(item => item.seniorProfileId)),
          new Set([first.user.seniorId, second.user.seniorId]));
        assert.equal((await request('/api/directory/booking-contacts', { user: first })).status, 403);
        const availabilityDate = start.toISOString().slice(0, 10);
        assert.equal((await request(`/api/directory/${pro.user.id}/availability?date=${availabilityDate}`,
          { user: pro })).status, 200);

        const proposalTime = new Date(start.getTime() + 8 * 3600000);
        const proposalPath = '/api/directory/bookings/propose';
        assert.equal((await request(proposalPath, { user: pro, body: {
          seniorProfileId: outsider.user.seniorId, start: proposalTime.toISOString()
        } })).status, 404);
        const proposal = await request(proposalPath, { user: pro, body: {
          seniorProfileId: first.user.seniorId, start: proposalTime.toISOString()
        } });
        assert.equal(proposal.status, 201, JSON.stringify(proposal.data));
        const professionalBookings = await request('/api/directory/bookings', { user: pro });
        const professionalProposal = professionalBookings.data.bookings.find(item => item.id === proposal.data.id);
        assert.equal(professionalProposal.createdByRole, 'pro');
        assert.equal(professionalProposal.seniorName, first.user.name);
        assert.equal(professionalProposal.seniorCity, 'Lyon');
        assert.equal(professionalProposal.seniorAddress, null);
        const pendingCalendar = await request(path, { user: pro });
        const pendingCalendarEvent = pendingCalendar.data.events.find(item => item.id === proposal.data.id);
        assert.equal(pendingCalendarEvent.title, first.user.name);
        assert.equal(pendingCalendarEvent.person, 'Lyon');
        assert.equal(pendingCalendarEvent.homeAddress, null);
        const seniorBookings = await request('/api/directory/bookings', { user: first });
        const seniorProposal = seniorBookings.data.bookings.find(item => item.id === proposal.data.id);
        assert.equal(seniorProposal.createdByRole, 'pro');
        assert.equal(seniorProposal.status, 'pending');
        const seniorCalendar = await request(path, { user: first });
        const seniorCalendarEvent = seniorCalendar.data.events.find(item => item.id === proposal.data.id);
        assert.equal(seniorCalendarEvent.person, null);
        assert.equal(seniorCalendarEvent.homeAddress, null);
        const outsiderDecision = await request(`/api/directory/bookings/${proposal.data.id}`, {
          user: outsider, method: 'PATCH', body: { decision: 'confirmed' }
        });
        assert.equal(outsiderDecision.status, 404);
        const selfDecision = await request(`/api/directory/bookings/${proposal.data.id}`, {
          user: pro, method: 'PATCH', body: { decision: 'confirmed' }
        });
        assert.equal(selfDecision.status, 404);
        const accepted = await request(`/api/directory/bookings/${proposal.data.id}`, {
          user: aidant, seniorId: first.user.seniorId,
          method: 'PATCH', body: { decision: 'confirmed' }
        });
        assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
        assert.equal(confirmedAttendees[confirmedAttendees.length - 1], first.user.email);
        const savedProposal = await db.query(
          'SELECT status FROM app_directory_bookings WHERE id = $1', [proposal.data.id]
        );
        assert.equal(savedProposal.rows[0].status, 'confirmed');
        const confirmedBookings = await request('/api/directory/bookings', { user: pro });
        assert.equal(confirmedBookings.data.bookings.find(item => item.id === proposal.data.id).seniorAddress,
          '12 rue des Lilas');
        const confirmedCalendar = await request(path, { user: pro });
        assert.equal(confirmedCalendar.data.events.find(item => item.id === proposal.data.id).homeAddress,
          '12 rue des Lilas');
        const consentRevoked = await request('/api/senior/home-address', { user: first, method: 'PUT', body: {
          city: 'Lyon', address: '12 rue des Lilas', shareAddressAfterAcceptance: false
        } });
        assert.equal(consentRevoked.status, 200);
        const revokedBookings = await request('/api/directory/bookings', { user: pro });
        assert.equal(revokedBookings.data.bookings.find(item => item.id === proposal.data.id).seniorAddress, null);
        const proposalNotifications = await db.query(
          'SELECT user_id FROM app_notifications WHERE entity_id = $1', [proposal.data.id]
        );
        assert.ok(proposalNotifications.rows.some(row => row.user_id === first.user.id));
        assert.ok(proposalNotifications.rows.some(row => row.user_id === aidant.user.id));
      } finally {
        Object.assign(calendar, originals);
      }
      const locks = new Map();
      const makeClient = () => {
        const held = [];
        return {
          async query(sql, params) {
            if (!sql.includes('pg_advisory_xact_lock')) return db.query(sql, params);
            const key = params[0];
            const previous = locks.get(key) || Promise.resolve();
            let release;
            const own = new Promise(resolve => { release = resolve; });
            locks.set(key, own);
            await previous;
            held.push(release);
            return { rows: [] };
          },
          release() { held.reverse().forEach(release => release()); }
        };
      };
      let firstLocked;
      const locked = new Promise(resolve => { firstLocked = resolve; });
      let finishFirst;
      const pause = new Promise(resolve => { finishFirst = resolve; });
      const raceTime = new Date(start.getTime() + 9 * 3600000);
      const createConcurrent = async (professionalId, wait) => {
        const tx = makeClient();
        try {
          await lockScheduleParticipants(tx, professionalId, first.user.seniorId);
          if (wait) { firstLocked(); await pause; }
          await assertScheduleAvailable(tx, { professionalId, seniorId: first.user.seniorId,
            start: raceTime, durationMinutes: 60 });
          await db.query(`INSERT INTO app_directory_bookings
            (id, requester_user_id, professional_user_id, senior_profile_id, scheduled_at,
             duration_minutes, google_event_id, status)
            VALUES ($1, $2, $3, $4, $5, 60, $6, 'confirmed')`,
            [randomUUID(), aidant.user.id, pro.user.id, first.user.seniorId, raceTime, randomUUID()]);
        } finally {
          tx.release();
        }
      };
      const competingA = createConcurrent(randomUUID(), true);
      await locked;
      const competingB = createConcurrent(randomUUID(), false);
      finishFirst();
      const outcomes = await Promise.allSettled([competingA, competingB]);
      assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1,
        outcomes.map(outcome => outcome.reason?.message).join('; '));
      assert.equal(outcomes.find(outcome => outcome.status === 'rejected').reason.status, 409);
});

test('consent, suspension, administrator email and confirmation protect senior data', async () => {
  const senior = await register('senior@example.test', 'senior');
  const other = await register('other@example.test', 'senior');
  const aidant = await register('aidant@example.test', 'aidant');
  const admin = await register('admin@example.test', 'senior');
  const guardian = await register('guardian@example.test', 'aidant', true);
  const seniorId = senior.user.seniorId;
  const seniorUserId = senior.user.id;
  const aidantUserId = aidant.user.id;

  const guardianLink = `/api/admin/accounts/${guardian.user.id}/senior-links`;
  assert.equal((await request('/api/notifications/config', { user: guardian })).status, 200);
  assert.equal((await request('/api/notifications/preferences', { user: guardian })).status, 200);
  assert.equal((await request('/api/aidant/seniors', { user: guardian })).status, 403);
  assert.equal((await request(guardianLink, {
    user: admin, admin: true, body: { seniorUserId }
  })).status, 409);
  assert.equal((await request(`/api/admin/accounts/${aidantUserId}/senior-links`, {
    user: admin, admin: true, body: { seniorUserId }
  })).status, 409);
  const verification = `/api/admin/accounts/${guardian.user.id}/guardian-verification`;
  assert.equal((await request(verification, {
    user: admin, admin: true, method: 'PATCH', body: { verificationStatus: 'approved' }
  })).status, 409);
  for (const type of ['identity', 'guardianship']) {
    const upload = await fetch(`${baseUrl}/api/legal-guardian/documents/${type}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${guardian.token}`, 'Content-Type': 'application/pdf' },
      body: Buffer.from('%PDF-1.4\n')
    });
    assert.equal(upload.status, 200);
  }
  assert.equal((await request(verification, {
    user: aidant, method: 'PATCH', body: { verificationStatus: 'approved' }
  })).status, 403);
  assert.equal((await request(verification, {
    user: admin, admin: true, method: 'PATCH', body: { verificationStatus: 'approved' }
  })).status, 200);
  assert.equal((await request('/api/legal-guardian/documents', { user: guardian })).data.documents.length, 0);
  assert.equal((await request('/api/senior-links/requests', {
    user: guardian, body: { email: 'senior@example.test' }
  })).status, 403);
  assert.equal((await request(guardianLink, {
    user: admin, admin: true, body: { seniorUserId }
  })).status, 201);
  assert.equal((await request('/api/logs/all', { user: guardian, seniorId })).status, 200);

  assert.equal((await request('/api/logs/all', { user: aidant, seniorId })).status, 403);
  const missing = await request('/api/senior-links/requests', {
    user: aidant, body: { email: 'unknown@example.test' }
  });

  const submitted = await request('/api/senior-links/requests', {
    user: aidant, body: { email: 'senior@example.test' }
  });
  assert.equal(submitted.status, 202);
  assert.deepEqual(submitted.data, missing.data);
  const inbox = await request('/api/senior-links', { user: senior });
  assert.equal(inbox.data.requests.length, 1);
  const requestId = inbox.data.requests[0].id;
  const decisionPath = `/api/senior-links/requests/${requestId}/decision`;
  const notice = (await request('/api/notifications', { user: senior })).data.notifications
    .find(item => item.type === 'senior_link_request' && item.entityId === requestId);
  assert.equal(notice.requesterName, inbox.data.requests[0].aidant_name);
  assert.equal((await request(decisionPath, { user: other, body: { decision: 'accept' } })).status, 404);
  assert.equal((await request(decisionPath, { user: senior, body: { decision: 'decline' } })).status, 200);
  assert.ok(!(await request('/api/notifications', { user: senior })).data.notifications.some(item => item.entityId === requestId));
  assert.equal((await request('/api/logs/all', { user: aidant, seniorId })).status, 403);
  assert.equal((await request(decisionPath, { user: senior, body: { decision: 'accept' } })).status, 404);
  await request('/api/senior-links/requests', { user: aidant, body: { email: 'senior@example.test' } });
  const acceptedId = (await request('/api/senior-links', { user: senior })).data.requests[0].id;
  assert.equal((await request(`/api/senior-links/requests/${acceptedId}/decision`, {
    user: senior, body: { decision: 'accept' }
  })).status, 200);
  assert.ok(!(await request('/api/notifications', { user: senior })).data.notifications.some(item => item.entityId === acceptedId));
  assert.equal((await request('/api/auth/me', { user: senior })).status, 200);
  assert.equal((await request('/api/auth/me', { user: aidant })).status, 200);
  assert.equal((await request('/api/logs/all', { user: aidant, seniorId })).status, 200);

  assert.equal((await request('/api/senior-links/removals', {
    user: aidant, body: { otherUserId: seniorUserId }
  })).status, 202);
  assert.equal((await request('/api/logs/all', { user: aidant, seniorId })).status, 200);
  const adminList = await request('/api/admin/senior-link-removals', { user: admin, admin: true });
  assert.equal(adminList.data.requests.length, 1);
  const adminDelete = `/api/admin/accounts/${aidantUserId}/senior-links/${seniorId}`;
  assert.equal((await request(adminDelete, { user: admin, admin: true, method: 'DELETE' })).status, 200);
  assert.equal((await request('/api/logs/all', { user: aidant, seniorId })).status, 403);

  await request('/api/senior-links/requests', { user: aidant, body: { email: 'senior@example.test' } });
  const secondRequest = (await request('/api/senior-links', { user: senior })).data.requests[0].id;
  await request(`/api/senior-links/requests/${secondRequest}/decision`, {
    user: senior, body: { decision: 'accept' }
  });
  assert.equal((await request('/api/senior-links/removals', {
    user: senior, body: { otherUserId: aidantUserId }
  })).data.suspended, true);
  assert.equal((await request('/api/logs/all', { user: aidant, seniorId })).status, 403);
  assert.equal((await request(adminDelete, { user: admin, admin: true, method: 'DELETE' })).status, 409);

  const removal = (await request('/api/admin/senior-link-removals', { user: admin, admin: true })).data.requests[0];
  const send = `/api/admin/senior-link-removals/${removal.id}/send-code`;
  assert.equal((await request(send, { user: other, body: {} })).status, 403);
  failEmail = true;
  assert.equal((await request(send, { user: admin, admin: true, body: {} })).status, 500);
  failEmail = false;
  assert.equal((await request(send, { user: admin, admin: true, body: {} })).status, 200);
  assert.equal(sentCode.email, 'senior@example.test');
  const updatedRemoval = (await request('/api/admin/senior-link-removals', { user: admin, admin: true }))
    .data.requests.find(item => item.id === removal.id);
  assert.ok(Date.parse(updatedRemoval.code_expires_at) > Date.now());
  assert.equal(updatedRemoval.code_expired, false);
  const confirm = `/api/senior-links/removals/${removal.id}/confirm`;
  assert.equal((await request(send, { user: admin, admin: true, body: {} })).status, 429);
  assert.equal((await request(confirm, { user: senior, body: { code: '0'.repeat(32) } })).status, 400);
  assert.equal((await request(confirm, { user: other, body: { code: sentCode.code } })).status, 400);
  const expiredCode = sentCode.code;
  await db.query(
    "UPDATE app_aidant_unlink_requests SET code_sent_at = CURRENT_TIMESTAMP - INTERVAL '31 minutes', code_expires_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id = $1",
    [removal.id]
  );
  const expiredRemoval = (await request('/api/admin/senior-link-removals', { user: admin, admin: true }))
    .data.requests.find(item => item.id === removal.id);
  assert.equal(expiredRemoval.code_expired, true);
  assert.equal((await request(confirm, { user: senior, body: { code: expiredCode } })).status, 400);
  assert.equal((await request(send, { user: admin, admin: true, body: {} })).status, 200);
  assert.notEqual(sentCode.code, expiredCode);
  assert.equal((await request(confirm, { user: senior, body: { code: expiredCode } })).status, 400);
  assert.equal((await request(confirm, { user: senior, body: { code: sentCode.code } })).status, 200);
  assert.equal((await request(confirm, { user: senior, body: { code: sentCode.code } })).status, 400);
  assert.equal((await request('/api/logs/all', { user: aidant, seniorId })).status, 403);
});

test('administrator confirms only a pending request after verifying the senior agreement', async () => {
  const senior = await register('admin-consent-senior@example.test', 'senior');
  const aidant = await register('admin-consent-aidant@example.test', 'aidant');
  const admin = (await request('/api/auth/login', { body: { email: 'admin@example.test', password: 'a-test-password-123' } })).data;
  const listPath = '/api/admin/senior-link-requests';
  const body = { confirmed: true, note: 'Accord confirmé directement par téléphone.' };
  assert.equal((await request(listPath, { user: aidant, admin: true })).status, 403);
  assert.equal((await request(listPath, { user: admin })).status, 403);
  assert.equal((await request(`/api/admin/senior-link-requests/${randomUUID()}/confirm`,
    { user: admin, admin: true, body })).status, 404);
  await request('/api/senior-links/requests', { user: aidant, body: { email: 'admin-consent-senior@example.test' } });
  let pending = (await request('/api/senior-links', { user: senior })).data.requests[0];
  const path = `/api/admin/senior-link-requests/${pending.id}/confirm`;
  assert.ok((await request(listPath, { user: admin, admin: true })).data.requests.some(row => row.id === pending.id));
  assert.equal((await request(path, { user: aidant, admin: true, body })).status, 403);
  assert.equal((await request(path, { user: admin, admin: true, body: { ...body, confirmed: false } })).status, 400);
  assert.equal((await request(path, { user: admin, admin: true, body: { ...body, note: 'court' } })).status, 400);
  assert.equal((await request('/api/logs/all', { user: aidant, seniorId: senior.user.seniorId })).status, 403);
  for (const [column, value, restore] of [
    ['is_active', false, true], ['admin_password_change_required', true, false]
  ]) {
    await db.query(`UPDATE app_users SET ${column} = $2 WHERE id = $1`, [senior.user.id, value]);
    assert.equal((await request(path, { user: admin, admin: true, body })).status, 404);
    assert.ok(!(await request(listPath, { user: admin, admin: true })).data.requests.some(row => row.id === pending.id));
    await db.query(`UPDATE app_users SET ${column} = $2 WHERE id = $1`, [senior.user.id, restore]);
  }
  await db.query('UPDATE app_users SET is_active = FALSE WHERE id = $1', [aidant.user.id]);
  assert.equal((await request(path, { user: admin, admin: true, body })).status, 404);
  await db.query('UPDATE app_users SET is_active = TRUE WHERE id = $1', [aidant.user.id]);
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by, suspended_at)
    VALUES ($1, $2, $3, CURRENT_TIMESTAMP)`, [aidant.user.id, senior.user.seniorId, senior.user.id]);
  assert.equal((await request(path, { user: admin, admin: true, body })).status, 409);
  assert.equal((await request('/api/logs/all', { user: aidant, seniorId: senior.user.seniorId })).status, 403);
  await db.query('DELETE FROM app_aidant_senior_links WHERE aidant_user_id = $1 AND senior_profile_id = $2',
    [aidant.user.id, senior.user.seniorId]);
  assert.equal((await request(`/api/senior-links/requests/${pending.id}/decision`, {
    user: senior, body: { decision: 'decline' }
  })).status, 200);
  assert.equal((await request(path, { user: admin, admin: true, body })).status, 404);
  await request('/api/senior-links/requests', { user: aidant, body: { email: 'admin-consent-senior@example.test' } });
  pending = (await request('/api/senior-links', { user: senior })).data.requests[0];
  const confirm = `/api/admin/senior-link-requests/${pending.id}/confirm`;
  assert.equal((await request(confirm, { user: admin, admin: true, body })).status, 200);
  assert.ok(!(await request('/api/notifications', { user: senior })).data.notifications
    .some(item => item.type === 'senior_link_request' && item.entityId === pending.id));
  assert.equal((await request(confirm, { user: admin, admin: true, body })).status, 404);
  const audit = (await db.query('SELECT status, confirmed_by_admin, admin_confirmation_note FROM app_aidant_link_requests WHERE id = $1', [pending.id])).rows[0];
  assert.equal(audit.status, 'accepted');
  assert.equal(audit.confirmed_by_admin, admin.user.id);
  assert.equal(audit.admin_confirmation_note, body.note);
  const notices = (await db.query(`SELECT user_id FROM app_notifications
    WHERE entity_id = $1 AND notification_type = 'senior_link_decision'`, [pending.id])).rows;
  assert.deepEqual(new Set(notices.map(row => row.user_id)), new Set([senior.user.id, aidant.user.id]));
  assert.equal((await request('/api/logs/all', { user: aidant, seniorId: senior.user.seniorId })).status, 200);
  await db.query(`INSERT INTO app_logs (senior_id, author_id, content, log_type)
    VALUES ($1, 1, 'private-admin-consent-test', 'note')`, [senior.user.seniorId]);
  const adminLogs = await request('/api/logs/all', { user: admin, seniorId: senior.user.seniorId });
  assert.equal(adminLogs.status, 200);
  assert.ok(!adminLogs.data.some(log => log.content === 'private-admin-consent-test'));
});

test('association refuses an existing conflict with an unidentified legacy booking and removal releases it', async () => {
  const senior = await register('link-conflict-senior@example.test', 'senior');
  const aidant = await register('link-conflict-aidant@example.test', 'aidant');
  const firstPro = await register('link-conflict-pro1@example.test', 'senior');
  const secondPro = await register('link-conflict-pro2@example.test', 'senior');
  const legacyId = randomUUID();
  const occupiedId = randomUUID();
  const start = new Date(Date.now() + 6 * 86400000);
  await db.query(`INSERT INTO app_directory_bookings
    (id, requester_user_id, professional_user_id, senior_profile_id, scheduled_at,
     duration_minutes, google_event_id, status)
    VALUES ($1, $3, $5, NULL, $7, 60, 'legacy-link', 'confirmed'),
           ($2, $4, $6, $8, $7, 60, 'known-link', 'confirmed')`,
    [legacyId, occupiedId, aidant.user.id, senior.user.id, firstPro.user.id,
      secondPro.user.id, start, senior.user.seniorId]);
  assert.equal((await request('/api/senior-links/requests', {
    user: aidant, body: { email: 'link-conflict-senior@example.test' }
  })).status, 202);
  const requestId = (await request('/api/senior-links', { user: senior })).data.requests[0].id;
  const decision = `/api/senior-links/requests/${requestId}/decision`;
  const refused = await request(decision, { user: senior, body: { decision: 'accept' } });
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /ancienne réservation/);
  const conflictAdmin = (await request('/api/auth/login', { body: { email: 'admin@example.test', password: 'a-test-password-123' } })).data;
  const adminRefused = await request(`/api/admin/senior-link-requests/${requestId}/confirm`, {
    user: conflictAdmin, admin: true, body: { confirmed: true, note: 'Accord confirmé directement par téléphone.' }
  });
  assert.equal(adminRefused.status, 409);
  assert.match(adminRefused.data.error, /ancienne réservation/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM app_aidant_senior_links WHERE aidant_user_id = $1',
    [aidant.user.id])).rows[0].n, 0);
  await db.query("UPDATE app_directory_bookings SET status = 'declined' WHERE id = $1", [occupiedId]);
  const secondLegacy = randomUUID();
  await db.query(`INSERT INTO app_directory_bookings
    (id, requester_user_id, professional_user_id, scheduled_at, duration_minutes, google_event_id, status)
    VALUES ($1, $2, $3, $4, 60, 'legacy-link-2', 'confirmed')`,
    [secondLegacy, aidant.user.id, secondPro.user.id, start]);
  const overlappingLegacy = await request(decision, { user: senior, body: { decision: 'accept' } });
  assert.equal(overlappingLegacy.status, 409);
  assert.match(overlappingLegacy.data.error, /réservations de cet aidant se chevauchent/);
  await db.query('DELETE FROM app_directory_bookings WHERE id = $1', [secondLegacy]);
  assert.equal((await request(decision, { user: senior, body: { decision: 'accept' } })).status, 200);
  const client = { query: (sql, params) => db.query(sql, params) };
  const check = () => assertScheduleAvailable(client, {
    professionalId: randomUUID(), seniorId: senior.user.seniorId, start, durationMinutes: 30
  });
  await assert.rejects(check(), error => error.status === 409);
  const admin = await request('/api/auth/login', {
    body: { email: 'admin@example.test', password: 'a-test-password-123' }
  });
  assert.equal(admin.status, 200);
  assert.equal((await request(`/api/admin/accounts/${aidant.user.id}/senior-links/${senior.user.seniorId}`,
    { user: admin.data, admin: true, method: 'DELETE' })).status, 200);
  await check();
});

test('rescheduling visits notifies the account owner and replaces the old invitation', async () => {
  const senior = await register('visit-reschedule-senior@example.test', 'senior');
  const oldPro = await register('visit-reschedule-old@example.test', 'pro');
  const newPro = await register('visit-reschedule-new@example.test', 'pro');
  const admin = await register('visit-reschedule-admin@example.test', 'senior');
  for (const professional of [oldPro, newPro]) {
    await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [professional.user.id]);
  }
  const organization = randomUUID();
  const recipient = randomUUID();
  const unownedProfile = randomUUID();
  const unownedRecipient = randomUUID();
  const visits = [randomUUID(), randomUUID()];
  await db.query('INSERT INTO planning_organizations (id, name, coordinator_user_id) VALUES ($1, $2, $3)',
    [organization, 'Equipe', admin.user.id]);
  for (const professional of [oldPro, newPro]) {
    await db.query("INSERT INTO planning_org_members (organization_id, user_id, role) VALUES ($1, $2, 'professional')",
      [organization, professional.user.id]);
  }
  await db.query('INSERT INTO senior_profiles (id, name) VALUES ($1, $2)', [unownedProfile, 'Sans compte']);
  await db.query(`INSERT INTO planning_recipients (id, organization_id, senior_id, name, consent_at, created_by)
    VALUES ($1, $2, $3, 'Personne', CURRENT_TIMESTAMP, $4),
           ($5, $2, $6, 'Sans compte', CURRENT_TIMESTAMP, $4)`,
  [recipient, organization, senior.user.seniorId, oldPro.user.id, unownedRecipient, unownedProfile]);
  for (const scheduledAt of ['2098-02-02T10:00:00Z', '2098-07-02T10:00:00Z']) {
    const created = await request('/api/admin/care-visits', {
      user: admin, admin: true, body: {
        recipientId: recipient, organizationId: organization, assignedUserId: newPro.user.id,
        scheduledAt, durationMinutes: 30, visitType: 'Visite'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const invitation = (await db.query(`SELECT user_id, message FROM app_notifications
      WHERE entity_id = $1 AND notification_type = 'care_visit_invite'`, [created.data.visitId])).rows[0];
    assert.equal(invitation.user_id, newPro.user.id);
    assert.ok(invitation.message.includes(new Date(scheduledAt).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })));
    assert.match(invitation.message, /heure de Paris/);
  }
  for (const [index, visit] of visits.entries()) {
    await db.query(`INSERT INTO planning_visits
      (id, organization_id, recipient_id, assigned_user_id, scheduled_at, duration_minutes, visit_type, created_by, acceptance_status)
      VALUES ($1, $2, $3, $4, '2098-02-01T10:00:00Z', 30, 'Visite', $4, 'accepted')`,
    [visit, organization, index ? unownedRecipient : recipient, oldPro.user.id]);
    await db.query(`INSERT INTO app_notifications
      (id, user_id, notification_type, title, message, entity_type, entity_id)
      VALUES ($1, $2, 'care_visit_invite', 'Ancienne invitation', 'Ancienne', 'care_visit', $3)`,
    [randomUUID(), oldPro.user.id, visit]);
  }
  const scheduledAt = '2098-02-02T10:00:00Z';
  const update = (visit, user) => request(`/api/admin/care-visits/${visit}`, {
    user, admin: true, method: 'PATCH', body: { scheduledAt, assignedUserId: newPro.user.id }
  });
  assert.equal((await update(visits[0], senior)).status, 403);
  const expectedVisit = { scheduledAt: '2098-02-01T10:00:00Z', assignedUserId: oldPro.user.id, acceptanceStatus: 'accepted' };
  const guardedUpdate = expected => request(`/api/admin/care-visits/${visits[0]}`, {
    user: admin, admin: true, method: 'PATCH', body: { scheduledAt, assignedUserId: newPro.user.id, expectedVisit: expected }
  });
  assert.equal((await guardedUpdate(null)).status, 400);
  assert.equal((await guardedUpdate({ ...expectedVisit, scheduledAt: 'invalid' })).status, 400);
  const originalNotifications = (await db.query('SELECT id FROM app_notifications WHERE entity_id = $1', [visits[0]])).rows;
  const unchanged = await request(`/api/admin/care-visits/${visits[0]}`, {
    user: admin, admin: true, method: 'PATCH',
    body: { scheduledAt: '2098-02-01T11:00:00+01:00', assignedUserId: oldPro.user.id.toUpperCase() }
  });
  assert.equal(unchanged.status, 200);
  assert.equal(unchanged.data.updated, false);
  assert.equal(unchanged.data.acceptanceStatus, 'accepted');
  for (const stale of [
    { ...expectedVisit, scheduledAt: '2098-02-01T11:00:00Z' },
    { ...expectedVisit, assignedUserId: newPro.user.id },
    { ...expectedVisit, acceptanceStatus: 'pending' }
  ]) {
    assert.equal((await guardedUpdate(stale)).status, 409);
    const visit = (await db.query('SELECT assigned_user_id, scheduled_at, acceptance_status FROM planning_visits WHERE id = $1', [visits[0]])).rows[0];
    assert.equal(visit.assigned_user_id, oldPro.user.id);
    assert.equal(new Date(visit.scheduled_at).toISOString(), new Date(expectedVisit.scheduledAt).toISOString());
    assert.equal(visit.acceptance_status, 'accepted');
    assert.deepEqual((await db.query('SELECT id FROM app_notifications WHERE entity_id = $1', [visits[0]])).rows, originalNotifications);
  }
  for (const [index, visit] of visits.entries()) {
    const result = index ? await update(visit, admin) : await guardedUpdate(expectedVisit);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    const row = (await db.query('SELECT assigned_user_id, scheduled_at, acceptance_status FROM planning_visits WHERE id = $1', [visit])).rows[0];
    assert.equal(row.assigned_user_id, newPro.user.id);
    assert.equal(new Date(row.scheduled_at).toISOString(), new Date(scheduledAt).toISOString());
    assert.equal(row.acceptance_status, 'pending');
    const notifications = (await db.query('SELECT id, user_id, notification_type, title, message FROM app_notifications WHERE entity_id = $1', [visit])).rows;
    const repeated = await update(visit, admin);
    assert.equal(repeated.data.updated, false);
    assert.equal(repeated.data.acceptanceStatus, 'pending');
    assert.deepEqual((await db.query('SELECT id, user_id, notification_type, title, message FROM app_notifications WHERE entity_id = $1', [visit])).rows, notifications);
    const invite = notifications.filter(item => item.notification_type === 'care_visit_invite');
    assert.equal(invite.length, 1);
    assert.equal(invite[0].user_id, newPro.user.id);
    assert.ok(invite[0].message.includes(new Date(scheduledAt).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })));
    assert.match(invite[0].message, /heure de Paris/);
    const changed = notifications.filter(item => item.notification_type === 'care_visit_changed').map(item => item.user_id).sort();
    assert.deepEqual(changed, (index ? [admin.user.id, oldPro.user.id] : [senior.user.id, admin.user.id, oldPro.user.id]).sort());
    const formerProNotice = notifications.find(item => item.user_id === oldPro.user.id);
    assert.equal(formerProNotice.title, 'Rendez-vous réaffecté');
    assert.match(formerProNotice.message, /ne vous est plus affectée/);
    const formerProList = await request('/api/notifications', { user: oldPro });
    assert.equal(formerProList.status, 200);
    const listedNotice = formerProList.data.notifications.find(item => item.id === formerProNotice.id);
    assert.equal(listedNotice.type, 'care_visit_changed');
    assert.equal(listedNotice.message, formerProNotice.message);
    assert.equal(listedNotice.read, false);
    const openedNotice = await request(`/api/notifications/open/${formerProNotice.id}`, { user: oldPro });
    assert.equal(openedNotice.status, 200);
    assert.equal(openedNotice.data.message, formerProNotice.message);
    assert.equal((await request(`/api/notifications/open/${formerProNotice.id}`, { user: newPro })).status, 404);
  }
  const sameProVisit = randomUUID();
  const staleNotice = randomUUID();
  await db.query(`INSERT INTO planning_visits
    (id, organization_id, recipient_id, assigned_user_id, scheduled_at, duration_minutes, visit_type, created_by, acceptance_status)
    VALUES ($1, $2, $3, $4, '2098-02-01T10:00:00Z', 30, 'Visite', $4, 'pending')`,
  [sameProVisit, organization, recipient, newPro.user.id]);
  await db.query(`INSERT INTO app_notifications
    (id, user_id, notification_type, title, message, entity_type, entity_id)
    VALUES ($1, $2, 'care_visit_invite', 'Ancienne invitation', 'Ancienne', 'care_visit', $3)`,
  [staleNotice, newPro.user.id, sameProVisit]);
  assert.equal((await update(sameProVisit, admin)).status, 200);
  const sameProNotices = (await db.query(`SELECT notification_type FROM app_notifications
    WHERE entity_id = $1 AND user_id = $2`, [sameProVisit, newPro.user.id])).rows;
  assert.deepEqual(sameProNotices.map(item => item.notification_type), ['care_visit_invite']);
  const pendingInvitation = (await db.query(`SELECT id FROM app_notifications WHERE entity_id = $1 AND notification_type = 'care_visit_invite'`, [sameProVisit])).rows[0].id;
  await db.query("UPDATE planning_visits SET acceptance_status = 'declined' WHERE id = $1", [sameProVisit]);
  const resubmitted = await update(sameProVisit, admin);
  assert.equal(resubmitted.data.updated, true);
  assert.equal(resubmitted.data.acceptanceStatus, 'pending');
  assert.notEqual((await db.query(`SELECT id FROM app_notifications WHERE entity_id = $1 AND notification_type = 'care_visit_invite'`, [sameProVisit])).rows[0].id, pendingInvitation);
  const respond = notificationId => request(`/api/planning/visits/${sameProVisit}/response`, {
    user: newPro, body: { acceptanceStatus: 'accepted', notificationId }
  });
  assert.equal((await respond('not-a-uuid')).status, 400);
  assert.equal((await respond(null)).status, 400);
  const obsolete = await respond(staleNotice);
  assert.equal(obsolete.status, 409);
  assert.match(obsolete.data.error, /plus à jour/);
  assert.equal((await db.query('SELECT acceptance_status FROM planning_visits WHERE id = $1', [sameProVisit])).rows[0].acceptance_status, 'pending');
  const currentNotice = (await db.query(`SELECT id FROM app_notifications
    WHERE entity_id = $1 AND user_id = $2 AND notification_type = 'care_visit_invite'`,
  [sameProVisit, newPro.user.id])).rows[0].id;
  const unrelatedNotice = (await db.query(`SELECT id FROM app_notifications
    WHERE entity_id = $1 AND user_id = $2 AND notification_type = 'care_visit_invite'`,
  [visits[0], newPro.user.id])).rows[0].id;
  assert.equal((await respond(unrelatedNotice)).status, 409);
  const foreignNotice = randomUUID();
  await db.query(`INSERT INTO app_notifications
    (id, user_id, notification_type, title, message, entity_type, entity_id)
    VALUES ($1, $2, 'care_visit_invite', 'Autre compte', 'Autre compte', 'care_visit', $3)`,
  [foreignNotice, oldPro.user.id, sameProVisit]);
  assert.equal((await respond(foreignNotice)).status, 409);
  assert.equal((await request(`/api/notifications/${currentNotice}`, {
    user: newPro, method: 'PATCH', body: { read: true }
  })).status, 200);
  const accepted = await respond(currentNotice);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  assert.equal(accepted.data.acceptanceStatus, 'accepted');
  assert.equal((await request(`/api/planning/visits/${visits[1]}/response`, {
    user: newPro, body: { acceptanceStatus: 'declined' }
  })).status, 200);
  const removedNotice = (await db.query(`SELECT id FROM app_notifications
    WHERE entity_id = $1 AND user_id = $2 AND notification_type = 'care_visit_changed'
      AND title = 'Rendez-vous réaffecté'`, [visits[0], oldPro.user.id])).rows[0].id;
  const unrelatedChange = (await db.query(`SELECT id FROM app_notifications
    WHERE entity_id = $1 AND user_id = $2 AND notification_type = 'care_visit_changed'
      AND title = 'Rendez-vous réaffecté'`, [visits[1], oldPro.user.id])).rows[0].id;
  const otherNotice = randomUUID();
  await db.query(`INSERT INTO app_notifications
    (id, user_id, notification_type, title, message, entity_type, entity_id)
    VALUES ($1, $2, 'care_visit_changed', 'Rendez-vous modifié, en attente d’acceptation', 'Information', 'care_visit', $3)`,
  [otherNotice, oldPro.user.id, visits[0]]);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM app_notification_deliveries WHERE notification_id = $1',
    [removedNotice])).rows[0].count, 3);
  const reassign = assignedUserId => request(`/api/admin/care-visits/${visits[0]}`, {
    user: admin, admin: true, method: 'PATCH', body: { assignedUserId }
  });
  assert.equal((await reassign(senior.user.id)).status, 400);
  assert.equal((await request(`/api/notifications/open/${removedNotice}`, { user: oldPro })).status, 200);
  assert.equal((await reassign(oldPro.user.id)).status, 200);
  assert.equal((await request(`/api/notifications/open/${removedNotice}`, { user: oldPro })).status, 404);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM app_notification_deliveries WHERE notification_id = $1',
    [removedNotice])).rows[0].count, 0);
  assert.equal((await request(`/api/notifications/open/${unrelatedChange}`, { user: oldPro })).status, 200);
  assert.equal((await request(`/api/notifications/open/${otherNotice}`, { user: oldPro })).status, 200);
  const returnedAssignment = await request('/api/notifications', { user: oldPro });
  assert.ok(returnedAssignment.data.notifications.some(item =>
    item.entityId === visits[0] && item.type === 'care_visit_invite' && item.entityStatus === 'pending'));
  const replacedProNotice = await request('/api/notifications', { user: newPro });
  assert.ok(replacedProNotice.data.notifications.some(item =>
    item.entityId === visits[0] && item.type === 'care_visit_changed' && item.title === 'Rendez-vous réaffecté'));
});

test('service invitation responses reject stale choices and notify the account owner', async () => {
  const senior = await register('service-race-senior@example.test', 'senior');
  const pro = await register('service-race-pro@example.test', 'pro');
  const outsider = await register('service-race-outsider@example.test', 'senior');
  const admin = await register('service-race-admin@example.test', 'senior');
  await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [pro.user.id]);
  const organization = randomUUID();
  const partner = randomUUID();
  const recipient = randomUUID();
  const unownedProfile = randomUUID();
  const unownedRecipient = randomUUID();
  const bookings = Array.from({ length: 4 }, () => randomUUID());
  await db.query('INSERT INTO planning_organizations (id, name, coordinator_user_id) VALUES ($1, $2, $3)',
    [organization, 'Service team', pro.user.id]);
  await db.query("INSERT INTO planning_org_members (organization_id, user_id, role) VALUES ($1, $2, 'professional')",
    [organization, pro.user.id]);
  await db.query('INSERT INTO senior_profiles (id, name) VALUES ($1, $2)', [unownedProfile, 'Sans compte']);
  await db.query(`INSERT INTO planning_recipients (id, organization_id, senior_id, name, consent_at, created_by)
    VALUES ($1, $2, $3, 'Personne', CURRENT_TIMESTAMP, $4),
           ($5, $2, $6, 'Sans compte', CURRENT_TIMESTAMP, $4)`,
  [recipient, organization, senior.user.seniorId, pro.user.id, unownedRecipient, unownedProfile]);
  await db.query(`INSERT INTO planning_service_partners (id, organization_id, user_id, service_type, display_name)
    VALUES ($1, $2, $3, 'hairdresser', 'Service')`, [partner, organization, pro.user.id]);
  for (const [index, id] of bookings.entries()) {
    await db.query(`INSERT INTO planning_service_bookings
      (id, organization_id, recipient_id, partner_id, created_by, requested_at, status)
      VALUES ($1, $2, $3, $4, $5, $6, 'requested')`,
    [id, organization, index === 3 ? unownedRecipient : recipient, partner,
      index === 3 ? pro.user.id : senior.user.id, `2098-01-${String(10 + index).padStart(2, '0')}T10:00:00Z`]);
  }
  const update = (id, user, body) => request(`/api/planning/services/bookings/${id}`, { user, method: 'PATCH', body });
  assert.equal((await update(bookings[0], pro, { status: 'confirmed', expectedStatus: null })).status, 400);
  assert.equal((await update(bookings[0], outsider, { status: 'cancelled', expectedStatus: 'requested' })).status, 404);
  const accepted = await update(bookings[0], pro, { status: 'confirmed', expectedStatus: 'requested' });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  assert.deepEqual((await db.query('SELECT user_id FROM app_notifications WHERE entity_id = $1', [bookings[0]])).rows
    .map(row => row.user_id), [senior.user.id]);
  const staleDecline = await update(bookings[0], pro, { status: 'cancelled', expectedStatus: 'requested' });
  assert.equal(staleDecline.status, 409);
  assert.match(staleDecline.data.error, /déjà été traitée/);
  assert.equal((await db.query('SELECT status FROM planning_service_bookings WHERE id = $1', [bookings[0]])).rows[0].status, 'confirmed');
  assert.equal((await db.query('SELECT id FROM app_notifications WHERE entity_id = $1', [bookings[0]])).rows.length, 1);
  assert.equal((await update(bookings[0], pro, { status: 'cancelled' })).status, 200);
  assert.equal((await update(bookings[1], pro, { status: 'cancelled', expectedStatus: 'requested' })).status, 200);
  assert.equal((await update(bookings[1], pro, { status: 'confirmed', expectedStatus: 'requested' })).status, 409);
  const adminRequest = body => request(`/api/admin/service-bookings/${bookings[2]}`, {
    user: admin, admin: true, method: 'PATCH', body
  });
  assert.equal((await adminRequest({ status: 'confirmed', expectedStatus: null })).status, 400);
  const adminUpdate = await adminRequest({ status: 'confirmed', expectedStatus: 'requested' });
  assert.equal(adminUpdate.status, 200, JSON.stringify(adminUpdate.data));
  const notified = (await db.query('SELECT user_id FROM app_notifications WHERE entity_id = $1', [bookings[2]])).rows.map(row => row.user_id).sort();
  assert.deepEqual(notified, [senior.user.id, pro.user.id].sort());
  const staleAdmin = await adminRequest({ status: 'cancelled', expectedStatus: 'requested' });
  assert.equal(staleAdmin.status, 409);
  assert.match(staleAdmin.data.error, /a changé/);
  assert.equal((await db.query('SELECT status FROM planning_service_bookings WHERE id = $1', [bookings[2]])).rows[0].status, 'confirmed');
  assert.equal((await adminRequest({ status: 'cancelled' })).status, 200);
  const unowned = await update(bookings[3], pro, { status: 'cancelled', expectedStatus: 'requested' });
  assert.equal(unowned.status, 200, JSON.stringify(unowned.data));
  assert.equal((await db.query('SELECT id FROM app_notifications WHERE entity_id = $1', [bookings[3]])).rows.length, 0);
});

test('visit decisions notify the profile owner, or nobody when the profile has no account', async () => {
  const senior = await register('visit-notification-senior@example.test', 'senior');
  const pro = await register('visit-notification-pro@example.test', 'senior');
  await db.query(`UPDATE app_users SET role = 'pro', verification_status = 'approved',
    verification_reviewed_at = CURRENT_TIMESTAMP WHERE id = $1`, [pro.user.id]);
  const organization = randomUUID();
  const unowned = randomUUID();
  await db.query('INSERT INTO senior_profiles (id, name) VALUES ($1, $2)', [unowned, 'Sans compte']);
  await db.query(`INSERT INTO planning_organizations (id, name, coordinator_user_id)
    VALUES ($1, 'Equipe', $2)`, [organization, pro.user.id]);
  await db.query(`INSERT INTO planning_org_members (organization_id, user_id, role)
    VALUES ($1, $2, 'professional')`, [organization, pro.user.id]);
  for (const seniorId of [senior.user.seniorId, unowned]) {
    const recipient = randomUUID();
    const visit = randomUUID();
    await db.query(`INSERT INTO planning_recipients (id, organization_id, senior_id, name, consent_at, created_by)
      VALUES ($1, $2, $3, 'Personne', CURRENT_TIMESTAMP, $4)`, [recipient, organization, seniorId, pro.user.id]);
    await db.query(`INSERT INTO planning_visits
      (id, organization_id, recipient_id, assigned_user_id, scheduled_at, duration_minutes,
       visit_type, created_by, acceptance_status)
      VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP + INTERVAL '5 days', 60, 'Visite', $4, 'pending')`,
    [visit, organization, recipient, pro.user.id]);
    const result = await request(`/api/planning/visits/${visit}/response`,
      { user: pro, body: { acceptanceStatus: 'declined' } });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    const { rows } = await db.query('SELECT user_id FROM app_notifications WHERE entity_id = $1', [visit]);
    assert.deepEqual(rows.map(row => row.user_id), seniorId === unowned ? [] : [senior.user.id]);
  }
});

test('directory radius filters exact distances before pagination', async () => {
  const searcher = await register('directory-searcher@example.test', 'senior');
  for (const [email, longitude, day] of [
    ['near@example.test', 0.04, 1],
    ['inside@example.test', 0.089, 2],
    ['outside@example.test', 0.092, 1]
  ]) {
    const account = await register(email, 'aidant');
    await db.query(
      `UPDATE app_users SET role = 'pro', verification_status = 'approved',
         directory_listed = TRUE, directory_activity = 'Service test',
         directory_city = 'Ville test',
         directory_description = 'Présentation publique',
         profile_photo_url = 'https://example.test/profil.jpg',
         appointment_duration_minutes = 45,
         appointment_timezone = 'Europe/Paris',
         appointment_weekly_hours = $3::jsonb,
         service_radius_km = 30,
         google_calendar_refresh_token = 'test', home_latitude = 0, home_longitude = $2
       WHERE id = $1`,
      [account.user.id, longitude, JSON.stringify([{ dayOfWeek: day, startTime: '09:00', endTime: '17:00' }])]
    );
  }
  const body = { q: 'Service test', latitude: 0, longitude: 0, radiusKm: 10, limit: 1 };
  const first = await request('/api/directory/search', { user: searcher, body });
  assert.equal(first.status, 200);
  const nearest = first.data.professionals[0];
  assert.equal(nearest.name, 'near@example.test');
  assert.equal(nearest.city, 'Ville test');
  assert.equal(nearest.description, 'Présentation publique');
  assert.equal(nearest.photoUrl, 'https://example.test/profil.jpg');
  assert.equal(nearest.distanceKm, 4);
  assert.equal(nearest.serviceRadiusKm, 30);
  assert.equal(nearest.durationMinutes, 45);
  assert.equal(nearest.timeZone, 'Europe/Paris');
  assert.deepEqual(nearest.weeklyAvailability, [{ dayOfWeek: 1, startTime: '09:00', endTime: '17:00' }]);
  assert.equal(nearest.verificationStatus, 'approved');
  assert.equal(nearest.email, undefined);
  assert.equal(nearest.phone, undefined);
  assert.equal(nearest.address, undefined);
  assert.equal(first.data.hasMore, true);
  const second = await request('/api/directory/search', {
    user: searcher, body: { ...body, offset: first.data.nextOffset }
  });
  assert.equal(second.data.professionals[0].name, 'inside@example.test');
  assert.equal(second.data.hasMore, false);
  const all = await request('/api/directory/search', { user: searcher, body: { q: 'Service test' } });
  assert.equal(all.data.professionals.length, 3);
  const monday = await request('/api/directory/search', {
    user: searcher, body: { q: 'Service test', availableDay: 1 }
  });
  assert.deepEqual(monday.data.professionals.map(professional => professional.name).sort(), [
    'near@example.test', 'outside@example.test'
  ].sort());
  const pendingProfessional = await register('pending-directory-search@example.test', 'pro');
  assert.equal((await request('/api/directory/search', {
    user: pendingProfessional, body: { q: 'Service test' }
  })).status, 403);
  await db.query("UPDATE app_users SET verification_status = 'approved' WHERE id = $1", [pendingProfessional.user.id]);
  const professionalSearch = await request('/api/directory/search', {
    user: pendingProfessional, body: { q: 'Service test' }
  });
  assert.equal(professionalSearch.status, 200);
  assert.deepEqual(professionalSearch.data.professionals.map(professional => professional.name).sort(), [
    'inside@example.test', 'near@example.test', 'outside@example.test'
  ]);
  assert.equal(professionalSearch.data.professionals.every(professional =>
    professional.phone === undefined && professional.email === undefined && professional.address === undefined), true);
  for (const invalid of [
    { radiusKm: 10 }, { ...body, radiusKm: 0 }, { ...body, radiusKm: 501 },
    { availableDay: -1 }, { availableDay: 7 }, { availableDay: '1' }
  ]) {
    assert.equal((await request('/api/directory/search', { user: searcher, body: invalid })).status, 400);
  }
});

test('professional directory profile requires and persists its public city', async () => {
  const professional = await register('directory-profile-city@example.test', 'pro');
  await db.query(
    "UPDATE app_users SET verification_status = 'approved' WHERE id = $1",
    [professional.user.id]
  );
  const profile = {
    listed: true,
    activity: 'Service avec ville',
    city: '',
    description: 'Présentation publique',
    photoUrl: '',
    durationMinutes: 60,
    timeZone: 'Europe/Paris',
    weeklyAvailability: [{ dayOfWeek: 1, startTime: '09:00', endTime: '17:00' }]
  };
  const missingCity = await request('/api/directory/profile', {
    user: professional, method: 'PUT', body: profile
  });
  assert.equal(missingCity.status, 400);
  assert.match(missingCity.data.error, /ville/i);

  const saved = await request('/api/directory/profile', {
    user: professional, method: 'PUT', body: { ...profile, city: 'Lyon' }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const loaded = await request('/api/directory/profile', { user: professional });
  assert.equal(loaded.status, 200);
  assert.equal(loaded.data.city, 'Lyon');
});

test('pending directory profiles expose opted-in public details without login email', async () => {
  const searcher = await register('pending-directory-searcher@example.test', 'senior');
  const account = await register('pending-directory-pro@example.test', 'aidant');
  await db.query(
    `UPDATE app_users SET role = 'pro', verification_status = 'pending',
       directory_listed = TRUE, directory_activity = 'Service externe unique',
       directory_city = 'Lyon',
       directory_description = 'Présentation publique en attente',
       profile_photo_url = 'https://example.test/pending-pro.jpg',
       service_radius_km = 25, appointment_duration_minutes = 45,
       appointment_timezone = 'Europe/Paris',
       appointment_weekly_hours = '[{"dayOfWeek":1,"startTime":"09:00","endTime":"17:00"}]'::jsonb
     WHERE id = $1`,
    [account.user.id]
  );
  const result = await request('/api/directory/search', {
    user: searcher, body: { q: 'Service externe unique' }
  });
  assert.equal(result.status, 200);
  const pending = result.data.professionals.find(professional => professional.id === account.user.id);
  assert.equal(pending.external, true);
  assert.equal(pending.verified, false);
  assert.equal(pending.verificationStatus, 'pending');
  assert.equal(pending.city, 'Lyon');
  assert.equal(pending.description, 'Présentation publique en attente');
  assert.equal(pending.photoUrl, 'https://example.test/pending-pro.jpg');
  assert.equal(pending.serviceRadiusKm, 25);
  assert.equal(pending.durationMinutes, 45);
  assert.equal(pending.timeZone, 'Europe/Paris');
  assert.deepEqual(pending.weeklyAvailability, [{ dayOfWeek: 1, startTime: '09:00', endTime: '17:00' }]);
  assert.equal(pending.email, undefined);
  assert.equal(pending.phone, null);
  const filtered = await request('/api/directory/search', {
    user: searcher, body: { q: 'Service externe unique', availableDay: 1 }
  });
  assert.equal(filtered.data.professionals.some(professional => professional.id === account.user.id), false);
});

test('public directory searches metropolitan arrondissements and respects explicit postcodes', async () => {
  const searcher = await register('directory-arrondissements@example.test', 'senior');
  const originalFetch = global.fetch;
  const calls = [];
  try {
    global.fetch = async (url, options) => {
      if (String(url).startsWith(baseUrl)) return originalFetch(url, options);
      if (String(url).startsWith('https://geo.api.gouv.fr/')) {
        return new Response(JSON.stringify([{ nom: 'Paris', code: '75056', codesPostaux: ['75001'] }]));
      }
      calls.push(new URL(url));
      return new Response(JSON.stringify({ results: [{ nom_complet: 'Entreprise', siren: '123',
        libelle_activite_principale: 'Coiffure',
        matching_etablissements: [{ etat_administratif: 'A', siret: '123456' }] }] }));
    };
    for (const [communeCode, postalCode, prefix, first, last] of [
      ['75056', '75015', '751', '01', '20'],
      ['69123', '69003', '693', '81', '89'],
      ['13055', '13008', '132', '01', '16']
    ]) {
      const body = { q: 'coiffeur', city: 'Ville', communeCode, postalCode };
      const all = await request('/api/directory/search', { user: searcher, body: { ...body, postalCodeProvided: false } });
      assert.equal(all.status, 200);
      assert.equal(all.data.publicDirectoryStatus, 'available');
      const publicProfessional = all.data.professionals.find(p => p.id === 'sirene-123456');
      assert.equal(publicProfessional.activity, 'Coiffure');
      assert.equal(publicProfessional.source, 'sirene');
      const codes = calls.at(-1).searchParams.get('code_commune').split(',');
      assert.ok(codes.includes(communeCode));
      assert.ok(codes.includes(`${prefix}${first}`));
      assert.ok(codes.includes(`${prefix}${last}`));
      assert.equal(codes.length, Number(last) - Number(first) + 2);
      assert.equal(calls.at(-1).searchParams.has('code_postal'), false);

      const specific = await request('/api/directory/search', { user: searcher, body: { ...body, postalCodeProvided: true } });
      assert.equal(specific.status, 200);
      assert.equal(calls.at(-1).searchParams.get('code_postal'), postalCode);
      assert.equal(calls.at(-1).searchParams.has('code_commune'), false);
    }
    const gps = await request('/api/directory/search', {
      user: searcher, body: { q: 'coiffeur', latitude: 48.86, longitude: 2.35 }
    });
    assert.equal(gps.status, 200);
    assert.equal(gps.data.localityStatus, 'available');
    assert.ok(calls.at(-1).searchParams.get('code_commune').includes('75120'));
    assert.equal(calls.at(-1).searchParams.has('code_postal'), false);
    const legacy = await request('/api/directory/search', {
      user: searcher, body: { q: 'coiffeur', city: 'Paris', communeCode: '75056', postalCode: '75015' }
    });
    assert.equal(legacy.status, 200);
    assert.equal(calls.at(-1).searchParams.get('code_postal'), '75015');
    const regular = await request('/api/directory/search', {
      user: searcher, body: { q: 'coiffeur', city: 'Bordeaux', communeCode: '33063', postalCode: '33000' }
    });
    assert.equal(regular.status, 200);
    assert.equal(calls.at(-1).searchParams.get('code_commune'), '33063');
    const invalid = await request('/api/directory/search', {
      user: searcher, body: { q: 'coiffeur', postalCodeProvided: 'false' }
    });
    assert.equal(invalid.status, 400);
  } finally {
    global.fetch = originalFetch;
  }
});

test('directory reports public service failures separately from searches not attempted', async () => {
  const searcher = await register('directory-status@example.test', 'senior');
  const originalFetch = global.fetch;
  const id = randomUUID();
  await db.query(`INSERT INTO app_external_professionals (id, name, activity, city, postal_code)
    VALUES ($1, 'Extérieur', 'Testrecherche', 'Autre ville du département', '69999')`, [id]);
  try {
    let responseKind = 'success';
    global.fetch = async (url, options) => {
      if (String(url).startsWith(baseUrl)) return originalFetch(url, options);
      if (String(url).startsWith('https://geo.api.gouv.fr/')) {
        if (responseKind === 'geo-error') throw new Error('network');
        if (responseKind === 'geo-empty') return new Response('[]');
        if (responseKind === 'geo-http-error') return new Response('', { status: 503 });
        if (responseKind === 'geo-bad-json') return new Response('{');
        return new Response(JSON.stringify([{ nom: 'Lyon', code: '69123', codesPostaux: ['69000'] }]));
      }
      if (responseKind === 'http-error') return new Response('', { status: 503 });
      if (responseKind === 'bad-json') return new Response('{');
      if (responseKind === 'bad-shape') return new Response('{}');
      if (responseKind === 'network-error') throw new Error('network');
      return new Response(JSON.stringify({ results: [{ nom_complet: 'Entreprise', siren: '123',
        matching_etablissements: [{
          etat_administratif: 'A', siret: '123456', code_postal: '69000', libelle_commune: 'Lyon'
        }] }] }));
    };
    const body = { q: 'Testrecherche', latitude: 45.75, longitude: 4.85, radiusKm: 1 };
    const success = await request('/api/directory/search', { user: searcher, body });
    assert.equal(success.data.localityStatus, 'available');
    assert.equal(success.data.publicDirectoryStatus, 'available');
    const external = success.data.professionals.find(p => p.id === id);
    assert.ok(external && external.external && external.distanceKm === null);
    assert.equal(external.city, 'Autre ville du département');
    const sirene = success.data.professionals.find(p => p.id === 'sirene-123456');
    assert.equal(sirene.city, 'Lyon');
    for (responseKind of ['http-error', 'bad-json', 'bad-shape', 'network-error']) {
      const failed = await request('/api/directory/search', { user: searcher, body });
      assert.equal(failed.status, 200);
      assert.equal(failed.data.publicDirectoryStatus, 'unavailable');
      assert.ok(failed.data.professionals.some(p => p.id === id));
    }
    for (responseKind of ['geo-error', 'geo-empty', 'geo-http-error', 'geo-bad-json']) {
      const failed = await request('/api/directory/search', { user: searcher, body });
      assert.equal(failed.data.localityStatus, 'unavailable');
      assert.equal(failed.data.publicDirectoryStatus, 'not_requested');
      assert.ok(!failed.data.professionals.some(p => p.id === id));
    }
    responseKind = 'success';
    const skipped = await request('/api/directory/search', { user: searcher, body: { q: '' } });
    assert.equal(skipped.data.publicDirectoryStatus, 'not_requested');
    const later = await request('/api/directory/search', { user: searcher, body: { ...body, offset: 1 } });
    assert.equal(later.data.localityStatus, 'not_requested');
    assert.equal(later.data.publicDirectoryStatus, 'not_requested');
    assert.ok(!later.data.professionals.some(p => p.external));
  } finally {
    global.fetch = originalFetch;
  }
});

test('shared directory is scoped to an active senior association and published verified professionals', async () => {
  const senior = await register('directory-shared-senior@example.test', 'senior');
  const other = await register('directory-shared-other@example.test', 'senior');
  const aidant = await register('directory-shared-aidant@example.test', 'aidant');
  const stranger = await register('directory-shared-stranger@example.test', 'aidant');
  const pro = await register('directory-shared-pro@example.test', 'aidant');
  const options = { user: aidant, seniorId: senior.user.seniorId };
  await db.query(`UPDATE app_users SET role = 'pro', verification_status = 'approved',
    directory_listed = TRUE, directory_activity = 'Professionnel test',
    directory_city = 'Ville partagée',
    home_latitude = 0, home_longitude = 0 WHERE id = $1`, [pro.user.id]);
  await db.query(`INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
    VALUES ($1, $2, $1), ($1, $3, $1)`, [aidant.user.id, senior.user.seniorId, other.user.seniorId]);
  const path = `/api/shared-directory/${pro.user.id}`;
  assert.equal((await request('/api/shared-directory')).status, 401);
  assert.equal((await request('/api/shared-directory', { user: aidant })).status, 409);
  assert.equal((await request(path, { user: stranger, seniorId: senior.user.seniorId, method: 'POST' })).status, 403);
  assert.equal((await request(`/api/shared-directory/${stranger.user.id}`, { user: senior, method: 'POST' })).status, 404);
  assert.equal((await request(path, { user: senior, method: 'POST' })).status, 200);
  assert.equal((await request(path, { ...options, method: 'POST' })).status, 200);
  const shared = (await request('/api/shared-directory', options)).data.professionals;
  assert.equal(shared.length, 1);
  assert.equal(shared[0].city, 'Ville partagée');
  assert.deepEqual((await request('/api/shared-directory', { user: aidant, seniorId: other.user.seniorId })).data.professionals, []);
  assert.equal((await request(path, { user: aidant, seniorId: other.user.seniorId, method: 'DELETE' })).status, 404);
  await db.query("UPDATE app_users SET directory_listed = FALSE WHERE id = $1", [pro.user.id]);
  const hidden = (await request('/api/shared-directory', options)).data.professionals[0];
  assert.equal(hidden.name, null);
  assert.equal((await request(path, { ...options, method: 'POST' })).status, 404);
  assert.equal((await request(path, { ...options, method: 'DELETE' })).status, 200);
  await db.query(`UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP
    WHERE aidant_user_id = $1 AND senior_profile_id = $2`, [aidant.user.id, senior.user.seniorId]);
  assert.equal((await request('/api/shared-directory', options)).status, 403);
  assert.equal((await request(path, { ...options, method: 'POST' })).status, 403);
});
