const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');

test('login and registration identity fields have persistent visible labels', () => {
  for (const [id, label] of [
    ['auth-email', 'Adresse e-mail'], ['auth-password', 'Mot de passe'],
    ['reg-first-name', 'Prénom'], ['reg-last-name', 'Nom de famille'], ['reg-email', 'Adresse e-mail']
  ]) {
    assert.match(source, new RegExp(`<label for="${id}">${label}</label>\\s*<input[^>]*id="${id}"`));
  }
});

test('registration discloses the current language of the terms and privacy policy', () => {
  const step = source.slice(source.indexOf('id="reg-step-4"'), source.indexOf('id="reg-step-error"'));
  assert.match(step, /leurs traductions anglaises sont provisoires\./);
  assert.match(step, /onchange="actualiserConsentementInscription\(this\)"/);
  assert.match(source, /function actualiserConsentementInscription\(checkbox\)[\s\S]*aria-invalid/);
  assert.match(source, /Création du compte en cours…/);
});

test('registration actions are centered and address and time-zone countries are distinct', () => {
  const start = source.indexOf('<div class="registration-actions">');
  const end = source.indexOf('</div>', start);
  assert.ok(start >= 0 && end > start);
  const actions = source.slice(start, end);
  assert.match(actions, /id="reg-previous"/);
  assert.match(actions, /id="reg-next"/);
  assert.match(actions, /id="reg-submit"/);
  assert.match(source, /\.registration-actions\s*\{[^}]*justify-content:\s*center/u);
  assert.match(source, /<label for="reg-postal-country">Pays de l’adresse postale<\/label>/u);
  assert.match(source, /<label for="reg-agenda-country">Pays du fuseau horaire<\/label>/u);
});

test('tablet prices appear with each choice in registration and settings', () => {
  for (const [value, price] of [
    ['purchase', /299 € TTC/],
    ['purchase_premium', /299 € TTC.*Premium à venir à 9,90 € TTC \/ mois/],
    ['rental_premium', /29,90 € TTC \/ mois.*Premium obligatoire à 9 € TTC \/ mois.*38,90 € TTC \/ mois.*12 mois minimum/]
  ]) {
    const options = [...source.matchAll(new RegExp(`<option value="${value}">([^<]+)</option>`, 'g'))]
      .map(match => match[1]).filter(label => label.includes('Premium') || label.includes('Achat seul'));
    assert.equal(options.length, 2, value);
    for (const option of options) assert.match(option, price);
  }
});

function createRegistration(role = 'aidant') {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, {
      id, value: '', hidden: false, disabled: false, checked: false, files: [],
      textContent: '', validity: { valid: true },
      attributes: {}, dataset: {}, style: {},
      setAttribute(name, value) { this.attributes[name] = value; },
      getAttribute(name) { return this.attributes[name] ?? null; },
      removeAttribute(name) { delete this.attributes[name]; },
      after() {},
      focus() { focused = id; },
      querySelector() { return { focus() { focused = id; } }; }
    });
    return elements.get(id);
  };
  let focused;
  const fields = {
    'reg-role': role, 'reg-first-name': 'Marie', 'reg-last-name': 'Martin',
    'reg-email': 'marie@example.com', 'reg-password': 'un-code-secret',
    'reg-confirm-password': 'un-code-secret', 'reg-service-radius': '30',
    'reg-tablet-interest': 'none', 'reg-account-location': 'france', 'reg-birth-date': '1950-01-01',
    'reg-postal-address': '10 rue des Lilas', 'reg-postal-code': '75001',
    'reg-postal-city': 'Paris', 'reg-postal-country': 'France',
    'reg-agenda-country': 'FR', 'reg-agenda-timezone': 'Europe/Paris'
  };
  for (const [id, value] of Object.entries(fields)) get(id).value = value;
  for (const id of ['reg-postal-address', 'reg-postal-code', 'reg-postal-city', 'reg-postal-country']) {
    get(id).setAttribute('aria-describedby', 'reg-postal-explanation');
  }
  if (role === 'establishment') {
    get('reg-establishment-country').value = 'France';
    get('reg-establishment-document').files = [{ type: 'application/pdf', size: 10 }];
  }
  get('reg-role').options = [{ text: role }];
  get('reg-role').selectedIndex = 0;
  get('reg-tablet-interest').options = [{ text: 'Choix de tablette' }];
  get('reg-tablet-interest').selectedIndex = 0;
  get('reg-account-city-select').hidden = true;
  let submissions = 0;
  const context = {
    document: { getElementById: get },
    window: { generationLiaisonTranslate: text => text },
    registrationHomeCoordinates: { latitude: 48, longitude: 2 },
    verifierPhotoProfil(file) { if (file.type !== 'image/png') throw new Error('Photo invalide.'); },
    choisirCommune: async () => ({ name: 'Paris' }),
    soumettreInscription: async () => { submissions++; }
  };
  const start = source.indexOf('    let registrationStep = 1;');
  const end = source.indexOf('    function messageErreurPosition(', start);
  const submitStart = source.indexOf('    async function inscrireUtilisateur()');
  const submitEnd = source.indexOf('    async function soumettreInscription()', submitStart);
  assert.ok(start >= 0 && end > start && submitEnd > submitStart);
  vm.runInNewContext(source.slice(start, end) + source.slice(submitStart, submitEnd) +
    "\nregistrationTimezoneCountries = [{ code: 'FR', timeZones: ['Europe/Paris'] }];" +
    "\nchargerFuseauxInscription = async () => {};", context);
  return { context, get, focused: () => focused, submissions: () => submissions };
}

