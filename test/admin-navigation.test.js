const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('invalid care visit fields preserve the draft and prior uncertainty', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    let uncertainCareVisit = null;');
  const end = source.indexOf('    async function updateCareVisit(', start);
  assert.ok(start >= 0 && end > start);
  const cases = [
    ['care-datetime', '', /date et une heure futures/],
    ['care-datetime', '2000-01-01T10:00', /date et une heure futures/],
    ...['', '14', '481', '20', '30.5'].map(value => ['care-duration', value, /tranches de 15/]),
    ...[' ', 'A'.repeat(121)].map(value => ['care-type', value, /1 à 120/])
  ];
  for (const [field, value, expected] of cases) {
    const fields = {
      'care-datetime': { value: '2099-01-03T10:00' },
      'care-duration': { value: '30' }, 'care-type': { value: 'Visite' }
    };
    fields[field].value = value;
    const warning = { recipient: 'Alice' }, statuses = [], button = { disabled: false };
    const context = {
      document: { getElementById: id => fields[id] }, warning,
      window: { confirm() { assert.fail('Unexpected retry confirmation'); } },
      adminRequest() { assert.fail('Invalid input must not be sent'); },
      setStatus: (...args) => statuses.push(args)
    };
    vm.runInNewContext(source.slice(start, end) + '\nuncertainCareVisit = warning;', context);
    await context.createCareVisit({ preventDefault() {}, currentTarget: {
      querySelector: () => button, reset() { assert.fail('Draft must remain'); }
    } });
    assert.equal(fields[field].value, value);
    assert.equal(vm.runInNewContext('uncertainCareVisit', context), warning);
    assert.equal(button.disabled, false);
    assert.match(statuses[0][0], expected);
    assert.equal(statuses[0][1], true);
  }
});

test('unfinished appointment drafts warn before leaving and cancelled logout preserves them', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function hasUnfinishedAppointments(');
  const end = source.indexOf("    window.addEventListener('beforeunload', warnBeforeLeavingCareVisits);", start);
  assert.ok(start >= 0 && end > start);
  const fields = Object.fromEntries(['care-recipient', 'care-professional', 'care-datetime', 'care-type'].map(id => [id, { value: '' }]));
  fields['care-duration'] = { value: '30' };
  const button = { disabled: false };
  const context = {
    adminView: { hidden: false }, adminCan: () => true, adminSessionToken: () => 'token',
    sessionStorage: { getItem: () => 'code' }, ADMIN_CODE_KEY: 'code',
    careVisitDrafts: new Map(), careVisitSaves: new Set(), uncertainCareVisitUpdates: new Map(),
    bookingActionDrafts: new Map(), uncertainBookingUpdates: new Map(), pendingBookingUpdates: new Set(),
    uncertainCareVisit: null, localDateTimeValue: value => value,
    document: { getElementById: id => id === 'care-visit-form' ? { querySelector: () => button } : fields[id] }
  };
  vm.runInNewContext(source.slice(start, end), context);
  assert.equal(context.hasUnfinishedAppointments(), false);
  for (const value of ['', '45']) {
    fields['care-duration'].value = value;
    const event = { preventDefault() { this.prevented = true; } };
    context.warnBeforeLeavingCareVisits(event);
    assert.equal(event.prevented, true);
    assert.equal(event.returnValue, '');
  }
  fields['care-duration'].value = '30';
  context.pendingBookingUpdates.add('one');
  assert.equal(context.hasUnfinishedAppointments(), true);
  let logout;
  const logoutStart = source.indexOf("    document.getElementById('logout-button').addEventListener('click'");
  const logoutEnd = source.indexOf('    async function initAdmin()', logoutStart);
  assert.ok(logoutStart >= 0 && logoutEnd > logoutStart);
  const getElementById = context.document.getElementById;
  context.document.getElementById = id => id === 'logout-button'
    ? { addEventListener: (name, callback) => { logout = callback; } } : getElementById(id);
  context.window = { generationLiaisonTranslate: text => text, confirm: () => false };
  context.resetCareSession = () => assert.fail('Cancelled logout must keep session');
  vm.runInNewContext(source.slice(logoutStart, logoutEnd), context);
  await logout();
  assert.equal(context.pendingBookingUpdates.has('one'), true);
});

test('admin responses retain HTTP status, including malformed error bodies', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    async function readResponse(');
  const end = source.indexOf('    async function adminFetch(', start);
  const context = {};
  vm.runInNewContext(source.slice(start, end), context);
  await assert.rejects(context.readResponse({ ok: false, status: 409, json: async () => ({ error: 'conflict' }) }), error => error.status === 409 && error.message === 'conflict');
  await assert.rejects(context.readResponse({ ok: false, status: 503, json: async () => { throw new Error('invalid JSON'); } }), error => error.status === 503);
});

