const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
const personLabelSource = source.slice(source.indexOf('    function libellerPersonne('), source.indexOf('    function afficherAccueilSenior('));

test('caregiver journal and settings use single rounded cards and usable spacing', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const linksStart = source.indexOf('<div id="home-informations-aidant">');
  const links = source.slice(linksStart, source.indexOf('<section class="form-card weather-widget"', linksStart)) + '</div>';
  const careStart = source.indexOf('<section class="form-card" id="aidant-care-card">');
  const care = source.slice(careStart, source.indexOf('</section>', careStart) + '</section>'.length);
  const settingsStart = source.indexOf('<div id="screen-settings"');
  const settings = source.slice(settingsStart, source.indexOf('<div id="screen-agenda"', settingsStart));
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body class="soft-workspace"><div id="screen-aidant" class="screen-container active">${links}${care}</div>${settings}</body></html>`)}`, "document.readyState === 'complete'");
    await page.evaluate("document.querySelectorAll('.local-health-demo-link').forEach(link => { link.hidden = false; }); document.getElementById('aidant-care-details').open = true;");
    assert.equal(await page.evaluate("document.querySelector('#screen-aidant .local-location-demo-link')"), null);
    assert.match(await page.evaluate("document.querySelector('#screen-aidant .local-health-demo-link').textContent"), /Carnet de la personne suivie.*démonstration fictive/);
    assert.match(await page.evaluate("document.querySelector('#aidant-care-details > summary').textContent"), /Carnet de la personne suivie/);
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-care-card')).borderRadius"), '16px');
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#aidant-care-details > summary')).borderTopWidth"), '0px');
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    }
    await page.evaluate("document.getElementById('screen-aidant').classList.remove('active'); document.getElementById('screen-settings').classList.add('active'); document.getElementById('settings-simple-display').style.display = 'block'; document.querySelector('#settings-simple-display > details').open = true; document.querySelector('#settings-accessibility > details').open = true;");
    for (const mode of ['soft-workspace', 'senior-mode', 'senior-mode high-contrast']) {
      await page.evaluate(`document.body.className = ${JSON.stringify(mode)};`);
      for (const width of [320, 1024]) {
        await page.viewport(width, 800);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('settings-simple-display')).borderRadius"), '16px');
        assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#settings-simple-display > details > summary')).borderTopWidth"), '0px');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('senior-large-toggle')).marginTop"), '12px');
        assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
      }
    }
    for (const mode of ['staff-mode soft-workspace', 'establishment-mode soft-workspace']) {
      await page.evaluate(`document.body.className = ${JSON.stringify(mode)};`);
      assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('settings-simple-display')).display"), 'none');
      assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('high-contrast-toggle')).display"), 'none');
    }
  } finally {
    await browser.close();
  }
});

test('professional heading comes first with agenda and health demo side by side', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const start = source.indexOf('<div id="screen-pro"');
  const header = source.slice(start, source.indexOf('<section class="form-card" id="professional-verification-panel"', start));
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body class="soft-workspace">${header}</div></body></html>`)}`, "document.readyState === 'complete'");
    assert.equal(await page.evaluate("document.getElementById('screen-pro').firstElementChild.id"), 'professional-header');
    await page.evaluate("document.getElementById('screen-pro').classList.add('active'); document.getElementById('professional-header').hidden = false; document.querySelector('#pro-home-links .local-health-demo-link').hidden = false");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('professional-header')).backgroundImage"), 'linear-gradient(120deg, rgb(243, 249, 255), rgb(220, 236, 249))');
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#professional-header > h3')).color"), 'rgb(27, 61, 88)');
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      assert.equal(await page.evaluate(`(() => {
        const [agenda, health] = Array.from(document.querySelectorAll('#pro-home-links > a'), link => link.getBoundingClientRect());
        const heading = document.getElementById('professional-header').getBoundingClientRect();
        return health.left >= agenda.right && Math.abs(health.top - agenda.top) < 1 && agenda.top >= heading.bottom &&
          document.documentElement.scrollWidth <= innerWidth;
      })()`), true);
    }
    await page.evaluate("document.getElementById('professional-header').hidden = true");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('professional-header')).display"), 'none');
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#pro-home-links .local-health-demo-link')).display"), 'none');
    assert.notEqual(await page.evaluate("getComputedStyle(document.querySelector('#pro-home-links .public-agenda-link')).display"), 'none');
  } finally {
    await browser.close();
  }
});

test('the followed person appears beside the caregiver greeting', () => {
  const start = source.indexOf('<div class="aidant-greeting">');
  const end = source.indexOf('<div id="home-informations-aidant">', start);
  assert.ok(start >= 0 && end > start);
  const header = source.slice(start, end);
  assert.match(header, /id="welcome-aidant-name"[\s\S]*<\/div>\s*<div class="header-mobile next-visit-card" id="aidant-followed-person"/);
  assert.match(header, /Suivi de <span id="senior-name-aidant">[\s\S]*Espace Proches/);
  assert.match(source, /body\.guardian-mode[^{}]*#aidant-followed-person[^{}]*\{\s*display:\s*none/);
  const home = source.slice(end, source.indexOf('id="aidant-shared-shopping-card"', end));
  assert.match(home, /onclick="ouvrirAgendaPublic\(event\)">Agenda des sorties<\/a>\s*<a class="public-agenda-link local-health-demo-link"/);
});

test('guardian summary loads each authorized profile independently and reports failures', async () => {
  const element = () => ({
    children: [], textContent: '', style: {}, events: {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(name, callback) { this.events[name] = callback; }
  });
  const list = element(), requested = [];
  const context = {
    connectedUser: { id: 'guardian', role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'approved' },
    authenticatedViewRevision: 1, guardianSummaryLoadId: 0, SERVER_URL: '',
    window: { generationLiaisonTranslate: value => value },
    document: {
      getElementById: id => id === 'guardian-summary-list' ? list : {
        options: [{ value: '', text: 'Accueil' }, { value: 'one', text: 'Jeanne' }, { value: 'two', text: 'Louis' }]
      },
      createElement: element
    },
    dateCheckinBienEtre: () => '2026-12-21',
    calendarEventDate: date => date.slice(0, 10),
    calendarEventLabel: event => event.label,
    progressArray: value => value || [],
    authHeaders: () => ({ Authorization: 'session' }),
    readResponse: async response => response,
    fetch: async (url, options) => {
      const profile = options.headers['X-Senior-Profile-Id'];
      requested.push([profile, url]);
      if (profile === 'two' && url.includes('/services/')) throw new Error('offline');
      if (url.includes('/calendar?')) return { events: [{ scheduledAt: '2026-12-21', label: `Rendez-vous ${profile}` }] };
      if (url.includes('/shared-tasks')) return { tasks: [{ title: `Tâche ${profile}`, completed: false }] };
      if (url.includes('/following')) return { visits: [] };
      if (url.includes('/services/')) return { bookings: [{ scheduledAt: '2026-12-21' }, { scheduledAt: '2026-12-21' }] };
      return { checkins: [] };
    }
  };
  const start = source.indexOf('    async function chargerRecapitulatifTuteur()');
  const end = source.indexOf('    function chargerSyntheseSenior()', start);
  vm.runInNewContext(source.slice(start, end), context);
  await context.chargerRecapitulatifTuteur();
  assert.equal(requested.length, 10);
  assert.equal(list.children.length, 2);
  assert.equal(list.children[0].children[0].textContent, 'Jeanne');
  assert.match(list.children[0].children[2].children[0].textContent, /Rendez-vous one/);
  assert.match(list.children[1].children[2].children[1].textContent, /Tâche two/);
  assert.match(list.children[0].children[2].children[2].textContent, /Services du jour : 2/);
  assert.equal(list.children[0].children[2].children.length, 3);
  assert.equal(list.children[1].children[2].children.length, 3);
  assert.match(list.children[1].children[2].children[2].textContent, /Chargement impossible/);
  const pending = [];
  context.fetch = () => new Promise(resolve => pending.push(resolve));
  const stale = context.chargerRecapitulatifTuteur();
  context.connectedUser = { id: 'other', role: 'aidant' };
  context.authenticatedViewRevision++;
  list.replaceChildren();
  pending.forEach(resolve => resolve({}));
  await stale;
  assert.equal(list.children.length, 0);
});

test('guardian messages show only the selected person and ignore late responses', async () => {
  const list = {
    children: [], textContent: '',
    replaceChildren(...children) { this.children = children; this.textContent = ''; },
    append(child) { this.children.push(child); }
  };
  const details = { open: true };
  const pending = new Map();
  const context = {
    connectedUser: { id: 'guardian', role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'approved' },
    activeSeniorProfileId: 'one', authenticatedViewRevision: 1, guardianMessageLoadId: 0,
    document: {
      body: { classList: { contains: () => true } },
      getElementById: id => id === 'guardian-person-messages' ? details : list,
      createElement: () => ({ textContent: '' })
    },
    window: { generationLiaisonTranslate: value => value, generationLiaisonTranslateError: message => message },
    makeTextElement: (_tag, text) => ({ textContent: text }),
    formatDateTime: value => value,
    seniorLinksRequest: async path => path === '/api/messages/contacts'
      ? { contacts: [{ id: 'user-one', seniorProfileId: 'one' }, { id: 'user-two', seniorProfileId: 'two' }] }
      : new Promise(resolve => pending.set(path, resolve))
  };
  const start = source.indexOf('    function sessionPersonneTuteur(');
  const end = source.indexOf('    function ouvrirPagePersonneTuteur(', start);
  vm.runInNewContext(source.slice(start, end), context);
  const first = context.chargerMessagesPersonneTuteur();
  await new Promise(resolve => setImmediate(resolve));
  context.activeSeniorProfileId = 'two';
  const second = context.chargerMessagesPersonneTuteur();
  await new Promise(resolve => setImmediate(resolve));
  pending.get('/api/messages/user-two')({ messages: [{ mine: false, body: 'Message deux', createdAt: 'date' }] });
  await second;
  pending.get('/api/messages/user-one')({ messages: [{ mine: false, body: 'Message privé un', createdAt: 'date' }] });
  await first;
  assert.equal(list.children.length, 1);
  assert.match(list.children[0].textContent, /Message deux/);
  assert.doesNotMatch(list.children[0].textContent, /Message privé un/);
});

test('late wellbeing results cannot appear on another person’s page', async () => {
  const start = source.indexOf('    let sharedCheckinsLoadId = 0;');
  const end = source.indexOf("    document.getElementById('wellbeing-aidant-contacts').addEventListener", start);
  assert.ok(start >= 0 && end > start);
  const container = {
    children: [], textContent: '',
    replaceChildren(...items) { this.children = items; },
    append(...items) { this.children.push(...items); }
  };
  const requests = [];
  const context = {
    connectedUser: { id: 'guardian', role: 'aidant' }, activeSeniorProfileId: 'first',
    authHeaders: () => ({ Authorization: 'session' }),
    document: { getElementById: () => container, createElement: () => ({ append() {} }) },
    window: { generationLiaisonTranslate: value => value, generationLiaisonTranslateError: () => 'Erreur' },
    makeTextElement: (_tag, text) => ({ textContent: text }),
    planningRequest: () => new Promise(resolve => requests.push(resolve))
  };
  vm.runInNewContext(source.slice(start, end), context);
  const first = context.chargerCheckinsPartages();
  context.activeSeniorProfileId = 'second';
  const second = context.chargerCheckinsPartages();
  requests[1]({ checkins: [] });
  await second;
  const displayed = container.children[0].textContent;
  requests[0]({ checkins: [{ seniorName: 'First', response: 'Private', createdAt: '2026-01-01' }] });
  await first;
  assert.equal(container.children[0].textContent, displayed);
});

test('guardian profile card has borders without a colored background', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const accessibility = fs.readFileSync(path.join(__dirname, '..', 'accessibility.css'), 'utf8');
  const start = source.indexOf('<section class="form-card" id="guardian-profiles"');
  const end = source.indexOf('</section>', start) + '</section>'.length;
  assert.ok(start >= 0 && end > start);
  const card = source.slice(start, end).replace(' hidden>', '>');
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}<style>${accessibility}</style></head><body class="guardian-mode soft-workspace"><div id="screen-aidant" class="screen-container active"><div id="guardian-dashboard">${card}</div></div></body></html>`;
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, "document.readyState === 'complete'");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-profiles')).backgroundColor"), 'rgba(255, 255, 255, 0.9)');
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-profiles')).borderLeftColor"), 'rgb(40, 101, 142)');
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-profiles')).borderLeftWidth"), '5px');
    assert.equal(await page.evaluate("document.getElementById('guardian-profiles').getAttribute('aria-label')"), 'Mes personnes accompagnées');
    assert.equal(await page.evaluate("document.querySelector('#guardian-profiles h3, #guardian-profiles > p:not(#guardian-selected-profile)') === null"), true);
    await page.viewport(320, 700);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await page.evaluate("document.body.classList.add('high-contrast')");
    await page.wait("getComputedStyle(document.getElementById('guardian-profiles')).backgroundColor === 'rgb(255, 255, 255)'");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-profiles')).backgroundColor"), 'rgb(255, 255, 255)');
    await page.evaluate("document.body.classList.remove('high-contrast'); document.documentElement.dataset.glHighContrast = 'true'");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-profiles')).backgroundColor"), 'rgb(255, 255, 255)');
  } finally {
    await browser.close();
  }
});

test('guardian shortcuts are full-width with icons while caregiver layout stays unchanged', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const accessibility = fs.readFileSync(path.join(__dirname, '..', 'accessibility.css'), 'utf8');
  const shortcuts = source.slice(source.indexOf('<div id="aidant-shortcuts"'), source.indexOf('<section class="form-card" id="aidant-respite">'));
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}<style>${accessibility}</style></head><body class="guardian-mode soft-workspace"><div id="screen-aidant" class="screen-container active">${shortcuts}</div></body></html>`;
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, "document.readyState === 'complete'");
    await page.evaluate("document.querySelectorAll('#aidant-shortcuts button[hidden]').forEach(button => button.hidden = false)");
    for (const width of [320, 900]) {
      await page.viewport(width, 700);
      assert.equal(await page.evaluate("Array.from(document.querySelectorAll('#aidant-shortcuts button')).every(button => Math.abs(button.getBoundingClientRect().width - document.getElementById('aidant-shortcuts').getBoundingClientRect().width) < 1 && getComputedStyle(button).flexDirection === 'row' && getComputedStyle(button.querySelector('.tile-icon')).display !== 'none')"), true);
      assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    }
    await page.evaluate("document.body.classList.remove('guardian-mode')");
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#aidant-shortcuts button')).flexDirection"), 'column');
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.guardian-shortcut-icon')).display"), 'none');
  } finally {
    await browser.close();
  }
});

