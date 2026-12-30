const { isValidIsoDate } = require('./directory');

const graphOrigin = 'https://graph.microsoft.com';

function validOutlookUtcTime(value, hasSuffix) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,7})?(Z)?$/.exec(value);
  return Boolean(match && !match[1].startsWith('0000-') && isValidIsoDate(match[1]) &&
    Boolean(match[2]) === hasSuffix);
}

function compareOutlookUtcTimes(first, second) {
  if (!validOutlookUtcTime(first, false) || !validOutlookUtcTime(second, false)) {
    throw new TypeError('Les dates UTC Outlook sont invalides.');
  }
  const sortable = value => value.slice(0, 19) + (value.length > 19 ? value.slice(20) : '').padEnd(7, '0');
  const left = sortable(first);
  const right = sortable(second);
  return left < right ? -1 : left > right ? 1 : 0;
}

function validateAccessToken(accessToken) {
  if (typeof accessToken !== 'string' || !accessToken || /\s/.test(accessToken)) {
    throw new TypeError('Le jeton Outlook est obligatoire.');
  }
}

function validateId(value, label) {
  if (typeof value !== 'string' || !value.trim() || value === '.' || value === '..') {
    throw new TypeError(`${label} Outlook est obligatoire.`);
  }
}

function nextPageUrl(value, expectedPath) {
  if (typeof value !== 'string' || !value || value !== value.trim()) {
    throw new Error('Le lien de pagination Outlook est invalide.');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Le lien de pagination Outlook est invalide.');
  }
  if (url.origin !== graphOrigin || url.username || url.password || url.hash || url.pathname !== expectedPath) {
    throw new Error('Le lien de pagination Outlook ne correspond pas à cet agenda.');
  }
  const allowed = new Set(['$skiptoken', '$skip', '$top']);
  const seen = new Set();
  for (const [key, token] of url.searchParams) {
    if (!allowed.has(key) || !token || seen.has(key)) {
      throw new Error('Le lien de pagination Outlook contient des paramètres inattendus.');
    }
    seen.add(key);
  }
  if (!seen.has('$skiptoken') && !seen.has('$skip')) {
    throw new Error('Le lien de pagination Outlook ne contient pas de continuation.');
  }
  return url.href;
}

async function stageOutlookPages({ accessToken, path, stagePage, kind, transform, immutableIds }) {
  validateAccessToken(accessToken);
  if (typeof stagePage !== 'function') {
    throw new TypeError('La sauvegarde temporaire Outlook est obligatoire.');
  }
  let url = `${graphOrigin}${path}`;
  const seenPages = new Set();
  const seenIds = new Set();
  for (;;) {
    if (seenPages.has(url)) throw new Error('Outlook a renvoyé un lien de pagination déjà utilisé.');
    seenPages.add(url);
    const headers = { Authorization: `Bearer ${accessToken}` };
    if (immutableIds) headers.Prefer = 'IdType="ImmutableId"';
    const response = await fetch(url, { headers, redirect: 'error' });
    if (response.status !== 200) {
      const error = new Error(`Microsoft Graph a refusé la requête (HTTP ${response.status}).`);
      error.status = response.status;
      throw error;
    }
    const result = await response.json();
    if (!result || typeof result !== 'object' || Array.isArray(result) || !Array.isArray(result.value) ||
        Object.hasOwn(result, '@odata.deltaLink')) {
      throw new Error('La page Outlook est incomplète ou invalide.');
    }
    const items = result.value.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item) ||
          typeof item.id !== 'string' || !item.id.trim() || seenIds.has(item.id)) {
        throw new Error(`Un ${kind} Outlook est invalide ou dupliqué.`);
      }
      seenIds.add(item.id);
      return transform(item);
    });
    const next = Object.hasOwn(result, '@odata.nextLink')
      ? nextPageUrl(result['@odata.nextLink'], path) : null;
    if (next && seenPages.has(next)) throw new Error('Outlook a renvoyé un lien de pagination déjà utilisé.');
    await stagePage(items);
    if (!next) return;
    url = next;
  }
}

