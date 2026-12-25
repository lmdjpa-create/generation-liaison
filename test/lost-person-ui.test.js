const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('location controls require device readiness and use the actual GPS capture time', {
  skip: !browserPath, timeout: 60000
}, async () => {
  const root = path.join(__dirname, '..');
  const app = fs.readFileSync(path.join(root, 'app-mobile.html'), 'utf8');
  const section = app.match(/<section class="form-card" id="lost-person-settings" hidden>[\s\S]*?<\/section>/)?.[0];
  assert.ok(section);
  const script = fs.readFileSync(path.join(root, 'lost-person-ui.js'), 'utf8');
  const server = http.createServer((req, res) => {
    if (req.url === '/lost-person-ui.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(script);
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html><body>${section}
      <script src="/lost-person-ui.js"></script>
      <script>
        window.testState = { enabled: false, ready: false, consented: false, active: false, requests: [], selected: [] };
        window.testSession = { id: 'senior', role: 'senior', authorization: 'Bearer test' };
        window.testUi = createLostPersonUi({
          getSession: () => window.testSession,
          backgroundReady: () => window.testState.ready,
          capturePosition: async () => {
            if (window.testState.captureFail) throw new Error('GPS indisponible');
            return { latitude: 48, longitude: 2, accuracy: 18, timestamp: 1700000000000 };
          },
          request: async (url, options = {}) => {
            const state = window.testState;
            state.requests.push({ url, options });
            if (url.endsWith('/status')) return { enabled: state.enabled, active: state.active, event: state.active ? { id: 'event', senior_user_id: 'senior' } : null };
            if (url.endsWith('/consent') && !options.method) return { consented: state.consented };
            if (url.endsWith('/consent')) { state.consented = options.body.consented; return {}; }
            if (url.endsWith('/recipients') && !options.method) return { recipients: [{ id: 'aidant', name: 'Aidant', authorized: state.selected.includes('aidant') }] };
            if (url.endsWith('/recipients')) { state.selected = options.body.recipientIds; return {}; }
            if (url.endsWith('/senior-links')) return { links: [{ senior_user_id: 'senior', senior_name: 'Personne', suspended_at: null }] };
            if (url.endsWith('/events')) { state.active = true; return { eventId: 'event' }; }
            if (url.endsWith('/requests')) { state.remoteTarget = options.body.seniorUserId; state.active = true; return { eventId: 'event' }; }
            if (url.endsWith('/positions')) { state.sentPosition = options.body; return {}; }
            if (url.endsWith('/position')) return { position: state.sentPosition || null };
            if (url.endsWith('/close')) { state.active = false; state.sentPosition = null; return {}; }
            throw new Error('Unexpected request: ' + url);
          }
        });
        window.testUi.setSession(window.testSession);
      </script></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}`, "window.testState && document.readyState === 'complete'");
    await page.wait("window.testState.requests.length > 0");
    assert.equal(await page.evaluate("document.getElementById('lost-person-settings').hidden"), true);
    await page.evaluate("window.testUi.setSession(null); window.testState.enabled = true; window.testUi.setSession(window.testSession)");
    await page.wait("!document.getElementById('lost-person-settings').hidden");
    await page.evaluate("document.querySelector('#lost-person-settings details').open = true; document.getElementById('lost-person-consent-confirm').click()");
    assert.equal(await page.evaluate("document.getElementById('lost-person-enable').disabled"), true);
    await page.evaluate("window.testState.ready = true; document.getElementById('lost-person-consent-confirm').dispatchEvent(new Event('change'))");
    await page.wait("!document.getElementById('lost-person-enable').disabled");
    await page.click('#lost-person-enable');
    await page.wait("window.testState.consented && !document.getElementById('lost-person-recipient-fieldset').disabled");
    await page.click('#lost-person-recipient-list input');
    await page.click('#lost-person-save-recipients');
    await page.wait("window.testState.selected.includes('aidant')");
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
    await page.evaluate("document.getElementById('lost-person-target').value = 'senior'; document.getElementById('lost-person-target').dispatchEvent(new Event('change'))");
    await page.click('#lost-person-request');
    await page.wait("window.testState.remoteTarget === 'senior' && window.testState.active");
    await page.wait("document.getElementById('lost-person-position').textContent.includes('Aucune position disponible')");
    await page.evaluate('window.testSession = null; window.testUi.setSession(null)');
    assert.equal(await page.evaluate("document.getElementById('lost-person-settings').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('lost-person-position').textContent"), '');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
