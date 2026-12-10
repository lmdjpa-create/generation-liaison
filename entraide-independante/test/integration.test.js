const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { once } = require('node:events');
const { test } = require('node:test');
const { openStore } = require('../store');
const { createApplication } = require('../server');
const { createAuth } = require('../auth');
const { readConfig, verifyDataMount } = require('../config');

const PASSWORD = 'Standalone-pilot-password-123!';
const ROOT = '/api/local-exchange';
const ADMIN = '/api/admin/local-exchange';
const DRAFT = { kind: 'don', title: 'Chaise solide', description: 'À donner en bon état.', city: 'Lyon' };

test('existing donor shares are preserved when contact fields are added', t => {
  const directory = fs.mkdtempSync(path.join(__dirname, 'donor-migration-'));
  const database = new DatabaseSync(path.join(directory, 'entraide.sqlite'));
  database.exec(`CREATE TABLE donor_info (
    request_id TEXT PRIMARY KEY, alias TEXT NOT NULL, details TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  INSERT INTO donor_info VALUES ('request', 'Voisin', 'Disponible', '2026-01-01');`);
  database.close();
  const store = openStore({ dataDir: directory });
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const row = store.db.prepare('SELECT * FROM donor_info WHERE request_id = ?').get('request');
  assert.equal(row.alias, 'Voisin');
  assert.equal(row.phone, null);
  assert.equal(row.email, null);
});

test('existing accounts and listings migrate without losing data or silently verifying email', t => {
  const directory = fs.mkdtempSync(path.join(__dirname, 'account-migration-'));
  const database = new DatabaseSync(path.join(directory, 'entraide.sqlite'));
  database.exec(`CREATE TABLE accounts (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member', created_at TEXT NOT NULL
  );
  INSERT INTO accounts VALUES ('existing', 'existing@example.test', 'salt', 'hash', 'member', '2026-01-01');
  CREATE TABLE participation (account_id TEXT PRIMARY KEY, joined_at TEXT NOT NULL);
  INSERT INTO participation VALUES ('existing', '2026-01-01');
  CREATE TABLE listings (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
    description TEXT NOT NULL, city TEXT NOT NULL, city_key TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
  );
  INSERT INTO listings VALUES ('listing', 'existing', 'don', 'Chaise', 'Bon état', 'Lyon', 'lyon', 'pending', '2026-01-01');`);
  database.close();
  const store = openStore({ dataDir: directory });
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const account = store.db.prepare('SELECT email, email_verified, suspended FROM accounts WHERE id = ?').get('existing');
  assert.equal(account.email, 'existing@example.test');
  assert.equal(account.email_verified, 0);
  assert.equal(account.suspended, 0);
  const listing = store.db.prepare('SELECT title, status, revision FROM listings WHERE id = ?').get('listing');
  assert.equal(listing.title, 'Chaise');
  assert.equal(listing.status, 'pending');
  assert.equal(listing.revision, 0);
});

test('unexpected storage failures are reported without exposing internal details', async t => {
  const f = await fixture(t);
  const purge = f.store.purge;
  const originalError = console.error;
  const logs = [];
  f.store.purge = () => { throw Object.assign(new Error('private data'), { code: 'TEST_STORAGE' }); };
  console.error = (...args) => logs.push(args);
  try {
    const result = await f.request(ROOT);
    assert.equal(result.status, 503);
    assert.equal(result.data.code, 'unavailable');
    assert.equal(JSON.stringify(result.data).includes('private data'), false);
    assert.deepEqual(logs, [['Erreur interne du service Entraide.', 'TEST_STORAGE']]);
  } finally {
    f.store.purge = purge;
    console.error = originalError;
  }
});

test('health endpoint checks database availability without exposing storage errors', async t => {
  const f = await fixture(t, { enabled: false });
  const healthy = await f.request('/health');
  assert.equal(healthy.status, 200);
  assert.deepEqual(healthy.data, { status: 'ok' });
  f.store.db.exec('DROP TABLE settings');
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    const failed = await f.request('/health');
    assert.equal(failed.status, 503);
    assert.equal(failed.data.code, 'unavailable');
    assert.doesNotMatch(JSON.stringify(failed.data), /settings|sqlite/iu);
    assert.equal(logs.length, 1);
  } finally {
    console.error = originalError;
  }
});

test('maintenance blocks all application routes while preserving the health check', async t => {
  const f = await fixture(t, { maintenance: true });
  for (const [route, method] of [['/', 'GET'], ['/api/status', 'GET'],
    ['/api/auth/register', 'POST'], ['/api/status', 'OPTIONS'], ['/health', 'POST']]) {
    const response = await f.request(route, null, method);
    assert.equal(response.status, 503, `${method} ${route}`);
    assert.equal(response.data.code, 'maintenance');
  }
  const health = await f.request('/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.data, { status: 'ok' });
  assert.equal(readConfig({ ENTRAIDE_MAINTENANCE: 'true' }).maintenance, true);
  assert.equal(readConfig({ ENTRAIDE_MAINTENANCE: 'false' }).maintenance, false);
  assert.throws(() => readConfig({ ENTRAIDE_MAINTENANCE: 'yes' }), /true ou false/u);
});

test('configured gateway rejects direct and spoofed requests and preserves per-client quotas', async t => {
  const secret = 'a'.repeat(64);
  const f = await fixture(t, { gatewaySecret: secret });
  const headers = { 'x-entraide-gateway-key': secret, 'x-entraide-client-ip': '203.0.113.1' };
  assert.equal((await f.request('/health')).status, 200);
  assert.equal((await f.request('/api/status')).status, 403);
  assert.equal((await f.request('/api/status', null, 'GET', undefined,
    { ...headers, 'x-entraide-gateway-key': 'b'.repeat(64) })).status, 403);
  assert.equal((await f.request('/api/status', null, 'GET', undefined,
    { ...headers, 'x-entraide-client-ip': '203.0.113.1, 203.0.113.2' })).status, 403);
  assert.equal((await f.request('/api/status', null, 'GET', undefined, headers)).status, 200);
  const { forward } = await import('../passerelle-cloudflare.mjs');
  const browserRequest = new Request('https://example.workers.dev/api/status', { headers: {
    'cf-connecting-ip': '203.0.113.1', 'x-entraide-client-ip': '203.0.113.99',
    'x-entraide-gateway-key': 'forged'
  } });
  const proxied = await forward(browserRequest, { ENTRAIDE_GATEWAY_SECRET: secret }, upstream =>
    fetch(new Request(f.base + new URL(upstream.url).pathname, upstream)));
  assert.equal(proxied.status, 200);
  const registration = new Request('https://example.workers.dev/api/auth/register', {
    method: 'POST',
    headers: { 'cf-connecting-ip': '203.0.113.3', 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'gateway@example.test', password: PASSWORD })
  });
  const registered = await forward(registration, { ENTRAIDE_GATEWAY_SECRET: secret }, upstream =>
    fetch(new Request(f.base + new URL(upstream.url).pathname, upstream)));
  assert.equal(registered.status, 201);
  const loginThroughGateway = (clientIp, claimedIp, email) => forward(new Request(
    'https://example.workers.dev/api/auth/login', {
      method: 'POST',
      headers: {
        'cf-connecting-ip': clientIp, 'content-type': 'application/json',
        'x-entraide-client-ip': claimedIp, 'x-forwarded-for': claimedIp
      },
      body: JSON.stringify({ email, password: PASSWORD })
    }
  ), { ENTRAIDE_GATEWAY_SECRET: secret }, upstream =>
    fetch(new Request(f.base + new URL(upstream.url).pathname, upstream)));
  for (let i = 0; i < 20; i++) {
    const attempt = await loginThroughGateway('203.0.113.1', `192.0.2.${i + 1}`, `absent${i}@example.test`);
    assert.equal(attempt.status, 401);
  }
  const limited = await loginThroughGateway('203.0.113.1', '192.0.2.21', 'other@example.test');
  assert.equal(limited.status, 429);
  const second = await loginThroughGateway('203.0.113.2', '192.0.2.21', 'other@example.test');
  assert.equal(second.status, 401);
  const maintenance = await fixture(t, { gatewaySecret: secret, maintenance: true });
  assert.equal((await maintenance.request('/api/status', null, 'GET', undefined, headers)).status, 503);
  assert.throws(() => readConfig({ ENTRAIDE_GATEWAY_SECRET: 'invalid' }), /GATEWAY_SECRET/u);
  assert.throws(() => readConfig({ ENTRAIDE_GATEWAY_SECRET: '' }), /GATEWAY_SECRET/u);
  assert.equal(readConfig({}).gatewaySecret, '');
});

test('required storage mount rejects missing or different mounts before creating a database', t => {
  const directory = fs.mkdtempSync(path.join(__dirname, 'mount test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const resolved = fs.realpathSync(directory);
  const escaped = resolved.replace(/\\/gu, '\\134').replace(/ /gu, '\\040');
  const mountInfo = `24 23 0:42 / ${escaped} rw - ext4 /dev/example rw\n`;
  assert.doesNotThrow(() => verifyDataMount(directory, { platform: 'linux', mountInfo }));
  assert.throws(() => verifyDataMount(directory, { platform: 'linux', mountInfo: '24 23 0:42 / /other rw - ext4 /dev/example rw\n' }), /montage actif/u);
  assert.throws(() => verifyDataMount(directory, { platform: 'win32', mountInfo }), /exige Linux/u);
  assert.throws(() => readConfig({ ENTRAIDE_REQUIRE_MOUNT: 'yes' }), /true ou false/u);
  assert.throws(() => readConfig({ ENTRAIDE_REQUIRE_MOUNT: '' }), /true ou false/u);
  const missing = path.join(directory, 'missing-data');
  const result = spawnSync(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'), encoding: 'utf8',
    env: { ...process.env, ENTRAIDE_DATA_DIR: missing, ENTRAIDE_REQUIRE_MOUNT: 'true' }, timeout: 10000
  });
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(missing), false);
});

