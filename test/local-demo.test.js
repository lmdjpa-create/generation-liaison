'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { isLocalDemoEnvironment } = require('../local-demo');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('fictional health preview uses rounded cards and bordered controls without overflow', { skip: !browserPath }, async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'demo-locale.html'), 'utf8');
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const section = source.slice(source.indexOf('<section id="health-preview"'), source.indexOf('<section id="location-preview"'));
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body><main>${section}</main></body></html>`)}`, "document.readyState === 'complete'");
    await page.evaluate("document.getElementById('health-preview').hidden = false");
    await page.evaluate(`document.querySelectorAll('#health-preview .health-grid ul').forEach(list => {
      const item = document.createElement('li');
      item.innerHTML = '<strong>Exemple</strong><details><summary>Voir les détails</summary><p>Contenu de démonstration</p></details><button type="button">Modifier</button><button type="button">Supprimer</button>';
      list.append(item);
    })`);
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      assert.equal(await page.evaluate(`(() => {
        const preview = document.getElementById('health-preview');
        const cards = preview.querySelectorAll('h1, .health-identity p, article, form, button, a');
        return preview.firstElementChild.id === 'health-preview-title' && Array.from(cards).every(card => {
          const style = getComputedStyle(card);
          return style.borderTopWidth === '2px' && parseFloat(style.borderTopLeftRadius) >= 12;
        }) && document.documentElement.scrollWidth <= innerWidth;
      })()`), true);
      assert.equal(await page.evaluate("getComputedStyle(document.getElementById('health-preview-title')).textAlign"), 'center');
      assert.equal(await page.evaluate(`(() => {
        const identity = document.getElementById('health-identity');
        const cards = Array.from(identity.querySelectorAll('p'), card => card.getBoundingClientRect());
        return identity.querySelector('strong').textContent === 'Alex Exemple' &&
          Boolean(document.getElementById('health-user-name')) &&
          (innerWidth <= 600 ? cards[1].top >= cards[0].bottom : Math.abs(cards[1].top - cards[0].top) < 1);
      })()`), true);
      assert.match(await page.text('#health-preview'), /Démonstration fictive uniquement/);
      assert.doesNotMatch(await page.evaluate("Array.from(document.querySelectorAll('#health-preview h1, #health-preview h2, #health-preview h3, #health-preview button, #health-preview label, #health-preview option'), element => element.textContent).join(' ')"), /ficti/i);
      assert.equal(await page.evaluate("document.querySelectorAll('#health-preview input[type=file]').length"), 0);
      assert.equal(await page.evaluate(`(() => {
        const cards = Array.from(document.querySelectorAll('#health-preview .health-grid article'));
        const rectangles = cards.map(card => card.getBoundingClientRect());
        const expectedColumns = innerWidth <= 600 ? 1 : 2;
        const columns = rectangles.filter(rectangle => Math.abs(rectangle.top - rectangles[0].top) < 1).length;
        return columns === expectedColumns && cards.every(card => {
          const [edit, remove] = Array.from(card.querySelectorAll('li button'), button => button.getBoundingClientRect());
          return Math.abs(edit.top - remove.top) < 1 && remove.left >= edit.right;
        });
      })()`), true);
    }
  } finally {
    await browser.close();
  }
});

async function showLostDemoLink(page) {
  if (!await page.evaluate("document.getElementById('emergency-call-details').open")) {
    await page.click('#senior-sos-shortcut');
  }
  if (!await page.evaluate("document.getElementById('senior-lost-guidance').open")) {
    await page.click('#senior-lost-guidance summary');
  }
}

test('local demo marker is limited to the explicit isolated test configuration', () => {
  const env = { NODE_ENV: 'test', HDS_TEST_SYNTHETIC_DATA: 'true', DATABASE_URL: 'postgres://test:test@db/lia_test' };
  assert.equal(isLocalDemoEnvironment(env), true);
  for (const change of [
    { NODE_ENV: 'production' }, { HDS_TEST_SYNTHETIC_DATA: 'false' },
    { DATABASE_URL: 'postgres://test:test@remote.example/lia_test' },
    { DATABASE_URL: 'postgres://test:test@db/production' },
    { DATABASE_URL: 'https://db/lia_test' }, { DATABASE_URL: '' }
  ]) assert.equal(isLocalDemoEnvironment({ ...env, ...change }), false);
});

test('every local demo account has a required fictional address', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 30000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    const addresses = await page.evaluate('Object.values(accounts).map(account => account.address)');
    assert.equal(addresses.length, 8);
    assert.ok(addresses.every(address => address === '12 allée du Nuage, 00000 Ville Imaginaire'));
    await page.evaluate("accounts.senior.address = ''");
    await page.click('[data-role="senior"]');
    await page.wait("document.getElementById('status').textContent.includes('adresse fictive est nécessaire')");
    assert.equal(await page.evaluate('location.pathname'), '/demo-locale.html');
  } finally {
    await browser.close();
  }
});

test('fictional location scenario is limited to demo caregivers and directors without GPS', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 120000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await page.click('#open-location-preview');
    await page.wait("document.getElementById('status').textContent.includes('Connectez-vous')");
    assert.equal(await page.evaluate("document.getElementById('location-preview').hidden"), true);
    for (const [role, screen, userRole] of [['aidant', 'aidant', 'aidant'], ['guardian', 'aidant', 'aidant'], ['establishment', 'establishment', 'establishment']]) {
      await page.click(`[data-role="${role}"]`);
      await page.wait(`location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined' && connectedUser?.role === '${userRole}'`);
      await page.wait(`document.querySelector('#screen-${screen} .local-location-demo-link:not([hidden])')?.getClientRects().length > 0`);
      await page.click(`#screen-${screen} .local-location-demo-link`);
      await page.wait("location.pathname === '/demo-locale.html' && !document.getElementById('location-preview').hidden");
      assert.match(await page.text('#location-preview'), /Aucun GPS, suivi, carte réelle/);
      await page.evaluate(`window.locationRequests = [];
        window.originalLocationFetch = window.fetch;
        window.fetch = (...args) => { window.locationRequests.push(args[0]); return window.originalLocationFetch(...args); };
        Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
          getCurrentPosition() { throw new Error('GPS should not be used'); },
          watchPosition() { throw new Error('GPS should not be used'); }
        } });`);
      for (const width of [320, 1024]) {
        await page.viewport(width, 800);
        assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
      }
      assert.equal(await page.evaluate("document.getElementById('location-simulate').hidden"), true);
      assert.equal(await page.evaluate("document.getElementById('location-map').hidden"), true);
      assert.equal(await page.evaluate("document.getElementById('location-alert-indicator').hidden"), true);
      await page.click('#location-start-search');
      await page.wait("document.getElementById('location-search-state').textContent.includes('recherche simulée')");
      assert.equal(await page.evaluate("document.getElementById('location-alert-indicator').hidden"), false);
      assert.match(await page.text('#location-search-state'), /Alerte fictive en cours/);
      await page.click('#location-simulate');
      await page.wait("document.getElementById('location-result').textContent.includes('parc de l’Exemple')");
      assert.equal(await page.evaluate("document.getElementById('location-map').hidden"), false);
      await page.click('#location-unavailable');
      await page.wait("document.getElementById('location-result').textContent.includes('indisponible')");
      assert.equal(await page.evaluate("document.getElementById('location-map').hidden"), true);
      await page.click('#location-reset');
      await page.wait("document.getElementById('location-result').textContent.includes('Aucune position')");
      await page.click('#location-stop');
      await page.wait("document.getElementById('location-search-state').textContent.includes('Aucune recherche')");
      assert.match(await page.text('#location-search-state'), /Recherche fictive terminée ; aucune intervention réelle confirmée/);
      assert.equal(await page.evaluate("document.getElementById('location-alert-indicator').hidden"), true);
      assert.equal(await page.evaluate("document.getElementById('location-simulate').hidden"), true);
      await page.click('#location-start-search');
      await page.wait("document.getElementById('location-search-state').textContent.includes('recherche simulée')");
      await page.click('#location-simulate');
      await page.wait("document.getElementById('location-result').textContent.includes('parc de l’Exemple')");
      assert.equal(await page.evaluate("window.locationRequests.every(url => ['/api/local-demo', '/api/auth/me'].includes(url))"), true);
      assert.deepEqual(await page.evaluate('window.locationRequests'), Array(7).fill(['/api/local-demo', '/api/auth/me']).flat());
      if (role === 'aidant') {
        await page.evaluate(`window.locationAuthFetch = window.fetch;
          window.fetch = (...args) => args[0] === '/api/auth/me'
            ? new Promise(resolve => setTimeout(resolve, 600)).then(() => window.locationAuthFetch(...args))
            : window.locationAuthFetch(...args)`);
        await page.click('#location-simulate');
        await page.wait("document.getElementById('location-simulate').disabled");
        await page.evaluate("localStorage.setItem('generation-liaison-mobile-session', 'different-session')");
        await page.wait("document.getElementById('location-preview').hidden && document.getElementById('status').textContent.includes('changé')");
      } else {
        await page.evaluate("localStorage.removeItem('generation-liaison-mobile-session')");
        await page.click('#location-simulate');
        await page.wait("document.getElementById('location-preview').hidden && document.getElementById('status').textContent.includes('Connectez-vous')");
      }
      assert.equal(await page.text('#location-result'), 'Aucune position fictive simulée.');
    }
    for (const role of ['senior', 'pro', 'staff']) {
      await page.click(`[data-role="${role}"]`);
      await page.wait(`location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined' && connectedUser?.role === '${role}'`);
      assert.equal(await page.evaluate(`document.querySelector('#screen-${role} .local-location-demo-link')`), null);
      await page.evaluate("location.assign('/demo-locale.html#retrouver-personne')");
      await page.wait("location.pathname === '/demo-locale.html' && document.getElementById('status').textContent.includes('réservée')");
      assert.equal(await page.evaluate("document.getElementById('location-preview').hidden"), true);
    }
  } finally {
    await browser.close();
  }
});