test('a profile must be selected when registration is not opened from a profile link', async () => {
  assert.match(source, /<select id="reg-role">\s*<option value="">Choisissez votre profil<\/option>/);
  const app = createRegistration('');
  await app.context.etapeSuivanteInscription();
  assert.notEqual(app.get('reg-progress').value, 2);
  assert.equal(app.focused(), 'reg-role');
  assert.match(app.get('reg-step-error').textContent, /Choisissez un type de compte/);
  app.get('reg-role').value = 'senior';
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 2);
  assert.match(source, /document\.getElementById\('reg-role'\)\.value = '';/);
});

test('birth date is validated at the identity step and checked again before submission', async () => {
  const app = createRegistration('senior');
  await app.context.etapeSuivanteInscription();
  for (const date of ['', '1899-12-31', '9999-01-01']) {
    app.get('reg-birth-date').value = date;
    await app.context.etapeSuivanteInscription();
    assert.equal(app.get('reg-progress').value, 2);
    assert.equal(app.focused(), 'reg-birth-date');
    assert.match(app.get('reg-step-error').textContent, /date de naissance/);
    assert.equal(app.get('reg-birth-date').attributes['aria-invalid'], 'true');
  }
  app.get('reg-birth-date').value = '1950-01-01';
  app.get('reg-birth-date').validity.valid = false;
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 2);
  app.get('reg-birth-date').validity.valid = true;
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 3);
  assert.equal(app.get('reg-birth-date').attributes['aria-invalid'], undefined);
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 4);
  app.get('reg-birth-date').value = '';
  await app.context.inscrireUtilisateur();
  assert.equal(app.get('reg-progress').value, 2);
  assert.equal(app.focused(), 'reg-birth-date');
  assert.equal(app.submissions(), 0);
});

test('four steps preserve values and files while navigating back and validate confirmation', async () => {
  const app = createRegistration('pro');
  const file = { type: 'application/pdf', size: 10 };
  app.get('reg-account-photo').files = [{ type: 'image/png', size: 10 }];
  app.get('reg-identity-document').files = [file];
  app.get('reg-kbis-document').files = [file];
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 2);
  app.get('reg-confirm-password').value = 'different';
  app.context.actualiserConfirmationInscription();
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 2);
  assert.match(app.get('reg-step-error').textContent, /ne correspondent pas/);
  assert.equal(app.focused(), 'reg-confirm-password');
  app.get('reg-confirm-password').value = 'un-code-secret';
  app.context.actualiserConfirmationInscription();
  assert.match(app.get('reg-password-status').textContent, /correspondent/);
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 4);
  assert.doesNotMatch(app.get('reg-summary').textContent, /un-code-secret/);
  app.context.etapePrecedenteInscription();
  app.context.etapePrecedenteInscription();
  assert.equal(app.get('reg-confirm-password').value, 'un-code-secret');
  assert.equal(app.get('reg-kbis-document').files[0], file);
  assert.equal(app.get('reg-progress').value, 2);
});

test('each profile retains its own required information and commune errors stay on step three', async () => {
  for (const role of ['senior', 'aidant', 'pro', 'establishment']) {
    const app = createRegistration(role);
    if (role === 'pro') {
      app.get('reg-account-photo').files = [{ type: 'image/png' }];
      app.get('reg-identity-document').files = [{ type: 'application/pdf', size: 10 }];
      app.get('reg-kbis-document').files = [{ type: 'application/pdf', size: 10 }];
    }
    await app.context.etapeSuivanteInscription();
    await app.context.etapeSuivanteInscription();
    if (role === 'establishment') {
      app.get('reg-establishment-country').value = '';
      app.get('reg-establishment-document').files = [];
      await app.context.etapeSuivanteInscription();
      assert.equal(app.focused(), 'reg-establishment-country');
      app.get('reg-establishment-country').value = 'Belgique';
      await app.context.etapeSuivanteInscription();
      assert.equal(app.focused(), 'reg-establishment-document');
      app.get('reg-establishment-document').files = [{ type: 'application/pdf', size: 10 }];
    }
    if (role === 'aidant') {
      app.get('reg-legal-guardian').checked = true;
      await app.context.etapeSuivanteInscription();
      assert.equal(app.get('reg-progress').value, 3);
      app.get('reg-guardian-identity').files = [{ type: 'application/pdf', size: 10 }];
      app.get('reg-guardian-proof').files = [{ type: 'application/pdf', size: 10 }];
    }
    if (role === 'senior') {
      app.context.choisirCommune = async () => { throw new Error('Choisissez une commune.'); };
      await app.context.etapeSuivanteInscription();
      assert.equal(app.get('reg-progress').value, 3);
      assert.match(app.get('reg-step-error').textContent, /commune/);
      app.context.choisirCommune = async () => ({ name: 'Paris' });
    }
    await app.context.etapeSuivanteInscription();
    assert.equal(app.get('reg-progress').value, 4, role);
  }
});

test('multiple account communes explain how to continue without hiding other errors', async () => {
  const app = createRegistration('senior');
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  app.context.choisirCommune = async () => {
    app.get('reg-account-city-select').hidden = false;
    throw new Error('Choisissez une commune dans la liste, puis relancez la recherche.');
  };
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 3);
  assert.equal(app.get('reg-step-error').textContent, 'Choisissez votre commune dans la liste, puis appuyez sur Continuer.');
  assert.equal(app.focused(), 'reg-account-city-select');

  app.context.choisirCommune = async () => { throw new Error('Service indisponible.'); };
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-step-error').textContent, 'Service indisponible.');
  app.context.choisirCommune = async () => ({ name: 'Paris' });
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 4);
});

