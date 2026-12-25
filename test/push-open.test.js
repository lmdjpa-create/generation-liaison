const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const source = fs.readFileSync(path.join(__dirname, '..', 'push-service-worker.js'), 'utf8');

test('browser updates the offline shell and uses the last available version offline', { skip: !browserPath }, async () => {
  let version = 'first';
  let offline = false;
  const server = http.createServer((req, res) => {
    if (offline) return req.socket.destroy();
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/push-service-worker.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(source);
    }
    if (req.url === '/centre-aide.js') return res.end(version);
    res.end('<!doctype html><title>Fixture</title>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}/`, "document.readyState === 'complete'");
    await page.evaluate("navigator.serviceWorker.register('/push-service-worker.js')");
    await page.wait('!!navigator.serviceWorker.controller');
    assert.equal(await page.evaluate("fetch('/centre-aide.js').then(r => r.text())"), 'first');
    version = 'second';
    assert.equal(await page.evaluate("fetch('/centre-aide.js').then(r => r.text())"), 'second');
    offline = true;
    assert.equal(await page.evaluate("fetch('/centre-aide.js').then(r => r.text())"), 'second');
    assert.equal(await page.evaluate("fetch('/unknown.js').then(() => false, () => true)"), true);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('offline shell prefers fresh files and falls back only to the matching cached asset', async () => {
  const listeners = {};
  const entries = new Map([
    ['/app-mobile.html', { value: 'old app' }],
    ['/centre-aide.js', { value: 'old script' }]
  ]);
  const cache = {
    match: async key => entries.get(key),
    put: async (key, response) => entries.set(key, response)
  };
  let fetchResponse = { ok: true, type: 'basic', value: 'new app', clone() { return { value: this.value }; } };
  let offline = false;
  const self = {
    location: { origin: 'https://example.test' },
    addEventListener: (type, handler) => { listeners[type] = handler; }
  };
  vm.runInNewContext(source, {
    self, URL, console,
    caches: { open: async () => cache },
    fetch: async () => { if (offline) throw new Error('offline'); return fetchResponse; }
  });
  async function request(url, method = 'GET') {
    let response;
    listeners.fetch({
      request: { url: `https://example.test${url}`, method },
      respondWith: promise => { response = promise; }
    });
    return response;
  }
  assert.equal((await request('/app-mobile.html')).value, 'new app');
  assert.equal(entries.get('/app-mobile.html').value, 'new app');
  fetchResponse = { ok: false, type: 'basic', value: 'server error' };
  assert.equal((await request('/app-mobile.html')).value, 'server error');
  assert.equal(entries.get('/app-mobile.html').value, 'new app');
  offline = true;
  assert.equal((await request('/app-mobile.html?notification=123')).value, 'new app');
  assert.equal((await request('/centre-aide.js')).value, 'old script');
  await assert.rejects(request('/centre-aide.html'), /offline/);
  assert.equal(await request('/api/messages'), undefined);
  assert.equal(await request('/downloads/private-file'), undefined);
  assert.equal(await request('/app-mobile.html', 'POST'), undefined);
});

test('worker activation removes only older generation-liaison shell caches', async () => {
  const listeners = {};
  const deleted = [];
  let claimed = false;
  const self = {
    clients: { claim: async () => { claimed = true; } },
    addEventListener: (type, handler) => { listeners[type] = handler; }
  };
  vm.runInNewContext(source, {
    self, URL,
    caches: {
      keys: async () => [
        'generation-liaison-shell-v1',
        'generation-liaison-shell-v2',
        'generation-liaison-shell-v3',
        'other-app'
      ],
      delete: async key => deleted.push(key)
    }
  });
  let work;
  listeners.activate({ waitUntil: promise => { work = promise; } });
  await work;
  assert.deepEqual(deleted, ['generation-liaison-shell-v1', 'generation-liaison-shell-v2']);
  assert.equal(claimed, true);
});

test('web push displays only fixed text even when the payload contains personal information', async () => {
  const listeners = {}, shown = [];
  const self = {
    registration: { showNotification: async (title, options) => shown.push({ title, options }) },
    addEventListener: (type, handler) => { listeners[type] = handler; }
  };
  vm.runInNewContext(source, { self, URL });
  async function push(payload) {
    let work;
    listeners.push({
      data: { json: () => payload },
      waitUntil: promise => { work = promise; }
    });
    await work;
  }
  await push({ title: 'Alice : données privées', body: 'Détail confidentiel', data: { notificationId: 'id' } });
  assert.equal(shown[0].title, 'Génération Liaison');
  assert.doesNotMatch(shown[0].options.body, /confidentiel/);
  assert.equal(shown[0].options.data.notificationId, 'id');
  await push({ title: 'Alerte d’urgence : appel au 112 demandé', body: 'Nom privé' });
  assert.equal(shown[1].title, 'Alerte d’urgence');
  assert.doesNotMatch(shown[1].options.body, /Nom privé/);
  await push({ title: 'Vérification de sécurité sans réponse', body: 'Nom privé' });
  assert.equal(shown[2].title, 'Vérification de sécurité sans réponse');
  await push({
    title: 'Emergency alert',
    notificationType: 'emergency_alert',
    language: 'en',
    body: 'Private details'
  });
  assert.equal(shown[3].title, 'Emergency alert');
  assert.equal(shown[3].options.body, 'Sign in to the app to view this notification.');
  assert.doesNotMatch(shown[3].options.body, /Private details/);
});

async function click(clients) {
  const listeners = {};
  const calls = [];
  const self = {
    location: { origin: 'https://example.test' },
    clients: {
      matchAll: async () => clients,
      openWindow: async url => calls.push(['open', url])
    },
    addEventListener: (type, handler) => { listeners[type] = handler; }
  };
  vm.runInNewContext(source, { self, URL });
  let work;
  listeners.notificationclick({
    notification: { data: { notificationId: 'message-id' }, close: () => calls.push(['close']) },
    waitUntil: promise => { work = promise; }
  });
  await work;
  return calls;
}

test('a push tap focuses the existing app and forwards the notification identifier', async () => {
  const calls = [];
  const client = {
    url: 'https://example.test/app-mobile.html?calendar=connected',
    postMessage: message => calls.push([message.type, message.notificationId]),
    focus: () => calls.push(['focus'])
  };
  await click([client]);
  assert.deepEqual(calls, [['notification-opened', 'message-id'], ['focus']]);
});

test('a push tap opens the app with its notification identifier when no app is open', async () => {
  assert.deepEqual(await click([]), [
    ['close'],
    ['open', 'https://example.test/app-mobile.html?notification=message-id']
  ]);
});
