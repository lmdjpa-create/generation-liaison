const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
const start = source.indexOf('    const LOUIS_AUTO_OPEN_STORAGE_PREFIX');
const end = source.indexOf('    function ouvrirProfilLouisDepuisTableau', start);
const helpers = source.slice(start, end);
const flush = () => new Promise(resolve => setImmediate(resolve));

function createContext(user = { id: 'senior-1', role: 'senior', isPremium: true }, preferences = {}) {
  const values = new Map(Object.entries(preferences));
  const elements = new Map();
  const utterances = [];
  const recognitions = [];
  const requests = [];
  const timers = new Map();
  const screens = [];
  const paidButtons = new Set();
  const documentListeners = {};
  let clock = 0;
  let nextTimer = 0;
  let stoppedTracks = 0;
  class Element {
    constructor() {
      this.listeners = {};
      this.children = [];
      this.value = '';
      this.textContent = '';
      this.open = false;
    }
    set id(value) { this.elementId = value; elements.set(value, this); }
    get id() { return this.elementId; }
    append(...children) {
      children.forEach(child => { child.parentElement = this; this.children.push(child); });
    }
    replaceChildren() { this.children = []; this.textContent = ''; }
    setAttribute(name) {
      if (name === 'data-louis-paid-action') paidButtons.add(this);
    }
    addEventListener(name, listener) { this.listeners[name] = listener; }
    scrollIntoView() {}
  }
  const element = id => {
    if (!elements.has(id)) { const value = new Element(); value.id = id; }
    return elements.get(id);
  };
  const containers = [
    ['senior-louis', 'senior-auto-louis-details'],
    ['personal-louis', 'personal-auto-louis-details'],
    ['staff-louis', 'staff-auto-louis-details']
  ].map(([prefix, detailsId]) => {
    const container = new Element();
    container.dataset = { louisWelcome: prefix };
    element(detailsId).append(container);
    return container;
  });
  const inputs = [element('louis-auto-open')];
  const context = {
    connectedUser: user,
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value)
    },
    AbortController,
    document: {
      hidden: false,
      getElementById: element,
      createElement: () => new Element(),
      querySelectorAll: selector => selector === '[data-louis-auto-open]' ? inputs
        : selector === '[data-louis-welcome]' ? containers
        : selector === '[data-louis-paid-action]' ? [...paidButtons] : [],
      querySelector: () => ({ id: `screen-${user.role}` }),
      addEventListener: (name, listener) => { documentListeners[name] = listener; }
    },
    makeTextElement: (_tag, text) => { const value = new Element(); value.textContent = text; return value; },
    formatDateTime: date => date,
    dateCheckinBienEtre: () => '2026-11-29',
    calendarEventLabel: event => `Rendez-vous : ${event.title}`,
    switchScreen: screen => screens.push(screen),
    console: { error() {} },
    navigator: {
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() { stoppedTracks++; } }] }) },
      geolocation: { getCurrentPosition(resolve) { resolve({ coords: { latitude: 1, longitude: 1 } }); } }
    },
    window: {
      generationLiaisonTranslate: text => text,
      generationLiaisonTranslateError: (text, fallback) => text || fallback,
      generationLiaisonLocale: () => 'fr-FR',
      setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, at: clock + delay }); return id; },
      clearTimeout: id => timers.delete(id),
      addEventListener() {},
      speechSynthesis: { speak: utterance => utterances.push(utterance), cancel() {} },
      SpeechRecognition: class {
        constructor() { recognitions.push(this); }
        start() { this.started = true; }
        stop() { this.onend?.(); }
        abort() { this.aborted = true; this.onend?.(); }
        respond(text) {
          this.onresult({ results: [[{ transcript: text }]] });
          this.onend?.();
        }
      }
    },
    SpeechSynthesisUtterance: function (text) { this.text = text; },
    planningRequest: async (path, options = {}) => {
      requests.push({ path, options });
      if (path === '/api/messages/inbox') return { messages: [{ senderName: 'Famille', body: 'Bonjour «privé». À demain.', read: true }] };
      if (path === '/api/notifications') return { notifications: [
        { title: 'Rendez-vous', message: 'À midi "secret".', read: true },
        { title: 'Message privé', message: 'Duplicata', entityType: 'private_message' }
      ] };
      return path === '/api/assistant/daily-journal' && options.method === 'POST'
        ? { entry: { id: '1', response: options.body.message } } : { entries: [] };
    }
  };
  vm.runInNewContext(`${helpers}
    configurerAccueilLouis();
    globalThis.launchLouis = ouvrirLouisAuDemarrage;
    globalThis.stopLouis = arreterAccueilLouis;
    globalThis.setPreference = reglerOuvertureLouis;
    globalThis.setSpeechRate = reglerDebitVoixLouis;
    globalThis.refreshPreference = actualiserReglageOuvertureLouis;
    globalThis.authorizeMicrophone = reglerMicroLouis;
    globalThis.quoteFreeText = texteVocalLouis;
    globalThis.readingAgreement = accordLectureLouis;
    globalThis.saveResponse = enregistrerReponseLouis;
    globalThis.proposePermissions = proposerAutorisationsAppareil;
    globalThis.finishPermissions = terminerAutorisationsAppareil;
    globalThis.testPermission = testerAutorisationAppareil;
    globalThis.checkPhoto = verifierPhotoAppareil;
    globalThis.askLouis = demanderConversationLouis;
    globalThis.prepareRegistrationDevice = preparerAppareilInscription;
    globalThis.applyRegistrationSettings = appliquerReglagesInscription;
  `, context);
  function tick(milliseconds) {
    const target = clock + milliseconds;
    for (;;) {
      const next = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      clock = next[1].at;
      next[1].callback();
    }
    clock = target;
  }
  return { context, element, values, utterances, recognitions, requests, screens, tick, documentListeners,
    stoppedTracks: () => stoppedTracks };
}

