const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

function personLabelSource(source) {
  return source.slice(source.indexOf('    function libellerPersonne('), source.indexOf('    function afficherAccueilSenior('));
}

test('facility message recipients refresh on panel open without a manual refresh button', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const panel = source.match(/<section class="form-card" id="establishment-announcement-panel"[\s\S]*?<\/section>/)?.[0];
  assert.ok(panel);
  assert.doesNotMatch(panel, /<button\b[^>]*>Actualiser les destinataires<\/button>/);
  const openerStart = source.indexOf('    function ouvrirActionEtablissement(button)');
  const openerEnd = source.indexOf('    function reinitialiserChiffresEtablissement()', openerStart);
  assert.match(source.slice(openerStart, openerEnd), /chargerDestinatairesMessagesEtablissement\(\)/);
});

test('resident identity keeps optional room, floor and wing beside the name without markup', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const context = { window: { generationLiaisonTranslate: text => text } };
  vm.runInNewContext(personLabelSource(source), context);
  assert.equal(context.libellerPersonne({ name: 'Marie Exemple' }), 'Marie Exemple');
  assert.equal(context.libellerPersonne({ first_name: 'Marie', last_name: 'Exemple', roomNumber: '12B', floor: 'RDC', wing: '<Est>' }),
    'Marie Exemple · Chambre : 12B · Étage : RDC · Aile : <Est>');
  assert.equal(context.libellerPersonne({ name: 'Marie Exemple', floor: '0' }), 'Marie Exemple · Étage : 0');
  assert.equal(context.libellerPersonne({ name: 'Lou Résident', first_name: null, last_name: null, roomNumber: '12B' }),
    'Lou Résident · Chambre : 12B');
});

test('resident consultation history is read-only, paginated and discards obsolete sessions', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = source.indexOf('    function creerHistoriqueCarnetResident(');
  const end = source.indexOf('    function reinitialiserContactEtablissement()', start);
  const element = () => ({
    children: [], style: {}, events: {}, textContent: '', hidden: false, disabled: false,
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, handler) { this.events[name] = handler; }
  });
  let current = true;
  const requests = [];
  const context = {
    document: { createElement: element }, SERVER_URL: '',
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text, generationLiaisonLocale: () => 'fr-FR' },
    capturerSessionEtablissement: () => ({ current: () => current, headers: { Authorization: 'Bearer test' } }),
    readResponse: async result => result,
    fetch: (url, options) => new Promise(resolve => requests.push({ url, options, resolve })),
    console
  };
  vm.runInNewContext(source.slice(start, end), context);
  const history = context.creerHistoriqueCarnetResident('resident-id', () => current);
  const [summary, notice, refresh, status, wrapper, more] = history.children;
  assert.match(summary.textContent, /Historique/);
  assert.match(notice.textContent, /aucune modification ni suppression/);
  history.open = true;
  history.events.toggle();
  assert.equal(requests[0].url, '/api/establishment/residents/resident-id/care-history');
  requests[0].resolve({ consultations: [{ user_name: '<script>Soignant</script>', user_role: 'staff', created_at: '2026-12-26T17:30:45Z' }], nextCursor: 'cursor' });
  await new Promise(setImmediate);
  const body = wrapper.children[0].children[1];
  assert.deepEqual(body.children[0].children.map(cell => cell.textContent), ['<script>Soignant</script>', 'Soignant', '26/12/2026', '18:30:45']);
  more.events.click();
  assert.equal(requests[1].url, '/api/establishment/residents/resident-id/care-history?before=cursor');
  requests[1].resolve({ consultations: [], nextCursor: null });
  await new Promise(setImmediate);
  assert.equal(body.children.length, 1);
  assert.equal(more.hidden, true);
  refresh.events.click();
  current = false;
  requests[2].resolve({ consultations: [{ user_name: 'Ancien compte', user_role: 'staff', created_at: '2026-12-26T17:30:45Z' }], nextCursor: null });
  await new Promise(setImmediate);
  assert.equal(body.children.length, 0);
  assert.match(status.textContent, /Chargement/);
});

test('director registers paginate safely and discard obsolete session responses', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = source.indexOf('    const establishmentRegisters = {');
  const end = source.indexOf('    let establishmentStaffLoadId', start);
  const elements = {};
  for (const kind of ['accounts', 'consent']) {
    elements[`establishment-register-${kind}-list`] = {
      children: [], append(item) { this.children.push(item); },
      replaceChildren() { this.children = []; }
    };
    elements[`establishment-register-${kind}-status`] = { textContent: '' };
    elements[`establishment-register-${kind}-more`] = { hidden: true };
  }
  let current = true;
  const requests = [];
  const context = {
    document: { getElementById: id => elements[id] }, SERVER_URL: '',
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text, generationLiaisonLocale: () => 'fr-FR' },
    capturerSessionEtablissement: () => ({ current: () => current, headers: { Authorization: 'Bearer test' } }),
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    readResponse: async result => result,
    fetch: url => new Promise(resolve => requests.push({ url, resolve }))
  };
  vm.runInNewContext(source.slice(start, end), context);
  const first = context.chargerRegistreEtablissement('accounts');
  requests[0].resolve({ events: [{ action: 'create', targetName: '<test>', actorName: 'Directeur', createdAt: '2026-12-26T17:30:45Z' }], nextCursor: 'cursor' });
  await first;
  assert.match(elements['establishment-register-accounts-list'].children[0].textContent, /<test>.*Compte créé.*Directeur/);
  assert.equal(elements['establishment-register-accounts-more'].hidden, false);
  const next = context.chargerRegistreEtablissement('accounts', true);
  assert.match(requests[1].url, /\?before=cursor$/);
  current = false;
  context.reinitialiserRegistresEtablissement();
  requests[1].resolve({ events: [{ action: 'suspend', targetName: 'Ancien', createdAt: '2026-12-26T17:30:45Z' }], nextCursor: null });
  await next;
  assert.equal(elements['establishment-register-accounts-list'].children.length, 0);
  assert.equal(elements['establishment-register-accounts-more'].hidden, true);
});

