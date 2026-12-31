const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');
const catalog = require('../discovery-catalog');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
const start = source.indexOf('    let centresInteret = null;');
const end = source.indexOf('    function afficherAvatarProfil()', start);
assert.ok(start >= 0 && end > start);

function setup() {
  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, {
      hidden: false, innerHTML: '', textContent: '',
      style: {},
      classList: {
        values: new Set(),
        toggle(name, enabled) { if (enabled) this.values.add(name); else this.values.delete(name); },
        contains(name) { return this.values.has(name); }
      },
      setAttribute(name, value) { this[name] = value; },
      replaceChildren() { this.innerHTML = ''; },
      querySelectorAll() { return []; },
      querySelector(selector) {
        if (selector.startsWith('textarea')) return this.textarea || (this.textarea = { value: '' });
        return this.status || (this.status = { textContent: '' });
      }
    });
    return nodes.get(id);
  }
  const context = {
    etatAccueilPersonnalise: new Map(),
    revisionRappelDecouverte: 0,
    enregistrementRappelDecouverte: false,
    messageRappelDecouverte: '',
    document: { getElementById: node },
    window: { GenerationLiaisonDiscoveryCatalog: catalog, generationLiaisonTranslate: value => value, generationLiaisonTranslateError: (message, fallback) => message || fallback },
    connectedUser: { id: 'one', role: 'senior' },
    SERVER_URL: '',
    dateRecetteAffichee: '',
    dateCheckinBienEtre: () => '2026-03-28',
    actualiserRecetteDuJour() {},
    authHeaders: flag => { assert.equal(flag, false); return {}; },
    readResponse: async response => {
      if (!response.ok) throw new Error('Échec');
      return response.data;
    },
    console: { error() {} },
    fetch: async () => ({ ok: true, data: { interests: null, text: '' } })
  };
  vm.runInNewContext(`${source.slice(start, end)}
    globalThis.current = () => centresInteret;
  `, context);
  return { context, node };
}

function form(values, text = '') {
  const button = { disabled: false };
  const status = { textContent: '' };
  return {
    button, status,
    querySelectorAll() { return values.map(value => ({ value })); },
    querySelector(selector) {
      if (selector.startsWith('textarea')) return { value: text };
      if (selector === '[data-skip-interests]') return null;
      return selector.includes('button') ? button : status;
    }
  };
}

test('first answer hides the questionnaire and settings remain available', async () => {
  const { context, node } = setup();
  await context.chargerCentresInteret(context.connectedUser);
  assert.equal(node('interests-onboarding-senior').hidden, false);
  assert.equal(node('settings-interests').hidden, false);
  assert.match(node('interests-onboarding-senior').innerHTML, /Que souhaitez-vous découvrir/);
  assert.match(node('interests-onboarding-senior').innerHTML, /Continuer sans choisir/);
  context.fetch = async (url, options) => {
    assert.equal(url, '/api/account/daily-interests');
    assert.deepEqual(JSON.parse(options.body), { interests: ['nature', 'musique'], text: '' });
    return { ok: true, data: { interests: ['nature', 'musique'], text: '' } };
  };
  await context.enregistrerCentresInteret(form(['nature', 'musique']));
  assert.equal(node('interests-onboarding-senior').hidden, true);
  assert.match(node('interests-settings-form').innerHTML, /Modifier mes centres/);
  assert.match(node('daily-discoveries-senior').innerHTML, /Photo du jour/);
  assert.match(node('daily-discoveries-senior').innerHTML, /Musique du jour/);
  assert.doesNotMatch(node('daily-discoveries-senior').innerHTML, /autoplay/);
});

test('guardians do not see the discovery questionnaire on the home screen', async () => {
  const { context, node } = setup();
  context.connectedUser = { id: 'guardian', role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'approved' };
  await context.chargerCentresInteret(context.connectedUser);
  assert.equal(node('interests-onboarding-aidant').hidden, true);
  assert.match(node('interests-settings-form').innerHTML, /Modifier mes centres/);
  context.fetch = async () => ({ ok: false });
  await context.chargerCentresInteret(context.connectedUser);
  assert.equal(node('interests-onboarding-aidant').hidden, true);
  assert.match(node('interests-settings-form').innerHTML, /Impossible de charger/);
});