async function stageOutlookEvents(accessToken, calendarId, stagePage) {
  validateId(calendarId, 'L’agenda');
  return stageOutlookPages({
    accessToken, path: `/v1.0/me/calendars/${encodeURIComponent(calendarId)}/events`,
    stagePage, kind: 'événement', transform: event => event, immutableIds: true
  });
}

async function stageOutlookCalendars(accessToken, stagePage) {
  return stageOutlookPages({
    accessToken, path: '/v1.0/me/calendars', stagePage, kind: 'agenda', immutableIds: false,
    transform(calendar) {
      for (const field of ['canEdit', 'canViewPrivateItems', 'isDefaultCalendar']) {
        if (calendar[field] !== undefined && calendar[field] !== null && typeof calendar[field] !== 'boolean') {
          throw new Error('Les autorisations d’un agenda Outlook sont invalides.');
        }
      }
      if (calendar.name !== undefined && calendar.name !== null && typeof calendar.name !== 'string') {
        throw new Error('Le nom d’un agenda Outlook est invalide.');
      }
      return {
        id: calendar.id,
        name: calendar.name ?? null,
        canEdit: calendar.canEdit ?? null,
        canViewPrivateItems: calendar.canViewPrivateItems ?? null,
        isDefaultCalendar: calendar.isDefaultCalendar ?? null
      };
    }
  });
}