test('Louis waits exactly five seconds after opening each supported Premium account', () => {
  for (const [role, id] of [
    ['senior', 'senior-auto-louis-details'], ['aidant', 'personal-auto-louis-details'],
    ['pro', 'personal-auto-louis-details'], ['staff', 'staff-auto-louis-details'],
    ['establishment', 'personal-auto-louis-details']
  ]) {
    const view = createContext({ id: role, role, verificationStatus: 'approved', isPremium: true });
    assert.equal(view.context.launchLouis(view.context.connectedUser), true);
    view.tick(4999);
    assert.equal(view.element(id).open, false);
    assert.equal(view.utterances.length, 0);
    view.tick(1);
    assert.equal(view.element(id).open, true);
    assert.equal(view.utterances[0].text, 'Bonjour. Je suis Louis. Comment allez-vous aujourd’hui ?');
    assert.equal(view.utterances[0].lang, 'fr-FR');
    assert.equal(view.recognitions.length, 0);
    assert.deepEqual(view.screens, [], 'Automatic Louis must not navigate away from the current page');
    assert.equal(view.element('louis-automatic-panel').hidden, false);
  }
});

test('the default preference is per account, and disabling it cancels pending startup', () => {
  const view = createContext();
  view.context.refreshPreference(view.context.connectedUser);
  assert.equal(view.element('louis-auto-open').checked, true);
  view.context.launchLouis(view.context.connectedUser);
  view.context.setPreference(false);
  view.tick(5000);
  assert.equal(view.utterances.length, 0);
  assert.equal(view.values.get('generation-liaison-louis-auto-open-senior-1'), 'false');
  assert.equal(view.context.launchLouis(view.context.connectedUser), false);
});

test('speech speed is remembered per account and used by the welcome and settings sound test', async () => {
  const view = createContext();
  const firstUser = view.context.connectedUser;
  view.context.setSpeechRate('1.3');
  view.context.refreshPreference(firstUser);
  assert.equal(view.element('louis-speech-rate').value, '1.3');
  view.context.launchLouis(firstUser);
  view.tick(5000);
  assert.equal(view.utterances.at(-1).rate, 1.3);
  await view.context.testPermission('son');
  assert.equal(view.utterances.at(-1).rate, 1.3);
  view.context.connectedUser = { id: 'second-account', role: 'aidant', isPremium: true };
  view.context.refreshPreference(view.context.connectedUser);
  assert.equal(view.element('louis-speech-rate').value, '1.15');
  view.context.setSpeechRate('1');
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  assert.equal(view.utterances.at(-1).rate, 1);
  view.context.connectedUser = firstUser;
  view.context.refreshPreference(firstUser);
  assert.equal(view.element('louis-speech-rate').value, '1.3');
  view.context.launchLouis(firstUser);
  view.tick(5000);
  assert.equal(view.utterances.at(-1).rate, 1.3);
  assert.equal(view.values.get('generation-liaison-louis-speech-rate-second-account'), '1');
});

