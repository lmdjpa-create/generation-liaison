const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const page = fs.readFileSync(path.join(__dirname, '..', 'maquette-carnet-sante.html'), 'utf8');
const script = page.match(/<script>\s*([\s\S]*?)<\/script>/)[1];

function openDemo(href, generator, BroadcastChannel) {
  const elements = new Map();
  function element(tagName = '') {
    return {
      tagName, dataset: {}, hidden: false, isConnected: true, value: '', textContent: '', children: [], events: {},
      addEventListener(name, callback) { this.events[name] = callback; },
      setAttribute() {},
      removeAttribute(name) { delete this[name]; },
      focus() {},
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; },
      querySelectorAll() {
        const find = node => [
          ...(node.tagName === 'details' && node.dataset.category ? [node] : []),
          ...node.children.flatMap(find)
        ];
        return this.children.flatMap(find);
      }
    };
  }
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    createElement: element
  };
  document.getElementById('demo-role').value = 'owner';
  const window = {
    location: { href }, generationLiaisonQRCode: generator, BroadcastChannel, crypto: webcrypto, events: {},
    addEventListener(name, callback) { this.events[name] = callback; }
  };
  vm.runInNewContext(script, { document, window, URL });
  return { document, window };
}

function findInCard(demo, id) {
  const search = element => element.id === id ? element : element.children.map(search).find(Boolean);
  return search(demo.document.getElementById('demo-entries').children[0]);
}

function makeChannels() {
  const channels = [];
  const messages = [];
  class Channel {
    constructor() { channels.push(this); }
    postMessage(data) {
      messages.push(data);
      for (const other of channels.filter(channel => channel !== this)) {
        queueMicrotask(() => other.onmessage?.({ data }));
      }
    }
  }
  return { Channel, channels, messages };
}

test('health journal demo QR contains only a public fictional demo link', async () => {
  let encoded;
  const first = openDemo('https://user:password@example.test/maquette-carnet-sante.html?private=ignored#secret', {
    async toDataURL(value) { encoded = value; return 'data:image/png;base64,example'; }
  });
  await first.document.getElementById('demo-qr-create').events.click();
  assert.equal(encoded, 'https://example.test/maquette-carnet-sante.html?demo=soignant');
  assert.equal(first.document.getElementById('demo-qr-image').hidden, false);

  const scanned = openDemo(encoded);
  assert.equal(scanned.document.getElementById('demo-role').value, 'professional');
  assert.match(scanned.document.getElementById('demo-status').textContent, /fictif.*aucun accès réel/);
  const cards = scanned.document.getElementById('demo-entries').children;
  assert.equal(cards.length, 7);
  assert.ok(cards.every(card => card.children.length === 2));
  assert.ok(cards.every(card => card.children[1].textContent === 'Aucun accès dans cette simulation.'));
});

test('health journal demo shares only explicitly selected fictional sections', async () => {
  const { Channel } = makeChannels();
  let encoded;
  const first = openDemo('https://example.test/maquette-carnet-sante.html', {
    async toDataURL(value) { encoded = value; return 'data:image/png;base64,example'; }
  }, Channel);
  const controls = first.document.getElementById('permission-list').children;
  const allergy = controls.map(wrapper => wrapper.children[1]).find(select => select.id === 'demo-professional-allergies');
  allergy.value = 'edit';
  allergy.events.change();
  await first.document.getElementById('demo-qr-create').events.click();
  assert.equal(encoded, 'https://example.test/maquette-carnet-sante.html?demo=soignant');

  const scanned = openDemo(encoded, undefined, Channel);
  await new Promise(setImmediate);
  let cards = scanned.document.getElementById('demo-entries').children;
  assert.match(cards[0].children[1].textContent, /substance fictive/);
  assert.equal(cards[0].children.length, 3);
  assert.ok(cards.slice(1).every(card => card.children[1].textContent === 'Aucun accès dans cette simulation.'));

  allergy.value = 'none';
  allergy.events.change();
  await new Promise(setImmediate);
  cards = scanned.document.getElementById('demo-entries').children;
  assert.equal(cards[0].children[1].textContent, 'Aucun accès dans cette simulation.');
  assert.equal(first.document.getElementById('demo-qr-image').hidden, false);
});

