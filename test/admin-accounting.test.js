const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

test('admin accounting counter shows retained tablet transaction records only', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const overviewStart = server.indexOf("app.get('/api/admin/overview'");
  const summaryQueryStart = server.indexOf('`WITH tablet_summary AS', overviewStart);
  const summaryQueryEnd = server.indexOf('`)', summaryQueryStart);
  assert.ok(overviewStart >= 0 && summaryQueryStart > overviewStart && summaryQueryEnd > summaryQueryStart);
  const summaryQuery = server.slice(summaryQueryStart, summaryQueryEnd);
  assert.equal((summaryQuery.match(/FROM app_admin_tablet_transactions/g) || []).length, 2);
  assert.match(summaryQuery, /SUM\(quantity\) FILTER \(WHERE kind = 'sale' AND cancelled_at IS NULL\)/);
  assert.match(summaryQuery, /SUM\(quantity\) FILTER \(WHERE kind = 'rental' AND cancelled_at IS NULL AND ended_on IS NULL\)/);
  assert.match(summaryQuery, /COUNT\(\*\) FILTER \(WHERE cancelled_at IS NULL\)/);
  assert.match(summaryQuery, /COUNT\(\*\) FILTER \(WHERE kind = 'sale' AND cancelled_at IS NULL\)/);
  assert.match(summaryQuery, /COUNT\(\*\) FILTER \(WHERE kind = 'rental' AND cancelled_at IS NULL\)/);
  assert.match(server, /tabletTransactionRecords:\s*\{\s*total: summary\.tablet_transaction_count,\s*sales: summary\.tablet_sale_record_count,\s*rentals: summary\.tablet_rental_record_count/);
  assert.match(summaryQuery, /tablet_months AS[\s\S]*WHERE cancelled_at IS NULL[\s\S]*GROUP BY to_char\(started_on, 'YYYY-MM'\)/);
  assert.match(admin, /<h2>Suivi des ventes et locations<\/h2>/);
  assert.match(admin, /not tablet quantities, amounts, invoices or payments received|pas les quantités de tablettes, les montants, les factures ou les encaissements/);

  const start = admin.indexOf('    function renderAccountingCounter(counts)');
  const end = admin.indexOf('    function renderPartners(', start);
  assert.ok(start >= 0 && end > start);
  const values = new Map([
    ['accounting-record-count', { textContent: '' }],
    ['accounting-sale-record-count', { textContent: '' }],
    ['accounting-rental-record-count', { textContent: '' }]
  ]);
  const context = { document: { getElementById: id => values.get(id) } };
  vm.runInNewContext(`${admin.slice(start, end)}\nglobalThis.render = renderAccountingCounter;`, context);

  context.render(null);
  assert.ok([...values.values()].every(value => value.textContent === '—'));
  context.render({ total: 4, sales: 2, rentals: 2 });
  assert.deepEqual([...values.values()].map(value => value.textContent), ['4', '2', '2']);
  assert.throws(() => context.render({ total: 4, sales: 1, rentals: 2 }), /Invalid accounting record counts/);
  assert.throws(() => context.render({ total: 3, sales: -1, rentals: 4 }), /Invalid accounting record counts/);
});

test('monthly accounting charts show actual records, empty and unavailable states safely', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = admin.indexOf('    let accountingChartState');
  const end = admin.indexOf('    function renderPartners(', start);
  assert.ok(start >= 0 && end > start);
  function element() {
    return {
      textContent: '', children: [], style: {}, attributes: {},
      replaceChildren() { this.children = []; this.textContent = ''; },
      append(...children) { this.children.push(...children); },
      setAttribute(name, value) { this.attributes[name] = value; }
    };
  }
  const sales = element();
  const rentals = element();
  const nodes = { 'accounting-sales-chart': sales, 'accounting-rentals-chart': rentals };
  const context = {
    document: { getElementById: id => nodes[id], createElement: element },
    window: {
      generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR',
      generationLiaisonFormatDate: (date, options) => new Intl.DateTimeFormat('fr-FR', options).format(date).replace(/^\p{L}/u, letter => letter.toUpperCase())
    }
  };
  vm.runInNewContext(`${admin.slice(start, end)}\nthis.render = renderAccountingCharts;`, context);
  context.render(null, true);
  assert.equal(sales.textContent, 'Chargement des diagrammes…');
  context.render([]);
  assert.equal(sales.textContent, 'Aucun dossier conservé pour ce diagramme.');
  assert.equal(rentals.textContent, 'Aucun dossier conservé pour ce diagramme.');
  context.render([
    { month: '2020-01', sales: 2, rentals: 0 },
    { month: '2020-02', sales: 4, rentals: 3 }
  ]);
  const saleRows = sales.children[0].children;
  assert.equal(saleRows.length, 2);
  assert.match(saleRows[0].children[0].textContent, /Janvier 2020/);
  assert.equal(saleRows[0].children[1].children[0].style.width, '50%');
  assert.equal(saleRows[0].children[1].attributes['aria-hidden'], 'true');
  assert.equal(saleRows[0].children[2].textContent, '2');
  assert.equal(rentals.children[0].children.length, 1);
  assert.equal(rentals.children[0].children[0].children[2].textContent, '3');
  assert.throws(() => context.render([{ month: '2020-13', sales: 1, rentals: 0 }]), /Invalid accounting chart data/);
  assert.throws(() => context.render([{ month: '2020-01', sales: -1, rentals: 0 }]), /Invalid accounting chart data/);
  assert.throws(() => context.render([{ month: '2020-01', sales: 1, rentals: 0 }, { month: '2020-01', sales: 1, rentals: 0 }]), /Invalid accounting chart data/);
  context.render(null);
  assert.equal(sales.textContent, 'Impossible de charger les diagrammes.');
  assert.equal(rentals.children.length, 0);
});