async function fixture(t, options = {}, mail = null) {
  let timestamp = Date.now();
  const store = openStore({ memory: true, now: () => timestamp });
  const config = { enabled: true, pilotCity: 'Lyon', publicOrigin: '', allowedOrigin: '', promotionUrl: '', ...options };
  const app = createApplication({ config, store, mail });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  async function request(route, user, method = 'GET', payload, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (user) headers.Authorization = `Bearer ${user.token}`;
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + route, {
      method, headers, body: payload === undefined ? undefined : JSON.stringify(payload)
    });
    return { status: response.status, data: await response.json(), headers: response.headers };
  }
  async function person() {
    const response = await request('/api/auth/register', null, 'POST', { email: `${randomUUID()}@example.test`, password: PASSWORD });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    return { ...response.data, id: response.data.user.id };
  }
  async function moderator() {
    const email = `${randomUUID()}@example.test`;
    await app.auth.createAdmin(email, PASSWORD);
    const response = await request('/api/auth/login', null, 'POST', { email, password: PASSWORD });
    assert.equal(response.status, 200);
    return { ...response.data, id: response.data.user.id };
  }
  async function enroll(user) {
    const response = await request(ROOT + '/participation', user, 'PUT', { enabled: true });
    assert.equal(response.status, 200, JSON.stringify(response.data));
  }
  async function makeListing(user, draft = DRAFT) {
    const response = await request(ROOT, user, 'POST', draft);
    assert.equal(response.status, 201, JSON.stringify(response.data));
    return response.data.listing;
  }
  async function approve(user, id) {
    const listing = (await request(ADMIN + '/listings', user)).data.listings.find(row => row.id === id);
    const result = await request(`${ADMIN}/listings/${id}`, user, 'PATCH', { action: 'approve', revision: listing.revision });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.listing;
  }
  return { app, store, base, config, request, person, moderator, enroll, makeListing, approve,
    advance: milliseconds => { timestamp += milliseconds; } };
}

test('password work is bounded and capacity is released after unsuccessful attempts', async t => {
  const f = await fixture(t);
  const account = await f.person();
  const attempts = Array.from({ length: 4 }, (_, index) =>
    f.app.auth.login({ email: `unknown${index}@example.test`, password: PASSWORD }, `client-${index}`));
  const attemptsBefore = f.store.db.prepare('SELECT count(*) AS count FROM auth_attempts').get().count;
  const rejected = [
    () => f.app.auth.login({ email: 'other@example.test', password: PASSWORD }, 'other'),
    () => createAuth(f.store).login({ email: 'other@example.test', password: PASSWORD }, 'other'),
    () => f.app.auth.register({ email: 'new@example.test', password: PASSWORD }, 'new'),
    () => f.app.auth.resetPassword({ email: 'other@example.test', code: 'a'.repeat(43), newPassword: PASSWORD }, 'other'),
    () => f.app.auth.changePassword({}, '', { currentPassword: PASSWORD, newPassword: PASSWORD }, 'other'),
    () => f.app.auth.remove({}, '', { password: PASSWORD }, 'other'),
    () => f.app.auth.createAdmin('admin@example.test', PASSWORD)
  ];
  for (const operation of rejected) {
    await assert.rejects(operation(), error =>
      error.status === 503 && error.code === 'authentication_busy' && error.retryAfter === 1);
  }
  assert.equal(f.store.db.prepare('SELECT count(*) AS count FROM auth_attempts').get().count, attemptsBefore);
  const results = await Promise.allSettled(attempts);
  assert.ok(results.every(result => result.status === 'rejected' && result.reason.code === 'invalid_credentials'));
  const response = await f.request('/api/auth/login', null, 'POST', { email: account.user.email, password: PASSWORD });
  assert.equal(response.status, 200);
});

test('independent configuration, free local accounts, future federation and per-service promotion', async t => {
  const cfg = readConfig({
    DATABASE_URL: 'postgresql://must-not-be-used/medical-data',
    ADMIN_EMAILS: 'not-an-admin@example.test',
    ENTRAIDE_GENERATION_LIAISON_URL: 'https://official.example.test/presentation'
  });
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.port, 3100);
  assert.equal(readConfig({ PORT: '10000' }).port, 10000);
  assert.equal(readConfig({ PORT: '10000', ENTRAIDE_PORT: '3101' }).port, 3101);
  assert.throws(() => readConfig({ PORT: '0' }), /PORT invalide/u);
  const render = { ENTRAIDE_HOST: '0.0.0.0', ENTRAIDE_RENDER_ORIGIN: 'true', ENTRAIDE_MAINTENANCE: 'true', RENDER: 'true', RENDER_EXTERNAL_URL: 'https://test.onrender.com' };
  assert.equal(readConfig(render).publicOrigin, 'https://test.onrender.com');
  assert.equal(readConfig({ ...render, ENTRAIDE_PUBLIC_ORIGIN: 'https://custom.example.test' }).publicOrigin, 'https://custom.example.test');
  assert.throws(() => readConfig({ ...render, RENDER: 'false' }), /sur Render/u);
  assert.throws(() => readConfig({ ...render, RENDER_EXTERNAL_URL: 'http://localhost' }), /exige HTTPS/u);
  assert.throws(() => readConfig({ ...render, RENDER_EXTERNAL_URL: 'https://test.onrender.com/path' }), /origine HTTP/u);
  assert.throws(() => readConfig({ ...render, ENTRAIDE_RENDER_ORIGIN: 'yes' }), /true ou false/u);
  assert.throws(() => readConfig({ ...render, ENTRAIDE_MAINTENANCE: 'false' }), /maintenance est obligatoire/u);
  assert.throws(() => readConfig({ ...render, ENTRAIDE_MAINTENANCE: undefined }), /maintenance est obligatoire/u);
  assert.throws(() => readConfig({ RENDER: 'true', ENTRAIDE_HOST: '0.0.0.0',
    ENTRAIDE_PUBLIC_ORIGIN: 'https://custom.example.test' }), /maintenance est obligatoire/u);
  assert.doesNotThrow(() => readConfig({ RENDER: 'true' }));
  assert.ok(cfg.dataDir.startsWith(path.resolve(__dirname, '..') + path.sep));
  assert.throws(() => readConfig({ ENTRAIDE_DATA_DIR: '..' }));
  assert.throws(() => readConfig({ ENTRAIDE_HOST: '0.0.0.0' }));
  assert.throws(() => readConfig({ ENTRAIDE_ALLOWED_ORIGIN: 'http://external.example.test' }));
  assert.throws(() => readConfig({ ENTRAIDE_GENERATION_LIAISON_URL: 'javascript:alert(1)' }));
  const f = await fixture(t, { enabled: false, promotionUrl: cfg.promotionUrl });
  const status = (await f.request('/api/status')).data;
  assert.equal(status.app, 'entraide-independante');
  assert.equal(status.federation.status, 'not_available');
  assert.deepEqual(status.services.map(s => s.status), ['disabled', 'preparing', 'preparing']);
  assert.equal(status.services.every(s => s.promotion.url === cfg.promotionUrl), true);
  for (const route of ['/api/agenda', '/api/social-network']) {
    const service = (await f.request(route)).data;
    assert.equal(service.status, 'preparing');
    assert.equal(service.promotion.url, cfg.promotionUrl);
  }
  const user = await f.person();
  assert.equal(user.user.accessScope, 'local-exchange-only');
  assert.equal(user.user.identitySource, 'local');
  assert.equal(user.user.participating, false);
  assert.deepEqual((await f.request(ROOT)).data, { enabled: false, listings: [] });
  assert.equal((await f.request(ROOT, user, 'POST', DRAFT)).data.code, 'disabled');
  assert.equal((await f.request('/api/auth/me', { token: 'a'.repeat(64) })).status, 401);
  assert.equal((await f.request('/api/auth/federation', user)).status, 404);
  assert.equal((await f.request('/api/generation-liaison/accounts', user)).status, 404);
});

test('only independent administrators can list independent accounts without credential material', async t => {
  const f = await fixture(t);
  const member = await f.person();
  const admin = await f.moderator();
  await f.enroll(member);
  assert.equal((await f.request('/api/admin/accounts')).status, 401);
  assert.equal((await f.request('/api/admin/accounts', member)).status, 403);
  const result = await f.request('/api/admin/accounts', admin);
  assert.equal(result.status, 200);
  assert.equal(result.data.accounts.length, 2);
  const account = result.data.accounts.find(item => item.id === member.id);
  assert.deepEqual(Object.keys(account).sort(), ['createdAt', 'email', 'id', 'participating', 'role', 'suspended']);
  assert.equal(account.participating, true);
  assert.equal(account.suspended, false);
  assert.equal(JSON.stringify(result.data).includes(member.token), false);
  assert.deepEqual((await f.request('/api/admin/accounts?offset=200', admin)).data.accounts, []);
});

test('administrator searches all independent accounts by email before pagination', async t => {
  const f = await fixture(t);
  const member = await f.person();
  const admin = await f.moderator();
  const current = f.store.db.prepare('SELECT password_salt, password_hash FROM accounts WHERE id = ?').get(member.id);
  const insert = f.store.db.prepare(`INSERT INTO accounts(id, email, password_salt, password_hash, role, created_at)
    VALUES (?, ?, ?, ?, 'member', '2000-01-01')`);
  for (let i = 0; i < 205; i++) insert.run(randomUUID(), `search-${i}@example.test`, current.password_salt, current.password_hash);
  const route = '/api/admin/accounts/search';
  const query = { email: 'SEARCH-204@EXAMPLE.TEST', offset: 0 };
  assert.equal((await f.request(route, null, 'POST', query)).status, 401);
  assert.equal((await f.request(route, member, 'POST', query)).status, 403);
  const match = await f.request(route, admin, 'POST', query);
  assert.equal(match.status, 200);
  assert.deepEqual(match.data.accounts.map(account => account.email), ['search-204@example.test']);
  const first = await f.request(route, admin, 'POST', { email: 'search-', offset: 0 });
  const second = await f.request(route, admin, 'POST', { email: 'search-', offset: 200 });
  assert.equal(first.data.accounts.length, 200);
  assert.equal(second.data.accounts.length, 5);
  assert.equal((await f.request(route, admin, 'POST', { email: '%', offset: 0 })).data.accounts.length, 0);
  assert.equal((await f.request(route, admin, 'POST', { email: 'x'.repeat(255), offset: 0 })).status, 400);
  assert.equal((await f.request(route, admin, 'POST', { email: 'a', offset: -1 })).status, 400);
});