test('closing health demo during verification ignores the late result', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 60000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await page.click('[data-role="aidant"]');
    await page.wait("location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined'");
    await page.evaluate(`window.originalHealthFetch = window.fetch;
      window.fetch = (...args) => args[0] === '/api/auth/me'
        ? new Promise(resolve => setTimeout(resolve, 700)).then(() => window.originalHealthFetch(...args))
        : window.originalHealthFetch(...args)`);
    await page.evaluate("location.assign('/demo-locale.html#carnet-sante')");
    await page.wait("location.pathname === '/demo-locale.html'");
    await page.wait("document.getElementById('demo-chooser').hidden");
    await page.evaluate("history.replaceState(null, '', '/demo-locale.html'); window.dispatchEvent(new HashChangeEvent('hashchange'))");
    await page.wait("document.getElementById('health-preview').hidden");
    await new Promise(resolve => setTimeout(resolve, 900));
    assert.equal(await page.evaluate("document.getElementById('health-preview').hidden"), true);
  } finally {
    await browser.close();
  }
});

test('closing location demo during verification ignores the late result', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 60000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await page.click('[data-role="aidant"]');
    await page.wait("location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined'");
    await page.evaluate(`window.originalLocationFetch = window.fetch;
      window.fetch = (...args) => args[0] === '/api/auth/me'
        ? new Promise(resolve => setTimeout(resolve, 700)).then(() => window.originalLocationFetch(...args))
        : window.originalLocationFetch(...args)`);
    await page.evaluate("location.assign('/demo-locale.html#retrouver-personne')");
    await page.wait("location.pathname === '/demo-locale.html'");
    await page.wait("document.getElementById('demo-chooser').hidden");
    await page.evaluate("history.replaceState(null, '', '/demo-locale.html'); window.dispatchEvent(new HashChangeEvent('hashchange'))");
    await page.wait("document.getElementById('location-preview').hidden");
    await new Promise(resolve => setTimeout(resolve, 900));
    assert.equal(await page.evaluate("document.getElementById('location-preview').hidden"), true);
  } finally {
    await browser.close();
  }
});

test('location demo hash navigation opens and closes without reloading', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 60000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await page.click('[data-role="aidant"]');
    await page.wait("location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined'");
    await page.evaluate("location.assign('/demo-locale.html#retrouver-personne')");
    await page.wait("location.pathname === '/demo-locale.html' && !document.getElementById('location-preview').hidden");
    await page.evaluate("history.replaceState(null, '', '/demo-locale.html')");
    await page.evaluate("window.dispatchEvent(new HashChangeEvent('hashchange'))");
    await page.wait("document.getElementById('location-preview').hidden");
    assert.equal(await page.evaluate("document.activeElement.id"), 'open-location-preview');
    await page.evaluate("location.hash = '#retrouver-personne'");
    await page.wait("!document.getElementById('location-preview').hidden");
  } finally {
    await browser.close();
  }
});

test('location demo links require a verified demo session and an eligible account', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 60000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await page.click('[data-role="aidant"]');
    await page.wait("location.pathname === '/app-mobile.html' && document.querySelector('#screen-aidant .local-location-demo-link:not([hidden])')?.getClientRects().length > 0");
    const isHidden = () => page.evaluate("document.querySelector('#screen-aidant .local-location-demo-link').hidden");
    await page.evaluate(`window.savedDemoVerification = window.localDemoVerification;
      window.localDemoVerification = Promise.resolve(false);
      initialiserLocalisationFictive(connectedUser)`);
    assert.equal(await isHidden(), true);
    await page.evaluate('window.localDemoVerification = window.savedDemoVerification');
    await page.evaluate(`window.localDemoVerification = new Promise(resolve => { window.resolveDemoCheck = resolve; });
      window.pendingDemoCheck = initialiserLocalisationFictive(connectedUser);
      void 0`);
    await page.evaluate(`(async () => {
      await initialiserLocalisationFictive({ ...connectedUser, isActive: false });
      window.resolveDemoCheck(true);
      await window.pendingDemoCheck;
      window.localDemoVerification = window.savedDemoVerification;
    })()`);
    assert.equal(await isHidden(), true);
    for (const change of [
      "{ email: 'autre@example.test' }",
      '{ isActive: false }',
      '{ passwordChangeRequired: true }',
      "{ isLegalGuardian: true, guardianVerificationStatus: 'pending' }"
    ]) {
      await page.evaluate(`initialiserLocalisationFictive({ ...connectedUser, ...${change} })`);
      assert.equal(await isHidden(), true);
    }
    await page.evaluate('initialiserLocalisationFictive(connectedUser)');
    assert.equal(await isHidden(), false);
    const otherTab = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await otherTab.click('[data-role="senior"]');
    await page.wait("document.querySelector('#screen-aidant .local-location-demo-link').hidden");
  } finally {
    await browser.close();
  }
});

test('fictional manual search survives unrelated changes and cannot stop a newly arrived request', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 60000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await page.click('[data-role="aidant"]');
    await page.wait("location.pathname === '/app-mobile.html' && document.querySelector('#screen-aidant .local-location-demo-link:not([hidden])')?.getClientRects().length > 0");
    await page.click('#screen-aidant .local-location-demo-link');
    await page.wait("location.pathname === '/demo-locale.html' && !document.getElementById('location-preview').hidden");
    await page.click('#location-start-search');
    await page.wait("!document.getElementById('location-simulate').hidden && !document.getElementById('location-simulate').disabled");
    await page.click('#location-simulate');
    await page.wait("!document.getElementById('location-map').hidden && !document.getElementById('location-stop').disabled");

    const otherTab = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    const id = '11111111-1111-4111-8111-111111111111';
    const choiceKey = `generation-liaison-location-demo-choice-${id}`;
    const alertKey = 'generation-liaison-lost-demo-alert-v1';
    await page.evaluate("window.testLocationChanges = 0; window.addEventListener('storage', () => window.testLocationChanges++)");
    await otherTab.evaluate(`localStorage.setItem('${choiceKey}', 'accepted')`);
    await page.wait("window.testLocationChanges > 0");
    assert.match(await page.text('#location-search-state'), /recherche simulée par un aidant/);
    assert.equal(await page.evaluate("document.getElementById('location-map').hidden"), false);

    await page.evaluate(`window.originalDemoFetch = window.fetch;
      window.fetch = (...args) => args[0] === '/api/auth/me'
        ? new Promise(resolve => setTimeout(resolve, 500)).then(() => window.originalDemoFetch(...args))
        : window.originalDemoFetch(...args)`);
    await page.click('#location-stop');
    await page.wait("document.getElementById('location-stop').disabled");
    await otherTab.evaluate(`localStorage.setItem('${alertKey}', '${id}')`);
    await page.wait("!document.getElementById('location-stop').disabled && document.getElementById('location-search-state').textContent.includes('demande simulée par un compte senior')");
    assert.equal(await page.evaluate(`localStorage.getItem('${alertKey}')`), id);
    const nextId = '22222222-2222-4222-8222-222222222222';
    await otherTab.evaluate(`localStorage.setItem('generation-liaison-location-demo-choice-${nextId}', 'accepted')`);
    await page.click('#location-stop');
    await page.wait("document.getElementById('location-stop').disabled");
    await otherTab.evaluate(`localStorage.setItem('${alertKey}', '${nextId}')`);
    await page.wait("!document.getElementById('location-stop').disabled");
    assert.equal(await page.evaluate(`localStorage.getItem('${alertKey}')`), nextId);
    assert.match(await page.text('#location-search-state'), /demande simulée par un compte senior/);
    await page.click('#location-stop');
    await page.wait("document.getElementById('location-search-state').textContent.includes('Aucune recherche')");
    assert.match(await page.text('#location-search-state'), /Recherche fictive terminée ; aucune intervention réelle confirmée/);
    assert.equal(await page.evaluate(`localStorage.getItem('${alertKey}')`), null);
  } finally {
    await browser.close();
  }
});