test('closing the fictional owner tab ends the simulated sharing', async () => {
  const { Channel } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const allergy = owner.document.getElementById('permission-list').children
    .map(wrapper => wrapper.children[1]).find(select => select.id === 'demo-professional-allergies');
  allergy.value = 'read';
  allergy.events.change();
  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  assert.match(staff.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive/);
  owner.window.events.pagehide();
  await new Promise(setImmediate);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children[1].textContent, 'Aucun accès dans cette simulation.');
});

test('fictional access requests require an explicit per-section decision', async () => {
  const { Channel, channels } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  findInCard(staff, 'demo-request-allergies').events.click();
  await new Promise(setImmediate);
  let requests = owner.document.getElementById('demo-requests').children;
  assert.equal(requests.length, 1);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children[1].textContent, 'Aucun accès dans cette simulation.');
  assert.match(requests[0].children[0].textContent, /Allergies déclarées/);
  requests[0].children[2].events.click();
  await new Promise(setImmediate);
  assert.match(staff.document.getElementById('demo-status').textContent, /refusée/);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children[1].textContent, 'Aucun accès dans cette simulation.');

  findInCard(staff, 'demo-request-allergies').events.click();
  await new Promise(setImmediate);
  requests = owner.document.getElementById('demo-requests').children;
  requests[0].children[1].events.click();
  await new Promise(setImmediate);
  assert.match(staff.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive/);
  assert.equal(staff.document.getElementById('demo-entries').children[1].children[1].textContent, 'Aucun accès dans cette simulation.');
  assert.match(staff.document.getElementById('demo-status').textContent, /acceptée en lecture/);
  assert.equal(owner.document.getElementById('demo-requests').children.length, 0);
  owner.document.getElementById('demo-revoke-professional').events.click();
  await new Promise(setImmediate);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children[1].textContent, 'Aucun accès dans cette simulation.');

  channels[1].postMessage({ type: 'access-request', category: 'untrusted text' });
  await new Promise(setImmediate);
  assert.equal(owner.document.getElementById('demo-requests').children.length, 0);
});

test('a pending fictional request can be cancelled and stale responses are ignored', async () => {
  const { Channel, channels, messages } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  findInCard(staff, 'demo-request-allergies').events.click();
  const oldId = messages.find(message => message.type === 'access-request').requestId;
  assert.match(findInCard(staff, 'demo-request-allergies').textContent, /Annuler/);
  await new Promise(setImmediate);
  assert.equal(owner.document.getElementById('demo-requests').children.length, 1);
  findInCard(staff, 'demo-request-allergies').events.click();
  await new Promise(setImmediate);
  assert.equal(owner.document.getElementById('demo-requests').children.length, 0);
  assert.match(findInCard(staff, 'demo-request-allergies').textContent, /Demander/);

  findInCard(staff, 'demo-request-allergies').events.click();
  await new Promise(setImmediate);
  channels[0].postMessage({ type: 'request-result', category: 'allergies', requestId: oldId, accepted: false });
  await new Promise(setImmediate);
  assert.match(findInCard(staff, 'demo-request-allergies').textContent, /Annuler/);
  assert.equal(owner.document.getElementById('demo-requests').children.length, 1);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children[1].textContent, 'Aucun accès dans cette simulation.');
});

test('cancelling one simulated request preserves another tab’s request', async () => {
  const { Channel } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const first = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  const second = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  findInCard(first, 'demo-request-allergies').events.click();
  findInCard(second, 'demo-request-allergies').events.click();
  await new Promise(setImmediate);
  findInCard(first, 'demo-request-allergies').events.click();
  await new Promise(setImmediate);
  const requests = owner.document.getElementById('demo-requests').children;
  assert.equal(requests.length, 1);
  requests[0].children[2].events.click();
  await new Promise(setImmediate);
  assert.match(second.document.getElementById('demo-status').textContent, /refusée.*Allergies/);
  assert.match(findInCard(first, 'demo-request-allergies').textContent, /Demander/);
  assert.match(findInCard(second, 'demo-request-allergies').textContent, /Demander/);
});

