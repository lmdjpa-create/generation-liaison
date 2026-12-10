const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { openStore } = require('../store');
const { createApplication } = require('../server');
const { browserPath, launchBrowser, pause } = require('./browser-driver');

const PASSWORD = 'Standalone-browser-password-123!';
const ROOT = '/api/local-exchange';
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('inline UI compiles without external scripts or persistent credential storage', () => {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gu)];
  assert.equal(scripts.length, 1);
  new vm.Script(scripts[0][1]);
  assert.doesNotMatch(html, /<script[^>]+src=|localStorage|sessionStorage|document\.cookie|\.innerHTML\s*=/u);
});

async function fixture(t, enabled = true, mail = null, requireVerifiedEmail = false, pilotCity = 'Lyon') {
  const store = openStore({ memory: true });
  const app = createApplication({ config: { enabled, pilotCity, publicOrigin: '', allowedOrigin: '', requireVerifiedEmail }, store, mail });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  let browser;
  t.after(async () => {
    if (browser) await browser.close();
    await app.close();
  });
  browser = await launchBrowser();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  async function open() {
    const page = await browser.page(base);
    await page.wait("document.getElementById('service-status').textContent.includes('disponible') || document.getElementById('service-status').textContent.includes('désactivé')");
    return page;
  }
  return { app, store, base, browser, open };
}

test('real browser: the interface CSP permits its script but blocks injected inline scripts', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t);
  const first = await fetch(f.base);
  const policy = first.headers.get('content-security-policy');
  const firstHtml = await first.text();
  const nonce = policy.match(/script-src 'nonce-([^']+)'/u)[1];
  assert.ok(firstHtml.includes(`<script nonce="${nonce}">`));
  assert.match(policy, /frame-ancestors 'none'/u);
  const second = await fetch(f.base);
  assert.notEqual(second.headers.get('content-security-policy'), policy);

  const page = await f.open();
  await page.evaluate(`(() => {
    const script = document.createElement('script');
    script.textContent = 'window.injectedScriptRan = true';
    document.body.append(script);
  })()`);
  assert.equal(await page.evaluate('window.injectedScriptRan === true'), false);
});

async function register(page, email, validateConsent = false) {
  await page.click('#mode-register');
  await page.fill('#auth-email', email);
  await page.fill('#auth-password', PASSWORD);
  if (validateConsent) {
    await page.click('#auth-submit');
    assert.equal(await page.evaluate("document.getElementById('register-consent').validity.valueMissing"), true);
    assert.equal(await page.evaluate("document.getElementById('signed-in').hidden"), true);
  }
  await page.check('#register-consent');
  await page.click('#auth-submit');
  await page.wait("!document.getElementById('signed-in').hidden && document.getElementById('feedback').textContent.includes('Connexion au compte indépendant réussie')");
}
async function login(page, email) {
  await page.click('#mode-login');
  await page.fill('#auth-email', email);
  await page.fill('#auth-password', PASSWORD);
  await page.click('#auth-submit');
  await page.wait("!document.getElementById('signed-in').hidden && document.getElementById('feedback').textContent.includes('Connexion au compte indépendant réussie')");
}
async function participate(page) {
  await page.check('#participation-consent');
  await page.click('#join-pilot');
  await page.wait("!document.getElementById('deposit-area').hidden && document.getElementById('feedback').textContent.includes('Participation volontaire activée')");
}
async function deposit(page, title, description = 'Objet en bon état, sans paiement.') {
  await page.fill('#listing-title', title);
  await page.fill('#listing-description', description);
  await page.fill('#listing-city', 'Lyon');
  await page.check('#listing-consent');
  await page.click('#listing-form button[type="submit"]');
  await page.wait("document.getElementById('feedback').textContent.includes('en attente de validation humaine')");
}
const control = (scope, suffix) => `${scope} ${suffix}`;

test('real browser: listing search stays usable on wide and narrow screens', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t);
  const page = await f.open();
  await page.viewport(1200, 900);
  assert.equal(await page.evaluate(`(() => {
    const search = document.getElementById('listing-search').getBoundingClientRect();
    const city = document.getElementById('city-filter').getBoundingClientRect();
    return Math.abs(search.top - city.top) < 1;
  })()`), true);
  await page.viewport(320, 900);
  assert.equal(await page.evaluate(`(() => {
    const search = document.getElementById('listing-search').getBoundingClientRect();
    const city = document.getElementById('city-filter').getBoundingClientRect();
    return city.top > search.bottom && document.documentElement.scrollWidth <= window.innerWidth;
  })()`), true);
});

test('real browser: deposit shortcut follows participation and availability', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t);
  const page = await f.open();
  assert.equal(await page.evaluate("document.getElementById('deposit-link').getAttribute('href')"), '#compte');
  await page.click('#deposit-link');
  assert.equal(await page.evaluate('location.hash'), '#compte');
  await register(page, 'deposit-shortcut@example.test');
  assert.equal(await page.evaluate("document.getElementById('deposit-link').getAttribute('href')"), '#compte');
  await participate(page);
  assert.equal(await page.evaluate("document.getElementById('deposit-link').getAttribute('href')"), '#deposit-area');
  await page.click('#deposit-link');
  assert.equal(await page.evaluate('location.hash'), '#deposit-area');
  await page.click('#logout');
  await page.wait("!document.getElementById('signed-out').hidden");
  assert.equal(await page.evaluate("document.getElementById('deposit-link').getAttribute('href')"), '#compte');

  const disabled = await fixture(t, false);
  const disabledPage = await disabled.open();
  assert.equal(await disabledPage.evaluate("document.getElementById('deposit-link').hidden"), true);
});

