const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

test('administrator creates associated accounts only through the explicit form', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function createEstablishmentAccountForm(item)');
  const end = source.indexOf('    function establishmentTariff(count)', start);
  assert.ok(start >= 0 && end > start);
  function element(tag) {
    return {
      tag, children: [], value: '', checked: false, textContent: '', disabled: false,
      append(...children) { this.children.push(...children); },
      setAttribute() {},
      addEventListener(name, callback) { this[name] = callback; },
      reset() { this.resetCalled = true; }
    };
  }
  const requests = [];
  const context = {
    document: { createElement: element },
    window: { generationLiaisonTranslate: text => text },
    adminRequest: async (...args) => { requests.push(args); return { identifier: 'abc123' }; }
  };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.create = createEstablishmentAccountForm;`, context);
  const inactive = context.create({ id: 'one', active: false, account_active: true });
  assert.equal(inactive.children[2].children[6].disabled, true);
  const details = context.create({ id: 'one', active: true, account_active: true });
  const form = details.children[2];
  const inputs = form.children.slice(0, 6).map(label => label.children[0]);
  [inputs[0].value, inputs[1].value, inputs[2].value, inputs[3].value, inputs[4].value] =
    ['senior', 'Camille', 'Exemple', '1940-05-01', 'mot-provisoire-123'];
  inputs[5].checked = true;
  await form.submit({ preventDefault() {} });
  assert.equal(requests[0][0], '/api/admin/establishments/one/accounts');
  assert.equal(requests[0][1].body.confirmed, true);
  assert.equal(requests[0][1].body.role, 'senior');
  assert.equal(form.resetCalled, true);
  assert.match(form.children[7].textContent, /abc123/);
  assert.doesNotMatch(form.children[7].textContent, /mot-provisoire/);
  assert.match(source, /id="establishment-invitation-form"/);
  assert.match(source, /href="\/app-mobile\.html#inscription"/);
});

test('the establishment registration link can be copied or selected when clipboard access fails', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf("    const establishmentInvitationLink = document.getElementById('establishment-invitation-link')");
  const end = source.indexOf("    document.getElementById('establishment-invitation-form')", start);
  assert.ok(start >= 0 && end > start);
  let handler;
  let copied;
  let message;
  const link = { focus() { this.focused = true; }, select() { this.selected = true; } };
  const context = {
    URL, window: { location: { origin: 'https://example.test' } },
    document: { getElementById: id => id === 'establishment-invitation-link' ? link : { addEventListener: (_, fn) => { handler = fn; } } },
    navigator: { clipboard: { writeText: async value => { copied = value; } } },
    setStatus: text => { message = text; }
  };
  vm.runInNewContext(source.slice(start, end), context);
  await handler();
  assert.equal(copied, 'https://example.test/app-mobile.html#inscription');
  context.navigator.clipboard = undefined;
  await handler();
  assert.equal(link.selected, true);
  assert.match(message, /copiez le lien sélectionné/);
});

test('the indicative monthly price follows each approved tier', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function establishmentTariff(count)');
  const end = source.indexOf('    async function loadEstablishments()', start);
  assert.ok(start >= 0 && end > start);
  const context = { window: { generationLiaisonTranslate: text => text } };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.tariff = establishmentTariff;`, context);
  for (const [count, expected] of [
    [null, 'Nombre non renseigné'], [1, '29 € HT / mois'], [10, '29 € HT / mois'],
    [11, '49 € HT / mois'], [25, '49 € HT / mois'], [26, '79 € HT / mois'],
    [50, '79 € HT / mois'], [51, '129 € HT / mois'], [100, '129 € HT / mois'],
    [101, 'Sur devis']
  ]) assert.equal(context.tariff(count), expected);
});