test('fictional senior choice stays current across tabs of the same session', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 60000
}, async () => {
  const browser = await launchBrowser();
  try {
    const first = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await first.click('[data-role="senior"]');
    await first.wait("location.pathname === '/app-mobile.html' && document.getElementById('location-demo-intro')?.hidden === false");
    const second = await browser.page('http://127.0.0.1:3081/app-mobile.html', "document.getElementById('location-demo-intro')?.hidden === false");
    await first.click('#location-demo-intro button:first-of-type');
    await second.wait("document.getElementById('settings-location-demo-status').textContent.includes('accepté') && document.getElementById('location-demo-intro').hidden");
    if (await second.evaluate("!document.getElementById('device-permission-intro').hidden")) {
      await second.click('#device-permission-intro button:last-of-type');
    }
    await second.evaluate("switchScreen('settings'); document.querySelector('#settings-location-demo details').open = true");
    await second.click('#settings-location-demo button:last-of-type');
    await first.wait("document.getElementById('settings-location-demo-status').textContent.includes('refusé ou retiré')");
    assert.equal(await first.evaluate("document.getElementById('location-demo-intro').hidden"), true);
    await second.evaluate("localStorage.removeItem(`generation-liaison-location-demo-choice-${connectedUser.id}`)");
    await first.wait("document.getElementById('settings-location-demo-status').textContent.includes('Aucun choix') && !document.getElementById('location-demo-intro').hidden");
    await first.evaluate(`window.originalStorageGet = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === \`generation-liaison-location-demo-choice-\${connectedUser.id}\`) throw new Error('Lecture indisponible');
        return window.originalStorageGet.call(this, key);
      };
      actualiserChoixLocalisationFictive();
      Storage.prototype.getItem = window.originalStorageGet;`);
    assert.match(await first.text('#settings-location-demo-status'), /Lecture du choix fictif impossible/);
    assert.equal(await first.evaluate("document.getElementById('location-demo-intro').hidden"), true);
  } finally {
    await browser.close();
  }
});

test('fictional senior request requires consent and lights caregiver and director indicators on this browser', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 120000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    const key = 'generation-liaison-lost-demo-alert-v1';
    await page.click('[data-role="senior"]');
    await page.wait("location.pathname === '/app-mobile.html' && document.getElementById('location-demo-intro')?.hidden === false");
    await page.click('#location-demo-intro button:last-of-type');
    if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
      await page.click('#device-permission-intro button:last-of-type');
    }
    await page.wait("document.getElementById('senior-lost-demo-link').hidden === false");
    await showLostDemoLink(page);
    await page.click('#senior-lost-demo-link');
    assert.match(await page.text('#senior-lost-demo-status'), /Aucune demande fictive de ce compte/);
    await page.click('#senior-lost-demo-simulate');
    assert.match(await page.text('#senior-lost-demo-status'), /Simulation non lancée/);
    assert.equal(await page.evaluate(`localStorage.getItem('${key}')`), null);
    await page.evaluate("switchScreen('settings'); document.querySelector('#settings-location-demo details').open = true");
    await page.click('#settings-location-demo button:first-of-type');
    await page.evaluate("switchScreen('senior')");
    await page.click('#senior-lost-demo-simulate');
    assert.match(await page.text('#senior-lost-demo-status'), /aucune alerte réelle n’a été envoyée/);
    assert.equal(await page.evaluate(`localStorage.getItem('${key}') === connectedUser.id`), true);
    await page.evaluate('fermerAidePerduFictive()');
    await page.click('#senior-lost-demo-link');
    assert.match(await page.text('#senior-lost-demo-status'), /Votre demande fictive est en cours/);
    const otherTab = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    const seniorId = await page.evaluate('connectedUser.id');
    await otherTab.evaluate(`localStorage.removeItem('${key}')`);
    await page.wait("document.getElementById('senior-lost-demo-status').textContent.includes('Aucune demande fictive de ce compte')");
    await otherTab.evaluate(`localStorage.setItem('${key}', 'état invalide')`);
    await page.wait("document.getElementById('senior-lost-demo-status').textContent.includes('indisponible')");
    await otherTab.evaluate(`localStorage.setItem('${key}', '${seniorId}')`);
    await page.wait("document.getElementById('senior-lost-demo-status').textContent.includes('Votre demande fictive est en cours')");
    const choiceKey = `generation-liaison-location-demo-choice-${seniorId}`;
    await otherTab.evaluate(`localStorage.setItem('${choiceKey}', 'refused')`);
    await page.wait("document.getElementById('senior-lost-demo-status').textContent.includes('Aucune demande fictive de ce compte')");
    await otherTab.evaluate(`localStorage.setItem('${choiceKey}', 'accepted')`);
    await page.wait("document.getElementById('senior-lost-demo-status').textContent.includes('Votre demande fictive est en cours')");
    for (const [role, screen] of [['aidant', 'aidant'], ['guardian', 'aidant'], ['establishment', 'establishment']]) {
      await page.evaluate("location.assign('/demo-locale.html')");
      await page.wait("location.pathname === '/demo-locale.html' && !!document.querySelector('[data-role]')");
      await page.click(`[data-role="${role}"]`);
      await page.wait(`location.pathname === '/app-mobile.html' && document.querySelector('#screen-${screen} .local-location-demo-alert')?.hidden === false`);
      assert.match(await page.text(`#screen-${screen} .local-location-demo-alert`), /Alerte fictive en cours/);
    }
    await page.click('#screen-establishment .local-location-demo-link');
    await page.wait("location.pathname === '/demo-locale.html' && document.getElementById('location-preview')?.hidden === false");
    assert.equal(await page.evaluate("document.getElementById('location-alert-indicator').hidden"), false);
    await page.click('#location-stop');
    await page.wait("document.getElementById('location-alert-indicator').hidden");
    assert.equal(await page.evaluate(`localStorage.getItem('${key}')`), null);
    await page.click('#location-preview-back');
    await page.click('[data-role="senior"]');
    await page.wait("location.pathname === '/app-mobile.html' && document.getElementById('senior-lost-demo-link')?.hidden === false");
    await showLostDemoLink(page);
    await page.click('#senior-lost-demo-link');
    assert.match(await page.text('#senior-lost-demo-status'), /Aucune demande fictive de ce compte/);
    await page.click('#senior-lost-demo-simulate');
    assert.ok(await page.evaluate(`localStorage.getItem('${key}')`));
    await page.evaluate("switchScreen('settings'); document.querySelector('#settings-location-demo details').open = true");
    await page.click('#settings-location-demo button:last-of-type');
    assert.equal(await page.evaluate(`localStorage.getItem('${key}')`), null);
    assert.match(await page.text('#senior-lost-demo-status'), /Aucune demande fictive de ce compte/);
    await page.evaluate("switchScreen('senior')");
    await page.click('#senior-lost-demo-simulate');
    assert.match(await page.text('#senior-lost-demo-status'), /Simulation non lancée/);
    assert.equal(await page.evaluate(`localStorage.getItem('${key}')`), null);
    await otherTab.evaluate("localStorage.setItem('generation-liaison-mobile-session', 'session-fictive-differente')");
    await page.wait("document.getElementById('senior-lost-demo').hidden");
  } finally {
    await browser.close();
  }
});

