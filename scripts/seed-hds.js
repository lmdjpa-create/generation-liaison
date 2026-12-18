'use strict';

const { Pool } = require('pg');
const { createAuthService, TERMS_VERSION } = require('../auth');

const DATABASE_URL = process.env.DATABASE_URL || '';
const PASSWORD = process.env.HDS_TEST_PASSWORD || 'Local-only-synthetic-2026!';
const ACCOUNTS = [
  { name: 'Alice Exemple', email: 'alice.senior@example.test', role: 'senior', birthDate: '1950-01-01' },
  { name: 'Camille Exemple', email: 'camille.aidant@example.test', role: 'aidant', seniorName: 'Alice Exemple', birthDate: '1980-01-01' }
];

function assertSafeTestEnvironment() {
  if (process.env.NODE_ENV !== 'test' || process.env.HDS_TEST_SYNTHETIC_DATA !== 'true') {
    throw new Error('Ce script est réservé à la configuration de test avec données synthétiques.');
  }
  let url;
  try {
    url = new URL(DATABASE_URL);
  } catch {
    throw new Error('DATABASE_URL doit désigner la base locale éphémère lia_test.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['db', 'localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.pathname !== '/lia_test') {
    throw new Error('DATABASE_URL doit désigner la base locale éphémère lia_test.');
  }
  if (PASSWORD.length < 12 || PASSWORD.length > 256) {
    throw new Error('HDS_TEST_PASSWORD doit contenir entre 12 et 256 caractères.');
  }
}

async function seedSyntheticAccounts() {
  assertSafeTestEnvironment();
  const pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
  const auth = createAuthService(pool);
  try {
    await auth.ensureSchema();
    for (const account of ACCOUNTS) {
      const { rows } = await pool.query('SELECT id FROM app_users WHERE email = $1', [account.email]);
      if (rows.length) continue;
      await auth.register({
        ...account,
        password: PASSWORD,
        acceptedTerms: true,
        acceptedTermsVersion: TERMS_VERSION
      });
    }
    const { rows: seniors } = await pool.query(
      `SELECT id, senior_id FROM app_users WHERE email = $1 AND role = 'senior'`,
      [ACCOUNTS[0].email]
    );
    const { rows: aidants } = await pool.query(
      `SELECT id FROM app_users WHERE email = $1 AND role = 'aidant'`,
      [ACCOUNTS[1].email]
    );
    if (!seniors[0]?.senior_id || !aidants[0]?.id) {
      throw new Error('Les comptes synthétiques attendus n’ont pas pu être préparés.');
    }
    await pool.query(
      `INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [aidants[0].id, seniors[0].senior_id, seniors[0].id]
    );
    console.log(`Comptes et association synthétiques prêts : ${ACCOUNTS.map(account => account.email).join(', ')}`);
  } finally {
    await pool.end();
  }
}

seedSyntheticAccounts().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
