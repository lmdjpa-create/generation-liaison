'use strict';

let token = '';
let role = '';
let emailAvailable = false;
let emailVerified = false;
let verificationRequired = false;
let verificationSendOperation = null;
let verificationCheckOperation = null;
let recoveryRequestOperation = null;
let recoveryResetOperation = null;
let logoutOperation = null;
let passwordChangeOperation = null;
let postSubmitOperation = null;
let eventSubmitOperation = null;
let feedFilter = 'tous';
let feedQuery = '';
let feedCity = '';
let feedCategory = '';
let feedFormat = '';
let feedSort = 'recent';
let feedRevision = 0;
let nextCursor = null;
let renderedPostCount = 0;
let serviceSessionToken = '';
let sessionRevision = 0;
let serviceDraftRevision;
let serviceDraftBusy = false;
let serviceDraftSavedSnapshot = null;
let myPostsRevision = 0;
let myPostsCursor = null;
let favoritesRevision = 0;
let favoritesCursor = null;
let reactionVersion = 0;
let followVersion = 0;
let followOperation = null;
let followingRevision = 0;
let followingCursor = null;
let adminRevision = 0;
let adminPostsCursor = null;
let adminReportsCursor = null;
let profilePhotoRevision = 0;
let profilePhotoOperation = null;
let profilePhotoUrl = '';
let profileAdminRevision = 0;
let profileAdminCursor = null;
const profileAdminUrls = new Set();
const reactionPending = new Map();
const adminVideoUrls = new Set();
const myVideoUrls = new Set();
let postPreviewUrl = '';
let eventPreviewUrl = '';
const node = id => document.getElementById(id);
const status = message => { node('status').textContent = message; };
const categoryLabel = value => [...node('post-category').options].find(option => option.value === value)?.textContent || '';
const topicLabel = value => [...node('post-topic').options].find(option => option.value === value)?.textContent || '';

function updateCharacterCount(inputId, countId) {
  const input = node(inputId);
  node(countId).textContent = `${input.value.length} / ${input.maxLength} caractères`;
}
function updateMessageCount() { updateCharacterCount('message', 'message-count'); }
function updateEventDescriptionCount() { updateCharacterCount('event-description', 'event-description-count'); }

function updateVerificationControls() {
  const busy = Boolean(verificationSendOperation || verificationCheckOperation);
  node('send-verification').disabled = busy;
  node('verification-form').querySelector('button[type="submit"]').disabled = busy;
}

function updateRecoveryControls() {
  const busy = Boolean(recoveryRequestOperation || recoveryResetOperation);
  node('recovery-request-form').querySelector('button[type="submit"]').disabled = busy;
  node('recovery-reset-form').querySelector('button[type="submit"]').disabled = busy;
}

function clearConfirmationError(confirmId, errorId) {
  node(errorId).hidden = true;
  node(confirmId).removeAttribute('aria-invalid');
  node(confirmId).removeAttribute('aria-describedby');
}
function showConfirmationError(confirmId, errorId) {
  node(errorId).hidden = false;
  node(confirmId).setAttribute('aria-invalid', 'true');
  node(confirmId).setAttribute('aria-describedby', errorId);
  node(confirmId).focus();
}
function clearCurrentPasswordError() {
  const error = node('current-password-error');
  if (!error.hidden && node('status').textContent === error.textContent) status('');
  error.hidden = true;
  error.textContent = '';
  node('current-password').removeAttribute('aria-invalid');
  node('current-password').removeAttribute('aria-describedby');
}
node('current-password').addEventListener('input', clearCurrentPasswordError);
[
  ['recovery-password', 'recovery-confirm', 'recovery-confirm-error'],
  ['new-password', 'confirm-password', 'confirm-password-error']
].forEach(([passwordId, confirmId, errorId]) => {
  [passwordId, confirmId].forEach(id => {
    node(id).addEventListener('input', () => clearConfirmationError(confirmId, errorId));
  });
});

['verification-code', 'recovery-code'].forEach(id => {
  const input = node(id);
  input.addEventListener('paste', event => {
    const code = event.clipboardData?.getData('text').trim();
    if (!code || !/^[A-Za-z0-9_-]{43}$/.test(code)) return;
    event.preventDefault();
    input.value = code;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
});

window.addEventListener('beforeunload', event => {
  const unsent = node('message').value.trim() || node('post-link').value.trim() || node('post-category').value || node('post-topic').value || node('video-file').files.length || node('event-file').files.length || node('profile-photo-file').files.length ||
    ['event-alias', 'event-title', 'event-city', 'event-date', 'event-time', 'event-description', 'event-link', 'event-category']
      .some(id => node(id).value.trim());
  if ((token && unsent) || serviceDraftHasChanges()) {
    event.preventDefault();
    event.returnValue = '';
  }
});

async function request(url, options = {}) {
  const requestToken = token;
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.file ? { 'Content-Type': options.contentType, ...(options.metadata ? { 'X-Post-Metadata': encodeURIComponent(JSON.stringify(options.metadata)) } : {}) } : {}) },
    ...(options.file ? { body: options.file } : options.body ? { body: JSON.stringify(options.body) } : {})
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && result.code !== 'invalid_credentials' && requestToken && token === requestToken) {
      token = ''; role = ''; updateSession();
      status('Votre session a expiré. Reconnectez-vous.');
    }
    const error = new Error(result.error || 'Une erreur est survenue.');
    error.code = result.code;
    error.httpStatus = response.status;
    throw error;
  }
  return result;
}

async function submitForModeration(url, options) {
  try {
    return await request(url, options);
  } catch (error) {
    if (error instanceof TypeError || error instanceof SyntaxError || error.httpStatus >= 500) {
      throw new Error('Résultat de l’envoi inconnu. Vérifiez « Suivre mes publications » sans filtre d’état avant de renvoyer ; votre saisie est conservée.');
    }
    throw error;
  }
}

function updateSession() {
  if (serviceSessionToken !== token) {
    sessionRevision++;
    verificationSendOperation = null;
    verificationCheckOperation = null;
    recoveryRequestOperation = null;
    recoveryResetOperation = null;
    logoutOperation = null;
    passwordChangeOperation = null;
    postSubmitOperation = null;
    eventSubmitOperation = null;
    profilePhotoRevision++;
    profilePhotoOperation = null;
    if (profilePhotoUrl) URL.revokeObjectURL(profilePhotoUrl);
    profilePhotoUrl = '';
    node('profile-photo').open = false;
    node('profile-photo-form').reset();
    node('profile-photo-file').disabled = false;
    node('profile-photo-form').querySelector('button').disabled = false;
    node('profile-photo-remove').disabled = false;
    node('profile-photo-remove').hidden = true;
    node('profile-photo-preview').removeAttribute('src');
    node('profile-photo-preview').hidden = true;
    node('profile-photo-status').textContent = '';
    updateVerificationControls();
    updateRecoveryControls();
    node('logout').disabled = false;
    node('password-change-form').querySelector('button[type="submit"]').disabled = false;
    node('post-form').querySelector('button[type="submit"]').disabled = false;
    node('post-ideas').open = false;
    node('event-form').querySelector('button[type="submit"]').disabled = false;
    if (serviceSessionToken) {
      clearServicePreview();
      node('post-form').reset();
      updateMessageCount();
      clearPostPreview();
    }
    myPostsRevision++;
    myPostsCursor = null;
    releaseVideos(myVideoUrls);
    node('my-posts').open = false;
    node('my-posts-list').replaceChildren();
    node('my-posts-status').textContent = '';
    node('my-posts-count').textContent = '';
    node('my-posts-filter').value = '';
    node('my-posts-clear-filter').hidden = true;
    node('my-posts-more').hidden = true;
    favoritesRevision++;
    favoritesCursor = null;
    reactionPending.clear();
    node('my-favorites').open = false;
    node('favorites-list').replaceChildren();
    node('favorites-status').textContent = '';
    node('favorites-more').hidden = true;
    followingRevision++;
    followingCursor = null;
    followVersion++;
    followOperation = null;
    node('my-following').open = false;
    node('following-list').replaceChildren();
    node('following-status').textContent = '';
    node('following-more').hidden = true;
    node('following-more').disabled = false;
    document.querySelectorAll('.post-follow').forEach(control => { control.disabled = false; });
    if (!token && feedFilter === 'suivis') selectFeedFilter('tous');
    document.querySelectorAll('.post-reactions').forEach(group => {
      updateReactionGroup(group, { liked: false, favorite: false, likes_count: Number(group.dataset.likesCount) });
      group.querySelectorAll('button').forEach(control => { control.disabled = false; });
    });
    serviceDraftRevision = undefined;
    serviceDraftBusy = false;
    serviceDraftSavedSnapshot = null;
    serviceSessionToken = token;
    node('service-draft-status').textContent = 'Chargez votre brouillon avant de l’enregistrer.';
  }
  updateDraftControls();
  node('signed-out').hidden = Boolean(token);
  node('signed-in').hidden = !token;
  const needsVerification = Boolean(token && verificationRequired && !emailVerified);
  node('admin').hidden = !token || role !== 'admin' || needsVerification;
  node('recovery').hidden = Boolean(token) || !emailAvailable;
  node('verify-email').hidden = !token || !emailAvailable || emailVerified;
  node('verification-notice').hidden = !needsVerification;
  node('post-form').hidden = needsVerification;
  node('profile-photo-verification').hidden = !needsVerification;
  node('profile-photo-form').hidden = needsVerification;
  node('event-sign-in').hidden = Boolean(token);
  node('event-verification').hidden = !needsVerification;
  node('event-form').hidden = !token || needsVerification;
  if (!token) {
    node('event-form').reset();
    updateEventDescriptionCount();
    clearEventPreview();
    node('event-status').textContent = '';
    clearPostPreview();
    node('post-status').textContent = '';
    node('password-change-form').reset();
    clearConfirmationError('confirm-password', 'confirm-password-error');
    clearCurrentPasswordError();
    node('password-change').open = false;
    node('verification-form').reset();
    node('verify-email').open = false;
    emailVerified = false;
  }
  if (!token || role !== 'admin' || needsVerification) {
    adminRevision++;
    profileAdminRevision++;
    profileAdminCursor = null;
    releaseVideos(profileAdminUrls);
    node('profile-moderation').replaceChildren();
    node('profile-moderation-more').hidden = true;
    node('profile-moderation-more').disabled = false;
    adminPostsCursor = null;
    adminReportsCursor = null;
    node('moderation-more').hidden = true;
    node('reports-more').hidden = true;
    node('moderation-more').disabled = false;
    node('reports-more').disabled = false;
    adminVideoUrls.forEach(url => URL.revokeObjectURL(url));
    adminVideoUrls.clear();
    node('moderation').replaceChildren();
    node('reports').replaceChildren();
  }
}