test('establishment pricing and subscription use closed controls and preserve their actions', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function establishmentTariff(count)');
  const end = source.indexOf('    async function loadExternalPros()', start);
  assert.ok(start >= 0 && end > start);
  const element = tag => ({
    tag, children: [], open: false, handlers: {}, value: '', disabled: false,
    get childNodes() { return this.children; },
    append(...items) { this.children.push(...items); },
    prepend(...items) { this.children.unshift(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute() {},
    addEventListener(name, callback) { this.handlers[name] = callback; }
  });
  const body = element('tbody');
  const calls = [];
  const item = { id: 'one', account_name: 'Résidence', account_active: true,
    name: 'Résidence', user_count: 12, active: false };
  const context = {
    document: { createElement: element, createTextNode: text => ({ textContent: text }), getElementById: () => body },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text },
    addCell: row => { const cell = element('td'); row.append(cell); return cell; },
    addContactCell: row => { const cell = element('td'); row.append(cell); return cell; },
    ouvrirFicheCompteAdmin() {},
    createEstablishmentAccountForm: () => element('details'),
    adminRequest: async (url, options) => {
      calls.push({ url, options });
      return options ? {} : { establishments: [item] };
    },
    confirm: () => true,
    setStatus: message => { throw new Error(message); },
    initiateAccountClosure() {}
  };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.load = loadEstablishments;`, context);
  await context.load();
  assert.equal(body.children[0].children.length, 3);
  assert.equal(body.children[0].children[0].children[1].open, false);
  const pricing = body.children[0].children[1];
  assert.equal(pricing.children[2].textContent, '49 € HT / mois');
  assert.equal(pricing.children[3].open, false);
  assert.equal(pricing.children[3].children[0].textContent, 'Modifier le nombre de personnes');
  const form = pricing.children[3].children[1];
  form.children[0].value = '20';
  await form.handlers.submit({ preventDefault() {} });
  assert.equal(calls[1].url, '/api/admin/establishments/one/users');
  assert.equal(calls[1].options.body.count, 20);
  assert.equal(pricing.children[0].textContent, 'Sans abonnement');
  assert.equal(pricing.children[1].open, false);
  assert.equal(pricing.children[1].children[0].textContent, 'Gérer l’abonnement');
  await pricing.children[1].children[1].handlers.click();
  assert.equal(calls[3].url, '/api/admin/establishments/one/subscription');
  assert.equal(calls[3].options.body.active, true);
  item.account_active = false;
  await context.load();
  const inactivePricing = body.children[0].children[1];
  assert.equal(inactivePricing.children[3].children[1].children[0].disabled, true);
  assert.equal(inactivePricing.children[1].children[1].disabled, true);
});

test('director overview separates categories and distinguishes accounts from contacts', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = source.indexOf('    function reinitialiserChiffresEtablissement()');
  const end = source.indexOf('    async function chargerSoignantsEtablissement()', start);
  assert.ok(start >= 0 && end > start);
  const elements = new Map();
  function element() {
    return { children: [], textContent: '', replaceChildren() { this.children = []; }, append(...items) { this.children.push(...items); } };
  }
  const values = {
    '/api/establishment/contacts': { contacts: [
      { category: 'intervenant', name: 'Lou', phone: '', email: 'lou@example.test' },
      { category: 'resident', name: 'Marie Exemple', phone: '', email: '' }
    ] },
    '/api/establishment/residents': { residents: [{ first_name: 'Marie', last_name: 'Exemple' }] },
    '/api/establishment/staff': { staff: [{ first_name: 'Alex', last_name: 'Exemple' }] }
  };
  const translations = new Map([
    ['Résident', 'Resident'], ['Soignant', 'Caregiver'], ['Intervenant', 'Professional'],
    ['Compte individuel', 'Individual account'], ['Coordonnées saisies', 'Contact records'],
    ['ligne', 'row'], ['lignes', 'rows'], ['Aucune personne enregistrée.', 'No people registered.']
  ]);
  const context = {
    connectedUser: { id: 'director', role: 'establishment' },
    notificationPreferencesSession: { userId: 'director', role: 'establishment', authorization: 'Bearer session' },
    establishmentOverviewLoadId: 0, SERVER_URL: '',
    window: {
      generationLiaisonTranslate: value => translations.get(value) || value,
      generationLiaisonTranslateError: (message, fallback) => message || fallback
    },
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    fetch: async url => values[url], readResponse: async response => response,
    document: {
      getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
      createElement: element
    }
  };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.load = chargerTableauEtablissement;`, context);
  await context.load();
  const rows = category => elements.get(`establishment-overview-${category}`).children.map(row => row.children.map(cell => cell.textContent));
  assert.deepEqual(rows('resident'), [
    ['Resident', 'Marie Exemple', 'Individual account', '—'],
    ['Resident', 'Marie Exemple', 'Contact records', '—']
  ]);
  assert.deepEqual(rows('caregiver'), [['Caregiver', 'Alex Exemple', 'Individual account', '—']]);
  assert.deepEqual(rows('intervenant'), [['Professional', 'Lou', 'Contact records', 'lou@example.test']]);
  assert.equal(elements.get('establishment-overview-status').textContent, '4 rows.');
  for (const [id, count] of Object.entries({
    residents: '1', staff: '1', 'resident-contacts': '1', 'caregiver-contacts': '0', 'intervenant-contacts': '1'
  })) assert.equal(elements.get(`establishment-count-${id}`).textContent, count);
  values['/api/establishment/contacts'] = { contacts: [] };
  values['/api/establishment/residents'] = { residents: [] };
  values['/api/establishment/staff'] = { staff: [] };
  await context.load();
  assert.equal(elements.get('establishment-overview-status').textContent, 'No people registered.');
  context.fetch = async () => { throw new Error('Données indisponibles'); };
  await context.load();
  assert.equal(elements.get('establishment-count-residents').textContent, '—');
  assert.equal(elements.get('establishment-count-intervenant-contacts').textContent, '—');
  assert.equal(elements.get('establishment-overview-status').textContent, 'Données indisponibles');
});