test('account suspension revokes access and pauses contacts until reinstatement and renewed moderation', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const requester = await f.person();
  const admin = await f.moderator();
  for (const user of [owner, requester]) await f.enroll(user);
  const listing = await f.makeListing(owner);
  await f.approve(admin, listing.id);
  const created = await f.request(`${ROOT}/${listing.id}/contact-requests`, requester, 'POST', {});
  const contactPath = `${ROOT}/contact-requests/${created.data.request.id}`;
  assert.equal((await f.request(contactPath, owner, 'PATCH', { decision: 'accepted' })).status, 200);
  assert.equal((await f.request(contactPath + '/messages', requester, 'POST', { text: 'Bonjour' })).status, 201);
  assert.equal((await f.request(contactPath + '/donor-info', owner, 'PUT', { alias: 'Voisin', details: 'Samedi' })).status, 200);
  const accountPath = id => `/api/admin/accounts/${id}`;
  assert.equal((await f.request(accountPath(owner.id), null, 'PATCH', { action: 'suspend' })).status, 401);
  assert.equal((await f.request(accountPath(owner.id), requester, 'PATCH', { action: 'suspend' })).status, 403);
  assert.equal((await f.request(accountPath(admin.id), admin, 'PATCH', { action: 'suspend' })).data.code, 'admin_protected');

  assert.equal((await f.request(accountPath(requester.id), admin, 'PATCH', { action: 'suspend' })).status, 200);
  assert.equal((await f.request('/api/auth/me', requester)).status, 401);
  assert.equal((await f.request('/api/auth/login', null, 'POST', { email: requester.user.email, password: PASSWORD })).status, 401);
  assert.equal((await f.request(contactPath + '/messages', owner)).status, 404);
  assert.equal((await f.request(ROOT + '/contact-requests', owner)).data.requests[0].available, false);
  assert.equal((await f.request(contactPath + '/donor-info', owner)).status, 404);
  assert.equal((await f.request(contactPath + '/messages', owner, 'POST', { text: 'Bonjour' })).status, 409);
  assert.equal((await f.request(contactPath + '/donor-info', owner, 'PUT', { alias: 'Voisin', details: 'Dimanche' })).status, 409);
  assert.equal((await f.request(accountPath(requester.id), admin, 'PATCH', { action: 'reinstate' })).status, 200);
  const relogin = await f.request('/api/auth/login', null, 'POST', { email: requester.user.email, password: PASSWORD });
  assert.equal(relogin.status, 200);
  const restoredRequester = { token: relogin.data.token };
  assert.equal((await f.request(contactPath + '/messages', restoredRequester)).data.messages[0].text, 'Bonjour');
  assert.equal((await f.request(ROOT + '/contact-requests', restoredRequester)).data.requests[0].available, true);
  f.store.db.prepare('UPDATE listings SET city_key = ? WHERE id = ?').run('paris', listing.id);
  assert.equal((await f.request(ROOT + '/contact-requests', restoredRequester)).data.requests[0].listingTitle, null);
  assert.equal((await f.request(ROOT + '/contact-requests', owner)).data.requests[0].listingTitle, DRAFT.title);
  f.store.db.prepare('UPDATE listings SET city_key = ? WHERE id = ?').run('lyon', listing.id);

  assert.equal((await f.request(accountPath(owner.id), admin, 'PATCH', { action: 'suspend' })).status, 200);
  assert.equal((await f.request(ROOT)).data.listings.length, 0);
  assert.equal((await f.request(contactPath + '/messages', restoredRequester)).status, 404);
  assert.equal((await f.request(contactPath + '/donor-info', restoredRequester)).status, 404);
  assert.equal((await f.request(ROOT + '/contact-requests', restoredRequester)).data.requests[0].listingTitle, null);
  assert.equal((await f.request(contactPath + '/messages', restoredRequester, 'POST', { text: 'Bonjour' })).status, 409);
  const pending = (await f.request(ADMIN + '/listings', admin)).data.listings.find(row => row.id === listing.id);
  assert.equal(pending.ownerSuspended, true);
  assert.equal((await f.request(`${ADMIN}/listings/${listing.id}`, admin, 'PATCH', { action: 'approve', revision: pending.revision })).data.code, 'account_suspended');
  assert.equal((await f.request(accountPath(owner.id), admin, 'PATCH', { action: 'reinstate' })).status, 200);
  assert.equal((await f.request(ROOT)).data.listings.length, 0);
  assert.equal((await f.request(contactPath + '/messages', restoredRequester)).status, 404);
  await f.approve(admin, listing.id);
  assert.equal((await f.request(contactPath + '/donor-info', restoredRequester)).data.sharedInfo.alias, 'Voisin');
  assert.equal((await f.request(ROOT + '/contact-requests', restoredRequester)).data.requests[0].listingTitle, DRAFT.title);
  assert.equal((await f.request(contactPath + '/messages', restoredRequester)).data.messages[0].text, 'Bonjour');
  assert.equal((await f.request('/api/auth/me', owner)).status, 401);
  const ownerLogin = await f.request('/api/auth/login', null, 'POST', { email: owner.user.email, password: PASSWORD });
  const restoredOwner = { token: ownerLogin.data.token };
  await f.request(accountPath(requester.id), admin, 'PATCH', { action: 'suspend' });
  assert.equal((await f.request(contactPath + '/donor-info', restoredOwner, 'DELETE')).status, 200);
  assert.equal((await f.request(contactPath, restoredOwner, 'PATCH', { decision: 'closed' })).status, 200);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 0);
  assert.equal(f.store.db.prepare('SELECT count(*) AS count FROM account_moderation').get().count, 5);
  f.advance(91 * 86400000);
  f.store.purge();
  assert.equal(f.store.db.prepare('SELECT count(*) AS count FROM account_moderation').get().count, 0);
});

test('suspension revokes email codes and rejects a request whose body arrives after revocation', async t => {
  const sent = [];
  const f = await fixture(t, {}, { async sendCode(to, purpose, code) { sent.push({ to, purpose, code }); } });
  const owner = await f.person();
  const admin = await f.moderator();
  await f.enroll(owner);
  f.store.db.prepare('UPDATE accounts SET email_verified = 1 WHERE id = ?').run(owner.id);
  await f.request('/api/auth/password/request', null, 'POST', { email: owner.user.email });
  await f.app.auth.drainMail();
  assert.equal(sent.length, 1);
  const started = once(f.app.server, 'request');
  const response = new Promise((resolve, reject) => {
    const req = http.request(f.base + ROOT, { method: 'POST', headers: {
      Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked'
    } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks)) }));
    });
    req.on('error', reject);
    req.write('{');
    started.then(async () => {
      const result = await f.request(`/api/admin/accounts/${owner.id}`, admin, 'PATCH', { action: 'suspend' });
      assert.equal(result.status, 200);
      req.end(JSON.stringify(DRAFT).slice(1));
    }).catch(reject);
  });
  const result = await response;
  assert.equal(result.status, 401);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM listings').get().count, 0);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM email_challenges WHERE account_id = ?').get(owner.id).count, 0);
  assert.equal((await f.request('/api/auth/password/reset', null, 'POST', {
    email: owner.user.email, code: sent[0].code, newPassword: 'Changed-password-123!'
  })).status, 400);
  assert.equal((await f.request('/api/auth/password/request', null, 'POST', { email: owner.user.email })).data.accepted, true);
  await f.app.auth.drainMail();
  assert.equal(sent.length, 1);
  await f.request(`/api/admin/accounts/${owner.id}`, admin, 'PATCH', { action: 'reinstate' });
  assert.equal((await f.request('/api/auth/password/reset', null, 'POST', {
    email: owner.user.email, code: sent[0].code, newPassword: 'Changed-password-123!'
  })).status, 400);
});

test('account moderation requires a verified administrator when email verification is enforced', async t => {
  const f = await fixture(t, { requireVerifiedEmail: true }, { async sendCode() {} });
  const member = await f.person();
  const admin = await f.moderator();
  const route = `/api/admin/accounts/${member.id}`;
  assert.equal((await f.request(route, admin, 'PATCH', { action: 'suspend' })).data.code, 'email_verification_required');
  f.store.db.prepare('UPDATE accounts SET email_verified = 1 WHERE id = ?').run(admin.id);
  assert.equal((await f.request(route, admin, 'PATCH', { action: 'suspend' })).status, 200);
});

test('account/session security, logout, expiration, strict role assignment and origin checks', async t => {
  const f = await fixture(t);
  const injected = await f.request('/api/auth/register', null, 'POST',
    { email: 'attacker@example.test', password: PASSWORD, role: 'admin' });
  assert.equal(injected.status, 400);
  assert.equal((await f.request('/api/auth/register', null, 'POST', { email: 'invalid', password: PASSWORD })).status, 400);
  assert.equal((await f.request('/api/auth/register', null, 'POST', { email: 'x@example.test', password: 'short' })).status, 400);
  const user = await f.person();
  assert.equal(user.user.role, 'member');
  const row = f.store.db.prepare('SELECT * FROM accounts WHERE id = ?').get(user.id);
  assert.notEqual(row.password_hash, PASSWORD);
  assert.match(row.password_hash, /^[a-f0-9]{128}$/);
  assert.match(row.password_salt, /^[a-f0-9]{32}$/);
  const stored = f.store.db.prepare('SELECT token_hash FROM sessions WHERE account_id = ?').get(user.id);
  assert.notEqual(stored.token_hash, user.token);
  assert.equal(stored.token_hash, createHash('sha256').update(user.token).digest('hex'));
  assert.equal((await f.request('/api/auth/me')).status, 401);
  assert.equal((await f.request(ROOT, { token: 'b'.repeat(64) })).status, 401);
  assert.equal((await f.request('/api/auth/me', user)).data.user.email, user.user.email);
  const failed = await f.request('/api/auth/login', null, 'POST', { email: user.user.email, password: 'Incorrect-password-123!' });
  const missing = await f.request('/api/auth/login', null, 'POST', { email: 'missing@example.test', password: PASSWORD });
  assert.equal(failed.status, 401);
  assert.deepEqual(failed.data, missing.data);
  const loggedIn = await f.request('/api/auth/login', null, 'POST', { email: user.user.email.toUpperCase(), password: PASSWORD });
  assert.equal(loggedIn.status, 200);
  assert.notEqual(loggedIn.data.token, user.token);
  assert.equal((await f.request(ADMIN + '/listings', user)).status, 403);
  assert.equal((await f.request('/api/auth/me', user, 'GET', undefined, { Origin: 'https://attacker.example.test' })).status, 403);
  const ownOrigin = await f.request('/api/auth/me', user, 'GET', undefined, { Origin: f.base });
  assert.equal(ownOrigin.headers.get('access-control-allow-origin'), f.base);
  assert.notEqual(ownOrigin.headers.get('access-control-allow-origin'), '*');
  assert.equal((await f.request('/api/auth/logout', user, 'POST')).status, 200);
  assert.equal((await f.request('/api/auth/me', user)).status, 401);
  const fresh = { token: loggedIn.data.token };
  f.advance(7 * 86400000 + 1);
  assert.equal((await f.request('/api/auth/me', fresh)).status, 401);
});