test('real browser: verify email before participating and recover the independent account', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const messages = [];
  const f = await fixture(t, true, { async sendCode(to, purpose, code) { messages.push({ to, purpose, code }); } }, true);
  const owner = await f.open();
  const email = 'verified-browser@example.test';
  await register(owner, email);
  assert.equal(await owner.evaluate("document.getElementById('participation-area').hidden"), true);
  assert.equal(await owner.evaluate("document.getElementById('verification-section').hidden"), false);
  assert.equal(await owner.evaluate("document.getElementById('deposit-link').getAttribute('href')"), '#compte');
  await owner.click('#send-verification');
  await owner.wait("document.getElementById('feedback').textContent.includes('prise en charge')");
  await owner.fill('#verification-code', messages[0].code);
  await owner.click('#verification-form button');
  await owner.wait("document.getElementById('account-email-status').textContent.includes('Email vérifié')");
  assert.equal(await owner.evaluate("document.getElementById('verification-section').hidden"), true);
  await participate(owner);
  const second = await f.open();
  await login(second, email);
  const recovery = await f.open();
  await recovery.wait("!document.getElementById('reset-section').hidden");
  await recovery.click('#reset-section summary');
  await recovery.fill('#reset-email', email);
  await recovery.click('#reset-request-form button');
  await recovery.wait("document.getElementById('feedback').textContent.includes('vous recevrez un code')");
  await f.app.auth.drainMail();
  assert.equal(messages[1].purpose, 'reset');
  await recovery.fill('#reset-code', messages[1].code);
  await recovery.fill('#reset-password', 'Recovered-browser-password-456!');
  await recovery.fill('#reset-password-confirm', 'Recovered-browser-password-456!');
  await recovery.click('#reset-form button');
  await recovery.wait("document.getElementById('feedback').textContent.includes('Mot de passe réinitialisé')");
  await second.click('#refresh-listings');
  await second.wait("!document.getElementById('signed-out').hidden");
  await recovery.fill('#auth-email', email);
  await recovery.fill('#auth-password', 'Recovered-browser-password-456!');
  await recovery.click('#auth-submit');
  await recovery.wait("!document.getElementById('signed-in').hidden");
  assert.equal(await recovery.evaluate("localStorage.length + sessionStorage.length"), 0);
  assert.equal(recovery.requests.some(request => request.url.includes(messages[1].code)), false);
  const legacyEmail = 'legacy-unverified@example.test';
  await f.app.auth.createAdmin(legacyEmail, PASSWORD);
  const legacyId = f.store.db.prepare('SELECT id FROM accounts WHERE email = ?').get(legacyEmail).id;
  f.store.db.prepare('INSERT INTO participation(account_id, joined_at) VALUES (?, ?)').run(legacyId, '2026-01-01');
  const legacy = await f.open();
  await login(legacy, legacyEmail);
  assert.equal(await legacy.evaluate("document.getElementById('moderation-area').hidden"), true);
  assert.equal(await legacy.evaluate("document.getElementById('participation-active').hidden"), false);
  await legacy.click('#leave-pilot');
  await legacy.wait("document.getElementById('feedback').textContent.includes('quitté le pilote')");
  assert.equal(f.store.db.prepare('SELECT account_id FROM participation WHERE account_id = ?').get(legacyId), undefined);
});

test('real browser: browse a listing city while keeping search and kind', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t, true, null, false, '');
  await f.app.auth.createAdmin('city-ui@example.test', PASSWORD);
  const owner = f.store.db.prepare('SELECT id FROM accounts WHERE email = ?').get('city-ui@example.test');
  f.store.db.prepare('INSERT INTO participation(account_id, joined_at) VALUES (?, ?)').run(owner.id, '2026-01-01');
  const insert = f.store.db.prepare(`INSERT INTO listings
    (id, owner_id, kind, title, description, city, city_key, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const lyon = randomUUID();
  insert.run(lyon, owner.id, 'troc', 'Livre local', 'Bon état', 'Lyon', 'lyon', 'published', '2026-01-01');
  insert.run(randomUUID(), owner.id, 'don', 'Livre à donner', 'Bon état', 'Lyon', 'lyon', 'published', '2026-01-01');
  insert.run(randomUUID(), owner.id, 'troc', 'Livre ailleurs', 'Bon état', 'Marseille', 'marseille', 'published', '2026-01-01');
  const page = await f.open();
  await page.viewport(320, 900);
  await page.wait("document.querySelectorAll('#listings .listing').length === 3");
  await page.fill('#listing-search', 'livre');
  await page.select('#kind-filter', 'troc');
  await page.click(`#listings [data-listing-id="${lyon}"] .listing-city-filter`);
  await page.wait("document.querySelectorAll('#listings .listing').length === 1 && document.getElementById('listings').textContent.includes('Livre local')");
  assert.equal(await page.evaluate("document.getElementById('city-filter').value"), 'Lyon');
  assert.equal(await page.evaluate("document.getElementById('listing-search').value"), 'livre');
  assert.equal(await page.evaluate("document.activeElement.id"), 'city-filter');
  assert.equal(await page.evaluate("document.querySelector('[data-kind-shortcut=troc]').getAttribute('aria-pressed')"), 'true');
  assert.equal(await page.evaluate("[...document.querySelectorAll('#listings button')].some(button => button.textContent === 'Demander un contact')"), false);
  assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
  await page.click('#clear-listing-search');
  await page.wait("document.querySelectorAll('#listings .listing').length === 3");
});

