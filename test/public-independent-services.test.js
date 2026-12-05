const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function setup(services) {
  const section = { hidden: true };
  const links = { children: [], append(link) { this.children.push(link); } };
  const document = {
    getElementById(id) { return id === 'independent-services' ? section : links; },
    createElement() { return {}; }
  };
  const context = {
    document,
    fetch: async () => ({ ok: true, json: async () => ({ services }) }),
    console
  };
  const start = source.indexOf('    async function chargerServicesIndependants()');
  const end = source.indexOf('    chargerServicesIndependants();', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), context);
  return { context, section, links };
}

test('homepage shows only available independent service links', async () => {
  const { context, section, links } = setup([{ name: 'Dons et troc', url: 'https://exchange.example.test/' }]);
  await context.chargerServicesIndependants();
  assert.equal(section.hidden, false);
  assert.equal(links.children[0].textContent, 'Dons et troc');
  assert.equal(links.children[0].href, 'https://exchange.example.test/');
});

test('homepage hides independent services when none are configured', async () => {
  const { context, section, links } = setup([]);
  await context.chargerServicesIndependants();
  assert.equal(section.hidden, true);
  assert.equal(links.children.length, 0);
});
