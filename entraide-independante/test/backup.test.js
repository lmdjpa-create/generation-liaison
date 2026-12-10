const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { openStore } = require('../store');

const appDir = path.resolve(__dirname, '..');
const script = path.join(appDir, 'sauvegarde.js');
const restoreScript = path.join(appDir, 'preparer-restauration.js');

test('backup captures a live WAL database without overwriting an existing file', t => {
  const directory = fs.mkdtempSync(path.join(__dirname, 'backup-test-'));
  const dataDir = path.join(directory, 'data');
  const target = path.join(directory, 'copie.sqlite');
  const store = openStore({ dataDir });
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  store.db.prepare(`INSERT INTO accounts(id, email, password_salt, password_hash, role, created_at)
    VALUES ('member', 'backup@example.test', 'salt', 'hash', 'member', '2026-01-01')`).run();
  const run = destination => spawnSync(process.execPath, [script, destination], {
    cwd: appDir, encoding: 'utf8',
    env: { ...process.env, ENTRAIDE_DATA_DIR: dataDir }
  });
  const result = run(target);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /créée et contrôlée/u);
  const copy = new DatabaseSync(target, { readOnly: true });
  try {
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(copy.prepare('SELECT email FROM accounts WHERE id = ?').get('member').email, 'backup@example.test');
  } finally {
    copy.close();
  }
  const original = fs.readFileSync(target);
  assert.notEqual(run(target).status, 0);
  assert.deepEqual(fs.readFileSync(target), original);
  assert.notEqual(run(path.join(dataDir, 'entraide.sqlite')).status, 0);
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM accounts').get().count, 1);
});

test('backup fails explicitly when the source is missing or not an independent database', t => {
  const directory = fs.mkdtempSync(path.join(__dirname, 'backup-missing-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const dataDir = path.join(directory, 'data');
  const target = path.join(directory, 'copie.sqlite');
  fs.mkdirSync(dataDir);
  const run = () => spawnSync(process.execPath, [script, target], {
    cwd: appDir, encoding: 'utf8',
    env: { ...process.env, ENTRAIDE_DATA_DIR: dataDir }
  });
  assert.notEqual(run().status, 0);
  assert.equal(fs.existsSync(path.join(dataDir, 'entraide.sqlite')), false);
  assert.equal(fs.existsSync(target), false);
  const other = new DatabaseSync(path.join(dataDir, 'entraide.sqlite'));
  other.exec('CREATE TABLE other (id TEXT)');
  other.close();
  assert.notEqual(run().status, 0);
  assert.equal(fs.existsSync(target), false);
});

test('backup rejects a physically intact database with broken foreign keys', t => {
  const directory = fs.mkdtempSync(path.join(__dirname, 'backup-relations-'));
  const dataDir = path.join(directory, 'data');
  const target = path.join(directory, 'copie.sqlite');
  const store = openStore({ dataDir });
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  store.db.exec("PRAGMA foreign_keys = OFF; INSERT INTO sessions VALUES ('token', 'missing', '2026-01-01', '2027-01-01'); PRAGMA foreign_keys = ON;");
  assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const result = spawnSync(process.execPath, [script, target], {
    cwd: appDir, encoding: 'utf8',
    env: { ...process.env, ENTRAIDE_DATA_DIR: dataDir }
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /relations incohérentes/u);
  assert.equal(fs.existsSync(target), false);
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM sessions').get().count, 1);
});

test('restore preparation makes an isolated copy and revokes sessions and email codes', t => {
  const directory = fs.mkdtempSync(path.join(__dirname, 'restore-source-'));
  const privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entraide-restore-'));
  const dataDir = path.join(directory, 'data');
  const source = path.join(dataDir, 'entraide.sqlite');
  const destination = path.join(privateDir, 'candidate');
  const store = openStore({ dataDir });
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(privateDir, { recursive: true, force: true });
  });
  store.db.prepare(`INSERT INTO accounts(id, email, password_salt, password_hash, role, created_at)
    VALUES ('member', 'restore@example.test', 'salt', 'hash', 'member', '2026-01-01')`).run();
  store.db.prepare("INSERT INTO sessions VALUES ('token', 'member', '2026-01-01', '2027-01-01')").run();
  store.db.prepare("INSERT INTO email_challenges VALUES ('member', 'reset', 'code', '2027-01-01')").run();
  const run = (input, output) => spawnSync(process.execPath, [restoreScript, input, output], {
    cwd: appDir, encoding: 'utf8'
  });
  const result = run(source, destination);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Ne pas mettre en service/u);
  const copy = new DatabaseSync(path.join(destination, 'entraide.sqlite'), { readOnly: true });
  try {
    assert.equal(copy.prepare('SELECT email FROM accounts').get().email, 'restore@example.test');
    assert.equal(copy.prepare('SELECT count(*) AS count FROM sessions').get().count, 0);
    assert.equal(copy.prepare('SELECT count(*) AS count FROM email_challenges').get().count, 0);
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    copy.close();
  }
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM sessions').get().count, 1);
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM email_challenges').get().count, 1);
  assert.notEqual(run(source, destination).status, 0);
  assert.notEqual(run(source, path.join(directory, 'candidate')).status, 0);
  assert.equal(fs.existsSync(path.join(directory, 'candidate')), false);
  const invalid = path.join(privateDir, 'other.sqlite');
  const other = new DatabaseSync(invalid);
  other.exec('CREATE TABLE other (id TEXT)');
  other.close();
  const invalidDestination = path.join(privateDir, 'invalid');
  assert.notEqual(run(invalid, invalidDestination).status, 0);
  assert.equal(fs.existsSync(invalidDestination), false);
});
