'use strict';

const http = require('node:http');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { searchDatatourisme, validRadius } = require('./datatourisme');
const { searchCollectivite, sources: collectivites } = require('./collectivites');
const { findCommunes } = require('./communes');
const { validDate, parsePeriods } = require('./periodes');

const root = __dirname;
const categories = new Set(['rencontre', 'atelier', 'brocante']);
const fields = ['titre', 'commune', 'categorie', 'date', 'lieu', 'description'];
const assets = new Map([
  ['/', ['consultation.html', 'text/html; charset=utf-8']],
  ['/consultation.js', ['consultation.js', 'text/javascript; charset=utf-8']],
  ['/periodes.js', ['periodes.js', 'text/javascript; charset=utf-8']],
  ['/consultation.css', ['consultation.css', 'text/css; charset=utf-8']]
]);
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
};

function validateEvents(value) {
  if (!Array.isArray(value) || value.length > 1000) throw new Error('La liste doit contenir au maximum 1000 événements.');
  return value.map((event, index) => {
    if (!event || typeof event !== 'object' || Array.isArray(event) ||
        Object.keys(event).some(key => !fields.includes(key) && key !== 'source') ||
        fields.some(key => typeof event[key] !== 'string' || !event[key].trim())) {
      throw new Error(`Champs invalides pour l'événement ${index + 1}.`);
    }
    if (event.titre.length > 120 || event.commune.length > 80 || event.lieu.length > 200 ||
        event.description.length > 1000 || !categories.has(event.categorie) ||
        fields.some(key => /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(event[key]))) {
      throw new Error(`Valeurs invalides pour l'événement ${index + 1}.`);
    }
    const date = event.date;
    if (!validDate(date) || date < '1900-01-01') {
      throw new Error(`Date invalide pour l'événement ${index + 1}.`);
    }
    const result = Object.fromEntries(fields.map(key => [key, event[key].trim()]));
    if (Object.hasOwn(event, 'source')) {
      const source = event.source;
      const sourceFields = ['url', 'auteur', 'miseAJour', 'periodes', 'licence'];
      if (!source || typeof source !== 'object' || Array.isArray(source) ||
          Object.keys(source).some(key => !sourceFields.includes(key)) ||
          sourceFields.some(key => typeof source[key] !== 'string' || !source[key].trim() ||
            source[key].length > 2000 || /[\u0000-\u001f\u007f]/u.test(source[key])) ||
          source.licence !== 'Licence Ouverte 2.0' || !validDate(source.miseAJour) ||
          !parsePeriods(source.periodes).ranges.some(([start, end]) => date >= start && date <= end)) {
        throw new Error(`Source invalide pour l'événement ${index + 1}.`);
      }
      let url;
      try { url = new URL(source.url); } catch { throw new Error(`Source invalide pour l'événement ${index + 1}.`); }
      if (url.protocol !== 'https:' || url.hostname !== 'data.datatourisme.fr' || url.username || url.password || url.port) {
        throw new Error(`Source invalide pour l'événement ${index + 1}.`);
      }
      result.source = { url: url.href, auteur: source.auteur.trim(), miseAJour: source.miseAJour, periodes: source.periodes, licence: source.licence };
    }
    return result;
  }).sort((a, b) => a.date.localeCompare(b.date, 'fr'));
}