test('continuing without preferences records the choice and does not ask again on reconnect', async () => {
  const { context, node } = setup();
  let saved = null;
  context.fetch = async (url, options) => {
    if (options.method === 'PUT') saved = JSON.parse(options.body);
    return { ok: true, data: saved || { interests: null, text: '' } };
  };
  await context.chargerCentresInteret(context.connectedUser);
  await context.enregistrerCentresInteret(form(['nature'], 'chat'), true);
  assert.deepEqual(saved, { interests: [], text: '' });
  context.messageRappelDecouverte = 'Votre rappel est enregistré.';
  context.reinitialiserCentresInteret();
  assert.equal(context.messageRappelDecouverte, '');
  await context.chargerCentresInteret(context.connectedUser);
  assert.equal(node('interests-onboarding-senior').hidden, true);
  assert.equal(node('settings-interests').hidden, false);
});

test('saved preferences are restored on reconnect and remain specific to each account', async () => {
  const { context, node } = setup();
  const saved = new Map();
  context.fetch = async (url, options) => {
    const userId = context.connectedUser.id;
    if (options.method === 'PUT') saved.set(userId, JSON.parse(options.body));
    return { ok: true, data: saved.get(userId) || { interests: null, text: '' } };
  };
  await context.chargerCentresInteret(context.connectedUser);
  await context.enregistrerCentresInteret(form(['nature'], 'chat'));
  context.reinitialiserCentresInteret();
  await context.chargerCentresInteret(context.connectedUser);
  assert.equal(node('interests-onboarding-senior').hidden, true);
  assert.match(node('daily-discoveries-senior').innerHTML, /riddle-images\/chat.jpg/);
  context.connectedUser = { id: 'another-account', role: 'senior' };
  context.reinitialiserCentresInteret();
  await context.chargerCentresInteret(context.connectedUser);
  assert.equal(node('interests-onboarding-senior').hidden, false);
});

test('daily discoveries are grouped with the recipe for both roles', () => {
  for (const [sectionId, role] of [
    ['senior-daily-recipe', 'senior'],
    ['aidant-daily-recipe', 'aidant'],
    ['aidant-daily-recipe-no-senior', 'aidant-no-senior']
  ]) {
    const sectionStart = source.indexOf(`id="${sectionId}"`);
    const sectionEnd = source.indexOf(`id="daily-discoveries-${role}"`, sectionStart) + 1;
    const section = source.slice(sectionStart, sectionEnd);
    assert.match(section, /Mes découvertes du jour/);
    assert.match(section, /Recette du jour/);
    assert.ok(sectionEnd > sectionStart);
  }
});

test('empty answer stays answered, music remains available, and a failed save keeps the form visible', async () => {
  const { context, node } = setup();
  context.fetch = async () => ({ ok: true, data: { interests: [], text: '' } });
  await context.chargerCentresInteret(context.connectedUser);
  assert.equal(node('interests-onboarding-senior').hidden, true);
  assert.equal(node('daily-discoveries-senior').hidden, false);
  assert.match(node('daily-discoveries-senior').innerHTML, /Musique du jour/);
  assert.doesNotMatch(node('daily-discoveries-senior').innerHTML, /autoplay/);
  context.fetch = async () => ({ ok: false });
  const input = form([]);
  await context.enregistrerCentresInteret(input);
  assert.equal(input.button.disabled, false);
  assert.match(input.status.textContent, /Échec/);
});

test('music written as an interest is recognized', async () => {
  const { context, node } = setup();
  context.fetch = async () => ({ ok: true, data: { interests: [], text: 'musique' } });
  await context.chargerCentresInteret(context.connectedUser);
  assert.match(node('daily-discoveries-senior').status.textContent, /musique/i);
});

test('caregivers can see discoveries with and without a linked person', async () => {
  const { context, node } = setup();
  context.connectedUser = { id: 'two', role: 'aidant' };
  context.fetch = async () => ({ ok: true, data: { interests: ['animaux'], text: '' } });
  await context.chargerCentresInteret(context.connectedUser);
  for (const role of ['aidant', 'aidant-no-senior']) {
    assert.equal(node(`daily-discoveries-${role}`).hidden, false);
    assert.match(node(`daily-discoveries-${role}`).innerHTML, /Photo du jour/);
  }
});

