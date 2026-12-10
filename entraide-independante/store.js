const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK(email_verified IN (0,1)),
  suspended INTEGER NOT NULL DEFAULT 0 CHECK(suspended IN (0,1)),
  role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member','admin')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_account_idx ON sessions(account_id);
CREATE TABLE IF NOT EXISTS account_moderation (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  actor_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK(action IN ('suspend','reinstate')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS email_challenges (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK(purpose IN ('verify','reset')),
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY(account_id, purpose)
);
CREATE TABLE IF NOT EXISTS participation (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  joined_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS listings (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES participation(account_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('don','troc')),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 100),
  description TEXT NOT NULL CHECK(length(description) BETWEEN 1 AND 1000),
  city TEXT NOT NULL CHECK(length(city) BETWEEN 1 AND 80),
  city_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','published')),
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS listings_status_idx ON listings(status, city_key, created_at);
CREATE TABLE IF NOT EXISTS contact_requests (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  requester_id TEXT NOT NULL REFERENCES participation(account_id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','refused','closed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(listing_id, requester_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES contact_requests(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES participation(account_id) ON DELETE CASCADE,
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 1000),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_request_idx ON messages(request_id, created_at);
CREATE TABLE IF NOT EXISTS message_reads (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES participation(account_id) ON DELETE CASCADE,
  PRIMARY KEY(message_id, account_id)
);
CREATE TABLE IF NOT EXISTS donor_info (
  request_id TEXT PRIMARY KEY REFERENCES contact_requests(id) ON DELETE CASCADE,
  alias TEXT NOT NULL CHECK(length(alias) BETWEEN 1 AND 60),
  details TEXT NOT NULL CHECK(length(details) BETWEEN 1 AND 500),
  phone TEXT,
  email TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  listing_id TEXT REFERENCES listings(id) ON DELETE SET NULL,
  reporter_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  listing_snapshot TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','dismissed')),
  note TEXT,
  reviewed_by TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  reviewed_at TEXT,
  UNIQUE(listing_id, reporter_id)
);
CREATE TABLE IF NOT EXISTS moderation (
  id TEXT PRIMARY KEY,
  listing_id TEXT REFERENCES listings(id) ON DELETE SET NULL,
  listing_snapshot TEXT NOT NULL,
  actor_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK(action IN ('approve','remove')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS action_events (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS action_events_idx ON action_events(account_id, created_at);
CREATE TABLE IF NOT EXISTS auth_attempts (key TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS auth_attempts_idx ON auth_attempts(key, created_at);
`;

function openStore({ dataDir, memory = false, now = () => Date.now() }) {
  let filename = ':memory:';
  if (!memory) {
    const root = fs.realpathSync(__dirname);
    const candidate = path.resolve(dataDir);
    const lexical = path.relative(__dirname, candidate);
    if (!lexical || lexical.startsWith('..') || path.isAbsolute(lexical)) {
      throw new Error('Stockage requis dans un sous-dossier de cette application.');
    }
    let ancestor = candidate;
    while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
    const realRelative = path.relative(root, fs.realpathSync(ancestor));
    if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
      throw new Error('Le stockage ne peut pas suivre un lien vers un dossier extérieur.');
    }
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    filename = path.join(dataDir, 'entraide.sqlite');
    if (fs.existsSync(filename) && fs.lstatSync(filename).isSymbolicLink()) {
      throw new Error('Le fichier de stockage ne peut pas être un lien symbolique.');
    }
    const descriptor = fs.openSync(filename, 'a', 0o600);
    fs.closeSync(descriptor);
    fs.chmodSync(filename, 0o600);
  }
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;');
  db.exec(SCHEMA);
  const accountColumns = new Set(db.prepare('PRAGMA table_info(accounts)').all().map(column => column.name));
  if (!accountColumns.has('email_verified')) db.exec('ALTER TABLE accounts ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0 CHECK(email_verified IN (0,1))');
  if (!accountColumns.has('suspended')) db.exec('ALTER TABLE accounts ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0 CHECK(suspended IN (0,1))');
  const listingColumns = new Set(db.prepare('PRAGMA table_info(listings)').all().map(column => column.name));
  if (!listingColumns.has('revision')) db.exec('ALTER TABLE listings ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
  const donorInfoColumns = new Set(db.prepare('PRAGMA table_info(donor_info)').all().map(column => column.name));
  if (!donorInfoColumns.has('phone')) db.exec('ALTER TABLE donor_info ADD COLUMN phone TEXT');
  if (!donorInfoColumns.has('email')) db.exec('ALTER TABLE donor_info ADD COLUMN email TEXT');
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('rate_secret', ?)").run(randomBytes(32).toString('hex'));
  const rateSecret = db.prepare("SELECT value FROM settings WHERE key = 'rate_secret'").get().value;
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function purge() {
    const timestamp = now();
    const date = new Date(timestamp).toISOString();
    const oldest = new Date(timestamp - 90 * 86400000).toISOString();
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(date);
    db.prepare('DELETE FROM email_challenges WHERE expires_at <= ?').run(date);
    db.prepare('DELETE FROM reports WHERE created_at < ?').run(oldest);
    db.prepare('DELETE FROM moderation WHERE created_at < ?').run(oldest);
    db.prepare('DELETE FROM account_moderation WHERE created_at < ?').run(oldest);
    db.prepare('DELETE FROM action_events WHERE created_at < ?').run(timestamp - 86400000);
    db.prepare('DELETE FROM auth_attempts WHERE created_at < ?').run(timestamp - 86400000);
  }
  purge();
  return { db, rateSecret, now, transaction, purge, close: () => db.close() };
}

module.exports = { openStore };
