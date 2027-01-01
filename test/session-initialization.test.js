const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');

test('editing login credentials clears the previous accessible error', () => {
  assert.match(source, /id="auth-email"[^>]*oninput="actualiserErreurConnexion\(\)"/);
  assert.match(source, /id="auth-password"[^>]*oninput="actualiserErreurConnexion\(\)"/);
  assert.match(source, /function actualiserErreurConnexion\(\)[\s\S]*removeAttribute\?\.?\('aria-invalid'\)/);
});

function extract(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return source.slice(first, last);
}

function createApp(response) {
  const ids = new Set([...source.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  const elements = new Map();
  const element = id => {
    if (!ids.has(id)) return null;
    if (!elements.has(id)) {
      elements.set(id, {
        style: {}, value: '', textContent: '', listeners: {},
        addEventListener(type, handler) { this.listeners[type] = handler; },
        querySelector() { return { disabled: false, focus() {}, addEventListener() {} }; },
        replaceChildren() {}
      });
    }
    return elements.get(id);
  };
  const storage = new Map([['generation-liaison-mobile-session', 'valid-token']]);
  const calls = [];
  const context = {
    document: { getElementById: element, addEventListener() {} },
    window: { location: { search: '', hash: '' }, addEventListener() {}, generationLiaisonTranslateError: (message, fallback) => message || fallback },
    navigator: {},
    localStorage: {
      getItem: key => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    console: { error() {} },
    URLSearchParams,
    SERVER_URL: '',
    registrationStep: 1, registrationTimezoneLoadId: 0,
    chargerFuseauxInscription() {},
    SESSION_KEY: 'generation-liaison-mobile-session',
    USER_KEY: 'generation-liaison-mobile-user',
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (response instanceof Error) throw response;
      return response;
    },
    clearRevokedAndroidLostPersonGrant: async () => {},
    setAuthenticatedView: async user => calls.push({ user }),
    showToast: (message, success) => calls.push({ message, success }),
    configurerFormulairesCoordination() {},
    configurerAlbumJournal() {},
    configurerPasseportUrgence() {},
    configurerQrVisiteDomicile() {},
    configurerAccueilLouis() {},
    effacerApercuLouis() {},
    configurerDicteeMessagerie() {},
    configurerLectureSenior() {},
    configurerProfil() {},
    configurerCoordonneesSenior() {},
    reinitialiserCoordonneesSenior() {},
    configurerChoixTablette() {},
    configurerTuilesAidant() {},
    actualiserJourRendezVousSaisi() {},
    preparerSortiePublique() {},
    effacerPropositionSortie() {},
    configurerPreferencesNotification() {},
    configurerAnnuaire() {},
    configurerExplicationsSenior() {},
    afficherChampsInscriptionProfessionnel() { calls.push({ registrationRole: element('reg-role').value }); },
    afficherProchainRendezVous() {}, refreshReadAloudButtons() {}, traduireTextesJeux() {},
    actualiserRecetteDuJour() {}, actualiserTextesEtapeInscription() {}, actualiserLangueBienEtre() {}, actualiserLangueDecouverte() {}, actualiserLangueRappelDecouverte() {},
    actualiserLanguePropositionTache() {}, actualiserCompteursNotesTache() {}, actualiserLangueAgenda() {}, actualiserLangueRappelsAgenda() {},
    actualiserLangueReglagesGoogle() {}, actualiserLangueNotifications() {}, actualiserLangueAvisVisites() {},
    synchroniserLangueAbonnementPush() {},
    surveillerNotificationsVisibles() {},
    modifierSynchronisationGoogle() {},
    connecterAgendaGooglePersonnel() {}, chargerAgendasGooglePersonnels() {},
    choisirAgendaGooglePersonnel() {}, synchroniserAgendaGooglePersonnel() {}
  };
  vm.runInNewContext([
    extract('    function basculerFormulaire(estInscription)', '    function afficherChampsInscriptionProfessionnel()'),
    extract('    function afficherConnexionInitiale()', '    async function copierLienConnexionEtablissement()'),
    extract('    async function readResponse(response)', '    async function planningRequest'),
    extract('    function configurerFormulairesInformationsPersonne()', '    async function modifierConsentement'),
    extract('    async function initApp()', "    window.addEventListener('DOMContentLoaded', initApp);"),
    'globalThis.start = initApp;'
  ].join('\n'), context);
  return { context, storage, calls, element };
}

test('startup registers existing note forms and restores the authenticated session', async () => {
  const user = { id: 'senior', role: 'senior' };
  const app = createApp({ ok: true, json: async () => ({ user }) });
  await app.context.start();
  assert.equal(typeof app.element('senior-person-note-form').listeners.submit, 'function');
  assert.equal(typeof app.element('aidant-person-note-form').listeners.submit, 'function');
  assert.equal(app.element('pro-person-note-form'), null);
  assert.equal(app.calls[0].url, '/api/auth/me');
  assert.equal(app.calls[0].options.headers.Authorization, 'Bearer valid-token');
  assert.deepEqual(app.calls[1].user, user);
  assert.equal(app.storage.get('generation-liaison-mobile-session'), 'valid-token');
});

test('a public outing link explains the sign-in step without changing the saved session', async () => {
  const visitor = createApp();
  visitor.storage.delete('generation-liaison-mobile-session');
  visitor.context.window.location.hash = '#sortie=1&titre=Fete&commune=Auch&jour=';
  await visitor.context.start();
  assert.equal(visitor.element('public-event-login-hint').hidden, false);
  assert.equal(visitor.storage.has('generation-liaison-mobile-session'), false);
  const ordinary = createApp();
  ordinary.storage.delete('generation-liaison-mobile-session');
  await ordinary.context.start();
  assert.equal(ordinary.element('public-event-login-hint').hidden, true);
});

test('audience links preselect a registration role without overriding a connected session', async () => {
  for (const role of ['senior', 'aidant', 'pro', 'establishment']) {
    const visitor = createApp();
    visitor.storage.delete('generation-liaison-mobile-session');
    visitor.context.window.location.search = `?profil=${role}`;
    await visitor.context.start();
    assert.equal(visitor.element('reg-role').value, role);
    assert.equal(visitor.calls[0].registrationRole, role);
    assert.notEqual(visitor.element('login-section').style.display, 'none');
    visitor.context.basculerFormulaire(true);
    assert.equal(visitor.element('register-section').style.display, 'block');
    assert.equal(visitor.element('reg-role').value, role);
  }
  const connected = createApp({ ok: true, json: async () => ({ user: { id: 'a', role: 'aidant' } }) });
  connected.context.window.location.search = '?profil=senior';
  await connected.context.start();
  assert.equal(connected.calls[1].user.role, 'aidant');
  assert.notEqual(connected.element('reg-role').value, 'senior');

  const expired = createApp({ ok: false, status: 401, json: async () => ({ error: 'Votre session a expiré. Reconnectez-vous.' }) });
  expired.context.window.location.search = '?profil=senior';
  await expired.context.start();
  assert.equal(expired.storage.has('generation-liaison-mobile-session'), false);
  assert.equal(expired.element('reg-role').value, 'senior');
});

test('presentation registration links open the matching form without replacing a connected or temporarily unavailable session', async () => {
  for (const [audience, role] of [['senior', 'senior'], ['proches', 'aidant'], ['intervenants', 'pro'], ['residences', 'establishment']]) {
    const page = fs.readFileSync(path.join(__dirname, '..', `presentation-${audience}.html`), 'utf8');
    const link = page.match(/<a class="presentation-button" href="([^"]+)">/);
    assert.ok(link);
    const url = new URL(link[1], 'https://example.test');
    assert.equal(url.searchParams.get('profil'), role);
    assert.equal(url.hash, '#inscription');
    for (const state of ['visitor', 'expired', 'connected', 'unavailable']) {
      const user = { id: 'existing-account', role: 'aidant' };
      const response = state === 'expired'
        ? { ok: false, status: 401, json: async () => ({ error: 'Votre session a expiré. Reconnectez-vous.' }) }
        : state === 'unavailable' ? new Error('Serveur inaccessible')
          : { ok: true, json: async () => ({ user }) };
      const app = createApp(response);
      if (state === 'visitor') app.storage.delete('generation-liaison-mobile-session');
      app.context.window.location.search = url.search;
      app.context.window.location.hash = url.hash;
      await app.context.start();
      if (state === 'visitor' || state === 'expired') {
        assert.equal(app.element('register-section').style.display, 'block', `${audience}: ${state}`);
        assert.equal(app.element('reg-role').value, role);
        assert.equal(app.storage.has('generation-liaison-mobile-session'), false);
      } else {
        assert.notEqual(app.element('register-section').style.display, 'block', `${audience}: ${state}`);
        assert.equal(app.element('reg-role').value, '');
        assert.equal(app.storage.get('generation-liaison-mobile-session'), 'valid-token');
        if (state === 'connected') assert.deepEqual(app.calls.find(call => call.user).user, user);
        else assert.equal(app.calls.some(call => call.user), false);
      }
    }
  }
});

test('staff are directed to their establishment, and unknown profiles do not select a role', async () => {
  const staff = createApp();
  staff.storage.delete('generation-liaison-mobile-session');
  staff.context.window.location.search = '?profil=staff';
  await staff.context.start();
  assert.equal(staff.element('self-registration-choice').hidden, true);
  assert.equal(staff.element('staff-login-help').hidden, false);
  assert.equal(staff.element('reg-role').value, '');
  assert.equal(staff.element('login-section').style.display, 'none');
  assert.equal(staff.element('resident-login-section').style.display, 'block');

  const invalid = createApp();
  invalid.storage.delete('generation-liaison-mobile-session');
  invalid.context.window.location.search = '?profil=admin';
  await invalid.context.start();
  assert.equal(invalid.element('reg-role').value, '');
  assert.equal(invalid.element('self-registration-choice').hidden, false);
  assert.equal(invalid.calls.length, 0);
});

test('registration link opens the form only for visitors without a session', async () => {
  const visitor = createApp();
  visitor.storage.delete('generation-liaison-mobile-session');
  visitor.context.window.location.hash = '#inscription';
  await visitor.context.start();
  assert.equal(visitor.element('register-section').style.display, 'block');
  assert.equal(visitor.element('login-section').style.display, 'none');
  assert.equal(visitor.calls.length, 0);

  const expired = createApp({ ok: false, status: 401, json: async () => ({ error: 'Votre session a expiré. Reconnectez-vous.' }) });
  expired.context.window.location.hash = '#inscription';
  await expired.context.start();
  assert.equal(expired.storage.has('generation-liaison-mobile-session'), false);
  assert.equal(expired.element('register-section').style.display, 'block');

  const user = { id: 'senior', role: 'senior' };
  const connected = createApp({ ok: true, json: async () => ({ user }) });
  connected.context.window.location.hash = '#inscription';
  await connected.context.start();
  assert.deepEqual(connected.calls[1].user, user);
  assert.notEqual(connected.element('register-section').style.display, 'block');

  const unavailable = createApp(new Error('Serveur inaccessible'));
  unavailable.context.window.location.hash = '#inscription';
  await unavailable.context.start();
  assert.equal(unavailable.storage.has('generation-liaison-mobile-session'), true);
  assert.notEqual(unavailable.element('register-section').style.display, 'block');
});

test('startup removes an expired session but retains it on a temporary failure', async () => {
  for (const [response, retained] of [
    [{ ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) }, false],
    [{ ok: false, status: 500, json: async () => ({ error: 'Votre session a expiré. Reconnectez-vous.' }) }, true],
    [{ ok: false, status: 500, json: async () => ({ error: 'Impossible de vérifier la session.' }) }, true],
    [new Error('Serveur inaccessible'), true]
  ]) {
    const app = createApp(response);
    await app.context.start();
    assert.equal(app.storage.has('generation-liaison-mobile-session'), retained);
    assert.equal(app.element('auth-box').style.display, 'block');
    assert.equal(app.element('nav-bar').style.display, 'none');
    assert.equal(app.calls.some(call => call.user), false);
  }
});

