'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');

const projectRoot = path.join(__dirname, '..');
const seedScript = path.join(projectRoot, 'scripts', 'seed-hds.js');

function runSeeder(environment) {
  return spawnSync(process.execPath, [seedScript], {
    cwd: projectRoot,
    env: { ...process.env, ...environment },
    encoding: 'utf8'
  });
}

test('synthetic seeder refuses to run outside the guarded test environment', () => {
  const result = runSeeder({
    NODE_ENV: 'production',
    HDS_TEST_SYNTHETIC_DATA: 'true',
    DATABASE_URL: 'postgres://test:test@db/lia_test'
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /réservé à la configuration de test avec données synthétiques/);
});

test('synthetic seeder rejects a remote database before connecting', () => {
  const result = runSeeder({
    NODE_ENV: 'test',
    HDS_TEST_SYNTHETIC_DATA: 'true',
    DATABASE_URL: 'postgres://test:test@remote.example/lia_test'
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /DATABASE_URL doit désigner la base locale éphémère lia_test/);
});