test('local demo admin sees only the fictional request state on this browser', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 60000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await page.click('[data-role="senior"]');
    await page.wait("location.pathname === '/app-mobile.html' && document.getElementById('location-demo-intro')?.hidden === false");
    await page.click('#location-demo-intro button:first-of-type');
    await page.wait("document.getElementById('senior-lost-demo-link').hidden === false");
    await showLostDemoLink(page);
    await page.click('#senior-lost-demo-link');
    await page.click('#senior-lost-demo-simulate');
    await page.wait("document.getElementById('senior-lost-demo-status').textContent.includes('Demande simulée')");
    const seniorId = await page.evaluate('connectedUser.id');
    await page.evaluate("location.assign('/demo-locale.html')");
    await page.wait("location.pathname === '/demo-locale.html' && !!document.querySelector('[data-role=\"admin\"]')");
    await page.click('[data-role="admin"]');
    await page.wait("location.pathname === '/admin.html' && document.getElementById('admin-local-lost-demo')?.hidden === false");
    assert.equal(await page.evaluate("document.getElementById('admin-local-lost-badge').hidden"), false);
    assert.match(await page.text('#admin-local-lost-badge'), /Demande fictive en cours/);
    assert.match(await page.text('#admin-local-lost-live'), /Demande fictive en cours/);
    assert.equal(await page.evaluate("document.getElementById('admin-local-lost-live').getAttribute('role')"), 'status');
    await page.viewport(320, 800);
    assert.equal(await page.evaluate(`(() => {
      const badge = document.getElementById('admin-local-lost-badge').getBoundingClientRect();
      const button = document.querySelector('[data-target="demo"]').getBoundingClientRect();
      return badge.left >= button.left && badge.right <= button.right;
    })()`), true);
    await page.viewport(1024, 800);
    await page.click('[data-target="demo"]');
    assert.match(await page.text('#admin-local-lost-status'), /Demande fictive en cours/);
    assert.match(await page.text('#admin-local-lost-demo'), /uniquement les demandes fictives observées dans cet onglet/);
    assert.match(await page.text('#admin-local-lost-count'), /observés dans cet onglet : 1/);
    assert.match(await page.text('#admin-local-lost-duration'), /demande fictive en cours/);
    assert.doesNotMatch(await page.text('#admin-local-lost-demo'), /alice|12 allée du Nuage/i);
    await page.evaluate(`window.savedDemoVerification = window.adminLocalDemoVerification;
      window.adminLocalDemoVerification = Promise.resolve(false);
      initialiserEtatAdminFictif({ email: 'admin@example.test', isActive: true, passwordChangeRequired: false })`);
    assert.equal(await page.evaluate("document.getElementById('admin-local-lost-demo').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('admin-local-lost-badge').hidden"), true);
    await page.evaluate(`window.adminLocalDemoVerification = window.savedDemoVerification;
      initialiserEtatAdminFictif({ email: 'admin@example.test', isActive: true, passwordChangeRequired: false })`);
    assert.equal(await page.evaluate("document.getElementById('admin-local-lost-demo').hidden"), false);
    await page.evaluate('localLostDemoObservedAt = performance.now() - 65000; actualiserDureeAdminFictif()');
    assert.match(await page.text('#admin-local-lost-duration'), /1 min 05 s/);
    const otherTab = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await otherTab.evaluate("localStorage.removeItem('generation-liaison-lost-demo-alert-v1')");
    await page.wait("document.getElementById('admin-local-lost-status').textContent.includes('terminée ou le choix fictif a été retiré')");
    assert.match(await page.text('#admin-local-lost-duration'), /dernière demande fictive.*1 min (0[5-9]|[1-5][0-9]) s/);
    assert.equal(await page.evaluate("document.getElementById('admin-local-lost-badge').hidden"), true);
    assert.match(await page.text('#admin-local-lost-live'), /terminée ou le choix fictif a été retiré/);
    await otherTab.evaluate(`localStorage.setItem('generation-liaison-lost-demo-alert-v1', '${seniorId}')`);
    await page.wait("document.getElementById('admin-local-lost-status').textContent.includes('nouvelle demande fictive')");
    assert.equal(await page.evaluate("document.getElementById('admin-local-lost-badge').hidden"), false);
    assert.match(await page.text('#admin-local-lost-live'), /nouvelle demande fictive/);
    await otherTab.evaluate(`localStorage.setItem('generation-liaison-location-demo-choice-${seniorId}', 'refused')`);
    await page.wait("document.getElementById('admin-local-lost-status').textContent.includes('terminée ou le choix fictif a été retiré')");
    await otherTab.evaluate(`localStorage.setItem('generation-liaison-location-demo-choice-${seniorId}', 'accepted')`);
    await page.wait("document.getElementById('admin-local-lost-status').textContent.includes('nouvelle demande fictive')");
    assert.match(await page.text('#admin-local-lost-count'), /observés dans cet onglet : 1/);
    const anotherId = '33333333-3333-4333-8333-333333333333';
    await otherTab.evaluate(`localStorage.setItem('generation-liaison-location-demo-choice-${anotherId}', 'accepted'); localStorage.setItem('generation-liaison-lost-demo-alert-v1', '${anotherId}')`);
    await page.wait("document.getElementById('admin-local-lost-count').textContent.includes(' : 2')");
    await otherTab.evaluate("localStorage.setItem('generation-liaison-lost-demo-alert-v1', 'invalide')");
    await page.wait("document.getElementById('admin-local-lost-status').textContent.includes('indisponible')");
    assert.equal(await page.text('#admin-local-lost-duration'), 'Durée fictive indisponible.');
    assert.equal(await page.text('#admin-local-lost-badge'), 'État fictif indisponible');
    assert.equal(await page.evaluate("document.getElementById('admin-local-lost-badge').classList.contains('unavailable')"), true);
    await otherTab.evaluate("localStorage.removeItem('generation-liaison-lost-demo-alert-v1')");
    await page.wait("document.getElementById('admin-local-lost-status').textContent.includes('Aucune demande fictive')");
    await otherTab.click('[data-role="aidant"]');
    await otherTab.wait("location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined' && connectedUser?.role === 'aidant'");
    assert.equal(await page.evaluate("document.getElementById('admin-local-lost-demo').hidden"), false);
    assert.equal(await page.evaluate("(async () => (await adminRequest('/api/auth/me')).user.email)()"), 'admin@example.test');
    assert.match(await page.text('#admin-local-lost-count'), /observés dans cet onglet : 2/);
    await page.evaluate("sessionStorage.removeItem('generation-liaison-demo-admin-session'); afficherEtatAdminFictif()");
    await page.wait("document.getElementById('admin-local-lost-demo').hidden");
    assert.match(await page.text('#admin-local-lost-session-message'), /session fictive a changé ou a été fermée/);
    assert.equal(await page.evaluate("document.getElementById('admin-local-lost-session-message').hidden"), false);
    assert.equal(await page.evaluate("document.querySelector('#admin-local-lost-session-message a').getAttribute('href')"), '/demo-locale.html');
    assert.equal(await page.evaluate("document.getElementById('admin-local-lost-badge').hidden"), true);
    assert.equal(await page.text('#admin-local-lost-live'), '');
    assert.equal(await page.text('#admin-local-lost-count'), '');
    assert.equal(await page.text('#admin-local-lost-duration'), '');
  } finally {
    await browser.close();
  }
});

