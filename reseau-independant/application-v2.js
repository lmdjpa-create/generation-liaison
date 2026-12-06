'use strict';

let token = '';
let role = '';
let feedFilter = 'tous';
let feedQuery = '';
let feedRevision = 0;
let nextCursor = null;
let renderedPostCount = 0;
const node = id => document.getElementById(id);
const status = message => { node('status').textContent = message; };

async function request(url, options = {}) {
  const requestToken = token;
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...(options.body ? { body: JSON.stringify(options.body) } : {})
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && requestToken && token === requestToken) {
      token = ''; role = ''; updateSession();
    }
    throw new Error(result.error || 'Une erreur est survenue.');
  }
  return result;
}

function updateSession() {
  node('signed-out').hidden = Boolean(token);
  node('signed-in').hidden = !token;
  node('admin').hidden = !token || role !== 'admin';
  if (!token || role !== 'admin') {
    node('moderation').replaceChildren();
    node('reports').replaceChildren();
  }
}

function button(label, action) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'secondary';
  element.textContent = label;
  element.addEventListener('click', async () => {
    element.disabled = true;
    try { await action(); } catch (error) { status(error.message); }
    finally { element.disabled = false; }
  });
  return element;
}

function postCard(post) {
  const card = document.createElement('article');
  card.className = 'post';
  const title = document.createElement('strong');
  title.textContent = `${post.alias} · ${post.city}`;
  const content = document.createElement('p');
  content.textContent = post.text;
  const date = document.createElement('small');
  date.textContent = new Date(post.created_at).toLocaleString('fr-FR');
  const category = document.createElement('span');
  category.className = 'post-category';
  category.textContent = post.type === 'professionnel' ? 'Professionnels' : 'Vie locale';
  card.append(category, title, content, date);
  return card;
}

function adPlaceholder() {
  const ad = document.createElement('aside');
  ad.className = 'ad';
  ad.setAttribute('aria-label', 'Emplacement publicitaire');
  const title = document.createElement('strong');
  title.textContent = 'Publicité · en préparation';
  const description = document.createElement('p');
  description.textContent = 'Aucune publicité ni aucun suivi n’est actif.';
  ad.append(title, description);
  return ad;
}

async function refreshFeed({ append = false } = {}) {
  const revision = ++feedRevision;
  const filter = feedFilter;
  const query = feedQuery;
  const first = node('feed-first');
  const rest = node('feed-rest');
  const more = node('load-more');
  const cursor = append ? nextCursor : null;
  if (append && !cursor) return;
  if (!append) {
    nextCursor = null;
    renderedPostCount = 0;
    first.textContent = 'Chargement des publications…';
    rest.replaceChildren();
    more.hidden = true;
  }
  more.disabled = true;
  let posts, next;
  try {
    const params = new URLSearchParams();
    if (filter !== 'tous') params.set('type', filter);
    if (query) params.set('q', query);
    if (cursor) params.set('before', cursor);
    const suffix = params.toString();
    ({ posts, nextCursor: next } = await request(suffix ? `/api/posts?${suffix}` : '/api/posts'));
  } catch (error) {
    if (revision !== feedRevision) return;
    if (!append) first.textContent = 'Impossible de charger les publications.';
    more.disabled = false;
    throw error;
  }
  if (revision !== feedRevision) return;
  if (!append) first.replaceChildren();
  if (!append && !posts.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-feed';
    const heading = document.createElement('strong');
    heading.textContent = query ? 'Aucun résultat pour cette recherche' : 'Le fil attend ses premières nouvelles';
    const description = document.createElement('p');
    description.textContent = query ? 'Essayez un autre mot ou une autre commune.' : 'Partagez une nouvelle locale ou un projet professionnel après connexion.';
    empty.append(heading, description);
    first.append(empty);
  }
  posts.forEach((post, index) => {
    const container = append || index >= 2 ? rest : first;
    if (renderedPostCount && renderedPostCount % 10 === 0) container.append(adPlaceholder());
    const card = postCard(post);
    if (token) card.append(button('Signaler', async () => {
      const reason = prompt('Pourquoi souhaitez-vous signaler cette publication ?');
      if (reason === null) return;
      await request(`/api/posts/${post.id}/report`, { method: 'POST', body: { reason } });
      status('Signalement transmis à l’administration.');
    }));
    container.append(card);
    renderedPostCount++;
  });
  nextCursor = next;
  more.hidden = !nextCursor;
  more.disabled = false;
  if (next === undefined) status('Cet aperçu est ancien : ouvrez le nouvel aperçu pour afficher toutes les publications.');
}