function button(label, action, isAvailable = () => true) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'secondary';
  element.textContent = label;
  element.addEventListener('click', async () => {
    if (element.disabled || !isAvailable()) return;
    element.disabled = true;
    try { await action(); } catch (error) { if (isAvailable()) status(error.message); }
    finally { element.disabled = false; }
  });
  return element;
}

function releaseVideos(urls) {
  urls.forEach(url => URL.revokeObjectURL(url));
  urls.clear();
}

async function privateProfileImage(url, session) {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${session}` } });
  if (response.status === 401 && token === session) {
    token = ''; role = ''; updateSession();
    status('Votre session a expiré. Reconnectez-vous.');
  }
  if (!response.ok) throw new Error('Impossible de charger la photo de profil.');
  return response.blob();
}

async function refreshProfilePhoto() {
  const session = token;
  const revision = ++profilePhotoRevision;
  if (!session) return;
  try {
    const state = await request('/api/profile-photo');
    if (token !== session || revision !== profilePhotoRevision) return;
    const kind = state.pending ? 'pending' : state.published ? 'published' : '';
    const blob = kind ? await privateProfileImage(`/api/profile-photo/${kind}`, session) : null;
    if (token !== session || revision !== profilePhotoRevision) return;
    if (profilePhotoUrl) URL.revokeObjectURL(profilePhotoUrl);
    profilePhotoUrl = blob ? URL.createObjectURL(blob) : '';
    const preview = node('profile-photo-preview');
    preview.hidden = !blob;
    if (blob) preview.src = profilePhotoUrl; else preview.removeAttribute('src');
    preview.alt = state.pending ? 'Photo de profil en attente de validation' : 'Votre photo de profil validée';
    node('profile-photo-remove').hidden = !state.pending && !state.published;
    node('profile-photo-status').textContent = state.pending
      ? state.published ? 'Nouvelle photo en attente de validation. Votre ancienne photo reste visible.' : 'Photo en attente de validation, pas encore visible dans le fil.'
      : state.published ? 'Votre photo est validée et visible avec vos publications.' : 'Vous n’avez pas de photo de profil.';
  } catch (error) {
    if (token === session && revision === profilePhotoRevision) node('profile-photo-status').textContent = error.message;
  }
}

function updateProfilePhotoControls() {
  const busy = Boolean(profilePhotoOperation);
  node('profile-photo-file').disabled = busy;
  node('profile-photo-form').querySelector('button').disabled = busy;
  node('profile-photo-remove').disabled = busy;
}

node('profile-photo').addEventListener('toggle', () => {
  if (node('profile-photo').open && token) refreshProfilePhoto();
});
node('profile-photo-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (profilePhotoOperation || !event.currentTarget.reportValidity()) return;
  const file = node('profile-photo-file').files[0];
  const session = token;
  const operation = {};
  profilePhotoOperation = operation;
  profilePhotoRevision++;
  updateProfilePhotoControls();
  node('profile-photo-status').textContent = 'Envoi de la photo…';
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('Fichier trop volumineux (5 Mo maximum).');
    const contentType = mediaType(file);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) throw new Error('Choisissez une photo JPEG, PNG ou WebP.');
    await request('/api/profile-photo', { method: 'POST', file, contentType });
    if (token !== session || profilePhotoOperation !== operation) return;
    node('profile-photo-form').reset();
    await refreshProfilePhoto();
    if (token === session && role === 'admin') refreshProfileModeration().catch(error => status(error.message));
  } catch (error) {
    if (token === session && profilePhotoOperation === operation) node('profile-photo-status').textContent = error.message;
  } finally {
    if (profilePhotoOperation === operation) {
      profilePhotoOperation = null;
      updateProfilePhotoControls();
    }
  }
});
node('profile-photo-remove').addEventListener('click', async () => {
  if (profilePhotoOperation || !confirm('Supprimer votre photo visible et toute photo en attente ?')) return;
  const session = token;
  const operation = {};
  profilePhotoOperation = operation;
  profilePhotoRevision++;
  updateProfilePhotoControls();
  try {
    await request('/api/profile-photo', { method: 'DELETE' });
    if (token !== session || profilePhotoOperation !== operation) return;
    node('profile-photo-form').reset();
    await Promise.all([refreshProfilePhoto(), refreshFeed()]);
    if (token === session && node('my-favorites').open) await refreshFavorites();
    if (token === session && role === 'admin') await refreshProfileModeration();
  } catch (error) {
    if (token === session && profilePhotoOperation === operation) node('profile-photo-status').textContent = error.message;
  } finally {
    if (profilePhotoOperation === operation) {
      profilePhotoOperation = null;
      updateProfilePhotoControls();
    }
  }
});

async function showPrivateMedia(post, card, session, urls, allowed, kind = 'video', feedback = node('status')) {
  const isImage = kind === 'image';
  const previous = card.querySelector(isImage ? 'img' : 'video');
  if (previous && previous.dataset.loadFailed !== 'true') return;
  const response = await fetch(`/api/posts/${post.id}/${kind}`, { headers: { Authorization: `Bearer ${session}` } });
  if (response.status === 401 && session && token === session) {
    token = ''; role = ''; updateSession();
    status('Votre session a expiré. Reconnectez-vous.');
  }
  if (!response.ok) throw new Error(isImage ? 'Impossible de charger la photo.' : 'Impossible de charger la vidéo.');
  const blob = await response.blob();
  if (!card.isConnected || token !== session || !allowed()) return;
  const url = URL.createObjectURL(blob);
  urls.add(url);
  const player = document.createElement(isImage ? 'img' : 'video');
  if (isImage) player.alt = `Photo de ${post.alias}`;
  else { player.controls = true; player.preload = 'metadata'; player.setAttribute('aria-label', `Vidéo de ${post.alias}`); }
  const notice = mediaNotice(player, kind, true);
  player.addEventListener('error', () => { player.dataset.loadFailed = 'true'; });
  player.addEventListener(isImage ? 'load' : 'loadeddata', () => { delete player.dataset.loadFailed; });
  player.src = url;
  if (previous) {
    const oldNotice = previous.nextElementSibling;
    if (oldNotice?.classList.contains('media-status')) oldNotice.remove();
    previous.replaceWith(player, notice);
    if (urls.delete(previous.src)) URL.revokeObjectURL(previous.src);
    if (feedback.textContent === `Impossible de charger la ${isImage ? 'photo' : 'vidéo'}.`) feedback.textContent = '';
  } else card.append(player, notice);
}

async function refreshMyPosts({ append = false, changed = false, withdrawn = false } = {}) {
  const session = token;
  const cursor = append ? myPostsCursor : null;
  if (!session || (append && !cursor)) return;
  const revision = ++myPostsRevision;
  const selectedStatus = node('my-posts-filter').value;
  const list = node('my-posts-list');
  const more = node('my-posts-more');
  if (!append) {
    releaseVideos(myVideoUrls);
    list.replaceChildren();
    node('my-posts-count').textContent = '';
    myPostsCursor = null;
    more.hidden = true;
  }
  more.disabled = true;
  node('my-posts-clear-filter').hidden = true;
  node('my-posts-status').textContent = 'Chargement de vos publications…';
  try {
    const params = new URLSearchParams();
    if (selectedStatus) params.set('status', selectedStatus);
    if (cursor) params.set('before', cursor);
    const query = params.toString();
    const result = await request(query ? `/api/my-posts?${query}` : '/api/my-posts');
    if (revision !== myPostsRevision || token !== session) return;
    result.posts.forEach(post => {
      const card = document.createElement('article');
      card.className = 'post';
      const context = postActionContext(post);
      const kind = document.createElement('span');
      kind.className = 'post-category';
      kind.textContent = `${post.is_event ? 'Événement' : post.type === 'professionnel' ? 'Professionnels' : 'Vie locale'}${post.topic ? ` · ${topicLabel(post.topic)}` : ''}${post.category ? ` · ${categoryLabel(post.category)}` : ''}`;
      const state = document.createElement('strong');
      state.textContent = post.status === 'pending' ? 'En attente de validation' : post.status === 'published' ? 'Publiée' : 'Retirée';
      const date = document.createElement('time');
      date.dateTime = post.created_at;
      date.textContent = `Envoyée le ${new Date(post.created_at).toLocaleString('fr-FR')}`;
      const details = document.createElement('p');
      details.textContent = `${post.alias} · ${post.city}\n${formatEventText(post.text, post.event_date)}`;
      card.append(kind, state, date, details);
      const sourceLink = post.is_event ? post.event_link : post.source_link;
      if (sourceLink) {
        const source = document.createElement('p');
        source.textContent = `${post.is_event ? 'Lien proposé' : 'Source proposée'} : ${sourceLink}`;
        card.append(source);
      }
      if (!post.is_event) {
        const reuse = document.createElement('button');
        reuse.type = 'button';
        reuse.className = 'secondary';
        reuse.textContent = 'Reprendre ce texte';
        reuse.setAttribute('aria-label', `Reprendre ce texte — ${context}`);
        reuse.addEventListener('click', () => {
          if (node('post-form').hidden) {
            node('my-posts-status').textContent = 'Vérifiez votre adresse e-mail avant de préparer une nouvelle publication.';
            return;
          }
          if (node('post-form').querySelector('button[type="submit"]').disabled) {
            node('my-posts-status').textContent = 'Attendez la fin de l’envoi avant de reprendre ce texte.';
            return;
          }
          const hasDraft = ['alias', 'city', 'message', 'post-link', 'post-category', 'post-topic'].some(id => node(id).value.trim()) || node('video-file').files.length > 0;
          if (hasDraft && !confirm('Remplacer la saisie en cours dans le formulaire ?')) return;
          node('post-type').value = post.type;
          node('post-category').value = post.category || '';
          node('post-topic').value = post.topic || '';
          node('alias').value = post.alias;
          node('city').value = post.city;
          node('message').value = post.text;
          updateMessageCount();
          node('post-link').value = post.source_link || '';
          node('video-file').value = '';
          clearPostPreview();
          node('post-status').textContent = post.has_video || post.has_image
            ? post.has_image ? 'Texte repris, non envoyé. Sélectionnez à nouveau une photo si vous souhaitez en joindre une.' : 'Texte repris, non envoyé. Sélectionnez à nouveau une vidéo si vous souhaitez en joindre une.'
            : 'Texte repris, non envoyé. Vous pouvez le modifier avant de l’envoyer.';
          node('my-posts-status').textContent = node('post-status').textContent;
          node('message').focus();
        });
        card.append(reuse);
      }
      if (post.has_video) {
        const video = document.createElement('p');
        video.textContent = 'Publication avec vidéo';
        card.append(video);
        if (post.status !== 'removed') {
          const preview = document.createElement('button');
          preview.type = 'button';
          preview.className = 'secondary';
          preview.textContent = 'Voir ma vidéo';
          preview.setAttribute('aria-label', `Voir ma vidéo — ${context}`);
          preview.addEventListener('click', async () => {
            preview.disabled = true;
            try { await showPrivateMedia(post, card, session, myVideoUrls, () => true, 'video', node('my-posts-status')); }
            catch (error) { if (token === session) node('my-posts-status').textContent = error.message; }
            finally { preview.disabled = false; }
          });
          card.append(preview);
        }
      }
      if (post.has_image) {
        const label = document.createElement('p');
        label.textContent = 'Publication avec photo';
        card.append(label);
        if (post.status !== 'removed') {
          const preview = document.createElement('button');
          preview.type = 'button';
          preview.className = 'secondary';
          preview.textContent = 'Voir ma photo';
          preview.setAttribute('aria-label', `Voir ma photo — ${context}`);
          preview.addEventListener('click', async () => {
            preview.disabled = true;
            try { await showPrivateMedia(post, card, session, myVideoUrls, () => true, 'image', node('my-posts-status')); }
            catch (error) { if (token === session) node('my-posts-status').textContent = error.message; }
            finally { preview.disabled = false; }
          });
          card.append(preview);
        }
      }
      if (post.status !== 'removed') {
        const withdraw = document.createElement('button');
        withdraw.type = 'button';
        withdraw.className = 'secondary';
        withdraw.textContent = 'Retirer ma publication';
        withdraw.setAttribute('aria-label', `Retirer ma publication — ${context}`);
        withdraw.addEventListener('click', async () => {
          if (!confirm('Retirer cette publication ? Elle ne sera plus visible et ne pourra pas être republiée.')) return;
          if (document.activeElement === withdraw) node('my-posts-filter').focus();
          withdraw.disabled = true;
          try {
            await request(`/api/my-posts/${post.id}/withdraw`, { method: 'POST', body: {} });
            if (token !== session) return;
            await refreshMyPosts({ withdrawn: true });
            if (token !== session) return;
            if (node('my-favorites').open) refreshFavorites();
            refreshFeed().catch(error => { if (token === session) status(error.message); });
          } catch (error) {
            if (token === session) node('my-posts-status').textContent = error.message;
          } finally { withdraw.disabled = false; }
        });
        card.append(withdraw);
      }
      list.append(card);
    });
    myPostsCursor = result.nextCursor;
    more.hidden = !myPostsCursor;
    const count = list.childElementCount;
    node('my-posts-count').textContent = count
      ? `${count} publication${count === 1 ? '' : 's'} affichée${count === 1 ? '' : 's'}.${myPostsCursor ? ' D’autres publications sont disponibles.' : ''}`
      : '';
    const emptyMessage = list.childElementCount ? '' : selectedStatus
      ? 'Aucune publication dans cet état.' : 'Vous n’avez pas encore envoyé de publication.';
    node('my-posts-clear-filter').hidden = !selectedStatus;
    node('my-posts-status').textContent = [
      withdrawn ? 'Publication retirée.' : '',
      changed ? 'La liste a changé : vos publications ont été actualisées.' : '',
      emptyMessage
    ].filter(Boolean).join(' ');
  } catch (error) {
    if (revision !== myPostsRevision || token !== session) return;
    if (append && error.code === 'changed') return refreshMyPosts({ changed: true });
    node('my-posts-status').textContent = withdrawn
      ? `Publication retirée. Impossible d’actualiser la liste : ${error.message}`
      : append
        ? `Impossible de charger la suite. ${error.message} Les publications affichées restent visibles ; réessayez avec « Afficher plus de mes publications ».`
        : error.message;
  } finally {
    if (revision === myPostsRevision && token === session) more.disabled = false;
  }
}
node('my-posts').addEventListener('toggle', () => { if (node('my-posts').open) refreshMyPosts(); });
node('my-posts-filter').addEventListener('change', () => refreshMyPosts());
node('my-posts-clear-filter').addEventListener('click', () => {
  node('my-posts-filter').value = '';
  node('my-posts-filter').focus();
  refreshMyPosts();
});
node('my-posts-refresh').addEventListener('click', () => refreshMyPosts());
node('my-posts-more').addEventListener('click', () => refreshMyPosts({ append: true }));
['post-view-my-posts', 'event-view-my-posts'].forEach(id => {
  node(id).addEventListener('click', () => {
    const alreadyOpen = node('my-posts').open;
    node('account-details').open = true;
    node('my-posts').open = true;
    if (alreadyOpen) refreshMyPosts();
    node('my-posts').querySelector('summary').focus();
  });
});

async function refreshFavorites({ append = false } = {}) {
  const session = token;
  const cursor = append ? favoritesCursor : null;
  if (!session || (append && !cursor)) return;
  const revision = ++favoritesRevision;
  const version = reactionVersion;
  const followingVersion = followVersion;
  const list = node('favorites-list');
  const more = node('favorites-more');
  if (!append) {
    list.replaceChildren();
    favoritesCursor = null;
    more.hidden = true;
  }
  more.disabled = true;
  node('favorites-status').textContent = 'Chargement de vos favoris…';
  try {
    const result = await request(cursor ? `/api/favorites?before=${encodeURIComponent(cursor)}` : '/api/favorites');
    if (revision !== favoritesRevision || token !== session) return;
    if (version !== reactionVersion || followingVersion !== followVersion) return refreshFavorites();
    result.posts.forEach(post => list.append(postCard(post)));
    favoritesCursor = result.nextCursor;
    more.hidden = !favoritesCursor;
    node('favorites-status').textContent = list.childElementCount ? '' : 'Vous n’avez pas encore de favoris visibles.';
  } catch (error) {
    if (revision === favoritesRevision && token === session) node('favorites-status').textContent = error.message;
  } finally {
    if (revision === favoritesRevision && token === session) more.disabled = false;
  }
}
node('my-favorites').addEventListener('toggle', () => { if (node('my-favorites').open) refreshFavorites(); });
node('favorites-refresh').addEventListener('click', () => refreshFavorites());
node('favorites-more').addEventListener('click', () => refreshFavorites({ append: true }));

async function refreshFollowing({ append = false } = {}) {
  const session = token;
  const revision = ++followingRevision;
  const cursor = append ? followingCursor : '';
  if (!session || (append && !cursor)) return;
  const more = node('following-more');
  more.disabled = true;
  try {
    const result = await request(cursor ? `/api/following?before=${encodeURIComponent(cursor)}` : '/api/following');
    if (revision !== followingRevision || token !== session) return;
    if (!append) node('following-list').replaceChildren();
    node('following-status').textContent = result.follows.length || append ? '' : 'Vous ne suivez encore personne.';
    for (const follow of result.follows) {
      const card = document.createElement('article');
      card.className = 'post';
      const label = document.createElement('strong');
      label.textContent = follow.alias ? `${follow.alias} · ${follow.city}` : 'Compte sans publication visible';
      const remove = button('Ne plus suivre', async () => {
        if (followOperation) return;
        const operation = {};
        followOperation = operation;
        updateFollowControls();
        try {
          await request(`/api/following/${encodeURIComponent(follow.id)}`, { method: 'DELETE' });
          if (token !== session || followOperation !== operation) return;
          followVersion++;
          await Promise.all([refreshFollowing(), refreshFeed(), node('my-favorites').open ? refreshFavorites() : Promise.resolve()]);
        } finally {
          if (followOperation === operation) {
            followOperation = null;
            updateFollowControls();
          }
        }
      }, () => token === session && card.isConnected);
      remove.classList.add('following-remove');
      remove.disabled = Boolean(followOperation);
      remove.setAttribute('aria-label', `Ne plus suivre : ${label.textContent}`);
      card.append(label, remove);
      node('following-list').append(card);
    }
    followingCursor = result.nextCursor;
    more.hidden = !followingCursor;
  } catch (error) {
    if (revision === followingRevision && token === session) node('following-status').textContent = error.message;
  } finally {
    if (revision === followingRevision && token === session) more.disabled = false;
  }
}
node('my-following').addEventListener('toggle', () => { if (node('my-following').open) refreshFollowing(); });
node('following-refresh').addEventListener('click', () => refreshFollowing());
node('following-more').addEventListener('click', () => refreshFollowing({ append: true }));

function updateFollowControls() {
  document.querySelectorAll('.post-follow, .following-remove').forEach(control => { control.disabled = Boolean(followOperation); });
}

function postActionContext(post) {
  const text = Array.from(post.text.replace(/\s+/gu, ' ').trim());
  return `publication de ${post.alias} : ${text.slice(0, 60).join('')}${text.length > 60 ? '…' : ''}`;
}

function followButton(post) {
  const renderedSession = token;
  const control = button(post.following ? 'Suivi' : 'Suivre', async () => {
    if (followOperation) return;
    if (!token) {
      node('account-details').open = true;
      node('email').focus();
      status('Connectez-vous pour suivre une personne.');
      return;
    }
    if (verificationRequired && !emailVerified) {
      node('account-details').open = true;
      node('verify-email').open = true;
      status('Vérifiez votre adresse e-mail avant de suivre une personne.');
      return;
    }
    const session = token;
    const operation = {};
    followOperation = operation;
    updateFollowControls();
    try {
      await request(`/api/posts/${encodeURIComponent(post.id)}/follow`, { method: 'POST', body: { active: !post.following } });
      if (token !== session || followOperation !== operation) return;
      followVersion++;
      status(post.following ? 'Vous ne suivez plus ce compte.' : 'Compte suivi. Retrouvez ses nouvelles dans « Personnes suivies ».');
      await Promise.all([refreshFeed(), node('my-favorites').open ? refreshFavorites() : Promise.resolve(),
        node('my-following').open ? refreshFollowing() : Promise.resolve()]);
    } finally {
      if (followOperation === operation) {
        followOperation = null;
        updateFollowControls();
      }
    }
  }, () => token === renderedSession);
  control.classList.add('post-follow');
  control.title = 'Le suivi concerne ce compte, même si son pseudo change.';
  control.disabled = Boolean(followOperation);
  control.setAttribute('aria-pressed', String(Boolean(post.following)));
  control.setAttribute('aria-label', `${post.following ? 'Ne plus suivre' : 'Suivre'} le compte de ${post.alias}`);
  return control;
}

function updateReactionGroup(group, state) {
  group.dataset.liked = String(state.liked);
  group.dataset.favorite = String(state.favorite);
  group.dataset.likesCount = String(state.likes_count);
  const like = group.querySelector('[data-kind="like"]');
  const favorite = group.querySelector('[data-kind="favorite"]');
  like.setAttribute('aria-pressed', String(state.liked));
  like.textContent = `${state.liked ? '♥' : '♡'} J’aime (${state.likes_count})`;
  like.setAttribute('aria-label', `J’aime (${state.likes_count}) — ${group.dataset.context}`);
  favorite.setAttribute('aria-pressed', String(state.favorite));
  favorite.textContent = state.favorite ? '★ Retirer des favoris' : '☆ Ajouter aux favoris';
  favorite.setAttribute('aria-label', `${state.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'} — ${group.dataset.context}`);
}
function reactionGroup(post) {
  const group = document.createElement('div');
  group.className = 'post-reactions';
  group.dataset.postId = post.id;
  group.dataset.context = postActionContext(post);
  for (const kind of ['like', 'favorite']) {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'secondary';
    control.dataset.kind = kind;
    control.disabled = reactionPending.has(post.id);
    control.addEventListener('click', async () => {
      if (reactionPending.has(post.id)) return;
      if (!token) {
        node('account-details').open = true;
        node('email').focus();
        status('Connectez-vous pour aimer ou enregistrer une publication.');
        return;
      }
      if (verificationRequired && !emailVerified) {
        node('account-details').open = true;
        node('verify-email').open = true;
        status('Vérifiez votre adresse e-mail avant cette action.');
        return;
      }
      const session = token;
      const active = kind === 'like' ? group.dataset.liked !== 'true' : group.dataset.favorite !== 'true';
      const fromFavorites = Boolean(group.closest('#favorites-list'));
      const operation = {};
      reactionPending.set(post.id, operation);
      const controls = [...document.querySelectorAll('.post-reactions')]
        .filter(item => item.dataset.postId === post.id)
        .flatMap(item => [...item.querySelectorAll('button')]);
      controls.forEach(item => { item.disabled = true; });
      try {
        const state = await request(`/api/posts/${post.id}/reaction`, { method: 'POST', body: { kind, active } });
        if (token !== session) return;
        reactionVersion++;
        document.querySelectorAll('.post-reactions').forEach(item => {
          if (item.dataset.postId === post.id) updateReactionGroup(item, state);
        });
        if (kind === 'favorite' && node('my-favorites').open) {
          await refreshFavorites();
          if (!active && fromFavorites && token === session) node('my-favorites').querySelector('summary').focus();
        }
      } catch (error) {
        if (token === session) status(error.message);
      } finally {
        if (reactionPending.get(post.id) === operation) {
          reactionPending.delete(post.id);
          document.querySelectorAll('.post-reactions').forEach(item => {
            if (item.dataset.postId === post.id) item.querySelectorAll('button').forEach(button => { button.disabled = false; });
          });
        }
      }
    });
    group.append(control);
  }
  updateReactionGroup(group, { liked: Boolean(post.liked), favorite: Boolean(post.favorite), likes_count: post.likes_count });
  return group;
}

function mediaNotice(media, kind, canRetry = false) {
  const notice = document.createElement('span');
  notice.className = 'media-status';
  notice.setAttribute('role', 'status');
  media.addEventListener('error', () => {
    notice.textContent = `Impossible d’afficher ${kind === 'image' ? 'la photo' : 'la vidéo'}. Vérifiez votre connexion ou essayez un autre navigateur.${canRetry ? ' Réessayez avec le bouton d’affichage du média.' : ''}`;
  });
  media.addEventListener(kind === 'image' ? 'load' : 'loadeddata', () => { notice.textContent = ''; });
  return notice;
}

function postCard(post, admin = false) {
  const adminSession = admin ? token : '';
  const adminAvailable = () => isAdminSession(adminSession);
  const card = document.createElement('article');
  card.className = 'post';
  const title = document.createElement('strong');
  title.textContent = `${post.alias} · ${post.city}`;
  const content = document.createElement('p');
  content.textContent = formatEventText(post.text, post.event_date);
  const date = document.createElement('small');
  date.textContent = new Date(post.created_at).toLocaleString('fr-FR');
  const category = document.createElement('span');
  category.className = 'post-category';
  category.textContent = `${post.type === 'professionnel' ? 'Professionnels' : 'Vie locale'}${post.event_date ? ' · Événement' : ''}${post.topic ? ` · ${topicLabel(post.topic)}` : ''}${post.category ? ` · ${categoryLabel(post.category)}` : ''}`;
  if (admin) {
    card.append(category, title, content, date);
  } else {
    const avatar = document.createElement('span');
    avatar.className = 'post-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    const initial = Array.from(post.alias.trim())[0]?.toLocaleUpperCase('fr-FR') || '?';
    avatar.textContent = initial;
    if (post.has_profile_photo) {
      const image = document.createElement('img');
      image.alt = '';
      image.src = `/api/posts/${encodeURIComponent(post.id)}/profile-photo`;
      image.addEventListener('error', () => { avatar.textContent = initial; });
      avatar.replaceChildren(image);
    }
    const meta = document.createElement('div');
    meta.className = 'post-meta';
    meta.append(title, date);
    card.append(avatar, meta, category, content);
  }
  if (post.event_link) {
    const link = document.createElement('a');
    link.href = post.event_link;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    link.textContent = admin ? `Lien à vérifier : ${post.event_link}` : 'Voir l’événement (site externe)';
    card.append(link);
  }
  if (post.source_link) {
    const link = document.createElement('a');
    link.href = post.source_link;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    link.textContent = admin ? `Lien à vérifier : ${post.source_link}` : `Voir la source : ${new URL(post.source_link).hostname} (site externe)`;
    card.append(link);
  }
  if (post.has_video) {
    if (admin) {
      card.append(button('Voir la vidéo', async () => {
        await showPrivateMedia(post, card, adminSession, adminVideoUrls, adminAvailable);
      }, adminAvailable));
    } else {
      const player = document.createElement('video');
      player.controls = true;
      player.preload = 'none';
      const notice = mediaNotice(player, 'video');
      player.src = `/api/posts/${post.id}/video`;
      player.setAttribute('aria-label', `Vidéo de ${post.alias}`);
      card.append(player, notice);
    }
  }
  if (post.has_image) {
    if (admin) {
      card.append(button('Voir la photo', async () => {
        await showPrivateMedia(post, card, adminSession, adminVideoUrls, adminAvailable, 'image');
      }, adminAvailable));
    } else {
      const image = document.createElement('img');
      image.loading = 'lazy';
      const notice = mediaNotice(image, 'image');
      image.src = `/api/posts/${post.id}/image`;
      image.alt = `Photo de ${post.alias}`;
      card.append(image, notice);
    }
  }
  if (!admin) {
    const controls = document.createElement('div');
    controls.className = 'post-controls';
    controls.append(reactionGroup(post));
    if (!post.own) controls.append(followButton(post));
    if (post.type === 'local') {
      const cityButton = button(`Voir les nouvelles de ${post.city}`, async () => {
        selectFeedFilter('local');
        setFeedCity(post.city);
        node('local-city').focus();
        await refreshFeed();
      });
      cityButton.classList.add('post-city-button');
      controls.append(cityButton);
    }
    card.append(controls);
  }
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

function updateFeedOverview(state = 'ready') {
  const labels = { tous: 'toutes les publications', suivis: 'personnes suivies', local: 'vie locale', professionnel: 'professionnels' };
  const parts = [`Fil : ${labels[feedFilter]}`];
  if (feedCity) parts.push(`Commune : ${feedCity}`);
  if (feedQuery) parts.push(`Recherche : ${feedQuery}`);
  if (feedCategory) parts.push(`Type : ${node('feed-category').selectedOptions[0].textContent}`);
  if (feedFormat) parts.push(`Format ou sujet : ${node('feed-format').selectedOptions[0].textContent}`);
  if (feedSort === 'oldest') parts.push('Tri : plus anciennes d’abord');
  node('feed-scope').textContent = parts.join(' · ');
  node('reset-feed').hidden = feedFilter === 'tous' && !feedCity && !feedQuery && !feedCategory && !feedFormat && feedSort === 'recent';
  node('feed-count').textContent = state === 'loading' ? 'Chargement des publications…'
    : state === 'error' ? 'Impossible de charger les publications.'
      : `${renderedPostCount} publication${renderedPostCount === 1 ? '' : 's'} affichée${renderedPostCount === 1 ? '' : 's'}${nextCursor ? ' · D’autres publications sont disponibles.' : '.'}`;
}

async function refreshFeed({ append = false } = {}) {
  const revision = ++feedRevision;
  const session = token;
  const version = reactionVersion;
  const followingVersion = followVersion;
  const filter = feedFilter;
  const query = feedQuery;
  const city = feedCity;
  const category = feedCategory;
  const format = feedFormat;
  const sort = feedSort;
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
  updateFeedOverview('loading');
  more.disabled = true;
  let posts, next;
  try {
    const params = new URLSearchParams();
    if (filter === 'suivis') params.set('following', '1');
    else if (filter !== 'tous') params.set('type', filter);
    if (query) params.set('q', query);
    if (city) params.set('city', city);
    if (category) params.set('category', category);
    if (format) params.set('format', format);
    if (sort !== 'recent') params.set('sort', sort);
    if (cursor) params.set('before', cursor);
    const suffix = params.toString();
    ({ posts, nextCursor: next } = await request(suffix ? `/api/posts?${suffix}` : '/api/posts'));
  } catch (error) {
    if (revision !== feedRevision) return;
    if (token !== session) return token ? undefined : refreshFeed();
    if (append && error?.code === 'changed') {
      await refreshFeed();
      if (feedRevision === revision + 1 && token === session) status('Le fil a changé : les nouvelles ont été actualisées.');
      return;
    }
    if (!append) {
      const failure = document.createElement('div');
      failure.className = 'empty-feed';
      const message = document.createElement('p');
      message.textContent = 'Impossible de charger les publications. Vérifiez votre connexion puis réessayez.';
      failure.append(message, button('Réessayer le chargement', async () => {
        node('feed-title').focus({ preventScroll: true });
        await refreshFeed();
      }));
      first.replaceChildren(failure);
    }
    more.disabled = false;
    updateFeedOverview('error');
    throw error;
  }
  if (revision !== feedRevision) return;
  if (token !== session) return token ? undefined : refreshFeed();
  if (version !== reactionVersion || followingVersion !== followVersion) return refreshFeed();
  if (!append) first.replaceChildren();
  if (!append && !posts.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-feed';
    const heading = document.createElement('strong');
    heading.textContent = query || city || category || format ? 'Aucun résultat pour cette recherche' : filter === 'local' ? 'Pas encore de nouvelles locales' : filter === 'suivis' ? 'Aucune nouvelle de personnes suivies' : filter === 'professionnel' ? 'Pas encore de nouvelles professionnelles' : 'Le fil attend ses premières nouvelles';
    const description = document.createElement('p');
    description.textContent = query || city || category || format ? 'Essayez un autre mot, une autre commune ou un autre type.' : filter === 'local'
      ? 'Partagez une nouvelle de votre commune après connexion.'
      : filter === 'suivis' ? 'Suivez une personne depuis une publication pour retrouver ses nouvelles ici.'
        : filter === 'professionnel' ? 'Partagez un projet professionnel après connexion.' : 'Partagez une nouvelle locale ou un projet professionnel après connexion.';
    empty.append(heading, description);
    const actions = document.createElement('div');
    actions.className = 'actions';
    const refreshFromEmpty = async () => {
      node('feed-title').focus({ preventScroll: true });
      await refreshFeed();
    };
    if (format) actions.append(button('Retirer le filtre de format ou sujet', async () => {
      feedFormat = '';
      node('feed-format').value = '';
      await refreshFromEmpty();
    }));
    if (query) actions.append(button('Retirer la recherche', async () => {
      if (node('feed-query').value.trim() === query) node('feed-query').value = '';
      feedQuery = '';
      await refreshFromEmpty();
    }));
    if (city) actions.append(button('Retirer le filtre de commune', async () => {
      const draft = node('local-city').value;
      setFeedCity('');
      if (draft.trim() !== city) node('local-city').value = draft;
      await refreshFromEmpty();
    }));
    if (category) actions.append(button('Retirer le filtre de type de sortie', async () => {
      feedCategory = '';
      node('feed-category').value = '';
      await refreshFromEmpty();
    }));
    if (!query && !city && !category && !format && filter !== 'suivis') {
      actions.append(button('Partager une nouvelle', async () => shareFromFeed()));
    }
    if (actions.childElementCount) empty.append(actions);
    first.append(empty);
  }
  posts.forEach((post, index) => {
    const container = append || index >= 2 ? rest : first;
    if (renderedPostCount && renderedPostCount % 10 === 0) container.append(adPlaceholder());
    const card = postCard(post);
    if (token && (!verificationRequired || emailVerified)) {
      const reportSession = token;
      const available = () => Boolean(reportSession && token === reportSession && (!verificationRequired || emailVerified));
      const report = button('Signaler', async () => {
        const reason = prompt('Pourquoi souhaitez-vous signaler cette publication ?');
        if (reason === null || !available()) return;
        await request(`/api/posts/${post.id}/report`, { method: 'POST', body: { reason } });
        if (available()) status('Signalement transmis à l’administration.');
      }, available);
      report.setAttribute('aria-label', `Signaler — ${postActionContext(post)}`);
      card.querySelector('.post-controls').append(report);
    }
    container.append(card);
    renderedPostCount++;
  });
  nextCursor = next;
  updateFeedOverview();
  more.hidden = !nextCursor;
  more.disabled = false;
  if (next === undefined) status('Cet aperçu est ancien : ouvrez le nouvel aperçu pour afficher toutes les publications.');
}

function isAdminSession(session) {
  return Boolean(session && token === session && role === 'admin' && (!verificationRequired || emailVerified));
}

async function refreshAdmin() {
  if (!token || role !== 'admin' || (verificationRequired && !emailVerified)) return;
  const requestToken = token;
  const revision = ++adminRevision;
  const postsMore = node('moderation-more');
  const reportsMore = node('reports-more');
  postsMore.disabled = true;
  reportsMore.disabled = true;
  let result;
  try {
    result = await request('/api/admin/posts');
  } catch (error) {
    if (revision === adminRevision && token === requestToken && role === 'admin') {
      postsMore.disabled = false;
      reportsMore.disabled = false;
      throw error;
    }
    return;
  }
  if (revision !== adminRevision || token !== requestToken || role !== 'admin') return;
  adminVideoUrls.forEach(url => URL.revokeObjectURL(url));
  adminVideoUrls.clear();
  node('moderation').replaceChildren();
  node('reports').replaceChildren();
  if (!result.posts.length) node('moderation').textContent = 'Aucune publication à afficher.';
  if (!result.reports.length) node('reports').textContent = 'Aucun signalement en attente.';
  renderAdminPosts(result.posts);
  renderAdminReports(result.reports);
  adminPostsCursor = result.nextPostsCursor || null;
  adminReportsCursor = result.nextReportsCursor || null;
  postsMore.hidden = !adminPostsCursor;
  reportsMore.hidden = !adminReportsCursor;
  postsMore.disabled = false;
  reportsMore.disabled = false;
  await refreshProfileModeration();
}

async function refreshProfileModeration({ append = false } = {}) {
  const session = token;
  if (!isAdminSession(session) || (append && !profileAdminCursor)) return;
  const revision = ++profileAdminRevision;
  const cursor = append ? profileAdminCursor : '';
  const more = node('profile-moderation-more');
  more.disabled = true;
  try {
    const result = await request(cursor ? `/api/admin/profile-photos?after=${encodeURIComponent(cursor)}` : '/api/admin/profile-photos');
    if (revision !== profileAdminRevision || !isAdminSession(session)) return;
    if (!append) {
      releaseVideos(profileAdminUrls);
      node('profile-moderation').replaceChildren();
    }
    if (!append && !result.photos.length) node('profile-moderation').textContent = 'Aucune photo de profil à examiner.';
    for (const photo of result.photos) {
      const card = document.createElement('article');
      card.className = 'post';
      const description = document.createElement('p');
      description.textContent = `${photo.alias || 'Compte sans publication'} · ${photo.status === 'pending' ? 'En attente de validation' : 'Photo validée'} · ${new Date(photo.created_at).toLocaleString('fr-FR')}`;
      card.append(description);
      const available = () => isAdminSession(session) && card.isConnected;
      card.append(button('Voir la photo', async () => {
        if (card.querySelector('img')) return;
        const blob = await privateProfileImage(`/api/admin/profile-photos/${encodeURIComponent(photo.id)}`, session);
        if (!available()) return;
        const image = document.createElement('img');
        image.alt = 'Photo de profil à examiner';
        image.src = URL.createObjectURL(blob);
        profileAdminUrls.add(image.src);
        card.append(image);
      }, available));
      if (photo.status === 'pending') card.append(button('Valider la photo', async () => {
        await request(`/api/admin/profile-photos/${encodeURIComponent(photo.id)}`, { method: 'POST', body: { action: 'publish' } });
        if (!available()) return;
        status('Photo de profil validée.');
        await Promise.all([refreshProfileModeration(), refreshFeed()]);
      }, available));
      card.append(button(photo.status === 'pending' ? 'Refuser la photo' : 'Retirer la photo', async () => {
        if (!confirm('Retirer cette photo de profil ?')) return;
        await request(`/api/admin/profile-photos/${encodeURIComponent(photo.id)}`, { method: 'POST', body: { action: 'remove' } });
        if (!available()) return;
        status('Photo de profil retirée.');
        await Promise.all([refreshProfileModeration(), refreshFeed()]);
      }, available));
      node('profile-moderation').append(card);
    }
    profileAdminCursor = result.nextCursor;
    more.hidden = !profileAdminCursor;
  } finally {
    if (revision === profileAdminRevision && isAdminSession(session)) more.disabled = false;
  }
}

node('profile-moderation-more').addEventListener('click', () => refreshProfileModeration({ append: true }).catch(error => status(error.message)));

function renderAdminPosts(posts) {
  const session = token;
  const available = () => isAdminSession(session);
  posts.forEach(post => {
    const card = postCard(post, true);
    const state = document.createElement('p');
    state.textContent = post.status === 'pending' ? 'En attente de validation' : 'Publiée';
    card.append(state);
    if (post.status === 'pending') card.append(button('Valider', async () => {
      await request(`/api/admin/posts/${post.id}`, { method: 'POST', body: { action: 'publish' } });
      if (!available()) return;
      status('Publication validée.');
      await Promise.all([refreshAdmin(), refreshFeed()]);
    }, available));
    card.append(button('Retirer', async () => {
      if (!confirm('Retirer cette publication ?')) return;
      await request(`/api/admin/posts/${post.id}`, { method: 'POST', body: { action: 'remove' } });
      if (!available()) return;
      status('Publication retirée.');
      await Promise.all([refreshAdmin(), refreshFeed()]);
      if (available() && node('my-favorites').open) await refreshFavorites();
    }, available));
    node('moderation').append(card);
  });
}

function renderAdminReports(reports) {
  const session = token;
  const available = () => isAdminSession(session);
  reports.forEach(report => {
    const card = document.createElement('article');
    card.className = 'post';
    const content = document.createElement('p');
    content.textContent = `Message : ${formatEventText(report.text, report.event_date)}\nMotif : ${report.reason}`;
    card.append(content, button('Marquer comme traité', async () => {
      await request(`/api/admin/reports/${report.id}`, { method: 'POST', body: {} });
      if (!available()) return;
      status('Signalement marqué comme traité.');
      await refreshAdmin();
    }, available));
    node('reports').append(card);
  });
}

async function moreAdmin(kind) {
  const posts = kind === 'posts';
  const cursor = posts ? adminPostsCursor : adminReportsCursor;
  const control = node(posts ? 'moderation-more' : 'reports-more');
  if (!token || role !== 'admin' || !cursor || control.disabled) return;
  const session = token;
  const revision = adminRevision;
  control.disabled = true;
  try {
    const url = posts ? `/api/admin/posts?before=${encodeURIComponent(cursor)}`
      : `/api/admin/reports?after=${encodeURIComponent(cursor)}`;
    const result = await request(url);
    if (revision !== adminRevision || token !== session || role !== 'admin') return;
    if (posts) {
      renderAdminPosts(result.posts);
      adminPostsCursor = result.nextPostsCursor;
      control.hidden = !adminPostsCursor;
    } else {
      renderAdminReports(result.reports);
      adminReportsCursor = result.nextCursor;
      control.hidden = !adminReportsCursor;
    }
  } catch (error) {
    if (revision === adminRevision && token === session && role === 'admin') status(error.message);
  } finally {
    if (revision === adminRevision && token === session && role === 'admin') control.disabled = false;
  }
}

node('moderation-more').addEventListener('click', () => moreAdmin('posts'));
node('reports-more').addEventListener('click', () => moreAdmin('reports'));

async function authenticate(url) {
  const result = await request(url, { method: 'POST', body: { email: node('email').value, password: node('password').value } });
  token = result.token; role = result.user.role;
  emailAvailable = result.user.emailAvailable;
  emailVerified = result.user.emailVerified;
  verificationRequired = result.user.verificationRequired;
  node('password').value = '';
  node('recovery-request-form').reset();
  node('recovery-reset-form').reset();
  clearConfirmationError('recovery-confirm', 'recovery-confirm-error');
  node('recovery').open = false;
  updateSession();
  status('Connexion au réseau local réussie.');
}

let authenticationPending = false;
async function submitAuthentication(url) {
  const form = node('account-form');
  if (authenticationPending || !form.reportValidity()) return;
  authenticationPending = true;
  const controls = form.querySelectorAll('input, button');
  controls.forEach(control => { control.disabled = true; });
  status(url === '/api/register' ? 'Création du compte en cours…' : 'Connexion en cours…');
  let authenticated = false;
  try {
    await authenticate(url);
    authenticated = true;
  }
  catch (error) { status(error.message); }
  finally {
    controls.forEach(control => { control.disabled = false; });
    authenticationPending = false;
  }
  if (authenticated) {
    const revision = sessionRevision;
    await Promise.all([refreshFeed(), refreshAdmin()]).catch(error => {
      if (sessionRevision === revision) status(error.message);
    });
  }
}
node('account-form').addEventListener('submit', event => {
  event.preventDefault();
  submitAuthentication('/api/login');
});
node('register').addEventListener('click', () => submitAuthentication('/api/register'));
node('send-verification').addEventListener('click', async () => {
  if (verificationSendOperation || verificationCheckOperation) return;
  const operation = {};
  const requestToken = token;
  verificationSendOperation = operation;
  updateVerificationControls();
  status('Envoi du code en cours…');
  try {
    await request('/api/email/send', { method: 'POST', body: {} });
    if (token === requestToken) status('Code envoyé. Vérifiez votre boîte e-mail.');
  } catch (error) {
    if (token === requestToken) status(error.message);
  } finally {
    if (verificationSendOperation === operation) {
      verificationSendOperation = null;
      updateVerificationControls();
    }
  }
});
node('verification-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (verificationSendOperation || verificationCheckOperation) return;
  const requestToken = token;
  const operation = {};
  verificationCheckOperation = operation;
  updateVerificationControls();
  status('Vérification du code en cours…');
  try {
    await request('/api/email/verify', { method: 'POST', body: { code: node('verification-code').value.trim() } });
    if (token !== requestToken) return;
    emailVerified = true;
    node('verification-form').reset();
    updateSession();
    status('Adresse e-mail vérifiée.');
    await Promise.all([refreshFeed(), refreshAdmin()]);
  } catch (error) {
    if (token === requestToken) status(error.message);
  } finally {
    if (verificationCheckOperation === operation) {
      verificationCheckOperation = null;
      updateVerificationControls();
    }
  }
});
node('recovery-request-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (recoveryRequestOperation || recoveryResetOperation) return;
  const operation = {};
  const email = node('recovery-email').value;
  recoveryRequestOperation = operation;
  updateRecoveryControls();
  status('Demande de code en cours…');
  try {
    await request('/api/password/request', { method: 'POST', body: { email } });
    if (recoveryRequestOperation !== operation) return;
    status(node('recovery-email').value === email
      ? 'Si un compte vérifié correspond, un code sera envoyé à cette adresse.'
      : 'Si un compte vérifié correspond à l’adresse précédente, un code sera envoyé. Votre nouvelle adresse est conservée.');
  } catch (error) {
    if (recoveryRequestOperation === operation) status(error.message);
  } finally {
    if (recoveryRequestOperation === operation) {
      recoveryRequestOperation = null;
      updateRecoveryControls();
    }
  }
});
node('recovery-reset-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (recoveryRequestOperation || recoveryResetOperation) return;
  if (!node('recovery-email').reportValidity()) return;
  if (node('recovery-password').value !== node('recovery-confirm').value) {
    showConfirmationError('recovery-confirm', 'recovery-confirm-error');
    return;
  }
  const operation = {};
  const values = {
    email: node('recovery-email').value, code: node('recovery-code').value,
    newPassword: node('recovery-password').value, confirm: node('recovery-confirm').value
  };
  recoveryResetOperation = operation;
  updateRecoveryControls();
  status('Réinitialisation du mot de passe en cours…');
  try {
    await request('/api/password/reset', { method: 'POST', body: {
      email: values.email, code: values.code.trim(), newPassword: values.newPassword
    } });
    if (recoveryResetOperation !== operation) return;
    const changed = node('recovery-email').value !== values.email || node('recovery-code').value !== values.code ||
      node('recovery-password').value !== values.newPassword || node('recovery-confirm').value !== values.confirm;
    if (!changed) {
      node('recovery-reset-form').reset();
      node('recovery-request-form').reset();
      clearConfirmationError('recovery-confirm', 'recovery-confirm-error');
      node('recovery').open = false;
    }
    status(changed ? 'Mot de passe réinitialisé pour la demande précédente. Votre nouvelle saisie est conservée.'
      : 'Mot de passe réinitialisé. Connectez-vous avec le nouveau.');
  } catch (error) {
    if (recoveryResetOperation === operation) status(error.message);
  } finally {
    if (recoveryResetOperation === operation) {
      recoveryResetOperation = null;
      updateRecoveryControls();
    }
  }
});
node('logout').addEventListener('click', async () => {
  if (logoutOperation) return;
  const unsent = ['alias', 'city', 'message', 'post-link', 'post-category', 'post-topic', 'event-alias', 'event-title', 'event-city', 'event-date', 'event-time',
    'event-description', 'event-link', 'event-category', 'service-title', 'service-city', 'service-description'].some(id => node(id).value.trim()) ||
    node('video-file').files.length > 0 || node('event-file').files.length > 0 || node('profile-photo-file').files.length > 0;
  if (unsent && !confirm('Les saisies non envoyées seront effacées de cet onglet. Les brouillons enregistrés restent dans votre compte. Se déconnecter ?')) return;
  const operation = {};
  const requestToken = token;
  logoutOperation = operation;
  node('logout').disabled = true;
  try {
    await request('/api/logout', { method: 'POST', body: {} });
    if (logoutOperation !== operation || token !== requestToken) return;
    token = ''; role = ''; updateSession();
    status('Déconnexion effectuée.');
    const revision = sessionRevision;
    await refreshFeed().catch(error => {
      if (sessionRevision === revision) status(error.message);
    });
  } catch (error) {
    if (logoutOperation === operation && token === requestToken) status(error.message);
  } finally {
    if (logoutOperation === operation) {
      logoutOperation = null;
      node('logout').disabled = false;
    }
  }
});
node('password-change-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (passwordChangeOperation) return;
  if (node('new-password').value !== node('confirm-password').value) {
    showConfirmationError('confirm-password', 'confirm-password-error');
    return;
  }
  clearCurrentPasswordError();
  const requestToken = token;
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  const operation = {};
  const currentPassword = node('current-password').value;
  passwordChangeOperation = operation;
  submit.disabled = true;
  try {
    await request('/api/account/password', { method: 'POST', body: {
      currentPassword, newPassword: node('new-password').value
    } });
    if (passwordChangeOperation !== operation || token !== requestToken) return;
    token = ''; role = ''; updateSession();
    status('Mot de passe modifié. Reconnectez-vous avec le nouveau.');
    const revision = sessionRevision;
    await refreshFeed().catch(error => {
      if (sessionRevision === revision) status(error.message);
    });
  } catch (error) {
    if (passwordChangeOperation === operation && token === requestToken) {
      if (error.code === 'invalid_credentials') {
        if (node('current-password').value === currentPassword) {
          node('current-password-error').textContent = error.message;
          node('current-password-error').hidden = false;
          node('current-password').setAttribute('aria-invalid', 'true');
          node('current-password').setAttribute('aria-describedby', 'current-password-error');
          status(error.message);
        } else {
          status('Le mot de passe actuel envoyé précédemment est incorrect. Votre nouvelle saisie est conservée.');
        }
      } else {
        status(error.message);
      }
    }
  } finally {
    if (passwordChangeOperation === operation) {
      passwordChangeOperation = null;
      submit.disabled = false;
    }
  }
});
function clearPostPreview() {
  node('post-remove-media').hidden = !node('video-file').files.length;
  if (postPreviewUrl) URL.revokeObjectURL(postPreviewUrl);
  postPreviewUrl = '';
  ['post-preview-image', 'post-preview-player'].forEach(id => {
    node(id).hidden = true;
    node(id).removeAttribute('src');
  });
  node('post-preview-result').hidden = true;
  node('post-preview-video').hidden = true;
  node('post-preview-link').hidden = true;
  node('post-preview-media-error').hidden = true;
  ['post-preview-author', 'post-preview-type', 'post-preview-text', 'post-preview-video', 'post-preview-link', 'post-preview-media-error']
    .forEach(id => { node(id).textContent = ''; });
}
node('post-remove-media').addEventListener('click', () => {
  node('video-file').value = '';
  clearPostPreview();
  node('post-status').textContent = node('post-form').querySelector('button[type="submit"]').disabled
    ? 'Fichier retiré de la saisie. Un envoi déjà commencé ne peut pas être annulé ici.'
    : 'Photo ou vidéo retirée de la saisie.';
  node('video-file').focus();
});
function mediaType(file) {
  if (file.size > 20 * 1024 * 1024) throw new Error('Fichier trop volumineux (20 Mo maximum).');
  const contentType = file.type || (/\.webm$/i.test(file.name) ? 'video/webm' : /\.mp4$/i.test(file.name) ? 'video/mp4'
    : /\.jpe?g$/i.test(file.name) ? 'image/jpeg' : /\.png$/i.test(file.name) ? 'image/png' : /\.webp$/i.test(file.name) ? 'image/webp' : '');
  if (!['video/webm', 'video/mp4', 'image/jpeg', 'image/png', 'image/webp'].includes(contentType)) throw new Error('Choisissez une photo JPEG, PNG ou WebP, ou une vidéo WebM ou MP4.');
  return contentType;
}
function showSelectedMedia(file, prefix, setUrl, currentUrl) {
  const contentType = mediaType(file);
  const id = `${prefix}-preview-${contentType.startsWith('image/') ? 'image' : 'player'}`;
  const previous = node(id);
  const media = previous.cloneNode(false);
  previous.replaceWith(media);
  const url = URL.createObjectURL(file);
  setUrl(url);
  media.addEventListener('error', () => {
    if (currentUrl() !== url || node(id) !== media) return;
    media.hidden = true;
    node(`${prefix}-preview-media-error`).textContent = 'Impossible d’afficher ce fichier sur cet appareil. Vérifiez le fichier ou choisissez-en un autre.';
    node(`${prefix}-preview-media-error`).hidden = false;
  }, { once: true });
  media.src = url;
  media.hidden = false;
}
node('message').addEventListener('input', updateMessageCount);
updateMessageCount();
function invalidatePostPreview(event) {
  if (event.target !== node('post-idea-append')) clearPostPreview();
}
node('post-form').addEventListener('input', invalidatePostPreview);
node('post-form').addEventListener('change', invalidatePostPreview);
node('post-ideas').addEventListener('click', event => {
  const choice = event.target.closest('button[data-post-idea]');
  if (!choice) return;
  const message = node('message');
  const append = node('post-idea-append').checked && Boolean(message.value);
  if (!append && message.value === choice.textContent) {
    message.focus();
    return;
  }
  const result = append ? `${message.value}\n\n${choice.textContent}` : choice.textContent;
  if (result.length > message.maxLength) {
    const excess = result.length - message.maxLength;
    node('post-status').textContent = `Cette question dépasse la limite de 500 caractères. Raccourcissez votre texte de ${excess} caractère${excess > 1 ? 's' : ''} avant de l’ajouter.`;
    message.focus();
    return;
  }
  if (!append && message.value && !confirm('Remplacer le message en cours par cette idée ?')) return;
  message.value = result;
  message.dispatchEvent(new Event('input', { bubbles: true }));
  node('post-status').textContent = 'Idée copiée dans votre message. Modifiez-la si vous le souhaitez avant de l’envoyer.';
  message.focus();
});
node('post-preview').addEventListener('click', () => {
  clearPostPreview();
  if (!node('post-form').reportValidity()) return;
  const invalid = ['alias', 'city', 'message'].find(id => !node(id).value.trim());
  if (invalid) {
    status('Renseignez le pseudo, la commune et le message.');
    node(invalid).focus();
    return;
  }
  node('post-preview-author').textContent = `${node('alias').value.trim()} · ${node('city').value.trim()}`;
  node('post-preview-type').textContent = `${node('post-type').value === 'professionnel' ? 'Professionnels' : 'Vie locale'}${node('post-topic').value ? ` · ${topicLabel(node('post-topic').value)}` : ''}${node('post-category').value ? ` · ${categoryLabel(node('post-category').value)}` : ''}`;
  node('post-preview-text').textContent = node('message').value.trim();
  const link = node('post-link').value;
  node('post-preview-link').hidden = !link;
  node('post-preview-link').textContent = link ? `Lien à vérifier : ${link}` : '';
  const file = node('video-file').files[0];
  if (file) {
    try { showSelectedMedia(file, 'post', url => { postPreviewUrl = url; }, () => postPreviewUrl); }
    catch (error) { node('post-status').textContent = error.message; return; }
  }
  node('post-status').textContent = '';
  node('post-preview-video').hidden = !file;
  node('post-preview-video').textContent = file ? `Fichier sélectionné : ${file.name} (vérifié après l’envoi)` : '';
  node('post-preview-result').hidden = false;
  node('post-preview-result').focus();
});
node('post-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  if (postSubmitOperation || submit.disabled) return;
  const operation = {};
  postSubmitOperation = operation;
  submit.disabled = true;
  node('post-status').textContent = 'Envoi en cours…';
  const session = token;
  const metadata = { alias: node('alias').value, city: node('city').value, text: node('message').value, type: node('post-type').value, link: node('post-link').value, category: node('post-category').value, topic: node('post-topic').value };
  const file = node('video-file').files[0];
  try {
    if (file) {
      const contentType = mediaType(file);
      await submitForModeration(contentType.startsWith('image/') ? '/api/images' : '/api/videos', { method: 'POST', file, contentType, metadata });
    } else {
      await submitForModeration('/api/posts', { method: 'POST', body: metadata });
    }
    if (token !== session) return;
    const changed = node('alias').value !== metadata.alias || node('city').value !== metadata.city ||
      node('message').value !== metadata.text || node('post-type').value !== metadata.type ||
      node('post-link').value !== metadata.link || node('post-category').value !== metadata.category || node('post-topic').value !== metadata.topic ||
      node('video-file').files[0] !== file;
    if (!changed) {
      node('message').value = '';
      updateMessageCount();
      node('video-file').value = '';
      node('post-link').value = '';
      node('post-category').value = '';
      node('post-topic').value = '';
      clearPostPreview();
    }
    const message = `Message envoyé à la modération. Il n’est pas encore public.${changed ? ' Votre nouvelle saisie est conservée.' : ''}`;
    node('post-status').textContent = message;
    status(message);
    if (node('my-posts').open) refreshMyPosts();
    refreshAdmin().catch(error => status(error.message));
  } catch (error) {
    if (token !== session) return;
    node('post-status').textContent = error.message;
    status(error.message);
  } finally {
    if (postSubmitOperation === operation) {
      postSubmitOperation = null;
      submit.disabled = false;
    }
  }
});
node('event-account-link').addEventListener('click', () => { node('account-details').open = true; });
function openEventFormFromHash() {
  if (location.hash === '#event-submit') node('event-submit').open = true;
}
window.addEventListener('hashchange', openEventFormFromHash);
openEventFormFromHash();
function clearEventPreview() {
  node('event-remove-media').hidden = !node('event-file').files.length;
  if (eventPreviewUrl) URL.revokeObjectURL(eventPreviewUrl);
  eventPreviewUrl = '';
  ['event-preview-image', 'event-preview-player'].forEach(id => {
    node(id).hidden = true;
    node(id).removeAttribute('src');
  });
  node('event-preview-result').hidden = true;
  ['event-preview-title', 'event-preview-date', 'event-preview-author', 'event-preview-description', 'event-preview-link', 'event-preview-media', 'event-preview-media-error']
    .forEach(id => { node(id).textContent = ''; });
  node('event-preview-link').hidden = true;
  node('event-preview-media').hidden = true;
  node('event-preview-media-error').hidden = true;
}
node('event-remove-media').addEventListener('click', () => {
  node('event-file').value = '';
  clearEventPreview();
  node('event-status').textContent = node('event-form').querySelector('button[type="submit"]').disabled
    ? 'Fichier retiré de la saisie. Un envoi déjà commencé ne peut pas être annulé ici.'
    : 'Photo ou vidéo retirée de la saisie.';
  node('event-file').focus();
});
node('event-form').addEventListener('input', clearEventPreview);
node('event-form').addEventListener('change', clearEventPreview);
node('event-description').addEventListener('input', updateEventDescriptionCount);
updateEventDescriptionCount();
node('event-preview').addEventListener('click', () => {
  clearEventPreview();
  const form = node('event-form');
  if (!form.reportValidity()) return;
  const invalid = ['event-alias', 'event-title', 'event-city', 'event-description'].find(id => !node(id).value.trim());
  if (invalid) {
    node('event-status').textContent = 'Renseignez le pseudo, le titre, la commune et la description.';
    node(invalid).focus();
    return;
  }
  node('event-status').textContent = '';
  node('event-preview-title').textContent = node('event-title').value.trim();
  const date = node('event-date').value.split('-').reverse().join('/');
  node('event-preview-date').textContent = `Date : ${date}${node('event-time').value ? ` à ${node('event-time').value}` : ''}`;
  node('event-preview-author').textContent = `${node('event-alias').value.trim()} · ${node('event-city').value.trim()}${node('event-category').value ? ` · ${categoryLabel(node('event-category').value)}` : ''}`;
  node('event-preview-description').textContent = node('event-description').value.trim();
  const link = node('event-link').value.trim();
  node('event-preview-link').textContent = link ? `Lien proposé : ${link}` : '';
  node('event-preview-link').hidden = !link;
  const file = node('event-file').files[0];
  if (file) {
    try { showSelectedMedia(file, 'event', url => { eventPreviewUrl = url; }, () => eventPreviewUrl); }
    catch (error) { node('event-status').textContent = error.message; return; }
    node('event-preview-media').textContent = `Fichier sélectionné : ${file.name} (vérifié après l’envoi)`;
    node('event-preview-media').hidden = false;
  }
  node('event-preview-result').hidden = false;
  node('event-preview-result').focus();
});
node('event-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  if (eventSubmitOperation || submit.disabled) return;
  const operation = {};
  eventSubmitOperation = operation;
  submit.disabled = true;
  node('event-status').textContent = 'Envoi en cours…';
  const session = token;
  const values = {
    alias: node('event-alias').value, city: node('event-city').value,
    title: node('event-title').value, date: node('event-date').value,
    time: node('event-time').value, description: node('event-description').value, link: node('event-link').value, category: node('event-category').value
  };
  const file = node('event-file').files[0];
  try {
    if (file) {
      const contentType = mediaType(file);
      await submitForModeration('/api/events/media', { method: 'POST', file, contentType, metadata: values });
    } else await submitForModeration('/api/events', { method: 'POST', body: values });
    if (token !== session) return;
    const changed = Object.entries(values).some(([field, value]) => node(`event-${field}`).value !== value) || node('event-file').files[0] !== file;
    if (!changed) {
      form.reset();
      updateEventDescriptionCount();
      clearEventPreview();
    }
    node('event-status').textContent = `Annonce envoyée à la modération. Elle n’est pas encore publique.${changed ? ' Votre nouvelle saisie est conservée.' : ''}`;
    if (node('my-posts').open) refreshMyPosts();
    refreshAdmin().catch(error => status(error.message));
  } catch (error) {
    if (token !== session) return;
    node('event-status').textContent = error.message;
  } finally {
    if (eventSubmitOperation === operation) {
      eventSubmitOperation = null;
      submit.disabled = false;
    }
  }
});
node('refresh-feed').addEventListener('click', () => refreshFeed().catch(error => status(error.message)));
node('load-more').addEventListener('click', () => refreshFeed({ append: true }).catch(error => status(error.message)));
node('refresh-admin').addEventListener('click', () => refreshAdmin().catch(error => status(error.message)));
node('search-nav').addEventListener('click', event => {
  event.preventDefault();
  node('feed-tools').open = true;
  node('feed-query').focus();
});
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
node('feed-category').addEventListener('change', () => {
  feedCategory = node('feed-category').value;
  refreshFeed().catch(error => status(error.message));
});
node('feed-format').addEventListener('change', () => {
  feedFormat = node('feed-format').value;
  refreshFeed().catch(error => status(error.message));
});
node('feed-sort').addEventListener('change', () => {
  feedSort = node('feed-sort').value;
  refreshFeed().catch(error => status(error.message));
});
node('reset-feed').addEventListener('click', () => {
  node('feed-query').value = '';
  feedQuery = '';
  feedCategory = '';
  node('feed-category').value = '';
  feedFormat = '';
  node('feed-format').value = '';
  feedSort = 'recent';
  node('feed-sort').value = 'recent';
  selectFeedFilter('tous');
  refreshFeed().catch(error => status(error.message));
});
function setFeedCity(city) {
  feedCity = city.trim();
  node('local-city').value = feedCity;
  node('city-status').textContent = feedCity ? `Commune : ${feedCity}` : 'Toutes les communes';
}

