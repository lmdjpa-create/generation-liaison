'use strict';

const content = document.getElementById('events-content');
const open = document.getElementById('events-open');
const close = document.getElementById('events-close');
const announcements = document.getElementById('announcements-list');
const announcementStatus = document.getElementById('announcements-status');
const more = document.getElementById('announcements-more');
const cityInput = document.getElementById('announcements-city');
let nextCursor = null;
let city = '';
let revision = 0;

async function loadAnnouncements(append = false) {
  const currentRevision = ++revision;
  const selectedCity = city;
  const cursor = append ? nextCursor : null;
  if (append && !cursor) return;
  if (!append) {
    announcements.replaceChildren();
    nextCursor = null;
    more.hidden = true;
    announcementStatus.textContent = 'Chargement des annonces…';
  }
  more.disabled = true;
  try {
    const params = new URLSearchParams();
    if (selectedCity) params.set('city', selectedCity);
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
      announcements.append(card);
    });
    nextCursor = result.nextCursor;
    more.hidden = !nextCursor;
    announcementStatus.textContent = announcements.childElementCount
      ? (selectedCity ? `Annonces pour ${selectedCity}.` : '')
      : (selectedCity ? `Aucune annonce validée pour ${selectedCity}.` : 'Aucune annonce validée pour le moment.');
  } catch (error) {
    if (currentRevision !== revision) return;
    announcementStatus.textContent = error.message;
  } finally { if (currentRevision === revision) more.disabled = false; }
}
document.getElementById('announcements-filter').addEventListener('submit', event => {
  event.preventDefault();
  city = cityInput.value.trim();
  loadAnnouncements();
});
document.getElementById('announcements-clear').addEventListener('click', () => {
  cityInput.value = '';
  city = '';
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