test('a late session check cannot replace or remove a newer session', async () => {
  for (const outcome of ['success', 'unauthorized', 'network', 'late-body']) {
    let resolveFetch;
    let rejectFetch;
    let finishBody;
    let bodyStarted;
    const bodyPending = new Promise(resolve => { bodyStarted = resolve; });
    const app = createApp();
    app.context.fetch = () => new Promise((resolve, reject) => { resolveFetch = resolve; rejectFetch = reject; });
    const startup = app.context.start();
    if (outcome === 'late-body') {
      resolveFetch({ ok: false, status: 401, json: () => {
        bodyStarted();
        return new Promise(resolve => { finishBody = resolve; });
      } });
      await bodyPending;
    }
    app.storage.set('generation-liaison-mobile-session', 'new-token');
    app.element('auth-box').style.display = 'new-session';
    app.element('nav-bar').style.display = 'new-session';
    if (outcome === 'network') rejectFetch(new Error('Serveur inaccessible'));
    if (outcome === 'success') resolveFetch({ ok: true, json: async () => ({ user: { id: 'old', role: 'senior' } }) });
    if (outcome === 'unauthorized') resolveFetch({ ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) });
    if (outcome === 'late-body') finishBody({ error: 'Unauthorized' });
    await startup;
    assert.equal(app.storage.get('generation-liaison-mobile-session'), 'new-token');
    assert.equal(app.element('auth-box').style.display, 'new-session');
    assert.equal(app.element('nav-bar').style.display, 'new-session');
    assert.equal(app.calls.length, 0);
  }
});

test('an error while opening the account does not invalidate an authenticated session', async () => {
  const app = createApp({ ok: true, json: async () => ({ user: { id: 'senior', role: 'senior' } }) });
  app.context.setAuthenticatedView = async () => {
    throw Object.assign(new Error('Votre session a expiré. Reconnectez-vous.'), { status: 401 });
  };
  await app.context.start();
  assert.equal(app.storage.get('generation-liaison-mobile-session'), 'valid-token');
});

test('sign-in prevents duplicate submissions and allows retry after failure', async () => {
  for (const fail of [false, true]) {
    let finish;
    let reject;
    const pending = new Promise((resolve, rejectRequest) => { finish = resolve; reject = rejectRequest; });
    const button = { disabled: false };
    const elements = {
      'login-submit': button,
      'auth-email': { value: ' person@example.test ', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; }, focus() {}, scrollIntoView() {} },
      'auth-password': { value: 'password', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; }, focused: false, focus() { this.focused = true; }, scrollIntoView() {} },
      'login-status': { textContent: '' },
      'login-section': { attributes: {}, setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; } }
    };
    const requests = [];
    const toasts = [];
    const context = {
      document: { getElementById: id => elements[id] },
      requestSession: (path, credentials) => { requests.push({ path, credentials }); return pending; },
      window: { generationLiaisonTranslateError: message => message },
      showToast: (...args) => toasts.push(args)
    };
    const start = source.indexOf('    async function connecterUtilisateur()');
    const end = source.indexOf('    async function inscrireUtilisateur()', start);
    vm.runInNewContext(`${source.slice(start, end)}\nthis.login = connecterUtilisateur;`, context);
    elements['auth-email'].value = '';
    await context.login();
    assert.equal(button.disabled, false);
    assert.equal(requests.length, 0);
    assert.equal(toasts.length, 0);
    assert.equal(elements['login-status'].textContent, 'Complétez votre e-mail et votre mot de passe.');
    toasts.length = 0;
    elements['auth-email'].value = ' person@example.test ';
    const first = context.login();
    assert.equal(button.disabled, true);
    assert.equal(elements['login-status'].textContent, 'Connexion en cours…');
    assert.equal(elements['login-section'].attributes['aria-busy'], 'true');
    await context.login();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].credentials.email, 'person@example.test');
    if (fail) reject(Object.assign(new Error('Connexion impossible'), { status: 401 }));
    else finish();
    await first;
    assert.equal(button.disabled, false);
    assert.equal(elements['login-section'].attributes['aria-busy'], undefined);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0][0], fail ? 'Connexion impossible' : 'Connexion réussie');
    assert.equal(elements['login-status'].textContent, fail ? 'Connexion impossible' : '');
    if (fail) {
      assert.equal(elements['auth-email'].attributes['aria-invalid'], 'true');
      assert.equal(elements['auth-password'].attributes['aria-invalid'], 'true');
      assert.equal(elements['auth-password'].focused, true);
    } else {
      assert.equal(elements['auth-email'].attributes['aria-invalid'], undefined);
      assert.equal(elements['auth-password'].attributes['aria-invalid'], undefined);
    }
  }
});