test('care visit creation confirmation remains visible when dashboard refresh succeeds or fails', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    let careSessionIdentity =');
  const end = source.indexOf('    let adminAccountsCache', start);
  assert.ok(start >= 0 && end > start);
  for (const refreshed of [true, false]) {
    const nodes = {
      'care-professional': { value: 'org:pro', selectedOptions: [{ textContent: 'Intervenant' }] },
      'care-recipient': { value: 'recipient', selectedOptions: [{ textContent: 'Personne' }] },
      'care-datetime': { value: '2027-06-15T10:00' },
      'care-duration': { value: '60' },
      'care-type': { value: 'Visite' },
      'care-visit-uncertain': {}
    };
    const statuses = [];
    const requests = [];
    const button = { disabled: false };
    const form = { querySelector: () => button, reset() { this.resetDone = true; } };
    const context = {
      document: { getElementById: id => nodes[id] },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text },
      adminSessionToken: () => 'token', sessionStorage: { getItem: () => 'code' }, ADMIN_CODE_KEY: 'code',
      adminFetch: async (url, options) => { requests.push({ url, options }); return { status: 200 }; },
      readResponse: async () => ({}), formatDate: value => value,
      adminRequest: async (url, options) => { requests.push({ url, options }); },
      loadOverview: async () => { statuses.push({ message: 'Chargement du tableau de bord…' }); return refreshed; },
      setStatus: (message, isError, translate) => statuses.push({ message, isError, translate }),
      Date, encodeURIComponent
    };
    vm.runInNewContext(source.slice(start, end), context);
    await context.createCareVisit({ currentTarget: form, preventDefault() {} });
    const createStatus = statuses.at(-1);
    assert.match(createStatus.message, /^Rendez-vous créé pour Personne avec Intervenant\./);
    assert.equal(createStatus.message.includes('Utilisez Actualiser'), !refreshed);
    assert.equal(createStatus.isError, !refreshed);
    assert.equal(form.resetDone, true);
    assert.equal(button.disabled, false);
    assert.deepEqual(requests.map(request => request.options.method), ['POST']);
  }
});

test('uncertain care creation retains submitted details, protects drafts, and invalidates old sessions', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    let careSessionIdentity =');
  const end = source.indexOf('    async function updateCareVisit(', start);
  const nodes = {
    'care-professional': { value: 'org:pro', selectedOptions: [{ textContent: 'Intervenant initial' }] },
    'care-recipient': { value: 'recipient', selectedOptions: [{ textContent: 'Personne initiale' }] },
    'care-datetime': { value: '2027-06-15T10:00' },
    'care-duration': { value: '60' }, 'care-type': { value: 'Visite' },
    'care-visit-uncertain': {}
  };
  const button = { disabled: false };
  const form = nodes['care-visit-form'] = {
    querySelector: () => button,
    reset() { this.resetCount = (this.resetCount || 0) + 1; }
  };
  let token = 'first';
  let resolveRequest;
  let calls = 0;
  let allow = false;
  const statuses = [];
  const context = {
    document: { getElementById: id => nodes[id] },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: (text, fallback) => text || fallback, confirm: () => allow },
    adminSessionToken: () => token, sessionStorage: { getItem: () => 'code' }, ADMIN_CODE_KEY: 'code',
    clearCareVisitDrafts() {},
    clearBookingUpdates() {},
    adminFetch: () => { calls++; return new Promise(resolve => { resolveRequest = resolve; }); },
    readResponse: async response => { if (!response.ok) throw new Error('HTTP error'); return {}; },
    loadOverview: async () => true, formatDate: value => value,
    setStatus: message => statuses.push(message), Date
  };
  vm.runInNewContext(source.slice(start, end), context);
  const submit = () => context.createCareVisit({ preventDefault() {}, currentTarget: form });
  let pending = submit();
  nodes['care-datetime'].value = '2028-01-01T10:00';
  vm.runInNewContext('careDraftRevision++', context);
  resolveRequest({ status: 503, ok: false });
  await pending;
  assert.match(nodes['care-visit-uncertain'].textContent, /Personne initiale.*Intervenant initial.*2027-06-15T/);
  assert.equal(nodes['care-visit-uncertain'].hidden, false);
  await submit();
  assert.equal(calls, 1);
  assert.equal(nodes['care-datetime'].value, '2028-01-01T10:00');
  allow = true;
  pending = submit();
  nodes['care-type'].value = 'Modifié';
  vm.runInNewContext('careDraftRevision++', context);
  nodes['care-type'].value = 'Visite';
  vm.runInNewContext('careDraftRevision++', context);
  resolveRequest({ status: 200, ok: true });
  await pending;
  assert.equal(form.resetCount, undefined);
  assert.equal(nodes['care-visit-uncertain'].hidden, true);
  assert.match(statuses.at(-1), /Rendez-vous créé/);
  pending = submit();
  context.resetCareSession();
  token = 'second';
  resolveRequest({ status: 503, ok: false });
  await pending;
  assert.equal(nodes['care-visit-uncertain'].hidden, true);
  assert.equal(button.disabled, false);
  assert.equal(form.resetCount, 1);
  nodes['care-professional'].value = 'org:pro';
  nodes['care-recipient'].value = 'recipient';
  pending = submit();
  const finishOld = resolveRequest;
  context.resetCareSession();
  token = 'third';
  nodes['care-professional'].value = 'org:pro';
  nodes['care-recipient'].value = 'recipient';
  const next = submit();
  const finishNew = resolveRequest;
  const previousStatusCount = statuses.length;
  finishOld({ status: 200, ok: true });
  await pending;
  assert.equal(button.disabled, true);
  assert.equal(statuses.length, previousStatusCount);
  finishNew({ status: 200, ok: true });
  await next;
  assert.equal(form.resetCount, 3);
  assert.equal(button.disabled, false);
});

