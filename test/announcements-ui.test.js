const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');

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

test('facility messages open once and expire offline without removing admin messages or altering another account', async () => {
  for (const scenario of ['offline', 'other-account', 'new-token']) {
    const elements = new Map();
    const get = id => {
      if (!elements.has(id)) elements.set(id, node());
      return elements.get(id);
    };
    const timers = new Map();
    let authorization = 'Bearer old';
    let nextTimer = 0;
    const items = [
      { id: 'facility', type: 'establishment_announcement', title: 'Équipe', message: 'Message', read: false, remainingMs: 5000, expiresAt: '2026-01-02', createdAt: '2026-01-01' },
      { id: 'admin', type: 'admin_announcement', title: 'Administration', message: 'Information', read: true, createdAt: '2025-01-01' }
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
    assert.equal(get('admin-announcements-details').open, true);
    get('admin-announcements-details').open = false;
    await context.chargerMessagesAdministration();
    assert.equal(get('admin-announcements-details').open, false);
    assert.equal(timers.size, 1);
    const expiry = [...timers.values()][0];
    assert.equal(expiry.delay, 5000);
    if (scenario === 'offline') {
      context.seniorLinksRequest = async () => { throw new Error('Offline'); };
      await context.chargerMessagesAdministration();
      assert.equal(timers.size, 1);
      expiry.callback();
      assert.equal(get('admin-announcements-list').children.length, 1);
      assert.equal(get('admin-announcements-list').children[0].children[1].textContent, 'Administration');
      assert.doesNotMatch(get('admin-announcements-summary').textContent, /non lu/);
      assert.equal(get('admin-announcements-status').textContent, 'Offline');
    } else {
      if (scenario === 'other-account') context.connectedUser = { id: 'other', role: 'staff' };
      else authorization = 'Bearer new';
      get('admin-announcements-summary').textContent = 'New profile';
      expiry.callback();
      assert.equal(get('admin-announcements-list').children.length, 2);
      assert.equal(get('admin-announcements-summary').textContent, 'New profile');
    }
  }
});

test('announcements display as text and can be marked read without senior-profile headers', async () => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  const calls = [];
  const item = { id: 'notice-1', title: '<script>titre</script>', message: '<img src=x>', type: 'establishment_announcement', read: false, createdAt: '2026-01-01', remainingMs: 60000, expiresAt: '2026-01-02' };
  const context = {
    ...clock,
    connectedUser: { id: 'resident', role: 'senior' }, announcementLoadId: 0,
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    window: { generationLiaisonTranslate: text => text },
    document: { getElementById: get, createElement: node },
    makeTextElement: (tag, text) => Object.assign(node(tag), { textContent: text }),
    formatDateTime: value => value,
    seniorLinksRequest: async (url, options) => {
      calls.push({ url, options });
      if (options) item.read = true;
      return options ? { read: true } : { announcements: [item] };
    }
  };
  const start = source.indexOf('    async function chargerMessagesAdministration()');
  const end = source.indexOf('    async function chargerNotifications()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), context);
  await context.chargerMessagesAdministration();
  const card = get('admin-announcements-list').children[0];
  assert.equal(card.children[0].textContent, 'Votre établissement');
  assert.equal(card.children[1].textContent, '<script>titre</script>');
  assert.equal(card.children[2].textContent, '<img src=x>');
  assert.match(get('admin-announcements-summary').textContent, /1 non lu/);
  await card.children[5].listeners.click();
  assert.equal(calls[1].url, '/api/announcements/notice-1');
  assert.equal(calls[1].options.body.read, true);
  assert.doesNotMatch(get('admin-announcements-summary').textContent, /non lu/);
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

test('marking an announcement read cannot update or reload a later session', async () => {
  for (const scenario of ['before-click', 'success', 'failure']) {
    let authorization = 'Bearer old';
    let resolveRead;
    let rejectRead;
    const pending = new Promise((resolve, reject) => { resolveRead = resolve; rejectRead = reject; });
    const elements = new Map();
    const get = id => {
      if (!elements.has(id)) elements.set(id, node());
      return elements.get(id);
    };
    const calls = [];
    const logs = [];
    const context = {
      ...clock,
      connectedUser: { id: 'resident', role: 'senior' }, announcementLoadId: 0,
      authHeaders: () => ({ Authorization: authorization }),
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      document: { getElementById: get, createElement: node },
      makeTextElement: (tag, text) => Object.assign(node(tag), { textContent: text }),
      formatDateTime: value => value,
      seniorLinksRequest: (url, options) => {
        calls.push(url);
        return options ? pending : Promise.resolve({ announcements: [{ id: 'notice', title: 'Titre', message: 'Texte', read: false }] });
      },
      console: { error: (...args) => logs.push(args) }
    };
    const start = source.indexOf('    async function chargerMessagesAdministration()');
    const end = source.indexOf('    async function chargerNotifications()', start);
    vm.runInNewContext(source.slice(start, end), context);
    await context.chargerMessagesAdministration();
    const button = get('admin-announcements-list').children[0].children[4];
    if (scenario === 'before-click') authorization = 'Bearer new';
    const reading = button.listeners.click();
    authorization = 'Bearer new';
    if (scenario === 'failure') rejectRead(new Error('old session'));
    else resolveRead({ read: true });
    await reading;
    assert.equal(calls.length, scenario === 'before-click' ? 1 : 2);
    assert.equal(get('admin-announcements-status').textContent, '');
    assert.equal(logs.length, scenario === 'failure' ? 1 : 0);
  }
});
