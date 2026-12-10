'use strict';

const { openStore } = require('./store');
const { checkDatabase } = require('./sauvegarde');

function main() {
  if (process.argv.length !== 2) throw new Error('Utilisation : node initialiser.js');
  if (!process.env.RESEAU_DATA_DIR || process.env.RESEAU_REQUIRE_MOUNT !== 'true') {
    throw new Error('Un dossier RESEAU_DATA_DIR et RESEAU_REQUIRE_MOUNT=true sont requis.');
  }
  const store = openStore({ createNew: true });
  try {
    checkDatabase(store.db);
    const identity = store.db.prepare("SELECT value FROM settings WHERE key='database_id'").get().value;
    if (!/^[a-f0-9]{32}$/u.test(identity)) throw new Error('Identité de base absente ou invalide.');
    console.log(`Nouvelle base vide initialisée. Identité : ${identity}`);
  } finally {
    store.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) {
    console.error(`Initialisation impossible : ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { main };