test('caregivers see the daily photo on today’s summary card and it resets on logout', async () => {
  const { context, node } = setup();
  context.connectedUser = { id: 'two', role: 'aidant' };
  context.fetch = async () => ({ ok: true, data: { interests: ['nature'], text: '' } });
  await context.chargerCentresInteret(context.connectedUser);
  const card = node('aidant-today-card');
  assert.equal(card.classList.contains('has-daily-photo'), true);
  assert.match(card.style.backgroundImage, /riddle-images\/fonds\/.+\.jpg/);
  assert.match(card['aria-label'], /Aujourd’hui —/);
  assert.equal(node('aidant-today-photo-credit').hidden, false);
  assert.equal(node('senior-today-card').classList.contains('has-daily-photo'), false);
  assert.match(source, /<section class="form-card" id="aidant-today-card"[^>]*aria-labelledby="aidant-daily-summary-title"/);
  context.reinitialiserCentresInteret();
  assert.equal(card.classList.contains('has-daily-photo'), false);
  assert.equal(card.style.backgroundImage, '');
  assert.equal(node('aidant-today-photo-credit').hidden, true);
});

test('late responses cannot display one account’s choices in another', async () => {
  const { context, node } = setup();
  let resolve;
  context.fetch = () => new Promise(done => { resolve = done; });
  const load = context.chargerCentresInteret(context.connectedUser);
  context.reinitialiserCentresInteret();
  context.connectedUser = { id: 'two', role: 'aidant' };
  resolve({ ok: true, data: { interests: ['nature'], text: '' } });
  await load;
  assert.equal(context.current(), null);
  assert.equal(node('daily-discoveries-senior').hidden, true);
  assert.equal(node('interests-onboarding-senior').hidden, true);
});

test('recipe preferences affect daily choices without changing the default recipe', () => {
  const nodes = new Map();
  const context = {
    window: { GenerationLiaisonDiscoveryCatalog: catalog, generationLiaisonLocale: () => 'fr-FR', generationLiaisonTranslate: text => text },
    document: { getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, { textContent: '' });
      return nodes.get(id);
    } },
    dateCheckinBienEtre: () => '2026-03-28',
    Date, Math
  };
  const recipeStart = source.indexOf("    let dateRecetteAffichee = '';");
  const recipeEnd = source.indexOf('    function authHeaders(', recipeStart);
  vm.runInNewContext(`let centresInteret = null;
    function centresInteretEffectifs() { return centresInteret; }
    ${source.slice(recipeStart, recipeEnd)}
    globalThis.select = values => { centresInteret = values; dateRecetteAffichee = ''; actualiserRecetteDuJour(); };
  `, context);
  context.select(['sucre']);
  const sweet = nodes.get('senior-recipe-title').textContent;
  assert.ok(['Compote pomme-poire', 'Yaourt aux fruits', 'Bananes à la cannelle', 'Pomme au four'].includes(sweet));
  context.select(['sale']);
  const savoury = nodes.get('senior-recipe-title').textContent;
  assert.notEqual(savoury, sweet);
  assert.notEqual(savoury, 'Compote pomme-poire');
  context.select([]);
  assert.ok(nodes.get('senior-recipe-title').textContent);
});

test('written interests select matching photos and flag unsupported topics', async () => {
  const { context, node } = setup();
  context.fetch = async () => ({ ok: true, data: { interests: [], text: 'chat et piano' } });
  await context.chargerCentresInteret(context.connectedUser);
  const discovery = node('daily-discoveries-senior');
  assert.match(discovery.innerHTML, /riddle-images\/chat.jpg/);
  assert.match(node('senior-today-card').style.backgroundImage, /fonds\/chat.jpg/);
  assert.equal(node('senior-today-photo-credit').hidden, false);
  assert.match(discovery.innerHTML, /Musique du jour/);
  assert.match(discovery.status.textContent, /animaux/);
  context.fetch = async () => ({ ok: true, data: { interests: [], text: '<img src=x onerror=alert(1)> danse' } });
  await context.chargerCentresInteret(context.connectedUser);
  assert.doesNotMatch(discovery.innerHTML, /onerror/);
  assert.match(discovery.status.textContent, /ne proposons pas encore/);
  assert.equal(node('senior-today-card').style.backgroundImage, '');
  assert.equal(node('senior-today-photo-credit').hidden, true);
});

