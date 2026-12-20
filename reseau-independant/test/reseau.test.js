'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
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
    store.db.prepare('INSERT INTO post_likes(account_id,post_id,created_at) VALUES (?,?,?)').run('test-id', 'video-id', '2026-01-01');
    store.db.prepare('INSERT INTO post_favorites(account_id,post_id,created_at) VALUES (?,?,?)').run('test-id', 'video-id', '2026-01-01');
    store.close();
    const reopened = openStore();
    try {
      assert.equal(reopened.db.prepare('SELECT email FROM accounts WHERE id=?').get('test-id').email, 'membre@example.test');
      assert.equal(reopened.db.prepare('SELECT title FROM service_drafts WHERE account_id=?').get('test-id').title, 'Jardinage');
      assert.deepEqual(Buffer.from(reopened.db.prepare('SELECT content FROM post_videos WHERE post_id=?').get('video-id').content), Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
      assert.equal(reopened.db.prepare("SELECT count(*) AS count FROM post_likes WHERE account_id='test-id'").get().count, 1);
      assert.equal(reopened.db.prepare("SELECT count(*) AS count FROM post_favorites WHERE account_id='test-id'").get().count, 1);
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
      INSERT INTO posts VALUES ('old','owner','Camille','Lyon','Bonjour','published','2026-01-01');
      CREATE TABLE event_announcements (post_id TEXT PRIMARY KEY, event_date TEXT NOT NULL);
      INSERT INTO event_announcements VALUES ('old','2026-01-01');`);
    old.close();
    const store = require(filename).openStore();
    try {
      const post = store.db.prepare("SELECT text,type FROM posts WHERE id='old'").get();
      assert.equal(post.text, 'Bonjour');
      assert.equal(post.type, 'local');
      assert.equal(store.db.prepare("SELECT source_link FROM posts WHERE id='old'").get().source_link, null);
      assert.equal(store.db.prepare("SELECT category FROM posts WHERE id='old'").get().category, null);
      assert.equal(store.db.prepare("SELECT topic FROM posts WHERE id='old'").get().topic, null);
      assert.equal(store.db.prepare("SELECT event_link FROM event_announcements WHERE post_id='old'").get().event_link, null);
      assert.equal(store.db.prepare('SELECT count(*) AS count FROM post_likes').get().count, 0);
      assert.equal(store.db.prepare('SELECT count(*) AS count FROM post_favorites').get().count, 0);
    } finally { store.close(); }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('activity categories remain private until moderation and work for every publication kind', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const member = (await signup('categories@example.test')).body.token;
    const admin = (await signup('admin-categories@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-categories@example.test');
    const post = { alias: 'Camille', city: 'Lyon', text: 'Nouvelle locale', type: 'local', category: 'bal' };
    const event = { alias: 'Camille', city: 'Lyon', title: 'Bal', date: '2027-03-12', description: 'Un moment convivial.', category: 'bal' };
    for (const invalid of ['inconnu', 'non-classe', null, 2]) {
      assert.equal((await app.request('/api/posts', { method: 'POST', token: member, data: { ...post, category: invalid } })).status, 400);
      assert.equal((await app.request('/api/events', { method: 'POST', token: member, data: { ...event, category: invalid } })).status, 400);
    }
    const upload = (route, contentType, content, category) => fetch(`${app.origin}${route}`, {
      method: 'POST', headers: { Origin: app.origin, Authorization: `Bearer ${member}`, 'Content-Type': contentType,
        'X-Post-Metadata': encodeURIComponent(JSON.stringify({ ...post, category })) }, body: content
    });
    const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64');
    const video = fs.readFileSync(path.join(__dirname, '..', 'media', 'exemple-1.webm'));
    for (const [route, type, content] of [['/api/images', 'image/png', photo], ['/api/videos', 'video/webm', video]]) {
      assert.equal((await upload(route, type, content, 'inconnu')).status, 400);
    }
    const text = await app.request('/api/posts', { method: 'POST', token: member, data: post });
    const createdEvent = await app.request('/api/events', { method: 'POST', token: member, data: event });
    const createdPhoto = await upload('/api/images', 'image/png', photo, 'bal');
    const createdVideo = await upload('/api/videos', 'video/webm', video, 'bal');
    assert.equal(createdPhoto.status, 201);
    assert.equal(createdVideo.status, 201);
    const ids = [text.body.id, createdEvent.body.id, (await createdPhoto.json()).id, (await createdVideo.json()).id];
    assert.equal(ids.length, new Set(ids).size);
    assert.deepEqual((await app.request('/api/posts?category=bal')).body.posts, []);
    assert.deepEqual((await app.request('/api/events?category=bal')).body.posts, []);
    assert.equal((await app.request('/api/my-posts', { token: member })).body.posts.filter(item => item.category === 'bal').length, 4);
    assert.equal((await app.request('/api/admin/posts', { token: admin })).body.posts.filter(item => item.category === 'bal').length, 4);
    for (const id of ids) {
      assert.equal((await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    }
    assert.equal((await app.request('/api/posts?type=local&city=lyon&q=camille&category=bal')).body.posts.length, 4);
    assert.equal((await app.request('/api/events?city=lyon&category=bal')).body.posts.length, 1);
    assert.equal((await app.request('/api/posts?category=atelier')).body.posts.length, 0);
    for (const route of ['/api/posts', '/api/events']) {
      for (const query of ['category=inconnu', 'category=', 'category=bal&category=atelier']) {
        assert.equal((await app.request(`${route}?${query}`)).status, 400);
      }
    }
    await app.request(`/api/posts/${ids[0]}/reaction`, { method: 'POST', token: member, data: { kind: 'favorite', active: true } });
    assert.equal((await app.request('/api/favorites', { token: member })).body.posts[0].category, 'bal');
  } finally { await app.close(); }
});

test('activity category filtering happens before pagination and keeps unclassified posts visible', async () => {
  const app = await setup();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'pagination-categories@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('pagination-categories@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,'published',?,?)");
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (let i = 0; i < 205; i++) {
      const id = `category-${String(i).padStart(3, '0')}`;
      insert.run(id, owner, 'Camille', 'Lyon', 'Sortie', '2027-01-01', i % 2 ? 'atelier' : 'bal');
      event.run(id, '2027-03-12');
    }
    insert.run('old-post', owner, 'Camille', 'Lyon', 'Ancienne sortie', '2027-01-01', null);
    event.run('old-post', '2027-03-12');
    for (const route of ['/api/posts', '/api/events']) {
      const base = `${route}?city=lyon&category=bal`;
      const first = (await app.request(base)).body;
      assert.equal(first.posts.length, 100);
      assert.ok(first.nextCursor);
      const second = (await app.request(`${base}&before=${first.nextCursor}`)).body;
      assert.equal(second.posts.length, 3);
      assert.equal(new Set([...first.posts, ...second.posts].map(item => item.id)).size, 103);
      assert.ok([...first.posts, ...second.posts].every(item => item.category === 'bal'));
      const old = (await app.request(`${route}?category=non-classe`)).body.posts;
      assert.equal(old.length, 1);
      assert.equal(old[0].id, 'old-post');
      assert.equal('category' in old[0], false);
      assert.ok((await app.request(route)).body.posts.some(item => item.id === 'old-post'));
    }
  } finally { await app.close(); }
});

test('publication sorting combines with filters and paginates without duplicates in either direction', async () => {
  const app = await setup();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'tri@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('tri@example.test').id;
    const insert = app.store.db.prepare('INSERT INTO posts(id,owner_id,alias,city,text,type,status,created_at,category) VALUES (?,?,?,?,?,?,?,?,?)');
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (let i = 0; i < 205; i++) {
      const id = `tri-${String(i).padStart(3, '0')}`;
      const date = i < 102 ? '2027-01-01' : '2027-01-02';
      insert.run(id, owner, 'Camille', 'Lyon', 'Sortie', 'local', 'published', date, i % 2 ? 'atelier' : 'bal');
      event.run(id, i < 102 ? '2028-01-01' : '2026-01-01');
    }
    insert.run('tri-pending', owner, 'Camille', 'Lyon', 'Sortie', 'local', 'pending', '2020-01-01', 'bal');
    event.run('tri-pending', '2026-01-01');
    for (const route of ['/api/posts', '/api/events']) {
      const filter = route === '/api/posts' ? 'city=lyon&category=bal&type=local&q=sortie' : 'city=lyon&category=bal';
      const results = [];
      for (const sort of ['recent', 'oldest']) {
        const base = `${route}?${filter}&sort=${sort}`;
        const first = (await app.request(base)).body;
        const second = (await app.request(`${base}&before=${first.nextCursor}`)).body;
        assert.equal(first.posts.length, 100);
        assert.equal(second.posts.length, 3);
        assert.equal(second.nextCursor, null);
        const ids = [...first.posts, ...second.posts].map(item => item.id);
        assert.equal(new Set(ids).size, 103);
        assert.ok(!ids.includes('tri-pending'));
        results.push(ids);
      }
      assert.deepEqual(results[1], [...results[0]].reverse());
      assert.equal(results[1][0], 'tri-000');
      assert.equal(results[0][0], 'tri-204');
      assert.equal((await app.request(`${route}?sort=recent&sort=oldest`)).status, 400);
      assert.equal((await app.request(`${route}?sort=invalid`)).status, 400);
      assert.equal((await app.request(`${route}?sort=`)).status, 400);
      const defaultIds = (await app.request(`${route}?${filter}`)).body.posts.map(item => item.id);
      assert.deepEqual(defaultIds, results[0].slice(0, 100));
    }
  } finally { await app.close(); }
});

test('publication sort menus preserve filters, reset correctly and ignore late responses', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'tri-menu@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('tri-menu@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,'published',?,?)");
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (const [id, text, date, category] of [['old', 'Ancien bal', '2027-01-01', 'bal'], ['new', 'Nouveau bal', '2027-01-02', 'bal'], ['other', 'Atelier', '2027-01-03', 'atelier']]) {
      insert.run(id, owner, 'Camille', 'Lyon', text, date, category);
      event.run(id, '2027-03-12');
    }
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.wait("document.querySelectorAll('#feed .post').length === 3");
    await page.click('#feed-tools summary');
    await page.select('#feed-category', 'bal');
    await page.wait("document.querySelectorAll('#feed .post').length === 2");
    await page.select('#feed-format', 'service');
    await page.wait("document.querySelector('#feed-first .empty-feed button')?.textContent === 'Retirer le filtre de format ou sujet'");
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .post').length"), 0);
    assert.match(await page.text('#feed-scope'), /Services entre voisins/);
    await page.clickText('#feed-first', 'Retirer le filtre de format ou sujet');
    await page.wait("document.querySelectorAll('#feed .post').length === 2");
    assert.equal(await page.evaluate("document.getElementById('feed-format').value"), '');
    assert.equal(await page.evaluate("document.getElementById('feed-category').value"), 'bal');
    await page.select('#feed-format', 'event');
    await page.wait("document.querySelectorAll('#feed .post').length === 2");
    await page.select('#feed-sort', 'oldest');
    await page.wait("document.querySelector('#feed .post p')?.textContent === 'Ancien bal'");
    assert.match(await page.text('#feed-scope'), /Bals.*plus anciennes/);
    await page.evaluate(`(() => {
      const original = window.fetch;
      window.restoreFetch = () => { window.fetch = original; };
      window.fetch = (...args) => {
        if (typeof args[0] === 'string' && args[0].startsWith('/api/posts?') && !args[0].includes('sort=oldest')) {
          return new Promise(resolve => { window.releaseOldSort = () => resolve(original(...args)); });
        }
        return original(...args);
      };
    })()`);
    await page.select('#feed-sort', 'recent');
    await page.wait("typeof window.releaseOldSort === 'function'");
    await page.select('#feed-sort', 'oldest');
    await page.wait("document.querySelector('#feed .post p')?.textContent === 'Ancien bal'");
    await page.evaluate('window.releaseOldSort()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 200))');
    assert.equal(await page.evaluate("document.querySelector('#feed .post p').textContent"), 'Ancien bal');
    await page.evaluate('window.restoreFetch()');
    await page.click('#reset-feed');
    await page.wait("document.querySelectorAll('#feed .post').length === 3");
    assert.equal(await page.evaluate("document.getElementById('feed-sort').value"), 'recent');
    assert.equal(await page.evaluate("document.getElementById('feed-category').value"), '');
    assert.equal(await page.evaluate("document.getElementById('feed-format').value"), '');
    assert.equal(await page.evaluate("document.querySelector('#feed .post p').textContent"), 'Atelier');
    const eventsPage = await browser.page(`${app.origin}/evenements`, "document.readyState === 'complete'");
    await eventsPage.wait("document.querySelectorAll('#announcements-list .post').length === 3");
    await eventsPage.select('#announcements-category', 'bal');
    await eventsPage.wait("document.querySelectorAll('#announcements-list .post').length === 2");
    await eventsPage.select('#announcements-sort', 'oldest');
    await eventsPage.wait("document.querySelector('#announcements-list .post p')?.textContent === 'Ancien bal'");
    assert.equal(await eventsPage.evaluate("document.querySelectorAll('#announcements-list .post').length"), 2);
    await eventsPage.select('#announcements-sort', 'recent');
    await eventsPage.wait("document.querySelector('#announcements-list .post p')?.textContent === 'Nouveau bal'");
    assert.deepEqual(page.errors, []);
    assert.deepEqual(eventsPage.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('event-date sorting paginates filtered announcements, including identical dates', async () => {
  const app = await setup();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'dates-sorties@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('dates-sorties@example.test').id;
    const insert = app.store.db.prepare('INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,?,?,?)');
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (let i = 0; i < 205; i++) {
      const id = `sortie-${String(i).padStart(3, '0')}`;
      const created = i % 4 < 2 ? '2027-01-02' : '2027-01-01';
      insert.run(id, owner, 'Camille', 'Lyon', 'Sortie', 'published', created, i % 2 ? 'atelier' : 'bal');
      event.run(id, i < 180 ? '2026-03-12' : '2027-03-12');
    }
    insert.run('sortie-pending', owner, 'Camille', 'Lyon', 'Sortie privée', 'pending', '2020-01-01', 'bal');
    event.run('sortie-pending', '2025-01-01');
    insert.run('sortie-other-city', owner, 'Camille', 'Paris', 'Sortie ailleurs', 'published', '2020-01-01', 'bal');
    event.run('sortie-other-city', '2025-01-01');
    const results = [];
    for (const sort of ['event-date-asc', 'event-date-desc']) {
      const base = `/api/events?city=lyon&category=bal&sort=${sort}`;
      const first = (await app.request(base)).body;
      assert.equal(first.posts.length, 100);
      assert.ok(first.nextCursor);
      const second = (await app.request(`${base}&before=${first.nextCursor}`)).body;
      assert.equal(second.posts.length, 3);
      assert.equal(second.nextCursor, null);
      const posts = [...first.posts, ...second.posts];
      assert.equal(new Set(posts.map(post => post.id)).size, 103);
      assert.ok(posts.every(post => post.city === 'Lyon' && post.category === 'bal'));
      results.push(posts);
    }
    assert.deepEqual(results[1].map(post => post.id), results[0].map(post => post.id).reverse());
    assert.equal(results[0][0].event_date, '2026-03-12');
    assert.equal(results[0][102].event_date, '2027-03-12');
    assert.equal((await app.request('/api/posts?sort=event-date-asc')).status, 400);
    assert.equal((await app.request('/api/events?sort=event-date-asc&sort=recent')).status, 400);
  } finally { await app.close(); }
});

test('event-date menu sorts dates while preserving local filters', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'dates-menu@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('dates-menu@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,'published',?,?)");
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (const [id, text, sent, date, city, category] of [
      ['a', 'Bal futur', '2027-01-01', '2028-02-29', 'Lyon', 'bal'],
      ['b', 'Bal passé', '2027-01-02', '2026-03-01', 'Lyon', 'bal'],
      ['c', 'Atelier', '2027-01-03', '2025-03-01', 'Lyon', 'atelier'],
      ['d', 'Bal ailleurs', '2027-01-04', '2024-03-01', 'Paris', 'bal']
    ]) {
      insert.run(id, owner, 'Camille', city, text, sent, category);
      event.run(id, date);
    }
    const page = await browser.page(`${app.origin}/evenements`, "document.readyState === 'complete'");
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 4");
    await page.fill('#announcements-city', 'Lyon');
    await page.click('#announcements-filter button[type=submit]');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 3");
    await page.select('#announcements-category', 'bal');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 2");
    await page.select('#announcements-sort', 'event-date-asc');
    await page.wait("document.querySelector('#announcements-list .post p')?.textContent === 'Bal passé'");
    assert.equal(await page.evaluate("document.querySelectorAll('#announcements-list .post').length"), 2);
    assert.equal(await page.text('#announcements-list .post .event-date'), 'Date de sortie : 01/03/2026');
    assert.equal(await page.evaluate("document.querySelector('#announcements-list .post time').dateTime"), '2026-03-01');
    assert.ok(await page.evaluate("Number(getComputedStyle(document.querySelector('#announcements-list .event-date')).fontWeight) >= 600"));
    assert.ok(await page.evaluate("parseFloat(getComputedStyle(document.querySelector('#announcements-list .event-date')).marginTop) > 0"));
    assert.equal(await page.evaluate("document.querySelector('a[href=\"/#feed-title\"]').textContent"), 'Aller au fil du réseau');
    await page.select('#announcements-sort', 'event-date-desc');
    await page.wait("document.querySelector('#announcements-list .post p')?.textContent === 'Bal futur'");
    assert.equal(await page.text('#announcements-list .post .event-date'), 'Date de sortie : 29/02/2028');
    assert.equal(await page.evaluate("document.querySelector('#announcements-list .post time').dateTime"), '2028-02-29');
    assert.equal(await page.evaluate("document.getElementById('announcements-city').value"), 'Lyon');
    assert.equal(await page.evaluate("document.getElementById('announcements-category').value"), 'bal');
    await page.click('a[href="/#feed-title"]');
    await page.wait("location.pathname === '/' && location.hash === '#feed-title' && !!document.getElementById('feed-title')");
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('event date ranges validate boundaries and filter before pagination', async () => {
  const app = await setup();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'periode@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('periode@example.test').id;
    const insert = app.store.db.prepare('INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,?,?,?)');
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (let i = 0; i < 103; i++) {
      const id = `range-${String(i).padStart(3, '0')}`;
      insert.run(id, owner, 'Camille', 'Lyon', 'Sortie', 'published', '2024-01-01', 'bal');
      event.run(id, '2024-02-29');
    }
    for (const [id, date, city, category, status] of [
      ['before', '2024-02-28', 'Lyon', 'bal', 'published'],
      ['after', '2024-03-01', 'Lyon', 'bal', 'published'],
      ['other-city', '2024-02-29', 'Paris', 'bal', 'published'],
      ['other-category', '2024-02-29', 'Lyon', 'atelier', 'published'],
      ['pending', '2024-02-29', 'Lyon', 'bal', 'pending']
    ]) {
      insert.run(id, owner, 'Camille', city, 'Sortie', status, '2024-01-01', category);
      event.run(id, date);
    }
    for (const sort of ['recent', 'oldest', 'event-date-asc', 'event-date-desc']) {
      const base = `/api/events?city=lyon&category=bal&from=2024-02-29&until=2024-02-29&sort=${sort}`;
      const first = (await app.request(base)).body;
      assert.equal(first.posts.length, 100);
      const second = (await app.request(`${base}&before=${first.nextCursor}`)).body;
      assert.equal(second.posts.length, 3);
      assert.equal(second.nextCursor, null);
      const posts = [...first.posts, ...second.posts];
      assert.equal(new Set(posts.map(post => post.id)).size, 103);
      assert.ok(posts.every(post => post.event_date === '2024-02-29' && post.city === 'Lyon' && post.category === 'bal'));
    }
    assert.deepEqual((await app.request('/api/events?city=lyon&category=bal&until=2024-02-28')).body.posts.map(post => post.id), ['before']);
    assert.deepEqual((await app.request('/api/events?city=lyon&category=bal&from=2024-03-01')).body.posts.map(post => post.id), ['after']);
    for (const query of ['from=', 'from=2023-02-29', 'until=2024-04-31', 'from=0000-01-01', 'from=2024-01-01&from=2024-02-01',
      'from=2024-03-01&until=2024-02-29', 'until=2024-03-01&until=2024-03-02']) {
      const response = await app.request(`/api/events?${query}`);
      assert.equal(response.status, 400);
      assert.equal(response.body.code, 'date_filter');
    }
    assert.equal((await app.request('/api/posts?from=2024-01-01')).status, 400);
  } finally { await app.close(); }
});

test('event date range controls combine filters and allow a safe reset', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'periode-menu@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('periode-menu@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,'published',?,?)");
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (const [id, text, date, city, category] of [
      ['a', 'Bal ancien', '2026-03-01', 'Lyon', 'bal'], ['b', 'Bal choisi', '2027-03-01', 'Lyon', 'bal'],
      ['c', 'Bal futur', '2028-03-01', 'Lyon', 'bal'], ['d', 'Atelier', '2027-03-01', 'Lyon', 'atelier'],
      ['e', 'Bal ailleurs', '2027-03-01', 'Paris', 'bal']
    ]) {
      insert.run(id, owner, 'Camille', city, text, '2027-01-01', category);
      event.run(id, date);
    }
    const page = await browser.page(`${app.origin}/evenements`, "document.readyState === 'complete'");
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 5");
    await page.fill('#announcements-city', 'Lyon');
    await page.click('#announcements-filter button[type=submit]');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 4");
    await page.select('#announcements-category', 'bal');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 3");
    await page.select('#announcements-sort', 'event-date-asc');
    await page.wait("document.querySelector('#announcements-list .post p')?.textContent === 'Bal ancien'");
    await page.evaluate("document.getElementById('announcements-from').value = '2027-03-01'; document.getElementById('announcements-from').dispatchEvent(new Event('change', { bubbles: true }))");
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 2");
    await page.evaluate("document.getElementById('announcements-until').value = '2027-03-01'; document.getElementById('announcements-until').dispatchEvent(new Event('change', { bubbles: true }))");
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 1 && document.getElementById('announcements-list').textContent.includes('Bal choisi')");
    await page.evaluate("document.getElementById('announcements-from').value = '2028-03-01'; document.getElementById('announcements-from').dispatchEvent(new Event('change', { bubbles: true }))");
    await page.wait("document.getElementById('announcements-status').textContent.includes('période valide')");
    assert.match(await page.text('#announcements-count'), /Chargement impossible/);
    assert.equal(await page.evaluate("document.getElementById('announcements-retry').hidden"), true);
    await page.click('#announcements-clear-dates');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 3");
    assert.equal(await page.evaluate("document.getElementById('announcements-from').value"), '');
    assert.equal(await page.evaluate("document.getElementById('announcements-until').value"), '');
    assert.equal(await page.evaluate("document.getElementById('announcements-city').value"), 'Lyon');
    assert.equal(await page.evaluate("document.getElementById('announcements-category').value"), 'bal');
    assert.equal(await page.evaluate("document.getElementById('announcements-sort').value"), 'event-date-asc');
    await page.evaluate(`(() => {
      window.RealDate = Date;
      window.Date = class extends window.RealDate {
        constructor(...args) { if (args.length) super(...args); else super(2027, 2, 1, 23, 59, 59); }
      };
      document.getElementById('announcements-until').value = '2026-03-01';
      document.getElementById('announcements-until').dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 1 && document.getElementById('announcements-list').textContent.includes('Bal ancien')");
    await page.click('#announcements-upcoming');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 2 && document.getElementById('announcements-list').textContent.includes('Bal choisi')");
    assert.equal(await page.evaluate("document.getElementById('announcements-from').value"), '2027-03-01');
    assert.equal(await page.evaluate("document.getElementById('announcements-until').value"), '');
    assert.doesNotMatch(await page.text('#announcements-list'), /Bal ancien|Atelier|ailleurs/);
    assert.equal(await page.evaluate("document.getElementById('announcements-category').value"), 'bal');
    assert.equal(await page.evaluate("document.getElementById('announcements-sort').value"), 'event-date-asc');
    await page.click('#announcements-clear-dates');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 3");
    await page.evaluate("window.Date = class extends window.RealDate { constructor() { super(NaN); } }");
    await page.click('#announcements-upcoming');
    assert.match(await page.text('#announcements-status'), /Choisissez une date manuellement/);
    assert.equal(await page.evaluate("document.getElementById('announcements-from').value"), '');
    assert.equal(await page.evaluate("document.querySelectorAll('#announcements-list .post').length"), 3);
    await page.evaluate(`(() => {
      const original = window.fetch;
      window.fetch = (...args) => new Promise(resolve => {
        window.releaseDateQuery = () => { window.dateQuery = original(...args); resolve(window.dateQuery); };
      });
    })()`);
    await page.select('#announcements-category', 'atelier');
    await page.wait("typeof window.releaseDateQuery === 'function'");
    await page.click('#announcements-upcoming');
    await page.evaluate('window.releaseDateQuery(); window.dateQuery');
    assert.match(await page.text('#announcements-status'), /Choisissez une date manuellement/);
    assert.equal(await page.evaluate("document.getElementById('announcements-more').disabled"), false);
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('event overview reports shown results and resets all filters without affecting the external agenda', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'resume-evenements@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('resume-evenements@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,'published',?,?)");
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (let i = 0; i < 101; i++) {
      const id = `overview-${String(i).padStart(3, '0')}`;
      insert.run(id, owner, 'Camille', 'Lyon', 'Bal', '2027-01-01', 'bal');
      event.run(id, '2027-03-12');
    }
    insert.run('overview-other', owner, 'Camille', 'Paris', 'Atelier', '2027-01-01', 'atelier');
    event.run('overview-other', '2026-03-12');
    const page = await browser.page(`${app.origin}/evenements`, "document.readyState === 'complete'");
    await page.wait("document.getElementById('announcements-count').textContent.includes('100 annonces affichées')");
    assert.match(await page.text('#announcements-count'), /D’autres annonces sont disponibles/);
    assert.equal(await page.evaluate("document.getElementById('announcements-reset').hidden"), true);
    await page.fill('#announcements-city', 'Lyon');
    assert.equal(await page.evaluate("document.getElementById('announcements-reset').hidden"), false);
    assert.match(await page.text('#announcements-scope'), /Toutes les communes/);
    await page.click('#announcements-filter button[type=submit]');
    await page.wait("document.getElementById('announcements-scope').textContent.includes('Commune : Lyon')");
    await page.select('#announcements-category', 'bal');
    await page.wait("document.getElementById('announcements-scope').textContent.includes('Bals') && document.getElementById('announcements-count').textContent.includes('100 annonces')");
    await page.evaluate("document.getElementById('announcements-from').value = '2027-03-01'; document.getElementById('announcements-from').dispatchEvent(new Event('change', { bubbles: true }))");
    await page.wait("document.getElementById('announcements-scope').textContent.includes('01/03/2027') && document.getElementById('announcements-count').textContent.includes('100 annonces')");
    await page.select('#announcements-sort', 'event-date-asc');
    await page.wait("document.getElementById('announcements-scope').textContent.includes('Date de sortie') && !document.getElementById('announcements-more').disabled");
    await page.click('#announcements-more');
    await page.wait("document.getElementById('announcements-count').textContent === '101 annonces affichées.'");
    assert.equal(await page.evaluate("document.getElementById('announcements-more').hidden"), true);
    assert.equal(await page.evaluate("document.querySelectorAll('#announcements-list .post').length"), 101);
    await page.viewport(320, 700);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
    const requestCount = page.requests.filter(request => request.url.includes('/api/events')).length;
    await page.click('#announcements-top');
    assert.equal(await page.evaluate('document.activeElement.id'), 'announcements-title');
    assert.equal(await page.evaluate("document.querySelectorAll('#announcements-list .post').length"), 101);
    assert.equal(page.requests.filter(request => request.url.includes('/api/events')).length, requestCount);
    assert.equal(await page.evaluate("document.getElementById('announcements-category').value"), 'bal');
    assert.ok(await page.evaluate("document.getElementById('announcements-title').getBoundingClientRect().top >= 0 && document.getElementById('announcements-title').getBoundingClientRect().top < innerHeight"));
    const frame = await page.evaluate("document.querySelector('#events-content iframe').src");
    await page.click('#announcements-reset');
    await page.wait("document.getElementById('announcements-scope').textContent.startsWith('Toutes les communes') && document.getElementById('announcements-count').textContent.includes('100 annonces')");
    assert.equal(await page.evaluate("document.getElementById('announcements-city').value"), '');
    assert.equal(await page.evaluate("document.getElementById('announcements-category').value"), '');
    assert.equal(await page.evaluate("document.getElementById('announcements-from').value"), '');
    assert.equal(await page.evaluate("document.getElementById('announcements-sort').value"), 'recent');
    assert.equal(await page.evaluate("document.activeElement.id"), 'announcements-city');
    assert.equal(await page.evaluate("document.getElementById('announcements-reset').hidden"), true);
    assert.equal(await page.evaluate("document.querySelector('#events-content iframe').src"), frame);
    await page.evaluate(`(() => {
      const original = window.fetch;
      window.fetch = (...args) => typeof args[0] === 'string' && args[0].includes('category=atelier')
        ? new Promise(resolve => { window.releaseOverview = () => { window.overviewResponse = original(...args); resolve(window.overviewResponse); }; })
        : original(...args);
    })()`);
    await page.select('#announcements-category', 'atelier');
    await page.wait("typeof window.releaseOverview === 'function'");
    await page.click('#announcements-reset');
    await page.wait("document.getElementById('announcements-count').textContent.includes('100 annonces affichées')");
    await page.evaluate('window.releaseOverview(); window.overviewResponse');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.match(await page.text('#announcements-scope'), /Toutes les communes/);
    assert.match(await page.text('#announcements-count'), /100 annonces affichées/);
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('event search retries failed loads without losing applied filters or duplicating results', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'reessai-evenements@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('reessai-evenements@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,'published',?,?)");
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (let i = 0; i < 101; i++) {
      const id = `retry-${String(i).padStart(3, '0')}`;
      insert.run(id, owner, 'Camille', 'Lyon', `Bal ${i}`, '2027-01-01', 'bal');
      event.run(id, '2027-03-12');
    }
    const page = await browser.page(`${app.origin}/evenements`, "document.readyState === 'complete'");
    await page.wait("!document.getElementById('announcements-more').hidden");
    await page.evaluate(`window.originalFetch = window.fetch;
      window.failNext = 'network';
      window.fetch = (...args) => {
        const failure = window.failNext;
        window.failNext = '';
        if (failure === 'network') return Promise.reject(new TypeError('Failed to fetch'));
        if (failure === 'cursor') return Promise.resolve(new Response(JSON.stringify({ error: 'Les annonces ont changé. Actualisez la liste.' }), { status: 409 }));
        if (failure === 'server') return Promise.resolve(new Response('<html>indisponible</html>', { status: 503 }));
        return window.originalFetch(...args);
      };`);
    await page.select('#announcements-category', 'bal');
    await page.wait("!document.getElementById('announcements-retry').hidden");
    assert.match(await page.text('#announcements-status'), /Vérifiez votre connexion/);
    await page.fill('#announcements-city', 'Paris');
    await page.evaluate("window.failNext = 'server'");
    await page.click('#announcements-retry');
    await page.wait("!document.getElementById('announcements-retry').hidden && document.getElementById('announcements-status').textContent.includes('Impossible de lire la réponse du serveur')");
    await page.click('#announcements-retry');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 100 && !document.getElementById('announcements-more').hidden");
    assert.equal(await page.evaluate("document.getElementById('announcements-city').value"), 'Paris');
    assert.match(await page.text('#announcements-scope'), /Toutes les communes.*Bals/);
    assert.equal(await page.evaluate('document.activeElement.id'), 'announcements-status');
    await page.evaluate("window.failNext = 'network'");
    await page.click('#announcements-more');
    await page.wait("!document.getElementById('announcements-retry').hidden");
    assert.equal(await page.text('#announcements-retry'), 'Réessayer de charger la suite');
    assert.equal(await page.evaluate('document.activeElement.id'), 'announcements-retry');
    assert.equal(await page.evaluate("document.querySelectorAll('#announcements-list .post').length"), 100);
    assert.equal(await page.evaluate("document.getElementById('announcements-link-prepare').disabled"), false);
    await page.click('#announcements-retry');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 101");
    assert.equal(await page.evaluate("new Set([...document.querySelectorAll('#announcements-list .post p')].map(p => p.textContent)).size"), 101);
    await page.select('#announcements-sort', 'oldest');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 100 && !document.getElementById('announcements-more').hidden");
    await page.evaluate("window.failNext = 'cursor'");
    await page.click('#announcements-more');
    await page.wait("!document.getElementById('announcements-retry').hidden");
    assert.equal(await page.text('#announcements-retry'), 'Réessayer le chargement');
    await page.click('#announcements-retry');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 100 && !document.getElementById('announcements-more').hidden");
    await page.click('#announcements-more');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 101");
    await page.evaluate(`window.fetch = (...args) => typeof args[0] === 'string' && args[0].includes('category=atelier')
      ? new Promise((resolve, reject) => { window.rejectOldSearch = reject; })
      : window.originalFetch(...args)`);
    await page.select('#announcements-category', 'atelier');
    await page.wait("typeof window.rejectOldSearch === 'function'");
    await page.select('#announcements-category', 'bal');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 100 && !document.getElementById('announcements-link-prepare').disabled");
    await page.evaluate("window.rejectOldSearch(new TypeError('ancienne erreur')); new Promise(resolve => setTimeout(resolve, 50))");
    assert.equal(await page.evaluate("document.getElementById('announcements-retry').hidden"), true);
    assert.doesNotMatch(await page.text('#announcements-status'), /Impossible de charger/);
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('event keyword search combines filters before pagination and hides unpublished events', async () => {
  const app = await setup();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'recherche-sorties@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('recherche-sorties@example.test').id;
    const insert = app.store.db.prepare('INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,?,?,?)');
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (let i = 0; i < 205; i++) {
      const id = `search-${String(i).padStart(3, '0')}`;
      insert.run(id, owner, 'Camille', 'Lyon', i % 2 ? 'Atelier dessin' : 'Soirée dansante', 'published', '2027-01-01', 'bal');
      event.run(id, '2027-03-12');
    }
    for (const [id, alias, city, text, status, date, category] of [
      ['private', 'Camille', 'Lyon', 'Soirée dansante', 'pending', '2027-03-12', 'bal'],
      ['wrong-city', 'Camille', 'Paris', 'Soirée dansante', 'published', '2027-03-12', 'bal'],
      ['wrong-date', 'Camille', 'Lyon', 'Soirée dansante', 'published', '2028-03-12', 'bal'],
      ['wrong-category', 'Camille', 'Lyon', 'Soirée dansante', 'published', '2027-03-12', 'atelier'],
      ['author', 'Éléonore', 'Lyon', 'Réunion', 'published', '2027-03-12', 'bal']
    ]) {
      insert.run(id, owner, alias, city, text, status, '2027-01-01', category);
      event.run(id, date);
    }
    const base = '/api/events?q=SOIREE&city=lyon&category=bal&from=2027-03-12&until=2027-03-12&sort=event-date-asc';
    const first = (await app.request(base)).body;
    assert.equal(first.posts.length, 100);
    const second = (await app.request(`${base}&before=${first.nextCursor}`)).body;
    assert.equal(second.posts.length, 3);
    assert.equal(second.nextCursor, null);
    const posts = [...first.posts, ...second.posts];
    assert.equal(new Set(posts.map(post => post.id)).size, 103);
    assert.ok(posts.every(post => post.text === 'Soirée dansante' && post.city === 'Lyon' && post.category === 'bal'));
    assert.deepEqual((await app.request('/api/events?q=eleonore')).body.posts.map(post => post.id), ['author']);
    assert.equal((await app.request('/api/events?q=dessIn&city=lyon')).body.posts.length, 100);
    for (const q of ['q=danse&q=bal', `q=${'a'.repeat(101)}`, 'q=bad%0Avalue']) {
      assert.equal((await app.request(`/api/events?${q}`)).status, 400);
    }
  } finally { await app.close(); }
});

test('event keyword controls apply and clear searches without losing other filters', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'recherche-interface@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('recherche-interface@example.test').id;
    const insert = app.store.db.prepare('INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,?,?,?)');
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (const [id, city, text, status, category] of [
      ['a', 'Lyon', 'Soirée dansante', 'published', 'bal'], ['b', 'Lyon', 'Bal gourmand', 'published', 'bal'],
      ['c', 'Paris', 'Soirée dansante', 'published', 'bal'], ['d', 'Lyon', 'Soirée dansante privée', 'pending', 'bal'],
      ['e', 'Lyon', 'Soirée atelier', 'published', 'atelier']
    ]) {
      insert.run(id, owner, 'Camille', city, text, status, '2027-01-01', category);
      event.run(id, '2027-03-12');
    }
    const page = await browser.page(`${app.origin}/evenements`, "document.readyState === 'complete'");
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 4");
    await page.fill('#announcements-query', 'soiree');
    assert.doesNotMatch(await page.text('#announcements-scope'), /Recherche :/);
    await page.fill('#announcements-city', 'Lyon');
    await page.click('#announcements-filter button[type=submit]');
    await page.wait("document.getElementById('announcements-scope').textContent.includes('Recherche : soiree') && document.querySelectorAll('#announcements-list .post').length === 2");
    await page.select('#announcements-category', 'bal');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 1 && document.getElementById('announcements-list').textContent.includes('Soirée dansante')");
    assert.doesNotMatch(await page.text('#announcements-list'), /privée|Paris/);
    await page.click('#announcements-clear-query');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 2 && !document.getElementById('announcements-scope').textContent.includes('Recherche :')");
    assert.equal(await page.evaluate("document.getElementById('announcements-city').value"), 'Lyon');
    assert.equal(await page.evaluate("document.getElementById('announcements-category').value"), 'bal');
    await page.fill('#announcements-query', 'introuvable');
    await page.click('#announcements-filter button[type=submit]');
    await page.wait("document.getElementById('announcements-status').textContent.includes('Aucune annonce validée pour ces critères')");
    await page.click('#announcements-reset');
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 4");
    assert.equal(await page.evaluate("document.getElementById('announcements-query').value"), '');
    assert.equal(await page.evaluate("document.getElementById('announcements-city').value"), '');
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('local event search links restore only applied filters and reject invalid links', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'lien-recherche@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('lien-recherche@example.test').id;
    const insert = app.store.db.prepare('INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,?,?,?)');
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (const [id, city, text, status, category, date] of [
      ['a', 'Lyon', 'Soirée dansante', 'published', 'bal', '2027-03-12'],
      ['b', 'Lyon', 'Soirée atelier', 'published', 'atelier', '2027-03-12'],
      ['c', 'Paris', 'Soirée ailleurs', 'published', 'bal', '2027-03-12'],
      ['d', 'Lyon', 'Soirée ancienne', 'published', 'bal', '2026-03-12'],
      ['e', 'Lyon', 'Soirée privée', 'pending', 'bal', '2027-03-12']
    ]) {
      insert.run(id, owner, 'Camille', city, text, status, '2027-01-01', category);
      event.run(id, date);
    }
    const page = await browser.page(`${app.origin}/evenements`, "document.readyState === 'complete'");
    await page.wait("!document.getElementById('announcements-link-prepare').disabled");
    await page.fill('#announcements-city', 'Lyon');
    await page.fill('#announcements-query', 'soirée');
    await page.click('#announcements-filter button[type=submit]');
    await page.wait("document.getElementById('announcements-scope').textContent.includes('Recherche : soirée') && !document.getElementById('announcements-link-prepare').disabled");
    await page.select('#announcements-category', 'bal');
    await page.wait("document.getElementById('announcements-scope').textContent.includes('Bals') && !document.getElementById('announcements-link-prepare').disabled");
    await page.evaluate("document.getElementById('announcements-from').value = '2027-03-01'; document.getElementById('announcements-from').dispatchEvent(new Event('change', { bubbles: true }))");
    await page.wait("document.querySelectorAll('#announcements-list .post').length === 1 && !document.getElementById('announcements-link-prepare').disabled");
    await page.select('#announcements-sort', 'event-date-asc');
    await page.wait("document.getElementById('announcements-scope').textContent.includes('Date de sortie') && !document.getElementById('announcements-link-prepare').disabled");
    await page.fill('#announcements-query', 'texte non recherché');
    await page.click('#announcements-link-prepare');
    const link = await page.evaluate("document.getElementById('announcements-link').value");
    const url = new URL(link);
    assert.equal(url.origin, app.origin);
    assert.equal(url.pathname, '/evenements');
    assert.equal(url.search, '');
    assert.ok(url.hash.startsWith('#recherche?'));
    const params = new URLSearchParams(url.hash.slice('#recherche?'.length));
    assert.equal(params.get('q'), 'soirée');
    assert.equal(params.get('city'), 'Lyon');
    assert.equal(params.get('category'), 'bal');
    assert.equal(params.get('from'), '2027-03-01');
    assert.equal(params.get('sort'), 'event-date-asc');
    assert.equal(params.has('before'), false);
    assert.doesNotMatch(link, /token|mot-de-passe|texte.non.recherch/);
    assert.equal(await page.evaluate("document.getElementById('announcements-link-prepare').getAttribute('aria-expanded')"), 'true');
    await page.click('#announcements-link-close');
    assert.equal(await page.evaluate("document.getElementById('announcements-link-result').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('announcements-link').value"), '');
    assert.equal(await page.evaluate("document.getElementById('announcements-link-prepare').getAttribute('aria-expanded')"), 'false');
    assert.equal(await page.evaluate('document.activeElement.id'), 'announcements-link-prepare');
    assert.equal(await page.evaluate("document.getElementById('announcements-query').value"), 'texte non recherché');
    assert.equal(await page.evaluate("document.querySelectorAll('#announcements-list .post').length"), 1);
    await page.click('#announcements-link-prepare');
    assert.equal(await page.evaluate("document.getElementById('announcements-link').value"), link);
    const restored = await browser.page(link, "document.readyState === 'complete'");
    await restored.wait("document.querySelectorAll('#announcements-list .post').length === 1 && !document.getElementById('announcements-link-prepare').disabled");
    assert.match(await restored.text('#announcements-list'), /Soirée dansante/);
    assert.doesNotMatch(await restored.text('#announcements-list'), /privée|ailleurs|ancienne/);
    assert.equal(await restored.evaluate("document.getElementById('announcements-query').value"), 'soirée');
    assert.equal(await restored.evaluate("document.getElementById('announcements-city').value"), 'Lyon');
    assert.equal(await restored.evaluate("document.getElementById('announcements-category').value"), 'bal');
    assert.equal(await restored.evaluate("document.getElementById('announcements-from').value"), '2027-03-01');
    const restoredHash = await restored.evaluate('location.hash');
    await restored.click('#announcements-top');
    assert.equal(await restored.evaluate('location.hash'), restoredHash);
    assert.equal(await restored.evaluate('document.activeElement.id'), 'announcements-title');
    await restored.evaluate("location.hash = 'recherche?city=Lyon&category=atelier'");
    await restored.wait("document.getElementById('announcements-list').textContent.includes('Soirée atelier')");
    assert.equal(await restored.evaluate("document.getElementById('announcements-query').value"), '');
    const count = restored.requests.filter(request => request.url.includes('/api/events')).length;
    await restored.evaluate("location.hash = 'recherche?category=bal&category=atelier'");
    await restored.wait("document.getElementById('announcements-status').textContent.includes('lien de recherche est invalide')");
    assert.equal(await restored.evaluate("document.querySelectorAll('#announcements-list .post').length"), 0);
    assert.equal(await restored.evaluate("document.getElementById('announcements-top').hidden"), true);
    assert.equal(restored.requests.filter(request => request.url.includes('/api/events')).length, count);
    await restored.click('#announcements-reset');
    await restored.wait("document.querySelectorAll('#announcements-list .post').length === 4");
    assert.equal(await restored.evaluate('location.hash'), '');
    assert.equal(await restored.evaluate("document.getElementById('announcements-query').value"), '');
    for (const hash of ['recherche?from=2023-02-29', 'recherche?sort=inconnu', 'recherche?city=Lyon%0AParis', 'recherche?token=secret']) {
      const bad = await browser.page(`${app.origin}/evenements#${hash}`, "document.readyState === 'complete'");
      assert.match(await bad.text('#announcements-status'), /lien de recherche est invalide/);
      assert.equal(bad.requests.filter(request => request.url.includes('/api/events')).length, 0);
      assert.equal(await bad.evaluate("document.getElementById('announcements-reset').hidden"), false);
      await bad.close();
    }
    assert.deepEqual(page.errors, []);
    assert.deepEqual(restored.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('copying an event search link reports success, denial and late completion accurately', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'copie-lien@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('copie-lien@example.test').id;
    app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,'published',?,?)")
      .run('copie-event', owner, 'Camille', 'Lyon', 'Bal', '2027-01-01', 'bal');
    app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)').run('copie-event', '2027-03-12');
    const page = await browser.page(`${app.origin}/evenements`, "document.readyState === 'complete'");
    await page.wait("!document.getElementById('announcements-link-prepare').disabled");
    await page.evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async value => { window.copiedText = value; }
    } })`);
    await page.click('#announcements-link-prepare');
    const original = await page.evaluate("document.getElementById('announcements-link').value");
    assert.equal(await page.evaluate("typeof window.copiedText"), 'undefined');
    await page.click('#announcements-link-copy');
    await page.wait("document.getElementById('announcements-link-status').textContent === 'Lien copié.'");
    assert.equal(await page.evaluate('window.copiedText'), original);
    await page.click('#announcements-link-close');
    assert.equal(await page.evaluate('window.copiedText'), original);
    assert.equal(await page.evaluate("document.getElementById('announcements-link-status').textContent"), '');
    await page.click('#announcements-link-prepare');
    await page.evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async () => { throw new Error('refus'); }
    } })`);
    await page.click('#announcements-link-copy');
    await page.wait("document.getElementById('announcements-link-status').textContent.includes('Copie automatique impossible')");
    assert.equal(await page.evaluate("document.activeElement.id"), 'announcements-link');
    assert.equal(await page.evaluate("document.getElementById('announcements-link').selectionEnd"), original.length);
    await page.evaluate("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })");
    await page.evaluate("document.getElementById('announcements-link-status').textContent = ''");
    await page.click('#announcements-link-copy');
    await page.wait("document.getElementById('announcements-link-status').textContent.includes('Copie automatique impossible')");
    assert.equal(await page.evaluate("document.activeElement.id"), 'announcements-link');
    await page.evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: value => new Promise(resolve => { window.pendingCopiedText = value; window.finishCopy = resolve; })
    } })`);
    await page.click('#announcements-link-copy');
    await page.wait("typeof window.finishCopy === 'function' && document.getElementById('announcements-link-copy').disabled");
    assert.equal(await page.evaluate('window.pendingCopiedText'), original);
    await page.select('#announcements-category', 'bal');
    await page.wait("document.getElementById('announcements-link-result').hidden && !document.getElementById('announcements-link-prepare').disabled");
    await page.click('#announcements-link-prepare');
    assert.equal(await page.evaluate("document.getElementById('announcements-link-copy').disabled"), true);
    assert.match(await page.evaluate("document.getElementById('announcements-link').value"), /category=bal/);
    await page.evaluate('window.finishCopy()');
    await page.wait("document.getElementById('announcements-link-status').textContent.includes('lien fermé ou remplacé')");
    assert.equal(await page.evaluate("document.getElementById('announcements-link-copy').disabled"), false);
    await page.evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: () => new Promise((resolve, reject) => { window.rejectCopy = reject; })
    } })`);
    await page.click('#announcements-link-copy');
    await page.wait("typeof window.rejectCopy === 'function'");
    await page.select('#announcements-category', '');
    await page.wait("document.getElementById('announcements-link-result').hidden && !document.getElementById('announcements-link-prepare').disabled");
    await page.evaluate("window.rejectCopy(new Error('refus tardif'))");
    await page.wait("document.getElementById('announcements-link-status').textContent === 'La copie du lien fermé ou remplacé a échoué.'");
    await page.click('#announcements-link-prepare');
    await page.evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: value => new Promise(resolve => { window.closedCopiedText = value; window.finishClosedCopy = resolve; })
    } })`);
    await page.click('#announcements-link-copy');
    await page.wait("typeof window.finishClosedCopy === 'function'");
    const closedCopy = await page.evaluate('window.closedCopiedText');
    await page.click('#announcements-link-close');
    assert.equal(await page.evaluate("document.getElementById('announcements-link-result').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('announcements-link-status').textContent"), 'Copie en cours…');
    await page.evaluate('window.finishClosedCopy()');
    await page.wait("document.getElementById('announcements-link-status').textContent.includes('lien fermé ou remplacé')");
    assert.equal(await page.evaluate('window.closedCopiedText'), closedCopy);
    assert.equal(await page.evaluate('document.activeElement.id'), 'announcements-link-prepare');
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('activity menus filter the feed and local events, and preserve edits during submission', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const member = (await app.request('/api/register', { method: 'POST', data: { email: 'menus@example.test', password: 'mot-de-passe-valide' } })).body.token;
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('menus@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category) VALUES (?,?,?,?,?,'published',?,?)");
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    for (const [id, text, category] of [['bal', 'Bal de Lyon', 'bal'], ['atelier', 'Atelier de Lyon', 'atelier'], ['ancien', 'Ancienne annonce', null]]) {
      insert.run(id, owner, 'Camille', 'Lyon', text, '2027-01-01', category);
      event.run(id, '2027-03-12');
    }
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.wait("document.querySelectorAll('#feed .post').length === 3");
    await page.click('#feed-tools summary');
    await page.select('#feed-category', 'bal');
    await page.wait("document.querySelectorAll('#feed .post').length === 1 && document.getElementById('feed').textContent.includes('Bal de Lyon')");
    assert.match(await page.text('#feed-scope'), /Bals/);
    await page.click('#reset-feed');
    await page.wait("document.querySelectorAll('#feed .post').length === 3");
    const eventsPage = await browser.page(`${app.origin}/evenements`, "document.readyState === 'complete'");
    await eventsPage.wait("document.querySelectorAll('#announcements-list .post').length === 3");
    await eventsPage.select('#announcements-category', 'non-classe');
    await eventsPage.wait("document.querySelectorAll('#announcements-list .post').length === 1 && document.getElementById('announcements-list').textContent.includes('Ancienne annonce')");
    await eventsPage.select('#announcements-category', 'atelier');
    await eventsPage.wait("document.getElementById('announcements-list').textContent.includes('Atelier de Lyon')");
    assert.doesNotMatch(await eventsPage.text('#announcements-list'), /Bal de Lyon/);

    await page.click('#account-details summary');
    await page.fill('#email', 'menus@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.fill('#message', 'Annonce à classer');
    await page.select('#post-category', 'bal');
    await page.select('#post-topic', 'service');
    await page.click('#post-preview');
    assert.match(await page.text('#post-preview-type'), /Service entre voisins.*Bal/);
    await page.evaluate(`(() => {
      const original = window.fetch;
      window.fetch = (...args) => args[0] === '/api/posts' && args[1]?.method === 'POST'
        ? new Promise(resolve => { window.releasePost = () => resolve(original(...args)); })
        : original(...args);
    })()`);
    await page.click('#post-form button[type=submit]');
    await page.wait("typeof window.releasePost === 'function'");
    await page.select('#post-topic', 'troc');
    await page.evaluate('window.releasePost()');
    await page.wait("document.getElementById('post-status').textContent.includes('Votre nouvelle saisie est conservée')");
    assert.equal(await page.evaluate("document.getElementById('post-topic').value"), 'troc');
    const sent = (await app.request('/api/my-posts', { token: member })).body.posts.find(post => post.text === 'Annonce à classer');
    assert.equal(sent.category, 'bal');
    assert.equal(sent.topic, 'service');
    await page.click('#event-submit summary');
    await page.fill('#event-alias', 'Camille');
    await page.fill('#event-title', 'Soirée');
    await page.fill('#event-city', 'Lyon');
    await page.evaluate("document.getElementById('event-date').value = '2027-03-12'");
    await page.fill('#event-description', 'Une soirée conviviale');
    await page.select('#event-category', 'soiree');
    await page.click('#event-preview');
    assert.match(await page.text('#event-preview-author'), /Soirée/);
    await page.click('#event-form button[type=submit]');
    await page.wait("document.getElementById('event-status').textContent.includes('envoyée')");
    assert.ok((await app.request('/api/my-posts', { token: member })).body.posts.some(item => item.category === 'soiree'));
    assert.deepEqual(page.errors, []);
    assert.deepEqual(eventsPage.errors, []);
  } finally { await browser.close(); await app.close(); }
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

test('likes and favorites are account-specific, reversible and limited to published posts', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const author = (await signup('auteur-reactions@example.test')).body.token;
    const member = (await signup('membre-reactions@example.test')).body.token;
    const other = (await signup('autre-reactions@example.test')).body.token;
    const admin = (await signup('admin-reactions@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-reactions@example.test');
    const created = await app.request('/api/posts', { method: 'POST', token: author, data: { alias: 'Camille', city: 'Lyon', text: 'Nouvelle locale' } });
    const id = created.body.id;
    const react = (token, kind, active) => app.request(`/api/posts/${id}/reaction`, { method: 'POST', token, data: { kind, active } });
    assert.equal((await react(undefined, 'like', true)).status, 401);
    assert.equal((await react(member, 'like', true)).status, 404);
    assert.equal((await app.request('/api/favorites')).status, 401);
    assert.equal((await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    assert.equal((await react(member, 'like', 'true')).status, 400);
    assert.equal((await react(member, 'unknown', true)).status, 400);
    assert.equal((await app.request(`/api/posts/${id}/reaction`, { method: 'POST', token: member, originHeader: 'https://other.example', data: { kind: 'like', active: true } })).status, 403);
    assert.deepEqual((await react(member, 'like', true)).body, { liked: true, favorite: false, likes_count: 1 });
    assert.equal((await react(member, 'like', true)).body.likes_count, 1);
    assert.deepEqual((await react(member, 'favorite', true)).body, { liked: true, favorite: true, likes_count: 1 });
    assert.equal((await react(other, 'like', true)).body.likes_count, 2);
    const publicPost = (await app.request('/api/posts')).body.posts[0];
    assert.equal(publicPost.likes_count, 2);
    assert.equal('liked' in publicPost, false);
    assert.equal('favorite' in publicPost, false);
    const ownPost = (await app.request('/api/posts', { token: member })).body.posts[0];
    assert.equal(ownPost.liked, true);
    assert.equal(ownPost.favorite, true);
    assert.equal((await app.request('/api/posts', { token: other })).body.posts[0].favorite, false);
    assert.equal((await app.request('/api/favorites', { token: member })).body.posts[0].id, id);
    assert.deepEqual((await app.request('/api/favorites', { token: other })).body.posts, []);
    assert.equal((await react(member, 'like', false)).body.likes_count, 1);
    assert.equal((await react(member, 'like', false)).body.likes_count, 1);
    assert.equal((await react(member, 'favorite', false)).body.favorite, false);
    assert.deepEqual((await app.request('/api/favorites', { token: member })).body.posts, []);
    await react(member, 'favorite', true);
    await app.request(`/api/my-posts/${id}/withdraw`, { method: 'POST', token: author });
    assert.deepEqual((await app.request('/api/favorites', { token: member })).body.posts, []);
    assert.equal((await react(member, 'like', true)).status, 404);
    assert.equal((await app.request(`/api/favorites?before=${id}`, { token: member })).status, 409);
  } finally { await app.close(); }
});

test('favorites paginate without exposing another account’s saved posts', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const token = (await signup('favoris@example.test')).body.token;
    const other = (await signup('autrefavoris@example.test')).body.token;
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('favoris@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'published',?)");
    const favorite = app.store.db.prepare('INSERT INTO post_favorites(account_id,post_id,created_at) VALUES (?,?,?)');
    for (let i = 0; i < 21; i++) {
      const id = `post-${String(i).padStart(2, '0')}`;
      insert.run(id, owner, 'Camille', 'Lyon', 'Nouvelle locale', '2026-01-01');
      favorite.run(owner, id, '2026-01-01');
    }
    const first = (await app.request('/api/favorites', { token })).body;
    assert.equal(first.posts.length, 20);
    assert.ok(first.nextCursor);
    const next = (await app.request(`/api/favorites?before=${first.nextCursor}`, { token })).body;
    assert.equal(next.posts.length, 1);
    assert.equal(next.nextCursor, null);
    assert.equal(new Set([...first.posts, ...next.posts].map(post => post.id)).size, 21);
    assert.equal((await app.request(`/api/favorites?before=${first.nextCursor}`, { token: other })).status, 409);
  } finally { await app.close(); }
});

test('reactions require verification when the network requires verified email', async () => {
  const app = await setup({ mail: { sendCode: async () => {} }, requireVerifiedEmail: true });
  try {
    const token = (await app.request('/api/register', { method: 'POST', data: { email: 'verification-reactions@example.test', password: 'mot-de-passe-valide' } })).body.token;
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('verification-reactions@example.test').id;
    const post = '8d38a0a9-5000-4000-8000-000000000001';
    app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'published',?)")
      .run(post, owner, 'Camille', 'Lyon', 'Nouvelle', '2026-01-01');
    const react = kind => app.request(`/api/posts/${post}/reaction`, { method: 'POST', token, data: { kind, active: true } });
    assert.equal((await react('like')).body.code, 'email_verification_required');
    assert.equal((await react('favorite')).status, 403);
    app.store.db.prepare('UPDATE accounts SET email_verified=1 WHERE id=?').run(owner);
    assert.equal((await react('like')).body.liked, true);
  } finally { await app.close(); }
});

test('heart and favorites work in the local interface and remain private per account', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const author = (await app.request('/api/register', { method: 'POST', data: { email: 'auteur-coeur@example.test', password: 'mot-de-passe-valide' } })).body.token;
    const admin = (await app.request('/api/register', { method: 'POST', data: { email: 'admin-coeur@example.test', password: 'mot-de-passe-valide' } })).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-coeur@example.test');
    const id = (await app.request('/api/posts', { method: 'POST', token: author, data: { alias: 'Camille', city: 'Lyon', text: 'Nouvelle à aimer' } })).body.id;
    await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    const page = await browser.page(app.origin, "document.querySelector('#feed .post-reactions')");
    const like = '#feed .post-reactions [data-kind=like]';
    const favorite = '#feed .post-reactions [data-kind=favorite]';
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(like)}).getAttribute('aria-label')`), 'J’aime (0) — publication de Camille : Nouvelle à aimer');
    await page.click(like);
    assert.match(await page.text('#status'), /Connectez-vous/);
    assert.equal(await page.evaluate("document.activeElement.id"), 'email');
    await page.fill('#email', 'coeur@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden && document.querySelector('#feed .post-reactions [data-kind=like]')");
    assert.equal(await page.evaluate("[...document.querySelectorAll('#feed .post-controls button')].find(button => button.textContent === 'Signaler').getAttribute('aria-label')"), 'Signaler — publication de Camille : Nouvelle à aimer');
    await page.click(like);
    await page.wait("document.querySelector('#feed .post-reactions [data-kind=like]').getAttribute('aria-pressed') === 'true'");
    assert.match(await page.text(like), /J’aime \(1\)/);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(like)}).getAttribute('aria-label')`), 'J’aime (1) — publication de Camille : Nouvelle à aimer');
    await page.click(favorite);
    await page.wait("document.querySelector('#feed .post-reactions [data-kind=favorite]')?.getAttribute('aria-pressed') === 'true'");
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(favorite)}).getAttribute('aria-label')`), 'Retirer des favoris — publication de Camille : Nouvelle à aimer');
    await page.click('#my-favorites summary');
    await page.wait("document.getElementById('favorites-list').textContent.includes('Nouvelle à aimer')");
    assert.equal(await page.evaluate("document.querySelector('#favorites-list [data-kind=like]').getAttribute('aria-pressed')"), 'true');
    assert.equal(await page.evaluate("document.querySelector('#favorites-list [data-kind=like]').getAttribute('aria-label')"), 'J’aime (1) — publication de Camille : Nouvelle à aimer');
    await page.click('#favorites-list [data-kind=favorite]');
    await page.wait("document.getElementById('favorites-status').textContent.includes('pas encore de favoris')");
    assert.equal(await page.evaluate("document.activeElement.parentElement.id"), 'my-favorites');
    assert.equal(await page.evaluate("document.querySelector('#feed .post-reactions [data-kind=favorite]').getAttribute('aria-pressed')"), 'false');
    await page.click(favorite);
    await page.wait("document.getElementById('favorites-list').textContent.includes('Nouvelle à aimer')");
    await page.evaluate(`window.originalFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await window.originalFetch(...args);
        if (args[0] === '/api/favorites') {
          window.favoritesWaiting = true;
          await new Promise(resolve => { window.releaseFavorites = resolve; });
        }
        return response;
      }`);
    await page.click('#favorites-refresh');
    await page.wait('window.favoritesWaiting === true');
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    await page.evaluate('window.fetch = window.originalFetch; window.releaseFavorites()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#favorites-list'), '');
    assert.equal(await page.evaluate("document.querySelector('#feed .post-reactions [data-kind=like]').getAttribute('aria-pressed')"), 'false');
    await page.fill('#email', 'coeur@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("document.querySelector('#feed .post-reactions [data-kind=favorite]')?.getAttribute('aria-pressed') === 'true'");
    assert.equal(await page.evaluate("document.querySelector('#feed .post-reactions [data-kind=like]').getAttribute('aria-pressed')"), 'true');
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    await page.fill('#email', 'autre-coeur@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden && document.querySelector('#feed .post-reactions [data-kind=like]')");
    assert.equal(await page.evaluate("document.querySelector('#feed .post-reactions [data-kind=like]').getAttribute('aria-pressed')"), 'false');
    assert.match(await page.text(like), /J’aime \(1\)/);
    await page.click('#my-favorites summary');
    await page.wait("document.getElementById('favorites-status').textContent.includes('pas encore de favoris')");
  } finally { await browser.close(); await app.close(); }
});

