const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

test('admin login shows progress and marks a short secret code invalid', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  assert.match(source, /<button id="admin-login-submit"[^>]*type="submit">Se connecter<\/button>/);
  assert.match(source, /button\.textContent = window\.generationLiaisonTranslate\('Connexion en cours…'\)/);
  assert.match(source, /event\.currentTarget\.setAttribute\('aria-busy', 'true'\)/);
  assert.match(source, /adminCodeInput\.setAttribute\('aria-invalid', 'true'\)/);
  assert.match(source, /adminCodeInput\.focus\(\)/);
  assert.match(source, /oninput="clearAdminLoginError\(this\)"/);
  assert.match(source, /function clearAdminLoginError\(input\)[\s\S]*removeAttribute\?\.?\('aria-invalid'\)[\s\S]*showLoginError\(''\)/);
});

test('administrator confirms a pending request and refreshes without losing an unfinished note', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    async function loadSeniorLinkRequests()');
  const end = source.indexOf('    async function loadSeniorLinkRemovals()', start);
  const emailStart = source.indexOf('    function emailNode(');
  const emailEnd = source.indexOf('    function addContactCell(', emailStart);
  assert.ok(start !== -1 && end > start);
  assert.ok(emailStart !== -1 && emailEnd > emailStart);
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.value = '';
      this.checked = false;
      this.handlers = {};
      this.attributes = {};
      this.dataset = {};
      this.hidden = false;
    }
    append(...children) { for (const child of children) { this.children.push(child); if (typeof child === 'object') child.parent = this; } }
    replaceChildren() { this.children = []; }
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    setAttribute(name, value) { this.attributes[name] = value; }
    contains(target) { return this === target || this.children.some(child => typeof child === 'object' && child.contains(target)); }
    querySelectorAll(selector) {
      return this.children.flatMap(child => typeof child === 'object'
        ? [...(child.tag === selector ? [child] : []), ...child.querySelectorAll(selector)] : []);
    }
    querySelector(selector) {
      return selector === 'input[type="checkbox"]:checked'
        ? this.querySelectorAll('input').find(input => input.type === 'checkbox' && input.checked) : null;
    }
  }
  const container = new Element('div');
  const count = new Element('p');
  const search = new Element('input');
  const searchEmpty = new Element('p');
  searchEmpty.hidden = true;
  const requests = [{ id: 'request-id', aidant_name: '<test>', aidant_email: 'aidant@example.test',
    senior_name: 'Élodie', senior_email: 'senior@example.test', created_at: '2026-11-30T10:00:00.000Z' }];
  const calls = [];
  const statuses = [];
  let confirmationMessage = '';
  let release;
  const context = {
    document: {
      activeElement: null,
      getElementById: id => id === 'senior-link-request-count' ? count :
        id === 'senior-link-request-search' ? search :
          id === 'senior-link-request-search-empty' ? searchEmpty : container,
      createElement: tag => new Element(tag),
      createTextNode: text => text
    },
    window: {
      generationLiaisonTranslate: text => text,
      confirm: message => { confirmationMessage = message; return true; }
    },
    adminSearchKey: value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(),
    formatDate: date => `date:${new Date(date).toISOString()}`,
    adminRequest: async (url, options) => {
      calls.push({ url, options });
      if (options) return {};
      if (release) return new Promise(resolve => { release = () => resolve({ requests }); });
      return { requests };
    },
    loadOverview: async () => false,
    setStatus: (...args) => statuses.push(args),
    encodeURIComponent
  };
  vm.runInNewContext(`${source.slice(emailStart, emailEnd)}\n${source.slice(start, end)}\nthis.load = loadSeniorLinkRequests;`, context);
  await context.load();
  assert.equal(count.textContent, 'Demandes d’accès en cours : 1 — Demandes affichées : 1');
  const item = container.children[0];
  search.value = 'missing';
  search.oninput();
  assert.equal(count.textContent, 'Demandes d’accès en cours : 1 — Demandes affichées : 0');
  assert.equal(item.hidden, true);
  assert.equal(searchEmpty.hidden, false);
  search.value = 'aidant@example.test';
  search.oninput();
  assert.equal(item.hidden, false);
  assert.equal(searchEmpty.hidden, true);
  assert.match(item.children[0].children[0], /<test>/);
  assert.equal(item.children[0].children[1].href, 'mailto:aidant%40example.test');
  assert.equal(item.children[0].children[3].href, 'mailto:senior%40example.test');
  assert.equal(item.children[1].textContent, 'Demande reçue le date:2026-11-30T10:00:00.000Z.');
  const form = item.children[2];
  const note = form.querySelectorAll('textarea')[0];
  const checkbox = form.querySelectorAll('input')[0];
  assert.equal(note.required, true);
  assert.equal(checkbox.required, true);
  assert.equal(form.children[3].attributes['aria-label'],
    'Confirmer à la place du senior — <test>, Élodie');
  search.value = 'elodie';
  search.oninput();
  assert.equal(item.hidden, false);
  release = () => {};
  const refreshing = context.load();
  note.value = 'Accord vérifié directement par téléphone.';
  release();
  await refreshing;
  assert.equal(container.children[0], item);
  await context.load();
  assert.equal(calls.length, 2);
  checkbox.checked = true;
  await form.handlers.submit({ preventDefault() {} });
  assert.equal(confirmationMessage,
    'Confirmer cet accès après avoir vérifié l’accord du senior ?\n\n<test> — Élodie');
  assert.equal(calls[2].url, '/api/admin/senior-link-requests/request-id/confirm');
  assert.equal(calls[2].options.body.confirmed, true);
  assert.equal(calls[2].options.body.note, note.value);
  assert.equal(container.children.length, 0);
  assert.deepEqual(statuses.at(-1), [
    'Action effectuée, mais le tableau de bord n’a pas pu être actualisé. Rechargez la page.', true
  ]);
});

test('administrator sees the current count of access-removal requests', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    async function loadSeniorLinkRemovals()');
  const end = source.indexOf('    function adminParisMonth()', start);
  assert.ok(start !== -1 && end > start);
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.handlers = {};
      this.attributes = {};
      this.dataset = {};
      this.hidden = false;
      this.value = '';
    }
    append(...children) { this.children.push(...children); }
    replaceChildren() { this.children = []; }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    setAttribute(name, value) { this.attributes[name] = value; }
  }
  const container = new Element('div');
  const count = new Element('p');
  const filter = new Element('select');
  filter.value = 'all';
  const search = new Element('input');
  const searchEmpty = new Element('p');
  searchEmpty.hidden = true;
  let confirmationMessage = '';
  let confirmAction = false;
  const statuses = [];
  let fetchCount = 0;
  let requests = [
    { id: 'removal-id', senior_name: 'Senior', aidant_name: 'Aidant', requested_by: 'senior',
      created_at: '2026-11-30T10:00:00.000Z', code_sent_at: '2099-12-01T10:00:00.000Z',
      code_expires_at: '2099-12-01T10:30:00.000Z', code_expired: false },
    { id: 'removal-id-2', senior_name: 'Senior 2', aidant_name: 'Aidant 2', requested_by: 'aidant',
      created_at: '2026-12-01T11:00:00.000Z' },
    { id: 'removal-id-3', senior_name: 'Émilie', aidant_name: 'Aidant 3', requested_by: 'senior',
      created_at: '1999-12-01T10:00:00.000Z', code_sent_at: '2000-12-01T10:00:00.000Z',
      code_expires_at: '2000-12-01T10:30:00.000Z', code_expired: true }
  ];
  const context = {
    document: {
      getElementById: id => id === 'senior-link-removal-count' ? count :
        id === 'senior-link-removal-filter' ? filter :
          id === 'senior-link-removal-search' ? search :
            id === 'senior-link-removal-search-empty' ? searchEmpty : container,
      createElement: tag => new Element(tag),
      createTextNode: text => text
    },
    window: {
      generationLiaisonTranslate: text => text,
      confirm: message => { confirmationMessage = message; return confirmAction; }
    },
    adminSearchKey: value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(),
    formatDate: date => `date:${new Date(date).toISOString()}`,
    adminRequest: async () => { fetchCount++; return { requests }; },
    loadOverview: async () => false,
    setStatus: (...args) => statuses.push(args),
    encodeURIComponent
  };
  vm.runInNewContext(`${source.slice(start, end)}\nthis.load = loadSeniorLinkRemovals;`, context);
  await context.load();
  assert.equal(count.textContent,
    'Demandes de retrait en cours : 3 — du senior : 2, de l’aidant : 1 — Demandes affichées : 3');
  assert.equal(container.children[0].children[1].textContent, 'Demande reçue le date:2026-11-30T10:00:00.000Z.');
  assert.equal(container.children[0].children[2].textContent,
    'Code envoyé le date:2099-12-01T10:00:00.000Z, valable jusqu’au date:2099-12-01T10:30:00.000Z.');
  assert.equal(container.children[0].children[3].textContent, 'Renvoyer le code par e-mail');
  assert.equal(container.children[0].children[3].attributes['aria-label'],
    'Renvoyer le code par e-mail — Senior, Aidant');
  assert.equal(container.children[1].children[1].textContent, 'Demande reçue le date:2026-12-01T11:00:00.000Z.');
  assert.equal(container.children[1].children[2].textContent, 'Retirer l’association');
  assert.equal(container.children[1].children[2].attributes['aria-label'],
    'Retirer l’association — Senior 2, Aidant 2');
  assert.equal(container.children[2].children[2].textContent,
    'Code envoyé le date:2000-12-01T10:00:00.000Z, expiré le date:2000-12-01T10:30:00.000Z.');
  await container.children[1].children[2].handlers.click();
  assert.equal(confirmationMessage, 'Retirer cette association ?\n\nSenior 2 — Aidant 2');
  search.value = 'emilie';
  search.oninput();
  assert.equal(count.textContent.endsWith('Demandes affichées : 1'), true);
  assert.deepEqual(container.children.map(item => item.hidden), [true, true, false]);
  search.value = 'no match';
  search.oninput();
  assert.equal(searchEmpty.hidden, false);
  assert.equal(count.textContent.endsWith('Demandes affichées : 0'), true);
  search.value = '';
  search.oninput();
  filter.value = 'aidant';
  filter.onchange();
  assert.match(count.textContent, /Demandes affichées : 1$/);
  const visibleRows = () => container.children.filter(item => !item.hidden);
  assert.equal(visibleRows().length, 1);
  assert.equal(visibleRows()[0].children[0].textContent.startsWith('Senior 2'), true);
  filter.value = 'senior';
  filter.onchange();
  assert.match(count.textContent, /Demandes affichées : 2$/);
  assert.equal(visibleRows().length, 2);
  assert.equal(fetchCount, 1);
  confirmAction = true;
  await container.children[1].children[2].handlers.click();
  assert.deepEqual(statuses.at(-1), [
    'Action effectuée, mais le tableau de bord n’a pas pu être actualisé. Rechargez la page.', true
  ]);
  assert.equal(fetchCount, 2);
  requests = [];
  filter.value = 'all';
  await context.load();
  assert.equal(count.textContent,
    'Demandes de retrait en cours : 0 — du senior : 0, de l’aidant : 0 — Demandes affichées : 0');
});