test('changing speech speed applies to the next phrase without interrupting listening or granting reading consent', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  view.context.setSpeechRate('1.3');
  assert.equal(recognition.aborted, undefined);
  assert.equal(view.utterances[0].rate, 1.15);
  recognition.respond('Bien, merci.');
  await flush();
  assert.equal(view.utterances[1].rate, 1.3);
  assert.equal(view.requests[0].options.body.message, 'Bien, merci.');
  assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
});

test('invalid speech speeds are reported and never sent to synthesis, and free accounts cannot save a speed', () => {
  const view = createContext();
  view.context.setSpeechRate('1.3');
  view.context.setSpeechRate('9');
  assert.equal(view.values.get('generation-liaison-louis-speech-rate-senior-1'), '1.3');
  assert.equal(view.element('louis-speech-rate').value, '1.3');
  assert.match(view.element('louis-permission-status').textContent, /Sélectionnez une vitesse proposée/);
  const corrupted = createContext(undefined, { 'generation-liaison-louis-speech-rate-senior-1': '9' });
  const errors = [];
  corrupted.context.console.error = message => errors.push(message);
  corrupted.context.launchLouis(corrupted.context.connectedUser);
  corrupted.tick(5000);
  assert.equal(corrupted.utterances[0].rate, 1.15);
  assert.match(errors[0], /Débit de Louis enregistré invalide/);
  const free = createContext({ id: 'free', role: 'senior', isPremium: false });
  free.context.setSpeechRate('1.3');
  assert.equal(free.values.has('generation-liaison-louis-speech-rate-free'), false);
  assert.match(free.element('louis-permission-status').textContent, /version payante active/);
});

test('registration prepares all requested device accesses and applies confirmed choices before opening the account', async () => {
  const view = createContext();
  const accesses = [];
  view.element('reg-device-settings-accepted').checked = true;
  view.context.navigator.mediaDevices.getUserMedia = async options => {
    accesses.push(options.audio ? 'microphone' : 'camera');
    return { getTracks: () => [{ stop() { accesses.push('stopped'); } }] };
  };
  view.context.navigator.geolocation.getCurrentPosition = resolve => {
    accesses.push('localisation');
    resolve({ coords: { latitude: 1, longitude: 2 } });
  };
  const preparation = view.context.prepareRegistrationDevice(true);
  assert.deepEqual(accesses, ['microphone', 'camera', 'localisation']);
  assert.equal(view.utterances[0].text, 'Bonjour. Je suis Louis.');
  view.utterances[0].onend();
  await preparation;
  assert.equal(accesses.filter(access => access === 'stopped').length, 2);
  assert.match(view.element('reg-device-settings-status').textContent, /Microphone : Accès autorisé/);
  assert.match(view.element('reg-device-settings-status').textContent, /Son : Test du son terminé/);
  const created = { id: 'new-account', role: 'senior', isPremium: true };
  view.context.SESSION_KEY = 'session';
  view.context.USER_KEY = 'user';
  view.context.SERVER_URL = '';
  view.context.fetch = async () => ({ user: created, token: 'test-session' });
  view.context.readResponse = async response => response;
  view.context.localStorage.removeItem = key => view.values.delete(key);
  view.context.reinitialiserSuiviPartage = () => {};
  let opened = false;
  view.context.setAuthenticatedView = async user => {
    assert.equal(user.id, created.id);
    assert.equal(view.values.get('generation-liaison-louis-auto-open-new-account'), 'true');
    assert.equal(view.values.get('generation-liaison-louis-micro-new-account'), 'true');
    assert.equal(view.values.get('generation-liaison-device-intro-new-account'), 'done');
    opened = true;
  };
  const start = source.indexOf('    async function requestSession(');
  const end = source.indexOf('    async function deconnecterUtilisateur(', start);
  vm.runInNewContext(source.slice(start, end), view.context);
  await view.context.requestSession('/api/auth/register', {});
  assert.equal(opened, true);
  assert.equal(view.values.has('generation-liaison-louis-micro-senior-1'), false);
  view.values.clear();
  view.context.readResponse = async () => { throw new Error('Inscription refusée'); };
  await assert.rejects(view.context.requestSession('/api/auth/register', {}), /Inscription refusée/);
  assert.equal(view.values.size, 0);
});