test('resident sign-in ignores duplicate submissions and restores the button', async () => {
  for (const fail of [false, true]) {
    let finish;
    let reject;
    const pending = new Promise((resolve, rejectRequest) => { finish = resolve; reject = rejectRequest; });
    const button = { disabled: false };
    const status = { textContent: '' };
    let resets = 0;
    const form = {
      querySelector: () => button, reset: () => { resets++; },
      addEventListener(event, callback) { this[event] = callback; }
    };
    const elements = {
      'resident-login-section': form, 'resident-login-status': status,
      'resident-login-first-name': { value: ' Jeanne ' }, 'resident-login-last-name': { value: ' Martin ' },
      'resident-login-birth-date': { value: '1940-01-01' },
      'resident-login-identifier': { value: ' id ' }, 'resident-login-password': { value: 'password' }
    };
    const requests = [];
    const context = {
      document: { getElementById: id => elements[id] },
      requestSession: (path, credentials) => { requests.push({ path, credentials }); return pending; },
      window: { generationLiaisonTranslateError: message => message }
    };
    const start = source.indexOf("    document.getElementById('resident-login-section').addEventListener('submit'");
    const end = source.indexOf("    document.getElementById('resident-password-form')", start);
    vm.runInNewContext(source.slice(start, end), context);
    const event = { preventDefault() {}, currentTarget: form };
    const first = form.submit(event);
    event.currentTarget = null;
    assert.equal(button.disabled, true);
    await form.submit({ preventDefault() {}, currentTarget: form });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].credentials.firstName, 'Jeanne');
    assert.equal(requests[0].credentials.identifier, 'id');
    if (fail) reject(new Error('Connexion impossible'));
    else finish();
    await first;
    assert.equal(button.disabled, false);
    assert.equal(resets, fail ? 0 : 1);
    assert.equal(status.textContent, fail ? 'Connexion impossible' : '');
  }
});

function createResidentPasswordChange(phase) {
  let handler, finish, fail, signalStarted;
  const started = new Promise(resolve => { signalStarted = resolve; });
  const pending = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  const storage = new Map([['session', 'old-token']]);
  const requests = [], toasts = [];
  const status = { textContent: '' }, button = { disabled: false, textContent: 'Enregistrer mon nouveau mot de passe' };
  const form = {
    addEventListener: (_, listener) => { handler = listener; },
    querySelector: () => button,
    setAttribute(name, value) { this[name] = value; },
    removeAttribute(name) { delete this[name]; },
    reset() { this.resets = (this.resets || 0) + 1; }
  };
  const nodes = {
    'resident-password-form': form, 'resident-password-status': status,
    'resident-new-password': { value: 'new-password' },
    'resident-confirm-password': { value: 'new-password' },
    'resident-current-password': { value: 'old-password' },
    'resident-accept-terms': { checked: true },
    'care-onboarding-establishment': { textContent: '' },
    'care-onboarding-status': { textContent: '' },
    'nav-bar': { style: {} },
    'screen-care-onboarding': { classList: { add() { throw new Error('stale onboarding'); } } }
  };
  const result = { token: 'rotated-token', user: { id: 'resident', role: 'senior' } };
  const context = {
    connectedUser: { id: 'resident', role: 'senior' },
    notificationPreferencesSession: { userId: 'resident', role: 'senior', authorization: 'Bearer old-token' },
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    SESSION_KEY: 'session', SERVER_URL: '',
    document: { getElementById: id => nodes[id], querySelectorAll: () => [] },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    reinitialiserSuiviPartage() {},
    clearRevokedAndroidLostPersonGrant: async () => {},
    setAuthenticatedView: async user => {
      context.connectedUser = user;
      context.notificationPreferencesSession = { userId: user.id, role: user.role, authorization: 'Bearer rotated-token' };
      if (phase === 'view') { signalStarted(); await pending; }
    },
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('change-resident-password')) {
        if (phase === 'response' || phase === 'failure') { signalStarted(); return pending; }
        return { ok: true, json: () => {
          if (phase === 'body') { signalStarted(); return pending; }
          return Promise.resolve(result);
        } };
      }
      if (url.endsWith('/logout')) return { ok: true, status: 204 };
      if (url.endsWith('/consent')) {
        if (phase === 'consent' || phase === 'consent-failure') { signalStarted(); return pending; }
        return { ok: true, json: async () => ({ establishment: { decided: true } }) };
      }
      throw new Error('unexpected request');
    },
    readResponse: async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      return data;
    },
    showToast: (...args) => toasts.push(args),
    console: { error() {} }
  };
  vm.runInNewContext(extract("    document.getElementById('resident-password-form').addEventListener", '    async function deciderPartageInitial(consented)'), context);
  return { context, storage, requests, toasts, status, form, button, started, finish, fail, result,
    submit: () => {
      let currentTarget = form;
      const operation = handler({ preventDefault() {}, get currentTarget() { return currentTarget; } });
      currentTarget = null;
      return operation;
    } };
}

test('a late temporary-password change cannot replace a newer session', async () => {
  for (const phase of ['response', 'body', 'failure', 'view', 'consent', 'consent-failure']) {
    const app = createResidentPasswordChange(phase);
    const changing = app.submit();
    await app.started;
    app.storage.set('session', 'new-session');
    app.status.textContent = 'new-session-status';
    if (phase === 'failure' || phase === 'consent-failure') app.fail(new Error('old failure'));
    else if (phase === 'response') app.finish({ ok: true, json: async () => app.result });
    else if (phase === 'body') app.finish(app.result);
    else if (phase === 'consent') app.finish({ ok: true, json: async () => ({ establishment: { decided: false } }) });
    else app.finish();
    await changing;
    assert.equal(app.storage.get('session'), 'new-session', phase);
    assert.equal(app.status.textContent, 'new-session-status', phase);
    assert.deepEqual(app.toasts, [], phase);
    assert.equal(app.button.disabled, false, phase);
    const cleanup = app.requests.filter(request => request.url.endsWith('/logout'));
    assert.equal(cleanup.length, ['response', 'body'].includes(phase) ? 1 : 0, phase);
    if (cleanup.length) assert.equal(cleanup[0].options.headers.Authorization, 'Bearer rotated-token');
    if (phase === 'consent' || phase === 'consent-failure') {
      assert.equal(app.requests[1].options.headers.Authorization, 'Bearer rotated-token');
    }
  }
});

test('temporary-password change installs the rotated session and checks consent', async () => {
  const app = createResidentPasswordChange('normal');
  await app.submit();
  assert.equal(app.requests[0].options.headers.Authorization, 'Bearer old-token');
  assert.equal(app.requests[0].options.headers['X-Senior-Profile-Id'], undefined);
  assert.equal(app.storage.get('session'), 'rotated-token');
  assert.equal(app.requests[1].options.headers.Authorization, 'Bearer rotated-token');
  assert.equal(app.form.resets, 1);
  assert.equal(app.button.disabled, false);
  assert.equal(app.button.textContent, 'Enregistrer mon nouveau mot de passe');
  assert.equal(app.form['aria-busy'], undefined);
});