test('real browser: quick donation and barter filters combine with the search fields', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t);
  await f.app.auth.createAdmin('shortcuts-ui@example.test', PASSWORD);
  const owner = f.store.db.prepare('SELECT id FROM accounts WHERE email = ?').get('shortcuts-ui@example.test');
  f.store.db.prepare('INSERT INTO participation(account_id, joined_at) VALUES (?, ?)').run(owner.id, '2026-01-01');
  const insert = f.store.db.prepare(`INSERT INTO listings
    (id, owner_id, kind, title, description, city, city_key, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insert.run(randomUUID(), owner.id, 'don', 'Livre à donner', 'Bon état', 'Lyon', 'lyon', 'published', '2026-01-01');
  insert.run(randomUUID(), owner.id, 'troc', 'Livre à échanger', 'Bon état', 'Lyon', 'lyon', 'published', '2026-01-01');
  const page = await f.open();
  await page.viewport(320, 900);
  await page.wait("document.querySelectorAll('#listings .listing').length === 2");
  await page.fill('#listing-search', 'livre');
  await page.fill('#city-filter', 'LYON');
  await page.click('[data-kind-shortcut="troc"]');
  await page.wait("document.querySelectorAll('#listings .listing').length === 1 && document.getElementById('listings').textContent.includes('échanger')");
  assert.equal(await page.evaluate("document.getElementById('kind-filter').value"), 'troc');
  assert.equal(await page.evaluate("document.querySelector('[data-kind-shortcut=troc]').getAttribute('aria-pressed')"), 'true');
  await page.click('[data-kind-shortcut="don"]');
  await page.wait("document.querySelectorAll('#listings .listing').length === 1 && document.getElementById('listings').textContent.includes('donner')");
  assert.equal(await page.evaluate("document.getElementById('listing-search').value"), 'livre');
  assert.equal(await page.evaluate("document.getElementById('city-filter').value"), 'LYON');
  await page.click('[data-kind-shortcut=""]');
  await page.wait("document.querySelectorAll('#listings .listing').length === 2");
  await page.select('#kind-filter', 'troc');
  await page.click('#search-listings');
  await page.wait("document.querySelectorAll('#listings .listing').length === 1");
  assert.equal(await page.evaluate("document.querySelector('[data-kind-shortcut=troc]').getAttribute('aria-pressed')"), 'true');
  await page.click('#clear-listing-search');
  await page.wait("document.querySelectorAll('#listings .listing').length === 2");
  assert.equal(await page.evaluate("document.querySelector('[data-kind-shortcut=\"\"]').getAttribute('aria-pressed')"), 'true');
  assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
});

test('real browser: search covers all public listings and ignores older responses', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t);
  await f.app.auth.createAdmin('search-ui@example.test', PASSWORD);
  const owner = f.store.db.prepare('SELECT id FROM accounts WHERE email = ?').get('search-ui@example.test');
  f.store.db.prepare('INSERT INTO participation(account_id, joined_at) VALUES (?, ?)').run(owner.id, '2026-01-01');
  const insert = f.store.db.prepare(`INSERT INTO listings
    (id, owner_id, kind, title, description, city, city_key, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  f.store.transaction(() => {
    for (let index = 0; index < 205; index++) {
      insert.run(randomUUID(), owner.id, 'don', `Livre ${index}`, 'Bon état', 'Lyon', 'lyon', 'published', '2026-01-01');
    }
    insert.run(randomUUID(), owner.id, 'troc', 'Vélo ancien', 'Bon état', 'Lyon', 'lyon', 'published', '2025-01-01');
    insert.run(randomUUID(), owner.id, 'troc', 'Vélo en attente', 'Privé', 'Lyon', 'lyon', 'pending', '2025-01-01');
  });
  const page = await f.open();
  await page.wait("document.querySelectorAll('#listings .listing').length === 200");
  assert.doesNotMatch(await page.text('#listings'), /Vélo/u);
  await page.fill('#listing-search', 'velo');
  await page.fill('#city-filter', 'LYON');
  await page.evaluate("document.getElementById('kind-filter').value = 'troc'");
  await page.click('#search-listings');
  await page.wait("document.querySelectorAll('#listings .listing').length === 1 && document.getElementById('listings').textContent.includes('Vélo ancien')");
  assert.doesNotMatch(await page.text('#listings'), /Vélo en attente/u);
  assert.equal(await page.evaluate("document.getElementById('more-listings').hidden"), true);
  await page.click('#clear-listing-search');
  await page.wait("document.querySelectorAll('#listings .listing').length === 200");
  await page.fill('#listing-search', 'livre');
  await page.click('#search-listings');
  await page.wait("!document.getElementById('search-listings').disabled && !document.getElementById('more-listings').hidden");
  await page.click('#more-listings');
  await page.wait("document.querySelectorAll('#listings .listing').length === 205");
  assert.equal(await page.evaluate("document.getElementById('more-listings').hidden"), true);
  await page.click('#clear-listing-search');
  await page.wait("document.querySelectorAll('#listings .listing').length === 200");

  await page.evaluate(`(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (String(args[0]).includes('q=velo')) await new Promise(resolve => { window.releaseSearch = resolve; });
      return response;
    };
  })()`);
  await page.fill('#listing-search', 'velo');
  await page.click('#search-listings');
  await page.wait("typeof window.releaseSearch === 'function'");
  await page.click('#clear-listing-search');
  await page.wait("document.querySelectorAll('#listings .listing').length === 200");
  await page.evaluate('window.releaseSearch()');
  await page.wait("!document.getElementById('search-listings').disabled");
  assert.equal(await page.evaluate("document.querySelectorAll('#listings .listing').length"), 200);
  assert.doesNotMatch(await page.text('#listings'), /Vélo/u);
});

test('real browser: changing a password signs out all sessions and requires the new password', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t);
  const email = 'password-ui@example.test';
  const newPassword = 'New-browser-password-456!';
  const owner = await f.open();
  const second = await f.open();
  await register(owner, email);
  await login(second, email);
  await owner.click('#change-password-section summary');
  await owner.fill('#current-password', 'Incorrect-password-123!');
  await owner.fill('#new-password', newPassword);
  await owner.fill('#confirm-password', newPassword);
  await owner.click('#change-password-form button');
  await owner.wait("document.getElementById('feedback').textContent.includes('Mot de passe actuel incorrect')");
  assert.equal(await owner.evaluate("document.getElementById('signed-in').hidden"), false);
  await owner.fill('#current-password', PASSWORD);
  await owner.fill('#confirm-password', 'Another-browser-password-456!');
  await owner.click('#change-password-form button');
  await owner.wait("document.getElementById('feedback').textContent.includes('ne correspondent pas')");
  await owner.fill('#confirm-password', newPassword);
  await owner.click('#change-password-form button');
  await owner.wait("!document.getElementById('signed-out').hidden && document.getElementById('feedback').textContent.includes('Mot de passe modifié')");
  assert.equal(await owner.evaluate("document.getElementById('current-password').value"), '');
  await second.click('#refresh-listings');
  await second.wait("!document.getElementById('signed-out').hidden");
  await owner.fill('#auth-email', email);
  await owner.fill('#auth-password', PASSWORD);
  await owner.click('#auth-submit');
  await owner.wait("document.getElementById('feedback').textContent.includes('Email ou mot de passe incorrect')");
  await owner.fill('#auth-password', newPassword);
  await owner.click('#auth-submit');
  await owner.wait("!document.getElementById('signed-in').hidden");
});

