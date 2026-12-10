'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { openStore } = require('../store');
const { saveDatabase, prepareRestore } = require('../sauvegarde');
const { main: initializeDatabase } = require('../initialiser');

test('dossier configuré partagé entre la base, la promotion et la sauvegarde', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-stockage-'));
  const data = path.join(temporary, 'data');
  fs.mkdirSync(data);
  const previous = process.env.RESEAU_DATA_DIR;
  process.env.RESEAU_DATA_DIR = data;
  try {
    const store = openStore();
    try {
      store.db.prepare("INSERT INTO accounts(id,email,password_salt,password_hash,created_at) VALUES (?,?,?,?,?)")
        .run('a', 'test@example.test', 'salt', 'hash', '2026-01-01');
    } finally { store.close(); }
    const root = path.join(__dirname, '..');
    execFileSync(process.execPath, [path.join(root, 'promouvoir-admin.js'), 'test@example.test']);
    const destination = path.join(temporary, 'sauvegarde.sqlite');
    execFileSync(process.execPath, [path.join(root, 'sauvegarde.js'), 'creer', destination]);
    const saved = new DatabaseSync(destination, { readOnly: true });
    try {
      assert.equal(saved.prepare('SELECT role FROM accounts WHERE id=?').get('a').role, 'admin');
    } finally { saved.close(); }
    const reopened = openStore();
    try { assert.equal(reopened.db.prepare('SELECT email FROM accounts WHERE id=?').get('a').email, 'test@example.test'); }
    finally { reopened.close(); }
  } finally {
    if (previous === undefined) delete process.env.RESEAU_DATA_DIR;
    else process.env.RESEAU_DATA_DIR = previous;
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('un dossier explicite invalide ne crée pas de base par erreur', () => {
  const previous = process.env.RESEAU_DATA_DIR;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-stockage-invalide-'));
  try {
    for (const invalid of ['', 'relatif', path.join(temporary, 'absent')]) {
      process.env.RESEAU_DATA_DIR = invalid;
      assert.throws(() => openStore(), /RESEAU_DATA_DIR/);
    }
    assert.equal(fs.existsSync(path.join(temporary, 'absent')), false);
  } finally {
    if (previous === undefined) delete process.env.RESEAU_DATA_DIR;
    else process.env.RESEAU_DATA_DIR = previous;
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('la base refuse un lien dont la cible est absente', t => {
  const previousDirectory = process.env.RESEAU_DATA_DIR;
  const previousMount = process.env.RESEAU_REQUIRE_MOUNT;
  const previousExisting = process.env.RESEAU_REQUIRE_EXISTING_DB;
  const previousIdentity = process.env.RESEAU_EXPECTED_DATABASE_ID;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-lien-simule-'));
  const filename = path.join(temporary, 'reseau.sqlite');
  const lstat = fs.lstatSync;
  try {
    process.env.RESEAU_DATA_DIR = temporary;
    process.env.RESEAU_REQUIRE_MOUNT = 'false';
    process.env.RESEAU_REQUIRE_EXISTING_DB = 'false';
    delete process.env.RESEAU_EXPECTED_DATABASE_ID;
    t.mock.method(fs, 'lstatSync', (target, options) => target === filename
      ? { isSymbolicLink: () => true }
      : lstat(target, options));
    assert.throws(() => openStore(), /lien symbolique/);
    assert.equal(fs.existsSync(filename), false);
  } finally {
    t.mock.restoreAll();
    if (previousDirectory === undefined) delete process.env.RESEAU_DATA_DIR;
    else process.env.RESEAU_DATA_DIR = previousDirectory;
    if (previousMount === undefined) delete process.env.RESEAU_REQUIRE_MOUNT;
    else process.env.RESEAU_REQUIRE_MOUNT = previousMount;
    if (previousExisting === undefined) delete process.env.RESEAU_REQUIRE_EXISTING_DB;
    else process.env.RESEAU_REQUIRE_EXISTING_DB = previousExisting;
    if (previousIdentity === undefined) delete process.env.RESEAU_EXPECTED_DATABASE_ID;
    else process.env.RESEAU_EXPECTED_DATABASE_ID = previousIdentity;
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('la base refuse les vrais liens symboliques, avec ou sans cible', t => {
  const previousDirectory = process.env.RESEAU_DATA_DIR;
  const previousMount = process.env.RESEAU_REQUIRE_MOUNT;
  const previousExisting = process.env.RESEAU_REQUIRE_EXISTING_DB;
  const previousIdentity = process.env.RESEAU_EXPECTED_DATABASE_ID;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-lien-base-'));
  const filename = path.join(temporary, 'reseau.sqlite');
  const target = path.join(temporary, 'cible.sqlite');
  try {
    try { fs.symlinkSync(target, filename, 'file'); }
    catch (error) {
      if (error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'ENOSYS') {
        t.skip('Création de liens symboliques indisponible sur ce système.');
        return;
      }
      throw error;
    }
    process.env.RESEAU_DATA_DIR = temporary;
    process.env.RESEAU_REQUIRE_MOUNT = 'false';
    process.env.RESEAU_REQUIRE_EXISTING_DB = 'false';
    delete process.env.RESEAU_EXPECTED_DATABASE_ID;
    assert.throws(() => openStore(), /lien symbolique/);
    assert.equal(fs.existsSync(target), false);
    fs.writeFileSync(target, 'ne pas modifier');
    assert.throws(() => openStore(), /lien symbolique/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'ne pas modifier');
  } finally {
    if (previousDirectory === undefined) delete process.env.RESEAU_DATA_DIR;
    else process.env.RESEAU_DATA_DIR = previousDirectory;
    if (previousMount === undefined) delete process.env.RESEAU_REQUIRE_MOUNT;
    else process.env.RESEAU_REQUIRE_MOUNT = previousMount;
    if (previousExisting === undefined) delete process.env.RESEAU_REQUIRE_EXISTING_DB;
    else process.env.RESEAU_REQUIRE_EXISTING_DB = previousExisting;
    if (previousIdentity === undefined) delete process.env.RESEAU_EXPECTED_DATABASE_ID;
    else process.env.RESEAU_EXPECTED_DATABASE_ID = previousIdentity;
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('le stockage exige un montage explicite lorsqu’il est demandé', () => {
  const previousDirectory = process.env.RESEAU_DATA_DIR;
  const previousMount = process.env.RESEAU_REQUIRE_MOUNT;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-montage-'));
  try {
    const { verifyDataMount } = require('../../entraide-independante/config');
    const escaped = fs.realpathSync(temporary).replace(/\\/gu, '\\134').replace(/ /gu, '\\040');
    assert.doesNotThrow(() => verifyDataMount(temporary, { platform: 'linux', mountInfo: `24 23 0:42 / ${escaped} rw - ext4 /dev/example rw\n` }));
    assert.throws(() => verifyDataMount(temporary, { platform: 'linux', mountInfo: '24 23 0:42 / /autre rw - ext4 /dev/example rw\n' }), /montage actif/u);
    process.env.RESEAU_DATA_DIR = temporary;
    for (const invalid of ['', 'oui', 'TRUE']) {
      process.env.RESEAU_REQUIRE_MOUNT = invalid;
      assert.throws(() => openStore(), /RESEAU_REQUIRE_MOUNT/);
    }
    process.env.RESEAU_REQUIRE_MOUNT = 'true';
    delete process.env.RESEAU_DATA_DIR;
    assert.throws(() => openStore(), /RESEAU_DATA_DIR/);
    process.env.RESEAU_DATA_DIR = temporary;
    assert.throws(() => openStore(), /montage|Linux/u);
    assert.equal(fs.existsSync(path.join(temporary, 'reseau.sqlite')), false);
    const root = path.join(__dirname, '..');
    assert.throws(() => execFileSync(process.execPath, [path.join(root, 'sauvegarde.js'), 'creer', path.join(temporary, 'backup.sqlite')], { stdio: 'pipe' }));
    assert.equal(fs.existsSync(path.join(temporary, 'backup.sqlite')), false);
    process.env.RESEAU_REQUIRE_MOUNT = 'false';
    const store = openStore();
    store.close();
    assert.equal(fs.existsSync(path.join(temporary, 'reseau.sqlite')), true);
  } finally {
    if (previousDirectory === undefined) delete process.env.RESEAU_DATA_DIR;
    else process.env.RESEAU_DATA_DIR = previousDirectory;
    if (previousMount === undefined) delete process.env.RESEAU_REQUIRE_MOUNT;
    else process.env.RESEAU_REQUIRE_MOUNT = previousMount;
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('la base existante exigée ne peut pas être créée automatiquement', () => {
  const previousDirectory = process.env.RESEAU_DATA_DIR;
  const previousMount = process.env.RESEAU_REQUIRE_MOUNT;
  const previousExisting = process.env.RESEAU_REQUIRE_EXISTING_DB;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-base-existante-'));
  const filename = path.join(temporary, 'reseau.sqlite');
  try {
    process.env.RESEAU_REQUIRE_MOUNT = 'false';
    process.env.RESEAU_DATA_DIR = temporary;
    for (const invalid of ['', 'oui', 'TRUE']) {
      process.env.RESEAU_REQUIRE_EXISTING_DB = invalid;
      assert.throws(() => openStore(), /RESEAU_REQUIRE_EXISTING_DB/);
    }
    process.env.RESEAU_REQUIRE_EXISTING_DB = 'true';
    delete process.env.RESEAU_DATA_DIR;
    assert.throws(() => openStore(), /RESEAU_DATA_DIR/);
    process.env.RESEAU_DATA_DIR = temporary;
    assert.throws(() => openStore(), /base du réseau existante/);
    assert.equal(fs.existsSync(filename), false);

    fs.writeFileSync(filename, '');
    assert.throws(() => openStore(), /tables essentielles/);
    assert.equal(fs.statSync(filename).size, 0);
    fs.unlinkSync(filename);

    process.env.RESEAU_REQUIRE_EXISTING_DB = 'false';
    const initialized = openStore();
    initialized.db.prepare("INSERT INTO accounts(id,email,password_salt,password_hash,created_at) VALUES (?,?,?,?,?)")
      .run('a', 'test@example.test', 'salt', 'hash', '2026-01-01');
    initialized.close();
    process.env.RESEAU_REQUIRE_EXISTING_DB = 'true';
    const existing = openStore();
    try { assert.equal(existing.db.prepare('SELECT email FROM accounts WHERE id=?').get('a').email, 'test@example.test'); }
    finally { existing.close(); }
  } finally {
    if (previousDirectory === undefined) delete process.env.RESEAU_DATA_DIR;
    else process.env.RESEAU_DATA_DIR = previousDirectory;
    if (previousMount === undefined) delete process.env.RESEAU_REQUIRE_MOUNT;
    else process.env.RESEAU_REQUIRE_MOUNT = previousMount;
    if (previousExisting === undefined) delete process.env.RESEAU_REQUIRE_EXISTING_DB;
    else process.env.RESEAU_REQUIRE_EXISTING_DB = previousExisting;
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('la première initialisation exige un montage et ne remplace jamais une base', t => {
  const keys = ['RESEAU_DATA_DIR', 'RESEAU_REQUIRE_MOUNT', 'RESEAU_REQUIRE_EXISTING_DB', 'RESEAU_EXPECTED_DATABASE_ID'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const previousArgv = process.argv;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-initialisation-'));
  const filename = path.join(temporary, 'reseau.sqlite');
  try {
    process.argv = [process.execPath, 'initialiser.js'];
    process.env.RESEAU_DATA_DIR = temporary;
    process.env.RESEAU_REQUIRE_EXISTING_DB = 'true';
    process.env.RESEAU_REQUIRE_MOUNT = 'false';
    delete process.env.RESEAU_EXPECTED_DATABASE_ID;
    assert.throws(() => initializeDatabase(), /RESEAU_REQUIRE_MOUNT=true/);
    assert.equal(fs.existsSync(filename), false);

    process.env.RESEAU_REQUIRE_MOUNT = 'true';
    const config = require('../../entraide-independante/config');
    let checks = 0;
    t.mock.method(config, 'verifyDataMount', directory => {
      assert.equal(directory, temporary);
      checks += 1;
    });
    const output = [];
    t.mock.method(console, 'log', text => output.push(text));
    fs.writeFileSync(filename + '-wal', 'ancien journal');
    assert.throws(() => initializeDatabase(), /fichiers associés/);
    assert.equal(fs.existsSync(filename), false);
    assert.equal(fs.readFileSync(filename + '-wal', 'utf8'), 'ancien journal');
    fs.unlinkSync(filename + '-wal');
    initializeDatabase();
    assert.equal(checks, 2);
    const identity = output[0].match(/[a-f0-9]{32}/u)[0];
    process.env.RESEAU_EXPECTED_DATABASE_ID = identity;
    const existing = openStore();
    try {
      assert.equal(existing.db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 0);
      assert.equal(existing.db.prepare("SELECT value FROM settings WHERE key='database_id'").get().value, identity);
    } finally { existing.close(); }
    assert.throws(() => initializeDatabase(), /RESEAU_EXPECTED_DATABASE_ID/);
    delete process.env.RESEAU_EXPECTED_DATABASE_ID;
    const before = fs.readFileSync(filename);
    assert.throws(() => initializeDatabase(), /EEXIST/);
    assert.deepEqual(fs.readFileSync(filename), before);
  } finally {
    t.mock.restoreAll();
    process.argv = previousArgv;
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('une initialisation ne signale pas de succès si le contrôle d’intégrité échoue', t => {
  const keys = ['RESEAU_DATA_DIR', 'RESEAU_REQUIRE_MOUNT', 'RESEAU_REQUIRE_EXISTING_DB', 'RESEAU_EXPECTED_DATABASE_ID'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const previousArgv = process.argv;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-integrite-initiale-'));
  try {
    process.argv = [process.execPath, 'initialiser.js'];
    process.env.RESEAU_DATA_DIR = temporary;
    process.env.RESEAU_REQUIRE_MOUNT = 'true';
    process.env.RESEAU_REQUIRE_EXISTING_DB = 'true';
    delete process.env.RESEAU_EXPECTED_DATABASE_ID;
    t.mock.method(require('../../entraide-independante/config'), 'verifyDataMount', () => {});
    const prepare = DatabaseSync.prototype.prepare;
    t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
      if (sql === 'PRAGMA integrity_check') return { all: () => [{ integrity_check: 'erreur simulée' }] };
      return prepare.call(this, sql);
    });
    const output = [];
    t.mock.method(console, 'log', text => output.push(text));
    assert.throws(() => initializeDatabase(), /incohérentes ou endommagées/);
    assert.deepEqual(output, []);
    assert.equal(fs.existsSync(path.join(temporary, 'reseau.sqlite')), true);
  } finally {
    t.mock.restoreAll();
    process.argv = previousArgv;
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('une identité attendue refuse une autre base sans la modifier et suit les sauvegardes', async () => {
  const previousDirectory = process.env.RESEAU_DATA_DIR;
  const previousMount = process.env.RESEAU_REQUIRE_MOUNT;
  const previousExisting = process.env.RESEAU_REQUIRE_EXISTING_DB;
  const previousIdentity = process.env.RESEAU_EXPECTED_DATABASE_ID;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'reseau-identite-base-'));
  const source = path.join(temporary, 'source');
  const other = path.join(temporary, 'autre');
  const backup = path.join(temporary, 'sauvegarde.sqlite');
  const restored = path.join(temporary, 'restauration');
  const otherBackup = path.join(temporary, 'autre-sauvegarde.sqlite');
  fs.mkdirSync(source);
  fs.mkdirSync(other);
  try {
    process.env.RESEAU_REQUIRE_MOUNT = 'false';
    process.env.RESEAU_REQUIRE_EXISTING_DB = 'false';
    delete process.env.RESEAU_EXPECTED_DATABASE_ID;
    process.env.RESEAU_DATA_DIR = source;
    const original = openStore();
    const identity = original.db.prepare("SELECT value FROM settings WHERE key='database_id'").get().value;
    assert.match(identity, /^[a-f0-9]{32}$/u);
    original.close();
    const cli = path.join(__dirname, '..', 'sauvegarde.js');
    assert.equal(execFileSync(process.execPath, [cli, 'identite'], { encoding: 'utf8' }).trim(), identity);
    await saveDatabase(path.join(source, 'reseau.sqlite'), backup);
    await prepareRestore(backup, restored);

    process.env.RESEAU_DATA_DIR = other;
    const different = openStore();
    const otherId = different.db.prepare("SELECT value FROM settings WHERE key='database_id'").get().value;
    assert.notEqual(otherId, identity);
    different.close();
    await saveDatabase(path.join(other, 'reseau.sqlite'), otherBackup);
    process.env.RESEAU_EXPECTED_DATABASE_ID = identity;
    assert.throws(() => openStore(), /RESEAU_REQUIRE_EXISTING_DB/);
    process.env.RESEAU_REQUIRE_EXISTING_DB = 'true';
    process.env.RESEAU_EXPECTED_DATABASE_ID = 'invalide';
    assert.throws(() => openStore(), /RESEAU_EXPECTED_DATABASE_ID/);
    process.env.RESEAU_EXPECTED_DATABASE_ID = identity;
    assert.throws(() => openStore(), /identité de la base/);
    const refusedBackup = path.join(temporary, 'sauvegarde-refusee.sqlite');
    const refusedRestore = path.join(temporary, 'restauration-refusee');
    await assert.rejects(saveDatabase(path.join(other, 'reseau.sqlite'), refusedBackup), /identité de la base/);
    await assert.rejects(prepareRestore(otherBackup, refusedRestore), /identité de la base/);
    assert.equal(fs.existsSync(refusedBackup), false);
    assert.equal(fs.existsSync(refusedRestore), false);
    assert.throws(() => execFileSync(process.execPath, [cli, 'creer', refusedBackup], { stdio: 'pipe' }));
    assert.equal(fs.existsSync(refusedBackup), false);
    const matchingBackup = path.join(temporary, 'sauvegarde-attendue.sqlite');
    const matchingRestore = path.join(temporary, 'restauration-attendue');
    await saveDatabase(path.join(source, 'reseau.sqlite'), matchingBackup);
    await prepareRestore(matchingBackup, matchingRestore);
    const matching = new DatabaseSync(path.join(matchingRestore, 'reseau.sqlite'), { readOnly: true });
    try { assert.equal(matching.prepare("SELECT value FROM settings WHERE key='database_id'").get().value, identity); }
    finally { matching.close(); }
    const check = new DatabaseSync(path.join(other, 'reseau.sqlite'), { readOnly: true });
    try { assert.equal(check.prepare("SELECT value FROM settings WHERE key='database_id'").get().value, otherId); }
    finally { check.close(); }
    for (const dir of [source, restored]) {
      process.env.RESEAU_DATA_DIR = dir;
      const store = openStore();
      try { assert.equal(store.db.prepare("SELECT value FROM settings WHERE key='database_id'").get().value, identity); }
      finally { store.close(); }
    }
    process.env.RESEAU_DATA_DIR = other;
    const old = new DatabaseSync(path.join(other, 'reseau.sqlite'));
    old.prepare("DELETE FROM settings WHERE key='database_id'").run();
    old.close();
    assert.throws(() => openStore(), /identité de la base/);
    await assert.rejects(saveDatabase(path.join(other, 'reseau.sqlite'), refusedBackup), /identité de la base/);
    assert.equal(fs.existsSync(refusedBackup), false);
    const unchanged = new DatabaseSync(path.join(other, 'reseau.sqlite'), { readOnly: true });
    try { assert.equal(unchanged.prepare("SELECT value FROM settings WHERE key='database_id'").get(), undefined); }
    finally { unchanged.close(); }
  } finally {
    if (previousDirectory === undefined) delete process.env.RESEAU_DATA_DIR;
    else process.env.RESEAU_DATA_DIR = previousDirectory;
    if (previousMount === undefined) delete process.env.RESEAU_REQUIRE_MOUNT;
    else process.env.RESEAU_REQUIRE_MOUNT = previousMount;
    if (previousExisting === undefined) delete process.env.RESEAU_REQUIRE_EXISTING_DB;
    else process.env.RESEAU_REQUIRE_EXISTING_DB = previousExisting;
    if (previousIdentity === undefined) delete process.env.RESEAU_EXPECTED_DATABASE_ID;
    else process.env.RESEAU_EXPECTED_DATABASE_ID = previousIdentity;
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
