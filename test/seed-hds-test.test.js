'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');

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

test('synthetic seeder creates all accounts with valid fictional addresses', async () => {
  const keys = ['NODE_ENV', 'HDS_TEST_SYNTHETIC_DATA', 'DATABASE_URL', 'HDS_TEST_PASSWORD'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, {
    NODE_ENV: 'test',
    HDS_TEST_SYNTHETIC_DATA: 'true',
    DATABASE_URL: 'postgres://test:test@db/lia_test',
    HDS_TEST_PASSWORD: 'Local-only-synthetic-2026!'
  });
  const db = new PGlite();
  try {
    await db.waitReady;
    class TestPool {
      async query(sql, values) {
        if (sql.includes('CREATE TABLE IF NOT EXISTS senior_profiles')) {
          await db.exec(sql);
          return { rows: [] };
        }
        const result = await db.query(sql, values);
        return { ...result, rowCount: result.affectedRows };
      }
      async connect() {
        return { query: this.query.bind(this), release() {} };
      }
      async end() {}
    }
    const { seedSyntheticAccounts } = require('../scripts/seed-hds');
    await seedSyntheticAccounts(TestPool);
    await seedSyntheticAccounts(TestPool);
    const { rows } = await db.query(
      'SELECT email, delivery_street, delivery_postal_code, delivery_city, delivery_country FROM app_users ORDER BY email'
    );
    assert.equal(rows.length, 8);
    for (const row of rows) {
      assert.equal(row.delivery_street, '12 allée du Nuage');
      assert.equal(row.delivery_postal_code, '00000');
      assert.equal(row.delivery_city, 'Ville Imaginaire');
      assert.equal(row.delivery_country, 'France');
    }
  } finally {
    await db.close();
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});