test('real browser: anonymous access, free accounts, human moderation, accepted contact, consent and revocation', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t);
  const adminEmail = 'moderator-ui@example.test';
  const ownerEmail = 'owner-ui@example.test';
  const requesterEmail = 'requester-ui@example.test';
  const refusedEmail = 'refused-ui@example.test';
  await f.app.auth.createAdmin(adminEmail, PASSWORD);
  const owner = await f.open();
  const anonymous = await f.open();
  assert.equal(await anonymous.evaluate("document.querySelectorAll('.service .ad-slot').length"), 3);
  assert.equal(await anonymous.evaluate("document.querySelectorAll('.service .promotion a[href=\"https://generation-liaison.fr/\"]').length"), 3);
  assert.match(await anonymous.text('#service-social'), /En préparation.*indisponible/su);
  assert.match(await anonymous.text('#service-agenda'), /En préparation.*indisponible/su);
  assert.match(await anonymous.text('main'), /n’est pas opérationnel/u);
  assert.equal(await anonymous.evaluate("document.getElementById('moderation-area').hidden"), true);
  await register(owner, ownerEmail, true);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM participation').get().count, 0);
  assert.equal(await owner.evaluate("document.getElementById('moderation-area').hidden"), true);
  await owner.click('#join-pilot');
  assert.equal(await owner.evaluate("document.getElementById('participation-consent').validity.valueMissing"), true);
  await participate(owner);
  await owner.fill('#listing-title', 'Chaise pour le voisinage');
  await owner.fill('#listing-description', 'Contact au 06 12 34 56 78');
  await owner.fill('#listing-city', 'Lyon');
  await owner.click('#listing-form button[type="submit"]');
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM listings').get().count, 0);
  await owner.check('#listing-consent');
  await owner.click('#listing-form button[type="submit"]');
  await owner.wait("document.getElementById('feedback').classList.contains('error')");
  assert.match(await owner.text('#feedback'), /coordonnées|téléphone|adresse/u);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM listings').get().count, 0);
  await deposit(owner, 'Chaise pour le voisinage');
  const listingId = f.store.db.prepare('SELECT id FROM listings').get().id;
  const listingSelector = `#listings [data-listing-id="${listingId}"]`;
  assert.match(await owner.text(listingSelector), /En attente/u);
  await anonymous.click('#refresh-listings');
  await anonymous.wait("!document.getElementById('refresh-listings').disabled");
  assert.equal(await anonymous.evaluate("document.querySelectorAll('#listings .listing').length"), 0);
  const admin = await f.open();
  await login(admin, adminEmail);
  assert.equal(await admin.evaluate("document.getElementById('moderation-area').hidden"), false);
  const adminListing = `#admin-listings [data-listing-id="${listingId}"]`;
  await owner.click(`${listingSelector} [data-edit-listing] summary`);
  const edit = `${listingSelector} [data-form="edit-listing"]`;
  await owner.fill(`${edit} input:not([type="checkbox"])`, 'Chaise pour le voisinage corrigée');
  await owner.click(`${edit} button[type="submit"]`);
  assert.equal(await owner.evaluate(`document.querySelector(${JSON.stringify(edit + ' input[type="checkbox"]')}).validity.valueMissing`), true);
  await owner.check(`${edit} input[type="checkbox"]`);
  await owner.click(`${edit} button[type="submit"]`);
  await owner.wait("document.getElementById('feedback').textContent.includes('Annonce modifiée')");
  await admin.check(control(adminListing, 'input[type="checkbox"]'));
  await admin.clickText(adminListing, 'Approuver la publication');
  await admin.wait("document.getElementById('feedback').textContent.includes('a changé depuis votre lecture')");
  assert.equal(f.store.db.prepare('SELECT status FROM listings WHERE id = ?').get(listingId).status, 'pending');
  await admin.click('#refresh-admin');
  await admin.wait(`document.querySelector(${JSON.stringify(adminListing)}).textContent.includes('Chaise pour le voisinage corrigée')`);
  await admin.clickText(adminListing, 'Approuver la publication');
  assert.equal(f.store.db.prepare('SELECT status FROM listings WHERE id = ?').get(listingId).status, 'pending');
  await admin.check(control(adminListing, 'input[type="checkbox"]'));
  await admin.clickText(adminListing, 'Approuver la publication');
  await admin.wait("document.getElementById('feedback').textContent.includes('Annonce approuvée')");
  await anonymous.click('#refresh-listings');
  await anonymous.wait("document.querySelectorAll('#listings .listing').length === 1");
  assert.match(await anonymous.text(listingSelector), /Chaise pour le voisinage/u);
  assert.doesNotMatch(await anonymous.text('#listings'), /owner-ui@example\.test|moderator-ui@example\.test/u);
  assert.equal(await anonymous.evaluate("[...document.querySelectorAll('#listings button')].some(button => button.textContent === 'Demander un contact')"), false);
  assert.equal(await owner.evaluate("localStorage.length + sessionStorage.length"), 0);
  assert.equal(await owner.evaluate('document.cookie'), '');
  assert.equal(owner.requests.some(request => request.url.includes('/api/admin/')), false);

  const requester = await f.open();
  await register(requester, requesterEmail);
  await participate(requester);
  await requester.clickText(listingSelector, 'Demander un contact');
  await requester.wait("document.getElementById('feedback').textContent.includes('Demande envoyée')");
  const requesterId = f.store.db.prepare('SELECT id FROM accounts WHERE email = ?').get(requesterEmail).id;
  const requestId = f.store.db.prepare('SELECT id FROM contact_requests WHERE requester_id = ?').get(requesterId).id;
  const requestSelector = `#contacts [data-request-id="${requestId}"]`;
  assert.equal(await requester.evaluate("document.querySelectorAll('#contacts .conversation').length"), 0);
  assert.doesNotMatch(await requester.text(requestSelector), /Accepter|Refuser/u);
  await requester.fill('#listing-search', 'objet inexistant');
  await requester.click('#search-listings');
  await requester.wait("document.querySelectorAll('#listings .listing').length === 0");
  await requester.click('#refresh-contacts');
  await requester.wait(`document.querySelector(${JSON.stringify(requestSelector)})?.textContent.includes('Chaise pour le voisinage corrigée')`);
  await requester.click('#clear-listing-search');
  await requester.wait(`!!document.querySelector(${JSON.stringify(listingSelector)})`);
  await owner.click('#refresh-contacts');
  await owner.wait(`!!document.querySelector(${JSON.stringify(requestSelector)})`);
  await owner.clickText(requestSelector, 'Accepter');
  await owner.wait("document.getElementById('feedback').textContent.includes('Contact accepté')");
  await requester.click('#refresh-contacts');
  await requester.wait(`document.querySelector(${JSON.stringify(requestSelector)})?.textContent.includes('Ouvrir les échanges')`);
  await requester.clickText(requestSelector, 'Ouvrir les échanges');
  await requester.wait("!!document.querySelector('#contacts .conversation')");
  assert.match(await requester.text(requestSelector), /n’a partagé aucune information/u);
  assert.equal(await requester.evaluate("document.querySelectorAll('[data-form=\"share\"]').length"), 0);
  await owner.clickText(requestSelector, 'Ouvrir les échanges');
  await owner.wait("!!document.querySelector('[data-form=\"share\"]')");
  const share = control(requestSelector, '[data-form="share"]');
  assert.deepEqual(await owner.evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(share + ' input')})).filter(input => input.type !== 'checkbox').map(input => input.value)`), ['', '', '']);
  await owner.fill(control(share, 'input:not([type="tel"]):not([type="email"]):not([type="checkbox"])'), 'Voisine volontaire');
  await owner.fill(control(share, 'textarea'), 'Disponible samedi après-midi.');
  await owner.fill(control(share, 'input[type="tel"]'), '06 12 34 56 78');
  await owner.fill(control(share, 'input[type="email"]'), 'coordonnees-choisies@example.test');
  await owner.click(control(share, 'button[type="submit"]'));
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM donor_info').get().count, 0);
  await owner.check(control(share, 'input[type="checkbox"]'));
  await owner.click(control(share, 'button[type="submit"]'));
  await owner.wait("document.getElementById('feedback').textContent.includes('Informations partagées seulement')");
  assert.equal(f.store.db.prepare('SELECT phone FROM donor_info').get().phone, '06 12 34 56 78');
  await requester.clickText(requestSelector, 'Actualiser cet échange');
  await requester.wait("!!document.querySelector('[data-info=\"phone\"]')");
  assert.match(await requester.text('[data-info="email"]'), /coordonnees-choisies@example\.test/u);
  await anonymous.click('#refresh-listings');
  await anonymous.wait("!document.getElementById('refresh-listings').disabled");
  assert.doesNotMatch(await anonymous.text('#listings'), /Voisine volontaire|06 12 34 56 78|coordonnees-choisies/u);
  const messageForm = control(requestSelector, '[data-form="message"]');
  await requester.fill(control(messageForm, 'textarea'), 'Est-elle disponible samedi ?');
  await requester.click(control(messageForm, 'button[type="submit"]'));
  await requester.wait("document.getElementById('feedback').textContent.includes('Message envoyé')");
  await requester.wait("document.querySelector('.messages')?.textContent.includes('Est-elle disponible samedi')");
  assert.match(await requester.text('.messages'), /Est-elle disponible samedi/u);
  await owner.click('#refresh-contacts');
  await owner.wait(`document.querySelector(${JSON.stringify(requestSelector + ' [data-unread]')})?.textContent.includes('1 message non lu')`);
  await owner.clickText(requestSelector, 'Ouvrir les échanges');
  await owner.wait("document.querySelector('.messages')?.textContent.includes('Est-elle disponible samedi')");
  assert.match(await owner.text('.messages'), /L’autre personne/u);
  await owner.wait(`document.querySelector(${JSON.stringify(requestSelector + ' [data-unread]')}).hidden`);

  const refused = await f.open();
  await register(refused, refusedEmail);
  await participate(refused);
  await refused.clickText(listingSelector, 'Demander un contact');
  await refused.wait("document.getElementById('feedback').textContent.includes('Demande envoyée')");
  const refusedId = f.store.db.prepare('SELECT r.id FROM contact_requests r JOIN accounts a ON a.id = r.requester_id WHERE a.email = ?').get(refusedEmail).id;
  const refusedSelector = `#contacts [data-request-id="${refusedId}"]`;
  await owner.click('#refresh-contacts');
  await owner.wait(`!!document.querySelector(${JSON.stringify(refusedSelector)})`);
  await owner.clickText(refusedSelector, 'Refuser');
  await owner.wait("document.getElementById('feedback').textContent.includes('Demande refusée')");
  await refused.click('#refresh-contacts');
  await refused.wait(`document.querySelector(${JSON.stringify(refusedSelector)})?.textContent.includes('Refusée')`);
  assert.equal(await refused.evaluate("document.querySelectorAll('.conversation').length"), 0);

  await owner.clickText(requestSelector, 'Ouvrir les échanges');
  await owner.wait("!!document.querySelector('[data-form=\"share\"]')");
  await owner.clickText(requestSelector, 'Révoquer mes informations partagées');
  await owner.wait("document.getElementById('feedback').textContent.includes('Partage révoqué')");
  await requester.clickText(requestSelector, 'Actualiser cet échange');
  await requester.wait("!document.querySelector('[data-info=\"phone\"]')");
  assert.equal(await requester.evaluate("document.querySelectorAll('[data-info=\"email\"]').length"), 0);
  assert.match(await requester.text('[data-shared-info]'), /n’a partagé aucune information/u);
  await owner.fill(control(share, 'input:not([type="tel"]):not([type="email"]):not([type="checkbox"])'), 'Alias avant déconnexion');
  await owner.fill(control(share, 'textarea'), 'Détails privés révocables.');
  await owner.check(control(share, 'input[type="checkbox"]'));
  await owner.click(control(share, 'button[type="submit"]'));
  await owner.wait("document.getElementById('feedback').textContent.includes('Informations partagées seulement')");

  await requester.click('#refresh-contacts');
  await requester.wait("!document.querySelector('.conversation')");
  await requester.evaluate(`(() => {
    const original = window.fetch;
    window.holdInfo = true;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (window.holdInfo && String(args[0]).includes('/donor-info')) {
        window.infoPaused = true;
        await new Promise(resolve => { window.releaseInfo = resolve; });
      }
      return response;
    };
  })()`);
  await requester.clickText(requestSelector, 'Ouvrir les échanges');
  await requester.wait('window.infoPaused === true');
  await requester.click('#logout');
  await requester.wait("document.getElementById('signed-in').hidden && document.getElementById('feedback').textContent.includes('Déconnexion effectuée')");
  await requester.evaluate('window.holdInfo = false; window.releaseInfo()');
  await pause(150);
  assert.equal(await requester.evaluate("document.querySelectorAll('.conversation').length"), 0);
  assert.doesNotMatch(await requester.text('body'), /Alias avant déconnexion|Détails privés révocables/u);
  await login(requester, requesterEmail);
  await requester.click(control(listingSelector, 'details summary'));
  const reportForm = control(listingSelector, '[data-form="report"]');
  await requester.select(control(reportForm, 'select'), 'arnaque');
  await requester.click(control(reportForm, 'button[type="submit"]'));
  await requester.wait("document.getElementById('feedback').textContent.includes('Signalement transmis')");
  const reportId = f.store.db.prepare('SELECT id FROM reports').get().id;
  await admin.click('#refresh-admin');
  const reportSelector = `#admin-reports [data-report-id="${reportId}"]`;
  await admin.wait(`!!document.querySelector(${JSON.stringify(reportSelector)})`);
  const review = control(reportSelector, '[data-form="review"]');
  await admin.select(control(review, 'select'), 'resolve');
  await admin.click(control(review, 'button[type="submit"]'));
  assert.equal(f.store.db.prepare('SELECT status FROM reports').get().status, 'open');
  await admin.fill(control(review, 'textarea'), 'Annonce examinée ; retrait demandé.');
  await admin.click(control(review, 'button[type="submit"]'));
  await admin.wait("document.getElementById('feedback').textContent.includes('Signalement traité')");
  assert.equal(f.store.db.prepare('SELECT status FROM reports').get().status, 'resolved');
  await admin.clickText(adminListing, 'Retirer cette annonce');
  await admin.wait("document.getElementById('feedback').textContent.includes('Annonce retirée par la modération')");
  await anonymous.click('#refresh-listings');
  await anonymous.wait("document.querySelectorAll('#listings .listing').length === 0");
  await owner.click('#refresh-contacts');
  await owner.wait("document.getElementById('contacts').textContent.includes('Aucune demande')");
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM donor_info').get().count, 0);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 0);

  await deposit(owner, 'Livres à échanger');
  const ownListingId = f.store.db.prepare('SELECT id FROM listings').get().id;
  await owner.clickText(`#listings [data-listing-id="${ownListingId}"]`, 'Retirer mon annonce');
  await owner.wait("document.getElementById('feedback').textContent.includes('Annonce retirée.')");
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM listings').get().count, 0);
  await owner.click('#leave-pilot');
  await owner.wait("document.getElementById('feedback').textContent.includes('quitté le pilote')");
  assert.equal(await owner.evaluate("document.getElementById('deposit-area').hidden"), true);
  assert.equal(await owner.evaluate("document.getElementById('signed-in').hidden"), false);
  await owner.viewport(320, 900);
  assert.equal(await owner.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await owner.click('#delete-account-section summary');
  await owner.fill('#delete-password', 'Incorrect-browser-password!');
  await owner.check('#delete-consent');
  await owner.click('#delete-account-form button');
  await owner.wait("document.getElementById('feedback').classList.contains('error')");
  assert.equal(await owner.evaluate("document.getElementById('signed-in').hidden"), false);
  await owner.fill('#delete-password', PASSWORD);
  await owner.click('#delete-account-form button');
  await owner.wait("document.getElementById('feedback').textContent.includes('Compte indépendant supprimé')");
  assert.equal(await owner.evaluate("document.getElementById('signed-in').hidden"), true);
  assert.equal(f.store.db.prepare('SELECT id FROM accounts WHERE email = ?').get(ownerEmail), undefined);
  for (const page of [owner, anonymous, requester, admin, refused]) {
    assert.deepEqual(page.errors, []);
    const network = page.requests.filter(request => /^https?:/u.test(request.url));
    assert.equal(network.every(request => new URL(request.url).origin === f.base), true,
      JSON.stringify(network.filter(request => new URL(request.url).origin !== f.base)));
    assert.equal(page.requests.some(request => request.url.includes(PASSWORD)), false);
  }
});