test('establishment staff empty state follows the selected language', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = source.indexOf('    function capturerSessionEtablissement()');
  const end = source.indexOf("    document.getElementById('establishment-staff-form')", start);
  assert.ok(start >= 0 && end > start);
  const status = { textContent: '' };
  const list = { replaceChildren() {} };
  const context = {
    connectedUser: { id: 'director', role: 'establishment' },
    notificationPreferencesSession: { userId: 'director', role: 'establishment', authorization: 'Bearer session' },
    establishmentContactsEditable: true,
    SERVER_URL: '',
    window: {
      generationLiaisonTranslate: text => text === 'Aucun compte soignant.'
        ? 'No care staff accounts.' : text,
      generationLiaisonTranslateError: message => message
    },
    document: { getElementById: id => id === 'establishment-staff-list' ? list : status },
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    fetch: async () => ({ staff: [] }),
    readResponse: async response => response
  };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.load = chargerSoignantsEtablissement;`, context);
  await context.load();
  assert.equal(status.textContent, 'No care staff accounts.');
});

function createAccountManagement(kind) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = source.indexOf('    function capturerSessionEtablissement()');
  const end = source.indexOf("    document.getElementById('establishment-staff-form')", start);
  const residentStart = source.indexOf('    async function chargerResidentsEtablissement()');
  const residentEnd = source.indexOf('    function reinitialiserContactEtablissement()', residentStart);
  assert.ok(start >= 0 && end > start && residentStart > end && residentEnd > residentStart);
  let authorization = 'Bearer old', confirm = () => true, getResult, finish, reject;
  const pending = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  const node = () => ({
    children: [], handlers: {}, value: '', disabled: false, textContent: '',
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, callback) { this.handlers[name] = callback; },
    setAttribute() {}
  });
  const list = node(), status = node(), calls = [], toasts = [];
  const context = {
    connectedUser: { id: 'director', role: 'establishment' },
    notificationPreferencesSession: { userId: 'director', role: 'establishment', authorization },
    establishmentContactsEditable: true,
    authHeaders: () => ({ Authorization: authorization }),
    document: {
      getElementById: id => id.endsWith('-list') ? list : status,
      createElement: node
    },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    confirm: text => confirm(text),
    SERVER_URL: '',
    fetch: (url, options) => {
      calls.push({ url, options });
      if (options.method === 'POST') return pending;
      if (getResult) return getResult;
      const person = { id: `${kind}-id`, first_name: 'Camille', last_name: 'Exemple', identifier: 'ABC' };
      return Promise.resolve(kind === 'staff' ? { staff: [person] } : { residents: [person] });
    },
    readResponse: async response => response,
    chargerTableauEtablissement: async () => calls.push({ overview: true }),
    showToast: (...args) => toasts.push(args),
    console: { error() {} }
  };
  vm.runInNewContext(source.slice(start, end) + source.slice(residentStart, residentEnd), context);
  return {
    context, list, status, calls, toasts, finish, reject,
    setAuthorization: value => { authorization = value; }, setConfirm: value => { confirm = value; },
    setGet: value => { getResult = value; },
    load: () => kind === 'staff' ? context.chargerSoignantsEtablissement() : context.chargerResidentsEtablissement()
  };
}

test('stale establishment account controls cannot reset or disable another session', async () => {
  for (const [kind, action] of [['staff', 'reset'], ['staff', 'disable'], ['residents', 'reset']]) {
    for (const phase of ['before', 'confirmation']) {
      const app = createAccountManagement(kind);
      await app.load();
      const item = app.list.children[0], form = item.children[1], button = form.children[1];
      form.children[0].value = 'temporary-password';
      if (phase === 'before') app.setAuthorization('Bearer new');
      else app.setConfirm(() => { app.setAuthorization('Bearer new'); return true; });
      if (action === 'reset') await form.handlers.submit({ preventDefault() {} });
      else await item.children[2].handlers.click();
      assert.equal(app.calls.length, 1, `${kind} ${action} ${phase}`);
      if (phase === 'before') assert.match(app.toasts[0][0], /session a changé/);
      assert.equal(button.disabled, false);
    }
  }
});

test('late establishment account actions do not alter a newer session', async () => {
  for (const [kind, action] of [['staff', 'reset'], ['staff', 'disable'], ['residents', 'reset']]) {
    for (const outcome of ['success', 'failure']) {
      const app = createAccountManagement(kind);
      await app.load();
      const item = app.list.children[0], form = item.children[1], password = form.children[0];
      password.value = 'temporary-password';
      const running = action === 'reset'
        ? form.handlers.submit({ preventDefault() {} })
        : item.children[2].handlers.click();
      assert.equal(app.calls[1].options.headers.Authorization, 'Bearer old');
      if (action === 'reset') assert.equal(JSON.parse(app.calls[1].options.body).password, 'temporary-password');
      app.setAuthorization('Bearer new');
      password.value = 'new-session-password';
      app.status.textContent = 'new-session';
      if (outcome === 'success') app.finish({});
      else app.reject(new Error('old error'));
      await running;
      assert.equal(app.calls.length, 2, `${kind} ${action} ${outcome}`);
      assert.equal(password.value, 'new-session-password');
      assert.equal(app.status.textContent, 'new-session');
    }
  }
});

test('current establishment password reset preserves a newly edited password', async () => {
  for (const kind of ['staff', 'residents']) {
    const app = createAccountManagement(kind);
    await app.load();
    const form = app.list.children[0].children[1], password = form.children[0];
    password.value = 'temporary-password';
    const running = form.handlers.submit({ preventDefault() {} });
    await form.handlers.submit({ preventDefault() {} });
    assert.equal(app.calls.length, 2);
    password.value = 'new draft';
    app.finish({});
    await running;
    assert.equal(password.value, 'new draft');
    assert.match(app.status.textContent, /Mot de passe/);
  }
});

test('current staff disable refreshes the account list and overview', async () => {
  const app = createAccountManagement('staff');
  await app.load();
  const running = app.list.children[0].children[2].handlers.click();
  app.finish({});
  await running;
  assert.equal(app.calls.length, 4);
  assert.match(app.calls[1].url, /\/staff\/staff-id\/disable$/);
  assert.match(app.calls[2].url, /\/staff$/);
  assert.equal(app.calls[3].overview, true);
});

test('establishment account lists ignore stale session responses', async () => {
  for (const kind of ['staff', 'residents']) {
    const app = createAccountManagement(kind);
    let finish;
    app.setGet(new Promise(resolve => { finish = resolve; }));
    const loading = app.load();
    app.setAuthorization('Bearer new');
    app.status.textContent = 'new-session';
    finish(kind === 'staff'
      ? { staff: [{ id: 'old', first_name: 'Old', last_name: 'Staff', identifier: 'A' }] }
      : { residents: [{ id: 'old', first_name: 'Old', last_name: 'Resident', identifier: 'B' }] });
    await loading;
    assert.equal(app.list.children.length, 0);
    assert.equal(app.status.textContent, 'new-session');
  }
});

test('newer establishment account lists win over earlier requests', async () => {
  for (const kind of ['staff', 'residents']) {
    const app = createAccountManagement(kind);
    let finishFirst, finishSecond;
    app.setGet(new Promise(resolve => { finishFirst = resolve; }));
    const first = app.load();
    app.setGet(new Promise(resolve => { finishSecond = resolve; }));
    const second = app.load();
    const record = id => ({ id, first_name: id, last_name: 'Exemple', identifier: id });
    finishSecond(kind === 'staff' ? { staff: [record('new')] } : { residents: [record('new')] });
    await second;
    finishFirst(kind === 'staff' ? { staff: [record('old')] } : { residents: [record('old')] });
    await first;
    assert.equal(app.list.children.length, 1);
    assert.match(app.list.children[0].children[0].textContent, /new/);
  }
});

function createAccountForm(kind, phase) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const helperStart = source.indexOf('    function capturerSessionEtablissement()');
  const helperEnd = source.indexOf('    let establishmentStaffLoadId', helperStart);
  const formId = `establishment-${kind === 'staff' ? 'staff' : 'resident'}-form`;
  const start = source.indexOf(`    document.getElementById('${formId}').addEventListener`);
  const end = source.indexOf(kind === 'staff' ? '    let careLoadId' :
    "    document.getElementById('establishment-contact-form').addEventListener", start);
  assert.ok(helperStart >= 0 && helperEnd > helperStart && start > helperEnd && end > start);
  let authorization = 'Bearer old', finish, reject, started;
  const startedPromise = new Promise(resolve => { started = resolve; });
  const pending = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  const nodes = {}, calls = [];
  const node = () => ({
    value: '', textContent: '', disabled: false, handlers: {},
    addEventListener(name, callback) { this.handlers[name] = callback; }
  });
  const element = id => nodes[id] || (nodes[id] = node());
  const button = node();
  const form = element(formId);
  form.querySelector = () => button;
  form.reset = () => { form.resets = (form.resets || 0) + 1; };
  const prefix = kind === 'staff' ? 'staff' : 'establishment-resident';
  for (const [field, value] of [['first-name', ' Camille '], ['last-name', ' Exemple '],
    ['birth-date', '1940-01-01'], ['password', 'temporary-password']]) element(`${prefix}-${field}`).value = value;
  const context = {
    connectedUser: { id: 'director', role: 'establishment' },
    notificationPreferencesSession: { userId: 'director', role: 'establishment', authorization },
    establishmentContactsEditable: true,
    establishmentStaffCreations: new Set(), establishmentResidentCreations: new Set(),
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    SERVER_URL: '',
    fetch: (url, options) => {
      calls.push({ url, options });
      if (phase === 'response' || phase === 'failure') { started(); return pending; }
      return Promise.resolve({ identifier: 'ABC' });
    },
    readResponse: async response => response,
    chargerSoignantsEtablissement: async () => {
      calls.push({ refresh: 'staff' });
      if (phase === 'list') { started(); return pending; }
      if (phase === 'refresh-failure') return false;
      return true;
    },
    chargerResidentsEtablissement: async () => {
      calls.push({ refresh: 'resident' });
      if (phase === 'list') { started(); return pending; }
      if (phase === 'refresh-failure') return false;
      return true;
    },
    chargerTableauEtablissement: async () => {
      calls.push({ refresh: 'overview' });
      if (phase === 'overview') { started(); return pending; }
      if (phase === 'overview-failure') return false;
      return true;
    },
    console: { error() {} }
  };
  vm.runInNewContext(source.slice(helperStart, helperEnd) + source.slice(start, end), context);
  return { context, element, button, form, calls, finish, reject, started: startedPromise, prefix,
    setAuthorization: value => { authorization = value; },
    submit: () => form.handlers.submit({ preventDefault() {}, currentTarget: form }) };
}

test('stale establishment creation forms cannot use another session', async () => {
  for (const kind of ['staff', 'resident']) {
    const app = createAccountForm(kind, 'normal');
    app.setAuthorization('Bearer new');
    await app.submit();
    assert.equal(app.calls.length, 0);
    assert.match(app.element(`establishment-${kind === 'staff' ? 'staff' : 'residents'}-status`).textContent, /session a changé/);
  }
});

test('late establishment creation cannot alter a newer session', async () => {
  for (const kind of ['staff', 'resident']) {
    const phases = kind === 'staff' ? ['response', 'failure', 'list', 'overview'] : ['response', 'failure', 'list'];
    for (const phase of phases) {
      const app = createAccountForm(kind, phase);
      const creating = app.submit();
      await app.started;
      app.setAuthorization('Bearer new');
      app.element(`${app.prefix}-first-name`).value = 'New draft';
      const status = app.element(`establishment-${kind === 'staff' ? 'staff' : 'residents'}-status`);
      status.textContent = 'new-session';
      const requestsBefore = app.calls.length;
      if (phase === 'failure') app.reject(new Error('old error'));
      else if (phase === 'response') app.finish({ identifier: 'ABC' });
      else app.finish(true);
      await creating;
      assert.equal(app.calls.length, requestsBefore, `${kind} ${phase}`);
      assert.equal(status.textContent, 'new-session');
      assert.equal(app.element(`${app.prefix}-first-name`).value, 'New draft');
      assert.equal(app.calls[0].options.headers.Authorization, 'Bearer old');
    }
  }
});

test('establishment creation preserves edited drafts and prevents duplicate submissions', async () => {
  for (const kind of ['staff', 'resident']) {
    const app = createAccountForm(kind, 'response');
    const creating = app.submit();
    await app.started;
    app.button.disabled = false;
    await app.submit();
    assert.equal(app.calls.length, 1);
    app.element(`${app.prefix}-first-name`).value = 'New draft';
    app.finish({ identifier: 'ABC' });
    await creating;
    assert.equal(app.form.resets, undefined);
    assert.equal(app.element(`${app.prefix}-first-name`).value, 'New draft');
    assert.match(app.element(`establishment-${kind === 'staff' ? 'staff' : 'residents'}-status`).textContent, /ABC/);
    assert.equal(app.button.disabled, false);
  }
});

test('created account identifier remains visible if list refresh fails', async () => {
  for (const kind of ['staff', 'resident']) {
    const app = createAccountForm(kind, 'refresh-failure');
    await app.submit();
    const status = app.element(`establishment-${kind === 'staff' ? 'staff' : 'residents'}-status`).textContent;
    assert.match(status, /ABC/);
    assert.match(status, /Actualisation impossible/);
    assert.equal(app.button.disabled, false);
  }
  const app = createAccountForm('staff', 'overview-failure');
  await app.submit();
  assert.match(app.element('establishment-staff-status').textContent, /ABC.*Actualisation impossible/);
});

test('failed account creation keeps the form and reports the error', async () => {
  for (const kind of ['staff', 'resident']) {
    const app = createAccountForm(kind, 'failure');
    const creating = app.submit();
    await app.started;
    app.reject(new Error('Création refusée'));
    await creating;
    assert.equal(app.form.resets, undefined);
    assert.equal(app.element(`${app.prefix}-first-name`).value, ' Camille ');
    assert.equal(app.element(`establishment-${kind === 'staff' ? 'staff' : 'residents'}-status`).textContent, 'Création refusée');
    assert.equal(app.button.disabled, false);
  }
});

test('late establishment overview cannot populate a newer session', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = source.indexOf('    function reinitialiserChiffresEtablissement()');
  const end = source.indexOf('    async function chargerSoignantsEtablissement()', start);
  let authorization = 'Bearer old';
  const pending = [], nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { children: [], textContent: '', replaceChildren() { this.children = []; }, append(...items) { this.children.push(...items); } });
    return nodes.get(id);
  };
  const context = {
    connectedUser: { id: 'director', role: 'establishment' },
    notificationPreferencesSession: { userId: 'director', role: 'establishment', authorization },
    establishmentOverviewLoadId: 0, SERVER_URL: '',
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: element, createElement: () => ({ append() {} }) },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    fetch: () => new Promise(resolve => pending.push(resolve)),
    readResponse: async response => response, console: { error() {} }
  };
  vm.runInNewContext(source.slice(start, end), context);
  const loading = context.chargerTableauEtablissement();
  authorization = 'Bearer new';
  element('establishment-overview-status').textContent = 'new-session';
  pending[0]({ contacts: [] });
  pending[1]({ residents: [{ first_name: 'Old', last_name: 'Resident' }] });
  pending[2]({ staff: [] });
  await loading;
  assert.equal(element('establishment-overview-status').textContent, 'new-session');
  assert.equal(element('establishment-overview-resident').children.length, 0);
});

test('home explanations for director and staff start closed without hiding actions', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const director = source.slice(source.indexOf('<div id="screen-establishment"'), source.indexOf('<div id="screen-staff"'));
  const staff = source.slice(source.indexOf('<div id="screen-staff"'), source.indexOf('<div id="screen-aidant"'));
  assert.match(director, /<details class="senior-disclosure" data-close-on-mouse-leave>\s*<summary>Informations sur les tableaux<\/summary>[\s\S]*?<\/details>\s*<div class="form-card"[^>]*><h4>Résidents/);
  assert.match(staff, /<details class="senior-disclosure" data-close-on-mouse-leave>\s*<summary>Informations sur le carnet et les messages<\/summary>[\s\S]*?<\/details>\s*<button type="button" onclick="chargerResidentsSoignant\(\)"/);
  assert.match(staff, /id="care-staff-nonmedical"[^>]*required/);
});

test('only the director workspace offers the shareable sign-in link', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const login = source.slice(source.indexOf('<form id="login-section"'), source.indexOf('<form id="resident-login-section"'));
  const director = source.slice(source.indexOf('<div id="screen-establishment"'), source.indexOf('<div id="screen-staff"'));
  assert.doesNotMatch(login, /resident-login-section|connexion-etablissement/);
  assert.match(director, /data-establishment-panel="establishment-login-panel"/);
  assert.match(director, /id="establishment-login-panel" hidden/);

  const start = source.indexOf('    function afficherConnexionInitiale()');
  const end = source.indexOf('    async function requestSession(', start);
  assert.ok(start >= 0 && end > start);
  const link = { value: '', focus() { this.focused = true; }, select() { this.selected = true; } };
  const status = { textContent: '' };
  const loginSection = { style: {} };
  const residentSection = { style: {} };
  const elements = {
    'establishment-login-link': link, 'establishment-login-link-status': status,
    'login-section': loginSection, 'resident-login-section': residentSection,
    'self-registration-choice': {}, 'staff-login-help': {}
  };
  let copied;
  let registrationOpened = false;
  const context = {
    URL, URLSearchParams, SERVER_URL: 'https://example.test', connectedUser: { role: 'establishment' },
    document: { getElementById: id => elements[id] },
    navigator: { clipboard: { writeText: async value => { copied = value; } } },
    window: { location: { hash: '#connexion-etablissement' }, generationLiaisonTranslate: value => value },
    basculerFormulaire: value => { registrationOpened = value; }
  };
  vm.runInNewContext(source.slice(start, end), context);
  await context.copierLienConnexionEtablissement();
  assert.equal(copied, 'https://example.test/app-mobile.html#connexion-etablissement');
  context.afficherConnexionInitiale();
  assert.equal(loginSection.style.display, 'none');
  assert.equal(residentSection.style.display, 'block');
  context.window.location.hash = '#inscription';
  context.afficherConnexionInitiale();
  assert.equal(registrationOpened, true);
  context.navigator.clipboard = undefined;
  await context.copierLienConnexionEtablissement();
  assert.equal(link.focused, true);
  assert.equal(link.selected, true);
  assert.match(status.textContent, /copiez le lien sélectionné/);
  context.connectedUser = { role: 'staff' };
  copied = undefined;
  context.navigator.clipboard = { writeText: async value => { copied = value; } };
  await context.copierLienConnexionEtablissement();
  assert.equal(copied, undefined);
  assert.match(source, /if \(!token\) \{[\s\S]*?afficherConnexionInitiale\(\);[\s\S]*?return;/);
});

test('admin account creation sends no password and reports activation delivery failures', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf("    document.getElementById('admin-create-account-form').addEventListener");
  const end = source.indexOf("    document.getElementById('account-invitation-form').addEventListener", start);
  assert.ok(start >= 0 && end > start);
  const ids = {
    'admin-create-first-name': { value: ' Camille ' }, 'admin-create-last-name': { value: ' Exemple ' },
    'admin-create-email': { value: ' camille@example.test ' }, 'admin-create-role': { value: 'establishment' },
    'admin-create-confirmed': { checked: true }, 'admin-create-account-status': { textContent: '' }
  };
  let handler;
  let delivery = true;
  let english = false;
  const translations = {
    'Compte créé. Un lien d’activation a été envoyé à la personne.':
      'Account created. An activation link has been sent to the person.',
    'Compte créé, mais l’e-mail n’a pas pu être envoyé. Après une minute, demandez à la personne de créer son mot de passe avec « Mot de passe oublié » sur la page de connexion.':
      'Account created, but the email could not be sent. After one minute, ask the person to set their password using “Forgot password” on the sign-in page.'
  };
  let sent;
  const button = {};
  const form = { querySelector: () => button, reset() { this.resetCalled = true; } };
  const context = {
    document: { getElementById(id) { return id === 'admin-create-account-form'
      ? { addEventListener: (_, fn) => { handler = fn; } } : ids[id]; } },
    window: { generationLiaisonTranslate: text => english ? translations[text] || text : text },
    adminRequest: async (url, options) => { sent = { url, body: options.body }; return { activationEmailSent: delivery }; },
    loadOverview: async () => {}
  };
  vm.runInNewContext(source.slice(start, end), context);
  await handler({ preventDefault() {}, currentTarget: form });
  assert.equal(sent.url, '/api/admin/accounts');
  assert.equal(sent.body.email, 'camille@example.test');
  assert.equal(sent.body.role, 'establishment');
  assert.equal(sent.body.confirmed, true);
  assert.equal(Object.hasOwn(sent.body, 'password'), false);
  assert.equal(form.resetCalled, true);
  assert.match(ids['admin-create-account-status'].textContent, /lien d’activation a été envoyé/);
  delivery = false;
  await handler({ preventDefault() {}, currentTarget: form });
  assert.match(ids['admin-create-account-status'].textContent, /Compte créé, mais l’e-mail n’a pas pu être envoyé/);
  english = true;
  delivery = true;
  await handler({ preventDefault() {}, currentTarget: form });
  assert.equal(ids['admin-create-account-status'].textContent, translations['Compte créé. Un lien d’activation a été envoyé à la personne.']);
  delivery = false;
  await handler({ preventDefault() {}, currentTarget: form });
  assert.equal(ids['admin-create-account-status'].textContent, translations['Compte créé, mais l’e-mail n’a pas pu être envoyé. Après une minute, demandez à la personne de créer son mot de passe avec « Mot de passe oublié » sur la page de connexion.']);
  assert.equal(button.disabled, false);
});

test('admin site monitor requests its review in the selected interface language', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf("    document.getElementById('site-monitor-review').addEventListener");
  const end = source.indexOf("    document.getElementById('assistant-settings-form').addEventListener", start);
  assert.ok(start >= 0 && end > start);
  let handler;
  let sent;
  const button = { disabled: false };
  const status = { textContent: '' };
  const context = {
    window: {
      confirm: () => true,
      generationLiaisonTranslate: text => text,
      generationLiaisonLocale: () => 'en'
    },
    document: {
      getElementById(id) {
        return id === 'site-monitor-review'
          ? { addEventListener: (_, fn) => { handler = fn; } }
          : status;
      }
    },
    adminRequest: async (url, options) => {
      sent = { url, body: options.body };
      return { review: 'Review in English' };
    }
  };
  vm.runInNewContext(source.slice(start, end), context);
  await handler({ currentTarget: button });
  assert.equal(sent.url, '/api/admin/site-monitor/review');
  assert.equal(sent.body.confirmed, true);
  assert.equal(sent.body.language, 'en');
  assert.equal(status.textContent, 'Review in English');
  assert.equal(button.disabled, false);
});

test('admin assistant toggle keeps its button label in the selected language', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf("    document.getElementById('assistant-toggle-button').addEventListener");
  const end = source.indexOf("    document.getElementById('logout-button').addEventListener", start);
  assert.ok(start >= 0 && end > start);
  let handler;
  const button = { dataset: { enabled: 'false' }, disabled: false, textContent: '' };
  const messages = [];
  const translations = {
    'Désactiver Louis': 'Disable Louis',
    'Activer Louis': 'Enable Louis',
    'Louis activé.': 'Louis enabled.',
    'Louis désactivé.': 'Louis disabled.'
  };
  const context = {
    window: { generationLiaisonTranslate: text => translations[text] || text },
    document: {
      getElementById: () => ({ addEventListener: (_, fn) => { handler = fn; } })
    },
    adminRequest: async (url, options) => ({ enabled: options.body.enabled }),
    setStatus: message => messages.push(context.window.generationLiaisonTranslate(message))
  };
  vm.runInNewContext(source.slice(start, end), context);
  await handler({ currentTarget: button });
  assert.equal(button.textContent, 'Disable Louis');
  assert.equal(button.dataset.enabled, 'true');
  assert.equal(messages.pop(), 'Louis enabled.');
  await handler({ currentTarget: button });
  assert.equal(button.textContent, 'Enable Louis');
  assert.equal(button.dataset.enabled, 'false');
  assert.equal(messages.pop(), 'Louis disabled.');
  assert.equal(button.disabled, false);
});

test('director actions open only the requested panel and can close it', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = source.indexOf('    function fermerActionsEtablissement()');
  const end = source.indexOf('    async function chargerTableauEtablissement()', start);
  assert.ok(start >= 0 && end > start);
  const headings = {};
  const panels = Object.fromEntries(['one', 'two'].map(id => [id, {
    hidden: true,
    scrollIntoView() {},
    querySelector(selector) {
      if (selector !== 'h3') return null;
      return headings[id] ||= {
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        focus() { this.focused = true; }
      };
    }
  }]));
  const buttons = Object.keys(panels).map(id => ({
    dataset: { establishmentPanel: id }, expanded: '',
    setAttribute(name, value) { assert.equal(name, 'aria-expanded'); this.expanded = value; }
  }));
  const context = { document: { querySelectorAll: () => buttons, getElementById: id => panels[id] } };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.open = ouvrirActionEtablissement;`, context);
  context.open(buttons[0]);
  assert.equal(panels.one.hidden, false);
  assert.equal(buttons[0].expanded, 'true');
  assert.equal(headings.one.attributes.tabindex, '-1');
  assert.equal(headings.one.focused, true);
  context.open(buttons[1]);
  assert.equal(panels.one.hidden, true);
  assert.equal(panels.two.hidden, false);
  context.open(buttons[1]);
  assert.equal(panels.two.hidden, true);
  assert.equal(buttons[1].expanded, 'false');
  assert.match(source, /#screen-establishment \[data-establishment-panel\] h3:focus\s*\{\s*outline: 3px solid #163b72/);
  assert.ok(source.indexOf('data-establishment-panel="establishment-profile-panel"') < source.indexOf('id="establishment-overview-resident"'));
});

