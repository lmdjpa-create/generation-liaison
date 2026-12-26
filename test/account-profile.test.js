const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
const start = source.indexOf('    function afficherAvatarProfil()');
const end = source.indexOf('    function reinitialiserTachesPartagees()', start);
assert.ok(start >= 0 && end > start);
const addressValidationStart = source.indexOf('    function contientCaractereControleAdresse(');
const addressValidationEnd = source.indexOf('    function afficherErreurEtapeInscription(', addressValidationStart);
assert.ok(addressValidationStart >= 0 && addressValidationEnd > addressValidationStart);
const addressValidation = source.slice(addressValidationStart, addressValidationEnd);

function createProfile() {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', checked: false, hidden: false, textContent: '', dataset: {} });
    return elements.get(id);
  };
  const image = { hidden: true, removeAttribute() { delete this.src; } };
  const fallback = { hidden: false, textContent: '' };
  const revoked = [];
  let resolveFetch;
  const context = {
    document: {
      getElementById: element,
      querySelectorAll: () => [{ querySelector: selector => selector === 'img' ? image : fallback }]
    },
    window: { generationLiaisonTranslate: value => value },
    URL: { createObjectURL: () => 'blob:profile', revokeObjectURL: url => revoked.push(url) },
    SERVER_URL: '',
    planningRequest: () => new Promise(() => {}),
    authHeaders: () => ({ Authorization: 'Bearer test' }),
    console: { error() {} },
    fetch: () => new Promise(resolve => { resolveFetch = resolve; })
  };
  vm.runInNewContext(`
    let connectedUser = null, accountPhotoObjectUrl = null, accountProfileRevision = 0, accountPhotoLoadId = 0;
    ${source.slice(start, end)}
    globalThis.setUser = user => { connectedUser = user; reinitialiserProfil(); };
    globalThis.load = chargerPhotoProfil;
    globalThis.checkFile = verifierPhotoProfil;
  `, context);
  return { context, element, image, fallback, revoked, resolveFetch: value => resolveFetch(value) };
}

test('profile avatars follow civility, load privately and clear on logout', async () => {
  const app = createProfile();
  app.context.setUser({ role: 'aidant', civility: 'mrs', hasAccountPhoto: true });
  assert.equal(app.fallback.textContent, '👩');
  const loading = app.context.load();
  app.resolveFetch({ ok: true, blob: async () => ({}) });
  assert.equal(await loading, true);
  assert.equal(app.image.src, 'blob:profile');
  assert.equal(app.fallback.hidden, true);
  app.context.setUser(null);
  assert.equal(app.image.hidden, true);
  assert.equal(app.fallback.textContent, '🧑');
  assert.deepEqual(app.revoked, ['blob:profile']);
});

test('late profile downloads cannot replace a different account and invalid files are rejected', async () => {
  const app = createProfile();
  app.context.setUser({ role: 'senior', civility: 'mr', hasAccountPhoto: true });
  const loading = app.context.load();
  app.context.setUser({ role: 'pro', civility: 'mrs', hasAccountPhoto: false });
  app.resolveFetch({ ok: true, blob: async () => ({}) });
  assert.equal(await loading, false);
  assert.equal(app.fallback.textContent, '👩');
  assert.equal(app.image.hidden, true);
  assert.throws(() => app.context.checkFile({ type: 'image/svg+xml', size: 12 }));
  assert.throws(() => app.context.checkFile({ type: 'image/png', size: 2 * 1024 * 1024 + 1 }));
  assert.doesNotThrow(() => app.context.checkFile({ type: 'image/jpeg', size: 1 }));
});

test('settings reflect the saved photo-sharing choice', () => {
  const app = createProfile();
  app.context.setUser({ role: 'aidant', shareAccountPhoto: true });
  assert.equal(app.element('account-photo-sharing').checked, true);
  app.context.setUser({ role: 'aidant', shareAccountPhoto: false });
  assert.equal(app.element('account-photo-sharing').checked, false);
});

