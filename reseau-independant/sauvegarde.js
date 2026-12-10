'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');
const { getDataDirectory, getExpectedDatabaseId, checkExpectedDatabaseId } = require('./store');

const repository = fs.realpathSync(path.join(__dirname, '..'));

function outsideRepository(directory) {
  const resolved = fs.realpathSync(directory);
  const relative = path.relative(repository, resolved);
  if (!relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
    throw new Error('Choisissez un emplacement hors du dépôt.');
  }
}

function openSource(filename) {
  if (!fs.existsSync(filename) || !fs.lstatSync(filename).isFile()) {
    throw new Error('La base source doit être un fichier existant, sans lien symbolique.');
  }
  return new DatabaseSync(filename, { readOnly: true });
}

function checkDatabase(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('accounts', 'posts', 'post_videos', 'sessions', 'email_challenges')").all();
  if (tables.length !== 5) throw new Error('Ce fichier ne semble pas être une base du réseau.');
  const integrity = db.prepare('PRAGMA integrity_check').all();
  if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('La base contient des données incohérentes ou endommagées.');
  }
}

function removeDatabaseFiles(filename) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (fs.existsSync(filename + suffix)) fs.unlinkSync(filename + suffix);
  }
}

async function saveDatabase(source, destination) {
  if (!source || !destination) throw new Error('Indiquez une base et un nouveau fichier de sauvegarde.');
  const expectedId = getExpectedDatabaseId();
  const target = path.resolve(destination);
  outsideRepository(path.dirname(target));
  const db = openSource(source);
  let created = false;
  try {
    checkDatabase(db);
    checkExpectedDatabaseId(db, expectedId);
    const fd = fs.openSync(target, 'wx', 0o600);
    created = true;
    fs.closeSync(fd);
    await backup(db, target);
    const copy = openSource(target);
    try { checkDatabase(copy); checkExpectedDatabaseId(copy, expectedId); } finally { copy.close(); }
  } catch (error) {
    if (created) removeDatabaseFiles(target);
    throw error;
  } finally {
    db.close();
  }
}

async function prepareRestore(source, destinationDirectory) {
  if (!source || !destinationDirectory) throw new Error('Indiquez une sauvegarde et un nouveau dossier de préparation.');
  const expectedId = getExpectedDatabaseId();
  const directory = path.resolve(destinationDirectory);
  outsideRepository(path.dirname(directory));
  const db = openSource(source);
  const target = path.join(directory, 'reseau.sqlite');
  let created = false;
  try {
    checkDatabase(db);
    checkExpectedDatabaseId(db, expectedId);
    fs.mkdirSync(directory, { mode: 0o700 });
    created = true;
    const fd = fs.openSync(target, 'wx', 0o600);
    fs.closeSync(fd);
    await backup(db, target);
    const copy = new DatabaseSync(target);
    try {
      checkExpectedDatabaseId(copy, expectedId);
      copy.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE; DELETE FROM sessions; DELETE FROM email_challenges; COMMIT;');
      checkDatabase(copy);
      checkExpectedDatabaseId(copy, expectedId);
    } finally { copy.close(); }
  } catch (error) {
    if (created) {
      removeDatabaseFiles(target);
      fs.rmdirSync(directory);
    }
    throw error;
  } finally {
    db.close();
  }
}

async function main() {
  const [, , action, ...args] = process.argv;
  if (action === 'identite' && args.length === 0) {
    const db = openSource(path.join(getDataDirectory(), 'reseau.sqlite'));
    try {
      checkDatabase(db);
      const identity = db.prepare("SELECT value FROM settings WHERE key='database_id'").get();
      if (!identity || !/^[a-f0-9]{32}$/u.test(identity.value)) throw new Error('Identité de base absente ou invalide.');
      console.log(identity.value);
    } finally { db.close(); }
  } else if (action === 'creer' && args.length === 1) {
    await saveDatabase(path.join(getDataDirectory(), 'reseau.sqlite'), args[0]);
    console.log('Sauvegarde créée et contrôlée. Protégez ce fichier confidentiel.');
  } else if (action === 'preparer-restauration' && args.length === 2) {
    await prepareRestore(args[0], args[1]);
    console.log('Copie préparée et contrôlée ; sessions et codes révoqués. La base active n’a pas été modifiée.');
  } else {
    throw new Error('Utilisation : node sauvegarde.js identite, creer NOUVEAU_FICHIER ou preparer-restauration SAUVEGARDE NOUVEAU_DOSSIER');
  }
}

if (require.main === module) main().catch(error => {
  console.error(`Opération impossible : ${error.message}`);
  process.exitCode = 1;
});

module.exports = { saveDatabase, prepareRestore, checkDatabase };