test('the daily background follows the photo, resets on logout and allows content to grow', async () => {
  const { context, node } = setup();
  context.fetch = async () => ({ ok: true, data: { interests: ['nature'], text: '' } });
  await context.chargerCentresInteret(context.connectedUser);
  const card = node('senior-today-card');
  assert.equal(card.classList.contains('has-daily-photo'), true);
  assert.match(card.style.backgroundImage, /riddle-images\/fonds\/.+\.jpg/);
  assert.match(card['aria-label'], /Aujourd’hui —/);
  context.reinitialiserCentresInteret();
  assert.equal(card.classList.contains('has-daily-photo'), false);
  assert.equal(card.style.backgroundImage, '');
  assert.equal(node('senior-today-photo-credit').hidden, true);
  assert.match(source, /:is\(#senior-today-card, #aidant-today-card\)\.has-daily-photo\s*\{[^}]*min-height:\s*290px/);
  assert.match(source, /:is\(#senior-today-card, #aidant-today-card\)\.has-daily-photo\s*\{[^}]*background-size:\s*contain;[^}]*background-repeat:\s*no-repeat/);
  assert.match(source, /:is\(#senior-today-card, #aidant-today-card\)\.has-daily-photo > \.today-inbox-list\s*\{[^}]*max-height:\s*none/);
});

test('daily photos fit narrow and wide screens without cropping', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body><main class="screen-container active"><section class="form-card has-daily-photo" id="senior-today-card"><h2>Aujourd’hui</h2></section><div id="daily-discoveries-senior"><img class="daily-photo" alt="Photo du jour"></div></main></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}`, "document.readyState === 'complete'");
    for (const [width, height] of [[320, 500], [768, 1024], [1440, 900]]) {
      await page.viewport(width, height);
      for (const [imageWidth, imageHeight] of [[400, 800], [800, 400]]) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${imageWidth}" height="${imageHeight}"></svg>`;
        await page.evaluate(`document.querySelector('.daily-photo').src = ${JSON.stringify(`data:image/svg+xml,${encodeURIComponent(svg)}`)}`);
        await page.wait("document.querySelector('.daily-photo').complete && document.querySelector('.daily-photo').naturalWidth > 0");
        const result = await page.evaluate(`(() => {
          const image = document.querySelector('.daily-photo');
          const rect = image.getBoundingClientRect();
          const container = image.parentElement.getBoundingClientRect();
          const card = getComputedStyle(document.getElementById('senior-today-card'));
          return { width: rect.width, height: rect.height, container: container.width,
            fit: getComputedStyle(image).objectFit, background: card.backgroundSize, repeat: card.backgroundRepeat };
        })()`);
        assert.ok(result.width <= result.container + 1 && result.width <= width + 1);
        assert.ok(result.height <= height * 0.5 + 1);
        assert.equal(result.fit, 'contain');
        assert.equal(result.background, 'contain');
        assert.equal(result.repeat, 'no-repeat');
      }
    }
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('written ingredients select recipes containing the requested ingredient', () => {
  const nodes = new Map();
  const context = {
    window: { GenerationLiaisonDiscoveryCatalog: catalog, generationLiaisonLocale: () => 'fr-FR', generationLiaisonTranslate: text => text },
    document: { getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, { textContent: '' });
      return nodes.get(id);
    } },
    dateCheckinBienEtre: () => context.date,
    date: '2026-03-28',
    Date, Math
  };
  const recipeStart = source.indexOf("    let dateRecetteAffichee = '';");
  const recipeEnd = source.indexOf('    function authHeaders(', recipeStart);
  vm.runInNewContext(`${source.slice(recipeStart, recipeEnd)}\n${source.slice(start, end)}
    centresInteret = []; texteInteret = 'pommes';
    actualiserRecetteDuJour();
  `, context);
  for (let day = 0; day < 60; day++) {
    context.actualiserRecetteDuJour();
    assert.match(nodes.get('senior-recipe-title').textContent.toLowerCase(), /pomme/);
    context.date = new Date(Date.parse(`${context.date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  }
});

test('limites, signalement, contraste et orientation sont présents et nettoyés à la déconnexion', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  for (const id of ['settings-limits', 'settings-concern-report', 'high-contrast-toggle', 'reg-guide-q3']) {
    assert.ok(source.includes(`id="${id}"`), id);
  }
  assert.match(source, /appelez le 15 ou le 112/);
  assert.match(source, /'senior-large', 'high-contrast'/);
  assert.match(server, /app\.post\('\/api\/account\/concern-report', requireAuth/);
  assert.match(server, /confirmed !== true/);
  assert.match(server, /app\.get\('\/api\/admin\/concern-reports', requireAuth, requireAdmin/);
});

test('le résumé du carnet exige confirmation, premium et IA active', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const route = server.slice(server.indexOf("app.post('/api/assistant/journal-summary'"));
  const body = route.slice(0, route.indexOf("app.get('/api/assistant/context/today'"));
  assert.match(body, /hasActivePremium/);
  assert.match(body, /confirmed !== true/);
  assert.match(body, /app_ai_settings/);
  assert.match(body, /limitAssistantMessages/);
  assert.match(source, /resumerCarnetLouis\('senior'\)/);
  assert.match(source, /resumerCarnetLouis\('aidant'\)/);
});

test('le résumé du carnet est autorisé pour les comptes établissement et soignant', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.equal(server.split("req.path === '/api/assistant/journal-summary'").length - 1, 2);
  assert.match(source, /resumerCarnetLouis\(prefix\)/);
});

test('daily digest setting is opt-in, loaded on demand and server-backed', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(html, /id="daily-digest-enabled"[^>]*disabled/);
  assert.match(html, /\/api\/account\/daily-digest/);
  assert.match(server, /app\.put\('\/api\/account\/daily-digest'/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'auth.js'), 'utf8'), /daily_digest_enabled BOOLEAN NOT NULL DEFAULT FALSE/);
});

test('daily digest sends only when unread notifications exist and marks the account served', async () => {
  const { sendNextDailyDigest } = require('../daily-digest');
  const run = async (row) => {
    const queries = [];
    const client = {
      query: async (sql, params) => {
        queries.push(sql.trim().split(/\s+/)[0]);
        if (/^SELECT/.test(sql.trim())) return { rows: row ? [row] : [] };
        return { rows: [] };
      },
      release() {}
    };
    const sent = [];
    const result = await sendNextDailyDigest({ connect: async () => client }, async (email, data) => { sent.push({ email, data }); });
    return { result, sent, queries };
  };
  const withUnread = await run({ id: 7, name: 'Ana', email: 'a@example.com', unread: 3, today: '2026-12-10' });
  assert.equal(withUnread.result, true);
  assert.equal(withUnread.sent[0].data.unread, 3);
  assert.equal(withUnread.sent[0].data.idempotencyKey, 'daily-digest-7-2026-12-10');
  assert.ok(withUnread.queries.includes('UPDATE'));
  const none = await run({ id: 8, name: 'Bo', email: 'b@example.com', unread: 0, today: '2026-12-10' });
  assert.equal(none.sent.length, 0);
  assert.ok(none.queries.includes('UPDATE'));
  assert.equal((await run(null)).result, false);
});

test('daily digest retries after the email provider fails', async () => {
  const { sendNextDailyDigest } = require('../daily-digest');
  const queries = [];
  let released = false;
  const client = {
    query: async sql => {
      const statement = sql.trim().split(/\s+/)[0];
      queries.push(statement);
      if (statement === 'SELECT') {
        return { rows: [{ id: 9, name: 'Camille', email: 'c@example.com', unread: 2, today: '2026-12-10' }] };
      }
      return { rows: [] };
    },
    release() { released = true; }
  };
  await assert.rejects(
    sendNextDailyDigest(
      { connect: async () => client },
      async () => { throw new Error('provider unavailable'); }
    ),
    /provider unavailable/
  );
  assert.ok(queries.includes('ROLLBACK'));
  assert.ok(!queries.includes('UPDATE'));
  assert.ok(!queries.includes('COMMIT'));
  assert.equal(released, true);
});
