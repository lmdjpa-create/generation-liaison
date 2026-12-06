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
    store.close();
    const reopened = openStore();
    try { assert.equal(reopened.db.prepare('SELECT email FROM accounts WHERE id=?').get('test-id').email, 'membre@example.test'); }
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
  } finally { await app.close(); }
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
    assert.deepEqual(Object.keys(feed[0]).sort(), ['alias', 'city', 'created_at', 'id', 'text', 'type']);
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
    await member.select('#post-type', 'professionnel');
    await member.click('#post-form button');
    await member.wait("document.getElementById('status').textContent.includes('modération')");
    assert.equal(await member.evaluate("document.getElementById('feed').textContent.includes('Bonjour le quartier')"), false);

    await app.request('/api/register', { method: 'POST', data: { email: 'admin@example.test', password: 'mot-de-passe-valide' } });
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const admin = await browser.page(app.origin, "document.readyState === 'complete'");
    await admin.click('#account-details summary');
    await admin.fill('#email', 'admin@example.test');
    await admin.fill('#password', 'mot-de-passe-valide');
    await admin.click('#account-form button[type=submit]');
    await admin.wait("document.getElementById('moderation').textContent.includes('Bonjour le quartier')");
    await admin.clickText('#moderation', 'Valider');
    await admin.wait("document.getElementById('feed').textContent.includes('Bonjour le quartier')");
    await admin.close();
    await member.click('#refresh-feed');
    await member.wait("document.getElementById('feed').textContent.includes('Bonjour le quartier')");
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
  } finally {
    await browser.close();
    await app.close();
  }
});