test('senior and caregiver registration can proceed without a French municipality', async () => {
  for (const role of ['senior', 'aidant']) {
    const app = createRegistration(role);
    let lookups = 0;
    app.context.choisirCommune = async () => { lookups++; return { name: 'Paris' }; };
    app.get('reg-account-location').value = 'other';
    await app.context.etapeSuivanteInscription();
    await app.context.etapeSuivanteInscription();
    await app.context.etapeSuivanteInscription();
    assert.equal(app.get('reg-progress').value, 4);
    assert.equal(lookups, 0);

    app.context.etapePrecedenteInscription();
    app.get('reg-account-location').value = 'invalid';
    await app.context.etapeSuivanteInscription();
    assert.equal(app.get('reg-progress').value, 3);
    assert.equal(app.focused(), 'reg-account-location');
    app.get('reg-account-location').value = 'france';
    await app.context.etapeSuivanteInscription();
    assert.equal(app.get('reg-progress').value, 4);
    assert.equal(lookups, 1);
  }
});

test('the weather location choice reveals its limitations and can be changed back', () => {
  const app = createRegistration('senior');
  const start = source.indexOf('    function actualiserLieuInscription()');
  const end = source.indexOf('    let registrationStep = 1;', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), app.context);
  app.get('reg-account-location').value = 'other';
  app.context.actualiserLieuInscription();
  assert.equal(app.get('reg-account-france-fields').hidden, true);
  assert.equal(app.get('reg-account-location-other').hidden, false);
  app.get('reg-account-location').value = 'france';
  app.context.actualiserLieuInscription();
  assert.equal(app.get('reg-account-france-fields').hidden, false);
  assert.equal(app.get('reg-account-location-other').hidden, true);
});

test('registration sends a municipality only when the French option is chosen', async () => {
  for (const location of ['france', 'other']) {
    const app = createRegistration('senior');
    app.get('reg-account-location').value = location;
    app.get('reg-terms-accepted').checked = true;
    let credentials;
    let lookups = 0;
    app.context.choisirCommune = async () => {
      lookups++;
      return { name: 'Paris', communeCode: '75056', latitude: 48.86, longitude: 2.35 };
    };
    app.context.requestSession = async (path, body) => { credentials = body; };
    app.context.showToast = () => {};
    const start = source.indexOf('    async function soumettreInscription()');
    const end = source.indexOf('    function reinitialiserAlbumJournal()', start);
    assert.ok(start >= 0 && end > start);
    vm.runInNewContext(source.slice(start, end), app.context);
    await app.context.soumettreInscription();
    assert.equal(credentials.requireAccountCommune, location === 'france');
    assert.equal(credentials.agendaCountry, 'FR');
    assert.equal(credentials.agendaTimeZone, 'Europe/Paris');
    assert.equal(lookups, location === 'france' ? 1 : 0);
    if (location === 'france') assert.equal(credentials.accountCommune.code, '75056');
    else assert.equal(credentials.accountCommune, undefined);
  }
});

test('registration requires a country and a matching time zone', async () => {
  const app = createRegistration('senior');
  app.get('reg-account-location').value = 'other';
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  app.get('reg-agenda-country').value = '';
  await app.context.etapeSuivanteInscription();
  assert.equal(app.focused(), 'reg-agenda-country');
  app.get('reg-agenda-country').value = 'FR';
  app.get('reg-agenda-timezone').value = 'America/Toronto';
  await app.context.etapeSuivanteInscription();
  assert.equal(app.focused(), 'reg-agenda-timezone');
  app.get('reg-agenda-timezone').value = 'Europe/Paris';
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 4);
});

test('registration time zones ignore outdated loads and retain a selection on language change', async () => {
  const elements = new Map(), pending = [];
  const node = () => ({
    value: '', disabled: false, hidden: false, textContent: '', children: [],
    append(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; }
  });
  const get = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  get('reg-role').value = 'senior';
  const context = {
    document: { documentElement: { lang: 'fr' }, getElementById: get, createElement: node },
    window: { generationLiaisonTranslate: text => text },
    SERVER_URL: '',
    fetch: url => new Promise(resolve => pending.push({ url, resolve })),
    readResponse: async response => response,
    console: { error() {} }
  };
  const start = source.indexOf('    let registrationStep = 1;');
  const end = source.indexOf('    function actualiserConfirmationInscription()', start);
  vm.runInNewContext(source.slice(start, end), context);
  const french = context.chargerFuseauxInscription();
  context.document.documentElement.lang = 'en';
  const english = context.chargerFuseauxInscription();
  pending[1].resolve({ countries: [{ code: 'CA', name: 'Canada', timeZones: ['America/Toronto', 'America/Vancouver'] }] });
  await english;
  get('reg-agenda-country').value = 'CA';
  context.actualiserFuseauxInscription();
  assert.equal(get('reg-agenda-timezone').value, '');
  get('reg-agenda-timezone').value = 'America/Toronto';
  pending[0].resolve({ countries: [{ code: 'FR', name: 'France', timeZones: ['Europe/Paris'] }] });
  await french;
  assert.equal(get('reg-agenda-country').value, 'CA');
  assert.equal(get('reg-agenda-timezone').value, 'America/Toronto');
  context.document.documentElement.lang = 'fr';
  const reload = context.chargerFuseauxInscription();
  pending[2].resolve({ countries: [{ code: 'CA', name: 'Canada', timeZones: ['America/Toronto', 'America/Vancouver'] }] });
  await reload;
  assert.equal(get('reg-agenda-country').value, 'CA');
  assert.equal(get('reg-agenda-timezone').value, 'America/Toronto');
  context.document.documentElement.lang = 'en';
  const failed = context.chargerFuseauxInscription();
  pending[3].resolve({ countries: [] });
  await failed;
  assert.equal(get('reg-agenda-timezone-retry').hidden, false);
  assert.match(get('reg-agenda-timezone-status').textContent, /Impossible de charger/);
  assert.equal(get('reg-agenda-country').value, 'CA');
  assert.equal(get('reg-agenda-timezone').value, 'America/Toronto');
});