test('reaction labels distinguish publications by the same author and truncate long text safely', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'lecteur-actions@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('lecteur-actions@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'published',?)");
    insert.run('label-1', owner, 'Camille', 'Lyon', 'Une première nouvelle', '2027-01-01');
    insert.run('label-2', owner, 'Camille', 'Lyon', '😊'.repeat(61), '2027-01-01');
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.wait("document.querySelectorAll('#feed .post').length === 2");
    const labels = await page.evaluate("[...document.querySelectorAll('#feed [data-kind=like]')].map(button => button.getAttribute('aria-label'))");
    assert.ok(labels.includes('J’aime (0) — publication de Camille : Une première nouvelle'));
    assert.ok(labels.includes(`J’aime (0) — publication de Camille : ${'😊'.repeat(60)}…`));
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('refreshing the feed cannot duplicate a pending reaction', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const author = (await app.request('/api/register', { method: 'POST', data: { email: 'auteur-attente@example.test', password: 'mot-de-passe-valide' } })).body.token;
    const admin = (await app.request('/api/register', { method: 'POST', data: { email: 'admin-attente@example.test', password: 'mot-de-passe-valide' } })).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-attente@example.test');
    const id = (await app.request('/api/posts', { method: 'POST', token: author, data: { alias: 'Camille', city: 'Lyon', text: 'Nouvelle locale' } })).body.id;
    await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    const page = await browser.page(app.origin, "document.querySelector('#feed .post-reactions')");
    await page.click('#account-details summary');
    await page.fill('#email', 'membre-attente@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden && document.querySelector('#feed .post-reactions')");
    await page.evaluate(`window.originalFetch = window.fetch;
      window.fetch = async (...args) => {
        if (args[0].endsWith('/reaction')) {
          window.reactionWaiting = true;
          await new Promise(resolve => { window.releaseReaction = resolve; });
        }
        return window.originalFetch(...args);
      }`);
    await page.click('#feed .post-reactions [data-kind=like]');
    await page.wait('window.reactionWaiting === true');
    await page.click('#refresh-feed');
    await page.wait("document.querySelector('#feed .post-reactions [data-kind=like]')?.disabled");
    assert.equal(await page.evaluate("document.querySelector('#feed .post-city-button').disabled"), false);
    assert.equal(await page.evaluate("[...document.querySelectorAll('#feed .post-controls button')].find(button => button.textContent === 'Signaler').disabled"), false);
    await page.evaluate('window.releaseReaction()');
    await page.wait("document.querySelector('#feed .post-reactions [data-kind=like]')?.getAttribute('aria-pressed') === 'true'");
    assert.equal(await page.evaluate("document.querySelector('#feed .post-reactions [data-kind=like]').disabled"), false);
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM post_likes').get().count, 1);
  } finally { await browser.close(); await app.close(); }
});

