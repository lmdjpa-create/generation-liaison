'use strict';

const { email } = require('../entraide-independante/validation');
const { openStore } = require('./store');

try {
  if (process.argv.length !== 3) throw new Error('Usage : node promouvoir-admin.js adresse-email');
  const address = email(process.argv[2]);
  const store = openStore();
  try {
    const result = store.db.prepare("UPDATE accounts SET role='admin' WHERE email=? AND suspended=0").run(address);
    if (result.changes !== 1) throw new Error('Compte actif introuvable : inscrivez-vous d’abord sur le réseau local.');
    console.log('Compte administrateur activé sur le réseau local.');
  } finally { store.close(); }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