test('registration location agreement is optional and sent only for an explicit senior choice', async () => {
  const input = source.match(/<input[^>]*id="reg-location-consent"[^>]*>/)?.[0];
  assert.ok(input);
  assert.doesNotMatch(input, /\b(?:checked|required)\b/);
  const version = input.match(/data-consent-version="([^"]+)"/)[1];
  for (const [role, checked] of [['senior', false], ['senior', true], ['aidant', true]]) {
    const app = createRegistration(role);
    app.get('reg-account-location').value = 'other';
    app.get('reg-terms-accepted').checked = true;
    app.get('reg-location-consent').checked = checked;
    app.get('reg-location-consent').dataset.consentVersion = version;
    let credentials;
    app.context.requestSession = async (path, body) => { credentials = body; };
    app.context.showToast = () => {};
    app.context.obtenirPositionActuelle = () => { throw new Error('Registration must not capture GPS.'); };
    const start = source.indexOf('    async function soumettreInscription()');
    const end = source.indexOf('    function reinitialiserAlbumJournal()', start);
    vm.runInNewContext(source.slice(start, end), app.context);
    await app.context.soumettreInscription();
    assert.ok(credentials);
    assert.equal(credentials.locationSharingConsent, role === 'senior' && checked ? true : undefined);
    assert.equal(credentials.locationSharingConsentVersion, role === 'senior' && checked ? version : undefined);
  }
});

test('registration clears location agreement on a role change or return to sign-in', () => {
  const app = createRegistration('senior');
  const start = source.indexOf('    function basculerFormulaire(');
  const end = source.indexOf('    function actualiserLieuInscription()', start);
  vm.runInNewContext(source.slice(start, end), app.context);
  app.get('reg-location-consent').checked = true;
  app.context.afficherChampsInscriptionProfessionnel();
  assert.equal(app.get('reg-location-consent-panel').hidden, false);
  assert.equal(app.get('reg-location-consent').checked, true);
  app.get('reg-role').value = 'aidant';
  app.context.afficherChampsInscriptionProfessionnel();
  assert.equal(app.get('reg-location-consent-panel').hidden, true);
  assert.equal(app.get('reg-location-consent').checked, false);
  app.get('reg-role').value = 'senior';
  app.context.afficherChampsInscriptionProfessionnel();
  assert.equal(app.get('reg-location-consent').checked, false);
  app.get('reg-location-consent').checked = true;
  app.context.basculerFormulaire(false);
  assert.equal(app.get('reg-location-consent').checked, false);
});

test('registration sends the completed address even when no tablet is wanted', async () => {
  const app = createRegistration('senior');
  app.get('reg-account-location').value = 'other';
  app.get('reg-terms-accepted').checked = true;
  app.get('reg-postal-address').value = '  10 rue des Lilas  ';
  app.get('reg-postal-code').value = ' 75001 ';
  app.get('reg-postal-city').value = ' Paris ';
  app.get('reg-postal-country').value = ' France ';
  let request;
  app.context.requestSession = async (path, body) => { request = { path, body }; };
  app.context.showToast = () => {};
  const start = source.indexOf('    async function soumettreInscription()');
  const end = source.indexOf('    function reinitialiserAlbumJournal()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), app.context);

  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 4);
  app.get('reg-postal-city').value = '';
  await app.context.inscrireUtilisateur();
  assert.equal(request, undefined);
  assert.equal(app.get('reg-progress').value, 3);
  assert.equal(app.focused(), 'reg-postal-city');

  app.get('reg-postal-city').value = ' Paris ';
  await app.context.etapeSuivanteInscription();
  await app.context.inscrireUtilisateur();
  assert.equal(request.path, '/api/auth/register');
  assert.equal(request.body.tabletInterest, 'none');
  assert.deepEqual(JSON.parse(JSON.stringify(request.body.postalAddress)), {
    street: '10 rue des Lilas', postalCode: '75001', city: 'Paris', country: 'France'
  });
});