test('a simulated request reports an unavailable identifier generator', async () => {
  const { Channel } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  staff.window.crypto = undefined;
  findInCard(staff, 'demo-request-allergies').events.click();
  await new Promise(setImmediate);
  assert.match(staff.document.getElementById('demo-status').textContent, /indisponible/);
  assert.equal(owner.document.getElementById('demo-requests').children.length, 0);
  assert.match(findInCard(staff, 'demo-request-allergies').textContent, /Demander/);
});

test('leaving the simulated professional tab cancels its pending request', async () => {
  const { Channel } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  findInCard(staff, 'demo-request-allergies').events.click();
  await new Promise(setImmediate);
  assert.equal(owner.document.getElementById('demo-requests').children.length, 1);
  staff.window.events.pagehide();
  await new Promise(setImmediate);
  assert.equal(owner.document.getElementById('demo-requests').children.length, 0);
});

test('reset and owner departure clear pending fictional requests', async () => {
  const { Channel } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  findInCard(staff, 'demo-request-allergies').events.click();
  await new Promise(setImmediate);
  owner.document.getElementById('demo-reset').events.click();
  await new Promise(setImmediate);
  assert.equal(owner.document.getElementById('demo-requests').children.length, 0);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children[1].textContent, 'Aucun accès dans cette simulation.');
  findInCard(staff, 'demo-request-allergies').events.click();
  await new Promise(setImmediate);
  owner.window.events.pagehide();
  await new Promise(setImmediate);
  assert.equal(owner.document.getElementById('demo-requests').children.length, 0);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children[1].textContent, 'Aucun accès dans cette simulation.');
});

test('reset clears the local fictional history and revokes shared examples', async () => {
  const { Channel } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const allergy = owner.document.getElementById('permission-list').children
    .map(wrapper => wrapper.children[1]).find(select => select.id === 'demo-professional-allergies');
  allergy.value = 'read';
  allergy.events.change();
  findInCard(owner, 'demo-change-allergies').events.click();
  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  assert.match(staff.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive B/);
  assert.equal(owner.document.getElementById('demo-history-list').children.length, 2);
  assert.equal(staff.document.getElementById('demo-history').hidden, true);

  owner.document.getElementById('demo-reset').events.click();
  await new Promise(setImmediate);
  assert.equal(allergy.value, 'none');
  assert.equal(owner.document.getElementById('demo-history-list').children.length, 0);
  assert.match(owner.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive A/);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children[1].textContent, 'Aucun accès dans cette simulation.');

  allergy.value = 'read';
  allergy.events.change();
  await new Promise(setImmediate);
  assert.match(staff.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive A/);
});

test('revoking fictional access preserves the examples and other profile choices', async () => {
  const { Channel } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const controls = owner.document.getElementById('permission-list').children.map(wrapper => wrapper.children[1]);
  const caregiver = controls.find(select => select.id === 'demo-caregiver-allergies');
  const professional = controls.find(select => select.id === 'demo-professional-allergies');
  caregiver.value = 'edit';
  caregiver.events.change();
  professional.value = 'read';
  professional.events.change();
  findInCard(owner, 'demo-change-allergies').events.click();
  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  assert.match(owner.document.getElementById('demo-sharing-summary').textContent, /Proche fictif : 1 rubrique partagée.*dont 1 modifiable/);
  assert.match(staff.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive B/);

  owner.document.getElementById('demo-revoke-professional').events.click();
  await new Promise(setImmediate);
  assert.equal(professional.value, 'none');
  assert.equal(caregiver.value, 'edit');
  assert.equal(staff.document.getElementById('demo-entries').children[0].children[1].textContent, 'Aucun accès dans cette simulation.');
  assert.match(owner.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive B/);
  assert.match(owner.document.getElementById('demo-history-list').children[0].textContent, /Accès fictifs retirés : Soignant fictif/);

  owner.document.getElementById('demo-revoke-all').events.click();
  assert.equal(caregiver.value, 'none');
  assert.match(owner.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive B/);
  const historyCount = owner.document.getElementById('demo-history-list').children.length;
  owner.document.getElementById('demo-revoke-all').events.click();
  assert.equal(owner.document.getElementById('demo-history-list').children.length, historyCount);
  assert.match(owner.document.getElementById('demo-status').textContent, /Aucun accès fictif à retirer/);
});

