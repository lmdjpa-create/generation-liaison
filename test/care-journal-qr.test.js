const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
const start = source.indexOf('    let careQrRevision = 0;');
const end = source.indexOf('    let careLoadId = 0;', start);
const residentId = 'c5a5bb01-bdc4-445f-a12a-dd7f86f9fabc';

function setup(role) {
  let authorization = 'Bearer old', load = async () => true;
  const elements = new Map(), calls = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', hidden: false, options: [], open: true,
      classList: { contains: () => true },
      removeAttribute(name) { delete this[name]; },
      addEventListener() {}, dispatchEvent(event) { calls.push(event.type); },
      pause() {}, play: async () => {}
    });
    return elements.get(id);
  }
  const context = {
    connectedUser: { id: role === 'senior' ? residentId : 'staff', role },
    notificationPreferencesSession: { userId: role === 'senior' ? residentId : 'staff', role, authorization },
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: element, addEventListener() {}, hidden: false },
    window: {
      generationLiaisonTranslate: text => text,
      generationLiaisonTranslateError: message => message,
      generationLiaisonQRCode: { toDataURL: async value => `image:${value}` }
    },
    navigator: {}, Event: class { constructor(type) { this.type = type; } },
    chargerResidentsSoignant: () => load(),
    chargerCarnetEtablissement: async role => { calls.push(`journal:${role}`); },
    setTimeout, clearTimeout
  };
  vm.runInNewContext(source.slice(start, end), context);
  return { context, element, calls, setAuthorization: value => { authorization = value; }, setLoad: value => { load = value; } };
}

test('resident QR contains only the account identifier and is discarded after a session change', async () => {
  const app = setup('senior');
  await app.context.creerQrCarnetEtablissement();
  assert.equal(app.element('care-senior-qr-code').textContent, `GLC1:${residentId}`);
  assert.equal(app.element('care-senior-qr-image').src, `image:GLC1:${residentId}`);

  let finish;
  app.context.window.generationLiaisonQRCode.toDataURL = () => new Promise(resolve => { finish = resolve; });
  const pending = app.context.creerQrCarnetEtablissement();
  app.setAuthorization('Bearer new');
  finish('old-image');
  await pending;
  assert.equal(app.element('care-senior-qr-image').hidden, true);
  assert.equal(app.element('care-senior-qr-image').src, undefined);
});

test('staff QR opens only a resident returned by the authorized list', async () => {
  const app = setup('staff');
  const select = app.element('care-staff-resident');
  select.options = [{ value: residentId }];
  await app.context.ouvrirCarnetParQr(`GLC1:${residentId}`);
  assert.equal(select.value, residentId);
  assert.deepEqual(app.calls, ['change', 'journal:staff']);

  app.calls.length = 0;
  select.options = [];
  await app.context.ouvrirCarnetParQr(`GLC1:${residentId}`);
  assert.deepEqual(app.calls, []);
  assert.match(app.element('care-staff-qr-status').textContent, /partage non autorisé/);
  await app.context.ouvrirCarnetParQr('not-a-qr');
  assert.match(app.element('care-staff-qr-status').textContent, /non reconnu/);
});

test('late resident lookup cannot open a journal in a different session', async () => {
  const app = setup('staff');
  app.element('care-staff-resident').options = [{ value: residentId }];
  let finish;
  app.setLoad(() => new Promise(resolve => { finish = resolve; }));
  const pending = app.context.ouvrirCarnetParQr(`GLC1:${residentId}`);
  app.setAuthorization('Bearer new');
  finish(true);
  await pending;
  assert.deepEqual(app.calls, []);
});

test('late camera permission is stopped after the scanning session ends', async () => {
  const app = setup('staff');
  let finish, stopped = false;
  app.context.window.BarcodeDetector = class {};
  app.context.navigator.mediaDevices = { getUserMedia: () => new Promise(resolve => { finish = resolve; }) };
  const pending = app.context.demarrerScanQrCarnet();
  app.context.arreterScanQrCarnet();
  finish({ getTracks: () => [{ stop: () => { stopped = true; } }] });
  await pending;
  assert.equal(stopped, true);
  assert.equal(app.element('care-staff-qr-video').srcObject, null);
});

test('scanning a valid QR stops the camera and opens the authorized journal', async () => {
  const app = setup('staff');
  let stopped = false;
  app.element('care-staff-resident').options = [{ value: residentId }];
  app.context.window.BarcodeDetector = class {
    async detect() { return [{ rawValue: `GLC1:${residentId}` }]; }
  };
  app.context.navigator.mediaDevices = {
    getUserMedia: async () => ({ getTracks: () => [{ stop: () => { stopped = true; } }] })
  };
  await app.context.demarrerScanQrCarnet();
  await new Promise(setImmediate);
  assert.equal(stopped, true);
  assert.deepEqual(app.calls, ['change', 'journal:staff']);
  assert.equal(app.element('care-staff-qr-video').srcObject, null);
});
