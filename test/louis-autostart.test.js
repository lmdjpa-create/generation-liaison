const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
const start = source.indexOf("    const LOUIS_AUTO_OPEN_STORAGE_PREFIX");
const end = source.indexOf('    function ouvrirProfilLouisDepuisTableau', start);
const louisStartupHelpers = source.slice(start, end);

function createContext(user, savedPreferences = {}, voiceAvailable = true) {
  const values = new Map(Object.entries(savedPreferences));
  const inputs = [{ checked: false }, { checked: false }];
  const utterances = [];
  const statuses = new Map([
    ['senior-louis-status', { textContent: '' }],
    ['personal-louis-status', { textContent: '' }],
    ['staff-louis-status', { textContent: '' }]
  ]);
  const details = new Map([
    ['senior-assistant-details', { open: false, scrolls: 0, scrollIntoView() { this.scrolls++; } }],
    ['personal-louis-details', { open: false, scrolls: 0, scrollIntoView() { this.scrolls++; } }],
    ['staff-louis-details', { open: false, scrolls: 0, scrollIntoView() { this.scrolls++; } }]
  ]);
  const screens = [];
  const context = {
    connectedUser: user,
    localStorage: {
      getItem: key => values.has(key) ? values.get(key) : null,
      setItem: (key, value) => values.set(key, value)
    },
    document: {
      querySelectorAll: selector => {
        assert.equal(selector, '[data-louis-auto-open]');
        return inputs;
      },
      getElementById: id => details.get(id) || statuses.get(id) || null
    },
    switchScreen: screen => screens.push(screen),
    window: {
      generationLiaisonTranslate: text => text,
      generationLiaisonLocale: () => 'fr-FR',
      speechSynthesis: voiceAvailable ? { speak: utterance => utterances.push(utterance) } : null
    },
    SpeechSynthesisUtterance: function SpeechSynthesisUtterance(text) {
      this.text = text;
      this.lang = '';
    },
    console: { error() {} }
  };
  vm.runInNewContext(`${louisStartupHelpers}
    globalThis.launchLouis = ouvrirLouisAuDemarrage;
    globalThis.setLouisPreference = reglerOuvertureLouis;
    globalThis.refreshLouisPreference = actualiserReglageOuvertureLouis;
    globalThis.preferenceEnabled = louisAutoOpenEnabled;
  `, context);
  return { context, details, inputs, screens, statuses, utterances, values };
}

test('Louis opens by default, while the preference is stored per account', () => {
  const user = { id: 'senior-1', role: 'senior' };
  const { context, inputs, values } = createContext(user);

  context.refreshLouisPreference(user);
  assert.deepEqual(inputs.map(input => input.checked), [true, true]);
  context.setLouisPreference(false);
  assert.equal(values.get('generation-liaison-louis-auto-open-senior-1'), 'false');
  assert.deepEqual(inputs.map(input => input.checked), [false, false]);
  assert.equal(context.preferenceEnabled({ id: 'senior-2', role: 'senior' }), true);
});

test('Louis opens and speaks a generic welcome for Premium accounts in each supported role', () => {
  for (const [role, detailsId, expectedScreen] of [
    ['senior', 'senior-assistant-details', null],
    ['aidant', 'personal-louis-details', 'settings'],
    ['pro', 'personal-louis-details', 'settings'],
    ['staff', 'staff-louis-details', null]
  ]) {
    const user = { id: `${role}-1`, role, isPremium: true };
    const { context, details, screens, utterances } = createContext(user);
    assert.equal(context.launchLouis(user), true);
    assert.equal(details.get(detailsId).open, true);
    assert.equal(details.get(detailsId).scrolls, 1);
    assert.deepEqual(screens, expectedScreen ? [expectedScreen] : []);
    assert.equal(utterances.length, 1);
    assert.equal(utterances[0].text, 'Bonjour. Je suis Louis. Je suis prêt à vous aider.');
    assert.equal(utterances[0].lang, 'fr-FR');
  }
});

test('disabling auto-open leaves Louis available without changing the app screen', () => {
  const user = { id: 'aidant-1', role: 'aidant', isPremium: true };
  const key = 'generation-liaison-louis-auto-open-aidant-1';
  const { context, details, screens, utterances } = createContext(user, { [key]: 'false' });

  assert.equal(context.launchLouis(user), false);
  assert.equal(details.get('personal-louis-details').open, false);
  assert.deepEqual(screens, []);
  assert.equal(utterances.length, 0);
});

test('the automatic welcome does not speak for non-Premium accounts', () => {
  const user = { id: 'aidant-free', role: 'aidant' };
  const { context, details, utterances } = createContext(user);

  assert.equal(context.launchLouis(user), true);
  assert.equal(details.get('personal-louis-details').open, true);
  assert.equal(utterances.length, 0);
});

test('unsupported or blocked speech is surfaced without preventing Louis from opening', () => {
  const user = { id: 'aidant-1', role: 'aidant', isPremium: true };
  const { context, details, statuses } = createContext(user, {}, false);

  assert.equal(context.launchLouis(user), true);
  assert.equal(details.get('personal-louis-details').open, true);
  assert.equal(
    statuses.get('personal-louis-status').textContent,
    'Louis est ouvert, mais l’accueil vocal n’est pas disponible sur cet appareil.'
  );
});

test('startup preference opens Louis only for a newly authenticated account session', () => {
  assert.match(source, /actualiserReglageOuvertureLouis\(user\);/);
  assert.equal((source.match(/if \(openingAccountSession\) ouvrirLouisAuDemarrage\(user\);/g) || []).length, 2);
  assert.match(source, /id="personal-louis-auto-open" data-louis-auto-open/);
  assert.match(source, /id="staff-louis-auto-open" data-louis-auto-open/);
  assert.match(source, /Louis prononce un accueil générique sur cet appareil/);
  assert.match(source, /function parlerAccueilLouis\(user\)/);
});