async function getOutlookEvent(accessToken, calendarId, eventId, query) {
  validateAccessToken(accessToken);
  validateId(calendarId, 'L’agenda');
  validateId(eventId, 'L’événement');
  const url = new URL(`${graphOrigin}/v1.0/me/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`);
  if (query) {
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  }
  const response = await fetch(url.href, {
    headers: { Authorization: `Bearer ${accessToken}`, Prefer: 'IdType="ImmutableId"' },
    redirect: 'error'
  });
  if (response.status !== 200) {
    const error = new Error(`Microsoft Graph a refusé la requête (HTTP ${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

async function readOutlookSeriesChanges(accessToken, calendarId, seriesId) {
  const series = await getOutlookEvent(accessToken, calendarId, seriesId, {
    '$select': 'id,type,changeKey,cancelledOccurrences,exceptionOccurrences',
    '$expand': 'exceptionOccurrences'
  });
  if (!series || typeof series !== 'object' || Array.isArray(series) ||
      series.id !== seriesId || series.type !== 'seriesMaster' ||
      typeof series.changeKey !== 'string' || !series.changeKey.trim() ||
      !Array.isArray(series.cancelledOccurrences) || !Array.isArray(series.exceptionOccurrences) ||
      Object.hasOwn(series, '@odata.nextLink') || Object.hasOwn(series, '@odata.deltaLink') ||
      Object.hasOwn(series, 'exceptionOccurrences@odata.nextLink') ||
      Object.hasOwn(series, 'exceptionOccurrences@odata.deltaLink')) {
    throw new Error('Les informations de la série Outlook sont incomplètes ou invalides.');
  }
  const cancelled = new Set();
  for (const id of series.cancelledOccurrences) {
    if (typeof id !== 'string' || !id.trim() || cancelled.has(id)) {
      throw new Error('Une occurrence annulée Outlook est invalide ou dupliquée.');
    }
    cancelled.add(id);
  }
  const exceptions = new Set();
  for (const exception of series.exceptionOccurrences) {
    if (!exception || typeof exception !== 'object' || Array.isArray(exception) ||
        typeof exception.id !== 'string' || !exception.id.trim() || exceptions.has(exception.id) ||
        (Object.hasOwn(exception, 'changeKey') &&
         (typeof exception.changeKey !== 'string' || !exception.changeKey.trim()))) {
      throw new Error('Une exception Outlook est invalide ou dupliquée.');
    }
    exceptions.add(exception.id);
  }
  return {
    id: series.id,
    changeKey: series.changeKey,
    cancelledOccurrences: series.cancelledOccurrences,
    exceptionOccurrences: series.exceptionOccurrences
  };
}

async function readOutlookException(accessToken, calendarId, seriesId, exceptionId) {
  validateId(seriesId, 'La série');
  const event = await getOutlookEvent(accessToken, calendarId, exceptionId);
  if (!event || typeof event !== 'object' || Array.isArray(event) ||
      event.id !== exceptionId || event.type !== 'exception' || event.seriesMasterId !== seriesId ||
      typeof event.changeKey !== 'string' || !event.changeKey.trim() ||
      !validOutlookUtcTime(event.originalStart, true) ||
      ['start', 'end'].some(field => {
        const time = event[field];
        return !time || typeof time !== 'object' || Array.isArray(time) ||
          time.timeZone !== 'UTC' || !validOutlookUtcTime(time.dateTime, false);
      }) ||
      Object.hasOwn(event, '@odata.nextLink') || Object.hasOwn(event, '@odata.deltaLink')) {
    throw new Error('L’exception Outlook est incomplète ou ne correspond pas à cette série.');
  }
  return event;
}

function sameIds(first, second) {
  if (first.length !== second.length) return false;
  const expected = new Set(first);
  return second.every(id => expected.has(id));
}

async function stageOutlookSeriesExceptions(accessToken, calendarId, seriesId, expectedChangeKey, stageException) {
  validateAccessToken(accessToken);
  validateId(calendarId, 'L’agenda');
  validateId(seriesId, 'La série');
  if (typeof expectedChangeKey !== 'string' || !expectedChangeKey.trim()) {
    throw new TypeError('La version de la série Outlook est obligatoire.');
  }
  if (typeof stageException !== 'function') {
    throw new TypeError('La sauvegarde temporaire des exceptions Outlook est obligatoire.');
  }
  const before = await readOutlookSeriesChanges(accessToken, calendarId, seriesId);
  if (before.changeKey !== expectedChangeKey) {
    throw new Error('La série Outlook a changé depuis sa collecte.');
  }
  const exceptionIds = before.exceptionOccurrences.map(exception => exception.id);
  const observedVersions = new Map();
  const offeredVersions = new Set(before.exceptionOccurrences
    .filter(exception => Object.hasOwn(exception, 'changeKey')).map(exception => exception.id));
  for (const exception of before.exceptionOccurrences) {
    const event = await readOutlookException(accessToken, calendarId, seriesId, exception.id);
    if (Object.hasOwn(exception, 'changeKey') && exception.changeKey !== event.changeKey) {
      throw new Error('Une exception Outlook a changé pendant sa collecte.');
    }
    observedVersions.set(exception.id, event.changeKey);
    await stageException(event);
  }
  function checkSeries(current) {
    if (current.changeKey !== before.changeKey ||
        !sameIds(before.cancelledOccurrences, current.cancelledOccurrences) ||
        !sameIds(exceptionIds, current.exceptionOccurrences.map(exception => exception.id)) ||
        current.exceptionOccurrences.some(exception => {
          const hadVersion = offeredVersions.has(exception.id);
          const hasVersion = Object.hasOwn(exception, 'changeKey');
          return hadVersion !== hasVersion || (hasVersion && exception.changeKey !== observedVersions.get(exception.id));
        })) {
      throw new Error('La série Outlook a changé pendant sa collecte.');
    }
  }
  checkSeries(await readOutlookSeriesChanges(accessToken, calendarId, seriesId));
  for (const id of exceptionIds) {
    const current = await readOutlookException(accessToken, calendarId, seriesId, id);
    if (current.changeKey !== observedVersions.get(id)) {
      throw new Error('Une exception Outlook a changé pendant sa collecte.');
    }
  }
  if (exceptionIds.length) {
    checkSeries(await readOutlookSeriesChanges(accessToken, calendarId, seriesId));
  }
  return {
    seriesId,
    changeKey: before.changeKey,
    cancelledOccurrences: [...before.cancelledOccurrences],
    exceptionCount: exceptionIds.length
  };
}

module.exports = {
  stageOutlookEvents, stageOutlookCalendars, readOutlookSeriesChanges, readOutlookException,
  stageOutlookSeriesExceptions, compareOutlookUtcTimes
};