test('establishment registration uploads only to the created session and exposes retry on failure', async () => {
  for (const scenario of ['success', 'failure', 'session-changed']) {
    const app = createRegistration('establishment');
    app.get('reg-terms-accepted').checked = true;
    app.get('reg-establishment-document-panel').hidden = true;
    let uploaded = 0, retryShown = false;
    const messages = [];
    app.context.connectedUser = { id: scenario === 'session-changed' ? 'other' : 'created', role: 'establishment' };
    app.context.localStorage = { getItem: () => 'token' };
    app.context.SESSION_KEY = 'session';
    app.context.window.generationLiaisonTranslateError = message => message;
    app.context.requestSession = async () => ({ user: { id: 'created' }, token: 'token' });
    app.context.capturerSessionEtablissement = () => ({ headers: { Authorization: 'Bearer token' }, current: () => true });
    app.context.transmettreDocumentEtablissement = async (country, file, headers) => {
      uploaded++;
      assert.equal(country, 'France');
      assert.equal(file.type, 'application/pdf');
      assert.equal(headers.Authorization, 'Bearer token');
      if (scenario === 'failure') throw new Error('Réseau indisponible.');
    };
    app.context.chargerDocumentEtablissement = async () => {};
    app.get('establishment-document-panel').hidden = true;
    app.context.document.querySelector = () => ({});
    app.context.ouvrirActionEtablissement = () => { retryShown = true; };
    app.context.showToast = message => messages.push(message);
    const start = source.indexOf('    async function soumettreInscription()');
    const end = source.indexOf('    function reinitialiserAlbumJournal()', start);
    vm.runInNewContext(source.slice(start, end), app.context);
    await app.context.soumettreInscription();
    assert.equal(uploaded, scenario === 'session-changed' ? 0 : 1);
    assert.equal(retryShown, scenario === 'failure');
    if (scenario === 'failure') {
      assert.match(messages[0], /Compte créé, mais justificatif non envoyé/);
      assert.equal(app.get('establishment-document-country').value, 'France');
    }
  }
});

test('a concurrent sign-in does not claim the registration was created', async () => {
  const app = createRegistration('senior');
  app.get('reg-account-location').value = 'other';
  app.get('reg-terms-accepted').checked = true;
  app.context.connectedUser = { role: 'pro', verificationStatus: 'pending' };
  app.context.window.generationLiaisonTranslateError = message => message;
  const messages = [];
  app.context.showToast = message => messages.push(message);
  app.context.requestSession = async () => {
    throw Object.assign(new Error('Une connexion ou création de compte est déjà en cours.'),
      { code: 'AUTH_REQUEST_IN_PROGRESS' });
  };
  const start = source.indexOf('    async function soumettreInscription()');
  const end = source.indexOf('    function reinitialiserAlbumJournal()', start);
  vm.runInNewContext(source.slice(start, end), app.context);
  await app.context.soumettreInscription();
  assert.deepEqual(messages, ['Une connexion ou création de compte est déjà en cours.']);
});

test('submission cannot bypass confirmation and rechecks changes before sending', async () => {
  const app = createRegistration('establishment');
  await app.context.inscrireUtilisateur();
  assert.equal(app.submissions(), 0);
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  app.get('reg-password').value = 'different-code';
  await app.context.inscrireUtilisateur();
  assert.equal(app.submissions(), 0);
  assert.equal(app.get('reg-progress').value, 2);
  assert.equal(app.focused(), 'reg-confirm-password');
  app.get('reg-confirm-password').value = 'different-code';
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  await app.context.inscrireUtilisateur();
  assert.equal(app.submissions(), 1);
});

test('invalid professional and guardian documents are rejected before submission', async () => {
  for (const role of ['pro', 'aidant']) {
    const app = createRegistration(role);
    if (role === 'pro') app.get('reg-account-photo').files = [{ type: 'image/png' }];
    else app.get('reg-legal-guardian').checked = true;
    await app.context.etapeSuivanteInscription();
    await app.context.etapeSuivanteInscription();
    const ids = role === 'pro' ? ['reg-identity-document', 'reg-kbis-document']
      : ['reg-guardian-identity', 'reg-guardian-proof'];
    app.get(ids[0]).files = [{ type: 'application/pdf', size: 10 }];
    app.get(ids[1]).files = [{ type: 'application/pdf', size: 10 * 1024 * 1024 + 1 }];
    await app.context.etapeSuivanteInscription();
    assert.equal(app.get('reg-progress').value, 3);
    assert.equal(app.focused(), ids[1]);
    assert.equal(app.submissions(), 0);
  }
});

test('invalid email or missing professional photo prevents advancing', async () => {
  const app = createRegistration('pro');
  await app.context.etapeSuivanteInscription();
  app.get('reg-email').validity.valid = false;
  await app.context.etapeSuivanteInscription();
  assert.equal(app.focused(), 'reg-email');
  app.get('reg-email').validity.valid = true;
  await app.context.etapeSuivanteInscription();
  assert.equal(app.focused(), 'reg-account-photo');
  assert.equal(app.get('reg-progress').value, 2);
});

test('the commune lookup cannot be triggered twice while it is pending', async () => {
  const app = createRegistration('senior');
  let resolveLookup;
  let calls = 0;
  app.context.choisirCommune = () => {
    calls++;
    return new Promise(resolve => { resolveLookup = resolve; });
  };
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  const pending = app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  assert.equal(calls, 1);
  assert.equal(app.get('reg-previous').disabled, true);
  assert.equal(app.get('reg-step-status').textContent, 'Recherche de la commune…');
  resolveLookup({ name: 'Paris' });
  await pending;
  assert.equal(app.get('reg-progress').value, 4);
  assert.equal(app.get('reg-previous').disabled, false);
  assert.equal(app.get('reg-step-status').textContent, '');
});

test('retrying a commune search clears the old error and reports a new failure', async () => {
  const app = createRegistration('aidant');
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  app.context.choisirCommune = async () => { throw new Error('Première erreur.'); };
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-step-error').hidden, false);
  let rejectLookup;
  app.context.choisirCommune = () => new Promise((resolve, reject) => { rejectLookup = reject; });
  const pending = app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-step-error').hidden, true);
  assert.equal(app.get('reg-step-status').textContent, 'Recherche de la commune…');
  rejectLookup(new Error('Service indisponible.'));
  await pending;
  assert.equal(app.get('reg-step-status').textContent, '');
  assert.equal(app.get('reg-step-error').textContent, 'Service indisponible.');
  assert.equal(app.get('reg-step-error').hidden, false);
  assert.equal(app.get('reg-next').disabled, false);
});