test('care creation distinguishes network and retryable HTTP errors from other 4xx', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    let careSessionIdentity =');
  const end = source.indexOf('    async function updateCareVisit(', start);
  for (const status of [null, 408, 429, 500, 400, 403]) {
    const nodes = {
      'care-professional': { value: 'org:pro', selectedOptions: [{ textContent: 'Pro' }] },
      'care-recipient': { value: 'one', selectedOptions: [{ textContent: 'Personne' }] },
      'care-datetime': { value: '2027-06-15T10:00' }, 'care-duration': { value: '30' },
      'care-type': { value: 'Visite' }, 'care-visit-uncertain': {}
    };
    const button = { disabled: false };
    const form = { querySelector: () => button };
    const statuses = [];
    const context = {
      document: { getElementById: id => nodes[id] },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: (text, fallback) => text || fallback },
      adminSessionToken: () => 'token', sessionStorage: { getItem: () => 'code' }, ADMIN_CODE_KEY: 'code',
      adminFetch: async () => { if (status === null) throw new Error('network'); return { status }; },
      readResponse: async () => { throw new Error('server error'); },
      formatDate: value => value, setStatus: message => statuses.push(message), Date
    };
    vm.runInNewContext(source.slice(start, end), context);
    await context.createCareVisit({ preventDefault() {}, currentTarget: form });
    const uncertain = status === null || status === 408 || status === 429 || status >= 500;
    assert.equal(nodes['care-visit-uncertain'].hidden === false, uncertain, String(status));
    assert.equal(statuses.length, uncertain ? 0 : 1, String(status));
    assert.equal(button.disabled, false);
  }
});

test('invalid care date is rejected locally without marking creation uncertain', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    let careSessionIdentity =');
  const end = source.indexOf('    async function updateCareVisit(', start);
  const nodes = {
    'care-professional': { value: 'org:pro', selectedOptions: [{ textContent: 'Pro' }] },
    'care-recipient': { value: 'one', selectedOptions: [{ textContent: 'Personne' }] },
    'care-datetime': { value: '' }, 'care-duration': { value: '30' }, 'care-type': { value: 'Visite' },
    'care-visit-uncertain': {}
  };
  let calls = 0;
  const statuses = [];
  const button = { disabled: false };
  const context = {
    document: { getElementById: id => nodes[id] },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: (text, fallback) => text || fallback },
    adminSessionToken: () => 'token', sessionStorage: { getItem: () => 'code' }, ADMIN_CODE_KEY: 'code',
    adminFetch: () => { calls++; }, setStatus: message => statuses.push(message), Date
  };
  vm.runInNewContext(source.slice(start, end), context);
  await context.createCareVisit({ preventDefault() {}, currentTarget: { querySelector: () => button } });
  assert.equal(calls, 0);
  assert.notEqual(nodes['care-visit-uncertain'].hidden, false);
  assert.equal(statuses.length, 1);
  assert.equal(button.disabled, false);
});

test('care selectors and uncertain creation retain the submitted values in a browser', {
  skip: !browserPath, timeout: 60000
}, async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    let careSessionIdentity =');
  const end = source.indexOf('    async function updateCareVisit(', start);
  const html = `<!doctype html><html><body>
    <form id="care-visit-form">
      <select id="care-recipient"></select><select id="care-professional"></select>
      <input id="care-datetime" type="datetime-local"><input id="care-duration" value="30">
      <input id="care-type"><button type="submit">Créer</button>
    </form><p id="care-visit-uncertain" hidden></p>
    <script>
      let token = 'first';
      const ADMIN_CODE_KEY = 'code';
      function adminSessionToken() { return token; }
      const sessionStorage = { getItem: () => 'code' };
      window.generationLiaisonTranslate = text => text;
      window.generationLiaisonTranslateError = (text, fallback) => text || fallback;
      window.confirm = () => false;
      window.calls = 0; window.saved = [];
      async function adminFetch(url, options) {
        window.calls++;
        window.saved.push(options.body);
        await new Promise(resolve => { window.release = resolve; });
        throw new Error('response lost');
      }
      function formatDate(value) { return value; }
      function setStatus() {}
      ${source.slice(start, end)}
      const form = document.getElementById('care-visit-form');
      form.addEventListener('submit', createCareVisit);
      form.addEventListener('input', () => { careDraftRevision++; });
      form.addEventListener('change', () => { careDraftRevision++; });
      window.data = {
        careRecipients: [{ id: 'one', name: 'Alice', organizationId: 'org', organizationName: 'Equipe' }],
        careProfessionals: [{ userId: 'pro', name: 'Nina', organizationId: 'org', organizationName: 'Equipe' }]
      };
      renderCareSelectors(data);
    </script></body></html>`;
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, "document.querySelector('#care-recipient option[value=one]')");
    await page.evaluate(`document.getElementById('care-recipient').value = 'one';
      document.getElementById('care-recipient').dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('care-professional').value = 'org:pro';
      document.getElementById('care-datetime').value = '2027-06-15T10:00';
      document.getElementById('care-type').value = 'Visite';
      renderCareSelectors(data);`);
    assert.equal(await page.evaluate("document.getElementById('care-recipient').value"), 'one');
    assert.equal(await page.evaluate("document.getElementById('care-professional').value"), 'org:pro');
    await page.evaluate("document.getElementById('care-visit-form').requestSubmit()");
    await page.wait("typeof window.release === 'function'");
    await page.evaluate(`document.getElementById('care-datetime').value = '2028-01-01T10:00';
      document.getElementById('care-datetime').dispatchEvent(new Event('input', { bubbles: true }));
      window.release()`);
    await page.wait("!document.getElementById('care-visit-uncertain').hidden");
    assert.match(await page.text('#care-visit-uncertain'), /Alice.*Nina.*2027-06-15T/);
    assert.equal(await page.evaluate('window.saved.length'), 1);
    await page.evaluate("document.getElementById('care-visit-form').requestSubmit()");
    assert.equal(await page.evaluate('window.calls'), 1);
    assert.equal(await page.evaluate("document.getElementById('care-datetime').value"), '2028-01-01T10:00');
    assert.equal(await page.evaluate("document.getElementById('care-visit-uncertain').hidden"), false);
    await page.evaluate(`renderCareSelectors({ careRecipients: [], careProfessionals: [] })`);
    assert.equal(await page.evaluate("document.getElementById('care-recipient').value"), '');
    assert.equal(await page.evaluate("document.getElementById('care-professional').value"), '');
  } finally {
    await browser.close();
  }
});

