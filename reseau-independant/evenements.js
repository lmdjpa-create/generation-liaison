'use strict';

const content = document.getElementById('events-content');
const open = document.getElementById('events-open');
const close = document.getElementById('events-close');
const announcements = document.getElementById('announcements-list');
const announcementStatus = document.getElementById('announcements-status');
const more = document.getElementById('announcements-more');
const retry = document.getElementById('announcements-retry');
const announcementsTop = document.getElementById('announcements-top');
const cityInput = document.getElementById('announcements-city');
const queryInput = document.getElementById('announcements-query');
const categoryInput = document.getElementById('announcements-category');
const sortInput = document.getElementById('announcements-sort');
const fromInput = document.getElementById('announcements-from');
const untilInput = document.getElementById('announcements-until');
const reset = document.getElementById('announcements-reset');
const prepareLink = document.getElementById('announcements-link-prepare');
const linkResult = document.getElementById('announcements-link-result');
const linkInput = document.getElementById('announcements-link');
const copyLink = document.getElementById('announcements-link-copy');
const linkStatus = document.getElementById('announcements-link-status');
let nextCursor = null;
let city = '';
let query = '';
let revision = 0;
let linkRevision = 0;
let retryAppend = false;

function clearLink() {
  linkRevision++;
  linkResult.hidden = true;
  linkInput.value = '';
  prepareLink.setAttribute('aria-expanded', 'false');
  if (!copyLink.disabled) linkStatus.textContent = '';
}

function filterParams({ city, query, category, sort, from, until }) {
  const params = new URLSearchParams();
  if (city) params.set('city', city);
  if (query) params.set('q', query);
  if (category) params.set('category', category);
  if (sort !== 'recent') params.set('sort', sort);
  if (from) params.set('from', from);
  if (until) params.set('until', until);
  return params;
}

function restoreLink() {
  if (!location.hash.startsWith('#recherche?')) return;
  const params = new URLSearchParams(location.hash.slice('#recherche?'.length));
  const keys = ['city', 'q', 'category', 'sort', 'from', 'until'];
  if ([...params.keys()].some(key => !keys.includes(key) || params.getAll(key).length !== 1)) throw new Error('Ce lien de recherche est invalide. Réinitialisez les filtres.');
  const savedCity = params.get('city') || '';
  const savedQuery = params.get('q') || '';
  const category = params.get('category') || '';
  const sort = params.get('sort') || 'recent';
  const from = params.get('from') || '';
  const until = params.get('until') || '';
  const probe = document.createElement('input');
  probe.type = 'date';
  const validDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || value < '0001-01-01') return false;
    probe.value = value;
    return probe.value === value;
  };
  if (savedCity.length > 80 || savedQuery.length > 100 || /[\u0000-\u001f\u007f]/u.test(savedCity + savedQuery) ||
      ![...categoryInput.options].some(option => option.value === category) ||
      ![...sortInput.options].some(option => option.value === sort) ||
      (params.has('category') && !category) || (params.has('sort') && !params.get('sort')) ||
      (params.has('from') && !validDate(from)) || (params.has('until') && !validDate(until)) ||
      (from && until && from > until)) throw new Error('Ce lien de recherche est invalide. Réinitialisez les filtres.');
  city = savedCity.trim();
  query = savedQuery.trim();
  cityInput.value = city;
  queryInput.value = query;
  categoryInput.value = category;
  sortInput.value = sort;
  fromInput.value = from;
  untilInput.value = until;
}

function updateResetVisibility() {
  reset.hidden = !city && !cityInput.value.trim() && !query && !queryInput.value.trim() && !categoryInput.value && !fromInput.value && !untilInput.value && sortInput.value === 'recent';
}

function updateOverview(state = 'ready') {
  const parts = [city ? `Commune : ${city}` : 'Toutes les communes'];
  if (query) parts.push(`Recherche : ${query}`);
  if (categoryInput.value) parts.push(`Type : ${categoryInput.selectedOptions[0].textContent}`);
  const formatDate = date => date.split('-').reverse().join('/');
  if (fromInput.value) parts.push(`À partir du ${formatDate(fromInput.value)}`);
  if (untilInput.value) parts.push(`Jusqu’au ${formatDate(untilInput.value)}`);
  parts.push(`Tri : ${sortInput.selectedOptions[0].textContent}`);
  document.getElementById('announcements-scope').textContent = parts.join(' · ');
  const count = announcements.childElementCount;
  document.getElementById('announcements-count').textContent = state === 'loading' ? 'Chargement des annonces…'
    : state === 'error' ? `Chargement impossible · ${count} annonce${count === 1 ? '' : 's'} affichée${count === 1 ? '' : 's'}.`
      : `${count} annonce${count === 1 ? '' : 's'} affichée${count === 1 ? '' : 's'}${nextCursor ? ' · D’autres annonces sont disponibles.' : '.'}`;
  updateResetVisibility();
}