test('real browser: disabled service, unavailable projects, connection errors and inert untrusted text', {
  skip: !browserPath, timeout: 60000
}, async t => {
  const f = await fixture(t, false);
  const page = await f.open();
  assert.equal(await page.evaluate("document.getElementById('disabled-notice').hidden"), false);
  assert.equal(await page.evaluate("document.getElementById('deposit-area').hidden"), true);
  assert.equal(await page.evaluate("document.querySelectorAll('#listings .listing').length"), 0);
  await register(page, 'disabled-ui@example.test');
  assert.equal(await page.evaluate("document.getElementById('participation-area').hidden"), true);
  assert.equal(await page.evaluate("document.getElementById('moderation-area').hidden"), true);
  assert.equal(page.requests.some(request => request.url.includes('/contact-requests') || request.url.includes('/api/admin/')), false);
  await page.click('#logout');
  await page.wait("document.getElementById('signed-in').hidden");
  await page.evaluate(`(() => {
    const original = window.fetch;
    window.fetch = (...args) => String(args[0]).startsWith('/api/local-exchange?')
      ? Promise.reject(new TypeError('Offline test')) : original(...args);
  })()`);
  await page.click('#refresh-listings');
  await page.wait("document.getElementById('feedback').classList.contains('error')");
  assert.match(await page.text('#feedback'), /Connexion au serveur impossible/u);
  assert.equal(await page.evaluate("document.getElementById('disabled-notice').hidden"), false);

  const active = await fixture(t, true);
  const unsafe = await active.open();
  await unsafe.evaluate(`(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (String(args[0]).startsWith('/api/local-exchange?')) {
        return new Response(JSON.stringify({ enabled:true, listings:[{
          id:'11111111-1111-4111-8111-111111111111',kind:'don',status:'published',own:false,city:'Lyon',
          title:'<img src=x onerror=window.uiExecuted=true>',description:'<script>window.uiExecuted=true;<\\/script>',
          email:'unexpected-private@example.test',phone:'06 98 76 54 32',owner_id:'private-account-id'
        }] }), {status:200,headers:{'Content-Type':'application/json'}});
      }
      return response;
    };
  })()`);
  await unsafe.click('#refresh-listings');
  await unsafe.wait("document.querySelectorAll('#listings .listing').length === 1");
  assert.equal(await unsafe.evaluate("window.uiExecuted === true"), false);
  assert.equal(await unsafe.evaluate("document.querySelectorAll('#listings img, #listings script').length"), 0);
  assert.match(await unsafe.text('#listings'), /<img src=x/u);
  assert.doesNotMatch(await unsafe.text('#listings'), /unexpected-private|06 98 76 54 32|private-account-id/u);
});