test('care visit drafts survive refresh, conflicts and in-flight edits while stale sessions are isolated', {
  skip: !browserPath, timeout: 60000
}, async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const render = source.slice(source.indexOf('    const careVisitDrafts ='), source.indexOf('    function renderRedEvaluations('));
  const update = source.slice(source.indexOf('    async function updateCareVisit('), source.indexOf('    let adminAccountsCache'));
  const html = `<!doctype html><html><body><table><tbody id="visits-body"></tbody></table><p id="status"></p>
    <script>
      window.generationLiaisonTranslate = text => text;
      window.generationLiaisonTranslateError = (text, fallback) => text || fallback;
      let careSessionRevision = 0, token = 'first';
      function currentCareSessionIdentity() { return token; }
      function formatDate(value) { return value; }
      function localDateTimeValue(value) { return new Date(value).toISOString().slice(0, 16); }
      function addCell(row, value) { const cell = document.createElement('td'); cell.textContent = value; row.append(cell); }
      function renderEmpty(tbody) { tbody.replaceChildren(); }
      function setStatus(text) { document.getElementById('status').textContent = text; }
      window.confirm = text => { window.promptText = text; return window.allow; };
      window.allow = false; window.requests = [];
      window.visit = { id: 'one', scheduledAt: '2027-06-15T10:00:00.000Z', assignedUserId: 'p1',
        status: 'scheduled', acceptanceStatus: 'accepted', recipientName: 'Alice', professionalName: 'Nina',
        organizationName: 'Equipe', visitType: 'Visite',
        professionals: [{ id: 'p1', name: 'Nina', email: 'nina@example.test' },
          { id: 'p2', name: 'Paul', email: 'paul@example.test' }] };
      window.data = { permissions: { full: true }, careVisits: [window.visit] };
      async function adminRequest(url, options) {
        if (!options) return structuredClone(window.data);
        window.requests.push(options.body);
        await new Promise(resolve => { window.finishSave = resolve; });
        if (window.failSave) throw new Error('response lost');
        window.visit.scheduledAt = options.body.scheduledAt;
        window.visit.assignedUserId = options.body.assignedUserId;
        window.visit.acceptanceStatus = 'pending';
        return {};
      }
      async function loadOverview() { renderVisits(structuredClone(window.data.careVisits)); return window.refreshed !== false; }
      ${render}
      ${update}
      renderVisits(structuredClone(window.data.careVisits));
    </script></body></html>`;
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, "document.querySelector('#visits-body input')");
    await page.evaluate(`const input = document.querySelector('#visits-body input'); input.focus();
      input.value = '2027-06-16T10:00'; input.dispatchEvent(new Event('input', { bubbles: true }));
      window.visit.scheduledAt = '2027-06-17T10:00:00.000Z'; window.visit.professionalName = 'Paul';
      window.visit.assignedUserId = 'p2'; window.visit.acceptanceStatus = 'declined';
      renderVisits(structuredClone(window.data.careVisits));`);
    assert.equal(await page.evaluate("document.activeElement.tagName"), 'INPUT');
    assert.equal(await page.evaluate("document.querySelector('#visits-body input').value"), '2027-06-16T10:00');
    assert.match(await page.text('[data-care-server-change]'), /2027-06-17.*Paul.*Refusé/);
    await page.evaluate("document.activeElement.blur()");
    await page.wait("!careVisitsRenderPending");
    await page.click('#visits-body button');
    await page.wait("typeof window.promptText === 'string'");
    assert.match(await page.evaluate('window.promptText'), /2027-06-17.*Paul.*Refusé/);
    assert.equal(await page.evaluate('window.requests.length'), 0);
    await page.evaluate(`window.allow = true; document.querySelector('#visits-body button').click()`);
    await page.wait("typeof window.finishSave === 'function'");
    await page.evaluate(`{ const input = document.querySelector('#visits-body input'); input.value = '2027-06-18T10:00';
      input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#visits-body button').click(); }`);
    assert.equal(await page.evaluate('window.requests.length'), 1);
    assert.deepEqual(await page.evaluate('window.requests[0].expectedVisit'), {
      scheduledAt: '2027-06-17T10:00:00.000Z', assignedUserId: 'p2', acceptanceStatus: 'declined'
    });
    await page.evaluate('window.refreshed = false; window.finishSave()');
    await page.wait("document.getElementById('status').textContent.includes('Rendez-vous modifié.')");
    assert.match(await page.text('#status'), /Le tableau de bord n’a pas pu être actualisé/);
    await page.evaluate('window.refreshed = true');
    assert.equal(await page.evaluate("document.querySelector('#visits-body input').value"), '2027-06-18T10:00');
    assert.equal(await page.evaluate("document.querySelector('#visits-body select').value"), 'p1');
    await page.evaluate(`window.visit.professionals = window.visit.professionals.filter(p => p.id !== 'p1');
      renderVisits(structuredClone(window.data.careVisits));`);
    await page.wait("document.querySelector('#visits-body select').value === ''");
    await page.click('#visits-body button');
    assert.match(await page.text('#status'), /Choisissez une date et un intervenant/);
    assert.equal(await page.evaluate('window.requests.length'), 1);
    await page.evaluate(`document.querySelector('#visits-body input').focus();
      window.visit.acceptanceStatus = 'cancelled'; renderVisits(structuredClone(window.data.careVisits));`);
    assert.equal(await page.evaluate("document.querySelector('#visits-body button')"), null);
    assert.equal(await page.evaluate('careVisitDrafts.size'), 0);
    await page.evaluate(`window.visit.acceptanceStatus = 'pending'; renderVisits(structuredClone(window.data.careVisits));
      document.querySelector('#visits-body input').focus();
      document.querySelector('#visits-body input').value = '2027-06-21T10:00';
      document.querySelector('#visits-body input').dispatchEvent(new Event('input', { bubbles: true }));
      renderVisits([]);`);
    assert.equal(await page.evaluate('careVisitDrafts.size'), 0);
    assert.equal(await page.evaluate("document.querySelector('#visits-body tr')"), null);
    await page.evaluate(`renderVisits(structuredClone(window.data.careVisits));
      document.querySelector('#visits-body select').value = 'p2';
      document.querySelector('#visits-body select').dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#visits-body input').value = '2027-06-22T10:00';
      document.querySelector('#visits-body input').dispatchEvent(new Event('input', { bubbles: true }));
      window.data.permissions.full = false; document.querySelector('#visits-body button').click();`);
    await page.wait("document.getElementById('status').textContent.includes('n’est plus modifiable')");
    assert.equal(await page.evaluate('careVisitDrafts.size'), 0);
    assert.equal(await page.evaluate('window.requests.length'), 1);
    await page.evaluate("window.data.permissions.full = true");
    await page.evaluate(`window.visit.professionals.push({ id: 'p1', name: 'Nina', email: 'n' });
      renderVisits(structuredClone(window.data.careVisits));
      document.querySelector('#visits-body select').value = 'p1';
      document.querySelector('#visits-body select').dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#visits-body input').value = '2027-06-23T10:00';
      document.querySelector('#visits-body input').dispatchEvent(new Event('input', { bubbles: true }));
      window.failSave = true; window.finishSave = undefined; document.querySelector('#visits-body button').click()`);
    await page.wait("typeof window.finishSave === 'function'");
    await page.evaluate("window.finishSave()");
    await page.wait("!!document.querySelector('[data-care-update-uncertain]')");
    assert.match(await page.text('[data-care-update-uncertain]'), /Alice.*Nina.*2027-06-23/);
    await page.evaluate("window.allow = false; document.querySelector('#visits-body button').click()");
    assert.equal(await page.evaluate('window.requests.length'), 2);
    assert.match(await page.evaluate('window.promptText'), /modification précédente/);
    await page.evaluate(`window.failSave = false; window.allow = true;`);
    await page.evaluate(`window.visit.acceptanceStatus = 'pending'; window.visit.professionals.push({ id: 'p1', name: 'Nina', email: 'n' });
      renderVisits(structuredClone(window.data.careVisits));
      document.querySelector('#visits-body input').value = '2027-06-20T10:00';
      document.querySelector('#visits-body input').dispatchEvent(new Event('input', { bubbles: true }));
      window.finishSave = undefined; document.querySelector('#visits-body button').click();`);
    await page.wait("typeof window.finishSave === 'function'");
    await page.evaluate(`careSessionRevision++; token = 'second'; clearCareVisitDrafts();
      document.getElementById('status').textContent = 'nouvelle session'; window.finishSave();`);
    await page.wait("window.requests.length === 3");
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 50))');
    assert.equal(await page.text('#status'), 'nouvelle session');
    assert.equal(await page.evaluate('careVisitDrafts.size'), 0);
    assert.equal(await page.evaluate("document.querySelector('#visits-body tr')"), null);
  } finally {
    await browser.close();
  }
});