test('unavailable cross-tab synchronization is explained without breaking the local demo', () => {
  class UnavailableChannel {
    constructor() { throw new Error('unavailable'); }
  }
  for (const Channel of [undefined, UnavailableChannel]) {
    const demo = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
    assert.match(demo.document.getElementById('demo-sync-status').textContent, /indisponible/);
    findInCard(demo, 'demo-change-allergies').events.click();
    assert.match(demo.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive B/);
  }
});

test('fictional actions stay collapsed until opened and remain open during an edit', () => {
  const demo = openDemo('https://example.test/maquette-carnet-sante.html');
  let actions = demo.document.getElementById('demo-entries').children[0].children[3];
  assert.equal(actions.open, false);
  assert.equal(actions.children[0].textContent, 'Actions fictives');
  actions.open = true;
  actions.events.toggle();
  findInCard(demo, 'demo-change-allergies').events.click();
  actions = demo.document.getElementById('demo-entries').children[0].children[3];
  assert.equal(actions.open, true);
  findInCard(demo, 'demo-presence-allergies').events.click();
  actions = demo.document.getElementById('demo-entries').children[0].children[2];
  assert.equal(actions.open, true);
  demo.document.getElementById('demo-reset').events.click();
  actions = demo.document.getElementById('demo-entries').children[0].children[3];
  assert.equal(actions.open, false);
});

test('a remote fictional update preserves open actions and keyboard focus', async () => {
  const { Channel, channels } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  const entries = owner.document.getElementById('demo-entries');
  const actions = entries.children[0].children[3];
  actions.open = true;
  entries.contains = () => true;
  owner.document.activeElement = {
    id: 'demo-change-allergies',
    closest() { return { id: 'demo-entry-allergies' }; }
  };
  let restored = false;
  const getElementById = owner.document.getElementById.bind(owner.document);
  owner.document.getElementById = id => id === 'demo-change-allergies'
    ? { focus() { restored = true; } }
    : getElementById(id);
  channels[1].postMessage({ type: 'update', category: 'allergies', updated: true });
  await new Promise(setImmediate);
  assert.equal(entries.children[0].children[3].open, true);
  assert.equal(restored, true);
});

test('missing fictional information is distinct from a denied section and follows sharing changes', async () => {
  const { Channel, channels } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const allergy = owner.document.getElementById('permission-list').children
    .map(wrapper => wrapper.children[1]).find(select => select.id === 'demo-professional-allergies');
  findInCard(owner, 'demo-presence-allergies').events.click();
  assert.match(owner.document.getElementById('demo-entries').children[0].children[1].textContent, /non renseignée.*ne signifie pas/);

  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children[1].textContent, 'Aucun accès dans cette simulation.');
  allergy.value = 'read';
  allergy.events.change();
  await new Promise(setImmediate);
  assert.match(staff.document.getElementById('demo-entries').children[0].children[1].textContent, /non renseignée.*ne signifie pas/);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children.length, 2);

  channels[0].postMessage({ type: 'presence', category: 'allergies', present: 'untrusted text' });
  await new Promise(setImmediate);
  assert.match(staff.document.getElementById('demo-entries').children[0].children[1].textContent, /non renseignée/);
  findInCard(owner, 'demo-presence-allergies').events.click();
  await new Promise(setImmediate);
  assert.match(staff.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive A/);
  findInCard(owner, 'demo-presence-allergies').events.click();
  owner.document.getElementById('demo-reset').events.click();
  await new Promise(setImmediate);
  assert.match(owner.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive A/);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children[1].textContent, 'Aucun accès dans cette simulation.');
});

test('additional fictional sections follow the same per-section sharing choices', async () => {
  const { Channel } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const vaccination = owner.document.getElementById('permission-list').children
    .map(wrapper => wrapper.children[1]).find(select => select.id === 'demo-professional-vaccinations');
  vaccination.value = 'read';
  vaccination.events.change();
  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  const cards = staff.document.getElementById('demo-entries').children;
  assert.equal(cards[5].children[1].textContent, 'Aucun accès dans cette simulation.');
  assert.equal(cards[6].children[1].textContent, 'Exemple fictif de vaccination');
  vaccination.value = 'none';
  vaccination.events.change();
  await new Promise(setImmediate);
  assert.equal(staff.document.getElementById('demo-entries').children[6].children[1].textContent, 'Aucun accès dans cette simulation.');
});