function makeAccountsContext() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function renderAccounts(');
  const end = source.indexOf('    async function ', start);
  assert.ok(start >= 0 && end > start);
  const node = tag => ({
    tag, children: [], style: {}, handlers: {}, attributes: {}, open: false, value: '',
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(event, callback) { this.handlers[event] = callback; },
    focus() {},
    querySelectorAll(selector) {
      const children = this.children.flatMap(child => [child, ...(child.querySelectorAll?.('*') || [])]);
      return selector === '*' ? children : children.filter(child => selector.split(',').includes(child.tag));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    closest() { return { scrollIntoView() {} }; }
  });
  const tbody = node('tbody');
  const limit = node('p');
  const summary = node('div');
  const results = node('p');
  const country = node('select');
  const role = node('select');
  const sort = node('select');
  const search = node('input');
  const state = node('select');
  const resetFilters = node('button');
  const priority = node('div');
  const recent = node('div');
  const monthlyNodes = Object.fromEntries(['admin-report-month', 'admin-export-from', 'admin-export-to',
    'admin-export-monthly', 'admin-monthly-body', 'admin-monthly-comparison', 'admin-export-status'].map(id => [id, node('div')]));
  sort.value = 'name';
  const calls = [];
  const context = {
    document: {
      createElement: node,
      createTextNode: text => ({ ...node('#text'), textContent: text }),
      getElementById: id => id === 'accounts-body' ? tbody : id === 'account-status-summary' ? summary :
        id === 'admin-account-results' ? results :
        id === 'admin-account-country' ? country : id === 'admin-account-sort' ? sort :
        id === 'admin-account-role' ? role : id === 'admin-account-search' ? search : id === 'admin-account-state' ? state :
        id === 'admin-account-filter-reset' ? resetFilters :
        id === 'admin-priority' ? priority : id === 'admin-recent-accounts' ? recent : monthlyNodes[id] || limit
    },
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR',
      generationLiaisonFormatDate: (date, options) => new Intl.DateTimeFormat('fr-FR', options).format(date) },
    roleLabels: {},
    adminCan: () => true,
    addCell: (row, value) => {
      const cell = node('td');
      cell.textContent = value;
      row.append(cell);
      return cell;
    },
    updateAccount: account => calls.push(['account', account.id]),
    initiateAccountClosure: account => calls.push(['closure', account.id]),
    updatePremium: (account, value) => calls.push(['premium', account.id, value]),
    reviewProfessional: (account, status) => calls.push(['professional', account.id, status]),
    ouvrirFicheCompteAdmin: id => calls.push(['details', id]),
    renderEmpty: () => tbody.replaceChildren(),
    formatDate: value => `date:${value}`,
    Date
  };
  const emailStart = source.indexOf('    function emailNode(');
  const emailEnd = source.indexOf('    function addContactCell(', emailStart);
  const helpers = source.slice(source.indexOf('    let adminAccountsCache'), source.indexOf('    let accountDetailsController'));
  const locationLabel = source.slice(source.indexOf('    function libellerCompteAdmin('), source.indexOf('    function createEstablishmentAccountForm('));
  vm.runInNewContext(`${locationLabel}\n${helpers}\n${source.slice(emailStart, emailEnd)}\n${source.slice(start, end)}\nglobalThis.render = renderAccounts; globalThis.isRecent = isRecentAdminAccount;`, context);
  const filtersStart = source.indexOf("    document.getElementById('admin-account-country').addEventListener");
  const filtersEnd = source.indexOf("    document.getElementById('admin-account-details-close')", filtersStart);
  assert.ok(filtersStart >= 0 && filtersEnd > filtersStart);
  vm.runInNewContext(source.slice(filtersStart, filtersEnd), context);
  return { context, tbody, summary, results, country, role, sort, search, state, resetFilters, priority, recent, monthlyNodes, calls };
}

