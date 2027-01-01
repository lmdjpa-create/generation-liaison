const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
const languageScript = fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8');
const privacyPolicy = fs.readFileSync(path.join(__dirname, '..', 'privacy-policy.html'), 'utf8');

function setup() {
  const elements = new Map();
  function makeElement(tag = 'div') {
    const element = {
      tag, id: '', textContent: '', value: '', children: [], events: {}, className: '',
      append(...children) { children.forEach(child => { child.parent = this; }); this.children.push(...children); },
      replaceChildren(...children) { this.children = []; this.append(...children); },
      remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
      querySelector(selector) { return this.children.find(child => child.className.split(' ').includes(selector.slice(1))) || null; },
      addEventListener(type, handler) { this.events[type] = handler; },
      classList: {
        add(name) { element.className = `${element.className} ${name}`.trim(); },
        remove(name) { element.className = element.className.split(' ').filter(value => value !== name).join(' '); }
      }
    };
    return element;
  }
  const results = makeElement();
  elements.set('directory-results', results);
  elements.set('shared-directory-results', makeElement());
  for (const id of [
    'directory-professional-bookings', 'directory-professional-bookings-details',
    'directory-professional-bookings-count', 'directory-professional-bookings-shortcut-count',
    'directory-requester-bookings', 'directory-requester-bookings-details',
    'directory-requester-bookings-count'
  ]) {
    elements.set(id, makeElement(id.endsWith('-details') ? 'details' : 'div'));
  }
  for (const id of [
    'directory-search-query', 'directory-search-city', 'directory-search-postcode',
    'directory-search-radius', 'directory-search-day', 'directory-query-suggestions',
    'directory-city-suggestions', 'directory-query-suggestions-status', 'directory-city-suggestions-status'
  ]) {
    elements.set(id, makeElement());
  }
  elements.get('directory-search-radius').value = '30';
  const timers = new Map();
  let nextTimerId = 0;
  const document = {
    createElement: makeElement,
    getElementById(id) {
      return elements.get(id) || results.children.find(child => child.id === id);
    }
  };
  const context = {
    URL, connectedUser: { role: 'senior' },
    document, directoryOffset: 0, directoryLoadId: 0, directorySearchParams: null,
    sharedDirectoryLoadId: 0, directoryLocation: null,
    directoryQuerySuggestionRevision: 0, directoryQuerySuggestionTimer: null,
    directoryCitySuggestionRevision: 0, directoryCitySuggestionTimer: null,
    setTimeout(callback) { const id = ++nextTimerId; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    window: {
      generationLiaisonTranslate: value => value,
      generationLiaisonTranslateError: (message, fallback) => message || fallback,
      generationLiaisonLocale: () => 'fr-FR'
    },
    makeTextElement(tag, text, className = '') {
      const element = makeElement(tag);
      element.textContent = text;
      element.className = className;
      return element;
    },
    creerCarteAnnuaire: professional => {
      const card = makeElement('article');
      card.textContent = professional.name;
      return card;
    },
    showToast() {}
  };
  const start = source.indexOf('    function actualiserSuggestionsVilleAnnuaire()');
  const end = source.indexOf('    function creerCarteAnnuaire(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(`${source.slice(start, end)}
    globalThis.search = chargerAnnuaire;
    globalThis.suggestQuery = actualiserSuggestionsAnnuaire;
    globalThis.suggestCity = actualiserSuggestionsVilleAnnuaire;
    globalThis.loadShared = chargerAnnuairePartage;
    globalThis.sharedButton = boutonAnnuairePartage;
    globalThis.resetShared = reinitialiserAnnuairePartage;`, context);
  context.runSuggestionTimer = async () => {
    const timer = [...timers.entries()].pop();
    assert.ok(timer, 'Expected a pending suggestion timer');
    timers.delete(timer[0]);
    await timer[1]();
  };
  return { context, elements, results };
}

test('senior and caregiver homes expose the professional search with its form open', () => {
  assert.match(source, /id="pro-directory-bookings-tile"[^>]*>[\s\S]*?Demandes de rendez-vous/);
  assert.match(source, /id="senior-directory-shortcut"[^>]*onclick="switchScreen\('directory'\)"[^>]*>[\s\S]*?Trouver un professionnel/);
  assert.match(source, /<div id="aidant-shortcuts"[\s\S]*?id="aidant-directory-shortcut"[^>]*onclick="switchScreen\('directory'\)"[^>]*>[\s\S]*?Trouver un professionnel/);
  assert.match(source, /<details class="senior-tab-disclosure" id="directory-search-details" open>[\s\S]*?id="directory-search-form"/);
  assert.match(source, /Cette vérification du compte ne certifie pas les qualifications, les assurances ni la qualité des prestations/);
  assert.match(source, /<label for="directory-search-radius">Rayon local \(km\)<\/label>\s*<input id="directory-search-radius" type="number" min="1" max="500" step="1" value="30">/);
  assert.match(source, /<label for="directory-search-day">Jour disponible pour un rendez-vous<\/label>\s*<select id="directory-search-day">[\s\S]*?<option value="0">Dimanche<\/option>/);
});

test('professional directory profile captures a public city only when published', () => {
  assert.match(source, /<label for="directory-city">Ville affichée dans l’annuaire<\/label>\s*<input id="directory-city" type="text" maxlength="120"/);
  assert.match(source, /La ville est publique uniquement si vous publiez votre profil/);
  assert.match(source, /directory-city'\)\.required = event\.target\.checked/);
  assert.match(source, /directory-city'\)\.value = profile\.city \|\| ''/);
  assert.match(source, /city: document\.getElementById\('directory-city'\)\.value\.trim\(\)/);
});

test('professional directory verification limits are translated into English', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(languageScript, { window, document });
  assert.equal(window.generationLiaisonTranslate(
    'Les professionnels dont le dossier est vérifié apparaissent en priorité. Cette vérification du compte ne certifie pas les qualifications, les assurances ni la qualité des prestations.'
  ), 'Professionals whose account file has been reviewed appear first. This review does not certify qualifications, insurance, or service quality.');
  assert.equal(window.generationLiaisonTranslate('Rayon local (km)'), 'Local search radius (km)');
  assert.equal(window.generationLiaisonTranslate('Jour disponible pour un rendez-vous'), 'Available appointment day');
  assert.equal(window.generationLiaisonTranslate('Tous les jours'), 'Any day');
  assert.equal(window.generationLiaisonTranslate('Demandes de rendez-vous'), 'Appointment requests');
  assert.equal(window.generationLiaisonTranslate('Ville : {city}'), 'City: {city}');
  assert.equal(window.generationLiaisonTranslate('Ville affichée dans l’annuaire'), 'City shown in the directory');
  assert.equal(window.generationLiaisonTranslate(
    'La ville est publique uniquement si vous publiez votre profil. N’indiquez pas votre adresse précise.'
  ), 'Your city is public only if you publish your profile. Do not enter your precise address.');
  assert.equal(window.generationLiaisonTranslate('Demandes et propositions de rendez-vous'), 'Appointment requests and proposals');
  assert.equal(window.generationLiaisonTranslate('1 demande en attente'), '1 request pending');
  assert.equal(window.generationLiaisonTranslate('{count} demandes en attente'), '{count} requests pending');
  for (const [weekday, translation] of [
    ['Lundi', 'Monday'], ['Mardi', 'Tuesday'], ['Mercredi', 'Wednesday'], ['Jeudi', 'Thursday'],
    ['Vendredi', 'Friday'], ['Samedi', 'Saturday'], ['Dimanche', 'Sunday']
  ]) {
    assert.equal(window.generationLiaisonTranslate(weekday), translation);
  }
});

test('verified directory cards show public profile, service area and appointment details', () => {
  const { context } = setup();
  context.window.generationLiaisonLocale = () => 'fr-FR';
  context.dateInputValue = () => '2099-01-01';
  context.boutonAnnuairePartage = () => context.makeTextElement('button', 'Ajouter à l’annuaire partagé');
  const start = source.indexOf('    function creerCarteAnnuaire(');
  const end = source.indexOf('    async function chargerCreneauxAnnuaire(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(`${source.slice(start, end)} globalThis.renderCard = creerCarteAnnuaire;`, context);
  const card = context.renderCard({
    id: 'professional-id',
    name: 'Nina Exemple',
    activity: 'Aide à domicile',
    description: 'Accompagnement quotidien et aide aux déplacements.',
    photoUrl: 'https://example.test/profile.jpg',
    distanceKm: 8,
    serviceRadiusKm: 30,
    durationMinutes: 45,
    timeZone: 'Europe/Paris',
    weeklyAvailability: [{ dayOfWeek: 1, startTime: '09:00', endTime: '17:00' }],
    verified: true
  });
  const text = node => [node.textContent, ...node.children.map(text)].join(' ');
  const rendered = text(card);
  assert.match(rendered, /Accompagnement quotidien/);
  assert.match(rendered, /8 km.*30 km/);
  assert.match(rendered, /lundi 09:00–17:00.*Europe\/Paris/);
  assert.match(rendered, /45 min/);
  assert.match(rendered, /Compte professionnel validé/);
  assert.equal(card.children[0].children[0].src, 'https://example.test/profile.jpg');

  context.connectedUser = { role: 'pro' };
  const professionalCard = context.renderCard({
    id: 'listed-professional',
    name: 'Sam Exemple',
    activity: 'Aide à domicile',
    verified: true
  });
  assert.doesNotMatch(text(professionalCard), /Ajouter à l’annuaire partagé|Date du rendez-vous|Voir les créneaux disponibles/);

  const incompleteCard = context.renderCard({
    id: 'incomplete-professional',
    name: 'Alex Exemple',
    activity: 'Aide à domicile',
    verified: true
  });
  const incompleteText = text(incompleteCard);
  assert.match(incompleteText, /Photo non renseignée/);
  assert.match(incompleteText, /Présentation publique non renseignée/);
  assert.match(incompleteText, /Zone d’intervention non renseignée/);
  assert.match(incompleteText, /Disponibilités non renseignées/);
  assert.match(incompleteText, /Durée d’un rendez-vous non renseignée/);
});

test('Google Places source is labelled and linked separately', () => {
  assert.match(source, /sources\.has\('google'\)/);
  assert.match(source, /Source publique : Google Places/);
  assert.match(source, /Voir le site de cette entreprise/);
});

test('external directory cards show source hours, business status and map link', () => {
  const { context } = setup();
  context.window.generationLiaisonLocale = () => 'fr-FR';
  const start = source.indexOf('    function creerCarteAnnuaire(');
  const end = source.indexOf('    async function chargerCreneauxAnnuaire(', start);
  vm.runInNewContext(`${source.slice(start, end)} globalThis.renderCard = creerCarteAnnuaire;`, context);
  const card = context.renderCard({
    id: 'google-place-1',
    name: 'Salon Exemple',
    activity: 'Salon de coiffure',
    external: true,
    source: 'google',
    city: 'Lyon',
    address: '10 rue Exemple, Lyon',
    openingHours: ['Lundi : 09:00–17:00'],
    openNow: false,
    businessStatus: 'OPERATIONAL',
    mapsUrl: 'https://maps.google.test/place-1'
  });
  const text = node => [node.textContent, ...node.children.map(text)].join(' ');
  assert.match(text(card), /Salon de coiffure/);
  assert.match(text(card), /10 rue Exemple, Lyon/);
  assert.match(text(card), /Ville : Lyon/);
  assert.match(text(card), /Source publique : Google Places/);
  assert.match(text(card), /Lundi : 09:00–17:00/);
  assert.match(text(card), /actuellement fermé/);
  assert.match(text(card), /opérationnel/);
  assert.match(text(card), /Fiche externe non vérifiée/);
  const mapsLink = card.children.flatMap(child => child.children || [])
    .find(child => child.href === 'https://maps.google.test/place-1');
  assert.equal(mapsLink.target, '_blank');
  assert.equal(mapsLink.rel, 'noopener noreferrer');
  assert.doesNotMatch(text(card), /Voir les créneaux disponibles/);

  const pendingCard = context.renderCard({
    id: 'pending-pro-1',
    name: 'Pro en attente',
    activity: 'Aide à domicile',
    verificationStatus: 'pending',
    description: 'Présentation publique',
    photoUrl: 'https://example.test/pro.jpg',
    external: true,
    serviceRadiusKm: 25,
    durationMinutes: 45,
    timeZone: 'Europe/Paris',
    weeklyAvailability: [{ dayOfWeek: 1, startTime: '09:00', endTime: '17:00' }]
  });
  assert.match(text(pendingCard), /Compte professionnel en attente de validation/);
  assert.match(text(pendingCard), /Présentation publique/);
  assert.match(text(pendingCard), /rayon d’intervention déclaré .*25 km/i);
  assert.match(text(pendingCard), /lundi 09:00–17:00.*Europe\/Paris/);
  assert.match(text(pendingCard), /45 min/);
  assert.match(text(pendingCard), /réservation en ligne indisponible/);
  assert.doesNotMatch(text(pendingCard), /Contactez-le directement/);
  assert.equal(pendingCard.children[0].children[0].src, 'https://example.test/pro.jpg');
  assert.doesNotMatch(text(pendingCard), /Voir les créneaux disponibles/);
});

test('external profile photos disclose direct loading and omit referrers', () => {
  assert.match(source, /id="directory-photo-url"[^>]*aria-describedby="directory-photo-url-disclosure"/);
  assert.match(source, /<p id="directory-photo-url-disclosure"[^>]*>[^<]*adresse IP/);
  assert.match(source, /id="directory-photo-image"[^>]*referrerpolicy="no-referrer"/);
  assert.match(source, /image\.referrerPolicy = 'no-referrer';\s*image\.src = value;/);
  assert.match(source, /img\.referrerPolicy = 'no-referrer';\s*img\.src = professional\.photoUrl;/);
  assert.match(privacyPolicy, /Hébergement externe des photos de profil d’intervenants[\s\S]{0,300}adresse IP/);
});

test('city searches distinguish a typed postcode from the commune default', async () => {
  const { context, elements } = setup();
  const calls = [];
  context.choisirCommune = async () => ({
    latitude: 48.86, longitude: 2.35, name: 'Paris', communeCode: '75056', postalCode: '75001'
  });
  context.planningRequest = async (_path, options) => {
    calls.push(options.body);
    return { professionals: [], hasMore: false };
  };
  elements.get('directory-search-city').value = 'Paris';
  await context.search();
  elements.get('directory-search-postcode').value = '75015';
  await context.search();
  assert.equal(calls[0].postalCode, '75001');
  assert.equal(calls[0].postalCodeProvided, false);
  assert.equal(calls[1].postalCode, '75015');
  assert.equal(calls[1].postalCodeProvided, true);
});

test('national directory search does not require a radius, but local search does', async () => {
  const { context, elements, results } = setup();
  const calls = [];
  context.planningRequest = async (_path, options) => {
    calls.push(options.body);
    return { professionals: [], hasMore: false };
  };
  elements.get('directory-search-radius').value = '';
  await context.search();
  assert.equal(calls.length, 1);
  assert.equal(Object.hasOwn(calls[0], 'radiusKm'), false);

  elements.get('directory-search-city').value = 'Paris';
  context.choisirCommune = async () => ({
    latitude: 48.86, longitude: 2.35, name: 'Paris', communeCode: '75056'
  });
  await context.search();
  assert.equal(calls.length, 1);
  assert.match(results.children[0].textContent, /Choisissez un rayon entier compris entre 1 et 500 km/);
});

test('directory search sends the selected appointment day to the API', async () => {
  const { context, elements } = setup();
  const calls = [];
  context.planningRequest = async (_path, options) => {
    calls.push(options.body);
    return { professionals: [], hasMore: false };
  };
  elements.get('directory-search-day').value = '1';
  await context.search();
  assert.equal(calls[0].availableDay, 1);
});

test('directory day filter explains why public listings are omitted', async () => {
  const { context, elements, results } = setup();
  context.planningRequest = async () => ({
    professionals: [], localityStatus: 'available', publicDirectoryStatus: 'not_requested', hasMore: false
  });
  elements.get('directory-search-day').value = '1';
  await context.search();
  assert.match(results.children[0].textContent, /horaires déclarés sur les profils vérifiés/);
  assert.equal(results.children[1].children[0].textContent, 'Professionnels vérifiés');
});

test('pending directory bookings are opened and highlighted for professionals and requesters', async () => {
  const { context, elements } = setup();
  context.directoryBookingsLoadId = 0;
  context.connectedUser = { id: 'professional-id' };
  context.activeSeniorProfileId = 'senior-id';
  context.window.generationLiaisonFormatDate = () => '1 janvier 2027, 10:00';
  const start = source.indexOf('    async function chargerDirectoryBookings(forProfessional)');
  const end = source.indexOf('    async function repondreDemandeAnnuaire(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(`${source.slice(start, end)} globalThis.loadBookings = chargerDirectoryBookings;`, context);
  context.chargerDirectoryBookingClients = () => {};
  let bookingListRequest = 0;
  context.planningRequest = async () => {
    const createdByRole = bookingListRequest++ === 0 ? 'aidant' : 'pro';
    const booking = {
      id: 'booking-id', status: 'pending', professionalName: 'Soignant',
      requesterName: 'Personne aidante', scheduledAt: '2027-01-02T09:00:00.000Z',
      seniorName: 'Personne accompagnée', createdByRole,
      durationMinutes: 45, timeZone: 'Europe/Paris'
    };
    return {
      bookings: [{ ...booking, id: 'confirmed-first', status: 'confirmed' }, booking]
    };
  };
  await context.loadBookings(true);
  const professionalDetails = elements.get('directory-professional-bookings-details');
  assert.equal(professionalDetails.open, true);
  assert.match(professionalDetails.className, /directory-bookings-attention/);
  assert.equal(elements.get('directory-professional-bookings-count').textContent, '1 demande en attente');
  assert.equal(elements.get('directory-professional-bookings-shortcut-count').textContent, '1 demande en attente');
  assert.match(elements.get('directory-professional-bookings').children[0].className, /directory-booking-pending/);
  assert.deepEqual(elements.get('directory-professional-bookings').children[0].children[3].children
    .map(child => child.textContent), ['Accepter', 'Refuser']);

  await context.loadBookings(false);
  const requesterDetails = elements.get('directory-requester-bookings-details');
  assert.equal(requesterDetails.open, true);
  assert.match(requesterDetails.className, /directory-bookings-attention/);
  assert.equal(elements.get('directory-requester-bookings-count').textContent, '1 demande en attente');
  assert.deepEqual(elements.get('directory-requester-bookings').children[0].children[3].children
    .map(child => child.textContent), ['Accepter la proposition', 'Refuser la proposition']);
});

test('search separates unverified results, preserves them across pages, and reports public failure', async () => {
  const { context, elements, results } = setup();
  const calls = [];
  context.planningRequest = async (path, options) => {
    calls.push(options.body);
    if (calls.length === 1) return {
      professionals: [{ name: 'Vérifié' }, { name: 'Extérieur', external: true }],
      publicDirectoryStatus: 'unavailable', localityStatus: 'available', hasMore: true, nextOffset: 1
    };
    return { professionals: [{ name: 'Deuxième' }], hasMore: false, nextOffset: null };
  };
  elements.get('directory-search-query').value = 'ancienne recherche';
  await context.search();
  assert.match(results.children[0].textContent, /indisponible/);
  const verified = results.children[1];
  const others = results.children[2];
  assert.equal(verified.children[0].textContent, 'Professionnels vérifiés');
  assert.equal(verified.children[1].textContent, 'Vérifié');
  assert.match(others.children[1].textContent, /hors du rayon/);
  assert.equal(others.children[2].textContent, 'Extérieur');
  elements.get('directory-search-query').value = 'nouvelle recherche';
  await verified.children[2].events.click();
  assert.equal(calls[1].q, 'ancienne recherche');
  assert.equal(calls[1].offset, 1);
  assert.equal(verified.children[2].textContent, 'Deuxième');
  assert.equal(results.children[2], others);
});

test('directory suggests cities, names, and activities while typing and ignores stale suggestions', async () => {
  const { context, elements } = setup();
  const query = elements.get('directory-search-query');
  const querySuggestions = elements.get('directory-query-suggestions');
  const city = elements.get('directory-search-city');
  const citySuggestions = elements.get('directory-city-suggestions');
  let resolveSearch;
  context.planningRequest = () => new Promise(resolve => { resolveSearch = resolve; });
  query.value = 'phys';
  context.suggestQuery();
  const staleSearch = context.runSuggestionTimer();
  query.value = 'aide';
  context.suggestQuery();
  resolveSearch({ professionals: [{ name: 'Ancien résultat', activity: 'Kinésithérapie' }] });
  await staleSearch;
  assert.equal(querySuggestions.children.length, 0);

  context.planningRequest = async (path, options) => {
    assert.equal(path, '/api/directory/search');
    assert.equal(options.body.q, 'aide');
    return { professionals: [{ name: 'Sophie Martin', activity: 'Aide à domicile' }] };
  };
  await context.runSuggestionTimer();
  assert.deepEqual(querySuggestions.children.map(option => option.value), ['Sophie Martin', 'Aide à domicile']);
  assert.equal(elements.get('directory-query-suggestions-status').textContent, 'Suggestions de noms, activités et services disponibles.');

  context.rechercherCommunes = async value => {
    assert.equal(value, 'Par');
    return [{ nom: 'Paris' }, { nom: 'Paray-le-Monial' }];
  };
  city.value = 'Par';
  context.suggestCity();
  await context.runSuggestionTimer();
  assert.deepEqual(citySuggestions.children.map(option => option.value), ['Paris', 'Paray-le-Monial']);

  query.value = 'x';
  context.suggestQuery();
  assert.equal(querySuggestions.children.length, 0);
});

test('pagination errors leave existing results and retry available', async () => {
  const { context, results } = setup();
  let page = 0;
  context.planningRequest = async () => {
    if (page++ === 0) return {
      professionals: [{ name: 'Vérifié' }, { name: 'Extérieur', external: true }],
      publicDirectoryStatus: 'available', hasMore: true, nextOffset: 1
    };
    if (page === 2) throw new Error('Erreur de chargement');
    return { professionals: [{ name: 'Suivant' }], hasMore: false };
  };
  await context.search();
  const verified = results.children[0];
  const others = results.children[1];
  const button = verified.children[2];
  await button.events.click();
  assert.equal(verified.children[1].textContent, 'Vérifié');
  assert.equal(verified.children[3].textContent, 'Erreur de chargement');
  assert.equal(others.children[2].textContent, 'Extérieur');
  await button.events.click();
  assert.equal(verified.children[2].textContent, 'Suivant');
  assert.equal(verified.children.length, 3);
});

test('shared-directory buttons add or remove a verified professional and reload the list', async () => {
  const { context } = setup();
  const requests = [];
  context.planningRequest = async (path, options) => {
    requests.push({ path, method: options?.method });
    return path === '/api/shared-directory' ? { professionals: [] } : {};
  };
  await context.sharedButton('professional-id', false).events.click();
  await context.sharedButton('professional-id', true).events.click();
  assert.deepEqual(requests.map(request => [request.path, request.method]), [
    ['/api/shared-directory/professional-id', 'POST'], ['/api/shared-directory', undefined],
    ['/api/shared-directory/professional-id', 'DELETE'], ['/api/shared-directory', undefined]
  ]);
});

test('stale searches and shared-directory responses cannot replace newer results', async () => {
  const { context, elements, results } = setup();
  let resolveSearch;
  context.planningRequest = () => new Promise(resolve => { resolveSearch = resolve; });
  const oldSearch = context.search();
  context.planningRequest = async () => ({
    professionals: [], localityStatus: 'unavailable', publicDirectoryStatus: 'not_requested', hasMore: false
  });
  await context.search();
  resolveSearch({ professionals: [{ name: 'Ancien résultat' }], hasMore: false });
  await oldSearch;
  assert.match(results.children[0].textContent, /GPS/);
  assert.match(results.children[1].children[1].textContent, /Aucun professionnel vérifié/);
  assert.match(results.children[2].children[2].textContent, /Aucun autre résultat/);

  let resolveShared;
  context.planningRequest = () => new Promise(resolve => { resolveShared = resolve; });
  const oldShared = context.loadShared();
  context.resetShared();
  context.planningRequest = async () => ({ professionals: [{ id: 'new', name: 'Nouveau profil' }] });
  await context.loadShared();
  resolveShared({ professionals: [{ id: 'old', name: 'Ancien profil' }] });
  await oldShared;
  assert.equal(elements.get('shared-directory-results').children[0].textContent, 'Nouveau profil');
});