test('caregiver services stay below shared tasks and follow profile visibility', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const shortcuts = source.slice(source.indexOf('<div id="aidant-shortcuts"'), source.indexOf('<section class="form-card" id="aidant-respite">'));
  const tileSetup = source.slice(source.indexOf('    function configurerTuilesAidant()'), source.indexOf('    function configurerExplicationsTemporisees()'));
  assert.match(source, /getElementById\('aidant-services-card'\)\.hidden = !hasSenior/);
  assert.equal((source.match(/id="aidant-services-details"/g) || []).length, 1);
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body class="soft-workspace"><main id="screen-aidant" class="screen-container active">${shortcuts}</main><script>${tileSetup} configurerTuilesAidant();</script></body></html>`;
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, "document.readyState === 'complete'");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-services-card')).display"), 'none');
    await page.evaluate("document.querySelectorAll('#aidant-shortcuts > [hidden]').forEach(item => item.hidden = false)");
    assert.equal(await page.evaluate(`(() => {
      const services = getComputedStyle(document.getElementById('aidant-services-card'));
      const agenda = getComputedStyle(document.querySelector('#aidant-shortcuts > button:nth-of-type(2)'));
      return services.backgroundImage === agenda.backgroundImage;
    })()`), true);
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      assert.equal(await page.evaluate(`(() => {
        const tasks = document.getElementById('aidant-tasks-shortcut').getBoundingClientRect();
        const services = document.getElementById('aidant-services-card').getBoundingClientRect();
        return Math.abs(tasks.left - services.left) < 1 && services.top >= tasks.bottom;
      })()`), true);
      await page.evaluate("document.querySelector('#aidant-services-details > summary').click()");
      await page.wait("document.getElementById('aidant-services-card').classList.contains('aidant-tile-open')");
      assert.equal(await page.evaluate("Math.abs(document.getElementById('aidant-services-card').getBoundingClientRect().width - document.getElementById('aidant-shortcuts').getBoundingClientRect().width) < 1"), true);
      await page.evaluate("document.querySelector('#aidant-services-details > summary').click()");
      await page.wait("!document.getElementById('aidant-services-card').classList.contains('aidant-tile-open')");
    }
    await page.viewport(280, 800);
    assert.equal(await page.evaluate("document.getElementById('aidant-tasks-shortcut').nextElementSibling.id"), 'aidant-services-card');
    assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await page.evaluate("document.body.classList.add('guardian-mode', 'guardian-home-no-profile')");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-services-card')).display"), 'none');
    await page.evaluate("document.body.classList.replace('guardian-home-no-profile', 'guardian-profile-open')");
    assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('aidant-services-card')).display"), 'none');
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-tasks-shortcut')).display"), 'none');
    await page.evaluate("document.getElementById('aidant-services-card').hidden = true");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-services-card')).display"), 'none');
  } finally {
    await browser.close();
  }
});

function checkAssociationShortcut(shortcut, role, isLegalGuardian = false) {
  const details = { open: false };
  const section = {};
  const target = {
    setAttribute(name, value) { assert.equal(name, 'tabindex'); assert.equal(value, '-1'); },
    focus() { this.focused = true; },
    scrollIntoView() { this.scrolled = true; }
  };
  const elements = {
    [`settings-${role}-links`]: section,
    [`${role}-links-details`]: details,
    [role === 'senior' ? 'senior-link-management' : isLegalGuardian ? 'aidant-guardian-link-help' : 'aidant-link-form']: target
  };
  let screen;
  const context = {
    connectedUser: { role, isLegalGuardian }, switchScreen: value => { screen = value; },
    getComputedStyle: () => ({ display: 'block' }),
    document: { getElementById: id => elements[id] },
    globalThis: { generationLiaisonScrollBehavior: () => 'instant' }
  };
  const start = source.indexOf('    function ouvrirGestionAssociations()');
  const end = source.indexOf('    function switchScreen(', start);
  vm.runInNewContext(`${source.slice(start, end)}\n${shortcut}`, context);
  assert.equal(screen, 'settings');
  assert.equal(details.open, true);
  assert.equal(target.focused, true);
  assert.equal(target.scrolled, true);
}

test('caregiver profiles and senior and caregiver notification settings start collapsed', () => {
  for (const [sectionId, detailsId, controls] of [
    ['settings-aidant-links', 'aidant-links-details', ['aidant-senior-select', 'aidant-link-form', 'aidant-link-management']],
    ['notification-settings-senior', 'senior-notification-preferences', ['enable-push-button', 'notification-preferences-form']],
    ['notification-settings-aidant', 'aidant-notification-preferences', ['enable-push-button', 'notification-preferences-form', 'aidant-task-reminders']]
  ]) {
    const start = source.indexOf(`id="${sectionId}"`);
    const section = source.slice(start, source.indexOf('</section>', start));
    const match = section.match(new RegExp(`<details([^>]*)id="${detailsId}"([^>]*)>`));
    assert.ok(match, `${detailsId} exists`);
    assert.doesNotMatch(match[1] + match[2], /\bopen\b/);
    for (const control of controls) assert.ok(section.indexOf(control) > match.index);
  }
  const shortcut = source.match(/onclick="([^"]+)">Gérer mes profils accompagnés<\/button>/);
  assert.ok(shortcut);
  checkAssociationShortcut(shortcut[1], 'aidant');
  checkAssociationShortcut(shortcut[1], 'aidant', true);
});

test('both home pages open their own association settings', () => {
  for (const [sectionId, detailsId] of [['senior-home-links', 'senior-links-details'], ['aidant-home-links', 'aidant-links-details']]) {
    const start = source.indexOf(`id="${sectionId}"`);
    assert.ok(start !== -1);
    const section = source.slice(start, source.indexOf('</section>', start));
    const shortcut = section.match(/onclick="([^"]+)"/);
    assert.ok(shortcut);
    checkAssociationShortcut(shortcut[1], sectionId.startsWith('senior') ? 'senior' : 'aidant');
    const settings = source.slice(source.indexOf(`id="settings-${sectionId.startsWith('senior') ? 'senior' : 'aidant'}-links"`));
    assert.match(settings.slice(0, settings.indexOf('</section>')), new RegExp(`<details[^>]*id="${detailsId}"`));
  }
});

test('the senior link prompt reflects active associations and stays current after acceptance', async () => {
  const nodes = new Map();
  const makeNode = () => ({
    children: [], textContent: '', hidden: false,
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, callback) { this[name] = callback; }
  });
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, makeNode());
    return nodes.get(id);
  };
  let result = { links: [], requests: [{ id: 'request', aidant_name: 'Aidant', aidant_email: 'a@example.test' }] };
  const context = {
    connectedUser: { id: 'senior-1', role: 'senior' },
    associationLoadId: 0, associationResponsesPending: new Map(), chargerNotifications: async () => {},
    authHeaders: () => ({ Authorization: 'Bearer test' }),
    document: { getElementById: element, createElement: makeNode },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: (message, fallback) => message || fallback },
    makeTextElement: (tag, text) => Object.assign(makeNode(), { tag, textContent: text }),
    seniorLinksRequest: async (url, options) => {
      if (options?.body?.decision === 'accept') result = { links: [{ aidant_name: 'Aidant', suspended_at: null }], requests: [] };
      return result;
    },
    showToast() {}
  };
  const start = source.indexOf('    async function chargerGestionAssociations()');
  const end = source.indexOf('    let emergencyNumberSelected', start);
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.load = chargerGestionAssociations;`, context);
  await context.load();
  assert.equal(element('senior-home-links').hidden, false);
  const request = element('senior-link-management').children[0];
  await request.children.find(child => child.textContent === 'Accepter').click();
  assert.equal(element('senior-home-links').hidden, true);
  result = { links: [{ aidant_name: 'Aidant', suspended_at: '2026-01-01' }], requests: [] };
  await context.load();
  assert.equal(element('senior-home-links').hidden, false);
  result = { links: [], requests: [] };
  await context.load();
  assert.equal(element('senior-home-links').hidden, false);
  context.seniorLinksRequest = async () => { throw new Error('Connexion impossible'); };
  await context.load();
  assert.match(element('senior-home-links-status').textContent, /Impossible de vérifier/);
  const pending = [];
  context.seniorLinksRequest = () => new Promise(resolve => pending.push(resolve));
  const previous = context.load();
  context.connectedUser = { id: 'senior-2', role: 'senior' };
  const current = context.load();
  pending[1]({ links: [], requests: [] });
  await current;
  pending[0]({ links: [{ aidant_name: 'Ancien aidant', suspended_at: null }], requests: [] });
  await previous;
  assert.equal(element('senior-home-links').hidden, false);
});

test('association decisions cannot be submitted twice while a request is pending', async () => {
  for (const fail of [false, true]) {
    let resolveDecision, rejectDecision;
    const pending = new Promise((resolve, reject) => { resolveDecision = resolve; rejectDecision = reject; });
    const node = () => ({
      children: [], textContent: '', hidden: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(event, callback) { this[event] = callback; }
    });
    const nodes = new Map();
    const element = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
    const requests = [];
    const toasts = [];
    let result = { links: [], requests: [{ id: 'request', aidant_name: 'Aidant', aidant_email: 'a@example.test' }] };
    const context = {
      connectedUser: { id: 'senior', role: 'senior' }, associationLoadId: 0, associationResponsesPending: new Map(), chargerNotifications: async () => {},
      authHeaders: () => ({ Authorization: 'Bearer session' }),
      document: { getElementById: element, createElement: node },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
      seniorLinksRequest: (url, options) => {
        if (!options) return Promise.resolve(result);
        requests.push(options.body.decision);
        return pending;
      },
      showToast: message => toasts.push(message), console: { error() {} }
    };
    const start = source.indexOf('    async function chargerGestionAssociations()');
    const end = source.indexOf("    document.getElementById('local-emergency-form')", start);
    vm.runInNewContext(`${source.slice(start, end)}\nthis.load = chargerGestionAssociations;`, context);
    await context.load();
    const first = element('senior-link-management').children[0].children.slice(1);
    const operation = first[0].click();
    assert.ok(first.every(button => button.disabled));
    await first[1].click();
    await context.load();
    const refreshed = element('senior-link-management').children[0].children.slice(1);
    assert.ok(refreshed.every(button => button.disabled));
    await refreshed[1].click();
    assert.deepEqual(requests, ['accept']);
    if (fail) rejectDecision(new Error('Impossible de répondre'));
    else { result = { links: [], requests: [] }; resolveDecision({}); }
    await operation;
    assert.equal(context.associationResponsesPending.size, 0);
    if (fail) {
      assert.ok(refreshed.every(button => !button.disabled));
      assert.deepEqual(toasts, ['Impossible de répondre']);
    }
  }
});

test('association decisions report success and refresh requests already handled elsewhere', async () => {
  for (const scenario of ['accepted', 'declined', 'refresh-failed', 'already-handled']) {
    const node = () => ({
      children: [], textContent: '', hidden: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(event, callback) { this[event] = callback; }
    });
    const nodes = new Map();
    const element = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
    const toasts = [];
    let loads = 0;
    const context = {
      connectedUser: { id: 'senior', role: 'senior' }, associationLoadId: 0, associationResponsesPending: new Map(), chargerNotifications: async () => {},
      authHeaders: () => ({ Authorization: 'Bearer session' }),
      document: { getElementById: element, createElement: node },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
      seniorLinksRequest: async (url, options) => {
        if (options) {
          if (scenario === 'already-handled') throw Object.assign(new Error('Demande déjà traitée.'), { status: 404 });
          return {};
        }
        loads++;
        if (loads === 2 && scenario === 'refresh-failed') throw new Error('Actualisation impossible.');
        return loads === 1
          ? { links: [], requests: [{ id: 'request', aidant_name: 'Aidant', aidant_email: 'a@example.test' }] }
          : { links: [], requests: [] };
      },
      showToast: (message, success) => toasts.push([message, success]), console: { error() {} }
    };
    const start = source.indexOf('    async function chargerGestionAssociations()');
    const end = source.indexOf("    document.getElementById('local-emergency-form')", start);
    vm.runInNewContext(`${source.slice(start, end)}\nthis.load = chargerGestionAssociations;`, context);
    await context.load();
    const buttons = element('senior-link-management').children[0].children.slice(1);
    await buttons[scenario === 'declined' ? 1 : 0].click();
    assert.equal(loads, 2);
    if (scenario === 'already-handled') {
      assert.deepEqual(toasts, [['Demande déjà traitée.', false]]);
      assert.equal(element('senior-link-management').children[0].textContent, 'Aucune association ou demande en cours.');
    } else {
      assert.deepEqual(toasts, [[scenario === 'declined'
        ? 'Demande d’association refusée.' : 'Demande d’association acceptée.', undefined]]);
      if (scenario === 'refresh-failed') {
        assert.equal(element('senior-link-management').textContent, 'Actualisation impossible.');
        assert.match(element('senior-home-links-status').textContent, /Impossible de vérifier/);
      }
    }
  }
});

test('a late association decision cannot unlock a new session’s decision', async () => {
  let authorization = 'Bearer old';
  const pending = [];
  const node = () => ({
    children: [], textContent: '', hidden: false,
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(event, callback) { this[event] = callback; }
  });
  const nodes = new Map();
  const element = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  const context = {
    connectedUser: { id: 'senior', role: 'senior' }, associationLoadId: 0, associationResponsesPending: new Map(), chargerNotifications: async () => {},
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: element, createElement: node },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
    seniorLinksRequest: (url, options) => options
      ? new Promise(resolve => pending.push(resolve))
      : Promise.resolve({ links: [], requests: [{ id: 'request', aidant_name: 'Aidant', aidant_email: 'a@example.test' }] }),
    showToast() {}, console: { error() {} }
  };
  const start = source.indexOf('    async function chargerGestionAssociations()');
  const end = source.indexOf("    document.getElementById('local-emergency-form')", start);
  vm.runInNewContext(`${source.slice(start, end)}\nthis.load = chargerGestionAssociations;`, context);
  await context.load();
  const old = element('senior-link-management').children[0].children[1].click();
  authorization = 'Bearer new';
  await context.load();
  const currentButtons = element('senior-link-management').children[0].children.slice(1);
  const current = currentButtons[1].click();
  pending[0]({});
  await old;
  assert.ok(currentButtons.every(button => button.disabled));
  assert.equal(context.associationResponsesPending.get('request').authorization, 'Bearer new');
  pending[1]({});
  await current;
  assert.equal(context.associationResponsesPending.size, 0);
});

test('association lists ignore responses from an earlier session of the same account', async () => {
  for (const fail of [false, true]) {
    let authorization = 'Bearer old';
    let resolveRequest;
    let rejectRequest;
    const pending = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
    const nodes = new Map();
    const element = id => {
      if (!nodes.has(id)) nodes.set(id, { textContent: '', hidden: false, replaceChildren() { throw new Error('stale render'); } });
      return nodes.get(id);
    };
    const logs = [];
    const context = {
      connectedUser: { id: 'senior', role: 'senior' }, associationLoadId: 0, associationResponsesPending: new Map(), chargerNotifications: async () => {},
      authHeaders: () => ({ Authorization: authorization }),
      document: { getElementById: element },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      seniorLinksRequest: () => pending, console: { error: (...args) => logs.push(args) }
    };
    const start = source.indexOf('    async function chargerGestionAssociations()');
    const end = source.indexOf("    document.getElementById('local-emergency-form')", start);
    vm.runInNewContext(`${source.slice(start, end)}\nthis.load = chargerGestionAssociations;`, context);
    const loading = context.load();
    authorization = 'Bearer new';
    if (fail) rejectRequest(new Error('old session'));
    else resolveRequest({ links: [{ suspended_at: null }], requests: [] });
    await loading;
    assert.equal(element('senior-home-links').hidden, false);
    assert.equal(element('senior-link-management').textContent, 'Chargement des profils…');
    assert.equal(logs.length, fail ? 1 : 0);
  }
});

test('association actions cannot affect a reconnected session', async () => {
  for (const action of ['accept', 'decline', 'remove', 'confirm']) {
    for (const phase of ['before', 'success', 'failure']) {
      let authorization = 'Bearer old';
      let resolveAction;
      let rejectAction;
      const pending = new Promise((resolve, reject) => { resolveAction = resolve; rejectAction = reject; });
      const node = () => ({
        children: [], textContent: '', hidden: false,
        append(...items) { this.children.push(...items); },
        replaceChildren(...items) { this.children = items; },
        addEventListener(event, callback) { this[event] = callback; }
      });
      const nodes = new Map();
      const element = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
      const requests = [];
      const toasts = [];
      const logs = [];
      const result = action === 'accept' || action === 'decline'
        ? { requests: [{ id: 'request', aidant_name: 'Aidant', aidant_email: 'a@example.test' }], links: [] }
        : { requests: [], links: [{ aidant_name: 'Aidant', aidant_user_id: 'aidant',
          ...(action === 'confirm' ? { removal_id: 'removal', requested_by: 'senior' } : {}) }] };
      const context = {
        connectedUser: { id: 'senior', role: 'senior' }, associationLoadId: 0, associationResponsesPending: new Map(), chargerNotifications: async () => {},
        authHeaders: () => ({ Authorization: authorization }),
        document: { getElementById: element, createElement: node },
        window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message, confirm: () => true },
        makeTextElement: (tag, text) => Object.assign(node(), { tag, textContent: text }),
        seniorLinksRequest: (url, options) => {
          requests.push({ url, options });
          return options ? pending : Promise.resolve(result);
        },
        showToast: message => toasts.push(message), console: { error: (...args) => logs.push(args) }
      };
      const start = source.indexOf('    async function chargerGestionAssociations()');
      const end = source.indexOf("    document.getElementById('local-emergency-form')", start);
      vm.runInNewContext(`${source.slice(start, end)}\nthis.load = chargerGestionAssociations;`, context);
      await context.load();
      const item = element('senior-link-management').children[0];
      const target = action === 'confirm' ? item.children.find(child => child.submit) :
        item.children.find(child => child.textContent === ({ accept: 'Accepter', decline: 'Refuser', remove: 'Demander le retrait' })[action]);
      if (phase === 'before') authorization = 'Bearer new';
      const operation = action === 'confirm' ? target.submit({ preventDefault() {} }) : target.click();
      authorization = 'Bearer new';
      if (phase === 'failure') rejectAction(new Error('old session'));
      else resolveAction({});
      await operation;
      assert.equal(requests.length, phase === 'before' ? 1 : 2);
      assert.deepEqual(toasts, []);
      assert.equal(logs.length, phase === 'failure' ? 1 : 0);
    }
  }
});

test('removal confirmation only reports success to the originating session', async () => {
  for (const reconnect of [false, true]) {
    let authorization = 'Bearer old';
    let finishRefresh;
    let notifyRefreshStarted;
    const refreshStarted = new Promise(resolve => { notifyRefreshStarted = resolve; });
    let loadCount = 0;
    const node = () => ({
      children: [], textContent: '',
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(event, callback) { this[event] = callback; }
    });
    const nodes = new Map();
    const element = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
    const toasts = [];
    const context = {
      connectedUser: { id: 'senior', role: 'senior' }, associationLoadId: 0, associationResponsesPending: new Map(), chargerNotifications: async () => {},
      authHeaders: () => ({ Authorization: authorization }),
      document: { getElementById: element, createElement: node },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      makeTextElement: (tag, text) => Object.assign(node(), { tag, textContent: text }),
      seniorLinksRequest: (url, options) => {
        if (options) return Promise.resolve({});
        if (++loadCount === 1) return Promise.resolve({
          requests: [], links: [{ aidant_name: 'Aidant', removal_id: 'removal', requested_by: 'senior' }]
        });
        return new Promise(resolve => { finishRefresh = resolve; notifyRefreshStarted(); });
      },
      showToast: message => toasts.push(message)
    };
    const start = source.indexOf('    async function chargerGestionAssociations()');
    const end = source.indexOf("    document.getElementById('local-emergency-form')", start);
    vm.runInNewContext(`${source.slice(start, end)}\nthis.load = chargerGestionAssociations;`, context);
    await context.load();
    const form = element('senior-link-management').children[0].children.find(child => child.submit);
    const operation = form.submit({ preventDefault() {} });
    await refreshStarted;
    if (reconnect) authorization = 'Bearer new';
    finishRefresh({ requests: [], links: [] });
    await operation;
    assert.deepEqual(toasts, reconnect ? [] : ['Retrait confirmé.']);
  }
});

test('association request replies cannot change a new session or its pending request', async () => {
  const login = source.slice(source.indexOf('    async function setAuthenticatedView(user)'), source.indexOf('        connectedUser = user;'));
  const logoutStart = source.indexOf('    async function deconnecterUtilisateur(');
  const logout = source.slice(logoutStart, source.indexOf('        connectedUser = null;', logoutStart));
  assert.match(login, /actualiserSessionDemandeAssociation\(user\)/);
  assert.match(logout, /actualiserSessionDemandeAssociation\(null\)/);
  for (const fail of [false, true]) {
    let authorization = 'Bearer old';
    const button = { disabled: false };
    const email = { value: '' };
    const status = { textContent: '' };
    const form = {
      querySelector: () => button,
      addEventListener(event, callback) { this[event] = callback; }
    };
    const elements = { 'aidant-link-form': form, 'aidant-link-email': email, 'aidant-link-status': status };
    const pending = [];
    const logs = [];
    const context = {
      connectedUser: { id: 'aidant', role: 'aidant' }, associationFormSession: null, associationFormRevision: 0,
      authHeaders: () => ({ Authorization: authorization }),
      document: { getElementById: id => elements[id] },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      seniorLinksRequest: (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject })),
      console: { error: (...args) => logs.push(args) }
    };
    const sessionStart = source.indexOf('    function actualiserSessionDemandeAssociation(user)');
    const sessionEnd = source.indexOf('    async function chargerGestionAssociations()', sessionStart);
    const formStart = source.indexOf("        document.getElementById('aidant-link-form').addEventListener('submit'");
    const formEnd = source.indexOf("        document.getElementById('senior-links-refresh')", formStart);
    vm.runInNewContext(`${source.slice(sessionStart, sessionEnd)}\n${source.slice(formStart, formEnd)}\nthis.setSession = actualiserSessionDemandeAssociation;`, context);
    context.setSession(context.connectedUser);
    email.value = 'old@example.test';
    const oldRequest = form.submit({ preventDefault() {}, currentTarget: form });
    context.setSession(context.connectedUser);
    assert.equal(button.disabled, true);
    assert.equal(email.value, 'old@example.test');
    authorization = 'Bearer new';
    context.setSession(context.connectedUser);
    assert.equal(button.disabled, false);
    assert.equal(email.value, '');
    assert.equal(status.textContent, '');
    email.value = 'new@example.test';
    const newRequest = form.submit({ preventDefault() {}, currentTarget: form });
    if (fail) pending[0].reject(new Error('old session'));
    else pending[0].resolve({ message: 'ancienne réponse' });
    await oldRequest;
    assert.equal(button.disabled, true);
    assert.equal(email.value, 'new@example.test');
    assert.equal(status.textContent, 'Envoi de la demande…');
    assert.equal(logs.length, fail ? 1 : 0);
    assert.equal(pending[1].options.body.email, 'new@example.test');
    pending[1].resolve({ message: 'Demande envoyée' });
    await newRequest;
    assert.equal(status.textContent, 'Demande envoyée');
    assert.equal(button.disabled, false);
    assert.equal(email.value, '');
    email.value = 'draft@example.test';
    context.setSession(null);
    assert.equal(email.value, '');
    assert.equal(status.textContent, '');
  }
});