test('establishment tablet interest labels translate known values and preserve unknown values', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = admin.indexOf('    function establishmentTabletInterestLabel(');
  const end = admin.indexOf('    function adminProfileFields(', start);
  assert.ok(start >= 0 && end > start);
  const translations = {
    'Achat envisagé': 'Purchase considered',
    'Location envisagée': 'Rental considered'
  };
  const context = {
    window: { generationLiaisonTranslate: text => translations[text] || text }
  };
  vm.runInNewContext(`${admin.slice(start, end)}\nthis.label = establishmentTabletInterestLabel;`, context);
  assert.equal(context.label('purchase'), 'Purchase considered');
  assert.equal(context.label('rental'), 'Rental considered');
  assert.equal(context.label('legacy-value'), 'legacy-value');
});

test('background dashboard refreshes preserve the current status on success and report failures', async () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  assert.match(admin, /if \(!document\.hidden\) void actualiserVueAdmin\(\{ quiet: true \}\);/);
  const start = admin.indexOf('    let overviewRequestRevision = 0;');
  const end = admin.indexOf('    function createEstablishmentAccountForm(', start);
  assert.ok(start >= 0 && end > start);
  const transactionCounts = { total: 5, sales: 3, rentals: 2 };
  const makeContext = fail => {
    const statuses = [];
    const counterValues = [];
    const chartValues = [];
    const months = [{ month: '2020-01', sales: 3, rentals: 2 }];
    const context = {
      adminPermissions: {},
      careSessionRevision: 0,
      currentCareSessionIdentity: () => 'session',
      clearCareVisitDrafts() {},
      clearBookingUpdates() {},
      adminCan: () => false,
      adminRequest: async () => {
        if (fail) throw new Error('offline');
        return {
          permissions: {},
          summary: { tabletTransactionRecords: transactionCounts, tabletTransactionMonths: months, tabletSales: 0, tabletRentals: 0 },
          accounts: [],
          limits: {},
          monthlyStatistics: {}
        };
      },
      renderAccountingCounter: value => counterValues.push(value),
      renderAccountingCharts: (...args) => chartValues.push(args),
      renderStats() {},
      renderAccounts() {},
      renderAdminMonthlyStatistics() {},
      loadEstablishments: async () => {},
      applyAdminPermissions() {},
      disableAdminControls() {},
      setStatus: (...args) => statuses.push(args),
      window: {
        generationLiaisonTranslate: text => text,
        generationLiaisonLocale: () => 'fr-FR',
        generationLiaisonTranslateError: (message, fallback) => message || fallback
      },
      document: { querySelectorAll: () => [] }
    };
    vm.runInNewContext(`${admin.slice(start, end)}\nthis.load = loadOverview;`, context);
    return { context, statuses, counterValues, chartValues, months };
  };

  const quietSuccess = makeContext(false);
  assert.equal(await quietSuccess.context.load({ quiet: true }), true);
  assert.deepEqual(quietSuccess.statuses, []);
  assert.deepEqual(quietSuccess.counterValues, [transactionCounts]);
  assert.deepEqual(quietSuccess.chartValues, [[quietSuccess.months]]);

  const quietFailure = makeContext(true);
  assert.equal(await quietFailure.context.load({ quiet: true }), false);
  assert.deepEqual(quietFailure.statuses, [['offline', true, false]]);
  assert.deepEqual(quietFailure.counterValues, [null]);
  assert.deepEqual(quietFailure.chartValues, [[null]]);

  const explicitRefresh = makeContext(false);
  assert.equal(await explicitRefresh.context.load(), true);
  assert.match(explicitRefresh.statuses[0][0], /Chargement du tableau de bord/);
  assert.match(explicitRefresh.statuses[1][0], /Données actualisées à/);
  assert.deepEqual(explicitRefresh.chartValues, [[null, true], [explicitRefresh.months]]);
});