function makeExternalContext(professionals) {
  const { context } = makeAccountsContext();
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    let externalProfessionals =');
  const end = source.indexOf('    function setStatus(', start);
  const ids = ['external-pros-body', 'external-pro-count', 'external-pro-status', 'external-pro-form', 'external-pro-editor',
    'external-pro-editor-title', 'external-pro-save', 'external-pro-cancel', 'external-pro-import',
    'external-pro-import-button', 'external-pro-import-errors', 'ext-import', 'ext-import-format', 'ext-import-header', 'ext-search', 'ext-city-filter',
    'external-pro-preview-button', 'external-pro-preview-status', 'external-pro-import-preview',
    'external-pro-template-button', 'external-pro-template-status',
    'ext-activity-filter', 'ext-siret', 'ext-siret-button', 'ext-name', 'ext-activity', 'ext-phone', 'ext-email',
    'ext-address', 'ext-postal', 'ext-city', 'ext-public-consent', 'ext-sort', 'ext-reset-filters',
    'ext-review-filter', 'ext-missing-city', 'ext-shared-contact', 'ext-missing-city-count', 'ext-shared-contact-count'];
  const nodes = Object.fromEntries(ids.map(id => [id, context.document.createElement('div')]));
  nodes['ext-import-format'].value = 'semicolon';
  const windowEvents = new Map();
  context.window.addEventListener = (name, handler) => windowEvents.set(name, handler);
  context.window.removeEventListener = (name, handler) => {
    if (windowEvents.get(name) === handler) windowEvents.delete(name);
  };
  context.adminView = { hidden: false };
  context.authHeaders = () => ({ Authorization: 'Bearer test-only' });
  for (const node of Object.values(nodes)) { node.focus = () => {}; node.scrollIntoView = () => {}; }
  nodes['external-pro-form'].reset = () => {
    for (const id of ['ext-name', 'ext-activity', 'ext-phone', 'ext-email', 'ext-address', 'ext-postal', 'ext-city', 'ext-siret']) nodes[id].value = '';
  };
  nodes['external-pro-form'].reportValidity = () => true;
  context.document.getElementById = id => nodes[id];
  const cellStart = source.indexOf('    function addCell(');
  const contactEnd = source.indexOf('    function renderEmpty(', cellStart);
  vm.runInNewContext(source.slice(cellStart, contactEnd), context);
  context.renderEmpty = body => body.replaceChildren();
  context.window.generationLiaisonTranslateError = text => text;
  context.window.confirm = () => true;
  const calls = [];
  let resolveSave;
  context.adminRequest = async (url, options) => {
    if (options) {
      calls.push({ url, options });
      return new Promise(resolve => { resolveSave = resolve; });
    }
    return { professionals };
  };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.loadExternal = loadExternalPros; globalThis.parseImport = parseExternalProfessionalImport; globalThis.phoneNode = externalPhoneNode;`, context);
  return { context, nodes, calls, windowEvents, finishSave: value => resolveSave(value) };
}

test('external directory search and filters preserve an editing draft; saving sends an update without SIRET', async () => {
  const professionals = [
    { id: 'one', name: 'André Exemple', activity: 'Coiffure', phone: '0123456789', city: 'Paris' },
    { id: 'two', name: 'Autre', activity: 'Transport', email: 'contact@example.test', city: 'Lyon' }
  ];
  const { context, nodes, calls, finishSave } = makeExternalContext(professionals);
  await context.loadExternal();
  assert.equal(context.phoneNode('+33 (0)1 23 45 67 89').href, 'tel:+33123456789');
  const invalidPhone = context.phoneNode('javascript:alert(1)');
  assert.equal(invalidPhone.href, undefined);
  assert.equal(invalidPhone.textContent, 'javascript:alert(1)');
  assert.equal(nodes['external-pros-body'].children[1].children[2].children[1].children[0].href, 'mailto:contact%40example.test');
  nodes['ext-sort'].value = 'city';
  nodes['ext-sort'].handlers.change();
  assert.equal(nodes['external-pros-body'].children[0].children[0].textContent, 'Autre');
  nodes['ext-search'].value = 'ANDRE';
  nodes['ext-search'].handlers.input();
  assert.equal(nodes['external-pros-body'].children.length, 1);
  assert.equal(nodes['external-pro-count'].textContent, 'Intervenants affichés : 1 / 2');
  nodes['external-pros-body'].querySelector('button').handlers.click();
  assert.equal(nodes['ext-name'].value, 'André Exemple');
  nodes['ext-name'].value = 'Draft name';
  await context.loadExternal();
  assert.equal(nodes['ext-name'].value, 'Draft name');
  assert.equal(nodes['external-pro-editor'].open, true);
  context.window.confirm = () => false;
  nodes['external-pro-cancel'].handlers.click();
  assert.equal(nodes['ext-name'].value, 'Draft name');
  assert.equal(nodes['external-pro-editor'].open, true);
  nodes['ext-search'].value = '';
  nodes['ext-search'].handlers.input();
  nodes['external-pros-body'].children[0].querySelector('button').handlers.click();
  assert.equal(nodes['ext-name'].value, 'Draft name');
  context.window.confirm = () => true;
  nodes['ext-city-filter'].value = 'Lyon';
  nodes['ext-reset-filters'].handlers.click();
  assert.equal(nodes['ext-city-filter'].value, '');
  assert.equal(nodes['ext-sort'].value, 'name');
  assert.equal(nodes['external-pros-body'].children.length, 2);
  assert.equal(nodes['ext-name'].value, 'Draft name');
  const event = { preventDefault() {}, currentTarget: nodes['external-pro-form'] };
  const saving = nodes['external-pro-form'].handlers.submit(event);
  event.currentTarget = null;
  finishSave({});
  await saving;
  assert.equal(calls[0].url, '/api/admin/external-professionals/one');
  assert.equal(calls[0].options.method, 'PATCH');
  assert.equal(calls[0].options.body.name, 'Draft name');
  assert.equal(Object.hasOwn(calls[0].options.body, 'siret'), false);
  nodes['ext-search'].value = '';
  nodes['ext-city-filter'].value = 'Lyon';
  nodes['ext-city-filter'].handlers.change();
  assert.equal(nodes['external-pros-body'].children[0].children[0].textContent, 'Autre');
  const parsed = context.parseImport('\n André;Coiffure;0123456789;;Rue;69001;Lyon\n\nAutre;Transport;;contact@example.test');
  assert.equal(parsed.lines[0].line, 2);
  assert.equal(parsed.items[0].postalCode, '69001');
  assert.equal(parsed.items[0].city, 'Lyon');
  context.adminRequest = async (url, options) => options
    ? { imported: 1, rejected: 1, rejectedLines: [{ line: 2, error: 'Indiquez au moins un téléphone ou un e-mail.' }] }
    : { professionals };
  nodes['external-pro-import'].reportValidity = () => true;
  nodes['ext-import'].value = '\nValid;Transport;0123456789\nInvalid;Transport\n';
  nodes['external-pro-preview-status'].textContent = 'Old preview';
  nodes['external-pro-import-preview'].append(context.document.createElement('table'));
  await nodes['external-pro-import'].handlers.submit({ preventDefault() {}, currentTarget: nodes['external-pro-import'] });
  assert.equal(nodes['ext-import'].value, 'Invalid;Transport');
  assert.match(nodes['external-pro-import-errors'].children[0].textContent, /^Ligne 3 :/);
  assert.equal(nodes['external-pro-preview-status'].textContent, '');
  assert.equal(nodes['external-pro-import-preview'].children.length, 0);
  assert.throws(() => context.parseImport(Array(501).fill('Name;Service;0123456789').join('\n')), /500/);
  assert.throws(() => context.parseImport('Name;Service;Phone;email;address;postal;city;extra'), /7 maximum/);
});

test('import preview does not submit an import and keeps original line numbers without requiring publication consent', async () => {
  const { context, nodes, calls, finishSave } = makeExternalContext([]);
  nodes['external-pro-import'].reportValidity = () => false;
  const text = '\n<script>Example</script>;Transport;;contact@example.test\n\nInvalid;Transport';
  nodes['ext-import'].value = text;
  const previewing = nodes['external-pro-preview-button'].handlers.click();
  assert.equal(nodes['external-pro-import-button'].disabled, true);
  assert.equal(nodes['ext-import'].disabled, undefined);
  finishSave({
    ready: 1, rejected: 1, rows: [
      { line: 1, professional: { name: '<script>Example</script>', activity: 'Transport', email: 'contact@example.test' }, error: null },
      { line: 2, professional: null, error: 'Indiquez au moins un téléphone ou un e-mail.' }
    ]
  });
  await previewing;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/admin/external-professionals/import-preview');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(nodes['ext-import'].value, text);
  const rows = nodes['external-pro-import-preview'].querySelector('tbody').children;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].children[0].textContent, '2');
  assert.equal(rows[0].children[1].textContent, '<script>Example</script>');
  assert.equal(rows[1].children[0].textContent, '4');
  assert.equal(rows[1].children[5].children[0].textContent, 'Indiquez au moins un téléphone ou un e-mail.');
  assert.match(nodes['external-pro-preview-status'].textContent, /Aucune fiche ajoutée/);
  const filter = nodes['external-pro-import-preview'].querySelector('select');
  filter.value = 'contacts';
  filter.handlers.change();
  assert.ok(rows.every(row => row.hidden));
  const empty = nodes['external-pro-import-preview'].querySelectorAll('p').find(node => node.id === 'external-pro-preview-empty');
  assert.equal(empty.hidden, false);
  assert.equal(empty.textContent, 'Aucune ligne pour ce filtre.');
  filter.value = 'all';
  filter.handlers.change();
  assert.ok(rows.every(row => !row.hidden));
  nodes['ext-import'].value = 'Edited;Transport;;edited@example.test';
  nodes['ext-import'].handlers.input();
  assert.equal(nodes['external-pro-import-preview'].children.length, 0);
  assert.equal(nodes['external-pro-preview-status'].textContent, '');
  assert.equal(nodes['external-pro-import-button'].disabled, false);
});

test('import preview ignores an outdated response and surfaces request failures without submitting an import', async () => {
  const { context, nodes, calls, finishSave } = makeExternalContext([]);
  nodes['ext-import'].value = 'Old;Transport;;old@example.test';
  const previewing = nodes['external-pro-preview-button'].handlers.click();
  nodes['ext-import'].value = 'New;Transport;;new@example.test';
  nodes['ext-import'].handlers.input();
  finishSave({ ready: 1, rejected: 0, rows: [{ line: 1, professional: { name: 'Old', activity: 'Transport', email: 'old@example.test' }, error: null }] });
  await previewing;
  assert.equal(nodes['external-pro-import-preview'].children.length, 0);
  assert.match(nodes['external-pro-preview-status'].textContent, /Le texte ou les options ont changé/);
  assert.equal(calls[0].url, '/api/admin/external-professionals/import-preview');
  context.adminRequest = async () => { throw new Error('Preview connection failed'); };
  await nodes['external-pro-preview-button'].handlers.click();
  assert.equal(nodes['external-pro-preview-status'].textContent, 'Preview connection failed');
  assert.equal(nodes['external-pro-import-preview'].children.length, 0);
  assert.equal(nodes['external-pro-preview-button'].disabled, false);
  assert.equal(nodes['external-pro-import-button'].disabled, false);
});

test('import flags contacts in the complete directory once per accepted row without blocking or inferring country codes', async () => {
  const professionals = [
    { id: 'hidden', name: 'Equipe masquée', activity: 'Transport', email: 'Shared@EXAMPLE.test', phone: '+1 202 555 0100', city: 'Paris' },
    { id: 'visible', name: 'Visible', activity: 'Aide', phone: 'Non renseigné', city: 'Lyon' },
    { id: 'international', name: 'International', activity: 'Aide', phone: '+33 (0)1 23 45 67 89', city: 'Paris' }
  ];
  const { context, nodes, calls, finishSave } = makeExternalContext(professionals);
  await context.loadExternal();
  nodes['ext-search'].value = 'Visible';
  nodes['ext-search'].handlers.input();
  assert.equal(nodes['external-pros-body'].children.length, 1);
  const items = [
    { name: 'Deux contacts', activity: 'Transport', email: ' shared@example.test ', phone: '+1 (202) 555-0100' },
    { name: 'Telephone', activity: 'Transport', phone: '+1 202.555.0100' },
    { name: 'Placeholder', activity: 'Aide', phone: 'Non renseigné' },
    { name: 'National', activity: 'Aide', phone: '01 23 45 67 89' },
    { name: 'Nouveau', activity: 'Aide', email: 'new@example.test' },
    { name: 'Refusé', activity: '', email: 'shared@example.test' }
  ];
  const text = items.map(item => [item.name, item.activity, item.phone || '', item.email || ''].join(';')).join('\n');
  nodes['ext-import'].value = text;
  const previewing = nodes['external-pro-preview-button'].handlers.click();
  finishSave({ ready: 5, rejected: 1, rows: items.map((professional, index) => ({
    line: index + 1, professional: index === 5 ? null : professional, error: index === 5 ? 'Activité obligatoire.' : null
  })) });
  await previewing;
  const rows = nodes['external-pro-import-preview'].querySelector('tbody').children;
  const notes = rows.map(row => row.children[5].querySelector('span')?.textContent);
  assert.deepEqual(notes, ['Contact déjà dans l’annuaire', 'Contact déjà dans l’annuaire', undefined, undefined, undefined, undefined]);
  assert.deepEqual(rows[0].children[5].querySelectorAll('span').map(note => note.textContent),
    ['Contact déjà dans l’annuaire', 'Contact partagé entre lignes']);
  assert.match(nodes['external-pro-preview-status'].textContent, /2 ligne\(s\) avec un contact déjà présent/);
  assert.match(nodes['external-pro-preview-status'].textContent, /2 ligne\(s\) partagent un contact dans cet import/);
  assert.equal(nodes['external-pro-import-button'].disabled, false);
  assert.equal(nodes['ext-import'].value, text);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/admin/external-professionals/import-preview');
  await context.loadExternal();
  assert.equal(nodes['external-pro-import-preview'].children.length, 0);
  assert.equal(nodes['external-pro-preview-status'].textContent, '');
  assert.equal(nodes['ext-import'].value, text);
});

test('preview flags shared batch contacts once per accepted line, excluding rejected rows and non-telephone placeholders', async () => {
  const { context, nodes, calls, finishSave } = makeExternalContext([]);
  const items = [
    { name: 'Equipe A', activity: 'Transport', email: ' Shared@EXAMPLE.test ', phone: '+1 202 555 0100' },
    { name: 'Equipe B', activity: 'Transport', email: 'shared@example.test', phone: '+1 (202) 555-0100' },
    { name: 'Indépendant', activity: 'Aide', email: 'solo@example.test' },
    { name: 'Refusé', activity: '', email: 'solo@example.test' },
    { name: 'Sans téléphone A', activity: 'Aide', phone: 'Non renseigné' },
    { name: 'Sans téléphone B', activity: 'Aide', phone: 'Non renseigné' },
    { name: 'National', activity: 'Aide', phone: '01 23 45 67 89' },
    { name: 'International', activity: 'Aide', phone: '+33 (0)1 23 45 67 89' }
  ];
  const lines = items.map(item => [item.name, item.activity, item.phone || '', item.email || ''].join(';'));
  const text = `\n${lines[0]}\n\n${lines.slice(1).join('\n')}`;
  nodes['ext-import'].value = text;
  const previewing = nodes['external-pro-preview-button'].handlers.click();
  finishSave({ ready: 7, rejected: 1, rows: items.map((professional, index) => ({
    line: index + 1, professional: index === 3 ? null : professional, error: index === 3 ? 'Activité obligatoire.' : null
  })) });
  await previewing;
  const rows = nodes['external-pro-import-preview'].querySelector('tbody').children;
  assert.equal(rows[0].children[0].textContent, '2');
  assert.equal(rows[1].children[0].textContent, '4');
  assert.deepEqual(rows.map(row => row.children[5].querySelector('span')?.textContent),
    ['Contact partagé entre lignes', 'Contact partagé entre lignes', undefined, undefined, undefined, undefined, undefined, undefined]);
  assert.match(nodes['external-pro-preview-status'].textContent, /2 ligne\(s\) partagent un contact dans cet import/);
  assert.doesNotMatch(nodes['external-pro-preview-status'].textContent, /contact déjà présent/);
  assert.equal(nodes['external-pro-import-button'].disabled, false);
  assert.equal(nodes['ext-import'].value, text);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/admin/external-professionals/import-preview');
  nodes['ext-import'].value = lines[2];
  nodes['ext-import'].handlers.input();
  assert.equal(nodes['external-pro-import-preview'].children.length, 0);
});

test('preview filters preserve line numbers and submit every text line even when only errors are displayed', async () => {
  const { context, nodes, calls, finishSave } = makeExternalContext([
    { id: 'existing', name: 'Existing', activity: 'Transport', email: 'shared@example.test' }
  ]);
  await context.loadExternal();
  const text = '\nAvec repère;Transport;;shared@example.test\n\nIndépendant;Aide;;new@example.test\nRefusé;Transport';
  nodes['ext-import'].value = text;
  const previewing = nodes['external-pro-preview-button'].handlers.click();
  finishSave({ ready: 2, rejected: 1, rows: [
    { line: 1, professional: { name: 'Avec repère', activity: 'Transport', email: 'shared@example.test' }, error: null },
    { line: 2, professional: { name: 'Indépendant', activity: 'Aide', email: 'new@example.test' }, error: null },
    { line: 3, professional: null, error: 'Indiquez au moins un téléphone ou un e-mail.' }
  ] });
  await previewing;
  const container = nodes['external-pro-import-preview'];
  const filter = container.querySelector('select');
  const count = container.querySelectorAll('p').find(node => node.id === 'external-pro-preview-count');
  const rows = container.querySelector('tbody').children;
  assert.equal(count.textContent, 'Lignes affichées : 3 / 3');
  filter.value = 'contacts';
  filter.handlers.change();
  assert.deepEqual(rows.map(row => row.hidden), [false, true, true]);
  assert.equal(rows[0].children[0].textContent, '2');
  assert.equal(count.textContent, 'Lignes affichées : 1 / 3');
  filter.value = 'all';
  filter.handlers.change();
  assert.ok(rows.every(row => !row.hidden));
  filter.value = 'errors';
  filter.handlers.change();
  assert.deepEqual(rows.map(row => row.hidden), [true, true, false]);
  assert.equal(rows[2].children[0].textContent, '5');
  assert.equal(count.textContent, 'Lignes affichées : 1 / 3');
  assert.equal(calls.length, 1);
  assert.equal(nodes['ext-import'].value, text);
  nodes['external-pro-import'].reportValidity = () => true;
  const importing = nodes['external-pro-import'].handlers.submit({ preventDefault() {}, currentTarget: nodes['external-pro-import'] });
  assert.equal(calls[1].url, '/api/admin/external-professionals/import');
  assert.deepEqual(Array.from(calls[1].options.body.items, item => item.name), ['Avec repère', 'Indépendant', 'Refusé']);
  finishSave({ imported: 2, rejected: 1, rejectedLines: [{ line: 3, error: 'Indiquez au moins un téléphone ou un e-mail.' }] });
  await importing;
  assert.equal(nodes['ext-import'].value, 'Refusé;Transport');
  assert.equal(container.children.length, 0);
});

test('comparison details show only direct matching original lines, deduplicated across contact channels', async () => {
  const { context, nodes, calls, finishSave } = makeExternalContext([]);
  const items = [
    { name: 'Equipe A', activity: 'Transport', email: 'joint@example.test', phone: '+1 202 555 0100' },
    { name: 'Equipe B', activity: 'Transport', email: 'second@example.test', phone: '+1 (202) 555-0100' },
    { name: 'Equipe C', activity: 'Transport', email: 'second@example.test', phone: '+1 202 555 0199' },
    { name: 'Equipe D', activity: 'Transport', email: 'JOINT@example.test', phone: '+1 202.555.0100' },
    { name: 'Refusé', activity: '', email: 'second@example.test', phone: '+1 202 555 0100' },
    { name: 'Indépendant', activity: 'Aide', phone: 'Non renseigné' }
  ];
  const lines = items.map(item => [item.name, item.activity, item.phone, item.email || ''].join(';'));
  const text = `\n${lines[0]}\n\n${lines.slice(1).join('\n')}`;
  nodes['ext-import'].value = text;
  const previewing = nodes['external-pro-preview-button'].handlers.click();
  finishSave({ ready: 5, rejected: 1, rows: items.map((professional, index) => ({
    line: index + 1, professional: index === 4 ? null : professional, error: index === 4 ? 'Activité obligatoire.' : null
  })) });
  await previewing;
  const container = nodes['external-pro-import-preview'];
  const rows = container.querySelector('tbody').children;
  const details = rows.map(row => row.children[5].querySelector('details'));
  assert.deepEqual(details.map(detail => detail?.children[1].textContent), [
    'Lignes : 4, 6',
    'Lignes : 2, 5, 6',
    'Lignes : 4',
    'Lignes : 2, 4',
    undefined,
    undefined
  ]);
  assert.equal(details[0].children[0].textContent, 'Autres lignes (2)');
  assert.equal(details[0].open, false);
  assert.equal(details[0].querySelectorAll('a').length, 0);
  details[0].open = true;
  details[0].handlers.toggle();
  const links = details[0].querySelectorAll('a');
  assert.deepEqual(links.map(link => link.textContent), ['4', '6']);
  assert.equal(links[0].href, '#external-pro-preview-line-4');
  assert.equal(links[0].attributes['aria-label'], 'Voir la ligne 4');
  assert.equal(calls.length, 1);
  assert.equal(nodes['ext-import'].value, text);
  const filter = container.querySelector('select');
  filter.value = 'contacts';
  filter.handlers.change();
  assert.equal(rows.filter(row => !row.hidden).length, 4);
  let focused;
  let scrolled;
  let prevented = false;
  for (const index of [1, 3]) {
    rows[index].focus = () => { focused = rows[index].id; };
    rows[index].scrollIntoView = options => { scrolled = options; };
  }
  links[0].handlers.click({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(focused, 'external-pro-preview-line-4');
  assert.equal(scrolled.block, 'center');
  assert.equal(filter.value, 'contacts');
  filter.value = 'errors';
  filter.handlers.change();
  assert.equal(rows[3].hidden, true);
  links[1].handlers.click({ preventDefault() {} });
  assert.equal(filter.value, 'all');
  assert.equal(rows[3].hidden, false);
  assert.equal(focused, 'external-pro-preview-line-6');
  assert.equal(calls.length, 1);
  assert.equal(nodes['ext-import'].value, text);
  details[0].open = false;
  details[0].handlers.toggle();
  assert.equal(details[0].querySelectorAll('a').length, 0);
  assert.equal(details[0].children[1].textContent, 'Lignes : 4, 6');
  assert.equal(nodes['external-pro-import-button'].disabled, false);
});

test('a maximum-size shared-contact preview creates navigation links only for expanded details', async () => {
  const { nodes, calls, finishSave } = makeExternalContext([]);
  const items = Array.from({ length: 500 }, (_, index) => ({
    name: `Equipe ${index}`, activity: 'Transport', email: 'shared@example.test'
  }));
  nodes['ext-import'].value = '\n' + items.map(item => `${item.name};${item.activity};;${item.email}`).join('\n');
  const previewing = nodes['external-pro-preview-button'].handlers.click();
  finishSave({ ready: 500, rejected: 0, rows: items.map((professional, index) => ({ line: index + 1, professional, error: null })) });
  await previewing;
  const details = nodes['external-pro-import-preview'].querySelectorAll('details');
  assert.equal(details.length, 500);
  assert.ok(details.every(detail => detail.querySelectorAll('a').length === 0));
  details[0].open = true;
  details[0].handlers.toggle();
  const links = details[0].querySelectorAll('a');
  assert.equal(links.length, 499);
  assert.equal(links[0].textContent, '3');
  assert.equal(links[498].textContent, '501');
  assert.equal(details[1].querySelectorAll('a').length, 0);
  details[0].open = false;
  details[0].handlers.toggle();
  assert.equal(details[0].querySelectorAll('a').length, 0);
  assert.equal(calls.length, 1);
});

test('tab-separated parsing preserves empty columns and rejects unsupported table syntax without guessing', () => {
  const { context } = makeExternalContext([]);
  const parsed = context.parseImport('\nLina\tCoiffure\t\tlina@example.test\tRue; de la Gare\t01000\tLyon\n\tTransport\t0123456789\t\t\t\t', 'tab');
  assert.equal(parsed.lines[0].line, 2);
  assert.equal(parsed.items[0].phone, '');
  assert.equal(parsed.items[0].address, 'Rue; de la Gare');
  assert.equal(parsed.items[0].postalCode, '01000');
  assert.equal(parsed.items[1].name, '');
  assert.equal(parsed.items[1].activity, 'Transport');
  assert.equal(parsed.items[1].phone, '0123456789');
  assert.equal(parsed.lines[1].text, '\tTransport\t0123456789\t\t\t\t');
  assert.throws(() => context.parseImport('Lina\tCoiffure\t\tlina@example.test'), /contient des tabulations/);
  assert.throws(() => context.parseImport('"Name"\tService\tPhone', 'tab'), /guillemets/);
  assert.throws(() => context.parseImport('Name\tService\tPhone\tmail\taddress\tpostal\tcity\textra', 'tab'), /7 maximum/);
  assert.throws(() => context.parseImport(Array(501).fill('Name\tService\tPhone').join('\n'), 'tab'), /500/);
  assert.throws(() => context.parseImport('Name;Service;Phone', 'unknown'), /Format d’import invalide/);
});

test('changing the import format ignores pending previews and reports unsupported formats before a request', async () => {
  const { nodes, calls, finishSave } = makeExternalContext([]);
  nodes['ext-import-format'].value = 'tab';
  nodes['ext-import'].value = 'Lina\tCoiffure\t\tlina@example.test';
  const previewing = nodes['external-pro-preview-button'].handlers.click();
  nodes['ext-import-format'].value = 'semicolon';
  nodes['ext-import-format'].handlers.change();
  finishSave({ ready: 1, rejected: 0, rows: [{ line: 1, professional: { name: 'Lina', activity: 'Coiffure', email: 'lina@example.test' }, error: null }] });
  await previewing;
  assert.equal(nodes['external-pro-import-preview'].children.length, 0);
  assert.match(nodes['external-pro-preview-status'].textContent, /Le texte ou les options ont changé/);
  await nodes['external-pro-preview-button'].handlers.click();
  assert.match(nodes['external-pro-preview-status'].textContent, /contient des tabulations/);
  assert.equal(calls.length, 1);
  nodes['ext-import-format'].value = 'unknown';
  await nodes['external-pro-preview-button'].handlers.click();
  assert.equal(nodes['external-pro-preview-status'].textContent, 'Format d’import invalide.');
  assert.equal(calls.length, 1);
  assert.equal(nodes['external-pro-import-button'].disabled, false);
});

test('actual tab-separated imports send empty columns faithfully and retain rejected rows in that format', async () => {
  const { context, nodes, calls, finishSave } = makeExternalContext([]);
  const rejected = '\tTransport\t0123456789\t\t\t\t';
  nodes['ext-import-format'].value = 'tab';
  nodes['ext-import'].value = `\nLina\tCoiffure\t\tlina@example.test\tRue; de la Gare\t01000\tLyon\n${rejected}`;
  nodes['external-pro-import'].reportValidity = () => true;
  const importing = nodes['external-pro-import'].handlers.submit({ preventDefault() {}, currentTarget: nodes['external-pro-import'] });
  assert.equal(nodes['ext-import-format'].disabled, true);
  assert.equal(calls[0].url, '/api/admin/external-professionals/import');
  assert.equal(calls[0].options.body.items[0].address, 'Rue; de la Gare');
  assert.equal(calls[0].options.body.items[0].phone, '');
  assert.equal(calls[0].options.body.items[0].postalCode, '01000');
  assert.equal(calls[0].options.body.items[1].name, '');
  assert.equal(calls[0].options.body.items[1].activity, 'Transport');
  finishSave({ imported: 1, rejected: 1, rejectedLines: [{ line: 2, error: 'Nom obligatoire.' }] });
  await importing;
  assert.equal(nodes['ext-import'].value, rejected);
  assert.equal(context.parseImport(nodes['ext-import'].value, 'tab').items[0].name, '');
  assert.equal(nodes['ext-import-format'].value, 'tab');
  assert.equal(nodes['ext-import-format'].disabled, false);
});

test('explicit header exclusion preserves original numbering and the 500-professional limit in either format', () => {
  const { context } = makeExternalContext([]);
  for (const format of ['semicolon', 'tab']) {
    const separator = format === 'tab' ? '\t' : ';';
    const header = ['Nom', 'Activité', 'Téléphone', 'E-mail', 'Adresse', 'Code postal', 'Ville'].join(separator);
    const row = ['Lina', 'Coiffure', '', 'lina@example.test', '', '01000', 'Lyon'].join(separator);
    const text = `\n${header}\n\n${row}`;
    assert.equal(context.parseImport(text, format).items[0].name, 'Nom');
    const parsed = context.parseImport(text, format, true);
    assert.equal(parsed.headerLine, 2);
    assert.equal(parsed.lines[0].line, 4);
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0].name, 'Lina');
    assert.equal(parsed.items[0].postalCode, '01000');
    assert.equal(context.parseImport([header, ...Array(500).fill(row)].join('\n'), format, true).items.length, 500);
    assert.throws(() => context.parseImport([header, ...Array(501).fill(row)].join('\n'), format, true), /500/);
    assert.throws(() => context.parseImport(header, format, true), /après l’en-tête/);
  }
  assert.throws(() => context.parseImport('"Nom"\tActivité\nLina\tCoiffure\t0123456789', 'tab', true), /guillemets/);
});

test('header previews exclude headings, show original line numbers and ignore responses after an option change', async () => {
  const { nodes, calls, finishSave } = makeExternalContext([]);
  nodes['ext-import-header'].checked = true;
  nodes['ext-import'].value = '\nNom;Activité;Téléphone;E-mail;Adresse;Code postal;Ville\n\nLina;Coiffure;;lina@example.test\n;Transport;0123456789';
  const result = { ready: 1, rejected: 1, rows: [
    { line: 1, professional: { name: 'Lina', activity: 'Coiffure', email: 'lina@example.test' }, error: null },
    { line: 2, professional: null, error: 'Nom obligatoire.' }
  ] };
  const previewing = nodes['external-pro-preview-button'].handlers.click();
  assert.equal(Boolean(nodes['ext-import-header'].disabled), false);
  assert.equal(calls[0].options.body.items.length, 2);
  assert.equal(calls[0].options.body.items[0].name, 'Lina');
  finishSave(result);
  await previewing;
  const rows = nodes['external-pro-import-preview'].querySelector('tbody').children;
  assert.deepEqual(rows.map(row => row.children[0].textContent), ['4', '5']);
  assert.match(nodes['external-pro-preview-status'].textContent, /Ligne d’en-tête ignorée : 2/);
  nodes['ext-import-header'].checked = false;
  nodes['ext-import-header'].handlers.change();
  assert.equal(nodes['external-pro-import-preview'].children.length, 0);
  const pending = nodes['external-pro-preview-button'].handlers.click();
  nodes['ext-import-header'].checked = true;
  nodes['ext-import-header'].handlers.change();
  finishSave(result);
  await pending;
  assert.equal(nodes['external-pro-import-preview'].children.length, 0);
  assert.match(nodes['external-pro-preview-status'].textContent, /Le texte ou les options ont changé/);
});

test('acknowledged partial imports reset the header option so rejected rows are not skipped on retry', async () => {
  const { nodes, calls, finishSave } = makeExternalContext([]);
  const rejected = '\tTransport\t0123456789\t\t\t\t';
  nodes['ext-import-format'].value = 'tab';
  nodes['ext-import-header'].checked = true;
  nodes['ext-import'].value = `Nom\tActivité\tTéléphone\tE-mail\tAdresse\tCode postal\tVille\nLina\tCoiffure\t\tlina@example.test\n${rejected}`;
  nodes['external-pro-import'].reportValidity = () => true;
  const submit = () => nodes['external-pro-import'].handlers.submit({ preventDefault() {}, currentTarget: nodes['external-pro-import'] });
  const importing = submit();
  assert.equal(nodes['ext-import-header'].disabled, true);
  assert.equal(calls[0].options.body.items.length, 2);
  assert.equal(calls[0].options.body.items[0].name, 'Lina');
  finishSave({ imported: 1, rejected: 1, rejectedLines: [{ line: 2, error: 'Nom obligatoire.' }] });
  await importing;
  assert.equal(nodes['ext-import-header'].checked, false);
  assert.equal(nodes['ext-import-header'].disabled, false);
  assert.equal(nodes['ext-import'].value, rejected);
  const retrying = submit();
  assert.equal(calls[1].options.body.items.length, 1);
  assert.equal(calls[1].options.body.items[0].name, '');
  assert.equal(calls[1].options.body.items[0].activity, 'Transport');
  finishSave({ imported: 0, rejected: 1, rejectedLines: [{ line: 1, error: 'Nom obligatoire.' }] });
  await retrying;
  assert.equal(nodes['ext-import'].value, rejected);
});

test('unconfirmed imports preserve the header option and original text rather than discarding rows', async () => {
  const { context, nodes } = makeExternalContext([]);
  const text = 'Nom;Activité;Téléphone\nLina;Coiffure;0123456789';
  nodes['ext-import-header'].checked = true;
  nodes['ext-import'].value = text;
  nodes['external-pro-import'].reportValidity = () => true;
  context.adminRequest = async () => { throw new Error('Connection failed'); };
  await nodes['external-pro-import'].handlers.submit({ preventDefault() {}, currentTarget: nodes['external-pro-import'] });
  assert.equal(nodes['ext-import-header'].checked, true);
  assert.equal(nodes['ext-import-header'].disabled, false);
  assert.equal(nodes['ext-import'].value, text);
  assert.match(nodes['external-pro-status'].textContent, /Import non confirmé/);
});

function importUnloadEvent(windowEvents) {
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  windowEvents.get('beforeunload')?.(event);
  return event;
}

test('nonblank import drafts warn before leaving only while the full administrative session is present', () => {
  const { context, nodes, windowEvents } = makeExternalContext([]);
  assert.equal(windowEvents.has('beforeunload'), false);
  nodes['ext-import'].value = ' \t\n';
  nodes['ext-import'].handlers.input();
  assert.equal(windowEvents.has('beforeunload'), false);
  nodes['ext-import'].value = 'Lina;Coiffure;;lina@example.test';
  nodes['ext-import'].handlers.input();
  const warning = importUnloadEvent(windowEvents);
  assert.equal(warning.prevented, true);
  assert.equal(warning.returnValue, '');
  context.adminCan = () => false;
  assert.equal(importUnloadEvent(windowEvents).prevented, false);
  context.adminCan = () => true;
  context.adminView.hidden = true;
  assert.equal(importUnloadEvent(windowEvents).prevented, false);
  context.adminView.hidden = false;
  context.authHeaders = () => ({});
  assert.equal(importUnloadEvent(windowEvents).prevented, false);
  nodes['ext-import'].value = '';
  nodes['ext-import'].handlers.input();
  assert.equal(windowEvents.has('beforeunload'), false);
});

test('pending, rejected and unconfirmed imports retain the leave warning; a fully acknowledged import clears it', async () => {
  const { context, nodes, finishSave, windowEvents } = makeExternalContext([]);
  const draft = 'Lina;Coiffure;;lina@example.test';
  nodes['ext-import'].value = draft;
  nodes['external-pro-import'].reportValidity = () => true;
  const submit = () => nodes['external-pro-import'].handlers.submit({ preventDefault() {}, currentTarget: nodes['external-pro-import'] });
  const pending = submit();
  assert.equal(importUnloadEvent(windowEvents).prevented, true);
  finishSave({ imported: 0, rejected: 1, rejectedLines: [{ line: 1, error: 'À corriger.' }] });
  await pending;
  assert.equal(nodes['ext-import'].value, draft);
  assert.equal(importUnloadEvent(windowEvents).prevented, true);
  const confirmed = submit();
  finishSave({ imported: 1, rejected: 0, rejectedLines: [] });
  await confirmed;
  assert.equal(nodes['ext-import'].value, '');
  assert.equal(windowEvents.has('beforeunload'), false);
  context.adminRequest = async () => { throw new Error('Connection failed'); };
  nodes['ext-import'].value = draft;
  await submit();
  assert.equal(nodes['ext-import'].value, draft);
  assert.equal(importUnloadEvent(windowEvents).prevented, true);
  assert.match(nodes['external-pro-status'].textContent, /Import non confirmé/);
});

function mockTemplateDownload(context, failClick = false) {
  const createElement = context.document.createElement;
  const downloads = [];
  const blobs = [];
  const revoked = [];
  const timers = [];
  context.Blob = Blob;
  context.URL = {
    createObjectURL(blob) { blobs.push(blob); return `blob:template-${blobs.length}`; },
    revokeObjectURL(url) { revoked.push(url); }
  };
  context.window.setTimeout = callback => timers.push(callback);
  context.document.body = createElement('body');
  context.document.createElement = tag => {
    const element = createElement(tag);
    if (tag === 'a') {
      element.click = () => {
        if (failClick) throw new Error('Download failed');
        downloads.push({ name: element.download, url: element.href });
      };
      element.remove = () => {
        context.document.body.children = context.document.body.children.filter(child => child !== element);
      };
    }
    return element;
  };
  return { downloads, blobs, revoked, timers };
}

test('templates contain only the translated header in the selected format and leave drafts and previews intact', async () => {
  for (const format of ['semicolon', 'tab']) {
    const { context, nodes, calls } = makeExternalContext([{ name: 'Private Example', activity: 'Transport', email: 'private@example.test' }]);
    await context.loadExternal();
    const { downloads, blobs, revoked, timers } = mockTemplateDownload(context);
    context.window.generationLiaisonTranslate = text => format === 'tab' && text === 'Nom' ? 'Name' : text;
    nodes['ext-import-format'].value = format;
    nodes['ext-import-header'].checked = true;
    nodes['ext-import'].value = 'Keep this draft';
    nodes['external-pro-import-preview'].append('Keep this preview');
    nodes['external-pro-template-button'].handlers.click();
    const extension = format === 'tab' ? 'tsv' : 'csv';
    assert.equal(downloads[0].name, `modele-intervenants.${extension}`);
    assert.equal(blobs[0].type, format === 'tab' ? 'text/tab-separated-values;charset=utf-8' : 'text/csv;charset=utf-8');
    const content = Buffer.from(await blobs[0].arrayBuffer()).toString('utf8');
    const separator = format === 'tab' ? '\t' : ';';
    assert.equal(content, '\ufeff' + [format === 'tab' ? 'Name' : 'Nom', 'Activité', 'Téléphone', 'E-mail', 'Adresse', 'Code postal', 'Ville'].join(separator) + '\r\n');
    const filled = content + ['Lina', 'Coiffure', '', 'lina@example.test', '', '01000', 'Lyon'].join(separator);
    const parsed = context.parseImport(filled, format, true);
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0].postalCode, '01000');
    assert.equal(nodes['ext-import'].value, 'Keep this draft');
    assert.equal(nodes['ext-import-header'].checked, true);
    assert.deepEqual(nodes['external-pro-import-preview'].children, ['Keep this preview']);
    assert.equal(calls.length, 0);
    assert.equal(context.document.body.children.length, 0);
    timers.forEach(callback => callback());
    assert.deepEqual(revoked, [downloads[0].url]);
  }
});

test('template preparation errors are visible and failed downloads still release temporary resources', () => {
  const { context, nodes, calls } = makeExternalContext([]);
  const { downloads, blobs, revoked, timers } = mockTemplateDownload(context, true);
  nodes['ext-import-format'].value = 'unknown';
  nodes['external-pro-template-button'].handlers.click();
  assert.equal(nodes['external-pro-template-status'].textContent, 'Format d’import invalide.');
  assert.equal(blobs.length, 0);
  nodes['ext-import-format'].value = 'semicolon';
  nodes['external-pro-template-button'].handlers.click();
  assert.equal(nodes['external-pro-template-status'].textContent, 'Download failed');
  assert.equal(nodes['external-pro-template-status'].style.color, 'var(--danger)');
  assert.equal(downloads.length, 0);
  assert.equal(calls.length, 0);
  assert.equal(context.document.body.children.length, 0);
  timers.forEach(callback => callback());
  assert.deepEqual(revoked, ['blob:template-1']);
});

test('directory review flags shared contacts across filters without conflating placeholders or changing records', async () => {
  const professionals = [
    { id: 'one', name: 'Equipe A', activity: 'Transport', email: ' Shared@EXAMPLE.test ', phone: '+1 202 555 0100', city: 'Paris' },
    { id: 'two', name: 'Equipe B', activity: 'Transport', email: 'shared@example.test', phone: '+1 (202) 555-0100', city: '' },
    { id: 'three', name: 'Independent', activity: 'Coiffure', email: 'other@example.test', phone: 'Non renseigné', city: 'Lyon' },
    { id: 'four', name: 'Sans ville', activity: 'Coiffure', email: 'four@example.test', phone: 'Non renseigné', city: null }
  ];
  const { context, nodes, calls } = makeExternalContext(professionals);
  await context.loadExternal();
  assert.equal(nodes['ext-missing-city-count'].textContent, '2');
  assert.equal(nodes['ext-shared-contact-count'].textContent, '2');
  nodes['ext-search'].value = 'Equipe A';
  nodes['ext-search'].handlers.input();
  assert.equal(nodes['ext-shared-contact-count'].textContent, '1');
  nodes['ext-shared-contact'].handlers.click();
  assert.equal(nodes['ext-review-filter'].value, 'shared-contact');
  assert.equal(nodes['external-pros-body'].children.length, 1);
  assert.equal(nodes['ext-shared-contact'].attributes['aria-pressed'], 'true');
  nodes['ext-reset-filters'].handlers.click();
  assert.equal(nodes['ext-review-filter'].value, '');
  nodes['ext-missing-city'].handlers.click();
  assert.deepEqual(nodes['external-pros-body'].children.map(row => row.children[0].textContent), ['Equipe B', 'Sans ville']);
  assert.equal(nodes['ext-shared-contact-count'].textContent, '2');
  nodes['ext-shared-contact'].handlers.click();
  professionals[1].email = 'new@example.test';
  professionals[1].phone = '+44 20 7946 0100';
  professionals[3].city = 'Marseille';
  await context.loadExternal();
  assert.equal(nodes['ext-shared-contact-count'].textContent, '0');
  assert.equal(nodes['ext-missing-city-count'].textContent, '1');
  assert.equal(nodes['external-pros-body'].children.length, 0);
  assert.equal(calls.length, 0);
});

test('administrative dates distinguish profile creation from registration and include guardian review', () => {
  const { context } = makeAccountsContext();
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function adminProfileFields(');
  const end = source.indexOf('    function renderAdministrativeProfile(', start);
  assert.ok(start >= 0 && end > start);
  context.formatDate = value => value;
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.renderFields = adminProfileFields;`, context);
  const fields = account => {
    const container = context.document.createElement('div');
    context.renderFields(container, account);
    return Object.fromEntries(container.children[0].children.map(group =>
      [group.children[0].textContent, group.children[1].textContent]));
  };
  const profile = fields({ registered: false, profileCreatedAt: '2026-01-01' });
  assert.equal(profile['Créé le'], 'Non enregistrée');
  assert.equal(profile['Profil créé le'], '2026-01-01');
  assert.equal(profile['Ville de l’adresse'], 'Non renseignée');
  assert.equal(profile['Pays de l’adresse'], 'Pays non renseigné');
  const guardian = fields({ registered: true, role: 'aidant', active: true, createdAt: '2026-02-01',
    isLegalGuardian: true, guardianVerificationStatus: 'approved', guardianReviewedAt: '2026-02-03',
    deliveryAddress: { street: '1 rue du Test', postalCode: '75001', city: 'Paris', country: 'France' } });
  assert.equal(guardian['Créé le'], '2026-02-01');
  assert.equal(guardian['Ville de l’adresse'], 'Paris');
  assert.equal(guardian['Pays de l’adresse'], 'France');
  assert.equal(guardian.Tutelle, 'Validé');
  assert.equal(guardian['Tutelle examinée le'], '2026-02-03');
});