test('association request errors are shown and edited emails are preserved', async () => {
  for (const fail of [false, true]) {
    let complete;
    let reject;
    const button = { disabled: false };
    const email = { value: 'original@example.test' };
    const status = { textContent: '' };
    const form = { querySelector: () => button, addEventListener(event, callback) { this[event] = callback; } };
    const elements = { 'aidant-link-form': form, 'aidant-link-email': email, 'aidant-link-status': status };
    const context = {
      connectedUser: { id: 'aidant', role: 'aidant' }, associationFormRevision: 0,
      authHeaders: () => ({ Authorization: 'Bearer test' }),
      document: { getElementById: id => elements[id] },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      seniorLinksRequest: () => new Promise((resolve, rejectRequest) => { complete = resolve; reject = rejectRequest; })
    };
    const start = source.indexOf("        document.getElementById('aidant-link-form').addEventListener('submit'");
    const end = source.indexOf("        document.getElementById('senior-links-refresh')", start);
    vm.runInNewContext(source.slice(start, end), context);
    const request = form.submit({ preventDefault() {}, currentTarget: form });
    email.value = 'edited@example.test';
    if (fail) reject(new Error('Connexion impossible'));
    else complete({ message: 'Demande envoyée' });
    await request;
    assert.equal(status.textContent, fail ? 'Connexion impossible' : 'Demande envoyée');
    assert.equal(email.value, 'edited@example.test');
    assert.equal(button.disabled, false);
  }
});

test('inclusive account label preserves the existing senior role', () => {
  const registration = source.slice(source.indexOf('id="register-section"'), source.indexOf('id="legal-guardian-verification-panel"'));
  assert.match(registration, /<option value="senior">🧑 Personne accompagnée<\/option>/);
  assert.match(registration, /Nom de la personne accompagnée \(facultatif\)/);
  assert.match(source, /<summary>Mes profils accompagnés<\/summary>/);
  assert.match(source, /Aucune personne accompagnée associée/);
});

test('daily recipe is available to seniors and caregivers with or without a linked person', () => {
  for (const role of ['senior', 'aidant']) {
    const start = source.indexOf(`id="${role}-daily-recipe"`);
    const end = source.indexOf('</section>', start);
    assert.ok(start >= 0 && end > start);
    const section = source.slice(start, end);
    assert.match(section, /Recette du jour/);
    assert.match(section, /<details(?:\s[^>]*)?>\s*<summary/);
    assert.match(section, new RegExp(`id="${role}-recipe-content"`));
    assert.doesNotMatch(section, /senior-full-only/);
  }
  const noSenior = source.slice(source.indexOf('id="aidant-no-senior-panel"'), source.indexOf('id="aidant-senior-content"'));
  assert.match(noSenior, /id="aidant-no-senior-recipe-content"/);
  assert.doesNotMatch(source, /vide-greniers\.org|Brocantes et vide-greniers/);
});

test('the recipe changes each day and is identical across profiles', () => {
  const catalog = require('../discovery-catalog');
  const nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { textContent: '' });
    return nodes.get(id);
  };
  let date = '2026-03-28';
  const context = {
    document: { getElementById: element },
    window: { GenerationLiaisonDiscoveryCatalog: catalog, generationLiaisonLocale: () => 'fr-FR', generationLiaisonTranslate: text => text },
    dateCheckinBienEtre: () => date, Date, Math
  };
  const start = source.indexOf("    let dateRecetteAffichee = '';");
  const end = source.indexOf('    function authHeaders(', start);
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.refresh = actualiserRecetteDuJour;`, context);
  const titles = [];
  for (let day = 0; day <= catalog.recettes.length; day++) {
    context.refresh();
    const title = element('senior-recipe-title').textContent;
    titles.push(title);
    for (const role of ['aidant', 'aidant-no-senior']) {
      assert.equal(element(`${role}-recipe-title`).textContent, title);
      assert.equal(element(`${role}-recipe-content`).textContent, element('senior-recipe-content').textContent);
    }
    assert.match(element('senior-recipe-content').textContent, /Pour 2 personnes/);
    date = new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  }
  assert.equal(new Set(titles.slice(0, catalog.recettes.length)).size, catalog.recettes.length);
  assert.equal(titles[catalog.recettes.length], titles[0]);
});

test('daily caregiver summary shows only current profile data and reports partial failures', async () => {
  const elements = new Map();
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, { textContent: '' });
    return elements.get(id);
  };
  const firstResolvers = [];
  const context = {
    mettreAJourAccueilPersonnalise() {},
    connectedUser: { id: 'user', role: 'aidant' }, activeSeniorProfileId: 'old', aidantSummaryLoadId: 0, aidantSummaryContext: '',
    document: { getElementById },
    window: { generationLiaisonTranslate: value => value, generationLiaisonLocale: () => 'fr-FR' },
    dateCheckinBienEtre: () => '2028-02-29',
    calendarEventLabel: event => event.title,
    calendarEventDate: value => value.slice(0, 10),
    formatDateTime: value => value,
    progressArray: value => value || [],
    stageLabel: value => value,
    Date,
    planningRequest: url => {
      if (context.activeSeniorProfileId === 'old') return new Promise(resolve => { firstResolvers.push(resolve); });
      if (url.startsWith('/api/planning/calendar')) return Promise.resolve({ events: [
        { status: 'pending', title: 'En attente', scheduledAt: '2028-02-29T14:00:00Z' },
        { status: 'scheduled', title: 'Visite prévue', scheduledAt: '2028-02-29T15:00:00Z' },
        { status: 'scheduled', title: 'Autre rendez-vous', scheduledAt: '2028-02-29T16:00:00Z' },
        { status: 'scheduled', title: 'Dernier rendez-vous', scheduledAt: '2028-02-29T17:00:00Z' }
      ] });
      if (url === '/api/shared-tasks') return Promise.resolve({ tasks: [
        { title: 'Acheter du pain', dueDate: '2028-02-29', completed: false, assigned: false },
        { title: 'Ancienne tâche', dueDate: '2028-02-28', completed: false, assigned: true },
        { title: 'Tâche terminée', dueDate: '2028-02-29', completed: true, assigned: false },
        { title: 'Préparer le repas', dueDate: '2028-03-01', completed: false, assigned: false }
      ] });
      if (url === '/api/messages/unread-count') return Promise.reject(new Error('offline'));
      if (url === '/api/notifications') return Promise.resolve({ unreadCount: 2, notifications: [
        { createdAt: '2028-02-29T10:00:00Z', title: 'Nouvelle alerte', message: 'Détail de l’alerte' },
        { createdAt: '2028-02-28T10:00:00Z', title: 'Autre notification', message: 'Détail précédent' }
      ] });
      if (url === '/api/planning/following') return Promise.resolve({ visits: [
        { scheduledAt: '2028-02-29T10:00:00Z', visitType: 'Visite', progress: [
          { type: 'arrived', createdAt: '2028-02-29T10:01:00Z', note: 'Présent' },
          { type: 'completed', createdAt: '2028-02-29T11:00:00Z' },
          { type: 'old', createdAt: '2028-02-28T11:00:00Z' }
        ] }
      ] });
      if (url.startsWith('/api/planning/services/bookings')) return Promise.resolve({ bookings: [{ status: 'requested', scheduledAt: '2028-02-29T10:00:00Z' }, { status: 'cancelled', scheduledAt: '2028-02-29T11:00:00Z' }] });
      if (url === '/api/logs/all') return Promise.resolve([{ created_at: '2028-02-29T10:00:00Z', content: 'Repas reçu' }]);
      if (url === '/api/wellbeing/shared-check-ins') return Promise.resolve({ checkins: [{ createdAt: '2028-02-29T09:00:00Z' }] });
      throw new Error(`Unexpected request: ${url}`);
    }
  };
  const start = source.indexOf('    function etapesIntervenant(visits)');
  const end = source.indexOf('    function afficherProchainRendezVous()', start);
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.loadSummary = chargerSyntheseAidant;`, context);
  const first = context.loadSummary();
  context.activeSeniorProfileId = 'new';
  await context.loadSummary();
  assert.equal(getElementById('aidant-summary-visit').textContent, 'Rendez-vous :\nEn attente\nVisite prévue\nAutre rendez-vous\nDernier rendez-vous');
  assert.equal(getElementById('aidant-summary-tasks').textContent, 'Tâches à faire : 2 · Pour aujourd’hui : 1 · Sans volontaire : 2\n• Acheter du pain · Date prévue : 29/02/2028\n• Préparer le repas · Date prévue : 01/03/2028');
  assert.equal(elements.has('aidant-summary-messages'), false);
  assert.equal(elements.has('aidant-summary-notifications'), false);
  assert.equal(getElementById('aidant-summary-following').textContent,
    '2028-02-29T11:00:00Z · Visite — completed\n2028-02-29T10:01:00Z · Visite — arrived : Présent');
  assert.match(getElementById('aidant-summary-services').textContent, /En attente de réponse : 1 · Annulés : 1/);
  assert.ok(!elements.has('aidant-summary-logs'));
  assert.match(getElementById('aidant-summary-checkins').textContent, / : 1$/);
  firstResolvers.forEach(resolve => resolve({}));
  await first;
  assert.match(getElementById('aidant-summary-tasks').textContent, /Acheter du pain/);
});