test('fictional provenance and review follow edits and never appear in denied sections', async () => {
  const { Channel, channels } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const permission = owner.document.getElementById('permission-list').children
    .map(wrapper => wrapper.children[1]).find(select => select.id === 'demo-professional-allergies');
  permission.value = 'read';
  permission.events.change();
  let card = owner.document.getElementById('demo-entries').children[0];
  assert.match(card.children[2].textContent, /Source fictive : exemple prédéfini.*non simulée/);
  findInCard(owner, 'demo-review-allergies').events.click();
  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  card = staff.document.getElementById('demo-entries').children[0];
  assert.match(card.children[2].textContent, /Vérification simulée uniquement, sans validation médicale/);
  assert.equal(staff.document.getElementById('demo-entries').children[1].children[1].textContent, 'Aucun accès dans cette simulation.');
  assert.equal(staff.document.getElementById('demo-entries').children[1].children[2].id, 'demo-request-treatments');

  findInCard(owner, 'demo-change-allergies').events.click();
  await new Promise(setImmediate);
  card = staff.document.getElementById('demo-entries').children[0];
  assert.match(card.children[2].textContent, /personne accompagnée fictive.*non simulée/);
  channels[0].postMessage({ type: 'meta', category: 'allergies', source: 'untrusted text', reviewed: true });
  await new Promise(setImmediate);
  assert.match(staff.document.getElementById('demo-entries').children[0].children[2].textContent, /non simulée/);

  findInCard(owner, 'demo-presence-allergies').events.click();
  await new Promise(setImmediate);
  assert.equal(staff.document.getElementById('demo-entries').children[0].children.length, 2);
  owner.document.getElementById('demo-reset').events.click();
  await new Promise(setImmediate);
  card = owner.document.getElementById('demo-entries').children[0];
  assert.match(card.children[2].textContent, /exemple prédéfini.*non simulée/);
});

test('health journal demo reports when QR generation is unavailable', async () => {
  const demo = openDemo('https://example.test/maquette-carnet-sante.html');
  await demo.document.getElementById('demo-qr-create').events.click();
  assert.equal(demo.document.getElementById('demo-qr-image').hidden, true);
  assert.match(demo.document.getElementById('demo-qr-status').textContent, /indisponible/);
});

test('health journal demo warns when a local QR cannot open on another device', async () => {
  const demo = openDemo('http://127.0.0.1:39176/maquette-carnet-sante.html', {
    async toDataURL() { return 'data:image/png;base64,example'; }
  });
  await demo.document.getElementById('demo-qr-create').events.click();
  assert.match(demo.document.getElementById('demo-qr-status').textContent, /ne peut pas être ouvert depuis un autre appareil/);
});

test('fictional updates synchronize between tabs without transmitting free text', async () => {
  const { Channel, channels } = makeChannels();
  const owner = openDemo('https://example.test/maquette-carnet-sante.html', undefined, Channel);
  const controls = owner.document.getElementById('permission-list').children;
  const allergy = controls.map(wrapper => wrapper.children[1]).find(select => select.id === 'demo-professional-allergies');
  allergy.value = 'read';
  allergy.events.change();
  findInCard(owner, 'demo-change-allergies').events.click();
  const staff = openDemo('https://example.test/maquette-carnet-sante.html?demo=soignant', undefined, Channel);
  await new Promise(setImmediate);
  let cards = staff.document.getElementById('demo-entries').children;
  assert.match(cards[0].children[1].textContent, /substance fictive B/);
  assert.equal(cards[1].children[1].textContent, 'Aucun accès dans cette simulation.');

  findInCard(owner, 'demo-change-allergies').events.click();
  await new Promise(setImmediate);
  cards = staff.document.getElementById('demo-entries').children;
  assert.match(cards[0].children[1].textContent, /substance fictive A/);
  channels[0].postMessage({ type: 'update', category: 'allergies', updated: 'untrusted text' });
  await new Promise(setImmediate);
  assert.match(staff.document.getElementById('demo-entries').children[0].children[1].textContent, /substance fictive A/);
});
