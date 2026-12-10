const { loadLocalEnvironment, readBackupCredentials } = require('./config');
const { createBackupClient, downloadBackup } = require('./sauvegarde-distante');

async function main() {
  loadLocalEnvironment();
  const client = createBackupClient(readBackupCredentials());
  try {
    await downloadBackup(client, process.argv[2], process.argv[3]);
  } finally {
    client.destroy();
  }
  console.log('Sauvegarde téléchargée et contrôlée. Protégez ce fichier confidentiel et préparez une restauration isolée.');
}

if (require.main === module) {
  if (process.argv.length !== 4) {
    console.error('Utilisation : node recuperer-sauvegarde.js MANIFESTE NOUVEAU_FICHIER');
    process.exitCode = 1;
  } else {
    main().catch(() => {
      console.error('Téléchargement impossible : vérifiez le manifeste, les identifiants, les permissions et la connexion.');
      process.exitCode = 1;
    });
  }
}