test('senior summary uses the calendar and accessible updates without requesting shared check-ins', async () => {
  const elements = new Map();
  const paths = [];
  const context = {
    mettreAJourAccueilPersonnalise() {},
    connectedUser: { id: 'senior', role: 'senior', seniorId: 'profile' },
    activeSeniorProfileId: '', aidantSummaryLoadId: 0, aidantSummaryContext: '',
    document: { getElementById(id) { if (!elements.has(id)) elements.set(id, { textContent: '' }); return elements.get(id); } },
    window: { generationLiaisonTranslate: value => value },
    dateCheckinBienEtre: () => '2028-02-29',
    calendarEventDate: value => value.slice(0, 10),
    calendarEventLabel: event => event.title,
    formatDateTime: value => value,
    progressArray: value => value || [],
    stageLabel: value => value,
    Date,
    planningRequest: async url => {
      paths.push(url);
      if (url.startsWith('/api/planning/calendar')) return { events: [{ title: 'Rendez-vous prévu', scheduledAt: '2028-02-29T10:00:00Z' }] };
      if (url === '/api/shared-tasks') return { tasks: [{ title: 'Faire les courses', completed: false, dueDate: null }] };
      if (url === '/api/messages/unread-count') return { count: 1 };
      if (url === '/api/notifications') return { unreadCount: 0, notifications: [
        { createdAt: '2028-02-29T10:00:00Z', title: 'Alerte senior', message: 'Information reçue' }
      ] };
      if (url === '/api/planning/following') return { visits: [] };
      if (url.startsWith('/api/planning/services/bookings')) return { bookings: [] };
      if (url === '/api/logs/all') return [];
      throw new Error(`Unexpected request: ${url}`);
    }
  };
  const start = source.indexOf('    function etapesIntervenant(visits)');
  const end = source.indexOf('    function afficherProchainRendezVous()', start);
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.loadSummary = chargerSyntheseSenior;`, context);
  await context.loadSummary();
  assert.match(elements.get('senior-summary-visit').textContent, /Rendez-vous prévu/);
  assert.equal(elements.get('senior-summary-tasks').textContent, 'Tâches à faire : 1 · Pour aujourd’hui : 0\n• Faire les courses');
  assert.equal(elements.get('senior-today-tasks').textContent, elements.get('senior-summary-tasks').textContent);
  assert.equal(elements.get('senior-summary-messages').textContent, 'Messages non lus : 1');
  assert.equal(elements.get('senior-summary-notifications').textContent, '');
  assert.equal(elements.get('senior-summary-notifications').hidden, true);
  assert.equal(elements.has('senior-summary-notification-details'), false);
  assert.equal(elements.get('senior-summary-following').hidden, true);
  assert.ok(!elements.has('senior-summary-logs'));
  assert.ok(paths.some(path => path === '/api/planning/calendar?start=2028-02-29&end=2028-03-01'));
  assert.ok(!paths.includes('/api/wellbeing/shared-check-ins'));
});

test('daily summary uses the reader time zone for appointments but keeps other daily data on its existing date', async () => {
  const elements = new Map(), paths = [];
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, { textContent: '' });
    return elements.get(id);
  };
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : ['2028-03-01T01:00:00Z'])); }
  }
  const context = {
    mettreAJourAccueilPersonnalise() {},
    connectedUser: { id: 'senior', role: 'senior', seniorId: 'profile', agendaTimeZone: 'America/New_York' },
    activeSeniorProfileId: '', aidantSummaryLoadId: 0, aidantSummaryContext: '',
    document: { getElementById },
    window: { generationLiaisonTranslate: value => value, generationLiaisonLocale: () => 'fr-FR' },
    dateCheckinBienEtre: () => '2028-03-01',
    formatDateTime: value => value, progressArray: value => value || [], stageLabel: value => value,
    Date: FixedDate, Intl,
    planningRequest: async url => {
      paths.push(url);
      if (url.startsWith('/api/planning/calendar')) return { events: [
        { title: 'Rendez-vous local', kind: 'personal', scheduledAt: '2028-03-01T01:00:00Z' },
        { title: 'Deuxième rendez-vous', kind: 'personal', scheduledAt: '2028-03-01T02:00:00Z' },
        { title: 'Jour suivant', kind: 'personal', scheduledAt: '2028-03-01T05:30:00Z' }
      ] };
      if (url === '/api/shared-tasks') return { tasks: [{ title: 'Tâche du jour', completed: false, dueDate: '2028-03-01' }] };
      if (url === '/api/messages/unread-count') return { count: 0 };
      if (url === '/api/notifications') return { unreadCount: 0 };
      if (url === '/api/planning/following') return { visits: [] };
      if (url.startsWith('/api/planning/services/bookings')) return { bookings: [] };
      throw new Error(`Unexpected request: ${url}`);
    }
  };
  const calendarStart = source.indexOf('    function calendarEventDate(');
  const calendarEnd = source.indexOf('    function etapesIntervenant(', calendarStart);
  const start = source.indexOf('    function etapesIntervenant(visits)');
  const end = source.indexOf('    function afficherProchainRendezVous()', start);
  vm.runInNewContext(source.slice(calendarStart, calendarEnd) + source.slice(start, end), context);
  await context.chargerSyntheseSenior();
  assert.ok(paths.includes('/api/planning/calendar?start=2028-02-29&end=2028-03-01'));
  assert.ok(paths.includes('/api/planning/services/bookings?date=2028-03-01'));
  assert.match(getElementById('senior-summary-visit').textContent, /20:00.*Rendez-vous local/);
  assert.match(getElementById('senior-summary-visit').textContent, /21:00.*Deuxième rendez-vous/);
  assert.doesNotMatch(getElementById('senior-summary-visit').textContent, /Jour suivant/);
  assert.match(getElementById('senior-summary-tasks').textContent, /Pour aujourd’hui : 1/);
});

test('senior today summary removes past dates without deleting data and refreshes across Paris midnight', async () => {
  const elements = new Map();
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, { textContent: '', hidden: false });
    return elements.get(id);
  };
  let today = '2028-02-29';
  let resolveCalendar;
  const paths = [];
  const tasks = [
    { title: 'Hier', completed: false, dueDate: '2028-02-28' },
    { title: 'Aujourd’hui', completed: false, dueDate: '2028-02-29' },
    { title: 'Demain', completed: false, dueDate: '2028-03-01' },
    { title: 'Sans date', completed: false, dueDate: null }
  ];
  const events = [
    { title: 'Hier à Paris', scheduledAt: '2028-02-28T22:30:00Z' },
    { title: 'Aujourd’hui à Paris', scheduledAt: '2028-02-28T23:30:00Z' },
    { title: 'Demain à Paris', scheduledAt: '2028-02-29T23:30:00Z' }
  ];
  const context = {
    mettreAJourAccueilPersonnalise() {},
    connectedUser: { id: 'senior', role: 'senior', seniorId: 'profile' },
    activeSeniorProfileId: '', aidantSummaryLoadId: 0, aidantSummaryContext: '',
    document: { getElementById }, window: { generationLiaisonTranslate: value => value, generationLiaisonLocale: () => 'fr-FR' },
    dateCheckinBienEtre: () => today, calendarEventLabel: event => event.title,
    progressArray: value => value || [], stageLabel: value => value, Date, Intl,
    planningRequest: url => {
      paths.push(url);
      if (url.startsWith('/api/planning/calendar')) {
        if (today === '2028-03-01') return new Promise(resolve => { resolveCalendar = resolve; });
        return Promise.resolve({ events });
      }
      if (url === '/api/shared-tasks') return Promise.resolve({ tasks });
      if (url === '/api/messages/unread-count') return Promise.resolve({ count: 0 });
      if (url === '/api/notifications') return Promise.resolve({ unreadCount: 0 });
      if (url === '/api/planning/following') return Promise.resolve({ visits: [] });
      if (url.startsWith('/api/planning/services/bookings')) {
        return Promise.resolve({ bookings: events.map(event => ({ scheduledAt: event.scheduledAt, status: 'requested' })) });
      }
      throw new Error(`Unexpected request: ${url}`);
    }
  };
  const calendarStart = source.indexOf('    function calendarEventDate(');
  const calendarEnd = source.indexOf('    function calendarEventLabel(', calendarStart);
  const start = source.indexOf('    function etapesIntervenant(visits)');
  const end = source.indexOf('    function afficherProchainRendezVous()', start);
  vm.runInNewContext(`${source.slice(calendarStart, calendarEnd)}\n${source.slice(start, end)}`, context);
  await context.chargerSyntheseSenior();
  assert.equal(getElementById('senior-summary-visit').textContent, 'Rendez-vous :\nAujourd’hui à Paris');
  assert.equal(getElementById('senior-summary-tasks').textContent, 'Tâches à faire : 3 · Pour aujourd’hui : 1\n• Aujourd’hui · Date prévue : 29/02/2028\n• Demain · Date prévue : 01/03/2028\n• Sans date');
  assert.match(getElementById('senior-summary-services').textContent, /Services du jour : 1/);
  assert.equal(tasks.length, 4);
  today = '2028-03-01';
  const pending = context.chargerSyntheseSenior();
  assert.equal(getElementById('senior-summary-visit').textContent, 'Chargement…');
  today = '2028-03-02';
  resolveCalendar({ events });
  await pending;
  assert.equal(getElementById('senior-summary-visit').textContent, 'Rendez-vous : Aucun aujourd’hui.');
  assert.equal(getElementById('senior-summary-services').textContent, '');
  assert.equal(getElementById('senior-summary-tasks').textContent, 'Tâches à faire : 1 · Pour aujourd’hui : 0\n• Sans date');
  assert.ok(paths.includes('/api/planning/calendar?start=2028-03-02&end=2028-03-03'));
  assert.equal(tasks.length, 4);
  assert.match(source, /screen-senior-pro'\)\.classList\.contains\('active'\)\) \{\s*chargerSyntheseSenior\(\);/);
});

test('senior history shows dated appointments and tasks for the previous 30 Paris days', async () => {
  const children = [];
  const list = {
    textContent: '',
    replaceChildren() { children.length = 0; },
    append(child) { children.push(child); }
  };
  const details = { open: true };
  const paths = [];
  let today = '2028-03-01';
  let release;
  const tasks = [
    { title: 'Limite incluse', dueDate: '2028-01-31', completed: true },
    { title: 'Trop ancienne', dueDate: '2028-01-30', completed: false },
    { title: 'Hier', dueDate: '2028-02-29', completed: false },
    { title: 'Ce jour', dueDate: '2028-03-01', completed: false },
    { title: 'Sans date', dueDate: null, completed: false }
  ];
  const events = [
    { title: 'À la limite', scheduledAt: '2028-01-30T23:30:00Z' },
    { title: 'Trop ancien', scheduledAt: '2028-01-30T22:30:00Z' },
    { title: 'Dernier rendez-vous', scheduledAt: '2028-02-28T23:30:00Z' },
    { title: 'Ce jour', scheduledAt: '2028-02-29T23:30:00Z' }
  ];
  const context = {
    connectedUser: { id: 'senior', role: 'senior', seniorId: 'profile' },
    historyLoadId: 0, historyContext: '',
    document: { getElementById: id => id === 'senior-history-details' ? details : list },
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR',
      generationLiaisonFormatDate: (date, options) => new Intl.DateTimeFormat('fr-FR', options).format(date) },
    dateCheckinBienEtre: () => today, calendarEventLabel: event => event.title,
    makeTextElement: (tag, text) => ({ tag, text }), Date, Intl,
    planningRequest: async path => {
      paths.push(path);
      return path.startsWith('/api/planning/calendar') ? { events } : { tasks };
    }
  };
  const calendarStart = source.indexOf('    function calendarEventDate(');
  const calendarEnd = source.indexOf('    function calendarEventLabel(', calendarStart);
  const start = source.indexOf('    async function chargerHistoriqueQuotidien(role)');
  const end = source.indexOf('    function afficherProchainRendezVous()', start);
  vm.runInNewContext(`${source.slice(calendarStart, calendarEnd)}\n${source.slice(start, end)}`, context);
  await context.chargerHistoriqueQuotidien('senior');
  assert.ok(paths.includes('/api/planning/calendar?start=2028-01-31&end=2028-03-01'));
  assert.equal(children.length, 4);
  assert.match(children[0].text, /Hier — À faire/);
  assert.match(children[1].text, /Dernier rendez-vous/);
  assert.ok(children.some(child => /Limite incluse — Terminée/.test(child.text)));
  assert.ok(children.some(child => /À la limite/.test(child.text)));
  assert.ok(children.every(child => !/Trop|Ce jour|Sans date/.test(child.text)));
  assert.equal(tasks.length, 5);
  context.planningRequest = path => path.startsWith('/api/planning/calendar')
    ? Promise.reject(new Error('offline')) : Promise.resolve({ tasks: [] });
  await context.chargerHistoriqueQuotidien('senior');
  assert.equal(children[0].text, 'Impossible de charger l’historique des rendez-vous.');
  context.planningRequest = path => path.startsWith('/api/planning/calendar')
    ? new Promise(resolve => { release = resolve; }) : Promise.resolve({ tasks });
  const pending = context.chargerHistoriqueQuotidien('senior');
  details.open = false;
  children.length = 0;
  release({ events });
  await pending;
  assert.equal(children.length, 0);
  details.open = true;
  today = '2028-03-02';
  context.planningRequest = async path => path.startsWith('/api/planning/calendar') ? { events: [] } : { tasks: [] };
  await context.chargerHistoriqueQuotidien('senior');
  assert.match(children[0].text, /Aucun rendez-vous ou tâche datée/);
});

test('appointment history uses the reader time zone independently of dated tasks', async () => {
  const children = [], paths = [];
  const details = { open: true };
  const list = {
    textContent: '',
    replaceChildren() { children.length = 0; },
    append(child) { children.push(child); }
  };
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : ['2028-03-01T01:00:00Z'])); }
  }
  const context = {
    connectedUser: { id: 'senior', role: 'senior', seniorId: 'profile', agendaTimeZone: 'America/New_York' },
    historyLoadId: 0, historyContext: '',
    document: { getElementById: id => id === 'senior-history-details' ? details : list },
    window: { generationLiaisonTranslate: text => text,
      generationLiaisonFormatDate: (date, options) => new Intl.DateTimeFormat('fr-FR', options).format(date) },
    dateCheckinBienEtre: () => '2028-03-01',
    makeTextElement: (tag, text) => ({ tag, text }), Date: FixedDate, Intl,
    planningRequest: async path => {
      paths.push(path);
      return path.startsWith('/api/planning/calendar') ? { events: [
        { title: 'Hier à New York', kind: 'personal', scheduledAt: '2028-02-29T04:30:00Z' },
        { title: 'Aujourd’hui à New York', kind: 'personal', scheduledAt: '2028-03-01T01:00:00Z' }
      ] } : { tasks: [{ dueDate: '2028-02-29', title: 'Tâche civile', completed: false }] };
    }
  };
  const calendarStart = source.indexOf('    function calendarEventDate(');
  const calendarEnd = source.indexOf('    function etapesIntervenant(', calendarStart);
  const start = source.indexOf('    async function chargerHistoriqueQuotidien(role)');
  const end = source.indexOf('    function afficherProchainRendezVous()', start);
  vm.runInNewContext(source.slice(calendarStart, calendarEnd) + source.slice(start, end), context);
  await context.chargerHistoriqueQuotidien('senior');
  assert.ok(paths.includes('/api/planning/calendar?start=2028-01-30&end=2028-02-29'));
  assert.ok(children.some(child => /23:30.*Hier à New York/.test(child.text)));
  assert.ok(children.some(child => /Tâche civile/.test(child.text)));
  assert.ok(children.every(child => !/Aujourd’hui à New York/.test(child.text)));
});

test('caregiver and professional histories use their authorized tasks and discard old profile responses', async () => {
  const children = [];
  const lists = {
    aidant: { replaceChildren() { children.length = 0; }, append(item) { children.push(item); } },
    pro: { replaceChildren() { children.length = 0; }, append(item) { children.push(item); } }
  };
  const details = { open: true };
  const paths = [];
  let release;
  const context = {
    connectedUser: { id: 'user', role: 'aidant' }, activeSeniorProfileId: 'old',
    historyLoadId: 0, historyContext: '',
    document: { getElementById: id => id.endsWith('-details') ? details : lists[id.split('-')[0]] },
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR',
      generationLiaisonFormatDate: (date, options) => new Intl.DateTimeFormat('fr-FR', options).format(date) },
    dateCheckinBienEtre: () => '2028-03-01',
    calendarEventDate: value => value.slice(0, 10), calendarEventLabel: event => event.title,
    makeTextElement: (tag, text) => ({ tag, text }), Date, Intl,
    planningRequest: path => {
      paths.push(path);
      if (path.startsWith('/api/planning/calendar')) return Promise.resolve({ events: [] });
      if (context.activeSeniorProfileId === 'old') return new Promise(resolve => { release = resolve; });
      return Promise.resolve({ tasks: [{ dueDate: '2028-02-29', title: 'Tâche autorisée', seniorName: 'Camille' }] });
    }
  };
  const start = source.indexOf('    async function chargerHistoriqueQuotidien(role)');
  const end = source.indexOf('    function afficherProchainRendezVous()', start);
  vm.runInNewContext(personLabelSource + source.slice(start, end), context);
  const pending = context.chargerHistoriqueQuotidien('aidant');
  context.activeSeniorProfileId = 'new';
  await context.chargerHistoriqueQuotidien('aidant');
  assert.match(children[0].text, /Tâche autorisée/);
  release({ tasks: [{ dueDate: '2028-02-29', title: 'Ancien profil' }] });
  await pending;
  assert.doesNotMatch(children[0].text, /Ancien profil/);
  assert.ok(paths.includes('/api/shared-tasks'));
  paths.length = 0;
  context.connectedUser = { id: 'professional', role: 'pro' };
  await context.chargerHistoriqueQuotidien('pro');
  assert.ok(paths.includes('/api/intervention-tasks'));
  assert.ok(!paths.includes('/api/shared-tasks'));
  assert.match(children[0].text, /Tâche autorisée — Camille/);
});

test('professional summary uses only professional-accessible data and shows pending requests', async () => {
  const elements = new Map();
  const paths = [];
  let tasks = [
    { title: 'Passée', seniorName: 'Camille', completed: false, dueDate: '2028-02-28' },
    { title: 'Apporter les courses', seniorName: 'Camille', completed: false, dueDate: '2028-02-29' },
    { title: 'Ranger', seniorName: 'Marie', completed: false, dueDate: null },
    { title: 'Terminée', seniorName: 'Marie', completed: true, dueDate: '2028-02-28' }
  ];
  const context = {
    connectedUser: { id: 'pro', role: 'pro', seniorId: 'profile' },
    activeSeniorProfileId: '', aidantSummaryLoadId: 0, aidantSummaryContext: '',
    document: { getElementById(id) { if (!elements.has(id)) elements.set(id, { textContent: '' }); return elements.get(id); } },
    window: { generationLiaisonTranslate: value => value, generationLiaisonLocale: () => 'fr-FR' },
    dateCheckinBienEtre: () => '2028-02-29',
    calendarEventLabel: event => event.title,
    calendarEventDate: value => value.slice(0, 10),
    formatDateTime: value => value,
    progressArray: value => value || [],
    stageLabel: value => value,
    Date,
    planningRequest: async url => {
      paths.push(url);
      if (url.startsWith('/api/planning/calendar')) return { events: [{ title: 'Visite prévue', scheduledAt: '2028-02-29T10:00:00Z' }] };
      if (url === '/api/messages/unread-count') return { count: 1 };
      if (url === '/api/notifications') return { unreadCount: 1, notifications: [
        { createdAt: '2028-02-29T10:00:00Z', title: 'Invitation', message: 'Une visite est proposée' }
      ] };
      if (url.startsWith('/api/planning/services/bookings')) return { bookings: [] };
      if (url === '/api/directory/bookings') return { bookings: [{ status: 'pending' }, { status: 'confirmed' }] };
      if (url === '/api/intervention-tasks') {
        if (tasks === null) throw new Error('Unavailable');
        return { tasks };
      }
      if (url === '/api/planning/today?date=2028-02-29') return { visits: [{
        recipient: { name: 'Personne suivie' }, visitType: 'Visite',
        scheduledAt: '2028-02-29T09:00:00Z', status: 'scheduled',
        progress: [
          { type: 'arrived', createdAt: '2028-02-29T10:00:00Z', note: 'Ma note' },
          { type: 'completed', createdAt: '2028-02-29T11:00:00Z' },
          { type: 'old', createdAt: '2028-02-28T10:00:00Z' }
        ],
        teamProgress: [{ type: 'started', createdAt: '2028-02-29T10:30:00Z', note: 'Note partagée' }],
        teamVisits: [{ scheduledAt: '2028-02-29T12:00:00Z', status: 'planned', note: 'Autre note' }]
      }] };
      throw new Error(`Unexpected request: ${url}`);
    }
  };
  const start = source.indexOf('    function etapesIntervenant(visits)');
  const end = source.indexOf('    function afficherProchainRendezVous()', start);
  vm.runInNewContext(`${personLabelSource}${source.slice(start, end)}\nglobalThis.loadSummary = chargerSynthesePro;`, context);
  await context.loadSummary();
  assert.match(elements.get('pro-summary-visit').textContent, /Visite prévue/);
  assert.equal(elements.get('pro-summary-demands').textContent, 'Demandes de rendez-vous en attente : 1');
  assert.equal(elements.get('pro-summary-tasks').textContent, 'Tâches à faire : 3 · Pour aujourd’hui : 1 · En retard : 1\n• Passée — Camille · Date prévue : 28/02/2028 (En retard)\n• Apporter les courses — Camille · Date prévue : 29/02/2028\n• Ranger — Marie');
  assert.equal(elements.has('pro-summary-notifications'), false);
  assert.match(elements.get('pro-summary-following').textContent, /Visite 1 · Moi — arrived : Ma note/);
  assert.match(elements.get('pro-summary-following').textContent, /Visite 1 · Moi — completed/);
  assert.match(elements.get('pro-summary-following').textContent, /Visite 1 · Collègue — started : Note partagée/);
  assert.match(elements.get('pro-summary-following').textContent, /Visite 1 · Collègue — visit_planned/);
  assert.match(elements.get('pro-summary-following').textContent, /Visite 1 · Moi — visit_in_progress/);
  assert.doesNotMatch(elements.get('pro-summary-following').textContent, /old|Personne suivie|Autre note/);
  assert.ok(!paths.includes('/api/shared-tasks'));
  assert.ok(!paths.includes('/api/wellbeing/shared-check-ins'));
  assert.ok(!paths.includes('/api/planning/following'));
  tasks = [];
  await context.loadSummary();
  assert.equal(elements.get('pro-summary-tasks').textContent, 'Aucune tâche pour le moment.');
  assert.equal(elements.get('pro-summary-tasks').hidden, false);
  tasks = null;
  await context.loadSummary();
  assert.equal(elements.get('pro-summary-tasks').textContent, 'Impossible de charger les tâches.');
});

test('professional journal shows only the supplied assigned visits and their steps', () => {
  const children = [];
  const container = { replaceChildren() { children.length = 0; }, append(item) { children.push(item); } };
  const context = {
    window: { generationLiaisonTranslate: text => text },
    document: {
      getElementById: () => container,
      createElement: tag => ({ tag, children: [], append(...items) { this.children.push(...items); } })
    },
    progressArray: value => value || [],
    formatDateTime: value => value,
    stageLabel: value => value,
    makeTextElement: (tag, text) => ({ tag, text }),
    Date
  };
  const start = source.indexOf('    function afficherJournalIntervenant(visits)');
  const end = source.indexOf('    async function chargerPlanningPro()', start);
  const helperStart = source.indexOf('    function etapesIntervenant(visits)');
  const helperEnd = source.indexOf('    function chargerSyntheseAidant()', helperStart);
  vm.runInNewContext(`${source.slice(helperStart, helperEnd)}${source.slice(start, end)}\nglobalThis.showJournal = afficherJournalIntervenant;`, context);
  context.showJournal([{ recipient: { name: 'Personne suivie' }, visitType: 'Visite', progress: [
    { type: 'arrived', createdAt: '2028-02-29T10:00:00Z', note: 'Présent' },
    { type: 'completed', createdAt: '2028-02-29T11:00:00Z' }
  ], teamProgress: [{ type: 'started', createdAt: '2028-02-29T10:30:00Z', note: 'Note privée' }] }]);
  assert.equal(children[0].children[2].text, 'Visite 1 · Moi — completed');
  assert.equal(children[1].children[2].text, 'Visite 1 · Collègue — started : Note privée');
  assert.equal(children[2].children[2].text, 'Visite 1 · Moi — arrived : Présent');
  context.showJournal([]);
  assert.equal(children[0].text, 'Aucune étape pour les visites de cette date.');
});

test('daily journal sorts shared updates and reports unavailable sources', async () => {
  const children = [];
  const requests = [];
  const container = {
    textContent: '',
    replaceChildren() { children.length = 0; },
    append(item) { children.push(item); }
  };
  const context = {
    connectedUser: { id: 'aidant', role: 'aidant' }, activeSeniorProfileId: 'senior-1', familyJournalRevision: 0, familyJournalPhotoUrls: [],
    window: { generationLiaisonTranslate: value => value },
    document: {
      getElementById: () => container,
      createElement: tag => ({ tag, children: [], setAttribute() {}, append(...items) { this.children.push(...items); } })
    },
    makeTextElement: (tag, text) => ({ tag, text }),
    formatDateTime: value => value,
    dateCheckinBienEtre: () => '2028-01-03',
    stageLabel: value => value,
    progressArray: value => value,
    planningRequest: async path => {
      requests.push(path);
      return path === '/api/logs/all' ? [
        { created_at: '2028-01-01T10:00:00Z', author_id: 2, content: 'Nouvelle familiale' },
        { created_at: '2028-01-02T09:00:00Z', author_id: 3, content: 'Nouvelle professionnelle' },
        { created_at: '2028-01-03T10:00:00Z', author_id: 2, content: 'Nouvelle du jour' }
      ]
      : { visits: [{ visitType: 'Visite', progress: [
        { type: 'arrived', createdAt: '2028-01-02T10:00:00Z', note: 'Présent', authorRole: 'pro' },
        { type: 'completed', createdAt: '2028-01-02T23:30:00Z', authorRole: 'pro' },
        { type: 'future', createdAt: '2028-01-03T23:30:00Z', authorRole: 'pro' }
      ] }] };
    }
  };
  const helperStart = source.indexOf('    function auteurAvecRole(role, name = \'\')');
  const start = source.indexOf('    async function chargerJournalQuotidien(role)');
  const end = source.indexOf('    function configurerAlbumJournal()', start);
  const dateStart = source.indexOf('    function calendarEventDate(');
  const dateEnd = source.indexOf('    function calendarEventLabel(', dateStart);
  vm.runInNewContext(`${source.slice(dateStart, dateEnd)}${source.slice(helperStart, start)}${source.slice(start, end)}\nglobalThis.loadJournal = chargerJournalQuotidien;`, context);
  await context.loadJournal('aidant');
  assert.deepEqual(requests, ['/api/logs/all', '/api/planning/following']);
  assert.equal(children[0].children[0].children[1].children[2].text, '🩺 Soignant · Visite — completed');
  assert.equal(children[1].children[0].children[1].children[2].text, '🩺 Soignant · Visite — arrived : Présent');
  assert.equal(children[2].children[0].children[1].children[2].text, '🩺 Soignant · Nouvelle professionnelle');
  assert.equal(children[3].children[0].children[1].children[2].text, '👨‍👩‍👧‍👦 Famille · Nouvelle familiale');
  assert.equal(children.length, 4);
  context.connectedUser = { id: 'senior', role: 'senior', seniorId: 'senior-1' };
  await context.loadJournal('senior');
  assert.equal(children.length, 3);
  assert.equal(children[0].children[0].children[1].children[2].text, '🩺 Soignant · Visite — arrived : Présent');
  context.connectedUser = { id: 'aidant', role: 'aidant' };
  context.planningRequest = async path => {
    if (path === '/api/logs/all') throw new Error('unavailable');
    return { visits: [] };
  };
  await context.loadJournal('aidant');
  assert.equal(children[0].text, 'Impossible de charger les nouvelles.');
  let release;
  context.planningRequest = path => path === '/api/logs/all'
    ? new Promise(resolve => { release = resolve; })
    : Promise.resolve({ visits: [] });
  const pending = context.loadJournal('aidant');
  context.activeSeniorProfileId = 'senior-2';
  container.replaceChildren();
  release([{ created_at: '2028-01-01T10:00:00Z', content: 'Ancien profil' }]);
  await pending;
  assert.equal(children.length, 0);
});

test('daily journal loads a shared contact photo once and discards late results after a profile change', async () => {
  const revoked = [];
  const requests = [];
  const root = {
    children: [], replaceChildren(...items) { this.children = items; },
    append(...items) { this.children.push(...items); }
  };
  const node = tag => ({
    tag, children: [], isConnected: true,
    setAttribute() {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; }
  });
  let release;
  const context = {
    connectedUser: { id: 'viewer', role: 'aidant' }, activeSeniorProfileId: 'senior-1',
    familyJournalRevision: 0, familyJournalPhotoUrls: [], accountPhotoObjectUrl: null,
    SERVER_URL: 'https://example.test', authHeaders: () => ({ Authorization: 'test' }),
    URL: { createObjectURL: () => 'blob:journal', revokeObjectURL: url => revoked.push(url) },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { status: 200, ok: true, blob: () => new Promise(resolve => { release = resolve; }) };
    },
    document: { getElementById: () => root, createElement: node },
    makeTextElement: (tag, text) => ({ tag, text }), formatDateTime: value => value,
    dateCheckinBienEtre: () => '2028-01-03', calendarEventDate: value => value.slice(0, 10),
    stageLabel: value => value, progressArray: value => value,
    console: { error() {} }, window: { generationLiaisonTranslate: value => value },
    planningRequest: async path => path === '/api/logs/all' ? [
      { created_at: '2028-01-01', author_id: 2, author_name: 'Proche', content: 'Bonjour', author_photo_contact_id: 'contact-1' },
      { created_at: '2028-01-01', author_id: 2, author_name: 'Proche', content: 'À bientôt', author_photo_contact_id: 'contact-1' },
      { created_at: '2028-01-01', author_id: 2, content: 'Sans photo', author_photo_contact_id: null }
    ] : { visits: [] }
  };
  const helperStart = source.indexOf('    function auteurAvecRole(role, name = \'\')');
  const start = source.indexOf('    async function chargerJournalQuotidien(role)');
  const end = source.indexOf('    function configurerAlbumJournal()', start);
  vm.runInNewContext(`${source.slice(helperStart, start)}${source.slice(start, end)}\nglobalThis.loadJournal = chargerJournalQuotidien;`, context);
  await context.loadJournal('aidant');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://example.test/api/contacts/contact-1/photo');
  assert.equal(requests[0].options.cache, 'no-store');
  await new Promise(resolve => setImmediate(resolve));
  release({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(root.children[0].children[0].children[0].children[0].src, 'blob:journal');
  assert.equal(root.children[1].children[0].children[0].children[0].src, 'blob:journal');
  assert.equal(root.children[2].children[0].children[0].textContent, '👤');
  await context.loadJournal('aidant');
  assert.deepEqual(revoked, ['blob:journal']);
  const staleAvatar = root.children[0].children[0].children[0];
  await new Promise(resolve => setImmediate(resolve));
  context.activeSeniorProfileId = 'senior-2';
  release({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(staleAvatar.children.length, 0);
  assert.equal(context.familyJournalPhotoUrls.length, 0);

  context.activeSeniorProfileId = 'senior-1';
  context.planningRequest = async path => path === '/api/logs/all' ? [
    { created_at: '2028-01-01', author_id: 2, content: 'Mon message', author_photo_contact_id: 'viewer' },
    { created_at: '2028-01-01', author_id: 2, content: 'Autre message', author_photo_contact_id: 'viewer' }
  ] : { visits: [] };
  context.fetch = async (url, options) => {
    requests.push({ url, options });
    return { status: 200, ok: true, blob: async () => ({}) };
  };
  context.accountPhotoObjectUrl = 'blob:profile';
  await context.loadJournal('aidant');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.filter(request => request.url.endsWith('/api/account/profile-photo')).length, 1);
  assert.equal(root.children[0].children[0].children[0].children[0].src, 'blob:journal');
  assert.equal(root.children[1].children[0].children[0].children[0].src, 'blob:journal');
  context.URL.revokeObjectURL(context.accountPhotoObjectUrl);
  assert.equal(root.children[0].children[0].children[0].children[0].src, 'blob:journal');
  assert.equal(revoked.includes('blob:journal', 1), false);

  context.fetch = async () => ({ status: 404, ok: false });
  await context.loadJournal('aidant');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(revoked, ['blob:journal', 'blob:profile', 'blob:journal']);
  assert.equal(root.children[0].children[0].children[0].textContent, '👤');
});

test('caregiver explanations use hover on desktop and a labelled touch control', () => {
  assert.match(source, /#aidant-senior-content \.senior-explanation\[data-help-enhanced\] > summary,\s*#screen-senior-pro \.senior-explanation\[data-help-enhanced\] > summary\s*\{\s*display:\s*none;/);
  assert.match(source, /@media \(hover: none\)\s*\{\s*#aidant-senior-content \.senior-explanation\[data-help-enhanced\] > summary\s*\{[^}]*display:\s*inline-flex;[^}]*font-size:\s*1rem;/);
  assert.doesNotMatch(source, /#aidant-senior-content \.senior-explanation\[data-help-enhanced\] > summary::before/);
  assert.match(source, /\.screen-container:not\(#screen-aidant\) \.journal-help\[data-help-enhanced\] > summary::before/);
});

test('daily journal loads older updates, retries failures and discards a stale page', async () => {
  const children = [];
  const container = {
    replaceChildren() { children.length = 0; },
    append(item) { children.push(item); }
  };
  const page = Array.from({ length: 100 }, (_, index) => ({
    id: 100 - index, created_at: '2020-01-01T10:00:00Z',
    author_id: 2, author_name: 'Camille', content: `Note ${index}`
  }));
  let nextPage = async () => { throw new Error('offline'); };
  const context = {
    connectedUser: { id: 'aidant', role: 'aidant' }, activeSeniorProfileId: 'senior-1', familyJournalRevision: 0, familyJournalPhotoUrls: [],
    document: {
      getElementById: () => container,
      createElement: tag => ({ tag, children: [], setAttribute() {}, append(...items) { this.children.push(...items); } })
    },
    makeTextElement: (tag, text) => ({
      tag, text, addEventListener(event, callback) { this[event] = callback; }
    }),
    formatDateTime: value => value,
    dateCheckinBienEtre: () => '2028-01-03',
    calendarEventDate: value => value.slice(0, 10),
    stageLabel: value => value,
    progressArray: value => value,
    console: { error() {} },
    window: { generationLiaisonTranslate: value => value },
    planningRequest: async path => path === '/api/logs/all' ? page
      : path === '/api/planning/following' ? { visits: [] } : nextPage(path)
  };
  const helperStart = source.indexOf('    function auteurAvecRole(role, name = \'\')');
  const start = source.indexOf('    async function chargerJournalQuotidien(role)');
  const end = source.indexOf('    function configurerAlbumJournal()', start);
  vm.runInNewContext(`${source.slice(helperStart, start)}${source.slice(start, end)}\nglobalThis.loadJournal = chargerJournalQuotidien;`, context);
  await context.loadJournal('aidant');
  assert.equal(children[0].children[0].children[1].children[2].text, '👨‍👩‍👧‍👦 Famille · Camille · Note 0');
  await children[100].click();
  assert.match(children[100].text, /Impossible de charger/);
  nextPage = async path => {
    assert.equal(path, '/api/logs/all?before=1');
    return [{ id: 0, created_at: '2019-01-01T10:00:00Z', author_id: 2, content: 'Ancienne' }];
  };
  await children[101].click();
  assert.equal(children.length, 101);
  assert.equal(children[100].children[0].children[1].children[2].text, '👨‍👩‍👧‍👦 Famille · Ancienne');
  await context.loadJournal('aidant');
  let release;
  nextPage = () => new Promise(resolve => { release = resolve; });
  const pending = children[100].click();
  context.activeSeniorProfileId = 'senior-2';
  container.replaceChildren();
  release([{ id: 0, created_at: '2019-01-01T10:00:00Z', content: 'Ancien profil' }]);
  await pending;
  assert.equal(children.length, 0);
});

test('weekly gazette includes only family notes and approved photos from the seven Paris days', async () => {
  const nodes = {};
  function node(tag = 'div') {
    const item = {
      tag, children: [], textContent: '', hidden: false, disabled: false,
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      cloneNode() { return this; }
    };
    Object.defineProperty(item, 'firstElementChild', { get() { return this.children[0]; } });
    if (tag === 'img') Object.defineProperty(item, 'src', {
      set(value) { this._src = value; queueMicrotask(() => this.onload()); },
      get() { return this._src; }
    });
    return item;
  }
  const get = id => nodes[id] ||= node();
  const fetched = [], revoked = [];
  let printCalls = 0;
  const classes = new Set();
  const context = {
    connectedUser: { id: 'aidant', role: 'aidant' }, activeSeniorProfileId: 's1',
    weeklyGazetteRevision: 0, weeklyGazetteUrls: [], SERVER_URL: '',
    document: {
      getElementById: get, createElement: node,
      body: { classList: { add: value => classes.add(value), remove: value => classes.delete(value) } }
    },
    URL: { createObjectURL: () => 'blob:photo', revokeObjectURL: url => revoked.push(url) },
    window: { print: () => { printCalls++; }, generationLiaisonTranslate: value => value },
    dateCheckinBienEtre: () => '2028-04-03',
    formatDateTime: value => value,
    auteurAvecRole: role => String(role),
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    authHeaders: () => ({ Authorization: 'test' }),
    planningRequest: async path => path === '/api/logs/weekly-family'
      ? { start: '2028-03-28', end: '2028-04-03', truncated: false, notes: [
        { created_at: '2028-03-27T22:30:00Z', log_type: 'family_note', content: 'Bonjour', author_id: 2 },
        { created_at: '2028-03-27T21:59:00Z', log_type: 'family_note', content: 'Ancien', author_id: 2 },
        { created_at: '2028-04-03T12:00:00Z', log_type: 'medical_report', content: 'Privé', author_id: 3 },
        { created_at: '2028-04-03T22:01:00Z', log_type: 'family_note', content: 'Futur', author_id: 2 }
      ] } : { photos: [
        { id: 'approved', approved: true, createdAt: '2028-04-03T10:00:00Z', authorName: 'Alice', authorRole: 'aidant' },
        { id: 'pending', approved: false, createdAt: '2028-04-03T10:00:00Z' },
        { id: 'old', approved: true, createdAt: '2028-03-27T10:00:00Z' }
      ] },
    fetch: async (url, options) => {
      fetched.push({ url, options });
      return { ok: true, blob: async () => ({}) };
    },
    queueMicrotask
  };
  const start = source.indexOf('    function reinitialiserGazette()');
  const end = source.indexOf('    function configurerAlbumJournal()', start);
  const dateStart = source.indexOf('    function calendarEventDate(');
  const dateEnd = source.indexOf('    function calendarEventLabel(', dateStart);
  vm.runInNewContext(source.slice(dateStart, dateEnd), context);
  vm.runInNewContext(source.slice(start, end), context);
  await context.preparerGazette('aidant');
  const preview = get('aidant-weekly-preview').children[0];
  const text = JSON.stringify(preview);
  assert.match(text, /Bonjour/);
  assert.doesNotMatch(text, /Ancien|Privé|Futur/);
  assert.equal(fetched.length, 1);
  assert.match(fetched[0].url, /approved/);
  assert.equal(fetched[0].options.cache, 'no-store');
  assert.equal(get('aidant-weekly-print').hidden, false);
  context.imprimerGazette('aidant');
  assert.equal(printCalls, 1);
  assert.equal(classes.has('gazette-printing'), true);
  context.reinitialiserGazette();
  assert.deepEqual(revoked, ['blob:photo']);
  assert.equal(get('aidant-weekly-preview').children.length, 0);
  assert.equal(classes.has('gazette-printing'), false);
  context.planningRequest = async path => path === '/api/logs/weekly-family'
    ? { start: '2028-03-28', end: '2028-04-03', truncated: true, notes: [] }
    : { photos: [] };
  await context.preparerGazette('aidant');
  assert.match(JSON.stringify(get('aidant-weekly-preview').children), /gazette peut être incomplète/);
});

test('weekly gazette rejects failed or stale loads without exposing partial data', async () => {
  const elements = {};
  const get = id => elements[id] ||= {
    children: [], textContent: '', hidden: false, disabled: false,
    replaceChildren(...children) { this.children = children; }
  };
  let release;
  const context = {
    connectedUser: { id: 'aidant', role: 'aidant' }, activeSeniorProfileId: 's1',
    weeklyGazetteRevision: 0, weeklyGazetteUrls: [],
    window: { generationLiaisonTranslate: value => value, generationLiaisonTranslateError: (message, fallback) => message || fallback },
    document: { getElementById: get, body: { classList: { remove() {} } } },
    URL: { revokeObjectURL() {} },
    planningRequest: path => path === '/api/logs/weekly-family'
      ? new Promise(resolve => { release = resolve; })
      : Promise.resolve({ photos: [] })
  };
  const start = source.indexOf('    function reinitialiserGazette()');
  const end = source.indexOf('    function configurerAlbumJournal()', start);
  vm.runInNewContext(source.slice(start, end), context);
  const pending = context.preparerGazette('aidant');
  context.activeSeniorProfileId = 's2';
  context.reinitialiserGazette();
  release([{ content: 'Ancien profil' }]);
  await pending;
  assert.equal(get('aidant-weekly-preview').children.length, 0);
  assert.equal(get('aidant-weekly-print').hidden, true);
  context.planningRequest = async () => { throw new Error('Données indisponibles'); };
  await context.preparerGazette('aidant');
  assert.equal(get('aidant-weekly-status').textContent, 'Données indisponibles');
  assert.equal(get('aidant-weekly-print').hidden, true);
  assert.equal(get('aidant-weekly-prepare').disabled, false);
});

test('the login screen offers a registration button that opens the registration form', () => {
  const login = source.slice(source.indexOf('<form id="login-section"'), source.indexOf('<!-- Bloc Inscription -->'));
  assert.match(login, /<button id="register-open"[^>]*type="button"[^>]*onclick="basculerFormulaire\(true\)"[^>]*>S’inscrire<\/button>/);
  const start = source.indexOf('    function basculerFormulaire(estInscription)');
  const end = source.indexOf('    function afficherChampsInscriptionProfessionnel()', start);
  assert.ok(start >= 0 && end > start);
  const heading = { focus() {} };
  const elements = {
    'login-section': { style: {}, querySelector: () => heading },
    'register-section': { style: {} },
    'reg-step-1': { querySelector: () => heading },
    'reg-location-consent': { checked: false },
    'reg-device-settings-accepted': { checked: false }
  };
  const context = { document: { getElementById: id => elements[id] }, registrationStep: 1,
    registrationTimezoneLoadId: 0, chargerFuseauxInscription() {} };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.toggle = basculerFormulaire;`, context);
  context.toggle(true);
  assert.equal(elements['login-section'].style.display, 'none');
  assert.equal(elements['register-section'].style.display, 'block');
  context.toggle(false);
  assert.equal(elements['login-section'].style.display, 'block');
  assert.equal(elements['register-section'].style.display, 'none');
});