test('establishment overview distinguishes categories while retaining readable high contrast', { skip: !browserPath }, async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const start = source.indexOf('<section class="form-card establishment-overview">');
  const end = source.indexOf('</section>', start) + '</section>'.length;
  assert.ok(start >= 0 && end > start);
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body><div id="screen-establishment">${source.slice(start, end)}</div></body></html>`;
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, "document.readyState === 'complete'");
    const categories = ['resident', 'caregiver', 'intervenant'];
    const colors = [];
    for (const category of categories) {
      colors.push(await page.evaluate(`getComputedStyle(document.querySelector('.overview-group.overview-${category} thead th')).backgroundColor`));
      assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('.overview-counts .overview-${category}')).backgroundColor === getComputedStyle(document.querySelector('.overview-group.overview-${category}')).backgroundColor`), true);
    }
    assert.equal(new Set(colors).size, 3);
    const contrast = await page.evaluate(`(() => {
      const linear = value => { value /= 255; return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; };
      return [...document.querySelectorAll('.establishment-overview thead th')].every(cell => {
        const rgb = value => value.match(/\\d+/g).slice(0, 3).map(Number);
        const lum = value => rgb(value).map(linear).reduce((sum, component, index) => sum + component * [0.2126, 0.7152, 0.0722][index], 0);
        const style = getComputedStyle(cell);
        const values = [lum(style.color), lum(style.backgroundColor)].sort((a, b) => b - a);
        return (values[0] + 0.05) / (values[1] + 0.05) >= 4.5;
      });
    })()`);
    assert.equal(contrast, true);
    await page.viewport(320, 700);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await page.evaluate("document.body.classList.add('high-contrast')");
    assert.equal(await page.evaluate("[...document.querySelectorAll('.establishment-overview thead th')].every(cell => getComputedStyle(cell).color === 'rgb(0, 0, 0)' && getComputedStyle(cell).backgroundColor === 'rgb(255, 255, 255)')"), true);
  } finally {
    await browser.close();
  }
});

test('staff screen offers direct residents, journal, QR and Lia shortcuts', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const staff = source.slice(source.indexOf('<div id="screen-staff"'), source.indexOf('<div id="screen-aidant"'));
  const shortcuts = staff.match(/<div id="staff-shortcuts"[\s\S]*?<\/div>/);
  assert.ok(shortcuts);
  assert.match(shortcuts[0], /chargerResidentsSoignant\(\)/);
  assert.match(shortcuts[0], /chargerCarnetEtablissement\('staff'\)/);
  assert.match(shortcuts[0], /getElementById\('care-staff-qr-details'\)/);
  assert.match(shortcuts[0], /getElementById\('staff-louis-details'\)/);
});

test('staff settings and resident shortcuts are rounded, spaced and keep their actions', { skip: !browserPath }, async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const staff = source.slice(source.indexOf('<div id="screen-staff"'), source.indexOf('<div id="screen-aidant"'));
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body class="soft-workspace staff-mode">${staff}<script>function switchScreen(name){window.lastScreen=name} function chargerResidentsSoignant(){window.residentRefreshes=(window.residentRefreshes||0)+1}</script></body></html>`)}`, "document.readyState === 'complete'");
    await page.evaluate("document.getElementById('screen-staff').classList.add('active')");
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      assert.equal(await page.evaluate(`(() => {
        const settings = document.getElementById('staff-settings-shortcut');
        const residents = document.querySelector('#staff-shortcuts > button');
        return [settings, residents].every(button => {
          const style = getComputedStyle(button);
          return style.borderRadius === '12px' && style.borderTopWidth === '2px';
        }) && residents.getBoundingClientRect().top - settings.getBoundingClientRect().bottom >= 16 &&
          document.documentElement.scrollWidth <= innerWidth;
      })()`), true);
    }
    await page.click('#staff-settings-shortcut');
    assert.equal(await page.evaluate('window.lastScreen'), 'settings');
    await page.click('#staff-shortcuts > button:first-child');
    assert.equal(await page.evaluate('window.residentRefreshes'), 1);
    assert.equal(await page.evaluate('document.activeElement.id'), 'care-staff-resident');
    await page.evaluate("document.body.classList.add('high-contrast')");
    assert.equal(await page.evaluate("[document.getElementById('staff-settings-shortcut'), document.querySelector('#staff-shortcuts > button')].every(button => getComputedStyle(button).borderTopColor === 'rgb(0, 0, 0)')"), true);
  } finally {
    await browser.close();
  }
});

test('establishment document retry uses the current session and preserves a replacement draft', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = source.indexOf('    let establishmentDocumentAuthorization = null;');
  const end = source.indexOf('    async function chargerEtablissement()', start);
  assert.ok(start >= 0 && end > start);
  let authorization = 'Bearer first';
  let handler;
  const button = { disabled: false };
  const country = { value: 'Belgique' };
  const original = { type: 'application/pdf', size: 10, name: 'registre-équipe.pdf' };
  const replacement = { type: 'application/pdf', size: 12 };
  const input = { files: [original], value: 'selected' };
  const status = { textContent: '' };
  const form = {
    reset() {}, querySelector: () => button,
    addEventListener(_name, listener) { handler = listener; }
  };
  const nodes = {
    'establishment-document-form': form, 'establishment-document-country': country,
    'establishment-document-file': input, 'establishment-document-status': status
  };
  const calls = [];
  let finishUpload;
  const context = {
    document: { getElementById: id => nodes[id] },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text },
    SERVER_URL: '',
    authHeaders: () => ({ Authorization: authorization }),
    capturerSessionEtablissement() {
      const captured = authorization;
      return { headers: { Authorization: captured }, current: () => authorization === captured };
    },
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'PUT') return new Promise(resolve => { finishUpload = resolve; });
      return { document: null };
    },
    readResponse: async response => response
  };
  vm.runInNewContext(source.slice(start, end), context);
  await context.chargerDocumentEtablissement();
  const sending = handler({ preventDefault() {}, currentTarget: form });
  assert.equal(calls[1].url, '/api/establishment/registration-document?country=Belgique');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer first');
  assert.equal(decodeURIComponent(calls[1].options.headers['X-Document-Name']), 'registre-équipe.pdf');
  input.files = [replacement];
  finishUpload({ uploaded: true });
  await sending;
  assert.equal(input.value, 'selected');
  assert.equal(button.disabled, false);
  authorization = 'Bearer second';
  await handler({ preventDefault() {}, currentTarget: form });
  assert.equal(calls.length, 3);
});

