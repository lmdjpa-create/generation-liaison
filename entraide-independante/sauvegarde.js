const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');
const { loadLocalEnvironment, readConfig } = require('./config');

async function saveDatabase(dataDir, destination) {
  if (typeof destination !== 'string' || !destination.trim()) {
    throw new Error('Indiquez le chemin du nouveau fichier de sauvegarde.');
  }
  if (!fs.existsSync(dataDir)) {
    throw new Error('Dossier de données indépendant introuvable ; aucune base ne sera créée.');
  }
  const relative = path.relative(fs.realpathSync(__dirname), fs.realpathSync(dataDir));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Le dossier source doit rester dans cette application.');
  }
  const source = path.join(dataDir, 'entraide.sqlite');
  if (!fs.existsSync(source) || !fs.lstatSync(source).isFile()) {
    throw new Error('Base indépendante introuvable ou fichier source invalide ; aucune base ne sera créée.');
  }
  const target = path.resolve(destination);
  const database = new DatabaseSync(source, { readOnly: true });
  let created = false;
  try {
    const tables = database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('accounts', 'listings', 'settings')").all();
    if (tables.length !== 3) throw new Error('La base source ne semble pas être celle du service indépendant.');
    const descriptor = fs.openSync(target, 'wx', 0o600);
    created = true;
    fs.closeSync(descriptor);
    await backup(database, target);
    const copy = new DatabaseSync(target, { readOnly: true });
    try {
      if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
        throw new Error('La sauvegarde n’a pas passé le contrôle d’intégrité.');
      }
      if (copy.prepare('PRAGMA foreign_key_check').get()) {
        throw new Error('La sauvegarde contient des relations incohérentes.');
      }
    } finally {
      copy.close();
    }
  } catch (error) {
    if (created) fs.unlinkSync(target);
    throw error;
  } finally {
    database.close();
  }
}

async function main() {
  if (process.argv.length !== 3) throw new Error('Utilisation : node sauvegarde.js CHEMIN_DU_NOUVEAU_FICHIER');
  loadLocalEnvironment();
  const config = readConfig();
  await saveDatabase(config.dataDir, process.argv[2]);
  console.log('Sauvegarde indépendante créée et contrôlée. Protégez ce fichier confidentiel.');
}

if (require.main === module) main().catch(error => {
  console.error(`Sauvegarde impossible : ${error.message}`);
  process.exitCode = 1;
});

module.exports = { saveDatabase };