test('real browser: a paused contact explains unavailability and permits revoking shared information', {
  skip: !browserPath, timeout: 60000
}, async t => {
  const f = await fixture(t);
  const adminEmail = 'pause-admin@example.test';
  await f.app.auth.createAdmin(adminEmail, PASSWORD);
  const admin = f.store.db.prepare('SELECT * FROM accounts WHERE email = ?').get(adminEmail);
  const ownerId = randomUUID();
  const requesterId = randomUUID();
  const listingId = randomUUID();
  const requestId = randomUUID();
  const timestamp = new Date().toISOString();
  const insert = f.store.db.prepare(`INSERT INTO accounts(id, email, password_salt, password_hash, role, created_at)
    VALUES (?, ?, ?, ?, 'member', ?)`);
  insert.run(ownerId, 'pause-owner@example.test', admin.password_salt, admin.password_hash, timestamp);
  insert.run(requesterId, 'pause-requester@example.test', admin.password_salt, admin.password_hash, timestamp);
  for (const id of [ownerId, requesterId]) {
    f.store.db.prepare('INSERT INTO participation(account_id, joined_at) VALUES (?, ?)').run(id, timestamp);
  }
  f.store.db.prepare(`INSERT INTO listings(id, owner_id, kind, title, description, city, city_key, status, created_at)
    VALUES (?, ?, 'don', 'Chaise', 'En bon état', 'Lyon', 'lyon', 'published', ?)`).run(listingId, ownerId, timestamp);
  f.store.db.prepare(`INSERT INTO contact_requests(id, listing_id, requester_id, status, created_at, updated_at)
    VALUES (?, ?, ?, 'accepted', ?, ?)`).run(requestId, listingId, requesterId, timestamp, timestamp);
  f.store.db.prepare('INSERT INTO donor_info(request_id, alias, details, updated_at) VALUES (?, ?, ?, ?)')
    .run(requestId, 'Voisin', 'Samedi', timestamp);
  const owner = await f.open();
  const moderator = await f.open();
  await login(owner, 'pause-owner@example.test');
  await login(moderator, adminEmail);
  await moderator.click(`[data-account-id="${requesterId}"] button`);
  await moderator.wait("document.getElementById('feedback').textContent.includes('Compte indépendant suspendu')");
  await owner.click('#refresh-contacts');
  const contact = `#contacts [data-request-id="${requestId}"]`;
  await owner.wait(`document.querySelector(${JSON.stringify(contact)}).textContent.includes('temporairement indisponible')`);
  assert.doesNotMatch(await owner.text(contact), /Ouvrir les échanges/u);
  await owner.clickText(contact, 'Révoquer mes informations partagées');
  await owner.wait("document.getElementById('feedback').textContent.includes('Informations partagées révoquées')");
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS count FROM donor_info').get().count, 0);
  assert.deepEqual(owner.errors, []);
  assert.deepEqual(moderator.errors, []);
});

