'use strict';

const { searchDatatourisme } = require('./datatourisme');
const { searchCollectivite } = require('./collectivites');
const { findCommunes } = require('./communes');
const { validDate, parsePeriods, formatPeriods, boundsDay, groupByDay, groupEventsByPeriod, dayLabel } = require('./periodes');
const { ADSENSE_SLOTS, createAdsenseManager } = require('./adsense');

const byId = id => document.getElementById(id);
const adsense = createAdsenseManager({ window, document, location });
const fetchPublic = (url, options) => fetch(url, { ...options, credentials: 'omit', referrerPolicy: 'no-referrer' });
function combinedSignal(signals) {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals);
  const combined = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      combined.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => combined.abort(signal.reason), { once: true, signal: combined.signal });
  }
  return combined.signal;
}
const searchFetch = controller => (url, options) => fetchPublic(url, {
  ...options,
  signal: combinedSignal([options.signal, controller.signal])
});
const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/gu, '')
  .toLocaleLowerCase('fr').replace(/[-\u2010-\u2015'\u2019]/gu, ' ').replace(/\s+/gu, ' ').trim();
const localDate = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
function weekendDates(date) {
  const saturday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  saturday.setDate(saturday.getDate() + (saturday.getDay() === 0 ? -1 : 6 - saturday.getDay()));
  const sunday = new Date(saturday.getFullYear(), saturday.getMonth(), saturday.getDate() + 1);
  return [localDate(saturday), localDate(sunday)];
}
const validPlace = value => value.length >= 2 && value.length <= 80 && /^[\p{L}\p{M}\p{N} '\u2019-]+$/u.test(value);
const departments = byId('commune-department');
let selectedCommune = null;
let nationalData = null;
let nationalQuery = null;
let nationalLoading = false;
let nationalPreview = false;
let nationalRevision = 0;
let nationalController = null;
let communeRevision = 0;
let communeLoading = false;
let communeController = null;
let collectivityQuery = null;
let collectivityLoading = false;
let collectivityRevision = 0;
let collectivityController = null;

function line(parent, value) {
  const element = document.createElement('p');
  element.textContent = value;
  parent.append(element);
  return element;
}

function dateHeading(parent, day) {
  const heading = document.createElement('h2');
  heading.className = 'date-heading';
  if (day) {
    const date = new Date(`${day}T00:00:00Z`);
    const badge = document.createElement('span');
    badge.className = 'date-badge';
    badge.setAttribute('aria-hidden', 'true');
    const month = document.createElement('span');
    month.textContent = new Intl.DateTimeFormat('fr-FR', { month: 'short', timeZone: 'UTC' }).format(date);
    const number = document.createElement('strong');
    number.textContent = String(date.getUTCDate());
    badge.append(month, number);
    heading.append(badge);
  }
  const label = document.createElement('span');
  label.className = 'date-label';
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const relative = day === localDate(today) ? 'Aujourd’hui · ' : day === localDate(tomorrow) ? 'Demain · ' : '';
  label.textContent = relative + dayLabel(day);
  heading.append(label);
  if (day && [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())) {
    const weekend = document.createElement('span');
    weekend.className = 'date-weekend';
    weekend.textContent = 'Week-end';
    heading.append(weekend);
  }
  parent.append(heading);
}

function dateGroup(parent, day) {
  const group = document.createElement('div');
  group.className = 'date-group';
  dateHeading(group, day);
  const items = document.createElement('div');
  items.className = 'date-group-items';
  group.append(items);
  parent.append(group);
  return items;
}

function resultCard(place, titleText) {
  const card = document.createElement('article');
  card.className = 'event';
  const details = document.createElement('details');
  details.className = 'event-details';
  const summary = document.createElement('summary');
  const title = document.createElement('h3');
  title.textContent = titleText;
  line(summary, place).className = 'event-place';
  const action = document.createElement('span');
  action.className = 'event-action';
  const show = document.createElement('span');
  show.className = 'event-action-show';
  show.textContent = 'Voir les détails';
  const hide = document.createElement('span');
  hide.className = 'event-action-hide';
  hide.textContent = 'Masquer les détails';
  action.append(show, hide);
  summary.append(title, action);
  details.append(summary);
  card.append(details);
  return { card, details };
}

function addToPersonalAgenda(card, title, city, day) {
  const allowed = ['https://generation-liaison.fr', 'https://generation-liaison.onrender.com'];
  const incoming = new URLSearchParams(location.search).get('application');
  const appOrigin = allowed.includes(location.origin) ? location.origin
    : allowed.includes(incoming) ? incoming : 'https://generation-liaison.fr';
  const destination = new URL('/app-mobile.html', appOrigin);
  destination.hash = new URLSearchParams({ sortie: '1', titre: title, commune: city, jour: day }).toString();
  const anchor = document.createElement('a');
  anchor.className = 'event-save';
  anchor.href = destination.href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.textContent = 'Ajouter à mon agenda';
  anchor.setAttribute('aria-label', `Ajouter ${title} à mon agenda (nouvelle fenêtre)`);
  card.append(anchor);
}

function showSearchStatus(element) {
  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  element.scrollIntoView({ behavior, block: 'start' });
}

function appendResult(parent, card, position) {
  parent.append(card);
  if (position % 10 !== 0) return;
  const ad = document.createElement('aside');
  ad.className = 'ad-slot result-ad';
  ad.setAttribute('aria-label', 'Publicité');
  const title = document.createElement('strong');
  title.textContent = 'Publicité · en préparation';
  const notice = document.createElement('p');
  notice.textContent = 'Emplacement réservé : aucune publicité ni suivi publicitaire n’est activé.';
  const placeholder = document.createElement('div');
  placeholder.className = 'ad-slot-placeholder';
  placeholder.append(title, notice);
  ad.append(placeholder);
  parent.append(ad);
  adsense.mount(ad, ADSENSE_SLOTS.results);
}

function link(parent, url, label) {
  const element = document.createElement('a');
  element.href = url;
  element.target = '_blank';
  element.rel = 'noopener noreferrer';
  element.textContent = label;
  element.setAttribute('aria-label', `${label} — consulter la source (nouvelle fenêtre)`);
  parent.append(element);
}

function setPages(prefix, data) {
  byId(`${prefix}-pages`).hidden = data.total <= 25;
  byId(`${prefix}-previous`).disabled = data.page <= 1;
  byId(`${prefix}-next`).disabled = data.page >= 100 || data.page * 25 >= data.total;
}

function renderNational() {
  if (!nationalData || !nationalQuery) return;
  const results = byId('national-results');
  results.replaceChildren();
  const startInput = byId('date-start');
  const endInput = byId('date-end');
  const start = startInput.value;
  const end = endInput.value;
  if (!startInput.validity.valid || !endInput.validity.valid ||
      (start && !validDate(start)) || (end && !validDate(end)) || (start && end && start > end)) {
    byId('national-pages').hidden = true;
    byId('national-status').textContent = 'Vérifiez les dates : le début doit précéder ou égaler la fin.';
    return;
  }
  const today = localDate(new Date());
  if (end && end < today) {
    byId('national-pages').hidden = true;
    byId('national-status').textContent = 'La date de fin est passée. Choisissez une date à partir d’aujourd’hui.';
    return;
  }
  const earliest = !start || today > start ? today : start;
  let unknown = 0;
  const visible = nationalData.results.filter(item => {
    const periods = parsePeriods(item.periodes);
    const matches = (!earliest || !end || earliest <= end) && periods.ranges.some(([from, to]) =>
      (!earliest || to >= earliest) && (!end || from <= end));
    if (!matches && periods.unknown) unknown++;
    return matches;
  });
  if (nationalQuery.national) {
    byId('national-status').textContent = '';
    if (nationalData.ignored) byId('national-status').textContent += ` ${nationalData.ignored} résultat(s) incomplet(s) non affiché(s).`;
  } else if (nationalQuery.radius) {
    byId('national-status').textContent =
      (unknown ? `${unknown} résultat(s) aux dates non interprétables masqué(s). ` : '') +
      (nationalData.ignored ? `${nationalData.ignored} résultat(s) incomplet(s) non affiché(s). ` : '') +
      (nationalData.nonMatching ? `${nationalData.nonMatching} résultat(s) sans correspondance non affiché(s). ` : '') +
      (nationalData.total > 2500 ? 'Les 2 500 premières correspondances sont accessibles.' : '');
  } else {
    byId('national-status').textContent = `Page ${nationalData.page} · ${visible.length} résultat(s) affiché(s) sur ${nationalData.total} correspondance(s) selon DATAtourisme.` +
      (nationalQuery.postal ? ` Le total concerne le code postal ${nationalQuery.postal} ; seul « ${nationalQuery.commune} » est retenu sur cette page.` : '');
    byId('national-status').textContent +=
      ' Le filtre de dates ne concerne que cette page.' +
      ' Une annonce peut apparaître à plusieurs dates ; les périodes sans jour précis restent séparées.' +
      (unknown ? ` ${unknown} résultat(s) aux dates non interprétables masqué(s).` : '') +
      (nationalData.ignored ? ` ${nationalData.ignored} résultat(s) incomplet(s) non affiché(s).` : '') +
      (nationalData.nonMatching ? ` ${nationalData.nonMatching} résultat(s) sans correspondance non affiché(s).` : '') +
      (nationalData.total > 2500 ? ' Les 2 500 premières correspondances sont accessibles.' : '');
  }
  if (!visible.length) {
    const suggestions = [];
    if (start || end) suggestions.push('modifiez ou effacez les dates');
    if (nationalData.total > 25 && (nationalData.page > 1 ||
        (nationalData.page < 100 && nationalData.page * 25 < nationalData.total))) {
      suggestions.push('consultez les autres pages');
    }
    suggestions.push(nationalQuery.national ? 'recherchez une commune ou un code postal'
      : 'essayez une autre commune, un autre type ou une autre distance');
    byId('national-status').textContent += ` Aucun événement affiché sur cette page : ${suggestions.join(' ; ')}.`;
  }
  let position = 0;
  for (const [day, entries] of groupEventsByPeriod(visible, earliest, end, true)) {
    if (nationalQuery.radius) entries.sort((a, b) => a.item.distanceKm - b.item.distanceKm);
    const items = dateGroup(results, day);
    for (const { item } of entries) {
      const { card, details } = resultCard([item.codePostal, item.commune].filter(Boolean).join(' '), item.titre);
      if (nationalQuery.radius && Number.isFinite(item.distanceKm)) {
        line(details, `À environ ${item.distanceKm.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} km de ${nationalQuery.commune} (à vol d’oiseau).`);
      }
      line(details, item.lieu ? `Lieu indiqué : ${item.lieu}` : 'Lieu précis à confirmer auprès de la source.');
      const currentPeriods = parsePeriods(item.periodes).ranges.filter(([, to]) => to >= today)
        .map(([from, to]) => `${from}<->${to}`).join('|');
      line(details, `Périodes indiquées : ${formatPeriods(currentPeriods)}`);
      if (item.description) line(details, item.description);
      line(details, `${item.auteur} via DATAtourisme · Mise à jour : ${item.miseAJour} · Licence Ouverte 2.0`).className = 'event-attribution';
      addToPersonalAgenda(card, item.titre, item.commune, day);
      appendResult(items, card, ++position);
    }
  }
  setPages('national', nationalData);
}

async function searchNational(query) {
  if (nationalLoading) return;
  const revision = nationalRevision;
  const controller = new AbortController();
  nationalController = controller;
  nationalLoading = true;
  nationalPreview = Boolean(query.national);
  byId('national-submit').disabled = !nationalPreview;
  byId('national-pages').hidden = true;
  byId('national-results').replaceChildren();
  byId('national-status').textContent = 'Recherche sur DATAtourisme…';
  nationalData = null;
  nationalQuery = null;
  try {
    const data = await searchDatatourisme(query.commune, { ...query, fetchImpl: searchFetch(controller) });
    if (revision !== nationalRevision) return;
    nationalData = data;
    nationalQuery = query;
    renderNational();
    if (!query.national && (selectedCommune || (!communeLoading && !byId('commune-results').children.length))) showSearchStatus(byId('national-status'));
  } catch (error) {
    if (revision === nationalRevision) {
      console.error('Recherche DATATourisme impossible.', error);
      byId('national-status').textContent = 'La source est indisponible ou inaccessible depuis ce navigateur. Réessayez plus tard.';
      if (!query.national && (selectedCommune || (!communeLoading && !byId('commune-results').children.length))) showSearchStatus(byId('national-status'));
    }
  } finally {
    if (revision === nationalRevision) {
      nationalController = null;
      nationalLoading = false;
      nationalPreview = false;
      byId('national-submit').disabled = false;
    }
  }
}

function invalidateNational() {
  if (!nationalLoading && !nationalQuery) return;
  nationalRevision++;
  if (nationalController) nationalController.abort();
  nationalController = null;
  nationalLoading = false;
  nationalPreview = false;
  byId('national-submit').disabled = false;
  nationalData = null;
  nationalQuery = null;
  byId('national-results').replaceChildren();
  byId('national-pages').hidden = true;
  byId('national-status').textContent = 'Les critères ont changé. Lancez une nouvelle recherche.';
}

byId('national-city').addEventListener('input', () => {
  invalidateNational();
  selectedCommune = null;
  byId('commune-selected').textContent = '';
  byId('commune-agenda-links').hidden = true;
});
byId('national-type').addEventListener('change', invalidateNational);
byId('national-radius').addEventListener('change', invalidateNational);
function searchSelectedNational() {
  const commune = byId('national-city').value.trim();
  const radius = Number(byId('national-radius').value);
  if (radius && (!selectedCommune || selectedCommune.nom !== commune ||
      !Number.isFinite(selectedCommune.latitude) || !Number.isFinite(selectedCommune.longitude))) {
    byId('national-status').textContent = 'Pour utiliser un rayon, choisissez une commune disposant de coordonnées.';
    byId('national-city').focus();
    return;
  }
  searchNational({ commune, type: byId('national-type').value, page: 1,
    ...(radius ? { latitude: selectedCommune.latitude, longitude: selectedCommune.longitude, radius }
      : { postal: selectedCommune && selectedCommune.nom === commune ? selectedCommune.postal : '' }) });
}
byId('national-form').addEventListener('submit', event => {
  event.preventDefault();
  if (nationalPreview) invalidateNational();
  const commune = byId('national-city').value.trim();
  if (!validPlace(commune)) {
    byId('national-status').textContent = 'Indiquez un nom de commune ou un code postal valide.';
    return;
  }
  if (selectedCommune && selectedCommune.nom === commune) {
    searchSelectedNational();
    return;
  }
  const needsChoice = Boolean(Number(byId('national-radius').value) || departments.value);
  findNationalCommunes(needsChoice);
  if (!needsChoice) {
    searchSelectedNational();
  } else {
    invalidateNational();
    byId('national-status').textContent = 'Choisissez une commune dans les propositions pour afficher ses événements.';
  }
});
for (const id of ['date-start', 'date-end']) byId(id).addEventListener('input', renderNational);
byId('national-today').addEventListener('click', () => {
  byId('date-start').value = byId('date-end').value = localDate(new Date());
  renderNational();
});
byId('national-weekend').addEventListener('click', () => {
  [byId('date-start').value, byId('date-end').value] = weekendDates(new Date());
  renderNational();
});
byId('national-dates-clear').addEventListener('click', () => {
  byId('date-start').value = '';
  byId('date-end').value = '';
  renderNational();
});
byId('national-previous').addEventListener('click', () => searchNational({ ...nationalQuery, page: nationalQuery.page - 1 }));
byId('national-next').addEventListener('click', () => searchNational({ ...nationalQuery, page: nationalQuery.page + 1 }));

searchNational({ commune: '', type: 'tous', page: 1, national: true });

function invalidateCommunes() {
  const status = byId('commune-status');
  const changedMessage = 'Les critères ont changé. Lancez une nouvelle recherche.';
  const showChanged = communeLoading || status.textContent === changedMessage;
  communeRevision++;
  if (communeController) communeController.abort();
  communeController = null;
  communeLoading = false;
  byId('commune-results').replaceChildren();
  status.textContent = showChanged ? changedMessage : '';
}
byId('national-city').addEventListener('input', invalidateCommunes);
departments.addEventListener('change', () => {
  selectedCommune = null;
  byId('commune-selected').textContent = '';
  byId('commune-agenda-links').hidden = true;
  invalidateNational();
  invalidateCommunes();
});
async function findNationalCommunes(needsChoice) {
  if (communeLoading) return;
  const query = byId('national-city').value.trim();
  if (!validPlace(query)) {
    byId('commune-status').textContent = 'Indiquez un nom de commune ou un code postal valide.';
    return;
  }
  const revision = communeRevision;
  const radius = byId('national-radius').value;
  const type = byId('national-type').value;
  const reportChoiceProblem = message => {
    if (revision === communeRevision && needsChoice && !selectedCommune &&
        radius === byId('national-radius').value && type === byId('national-type').value) {
      byId('national-status').textContent = message;
    }
  };
  const controller = new AbortController();
  communeController = controller;
  communeLoading = true;
  byId('commune-results').replaceChildren();
  byId('commune-status').textContent = 'Recherche des communes…';
  try {
    const data = await findCommunes(query, searchFetch(controller), departments.value);
    if (revision !== communeRevision) return;
    byId('commune-status').textContent = data.communes.length
      ? (data.ignored ? `${data.ignored} résultat(s) incomplet(s) non affiché(s).` : '')
      : `Aucune commune proposée. Vérifiez le nom ou le code postal.${data.ignored ? ` ${data.ignored} résultat(s) incomplet(s) non affiché(s).` : ''}`;
    if (!data.communes.length) reportChoiceProblem('Aucune commune utilisable. Vérifiez le nom ou le code postal.');
    const only = data.communes.length === 1 && !data.ignored ? data.communes[0] : null;
    const postals = only ? [...new Set(only.codesPostaux)] : [];
    const exactPostal = /^\d{5}$/u.test(query) && postals.includes(query) ? query
      : only && normalize(query) === normalize(only.nom) && postals.length === 1 ? postals[0] : '';
    let automaticChoice = null;
    for (const commune of data.communes) {
      for (const postal of new Set(commune.codesPostaux)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary';
        button.textContent = `${commune.nom} (${postal}, ${commune.departement})`;
        button.addEventListener('click', () => {
          invalidateNational();
          const department = [...departments.options].find(option => option.value &&
            (commune.codeDepartement ? option.value === commune.codeDepartement :
              normalize(option.textContent.replace(/^[^—]+—\s*/u, '')) === normalize(commune.departement)));
          selectedCommune = { nom: commune.nom, postal, departement: department ? department.value : '',
            latitude: commune.latitude, longitude: commune.longitude };
          byId('national-city').value = commune.nom;
          byId('commune-selected').textContent = `${commune.nom} (${postal}, ${commune.departement}) sélectionné.` +
            (department ? '' : ' Département non reconnu : recherchez les liens par nom de territoire.');
          byId('commune-agenda-links').hidden = !department;
          searchSelectedNational();
        });
        byId('commune-results').append(button);
        if (commune === only && postal === exactPostal) automaticChoice = button;
      }
    }
    if (needsChoice && radius === byId('national-radius').value && type === byId('national-type').value) {
      if (automaticChoice && (!Number(radius) || (Number.isFinite(only.latitude) && Number.isFinite(only.longitude)))) {
        automaticChoice.click();
      } else {
        if (automaticChoice && Number(radius)) {
          reportChoiceProblem('Coordonnées indisponibles pour cette commune. Choisissez une autre commune ou « Commune uniquement ».');
        }
        if (document.activeElement === byId('national-submit')) byId('commune-results').querySelector('button')?.focus();
      }
    }
  } catch (error) {
    if (revision === communeRevision) {
      console.error('Recherche de commune impossible.', error);
      byId('commune-status').textContent = 'Le répertoire des communes est indisponible. Sans département ni rayon, une recherche directe des événements reste possible.';
      reportChoiceProblem('Répertoire des communes indisponible. Réessayez ou recherchez sans rayon ni département.');
    }
  } finally {
    if (revision === communeRevision) {
      communeController = null;
      communeLoading = false;
    }
  }
}

const licenses = {
  nantes: 'Licence Ouverte 2.0', paris: 'ODbL', bordeaux: 'Licence Ouverte',
  orleans: 'Licence Ouverte 2.0', clermont: 'Licence Ouverte 2.0', occitanie: 'Licence Ouverte 2.0',
  frontonnais: 'Licence Ouverte 2.0', auterivain: 'Licence Ouverte 2.0',
  hautegaronne: 'Licence Ouverte 2.0', paysdelaloire: 'Licence Ouverte 2.0'
};
async function searchLocal(query) {
  if (collectivityLoading) return;
  const revision = collectivityRevision;
  const controller = new AbortController();
  collectivityController = controller;
  collectivityLoading = true;
  byId('collectivite-form').querySelector('button').disabled = true;
  byId('collectivite-pages').hidden = true;
  byId('collectivite-results').replaceChildren();
  byId('collectivite-status').textContent = 'Recherche auprès de la collectivité…';
  collectivityQuery = null;
  try {
    const data = await searchCollectivite(query.source, query.commune, { ...query, upcoming: true, fetchImpl: searchFetch(controller) });
    if (revision !== collectivityRevision) return;
    collectivityQuery = query;
    const today = localDate(new Date());
    const visible = data.results.filter(item => validDate(item.fin.slice(0, 10)) && item.fin.slice(0, 10) >= today);
    const hidden = data.results.length - visible.length;
    byId('collectivite-status').textContent = `Page ${data.page} · ${visible.length} résultat(s) affiché(s) sur ${data.total} correspondance(s).` +
      (hidden ? ` ${hidden} résultat(s) passé(s) ou aux dates non interprétables masqué(s).` : '') +
      (data.ignored ? ` ${data.ignored} résultat(s) incomplet(s) non affiché(s).` : '') +
      (data.total > 2500 ? ' Les 2 500 premières correspondances sont accessibles.' : '');
    let position = 0;
    for (const [day, items] of groupByDay(visible, item => boundsDay(item.debut, item.fin))) {
      const group = dateGroup(byId('collectivite-results'), day);
      for (const item of items) {
        const { card, details } = resultCard(item.commune, item.titre);
        line(details, item.lieu ? `Lieu indiqué : ${item.lieu}` : 'Lieu précis à confirmer auprès de la source.');
        line(details, `Bornes indiquées : ${item.debut} — ${item.fin}`);
        line(details, `${item.auteur} · Mise à jour${item.miseAJourDuJeu ? ' du jeu' : ''} : ${item.miseAJour} · ${licenses[query.source]}`).className = 'event-attribution';
        const source = line(details, '');
        link(source, item.lien, 'Consulter la source');
        addToPersonalAgenda(card, item.titre, item.commune, day);
        appendResult(group, card, ++position);
      }
    }
    setPages('collectivite', data);
    showSearchStatus(byId('collectivite-status'));
  } catch (error) {
    if (revision === collectivityRevision) {
      console.error('Recherche de collectivité impossible.', error);
      byId('collectivite-status').textContent = 'La source est indisponible ou inaccessible depuis ce navigateur. Réessayez plus tard.';
      showSearchStatus(byId('collectivite-status'));
    }
  } finally {
    if (revision === collectivityRevision) {
      collectivityController = null;
      collectivityLoading = false;
      byId('collectivite-form').querySelector('button').disabled = false;
    }
  }
}
function invalidateCollectivity() {
  if (!collectivityLoading && !collectivityQuery) return;
  collectivityRevision++;
  if (collectivityController) collectivityController.abort();
  collectivityController = null;
  collectivityLoading = false;
  byId('collectivite-form').querySelector('button').disabled = false;
  collectivityQuery = null;
  byId('collectivite-results').replaceChildren();
  byId('collectivite-pages').hidden = true;
  byId('collectivite-status').textContent = 'Les critères ont changé. Lancez une nouvelle recherche.';
}
byId('collectivite-city').addEventListener('input', invalidateCollectivity);
for (const id of ['collectivite-source', 'collectivite-type']) {
  byId(id).addEventListener('change', invalidateCollectivity);
}
byId('collectivite-form').addEventListener('submit', event => {
  event.preventDefault();
  const commune = byId('collectivite-city').value.trim();
  if (!validPlace(commune)) {
    byId('collectivite-status').textContent = 'Indiquez un nom de commune valide.';
    return;
  }
  searchLocal({ source: byId('collectivite-source').value, commune,
    type: byId('collectivite-type').value, page: 1 });
});
byId('collectivite-previous').addEventListener('click', () => searchLocal({ ...collectivityQuery, page: collectivityQuery.page - 1 }));
byId('collectivite-next').addEventListener('click', () => searchLocal({ ...collectivityQuery, page: collectivityQuery.page + 1 }));

const groups = [...document.querySelectorAll('.agenda-links-group')];
for (const group of groups) {
  const name = group.querySelector('h3').textContent;
  byId('links-group').add(new Option(name, name));
}
function filterLinks() {
  const query = normalize(byId('links-query').value);
  const department = [...departments.options].find(option => option.value && normalize(option.value) === query);
  const departmentName = department ? department.textContent.replace(/^[^—]+—\s*/u, '') : '';
  const search = department ? normalize(departmentName) : query;
  const selected = groups.find(group => normalize(group.querySelector('h3').textContent) === search);
  byId('links-group').value = selected ? selected.querySelector('h3').textContent : '';
  let count = 0;
  for (const group of groups) {
    let groupCount = 0;
    const matchesGroup = search && normalize(group.querySelector('h3').textContent) === search;
    for (const item of group.querySelectorAll('li')) {
      const territory = normalize(item.querySelector('a').textContent.split(':')[0]);
      const matchesDepartment = department && (territory === search || (item.dataset.departments || '').split(' ').includes(department.value));
      item.hidden = department ? !matchesGroup && !matchesDepartment :
        selected ? !matchesGroup : !normalize(item.textContent).includes(search);
      if (!item.hidden) groupCount++;
    }
    group.hidden = groupCount === 0;
    count += groupCount;
  }
  byId('links-status').textContent = !query ? `${count} liens affichés.` :
    `${department ? `Département : ${departmentName}. ` : ''}${count ? `${count} lien(s) correspondant(s).` : 'Aucun lien correspondant. Essayez un territoire plus large.'}`;
}
let previousLinksQuery = null;
function forgetPreviousLinksQuery() {
  previousLinksQuery = null;
  byId('links-restore').hidden = true;
}
byId('commune-agenda-links').addEventListener('click', () => {
  if (!selectedCommune || !selectedCommune.departement) return;
  const query = byId('links-query');
  if (normalize(query.value) && normalize(query.value) !== normalize(selectedCommune.departement) &&
      !window.confirm('Remplacer le filtre des liens en cours par le département de cette commune ?')) return;
  if (normalize(query.value) !== normalize(selectedCommune.departement)) {
    previousLinksQuery = query.value;
    byId('links-restore').hidden = false;
  }
  query.value = selectedCommune.departement;
  filterLinks();
  byId('agenda-links-panel').open = true;
  query.focus();
});
byId('links-restore').addEventListener('click', () => {
  if (previousLinksQuery === null) return;
  byId('links-query').value = previousLinksQuery;
  forgetPreviousLinksQuery();
  filterLinks();
  byId('links-query').focus();
});
byId('links-query').addEventListener('input', () => { forgetPreviousLinksQuery(); filterLinks(); });
byId('links-group').addEventListener('change', () => {
  forgetPreviousLinksQuery();
  byId('links-query').value = byId('links-group').value;
  filterLinks();
});
byId('links-clear').addEventListener('click', () => {
  forgetPreviousLinksQuery();
  byId('links-query').value = '';
  filterLinks();
});

document.querySelector('a[href="#proposer-evenement"]').addEventListener('click', () => {
  byId('proposal-panel').open = true;
});
byId('event-proposal').addEventListener('input', () => {
  byId('proposal-send').hidden = true;
  byId('proposal-status').textContent = '';
});
byId('event-proposal').addEventListener('submit', event => {
  event.preventDefault();
  const fields = ['proposal-title', 'proposal-city', 'proposal-date', 'proposal-place'];
  const values = fields.map(id => byId(id).value.trim());
  const missing = values.findIndex(value => !value);
  if (missing !== -1) {
    byId('proposal-status').textContent = 'Complétez les champs obligatoires.';
    byId(fields[missing]).focus();
    return;
  }
  const [title, city, date, place] = values;
  if (!validDate(date)) {
    byId('proposal-status').textContent = 'Indiquez une date valide.';
    byId('proposal-date').focus();
    return;
  }
  const description = byId('proposal-description').value.trim();
  const body = [`Événement : ${title}`, `Commune : ${city}`, `Date : ${date}`, `Lieu : ${place}`,
    ...(description ? [`Précisions : ${description}`] : [])].join('\r\n');
  byId('proposal-email').href = `mailto:mail@generation-liaison.fr?subject=${encodeURIComponent('Proposition d’événement')}&body=${encodeURIComponent(body)}`;
  byId('proposal-send').hidden = false;
  byId('proposal-status').textContent = 'E-mail prêt à être ouvert.';
  byId('proposal-email').focus();
});

for (const [id, slotId] of [
  ['publicite-apres-recherche', ADSENSE_SLOTS.afterSearch],
  ['publicite-entre-agendas', ADSENSE_SLOTS.betweenAgendas],
  ['publicite-apres-agendas', ADSENSE_SLOTS.afterAgendas]
]) {
  adsense.mount(byId(id), slotId);
}