test('demo admin observes a senior request and caregiver closure in separate tabs', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 90000
}, async () => {
  const browser = await launchBrowser();
  try {
    const admin = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await admin.click('[data-role="admin"]');
    await admin.wait("location.pathname === '/admin.html' && document.getElementById('admin-local-lost-demo')?.hidden === false");
    await admin.click('[data-target="demo"]');
    assert.match(await admin.text('#admin-local-lost-count'), / : 0/);

    const person = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await person.click('[data-role="senior"]');
    await person.wait("location.pathname === '/app-mobile.html' && document.getElementById('location-demo-intro')?.hidden === false");
    await person.click('#location-demo-intro button:first-of-type');
    if (await person.evaluate("!document.getElementById('device-permission-intro').hidden")) {
      await person.click('#device-permission-intro button:last-of-type');
    }
    await person.wait("document.getElementById('senior-lost-demo-link').hidden === false");
    await showLostDemoLink(person);
    await person.click('#senior-lost-demo-link');
    await person.click('#senior-lost-demo-simulate');
    await admin.wait("document.getElementById('admin-local-lost-status').textContent.includes('nouvelle demande fictive')");
    assert.match(await admin.text('#admin-local-lost-count'), / : 1/);
    assert.equal(await admin.evaluate("(async () => (await adminRequest('/api/auth/me')).user.email)()"), 'admin@example.test');

    await person.evaluate("location.assign('/demo-locale.html')");
    await person.wait("location.pathname === '/demo-locale.html' && !!document.querySelector('[data-role=\"aidant\"]')");
    await person.click('[data-role="aidant"]');
    await person.wait("location.pathname === '/app-mobile.html' && document.querySelector('#screen-aidant .local-location-demo-link:not([hidden])')?.getClientRects().length > 0");
    await person.click('#screen-aidant .local-location-demo-link');
    await person.wait("location.pathname === '/demo-locale.html' && document.getElementById('location-preview')?.hidden === false");
    await person.click('#location-stop');
    await admin.wait("document.getElementById('admin-local-lost-status').textContent.includes('terminée ou le choix fictif a été retiré')");
    assert.match(await admin.text('#admin-local-lost-duration'), /dernière demande fictive/);
    assert.equal(await admin.evaluate("document.getElementById('admin-local-lost-demo').hidden"), false);
    await admin.evaluate(`window.originalAdminDemoFetch = window.fetch;
      window.firstAdminCheck = true;
      window.fetch = (...args) => {
        if (args[0] === '/api/admin/overview' && window.firstAdminCheck) {
          window.firstAdminCheck = false;
          return new Promise(resolve => { window.finishOldAdminCheck = () => resolve(new Response(JSON.stringify({ error: 'Ancien échec' }), { status: 503, headers: { 'Content-Type': 'application/json' } })); });
        }
        return window.originalAdminDemoFetch(...args);
      };
      window.oldAdminCheck = actualiserVueAdmin(); void 0`);
    await admin.wait("typeof window.finishOldAdminCheck === 'function'");
    await admin.evaluate('actualiserVueAdmin()');
    await admin.evaluate('window.finishOldAdminCheck(); window.oldAdminCheck');
    assert.equal(await admin.evaluate("document.getElementById('admin-local-lost-demo').hidden"), false);
    assert.equal(await admin.evaluate("document.getElementById('admin-local-lost-check-message').hidden"), true);
    assert.match(await admin.text('#admin-local-lost-count'), / : 1/);
    await admin.evaluate('window.fetch = window.originalAdminDemoFetch');
    await admin.evaluate(`window.originalAdminDemoFetch = window.fetch;
      window.fetch = (...args) => args[0] === '/api/admin/overview'
        ? Promise.resolve(new Response(JSON.stringify({ error: 'Vérification indisponible' }), { status: 503, headers: { 'Content-Type': 'application/json' } }))
        : window.originalAdminDemoFetch(...args)`);
    await admin.click('#refresh-button');
    await admin.wait("document.getElementById('admin-local-lost-check-message').hidden === false");
    assert.equal(await admin.evaluate("document.getElementById('admin-local-lost-demo').hidden"), true);
    assert.equal(await admin.text('#admin-local-lost-count'), '');
    assert.equal(await admin.text('#admin-local-lost-duration'), '');
    await admin.evaluate('window.fetch = window.originalAdminDemoFetch');
    await admin.click('#refresh-button');
    await admin.wait("document.getElementById('admin-local-lost-demo').hidden === false");
    assert.equal(await admin.evaluate("document.getElementById('admin-local-lost-check-message').hidden"), true);
    assert.match(await admin.text('#admin-local-lost-count'), / : 0/);
    const caregiverToken = await person.evaluate("localStorage.getItem('generation-liaison-mobile-session')");
    await admin.evaluate("sessionStorage.setItem('generation-liaison-admin-code', 'code-invalide'); location.reload()");
    await admin.wait("document.getElementById('page-status')?.textContent.includes('incorrect')");
    assert.equal(await admin.evaluate("document.getElementById('admin-local-lost-demo').hidden"), true);
    assert.equal(await admin.evaluate("document.getElementById('admin-local-lost-badge').hidden"), true);
    assert.equal(await admin.evaluate("localStorage.getItem('generation-liaison-mobile-session')"), caregiverToken);
    await admin.evaluate("sessionStorage.setItem('generation-liaison-admin-code', 'local-only-administrator-code-2026'); location.reload()");
    await admin.wait("document.getElementById('admin-local-lost-demo')?.hidden === false");
    await admin.evaluate("sessionStorage.setItem('generation-liaison-demo-admin-session', 'session-expiree'); location.reload()");
    await admin.wait("document.getElementById('login-error')?.textContent.length > 0");
    assert.equal(await admin.evaluate("localStorage.getItem('generation-liaison-mobile-session')"), caregiverToken);
    assert.equal(await admin.evaluate("sessionStorage.getItem('generation-liaison-demo-admin-session')"), null);
  } finally {
    await browser.close();
  }
});

test('fictional location choice persists per demo senior and is reversible', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 120000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await page.click('[data-role="senior"]');
    await page.wait("location.pathname === '/app-mobile.html' && document.getElementById('location-demo-intro')?.hidden === false");
    assert.match(await page.text('#location-demo-intro'), /Aucune localisation réelle/);
    await page.viewport(320, 800);
    assert.ok(await page.evaluate("document.querySelector('#location-demo-intro button').getBoundingClientRect().height >= 56"));
    await page.click('#location-demo-intro button:first-of-type');
    assert.equal(await page.evaluate("document.getElementById('location-demo-intro').hidden"), true);
    if (await page.evaluate("!document.getElementById('device-permission-intro').hidden")) {
      await page.click('#device-permission-intro button:last-of-type');
    }
    await page.wait("document.getElementById('senior-lost-demo-link').hidden === false");
    await showLostDemoLink(page);
    await page.viewport(320, 800);
    assert.ok(await page.evaluate("document.getElementById('senior-lost-demo-link').getBoundingClientRect().height >= 56"));
    const background = await page.evaluate("getComputedStyle(document.getElementById('senior-lost-demo-link')).backgroundColor");
    const [red, green, blue] = background.match(/\d+/g).map(Number);
    assert.ok(red > green && red > blue, background);
    await page.evaluate(`Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
      getCurrentPosition() { throw new Error('GPS should not be used'); },
      watchPosition() { throw new Error('GPS should not be used'); }
    } });
      window.demoSpeech = null;
      window.demoSpeechCancelled = false;
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
        speak(utterance) { window.demoSpeech = utterance.text; },
        cancel() { window.demoSpeechCancelled = true; }
      } });
      window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };`);
    await page.click('#senior-lost-demo-link');
    assert.equal(await page.evaluate("document.activeElement.id"), 'senior-lost-demo-title');
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo-link').getAttribute('aria-expanded')"), 'true');
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo').scrollWidth <= document.getElementById('senior-lost-demo').clientWidth"), true);
    assert.ok(await page.evaluate("document.getElementById('senior-lost-demo-route-button').getBoundingClientRect().height >= 56"));
    assert.equal(await page.evaluate('window.demoSpeech'), null);
    await page.click('#senior-lost-demo-read button');
    assert.match(await page.evaluate('window.demoSpeech'), /simulation.*Aucun proche ne sera prévenu/);
    assert.equal(await page.evaluate("document.querySelector('#senior-lost-demo-read button').getAttribute('aria-pressed')"), 'true');
    await page.click('#senior-lost-demo-read button');
    assert.equal(await page.evaluate('window.demoSpeechCancelled'), true);
    assert.equal(await page.evaluate("document.querySelector('#senior-lost-demo-read button').getAttribute('aria-pressed')"), 'false');
    assert.match(await page.text('#senior-lost-demo'), /Aucun proche ni directeur ne sera prévenu/);
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo-route').hidden"), true);
    await page.click('#senior-lost-demo-route-button');
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo-route').hidden"), false);
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo-route-button').getAttribute('aria-expanded')"), 'true');
    assert.match(await page.text('#senior-lost-demo-route'), /Départ : position fictive.*Arrivée : maison fictive/s);
    assert.match(await page.text('#senior-lost-demo-route'), /ce n’est pas un itinéraire réel/);
    await page.evaluate('window.demoSpeech = null; window.demoSpeechCancelled = false');
    assert.equal(await page.evaluate('window.demoSpeech'), null);
    await page.click('#senior-lost-demo-route-read button');
    assert.match(await page.evaluate('window.demoSpeech'), /plan imaginaire.*pas un itinéraire réel/);
    assert.equal(await page.evaluate("document.querySelector('#senior-lost-demo-route-read button').getAttribute('aria-pressed')"), 'true');
    await page.click('#senior-lost-demo-route-button');
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo-route').hidden"), true);
    assert.equal(await page.evaluate('window.demoSpeechCancelled'), true);
    assert.equal(await page.evaluate("document.querySelector('#senior-lost-demo-route-read button').getAttribute('aria-pressed')"), 'false');
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo-route-button').getAttribute('aria-expanded')"), 'false');
    await page.click('#senior-lost-demo-route-button');
    assert.equal(await page.evaluate("document.querySelector('#senior-lost-demo a[href=\"tel:112\"]') !== null"), true);
    await page.click('#senior-lost-demo-simulate');
    assert.match(await page.text('#senior-lost-demo-status'), /aucune alerte réelle n’a été envoyée/);
    await page.evaluate('window.demoSpeechCancelled = false');
    await page.click('#senior-lost-demo-read button');
    await page.pressKey('Escape', 27);
    assert.equal(await page.evaluate('window.demoSpeechCancelled'), true);
    assert.equal(await page.evaluate("document.activeElement.id"), 'senior-lost-demo-link');
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo-link').getAttribute('aria-expanded')"), 'false');
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo-route-button').getAttribute('aria-expanded')"), 'false');
    await page.click('#senior-lost-demo-link');
    await page.evaluate("window.originalDemoToken = localStorage.getItem('generation-liaison-mobile-session'); localStorage.setItem('generation-liaison-mobile-session', 'different-session')");
    await page.click('#senior-lost-demo-simulate');
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('senior-lost-demo-route').hidden"), true);
    await page.evaluate("localStorage.setItem('generation-liaison-mobile-session', window.originalDemoToken)");
    await page.evaluate('location.reload()');
    await page.wait("typeof connectedUser !== 'undefined' && connectedUser?.role === 'senior' && document.getElementById('settings-location-demo')?.hidden === false");
    assert.equal(await page.evaluate("document.getElementById('location-demo-intro').hidden"), true);
    assert.match(await page.text('#settings-location-demo-status'), /accepté/);
    await page.evaluate("switchScreen('settings'); document.querySelector('#settings-location-demo details').open = true");
    await page.click('#settings-location-demo button:last-of-type');
    assert.match(await page.text('#settings-location-demo-status'), /refusé ou retiré/);
    await page.evaluate('location.reload()');
    await page.wait("typeof connectedUser !== 'undefined' && connectedUser?.role === 'senior' && document.getElementById('settings-location-demo')?.hidden === false");
    assert.equal(await page.evaluate("document.getElementById('location-demo-intro').hidden"), true);
    assert.match(await page.text('#settings-location-demo-status'), /refusé ou retiré/);
    await page.evaluate("location.assign('/demo-locale.html')");
    await page.wait("location.pathname === '/demo-locale.html'");
    await page.click('[data-role="resident"]');
    await page.wait("location.pathname === '/app-mobile.html' && document.getElementById('location-demo-intro')?.hidden === false");
    await page.click('#location-demo-intro button:last-of-type');
    await page.wait("document.getElementById('senior-lost-demo-link').hidden === false");
    await page.evaluate("location.assign('/demo-locale.html')");
    await page.wait("location.pathname === '/demo-locale.html'");
    await page.click('[data-role="aidant"]');
    await page.wait("location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined' && connectedUser?.role === 'aidant'");
    assert.equal(await page.evaluate("document.getElementById('location-demo-intro').hidden && document.getElementById('settings-location-demo').hidden && document.getElementById('senior-lost-demo-link').hidden"), true);
  } finally {
    await browser.close();
  }
});