test('each profile avatar opens the photo chooser in profile settings', () => {
  const avatars = [...source.matchAll(/<button\b[^>]*class="[^"]*\baccount-avatar\b[^"]*"[^>]*>/g)];
  assert.equal(avatars.length, 4);
  for (const [avatar] of avatars) {
    assert.match(avatar, /type="button"/);
    assert.match(avatar, /aria-label="Ajouter ou modifier ma photo de profil"/);
    assert.match(avatar, /onclick="ouvrirPhotoProfil\(\)"/);
  }
  const begin = source.indexOf('    function ouvrirPhotoProfil()');
  const finish = source.indexOf('    function afficherAvatarProfil()', begin);
  assert.ok(begin >= 0 && finish > begin);
  for (const role of ['senior', 'aidant', 'pro']) {
    let active = false;
    let chooser = 0;
    let navigations = 0;
    const details = { open: false, scrollIntoView() {} };
    const context = {
      document: {
        getElementById: id => id === 'screen-settings'
          ? { classList: { contains: () => active } }
          : { click: () => { chooser++; } },
        querySelector: () => details
      },
      switchScreen: screen => { assert.equal(screen, 'settings'); active = true; navigations++; }
    };
    vm.runInNewContext(`let connectedUser = { role: ${JSON.stringify(role)} }; ${source.slice(begin, finish)}; ouvrirPhotoProfil(); ouvrirPhotoProfil();`, context);
    assert.equal(navigations, 1);
    assert.equal(details.open, true);
    assert.equal(chooser, 2);
  }
});

test('profile errors use translated fallbacks without changing server messages', async () => {
  const begin = source.indexOf('    function configurerProfil()');
  const end = source.indexOf('    let tabletSettingsRevision', begin);
  assert.ok(begin >= 0 && end > begin);
  const handlers = {};
  const uploadButton = { disabled: false };
  const elements = {
    'account-profile-status': { textContent: '' },
    'account-profile-form': { addEventListener: (name, fn) => { handlers.profile = fn; } },
    'account-photo-form': { addEventListener: (name, fn) => { handlers.photo = fn; } },
    'account-photo-delete': { disabled: false, addEventListener: (name, fn) => { handlers.delete = fn; } },
    'account-civility': { value: 'unspecified' },
    'account-photo-sharing': { checked: false },
    'account-photo-file': { files: [{ type: 'image/png', size: 1 }] }
  };
  const translations = {
    'Impossible de modifier votre profil.': 'Unable to update your profile.',
    'Impossible d’enregistrer votre photo de profil.': 'Unable to save your profile photo.',
    'Impossible de supprimer votre photo de profil.': 'Unable to delete your profile photo.'
  };
  let error = new Error('');
  const context = {
    document: {
      getElementById: id => elements[id],
      querySelector: () => uploadButton
    },
    window: {
      generationLiaisonTranslate: text => translations[text] || text,
      generationLiaisonTranslateError: (message, fallback) => message || translations[fallback] || fallback
    },
    connectedUser: { role: 'senior' },
    accountProfileRevision: 0,
    planningRequest: async () => { throw error; },
    enregistrerPhotoProfil: async () => { throw error; }
  };
  vm.runInNewContext(`${source.slice(begin, end)}; configurerProfil();`, context);
  await handlers.profile({ preventDefault() {} });
  assert.equal(elements['account-profile-status'].textContent, translations['Impossible de modifier votre profil.']);
  await handlers.photo({ preventDefault() {}, currentTarget: { querySelector: () => uploadButton } });
  assert.equal(elements['account-profile-status'].textContent, translations['Impossible d’enregistrer votre photo de profil.']);
  assert.equal(uploadButton.disabled, false);
  await handlers.delete({ currentTarget: elements['account-photo-delete'] });
  assert.equal(elements['account-profile-status'].textContent, translations['Impossible de supprimer votre photo de profil.']);
  error = new Error('Détail du serveur');
  await handlers.profile({ preventDefault() {} });
  assert.equal(elements['account-profile-status'].textContent, 'Détail du serveur');
});