test('real browser: independent accounts are moderated, paginated and cleared on logout/role loss', {
  skip: !browserPath, timeout: 60000
}, async t => {
  const f = await fixture(t, false);
  const adminEmail = 'accounts-admin@example.test';
  await f.app.auth.createAdmin(adminEmail, PASSWORD);
  const administrator = f.store.db.prepare('SELECT * FROM accounts WHERE email = ?').get(adminEmail);
  const insert = f.store.db.prepare(`INSERT INTO accounts(id, email, password_salt, password_hash, role, created_at)
    VALUES (?, ?, ?, ?, 'member', ?)`);
  let memberId;
  for (let index = 0; index < 201; index++) {
    const id = randomUUID();
    if (index === 0) memberId = id;
    insert.run(id, `independent-member-${index}@example.test`, administrator.password_salt,
      administrator.password_hash, new Date().toISOString());
  }
  f.store.db.prepare('INSERT INTO participation(account_id, joined_at) VALUES (?, ?)').run(memberId, new Date().toISOString());
  const page = await f.open();
  assert.equal(page.requests.some(request => request.url.includes('/api/admin/accounts')), false);
  assert.equal(await page.evaluate("document.querySelectorAll('#admin-accounts .account').length"), 0);
  await login(page, adminEmail);
  await page.wait("document.querySelectorAll('#admin-accounts .account').length === 200");
  assert.equal(await page.evaluate("document.getElementById('moderation-area').hidden"), false);
  assert.equal(await page.evaluate("document.getElementById('exchange-moderation').hidden"), true);
  assert.match(await page.text('#accounts-area'), /Comptes de l’entraide/u);
  assert.match(await page.text('#accounts-area'), /suspension/u);
  const moderatedId = await page.evaluate("document.querySelector('#admin-accounts .account button').closest('.account').dataset.accountId");
  assert.equal(await page.evaluate("document.getElementById('more-accounts').hidden"), false);
  await page.click('#more-accounts');
  await page.wait("document.querySelectorAll('#admin-accounts .account').length === 202");
  assert.equal(await page.evaluate("document.getElementById('more-accounts').hidden"), true);
  assert.equal(page.requests.some(request => request.url.includes('/api/admin/accounts?offset=200')), true);
  assert.match(await page.text('#admin-accounts'), /independent-member-0@example\.test/u);
  assert.match(await page.text('#admin-accounts'), /Participation au pilote : active/u);
  assert.match(await page.text('#admin-accounts'), /Participation au pilote : non active/u);
  assert.match(await page.text('#admin-accounts'), /Administrateur/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#admin-accounts button').length"), 201);
  assert.equal(await page.evaluate(`document.querySelector('[data-account-id="${administrator.id}"] button') === null`), true);
  assert.equal((await page.text('#admin-accounts')).includes(administrator.password_hash), false);
  assert.equal((await page.text('#admin-accounts')).includes(administrator.password_salt), false);
  await page.evaluate(`(() => {
    const original = window.fetch;
    window.restoreSearchFetch = () => { window.fetch = original; };
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (String(args[0]).startsWith('/api/admin/accounts?')) {
        window.oldAccountsPaused = true;
        await new Promise(resolve => { window.releaseOldAccounts = resolve; });
      }
      return response;
    };
  })()`);
  await page.click('#refresh-accounts');
  await page.wait('window.oldAccountsPaused === true');
  await page.fill('#account-search', 'INDEPENDENT-MEMBER-0@EXAMPLE.TEST');
  await page.click('#account-search-form button');
  await page.wait("document.querySelectorAll('#admin-accounts .account').length === 1 && document.getElementById('admin-accounts').textContent.includes('independent-member-0@example.test')");
  await page.evaluate('window.restoreSearchFetch(); window.releaseOldAccounts()');
  await pause(150);
  assert.equal(await page.evaluate("document.querySelectorAll('#admin-accounts .account').length"), 1);
  assert.equal(page.requests.some(request => request.url.includes('INDEPENDENT-MEMBER-0')), false);
  await page.fill('#account-search', '');
  await page.click('#account-search-form button');
  await page.wait("document.querySelectorAll('#admin-accounts .account').length === 200");
  await page.evaluate('window.confirm = () => true');
  await page.click(`[data-account-id="${moderatedId}"] button`);
  await page.wait(`document.getElementById('feedback').textContent.includes('Compte indépendant suspendu') && document.querySelector('[data-account-id="${moderatedId}"]')?.textContent.includes('Compte suspendu')`);
  await page.click(`[data-account-id="${moderatedId}"] button`);
  await page.wait(`document.getElementById('feedback').textContent.includes('Compte indépendant réactivé') && document.querySelector('[data-account-id="${moderatedId}"]')?.textContent.includes('Compte actif')`);
  await page.evaluate(`(() => {
    const original = window.fetch;
    window.holdAccounts = true;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (window.holdAccounts && String(args[0]).startsWith('/api/admin/accounts')) {
        window.accountsPaused = true;
        await new Promise(resolve => { window.releaseAccounts = resolve; });
      }
      return response;
    };
  })()`);
  await page.click('#refresh-accounts');
  await page.wait('window.accountsPaused === true');
  await page.click('#logout');
  await page.wait("document.getElementById('signed-in').hidden && document.getElementById('feedback').textContent.includes('Déconnexion effectuée')");
  assert.equal(await page.evaluate("document.querySelectorAll('#admin-accounts .account').length"), 0);
  await page.evaluate('window.holdAccounts = false; window.releaseAccounts()');
  await pause(150);
  assert.equal(await page.evaluate("document.querySelectorAll('#admin-accounts .account').length"), 0);
  assert.equal(await page.text('#accounts-summary'), '');
  assert.doesNotMatch(await page.text('body'), /independent-member-\d+@example\.test/u);
  const beforeMember = page.requests.filter(request => request.url.includes('/api/admin/accounts')).length;
  await login(page, 'independent-member-0@example.test');
  assert.equal(await page.evaluate("document.getElementById('moderation-area').hidden"), true);
  assert.equal(page.requests.filter(request => request.url.includes('/api/admin/accounts')).length, beforeMember);
  assert.equal(await page.evaluate("document.querySelectorAll('#admin-accounts .account').length"), 0);
  await page.click('#logout');
  await page.wait("document.getElementById('feedback').textContent.includes('Déconnexion effectuée')");
  await login(page, adminEmail);
  await page.wait("document.querySelectorAll('#admin-accounts .account').length === 200");
  f.store.db.prepare("UPDATE accounts SET role = 'member' WHERE id = ?").run(administrator.id);
  await page.click('#refresh-accounts');
  await page.wait("document.getElementById('feedback').classList.contains('error')");
  assert.equal(await page.evaluate("document.getElementById('moderation-area').hidden"), true);
  assert.equal(await page.evaluate("document.querySelectorAll('#admin-accounts .account').length"), 0);
  assert.doesNotMatch(await page.text('body'), /independent-member-\d+@example\.test/u);
  assert.deepEqual(page.errors, []);
});
