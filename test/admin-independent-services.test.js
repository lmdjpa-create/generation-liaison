const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');

function setup(request) {
  const nodes = new Map();
  function element(tag = 'div') {
    return {
      tag, textContent: '', children: [], events: {},
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      addEventListener(type, fn) { this.events[type] = fn; }
    };
  }
  const document = {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, element());
      return nodes.get(id);
    },
    createElement: element,
    createTextNode: value => ({ textContent: value })
  };
  let token = 'Bearer old';
  const context = {
    document, adminRequest: request, authHeaders: () => ({ Authorization: token }),
    sessionStorage: { getItem: () => 'admin-code' }, ADMIN_CODE_KEY: 'code',
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    console: { error() {} }
  };
  const start = source.indexOf('    let independentServicesRevision = 0;');
  const end = source.indexOf('    let tabletInterestsRevision', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), context);
  return { context, nodes, setToken(value) { token = value; } };
}

test('administrator links keep independent services separate and show unconfigured addresses', async () => {
  const { context, nodes } = setup(async () => ({
    services: [
      { name: 'Dons et troc', url: 'https://exchange.example.test/' },
      { name: 'Agenda associatif', url: null }
    ]
  }));
  await context.loadIndependentServices();
  const items = nodes.get('independent-services-list').children;
  assert.equal(items[0].children[2].href, 'https://exchange.example.test/');
  assert.equal(items[0].children[2].rel, 'noopener noreferrer');
  assert.equal(items[1].children[2].textContent, 'Adresse non configurée');
});

test('a late administrator response cannot update a later session', async () => {
  let resolve;
  const { context, nodes, setToken } = setup(() => new Promise(done => { resolve = done; }));
  const loading = context.loadIndependentServices();
  setToken('Bearer new');
  resolve({ services: [{ name: 'Dons et troc', url: 'https://exchange.example.test/' }] });
  await loading;
  assert.equal(nodes.get('independent-services-list').children.length, 0);
});
