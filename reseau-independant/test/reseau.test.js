'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { createApplication } = require('../serveur');
const { browserPath, launchBrowser } = require('../../entraide-independante/test/browser-driver');

async function setup(options = {}) {
  const app = createApplication({ memory: true, ...options });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  async function request(route, { method = 'GET', token, data, originHeader = origin } = {}) {
    const response = await fetch(origin + route, {
      method, headers: { ...(method !== 'GET' ? { Origin: originHeader, 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(method !== 'GET' ? { body: JSON.stringify(data || {}) } : {})
    });
    return { status: response.status, body: await response.json() };
  }
  return { ...app, origin, request };
}

test('local data survives closing and reopening the database', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-store-'));
  try {
    const filename = path.join(directory, 'store.js');
    fs.copyFileSync(path.join(__dirname, '..', 'store.js'), filename);
    const { openStore } = require(filename);
    const store = openStore();
    store.db.prepare("INSERT INTO accounts(id,email,password_salt,password_hash,created_at) VALUES (?,?,?,?,?)")
      .run('test-id', 'membre@example.test', 'salt', 'hash', '2026-01-01T00:00:00.000Z');
    store.db.prepare('INSERT INTO service_drafts(account_id,kind,title,city,description,revision,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run('test-id', 'offer', 'Jardinage', 'Lyon', 'Aide fictive', 'test-revision', '2026-01-01T00:00:00.000Z');
    store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'pending',?)")
      .run('video-id', 'test-id', 'Camille', 'Lyon', 'Vidéo', '2026-01-01T00:00:00.000Z');
    store.db.prepare('INSERT INTO post_videos(post_id,content_type,content) VALUES (?,?,?)')
      .run('video-id', 'video/webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    store.close();
    const reopened = openStore();
    try {
      assert.equal(reopened.db.prepare('SELECT email FROM accounts WHERE id=?').get('test-id').email, 'membre@example.test');
      assert.equal(reopened.db.prepare('SELECT title FROM service_drafts WHERE account_id=?').get('test-id').title, 'Jardinage');
      assert.deepEqual(Buffer.from(reopened.db.prepare('SELECT content FROM post_videos WHERE post_id=?').get('video-id').content), Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    }
    finally { reopened.close(); }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('existing posts remain available after adding publication categories', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-migration-'));
  try {
    const filename = path.join(directory, 'store.js');
    fs.copyFileSync(path.join(__dirname, '..', 'store.js'), filename);
    const data = path.join(directory, 'data');
    fs.mkdirSync(data);
    const old = new DatabaseSync(path.join(data, 'reseau.sqlite'));
    old.exec(`CREATE TABLE posts (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, alias TEXT NOT NULL,
      city TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
      INSERT INTO posts VALUES ('old','owner','Camille','Lyon','Bonjour','published','2026-01-01');`);
    old.close();
    const store = require(filename).openStore();
    try {
      const post = store.db.prepare("SELECT text,type FROM posts WHERE id='old'").get();
      assert.equal(post.text, 'Bonjour');
      assert.equal(post.type, 'local');
    } finally { store.close(); }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('example videos support browser range requests', async () => {
  const app = await setup();
  try {
    const response = await fetch(`${app.origin}/media/exemple-1.webm`, { headers: { Range: 'bytes=0-31' } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-type'), 'video/webm');
    assert.match(response.headers.get('content-range'), /^bytes 0-31\/\d+$/);
    assert.equal((await response.arrayBuffer()).byteLength, 32);
    const suffix = await fetch(`${app.origin}/media/exemple-1.webm`, { headers: { Range: 'bytes=-20' } });
    assert.equal(suffix.status, 206);
    assert.equal((await suffix.arrayBuffer()).byteLength, 20);
    const invalid = await fetch(`${app.origin}/media/exemple-1.webm`, { headers: { Range: 'bytes=9999999-' } });
    assert.equal(invalid.status, 416);
    assert.match(invalid.headers.get('content-range'), /^bytes \*\/\d+$/);
  } finally { await app.close(); }
});

test('health reports database availability without exposing details', async () => {
  const app = await setup();
  const originalError = console.error;
  const messages = [];
  try {
    assert.deepEqual(await app.request('/health'), { status: 200, body: { status: 'ok' } });
    console.error = (...args) => messages.push(args);
    app.store.db.exec('DROP TABLE settings');
    assert.deepEqual(await app.request('/health'), { status: 503, body: { status: 'unavailable' } });
    assert.equal(messages.length, 1);
    assert.equal(messages[0][0], 'Erreur interne du réseau local.');
    assert.doesNotMatch(JSON.stringify(messages), /settings/);
  } finally {
    console.error = originalError;
    await app.close();
  }
});

test('unexpected errors do not expose private details in responses or logs', async () => {
  const app = await setup();
  const originalError = console.error;
  const messages = [];
  try {
    console.error = (...args) => messages.push(args);
    app.store.db.prepare("INSERT INTO accounts(id,email,password_salt,password_hash,created_at) VALUES (?,?,?,?,?)")
      .run('owner', 'membre@example.test', 'salt', 'hash', '2026-01-01');
    app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'published',?)")
      .run('post', 'owner', 'Camille', 'Lyon', 'Essai', '2026-01-01');
    app.store.db.function('reseau_search_key', value => { throw Object.assign(new Error(`données privées fictives ${value}`), { code: 'TEST_STORAGE' }); });
    const result = await app.request('/api/posts?q=essai');
    assert.equal(result.status, 500);
    assert.doesNotMatch(JSON.stringify(result.body), /données privées fictives/);
    assert.equal(messages.length, 1);
    assert.equal(messages[0][0], 'Erreur interne du réseau local.');
    assert.doesNotMatch(JSON.stringify(messages), /données privées fictives/);
    assert.equal(typeof messages[0][1], 'string');
  } finally {
    console.error = originalError;
    await app.close();
  }
});

test('videos stay private until moderation and disappear when removed', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const member = (await signup('member@example.test')).body.token;
    const other = (await signup('other@example.test')).body.token;
    const admin = (await signup('admin@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const content = fs.readFileSync(path.join(__dirname, '..', 'media', 'exemple-1.webm'));
    const metadata = encodeURIComponent(JSON.stringify({ alias: 'Camille', city: 'Lyon', text: 'Une vidéo locale', type: 'local' }));
    const upload = (token, bytes, type = 'video/webm', origin = app.origin) => fetch(`${app.origin}/api/videos`, {
      method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${token}`, 'Content-Type': type, 'X-Post-Metadata': metadata }, body: bytes
    });
    assert.equal((await upload(member, content, 'video/webm', 'https://exemple.test')).status, 403);
    assert.equal((await upload(member, Buffer.from('not a video'))).status, 400);
    assert.equal((await upload(member, content, 'text/html')).status, 415);
    assert.equal((await upload(member, Buffer.alloc(20 * 1024 * 1024 + 1))).status, 413);
    const response = await upload(member, content);
    assert.equal(response.status, 201);
    const { id } = await response.json();
    const media = `${app.origin}/api/posts/${id}/video`;
    assert.equal((await fetch(media)).status, 401);
    assert.equal((await fetch(media, { headers: { Authorization: `Bearer ${other}` } })).status, 403);
    const ownerPreview = await fetch(media, { headers: { Authorization: `Bearer ${member}` } });
    assert.deepEqual(Buffer.from(await ownerPreview.arrayBuffer()), content);
    const preview = await fetch(media, { headers: { Authorization: `Bearer ${admin}` } });
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), content);
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
    assert.equal((await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    assert.equal((await app.request('/api/posts')).body.posts[0].has_video, 1);
    const range = await fetch(media, { headers: { Range: 'bytes=0-31' } });
    assert.equal(range.status, 206);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), content.subarray(0, 32));
    assert.equal((await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'remove' } })).status, 200);
    assert.equal((await fetch(media)).status, 404);
    assert.equal((await fetch(media, { headers: { Authorization: `Bearer ${member}` } })).status, 404);
  } finally { await app.close(); }
});

test('search covers published posts beyond the latest feed and respects filters', async () => {
  const app = await setup();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'membre@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('membre@example.test').id;
    const insert = app.store.db.prepare('INSERT INTO posts(id,owner_id,alias,city,text,type,status,created_at) VALUES (?,?,?,?,?,?,?,?)');
    insert.run('old', owner, 'Élodie', 'Marseille', 'Échange de livres', 'local', 'published', '2020-01-01');
    for (let i = 0; i < 105; i++) insert.run(`new-${i}`, owner, 'Camille', 'Lyon', 'Bonjour', 'professionnel', 'published', '2026-01-01');
    insert.run('pending', owner, 'Élodie', 'Marseille', 'Secret', 'local', 'pending', '2027-01-01');
    insert.run('removed', owner, 'Élodie', 'Marseille', 'Retiré', 'local', 'removed', '2027-01-01');
    const firstPage = (await app.request('/api/posts')).body;
    assert.equal(firstPage.posts.length, 100);
    assert.ok(firstPage.nextCursor);
    const secondPage = (await app.request(`/api/posts?before=${firstPage.nextCursor}`)).body;
    assert.equal(secondPage.posts.length, 6);
    assert.equal(secondPage.nextCursor, null);
    assert.equal(new Set([...firstPage.posts, ...secondPage.posts].map(post => post.id)).size, 106);
    assert.ok(secondPage.posts.some(post => post.id === 'old'));
    for (const q of ['elodie', 'MARSEILLE', 'echange']) {
      const results = (await app.request(`/api/posts?q=${encodeURIComponent(q)}`)).body.posts;
      assert.deepEqual(results.map(post => post.id), ['old']);
    }
    assert.equal((await app.request('/api/posts?q=elodie&type=professionnel')).body.posts.length, 0);
    assert.equal((await app.request('/api/posts?q=elodie&type=local')).body.posts.length, 1);
    assert.equal((await app.request('/api/posts?q=secret')).body.posts.length, 0);
    assert.equal((await app.request('/api/posts?q=bonjour')).body.posts.length, 100);
    const filteredPage = (await app.request('/api/posts?q=bonjour&type=professionnel')).body;
    assert.equal((await app.request(`/api/posts?q=bonjour&type=professionnel&before=${filteredPage.nextCursor}`)).body.posts.length, 5);
    assert.equal((await app.request('/api/posts?before=missing')).status, 409);
    assert.equal((await app.request('/api/posts?before=old&before=old')).status, 400);
    assert.equal((await app.request('/api/posts?q=x&q=y')).status, 400);
    assert.equal((await app.request(`/api/posts?q=${'x'.repeat(101)}`)).status, 400);
    assert.equal((await app.request('/api/posts?q=%00')).status, 400);
    insert.run('accent', owner, 'Camille', 'Saint-Étienne', 'Bonjour Marseille', 'local', 'published', '2026-01-02');
    assert.deepEqual((await app.request('/api/posts?city=SAINT-ETIENNE&type=local')).body.posts.map(post => post.id), ['accent']);
    assert.deepEqual((await app.request('/api/posts?city=marseille&type=local')).body.posts.map(post => post.id), ['old']);
    assert.equal((await app.request('/api/posts?city=marseille&q=bonjour')).body.posts.length, 0);
    assert.equal((await app.request('/api/posts?city=saint')).body.posts.length, 0);
    const cityPage = (await app.request('/api/posts?city=lyon&type=professionnel')).body;
    assert.equal(cityPage.posts.length, 100);
    assert.equal((await app.request(`/api/posts?city=lyon&type=professionnel&before=${cityPage.nextCursor}`)).body.posts.length, 5);
    assert.equal((await app.request('/api/posts?city=lyon&city=paris')).status, 400);
    assert.equal((await app.request(`/api/posts?city=${'x'.repeat(81)}`)).status, 400);
    assert.equal((await app.request('/api/posts?city=%00')).status, 400);
  } finally { await app.close(); }
});

test('service drafts stay private and use conflict-safe revisions', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const alice = (await signup('alice@example.test')).body.token;
    const bob = (await signup('bob@example.test')).body.token;
    const draft = { kind: 'offer', title: 'Jardinage', city: 'Lyon', description: 'Aide fictive', revision: null };
    assert.equal((await app.request('/api/service-draft')).status, 401);
    assert.equal((await app.request('/api/service-draft', { method: 'PUT', token: alice, data: draft, originHeader: 'https://exemple.test' })).status, 403);
    assert.equal((await app.request('/api/service-draft', { token: alice })).body.draft, null);
    const created = await app.request('/api/service-draft', { method: 'PUT', token: alice, data: draft });
    assert.equal(created.status, 200);
    const first = created.body.revision;
    assert.equal((await app.request('/api/service-draft', { token: bob })).body.draft, null);
    assert.equal((await app.request('/api/service-draft', { token: alice })).body.draft.title, 'Jardinage');
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
    assert.equal((await app.request('/api/service-draft', { method: 'PUT', token: alice, data: draft })).status, 409);
    assert.equal((await app.request('/api/service-draft', { method: 'DELETE', token: bob, data: { revision: first } })).status, 409);
    assert.equal((await app.request('/api/service-draft', { method: 'PUT', token: alice, data: { ...draft, revision: first, description: 'mail@example.test' } })).status, 400);
    const updated = await app.request('/api/service-draft', { method: 'PUT', token: alice, data: { ...draft, revision: first, title: 'Courses' } });
    assert.equal(updated.status, 200);
    assert.notEqual(updated.body.revision, first);
    assert.equal((await app.request('/api/service-draft', { method: 'DELETE', token: alice, data: { revision: first } })).status, 409);
    assert.equal((await app.request('/api/service-draft', { method: 'DELETE', token: alice, data: { revision: updated.body.revision } })).status, 200);
    const recreated = await app.request('/api/service-draft', { method: 'PUT', token: alice, data: draft });
    assert.notEqual(recreated.body.revision, first);
    assert.equal((await app.request('/api/service-draft', { method: 'DELETE', token: alice, data: { revision: first } })).status, 409);
  } finally { await app.close(); }
});

test('neighbour services preview stays local and does not publish an announcement', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    for (const width of [320, 800, 1440]) {
      await page.viewport(width, 800);
      assert.equal(await page.evaluate(`(() => {
        const account = document.querySelector('#account-details > summary').getBoundingClientRect();
        const search = document.querySelector('#search-nav').getBoundingClientRect();
        return account.top === search.top && account.right <= search.left && search.right <= innerWidth;
      })()`), true);
    }
    await page.viewport(320, 800);
    assert.match(await page.text('#events-nav'), /Agenda près de chez vous/);
    await page.click('a[href="#services-voisins"]');
    await page.wait("location.hash === '#services-voisins'");
    await page.click('#services-voisins summary');
    await page.select('#service-kind', 'request');
    await page.fill('#service-title', '<img src=x onerror=alert(1)>');
    await page.fill('#service-city', 'Lyon');
    await page.fill('#service-description', 'Aide fictive au jardin');
    await page.click('#service-preview-form button[type=submit]');
    assert.equal(await page.text('#service-preview-kind'), 'Service recherché');
    assert.equal(await page.text('#service-preview-title'), '<img src=x onerror=alert(1)>');
    assert.equal(await page.evaluate("document.querySelector('#service-preview-result img')"), null);
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), false);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    assert.equal(page.requests.filter(item => item.method !== 'GET').length, 0);
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM posts').get().total, 0);
    await page.click('#service-preview-clear');
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('service-title').value"), '');
    await page.fill('#service-title', '   ');
    await page.fill('#service-city', 'Lyon');
    await page.fill('#service-description', 'Essai');
    await page.click('#service-preview-form button[type=submit]');
    assert.match(await page.text('#service-preview-feedback'), /Renseignez/);
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), true);
    await page.evaluate('location.reload()');
    await page.wait("document.readyState === 'complete' && document.getElementById('service-title').value === ''");
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), true);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('a service draft can be saved, reloaded and deleted after reconnecting', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'brouillon@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#services-voisins summary');
    assert.equal(await page.evaluate("document.getElementById('service-draft-save').disabled"), true);
    await page.click('#service-draft-load');
    await page.wait("!document.getElementById('service-draft-save').disabled");
    await page.fill('#service-title', 'Jardinage');
    await page.fill('#service-city', 'Lyon');
    await page.fill('#service-description', 'Aide fictive');
    await page.click('#service-draft-save');
    await page.wait("document.getElementById('service-draft-status').textContent.includes('Brouillon privé enregistré')");
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
    await page.evaluate(`window.originalFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await window.originalFetch(...args);
        if (args[0] === '/api/service-draft' && (!args[1] || !args[1].method || args[1].method === 'GET')) {
          window.draftCaptured = true;
          await new Promise(resolve => { window.releaseDraft = resolve; });
        }
        return response;
      }`);
    await page.click('#service-draft-load');
    await page.wait('window.draftCaptured === true');
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    await page.evaluate("window.fetch = window.originalFetch; window.releaseDraft(); new Promise(resolve => setTimeout(resolve, 100))");
    assert.equal(await page.evaluate("document.getElementById('service-title').value"), '');
    assert.equal(await page.evaluate("document.getElementById('service-draft-controls').hidden"), true);
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#service-draft-load');
    await page.wait("document.getElementById('service-title').value === 'Jardinage'");
    assert.equal(await page.evaluate("document.getElementById('service-description').value"), 'Aide fictive');
    await page.click('#service-draft-delete');
    await page.wait("document.getElementById('service-draft-status').textContent.includes('supprimé')");
    assert.equal(await page.evaluate("document.getElementById('service-title').value"), '');
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM service_drafts').get().total, 0);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('local city filter combines with search and resets when leaving the local feed', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'membre@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('membre@example.test').id;
    const insert = app.store.db.prepare('INSERT INTO posts(id,owner_id,alias,city,text,type,status,created_at) VALUES (?,?,?,?,?,?,?,?)');
    insert.run('lyon', owner, 'Camille', 'Lyon', 'Livres à partager', 'local', 'published', '2026-01-01');
    insert.run('saint', owner, 'Lou', 'Saint-Étienne', 'Livres à partager', 'local', 'published', '2026-01-02');
    insert.run('pro', owner, 'Alex', 'Lyon', 'Livres professionnels', 'professionnel', 'published', '2026-01-03');
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.viewport(320, 800);
    await page.wait("document.querySelectorAll('#feed .post').length === 3");
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .post-city-button').length"), 2);
    await page.fill('#feed-query', 'Livres');
    await page.click('#feed-search button[type=submit]');
    await page.wait("document.querySelectorAll('#feed .post').length === 3");
    await page.click('.post-city-button');
    await page.wait("document.querySelectorAll('#feed .post').length === 1 && document.querySelector('#feed .post strong').textContent.includes('Saint-Étienne')");
    assert.match(await page.text('#feed-scope'), /vie locale.*Saint-Étienne.*Livres/);
    assert.equal(await page.text('#feed-count'), '1 publication affichée.');
    assert.equal(await page.evaluate("document.querySelector('[data-filter=local]').getAttribute('aria-pressed')"), 'true');
    assert.equal(await page.evaluate("document.getElementById('local-city').value"), 'Saint-Étienne');
    assert.equal(await page.evaluate("document.getElementById('feed-query').value"), 'Livres');
    assert.equal(await page.evaluate("document.activeElement.id"), 'local-city');
    await page.click('#clear-search');
    await page.wait("document.querySelectorAll('#feed .post').length === 1");
    await page.click('#clear-city');
    await page.wait("document.querySelectorAll('#feed .post').length === 2");
    await page.click('[data-filter="local"]');
    await page.wait("document.querySelectorAll('#feed .post').length === 2");
    await page.fill('#local-city', 'saint-etienne');
    await page.click('#local-city-form button[type=submit]');
    await page.wait("document.querySelectorAll('#feed .post').length === 1 && document.querySelector('#feed .post strong').textContent.includes('Saint-Étienne')");
    assert.equal(await page.text('#city-status'), 'Commune : saint-etienne');
    await page.fill('#feed-query', 'inexistant');
    await page.click('#feed-search button[type=submit]');
    await page.wait("document.querySelector('.empty-feed strong')?.textContent === 'Aucun résultat pour cette recherche'");
    assert.equal(await page.text('#feed-count'), '0 publications affichées.');
    await page.click('#reset-feed');
    await page.wait("document.querySelectorAll('#feed .post').length === 3");
    assert.equal(await page.text('#feed-scope'), 'Fil : toutes les publications');
    assert.equal(await page.evaluate("document.getElementById('reset-feed').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('feed-query').value"), '');
    await page.click('[data-filter="local"]');
    await page.fill('#local-city', 'saint-etienne');
    await page.click('#local-city-form button[type=submit]');
    await page.wait("document.querySelectorAll('#feed .post').length === 1");
    await page.click('#clear-search');
    await page.wait("document.querySelectorAll('#feed .post').length === 1");
    await page.click('#clear-city');
    await page.wait("document.querySelectorAll('#feed .post').length === 2");
    assert.equal(await page.text('#city-status'), 'Toutes les communes');
    await page.fill('#local-city', 'Lyon');
    await page.click('#local-city-form button[type=submit]');
    await page.wait("document.querySelectorAll('#feed .post').length === 1 && document.querySelector('#feed .post strong').textContent.includes('Lyon')");
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await page.click('[data-filter="professionnel"]');
    await page.wait("document.querySelectorAll('#feed .post').length === 1 && document.querySelector('#feed .post-category').textContent === 'Professionnels'");
    assert.equal(await page.evaluate("document.getElementById('local-city-form').hidden"), true);
    await page.click('[data-filter="local"]');
    await page.wait("document.querySelectorAll('#feed .post').length === 2");
    assert.equal(await page.evaluate("document.getElementById('local-city').value"), '');
  } finally {
    await browser.close();
    await app.close();
  }
});

test('feed sharing opens the account and preserves an existing draft', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.viewport(320, 800);
    await page.click('[data-filter="professionnel"]');
    await page.click('#share-feed');
    assert.equal(await page.evaluate("document.getElementById('account-details').open && document.activeElement.id === 'email'"), true);
    assert.equal(await page.evaluate("document.getElementById('post-type').value"), 'professionnel');
    await page.fill('#email', 'partage@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    const wouldWarnBeforeLeaving = `(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })()`;
    assert.equal(await page.evaluate(wouldWarnBeforeLeaving), false);
    await page.fill('#message', 'Texte en cours');
    assert.equal(await page.evaluate(wouldWarnBeforeLeaving), true);
    await page.click('[data-filter="local"]');
    await page.click('#share-feed');
    assert.equal(await page.evaluate("document.getElementById('post-type').value"), 'professionnel');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Texte en cours');
    assert.equal(await page.evaluate("document.activeElement.id"), 'alias');
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.fill('#message', '<img src=x>');
    await page.evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['test'], 'exemple.webm', { type: 'video/webm' }));
      const input = document.getElementById('video-file');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.click('#post-preview');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), false);
    assert.equal(await page.evaluate("document.querySelector('#post-preview-result img')"), null);
    assert.match(await page.text('#post-preview-result'), /Professionnels/);
    assert.match(await page.text('#post-preview-result'), /exemple\.webm/);
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM posts').get().count, 0);
    await page.fill('#message', 'Texte modifié');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), true);
    await page.click('#post-preview');
    await page.evaluate("window.originalConfirm = window.confirm; window.confirm = message => { window.logoutWarning = message; return false; }");
    const logoutCount = page.requests.filter(request => request.url.endsWith('/api/logout')).length;
    await page.click('#logout');
    assert.match(await page.evaluate('window.logoutWarning'), /saisies non envoyées seront effacées/);
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Texte modifié');
    assert.equal(await page.evaluate("document.getElementById('signed-in').hidden"), false);
    assert.equal(page.requests.filter(request => request.url.endsWith('/api/logout')).length, logoutCount);
    await page.evaluate('window.confirm = window.originalConfirm');
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), true);
    assert.equal(await page.text('#post-preview-text'), '');
    assert.equal(await page.evaluate("document.getElementById('message').value"), '');
    assert.equal(await page.evaluate("document.getElementById('alias').value"), '');
    assert.equal(await page.evaluate("document.getElementById('city').value"), '');
    assert.equal(await page.evaluate("document.getElementById('video-file').files.length"), 0);
    assert.equal(await page.evaluate(wouldWarnBeforeLeaving), false);
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
  } finally { await browser.close(); await app.close(); }
});

test('an expired session clears the unsent post before another account signs in', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'autre@example.test', password: 'mot-de-passe-valide' } });
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'premier@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.fill('#message', 'Texte non envoyé');
    await page.click('#post-preview');
    app.store.db.exec('DELETE FROM sessions');
    await page.click('#my-posts summary');
    await page.wait("document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate("document.getElementById('message').value"), '');
    assert.equal(await page.text('#post-preview-text'), '');
    await page.fill('#email', 'autre@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate("document.getElementById('alias').value"), '');
    assert.equal(await page.evaluate("document.getElementById('city').value"), '');
    assert.equal(await page.evaluate("document.getElementById('message').value"), '');
  } finally { await browser.close(); await app.close(); }
});

test('post submission prevents duplicates and keeps edits made during the request', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'auteur@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.fill('#message', 'Première nouvelle');
    await page.evaluate(`window.originalFetch = window.fetch;
      window.fetch = async (...args) => {
        if (args[0] === '/api/posts' && args[1]?.method === 'POST') {
          window.postWaiting = true;
          await new Promise(resolve => { window.releasePost = resolve; });
        }
        return window.originalFetch(...args);
      }`);
    await page.click('#post-form button[type=submit]');
    await page.wait('window.postWaiting === true');
    assert.equal(await page.evaluate("document.querySelector('#post-form button[type=submit]').disabled"), true);
    await page.evaluate("document.getElementById('post-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
    await page.fill('#message', 'Nouvelle modification');
    await page.evaluate('window.releasePost()');
    await page.wait("document.getElementById('post-status').textContent.includes('modération')");
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Nouvelle modification');
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM posts').get().count, 1);
    assert.equal(app.store.db.prepare('SELECT text FROM posts').get().text, 'Première nouvelle');
    await page.evaluate('window.fetch = window.originalFetch');
    await page.fill('#message', 'contact@example.test');
    await page.click('#post-form button[type=submit]');
    await page.wait("document.getElementById('post-status').textContent.includes('coordonnées')");
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'contact@example.test');
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM posts').get().count, 1);
  } finally { await browser.close(); await app.close(); }
});

test('local feed guides visitors to a moderated local publication', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'membre@example.test', password: 'mot-de-passe-valide' } });
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.viewport(320, 800);
    assert.equal(await page.evaluate("document.getElementById('local-intro').hidden"), true);
    await page.click('[data-filter="local"]');
    await page.wait("document.querySelector('.empty-feed strong')?.textContent === 'Pas encore de nouvelles locales'");
    assert.equal(await page.evaluate("document.getElementById('local-intro').hidden"), false);
    assert.equal(await page.evaluate("document.querySelector('[data-filter=local]').getAttribute('aria-pressed')"), 'true');
    await page.click('#share-local');
    assert.equal(await page.evaluate("document.getElementById('account-details').open && document.activeElement.id === 'email'"), true);
    await page.fill('#email', 'membre@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.select('#post-type', 'professionnel');
    await page.fill('#message', 'Bonjour voisins');
    await page.click('#share-local');
    assert.equal(await page.evaluate("document.getElementById('post-type').value"), 'local');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Bonjour voisins');
    assert.equal(await page.evaluate("document.activeElement.id"), 'alias');
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.click('#post-form button[type=submit]');
    await page.wait("document.getElementById('status').textContent.includes('modération')");
    const post = app.store.db.prepare('SELECT type, status, text FROM posts').get();
    assert.equal(post.type, 'local');
    assert.equal(post.status, 'pending');
    assert.equal(post.text, 'Bonjour voisins');
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await page.click('[data-filter="professionnel"]');
    assert.equal(await page.evaluate("document.getElementById('local-intro').hidden"), true);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('my publications are private to the author and paginate across moderation states', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const author = (await signup('auteur@example.test')).body.token;
    const other = (await signup('autre@example.test')).body.token;
    const admin = (await signup('admin@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const data = { alias: 'Camille', city: 'Lyon', text: 'Nouvelle locale', type: 'local' };
    const own = (await app.request('/api/posts', { method: 'POST', token: author, data })).body.id;
    const theirs = (await app.request('/api/posts', { method: 'POST', token: other, data: { ...data, text: 'Autre compte' } })).body.id;
    assert.equal((await app.request('/api/my-posts')).status, 401);
    assert.deepEqual((await app.request('/api/my-posts', { token: author })).body.posts.map(post => post.id), [own]);
    assert.equal((await app.request(`/api/my-posts?before=${theirs}`, { token: author })).status, 409);
    assert.equal((await app.request('/api/my-posts', { token: author })).body.posts[0].status, 'pending');
    assert.equal((await app.request('/api/my-posts?status=published', { token: author })).body.posts.length, 0);
    assert.equal((await app.request('/api/my-posts?status=pending&status=removed', { token: author })).status, 400);
    await app.request(`/api/admin/posts/${own}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    assert.equal((await app.request('/api/my-posts', { token: author })).body.posts[0].status, 'published');
    assert.equal((await app.request('/api/my-posts?status=published', { token: author })).body.posts[0].id, own);
    await app.request(`/api/admin/posts/${own}`, { method: 'POST', token: admin, data: { action: 'remove' } });
    assert.equal((await app.request('/api/my-posts', { token: author })).body.posts[0].status, 'removed');
    assert.equal((await app.request(`/api/my-posts?status=published&before=${own}`, { token: author })).status, 409);
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('auteur@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'pending',?)");
    for (let i = 0; i < 21; i++) insert.run(`mine-${i}`, owner, 'Camille', 'Lyon', 'Nouvelle', '2027-01-01');
    const first = (await app.request('/api/my-posts', { token: author })).body;
    const second = (await app.request(`/api/my-posts?before=${first.nextCursor}`, { token: author })).body;
    assert.equal(first.posts.length, 20);
    assert.equal(second.posts.length, 2);
    assert.equal(new Set([...first.posts, ...second.posts].map(post => post.id)).size, 22);
    const pending = (await app.request('/api/my-posts?status=pending', { token: author })).body;
    const pendingNext = (await app.request(`/api/my-posts?status=pending&before=${pending.nextCursor}`, { token: author })).body;
    assert.equal(pending.posts.length, 20);
    assert.equal(pendingNext.posts.length, 1);
  } finally { await app.close(); }
});

test('only the author can withdraw pending or published posts', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const author = (await signup('auteur@example.test')).body.token;
    const other = (await signup('autre@example.test')).body.token;
    const admin = (await signup('admin@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const data = { alias: 'Camille', city: 'Lyon', text: 'Nouvelle locale', type: 'local' };
    const pending = (await app.request('/api/posts', { method: 'POST', token: author, data })).body.id;
    const route = id => `/api/my-posts/${id}/withdraw`;
    assert.equal((await app.request(route(pending), { method: 'POST' })).status, 401);
    assert.equal((await app.request(route(pending), { method: 'POST', token: other })).status, 404);
    assert.equal((await app.request(route(pending), { method: 'POST', token: author, data: { extra: true } })).status, 400);
    assert.equal((await app.request(route(pending), { method: 'POST', token: author })).body.status, 'removed');
    assert.equal((await app.request(route(pending), { method: 'POST', token: author })).status, 409);
    assert.equal((await app.request(`/api/admin/posts/${pending}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 409);
    const published = (await app.request('/api/events', { method: 'POST', token: author, data: {
      alias: 'Camille', city: 'Lyon', title: 'Rencontre', date: '2027-03-12', description: 'Un moment convivial.'
    } })).body.id;
    await app.request(`/api/admin/posts/${published}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    assert.equal((await app.request('/api/events')).body.posts.length, 1);
    assert.equal((await app.request(route(published), { method: 'POST', token: author })).status, 200);
    assert.equal((await app.request('/api/events')).body.posts.length, 0);
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
  } finally { await app.close(); }
});

test('members can follow and withdraw their publication and logout clears the list', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const author = (await app.request('/api/register', { method: 'POST', data: { email: 'auteur@example.test', password: 'mot-de-passe-valide' } })).body.token;
    const admin = (await app.request('/api/register', { method: 'POST', data: { email: 'admin@example.test', password: 'mot-de-passe-valide' } })).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const id = (await app.request('/api/events', { method: 'POST', token: author, data: {
      alias: 'Camille', city: 'Lyon', title: 'Rencontre', date: '2027-03-12', description: 'Un moment convivial.'
    } })).body.id;
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'auteur@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#my-posts summary');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('En attente de validation')");
    assert.match(await page.text('#my-posts-list'), /Événement/);
    assert.doesNotMatch(await page.text('#my-posts-list'), /Reprendre ce texte/);
    await page.select('#my-posts-filter', 'published');
    await page.wait("document.getElementById('my-posts-status').textContent.includes('Aucune publication dans cet état')");
    assert.equal(await page.text('#my-posts-list'), '');
    await page.select('#my-posts-filter', 'pending');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('En attente de validation')");
    await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    await page.select('#my-posts-filter', 'published');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Publiée')");
    await page.clickText('#my-posts-list', 'Retirer ma publication');
    await page.wait("document.getElementById('my-posts-status').textContent.includes('Aucune publication dans cet état')");
    await page.select('#my-posts-filter', 'removed');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Retirée')");
    assert.equal(await page.evaluate("document.querySelector('#my-posts-list button')"), null);
    assert.equal((await app.request('/api/events')).body.posts.length, 0);
    await page.evaluate(`window.originalFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await window.originalFetch(...args);
        if (args[0].startsWith('/api/my-posts')) {
          window.ownPostsWaiting = true;
          await new Promise(resolve => { window.releaseOwnPosts = resolve; });
        }
        return response;
      }`);
    await page.click('#my-posts-refresh');
    await page.wait('window.ownPostsWaiting === true');
    await page.evaluate('window.confirmCalled = false; window.confirm = () => { window.confirmCalled = true; return false; }');
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate('window.confirmCalled'), false);
    await page.evaluate('window.releaseOwnPosts()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#my-posts-list'), '');
  } finally { await browser.close(); await app.close(); }
});

test('event announcements require authentication and moderation before publication', async () => {
  const app = await setup();
  try {
    const data = { alias: 'Camille', city: 'Lyon', title: 'Rencontre de quartier', date: '2027-03-12', time: '14:30', description: 'Un moment convivial.' };
    assert.equal((await app.request('/api/events', { method: 'POST', data })).status, 401);
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const member = (await signup('evenement@example.test')).body.token;
    const admin = (await signup('admin-evenement@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-evenement@example.test');
    assert.equal((await app.request('/api/events', { method: 'POST', token: member, data: { ...data, date: '2027-02-29' } })).status, 400);
    assert.equal((await app.request('/api/events', { method: 'POST', token: member, data: { ...data, time: '24:00' } })).status, 400);
    const created = await app.request('/api/events', { method: 'POST', token: member, data });
    assert.equal(created.status, 201);
    assert.equal(created.body.status, 'pending');
    assert.deepEqual((await app.request('/api/events')).body.posts, []);
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
    const pending = (await app.request('/api/admin/posts', { token: admin })).body.posts.find(post => post.id === created.body.id);
    assert.match(pending.text, /Rencontre de quartier/);
    assert.match(pending.text, /2027-03-12 à 14:30/);
    assert.equal((await app.request(`/api/admin/posts/${created.body.id}`, { method: 'POST', token: member, data: { action: 'publish' } })).status, 403);
    assert.equal((await app.request(`/api/admin/posts/${created.body.id}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    assert.equal((await app.request('/api/events')).body.posts[0].id, created.body.id);
    assert.match((await app.request('/api/events')).body.posts[0].text, /14:30/);
    assert.equal((await app.request('/api/posts')).body.posts[0].id, created.body.id);
    assert.equal((await app.request(`/api/admin/posts/${created.body.id}`, { method: 'POST', token: admin, data: { action: 'remove' } })).status, 200);
    assert.deepEqual((await app.request('/api/events')).body.posts, []);
    const { time, ...withoutTime } = data;
    assert.equal((await app.request('/api/events', { method: 'POST', token: member, data: withoutTime })).status, 201);
  } finally { await app.close(); }
});

test('event announcements respect required email verification', async () => {
  const app = await setup({ mail: { sendCode: async () => {} }, requireVerifiedEmail: true });
  try {
    const token = (await app.request('/api/register', { method: 'POST', data: { email: 'membre@example.test', password: 'mot-de-passe-valide' } })).body.token;
    const response = await app.request('/api/events', { method: 'POST', token, data: {
      alias: 'Camille', city: 'Lyon', title: 'Rencontre', date: '2027-03-12', description: 'Un moment convivial.'
    } });
    assert.equal(response.status, 403);
    assert.equal(response.body.code, 'email_verification_required');
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM event_announcements').get().count, 0);
  } finally { await app.close(); }
});

test('event announcements paginate without repeating published entries', async () => {
  const app = await setup();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'membre@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('membre@example.test').id;
    const post = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'published',?)");
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (let i = 0; i < 101; i++) {
      const id = `event-${String(i).padStart(3, '0')}`;
      post.run(id, owner, 'Camille', 'Lyon', 'Rencontre', '2027-01-01');
      event.run(id, '2027-03-12');
    }
    post.run('event-evry', owner, 'Camille', 'Évry', 'Rencontre', '2027-01-01');
    event.run('event-evry', '2027-03-12');
    const first = (await app.request('/api/events?city=LYON')).body;
    const second = (await app.request(`/api/events?city=lyon&before=${first.nextCursor}`)).body;
    assert.equal(first.posts.length, 100);
    assert.equal(second.posts.length, 1);
    assert.equal(second.nextCursor, null);
    assert.equal(new Set([...first.posts, ...second.posts].map(item => item.id)).size, 101);
    assert.equal((await app.request('/api/events?city=evry')).body.posts[0].id, 'event-evry');
    assert.equal((await app.request('/api/events?city=ly')).body.posts.length, 0);
    assert.equal((await app.request('/api/events?city=Lyon&city=Paris')).status, 400);
  } finally { await app.close(); }
});

test('members can submit an event from the events card', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`${app.origin}/#event-submit`, "document.readyState === 'complete'");
    assert.equal(await page.evaluate("document.getElementById('event-submit').open"), true);
    assert.equal(await page.evaluate("document.getElementById('event-form').hidden"), true);
    await page.click('#event-account-link');
    assert.equal(await page.evaluate("document.getElementById('account-details').open"), true);
    await page.fill('#email', 'organisateur@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('event-form').hidden");
    await page.fill('#event-alias', 'Camille');
    await page.fill('#event-title', 'Rencontre de quartier');
    assert.equal(await page.evaluate(`(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })()`), true);
    await page.fill('#event-city', 'Lyon');
    await page.evaluate("document.getElementById('event-date').value = '2027-03-12'");
    await page.evaluate("document.getElementById('event-time').value = '14:30'");
    await page.fill('#event-description', '<img src=x>');
    await page.click('#event-preview');
    assert.equal(await page.evaluate("document.getElementById('event-preview-result').hidden"), false);
    assert.equal(await page.evaluate("document.querySelector('#event-preview-result img')"), null);
    assert.equal(app.store.db.prepare("SELECT count(*) AS count FROM event_announcements").get().count, 0);
    await page.fill('#event-description', 'Un moment convivial.');
    assert.equal(await page.evaluate("document.getElementById('event-preview-result').hidden"), true);
    await page.click('#event-preview');
    assert.match(await page.text('#event-preview-result'), /Rencontre de quartier/);
    assert.match(await page.text('#event-preview-result'), /2027-03-12 à 14:30/);
    await page.evaluate(`window.originalFetch = window.fetch;
      window.fetch = async (...args) => {
        if (args[0] === '/api/events' && args[1]?.method === 'POST') {
          window.eventWaiting = true;
          await new Promise(resolve => { window.releaseEvent = resolve; });
        }
        return window.originalFetch(...args);
      }`);
    await page.click('#event-form button[type=submit]');
    await page.wait('window.eventWaiting === true');
    assert.equal(await page.evaluate("document.querySelector('#event-form button[type=submit]').disabled"), true);
    await page.evaluate("document.getElementById('event-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
    await page.fill('#event-description', 'Modification en cours.');
    await page.evaluate('window.releaseEvent()');
    await page.wait("document.getElementById('event-status').textContent.includes('modération')");
    assert.match(await page.text('#event-status'), /nouvelle saisie est conservée/);
    assert.equal(await page.evaluate("document.getElementById('event-description').value"), 'Modification en cours.');
    assert.equal(await page.evaluate("document.getElementById('event-preview-result').hidden"), true);
    assert.equal(app.store.db.prepare("SELECT count(*) AS count FROM event_announcements").get().count, 1);
    assert.match(app.store.db.prepare('SELECT text FROM posts').get().text, /Un moment convivial/);
    await page.evaluate('window.fetch = window.originalFetch');
    await page.fill('#event-description', 'contact@example.test');
    await page.click('#event-form button[type=submit]');
    await page.wait("document.getElementById('event-status').textContent.includes('coordonnées')");
    assert.equal(await page.evaluate("document.getElementById('event-description').value"), 'contact@example.test');
    assert.equal(app.store.db.prepare("SELECT count(*) AS count FROM event_announcements").get().count, 1);
    assert.equal((await app.request('/api/events')).body.posts.length, 0);
    const admin = (await app.request('/api/register', { method: 'POST', data: { email: 'admin@example.test', password: 'mot-de-passe-valide' } })).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const id = app.store.db.prepare('SELECT post_id FROM event_announcements').get().post_id;
    await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    await page.click('#logout');
    await page.wait("document.getElementById('event-form').hidden");
    await page.click('#events-card-link');
    await page.wait("location.pathname === '/evenements' && document.querySelector('#announcements-list .post')");
    assert.match(await page.text('#announcements-list'), /Rencontre de quartier/);
    assert.match(await page.text('#announcements-list'), /14:30/);
    await page.fill('#announcements-city', 'Marseille');
    await page.click('#announcements-filter button[type=submit]');
    await page.wait("document.getElementById('announcements-status').textContent.includes('Aucune annonce validée pour Marseille')");
    assert.equal(await page.evaluate("document.querySelectorAll('#announcements-list .post').length"), 0);
    await page.fill('#announcements-city', 'LYON');
    await page.click('#announcements-filter button[type=submit]');
    await page.wait("document.getElementById('announcements-status').textContent.includes('Annonces pour LYON')");
    assert.match(await page.text('#announcements-list'), /Rencontre de quartier/);
    await page.click('#announcements-clear');
    await page.wait("document.getElementById('announcements-city').value === '' && document.querySelector('#announcements-list .post')");
  } finally { await browser.close(); await app.close(); }
});

test('events card opens a dedicated agenda page with a direct fallback', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const response = await fetch(app.origin);
    assert.match(response.headers.get('content-security-policy'), /frame-src https:\/\/lmdjpa-create\.github\.io\/generation-liaison\//);
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.viewport(320, 800);
    assert.equal(await page.evaluate("document.querySelector('iframe')"), null);
    assert.equal(await page.text('#events-title'), 'SORTIR PRÈS DE CHEZ VOUS');
    assert.equal(await page.evaluate("document.querySelector('#events-card-nav').getAttribute('href')"), '#events');
    assert.equal(await page.evaluate("document.querySelector('#events-nav').getAttribute('href')"), '/evenements');
    assert.equal(page.requests.some(item => item.url.startsWith('https://lmdjpa-create.github.io/')), false);
    await page.click('#events-card-link');
    await page.wait("location.pathname === '/evenements' && !!document.querySelector('#events-content iframe')");
    assert.equal(await page.text('#events-title'), 'Agenda près de chez vous');
    assert.equal(await page.evaluate("document.querySelector('#events-content iframe').src"), 'https://lmdjpa-create.github.io/generation-liaison/');
    assert.equal(await page.evaluate("document.querySelector('#events-content iframe').title"), 'Page d’accueil de l’Agenda près de chez vous');
    assert.equal(await page.evaluate("document.querySelector('#events-content iframe').getAttribute('sandbox').includes('allow-top-navigation')"), false);
    assert.equal(await page.evaluate("document.querySelector('#events a[target=_blank]').rel"), 'noopener noreferrer');
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await page.click('#events-close');
    assert.equal(await page.evaluate("document.querySelector('#events-content iframe')"), null);
    assert.equal(await page.evaluate("document.activeElement.id"), 'events-open');
    await page.click('#events-open');
    assert.equal(await page.evaluate("document.querySelectorAll('#events-content iframe').length"), 1);
    await page.click('header a[href="/"]');
    await page.wait("location.pathname === '/' && !!document.getElementById('events-card-link')");
  } finally {
    await browser.close();
    await app.close();
  }
});

test('homepage interleaves example videos and paginated published posts', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'membre@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('membre@example.test').id;
    const insert = app.store.db.prepare('INSERT INTO posts(id,owner_id,alias,city,text,type,status,created_at) VALUES (?,?,?,?,?,?,?,?)');
    for (let i = 0; i < 102; i++) insert.run(`post-${i}`, owner, 'Camille', 'Lyon', `Annonce ${i}`, i === 0 ? 'professionnel' : 'local', 'published', '2026-01-01');
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.wait("document.querySelectorAll('#feed .post').length === 100");
    assert.equal(await page.text('#feed-count'), '100 publications affichées · D’autres publications sont disponibles.');
    await page.viewport(1440, 900);
    assert.equal(await page.evaluate("document.getElementById('account-details').open"), false);
    assert.equal(await page.evaluate("document.querySelector('.navigation > h2')"), null);
    assert.equal(await page.evaluate("document.getElementById('email').checkVisibility()"), false);
    assert.equal(await page.evaluate("Math.abs(document.querySelector('.feed-panel').getBoundingClientRect().right - document.querySelector('.layout').getBoundingClientRect().right) < 1"), true);
    assert.equal(await page.evaluate("document.querySelectorAll('#feed-first .post').length"), 2);
    assert.equal(await page.evaluate("document.querySelectorAll('#feed-rest .post').length"), 98);
    assert.equal(await page.evaluate("document.querySelector('#feed-first').nextElementSibling.id"), 'video-formats');
    assert.equal(await page.evaluate("document.querySelectorAll('#video-reel video').length"), 3);
    assert.equal(await page.evaluate("document.querySelector('#feed').firstElementChild.className"), 'ad');
    assert.deepEqual(await page.evaluate(`(() => {
      let posts = 0; const positions = [];
      document.querySelectorAll('#feed .post, #feed .ad').forEach(element => {
        if (element.classList.contains('post')) posts++; else positions.push(posts);
      });
      return positions;
    })()`), [0, 10, 20, 30, 40, 50, 60, 70, 80, 90]);
    assert.equal(await page.evaluate("document.getElementById('load-more').hidden"), false);
    await page.click('#load-more');
    await page.wait("document.querySelectorAll('#feed .post').length === 102");
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .ad').length"), 11);
    assert.equal(await page.evaluate("document.querySelector('#feed-rest .post:nth-last-child(2)').previousElementSibling.className"), 'ad');
    assert.equal(await page.evaluate("document.getElementById('load-more').hidden"), true);
    await page.click('.back-to-feed');
    await page.wait("location.hash === '#feed-title' && document.activeElement.id === 'feed-title'");
    assert.equal(await page.evaluate("document.getElementById('feed-title').getBoundingClientRect().top < 100"), true);
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .post').length"), 102);
    await page.click('[data-filter="professionnel"]');
    await page.wait("document.querySelectorAll('#feed .post').length === 1");
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .ad').length"), 1);
    assert.equal(await page.evaluate("document.getElementById('video-formats').hidden"), false);
    await page.viewport(320, 800);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await page.click('#account-details summary');
    assert.equal(await page.evaluate("document.getElementById('account-details').open && document.getElementById('email').checkVisibility()"), true);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await page.click('#account-details summary');
    assert.equal(await page.evaluate("document.getElementById('account-details').open"), false);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('separate accounts, approval, reports and session expiry', async () => {
  let time = Date.now();
  const app = await setup({ now: () => time });
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const member = (await signup('membre@example.test')).body.token;
    const admin = (await signup('admin@example.test')).body.token;
    assert.ok(member && admin && member !== admin);
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    assert.equal((await app.request('/api/admin/posts', { token: member })).status, 403);
    assert.equal((await app.request('/api/admin/posts')).status, 401);
    assert.equal((await app.request('/api/posts', { method: 'POST', token: member, originHeader: 'https://exemple.test',
      data: { alias: 'A', city: 'Lyon', text: 'Bonjour' } })).status, 403);
    assert.equal((await app.request('/api/posts', { method: 'POST', token: member,
      data: { alias: 'A', city: 'Lyon', text: '<img src=x>' } })).status, 400);
    const created = await app.request('/api/posts', { method: 'POST', token: member,
      data: { alias: 'Camille', city: 'Lyon', text: 'Une promenade ensemble' } });
    assert.equal(created.status, 201);
    const id = created.body.id;
    assert.deepEqual((await app.request('/api/posts')).body.posts, []);
    assert.equal((await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: member, data: { action: 'publish' } })).status, 403);
    assert.equal((await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    assert.equal((await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 409);
    const feed = (await app.request('/api/posts')).body.posts;
    assert.equal(feed.length, 1);
    assert.equal(feed[0].text, 'Une promenade ensemble');
    assert.deepEqual(Object.keys(feed[0]).sort(), ['alias', 'city', 'created_at', 'has_video', 'id', 'text', 'type']);
    assert.equal(feed[0].type, 'local');
    assert.equal((await app.request('/api/posts?type=professionnel')).body.posts.length, 0);
    const professional = await app.request('/api/posts', { method: 'POST', token: member,
      data: { alias: 'Camille', city: 'Lyon', text: 'Projet associatif', type: 'professionnel' } });
    assert.equal(professional.status, 201);
    assert.equal((await app.request(`/api/admin/posts/${professional.body.id}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    assert.equal((await app.request('/api/posts?type=professionnel')).body.posts[0].text, 'Projet associatif');
    assert.equal((await app.request('/api/posts?type=local')).body.posts.length, 1);
    assert.equal((await app.request('/api/posts?type=local&type=professionnel')).status, 400);
    assert.equal((await app.request('/api/posts', { method: 'POST', token: member,
      data: { alias: 'A', city: 'Lyon', text: 'Bonjour', type: 'video' } })).status, 400);
    assert.equal((await app.request(`/api/posts/${id}/report`, { method: 'POST', token: member, data: { reason: 'À vérifier' } })).status, 201);
    assert.equal((await app.request(`/api/posts/${id}/report`, { method: 'POST', token: member, data: { reason: 'À vérifier' } })).status, 409);
    const reports = (await app.request('/api/admin/posts', { token: admin })).body.reports;
    assert.equal(reports.length, 1);
    assert.equal((await app.request(`/api/admin/reports/${reports[0].id}`, { method: 'POST', token: admin })).status, 200);
    assert.equal((await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'remove' } })).status, 200);
    assert.equal((await app.request('/api/posts')).body.posts.length, 1);
    time += 8 * 86400000;
    assert.equal((await app.request('/api/me', { token: admin })).status, 401);
    assert.equal((await app.request('/api/admin/posts', { token: admin })).status, 401);
  } finally { await app.close(); }
});

test('email verification and password recovery work only with a configured sender', { timeout: 30000 }, async () => {
  assert.throws(() => createApplication({ memory: true, requireVerifiedEmail: true }), /service d’envoi valide/);
  const local = await setup();
  try {
    assert.deepEqual((await local.request('/api/status')).body, { emailAvailable: false, verificationRequired: false });
    assert.equal((await local.request('/api/password/request', { method: 'POST', data: { email: 'membre@example.test' } })).status, 503);
  } finally { await local.close(); }

  let time = Date.now();
  const messages = [];
  let sentReset;
  const resetSent = new Promise(resolve => { sentReset = resolve; });
  const app = await setup({ now: () => time, requireVerifiedEmail: true,
    mail: { async sendCode(to, purpose, code) {
      messages.push({ to, purpose, code });
      if (purpose === 'reset') sentReset();
    } } });
  try {
    const email = 'membre@example.test';
    const password = 'mot-de-passe-valide';
    const signup = await app.request('/api/register', { method: 'POST', data: { email, password } });
    const token = signup.body.token;
    assert.equal(signup.body.user.emailVerified, false);
    const post = () => app.request('/api/posts', { method: 'POST', token, data: { alias: 'A', city: 'Lyon', text: 'Bonjour' } });
    assert.equal((await post()).body.code, 'email_verification_required');
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run(email);
    assert.equal((await app.request('/api/admin/posts', { token })).body.code, 'email_verification_required');
    const unknown = await app.request('/api/password/request', { method: 'POST', data: { email: 'absent@example.test' } });
    const unverified = await app.request('/api/password/request', { method: 'POST', data: { email } });
    assert.deepEqual(unknown.body, unverified.body);
    assert.equal(messages.length, 0);
    assert.equal((await app.request('/api/email/send', { method: 'POST', token, data: {} })).status, 200);
    const first = messages[0];
    assert.equal(first.to, email);
    assert.equal(first.purpose, 'verify');
    assert.notEqual(app.store.db.prepare('SELECT code_hash FROM email_challenges').get().code_hash, first.code);
    time += 15 * 60000 + 1;
    assert.equal((await app.request('/api/email/verify', { method: 'POST', token, data: { code: first.code } })).body.code, 'invalid_code');
    assert.equal((await app.request('/api/email/send', { method: 'POST', token, data: {} })).status, 200);
    const verification = { code: messages[1].code };
    assert.equal((await app.request('/api/email/verify', { method: 'POST', token, data: verification })).body.emailVerified, true);
    assert.equal((await app.request('/api/email/verify', { method: 'POST', token, data: verification })).body.code, 'invalid_code');
    assert.equal((await post()).status, 201);
    assert.equal((await app.request('/api/admin/posts', { token })).status, 200);
    time += 3600001;
    assert.deepEqual((await app.request('/api/password/request', { method: 'POST', data: { email } })).body, unknown.body);
    await resetSent;
    const reset = { email, code: messages[2].code, newPassword: 'nouveau-mot-de-passe' };
    assert.equal(messages[2].purpose, 'reset');
    assert.equal((await app.request('/api/password/reset', { method: 'POST', data: reset })).status, 200);
    assert.equal((await app.request('/api/password/reset', { method: 'POST', data: reset })).body.code, 'invalid_code');
    assert.equal((await app.request('/api/me', { token })).status, 401);
    assert.equal((await app.request('/api/login', { method: 'POST', data: { email, password } })).status, 401);
    assert.equal((await app.request('/api/login', { method: 'POST', data: { email, password: reset.newPassword } })).status, 200);
  } finally { await app.close(); }
});

test('password change requires the current password and revokes every session', async () => {
  const app = await setup();
  try {
    const email = 'password@example.test';
    const password = 'mot-de-passe-valide';
    const nextPassword = 'nouveau-mot-de-passe';
    const member = (await app.request('/api/register', { method: 'POST', data: { email, password } })).body.token;
    const second = (await app.request('/api/login', { method: 'POST', data: { email, password } })).body.token;
    const change = data => app.request('/api/account/password', { method: 'POST', token: member, data });
    assert.equal((await app.request('/api/account/password', { method: 'POST', data: { currentPassword: password, newPassword: nextPassword } })).status, 401);
    const wrong = await change({ currentPassword: 'mot-de-passe-incorrect', newPassword: nextPassword });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.code, 'invalid_credentials');
    assert.equal((await app.request('/api/me', { token: member })).status, 200);
    assert.equal((await app.request('/api/me', { token: second })).status, 200);
    assert.equal((await change({ currentPassword: password, newPassword: nextPassword })).status, 200);
    assert.equal((await app.request('/api/me', { token: member })).status, 401);
    assert.equal((await app.request('/api/me', { token: second })).status, 401);
    assert.equal((await app.request('/api/login', { method: 'POST', data: { email, password } })).status, 401);
    assert.equal((await app.request('/api/login', { method: 'POST', data: { email, password: nextPassword } })).status, 200);
  } finally { await app.close(); }
});

test('email verification and recovery interface with a simulated sender', { skip: !browserPath, timeout: 60000 }, async () => {
  const messages = [];
  let resetSent;
  const resetDelivery = new Promise(resolve => { resetSent = resolve; });
  const app = await setup({ requireVerifiedEmail: true, mail: { async sendCode(to, purpose, code) {
    messages.push({ to, purpose, code });
    if (purpose === 'reset') resetSent();
  } } });
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'navigateur@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate("document.getElementById('post-form').hidden"), true);
    await page.click('[data-filter="local"]');
    await page.click('#share-local');
    assert.equal(await page.evaluate("document.getElementById('verify-email').open && document.activeElement.id === 'send-verification'"), true);
    await page.click('#send-verification');
    await page.wait("document.getElementById('status').textContent.includes('Code envoyé')");
    await page.fill('#verification-code', messages[0].code);
    await page.click('#verification-form button');
    await page.wait("!document.getElementById('post-form').hidden");
    await page.click('#logout');
    await page.wait("!document.getElementById('recovery').hidden");
    await page.click('#recovery summary');
    await page.viewport(320, 800);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await page.fill('#recovery-email', 'navigateur@example.test');
    await page.click('#recovery-request-form button');
    await page.wait("document.getElementById('status').textContent.includes('Si un compte vérifié')");
    await resetDelivery;
    await page.fill('#recovery-code', messages[1].code);
    await page.fill('#recovery-password', 'nouveau-mot-de-passe');
    await page.fill('#recovery-confirm', 'nouveau-mot-de-passe');
    await page.click('#recovery-reset-form button');
    await page.wait("document.getElementById('status').textContent.includes('Mot de passe réinitialisé')");
    await page.fill('#password', 'nouveau-mot-de-passe');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
  } finally {
    await browser.close();
    await app.close();
  }
});

test('password change in the interface keeps the session after an incorrect password', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'changement@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#password-change summary');
    await page.viewport(320, 800);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await page.fill('#current-password', 'mot-de-passe-incorrect');
    await page.fill('#new-password', 'nouveau-mot-de-passe');
    await page.fill('#confirm-password', 'autre-mot-de-passe');
    await page.click('#password-change-form button');
    await page.wait("document.getElementById('status').textContent.includes('ne correspondent pas')");
    assert.equal(await page.evaluate("document.getElementById('signed-in').hidden"), false);
    await page.fill('#confirm-password', 'nouveau-mot-de-passe');
    await page.click('#password-change-form button');
    await page.wait("document.getElementById('status').textContent.includes('actuel incorrect')");
    assert.equal(await page.evaluate("document.getElementById('signed-in').hidden"), false);
    await page.fill('#current-password', 'mot-de-passe-valide');
    await page.click('#password-change-form button');
    await page.wait("!document.getElementById('signed-out').hidden && document.getElementById('status').textContent.includes('Mot de passe modifié')");
    await page.fill('#password', 'nouveau-mot-de-passe');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    app.store.db.prepare('DELETE FROM sessions').run();
    await page.click('#password-change summary');
    await page.fill('#current-password', 'nouveau-mot-de-passe');
    await page.fill('#new-password', 'troisieme-mot-de-passe');
    await page.fill('#confirm-password', 'troisieme-mot-de-passe');
    await page.click('#password-change-form button');
    await page.wait("!document.getElementById('signed-out').hidden && document.getElementById('status').textContent.includes('Session expirée')");
  } finally {
    await browser.close();
    await app.close();
  }
});

test('member and administrator use the local interface', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const member = await browser.page(app.origin, "document.readyState === 'complete'");
    await member.click('#account-details summary');
    await member.fill('#email', 'membre@example.test');
    await member.fill('#password', 'mot-de-passe-valide');
    await member.click('#register');
    await member.wait("!document.getElementById('signed-in').hidden");
    await member.viewport(1440, 900);
    assert.equal(await member.evaluate("Math.abs(document.querySelector('.feed-panel').getBoundingClientRect().right - document.querySelector('.layout').getBoundingClientRect().right) < 1"), true);
    await member.fill('#alias', 'Camille');
    await member.fill('#city', 'Lyon');
    await member.fill('#message', 'Bonjour le quartier');
    await member.click('#account-details summary');
    assert.equal(await member.evaluate("document.getElementById('message').checkVisibility()"), false);
    await member.click('#account-details summary');
    assert.equal(await member.evaluate("document.getElementById('message').value"), 'Bonjour le quartier');
    await member.evaluate(`(async () => {
      const content = await (await fetch('/media/exemple-1.webm')).blob();
      const files = new DataTransfer();
      files.items.add(new File([content], 'exemple.webm', { type: 'video/webm' }));
      document.getElementById('video-file').files = files.files;
    })()`);
    await member.select('#post-type', 'professionnel');
    await member.click('#post-form button[type=submit]');
    await member.wait("document.getElementById('status').textContent.includes('modération')");
    assert.equal(await member.evaluate("document.getElementById('feed').textContent.includes('Bonjour le quartier')"), false);
    await member.evaluate(`window.revokedVideos = []; window.originalRevoke = URL.revokeObjectURL;
      URL.revokeObjectURL = url => { window.revokedVideos.push(url); window.originalRevoke(url); }`);
    await member.click('#my-posts summary');
    await member.wait("document.getElementById('my-posts-list').textContent.includes('En attente de validation')");
    await member.clickText('#my-posts-list', 'Voir ma vidéo');
    await member.wait("document.querySelector('#my-posts-list video')?.readyState >= 2");
    const firstVideoUrl = await member.evaluate("document.querySelector('#my-posts-list video').src");
    await member.click('#my-posts-refresh');
    await member.wait("document.getElementById('my-posts-list').textContent.includes('En attente de validation')");
    assert.equal(await member.evaluate(`window.revokedVideos.includes(${JSON.stringify(firstVideoUrl)})`), true);
    await member.clickText('#my-posts-list', 'Voir ma vidéo');
    await member.wait("document.querySelector('#my-posts-list video')?.readyState >= 2");
    const logoutVideoUrl = await member.evaluate("document.querySelector('#my-posts-list video').src");
    await member.fill('#message', 'Saisie à conserver');
    await member.evaluate('window.originalConfirm = window.confirm; window.confirm = () => false');
    await member.clickText('#my-posts-list', 'Reprendre ce texte');
    assert.equal(await member.evaluate("document.getElementById('message').value"), 'Saisie à conserver');
    await member.evaluate('window.confirm = window.originalConfirm');
    await member.clickText('#my-posts-list', 'Reprendre ce texte');
    assert.equal(await member.evaluate("document.getElementById('message').value"), 'Bonjour le quartier');
    assert.equal(await member.evaluate("document.getElementById('post-type').value"), 'professionnel');
    assert.equal(await member.evaluate("document.getElementById('video-file').files.length"), 0);
    assert.match(await member.text('#post-status'), /Sélectionnez à nouveau une vidéo/);
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM posts').get().count, 1);

    await app.request('/api/register', { method: 'POST', data: { email: 'admin@example.test', password: 'mot-de-passe-valide' } });
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const admin = await browser.page(app.origin, "document.readyState === 'complete'");
    await admin.click('#account-details summary');
    await admin.fill('#email', 'admin@example.test');
    await admin.fill('#password', 'mot-de-passe-valide');
    await admin.click('#account-form button[type=submit]');
    await admin.wait("document.getElementById('moderation').textContent.includes('Bonjour le quartier')");
    await admin.clickText('#moderation', 'Voir la vidéo');
    await admin.wait("document.querySelector('#moderation video')?.readyState >= 2");
    await admin.clickText('#moderation', 'Valider');
    await admin.wait("document.getElementById('feed').textContent.includes('Bonjour le quartier')");
    await admin.close();
    await member.click('#refresh-feed');
    await member.wait("document.getElementById('feed').textContent.includes('Bonjour le quartier')");
    await member.wait("document.querySelector('#feed video[src^=\"/api/posts/\"]')?.readyState >= 2");
    await member.click('[data-filter="local"]');
    await member.wait("!document.getElementById('feed').textContent.includes('Bonjour le quartier')");
    await member.click('[data-filter="professionnel"]');
    await member.wait("document.getElementById('feed').textContent.includes('Bonjour le quartier')");
    assert.equal(await member.evaluate("document.querySelector('[data-filter=professionnel]').getAttribute('aria-pressed')"), 'true');
    await member.fill('#feed-query', 'Marseille');
    await member.click('#feed-search button[type=submit]');
    await member.wait("document.getElementById('feed').textContent.includes('Aucun résultat')");
    await member.fill('#feed-query', 'LYON');
    await member.click('#feed-search button[type=submit]');
    await member.wait("document.getElementById('feed').textContent.includes('Bonjour le quartier')");
    await member.click('#clear-search');
    await member.wait("document.getElementById('feed-query').value === '' && document.getElementById('feed').textContent.includes('Bonjour le quartier')");
    await member.viewport(320, 800);
    assert.equal(await member.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await member.click('#video-next');
    await member.wait("document.getElementById('video-position').textContent === 'Vidéo 2 sur 3'");
    await member.wait("document.querySelectorAll('.reel-slide video')[1].readyState >= 2");
    await member.evaluate("document.querySelectorAll('.reel-slide video')[1].play()");
    await member.wait("document.querySelectorAll('.reel-slide video')[1].currentTime > 0");
    await member.click('#video-next');
    await member.wait("document.getElementById('video-position').textContent === 'Vidéo 3 sur 3'");
    assert.equal(await member.evaluate("document.querySelectorAll('.reel-slide video')[1].paused"), true);
    assert.equal(await member.evaluate("document.getElementById('video-next').disabled"), true);
    await member.click('#video-previous');
    await member.wait("document.getElementById('video-position').textContent === 'Vidéo 2 sur 3'");
    await member.click('#logout');
    await member.wait("!document.getElementById('signed-out').hidden");
    assert.equal(await member.evaluate(`window.revokedVideos.includes(${JSON.stringify(logoutVideoUrl)})`), true);
  } finally {
    await browser.close();
    await app.close();
  }
});