test('document metadata shows the stored name, dates and actual manual-review status', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = source.indexOf('    let establishmentDocumentAuthorization = null;');
  const end = source.indexOf('    async function chargerEtablissement()', start);
  const button = { disabled: false };
  const status = { textContent: '' };
  const form = { reset() {}, querySelector: () => button, addEventListener() {} };
  let record = { country: 'France', uploaded_at: '2026-12-27T08:00:00Z', file_name: '<exemple>.pdf', verification_status: 'pending', verified_at: null };
  const context = {
    document: { getElementById: id => id === 'establishment-document-form' ? form : status },
    capturerSessionEtablissement: () => ({ current: () => true, headers: { Authorization: 'Bearer test' } }),
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text },
    SERVER_URL: '', fetch: async () => ({ document: record }), readResponse: async response => response
  };
  vm.runInNewContext(source.slice(start, end), context);
  await context.chargerDocumentEtablissement();
  assert.match(status.textContent, /Document : <exemple>\.pdf/);
  assert.match(status.textContent, /Reçu le : .*2026/);
  assert.match(status.textContent, /En attente de vérification/);
  record = { ...record, verification_status: 'approved', verified_at: '2026-12-27T09:00:00Z' };
  await context.chargerDocumentEtablissement();
  assert.match(status.textContent, /Vérification validée · .*2026/);
  record = { ...record, file_name: null, verification_status: null, verified_at: null };
  await context.chargerDocumentEtablissement();
  assert.match(status.textContent, /Nom non enregistré/);
  assert.match(status.textContent, /Vérification non enregistrée/);
});

