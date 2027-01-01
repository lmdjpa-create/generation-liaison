const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy'
];
const GOOGLE_PERSONAL_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly'
];

function configuration() {
  const { GOOGLE_CALENDAR_CLIENT_ID, GOOGLE_CALENDAR_CLIENT_SECRET, GOOGLE_CALENDAR_REDIRECT_URI,
    CALENDAR_TOKEN_ENCRYPTION_KEY } = process.env;
  const keyIsValid = typeof CALENDAR_TOKEN_ENCRYPTION_KEY === 'string' &&
    /^[a-f0-9]{64}$/i.test(CALENDAR_TOKEN_ENCRYPTION_KEY);
  return {
    clientId: GOOGLE_CALENDAR_CLIENT_ID || '',
    clientSecret: GOOGLE_CALENDAR_CLIENT_SECRET || '',
    redirectUri: GOOGLE_CALENDAR_REDIRECT_URI || '',
    encryptionKey: keyIsValid ? Buffer.from(CALENDAR_TOKEN_ENCRYPTION_KEY, 'hex') : null
  };
}

function isConfigured() {
  const config = configuration();
  return Boolean(config.clientId && config.clientSecret && config.redirectUri && config.encryptionKey);
}

function isPersonalConfigured() {
  const config = configuration();
  return Boolean(config.clientId && config.clientSecret && config.encryptionKey &&
    process.env.GOOGLE_PERSONAL_CALENDAR_REDIRECT_URI);
}

function assertConfigured() {
  if (!isConfigured()) {
    throw new Error('La connexion Google Calendar n’est pas encore configurée par l’administrateur.');
  }
}

function assertPersonalConfigured() {
  const config = configuration();
  if (!config.clientId || !config.clientSecret || !config.encryptionKey ||
      !process.env.GOOGLE_PERSONAL_CALENDAR_REDIRECT_URI) {
    throw new Error('La connexion Google personnelle n’est pas encore configurée.');
  }
}

function authorizationUrl(state) {
  assertConfigured();
  const config = configuration();
  const url = new URL(GOOGLE_AUTH_URL);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: GOOGLE_CALENDAR_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state
  });
  return url.toString();
}

function personalAuthorizationUrl(state) {
  assertPersonalConfigured();
  const { GOOGLE_PERSONAL_CALENDAR_REDIRECT_URI: redirectUri } = process.env;
  if (!redirectUri) throw new Error('La connexion Google personnelle n’est pas encore configurée.');
  const url = new URL(GOOGLE_AUTH_URL);
  url.search = new URLSearchParams({
    client_id: configuration().clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_PERSONAL_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent select_account',
    state
  });
  return url.toString();
}

async function postToken(parameters) {
  const config = configuration();
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      ...parameters
    })
  });
  const result = await response.json();
  if (!response.ok || result.error) {
    throw new Error('Google Calendar n’a pas autorisé cette opération. Vérifiez la connexion et les paramètres OAuth.');
  }
  return result;
}

async function exchangeAuthorizationCode(code) {
  assertConfigured();
  const config = configuration();
  const result = await postToken({
    code,
    redirect_uri: config.redirectUri,
    grant_type: 'authorization_code'
  });
  if (typeof result.refresh_token !== 'string' || !result.refresh_token) {
    throw new Error('Google n’a pas fourni de jeton de renouvellement. Reconnectez l’agenda en autorisant l’accès demandé.');
  }
  return result.refresh_token;
}