test('email verification is required when configured and codes are single-use and expiring', async t => {
  const messages = [];
  const f = await fixture(t, { requireVerifiedEmail: true }, { async sendCode(to, purpose, code) { messages.push({ to, purpose, code }); } });
  const user = await f.person();
  const admin = await f.moderator();
  assert.equal(user.user.emailVerified, false);
  assert.equal((await f.request(ROOT)).status, 200);
  assert.equal((await f.request(ROOT + '/participation', user, 'PUT', { enabled: true })).data.code, 'email_verification_required');
  assert.equal((await f.request('/api/admin/accounts', admin)).data.code, 'email_verification_required');
  assert.equal((await f.request('/api/auth/email/send', user, 'POST')).status, 200);
  const first = messages[0].code;
  assert.equal(messages[0].purpose, 'verify');
  assert.equal(messages[0].to, user.user.email);
  assert.notEqual(f.store.db.prepare('SELECT code_hash FROM email_challenges').get().code_hash, first);
  assert.equal((await f.request('/api/auth/email/verify', user, 'POST', { code: 'a'.repeat(43) })).data.code, 'invalid_code');
  f.advance(15 * 60000 + 1);
  assert.equal((await f.request('/api/auth/email/verify', user, 'POST', { code: first })).data.code, 'invalid_code');
  assert.equal((await f.request('/api/auth/email/send', user, 'POST')).status, 200);
  const second = messages[1].code;
  const verified = await f.request('/api/auth/email/verify', user, 'POST', { code: second });
  assert.equal(verified.data.user.emailVerified, true);
  assert.equal((await f.request('/api/auth/email/verify', user, 'POST', { code: second })).data.code, 'invalid_code');
  assert.equal((await f.request('/api/auth/email/send', user, 'POST')).data.code, 'already_verified');
  assert.equal((await f.request(ROOT + '/participation', user, 'PUT', { enabled: true })).status, 200);
});

test('recovery requires a verified email, returns a generic request response and revokes sessions', async t => {
  const messages = [];
  const f = await fixture(t, { requireVerifiedEmail: true }, { async sendCode(to, purpose, code) { messages.push({ to, purpose, code }); } });
  const user = await f.person();
  const second = await f.request('/api/auth/login', null, 'POST', { email: user.user.email, password: PASSWORD });
  const request = address => f.request('/api/auth/password/request', null, 'POST', { email: address });
  const unknown = await request('unknown@example.test');
  const unverified = await request(user.user.email);
  await f.app.auth.drainMail();
  assert.deepEqual(unknown.data, unverified.data);
  assert.equal(messages.length, 0);
  assert.equal((await f.request('/api/auth/email/send', user, 'POST')).status, 200);
  assert.equal((await f.request('/api/auth/email/verify', user, 'POST', { code: messages[0].code })).status, 200);
  f.advance(3600001);
  assert.deepEqual((await request(user.user.email)).data, unknown.data);
  await f.app.auth.drainMail();
  assert.equal(messages[1].purpose, 'reset');
  const code = messages[1].code;
  const reset = { email: user.user.email, code, newPassword: 'Recovered-password-456!' };
  assert.equal((await f.request('/api/auth/password/reset', null, 'POST', { ...reset, code: 'b'.repeat(43) })).data.code, 'invalid_code');
  assert.equal((await f.request('/api/auth/password/reset', null, 'POST', reset)).status, 200);
  assert.equal((await f.request('/api/auth/password/reset', null, 'POST', reset)).data.code, 'invalid_code');
  assert.equal((await f.request('/api/auth/me', user)).status, 401);
  assert.equal((await f.request('/api/auth/me', second.data)).status, 401);
  assert.equal((await f.request('/api/auth/login', null, 'POST', { email: user.user.email, password: PASSWORD })).status, 401);
  assert.equal((await f.request('/api/auth/login', null, 'POST', { email: user.user.email, password: reset.newPassword })).status, 200);
});

test('reset codes expire, are revoked after a password change and cannot be used concurrently', async t => {
  const messages = [];
  const f = await fixture(t, { requireVerifiedEmail: true }, { async sendCode(to, purpose, code) { messages.push({ to, purpose, code }); } });
  const user = await f.person();
  await f.request('/api/auth/email/send', user, 'POST');
  await f.request('/api/auth/email/verify', user, 'POST', { code: messages[0].code });
  const request = () => f.request('/api/auth/password/request', null, 'POST', { email: user.user.email });
  await request();
  await f.app.auth.drainMail();
  const old = { email: user.user.email, code: messages[1].code, newPassword: 'Recovered-password-456!' };
  f.advance(15 * 60000 + 1);
  assert.equal((await f.request('/api/auth/password/reset', null, 'POST', old)).data.code, 'invalid_code');
  f.advance(3600001);
  await request();
  await f.app.auth.drainMail();
  const current = { ...old, code: messages[2].code };
  const concurrent = await Promise.all([
    f.request('/api/auth/password/reset', null, 'POST', current),
    f.request('/api/auth/password/reset', null, 'POST', current)
  ]);
  assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 400]);
  const login = await f.request('/api/auth/login', null, 'POST', { email: user.user.email, password: current.newPassword });
  f.advance(3600001);
  await request();
  await f.app.auth.drainMail();
  assert.equal((await f.request('/api/account/password', login.data, 'POST',
    { currentPassword: current.newPassword, newPassword: 'Changed-password-789!' })).status, 200);
  assert.equal((await f.request('/api/auth/password/reset', null, 'POST',
    { ...old, code: messages[3].code })).data.code, 'invalid_code');
});

test('email configuration and failed deliveries do not expose credentials or claim verification', async t => {
  assert.throws(() => readConfig({ ENTRAIDE_EMAIL_VERIFICATION_REQUIRED: 'true' }));
  assert.throws(() => readConfig({ ENTRAIDE_RESEND_API_KEY: 'test-key' }));
  const cfg = readConfig({ ENTRAIDE_RESEND_API_KEY: 'test-key', ENTRAIDE_MAIL_FROM: 'service@example.test', ENTRAIDE_EMAIL_VERIFICATION_REQUIRED: 'true' });
  assert.equal(cfg.requireVerifiedEmail, true);
  const unavailable = await fixture(t);
  const noMail = await unavailable.person();
  assert.equal((await unavailable.request('/api/auth/email/send', noMail, 'POST')).data.code, 'mail_unavailable');
  assert.equal((await unavailable.request('/api/auth/password/request', null, 'POST', { email: noMail.user.email })).data.code, 'mail_unavailable');
  const f = await fixture(t, { requireVerifiedEmail: true }, { async sendCode() { throw new Error('private provider details'); } });
  const user = await f.person();
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args.join(' '));
  try {
    const result = await f.request('/api/auth/email/send', user, 'POST');
    assert.equal(result.status, 503);
    assert.equal(JSON.stringify(result.data).includes('private provider details'), false);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM email_challenges').get().count, 0);
    assert.equal((await f.request('/api/auth/me', user)).data.user.emailVerified, false);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].includes('private provider details'), false);
  } finally { console.error = originalError; }
});

test('a failed recovery delivery is logged, invalidated and indistinguishable from an unknown account', async t => {
  const messages = [];
  const f = await fixture(t, { requireVerifiedEmail: true }, {
    async sendCode(to, purpose, code) {
      if (purpose === 'reset') throw new Error('private provider details');
      messages.push(code);
    }
  });
  const user = await f.person();
  await f.request('/api/auth/email/send', user, 'POST');
  await f.request('/api/auth/email/verify', user, 'POST', { code: messages[0] });
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args.join(' '));
  try {
    const known = await f.request('/api/auth/password/request', null, 'POST', { email: user.user.email });
    const unknown = await f.request('/api/auth/password/request', null, 'POST', { email: 'unknown@example.test' });
    await f.app.auth.drainMail();
    assert.equal(known.status, unknown.status);
    assert.deepEqual(known.data, unknown.data);
    assert.equal(f.store.db.prepare("SELECT COUNT(*) AS count FROM email_challenges WHERE purpose = 'reset'").get().count, 0);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].includes('private provider details'), false);
  } finally { console.error = originalError; }
});

test('changing a password requires the current password and revokes only that account’s sessions', async t => {
  const f = await fixture(t);
  const user = await f.person();
  const other = await f.person();
  const second = await f.request('/api/auth/login', null, 'POST', { email: user.user.email, password: PASSWORD });
  const newPassword = 'New-independent-password-456!';
  const body = { currentPassword: PASSWORD, newPassword };
  assert.equal((await f.request('/api/account/password', null, 'POST', body)).status, 401);
  assert.equal((await f.request('/api/account/password', user, 'POST', { ...body, extra: true })).status, 400);
  assert.equal((await f.request('/api/account/password', user, 'POST', { ...body, newPassword: 'short' })).status, 400);
  assert.equal((await f.request('/api/account/password', user, 'POST', body, { Origin: 'https://attacker.example.test' })).status, 403);
  const incorrect = await f.request('/api/account/password', user, 'POST', { ...body, currentPassword: 'Incorrect-password-123!' });
  assert.equal(incorrect.data.code, 'invalid_credentials');
  assert.equal((await f.request('/api/auth/me', user)).status, 200);
  assert.deepEqual((await f.request('/api/account/password', user, 'POST', body)).data, { changed: true });
  assert.equal((await f.request('/api/auth/me', user)).status, 401);
  assert.equal((await f.request('/api/auth/me', second.data)).status, 401);
  assert.equal((await f.request('/api/auth/me', other)).status, 200);
  assert.equal((await f.request('/api/auth/login', null, 'POST', { email: user.user.email, password: PASSWORD })).status, 401);
  assert.equal((await f.request('/api/auth/login', null, 'POST', { email: user.user.email, password: newPassword })).status, 200);
});