test('account states precede collapsed information and preserve access and subscription actions', () => {
  const { context, tbody, calls } = makeAccountsContext();
  const account = { id: 'one', name: 'Senior', email: 'senior@example.test', profileName: 'Fiche du compte',
    role: 'senior', active: true, premiumActive: false,
    teamCount: 0, createdAt: '2026-01-01' };
  context.render([account], {});
  assert.equal(tbody.children[0].children.length, 4);
  const information = tbody.children[0].children[0].children.find(child => child.tag === 'details');
  assert.equal(information.open, false);
  assert.equal(information.children[1].children[1].href, 'mailto:senior%40example.test');
  assert.equal(information.children[2].children[1].textContent, 'Fiche du compte');
  const states = tbody.children[0].children[1].children;
  assert.equal(states[0].children[1].textContent, 'Actif');
  assert.equal(states[1].children[1].textContent, 'Sans abonnement');
  const action = tbody.children[0].children[3];
  const access = action.children[0];
  const subscription = action.children[1];
  assert.equal(access.open, false);
  assert.equal(access.children[0].textContent, 'Gérer l’accès au compte');
  assert.equal(subscription.open, false);
  assert.equal(subscription.children[0].textContent, 'Gérer l’abonnement');
  access.children[1].handlers.click();
  access.children[2].handlers.click();
  const controls = subscription.children[1].children;
  controls[0].value = 'month';
  controls[1].handlers.click();
  assert.deepEqual(calls, [['account', 'one'], ['closure', 'one'], ['premium', 'one', 'month']]);
  context.render([{ ...account, administrator: true }], {});
  assert.equal(tbody.children[0].children[3].children.some(child =>
    child.tag === 'details' && child.children[0].textContent === 'Gérer l’accès au compte'), false);
});