function createView(response) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, {
        id,
        style: {},
        dataset: {},
        value: '',
        textContent: '',
        options: [],
        get selectedOptions() { return this.options.filter(option => option.value === this.value); },
        classList: {
          add: value => classes.add(value),
          remove: value => classes.delete(value),
          contains: value => classes.has(value)
        },
        reset() {},
        querySelector: element,
        attributes: {},
        hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name); },
        setAttribute(name, value) { this.attributes[name] = value; },
        addEventListener() {},
        removeAttribute() {},
        focus(options) { this.focusOptions = options; },
        replaceChildren(...options) { this.options = options; }
      });
    }
    return elements.get(id);
  };
  const calls = [];
  const bodyClasses = new Set();
  const tabDisclosures = [{ open: false }, { open: false }];
  const featureDisclosures = Object.fromEntries(
    ['senior', 'aidant', 'pro', 'more', 'senior-pro', 'settings', 'agenda', 'directory', 'contacts', 'messages']
      .map(screen => [screen, [{ id: `${screen}-feature`, open: false }]])
  );
  const weatherDisclosures = [element('senior-weather-week'), element('aidant-weather-week')];
  const explanation = { open: false };
  const respite = [{ id: 'aidant-respite-details', open: false }];
  for (const [screen, disclosures] of Object.entries(featureDisclosures)) {
    element(`screen-${screen}`).querySelectorAll = () => disclosures.filter(details => details.open);
  }
  const context = {
    console: { error() {} },
    document: {
      body: { classList: {
        toggle(value, enabled) { if (enabled) bodyClasses.add(value); else bodyClasses.delete(value); },
        contains: value => bodyClasses.has(value)
      } },
      activeElement: null,
      getElementById: element,
      createElement: () => element(Symbol()),
      querySelector: selector => selector === '.screen-container.active'
        ? [...elements.values()].find(item => typeof item.id === 'string' && item.id.startsWith('screen-') && item.classList.contains('active')) || null
        : element(selector),
      querySelectorAll: selector => {
        if (selector === '.screen-container details') return [
          ...tabDisclosures, ...Object.values(featureDisclosures).flat(), ...weatherDisclosures, ...respite, explanation
        ];
        if (selector === '.screen-container') return ['senior', 'aidant', 'pro', 'informations-senior', 'informations-aidant', 'informations-pro', 'settings', 'agenda', 'directory', 'contacts', 'messages', 'account-examples'].map(name => element(`screen-${name}`));
        if (selector === '.nav-item') return ['senior', 'aidant', 'pro', 'staff', 'establishment', 'proche', 'settings', 'agenda', 'directory', 'contacts', 'notifications', 'logout'].map(name => element(`nav-${name}`));
        if (selector === '#aidant-respite > details:not(.senior-explanation)') return respite;
        const match = selector.match(/^#screen-(.+) details:not\(\.senior-explanation\)$/);
        if (match) return featureDisclosures[match[1]] || [];
        return [];
      }
    },
    window: { generationLiaisonTranslate: value => value },
    localStorage: { getItem: () => null, removeItem() {}, setItem() {} },
    fetch: async () => response,
    readResponse: async result => {
      if (result.error) throw new Error(result.error);
      return result;
    },
    Option: function Option(text, value) { this.text = text; this.value = value; },
    clearInterval() {},
    setInterval: () => 1,
    dateInputValue: () => '2026-01-01',
    planningRefreshTimer: null,
    announcementRefreshTimer: null,
    announcementLoadId: 0,
    nextVisitLoadId: 0,
    nextVisitEvent: null,
    nextVisitMessage: '',
    connectedUser: null,
    urgentCallUi: { setSession() {} },
    lostPersonUi: { setSession() {} },
    reconcilePendingAndroidLostPersonGrant: async () => {},
    videoCallState: { active: false },
    currentUser: null,
    activeSeniorProfileId: '',
    serviceFamilyLoadIds: { senior: 0, aidant: 0 },
    authenticatedViewRevision: 0,
    directoryLoadId: 0,
    directoryLocationRevision: 0,
    directorySuggestionsRevision: 0,
    associationLoadId: 0,
    establishmentOverviewLoadId: 0,
    establishmentDocumentAuthorization: null,
    establishmentDocumentLoadId: 0,
    wellbeingLoadedDate: null,
    wellbeingLoadId: 0,
    currentWellbeingCheckin: null,
    reinitialiserCheckinBienEtre() {},
    SERVER_URL: '',
    authHeaders: () => ({}),
    afficherAccueilSenior() {},
    reinitialiserPhotosContacts() {},
    reinitialiserPhotoMessages() {},
    reinitialiserProfil() {},
    reinitialiserChoixTablette() {},
    chargerPhotoProfil() {},
    updatePlanningDateTitle() {},
    actualiserReglageOuvertureLouis() {},
    arreterAccueilLouis() {},
    arreterLouisAvecConfirmation() {},
    arreterScanQrCarnet() {},
    careQrRevision: 0,
    fermerAccueilLouis() {},
    effacerApercuLouis() { calls.push('effacerApercuLouis'); },
    stopReadAloud() {},
    interrompreConfirmationVocaleUrgence() {},
    reinitialiserConfirmationUrgence() {},
    actualiserSessionDemandeAssociation() {},
    actualiserSessionPreferencesNotification() {},
    actualiserSessionReglageFuseau() {},
    chargerProfilLouis() {},
    proposerAutorisationsAppareil() {},
    initialiserLocalisationFictive() {},
    proposerSortiePublique() {},
    ouvrirAccueilTuteur() {},
    ouvrirLouisAuDemarrage() {},
    ...Object.fromEntries([
      'chargerNotifications', 'chargerMessagesAdministration', 'chargerPreferencesNotification', 'chargerCorrespondants', 'chargerMessagesSecurite', 'chargerBoiteReception', 'chargerLogs', 'chargerSyntheseAidant', 'chargerSyntheseSenior', 'chargerSynthesePro', 'chargerRecapitulatifTuteur',
      'demanderNotificationsAutomatiquement',
      'chargerCheckinsPartages', 'chargerSuiviPartage', 'chargerConsentements',
      'chargerServicesFamiliaux', 'chargerAnnuaire', 'chargerDirectoryBookings',
      'chargerContacts', 'chargerGestionAssociations', 'chargerDirectoryProfile',
      'chargerPlanningPro', 'chargerPlanningServices', 'chargerLegalGuardianDocuments',
      'chargerProfessionalVerificationDocuments', 'chargerCheckinBienEtre',
      'chargerAssistantConversation', 'chargerProchainRendezVous', 'afficherProchainRendezVous', 'chargerCalendrier', 'chargerPartagesAgenda', 'chargerModificationsGoogle',
      'chargerParametresGooglePlanning', 'reinitialiserPlanningProfessionnel', 'reinitialiserSuiviPartage', 'reinitialiserCalendrier', 'reinitialiserPartagesAgenda', 'reinitialiserTachesPartagees', 'reinitialiserAnnuairePartage', 'chargerAnnuairePartage', 'chargerContactsUtiles', 'chargerTachesPartagees',
      'reinitialiserAlbumJournal', 'chargerAlbumFamilial', 'chargerJournalQuotidien',
      'reinitialiserMeteo', 'chargerMeteo', 'actualiserRecetteDuJour', 'reinitialiserCentresInteret',
      'chargerCentresInteret', 'chargerFavorisDecouvertes', 'afficherDecouvertesDuJour',
      'chargerEtablissement',
      'chargerResidentsSoignant', 'chargerProfilLouisSoignant', 'reinitialiserCarnetEtablissement', 'fermerActionsEtablissement', 'reinitialiserRegistresEtablissement', 'reinitialiserChiffresEtablissement',
      'annulerDicteeMessage', 'annulerDicteeTache', 'annulerPropositionTache', 'annulerPropositionMessage', 'reinitialiserChargementConversationSenior', 'reinitialiserFiltresMessages', 'initialiserLectureSenior', 'initialiserVueSenior', 'initialiserPresentation', 'planifierLectureSenior'
    ].map(name => [name, () => {
      calls.push(name);
      if (name === 'chargerCalendrier' && !context.calendarDate) context.calendarDate = '2026-01-01';
    }])),
    dateCheckinBienEtre: () => '2026-01-01',
    calendarEventDate: () => '2026-01-01',
    agendaTimeZone: () => 'Europe/Paris',
    actualiserFuseauAgenda() {},
    definirVueCalendrier: view => { context.calendarView = view; calls.push('definirVueCalendrier'); },
    calendarView: 'day',
    calendarDate: ''
  };
  const screenStart = source.indexOf('    function fermerDivulgationsEcran(');
  const screenEnd = source.indexOf('    function basculerFormulaire', screenStart);
  const viewStart = source.indexOf('    async function setAuthenticatedView(user)');
  const viewEnd = source.indexOf('    function afficherAccueilSenior(user)', viewStart);
  assert.ok(screenStart >= 0 && screenEnd > screenStart && viewStart >= 0 && viewEnd > viewStart);
  vm.runInNewContext(
    `${source.slice(screenStart, screenEnd)}\n${source.slice(viewStart, viewEnd)}\n` +
      'globalThis.openView = setAuthenticatedView; globalThis.openScreen = switchScreen; globalThis.openAgenda = ouvrirAgenda;',
    context
  );
  return { context, element, calls, bodyClasses, tabDisclosures, featureDisclosures, weatherDisclosures, respite, explanation };
}