test('the common feed combines moderated messages, photos, videos and event announcements', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const member = (await signup('fil-commun@example.test')).body.token;
    const admin = (await signup('fil-commun-admin@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('fil-commun-admin@example.test');
    const metadata = { alias: 'Camille', city: 'Lyon', text: 'Nouvelle avec média', type: 'local' };
    const upload = (route, type, content, values = metadata) => fetch(`${app.origin}${route}`, { method: 'POST',
      headers: { Origin: app.origin, Authorization: `Bearer ${member}`, 'Content-Type': type,
        'X-Post-Metadata': encodeURIComponent(JSON.stringify(values)) }, body: content });
    const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64');
    const video = fs.readFileSync(path.join(__dirname, '..', 'media', 'exemple-1.webm'));
    const message = (await app.request('/api/posts', { method: 'POST', token: member, data: metadata })).body.id;
    const event = (await app.request('/api/events', { method: 'POST', token: member, data: {
      alias: 'Camille', city: 'Lyon', title: 'Rencontre', date: '2027-03-12', description: 'Un moment convivial.'
    } })).body.id;
    const image = (await (await upload('/api/images', 'image/png', photo)).json()).id;
    const film = (await (await upload('/api/videos', 'video/webm', video)).json()).id;
    const service = (await app.request('/api/posts', { method: 'POST', token: member, data: { ...metadata, topic: 'service' } })).body.id;
    const troc = (await app.request('/api/posts', { method: 'POST', token: member, data: { ...metadata, topic: 'troc' } })).body.id;
    const servicePhoto = (await (await upload('/api/images', 'image/png', photo, { ...metadata, topic: 'service' })).json()).id;
    const ids = [message, event, image, film, service, troc, servicePhoto];
    assert.equal((await app.request('/api/posts', { method: 'POST', token: member, data: { ...metadata, topic: 'inconnu' } })).status, 400);
    assert.equal((await upload('/api/images', 'image/png', photo, { ...metadata, topic: 'inconnu' })).status, 400);
    assert.deepEqual((await app.request('/api/posts')).body.posts, []);
    for (const id of ids) await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    const posts = (await app.request('/api/posts')).body.posts;
    assert.deepEqual(new Set(posts.map(post => post.id)), new Set(ids));
    assert.equal(posts.find(post => post.id === image).has_image, 1);
    assert.equal(posts.find(post => post.id === film).has_video, 1);
    assert.equal(posts.find(post => post.id === event).event_date, '2027-03-12');
    for (const [format, expected] of [['photo', [image, servicePhoto]], ['video', [film]], ['event', [event]],
      ['service', [service, servicePhoto]], ['troc', [troc]]]) {
      const filtered = (await app.request(`/api/posts?format=${format}&type=local&city=lyon`)).body.posts;
      assert.deepEqual(new Set(filtered.map(post => post.id)), new Set(expected));
    }
    assert.equal((await app.request('/api/posts?format=unknown')).status, 400);
    assert.equal((await app.request('/api/posts?format=video&format=photo')).status, 400);
    assert.equal((await app.request('/api/posts?format=')).status, 400);
    assert.equal((await app.request('/api/my-posts', { token: member })).body.posts.find(post => post.id === service).topic, 'service');
    assert.equal((await app.request('/api/admin/posts', { token: admin })).body.posts.find(post => post.id === troc).topic, 'troc');
    const viewer = (await app.request('/api/register', { method: 'POST', data: { email: 'fil-formats-lecteur@example.test', password: 'mot-de-passe-valide' } })).body.token;
    await app.request(`/api/posts/${service}/follow`, { method: 'POST', token: viewer, data: { active: true } });
    const followed = (await app.request('/api/posts?following=1&format=service', { token: viewer })).body.posts;
    assert.deepEqual(new Set(followed.map(post => post.id)), new Set([service, servicePhoto]));
  } finally { await app.close(); }
});

test('feed retries failed loads without losing filters or repeating publications', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'fil-reessai@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('fil-reessai@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,category,topic) VALUES (?,?,?,?,?,'published',?,?,?)");
    for (let i = 0; i < 102; i++) insert.run(`retry-feed-${i}`, owner, 'Camille', 'Lyon', `Nouvelle ${i}`, '2027-01-01', 'bal', 'service');
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.wait("document.querySelectorAll('#feed .post').length === 100");
    await page.click('#feed-tools summary');
    await page.select('#feed-format', 'service');
    await page.wait("document.getElementById('feed-count').textContent.includes('100 publications')");
    await page.evaluate(`(() => {
      const original = window.fetch;
      window.failNextFeed = true;
      window.fetch = (...args) => {
        if (window.failNextFeed && typeof args[0] === 'string' && args[0].startsWith('/api/posts')) {
          window.failNextFeed = false;
          return Promise.reject(new TypeError('Hors ligne'));
        }
        return original(...args);
      };
    })()`);
    await page.select('#feed-category', 'bal');
    await page.wait("document.getElementById('feed-first').textContent.includes('Réessayer le chargement')");
    assert.match(await page.text('#feed-scope'), /Bals.*Services entre voisins/);
    await page.clickText('#feed-first', 'Réessayer le chargement');
    await page.wait("document.querySelectorAll('#feed .post').length === 100");
    assert.equal(await page.evaluate("document.activeElement.id"), 'feed-title');
    assert.equal(await page.evaluate("document.getElementById('feed-format').value"), 'service');
    assert.equal(await page.evaluate("document.getElementById('feed-category').value"), 'bal');
    await page.evaluate('window.failNextFeed = true');
    await page.click('#load-more');
    await page.wait("document.getElementById('feed-count').textContent.includes('Impossible')");
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .post').length"), 100);
    assert.equal(await page.evaluate("document.getElementById('load-more').disabled"), false);
    await page.click('#load-more');
    await page.wait("document.querySelectorAll('#feed .post').length === 102");
    assert.equal(await page.evaluate("new Set([...document.querySelectorAll('#feed .post p')].map(p => p.textContent)).size"), 102);
    await page.click('#refresh-feed');
    await page.wait("document.querySelectorAll('#feed .post').length === 100 && !document.getElementById('load-more').hidden");
    const cursor = (await app.request('/api/posts?format=service&category=bal')).body.nextCursor;
    app.store.db.prepare("UPDATE posts SET status='removed' WHERE id=?").run(cursor);
    await page.click('#load-more');
    await page.wait("document.getElementById('status').textContent.includes('Le fil a changé')");
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .post').length"), 100);
    assert.match(await page.text('#feed-scope'), /Bals.*Services entre voisins/);
    assert.equal(await page.evaluate("document.getElementById('load-more').hidden"), false);
    await page.click('#load-more');
    await page.wait("document.querySelectorAll('#feed .post').length === 101");
    assert.equal(await page.evaluate("new Set([...document.querySelectorAll('#feed .post p')].map(p => p.textContent)).size"), 101);
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('feed format filters before pagination and never infers old service announcements', async () => {
  const app = await setup();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'formats-pages@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('formats-pages@example.test').id;
    const insert = app.store.db.prepare('INSERT INTO posts(id,owner_id,alias,city,text,status,created_at,topic) VALUES (?,?,?,?,?,?,?,?)');
    for (let i = 0; i < 205; i++) {
      insert.run(`format-${String(i).padStart(3, '0')}`, owner, 'Camille', 'Lyon', 'Service proposé', 'published', '2026-01-01', i % 2 ? null : 'service');
    }
    insert.run('format-pending', owner, 'Camille', 'Lyon', 'En attente', 'pending', '2026-01-01', 'service');
    const first = (await app.request('/api/posts?format=service&city=lyon&sort=oldest')).body;
    assert.equal(first.posts.length, 100);
    const last = (await app.request(`/api/posts?format=service&city=lyon&sort=oldest&before=${first.nextCursor}`)).body;
    assert.equal(last.posts.length, 3);
    const posts = [...first.posts, ...last.posts];
    assert.equal(new Set(posts.map(post => post.id)).size, 103);
    assert.ok(posts.every(post => post.topic === 'service'));
    assert.equal((await app.request('/api/posts?q=Service%20propos%C3%A9')).body.posts.length, 100);
  } finally { await app.close(); }
});

test('following is private, account-based and limited to published posts', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const author = (await signup('auteur-suivi@example.test')).body.token;
    const viewer = (await signup('lecteur-suivi@example.test')).body.token;
    const other = (await signup('autre-suivi@example.test')).body.token;
    const admin = (await signup('admin-suivi@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-suivi@example.test');
    const create = (token, alias, text) => app.request('/api/posts', { method: 'POST', token, data: { alias, city: 'Lyon', text } });
    const first = (await create(author, 'Camille', 'Première nouvelle')).body.id;
    const second = (await create(author, 'Autre pseudo', 'Deuxième nouvelle')).body.id;
    const pending = (await create(author, 'Camille', 'En attente')).body.id;
    const outsider = (await create(other, 'Alex', 'Autre personne')).body.id;
    for (const id of [first, second, outsider]) await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    const follow = (token, id, active) => app.request(`/api/posts/${id}/follow`, { method: 'POST', token, data: { active } });
    assert.equal((await app.request('/api/posts?following=1')).status, 401);
    assert.equal((await app.request('/api/posts?following=0', { token: viewer })).status, 400);
    assert.equal((await follow(viewer, pending, true)).status, 404);
    assert.equal((await follow(author, first, true)).status, 400);
    assert.equal((await follow(viewer, first, true)).status, 200);
    assert.equal((await follow(viewer, second, true)).status, 200);
    assert.equal((await app.request('/api/following', { token: viewer })).body.follows.length, 1);
    assert.equal((await app.request('/api/following', { token: other })).body.follows.length, 0);
    const followed = (await app.request('/api/posts?following=1', { token: viewer })).body.posts;
    assert.deepEqual(new Set(followed.map(post => post.id)), new Set([first, second]));
    assert.ok(followed.every(post => post.following === true && post.own === false && !('owner_id' in post)));
    assert.equal((await app.request('/api/posts', { token: other })).body.posts.find(post => post.id === first).following, false);
    assert.equal((await app.request('/api/posts', { token: author })).body.posts.find(post => post.id === first).own, true);
    await app.request(`/api/admin/posts/${first}`, { method: 'POST', token: admin, data: { action: 'remove' } });
    await app.request(`/api/admin/posts/${second}`, { method: 'POST', token: admin, data: { action: 'remove' } });
    const relationship = (await app.request('/api/following', { token: viewer })).body.follows[0];
    assert.equal(relationship.alias, null);
    assert.equal((await app.request(`/api/following/${relationship.id}`, { method: 'DELETE', token: other })).status, 404);
    assert.equal((await app.request(`/api/following/${relationship.id}`, { method: 'DELETE', token: viewer })).status, 200);
    assert.equal((await app.request('/api/following', { token: viewer })).body.follows.length, 0);
  } finally { await app.close(); }
});

test('followed feed filters before pagination', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const viewer = (await signup('suivis-pages@example.test')).body.token;
    await signup('suivis-auteur@example.test');
    await signup('suivis-autre@example.test');
    const getId = email => app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get(email).id;
    const author = getId('suivis-auteur@example.test');
    const follower = getId('suivis-pages@example.test');
    const other = getId('suivis-autre@example.test');
    app.store.db.prepare('INSERT INTO account_follows(id,follower_id,followed_id,created_at) VALUES (?,?,?,?)').run(randomUUID(), follower, author, '2026-01-01');
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'published',?)");
    for (let i = 0; i < 105; i++) {
      insert.run(`followed-${String(i).padStart(3, '0')}`, author, 'Camille', 'Lyon', 'Nouvelle', '2026-01-01');
      insert.run(`outsider-${String(i).padStart(3, '0')}`, other, 'Alex', 'Lyon', 'Autre', '2026-01-01');
    }
    const first = (await app.request('/api/posts?following=1', { token: viewer })).body;
    assert.equal(first.posts.length, 100);
    const second = (await app.request(`/api/posts?following=1&before=${first.nextCursor}`, { token: viewer })).body;
    assert.equal(second.posts.length, 5);
    assert.equal(new Set([...first.posts, ...second.posts].map(post => post.id)).size, 105);
    assert.ok([...first.posts, ...second.posts].every(post => post.alias === 'Camille'));
  } finally { await app.close(); }
});

test('members follow authors and manage their subscriptions in the interface', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const password = 'mot-de-passe-valide';
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password } });
    const author = (await signup('auteur-suivi-ui@example.test')).body.token;
    await signup('lecteur-suivi-ui@example.test');
    const admin = (await signup('admin-suivi-ui@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-suivi-ui@example.test');
    for (const alias of ['Camille', 'Autre pseudo']) {
      const id = (await app.request('/api/posts', { method: 'POST', token: author, data: { alias, city: 'Lyon', text: 'Bonjour' } })).body.id;
      await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    }
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.wait("document.querySelectorAll('#feed .post').length === 2");
    await page.click('[data-filter=suivis]');
    assert.equal(await page.evaluate("document.getElementById('account-details').open && document.activeElement.id === 'email'"), true);
    assert.equal(await page.evaluate("document.querySelector('[data-filter=tous]').getAttribute('aria-pressed')"), 'true');
    await page.fill('#email', 'lecteur-suivi-ui@example.test');
    await page.fill('#password', password);
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden && document.querySelectorAll('#feed .post-follow').length === 2");
    await page.click('#feed .post-follow');
    await page.wait("document.querySelectorAll('#feed .post-follow[aria-pressed=true]').length === 2");
    await page.click('[data-filter=suivis]');
    await page.wait("document.querySelectorAll('#feed .post').length === 2 && document.getElementById('feed-scope').textContent.includes('personnes suivies')");
    await page.click('#my-following summary');
    await page.wait("document.querySelector('#following-list .following-remove')");
    await page.click('#following-list .following-remove');
    await page.wait("document.getElementById('following-status').textContent.includes('encore personne') && document.querySelector('.empty-feed')");
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate("document.querySelector('[data-filter=tous]').getAttribute('aria-pressed')"), 'true');
    assert.equal(await page.evaluate("document.getElementById('following-list').children.length"), 0);
  } finally { await browser.close(); await app.close(); }
});