test('password change refuses a revoked session and concurrent changes cannot overwrite each other', async t => {
  const f = await fixture(t);
  const user = await f.person();
  const account = f.store.db.prepare('SELECT * FROM accounts WHERE id = ?').get(user.id);
  const tokenHash = createHash('sha256').update(user.token).digest('hex');
  await f.request('/api/auth/logout', user, 'POST');
  await assert.rejects(f.app.auth.changePassword(account, tokenHash,
    { currentPassword: PASSWORD, newPassword: 'New-independent-password-456!' }, '127.0.0.1'),
  error => error.code === 'invalid_session');
  const login = await f.request('/api/auth/login', null, 'POST', { email: user.user.email, password: PASSWORD });
  const passwords = ['First-new-password-456!', 'Second-new-password-456!'];
  const outcomes = await Promise.all(passwords.map(newPassword =>
    f.request('/api/account/password', login.data, 'POST', { currentPassword: PASSWORD, newPassword })));
  assert.deepEqual(outcomes.map(result => result.status).sort(), [200, 401]);
  const winner = passwords[outcomes.findIndex(result => result.status === 200)];
  assert.equal((await f.request('/api/auth/login', null, 'POST', { email: user.user.email, password: winner })).status, 200);
});

test('password change limits guesses and rechecks session expiration before updating', async t => {
  const f = await fixture(t);
  const user = await f.person();
  for (let attempt = 0; attempt < 10; attempt++) {
    const result = await f.request('/api/account/password', user, 'POST',
      { currentPassword: 'Incorrect-password-123!', newPassword: 'New-independent-password-456!' });
    assert.equal(result.data.code, 'invalid_credentials');
  }
  const limited = await f.request('/api/account/password', user, 'POST',
    { currentPassword: PASSWORD, newPassword: 'New-independent-password-456!' });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  f.advance(7 * 86400000 + 1);
  const account = f.store.db.prepare('SELECT * FROM accounts WHERE id = ?').get(user.id);
  const tokenHash = createHash('sha256').update(user.token).digest('hex');
  await assert.rejects(f.app.auth.changePassword(account, tokenHash,
    { currentPassword: PASSWORD, newPassword: 'New-independent-password-456!' }, '127.0.0.1'),
  error => error.code === 'invalid_session');
  assert.equal((await f.request('/api/auth/login', null, 'POST', { email: user.user.email, password: PASSWORD })).status, 200);
});