test('temporary-password errors release the form and permit another attempt', async () => {
  const app = createResidentPasswordChange('failure');
  const changing = app.submit();
  await app.started;
  app.fail(new Error('Mot de passe provisoire incorrect ou accès indisponible.'));
  await changing;
  assert.match(app.status.textContent, /Mot de passe provisoire incorrect/);
  assert.equal(app.button.disabled, false);
  assert.equal(app.button.textContent, 'Enregistrer mon nouveau mot de passe');
  assert.equal(app.form['aria-busy'], undefined);
  await app.submit();
  assert.equal(app.requests.length, 2);
});

test('a stale resident view cannot change the password of another session', async () => {
  const app = createResidentPasswordChange('normal');
  app.storage.set('session', 'new-session');
  await app.submit();
  assert.equal(app.requests.length, 0);
  assert.match(app.status.textContent, /session a changé/);
});

test('temporary-password changes cannot be submitted twice while pending', async () => {
  const app = createResidentPasswordChange('response');
  const changing = app.submit();
  await app.started;
  await app.submit();
  assert.equal(app.requests.length, 1);
  app.finish({ ok: true, json: async () => app.result });
  await changing;
  assert.equal(app.storage.get('session'), 'rotated-token');
});

function createInitialConsent() {
  let authorization = 'Bearer old', finish, fail;
  const pending = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  const buttons = [{ disabled: false }, { disabled: false }];
  const status = { textContent: '' };
  const screens = {
    'screen-care-onboarding': { classList: { remove: value => screens.actions.push(`remove:${value}`) } },
    'screen-senior': { classList: { add: value => screens.actions.push(`add:${value}`) } },
    'nav-bar': { style: {} }, actions: []
  };
  const calls = [];
  const context = {
    connectedUser: { id: 'resident', role: 'senior' },
    notificationPreferencesSession: { userId: 'resident', role: 'senior', authorization },
    authHeaders: () => ({ Authorization: authorization }),
    document: {
      getElementById: id => id === 'care-onboarding-status' ? status : screens[id],
      querySelectorAll: () => buttons
    },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    SERVER_URL: '',
    fetch: (url, options) => { calls.push({ url, options }); return pending; },
    readResponse: async response => response,
    fermerPanneauxOuverts() {},
    ouvrirLouisAuDemarrage: user => calls.push({ louisUser: user.id }),
    console: { error() {} }
  };
  vm.runInNewContext(extract('    async function deciderPartageInitial(consented)', '    const establishmentFields ='), context);
  return { context, buttons, status, screens, calls, finish, fail, setAuthorization: value => { authorization = value; } };
}

test('a late initial consent response does not navigate a new session', async () => {
  for (const outcome of ['success', 'failure']) {
    const app = createInitialConsent();
    const deciding = app.context.deciderPartageInitial(true);
    app.setAuthorization('Bearer new');
    app.status.textContent = 'new-session';
    if (outcome === 'success') app.finish({});
    else app.fail(new Error('old failure'));
    await deciding;
    assert.equal(app.status.textContent, 'new-session');
    assert.deepEqual(app.screens.actions, []);
    assert.equal(app.screens['nav-bar'].style.display, undefined);
    assert.equal(app.calls.length, 1);
    assert.equal(app.calls[0].options.headers.Authorization, 'Bearer old');
    assert.equal(app.buttons.every(button => !button.disabled), true);
  }
});

test('initial consent cannot be submitted by a stale session or twice in parallel', async () => {
  const stale = createInitialConsent();
  stale.setAuthorization('Bearer new');
  await stale.context.deciderPartageInitial(true);
  assert.equal(stale.calls.length, 0);
  assert.match(stale.status.textContent, /session a changé/);
  for (const accepted of [true, false]) {
    const app = createInitialConsent();
    const deciding = app.context.deciderPartageInitial(accepted);
    await app.context.deciderPartageInitial(!accepted);
    assert.equal(app.calls.length, 1);
    assert.equal(JSON.parse(app.calls[0].options.body).consented, accepted);
    app.finish({});
    await deciding;
    assert.deepEqual(app.screens.actions, ['remove:active', 'add:active']);
    assert.equal(app.screens['nav-bar'].style.display, 'flex');
    assert.equal(app.calls[1].louisUser, 'resident');
    assert.equal(app.buttons.every(button => !button.disabled), true);
  }
});

test('initial consent failure remains visible and permits retry', async () => {
  const app = createInitialConsent();
  const deciding = app.context.deciderPartageInitial(true);
  app.fail(new Error('Serveur indisponible'));
  await deciding;
  assert.equal(app.status.textContent, 'Serveur indisponible');
  assert.deepEqual(app.screens.actions, []);
  assert.equal(app.buttons.every(button => !button.disabled), true);
});

function createCareJournal(role = 'senior') {
  let authorization = 'Bearer old', getResult, postResult, entriesResult, confirming = () => true;
  const nodes = {}, calls = [], toasts = [];
  const node = () => ({
    value: '', textContent: '', children: [], dataset: {}, handlers: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    querySelector() { return null; },
    addEventListener(name, callback) { this.handlers[name] = callback; }
  });
  const element = id => nodes[id] || (nodes[id] = node());
  const context = {
    connectedUser: { id: 'user', role, isLegalGuardian: role === 'aidant', guardianVerificationStatus: 'approved' },
    notificationPreferencesSession: { userId: 'user', role, authorization },
    activeSeniorProfileId: 'senior-one', careLoadId: 0,
    document: { getElementById: element, createElement: node },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    authHeaders: includeSenior => ({
      Authorization: authorization,
      ...(includeSenior !== false && role === 'aidant' ? { 'X-Senior-Profile-Id': context.activeSeniorProfileId } : {})
    }),
    confirm: text => confirming(text),
    SERVER_URL: '', URLSearchParams,
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'POST') return postResult || {};
      if (url.endsWith('/consent')) return getResult || { establishment: { establishment_name: 'Maison', consented: false } };
      return entriesResult || { entries: [] };
    },
    readResponse: async response => response, showToast: (...args) => toasts.push(args),
    console: { error() {} }
  };
  vm.runInNewContext(extract('    async function chargerCarnetEtablissement(role, before', "    for (const role of ['staff', 'aidant'])"), context);
  return { context, element, calls, toasts, setAuthorization: value => { authorization = value; },
    setGet: value => { getResult = value; }, setPost: value => { postResult = value; },
    setEntries: value => { entriesResult = value; },
    setConfirm: value => { confirming = value; } };
}

test('a late journal consent load cannot update a newer session', async () => {
  const app = createCareJournal();
  let finish;
  app.setGet(new Promise(resolve => { finish = resolve; }));
  const loading = app.context.chargerCarnetEtablissement('senior');
  app.setAuthorization('Bearer new');
  app.element('care-senior-status').textContent = 'new-session';
  finish({ establishment: { establishment_name: 'Old', consented: false } });
  await loading;
  assert.equal(app.element('care-senior-status').textContent, 'new-session');
  assert.equal(app.element('care-senior-consent').children.length, 0);
});

test('a late staff journal load cannot display entries in another session', async () => {
  const app = createCareJournal('staff');
  app.element('care-staff-resident').value = 'resident';
  let finish;
  app.setEntries(new Promise(resolve => { finish = resolve; }));
  const loading = app.context.chargerCarnetEtablissement('staff');
  app.setAuthorization('Bearer new');
  app.element('care-staff-status').textContent = 'new-session';
  finish({ entries: [{ content: 'Old private message' }] });
  await loading;
  assert.equal(app.element('care-staff-status').textContent, 'new-session');
  assert.equal(app.element('care-staff-entries').children.length, 0);
});

test('a stale journal cannot submit consent for another session or senior', async () => {
  for (const phase of ['before', 'confirmation-session', 'confirmation-profile']) {
    const app = createCareJournal('aidant');
    await app.context.chargerCarnetEtablissement('aidant');
    const button = app.element('care-aidant-consent').children[1];
    if (phase === 'before') app.setAuthorization('Bearer new');
    else app.setConfirm(() => {
      if (phase === 'confirmation-session') app.setAuthorization('Bearer new');
      else app.context.activeSeniorProfileId = 'senior-two';
      return true;
    });
    await button.handlers.click();
    assert.equal(app.calls.length, 1, phase);
    if (phase === 'before') assert.match(app.toasts[0][0], /carnet a changé/);
  }
});

