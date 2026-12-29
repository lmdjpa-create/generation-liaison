const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
const warningHelpers = source.slice(source.indexOf('    function afficherAvertissementDicteeTache('),
  source.indexOf('    function dicterTache(role'));

test('only the proposed caregiver can respond and stale controls cannot submit', async () => {
  const elements = new Map(), requests = [];
  function makeElement() {
    return {
      textContent: '', children: [], events: {}, disabled: false,
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      setAttribute() {}, addEventListener(type, handler) { this.events[type] = handler; }
    };
  }
  const element = id => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  const tasks = [
    { id: 'one', title: 'Courses', assigned: true, assignmentStatus: 'pending', assignmentProposalId: 'proposal' },
    { id: 'two', title: 'Repas', assigned: true, assignmentStatus: 'pending', assignmentProposalId: null }
  ];
  const context = {
    sharedTasksLoadId: 0,
    document: { getElementById: element, createElement: makeElement },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    dateCheckinBienEtre: () => '2028-02-29',
    planningRequest: async (url, options) => { requests.push({ url, options }); return { tasks }; }
  };
  const start = source.indexOf('    function afficherSemaineTaches(tasks, today)');
  const end = source.indexOf('    async function chargerTachesIntervenant()', start);
  vm.runInNewContext(source.slice(start, end), context);
  await context.chargerTachesPartagees('aidant');
  const rows = element('aidant-tasks-list').children;
  assert.equal(rows[0].children[7].textContent, 'Proposition en attente de réponse');
  assert.equal(rows[0].children[9].textContent, 'Accepter la tâche');
  assert.equal(rows[0].children[10].textContent, 'Refuser la tâche');
  assert.equal(rows[1].children.length, 9);
  const stale = rows[0].children[10];
  await rows[0].children[9].events.click();
  assert.equal(requests[1].url, '/api/shared-tasks/one/respond');
  assert.equal(requests[1].options.body.proposalId, 'proposal');
  assert.equal(requests[1].options.body.decision, 'accept');
  await stale.events.click();
  assert.equal(requests.length, 3);
  await element('aidant-tasks-list').children[0].children[10].events.click();
  assert.equal(requests[3].options.body.decision, 'decline');
});

test('shared task loads clear old data and ignore responses from an earlier profile', async () => {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      textContent: '', value: '', maxLength: 1200, open: false, children: [],
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      setAttribute() {}, addEventListener() {}, reset() {}
    });
    return elements.get(id);
  }
  let resolveFirst;
  let calls = 0;
  const context = {
    sharedTasksLoadId: 0, sharedTasksContextRevision: 0, keyContactsLoadId: 0, shoppingListRevision: 0, shoppingListLoaded: false,
    emergencyPassportRevision: 0, annulerDicteeTache() {}, annulerPropositionTache() {},
    shoppingListServerRevision: 0, shoppingListSavedContent: '',
    sharedShoppingListLoadIds: { aidant: 0, pro: 0 },
    sharedShoppingListIntervals: { senior: null, aidant: null, pro: null },
    sharedShoppingListLoading: { aidant: false, pro: false },
    clearInterval() {},
    window: { generationLiaisonTranslate: value => value, generationLiaisonTranslateError: (message, fallback) => message || fallback },
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    document: { getElementById: element, createElement: () => element(Symbol()) },
    dateCheckinBienEtre: () => '2028-02-28',
    planningRequest: () => {
      calls++;
      if (calls === 1) return new Promise(resolve => { resolveFirst = resolve; });
      if (calls === 2) return Promise.resolve({ tasks: [{ id: 'new', title: 'Nouvelle tâche', completed: false }] });
      return Promise.reject(new Error('Accès retiré'));
    }
  };
  const start = source.indexOf('    function actualiserCompteurNoteTache(role)');
  const end = source.indexOf('    async function seniorLinksRequest', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(`${source.slice(start, end)}
    globalThis.resetTasks = reinitialiserTachesPartagees;
    globalThis.loadTasks = chargerTachesPartagees;`, context);
  const first = context.loadTasks('aidant');
  element('aidant-task-note').value = 'Note privée';
  element('aidant-task-note-details').open = true;
  context.resetTasks();
  assert.equal(element('aidant-task-submit').disabled, false);
  assert.equal(element('aidant-task-note').value, '');
  assert.equal(element('aidant-task-note-count').textContent, 'Caractères utilisés : 0 / 1200');
  assert.equal(element('aidant-task-note-details').open, false);
  await context.loadTasks('aidant');
  resolveFirst({ tasks: [{ id: 'old', title: 'Ancien profil', completed: false }] });
  await first;
  assert.equal(element('aidant-tasks-list').children.length, 1);
  assert.equal(element('aidant-tasks-list').children[0].children[0].textContent, 'Nouvelle tâche');
  assert.match(element('aidant-tasks-week').children[3].textContent, /Nouvelle tâche/);
  await context.loadTasks('aidant');
  assert.equal(element('aidant-tasks-list').children.length, 0);
  assert.equal(element('aidant-tasks-week').children.length, 0);
  assert.equal(element('aidant-tasks-status').textContent, 'Accès retiré');
});

test('weekly coordination includes only upcoming dates and flags unassigned and pending tasks at any date', () => {
  const container = { children: [], replaceChildren(...children) { this.children = children; } };
  const context = {
    document: { getElementById: () => container },
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' },
    makeTextElement: (tag, text) => ({ tag, textContent: text })
  };
  const start = source.indexOf('    function afficherSemaineTaches(tasks, today)');
  const end = source.indexOf('    async function chargerTachesPartagees(role)', start);
  vm.runInNewContext(source.slice(start, end), context);
  context.afficherSemaineTaches([
    { title: 'Aujourd’hui', dueDate: '2028-02-28', assigned: true, assignmentStatus: 'accepted' },
    { title: 'Fin de période', dueDate: '2028-03-05', assigned: true, assignmentStatus: 'pending' },
    { title: 'Plus tard', dueDate: '2028-03-06', assigned: true, assignmentStatus: 'accepted' },
    { title: 'Sans date', assigned: false },
    { title: 'En retard', dueDate: '2028-02-27', assigned: false },
    { title: 'Terminée', dueDate: '2028-02-28', completed: true, assigned: false }
  ], '2028-02-28');
  assert.match(container.children[1].textContent, /Aujourd’hui/);
  assert.match(container.children[1].textContent, /Fin de période/);
  assert.doesNotMatch(container.children[1].textContent, /Plus tard|Sans date|En retard|Terminée/);
  assert.match(container.children[3].textContent, /Fin de période.*Proposition en attente/);
  assert.match(container.children[3].textContent, /Sans date/);
  assert.match(container.children[3].textContent, /En retard/);
  assert.doesNotMatch(container.children[3].textContent, /Aujourd’hui|Terminée/);
});

test('Lia opens the existing task form without changing or creating a task', () => {
  const elements = new Map(), screens = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', open: false, focused: false,
      classList: { contains: () => screens.at(-1) === id.replace('screen-', '') },
      focus() { this.focused = true; }
    });
    return elements.get(id);
  };
  const context = {
    connectedUser: { role: 'aidant' }, activeSeniorProfileId: '',
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text },
    switchScreen: screen => screens.push(screen), actualiserPersonneTacheAidant() {}
  };
  const start = source.indexOf('    function ouvrirPreparationTacheLouis()');
  const end = source.indexOf('    function preparerQuestionLouis(prefix)', start);
  vm.runInNewContext(source.slice(start, end), context);
  element('aidant-task-title').value = 'Texte conservé';
  context.ouvrirPreparationTacheLouis();
  assert.equal(screens.length, 0);
  assert.match(element('personal-louis-status').textContent, /Sélectionnez/);
  context.activeSeniorProfileId = 'senior-1';
  context.connectedUser = { role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'pending' };
  context.ouvrirPreparationTacheLouis();
  assert.equal(screens.length, 0);
  context.connectedUser.guardianVerificationStatus = 'approved';
  context.ouvrirPreparationTacheLouis();
  assert.equal(screens.at(-1), 'aidant');
  assert.equal(element('aidant-tasks-details').open, true);
  assert.equal(element('aidant-task-title').value, 'Texte conservé');
  assert.equal(element('aidant-task-title').focused, true);
  context.connectedUser = { role: 'senior' };
  context.ouvrirPreparationTacheLouis();
  assert.equal(screens.at(-1), 'senior-pro');
  assert.equal(element('senior-tasks-details').open, true);
  context.connectedUser = { role: 'pro' };
  context.ouvrirPreparationTacheLouis();
  assert.equal(screens.length, 2);
});

test('Lia copies a request only to an empty task note without sending or overwriting', () => {
  for (const role of ['senior', 'aidant']) {
    const elements = new Map(), screens = [];
    const element = id => {
      if (!elements.has(id)) elements.set(id, {
        value: '', textContent: '', open: false, focused: false,
        classList: { contains: () => screens.at(-1) === id.replace('screen-', '') },
        focus() { this.focused = true; }, dispatchEvent(event) { this.lastEvent = event.type; }
      });
      return elements.get(id);
    };
    const context = {
      connectedUser: { id: 'alice', role }, activeSeniorProfileId: 'senior-1', taskDictation: null, Event,
      document: { getElementById: element },
      window: { generationLiaisonTranslate: text => text },
      switchScreen: screen => screens.push(screen), actualiserPersonneTacheAidant() {}
    };
    const start = source.indexOf('    function ouvrirPreparationTacheLouis()');
    const end = source.indexOf('    function preparerQuestionLouis(prefix)', start);
    vm.runInNewContext(source.slice(start, end), context);
    const prefix = role === 'senior' ? 'senior-louis' : 'personal-louis';
    const input = element(`${prefix}-message`), note = element(`${role}-task-note`);
    const status = element(`${prefix}-status`);
    context.copierDemandeVersTacheLouis();
    assert.match(status.textContent, /Écrivez/);
    input.value = 'Préparer une promenade';
    note.value = 'Ancienne note';
    context.copierDemandeVersTacheLouis();
    assert.equal(note.value, 'Ancienne note');
    assert.match(status.textContent, /conservée/);
    assert.equal(screens.length, 0);
    note.value = '';
    context.taskDictation = { taskRole: role };
    context.copierDemandeVersTacheLouis();
    assert.match(status.textContent, /Arrêtez la dictée/);
    assert.equal(screens.length, 0);
    context.taskDictation = null;
    if (role === 'aidant') {
      context.activeSeniorProfileId = '';
      context.copierDemandeVersTacheLouis();
      assert.equal(note.value, '');
      assert.equal(screens.length, 0);
      context.activeSeniorProfileId = 'senior-1';
    }
    context.copierDemandeVersTacheLouis();
    assert.equal(note.value, input.value);
    assert.equal(note.lastEvent, 'input');
    assert.equal(note.focused, true);
    assert.equal(element(`${role}-task-note-details`).open, true);
    assert.match(element(`${role}-task-suggest-status`).textContent, /sans créer de tâche ni envoyer/);
    assert.equal(screens.length, 1);
  }
});