test('administrator creates associated accounts only through the explicit form', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function createEstablishmentAccountForm(item)');
  const end = source.indexOf('    function establishmentTariff(count)', start);
  assert.ok(start >= 0 && end > start);
  function element(tag) {
    return {
      tag, children: [], value: '', checked: false, textContent: '', disabled: false,
      append(...children) { children.forEach(child => { child.parentElement = this; }); this.children.push(...children); },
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
  assert.equal(inactive.children[2].children[9].disabled, true);
  const details = context.create({ id: 'one', active: true, account_active: true });
  const form = details.children[2];
  const inputs = form.children.slice(0, 9).map(label => label.children[0]);
  [inputs[0].value, inputs[1].value, inputs[2].value, inputs[3].value, inputs[4].value, inputs[5].value, inputs[6].value, inputs[7].value] =
    ['senior', 'Camille', 'Exemple', '1940-05-01', '12B', '2', 'Est', 'mot-provisoire-123'];
  inputs[8].checked = true;
  await form.submit({ preventDefault() {} });
  assert.equal(requests[0][0], '/api/admin/establishments/one/accounts');
  assert.equal(requests[0][1].body.confirmed, true);
  assert.equal(requests[0][1].body.role, 'senior');
  assert.equal(requests[0][1].body.roomNumber, '12B');
  assert.equal(requests[0][1].body.floor, '2');
  assert.equal(requests[0][1].body.wing, 'Est');
  assert.equal(form.resetCalled, true);
  assert.match(form.children[10].textContent, /abc123/);
  assert.doesNotMatch(form.children[10].textContent, /mot-provisoire/);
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
  const end = source.indexOf('    let establishmentStaffLoadId = 0;', start);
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
    '/api/establishment/residents': { residents: [
      { first_name: 'Marie', last_name: 'Exemple', active: true },
      { first_name: 'Camille', last_name: 'Exemple', active: false }
    ] },
    '/api/establishment/staff': { staff: [
      { first_name: 'Alex', last_name: 'Exemple', active: true },
      { first_name: 'Soignant', last_name: 'Suspendu', active: false }
    ] }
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
  vm.runInNewContext(`${personLabelSource(source)}\n${source.slice(start, end)}\nglobalThis.load = chargerTableauEtablissement;`, context);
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
  const managerForm = { addEventListener() {} };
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
    document: { getElementById: id => id === 'establishment-staff-list' ? list
      : id.startsWith('staff-manager-') && id.endsWith('-form') ? managerForm : status },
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
  let authorization = 'Bearer old', confirm = () => true, getResult, finish, reject, residentActive = true;
  const pending = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  const node = () => ({
    children: [], handlers: {}, style: {}, value: '', disabled: false, textContent: '',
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
      if (options.method === 'PATCH') {
        residentActive = JSON.parse(options.body).active;
        return pending;
      }
      if (getResult) return getResult;
      const person = { id: `${kind}-id`, first_name: 'Camille', last_name: 'Exemple', identifier: 'ABC',
        active: residentActive };
      return Promise.resolve(kind === 'staff' ? { staff: [person] } : { residents: [person] });
    },
    readResponse: async response => response,
    chargerTableauEtablissement: async () => calls.push({ overview: true }),
    showToast: (...args) => toasts.push(args),
    console: { error() {} }
  };
  vm.runInNewContext(personLabelSource(source) + source.slice(start, end) + source.slice(residentStart, residentEnd), context);
  return {
    context, list, status, calls, toasts, finish, reject,
    setAuthorization: value => { authorization = value; }, setConfirm: value => { confirm = value; },
    setGet: value => { getResult = value; },
    load: () => kind === 'staff' ? context.chargerSoignantsEtablissement() : context.chargerResidentsEtablissement()
  };
}

test('director room changes persist without overwriting a newer draft or another session', async () => {
  const management = createAccountManagement('resident');
  await management.load();
  const [label, , , form] = management.list.children[0].children;
  const fields = [form.children[1], form.children[3], form.children[5]];
  fields[0].value = '12B'; fields[1].value = '2'; fields[2].value = 'Est';
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  management.context.fetch = (url, options) => { management.calls.push({ url, options }); return pending; };
  const saving = form.handlers.submit({ preventDefault() {} });
  assert.equal(management.calls.at(-1).options.method, 'PUT');
  assert.deepEqual(JSON.parse(management.calls.at(-1).options.body), { roomNumber: '12B', floor: '2', wing: 'Est' });
  const count = management.calls.length;
  await form.handlers.submit({ preventDefault() {} });
  assert.equal(management.calls.length, count);
  fields[0].value = '14A';
  finish({ roomNumber: '12B', floor: '2', wing: 'Est' });
  await saving;
  assert.match(label.textContent, /Camille Exemple · Chambre : 12B · Étage : 2 · Aile : Est/);
  assert.equal(fields[0].value, '14A');
  management.setAuthorization('Bearer other');
  await form.handlers.submit({ preventDefault() {} });
  assert.equal(management.calls.length, count);
  assert.match(form.children[7].textContent, /La session a changé/);
});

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

test('current staff suspension refreshes the account list and overview', async () => {
  const app = createAccountManagement('staff');
  await app.load();
  const running = app.list.children[0].children[2].handlers.click();
  app.finish({});
  await running;
  assert.equal(app.calls.length, 4);
  assert.match(app.calls[1].url, /\/staff\/staff-id\/status$/);
  assert.equal(app.calls[1].options.method, 'PATCH');
  assert.deepEqual(JSON.parse(app.calls[1].options.body), { active: false });
  assert.match(app.calls[2].url, /\/staff$/);
  assert.equal(app.calls[3].overview, true);
});

test('resident suspension explains preserved data and refreshes access state and counts', async () => {
  const app = createAccountManagement('resident');
  await app.load();
  const item = app.list.children[0];
  const statusButton = item.children[5];
  assert.equal(statusButton.textContent, 'Suspendre le compte');
  const action = statusButton.handlers.click();
  app.finish({ active: false });
  await action;
  assert.deepEqual(JSON.parse(app.calls[1].options.body), { active: false });
  assert.match(app.calls[1].url, /\/residents\/resident-id\/status$/);
  assert.deepEqual(app.calls.slice(2).map(call => call.overview ? 'overview' : 'residents'),
    ['residents', 'overview']);
  assert.equal(app.list.children[0].children[4].textContent, 'Compte suspendu ; données conservées.');
  assert.equal(app.list.children[0].children[5].textContent, 'Réactiver le compte');
  assert.equal(app.list.children[0].children[1].children[0].disabled, true);
});

test('access-manager account view only loads account lists and can suspend an account', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = source.indexOf('    let establishmentStaffLoadId = 0;');
  const end = source.indexOf('    async function chargerSoignantsEtablissement()', start);
  assert.ok(start >= 0 && end > start);
  const nodes = new Map();
  const node = () => ({
    children: [], handlers: {}, textContent: '', value: '', disabled: false,
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, callback) { this.handlers[name] = callback; },
    setAttribute() {}
  });
  const calls = [];
  let residentActive = true;
  const context = {
    connectedUser: { id: 'manager', role: 'staff', establishmentStaffRole: 'access_manager' },
    authHeaders: () => ({ Authorization: 'Bearer manager-session' }),
    SERVER_URL: '',
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    document: {
      getElementById(id) {
        if (!nodes.has(id)) nodes.set(id, node());
        return nodes.get(id);
      },
      createElement: node
    },
    fetch: async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith('/residents')) return { residents: [{
        id: 'resident-id', first_name: 'Camille', last_name: 'Exemple', identifier: 'R1',
        active: residentActive
      }] };
      if (url.endsWith('/staff')) return { staff: [] };
      if (options.method === 'PATCH') {
        residentActive = JSON.parse(options.body).active;
        return { active: residentActive };
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    readResponse: async response => response,
    confirm: () => true,
    libellerPersonne: person => [person.first_name, person.last_name].join(' '),
    console: { error() {} }
  };
  vm.runInNewContext(
    personLabelSource(source) + source.slice(start, end) +
      '\nglobalThis.load = chargerComptesGestionnaireEtablissement;',
    context
  );
  assert.equal(await context.load(), true);
  const list = nodes.get('staff-manager-residents');
  assert.equal(list.children[0].children[0].textContent, 'Camille Exemple · Résident ou personne accompagnée · Identifiant : R1');
  assert.equal(await list.children[0].children[3].handlers.click(), undefined);
  assert.equal(calls[2].options.method, 'PATCH');
  assert.deepEqual(JSON.parse(calls[2].options.body), { active: false });
  assert.equal(nodes.get('staff-account-manager-status').textContent, '');
  assert.ok(calls.every(call => !/\/api\/(?:care|messages|establishment\/announcements)\//.test(call.url)));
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
    document: { getElementById: element, addEventListener() {} },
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
    submit: () => {
      let currentTarget = form;
      const operation = form.handlers.submit({ preventDefault() {}, get currentTarget() { return currentTarget; } });
      currentTarget = null;
      return operation;
    } };
}

test('created establishment accounts refresh after the submit event target has been cleared', async () => {
  for (const kind of ['staff', 'resident']) {
    const app = createAccountForm(kind, 'normal');
    await app.submit();
    assert.equal(app.form.resets, 1);
    assert.ok(app.calls.some(call => call.refresh === (kind === 'staff' ? 'staff' : 'resident')));
    assert.doesNotMatch(app.element(`establishment-${kind === 'staff' ? 'staff' : 'residents'}-status`).textContent, /Actualisation impossible/);
  }
});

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
  const end = source.indexOf('    let establishmentStaffLoadId = 0;', start);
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

function createContactManagement() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const helperStart = source.indexOf('    function capturerSessionEtablissement()');
  const helperEnd = source.indexOf('    let establishmentStaffLoadId', helperStart);
  const listStart = source.indexOf('    function reinitialiserContactEtablissement()');
  const listEnd = source.indexOf('    async function chargerEtablissement()', listStart);
  const formStart = source.indexOf("    document.getElementById('establishment-contact-form').addEventListener");
  const formEnd = source.indexOf("    document.getElementById('establishment-closure-form').addEventListener", formStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart && listEnd > listStart && formEnd > formStart);
  let authorization = 'Bearer old', confirmation = () => true, finish, reject, getResult;
  const pending = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  const nodes = {}, calls = [];
  const node = () => ({
    children: [], handlers: {}, value: '', disabled: false, textContent: '',
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, callback) { this.handlers[name] = callback; },
    focus() {}
  });
  const element = id => nodes[id] || (nodes[id] = node());
  const form = element('establishment-contact-form'), button = node();
  form.querySelector = () => button;
  form.reset = () => { form.resets = (form.resets || 0) + 1; };
  const contact = { id: 'one', category: 'resident', name: 'Camille', phone: '123', email: 'a@example.test' };
  const context = {
    connectedUser: { id: 'director', role: 'establishment' },
    notificationPreferencesSession: { userId: 'director', role: 'establishment', authorization },
    establishmentContactsEditable: true, establishmentContactId: null,
    establishmentContactsLoadId: 0, establishmentContactSaves: new Set(),
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: element, createElement: node },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    confirm: text => confirmation(text), showToast() {}, console: { error() {} },
    SERVER_URL: '',
    fetch: (url, options) => {
      calls.push({ url, options });
      if (options.method) return pending;
      return getResult || Promise.resolve({ contacts: [contact] });
    },
    readResponse: async response => response,
    chargerTableauEtablissement: async () => calls.push({ overview: true })
  };
  vm.runInNewContext(source.slice(helperStart, helperEnd) + source.slice(listStart, listEnd) +
    source.slice(formStart, formEnd), context);
  return {
    context, element, form, button, calls, finish, reject,
    load: () => context.chargerContactsEtablissement(),
    submit: () => form.handlers.submit({ preventDefault() {}, currentTarget: form }),
    setAuthorization: value => { authorization = value; },
    setConfirmation: value => { confirmation = value; },
    setGet: value => { getResult = value; }
  };
}