test('journal consent uses the captured session and senior and ignores a late response', async () => {
  const app = createCareJournal('aidant');
  await app.context.chargerCarnetEtablissement('aidant');
  let finish;
  app.setPost(new Promise(resolve => { finish = resolve; }));
  const button = app.element('care-aidant-consent').children[1];
  const deciding = button.handlers.click();
  await button.handlers.click();
  assert.equal(app.calls.length, 2);
  assert.equal(app.calls[1].options.headers.Authorization, 'Bearer old');
  assert.equal(app.calls[1].options.headers['X-Senior-Profile-Id'], 'senior-one');
  assert.equal(JSON.parse(app.calls[1].options.body).consented, true);
  app.setAuthorization('Bearer new');
  app.element('care-aidant-status').textContent = 'new-session';
  finish({});
  await deciding;
  assert.equal(app.calls.length, 2);
  assert.equal(app.element('care-aidant-status').textContent, 'new-session');
  assert.equal(button.disabled, false);
});

test('current journal consent refreshes the same senior after confirmation', async () => {
  const app = createCareJournal('aidant');
  await app.context.chargerCarnetEtablissement('aidant');
  const button = app.element('care-aidant-consent').children[1];
  await button.handlers.click();
  assert.equal(app.calls.length, 3);
  assert.equal(app.calls[2].options.headers['X-Senior-Profile-Id'], 'senior-one');
  assert.equal(button.disabled, false);
});

function createCareMessage(role) {
  let authorization = 'Bearer old', finish, fail;
  const pending = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  const nodes = {}, calls = [];
  const element = id => nodes[id] || (nodes[id] = {
    value: '', checked: false, textContent: '', handlers: {},
    addEventListener(name, callback) { this.handlers[name] = callback; }
  });
  const button = { disabled: false };
  element(`care-${role}-content`).value = 'Texte initial';
  element(`care-${role}-nonmedical`).checked = true;
  element('care-staff-resident').value = 'resident-one';
  element('care-staff-kind').value = 'message';
  const context = {
    connectedUser: { id: 'user', role },
    notificationPreferencesSession: { userId: 'user', role, authorization },
    activeSeniorProfileId: 'senior-one',
    authHeaders: includeSenior => ({
      Authorization: authorization,
      ...(includeSenior !== false && role === 'aidant' ? { 'X-Senior-Profile-Id': context.activeSeniorProfileId } : {})
    }),
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    SERVER_URL: '',
    fetch: (url, options) => { calls.push({ url, options }); return pending; },
    readResponse: async response => response,
    chargerCarnetEtablissement: async refreshedRole => calls.push({ refreshedRole }),
    console: { error() {} }
  };
  const marker = source.indexOf("        document.getElementById(`care-message-filter-${role}`).addEventListener");
  const start = source.lastIndexOf("    for (const role of ['staff', 'aidant'])", marker);
  const end = source.indexOf('    async function chargerResidentsEtablissement()', marker);
  assert.ok(marker > start && start >= 0 && end > marker);
  vm.runInNewContext(source.slice(start, end), context);
  return { context, element, button, calls, finish, fail, setAuthorization: value => { authorization = value; },
    submit: () => element(`care-${role}-form`).handlers.submit({ preventDefault() {}, currentTarget: { querySelector: () => button } }) };
}

test('a stale journal form cannot send under a newer session', async () => {
  for (const role of ['aidant', 'staff']) {
    const app = createCareMessage(role);
    app.setAuthorization('Bearer new');
    await app.submit();
    assert.equal(app.calls.length, 0);
    assert.match(app.element(`care-${role}-status`).textContent, /session a changé/);
    assert.equal(app.element(`care-${role}-content`).value, 'Texte initial');
  }
});

test('late journal messages preserve another session or resident draft', async () => {
  for (const role of ['aidant', 'staff']) {
    for (const phase of ['session', 'recipient', 'failure']) {
      const app = createCareMessage(role);
      const sending = app.submit();
      await app.submit();
      assert.equal(app.calls.length, 1);
      assert.equal(app.calls[0].options.headers.Authorization, 'Bearer old');
      if (role === 'aidant') assert.equal(app.calls[0].options.headers['X-Senior-Profile-Id'], 'senior-one');
      else assert.equal(JSON.parse(app.calls[0].options.body).residentId, 'resident-one');
      if (phase === 'recipient') {
        if (role === 'aidant') app.context.activeSeniorProfileId = 'senior-two';
        else app.element('care-staff-resident').value = 'resident-two';
      } else app.setAuthorization('Bearer new');
      app.element(`care-${role}-content`).value = 'Nouveau brouillon';
      app.element(`care-${role}-status`).textContent = 'new-session';
      if (phase === 'failure') app.fail(new Error('old failure'));
      else app.finish({});
      await sending;
      assert.equal(app.element(`care-${role}-content`).value, 'Nouveau brouillon');
      assert.equal(app.element(`care-${role}-status`).textContent, 'new-session');
      assert.equal(app.calls.length, 1);
      assert.equal(app.button.disabled, false);
    }
  }
});

test('journal submission preserves text edited while sending', async () => {
  for (const edited of [true, false]) {
    const app = createCareMessage('aidant');
    const sending = app.submit();
    if (edited) app.element('care-aidant-content').value = 'Brouillon suivant';
    app.finish({});
    await sending;
    assert.equal(app.element('care-aidant-content').value, edited ? 'Brouillon suivant' : '');
    assert.equal(app.element('care-aidant-nonmedical').checked, edited);
    assert.equal(app.calls[1].refreshedRole, 'aidant');
  }
});

test('staff resident lists ignore old sessions and older requests', async () => {
  let authorization = 'Bearer old';
  const requests = [], pending = [], options = [], status = { textContent: '' };
  const select = { replaceChildren: (...items) => { options.splice(0, options.length, ...items); }, add: item => options.push(item) };
  const context = {
    connectedUser: { id: 'staff', role: 'staff' },
    notificationPreferencesSession: { userId: 'staff', role: 'staff', authorization },
    careResidentsLoadId: 0,
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: id => id === 'care-staff-resident' ? select :
      id === 'care-staff-status' ? status : { replaceChildren() {} } },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    Option: function(text, value) { this.text = text; this.value = value; },
    SERVER_URL: '',
    fetch: (url, options) => { requests.push({ url, options }); return new Promise(resolve => pending.push(resolve)); },
    readResponse: async response => response, console: { error() {} }
  };
  vm.runInNewContext(extract('    function libellerPersonne(', '    function afficherAccueilSenior(') +
    extract('    async function chargerResidentsSoignant()', "    document.getElementById('care-staff-resident').addEventListener"), context);
  const first = context.chargerResidentsSoignant();
  const second = context.chargerResidentsSoignant();
  pending[1]({ residents: [{ id: 'two', name: 'Second' }] });
  await second;
  pending[0]({ residents: [{ id: 'one', name: 'First' }] });
  await first;
  assert.deepEqual(options.map(option => option.value), ['', 'two']);
  const third = context.chargerResidentsSoignant();
  authorization = 'Bearer new';
  status.textContent = 'new-session';
  pending[2]({ residents: [{ id: 'old', name: 'Old' }] });
  await third;
  assert.equal(status.textContent, 'new-session');
  assert.deepEqual(options.map(option => option.value), ['']);
  assert.equal(requests[2].options.headers.Authorization, 'Bearer old');
});

