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

function getExpectedDatabaseId() {
  const expectedId = process.env.RESEAU_EXPECTED_DATABASE_ID;
  if (expectedId !== undefined && !/^[a-f0-9]{32}$/u.test(expectedId)) {
    throw new Error('RESEAU_EXPECTED_DATABASE_ID doit contenir 32 caractères hexadécimaux minuscules.');
  }
  if (expectedId !== undefined && process.env.RESEAU_REQUIRE_EXISTING_DB !== 'true') {
    throw new Error('RESEAU_EXPECTED_DATABASE_ID requiert RESEAU_REQUIRE_EXISTING_DB=true.');
  }
  return expectedId;
}

function checkExpectedDatabaseId(db, expectedId) {
  if (expectedId === undefined) return;
  const identity = db.prepare("SELECT value FROM settings WHERE key='database_id'").get();
  if (!identity || identity.value !== expectedId) throw new Error('L’identité de la base ne correspond pas à celle attendue.');
}

function openStore({ memory = false, now = () => Date.now(), createNew = false } = {}) {
  if (memory && createNew) throw new Error('Une base en mémoire ne peut pas être initialisée sur le disque.');
  let filename = ':memory:';
  if (!memory) {
    const requireExisting = process.env.RESEAU_REQUIRE_EXISTING_DB;
    if (requireExisting !== undefined && !['true', 'false'].includes(requireExisting)) {
      throw new Error('RESEAU_REQUIRE_EXISTING_DB doit valoir true ou false.');
    }
    const expectedId = getExpectedDatabaseId();
    if (createNew && expectedId !== undefined) {
      throw new Error('Retirez RESEAU_EXPECTED_DATABASE_ID avant d’initialiser une nouvelle base.');
    }
    if (requireExisting === 'true' && process.env.RESEAU_DATA_DIR === undefined) {
      throw new Error('RESEAU_DATA_DIR doit désigner le dossier de la base existante.');
    }
    const dir = getDataDirectory();
    if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) throw new Error('Le dossier de données ne doit pas être un lien symbolique.');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    filename = path.join(dir, 'reseau.sqlite');
    const file = fs.lstatSync(filename, { throwIfNoEntry: false });
    if (file && file.isSymbolicLink()) throw new Error('La base ne doit pas être un lien symbolique.');
    if (createNew && ['-wal', '-shm', '-journal'].some(suffix => fs.lstatSync(filename + suffix, { throwIfNoEntry: false }))) {
      throw new Error('Des fichiers associés à une base existent déjà ; vérifiez-les avant toute initialisation.');
    }
    if (requireExisting === 'true' && !createNew) {
      if (!file || !file.isFile()) {
        throw new Error('Une base du réseau existante est requise ; aucune base n’a été créée.');
      }
      const existing = new DatabaseSync(filename, { readOnly: true });
      try {
        const tables = existing.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('settings','accounts','sessions','posts')").all();
        if (tables.length !== 4) throw new Error('La base existante ne contient pas les tables essentielles du réseau.');
        checkExpectedDatabaseId(existing, expectedId);
      } finally { existing.close(); }
    }
    const handle = fs.openSync(filename, createNew ? 'wx' : requireExisting === 'true' ? 'r+' : 'a', 0o600);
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
    CREATE INDEX IF NOT EXISTS posts_owner_idx ON posts(owner_id, created_at, id);
    CREATE TABLE IF NOT EXISTS event_announcements (
      post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
      event_date TEXT NOT NULL, event_link TEXT
    );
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
    CREATE TABLE IF NOT EXISTS post_images (
      post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
      content_type TEXT NOT NULL, content BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS profile_photos (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('pending','published')),
      content_type TEXT NOT NULL, content BLOB NOT NULL, created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS profile_photos_account_status_idx ON profile_photos(account_id, status);
    CREATE INDEX IF NOT EXISTS profile_photos_order_idx ON profile_photos(created_at, id);
    CREATE TABLE IF NOT EXISTS account_follows (
      id TEXT NOT NULL UNIQUE, follower_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      followed_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, PRIMARY KEY(follower_id, followed_id), CHECK(follower_id <> followed_id)
    );
    CREATE INDEX IF NOT EXISTS account_follows_order_idx ON account_follows(follower_id, created_at DESC, id DESC);
    CREATE TABLE IF NOT EXISTS post_likes (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, PRIMARY KEY(account_id, post_id)
    );
    CREATE INDEX IF NOT EXISTS post_likes_post_idx ON post_likes(post_id);
    CREATE TABLE IF NOT EXISTS post_favorites (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, PRIMARY KEY(account_id, post_id)
    );
    CREATE INDEX IF NOT EXISTS post_favorites_order_idx ON post_favorites(account_id, created_at DESC, post_id DESC);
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
  if (!db.prepare('PRAGMA table_info(posts)').all().some(column => column.name === 'source_link')) {
    db.exec('ALTER TABLE posts ADD COLUMN source_link TEXT');
  }
  if (!db.prepare('PRAGMA table_info(posts)').all().some(column => column.name === 'category')) {
    db.exec("ALTER TABLE posts ADD COLUMN category TEXT CHECK(category IS NULL OR category IN ('rencontre','bal','soiree','promenade','atelier','nouvelle','autre'))");
  }
  if (!db.prepare('PRAGMA table_info(posts)').all().some(column => column.name === 'topic')) {
    db.exec("ALTER TABLE posts ADD COLUMN topic TEXT CHECK(topic IS NULL OR topic IN ('service','troc'))");
  }
  if (!db.prepare('PRAGMA table_info(event_announcements)').all().some(column => column.name === 'event_link')) {
    db.exec('ALTER TABLE event_announcements ADD COLUMN event_link TEXT');
  }
  db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('rate_secret',?)").run(randomBytes(32).toString('hex'));
  db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('database_id',?)").run(randomBytes(16).toString('hex'));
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

module.exports = { openStore, searchKey, getDataDirectory, getExpectedDatabaseId, checkExpectedDatabaseId };