test('denied microphone and failed sound are reported, not enabled, while other permissions can succeed', async () => {
  const view = createContext();
  view.element('reg-device-settings-accepted').checked = true;
  view.context.navigator.mediaDevices.getUserMedia = async options => {
    if (options.audio) throw new Error('Microphone refusé');
    return { getTracks: () => [{ stop() {} }] };
  };
  const preparation = view.context.prepareRegistrationDevice(true);
  view.utterances[0].onerror();
  await preparation;
  view.context.applyRegistrationSettings({ id: 'new-account' });
  assert.equal(view.values.get('generation-liaison-louis-micro-new-account'), 'false');
  assert.equal(view.values.has('generation-liaison-device-intro-new-account'), false);
  assert.match(view.element('reg-device-settings-status').textContent, /Microphone refusé/);
  assert.match(view.element('reg-device-settings-status').textContent, /Caméra : Accès autorisé/);
  assert.match(view.element('reg-device-settings-status').textContent, /son est bloqué/);
});

test('unchecking device preparation discards late permission results and releases their streams', async () => {
  const view = createContext();
  assert.equal(view.context.prepareRegistrationDevice(false), undefined);
  assert.equal(view.utterances.length, 0);
  let resolveMicrophone;
  let stopped = false;
  view.context.navigator.mediaDevices.getUserMedia = async options => options.audio
    ? new Promise(resolve => { resolveMicrophone = resolve; })
    : { getTracks: () => [] };
  view.element('reg-device-settings-accepted').checked = true;
  const preparation = view.context.prepareRegistrationDevice(true);
  view.utterances[0].onend();
  view.element('reg-device-settings-accepted').checked = false;
  view.context.prepareRegistrationDevice(false);
  resolveMicrophone({ getTracks: () => [{ stop() { stopped = true; } }] });
  await preparation;
  await flush();
  view.context.applyRegistrationSettings({ id: 'new-account' });
  assert.equal(stopped, true);
  assert.equal(view.element('reg-device-settings-status').textContent, 'Aucun accès demandé.');
  assert.equal(view.values.get('generation-liaison-louis-auto-open-new-account'), 'false');
  assert.equal(view.values.get('generation-liaison-louis-micro-new-account'), 'false');
});

test('microphone consent is required before listening; unsupported sound still leaves text controls available', () => {
  const view = createContext();
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  assert.equal(view.recognitions.length, 0);
  assert.equal(view.requests.length, 0);
  assert.match(view.element('senior-louis-welcome-status').textContent, /Plus → Réglages/);
  const unsupported = createContext();
  unsupported.context.window.speechSynthesis = null;
  unsupported.context.launchLouis(unsupported.context.connectedUser);
  unsupported.tick(5000);
  assert.equal(unsupported.element('senior-auto-louis-details').open, true);
  assert.match(unsupported.element('senior-louis-welcome-status').textContent, /écrire votre réponse/);
});

test('voice answers are saved once before asking for reading consent; oui, d’accord and ok permit reading', async () => {
  for (const answer of ['oui', 'd’accord', 'OK !']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    view.utterances[0].onend();
    assert.equal(view.recognitions.length, 1);
    view.recognitions[0].respond('Je vais bien.');
    await flush();
    assert.equal(view.requests.filter(request => request.options.method === 'POST').length, 1);
    assert.equal(view.requests[0].options.body.message, 'Je vais bien.');
    assert.match(view.utterances[1].text, /Souhaitez-vous écouter/);
    assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
    view.utterances[1].onend();
    view.recognitions[1].respond(answer);
    await flush();
    assert.equal(view.utterances[2].text, 'Famille : Bonjour . À demain.');
    view.utterances[2].onend();
    assert.equal(view.utterances[3].text, 'Rendez-vous. À midi .');
    assert.equal(view.requests.some(request => request.options.method === 'PATCH'), false);
    assert.equal(view.utterances.every(utterance => utterance.rate === 1.15), true);
  }
});

