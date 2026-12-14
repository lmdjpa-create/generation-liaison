'use strict';

const content = document.getElementById('events-content');
const open = document.getElementById('events-open');
const close = document.getElementById('events-close');
const announcements = document.getElementById('announcements-list');
const announcementStatus = document.getElementById('announcements-status');
const more = document.getElementById('announcements-more');
const cityInput = document.getElementById('announcements-city');
const queryInput = document.getElementById('announcements-query');
const categoryInput = document.getElementById('announcements-category');
const sortInput = document.getElementById('announcements-sort');
const fromInput = document.getElementById('announcements-from');
const untilInput = document.getElementById('announcements-until');
const reset = document.getElementById('announcements-reset');
let nextCursor = null;
let city = '';
let query = '';
let revision = 0;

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

async function loadAnnouncements(append = false) {
  const currentRevision = ++revision;
  const selectedCity = city;
  const selectedQuery = query;
  const selectedCategory = categoryInput.value;
  const selectedSort = sortInput.value;
  const selectedFrom = fromInput.value;
  const selectedUntil = untilInput.value;
  const cursor = append ? nextCursor : null;
  if (append && !cursor) return;
  if (!append) {
    announcements.replaceChildren();
    nextCursor = null;
    more.hidden = true;
    announcementStatus.textContent = 'Chargement des annonces…';
  }
  more.disabled = true;
  updateOverview('loading');
  try {
    const params = new URLSearchParams();
    if (selectedCity) params.set('city', selectedCity);
    if (selectedQuery) params.set('q', selectedQuery);
    if (selectedCategory) params.set('category', selectedCategory);
    if (selectedSort !== 'recent') params.set('sort', selectedSort);
    if (selectedFrom) params.set('from', selectedFrom);
    if (selectedUntil) params.set('until', selectedUntil);
    if (cursor) params.set('before', cursor);
    const query = params.toString();
    const response = await fetch(query ? `/api/events?${query}` : '/api/events');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Impossible de charger les annonces.');
    if (currentRevision !== revision) return;
    result.posts.forEach(post => {
      const card = document.createElement('article');
      card.className = 'post';
      const author = document.createElement('strong');
      author.textContent = `${post.alias} · ${post.city}`;
      const content = document.createElement('p');
      content.textContent = post.text;
      card.append(author, content);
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
    announcementStatus.textContent = announcements.childElementCount
      ? (selectedCity ? `Annonces pour ${selectedCity}.` : '')
      : (selectedQuery || selectedCategory || selectedFrom || selectedUntil ? 'Aucune annonce validée pour ces critères.' : selectedCity
        ? `Aucune annonce validée pour ${selectedCity}.` : 'Aucune annonce validée pour le moment.');
    updateOverview();
  } catch (error) {
    if (currentRevision !== revision) return;
    announcementStatus.textContent = error.message;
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
more.addEventListener('click', () => { if (nextCursor) loadAnnouncements(true); });
loadAnnouncements();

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