test('profile photos stay private until approved and can be replaced or removed', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const member = (await signup('profil@example.test')).body.token;
    const other = (await signup('autre-profil@example.test')).body.token;
    const admin = (await signup('admin-profil@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-profil@example.test');
    const created = await app.request('/api/posts', { method: 'POST', token: member, data: { alias: 'Camille', city: 'Lyon', text: 'Bonjour' } });
    const id = created.body.id;
    const getImage = (route, token) => fetch(app.origin + route, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64');
    const replacement = Buffer.concat([photo, Buffer.from('nouvelle')]);
    const upload = (token, content, type = 'image/png') => fetch(`${app.origin}/api/profile-photo`, {
      method: 'POST', headers: { Origin: app.origin, Authorization: `Bearer ${token}`, 'Content-Type': type }, body: content
    });
    assert.equal((await upload(member, photo, 'text/plain')).status, 415);
    assert.equal((await upload(member, Buffer.from('not an image'))).status, 400);
    assert.equal((await upload(member, Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
    assert.equal((await upload(member, photo)).status, 201);
    assert.deepEqual((await app.request('/api/profile-photo', { token: member })).body, { published: false, pending: true });
    assert.equal((await getImage('/api/profile-photo/pending', other)).status, 404);
    assert.equal((await getImage('/api/profile-photo/pending')).status, 401);
    assert.equal((await app.request('/api/admin/profile-photos', { token: member })).status, 403);
    const first = (await app.request('/api/admin/profile-photos', { token: admin })).body.photos[0].id;
    assert.equal((await getImage(`/api/admin/profile-photos/${first}`, other)).status, 403);
    assert.deepEqual(Buffer.from(await (await getImage(`/api/admin/profile-photos/${first}`, admin)).arrayBuffer()), photo);
    assert.equal((await getImage(`/api/posts/${id}/profile-photo`)).status, 404);
    await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    assert.equal((await getImage(`/api/posts/${id}/profile-photo`)).status, 404);
    assert.equal((await app.request('/api/posts')).body.posts[0].has_profile_photo, undefined);
    assert.equal((await app.request(`/api/admin/profile-photos/${first}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    assert.equal((await app.request('/api/posts')).body.posts[0].has_profile_photo, 1);
    assert.deepEqual(Buffer.from(await (await getImage(`/api/posts/${id}/profile-photo`)).arrayBuffer()), photo);
    assert.equal((await upload(member, replacement)).status, 201);
    assert.deepEqual((await app.request('/api/profile-photo', { token: member })).body, { published: true, pending: true });
    assert.deepEqual(Buffer.from(await (await getImage(`/api/posts/${id}/profile-photo`)).arrayBuffer()), photo);
    const pending = (await app.request('/api/admin/profile-photos', { token: admin })).body.photos.find(item => item.status === 'pending').id;
    assert.equal((await upload(member, photo)).status, 201);
    assert.equal((await app.request(`/api/admin/profile-photos/${pending}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 409);
    const latest = (await app.request('/api/admin/profile-photos', { token: admin })).body.photos.find(item => item.status === 'pending').id;
    assert.equal((await app.request(`/api/admin/profile-photos/${latest}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    assert.equal((await getImage(`/api/admin/profile-photos/${first}`, admin)).status, 404);
    assert.equal((await app.request(`/api/admin/profile-photos/${latest}`, { method: 'POST', token: admin, data: { action: 'remove' } })).status, 200);
    assert.equal((await getImage(`/api/posts/${id}/profile-photo`)).status, 404);
    assert.equal((await upload(member, replacement)).status, 201);
    assert.equal((await app.request('/api/profile-photo', { method: 'DELETE', token: member })).status, 200);
    assert.deepEqual((await app.request('/api/profile-photo', { token: member })).body, { published: false, pending: false });
  } finally { await app.close(); }
});

test('profile moderation and followed accounts paginate without exposing account identifiers', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const admin = (await signup('pagination-profils-admin@example.test')).body.token;
    const viewer = (await signup('pagination-profils-membre@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('pagination-profils-admin@example.test');
    const follower = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('pagination-profils-membre@example.test').id;
    const createAccount = app.store.db.prepare('INSERT INTO accounts(id,email,password_salt,password_hash,created_at) VALUES (?,?,?,?,?)');
    const createPhoto = app.store.db.prepare("INSERT INTO profile_photos(id,account_id,status,content_type,content,created_at) VALUES (?,?,'pending','image/png',?,?)");
    const createFollow = app.store.db.prepare('INSERT INTO account_follows(id,follower_id,followed_id,created_at) VALUES (?,?,?,?)');
    for (let i = 0; i < 102; i++) {
      const owner = randomUUID();
      createAccount.run(owner, `profil-${i}@example.test`, 'salt', 'hash', '2026-01-01');
      createPhoto.run(randomUUID(), owner, Buffer.from('photo'), '2026-01-01');
      if (i < 22) createFollow.run(randomUUID(), follower, owner, '2026-01-01');
    }
    const first = (await app.request('/api/admin/profile-photos', { token: admin })).body;
    assert.equal(first.photos.length, 100);
    assert.ok(first.photos.every(photo => !('account_id' in photo)));
    const last = (await app.request(`/api/admin/profile-photos?after=${first.nextCursor}`, { token: admin })).body;
    assert.equal(last.photos.length, 2);
    assert.equal(new Set([...first.photos, ...last.photos].map(photo => photo.id)).size, 102);
    const subscriptions = (await app.request('/api/following', { token: viewer })).body;
    assert.equal(subscriptions.follows.length, 20);
    const remaining = (await app.request(`/api/following?before=${subscriptions.nextCursor}`, { token: viewer })).body;
    assert.equal(remaining.follows.length, 2);
    assert.ok([...subscriptions.follows, ...remaining.follows].every(follow => !('followed_id' in follow)));
    await app.request(`/api/following/${subscriptions.nextCursor}`, { method: 'DELETE', token: viewer });
    assert.equal((await app.request(`/api/following?before=${subscriptions.nextCursor}`, { token: viewer })).status, 409);
  } finally { await app.close(); }
});

test('profile photo upload and approval work in the interface', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const password = 'mot-de-passe-valide';
    const member = (await app.request('/api/register', { method: 'POST', data: { email: 'profil-ui@example.test', password } })).body.token;
    const admin = (await app.request('/api/register', { method: 'POST', data: { email: 'admin-profil-ui@example.test', password } })).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-profil-ui@example.test');
    const id = (await app.request('/api/posts', { method: 'POST', token: member, data: { alias: 'Camille', city: 'Lyon', text: 'Bonjour' } })).body.id;
    await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'profil-ui@example.test');
    await page.fill('#password', password);
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#profile-photo summary');
    await page.wait("document.getElementById('profile-photo-status').textContent.includes('pas de photo')");
    await page.evaluate(`(() => {
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII='), c => c.charCodeAt(0));
      const files = new DataTransfer(); files.items.add(new File([bytes], 'profil.png', { type: 'image/png' }));
      document.getElementById('profile-photo-file').files = files.files;
    })()`);
    await page.click('#profile-photo-form button');
    await page.wait("document.getElementById('profile-photo-status').textContent.includes('pas encore visible')");
    assert.equal(await page.evaluate("document.querySelector('#feed .post-avatar img')"), null);
    const moderator = await browser.page(app.origin, "document.readyState === 'complete'");
    await moderator.click('#account-details summary');
    await moderator.fill('#email', 'admin-profil-ui@example.test');
    await moderator.fill('#password', password);
    await moderator.click('#account-form button[type=submit]');
    await moderator.wait("document.querySelector('#profile-moderation article')");
    await moderator.clickText('#profile-moderation', 'Voir la photo');
    await moderator.wait("document.querySelector('#profile-moderation img')");
    await moderator.clickText('#profile-moderation', 'Valider la photo');
    await moderator.wait("document.getElementById('profile-moderation').textContent.includes('Photo validée')");
    await page.click('#refresh-feed');
    await page.wait("document.querySelector('#feed .post-avatar img')?.complete && document.querySelector('#feed .post-avatar img').naturalWidth > 0");
    await page.click('#profile-photo summary');
    await page.click('#profile-photo summary');
    await page.wait("document.getElementById('profile-photo-status').textContent.includes('validée')");
    await page.click('#profile-photo-remove');
    await page.wait("document.getElementById('profile-photo-status').textContent.includes('pas de photo')");
    assert.equal(await page.evaluate("document.querySelector('#feed .post-avatar img')"), null);
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate("document.getElementById('profile-photo-preview').getAttribute('src')"), null);
  } finally { await browser.close(); await app.close(); }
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

test('a late withdrawal refresh does not start requests for the next account', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const password = 'mot-de-passe-valide';
    const first = await app.request('/api/register', { method: 'POST', data: { email: 'retrait-premier@example.test', password } });
    await app.request('/api/register', { method: 'POST', data: { email: 'retrait-second@example.test', password } });
    const post = await app.request('/api/posts', { method: 'POST', token: first.body.token,
      data: { alias: 'Camille', city: 'Lyon', text: 'Nouvelle à retirer', type: 'local' } });
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'retrait-premier@example.test');
    await page.fill('#password', password);
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#my-posts summary');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Nouvelle à retirer')");
    await page.evaluate(`window.originalFetch = window.fetch;
      window.followupRequests = [];
      window.fetch = async (...args) => {
        if (window.trackFollowup && (args[0].startsWith('/api/posts') || args[0].startsWith('/api/favorites'))) {
          window.followupRequests.push(args[0]);
        }
        const response = await window.originalFetch(...args);
        if (args[0] === '/api/my-posts' && !window.withdrawalRefreshWaiting) {
          window.withdrawalRefreshWaiting = true;
          await new Promise(resolve => { window.releaseWithdrawalRefresh = resolve; });
        }
        return response;
      }`);
    await page.clickText('#my-posts-list', 'Retirer ma publication');
    await page.wait('window.withdrawalRefreshWaiting');
    assert.equal(app.store.db.prepare('SELECT status FROM posts WHERE id=?').get(post.body.id).status, 'removed');
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    await page.fill('#email', 'retrait-second@example.test');
    await page.fill('#password', password);
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden && !document.getElementById('load-more').disabled");
    await page.click('#my-favorites summary');
    await page.wait("document.getElementById('favorites-status').textContent.includes('pas encore de favoris')");
    const message = await page.text('#status');
    await page.evaluate('window.trackFollowup = true; window.releaseWithdrawalRefresh()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.deepEqual(await page.evaluate('window.followupRequests'), []);
    assert.equal(await page.text('#status'), message);
    assert.match(await page.text('#favorites-status'), /pas encore de favoris/);
  } finally { await browser.close(); await app.close(); }
});

test('photos remain private until moderation and disappear when removed', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const member = (await signup('member@example.test')).body.token;
    const other = (await signup('other@example.test')).body.token;
    const admin = (await signup('admin@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const content = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64');
    const metadata = encodeURIComponent(JSON.stringify({ alias: 'Camille', city: 'Lyon', text: 'Une photo locale', type: 'local' }));
    const upload = (token, bytes, type = 'image/png', origin = app.origin) => fetch(`${app.origin}/api/images`, {
      method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${token}`, 'Content-Type': type, 'X-Post-Metadata': metadata }, body: bytes
    });
    assert.equal((await upload(member, content, 'image/png', 'https://exemple.test')).status, 403);
    assert.equal((await upload(member, content, 'image/svg+xml')).status, 415);
    assert.equal((await upload(member, Buffer.from('not an image'))).status, 400);
    assert.equal((await upload(member, Buffer.alloc(20 * 1024 * 1024 + 1))).status, 413);
    const response = await upload(member, content);
    assert.equal(response.status, 201);
    const { id } = await response.json();
    const media = `${app.origin}/api/posts/${id}/image`;
    assert.equal((await fetch(media)).status, 401);
    assert.equal((await fetch(media, { headers: { Authorization: `Bearer ${other}` } })).status, 403);
    for (const token of [member, admin]) {
      const preview = await fetch(media, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(preview.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await preview.arrayBuffer()), content);
    }
    assert.equal((await app.request('/api/my-posts', { token: member })).body.posts[0].has_image, 1);
    assert.equal((await app.request('/api/admin/posts', { token: admin })).body.posts[0].has_image, 1);
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
    assert.equal((await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    assert.equal((await app.request('/api/posts')).body.posts[0].has_image, 1);
    assert.deepEqual(Buffer.from(await (await fetch(media)).arrayBuffer()), content);
    assert.equal((await app.request(`/api/my-posts/${id}/withdraw`, { method: 'POST', token: member })).status, 200);
    assert.equal((await fetch(media)).status, 404);
    assert.equal((await fetch(media, { headers: { Authorization: `Bearer ${member}` } })).status, 404);
  } finally { await app.close(); }
});

test('news source links are validated and published only after moderation', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const member = (await signup('member@example.test')).body.token;
    const other = (await signup('other@example.test')).body.token;
    const admin = (await signup('admin@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const data = { alias: 'Camille', city: 'Lyon', text: 'Nouvelle locale', type: 'local' };
    for (const link of ['http://example.org', 'https://u:p@example.org', 'https://127.0.0.1', 'https://foo.local', 'https://example.org:8443']) {
      const result = await app.request('/api/posts', { method: 'POST', token: member, data: { ...data, link } });
      assert.equal(result.status, 400);
      assert.equal(result.body.code, 'source_link');
    }
    const link = 'https://example.org/rencontre';
    const post = await app.request('/api/posts', { method: 'POST', token: member, data: { ...data, link } });
    assert.equal(post.status, 201);
    const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64');
    for (const [route, type, content] of [['images', 'image/png', photo], ['videos', 'video/webm', fs.readFileSync(path.join(__dirname, '..', 'media', 'exemple-1.webm'))]]) {
      const invalid = await fetch(`${app.origin}/api/${route}`, { method: 'POST',
        headers: { Origin: app.origin, Authorization: `Bearer ${member}`, 'Content-Type': type,
          'X-Post-Metadata': encodeURIComponent(JSON.stringify({ ...data, link: 'https://localhost' })) }, body: content });
      assert.equal(invalid.status, 400);
      assert.equal((await invalid.json()).code, 'source_link');
      const upload = await fetch(`${app.origin}/api/${route}`, { method: 'POST',
        headers: { Origin: app.origin, Authorization: `Bearer ${member}`, 'Content-Type': type,
          'X-Post-Metadata': encodeURIComponent(JSON.stringify({ ...data, link })) }, body: content });
      assert.equal(upload.status, 201);
      const { id } = await upload.json();
      assert.equal(app.store.db.prepare('SELECT source_link FROM posts WHERE id=?').get(id).source_link, link);
    }
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
    assert.equal((await app.request('/api/my-posts', { token: other })).body.posts.length, 0);
    assert.equal((await app.request('/api/my-posts', { token: member })).body.posts.find(p => p.id === post.body.id).source_link, link);
    assert.equal((await app.request('/api/admin/posts', { token: admin })).body.posts.find(p => p.id === post.body.id).source_link, link);
    assert.equal((await app.request(`/api/admin/posts/${post.body.id}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    assert.equal((await app.request('/api/posts')).body.posts[0].source_link, link);
    await app.request(`/api/my-posts/${post.body.id}/withdraw`, { method: 'POST', token: member });
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
  } finally { await app.close(); }
});

test('member and administrator see a news source link before and after moderation', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const member = await browser.page(app.origin, "document.readyState === 'complete'");
    await member.click('#account-details summary');
    await member.fill('#email', 'liens@example.test');
    await member.fill('#password', 'mot-de-passe-valide');
    await member.click('#register');
    await member.wait("!document.getElementById('signed-in').hidden");
    await member.fill('#alias', 'Camille');
    await member.fill('#city', 'Lyon');
    await member.fill('#message', 'Nouvelle avec source');
    await member.fill('#post-link', 'https://example.org/rencontre');
    await member.select('#post-topic', 'troc');
    await member.click('#post-preview');
    assert.match(await member.text('#post-preview-link'), /https:\/\/example\.org\/rencontre/);
    await member.click('#post-form button[type=submit]');
    await member.wait("document.getElementById('post-status').textContent.includes('modération')");
    assert.equal(await member.evaluate("document.getElementById('post-link').value"), '');
    await member.click('#my-posts summary');
    await member.wait("document.getElementById('my-posts-list').textContent.includes('https://example.org/rencontre')");
    await member.clickText('#my-posts-list', 'Reprendre ce texte');
    assert.equal(await member.evaluate("document.getElementById('post-link').value"), 'https://example.org/rencontre');
    assert.equal(await member.evaluate("document.getElementById('post-topic').value"), 'troc');
    assert.equal(await member.text('#message-count'), `${'Nouvelle avec source'.length} / 500 caractères`);
    await app.request('/api/register', { method: 'POST', data: { email: 'admin@example.test', password: 'mot-de-passe-valide' } });
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const admin = await browser.page(app.origin, "document.readyState === 'complete'");
    await admin.click('#account-details summary');
    await admin.fill('#email', 'admin@example.test');
    await admin.fill('#password', 'mot-de-passe-valide');
    await admin.click('#account-form button[type=submit]');
    await admin.wait("document.getElementById('moderation').textContent.includes('https://example.org/rencontre')");
    await admin.clickText('#moderation', 'Valider');
    await admin.wait("document.querySelector('#feed a[href=\"https://example.org/rencontre\"]')");
    assert.equal(await admin.evaluate(`(() => { const a = document.querySelector('#feed a[href="https://example.org/rencontre"]');
      return a.target === '_blank' && a.rel.includes('noopener') && a.rel.includes('noreferrer') && a.referrerPolicy === 'no-referrer'
        && a.textContent.includes('example.org'); })()`), true);
  } finally { await browser.close(); await app.close(); }
});

test('media preview stays local and is cleared when changed or signed out', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'apercu@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    for (const id of ['video-file', 'event-file', 'profile-photo-file']) {
      const help = await page.evaluate(`(() => {
        const input = document.getElementById(${JSON.stringify(id)});
        return document.getElementById(input.getAttribute('aria-describedby'))?.textContent;
      })()`);
      assert.match(help, /métadonnées.*date ou une localisation/);
      assert.match(help, /administration avant validation.*publi/);
      assert.match(help, /Vérifiez-les avant l’envoi/);
    }
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.fill('#message', 'Nouvelle locale');
    await page.fill('#post-link', 'https://example.org/source');
    assert.equal(await page.evaluate("document.getElementById('post-remove-media').hidden"), true);
    await page.evaluate(`(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 2; canvas.height = 2;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const files = new DataTransfer(); files.items.add(new File([blob], 'photo.png', { type: 'image/png' }));
      const input = document.getElementById('video-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.click('#post-preview');
    await page.wait("document.getElementById('post-preview-image').naturalWidth === 2");
    assert.equal(await page.evaluate("document.getElementById('post-preview-player').hidden"), true);
    await page.evaluate("window.oldPreviewUrl = document.getElementById('post-preview-image').src");
    await page.click('#post-remove-media');
    assert.equal(await page.evaluate("document.getElementById('video-file').files.length"), 0);
    assert.equal(await page.evaluate("document.getElementById('post-remove-media').hidden"), true);
    assert.equal(await page.evaluate("document.activeElement.id"), 'video-file');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Nouvelle locale');
    assert.equal(await page.evaluate("document.getElementById('post-link').value"), 'https://example.org/source');
    assert.equal(await page.evaluate("fetch(window.oldPreviewUrl).then(() => false, () => true)"), true);
    await page.evaluate(`(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 2; canvas.height = 2;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const files = new DataTransfer(); files.items.add(new File([blob], 'photo.png', { type: 'image/png' }));
      const input = document.getElementById('video-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.click('#post-preview');
    await page.wait("document.getElementById('post-preview-image').naturalWidth === 2");
    await page.evaluate("window.oldPreviewUrl = document.getElementById('post-preview-image').src");
    await page.fill('#message', 'Nouvelle modifiée');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), true);
    assert.equal(await page.evaluate("fetch(window.oldPreviewUrl).then(() => false, () => true)"), true);

    await page.evaluate(`(async () => {
      const blob = await (await fetch('/media/exemple-1.webm')).blob();
      const files = new DataTransfer(); files.items.add(new File([blob], 'video.webm', { type: 'video/webm' }));
      const input = document.getElementById('video-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.click('#post-preview');
    await page.wait("document.getElementById('post-preview-player').readyState >= 1");
    assert.equal(await page.evaluate("document.getElementById('post-preview-image').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('post-preview-player').controls"), true);
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM posts').get().count, 0);
    assert.equal(page.requests.some(request => request.method === 'POST' && /\/api\/(?:posts|images|videos)$/.test(request.url)), false);
    await page.evaluate(`(() => {
      const files = new DataTransfer(); files.items.add(new File(['x'], 'document.txt', { type: 'text/plain' }));
      const input = document.getElementById('video-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.click('#post-preview');
    assert.match(await page.text('#post-status'), /Choisissez une photo/);
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), true);
    await page.evaluate(`(() => {
      const files = new DataTransfer(); files.items.add(new File([new Uint8Array(20 * 1024 * 1024 + 1)], 'grosse.png', { type: 'image/png' }));
      const input = document.getElementById('video-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.click('#post-preview');
    assert.match(await page.text('#post-status'), /trop volumineux/);
    await page.evaluate(`(async () => {
      const blob = await (await fetch('/media/exemple-1.webm')).blob();
      const files = new DataTransfer(); files.items.add(new File([blob], 'video.webm', { type: 'video/webm' }));
      const input = document.getElementById('video-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.click('#post-preview');
    await page.wait("document.getElementById('post-preview-player').readyState >= 1");
    await page.evaluate("window.oldPreviewUrl = document.getElementById('post-preview-player').src");
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate("document.getElementById('post-preview-player').getAttribute('src')"), null);
    assert.equal(await page.evaluate("fetch(window.oldPreviewUrl).then(() => false, () => true)"), true);
  } finally { await browser.close(); await app.close(); }
});

test('unreadable media previews show a warning without losing the draft', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'erreur-apercu@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.fill('#message', 'Nouvelle locale');
    await page.fill('#post-link', 'https://example.org/source');
    for (const [name, type, selector] of [['photo.png', 'image/png', 'post-preview-image'], ['film.webm', 'video/webm', 'post-preview-player']]) {
      await page.evaluate(`(() => {
        const files = new DataTransfer();
        files.items.add(new File(['contenu illisible'], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
        const input = document.getElementById('video-file'); input.files = files.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await page.click('#post-preview');
      await page.wait("!document.getElementById('post-preview-media-error').hidden");
      assert.match(await page.text('#post-preview-media-error'), /Impossible d’afficher ce fichier/);
      assert.equal(await page.evaluate(`document.getElementById(${JSON.stringify(selector)}).hidden`), true);
      assert.equal(await page.evaluate("document.getElementById('message').value"), 'Nouvelle locale');
      assert.equal(await page.evaluate("document.getElementById('post-link').value"), 'https://example.org/source');
      assert.equal(await page.evaluate("document.getElementById('video-file').files.length"), 1);
    }
    await page.evaluate("window.oldMedia = document.getElementById('post-preview-player')");
    await page.evaluate(`(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 2; canvas.height = 2;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const files = new DataTransfer(); files.items.add(new File([blob], 'photo.png', { type: 'image/png' }));
      const input = document.getElementById('video-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.click('#post-preview');
    await page.wait("document.getElementById('post-preview-image').naturalWidth === 2");
    await page.evaluate("window.oldMedia.dispatchEvent(new Event('error'))");
    assert.equal(await page.evaluate("document.getElementById('post-preview-media-error').hidden"), true);
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM posts').get().count, 0);
    await page.click('#post-remove-media');
    assert.equal(await page.text('#post-preview-media-error'), '');
  } finally { await browser.close(); await app.close(); }
});

test('removing a file does not cancel an upload already in progress', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'upload@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.fill('#message', 'Photo du quartier');
    await page.evaluate(`(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 2; canvas.height = 2;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const files = new DataTransfer(); files.items.add(new File([blob], 'photo.png', { type: 'image/png' }));
      const input = document.getElementById('video-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      window.originalFetch = window.fetch;
      window.fetch = async (...args) => {
        if (args[0] === '/api/images' && args[1]?.method === 'POST') {
          window.uploadWaiting = true;
          await new Promise(resolve => { window.releaseUpload = resolve; });
        }
        return window.originalFetch(...args);
      };
    })()`);
    await page.click('#post-form button[type=submit]');
    await page.wait('window.uploadWaiting === true');
    await page.click('#post-remove-media');
    assert.match(await page.text('#post-status'), /envoi déjà commencé ne peut pas être annulé/);
    await page.evaluate('window.releaseUpload()');
    await page.wait("document.getElementById('post-status').textContent.includes('Message envoyé à la modération')");
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM post_images').get().count, 1);
    assert.equal(await page.evaluate("document.getElementById('video-file').files.length"), 0);
    assert.equal(await page.evaluate("document.getElementById('post-remove-media').hidden"), true);
  } finally { await browser.close(); await app.close(); }
});

test('feed reports unreadable media and clears the message when it becomes available', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'media-erreur@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('media-erreur@example.test').id;
    const imageId = '95d5bb0a-0000-4000-8000-000000000001';
    const videoId = '95d5bb0a-0000-4000-8000-000000000002';
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'published',?)");
    insert.run(imageId, owner, 'Camille', 'Lyon', 'Photo', '2027-01-01');
    insert.run(videoId, owner, 'Camille', 'Lyon', 'Vidéo', '2027-01-01');
    app.store.db.prepare("INSERT INTO post_images(post_id,content_type,content) VALUES (?,'image/png',?)").run(imageId, Buffer.from('incorrect'));
    app.store.db.prepare("INSERT INTO post_videos(post_id,content_type,content) VALUES (?,'video/webm',?)").run(videoId, Buffer.from('incorrect'));
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.wait("document.querySelector('#feed .post > img') && document.querySelector('#feed .post > video')");
    await page.evaluate("document.querySelector('#feed .post > img').scrollIntoView(); document.querySelector('#feed .post > video').load()");
    await page.wait("document.querySelector('#feed .post > img + .media-status').textContent.includes('Impossible d’afficher la photo')");
    await page.wait("document.querySelector('#feed .post > video + .media-status').textContent.includes('Impossible d’afficher la vidéo')");
    assert.equal(await page.evaluate("document.querySelector('#feed .post > img + .media-status').getAttribute('role')"), 'status');
    const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64');
    app.store.db.prepare('UPDATE post_images SET content=? WHERE post_id=?').run(photo, imageId);
    app.store.db.prepare('UPDATE post_videos SET content=? WHERE post_id=?').run(fs.readFileSync(path.join(__dirname, '..', 'media', 'exemple-1.webm')), videoId);
    await page.evaluate("document.querySelector('#feed .post > img').src += '?retry=1'; document.querySelector('#feed .post > video').src += '?retry=1'; document.querySelector('#feed .post > video').load()");
    await page.wait("document.querySelector('#feed .post > img').naturalWidth > 0 && !document.querySelector('#feed .post > img + .media-status').textContent");
    await page.wait("document.querySelector('#feed .post > video').readyState >= 2 && !document.querySelector('#feed .post > video + .media-status').textContent");
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('private media reports decoding errors in tracking and moderation and can be retried', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'media-prive@example.test', password: 'mot-de-passe-valide' } });
    await app.request('/api/register', { method: 'POST', data: { email: 'media-admin@example.test', password: 'mot-de-passe-valide' } });
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('media-admin@example.test');
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('media-prive@example.test').id;
    const imageId = '95d5bb0a-0000-4000-8000-000000000003';
    const videoId = '95d5bb0a-0000-4000-8000-000000000004';
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'pending',?)");
    insert.run(imageId, owner, 'Camille', 'Lyon', 'Photo privée', '2027-01-01');
    insert.run(videoId, owner, 'Camille', 'Lyon', 'Vidéo privée', '2027-01-01');
    app.store.db.prepare("INSERT INTO post_images(post_id,content_type,content) VALUES (?,'image/png',?)").run(imageId, Buffer.from('incorrect'));
    app.store.db.prepare("INSERT INTO post_videos(post_id,content_type,content) VALUES (?,'video/webm',?)").run(videoId, Buffer.from('incorrect'));
    const login = async email => {
      const page = await browser.page(app.origin, "document.readyState === 'complete'");
      await page.click('#account-details summary');
      await page.fill('#email', email);
      await page.fill('#password', 'mot-de-passe-valide');
      await page.click('#account-form button[type=submit]');
      await page.wait("!document.getElementById('signed-in').hidden");
      return page;
    };
    const member = await login('media-prive@example.test');
    await member.click('#my-posts summary');
    await member.wait("document.getElementById('my-posts-list').textContent.includes('Photo privée')");
    await member.clickText('#my-posts-list', 'Voir ma photo');
    await member.clickText('#my-posts-list', 'Voir ma vidéo');
    await member.wait("document.querySelector('#my-posts-list img + .media-status')?.textContent.includes('Impossible d’afficher la photo')");
    await member.wait("document.querySelector('#my-posts-list video + .media-status')?.textContent.includes('Impossible d’afficher la vidéo')");
    assert.equal(await member.evaluate("document.querySelector('#my-posts-list img + .media-status').getAttribute('role')"), 'status');
    assert.match(await member.text('#my-posts-list'), /Réessayez avec le bouton/);
    await member.evaluate(`window.oldPrivatePhoto = document.querySelector('#my-posts-list img').src;
      window.revokedPrivateMedia = []; window.originalRevokePrivate = URL.revokeObjectURL;
      URL.revokeObjectURL = url => { window.revokedPrivateMedia.push(url); window.originalRevokePrivate(url); };
      window.originalPrivateFetch = window.fetch;
      window.fetch = (...args) => args[0] === '/api/posts/${imageId}/image'
        ? Promise.resolve(new Response('', { status: 503 })) : window.originalPrivateFetch(...args)`);
    await member.clickText('#my-posts-list', 'Voir ma photo');
    await member.wait("document.getElementById('my-posts-status').textContent.includes('Impossible de charger la photo')");
    assert.equal(await member.evaluate("document.querySelector('#my-posts-list img').src === window.oldPrivatePhoto"), true);
    assert.match(await member.text('#my-posts-list'), /Impossible d’afficher la photo/);
    await member.evaluate('window.fetch = window.originalPrivateFetch');
    const admin = await login('media-admin@example.test');
    await admin.wait("document.getElementById('moderation').textContent.includes('Photo privée')");
    await admin.clickText('#moderation', 'Voir la photo');
    await admin.clickText('#moderation', 'Voir la vidéo');
    await admin.wait("document.querySelector('#moderation img + .media-status')?.textContent.includes('Impossible d’afficher la photo')");
    await admin.wait("document.querySelector('#moderation video + .media-status')?.textContent.includes('Impossible d’afficher la vidéo')");
    const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64');
    app.store.db.prepare('UPDATE post_images SET content=? WHERE post_id=?').run(photo, imageId);
    app.store.db.prepare('UPDATE post_videos SET content=? WHERE post_id=?').run(fs.readFileSync(path.join(__dirname, '..', 'media', 'exemple-1.webm')), videoId);
    await member.clickText('#my-posts-list', 'Voir ma photo');
    await member.clickText('#my-posts-list', 'Voir ma vidéo');
    await member.wait("document.querySelector('#my-posts-list img')?.naturalWidth > 0 && !document.querySelector('#my-posts-list img + .media-status').textContent");
    await member.wait("document.querySelector('#my-posts-list video')?.readyState >= 2 && !document.querySelector('#my-posts-list video + .media-status').textContent");
    assert.equal(await member.evaluate("window.revokedPrivateMedia.includes(window.oldPrivatePhoto)"), true);
    assert.equal(await member.text('#my-posts-status'), '');
    await admin.clickText('#moderation', 'Voir la photo');
    await admin.clickText('#moderation', 'Voir la vidéo');
    await admin.wait("document.querySelector('#moderation img')?.naturalWidth > 0 && !document.querySelector('#moderation img + .media-status').textContent");
    await admin.wait("document.querySelector('#moderation video')?.readyState >= 2 && !document.querySelector('#moderation video + .media-status').textContent");
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
    assert.deepEqual(member.errors, []);
    assert.deepEqual(admin.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('local interface submits and displays a moderated photo', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const member = await browser.page(app.origin, "document.readyState === 'complete'");
    await member.click('#account-details summary');
    await member.fill('#email', 'photo@example.test');
    await member.fill('#password', 'mot-de-passe-valide');
    await member.click('#register');
    await member.wait("!document.getElementById('signed-in').hidden");
    await member.fill('#alias', 'Camille');
    await member.fill('#city', 'Lyon');
    await member.fill('#message', 'Photo du quartier');
    await member.evaluate(`(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 2; canvas.height = 2;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const files = new DataTransfer(); files.items.add(new File([blob], 'photo.png', { type: 'image/png' }));
      const input = document.getElementById('video-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await member.click('#post-form button[type=submit]');
    await member.wait("document.getElementById('post-status').textContent.includes('modération')");
    await member.click('#my-posts summary');
    await member.wait("document.getElementById('my-posts-list').textContent.includes('Publication avec photo')");
    assert.equal(await member.evaluate("[...document.querySelectorAll('#my-posts-list button')].find(button => button.textContent === 'Voir ma photo').getAttribute('aria-label')"), 'Voir ma photo — publication de Camille : Photo du quartier');
    await member.clickText('#my-posts-list', 'Voir ma photo');
    await member.wait("document.querySelector('#my-posts-list img')?.naturalWidth === 2");
    await app.request('/api/register', { method: 'POST', data: { email: 'admin@example.test', password: 'mot-de-passe-valide' } });
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const admin = await browser.page(app.origin, "document.readyState === 'complete'");
    await admin.click('#account-details summary');
    await admin.fill('#email', 'admin@example.test');
    await admin.fill('#password', 'mot-de-passe-valide');
    await admin.click('#account-form button[type=submit]');
    await admin.wait("document.getElementById('moderation').textContent.includes('Photo du quartier')");
    await admin.clickText('#moderation', 'Voir la photo');
    await admin.wait("document.querySelector('#moderation img')?.naturalWidth === 2");
    await admin.clickText('#moderation', 'Valider');
    await admin.wait("document.querySelector('#feed .post > img')");
    assert.equal(await admin.evaluate("document.querySelector('#feed .post > img').loading"), 'lazy');
    await admin.evaluate("document.querySelector('#feed .post > img').scrollIntoView()");
    await admin.wait("document.querySelector('#feed img')?.naturalWidth === 2");
  } finally {
    await browser.close();
    await app.close();
  }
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

test('conversation ideas preserve drafts and are never submitted automatically', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.viewport(320, 800);
    await page.click('#account-details summary');
    await page.fill('#email', 'idees-conversation@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.select('#post-topic', 'service');
    await page.click('#post-ideas summary');
    await page.click('#post-ideas button:nth-child(1)');
    const first = 'Quelle musique aimeriez-vous faire découvrir ?';
    const second = 'Quel jeu aimiez-vous partager entre générations ?';
    const third = 'Quelle activité aimeriez-vous partager près de chez vous ?';
    assert.equal(await page.evaluate("document.getElementById('message').value"), first);
    assert.equal(await page.text('#message-count'), `${first.length} / 500 caractères`);
    assert.equal(await page.evaluate('document.activeElement.id'), 'message');
    await page.click('#post-preview');
    await page.evaluate('window.confirm = () => false');
    await page.click('#post-ideas button:nth-child(2)');
    assert.equal(await page.evaluate("document.getElementById('message').value"), first);
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), false);
    await page.evaluate('window.confirm = () => true');
    await page.click('#post-ideas button:nth-child(2)');
    assert.equal(await page.evaluate("document.getElementById('message').value"), second);
    assert.equal(await page.evaluate("document.getElementById('post-topic').value"), 'service');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), true);
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM posts').get().total, 0);
    await page.click('#post-preview');
    await page.click('#post-idea-append');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), false);
    await page.click('#post-ideas button:nth-child(3)');
    assert.equal(await page.evaluate("document.getElementById('message').value"), `${second}\n\n${third}`);
    assert.equal(await page.text('#message-count'), `${second.length + 2 + third.length} / 500 caractères`);
    const fits = 'x'.repeat(500 - 2 - third.length);
    await page.fill('#message', fits);
    await page.click('#post-ideas button:nth-child(3)');
    assert.equal(await page.evaluate("document.getElementById('message').value.length"), 500);
    assert.equal(await page.text('#message-count'), '500 / 500 caractères');
    const tooLong = 'x'.repeat(500 - 1 - third.length);
    await page.fill('#message', tooLong);
    await page.click('#post-preview');
    await page.click('#post-ideas button:nth-child(3)');
    assert.equal(await page.evaluate("document.getElementById('message').value"), tooLong);
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), false);
    assert.match(await page.text('#post-status'), /Raccourcissez votre texte de 1 caractère avant/);
    const withEmoji = 'x'.repeat(500 - 2 - third.length - 1) + '😊';
    await page.fill('#message', withEmoji);
    await page.click('#post-ideas button:nth-child(3)');
    assert.equal(await page.evaluate("document.getElementById('message').value"), withEmoji);
    assert.match(await page.text('#post-status'), /Raccourcissez votre texte de 1 caractère avant/);
    await page.fill('#message', `${withEmoji}ab`);
    await page.click('#post-ideas button:nth-child(3)');
    assert.match(await page.text('#post-status'), /Raccourcissez votre texte de 3 caractères avant/);
    await page.fill('#message', second);
    await page.click('#post-idea-append');
    await page.evaluate(`window.originalFetch = window.fetch;
      window.fetch = async (...args) => {
        if (args[0] === '/api/posts' && args[1]?.method === 'POST') {
          window.ideaWaiting = true;
          await new Promise(resolve => { window.releaseIdeaPost = resolve; });
        }
        return window.originalFetch(...args);
      }`);
    await page.click('#post-form button[type=submit]');
    await page.wait('window.ideaWaiting === true');
    await page.click('#post-ideas button:nth-child(3)');
    await page.evaluate('window.releaseIdeaPost()');
    await page.wait("document.getElementById('post-status').textContent.includes('nouvelle saisie est conservée')");
    assert.equal(await page.evaluate("document.getElementById('message').value"), third);
    assert.equal(await page.text('#message-count'), `${third.length} / 500 caractères`);
    assert.deepEqual({ ...app.store.db.prepare('SELECT text,status FROM posts').get() }, { text: second, status: 'pending' });
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate("document.getElementById('post-ideas').open"), false);
    assert.equal(await page.evaluate("document.getElementById('message').value"), '');
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('a neighbour service can be prepared for the common feed without publishing the draft automatically', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const password = 'mot-de-passe-valide';
    const member = (await app.request('/api/register', { method: 'POST', data: { email: 'service-fil@example.test', password } })).body.token;
    const admin = (await app.request('/api/register', { method: 'POST', data: { email: 'service-fil-admin@example.test', password } })).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('service-fil-admin@example.test');
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'service-fil@example.test');
    await page.fill('#password', password);
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.fill('#alias', 'Camille');
    await page.fill('#message', 'Texte à conserver');
    await page.click('#services-voisins summary');
    await page.fill('#service-title', 'Jardinage');
    await page.fill('#service-city', 'Lyon');
    await page.fill('#service-description', 'Aide fictive au jardin');
    assert.equal(await page.text('#service-post-count'), `Texte préparé pour le fil : ${'Service proposé : Jardinage\nAide fictive au jardin'.length} / 500 caractères`);
    assert.equal(await page.evaluate("document.getElementById('service-description').getAttribute('aria-describedby')"), 'service-post-count service-post-count-help');
    await page.click('#service-preview-form button[type=submit]');
    await page.evaluate('window.confirm = () => false');
    await page.click('#service-prepare-post');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Texte à conserver');
    await page.evaluate('window.confirm = () => true');
    await page.click('#service-prepare-post');
    assert.equal(await page.evaluate("document.getElementById('alias').value"), 'Camille');
    assert.equal(await page.evaluate("document.getElementById('city').value"), 'Lyon');
    assert.equal(await page.evaluate("document.getElementById('post-topic').value"), 'service');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Service proposé : Jardinage\nAide fictive au jardin');
    assert.equal(await page.text('#message-count'), `${'Service proposé : Jardinage\nAide fictive au jardin'.length} / 500 caractères`);
    assert.equal(await page.evaluate("document.getElementById('service-title').value"), 'Jardinage');
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM posts').get().total, 0);
    await page.click('#post-form button[type=submit]');
    await page.wait("document.getElementById('post-status').textContent.includes('modération')");
    assert.equal(await page.evaluate("document.getElementById('post-topic').value"), '');
    const post = (await app.request('/api/my-posts', { token: member })).body.posts[0];
    assert.equal(post.status, 'pending');
    assert.equal(post.topic, 'service');
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
    await app.request(`/api/admin/posts/${post.id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    await page.click('#refresh-feed');
    await page.wait("document.querySelector('#feed .post p')?.textContent.includes('Jardinage')");
    const prefix = 'Service proposé : Jardinage\n';
    await page.fill('#service-description', `${'x'.repeat(500 - prefix.length - 2)}😊`);
    assert.equal(await page.text('#service-post-count'), 'Texte préparé pour le fil : 500 / 500 caractères');
    await page.select('#service-kind', 'request');
    assert.equal(await page.text('#service-post-count'), `Texte préparé pour le fil : ${500 + 'Service recherché'.length - 'Service proposé'.length} / 500 caractères`);
    await page.select('#service-kind', 'offer');
    await page.fill('#service-description', `${'x'.repeat(500 - prefix.length - 1)}😊`);
    assert.equal(await page.text('#service-post-count'), 'Texte préparé pour le fil : 501 / 500 caractères');
    await page.click('#service-preview-form button[type=submit]');
    await page.click('#service-prepare-post');
    assert.match(await page.text('#service-preview-feedback'), /Retirez 1 caractère du titre ou de la description/);
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), false);
    assert.equal(await page.evaluate("document.getElementById('message').value"), '');
    await page.fill('#service-description', 'x'.repeat(500));
    await page.click('#service-preview-form button[type=submit]');
    await page.click('#service-prepare-post');
    assert.match(await page.text('#service-preview-feedback'), new RegExp(`Retirez ${prefix.length} caractères du titre ou de la description`));
    assert.equal(await page.evaluate("document.getElementById('message').value"), '');
    await page.click('#share-exchange');
    assert.equal(await page.evaluate("document.getElementById('post-topic').value"), 'troc');
    assert.equal(await page.evaluate("document.getElementById('city').value"), 'Lyon');
    await page.fill('#message', 'Annonce en cours');
    await page.select('#post-topic', 'service');
    await page.click('#share-exchange');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Annonce en cours');
    assert.equal(await page.evaluate("document.getElementById('post-topic').value"), 'service');
    assert.match(await page.text('#post-status'), /saisie est conservée/);
  } finally { await browser.close(); await app.close(); }
});

test('neighbour services preview stays local and does not publish an announcement', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    const wouldWarn = `(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event); return event.defaultPrevented;
    })()`;
    assert.equal(await page.evaluate(wouldWarn), false);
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
    await page.click('#more-navigation summary');
    await page.click('a[href="#services-voisins"]');
    await page.wait("location.hash === '#services-voisins'");
    await page.click('#services-voisins summary');
    await page.select('#service-kind', 'request');
    await page.fill('#service-title', '<img src=x onerror=alert(1)>');
    await page.fill('#service-city', 'Lyon');
    await page.fill('#service-description', 'Aide fictive au jardin');
    assert.equal(await page.evaluate(wouldWarn), true);
    await page.click('#service-preview-form button[type=submit]');
    assert.equal(await page.text('#service-preview-kind'), 'Service recherché');
    assert.equal(await page.text('#service-preview-title'), '<img src=x onerror=alert(1)>');
    assert.equal(await page.evaluate("document.querySelector('#service-preview-result img')"), null);
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), false);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    assert.equal(page.requests.filter(item => item.method !== 'GET').length, 0);
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM posts').get().total, 0);
    await page.fill('#service-description', 'Aide fictive modifiée');
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), true);
    await page.click('#service-preview-form button[type=submit]');
    assert.equal(await page.text('#service-preview-description'), 'Aide fictive modifiée');
    await page.select('#service-kind', 'offer');
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), true);
    await page.click('#service-preview-form button[type=submit]');
    assert.equal(await page.text('#service-preview-kind'), 'Service proposé');
    await page.evaluate('window.originalConfirm = window.confirm; window.confirm = () => false');
    await page.click('#service-preview-clear');
    assert.equal(await page.evaluate("document.getElementById('service-title').value"), '<img src=x onerror=alert(1)>');
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), false);
    await page.evaluate('window.confirm = window.originalConfirm');
    await page.click('#service-preview-clear');
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('service-title').value"), '');
    assert.equal(await page.evaluate(wouldWarn), false);
    await page.fill('#service-title', '   ');
    await page.fill('#service-city', 'Lyon');
    await page.fill('#service-description', 'Essai');
    await page.click('#service-preview-form button[type=submit]');
    assert.match(await page.text('#service-preview-feedback'), /Renseignez/);
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), true);
    await page.fill('#service-title', 'Jardinage');
    assert.equal(await page.text('#service-preview-feedback'), '');
    await page.evaluate('location.reload()');
    await page.wait("document.readyState === 'complete' && document.getElementById('service-title').value === ''");
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), true);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('account creation prevents duplicate requests and allows retry after an error', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'inscription@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.evaluate(`window.originalFetch = window.fetch;
      window.signupRequests = 0;
      window.fetch = async (...args) => {
        if (args[0] === '/api/register') {
          window.signupRequests++;
          await new Promise(resolve => { window.releaseSignup = resolve; });
        }
        return window.originalFetch(...args);
      }`);
    await page.click('#register');
    await page.wait('window.signupRequests === 1');
    assert.equal(await page.evaluate("[...document.querySelectorAll('#account-form input, #account-form button')].every(element => element.disabled)"), true);
    await page.evaluate("document.getElementById('account-form').dispatchEvent(new Event('submit', {bubbles:true, cancelable:true})); document.getElementById('register').click()");
    assert.equal(await page.evaluate('window.signupRequests'), 1);
    await page.evaluate('window.releaseSignup()');
    await page.wait("!document.getElementById('signed-in').hidden && !document.getElementById('register').disabled");
    assert.equal(app.store.db.prepare('SELECT COUNT(*) AS count FROM accounts').get().count, 1);
    await page.click('#logout');
    await page.wait("!document.getElementById('signed-out').hidden");
    await page.fill('#password', 'mot-de-passe-valide');
    await page.evaluate('window.fetch = window.originalFetch');
    await page.click('#register');
    await page.wait("document.getElementById('status').textContent.includes('déjà') && !document.getElementById('register').disabled");
    assert.equal(await page.evaluate("document.getElementById('password').value"), 'mot-de-passe-valide');
    assert.equal(await page.evaluate("[...document.querySelectorAll('#account-form input, #account-form button')].every(element => !element.disabled)"), true);
    assert.equal(app.store.db.prepare('SELECT COUNT(*) AS count FROM accounts').get().count, 1);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('a slow feed after login does not block or interfere with the next authentication', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const password = 'mot-de-passe-valide';
    await app.request('/api/register', { method: 'POST', data: { email: 'connexion-premiere@example.test', password } });
    await app.request('/api/register', { method: 'POST', data: { email: 'connexion-seconde@example.test', password } });
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.wait("!document.getElementById('load-more').disabled");
    await page.click('#account-details summary');
    await page.evaluate(`window.originalFetch = window.fetch;
      window.loginCount = 0;
      window.fetch = async (...args) => {
        if (args[0] === '/api/login' && ++window.loginCount === 2) {
          window.secondLoginStarted = true;
          await new Promise(resolve => { window.releaseSecondLogin = resolve; });
        }
        if (args[0] === '/api/posts' && !window.firstFeedStarted) {
          window.firstFeedStarted = true;
          await new Promise(resolve => { window.releaseFirstFeed = resolve; });
          return new Response(JSON.stringify({ error: 'Ancien chargement indisponible.' }), {
            status: 503, headers: { 'Content-Type': 'application/json' }
          });
        }
        if (args[0] === '/api/posts' && window.failNextFeed) {
          window.failNextFeed = false;
          return new Response(JSON.stringify({ error: 'Chargement actuel indisponible.' }), {
            status: 503, headers: { 'Content-Type': 'application/json' }
          });
        }
        return window.originalFetch(...args);
      }`);
    await page.fill('#email', 'connexion-premiere@example.test');
    await page.fill('#password', password);
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden && window.firstFeedStarted");
    assert.equal(await page.evaluate("[...document.querySelectorAll('#account-form input, #account-form button')].every(element => !element.disabled)"), true);
    await page.click('#logout');
    await page.wait("!document.getElementById('signed-out').hidden");
    await page.fill('#email', 'connexion-seconde@example.test');
    await page.fill('#password', password);
    await page.click('#account-form button[type=submit]');
    await page.wait('window.secondLoginStarted');
    const message = await page.text('#status');
    await page.evaluate('window.releaseFirstFeed()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#status'), message);
    assert.equal(await page.evaluate("[...document.querySelectorAll('#account-form input, #account-form button')].every(element => element.disabled)"), true);
    await page.evaluate("document.getElementById('account-form').dispatchEvent(new Event('submit', {bubbles:true, cancelable:true})); document.getElementById('register').click()");
    assert.equal(await page.evaluate('window.loginCount'), 2);
    await page.evaluate('window.failNextFeed = true; window.releaseSecondLogin()');
    await page.wait("!document.getElementById('signed-in').hidden && !document.querySelector('#account-form button[type=submit]').disabled && document.getElementById('status').textContent.includes('Chargement actuel indisponible.')");
  } finally { await browser.close(); await app.close(); }
});

test('service draft operations report progress until their responses arrive', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'progression-brouillon@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#services-voisins summary');
    await page.evaluate(`window.draftFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await window.draftFetch(...args);
        const method = args[1]?.method || 'GET';
        if (args[0] === '/api/service-draft' && method === window.holdDraftMethod) {
          window.draftResponseWaiting = true;
          await new Promise(resolve => { window.releaseDraftResponse = resolve; });
        }
        return response;
      };`);
    const checkProgress = async (method, button, text) => {
      await page.evaluate(`window.holdDraftMethod = ${JSON.stringify(method)}; window.draftResponseWaiting = false`);
      await page.click(button);
      await page.wait('window.draftResponseWaiting === true');
      assert.equal(await page.text('#service-draft-status'), text);
      assert.equal(await page.evaluate("document.getElementById('service-preview-fields').disabled"), true);
      for (const id of ['service-draft-load', 'service-draft-save', 'service-draft-delete']) {
        assert.equal(await page.evaluate(`document.getElementById(${JSON.stringify(id)}).disabled`), true);
      }
      await page.evaluate('window.holdDraftMethod = null; window.releaseDraftResponse()');
    };
    await checkProgress('GET', '#service-draft-load', 'Chargement du brouillon…');
    await page.wait("document.getElementById('service-draft-status').textContent.includes('Aucun brouillon enregistré')");
    await page.fill('#service-title', 'Jardinage');
    await page.fill('#service-city', 'Lyon');
    await page.fill('#service-description', 'Aide fictive');
    await checkProgress('PUT', '#service-draft-save', 'Enregistrement du brouillon…');
    await page.wait("document.getElementById('service-draft-status').textContent.includes('Brouillon privé enregistré')");
    await checkProgress('DELETE', '#service-draft-delete', 'Suppression du brouillon…');
    await page.wait("document.getElementById('service-draft-status').textContent.includes('Brouillon enregistré supprimé')");
    assert.equal(await page.evaluate("document.getElementById('service-preview-fields').disabled"), false);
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
    const wouldWarn = `(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event); return event.defaultPrevented;
    })()`;
    await page.click('#account-details summary');
    await page.fill('#email', 'brouillon@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#services-voisins summary');
    assert.equal(await page.evaluate("document.getElementById('service-draft-save').disabled"), true);
    await page.click('#service-draft-load');
    await page.wait("!document.getElementById('service-draft-save').disabled");
    await page.select('#service-kind', 'request');
    assert.equal(await page.evaluate(wouldWarn), true);
    await page.evaluate('window.originalConfirm = window.confirm; window.confirm = () => false');
    await page.click('#service-draft-load');
    assert.equal(await page.evaluate("document.getElementById('service-kind').value"), 'request');
    await page.evaluate('window.confirm = window.originalConfirm');
    await page.click('#service-draft-load');
    await page.wait("document.getElementById('service-draft-status').textContent.includes('Aucun brouillon enregistré')");
    assert.equal(await page.evaluate("document.getElementById('service-kind').value"), 'request');
    await page.select('#service-kind', 'offer');
    await page.fill('#service-title', 'Jardinage');
    await page.fill('#service-city', 'Lyon');
    await page.fill('#service-description', 'Aide fictive');
    assert.equal(await page.evaluate(wouldWarn), true);
    assert.match(await page.text('#service-draft-status'), /non enregistrée/);
    await page.click('#service-draft-save');
    await page.wait("document.getElementById('service-draft-status').textContent.includes('Brouillon privé enregistré')");
    assert.equal(await page.evaluate(wouldWarn), false);
    await page.fill('#service-title', 'Courses');
    assert.equal(await page.evaluate(wouldWarn), true);
    assert.match(await page.text('#service-draft-status'), /non enregistrée/);
    await page.evaluate(`window.originalSaveFetch = window.fetch;
      window.fetch = (...args) => args[0] === '/api/service-draft' && args[1]?.method === 'PUT'
        ? Promise.resolve(new Response(JSON.stringify({ error: 'Enregistrement indisponible.' }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        }))
        : window.originalSaveFetch(...args)`);
    await page.click('#service-draft-save');
    await page.wait("document.getElementById('service-draft-status').textContent.includes('Enregistrement indisponible.') && !document.getElementById('service-draft-save').disabled");
    assert.equal(await page.evaluate(wouldWarn), true);
    await page.evaluate('window.fetch = window.originalSaveFetch');
    await page.fill('#service-title', 'Jardinage');
    assert.equal(await page.evaluate(wouldWarn), false);
    assert.match(await page.text('#service-draft-status'), /correspond au brouillon enregistré/);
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
    assert.equal(await page.evaluate(wouldWarn), false);
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#service-draft-load');
    await page.wait("document.getElementById('service-title').value === 'Jardinage'");
    assert.equal(await page.evaluate("document.getElementById('service-description').value"), 'Aide fictive');
    assert.equal(await page.text('#service-post-count'), `Texte préparé pour le fil : ${'Service proposé : Jardinage\nAide fictive'.length} / 500 caractères`);
    assert.equal(await page.evaluate(wouldWarn), false);
    await page.fill('#service-description', 'Aide modifiée');
    assert.equal(await page.evaluate(wouldWarn), true);
    assert.match(await page.text('#service-draft-status'), /non enregistrée/);
    await page.fill('#service-description', 'Aide fictive');
    assert.equal(await page.evaluate(wouldWarn), false);
    assert.match(await page.text('#service-draft-status'), /correspond au brouillon enregistré/);
    await page.select('#service-kind', 'request');
    assert.equal(await page.evaluate(wouldWarn), true);
    assert.match(await page.text('#service-draft-status'), /non enregistrée/);
    await page.evaluate('window.originalConfirm = window.confirm; window.confirm = () => false');
    await page.click('#service-draft-load');
    assert.equal(await page.evaluate("document.getElementById('service-kind').value"), 'request');
    await page.evaluate('window.confirm = window.originalConfirm');
    await page.click('#service-draft-load');
    await page.wait("document.getElementById('service-kind').value === 'offer'");
    assert.equal(await page.evaluate(wouldWarn), false);
    assert.match(await page.text('#service-draft-status'), /Brouillon chargé.*correspond à la saisie/);
    await page.evaluate('window.originalConfirm = window.confirm; window.confirm = message => { window.deleteConfirmation = message; return false; }');
    await page.click('#service-draft-delete');
    assert.match(await page.evaluate('window.deleteConfirmation'), /saisie et son aperçu seront aussi effacés.*sauvegardes/);
    assert.equal(await page.evaluate("document.getElementById('service-title').value"), 'Jardinage');
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM service_drafts').get().total, 1);
    await page.evaluate('window.confirm = window.originalConfirm');
    await page.click('#service-draft-delete');
    await page.wait("document.getElementById('service-draft-status').textContent.includes('supprimé')");
    assert.equal(await page.evaluate("document.getElementById('service-title').value"), '');
    assert.equal(await page.evaluate(wouldWarn), false);
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM service_drafts').get().total, 0);
    await page.fill('#service-title', 'Jardinage');
    await page.fill('#service-city', 'Lyon');
    await page.fill('#service-description', 'Aide fictive');
    await page.click('#service-draft-save');
    await page.wait("document.getElementById('service-draft-status').textContent.includes('Brouillon privé enregistré')");
    await page.fill('#service-title', 'Courses');
    await page.click('#service-preview-form button[type=submit]');
    await page.evaluate('window.originalConfirm = window.confirm; window.confirm = message => { window.deleteConfirmation = message; return false; }');
    await page.click('#service-draft-delete');
    assert.match(await page.evaluate('window.deleteConfirmation'), /saisie modifiée et son aperçu seront conservés.*sauvegardes/);
    assert.equal(await page.evaluate("document.getElementById('service-title').value"), 'Courses');
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM service_drafts').get().total, 1);
    await page.evaluate('window.confirm = window.originalConfirm');
    await page.click('#service-draft-delete');
    await page.wait("document.getElementById('service-draft-status').textContent.includes('Votre saisie non enregistrée est conservée')");
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM service_drafts').get().total, 0);
    assert.equal(await page.evaluate("document.getElementById('service-title').value"), 'Courses');
    assert.equal(await page.evaluate("document.getElementById('service-preview-result').hidden"), false);
    assert.equal(await page.text('#service-preview-title'), 'Courses');
    assert.equal(await page.evaluate(wouldWarn), true);
    await page.click('#service-preview-clear');
    assert.equal(await page.evaluate(wouldWarn), false);
    assert.equal(await page.text('#service-post-count'), `Texte préparé pour le fil : ${'Service proposé : \n'.length} / 500 caractères`);
    assert.equal(await page.evaluate(wouldWarn), false);
    assert.match(await page.text('#service-draft-status'), /Aucun brouillon enregistré/);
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
    await page.click('#search-nav');
    assert.equal(await page.evaluate("document.getElementById('feed-tools').open && document.activeElement.id === 'feed-query'"), true);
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
    await page.fill('#feed-query', 'Nouvelle recherche non appliquée');
    await page.clickText('#feed-first', 'Retirer la recherche');
    await page.wait("document.querySelectorAll('#feed .post').length === 1");
    assert.equal(await page.evaluate("document.getElementById('feed-query').value"), 'Nouvelle recherche non appliquée');
    assert.equal(await page.evaluate("document.activeElement.id"), 'feed-title');
    assert.match(await page.text('#feed-scope'), /vie locale.*saint-etienne/);
    assert.doesNotMatch(await page.text('#feed-scope'), /Recherche/);
    await page.select('#feed-category', 'bal');
    await page.wait("document.querySelector('.empty-feed strong')?.textContent === 'Aucun résultat pour cette recherche'");
    await page.clickText('#feed-first', 'Retirer le filtre de type de sortie');
    await page.wait("document.querySelectorAll('#feed .post').length === 1");
    assert.equal(await page.evaluate("document.getElementById('feed-category').value"), '');
    assert.equal(await page.evaluate("document.getElementById('local-city').value"), 'saint-etienne');
    await page.fill('#local-city', 'Marseille');
    await page.click('#local-city-form button[type=submit]');
    await page.wait("document.querySelector('.empty-feed strong')?.textContent === 'Aucun résultat pour cette recherche'");
    await page.fill('#local-city', 'Lyon');
    await page.clickText('#feed-first', 'Retirer le filtre de commune');
    await page.wait("document.querySelectorAll('#feed .post').length === 2");
    assert.equal(await page.text('#city-status'), 'Toutes les communes');
    assert.equal(await page.evaluate("document.getElementById('local-city').value"), 'Lyon');
    assert.equal(await page.evaluate("document.getElementById('feed-query').value"), 'Nouvelle recherche non appliquée');
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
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
    assert.equal(await page.evaluate("document.querySelector('#post-preview-text img')"), null);
    assert.equal(await page.text('#post-preview-text'), '<img src=x>');
    assert.match(await page.text('#post-preview-result'), /Professionnels/);
    assert.match(await page.text('#post-preview-result'), /exemple\.webm/);
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM posts').get().count, 0);
    await page.fill('#message', 'Texte modifié');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), true);
    await page.click('#post-preview');
    await page.wait("!document.getElementById('post-preview-media-error').hidden");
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
    await page.fill('#post-link', 'https://example.org/prive');
    await page.click('#post-preview');
    app.store.db.exec('DELETE FROM sessions');
    await page.click('#my-posts summary');
    await page.wait("document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate("document.getElementById('message').value"), '');
    assert.equal(await page.text('#message-count'), '0 / 500 caractères');
    assert.equal(await page.evaluate("document.getElementById('post-link').value"), '');
    assert.equal(await page.text('#post-preview-text'), '');
    assert.equal(await page.text('#post-preview-link'), '');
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
    assert.equal(await page.text('#message-count'), '0 / 500 caractères');
    assert.equal(await page.evaluate("document.getElementById('message').getAttribute('aria-describedby')"), 'message-count message-count-help');
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.fill('#message', 'Bonjour 😊');
    assert.equal(await page.text('#message-count'), '10 / 500 caractères');
    await page.fill('#message', 'x'.repeat(501));
    assert.equal(await page.text('#message-count'), '500 / 500 caractères');
    assert.equal(await page.evaluate("document.getElementById('message').value.length"), 500);
    await page.fill('#message', 'Première nouvelle');
    await page.fill('#post-link', 'https://example.org/premiere');
    await page.select('#post-category', 'bal');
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
    await page.fill('#post-link', 'https://example.org/suivante');
    await page.fill('#alias', 'Lou');
    await page.click('#post-preview');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), false);
    await page.evaluate('window.releasePost()');
    await page.wait("document.getElementById('post-status').textContent.includes('modération')");
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Nouvelle modification');
    assert.equal(await page.text('#message-count'), `${'Nouvelle modification'.length} / 500 caractères`);
    assert.equal(await page.evaluate("document.getElementById('post-link').value"), 'https://example.org/suivante');
    assert.equal(await page.evaluate("document.getElementById('post-category').value"), 'bal');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), false);
    assert.equal(await page.text('#post-preview-text'), 'Nouvelle modification');
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM posts').get().count, 1);
    assert.equal(app.store.db.prepare('SELECT text FROM posts').get().text, 'Première nouvelle');
    assert.equal(app.store.db.prepare('SELECT source_link FROM posts').get().source_link, 'https://example.org/premiere');
    await page.evaluate('window.fetch = window.originalFetch');
    await page.click('#post-form button[type=submit]');
    await page.wait("document.getElementById('message').value === '' && !document.querySelector('#post-form button[type=submit]').disabled");
    assert.equal(await page.text('#message-count'), '0 / 500 caractères');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('post-category').value"), '');
    await page.fill('#message', 'contact@example.test');
    await page.click('#post-form button[type=submit]');
    await page.wait("document.getElementById('post-status').textContent.includes('coordonnées')");
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'contact@example.test');
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM posts').get().count, 2);
  } finally { await browser.close(); await app.close(); }
});

test('uncertain publication responses preserve drafts and point to the private follow-up', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'envoi-incertain@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.fill('#message', 'Nouvelle dont la réponse est perdue');
    await page.evaluate(`(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 2; canvas.height = 2;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const files = new DataTransfer(); files.items.add(new File([blob], 'photo.png', { type: 'image/png' }));
      const input = document.getElementById('video-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      window.originalUncertainFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await window.originalUncertainFetch(...args);
        if (['/api/images', '/api/events'].includes(args[0]) && args[1]?.method === 'POST') {
          throw new TypeError('Réponse perdue');
        }
        return response;
      };
    })()`);
    await page.click('#post-form button[type=submit]');
    await page.wait("document.getElementById('post-status').textContent.includes('Résultat de l’envoi inconnu')");
    assert.match(await page.text('#post-status'), /Suivre mes publications.*sans filtre d’état.*saisie est conservée/);
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Nouvelle dont la réponse est perdue');
    assert.equal(await page.evaluate("document.getElementById('video-file').files.length"), 1);
    await page.click('#post-view-my-posts');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Nouvelle dont la réponse est perdue')");
    await page.click('#event-submit summary');
    await page.fill('#event-alias', 'Camille');
    await page.fill('#event-title', 'Sortie dont la réponse est perdue');
    await page.fill('#event-city', 'Lyon');
    await page.evaluate("document.getElementById('event-date').value = '2027-03-12'");
    await page.fill('#event-description', 'Une sortie conviviale.');
    await page.click('#event-form button[type=submit]');
    await page.wait("document.getElementById('event-status').textContent.includes('Résultat de l’envoi inconnu')");
    assert.match(await page.text('#event-status'), /Suivre mes publications.*sans filtre d’état.*saisie est conservée/);
    assert.equal(await page.evaluate("document.getElementById('event-title').value"), 'Sortie dont la réponse est perdue');
    await page.click('#event-view-my-posts');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Sortie dont la réponse est perdue')");
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM posts').get().count, 2);
    await page.evaluate(`window.fetch = async (...args) => {
      if (args[0] === '/api/posts' && args[1]?.method === 'POST') {
        return new Response(JSON.stringify({ error: 'Panne du serveur' }), { status: 500 });
      }
      return window.originalUncertainFetch(...args);
    }; document.getElementById('video-file').value = '';`);
    await page.click('#post-form button[type=submit]');
    await page.wait("document.getElementById('post-status').textContent.includes('Résultat de l’envoi inconnu')");
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Nouvelle dont la réponse est perdue');
    await page.evaluate(`window.fetch = async (...args) => {
      if (args[0] === '/api/posts' && args[1]?.method === 'POST') return new Response('réponse illisible');
      return window.originalUncertainFetch(...args);
    }`);
    await page.click('#post-form button[type=submit]');
    await page.wait("document.getElementById('post-status').textContent.includes('Résultat de l’envoi inconnu') && !document.querySelector('#post-form button[type=submit]').disabled");
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM posts').get().count, 2);
  } finally { await browser.close(); await app.close(); }
});

test('post and event submissions remain isolated across session changes', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const password = 'mot-de-passe-valide';
    const firstEmail = 'envois-premier@example.test';
    const secondEmail = 'envois-second@example.test';
    await app.request('/api/register', { method: 'POST', data: { email: firstEmail, password } });
    await app.request('/api/register', { method: 'POST', data: { email: secondEmail, password } });
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    const login = async email => {
      await page.fill('#email', email);
      await page.fill('#password', password);
      await page.click('#account-form button[type=submit]');
      await page.wait("!document.getElementById('signed-in').hidden && !document.querySelector('#account-form button[type=submit]').disabled");
    };
    const submitBoth = async label => {
      await page.fill('#alias', 'Camille');
      await page.fill('#city', 'Lyon');
      await page.fill('#message', `Nouvelle ${label}`);
      await page.click('#post-form button[type=submit]');
      await page.fill('#event-alias', 'Camille');
      await page.fill('#event-title', `Sortie ${label}`);
      await page.fill('#event-city', 'Lyon');
      await page.evaluate("document.getElementById('event-date').value = '2027-03-12'");
      await page.fill('#event-description', 'Une sortie conviviale.');
      await page.click('#event-form button[type=submit]');
    };
    await page.click('#account-details summary');
    await login(firstEmail);
    await page.click('#event-submit summary');
    await page.evaluate(`window.originalFetch = window.fetch; window.postCount = 0; window.eventCount = 0;
      window.fetch = async (...args) => {
        const isPost = args[0] === '/api/posts' && args[1]?.method === 'POST';
        const isEvent = args[0] === '/api/events' && args[1]?.method === 'POST';
        const count = isPost ? ++window.postCount : isEvent ? ++window.eventCount : 0;
        const response = await window.originalFetch(...args);
        if (count) {
          const key = (isPost ? 'Post' : 'Event') + count;
          window['waiting' + key] = true;
          await new Promise(resolve => { window['release' + key] = resolve; });
        }
        return response;
      }`);
    await submitBoth('première');
    await page.wait('window.waitingPost1 && window.waitingEvent1');
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    await login(secondEmail);
    assert.equal(await page.evaluate("document.querySelector('#post-form button[type=submit]').disabled"), false);
    assert.equal(await page.evaluate("document.querySelector('#event-form button[type=submit]').disabled"), false);
    await submitBoth('seconde');
    await page.wait('window.waitingPost2 && window.waitingEvent2');
    const messages = await page.evaluate("['status', 'post-status', 'event-status'].map(id => document.getElementById(id).textContent)");
    await page.evaluate('window.releasePost1(); window.releaseEvent1()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.evaluate("document.querySelector('#post-form button[type=submit]').disabled"), true);
    assert.equal(await page.evaluate("document.querySelector('#event-form button[type=submit]').disabled"), true);
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Nouvelle seconde');
    assert.equal(await page.evaluate("document.getElementById('event-title').value"), 'Sortie seconde');
    assert.deepEqual(await page.evaluate("['status', 'post-status', 'event-status'].map(id => document.getElementById(id).textContent)"), messages);
    await page.evaluate("document.getElementById('post-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); document.getElementById('event-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
    assert.equal(await page.evaluate('window.postCount'), 2);
    assert.equal(await page.evaluate('window.eventCount'), 2);
    await page.evaluate('window.releasePost2(); window.releaseEvent2()');
    await page.wait("document.getElementById('post-status').textContent.includes('modération') && document.getElementById('event-status').textContent.includes('modération')");
    assert.equal(await page.evaluate("document.querySelector('#post-form button[type=submit]').disabled"), false);
    assert.equal(await page.evaluate("document.querySelector('#event-form button[type=submit]').disabled"), false);
    const posts = app.store.db.prepare(`SELECT p.text,a.email FROM posts p JOIN accounts a ON a.id=p.owner_id ORDER BY p.text`).all();
    assert.equal(posts.length, 4);
    assert.equal(posts.filter(post => post.email === firstEmail).length, 2);
    assert.equal(posts.filter(post => post.email === secondEmail).length, 2);
  } finally { await browser.close(); await app.close(); }
});

test('empty feeds offer a safe shortcut to compose without overwriting a draft', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.viewport(320, 800);
    await page.wait("document.querySelector('.empty-feed button')?.textContent === 'Partager une nouvelle'");
    await page.click('[data-filter=professionnel]');
    await page.wait("document.querySelector('.empty-feed strong')?.textContent === 'Pas encore de nouvelles professionnelles'");
    await page.clickText('#feed-first', 'Partager une nouvelle');
    assert.equal(await page.evaluate("document.getElementById('account-details').open && document.activeElement.id === 'email'"), true);
    await page.fill('#email', 'fil-vide@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden && document.querySelector('.empty-feed button')");
    await page.clickText('#feed-first', 'Partager une nouvelle');
    assert.equal(await page.evaluate("document.getElementById('post-type').value"), 'professionnel');
    assert.equal(await page.evaluate('document.activeElement.id'), 'alias');
    await page.select('#post-type', 'local');
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.fill('#message', 'Texte à conserver');
    await page.click('#post-preview');
    await page.clickText('#feed-first', 'Partager une nouvelle');
    assert.equal(await page.evaluate("document.getElementById('post-type').value"), 'local');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Texte à conserver');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), false);
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM posts').get().total, 0);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    assert.deepEqual(page.errors, []);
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
    await page.click('#share-local');
    assert.equal(await page.evaluate("document.getElementById('post-type').value"), 'local');
    await page.select('#post-type', 'professionnel');
    await page.fill('#alias', 'Camille');
    await page.fill('#city', 'Lyon');
    await page.fill('#message', 'Bonjour voisins');
    await page.click('#post-preview');
    await page.evaluate('window.confirm = () => false');
    await page.click('#share-local');
    assert.equal(await page.evaluate("document.getElementById('post-type').value"), 'professionnel');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Bonjour voisins');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), false);
    assert.match(await page.text('#post-status'), /conservés/);
    await page.evaluate('window.confirm = () => true');
    await page.click('#share-local');
    assert.equal(await page.evaluate("document.getElementById('post-type').value"), 'local');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Bonjour voisins');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), true);
    assert.match(await page.text('#post-status'), /Vie locale.*saisie est conservée/);
    assert.equal(await page.evaluate("document.activeElement.id"), 'alias');
    await page.click('#post-preview');
    await page.click('#share-local');
    assert.equal(await page.evaluate("document.getElementById('post-preview-result').hidden"), false);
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

test('publication tracking shortcuts preserve drafts and the selected status filter', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const author = (await app.request('/api/register', { method: 'POST', data: { email: 'suivi@example.test', password: 'mot-de-passe-valide' } })).body.token;
    await app.request('/api/posts', { method: 'POST', token: author, data: { alias: 'Camille', city: 'Lyon', text: 'Nouvelle en attente', type: 'local' } });
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'suivi@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.fill('#message', 'Texte à conserver');
    await page.click('#post-view-my-posts');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Nouvelle en attente')");
    assert.equal(await page.text('#my-posts-count'), '1 publication affichée.');
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#my-posts-list button')].map(button => button.getAttribute('aria-label'))"), [
      'Reprendre ce texte — publication de Camille : Nouvelle en attente',
      'Retirer ma publication — publication de Camille : Nouvelle en attente'
    ]);
    assert.equal(await page.evaluate("document.activeElement.parentElement.id"), 'my-posts');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Texte à conserver');
    await page.select('#my-posts-filter', 'removed');
    await page.wait("document.getElementById('my-posts-status').textContent.includes('Aucune publication dans cet état')");
    assert.equal(await page.evaluate("document.getElementById('my-posts-clear-filter').hidden"), false);
    await page.click('#my-posts-clear-filter');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Nouvelle en attente')");
    assert.equal(await page.evaluate("document.getElementById('my-posts-filter').value"), '');
    assert.equal(await page.evaluate("document.activeElement.id"), 'my-posts-filter');
    assert.equal(await page.evaluate("document.getElementById('my-posts-clear-filter').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Texte à conserver');
    await page.select('#my-posts-filter', 'pending');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Nouvelle en attente')");
    await page.click('#event-submit summary');
    await page.fill('#event-title', 'Événement à conserver');
    await page.evaluate("document.getElementById('account-details').open = false");
    await page.click('#event-view-my-posts');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Nouvelle en attente')");
    assert.equal(await page.evaluate("document.getElementById('account-details').open"), true);
    assert.equal(await page.evaluate("document.activeElement.parentElement.id"), 'my-posts');
    assert.equal(await page.evaluate("document.getElementById('my-posts-filter').value"), 'pending');
    assert.equal(await page.evaluate("document.getElementById('event-title').value"), 'Événement à conserver');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Texte à conserver');
    assert.equal(await page.evaluate("document.getElementById('my-posts-clear-filter').hidden"), false);
    await page.click('#my-posts-clear-filter');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Nouvelle en attente')");
    assert.equal(await page.evaluate("document.getElementById('my-posts-filter').value"), '');
    assert.equal(await page.evaluate("document.getElementById('event-title').value"), 'Événement à conserver');
    assert.equal(await page.evaluate("document.getElementById('message').value"), 'Texte à conserver');
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM posts').get().total, 1);
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('publication tracking refreshes a changed cursor without losing the status filter', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const author = (await app.request('/api/register', { method: 'POST', data: { email: 'suivi-curseur@example.test', password: 'mot-de-passe-valide' } })).body.token;
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('suivi-curseur@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'pending',?)");
    for (let i = 0; i < 23; i++) insert.run(`tracking-${i}`, owner, 'Camille', 'Lyon', `Nouvelle ${i}`, '2027-01-01');
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'suivi-curseur@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#my-posts summary');
    await page.select('#my-posts-filter', 'pending');
    await page.wait("document.querySelectorAll('#my-posts-list .post').length === 20 && !document.getElementById('my-posts-more').hidden");
    assert.equal(await page.text('#my-posts-count'), '20 publications affichées. D’autres publications sont disponibles.');
    await page.evaluate(`window.originalFetch = window.fetch;
      window.fetch = (...args) => typeof args[0] === 'string' && args[0].startsWith('/api/my-posts?') && args[0].includes('before=')
        ? Promise.resolve(new Response(JSON.stringify({ error: 'Service indisponible.' }), { status: 503 }))
        : window.originalFetch(...args)`);
    await page.click('#my-posts-more');
    await page.wait("document.getElementById('my-posts-status').textContent.includes('Service indisponible')");
    assert.match(await page.text('#my-posts-status'), /Les publications affichées restent visibles.*Afficher plus/);
    assert.equal(await page.evaluate("document.querySelectorAll('#my-posts-list .post').length"), 20);
    assert.equal(await page.evaluate("document.getElementById('my-posts-filter').value"), 'pending');
    assert.equal(await page.evaluate("document.getElementById('my-posts-more').disabled"), false);
    assert.equal(await page.text('#my-posts-count'), '20 publications affichées. D’autres publications sont disponibles.');
    await page.evaluate('window.fetch = window.originalFetch');
    await page.click('#my-posts-more');
    await page.wait("document.querySelectorAll('#my-posts-list .post').length === 23");
    assert.equal(await page.text('#my-posts-count'), '23 publications affichées.');
    assert.equal(await page.evaluate("new Set([...document.querySelectorAll('#my-posts-list .post p')].map(p => p.textContent)).size"), 23);
    await page.click('#my-posts-refresh');
    await page.wait("document.querySelectorAll('#my-posts-list .post').length === 20 && !document.getElementById('my-posts-more').hidden");
    let cursor = (await app.request('/api/my-posts?status=pending', { token: author })).body.nextCursor;
    app.store.db.prepare("UPDATE posts SET status='published' WHERE id=?").run(cursor);
    await page.click('#my-posts-more');
    await page.wait("document.getElementById('my-posts-status').textContent.includes('vos publications ont été actualisées')");
    assert.equal(await page.evaluate("document.getElementById('my-posts-filter').value"), 'pending');
    assert.equal(await page.evaluate("document.querySelectorAll('#my-posts-list .post').length"), 20);
    await page.click('#my-posts-more');
    await page.wait("document.querySelectorAll('#my-posts-list .post').length === 22");
    assert.equal(await page.text('#my-posts-count'), '22 publications affichées.');
    assert.equal(await page.evaluate("new Set([...document.querySelectorAll('#my-posts-list .post p')].map(p => p.textContent)).size"), 22);
    await page.click('#my-posts-refresh');
    await page.wait("document.querySelectorAll('#my-posts-list .post').length === 20 && !document.getElementById('my-posts-more').hidden");
    cursor = (await app.request('/api/my-posts?status=pending', { token: author })).body.nextCursor;
    app.store.db.prepare("UPDATE posts SET status='published' WHERE id=?").run(cursor);
    await page.evaluate(`window.originalFetch = window.fetch;
      window.fetch = (...args) => args[0] === '/api/my-posts?status=pending'
        ? Promise.resolve(new Response(JSON.stringify({ error: 'Rechargement indisponible.' }), { status: 503 }))
        : window.originalFetch(...args)`);
    await page.click('#my-posts-more');
    await page.wait("document.getElementById('my-posts-status').textContent.includes('Rechargement indisponible')");
    assert.equal(await page.evaluate("document.getElementById('my-posts-filter').value"), 'pending');
    assert.equal(await page.text('#my-posts-count'), '');
    assert.equal(await page.evaluate("document.getElementById('my-posts-more').hidden"), true);
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('withdrawal confirmation distinguishes a successful removal from a failed refresh', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const author = (await app.request('/api/register', { method: 'POST', data: { email: 'retrait-suivi@example.test', password: 'mot-de-passe-valide' } })).body.token;
    const id = (await app.request('/api/posts', { method: 'POST', token: author, data: { alias: 'Camille', city: 'Lyon', text: 'Annonce à retirer', type: 'local' } })).body.id;
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'retrait-suivi@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#my-posts summary');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Annonce à retirer')");
    await page.evaluate(`window.withdrawControl = [...document.querySelectorAll('#my-posts-list button')].find(button => button.textContent === 'Retirer ma publication');
      window.confirm = () => false; window.withdrawControl.focus(); window.withdrawControl.click()`);
    assert.equal(await page.evaluate('document.activeElement === window.withdrawControl'), true);
    assert.equal(app.store.db.prepare('SELECT status FROM posts WHERE id=?').get(id).status, 'pending');
    await page.evaluate(`window.originalFetch = window.fetch;
      window.fetch = (...args) => {
        if (args[0] === '/api/my-posts') return Promise.resolve(new Response(JSON.stringify({ error: 'Service indisponible.' }), { status: 503 }));
        return window.originalFetch(...args);
      }`);
    await page.evaluate('window.confirm = () => true; window.withdrawControl.click()');
    assert.equal(await page.evaluate('document.activeElement.id'), 'my-posts-filter');
    await page.evaluate("document.getElementById('my-posts-refresh').focus()");
    await page.wait("document.getElementById('my-posts-status').textContent.includes('Service indisponible')");
    assert.equal(await page.evaluate('document.activeElement.id'), 'my-posts-refresh');
    assert.match(await page.text('#my-posts-status'), /^Publication retirée\. Impossible d’actualiser la liste/);
    assert.equal(app.store.db.prepare('SELECT status FROM posts WHERE id=?').get(id).status, 'removed');
    await page.evaluate('window.fetch = window.originalFetch');
    await page.click('#my-posts-refresh');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Retirée')");
    assert.equal(app.store.db.prepare('SELECT count(*) AS total FROM posts').get().total, 1);
    assert.deepEqual(page.errors, []);
  } finally { await browser.close(); await app.close(); }
});

test('members can follow and withdraw their publication and logout clears the list', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const author = (await app.request('/api/register', { method: 'POST', data: { email: 'auteur@example.test', password: 'mot-de-passe-valide' } })).body.token;
    const admin = (await app.request('/api/register', { method: 'POST', data: { email: 'admin@example.test', password: 'mot-de-passe-valide' } })).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const id = (await app.request('/api/events', { method: 'POST', token: author, data: {
      alias: 'Camille', city: 'Lyon', title: 'Rencontre', date: '2027-03-12', description: 'Un moment convivial.',
      link: 'https://association.example/evenement'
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
    assert.match(await page.text('#my-posts-list'), /Date : 12\/03\/2027/);
    assert.match(await page.text('#my-posts-list'), /Lien proposé : https:\/\/association\.example\/evenement/);
    assert.match(await page.text('#my-posts-list'), /Envoyée le/);
    assert.match(await page.evaluate("document.querySelector('#my-posts-list time').dateTime"), /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(await page.evaluate("document.querySelector('#my-posts-list a')"), null);
    assert.doesNotMatch(await page.text('#my-posts-list'), /Reprendre ce texte/);
    await page.select('#my-posts-filter', 'published');
    await page.wait("document.getElementById('my-posts-status').textContent.includes('Aucune publication dans cet état')");
    assert.equal(await page.text('#my-posts-list'), '');
    assert.equal(await page.text('#my-posts-count'), '');
    await page.select('#my-posts-filter', 'pending');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('En attente de validation')");
    await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    await page.select('#my-posts-filter', 'published');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Publiée')");
    await page.clickText('#my-posts-list', 'Retirer ma publication');
    await page.wait("document.getElementById('my-posts-status').textContent.includes('Aucune publication dans cet état')");
    assert.match(await page.text('#my-posts-status'), /^Publication retirée\./);
    await page.select('#my-posts-filter', 'removed');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Retirée')");
    assert.match(await page.text('#my-posts-list'), /Lien proposé : https:\/\/association\.example\/evenement/);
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
    assert.equal(await page.text('#my-posts-count'), '');
    await page.evaluate('window.releaseOwnPosts()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#my-posts-list'), '');
  } finally { await browser.close(); await app.close(); }
});

test('event announcements require authentication and moderation before publication', async () => {
  const app = await setup();
  try {
    const data = { alias: 'Camille', city: 'Lyon', title: 'Rencontre de quartier', date: '2027-03-12', time: '14:30', description: 'Un moment convivial.', link: 'https://association.example/evenement' };
    assert.equal((await app.request('/api/events', { method: 'POST', data })).status, 401);
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const member = (await signup('evenement@example.test')).body.token;
    const other = (await signup('autre-evenement@example.test')).body.token;
    const admin = (await signup('admin-evenement@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-evenement@example.test');
    assert.equal((await app.request('/api/events', { method: 'POST', token: member, data: { ...data, date: '2027-02-29' } })).status, 400);
    assert.equal((await app.request('/api/events', { method: 'POST', token: member, data: { ...data, time: '24:00' } })).status, 400);
    for (const link of ['javascript:alert(1)', 'http://example.org/', 'https://user:pass@example.org/', 'https://127.0.0.1/', 'https://service.local/', 'https://example.org:8443/', 'https://example.org/\nmalicious', 123]) {
      assert.equal((await app.request('/api/events', { method: 'POST', token: member, data: { ...data, link } })).status, 400);
    }
    const created = await app.request('/api/events', { method: 'POST', token: member, data });
    assert.equal(created.status, 201);
    assert.equal(created.body.status, 'pending');
    assert.deepEqual((await app.request('/api/events')).body.posts, []);
    assert.equal((await app.request('/api/posts')).body.posts.length, 0);
    assert.equal((await app.request('/api/my-posts', { token: member })).body.posts[0].event_link, data.link);
    assert.equal((await app.request('/api/my-posts', { token: member })).body.posts[0].event_date, data.date);
    assert.deepEqual((await app.request('/api/my-posts', { token: other })).body.posts, []);
    const pending = (await app.request('/api/admin/posts', { token: admin })).body.posts.find(post => post.id === created.body.id);
    assert.match(pending.text, /Rencontre de quartier/);
    assert.match(pending.text, /2027-03-12 à 14:30/);
    assert.equal(pending.event_date, data.date);
    assert.equal(pending.event_link, data.link);
    assert.equal((await app.request(`/api/admin/posts/${created.body.id}`, { method: 'POST', token: member, data: { action: 'publish' } })).status, 403);
    assert.equal((await app.request(`/api/admin/posts/${created.body.id}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    assert.equal((await app.request('/api/events')).body.posts[0].id, created.body.id);
    assert.match((await app.request('/api/events')).body.posts[0].text, /14:30/);
    assert.equal((await app.request('/api/events')).body.posts[0].event_link, data.link);
    assert.equal((await app.request('/api/posts')).body.posts[0].id, created.body.id);
    assert.equal((await app.request('/api/posts')).body.posts[0].event_link, data.link);
    assert.equal((await app.request('/api/posts')).body.posts[0].event_date, data.date);
    assert.equal((await app.request(`/api/admin/posts/${created.body.id}`, { method: 'POST', token: admin, data: { action: 'remove' } })).status, 200);
    assert.deepEqual((await app.request('/api/events')).body.posts, []);
    const { time, link, ...withoutTime } = data;
    const withoutLink = await app.request('/api/events', { method: 'POST', token: member, data: withoutTime });
    assert.equal(withoutLink.status, 201);
    assert.equal('event_link' in (await app.request('/api/my-posts', { token: member })).body.posts.find(post => post.id === withoutLink.body.id), false);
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
    const upload = await fetch(`${app.origin}/api/events/media`, {
      method: 'POST', headers: { Origin: app.origin, Authorization: `Bearer ${token}`, 'Content-Type': 'image/png',
        'X-Post-Metadata': encodeURIComponent(JSON.stringify({ alias: 'Camille', city: 'Lyon', title: 'Rencontre', date: '2027-03-12', description: 'Un moment convivial.' })) },
      body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    });
    assert.equal(upload.status, 403);
    assert.equal(app.store.db.prepare('SELECT count(*) AS count FROM event_announcements').get().count, 0);
  } finally { await app.close(); }
});

test('event photos and videos remain private until moderation and disappear after removal', async () => {
  const app = await setup();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const member = (await signup('sortie-media@example.test')).body.token;
    const other = (await signup('autre-media@example.test')).body.token;
    const admin = (await signup('admin-media@example.test')).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-media@example.test');
    const metadata = { alias: 'Camille', city: 'Lyon', title: 'Bal', date: '2027-03-12', time: '14:30', description: 'Un moment convivial.', link: 'https://association.example/bal', category: 'bal' };
    const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64');
    const video = fs.readFileSync(path.join(__dirname, '..', 'media', 'exemple-1.webm'));
    const upload = (token, type, content, info = metadata, origin = app.origin) => fetch(`${app.origin}/api/events/media`, {
      method: 'POST', headers: { Origin: origin, ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': type,
        'X-Post-Metadata': encodeURIComponent(JSON.stringify(info)) }, body: content
    });
    assert.equal((await upload('', 'image/png', photo)).status, 401);
    assert.equal((await upload(member, 'image/png', photo, metadata, 'https://example.test')).status, 403);
    assert.equal((await upload(member, 'image/svg+xml', photo)).status, 415);
    assert.equal((await upload(member, 'image/png', Buffer.from('incorrect'))).status, 400);
    assert.equal((await upload(member, 'image/png', Buffer.alloc(20 * 1024 * 1024 + 1))).status, 413);
    assert.equal((await upload(member, 'image/png', photo, { ...metadata, date: '2027-02-29' })).status, 400);
    assert.equal((await upload(member, 'image/png', photo, { ...metadata, link: 'https://localhost' })).status, 400);
    assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM posts').get().n, 0);
    const ids = [];
    for (const [type, bytes, kind] of [['image/png', photo, 'image'], ['video/webm', video, 'video']]) {
      const response = await upload(member, type, bytes);
      assert.equal(response.status, 201);
      const { id, status } = await response.json();
      assert.equal(status, 'pending');
      ids.push(id);
      const address = `${app.origin}/api/posts/${id}/${kind}`;
      assert.equal((await fetch(address)).status, 401);
      assert.equal((await fetch(address, { headers: { Authorization: `Bearer ${other}` } })).status, 403);
      assert.equal((await fetch(address, { headers: { Authorization: `Bearer ${member}` } })).status, 200);
      assert.equal((await fetch(address, { headers: { Authorization: `Bearer ${admin}` } })).status, 200);
      const own = (await app.request('/api/my-posts', { token: member })).body.posts.find(post => post.id === id);
      assert.equal(own[`has_${kind}`], 1);
      const pending = (await app.request('/api/admin/posts', { token: admin })).body.posts.find(post => post.id === id);
      assert.equal(pending[`has_${kind}`], 1);
      assert.equal(pending.event_link, metadata.link);
    }
    assert.deepEqual((await app.request('/api/events')).body.posts, []);
    assert.deepEqual((await app.request('/api/posts')).body.posts, []);
    for (const [index, kind] of ['image', 'video'].entries()) {
      const id = ids[index];
      await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
      assert.equal((await fetch(`${app.origin}/api/posts/${id}/${kind}`)).status, 200);
      const published = (await app.request('/api/events?category=bal')).body.posts.find(post => post.id === id);
      assert.equal(published[`has_${kind}`], 1);
      assert.equal(published.event_date, metadata.date);
      assert.equal((await app.request('/api/posts')).body.posts.find(post => post.id === id)[`has_${kind}`], 1);
      assert.equal((await app.request('/api/posts?format=event')).body.posts.some(post => post.id === id), true);
      assert.equal((await app.request(`/api/posts?format=${kind === 'image' ? 'photo' : 'video'}`)).body.posts.some(post => post.id === id), true);
      await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'remove' } });
      assert.equal((await fetch(`${app.origin}/api/posts/${id}/${kind}`, { headers: { Authorization: `Bearer ${member}` } })).status, 404);
      assert.equal((await app.request('/api/events')).body.posts.some(post => post.id === id), false);
    }
  } finally { await app.close(); }
});

test('revoked or expired sessions during a media upload cannot save an event', { timeout: 30000 }, async () => {
  let now = Date.parse('2027-01-01T00:00:00Z');
  const app = await setup({ now: () => now });
  try {
    const metadata = { alias: 'Camille', city: 'Lyon', title: 'Bal', date: '2027-03-12', description: 'Un moment convivial.' };
    const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64');
    for (const mode of ['revoked', 'expired']) {
      const token = (await app.request('/api/register', { method: 'POST', data: { email: `${mode}-upload@example.test`, password: 'mot-de-passe-valide' } })).body.token;
      let release;
      let observed;
      const received = new Promise(resolve => { observed = resolve; });
      const listener = req => { if (req.url === '/api/events/media') req.once('data', observed); };
      app.server.on('request', listener);
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(photo.subarray(0, 8));
          release = () => { controller.enqueue(photo.subarray(8)); controller.close(); };
        }
      });
      const pending = fetch(`${app.origin}/api/events/media`, {
        method: 'POST', duplex: 'half',
        headers: { Origin: app.origin, Authorization: `Bearer ${token}`, 'Content-Type': 'image/png',
          'X-Post-Metadata': encodeURIComponent(JSON.stringify(metadata)) }, body: stream
      });
      await received;
      app.server.removeListener('request', listener);
      if (mode === 'revoked') assert.equal((await app.request('/api/logout', { method: 'POST', token, data: {} })).status, 200);
      else now += 8 * 86400000;
      release();
      const response = await pending;
      assert.equal(response.status, 401);
      assert.equal((await response.json()).code, 'invalid_session');
      assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM posts').get().n, 0);
      assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM event_announcements').get().n, 0);
      assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM post_images').get().n, 0);
    }
  } finally { await app.close(); }
});

test('moderation displays the proposed event link before it appears in the feed', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const signup = email => app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    const member = (await signup('auteur-lien@example.test')).body.token;
    await signup('admin-lien@example.test');
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin-lien@example.test');
    const event = await app.request('/api/events', { method: 'POST', token: member, data: {
      alias: 'Camille', city: 'Lyon', title: 'Bal', date: '2027-03-12', description: 'Un moment convivial.',
      link: 'https://association.example/bal'
    } });
    assert.equal(event.status, 201);
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    assert.equal(await page.evaluate("document.querySelectorAll('#feed a[href=\"https://association.example/bal\"]').length"), 0);
    await page.click('#account-details summary');
    await page.fill('#email', 'admin-lien@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!!document.querySelector('#moderation a[href=\"https://association.example/bal\"]')");
    assert.match(await page.text('#moderation'), /Lien à vérifier : https:\/\/association\.example\/bal/);
    assert.match(await page.text('#moderation'), /Date : 12\/03\/2027/);
    assert.equal(await page.evaluate("document.querySelector('#moderation a').rel"), 'noopener noreferrer');
    await page.click('#moderation button');
    await page.wait("!!document.querySelector('#feed a[href=\"https://association.example/bal\"]')");
    assert.match(await page.text('#feed'), /Date : 12\/03\/2027/);
    assert.equal(await page.evaluate("document.querySelector('#feed a[href=\"https://association.example/bal\"]').target"), '_blank');
    await page.click('#feed .post-reactions [data-kind=favorite]');
    await page.wait("document.querySelector('#feed .post-reactions [data-kind=favorite]')?.getAttribute('aria-pressed') === 'true'");
    await page.click('#my-favorites summary');
    await page.wait("document.getElementById('favorites-list').textContent.includes('Date : 12/03/2027')");
    assert.equal((await app.request(`/api/posts/${event.body.id}/report`, { method: 'POST', token: member, data: { reason: 'À vérifier' } })).status, 201);
    await page.click('#refresh-admin');
    await page.wait("document.getElementById('reports').textContent.includes('Date : 12/03/2027')");
    assert.match(await page.text('#reports'), /Motif : À vérifier/);
  } finally { await browser.close(); await app.close(); }
});

test('event media preview and submission preserve edits and publish only after approval', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`${app.origin}/#event-submit`, "document.readyState === 'complete'");
    await page.click('#event-account-link');
    await page.fill('#email', 'sortie-photo@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('event-form').hidden");
    const selectPhoto = `(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 2; canvas.height = 2;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const files = new DataTransfer(); files.items.add(new File([blob], 'photo.png', { type: 'image/png' }));
      const input = document.getElementById('event-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`;
    const selectVideo = `(async () => {
      const blob = await (await fetch('/media/exemple-1.webm')).blob();
      const files = new DataTransfer(); files.items.add(new File([blob], 'video.webm', { type: 'video/webm' }));
      const input = document.getElementById('event-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`;
    await page.evaluate(selectPhoto);
    assert.equal(await page.evaluate(`(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; })()`), true);
    await page.fill('#event-alias', 'Camille');
    await page.fill('#event-title', 'Bal');
    await page.fill('#event-city', 'Lyon');
    await page.evaluate("document.getElementById('event-date').value = '2027-03-12'");
    await page.fill('#event-description', 'Un moment convivial.');
    await page.evaluate(`(() => {
      const files = new DataTransfer(); files.items.add(new File(['x'], 'document.txt', { type: 'text/plain' }));
      const input = document.getElementById('event-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.click('#event-preview');
    assert.match(await page.text('#event-status'), /Choisissez une photo/);
    assert.equal(await page.evaluate("document.getElementById('event-preview-result').hidden"), true);
    await page.evaluate(selectPhoto);
    await page.click('#event-preview');
    await page.wait("document.getElementById('event-preview-image').naturalWidth === 2");
    assert.match(await page.text('#event-preview-media'), /photo\.png/);
    assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM posts').get().n, 0);
    await page.evaluate("window.oldEventPreview = document.getElementById('event-preview-image').src");
    await page.fill('#event-title', 'Bal du quartier');
    assert.equal(await page.evaluate("document.getElementById('event-preview-result').hidden"), true);
    assert.equal(await page.evaluate("fetch(window.oldEventPreview).then(() => false, () => true)"), true);
    await page.evaluate(`window.originalFetch = window.fetch;
      window.fetch = async (...args) => {
        if (args[0] === '/api/events/media' && args[1]?.method === 'POST' && !window.eventMediaWaiting) {
          window.eventMediaWaiting = true;
          await new Promise(resolve => { window.releaseEventMedia = resolve; });
        }
        return window.originalFetch(...args);
      };`);
    await page.click('#event-form button[type=submit]');
    await page.wait('window.eventMediaWaiting === true');
    await page.evaluate(selectVideo);
    await page.click('#event-preview');
    await page.wait("document.getElementById('event-preview-player').readyState >= 1");
    const newPreview = await page.evaluate("document.getElementById('event-preview-player').src");
    await page.evaluate("document.getElementById('event-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
    await page.evaluate('window.releaseEventMedia()');
    await page.wait("document.getElementById('event-status').textContent.includes('nouvelle saisie est conservée')");
    assert.equal(await page.evaluate("document.getElementById('event-file').files[0].name"), 'video.webm');
    assert.equal(await page.evaluate("document.getElementById('event-preview-result').hidden"), false);
    assert.equal(await page.evaluate("document.getElementById('event-preview-player').src"), newPreview);
    assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM event_announcements').get().n, 1);
    assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM post_images').get().n, 1);
    await page.click('#event-preview');
    await page.wait("document.getElementById('event-preview-player').readyState >= 1");
    await page.evaluate("window.oldEventVideo = document.getElementById('event-preview-player').src");
    await page.click('#event-remove-media');
    assert.equal(await page.evaluate("document.getElementById('event-file').files.length"), 0);
    assert.equal(await page.evaluate("document.getElementById('event-title').value"), 'Bal du quartier');
    assert.equal(await page.evaluate("fetch(window.oldEventVideo).then(() => false, () => true)"), true);
    await page.evaluate(selectVideo);
    await page.click('#event-preview');
    await page.click('#event-form button[type=submit]');
    await page.wait("document.getElementById('event-file').files.length === 0 && !document.querySelector('#event-form button[type=submit]').disabled");
    assert.equal(await page.evaluate("document.getElementById('event-preview-result').hidden"), true);
    assert.equal(await page.text('#event-description-count'), '0 / 500 caractères');
    assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM post_videos').get().n, 1);
    assert.equal((await app.request('/api/events')).body.posts.length, 0);
    await page.click('#my-posts summary');
    await page.wait("document.getElementById('my-posts-list').textContent.includes('Publication avec photo') && document.getElementById('my-posts-list').textContent.includes('Publication avec vidéo')");
    const admin = (await app.request('/api/register', { method: 'POST', data: { email: 'validation-photo@example.test', password: 'mot-de-passe-valide' } })).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('validation-photo@example.test');
    const moderator = await browser.page(app.origin, "document.readyState === 'complete'");
    await moderator.click('#account-details summary');
    await moderator.fill('#email', 'validation-photo@example.test');
    await moderator.fill('#password', 'mot-de-passe-valide');
    await moderator.click('#account-form button[type=submit]');
    await moderator.wait("[...document.querySelectorAll('#moderation button')].some(button => button.textContent === 'Voir la photo')");
    await moderator.clickText('#moderation', 'Voir la photo');
    await moderator.wait("document.querySelector('#moderation img')?.naturalWidth === 2");
    await moderator.clickText('#moderation', 'Voir la vidéo');
    await moderator.wait("document.querySelector('#moderation video')?.readyState >= 1");
    for (const { post_id: id } of app.store.db.prepare('SELECT post_id FROM event_announcements').all()) {
      assert.equal((await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } })).status, 200);
    }
    const events = await browser.page(`${app.origin}/evenements`, "document.readyState === 'complete'");
    await events.wait("document.querySelectorAll('#announcements-list .post').length === 2");
    assert.equal(await events.evaluate("document.querySelector('#announcements-list img').loading"), 'lazy');
    await events.evaluate("document.querySelector('#announcements-list img').scrollIntoView()");
    await events.wait("document.querySelector('#announcements-list img')?.naturalWidth === 2");
    assert.match(await events.evaluate("document.querySelector('#announcements-list video').src"), /\/api\/posts\/[^/]+\/video$/);
    assert.equal(await events.evaluate("document.querySelector('#announcements-list video').controls"), true);
    assert.equal(await events.evaluate("document.querySelector('#announcements-list video').preload"), 'none');
    await page.evaluate(selectPhoto);
    await page.fill('#event-alias', 'Camille');
    await page.fill('#event-title', 'Autre sortie');
    await page.fill('#event-city', 'Lyon');
    await page.evaluate("document.getElementById('event-date').value = '2027-03-12'");
    await page.fill('#event-description', 'Autre activité.');
    await page.click('#event-preview');
    await page.wait("document.getElementById('event-preview-image').naturalWidth === 2");
    await page.evaluate("window.expiredEventPreview = document.getElementById('event-preview-image').src");
    app.store.db.prepare('DELETE FROM sessions WHERE account_id=(SELECT id FROM accounts WHERE email=?)').run('sortie-photo@example.test');
    await page.click('#event-form button[type=submit]');
    await page.wait("document.getElementById('event-form').hidden");
    assert.equal(await page.text('#event-description-count'), '0 / 500 caractères');
    assert.equal(await page.evaluate("document.getElementById('event-file').files.length"), 0);
    assert.equal(await page.evaluate("document.getElementById('event-preview-image').getAttribute('src')"), null);
    assert.equal(await page.evaluate("fetch(window.expiredEventPreview).then(() => false, () => true)"), true);
    assert.match(await page.text('#status'), /session a expiré/i);
    assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM event_announcements').get().n, 2);
    assert.deepEqual(page.errors, []);
    assert.deepEqual(events.errors, []);
    assert.deepEqual(moderator.errors, []);
  } finally { await browser.close(); await app.close(); }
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
    assert.equal(await page.text('#event-description-count'), '0 / 500 caractères');
    assert.equal(await page.evaluate("document.getElementById('event-description').getAttribute('aria-describedby')"), 'event-description-count event-description-count-help');
    await page.fill('#event-description', 'Bonjour 😊');
    assert.equal(await page.text('#event-description-count'), '10 / 500 caractères');
    await page.fill('#event-description', 'x'.repeat(501));
    assert.equal(await page.text('#event-description-count'), '500 / 500 caractères');
    await page.fill('#event-alias', 'Camille');
    await page.fill('#event-title', 'Rencontre de quartier');
    assert.equal(await page.evaluate(`(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })()`), true);
    await page.fill('#event-city', 'Lyon');
    await page.evaluate("document.getElementById('event-date').value = '2027-03-12'");
    await page.fill('#event-description', '<img src=x>');
    await page.click('#event-preview');
    assert.equal(await page.evaluate("document.getElementById('event-preview-result').hidden"), false);
    assert.equal(await page.text('#event-preview-date'), 'Date : 12/03/2027');
    assert.equal(await page.evaluate("document.querySelector('#event-preview-result img').hidden"), true);
    assert.equal(app.store.db.prepare("SELECT count(*) AS count FROM event_announcements").get().count, 0);
    await page.evaluate("document.getElementById('event-time').value = '14:30'");
    await page.fill('#event-description', 'Un moment convivial.');
    await page.fill('#event-link', 'https://association.example/evenement');
    assert.equal(await page.evaluate("document.getElementById('event-preview-result').hidden"), true);
    await page.click('#event-preview');
    assert.match(await page.text('#event-preview-result'), /Rencontre de quartier/);
    assert.match(await page.text('#event-preview-result'), /12\/03\/2027 à 14:30/);
    assert.match(await page.text('#event-preview-result'), /association\.example\/evenement/);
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
    assert.equal(await page.text('#event-description-count'), `${'Modification en cours.'.length} / 500 caractères`);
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
    app.store.db.prepare("UPDATE posts SET text = text || ? WHERE id = ?").run(' Repère : 2027-03-12', id);
    await app.request(`/api/admin/posts/${id}`, { method: 'POST', token: admin, data: { action: 'publish' } });
    await page.click('#logout');
    await page.wait("document.getElementById('event-form').hidden");
    assert.equal(await page.text('#event-description-count'), '0 / 500 caractères');
    await page.click('#events-card-link');
    await page.wait("location.pathname === '/evenements' && document.querySelector('#announcements-list .post')");
    assert.match(await page.text('#announcements-list'), /Rencontre de quartier/);
    assert.match(await page.text('#announcements-list'), /14:30/);
    assert.match(await page.text('#announcements-list .post > p'), /Date : 12\/03\/2027 à 14:30/);
    assert.match(await page.text('#announcements-list .post > p'), /Repère : 2027-03-12/);
    assert.equal(await page.evaluate("document.querySelector('#announcements-list a').href"), 'https://association.example/evenement');
    assert.equal(await page.evaluate("document.querySelector('#announcements-list a').rel"), 'noopener noreferrer');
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

test('event list formats only matching generated dates', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'dates@example.test', password: 'mot-de-passe-valide' } });
    const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get('dates@example.test').id;
    const insert = app.store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'published',?)");
    const event = app.store.db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)');
    insert.run('date-match', owner, 'Camille', 'Lyon', 'Événement : Bal\nDate : 2027-03-12\nRepère : 2027-03-12', '2026-01-01');
    event.run('date-match', '2027-03-12');
    insert.run('date-other', owner, 'Camille', 'Lyon', 'Événement : Atelier\nDate : 2027-03-13\nTexte ancien', '2026-01-02');
    event.run('date-other', '2027-03-12');
    insert.run('date-multiline', owner, 'Camille', 'Lyon', 'Événement : Une sortie\nsur deux lignes\nDate : 2027-03-12 à 14:30\nRepère : 2027-03-12', '2026-01-03');
    event.run('date-multiline', '2027-03-12');
    const page = await browser.page(`${app.origin}/evenements`, "document.querySelectorAll('#announcements-list .post').length === 3");
    const texts = await page.evaluate("[...document.querySelectorAll('#announcements-list .post > p')].map(item => item.textContent)");
    assert.ok(texts.includes('Événement : Bal\nDate : 12/03/2027\nRepère : 2027-03-12'));
    assert.ok(texts.includes('Événement : Atelier\nDate : 2027-03-13\nTexte ancien'));
    assert.ok(texts.includes('Événement : Une sortie\nsur deux lignes\nDate : 12/03/2027 à 14:30\nRepère : 2027-03-12'));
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

test('homepage shows a continuous paginated feed before the other sections', { skip: !browserPath, timeout: 60000 }, async () => {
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
    assert.equal(await page.evaluate("document.getElementById('feed-tools').open"), false);
    await page.viewport(1440, 900);
    assert.equal(await page.evaluate("document.getElementById('account-details').open"), false);
    assert.equal(await page.evaluate("document.getElementById('more-navigation').open"), false);
    assert.equal(await page.evaluate("new Set(['#account-details > summary', '#search-nav', '#more-navigation > summary'].map(selector => getComputedStyle(document.querySelector(selector)).backgroundColor)).size"), 3);
    assert.equal(await page.text('#feed .post-avatar'), 'C');
    assert.equal(await page.evaluate("document.querySelector('#feed .post-avatar').getAttribute('aria-hidden')"), 'true');
    assert.match(await page.text('#feed .post-meta strong'), /Camille · Lyon/);
    assert.ok(await page.text('#feed .post-meta small'));
    assert.equal(await page.evaluate("Boolean(document.querySelector('#feed .post-controls .post-reactions') && document.querySelector('#feed .post-controls .post-city-button'))"), true);
    assert.equal(await page.evaluate("document.querySelector('.navigation > h2')"), null);
    assert.equal(await page.evaluate("document.getElementById('email').checkVisibility()"), false);
    assert.equal(await page.evaluate("Math.abs(document.querySelector('.feed-panel').getBoundingClientRect().right - document.querySelector('.layout').getBoundingClientRect().right) < 1"), true);
    assert.equal(await page.evaluate("document.querySelectorAll('#feed-first .post').length"), 2);
    assert.equal(await page.evaluate("document.querySelectorAll('#feed-rest .post').length"), 98);
    assert.equal(await page.evaluate("document.querySelector('#feed-first').nextElementSibling.id"), 'feed-rest');
    assert.equal(await page.evaluate(`(() => {
      const posts = [...document.querySelectorAll('#feed .post')];
      const colors = posts.map(post => getComputedStyle(post).backgroundColor);
      return new Set(colors.slice(0, 4)).size === 4 &&
        colors.every((color, index) => color === colors[index % 4]) &&
        posts.every((post, index) => !index || post.getBoundingClientRect().top > posts[index - 1].getBoundingClientRect().bottom);
    })()`), true);
    assert.equal(await page.evaluate("new Set([...document.querySelectorAll('.feed-tabs button')].map(button => getComputedStyle(button).backgroundColor)).size"), 4);
    assert.equal(await page.evaluate("document.getElementById('feed').compareDocumentPosition(document.getElementById('events')) & Node.DOCUMENT_POSITION_FOLLOWING"), 4);
    assert.equal(await page.evaluate("document.getElementById('feed').compareDocumentPosition(document.getElementById('video-formats')) & Node.DOCUMENT_POSITION_FOLLOWING"), 4);
    assert.equal(await page.evaluate("document.querySelectorAll('#video-reel video').length"), 3);
    assert.equal(await page.evaluate("document.querySelector('#feed').firstElementChild.id"), 'feed-first');
    assert.deepEqual(await page.evaluate(`(() => {
      let posts = 0; const positions = [];
      document.querySelectorAll('#feed .post, #feed .ad').forEach(element => {
        if (element.classList.contains('post')) posts++; else positions.push(posts);
      });
      return positions;
    })()`), [10, 20, 30, 40, 50, 60, 70, 80, 90]);
    assert.equal(await page.evaluate("document.getElementById('load-more').hidden"), false);
    await page.click('#load-more');
    await page.wait("document.querySelectorAll('#feed .post').length === 102");
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .ad').length"), 10);
    assert.equal(await page.evaluate("document.querySelector('#feed-rest .post:nth-last-child(2)').previousElementSibling.className"), 'ad');
    assert.equal(await page.evaluate("document.getElementById('load-more').hidden"), true);
    await page.viewport(320, 800);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    const feedRequests = page.requests.filter(request => request.url.includes('/api/posts')).length;
    await page.click('#skip-feed');
    await page.wait("location.hash === '#events' && document.activeElement.id === 'events'");
    assert.ok(await page.evaluate("document.getElementById('events').getBoundingClientRect().top >= 0 && document.getElementById('events').getBoundingClientRect().top < innerHeight"));
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .post').length"), 102);
    assert.equal(page.requests.filter(request => request.url.includes('/api/posts')).length, feedRequests);
    await page.click('.back-to-feed');
    await page.wait("location.hash === '#feed-title' && document.activeElement.id === 'feed-title'");
    assert.equal(await page.evaluate("document.getElementById('feed-title').getBoundingClientRect().top < 100"), true);
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .post').length"), 102);
    await page.click('.feed-tabs [data-filter="professionnel"]');
    await page.wait("document.querySelectorAll('#feed .post').length === 1");
    assert.equal(await page.evaluate("Array.from(document.querySelectorAll('[data-filter=\"professionnel\"]')).every(item => item.getAttribute('aria-pressed') === 'true')"), true);
    await page.click('.feed-tabs [data-filter="local"]');
    await page.wait("document.querySelectorAll('#feed .post').length === 100");
    assert.equal(await page.evaluate("!document.getElementById('local-city-form').hidden"), true);
    assert.equal(await page.evaluate("Array.from(document.querySelectorAll('[data-filter=\"local\"]')).every(item => item.getAttribute('aria-pressed') === 'true')"), true);
    await page.click('.feed-tabs [data-filter="professionnel"]');
    await page.wait("document.querySelectorAll('#feed .post').length === 1");
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .ad').length"), 0);
    assert.equal(await page.evaluate("document.getElementById('video-formats').hidden"), false);
    await page.viewport(950, 800);
    assert.equal(await page.evaluate("Math.abs(document.querySelector('#account-details > summary').getBoundingClientRect().top - document.querySelector('#more-navigation > summary').getBoundingClientRect().top) < 1"), true);
    await page.click('#account-details summary');
    assert.equal(await page.evaluate("document.getElementById('email').checkVisibility()"), true);
    await page.click('#account-details summary');
    await page.viewport(320, 800);
    assert.equal(await page.evaluate("new Set([...document.querySelectorAll('.feed-tabs button')].map(button => button.getBoundingClientRect().top)).size"), 2);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.feed-tabs button')].every(button => button.getBoundingClientRect().height >= 44)"), true);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await page.click('#account-details summary');
    assert.equal(await page.evaluate("document.getElementById('account-details').open && document.getElementById('email').checkVisibility()"), true);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await page.click('#account-details summary');
    assert.equal(await page.evaluate("document.getElementById('account-details').open"), false);
    await page.click('#more-navigation summary');
    assert.equal(await page.evaluate("new Set([...document.querySelectorAll('.more-navigation-links a')].map(link => getComputedStyle(link).backgroundColor)).size"), 4);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.more-navigation-links a')].every(link => link.getBoundingClientRect().height >= 44)"), true);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
    await page.click('#more-navigation summary');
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
    assert.deepEqual(Object.keys(feed[0]).sort(), ['alias', 'city', 'created_at', 'has_video', 'id', 'likes_count', 'text', 'type']);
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
    assert.equal('event_date' in reports[0], false);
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
    assert.equal((await app.request('/api/admin/reports', { token })).body.code, 'email_verification_required');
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

async function seedModerationPages(app) {
  const email = 'pages-moderation@example.test';
  const password = 'mot-de-passe-valide';
  const token = (await app.request('/api/register', { method: 'POST', data: { email, password } })).body.token;
  app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run(email);
  const owner = app.store.db.prepare('SELECT id FROM accounts WHERE email=?').get(email).id;
  const post = app.store.db.prepare('INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,?,?)');
  const report = app.store.db.prepare('INSERT INTO reports(id,post_id,reporter_id,reason,created_at) VALUES (?,?,?,?,?)');
  app.store.transaction(() => {
    for (const state of ['pending', 'published']) {
      for (let index = 0; index < 101; index++) {
        const id = randomUUID();
        post.run(id, owner, 'Camille', 'Lyon', `Annonce ${state} ${index}`, state, '2026-01-01T00:00:00.000Z');
        if (state === 'published') report.run(randomUUID(), id, owner, `Motif ${index}`, '2026-01-01T00:00:00.000Z');
      }
    }
  });
  return { email, password, token };
}

test('moderation pages are complete, stable for equal dates and admin-only', async () => {
  const app = await setup();
  try {
    const { token } = await seedModerationPages(app);
    const member = (await app.request('/api/register', { method: 'POST',
      data: { email: 'pages-membre@example.test', password: 'mot-de-passe-valide' } })).body.token;
    assert.equal((await app.request('/api/admin/reports')).status, 401);
    assert.equal((await app.request('/api/admin/reports', { token: member })).status, 403);
    assert.equal((await app.request('/api/admin/posts?before=invalid', { token })).status, 400);
    assert.equal((await app.request('/api/admin/reports?after=invalid%20id', { token })).status, 400);
    assert.equal((await app.request('/api/admin/reports?after=x&after=y', { token })).status, 400);
    const first = (await app.request('/api/admin/posts', { token })).body;
    assert.equal(first.posts.length, 100);
    assert.equal(first.reports.length, 100);
    const second = (await app.request(`/api/admin/posts?before=${first.nextPostsCursor}`, { token })).body;
    const third = (await app.request(`/api/admin/posts?before=${second.nextPostsCursor}`, { token })).body;
    const posts = [...first.posts, ...second.posts, ...third.posts];
    assert.equal(posts.length, 202);
    assert.equal(new Set(posts.map(post => post.id)).size, 202);
    assert.deepEqual(posts.map(post => post.status), [...Array(101).fill('pending'), ...Array(101).fill('published')]);
    assert.equal(third.nextPostsCursor, null);
    const moreReports = (await app.request(`/api/admin/reports?after=${first.nextReportsCursor}`, { token })).body;
    assert.equal(moreReports.reports.length, 1);
    assert.equal(new Set([...first.reports, ...moreReports.reports].map(report => report.id)).size, 101);
    assert.equal(moreReports.nextCursor, null);
    const postCursorId = first.nextPostsCursor.split('.')[1];
    assert.equal((await app.request(`/api/admin/posts/${postCursorId}`, { method: 'POST', token, data: { action: 'publish' } })).status, 200);
    assert.equal((await app.request(`/api/admin/posts?before=${first.nextPostsCursor}`, { token })).status, 409);
    assert.equal((await app.request(`/api/admin/reports/${first.nextReportsCursor}`, { method: 'POST', token })).status, 200);
    assert.equal((await app.request(`/api/admin/reports?after=${first.nextReportsCursor}`, { token })).status, 409);
  } finally { await app.close(); }
});

test('moderation interface can load all posts and reports', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const { email, password } = await seedModerationPages(app);
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', email);
    await page.fill('#password', password);
    await page.click('#account-form button[type=submit]');
    await page.wait("document.querySelectorAll('#moderation article').length === 100 && document.querySelectorAll('#reports article').length === 100");
    await page.evaluate(`window.originalFetch = window.fetch; window.holdPage = true;
      window.fetch = async (...args) => {
        const response = await window.originalFetch(...args);
        if (window.holdPage && args[0].startsWith('/api/admin/posts?before=')) {
          window.holdPage = false; window.adminPageWaiting = true;
          await new Promise(resolve => { window.releaseAdminPage = resolve; });
        }
        return response;
      }`);
    await page.click('#moderation-more');
    await page.wait('window.adminPageWaiting === true');
    await page.click('#refresh-admin');
    await page.wait("!document.getElementById('moderation-more').disabled");
    await page.evaluate('window.releaseAdminPage()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.evaluate("document.querySelectorAll('#moderation article').length"), 100);
    await page.click('#moderation-more');
    await page.wait("document.querySelectorAll('#moderation article').length === 200");
    await page.click('#moderation-more');
    await page.wait("document.querySelectorAll('#moderation article').length === 202");
    assert.equal(await page.evaluate("document.getElementById('moderation-more').hidden"), true);
    await page.click('#reports-more');
    await page.wait("document.querySelectorAll('#reports article').length === 101");
    assert.equal(await page.evaluate("document.getElementById('reports-more').hidden"), true);
    await page.click('#logout');
    await page.wait("document.getElementById('admin').hidden");
    assert.equal(await page.evaluate("document.querySelectorAll('#moderation article, #reports article').length"), 0);
  } finally { await browser.close(); await app.close(); }
});

test('moderation ignores older refresh results and errors', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const email = 'moderation-actualisation@example.test';
    const password = 'mot-de-passe-valide';
    const signup = await app.request('/api/register', { method: 'POST', data: { email, password } });
    const adminToken = signup.body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run(email);
    const created = await app.request('/api/posts', { method: 'POST', token: adminToken,
      data: { alias: 'Camille', city: 'Lyon', text: 'Annonce à modérer' } });
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', email);
    await page.fill('#password', password);
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('admin').hidden && !document.querySelector('#account-form button[type=submit]').disabled");
    await page.wait("document.getElementById('moderation').textContent.includes('En attente de validation')");
    await page.evaluate(`window.originalFetch = window.fetch; window.adminRefreshCount = 0;
      window.fetch = async (...args) => {
        const count = args[0] === '/api/admin/posts' ? ++window.adminRefreshCount : 0;
        const response = await window.originalFetch(...args);
        if (count === 1 || count === 3) {
          window['adminWaiting' + count] = true;
          await new Promise(resolve => { window['releaseAdmin' + count] = resolve; });
        }
        if (count === 3) return new Response(JSON.stringify({ error: 'Ancienne erreur de modération' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } });
        if (count === 4) window.adminRefresh4Finished = true;
        if (count === 5) return new Response(JSON.stringify({ error: 'Erreur actuelle de modération' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } });
        return response;
      }`);
    await page.click('#refresh-admin');
    await page.wait('window.adminWaiting1 === true');
    assert.equal((await app.request(`/api/admin/posts/${created.body.id}`, {
      method: 'POST', token: adminToken, data: { action: 'publish' }
    })).status, 200);
    await page.click('#refresh-admin');
    await page.wait("document.getElementById('moderation').textContent.includes('Publiée')");
    await page.evaluate('window.releaseAdmin1()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.evaluate("document.getElementById('moderation').textContent.includes('En attente de validation')"), false);
    assert.equal(await page.evaluate("document.getElementById('moderation').textContent.includes('Publiée')"), true);

    await page.click('#refresh-admin');
    await page.wait('window.adminWaiting3 === true');
    await page.click('#refresh-admin');
    await page.wait('window.adminRefresh4Finished === true');
    await page.evaluate("document.getElementById('status').textContent = 'Message actuel'; window.releaseAdmin3()");
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#status'), 'Message actuel');

    await page.click('#refresh-admin');
    await page.wait("document.getElementById('status').textContent.includes('Erreur actuelle de modération')");
    app.store.db.prepare('DELETE FROM sessions').run();
    await page.click('#refresh-admin');
    await page.wait("document.getElementById('signed-in').hidden && document.getElementById('status').textContent.includes('Votre session a expiré')");
    assert.equal(await page.evaluate("document.getElementById('moderation').childElementCount"), 0);
  } finally { await browser.close(); await app.close(); }
});

test('late moderation actions cannot affect a new session and expired media keeps the expiry message', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const password = 'mot-de-passe-valide';
    const firstEmail = 'admin-actions-un@example.test';
    const secondEmail = 'admin-actions-deux@example.test';
    const firstToken = (await app.request('/api/register', { method: 'POST', data: { email: firstEmail, password } })).body.token;
    await app.request('/api/register', { method: 'POST', data: { email: secondEmail, password } });
    const memberToken = (await app.request('/api/register', { method: 'POST',
      data: { email: 'signalement-action@example.test', password } })).body.token;
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email IN (?,?)").run(firstEmail, secondEmail);
    const createPost = async text => (await app.request('/api/posts', { method: 'POST', token: firstToken,
      data: { alias: 'Camille', city: 'Lyon', text } })).body.id;
    const publishId = await createPost('Validation différée');
    await createPost('Retrait différé');
    const reportedId = await createPost('Signalement différé');
    const imageId = await createPost('Photo privée');
    const changedId = await createPost('Action déjà traitée');
    app.store.db.prepare('INSERT INTO post_images(post_id,content_type,content) VALUES (?,?,?)')
      .run(imageId, 'image/png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64'));
    await app.request(`/api/admin/posts/${reportedId}`, { method: 'POST', token: firstToken, data: { action: 'publish' } });
    await app.request(`/api/posts/${reportedId}/report`, { method: 'POST', token: memberToken, data: { reason: 'À vérifier' } });
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    const login = async email => {
      await page.fill('#email', email);
      await page.fill('#password', password);
      await page.click('#account-form button[type=submit]');
      await page.wait("!document.getElementById('admin').hidden && !document.querySelector('#account-form button[type=submit]').disabled");
    };
    const logout = async () => {
      await page.click('#logout');
      await page.wait("document.getElementById('signed-in').hidden");
    };
    const clickPost = (text, label) => page.evaluate(`(() => {
      const card = [...document.querySelectorAll('#moderation article')].find(item => item.textContent.includes(${JSON.stringify(text)}));
      const control = card && [...card.querySelectorAll('button')].find(item => item.textContent === ${JSON.stringify(label)});
      if (!control) throw new Error('Action de modération introuvable');
      control.click();
    })()`);
    await page.click('#account-details summary');
    await login(firstEmail);
    await page.evaluate(`window.originalFetch = window.fetch; window.moderationActions = 0; window.moderationRefreshes = 0;
      window.fetch = async (...args) => {
        if (args[0] === '/api/admin/posts') window.moderationRefreshes++;
        const action = /^\\/api\\/admin\\/(?:posts|reports)\\//.test(args[0]) && args[1]?.method === 'POST';
        const response = await window.originalFetch(...args);
        if (action) {
          const count = ++window.moderationActions;
          if (count <= 3) {
            window['moderationActionWaiting' + count] = true;
            await new Promise(resolve => { window['releaseModerationAction' + count] = resolve; });
            if (count === 2) return new Response(JSON.stringify({ error: 'Ancienne erreur de modération' }),
              { status: 500, headers: { 'Content-Type': 'application/json' } });
          }
        }
        return response;
      }`);
    const releaseAfterSwitch = async (count, nextEmail) => {
      await page.wait(`window.moderationActionWaiting${count} === true`);
      await logout();
      await login(nextEmail);
      const currentStatus = await page.text('#status');
      const refreshes = await page.evaluate('window.moderationRefreshes');
      await page.evaluate(`window.releaseModerationAction${count}()`);
      await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
      assert.equal(await page.text('#status'), currentStatus);
      assert.equal(await page.evaluate('window.moderationRefreshes'), refreshes);
      assert.equal(await page.evaluate("document.getElementById('admin').hidden"), false);
    };
    await clickPost('Validation différée', 'Valider');
    await releaseAfterSwitch(1, secondEmail);
    assert.equal(app.store.db.prepare('SELECT status FROM posts WHERE id=?').get(publishId).status, 'published');
    await page.clickText('#reports', 'Marquer comme traité');
    await releaseAfterSwitch(2, firstEmail);
    await clickPost('Retrait différé', 'Retirer');
    await releaseAfterSwitch(3, secondEmail);

    await app.request(`/api/admin/posts/${changedId}`, { method: 'POST', token: firstToken, data: { action: 'publish' } });
    await clickPost('Action déjà traitée', 'Valider');
    await page.wait("document.getElementById('status').textContent.includes('Publication introuvable ou déjà modifiée')");
    app.store.db.prepare('DELETE FROM sessions').run();
    await clickPost('Photo privée', 'Voir la photo');
    await page.wait("document.getElementById('signed-in').hidden && document.getElementById('status').textContent.includes('Votre session a expiré')");
  } finally { await browser.close(); await app.close(); }
});

test('report responses and controls follow the originating session', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const password = 'mot-de-passe-valide';
    const adminEmail = 'admin-signalement@example.test';
    const firstEmail = 'premier-signalement@example.test';
    const secondEmail = 'second-signalement@example.test';
    const adminToken = (await app.request('/api/register', { method: 'POST', data: { email: adminEmail, password } })).body.token;
    await app.request('/api/register', { method: 'POST', data: { email: firstEmail, password } });
    await app.request('/api/register', { method: 'POST', data: { email: secondEmail, password } });
    app.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run(adminEmail);
    const ids = [];
    for (const text of ['Signalement un', 'Signalement deux', 'Signalement trois', 'Signalement quatre']) {
      const created = await app.request('/api/posts', { method: 'POST', token: adminToken,
        data: { alias: 'Camille', city: 'Lyon', text } });
      ids.push(created.body.id);
      await app.request(`/api/admin/posts/${created.body.id}`, { method: 'POST', token: adminToken, data: { action: 'publish' } });
    }
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    const login = async email => {
      await page.fill('#email', email);
      await page.fill('#password', password);
      await page.click('#account-form button[type=submit]');
      await page.wait("!document.getElementById('signed-in').hidden && !document.querySelector('#account-form button[type=submit]').disabled");
      await page.wait("document.querySelectorAll('#feed article.post button').length > 0");
    };
    const logout = async () => {
      await page.click('#logout');
      await page.wait("document.getElementById('signed-in').hidden");
    };
    const clickReport = text => page.evaluate(`(() => {
      const card = [...document.querySelectorAll('#feed article.post')].find(item => item.textContent.includes(${JSON.stringify(text)}));
      const control = card && [...card.querySelectorAll('button')].find(item => item.textContent === 'Signaler');
      if (!control) throw new Error('Bouton de signalement introuvable');
      control.click();
    })()`);
    await page.click('#account-details summary');
    await login(firstEmail);
    await page.evaluate(`window.prompt = () => 'À vérifier'; window.originalFetch = window.fetch; window.reportRequests = 0;
      window.fetch = async (...args) => {
        const report = /^\\/api\\/posts\\/[^/]+\\/report$/.test(args[0]);
        const count = report ? ++window.reportRequests : 0;
        const response = await window.originalFetch(...args);
        if (count && count <= 2) {
          window['reportWaiting' + count] = true;
          await new Promise(resolve => { window['releaseReport' + count] = resolve; });
          if (count === 2) return new Response(JSON.stringify({ error: 'Ancienne erreur de signalement' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } });
        }
        return response;
      };
      window.oldReportButton = [...[...document.querySelectorAll('#feed article.post')]
        .find(item => item.textContent.includes('Signalement trois')).querySelectorAll('button')]
        .find(item => item.textContent === 'Signaler');`);
    await clickReport('Signalement un');
    await page.wait('window.reportWaiting1 === true');
    await clickReport('Signalement un');
    assert.equal(await page.evaluate('window.reportRequests'), 1);
    await logout();
    await login(secondEmail);
    const secondStatus = await page.text('#status');
    await page.evaluate('window.oldReportButton.click(); window.releaseReport1()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#status'), secondStatus);
    assert.equal(await page.evaluate('window.reportRequests'), 1);
    assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM reports WHERE post_id=?').get(ids[0]).n, 1);

    await clickReport('Signalement deux');
    await page.wait('window.reportWaiting2 === true');
    await logout();
    await login(firstEmail);
    const firstStatus = await page.text('#status');
    await page.evaluate('window.releaseReport2()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#status'), firstStatus);
    await clickReport('Signalement trois');
    await page.wait("document.getElementById('status').textContent.includes('Signalement transmis')");
    await clickReport('Signalement trois');
    await page.wait("document.getElementById('status').textContent.includes('Publication déjà signalée')");
    app.store.db.prepare('DELETE FROM sessions').run();
    await clickReport('Signalement quatre');
    await page.wait("document.getElementById('signed-in').hidden && document.getElementById('status').textContent.includes('Votre session a expiré')");
  } finally { await browser.close(); await app.close(); }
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
    const pasteCode = (selector, text) => page.evaluate(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      const clipboard = new DataTransfer();
      clipboard.setData('text/plain', ${JSON.stringify(text)});
      const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard });
      input.dispatchEvent(event);
      return { prevented: event.defaultPrevented, value: input.value };
    })()`);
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
    assert.deepEqual(await pasteCode('#verification-code', ` \n${messages[0].code}\r\n `),
      { prevented: true, value: messages[0].code });
    assert.deepEqual(await pasteCode('#verification-code', 'pas un code'), { prevented: false, value: messages[0].code });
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
    assert.deepEqual(await pasteCode('#recovery-code', `\t${messages[1].code}\n`),
      { prevented: true, value: messages[1].code });
    await page.fill('#recovery-password', 'nouveau-mot-de-passe');
    await page.fill('#recovery-confirm', 'autre-mot-de-passe');
    await page.evaluate(`window.originalRecoveryFetch = window.fetch;
      window.resetAttempts = 0;
      window.fetch = (...args) => {
        if (args[0] === '/api/password/reset') window.resetAttempts++;
        return window.originalRecoveryFetch(...args);
      };`);
    await page.click('#recovery-reset-form button');
    assert.equal(await page.evaluate("document.activeElement.id"), 'recovery-confirm');
    assert.equal(await page.evaluate("document.getElementById('recovery-confirm').getAttribute('aria-invalid')"), 'true');
    assert.equal(await page.evaluate("document.getElementById('recovery-confirm').getAttribute('aria-describedby')"), 'recovery-confirm-error');
    assert.equal(await page.evaluate("document.getElementById('recovery-confirm-error').hidden"), false);
    assert.equal(await page.evaluate('window.resetAttempts'), 0);
    await page.fill('#recovery-confirm', 'nouveau-mot-de-passe');
    assert.equal(await page.evaluate("document.getElementById('recovery-confirm-error').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('recovery-confirm').hasAttribute('aria-invalid')"), false);
    assert.equal(await page.evaluate("document.getElementById('recovery-confirm').hasAttribute('aria-describedby')"), false);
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

test('a late initial email status cannot change a newly signed-in account', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup({ requireVerifiedEmail: true, mail: { async sendCode() {} } });
  const originalEmit = app.server.emit;
  let releaseStatus;
  let statusResponse;
  let statusReceived;
  const received = new Promise(resolve => { statusReceived = resolve; });
  app.server.emit = function(event, ...args) {
    if (event === 'request' && args[0].url === '/api/status') {
      statusResponse = args[1];
      releaseStatus = () => {
        statusResponse.writeHead(200, { 'Content-Type': 'application/json' });
        statusResponse.end(JSON.stringify({ emailAvailable: false, verificationRequired: false }));
      };
      statusReceived();
      return true;
    }
    return originalEmit.call(this, event, ...args);
  };
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await received;
    await page.click('#account-details summary');
    await page.fill('#email', 'initial@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate("document.getElementById('post-form').hidden"), true);
    releaseStatus();
    await page.wait("performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/api/status') && entry.responseEnd > 0)");
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.evaluate("document.getElementById('post-form').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('verify-email').hidden"), false);
  } finally {
    app.server.emit = originalEmit;
    if (statusResponse && !statusResponse.writableEnded) statusResponse.destroy();
    await browser.close();
    await app.close();
  }
});

test('recovery preserves later edits and ignores responses after a session change', { skip: !browserPath, timeout: 60000 }, async () => {
  const messages = [];
  let delivered;
  let deliveredAgain;
  const delivery = new Promise(resolve => { delivered = resolve; });
  const secondDelivery = new Promise(resolve => { deliveredAgain = resolve; });
  const app = await setup({ requireVerifiedEmail: true, mail: { async sendCode(to, purpose, code) {
    messages.push({ to, purpose, code });
    if (messages.length === 1) delivered();
    else deliveredAgain();
  } } });
  const browser = await launchBrowser();
  try {
    await app.request('/api/register', { method: 'POST', data: { email: 'reprise@example.test', password: 'mot-de-passe-valide' } });
    app.store.db.prepare('UPDATE accounts SET email_verified=1 WHERE email=?').run('reprise@example.test');
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.wait("!document.getElementById('recovery').hidden");
    await page.click('#recovery summary');
    await page.evaluate(`window.originalFetch = window.fetch; window.recoveryRequests = 0; window.resetRequests = 0;
      window.fetch = async (...args) => {
        const count = args[0] === '/api/password/request' ? ++window.recoveryRequests : 0;
        if (args[0] === '/api/password/reset') window.resetRequests++;
        const response = await window.originalFetch(...args);
        if (args[0] === '/api/password/request') {
          window['recoveryWaiting' + count] = true;
          await new Promise(resolve => { window['releaseRecovery' + count] = resolve; });
        }
        if (args[0] === '/api/password/reset') {
          window.resetWaiting = true;
          await new Promise(resolve => { window.releaseReset = resolve; });
        }
        return response;
      }`);
    await page.fill('#recovery-email', 'reprise@example.test');
    await page.click('#recovery-request-form button');
    await page.wait('window.recoveryWaiting1 === true');
    await delivery;
    assert.equal(await page.evaluate("document.querySelector('#recovery-request-form button').disabled"), true);
    assert.equal(await page.evaluate("document.querySelector('#recovery-reset-form button').disabled"), true);
    await page.evaluate("document.getElementById('recovery-request-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
    await page.evaluate("document.getElementById('recovery-reset-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
    assert.equal(await page.evaluate('window.recoveryRequests'), 1);
    assert.equal(await page.evaluate('window.resetRequests'), 0);
    await page.fill('#recovery-email', 'autre@example.test');
    await page.evaluate('window.releaseRecovery1()');
    await page.wait("document.getElementById('status').textContent.includes('adresse précédente')");
    assert.equal(await page.evaluate("document.getElementById('recovery-email').value"), 'autre@example.test');

    await page.fill('#recovery-email', 'reprise@example.test');
    await page.fill('#recovery-code', messages[0].code);
    await page.fill('#recovery-password', 'nouveau-mot-de-passe');
    await page.fill('#recovery-confirm', 'nouveau-mot-de-passe');
    await page.click('#recovery-reset-form button');
    await page.wait('window.resetWaiting === true');
    assert.equal(await page.evaluate("document.querySelector('#recovery-reset-form button').disabled"), true);
    assert.equal(await page.evaluate("document.querySelector('#recovery-request-form button').disabled"), true);
    await page.evaluate("document.getElementById('recovery-reset-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
    await page.evaluate("document.getElementById('recovery-request-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
    assert.equal(await page.evaluate('window.resetRequests'), 1);
    assert.equal(await page.evaluate('window.recoveryRequests'), 1);
    await page.fill('#recovery-password', 'autre-mot-de-passe');
    await page.fill('#recovery-confirm', 'autre-mot-de-passe');
    await page.evaluate('window.releaseReset()');
    await page.wait("document.getElementById('status').textContent.includes('nouvelle saisie est conservée')");
    assert.equal(await page.evaluate("document.getElementById('recovery-password').value"), 'autre-mot-de-passe');
    assert.equal(await page.evaluate("document.getElementById('recovery').open"), true);

    await page.fill('#recovery-email', 'absent@example.test');
    await page.click('#recovery-request-form button');
    await page.wait('window.recoveryWaiting2 === true');
    await page.fill('#email', 'reprise@example.test');
    await page.fill('#password', 'nouveau-mot-de-passe');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    const statusBefore = await page.text('#status');
    await page.evaluate('window.releaseRecovery2()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#status'), statusBefore);
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    assert.equal(await page.evaluate("document.querySelector('#recovery-request-form button').disabled"), false);

    await app.request('/api/register', { method: 'POST', data: { email: 'autre@example.test', password: 'mot-de-passe-valide' } });
    app.store.db.prepare('UPDATE accounts SET email_verified=1 WHERE email=?').run('autre@example.test');
    await page.click('#recovery summary');
    await page.fill('#recovery-email', 'autre@example.test');
    await page.click('#recovery-request-form button');
    await page.wait('window.recoveryWaiting3 === true');
    await secondDelivery;
    await page.evaluate('window.releaseRecovery3()');
    await page.wait("document.getElementById('status').textContent.includes('Si un compte vérifié')");
    await page.fill('#recovery-code', messages[1].code);
    await page.fill('#recovery-password', 'autre-nouveau-mot-de-passe');
    await page.fill('#recovery-confirm', 'autre-nouveau-mot-de-passe');
    await page.evaluate('window.resetWaiting = false');
    await page.click('#recovery-reset-form button');
    await page.wait('window.resetWaiting === true');
    await page.fill('#email', 'reprise@example.test');
    await page.fill('#password', 'nouveau-mot-de-passe');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    const statusAfterLogin = await page.text('#status');
    await page.evaluate('window.releaseReset()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#status'), statusAfterLogin);
    assert.equal(await page.evaluate("document.querySelector('#recovery-reset-form button').disabled"), false);
  } finally { await browser.close(); await app.close(); }
});

test('email verification ignores late responses after a session change', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup({ requireVerifiedEmail: true, mail: { async sendCode() {} } });
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'premier@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.evaluate(`window.originalFetch = window.fetch; window.sendCount = 0; window.verifyCount = 0;
      window.fetch = async (...args) => {
        const count = args[0] === '/api/email/send' ? ++window.sendCount : 0;
        if (args[0] === '/api/email/verify') window.verifyCount++;
        const response = await window.originalFetch(...args);
        if (count && count <= 2) {
          window['sendWaiting' + count] = true;
          await new Promise(resolve => { window['releaseSend' + count] = resolve; });
        }
        if (args[0] === '/api/email/verify') {
          window.verifyWaiting = true;
          await new Promise(resolve => { window.releaseVerify = resolve; });
        }
        return response;
      }`);
    await page.click('#verify-email summary');
    await page.click('#send-verification');
    await page.wait('window.sendWaiting1 === true');
    assert.equal(await page.evaluate("document.querySelector('#verification-form button').disabled"), true);
    await page.evaluate("document.getElementById('verification-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
    assert.equal(await page.evaluate('window.verifyCount'), 0);
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    await page.fill('#email', 'deuxieme@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#verify-email summary');
    await page.click('#send-verification');
    await page.wait('window.sendWaiting2 === true');
    const statusBefore = await page.text('#status');
    await page.evaluate('window.releaseSend1()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#status'), statusBefore);
    assert.equal(await page.evaluate("document.getElementById('send-verification').disabled"), true);
    await page.evaluate('window.releaseSend2()');
    await page.wait("document.getElementById('status').textContent.includes('Code envoyé')");
    assert.equal(await page.evaluate("document.getElementById('send-verification').disabled"), false);
    assert.equal(await page.evaluate("document.querySelector('#verification-form button').disabled"), false);

    await page.fill('#verification-code', 'x'.repeat(43));
    await page.click('#verification-form button');
    await page.wait('window.verifyWaiting === true');
    assert.equal(await page.evaluate("document.getElementById('send-verification').disabled"), true);
    await page.evaluate("document.getElementById('send-verification').dispatchEvent(new MouseEvent('click', { bubbles: true }))");
    assert.equal(await page.evaluate('window.sendCount'), 2);
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    await page.fill('#email', 'troisieme@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    const newStatus = await page.text('#status');
    await page.evaluate('window.releaseVerify()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#status'), newStatus);
    assert.equal(await page.evaluate("document.querySelector('#verification-form button').disabled"), false);

    app.store.db.prepare('DELETE FROM sessions').run();
    await page.click('#verify-email summary');
    await page.click('#send-verification');
    await page.wait("document.getElementById('status').textContent.includes('Votre session a expiré')");
    assert.equal(await page.evaluate("document.getElementById('signed-in').hidden"), true);
  } finally { await browser.close(); await app.close(); }
});

test('verification and recovery controls become available after an invalid code', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup({ requireVerifiedEmail: true, mail: { async sendCode() {} } });
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'code-invalide@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#verify-email summary');
    await page.fill('#verification-code', 'x'.repeat(43));
    await page.click('#verification-form button');
    await page.wait("document.getElementById('status').textContent.includes('Code invalide ou expiré')");
    assert.equal(await page.evaluate("document.getElementById('send-verification').disabled"), false);
    assert.equal(await page.evaluate("document.querySelector('#verification-form button').disabled"), false);
    assert.equal(await page.evaluate("document.getElementById('verification-code').value"), 'x'.repeat(43));

    await page.click('#logout');
    await page.wait("!document.getElementById('recovery').hidden");
    await page.click('#recovery summary');
    await page.fill('#recovery-email', 'code-invalide@example.test');
    await page.fill('#recovery-code', 'x'.repeat(43));
    await page.fill('#recovery-password', 'nouveau-mot-de-passe');
    await page.fill('#recovery-confirm', 'nouveau-mot-de-passe');
    await page.click('#recovery-reset-form button');
    await page.wait("document.getElementById('status').textContent.includes('Code invalide ou expiré')");
    assert.equal(await page.evaluate("document.querySelector('#recovery-request-form button').disabled"), false);
    assert.equal(await page.evaluate("document.querySelector('#recovery-reset-form button').disabled"), false);
    assert.equal(await page.evaluate("document.getElementById('recovery-code').value"), 'x'.repeat(43));
  } finally { await browser.close(); await app.close(); }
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
    await page.evaluate(`window.passwordChangeFetch = window.fetch;
      window.passwordChangeAttempts = 0;
      window.fetch = (...args) => {
        if (args[0] === '/api/account/password') window.passwordChangeAttempts++;
        return window.passwordChangeFetch(...args);
      };`);
    await page.click('#password-change-form button');
    assert.equal(await page.evaluate("document.activeElement.id"), 'confirm-password');
    assert.equal(await page.evaluate("document.getElementById('confirm-password').getAttribute('aria-invalid')"), 'true');
    assert.equal(await page.evaluate("document.getElementById('confirm-password').getAttribute('aria-describedby')"), 'confirm-password-error');
    assert.equal(await page.evaluate("document.getElementById('confirm-password-error').hidden"), false);
    assert.equal(await page.evaluate('window.passwordChangeAttempts'), 0);
    assert.equal(await page.evaluate("document.getElementById('signed-in').hidden"), false);
    await page.fill('#new-password', 'autre-mot-de-passe');
    assert.equal(await page.evaluate("document.getElementById('confirm-password-error').hidden"), true);
    await page.fill('#new-password', 'nouveau-mot-de-passe');
    await page.click('#password-change-form button');
    assert.equal(await page.evaluate("document.getElementById('confirm-password-error').hidden"), false);
    await page.fill('#confirm-password', 'nouveau-mot-de-passe');
    assert.equal(await page.evaluate("document.getElementById('confirm-password-error').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('confirm-password').hasAttribute('aria-invalid')"), false);
    assert.equal(await page.evaluate("document.getElementById('confirm-password').hasAttribute('aria-describedby')"), false);
    await page.evaluate('window.fetch = window.passwordChangeFetch');
    await page.click('#password-change-form button');
    await page.wait("document.getElementById('status').textContent.includes('actuel incorrect')");
    assert.equal(await page.evaluate("document.getElementById('signed-in').hidden"), false);
    assert.equal(await page.evaluate("document.getElementById('current-password-error').hidden"), false);
    assert.equal(await page.evaluate("document.getElementById('current-password').getAttribute('aria-invalid')"), 'true');
    assert.equal(await page.evaluate("document.getElementById('current-password').getAttribute('aria-describedby')"), 'current-password-error');
    await page.fill('#current-password', 'mot-de-passe-valide');
    assert.equal(await page.evaluate("document.getElementById('current-password-error').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('current-password').hasAttribute('aria-invalid')"), false);
    assert.equal(await page.evaluate("document.getElementById('current-password').hasAttribute('aria-describedby')"), false);
    assert.equal(await page.evaluate("document.getElementById('status').textContent"), '');
    await page.click('#password-change-form button');
    await page.wait("!document.getElementById('signed-out').hidden && document.getElementById('status').textContent.includes('Mot de passe modifié')");
    await page.evaluate(`window.originalFetch = window.fetch;
      window.trackLoginFeed = false;
      window.loginFeedRequests = 0;
      window.pendingLoginFeed = 0;
      window.fetch = async (...args) => {
        const tracked = window.trackLoginFeed && args[0] === '/api/posts' &&
          (!args[1] || !args[1].method || args[1].method === 'GET');
        if (tracked) {
          window.loginFeedRequests++;
          window.pendingLoginFeed++;
        }
        try { return await window.originalFetch(...args); }
        finally { if (tracked) window.pendingLoginFeed--; }
      };
      window.trackLoginFeed = true;`);
    await page.fill('#password', 'nouveau-mot-de-passe');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden && !document.querySelector('#account-form button[type=submit]').disabled && window.loginFeedRequests > 0 && window.pendingLoginFeed === 0");
    await page.evaluate('window.trackLoginFeed = false');
    app.store.db.prepare('DELETE FROM sessions').run();
    await page.click('#password-change summary');
    await page.fill('#current-password', 'nouveau-mot-de-passe');
    await page.fill('#new-password', 'troisieme-mot-de-passe');
    await page.fill('#confirm-password', 'troisieme-mot-de-passe');
    await page.click('#password-change-form button');
    await page.wait("!document.getElementById('signed-out').hidden && document.getElementById('status').textContent.includes('Votre session a expiré')");
  } finally {
    await browser.close();
    await app.close();
  }
});

test('a late incorrect password response preserves a newer current password', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'erreur-retardee@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#password-change summary');
    await page.fill('#current-password', 'mot-de-passe-incorrect');
    await page.fill('#new-password', 'nouveau-mot-de-passe');
    await page.fill('#confirm-password', 'nouveau-mot-de-passe');
    await page.evaluate(`window.passwordFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await window.passwordFetch(...args);
        if (args[0] === '/api/account/password') {
          window.passwordResponseWaiting = true;
          await new Promise(resolve => { window.releasePasswordResponse = resolve; });
        }
        return response;
      };`);
    await page.click('#password-change-form button');
    await page.wait('window.passwordResponseWaiting === true');
    await page.fill('#current-password', 'mot-de-passe-valide');
    await page.evaluate('window.releasePasswordResponse()');
    await page.wait("document.getElementById('status').textContent.includes('envoyé précédemment')");
    assert.equal(await page.evaluate("document.getElementById('current-password').value"), 'mot-de-passe-valide');
    assert.equal(await page.evaluate("document.getElementById('current-password-error').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('current-password').hasAttribute('aria-invalid')"), false);
    await page.evaluate('window.fetch = window.passwordFetch');
    await page.click('#password-change-form button');
    await page.wait("!document.getElementById('signed-out').hidden && document.getElementById('status').textContent.includes('Mot de passe modifié')");
  } finally {
    await browser.close();
    await app.close();
  }
});

test('signing out clears an unmatched password confirmation', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'confirmation@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#register');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.click('#password-change summary');
    await page.fill('#current-password', 'mot-de-passe-valide');
    await page.fill('#new-password', 'nouveau-mot-de-passe');
    await page.fill('#confirm-password', 'autre-mot-de-passe');
    await page.click('#password-change-form button');
    assert.equal(await page.evaluate("document.getElementById('confirm-password-error').hidden"), false);
    await page.click('#logout');
    await page.wait("!document.getElementById('signed-out').hidden");
    assert.equal(await page.evaluate("document.getElementById('confirm-password-error').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('confirm-password').hasAttribute('aria-invalid')"), false);
    assert.equal(await page.evaluate("document.getElementById('confirm-password').hasAttribute('aria-describedby')"), false);
  } finally {
    await browser.close();
    await app.close();
  }
});

test('late logout and password change responses do not affect a newer session', { skip: !browserPath, timeout: 60000 }, async () => {
  const app = await setup();
  const browser = await launchBrowser();
  try {
    for (const email of ['premier-changement@example.test', 'second-changement@example.test']) {
      await app.request('/api/register', { method: 'POST', data: { email, password: 'mot-de-passe-valide' } });
    }
    const page = await browser.page(app.origin, "document.readyState === 'complete'");
    await page.click('#account-details summary');
    await page.fill('#email', 'premier-changement@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await page.evaluate(`window.originalFetch = window.fetch; window.passwordRequests = 0; window.logoutRequests = 0;
      window.fetch = async (...args) => {
        const passwordCount = args[0] === '/api/account/password' ? ++window.passwordRequests : 0;
        if (args[0] === '/api/logout') window.logoutRequests++;
        const response = await window.originalFetch(...args);
        if (passwordCount && passwordCount <= 2) {
          window['passwordWaiting' + passwordCount] = true;
          await new Promise(resolve => { window['releasePassword' + passwordCount] = resolve; });
        }
        if (args[0] === '/api/logout' && window.holdLogout) {
          window.logoutWaiting = true;
          await new Promise(resolve => { window.releaseLogout = resolve; });
        }
        return response;
      }`);
    const fillPasswordChange = async () => {
      await page.click('#password-change summary');
      await page.fill('#current-password', 'mot-de-passe-incorrect');
      await page.fill('#new-password', 'nouveau-mot-de-passe');
      await page.fill('#confirm-password', 'nouveau-mot-de-passe');
      await page.click('#password-change-form button');
    };
    await fillPasswordChange();
    await page.wait('window.passwordWaiting1 === true');
    await page.evaluate("document.getElementById('password-change-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
    assert.equal(await page.evaluate('window.passwordRequests'), 1);
    await page.click('#logout');
    await page.wait("document.getElementById('signed-in').hidden");
    await page.fill('#email', 'second-changement@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    await fillPasswordChange();
    await page.wait('window.passwordWaiting2 === true');
    const statusBefore = await page.text('#status');
    await page.evaluate('window.releasePassword1()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#status'), statusBefore);
    assert.equal(await page.evaluate("document.querySelector('#password-change-form button').disabled"), true);
    await page.evaluate('window.releasePassword2()');
    await page.wait("document.getElementById('status').textContent.includes('actuel incorrect')");
    assert.equal(await page.evaluate("document.querySelector('#password-change-form button').disabled"), false);

    await page.evaluate('window.holdLogout = true');
    await page.click('#logout');
    await page.wait('window.logoutWaiting === true');
    assert.equal(await page.evaluate("document.getElementById('logout').disabled"), true);
    await page.evaluate("document.getElementById('logout').dispatchEvent(new MouseEvent('click', { bubbles: true }))");
    assert.equal(await page.evaluate('window.logoutRequests'), 2);
    await page.click('#password-change-form button');
    await page.wait("document.getElementById('signed-in').hidden && document.getElementById('status').textContent.includes('Votre session a expiré')");
    await page.fill('#email', 'premier-changement@example.test');
    await page.fill('#password', 'mot-de-passe-valide');
    await page.click('#account-form button[type=submit]');
    await page.wait("!document.getElementById('signed-in').hidden");
    const newStatus = await page.text('#status');
    await page.evaluate('window.releaseLogout()');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 100))');
    assert.equal(await page.text('#status'), newStatus);
    assert.equal(await page.evaluate("document.getElementById('signed-in').hidden"), false);
    assert.equal(await page.evaluate("document.getElementById('logout').disabled"), false);
    assert.equal(await page.evaluate("request('/api/me').then(() => true)"), true);
  } finally { await browser.close(); await app.close(); }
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
      const input = document.getElementById('video-file'); input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await member.select('#post-type', 'professionnel');
    await member.click('#post-form button[type=submit]');
    await member.wait("document.getElementById('status').textContent.includes('modération')");
    assert.equal(await member.evaluate("document.getElementById('feed').textContent.includes('Bonjour le quartier')"), false);
    await member.evaluate(`window.revokedVideos = []; window.originalRevoke = URL.revokeObjectURL;
      URL.revokeObjectURL = url => { window.revokedVideos.push(url); window.originalRevoke(url); }`);
    await member.click('#my-posts summary');
    await member.wait("document.getElementById('my-posts-list').textContent.includes('En attente de validation')");
    assert.equal(await member.evaluate("[...document.querySelectorAll('#my-posts-list button')].find(button => button.textContent === 'Voir ma vidéo').getAttribute('aria-label')"), 'Voir ma vidéo — publication de Camille : Bonjour le quartier');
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
    assert.equal(await member.evaluate("document.querySelector('#feed video').preload"), 'none');
    await member.evaluate("document.querySelector('#feed video').load()");
    await member.wait("document.querySelector('#feed video[src^=\"/api/posts/\"]')?.readyState >= 2");
    await member.click('[data-filter="local"]');
    await member.wait("!document.getElementById('feed').textContent.includes('Bonjour le quartier')");
    await member.click('[data-filter="professionnel"]');
    await member.wait("document.getElementById('feed').textContent.includes('Bonjour le quartier')");
    assert.equal(await member.evaluate("document.querySelector('[data-filter=professionnel]').getAttribute('aria-pressed')"), 'true');
    await member.click('#feed-tools summary');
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