test('establishment contact lists ignore outdated sessions and older loads', async () => {
  const stale = createContactManagement();
  let finish;
  stale.setGet(new Promise(resolve => { finish = resolve; }));
  const loading = stale.load();
  stale.setAuthorization('Bearer new');
  stale.element('establishment-contacts-status').textContent = 'new session';
  finish({ contacts: [{ id: 'old', category: 'resident', name: 'Old' }] });
  await loading;
  assert.equal(stale.element('establishment-contacts-list').children.length, 0);
  assert.equal(stale.element('establishment-contacts-status').textContent, 'new session');

  const app = createContactManagement();
  let firstFinish, secondFinish;
  app.setGet(new Promise(resolve => { firstFinish = resolve; }));
  const first = app.load();
  app.setGet(new Promise(resolve => { secondFinish = resolve; }));
  const second = app.load();
  secondFinish({ contacts: [{ id: 'new', category: 'resident', name: 'New' }] });
  await second;
  firstFinish({ contacts: [{ id: 'old', category: 'resident', name: 'Old' }] });
  await first;
  assert.match(app.element('establishment-contacts-list').children[0].children[0].textContent, /New/);
});

test('obsolete contact controls cannot edit or delete under a different session', async () => {
  for (const phase of ['before', 'confirmation']) {
    const app = createContactManagement();
    await app.load();
    const item = app.element('establishment-contacts-list').children[0];
    if (phase === 'before') {
      app.setAuthorization('Bearer new');
      item.children[1].handlers.click();
      assert.equal(app.element('establishment-contact-name').value, '');
    } else app.setConfirmation(() => { app.setAuthorization('Bearer new'); return true; });
    await item.children[2].handlers.click();
    assert.equal(app.calls.length, 1);
  }
});

test('contact save preserves edited drafts and blocks duplicate submissions', async () => {
  const app = createContactManagement();
  app.element('establishment-contact-name').value = 'First';
  const saving = app.submit();
  app.button.disabled = false;
  await app.submit();
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].options.headers.Authorization, 'Bearer old');
  app.element('establishment-contact-name').value = 'New draft';
  app.finish({});
  await saving;
  assert.equal(app.form.resets, undefined);
  assert.equal(app.element('establishment-contact-name').value, 'New draft');
  assert.equal(app.calls.length, 3);
});

test('late contact saves and deletes do not affect a newer session', async () => {
  for (const action of ['save', 'delete']) {
    for (const outcome of ['success', 'failure']) {
      const app = createContactManagement();
      let running;
      if (action === 'delete') {
        await app.load();
        running = app.element('establishment-contacts-list').children[0].children[2].handlers.click();
      } else running = app.submit();
      const requestCount = app.calls.length;
      assert.equal(app.calls[requestCount - 1].options.headers.Authorization, 'Bearer old');
      app.setAuthorization('Bearer new');
      app.element('establishment-contacts-status').textContent = 'new session';
      app.element('establishment-contact-name').value = 'new draft';
      if (outcome === 'success') app.finish({});
      else app.reject(new Error('old error'));
      await running;
      assert.equal(app.calls.length, requestCount);
      assert.equal(app.form.resets, undefined);
      assert.equal(app.element('establishment-contact-name').value, 'new draft');
      assert.equal(app.element('establishment-contacts-status').textContent, 'new session');
    }
  }
});

test('contact deletion preserves an edited draft and refreshes after a newer list load', async () => {
  const app = createContactManagement();
  await app.load();
  const item = app.element('establishment-contacts-list').children[0];
  item.children[1].handlers.click();
  const deleting = item.children[2].handlers.click();
  app.element('establishment-contact-name').value = 'New draft';
  await app.load();
  app.finish({});
  await deleting;
  assert.equal(app.form.resets, undefined);
  assert.equal(app.element('establishment-contact-name').value, 'New draft');
  assert.equal(app.calls.filter(call => call.overview).length, 1);
  assert.equal(app.calls.filter(call => call.options && !call.options.method).length, 3);
});