function selectFeedFilter(filter) {
  feedFilter = filter;
  node('local-intro').hidden = feedFilter !== 'local';
  node('local-city-form').hidden = feedFilter !== 'local';
  if (feedFilter !== 'local') setFeedCity('');
  document.querySelectorAll('.feed-filter').forEach(item => {
    const active = item.dataset.filter === filter;
    item.classList.toggle('active', active);
    item.setAttribute('aria-pressed', String(active));
  });
}
document.querySelectorAll('.feed-filter').forEach(element => element.addEventListener('click', () => {
  if (element.dataset.filter === 'suivis' && !token) {
    node('account-details').open = true;
    node('email').focus();
    status('Connectez-vous pour voir les personnes suivies.');
    return;
  }
  selectFeedFilter(element.dataset.filter);
  refreshFeed().catch(error => status(error.message));
}));
node('local-city-form').addEventListener('submit', event => {
  event.preventDefault();
  setFeedCity(node('local-city').value);
  refreshFeed().catch(error => status(error.message));
});
node('clear-city').addEventListener('click', () => {
  setFeedCity('');
  refreshFeed().catch(error => status(error.message));
});
function openComposer() {
  node('account-details').open = true;
  if (!token) {
    status('Connectez-vous au compte du réseau pour partager une nouvelle.');
    node('email').focus();
  } else if (verificationRequired && !emailVerified) {
    if (emailAvailable) {
      node('verify-email').open = true;
      node('send-verification').focus();
    } else {
      node('verification-notice').focus();
    }
  } else {
    node('alias').focus();
  }
}
function postFormHasDraft() {
  return ['alias', 'city', 'message', 'post-link', 'post-category', 'post-topic'].some(id => node(id).value.trim()) || node('video-file').files.length > 0;
}
node('share-local').addEventListener('click', () => {
  if (node('post-type').value !== 'local') {
    const hasDraft = postFormHasDraft();
    if (hasDraft && !confirm('Changer l’espace de votre nouvelle en cours pour « Vie locale » ?')) {
      node('post-status').textContent = 'Votre nouvelle et son espace sont conservés.';
      openComposer();
      return;
    }
    node('post-type').value = 'local';
    clearPostPreview();
    if (hasDraft) node('post-status').textContent = 'Espace « Vie locale » sélectionné ; votre saisie est conservée.';
  }
  openComposer();
});
function shareFromFeed() {
  if (!postFormHasDraft() && ['local', 'professionnel'].includes(feedFilter)) {
    node('post-type').value = feedFilter;
    clearPostPreview();
  }
  openComposer();
}
node('share-feed').addEventListener('click', shareFromFeed);
node('share-exchange').addEventListener('click', () => {
  const hasDraft = node('post-type').value !== 'local' ||
    ['message', 'post-link', 'post-category', 'post-topic'].some(id => node(id).value.trim()) || node('video-file').files.length > 0;
  if (!hasDraft) {
    node('post-topic').value = 'troc';
  }
  node('post-status').textContent = hasDraft
    ? 'Votre saisie est conservée. Pour un troc ou un don, choisissez ce sujet avant l’envoi.'
    : 'Rédigez votre message de troc ou de don ; il sera vérifié avant affichage.';
  openComposer();
});
function invalidateServicePreview() {
  node('service-preview-result').hidden = true;
  node('service-preview-feedback').textContent = '';
  updateServicePostCount();
  updateServiceDraftEditStatus();
}
function servicePostMessage() {
  const kind = node('service-kind').value === 'offer' ? 'Service proposé' : 'Service recherché';
  return `${kind} : ${node('service-title').value.trim()}\n${node('service-description').value.trim()}`;
}
function updateServicePostCount() {
  node('service-post-count').textContent = `Texte préparé pour le fil : ${servicePostMessage().length} / ${node('message').maxLength} caractères`;
}
node('service-preview-form').addEventListener('input', invalidateServicePreview);
node('service-preview-form').addEventListener('change', invalidateServicePreview);
updateServicePostCount();
node('service-preview-form').addEventListener('submit', event => {
  event.preventDefault();
  const fields = ['service-title', 'service-city', 'service-description'];
  const invalid = fields.find(id => !node(id).value.trim());
  if (invalid) {
    node('service-preview-feedback').textContent = 'Renseignez le titre, la commune et la description.';
    node('service-preview-result').hidden = true;
    node(invalid).focus();
    return;
  }
  node('service-preview-feedback').textContent = '';
  node('service-preview-kind').textContent = node('service-kind').value === 'offer' ? 'Service proposé' : 'Service recherché';
  node('service-preview-title').textContent = node('service-title').value.trim();
  node('service-preview-city').textContent = node('service-city').value.trim();
  node('service-preview-description').textContent = node('service-description').value.trim();
  node('service-preview-result').hidden = false;
});
node('service-prepare-post').addEventListener('click', () => {
  if (node('service-preview-result').hidden) return;
  const message = servicePostMessage();
  if (message.length > node('message').maxLength) {
    const excess = message.length - node('message').maxLength;
    node('service-preview-feedback').textContent = `Le texte préparé dépasse 500 caractères. Retirez ${excess} caractère${excess > 1 ? 's' : ''} du titre ou de la description avant de préparer la nouvelle.`;
    node('service-description').focus();
    return;
  }
  const hasDraft = ['city', 'message', 'post-link', 'post-category', 'post-topic'].some(id => node(id).value.trim()) || node('video-file').files.length > 0;
  if (hasDraft && !confirm('Remplacer la nouvelle en cours de rédaction ?')) return;
  const alias = node('alias').value;
  node('post-form').reset();
  clearPostPreview();
  node('alias').value = alias;
  node('city').value = node('service-city').value.trim();
  node('post-topic').value = 'service';
  node('message').value = message;
  updateMessageCount();
  node('post-status').textContent = 'Nouvelle préparée, non envoyée. Ajoutez votre pseudo et envoyez-la à la modération.';
  openComposer();
});
node('service-preview-clear').addEventListener('click', () => {
  if (serviceDraftHasChanges() && !confirm('Effacer la saisie non enregistrée ? Le brouillon enregistré, s’il existe, sera conservé.')) return;
  clearServicePreview();
  updateServiceDraftEditStatus();
  node('service-kind').focus();
});
function clearServicePreview() {
  node('service-preview-form').reset();
  updateServicePostCount();
  node('service-preview-feedback').textContent = '';
  node('service-preview-result').hidden = true;
  ['service-preview-kind', 'service-preview-title', 'service-preview-city', 'service-preview-description']
    .forEach(id => { node(id).textContent = ''; });
}
function updateDraftControls() {
  node('service-draft-controls').hidden = !token;
  node('service-preview-fields').disabled = serviceDraftBusy;
  node('service-draft-load').disabled = serviceDraftBusy;
  node('service-draft-save').disabled = serviceDraftBusy || serviceDraftRevision === undefined;
  node('service-draft-delete').disabled = serviceDraftBusy || !serviceDraftRevision;
}
function serviceDraftValues() {
  return {
    kind: node('service-kind').value, title: node('service-title').value,
    city: node('service-city').value, description: node('service-description').value
  };
}
function serviceDraftHasChanges() {
  const values = serviceDraftValues();
  return serviceDraftSavedSnapshot === null
    ? values.kind !== 'offer' || Boolean(values.title.trim() || values.city.trim() || values.description.trim())
    : JSON.stringify(values) !== serviceDraftSavedSnapshot;
}
function updateServiceDraftEditStatus() {
  if (!token || serviceDraftBusy || serviceDraftRevision === undefined) return;
  node('service-draft-status').textContent = serviceDraftHasChanges()
    ? 'Saisie modifiée, non enregistrée. Le brouillon enregistré reste inchangé s’il existe.'
    : serviceDraftSavedSnapshot === null
      ? 'Aucun brouillon enregistré. Vous pouvez en créer un.'
      : 'La saisie correspond au brouillon enregistré.';
}
async function draftAction(message, action) {
  const session = token;
  if (!session || serviceDraftBusy) return;
  serviceDraftBusy = true;
  updateDraftControls();
  node('service-draft-status').textContent = message;
  try { await action(session); }
  catch (error) {
    if (token === session) node('service-draft-status').textContent = error.message;
  } finally {
    if (token === session) {
      serviceDraftBusy = false;
      updateDraftControls();
    }
  }
}
node('service-draft-load').addEventListener('click', () => {
  if (serviceDraftHasChanges() && !confirm('Charger le brouillon peut remplacer votre saisie actuelle. Continuer ?')) return;
  draftAction('Chargement du brouillon…', async session => {
    const { draft } = await request('/api/service-draft');
    if (token !== session) return;
    serviceDraftRevision = draft ? draft.revision : null;
    if (draft) {
      node('service-kind').value = draft.kind;
      node('service-title').value = draft.title;
      node('service-city').value = draft.city;
      node('service-description').value = draft.description;
      updateServicePostCount();
      node('service-preview-result').hidden = true;
    }
    serviceDraftSavedSnapshot = draft ? JSON.stringify(serviceDraftValues()) : null;
    node('service-draft-status').textContent = draft
      ? 'Brouillon chargé. Il reste privé et correspond à la saisie.'
      : 'Aucun brouillon enregistré. Vous pouvez en créer un.';
  });
});
node('service-draft-save').addEventListener('click', () => {
  if (!node('service-preview-form').reportValidity()) return;
  draftAction('Enregistrement du brouillon…', async session => {
    const values = serviceDraftValues();
    const { revision } = await request('/api/service-draft', { method: 'PUT', body: {
      ...values, revision: serviceDraftRevision
    } });
    if (token !== session) return;
    serviceDraftRevision = revision;
    serviceDraftSavedSnapshot = JSON.stringify(values);
    node('service-draft-status').textContent = 'Brouillon privé enregistré sur cet ordinateur, sans publication.';
  });
});
node('service-draft-delete').addEventListener('click', () => {
  const consequence = serviceDraftHasChanges()
    ? 'Votre saisie modifiée et son aperçu seront conservés.'
    : 'La saisie et son aperçu seront aussi effacés de cet onglet.';
  if (!confirm(`Supprimer le brouillon enregistré ? ${consequence} Des copies peuvent subsister dans les sauvegardes.`)) return;
  draftAction('Suppression du brouillon…', async session => {
    await request('/api/service-draft', { method: 'DELETE', body: { revision: serviceDraftRevision } });
    if (token !== session) return;
    const changed = serviceDraftHasChanges();
    serviceDraftRevision = null;
    serviceDraftSavedSnapshot = null;
    if (!changed) clearServicePreview();
    node('service-draft-status').textContent = changed
      ? 'Brouillon enregistré supprimé. Votre saisie non enregistrée est conservée.'
      : 'Brouillon enregistré supprimé.';
  });
});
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
const initialSessionRevision = sessionRevision;
request('/api/status').then(result => {
  if (sessionRevision !== initialSessionRevision) return;
  emailAvailable = result.emailAvailable;
  verificationRequired = result.verificationRequired;
  updateSession();
}).catch(error => {
  if (sessionRevision === initialSessionRevision) status(error.message);
});
refreshFeed().catch(error => status(error.message));