test('wellbeing dictation waits for the whole answer instead of stopping at its first fragment', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  recognition.onresult({ results: [[{ transcript: 'Bien' }]] });
  assert.equal(view.requests.length, 0);
  recognition.onresult({ results: [[{ transcript: 'Bien' }], [{ transcript: 'merci' }]] });
  recognition.onend();
  await flush();
  assert.equal(view.requests.filter(request => request.options.method === 'POST').length, 1);
  assert.equal(view.requests[0].options.body.message, 'Bien merci');
  assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
});

test('short wellbeing replies remain understandable in subsequent spoken and typed turns, without reading consent', () => {
  for (const answer of ['Bien, merci.', 'Je vais très bien merci Louis.', 'Ça va merci.', 'Pas très bien.', 'Fine, thanks.']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.element('senior-louis-command').value = 'Merci Louis.';
    view.context.askLouis('senior-louis');
    view.utterances[0].onend();
    view.recognitions[0].respond(answer);
    assert.match(view.utterances.at(-1).text, /Merci pour votre réponse/);
    view.element('senior-louis-command').value = answer;
    view.context.askLouis('senior-louis');
    assert.match(view.utterances.at(-1).text, /Merci pour votre réponse/);
    assert.equal(view.requests.length, 0);
    assert.deepEqual(view.screens, []);
    assert.equal(view.context.readingAgreement(answer), false);
  }
});

test('refusals, ambiguous answers, permission denial and silence never trigger message reading', async () => {
  for (const answer of ['non', 'pas maintenant', 'oui mais non', 'je ne suis pas d’accord']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.element('senior-louis-welcome-response').value = 'Bien.';
    await view.context.saveResponse('senior-louis');
    view.utterances[0].onend();
    view.recognitions[0].respond(answer);
    await flush();
    assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
  }
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].onerror({ error: 'not-allowed' });
  view.recognitions[0].onend();
  assert.equal(view.values.get('generation-liaison-louis-micro-senior-1'), 'false');
  assert.equal(view.requests.length, 0);
});

test('quotation removal handles nested quotes, unmatched opening quotes and preserves stored answers', () => {
  const view = createContext();
  assert.equal(view.context.quoteFreeText('Avant «secret “imbriqué” et "caché"» après.'), 'Avant après.');
  assert.equal(view.context.quoteFreeText('Bonjour "texte sans fermeture'), 'Bonjour');
  assert.equal(view.context.quoteFreeText('«Tout est privé»'), '');
  assert.equal(view.context.quoteFreeText('Je vais bien.'), 'Je vais bien.');
});

test('the senior can continue the conversation with journal, agenda and contact commands or stop without a write', async () => {
  for (const [command, screen] of [['rendez-vous', 'agenda'], ['contacts', 'contacts'], ['carnet', null]]) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.element('senior-louis-welcome-response').value = 'Bien.';
    await view.context.saveResponse('senior-louis');
    view.utterances[0].onend();
    view.recognitions[0].respond('non');
    assert.match(view.utterances[1].text, /Que souhaitez-vous faire/);
    view.utterances[1].onend();
    view.recognitions[1].respond(command);
    if (screen) assert.equal(view.screens.at(-1), screen);
    else assert.equal(view.element('senior-louis-daily-journal').open, true);
  }
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].respond('arrêter Louis');
  assert.equal(view.requests.length, 0);
  assert.match(view.element('senior-louis-welcome-status').textContent, /arrêté/);
});

test('silence stops listening, and an unverified account or another account cannot receive the scheduled welcome', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.tick(45000);
  assert.equal(view.recognitions[0].aborted, true);
  assert.equal(view.requests.length, 0);
  for (const user of [
    { id: 'temporary', role: 'staff', passwordChangeRequired: true, isPremium: true },
    { id: 'pending', role: 'pro', verificationStatus: 'pending', isPremium: true },
    { id: 'pending-guardian', role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'pending', isPremium: true }
  ]) {
    const pending = createContext(user);
    pending.context.launchLouis(user);
    pending.tick(5000);
    assert.equal(pending.utterances.length, 0);
  }
});

test('natural reading requests during the greeting are commands, never saved as wellbeing answers', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].respond('Louis, peux-tu lire mes messages s’il te plaît ?');
  await flush();
  assert.equal(view.requests.some(request => request.options.method === 'POST'), false);
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), true);
  assert.equal(view.utterances[1].text, 'Famille : Bonjour . À demain.');
});

