const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { openStore } = require('../store');

const appDir = path.resolve(__dirname, '..');
const script = path.join(appDir, 'sauvegarde.js');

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