test('professional header shows the current account name and clears it on role changes', async () => {
  const headerStart = source.indexOf('<div class="header-mobile" id="professional-header"');
  const header = source.slice(headerStart, source.indexOf('</div>', headerStart));
  assert.match(header, /<h3[^>]*><span id="professional-name"><\/span>/);
  assert.doesNotMatch(header, /Espace intervenants/);
  const { context, element } = createView({ seniors: [] });
  await context.openView({ id: 'pro-one', role: 'pro', name: 'Alex Intervenant', verificationStatus: 'approved' });
  assert.equal(element('professional-name').textContent, 'Alex Intervenant');
  assert.equal(element('professional-header').hidden, false);
  await context.openView({ id: 'pro-two', role: 'pro', firstName: 'Sam', verificationStatus: 'approved' });
  assert.equal(element('professional-name').textContent, 'Sam');
  await context.openView({ id: 'caregiver', role: 'aidant', name: 'Camille Exemple' });
  assert.equal(element('professional-name').textContent, '');
  assert.equal(element('professional-header').hidden, true);
});

test('staff heading uses only the signed-in caregiver name', async () => {
  const { context, element } = createView({ seniors: [] });
  await context.openView({ id: 'staff-one', role: 'staff', name: 'Soignant Exemple' });
  assert.equal(element('staff-name').textContent, 'Soignant Exemple');
  assert.equal(element('staff-header').hidden, false);
  await context.openView({ id: 'staff-two', role: 'staff', name: 'Autre Soignant' });
  assert.equal(element('staff-name').textContent, 'Autre Soignant');
  await context.openView({ id: 'caregiver', role: 'aidant', name: 'Camille Exemple' });
  assert.equal(element('staff-name').textContent, '');
  assert.equal(element('staff-header').hidden, true);
});

test('public outings require a confirmed date and time before preparing a personal appointment', async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', hidden: false, textContent: '', open: false,
      scrollIntoView() {}, focus() {}
    });
    return elements.get(id);
  };
  const location = {
    pathname: '/app-mobile.html', search: '',
    hash: '#sortie=1&titre=Vide-grenier&commune=Auch&jour=2027-06-15'
  };
  const notices = [];
  let allowed = false;
  const context = {
    connectedUser: { id: 'one', role: 'senior' },
    personalEventDraftRevision: 0, uncertainPersonalEventActive: false,
    document: { getElementById: element, querySelector: element },
    window: {
      location, history: { replaceState() { location.hash = ''; } },
      confirm: () => allowed, generationLiaisonTranslate: text => text
    },
    authHeaders: () => ({ Authorization: 'Bearer test' }),
    planningRequest: async (url, options) => ({
      date: options.body.date, time: options.body.time, timeZone: options.body.timeZone
    }),
    URLSearchParams,
    switchScreen: screen => { context.screen = screen; },
    showToast: text => notices.push(text),
    actualiserJourRendezVousSaisi() {
      element('personal-event-start').value = `${element('personal-event-date').value}T${element('personal-event-time').value}`;
    }
  };
  const start = source.indexOf('    let propositionSortiePublique = null;');
  const end = source.indexOf('    async function setAuthenticatedView(user)', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), context);
  context.proposerSortiePublique();
  assert.equal(context.screen, 'agenda');
  assert.equal(element('public-event-date').value, '2027-06-15');
  assert.equal(element('public-event-time').value, '');
  assert.equal(element('public-event-duration').value, '60');
  assert.equal(element('public-event-offer').hidden, false);
  assert.match(element('public-event-offer-description').textContent, /Vide-grenier — Auch/);
  await context.preparerSortiePublique({ preventDefault() {} });
  assert.match(element('public-event-offer-status').textContent, /date et une heure valides/);
  assert.equal(element('personal-event-title').value, '');
  element('public-event-time').value = '14:30';
  for (const duration of ['', '0', '4', '7', '90.5', '1445']) {
    element('public-event-duration').value = duration;
    await context.preparerSortiePublique({ preventDefault() {} });
    assert.match(element('public-event-offer-status').textContent, /Choisissez une durée/);
    assert.equal(element('personal-event-title').value, '');
    assert.equal(element('public-event-offer').hidden, false);
  }
  element('public-event-duration').value = '90';
  element('personal-event-title').value = 'Brouillon existant';
  await context.preparerSortiePublique({ preventDefault() {} });
  assert.equal(element('personal-event-title').value, 'Brouillon existant');
  context.connectedUser = { id: 'two', role: 'senior' };
  allowed = true;
  await context.preparerSortiePublique({ preventDefault() {} });
  assert.equal(element('personal-event-title').value, 'Brouillon existant');
  assert.match(element('public-event-offer-status').textContent, /Reconnectez-vous/);
  context.connectedUser = { id: 'one', role: 'senior' };
  await context.preparerSortiePublique({ preventDefault() {} });
  assert.equal(element('personal-event-title').value, 'Vide-grenier — Auch');
  assert.equal(element('personal-event-start').value, '2027-06-15T14:30');
  assert.equal(element('personal-event-recurrence').value, 'none');
  assert.equal(element('personal-event-duration').value, '90');
  assert.equal(context.personalEventDraftRevision, 1);
  assert.equal(element('public-event-offer').hidden, true);
  assert.equal(location.hash, '');
  assert.match(element('personal-event-message').textContent, /avant de cliquer sur Ajouter/);
  assert.doesNotMatch(element('personal-event-message').textContent, /durée/u);

  location.hash = `#${new URLSearchParams({ sortie: '1', titre: 'x'.repeat(119) + '😀fin', commune: 'Auch', jour: '2027-06-15' })}`;
  context.proposerSortiePublique();
  element('public-event-time').value = '14:30';
  assert.equal(element('public-event-duration').value, '60');
  await context.preparerSortiePublique({ preventDefault() {} });
  assert.equal(element('personal-event-title').value, 'x'.repeat(119));
  assert.match(element('personal-event-message').textContent, /raccourci/);
  location.hash = '#sortie=1&titre=F%C3%AAte&commune=Auch&jour=2027-02-29';
  context.proposerSortiePublique();
  assert.match(notices.pop(), /invalide/);
  assert.equal(location.hash, '');
  location.hash = '#sortie=1&titre=F%C3%AAte&commune=Auch&jour=';
  context.connectedUser = { id: 'pending', role: 'pro', verificationStatus: 'pending' };
  context.proposerSortiePublique();
  assert.match(notices.pop(), /validé/);
  context.connectedUser = { id: 'one', role: 'senior' };
  context.proposerSortiePublique();
  assert.equal(element('public-event-date').value, '');
  assert.equal(element('public-event-time').value, '');
  context.effacerPropositionSortie();
  assert.equal(element('public-event-offer').hidden, true);

  location.hash = '#sortie=1&titre=F%C3%AAte&commune=Auch&jour=2027-06-15';
  context.proposerSortiePublique();
  element('public-event-time').value = '14:30';
  element('personal-event-title').value = 'Brouillon à conserver';
  let resolveConversion;
  context.planningRequest = () => new Promise(resolve => { resolveConversion = resolve; });
  let pending = context.preparerSortiePublique({ preventDefault() {} });
  element('public-event-time').value = '15:30';
  resolveConversion({ date: '2027-06-15', time: '14:30', timeZone: null });
  await pending;
  assert.equal(element('personal-event-title').value, 'Brouillon à conserver');
  assert.match(element('public-event-offer-status').textContent, /a changé/);
  pending = context.preparerSortiePublique({ preventDefault() {} });
  context.connectedUser = { id: 'two', role: 'senior' };
  resolveConversion({ date: '2027-06-15', time: '15:30', timeZone: null });
  await pending;
  assert.equal(element('personal-event-title').value, 'Brouillon à conserver');
});

test('public outings agenda is available from every account and pending verification screen', async () => {
  const linkPattern = /<a class="public-agenda-link" href="https:\/\/lmdjpa-create\.github\.io\/generation-liaison\/\?application=https%3A%2F%2Fgeneration-liaison\.fr" target="_blank" rel="noopener noreferrer" onclick="ouvrirAgendaPublic\(event\)">Agenda des sorties<\/a>/g;
  const links = [...source.matchAll(linkPattern)];
  assert.equal(links.length, 6);
  const position = id => source.indexOf(`id="${id}"`);
  const inRange = (start, end) => links.some(link => link.index > position(start) && link.index < position(end));
  assert.ok(inRange('legal-guardian-verification-panel', 'main-app-senior'));
  assert.ok(inRange('main-app-senior', 'screen-establishment'));
  assert.ok(inRange('screen-establishment', 'screen-staff'));
  assert.ok(inRange('screen-staff', 'screen-aidant'));
  assert.ok(inRange('screen-aidant', 'screen-pro'));
  assert.ok(inRange('screen-pro', 'professional-workspace'));

  for (const [user, screen, panel] of [
    [{ id: 's', role: 'senior' }, 'senior', 'main-app-senior'],
    [{ id: 'a', role: 'aidant' }, 'aidant', null],
    [{ id: 'p', role: 'pro', verificationStatus: 'approved' }, 'pro', 'professional-workspace'],
    [{ id: 'e', role: 'establishment' }, 'establishment', null],
    [{ id: 'c', role: 'staff' }, 'staff', null],
    [{ id: 'g', role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'pending' }, 'senior', 'legal-guardian-verification-panel'],
    [{ id: 'p2', role: 'pro', verificationStatus: 'pending' }, 'pro', 'professional-verification-panel']
  ]) {
    const { context, element } = createView({ seniors: [] });
    await context.openView(user);
    assert.ok(element(`screen-${screen}`).classList.contains('active'), user.id);
    if (panel) assert.equal(element(panel).style.display, 'block', user.id);
  }
});

test('public agenda opens normally on the web and uses the native browser without session data', async () => {
  const start = source.indexOf('    async function ouvrirAgendaPublic(event)');
  const end = source.indexOf('    const SESSION_KEY', start);
  assert.ok(start >= 0 && end > start);
  const opened = [];
  const messages = [];
  let prevented = false;
  const event = {
    currentTarget: { href: 'https://lmdjpa-create.github.io/generation-liaison/' },
    preventDefault() { prevented = true; }
  };
  const context = {
    window: { location: { origin: 'https://generation-liaison.onrender.com' } },
    SERVER_URL: 'https://generation-liaison.onrender.com',
    URL,
    console: { error() {} },
    showToast: (...args) => messages.push(args)
  };
  vm.runInNewContext(source.slice(start, end), context);
  await context.ouvrirAgendaPublic(event);
  assert.equal(prevented, false);
  const webUrl = new URL(event.currentTarget.href);
  assert.equal(webUrl.origin, 'https://lmdjpa-create.github.io');
  assert.deepEqual([...webUrl.searchParams.entries()], [['application', 'https://generation-liaison.onrender.com']]);
  context.window.location.origin = 'https://generation-liaison.fr';
  await context.ouvrirAgendaPublic(event);
  assert.equal(new URL(event.currentTarget.href).searchParams.get('application'), 'https://generation-liaison.fr');

  context.window.location.origin = 'capacitor://localhost';
  context.window.Capacitor = { isNativePlatform: () => true };
  context.window.openExternalPage = async url => opened.push(url);
  await context.ouvrirAgendaPublic(event);
  assert.equal(prevented, true);
  assert.equal(new URL(opened[0]).searchParams.get('application'), 'https://generation-liaison.onrender.com');
  context.SERVER_URL = 'https://attacker.example';
  await context.ouvrirAgendaPublic(event);
  assert.equal(new URL(opened[1]).search, '');

  context.window.openExternalPage = async () => { throw new Error('unavailable'); };
  await context.ouvrirAgendaPublic(event);
  delete context.window.openExternalPage;
  await context.ouvrirAgendaPublic(event);
  assert.equal(messages.length, 2);
  assert.ok(messages.every(([message, success]) => message.includes('Impossible') && success === false));
});