test('Lia confirms optional web search and sends only the current request', async () => {
  for (const prefix of ['senior-louis', 'staff-louis', 'personal-louis']) {
    const checkbox = source.match(new RegExp(`<input[^>]*id="${prefix}-web-search"[^>]*>`));
    assert.ok(checkbox, `Missing search choice for ${prefix}`);
    assert.doesNotMatch(checkbox[0], /\bchecked\b/);
  }
  const elements = new Map(), requests = [], confirmations = [];
  let apiResult = { sources: [{ title: 'Source', url: 'https://example.test' }] };
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', checked: false, disabled: false
    });
    return elements.get(id);
  };
  const context = {
    connectedUser: { id: 'alice', role: 'senior', isPremium: true },
    authenticatedViewRevision: 1,
    louisProfileRevisions: { 'senior-louis': 1 },
    activeSeniorProfileId: '',
    document: { getElementById: element },
    window: {
      generationLiaisonTranslate: text => text,
      generationLiaisonTranslateError: message => message,
      confirm: message => { confirmations.push(message); return true; }
    },
    planningRequest: async (url, options) => { requests.push({ url, options }); return apiResult; },
    effacerApercuLouis() {},
    chargerConversationLouis: async () => {}
  };
  element('senior-louis-message').value = 'Quelle est la dernière information publique ?';
  element('senior-louis-web-search').checked = true;
  element('senior-louis-suggest-next-step').checked = true;
  const start = source.indexOf('    async function envoyerLouis(prefix)');
  const end = source.indexOf('    async function chargerProfilLouisPersonnel()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(`${source.slice(start, end)}
    globalThis.sendPersonalRequest = envoyerLouis;`, context);

  await context.sendPersonalRequest('senior-louis');

  assert.match(confirmations[0], /autoriser une recherche sur Internet/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/assistant/message');
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].options.body)), {
    message: 'Quelle est la dernière information publique ?',
    includeTodayContext: false,
    includePreviousContext: false,
    suggestNextStep: true,
    webSearch: true
  });
  assert.equal(element('senior-louis-message').value, '');
  assert.equal(element('senior-louis-web-search').checked, false);
  assert.equal(element('senior-louis-status').textContent, 'Réponse de Lia reçue.');

  element('senior-louis-message').value = 'Une autre demande';
  element('senior-louis-web-search').checked = true;
  element('senior-louis-include-previous').checked = true;
  await context.sendPersonalRequest('senior-louis');
  assert.equal(requests.length, 1);
  assert.match(element('senior-louis-status').textContent, /décochez le résumé du jour/);

  element('senior-louis-include-previous').checked = false;
  element('senior-louis-message').value = 'Réponse sans source';
  element('senior-louis-web-search').checked = true;
  apiResult = { sources: [] };
  await context.sendPersonalRequest('senior-louis');
  assert.equal(requests.length, 2);
  assert.match(element('senior-louis-status').textContent, /Aucune source Internet/);

  element('senior-louis-message').value = 'Texte modifié pendant la confirmation';
  element('senior-louis-web-search').checked = true;
  context.window.confirm = () => {
    element('senior-louis-web-search').checked = false;
    return true;
  };
  await context.sendPersonalRequest('senior-louis');
  assert.equal(requests.length, 2);
  assert.match(element('senior-louis-status').textContent, /a changé/);
});

test('Lia renders only HTTPS sources as safe clickable text', () => {
  const sourceStart = source.indexOf('    function ajouterSourcesAssistant(container, sources)');
  const sourceEnd = source.indexOf('    function renderVisitProgress(container, progress)', sourceStart);
  assert.ok(sourceStart >= 0 && sourceEnd > sourceStart);
  const makeElement = tag => ({
    tag,
    children: [],
    append(...children) { this.children.push(...children); }
  });
  const container = makeElement('container');
  const context = {
    document: { createElement: makeElement },
    URL,
    window: { generationLiaisonTranslate: text => text },
    makeTextElement: (tag, text) => ({ tag, textContent: text })
  };
  vm.runInNewContext(`${source.slice(sourceStart, sourceEnd)}
    globalThis.renderSources = ajouterSourcesAssistant;`, context);
  context.renderSources(container, [
    { title: '<img src=x onerror=alert(1)>', url: 'https://example.test/article' },
    { title: 'Unsafe', url: 'javascript:alert(1)' },
    { title: 'Credential URL', url: 'https://user:pass@example.test/private' },
    { title: 'Insecure', url: 'http://example.test/article' }
  ]);
  const section = container.children[0];
  const links = section.children[1].children;
  assert.equal(links.length, 1);
  assert.equal(links[0].children[0].href, 'https://example.test/article');
  assert.equal(links[0].children[0].textContent, '<img src=x onerror=alert(1)> — example.test');
  assert.equal(links[0].children[0].target, '_blank');
  assert.equal(links[0].children[0].rel, 'noopener noreferrer');
});

test('caregiver task context shows only the current selected person', () => {
  const person = { textContent: '' };
  const select = { selectedOptions: [{ value: 'one', text: 'Anne <Dupont>' }] };
  const context = {
    connectedUser: { role: 'aidant' }, activeSeniorProfileId: 'one',
    window: { generationLiaisonTranslate: text => text },
    document: { getElementById: id => id === 'aidant-senior-select' ? select : person }
  };
  const start = source.indexOf('    function actualiserPersonneTacheAidant()');
  const end = source.indexOf('    async function ajouterTachePartagee(role, event)', start);
  vm.runInNewContext(source.slice(start, end), context);
  context.actualiserPersonneTacheAidant();
  assert.equal(person.textContent, 'Tâches pour : Anne <Dupont>');
  context.activeSeniorProfileId = 'two';
  context.actualiserPersonneTacheAidant();
  assert.match(person.textContent, /Aucune personne/);
  select.selectedOptions = [{ value: 'two', text: 'Benoît' }];
  context.actualiserPersonneTacheAidant();
  assert.equal(person.textContent, 'Tâches pour : Benoît');
  context.connectedUser = null;
  context.actualiserPersonneTacheAidant();
  assert.match(person.textContent, /Aucune personne/);
});

test('Lia preparation keeps existing text and never sends the question', () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', focus() {} });
    return elements.get(id);
  };
  const context = {
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text }
  };
  const start = source.indexOf('    function preparerQuestionLouis(prefix)');
  const end = source.indexOf('    async function envoyerLouis(prefix)', start);
  vm.runInNewContext(source.slice(start, end), context);
  element('personal-louis-guide').value = 'questions';
  context.preparerQuestionLouis('personal-louis');
  const input = element('personal-louis-message');
  assert.match(input.value, /liste de questions/);
  assert.match(element('personal-louis-status').textContent, /non envoyée/);
  input.value = 'Mon texte personnel';
  context.preparerQuestionLouis('personal-louis');
  assert.equal(input.value, 'Mon texte personnel');
  assert.match(element('personal-louis-status').textContent, /conservée/);
  input.value = '';
  element('personal-louis-guide').value = 'organisation';
  context.preparerQuestionLouis('personal-louis');
  assert.match(input.value, /organiser cette activité/);
  input.value = '';
  element('personal-louis-guide').value = 'message';
  context.preparerQuestionLouis('personal-louis');
  assert.match(input.value, /message simple à relire/);
  for (const prefix of ['senior-louis', 'personal-louis', 'staff-louis']) {
    assert.match(source, new RegExp(`<select id="${prefix}-guide">`));
    element(`${prefix}-message`).value = '';
    element(`${prefix}-guide`).value = 'verification';
    context.preparerQuestionLouis(prefix);
    assert.match(element(`${prefix}-message`).value, /liste de points à vérifier, sans effectuer d’action/);
    assert.match(element(`${prefix}-status`).textContent, /non envoyée/);
    element(`${prefix}-message`).value = 'Texte à conserver';
    context.preparerQuestionLouis(prefix);
    assert.equal(element(`${prefix}-message`).value, 'Texte à conserver');
  }
});

test('Lia keeps edits made during a request and ignores a response from an earlier session', async () => {
  const elements = new Map(), pending = [], reloads = [], confirmations = [];
  let accept = false;
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', disabled: false, checked: false });
    return elements.get(id);
  };
  const context = {
    connectedUser: { id: 'alice', role: 'aidant', isPremium: true }, authenticatedViewRevision: 1, louisProfileRevisions: {}, activeSeniorProfileId: 'senior-1',
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message,
      confirm: text => { confirmations.push(text); return accept; } },
    planningRequest: (url, options) => new Promise(resolve => pending.push({ resolve, options })),
    effacerApercuLouis() {},
    chargerConversationLouis: async prefix => reloads.push(prefix)
  };
  const start = source.indexOf('    async function envoyerLouis(prefix)');
  const end = source.indexOf('    async function chargerProfilLouisPersonnel()', start);
  vm.runInNewContext(source.slice(start, end), context);
  const input = element('personal-louis-message'), send = element('personal-louis-send');
  element('personal-louis-suggest-next-step').checked = true;
  input.value = 'Première question';
  await context.envoyerLouis('personal-louis');
  assert.equal(pending.length, 0);
  assert.equal(input.value, 'Première question');
  assert.match(element('personal-louis-status').textContent, /Envoi annulé/);
  assert.match(confirmations[0], /OpenAI.*sans résumé ni message précédent/);
  accept = true;
  const first = context.envoyerLouis('personal-louis');
  assert.equal(pending[0].options.body.includeTodayContext, false);
  assert.equal(pending[0].options.body.includePreviousContext, false);
  assert.equal(pending[0].options.body.suggestNextStep, true);
  input.value = 'Autre question en préparation';
  pending[0].resolve({});
  await first;
  assert.equal(input.value, 'Autre question en préparation');
  assert.deepEqual(reloads, ['personal-louis']);
  element('personal-louis-share-today').checked = true;
  element('personal-louis-include-previous').checked = true;
  element('personal-louis-suggest-next-step').checked = false;
  const second = context.envoyerLouis('personal-louis');
  assert.match(confirmations.at(-1), /jusqu’aux deux derniers messages et le résumé autorisé.*OpenAI/);
  assert.equal(pending[1].options.body.includeTodayContext, true);
  assert.equal(pending[1].options.body.includePreviousContext, true);
  assert.equal(pending[1].options.body.suggestNextStep, false);
  context.activeSeniorProfileId = 'senior-2';
  pending[1].resolve({});
  await second;
  assert.equal(element('personal-louis-share-today').checked, false);
  assert.equal(element('personal-louis-include-previous').checked, false);
  assert.match(element('personal-louis-status').textContent, /précédemment sélectionnée/);
  assert.equal(reloads.length, 1);
  input.value = 'Question précédente';
  const third = context.envoyerLouis('personal-louis');
  context.authenticatedViewRevision++;
  context.connectedUser = { id: 'bob', isPremium: true };
  input.value = 'Question du nouveau compte';
  send.disabled = false;
  pending[2].resolve({});
  await third;
  assert.equal(input.value, 'Question du nouveau compte');
  assert.equal(send.disabled, false);
  assert.equal(reloads.length, 1);
});

test('Lia does not send if the selected person, question or initiative choice changes during confirmation', async () => {
  const elements = new Map(), requests = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', disabled: false, checked: false });
    return elements.get(id);
  };
  const context = {
    connectedUser: { id: 'alice', role: 'aidant', isPremium: true }, authenticatedViewRevision: 1,
    louisProfileRevisions: {}, activeSeniorProfileId: 'one',
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, confirm: () => { context.activeSeniorProfileId = 'two'; return true; } },
    planningRequest: (...args) => requests.push(args)
  };
  const start = source.indexOf('    async function envoyerLouis(prefix)');
  const end = source.indexOf('    async function chargerProfilLouisPersonnel()', start);
  vm.runInNewContext(source.slice(start, end), context);
  element('personal-louis-message').value = 'Préparer une visite';
  await context.envoyerLouis('personal-louis');
  assert.equal(requests.length, 0);
  assert.match(element('personal-louis-status').textContent, /personne sélectionnée a changé/);
  context.window.confirm = () => { element('personal-louis-message').value = 'Nouvelle demande'; return true; };
  await context.envoyerLouis('personal-louis');
  assert.equal(requests.length, 0);
  assert.equal(element('personal-louis-message').value, 'Nouvelle demande');
  context.window.confirm = () => {
    element('personal-louis-suggest-next-step').checked = true;
    return true;
  };
  element('personal-louis-suggest-next-step').checked = false;
  await context.envoyerLouis('personal-louis');
  assert.equal(requests.length, 0);
  assert.match(element('personal-louis-status').textContent, /personne sélectionnée a changé/);
  context.window.confirm = () => {
    element('personal-louis-include-previous').checked = true;
    return true;
  };
  element('personal-louis-include-previous').checked = false;
  await context.envoyerLouis('personal-louis');
  assert.equal(requests.length, 0);
  assert.match(element('personal-louis-status').textContent, /personne sélectionnée a changé/);
});

test('a late Lia conversation cannot reveal messages after a session change', async () => {
  const elements = new Map(), pending = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      textContent: '', children: [], replaceChildren(...children) { this.children = children; }
    });
    return elements.get(id);
  };
  const context = {
    connectedUser: { id: 'alice', isPremium: true }, authenticatedViewRevision: 1, louisProfileRevisions: {},
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    planningRequest: () => new Promise(resolve => pending.push(resolve))
  };
  const start = source.indexOf('    async function chargerConversationLouis(prefix)');
  const end = source.indexOf('    async function lireLouisAujourdhui(prefix)', start);
  vm.runInNewContext(source.slice(start, end), context);
  const loading = context.chargerConversationLouis('personal-louis');
  context.authenticatedViewRevision++;
  context.connectedUser = { id: 'bob' };
  pending[0]({ messages: [{ role: 'user', content: 'Contenu privé' }] });
  await loading;
  assert.equal(element('personal-louis-messages').children.length, 0);
});

test('adding a task preserves edits, prevents duplicates and retains errors', async () => {
  const elements = new Map(), pending = [], reloads = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', disabled: false });
    return elements.get(id);
  };
  const context = {
    sharedTasksContextRevision: 0, taskDictation: null, connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'senior-1',
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    annulerDicteeTache() {}, annulerPropositionTache() {},
    planningRequest: (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject })),
    chargerTachesPartagees: async role => reloads.push(role)
  };
  const start = source.indexOf('    async function ajouterTachePartagee(role, event)');
  const end = source.indexOf('    function configurerFormulairesCoordination()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(warningHelpers + source.slice(start, end), context);
  const event = { preventDefault() {} };
  const title = element('aidant-task-title'), date = element('aidant-task-date');
  const button = element('aidant-task-submit'), status = element('aidant-task-submit-status');
  title.value = 'Acheter du pain';
  date.value = '2028-07-15';
  for (const target of ['title', 'note']) {
    context.taskDictation = { taskRole: 'aidant', taskTarget: target };
    await context.ajouterTachePartagee('aidant', event);
    assert.equal(pending.length, 0);
    assert.equal(title.value, 'Acheter du pain');
    assert.match(status.textContent, /Arrêtez la dictée/);
    assert.equal(button.disabled, false);
    context.effacerAvertissementsDicteeTache(context.taskDictation);
    assert.equal(status.textContent, '');
  }
  context.taskDictation = null;
  const first = context.ajouterTachePartagee('aidant', event);
  await context.ajouterTachePartagee('aidant', event);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].options.body.title, 'Acheter du pain');
  assert.equal(pending[0].options.body.dueDate, '2028-07-15');
  title.value = 'Acheter du lait';
  pending[0].resolve({});
  await first;
  assert.equal(title.value, 'Acheter du lait');
  assert.equal(date.value, '2028-07-15');
  assert.match(status.textContent, /modifications restent à ajouter/);
  assert.deepEqual(reloads, ['aidant']);
  assert.equal(button.disabled, false);

  const failed = context.ajouterTachePartagee('aidant', event);
  pending[1].reject(new Error('Connexion impossible'));
  await failed;
  assert.equal(title.value, 'Acheter du lait');
  assert.match(status.textContent, /Connexion impossible/);
  assert.match(status.textContent, /actualisez la liste.*avant de réessayer/);
  assert.equal(button.disabled, false);
  const saved = context.ajouterTachePartagee('aidant', event);
  pending[2].resolve({});
  await saved;
  assert.equal(title.value, '');
  assert.equal(date.value, '');
  assert.equal(status.textContent, 'Tâche ajoutée.');
  title.value = 'Rendez-vous';
  date.value = '2028-07-15';
  const dateEdit = context.ajouterTachePartagee('aidant', event);
  date.value = '2028-07-16';
  pending[3].resolve({});
  await dateEdit;
  assert.equal(title.value, 'Rendez-vous');
  assert.equal(date.value, '2028-07-16');
  const invalid = context.ajouterTachePartagee('aidant', event);
  pending[4].reject(Object.assign(new Error('Date invalide'), { status: 400 }));
  await invalid;
  assert.equal(status.textContent, 'Date invalide');
  const serverError = context.ajouterTachePartagee('aidant', event);
  pending[5].reject(Object.assign(new Error('Erreur serveur'), { status: 500 }));
  await serverError;
  assert.match(status.textContent, /Erreur serveur.*actualisez la liste/);
});

test('a late task save cannot alter another senior profile or re-enable its pending save', async () => {
  const elements = new Map(), pending = [], reloads = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', disabled: false });
    return elements.get(id);
  };
  const context = {
    sharedTasksContextRevision: 0, taskDictation: null, connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'senior-1',
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    annulerDicteeTache() {}, annulerPropositionTache() {},
    planningRequest: () => new Promise(resolve => pending.push(resolve)),
    chargerTachesPartagees: async role => reloads.push(role)
  };
  const start = source.indexOf('    async function ajouterTachePartagee(role, event)');
  const end = source.indexOf('    function configurerFormulairesCoordination()', start);
  vm.runInNewContext(warningHelpers + source.slice(start, end), context);
  const event = { preventDefault() {} };
  const title = element('aidant-task-title'), button = element('aidant-task-submit');
  title.value = 'Ancien profil';
  const old = context.ajouterTachePartagee('aidant', event);
  context.sharedTasksContextRevision++;
  context.activeSeniorProfileId = 'senior-2';
  button.disabled = false;
  title.value = 'Nouveau profil';
  const current = context.ajouterTachePartagee('aidant', event);
  pending[0]({});
  await old;
  assert.equal(title.value, 'Nouveau profil');
  assert.equal(button.disabled, true);
  assert.equal(reloads.length, 0);
  pending[1]({});
  await current;
  assert.equal(title.value, '');
  assert.equal(button.disabled, false);
  assert.deepEqual(reloads, ['aidant']);
});

test('AI task suggestions require confirmation and explicit application and reject stale results', async () => {
  const elements = new Map(), pending = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', disabled: false, hidden: false, open: false,
      dispatchEvent() {}, focus() {}
    });
    return elements.get(id);
  };
  let confirmed = false;
  const confirmations = [];
  const context = {
    taskSuggestionRevision: 0, taskSuggestion: null, taskDictation: null,
    connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'senior-1',
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message,
      generationLiaisonLocale: () => 'fr-FR',
      generationLiaisonFormatDate(date, options) { return new Intl.DateTimeFormat(this.generationLiaisonLocale(), options).format(date); },
      confirm: message => { confirmations.push(message); return confirmed; } },
    Event: class { constructor(type) { this.type = type; } },
    annulerDicteeTache() {},
    planningRequest: (url, options) => new Promise(resolve => pending.push({ url, options, resolve }))
  };
  const start = source.indexOf('    function annulerPropositionTache()');
  const end = source.indexOf('    function annulerDicteeMessage()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(warningHelpers + source.slice(start, end), context);
  const title = element('aidant-task-title'), date = element('aidant-task-date');
  const button = element('aidant-task-suggest'), result = element('aidant-task-suggest-result');
  element('aidant-tasks-details').open = true;
  title.value = 'Pain demain';
  date.value = '2028-07-14';
  for (const target of ['title', 'note']) {
    context.taskDictation = { taskRole: 'aidant', taskTarget: target };
    await context.proposerTache('aidant');
    assert.equal(pending.length, 0);
    assert.equal(confirmations.length, 0);
    assert.match(element('aidant-task-suggest-status').textContent, /Arrêtez la dictée/);
    assert.equal(context.taskDictation.taskTarget, target);
    context.effacerAvertissementsDicteeTache(context.taskDictation);
    assert.equal(element('aidant-task-suggest-status').textContent, '');
  }
  context.taskDictation = null;
  await context.proposerTache('aidant');
  assert.equal(pending.length, 0);
  confirmed = true;
  const first = context.proposerTache('aidant');
  assert.equal(pending[0].url, '/api/shared-tasks/suggestion');
  assert.equal(pending[0].options.body.text, 'Pain demain');
  assert.equal(pending[0].options.body.confirmed, true);
  pending[0].resolve({ suggestion: { title: 'Acheter du pain', dueDate: '2028-07-16' } });
  await first;
  assert.equal(result.hidden, false);
  assert.equal(element('aidant-task-suggest-date').textContent, 'Date proposée : 16 juillet 2028 (à vérifier)');
  assert.equal(title.value, 'Pain demain');
  assert.equal(date.value, '2028-07-14');
  context.window.generationLiaisonLocale = () => 'en-US';
  context.window.generationLiaisonTranslate = text => ({
    'Date proposée : {date} (à vérifier)': 'Suggested date: {date} (check it)',
    'Vérifiez la proposition avant de l’utiliser.': 'Check the suggestion before using it.',
    'Aucune date proposée : votre date reste inchangée.': 'No date suggested: your date remains unchanged.'
  })[text] || text;
  context.actualiserLanguePropositionTache();
  assert.equal(element('aidant-task-suggest-date').textContent, 'Suggested date: July 16, 2028 (check it)');
  assert.equal(element('aidant-task-suggest-status').textContent, 'Check the suggestion before using it.');
  assert.equal(title.value, 'Pain demain');
  assert.equal(date.value, '2028-07-14');
  context.window.generationLiaisonLocale = () => 'fr-FR';
  context.window.generationLiaisonTranslate = text => text;
  context.actualiserLanguePropositionTache();
  assert.equal(element('aidant-task-suggest-date').textContent, 'Date proposée : 16 juillet 2028 (à vérifier)');
  context.appliquerPropositionTache('aidant');
  assert.equal(title.value, 'Acheter du pain');
  assert.equal(date.value, '2028-07-16');
  assert.equal(result.hidden, true);

  const old = context.proposerTache('aidant');
  context.annulerPropositionTache();
  title.value = 'Acheter du lait';
  const current = context.proposerTache('aidant');
  pending[1].resolve({ suggestion: { title: 'Ancien', dueDate: null } });
  await old;
  assert.equal(button.disabled, true);
  assert.equal(result.hidden, true);
  pending[2].resolve({ suggestion: { title: 'Lait', dueDate: null } });
  await current;
  context.appliquerPropositionTache('aidant');
  assert.equal(title.value, 'Lait');
  assert.equal(date.value, '2028-07-16');
  const staleProfile = context.proposerTache('aidant');
  context.activeSeniorProfileId = 'senior-2';
  pending[3].resolve({ suggestion: { title: 'Profil précédent', dueDate: null } });
  await staleProfile;
  assert.equal(result.hidden, true);
  assert.equal(title.value, 'Lait');
  const note = element('aidant-task-note');
  note.value = 'Penser à prendre du lait, ' + 'car il en manque. '.repeat(12);
  const staleNote = context.proposerTache('aidant');
  assert.match(confirmations.at(-1), /La note, et non le titre/);
  assert.equal(pending[4].options.body.text, note.value);
  note.value += ' Autre détail.';
  pending[4].resolve({ suggestion: { title: 'Ancienne note', dueDate: null } });
  await staleNote;
  assert.equal(result.hidden, true);
  const noteRequest = context.proposerTache('aidant');
  pending[5].resolve({ suggestion: { title: 'Acheter du lait', dueDate: null } });
  await noteRequest;
  assert.equal(element('aidant-task-suggest-date').textContent, 'Aucune date proposée : votre date reste inchangée.');
  context.window.generationLiaisonTranslate = text => text === 'Aucune date proposée : votre date reste inchangée.'
    ? 'No date suggested: your date remains unchanged.' : text;
  context.actualiserLanguePropositionTache();
  assert.equal(element('aidant-task-suggest-date').textContent, 'No date suggested: your date remains unchanged.');
  context.window.generationLiaisonTranslate = text => text;
  context.appliquerPropositionTache('aidant');
  assert.equal(title.value, 'Acheter du lait');
  assert.match(note.value, /Autre détail/);

  context.window.generationLiaisonLocale = () => 'en-US';
  const localized = context.proposerTache('aidant');
  pending[6].resolve({ suggestion: { title: 'Buy milk', dueDate: '2028-01-01' } });
  await localized;
  assert.equal(element('aidant-task-suggest-date').textContent, 'Date proposée : January 1, 2028 (à vérifier)');
  context.appliquerPropositionTache('aidant');
  assert.equal(date.value, '2028-01-01');
  context.actualiserLanguePropositionTache();
  assert.equal(element('aidant-task-suggest-date').textContent, '');
  assert.ok(source.includes("window.addEventListener('generationliaisonlanguagechange', actualiserLanguePropositionTache)"));
});

test('long task note dictation retains final fragments and ignores late results', () => {
  const elements = new Map(), recognitions = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', disabled: false, maxLength: 1200, open: false,
      dispatchEvent() {}, focus() {}
    });
    return elements.get(id);
  };
  class Recognition {
    constructor() { recognitions.push(this); }
    start() {}
    stop() { this.stopped = true; }
    abort() { this.aborted = true; }
  }
  const context = {
    taskDictation: null, connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'senior-1',
    document: { getElementById: element },
    window: { SpeechRecognition: Recognition, generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' },
    Event: class { constructor(type) { this.type = type; } }, console
  };
  const start = source.indexOf('    function annulerDicteeTache()');
  const end = source.indexOf('    function annulerPropositionTache()', start);
  vm.runInNewContext(source.slice(start, end), context);
  element('aidant-tasks-details').open = true;
  const noteDetails = element('aidant-task-note-details');
  noteDetails.open = true;
  const note = element('aidant-task-note');
  context.dicterTache('aidant', 'note');
  const recognition = recognitions[0];
  assert.equal(recognition.continuous, true);
  const interim = [{ transcript: 'incomplet' }];
  interim.isFinal = false;
  recognition.onresult({ resultIndex: 0, results: [[{ transcript: 'Prévoir les courses' }], interim, [{ transcript: 'pour demain' }]] });
  assert.equal(note.value, 'Prévoir les courses pour demain');
  recognition.onresult({ resultIndex: 2, results: [[], [], [{ transcript: 'et du pain' }]] });
  assert.equal(note.value, 'Prévoir les courses pour demain et du pain');
  note.value = 'a'.repeat(1198);
  recognition.onresult({ resultIndex: 0, results: [[{ transcript: 'un texte long' }]] });
  assert.equal(note.value.length, 1200);
  assert.match(element('aidant-task-note-dictation-status').textContent, /coupée/);
  assert.equal(recognition.stopped, true);
  assert.equal(element('aidant-task-note-dictation').disabled, true);
  note.value = 'Texte corrigé';
  recognition.onresult({ resultIndex: 0, results: [[{ transcript: 'fragment tardif' }]] });
  assert.equal(note.value, 'Texte corrigé');
  recognition.onerror({ error: 'network' });
  assert.match(element('aidant-task-note-dictation-status').textContent, /coupée.*échoué/);
  recognition.onend();
  assert.equal(element('aidant-task-note-dictation').disabled, false);
  assert.match(element('aidant-task-note-dictation-status').textContent, /coupée/);
  context.dicterTache('aidant', 'note');
  const next = recognitions[1];
  noteDetails.open = false;
  next.onresult({ resultIndex: 0, results: [[{ transcript: 'tardif' }]] });
  assert.doesNotMatch(note.value, /tardif/);
  context.annulerDicteeTache();
  assert.equal(next.aborted, true);

  noteDetails.open = true;
  note.value = 'a'.repeat(1198);
  context.dicterTache('aidant', 'note');
  const manual = recognitions[2];
  context.dicterTache('aidant', 'note');
  manual.stop = () => { throw new Error('Already stopping'); };
  manual.onresult({ resultIndex: 0, results: [[{ transcript: 'un texte long' }]] });
  assert.match(element('aidant-task-note-dictation-status').textContent, /coupée/);
  manual.onend();
  assert.equal(element('aidant-task-note-dictation').disabled, false);

  note.value = 'a'.repeat(1198);
  context.dicterTache('aidant', 'note');
  const exact = recognitions[3];
  exact.onresult({ resultIndex: 0, results: [[{ transcript: 'a' }]] });
  assert.equal(note.value.length, 1200);
  assert.equal(exact.stopped, true);
  assert.match(element('aidant-task-note-dictation-status').textContent, /atteint 1 200 caractères/);
  assert.doesNotMatch(element('aidant-task-note-dictation-status').textContent, /coupée/);
  exact.onend();

  note.value = 'a'.repeat(1198);
  context.dicterTache('aidant', 'note');
  const failedStop = recognitions[4];
  failedStop.stop = () => { throw new Error('stop failed'); };
  const originalConsole = context.console;
  context.console = { error() {} };
  failedStop.onresult({ resultIndex: 0, results: [[{ transcript: 'a' }]] });
  context.console = originalConsole;
  assert.equal(failedStop.aborted, true);
  assert.equal(element('aidant-task-note-dictation').disabled, false);
  assert.match(element('aidant-task-note-dictation-status').textContent, /atteint.*Impossible d’arrêter/);

  note.value = 'a'.repeat(1200);
  context.dicterTache('aidant', 'note');
  assert.equal(recognitions.length, 5);
  assert.match(element('aidant-task-note-dictation-status').textContent, /pleine.*Effacez/);
  note.value = 'a'.repeat(1199);
  context.dicterTache('aidant', 'note');
  assert.equal(recognitions.length, 5);
  note.value = 'a'.repeat(1198) + ' ';
  context.dicterTache('aidant', 'note');
  const resumed = recognitions[5];
  resumed.onresult({ resultIndex: 0, results: [[{ transcript: 'a' }]] });
  assert.equal(note.value.length, 1200);
  assert.equal(resumed.stopped, true);
  resumed.onend();

  note.value = '';
  context.dicterTache('aidant', 'note');
  const withWarning = recognitions[6];
  withWarning.onresult({ resultIndex: 0, results: [[{ transcript: 'Texte dicté' }]] });
  const status = element('aidant-task-note-dictation-status');
  const resultMessage = status.textContent;
  context.afficherAvertissementDicteeTache(status, 'Arrêtez la dictée', true);
  context.afficherAvertissementDicteeTache(status, 'Arrêtez la dictée', true);
  context.dicterTache('aidant', 'note');
  withWarning.onend();
  assert.equal(status.textContent, resultMessage);

  context.dicterTache('aidant', 'note');
  const errorAfterWarning = recognitions[7];
  context.afficherAvertissementDicteeTache(status, 'Arrêtez la dictée', true);
  errorAfterWarning.onerror({ error: 'network' });
  errorAfterWarning.onend();
  assert.match(status.textContent, /échoué/);
});

test('switching task dictation targets preserves the active speech until stopped', () => {
  const elements = new Map(), recognitions = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', disabled: false, maxLength: 1200, open: true,
      dispatchEvent() {}, focus() {}
    });
    return elements.get(id);
  };
  class Recognition {
    constructor() { recognitions.push(this); }
    start() {}
    stop() { this.stopped = true; }
    abort() { this.aborted = true; }
  }
  const context = {
    taskDictation: null, connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'senior-1',
    document: { getElementById: element },
    window: { SpeechRecognition: Recognition, generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' },
    Event: class { constructor(type) { this.type = type; } }, console
  };
  const start = source.indexOf('    function annulerDicteeTache()');
  const end = source.indexOf('    function annulerPropositionTache()', start);
  vm.runInNewContext(source.slice(start, end), context);
  for (const [first, second] of [['title', 'note'], ['note', 'title']]) {
    context.dicterTache('aidant', first);
    const active = recognitions.at(-1), count = recognitions.length;
    context.dicterTache('aidant', second);
    assert.equal(recognitions.length, count);
    assert.equal(active.aborted, undefined);
    assert.match(element(`aidant-task-${second === 'note' ? 'note-' : ''}dictation-status`).textContent, /Arrêtez la dictée/);
    const submitStatus = element('aidant-task-submit-status');
    const suggestStatus = element('aidant-task-suggest-status');
    const newerStatus = element('newer-status');
    context.afficherAvertissementDicteeTache(submitStatus, 'Attendez avant de créer');
    context.afficherAvertissementDicteeTache(suggestStatus, 'Attendez avant de proposer');
    context.afficherAvertissementDicteeTache(newerStatus, 'Ancien avertissement');
    newerStatus.textContent = 'Information récente';
    active.onresult({ resultIndex: 0, results: [[{ transcript: 'Texte conservé' }]] });
    assert.match(element(`aidant-task-${first}`).value, /Texte conservé/);
    context.dicterTache('aidant', first);
    assert.equal(active.stopped, true);
    active.onend();
    assert.equal(element(`aidant-task-${second === 'note' ? 'note-' : ''}dictation-status`).textContent, '');
    assert.equal(submitStatus.textContent, '');
    assert.equal(suggestStatus.textContent, '');
    assert.equal(newerStatus.textContent, 'Information récente');
    context.dicterTache('aidant', second);
    assert.equal(recognitions.length, count + 1);
    context.dicterTache('aidant', first);
    const firstStatus = element(`aidant-task-${first === 'note' ? 'note-' : ''}dictation-status`);
    firstStatus.textContent = 'Autre information';
    context.annulerDicteeTache();
    assert.equal(firstStatus.textContent, 'Autre information');
  }
  context.dicterTache('aidant', 'title');
  context.dicterTache('aidant', 'note');
  context.annulerDicteeTache();
  assert.equal(element('aidant-task-note-dictation-status').textContent, '');
});

test('task dictation does not split a Unicode character at the length limit', () => {
  const elements = new Map(), recognitions = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', disabled: false, maxLength: id.endsWith('-note') ? 1200 : 120,
      open: true, dispatchEvent() {}, focus() {}
    });
    return elements.get(id);
  };
  class Recognition {
    constructor() { recognitions.push(this); }
    start() {}
    stop() {}
    abort() {}
  }
  const context = {
    taskDictation: null, connectedUser: { id: 'alice', role: 'senior', seniorId: 'senior-1' },
    document: { getElementById: element },
    window: { SpeechRecognition: Recognition, generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' },
    Event: class { constructor(type) { this.type = type; } }, console
  };
  const start = source.indexOf('    function annulerDicteeTache()');
  const end = source.indexOf('    function annulerPropositionTache()', start);
  vm.runInNewContext(source.slice(start, end), context);
  const symbol = String.fromCodePoint(0x1f60a);
  for (const [target, length] of [['note', 1200], ['title', 120]]) {
    const input = element(`senior-task-${target}`);
    input.value = 'a'.repeat(length - 2);
    context.dicterTache('senior', target);
    const recognition = recognitions.at(-1);
    recognition.onresult({ resultIndex: 0, results: [[{ transcript: symbol }]] });
    assert.equal(input.value, 'a'.repeat(length - 2) + ' ');
    assert.match(element(`senior-task-${target === 'note' ? 'note-' : ''}dictation-status`).textContent, /coupée/);
    recognition.onend();
    input.value = 'a'.repeat(length - 3);
    context.dicterTache('senior', target);
    const fitting = recognitions.at(-1);
    fitting.onresult({ resultIndex: 0, results: [[{ transcript: symbol }]] });
    assert.equal(input.value, 'a'.repeat(length - 3) + ' ' + symbol);
    fitting.onend();
  }
});

test('task dictation keeps an editable draft and ignores cancelled or stale results', () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', disabled: false, maxLength: 120,
      dispatchEvent() {}, focus() {}
    });
    return elements.get(id);
  };
  const recognitions = [];
  class Recognition {
    constructor() { recognitions.push(this); }
    start() {}
    stop() { this.stopped = true; }
    abort() { this.aborted = true; }
  }
  const context = {
    taskDictation: null, connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'senior-1',
    document: { getElementById: element },
    window: { SpeechRecognition: Recognition, generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' },
    Event: class { constructor(type) { this.type = type; } },
    console
  };
  const start = source.indexOf('    function annulerDicteeTache()');
  const end = source.indexOf('    function annulerDicteeMessage()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), context);
  element('aidant-tasks-details').open = true;
  element('senior-tasks-details').open = true;
  const input = element('aidant-task-title');
  input.value = 'Prévoir';
  context.dicterTache('aidant');
  const first = recognitions[0];
  assert.equal(first.lang, 'fr-FR');
  first.onresult({ resultIndex: 0, results: [[{ transcript: ' les courses ' }]] });
  assert.equal(input.value, 'Prévoir les courses');
  assert.match(element('aidant-task-dictation-status').textContent, /Vérifiez le titre/);
  context.dicterTache('aidant');
  assert.equal(first.stopped, true);
  first.onend();

  context.dicterTache('aidant');
  const second = recognitions[1];
  element('aidant-tasks-details').open = false;
  second.onresult({ resultIndex: 0, results: [[{ transcript: 'fermé' }]] });
  assert.equal(input.value, 'Prévoir les courses');
  element('aidant-tasks-details').open = true;
  context.activeSeniorProfileId = 'senior-2';
  second.onresult({ resultIndex: 0, results: [[{ transcript: 'privé' }]] });
  assert.equal(input.value, 'Prévoir les courses');
  context.annulerDicteeTache();
  assert.equal(second.aborted, true);
  second.onresult({ resultIndex: 0, results: [[{ transcript: 'tardif' }]] });
  assert.equal(input.value, 'Prévoir les courses');
  assert.equal(element('aidant-task-dictation').disabled, false);

  context.connectedUser = { id: 'sophie', role: 'senior', seniorId: 'senior-2' };
  element('senior-task-title').value = 'a'.repeat(118);
  context.dicterTache('senior');
  recognitions[2].onresult({ resultIndex: 0, results: [[{ transcript: 'long texte' }]] });
  assert.equal(element('senior-task-title').value.length, 120);
  assert.match(element('senior-task-dictation-status').textContent, /coupée/);
  context.annulerDicteeTache();
});

test('task dictation reports unsupported browsers and microphone refusal', () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', disabled: false, maxLength: 120 });
    return elements.get(id);
  };
  let recognition;
  const context = {
    taskDictation: null, connectedUser: { id: 'sophie', role: 'senior', seniorId: 'senior-1' },
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' },
    console
  };
  const start = source.indexOf('    function annulerDicteeTache()');
  const end = source.indexOf('    function annulerDicteeMessage()', start);
  vm.runInNewContext(source.slice(start, end), context);
  element('senior-tasks-details').open = true;
  context.dicterTache('senior');
  assert.match(element('senior-task-dictation-status').textContent, /pas disponible/);
  context.window.SpeechRecognition = class {
    constructor() { recognition = this; }
    start() {}
  };
  context.dicterTache('senior');
  recognition.onerror({ error: 'not-allowed' });
  recognition.onend();
  assert.match(element('senior-task-dictation-status').textContent, /refusé/);
  assert.equal(element('senior-task-title').value, '');
});

test('shared task dates can be displayed, changed and cleared', async () => {
  const elements = new Map();
  function makeElement() {
    return {
      textContent: '', value: '', children: [], events: {},
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      setAttribute() {},
      addEventListener(type, handler) { this.events[type] = handler; }
    };
  }
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  const requests = [];
  const context = {
    sharedTasksLoadId: 0,
    window: { generationLiaisonTranslate: value => value, generationLiaisonLocale: () => 'fr-FR' },
    document: { getElementById, createElement: makeElement },
    dateCheckinBienEtre: () => '2028-02-28',
    planningRequest: async (path, options) => {
      requests.push({ path, options });
      return { tasks: [{ id: 'task-id', title: 'Faire les courses', completed: false, dueDate: '2028-02-29' }] };
    }
  };
  const start = source.indexOf('    function reinitialiserTachesPartagees()');
  const end = source.indexOf('    async function seniorLinksRequest', start);
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.loadTasks = chargerTachesPartagees;`, context);
  await context.loadTasks('senior');
  const row = getElementById('senior-tasks-list').children[0];
  assert.equal(row.children[2].textContent, 'Date prévue : 29/02/2028');
  const details = row.children[5];
  const dateInput = details.children[1].children[0];
  assert.equal(dateInput.value, '2028-02-29');
  dateInput.value = '';
  await details.children[2].events.click();
  assert.equal(requests[1].path, '/api/shared-tasks/task-id');
  assert.equal(requests[1].options.body.dueDate, null);
});

