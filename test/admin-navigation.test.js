const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('care visit confirmations remain visible when dashboard refresh succeeds or fails', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    async function createCareVisit(');
  const end = source.indexOf('    let adminAccountsCache', start);
  assert.ok(start >= 0 && end > start);
  for (const refreshed of [true, false]) {
    const nodes = {
      'care-professional': { value: 'org:pro', selectedOptions: [{ textContent: 'Intervenant' }] },
      'care-recipient': { value: 'recipient', selectedOptions: [{ textContent: 'Personne' }] },
      'care-datetime': { value: '2027-06-15T10:00' },
      'care-duration': { value: '60' },
      'care-type': { value: 'Visite' }
    };
    const statuses = [];
    const requests = [];
    const button = { disabled: false };
    const form = { querySelector: () => button, reset() { this.resetDone = true; } };
    const context = {
      document: { getElementById: id => nodes[id] },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text },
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
    await context.updateCareVisit('id', '2027-06-16T10:00', 'pro', button);
    const updateStatus = statuses.at(-1);
    assert.match(updateStatus.message, /^Rendez-vous modifié\./);
    assert.equal(updateStatus.message.includes('Utilisez Actualiser'), !refreshed);
    assert.equal(updateStatus.isError, !refreshed);
    assert.equal(button.disabled, false);
    assert.deepEqual(requests.map(request => request.options.method), ['POST', 'PATCH']);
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