async function refreshAdmin() {
  if (!token || role !== 'admin') return;
  const requestToken = token;
  const { posts, reports } = await request('/api/admin/posts');
  if (token !== requestToken || role !== 'admin') return;
  const container = node('moderation');
  container.replaceChildren();
  if (!posts.length) container.textContent = 'Aucune publication à afficher.';
  posts.forEach(post => {
    const card = postCard(post);
    const state = document.createElement('p');
    state.textContent = post.status === 'pending' ? 'En attente de validation' : 'Publiée';
    card.append(state);
    if (post.status === 'pending') card.append(button('Valider', async () => {
      await request(`/api/admin/posts/${post.id}`, { method: 'POST', body: { action: 'publish' } });
      status('Publication validée.');
      await Promise.all([refreshAdmin(), refreshFeed()]);
    }));
    card.append(button('Retirer', async () => {
      if (!confirm('Retirer cette publication ?')) return;
      await request(`/api/admin/posts/${post.id}`, { method: 'POST', body: { action: 'remove' } });
      status('Publication retirée.');
      await Promise.all([refreshAdmin(), refreshFeed()]);
    }));
    container.append(card);
  });
  const list = node('reports');
  list.replaceChildren();
  if (!reports.length) list.textContent = 'Aucun signalement en attente.';
  reports.forEach(report => {
    const card = document.createElement('article');
    card.className = 'post';
    const content = document.createElement('p');
    content.textContent = `Message : ${report.text}\nMotif : ${report.reason}`;
    card.append(content, button('Marquer comme traité', async () => {
      await request(`/api/admin/reports/${report.id}`, { method: 'POST', body: {} });
      status('Signalement marqué comme traité.');
      await refreshAdmin();
    }));
    list.append(card);
  });
}

async function authenticate(url) {
  const result = await request(url, { method: 'POST', body: { email: node('email').value, password: node('password').value } });
  token = result.token; role = result.user.role;
  node('password').value = '';
  updateSession();
  status('Connexion au réseau local réussie.');
  await Promise.all([refreshFeed(), refreshAdmin()]);
}

node('account-form').addEventListener('submit', event => {
  event.preventDefault();
  authenticate('/api/login').catch(error => status(error.message));
});
node('register').addEventListener('click', () => {
  if (!node('account-form').reportValidity()) return;
  authenticate('/api/register').catch(error => status(error.message));
});
node('logout').addEventListener('click', async () => {
  try {
    await request('/api/logout', { method: 'POST', body: {} });
    token = ''; role = ''; updateSession();
    status('Déconnexion effectuée.');
    await refreshFeed();
  } catch (error) { status(error.message); }
});
node('post-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await request('/api/posts', { method: 'POST', body: { alias: node('alias').value, city: node('city').value, text: node('message').value, type: node('post-type').value } });
    node('message').value = '';
    status('Message envoyé à la modération. Il n’est pas encore public.');
    await refreshAdmin();
  } catch (error) { status(error.message); }
});
node('refresh-feed').addEventListener('click', () => refreshFeed().catch(error => status(error.message)));
node('load-more').addEventListener('click', () => refreshFeed({ append: true }).catch(error => status(error.message)));
node('refresh-admin').addEventListener('click', () => refreshAdmin().catch(error => status(error.message)));
node('feed-search').addEventListener('submit', event => {
  event.preventDefault();
  feedQuery = node('feed-query').value.trim();
  refreshFeed().catch(error => status(error.message));
});
node('clear-search').addEventListener('click', () => {
  node('feed-query').value = '';
  feedQuery = '';
  refreshFeed().catch(error => status(error.message));
});
document.querySelectorAll('.feed-filter').forEach(element => element.addEventListener('click', () => {
  feedFilter = element.dataset.filter;
  document.querySelectorAll('.feed-filter').forEach(item => {
    const active = item === element;
    item.classList.toggle('active', active);
    item.setAttribute('aria-pressed', String(active));
  });
  refreshFeed().catch(error => status(error.message));
}));

const reel = node('video-reel');
const slides = Array.from(reel.querySelectorAll('.reel-slide'));
let currentVideo = 0;
function updateReel() {
  const index = Math.max(0, Math.min(slides.length - 1, Math.round(reel.scrollTop / reel.clientHeight)));
  if (index !== currentVideo) {
    slides[currentVideo].querySelector('video').pause();
    currentVideo = index;
  }
  node('video-previous').disabled = index === 0;
  node('video-next').disabled = index === slides.length - 1;
  node('video-position').textContent = `Vidéo ${index + 1} sur ${slides.length}`;
}
function moveVideo(direction) {
  const index = Math.max(0, Math.min(slides.length - 1, currentVideo + direction));
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  reel.scrollTo({ top: slides[index].offsetTop, behavior: reducedMotion ? 'instant' : 'smooth' });
}
reel.addEventListener('scroll', updateReel, { passive: true });
node('video-previous').addEventListener('click', () => moveVideo(-1));
node('video-next').addEventListener('click', () => moveVideo(1));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) slides.forEach(slide => slide.querySelector('video').pause());
});
if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => { if (!entry.isIntersecting) entry.target.pause(); });
  }, { threshold: 0.1 });
  slides.forEach(slide => observer.observe(slide.querySelector('video')));
}
refreshFeed().catch(error => status(error.message));