test('sign-in and registration cannot overlap across forms', async () => {
  let finishFetch;
  let finishView;
  let notifyViewStarted;
  const viewStarted = new Promise(resolve => { notifyViewStarted = resolve; });
  const requests = [];
  const storage = new Map();
  const context = {
    sessionRequestPending: false, SESSION_KEY: 'session', USER_KEY: 'user', SERVER_URL: '',
    fetch: (url, options) => {
      requests.push({ url, options });
      return new Promise(resolve => { finishFetch = resolve; });
    },
    readResponse: async response => response,
    localStorage: { setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    reinitialiserSuiviPartage() {}, appliquerReglagesInscription() {},
    setAuthenticatedView: () => new Promise(resolve => { finishView = resolve; notifyViewStarted(); })
  };
  const start = source.indexOf('    async function requestSession(');
  const end = source.indexOf('    async function deconnecterUtilisateur(', start);
  vm.runInNewContext(source.slice(start, end), context);
  const first = context.requestSession('/api/auth/login', {});
  await assert.rejects(context.requestSession('/api/auth/resident-login', {}), /déjà en cours/);
  assert.equal(requests.length, 1);
  finishFetch({ token: 'token', user: { id: 'one', role: 'senior' } });
  await viewStarted;
  await assert.rejects(context.requestSession('/api/auth/register', {}), /déjà en cours/);
  assert.equal(requests.length, 1);
  finishView();
  await first;
  assert.equal(storage.get('session'), 'token');
  const retry = context.requestSession('/api/auth/resident-login', {});
  assert.equal(requests.length, 2);
  finishFetch({ token: 'new-token', user: { id: 'two', role: 'senior' } });
  await new Promise(resolve => setImmediate(resolve));
  finishView();
  await retry;
  assert.equal(storage.get('session'), 'new-token');
});

test('failed sign-in releases the shared authentication lock', async () => {
  for (const phase of ['fetch', 'view']) {
    const context = {
      sessionRequestPending: false, SESSION_KEY: 'session', USER_KEY: 'user', SERVER_URL: '',
      fetch: async () => {
        if (phase === 'fetch') throw new Error('Connexion impossible');
        return { token: 'token', user: { id: 'one' } };
      },
      readResponse: async response => response,
      localStorage: { setItem() {}, removeItem() {} }, reinitialiserSuiviPartage() {},
      setAuthenticatedView: async () => { throw new Error('Affichage impossible'); }
    };
    const start = source.indexOf('    async function requestSession(');
    const end = source.indexOf('    async function deconnecterUtilisateur(', start);
    vm.runInNewContext(source.slice(start, end), context);
    await assert.rejects(context.requestSession('/api/auth/login', {}), /impossible/);
    assert.equal(context.sessionRequestPending, false);
  }
});

function createLogout(push) {
  const storage = new Map([['session', 'old-token'], ['user', 'old-user']]);
  if (push) storage.set('push', JSON.stringify(push));
  const nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, {
      style: {}, value: '', textContent: '', classList: { add() {}, remove() {} },
      removeAttribute() {}, replaceChildren() {}, reset() {}, closest() { return null; }
    });
    return nodes.get(id);
  };
  const calls = [];
  const noops = [
    'actualiserSessionDemandeAssociation', 'actualiserSessionPreferencesNotification', 'actualiserSessionReglageFuseau', 'reinitialiserConfirmationUrgence', 'arreterScanQrVisite',
    'arreterLouisAvecConfirmation', 'fermerAccueilLouis', 'annulerPreparationInscription', 'reinitialiserChoixTablette', 'effacerApercuLouis',
    'effacerBrouillonsMessages', 'actualiserFiltreMessagesNonLusSenior', 'stopReadAloud',
    'reinitialiserCalendrier', 'reinitialiserPartagesAgenda', 'reinitialiserSuiviPartage',
    'reinitialiserCheckinBienEtre', 'reinitialiserCentresInteret', 'reinitialiserCarnetEtablissement',
    'fermerActionsEtablissement', 'reinitialiserRegistresEtablissement', 'reinitialiserChiffresEtablissement', 'reinitialiserPlanningProfessionnel',
    'reinitialiserMeteo', 'annulerDicteeMessage', 'annulerPropositionMessage',
    'reinitialiserChargementConversationSenior', 'reinitialiserFiltresMessages', 'reinitialiserAlbumJournal',
    'reinitialiserPhotosContacts', 'reinitialiserPhotoMessages', 'reinitialiserProfil',
    'reinitialiserCoordonneesSenior',
    'afficherProchainRendezVous', 'reinitialiserTachesPartagees', 'reinitialiserAnnuairePartage',
    'actualiserCompteurNotifications', 'reinitialiserContactEtablissement', 'actualiserConfirmationInscription',
    'afficherEtapeInscription', 'actualiserLieuInscription', 'reinitialiserCommuneCompte',
    'afficherChampsInscriptionProfessionnel', 'basculerFormulaire',
    'afficherLiensLocalisationFictive', 'fermerAidePerduFictive', 'fermerPanneauxOuverts', 'chargerMessagesAdministration'
  ];
  const context = {
    ...Object.fromEntries(noops.map(name => [name, () => {}])),
    registrationTimezoneLoadId: 0, registrationTimezoneCountries: [], registrationTimezoneLanguage: '',
    document: {
      getElementById: element, querySelectorAll: () => [],
      body: { classList: { remove() {}, toggle() {} } }
    },
    localStorage: {
      getItem: key => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    window: { generationLiaisonTranslate: text => text },
    navigator: {}, console: { error() {} },
    prepareAndroidLostPersonSessionRevocation: async () => {},
    clearRevokedAndroidLostPersonGrant: async () => {},
    abortAndroidLostPersonSessionRevocation: async () => {},
    SESSION_KEY: 'session', USER_KEY: 'user', PUSH_TOKEN_KEY: 'push', SERVER_URL: '',
    videoCallState: { active: false },
    connectedUser: { id: 'old-user', role: 'senior' },
    urgentCallUi: { setSession() {} },
    lostPersonUi: { setSession() {} },
    notificationPreferencesSession: { userId: 'old-user', role: 'senior', authorization: 'Bearer old-token' },
    authHeaders: () => ({ Authorization: 'Bearer old-token' }),
    authenticatedViewRevision: 0, homeVisitQrRevision: 0, louisPermissionRevision: 0, louisProfileRevisions: {},
    serviceFamilyLoadIds: { senior: 0, aidant: 0 },
    localisationFictiveRevision: 0, localisationFictiveSession: null, destinataireAlerteFictive: null,
    planningRefreshTimer: null, announcementRefreshTimer: null, announcementLoadId: 0,
    associationLoadId: 0, establishmentOverviewLoadId: 0, wellbeingLoadId: 0, aidantSummaryLoadId: 0,
    historyLoadId: 0, nextVisitLoadId: 0, directoryLoadId: 0, notificationLoadId: 0,
    notificationCountLoadId: 0, inboxLoadId: 0, notificationReadEntries: [],
    invitationResponsesPending: new Map(), communeSearches: {},
    clearInterval() {}, clearTimeout() {}, showToast: (...args) => calls.push(args),
    fetch: () => { throw new Error('unexpected request'); }
  };
  const start = source.indexOf('    async function deconnecterUtilisateur(');
  const end = source.indexOf('    async function connecterUtilisateur()', start);
  vm.runInNewContext(`${source.slice(start, end)}\nthis.logout = deconnecterUtilisateur;`, context);
  return { context, storage, element, calls };
}

test('a late push cleanup cannot erase a newly connected session', async () => {
  const app = createLogout({ platform: 'web', token: 'old-push' });
  let finishPush;
  const requests = [];
  app.context.fetch = (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('push-subscriptions')) return new Promise(resolve => { finishPush = resolve; });
    return Promise.resolve({ ok: true });
  };
  const logout = app.context.logout();
  app.storage.set('session', 'new-token');
  app.storage.set('push', JSON.stringify({ platform: 'web', token: 'new-push' }));
  app.context.authenticatedViewRevision++;
  app.element('auth-box').style.display = 'new-session';
  finishPush({ ok: true });
  await logout;
  assert.equal(app.storage.get('session'), 'new-token');
  assert.equal(JSON.parse(app.storage.get('push')).token, 'new-push');
  assert.equal(app.element('auth-box').style.display, 'new-session');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].url, '/api/auth/logout');
  assert.equal(requests[1].options.headers.Authorization, 'Bearer old-token');
  assert.deepEqual(app.calls, []);
});