test('obsolete contact form cannot submit with a new session', async () => {
  const app = createContactManagement();
  app.setAuthorization('Bearer new');
  await app.submit();
  assert.equal(app.calls.length, 0);
  assert.match(app.element('establishment-contacts-status').textContent, /session a changé/);
});

test('establishment profile ignores stale and superseded responses', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const helperStart = source.indexOf('    function capturerSessionEtablissement()');
  const helperEnd = source.indexOf('    let establishmentStaffLoadId', helperStart);
  const start = source.indexOf('    async function chargerEtablissement()');
  const end = source.indexOf("    document.getElementById('establishment-form').addEventListener", start);
  let authorization = 'Bearer old';
  const nodes = {}, pending = [], calls = [];
  const element = id => nodes[id] || (nodes[id] = {
    value: '', textContent: '', reset() {}, replaceChildren() {}, querySelectorAll: () => []
  });
  const context = {
    connectedUser: { id: 'director', role: 'establishment' },
    notificationPreferencesSession: { userId: 'director', role: 'establishment', authorization },
    establishmentProfileLoadId: 0, establishmentContactsEditable: false,
    establishmentAnnouncementAuthorization: 'Bearer old',
    establishmentFields: ['name', 'description', 'address', 'phone', 'email'],
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    SERVER_URL: '', fetch: (url, options) => {
      calls.push({ url, options });
      return new Promise(resolve => pending.push(resolve));
    },
    readResponse: async response => response, reinitialiserContactEtablissement() {},
    chargerContactsEtablissement: async () => calls.push('contacts'),
    chargerResidentsEtablissement: async () => calls.push('residents'),
    chargerTableauEtablissement: async () => calls.push('overview'),
    chargerSoignantsEtablissement: async () => calls.push('staff'),
    console: { error() {} }
  };
  vm.runInNewContext(source.slice(helperStart, helperEnd) + source.slice(start, end), context);
  const first = context.chargerEtablissement();
  const second = context.chargerEtablissement();
  assert.equal(calls[0].options.headers.Authorization, 'Bearer old');
  pending[1]({ profile: { name: 'New' }, active: true, userCount: 1 });
  await second;
  pending[0]({ profile: { name: 'Old' }, active: false, userCount: 0 });
  await first;
  assert.equal(element('establishment-name').value, 'New');
  assert.equal(calls.filter(call => call === 'contacts').length, 1);
  const third = context.chargerEtablissement();
  authorization = 'Bearer new';
  element('establishment-name').value = 'new session';
  pending[2]({ profile: { name: 'Old' }, active: true, userCount: 1 });
  await third;
  assert.equal(element('establishment-name').value, 'new session');
  assert.equal(calls.filter(call => call === 'contacts').length, 1);
});

test('profile loading stops chained requests after the session changes', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const helperStart = source.indexOf('    function capturerSessionEtablissement()');
  const helperEnd = source.indexOf('    let establishmentStaffLoadId', helperStart);
  const start = source.indexOf('    async function chargerEtablissement()');
  const end = source.indexOf("    document.getElementById('establishment-form').addEventListener", start);
  let authorization = 'Bearer old', finishContacts, contactsStarted;
  const started = new Promise(resolve => { contactsStarted = resolve; });
  const contacts = new Promise(resolve => { finishContacts = resolve; });
  const nodes = {}, calls = [];
  const element = id => nodes[id] || (nodes[id] = {
    value: '', textContent: '', reset() {}, replaceChildren() {}, querySelectorAll: () => []
  });
  const context = {
    connectedUser: { id: 'director', role: 'establishment' },
    notificationPreferencesSession: { userId: 'director', role: 'establishment', authorization },
    establishmentProfileLoadId: 0, establishmentContactsEditable: false,
    establishmentAnnouncementAuthorization: 'Bearer old',
    establishmentFields: ['name', 'description', 'address', 'phone', 'email'],
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    SERVER_URL: '', fetch: async () => ({ profile: {}, active: true, userCount: 1 }),
    readResponse: async response => response, reinitialiserContactEtablissement() {},
    chargerContactsEtablissement: () => { calls.push('contacts'); contactsStarted(); return contacts; },
    chargerResidentsEtablissement: async () => calls.push('residents'),
    chargerTableauEtablissement: async () => calls.push('overview'),
    chargerSoignantsEtablissement: async () => calls.push('staff'),
    console: { error() {} }
  };
  vm.runInNewContext(source.slice(helperStart, helperEnd) + source.slice(start, end), context);
  const loading = context.chargerEtablissement();
  await started;
  authorization = 'Bearer new';
  finishContacts();
  await loading;
  assert.deepEqual(calls, ['contacts']);
});

function createDirectorSubmission(kind) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const helperStart = source.indexOf('    function capturerSessionEtablissement()');
  const helperEnd = source.indexOf('    let establishmentStaffLoadId', helperStart);
  const formId = kind === 'announcement' ? 'establishment-announcement-form' : 'establishment-form';
  const start = source.indexOf(`    document.getElementById('${formId}').addEventListener`);
  const end = source.indexOf(kind === 'announcement' ? '    function fermerActionsEtablissement()' :
    "    document.getElementById('establishment-contact-cancel').addEventListener", start);
  assert.ok(helperStart >= 0 && helperEnd > helperStart && start >= 0 && end > start);
  let authorization = 'Bearer old', confirmation = () => true, finish, reject;
  let recipientIds = ['chosen-person'];
  const pending = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  const nodes = {}, calls = [];
  const element = id => nodes[id] || (nodes[id] = {
    value: '', textContent: '', disabled: false, handlers: {},
    addEventListener(name, callback) { this.handlers[name] = callback; }
  });
  const form = element(formId), button = { disabled: false };
  form.querySelector = () => button;
  element('establishment-announcement-audience').value = 'staff';
  element('establishment-announcement-audience').options = [{ text: 'Soignants' }];
  element('establishment-announcement-audience').selectedIndex = 0;
  element('establishment-announcement-title').value = ' Titre ';
  element('establishment-announcement-message').value = ' Message ';
  element('establishment-name').value = 'Etablissement';
  element('establishment-tablet-interest').value = 'none';
  const context = {
    connectedUser: { id: 'director', role: 'establishment' },
    notificationPreferencesSession: { userId: 'director', role: 'establishment', authorization },
    establishmentContactsEditable: true,
    establishmentFields: ['name', 'description', 'address', 'phone', 'email'],
    establishmentProfileSaves: new Set(), establishmentAnnouncementSends: new Set(),
    establishmentAnnouncementRecipientsReady: true,
    establishmentAnnouncementRecipientAuthorization: authorization,
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: element, querySelectorAll: () => recipientIds.map(value => ({ value })) },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    confirm: text => confirmation(text), console: { error() {} },
    SERVER_URL: '',
    fetch: (url, options) => { calls.push({ url, options }); return pending; },
    readResponse: async response => response
  };
  vm.runInNewContext(source.slice(helperStart, helperEnd) + source.slice(start, end), context);
  return {
    context, element, button, calls, finish, reject,
    submit: () => form.handlers.submit({ preventDefault() {}, currentTarget: form }),
    setAuthorization: value => { authorization = value; },
    setConfirmation: value => { confirmation = value; },
    setRecipients: value => { recipientIds = value; }
  };
}