test('unchanged care submissions do not reset acceptance, while uncertain retries and declined visits are sent', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    async function updateCareVisit(');
  const end = source.indexOf('    let adminAccountsCache', start);
  for (const [status, uncertain, shouldSend] of [['accepted', false, false], ['pending', false, false], ['accepted', true, true], ['declined', false, true]]) {
    const visit = { id: 'one', status: 'scheduled', acceptanceStatus: status, scheduledAt: '2027-01-02T10:00:00.000Z',
      assignedUserId: 'pro', recipientName: 'Alice', professionals: [{ id: 'pro', name: 'Nina' }] };
    const base = { scheduledAt: visit.scheduledAt, assignedUserId: 'pro', status: 'scheduled', acceptanceStatus: status };
    const drafts = new Map([['one', { scheduledAt: '2027-01-02T10:00:00Z', assignedUserId: 'pro', revision: 1, base }]]);
    const uncertainty = new Map(uncertain ? [['one', {}]] : []);
    const requests = [], statuses = [];
    const context = {
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text, confirm: () => true },
      document: { querySelectorAll: () => [] }, careVisitSaves: new Map(), uncertainCareVisitUpdates: uncertainty,
      careVisitDrafts: drafts, careVisitsLatest: [visit], careSessionRevision: 0, currentCareSessionIdentity: () => 'session',
      careVisitEditable: () => true, careVisitSnapshot: () => base, careVisitChanged: () => false,
      adminRequest: async (url, options) => {
        if (!options) return { permissions: { full: true }, careVisits: [visit] };
        requests.push(options.body);
        drafts.get('one').revision++;
        return { updated: false, acceptanceStatus: 'accepted' };
      },
      renderVisits() {}, loadOverview: async () => true, setStatus: message => statuses.push(message), Date, encodeURIComponent
    };
    vm.runInNewContext(source.slice(start, end), context);
    await context.updateCareVisit('one', { disabled: false });
    assert.equal(requests.length, shouldSend ? 1 : 0, status);
    if (shouldSend) {
      assert.equal(requests[0].expectedVisit.acceptanceStatus, status);
      assert.equal(drafts.get('one').base.acceptanceStatus, 'accepted');
      assert.match(statuses.at(-1), /statut est conservé/);
      assert.equal(uncertainty.size, 0);
    } else assert.match(statuses.at(-1), /Aucune modification envoyée/);
  }
});

