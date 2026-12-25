const LIAISON_CACHE = 'generation-liaison-shell-v3';
const LIAISON_SHELL = [
  '/app-mobile.html',
  '/centre-aide.html',
  '/centre-aide.js',
  '/manifest.webmanifest',
  '/language.js',
  '/logo-generation-liaison.jpg',
  '/apple-touch-icon.png',
  '/pwa-icon-192.png',
  '/pwa-icon-512.png',
  '/pwa-icon-512-maskable.png',
  '/accessibility.css',
  '/accessibility-controls.js',
  '/presentation.css',
  '/help-bubbles.js',
  '/geolocation-client.js',
  '/qr-client.js',
  '/push-client.js'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(LIAISON_CACHE).then(cache => cache.addAll(LIAISON_SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith('generation-liaison-shell-') && key !== LIAISON_CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (!LIAISON_SHELL.includes(url.pathname)) return;
  event.respondWith((async () => {
    let response;
    try {
      response = await fetch(event.request);
    } catch (error) {
      const cached = await caches.open(LIAISON_CACHE).then(cache => cache.match(url.pathname));
      if (cached) return cached;
      throw error;
    }
    if (response.ok && response.type === 'basic' && !url.search) {
      try {
        const cache = await caches.open(LIAISON_CACHE);
        await cache.put(url.pathname, response.clone());
      } catch (error) {
        console.warn('Unable to update the offline shell.', error);
      }
    }
    return response;
  })());
});

self.addEventListener('push', event => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }
  const emergencyAlert = payload.notificationType === 'emergency_alert' ||
    payload.title === 'Alerte d’urgence' ||
    /^Alerte d’urgence : appel au (15|18|112) demandé$/.test(payload.title || '');
  const safetyCheck = payload.notificationType === 'wellbeing_safety_check' ||
    payload.title === 'Vérification de sécurité sans réponse';
  const english = payload.language === 'en';
  const title = emergencyAlert
    ? english ? 'Emergency alert' : 'Alerte d’urgence'
    : safetyCheck
      ? english ? 'Unanswered safety check' : 'Vérification de sécurité sans réponse'
      : 'Génération Liaison';
  event.waitUntil(self.registration.showNotification(title, {
    body: english
      ? 'Sign in to the app to view this notification.'
      : 'Connectez-vous à l’application pour consulter cette notification.',
    data: payload.data || { url: '/app-mobile.html' }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL('/app-mobile.html', self.location.origin);
  const notificationId = event.notification.data?.notificationId;
  if (notificationId) target.searchParams.set('notification', notificationId);
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    const existing = clients.find(client => {
      const url = new URL(client.url);
      return url.origin === target.origin && url.pathname === target.pathname;
    });
    if (existing) {
      existing.postMessage({ type: 'notification-opened', notificationId });
      return existing.focus();
    }
    return self.clients.openWindow(target.href);
  }));
});