test('tablet settings can retry loading and discard responses after a session change', async () => {
  const begin = source.indexOf('    let tabletSettingsRevision = 0;');
  const finish = source.indexOf('    function actualiserCompteurNoteTache(', begin);
  assert.ok(begin >= 0 && finish > begin);
  assert.match(source, /<button type="button" data-tablet-retry hidden>Réessayer<\/button>/);
  const detailsList = [];
  const makeDetails = () => {
    const handlers = {};
    const form = {
      elements: Object.fromEntries(['interest', 'street', 'postalCode', 'city', 'country'].map(name => [name, {
        value: '', attributes: {}, focus() { this.focused = true; },
        setAttribute(key, value) { this.attributes[key] = value; },
        removeAttribute(key) { delete this.attributes[key]; }
      }])),
      addEventListener(name, fn) { handlers[name] = fn; },
      reset() { for (const element of Object.values(this.elements)) element.value = ''; }
    };
    const fieldset = { disabled: true };
    const status = { textContent: '' };
    const retry = { hidden: true, addEventListener(name, fn) { handlers.retry = fn; } };
    const details = {
      open: true,
      addEventListener(name, fn) { handlers[name] = fn; },
      querySelector(selector) {
        return { form, fieldset, '[data-tablet-status]': status, '[data-tablet-retry]': retry }[selector];
      }
    };
    const item = { details, handlers, form, fieldset, status, retry };
    detailsList.push(item);
    return item;
  };
  const containers = Object.fromEntries(['account-tablet-settings', 'establishment-tablet-settings'].map(id => {
    const item = makeDetails();
    return [id, { append() {}, querySelector: () => item.details }];
  }));
  let fetchImpl = async () => { throw new Error('Connexion impossible'); };
  let language = 'en';
  const languageHandlers = [];
  const context = {
    document: {
      getElementById: id => id === 'tablet-settings-template' ? { content: { cloneNode: () => ({}) } } : containers[id],
      querySelectorAll: () => detailsList.map(item => item.details),
      createTreeWalker(details) {
        const retry = details.querySelector('[data-tablet-retry]');
        retry.textContent = 'Réessayer';
        let visited = false;
        return { currentNode: retry, nextNode() { if (visited) return false; visited = true; return true; } };
      }
    },
    NodeFilter: { SHOW_TEXT: 4 },
    window: {
      generationLiaisonTranslate: text => {
        if (language === 'en' && text === 'Réessayer') return 'Try again';
        if (language === 'en' && text === 'Complétez toute votre adresse postale.') return 'Complete your full postal address.';
        if (language === 'en' && text === 'Enregistrement en cours. Patientez.') return 'Saving. Please wait.';
        if (language === 'en' && text === 'Choix enregistré. Ce n’est pas une commande.') return 'Choice saved. This is not an order.';
        if (language === 'en' && text === 'Modifications non enregistrées. Enregistrez votre choix avant de fermer.') return 'Unsaved changes. Save your choice before closing.';
        return text;
      },
      generationLiaisonTranslateError: (message, fallback) => {
        if (language === 'en' && message === 'La réponse reçue ne permet pas de confirmer l’enregistrement. Vérifiez votre choix avant de réessayer.') return 'The response did not confirm the save. Check your choice before trying again.';
        if (language === 'en' && message === 'La réponse reçue ne permet pas de charger votre choix. Réessayez.') return 'The response did not allow your choice to be loaded. Try again.';
        return message || fallback;
      },
      addEventListener(name, fn) { if (name === 'generationliaisonlanguagechange') languageHandlers.push(fn); }
    },
    SERVER_URL: '',
    authHeaders: () => ({}),
    fetch: (...args) => fetchImpl(...args),
    readResponse: async response => response
  };
  vm.runInNewContext(`let connectedUser = { id: 1 }; ${addressValidation} ${source.slice(begin, finish)}
    configurerChoixTablette();
    globalThis.changeUser = user => { connectedUser = user; reinitialiserChoixTablette(); };
    globalThis.hasSavedValues = form => tabletSettingsSavedValues.has(form);`, context);
  const { details, handlers, form, fieldset, status, retry } = detailsList[0];
  assert.equal(retry.textContent, 'Try again');
  language = 'fr';
  languageHandlers.forEach(fn => fn());
  assert.equal(retry.textContent, 'Réessayer');
  await handlers.toggle();
  assert.equal(fieldset.disabled, true);
  assert.equal(status.textContent, 'Connexion impossible');
  assert.equal(retry.hidden, false);
  language = 'en';
  languageHandlers.forEach(fn => fn());
  assert.equal(status.textContent, 'Connexion impossible');
  language = 'fr';
  languageHandlers.forEach(fn => fn());
  form.elements.city.value = 'Brouillon';
  for (const result of [
    {},
    { tabletInterest: 'none' },
    { tabletInterest: 'invalid', postalAddress: null },
    { tabletInterest: 'none', postalAddress: [] },
    { tabletInterest: 'none', postalAddress: { street: '1 rue', postalCode: '32000', city: 42, country: 'France' } }
  ]) {
    fetchImpl = async () => result;
    await handlers.retry();
    assert.equal(fieldset.disabled, true);
    assert.equal(retry.hidden, false);
    assert.equal(form.elements.city.value, 'Brouillon');
    assert.equal(context.hasSavedValues(form), false);
    assert.equal(status.textContent, 'La réponse reçue ne permet pas de charger votre choix. Réessayez.');
  }
  language = 'en';
  languageHandlers.forEach(fn => fn());
  assert.equal(status.textContent, 'The response did not allow your choice to be loaded. Try again.');
  language = 'fr';
  languageHandlers.forEach(fn => fn());
  fetchImpl = async () => ({ tabletInterest: 'rental_premium', postalAddress: { street: null, postalCode: null, city: 'Auch', country: null } });
  await handlers.retry();
  assert.equal(retry.hidden, true);
  assert.equal(fieldset.disabled, false);
  assert.equal(form.elements.interest.value, 'rental_premium');
  assert.equal(form.elements.city.value, 'Auch');
  let finishSave;
  let saves = 0;
  fetchImpl = () => {
    saves++;
    return new Promise(resolve => { finishSave = resolve; });
  };
  await handlers.submit({ preventDefault() {} });
  assert.equal(saves, 0);
  assert.equal(status.textContent, 'Complétez toute votre adresse postale.');
  assert.equal(form.elements.street.focused, true);
  assert.equal(form.elements.street.attributes['aria-invalid'], 'true');
  assert.equal(form.elements.street.attributes['aria-errormessage'], 'account-tablet-settings-tablet-status');
  assert.equal(fieldset.disabled, false);
  form.elements.interest.value = 'none';
  language = 'en';
  await handlers.submit({ preventDefault() {} });
  assert.equal(saves, 0);
  assert.equal(status.textContent, 'Complete your full postal address.');
  language = 'fr';
  handlers.input();
  assert.equal(form.elements.street.attributes['aria-invalid'], undefined);
  assert.equal(form.elements.street.attributes['aria-errormessage'], undefined);
  form.elements.interest.value = 'rental_premium';
  form.elements.street.value = '10 rue des Lilas';
  form.elements.postalCode.value = '32000';
  form.elements.country.value = 'France';
  form.elements.city.value = 'Au\u0007ch';
  await handlers.submit({ preventDefault() {} });
  assert.equal(saves, 0);
  assert.match(status.textContent, /caractère invisible non autorisé/);
  assert.equal(form.elements.city.attributes['aria-invalid'], 'true');
  assert.equal(form.elements.city.attributes['aria-errormessage'], 'account-tablet-settings-tablet-status');
  form.elements.city.value = 'Auch';
  const saving = handlers.submit({ preventDefault() {} });
  assert.equal(status.textContent, 'Enregistrement en cours. Patientez.');
  assert.equal(fieldset.disabled, true);
  language = 'en';
  languageHandlers.forEach(fn => fn());
  assert.equal(status.textContent, 'Saving. Please wait.');
  language = 'fr';
  languageHandlers.forEach(fn => fn());
  assert.equal(form.elements.city.value, 'Auch');
  await handlers.submit({ preventDefault() {} });
  assert.equal(saves, 1);
  finishSave({ tabletInterest: 'rental_premium', postalAddress: { street: '10 rue des Lilas', postalCode: '32000', city: 'Auch', country: 'France' } });
  await saving;
  assert.equal(status.textContent, 'Choix enregistré. Ce n’est pas une commande.');
  language = 'en';
  languageHandlers.forEach(fn => fn());
  assert.equal(status.textContent, 'Choice saved. This is not an order.');
  language = 'fr';
  languageHandlers.forEach(fn => fn());
  for (const key of ['street', 'postalCode', 'city', 'country']) form.elements[key].value = '';
  form.elements.interest.value = 'none';
  await handlers.submit({ preventDefault() {} });
  assert.equal(saves, 1);
  assert.equal(status.textContent, 'Complétez toute votre adresse postale.');
  form.elements.interest.value = 'rental_premium';
  form.elements.street.value = '10 rue des Lilas';
  form.elements.postalCode.value = '32000';
  form.elements.country.value = 'France';
  form.elements.city.value = 'Brouillon';
  handlers.input();
  assert.equal(status.textContent, 'Modifications non enregistrées. Enregistrez votre choix avant de fermer.');
  language = 'en';
  languageHandlers.forEach(fn => fn());
  assert.equal(status.textContent, 'Unsaved changes. Save your choice before closing.');
  language = 'fr';
  languageHandlers.forEach(fn => fn());
  form.elements.city.value = 'Auch';
  handlers.change();
  assert.equal(status.textContent, '');
  form.elements.city.value = 'Brouillon';
  fetchImpl = async () => { throw new Error('Enregistrement impossible'); };
  await handlers.submit({ preventDefault() {} });
  assert.equal(status.textContent, 'Enregistrement impossible');
  assert.equal(form.elements.city.value, 'Brouillon');
  assert.equal(fieldset.disabled, false);
  assert.equal(retry.hidden, true);
  let failSave;
  fetchImpl = () => new Promise((resolve, reject) => { failSave = reject; });
  const lateSave = handlers.submit({ preventDefault() {} });
  details.open = false;
  failSave(new Error('Ancienne erreur de sauvegarde'));
  await lateSave;
  assert.equal(status.textContent, 'Enregistrement en cours. Patientez.');
  await handlers.toggle();
  assert.equal(status.textContent, '');
  details.open = true;
  let finishRequest;
  fetchImpl = () => new Promise(resolve => { finishRequest = resolve; });
  const loading = handlers.toggle();
  context.changeUser({ id: 2 });
  assert.equal(context.hasSavedValues(form), false);
  language = 'en';
  languageHandlers.forEach(fn => fn());
  assert.equal(status.textContent, '');
  language = 'fr';
  finishRequest({ tabletInterest: 'purchase', postalAddress: { city: 'Paris' } });
  await loading;
  assert.equal(details.open, false);
  assert.equal(fieldset.disabled, true);
  assert.equal(retry.hidden, true);
  assert.equal(form.elements.city.value, '');
  details.open = true;
  let failRequest;
  fetchImpl = () => new Promise((resolve, reject) => { failRequest = reject; });
  const lateFailure = handlers.toggle();
  details.open = false;
  await handlers.toggle();
  failRequest(new Error('Ancienne erreur'));
  await lateFailure;
  assert.equal(status.textContent, '');
  assert.equal(retry.hidden, true);
  details.open = true;
  fetchImpl = async () => ({ tabletInterest: 'none', postalAddress: null });
  await handlers.toggle();
  let savedBody;
  fetchImpl = async (url, options) => { savedBody = JSON.parse(options.body); return savedBody; };
  await handlers.submit({ preventDefault() {} });
  assert.deepEqual(savedBody, { tabletInterest: 'none', postalAddress: null });
  assert.equal(status.textContent, 'Choix enregistré. Ce n’est pas une commande.');
  language = 'en';
  languageHandlers.forEach(fn => fn());
  assert.equal(status.textContent, 'Choice saved. This is not an order.');
  form.elements.street.value = '10 rue des Lilas';
  form.elements.postalCode.value = '32000';
  form.elements.city.value = 'Auch';
  form.elements.country.value = 'France';
  await handlers.submit({ preventDefault() {} });
  assert.deepEqual(savedBody, { tabletInterest: 'none', postalAddress: { street: '10 rue des Lilas', postalCode: '32000', city: 'Auch', country: 'France' } });
  assert.equal(status.textContent, 'Choice saved. This is not an order.');
  fetchImpl = async () => ({ tabletInterest: 'none', postalAddress: null });
  await handlers.submit({ preventDefault() {} });
  assert.equal(status.textContent, 'The response did not confirm the save. Check your choice before trying again.');
  assert.equal(form.elements.city.value, 'Auch');
  assert.equal(fieldset.disabled, false);
  fetchImpl = async () => ({});
  await handlers.submit({ preventDefault() {} });
  assert.equal(status.textContent, 'The response did not confirm the save. Check your choice before trying again.');
});

