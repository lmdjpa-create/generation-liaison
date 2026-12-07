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