test('task summary and date labels distinguish overdue and today in Paris, excluding completed tasks', async () => {
  const elements = new Map();
  function makeElement() {
    return {
      textContent: '', value: '', children: [],
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      setAttribute() {}, addEventListener() {}
    };
  }
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  const tasks = [
    { id: 'old', title: 'Avant', completed: false, dueDate: '2028-02-28' },
    { id: 'today', title: 'Aujourd’hui', completed: false, dueDate: '2028-02-29' },
    { id: 'future', title: 'Après', completed: false, dueDate: '2028-03-01' },
    { id: 'none', title: 'Sans date', completed: false, dueDate: null },
    { id: 'done', title: 'Fait', completed: true, dueDate: '2028-02-28' }
  ];
  const context = {
    sharedTasksLoadId: 0,
    window: { generationLiaisonTranslate: value => value, generationLiaisonLocale: () => 'fr-FR' },
    document: { getElementById, createElement: makeElement },
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    dateCheckinBienEtre: () => '2028-02-29',
    planningRequest: async () => ({ tasks })
  };
  const start = source.indexOf('    function reinitialiserTachesPartagees()');
  const end = source.indexOf('    async function seniorLinksRequest', start);
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.loadTasks = chargerTachesPartagees;`, context);
  await context.loadTasks('aidant');
  assert.equal(getElementById('aidant-tasks-status').textContent, 'À faire : 4 · En retard : 1 · Terminées : 1');
  const rows = getElementById('aidant-tasks-list').children;
  assert.equal(rows[0].children[2].textContent, 'Date prévue : 28/02/2028 — En retard');
  assert.equal(rows[1].children[2].textContent, 'Date prévue : 29/02/2028 — Aujourd’hui');
  assert.equal(rows[2].children[2].textContent, 'Date prévue : 01/03/2028');
  assert.equal(rows[3].children[2].textContent, 'Sans date prévue');
  assert.equal(rows[4].children[2].textContent, 'Date prévue : 28/02/2028');
});

test('task assignment shows who volunteered and offers only allowed actions', async () => {
  const elements = new Map();
  function makeElement() {
    return {
      textContent: '', value: '', children: [], events: {}, hidden: false,
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      setAttribute() {},
      addEventListener(type, handler) { this.events[type] = handler; }
    };
  }
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  const requests = [];
  const tasks = [
    { id: 'open', title: 'Courses', completed: false, dueDate: null, assigned: false },
    { id: 'mine', title: 'Repas', completed: false, dueDate: null, assigned: true, assignedToMe: true, assigneeName: 'Camille' },
    { id: 'other', title: 'Appel', completed: false, dueDate: null, assigned: true, assignedToMe: false, assigneeName: 'Marie' },
    { id: 'inactive', title: 'Courrier', completed: false, dueDate: null, assigned: true, assignedToMe: false, assigneeName: null }
  ];
  const context = {
    sharedTasksLoadId: 0,
    window: { generationLiaisonTranslate: value => value, confirm: () => true },
    document: { getElementById, createElement: makeElement },
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    dateCheckinBienEtre: () => '2028-02-29',
    planningRequest: async (url, options) => { requests.push({ url, options }); return { tasks }; }
  };
  const start = source.indexOf('    function reinitialiserTachesPartagees()');
  const end = source.indexOf('    async function seniorLinksRequest', start);
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.loadTasks = chargerTachesPartagees;`, context);
  await context.loadTasks('aidant');
  let rows = getElementById('aidant-tasks-list').children;
  assert.equal(rows[0].children[8].textContent, 'Je m’en charge');
  assert.equal(rows[1].children[6].textContent, 'Attribuée à : Camille');
  assert.equal(rows[1].children[8].textContent, 'Je me retire');
  assert.equal(rows[2].children[8].hidden, true);
  assert.equal(rows[3].children[6].textContent, 'Attribuée à : Personne indisponible');
  await rows[0].children[8].events.click();
  assert.equal(requests[1].url, '/api/shared-tasks/open/claim');
  assert.equal(requests[1].options.method, 'POST');
  await context.loadTasks('senior');
  rows = getElementById('senior-tasks-list').children;
  assert.equal(rows[3].children[8].textContent, 'Libérer la tâche');
  await rows[3].children[8].events.click();
  assert.equal(requests.at(-2).url, '/api/shared-tasks/inactive/claim');
  assert.equal(requests.at(-2).options.method, 'DELETE');
});