test('fictional health record is available to demo care accounts for this tab session', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 120000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await page.click('#open-health-preview');
    await page.wait("document.getElementById('status').textContent.includes('Connectez-vous')");
    assert.equal(await page.evaluate("document.getElementById('health-preview').hidden"), true);
    await page.click('[data-role="aidant"]');
    await page.wait("location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined' && connectedUser?.role === 'aidant'");
    await page.wait("document.querySelector('#screen-aidant .local-health-demo-link:not([hidden])') !== null");
    await page.click('#home-informations-aidant > .local-health-demo-link');
    await page.wait("location.pathname === '/demo-locale.html' && !document.getElementById('health-preview').hidden");
    assert.match(await page.text('#health-preview'), /Démonstration fictive uniquement/);
    assert.equal(await page.evaluate("document.querySelectorAll('#health-preview input[type=file]').length"), 0);
    assert.equal(await page.text('#health-count-documents'), '(1)');
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    }
    await page.click('[data-health-add="documents"]');
    assert.equal(await page.evaluate("document.getElementById('health-category').value"), 'documents');
    assert.equal(await page.text('#health-content-label'), 'Contenu du document');
    assert.equal(await page.evaluate("document.getElementById('health-date').hidden"), true);
    await page.fill('#health-title', 'Brouillon fictif');
    await page.fill('#health-content', 'À conserver');
    assert.equal(await page.evaluate("!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))"), true);
    await page.evaluate("window.originalHealthConfirm = window.confirm; window.confirm = () => false");
    await page.click('#health-preview-back');
    assert.equal(await page.evaluate("document.getElementById('health-preview').hidden"), false);
    await page.click('[data-health-add="treatments"]');
    assert.equal(await page.evaluate("document.getElementById('health-title').value"), 'Brouillon fictif');
    await page.click('#health-documents button[aria-label="Modifier Ordonnance fictive"]');
    assert.equal(await page.evaluate("document.getElementById('health-title').value"), 'Brouillon fictif');
    await page.evaluate("window.confirm = window.originalHealthConfirm");
    await page.click('[data-health-add="appointments"]');
    assert.equal(await page.evaluate("document.getElementById('health-title').value"), '');
    assert.equal(await page.evaluate("document.getElementById('health-date').required"), true);
    for (const [category, title] of [
      ['appointments', 'Rendez-vous test'], ['documents', 'Ordonnance test'],
      ['treatments', 'Traitement test'], ['information', 'Note test']
    ]) {
      await page.select('#health-category', category);
      await page.fill('#health-title', title);
      await page.fill('#health-content', 'Contenu fictif');
      if (category === 'appointments') await page.evaluate("document.getElementById('health-date').value = '2027-02-01'");
      if (category === 'appointments') await page.evaluate("window.originalHealthFetch = window.fetch; window.fetch = (...args) => args[0] === '/api/auth/me' ? new Promise(resolve => setTimeout(resolve, 1200)).then(() => window.originalHealthFetch(...args)) : window.originalHealthFetch(...args)");
      await page.click('#health-save');
      if (category === 'appointments') {
        await page.wait("document.getElementById('health-fields').disabled");
        await page.click('#health-preview-back');
        assert.match(await page.text('#health-status'), /Enregistrement en cours/);
        assert.equal(await page.evaluate("document.getElementById('health-preview').hidden"), false);
      }
      await page.wait(`document.getElementById('health-${category}').textContent.includes(${JSON.stringify(title)})`);
      if (category === 'appointments') {
        await page.evaluate("window.fetch = window.originalHealthFetch");
        assert.match(await page.text('#health-appointments'), /01\/02\/2027/);
      }
    }
    assert.equal(await page.text('#health-count-documents'), '(2)');
    await page.click('#health-documents button[aria-label="Modifier Ordonnance test"]');
    await page.wait("document.getElementById('health-form-title').textContent === 'Modifier l’information'");
    await page.fill('#health-title', 'Ordonnance modifiée');
    await page.evaluate("window.originalHealthConfirm = window.confirm; window.confirm = () => false");
    await page.click('#health-cancel');
    assert.equal(await page.evaluate("document.getElementById('health-title').value"), 'Ordonnance modifiée');
    await page.click('#health-return-app');
    assert.equal(await page.evaluate('location.pathname'), '/demo-locale.html');
    await page.evaluate("window.confirm = window.originalHealthConfirm");
    await page.click('#health-save');
    await page.wait("document.getElementById('health-documents').textContent.includes('Ordonnance modifiée')");
    assert.equal(await page.evaluate("window.dispatchEvent(new Event('beforeunload', { cancelable: true }))"), true);
    await page.click('#health-documents li:last-child summary');
    assert.match(await page.text('#health-documents li:last-child'), /Contenu fictif/);
    for (const role of ['pro', 'staff']) {
      await page.click('#health-preview-back');
      await page.click(`[data-role="${role}"]`);
      await page.wait(`location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined' && connectedUser?.role === '${role}'`);
      await page.wait(`document.querySelector('#screen-${role} .local-health-demo-link:not([hidden])')?.getClientRects().length > 0`);
      await page.click(`#screen-${role} .local-health-demo-link`);
      await page.wait("location.pathname === '/demo-locale.html' && !document.getElementById('health-preview').hidden");
      assert.match(await page.text('#health-documents'), /Ordonnance modifiée/);
      if (role === 'pro') {
        await page.select('#health-category', 'information');
        await page.fill('#health-title', 'Note du professionnel');
        await page.fill('#health-content', '<img src=x onerror=alert(1)>');
        await page.click('#health-save');
        await page.wait("document.getElementById('health-information').textContent.includes('Note du professionnel')");
        assert.equal(await page.evaluate("document.querySelectorAll('#health-information img').length"), 0);
      } else {
        await page.click('#health-information button[aria-label="Modifier Note du professionnel"]');
        await page.wait("document.getElementById('health-form-title').textContent === 'Modifier l’information'");
        await page.fill('#health-title', 'Note du soignant');
        await page.click('#health-save');
        await page.wait("document.getElementById('health-information').textContent.includes('Note du soignant')");
      }
    }
    await page.evaluate(`window.originalHealthFetch = window.fetch;
      let delayHealthEdit = true;
      window.fetch = (...args) => {
        if (args[0] === '/api/auth/me' && delayHealthEdit) {
          delayHealthEdit = false;
          return new Promise(resolve => setTimeout(resolve, 1200)).then(() => window.originalHealthFetch(...args));
        }
        return window.originalHealthFetch(...args);
      }`);
    await page.click('#health-documents button[aria-label="Modifier Ordonnance modifiée"]');
    await page.click('#health-documents button[aria-label="Supprimer Ordonnance modifiée"]');
    await page.wait("!document.getElementById('health-documents').textContent.includes('Ordonnance modifiée')");
    await page.wait("document.getElementById('health-status').textContent.includes('a changé ou a été supprimée')");
    assert.equal(await page.evaluate("document.getElementById('health-title').value"), '');
    assert.equal(await page.evaluate("document.getElementById('health-form-title').textContent"), 'Ajouter une information');
    await page.evaluate("window.fetch = window.originalHealthFetch");
    await page.click('#health-preview-back');
    await page.click('[data-role="senior"]');
    await page.wait("location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined' && connectedUser?.role === 'senior'");
    assert.equal(await page.evaluate("document.querySelectorAll('#screen-senior .local-health-demo-link').length"), 0);
    await page.evaluate("location.assign('/demo-locale.html#carnet-sante')");
    await page.wait("location.pathname === '/demo-locale.html' && document.getElementById('status').textContent.includes('réservé')");
    assert.equal(await page.evaluate("document.getElementById('health-preview').hidden"), true);
  } finally {
    await browser.close();
  }
});

