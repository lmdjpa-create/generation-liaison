'use strict';

const form = document.getElementById('search');
const city = document.getElementById('commune');
const category = document.getElementById('categorie');
const localDateStart = document.getElementById('local-date-start');
const localDateEnd = document.getElementById('local-date-end');
const localUpcoming = document.getElementById('local-upcoming');
const status = document.getElementById('status');
const results = document.getElementById('results');
const addForm = document.getElementById('add-event');
const saveButton = document.getElementById('save-event');
const saveStatus = document.getElementById('save-status');
const cancelEdit = document.getElementById('cancel-edit');
const preparedSource = document.getElementById('prepared-source');
const reloadButton = document.getElementById('reload');
const sourceForm = document.getElementById('source-search');
const sourceCity = document.getElementById('source-commune');
const sourceType = document.getElementById('source-type');
const sourceRadius = document.getElementById('source-radius');
const sourceButton = document.getElementById('source-submit');
const sourceStatus = document.getElementById('source-status');
const sourceResults = document.getElementById('source-results');
const sourceUpcoming = document.getElementById('source-upcoming');
const sourceDateStart = document.getElementById('source-date-start');
const sourceDateEnd = document.getElementById('source-date-end');
const sourcePages = document.getElementById('source-pages');
const sourcePrevious = document.getElementById('source-previous');
const sourceNext = document.getElementById('source-next');
const communeFinderQuery = sourceCity;
const communeFinderDepartment = document.getElementById('commune-finder-department');
const communeFinderStatus = document.getElementById('commune-finder-status');
const communeFinderResults = document.getElementById('commune-finder-results');
const communeSelected = document.getElementById('commune-selected');
const communeAgendaLinks = document.getElementById('commune-agenda-links');
const communeAgendaLinksHelp = document.getElementById('commune-agenda-links-help');
const agendaLinksFilter = document.getElementById('agenda-links-filter');
const agendaLinksQuery = document.getElementById('agenda-links-query');
const agendaLinksGroup = document.getElementById('agenda-links-group');
const agendaLinksGroupChoice = document.getElementById('agenda-links-group-choice');
const agendaLinksStatus = document.getElementById('agenda-links-status');
const agendaLinksRestore = document.getElementById('agenda-links-restore');
const agendaLinksGroups = [...document.querySelectorAll('.agenda-links-group')];
const labels = { rencontre: 'Rencontre associative', atelier: 'Atelier ou activité', brocante: 'Brocante ou vide-grenier' };
const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr').trim();
const normalizeAgendaLink = value => normalize(value).replace(/[-\u2010-\u2015'\u2019]/g, ' ').replace(/\s+/g, ' ').trim();
const localDate = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
function weekendDates(date) {
  const saturday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  saturday.setDate(saturday.getDate() + (saturday.getDay() === 0 ? -1 : 6 - saturday.getDay()));
  const sunday = new Date(saturday.getFullYear(), saturday.getMonth(), saturday.getDate() + 1);
  return [localDate(saturday), localDate(sunday)];
}
let events = [];
let loading = false;
let loaded = false;
let version = null;
let saving = false;
let editing = null;
let formSource = null;
let sourceQuery = null;
let sourceLoading = false;
let sourceData = null;
let sourceRevision = 0;
let sourceController = null;
let selectedCommune = null;
let communeRevision = 0;
let communeController = null;
let previousAgendaLinksQuery = null;

function updateSaveButton() {
  saveButton.disabled = !loaded || loading || saving || !version;
  reloadButton.disabled = loading || saving;
}

function dateHeading(parent, day) {
  const heading = document.createElement('h2');
  heading.className = 'date-heading';
  heading.textContent = agendaPeriods.dayLabel(day);
  parent.append(heading);
}

function showSearchStatus(element) {
  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  element.scrollIntoView({ behavior, block: 'start' });
}

function sourceTitle(title, label, url) {
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = label;
  link.setAttribute('aria-label', `${label} — consulter la source (nouvelle fenêtre)`);
  title.append(link);
}

function render() {
  results.replaceChildren();
  if (!loaded || loading) return;
  const start = localDateStart.value;
  const end = localDateEnd.value;
  if (!localDateStart.validity.valid || !localDateEnd.validity.valid ||
      (start && !agendaPeriods.validDate(start)) || (end && !agendaPeriods.validDate(end)) ||
      (start && end && start > end)) {
    status.textContent = 'Vérifiez les dates : la date de début doit précéder ou égaler la date de fin.';
    return;
  }
  const today = localDate(new Date());
  const query = normalize(city.value);
  const matches = events.filter(event => normalize(event.commune).includes(query) &&
    (!category.value || category.value === event.categorie) &&
    (!start || event.date >= start) && (!end || event.date <= end) &&
    (!localUpcoming.checked || event.date >= today));
  status.textContent = matches.length
    ? `${matches.length} événement${matches.length > 1 ? 's' : ''}`
    : events.length ? 'Aucun événement ne correspond à ces filtres.' : 'Aucun événement dans le fichier local.';
  for (const [day, items] of agendaPeriods.groupByDay(matches, event => event.date)) {
    dateHeading(results, day);
    for (const event of items) {
      const card = document.createElement('article');
      card.className = 'event';
      const cityLine = document.createElement('p');
      cityLine.className = 'event-place';
      cityLine.textContent = event.commune;
      const title = document.createElement('h3');
      if (event.source) sourceTitle(title, event.titre, event.source.url);
      else title.textContent = event.titre;
      const details = document.createElement('p');
      const [year, month, day] = event.date.split('-');
      details.textContent = `${labels[event.categorie]} · ${day}/${month}/${year}`;
      const location = document.createElement('p');
      location.textContent = event.lieu;
      const description = document.createElement('p');
      description.textContent = event.description;
      const actions = document.createElement('div');
      actions.className = 'actions';
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'secondary';
      edit.textContent = 'Modifier';
      edit.setAttribute('aria-label', `Modifier ${event.titre}`);
      edit.disabled = saving || !!editing;
      edit.addEventListener('click', () => {
        if (saving || editing || !version) return;
        if (hasFormDraft() && !window.confirm('Remplacer la saisie en cours par cet événement ?')) return;
        editing = { index: events.indexOf(event), version };
        for (const key of ['titre', 'commune', 'categorie', 'date', 'lieu', 'description']) addForm.elements.namedItem(key).value = event[key];
        formSource = event.source || null;
        showPreparedSource();
        saveButton.textContent = 'Enregistrer la modification';
        cancelEdit.hidden = false;
        cancelEdit.textContent = 'Annuler la modification';
        saveStatus.textContent = 'Modification locale en cours. Rien n’est publié sur Internet.';
        render();
        addForm.elements.namedItem('titre').focus();
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'secondary';
      remove.textContent = 'Supprimer';
      remove.setAttribute('aria-label', `Supprimer ${event.titre}`);
      remove.disabled = saving || !!editing;
      remove.addEventListener('click', async () => {
        if (saving || editing || !version || !window.confirm(`Supprimer « ${event.titre} » de cet ordinateur ?`)) return;
        if (await writeEvent('DELETE', events.indexOf(event), null, version)) {
          saveStatus.textContent = 'Événement supprimé de cet ordinateur.';
        }
      });
      actions.append(edit, remove);
      card.append(cityLine, title, details, location, description);
      if (event.source) {
        const attribution = document.createElement('p');
        attribution.className = 'event-attribution';
        attribution.textContent = `Informations adaptées de ${event.source.auteur} via DATAtourisme · Mise à jour : ${event.source.miseAJour} · Licence Ouverte 2.0`;
        card.append(attribution);
      }
      card.append(actions);
      results.append(card);
    }
  }
}

function filterAgendaLinks() {
  const query = normalizeAgendaLink(agendaLinksQuery.value);
  const department = [...communeFinderDepartment.options].find(option => option.value && normalizeAgendaLink(option.value) === query);
  const search = department ? normalizeAgendaLink(department.textContent.replace(/^[^—]+—\s*/u, '')) : query;
  const selectedGroup = agendaLinksGroups.find(group => normalizeAgendaLink(group.querySelector('h3').textContent) === search);
  agendaLinksGroup.value = selectedGroup ? selectedGroup.querySelector('h3').textContent : '';
  let count = 0;
  for (const group of agendaLinksGroups) {
    let groupCount = 0;
    const matchesGroup = search && normalizeAgendaLink(group.querySelector('h3').textContent) === search;
    for (const item of group.querySelectorAll('li')) {
      const linkTerritory = normalizeAgendaLink(item.querySelector('a').textContent.split(':')[0]);
      const matchesDepartment = department && (linkTerritory === search || (item.dataset.departments || '').split(' ').includes(department.value));
      item.hidden = department ? !matchesGroup && !matchesDepartment :
        selectedGroup ? !matchesGroup : !normalizeAgendaLink(item.textContent).includes(search);
      if (!item.hidden) groupCount++;
    }
    group.hidden = groupCount === 0;
    count += groupCount;
  }
  const prefix = department ? `Département : ${department.textContent.replace(/^[^—]+—\s*/u, '')}. ` : '';
  agendaLinksStatus.textContent = !query ? `${count} liens affichés.` : prefix + (count
    ? `${count} lien${count > 1 ? 's' : ''} correspondant${count > 1 ? 's' : ''}.`
    : 'Aucun lien ne correspond à cette recherche. Essayez un territoire plus large.');
}

async function load() {
  if (loading || saving) return;
  loading = true;
  loaded = false;
  version = null;
  updateSaveButton();
  results.replaceChildren();
  status.textContent = 'Chargement des événements…';
  try {
    const response = await fetch('/api/evenements', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const newVersion = response.headers.get('etag');
    if (!newVersion) throw new Error('Version de la liste absente.');
    events = await response.json();
    version = newVersion;
    loaded = true;
  } catch (error) {
    console.error('Impossible de charger les événements.', error);
    status.textContent = 'Impossible de charger les événements. Vérifiez le fichier local, puis réessayez.';
  } finally {
    loading = false;
    updateSaveButton();
  }
  render();
}

form.addEventListener('submit', event => { event.preventDefault(); render(); });
for (const group of agendaLinksGroups) {
  const title = group.querySelector('h3').textContent;
  agendaLinksGroup.add(new Option(title, title));
}
agendaLinksGroupChoice.hidden = false;
agendaLinksFilter.addEventListener('submit', event => event.preventDefault());
agendaLinksFilter.addEventListener('reset', event => {
  event.preventDefault();
  agendaLinksQuery.value = '';
  previousAgendaLinksQuery = null;
  agendaLinksRestore.hidden = true;
  filterAgendaLinks();
});
agendaLinksQuery.addEventListener('input', () => {
  previousAgendaLinksQuery = null;
  agendaLinksRestore.hidden = true;
  filterAgendaLinks();
});
agendaLinksGroup.addEventListener('change', () => {
  agendaLinksQuery.value = agendaLinksGroup.value;
  previousAgendaLinksQuery = null;
  agendaLinksRestore.hidden = true;
  filterAgendaLinks();
});
agendaLinksRestore.addEventListener('click', () => {
  if (previousAgendaLinksQuery === null) return;
  agendaLinksQuery.value = previousAgendaLinksQuery;
  previousAgendaLinksQuery = null;
  agendaLinksRestore.hidden = true;
  filterAgendaLinks();
  agendaLinksQuery.focus();
});
form.addEventListener('reset', event => {
  event.preventDefault();
  city.value = category.value = localDateStart.value = localDateEnd.value = '';
  localUpcoming.checked = false;
  render();
});
reloadButton.addEventListener('click', load);
function invalidateSource() {
  if (!sourceLoading && !sourceQuery) return;
  sourceRevision++;
  if (sourceController) sourceController.abort();
  sourceController = null;
  sourceLoading = false;
  sourceButton.disabled = false;
  sourceQuery = null;
  sourceData = null;
  sourceResults.replaceChildren();
  sourcePages.hidden = true;
  sourceStatus.textContent = 'Les critères ont changé. Lancez une nouvelle recherche.';
}
sourceCity.addEventListener('input', () => {
  invalidateSource();
  selectedCommune = null;
  communeSelected.textContent = '';
  communeAgendaLinks.hidden = true;
  communeAgendaLinksHelp.hidden = true;
});
sourceType.addEventListener('change', invalidateSource);
sourceRadius.addEventListener('change', invalidateSource);
communeAgendaLinks.addEventListener('click', () => {
  if (!selectedCommune || !selectedCommune.departement) return;
  const currentQuery = normalizeAgendaLink(agendaLinksQuery.value);
  if (currentQuery && currentQuery !== normalizeAgendaLink(selectedCommune.departement) &&
      !window.confirm('Remplacer le filtre des liens en cours par le département de cette commune ?')) return;
  if (currentQuery !== normalizeAgendaLink(selectedCommune.departement)) {
    previousAgendaLinksQuery = agendaLinksQuery.value;
    agendaLinksRestore.hidden = false;
  }
  agendaLinksQuery.value = selectedCommune.departement;
  filterAgendaLinks();
  document.getElementById('agenda-links-panel').open = true;
  agendaLinksQuery.focus();
});
function invalidateCommuneSearch() {
  communeRevision++;
  if (communeController) communeController.abort();
  communeController = null;
  communeFinderResults.replaceChildren();
  communeFinderStatus.textContent = '';
}
communeFinderQuery.addEventListener('input', invalidateCommuneSearch);
communeFinderDepartment.addEventListener('change', () => {
  invalidateCommuneSearch();
  invalidateSource();
  selectedCommune = null;
  communeSelected.textContent = '';
  communeAgendaLinks.hidden = true;
  communeAgendaLinksHelp.hidden = true;
});
async function findSourceCommunes(needsChoice) {
  invalidateCommuneSearch();
  const query = communeFinderQuery.value.trim();
  const department = communeFinderDepartment.value.trim().toUpperCase();
  if (query.length < 2 || !/^[\p{L}\p{M}\p{N} '\u2019-]+$/u.test(query)) {
    communeFinderStatus.textContent = 'Indiquez un nom de commune ou un code postal valide.';
    return;
  }
  if (department && !/^(?:0[1-9]|[1-9][0-9]|2[AB]|97[0-9])$/u.test(department)) {
    communeFinderStatus.textContent = 'Indiquez un numéro de département au bon format, par exemple 01, 2A ou 971.';
    communeFinderDepartment.focus();
    return;
  }
  const revision = communeRevision;
  const radius = sourceRadius.value;
  const type = sourceType.value;
  const reportChoiceProblem = message => {
    if (revision === communeRevision && needsChoice && !selectedCommune &&
        radius === sourceRadius.value && type === sourceType.value) {
      sourceStatus.textContent = message;
    }
  };
  const controller = new AbortController();
  communeController = controller;
  communeFinderStatus.textContent = 'Recherche des communes…';
  try {
    const params = new URLSearchParams({ recherche: query });
    if (department) params.set('departement', department);
    const response = await fetch(`/api/communes?${params}`, { cache: 'no-store', signal: controller.signal });
    if (revision !== communeRevision) return;
    if (response.status === 400 && department) {
      communeFinderStatus.textContent = 'Le serveur local doit être redémarré pour utiliser le filtre par département. Conservez d’abord vos saisies en cours.';
      reportChoiceProblem('Le serveur local doit être redémarré pour utiliser le filtre par département.');
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (revision !== communeRevision) return;
    communeFinderStatus.textContent = data.communes.length
      ? (data.ignored ? `${data.ignored} résultat(s) incomplet(s) non affiché(s).` : '')
      : `Aucune commune proposée. Vérifiez le nom ou le code postal.${data.ignored ? ` ${data.ignored} résultat(s) incomplet(s) non affiché(s).` : ''}`;
    if (!data.communes.length) reportChoiceProblem('Aucune commune utilisable. Vérifiez le nom ou le code postal.');
    const only = data.communes.length === 1 && !data.ignored ? data.communes[0] : null;
    const postals = only ? [...new Set(only.codesPostaux)] : [];
    const exactPostal = /^\d{5}$/u.test(query) && postals.includes(query) ? query
      : only && normalizeAgendaLink(query) === normalizeAgendaLink(only.nom) && postals.length === 1 ? postals[0] : '';
    let automaticChoice = null;
    for (const commune of data.communes) {
      for (const postal of new Set(commune.codesPostaux)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary';
        button.textContent = `${commune.nom} (${postal}, ${commune.departement})`;
        button.addEventListener('click', () => {
          invalidateSource();
          const department = [...communeFinderDepartment.options].find(option => option.value &&
            (commune.codeDepartement
              ? option.value === commune.codeDepartement
              : normalizeAgendaLink(option.textContent.replace(/^[^—]+—\s*/u, '')) === normalizeAgendaLink(commune.departement)));
          selectedCommune = { nom: commune.nom, postal, departement: department ? department.value : '',
            latitude: commune.latitude, longitude: commune.longitude };
          sourceCity.value = commune.nom;
          communeSelected.textContent = `${commune.nom} (${postal}, ${commune.departement}) sélectionné.` +
            (department ? ' Le raccourci vers les liens du département est disponible ci-dessous.'
              : ' Département non reconnu dans la liste locale : recherchez les liens par nom de territoire.');
          communeAgendaLinks.hidden = !department;
          communeAgendaLinksHelp.hidden = !department;
          searchSelectedSource();
        });
        communeFinderResults.append(button);
        if (commune === only && postal === exactPostal) automaticChoice = button;
      }
    }
    if (needsChoice && radius === sourceRadius.value && type === sourceType.value) {
      if (automaticChoice && (!Number(radius) || (Number.isFinite(only.latitude) && Number.isFinite(only.longitude)))) {
        automaticChoice.click();
      } else {
        if (automaticChoice && Number(radius)) {
          reportChoiceProblem('Coordonnées indisponibles pour cette commune. Choisissez une autre commune ou « Commune uniquement ».');
        }
        if (document.activeElement === sourceButton) communeFinderResults.querySelector('button')?.focus();
      }
    }
  } catch (error) {
    if (revision === communeRevision) {
      console.error('Recherche de commune impossible.', error);
      communeFinderStatus.textContent = 'Le répertoire des communes est indisponible. Sans département ni rayon, une recherche directe des événements reste possible.';
      reportChoiceProblem('Répertoire des communes indisponible. Réessayez ou recherchez sans rayon ni département.');
    }
  } finally {
    if (revision === communeRevision) communeController = null;
  }
}
async function searchSource(query) {
  if (sourceLoading) return;
  const revision = sourceRevision;
  const controller = new AbortController();
  sourceController = controller;
  sourceLoading = true;
  sourceButton.disabled = true;
  sourcePages.hidden = true;
  sourceResults.replaceChildren();
  sourceData = null;
  sourceStatus.textContent = 'Recherche sur DATAtourisme…';
  try {
    const response = await fetch(`/api/datatourisme?${new URLSearchParams(query)}`, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (revision !== sourceRevision) return;
    sourceQuery = query;
    sourceData = data;
    renderSource();
    sourcePrevious.disabled = data.page <= 1;
    sourceNext.disabled = data.page >= 100 || data.page * 25 >= data.total;
    sourcePages.hidden = data.total <= 25 && data.page === 1;
    if (selectedCommune || (!communeController && !communeFinderResults.children.length)) showSearchStatus(sourceStatus);
  } catch (error) {
    if (revision === sourceRevision) {
      console.error('Recherche DATAtourisme impossible.', error);
      sourceStatus.textContent = 'La recherche DATAtourisme est indisponible. Réessayez plus tard.';
      if (selectedCommune || (!communeController && !communeFinderResults.children.length)) showSearchStatus(sourceStatus);
    }
  } finally {
    if (revision === sourceRevision) {
      sourceController = null;
      sourceLoading = false;
      sourceButton.disabled = false;
    }
  }
}
function showPreparedSource() {
  preparedSource.hidden = !formSource;
  preparedSource.textContent = formSource
    ? `Source : ${formSource.auteur} via DATAtourisme · Mise à jour : ${formSource.miseAJour} · Licence Ouverte 2.0. Périodes indiquées : ${formSource.periodes}. Choisissez une date comprise dans une période et vérifiez les informations.`
    : '';
}
function hasFormDraft() {
  return !!editing || !!formSource || [...new FormData(addForm).values()].some(value => value.trim());
}
function prepareSource(item) {
  if (saving) return;
  if (hasFormDraft() && !window.confirm('Remplacer la saisie en cours par cet événement ?')) return;
  editing = null;
  addForm.reset();
  formSource = { url: item.source, auteur: item.auteur, miseAJour: item.miseAJour, periodes: item.periodes, licence: 'Licence Ouverte 2.0' };
  addForm.elements.namedItem('titre').value = item.titre.length <= 120 ? item.titre : '';
  addForm.elements.namedItem('commune').value = item.commune.length <= 80 ? item.commune : '';
  addForm.elements.namedItem('lieu').value = item.lieu.length <= 200 ? item.lieu : '';
  addForm.elements.namedItem('categorie').value = item.brocante ? 'brocante' : '';
  addForm.elements.namedItem('description').value = 'Informations à vérifier auprès de la source.';
  showPreparedSource();
  saveButton.textContent = 'Enregistrer sur cet ordinateur';
  cancelEdit.textContent = 'Annuler la préparation';
  cancelEdit.hidden = false;
  saveStatus.textContent = 'Choisissez une date et complétez les champs vides. Une seule journée sera enregistrée localement.';
  render();
  addForm.elements.namedItem('date').focus();
}
function renderSource() {
  if (!sourceData || !sourceQuery) return;
  sourceResults.replaceChildren();
  const today = localDate(new Date());
  const start = sourceDateStart.value;
  const end = sourceDateEnd.value;
  if (!sourceDateStart.validity.valid || !sourceDateEnd.validity.valid ||
      (start && !agendaPeriods.validDate(start)) || (end && !agendaPeriods.validDate(end)) ||
      (start && end && start > end)) {
    sourceStatus.textContent = 'Vérifiez les dates : la date de début doit précéder ou égaler la date de fin.';
    return;
  }
  const earliest = sourceUpcoming.checked && (!start || today > start) ? today : start;
  const filteringDates = !!(sourceUpcoming.checked || start || end);
  let unknown = 0;
  const visible = sourceData.results.filter(item => {
    if (!filteringDates) return true;
    const periods = agendaPeriods.parsePeriods(item.periodes);
    const matches = (!earliest || !end || earliest <= end) && periods.ranges.some(([from, to]) =>
      (!earliest || to >= earliest) && (!end || from <= end));
    if (!matches && periods.unknown) unknown++;
    return matches;
  });
  const typeLabel = sourceQuery.type === 'brocante' ? 'brocantes et vide-greniers' : 'tous les événements';
  const placeLabel = sourceQuery.radius
    ? `une zone approximative autour de ${sourceQuery.commune} ; seuls les événements à ${sourceQuery.radius} km maximum sont retenus sur cette page, depuis le centre de la commune`
    : sourceQuery.postal
    ? `le code postal ${sourceQuery.postal} ; seul « ${sourceQuery.commune} » est retenu sur cette page`
    : `les communes ou codes postaux contenant « ${sourceQuery.commune} »`;
  sourceStatus.textContent = `Page ${sourceData.page} · ${visible.length} résultat${visible.length > 1 ? 's' : ''} affiché${visible.length > 1 ? 's' : ''} sur ${sourceData.total} correspondance${sourceData.total > 1 ? 's' : ''} pour ${placeLabel} (${typeLabel}).${filteringDates ? ' Le filtre de dates ne concerne que cette page.' : ''}${sourceQuery.radius ? ' Dans chaque journée, les événements sont classés du plus proche au plus éloigné.' : ''}${unknown ? ` ${unknown} résultat(s) aux dates non interprétables masqué(s).` : ''}${sourceData.ignored ? ` ${sourceData.ignored} résultat(s) incomplet(s) non affiché(s).` : ''}${sourceData.nonMatching ? ` ${sourceData.nonMatching} résultat(s) sans correspondance avec la recherche non affiché(s).` : ''}${sourceData.total > 2500 ? ' Les 2 500 premières correspondances sont accessibles.' : ''}`;
  for (const [day, items] of agendaPeriods.groupByDay(visible, item => agendaPeriods.periodDay(item.periodes))) {
    if (sourceQuery.radius) items.sort((a, b) => a.distanceKm - b.distanceKm);
    dateHeading(sourceResults, day);
    for (const item of items) {
      const card = document.createElement('article');
      card.className = 'event';
      const title = document.createElement('h3');
      sourceTitle(title, item.titre, item.source);
      const cityLine = document.createElement('p');
      cityLine.className = 'event-place';
      cityLine.textContent = [item.codePostal, item.commune].filter(Boolean).join(' ');
      const location = document.createElement('p');
      location.textContent = item.lieu ? `Lieu indiqué : ${item.lieu}` : 'Lieu précis à confirmer auprès de la source.';
      card.append(cityLine, title);
      if (sourceQuery.radius && Number.isFinite(item.distanceKm)) {
        const distance = document.createElement('p');
        distance.textContent = `À environ ${item.distanceKm.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} km de ${sourceQuery.commune} (à vol d’oiseau).`;
        card.append(distance);
      }
      const periods = document.createElement('p');
      periods.textContent = `Périodes indiquées : ${agendaPeriods.formatPeriods(item.periodes)}`;
      const attribution = document.createElement('p');
      attribution.className = 'event-attribution';
      attribution.textContent = `${item.auteur} via DATAtourisme · Mise à jour : ${item.miseAJour} · Licence Ouverte 2.0`;
      const prepare = document.createElement('button');
      prepare.type = 'button';
      prepare.className = 'secondary';
      prepare.textContent = 'Préparer un ajout local';
      prepare.setAttribute('aria-label', `Préparer un ajout local : ${item.titre}`);
      const { ranges } = agendaPeriods.parsePeriods(item.periodes);
      prepare.disabled = ranges.length === 0;
      prepare.addEventListener('click', () => prepareSource(item));
      const actions = document.createElement('div');
      actions.className = 'actions';
      actions.append(prepare);
      card.append(location, periods, attribution, actions);
      if (!ranges.length) {
        const unavailable = document.createElement('p');
        unavailable.textContent = 'Ajout indisponible : aucune période exploitable. Vérifiez la source.';
        card.append(unavailable);
      }
      sourceResults.append(card);
    }
  }
}
function searchSelectedSource() {
  const commune = sourceCity.value.trim();
  if (commune.length < 2 || commune.includes('#')) {
    sourceStatus.textContent = 'Indiquez au moins deux caractères, sans le signe #.';
    sourceCity.focus();
    return;
  }
  const query = { commune, type: sourceType.value, page: '1' };
  const radius = Number(sourceRadius.value);
  if (radius) {
    if (!selectedCommune || selectedCommune.nom !== commune ||
        !Number.isFinite(selectedCommune.latitude) || !Number.isFinite(selectedCommune.longitude)) {
      sourceStatus.textContent = 'Pour utiliser un rayon, choisissez une commune disposant de coordonnées.';
      communeFinderQuery.focus();
      return;
    }
    query.radius = String(radius);
    query.latitude = String(selectedCommune.latitude);
    query.longitude = String(selectedCommune.longitude);
  } else if (selectedCommune && selectedCommune.nom === commune) query.postal = selectedCommune.postal;
  searchSource(query);
}
sourceForm.addEventListener('submit', event => {
  event.preventDefault();
  const commune = sourceCity.value.trim();
  if (commune.length < 2 || !/^[\p{L}\p{M}\p{N} '\u2019-]+$/u.test(commune)) {
    sourceStatus.textContent = 'Indiquez un nom de commune ou un code postal valide.';
    sourceCity.focus();
    return;
  }
  if (selectedCommune && selectedCommune.nom === commune) {
    searchSelectedSource();
    return;
  }
  const needsChoice = Boolean(Number(sourceRadius.value) || communeFinderDepartment.value);
  findSourceCommunes(needsChoice);
  if (!needsChoice) {
    searchSelectedSource();
  } else {
    invalidateSource();
    sourceStatus.textContent = 'Choisissez une commune dans les propositions pour afficher ses événements.';
  }
});
sourcePrevious.addEventListener('click', () => searchSource({ ...sourceQuery, page: String(Number(sourceQuery.page) - 1) }));
sourceNext.addEventListener('click', () => searchSource({ ...sourceQuery, page: String(Number(sourceQuery.page) + 1) }));
sourceUpcoming.addEventListener('change', renderSource);
sourceDateStart.addEventListener('change', renderSource);
sourceDateEnd.addEventListener('change', renderSource);
document.getElementById('source-today').addEventListener('click', () => {
  sourceDateStart.value = sourceDateEnd.value = localDate(new Date());
  renderSource();
});
document.getElementById('source-weekend').addEventListener('click', () => {
  [sourceDateStart.value, sourceDateEnd.value] = weekendDates(new Date());
  renderSource();
});
document.getElementById('source-clear-dates').addEventListener('click', () => {
  sourceDateStart.value = sourceDateEnd.value = '';
  renderSource();
});
const localSourceForm = document.getElementById('collectivite-search');
const localSourceSelect = document.getElementById('collectivite-source');
const localSourceCity = document.getElementById('collectivite-commune');
const localSourceType = document.getElementById('collectivite-type');
const localSourceUpcoming = document.getElementById('collectivite-upcoming');
const localSourceButton = document.getElementById('collectivite-submit');
const localSourceStatus = document.getElementById('collectivite-status');
const localSourceResults = document.getElementById('collectivite-results');
const localSourcePages = document.getElementById('collectivite-pages');
const localSourcePrevious = document.getElementById('collectivite-previous');
const localSourceNext = document.getElementById('collectivite-next');
const localSourceLabels = {
  nantes: ['Nantes Métropole', 'Licence Ouverte 2.0'],
  paris: ['Ville de Paris', 'ODbL'],
  bordeaux: ['Bordeaux Métropole', 'Licence Ouverte'],
  orleans: ['Orléans Métropole', 'Licence Ouverte 2.0'],
  clermont: ['Clermont Auvergne Métropole', 'Licence Ouverte 2.0'],
  occitanie: ['Région Occitanie', 'Licence Ouverte 2.0'],
  frontonnais: ['Communauté de communes du Frontonnais', 'Licence Ouverte 2.0'],
  auterivain: ['Communauté de communes du Bassin Auterivain', 'Licence Ouverte 2.0'],
  hautegaronne: ['Département de la Haute-Garonne', 'Licence Ouverte 2.0'],
  paysdelaloire: ['Région des Pays de la Loire', 'Licence Ouverte 2.0']
};
let localSourceQuery = null;
let localSourceLoading = false;

async function searchLocalSource(query) {
  if (localSourceLoading) return;
  localSourceLoading = true;
  localSourceButton.disabled = true;
  localSourcePages.hidden = true;
  localSourceResults.replaceChildren();
  localSourceStatus.textContent = 'Recherche auprès de la collectivité…';
  try {
    const response = await fetch(`/api/collectivites?${new URLSearchParams(query)}`, { cache: 'no-store' });
    if (response.status === 400 && ['paysdelaloire', 'hautegaronne', 'auterivain', 'orleans', 'clermont'].includes(query.source)) {
      localSourceStatus.textContent = 'La recherche est invalide ou le serveur local doit être redémarré pour utiliser cette source. Conservez d’abord vos saisies en cours.';
      showSearchStatus(localSourceStatus);
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    localSourceQuery = query;
    const [publisher, license] = localSourceLabels[query.source];
    localSourceStatus.textContent = `Page ${data.page} · ${data.results.length} résultat(s) affiché(s) sur ${data.total} correspondance(s) selon ${publisher}.${query.upcoming === '1' ? ' Filtre en cours ou à venir appliqué aux dates de fin indiquées.' : ''}${data.ignored ? ` ${data.ignored} résultat(s) incomplet(s) non affiché(s).` : ''}${data.total > 2500 ? ' Les 2 500 premières correspondances sont accessibles.' : ''}`;
    for (const [day, items] of agendaPeriods.groupByDay(data.results, item => agendaPeriods.boundsDay(item.debut, item.fin))) {
      dateHeading(localSourceResults, day);
      for (const item of items) {
        const card = document.createElement('article');
        card.className = 'event';
        const title = document.createElement('h3');
        sourceTitle(title, item.titre, item.lien);
        const cityLine = document.createElement('p');
        cityLine.className = 'event-place';
        cityLine.textContent = item.commune;
        const location = document.createElement('p');
        location.textContent = item.lieu ? `Lieu indiqué : ${item.lieu}` : 'Lieu précis à confirmer auprès de la source.';
        const dates = document.createElement('p');
        dates.textContent = item.debut === item.fin ? `Date indiquée : ${item.debut}` : `Première date indiquée : ${item.debut} · Dernière date indiquée : ${item.fin}. Les dates intermédiaires sont à vérifier.`;
        const attribution = document.createElement('p');
        attribution.className = 'event-attribution';
        attribution.textContent = `${item.auteur}${item.auteur === publisher ? '' : ` via ${publisher}`} · Mise à jour ${item.miseAJourDuJeu ? 'du jeu' : 'de l’événement'} : ${item.miseAJour} · ${license}`;
        card.append(cityLine, title, location, dates, attribution);
        localSourceResults.append(card);
      }
    }
    localSourcePrevious.disabled = data.page <= 1;
    localSourceNext.disabled = data.page >= 100 || data.page * 25 >= data.total;
    localSourcePages.hidden = data.total <= 25 && data.page === 1;
    showSearchStatus(localSourceStatus);
  } catch (error) {
    console.error('Recherche de collectivité impossible.', error);
    localSourceStatus.textContent = 'La source est indisponible ou la recherche est invalide. Vérifiez la commune et réessayez.';
    showSearchStatus(localSourceStatus);
  } finally {
    localSourceLoading = false;
    localSourceButton.disabled = false;
  }
}
localSourceForm.addEventListener('submit', event => {
  event.preventDefault();
  const commune = localSourceCity.value.trim();
  if (commune.length < 2 || !/^[\p{L}\p{M}\p{N} '\u2019-]+$/u.test(commune)) {
    localSourceStatus.textContent = 'Indiquez une commune avec des lettres, chiffres, espaces, apostrophes ou tirets.';
    localSourceCity.focus();
    return;
  }
  searchLocalSource({ source: localSourceSelect.value, commune, type: localSourceType.value, page: '1', upcoming: localSourceUpcoming.checked ? '1' : '0' });
});
localSourcePrevious.addEventListener('click', () => searchLocalSource({ ...localSourceQuery, page: String(Number(localSourceQuery.page) - 1) }));
localSourceNext.addEventListener('click', () => searchLocalSource({ ...localSourceQuery, page: String(Number(localSourceQuery.page) + 1) }));

async function writeEvent(method, index, values, expectedVersion) {
  if (!loaded || !version || loading || saving) {
    saveStatus.textContent = 'Chargez la liste avant de réessayer.';
    return false;
  }
  saving = true;
  updateSaveButton();
  render();
  saveStatus.textContent = 'Enregistrement en cours…';
  try {
    const headers = { 'If-Match': expectedVersion };
    const options = { method, headers };
    if (method !== 'DELETE') {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(values);
    }
    const response = await fetch(index === null ? '/api/evenements' : `/api/evenements/${index}`, options);
    if (response.status === 409) {
      loaded = false;
      version = null;
      saveStatus.textContent = editing
        ? 'La liste a changé. Votre saisie est conservée ; actualisez, puis annulez et recommencez la modification.'
        : 'La liste a changé. Actualisez les événements, puis réessayez : votre saisie est conservée.';
      return false;
    }
    if (!response.ok) {
      if (response.status === 400) {
        saveStatus.textContent = 'Impossible d’enregistrer : vérifiez les champs ou la limite de la liste.';
      } else if (response.status === 422) {
        saveStatus.textContent = 'Cet événement et cette date sont déjà enregistrés localement.';
      } else {
        loaded = false;
        version = null;
        saveStatus.textContent = 'Enregistrement non confirmé. Actualisez la liste avant de réessayer pour éviter un doublon.';
      }
      return false;
    }
    const newVersion = response.headers.get('etag');
    if (!newVersion) throw new Error('Version de la liste absente.');
    events = await response.json();
    version = newVersion;
    return true;
  } catch (error) {
    console.error('Impossible de confirmer l’enregistrement.', error);
    loaded = false;
    version = null;
    saveStatus.textContent = 'Enregistrement non confirmé. Actualisez la liste avant de réessayer pour éviter un doublon.';
    return false;
  } finally {
    saving = false;
    updateSaveButton();
    render();
  }
}
addForm.addEventListener('submit', async event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(addForm));
  if (formSource) {
    if (!agendaPeriods.parsePeriods(formSource.periodes).ranges.some(([start, end]) => values.date >= start && values.date <= end)) {
      saveStatus.textContent = 'Choisissez une date comprise dans les périodes indiquées par la source.';
      return;
    }
    values.source = formSource;
  }
  const method = editing ? 'PUT' : 'POST';
  const index = editing ? editing.index : null;
  if (await writeEvent(method, index, values, editing ? editing.version : version)) {
    editing = null;
    formSource = null;
    showPreparedSource();
    addForm.reset();
    saveButton.textContent = 'Enregistrer sur cet ordinateur';
    cancelEdit.hidden = true;
    saveStatus.textContent = 'Événement enregistré sur cet ordinateur uniquement.';
    render();
  }
});
cancelEdit.addEventListener('click', () => {
  if (saving) return;
  editing = null;
  formSource = null;
  showPreparedSource();
  addForm.reset();
  saveButton.textContent = 'Enregistrer sur cet ordinateur';
  cancelEdit.hidden = true;
  saveStatus.textContent = 'Saisie annulée.';
  render();
  addForm.elements.namedItem('titre').focus();
});
load();
