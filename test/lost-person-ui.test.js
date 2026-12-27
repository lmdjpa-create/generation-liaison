const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('caregiver location access belongs to the caregiver home, not the director screen', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const caregiverHome = app.slice(app.indexOf('<div id="home-informations-aidant">'),
    app.indexOf('<section class="form-card weather-widget" id="aidant-weather-card"'));
  const directorHome = app.slice(app.indexOf('<div id="screen-establishment"'),
    app.indexOf('<div class="establishment-layout">'));
  assert.match(caregiverHome, /<a class="public-agenda-link real-location-link" data-location-role="aidant"[^>]*onclick="ouvrirRecherchePersonne\(event\)"/);
  assert.match(directorHome, /<a class="public-agenda-link real-location-link" data-location-role="establishment"[^>]*onclick="ouvrirRecherchePersonne\(event\)"/);
  assert.doesNotMatch(directorHome, /data-location-role="aidant"/);
  assert.doesNotMatch(app, /local-location-demo-alert|Alerte fictive en cours/);
});

async function createFixture({ android = false } = {}) {
  const root = path.join(__dirname, '..');
  const app = fs.readFileSync(path.join(root, 'app-mobile.html'), 'utf8');
  const section = app.match(/<section class="form-card" id="lost-person-settings" hidden>[\s\S]*?<\/section>/)?.[0];
  assert.ok(section);
  const links = [...app.matchAll(/<a class="public-agenda-link real-location-link"[^>]*>[\s\S]*?<\/a>/g)].map(match => match[0]).join('');
  const script = fs.readFileSync(path.join(root, 'lost-person-ui.js'), 'utf8');
  const server = http.createServer((req, res) => {
    if (req.url === '/lost-person-ui.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(script);
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html><body>${links}${section}
      <script src="/lost-person-ui.js"></script>
      <script>
        window.testState = { enabled: false, ready: false, consented: false, active: false, requests: [], selected: [] };
        window.testSession = { id: 'senior', role: 'senior', authorization: 'Bearer test' };
        window.testUi = createLostPersonUi({
          getSession: () => window.testSession,
          foregroundReady: () => window.testState.ready,
          inspectAndroid: ${android ? `async () => {
            const state = window.testState;
            state.inspections = (state.inspections || 0) + 1;
            if (state.holdInspection) await new Promise(resolve => window.releaseInspection = resolve);
            if (state.inspectionFail) throw new Error('Inspection refusée');
            return state.permissions || { precise: false, approximate: false, background: false, locationEnabled: false, notificationsEnabled: false };
          }` : 'null'},
          capturePosition: async () => {
            window.testState.captures = (window.testState.captures || 0) + 1;
            if (window.testState.holdCapture) await new Promise(resolve => window.releaseCapture = resolve);
            if (window.testState.captureFail) throw new Error('GPS indisponible');
            return { latitude: 48, longitude: 2, accuracy: 18, timestamp: 1700000000000 };
          },
          request: async (url, options = {}) => {
            const state = window.testState;
            state.requests.push({ url, options });
            if (url.split('?')[0].endsWith('/status')) {
              if (state.failStatus) throw new Error('Réseau indisponible');
              if (state.holdStatus) await new Promise((resolve, reject) => {
                state.releaseStatus = resolve;
                options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
              });
              return { enabled: state.enabled, mode: 'web', consentVersion: '2026-12-26-web-v1', active: state.active, event: state.active ? { id: 'event', senior_user_id: 'senior' } : null };
            }
            if (url.endsWith('/consent') && !options.method) return { consented: state.consented };
            if (url.endsWith('/consent')) { state.consented = options.body.consented; return {}; }
            if (url.endsWith('/recipients') && !options.method) return { recipients: [{ id: 'aidant', name: 'Aidant', authorized: state.selected.includes('aidant') }] };
            if (url.endsWith('/recipients')) { state.selected = options.body.recipientIds; return {}; }
            if (url.endsWith('/senior-links')) return { links: [{ senior_user_id: 'senior', senior_name: 'Personne', suspended_at: null }] };
            if (url.endsWith('/establishment/residents')) return { residents: [{ id: 'senior', name: 'Personne' }] };
            if (url.endsWith('/events')) { state.active = true; return { eventId: 'event' }; }
            if (url.endsWith('/requests')) { state.remoteTarget = options.body.seniorUserId; state.active = true; return { eventId: 'event' }; }
            if (url.endsWith('/positions')) { state.sentPosition = options.body; return {}; }
            if (url.endsWith('/position')) return { position: state.sentPosition || null };
            if (url.endsWith('/close')) { state.active = false; state.sentPosition = null; state.failStatus = !!state.failAfterClose; return {}; }
            throw new Error('Unexpected request: ' + url);
          }
        });
        window.testUi.setSession(window.testSession);
      </script></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

test('location controls require foreground readiness, explicit sharing and the actual GPS capture time', {
  skip: !browserPath, timeout: 60000
}, async () => {
  const server = await createFixture();
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}`, "window.testState && document.readyState === 'complete'");
    await page.wait("window.testState.requests.length > 0");
    assert.equal(await page.evaluate("document.getElementById('lost-person-settings').hidden"), true);
    await page.evaluate("window.testUi.setSession(null); window.testState.enabled = true; window.testUi.setSession(window.testSession)");
    await page.wait("!document.getElementById('lost-person-settings').hidden");
    assert.equal(await page.evaluate("document.querySelector('[data-location-role=\"senior\"]').hidden"), false);
    assert.equal(await page.evaluate("document.getElementById('lost-person-android-settings').hidden"), true);
    assert.equal(await page.evaluate("document.querySelector('[data-location-role=\"aidant\"]').hidden"), true);
    await page.evaluate("document.querySelector('#lost-person-settings details').open = true; document.getElementById('lost-person-consent-confirm').click()");
    assert.equal(await page.evaluate("document.getElementById('lost-person-enable').disabled"), true);
    await page.evaluate("window.testState.ready = true; document.getElementById('lost-person-consent-confirm').dispatchEvent(new Event('change'))");
    await page.wait("!document.getElementById('lost-person-enable').disabled");
    await page.click('#lost-person-enable');
    await page.wait("window.testState.consented && !document.getElementById('lost-person-recipient-fieldset').disabled");
    await page.click('#lost-person-recipient-list input');
    await page.click('#lost-person-save-recipients');
    await page.wait("window.testState.selected.includes('aidant')");
    assert.equal(await page.evaluate('window.testState.captures || 0'), 0);
    await page.evaluate('window.testState.captureFail = true');
    await page.click('#lost-person-senior-start');
    await page.wait("document.getElementById('lost-person-status').textContent.includes('Recherche ouverte, mais position non envoyée')");
    assert.equal(await page.evaluate('window.testState.active'), true);
    await page.evaluate('window.testState.captureFail = false');
    await page.click('#lost-person-update-location');
    await page.wait("!!window.testState.sentPosition");
    const sent = await page.evaluate('window.testState.sentPosition');
    assert.deepEqual(sent, {
      latitude: 48, longitude: 2, accuracyMeters: 18,
      capturedAt: '2023-11-14T22:13:20.000Z', source: 'device'
    });

    await page.wait("document.getElementById('lost-person-position').textContent.includes('18 m')");
    assert.match(await page.evaluate("document.getElementById('lost-person-position').textContent"),
      /^Dernière position connue :/);
    assert.match(await page.evaluate("document.getElementById('lost-person-position').textContent"), /Position ancienne/);
    const writes = await page.evaluate("window.testState.requests.filter(request => request.url.endsWith('/positions')).length");
    await page.evaluate("window.testState.holdCapture = true");
    await page.click('#lost-person-update-location');
    await page.wait('!!window.releaseCapture');
    await page.evaluate("Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); window.releaseCapture(); window.testState.holdCapture = false");
    await page.wait("document.getElementById('lost-person-status').textContent.includes('aucune nouvelle position')");
    assert.equal(await page.evaluate("window.testState.requests.filter(request => request.url.endsWith('/positions')).length"), writes);
    await page.evaluate('window.testState.captureFail = true');
    await page.click('#lost-person-update-location');
    await page.wait("document.getElementById('lost-person-status').textContent.includes('GPS indisponible')");
    assert.equal(await page.evaluate('window.testState.active'), true);
    await page.click('#lost-person-close');
    await page.wait("window.testState.active === false && window.testState.sentPosition === null");
    await page.wait("!document.getElementById('lost-person-disable').disabled");
    await page.evaluate('window.testState.ready = false');
    await page.click('#lost-person-disable');
    await page.wait('window.testState.consented === false');
    await page.evaluate("window.testSession = { id: 'aidant', role: 'aidant', authorization: 'Bearer aidant' }; window.testUi.setSession(window.testSession)");
    await page.wait("document.querySelectorAll('#lost-person-target option').length === 2");
    assert.equal(await page.evaluate("document.querySelector('[data-location-role=\"senior\"]').hidden"), true);
    assert.equal(await page.evaluate("document.querySelector('[data-location-role=\"aidant\"]').hidden"), false);
    await page.evaluate("document.getElementById('lost-person-target').value = 'senior'; document.getElementById('lost-person-target').dispatchEvent(new Event('change'))");
    await page.wait("!document.getElementById('lost-person-request').disabled");
    await page.click('#lost-person-request');
    await page.wait("window.testState.remoteTarget === 'senior' && window.testState.active");
    await page.wait("document.getElementById('lost-person-position').textContent.includes('Aucune position disponible')");
    const captures = await page.evaluate('window.testState.captures');
    await page.click('#lost-person-refresh');
    assert.equal(await page.evaluate('window.testState.captures'), captures);
    assert.equal(await page.evaluate("window.testState.requests.some(request => request.url === '/api/lost-person/status?seniorUserId=senior')"), true);
    await page.evaluate("document.getElementById('lost-person-target').value = ''; document.getElementById('lost-person-target').dispatchEvent(new Event('change'))");
    await page.wait("document.getElementById('lost-person-status').textContent.includes('Choisissez une personne à rechercher')");
    assert.equal(await page.evaluate("document.getElementById('lost-person-target').value"), '');
    assert.equal(await page.evaluate("document.getElementById('lost-person-map').hidden"), true);
    await page.evaluate("window.testSession = { id: 'director', role: 'establishment', authorization: 'Bearer director' }; window.testUi.setSession(window.testSession)");
    await page.wait("document.getElementById('lost-person-status').textContent.includes('Recherche en cours')");
    assert.equal(await page.evaluate("document.querySelector('[data-location-role=\"establishment\"]').hidden"), false);
    assert.equal(await page.evaluate("document.querySelector('[data-location-role=\"aidant\"]').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('lost-person-target').value"), 'senior');
    assert.equal(await page.evaluate("window.testState.requests.some(request => request.url === '/api/establishment/residents')"), true);
    await page.click('#lost-person-refresh');
    assert.equal(await page.evaluate('window.testState.captures'), captures);
    const beforeLogout = await page.evaluate("window.testState.requests.filter(request => request.url.endsWith('/positions')).length");
    await page.evaluate("window.testState.consented = true; window.testState.ready = true; window.testState.captureFail = false; window.testSession = { id: 'senior', role: 'senior', authorization: 'Bearer new-session' }; window.testUi.setSession(window.testSession)");
    await page.wait("!document.getElementById('lost-person-update-location').disabled && !document.getElementById('lost-person-update-location').hidden");
    await page.evaluate("window.releaseCapture = null; window.testState.holdCapture = true");
    await page.click('#lost-person-update-location');
    await page.wait('!!window.releaseCapture');
    await page.evaluate('window.testSession = null; window.testUi.setSession(null)');
    await page.evaluate('window.releaseCapture(); window.testState.holdCapture = false');
    await page.wait("!window.testSession && document.getElementById('lost-person-settings').hidden");
    assert.equal(await page.evaluate("window.testState.requests.filter(request => request.url.endsWith('/positions')).length"), beforeLogout);
    assert.equal(await page.evaluate("document.getElementById('lost-person-settings').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('lost-person-position').textContent"), '');
    assert.equal(await page.evaluate("Array.from(document.querySelectorAll('.real-location-link')).every(link => link.hidden)"), true);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('Android inspection reads only after a click and discards stale, incomplete or failed results', {
  skip: !browserPath, timeout: 60000
}, async () => {
  const server = await createFixture({ android: true });
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}`, "window.testState && document.readyState === 'complete'");
    await page.evaluate("window.testState.enabled = true; window.testUi.setSession(null); window.testUi.setSession(window.testSession)");
    await page.wait("!document.getElementById('lost-person-android-settings').hidden");
    await page.evaluate("document.querySelector('#lost-person-settings details').open = true");
    assert.equal(await page.evaluate('window.testState.inspections || 0'), 0);
    await page.click('#lost-person-android-check');
    await page.wait("document.getElementById('lost-person-android-status').textContent.includes('Notifications Android : désactivées.')");
    assert.match(await page.evaluate("document.getElementById('lost-person-android-status').textContent"), /Localisation : non autorisée/);
    await page.evaluate("window.testState.permissions = { precise: false, approximate: true, background: true, locationEnabled: true, notificationsEnabled: true }");
    await page.click('#lost-person-android-check');
    await page.wait("document.getElementById('lost-person-android-status').textContent.includes('Localisation : approximative.')");
    assert.match(await page.evaluate("document.getElementById('lost-person-android-settings').textContent"), /Le déclenchement à distance reste indisponible/);
    await page.evaluate("window.testState.permissions = { precise: true, approximate: true, background: true, locationEnabled: true, notificationsEnabled: true }");
    await page.click('#lost-person-android-check');
    await page.wait("document.getElementById('lost-person-android-status').textContent.includes('Localisation : précise.')");
    await page.evaluate("window.testState.permissions = { precise: true }");
    await page.click('#lost-person-android-check');
    await page.wait("document.getElementById('lost-person-android-status').textContent.includes('La réponse Android est incomplète')");
    await page.evaluate("window.testState.inspectionFail = true");
    await page.click('#lost-person-android-check');
    await page.wait("document.getElementById('lost-person-android-status').textContent.includes('Inspection refusée')");
    assert.equal(await page.evaluate("document.getElementById('lost-person-android-check').disabled"), false);
    await page.evaluate(`window.testState.inspectionFail = false; window.testState.holdInspection = true;
      window.nativeInspectionTimeout = window.setTimeout;
      window.setTimeout = (callback, delay, ...args) => window.nativeInspectionTimeout(callback, delay === 15000 ? 20 : delay, ...args)`);
    await page.click('#lost-person-android-check');
    await page.wait("document.getElementById('lost-person-android-status').textContent.includes('a dépassé le délai')");
    assert.equal(await page.evaluate("document.getElementById('lost-person-android-check').disabled"), false);
    await page.evaluate("window.setTimeout = window.nativeInspectionTimeout; window.releaseInspection(); window.releaseInspection = null");
    await page.evaluate("window.testState.inspectionFail = false; window.testState.holdInspection = true");
    await page.click('#lost-person-android-check');
    await page.wait('!!window.releaseInspection');
    await page.evaluate("Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); window.releaseInspection(); window.testState.holdInspection = false");
    await page.wait("!document.getElementById('lost-person-android-check').disabled");
    assert.equal(await page.evaluate("document.getElementById('lost-person-android-status').textContent"), '');
    await page.evaluate("window.testState.holdInspection = true; window.releaseInspection = null");
    await page.click('#lost-person-android-check');
    await page.wait('!!window.releaseInspection');
    await page.evaluate("window.testSession = { id: 'aidant', role: 'aidant', authorization: 'Bearer aidant' }; window.testUi.setSession(window.testSession); window.releaseInspection()");
    await page.wait("document.querySelectorAll('#lost-person-target option').length === 2");
    assert.equal(await page.evaluate("document.getElementById('lost-person-android-settings').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('lost-person-android-status').textContent"), '');
    assert.equal(await page.evaluate('window.testState.captures || 0'), 0);
    assert.equal(await page.evaluate("window.testState.requests.filter(request => request.options.method).length"), 0);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('visible searches refresh without GPS, retain drafts and clear maps after confirmed closure', {
  skip: !browserPath, timeout: 60000
}, async () => {
  const server = await createFixture();
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}`, "window.testState && document.readyState === 'complete'");
    await page.evaluate(`(() => {
      const nativeTimeout = window.setTimeout;
      const nativeClear = window.clearTimeout;
      let id = -1;
      window.testTimers = new Map();
      window.setTimeout = (callback, delay, ...args) => {
        if (![1000, 15000, 30000].includes(delay)) return nativeTimeout(callback, delay, ...args);
        const key = id--;
        window.testTimers.set(key, { callback, delay, args });
        return key;
      };
      window.clearTimeout = key => {
        if (key < 0) window.testTimers.delete(key);
        else nativeClear(key);
      };
      window.fireTimer = delay => {
        const entry = [...window.testTimers].find(([, timer]) => timer.delay === delay);
        if (!entry) throw new Error('Missing timer: ' + delay);
        window.testTimers.delete(entry[0]);
        return entry[1].callback(...entry[1].args);
      };
      window.testClock = 1700000000000;
      Date.now = () => window.testClock;
      window.testUi.setSession(null);
      Object.assign(window.testState, {
        enabled: true, ready: true, consented: true, active: true,
        sentPosition: { latitude: 48, longitude: 2, accuracyMeters: 18, capturedAt: new Date(window.testClock - 119000).toISOString() }
      });
      window.testUi.setSession(window.testSession);
    })()`);
    await page.wait("document.getElementById('lost-person-position').textContent.includes('18 m')");
    await page.evaluate("document.querySelector('#lost-person-settings details').open = true");
    assert.doesNotMatch(await page.text('#lost-person-position'), /Position ancienne/);
    assert.equal(await page.evaluate("document.getElementById('lost-person-map').hidden"), false);
    assert.match(await page.evaluate("document.getElementById('lost-person-map').href"), /^https:\/\/www\.openstreetmap\.org\/\?mlat=48&mlon=2#/);
    await page.evaluate("window.confirm = message => { window.mapConfirmation = message; return false; }");
    await page.click('#lost-person-map');
    assert.match(await page.evaluate('window.mapConfirmation'), /service externe/);
    await page.evaluate("window.testClock += 1000; window.fireTimer(1000)");
    await page.wait("document.getElementById('lost-person-position').textContent.includes('Position ancienne')");
    await page.wait("[...window.testTimers.values()].some(timer => timer.delay === 30000)");
    await page.click('#lost-person-recipient-list input');
    await page.click('#lost-person-refresh');
    await page.wait("!document.getElementById('lost-person-refresh').disabled");
    assert.equal(await page.evaluate("document.querySelector('#lost-person-recipient-list input').checked"), true);
    assert.equal(await page.evaluate('window.testState.selected.length'), 0);
    assert.match(await page.text('#lost-person-recipient-status'), /enregistrez/);
    const before = await page.evaluate('window.testState.requests.length');
    await page.evaluate("window.fireTimer(30000)");
    await page.wait(`window.testState.requests.length > ${before}`);
    assert.equal(await page.evaluate('window.testState.captures || 0'), 0);
    assert.equal(await page.evaluate("document.querySelector('#lost-person-recipient-list input').checked"), true);
    await page.wait("[...window.testTimers.values()].some(timer => timer.delay === 30000)");
    await page.evaluate("document.querySelector('#lost-person-settings details').open = false");
    await page.wait("![...window.testTimers.values()].some(timer => timer.delay === 30000)");
    await page.evaluate("document.querySelector('#lost-person-settings details').open = true");
    await page.evaluate("window.testState.holdStatus = true");
    await page.click('#lost-person-refresh');
    await page.wait('!!window.testState.releaseStatus');
    await page.evaluate("window.fireTimer(15000)");
    await page.wait("document.getElementById('lost-person-status').textContent.includes('dépassé le délai')");
    assert.equal(await page.evaluate("document.getElementById('lost-person-map').hidden"), true);
    assert.equal(await page.text('#lost-person-position'), '');
    await page.evaluate("window.testState.holdStatus = false; window.confirm = () => true");
    await page.click('#lost-person-refresh');
    await page.wait("!document.getElementById('lost-person-map').hidden");
    await page.evaluate('window.testState.failAfterClose = true');
    await page.click('#lost-person-close');
    await page.wait("document.getElementById('lost-person-status').textContent.includes('Réseau indisponible')");
    assert.equal(await page.evaluate('window.testState.active'), false);
    assert.equal(await page.evaluate("document.getElementById('lost-person-map').hidden"), true);
    assert.equal(await page.text('#lost-person-position'), '');
    const app = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
    const styles = app.slice(app.indexOf('<style>') + '<style>'.length, app.indexOf('</style>'));
    await page.evaluate(`(() => {
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(styles)};
      document.head.appendChild(style);
      const main = document.createElement('main');
      main.id = 'screen-settings';
      main.className = 'screen-container active';
      document.body.appendChild(main);
      document.querySelectorAll('.real-location-link, #lost-person-settings').forEach(element => main.appendChild(element));
    })()`);
    for (const mode of ['senior-mode', 'soft-workspace', 'high-contrast']) {
      await page.evaluate(`document.body.className = ${JSON.stringify(mode)}`);
      for (const width of [320, 1024]) {
        await page.viewport(width, 800);
        assert.equal(await page.evaluate(`(() => {
          const main = document.getElementById('screen-settings');
          return main.scrollWidth <= main.clientWidth &&
            Array.from(main.querySelectorAll('button')).filter(button => button.getClientRects().length)
              .every(button => button.getBoundingClientRect().height >= 48);
        })()`), true, `${mode}, ${width}px`);
      }
    }
    await page.evaluate('window.testSession = null; window.testUi.setSession(null)');
    assert.equal(await page.evaluate('window.testTimers.size'), 0);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
