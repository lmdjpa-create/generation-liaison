const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');

async function prepareRestore(sourcePath, destinationDirectory) {
  if (!sourcePath || !destinationDirectory) {
    throw new Error('Indiquez une sauvegarde et un nouveau dossier privé de préparation.');
  }
  const source = path.resolve(sourcePath);
  if (!fs.existsSync(source) || !fs.lstatSync(source).isFile()) {
    throw new Error('La sauvegarde doit être un fichier existant, sans lien symbolique.');
  }
  const directory = path.resolve(destinationDirectory);
  const parent = fs.realpathSync(path.dirname(directory));
  const relative = path.relative(fs.realpathSync(__dirname), parent);
  if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error('Le dossier de préparation doit être créé hors de cette application.');
  }
  const destination = path.join(directory, 'entraide.sqlite');
  const original = new DatabaseSync(source, { readOnly: true });
  let created = false;
  try {
    const tables = original.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('accounts', 'listings', 'settings', 'sessions', 'email_challenges')").all();
    if (tables.length !== 5 || original.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
      throw new Error('Sauvegarde indépendante invalide ou endommagée.');
    }
    fs.mkdirSync(directory, { mode: 0o700 });
    created = true;
    const descriptor = fs.openSync(destination, 'wx', 0o600);
    fs.closeSync(descriptor);
    await backup(original, destination);
    const copy = new DatabaseSync(destination);
    try {
      copy.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE; DELETE FROM sessions; DELETE FROM email_challenges; COMMIT;');
      copy.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;');
      if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
          copy.prepare('PRAGMA foreign_key_check').get()) {
        throw new Error('La copie préparée n’a pas passé les contrôles d’intégrité.');
      }
    } finally {
      copy.close();
    }
  } catch (error) {
    if (created) {
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        const file = destination + suffix;
        if (fs.existsSync(file)) fs.unlinkSync(file);
      }
      fs.rmdirSync(directory);
    }
    throw error;
  } finally {
    original.close();
  }
}

async function main() {
  if (process.argv.length !== 4) {
    throw new Error('Utilisation : node preparer-restauration.js SAUVEGARDE NOUVEAU_DOSSIER_PRIVE');
  }
  await prepareRestore(process.argv[2], process.argv[3]);
  console.log('Copie préparée, sessions et codes révoqués. Ne pas mettre en service avant rapprochement des changements et validation.');
}

if (require.main === module) main().catch(error => {
  console.error(`Préparation impossible : ${error.message}`);
  process.exitCode = 1;
});

module.exports = { prepareRestore };
