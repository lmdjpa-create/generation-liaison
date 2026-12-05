const { loadLocalEnvironment, readBackupCredentials } = require('./config');
const { createBackupClient, checkLatestBackup } = require('./sauvegarde-distante');

async function main() {
  const hours = Number(process.argv[2]);
  if (process.argv.length !== 3 || !Number.isInteger(hours) || hours < 1 || hours > 720) {
    throw new Error('Indiquez un âge maximal entier entre 1 et 720 heures.');
  }
  loadLocalEnvironment();
  const client = createBackupClient(readBackupCredentials());
  try {
    const result = await checkLatestBackup(client, hours * 60 * 60 * 1000);
    console.log('Sauvegarde distante récente vérifiée :', result.key);
  } finally {
    client.destroy();
  }
}

if (require.main === module) {
  main().catch(error => {
    const safeMessages = [
      'Indiquez un âge maximal entier entre 1 et 720 heures.',
      'Les identifiants S3 de sauvegarde sont absents ou invalides.',
      'Aucune sauvegarde récente vérifiée.',
      'Date de sauvegarde distante invalide.',
      'Liste des sauvegardes distante invalide.',
      'Manifeste de sauvegarde invalide.',
      'Métadonnées de sauvegarde incohérentes.',
      'La sauvegarde distante ne correspond pas à la copie locale.'
    ];
    const knownErrors = ['AccessDenied', 'InvalidAccessKeyId', 'SignatureDoesNotMatch', 'NoSuchBucket',
      'SlowDown', 'TimeoutError', 'AbortError'];
    const detail = safeMessages.includes(error?.message) ? error.message :
      (knownErrors.includes(error?.name) ? error.name : 'erreur non détaillée');
    console.error('Échec du contrôle de la sauvegarde distante :', detail);
    process.exitCode = 1;
  });
}