test('pending verifications and inactive subscriptions are highlighted without changing review controls', () => {
  const { context, tbody, summary, state, calls } = makeAccountsContext();
  context.render([
    { id: 'senior', role: 'senior', active: true, premiumActive: true, createdAt: '2026-01-01' },
    { id: 'pro', role: 'pro', active: false, premiumActive: false, verificationStatus: 'pending',
      verificationDocuments: { identity: true, kbis: true }, createdAt: '2026-01-01' },
    { id: 'guardian', role: 'aidant', active: true, premiumActive: false, premiumStatus: 'active',
      premiumUntil: '2020-01-01', isLegalGuardian: true, guardianVerificationStatus: 'pending', createdAt: '2026-01-01' }
  ], {});
  assert.deepEqual(summary.children.map(card => card.querySelector('strong').textContent), ['2', '1', '2', '0', '0', '0', '1', '0', '0']);
  const professionalStates = tbody.children[1].children[1].children;
  assert.equal(professionalStates[0].children[1].textContent, 'Suspendu');
  assert.match(professionalStates[0].children[1].className, /inactive/);
  assert.equal(professionalStates[2].children[1].textContent, 'En attente');
  assert.match(professionalStates[2].children[1].className, /pending/);
  const guardianStates = tbody.children[2].children[1].children;
  assert.equal(guardianStates[1].children[1].textContent, 'Sans abonnement');
  assert.equal(guardianStates[2].children[0].textContent, 'Tuteur légal');
  assert.match(guardianStates[2].children[1].className, /pending/);
  const approve = tbody.children[1].children[2].children.find(button => button.textContent === 'Valider');
  assert.equal(approve.disabled, false);
  assert.equal(calls.length, 0);
  approve.handlers.click();
  assert.deepEqual(calls, [['professional', 'pro', 'approved']]);
  summary.children[6].querySelector('button').handlers.click();
  assert.equal(state.value, 'inactive');
  assert.equal(tbody.children.length, 1);
  assert.match(tbody.children[0].children[1].children[0].children[1].textContent, /Suspendu/);
});