test('an unassigned task can be attributed only after choosing an associated person', async () => {
  const elements = new Map(), requests = [];
  function makeElement() {
    return {
      textContent: '', value: '', children: [], events: {}, hidden: false, disabled: false, open: false,
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      setAttribute() {}, addEventListener(type, handler) { this.events[type] = handler; }, reset() {}
    };
  }
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  const context = {
    sharedTasksLoadId: 0,
    window: { generationLiaisonTranslate: value => value === 'Intervenant' ? 'Professional' : value },
    document: { getElementById, createElement: makeElement },
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    dateCheckinBienEtre: () => '2028-02-29',
    planningRequest: async (url, options) => {
      requests.push({ url, options });
      if (url === '/api/shared-tasks/assignees') return { assignees: [{ id: 'alice', name: 'Alice', role: 'pro' }] };
      return { tasks: [{ id: 'task', title: 'Courses', completed: false, assigned: false }] };
    }
  };
  const start = source.indexOf('    function reinitialiserTachesPartagees()');
  const end = source.indexOf('    async function seniorLinksRequest', start);
  vm.runInNewContext(source.slice(start, end), context);
  await context.chargerTachesPartagees('aidant');
  const details = getElementById('aidant-tasks-list').children[0].children[9];
  details.open = true;
  await details.events.toggle();
  const select = details.children[1].children[0], assign = details.children[2];
  assert.equal(select.children[1].textContent, 'Alice (Professional)');
  await assign.events.click();
  assert.match(details.children[3].textContent, /Choisissez/);
  assert.equal(requests.length, 2);
  select.value = 'alice';
  await assign.events.click();
  assert.equal(requests[2].url, '/api/shared-tasks/task/assign');
  assert.equal(requests[2].options.body.assigneeId, 'alice');
});

