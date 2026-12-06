'use strict';

let token = '';
let role = '';
const node = id => document.getElementById(id);
const status = message => { node('status').textContent = message; };

async function request(url, options = {}) {
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...(options.body ? { body: JSON.stringify(options.body) } : {})
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && token) {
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
  card.append(title, content, date);
  return card;
}

async function refreshFeed() {
  const { posts } = await request('/api/posts');
  const container = node('feed');
  container.replaceChildren();
  if (!posts.length) container.textContent = 'Aucune publication pour le moment.';
  posts.forEach(post => {
    const card = postCard(post);
    if (token) card.append(button('Signaler', async () => {
      const reason = prompt('Pourquoi souhaitez-vous signaler cette publication ?');
      if (reason === null) return;
      await request(`/api/posts/${post.id}/report`, { method: 'POST', body: { reason } });
      status('Signalement transmis à l’administration.');
    }));
    container.append(card);
  });
}

async function refreshAdmin() {
  if (!token || role !== 'admin') return;
  const { posts, reports } = await request('/api/admin/posts');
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
    await request('/api/posts', { method: 'POST', body: { alias: node('alias').value, city: node('city').value, text: node('message').value } });
    node('message').value = '';
    status('Message envoyé à la modération. Il n’est pas encore public.');
    await refreshAdmin();
  } catch (error) { status(error.message); }
});
node('refresh-feed').addEventListener('click', () => refreshFeed().catch(error => status(error.message)));
node('refresh-admin').addEventListener('click', () => refreshAdmin().catch(error => status(error.message)));
refreshFeed().catch(error => status(error.message));