test('tablet card follows pending verifications, counts statuses and preserves real commerce totals when filtering countries', () => {
  const { context, tbody, summary, country, calls } = makeAccountsContext();
  const accounts = [
    { id: 'received', name: 'A', role: 'senior', active: true, country: 'France', tabletStatus: 'delivered' },
    { id: 'ordered', name: 'B', role: 'senior', active: true, country: 'Belgique', tabletStatus: 'ordered' },
    { id: 'shipped', name: 'C', role: 'establishment', active: true, country: 'Belgique', tabletStatus: 'shipped', establishmentSubscriptionActive: true },
    { id: 'unknown', name: 'D', role: 'senior', active: true, tabletStatus: 'unknown' }
  ];
  context.render(accounts, {}, { sales: 7, rentals: 3 });
  const card = summary.children[3];
  assert.equal(summary.children[2].querySelector('span').textContent, 'Vérifications en attente');
  assert.equal(card.querySelector('span').textContent, 'Tablettes');
  assert.equal(card.querySelector('strong').textContent, '1');
  assert.match(card.querySelector('small').textContent, /Commande en cours : 1.*Envoi validé : 1/);
  assert.equal(summary.children[4].children[0].textContent, 'Ventes confirmées');
  assert.equal(summary.children[5].children[0].textContent, 'Locations en cours');
  assert.deepEqual(summary.children.slice(4, 6).map(counter => counter.children[1].textContent), ['7', '3']);
  assert.equal(tbody.children[2].children[1].children[1].children[1].textContent, 'Abonnement actif');
  tbody.children[0].children[0].children[0].handlers.click();
  assert.deepEqual(calls, [['details', 'received']]);
  country.value = 'country:belgique';
  context.render(accounts, {});
  assert.equal(tbody.children.length, 2);
  assert.equal(summary.children[3].querySelector('strong').textContent, '0');
  assert.deepEqual(summary.children.slice(4, 6).map(counter => counter.children[1].textContent), ['7', '3']);
});

test('returned tablet counter filters the account list to returned devices', () => {
  const { context, summary, state, tbody } = makeAccountsContext();
  context.render([
    { id: 'returned', name: 'Returned device', role: 'senior', active: true, tabletStatus: 'returned' },
    { id: 'delivered', name: 'Delivered device', role: 'senior', active: true, tabletStatus: 'delivered' }
  ], {});
  const returnedCard = summary.children.find(card => card.className.includes('returned'));
  assert.equal(returnedCard.querySelector('strong').textContent, '1');
  returnedCard.querySelector('button').handlers.click();
  assert.equal(state.value, 'returned');
  assert.equal(tbody.children.length, 1);
  assert.equal(tbody.children[0].children[0].children[0].textContent, 'Returned device');
});

test('tablet-interest search matches people, choices and delivery addresses', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const searchStart = source.indexOf('    function adminSearchKey(');
  const searchEnd = source.indexOf('    function adminMatchesState(', searchStart);
  const filterStart = source.indexOf('    const tabletInterestLabels = {');
  const filterEnd = source.indexOf('    function renderAdminTabletInterests(', filterStart);
  assert.ok(searchStart >= 0 && searchEnd > searchStart && filterStart >= 0 && filterEnd > filterStart);
  const context = {};
  vm.runInNewContext(`${source.slice(searchStart, searchEnd)}\n${source.slice(filterStart, filterEnd)}\n` +
    'globalThis.filter = filterAdminTabletInterests;', context);
  const interests = [
    { name: 'Lise Martin', email: 'lise@example.test', tabletInterest: 'purchase',
      postalAddress: { street: '1 rue des Fleurs', postalCode: '69000', city: 'Lyon', country: 'France' } },
    { name: 'Paul Durand', email: 'paul@example.test', tabletInterest: 'rental_premium',
      postalAddress: { street: '2 rue du Port', postalCode: '44000', city: 'Nantes', country: 'France' } }
  ];
  assert.deepEqual(context.filter(interests, 'lise').map(interest => interest.name), ['Lise Martin']);
  assert.deepEqual(context.filter(interests, 'location').map(interest => interest.name), ['Paul Durand']);
  assert.deepEqual(context.filter(interests, '69000').map(interest => interest.name), ['Lise Martin']);
});