test('a stale tab cannot log out or unsubscribe a newly connected session', async () => {
  for (const sessionAlreadyRevoked of [false, true]) {
    const app = createLogout({ platform: 'web', token: 'new-push' });
    app.storage.set('session', 'new-token');
    app.storage.set('user', 'new-user');
    app.context.videoCallState.active = true;
    app.context.terminerAppelVideo = () => { throw new Error('must not close the new session call'); };
    app.context.fetch = () => { throw new Error('must not send a request'); };
    const revision = app.context.authenticatedViewRevision;
    await app.context.logout({ sessionAlreadyRevoked });
    assert.equal(app.storage.get('session'), 'new-token');
    assert.equal(app.storage.get('user'), 'new-user');
    assert.equal(JSON.parse(app.storage.get('push')).token, 'new-push');
    assert.equal(app.context.authenticatedViewRevision, revision);
    assert.match(app.calls[0][0], /session a changé/);
    assert.equal(app.calls[0][1], false);
  }
});

test('a corrupt push record does not prevent server logout', async () => {
  const app = createLogout();
  app.storage.set('push', '{invalid');
  const requests = [];
  app.context.fetch = async (url, options) => { requests.push({ url, options }); return { ok: true }; };
  await app.context.logout();
  assert.deepEqual(requests.map(request => request.url), ['/api/auth/logout']);
  assert.equal(requests[0].options.headers.Authorization, 'Bearer old-token');
  assert.equal(app.storage.has('session'), false);
  assert.equal(app.storage.has('push'), false);
  assert.match(app.calls[0][0], /désactivation push/);
  assert.equal(app.calls[0][1], false);
});

test('account closure leaves shared device push subscriptions intact', async () => {
  for (const platform of ['web', 'android']) {
    const app = createLogout({ platform, token: 'shared-token' });
    let deviceTouched = false;
    app.context.navigator.serviceWorker = { getRegistration: async () => {
      deviceTouched = true;
      return { pushManager: { getSubscription: async () => ({ unsubscribe: async () => {} }) } };
    } };
    app.context.window.Capacitor = { isNativePlatform: () => true };
    app.context.window.unregisterNativePush = async () => { deviceTouched = true; };
    await app.context.logout({ sessionAlreadyRevoked: true });
    assert.equal(deviceTouched, false);
    assert.equal(app.storage.has('push'), false);
    assert.equal(app.storage.has('session'), false);
  }
});

test('a late account closure response cannot log out or alter a new session', async () => {
  for (const outcome of ['success', 'failure']) {
    let authorization = 'Bearer old', finish, reject;
    const pending = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
    const password = { value: 'old-password' }, status = { textContent: '' };
    const button = { dataset: { closeAccount: 'senior' } };
    const calls = [];
    const context = {
      connectedUser: { id: 'one', role: 'senior' },
      notificationPreferencesSession: { userId: 'one', role: 'senior', authorization: 'Bearer old' },
      authHeaders: () => ({ Authorization: authorization }),
      document: { getElementById: () => password, querySelector: () => status },
      window: { confirm: () => true, generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      planningRequest: () => pending,
      deconnecterUtilisateur: async options => calls.push(options),
      showToast: (...args) => calls.push(args),
      console: { error() {} }
    };
    vm.runInNewContext(extract('    async function demanderClotureCompte(button)', '    async function desactiverNotificationsPush(button)'), context);
    const closing = context.demanderClotureCompte(button);
    authorization = 'Bearer new';
    password.value = 'new-password';
    status.textContent = 'new-session';
    if (outcome === 'success') finish({ message: 'Closed' });
    else reject(new Error('Old failure'));
    await closing;
    assert.deepEqual(calls, []);
    assert.equal(password.value, 'new-password');
    assert.equal(status.textContent, 'new-session');
    assert.equal(button.disabled, false);
  }
});

test('a late establishment closure response cannot log out or alter a new session', async () => {
  for (const outcome of ['success', 'failure']) {
    let authorization = 'Bearer old', finish, reject, handler;
    const pending = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
    const status = { textContent: '' }, button = {}, calls = [];
    const form = { addEventListener: (_, listener) => { handler = listener; } };
    const context = {
      connectedUser: { id: 'one', role: 'establishment' },
      notificationPreferencesSession: { userId: 'one', role: 'establishment', authorization: 'Bearer old' },
      authHeaders: () => ({ Authorization: authorization }),
      document: { getElementById: id => ({
        'establishment-closure-form': form,
        'establishment-closure-status': status,
        'establishment-closure-password': { value: 'password' }
      })[id] },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      confirm: () => true, SERVER_URL: '',
      fetch: () => pending, readResponse: async response => response,
      deconnecterUtilisateur: async options => calls.push(options),
      console: { error() {} }
    };
    vm.runInNewContext(extract("    document.getElementById('establishment-closure-form').addEventListener", '    function afficherConnexionInitiale()'), context);
    const closing = handler({ preventDefault() {}, currentTarget: { querySelector: () => button } });
    authorization = 'Bearer new';
    status.textContent = 'new-session';
    if (outcome === 'success') finish({});
    else reject(new Error('Old failure'));
    await closing;
    assert.deepEqual(calls, []);
    assert.equal(status.textContent, 'new-session');
    assert.equal(button.disabled, false);
  }
});

test('account closure logs out the session that requested it', async () => {
  const calls = [], requests = [];
  const password = { value: 'password' }, status = {};
  const button = { dataset: { closeAccount: 'senior' } };
  const context = {
    connectedUser: { id: 'one', role: 'senior' },
    notificationPreferencesSession: { userId: 'one', role: 'senior', authorization: 'Bearer current' },
    authHeaders: () => ({ Authorization: 'Bearer current' }),
    document: { getElementById: () => password, querySelector: () => status },
    window: { confirm: () => true, generationLiaisonTranslate: text => text },
    planningRequest: async (url, options) => { requests.push({ url, options }); return { message: 'Closed' }; },
    deconnecterUtilisateur: async options => calls.push(options)
  };
  vm.runInNewContext(extract('    async function demanderClotureCompte(button)', '    async function desactiverNotificationsPush(button)'), context);
  await context.demanderClotureCompte(button);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionAlreadyRevoked, true);
  assert.equal(requests[0].options.includeSenior, false);
  assert.equal(password.value, '');
  assert.equal(button.disabled, false);
});

test('a stale account view cannot submit closure under another session', async () => {
  for (const role of ['senior', 'establishment']) {
    let handler, requests = 0;
    const calls = [];
    const form = { addEventListener: (_, listener) => { handler = listener; } };
    const context = {
      connectedUser: { id: 'one', role },
      notificationPreferencesSession: { userId: 'one', role, authorization: 'Bearer old' },
      authHeaders: () => ({ Authorization: 'Bearer new' }),
      document: { getElementById: () => form },
      window: { generationLiaisonTranslate: text => text },
      showToast: (...args) => calls.push(args),
      planningRequest: () => { requests++; },
      fetch: () => { requests++; }
    };
    if (role === 'senior') {
      vm.runInNewContext(extract('    async function demanderClotureCompte(button)', '    async function desactiverNotificationsPush(button)'), context);
      await context.demanderClotureCompte({ dataset: { closeAccount: role } });
    } else {
      vm.runInNewContext(extract("    document.getElementById('establishment-closure-form').addEventListener", '    function afficherConnexionInitiale()'), context);
      await handler({ preventDefault() {} });
    }
    assert.equal(requests, 0);
    assert.match(calls[0][0], /session a changé/);
    assert.equal(calls[0][1], false);
  }
});