test('native external browser keeps Google Calendar authorization working', async () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'push-client.js'), 'utf8');
  const calls = [];
  const context = {
    window: {},
    Browser: { open: async ({ url }) => calls.push(url) },
    PushNotifications: {}
  };
  vm.runInNewContext(client.replace(/^import .+;\r?$/gm, ''), context);
  const calendarUrl = 'https://accounts.google.com/o/oauth2/auth?state=example';
  await context.window.openCalendarAuthorization(calendarUrl);
  await context.window.openExternalPage('https://lmdjpa-create.github.io/generation-liaison/');
  assert.deepEqual(calls, [calendarUrl, 'https://lmdjpa-create.github.io/generation-liaison/']);
});

test('leaving settings clears the Lia preview without clearing it when opening settings', () => {
  const view = createView({});
  view.context.connectedUser = { id: 'alice', role: 'aidant', isPremium: true };
  view.context.chargerProfilLouisPersonnel = () => {};
  view.context.switchScreen('settings');
  assert.equal(view.calls.includes('effacerApercuLouis'), false);
  view.context.switchScreen('aidant');
  assert.equal(view.calls.includes('effacerApercuLouis'), true);
});

test('older accompanied-profile loads cannot alter a newer authenticated view', async () => {
  for (const change of ['refresh', 'reconnect', 'account']) {
    for (const fail of [false, true]) {
      const { context, element, calls } = createView();
      const pending = [];
      const storage = new Map();
      let authorization = 'Bearer old';
      context.authHeaders = () => ({ Authorization: authorization });
      context.localStorage = {
        getItem: key => storage.get(key) || null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key)
      };
      context.fetch = () => new Promise((resolve, reject) => pending.push({ resolve, reject }));
      const first = context.openView({ id: 'old-user', role: 'aidant' });
      if (change === 'reconnect') authorization = 'Bearer new';
      const second = context.openView({ id: change === 'account' ? 'new-user' : 'old-user', role: 'aidant' });
      assert.equal(element('aidant-services-card').hidden, true);
      pending[1].resolve({ seniors: [{ id: 'new-profile', name: 'Nouveau profil' }] });
      await second;
      assert.equal(element('aidant-services-card').hidden, false);
      const callCount = calls.length;
      const select = element('aidant-senior-select');
      assert.equal(select.value, 'new-profile');
      assert.equal(context.activeSeniorProfileId, 'new-profile');
      if (fail) pending[0].reject(new Error('ancienne requête'));
      else pending[0].resolve({ seniors: [{ id: 'old-profile', name: 'Ancien profil' }] });
      await first;
      assert.equal(context.activeSeniorProfileId, 'new-profile');
      assert.equal(select.value, 'new-profile');
      assert.equal(select.options[0].text, 'Nouveau profil');
      assert.equal(storage.get('generation-liaison-active-senior'), 'new-profile');
      assert.equal(element('senior-name-aidant').textContent, 'Nouveau profil');
      assert.equal(calls.length, callCount);
    }
  }
});

test('old staff and establishment views do not reopen notifications after reconnection', async () => {
  for (const role of ['staff', 'establishment']) {
    const { context } = createView();
    const pending = [];
    let authorization = 'Bearer old';
    let opened = 0;
    let profiles = 0;
    context.authHeaders = () => ({ Authorization: authorization });
    context.window.handlePendingNotification = () => { opened++; };
    context.chargerProfilLouisSoignant = () => { profiles++; };
    context[role === 'staff' ? 'chargerResidentsSoignant' : 'chargerEtablissement'] =
      () => new Promise(resolve => pending.push(resolve));
    const oldView = context.openView({ id: 'user', role });
    authorization = 'Bearer new';
    const newView = context.openView({ id: 'user', role });
    pending[1]();
    await newView;
    pending[0]();
    await oldView;
    assert.equal(opened, 1);
    assert.equal(profiles, role === 'staff' ? 1 : 0);
  }
});

test('example account workspace is read-only and reachable for every signed-in role', () => {
  const screenStart = source.indexOf('<div id="screen-account-examples"');
  const screenEnd = source.indexOf('    const SERVER_URL', screenStart);
  const screen = source.slice(screenStart, screenEnd);
  assert.ok(screenStart >= 0 && screenEnd > screenStart);
  assert.match(screen, /Résidence des Lilas/);
  assert.match(screen, /Marc accompagne Jeanne/);
  assert.match(screen, /Jeanne — personne accompagnée/);
  assert.match(screen, /Camille — Résidence des Lilas/);
  assert.equal((screen.match(/class="account-example-preview(?: account-example-preview--[a-z]+)?"/g) || []).length, 4);
  assert.doesNotMatch(screen, /<form\b/);
  assert.equal((screen.match(/onclick=/g) || []).length, 1, 'only the return-to-home control is interactive');

  for (const role of ['senior', 'aidant', 'pro']) {
    const { context, element, calls } = createView({ seniors: [] });
    context.connectedUser = {
      id: `example-${role}`, role, verificationStatus: 'pending',
      isLegalGuardian: role === 'aidant', guardianVerificationStatus: 'pending'
    };
    context.openScreen('account-examples');
    assert.ok(element('screen-account-examples').classList.contains('active'), role);
    assert.ok(element('nav-settings').classList.contains('active'), role);
    assert.ok(!calls.includes('chargerNotifications'), role);
  }

  const { context, element } = createView({ seniors: [] });
  context.openScreen('account-examples');
  assert.ok(!element('screen-account-examples').classList.contains('active'));
});

test('refreshing the same account keeps shared drafts while account changes clear them', async () => {
  const { context, calls } = createView({ seniors: [] });
  context.reinitialiserConfirmationUrgence = () => calls.push('reinitialiserConfirmationUrgence');
  await context.openView({ id: 'one', role: 'senior', seniorId: 'profile-one' });
  assert.ok(calls.includes('reinitialiserConfirmationUrgence'));
  calls.length = 0;
  await context.openView({ id: 'one', role: 'senior', seniorId: 'profile-one' });
  assert.ok(!calls.includes('reinitialiserSuiviPartage'));
  assert.ok(!calls.includes('reinitialiserConfirmationUrgence'));
  await context.openView({ id: 'two', role: 'senior', seniorId: 'profile-two' });
  assert.ok(calls.includes('reinitialiserSuiviPartage'));
  assert.ok(calls.includes('reinitialiserConfirmationUrgence'));
});

test('leaving the senior screen interrupts emergency voice confirmation', async () => {
  const { context } = createView({ seniors: [] });
  await context.openView({ id: 'one', role: 'senior', seniorId: 'profile-one' });
  let interruptions = 0;
  context.interrompreConfirmationVocaleUrgence = () => { interruptions++; };
  context.openScreen('senior');
  assert.equal(interruptions, 0);
  context.openScreen('settings');
  assert.equal(interruptions, 1);
});

test('screen shortcuts move keyboard focus to the new screen heading', async () => {
  const { context, element } = createView({ seniors: [] });
  context.connectedUser = { id: 'one', role: 'senior' };
  let passwordsHidden = false;
  context.generationLiaisonHideVisiblePasswords = () => { passwordsHidden = true; };
  const previousScreen = element('screen-senior');
  context.document.activeElement = { closest: selector => selector === '.screen-container' ? previousScreen : null };
  context.openScreen('contacts');
  assert.equal(passwordsHidden, true);
  const heading = element('h1, h2');
  assert.equal(heading.attributes.tabindex, '-1');
  assert.equal(heading.focusOptions.preventScroll, true);

  const { context: navigationContext, element: navigationElement } = createView({ seniors: [] });
  navigationContext.connectedUser = { id: 'one', role: 'senior' };
  navigationContext.document.activeElement = { closest: () => null };
  navigationContext.openScreen('contacts');
  assert.equal(navigationElement('h1, h2').focusOptions, undefined);
});

test('establishment accounts open only their dedicated workspace', async () => {
  const { context, element, calls } = createView({ seniors: [] });
  await context.openView({ id: 'director', role: 'establishment' });
  assert.ok(element('screen-establishment').classList.contains('active'));
  assert.equal(element('nav-bar').style.display, 'flex');
  assert.equal(element('nav-establishment').style.display, 'flex');
  assert.equal(element('nav-staff').style.display, 'none');
  assert.equal(element('nav-settings').style.display, 'flex');
  assert.ok(calls.includes('chargerEtablissement'));
  assert.ok(calls.includes('initialiserVueSenior'));
  assert.ok(!calls.includes('chargerNotifications'));
});

test('activating Premium schedules Lia once without repeating it on ordinary account refreshes', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const { context } = createView({ seniors: [] });
    const user = { id: `premium-${role}`, role, verificationStatus: 'approved', isPremium: false };
    await context.openView(user);
    let openings = 0;
    context.ouvrirLouisAuDemarrage = () => { openings++; };
    await context.openView({ ...user, isPremium: true });
    assert.equal(openings, 1, role);
    await context.openView({ ...user, isPremium: true });
    assert.equal(openings, 1, 'Ordinary refresh must not reopen Lia');
  }
});

test('a resident with a temporary password must change it before entering the workspace', async () => {
  const { context, element, calls } = createView({ seniors: [] });
  await context.openView({ id: 'resident', role: 'senior', passwordChangeRequired: true });
  assert.ok(element('screen-resident-password').classList.contains('active'));
  assert.equal(element('nav-bar').style.display, 'none');
  assert.ok(calls.includes('initialiserVueSenior'));
  assert.ok(!calls.includes('chargerNotifications'));
});

test('establishment staff open their restricted workspace', async () => {
  const { context, element, calls } = createView({ seniors: [] });
  await context.openView({ id: 'staff', role: 'staff' });
  assert.ok(element('screen-staff').classList.contains('active'));
  assert.equal(element('nav-bar').style.display, 'flex');
  assert.equal(element('nav-staff').style.display, 'flex');
  assert.equal(element('nav-establishment').style.display, 'none');
  assert.equal(element('nav-settings').style.display, 'flex');
  assert.ok(calls.includes('chargerResidentsSoignant'));
  assert.ok(calls.includes('initialiserVueSenior'));
  assert.ok(!calls.includes('chargerNotifications'));
});

test('switching account roles updates the allowed navigation', async () => {
  const { context, element } = createView({ seniors: [] });
  context.chargerProfilLouisSoignant = () => {};
  for (const role of ['senior', 'staff', 'establishment', 'aidant']) {
    await context.openView({ id: role, role });
    for (const name of ['staff', 'establishment']) {
      assert.equal(element(`nav-${name}`).style.display, name === role ? 'flex' : 'none');
    }
    if (role === 'staff' || role === 'establishment') {
      for (const name of ['senior', 'aidant', 'pro', 'directory', 'proche', 'contacts', 'agenda', 'notifications']) {
        assert.equal(element(`nav-${name}`).style.display, 'none', `${role}: ${name}`);
      }
      context.openScreen('settings');
      assert.ok(element('screen-settings').classList.contains('active'));
      context.openScreen(role);
      assert.ok(element(`screen-${role}`).classList.contains('active'));
    }
  }
});

test('staff sign-in completes and opens Lia while its optional profile is still loading', async () => {
  const user = { id: 'staff', role: 'staff', isPremium: true };
  const { context, element, calls } = createView({ token: 'session-token', user });
  context.sessionRequestPending = false;
  const storage = new Map([['old-user', 'previous account']]);
  context.SESSION_KEY = 'session';
  context.USER_KEY = 'old-user';
  context.localStorage = {
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  };
  let finishLouisProfile;
  context.chargerProfilLouisSoignant = () => new Promise(resolve => {
    calls.push('chargerProfilLouisSoignant');
    finishLouisProfile = resolve;
  });
  context.ouvrirLouisAuDemarrage = () => calls.push('ouvrirLouisAuDemarrage');
  context.window.handlePendingNotification = () => calls.push('handlePendingNotification');
  const start = source.indexOf('    async function requestSession(');
  const end = source.indexOf('    async function deconnecterUtilisateur(', start);
  vm.runInNewContext(source.slice(start, end), context);
  let completed = false;
  const signIn = context.requestSession('/api/auth/login', { email: 'staff@example.test', password: 'test-password' });
  signIn.then(() => { completed = true; }, () => {});
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(completed, true, 'an optional Lia request must not hold up sign-in');
    assert.equal(storage.get('session'), 'session-token');
    assert.equal(storage.has('old-user'), false);
    assert.ok(element('screen-staff').classList.contains('active'));
    assert.ok(calls.includes('chargerProfilLouisSoignant'));
    assert.ok(calls.includes('ouvrirLouisAuDemarrage'));
    assert.ok(calls.includes('handlePendingNotification'));
  } finally {
    finishLouisProfile?.();
    await signIn;
  }
});

test('sections close while navigating and settings remain separate', async () => {
  const { context, tabDisclosures, calls, featureDisclosures, weatherDisclosures, explanation } = createView({ seniors: [] });
  featureDisclosures.senior[0].open = true;
  weatherDisclosures[0].open = true;
  explanation.open = true;
  await context.openView({ id: 'senior', role: 'senior' });
  assert.ok(featureDisclosures.senior.every(details => !details.open));
  assert.ok(weatherDisclosures.every(details => !details.open));
  assert.equal(explanation.open, false);
  assert.ok(tabDisclosures.every(details => !details.open));
  featureDisclosures.senior[0].open = true;
  context.openScreen('agenda');
  assert.ok(featureDisclosures.agenda.every(details => !details.open));
  context.openScreen('senior');
  assert.equal(featureDisclosures.senior[0].open, false);
  calls.length = 0;
  context.openScreen('settings');
  assert.ok(calls.includes('chargerConsentements'));
  await context.openView({ id: 'aidant', role: 'aidant' });
  assert.ok(tabDisclosures.every(details => !details.open));
  assert.equal(featureDisclosures.senior[0].open, false);
});

test('all account roles can reach accessibility inside display settings', async () => {
  assert.match(source, /id="settings-simple-display"[\s\S]*?<summary>Réglages d’affichage<\/summary>[\s\S]*?id="settings-accessibility"[\s\S]*?<summary>Accessibilité : contraste et taille<\/summary>/);
  for (const role of ['senior', 'aidant', 'pro', 'staff', 'establishment']) {
    const view = createView({ seniors: [] });
    await view.context.openView({ id: role, role, verificationStatus: 'approved' });
    assert.equal(view.element('settings-simple-display').style.display, 'block', role);
    view.context.openScreen('settings');
    assert.equal(view.element('screen-settings').classList.contains('active'), true, role);
  }
});

test('an aidant without a linked senior can use account navigation without loading senior data', async () => {
  const { context, element, calls } = createView({ seniors: [] });
  await context.openView({ id: 'aidant', role: 'aidant' });
  assert.equal(element('aidant-home-links').hidden, false);
  assert.equal(element('aidant-no-senior-panel').style.display, 'block');
  assert.equal(element('aidant-senior-content').style.display, 'none');
  assert.equal(element('aidant-services-card').hidden, true);
  assert.equal(element('notification-settings-aidant').style.display, 'block');
  assert.equal(calls.includes('chargerLogs'), false);
  context.openScreen('directory');
  context.openScreen('contacts');
  assert.ok(calls.includes('chargerAnnuaire'));
  assert.ok(calls.includes('chargerContacts'));
});

test('aidant functions retain their content', () => {
  for (const [id, content] of [
    ['aidant-checkins-details', 'aidant-wellbeing-shared'],
    ['aidant-feed-details', 'logs-list'],
    ['aidant-following-details', 'aidant-live-following'],
    ['aidant-team-message-details', 'aidant-person-note-form'],
    ['aidant-services-details', 'aidant-service-area']
  ]) {
    const section = source.match(new RegExp(`<details class="senior-disclosure" id="${id}">([\\s\\S]*?)</section>`));
    assert.ok(section);
    assert.match(section[1], new RegExp(`id="${content}"`));
  }
});

test('each approved role keeps sections and weather closed until selected', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const { context, featureDisclosures, weatherDisclosures, respite } = createView({ seniors: [{ id: 'senior-1', name: 'Profil lié' }] });
    await context.openView({ id: role, role, verificationStatus: 'approved' });
    assert.ok(featureDisclosures[role].every(details => !details.open));
    assert.ok(weatherDisclosures.every(details => !details.open));
    assert.ok(respite.every(details => !details.open));
    for (const screen of ['agenda', 'contacts', 'messages', 'settings', ...(role === 'senior' ? ['more', 'senior-pro', 'directory'] : role === 'aidant' ? ['directory'] : [])]) {
      context.openScreen(screen);
      assert.ok(featureDisclosures[screen].every(details => !details.open));
    }
  }
});

test('senior, caregiver and professional accounts can open contacts', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const { context, element, calls } = createView({});
    await context.openView({
      id: `contacts-${role}`,
      role,
      verificationStatus: 'approved'
    });
    assert.equal(element('nav-contacts').style.display, 'flex', role);
    context.openScreen('contacts');
    assert.ok(calls.includes('chargerContacts'), role);
  }
});

test('returning to an open family section refreshes it without loading closed sections', async () => {
  const { context, element, calls } = createView({ seniors: [{ id: 'senior-1', name: 'Profil lié' }] });
  await context.openView({ id: 'aidant', role: 'aidant' });
  assert.equal(calls.includes('chargerTachesPartagees'), false);
  assert.equal(calls.includes('chargerContactsUtiles'), false);
  assert.equal(calls.includes('chargerAlbumFamilial'), false);
  element('aidant-tasks-details').open = true;
  element('aidant-album-details').open = true;
  calls.length = 0;
  context.openScreen('settings');
  context.openScreen('aidant');
  assert.ok(calls.includes('chargerTachesPartagees'));
  assert.ok(calls.includes('chargerAlbumFamilial'));
  assert.equal(calls.includes('chargerContactsUtiles'), false);
});

test('sharing, senior display and Google synchronization controls are in settings', async () => {
  const settings = source.slice(source.indexOf('<div id="screen-settings"'), source.indexOf('<div id="screen-agenda"'));
  for (const id of ['aidant-consents-details', 'settings-senior-display', 'calendar-google-settings']) {
    assert.match(settings, new RegExp(`id="${id}"`));
  }
  const { context, element, calls } = createView({ seniors: [{ id: 'senior-1', name: 'Profil lié' }] });
  await context.openView({ id: 'aidant', role: 'aidant' });
  context.openScreen('settings');
  assert.equal(element('settings-aidant-consents').hidden, false);
  assert.ok(calls.includes('chargerConsentements'));
  await context.openView({ id: 'pro', role: 'pro', verificationStatus: 'approved' });
  calls.length = 0;
  context.openScreen('settings');
  assert.ok(calls.includes('chargerParametresGooglePlanning'));
  assert.equal(element('settings-aidant-consents').hidden, true);
});