test('account closure deadlines flag overdue and near-due requests without labeling invalid dates', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function accountClosureDeadlineStatus(');
  const end = source.indexOf('    function renderAccountClosureRequests(', start);
  assert.ok(start >= 0 && end > start);
  const context = {};
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.deadlineStatus = accountClosureDeadlineStatus;` +
    '\nglobalThis.deadlineCounts = accountClosureDeadlineCounts;', context);
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(context.deadlineStatus('2025-12-31T23:59:59Z', now), 'Délai dépassé');
  assert.equal(context.deadlineStatus('2026-01-08T00:00:00Z', now), 'Échéance dans les 7 prochains jours');
  assert.equal(context.deadlineStatus('2026-01-09T00:00:00Z', now), '');
  assert.equal(context.deadlineStatus('invalid', now), '');
  const counts = context.deadlineCounts([
    { dueAt: '2025-12-31T23:59:59Z' },
    { dueAt: '2026-01-08T00:00:00Z' },
    { dueAt: '2026-01-09T00:00:00Z' },
    { dueAt: 'invalid' }
  ], now);
  assert.equal(counts.dueSoon, 1);
  assert.equal(counts.overdue, 1);
});

test('account closure requests can be searched and filtered by deadline urgency', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function accountClosureDeadlineStatus(');
  const end = source.indexOf('    async function reviewAccountClosureRequest(', start);
  assert.ok(start >= 0 && end > start);
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.dataset = {};
      this.hidden = false;
      this.value = '';
      this.attributes = {};
    }
    append(...children) { this.children.push(...children); }
    replaceChildren() { this.children = []; }
    addEventListener() {}
    setAttribute(name, value) { this.attributes[name] = value; }
  }
  const tbody = new Element('tbody');
  const summary = new Element('p');
  const search = new Element('input');
  const statusFilter = new Element('select');
  statusFilter.value = 'all';
  const filter = new Element('select');
  filter.value = 'all';
  const searchEmpty = new Element('p');
  const elements = {
    'account-closure-requests-body': tbody,
    'account-closure-summary': summary,
    'account-closure-search': search,
    'account-closure-status-filter': statusFilter,
    'account-closure-deadline-filter': filter,
    'account-closure-search-empty': searchEmpty
  };
  const now = Date.now();
  const requests = [
    { id: 'overdue', name: 'Élodie Martin', email: 'elodie@example.test', role: 'senior',
      status: 'pending', requestedAt: new Date(now - 20 * 86400000).toISOString(),
      dueAt: new Date(now - 86400000).toISOString() },
    { id: 'due-soon', name: 'Paul Martin', email: 'paul@example.test', role: 'senior',
      status: 'pending', requestedAt: new Date(now - 25 * 86400000).toISOString(),
      dueAt: new Date(now + 3 * 86400000).toISOString() },
    { id: 'future', name: 'Lise Martin', email: 'lise@example.test', role: 'senior',
      status: 'processing', requestedAt: new Date(now - 5 * 86400000).toISOString(),
      dueAt: new Date(now + 10 * 86400000).toISOString() },
    { id: 'unknown', name: 'Marc Martin', email: 'marc@example.test', role: 'senior',
      status: 'pending', requestedAt: new Date(now - 4 * 86400000).toISOString(), dueAt: 'invalid' }
  ];
  const context = {
    document: { getElementById: id => elements[id], createElement: tag => new Element(tag) },
    window: { generationLiaisonTranslate: text => text },
    closureRoleLabels: { senior: 'Résident' },
    closureJudgmentLabels: {},
    closureInventoryLabels: {},
    adminSearchKey: value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(),
    formatDate: value => value,
    addCell: (row, value) => {
      const cell = new Element('td');
      cell.textContent = value || '—';
      row.append(cell);
      return cell;
    },
    addContactCell: (row, name) => {
      const cell = new Element('td');
      cell.textContent = name;
      row.append(cell);
    },
    renderEmpty: () => {}
  };
  vm.runInNewContext(`${source.slice(start, end)}\nthis.render = renderAccountClosureRequests;`, context);
  context.render(requests);
  assert.equal(tbody.children[0].children[6].children[0].attributes['aria-label'],
    'Pré-jugement Lia — Élodie Martin');
  assert.equal(tbody.children[0].children[6].children[1].attributes['aria-label'],
    'Prendre en charge — Élodie Martin');
  assert.match(summary.textContent, /4\/4/);
  filter.value = 'overdue';
  filter.onchange();
  assert.deepEqual(tbody.children.map(row => row.hidden), [false, true, true, true]);
  assert.match(summary.textContent, /1\/4/);
  filter.value = 'all';
  statusFilter.value = 'processing';
  statusFilter.onchange();
  assert.deepEqual(tbody.children.map(row => row.hidden), [true, true, false, true]);
  filter.value = 'overdue';
  filter.onchange();
  assert.deepEqual(tbody.children.map(row => row.hidden), [true, true, true, true]);
  assert.equal(searchEmpty.hidden, false);
  statusFilter.value = 'all';
  filter.value = 'all';
  search.value = 'elodie';
  search.oninput();
  assert.deepEqual(tbody.children.map(row => row.hidden), [false, true, true, true]);
  filter.value = 'unknown';
  search.value = '';
  filter.onchange();
  assert.deepEqual(tbody.children.map(row => row.hidden), [true, true, true, false]);
  search.value = 'personne absente';
  search.oninput();
  assert.equal(searchEmpty.hidden, false);
  assert.match(summary.textContent, /0\/4/);
});

test('account closure rows update their translations when the language changes', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function accountClosureDeadlineStatus(');
  const end = source.indexOf('    async function loadSeniorLinkRequests()', start);
  assert.ok(start >= 0 && end > start);
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.dataset = {};
      this.hidden = false;
      this.value = '';
      this.attributes = {};
    }
    append(...children) { this.children.push(...children); }
    replaceChildren() { this.children = []; }
    addEventListener() {}
    setAttribute(name, value) { this.attributes[name] = value; }
  }
  const tbody = new Element('tbody');
  const summary = new Element('p');
  const search = new Element('input');
  const statusFilter = new Element('select');
  statusFilter.value = 'all';
  const deadlineFilter = new Element('select');
  deadlineFilter.value = 'all';
  const searchEmpty = new Element('p');
  const elements = {
    'account-closure-requests-body': tbody,
    'account-closure-summary': summary,
    'account-closure-search': search,
    'account-closure-status-filter': statusFilter,
    'account-closure-deadline-filter': deadlineFilter,
    'account-closure-search-empty': searchEmpty
  };
  const translations = {
    'Soignant en établissement': 'Facility care staff',
    'À examiner': 'Needs review',
    'Demandée par le titulaire': 'Requested by the account holder',
    'Dossier apparemment simple à examiner': 'Apparently straightforward to review',
    'Messages entre contacts': 'Messages between contacts',
    'Actualiser le pré-jugement Lia': 'Refresh the Lia preliminary assessment',
    'Prendre en charge': 'Start processing',
    'Demandes affichées': 'Requests shown',
    'Échéances dans les 7 prochains jours': 'Due within the next 7 days',
    'Délais dépassés': 'Overdue deadlines'
  };
  let language = 'fr';
  let languageChangeHandler;
  let loadCount = 0;
  let seniorQueueRefreshCount = 0;
  let removalQueueRefreshCount = 0;
  let chartRefreshCount = 0;
  const requests = [{
    id: 'closure-id', name: 'Élodie Martin', email: 'elodie@example.test', role: 'staff',
    status: 'pending', premiumStatus: 'active', requestedAt: '2026-01-01T12:00:00Z',
    dueAt: '2026-02-01T12:00:00Z', initiatedBy: null,
    aiReviewSummary: { preliminaryJudgment: 'simple_to_review', rationale: 'Review records.', checks: [] },
    aiReviewInventory: { privateMessages: 3 }, aiReviewedAt: '2026-01-01T12:30:00Z'
  }];
  const context = {
    document: {
      getElementById: id => elements[id], createElement: tag => new Element(tag),
      querySelectorAll: () => []
    },
    window: {
      generationLiaisonTranslate: text => language === 'en' ? (translations[text] || text) : text,
      addEventListener: (type, handler) => {
        if (type === 'generationliaisonlanguagechange') languageChangeHandler = handler;
      }
    },
    adminCan: () => true,
    accountingChartState: { months: null, loading: true },
    renderAccountingCharts: () => { chartRefreshCount++; },
    renderUncertainCareVisit: () => {},
    renderUncertainBooking: () => {},
    renderUncertainCareVisitUpdate: () => {},
    loadSeniorLinkRequests: async () => { seniorQueueRefreshCount++; },
    loadSeniorLinkRemovals: async () => { removalQueueRefreshCount++; },
    adminRequest: async () => { loadCount++; return { requests }; },
    closureRoleLabels: { staff: 'Soignant en établissement' },
    closureJudgmentLabels: { simple_to_review: 'Dossier apparemment simple à examiner' },
    closureInventoryLabels: { privateMessages: 'Messages entre contacts' },
    adminSearchKey: value => String(value || '').normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').toLowerCase(),
    formatDate: value => value,
    addCell: (row, value, title) => {
      const cell = new Element('td');
      cell.textContent = value || '—';
      cell.title = title;
      row.append(cell);
      return cell;
    },
    addContactCell: (row, name) => {
      const cell = new Element('td');
      cell.textContent = name;
      row.append(cell);
    },
    renderEmpty: () => {}
  };
  vm.runInNewContext(`${source.slice(start, end)}\nthis.load = loadAccountClosureRequests;`, context);
  await context.load();
  const row = () => tbody.children[0];
  assert.equal(row().children[3].textContent, 'Soignant en établissement');
  assert.equal(row().children[4].textContent, 'À examiner');
  assert.equal(row().children[5].children[0].children[0].textContent,
    'Dossier apparemment simple à examiner');
  assert.equal(row().children[6].children[0].attributes['aria-label'],
    'Actualiser le pré-jugement Lia — Élodie Martin');

  search.value = 'elodie';
  language = 'en';
  await languageChangeHandler();

  assert.equal(loadCount, 2);
  assert.equal(seniorQueueRefreshCount, 1);
  assert.equal(removalQueueRefreshCount, 1);
  assert.equal(chartRefreshCount, 1);
  assert.equal(search.value, 'elodie');
  assert.equal(row().children[3].textContent, 'Facility care staff');
  assert.equal(row().children[4].textContent, 'Needs review');
  assert.equal(row().children[4].title, 'Requested by the account holder');
  assert.equal(row().children[5].children[0].children[0].textContent,
    'Apparently straightforward to review');
  assert.equal(row().children[5].children[0].children[4].children[0].textContent,
    'Messages between contacts : 3');
  assert.equal(row().children[6].children[0].attributes['aria-label'],
    'Refresh the Lia preliminary assessment — Élodie Martin');
  assert.equal(row().hidden, false);
});

test('finalizing a closure request identifies the account in its confirmation and note prompt', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    async function updateAccountClosureRequest(');
  const end = source.indexOf('    async function loadAccountClosureRequests()', start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  const prompts = [];
  const confirmations = [];
  const context = {
    window: {
      generationLiaisonTranslate: text => text,
      confirm: message => { confirmations.push(message); return true; },
      prompt: message => { prompts.push(message); return 'Suppression examinée et notes quotidiennes conservées.'; }
    },
    adminRequest: async (...args) => { calls.push(args); },
    setStatus: () => {},
    loadAccountClosureRequests: async () => {},
    encodeURIComponent
  };
  vm.runInNewContext(`${source.slice(start, end)}\nthis.update = updateAccountClosureRequest;`, context);
  const request = {
    id: 'closure-id', name: 'Élodie Martin', status: 'processing', aiReviewSummary: { preliminaryJudgment: 'low' }
  };
  const button = { disabled: false };
  await context.update(request, button);
  assert.match(confirmations[0], /Élodie Martin/);
  assert.match(prompts[0], /Élodie Martin/);
  assert.equal(calls[0][0], '/api/admin/account-closure-requests/closure-id');
  assert.equal(calls[0][1].body.status, 'completed');
  assert.match(calls[0][1].body.resolutionNote, /notes quotidiennes conservées/);
  assert.equal(button.disabled, true);
});

test('closure request loading errors render inside the table and clear the no-results notice', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    async function loadAccountClosureRequests()');
  const end = source.indexOf('    async function loadSeniorLinkRequests()', start);
  assert.ok(start >= 0 && end > start);
  const tbody = {};
  const searchEmpty = { hidden: false };
  const search = { oninput() {} };
  const statusFilter = { onchange() {} };
  const deadlineFilter = { onchange() {} };
  let emptyRow;
  const context = {
    document: {
      getElementById: id => ({
        'account-closure-requests-body': tbody,
        'account-closure-search': search,
        'account-closure-status-filter': statusFilter,
        'account-closure-deadline-filter': deadlineFilter,
        'account-closure-search-empty': searchEmpty
      })[id]
    },
    window: {
      generationLiaisonTranslateError: (message, fallback) => `${fallback} ${message}`,
      addEventListener() {}
    },
    adminRequest: async () => { throw new Error('offline'); },
    renderEmpty: (...args) => { emptyRow = args; }
  };
  vm.runInNewContext(`${source.slice(start, end)}\nthis.load = loadAccountClosureRequests;`, context);
  await context.load();
  assert.deepEqual(emptyRow, [tbody, 7, 'Impossible de charger les demandes de clôture. offline']);
  assert.equal(searchEmpty.hidden, true);
  assert.equal(search.oninput, null);
  assert.equal(statusFilter.onchange, null);
  assert.equal(deadlineFilter.onchange, null);
});

test('recorded closures show a global total and a selectable monthly count without retaining names', () => {
  const { context, summary, country } = makeAccountsContext();
  const accounts = [{ id: 'one', name: 'Account', role: 'senior', active: true, country: 'France' }];
  context.render(accounts, {}, { sales: 0, rentals: 0 }, { total: 5, months: [
    { month: '2020-04', count: 3 }, { month: '2020-03', count: 2 }
  ] });
  const card = summary.children.find(card => card.className.includes('closures'));
  assert.equal(card.children[0].textContent, 'Désinscriptions enregistrées');
  assert.equal(card.children[1].textContent, '5');
  const detail = card.children[2];
  assert.equal(detail.open, false);
  const controls = detail.children[1];
  const month = controls.children[0].children[1];
  const buttons = detail.children.find(child => child.className === 'closure-month-list').children;
  assert.deepEqual(buttons.map(button => button.value), ['2020-04', '2020-03']);
  buttons[1].handlers.click();
  assert.equal(month.value, '2020-03');
  assert.equal(controls.children[1].textContent, 'Désinscriptions pour ce mois : 2');
  assert.equal(buttons[1].attributes['aria-pressed'], 'true');
  assert.equal(controls.children[1].attributes.role, 'status');
  month.value = '2020-04';
  month.handlers.change();
  assert.equal(controls.children[1].textContent, 'Désinscriptions pour ce mois : 3');
  assert.equal(buttons[0].attributes['aria-pressed'], 'true');
  assert.equal(buttons[1].attributes['aria-pressed'], 'false');
  month.value = '2020-02';
  month.handlers.change();
  assert.equal(controls.children[1].textContent, 'Désinscriptions pour ce mois : 0');
  country.value = 'unknown';
  context.render(accounts, {});
  const refreshed = summary.children.find(card => card.className.includes('closures'));
  assert.equal(refreshed.children[1].textContent, '5');
  assert.equal(refreshed.children[2].children[1].children[0].children[1].value, '2020-02');
});

test('monthly shortcuts are limited to the latest twelve records without hiding older calendar counts', () => {
  const { context, summary } = makeAccountsContext();
  const months = Array.from({ length: 15 }, (_, index) => ({
    month: new Date(Date.UTC(2020, index, 1)).toISOString().slice(0, 7), count: index + 1
  }));
  context.render([], {}, { sales: 0, rentals: 0 }, { total: 120, months });
  const detail = summary.children.find(card => card.className.includes('closures')).children[2];
  const list = detail.children.find(child => child.className === 'closure-month-list');
  assert.equal(list.children.length, 12);
  assert.equal(list.children[0].value, '2021-03');
  const controls = detail.children[1];
  controls.children[0].children[1].value = '2020-01';
  controls.children[0].children[1].handlers.change();
  assert.equal(controls.children[1].textContent, 'Désinscriptions pour ce mois : 1');
  context.render([], {}, { sales: 0, rentals: 0 }, { total: 0, months: [] });
  const empty = summary.children.find(card => card.className.includes('closures')).children[2]
    .children.find(child => child.className === 'closure-month-list');
  assert.equal(empty.children[0].textContent, 'Aucun mois enregistré.');
});

test('recent registrations respect the seven-day window and reject invalid or future dates', () => {
  const { context } = makeAccountsContext();
  const now = Date.parse('2026-12-03T12:00:00Z');
  const account = createdAt => ({ createdAt: new Date(createdAt).toISOString() });
  assert.equal(context.isRecent(account(now), now), true);
  assert.equal(context.isRecent(account(now - 7 * 86400000), now), true);
  assert.equal(context.isRecent(account(now - 7 * 86400000 - 1), now), false);
  assert.equal(context.isRecent(account(now + 1), now), false);
  assert.equal(context.isRecent({ createdAt: 'invalid' }, now), false);
  assert.equal(context.isRecent({ createdAt: null }, now), false);
  assert.equal(context.isRecent({ ...account(now), registered: false }, now), false);
});

test('recent registrations are highlighted and the shortcut preserves account filters', () => {
  const { context, recent, tbody, state, sort, search, country, role, calls } = makeAccountsContext();
  const now = Date.now();
  const accounts = Array.from({ length: 6 }, (_, index) => ({
    id: `recent-${index}`, name: `Compte ${index}`, country: 'France', role: 'senior',
    active: index !== 0, createdAt: new Date(now - (index + 1) * 3600000).toISOString()
  }));
  accounts.push({ id: 'old', name: 'Compte ancien', country: 'France', role: 'senior',
    active: true, createdAt: new Date(now - 8 * 86400000).toISOString() });
  accounts.push({ id: 'other', name: 'Autre', country: 'Belgique', role: 'aidant',
    active: true, createdAt: new Date(now - 3600000).toISOString() });
  country.value = 'country:france';
  role.value = 'senior';
  search.value = 'compte';
  state.value = 'inactive';
  context.render(accounts, {});
  assert.equal(recent.children[0].textContent, 'Nouvelles inscriptions (7 derniers jours) : 6');
  assert.equal(recent.children[2].children.length, 5);
  assert.equal(recent.children[2].children[0].children[0].textContent, 'Compte 0');
  assert.equal(recent.children[2].children[4].children[0].textContent, 'Compte 4');
  recent.children[2].children[0].children[0].handlers.click();
  assert.deepEqual(calls, [['details', 'recent-0']]);
  recent.children[3].handlers.click();
  assert.equal(state.value, 'recent');
  assert.equal(sort.value, 'created-desc');
  assert.equal(search.value, 'compte');
  assert.equal(country.value, 'country:france');
  assert.equal(role.value, 'senior');
  assert.equal(tbody.children.length, 6);
  assert.equal(tbody.children[0].children[0].children[0].textContent, 'Compte 0');
  assert.equal(tbody.children[0].children[0].children[2].textContent, 'Nouvelle inscription');
  search.value = 'introuvable';
  context.render(accounts, {});
  assert.equal(recent.children[0].textContent, 'Nouvelles inscriptions (7 derniers jours) : 0');
  assert.equal(recent.children[2].textContent, 'Aucune inscription récente dans cette sélection.');
});

test('search, clickable counters and priority records share the same account filters', () => {
  const { context, tbody, summary, search, state, priority, calls } = makeAccountsContext();
  const accounts = [
    { id: 'one', name: 'André Martin', email: 'andre@example.test', role: 'senior', active: true, tabletStatus: 'ordered' },
    { id: 'two', name: 'Intervenant', email: 'PRO@example.test', role: 'pro', active: true, verificationStatus: 'pending' },
    { id: 'three', name: 'Résidence', email: 'residence@example.test', role: 'establishment', active: true, tabletStatus: 'shipped', tabletEmailUnconfirmed: true }
  ];
  search.value = 'ANDRE';
  context.render(accounts, {});
  assert.equal(tbody.children.length, 1);
  priority.querySelector('ul').querySelector('button').handlers.click();
  assert.deepEqual(calls, [['details', 'one']]);
  search.value = 'pro@EXAMPLE';
  context.render(accounts, {});
  assert.equal(tbody.children[0].children[0].children[0].textContent, 'Intervenant');
  search.value = '';
  context.render(accounts, {});
  summary.children[2].querySelector('button').handlers.click();
  assert.equal(state.value, 'pending');
  assert.equal(tbody.children.length, 1);
  assert.equal(tbody.children[0].children[0].children[0].textContent, 'Intervenant');
  assert.equal(summary.children[0].querySelector('strong').textContent, '3');
  assert.equal(summary.children.find(card => card.className.includes('closures')).querySelector('button'), null);
});

test('account search finds a linked profile name', () => {
  const { context, tbody, search } = makeAccountsContext();
  const accounts = [
    { id: 'caregiver', name: 'Compte de proche', profileName: 'Lise Martin', email: 'proche@example.test',
      role: 'aidant', active: true }
  ];
  search.value = 'LISE';
  context.render(accounts, {});
  assert.equal(tbody.children.length, 1);
  assert.equal(tbody.children[0].children[0].children[0].textContent, 'Compte de proche');
});

test('role filter combines with account search, country and status filters and scopes summary counts', () => {
  const { context, tbody, summary, results, country, role, sort, search, state, resetFilters } = makeAccountsContext();
  const accounts = [
    { id: 'senior-fr', name: 'Senior France', role: 'senior', active: true, country: 'France' },
    { id: 'pro-fr', name: 'Équipe Intervenant', role: 'pro', active: true, country: 'France', verificationStatus: 'pending' },
    { id: 'senior-be', name: 'Senior Belgique', role: 'senior', active: true, country: 'Belgique' }
  ];
  role.value = 'pro';
  country.value = 'country:france';
  search.value = 'équipe';
  state.value = 'pending';
  context.render(accounts, {});
  assert.equal(tbody.children.length, 1);
  assert.equal(results.textContent, 'Comptes affichés : 1');
  assert.equal(tbody.children[0].children[0].children[0].textContent, 'Équipe Intervenant');
  assert.equal(summary.children[0].querySelector('strong').textContent, '1');
  assert.equal(summary.children[2].querySelector('strong').textContent, '1');

  role.value = 'senior';
  country.value = '';
  search.value = '';
  state.value = '';
  role.handlers.change();
  assert.equal(tbody.children.length, 2);
  assert.equal(summary.children[0].querySelector('strong').textContent, '2');
  assert.equal(summary.children[2].querySelector('strong').textContent, '0');

  search.value = 'no match';
  role.value = 'senior';
  context.render(accounts, {});
  assert.equal(results.textContent, 'Aucun compte ne correspond aux filtres sélectionnés.');
  resetFilters.handlers.click();
  assert.equal(search.value, '');
  assert.equal(country.value, '');
  assert.equal(role.value, '');
  assert.equal(state.value, '');
  assert.equal(sort.value, 'country');
  assert.equal(tbody.children.length, 3);
});

test('account creation sorting orders valid dates and leaves missing dates last', () => {
  const { context, tbody, sort } = makeAccountsContext();
  const accounts = [
    { id: 'old', name: 'Oldest', role: 'senior', active: true, createdAt: '2024-01-01T10:00:00Z' },
    { id: 'new', name: 'Newest', role: 'senior', active: true, createdAt: '2026-01-01T10:00:00Z' },
    { id: 'missing', name: 'No date', role: 'senior', active: true },
    { id: 'invalid', name: 'Invalid date', role: 'senior', active: true, createdAt: 'not-a-date' }
  ];
  sort.value = 'created-desc';
  context.render(accounts, {});
  assert.deepEqual(tbody.children.map(row => row.children[0].children[0].textContent),
    ['Newest', 'Oldest', 'Invalid date', 'No date']);

  sort.value = 'created-asc';
  context.render(accounts, {});
  assert.deepEqual(tbody.children.map(row => row.children[0].children[0].textContent),
    ['Oldest', 'Newest', 'Invalid date', 'No date']);
});

test('priority shortcuts select each category while preserving search, country, sort and read-only permissions', () => {
  const { context, tbody, search, state, priority, country, sort, calls } = makeAccountsContext();
  context.adminCan = scope => scope === 'read';
  const accounts = [
    { id: 'pending', name: 'Équipe Vérification', email: 'pending@example.test', country: 'France', role: 'pro', active: true, verificationStatus: 'pending' },
    { id: 'ordered', name: 'Équipe Commande', email: 'order@example.test', country: 'France', role: 'senior', active: true, tabletStatus: 'ordered' },
    { id: 'shipped', name: 'Équipe Réception', email: 'receipt@example.test', country: 'France', role: 'establishment', active: true, tabletStatus: 'shipped' },
    { id: 'email', name: 'Équipe E-mail', email: 'email@example.test', country: 'France', role: 'senior', active: true, tabletEmailUnconfirmed: true },
    { id: 'abroad', name: 'Équipe Belgique', email: 'abroad@example.test', country: 'Belgique', role: 'pro', active: true, verificationStatus: 'pending' },
    { id: 'other', name: 'Autre', email: 'other@example.test', country: 'France', role: 'pro', active: true, verificationStatus: 'pending' }
  ];
  const snapshot = JSON.stringify(accounts);
  const focuses = [];
  const scrolls = [];
  state.focus = options => focuses.push(options);
  tbody.closest = () => ({ scrollIntoView: options => scrolls.push(options) });
  search.value = 'EQUIPE';
  country.value = 'country:france';
  sort.value = 'name';
  context.render(accounts, {});
  for (const [category, label, name] of [
    ['pending', 'Vérifications en attente', 'Équipe Vérification'],
    ['ordered', 'Commandes non expédiées', 'Équipe Commande'],
    ['shipped', 'Réceptions à confirmer', 'Équipe Réception'],
    ['email', 'E-mails à vérifier', 'Équipe E-mail']
  ]) {
    const group = priority.children.find(child => child.tag === 'details' && child.children[0].textContent.startsWith(label));
    const shortcut = group.children.find(child => child.tag === 'button');
    assert.notEqual(shortcut.disabled, true);
    assert.ok(shortcut.attributes['aria-label'].includes(label));
    shortcut.handlers.click();
    assert.equal(state.value, category);
    assert.equal(search.value, 'EQUIPE');
    assert.equal(country.value, 'country:france');
    assert.equal(sort.value, 'name');
    assert.equal(tbody.children.length, 1);
    assert.equal(tbody.children[0].children[0].children[0].textContent, name);
    assert.equal(focuses.at(-1).preventScroll, true);
    assert.equal(scrolls.at(-1).block, 'start');
  }
  assert.equal(calls.length, 0);
  assert.equal(JSON.stringify(accounts), snapshot);
});

test('read-only administrative views keep records accessible while disabling account modifications', () => {
  const { context, tbody } = makeAccountsContext();
  context.adminCan = scope => scope === 'read';
  context.render([{ id: 'one', name: 'Professional', role: 'pro', active: true, verificationStatus: 'pending' }], {});
  const row = tbody.children[0];
  assert.notEqual(row.children[0].querySelector('button').disabled, true);
  const approve = row.children[2].querySelectorAll('button').find(button => button.textContent === 'Valider');
  assert.equal(approve.disabled, true);
  const controls = row.children[3].querySelectorAll('button,select');
  assert.ok(controls.length > 0);
  assert.ok(controls.every(control => control.disabled));
});

test('monthly comparison separates registrations and sales from current rentals and handles a zero previous month', () => {
  const { context, monthlyNodes } = makeAccountsContext();
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function adminParisMonth()');
  const end = source.indexOf('    async function loadOverview(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.monthly = renderAdminMonthlyStatistics;`, context);
  monthlyNodes['admin-report-month'].value = '2020-01';
  context.monthly([{ month: '2020-01', registrations: 2, sales: 4, closures: 1 },
    { month: '2019-12', registrations: 0, sales: 3, closures: 2 }]);
  const cards = monthlyNodes['admin-monthly-comparison'].children;
  assert.deepEqual(cards.map(card => card.children[1].textContent), ['2', '4', '1']);
  assert.match(cards[0].children[2].textContent, /2019-12.*0.*\+2/);
  assert.match(cards[2].children[2].textContent, /-1$/);
  assert.equal(monthlyNodes['admin-monthly-body'].children[0].children.length, 4);
});

