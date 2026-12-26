'use strict';

const { Pool } = require('pg');
const { createAuthService, TERMS_VERSION } = require('../auth');

const DATABASE_URL = process.env.DATABASE_URL || '';
const PASSWORD = process.env.HDS_TEST_PASSWORD || 'Local-only-synthetic-2026!';
const POSTAL_ADDRESS = {
  street: '12 allée du Nuage',
  postalCode: '00000',
  city: 'Ville Imaginaire',
  country: 'France'
};
const ACCOUNTS = [
  { name: 'Alice Exemple', email: 'alice.senior@example.test', role: 'senior', birthDate: '1950-01-01' },
  { name: 'Camille Exemple', email: 'camille.aidant@example.test', role: 'aidant', seniorName: 'Alice Exemple', birthDate: '1980-01-01' },
  { name: 'Dominique Tuteur', email: 'dominique.tuteur@example.test', role: 'aidant', isLegalGuardian: true, seniorName: 'Alice Exemple', birthDate: '1980-01-01' },
  { name: 'Alex Intervenant', email: 'alex.pro@example.test', role: 'pro', birthDate: '1980-01-01', homeLatitude: 48.8566, homeLongitude: 2.3522, serviceRadiusKm: 30 },
  { name: 'Résidence Exemple', email: 'residence@example.test', role: 'establishment', birthDate: '1980-01-01' },
  { name: 'Sacha Soignant', email: 'sacha.soignant@example.test', role: 'aidant', birthDate: '1980-01-01' },
  { name: 'Lou Résident', email: 'lou.resident@example.test', role: 'senior', birthDate: '1955-01-01' },
  { name: 'Admin Exemple', email: 'admin@example.test', role: 'senior', birthDate: '1980-01-01' }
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

async function seedSyntheticAccounts(PoolClass = Pool) {
  assertSafeTestEnvironment();
  const pool = new PoolClass({ connectionString: DATABASE_URL, max: 1 });
  const auth = createAuthService(pool);
  try {
    await auth.ensureSchema();
    for (const account of ACCOUNTS) {
      const { rows } = await pool.query('SELECT id FROM app_users WHERE email = $1', [account.email]);
      if (rows.length) continue;
      await auth.register({
        ...account,
        password: PASSWORD,
        postalAddress: POSTAL_ADDRESS,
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
    await pool.query("UPDATE app_users SET guardian_verification_status = 'approved' WHERE email = $1 AND role = 'aidant'", ['dominique.tuteur@example.test']);
    await pool.query(
      `INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
       SELECT id, $2, $3 FROM app_users WHERE email = $1 AND role = 'aidant'
       ON CONFLICT DO NOTHING`,
      ['dominique.tuteur@example.test', seniors[0].senior_id, seniors[0].id]
    );
    const { rows: residents } = await pool.query(
      `SELECT id, senior_id FROM app_users WHERE email = $1 AND role = 'senior'`,
      ['lou.resident@example.test']
    );
    if (!residents[0]?.senior_id) throw new Error('Le résident synthétique attendu est introuvable.');
    await pool.query(
      `INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
       SELECT id, $2, $3 FROM app_users WHERE email = $1 AND role = 'aidant'
       ON CONFLICT DO NOTHING`,
      ['dominique.tuteur@example.test', residents[0].senior_id, residents[0].id]
    );
    await pool.query("UPDATE app_users SET verification_status = 'approved', verification_reviewed_at = CURRENT_TIMESTAMP WHERE email = $1 AND role = 'pro'", ['alex.pro@example.test']);
    await pool.query("UPDATE app_users SET establishment_subscription_active = TRUE WHERE email = $1 AND role = 'establishment'", ['residence@example.test']);
    await pool.query("UPDATE app_users SET role = 'staff' WHERE email = $1 AND role = 'aidant'", ['sacha.soignant@example.test']);
    await pool.query(
      `INSERT INTO establishment_profiles (user_id, name)
       SELECT id, 'Résidence Exemple' FROM app_users WHERE email = $1 AND role = 'establishment'
       ON CONFLICT (user_id) DO NOTHING`,
      ['residence@example.test']
    );
    for (const [email, identifier] of [['sacha.soignant@example.test', 'DEMO-SOIGNANT'], ['lou.resident@example.test', 'DEMO-RESIDENT']]) {
      await pool.query(
        `INSERT INTO establishment_resident_accounts (resident_user_id, establishment_user_id, identifier, birth_date, password_change_required)
         SELECT person.id, owner.id, $3, person.birth_date, FALSE
         FROM app_users person CROSS JOIN app_users owner
         WHERE person.email = $1 AND owner.email = $2 AND owner.role = 'establishment'
         ON CONFLICT (resident_user_id) DO NOTHING`,
        [email, 'residence@example.test', identifier]
      );
    }
    console.log(`Comptes et association synthétiques prêts : ${ACCOUNTS.map(account => account.email).join(', ')}`);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  seedSyntheticAccounts().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { seedSyntheticAccounts };