async function loadAnnouncements(append = false, initial = false) {
  const currentRevision = ++revision;
  const selectedCity = city;
  const selectedQuery = query;
  const selectedCategory = categoryInput.value;
  const selectedSort = sortInput.value;
  const selectedFrom = fromInput.value;
  const selectedUntil = untilInput.value;
  const cursor = append ? nextCursor : null;
  const startedFromMore = document.activeElement === more;
  if (append && !cursor) return;
  if (document.activeElement === retry) announcementStatus.focus();
  retry.hidden = true;
  if (!append) {
    if (!initial && location.hash.startsWith('#recherche?')) history.replaceState(null, '', location.pathname + location.search);
    clearLink();
    announcements.replaceChildren();
    announcementsTop.hidden = true;
    nextCursor = null;
    more.hidden = true;
  }
  announcementStatus.textContent = 'Chargement des annonces…';
  more.disabled = true;
  prepareLink.disabled = true;
  updateOverview('loading');
  let retryable = true;
  let restart = false;
  try {
    const params = filterParams({ city: selectedCity, query: selectedQuery, category: selectedCategory,
      sort: selectedSort, from: selectedFrom, until: selectedUntil });
    if (cursor) params.set('before', cursor);
    const query = params.toString();
    const response = await fetch(query ? `/api/events?${query}` : '/api/events');
    retryable = response.ok || response.status >= 500 || response.status === 409;
    restart = response.status === 409;
    let result;
    try {
      result = await response.json();
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error('Impossible de lire la réponse du serveur.');
      throw error;
    }
    if (!response.ok) {
      throw new Error(result.error || 'Impossible de charger les annonces.');
    }
    if (currentRevision !== revision) return;
    result.posts.forEach(post => {
      const card = document.createElement('article');
      card.className = 'post';
      const author = document.createElement('strong');
      author.textContent = `${post.alias} · ${post.city}`;
      const eventDate = document.createElement('div');
      eventDate.className = 'event-date';
      eventDate.append('Date de sortie : ');
      const date = document.createElement('time');
      date.dateTime = post.event_date;
      date.textContent = post.event_date.split('-').reverse().join('/');
      eventDate.append(date);
      const content = document.createElement('p');
      content.textContent = post.text.replace(
        /^(Événement : [^\n]*\nDate : )(\d{4}-\d{2}-\d{2})(?=(?: à \d{2}:\d{2})?\n)/u,
        (match, prefix, value) => value === post.event_date ? prefix + date.textContent : match
      );
      card.append(author, eventDate, content);
      if (post.has_image) {
        const image = document.createElement('img');
        image.src = `/api/posts/${post.id}/image`;
        image.alt = `Photo de ${post.alias}`;
        image.loading = 'lazy';
        card.append(image);
      }
      if (post.has_video) {
        const player = document.createElement('video');
        player.controls = true;
        player.preload = 'none';
        player.src = `/api/posts/${post.id}/video`;
        player.setAttribute('aria-label', `Vidéo de ${post.alias}`);
        card.append(player);
      }
      if (post.category) {
        const category = document.createElement('span');
        category.className = 'post-category';
        category.textContent = [...categoryInput.options].find(option => option.value === post.category)?.textContent || '';
        card.append(category);
      }
      if (post.event_link) {
        const link = document.createElement('a');
        link.href = post.event_link;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.referrerPolicy = 'no-referrer';
        link.textContent = 'Voir l’événement (site externe)';
        card.append(link);
      }
      announcements.append(card);
    });
    nextCursor = result.nextCursor;
    more.hidden = !nextCursor;
    announcementsTop.hidden = !announcements.childElementCount;
    prepareLink.disabled = false;
    announcementStatus.textContent = announcements.childElementCount
      ? (selectedCity ? `Annonces pour ${selectedCity}.` : '')
      : (selectedQuery || selectedCategory || selectedFrom || selectedUntil ? 'Aucune annonce validée pour ces critères.' : selectedCity
        ? `Aucune annonce validée pour ${selectedCity}.` : 'Aucune annonce validée pour le moment.');
    updateOverview();
  } catch (error) {
    if (currentRevision !== revision) return;
    announcementStatus.textContent = error instanceof TypeError
      ? 'Impossible de charger les annonces. Vérifiez votre connexion puis réessayez.'
      : error.message;
    if (retryable) {
      retryAppend = append && !restart;
      retry.textContent = retryAppend ? 'Réessayer de charger la suite' : 'Réessayer le chargement';
      retry.hidden = false;
      more.hidden = true;
      if (startedFromMore && (document.activeElement === more || document.activeElement === document.body)) retry.focus();
    }
    if (append) prepareLink.disabled = false;
    updateOverview('error');
  } finally { if (currentRevision === revision) more.disabled = false; }
}
document.getElementById('announcements-filter').addEventListener('submit', event => {
  event.preventDefault();
  city = cityInput.value.trim();
  query = queryInput.value.trim();
  loadAnnouncements();
});
cityInput.addEventListener('input', updateResetVisibility);
queryInput.addEventListener('input', updateResetVisibility);
document.getElementById('announcements-clear-query').addEventListener('click', () => {
  queryInput.value = '';
  query = '';
  loadAnnouncements();
});
document.getElementById('announcements-clear').addEventListener('click', () => {
  cityInput.value = '';
  city = '';
  loadAnnouncements();
});
categoryInput.addEventListener('change', () => loadAnnouncements());
sortInput.addEventListener('change', () => loadAnnouncements());
fromInput.addEventListener('change', () => loadAnnouncements());
untilInput.addEventListener('change', () => loadAnnouncements());
document.getElementById('announcements-upcoming').addEventListener('click', () => {
  const today = new Date();
  const year = today.getFullYear();
  if (!Number.isInteger(year) || year < 1 || year > 9999) {
    revision++;
    retry.hidden = true;
    more.disabled = false;
    announcementStatus.textContent = 'Impossible de déterminer la date de cet appareil. Choisissez une date manuellement.';
    updateOverview('error');
    return;
  }
  fromInput.value = `${String(year).padStart(4, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  untilInput.value = '';
  loadAnnouncements();
});
document.getElementById('announcements-clear-dates').addEventListener('click', () => {
  fromInput.value = '';
  untilInput.value = '';
  loadAnnouncements();
});
reset.addEventListener('click', () => {
  city = '';
  cityInput.value = '';
  query = '';
  queryInput.value = '';
  categoryInput.value = '';
  fromInput.value = '';
  untilInput.value = '';
  sortInput.value = 'recent';
  cityInput.focus();
  loadAnnouncements();
});
prepareLink.addEventListener('click', () => {
  const params = filterParams({ city, query, category: categoryInput.value, sort: sortInput.value, from: fromInput.value, until: untilInput.value });
  const link = new URL('/evenements', location.origin);
  link.hash = `recherche?${params}`;
  linkRevision++;
  linkInput.value = link.href;
  linkResult.hidden = false;
  prepareLink.setAttribute('aria-expanded', 'true');
  if (!copyLink.disabled) linkStatus.textContent = '';
  linkInput.focus();
  linkInput.select();
});
document.getElementById('announcements-link-close').addEventListener('click', () => {
  clearLink();
  (prepareLink.disabled ? cityInput : prepareLink).focus();
});
copyLink.addEventListener('click', async () => {
  if (copyLink.disabled || linkResult.hidden || !linkInput.value) return;
  const value = linkInput.value;
  const currentLink = linkRevision;
  copyLink.disabled = true;
  linkStatus.textContent = 'Copie en cours…';
  try {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('Presse-papiers indisponible');
    await navigator.clipboard.writeText(value);
    linkStatus.textContent = currentLink === linkRevision
      ? 'Lien copié.'
      : 'La copie terminée concerne un lien fermé ou remplacé. Vérifiez le lien copié avant utilisation.';
  } catch {
    if (currentLink !== linkRevision) {
      linkStatus.textContent = 'La copie du lien fermé ou remplacé a échoué.';
    } else {
      linkStatus.textContent = 'Copie automatique impossible. Sélectionnez le lien pour le copier manuellement.';
      linkInput.focus();
      linkInput.select();
    }
  } finally { copyLink.disabled = false; }
});
more.addEventListener('click', () => { if (nextCursor) loadAnnouncements(true); });
retry.addEventListener('click', () => { if (!retry.hidden) loadAnnouncements(retryAppend, true); });
announcementsTop.addEventListener('click', () => document.getElementById('announcements-title').focus());
function openLinkedSearch() {
  try {
    restoreLink();
    loadAnnouncements(false, true);
  } catch (error) {
    revision++;
    nextCursor = null;
    announcements.replaceChildren();
    announcementsTop.hidden = true;
    more.hidden = true;
    more.disabled = false;
    retry.hidden = true;
    prepareLink.disabled = true;
    clearLink();
    announcementStatus.textContent = error.message;
    updateOverview('error');
    reset.hidden = false;
  }
}
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#recherche?')) openLinkedSearch(); });
openLinkedSearch();

close.addEventListener('click', () => {
  content.replaceChildren();
  close.hidden = true;
  open.hidden = false;
  open.focus();
});

open.addEventListener('click', () => {
  if (content.firstChild) return;
  const frame = document.createElement('iframe');
  frame.title = 'Page d’accueil de l’Agenda près de chez vous';
  frame.referrerPolicy = 'no-referrer';
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox');
  frame.src = 'https://lmdjpa-create.github.io/generation-liaison/';
  content.append(frame);
  open.hidden = true;
  close.hidden = false;
});
