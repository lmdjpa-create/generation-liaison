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