test('service status choices and uncertain responses are protected across refresh and session change', {
  skip: !browserPath, timeout: 60000
}, async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    const pendingBookingUpdates =');
  const end = source.indexOf('    async function updatePremium(', start);
  const html = `<!doctype html><html><body><button id="outside">Outside</button>
    <table><tbody id="bookings-body"></tbody></table><p id="status"></p><script>
      window.generationLiaisonTranslate = text => text;
      window.generationLiaisonTranslateError = (text, fallback) => text || fallback;
      window.confirm = text => { window.promptText = text; return window.allow; };
      window.allow = false; window.requests = []; window.fail = true;
      const serviceLabels = {}, statusLabels = {};
      let careSessionRevision = 0, token = 'first';
      function currentCareSessionIdentity() { return token; }
      function formatDate(value) { return value; }
      function addCell(row, value) { const cell = document.createElement('td'); cell.textContent = value; row.append(cell); }
      function renderEmpty(tbody) { tbody.replaceChildren(); }
      function setStatus(text) { document.getElementById('status').textContent = text; }
      async function adminRequest(url, options) {
        window.requests.push(options.body);
        await new Promise(resolve => { window.finishRequest = resolve; });
        if (window.fail) { window.bookings[0].status = options.body.status; throw new Error('lost'); }
      }
      async function loadOverview() { renderBookings(structuredClone(window.bookings)); return true; }
      ${source.slice(start, end)}
      window.bookings = [{ id: 'one', status: 'requested', scheduledAt: '2027-06-15T10:00:00Z',
        recipientName: 'Alice', partnerName: 'Equipe', serviceType: 'service', organizationName: 'Equipe' }];
      renderBookings(window.bookings);
    </script></body></html>`;
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, "document.querySelector('#bookings-body select')");
    await page.evaluate(`document.querySelector('#bookings-body select').value = 'confirmed';
      document.querySelector('#bookings-body select').dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#bookings-body select').focus(); window.originalSelect = document.activeElement;
      renderBookings(structuredClone(window.bookings));`);
    assert.equal(await page.evaluate('document.activeElement === window.originalSelect'), true);
    assert.equal(await page.evaluate("document.querySelector('#bookings-body select').value"), 'confirmed');
    await page.evaluate("document.getElementById('outside').focus()");
    await page.wait("deferredBookings === null");
    await page.click('#bookings-body .control-group button');
    await page.wait("typeof window.finishRequest === 'function'");
    assert.deepEqual(await page.evaluate('window.requests[0]'), { status: 'confirmed', expectedStatus: 'requested' });
    await page.evaluate("window.finishRequest()");
    await page.wait("!!document.querySelector('[data-booking-uncertain]')");
    assert.match(await page.text('[data-booking-uncertain]'), /Alice.*2027-06-15.*Confirmé/);
    await page.click('#bookings-body .control-group button');
    assert.equal(await page.evaluate('window.requests.length'), 1);
    await page.evaluate(`renderBookings(structuredClone(window.bookings))`);
    assert.equal(await page.evaluate("document.querySelector('#bookings-body select').value"), '');
    assert.match(await page.text('#bookings-body'), /choisissez une nouvelle action/);
    assert.match(await page.text('[data-booking-uncertain]'), /Alice/);
    await page.evaluate(`document.querySelector('#bookings-body select').value = 'cancelled';
      document.querySelector('#bookings-body select').dispatchEvent(new Event('change', { bubbles: true }));
      window.allow = true; window.finishRequest = undefined; document.querySelector('#bookings-body .control-group button').click()`);
    await page.wait("typeof window.finishRequest === 'function'");
    assert.deepEqual(await page.evaluate('window.requests[1]'), { status: 'cancelled', expectedStatus: 'confirmed' });
    await page.evaluate(`careSessionRevision++; token = 'second'; clearBookingUpdates();
      document.getElementById('status').textContent = 'nouvelle session'; window.finishRequest()`);
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 50))');
    assert.equal(await page.text('#status'), 'nouvelle session');
    assert.equal(await page.evaluate('uncertainBookingUpdates.size'), 0);
    assert.equal(await page.evaluate("document.querySelector('#bookings-body tr')"), null);
  } finally {
    await browser.close();
  }
});

