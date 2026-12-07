'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { openStore } = require('../store');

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