test('the date used for task status follows Paris across midnight', () => {
  const start = source.indexOf('    function dateCheckinBienEtre()');
  const end = source.indexOf('    function authHeaders', start);
  assert.ok(start >= 0 && end > start);
  class FixedDate extends Date {
    constructor() { super('2028-02-28T23:30:00Z'); }
  }
  const context = { Date: FixedDate, Intl };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.today = dateCheckinBienEtre();`, context);
  assert.equal(context.today, '2028-02-29');
});

test('both task panels provide a manual refresh button that reloads the right list', () => {
  for (const role of ['senior', 'aidant']) {
    assert.match(source, new RegExp(`<button type="button" id="${role}-tasks-refresh">Actualiser les tâches</button>`));
    assert.match(source, new RegExp(`<textarea id="${role}-task-note" maxlength="1200" aria-describedby="${role}-task-note-count">`));
  }
  const elements = new Map();
  const loaded = [], confirmations = [];
  let confirmed = false, cancellations = 0;
  const context = {
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, {
          events: {}, value: '', textContent: '', maxLength: 1200, focused: false,
          addEventListener(type, handler) { this.events[type] = handler; },
          focus() { this.focused = true; }
        });
        return elements.get(id);
      }
    },
    window: {
      generationLiaisonTranslate: text => text,
      confirm: message => { confirmations.push(message); return confirmed; }
    },
    taskDictation: null,
    annulerPropositionTache() { cancellations++; },
    chargerTachesPartagees: role => loaded.push(role),
    chargerTachesIntervenant() {}
  };
  const start = source.indexOf('        for (const role of [\'senior\', \'aidant\']) {', source.indexOf('    function configurerFormulairesCoordination()'));
  const end = source.indexOf("        document.getElementById('reg-role')", start);
  const helperStart = source.indexOf('    function actualiserCompteurNoteTache(role)');
  const helperEnd = source.indexOf('    function reinitialiserTachesPartagees()', helperStart);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(warningHelpers + source.slice(helperStart, helperEnd) + source.slice(start, end), context);
  elements.get('senior-tasks-refresh').events.click();
  elements.get('aidant-tasks-refresh').events.click();
  assert.deepEqual(loaded, ['senior', 'aidant']);
  assert.equal(elements.get('senior-task-note-count').textContent, 'Caractères utilisés : 0 / 1200');
  const note = elements.get('aidant-task-note');
  note.value = 'Texte';
  note.events.input();
  assert.equal(elements.get('aidant-task-note-count').textContent, 'Caractères utilisés : 5 / 1200');
  context.window.generationLiaisonTranslate = text => text === 'Caractères utilisés : {count} / {max}'
    ? 'Characters used: {count} / {max}' : text;
  context.actualiserCompteursNotesTache();
  assert.equal(elements.get('aidant-task-note-count').textContent, 'Characters used: 5 / 1200');
  assert.equal(note.value, 'Texte');
  context.taskDictation = { taskRole: 'aidant', taskTarget: 'note' };
  elements.get('aidant-task-note-clear').events.click();
  assert.equal(note.value, 'Texte');
  assert.match(elements.get('aidant-task-note-dictation-status').textContent, /Arrêtez la dictée/);
  assert.equal(confirmations.length, 0);
  assert.equal(cancellations, 1);
  context.effacerAvertissementsDicteeTache(context.taskDictation);
  assert.equal(elements.get('aidant-task-note-dictation-status').textContent, '');
  context.taskDictation = null;
  elements.get('aidant-task-note-clear').events.click();
  assert.equal(note.value, 'Texte');
  assert.equal(cancellations, 1);
  assert.match(confirmations[0], /irréversible/);
  confirmed = true;
  elements.get('aidant-task-note-clear').events.click();
  assert.equal(note.value, '');
  assert.equal(elements.get('aidant-task-note-count').textContent, 'Characters used: 0 / 1200');
  assert.equal(elements.get('aidant-task-note-dictation-status').textContent, 'Note effacée.');
  assert.equal(note.focused, true);
  assert.equal(cancellations, 2);
  note.focused = false;
  elements.get('aidant-task-note-clear').events.click();
  assert.equal(elements.get('aidant-task-note-dictation-status').textContent, 'La note est déjà vide.');
  assert.equal(note.focused, true);
  assert.equal(confirmations.length, 2);
  assert.equal(cancellations, 2);
  assert.ok(source.includes("window.addEventListener('generationliaisonlanguagechange', actualiserCompteursNotesTache)"));
});

test('professional sees only returned assignments and can update their state', async () => {
  const elements = new Map(), requests = [];
  function makeElement() {
    return {
      textContent: '', children: [], events: {},
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      setAttribute() {}, addEventListener(type, handler) { this.events[type] = handler; }
    };
  }
  const context = {
    sharedTasksLoadId: 0, connectedUser: { id: 'pro', role: 'pro' },
    document: {
      getElementById(id) { if (!elements.has(id)) elements.set(id, makeElement()); return elements.get(id); },
      createElement: makeElement
    },
    makeTextElement(tag, text) { const result = makeElement(); result.textContent = text; return result; },
    window: { generationLiaisonLocale: () => 'fr-FR', generationLiaisonTranslate: value => value },
    planningRequest: async (url, options) => {
      requests.push({ url, options });
      return { tasks: [{ id: 'one', title: 'Laver le sol', seniorName: 'Camille', completed: false }] };
    }
  };
  const start = source.indexOf('    async function chargerTachesIntervenant()');
  const end = source.indexOf('    async function chargerListeCourses()', start);
  const label = source.slice(source.indexOf('    function libellerPersonne('), source.indexOf('    function afficherAccueilSenior('));
  vm.runInNewContext(label + source.slice(start, end), context);
  await context.chargerTachesIntervenant();
  const row = context.document.getElementById('pro-intervention-tasks-list').children[0];
  assert.equal(row.children[0].textContent, 'Laver le sol');
  assert.equal(row.children[1].textContent, 'Pour : Camille');
  await row.children[4].events.click();
  assert.equal(requests[1].url, '/api/intervention-tasks/one');
  assert.equal(requests[1].options.body.completed, true);
});

test('shopping list loading ignores a response after logout', async () => {
  const elements = new Map();
  let resolve;
  const context = {
    shoppingListRevision: 0, shoppingListLoaded: false, shoppingListLoading: false,
    authenticatedViewRevision: 0, shoppingListServerRevision: 0,
    shoppingListSavedContent: '', connectedUser: { id: 'senior', role: 'senior' },
    window: { generationLiaisonTranslate: value => value },
    document: { getElementById(id) {
      if (!elements.has(id)) elements.set(id, { value: '', textContent: '', disabled: false });
      return elements.get(id);
    } },
    planningRequest: () => new Promise(done => { resolve = done; })
  };
  const start = source.indexOf('    async function chargerListeCourses()');
  const end = source.indexOf('    async function chargerDestinatairesCourses()', start);
  vm.runInNewContext(source.slice(start, end), context);
  const loading = context.chargerListeCourses();
  assert.equal(context.document.getElementById('senior-shopping-content').disabled, true);
  context.shoppingListRevision++;
  context.connectedUser = null;
  resolve({ content: 'Contenu privé', revision: 1 });
  await loading;
  assert.equal(context.document.getElementById('senior-shopping-content').value, '');
});

test('shopping list loading preserves drafts created before or during a request', async () => {
  const elements = new Map();
  let resolve;
  let requests = 0;
  const context = {
    shoppingListRevision: 0, shoppingListLoaded: false, shoppingListLoading: false,
    authenticatedViewRevision: 0, shoppingListServerRevision: 0,
    shoppingListSavedContent: '', connectedUser: { id: 'senior', role: 'senior' },
    window: { generationLiaisonTranslate: value => value },
    document: { getElementById(id) {
      if (!elements.has(id)) elements.set(id, { value: '', textContent: '', disabled: false });
      return elements.get(id);
    } },
    planningRequest: () => { requests++; return new Promise(done => { resolve = done; }); }
  };
  const start = source.indexOf('    async function chargerListeCourses()');
  const end = source.indexOf('    async function enregistrerListeCourses()', start);
  vm.runInNewContext(source.slice(start, end), context);
  const content = context.document.getElementById('senior-shopping-content');
  content.value = 'Brouillon';
  assert.equal(await context.chargerListeCourses(), false);
  assert.equal(requests, 0);
  content.value = '';
  const pending = context.chargerListeCourses();
  content.value = 'Nouveau brouillon';
  resolve({ content: 'Pain', revision: 1 });
  assert.equal(await pending, false);
  assert.equal(content.value, 'Nouveau brouillon');
  assert.equal(context.shoppingListLoaded, false);
  assert.equal(context.shoppingListLoading, false);
  assert.equal(content.disabled, false);
});

test('shopping list save preserves edits made while awaiting the server', async () => {
  const content = { value: 'Pain' };
  const status = { textContent: '' };
  const save = { disabled: false };
  let resolve;
  const context = {
    shoppingListRevision: 1, authenticatedViewRevision: 1, shoppingListServerRevision: 2,
    shoppingListSavedContent: '', connectedUser: { id: 'senior', role: 'senior' },
    document: { getElementById: id => ({
      'senior-shopping-content': content, 'senior-shopping-status': status, 'senior-shopping-save': save
    })[id] },
    window: { generationLiaisonTranslateError: message => message },
    planningRequest: () => new Promise(done => { resolve = done; })
  };
  const start = source.indexOf('    async function enregistrerListeCourses()');
  const end = source.indexOf('    async function chargerDestinatairesCourses()', start);
  vm.runInNewContext(source.slice(start, end), context);
  const pending = context.enregistrerListeCourses();
  assert.equal(save.disabled, true);
  assert.equal(await context.enregistrerListeCourses(), false);
  content.value = 'Pain\nPommes';
  resolve({ saved: true, revision: 3 });
  assert.equal(await pending, true);
  assert.equal(context.shoppingListSavedContent, 'Pain');
  assert.equal(content.value, 'Pain\nPommes');
  assert.match(status.textContent, /version précédente/);
  assert.equal(save.disabled, false);
});

test('senior refresh preserves edits made during the request and can discard a confirmed draft', async () => {
  const content = { value: 'Pain' };
  const status = { textContent: '' };
  let resolve;
  const context = {
    shoppingListRevision: 1, shoppingListServerRevision: 1,
    shoppingListSavedContent: 'Pain', connectedUser: { id: 'senior', role: 'senior' },
    document: { getElementById: id => id === 'senior-shopping-content' ? content : status },
    window: { generationLiaisonTranslate: value => value, confirm: () => true },
    planningRequest: () => new Promise(done => { resolve = done; })
  };
  const start = source.indexOf('    async function actualiserListeCourses(');
  const end = source.indexOf('    function creerCarteListeCoursesPartagee(', start);
  vm.runInNewContext(source.slice(start, end), context);
  content.value = 'Ancien brouillon';
  const pending = context.actualiserListeCourses(true);
  content.value = 'Brouillon modifié';
  resolve({ content: 'Pain', revision: 1 });
  await pending;
  assert.equal(content.value, 'Brouillon modifié');
  assert.equal(status.textContent, 'Votre brouillon est conservé.');
  const confirmed = context.actualiserListeCourses(true);
  resolve({ content: 'Pain', revision: 1 });
  await confirmed;
  assert.equal(content.value, 'Pain');
  const stale = context.actualiserListeCourses();
  context.shoppingListSavedContent = 'Pain et lait';
  context.shoppingListServerRevision = 2;
  content.value = 'Pain et lait';
  resolve({ content: 'Pain', revision: 1 });
  await stale;
  assert.equal(content.value, 'Pain et lait');
  assert.equal(context.shoppingListServerRevision, 2);
});

test('shopping list is sent only to selected contacts and not automatically saved', async () => {
  const elements = new Map(), requests = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', disabled: false, events: {},
      addEventListener(type, handler) { this.events[type] = handler; }
    });
    return elements.get(id);
  }
  const context = {
    shoppingListRevision: 0, shoppingListLoaded: true, connectedUser: { id: 'senior', role: 'senior' },
    window: { generationLiaisonTranslate: value => value },
    document: { getElementById: element, querySelectorAll: () => [{ value: 'chosen' }] },
    seniorLinksRequest: async (url, options) => { requests.push({ url, options }); },
    planningRequest: async () => { throw new Error('Unexpected save'); }
  };
  const start = source.lastIndexOf("        document.getElementById('senior-shopping-details').addEventListener");
  const end = source.indexOf("        document.getElementById('reg-role')", start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), context);
  element('senior-shopping-content').value = 'Pain\nPommes';
  const button = element('senior-shopping-send');
  await button.events.click({ currentTarget: button });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/messages/multiple');
  assert.equal(requests[0].options.body.message, 'Liste de courses :\nPain\nPommes');
  assert.deepEqual(Array.from(requests[0].options.body.recipients), ['chosen']);
  assert.equal(element('senior-shopping-status').textContent, 'Liste envoyée par message.');
});

test('shared shopping lists synchronize revisions without replacing an unsaved draft', async () => {
  class Element {
    constructor(tag = '') {
      this.tag = tag;
      this.children = [];
      this.dataset = {};
      this.events = {};
      this.value = '';
      this.textContent = '';
      this.disabled = false;
      this.parentElement = null;
    }
    append(...children) {
      for (const child of children) {
        if (child instanceof Element) child.parentElement = this;
        this.children.push(child);
      }
    }
    replaceChildren(...children) { this.children = []; this.append(...children); }
    setAttribute() {}
    addEventListener(type, handler) { this.events[type] = handler; }
    querySelector(selector) {
      const tags = { h3: 'h3', textarea: 'textarea', button: 'button', '[role="status"]': 'p' };
      return this.children.find(child => child instanceof Element && child.tag === tags[selector]);
    }
    remove() {
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
    }
  }
  const elements = new Map();
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, new Element(id));
    return elements.get(id);
  };
  const responses = [
    { lists: [
      { ownerUserId: 'owner', ownerName: 'Senior', content: 'Pain', revision: 1 },
      { ownerUserId: 'other', ownerName: 'Autre senior', content: 'Thé', revision: 1 }
    ] },
    { saved: true, revision: 2 },
    { lists: [
      { ownerUserId: 'owner', ownerName: 'Senior', content: 'Pain\nLait', revision: 3 },
      { ownerUserId: 'other', ownerName: 'Autre senior', content: 'Thé', revision: 1 }
    ] }
  ];
  const requests = [];
  const context = {
    connectedUser: { id: 'caregiver', role: 'aidant' },
    sharedShoppingListLoadIds: { aidant: 0, pro: 0 },
    sharedShoppingListLoading: { aidant: false, pro: false },
    window: {
      generationLiaisonTranslate: value => value,
      generationLiaisonTranslateError: (message, fallback) => message || fallback,
      confirm: () => true
    },
    document: {
      getElementById,
      createElement: tag => new Element(tag),
      createTextNode: value => value
    },
    planningRequest: async (url, options) => {
      requests.push({ url, options });
      return responses.shift();
    }
  };
  const start = source.indexOf('    function creerCarteListeCoursesPartagee(');
  const end = source.indexOf('    async function seniorLinksRequest', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.loadSharedShopping = chargerListesCoursesPartagees;`, context);

  await context.loadSharedShopping('aidant');
  const card = getElementById('aidant-shared-shopping-lists').children[0];
  const textarea = card.querySelector('textarea');
  assert.equal(textarea.value, 'Pain');
  assert.equal(textarea.dataset.revision, '1');
  textarea.value = 'Pain\nPommes';
  await card.querySelector('button').events.click();
  assert.equal(requests[1].url, '/api/shopping-list/shared/owner');
  assert.deepEqual(JSON.parse(JSON.stringify(requests[1].options.body)), {
    content: 'Pain\nPommes', expectedRevision: 1
  });
  assert.equal(textarea.dataset.revision, '2');
  textarea.value = 'Brouillon local';

  await context.loadSharedShopping('aidant');
  assert.equal(textarea.value, 'Brouillon local');
  assert.equal(card.querySelector('[role="status"]').textContent,
    'Une nouvelle version existe. Votre brouillon est conservé; actualisez pour la charger.');
  const other = getElementById('aidant-shared-shopping-lists').children[1].querySelector('textarea');
  other.value = 'Autre brouillon';
  responses.push({ lists: [
    { ownerUserId: 'owner', ownerName: 'Senior', content: 'Pain\nLait', revision: 3 },
    { ownerUserId: 'other', ownerName: 'Autre senior', content: 'Café', revision: 2 }
  ] });
  await card.children[3].events.click();
  assert.equal(textarea.value, 'Pain\nLait');
  assert.equal(other.value, 'Autre brouillon');

  textarea.value = 'Avant actualisation';
  let resolveRefresh;
  responses.push(new Promise(resolve => { resolveRefresh = resolve; }));
  const pending = card.children[3].events.click();
  textarea.value = 'Modification pendant actualisation';
  resolveRefresh({ lists: [
    { ownerUserId: 'owner', ownerName: 'Senior', content: 'Pain\nLait\nThé', revision: 4 },
    { ownerUserId: 'other', ownerName: 'Autre senior', content: 'Café', revision: 2 }
  ] });
  await pending;
  assert.equal(textarea.value, 'Modification pendant actualisation');
  assert.equal(other.value, 'Autre brouillon');
  textarea.value = 'Version enregistrée';
  textarea.dataset.savedContent = 'Version enregistrée';
  textarea.dataset.revision = '5';
  responses.push({ lists: [
    { ownerUserId: 'owner', ownerName: 'Senior', content: 'Ancienne version', revision: 4 },
    { ownerUserId: 'other', ownerName: 'Autre senior', content: 'Café', revision: 2 }
  ] });
  await context.loadSharedShopping('aidant');
  assert.equal(textarea.value, 'Version enregistrée');
  assert.equal(textarea.dataset.revision, '5');

  context.connectedUser.isLegalGuardian = true;
  context.connectedUser.guardianVerificationStatus = 'approved';
  context.activeSeniorProfileId = 'profile-1';
  textarea.value = 'Brouillon de la première personne';
  responses.push({ lists: [
    { ownerUserId: 'owner', seniorProfileId: 'profile-1', ownerName: 'Senior', content: 'Version enregistrée', revision: 5 },
    { ownerUserId: 'other', seniorProfileId: 'profile-2', ownerName: 'Autre senior', content: 'Café', revision: 2 }
  ] });
  await context.loadSharedShopping('aidant');
  assert.equal(card.hidden, false);
  assert.equal(getElementById('aidant-shared-shopping-lists').children[1].hidden, true);
  let resolveLate;
  responses.push(new Promise(resolve => { resolveLate = resolve; }));
  const late = context.loadSharedShopping('aidant');
  context.activeSeniorProfileId = 'profile-2';
  context.actualiserVisibiliteListesCourses('aidant');
  assert.equal(card.hidden, true);
  assert.equal(getElementById('aidant-shared-shopping-lists').children[1].hidden, false);
  resolveLate({ lists: [
    { ownerUserId: 'owner', seniorProfileId: 'profile-1', ownerName: 'Senior', content: 'Version enregistrée', revision: 5 },
    { ownerUserId: 'other', seniorProfileId: 'profile-2', ownerName: 'Autre senior', content: 'Café', revision: 2 }
  ] });
  await late;
  assert.equal(card.hidden, true);
  assert.equal(textarea.value, 'Brouillon de la première personne');
  context.activeSeniorProfileId = 'profile-3';
  context.actualiserVisibiliteListesCourses('aidant');
  assert.equal(getElementById('aidant-shared-shopping-lists').children.every(item => item.hidden), true);
  assert.equal(getElementById('aidant-shared-shopping-status').textContent, 'Aucune liste ne vous est actuellement partagée.');
});
