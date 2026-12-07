'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function searchKey(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr').trim();
}

function getDataDirectory() {
  const configured = process.env.RESEAU_DATA_DIR;
  const requireMount = process.env.RESEAU_REQUIRE_MOUNT;
  if (requireMount !== undefined && !['true', 'false'].includes(requireMount)) {
    throw new Error('RESEAU_REQUIRE_MOUNT doit valoir true ou false.');
  }
  if (requireMount === 'true' && configured === undefined) {
    throw new Error('RESEAU_DATA_DIR doit désigner le point de montage attendu.');
  }
  if (configured === undefined) return path.join(__dirname, 'data');
  if (!configured.trim() || !path.isAbsolute(configured)) {
    throw new Error('RESEAU_DATA_DIR doit être un chemin absolu vers un dossier existant.');
  }
  if (!fs.existsSync(configured) || !fs.lstatSync(configured).isDirectory()) {
    throw new Error('RESEAU_DATA_DIR doit désigner un dossier existant, sans lien symbolique.');
  }
  if (requireMount === 'true') require('../entraide-independante/config').verifyDataMount(configured);
  return configured;
}

function openStore({ memory = false, now = () => Date.now() } = {}) {
  let filename = ':memory:';
  if (!memory) {
    const dir = getDataDirectory();
    if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) throw new Error('Le dossier de données ne doit pas être un lien symbolique.');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    filename = path.join(dir, 'reseau.sqlite');
    if (fs.existsSync(filename) && fs.lstatSync(filename).isSymbolicLink()) throw new Error('La base ne doit pas être un lien symbolique.');
    const handle = fs.openSync(filename, 'a', 0o600);
    fs.closeSync(handle);
    fs.chmodSync(filename, 0o600);
  }
  const db = new DatabaseSync(filename);
  db.function('reseau_search_key', searchKey);
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL,
      email_verified INTEGER NOT NULL DEFAULT 0, suspended INTEGER NOT NULL DEFAULT 0,
      role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member','admin')), created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS participation (account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, joined_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS email_challenges (account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY(account_id, purpose));
    CREATE TABLE IF NOT EXISTS auth_attempts (key TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS auth_attempts_idx ON auth_attempts(key, created_at);
    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES accounts(id), alias TEXT NOT NULL, city TEXT NOT NULL,
      text TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'local' CHECK(type IN ('local','professionnel')),
      status TEXT NOT NULL CHECK(status IN ('pending','published','removed')), created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS posts_status_idx ON posts(status, created_at);
    CREATE TABLE IF NOT EXISTS service_drafts (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('offer','request')),
      title TEXT NOT NULL, city TEXT NOT NULL, description TEXT NOT NULL,
      revision TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS post_videos (
      post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
      content_type TEXT NOT NULL, content BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES posts(id), reporter_id TEXT NOT NULL REFERENCES accounts(id),
      reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
      created_at TEXT NOT NULL, UNIQUE(post_id, reporter_id)
    );
    CREATE TABLE IF NOT EXISTS action_events (account_id TEXT NOT NULL REFERENCES accounts(id), action TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS action_events_idx ON action_events(account_id, action, created_at);`);
  if (!db.prepare('PRAGMA table_info(posts)').all().some(column => column.name === 'type')) {
    db.exec("ALTER TABLE posts ADD COLUMN type TEXT NOT NULL DEFAULT 'local' CHECK(type IN ('local','professionnel'))");
  }
  db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('rate_secret',?)").run(randomBytes(32).toString('hex'));
  const rateSecret = db.prepare("SELECT value FROM settings WHERE key='rate_secret'").get().value;
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function purge() {
    db.prepare('DELETE FROM auth_attempts WHERE created_at < ?').run(now() - 86400000);
    db.prepare('DELETE FROM action_events WHERE created_at < ?').run(now() - 86400000);
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date(now()).toISOString());
  }
  return { db, now, rateSecret, transaction, purge, close: () => db.close() };
}

module.exports = { openStore, searchKey, getDataDirectory };