test('search filters all visible listings before pagination without revealing other drafts', async t => {
  const f = await fixture(t, { pilotCity: '' });
  const owner = await f.person();
  const viewer = await f.person();
  await f.enroll(owner);
  const insert = f.store.db.prepare(`INSERT INTO listings
    (id, owner_id, kind, title, description, city, city_key, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const old = '2025-01-01T00:00:00.000Z';
  const recent = '2026-01-01T00:00:00.000Z';
  const target = randomUUID();
  const draft = randomUUID();
  f.store.transaction(() => {
    for (let index = 0; index < 205; index++) {
      insert.run(randomUUID(), owner.id, 'don', `Livre ${index}`, 'Bon état', 'Lyon', 'lyon', 'published', recent);
    }
    insert.run(target, owner.id, 'troc', 'Vélo ancien', 'Roues en bon état, 100% utile', 'Évry', 'évry', 'published', old);
    insert.run(draft, owner.id, 'troc', 'Vélo privé', 'En attente', 'Évry', 'évry', 'pending', old);
  });
  assert.equal((await f.request(ROOT)).data.listings.length, 200);
  const filtered = await f.request(ROOT + '?q=velo&city=evry&kind=troc');
  assert.deepEqual(filtered.data.listings.map(row => row.id), [target]);
  assert.deepEqual((await f.request(ROOT + '?q=VELO', viewer)).data.listings.map(row => row.id), [target]);
  assert.deepEqual(new Set((await f.request(ROOT + '?q=velo', owner)).data.listings.map(row => row.id)), new Set([target, draft]));
  assert.deepEqual((await f.request(ROOT + '?q=velo&kind=don')).data.listings, []);
  assert.deepEqual((await f.request(ROOT + '?q=roues&offset=0')).data.listings.map(row => row.id), [target]);
  assert.deepEqual((await f.request(ROOT + '?q=%25')).data.listings.map(row => row.id), [target]);
  assert.deepEqual((await f.request(ROOT + '?q=_')).data.listings, []);
  assert.equal((await f.request(ROOT + '?q=livre&offset=200')).data.listings.length, 5);
  for (const query of ['q=a&q=b', 'city=a&city=b', 'kind=vente', `q=${'x'.repeat(101)}`]) {
    assert.equal((await f.request(ROOT + '?' + query)).status, 400);
  }
});

test('authors can edit pending listings only and moderation must approve the version actually read', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const other = await f.person();
  const admin = await f.moderator();
  await f.enroll(owner);
  await f.enroll(other);
  const draft = await f.makeListing(owner);
  const original = (await f.request(ROOT, owner)).data.listings.find(row => row.id === draft.id);
  const reviewed = (await f.request(ADMIN + '/listings', admin)).data.listings.find(row => row.id === draft.id);
  const update = { ...DRAFT, title: 'Chaise corrigée', revision: original.revision };
  assert.equal((await f.request(`${ROOT}/${draft.id}`, null, 'PATCH', update)).status, 401);
  assert.equal((await f.request(`${ROOT}/${draft.id}`, other, 'PATCH', update)).status, 403);
  assert.equal((await f.request(`${ROOT}/${draft.id}`, owner, 'PATCH', { ...update, description: '06 12 34 56 78' })).data.code, 'private_data');
  assert.equal((await f.request(`${ROOT}/${draft.id}`, owner, 'PATCH', { ...update, city: 'Paris' })).data.code, 'city_outside_pilot');
  const changed = await f.request(`${ROOT}/${draft.id}`, owner, 'PATCH', update);
  assert.equal(changed.data.listing.status, 'pending');
  assert.equal(changed.data.listing.title, 'Chaise corrigée');
  assert.notEqual(changed.data.listing.revision, original.revision);
  assert.deepEqual((await f.request(ROOT)).data.listings, []);
  assert.equal((await f.request(`${ROOT}/${draft.id}`, owner, 'PATCH', update)).data.code, 'listing_changed');
  const staleApproval = await f.request(`${ADMIN}/listings/${draft.id}`, admin, 'PATCH', { action: 'approve', revision: reviewed.revision });
  assert.equal(staleApproval.data.code, 'listing_changed');
  assert.equal((await f.request(`${ADMIN}/listings/${draft.id}`, admin, 'PATCH', { action: 'approve' })).status, 400);
  assert.deepEqual((await f.request(ROOT)).data.listings, []);
  await f.approve(admin, draft.id);
  assert.equal((await f.request(ROOT)).data.listings[0].title, 'Chaise corrigée');
  assert.equal((await f.request(`${ROOT}/${draft.id}`, owner, 'PATCH',
    { ...update, revision: changed.data.listing.revision })).data.code, 'invalid_state');
});

test('listing revisions cannot be reused after edits are reversed or after account suspension', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const admin = await f.moderator();
  await f.enroll(owner);
  const draft = await f.makeListing(owner);
  const original = (await f.request(ROOT, owner)).data.listings.find(row => row.id === draft.id);
  const firstEdit = await f.request(`${ROOT}/${draft.id}`, owner, 'PATCH', {
    ...DRAFT, title: 'Une autre chaise', revision: original.revision
  });
  assert.equal(firstEdit.status, 200);
  const secondEdit = await f.request(`${ROOT}/${draft.id}`, owner, 'PATCH', {
    ...DRAFT, revision: firstEdit.data.listing.revision
  });
  assert.equal(secondEdit.status, 200);
  assert.notEqual(secondEdit.data.listing.revision, original.revision);
  assert.equal((await f.request(`${ROOT}/${draft.id}`, owner, 'PATCH', {
    ...DRAFT, title: 'Ancienne modification', revision: original.revision
  })).data.code, 'listing_changed');
  assert.equal((await f.request(`${ADMIN}/listings/${draft.id}`, admin, 'PATCH', {
    action: 'approve', revision: original.revision
  })).data.code, 'listing_changed');

  const reviewedBeforeSuspension = secondEdit.data.listing.revision;
  assert.equal((await f.request(`/api/admin/accounts/${owner.id}`, admin, 'PATCH', { action: 'suspend' })).status, 200);
  assert.equal((await f.request(`/api/admin/accounts/${owner.id}`, admin, 'PATCH', { action: 'reinstate' })).status, 200);
  assert.equal((await f.request(`${ADMIN}/listings/${draft.id}`, admin, 'PATCH', {
    action: 'approve', revision: reviewedBeforeSuspension
  })).data.code, 'listing_changed');
  const fresh = (await f.request(ADMIN + '/listings', admin)).data.listings.find(row => row.id === draft.id);
  assert.notEqual(fresh.revision, reviewedBeforeSuspension);
  await f.approve(admin, draft.id);
  assert.equal((await f.request(`/api/admin/accounts/${owner.id}`, admin, 'PATCH', { action: 'suspend' })).status, 200);
  assert.equal((await f.request(`/api/admin/accounts/${owner.id}`, admin, 'PATCH', { action: 'reinstate' })).status, 200);
  assert.equal((await f.request(`${ADMIN}/listings/${draft.id}`, admin, 'PATCH', {
    action: 'approve', revision: fresh.revision
  })).data.code, 'listing_changed');
});

test('concurrent editing and approval never publish a version that was not reviewed', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const admin = await f.moderator();
  await f.enroll(owner);
  const draft = await f.makeListing(owner);
  const original = (await f.request(ROOT, owner)).data.listings[0];
  const outcomes = await Promise.all([
    f.request(`${ROOT}/${draft.id}`, owner, 'PATCH', { ...DRAFT, title: 'Chaise modifiée', revision: original.revision }),
    f.request(`${ADMIN}/listings/${draft.id}`, admin, 'PATCH', { action: 'approve', revision: original.revision })
  ]);
  assert.deepEqual(outcomes.map(result => result.status).sort(), [200, 409]);
  const published = (await f.request(ROOT)).data.listings;
  if (outcomes[1].status === 200) assert.equal(published[0].title, DRAFT.title);
  else assert.deepEqual(published, []);
});

test('anonymous browsing includes only approved minimal projections; authenticated authors see drafts', async t => {
  const f = await fixture(t, { promotionUrl: 'https://official.example.test/' });
  const owner = await f.person();
  const observer = await f.person();
  const admin = await f.moderator();
  assert.deepEqual((await f.request(ROOT)).data, { enabled: true, listings: [] });
  assert.equal((await f.request(ROOT, null, 'POST', DRAFT)).status, 401);
  assert.equal((await f.request(ROOT, owner, 'POST', DRAFT)).data.code, 'participation_required');
  await f.enroll(owner);
  const draft = await f.makeListing(owner);
  const hidden = await f.makeListing(owner, { ...DRAFT, kind: 'troc', title: 'Échange de livres' });
  assert.equal(draft.status, 'pending');
  assert.equal((await f.request(ROOT, owner)).data.listings.length, 2);
  assert.deepEqual((await f.request(ROOT)).data.listings, []);
  assert.deepEqual((await f.request(ROOT, observer)).data.listings, []);
  assert.equal((await f.request(`${ADMIN}/listings/${draft.id}`, null, 'PATCH', { action: 'approve' })).status, 401);
  assert.equal((await f.request(`${ADMIN}/listings/${draft.id}`, owner, 'PATCH', { action: 'approve' })).status, 403);
  await f.approve(admin, draft.id);
  const publicResponse = await f.request(ROOT);
  assert.equal(publicResponse.status, 200);
  assert.equal(publicResponse.data.listings.length, 1);
  const published = publicResponse.data.listings[0];
  assert.deepEqual(Object.keys(published).sort(), ['city', 'description', 'id', 'kind', 'own', 'status', 'title']);
  assert.equal(published.id, draft.id);
  assert.equal(published.own, false);
  assert.equal(published.status, 'published');
  assert.equal(publicResponse.headers.get('cache-control'), 'no-store');
  assert.ok(publicResponse.headers.get('link').includes('https://official.example.test/'));
  for (const secret of [owner.id, owner.user.email, owner.token, 'password', 'phone', 'owner_id']) {
    assert.equal(JSON.stringify(publicResponse.data).includes(secret), false);
  }
  assert.equal((await f.request(ROOT, owner)).data.listings.every(l => l.own), true);
  assert.equal((await f.request(ROOT, observer)).data.listings[0].own, false);
  assert.equal((await f.request(ROOT + '?offset=200')).data.listings.length, 0);
  assert.equal((await f.request(ROOT + '?offset=bad')).status, 400);
  assert.equal((await f.request(ROOT + '?offset=1&offset=2')).status, 400);
  assert.equal((await f.request(`${ADMIN}/listings/${draft.id}`, admin, 'PATCH', { action: 'approve' })).status, 409);
  assert.equal((await f.request(`${ROOT}/${hidden.id}/report`, observer, 'POST', { reason: 'contenu' })).status, 403);
  await f.enroll(observer);
  assert.equal((await f.request(`${ROOT}/${hidden.id}/report`, observer, 'POST', { reason: 'contenu' })).status, 404);
  assert.equal((await f.request(`${ROOT}/${hidden.id}/contact-requests`, observer, 'POST')).status, 404);
});

test('input/SQL validation, approved text privacy checks, local scope and explicit JSON errors', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const admin = await f.moderator();
  await f.enroll(owner);
  for (const value of [
    { ...DRAFT, kind: 'vente' }, { ...DRAFT, price: 10 }, { ...DRAFT, title: '' },
    { ...DRAFT, title: 'a'.repeat(101) }, { ...DRAFT, description: '<script>bad</script>' },
    { ...DRAFT, description: 'Contact moi@example.test' },
    { ...DRAFT, description: '06 12 34 56 78' }, { ...DRAFT, description: '12 rue des Fleurs' },
    { ...DRAFT, description: 'https://example.test' }, { ...DRAFT, city: 'Paris' },
    { ...DRAFT, city: '12 rue des Fleurs' }, null, []
  ]) assert.equal((await f.request(ROOT, owner, 'POST', value)).status, 400);
  const injected = "Chaise d'occasion'); DROP TABLE accounts; --";
  const l = await f.makeListing(owner, { ...DRAFT, title: injected, city: ' LYON ' });
  assert.equal(l.title, injected);
  assert.equal(l.city, 'Lyon');
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM accounts').get().count, 2);
  f.store.db.prepare('UPDATE listings SET description = ? WHERE id = ?').run('Adresse privée : 12 rue des Fleurs', l.id);
  const revision = (await f.request(ADMIN + '/listings', admin)).data.listings.find(row => row.id === l.id).revision;
  const denied = await f.request(`${ADMIN}/listings/${l.id}`, admin, 'PATCH', { action: 'approve', revision });
  assert.equal(denied.status, 400);
  assert.equal(denied.data.code, 'private_data');
  assert.deepEqual((await f.request(ROOT)).data.listings, []);
  assert.equal((await f.request(ROOT + '/bad-id', owner, 'DELETE')).status, 400);
  const malformed = await fetch(f.base + ROOT, { method: 'POST',
    headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: '{bad' });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).code, 'invalid_json');
  const plain = await fetch(f.base + ROOT, { method: 'POST',
    headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'text/plain' }, body: 'hello' });
  assert.equal(plain.status, 415);
  assert.equal((await f.request(ROOT, owner, 'POST', { ...DRAFT, description: 'a'.repeat(20000) })).status, 413);
  const chunked = await new Promise((resolve, reject) => {
    const req = http.request(f.base + ROOT, { method: 'POST', headers: {
      Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked'
    } }, res => {
      const chunks = [];
      res.on('data', data => chunks.push(data));
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks)) }));
    });
    req.on('error', reject);
    req.write('a'.repeat(10000));
    req.end('a'.repeat(10000));
  });
  assert.equal(chunked.status, 413);
  assert.equal(chunked.data.code, 'body_too_large');
  await f.enroll(admin);
  const adminDraft = await f.makeListing(admin);
  assert.equal((await f.request(`${ADMIN}/listings/${adminDraft.id}`, admin, 'PATCH', { action: 'approve' })).data.code, 'self_moderation');
});

test('contacts require donor acceptance; donor information is explicit, per-request and revocable', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const requester = await f.person();
  const other = await f.person();
  const admin = await f.moderator();
  for (const user of [owner, requester, other]) await f.enroll(user);
  const l = await f.makeListing(owner);
  await f.approve(admin, l.id);
  assert.equal((await f.request(`${ROOT}/${l.id}/contact-requests`, null, 'POST')).status, 401);
  assert.equal((await f.request(`${ROOT}/${l.id}/contact-requests`, owner, 'POST')).status, 409);
  assert.equal((await f.request(`${ROOT}/${l.id}/contact-requests`, requester, 'POST', { email: 'x' })).status, 400);
  const created = await f.request(`${ROOT}/${l.id}/contact-requests`, requester, 'POST', {});
  assert.equal(created.status, 201);
  const r = created.data.request;
  assert.deepEqual(Object.keys(r).sort(), ['available', 'createdAt', 'direction', 'id', 'listingId', 'listingTitle', 'status', 'unreadMessages', 'updatedAt']);
  assert.equal(r.listingTitle, DRAFT.title);
  assert.equal(r.available, true);
  assert.equal(r.direction, 'outgoing');
  assert.equal(r.status, 'pending');
  const contactPath = `${ROOT}/contact-requests/${r.id}`;
  assert.equal((await f.request(contactPath + '/donor-info')).status, 401);
  assert.equal((await f.request(contactPath + '/donor-info', requester)).status, 404);
  assert.equal((await f.request(contactPath + '/donor-info', owner, 'PUT', { alias: 'Voisin', details: 'Disponible samedi.' })).status, 409);
  assert.equal((await f.request(contactPath + '/messages', requester, 'POST', { text: 'Bonjour' })).status, 409);
  assert.equal((await f.request(contactPath, requester, 'PATCH', { decision: 'accepted' })).status, 403);
  assert.equal((await f.request(contactPath, other, 'PATCH', { decision: 'accepted' })).status, 404);
  assert.equal((await f.request(contactPath + '/donor-info', admin)).status, 404);
  assert.equal((await f.request(ROOT + '/contact-requests', owner)).data.requests[0].direction, 'incoming');
  assert.deepEqual((await f.request(ROOT + '/contact-requests', other)).data.requests, []);
  assert.equal((await f.request(contactPath, owner, 'PATCH', { decision: 'accepted' })).data.request.status, 'accepted');
  assert.deepEqual((await f.request(contactPath + '/donor-info', requester)).data, { sharedInfo: null });
  assert.equal((await f.request(contactPath + '/donor-info', requester, 'PUT', { alias: 'Intrusion', details: 'Non' })).status, 403);
  const shared = await f.request(contactPath + '/donor-info', owner, 'PUT', { alias: 'Voisin', details: 'Je suis disponible le samedi après-midi.' });
  assert.equal(shared.status, 200);
  const firstShare = (await f.request(contactPath + '/donor-info', requester)).data.sharedInfo;
  assert.equal(firstShare.alias, 'Voisin');
  assert.equal(firstShare.phone, null);
  assert.equal(firstShare.email, null);
  assert.equal((await f.request(contactPath + '/donor-info', owner, 'PUT', {
    alias: 'Voisin', details: 'Disponible samedi.', phone: '0612345678', email: 'contact@example.test'
  })).status, 200);
  const sharedCoordinates = (await f.request(contactPath + '/donor-info', requester)).data.sharedInfo;
  assert.equal(sharedCoordinates.phone, '0612345678');
  assert.equal(sharedCoordinates.email, 'contact@example.test');
  const second = await f.request(`${ROOT}/${l.id}/contact-requests`, other, 'POST');
  const secondPath = `${ROOT}/contact-requests/${second.data.request.id}`;
  await f.request(secondPath, owner, 'PATCH', { decision: 'accepted' });
  assert.deepEqual((await f.request(secondPath + '/donor-info', other)).data, { sharedInfo: null });
  assert.equal((await f.request(contactPath + '/donor-info', other)).status, 404);
  assert.equal((await f.request(contactPath + '/donor-info', admin)).status, 404);
  assert.equal((await f.request(contactPath + '/donor-info', owner, 'PUT', {
    alias: 'Voisin', details: 'Disponible.', phone: 'not a phone'
  })).status, 400);
  for (const details of ['06 12 34 56 78', '12 rue des Fleurs', 'moi@example.test']) {
    assert.equal((await f.request(contactPath + '/donor-info', owner, 'PUT', { alias: 'Voisin', details })).status, 400);
  }
  assert.equal(JSON.stringify((await f.request(ROOT)).data).includes('Voisin'), false);
  assert.equal(JSON.stringify((await f.request(ROOT)).data).includes('0612345678'), false);
  const sent = await f.request(contactPath + '/messages', requester, 'POST', { text: 'Est-elle disponible ?' });
  assert.equal(sent.status, 201);
  await f.request(contactPath + '/messages', owner, 'POST', { text: 'Oui, elle est disponible.' });
  assert.deepEqual((await f.request(contactPath + '/messages', requester)).data.messages.map(m => m.own), [true, false]);
  assert.equal((await f.request(contactPath + '/messages', other)).status, 404);
  assert.equal((await f.request(contactPath + '/messages', admin)).status, 404);
  assert.equal((await f.request(contactPath + '/donor-info', owner, 'DELETE')).status, 200);
  assert.deepEqual((await f.request(contactPath + '/donor-info', requester)).data, { sharedInfo: null });
  await f.request(contactPath + '/donor-info', owner, 'PUT', { alias: 'Voisin', details: 'Disponible samedi.' });
  assert.equal((await f.request(contactPath, requester, 'PATCH', { decision: 'closed' })).data.request.status, 'closed');
  assert.equal((await f.request(contactPath + '/messages', owner)).status, 404);
  assert.equal((await f.request(contactPath + '/donor-info', requester)).status, 404);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM donor_info').get().count, 0);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 0);
  assert.equal((await f.request(`${ROOT}/${l.id}/contact-requests`, requester, 'POST')).status, 409);
});

test('unread messages are private, confirmed only when displayed and preserved through pauses', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const requester = await f.person();
  const other = await f.person();
  const admin = await f.moderator();
  for (const user of [owner, requester, other]) await f.enroll(user);
  const listing = await f.makeListing(owner);
  await f.approve(admin, listing.id);
  const created = await f.request(`${ROOT}/${listing.id}/contact-requests`, requester, 'POST', {});
  const path = `${ROOT}/contact-requests/${created.data.request.id}`;
  await f.request(path, owner, 'PATCH', { decision: 'accepted' });
  const send = async (user, text) => (await f.request(path + '/messages', user, 'POST', { text })).data.message.id;
  const count = async user => (await f.request(ROOT + '/contact-requests', user)).data.requests[0].unreadMessages;
  const first = await send(requester, 'Premier message');
  const viewed = (await f.request(path + '/messages', owner)).data.messages.map(message => message.id);
  const second = await send(requester, 'Second message');
  assert.equal(await count(owner), 2);
  assert.equal(await count(requester), 0);
  assert.equal(await count(owner), 2);
  assert.equal((await f.request(path + '/messages/read', other, 'POST', { messageIds: [first] })).status, 404);
  assert.equal((await f.request(path + '/messages/read', owner, 'POST', { messageIds: [first, randomUUID()] })).status, 400);
  assert.equal(await count(owner), 2);
  assert.equal((await f.request(path + '/messages/read', owner, 'POST', { messageIds: [first, first] })).status, 400);
  assert.equal((await f.request(path + '/messages/read', owner, 'POST', { messageIds: viewed })).data.unreadMessages, 1);
  assert.equal((await f.request(path + '/messages/read', owner, 'POST', { messageIds: [first] })).data.unreadMessages, 1);
  assert.equal(await count(requester), 0);
  const reply = await send(owner, 'Réponse');
  assert.equal(await count(requester), 1);
  assert.equal((await f.request(path + '/messages/read', requester, 'POST', { messageIds: [first] })).data.unreadMessages, 1);
  assert.equal((await f.request(path + '/messages/read', requester, 'POST', { messageIds: [reply] })).data.unreadMessages, 0);
  await send(owner, 'Autre réponse');
  assert.equal(await count(requester), 1);
  await f.request(`/api/admin/accounts/${owner.id}`, admin, 'PATCH', { action: 'suspend' });
  assert.equal(await count(requester), 0);
  assert.equal((await f.request(path + '/messages/read', requester, 'POST', { messageIds: [reply] })).status, 404);
  await f.request(`/api/admin/accounts/${owner.id}`, admin, 'PATCH', { action: 'reinstate' });
  await f.approve(admin, listing.id);
  assert.equal(await count(requester), 1);
  const login = await f.request('/api/auth/login', null, 'POST', { email: owner.user.email, password: PASSWORD });
  const restoredOwner = { token: login.data.token };
  assert.equal(await count(restoredOwner), 1);
  assert.equal((await f.request(path + '/messages/read', restoredOwner, 'POST', { messageIds: [second] })).data.unreadMessages, 0);
  await f.request(path, restoredOwner, 'PATCH', { decision: 'closed' });
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM message_reads').get().count, 0);
});

test('refusal is final, reports support interface reasons and removal preserves anonymous evidence', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const requester = await f.person();
  const other = await f.person();
  const admin = await f.moderator();
  for (const user of [owner, requester, other]) await f.enroll(user);
  const l = await f.makeListing(owner);
  await f.approve(admin, l.id);
  const created = await f.request(`${ROOT}/${l.id}/contact-requests`, requester, 'POST');
  const requestPath = `${ROOT}/contact-requests/${created.data.request.id}`;
  assert.equal((await f.request(requestPath, owner, 'PATCH', { decision: 'refused' })).data.request.status, 'refused');
  assert.equal((await f.request(requestPath, owner, 'PATCH', { decision: 'accepted' })).status, 409);
  assert.equal((await f.request(requestPath + '/messages', requester, 'POST', { text: 'Bonjour' })).status, 409);
  assert.equal((await f.request(`${ROOT}/${l.id}/contact-requests`, requester, 'POST')).status, 409);
  const reportIds = [];
  for (const [user, reason] of [[owner, 'autre'], [requester, 'arnaque'], [other, 'contenu']]) {
    const response = await f.request(`${ROOT}/${l.id}/report`, user, 'POST', { reason });
    assert.equal(response.status, 201);
    reportIds.push(response.data.report.id);
  }
  assert.equal((await f.request(`${ROOT}/${l.id}/report`, requester, 'POST', { reason: 'autre' })).status, 409);
  assert.equal((await f.request(ADMIN + '/reports')).status, 401);
  assert.equal((await f.request(ADMIN + '/reports', requester)).status, 403);
  const reports = (await f.request(ADMIN + '/reports', admin)).data.reports;
  assert.deepEqual(reports.map(r => r.reason).sort(), ['arnaque', 'autre', 'contenu']);
  assert.equal(JSON.stringify(reports).includes(requester.user.email), false);
  assert.equal(JSON.stringify(reports).includes(requester.id), false);
  assert.equal((await f.request(`${ADMIN}/reports/${reportIds[0]}`, admin, 'PATCH', { action: 'resolve' })).status, 400);
  assert.equal((await f.request(`${ADMIN}/reports/${reportIds[0]}`, admin, 'PATCH',
    { action: 'resolve', note: 'Annonce examinée.' })).data.report.status, 'resolved');
  assert.equal((await f.request(`${ADMIN}/reports/${reportIds[1]}`, admin, 'PATCH',
    { action: 'dismiss', note: 'Après vérification, contenu conforme.' })).data.report.status, 'dismissed');
  assert.equal((await f.request(`${ADMIN}/reports/${reportIds[0]}`, admin, 'PATCH',
    { action: 'resolve', note: 'Déjà traité.' })).status, 409);
  assert.equal((await f.request(`${ROOT}/${l.id}`, other, 'DELETE')).status, 403);
  assert.equal((await f.request(`${ROOT}/${l.id}`, owner, 'DELETE')).status, 200);
  const retained = (await f.request(ADMIN + '/reports', admin)).data.reports;
  assert.equal(retained.length, 3);
  assert.equal(retained.every(r => r.listingId === null && r.listing.title === DRAFT.title), true);
  assert.equal((await f.request(requestPath + '/messages', requester)).status, 404);
  assert.deepEqual((await f.request(ROOT)).data.listings, []);
  const moderated = await f.makeListing(owner);
  await f.approve(admin, moderated.id);
  assert.equal((await f.request(`${ADMIN}/listings/${moderated.id}`, admin, 'PATCH', { action: 'remove' })).status, 200);
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS count FROM moderation WHERE action = 'remove'").get().count, 1);
});

test('persistent abuse quotas, public scrape limits and unblocked withdrawal', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const requester = await f.person();
  const admin = await f.moderator();
  await f.enroll(owner);
  await f.enroll(requester);
  const l = await f.makeListing(owner);
  await f.approve(admin, l.id);
  const created = await f.request(`${ROOT}/${l.id}/contact-requests`, requester, 'POST');
  const requestPath = `${ROOT}/contact-requests/${created.data.request.id}`;
  await f.request(requestPath, owner, 'PATCH', { decision: 'accepted' });
  const insert = f.store.db.prepare('INSERT INTO messages(id, request_id, sender_id, text, created_at) VALUES (?, ?, ?, ?, ?)');
  for (let n = 0; n < 30; n++) insert.run(randomUUID(), created.data.request.id, requester.id, 'Bonjour', new Date().toISOString());
  const limited = await f.request(requestPath + '/messages', requester, 'POST', { text: 'Encore' });
  assert.equal(limited.status, 429);
  assert.equal(limited.data.code, 'message_limit');
  assert.ok(limited.headers.get('retry-after'));
  for (let n = 0; n < 4; n++) await f.makeListing(owner, { ...DRAFT, title: `Chaise numéro ${n}` });
  assert.equal((await f.request(ROOT, owner, 'POST', DRAFT)).data.code, 'listing_limit');
  const event = f.store.db.prepare('INSERT INTO action_events(account_id, action, created_at) VALUES (?, ?, ?)');
  for (let n = 0; n < 120; n++) event.run(owner.id, 'test-quota', Date.now());
  assert.equal((await f.request(`${ROOT}/${l.id}`, owner, 'DELETE')).status, 200);
  assert.equal((await f.request(ROOT + '/participation', owner, 'PUT', { enabled: false })).status, 200);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM listings').get().count, 0);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 0);
  let scrape;
  for (let n = 0; n < 121; n++) {
    scrape = await f.request(ROOT);
    if (scrape.status === 429) break;
  }
  assert.equal(scrape.status, 429);
  assert.ok(scrape.headers.get('retry-after'));
  f.advance(300001);
  assert.equal((await f.request(ROOT)).status, 200);
  for (let n = 0; n < 10; n++) {
    assert.equal((await f.request('/api/auth/login', null, 'POST',
      { email: 'bruteforce@example.test', password: PASSWORD })).status, 401);
  }
  const locked = await f.request('/api/auth/login', null, 'POST', { email: 'bruteforce@example.test', password: PASSWORD });
  assert.equal(locked.status, 429);
  assert.equal(f.store.db.prepare('SELECT key FROM auth_attempts LIMIT 1').get().key.includes('127.0.0.1'), false);
});

test('deletion and leaving the pilot erase conversations/consented data; retention is bounded', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const requester = await f.person();
  const admin = await f.moderator();
  await f.enroll(owner);
  await f.enroll(requester);
  const l = await f.makeListing(owner);
  await f.approve(admin, l.id);
  const created = await f.request(`${ROOT}/${l.id}/contact-requests`, requester, 'POST');
  const requestPath = `${ROOT}/contact-requests/${created.data.request.id}`;
  await f.request(requestPath, owner, 'PATCH', { decision: 'accepted' });
  await f.request(requestPath + '/messages', requester, 'POST', { text: 'Bonjour' });
  await f.request(requestPath + '/donor-info', owner, 'PUT', { alias: 'Voisin', details: 'Disponible samedi.' });
  await f.request(`${ROOT}/${l.id}/report`, requester, 'POST', { reason: 'contenu' });
  assert.equal((await f.request('/api/account', requester, 'DELETE', { password: 'Incorrect-password-123!' })).status, 401);
  assert.equal((await f.request('/api/account', requester, 'DELETE', { password: PASSWORD })).status, 200);
  assert.equal((await f.request('/api/auth/me', requester)).status, 401);
  for (const table of ['contact_requests', 'messages', 'donor_info']) {
    assert.equal(f.store.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count, 0);
  }
  assert.equal(f.store.db.prepare('SELECT reporter_id FROM reports').get().reporter_id, null);
  assert.equal((await f.request(ROOT)).data.listings.length, 1);
  assert.equal((await f.request('/api/account', owner, 'DELETE', { password: PASSWORD })).status, 200);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM listings').get().count, 0);
  const retained = (await f.request(ADMIN + '/reports', admin)).data.reports;
  assert.equal(retained[0].listingId, null);
  assert.equal(retained[0].listing.title, DRAFT.title);
  f.advance(91 * 86400000);
  f.store.purge();
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 0);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM moderation').get().count, 0);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count, 0);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM action_events').get().count, 0);
});

test('requester opt-out erases consented donor data without deleting the donor or listing', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const requester = await f.person();
  const admin = await f.moderator();
  await f.enroll(owner);
  await f.enroll(requester);
  const l = await f.makeListing(owner);
  await f.approve(admin, l.id);
  const created = await f.request(`${ROOT}/${l.id}/contact-requests`, requester, 'POST');
  const requestPath = `${ROOT}/contact-requests/${created.data.request.id}`;
  await f.request(requestPath, owner, 'PATCH', { decision: 'accepted' });
  await f.request(requestPath + '/donor-info', owner, 'PUT', { alias: 'Voisin', details: 'Disponible samedi.' });
  await f.request(requestPath + '/messages', owner, 'POST', { text: 'Bonjour' });
  assert.equal((await f.request(ROOT + '/participation', requester, 'PUT', { enabled: false })).status, 200);
  assert.equal((await f.request('/api/auth/me', requester)).status, 200);
  assert.equal((await f.request(ROOT)).data.listings[0].id, l.id);
  for (const table of ['contact_requests', 'messages', 'donor_info']) {
    assert.equal(f.store.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count, 0);
  }
  assert.equal((await f.request(requestPath + '/donor-info', owner)).status, 404);
});

test('daily action limits are persistent and disabled contact/moderation routes stay closed', async t => {
  const f = await fixture(t);
  const owner = await f.person();
  const requester = await f.person();
  const admin = await f.moderator();
  await f.enroll(owner);
  await f.enroll(requester);
  const l = await f.makeListing(owner);
  await f.approve(admin, l.id);
  const events = f.store.db.prepare('INSERT INTO action_events(account_id, action, created_at) VALUES (?, ?, ?)');
  const older = Date.now() - 2 * 3600000;
  for (let n = 0; n < 20; n++) events.run(owner.id, 'listing', older);
  assert.equal((await f.request(ROOT, owner, 'POST', DRAFT)).data.code, 'rate_limit');
  for (const action of ['contact', 'report']) {
    for (let n = 0; n < 10; n++) events.run(requester.id, action, older);
  }
  assert.equal((await f.request(`${ROOT}/${l.id}/contact-requests`, requester, 'POST')).status, 429);
  assert.equal((await f.request(`${ROOT}/${l.id}/report`, requester, 'POST', { reason: 'arnaque' })).status, 429);
  const disabled = await fixture(t, { enabled: false });
  const member = await disabled.person();
  const moderator = await disabled.moderator();
  for (const [route, user, method, payload] of [
    [ROOT + '/participation', member, 'PUT', { enabled: true }],
    [ROOT + '/contact-requests', member, 'GET'],
    [`${ROOT}/${randomUUID()}/contact-requests`, member, 'POST'],
    [ADMIN + '/listings', moderator, 'GET'],
    [ADMIN + '/reports', moderator, 'GET']
  ]) {
    const response = await disabled.request(route, user, method, payload);
    assert.equal(response.status, 503);
    assert.equal(response.data.code, 'disabled');
  }
  assert.equal((await disabled.request(ADMIN + '/listings', member)).status, 403);
});

test('portable CLI runs with only copied independent files, separate persistent storage and no parent dependencies', async t => {
  const directory = fs.mkdtempSync(path.join(__dirname, 'standalone-fixture-'));
  let child;
  let running;
  t.after(async () => {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    if (running) await running.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  for (const file of ['package.json', 'server.js', 'auth.js', 'store.js', 'exchange.js', 'validation.js', 'config.js', 'mail.js', 'passerelle.js', 'create-admin.js', 'sauvegarde.js', 'preparer-restauration.js']) {
    fs.copyFileSync(path.join(__dirname, '..', file), path.join(directory, file));
  }
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const env = { ...process.env, ENTRAIDE_HOST: '127.0.0.1', ENTRAIDE_PORT: String(port),
    ENTRAIDE_DATA_DIR: 'data', ENABLE_LOCAL_EXCHANGE: 'true', ENTRAIDE_PILOT_CITY: '',
    ENTRAIDE_ALLOWED_ORIGIN: '', ENTRAIDE_PUBLIC_ORIGIN: '', ENTRAIDE_GENERATION_LIAISON_URL: '',
    ENTRAIDE_RESEND_API_KEY: '', ENTRAIDE_MAIL_FROM: '', ENTRAIDE_EMAIL_VERIFICATION_REQUIRED: 'false',
    ENTRAIDE_ADMIN_EMAIL: 'independent-admin@example.test', ENTRAIDE_ADMIN_PASSWORD: PASSWORD,
    DATABASE_URL: 'postgresql://must-never-be-used/site-data', ADMIN_EMAILS: 'site-admin@example.test' };
  const create = spawnSync(process.execPath, ['create-admin.js'], { cwd: directory, env, encoding: 'utf8', timeout: 15000 });
  assert.equal(create.status, 0, create.stderr);
  const saved = spawnSync(process.execPath, ['sauvegarde.js', path.join(directory, 'backup.sqlite')], { cwd: directory, env, encoding: 'utf8', timeout: 15000 });
  assert.equal(saved.status, 0, saved.stderr);
  const duplicate = spawnSync(process.execPath, ['create-admin.js'], { cwd: directory, env, encoding: 'utf8', timeout: 15000 });
  assert.equal(duplicate.status, 1);
  assert.equal(fs.existsSync(path.join(directory, 'node_modules')), false);
  child = spawn(process.execPath, ['server.js'], { cwd: directory, env, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Standalone CLI did not become ready')), 15000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Standalone CLI exited: ${code}`)); });
    child.stdout.on('data', data => {
      if (data.toString().includes('Entraide indépendante :')) { clearTimeout(timer); resolve(); }
    });
  });
  const base = `http://127.0.0.1:${port}`;
  const status = await fetch(base + '/api/status');
  assert.equal(status.status, 200);
  assert.equal((await status.json()).federation.status, 'not_available');
  const response = await fetch(base + '/api/auth/login', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: env.ENTRAIDE_ADMIN_EMAIL, password: PASSWORD }) });
  assert.equal(response.status, 200);
  const credentials = await response.json();
  assert.equal(credentials.user.role, 'admin');
  const register = await fetch(base + '/api/auth/register', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'external@example.test', password: PASSWORD }) });
  assert.equal(register.status, 201);
  const external = await register.json();
  const externalHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${external.token}` };
  await fetch(base + ROOT + '/participation', { method: 'PUT', headers: externalHeaders, body: JSON.stringify({ enabled: true }) });
  const ids = [];
  for (const city of ['Lyon', 'Paris']) {
    const created = await fetch(base + ROOT, { method: 'POST', headers: externalHeaders, body: JSON.stringify({ ...DRAFT, city }) });
    assert.equal(created.status, 201);
    ids.push((await created.json()).listing.id);
  }
  for (const id of ids) {
    const entries = await fetch(base + ADMIN + '/listings', { headers: { Authorization: `Bearer ${credentials.token}` } });
    const listing = (await entries.json()).listings.find(row => row.id === id);
    const approved = await fetch(`${base}${ADMIN}/listings/${id}`, { method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credentials.token}` },
      body: JSON.stringify({ action: 'approve', revision: listing.revision }) });
    assert.equal(approved.status, 200);
  }
  assert.deepEqual((await (await fetch(base + ROOT)).json()).listings.map(l => l.city).sort(), ['Lyon', 'Paris']);
  child.kill('SIGTERM');
  await once(child, 'exit');
  child = null;
  const store = openStore({ dataDir: path.join(directory, 'data') });
  running = createApplication({ config: { enabled: true, pilotCity: '' }, store });
  running.server.listen(0, '127.0.0.1');
  await once(running.server, 'listening');
  const persisted = await fetch(`http://127.0.0.1:${running.server.address().port}/api/auth/me`,
    { headers: { Authorization: `Bearer ${credentials.token}` } });
  assert.equal(persisted.status, 200);
  assert.equal((await persisted.json()).user.email, env.ENTRAIDE_ADMIN_EMAIL);
  const listings = await fetch(`http://127.0.0.1:${running.server.address().port}${ROOT}`);
  assert.equal((await listings.json()).listings.length, 2);
});