test('typed natural requests read the private journal and today’s appointments with limits and without quoted text', async () => {
  for (const [command, path, expected, limit] of [
    ['Peux-tu lire mon carnet ?', '/api/assistant/daily-journal', 'note 0', 5],
    ['Louis, lis mes rendez-vous d’aujourd’hui.', '/api/planning/calendar?start=2026-11-29&end=2026-11-30', 'Visite 0', 10]
  ]) {
    const view = createContext();
    view.context.planningRequest = async (url, options) => {
      view.requests.push({ path: url, options });
      return {
        entries: Array.from({ length: 8 }, (_, index) => ({ response: `note ${index} «secret»`, createdAt: '2026-11-29' })),
        events: [
          { title: 'Annulé', status: 'cancelled' },
          ...Array.from({ length: 12 }, (_, index) => ({ title: `Visite ${index} "secret"` }))
        ]
      };
    };
    view.element('senior-louis-command').value = command;
    view.context.askLouis('senior-louis');
    await flush();
    assert.equal(view.requests[0].path, path);
    assert.equal(view.requests[0].options.includeSenior, false);
    for (let index = 0; index <= limit; index++) view.utterances[index].onend();
    assert.match(view.utterances[1].text, new RegExp(expected));
    assert.equal(view.utterances.some(utterance => utterance.text.includes('secret') || utterance.text.includes('Annulé')), false);
    assert.equal(view.utterances.length, limit + 2);
    assert.equal(view.requests.some(request => request.options.method === 'POST'), false);
  }
});

test('small talk offers a next turn and requires agreement before opening contacts, while negative requests do nothing', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.element('senior-louis-command').value = 'Je me sens seule.';
  view.context.askLouis('senior-louis');
  assert.match(view.utterances[0].text, /Voulez-vous.*contacts/);
  assert.deepEqual(view.screens, []);
  view.utterances[0].onend();
  view.recognitions[0].respond('oui merci');
  assert.equal(view.screens[0], 'contacts');
  for (const command of ['Ne lis pas mes messages.', 'N’ouvre pas mon carnet.', 'Je n’ai pas envie de lire mon agenda.']) {
    view.element('senior-louis-command').value = command;
    view.context.askLouis('senior-louis');
    assert.equal(view.requests.length, 0);
    assert.equal(view.screens.length, 1);
  }
  view.element('senior-louis-command').value = 'Merci Louis.';
  view.context.askLouis('senior-louis');
  assert.match(view.utterances.at(-1).text, /Avec plaisir/);
  view.element('senior-louis-command').value = 'Au revoir Louis.';
  view.context.askLouis('senior-louis');
  assert.match(view.element('senior-louis-welcome-status').textContent, /arrêté/);
  const typed = createContext();
  typed.element('senior-louis-command').value = 'Je me sens seule.';
  typed.context.askLouis('senior-louis');
  typed.element('senior-louis-command').value = 'd’accord';
  typed.context.askLouis('senior-louis');
  assert.deepEqual(typed.screens, ['contacts']);
});

test('stopped reads are discarded, staff cannot read the general calendar and account changes clear typed conversation drafts', async () => {
  const view = createContext();
  let resolve;
  view.context.planningRequest = () => new Promise(done => { resolve = done; });
  view.element('senior-louis-command').value = 'Lis mon carnet.';
  view.context.askLouis('senior-louis');
  view.context.stopLouis();
  resolve({ entries: [{ createdAt: 'today', response: 'Privé' }] });
  await flush();
  assert.equal(view.utterances.length, 0);
  view.context.connectedUser = { id: 'another', role: 'senior' };
  view.context.refreshPreference(view.context.connectedUser);
  assert.equal(view.element('senior-louis-command').value, '');
  const staff = createContext({ id: 'staff', role: 'staff', isPremium: true });
  staff.element('staff-louis-command').value = 'Lis mes rendez-vous.';
  staff.context.askLouis('staff-louis');
  assert.equal(staff.requests.length, 0);
});

test('free accounts cannot start the paid dialogue, save a journal reply or request a reading', async () => {
  const view = createContext({ id: 'free', role: 'senior', isPremium: false });
  assert.equal(view.context.launchLouis(view.context.connectedUser), false);
  view.tick(5000);
  assert.equal(view.utterances.length, 0);
  view.element('senior-louis-welcome-response').value = 'Bien.';
  await view.context.saveResponse('senior-louis');
  view.element('senior-louis-command').value = 'Lis mes messages.';
  view.context.askLouis('senior-louis');
  assert.equal(view.requests.length, 0);
  assert.equal(view.utterances.length, 0);
  assert.match(view.element('senior-louis-welcome-status').textContent, /version payante active/);
});

