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
  assert.equal((summaryQuery.match(/FROM app_admin_tablet_transactions/g) || []).length, 1);
  assert.match(summaryQuery, /SUM\(quantity\) FILTER \(WHERE kind = 'sale' AND cancelled_at IS NULL\)/);
  assert.match(summaryQuery, /SUM\(quantity\) FILTER \(WHERE kind = 'rental' AND cancelled_at IS NULL AND ended_on IS NULL\)/);
  assert.match(summaryQuery, /COUNT\(\*\) FILTER \(WHERE cancelled_at IS NULL\)/);
  assert.match(summaryQuery, /COUNT\(\*\) FILTER \(WHERE kind = 'sale' AND cancelled_at IS NULL\)/);
  assert.match(summaryQuery, /COUNT\(\*\) FILTER \(WHERE kind = 'rental' AND cancelled_at IS NULL\)/);
  assert.match(server, /tabletTransactionRecords:\s*\{\s*total: summary\.tablet_transaction_count,\s*sales: summary\.tablet_sale_record_count,\s*rentals: summary\.tablet_rental_record_count/);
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
  assert.match(admin, /if \(!document\.hidden\) loadOverview\(\{ quiet: true \}\);/);
  const start = admin.indexOf('    async function loadOverview(');
  const end = admin.indexOf('    function createEstablishmentAccountForm(', start);
  assert.ok(start >= 0 && end > start);
  const transactionCounts = { total: 5, sales: 3, rentals: 2 };
  const makeContext = fail => {
    const statuses = [];
    const counterValues = [];
    const context = {
      adminPermissions: {},
      adminCan: () => false,
      adminRequest: async () => {
        if (fail) throw new Error('offline');
        return {
          permissions: {},
          summary: { tabletTransactionRecords: transactionCounts, tabletSales: 0, tabletRentals: 0 },
          accounts: [],
          limits: {},
          monthlyStatistics: {}
        };
      },
      renderAccountingCounter: value => counterValues.push(value),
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
    return { context, statuses, counterValues };
  };

  const quietSuccess = makeContext(false);
  assert.equal(await quietSuccess.context.load({ quiet: true }), true);
  assert.deepEqual(quietSuccess.statuses, []);
  assert.deepEqual(quietSuccess.counterValues, [transactionCounts]);

  const quietFailure = makeContext(true);
  assert.equal(await quietFailure.context.load({ quiet: true }), false);
  assert.deepEqual(quietFailure.statuses, [['offline', true, false]]);
  assert.deepEqual(quietFailure.counterValues, [null]);

  const explicitRefresh = makeContext(false);
  assert.equal(await explicitRefresh.context.load(), true);
  assert.match(explicitRefresh.statuses[0][0], /Chargement du tableau de bord/);
  assert.match(explicitRefresh.statuses[1][0], /Données actualisées à/);
});