test('overview ignores stale results and errors, and foreground refreshes are session scoped', async () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = admin.indexOf('    let overviewRequestRevision = 0;');
  const end = admin.indexOf('    function libellerCompteAdmin(', start);
  for (const failOld of [false, true]) {
    let identity = 'first';
    const pending = [], rendered = [], statuses = [];
    const context = {
      careSessionRevision: 0, currentCareSessionIdentity: () => identity,
      adminRequest: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
      adminCan: () => false, clearCareVisitDrafts() {}, clearBookingUpdates() {},
      renderStats: value => rendered.push(value.id), renderAccountingCounter() {}, renderAccountingCharts() {},
      renderAccounts() {}, renderAdminMonthlyStatistics() {}, applyAdminPermissions() {},
      loadEstablishments: async () => {}, setStatus: (...args) => statuses.push(args),
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text, generationLiaisonLocale: () => 'fr-FR' },
      document: { querySelectorAll: () => [] }
    };
    vm.runInNewContext(`${admin.slice(start, end)}\nthis.load = loadOverview;`, context);
    const result = id => ({ permissions: {}, summary: { id }, accounts: [], limits: {} });
    const old = context.load({ quiet: true });
    const fresh = context.load({ quiet: true });
    pending[1].resolve(result('new'));
    assert.equal(await fresh, true);
    if (failOld) pending[0].reject(new Error('old'));
    else pending[0].resolve(result('old'));
    assert.equal(await old, false);
    assert.deepEqual(rendered, ['new']);
    assert.deepEqual(statuses, []);
    const oldForeground = context.load();
    assert.equal(await context.load({ quiet: true }), false);
    assert.equal(pending.length, 3);
    identity = 'second';
    context.careSessionRevision++;
    const newForeground = context.load();
    assert.equal(pending.length, 4);
    pending[2].resolve(result('old session'));
    assert.equal(await oldForeground, false);
    assert.equal(await context.load({ quiet: true }), false);
    assert.equal(pending.length, 4);
    pending[3].resolve(result('new session'));
    assert.equal(await newForeground, true);
    assert.deepEqual(rendered, ['new', 'new session']);
  }
});

test('an outdated overview stops after an awaited secondary load', async () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = admin.indexOf('    let overviewRequestRevision = 0;');
  const end = admin.indexOf('    function libellerCompteAdmin(', start);
  let release;
  let secondary = 0;
  const context = {
    careSessionRevision: 0, currentCareSessionIdentity: () => 'session',
    adminRequest: async () => ({ permissions: { full: true }, summary: {}, partners: [], bookings: [], careVisits: [], accounts: [], limits: {} }),
    adminCan: scope => scope === 'full',
    renderStats() {}, renderAccountingCounter() {}, renderAccountingCharts() {}, renderPartners() {}, renderBookings() {},
    renderCareSelectors() {}, renderVisits() {}, renderRedEvaluations() {}, renderAccounts() {}, renderAdminMonthlyStatistics() {},
    loadSiteMonitor: () => new Promise(resolve => { release = resolve; }),
    loadResourceCapacity: async () => { secondary++; }, setStatus() {}
  };
  vm.runInNewContext(`${admin.slice(start, end)}\nthis.load = loadOverview;`, context);
  const pending = context.load({ quiet: true });
  await new Promise(resolve => setImmediate(resolve));
  context.careSessionRevision++;
  release();
  assert.equal(await pending, false);
  assert.equal(secondary, 0);
});

test('only the newest overlapping manual refresh publishes its result', async () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = admin.indexOf('    let overviewRequestRevision = 0;');
  const end = admin.indexOf('    function libellerCompteAdmin(', start);
  const pending = [], rendered = [], statuses = [];
  const context = {
    careSessionRevision: 0, currentCareSessionIdentity: () => 'session',
    adminRequest: () => new Promise(resolve => pending.push(resolve)),
    adminCan: () => false, clearCareVisitDrafts() {}, clearBookingUpdates() {},
    renderStats: value => rendered.push(value.id), renderAccountingCounter() {}, renderAccountingCharts() {},
    renderAccounts() {}, renderAdminMonthlyStatistics() {}, applyAdminPermissions() {},
    loadEstablishments: async () => {}, setStatus: (...args) => statuses.push(args),
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' },
    document: { querySelectorAll: () => [] }
  };
  vm.runInNewContext(`${admin.slice(start, end)}\nthis.load = loadOverview;`, context);
  const older = context.load();
  const newer = context.load();
  const result = id => ({ permissions: {}, summary: { id }, accounts: [], limits: {} });
  pending[1](result('new'));
  assert.equal(await newer, true);
  assert.equal(await context.load({ quiet: true }), false);
  pending[0](result('old'));
  assert.equal(await older, false);
  assert.deepEqual(rendered, ['new']);
  const after = context.load({ quiet: true });
  pending[2](result('after'));
  assert.equal(await after, true);
  assert.deepEqual(rendered, ['new', 'after']);
});
