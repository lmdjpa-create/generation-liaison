const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');

test('the close Lia button closes the Lia panels for every account', () => {
  assert.match(source, /<button type="button" onclick="fermerAccueilLouis\(\)">Fermer Lia<\/button>/);
  assert.match(source, /<summary>Lia et autorisations de cet appareil<\/summary>[\s\S]*?<button type="button" onclick="commencerAccueilLouis\(\)">Ouvrir Lia maintenant<\/button>\s*<button type="button" onclick="fermerAccueilLouis\(\)">Fermer Lia<\/button>/);
  assert.ok((source.match(/class="lia-close-button" onclick="fermerAccueilLouis\(\)">Fermer Lia<\/button>/g) || []).length >= 3);
  for (const id of [
    'senior-assistant-details', 'senior-louis-options',
    'personal-louis-details', 'staff-louis-details',
    'senior-auto-louis-details', 'personal-auto-louis-details', 'staff-auto-louis-details'
  ]) {
    assert.match(source, new RegExp(`id="${id}"`));
  }
  assert.match(source, /function fermerAccueilLouis\(\)[\s\S]*senior-assistant-details[\s\S]*personal-louis-details[\s\S]*staff-louis-details/);
  const start = source.indexOf('    function fermerAccueilLouis()');
  const end = source.indexOf('    function actualiserReglageOuvertureLouis', start);
  assert.doesNotMatch(source.slice(start, end), /arreterLouisAvecConfirmation\(/);
});

test('daily recap is requested explicitly, limited to authorised data and ignores stale profiles', async () => {
  const elements = {
    'personal-louis-daily-recap': { textContent: '' },
    'personal-auto-louis-details': { open: true }
  };
  const requests = [];
  const context = {
    connectedUser: { id: 'alice', role: 'aidant', isPremium: true },
    activeSeniorProfileId: 'senior-1', SESSION_KEY: 'session',
    louisTargets: { aidant: { detailsId: 'personal-auto-louis-details' } },
    localStorage: { getItem: () => 'token' },
    document: { hidden: false, getElementById: id => elements[id] || null },
    window: { generationLiaisonTranslate: text => text },
    dateCheckinBienEtre: () => '2028-02-29',
    calendarEventDate: value => value.slice(0, 10),
    calendarEventLabel: event => event.title,
    planningRequest: url => new Promise((resolve, reject) => requests.push({ url, resolve, reject }))
  };
  const start = source.indexOf('    let resumeLouisRevision = 0;');
  const end = source.indexOf('    function configurerAccueilLouis()', start);
  vm.runInNewContext(source.slice(start, end), context);
  const first = context.preparerResumeLouis('personal-louis');
  assert.equal(requests.length, 2);
  assert.match(requests[0].url, /\/api\/planning\/calendar/);
  assert.equal(requests[1].url, '/api/shared-tasks');
  context.activeSeniorProfileId = 'senior-2';
  context.effacerResumeLouis();
  requests[0].resolve({ events: [{ title: 'Privé', scheduledAt: '2028-02-29T10:00:00Z' }] });
  requests[1].resolve({ tasks: [{ title: 'Privé', completed: false }] });
  await first;
  assert.equal(elements['personal-louis-daily-recap'].textContent, '');
  const second = context.preparerResumeLouis('personal-louis');
  requests[2].resolve({ events: [{ title: 'Visite', scheduledAt: '2028-02-29T10:00:00Z' }] });
  requests[3].resolve({ tasks: [{ title: 'Courses', completed: false }, { title: 'Terminée', completed: true }] });
  await second;
  assert.match(elements['personal-louis-daily-recap'].textContent, /Visite/);
  assert.match(elements['personal-louis-daily-recap'].textContent, /Courses/);
  assert.doesNotMatch(elements['personal-louis-daily-recap'].textContent, /Terminée|Privé/);
});

test('Lia reads appointments in the saved calendar time zone', async () => {
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : ['2028-03-01T01:00:00Z'])); }
  }
  const spoken = [], paths = [];
  const context = {
    connectedUser: { agendaTimeZone: 'America/New_York' },
    window: { generationLiaisonTranslate: text => text },
    Date: FixedDate, Intl,
    statutAccueilLouis() {},
    accueilLouisActif: () => true,
    requeteAccueilLouis: async (cycle, url) => {
      paths.push(url);
      return { events: [
        { kind: 'personal', title: 'Médecin', scheduledAt: '2028-03-01T01:00:00Z' },
        { kind: 'personal', title: 'Visite', scheduledAt: '2028-03-01T02:00:00Z' }
      ] };
    },
    lireListeLouis: (cycle, texts) => spoken.push(...texts),
    signalerEchecLectureLouis: (cycle, error) => { throw error; }
  };
  const calendarStart = source.indexOf('    function calendarEventDate(');
  const calendarEnd = source.indexOf('    function etapesIntervenant(', calendarStart);
  const start = source.indexOf('    async function lireInformationsLouis(');
  const end = source.indexOf('    async function traiterCoursesLouis(', start);
  vm.runInNewContext(source.slice(calendarStart, calendarEnd) + source.slice(start, end), context);
  await context.lireInformationsLouis({ prefix: 'senior' }, 'agenda');
  assert.equal(paths[0], '/api/planning/calendar?start=2028-02-29&end=2028-03-01');
  assert.match(spoken[0], /fuseau de votre agenda/);
  assert.match(spoken[1], /20:00.*Médecin/);
  assert.match(spoken[2], /21:00.*Visite/);
});

const start = source.indexOf('    const LOUIS_AUTO_OPEN_STORAGE_PREFIX');
const end = source.indexOf('    function ouvrirProfilLouisDepuisTableau', start);
const helpers = source.slice(start, end);
const todayStart = source.indexOf('    function effacerApercuLouis()');
const todayEnd = source.indexOf('    async function envoyerLouis(', todayStart);
const todayHelper = source.slice(todayStart, todayEnd);
const flush = () => new Promise(resolve => setImmediate(resolve));

test('Lia profile requests cannot overwrite a newer account or profile save', async () => {
  const elements = new Map(), pending = [], conversations = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', checked: false, disabled: false });
    return elements.get(id);
  };
  const context = {
    connectedUser: { id: 'alice', role: 'aidant', isPremium: true },
    authenticatedViewRevision: 1, louisProfileRevisions: {}, louisProfileSaving: {},
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    planningRequest: (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject })),
    chargerConversationLouis: async prefix => conversations.push(prefix)
  };
  const start = source.indexOf('    async function chargerProfilLouis(prefix)');
  const end = source.indexOf('    async function chargerConversationLouis(prefix)', start);
  vm.runInNewContext(source.slice(start, end), context);
  element('personal-louis-web-search').checked = true;
  const first = context.chargerProfilLouis('personal-louis');
  assert.equal(element('personal-louis-web-search').checked, false);
  context.connectedUser = { id: 'bob', role: 'aidant', isPremium: true };
  context.authenticatedViewRevision++;
  const second = context.chargerProfilLouis('personal-louis');
  pending[0].resolve({ consented: true, enabled: true, customInstructions: 'Préférences privées Alice' });
  await first;
  assert.equal(element('personal-louis-instructions').value, '');
  pending[1].resolve({ consented: true, enabled: true, language: 'fr', customInstructions: 'Préférences Bob' });
  await second;
  assert.equal(element('personal-louis-instructions').value, 'Préférences Bob');
  assert.equal(element('personal-louis-send').disabled, false);
  const save = context.enregistrerProfilLouis('personal-louis');
  await context.enregistrerProfilLouis('personal-louis');
  await context.chargerProfilLouis('personal-louis');
  assert.equal(pending.length, 3);
  context.connectedUser = { id: 'claire', role: 'aidant', isPremium: true };
  context.authenticatedViewRevision++;
  element('personal-louis-status').textContent = 'Nouveau compte';
  element('personal-louis-save').disabled = true;
  pending[2].resolve({ enabled: true });
  await save;
  assert.equal(element('personal-louis-status').textContent, 'Nouveau compte');
  assert.equal(element('personal-louis-save').disabled, true);
  assert.deepEqual(conversations, ['personal-louis']);
  const failed = context.chargerProfilLouis('personal-louis');
  pending[3].reject(new Error('Connexion impossible'));
  await failed;
  assert.equal(element('personal-louis-status').textContent, 'Connexion impossible');
  assert.equal(element('personal-louis-retry').hidden, false);
  assert.equal(element('personal-louis-send').disabled, true);
  const retry = context.chargerProfilLouis('personal-louis');
  assert.equal(element('personal-louis-retry').hidden, true);
  pending[4].resolve({ consented: true, enabled: true, customInstructions: '' });
  await retry;
  assert.equal(element('personal-louis-send').disabled, false);
});