test('stale profile saves and announcements cannot use a different session', async () => {
  for (const kind of ['profile', 'announcement']) {
    const app = createDirectorSubmission(kind);
    app.setAuthorization('Bearer new');
    await app.submit();
    assert.equal(app.calls.length, 0);
    const status = kind === 'profile' ? 'establishment-status' : 'establishment-announcement-status';
    assert.match(app.element(status).textContent, /session a changé/);
  }
  const app = createDirectorSubmission('announcement');
  app.setConfirmation(() => { app.setAuthorization('Bearer new'); return true; });
  await app.submit();
  assert.equal(app.calls.length, 0);
});

test('late profile saves and announcements leave the new session unchanged', async () => {
  for (const kind of ['profile', 'announcement']) {
    for (const outcome of ['success', 'failure']) {
      const app = createDirectorSubmission(kind);
      const running = app.submit();
      assert.equal(app.calls[0].options.headers.Authorization, 'Bearer old');
      app.setAuthorization('Bearer new');
      const status = kind === 'profile' ? 'establishment-status' : 'establishment-announcement-status';
      app.element(status).textContent = 'new session';
      app.element('establishment-announcement-title').value = 'new title';
      app.element('establishment-announcement-message').value = 'new message';
      app.button.disabled = true;
      if (outcome === 'success') app.finish({ recipients: 3 });
      else app.reject(new Error('old error'));
      await running;
      assert.equal(app.element(status).textContent, 'new session');
      assert.equal(app.element('establishment-announcement-title').value, 'new title');
      assert.equal(app.element('establishment-announcement-message').value, 'new message');
      assert.equal(app.button.disabled, true);
    }
  }
});

test('profile saves and announcements reject duplicate sends and retain edited text', async () => {
  for (const kind of ['profile', 'announcement']) {
    const app = createDirectorSubmission(kind);
    const running = app.submit();
    app.button.disabled = false;
    await app.submit();
    assert.equal(app.calls.length, 1);
    if (kind === 'announcement') {
      assert.deepEqual(JSON.parse(app.calls[0].options.body), {
        audience: 'selected', recipientIds: ['chosen-person'], title: 'Titre', message: 'Message'
      });
      app.element('establishment-announcement-message').value = 'Edited draft';
    }
    app.finish({ recipients: 3 });
    await running;
    if (kind === 'announcement') {
      assert.equal(app.element('establishment-announcement-message').value, 'Edited draft');
      assert.match(app.element('establishment-announcement-status').textContent, /3 compte/);
    } else assert.equal(app.element('establishment-status').textContent, 'Fiche enregistrée.');
    assert.equal(app.button.disabled, false);
  }
});

test('announcement failure is reported and permits retry', async () => {
  const app = createDirectorSubmission('announcement');
  const running = app.submit();
  app.reject(new Error('network error'));
  await running;
  assert.match(app.element('establishment-announcement-status').textContent, /Envoi non confirmé.*network error/);
  assert.equal(app.element('establishment-announcement-title').value, ' Titre ');
  assert.equal(app.button.disabled, false);
});

test('director announcements require a current list and a nonempty confirmed selection', async () => {
  const empty = createDirectorSubmission('announcement');
  empty.setRecipients([]);
  await empty.submit();
  assert.equal(empty.calls.length, 0);
  assert.match(empty.element('establishment-announcement-status').textContent, /au moins une personne/);
  const unavailable = createDirectorSubmission('announcement');
  unavailable.context.establishmentAnnouncementRecipientsReady = false;
  await unavailable.submit();
  assert.equal(unavailable.calls.length, 0);
  assert.match(unavailable.element('establishment-announcement-status').textContent, /Fermez puis rouvrez/);
  const chosen = createDirectorSubmission('announcement');
  chosen.setRecipients(['resident', 'staff']);
  chosen.setConfirmation(text => { assert.match(text, /2 personnes cochées.*cinq jours/); return true; });
  const sending = chosen.submit();
  assert.deepEqual(JSON.parse(chosen.calls[0].options.body).recipientIds, ['resident', 'staff']);
  chosen.finish({ recipients: 2 });
  await sending;
});

