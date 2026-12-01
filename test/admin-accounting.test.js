const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

test('admin accounting counter shows retained tablet transaction records only', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /COUNT\(\*\)::int FROM app_admin_tablet_transactions\s+WHERE cancelled_at IS NULL\) AS tablet_transaction_count/);
  assert.match(server, /tabletTransactions:\s*summary\.tablet_transaction_count/);
  assert.match(admin, /<h2>Suivi des ventes et locations<\/h2>/);
  assert.match(admin, /not tablet quantities, amounts, invoices or payments received|pas les quantités de tablettes, les montants, les factures ou les encaissements/);

  const start = admin.indexOf('    function renderAccountingCounter(count)');
  const end = admin.indexOf('    function renderPartners(', start);
  assert.ok(start >= 0 && end > start);
  const value = { textContent: '' };
  const context = { document: { getElementById: id => id === 'accounting-record-count' ? value : null } };
  vm.runInNewContext(`${admin.slice(start, end)}\nglobalThis.render = renderAccountingCounter;`, context);

  context.render(null);
  assert.equal(value.textContent, '—');
  context.render(4);
  assert.equal(value.textContent, '4');
  assert.throws(() => context.render(-1), /Invalid accounting record count/);
});