test('cloned tablet settings follow the selected language without changing entered data', { skip: !browserPath }, async () => {
  const template = source.match(/<template id="tablet-settings-template">[\s\S]*?<\/template>/)[0];
  const begin = source.indexOf('    let tabletSettingsRevision = 0;');
  const end = source.indexOf('    function actualiserCompteurNoteTache(', begin);
  const html = `<!doctype html><html><head><meta charset="utf-8">
    <style>${source.match(/<style>([\s\S]*?)<\/style>/)[1]}</style>
    <script>localStorage.setItem('generation-liaison-language', 'en');</script>
    <script src="/language.js"></script></head><body>
    <div id="screen-settings" class="screen-container active"><div id="account-tablet-settings"></div></div>
    <div id="screen-establishment" class="screen-container active"><section class="form-card establishment-actions"><div id="establishment-tablet-settings"></div></section></div>${template}
    <script>let connectedUser = null; ${addressValidation} ${source.slice(begin, end)}
    window.addEventListener('DOMContentLoaded', configurerChoixTablette);</script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/language.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}/`, "document.readyState === 'complete' && document.querySelectorAll('[data-tablet-settings]').length === 2");
    await page.evaluate("document.body.classList.add('establishment-mode')");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('account-tablet-settings')).display"), 'none');
    assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('establishment-tablet-settings')).display"), 'none');
    await page.evaluate("document.body.classList.remove('establishment-mode')");
    assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('account-tablet-settings')).display"), 'none');
    for (const id of ['account-tablet-settings', 'establishment-tablet-settings']) {
      assert.equal(await page.text(`#${id} summary`), 'Tablet and delivery address');
      assert.match(await page.text(`#${id} .helper-text`), /does not constitute an order, payment or commitment/);
      assert.match(await page.text(`#${id} select`), /Rental: €29\.90/);
      assert.equal(await page.text(`#${id} button[type=submit]`), 'Save my choice');
      assert.equal(await page.text(`#${id} [data-tablet-retry]`), 'Try again');
      assert.equal(await page.evaluate(`document.querySelector('#${id} [data-tablet-clear-address]') === null`), true);
    }
    await page.evaluate(`(() => {
      const settings = document.querySelector('#account-tablet-settings');
      settings.querySelector('[name=city]').value = 'Auch';
      settings.querySelector('[name=interest]').value = 'rental_premium';
      settings.querySelector('[data-tablet-status]').textContent = 'Server status';
      window.generationLiaisonSetLanguage('fr');
    })()`);
    assert.equal(await page.text('#account-tablet-settings summary'), 'Tablette et adresse de livraison');
    assert.equal(await page.text('#establishment-tablet-settings [data-tablet-retry]'), 'Réessayer');
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings [name=city]').value"), 'Auch');
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings [name=interest]').value"), 'rental_premium');
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'Server status');
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('#account-tablet-settings summary'), 'Tablet and delivery address');
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings [name=city]').value"), 'Auch');
    await page.evaluate("document.querySelector('#account-tablet-settings fieldset').disabled = false");
    assert.equal(await page.evaluate("document.querySelector('#establishment-tablet-settings [data-tablet-status]').id"), 'establishment-tablet-settings-tablet-status');
    await page.evaluate(`(() => {
      connectedUser = { id: 'test' };
      document.querySelector('#account-tablet-settings form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings [name=street]').getAttribute('aria-invalid')"), 'true');
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings [name=street]').getAttribute('aria-errormessage')"), 'account-tablet-settings-tablet-status');
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'Complete your full postal address.');
    await page.evaluate("window.generationLiaisonSetLanguage('fr')");
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'Complétez toute votre adresse postale.');
    await page.evaluate("document.querySelector('#account-tablet-settings [name=street]').dispatchEvent(new Event('input', { bubbles: true }))");
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings [name=street]').hasAttribute('aria-invalid')"), false);
    await page.evaluate(`(() => {
      window.SERVER_URL = '';
      window.authHeaders = () => ({});
      window.fetch = async () => { throw new Error('Session expirée. Connectez-vous à nouveau.'); };
      document.querySelector('#account-tablet-settings details').open = true;
    })()`);
    await page.wait("!document.querySelector('#account-tablet-settings [data-tablet-retry]').hidden");
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'Session expirée. Connectez-vous à nouveau.');
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'Your session has expired. Please sign in again.');
    await page.evaluate(`(() => {
      window.fetch = async () => { throw new Error('Détail serveur inhabituel'); };
      document.querySelector('#account-tablet-settings [data-tablet-retry]').click();
    })()`);
    await page.wait("document.querySelector('#account-tablet-settings [data-tablet-status]').textContent === 'Détail serveur inhabituel'");
    await page.evaluate("window.generationLiaisonSetLanguage('fr')");
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'Détail serveur inhabituel');
    await page.evaluate(`(() => {
      window.fetch = async () => { throw new Error(''); };
      document.querySelector('#account-tablet-settings [data-tablet-retry]').click();
    })()`);
    await page.wait("document.querySelector('#account-tablet-settings [data-tablet-status]').textContent === 'Impossible de charger votre choix de tablette.'");
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'Unable to load your tablet choice.');
    await page.evaluate(`(() => {
      window.readResponse = async response => response;
      window.fetch = async () => ({ tabletInterest: 'none' });
      document.querySelector('#account-tablet-settings [data-tablet-retry]').click();
    })()`);
    await page.wait("document.querySelector('#account-tablet-settings [data-tablet-status]').textContent === 'The response did not allow your choice to be loaded. Try again.'");
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings fieldset').disabled"), true);
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings [data-tablet-retry]').hidden"), false);
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings [name=city]').value"), 'Auch');
    await page.evaluate(`(() => {
      window.fetch = async () => ({ tabletInterest: 'purchase', postalAddress: { street: '1 rue du Pont', postalCode: '32000', city: 'Auch', country: 'France' } });
      document.querySelector('#account-tablet-settings [data-tablet-retry]').click();
    })()`);
    await page.wait("!document.querySelector('#account-tablet-settings fieldset').disabled");
    await page.evaluate(`(() => {
      const settings = document.querySelector('#account-tablet-settings');
      settings.querySelector('[name=city]').value = 'Au' + String.fromCharCode(7) + 'ch';
      settings.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'The address contains an invalid invisible character. Remove it and try again.');
    assert.equal(await page.evaluate("document.activeElement === document.querySelector('#account-tablet-settings [name=city]')"), true);
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings [name=city]').getAttribute('aria-invalid')"), 'true');
    await page.evaluate(`(() => {
      const city = document.querySelector('#account-tablet-settings [name=city]');
      city.value = 'Albi';
      city.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'Unsaved changes. Save your choice before closing.');
    await page.evaluate("window.generationLiaisonSetLanguage('fr')");
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'Modifications non enregistrées. Enregistrez votre choix avant de fermer.');
    await page.evaluate(`(() => {
      const city = document.querySelector('#account-tablet-settings [name=city]');
      city.value = 'Auch';
      city.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), '');
    await page.evaluate(`(() => {
      const settings = document.querySelector('#account-tablet-settings');
      settings.querySelector('[name=city]').value = 'Albi';
      window.fetch = async () => ({ tabletInterest: 'none', postalAddress: null });
      settings.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await page.wait("document.querySelector('#account-tablet-settings [data-tablet-status]').textContent === 'La réponse reçue ne permet pas de confirmer l’enregistrement. Vérifiez votre choix avant de réessayer.'");
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings [name=city]').value"), 'Albi');
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'The response did not confirm the save. Check your choice before trying again.');
    await page.evaluate(`(() => {
      window.fetch = async () => { throw new Error('Complétez toute votre adresse postale.'); };
      document.querySelector('#account-tablet-settings form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await page.wait("document.querySelector('#account-tablet-settings [data-tablet-status]').textContent === 'Complete your full postal address.'");
    assert.equal(await page.evaluate("document.querySelector('#account-tablet-settings [name=city]').value"), 'Albi');
    await page.evaluate("window.generationLiaisonSetLanguage('fr')");
    assert.equal(await page.text('#account-tablet-settings [data-tablet-status]'), 'Complétez toute votre adresse postale.');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
