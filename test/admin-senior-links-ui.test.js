const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

test('administrator confirms a pending request and refreshes without losing an unfinished note', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    async function loadSeniorLinkRequests()');
  const end = source.indexOf('    async function loadSeniorLinkRemovals()', start);
  const emailStart = source.indexOf('    function emailNode(');
  const emailEnd = source.indexOf('    function addContactCell(', emailStart);
  assert.ok(start !== -1 && end > start);
  assert.ok(emailStart !== -1 && emailEnd > emailStart);
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.value = ''; this.checked = false; this.handlers = {}; }
    append(...children) { for (const child of children) { this.children.push(child); if (typeof child === 'object') child.parent = this; } }
    replaceChildren() { this.children = []; }
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
    addEventListener(name, callback) { this.handlers[name] = callback; }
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
  const requests = [{ id: 'request-id', aidant_name: '<test>', aidant_email: 'aidant@example.test',
    senior_name: 'Senior', senior_email: 'senior@example.test' }];
  const calls = [];
  let release;
  const context = {
    document: {
      activeElement: null,
      getElementById: () => container,
      createElement: tag => new Element(tag),
      createTextNode: text => text
    },
    window: { generationLiaisonTranslate: text => text, confirm: () => true },
    adminRequest: async (url, options) => {
      calls.push({ url, options });
      if (options) return {};
      if (release) return new Promise(resolve => { release = () => resolve({ requests }); });
      return { requests };
    },
    loadOverview: async () => {},
    setStatus: () => {},
    encodeURIComponent
  };
  vm.runInNewContext(`${source.slice(emailStart, emailEnd)}\n${source.slice(start, end)}\nthis.load = loadSeniorLinkRequests;`, context);
  await context.load();
  const item = container.children[0];
  assert.match(item.children[0].children[0], /<test>/);
  assert.equal(item.children[0].children[1].href, 'mailto:aidant%40example.test');
  assert.equal(item.children[0].children[3].href, 'mailto:senior%40example.test');
  const form = item.children[1];
  const note = form.querySelectorAll('textarea')[0];
  const checkbox = form.querySelectorAll('input')[0];
  assert.equal(note.required, true);
  assert.equal(checkbox.required, true);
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
  assert.equal(calls[2].url, '/api/admin/senior-link-requests/request-id/confirm');
  assert.equal(calls[2].options.body.confirmed, true);
  assert.equal(calls[2].options.body.note, note.value);
  assert.equal(container.children.length, 0);
});

function makeAccountsContext() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function renderAccounts(');
  const end = source.indexOf('    async function ', start);
  assert.ok(start >= 0 && end > start);
  const node = tag => ({
    tag, children: [], style: {}, handlers: {}, open: false, value: '',
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute() {},
    addEventListener(event, callback) { this.handlers[event] = callback; }
  });
  const tbody = node('tbody');
  const limit = node('p');
  const summary = node('div');
  const country = node('select');
  const sort = node('select');
  sort.value = 'name';
  const calls = [];
  const context = {
    document: {
      createElement: node,
      createTextNode: text => ({ ...node('#text'), textContent: text }),
      getElementById: id => id === 'accounts-body' ? tbody : id === 'account-status-summary' ? summary :
        id === 'admin-account-country' ? country : id === 'admin-account-sort' ? sort : limit
    },
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' },
    roleLabels: {},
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
    Date
  };
  const emailStart = source.indexOf('    function emailNode(');
  const emailEnd = source.indexOf('    function addContactCell(', emailStart);
  const helpers = source.slice(source.indexOf('    let adminAccountsCache'), source.indexOf('    let accountDetailsController'));
  vm.runInNewContext(`${helpers}\n${source.slice(emailStart, emailEnd)}\n${source.slice(start, end)}\nglobalThis.render = renderAccounts;`, context);
  return { context, tbody, summary, country, sort, calls };
}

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
  const guardian = fields({ registered: true, role: 'aidant', active: true, createdAt: '2026-02-01',
    isLegalGuardian: true, guardianVerificationStatus: 'approved', guardianReviewedAt: '2026-02-03' });
  assert.equal(guardian['Créé le'], '2026-02-01');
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
  const { context, tbody, summary, calls } = makeAccountsContext();
  context.render([
    { id: 'senior', role: 'senior', active: true, premiumActive: true, createdAt: '2026-01-01' },
    { id: 'pro', role: 'pro', active: false, premiumActive: false, verificationStatus: 'pending',
      verificationDocuments: { identity: true, kbis: true }, createdAt: '2026-01-01' },
    { id: 'guardian', role: 'aidant', active: true, premiumActive: false, premiumStatus: 'active',
      premiumUntil: '2020-01-01', isLegalGuardian: true, guardianVerificationStatus: 'pending', createdAt: '2026-01-01' }
  ], {});
  assert.deepEqual(summary.children.map(card => card.children[1].textContent), ['2', '1', '2', '0', '0']);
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
  assert.equal(summary.children[2].children[0].textContent, 'Vérifications en attente');
  assert.equal(card.children[0].textContent, 'Tablettes');
  assert.equal(card.children[1].textContent, '1');
  assert.match(card.children[2].textContent, /Commande en cours : 1.*Envoi validé : 1/);
  assert.deepEqual(card.children[3].children.map(counter => counter.children[1].textContent), ['7', '3']);
  assert.equal(tbody.children[2].children[1].children[1].children[1].textContent, 'Abonnement actif');
  tbody.children[0].children[0].children[0].handlers.click();
  assert.deepEqual(calls, [['details', 'received']]);
  country.value = 'country:belgique';
  context.render(accounts, {});
  assert.equal(tbody.children.length, 2);
  assert.equal(summary.children[3].children[1].textContent, '0');
  assert.deepEqual(summary.children[3].children[3].children.map(counter => counter.children[1].textContent), ['7', '3']);
});

test('recorded closures show a global total and a selectable monthly count without retaining names', () => {
  const { context, summary, country } = makeAccountsContext();
  const accounts = [{ id: 'one', name: 'Account', role: 'senior', active: true, country: 'France' }];
  context.render(accounts, {}, { sales: 0, rentals: 0 }, { total: 5, months: [
    { month: '2020-04', count: 3 }, { month: '2020-03', count: 2 }
  ] });
  const card = summary.children[4];
  assert.equal(card.children[0].textContent, 'Désinscriptions enregistrées');
  assert.equal(card.children[1].textContent, '5');
  const detail = card.children[2];
  assert.equal(detail.open, false);
  const controls = detail.children[1];
  const month = controls.children[0].children[1];
  month.value = '2020-04';
  month.handlers.change();
  assert.equal(controls.children[1].textContent, 'Désinscriptions pour ce mois : 3');
  month.value = '2020-02';
  month.handlers.change();
  assert.equal(controls.children[1].textContent, 'Désinscriptions pour ce mois : 0');
  country.value = 'unknown';
  context.render(accounts, {});
  assert.equal(summary.children[4].children[1].textContent, '5');
  assert.equal(summary.children[4].children[2].children[1].children[0].children[1].value, '2020-02');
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
