const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'urgent-call-client.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function setup(requestOverride) {
  class Element {
    constructor() { this.children = []; this.listeners = {}; this.value = ''; this.textContent = ''; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    querySelectorAll() { return this.children.flatMap(label => label.children.filter(child => child.type === 'checkbox')); }
    fire(type) { return this.listeners[type]?.({ currentTarget: this }); }
  }
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const requests = [], devices = [], intervals = new Map();
  let session = { id: 'senior-one', role: 'senior', authorization: 'first-token' };
  let connection = null;
  class Device {
    constructor(token) { this.token = token; this.listeners = {}; this.destroyed = false; devices.push(this); }
    on(type, handler) { this.listeners[type] = handler; }
    async connect(options) {
      this.options = options;
      if (connection) return connection.promise;
      return { on() {}, disconnect() {} };
    }
    destroy() { this.destroyed = true; }
  }
  const window = { generationLiaisonTranslate: text => text, confirm: () => true, addEventListener() {} };
  const context = vm.createContext({
    require: () => ({ Device }), window,
    document: { getElementById: element, createElement: () => new Element(), createTextNode: text => ({ textContent: text }) },
    setInterval: callback => { const id = intervals.size + 1; intervals.set(id, callback); return id; },
    clearInterval: id => intervals.delete(id)
  });
  vm.runInContext(source, context);
  const request = async (url, options) => {
    requests.push({ url, options });
    const overridden = requestOverride?.(url, options);
    if (overridden !== undefined) return overridden;
    if (url.endsWith('/config')) return { enabled: true, aidants: [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }] };
    if (url === '/api/urgent-calls') return { callId: 'call-one', token: 'private-test-token' };
    if (url.endsWith('/cancel')) return { ended: true };
    return { status: 'calling' };
  };
  const ui = window.createUrgentCallUi({ request, getSession: () => session });
  ui.setSession(session);
  return {
    ui, element, devices, requests, intervals,
    setConnection: pending => { connection = pending; },
    switchSession(value) { session = value; ui.setSession(value); },
    async select(index = 0) {
      await flush();
      const checkbox = element('urgent-aidant-list').children[index].children[0];
      checkbox.checked = true;
      checkbox.fire('change');
    }
  };
}

test('urgent UI confirms, preserves selection order, and never claims acceptance from SDK connection', async () => {
  const f = setup();
  await f.select(1);
  await f.select(0);
  await f.element('urgent-aidant-start').fire('click');
  const create = f.requests.find(row => row.url === '/api/urgent-calls');
  assert.deepEqual(Array.from(create.options.body.aidantIds), ['second', 'first']);
  assert.equal(create.options.body.confirmed, true);
  assert.equal(f.devices.length, 1);
  await flush();
  assert.match(f.element('urgent-aidant-status').textContent, /Aucun aidant n’a encore accepté/);
  await f.element('urgent-aidant-end').fire('click');
  await flush();
  assert.equal(f.devices[0].destroyed, true);
  assert.equal(f.intervals.size, 0);
  assert.equal(f.requests.filter(row => row.url.endsWith('/cancel')).length, 1);
});

test('refresh updates available caregivers, preserves valid selections, and reports errors safely', async () => {
  let result = { enabled: true, aidants: [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }] };
  const f = setup(url => url.endsWith('/config') ? result : undefined);
  await f.select(1);
  result = { enabled: true, aidants: [{ id: 'second', name: 'Second' }, { id: 'third', name: 'Third' }] };
  f.element('urgent-aidant-refresh').fire('click');
  await flush();
  assert.equal(f.element('urgent-aidant-list').children.length, 2);
  assert.equal(f.element('urgent-aidant-list').children[0].children[0].checked, true);
  assert.equal(f.element('urgent-aidant-start').disabled, false);
  result = Promise.reject(new Error('Réseau indisponible'));
  f.element('urgent-aidant-refresh').fire('click');
  await flush();
  assert.equal(f.element('urgent-aidant-list').children.length, 0);
  assert.equal(f.element('urgent-aidant-start').disabled, true);
  assert.match(f.element('urgent-aidant-status').textContent, /Réseau indisponible.*secours/);
  assert.equal(f.element('urgent-aidant-refresh').disabled, false);
});