test('a session changed during closure confirmation cannot submit the request', async () => {
  for (const role of ['senior', 'establishment']) {
    let authorization = 'Bearer old', handler, requests = 0;
    const calls = [];
    const confirm = () => { authorization = 'Bearer new'; return true; };
    const form = { addEventListener: (_, listener) => { handler = listener; } };
    const context = {
      connectedUser: { id: 'one', role },
      notificationPreferencesSession: { userId: 'one', role, authorization: 'Bearer old' },
      authHeaders: () => ({ Authorization: authorization }),
      document: { getElementById: id => id === 'establishment-closure-form' ? form : { value: 'password' }, querySelector: () => ({}) },
      window: { generationLiaisonTranslate: text => text, confirm },
      confirm, showToast: (...args) => calls.push(args),
      planningRequest: () => { requests++; },
      fetch: () => { requests++; }
    };
    if (role === 'senior') {
      vm.runInNewContext(extract('    async function demanderClotureCompte(button)', '    async function desactiverNotificationsPush(button)'), context);
      await context.demanderClotureCompte({ dataset: { closeAccount: role } });
    } else {
      vm.runInNewContext(extract("    document.getElementById('establishment-closure-form').addEventListener", '    function afficherConnexionInitiale()'), context);
      await handler({ preventDefault() {} });
    }
    assert.equal(requests, 0);
    assert.match(calls[0][0], /session a changé/);
  }
});

test('establishment closure logs out the session that requested it', async () => {
  let handler;
  const calls = [], requests = [], button = {};
  const form = { addEventListener: (_, listener) => { handler = listener; } };
  const context = {
    connectedUser: { id: 'one', role: 'establishment' },
    notificationPreferencesSession: { userId: 'one', role: 'establishment', authorization: 'Bearer current' },
    authHeaders: includeSenior => ({
      Authorization: 'Bearer current',
      ...(includeSenior === false ? {} : { 'X-Senior-Profile-Id': 'stale-profile' })
    }),
    document: { getElementById: id => ({
      'establishment-closure-form': form,
      'establishment-closure-status': {},
      'establishment-closure-password': { value: 'password' }
    })[id] },
    window: { generationLiaisonTranslate: text => text },
    confirm: () => true, SERVER_URL: '',
    fetch: async (url, options) => { requests.push({ url, options }); return {}; }, readResponse: async response => response,
    deconnecterUtilisateur: async options => calls.push(options)
  };
  vm.runInNewContext(extract("    document.getElementById('establishment-closure-form').addEventListener", '    function afficherConnexionInitiale()'), context);
  await handler({ preventDefault() {}, currentTarget: { querySelector: () => button } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionAlreadyRevoked, true);
  assert.equal(requests[0].options.headers['X-Senior-Profile-Id'], undefined);
  assert.equal(button.disabled, false);
});

test('logout preserves a device registration reassigned to another session', async () => {
  const app = createLogout({ platform: 'web', token: 'shared-push' });
  const requests = [];
  app.context.fetch = async (url, options) => {
    requests.push({ url, options });
    return url.endsWith('push-subscriptions') ? { ok: false, status: 409 } : { ok: true };
  };
  await app.context.logout();
  assert.equal(app.storage.has('session'), false);
  assert.equal(JSON.parse(app.storage.get('push')).token, 'shared-push');
  assert.equal(requests[1].url, '/api/auth/logout');
  assert.equal(app.calls.length, 1);
  assert.match(app.calls[0][0], /Déconnexion réussie/);
});

test('a late server logout does not return a newly connected user to login', async () => {
  const app = createLogout();
  let finishLogout;
  app.context.fetch = () => new Promise(resolve => { finishLogout = resolve; });
  const logout = app.context.logout();
  assert.equal(app.storage.has('session'), false);
  app.storage.set('session', 'new-token');
  app.context.authenticatedViewRevision++;
  app.element('auth-box').style.display = 'new-session';
  app.element('nav-bar').style.display = 'new-session';
  finishLogout({ ok: true });
  await logout;
  assert.equal(app.storage.get('session'), 'new-token');
  assert.equal(app.element('auth-box').style.display, 'new-session');
  assert.equal(app.element('nav-bar').style.display, 'new-session');
  assert.deepEqual(app.calls, []);
});

test('normal logout still clears the session and reports completion', async () => {
  const app = createLogout();
  app.context.fetch = async () => ({ ok: true });
  await app.context.logout();
  assert.equal(app.storage.has('session'), false);
  assert.equal(app.element('auth-box').style.display, 'block');
  assert.equal(app.element('nav-bar').style.display, 'none');
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0][0], 'Déconnexion réussie');
});

test('Android logout prepares the session before local removal and cleans only after server confirmation', async () => {
  for (const confirmed of [true, false]) {
    const app = createLogout();
    const events = [];
    let finishPreparation;
    const preparation = new Promise(resolve => { finishPreparation = resolve; });
    app.context.window.Capacitor = { getPlatform: () => 'android' };
    app.context.prepareAndroidLostPersonSessionRevocation = () => {
      events.push(['prepare', app.storage.get('session')]);
      return preparation;
    };
    app.context.clearRevokedAndroidLostPersonGrant = async () => { events.push(['clear']); };
    app.context.abortAndroidLostPersonSessionRevocation = async () => { events.push(['abort']); };
    app.context.fetch = async () => {
      events.push(['logout', app.storage.has('session')]);
      if (!confirmed) throw new Error('server unavailable');
      return { ok: true };
    };

    const logout = app.context.logout();
    assert.deepEqual(events, [['prepare', 'old-token']]);
    assert.equal(app.storage.get('session'), 'old-token');
    finishPreparation();
    await logout;

    assert.deepEqual(events, [
      ['prepare', 'old-token'], ['logout', false], [confirmed ? 'clear' : 'abort']
    ]);
    assert.equal(app.storage.has('session'), false);
  }
});

test('logout revokes the account session without a stale selected senior profile', async () => {
  const app = createLogout({ platform: 'web', token: 'old-push' });
  const requests = [];
  app.context.authHeaders = includeSenior => ({
    Authorization: 'Bearer old-token',
    ...(includeSenior === false ? {} : { 'X-Senior-Profile-Id': 'stale-profile' })
  });
  app.context.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: true };
  };
  await app.context.logout();
  assert.deepEqual(requests.map(request => request.url), [
    '/api/notifications/push-subscriptions', '/api/auth/logout'
  ]);
  for (const request of requests) {
    assert.equal(request.options.headers.Authorization, 'Bearer old-token');
    assert.equal(request.options.headers['X-Senior-Profile-Id'], undefined);
  }
  assert.equal(app.storage.has('session'), false);
  assert.equal(app.storage.has('push'), false);
  assert.equal(app.calls[0][0], 'Déconnexion réussie');
});

test('refreshing the same session does not cancel its pending logout', async () => {
  const app = createLogout({ platform: 'web', token: 'old-push' });
  let finishPush;
  app.context.fetch = url => url.endsWith('push-subscriptions')
    ? new Promise(resolve => { finishPush = resolve; })
    : Promise.resolve({ ok: true });
  const logout = app.context.logout();
  app.context.authenticatedViewRevision++;
  finishPush({ ok: true });
  await logout;
  assert.equal(app.storage.has('session'), false);
  assert.equal(app.storage.has('push'), false);
  assert.equal(app.element('auth-box').style.display, 'block');
  assert.equal(app.calls[0][0], 'Déconnexion réussie');
});

test('establishment sign-in link opens only without an active session', async () => {
  const visitor = createApp();
  visitor.storage.delete('generation-liaison-mobile-session');
  visitor.context.window.location.hash = '#connexion-etablissement';
  await visitor.context.start();
  assert.equal(visitor.element('resident-login-section').style.display, 'block');
  assert.equal(visitor.element('login-section').style.display, 'none');

  const connected = createApp({ ok: true, json: async () => ({ user: { id: 'director', role: 'establishment' } }) });
  connected.context.window.location.hash = '#connexion-etablissement';
  await connected.context.start();
  assert.notEqual(connected.element('resident-login-section').style.display, 'block');
  assert.equal(connected.calls[1].user.id, 'director');
});