test('every tablet choice requires a complete address and preserves it when returning', async () => {
  for (const choice of ['none', 'purchase', 'purchase_premium', 'rental_premium']) {
    const app = createRegistration('establishment');
    await app.context.etapeSuivanteInscription();
    await app.context.etapeSuivanteInscription();
    app.get('reg-tablet-interest').value = choice;
    for (const id of ['reg-postal-address', 'reg-postal-code', 'reg-postal-city', 'reg-postal-country']) app.get(id).value = '';
    await app.context.etapeSuivanteInscription();
    assert.equal(app.get('reg-progress').value, 3);
    assert.equal(app.focused(), 'reg-postal-address');
    assert.equal(app.get('reg-postal-address').attributes['aria-invalid'], 'true');
    assert.equal(app.get('reg-postal-address').attributes['aria-errormessage'], 'reg-step-error');
    app.get('reg-postal-address').value = '10 rue des Lilas';
    await app.context.etapeSuivanteInscription();
    assert.equal(app.focused(), 'reg-postal-code');
    assert.equal(app.get('reg-postal-address').attributes['aria-invalid'], undefined);
    assert.equal(app.get('reg-postal-address').attributes['aria-errormessage'], undefined);
    assert.equal(app.get('reg-postal-code').attributes['aria-invalid'], 'true');
    assert.equal(app.get('reg-postal-code').attributes['aria-errormessage'], 'reg-step-error');
    app.get('reg-postal-code').value = '75001';
    app.get('reg-postal-city').value = 'Paris';
    app.get('reg-postal-country').value = 'France';
    await app.context.etapeSuivanteInscription();
    assert.equal(app.get('reg-postal-code').attributes['aria-invalid'], undefined);
    assert.equal(app.get('reg-postal-code').attributes['aria-errormessage'], undefined);
    assert.equal(app.get('reg-tablet-interest').value, choice);
    assert.match(app.get('reg-postal-summary').textContent, /75001 Paris/);
    await app.context.inscrireUtilisateur();
    assert.equal(app.submissions(), 1);
  }
});

test('tablet choice and delivery address are requested together before the review', async () => {
  const step3 = source.slice(source.indexOf('id="reg-step-3"'), source.indexOf('id="reg-step-4"'));
  assert.ok(step3.indexOf('id="reg-tablet-interest"') < step3.indexOf('id="reg-postal-address"'));
  const app = createRegistration('establishment');
  app.get('reg-tablet-interest').value = '';
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 3);
  assert.equal(app.focused(), 'reg-tablet-interest');
  app.get('reg-tablet-interest').value = 'none';
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 4);
  assert.match(app.get('reg-tablet-summary').textContent, /Choix de tablette/);
  app.get('reg-tablet-interest').value = 'purchase';
  app.get('reg-postal-address').value = '';
  await app.context.inscrireUtilisateur();
  assert.equal(app.submissions(), 0);
  assert.equal(app.get('reg-progress').value, 3);
  assert.equal(app.focused(), 'reg-postal-address');
});

test('registration identifies an address field containing a control character before review', async () => {
  const app = createRegistration('establishment');
  app.get('reg-postal-city').value = 'Pa\u0007ris';
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 3);
  assert.equal(app.focused(), 'reg-postal-city');
  assert.match(app.get('reg-step-error').textContent, /caractère invisible non autorisé/);
  assert.equal(app.get('reg-postal-city').attributes['aria-invalid'], 'true');
  assert.equal(app.get('reg-postal-city').attributes['aria-errormessage'], 'reg-step-error');
  app.get('reg-postal-city').value = 'Paris';
  await app.context.etapeSuivanteInscription();
  assert.equal(app.get('reg-progress').value, 4);
  assert.equal(app.get('reg-postal-city').attributes['aria-invalid'], undefined);
  assert.equal(app.get('reg-postal-city').attributes['aria-errormessage'], undefined);
});

test('correcting the flagged address field clears its error without waiting for the next step', async () => {
  for (const id of ['reg-postal-address', 'reg-postal-code', 'reg-postal-city', 'reg-postal-country']) {
    assert.match(source, new RegExp(`<input id="${id}"[^>]*aria-describedby="reg-postal-explanation"`));
    assert.match(source, new RegExp(`<input id="${id}"[^>]*oninput="actualiserErreurAdresseInscription\\(this\\)"[^>]*onchange="actualiserErreurAdresseInscription\\(this\\)"`));
    const app = createRegistration('establishment');
    const field = app.get(id);
    field.value = '';
    await app.context.etapeSuivanteInscription();
    await app.context.etapeSuivanteInscription();
    await app.context.etapeSuivanteInscription();
    assert.equal(app.focused(), id);
    assert.equal(field.attributes['aria-describedby'], 'reg-postal-explanation reg-step-error');
    field.value = '  ';
    app.context.actualiserErreurAdresseInscription(field);
    assert.equal(app.get('reg-step-error').hidden, false);
    field.value = 'A\u0007B';
    app.context.actualiserErreurAdresseInscription(field);
    assert.equal(app.get('reg-step-error').hidden, false);
    app.context.actualiserErreurAdresseInscription(app.get(id === 'reg-postal-city' ? 'reg-postal-code' : 'reg-postal-city'));
    assert.equal(app.get('reg-step-error').hidden, false);
    field.value = 'Valide';
    field.validity.valid = false;
    app.context.actualiserErreurAdresseInscription(field);
    assert.equal(app.get('reg-step-error').hidden, false);
    field.validity.valid = true;
    app.context.actualiserErreurAdresseInscription(field);
    assert.equal(app.get('reg-step-error').hidden, true);
    assert.equal(field.attributes['aria-invalid'], undefined);
    assert.equal(field.attributes['aria-errormessage'], undefined);
    assert.equal(field.attributes['aria-describedby'], 'reg-postal-explanation');
    assert.equal(app.get('reg-step-error').dataset.registrationMessage, undefined);
  }
});

