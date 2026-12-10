const { loadLocalEnvironment, readConfig } = require('./config');
const { openStore } = require('./store');
const { createAuth } = require('./auth');

async function main() {
  loadLocalEnvironment();
  const config = readConfig();
  if (!process.env.ENTRAIDE_ADMIN_EMAIL || !process.env.ENTRAIDE_ADMIN_PASSWORD) {
    throw new Error('Définissez ENTRAIDE_ADMIN_EMAIL et ENTRAIDE_ADMIN_PASSWORD pour créer un compte de modération.');
  }
  const store = openStore({ dataDir: config.dataDir });
  try {
    await createAuth(store).createAdmin(process.env.ENTRAIDE_ADMIN_EMAIL, process.env.ENTRAIDE_ADMIN_PASSWORD);
    console.log('Compte de modération autonome créé. Connectez-vous via /api/auth/login.');
  } finally {
    store.close();
  }
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { main };