test('service and care updates distinguish certain HTTP errors from uncertain responses', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  for (const kind of ['booking', 'care']) {
    const start = source.indexOf(kind === 'booking' ? '    async function updateBooking(' : '    async function updateCareVisit(');
    const end = source.indexOf(kind === 'booking' ? '    async function updatePremium(' : '    let adminAccountsCache', start);
    for (const status of [400, 409, 408, 429, 500, undefined]) {
      const error = new Error('test failure');
      if (status !== undefined) error.status = status;
      const visit = { id: 'one', status: 'scheduled', acceptanceStatus: 'pending', scheduledAt: '2027-01-02T10:00:00.000Z',
        assignedUserId: 'pro', recipientName: 'Alice', professionals: [{ id: 'pro', name: 'Nina' }] };
      const uncertainty = new Map();
      const statuses = [];
      const context = {
        window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text, confirm: () => false },
        document: { querySelectorAll: () => [] },
        pendingBookingUpdates: new Map(), uncertainBookingUpdates: uncertainty, bookingActionDrafts: new Map(),
        visibleBookingIds: new Set(['one']), careVisitSaves: new Map(), uncertainCareVisitUpdates: uncertainty,
        careVisitDrafts: new Map([['one', { scheduledAt: '2099-01-02T11:00', assignedUserId: 'pro', revision: 1, base: {} }]]),
        careVisitsLatest: [visit], careSessionRevision: 0, currentCareSessionIdentity: () => 'session',
        careVisitEditable: item => Boolean(item && item.status === 'scheduled'),
        careVisitSnapshot: () => ({}), careVisitChanged: () => false,
        adminRequest: async (url, options) => { if (!options) return { permissions: { full: true }, careVisits: [visit] }; throw error; },
        renderVisits() {}, setStatus: message => statuses.push(message), Date, encodeURIComponent
      };
      vm.runInNewContext(source.slice(start, end), context);
      const button = { disabled: false };
      if (kind === 'booking') await context.updateBooking({ id: 'one', status: 'requested', recipientName: 'Alice', scheduledAt: visit.scheduledAt }, 'cancelled', button);
      else await context.updateCareVisit('one', button);
      const uncertain = status === undefined || status === 408 || status === 429 || status >= 500;
      assert.equal(uncertainty.has('one'), uncertain, `${kind} ${status}`);
      assert.equal(button.disabled, false);
      assert.equal(statuses.length, 1);
    }
  }
});

test('administrator can open the public outings agenda without sharing the session', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('<section id="admin-view"');
  const end = source.indexOf('<button id="refresh-button"', start);
  assert.ok(start >= 0 && end > start);
  assert.match(source.slice(start, end), /<a class="button secondary public-agenda-link" href="https:\/\/lmdjpa-create\.github\.io\/generation-liaison\/\?application=https%3A%2F%2Fgeneration-liaison\.fr" target="_blank" rel="noopener noreferrer">Agenda des sorties<\/a>/);
});

test('document review displays metadata and submits only an explicit decision for its revision', {
  skip: !browserPath, timeout: 60000
}, async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    async function loadEstablishments()');
  const end = source.indexOf('    let externalProfessionals', start);
  const html = `<!doctype html><html><body><table><tbody id="establishments-body"></tbody></table><p id="status"></p>
    <script>
      window.canManage = true; window.reviewRequests = [];
      window.record = { id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', account_name: 'Entreprise exemple',
        account_email: 'exemple@example.test', account_active: true, active: false, user_count: 10,
        registration_country: 'France', registration_document_name: '<registre>.pdf',
        registration_document_uploaded_at: '2026-12-27T08:00:00Z',
        registration_document_revision: 'bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb',
        registration_document_verification_status: 'pending' };
      window.generationLiaisonTranslate = text => text;
      window.generationLiaisonTranslateError = text => text;
      function adminCan() { return window.canManage; }
      function addCell(row, text) { const cell = document.createElement('td'); cell.textContent = text || '—'; row.append(cell); return cell; }
      function addContactCell(row, phone, email) { return addCell(row, [phone, email].filter(Boolean).join(' ')); }
      function createEstablishmentAccountForm() { return document.createElement('form'); }
      function establishmentTariff() { return 'Grille indicative'; }
      function formatDate(value) { return new Date(value).toLocaleString('fr-FR'); }
      function setStatus(text) { document.getElementById('status').textContent = text; }
      async function adminRequest(url, options) {
        if (!options) return { establishments: [window.record] };
        window.reviewRequests.push({ url, options });
        window.record.registration_document_verification_status = options.body.status;
        window.record.registration_document_verified_at = '2026-12-27T09:00:00Z';
        return {};
      }
      ${source.slice(start, end)}
      loadEstablishments();
    </script></body></html>`;
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, "document.querySelector('#establishments-body select')");
    assert.match(await page.text('#establishments-body'), /<registre>\.pdf/);
    assert.match(await page.text('#establishments-body'), /Reçu le : .*2026/);
    assert.match(await page.text('#establishments-body'), /En attente de vérification/);
    assert.equal(await page.evaluate('window.reviewRequests.length'), 0);
    await page.evaluate(`document.querySelector('.admin-info').open = true;
      document.querySelector('select').value = 'approved';
      document.querySelector('select').closest('form').querySelector('button').id = 'save-review'`);
    await page.click('#save-review');
    assert.equal(await page.evaluate('window.reviewRequests.length'), 0);
    await page.click('#establishments-body input[type="checkbox"]');
    await page.click('#save-review');
    await page.wait("document.getElementById('establishments-body').textContent.includes('Vérification validée')");
    const request = await page.evaluate('window.reviewRequests[0]');
    assert.equal(request.url, '/api/admin/establishments/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa/registration-document/verification');
    assert.deepEqual(request.options.body, { revision: 'bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb', status: 'approved', confirmed: true });
    await page.evaluate('window.canManage = false; loadEstablishments()');
    await page.wait("document.querySelector('select').disabled");
    assert.equal(await page.evaluate("document.querySelector('select').closest('form').querySelector('button').disabled"), true);
  } finally {
    await browser.close();
  }
});