test('administrative closure requires a reason and confirmation before requesting it', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    async function initiateAccountClosure(');
  const end = source.indexOf("    document.getElementById('admin-create-account-form')", start);
  assert.ok(start >= 0 && end > start);
  const requests = [];
  const statuses = [];
  let confirmed = false;
  let overviewLoaded = true;
  const context = {
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    prompt: () => 'Motif administratif suffisamment détaillé',
    confirm: () => confirmed,
    adminRequest: async (...args) => { requests.push(args); },
    loadOverview: async () => overviewLoaded,
    setStatus: (...args) => statuses.push(args)
  };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.close = initiateAccountClosure;`, context);
  const button = { disabled: false };
  await context.close({ id: 'one', name: 'Compte exemple' }, button);
  assert.equal(requests.length, 0);
  confirmed = true;
  await context.close({ id: 'one', name: 'Compte exemple' }, button);
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], '/api/admin/accounts/one/closure');
  assert.equal(requests[0][1].body.confirmed, true);
  assert.equal(statuses.at(-1)[0],
    'Clôture administrative lancée. Le compte est désactivé ; le traitement reste à examiner.');
  overviewLoaded = false;
  button.disabled = false;
  await context.close({ id: 'one', name: 'Compte exemple' }, button);
  assert.deepEqual(statuses.at(-1), [
    'Action effectuée, mais le tableau de bord n’a pas pu être actualisé. Rechargez la page.', true
  ]);
});