function createContext(user = { id: 'senior-1', role: 'senior', isPremium: true }, preferences = {}) {
  const values = new Map(Object.entries(preferences));
  const toasts = [];
  const elements = new Map();
  const utterances = [];
  const recognitions = [];
  const requests = [];
  const timers = new Map();
  const screens = [];
  const paidButtons = new Set();
  const documentListeners = {};
  const windowListeners = {};
  const voiceListeners = {};
  const voices = [];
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
    prepend(...children) {
      children.forEach(child => { child.parentElement = this; });
      this.children.unshift(...children);
    }
    replaceChildren(...children) { this.children = []; this.textContent = ''; this.append(...children); }
    setAttribute(name) {
      if (name === 'data-louis-paid-action') paidButtons.add(this);
    }
    addEventListener(name, listener) { this.listeners[name] = listener; }
    focus() { this.focused = true; }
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
    authenticatedViewRevision: 0,
    shoppingListLoaded: false,
    shoppingListLoading: false,
    shoppingListRevision: 0,
    shoppingListServerRevision: 0,
    shoppingListSavedContent: '',
    activeSeniorProfileId: 'senior-1',
    messageDictation: null,
    taskDictation: null,
    wellbeingDictation: null,
    emergencyVoiceRecognition: null,
    emergencyAlertStarted: false,
    emergencyNumberSelected: null,
    emergencyCheckinId: null,
    emergencyConfirmationRevision: 0,
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key)
    },
    AbortController,
    document: {
      hidden: false,
      getElementById: element,
      createElement: () => new Element(),
      createTextNode: text => ({ textContent: text }),
      querySelectorAll: selector => selector === '[data-louis-auto-open]' ? inputs
        : selector === '[data-louis-welcome]' ? containers
        : selector === '[data-louis-paid-action]' ? [...paidButtons] : [],
      querySelector: selector => {
        const emergency = /^\[data-emergency-number="(112|15)"\]$/.exec(selector);
        if (emergency) return { click() {
          if (context.emergencyAlertStarted) return;
          context.emergencyConfirmationRevision++;
          context.emergencyNumberSelected = emergency[1];
          context.emergencyCheckinId = null;
          element('emergency-call-confirmation').hidden = false;
        } };
        return { id: `screen-${user.role}` };
      },
      addEventListener: (name, listener) => { documentListeners[name] = listener; }
    },
    makeTextElement: (_tag, text) => { const value = new Element(); value.textContent = text; return value; },
    formatDateTime: date => date,
    dateCheckinBienEtre: () => '2026-11-29',
    calendarEventLabel: event => `Rendez-vous : ${event.title}`,
    switchScreen: screen => screens.push(screen),
    showToast: (...args) => toasts.push(args),
    console: { error() {} },
    navigator: {
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() { stoppedTracks++; } }] }) },
      geolocation: { getCurrentPosition(resolve) { resolve({ coords: { latitude: 1, longitude: 1 } }); } }
    },
    window: {
      generationLiaisonTranslate: text => text,
      generationLiaisonTranslateError: (text, fallback) => text || fallback,
      generationLiaisonLocale: () => 'fr-FR',
      generationLiaisonFormatDate(date, options, locale) { return new Intl.DateTimeFormat(locale || this.generationLiaisonLocale(), options).format(date); },
      setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, at: clock + delay }); return id; },
      clearTimeout: id => timers.delete(id),
      addEventListener(name, listener) { (windowListeners[name] ||= []).push(listener); },
      speechSynthesis: {
        speak: utterance => utterances.push(utterance), cancel() {},
        getVoices: () => voices,
        addEventListener: (name, listener) => { voiceListeners[name] = listener; }
      },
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
      if (path === '/api/planning/calendar?start=2026-11-29&end=2026-11-30') return { events: [
        { title: 'Promenade', status: 'confirmed' },
        { title: 'Visite annulée', status: 'cancelled' },
        { title: 'Visite refusée', status: 'declined' }
      ] };
      return path === '/api/assistant/daily-journal' && options.method === 'POST'
        ? { entry: { id: '1', response: options.body.message } } : { entries: [] };
    }
  };
  vm.runInNewContext(`${helpers}
    ${todayHelper}
    configurerAccueilLouis();
    globalThis.launchLouis = ouvrirLouisAuDemarrage;
    globalThis.startWelcome = commencerAccueilLouis;
    globalThis.stopLouis = arreterLouisAvecConfirmation;
    globalThis.setPreference = reglerOuvertureLouis;
    globalThis.setSpeechRate = reglerDebitVoixLouis;
    globalThis.setSpeechVoice = reglerVoixLouis;
    globalThis.refreshPreference = actualiserReglageOuvertureLouis;
    globalThis.authorizeMicrophone = reglerMicroLouis;
    globalThis.authorizeAndTalk = autoriserEtParlerLouis;
    globalThis.resumeListening = reprendreEcouteLouis;
    globalThis.quoteFreeText = texteVocalLouis;
    globalThis.splitReading = decouperLectureLouis;
    globalThis.readingAgreement = accordLectureLouis;
    globalThis.saveResponse = enregistrerReponseLouis;
    globalThis.readMessages = lireMessagesLouis;
    globalThis.readToday = lireLouisAujourdhui;
    globalThis.proposePermissions = proposerAutorisationsAppareil;
    globalThis.preparePermissions = preparerAutorisationsAppareil;
    globalThis.finishPermissions = terminerAutorisationsAppareil;
    globalThis.testPermission = testerAutorisationAppareil;
    globalThis.checkPhoto = verifierPhotoAppareil;
    globalThis.askLouis = demanderConversationLouis;
    globalThis.reusePhrase = reprendrePhraseLouis;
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
  return { context, element, values, voices, voiceListeners, windowListeners, utterances, recognitions, requests, screens, tick, documentListeners, toasts,
    stoppedTracks: () => stoppedTracks };
}

test('Lia works in voice commands without accepting the former name or weakening reading consent', () => {
  const { context } = createContext();
  for (const phrase of ['Lia, peux-tu lire mon carnet ?', 'Lia, parle plus vite', 'Merci Lia', 'Fermer Lia']) {
    const expected = phrase.includes('lire') ? 'read-journal'
      : phrase.includes('vite') ? 'speed-up'
        : phrase.includes('Merci') ? 'thanks' : 'stop';
    assert.equal(context.comprendreCommandeLouis(phrase), expected);
  }
  assert.equal(context.comprendreCommandeLouis('Louis, parle plus vite'), '');
  assert.equal(context.comprendreCommandeLouis('Merci Louis'), '');
  assert.equal(context.comprendreCommandeLouis('Fermer Louis'), '');
  assert.equal(context.readingAgreement('oui Lia'), true);
  assert.equal(context.readingAgreement('non Lia'), false);
  assert.equal(context.readingAgreement('oui Louis'), false);
});

test('Lia understands weather, time, passport and games requests', () => {
  const { context } = createContext();
  assert.equal(context.comprendreCommandeLouis('Lia, quelle est la météo ?'), 'weather');
  assert.equal(context.comprendreCommandeLouis('Lia, quelle heure est-il ?'), 'time');
  assert.equal(context.comprendreCommandeLouis('Lia, ouvre mon passeport d’urgence'), 'passport');
  assert.equal(context.comprendreCommandeLouis('Lia, je voudrais jouer'), 'games');
  assert.equal(context.comprendreCommandeLouis('Lia, ne me donne pas la météo'), 'refuse');
  assert.equal(context.comprendreCommandeLouis('Au secours Lia'), 'emergency');
  assert.equal(context.comprendreCommandeLouis('Lia, quelle est ma prochaine visite ?'), 'next-visit');
  assert.equal(context.comprendreCommandeLouis('Lia, ouvre les réglages'), 'settings');
  assert.equal(context.comprendreCommandeLouis('Lis ma liste de courses'), 'shopping');
  assert.equal(context.comprendreCommandeLouis('Ajoute du lait à ma liste de courses'), 'shopping-add');
  assert.equal(context.comprendreCommandeLouis('Quelle est la recette du jour ?'), 'recipe');
  assert.equal(context.comprendreCommandeLouis('Lia, appelle les secours'), 'emergency-call');
  assert.equal(context.comprendreCommandeLouis('Lia, appelle le 15'), 'emergency-call');
  assert.equal(context.comprendreCommandeLouis('Lia, appelle le 112'), 'emergency-call');
  assert.equal(context.comprendreCommandeLouis('Lia, ne pas appeler les secours'), 'refuse');
});

test('Lia confirms a shopping addition only after the save succeeds', async () => {
  const { context, element, utterances } = createContext();
  const pending = [];
  Object.assign(context, {
    shoppingListLoaded: true, shoppingListRevision: 1, shoppingListServerRevision: 3,
    shoppingListSavedContent: 'Pain',
    planningRequest: (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject }))
  });
  const start = source.indexOf('    async function enregistrerListeCourses()');
  const end = source.indexOf('    async function chargerDestinatairesCourses()', start);
  vm.runInNewContext(source.slice(start, end), context);
  element('senior-shopping-content').value = 'Pain';
  element('senior-louis-command').value = 'Ajoute du lait à ma liste de courses';
  context.askLouis('senior-louis');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].url, '/api/shopping-list');
  assert.equal(pending[0].options.body.content, 'Pain\ndu lait');
  assert.equal(pending[0].options.body.expectedRevision, 3);
  assert.equal(element('senior-shopping-save').disabled, true);
  assert.equal(utterances.length, 0);
  pending[0].resolve({ saved: true, revision: 4 });
  await flush();
  assert.match(utterances.at(-1).text, /J’ai ajouté.*du lait/);
  assert.equal(context.shoppingListServerRevision, 4);
  assert.equal(element('senior-shopping-save').disabled, false);

  element('senior-louis-command').value = 'Ajoute des pommes à ma liste de courses';
  context.askLouis('senior-louis');
  pending[1].reject(new Error('Connexion interrompue'));
  await flush();
  assert.match(utterances.at(-1).text, /ne peux pas confirmer.*Vérifiez votre liste/);
  assert.match(element('senior-shopping-content').value, /des pommes/);
  assert.equal(element('senior-shopping-status').textContent, 'Connexion interrompue');
  assert.equal(pending.length, 2);

  element('senior-louis-command').value = 'Ajoute des poires à ma liste de courses';
  context.askLouis('senior-louis');
  pending[2].resolve({ revision: 5 });
  await flush();
  assert.match(utterances.at(-1).text, /ne peux pas confirmer/);
  assert.equal(context.shoppingListServerRevision, 4);
});

test('Lia does not duplicate a pending save or announce it after an account change', async () => {
  const { context, element, utterances } = createContext();
  let resolve;
  let count = 0;
  Object.assign(context, {
    shoppingListLoaded: true, shoppingListRevision: 1, shoppingListServerRevision: 1,
    shoppingListSavedContent: '', planningRequest: () => { count++; return new Promise(done => { resolve = done; }); }
  });
  const start = source.indexOf('    async function enregistrerListeCourses()');
  const end = source.indexOf('    async function chargerDestinatairesCourses()', start);
  vm.runInNewContext(source.slice(start, end), context);
  element('senior-louis-command').value = 'Ajoute du lait à ma liste de courses';
  context.askLouis('senior-louis');
  element('senior-louis-command').value = 'Ajoute du pain à ma liste de courses';
  context.askLouis('senior-louis');
  assert.equal(count, 1);
  assert.equal(element('senior-shopping-content').value, 'du lait');
  const before = utterances.length;
  context.connectedUser = { id: 'other', role: 'senior', isPremium: true };
  context.authenticatedViewRevision++;
  element('senior-shopping-status').textContent = 'Autre compte';
  resolve({ saved: true, revision: 2 });
  await flush();
  assert.equal(utterances.length, before);
  assert.equal(element('senior-shopping-status').textContent, 'Autre compte');
  assert.equal(context.shoppingListServerRevision, 1);
});

test('Lia loads an unopened shopping list before reading or adding', async () => {
  for (const command of ['Lis ma liste de courses', 'Ajoute du lait à ma liste de courses']) {
    const { context, element, utterances } = createContext();
    const pending = [];
    context.planningRequest = (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject }));
    const start = source.indexOf('    async function chargerListeCourses()');
    const end = source.indexOf('    async function chargerDestinatairesCourses()', start);
    vm.runInNewContext(source.slice(start, end), context);
    element('senior-louis-command').value = command;
    context.askLouis('senior-louis');
    assert.equal(pending.length, 1);
    assert.equal(pending[0].url, '/api/shopping-list');
    assert.equal(utterances.length, 0);
    pending[0].resolve({ content: 'Pain', revision: 3 });
    await flush();
    if (command.startsWith('Lis')) {
      assert.equal(pending.length, 1);
      assert.match(utterances.at(-1).text, /Pain/);
    } else {
      assert.equal(pending.length, 2);
      assert.equal(pending[1].options.body.content, 'Pain\ndu lait');
      assert.equal(pending[1].options.body.expectedRevision, 3);
      pending[1].resolve({ saved: true, revision: 4 });
      await flush();
      assert.match(utterances.at(-1).text, /J’ai ajouté.*du lait/);
    }
  }
});

test('a spoken shopping request at the greeting is not saved as a wellbeing answer', async () => {
  for (const command of ['Lis ma liste de courses', 'Ajoute du lait à ma liste de courses']) {
    const { context, utterances, recognitions } = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    const requests = [];
    context.planningRequest = async (url, options = {}) => {
      requests.push({ url, options });
      return options.method === 'PUT' ? { saved: true, revision: 2 } : { content: 'Pain', revision: 1 };
    };
    const start = source.indexOf('    async function chargerListeCourses()');
    const end = source.indexOf('    async function chargerDestinatairesCourses()', start);
    vm.runInNewContext(source.slice(start, end), context);
    context.startWelcome();
    utterances[0].onend();
    recognitions[0].respond(command);
    await flush();
    assert.ok(requests.length >= 1);
    assert.ok(requests.every(request => request.url === '/api/shopping-list'));
    assert.match(utterances.at(-1).text, command.startsWith('Lis') ? /Pain/ : /J’ai ajouté.*du lait/);
  }
});

test('Lia never treats a failed or stopped shopping load as an empty list or a saved addition', async () => {
  for (const outcome of ['failed', 'stopped', 'account', 'invalid']) {
    const { context, element, utterances } = createContext();
    const pending = [];
    context.planningRequest = (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject }));
    const start = source.indexOf('    async function chargerListeCourses()');
    const end = source.indexOf('    async function chargerDestinatairesCourses()', start);
    vm.runInNewContext(source.slice(start, end), context);
    element('senior-louis-command').value = 'Ajoute du lait à ma liste de courses';
    context.askLouis('senior-louis');
    if (outcome === 'stopped') context.stopLouis();
    if (outcome === 'account') {
      context.connectedUser = { id: 'other', role: 'senior', isPremium: true };
      context.authenticatedViewRevision++;
      element('senior-shopping-status').textContent = 'Autre compte';
      element('senior-shopping-save').disabled = true;
    }
    const before = utterances.length;
    if (outcome === 'failed') pending[0].reject(new Error('Connexion interrompue'));
    else if (outcome === 'invalid') pending[0].resolve({ content: 'Pain' });
    else pending[0].resolve({ content: 'Pain', revision: 3 });
    await flush();
    assert.equal(pending.length, 1);
    if (outcome === 'failed' || outcome === 'invalid') {
      assert.match(utterances.at(-1).text, /pas pu charger/);
      assert.doesNotMatch(utterances.at(-1).text, /vide|ajouté/);
    } else {
      assert.equal(utterances.length, before);
    }
    if (outcome === 'account') {
      assert.equal(element('senior-shopping-status').textContent, 'Autre compte');
      assert.equal(element('senior-shopping-save').disabled, true);
      assert.equal(element('senior-shopping-content').value, '');
    }
  }
});

test('Lia preserves an unloaded draft and does not duplicate an in-flight load', async () => {
  const { context, element, utterances } = createContext();
  const pending = [];
  context.planningRequest = (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject }));
  const start = source.indexOf('    async function chargerListeCourses()');
  const end = source.indexOf('    async function chargerDestinatairesCourses()', start);
  vm.runInNewContext(source.slice(start, end), context);
  element('senior-shopping-content').value = 'Brouillon privé';
  element('senior-louis-command').value = 'Lis ma liste de courses';
  context.askLouis('senior-louis');
  assert.equal(pending.length, 0);
  assert.equal(element('senior-shopping-content').value, 'Brouillon privé');
  assert.match(utterances.at(-1).text, /brouillon est conservé/);
  element('senior-shopping-content').value = '';
  context.askLouis('senior-louis');
  context.askLouis('senior-louis');
  assert.equal(pending.length, 1);
  assert.match(utterances.at(-1).text, /déjà en cours/);
  pending[0].resolve({ content: 'Pain', revision: 2 });
  await flush();
  assert.equal(pending.length, 1);
});

test('Lia calls emergency services only after two explicit confirmations', () => {
  const run = () => {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    const calls = [];
    view.context.confirmerAppelUrgence = method => calls.push(method);
    view.element('senior-louis-welcome-response').value = 'Bien.';
    return { view, calls };
  };
  const drive = async answers => {
    const { view, calls } = run();
    await view.context.saveResponse('senior-louis');
    view.utterances[0].onend();
    view.recognitions[0].respond('non');
    view.utterances[1].onend();
    view.recognitions[1].respond('non');
    view.utterances[2].onend();
    let n = 2;
    for (const answer of answers) {
      view.recognitions[n].respond(answer);
      view.utterances[n + 1].onend();
      n++;
    }
    return { view, calls, n };
  };
  return (async () => {
    let r = await drive(['appelle les secours', 'oui', 'je confirme l’appel d’urgence']);
    assert.deepEqual(r.calls, ['voice']);
    r = await drive(['appelle les secours', 'oui', 'oui']);
    assert.deepEqual(r.calls, []);
    r = await drive(['appelle les secours', 'non']);
    assert.deepEqual(r.calls, []);
    r = await drive(['appelle les secours', 'oui', 'non']);
    assert.deepEqual(r.calls, []);
  })();
});

test('emergency requests interrupt greeting and reading questions without granting consent or calling automatically', async () => {
  for (const stage of ['wellbeing', 'reading', 'agenda-reading', 'recipe-reading']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    const calls = [];
    view.context.confirmerAppelUrgence = method => calls.push(method);
    view.context.startWelcome();
    vm.runInNewContext(`ecouterAccueilLouis(louisAccueil, '${stage}')`, view.context);
    view.recognitions[0].respond('Lia, appelle les secours');
    assert.equal(view.requests.length, 0);
    assert.deepEqual(calls, []);
    assert.match(view.utterances.at(-1).text, /Voulez-vous que j’appelle le 112/);
    view.utterances.at(-1).onend();
    view.recognitions.at(-1).respond('oui');
    assert.deepEqual(calls, []);
    assert.match(view.utterances.at(-1).text, /Deuxième vérification/);
    assert.match(view.utterances.at(-1).text, /essaiera de prévenir/);
    view.utterances.at(-1).onend();
    view.recognitions.at(-1).respond('je confirme l’appel d’urgence');
    assert.deepEqual(calls, ['voice']);
    assert.match(view.utterances.at(-1).text, /Je ne peux pas confirmer l’appel ni la réception des alertes/);
    assert.equal(view.requests.length, 0);
  }
});

test('a refused emergency request at the greeting is not saved or executed', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  const calls = [];
  view.context.confirmerAppelUrgence = method => calls.push(method);
  view.context.startWelcome();
  view.utterances[0].onend();
  view.recognitions[0].respond('Lia, ne pas appeler les secours');
  assert.equal(view.requests.length, 0);
  assert.deepEqual(calls, []);
  assert.match(view.utterances.at(-1).text, /Rien n’a été ouvert ni envoyé/);
});

test('spoken emergency numbers are distinguished without automatically calling', () => {
  for (const number of ['15', '112']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    const calls = [];
    view.context.confirmerAppelUrgence = method => calls.push(method);
    view.context.startWelcome();
    view.utterances[0].onend();
    view.recognitions[0].respond(`Lia, appelle le ${number}`);
    assert.equal(view.requests.length, 0);
    assert.deepEqual(calls, []);
    assert.match(view.utterances.at(-1).text, new RegExp(`Voulez-vous que j’appelle le ${number}`));
  }
});

test('emergency voice confirmation rejects a busy, missing or changed emergency selection', () => {
  for (const change of ['busy-before-selection', 'missing', 'number', 'same-number-reselected', 'closed', 'checkin', 'busy-after-selection']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    const calls = [];
    view.context.confirmerAppelUrgence = method => calls.push(method);
    view.context.startWelcome();
    view.utterances[0].onend();
    view.recognitions[0].respond('appelle le 112');
    view.utterances.at(-1).onend();
    if (change === 'busy-before-selection') {
      view.context.emergencyNumberSelected = '15';
      view.context.emergencyAlertStarted = true;
    }
    if (change === 'missing') view.context.document.querySelector = () => null;
    view.recognitions.at(-1).respond('oui');
    if (change !== 'busy-before-selection' && change !== 'missing') {
      assert.match(view.utterances.at(-1).text, /Deuxième vérification/);
      if (change === 'number') view.context.emergencyNumberSelected = '15';
      if (change === 'same-number-reselected') view.context.emergencyConfirmationRevision++;
      if (change === 'closed') view.element('emergency-call-confirmation').hidden = true;
      if (change === 'checkin') view.context.emergencyCheckinId = 'new-checkin';
      if (change === 'busy-after-selection') view.context.emergencyAlertStarted = true;
      view.utterances.at(-1).onend();
      view.recognitions.at(-1).respond('je confirme l’appel d’urgence');
    }
    assert.deepEqual(calls, [], change);
    assert.match(view.utterances.at(-1).text, /ne peux pas confirmer cette demande/, change);
    assert.match(view.utterances.at(-1).text, /appelez directement le 112/, change);
    if (change === 'number' || change === 'busy-before-selection') assert.equal(view.context.emergencyNumberSelected, '15');
  }
});

test('typed emergency confirmations remain bound to the selected emergency action', () => {
  const view = createContext();
  const calls = [];
  view.context.confirmerAppelUrgence = method => calls.push(method);
  for (const text of ['appelle le 112', 'oui', 'je confirme l’appel d’urgence']) {
    view.element('senior-louis-command').value = text;
    view.context.askLouis('senior-louis');
  }
  assert.deepEqual(calls, ['voice']);
});

test('the emergency number buttons invalidate a pending Lia confirmation', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  const calls = [];
  view.context.confirmerAppelUrgence = method => calls.push(method);
  view.context.afficherArretConfirmationVocaleUrgence = () => {};
  const buttons = ['112', '15'].map(number => ({
    dataset: { emergencyNumber: number }, listeners: {},
    addEventListener(type, handler) { this.listeners[type] = handler; },
    click() { this.listeners.click(); }
  }));
  view.context.document.querySelectorAll = selector => selector === '[data-emergency-number]' ? buttons : [];
  view.context.document.querySelector = selector => buttons.find(button => selector === `[data-emergency-number="${button.dataset.emergencyNumber}"]`) || null;
  const cancelStart = source.indexOf('    function annulerConfirmationVocaleUrgence()');
  const cancelEnd = source.indexOf('    function interrompreConfirmationVocaleUrgence()', cancelStart);
  const buttonsStart = source.indexOf("    document.querySelectorAll('[data-emergency-number]').forEach");
  const buttonsEnd = source.indexOf('    async function confirmerAppelUrgence(', buttonsStart);
  vm.runInNewContext(source.slice(cancelStart, cancelEnd) + source.slice(buttonsStart, buttonsEnd), view.context);
  view.context.startWelcome();
  view.utterances[0].onend();
  view.recognitions[0].respond('appelle le 112');
  view.utterances.at(-1).onend();
  view.recognitions.at(-1).respond('oui');
  assert.equal(view.context.emergencyNumberSelected, '112');
  assert.equal(view.element('emergency-call-details').open, true);
  buttons[1].click();
  view.utterances.at(-1).onend();
  view.recognitions.at(-1).respond('je confirme l’appel d’urgence');
  assert.deepEqual(calls, []);
  assert.equal(view.context.emergencyNumberSelected, '15');
  assert.equal(view.element('emergency-call-confirmation').hidden, false);
  assert.match(view.utterances.at(-1).text, /ne peux pas confirmer cette demande/);
});

test('explicit emergency requests take priority over other commands without treating a refusal as consent', () => {
  const { context } = createContext();
  for (const phrase of [
    'Lia, appelle les secours et lis mes messages',
    'Je ne vais pas bien, appelle le 15',
    'Je ne peux pas respirer, appelle les secours',
    'Je n’arrive pas à respirer, appelle le 112',
    'Ça ne va pas, au secours, ouvre mes contacts'
  ]) {
    assert.equal(context.comprendreCommandeLouis(phrase), phrase.includes('au secours') ? 'emergency' : 'emergency-call');
  }
  for (const phrase of [
    'Ne lis pas mes messages et ne pas appeler les secours',
    'Je ne vais pas bien, ne pas appeler les secours',
    'Je ne peux pas respirer, ne pas appeler les secours',
    'Je ne vais pas bien, ne dis pas au secours'
  ]) {
    assert.equal(context.comprendreCommandeLouis(phrase), 'refuse');
  }
  assert.equal(context.comprendreCommandeLouis('Je ne vais pas bien, lis mes messages'), 'refuse');
});

test('a compound emergency request does not read messages or call without confirmation', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  const calls = [];
  view.context.confirmerAppelUrgence = method => calls.push(method);
  view.context.startWelcome();
  vm.runInNewContext("ecouterAccueilLouis(louisAccueil, 'reading')", view.context);
  view.recognitions[0].respond('Je ne vais pas bien, appelle le 112 et lis mes 15 messages');
  assert.equal(view.requests.length, 0);
  assert.deepEqual(calls, []);
  assert.match(view.utterances.at(-1).text, /Voulez-vous que j’appelle le 112/);
});

test('a spoken call for help during a reading question is not mistaken for reading consent', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.startWelcome();
  vm.runInNewContext("ecouterAccueilLouis(louisAccueil, 'reading')", view.context);
  view.recognitions[0].respond('Au secours Lia');
  assert.equal(view.requests.length, 0);
  assert.equal(view.element('emergency-call-details').open, true);
  assert.match(view.utterances.at(-1).text, /danger immédiat/);
  assert.match(view.utterances.at(-1).text, /Je n’appelle personne/);
});

test('other explicit spoken commands at the greeting are not saved as wellbeing answers', () => {
  for (const command of ['Quelle est la météo ?', 'Quelle heure est-il ?', 'Quelle est la recette du jour ?', 'Ouvre les réglages']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.startWelcome();
    view.utterances[0].onend();
    view.recognitions[0].respond(command);
    assert.equal(view.requests.length, 0, command);
    assert.equal(view.element('senior-louis-welcome-response').value, '', command);
  }
});

test('stopping Lia or changing session prevents a pending daily reading', async () => {
  const view = createContext();
  const pending = [];
  view.context.planningRequest = () => new Promise(resolve => pending.push(resolve));
  const first = view.context.readToday('senior-louis');
  view.context.stopLouis();
  pending[0]({ text: 'Rendez-vous privé' });
  await first;
  assert.equal(view.utterances.length, 0);
  assert.equal(view.element('senior-louis-status').textContent, 'Lecture annulée.');
  assert.equal(view.element('senior-louis-messages').children.length, 0);
  const second = view.context.readToday('senior-louis');
  view.context.authenticatedViewRevision++;
  view.context.connectedUser = { id: 'other', role: 'senior', isPremium: true };
  pending[1]({ text: 'Autre rendez-vous privé' });
  await second;
  assert.equal(view.utterances.length, 0);
  assert.equal(view.element('senior-louis-messages').children.length, 0);
});

test('a late daily reading is not shown or spoken after the caregiver changes senior', async () => {
  const view = createContext({ id: 'alice', role: 'aidant', isPremium: true });
  let resolve;
  view.context.planningRequest = () => new Promise(done => { resolve = done; });
  const reading = view.context.readToday('personal-louis');
  view.context.activeSeniorProfileId = 'senior-2';
  resolve({ text: 'Rendez-vous privé de la première personne' });
  await reading;
  assert.equal(view.utterances.length, 0);
  assert.equal(view.element('personal-louis-messages').children.length, 0);
});

test('daily preview is local, is cleared on hiding and ignores stale senior responses', async () => {
  const view = createContext({ id: 'alice', role: 'aidant', isPremium: true });
  const pending = [];
  view.context.planningRequest = (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject }));
  const start = source.indexOf('    function effacerApercuLouis()');
  const end = source.indexOf('    async function lireLouisAujourdhui(prefix)', start);
  vm.runInNewContext(`${source.slice(start, end)}\n globalThis.previewToday = apercuLouisAujourdhui;`, view.context);
  const first = view.context.previewToday('personal-louis');
  assert.match(pending[0].url, /^\/api\/assistant\/context\/today/);
  assert.equal(pending[0].options, undefined);
  view.context.activeSeniorProfileId = 'senior-2';
  pending[0].resolve({ text: 'Ancien profil privé' });
  await first;
  assert.notEqual(view.element('personal-louis-today-preview').textContent, 'Ancien profil privé');
  const second = view.context.previewToday('personal-louis');
  view.element('personal-louis-share-today').checked = true;
  pending[1].resolve({ text: 'Résumé à vérifier' });
  await second;
  assert.equal(view.element('personal-louis-today-preview').textContent, 'Résumé à vérifier');
  assert.equal(view.element('personal-louis-share-today').checked, true);
  const third = view.context.previewToday('personal-louis');
  view.context.document.hidden = true;
  view.documentListeners.visibilitychange();
  pending[2].resolve({ text: 'Réponse tardive' });
  await third;
  assert.equal(view.element('personal-louis-today-preview').textContent, '');
  view.context.document.hidden = false;
  const fourth = view.context.previewToday('personal-louis');
  pending[3].reject(new Error('Connexion impossible'));
  await fourth;
  assert.equal(view.element('personal-louis-today-preview').textContent, 'Connexion impossible');
  const fifth = view.context.previewToday('personal-louis');
  view.context.connectedUser = { id: 'bob', role: 'aidant', isPremium: true };
  view.context.authenticatedViewRevision++;
  view.context.effacerApercuLouis();
  pending[4].resolve({ text: 'Compte précédent' });
  await fifth;
  assert.equal(view.element('personal-louis-today-preview').textContent, '');
});

test('hiding a daily preview cancels a pending result without changing sharing consent', async () => {
  for (const prefix of ['senior-louis', 'personal-louis', 'staff-louis']) {
    assert.match(source, new RegExp(`id="${prefix}-hide-preview" hidden`));
    const view = createContext();
    let resolve;
    view.context.planningRequest = () => new Promise(done => { resolve = done; });
    const start = source.indexOf('    function effacerApercuLouis()');
    const end = source.indexOf('    async function lireLouisAujourdhui(prefix)', start);
    const binding = "if (hidePreview) hidePreview.addEventListener('click', effacerApercuLouis);";
    assert.ok(source.includes(binding));
    view.context.hidePreview = view.element(`${prefix}-hide-preview`);
    vm.runInNewContext(`${source.slice(start, end)}\n${binding}`, view.context);
    const consent = view.element(`${prefix}-share-today`);
    consent.checked = true;
    const request = view.context.apercuLouisAujourdhui(prefix);
    assert.equal(view.context.hidePreview.hidden, false);
    view.context.hidePreview.listeners.click();
    assert.equal(view.context.hidePreview.hidden, true);
    assert.equal(view.element(`${prefix}-today-preview`).textContent, '');
    resolve({ text: 'Résumé privé' });
    await request;
    assert.equal(view.element(`${prefix}-today-preview`).textContent, '');
    assert.equal(consent.checked, true);
  }
});

test('closing Lia options clears the preview and discards a pending response', async () => {
  for (const id of ['senior-assistant-details', 'senior-louis-options', 'personal-louis-details', 'staff-louis-details',
    'senior-louis-sharing-options', 'personal-louis-sharing-options', 'staff-louis-sharing-options']) {
    const view = createContext();
    let resolve;
    view.context.planningRequest = () => new Promise(done => { resolve = done; });
    const details = view.element(id);
    const request = view.context.apercuLouisAujourdhui('senior-louis');
    details.open = true;
    details.listeners.toggle();
    assert.equal(view.element('senior-louis-today-preview').textContent, 'Chargement…');
    details.open = false;
    details.listeners.toggle();
    assert.equal(view.element('senior-louis-today-preview').textContent, '');
    assert.equal(view.element('senior-louis-hide-preview').hidden, true);
    resolve({ text: 'Données privées' });
    await request;
    assert.equal(view.element('senior-louis-today-preview').textContent, '');
  }
});

test('Lia waits exactly five seconds after opening each supported Premium account', () => {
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
    assert.equal(view.utterances[0].text, 'Bonjour. Je suis Lia. Pour parler avec moi, utilisez le bouton Autoriser le micro et parler.');
    assert.equal(view.utterances[0].lang, 'fr-FR');
    assert.equal(view.recognitions.length, 0);
    assert.deepEqual(view.screens, [], 'Automatic Lia must not navigate away from the current page');
    assert.equal(view.element('louis-automatic-panel').hidden, false);
    const prefix = role === 'senior' ? 'senior-louis' : role === 'staff' ? 'staff-louis' : 'personal-louis';
    const written = view.element(`${prefix}-written-controls`);
    assert.equal(written.open, false);
    assert.equal(view.element(`${prefix}-welcome-response`).parentElement, written);
    assert.equal(view.element(`${prefix}-command`).parentElement, written);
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

test('slow speeds are available and existing preferences remain effective', () => {
  for (const rate of ['0.8', '0.9', '1.15']) {
    const view = createContext(undefined, { 'generation-liaison-louis-speech-rate-senior-1': rate });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    assert.equal(view.utterances[0].rate, Number(rate));
    view.context.refreshPreference(view.context.connectedUser);
    assert.equal(view.element('louis-speech-rate').value, rate);
  }
});

test('voice choice lists device voices, persists per account and is used by Lia and the sound test', async () => {
  const view = createContext();
  const voice = { voiceURI: 'device-1', name: 'Jean', lang: 'fr-FR' };
  const another = { voiceURI: 'device-2', name: 'Alex', lang: 'en-US' };
  view.voices.push(voice, another);
  view.context.refreshPreference(view.context.connectedUser);
  const select = view.element('louis-speech-voice');
  assert.deepEqual(select.children.map(option => option.textContent), [
    'Voix par défaut de l’appareil', 'Jean (fr-FR)', 'Alex (en-US)'
  ]);
  const selected = select.children[1].value;
  view.context.setSpeechVoice(selected);
  assert.equal(view.values.get('generation-liaison-louis-speech-voice-senior-1'), selected);
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  assert.equal(view.utterances.at(-1).voice, voice);
  await view.context.testPermission('son');
  assert.equal(view.utterances.at(-1).voice, voice);
  view.context.planningRequest = async () => ({ text: 'Bonjour 🌷' });
  await view.context.readToday('senior-louis');
  assert.equal(view.utterances.at(-1).voice, voice);
  view.context.connectedUser = { id: 'other', role: 'aidant', isPremium: true };
  view.context.refreshPreference(view.context.connectedUser);
  assert.equal(select.value, '');
  await view.context.testPermission('son');
  assert.equal(view.utterances.at(-1).voice, undefined);
  view.context.connectedUser = { id: 'senior-1', role: 'senior', isPremium: true };
  view.context.refreshPreference(view.context.connectedUser);
  assert.equal(select.value, selected);
  view.context.setSpeechVoice('');
  assert.equal(view.values.has('generation-liaison-louis-speech-voice-senior-1'), false);
});

test('late or missing voices retain the selection and use the device default until it returns', async () => {
  const voice = { voiceURI: 'device-1', name: 'Jean', lang: 'fr-FR' };
  const selected = JSON.stringify([voice.voiceURI, voice.name, voice.lang]);
  const key = 'generation-liaison-louis-speech-voice-senior-1';
  const view = createContext(undefined, { [key]: selected });
  view.context.refreshPreference(view.context.connectedUser);
  assert.equal(view.element('louis-speech-voice').disabled, false);
  await view.context.testPermission('son');
  assert.equal(view.utterances.at(-1).voice, undefined);
  assert.equal(view.values.get(key), selected);
  view.voices.push({ voiceURI: 'other', name: 'Autre', lang: 'fr-FR' });
  view.voiceListeners.voiceschanged();
  assert.match(view.element('louis-speech-voice-status').textContent, /indisponible/);
  assert.equal(view.element('louis-speech-voice').value, selected);
  view.voices.push(voice);
  view.voiceListeners.voiceschanged();
  assert.equal(view.element('louis-speech-voice-status').textContent, '');
  assert.equal(view.element('louis-speech-voice').value, selected);
  await view.context.testPermission('son');
  assert.equal(view.utterances.at(-1).voice, voice);
});

test('voices matching the app language appear first without changing the saved choice', () => {
  const view = createContext();
  const voices = [
    { voiceURI: 'en', name: 'English', lang: 'en-US' },
    { voiceURI: 'fr-ca', name: 'Canada', lang: 'fr-CA' },
    { voiceURI: 'fr-fr', name: 'France', lang: 'fr-FR' },
    { voiceURI: 'de', name: 'Deutsch', lang: 'de-DE' }
  ];
  view.voices.push(...voices);
  view.context.refreshPreference(view.context.connectedUser);
  const select = view.element('louis-speech-voice');
  assert.deepEqual(select.children.slice(1).map(option => option.textContent),
    ['France (fr-FR)', 'Canada (fr-CA)', 'English (en-US)', 'Deutsch (de-DE)']);
  const selected = select.children[2].value;
  view.context.setSpeechVoice(selected);
  view.context.window.generationLiaisonLocale = () => 'en-US';
  view.windowListeners.generationliaisonlanguagechange.forEach(listener => listener());
  assert.deepEqual(select.children.slice(1).map(option => option.textContent),
    ['English (en-US)', 'Canada (fr-CA)', 'France (fr-FR)', 'Deutsch (de-DE)']);
  assert.equal(select.value, selected);
});

test('the default voice remains selectable when voice enumeration is unavailable', async () => {
  const key = 'generation-liaison-louis-speech-voice-senior-1';
  const view = createContext(undefined, { [key]: 'unavailable-voice' });
  delete view.context.window.speechSynthesis.getVoices;
  view.context.refreshPreference(view.context.connectedUser);
  assert.equal(view.element('louis-speech-voice').disabled, false);
  assert.match(view.element('louis-speech-voice-status').textContent, /indisponibles/);
  view.context.setSpeechVoice('');
  assert.equal(view.values.has(key), false);
  await view.context.testPermission('son');
  assert.equal(view.utterances.at(-1).voice, undefined);
});

test('invalid voice choices and free accounts cannot overwrite saved voice preferences', () => {
  const voice = { voiceURI: 'device-1', name: 'Jean', lang: 'fr-FR' };
  const selected = JSON.stringify([voice.voiceURI, voice.name, voice.lang]);
  const key = 'generation-liaison-louis-speech-voice-senior-1';
  const view = createContext(undefined, { [key]: selected });
  view.voices.push(voice);
  view.context.setSpeechVoice('not an available voice');
  assert.equal(view.values.get(key), selected);
  assert.match(view.element('louis-permission-status').textContent, /pas disponible/);
  view.context.connectedUser.isPremium = false;
  view.context.setSpeechVoice('');
  assert.equal(view.values.get(key), selected);
  assert.match(view.element('louis-permission-status').textContent, /version payante/);
});

test('changing voice during a long reading takes effect on the next segment without restarting it', async () => {
  const view = createContext();
  const voice = { voiceURI: 'device-1', name: 'Jean', lang: 'fr-FR' };
  view.voices.push(voice);
  view.context.planningRequest = async path => path === '/api/messages/inbox'
    ? { messages: [{ senderName: 'Famille', body: 'bonjour '.repeat(100) }] } : { notifications: [] };
  await view.context.readMessages('senior-louis');
  const first = view.utterances[0];
  view.context.setSpeechVoice(JSON.stringify([voice.voiceURI, voice.name, voice.lang]));
  assert.equal(view.utterances.length, 1);
  assert.equal(first.voice, undefined);
  first.onend();
  assert.equal(view.utterances[1].voice, voice);
});

test('voice sample reports completion only when playback ends, and reports errors and timeouts', async () => {
  const view = createContext();
  await view.context.testPermission('son');
  assert.match(view.element('louis-permission-status').textContent, /en cours/);
  view.utterances.at(-1).onend();
  assert.match(view.element('louis-permission-status').textContent, /est terminé/);
  await view.context.testPermission('son');
  view.utterances.at(-1).onerror({ error: 'audio-busy' });
  assert.match(view.element('louis-permission-status').textContent, /son est bloqué/);
  await view.context.testPermission('son');
  const timedOut = view.utterances.at(-1);
  view.tick(15000);
  assert.match(view.element('louis-permission-status').textContent, /n’a pas terminé/);
  timedOut.onend();
  assert.match(view.element('louis-permission-status').textContent, /n’a pas terminé/);
});

test('stopped and superseded voice samples cannot report a later success', async () => {
  const view = createContext();
  await view.context.testPermission('son');
  const first = view.utterances.at(-1);
  await view.context.testPermission('son');
  const second = view.utterances.at(-1);
  first.onend();
  assert.match(view.element('louis-permission-status').textContent, /en cours/);
  view.context.stopLouis();
  assert.match(view.element('louis-permission-status').textContent, /interrompu/);
  second.onend();
  view.tick(15000);
  assert.match(view.element('louis-permission-status').textContent, /interrompu/);
});

test('voice sample waits for Lia microphone stop confirmation and needs an explicit retry', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  recognition.abort = () => { recognition.aborted = true; };
  await view.context.testPermission('son');
  assert.equal(recognition.aborted, true);
  assert.equal(view.utterances.length, 1);
  assert.match(view.element('louis-permission-status').textContent, /Attendez l’arrêt du microphone/);
  assert.equal(view.context.startWelcome(), false);
  view.tick(10000);
  await view.context.testPermission('son');
  assert.equal(view.utterances.length, 1, 'a stop timeout must not be mistaken for microphone confirmation');
  recognition.onend();
  assert.equal(view.utterances.length, 1);
  assert.match(view.element('louis-permission-status').textContent, /microphone est arrêté.*tester la voix/);
  await view.context.testPermission('son');
  assert.equal(view.utterances.length, 2);
  assert.equal(view.utterances[1].text, 'Bonjour. Je suis Lia.');
});

test('a late microphone stop does not overwrite a newer status or a different account', async () => {
  for (const change of ['status', 'account', 'dictation']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    view.utterances[0].onend();
    const recognition = view.recognitions[0];
    recognition.abort = () => {};
    await view.context.testPermission('son');
    if (change === 'status') view.element('louis-permission-status').textContent = 'Autre action';
    if (change === 'account') view.context.connectedUser = { id: 'other', role: 'senior', isPremium: true };
    if (change === 'dictation') view.context.messageDictation = {};
    const status = view.element('louis-permission-status').textContent;
    recognition.onend();
    assert.equal(view.element('louis-permission-status').textContent, status, change);
    assert.equal(view.utterances.length, 1, change);
  }
});

test('microphone stop confirmation remains actionable after changing language', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  recognition.abort = () => {};
  await view.context.testPermission('son');
  const waiting = view.element('louis-permission-status').textContent;
  view.context.window.generationLiaisonTranslate = text => ({
    [waiting]: 'Wait for the microphone.',
    'Le microphone est arrêté. Vous pouvez tester la voix.': 'The microphone has stopped. You can test the voice.'
  })[text] || text;
  view.element('louis-permission-status').textContent = 'Wait for the microphone.';
  recognition.onend();
  assert.equal(view.element('louis-permission-status').textContent, 'The microphone has stopped. You can test the voice.');
  assert.equal(view.utterances.length, 1);
});

test('voice sample does not start during other dictation or emergency voice confirmation', async () => {
  for (const active of ['messageDictation', 'taskDictation', 'wellbeingDictation', 'emergencyVoiceRecognition']) {
    const view = createContext();
    view.context[active] = {};
    await view.context.testPermission('son');
    assert.equal(view.utterances.length, 0, active);
    assert.match(view.element('louis-permission-status').textContent,
      active === 'emergencyVoiceRecognition' ? /confirmation vocale d’urgence/ : /Arrêtez la dictée/);
  }
});

test('changing speech speed applies to the next phrase without interrupting listening or granting reading consent', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  view.context.setSpeechRate('1.3');
  assert.equal(recognition.aborted, undefined);
  assert.equal(view.utterances[0].rate, 1);
  recognition.respond('Bien, merci.');
  await flush();
  assert.equal(view.utterances[1].rate, 1.3);
  assert.equal(view.requests[0].options.body.message, 'Bien, merci.');
  assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
});

test('spoken speed requests adjust the saved speed and repeat the wellbeing question without saving an answer', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  const question = view.utterances[0].text;
  view.utterances[0].onend();
  view.recognitions[0].respond('Lia, peux-tu parler plus vite ?');
  assert.equal(view.values.get('generation-liaison-louis-speech-rate-senior-1'), '1.15');
  assert.equal(view.utterances.at(-1).rate, 1.15);
  assert.match(view.utterances.at(-1).text, /parler plus vite/);
  view.utterances.at(-1).onend();
  assert.equal(view.utterances.at(-1).text, question);
  view.utterances.at(-1).onend();
  view.recognitions.at(-1).respond('plus vite');
  assert.equal(view.utterances.at(-1).rate, 1.3);
  view.utterances.at(-1).onend();
  view.utterances.at(-1).onend();
  view.recognitions.at(-1).respond('plus vite');
  assert.match(view.utterances.at(-1).text, /vitesse maximale/);
  assert.equal(view.requests.length, 0);
  assert.equal(view.element('senior-louis-welcome-response').value, '');
});

test('natural feedback about speech speed adjusts Lia rather than saving a wellbeing response', () => {
  for (const [phrase, rate] of [
    ['Tu parles trop vite.', '0.9'], ['Vous parlez trop rapidement.', '0.9'],
    ['Lia, c’est trop rapide.', '0.9'], ['You speak too fast.', '0.9'],
    ['Tu parles trop lentement.', '1.15'], ['Tu es trop lent, Lia.', '1.15'],
    ['C’est trop lent.', '1.15'], ['You are too slow.', '1.15']
  ]) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    const question = view.utterances[0].text;
    view.utterances[0].onend();
    view.recognitions[0].respond(phrase);
    assert.equal(view.values.get('generation-liaison-louis-speech-rate-senior-1'), rate, phrase);
    assert.equal(view.requests.length, 0, phrase);
    view.utterances.at(-1).onend();
    assert.equal(view.utterances.at(-1).text, question, phrase);
  }
});

test('speed requests during reading consent keep the question pending and never authorize a reading', async () => {
  for (const phrase of ['Parle plus lentement.', 'Parlez moins vite, s’il vous plaît.', 'Speak more slowly please', 'Tu parles trop vite.']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.element('senior-louis-welcome-response').value = 'Bien.';
    await view.context.saveResponse('senior-louis');
    const question = view.utterances.at(-1).text;
    if (phrase !== 'Parle plus lentement.') {
      view.element('senior-louis-command').value = phrase;
      view.context.askLouis('senior-louis');
    } else {
      view.utterances.at(-1).onend();
      view.recognitions.at(-1).respond(phrase);
    }
    assert.equal(view.values.get('generation-liaison-louis-speech-rate-senior-1'), '0.9');
    assert.equal(view.utterances.at(-1).rate, 0.9);
    assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
    view.utterances.at(-1).onend();
    assert.equal(view.utterances.at(-1).text, question);
    view.utterances.at(-1).onend();
    view.recognitions.at(-1).respond('oui');
    await flush();
    assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), true);
  }
});

test('negative speed requests do not change the setting or open anything', () => {
  const view = createContext();
  for (const phrase of ['Ne parle pas plus vite.', 'Do not speak faster.', 'Tu ne parles pas trop vite.']) {
    view.element('senior-louis-command').value = phrase;
    view.context.askLouis('senior-louis');
    assert.equal(view.values.has('generation-liaison-louis-speech-rate-senior-1'), false);
    assert.equal(view.requests.length, 0);
    assert.deepEqual(view.screens, []);
  }
});

test('changing speed preserves the pending offer to open contacts', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.element('senior-louis-command').value = 'Je me sens seule.';
  view.context.askLouis('senior-louis');
  const question = view.utterances.at(-1).text;
  assert.match(question, /contacts/);
  view.utterances.at(-1).onend();
  view.recognitions.at(-1).respond('moins vite');
  assert.equal(view.screens.length, 0);
  view.utterances.at(-1).onend();
  assert.equal(view.utterances.at(-1).text, question);
  view.utterances.at(-1).onend();
  view.recognitions.at(-1).respond('oui');
  assert.equal(view.screens.at(-1), 'contacts');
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
  assert.equal(corrupted.utterances[0].rate, 1);
  assert.match(errors[0], /Débit de Lia enregistré invalide/);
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
  assert.equal(view.utterances[0].text, 'Bonjour. Je suis Lia.');
  view.utterances[0].onend();
  await preparation;
  assert.equal(accesses.filter(access => access === 'stopped').length, 2);
  assert.match(view.element('reg-device-settings-status').textContent, /Microphone : Accès autorisé/);
  assert.match(view.element('reg-device-settings-status').textContent, /Son : Test du son terminé/);
  const created = { id: 'new-account', role: 'senior', isPremium: true };
  view.context.SESSION_KEY = 'session';
  view.context.sessionRequestPending = false;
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
  assert.equal(view.values.get('generation-liaison-device-intro-new-account'), 'done');
  view.context.proposePermissions({ id: 'new-account', role: 'senior' });
  assert.equal(view.element('device-permission-intro').hidden, true);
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
  view.context.proposePermissions({ id: 'new-account', role: 'senior' });
  assert.equal(view.element('device-permission-intro').hidden, true);
});

test('microphone consent is required before listening; unsupported sound still leaves text controls available', () => {
  const view = createContext();
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  assert.equal(view.recognitions.length, 0);
  assert.equal(view.requests.length, 0);
  assert.match(view.element('senior-louis-welcome-status').textContent, /Autoriser le micro et parler/);
  const unsupported = createContext();
  unsupported.context.window.speechSynthesis = null;
  unsupported.context.launchLouis(unsupported.context.connectedUser);
  unsupported.tick(5000);
  assert.equal(unsupported.element('senior-auto-louis-details').open, true);
  assert.match(unsupported.element('senior-louis-welcome-status').textContent, /écrire votre réponse/);
  assert.equal(unsupported.element('senior-louis-written-controls').open, true);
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
    assert.match(view.utterances[1].text, /Voulez-vous que je vous lise vos messages/);
    assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
    view.utterances[1].onend();
    view.recognitions[1].respond(answer);
    await flush();
    assert.equal(view.utterances[2].text, 'Famille : Bonjour . À demain.');
    view.utterances[2].onend();
    assert.equal(view.utterances[3].text, 'Rendez-vous. À midi .');
    assert.equal(view.requests.some(request => request.options.method === 'PATCH'), false);
    assert.equal(view.utterances.every(utterance => utterance.rate === 1), true);
  }
});

test('Lia names messaging emojis only outside quoted passages and leaves unknown or joined emojis intact', () => {
  const view = createContext();
  assert.equal(view.context.quoteFreeText('🌷 «🌷 secret» 😊 😂 ❤️ 👍🏽 👏 🙏 ☀️ 🦋'),
    'émoji tulipe émoji sourire émoji rire émoji cœur émoji pouce levé émoji applaudissements émoji merci émoji soleil 🦋');
  assert.equal(view.context.quoteFreeText('🌷 ❤️ 👍🏽 ☀️', 'en'),
    'tulip emoji heart emoji thumbs up emoji sun emoji');
  assert.equal(view.context.quoteFreeText('❤️‍🔥 👏‍👩 🌷', 'fr'), '❤️‍🔥 👏‍👩 émoji tulipe');
  assert.equal(view.context.quoteFreeText('Avant «🌷 “😊”» 🌷 "🌷'), 'Avant émoji tulipe');
  assert.equal(view.context.quoteFreeText('💐 🌹 🎂 😘 😢'), 'émoji bouquet de fleurs émoji rose émoji gâteau d’anniversaire émoji bisou émoji visage triste');
  assert.equal(view.context.quoteFreeText('💐 🌹 🎂 😘 😢', 'en'), 'bouquet emoji rose emoji birthday cake emoji kiss emoji crying face emoji');
  assert.equal(view.context.quoteFreeText('«💐 secret» 🎉 🦋'), 'émoji fête 🦋');
});

test('message reading names the tulip only after explicit consent', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.planningRequest = async path => path === '/api/messages/inbox'
    ? { messages: [{ senderName: 'Famille', body: 'Bonjour 🌷 «🌷 secret»' }] }
    : path === '/api/notifications' ? { notifications: [] } : { entries: [] };
  view.element('senior-louis-welcome-response').value = 'Bien.';
  await view.context.saveResponse('senior-louis');
  assert.doesNotMatch(view.utterances.at(-1).text, /tulipe/);
  view.utterances.at(-1).onend();
  view.recognitions.at(-1).respond('oui');
  await flush();
  assert.equal(view.utterances.at(-1).text, 'Famille : Bonjour émoji tulipe');
});

test('voice controls pause at a word boundary, resume, repeat and skip between messages and notifications', async () => {
  const view = createContext(undefined, {
    'generation-liaison-louis-micro-senior-1': 'true',
    'generation-liaison-louis-barge-in-senior-1': 'true'
  });
  view.context.planningRequest = async path => path === '/api/messages/inbox'
    ? { messages: [{ senderName: 'Famille', body: 'Bonjour, nous arrivons demain.' }] }
    : { notifications: [{ title: 'Rappel', message: 'Visite demain.' }] };
  await view.context.readMessages('senior-louis');
  const first = view.utterances[0];
  assert.equal(view.recognitions.length, 1);
  first.onboundary({ charIndex: first.text.indexOf('nous') });
  view.recognitions[0].onresult({ results: [[{ transcript: 'stop' }]], resultIndex: 0 });
  assert.equal(view.recognitions[0].aborted, true);
  assert.match(view.element('senior-louis-welcome-status').textContent, /pause/);
  first.onend();
  assert.equal(view.utterances.length, 1);
  view.recognitions[1].respond('reprendre');
  assert.equal(view.utterances[1].text, 'nous arrivons demain.');
  view.recognitions[2].onresult({ results: [[{ transcript: 'répète' }]], resultIndex: 0 });
  assert.equal(view.utterances[2].text, 'Famille : Bonjour, nous arrivons demain.');
  view.recognitions[3].onresult({ results: [[{ transcript: 'suivant' }]], resultIndex: 0 });
  assert.equal(view.utterances[3].text, 'Rappel. Visite demain.');
  view.recognitions[4].onresult({ results: [[{ transcript: 'passe' }]], resultIndex: 0 });
  assert.match(view.utterances[4].text, /recette du jour/);
});

test('simultaneous listening needs both permissions and ignores Lia’s own spoken command', async () => {
  for (const preferences of [
    { 'generation-liaison-louis-micro-senior-1': 'true' },
    { 'generation-liaison-louis-barge-in-senior-1': 'true' }
  ]) {
    const view = createContext(undefined, preferences);
    await view.context.readMessages('senior-louis');
    assert.equal(view.recognitions.length, 0);
  }
  const view = createContext(undefined, {
    'generation-liaison-louis-micro-senior-1': 'true',
    'generation-liaison-louis-barge-in-senior-1': 'true'
  });
  view.context.planningRequest = async path => path === '/api/messages/inbox'
    ? { messages: [{ senderName: 'Famille', body: 'Stop.' }] } : { notifications: [] };
  await view.context.readMessages('senior-louis');
  view.recognitions[0].onresult({ results: [[{ transcript: 'stop' }]], resultIndex: 0 });
  assert.equal(view.recognitions[0].aborted, undefined);
  view.recognitions[0].onresult({ results: [[{ transcript: 'oui' }]], resultIndex: 0 });
  assert.equal(view.recognitions[0].aborted, undefined);
  view.utterances[0].onend();
  assert.match(view.utterances[1].text, /recette du jour/);
});

test('listening during speech is opted in separately for each account and can be disabled', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.reglerEcoutePendantLectureLouis(true);
  assert.equal(view.values.get('generation-liaison-louis-barge-in-senior-1'), 'true');
  await view.context.readMessages('senior-louis');
  assert.equal(view.recognitions.length, 1);
  view.context.reglerEcoutePendantLectureLouis(false);
  assert.equal(view.recognitions[0].aborted, true);
  assert.equal(view.values.get('generation-liaison-louis-barge-in-senior-1'), 'false');
  view.context.connectedUser = { id: 'other', role: 'senior', isPremium: true };
  view.context.reglerEcoutePendantLectureLouis(true);
  assert.equal(view.values.get('generation-liaison-louis-barge-in-other'), 'true');
  assert.equal(view.values.get('generation-liaison-louis-barge-in-senior-1'), 'false');
});

test('without word boundaries a paused reading restarts its current segment and never survives stopping Lia', async () => {
  const view = createContext(undefined, {
    'generation-liaison-louis-micro-senior-1': 'true',
    'generation-liaison-louis-barge-in-senior-1': 'true'
  });
  await view.context.readMessages('senior-louis');
  const first = view.utterances[0];
  view.recognitions[0].onresult({ results: [[{ transcript: 'c’est bon' }]], resultIndex: 0 });
  view.recognitions[1].respond('reprends');
  assert.equal(view.utterances[1].text, first.text);
  const late = view.utterances[1];
  view.context.stopLouis();
  late.onend();
  view.tick(60000);
  assert.equal(view.utterances.length, 2);
});

test('a control microphone that does not confirm shutdown blocks another reading until it ends', async () => {
  const view = createContext(undefined, {
    'generation-liaison-louis-micro-senior-1': 'true',
    'generation-liaison-louis-barge-in-senior-1': 'true'
  });
  await view.context.readMessages('senior-louis');
  const recognition = view.recognitions[0];
  recognition.abort = () => {};
  recognition.onresult({ results: [[{ transcript: 'arrêt' }]], resultIndex: 0 });
  assert.equal(view.recognitions.length, 1);
  view.tick(10000);
  assert.match(view.element('senior-louis-welcome-status').textContent, /désactivez le micro/i);
  await view.context.readMessages('senior-louis');
  assert.equal(view.utterances.length, 1);
  recognition.onend();
  await view.context.readMessages('senior-louis');
  assert.equal(view.utterances.length, 2);
});

test('a reading does not start again while control microphone shutdown is pending', async () => {
  const view = createContext(undefined, {
    'generation-liaison-louis-micro-senior-1': 'true',
    'generation-liaison-louis-barge-in-senior-1': 'true'
  });
  await view.context.readMessages('senior-louis');
  const recognition = view.recognitions[0];
  recognition.abort = () => {};
  recognition.onresult({ results: [[{ transcript: 'stop' }]], resultIndex: 0 });
  await view.context.readMessages('senior-louis');
  assert.equal(view.utterances.length, 1);
  assert.match(view.element('senior-louis-welcome-status').textContent, /Arrêt du micro/);
  recognition.onend();
  assert.equal(view.recognitions.length, 2);
  view.recognitions[1].respond('reprendre');
  assert.equal(view.utterances.length, 2);
});

test('the daily Lia reading also supports stopping and repeating without rerequesting private data', async () => {
  const view = createContext(undefined, {
    'generation-liaison-louis-micro-senior-1': 'true',
    'generation-liaison-louis-barge-in-senior-1': 'true'
  });
  view.context.planningRequest = async () => ({ text: 'Voici votre journée.' });
  await view.context.readToday('senior-louis');
  view.recognitions[0].onresult({ results: [[{ transcript: 'stop' }]], resultIndex: 0 });
  view.recognitions[1].respond('répète');
  assert.equal(view.utterances[1].text, 'Voici votre journée.');
});

test('a stale daily reading shuts down its microphone without reading the next segment', async () => {
  const view = createContext({ id: 'alice', role: 'aidant', isPremium: true }, {
    'generation-liaison-louis-micro-alice': 'true',
    'generation-liaison-louis-barge-in-alice': 'true'
  });
  view.context.planningRequest = async () => ({ text: 'Information privée. '.repeat(30) });
  await view.context.readToday('personal-louis');
  const utterance = view.utterances[0];
  const recognition = view.recognitions[0];
  view.context.activeSeniorProfileId = 'senior-2';
  utterance.onend();
  assert.equal(recognition.aborted, true);
  assert.equal(view.utterances.length, 1);
});

test('a stop command at the wellbeing question is not saved as a journal answer', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.startWelcome();
  view.utterances[0].onend();
  view.recognitions[0].respond('stop');
  assert.equal(view.requests.length, 0);
  assert.match(view.element('senior-louis-welcome-status').textContent, /Lia est arrêtée/);
});

test('typed playback commands preserve the paused item and do not fetch messages again', async () => {
  const view = createContext();
  await view.context.readMessages('senior-louis');
  const first = view.utterances[0];
  view.element('senior-louis-command').value = 'arrêt';
  view.context.askLouis('senior-louis');
  view.element('senior-louis-command').value = 'reprendre';
  view.context.askLouis('senior-louis');
  assert.equal(view.utterances[1].text, first.text);
  assert.equal(view.requests.filter(request => request.path === '/api/messages/inbox').length, 1);
});

test('a typed resume tolerates the expected aborted recognition error before microphone shutdown', async () => {
  const view = createContext(undefined, {
    'generation-liaison-louis-micro-senior-1': 'true',
    'generation-liaison-louis-barge-in-senior-1': 'true'
  });
  await view.context.readMessages('senior-louis');
  view.recognitions[0].onresult({ results: [[{ transcript: 'stop' }]], resultIndex: 0 });
  view.recognitions[1].abort = function () {
    this.onerror({ error: 'aborted' });
    this.onend();
  };
  view.element('senior-louis-command').value = 'reprendre';
  view.context.askLouis('senior-louis');
  assert.equal(view.utterances.length, 2);
  assert.equal(view.utterances[1].text, view.utterances[0].text);
});

test('asking for the next message during a paused question keeps the question available for resumption', () => {
  const view = createContext(undefined, {
    'generation-liaison-louis-micro-senior-1': 'true',
    'generation-liaison-louis-barge-in-senior-1': 'true'
  });
  view.context.startWelcome();
  const question = view.utterances[0].text;
  view.recognitions[0].onresult({ results: [[{ transcript: 'stop' }]], resultIndex: 0 });
  view.recognitions[1].respond('suivant');
  assert.match(view.element('senior-louis-welcome-status').textContent, /pas de message/);
  view.recognitions[2].respond('reprendre');
  assert.equal(view.utterances[1].text, question);
  assert.equal(view.requests.length, 0);
});

test('playback controls never grant consent to read messages while a question is pending', async () => {
  const view = createContext(undefined, {
    'generation-liaison-louis-micro-senior-1': 'true',
    'generation-liaison-louis-barge-in-senior-1': 'true'
  });
  view.element('senior-louis-welcome-response').value = 'Bien';
  await view.context.saveResponse('senior-louis');
  assert.match(view.utterances[0].text, /Voulez-vous/);
  view.recognitions[0].onresult({ results: [[{ transcript: 'suivant' }]], resultIndex: 0 });
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), false);
  view.recognitions[0].onresult({ results: [[{ transcript: 'stop' }]], resultIndex: 0 });
  view.recognitions[1].respond('reprendre');
  assert.match(view.utterances[1].text, /Voulez-vous/);
  view.utterances[1].onend();
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), false);
  view.recognitions.at(-1).respond('oui');
  await flush();
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), true);
});

test('daily information reads emoji names in the chosen language', async () => {
  const view = createContext();
  view.element('senior-louis-language').value = 'en';
  view.context.planningRequest = async () => ({ text: 'Hello 🌷 «secret 🌷»' });
  await view.context.readToday('senior-louis');
  assert.equal(view.utterances.at(-1).text, 'Hello tulip emoji');
  assert.equal(view.utterances.at(-1).lang, 'en-US');
});

test('long readings preserve text, wait for every segment and ignore stale speech events', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  const body = 'é🦋'.repeat(300);
  view.context.planningRequest = async path => path === '/api/messages/inbox'
    ? { messages: [{ senderName: 'Famille', body }] } : { notifications: [] };
  await view.context.readMessages('senior-louis');
  const segments = [];
  while (segments.join('').replace(/\s/g, '').length < `Famille:${body}`.length) {
    const current = view.utterances.at(-1);
    segments.push(current.text);
    assert.ok(Array.from(current.text).length <= 240);
    assert.equal(view.recognitions.length, 0);
    current.onend();
    const count = view.utterances.length;
    current.onend();
    current.onerror({ error: 'network' });
    assert.equal(view.utterances.length, count);
  }
  assert.equal(segments.join('').replace(/\s/g, ''), `Famille:${body}`);
  assert.match(view.utterances.at(-1).text, /recette du jour/);
  assert.equal(view.recognitions.length, 0);
  view.utterances.at(-1).onend();
  assert.equal(view.recognitions.length, 1);
});

test('long readings do not split combined emojis or accented characters', () => {
  const view = createContext();
  for (const cluster of ['👩‍👩‍👧‍👦', 'e\u0301', '🦋\uFE0F']) {
    const text = `${'a'.repeat(239)}${cluster}${'b'.repeat(260)}`;
    const parts = Array.from(view.context.splitReading(text));
    assert.equal(parts.join(''), text);
    assert.equal(parts.some(part => part.includes(cluster)), true);
    assert.ok(parts.every(part => Array.from(part).length <= 240));
  }
});

test('long readings remain available when grapheme segmentation is unsupported', () => {
  const view = createContext();
  view.context.Intl = { Segmenter: undefined };
  const text = 'a'.repeat(500);
  const parts = Array.from(view.context.splitReading(text));
  assert.equal(parts.join(''), text);
  assert.ok(parts.every(part => Array.from(part).length <= 240));
});

test('stopping a long reading prevents subsequent segments even after late callbacks', async () => {
  const view = createContext();
  view.context.planningRequest = async path => path === '/api/messages/inbox'
    ? { messages: [{ senderName: 'Famille', body: 'bonjour '.repeat(100) }] } : { notifications: [] };
  await view.context.readMessages('senior-louis');
  const first = view.utterances.at(-1);
  view.context.stopLouis();
  const count = view.utterances.length;
  first.onend();
  first.onerror({ error: 'network' });
  view.tick(60000);
  assert.equal(view.utterances.length, count);
  assert.equal(view.recognitions.length, 0);
});

test('a later speech segment failing stops the reading and offers written controls', async () => {
  const view = createContext();
  view.context.planningRequest = async path => path === '/api/messages/inbox'
    ? { messages: [{ senderName: 'Famille', body: 'bonjour '.repeat(100) }] } : { notifications: [] };
  await view.context.readMessages('senior-louis');
  view.utterances[0].onend();
  const second = view.utterances[1];
  second.onerror({ error: 'network' });
  second.onend();
  view.tick(60000);
  assert.equal(view.utterances.length, 2);
  assert.equal(view.element('senior-louis-written-controls').open, true);
  assert.match(view.element('senior-louis-welcome-status').textContent, /son est bloqué ou indisponible/);
});

test('each supported profile completes a spoken exchange and repeats reading consent without opening writing', async () => {
  for (const role of ['senior', 'aidant', 'pro', 'staff', 'establishment']) {
    const user = { id: role, role, verificationStatus: 'approved', isPremium: true };
    const prefix = role === 'senior' ? 'senior-louis' : role === 'staff' ? 'staff-louis' : 'personal-louis';
    const view = createContext(user, { [`generation-liaison-louis-micro-${role}`]: 'true' });
    view.context.launchLouis(user);
    view.tick(5000);
    view.utterances[0].onend();
    view.recognitions[0].respond('Bien, merci.');
    await flush();
    view.utterances[1].onend();
    view.recognitions[1].respond('Répète la question.');
    assert.equal(view.utterances[2].text, view.utterances[1].text);
    assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
    view.utterances[2].onend();
    view.recognitions[2].respond('Oui.');
    await flush();
    view.utterances[3].onend();
    view.utterances[4].onend();
    view.utterances[5].onend();
    view.recognitions[3].respond('Arrêter Lia.');
    assert.equal(view.element(`${prefix}-written-controls`).open, false);
    assert.equal(view.element(`${prefix}-command`).value, '');
    assert.equal(view.requests.filter(request => request.options.method === 'POST').length, 1);
    assert.match(view.element(`${prefix}-welcome-status`).textContent, /Lia est arrêté/);
  }
});

test('positive and negative wellbeing replies get distinct spoken acknowledgments and only save their original private text', async () => {
  for (const role of ['senior', 'aidant', 'pro', 'staff', 'establishment']) {
    for (const [answer, acknowledgment] of [
      ['Oui, je vais bien.', /C’est une bonne nouvelle/],
      ['Non, ça ne va pas.', /Je suis désolé que cela n’aille pas/]
    ]) {
      const user = { id: role, role, verificationStatus: 'approved', isPremium: true };
      const view = createContext(user, { [`generation-liaison-louis-micro-${role}`]: 'true' });
      const prefix = role === 'senior' ? 'senior-louis' : role === 'staff' ? 'staff-louis' : 'personal-louis';
      view.context.launchLouis(user);
      view.tick(5000);
      view.utterances[0].onend();
      view.recognitions[0].respond(answer);
      await flush();
      assert.match(view.utterances[1].text, acknowledgment);
      assert.equal(view.requests[0].options.body.message, answer);
      assert.equal(view.requests.filter(request => request.options.method === 'POST').length, 1);
      assert.equal(view.requests.every(request => request.path === '/api/assistant/daily-journal'), true);
      assert.deepEqual(view.screens, []);
      assert.equal(view.element(`${prefix}-written-controls`).open, false);
    }
  }
});

test('wellbeing answers never authorize message reading or contacts and do not save again in later turns', async () => {
  for (const [answer, acknowledgment] of [
    ['oui je vais bien', /C’est une bonne nouvelle/],
    ['non ca ne va pas', /Je suis désolé que cela n’aille pas/],
    ['Yes, I am fine.', /C’est une bonne nouvelle/],
    ['No, I’m not well.', /Je suis désolé que cela n’aille pas/]
  ]) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.element('senior-louis-welcome-response').value = 'Je suis là.';
    await view.context.saveResponse('senior-louis');
    view.utterances[0].onend();
    view.recognitions[0].respond(answer);
    assert.match(view.utterances.at(-1).text, acknowledgment);
    assert.equal(view.requests.filter(request => request.options.method === 'POST').length, 1);
    assert.equal(view.requests.every(request => request.path === '/api/assistant/daily-journal'), true);
    const contacts = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    contacts.element('senior-louis-command').value = 'Je me sens seule.';
    contacts.context.askLouis('senior-louis');
    contacts.utterances[0].onend();
    contacts.recognitions[0].respond(answer);
    assert.match(contacts.utterances.at(-1).text, acknowledgment);
    assert.deepEqual(contacts.screens, []);
    assert.equal(contacts.requests.length, 0);
  }
});

test('mixed wellbeing replies remain uncategorized and never become an authorization', async () => {
  for (const answer of ['Oui, ça ne va pas.', 'Non, je vais bien.', 'Oui je vais bien mais pas toujours.']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    view.utterances[0].onend();
    view.recognitions[0].respond(answer);
    await flush();
    assert.match(view.utterances[1].text, /^Merci\./);
    assert.equal(view.requests[0].options.body.message, answer);
    assert.equal(view.requests.every(request => request.path === '/api/assistant/daily-journal'), true);
    assert.deepEqual(view.screens, []);
  }
});

test('messages and today’s appointments each require their own agreement for authorized profiles', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    for (const [messages, agenda] of [[true, true], [true, false], [false, true], [false, false]]) {
      const user = { id: role, role, verificationStatus: 'approved', isPremium: true };
      const prefix = role === 'senior' ? 'senior-louis' : 'personal-louis';
      const view = createContext(user, { [`generation-liaison-louis-micro-${role}`]: 'true' });
      view.context.launchLouis(user);
      view.tick(5000);
      view.utterances[0].onend();
      view.recognitions[0].respond('Oui je vais bien.');
      await flush();
      assert.equal(view.requests.every(request => request.path === '/api/assistant/daily-journal'), true);
      view.utterances[1].onend();
      view.recognitions[1].respond(messages ? 'oui' : 'non');
      await flush();
      if (messages) {
        view.utterances[2].onend();
        view.utterances[3].onend();
      }
      assert.match(view.utterances.at(-1).text, /Voulez-vous que je vous lise vos rendez-vous du jour/);
      assert.equal(view.requests.some(request => request.path.includes('/planning/calendar')), false);
      assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), messages);
      view.utterances.at(-1).onend();
      view.recognitions.at(-1).respond(agenda ? 'oui' : 'non merci');
      await flush();
      const calendar = view.requests.filter(request => request.path.includes('/planning/calendar'));
      assert.equal(calendar.length, agenda ? 1 : 0);
      if (agenda) {
        assert.equal(calendar[0].path, '/api/planning/calendar?start=2026-11-29&end=2026-11-30');
        assert.equal(calendar[0].options.includeSenior, false);
        view.utterances.at(-1).onend();
        assert.match(view.utterances.at(-1).text, /Promenade/);
        view.utterances.at(-1).onend();
      }
      assert.match(view.utterances.at(-1).text, /recette du jour/);
      assert.equal(view.utterances.some(utterance => /Visite annulée|Visite refusée/.test(utterance.text)), false);
      assert.equal(view.requests.filter(request => request.options.method === 'POST').length, 1);
      assert.deepEqual(view.screens, []);
      assert.equal(view.element(`${prefix}-written-controls`).open, false);
    }
  }
});

test('wellbeing, unclear replies, repetition and listening resume preserve the separate appointment question', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.element('senior-louis-welcome-response').value = 'Non ça ne va pas.';
  await view.context.saveResponse('senior-louis');
  view.utterances[0].onend();
  view.recognitions[0].respond('non');
  for (const answer of ['oui je vais bien', 'non ca ne va pas', 'oui mais pas maintenant', 'non je vais bien', 'Répète la question.']) {
    view.utterances.at(-1).onend();
    view.recognitions.at(-1).respond(answer);
    assert.match(view.utterances.at(-1).text, /rendez-vous du jour/);
    assert.equal(view.requests.every(request => request.path === '/api/assistant/daily-journal'), true);
  }
  assert.equal(view.context.resumeListening('senior-louis'), true);
  view.recognitions.at(-1).respond('oui');
  await flush();
  assert.equal(view.requests.filter(request => request.path.includes('/planning/calendar')).length, 1);
  assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
  assert.equal(view.requests.filter(request => request.options.method === 'POST').length, 1);
});

test('typed consent respects both questions and restricted workspaces never request the general calendar', async () => {
  const view = createContext();
  view.element('senior-louis-welcome-response').value = 'Bien merci.';
  await view.context.saveResponse('senior-louis');
  view.element('senior-louis-command').value = 'non';
  view.context.askLouis('senior-louis');
  assert.match(view.utterances.at(-1).text, /rendez-vous du jour/);
  view.element('senior-louis-command').value = 'oui';
  view.context.askLouis('senior-louis');
  await flush();
  assert.equal(view.requests.some(request => request.path.includes('/planning/calendar')), true);
  assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
  for (const role of ['staff', 'establishment']) {
    const restricted = createContext({ id: role, role, isPremium: true }, { [`generation-liaison-louis-micro-${role}`]: 'true' });
    const prefix = role === 'staff' ? 'staff-louis' : 'personal-louis';
    restricted.element(`${prefix}-welcome-response`).value = 'Bien.';
    await restricted.context.saveResponse(prefix);
    restricted.utterances[0].onend();
    restricted.recognitions[0].respond('non');
    assert.match(restricted.utterances.at(-1).text, /Que souhaitez-vous faire/);
    assert.doesNotMatch(restricted.utterances.at(-1).text, /rendez-vous/);
    restricted.element(`${prefix}-command`).value = 'Lis mes rendez-vous.';
    restricted.context.askLouis(prefix);
    assert.match(restricted.utterances.at(-1).text, /pas disponibles dans cet espace/);
    assert.equal(restricted.requests.every(request => request.path === '/api/assistant/daily-journal'), true);
  }
});

test('microphone activation is explicit, starts one greeting after access and opens text only if access fails', async () => {
  const view = createContext();
  assert.equal(view.stoppedTracks(), 0);
  assert.equal(await view.context.authorizeAndTalk('senior-louis'), true);
  assert.equal(view.stoppedTracks(), 1);
  assert.equal(view.utterances.length, 1);
  assert.equal(view.element('senior-louis-enable-microphone').hidden, true);
  assert.equal(view.element('senior-louis-written-controls').open, false);
  view.tick(5000);
  assert.equal(view.utterances.length, 1);
  const denied = createContext();
  denied.context.navigator.mediaDevices.getUserMedia = async () => { throw new Error('Microphone refusé'); };
  assert.equal(await denied.context.authorizeAndTalk('senior-louis'), false);
  assert.equal(denied.utterances.length, 0);
  assert.equal(denied.element('senior-louis-written-controls').open, true);
  assert.equal(denied.values.get('generation-liaison-louis-micro-senior-1'), 'false');
});

test('late microphone permissions and free accounts cannot start a vocal dialogue', async () => {
  const view = createContext();
  let resolve;
  let stopped = false;
  view.context.navigator.mediaDevices.getUserMedia = () => new Promise(done => { resolve = done; });
  const pending = view.context.authorizeAndTalk('senior-louis');
  view.context.connectedUser = { id: 'another', role: 'aidant', isPremium: true };
  view.context.refreshPreference(view.context.connectedUser);
  resolve({ getTracks: () => [{ stop() { stopped = true; } }] });
  assert.equal(await pending, false);
  assert.equal(stopped, true);
  assert.equal(view.utterances.length, 0);
  assert.equal(view.element('personal-louis-written-controls').open, false);
  const free = createContext({ id: 'free', role: 'senior', isPremium: false });
  assert.equal(await free.context.authorizeAndTalk('senior-louis'), false);
  assert.equal(free.stoppedTracks(), 0);
  assert.equal(free.utterances.length, 0);
});

test('resuming after silence preserves the question, and resuming during consent speech ignores its late end', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].onend();
  view.tick(45000);
  assert.equal(view.recognitions.length, 1);
  assert.equal(view.context.resumeListening('senior-louis'), true);
  view.recognitions[1].respond('Bien.');
  await flush();
  const consentSpeech = view.utterances[1];
  assert.equal(view.context.resumeListening('senior-louis'), true);
  assert.equal(view.recognitions.length, 3);
  consentSpeech.onend();
  assert.equal(view.recognitions.length, 3);
  view.recognitions[2].respond('Oui.');
  await flush();
  assert.equal(view.requests.filter(request => request.options.method === 'POST').length, 1);
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), true);
  assert.equal(view.element('senior-louis-written-controls').open, false);
});

test('no-speech allows an explicit voice retry without losing the question or authorizing a reading', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const first = view.recognitions[0];
  first.onresult({ results: [[{ transcript: 'Texte provisoire' }]] });
  first.onerror({ error: 'no-speech' });
  first.onend();
  assert.match(view.element('senior-louis-welcome-status').textContent, /Reprendre l’écoute/);
  assert.equal(view.element('senior-louis-written-controls').open, false);
  assert.equal(view.element('senior-louis-last-heard').value, '');
  assert.equal(view.requests.length, 0);
  view.tick(45000);
  assert.equal(view.recognitions.length, 1);
  assert.equal(view.context.resumeListening('senior-louis'), true);
  view.recognitions.at(-1).respond('Bien.');
  await flush();
  assert.equal(view.requests.filter(request => request.options.method === 'POST').length, 1);

  view.utterances.at(-1).onend();
  const consent = view.recognitions.at(-1);
  consent.onerror({ error: 'no-speech' });
  assert.equal(view.context.resumeListening('senior-louis'), false);
  consent.onend();
  assert.equal(view.context.resumeListening('senior-louis'), true);
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), false);
  view.recognitions.at(-1).respond('Oui.');
  await flush();
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), true);
  assert.equal(view.element('senior-louis-written-controls').open, false);
});

test('listening timeout stops the microphone and preserves the pending reading question for an explicit retry', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.element('senior-louis-welcome-response').value = 'Bien.';
  await view.context.saveResponse('senior-louis');
  view.utterances.at(-1).onend();
  const recognition = view.recognitions.at(-1);
  recognition.abort = () => {
    recognition.aborted = true;
    recognition.onerror({ error: 'aborted' });
    recognition.onend();
  };
  view.tick(45000);
  assert.equal(recognition.aborted, true);
  assert.equal(view.recognitions.length, 1);
  assert.match(view.element('senior-louis-welcome-status').textContent, /Reprendre l’écoute/);
  assert.equal(view.element('senior-louis-written-controls').open, false);
  recognition.respond('Oui.');
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), false);
  assert.equal(view.context.resumeListening('senior-louis'), true);
  view.recognitions.at(-1).respond('Oui.');
  await flush();
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), true);
});

test('a microphone that cannot be stopped at timeout is reported and does not restart listening', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].abort = () => { throw new Error('device error'); };
  view.tick(45000);
  assert.match(view.element('senior-louis-welcome-status').textContent, /Désactivez-le dans votre navigateur/);
  assert.equal(view.element('senior-louis-written-controls').open, true);
  assert.equal(view.recognitions.length, 1);
  assert.equal(view.requests.length, 0);
});

test('a missing browser stop confirmation blocks retry and reports how to disable the microphone', () => {
  for (const reason of ['no-speech', 'timeout']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    view.utterances[0].onend();
    const recognition = view.recognitions[0];
    let aborts = 0;
    recognition.abort = () => { aborts++; };
    if (reason === 'no-speech') recognition.onerror({ error: 'no-speech' });
    else view.tick(45000);
    assert.equal(view.context.resumeListening('senior-louis'), false);
    assert.equal(view.recognitions.length, 1);
    assert.match(view.element('senior-louis-welcome-status').textContent, /Patientez/);
    view.tick(9999);
    assert.equal(view.element('senior-louis-written-controls').open, false);
    view.tick(1);
    assert.ok(aborts >= 1);
    assert.match(view.element('senior-louis-welcome-status').textContent, /Désactivez le micro dans votre navigateur/);
    assert.equal(view.element('senior-louis-written-controls').open, true);
    assert.equal(view.requests.length, 0);
  }
});

test('all Lia controls wait for microphone shutdown without discarding written drafts', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  recognition.onerror({ error: 'no-speech' });
  view.element('senior-louis-welcome-response').value = 'Mon brouillon.';
  view.element('senior-louis-command').value = 'Lis mes messages.';
  assert.equal(view.context.startWelcome(), false);
  assert.equal(await view.context.authorizeAndTalk('senior-louis'), false);
  await view.context.saveResponse('senior-louis');
  await view.context.readMessages('senior-louis');
  view.context.askLouis('senior-louis');
  assert.equal(view.requests.length, 0);
  assert.equal(view.utterances.length, 1);
  assert.equal(view.recognitions.length, 1);
  assert.equal(view.element('senior-louis-welcome-response').value, 'Mon brouillon.');
  assert.equal(view.element('senior-louis-command').value, 'Lis mes messages.');
  assert.match(view.element('senior-louis-welcome-status').textContent, /Patientez/);
  recognition.onend();
  assert.equal(view.context.resumeListening('senior-louis'), true);
  view.recognitions.at(-1).respond('Bien.');
  await flush();
  assert.equal(view.requests.filter(request => request.options.method === 'POST').length, 1);
});

test('microphone shutdown protection also preserves drafts and explicit readings for the other profiles', async () => {
  for (const role of ['aidant', 'pro', 'staff', 'establishment']) {
    const user = { id: role, role, isPremium: true, verificationStatus: 'approved' };
    const prefix = role === 'staff' ? 'staff-louis' : 'personal-louis';
    const view = createContext(user, { [`generation-liaison-louis-micro-${role}`]: 'true' });
    view.context.launchLouis(user);
    view.tick(5000);
    view.utterances[0].onend();
    const recognition = view.recognitions[0];
    recognition.onerror({ error: 'no-speech' });
    view.element(`${prefix}-welcome-response`).value = 'Mon brouillon.';
    view.element(`${prefix}-command`).value = 'Lis mes messages.';
    assert.equal(view.context.startWelcome(), false, role);
    await view.context.saveResponse(prefix);
    await view.context.readMessages(prefix);
    view.context.askLouis(prefix);
    assert.equal(view.requests.length, 0, role);
    assert.equal(view.element(`${prefix}-welcome-response`).value, 'Mon brouillon.', role);
    assert.equal(view.element(`${prefix}-command`).value, 'Lis mes messages.', role);
    recognition.onend();
    await view.context.readMessages(prefix);
    assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), true, role);
    assert.equal(view.requests.some(request => request.options.method === 'POST'), false, role);
  }
});

test('stopping Lia or hiding the page does not bypass a pending browser microphone shutdown', async () => {
  for (const hide of [false, true]) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    view.utterances[0].onend();
    const recognition = view.recognitions[0];
    recognition.abort = () => { recognition.aborted = true; };
    recognition.onerror({ error: 'no-speech' });
    if (hide) {
      view.context.document.hidden = true;
      view.documentListeners.visibilitychange();
      view.context.document.hidden = false;
    } else view.context.stopLouis();
    assert.equal(recognition.aborted, true);
    assert.equal(view.context.startWelcome(), false);
    assert.equal(await view.context.authorizeAndTalk('senior-louis'), false);
    assert.equal(view.recognitions.length, 1);
    assert.match(view.element('senior-louis-welcome-status').textContent, /Patientez/);
    recognition.onend();
    assert.match(view.element('senior-louis-welcome-status').textContent, /Le micro est arrêté/);
    assert.equal(view.recognitions.length, 1);
    assert.equal(view.context.startWelcome(), true);
    assert.equal(view.requests.length, 0);
  }
});

test('stopping an active microphone waits for browser confirmation before restarting', async () => {
  for (const action of ['stop', 'hide', 'close']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    view.utterances[0].onend();
    const recognition = view.recognitions[0];
    recognition.abort = () => { recognition.aborted = true; };
    if (action === 'hide') {
      view.context.document.hidden = true;
      view.documentListeners.visibilitychange();
      view.context.document.hidden = false;
    } else if (action === 'close') {
      const panel = view.element('senior-auto-louis-details');
      panel.open = false;
      panel.listeners.toggle();
    } else view.context.stopLouis();
    assert.equal(recognition.aborted, true);
    view.element('senior-louis-welcome-response').value = 'Mon brouillon.';
    assert.equal(view.context.startWelcome(), false);
    await view.context.saveResponse('senior-louis');
    await view.context.readMessages('senior-louis');
    assert.equal(view.requests.length, 0);
    assert.equal(view.element('senior-louis-welcome-response').value, 'Mon brouillon.');
    recognition.respond('Oui.');
    assert.equal(view.requests.length, 0);
    assert.equal(view.recognitions.length, 1);
    assert.equal(view.context.startWelcome(), true);
  }
});

test('stopping an active microphone warns when the browser never confirms shutdown', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].abort = () => {};
  view.context.stopLouis();
  view.tick(10000);
  assert.match(view.element('senior-louis-welcome-status').textContent, /Désactivez le micro dans votre navigateur/);
  assert.equal(view.recognitions.length, 1);
  assert.equal(view.requests.length, 0);
});

test('a late microphone stop confirmation does not overwrite a newer status', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  recognition.abort = () => {};
  recognition.onerror({ error: 'no-speech' });
  view.context.stopLouis();
  assert.equal(view.context.startWelcome(), false);
  view.element('senior-louis-welcome-status').textContent = 'Autre information importante.';
  recognition.onend();
  assert.equal(view.element('senior-louis-welcome-status').textContent, 'Autre information importante.');
  assert.equal(view.recognitions.length, 1);
});

test('the microphone stop confirmation remains visible after changing language while waiting', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  recognition.abort = () => {};
  recognition.onerror({ error: 'no-speech' });
  view.context.stopLouis();
  assert.equal(view.context.startWelcome(), false);
  assert.match(view.element('senior-louis-welcome-status').textContent, /Patientez/);
  view.context.window.generationLiaisonTranslate = text => ({
    'Arrêt du micro en cours. Patientez avant de reprendre l’écoute.': 'Stopping the microphone.',
    'Le micro est arrêté. Vous pouvez parler avec Lia.': 'The microphone has stopped.'
  })[text] || text;
  recognition.onend();
  assert.equal(view.element('senior-louis-welcome-status').textContent, 'The microphone has stopped.');
  assert.equal(view.recognitions.length, 1);
});

test('stopping Lia warns if browser shutdown never confirms and never restarts automatically', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  recognition.abort = () => {};
  recognition.onerror({ error: 'no-speech' });
  view.context.stopLouis();
  view.tick(10000);
  assert.match(view.element('senior-louis-welcome-status').textContent, /Désactivez le micro dans votre navigateur/);
  assert.equal(view.recognitions.length, 1);
  assert.equal(view.requests.length, 0);
});

test('a missing stop confirmation does not replace a newer status or a different account status', () => {
  for (const changeAccount of [false, true]) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    view.utterances[0].onend();
    const recognition = view.recognitions[0];
    recognition.abort = () => {};
    recognition.onerror({ error: 'no-speech' });
    view.context.stopLouis();
    if (changeAccount) {
      view.context.connectedUser = { id: 'another', role: 'aidant', isPremium: true };
      view.element('personal-louis-welcome-status').textContent = 'Information du nouveau compte.';
    } else {
      assert.equal(view.context.startWelcome(), false);
      view.element('senior-louis-welcome-status').textContent = 'Autre information importante.';
    }
    view.tick(10000);
    assert.equal(view.element(changeAccount ? 'personal-louis-welcome-status' : 'senior-louis-welcome-status').textContent,
      changeAccount ? 'Information du nouveau compte.' : 'Autre information importante.');
    assert.equal(view.recognitions.length, 1);
    assert.equal(view.requests.length, 0);
  }
});

test('a new account waiting for shutdown is warned if the browser does not confirm it', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  recognition.abort = () => {};
  recognition.onerror({ error: 'no-speech' });
  view.context.stopLouis();
  view.context.connectedUser = { id: 'another', role: 'aidant', isPremium: true };
  assert.equal(view.context.startWelcome(), false);
  view.context.window.generationLiaisonTranslate = text =>
    text.startsWith('La fin de l’écoute') ? 'Disable the microphone in your browser.' : `translated: ${text}`;
  view.tick(10000);
  assert.equal(view.element('personal-louis-welcome-status').textContent, 'Disable the microphone in your browser.');
  assert.equal(view.recognitions.length, 1);
});

test('a pending microphone shutdown remains guarded across an account change', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  recognition.abort = () => {};
  recognition.onerror({ error: 'no-speech' });
  view.context.stopLouis();
  view.context.connectedUser = { id: 'another', role: 'aidant', isPremium: true };
  view.context.refreshPreference(view.context.connectedUser);
  assert.equal(view.context.startWelcome(), false);
  assert.match(view.element('personal-louis-welcome-status').textContent, /Patientez/);
  recognition.onend();
  assert.equal(view.context.startWelcome(), true);
  assert.equal(view.requests.length, 0);
});

test('late browser events after a timed-out listening session cannot interrupt its explicit retry', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.element('senior-louis-welcome-response').value = 'Bien.';
  await view.context.saveResponse('senior-louis');
  view.utterances.at(-1).onend();
  const oldRecognition = view.recognitions.at(-1);
  oldRecognition.abort = () => { oldRecognition.aborted = true; };
  view.tick(45000);
  assert.equal(oldRecognition.aborted, true);
  assert.equal(view.context.resumeListening('senior-louis'), false);
  assert.equal(view.recognitions.length, 1);
  oldRecognition.onerror({ error: 'aborted' });
  oldRecognition.onend();
  assert.equal(view.context.resumeListening('senior-louis'), true);
  const retry = view.recognitions.at(-1);
  oldRecognition.respond('Oui.');
  assert.equal(retry.aborted, undefined);
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), false);
  retry.respond('Oui.');
  await flush();
  assert.equal(view.requests.filter(request => request.path === '/api/messages/inbox').length, 1);
});

test('a timed-out recognition stays tracked until the browser confirms it has ended', () => {
  for (const stop of [
    view => view.context.stopLouis(),
    view => { view.context.document.hidden = true; view.documentListeners.visibilitychange(); }
  ]) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    view.utterances[0].onend();
    const recognition = view.recognitions[0];
    let aborts = 0;
    recognition.abort = () => { aborts++; };
    view.tick(45000);
    assert.equal(aborts, 1);
    assert.equal(view.context.window.generationLiaisonListenings.has(recognition), true);
    stop(view);
    assert.equal(aborts, 2);
    assert.equal(view.context.window.generationLiaisonListenings.has(recognition), false);
    recognition.onend();
    assert.equal(view.requests.length, 0);
  }
});

test('a timed-out question cannot resume itself after stopping, hiding or changing account', async () => {
  for (const stop of [
    view => view.context.stopLouis(),
    view => { view.context.document.hidden = true; view.documentListeners.visibilitychange(); },
    view => { view.context.connectedUser = { id: 'another', role: 'aidant', isPremium: true }; }
  ]) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.element('senior-louis-welcome-response').value = 'Bien.';
    await view.context.saveResponse('senior-louis');
    view.utterances.at(-1).onend();
    const recognition = view.recognitions.at(-1);
    view.tick(45000);
    stop(view);
    recognition.respond('Oui.');
    view.tick(45000);
    await flush();
    assert.equal(view.recognitions.length, 1);
    assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), false);
  }
});

test('resuming cannot interrupt a journal save or create a second saved answer', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  const request = view.context.planningRequest;
  let resolve;
  view.context.planningRequest = (path, options) => {
    if (options?.method !== 'POST') return request(path, options);
    view.requests.push({ path, options });
    return new Promise(done => { resolve = done; });
  };
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].respond('Bien.');
  assert.equal(view.context.resumeListening('senior-louis'), false);
  assert.equal(view.recognitions.length, 1);
  assert.match(view.element('senior-louis-welcome-status').textContent, /en cours d’enregistrement/);
  resolve({ entry: { response: 'Bien.' } });
  await flush();
  assert.equal(view.context.resumeListening('senior-louis'), true);
  assert.equal(view.requests.filter(entry => entry.options.method === 'POST').length, 1);
});

test('repeating and resuming a spoken contacts question preserve pending agreement instead of repeating an older reading', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].respond('Lis mes messages.');
  await flush();
  view.utterances[1].onend();
  view.utterances[2].onend();
  view.utterances[3].onend();
  view.recognitions[1].respond('Je me sens seule.');
  view.utterances[4].onend();
  view.recognitions[2].respond('Répéter.');
  assert.equal(view.utterances[5].text, view.utterances[4].text);
  assert.deepEqual(view.screens, []);
  assert.equal(view.context.resumeListening('senior-louis'), true);
  view.recognitions[3].respond('Oui.');
  assert.deepEqual(view.screens, ['contacts']);
  assert.equal(view.requests.some(request => request.options.method === 'POST'), false);
  assert.equal(view.element('senior-louis-written-controls').open, false);
});

test('unsupported dictation and recognition errors expose the optional writing fallback', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.window.SpeechRecognition = null;
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  assert.equal(view.element('senior-louis-written-controls').open, true);
  assert.equal(view.requests.length, 0);
  const denied = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  denied.context.launchLouis(denied.context.connectedUser);
  denied.tick(5000);
  denied.utterances[0].onend();
  denied.recognitions[0].onerror({ error: 'not-allowed' });
  assert.equal(denied.element('senior-louis-written-controls').open, true);
  assert.equal(denied.element('senior-louis-enable-microphone').hidden, false);
});

test('recognition errors wait for the browser to stop before retrying or reading', async () => {
  for (const error of ['network', 'not-allowed']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    view.utterances[0].onend();
    const recognition = view.recognitions[0];
    recognition.abort = () => {};
    recognition.onerror({ error });
    assert.equal(view.element('senior-louis-written-controls').open, true, error);
    assert.match(view.element('senior-louis-welcome-status').textContent, /dictée a échoué ou a été refusée/, error);
    view.element('senior-louis-command').value = 'Lis mes messages.';
    assert.equal(view.context.startWelcome(), false, error);
    await view.context.readMessages('senior-louis');
    assert.equal(view.requests.length, 0, error);
    assert.equal(view.element('senior-louis-command').value, 'Lis mes messages.', error);
    recognition.onend();
    assert.equal(view.recognitions.length, 1, error);
    if (error === 'not-allowed') {
      assert.equal(view.values.get('generation-liaison-louis-micro-senior-1'), 'false');
      assert.match(view.element('senior-louis-welcome-status').textContent, /Autoriser le micro et parler/);
    }
    assert.equal(view.context.startWelcome(), true, error);
    assert.equal(view.requests.length, 0, error);
  }
});

test('an unconfirmed microphone stop after a recognition error is reported without an automatic retry', () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  const recognition = view.recognitions[0];
  recognition.abort = () => {};
  recognition.onerror({ error: 'network' });
  view.tick(10000);
  assert.match(view.element('senior-louis-welcome-status').textContent, /Désactivez le micro dans votre navigateur/);
  assert.equal(view.element('senior-louis-written-controls').open, true);
  assert.equal(view.recognitions.length, 1);
  assert.equal(view.requests.length, 0);
});

test('oversized spoken replies can be shortened orally without a save or writing requirement', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].respond('a'.repeat(1201));
  assert.match(view.utterances[1].text, /Répondez en quelques phrases/);
  assert.equal(view.requests.length, 0);
  view.utterances[1].onend();
  view.recognitions[1].respond('Bien, merci.');
  await flush();
  assert.equal(view.requests[0].options.body.message, 'Bien, merci.');
  assert.equal(view.element('senior-louis-written-controls').open, false);
});

test('a failed spoken save offers a spoken retry and preserves the draft without reading messages', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  const request = view.context.planningRequest;
  view.context.planningRequest = async (path, options) => {
    if (options?.method !== 'POST') return request(path, options);
    view.requests.push({ path, options });
    throw new Error('Erreur technique non destinée à être prononcée');
  };
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].respond('Bien, merci.');
  await flush();
  assert.equal(view.element('senior-louis-welcome-response').value, 'Bien, merci.');
  assert.match(view.utterances[1].text, /Je n’ai pas pu enregistrer/);
  assert.doesNotMatch(view.utterances[1].text, /Erreur technique/);
  view.utterances[1].onend();
  assert.equal(view.requests.length, 1);
  view.context.planningRequest = request;
  view.recognitions[1].respond('Je vais bien.');
  await flush();
  assert.equal(view.requests.filter(entry => entry.options.method === 'POST').length, 2);
  assert.equal(view.requests.some(entry => entry.path.includes('/messages')), false);
  assert.equal(view.element('senior-louis-written-controls').open, false);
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

test('each profile displays recognized text verbatim after saving, without extra persistence or reading consent', async () => {
  const answer = 'Bien, merci «mot personnel». <img src=x>';
  for (const role of ['senior', 'aidant', 'pro', 'staff', 'establishment']) {
    const user = { id: role, role, verificationStatus: 'approved', isPremium: true };
    const prefix = role === 'senior' ? 'senior-louis' : role === 'staff' ? 'staff-louis' : 'personal-louis';
    const view = createContext(user, { [`generation-liaison-louis-micro-${role}`]: 'true' });
    assert.equal(view.element(`${prefix}-last-heard-panel`).hidden, true);
    view.context.launchLouis(user);
    view.tick(5000);
    view.utterances[0].onend();
    view.recognitions[0].respond(answer);
    await flush();
    assert.equal(view.element(`${prefix}-last-heard`).value, answer);
    assert.equal(view.element(`${prefix}-last-heard`).readOnly, true);
    assert.equal(view.element(`${prefix}-last-heard-panel`).hidden, false);
    assert.equal(view.element(`${prefix}-welcome-response`).value, '');
    assert.equal(view.requests.filter(request => request.options.method === 'POST').length, 1);
    assert.equal(view.requests[0].options.body.message, answer);
    assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
    assert.equal([...view.values.values()].some(value => value.includes('mot personnel')), false);
    const requestsBeforeCopy = view.requests.length;
    const copyButton = view.element(`${prefix}-last-heard-panel`).children
      .find(child => child.textContent === 'Reprendre dans une demande écrite');
    copyButton.listeners.click();
    assert.equal(view.element(`${prefix}-command`).value, answer);
    assert.equal(view.element(`${prefix}-command`).focused, true);
    assert.equal(view.requests.length, requestsBeforeCopy);
    assert.equal(view.element(`${prefix}-welcome-response`).value, '');
    view.element(`${prefix}-command`).value = 'Merci Lia.';
    view.context.askLouis(prefix);
    assert.equal(view.requests.length, requestsBeforeCopy);
    assert.match(view.utterances.at(-1).text, /Avec plaisir/);
  }
});

test('copying a reading request requires an explicit Ask Lia action before fetching private messages', async () => {
  const view = createContext();
  view.element('senior-louis-last-heard').value = 'Lis mes messages.';
  view.context.reusePhrase('senior-louis');
  assert.equal(view.element('senior-louis-command').value, 'Lis mes messages.');
  assert.equal(view.requests.length, 0);
  assert.equal(view.utterances.length, 0);
  assert.match(view.element('senior-louis-welcome-status').textContent, /Cette copie n’envoie rien/);
  view.context.askLouis('senior-louis');
  await flush();
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), true);
  assert.equal(view.requests.some(request => request.options.method === 'POST'), false);
});

test('reusing a phrase keeps existing drafts and rejects empty or oversized text without truncating it', () => {
  const view = createContext();
  view.element('senior-louis-last-heard').value = 'Bien, merci.';
  view.element('senior-louis-command').value = 'Mon brouillon personnel.';
  view.context.reusePhrase('senior-louis');
  assert.equal(view.element('senior-louis-command').value, 'Mon brouillon personnel.');
  assert.match(view.element('senior-louis-welcome-status').textContent, /Elle est conservée/);
  view.element('senior-louis-command').value = '';
  for (const phrase of ['', 'a'.repeat(1201)]) {
    view.element('senior-louis-last-heard').value = phrase;
    view.context.reusePhrase('senior-louis');
    assert.equal(view.element('senior-louis-command').value, '');
    assert.match(view.element('senior-louis-welcome-status').textContent, /1 à 1 200 caractères/);
  }
  view.element('senior-louis-last-heard').value = 'a'.repeat(1200);
  view.context.reusePhrase('senior-louis');
  assert.equal(view.element('senior-louis-command').value.length, 1200);
  assert.equal(view.requests.length, 0);
});

test('failed and stopped recognition cannot display tentative text, and closing or changing accounts clears the last phrase', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.refreshPreference(view.context.connectedUser);
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].onresult({ results: [[{ transcript: 'Fragment provisoire' }]] });
  assert.equal(view.element('senior-louis-last-heard-panel').hidden, true);
  view.recognitions[0].onerror({ error: 'network' });
  view.recognitions[0].onend();
  assert.equal(view.element('senior-louis-last-heard').value, '');
  assert.equal(view.requests.length, 0);
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances.at(-1).onend();
  view.recognitions.at(-1).respond('Bien, merci.');
  await flush();
  assert.equal(view.element('senior-louis-last-heard-panel').hidden, false);
  view.context.fermerAccueilLouis();
  assert.equal(view.element('senior-louis-last-heard').value, '');
  assert.equal(view.element('senior-louis-last-heard-panel').hidden, true);
  view.recognitions.at(-1).respond('Réponse tardive');
  assert.equal(view.element('senior-louis-last-heard').value, '');
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances.at(-1).onend();
  view.recognitions.at(-1).respond('Bien.');
  await flush();
  assert.equal(view.element('senior-louis-last-heard').value, 'Bien.');
  view.context.connectedUser = { id: 'another-account', role: 'aidant', isPremium: true };
  view.context.refreshPreference(view.context.connectedUser);
  assert.equal(view.element('senior-louis-last-heard').value, '');
  assert.equal(view.element('senior-louis-last-heard-panel').hidden, true);
});

test('short wellbeing replies remain understandable in subsequent spoken and typed turns, without reading consent', () => {
  for (const answer of ['Bien, merci.', 'Je vais très bien merci Lia.', 'Ça va merci.', 'Pas très bien.', 'Fine, thanks.']) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.element('senior-louis-command').value = 'Merci Lia.';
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

test('natural requests to repeat preserve the question without saving an answer or granting reading consent', async () => {
  for (const phrase of ["Je n'ai pas compris.", "J'ai pas bien entendu, Lia.", "Je ne comprends pas.", "J'ai mal entendu."]) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    view.context.launchLouis(view.context.connectedUser);
    view.tick(5000);
    const question = view.utterances[0].text;
    view.utterances[0].onend();
    view.recognitions[0].respond(phrase);
    assert.equal(view.utterances.at(-1).text, question);
    assert.equal(view.requests.length, 0);
    assert.equal(view.element('senior-louis-welcome-response').value, '');

    view.element('senior-louis-welcome-response').value = 'Bien.';
    await view.context.saveResponse('senior-louis');
    const readingQuestion = view.utterances.at(-1).text;
    view.utterances.at(-1).onend();
    view.recognitions.at(-1).respond(phrase);
    assert.equal(view.utterances.at(-1).text, readingQuestion);
    assert.equal(view.requests.some(request => request.path.includes('/messages')), false);
    view.utterances.at(-1).onend();
    view.recognitions.at(-1).respond('oui');
    await flush();
    assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), true);
  }
});

test('refusals, ambiguous answers, permission denial and silence never trigger message reading', async () => {
  for (const answer of ['non', 'pas maintenant', 'oui mais non', 'je ne suis pas d’accord',
    'oui je veux bien mais pas maintenant', 'oui avec plaisir si tu attends',
    'vas-y mais ne lis pas mes messages', "je n'ai pas compris mais ne lis pas mes messages", 'bien sûr sauf les messages privés',
    'yes go ahead but not now', 'sure if I agree later']) {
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
    assert.match(view.utterances[1].text, /rendez-vous du jour/);
    view.utterances[1].onend();
    view.recognitions[1].respond('non');
    assert.match(view.utterances[2].text, /recette du jour/);
    view.utterances[2].onend();
    view.recognitions[2].respond(command);
    if (screen) assert.equal(view.screens.at(-1), screen);
    else assert.equal(view.element('senior-louis-daily-journal').open, true);
  }
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.context.launchLouis(view.context.connectedUser);
  view.tick(5000);
  view.utterances[0].onend();
  view.recognitions[0].respond('arrêter Lia');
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
  view.recognitions[0].respond('Lia, peux-tu lire mes messages s’il te plaît ?');
  await flush();
  assert.equal(view.requests.some(request => request.options.method === 'POST'), false);
  assert.equal(view.requests.some(request => request.path === '/api/messages/inbox'), true);
  assert.equal(view.utterances[1].text, 'Famille : Bonjour . À demain.');
});

test('typed natural requests read the private journal and today’s appointments with limits and without quoted text', async () => {
  for (const [command, path, expected, limit] of [
    ['Peux-tu lire mon carnet ?', '/api/assistant/daily-journal', 'note 0', 5],
    ['Lia, lis mes rendez-vous d’aujourd’hui.', '/api/planning/calendar?start=2026-11-29&end=2026-11-30', 'Visite 0', 10]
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

test('failed readings explain the failure aloud and wait for a new explicit request before retrying', async () => {
  for (const [command, path, prompt] of [
    ['Lis mes messages.', '/api/messages/inbox', /Dites lire mes messages pour réessayer/],
    ['Lis mon carnet.', '/api/assistant/daily-journal', /Dites lire mon carnet pour réessayer/],
    ['Lis mes rendez-vous.', '/api/planning/calendar', /Dites lire mes rendez-vous pour réessayer/]
  ]) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    const request = view.context.planningRequest;
    let failed = false;
    view.context.planningRequest = async (url, options) => {
      if (url.startsWith(path) && !failed) {
        failed = true;
        view.requests.push({ path: url, options });
        throw new Error('Détail technique privé de la panne.');
      }
      return request(url, options);
    };
    view.element('senior-louis-command').value = command;
    view.context.askLouis('senior-louis');
    await flush();
    assert.match(view.utterances[0].text, prompt);
    assert.match(view.element('senior-louis-welcome-status').textContent, /Détail technique privé/);
    assert.equal(view.element('senior-louis-written-controls').open, false);
    view.utterances[0].onend();
    view.recognitions.at(-1).respond('Répéter.');
    assert.equal(view.utterances[1].text, view.utterances[0].text);
    view.utterances[1].onend();
    view.recognitions.at(-1).respond('oui');
    assert.equal(view.requests.filter(item => item.path.startsWith(path)).length, 1);
    view.utterances[2].onend();
    view.recognitions.at(-1).respond(command);
    await flush();
    assert.equal(view.requests.filter(item => item.path.startsWith(path)).length, 2);
    assert.equal(view.utterances.some(utterance => utterance.text.includes('Détail technique privé')), false);
    assert.equal(view.requests.some(item => item.options.method === 'POST'), false);
    assert.deepEqual(view.screens, []);
  }
});

test('resumed and typed welcome retries keep the separate appointment question but consume that follow-up after success', async () => {
  for (const typed of [false, true]) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    const request = view.context.planningRequest;
    let failed = false;
    view.context.planningRequest = async (url, options) => {
      if (url === '/api/messages/inbox' && !failed) {
        failed = true;
        view.requests.push({ path: url, options });
        throw new Error('Messages indisponibles (simulation).');
      }
      return request(url, options);
    };
    view.element('senior-louis-welcome-response').value = 'Oui je vais bien.';
    await view.context.saveResponse('senior-louis');
    view.utterances[0].onend();
    view.recognitions[0].respond('oui');
    await flush();
    assert.match(view.utterances[1].text, /réessayer/);
    if (typed) {
      view.element('senior-louis-command').value = 'Lis mes messages.';
      view.context.askLouis('senior-louis');
    } else {
      assert.equal(view.context.resumeListening('senior-louis'), true);
      view.recognitions.at(-1).respond('Lis mes messages.');
    }
    await flush();
    view.utterances[2].onend();
    view.utterances[3].onend();
    assert.match(view.utterances[4].text, /rendez-vous du jour/);
    view.utterances[4].onend();
    view.recognitions.at(-1).respond('non');
    view.element('senior-louis-command').value = 'Lis mes messages.';
    view.context.askLouis('senior-louis');
    await flush();
    view.utterances[6].onend();
    view.utterances[7].onend();
    assert.match(view.utterances[8].text, /recette du jour/);
    assert.equal(view.requests.some(item => item.path.includes('/planning/calendar')), false);
    assert.equal(view.requests.filter(item => item.options.method === 'POST').length, 1);
  }
});

test('repeating a failed appointment reading never repeats the previous private message', async () => {
  const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
  view.element('senior-louis-command').value = 'Lis mes messages.';
  view.context.askLouis('senior-louis');
  await flush();
  view.utterances[0].onend();
  view.utterances[1].onend();
  const request = view.context.planningRequest;
  view.context.planningRequest = async (url, options) => {
    if (url.includes('/planning/calendar')) throw new Error('Agenda indisponible.');
    return request(url, options);
  };
  view.element('senior-louis-command').value = 'Lis mes rendez-vous.';
  view.context.askLouis('senior-louis');
  await flush();
  assert.match(view.utterances[3].text, /Dites lire mes rendez-vous pour réessayer/);
  view.utterances[3].onend();
  view.recognitions.at(-1).respond('Répéter.');
  assert.equal(view.utterances[4].text, view.utterances[3].text);
});

test('declining a failed welcome read or choosing another task clears its appointment follow-up', async () => {
  for (const command of ['non', 'Lis mon carnet.']) {
    const view = createContext();
    const request = view.context.planningRequest;
    let failed = false;
    view.context.planningRequest = async (url, options) => {
      if (url === '/api/messages/inbox' && !failed) {
        failed = true;
        throw new Error('Messages indisponibles.');
      }
      return request(url, options);
    };
    view.element('senior-louis-welcome-response').value = 'Bien merci.';
    await view.context.saveResponse('senior-louis');
    view.element('senior-louis-command').value = 'oui';
    view.context.askLouis('senior-louis');
    await flush();
    view.element('senior-louis-command').value = command;
    view.context.askLouis('senior-louis');
    await flush();
    view.element('senior-louis-command').value = 'Lis mes messages.';
    view.context.askLouis('senior-louis');
    await flush();
    view.utterances.at(-1).onend();
    view.utterances.at(-1).onend();
    assert.match(view.utterances.at(-1).text, /recette du jour/);
    assert.doesNotMatch(view.utterances.at(-1).text, /rendez-vous du jour/);
  }
});

test('late reading failures cannot restart speech after stopping, hiding, logout, account change or Premium loss', async () => {
  for (const change of [
    view => view.context.stopLouis(),
    view => { view.context.document.hidden = true; },
    view => { view.context.connectedUser = null; },
    view => { view.context.connectedUser = { id: 'another', role: 'senior', isPremium: true }; },
    view => { view.context.connectedUser.isPremium = false; view.context.refreshPreference(view.context.connectedUser); }
  ]) {
    const view = createContext(undefined, { 'generation-liaison-louis-micro-senior-1': 'true' });
    let reject;
    view.context.planningRequest = () => new Promise((_resolve, fail) => { reject = fail; });
    view.element('senior-louis-command').value = 'Lis mon carnet.';
    view.context.askLouis('senior-louis');
    change(view);
    reject(new Error('Panne tardive.'));
    await flush();
    assert.equal(view.utterances.length, 0);
    assert.equal(view.recognitions.length, 0);
  }
});

test('reading failure details and the written fallback remain available when speech is unsupported', async () => {
  const view = createContext();
  view.context.window.speechSynthesis = undefined;
  view.context.planningRequest = async () => { throw new Error('Carnet indisponible (simulation).'); };
  view.element('senior-louis-command').value = 'Lis mon carnet.';
  view.context.askLouis('senior-louis');
  await flush();
  const status = view.element('senior-louis-welcome-status').textContent;
  assert.match(status, /Carnet indisponible/);
  assert.match(status, /La voix n’est pas disponible/);
  assert.equal(view.element('senior-louis-written-controls').open, true);
  assert.equal(view.utterances.length, 0);
  assert.equal(view.recognitions.length, 0);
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
  view.element('senior-louis-command').value = 'Merci Lia.';
  view.context.askLouis('senior-louis');
  assert.match(view.utterances.at(-1).text, /Avec plaisir/);
  view.element('senior-louis-command').value = 'Au revoir Lia.';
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
  view.element('senior-louis-last-heard').value = 'Nouvelle demande.';
  view.context.reusePhrase('senior-louis');
  assert.equal(view.element('senior-louis-command').value, 'Lis mes messages.');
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

test('stopping, hiding, closing Lia or changing account prevents delayed speech and stale listening results', () => {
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
  assert.equal(view.utterances[0].text, 'Bonjour. Je suis Lia.');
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

test('one device preparation action reports each result and preserves refusals', async () => {
  const view = createContext();
  const accesses = [];
  view.context.navigator.mediaDevices.getUserMedia = async options => {
    accesses.push(options.audio ? 'microphone' : 'camera');
    if (options.video) throw new Error('Caméra refusée');
    return { getTracks: () => [{ stop() { accesses.push('stopped'); } }] };
  };
  view.context.navigator.geolocation.getCurrentPosition = resolve => {
    accesses.push('localisation');
    resolve({});
  };
  view.context.proposePermissions(view.context.connectedUser);
  assert.deepEqual(accesses, []);
  await view.context.preparePermissions();
  assert.deepEqual(accesses, ['microphone', 'camera', 'localisation', 'stopped']);
  assert.equal(view.values.get('generation-liaison-louis-micro-senior-1'), 'true');
  assert.match(view.element('device-permission-intro-status').textContent, /Microphone : autorisé.*Caméra : refusé ou indisponible.*Localisation : autorisé/);
  assert.equal(view.element('device-permission-intro').hidden, true);
  assert.equal(view.values.get('generation-liaison-device-intro-senior-1'), 'done');
  assert.match(view.toasts[0][0], /Caméra : refusé ou indisponible/);
  assert.equal(view.toasts[0][1], false);
  view.context.proposePermissions(view.context.connectedUser);
  assert.equal(view.element('device-permission-intro').hidden, true);
});

test('completed device preparation is remembered separately for every supported account role', async () => {
  for (const role of ['senior', 'aidant', 'pro', 'staff', 'establishment']) {
    const user = { id: `${role}-account`, role, isPremium: true };
    const view = createContext(user);
    view.context.proposePermissions(user);
    assert.equal(view.element('device-permission-intro').hidden, false);
    await view.context.preparePermissions();
    assert.equal(view.element('device-permission-intro').hidden, true);
    assert.equal(view.values.get(`generation-liaison-device-intro-${user.id}`), 'done');
    view.context.proposePermissions(user);
    assert.equal(view.element('device-permission-intro').hidden, true);
  }
});

test('device preparation stays specific to the account when the session changes', async () => {
  const view = createContext();
  let resolveCamera;
  view.context.navigator.mediaDevices.getUserMedia = options => options.video
    ? new Promise(resolve => { resolveCamera = resolve; })
    : Promise.resolve({ getTracks: () => [] });
  view.context.proposePermissions(view.context.connectedUser);
  const pending = view.context.preparePermissions();
  const other = { id: 'other-account', role: 'aidant' };
  view.context.connectedUser = other;
  view.context.proposePermissions(other);
  resolveCamera({ getTracks: () => [] });
  await pending;
  assert.equal(view.element('device-permission-intro').hidden, false);
  assert.equal(view.values.has('generation-liaison-device-intro-senior-1'), false);
  assert.equal(view.values.has('generation-liaison-device-intro-other-account'), false);
  assert.equal(view.toasts.length, 0);
});

test('finishing while preparation is pending cannot enable the microphone later', async () => {
  const view = createContext();
  let resolveMicrophone;
  let stopped = false;
  view.context.navigator.mediaDevices.getUserMedia = options => options.audio
    ? new Promise(resolve => { resolveMicrophone = resolve; })
    : Promise.resolve({ getTracks: () => [] });
  view.context.proposePermissions(view.context.connectedUser);
  const pending = view.context.preparePermissions();
  view.context.finishPermissions();
  resolveMicrophone({ getTracks: () => [{ stop() { stopped = true; } }] });
  await pending;
  assert.equal(stopped, true);
  assert.equal(view.values.get('generation-liaison-louis-micro-senior-1'), 'false');
  assert.equal(view.element('device-permission-intro').hidden, true);
});