function createServer(dataFile, options = {}) {
  let writeQueue = Promise.resolve();
  async function serialize(action) {
    const previous = writeQueue;
    let release;
    writeQueue = new Promise(resolve => { release = resolve; });
    await previous;
    try { return await action(); } finally { release(); }
  }
  async function readData() {
    const content = await fs.readFile(dataFile, 'utf8');
    if (Buffer.byteLength(content, 'utf8') > 2 * 1024 * 1024) throw new Error('Fichier des événements trop volumineux.');
    return {
      events: validateEvents(JSON.parse(content)),
      version: `"${createHash('sha256').update(content).digest('hex')}"`
    };
  }
  return http.createServer(async (req, res) => {
    const respond = (status, type, body) => {
      res.writeHead(status, { ...headers, 'Content-Type': type });
      res.end(body);
    };
    const expectedHost = `127.0.0.1:${req.socket.localPort}`;
    if (req.headers.host !== expectedHost) {
      respond(403, 'text/plain; charset=utf-8', 'Adresse locale requise.');
      return;
    }
    let parsed;
    try {
      if (!req.url.startsWith('/') || req.url.startsWith('//')) throw new Error('Adresse invalide.');
      parsed = new URL(req.url, `http://${expectedHost}`);
    } catch {
      respond(400, 'text/plain; charset=utf-8', 'Adresse invalide.');
      return;
    }
    const pathname = parsed.pathname;
    const entryMatch = pathname.match(/^\/api\/evenements\/(0|[1-9]\d{0,2})$/u);
    const modifyingEntry = entryMatch && ['PUT', 'DELETE'].includes(req.method);
    if (req.method !== 'GET' && !(req.method === 'POST' && pathname === '/api/evenements') && !modifyingEntry) {
      res.setHeader('Allow', pathname === '/api/evenements' ? 'GET, POST' : entryMatch ? 'PUT, DELETE' : 'GET');
      respond(405, 'text/plain; charset=utf-8', 'Méthode non autorisée.');
      return;
    }
    try {
      if (pathname === '/api/communes' && req.method === 'GET') {
        if (req.headers['sec-fetch-site'] !== 'same-origin') {
          respond(403, 'text/plain; charset=utf-8', 'Recherche réservée à la page locale.');
          return;
        }
        const values = parsed.searchParams.getAll('recherche');
        const departements = parsed.searchParams.getAll('departement');
        if ([...parsed.searchParams.keys()].some(key => !['recherche', 'departement'].includes(key)) || values.length !== 1 ||
            departements.length > 1 || (departements.length && !/^(?:0[1-9]|[1-9][0-9]|2[AB]|97[0-9])$/u.test(departements[0])) ||
            values[0].trim().length < 2 || values[0].length > 80 ||
            !/^[\p{L}\p{M}\p{N} '\u2019-]+$/u.test(values[0])) {
          respond(400, 'text/plain; charset=utf-8', 'Commune ou code postal invalide.');
          return;
        }
        try {
          const result = await findCommunes(values[0].trim(), options.fetchCommunes, departements[0] || '');
          respond(200, 'application/json; charset=utf-8', JSON.stringify(result));
        } catch (error) {
          console.error('Agenda local : recherche de commune impossible.', error.message);
          respond(502, 'text/plain; charset=utf-8', 'Le répertoire des communes est indisponible ou sa réponse est invalide.');
        }
      } else if (pathname === '/api/collectivites' && req.method === 'GET') {
        if (req.headers['sec-fetch-site'] !== 'same-origin') {
          respond(403, 'text/plain; charset=utf-8', 'Recherche réservée à la page locale.');
          return;
        }
        const keys = ['source', 'commune', 'type', 'page', 'upcoming'];
        const params = Object.fromEntries(keys.map(key => [key, parsed.searchParams.getAll(key)]));
        const [source] = params.source;
        const [commune] = params.commune;
        const type = params.type[0] || 'tous';
        const pageText = params.page[0] || '1';
        if ([...parsed.searchParams.keys()].some(key => !keys.includes(key)) ||
            params.source.length !== 1 || !Object.hasOwn(collectivites, source) ||
            params.commune.length !== 1 || commune.trim().length < 2 || commune.length > 80 ||
            !/^[\p{L}\p{M}\p{N} '\u2019-]+$/u.test(commune) ||
            params.type.length > 1 || !['tous', 'brocante'].includes(type) ||
            params.upcoming.length > 1 || (params.upcoming.length && !['0', '1'].includes(params.upcoming[0])) ||
            params.page.length > 1 || !/^[1-9]\d{0,2}$/u.test(pageText) || Number(pageText) > 100) {
          respond(400, 'text/plain; charset=utf-8', 'Paramètres de recherche invalides.');
          return;
        }
        try {
          const result = await searchCollectivite(source, commune.trim(), { type, page: Number(pageText), upcoming: params.upcoming[0] === '1', fetchImpl: options.fetchCollectivites });
          respond(200, 'application/json; charset=utf-8', JSON.stringify(result));
        } catch (error) {
          console.error('Agenda local : recherche de collectivité impossible.', error.message);
          respond(502, 'text/plain; charset=utf-8', 'La source est indisponible ou sa réponse est invalide.');
        }
      } else if (pathname === '/api/datatourisme' && req.method === 'GET') {
        if (req.headers['sec-fetch-site'] !== 'same-origin') {
          respond(403, 'text/plain; charset=utf-8', 'Recherche réservée à la page locale.');
          return;
        }
        const communes = parsed.searchParams.getAll('commune');
        const types = parsed.searchParams.getAll('type');
        const pages = parsed.searchParams.getAll('page');
        const postals = parsed.searchParams.getAll('postal');
        const latitudes = parsed.searchParams.getAll('latitude');
        const longitudes = parsed.searchParams.getAll('longitude');
        const radiuses = parsed.searchParams.getAll('radius');
        const hasRadius = latitudes.length + longitudes.length + radiuses.length > 0;
        const radiusValid = latitudes.length === 1 && longitudes.length === 1 && radiuses.length === 1 &&
          [latitudes[0], longitudes[0], radiuses[0]].every(value => /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(value)) &&
          validRadius(Number(latitudes[0]), Number(longitudes[0]), Number(radiuses[0]));
        const type = types[0] || 'tous';
        const pageText = pages[0] || '1';
        if ([...parsed.searchParams.keys()].some(key => !['commune', 'type', 'page', 'postal', 'latitude', 'longitude', 'radius'].includes(key)) ||
            communes.length !== 1 || communes[0].trim().length < 2 || communes[0].length > 80 ||
            /[#\u0000-\u001f\u007f]/u.test(communes[0]) || types.length > 1 || pages.length > 1 ||
            postals.length > 1 || (postals.length && !/^\d{5}$/u.test(postals[0])) ||
            (hasRadius && (!radiusValid || postals.length)) ||
            !['tous', 'brocante'].includes(type) || !/^[1-9]\d{0,2}$/u.test(pageText) || Number(pageText) > 100) {
          respond(400, 'text/plain; charset=utf-8', 'Paramètres de recherche invalides.');
          return;
        }
        try {
          const result = await searchDatatourisme(communes[0].trim(), {
            type, page: Number(pageText), postal: postals[0] || '', fetchImpl: options.fetchDatatourisme,
            ...(hasRadius ? { latitude: Number(latitudes[0]), longitude: Number(longitudes[0]), radius: Number(radiuses[0]) } : {})
          });
          respond(200, 'application/json; charset=utf-8', JSON.stringify(result));
        } catch (error) {
          console.error('Agenda local : recherche DATAtourisme impossible.', error.message);
          respond(502, 'text/plain; charset=utf-8', 'La source DATAtourisme est indisponible ou sa réponse est invalide.');
        }
      } else if (pathname === '/api/evenements' && req.method === 'GET') {
        const { events, version } = await readData();
        res.setHeader('ETag', version);
        respond(200, 'application/json; charset=utf-8', JSON.stringify(events));
      } else if ((pathname === '/api/evenements' && req.method === 'POST') || modifyingEntry) {
        if (req.headers.origin !== `http://${expectedHost}` ||
            (req.method !== 'DELETE' && !/^application\/json(?:\s*;\s*charset=utf-8)?$/iu.test(req.headers['content-type'] || ''))) {
          respond(403, 'text/plain; charset=utf-8', 'Requête locale non autorisée.');
          return;
        }
        let event;
        if (req.method !== 'DELETE') {
          const chunks = [];
          let bytes = 0;
          for await (const chunk of req) {
            bytes += chunk.length;
            if (bytes > 16384) {
              respond(413, 'text/plain; charset=utf-8', 'Données trop volumineuses.');
              return;
            }
            chunks.push(chunk);
          }
          try {
            event = validateEvents([JSON.parse(Buffer.concat(chunks).toString('utf8'))])[0];
          } catch {
            respond(400, 'text/plain; charset=utf-8', 'Événement invalide. Vérifiez les champs et la date.');
            return;
          }
        }
        await serialize(async () => {
          const current = await readData();
          if (!req.headers['if-match'] || req.headers['if-match'] !== current.version) {
            respond(409, 'text/plain; charset=utf-8', 'La liste a changé. Actualisez-la avant de réessayer.');
            return;
          }
          if (req.method === 'POST' && current.events.length >= 1000) {
            respond(400, 'text/plain; charset=utf-8', 'La liste contient déjà 1000 événements.');
            return;
          }
          const events = [...current.events];
          const entryIndex = entryMatch ? Number(entryMatch[1]) : null;
          if (event && event.source && events.some((item, index) =>
            index !== entryIndex && item.source && item.source.url === event.source.url && item.date === event.date)) {
            respond(422, 'text/plain; charset=utf-8', 'Cet événement et cette date sont déjà enregistrés.');
            return;
          }
          if (req.method === 'POST') {
            events.push(event);
          } else {
            const index = entryIndex;
            if (index >= events.length) {
              respond(404, 'text/plain; charset=utf-8', 'Événement introuvable.');
              return;
            }
            if (req.method === 'PUT' && events[index].source &&
                JSON.stringify(events[index].source) !== JSON.stringify(event.source)) {
              respond(400, 'text/plain; charset=utf-8', 'La provenance de l’événement doit être conservée.');
              return;
            }
            if (req.method === 'DELETE') events.splice(index, 1);
            else events[index] = event;
          }
          const validated = validateEvents(events);
          const content = `${JSON.stringify(validated, null, 2)}\n`;
          if (Buffer.byteLength(content, 'utf8') > 2 * 1024 * 1024) {
            respond(400, 'text/plain; charset=utf-8', 'La liste est trop volumineuse.');
            return;
          }
          const temp = path.join(path.dirname(dataFile), `.evenements-${randomUUID()}.tmp`);
          let created = false;
          try {
            await fs.writeFile(temp, content, { flag: 'wx', mode: 0o600 });
            created = true;
            await fs.rename(temp, dataFile);
            created = false;
          } finally {
            if (created) await fs.unlink(temp);
          }
          res.setHeader('ETag', `"${createHash('sha256').update(content).digest('hex')}"`);
          respond(req.method === 'POST' ? 201 : 200, 'application/json; charset=utf-8', JSON.stringify(validated));
        });
      } else if (assets.has(pathname)) {
        const [file, type] = assets.get(pathname);
        respond(200, type, await fs.readFile(path.join(root, file)));
      } else {
        respond(404, 'text/plain; charset=utf-8', 'Page introuvable.');
      }
    } catch (error) {
      console.error('Agenda local : opération impossible.', error.message);
      respond(500, 'text/plain; charset=utf-8', 'Impossible de lire ou enregistrer les données de l’agenda.');
    }
  });
}

async function prepareData(dir) {
  const dataFile = path.join(dir, 'evenements.json');
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs.writeFile(dataFile, '[]\n', { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return dataFile;
}

async function start() {
  const dataFile = await prepareData(path.join(root, 'data'));
  const server = createServer(dataFile);
  server.on('error', error => { console.error('Agenda local : démarrage impossible.', error.message); process.exitCode = 1; });
  server.listen(3210, '127.0.0.1', () => console.log('Agenda local : http://127.0.0.1:3210'));
}

if (require.main === module) start().catch(error => { console.error('Agenda local : démarrage impossible.', error.message); process.exitCode = 1; });
module.exports = { createServer, prepareData, validateEvents };