test('administrator space checks do not contain the health-record mockup', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('<section class="panel" data-section="demo"');
  const end = source.indexOf('</section>', start) + '</section>'.length;
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(source.slice(start, end), /carnet de sant[ée]/i);
});

test('administrator navigation moves focus to the selected section heading', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    (function initAdminNav() {');
  const end = source.indexOf('    })();', start) + '    })();'.length;
  assert.ok(start >= 0 && end > start);

  const heading = () => ({
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    focus() { this.focused = true; }
  });
  const panels = ['overview', 'accounts', 'demo'].map(section => ({
    dataset: { section },
    hidden: false,
    heading: heading(),
    querySelector(selector) { return selector === 'h2' ? this.heading : null; }
  }));
  const items = ['overview', 'accounts', 'demo'].map(target => ({
    dataset: { target },
    classList: { toggle(name, active) { this[name] = active; } },
    setAttribute(name, value) { this[name] = value; }
  }));
  const nav = {
    querySelectorAll: () => items,
    addEventListener(name, handler) { this.handler = handler; }
  };
  const stats = { hidden: true };
  const context = {
    document: {
      getElementById: id => id === 'admin-nav' ? nav : stats,
      querySelectorAll: () => panels
    },
    adminCan: () => true,
    window: { scrollTo() {} }
  };

  vm.runInNewContext(source.slice(start, end), context);
  assert.equal(panels[0].heading.focused, undefined);
  nav.handler({ target: { closest: () => items[1] } });

  assert.equal(panels[0].hidden, true);
  assert.equal(panels[1].hidden, false);
  assert.equal(panels[1].heading.attributes.tabindex, '-1');
  assert.equal(panels[1].heading.focused, true);
  assert.equal(items[1]['aria-current'], 'page');
  nav.handler({ target: { closest: () => items[2] } });
  assert.equal(panels[1].hidden, true);
  assert.equal(panels[2].hidden, false);
  assert.equal(panels[2].heading.focused, true);
  assert.equal(items[2]['aria-current'], 'page');
  assert.match(source, /\.admin-content \.panel h2:focus\s*\{\s*outline: 3px solid #163b72/);
});

test('administrator navigation adapts to screen size and keeps sections accessible', {
  skip: !browserPath, timeout: 60000
}, async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const style = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const nav = source.slice(source.indexOf('<nav class="side-nav"'), source.indexOf('</nav>', source.indexOf('<nav class="side-nav"')) + '</nav>'.length);
  const start = source.indexOf('    (function initAdminNav() {');
  const end = source.indexOf('    })();', start) + '    })();'.length;
  assert.ok(style.includes('.side-nav') && nav.includes('data-target="accounts"') && start >= 0 && end > start);
  const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">${style}
    <main class="shell"><div class="admin-body">${nav}<div class="admin-content">
      <section id="stats" class="stats"></section>
      <section class="panel" data-section="overview"><h2>Vue d’ensemble</h2></section>
      <section class="panel" data-section="accounts"><h2>Comptes</h2></section>
      <section class="panel" data-section="demo"><h2>Vérifier les espaces</h2></section>
    </div></div></main>
    <script>const adminCan = () => true; let showAdminSection; ${source.slice(start, end)}</script>`;
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, "document.readyState === 'complete'");
    for (const width of [320, 768, 1200]) {
      await page.viewport(width, 800);
      const layout = await page.evaluate(`(() => {
        const nav = document.querySelector('.side-nav').getBoundingClientRect();
        const content = document.querySelector('.admin-content').getBoundingClientRect();
        return { nav: { left: nav.left, right: nav.right, bottom: nav.bottom },
          content: { left: content.left, top: content.top },
          overflow: document.documentElement.scrollWidth > innerWidth };
      })()`);
      assert.equal(layout.overflow, false, `no page overflow at ${width}px`);
      if (width > 900) assert.ok(layout.nav.right <= layout.content.left, 'navigation is beside the content');
      else assert.ok(layout.nav.bottom <= layout.content.top, 'navigation is above the content');
    }
    await page.click('[data-target="accounts"]');
    assert.equal(await page.evaluate(`document.querySelector('[data-section="accounts"]').hidden`), false);
    assert.equal(await page.evaluate(`document.querySelector('[data-section="overview"]').hidden`), true);
    assert.equal(await page.evaluate(`document.activeElement.textContent`), 'Comptes');
    assert.equal(await page.evaluate(`document.querySelector('[data-target="accounts"]').getAttribute('aria-current')`), 'page');
    await page.click('[data-target="demo"]');
    assert.equal(await page.evaluate(`document.querySelector('[data-section="demo"]').hidden`), false);
    assert.equal(await page.evaluate(`document.querySelector('[data-section="accounts"]').hidden`), true);
    assert.equal(await page.evaluate('document.activeElement.textContent'), 'Vérifier les espaces');
  } finally {
    await browser.close();
  }
});