test('each local demo account opens the real role interface', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 120000
}, async () => {
  const origin = 'http://127.0.0.1:3081';
  const marker = await fetch(`${origin}/api/local-demo`);
  assert.equal(marker.status, 200);
  assert.deepEqual(await marker.json(), { localDemo: true });
  const roles = {
    senior: ['senior', 'screen-senior'],
    resident: ['senior', 'screen-senior'],
    aidant: ['aidant', 'screen-aidant'],
    guardian: ['aidant', 'screen-aidant'],
    pro: ['pro', 'screen-pro'],
    establishment: ['establishment', 'screen-establishment'],
    staff: ['staff', 'screen-staff']
  };
  const browser = await launchBrowser();
  try {
    for (const [role, [userRole, screen]] of Object.entries(roles)) {
      const page = await browser.page(`${origin}/demo-locale.html`, "document.readyState === 'complete'");
      await page.click(`[data-role="${role}"]`);
      await page.wait("location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined' && !!connectedUser");
      assert.equal(await page.evaluate('connectedUser.role'), userRole, role);
      assert.equal(await page.evaluate("document.querySelector('.screen-container.active').id"), screen, role);
      assert.equal(await page.evaluate("document.querySelector('[id^=\"family-moments-\"]')"), null);
      await page.wait("!!document.getElementById('local-demo-banner') && !document.getElementById('local-demo-banner').hidden");
      if (role === 'guardian') {
        await page.reduceMotion();
        assert.equal(await page.evaluate('connectedUser.isLegalGuardian'), true);
        assert.equal(await page.evaluate('connectedUser.guardianVerificationStatus'), 'approved');
        for (const width of [320, 1024]) {
          await page.viewport(width, 800);
          assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-dashboard')).display"), 'block');
          assert.equal(await page.evaluate("document.getElementById('guardian-header').getBoundingClientRect().top < document.getElementById('aidant-today-card').getBoundingClientRect().top"), true);
          assert.equal(await page.evaluate("document.getElementById('aidant-today-card').getBoundingClientRect().bottom <= document.getElementById('guardian-profiles').getBoundingClientRect().top"), true);
          assert.equal(await page.evaluate("document.querySelector('#guardian-dashboard .establishment-actions')"), null);
          assert.equal(await page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
        }
        assert.equal(await page.evaluate("document.getElementById('guardian-profiles').hidden"), false);
        await page.wait("document.querySelectorAll('#guardian-summary-list article').length === 2");
        assert.equal(await page.evaluate("document.querySelectorAll('#guardian-summary-list article').length"), 2);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-today-card')).borderLeftColor"), 'rgb(40, 101, 142)');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-today-card')).borderLeftWidth"), '5px');
        assert.equal(await page.evaluate("document.getElementById('aidant-followed-person').getClientRects().length"), 0);
        assert.equal(await page.evaluate("document.getElementById('aidant-respite').getClientRects().length"), 0);
        assert.equal(await page.evaluate("document.getElementById('aidant-shared-shopping-card').getClientRects().length"), 0);
        assert.equal(await page.evaluate("document.getElementById('interests-onboarding-aidant').hidden"), true);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-album-card')).display"), 'none');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-journal-card')).display"), 'none');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-discovery-choice-card')).display"), 'none');
        assert.equal(await page.evaluate("document.getElementById('guardian-task-profile-field').hidden"), false);
        assert.equal(await page.evaluate("document.querySelectorAll('#guardian-profile-buttons button').length"), 3);
        await page.click('#guardian-profile-buttons button[data-profile-id=""]');
        assert.equal(await page.evaluate('activeSeniorProfileId'), '');
        assert.match(await page.evaluate("document.getElementById('guardian-selected-profile').textContent"), /2 personnes suivies/);
        assert.equal(await page.evaluate("document.getElementById('aidant-senior-content').getClientRects().length"), 0);
        const [firstProfile, secondProfile] = await page.evaluate("Array.from(document.querySelectorAll('#guardian-profile-buttons button')).map(button => button.dataset.profileId).filter(Boolean)");
        await page.click(`#guardian-profile-buttons button[data-profile-id="${secondProfile}"]`);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-page')).display"), 'block');
        await page.evaluate("document.getElementById('guardian-person-messages').open = true");
        await page.wait("document.getElementById('guardian-person-message-list').textContent && document.getElementById('guardian-person-message-list').textContent !== 'Chargement des messages…'");
        assert.doesNotMatch(await page.evaluate("document.getElementById('guardian-person-message-list').textContent"), /indisponible|Impossible/);
        assert.notEqual(await page.evaluate("document.getElementById('aidant-shared-shopping-card').getClientRects().length"), 0);
        await page.evaluate(`window.originalShoppingPlanningRequest = planningRequest;
          planningRequest = (url, options) => url === '/api/shopping-list/shared'
            ? Promise.resolve({ lists: [
                { ownerUserId: 'owner-1', seniorProfileId: ${JSON.stringify(firstProfile)}, ownerName: 'Première personne', content: 'Pain', revision: 1 },
                { ownerUserId: 'owner-2', seniorProfileId: ${JSON.stringify(secondProfile)}, ownerName: 'Deuxième personne', content: 'Lait', revision: 1 }
              ] })
            : window.originalShoppingPlanningRequest(url, options)`);
        await page.evaluate("document.getElementById('aidant-shared-shopping-details').open = true");
        await page.wait("document.getElementById('aidant-shared-shopping-lists').children.length === 2");
        assert.equal(await page.evaluate("[...document.querySelectorAll('#aidant-shared-shopping-lists article:not([hidden])')].every(card => card.dataset.seniorProfile === activeSeniorProfileId)"), true);
        assert.equal(await page.evaluate("document.querySelector('#aidant-shared-shopping-lists article:not([hidden]) textarea').value"), 'Lait');
        await page.evaluate("document.querySelector('#aidant-shared-shopping-lists article:not([hidden]) textarea').value = 'Brouillon conservé'");
        assert.equal(await page.evaluate("document.getElementById('guardian-person-name').textContent.includes(document.getElementById('aidant-senior-select').selectedOptions[0].text)"), true);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-name')).backgroundColor"), 'rgb(215, 238, 227)');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-name')).fontWeight"), '700');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-dashboard')).display"), 'none');
        assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('aidant-senior-content')).display"), 'none');
        assert.equal(await page.evaluate('activeSeniorProfileId'), secondProfile);
        assert.equal(await page.evaluate("document.getElementById('aidant-senior-select').value"), secondProfile);
        assert.equal(await page.evaluate("document.getElementById('guardian-selected-profile').textContent.includes(document.getElementById('aidant-senior-select').selectedOptions[0].text)"), true);
        assert.equal(await page.evaluate("document.querySelector('#guardian-profile-buttons button[aria-pressed=\"true\"]').dataset.profileId"), secondProfile);
        await page.click('#guardian-person-page .establishment-actions-buttons button:first-child');
        assert.equal(await page.evaluate("document.getElementById('screen-agenda').classList.contains('active')"), true);
        assert.equal(await page.evaluate("document.getElementById('agenda-senior-context').textContent.includes(document.getElementById('aidant-senior-select').selectedOptions[0].text)"), true);
        await page.evaluate("switchScreen('aidant')");
        await page.click('#guardian-person-page .establishment-actions-buttons button:nth-child(2)');
        await page.wait("document.getElementById('screen-messages').classList.contains('active')");
        assert.equal(await page.evaluate("document.getElementById('screen-messages').classList.contains('active')"), true);
        await page.wait("document.querySelector('#message-contact-aidant option:checked')?.dataset.seniorProfileId === activeSeniorProfileId");
        assert.equal(await page.evaluate("document.getElementById('message-contact-aidant').getClientRects().length"), 0);
        assert.equal(await page.evaluate("document.getElementById('safety-messages-details').getClientRects().length"), 0);
        await page.evaluate("switchScreen('aidant')");
        assert.equal(await page.evaluate("document.body.classList.contains('guardian-person-messaging')"), false);
        assert.notEqual(firstProfile, secondProfile);
        await page.click('#guardian-person-page button');
        assert.equal(await page.evaluate("document.getElementById('aidant-shared-shopping-card').getClientRects().length"), 0);
        assert.equal(await page.evaluate('activeSeniorProfileId'), '');
        await page.click(`#guardian-profile-buttons button[data-profile-id="${secondProfile}"]`);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-page')).display"), 'block',
          await page.evaluate("JSON.stringify({ activeSeniorProfileId, selected: document.getElementById('aidant-senior-select').value, submitDisabled: document.getElementById('aidant-task-submit').disabled, message: document.getElementById('toast').textContent })"));
        await page.click('#guardian-person-page button');
        await page.click(`#guardian-profile-buttons button[data-profile-id="${firstProfile}"]`);
        assert.equal(await page.evaluate('activeSeniorProfileId'), firstProfile);
        assert.equal(await page.evaluate("document.querySelector('#aidant-shared-shopping-lists article:not([hidden]) textarea').value"), 'Pain');
        assert.equal(await page.evaluate("document.getElementById('guardian-person-name').textContent.includes(document.getElementById('aidant-senior-select').selectedOptions[0].text)"), true);
        await page.evaluate("document.getElementById('aidant-tasks-details').open = true");
        await page.select('#guardian-task-profile', secondProfile);
        assert.equal(await page.evaluate('activeSeniorProfileId'), secondProfile);
        assert.equal(await page.evaluate("document.querySelector('#aidant-shared-shopping-lists article:not([hidden]) textarea').value"), 'Brouillon conservé');
        await page.evaluate("planningRequest = window.originalShoppingPlanningRequest; document.getElementById('aidant-shared-shopping-details').open = false");
        assert.equal(await page.evaluate("document.getElementById('aidant-tasks-details').open"), true);
        assert.equal(await page.evaluate("document.getElementById('aidant-tasks-person').textContent.includes(document.getElementById('aidant-senior-select').selectedOptions[0].text)"), true);
        assert.equal(await page.evaluate("document.querySelector('#guardian-profile-buttons button[aria-pressed=\"true\"]').dataset.profileId"), secondProfile);
        await page.evaluate("window.originalGuardianConfirm = window.confirm; window.confirm = () => false; document.getElementById('aidant-task-title').value = 'Brouillon'");
        await page.select('#guardian-task-profile', firstProfile);
        assert.equal(await page.evaluate('activeSeniorProfileId'), secondProfile);
        assert.equal(await page.evaluate("document.getElementById('guardian-task-profile').value"), secondProfile);
        assert.equal(await page.evaluate("document.getElementById('aidant-task-title').value"), 'Brouillon');
        await page.evaluate("window.confirm = window.originalGuardianConfirm; document.getElementById('aidant-task-title').value = ''");
        const title = `Tâche de démonstration ${Date.now()}`;
        await page.evaluate(`document.getElementById('aidant-task-title').value = ${JSON.stringify(title)}`);
        await page.evaluate("document.getElementById('aidant-tasks-form').requestSubmit()");
        await page.wait("document.getElementById('aidant-task-submit-status').textContent === 'Tâche ajoutée.'");
        const created = await page.evaluate(`(async () => (await planningRequest('/api/shared-tasks')).tasks.find(task => task.title === ${JSON.stringify(title)}))()`);
        assert.ok(created);
        await page.select('#guardian-task-profile', firstProfile);
        assert.equal(await page.evaluate(`(async () => (await planningRequest('/api/shared-tasks')).tasks.some(task => task.title === ${JSON.stringify(title)}))()`), false);
        await page.select('#guardian-task-profile', secondProfile);
        await page.evaluate(`planningRequest('/api/shared-tasks/${created.id}', { method: 'DELETE' })`);
        await page.select('#guardian-task-profile', firstProfile);
        await page.click('#guardian-person-page button');
        for (const [button, screen] of [['#nav-notifications', 'messages'], ['#nav-agenda', 'agenda'], ['#nav-settings', 'settings']]) {
          await page.click(button);
          assert.equal(await page.evaluate(`document.getElementById('screen-${screen}').classList.contains('active')`), true);
          await page.evaluate("switchScreen('aidant')");
        }
        await page.click('#aidant-shortcuts button[onclick="ouvrirGestionAssociations()"]');
        assert.equal(await page.evaluate("document.getElementById('aidant-links-details').open"), true);
        assert.equal(await page.evaluate("document.activeElement.id"), 'aidant-guardian-link-help');
        assert.equal(await page.evaluate("document.getElementById('guardian-removal-help').hidden"), false);
        assert.equal(await page.evaluate("!!document.querySelector('#screen-settings #guardian-removal-help')"), true);
        await page.wait("[...document.querySelectorAll('#aidant-link-management button')].some(button => button.textContent === 'Demander le retrait') || document.getElementById('aidant-link-management').textContent.includes('Demande de retrait transmise à l’administration.')");
      } else if (role === 'aidant') {
        assert.notEqual(await page.evaluate("document.getElementById('aidant-shared-shopping-card').getClientRects().length"), 0);
        assert.notEqual(await page.evaluate("document.getElementById('aidant-followed-person').getClientRects().length"), 0);
        assert.notEqual(await page.evaluate("document.getElementById('aidant-respite').getClientRects().length"), 0);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-page')).display"), 'none');
        await page.evaluate("ouvrirPagePersonneTuteur(activeSeniorProfileId)");
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-page')).display"), 'none');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-header')).display"), 'none');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-dashboard')).display"), 'none');
        assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('aidant-album-card')).display"), 'none');
        assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('aidant-journal-card')).display"), 'none');
        assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('aidant-discovery-choice-card')).display"), 'none');
        assert.equal(await page.evaluate("document.getElementById('guardian-task-profile-field').hidden"), true);
      }
      await page.close();
    }
    const admin = await browser.page(`${origin}/demo-locale.html`, "document.readyState === 'complete'");
    await admin.click('[data-role="admin"]');
    await admin.wait("location.pathname === '/admin.html' && !!document.getElementById('admin-view') && !document.getElementById('admin-view').hidden");
    assert.equal(await admin.evaluate("document.getElementById('admin-view').hidden"), false);
    await admin.wait("!!document.getElementById('local-demo-banner') && !document.getElementById('local-demo-banner').hidden");
    await admin.click('[data-target="demo"]');
    assert.equal(await admin.evaluate("document.querySelector('[data-section=\"demo\"]').hidden"), false);
    assert.equal(await admin.evaluate("document.querySelector('a[href=\"http://127.0.0.1:3081/demo-locale.html\"]').getAttribute('rel')"), 'noopener noreferrer');
    await admin.close();
  } finally {
    await browser.close();
  }
});
