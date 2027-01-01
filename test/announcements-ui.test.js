const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');

test('announcement panel displays messages without a title or manual refresh button', () => {
  const panel = source.match(/<section id="admin-announcements"[\s\S]*?<\/section>/)?.[0];
  assert.ok(panel);
  assert.doesNotMatch(panel, /<h[1-6]\b/);
  assert.doesNotMatch(panel, /<button\b[^>]*>Actualiser<\/button>/);
  assert.match(panel, /aria-label="Messages importants"/);
  assert.match(panel, /id="admin-announcements-list"/);
});

test('the bold 2027 greeting is shown for every authenticated account', () => {
  const greeting = source.match(/<section id="global-new-year-greeting"[\s\S]*?<\/section>/)?.[0];
  assert.ok(greeting);
  assert.match(greeting, /<strong>Bonne et Heureuse Année 2027<\/strong>/);
  assert.match(greeting, /aria-label="Message pour tous les comptes"/);
  const viewStart = source.indexOf('    async function setAuthenticatedView(user)');
  const viewEnd = source.indexOf('        if (user.passwordChangeRequired)', viewStart);
  assert.match(source.slice(viewStart, viewEnd), /global-new-year-greeting'\)\.hidden = false/);
  const logoutStart = source.indexOf('    async function deconnecterUtilisateur(');
  const logoutEnd = source.indexOf("        document.getElementById('establishment-announcement-form').reset();", logoutStart);
  assert.match(source.slice(logoutStart, logoutEnd), /global-new-year-greeting'\)\.hidden = true/);
});

function node(tag = 'div') {
  return {
    tag, children: [], style: {}, textContent: '', listeners: {},
    append(...items) { for (const item of items) { item.parentNode = this; this.children.push(item); } },
    replaceChildren(...items) { this.children.forEach(item => { item.parentNode = null; }); this.children = []; this.append(...items); },
    remove() { this.parentNode.children = this.parentNode.children.filter(item => item !== this); this.parentNode = null; },
    addEventListener(type, handler) { this.listeners[type] = handler; }
  };
}

const clock = { performance: { now: () => 0 }, setTimeout: () => 1, clearTimeout() {} };

test('messages display directly and expire offline without removing admin messages or altering another account', async () => {
  for (const scenario of ['offline', 'other-account', 'new-token']) {
    const elements = new Map();
    const get = id => {
      if (!elements.has(id)) elements.set(id, node());
      return elements.get(id);
    };
    const timers = new Map();
    get('admin-announcements').hidden = true;
    let authorization = 'Bearer old';
    let nextTimer = 0;
    const items = [
      { id: 'facility', type: 'establishment_announcement', title: 'Équipe', message: 'Message', read: false, remainingMs: 5000, expiresAt: '2026-01-02', createdAt: '2026-01-01' },
      { id: 'admin', type: 'admin_announcement', title: 'Administration', message: 'Information', read: true, remainingMs: 10000, expiresAt: '2026-01-02', createdAt: '2025-01-01' }
    ];
    const context = {
      connectedUser: { id: 'resident', role: 'senior' }, announcementLoadId: 0,
      authHeaders: () => ({ Authorization: authorization }),
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      document: { getElementById: get, createElement: node },
      makeTextElement: (tag, text) => Object.assign(node(tag), { textContent: text }),
      formatDateTime: value => value,
      performance: { now: () => 0 },
      setTimeout: (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
      clearTimeout: id => timers.delete(id),
      seniorLinksRequest: async () => ({ announcements: items }), console: { error() {} }
    };
    const start = source.indexOf('    async function chargerMessagesAdministration()');
    const end = source.indexOf('    async function chargerNotifications()', start);
    vm.runInNewContext(source.slice(start, end), context);
    await context.chargerMessagesAdministration();
    assert.equal(get('admin-announcements').hidden, false);
    await context.chargerMessagesAdministration();
    assert.equal(get('admin-announcements').hidden, false);
    assert.equal(timers.size, 2);
    const expiry = [...timers.values()][0];
    assert.equal(expiry.delay, 5000);
    if (scenario === 'offline') {
      context.seniorLinksRequest = async () => { throw new Error('Offline'); };
      await context.chargerMessagesAdministration();
      assert.equal(timers.size, 2);
      expiry.callback();
      assert.equal(get('admin-announcements-list').children.length, 1);
      assert.equal(get('admin-announcements-list').children[0].children[0].textContent, 'Administration');
      assert.equal(get('admin-announcements-status').textContent, 'Offline');
    } else {
      if (scenario === 'other-account') context.connectedUser = { id: 'other', role: 'staff' };
      else authorization = 'Bearer new';
      get('admin-announcements').hidden = true;
      expiry.callback();
      assert.equal(get('admin-announcements-list').children.length, 2);
      assert.equal(get('admin-announcements').hidden, true);
    }
  }
});

test('announcement card stays hidden when the account has no messages', async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  get('admin-announcements').hidden = true;
  const context = {
    ...clock,
    connectedUser: { id: 'resident', role: 'senior' }, announcementLoadId: 0,
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    document: { getElementById: get, createElement: node },
    seniorLinksRequest: async () => ({ announcements: [] })
  };
  const start = source.indexOf('    async function chargerMessagesAdministration()');
  const end = source.indexOf('    async function chargerNotifications()', start);
  vm.runInNewContext(source.slice(start, end), context);
  await context.chargerMessagesAdministration();
  assert.equal(get('admin-announcements').hidden, true);
  assert.equal(get('admin-announcements-status').textContent, '');
});

test('messages render directly as text without read or delete controls', async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  const item = { id: 'notice-1', title: '<script>titre</script>', message: '<img src=x>', type: 'establishment_announcement', read: false, createdAt: '2026-01-01', remainingMs: 60000, expiresAt: '2026-01-02' };
  get('admin-announcements').hidden = true;
  const context = {
    ...clock,
    connectedUser: { id: 'resident', role: 'senior' }, announcementLoadId: 0,
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    window: { generationLiaisonTranslate: text => text },
    document: { getElementById: get, createElement: node },
    makeTextElement: (tag, text) => Object.assign(node(tag), { textContent: text }),
    formatDateTime: value => value,
    seniorLinksRequest: async () => ({ announcements: [item] })
  };
  const start = source.indexOf('    async function chargerMessagesAdministration()');
  const end = source.indexOf('    async function chargerNotifications()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), context);
  await context.chargerMessagesAdministration();
  const card = get('admin-announcements-list').children[0];
  assert.equal(get('admin-announcements').hidden, false);
  assert.equal(card.children.length, 2);
  assert.equal(card.children[0].textContent, '<script>titre</script>');
  assert.equal(card.children[1].textContent, '<img src=x>');
  assert.equal(card.children[1].style.fontWeight, 'bold');
});

test('announcement responses from a previous account are discarded', async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  let release;
  const context = {
    ...clock,
    connectedUser: { id: 'first', role: 'senior' }, announcementLoadId: 0,
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    document: { getElementById: get, createElement: node },
    seniorLinksRequest: () => new Promise(resolve => { release = resolve; })
  };
  const start = source.indexOf('    async function chargerMessagesAdministration()');
  const end = source.indexOf('    async function chargerNotifications()', start);
  vm.runInNewContext(source.slice(start, end), context);
  const loading = context.chargerMessagesAdministration();
  context.connectedUser = { id: 'second', role: 'staff' };
  release({ announcements: [{ title: 'Private' }] });
  await loading;
  assert.equal(get('admin-announcements-list').children.length, 0);
});

test('announcement loading does not update a reconnected session', async () => {
  for (const fail of [false, true]) {
    let authorization = 'Bearer old';
    let resolveLoad;
    let rejectLoad;
    const pending = new Promise((resolve, reject) => { resolveLoad = resolve; rejectLoad = reject; });
    const elements = new Map();
    const get = id => {
      if (!elements.has(id)) elements.set(id, node());
      return elements.get(id);
    };
    const logs = [];
    const context = {
      ...clock,
      connectedUser: { id: 'resident', role: 'senior' }, announcementLoadId: 0,
      authHeaders: () => ({ Authorization: authorization }),
      document: { getElementById: get, createElement: node },
      seniorLinksRequest: () => pending,
      console: { error: (...args) => logs.push(args) }
    };
    const start = source.indexOf('    async function chargerMessagesAdministration()');
    const end = source.indexOf('    async function chargerNotifications()', start);
    vm.runInNewContext(source.slice(start, end), context);
    const loading = context.chargerMessagesAdministration();
    authorization = 'Bearer new';
    if (fail) rejectLoad(new Error('old session'));
    else resolveLoad({ announcements: [{ title: 'Private' }] });
    await loading;
    assert.equal(get('admin-announcements-list').children.length, 0);
    assert.equal(get('admin-announcements-status').textContent, '');
    assert.equal(logs.length, fail ? 1 : 0);
  }
});
