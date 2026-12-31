const { isValidIsoDate, isValidTimeZone } = require('./directory');

// Intl may expose obsolete ISO region aliases alongside their current codes.
const obsoleteCountryCodes = new Set([
  'AN', 'BU', 'CS', 'DD', 'DY', 'FX', 'HV', 'NH', 'RH', 'SU', 'TP', 'UK', 'VD', 'YD', 'YU', 'ZR'
]);

function getCountryTimeZones(country) {
  if (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country)) {
    throw new RangeError('Pays invalide.');
  }
  const locale = new Intl.Locale(`und-${country}`);
  const zones = typeof locale.getTimeZones === 'function' ? locale.getTimeZones() : locale.timeZones;
  if (!Array.isArray(zones)) throw new Error('La liste des fuseaux horaires est indisponible.');
  return zones.filter(isValidTimeZone);
}

function getAgendaCountries(language = 'fr') {
  if (!['fr', 'en'].includes(language)) throw new RangeError('Langue invalide.');
  const names = new Intl.DisplayNames([language], { type: 'region' });
  const countries = [];
  for (let first = 65; first <= 90; first++) {
    for (let second = 65; second <= 90; second++) {
      const code = String.fromCharCode(first, second);
      const zones = getCountryTimeZones(code);
      if (zones.length && !obsoleteCountryCodes.has(code)) countries.push({ code, name: names.of(code), timeZones: zones });
    }
  }
  return countries.sort((a, b) => a.name.localeCompare(b.name, language));
}

function utcFromParts(parts) {
  const date = new Date(0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  date.setUTCHours(parts.hour, parts.minute, parts.second || 0, 0);
  return date.getTime();
}

function createLocalFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone, era: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
}

function localParts(formatter, instant) {
  const parts = Object.fromEntries(formatter.formatToParts(new Date(instant))
    .filter(part => part.type !== 'literal')
    .map(part => [part.type, part.value]));
  return {
    year: parts.era === 'BC' ? 1 - Number(parts.year) : Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second)
  };
}

function resolveCandidates(wallTime, formatter) {
  const offsets = new Set();
  for (const hours of [-48, -24, -12, 0, 12, 24, 48]) {
    const instant = wallTime + hours * 3600000;
    offsets.add(utcFromParts(localParts(formatter, instant)) - instant);
  }
  return [...offsets]
    .map(offset => wallTime - offset)
    .filter(instant => utcFromParts(localParts(formatter, instant)) === wallTime)
    .sort((a, b) => a - b);
}

function civilTimeCandidates(date, time, timeZone) {
  if (!isValidIsoDate(date) || date.startsWith('0000-') ||
      typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
      !isValidTimeZone(timeZone)) {
    throw new RangeError('Date, heure ou fuseau horaire invalide.');
  }
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const wallTime = utcFromParts({ year, month, day, hour, minute });
  const formatter = createLocalFormatter(timeZone);
  return { wallTime, formatter, candidates: resolveCandidates(wallTime, formatter) };
}

function resolveAgendaOccurrence(date, time, timeZone, { shiftMissing = true } = {}) {
  const { wallTime, formatter, candidates: initial } = civilTimeCandidates(date, time, timeZone);
  let candidates = initial;
  if (!candidates.length && shiftMissing) candidates = resolveCandidates(wallTime + 3600000, formatter);
  if (!candidates.length && !shiftMissing) throw new RangeError('L’heure locale n’existe pas.');
  if (!candidates.length) throw new RangeError('L’heure reste inexistante après un décalage d’une heure.');
  return new Date(candidates[0]);
}

function convertParisPublicEvent(date, time, timeZone) {
  const source = civilTimeCandidates(date, time, 'Europe/Paris').candidates;
  if (source.length !== 1) {
    throw new RangeError('L’heure de Paris est inexistante ou ambiguë. Vérifiez-la auprès de l’organisateur.');
  }
  const parts = localParts(createLocalFormatter(timeZone), source[0]);
  if (parts.year < 1 || parts.year > 9999 || parts.second !== 0) {
    throw new RangeError('Cette date ne peut pas être importée précisément dans votre fuseau horaire.');
  }
  const pad = (value, length = 2) => String(value).padStart(length, '0');
  const localDate = `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}`;
  const localTime = `${pad(parts.hour)}:${pad(parts.minute)}`;
  const target = civilTimeCandidates(localDate, localTime, timeZone).candidates;
  if (target.length !== 1 || target[0] !== source[0]) {
    throw new RangeError('L’heure dans votre fuseau est ambiguë et ne peut pas être importée automatiquement.');
  }
  return { date: localDate, time: localTime, instant: new Date(source[0]) };
}

module.exports = { getAgendaCountries, getCountryTimeZones, resolveAgendaOccurrence, convertParisPublicEvent };
