'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { openStore } = require('../store');
const { saveDatabase, prepareRestore } = require('../sauvegarde');
const { createApplication } = require('../serveur');

async function startApplication() {
  const app = createApplication();
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  async function request(route, { method = 'GET', token, data } = {}) {
    const response = await fetch(origin + route, {
      method,
      headers: {
        ...(method !== 'GET' ? { Origin: origin, 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      ...(method !== 'GET' ? { body: JSON.stringify(data || {}) } : {})
    });
    return { status: response.status, body: await response.json() };
  }
  return { ...app, origin, request };
}

test('sauvegarde cohérente et restauration préparée sans toucher la base active', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-sauvegarde-'));
  const source = path.join(directory, 'source.sqlite');
  const saved = path.join(directory, 'sauvegarde.sqlite');
  const restore = path.join(directory, 'restauration');
  const store = openStore({ memory: true });
  const disk = new DatabaseSync(source);
  try {
    store.db.prepare("INSERT INTO accounts(id,email,password_salt,password_hash,created_at) VALUES (?,?,?,?,?)")
      .run('a', 'test@example.test', 'salt', 'hash', '2026-01-01');
    store.db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,status,created_at) VALUES (?,?,?,?,?,'published',?)")
      .run('p', 'a', 'Camille', 'Lyon', 'Bonjour', '2026-01-01');
    store.db.prepare('INSERT INTO post_videos(post_id,content_type,content) VALUES (?,?,?)')
      .run('p', 'video/webm', Buffer.from([1, 2, 3]));
    store.db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run('token', 'a', '2026-01-01', '2027-01-01');
    store.db.prepare('INSERT INTO email_challenges VALUES (?,?,?,?)').run('a', 'verify', 'code', '2027-01-01');
    const { backup } = require('node:sqlite');
    disk.close();
    await backup(store.db, source);
    const active = new DatabaseSync(source);
    try {
      active.exec('PRAGMA journal_mode=WAL');
      active.prepare("UPDATE posts SET text='État dans le journal' WHERE id='p'").run();
      await saveDatabase(source, saved);
      await prepareRestore(saved, restore);
      const restored = new DatabaseSync(path.join(restore, 'reseau.sqlite'), { readOnly: true });
      try {
        assert.equal(restored.prepare("SELECT text FROM posts WHERE id='p'").get().text, 'État dans le journal');
        assert.deepEqual(Buffer.from(restored.prepare('SELECT content FROM post_videos').get().content), Buffer.from([1, 2, 3]));
        assert.equal(restored.prepare('SELECT count(*) AS n FROM sessions').get().n, 0);
        assert.equal(restored.prepare('SELECT count(*) AS n FROM email_challenges').get().n, 0);
        assert.equal(active.prepare('SELECT count(*) AS n FROM sessions').get().n, 1);
        assert.equal(active.prepare('SELECT count(*) AS n FROM email_challenges').get().n, 1);
      } finally { restored.close(); }
      await assert.rejects(saveDatabase(source, saved), { code: 'EEXIST' });
      await assert.rejects(prepareRestore(saved, restore), { code: 'EEXIST' });
      const cliRestore = path.join(directory, 'restauration-cli');
      execFileSync(process.execPath, [path.join(__dirname, '..', 'sauvegarde.js'), 'preparer-restauration', saved, cliRestore]);
      const cliCopy = new DatabaseSync(path.join(cliRestore, 'reseau.sqlite'), { readOnly: true });
      try { assert.equal(cliCopy.prepare('SELECT count(*) AS n FROM sessions').get().n, 0); }
      finally { cliCopy.close(); }
    } finally { active.close(); }
  } finally {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('refuse une base absente ou incorrecte et une destination dans le dépôt', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-sauvegarde-invalide-'));
  try {
    const missing = path.join(directory, 'absente.sqlite');
    const target = path.join(directory, 'sauvegarde.sqlite');
    await assert.rejects(saveDatabase(missing, target), /fichier existant/);
    assert.equal(fs.existsSync(missing), false);
    const invalid = path.join(directory, 'incorrecte.sqlite');
    new DatabaseSync(invalid).close();
    await assert.rejects(saveDatabase(invalid, target), /base du réseau/);
    assert.equal(fs.existsSync(target), false);
    await assert.rejects(saveDatabase(invalid, path.join(__dirname, 'interdit.sqlite')), /hors du dépôt/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('une copie restaurée permet de retrouver les données sans restaurer les sessions', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-restauration-'));
  const source = path.join(directory, 'source');
  const saved = path.join(directory, 'sauvegarde.sqlite');
  const restore = path.join(directory, 'restauration');
  const previousDirectory = process.env.RESEAU_DATA_DIR;
  const previousMount = process.env.RESEAU_REQUIRE_MOUNT;
  fs.mkdirSync(source);
  let active;
  let restored;
  try {
    process.env.RESEAU_REQUIRE_MOUNT = 'false';
    process.env.RESEAU_DATA_DIR = source;
    active = await startApplication();
    const credentials = { email: 'membre@example.test', password: 'mot-de-passe-valide' };
    const signup = await active.request('/api/register', { method: 'POST', data: credentials });
    assert.equal(signup.status, 201);
    const token = signup.body.token;
    const adminSignup = await active.request('/api/register', { method: 'POST',
      data: { email: 'admin@example.test', password: 'mot-de-passe-valide' } });
    assert.equal(adminSignup.status, 201);
    active.store.db.prepare("UPDATE accounts SET role='admin' WHERE email=?").run('admin@example.test');
    const event = await active.request('/api/events', { method: 'POST', token, data: {
      alias: 'Camille', city: 'Lyon', title: 'Rencontre', date: '2027-03-12', description: 'Un moment convivial.'
    } });
    assert.equal(event.status, 201);
    assert.equal((await active.request(`/api/admin/posts/${event.body.id}`, {
      method: 'POST', token: adminSignup.body.token, data: { action: 'publish' }
    })).status, 200);
    const draft = { kind: 'offer', title: 'Jardinage', city: 'Lyon', description: 'Aide fictive', revision: null };
    const savedDraft = await active.request('/api/service-draft', { method: 'PUT', token, data: draft });
    assert.equal(savedDraft.status, 200);
    const video = fs.readFileSync(path.join(__dirname, '..', 'media', 'exemple-1.webm'));
    const metadata = encodeURIComponent(JSON.stringify({ alias: 'Camille', city: 'Lyon', text: 'Vidéo locale', type: 'local' }));
    const uploaded = await fetch(`${active.origin}/api/videos`, {
      method: 'POST', headers: { Origin: active.origin, Authorization: `Bearer ${token}`,
        'Content-Type': 'video/webm', 'X-Post-Metadata': metadata }, body: video
    });
    assert.equal(uploaded.status, 201);
    const videoId = (await uploaded.json()).id;

    await saveDatabase(path.join(source, 'reseau.sqlite'), saved);
    await prepareRestore(saved, restore);
    assert.equal((await active.request('/api/service-draft', {
      method: 'PUT', token, data: { ...draft, title: 'Courses', revision: savedDraft.body.revision }
    })).status, 200);
    process.env.RESEAU_DATA_DIR = restore;
    restored = await startApplication();
    assert.equal((await restored.request('/api/me', { token })).status, 401);
    const login = await restored.request('/api/login', { method: 'POST', data: credentials });
    assert.equal(login.status, 200);
    const restoredToken = login.body.token;
    assert.equal((await restored.request('/api/service-draft', { token: restoredToken })).body.draft.title, 'Jardinage');
    assert.equal((await active.request('/api/service-draft', { token })).body.draft.title, 'Courses');
    assert.equal((await restored.request('/api/events')).body.posts[0].id, event.body.id);
    const posts = (await restored.request('/api/my-posts', { token: restoredToken })).body.posts;
    assert.equal(posts.find(post => post.id === videoId).status, 'pending');
    assert.equal((await fetch(`${restored.origin}/api/posts/${videoId}/video`)).status, 401);
    const preview = await fetch(`${restored.origin}/api/posts/${videoId}/video`, {
      headers: { Authorization: `Bearer ${restoredToken}` }
    });
    assert.equal(preview.status, 200);
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), video);
  } finally {
    if (restored) await restored.close();
    if (active) await active.close();
    if (previousDirectory === undefined) delete process.env.RESEAU_DATA_DIR;
    else process.env.RESEAU_DATA_DIR = previousDirectory;
    if (previousMount === undefined) delete process.env.RESEAU_REQUIRE_MOUNT;
    else process.env.RESEAU_REQUIRE_MOUNT = previousMount;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