test('registration error descriptions preserve existing and subsequently added help text', () => {
  const app = createRegistration();
  const field = app.get('reg-confirm-password');
  field.setAttribute('aria-describedby', 'reg-password-status');
  app.context.afficherErreurEtapeInscription({ field: field.id, message: 'Erreur' });
  assert.equal(field.attributes['aria-describedby'], 'reg-password-status reg-step-error');
  field.setAttribute('aria-describedby', 'reg-password-status reg-step-error additional-help');
  app.context.masquerErreurEtapeInscription();
  assert.equal(field.attributes['aria-describedby'], 'reg-password-status additional-help');
  field.setAttribute('aria-describedby', 'reg-step-error');
  app.context.afficherErreurEtapeInscription({ field: field.id, message: 'Erreur' });
  app.context.masquerErreurEtapeInscription();
  assert.equal(field.attributes['aria-describedby'], 'reg-step-error');
  field.setAttribute('aria-describedby', 'reg-password-status');
  app.context.afficherErreurEtapeInscription({ field: field.id, message: 'Erreur' });
  const other = app.get('reg-email');
  app.context.afficherErreurEtapeInscription({ field: other.id, message: 'Autre erreur' });
  assert.equal(field.attributes['aria-describedby'], 'reg-password-status');
  assert.equal(field.attributes['aria-invalid'], undefined);
  assert.equal(other.attributes['aria-describedby'], 'reg-step-error');
  app.context.masquerErreurEtapeInscription();
  assert.equal(other.attributes['aria-describedby'], undefined);
});