test('admin explanations collapse without hiding statuses, form help or changing existing controls', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function regrouperInformationsAdmin()');
  const end = source.indexOf('    function authHeaders()', start);
  assert.ok(start >= 0 && end > start);
  class Element {
    constructor(tag, text = '') {
      this.tagName = tag.toUpperCase();
      this.textContent = text;
      this.children = [];
      this.attributes = {};
      this.id = '';
      this.open = false;
    }
    append(...nodes) {
      for (const node of nodes) {
        node.remove();
        node.parentElement = this;
        this.children.push(node);
      }
    }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter(node => node !== this);
      }
    }
    prepend(node) { this.append(node); this.children.unshift(this.children.pop()); }
    after(node) {
      node.remove();
      node.parentElement = this.parentElement;
      this.parentElement.children.splice(this.parentElement.children.indexOf(this) + 1, 0, node);
    }
    setAttribute(name, value) { this.attributes[name] = value; }
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
    descendants() { return this.children.flatMap(child => [child, ...child.descendants()]); }
    querySelector(selector) {
      const parts = selector.split(' ');
      const candidates = parts.length > 1
        ? this.querySelector(parts[0])?.descendants() || [] : this.descendants();
      return candidates.find(node => parts.at(-1).startsWith('.')
        ? node.className === parts.at(-1).slice(1) : node.tagName === parts.at(-1).toUpperCase()) || null;
    }
    querySelectorAll(selector) {
      assert.equal(selector, '.panel-head p');
      return this.querySelector('.panel-head').descendants().filter(node => node.tagName === 'P');
    }
  }
  const panel = new Element('section');
  panel.dataset = { section: 'accounts' };
  const head = new Element('div');
  head.className = 'panel-head';
  const title = new Element('h2', 'Comptes');
  const explanation = new Element('p', 'Vérifiez les justificatifs.');
  explanation.id = 'account-limit';
  head.append(title, explanation);
  const hint = new Element('p', 'Une invitation ne crée pas de compte.');
  const status = new Element('p', 'Erreur à traiter.');
  status.setAttribute('role', 'status');
  const form = new Element('form');
  const formHelp = new Element('p', 'Confirmez l’accord de la personne.');
  const button = new Element('button', 'Créer le compte');
  form.append(formHelp, button);
  panel.append(head, hint, status, form);
  const context = {
    document: { querySelectorAll: () => [panel], createElement: tag => new Element(tag) },
    window: { generationLiaisonTranslate: text => text }
  };
  vm.runInNewContext(`${source.slice(start, end)}\nregrouperInformationsAdmin(); regrouperInformationsAdmin();`, context);
  const information = panel.children[1];
  assert.equal(information.tagName, 'DETAILS');
  assert.equal(information.open, false);
  assert.equal(information.children[0].textContent, 'Informations');
  assert.equal(information.children[0].attributes['aria-describedby'], title.id);
  assert.deepEqual(information.children.slice(1), [explanation, hint]);
  assert.equal(panel.children.filter(node => node.tagName === 'DETAILS').length, 1);
  assert.equal(title.children.length, 1);
  assert.equal(title.children[0].attributes['aria-hidden'], 'true');
  assert.equal(explanation.id, 'account-limit');
  assert.equal(status.parentElement, panel);
  assert.equal(formHelp.parentElement, form);
  assert.equal(button.parentElement, form);
});