test('key contacts, daily journal and family album stack their icons above the labels', () => {
  for (const [id, label, icon] of [
    ['senior-key-contacts-details', 'Contacts utiles', '🧑‍⚕️'],
    ['aidant-key-contacts-details', 'Contacts utiles', '🧑‍⚕️'],
    ['senior-album-details', 'Album familial', '📷'],
    ['senior-journal-details', 'Journal du quotidien', '📰'],
    ['aidant-album-details', 'Album familial', '📷'],
    ['aidant-journal-details', 'Journal du quotidien', '📰']
  ]) {
    const details = source.indexOf(`id="${id}"`);
    const summaryStart = source.indexOf('<summary>', details);
    const summaryEnd = source.indexOf('</summary>', summaryStart);
    assert.ok(details >= 0 && summaryStart > details && summaryEnd > summaryStart);
    const summary = source.slice(summaryStart, summaryEnd);
    assert.match(summary, new RegExp(`<span class="tile-icon" aria-hidden="true"[^>]*>${icon}</span><span>${label}</span>`));
  }
  assert.match(source, /#aidant-senior-content > \.form-card > \.senior-disclosure:not\(\.senior-explanation\) > summary \{[\s\S]*?flex-direction: column/);
  assert.match(source, /#main-app-senior \.senior-disclosure:not\(\.senior-explanation\) > summary,[\s\S]*?flex-direction: column/);
  assert.match(source, /\.senior-mode \.senior-tab-disclosure > summary \{[\s\S]*?flex-direction: column/);
  assert.match(source, /\.senior-mode #senior-album-details > summary,[\s\S]*?min-height: 132px;[\s\S]*?justify-content: center/);
});

test('aidant shortcuts pair notifications, agenda and accompanied profiles without duplicate controls', () => {
  const aidant = source.slice(source.indexOf('<div id="screen-aidant"'), source.indexOf('<!-- 🩺 3.'));
  const shortcuts = aidant.match(/<div id="aidant-shortcuts"[\s\S]*?<\/div>/);
  assert.ok(shortcuts);
  assert.match(shortcuts[0], /onclick="ouvrirNotifications\(\)"/);
  assert.match(shortcuts[0], /onclick="ouvrirAgenda\(\)"/);
  assert.match(shortcuts[0], /onclick="ouvrirGestionAssociations\(\)"/);
  assert.match(shortcuts[0], /<span>Profils accompagnés<\/span>/);
  const regularAidant = aidant
    .replace(/<section class="form-card" id="guardian-person-page"[\s\S]*?<\/section>/, '')
    .replace(/<div id="guardian-dashboard">[\s\S]*?<\/section>\s*<\/div>/, '');
  assert.equal((regularAidant.match(/onclick="ouvrirAgenda\(\)"/g) || []).length, 1);
});

test('changing the accompanied person is clearly labelled in settings only', () => {
  const aidant = source.slice(source.indexOf('<div id="screen-aidant"'), source.indexOf('<!-- 🩺 3.'));
  const settings = source.slice(source.indexOf('<div id="screen-settings"'), source.indexOf('<div id="screen-agenda"'));
  assert.doesNotMatch(aidant, /id="aidant-senior-select"/);
  assert.match(settings, /<label for="aidant-senior-select">Changer de personne accompagnée<\/label>\s*<select id="aidant-senior-select"/);
  for (const id of ['agenda-change-senior', 'directory-change-senior']) {
    assert.doesNotMatch(source, new RegExp(`id="${id}"`));
  }
});

test('agenda and directory still show the selected accompanied person', async () => {
  const { context, element } = createView({ seniors: [{ id: 'senior-1', name: 'Jeanne' }] });
  await context.openView({ id: 'aidant', role: 'aidant' });
  for (const screen of ['agenda', 'directory']) {
    context.openScreen(screen);
    assert.equal(element(`${screen}-senior-context`).textContent, 'Personne accompagnée : Jeanne');
    assert.equal(element(`${screen}-senior-context`).hidden, false);
  }
});

test('sign out is in settings rather than the navigation bar', () => {
  const nav = source.slice(source.indexOf('<nav class="nav-bar"'), source.indexOf('</nav>', source.indexOf('<nav class="nav-bar"')));
  const settings = source.slice(source.indexOf('<div id="screen-settings"'), source.indexOf('<div id="screen-agenda"'));
  assert.doesNotMatch(nav, /deconnecterUtilisateur/);
  assert.match(settings, /id="settings-logout"[^>]*onclick="deconnecterUtilisateur\(\)"/);
  assert.match(source, /id="legal-guardian-logout"/);
});

test('aidant sections expand to full-width tiles and collapse again', () => {
  const classes = new Set();
  const details = {
    open: false,
    parentElement: { classList: { toggle(name, enabled) {
      if (enabled) classes.add(name); else classes.delete(name);
    } } },
    addEventListener(name, handler) { this[name] = handler; }
  };
  const start = source.indexOf('    function configurerTuilesAidant()');
  const end = source.indexOf('    async function initApp()', start);
  assert.ok(start >= 0 && end > start);
  const context = { document: { querySelectorAll: () => [details] } };
  vm.runInNewContext(`${source.slice(start, end)}\nconfigurerTuilesAidant();`, context);
  assert.equal(classes.has('aidant-tile-open'), false);
  details.open = true;
  details.toggle();
  assert.equal(classes.has('aidant-tile-open'), true);
  details.open = false;
  details.toggle();
  assert.equal(classes.has('aidant-tile-open'), false);
});

test('a failed senior-profile request is not presented as an empty association list', async () => {
  const { context, element } = createView({ error: 'Network error' });
  await context.openView({ id: 'aidant', role: 'aidant' });
  assert.equal(element('aidant-no-senior-panel').style.display, 'block');
  assert.equal(element('aidant-senior-content').style.display, 'none');
  assert.equal(element('aidant-services-card').hidden, true);
  assert.equal(element('aidant-daily-summary').hidden, true);
  assert.equal(element('aidant-home-links').hidden, true);
  assert.match(element('aidant-senior-status').textContent, /Impossible de charger/);
});

test('an aidant with a linked senior still opens the selected senior workspace', async () => {
  const { context, element, calls } = createView({ seniors: [{ id: 'senior-1', name: 'Profil lié' }] });
  await context.openView({ id: 'aidant', role: 'aidant', seniorName: 'Ancien profil' });
  assert.equal(element('aidant-home-links').hidden, true);
  assert.equal(element('aidant-no-senior-panel').style.display, 'none');
  assert.equal(element('aidant-senior-content').style.display, 'grid');
  assert.equal(element('aidant-services-card').hidden, false);
  assert.equal(element('aidant-daily-summary').hidden, false);
  assert.equal(element('senior-name-aidant').textContent, 'Profil lié');
  assert.ok(calls.includes('chargerLogs'));
});

test('daily information and weather are open at the start of each home', () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const home = source.indexOf(`<div id="screen-${role}"`);
    const info = source.indexOf(`id="home-informations-${role}"`, home);
    const inbox = source.indexOf(`id="${role}-today-inbox"`, info);
    assert.ok(home >= 0 && info > home && inbox > info);
    assert.match(source.slice(info, inbox), /<h2>Mes informations du jour<\/h2>/);
    assert.doesNotMatch(source.slice(info, inbox), /Réglages|Se déconnecter/);
    assert.doesNotMatch(source, new RegExp(`onclick="switchScreen\\('informations-${role}'\\)"`));
    if (role !== 'pro') {
      const weather = source.indexOf(`id="${role}-weather-card"`, info);
      assert.ok(weather > info && weather < inbox);
    }
  }
  const start = source.indexOf('<div id="screen-aidant"');
  const summary = source.indexOf('id="aidant-daily-summary"', start);
  assert.match(source.slice(summary, source.indexOf('>', summary)), /\bhidden\b/);
});

test('legacy daily information links open only the current role home', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const { context, element, calls } = createView({ seniors: [{ id: 'senior-1', name: 'Profil lié' }] });
    await context.openView({ id: role, role, verificationStatus: 'approved' });
    calls.length = 0;
    context.openScreen(`informations-${role}`);
    assert.ok(element(`screen-${role}`).classList.contains('active'));
    assert.ok(calls.includes({ senior: 'chargerProchainRendezVous', aidant: 'chargerSyntheseAidant', pro: 'chargerSynthesePro' }[role]));
    context.openScreen(`informations-${role === 'senior' ? 'pro' : 'senior'}`);
    assert.ok(element(`screen-${role}`).classList.contains('active'));
    context.openScreen(role);
    assert.ok(element(`screen-${role}`).classList.contains('active'));
  }
});

test('today shows received messages without a separate unread counter', () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const start = source.indexOf(`<div id="home-informations-${role}"`);
    const end = source.indexOf(role === 'senior' ? '<section class="form-card" id="senior-home-links"' : role === 'aidant'
      ? '<section class="form-card" id="aidant-home-links"' : '<section class="form-card" id="pro-workspace-information"', start);
    assert.ok(start >= 0 && end > start);
    const screen = source.slice(start, end);
    assert.match(screen, new RegExp(`id="${role}-today-inbox"`));
    assert.doesNotMatch(screen, /Messages non lus|id="(?:senior-today|aidant-summary|pro-summary)-messages"/);
  }
});

test('settings are separate and only the current role’s account panels are shown', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const { context, element, calls } = createView({ seniors: [] });
    await context.openView({ id: role, role, verificationStatus: 'approved' });
    assert.equal(element('settings-senior-links').style.display, role === 'senior' ? 'block' : 'none');
    assert.equal(element('settings-aidant-links').style.display, role === 'aidant' ? 'block' : 'none');
    assert.equal(element('settings-pro-area').style.display, role === 'pro' ? 'block' : 'none');
    const priorCalls = calls.length;
    context.openScreen('settings');
    assert.ok(element('screen-settings').classList.contains('active'));
    assert.ok(calls.slice(priorCalls).includes('chargerPreferencesNotification'));
    context.openAgenda();
    assert.ok(element('screen-agenda').classList.contains('active'));
    assert.ok(element('nav-agenda').classList.contains('active'));
    assert.equal(context.calendarView, 'day');
    assert.equal(context.calendarDate, '2026-01-01');
    context.calendarView = 'month';
    context.calendarDate = '2026-02-14';
    context.openScreen('settings');
    context.openAgenda();
    assert.equal(context.calendarView, 'month');
    assert.equal(context.calendarDate, '2026-02-14');
  }
});

test('each approved account opens the shared messages page and returns to its own home', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const { context, element, calls } = createView({ seniors: [] });
    await context.openView({ id: role, role, verificationStatus: 'approved' });
    const home = source.slice(source.indexOf(`<div id="screen-${role}"`),
      source.indexOf(role === 'senior' ? '<!-- 👨‍👩‍👧 2. INTERFACE AIDANT -->' : role === 'aidant' ? '<!-- 🩺 3. INTERFACE PROFESSIONNEL -->' : '<div id="screen-messages"'));
    assert.ok((home.match(/onclick="ouvrirNotifications\(\)"/g) || []).length >= (role === 'senior' ? 2 : 1));
    calls.length = 0;
    context.openScreen('messages');
    assert.ok(element('screen-messages').classList.contains('active'));
    assert.ok(element('nav-notifications').classList.contains('active'));
    assert.equal(element(`screen-${role}`).classList.contains('active'), false);
    assert.equal(element(`notifications-panel-${role}`).style.display, 'block');
    assert.ok(calls.includes('chargerCorrespondants'));
    context.openScreen(role);
    assert.ok(element(`screen-${role}`).classList.contains('active'));
    assert.equal(element('screen-messages').classList.contains('active'), false);
  }
});

test('senior button styling applies across tabs and is removed for other roles', async () => {
  const { context, bodyClasses } = createView({ seniors: [] });
  await context.openView({ id: 'senior', role: 'senior' });
  assert.equal(bodyClasses.has('senior-mode'), true);
  context.openAgenda();
  assert.equal(bodyClasses.has('senior-mode'), true);
  await context.openView({ id: 'aidant', role: 'aidant' });
  assert.equal(bodyClasses.has('senior-mode'), false);
  await context.openView({ id: 'pro', role: 'pro', verificationStatus: 'approved' });
  assert.equal(bodyClasses.has('senior-mode'), false);
});

test('only an approved guardian receives the director-style dashboard', async () => {
  const { context, bodyClasses } = createView({ seniors: [] });
  await context.openView({ id: 'guardian', role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'approved' });
  assert.equal(bodyClasses.has('guardian-mode'), true);
  await context.openView({ id: 'pending', role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'pending' });
  assert.equal(bodyClasses.has('guardian-mode'), false);
  await context.openView({ id: 'caregiver', role: 'aidant', isLegalGuardian: false });
  assert.equal(bodyClasses.has('guardian-mode'), false);
  const dashboard = source.slice(source.indexOf('<div id="guardian-dashboard">'), source.indexOf('<section class="form-card" id="aidant-discovery-choice-card"'));
  assert.match(dashboard, /id="guardian-profiles"/);
  assert.doesNotMatch(dashboard, /class="form-card establishment-actions"/);
});

test('guardian profile choices are cleared for pending, failed and changed sessions', async () => {
  const { context, element } = createView({ seniors: [{ id: 'one', name: 'Jeanne' }, { id: 'two', name: 'Louis' }] });
  const guardian = { id: 'guardian', role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'approved' };
  await context.openView(guardian);
  assert.equal(element('guardian-profiles').hidden, false);
  assert.equal(element('guardian-task-profile-field').hidden, false);
  assert.equal(element('guardian-task-profile').options.length, 2);
  await context.openView({ ...guardian, guardianVerificationStatus: 'pending' });
  assert.equal(element('guardian-profiles').hidden, true);
  assert.equal(element('guardian-task-profile-field').hidden, true);
  assert.equal(element('guardian-task-profile').options.length, 0);
  context.fetch = async () => ({ error: 'indisponible' });
  await context.openView(guardian);
  assert.equal(element('guardian-profiles').hidden, true);
  assert.equal(element('guardian-task-profile-field').hidden, true);
  context.fetch = async () => ({ seniors: [{ id: 'three', name: 'Autre personne' }] });
  await context.openView({ id: 'caregiver', role: 'aidant', isLegalGuardian: false });
  assert.equal(element('guardian-profiles').hidden, true);
  assert.equal(element('guardian-task-profile').options.length, 0);
});

test('guardian home counts supported people without selecting one by default', async () => {
  const guardian = { id: 'guardian', role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'approved' };
  for (const [seniors, expected] of [
    [[], '0 personnes suivies'],
    [[{ id: 'one', name: 'Jeanne' }], '1 personne suivie'],
    [[{ id: 'one', name: 'Jeanne' }, { id: 'two', name: 'Louis' }], '2 personnes suivies']
  ]) {
    const { context, element, bodyClasses } = createView({ seniors });
    await context.openView(guardian);
    assert.equal(context.activeSeniorProfileId, '');
    assert.match(element('guardian-selected-profile').textContent, new RegExp(expected));
    assert.match(element('guardian-selected-profile').textContent, /Personne accompagnée : Accueil/);
    assert.equal(bodyClasses.has('guardian-home-no-profile'), true);
    assert.equal(element('guardian-profiles').hidden, false);
  }
});

test('guardian home clears the selected person only after confirming unsaved changes', () => {
  const start = source.indexOf('    function ouvrirAccueilTuteur()');
  const end = source.indexOf('    function switchScreen(', start);
  let allowed = false, closed = 0;
  const select = {
    value: 'one',
    dispatchEvent() { context.activeSeniorProfileId = this.value; }
  };
  const context = {
    connectedUser: { role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'approved' },
    activeSeniorProfileId: 'one',
    confirmerChangementProfilTuteur: () => allowed,
    document: { getElementById: () => select },
    fermerPagePersonneTuteur() { closed++; },
    Event
  };
  vm.runInNewContext(source.slice(start, end), context);
  context.ouvrirAccueilTuteur();
  assert.equal(context.activeSeniorProfileId, 'one');
  assert.equal(closed, 0);
  allowed = true;
  context.ouvrirAccueilTuteur();
  assert.equal(context.activeSeniorProfileId, '');
  assert.equal(select.value, '');
  assert.equal(closed, 1);
});

test('pending guardian can open settings and return to verification without profile access', async () => {
  const { context, element, calls } = createView({ seniors: [] });
  await context.openView({ id: 'guardian', role: 'aidant', isLegalGuardian: true, guardianVerificationStatus: 'pending' });
  context.openScreen('settings');
  assert.ok(element('screen-settings').classList.contains('active'));
  assert.equal(element('settings-aidant-links').style.display, 'none');
  assert.equal(element('settings-agenda').style.display, 'none');
  assert.equal(element('settings-simple-display').style.display, 'block');
  context.openAgenda();
  assert.equal(element('nav-agenda').classList.contains('active'), false);
  context.openScreen('messages');
  assert.equal(element('screen-messages').classList.contains('active'), false);
  assert.equal(calls.includes('chargerGestionAssociations'), false);
  context.openScreen('aidant');
  assert.ok(element('screen-senior').classList.contains('active'));
  assert.equal(calls.includes('chargerLogs'), false);
});

test('a pending professional can open settings without accessing the agenda', async () => {
  const { context, element, calls } = createView({ seniors: [] });
  await context.openView({ id: 'pro', role: 'pro', verificationStatus: 'pending' });
  context.openScreen('settings');
  assert.equal(element('settings-pro-area').style.display, 'none');
  assert.equal(element('settings-agenda').style.display, 'none');
  assert.equal(element('settings-simple-display').style.display, 'block');
  context.openAgenda();
  assert.equal(element('nav-agenda').classList.contains('active'), false);
  context.openScreen('messages');
  assert.equal(element('screen-messages').classList.contains('active'), false);
  assert.equal(calls.includes('chargerPlanningPro'), false);
  context.openScreen('pro');
  assert.ok(element('screen-pro').classList.contains('active'));
});

test('professional verification panel disappears after approval', async () => {
  const { context, element } = createView({ seniors: [] });
  await context.openView({ id: 'pro', role: 'pro', verificationStatus: 'pending' });
  assert.equal(element('professional-verification-panel').style.display, 'block');
  await context.openView({ id: 'pro', role: 'pro', verificationStatus: 'approved' });
  assert.equal(element('professional-verification-panel').style.display, 'none');
  assert.equal(element('professional-workspace').style.display, 'block');
});