test('a delayed preparation cannot start a call in a different account', async () => {
  const pending = deferred();
  const f = setup(url => url === '/api/urgent-calls' ? pending.promise : undefined);
  await f.select();
  const starting = f.element('urgent-aidant-start').fire('click');
  f.switchSession({ id: 'senior-two', role: 'senior', authorization: 'next-token' });
  pending.resolve({ callId: 'old-call', token: 'old-token' });
  await starting;
  assert.equal(f.devices.length, 0);
  assert.equal(f.requests.filter(row => row.url.endsWith('/cancel')).length, 0);
});

test('cancelling before preparation finishes cancels the reservation without dialing', async () => {
  const pending = deferred();
  const f = setup(url => url === '/api/urgent-calls' ? pending.promise : undefined);
  await f.select();
  const starting = f.element('urgent-aidant-start').fire('click');
  f.element('urgent-aidant-end').fire('click');
  pending.resolve({ callId: 'cancelled-call', token: 'unused-token' });
  await starting;
  assert.equal(f.devices.length, 0);
  assert.equal(f.requests.filter(row => row.url.endsWith('/cancel')).length, 1);
});

test('microphone connection resolved after logout is disconnected and not polled', async () => {
  const f = setup(), pending = deferred();
  f.setConnection(pending);
  await f.select();
  const starting = f.element('urgent-aidant-start').fire('click');
  await flush();
  f.switchSession(null);
  let disconnected = false;
  pending.resolve({ on() {}, disconnect() { disconnected = true; } });
  await starting;
  assert.equal(disconnected, true);
  assert.equal(f.devices[0].destroyed, true);
  assert.equal(f.intervals.size, 0);
  assert.equal(f.element('senior-urgent-aidant').hidden, true);
});

test('creation failures are explicit and never automatically retried', async () => {
  const f = setup(url => url === '/api/urgent-calls' ? Promise.reject(new Error('Service indisponible')) : undefined);
  await f.select();
  await f.element('urgent-aidant-start').fire('click');
  assert.match(f.element('urgent-aidant-status').textContent, /Impossible.*Service indisponible.*secours/);
  assert.equal(f.devices.length, 0);
  assert.equal(f.requests.filter(row => row.url === '/api/urgent-calls').length, 1);
  assert.equal(f.element('urgent-aidant-start').disabled, false);
});

test('a failed connection cannot start another call while cancellation is pending', async () => {
  const connection = deferred(), cancellation = deferred();
  const f = setup(url => url.endsWith('/cancel') ? cancellation.promise : undefined);
  f.setConnection(connection);
  await f.select();
  const starting = f.element('urgent-aidant-start').fire('click');
  await flush();
  connection.reject(new Error('Microphone indisponible'));
  await flush();
  assert.equal(f.element('urgent-aidant-start').disabled, true);
  f.element('urgent-aidant-start').fire('click');
  assert.equal(f.requests.filter(row => row.url === '/api/urgent-calls').length, 1);
  cancellation.resolve({ ended: true });
  await starting;
  assert.equal(f.element('urgent-aidant-start').disabled, false);
  assert.match(f.element('urgent-aidant-status').textContent, /Microphone indisponible.*secours/);
});

test('a failed cancellation after a connection error remains explicit and releases controls', async () => {
  const connection = deferred(), cancellation = deferred();
  let creations = 0;
  const f = setup(url => {
    if (url === '/api/urgent-calls' && ++creations > 1) return Promise.reject(new Error('Service indisponible'));
    if (url.endsWith('/cancel')) return cancellation.promise;
  });
  f.setConnection(connection);
  await f.select();
  const starting = f.element('urgent-aidant-start').fire('click');
  await flush();
  connection.reject(new Error('Microphone indisponible'));
  await flush();
  cancellation.reject(new Error('Réseau indisponible'));
  await starting;
  assert.match(f.element('urgent-aidant-status').textContent, /fermeture.*pas été confirmée/);
  assert.equal(f.element('urgent-aidant-start').disabled, false);
  assert.equal(f.devices[0].destroyed, true);
  await f.element('urgent-aidant-start').fire('click');
  assert.equal(f.requests.filter(row => row.url.endsWith('/cancel')).length, 1);
  assert.match(f.element('urgent-aidant-status').textContent, /Service indisponible/);
});