test('director recipient choices use text, preserve checked people on refresh and reject old sessions', async () => {
  for (const stale of [false, true]) {
    const app = createDirectorSubmission('announcement');
    const list = app.element('establishment-announcement-recipients');
    list.children = [];
    list.append = item => list.children.push(item);
    list.replaceChildren = () => { list.children = []; };
    list.querySelectorAll = selector => list.children.map(label => label.children[0]).filter(input => !selector.includes(':checked') || input.checked);
    app.context.document.querySelectorAll = selector => list.querySelectorAll(selector);
    app.context.document.createElement = () => ({
      dataset: {}, children: [], listeners: {},
      append(...children) { this.children.push(...children); },
      addEventListener(name, callback) { this.listeners[name] = callback; }
    });
    app.context.document.createTextNode = textContent => ({ textContent });
    app.context.libellerPersonne = person => person.name;
    app.element('establishment-announcement-audience').value = 'selected';
    const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
    const start = page.indexOf('    let establishmentAnnouncementRecipientsLoadId');
    const end = page.indexOf("    document.getElementById('establishment-announcement-form').addEventListener", start);
    vm.runInNewContext(page.slice(start, end), app.context);
    const loading = app.context.chargerDestinatairesMessagesEtablissement();
    if (stale) {
      app.setAuthorization('Bearer new');
      app.element('establishment-announcement-recipients-status').textContent = 'New session';
    }
    app.finish({ recipients: [
      { id: 'resident', name: '<img src=x>', role: 'senior' },
      { id: 'staff', name: 'Soignant', role: 'staff' }
    ] });
    await loading;
    if (stale) {
      assert.equal(list.children.length, 0);
      assert.equal(app.element('establishment-announcement-recipients-status').textContent, 'New session');
      continue;
    }
    assert.equal(list.children[0].children[1].textContent, '<img src=x> · Résident');
    assert.ok(list.children.every(label => !label.children[0].checked));
    const staff = list.children[1].children[0];
    staff.checked = true;
    staff.listeners.change();
    await app.context.chargerDestinatairesMessagesEtablissement();
    assert.equal(list.children[0].children[0].checked, false);
    assert.equal(list.children[1].children[0].checked, true);
    app.element('establishment-announcement-audience').value = 'all';
    app.context.selectionnerDestinatairesMessagesEtablissement();
    assert.ok(list.children.every(label => label.children[0].checked));
  }
});

test('a successful announcement clears only its unchanged draft', async () => {
  const app = createDirectorSubmission('announcement');
  const running = app.submit();
  app.finish({ recipients: 2 });
  await running;
  assert.equal(app.element('establishment-announcement-title').value, '');
  assert.equal(app.element('establishment-announcement-message').value, '');
  assert.match(app.element('establishment-announcement-status').textContent, /2 compte/);
});

test('profile save failure is shown without unlocking an inactive profile', async () => {
  const app = createDirectorSubmission('profile');
  const running = app.submit();
  app.context.establishmentContactsEditable = false;
  app.reject(new Error('save failed'));
  await running;
  assert.equal(app.element('establishment-status').textContent, 'save failed');
  assert.equal(app.button.disabled, true);
});

test('a new establishment session resets announcement draft and unlocks its button', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const helperStart = source.indexOf('    function capturerSessionEtablissement()');
  const helperEnd = source.indexOf('    let establishmentStaffLoadId', helperStart);
  const start = source.indexOf('    async function chargerEtablissement()');
  const end = source.indexOf("    document.getElementById('establishment-form').addEventListener", start);
  const nodes = {}, button = { disabled: true };
  const element = id => nodes[id] || (nodes[id] = {
    value: '', textContent: '', resets: 0, reset() { this.resets++; },
    replaceChildren() {}, querySelectorAll: () => [], querySelector: () => button
  });
  const context = {
    connectedUser: { id: 'director', role: 'establishment' },
    notificationPreferencesSession: { userId: 'director', role: 'establishment', authorization: 'Bearer new' },
    establishmentProfileLoadId: 0, establishmentContactsEditable: false,
    establishmentAnnouncementAuthorization: 'Bearer old',
    establishmentAnnouncementRecipientsLoadId: 0,
    establishmentAnnouncementRecipientsReady: true,
    establishmentAnnouncementRecipientAuthorization: 'Bearer old',
    establishmentFields: ['name', 'description', 'address', 'phone', 'email'],
    authHeaders: () => ({ Authorization: 'Bearer new' }),
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    SERVER_URL: '', fetch: async () => ({ profile: {}, active: true, userCount: 1 }),
    readResponse: async response => response, reinitialiserContactEtablissement() {},
    chargerContactsEtablissement: async () => {}, chargerResidentsEtablissement: async () => {},
    chargerTableauEtablissement: async () => {}, chargerSoignantsEtablissement: async () => {},
    console: { error() {} }
  };
  vm.runInNewContext(source.slice(helperStart, helperEnd) + source.slice(start, end), context);
  await context.chargerEtablissement();
  assert.equal(element('establishment-announcement-form').resets, 1);
  assert.equal(button.disabled, false);
  await context.chargerEtablissement();
  assert.equal(element('establishment-announcement-form').resets, 1);
});

test('home explanations for director and staff start closed without hiding actions', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const director = source.slice(source.indexOf('<div id="screen-establishment"'), source.indexOf('<div id="screen-staff"'));
  const staff = source.slice(source.indexOf('<div id="screen-staff"'), source.indexOf('<div id="screen-aidant"'));
  assert.match(director, /<details class="senior-disclosure" data-close-on-mouse-leave>\s*<summary>Informations sur les tableaux<\/summary>[\s\S]*?<\/details>\s*<div class="form-card overview-group overview-resident"[^>]*><h4>Résidents/);
  assert.match(staff, /<details class="senior-disclosure" id="staff-carnet-information" data-close-on-mouse-leave>\s*<summary>Informations sur le carnet et les messages<\/summary>[\s\S]*?<\/details>\s*<button type="button" id="staff-refresh-residents" onclick="chargerResidentsSoignant\(\)"/);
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
  const end = source.indexOf("    document.getElementById('resource-capacity-refresh').addEventListener", start);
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
    'Désactiver Lia': 'Disable Lia',
    'Activer Lia': 'Enable Lia',
    'Lia activée.': 'Lia enabled.',
    'Lia désactivée.': 'Lia disabled.'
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
  assert.equal(button.textContent, 'Disable Lia');
  assert.equal(button.dataset.enabled, 'true');
  assert.equal(messages.pop(), 'Lia enabled.');
  await handler({ currentTarget: button });
  assert.equal(button.textContent, 'Enable Lia');
  assert.equal(button.dataset.enabled, 'false');
  assert.equal(messages.pop(), 'Lia disabled.');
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