async function exchangePersonalAuthorizationCode(code) {
  assertPersonalConfigured();
  const { GOOGLE_PERSONAL_CALENDAR_REDIRECT_URI: redirectUri } = process.env;
  if (!redirectUri) throw new Error('La connexion Google personnelle n’est pas encore configurée.');
  const result = await postToken({ code, redirect_uri: redirectUri, grant_type: 'authorization_code' });
  const granted = typeof result.scope === 'string' ? result.scope.split(/\s+/) : [];
  if (typeof result.refresh_token !== 'string' || !result.refresh_token ||
      typeof result.access_token !== 'string' || !result.access_token ||
      !GOOGLE_PERSONAL_SCOPES.every(scope => granted.includes(scope))) {
    throw new Error('Google n’a pas accordé tous les accès nécessaires à l’agenda personnel.');
  }
  const response = await fetch(GOOGLE_USERINFO_URL, {
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${result.access_token}` }
  });
  if (!response.ok) throw new Error('Impossible de vérifier le compte Google connecté.');
  const identity = await response.json();
  if (typeof identity?.sub !== 'string' || !identity.sub.trim() || identity.sub.length > 255) {
    throw new Error('Google n’a pas confirmé l’identité du compte connecté.');
  }
  return { subject: identity.sub, refreshToken: result.refresh_token };
}

async function getAccessToken(refreshToken) {
  assertConfigured();
  return refreshAccessToken(refreshToken);
}

async function getPersonalAccessToken(refreshToken) {
  assertPersonalConfigured();
  return refreshAccessToken(refreshToken);
}

async function refreshAccessToken(refreshToken) {
  const result = await postToken({
    refresh_token: refreshToken,
    grant_type: 'refresh_token'
  });
  if (typeof result.access_token !== 'string' || !result.access_token) {
    throw new Error('Google Calendar n’a pas fourni de jeton d’accès.');
  }
  return result.access_token;
}

function encryptCalendarSecret(secret) {
  const { encryptionKey } = configuration();
  if (!encryptionKey) throw new Error('Le chiffrement des secrets d’agenda n’est pas configuré.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    encrypted.toString('base64url')
  ].join('.');
}

function decryptCalendarSecret(encryptedToken) {
  const { encryptionKey } = configuration();
  if (!encryptionKey) throw new Error('Le chiffrement des secrets d’agenda n’est pas configuré.');
  const parts = encryptedToken.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Le secret d’agenda enregistré est invalide.');
  }
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(parts[1], 'base64url'));
  decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(parts[3], 'base64url')),
    decipher.final()
  ]).toString('utf8');
}

async function calendarRequest(path, accessToken, options = {}) {
  const response = await fetch(`${GOOGLE_CALENDAR_API}${path}`, {
    ...options,
    signal: options.signal || AbortSignal.timeout(10000),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers
    }
  });
  if (!response.ok) {
    if ([404, 410].includes(response.status) && options.allowMissing) return null;
    const error = new Error(`Google Calendar a refusé la requête (HTTP ${response.status}).`);
    error.status = response.status;
    throw error;
  }
  if (response.status === 204) return null;
  return response.json();
}

async function getBusyIntervals(accessToken, start, end) {
  const result = await calendarRequest('/freeBusy', accessToken, {
    method: 'POST',
    body: JSON.stringify({
      timeMin: start.toISOString(),
      timeMax: end.toISOString(),
      items: [{ id: 'primary' }]
    })
  });
  const errors = result.calendars?.primary?.errors;
  if (errors?.length || !result.calendars?.primary) {
    throw new Error('Impossible de lire les disponibilités de l’agenda Google principal.');
  }
  return result.calendars.primary.busy.map(interval => ({
    start: new Date(interval.start),
    end: new Date(interval.end)
  }));
}

async function listPersonalCalendars(accessToken) {
  const calendars = [];
  const seenPages = new Set();
  const seenIds = new Set();
  let pageToken;
  for (;;) {
    const params = new URLSearchParams({ maxResults: '250', showHidden: 'true' });
    if (pageToken) params.set('pageToken', pageToken);
    const result = await calendarRequest(`/users/me/calendarList?${params}`, accessToken);
    if (!Array.isArray(result?.items) ||
        (result.nextPageToken !== undefined &&
         (typeof result.nextPageToken !== 'string' || !result.nextPageToken))) {
      throw new Error('La liste des agendas Google est incomplète ou invalide.');
    }
    for (const item of result.items) {
      if (!item || typeof item.id !== 'string' || !item.id ||
          typeof item.accessRole !== 'string' || !item.accessRole || item.deleted || seenIds.has(item.id)) {
        throw new Error('Un agenda Google de la liste est invalide ou dupliqué.');
      }
      seenIds.add(item.id);
      calendars.push({
        id: item.id,
        name: typeof item.summaryOverride === 'string' && item.summaryOverride.trim()
          ? item.summaryOverride : typeof item.summary === 'string' ? item.summary : null,
        timeZone: typeof item.timeZone === 'string' ? item.timeZone : null,
        primary: item.primary === true,
        hidden: item.hidden === true,
        accessRole: item.accessRole,
        canSync: ['owner', 'writer'].includes(item.accessRole)
      });
    }
    if (!result.nextPageToken) return calendars;
    if (seenPages.has(result.nextPageToken)) {
      throw new Error('Google Calendar a renvoyé un jeton de pagination déjà utilisé.');
    }
    seenPages.add(result.nextPageToken);
    pageToken = result.nextPageToken;
  }
}

async function listPersonalEventsPage(accessToken, calendarId, { pageToken, syncToken } = {}) {
  if (typeof calendarId !== 'string' || !calendarId.trim()) {
    throw new TypeError('L’agenda Google à lire est obligatoire.');
  }
  for (const token of [pageToken, syncToken]) {
    if (token !== undefined && (typeof token !== 'string' || !token)) {
      throw new TypeError('Le jeton de pagination ou de synchronisation Google est invalide.');
    }
  }
  const params = new URLSearchParams({
    maxResults: '2500',
    singleEvents: 'false',
    showDeleted: 'true',
    showHiddenInvitations: 'true'
  });
  if (pageToken !== undefined) params.set('pageToken', pageToken);
  if (syncToken !== undefined) params.set('syncToken', syncToken);
  const result = await calendarRequest(
    `/calendars/${encodeURIComponent(calendarId)}/events?${params}`, accessToken
  );
  const validToken = value => typeof value === 'string' && value.length > 0;
  if (!Array.isArray(result?.items) ||
      (result.nextPageToken !== undefined && !validToken(result.nextPageToken)) ||
      (result.nextSyncToken !== undefined && !validToken(result.nextSyncToken)) ||
      Boolean(result.nextPageToken) === Boolean(result.nextSyncToken)) {
    throw new Error('La page d’événements Google est incomplète ou invalide.');
  }
  return {
    events: result.items,
    accessRole: typeof result.accessRole === 'string' ? result.accessRole : null,
    nextPageToken: result.nextPageToken || null,
    nextSyncToken: result.nextSyncToken || null
  };
}

async function stagePersonalEvents(accessToken, calendarId, stagePage, { syncToken } = {}) {
  if (typeof stagePage !== 'function') {
    throw new TypeError('La sauvegarde temporaire des événements Google est obligatoire.');
  }
  const seenPageTokens = new Set();
  let pageToken;
  for (;;) {
    const page = await listPersonalEventsPage(accessToken, calendarId, { pageToken, syncToken });
    if (page.nextPageToken && seenPageTokens.has(page.nextPageToken)) {
      throw new Error('Google Calendar a renvoyé un jeton de pagination déjà utilisé.');
    }
    // The caller must stage pages separately and publish them only after this function returns.
    await stagePage(page.events, { accessRole: page.accessRole });
    if (page.nextSyncToken) return page.nextSyncToken;
    seenPageTokens.add(page.nextPageToken);
    pageToken = page.nextPageToken;
  }
}

function personalCalendarEventsPath(calendarId) {
  if (typeof calendarId !== 'string' || !calendarId.trim()) {
    throw new TypeError('L’agenda Google est obligatoire.');
  }
  return `/calendars/${encodeURIComponent(calendarId)}/events`;
}

function personalEventPath(calendarId, eventId) {
  if (typeof eventId !== 'string' || !eventId.trim()) {
    throw new TypeError('L’agenda et l’événement Google sont obligatoires.');
  }
  return `${personalCalendarEventsPath(calendarId)}/${encodeURIComponent(eventId)}`;
}

function isPersonalEventVersion(etag) {
  return typeof etag === 'string' && /^"[\x21\x23-\x7e\x80-\xff]+"$/.test(etag);
}

function assertPersonalEventVersion(etag) {
  if (!isPersonalEventVersion(etag)) {
    throw new TypeError('La version précise de l’événement Google est obligatoire.');
  }
}

function validatePersonalEventResult(result, eventId) {
  if (!result || result.id !== eventId) {
    throw new Error('Google n’a pas confirmé l’identité de l’événement.');
  }
  assertPersonalEventVersion(result.etag);
  return result;
}

function assertPersonalCreationIdentity(eventId, syncId) {
  if (typeof eventId !== 'string' || !/^[0-9a-v]{5,1024}$/.test(eventId) ||
      typeof syncId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(syncId)) {
    throw new TypeError('Les identifiants de l’événement personnel sont invalides.');
  }
}

function validatePersonalCreatedEvent(result, eventId, syncId) {
  assertPersonalCreationIdentity(eventId, syncId);
  validatePersonalEventResult(result, eventId);
  if (result.extendedProperties?.private?.generationLiaisonPersonalSyncId !== syncId ||
      result.visibility !== 'private' || result.status !== 'confirmed') {
    throw new Error('Google n’a pas confirmé le lien privé de l’événement.');
  }
  return result;
}

async function createPersonalEvent(accessToken, calendarId, details) {
  const path = personalCalendarEventsPath(calendarId);
  if (!details || typeof details !== 'object' || Array.isArray(details) ||
      Object.keys(details).some(key => !['eventId', 'syncId', 'title', 'start', 'end'].includes(key))) {
    throw new TypeError('Les informations de l’événement personnel sont invalides.');
  }
  const { eventId, syncId, title, start, end } = details;
  assertPersonalCreationIdentity(eventId, syncId);
  if (typeof title !== 'string' || !title.trim() || Array.from(title).length > 120 ||
      !(start instanceof Date) || !Number.isFinite(start.getTime()) ||
      !(end instanceof Date) || !Number.isFinite(end.getTime()) || end <= start ||
      start.getUTCFullYear() < 1 || start.getUTCFullYear() > 9999 ||
      end.getUTCFullYear() < 1 || end.getUTCFullYear() > 9999) {
    throw new TypeError('Les informations de l’événement personnel sont invalides.');
  }
  const result = await calendarRequest(path, accessToken, {
    method: 'POST',
    body: JSON.stringify({
      id: eventId,
      summary: title,
      visibility: 'private',
      start: { dateTime: start.toISOString() },
      end: { dateTime: end.toISOString() },
      extendedProperties: { private: { generationLiaisonPersonalSyncId: syncId } }
    })
  });
  return validatePersonalCreatedEvent(result, eventId, syncId);
}

async function getPersonalEvent(accessToken, calendarId, eventId) {
  const result = await calendarRequest(personalEventPath(calendarId, eventId), accessToken);
  return validatePersonalEventResult(result, eventId);
}

async function patchPersonalEvent(accessToken, calendarId, eventId, etag, changes) {
  const path = personalEventPath(calendarId, eventId);
  assertPersonalEventVersion(etag);
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) ||
      !Object.keys(changes).length ||
      Object.keys(changes).some(key => !['summary', 'start', 'end'].includes(key))) {
    throw new TypeError('Les modifications de l’événement Google sont invalides.');
  }
  if (Object.hasOwn(changes, 'summary') && typeof changes.summary !== 'string') {
    throw new TypeError('Le titre de l’événement Google est invalide.');
  }
  for (const field of ['start', 'end']) {
    if (!Object.hasOwn(changes, field)) continue;
    const time = changes[field];
    if (!time || typeof time !== 'object' || Array.isArray(time) ||
        Object.keys(time).some(key => !['date', 'dateTime', 'timeZone'].includes(key)) ||
        (typeof time.date === 'string') === (typeof time.dateTime === 'string') ||
        Object.values(time).some(value => typeof value !== 'string' || !value)) {
      throw new TypeError('La date de l’événement Google est invalide.');
    }
  }
  const result = await calendarRequest(`${path}?conferenceDataVersion=1&supportsAttachments=true`, accessToken, {
    method: 'PATCH',
    headers: { 'If-Match': etag },
    body: JSON.stringify(changes)
  });
  return validatePersonalEventResult(result, eventId);
}

async function deletePersonalEvent(accessToken, calendarId, eventId, etag, { confirmed } = {}) {
  const path = personalEventPath(calendarId, eventId);
  assertPersonalEventVersion(etag);
  if (confirmed !== true) throw new TypeError('La suppression de l’événement Google doit être confirmée.');
  return calendarRequest(path, accessToken, {
    method: 'DELETE',
    headers: { 'If-Match': etag }
  });
}

async function createHoldEvent(accessToken, { start, end, bookingId }) {
  const result = await calendarRequest('/calendars/primary/events?sendUpdates=none', accessToken, {
    method: 'POST',
    body: JSON.stringify({
      summary: 'Demande de rendez-vous — Génération Liaison (en attente)',
      description: `Créneau temporairement réservé dans Génération Liaison. Référence : ${bookingId}.`,
      start: { dateTime: start.toISOString() },
      end: { dateTime: end.toISOString() },
      transparency: 'opaque',
      extendedProperties: { private: { generationLiaisonBookingId: bookingId } }
    })
  });
  if (!result.id) throw new Error('Google Calendar n’a pas confirmé le blocage temporaire du créneau.');
  return result.id;
}

async function confirmHoldEvent(accessToken, eventId, requesterEmail) {
  await calendarRequest(`/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`, accessToken, {
    method: 'PATCH',
    body: JSON.stringify({
      summary: 'Rendez-vous — Génération Liaison',
      description: 'Rendez-vous confirmé depuis Génération Liaison.',
      attendees: [{ email: requesterEmail }]
    })
  });
}

async function deleteHoldEvent(accessToken, eventId) {
  return calendarRequest(
    `/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=none`,
    accessToken,
    { method: 'DELETE', allowMissing: true }
  );
}

async function getPlanningEvent(accessToken, eventId) {
  return calendarRequest(`/calendars/primary/events/${encodeURIComponent(eventId)}`, accessToken, {
    allowMissing: true
  });
}

async function hasOtherBusyEvents(accessToken, start, end, excludedEventId) {
  const seenTokens = new Set();
  let pageToken;
  for (let page = 0; page < 100; page++) {
    const params = new URLSearchParams({
      timeMin: start.toISOString(),
      timeMax: end.toISOString(),
      singleEvents: 'true',
      showDeleted: 'false',
      showHiddenInvitations: 'true',
      maxResults: '2500',
      fields: 'nextPageToken,items(id,status,transparency)'
    });
    if (pageToken) params.set('pageToken', pageToken);
    const result = await calendarRequest(`/calendars/primary/events?${params}`, accessToken);
    if (!Array.isArray(result?.items)) {
      throw new Error('Impossible de vérifier les événements de l’agenda Google principal.');
    }
    for (const event of result.items) {
      if (!event?.id) throw new Error('Événement Google incomplet : vérification impossible.');
      if (event.id !== excludedEventId && event.status !== 'cancelled' && event.transparency !== 'transparent') {
        return true;
      }
    }
    pageToken = result.nextPageToken;
    if (!pageToken) return false;
    if (typeof pageToken !== 'string' || seenTokens.has(pageToken)) {
      throw new Error('Pagination Google Calendar invalide.');
    }
    seenTokens.add(pageToken);
  }
  throw new Error('Trop d’événements Google pour vérifier le créneau.');
}

async function createPlanningEvent(accessToken, { eventId, syncId, start, end }) {
  return calendarRequest('/calendars/primary/events?sendUpdates=none', accessToken, {
    method: 'POST',
    body: JSON.stringify({
      id: eventId,
      summary: 'Rendez-vous — Génération Liaison',
      visibility: 'private',
      transparency: 'opaque',
      start: { dateTime: start.toISOString() },
      end: { dateTime: end.toISOString() },
      extendedProperties: { private: { generationLiaisonSyncId: syncId } }
    })
  });
}

async function updatePlanningEvent(accessToken, eventId, etag, { start, end }) {
  if (!etag) throw new Error('La version de l’événement Google est absente.');
  return calendarRequest(`/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=none`, accessToken, {
    method: 'PATCH',
    headers: { 'If-Match': etag },
    body: JSON.stringify({
      status: 'confirmed',
      visibility: 'private',
      start: { dateTime: start.toISOString() },
      end: { dateTime: end.toISOString() }
    })
  });
}

async function deletePlanningEvent(accessToken, eventId, etag) {
  if (!etag) throw new Error('La version de l’événement Google est absente.');
  return calendarRequest(`/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=none`, accessToken, {
    method: 'DELETE',
    headers: { 'If-Match': etag },
    allowMissing: true
  });
}

module.exports = {
  assertPersonalEventVersion,
  isPersonalEventVersion,
  authorizationUrl,
  personalAuthorizationUrl,
  confirmHoldEvent,
  createHoldEvent,
  createPersonalEvent,
  createPlanningEvent,
  decryptCalendarSecret,
  decryptRefreshToken: decryptCalendarSecret,
  deleteHoldEvent,
  deletePersonalEvent,
  deletePlanningEvent,
  encryptCalendarSecret,
  encryptRefreshToken: encryptCalendarSecret,
  exchangeAuthorizationCode,
  exchangePersonalAuthorizationCode,
  getAccessToken,
  getPersonalAccessToken,
  getBusyIntervals,
  getPersonalEvent,
  hasOtherBusyEvents,
  getPlanningEvent,
  listPersonalCalendars,
  listPersonalEventsPage,
  patchPersonalEvent,
  stagePersonalEvents,
  updatePlanningEvent,
  validatePersonalCreatedEvent,
  isPersonalConfigured,
  isConfigured
};