test('paid controls update across all personal panels and loss of Premium stops listening', () => {
  const view = createContext({ id: 'senior', role: 'senior', isPremium: false });
  const paidControls = view.context.document.querySelectorAll('[data-louis-paid-action]');
  assert.ok(paidControls.length > 0);
  assert.ok(paidControls.every(button => button.disabled));
  for (const id of ['senior-auto-louis-details', 'personal-auto-louis-details', 'staff-auto-louis-details']) {
    assert.match(view.element(id).children[0].children[0].textContent, /version payante active/);
  }
  view.context.connectedUser.isPremium = true;
  view.context.refreshPreference(view.context.connectedUser);
  assert.ok(paidControls.every(button => !button.disabled));
  view.values.set('generation-liaison-louis-micro-senior', 'true');
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances.at(-1).onend();
  assert.equal(view.recognitions[0].started, true);
  view.context.connectedUser.isPremium = false;
  view.context.refreshPreference(view.context.connectedUser);
  assert.equal(view.recognitions[0].aborted, true);
  assert.ok(paidControls.every(button => button.disabled));
});

test('stopping, hiding, closing Louis or changing account prevents delayed speech and stale listening results', () => {
  for (const stop of [
    view => view.context.stopLouis(),
    view => { view.context.document.hidden = true; view.documentListeners.visibilitychange(); },
    view => { view.context.connectedUser = { id: 'another', role: 'aidant' }; }
  ]) {
    const view = createContext();
    view.context.launchLouis(view.context.connectedUser);
    stop(view);
    view.tick(5000);
    assert.equal(view.utterances.length, 0);
  }
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const panel = view.element('senior-auto-louis-details');
  panel.open = false;
  panel.listeners.toggle();
  view.recognitions[0].respond('Je vais bien.');
  assert.equal(view.recognitions[0].aborted, true);
  assert.equal(view.requests.length, 0);
});

test('failed or interrupted saves preserve the draft and do not ask to read messages', async () => {
  const view = createContext();
  view.element('senior-louis-welcome-response').value = 'Ma réponse.';
  view.context.planningRequest = async () => { throw new Error('Service indisponible'); };
  await view.context.saveResponse('senior-louis');
  assert.equal(view.element('senior-louis-welcome-response').value, 'Ma réponse.');
  assert.equal(view.utterances.length, 0);
  let resolve;
  view.context.planningRequest = () => new Promise(done => { resolve = done; });
  const pending = view.context.saveResponse('senior-louis');
  view.context.stopLouis();
  resolve({ entry: {} });
  await pending;
  assert.equal(view.utterances.length, 0);
});

test('device permissions are offered at first opening, require an action, can be refused and release their streams', async () => {
  const view = createContext();
  view.context.proposePermissions(view.context.connectedUser);
  assert.equal(view.element('device-permission-intro').hidden, false);
  assert.equal(view.stoppedTracks(), 0);
  await view.context.authorizeMicrophone(true);
  assert.equal(view.stoppedTracks(), 1);
  assert.equal(view.values.get('generation-liaison-louis-micro-senior-1'), 'true');
  await view.context.authorizeMicrophone(false);
  assert.equal(view.values.get('generation-liaison-louis-micro-senior-1'), 'false');
  await view.context.testPermission('camera');
  assert.equal(view.stoppedTracks(), 2);
  await view.context.testPermission('localisation');
  await view.context.testPermission('son');
  assert.equal(view.utterances[0].text, 'Bonjour. Je suis Louis.');
  assert.equal(view.requests.length, 0);
  const photo = { files: [{}], value: 'private-photo' };
  view.context.checkPhoto(photo);
  assert.equal(photo.value, '');
  view.context.finishPermissions();
  view.context.proposePermissions(view.context.connectedUser);
  assert.equal(view.element('device-permission-intro').hidden, true);
  view.context.navigator.mediaDevices.getUserMedia = async () => { throw new Error('Accès refusé'); };
  await view.context.authorizeMicrophone(true);
  assert.equal(view.values.get('generation-liaison-louis-micro-senior-1'), 'false');
  assert.match(view.element('device-permission-intro-status').textContent, /refusé/);
});