test('address errors follow real browser input and change events', { skip: !browserPath }, async () => {
  const step = source.slice(source.indexOf('id="reg-step-3"'), source.indexOf('id="reg-step-4"'));
  const address = step.match(/<section class="form-card" style="text-align:left;">\s*<h3>Adresse postale obligatoire<\/h3>[\s\S]*?<\/section>/);
  const start = source.indexOf('    function contientCaractereControleAdresse(');
  const end = source.indexOf('    function actualiserConsentementInscription(', start);
  assert.ok(address && start >= 0 && end > start);
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body>
    ${address[0]}<span id="reg-step-error-anchor" hidden></span><p id="reg-step-error" role="alert" hidden></p>
    <script>window.generationLiaisonTranslate = text => text; ${source.slice(start, end)}</script></body></html>`;
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}/`,
      "document.readyState === 'complete' && !!document.getElementById('reg-postal-address')");
    await page.viewport(390, 844);
    await page.evaluate("afficherErreurEtapeInscription({ field: 'reg-postal-address', message: 'Complétez toute votre adresse postale.' })");
    assert.equal(await page.evaluate("document.activeElement.id"), 'reg-postal-address');
    assert.equal(await page.evaluate("document.getElementById('reg-postal-address').nextElementSibling.id"), 'reg-step-error');
    assert.equal(await page.evaluate("document.getElementById('reg-postal-address').getAttribute('aria-describedby')"), 'reg-postal-explanation reg-step-error');
    await page.fill('#reg-postal-city', 'Paris');
    assert.equal(await page.evaluate("document.getElementById('reg-step-error').hidden"), false);
    await page.fill('#reg-postal-address', '   ');
    assert.equal(await page.evaluate("document.getElementById('reg-step-error').hidden"), false);
    await page.fill('#reg-postal-address', '10 rue des Lilas');
    assert.equal(await page.evaluate("document.getElementById('reg-step-error').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('reg-step-error-anchor').nextElementSibling.id"), 'reg-step-error');
    assert.equal(await page.evaluate("document.getElementById('reg-postal-address').getAttribute('aria-invalid')"), null);
    assert.equal(await page.evaluate("document.getElementById('reg-postal-address').getAttribute('aria-describedby')"), 'reg-postal-explanation');
    await page.evaluate(`(() => {
      afficherErreurEtapeInscription({ field: 'reg-postal-country', message: 'Complétez toute votre adresse postale.' });
      const country = document.getElementById('reg-postal-country');
      country.value = 'France';
      country.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    assert.equal(await page.evaluate("document.getElementById('reg-step-error').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('reg-postal-country').getAttribute('aria-errormessage')"), null);
    assert.deepEqual(page.errors, []);
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('public registration preserves and describes address errors through navigation and language changes', { skip: !browserPath }, async () => {
  const files = new Set([
    'app-mobile.html', 'language.js', 'discovery-catalog.js', 'recipe-details.js',
    'recipe-guide.js', 'accessibility-controls.js', 'help-bubbles.js', 'geolocation-client.js',
    'qr-client.js', 'push-client.js', 'urgent-call-client.js', 'lost-person-ui.js', 'accessibility.css'
  ]);
  const scripts = new Set(['geolocation-client.js', 'qr-client.js', 'push-client.js', 'urgent-call-client.js']);
  const server = http.createServer((request, response) => {
    const file = new URL(request.url, 'http://localhost').pathname.slice(1);
    if (file === 'api/auth/agenda-timezone-options') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ countries: [
        { code: 'FR', name: 'France', timeZones: ['Europe/Paris'] },
        { code: 'CA', name: 'Canada', timeZones: ['America/Toronto', 'America/Vancouver'] }
      ] }));
      return;
    }
    if (!files.has(file)) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8'
        : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8'
    });
    response.end(fs.readFileSync(path.join(__dirname, '..', ...(scripts.has(file) ? ['scripts', file] : [file]))));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}/app-mobile.html`,
      "document.readyState === 'complete' && !!window.generationLiaisonSetLanguage");
    await page.viewport(320, 700);
    await page.reduceMotion(true);
    await page.evaluate('basculerFormulaire(true)');
    await page.select('#reg-role', 'aidant');
    await page.click('#reg-next');
    await page.wait("document.getElementById('reg-progress').value === 2");
    await page.fill('#reg-first-name', 'Marie');
    await page.fill('#reg-last-name', 'Martin');
    await page.evaluate("document.getElementById('reg-birth-date').value = '1950-01-01'");
    await page.fill('#reg-email', 'marie@example.test');
    await page.fill('#reg-password', 'un-code-secret');
    await page.fill('#reg-confirm-password', 'un-code-secret');
    await page.click('#reg-next');
    await page.wait("document.getElementById('reg-progress').value === 3");
    await page.select('#reg-tablet-interest', 'none');
    await page.select('#reg-account-location', 'other');
    await page.click('#reg-next');
    await page.wait("!document.getElementById('reg-step-error').hidden");
    assert.equal(await page.evaluate('document.activeElement.id'), 'reg-postal-address');
    assert.equal(await page.evaluate("document.getElementById('reg-postal-address').nextElementSibling.id"), 'reg-step-error');
    await page.wait("getComputedStyle(document.getElementById('reg-postal-address')).borderColor === 'rgb(180, 35, 24)'");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('reg-postal-address')).outlineStyle"), 'solid');
    assert.equal(await page.evaluate(`(() => {
      const rect = document.getElementById('reg-step-error').getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    })()`), true);
    assert.equal(await page.evaluate("document.getElementById('reg-postal-address').getAttribute('aria-describedby')"), 'reg-postal-explanation reg-step-error');
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('#reg-step-error'), 'Complete your full postal address.');
    assert.equal(await page.evaluate('document.activeElement.id'), 'reg-postal-address');
    await page.fill('#reg-postal-address', '10 rue des Lilas');
    assert.equal(await page.evaluate("document.getElementById('reg-step-error').hidden"), true);
    await page.wait("getComputedStyle(document.getElementById('reg-postal-address')).borderColor !== 'rgb(180, 35, 24)'");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('reg-postal-address')).boxShadow"), 'none');
    assert.equal(await page.evaluate("document.getElementById('reg-step-error-anchor').nextElementSibling.id"), 'reg-step-error');
    assert.equal(await page.evaluate("document.getElementById('reg-postal-address').getAttribute('aria-describedby')"), 'reg-postal-explanation');
    await page.fill('#reg-postal-code', '75001');
    await page.fill('#reg-postal-city', 'Paris');
    await page.fill('#reg-postal-country', 'France');
    await page.wait("!document.getElementById('reg-agenda-country').disabled");
    await page.select('#reg-agenda-country', 'CA');
    assert.equal(await page.evaluate("document.getElementById('reg-agenda-timezone').value"), '');
    await page.select('#reg-agenda-timezone', 'America/Toronto');
    await page.evaluate("window.generationLiaisonSetLanguage('fr')");
    await page.wait("document.getElementById('reg-agenda-timezone-status').textContent === ''");
    assert.equal(await page.evaluate("document.getElementById('reg-agenda-country').value"), 'CA');
    assert.equal(await page.evaluate("document.getElementById('reg-agenda-timezone').value"), 'America/Toronto');
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await page.select('#reg-agenda-country', 'FR');
    assert.equal(await page.evaluate("document.getElementById('reg-agenda-timezone').value"), 'Europe/Paris');
    await page.click('#reg-next');
    await page.wait("document.getElementById('reg-progress').value === 4");
    assert.match(await page.text('#reg-postal-summary'), /10 rue des Lilas, 75001 Paris, France/);
    await page.click('#reg-previous');
    assert.equal(await page.evaluate("document.getElementById('reg-postal-address').value"), '10 rue des Lilas');
    assert.equal(await page.evaluate("document.getElementById('reg-postal-country').value"), 'France');
    await page.fill('#reg-postal-address', '');
    await page.click('#reg-next');
    await page.wait("!document.getElementById('reg-step-error').hidden");
    await page.click('#reg-previous');
    await page.fill('#reg-email', '');
    await page.click('#reg-next');
    await page.wait("!document.getElementById('reg-step-error').hidden");
    assert.equal(await page.evaluate('document.activeElement.id'), 'reg-email');
    await page.wait("getComputedStyle(document.getElementById('reg-email')).borderColor === 'rgb(180, 35, 24)'");
    assert.equal(await page.evaluate("document.getElementById('reg-step-error-anchor').nextElementSibling.id"), 'reg-step-error');
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('reg-step-error')).display !== 'none'"), true);
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
