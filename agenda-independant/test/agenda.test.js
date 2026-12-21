const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { createServer, prepareData, validateEvents } = require('../serveur');
const { readJson, fetchJson } = require('../read-json');
const { periodDay, formatPeriods, boundsDay, groupByDay, groupEventsByPeriod, dayLabel } = require('../periodes');
const { searchDatatourisme } = require('../datatourisme');
const { browserPath, launchBrowser } = require('../../entraide-independante/test/browser-driver');

const example = {
  titre: '<img src=x onerror=alert(1)>',
  commune: 'Épinay-exemple',
  categorie: 'atelier',
  date: '2027-06-15',
  lieu: 'Lieu fictif',
  description: 'Exemple fictif'
};

test('public date groups retain precise days without inventing dates for ranges', () => {
  const item = { periodes: '2027-06-16<->2027-06-16|2027-06-15<->2027-06-15|2027-06-15<->2027-06-15|2027-07-01<->2027-07-03|inconnue' };
  const days = (start, end, filtering) => groupEventsByPeriod([item], start, end, filtering)
    .map(([day, entries]) => [day, entries.length]);
  assert.deepEqual(days('', '', false), [['2027-06-15', 1], ['2027-06-16', 1], ['', 1]]);
  assert.deepEqual(days('2027-06-16', '2027-06-16', true), [['2027-06-16', 1]]);
  assert.deepEqual(days('2027-07-02', '2027-07-02', true), [['', 1]]);
  assert.deepEqual(days('2027-08-01', '', true), []);
});

test('public sitemap lists only the canonical agenda page', async () => {
  const publicDir = path.resolve(__dirname, '..', '..', 'docs');
  const html = await fs.readFile(path.join(publicDir, 'index.html'), 'utf8');
  const sitemap = await fs.readFile(path.join(publicDir, 'sitemap.xml'), 'utf8');
  const canonical = html.match(/<link rel="canonical" href="([^"]+)">/u);
  assert.ok(canonical);
  assert.deepEqual([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/gu)].map(match => match[1]), [canonical[1]]);
  assert.match(html, /<title>Agenda près de chez vous : sorties et brocantes \| Génération Liaison<\/title>/u);
  assert.match(html, /<meta property="og:title" content="Agenda près de chez vous \| Génération Liaison">/u);
  assert.match(html, /<h2 id="comment-chercher">Comment trouver une sortie près de chez vous \?<\/h2>/u);
  assert.match(html, /<nav class="quick-links"[^>]*>[\s\S]*?<a href="#comment-chercher">Comment chercher<\/a>[\s\S]*?<\/nav>/u);
  assert.match(html, /choisissez une distance puis relancez la recherche avec « Rechercher les événements »/u);
  assert.match(html, /Si vous modifiez le type d’événement, relancez également la recherche\. Les dates s’appliquent immédiatement, mais seulement à la page affichée/u);
  assert.match(html, /Un lien direct vers l’événement n’est pas toujours disponible/u);
  assert.match(html, /couverture est partielle.*Vérifiez les dates et le lieu auprès de la source/us);
  assert.match(html, /href="#national">Rechercher une sortie par commune<\/a>/u);
  assert.match(html, /href="#autres">Consulter les agendas locaux<\/a>/u);
});

test('date groups keep uncertain periods separate and order exact days', () => {
  assert.equal(periodDay('2027-06-15<->2027-06-15'), '2027-06-15');
  for (const value of ['2027-06-15<->2027-06-16', '2027-06-15<->2027-06-15|inconnue', 'inconnue']) {
    assert.equal(periodDay(value), '');
  }
  assert.equal(boundsDay('2027-06-15T10:00:00+02:00', '2027-06-15T17:00:00+02:00'), '2027-06-15');
  assert.equal(boundsDay('2027-06-15', '2027-06-15'), '2027-06-15');
  assert.equal(boundsDay('2027-06-15', '2027-06-16'), '');
  assert.equal(boundsDay('2027-02-29', '2027-02-29'), '');
  assert.equal(boundsDay('2027-06-15Tindéterminé', '2027-06-15T17:00:00+02:00'), '');
  assert.equal(boundsDay('2027-06-15T10:00:00+02:00', '2027-06-15T25:00:00+02:00'), '');
  assert.equal(boundsDay('2027-06-15T10:00:00+02:00', '2027-06-15T24:00:00+02:00'), '');
  assert.equal(boundsDay('2027-06-15T17:00:00+02:00', '2027-06-15T10:00:00+02:00'), '');
  assert.equal(boundsDay('2027-06-15T17:00:00+02:00', '2027-06-15T16:00:00+00:00'), '2027-06-15');
  assert.deepEqual(groupByDay(['', '2027-06-16', '2027-06-15', '2027-06-15'], item => item),
    [['2027-06-15', ['2027-06-15', '2027-06-15']], ['2027-06-16', ['2027-06-16']], ['', ['']]]);
  assert.equal(dayLabel('2027-06-15'), 'mardi 15 juin 2027');
  assert.equal(formatPeriods('2027-06-15<->2027-06-16|inconnue'), '15/06/2027 au 16/06/2027 ; inconnue (à vérifier)');
  assert.equal(formatPeriods('2027-02-29<->2027-03-01'), '2027-02-29<->2027-03-01 (à vérifier)');
  assert.equal(formatPeriods('2027-06-16<->2027-06-15'), '2027-06-16<->2027-06-15 (à vérifier)');
  assert.equal(formatPeriods('2028-02-29<->2028-02-29'), '29/02/2028');
});

test('source JSON reading enforces the byte limit and decodes UTF-8', async () => {
  const content = JSON.stringify({ nom: 'Épinay' });
  const bytes = new TextEncoder().encode(content);
  const split = bytes.indexOf(0xc3) + 1;
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(bytes.slice(0, split));
    controller.enqueue(bytes.slice(split));
    controller.close();
  } });
  assert.deepEqual(await readJson(new Response(stream), bytes.length), { nom: 'Épinay' });
  await assert.rejects(readJson(new Response(content), Buffer.byteLength(content) - 1), /trop volumineuse/u);
  await assert.rejects(readJson(new Response('{'), 100), SyntaxError);
});

test('source timeout covers response bodies and is cleared after completion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let successSignal;
  assert.deepEqual(await fetchJson('https://example.test', async (url, options) => {
    successSignal = options.signal;
    return new Response('{"ok":true}');
  }, 100), { ok: true });
  t.mock.timers.tick(12000);
  assert.equal(successSignal.aborted, false);

  let signal;
  const pending = fetchJson('https://example.test', async (url, options) => {
    signal = options.signal;
    return new Response(new ReadableStream({ start(controller) {
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    } }));
  }, 100);
  await Promise.resolve();
  t.mock.timers.tick(11999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  await assert.rejects(pending, error => error.name === 'TimeoutError');
});

async function fixture(t, options) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agenda-test-'));
  const file = path.join(dir, 'evenements.json');
  await fs.writeFile(file, '[]');
  const server = createServer(file, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { file, base: `http://127.0.0.1:${server.address().port}` };
}

test('validation rejects invalid dates, fields and categories', () => {
  assert.throws(() => validateEvents([{ ...example, date: '2027-02-29' }]));
  assert.throws(() => validateEvents([{ ...example, categorie: 'autre' }]));
  assert.throws(() => validateEvents([{ ...example, secret: 'ne pas exposer' }]));
  assert.throws(() => validateEvents([{ ...example, titre: ' ' }]));
  assert.equal(validateEvents([{ ...example, date: '2028-02-29' }])[0].date, '2028-02-29');
});

test('preparing the local data file never overwrites existing events', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agenda-prepare-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = await prepareData(dir);
  assert.equal(await fs.readFile(file, 'utf8'), '[]\n');
  await fs.writeFile(file, JSON.stringify([example]));
  assert.equal(await prepareData(dir), file);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), [example]);
});

test('local server serves only approved resources and reports broken data', async t => {
  const f = await fixture(t);
  assert.deepEqual(await (await fetch(`${f.base}/api/evenements`)).json(), []);
  await fs.writeFile(f.file, JSON.stringify([example, { ...example, date: '2026-01-01' }]));
  const response = await fetch(`${f.base}/api/evenements`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await response.json()).map(event => event.date), ['2026-01-01', '2027-06-15']);
  assert.equal((await fetch(`${f.base}/data/evenements.json`)).status, 404);
  assert.equal((await fetch(`${f.base}/api/evenements`, { method: 'PUT' })).status, 405);
  const foreignHostStatus = await new Promise((resolve, reject) => {
    http.get(f.base, { headers: { Host: 'attacker.example' } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(foreignHostStatus, 403);
  await fs.writeFile(f.file, '{');
  assert.equal((await fetch(`${f.base}/api/evenements`)).status, 500);
});

test('local creation validates origin, version and concurrent writes', async t => {
  const f = await fixture(t);
  const url = `${f.base}/api/evenements`;
  const version = (await fetch(url)).headers.get('etag');
  const send = (origin, match, item = example) => fetch(url, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'If-Match': match },
    body: JSON.stringify(item)
  });
  assert.equal((await send('https://autre.example', version)).status, 403);
  assert.equal((await send(f.base, version, { ...example, date: '2027-02-29' })).status, 400);
  assert.equal((await send(f.base, '"stale"')).status, 409);
  const outcomes = await Promise.all([send(f.base, version), send(f.base, version)]);
  assert.deepEqual(outcomes.map(response => response.status).sort(), [201, 409]);
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), [example]);
  const updatedVersion = (await fetch(url)).headers.get('etag');
  const entry = `${url}/0`;
  const modify = (method, origin, match, item = example) => fetch(entry, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', 'If-Match': match },
    ...(method === 'DELETE' ? {} : { body: JSON.stringify(item) })
  });
  assert.equal((await modify('DELETE', 'https://autre.example', updatedVersion)).status, 403);
  assert.equal((await modify('PUT', f.base, version, { ...example, titre: 'Ne doit pas écraser' })).status, 409);
  const modified = await modify('PUT', f.base, updatedVersion, { ...example, titre: 'Modifié' });
  assert.equal(modified.status, 200);
  assert.equal((await modify('DELETE', f.base, updatedVersion)).status, 409);
  assert.equal((await modify('DELETE', f.base, modified.headers.get('etag'))).status, 200);
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), []);
});

const sourceRecord = {
  Nom_du_POI: 'Brocante exemple',
  Code_postal_et_commune: '00000#Ville-exemple',
  Adresse_postale: 'Place fictive',
  Categories_de_POI: 'https://www.datatourisme.fr/ontology/core#GarageSale',
  Periodes_regroupees: '2027-06-15<->2027-06-16',
  Createur_de_la_donnee: 'Producteur fictif',
  Date_de_mise_a_jour: '2026-12-01',
  URI_ID_du_POI: 'https://data.datatourisme.fr/1/exemple'
};

const provenance = {
  url: sourceRecord.URI_ID_du_POI,
  auteur: sourceRecord.Createur_de_la_donnee,
  miseAJour: sourceRecord.Date_de_mise_a_jour,
  periodes: '2027-06-15<->2027-06-16|date inconnue|2027-07-01<->2027-07-02',
  licence: 'Licence Ouverte 2.0'
};

test('imported events require safe, complete provenance and a date within a known period', () => {
  assert.deepEqual(validateEvents([example]), [example]);
  assert.deepEqual(validateEvents([{ ...example, date: '2027-07-02', source: provenance }])[0].source, provenance);
  for (const source of [
    { ...provenance, url: 'https://data.datatourisme.fr.evil.example/a' },
    { ...provenance, url: 'http://data.datatourisme.fr/a' },
    { ...provenance, miseAJour: '2026-02-29' },
    { ...provenance, licence: '' },
    { ...provenance, autre: 'inattendu' },
    { ...provenance, periodes: 'date inconnue' }
  ]) assert.throws(() => validateEvents([{ ...example, source }]));
  assert.throws(() => validateEvents([{ ...example, date: '2027-06-17', source: provenance }]));
});

test('imported provenance survives edits and duplicate dates are rejected', async t => {
  const f = await fixture(t);
  const url = `${f.base}/api/evenements`;
  let version = (await fetch(url)).headers.get('etag');
  const send = (method, target, item, match = version) => fetch(target, {
    method, headers: { Origin: f.base, 'Content-Type': 'application/json', 'If-Match': match },
    body: JSON.stringify(item)
  });
  const imported = { ...example, source: provenance };
  let response = await send('POST', url, imported);
  assert.equal(response.status, 201);
  version = response.headers.get('etag');
  assert.equal((await send('POST', url, imported)).status, 422);
  assert.equal((await send('PUT', `${url}/0`, example)).status, 400);
  assert.equal((await send('PUT', `${url}/0`, { ...imported, date: '2027-06-17' })).status, 400);
  assert.equal((await send('PUT', `${url}/0`, { ...imported, titre: 'Conflit' }, '"ancien"')).status, 409);
  response = await send('PUT', `${url}/0`, { ...imported, titre: 'Modifié', date: '2027-07-01' });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8'))[0], { ...imported, titre: 'Modifié', date: '2027-07-01' });
});

test('open data search enforces local initiation and preserves attribution', async t => {
  let called = 0;
  const f = await fixture(t, { fetchDatatourisme: async url => {
    called++;
    assert.equal(url.searchParams.get('Code_postal_et_commune__contains'), 'Ville-exemple');
    return new Response(JSON.stringify({
      data: [sourceRecord, { ...sourceRecord, Createur_de_la_donnee: '' }, { ...sourceRecord, URI_ID_du_POI: 'https://evil.example/' }, { ...sourceRecord, Code_postal_et_commune: '00000#Autre' }],
      meta: { total: 4 }
    }));
  } });
  const url = `${f.base}/api/datatourisme?commune=Ville-exemple`;
  assert.equal((await fetch(url)).status, 403);
  assert.equal(called, 0);
  const response = await fetch(url, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.results.length, 1);
  assert.equal(body.ignored, 2);
  assert.equal(body.nonMatching, 1);
  assert.equal(body.results[0].auteur, 'Producteur fictif');
  assert.equal(body.results[0].lieu, 'Place fictive');
  assert.equal(body.results[0].miseAJour, '2026-12-01');
  assert.equal(body.results[0].source, sourceRecord.URI_ID_du_POI);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
  assert.equal((await fetch(`${url}&page=101`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 400);
  assert.equal((await fetch(`${url}&type=autre`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 400);
  assert.equal((await fetch(`${f.base}/api/datatourisme?commune=%23Paris`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 400);
  assert.equal(called, 1);
});

test('open data search reports source failures without inventing results', async t => {
  const f = await fixture(t, { fetchDatatourisme: async () => new Response('unavailable', { status: 503 }) });
  assert.equal((await fetch(`${f.base}/api/datatourisme?commune=Paris`, {
    headers: { 'Sec-Fetch-Site': 'same-origin' }
  })).status, 502);
});

const communesFixture = [
  { nom: 'Saint-Martin', code: '32389', codesPostaux: ['32300'], departement: { nom: 'Gers', code: '32' } },
  { nom: 'Saint-Martin', code: '65392', codesPostaux: ['65360'], departement: { nom: 'Hautes-Pyrénées', code: '65' } }
];

test('commune directory is explicit, bounded and supports names and postal codes', async t => {
  const queries = [];
  const f = await fixture(t, { fetchCommunes: async url => {
    queries.push(url);
    return new Response(JSON.stringify([...communesFixture, { nom: 'Données incomplètes' }]));
  } });
  const headers = { 'Sec-Fetch-Site': 'same-origin' };
  const endpoint = `${f.base}/api/communes?recherche=Saint-Martin`;
  assert.equal((await fetch(endpoint)).status, 403);
  assert.equal(queries.length, 0);
  let response = await fetch(endpoint, { headers });
  let result = await response.json();
  assert.equal(result.communes.length, 2);
  assert.equal(result.ignored, 1);
  assert.equal(result.communes[1].codeDepartement, '65');
  assert.equal(queries[0].searchParams.get('nom'), 'Saint-Martin');
  response = await fetch(`${f.base}/api/communes?recherche=65360`, { headers });
  result = await response.json();
  assert.equal(result.communes[1].codesPostaux[0], '65360');
  assert.equal(queries[1].searchParams.get('codePostal'), '65360');
  response = await fetch(`${endpoint}&departement=65`, { headers });
  result = await response.json();
  assert.equal(queries[2].searchParams.get('codeDepartement'), '65');
  assert.deepEqual(result.communes.map(commune => commune.code), ['65392']);
  assert.equal(result.ignored, 2);
  for (const code of ['2A', '971']) {
    response = await fetch(`${endpoint}&departement=${code}`, { headers });
    assert.equal(response.status, 200);
    assert.equal(queries.at(-1).searchParams.get('codeDepartement'), code);
  }
  const count = queries.length;
  for (const code of ['1', '2a', 'abc', '001']) {
    assert.equal((await fetch(`${endpoint}&departement=${code}`, { headers })).status, 400);
  }
  assert.equal((await fetch(`${endpoint}&departement=65&departement=32`, { headers })).status, 400);
  assert.equal(queries.length, count);
  assert.equal((await fetch(`${endpoint}&recherche=autre`, { headers })).status, 400);
  assert.equal((await fetch(`${f.base}/api/communes?recherche=%3Cscript%3E`, { headers })).status, 400);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
  const unavailable = await fixture(t, { fetchCommunes: async () => new Response('', { status: 503 }) });
  assert.equal((await fetch(`${unavailable.base}/api/communes?recherche=Paris`, { headers })).status, 502);
});

test('selected village filters both exact name and postal code on each source page', async t => {
  let requested;
  const f = await fixture(t, { fetchDatatourisme: async url => {
    requested = url;
    return new Response(JSON.stringify({ data: [
      { ...sourceRecord, Code_postal_et_commune: '65360#Saint-Martin' },
      { ...sourceRecord, Code_postal_et_commune: '32300#Saint-Martin' },
      { ...sourceRecord, Code_postal_et_commune: '65360#Autre village' }
    ], meta: { total: 3 } }));
  } });
  const url = `${f.base}/api/datatourisme?commune=Saint-Martin&postal=65360`;
  const headers = { 'Sec-Fetch-Site': 'same-origin' };
  const response = await fetch(url, { headers });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(requested.searchParams.get('Code_postal_et_commune__contains'), '65360');
  assert.equal(body.results.length, 1);
  assert.equal(body.results[0].codePostal, '65360');
  assert.equal(Object.hasOwn(body.results[0], 'distanceKm'), false);
  assert.equal(body.nonMatching, 2);
  assert.equal((await fetch(`${url}&postal=32300`, { headers })).status, 400);
  assert.equal((await fetch(`${f.base}/api/datatourisme?commune=Saint-Martin&postal=6536`, { headers })).status, 400);
});

test('radius search filters events by distance and validates geographic parameters', async t => {
  let requested;
  const data = [
    { ...sourceRecord, Nom_du_POI: 'Commune voisine', Code_postal_et_commune: '13600#Voisine', Latitude: 43.20, Longitude: 5.6175 },
    { ...sourceRecord, Nom_du_POI: 'Hors du cercle', Latitude: 43.27, Longitude: 5.72 },
    { ...sourceRecord, Nom_du_POI: 'Coordonnées absentes', Latitude: null, Longitude: null }
  ];
  const fetchDatatourisme = async url => {
    requested = url;
    return new Response(JSON.stringify({ data, meta: { total: 26 } }));
  };
  const f = await fixture(t, { fetchDatatourisme });
  const headers = { 'Sec-Fetch-Site': 'same-origin' };
  const url = `${f.base}/api/datatourisme?commune=La-Ciotat&latitude=43.1882&longitude=5.6175&radius=10`;
  const response = await fetch(url, { headers });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.results.map(item => item.titre), ['Commune voisine']);
  assert.equal(result.results[0].distanceKm, 1.3);
  assert.equal(result.nonMatching, 2);
  assert.equal(result.total, 26);
  assert.equal(requested.searchParams.has('Code_postal_et_commune__contains'), false);
  assert.ok(Number(requested.searchParams.get('Latitude__greater')) < 43.1882);
  assert.ok(Number(requested.searchParams.get('Longitude__less')) > 5.6175);
  for (const suffix of ['&radius=10', '&postal=13600', '&latitude=90']) {
    assert.equal((await fetch(url + suffix, { headers })).status, 400);
  }
  for (const suffix of ['radius=0', 'radius=51', 'radius=abc', 'latitude=91', 'longitude=181']) {
    const changed = new URL(url);
    const [key, value] = suffix.split('=');
    changed.searchParams.set(key, value);
    assert.equal((await fetch(changed, { headers })).status, 400);
  }
  assert.equal((await fetch(`${f.base}/api/datatourisme?commune=Paris&radius=10`, { headers })).status, 400);
  const tinyCoordinate = new URL(url);
  tinyCoordinate.searchParams.set('longitude', '1e-7');
  assert.equal((await fetch(tinyCoordinate, { headers })).status, 200);

  const acrossDateLine = await searchDatatourisme('Exemple', {
    latitude: 0, longitude: 179.99, radius: 5,
    fetchImpl: async url => {
      assert.equal(url.searchParams.has('Longitude__greater'), false);
      return new Response(JSON.stringify({ data: [{ ...sourceRecord, Latitude: 0, Longitude: -179.99 }], meta: { total: 1 } }));
    }
  });
  assert.equal(acrossDateLine.results.length, 1);
  const polar = await searchDatatourisme('Exemple', {
    latitude: 90, longitude: 0, radius: 5,
    fetchImpl: async url => {
      assert.equal(url.searchParams.has('Longitude__greater'), false);
      assert.ok(Number(url.searchParams.get('Latitude__less')) > 90);
      return new Response(JSON.stringify({ data: [{ ...sourceRecord, Latitude: 90, Longitude: 180 }], meta: { total: 1 } }));
    }
  });
  assert.equal(polar.results.length, 1);
});

test('radius selection works on local and public agenda', { skip: !browserPath, timeout: 120000 }, async t => {
  const commune = { ...communesFixture[1], centre: { type: 'Point', coordinates: [5.6175, 43.1882] } };
  let directoryRecords = [commune];
  const nearby = { ...sourceRecord, Nom_du_POI: 'À proximité', Code_postal_et_commune: '13600#Voisine', Latitude: 43.20, Longitude: 5.6175 };
  const further = { ...nearby, Nom_du_POI: 'Un peu plus loin', Latitude: 43.21 };
  const outside = { ...nearby, Nom_du_POI: 'Trop loin', Latitude: 43.27, Longitude: 5.72 };
  const f = await fixture(t, {
    fetchCommunes: async () => new Response(JSON.stringify(directoryRecords)),
    fetchDatatourisme: async () => new Response(JSON.stringify({ data: [further, nearby, outside], meta: { total: 26 } }))
  });
  const publicDir = path.resolve(__dirname, '..', '..', 'docs');
  const assets = new Map([['/', 'index.html'], ['/public.js?v=20261221a', 'public.js'], ['/consultation.css?v=20261217a', 'consultation.css']]);
  const server = http.createServer(async (req, res) => {
    const filename = assets.get(req.url);
    if (!filename) { res.writeHead(404); res.end(); return; }
    const type = filename.endsWith('.html') ? 'text/html' : filename.endsWith('.js') ? 'text/javascript' : 'text/css';
    res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
    res.end(await fs.readFile(path.join(publicDir, filename)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const local = await browser.page(f.base, "document.readyState === 'complete'");
  const publicPage = await browser.page(`http://127.0.0.1:${server.address().port}/`, "document.readyState === 'complete'");
  for (const page of [local, publicPage]) {
    await page.evaluate(`window.searchScrolls = []; window.testReducedMotion = false;
      window.matchMedia = () => ({ matches: window.testReducedMotion });
      const originalScroll = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function(options) {
        if (['source-status', 'national-status'].includes(this.id)) window.searchScrolls.push({ id: this.id, ...options });
        else originalScroll.call(this, options);
      }`);
  }
  await publicPage.evaluate(`window.directoryRecords = [${JSON.stringify(commune)}]; window.fetch = async (input) => {
    const url = new URL(input);
    if (url.hostname === 'geo.api.gouv.fr') return new Response(JSON.stringify(window.directoryRecords));
    if (url.hostname === 'tabular-api.data.gouv.fr') return new Response(JSON.stringify({data: [${JSON.stringify(further)}, ${JSON.stringify(nearby)}, ${JSON.stringify(outside)}], meta: {total: 26}}));
    throw new Error('Requête inattendue');
  }`);
  for (const [page, results, city, radius, submit, status, cards, next, searchForm, start] of [
    [local, '#commune-finder-results', '#source-commune', '#source-radius', '#source-submit', '#source-status', '#source-results', '#source-next', '#source-search', '#source-date-start'],
    [publicPage, '#commune-results', '#national-city', '#national-radius', '#national-submit', '#national-status', '#national-results', '#national-next', '#national-form', '#date-start']
  ]) {
    if (page === local) {
      assert.match(await page.evaluate(`document.getElementById(document.querySelector('${radius}').getAttribute('aria-describedby')).textContent`),
        /petit village.*à vol d’oiseau.*sans coordonnées/us);
    } else {
      assert.equal(await page.evaluate("document.getElementById('national-radius-help')"), null);
    }
    for (const width of [1200, 390]) {
      await page.viewport(width, 900);
      const layout = await page.evaluate(`(() => {
        const form = document.querySelector('${searchForm}');
        const groups = [...form.querySelectorAll(':scope > .fields, :scope > .filter-frame > .fields')];
        const rects = groups.map(group => group.getBoundingClientRect());
        const controls = [...groups.flatMap(group => [...group.querySelectorAll('input, select')])].map(control => control.getBoundingClientRect());
        return {
          gaps: rects.slice(1).map((rect, index) => rect.top - rects[index].bottom),
          heights: controls.map(rect => rect.height),
          first: {left: controls[0].left, top: controls[0].top, bottom: controls[0].bottom},
          second: {left: controls[1].left, top: controls[1].top},
          overflow: document.documentElement.scrollWidth > innerWidth
        };
      })()`);
      assert.ok(layout.gaps.every(gap => gap >= 15), JSON.stringify(layout));
      assert.ok(Math.max(...layout.heights) - Math.min(...layout.heights) <= 1, JSON.stringify(layout));
      assert.equal(layout.overflow, false);
      if (page === publicPage) {
        const frame = await page.evaluate(`(() => {
          const frame = document.querySelector('#national-form > .filter-frame');
          const rect = frame.getBoundingClientRect();
          return { ids: [...frame.querySelectorAll('input, select')].map(control => control.id),
            submit: frame.contains(document.getElementById('national-submit')),
            submitBelowFields: document.getElementById('national-submit').getBoundingClientRect().top >=
              document.getElementById('date-end').getBoundingClientRect().bottom,
            border: parseFloat(getComputedStyle(frame).borderTopWidth),
            radius: parseFloat(getComputedStyle(frame).borderTopLeftRadius),
            left: rect.left, right: rect.right, width: innerWidth };
        })()`);
        assert.deepEqual(frame.ids, ['national-city', 'commune-department', 'national-type', 'national-radius', 'date-start', 'date-end']);
        assert.ok(frame.submit && frame.submitBelowFields && frame.border > 0 && frame.radius > 0 && frame.left >= 0 && frame.right <= frame.width);
        const actions = await page.evaluate(`(() => {
          const buttons = [...document.querySelectorAll('#national-form > .actions button, #national-form > .filter-frame > .actions button')];
          return buttons.map(button => {
            const rect = button.getBoundingClientRect();
            return {id: button.id, top: rect.top, left: rect.left, right: rect.right};
          });
        })()`);
        assert.deepEqual(actions.map(action => action.id), ['national-submit', 'national-today', 'national-weekend', 'national-dates-clear']);
        assert.ok(actions[0].top < actions[1].top);
        if (width === 1200) {
          assert.ok(actions.slice(1).every(action => Math.abs(action.top - actions[1].top) < 1));
          assert.ok(actions.slice(2).every((action, index) => action.left > actions[index + 1].right));
        }
        assert.doesNotMatch(await page.text('#national-form'), /Après un changement de département, de type ou de distance/u);
      }
      if (width < 600) {
        assert.ok(Math.abs(layout.first.left - layout.second.left) < 1);
        assert.ok(layout.second.top > layout.first.bottom);
      } else {
        assert.ok(layout.second.left > layout.first.left);
        assert.ok(Math.abs(layout.first.top - layout.second.top) < 1);
      }
    }
    await page.viewport(1200, 900);
    if (page === publicPage) {
      await page.click('#national-form a[href="#national-submit"]');
      assert.equal(await page.evaluate('document.activeElement.id'), 'national-submit');
    }
    assert.equal(await page.evaluate("document.querySelectorAll('.primary-search input[type=search]').length"), 1);
    assert.equal(await page.evaluate("document.querySelector('.primary-search .commune-help')"), null);
    assert.equal(await page.evaluate("document.querySelector('.primary-search').textContent.includes('La recherche propose aussi les communes correspondantes')"), false);
    assert.equal(await page.evaluate("document.querySelector('.primary-search').textContent.includes('Pour un rayon, choisissez une commune')"), false);
    assert.equal(await page.evaluate("document.querySelector('.primary-search .search-privacy')"), null);
    assert.equal(await page.evaluate(`document.querySelectorAll('${searchForm} .search-step').length`), 0);
    assert.equal(await page.evaluate(`document.querySelector('label[for="${start.slice(1)}"]').textContent`), 'À partir du (facultatif)');
    assert.equal(await page.evaluate(`document.querySelector('${searchForm}').contains(document.querySelector('${start}'))`), true);
    await page.fill(city, 'Saint-Martin');
    await page.select(radius, '10');
    await page.evaluate(`(() => { const input = document.querySelector('${start}'); input.value = '2027-06-15'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.click(submit);
    await page.wait(`document.querySelectorAll('${cards} article').length === 2`);
    const directoryStatus = results === '#commune-results' ? '#commune-status' : '#commune-finder-status';
    assert.equal(await page.text(directoryStatus), '');
    assert.match(await page.text('#commune-selected'), /65360.*sélectionné/u);
    assert.equal(await page.evaluate(`document.querySelector('${start}').value`), '2027-06-15');
    await page.wait(`document.querySelectorAll('${cards} article').length === 2`);
    assert.deepEqual(await page.evaluate('window.searchScrolls'), [{ id: status.slice(1), behavior: 'smooth', block: 'start' }]);
    assert.match(await page.text(cards), /À proximité/u);
    assert.ok((await page.text(cards)).indexOf('À proximité') < (await page.text(cards)).indexOf('Un peu plus loin'));
    assert.match(await page.text(cards), /À environ 1,3 km de Saint-Martin \(à vol d’oiseau\)/u);
    assert.doesNotMatch(await page.text(cards), /Trop loin/u);
    if (page === publicPage) {
      assert.doesNotMatch(await page.text(status), /Page \d|résultat\(s\) affiché|zone approximative|plus proche au plus éloigné/u);
      assert.match(await page.text(status), /sans correspondance non affiché/u);
    } else {
      assert.match(await page.text(status), /10 km.*page/us);
      assert.match(await page.text(status), /plus proche au plus éloigné/u);
    }
    await page.evaluate('window.testReducedMotion = true');
    await page.click(next);
    if (page === publicPage) {
      await page.wait("!document.getElementById('national-previous').disabled");
      assert.doesNotMatch(await page.text(status), /Page \d|résultat\(s\) affiché|zone approximative|plus proche au plus éloigné/u);
    } else {
      await page.wait(`document.querySelector('${status}').textContent.includes('Page 2')`);
    }
    assert.deepEqual(await page.evaluate('window.searchScrolls'), [
      { id: status.slice(1), behavior: 'smooth', block: 'start' },
      { id: status.slice(1), behavior: 'auto', block: 'start' }
    ]);
    await page.select(radius, '0');
    assert.match(await page.text(status), /critères ont changé/u);
    await page.click(submit);
    await page.wait(`document.querySelector('${status}').textContent.includes('Page 1')`);
    assert.doesNotMatch(await page.text(cards), /À proximité/u);
    assert.doesNotMatch(await page.text(cards), /À environ .* km de Saint-Martin/u);
    await page.select(radius, '10');
    await page.fill(city, 'Autre');
    assert.equal(await page.evaluate("document.getElementById('commune-agenda-links').hidden"), true);
    await page.click(submit);
    assert.match(await page.text(status), /[Cc]hoisissez une commune/u);
    await page.fill(city, '65360');
    await page.click(submit);
    await page.wait(`document.querySelectorAll('${cards} article').length === 2`);
    assert.match(await page.text('#commune-selected'), /65360.*sélectionné/u);

    directoryRecords = [{ ...commune, codesPostaux: ['65360', '65361'] }];
    await publicPage.evaluate(`window.directoryRecords = ${JSON.stringify([{ ...commune, codesPostaux: ['65360', '65361'] }])}`);
    await page.fill(city, 'Saint-Martin');
    await page.click(submit);
    await page.wait(`document.querySelectorAll('${results} button').length === 2`);
    assert.equal(await page.text('#commune-selected'), '');
    assert.equal(await page.evaluate(`document.querySelectorAll('${cards} article').length`), 0);

    directoryRecords = [];
    await publicPage.evaluate('window.directoryRecords = []');
    await page.fill(city, 'Inconnue');
    await page.click(submit);
    await page.wait(`document.querySelector('${status}').textContent.includes('Aucune commune utilisable')`);
    assert.equal(await page.evaluate(`document.querySelectorAll('${cards} article').length`), 0);

    directoryRecords = [communesFixture[1]];
    await publicPage.evaluate(`window.directoryRecords = ${JSON.stringify([communesFixture[1]])}`);
    await page.fill(city, 'Saint-Martin');
    await page.click(submit);
    await page.wait(`document.querySelectorAll('${results} button').length === 1`);
    assert.equal(await page.text('#commune-selected'), '');
    assert.match(await page.text(status), /Coordonnées indisponibles.*Commune uniquement/u);
    await page.click(`${results} button`);
    assert.match(await page.text(status), /coordonnées/u);
    directoryRecords = [commune];
    await publicPage.evaluate(`window.directoryRecords = [${JSON.stringify(commune)}]`);
  }
  await publicPage.evaluate(`window.directoryRecords = [${JSON.stringify({
    ...commune, departement: { nom: 'Territoire inconnu', code: '975' }
  })}]`);
  await publicPage.fill('#national-city', 'Saint-Martin');
  await publicPage.click('#national-submit');
  await publicPage.wait("document.getElementById('commune-selected').textContent.includes('Département non reconnu')");
  assert.equal(await publicPage.evaluate("document.getElementById('commune-agenda-links').hidden"), true);
});

test('one search combines events and commune choices without mixing homonyms', {
  skip: !browserPath, timeout: 120000
}, async t => {
  let directoryUnavailable = false;
  const records = [
    { ...sourceRecord, Nom_du_POI: 'Événement du Gers', Code_postal_et_commune: '32300#Saint-Martin' },
    { ...sourceRecord, Nom_du_POI: 'Événement des Pyrénées', Code_postal_et_commune: '65360#Saint-Martin' }
  ];
  const f = await fixture(t, {
    fetchCommunes: async () => directoryUnavailable
      ? new Response('', { status: 503 }) : new Response(JSON.stringify(communesFixture)),
    fetchDatatourisme: async () => new Response(JSON.stringify({ data: records, meta: { total: 2 } }))
  });
  const publicDir = path.resolve(__dirname, '..', '..', 'docs');
  const assets = new Map([['/', 'index.html'], ['/public.js?v=20261221a', 'public.js'], ['/consultation.css?v=20261217a', 'consultation.css']]);
  const server = http.createServer(async (req, res) => {
    const filename = assets.get(req.url);
    if (!filename) { res.writeHead(404); res.end(); return; }
    const type = filename.endsWith('.html') ? 'text/html' : filename.endsWith('.js') ? 'text/javascript' : 'text/css';
    res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
    res.end(await fs.readFile(path.join(publicDir, filename)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const local = await browser.page(f.base, "document.readyState === 'complete'");
  const publicPage = await browser.page(`http://127.0.0.1:${server.address().port}/`, "document.readyState === 'complete'");
  await publicPage.evaluate(`window.directoryUnavailable = false; window.fetch = async input => {
    const url = new URL(input);
    if (url.hostname === 'geo.api.gouv.fr') return window.directoryUnavailable
      ? new Response('', {status: 503}) : new Response(JSON.stringify(${JSON.stringify(communesFixture)}));
    if (url.hostname === 'tabular-api.data.gouv.fr') return new Response(JSON.stringify({data: ${JSON.stringify(records)}, meta: {total: 2}}));
    throw new Error('Requête inattendue');
  }`);
  for (const [page, city, department, radius, submit, choices, directoryStatus, status, results] of [
    [local, '#source-commune', '#commune-finder-department', '#source-radius', '#source-submit', '#commune-finder-results', '#commune-finder-status', '#source-status', '#source-results'],
    [publicPage, '#national-city', '#commune-department', '#national-radius', '#national-submit', '#commune-results', '#commune-status', '#national-status', '#national-results']
  ]) {
    await page.evaluate(`window.resultScrolls = 0; const originalScroll = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function(options) {
        if (this.id === '${status.slice(1)}') window.resultScrolls++;
        else originalScroll.call(this, options);
      }`);
    await page.fill(city, 'Saint-Martin');
    await page.select(radius, '10');
    await page.click(submit);
    await page.wait(`document.querySelectorAll('${choices} button').length === 2`);
    assert.equal(await page.evaluate(`document.querySelectorAll('${results} article').length`), 0);
    assert.equal(await page.text('#commune-selected'), '');
    await page.select(radius, '0');
    await page.click(submit);
    await page.wait(`document.querySelectorAll('${choices} button').length === 2`);
    assert.equal(await page.text(directoryStatus), '');
    await page.wait(`document.querySelectorAll('${results} article').length === 2`);
    assert.equal(await page.evaluate('window.resultScrolls'), 0);
    assert.match(await page.text(choices), /32300.*Gers.*65360.*Hautes-Pyrénées/us);
    await page.click(`${choices} button:last-child`);
    await page.wait(`document.querySelectorAll('${results} article').length === 1`);
    assert.match(await page.text(results), /Événement des Pyrénées/u);
    assert.doesNotMatch(await page.text(results), /Événement du Gers/u);
    await page.select(radius, '10');
    await page.click(submit);
    assert.match(await page.text(status), /coordonnées/u);
    await page.fill(city, 'Saint-Martin');
    await page.select(department, '65');
    directoryUnavailable = true;
    await publicPage.evaluate('window.directoryUnavailable = true');
    await page.click(submit);
    await page.wait(`document.querySelector('${directoryStatus}').textContent.includes('indisponible')`);
    assert.match(await page.text(status), /Répertoire des communes indisponible/u);
    assert.equal(await page.evaluate(`document.querySelectorAll('${results} article').length`), 0);
    await page.select(department, '');
    await page.select(radius, '0');
    await page.click(submit);
    await page.wait(`document.querySelectorAll('${results} article').length === 2`);
    await page.wait(`document.querySelector('${directoryStatus}').textContent.includes('indisponible')`);
    assert.match(await page.text(directoryStatus), /indisponible/u);
    assert.match(await page.text(status), /Page 1/u);
    directoryUnavailable = false;
    await publicPage.evaluate('window.directoryUnavailable = false');
  }
});

test('local commune search ignores stale responses after a department change', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(f.base, "document.readyState === 'complete'");
  await page.evaluate(`window.pendingDirectories = []; const originalFetch = window.fetch;
    window.fetch = (input, options) => String(input).startsWith('/api/communes?')
      ? new Promise(resolve => window.pendingDirectories.push({resolve, signal: options.signal}))
      : originalFetch(input, options)`);
  await page.fill('#source-commune', 'Saint-Martin');
  await page.select('#commune-finder-department', '65');
  await page.click('#source-submit');
  await page.wait('window.pendingDirectories.length === 1');
  await page.select('#commune-finder-department', '32');
  assert.equal(await page.evaluate('window.pendingDirectories[0].signal.aborted'), true);
  await page.click('#source-submit');
  await page.wait('window.pendingDirectories.length === 2');
  await page.evaluate("window.pendingDirectories[0].resolve(new Response('', {status: 400}))");
  await page.evaluate('new Promise(resolve => setTimeout(resolve, 50))');
  assert.match(await page.text('#commune-finder-status'), /Recherche des communes/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#commune-finder-results button').length"), 0);
  await page.evaluate(`window.pendingDirectories[1].resolve(new Response(JSON.stringify({communes: [{
    nom: 'Saint-Martin', codesPostaux: ['32300'], departement: 'Gers', codeDepartement: '32'
  }]})))`);
  await page.wait("document.querySelectorAll('#commune-finder-results button').length === 1");
  assert.match(await page.text('#commune-finder-results'), /32300.*Gers/u);
});

test('public search places advertising placeholders after every ten visible results', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const publicDir = path.resolve(__dirname, '..', '..', 'docs');
  const assets = new Map([['/', 'index.html'], ['/public.js?v=20261221a', 'public.js'], ['/consultation.css?v=20261217a', 'consultation.css']]);
  const server = http.createServer(async (req, res) => {
    const filename = assets.get(req.url);
    if (!filename) { res.writeHead(404); res.end(); return; }
    const type = filename.endsWith('.html') ? 'text/html' : filename.endsWith('.js') ? 'text/javascript' : 'text/css';
    res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
    res.end(await fs.readFile(path.join(publicDir, filename)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`http://127.0.0.1:${server.address().port}/`, "document.readyState === 'complete'");
  assert.equal(await page.evaluate("document.getElementById('agenda-links-panel').open"), false);
  assert.equal(await page.evaluate("document.querySelector('section[aria-labelledby=autres]').textContent.includes('Ces liens ouvrent des sites tiers uniquement')"), false);
  assert.equal(await page.evaluate("document.querySelector('section[aria-labelledby=collectivites]').textContent.includes('votre navigateur transmet votre recherche')"), false);
  assert.equal(await page.evaluate("document.querySelector('section[aria-labelledby=collectivites]').textContent.includes('Le classement des brocantes peut être incomplet')"), false);
  await page.evaluate(`window.searchScrolls = [];
    const originalScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function(options) {
      if (['national-status', 'collectivite-status'].includes(this.id)) window.searchScrolls.push(this.id);
      else originalScroll.call(this, options);
    }`);
  await page.evaluate(`window.resultCount = 0; window.requestedHosts = [];
    window.fetch = async input => {
      const url = new URL(input);
      window.requestedHosts.push(url.hostname);
      if (url.hostname === 'geo.api.gouv.fr') return new Response('[]');
      if (url.hostname === 'tabular-api.data.gouv.fr') {
        const data = Array.from({length: window.resultCount}, (_, i) => ({
          ...${JSON.stringify(sourceRecord)}, Nom_du_POI: 'Événement ' + i,
          Code_postal_et_commune: '75001#Paris',
          Periodes_regroupees: i < 12 ? '2027-06-15<->2027-06-15' : '2027-06-16<->2027-06-16'
        }));
        return new Response(JSON.stringify({data, meta: {total: 26}}));
      }
      if (url.hostname === 'opendata.clermontmetropole.eu') {
        const results = Array.from({length: window.resultCount}, (_, i) => ({
          ...${JSON.stringify(collectiviteRecords.clermont)}, nom: 'Manifestation ' + i,
          ouverture_datefin: '2027-06-15'
        }));
        return new Response(JSON.stringify({results, total_count: 26}));
      }
      throw new Error('Requête inattendue : ' + url.hostname);
    }`);
  const positions = selector => page.evaluate(`(() => {
    const children = [...document.querySelectorAll('${selector} article.event, ${selector} .result-ad')];
    return children.filter(e => e.classList.contains('result-ad')).map(ad => ({
      position: children.slice(0, children.indexOf(ad)).filter(e => e.matches('article.event')).length,
      previousIsEvent: ad.previousElementSibling.matches('article.event'),
      label: ad.getAttribute('aria-label')
    }));
  })()`);
  await page.fill('#national-city', 'Paris');
  for (const count of [9, 10, 19, 20, 25]) {
    await page.evaluate(`window.resultCount = ${count}`);
    await page.click('#national-submit');
    await page.wait(`document.querySelectorAll('#national-results article').length === ${count}`);
    const expected = Array.from({ length: Math.floor(count / 10) }, (_, index) =>
      ({ position: (index + 1) * 10, previousIsEvent: true, label: 'Publicité en préparation' }));
    assert.deepEqual(await positions('#national-results'), expected);
  }
  for (const width of [1200, 320]) {
    await page.viewport(width, 800);
    const groups = await page.evaluate(`Array.from(document.querySelectorAll('#national-results .date-group'), group => {
      const heading = group.querySelector('.date-heading');
      const badge = group.querySelector('.date-badge');
      const items = group.querySelector('.date-group-items');
      const rect = items.getBoundingClientRect();
      return { label: heading.textContent, count: items.querySelectorAll('article.event').length,
        color: getComputedStyle(items).borderLeftColor, badgeColor: getComputedStyle(badge).backgroundColor,
        headingRadius: getComputedStyle(heading).borderTopLeftRadius,
        cardRadius: getComputedStyle(items.querySelector('article.event')).borderBottomLeftRadius,
        bracketRadius: getComputedStyle(items, '::before').borderTopLeftRadius,
        left: rect.left, right: rect.right, width: innerWidth, scroll: document.documentElement.scrollWidth };
    })`);
    assert.deepEqual(groups.map(group => group.count), [12, 13]);
    assert.match(groups[0].label, /15 juin 2027/);
    assert.match(groups[1].label, /16 juin 2027/);
    assert.notEqual(groups[0].color, groups[1].color);
    for (const group of groups) {
      assert.equal(group.color, group.badgeColor);
      assert.ok(parseFloat(group.headingRadius) > 0 && parseFloat(group.cardRadius) > 0);
      assert.ok(parseFloat(group.bracketRadius) > 0);
      assert.ok(group.left >= 0 && group.right <= group.width && group.scroll <= group.width);
    }
  }
  await page.evaluate("(() => { const input = document.getElementById('date-start'); input.value = '2027-06-16'; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 13);
  assert.deepEqual(await positions('#national-results'), [{ position: 10, previousIsEvent: true, label: 'Publicité en préparation' }]);
  await page.click('#national-dates-clear');
  await page.evaluate('window.resultCount = 9');
  await page.click('#national-next');
  await page.wait("document.getElementById('national-status').textContent.includes('Page 2')");
  assert.deepEqual(await positions('#national-results'), []);

  await page.select('#collectivite-source', 'clermont');
  await page.fill('#collectivite-city', 'Clermont-Ferrand');
  await page.evaluate('window.resultCount = 25');
  await page.click('#collectivite-form button');
  await page.wait("document.querySelectorAll('#collectivite-results article').length === 25");
  assert.equal(await page.evaluate("window.searchScrolls.at(-1)"), 'collectivite-status');
  assert.equal(await page.evaluate("document.querySelectorAll('#collectivite-results .date-group article.event').length"), 25);
  assert.deepEqual(await positions('#collectivite-results'), [
    { position: 10, previousIsEvent: true, label: 'Publicité en préparation' },
    { position: 20, previousIsEvent: true, label: 'Publicité en préparation' }
  ]);
  assert.ok((await page.evaluate('window.requestedHosts')).every(host =>
    ['geo.api.gouv.fr', 'tabular-api.data.gouv.fr', 'opendata.clermontmetropole.eu'].includes(host)));
});

test('browser can select a village without overwriting an event draft', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const requests = [];
  const communeRequests = [];
  const f = await fixture(t, {
    fetchCommunes: async url => {
      communeRequests.push(url.searchParams.get('codeDepartement'));
      const department = url.searchParams.get('codeDepartement');
      return new Response(JSON.stringify(communesFixture.filter(item => !department || item.departement.code === department)));
    },
    fetchDatatourisme: async url => {
      requests.push(url.searchParams.get('Code_postal_et_commune__contains'));
      return new Response(JSON.stringify({
        data: [{ ...sourceRecord, Code_postal_et_commune: '65360#Saint-Martin' }],
        meta: { total: 26 }
      }));
    }
  });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(f.base, "document.readyState === 'complete' && document.getElementById('status').textContent.includes('Aucun')");
  await page.reduceMotion();
  assert.equal(await page.text('#agenda-links-panel > summary'), 'France entière');
  assert.equal(await page.evaluate("document.getElementById('agenda-links-panel').open"), false);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-panel .agenda-links-group a').checkVisibility()"), false);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-panel .agenda-links-group:last-of-type a').checkVisibility()"), false);
  assert.equal(await page.evaluate("document.querySelectorAll('#agenda-links-panel .agenda-links-group a').length"), 604);
  await page.click('#agenda-links-panel summary');
  assert.equal(await page.evaluate("document.getElementById('agenda-links-panel').open"), true);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-panel .agenda-links-group a').checkVisibility()"), true);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-panel .agenda-links-group:last-of-type a').checkVisibility()"), true);
  await page.click('#agenda-links-panel summary');
  assert.equal(await page.evaluate("document.getElementById('agenda-links-panel').open"), false);
  await page.click('#agenda-links-panel summary');
  assert.equal(await page.evaluate("document.querySelectorAll('section[aria-labelledby=\"titre-autres-agendas\"] a[target=\"_blank\"][rel=\"noopener noreferrer\"]').length"), 604);
  assert.equal(await page.evaluate("!!document.querySelector('section[aria-labelledby=\"titre-autres-agendas\"] a[href=\"https://allezonsort.fr/\"]')"), true);
  assert.equal(await page.evaluate("!!document.querySelector('section[aria-labelledby=\"titre-autres-agendas\"] a[href^=\"https://data.paysdelaloire.fr/explore/dataset/234400034_070-002\"]')"), true);
  assert.match(await page.text('section[aria-labelledby="titre-autres-agendas"]'), /Lille.*Lyon.*Marseille.*Rennes.*Strasbourg/us);
  for (const url of [
    'https://973.agendaculturel.fr/',
    'https://www.reunionest.fr/agenda-et-evenements',
    'https://www.ot-mariegalante.com/manifestations',
    'https://www.vivre-a-spm.fr/agendas/',
    'https://www.escape-sxm.com/calendrier-evenements-saint-martin.html',
    'https://vivospot.fr/departement/cher',
    'https://www.visit.alsace/agenda-sorties-evenements/',
    'https://www.hautegaronnetourisme.com/bouger-et-sortir/sortir-se-divertir/tout-agenda/',
    'https://vivospot.fr/departement/bouches-du-rhone',
    'https://www.paris.fr/quefaire',
    'https://vivospot.fr/departement/rhone',
    'https://destination.hauts-de-seine.fr/tous-les-evenenements-dans-les-hauts-de-seine.html',
    'https://www.tourisme-valdemarne.com/agendas/tout-lagenda/',
    'https://www.deux-sept.media/agenda',
    'https://vivospot.fr/departement/haute-corse',
    'https://sud-martinique-tourisme.com/agenda/',
    'https://www.ouest-lareunion.com/agenda',
    'https://www.spm-tourisme.fr/profiter/les-grands-evenements/',
    'https://tahititourisme.pf/agenda/',
    'https://www.nouvellecaledonie.travel/pro/annuaire/evenements/',
    'https://www.ain-tourisme.com/sejourner/ou-sortir/agenda-nouveautes/agenda-du-moment/',
    'https://www.alpes-isere.com/decouvrir-l-isere/agenda/evenements/',
    'https://www.loire.fr/jcms/lw_1154052/fr/agenda',
    'https://www.herault-tourisme.com/fr/agenda/voir-tout-lagenda/',
    'https://vivospot.fr/departement/hautes-alpes',
    'https://www.essonnetourisme.com/agenda/',
    'https://www.tourisme-seine-et-marne.fr/agenda/',
    'https://www.tourisme93.com/document.php?pagendx=710',
    'https://vivospot.fr/departement/val-d-oise',
    'https://vivospot.fr/departement/yvelines',
    'https://vivospot.fr/departement/cote-d-or',
    'https://www.cotedor.fr/liste-des-evenements',
    'https://www.dijon.fr/toute-lactu-de-dijon/agenda/',
    'https://vivospot.fr/departement/saone-et-loire',
    'https://vivospot.fr/departement/yonne',
    'https://vivospot.fr/departement/indre-et-loire',
    'https://vivospot.fr/departement/loir-et-cher',
    'https://vivospot.fr/departement/nievre',
    'https://vivospot.fr/departement/indre',
    'https://tourisme-meurtheetmoselle.fr/accueil/agenda/',
    'https://sortir.vosges.fr/tous-les-evenements/',
    'https://www.anjou-tourisme.com/fr/agenda/vos-evenements/tous-les-evenements',
    'https://nouvelle-aquitaine.decouverte.org/agenda/charente-maritime/',
    'https://www.tourismecorreze.com/fr/tourisme/agenda.html',
    'https://www.gironde-tourisme.com/pratique/agenda/tout-lagenda/',
    'https://nouvelle-aquitaine.decouverte.org/agenda/lot-et-garonne/',
    'https://nouvelle-aquitaine.decouverte.org/agenda/pyrenees-atlantiques/',
    'https://www.tourisme-vienne.com/agenda/agenda/',
    'https://www.aube-champagne.com/fr/votre-agenda/',
    'https://tourisme-en-champagne.com/agenda/',
    'https://evasion.lenord.fr/sortir/tout-lagenda/',
    'https://www.oisetourisme.com/agenda/',
    'https://www.seine-maritime-tourisme.com/agenda/tout-agenda/',
    'https://www.tourisme-alpes-haute-provence.com/agenda/',
    'https://www.explorenicecotedazur.com/evenements/agenda-de-tous-les-evenements/',
    'https://www.visitvar.fr/agenda/tout-lagenda',
    'https://www.provenceguide.com/agenda/offres-8-1.html',
    'https://www.sud-ardeche-tourisme.com/se-divertir/animations-et-festivites/',
    'https://www.drome-cestmanature.com/preparez-votre-sejour/l-agenda/',
    'https://www.haute-savoie-tourisme.org/evenements',
    'https://www.puydedome-tourisme.com/agenda/tout-agenda/',
    'https://www.explore-savoie.com/agenda/',
    'https://www.tourisme28.com/agenda/',
    'https://www.tourismeloiret.com/fr/agenda/tout-lagenda',
    'https://www.destination-mayenne.com/on-vous-dit-tout/agenda-complet/',
    'https://www.sarthetourisme.com/l-agenda/',
    'https://bretagne.decouverte.org/agenda/cotes-d-armor/',
    'https://bretagne.decouverte.org/agenda/finistere/',
    'https://www.ille-et-vilaine-tourisme.bzh/agenda/tous-les-evenements/',
    'https://bretagne.decouverte.org/agenda/morbihan/',
    'https://vivospot.fr/departement/loire-atlantique',
    'https://www.ardennes.com/preparer-son-sejour/agenda/',
    'https://aisne.com/evenements',
    'https://www.pas-de-calais-tourisme.com/agenda/',
    'https://www.somme-tourisme.com/jorganise/agenda/',
    'https://www.ornetourisme.com/agenda/',
    'https://www.sudcharentetourisme.fr/agenda/',
    'https://www.tourismelandes.com/preparer-mon-sejour/agenda/agenda-landes/',
    'https://www.tourisme-hautes-pyrenees.com/guide-voyage/tout-agenda/',
    'https://www.tourisme-pyreneesorientales.com/agenda/',
    'https://www.mosl.fr/fr/decouvrir-la-moselle/destination/calendrier-des-manifestations',
    'https://www.tourisme-deux-sevres.com/planifiez-votre-sejour/agenda/tout-lagenda/',
    'https://www.audetourisme.com/fr/agenda/complet/',
    'https://www.tourismegard.com/agenda/plus-devenements/',
    'https://www.vendee.fr/agenda',
    'https://www.allier-tourisme.com/festivals-manifestations/tous-les-evenements-660-1.html',
    'https://www.visitlimousin.com/sejourner/lagenda/',
    'https://www.tourisme-lot.com/agenda/',
    'https://www.tourisme-tarn.com/agenda-tarnais/tout-lagenda/',
    'https://www.myhauteloire.fr/agenda/agenda-de-la-haute-loire/',
    'https://www.attitude-manche.fr/grands-evenements/agenda/',
    'https://www.dordogne-perigord-tourisme.fr/preparer-son-sejour/agenda-des-animations/agenda-toutes-animations/',
    'https://www.tourisme-gers.com/agenda/tout-lagenda/',
    'https://www.bienvenue-hautemarne.fr/agenda-et-grands-evenements/tout-lagenda/',
    'https://www.lameuse.fr/je-visite/agenda-des-sorties',
    'https://www.ariegepyrenees.com/preparer/agenda/tout-lagenda/',
    'https://www.lozere-tourisme.com/agenda-evenements/agenda/',
    'https://www.cantal-destination.com/temps-forts-et-animations/tout-l-agenda-cantal/',
    'https://www.explore-calvados.com/agenda-du-calvados/tout-l-agenda/',
    'https://www.tourisme-creuse.com/toute-la-creuse/agenda/tout-lagenda/',
    'https://www.tourisme-aveyron.com/fr/evenements/agenda-aveyron',
    'https://www.tourisme-tarnetgaronne.fr/agenda/tout-lagenda/',
    'https://www.sortiramayotte.fr/events',
    'https://samedis.fr/',
    'https://ouchiner.com/calendrier/',
    'https://musees.isere.fr/liste-agendas',
    'https://www.doubs.travel/sejourner/agenda/',
    'https://hautesaonetourisme.com/sejourner/visiter/agenda/',
    'https://www.jura-tourism.com/en-ce-moment/tout-lagenda-du-jura/',
    'https://www.belfort-tourisme.com/agenda-fr/',
    'https://www.enpaysdelaloire.com/fetes-et-manifestations',
    'https://agenda.corsica/',
    'https://www.martinique-tour.com/pratique/agenda-2/',
    'https://klf.re/agenda/',
    'https://www.auvergnerhonealpes-tourisme.com/agenda/',
    'https://www.berryprovince.com/evenements-agenda/',
    'https://www.valdeloire-france.com/organiser/agenda/',
    'https://www.tourisme-en-hautsdefrance.com/agenda/agenda-fete-et-manifestations/',
    'https://www.iledefrance.fr/tous-les-evenements',
    'https://nouvelle-aquitaine.decouverte.org/agenda/',
    'https://provence-alpes-cotedazur.com/que-faire/sortir/',
    'https://www.bourgogne-tourisme.com/sejourner/agenda/',
    'https://www.tourismebretagne.com/preparer-mon-sejour/agenda/',
    'https://www.grandest.fr/agenda/',
    'https://www.normandie-tourisme.fr/preparer-son-sejour/agenda/fetes-et-manifestations/',
    'https://www.tourisme-occitanie.com/agenda/tous-le-calendrier-evenementiel-doccitanie/',
    'https://openagenda.com/fr/ville-de-lille',
    'https://www.visiterlyon.com/sortir/l-agenda/tous-les-evenements',
    'https://www.marseille-tourisme.com/vivez-marseille-blog/agenda/',
    'https://www.tourisme-rennes.com/sortir/',
    'https://www.visitstrasbourg.fr/a-voir-a-faire-strasbourg/sortir/agenda/'
  ]) {
    assert.equal(await page.evaluate(`!!document.querySelector('section[aria-labelledby="titre-autres-agendas"] a[href="${url}"][target="_blank"][rel="noopener noreferrer"]')`), true);
  }
  assert.match(await page.text('section[aria-labelledby="titre-autres-agendas"]'), /ni recherchés ici ni enregistrés/u);
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group').length"), 25);
  assert.equal(await page.evaluate("[...document.querySelectorAll('.agenda-links-group')].find(group => group.querySelector('h3').textContent === 'Occitanie').contains(document.querySelector('a[href=\"https://www.lozere-tourisme.com/agenda-evenements/agenda/\"]'))"), true);
  await page.fill('#titre', 'Saisie conservée');
  for (const [query, url] of [
    ['PanneauPocket', 'https://app.panneaupocket.com/'],
    ['Saveur Marché', 'https://saveurmarche.app/marches-en-france.html'],
    ['Randopedestre', 'https://randopedestre.com/departements'],
    ['Guide Gaulois', 'https://guidegaulois.com/categorie/fete-de-village'],
    ['CourseProche', 'https://courseproche.fr/calendrier/marche'],
    ['Agenda Country', 'https://agendacountry.fr/?type=Bal']
  ]) {
    await page.fill('#agenda-links-query', query);
    assert.equal(await page.evaluate(`!!document.querySelector(${JSON.stringify(`.agenda-links-group li:not([hidden]) a[href="${url}"]`)})`), true);
  }
  await page.fill('#agenda-links-query', '');
  assert.equal(await page.evaluate("document.querySelectorAll('#agenda-links-group option').length"), 26);
  await page.select('#agenda-links-group', 'Guadeloupe');
  assert.match(await page.text('#agenda-links-status'), /^3 liens correspondants\.$/u);
  assert.match(await page.text('.agenda-links-group:not([hidden])'), /Marie-Galante/u);
  await page.select('#agenda-links-group', 'Saint-Barthélemy');
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group:not([hidden])').length"), 1);
  assert.equal(await page.evaluate("document.querySelector('.agenda-links-group:not([hidden]) h3').textContent"), 'Saint-Barthélemy');
  await page.select('#agenda-links-group', 'La Réunion');
  assert.match(await page.text('#agenda-links-status'), /^4 liens correspondants\.$/u);
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group:not([hidden])').length"), 1);
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  await page.select('#agenda-links-group', 'Occitanie');
  assert.match(await page.text('#agenda-links-status'), /^16 liens correspondants\.$/u);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), 'Occitanie');
  assert.match(await page.text('.agenda-links-group:not([hidden])'), /Lozère/u);
  await page.select('#agenda-links-group', '');
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group li:not([hidden])').length"), 604);
  assert.equal(await page.text('#agenda-links-status'), '604 liens affichés.');
  await page.fill('#agenda-links-query', 'ile-de-france');
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-group').value"), 'Île-de-France');
  assert.match(await page.text('#agenda-links-status'), /^8 liens correspondants\.$/u);
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group li:not([hidden])').length"), 8);
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group:not([hidden])').length"), 1);
  assert.match(await page.text('.agenda-links-group:not([hidden])'), /Essonne/u);
  await page.fill('#agenda-links-query', 'ile de france');
  assert.match(await page.text('#agenda-links-status'), /^8 liens correspondants\.$/u);
  await page.fill('#agenda-links-query', "provence alpes cote d'azur");
  assert.match(await page.text('#agenda-links-status'), /^8 liens correspondants\.$/u);
  assert.match(await page.text('.agenda-links-group:not([hidden])'), /Vaucluse/u);
  await page.fill('#agenda-links-query', 'occitanie');
  assert.match(await page.text('#agenda-links-status'), /^16 liens correspondants\.$/u);
  assert.match(await page.text('.agenda-links-group:not([hidden])'), /Lozère/u);
  await page.fill('#agenda-links-query', 'occit');
  assert.match(await page.text('#agenda-links-status'), /^2 liens correspondants\.$/u);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-group').value"), '');
  await page.fill('#agenda-links-query', 'martinique');
  assert.match(await page.text('#agenda-links-status'), /^3 liens correspondants\.$/u);
  await page.fill('#agenda-links-query', 'lozere');
  assert.match(await page.text('#agenda-links-status'), /^1 lien correspondant\.$/u);
  assert.match(await page.text('.agenda-links-group li:not([hidden])'), /Lozère/u);
  assert.equal(await page.evaluate("document.querySelector('.agenda-links-group:not([hidden]) h3').textContent"), 'Occitanie');
  await page.fill('#agenda-links-query', 'tarn');
  assert.match(await page.text('#agenda-links-status'), /^3 liens correspondants\.$/u);
  await page.fill('#agenda-links-query', 'indre');
  assert.match(await page.text('#agenda-links-status'), /^2 liens correspondants\.$/u);
  await page.fill('#agenda-links-query', '63');
  assert.match(await page.text('#agenda-links-status'), /^Département : Puy-de-Dôme\. 2 liens correspondants\.$/u);
  assert.match(await page.text('.agenda-links-group li:not([hidden])'), /Puy-de-Dôme/u);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), '63');
  for (const [code, city] of [['12', 'Terres d’Aveyron'], ['19', 'Terres de Corrèze'], ['26', 'Bésayes'], ['56', 'Saint-Barthélemy'], ['59', 'Bachy'], ['69', 'Vaugneray'], ['84', 'Saint-Saturnin-lès-Avignon']]) {
    await page.fill('#agenda-links-query', code);
    assert.ok((await page.text('.agenda-links-group:not([hidden])')).includes(city));
  }
  for (const [code, url] of [
    ['01', 'https://www.bourgenbressedestinations.fr/preparer/agenda/'],
    ['01', 'https://ville-amberieuenbugey.fr/tout-lagenda/'],
    ['01', 'https://www.belley.fr/events/'],
    ['01', 'https://www.hautbugey-tourisme.com/bouger/agenda/manifestations-evenements/'],
    ['01', 'https://www.ccdombes.fr/decouvrir/evenements/'],
    ['01', 'https://www.paysdegex-montsjura.com/agenda-animations/tout-lagenda/'],
    ['01', 'https://sortir.ccdsv.fr/tout-lagenda/'],
    ['02', 'https://www.laon.fr/VILLE_LAON_21_WEB/FR/Agenda.awp'],
    ['02', 'https://www.saint-quentin.fr/264-tous-les-evenements.htm'],
    ['02', 'https://www.chateau-thierry.fr/agenda'],
    ['02', 'https://www.grandsoissons.com/agenda/'],
    ['03', 'https://www.moulins-tourisme.com/agenda/tout-lagenda/'],
    ['03', 'https://www.ville-vichy.fr/sortir-bouger/agenda/'],
    ['04', 'https://www.dignelesbains-tourisme.com/agendas/tout-lagenda/'],
    ['04', 'https://www.castellane-verdon.com/agenda/'],
    ['04', 'https://www.haute-provence-tourisme.com/fr/que-faire-cette-semaine/'],
    ['04', 'https://www.paysdemanosque.com/tout-l-agenda.html'],
    ['83', 'https://www.paysdemanosque.com/tout-l-agenda.html'],
    ['83', 'https://www.la-provence-verte.net/ot_brignoles/actualites.php'],
    ['83', 'https://agenda.ville-draguignan.fr/'],
    ['83', 'https://www.ville-frejus.fr/ma-ville/actualites/agenda/'],
    ['83', 'https://www.hyeres.fr/agenda-hyeres/'],
    ['83', 'https://www.la-seyne.fr/evenements/liste/'],
    ['83', 'https://st-maximin.fr/agenda/'],
    ['83', 'https://www.saint-raphael.com/fr/agenda-evenements/'],
    ['83', 'https://www.ville-six-fours.fr/agenda/'],
    ['83', 'https://www.ville-lebeausset.fr/agenda-du-beausset/'],
    ['83', 'https://mairie-leluc.com/evenements/'],
    ['83', 'https://www.ville-lemuy.fr/14083-tout-l-agenda.htm'],
    ['83', 'https://www.cuers.fr/evenements/'],
    ['83', 'https://www.mairie-vidauban.fr/index.php/agenda-vidauban-complet'],
    ['83', 'https://www.ville-lagarde.fr/agenda'],
    ['83', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-la-valette-du-var/'],
    ['83', 'https://www.ollioules.fr/evenement/'],
    ['83', 'https://www.saintcyrsurmer.com/a-faire/agenda-et-marches/lagenda-complet/'],
    ['83', 'https://www.bandoltourisme.fr/mon-sejour/agenda-et-culture/tout-lagenda/'],
    ['83', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-carqueiranne/'],
    ['83', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-la-crau/'],
    ['83', 'https://www.le-pradet.fr/lagenda/'],
    ['83', 'https://www.cogolin.fr/agenda/'],
    ['83', 'https://www.ville-lalondelesmaures.fr/culture-et-sport/agenda.html'],
    ['83', 'https://www.sainttropeztourisme.com/fr/evenements-saint-tropez/agenda-evenements-saint-tropez/'],
    ['83', 'https://www.sainte-maxime.com/agenda/tout-lagenda/'],
    ['83', 'https://www.bormeslesmimosas.com/agenda/tout-lagenda/'],
    ['83', 'https://www.cavalairesurmer.fr/les-ingredients-du-bonheur/le-sens-de-la-fete/tout-lagenda/'],
    ['83', 'https://www.ot-lelavandou.fr/agenda-lavandou/tout-lagenda/'],
    ['83', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-de-saint-mandrier-sur-mer/'],
    ['83', 'https://www.paysdefayence.com/agenda/tout-lagenda/'],
    ['83', 'https://www.grimaud-provence.com/preparez/agenda/'],
    ['83', 'https://www.ville-lecastellet.fr/agenda/'],
    ['83', 'https://www.roquebrunesurargens-tourisme.fr/categorie-touristique/events/'],
    ['83', 'https://www.lafarlede.fr/mes-loisirs/agenda/'],
    ['83', 'https://www.pierrefeu-du-var.fr/evenements/'],
    ['83', 'https://www.pugetsurargens.fr/sortez-et-bougez/culture-et-evenementiel/agenda-culturel'],
    ['83', 'https://www.ville-sollies-pont.fr/fr/agenda.htm'],
    ['83', 'https://www.aups.fr/decouvrir-bouger/agenda'],
    ['83', 'https://www.la-provence-verte.net/ot_barjols/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_cotignac/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_rians/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_gareoult/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_nanslespins/actualites.php'],
    ['83', 'https://saint-zacharie.fr/category/agenda/'],
    ['83', 'https://www.tourves.fr/agenda'],
    ['83', 'https://gassin.eu/fr/animations/'],
    ['83', 'https://www.ramatuelle-tourisme.com/fr/animations/'],
    ['83', 'https://www.lacroixvalmertourisme.com/fr/sortir-se-divertir/evenements'],
    ['83', 'https://www.golfe-sainttropez-tourisme.fr/a-faire/agenda/toutes-les-animations/'],
    ['83', 'https://www.la-provence-verte.net/ot_forcalqueiret/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_neoules/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_rocbaron/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_stanastasie/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_campslasource/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_carces/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_entrecasteaux/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_leval/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_bras/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_correns/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_lacelle/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_ponteves/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_foxamphoux/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_pourrieres/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_tavernes/actualites.php'],
    ['83', 'https://www.la-provence-verte.net/ot_varages/actualites.php'],
    ['83', 'https://www.mairie-cabasse.fr/decouvrir-bouger/agenda'],
    ['83', 'https://www.flassans.fr/agenda'],
    ['83', 'https://www.lethoronet.org/agenda/'],
    ['83', 'https://www.la-provence-verte.net/ot_pourcieux/actualites.php'],
    ['83', 'https://carnoules.fr/decouvrir-bouger/animations-et-festivites/agenda'],
    ['83', 'https://www.mairie-gonfaron.fr/ma-ville/culture-et-loisirs/agenda'],
    ['83', 'https://www.pignans.fr/liste-des-evenements/'],
    ['83', 'https://www.puget-ville.fr/culture-et-loisirs/agenda-des-festivites/agenda-festivites'],
    ['83', 'https://www.collobrieres.fr/agenda'],
    ['83', 'https://www.la-roquebrussanne.fr/decouvrir-bouger/agenda'],
    ['83', 'https://www.mairie-les-arcs-sur-argens.fr/les-loisirs-et-sorties/agenda/'],
    ['83', 'https://www.la-provence-verte.net/ot_meounes/actualites.php'],
    ['83', 'https://callas.fr/quotidien/agenda'],
    ['83', 'https://www.ville-salernes.fr/manifestations/'],
    ['83', 'https://www.transenprovence.fr/agenda/'],
    ['83', 'https://www.ville-fayence.fr/decouvrir-bouger/agenda-manifestations-fayence/agenda-fayence'],
    ['83', 'https://www.seillans.fr/seillans/agenda/'],
    ['83', 'https://www.lacs-gorges-verdon.fr/sortir/agenda/135302'],
    ['83', 'https://mairie-villecroze.fr/vivre-a-villecroze/agenda/'],
    ['83', 'https://mairie-regusse83.fr/fr/ev/1586678/agenda-1094'],
    ['04', 'https://www.sisteron.com/information-transversale/agenda'],
    ['04', 'https://www.valdallos.com/animation-agenda.html'],
    ['04', 'https://www.ubaye.com/agenda/tout-lagenda/'],
    ['04', 'https://www.seyne.fr/fr/evenements'],
    ['05', 'https://www.gap-tallard-durance.fr/fr/agenda/'],
    ['05', 'https://www.ville-briancon.fr/loisirs/agenda'],
    ['05', 'https://www.ville-embrun.fr/evenements'],
    ['05', 'https://lequeyras.com/agenda/'],
    ['05', 'https://www.sisteron-alpesprovencales.fr/agenda/evenements-a-laragne-monteglin/'],
    ['26', 'https://www.sisteron-alpesprovencales.fr/agenda/evenements-a-laragne-monteglin/'],
    ['05', 'https://www.mairie-saint-bonnet.net/vie-pratique/agenda'],
    ['05', 'https://www.sources-du-buech.com/evenements.html'],
    ['05', 'https://www.champsaur-valgaudemar.com/a-voir-a-faire/animations-evenements/'],
    ['05', 'https://www.paysdesecrins.com/grands-evenements-du-pays-des-ecrins/animations-et-evenements/les-temps-forts/'],
    ['05', 'https://www.serreponcon.com/agenda/agenda-des-animations/'],
    ['07', 'https://www.privas.fr/agenda'],
    ['07', 'https://www.aubenas-vals.com/sortir/evenements/tous-les-evenements/'],
    ['07', 'https://www.coeur-ardeche.fr/agenda-coeur-ardeche/tout-lagenda/'],
    ['07', 'https://www.gorges-ardeche-pontdarc.fr/agenda-fetes-evenements-sorties-ardeche/'],
    ['07', 'https://www.jds.fr/annonay/agenda/'],
    ['07', 'https://www.pays-lamastre-tourisme.com/fr/agenda/'],
    ['07', 'https://www.cevennes-ardeche.com/agenda/tous-les-evenements/'],
    ['07', 'https://www.ardeche-hermitage.com/fr/agenda/agenda/'],
    ['26', 'https://www.ardeche-hermitage.com/fr/agenda/agenda/'],
    ['08', 'https://www.charleville-sedan-tourisme.fr/tout-lagenda/'],
    ['08', 'https://www.valdardennetourisme.com/en-ce-moment/tous-les-evenements/'],
    ['08', 'https://www.sudardennes.fr/agenda/tout-l-agenda/'],
    ['09', 'https://www.foix-tourisme.com/agenda/fetes-animations/'],
    ['10', 'https://www.chaource.fr/agenda/'],
    ['10', 'https://poi.tourisme-nogentais.fr/agenda'],
    ['10', 'https://www.troyeslachampagne.com/sortez/agenda/'],
    ['11', 'https://www.tourisme-carcassonne.fr/agenda/'],
    ['12', 'https://www.rodez-tourisme.fr/agenda/'],
    ['12', 'https://www.explore-millau.com/jy-vais/agenda/tout-lagenda/'],
    ['12', 'https://www.tourisme-figeac.com/sejourner/agenda-des-animations/tout-l-agenda/'],
    ['13', 'https://www.arlestourisme.com/fr/agenda.html'],
    ['13', 'https://tourisme.allauch.com/sejourner/agenda/'],
    ['13', 'https://www.tourisme-paysdaubagne.fr/preparer-son-sejour/agenda-sorties/'],
    ['83', 'https://www.tourisme-paysdaubagne.fr/preparer-son-sejour/agenda-sorties/'],
    ['13', 'https://www.cassis.fr/agenda'],
    ['13', 'https://www.laciotat.com/actualite/lagenda'],
    ['13', 'https://www.istres-tourisme.com/istres-agenda-evenements.html'],
    ['13', 'https://www.tourisme-marignane.com/agenda/tout-lagenda/'],
    ['13', 'https://www.martigues-tourisme.com/agenda-manifestations.html'],
    ['13', 'https://www.salondeprovence.fr/agenda/'],
    ['13', 'https://www.fossurmer.fr/mes-loisirs/agenda/'],
    ['13', 'https://www.tourisme-gardanne.fr/ca-bouge-a-gardanne/agenda/'],
    ['13', 'https://www.saintmartindecrau.fr/sorties-et-decouvertes/agenda/'],
    ['13', 'https://www.mairie-saintremydeprovence.com/event/'],
    ['13', 'https://www.lecoeurdelaprovence.fr/agenda/'],
    ['13', 'https://www.berreletang.fr/agenda'],
    ['13', 'https://www.chateaurenard.com/agenda/'],
    ['13', 'https://www.lafarelesoliviers.com/agenda/'],
    ['13', 'https://destination-camargue.fr/a-voir-a-faire/agenda/'],
    ['13', 'https://www.mallemortdeprovence.com/fr/agenda'],
    ['13', 'https://orgon.fr/agenda/'],
    ['13', 'https://www.plandecuques.fr/agenda'],
    ['13', 'https://www.portsaintlouis-tourisme.fr/fr/visites-activites-port-saint-louis/agenda-des-manifestations'],
    ['13', 'https://www.ville-rognac.fr/accueil/toutes-les-manifestations'],
    ['13', 'https://mairie-auriol.fr/l-agenda'],
    ['13', 'https://www.lambesc.fr/mes-sorties/agenda-2/evenements/'],
    ['13', 'https://saint-chamas.com/decouvrir-bouger/animations-et-festivites/agenda'],
    ['13', 'https://www.trets.fr/evenements'],
    ['13', 'https://www.velaux.fr/agenda/'],
    ['13', 'https://www.mairiedefuveau.fr/evenements/'],
    ['13', 'https://grans.fr/agenda'],
    ['13', 'https://www.peypin.fr/ca-bouge-a-peypin-'],
    ['13', 'https://ville-de-roquevaire.fr/evenements/'],
    ['13', 'https://www.simiane-collongue.fr/mon-actualite/agenda/'],
    ['13', 'https://boucbelair.fr/recherche-thematique/evenements-et-culture/agenda-des-evenements/'],
    ['13', 'https://www.lerove.fr/event/'],
    ['13', 'https://www.ville-meyreuil.fr/fr/agenda'],
    ['13', 'https://ville-rousset13.fr/event/'],
    ['13', 'https://www.ventabren.fr/vivre-decouvrir/agenda/'],
    ['13', 'https://www.otcarrylerouet.fr/agenda-carry-le-rouet.html'],
    ['13', 'https://cuges-les-pins.fr/evenements/'],
    ['13', 'https://mairie-ensues.fr/les-evenements-de-la-commune/'],
    ['13', 'https://www.lancon-provence.fr/fr/agenda.html'],
    ['13', 'https://ville-sausset-les-pins.fr/accueil/tout-lagenda/'],
    ['13', 'https://www.cabries.fr/agenda/'],
    ['13', 'https://mairie-eguilles.fr/tous-les-evenements/'],
    ['13', 'https://pennes-mirabeau.org/index.php/agenda'],
    ['13', 'https://www.mouries.fr/mes-loisirs/rendez-vous/'],
    ['13', 'https://www.rognonas.fr/agenda'],
    ['13', 'https://www.barbentane.fr/actualites/agenda/'],
    ['13', 'https://ville-la-roque-d-antheron.fr/culture-sport/agenda/'],
    ['13', 'https://peyrolles-en-provence.fr/evenements/'],
    ['13', 'https://saint-cannat.fr/agenda/'],
    ['13', 'https://www.senas.fr/evenements/'],
    ['13', 'https://www.graveson.fr/agenda'],
    ['13', 'https://noves.fr/evenements/'],
    ['13', 'https://www.saint-andiol.fr/agenda-des-manifestations'],
    ['13', 'https://saintetiennedugres.com/evenements/'],
    ['13', 'https://www.jouques-terredexception.fr/agenda/'],
    ['13', 'https://www.mimet-tourisme.com/'],
    ['13', 'https://www.saintmitrelesremparts.fr/'],
    ['13', 'https://venelles.fr/events/'],
    ['13', 'https://vivonsaurons.com/'],
    ['13', 'https://www.ladestrousse.fr/agenda/'],
    ['13', 'https://www.meyrargues.fr/rechercher-un-evenement-dans-lagenda/'],
    ['13', 'https://ville-lepuysaintereparade.fr/news/'],
    ['14', 'https://bayeux-bessin-tourisme.com/fr/fetes-et-manifestations'],
    ['14', 'https://tourisme.lisieux-normandie.fr/agenda/agenda-complet/'],
    ['14', 'https://www.indeauville.fr/agenda/'],
    ['14', 'https://www.ot-honfleur.fr/evenements/agenda/tout-lagenda/'],
    ['27', 'https://www.ot-honfleur.fr/evenements/agenda/tout-lagenda/'],
    ['27', 'https://tourisme.bernaynormandie.fr/que-faire-2/agenda/'],
    ['27', 'https://www.nouvelle-normandie-tourisme.com/agenda/'],
    ['15', 'https://www.paysaurillactourisme.com/evenements/agenda/'],
    ['15', 'https://www.pays-saint-flour.fr/agenda/'],
    ['16', 'https://www.destination-cognac.com/agenda-cognac/tout-lagenda/'],
    ['16', 'https://www.angouleme-tourisme.com/agenda/nos-evenements/les-animations/'],
    ['17', 'https://www.nous-larochelle.fr/fr/pratique/agenda/agenda-complet'],
    ['17', 'https://www.rochefort-ocean.com/organiser/agenda/agenda-complet'],
    ['17', 'https://www.saintes-tourisme.fr/agenda/evenements/'],
    ['17', 'https://www.royanatlantique.fr/destination-royan-atlantique/balneaire-et-sauvage/royan/agenda/'],
    ['17', 'https://www.angely.net/agenda/'],
    ['18', 'https://www.bourgesberrytourisme.com/agenda/'],
    ['19', 'https://www.brive-tourisme.com/fr/agenda/complet/'],
    ['19', 'https://www.contreesvertes.com/agenda/'],
    ['22', 'https://www.baiedesaintbrieuc.com/lagenda/'],
    ['22', 'https://www.dinan-agglomeration.fr/activites-et-loisirs/agenda/'],
    ['22', 'https://www.guingamp-paimpol.com/une-idee-de-sortie'],
    ['22', 'https://www.bretagne-cotedegranitrose.com/ca-bouge/fetes-et-manifestations/'],
    ['22', 'https://www.lamballe-terre-mer.bzh/agenda/'],
    ['22', 'https://www.cotesdarmor.com/a-voir-a-faire/patrimoine/villes-et-villages-classes/les-autres-villes-et-villages/loudeac/agenda/'],
    ['23', 'https://www.tourisme-creuse.com/monts-de-gueret/agenda/tout-lagenda/'],
    ['24', 'https://www.destination-perigueux.fr/sur-place/agenda/tout-lagenda/'],
    ['24', 'https://sarlat.fr/sortir-et-bouger/agenda/'],
    ['24', 'https://www.bergerac.fr/agenda/'],
    ['25', 'https://www.destination-haut-doubs.com/agenda.html'],
    ['25', 'https://www.baumelesdames.org/agenda.html'],
    ['25', 'https://www.montbeliard.fr/mes-sorties-mes-activites/agenda/'],
    ['25', 'https://www.jds.fr/morteau/agenda/'],
    ['26', 'https://www.valence-romans-tourisme.com/fr/sorganiser/sorties/tous-les-evenements/'],
    ['26', 'https://www.dromeprovencale.fr/agenda/tout-lagenda/montelimar/'],
    ['26', 'https://www.valleedeladrome-tourisme.com/votre-sejour/sortir/tout-lagenda/'],
    ['26', 'https://www.diois-tourisme.com/a-voir-et-vivre/agenda/'],
    ['26', 'https://www.nyons.com/sorties-actus/agenda/'],
    ['26', 'https://www.dromeprovencale.fr/agenda/tout-lagenda/grignan-valreas/'],
    ['84', 'https://www.dromeprovencale.fr/agenda/tout-lagenda/grignan-valreas/'],
    ['84', 'https://www.apt.fr/evenements/'],
    ['84', 'https://ville-bollene.fr/fr/agenda'],
    ['84', 'https://www.carpentras.fr/agenda.html'],
    ['84', 'https://cavaillon.fr/agenda-complet.html'],
    ['84', 'https://www.islesurlasorgue.fr/evenements/'],
    ['84', 'https://www.poptourisme.fr/que-faire/agenda/lagenda-dorange/'],
    ['84', 'https://www.ville-pertuis.fr/mon-quotidien/lagenda'],
    ['84', 'https://www.monteux.fr/mes-infos-quotidiennes/agenda'],
    ['84', 'https://www.sorgues.fr/sortir/agenda.htm'],
    ['84', 'https://www.vaison-la-romaine.com/agenda-evenements-ville/'],
    ['84', 'https://www.ville-lethor.fr/systeme/manifestation/'],
    ['84', 'https://www.mazan.fr/agenda.html'],
    ['84', 'https://www.perneslesfontaines.fr/agenda'],
    ['84', 'https://www.malaucene.fr/agenda.html'],
    ['84', 'https://www.ville-moriereslesavignon.fr/agenda-morieres-vaucluse/'],
    ['84', 'https://mormoiron.fr/mymormoiron/agenda-2/'],
    ['84', 'https://www.provenceguide.com/agenda/gordes/offres-8-1.html'],
    ['84', 'https://www.mairie-saint-didier.com/agenda-saint-didier'],
    ['84', 'https://www.provenceguide.com/agenda/sault/offres-8-1.html'],
    ['26', 'https://www.ville-saintpaultroischateaux.fr/systeme/agenda/'],
    ['26', 'https://www.saintvallier.fr/vie-quotidienne/agenda'],
    ['26', 'https://www.ville-st-donat.fr/lessentiel/agenda'],
    ['26', 'https://lachapelleenvercors.fr/article-493-sorties'],
    ['28', 'https://www.chartres.fr/agenda/'],
    ['29', 'https://www.baiedemorlaix.bzh/agenda/'],
    ['29', 'https://www.deconcarneauapontaven.com/sortir/agenda-des-animation-de-concarneau-a-pont-aven/'],
    ['29', 'https://www.destination-paysbigouden.com/agenda/'],
    ['29', 'https://www.quimperle.bzh/agenda/'],
    ['29', 'https://www.crozon-tourisme.bzh/lagenda/tout-lagenda/'],
    ['29', 'https://www.tourisme-landerneau-daoulas.fr/agenda-animations-evenements/tout-agenda-animations/'],
    ['30', 'https://www.nimes.fr/agenda/'],
    ['30', 'https://www.cevennes-tourisme.fr/organiser-son-sejour/agenda/agenda-complet/'],
    ['31', 'https://destination-commingespyrenees.com/lagenda/'],
    ['32', 'https://www.tourisme-gers.com/destinations/auch/agenda-a-auch/lagenda/'],
    ['32', 'https://www.tourisme-gers.com/destinations/gers-armagnac/agenda/'],
    ['32', 'https://www.gers.fr/information-transversale/agenda'],
    ['32', 'https://www.tourisme-gers.com/destinations/bastides-de-lomagne/agenda/'],
    ['32', 'https://www.tourisme-gers.com/destinations/astarac/agenda-en-astarac/'],
    ['32', 'https://www.tourisme-gers.com/destinations/armagnac-dartagnan/agenda-en-armagnac-dartagnan/'],
    ['32', 'https://www.tourisme-gers.com/destinations/cazaubon/agenda-cazaubon-barbotan-thermes/'],
    ['32', 'https://www.tourisme-gers.com/destinations/coteaux-arrats-gimone/agenda/'],
    ['32', 'https://www.tourisme-gers.com/destinations/gascogne-toulousaine/agenda-en-gascogne-toulousaine/tout-lagenda/'],
    ['32', 'https://www.tourisme-gers.com/destinations/le-saves/agenda-dans-le-saves/agenda/'],
    ['32', 'https://www.tourisme-gers.com/destinations/coeur-sud-ouest/sortir/agenda/'],
    ['33', 'https://bassin-arcachon.com/agenda-sorties-marches/agenda/'],
    ['34', 'https://www.beziers-mediterranee.com/agenda/nos-agendas-pratiques/tout-lagenda/'],
    ['34', 'https://www.capdagde.com/fr/agenda/'],
    ['34', 'https://www.herault-tourisme.com/fr/decouvrir/villes-et-villages-dans-lherault/sete/agenda/'],
    ['35', 'https://www.saint-malo-tourisme.com/vivre-comme-chez-nous/agenda/'],
    ['35', 'https://www.bretagne-vitre.com/vitre-agenda/tout-lagenda/'],
    ['35', 'https://www.destination-fougeres.bzh/preparer-son-sejour/agenda-evenements/'],
    ['35', 'https://tourisme-pays-redon.com/se-divertir/agenda-redon/'],
    ['36', 'https://www.chateauroux-tourisme.com/preparez-votre-sejour/que-faire/agenda/'],
    ['37', 'https://www.tours-tourisme.fr/agenda/'],
    ['38', 'https://www.vienne-condrieu.com/agenda/'],
    ['39', 'https://www.doletourisme.fr/agenda.htm'],
    ['39', 'https://www.coeurdujura-tourisme.com/sinspirer/agenda-jura-animations/'],
    ['39', 'https://www.cnjtourisme.fr/bouger/agenda/'],
    ['39', 'https://www.jds.fr/lons-le-saunier/agenda/'],
    ['39', 'https://www.jds.fr/saint-claude/agenda/'],
    ['40', 'https://www.montdemarsan.fr/agenda/'],
    ['40', 'https://www.tourismelandes.com/preparer-mon-sejour/agenda/agenda-landes/dax/'],
    ['46', 'https://www.tourisme-figeac.com/sejourner/agenda-des-animations/tout-l-agenda/'],
    ['41', 'https://www.blois.fr/agenda'],
    ['42', 'https://www.roannais-tourisme.com/agenda/tous-les-evenements/'],
    ['42', 'https://www.vienne-condrieu.com/agenda/'],
    ['43', 'https://www.lepuyenvelay-tourisme.fr/agenda/tout-lagenda/'],
    ['44', 'https://www.labaule-guerande.com/explorer/agenda/'],
    ['44', 'https://www.pornic.com/tout-l-agenda.html'],
    ['44', 'https://www.saint-nazaire-tourisme.com/agenda/'],
    ['44', 'https://tourisme-pays-redon.com/se-divertir/agenda-redon/'],
    ['47', 'https://www.agen.fr/en-ce-moment/agenda'],
    ['48', 'https://www.lozere-tourisme.com/agenda-evenements/agenda/mende/'],
    ['49', 'https://www.ot-cholet.fr/tout-l-agenda-a-cholet-et-dans-le-choletais.html'],
    ['49', 'https://www.ot-saumur.fr/tout-lagenda/'],
    ['50', 'https://www.encotentin.fr/cherbourg/votre-agenda/'],
    ['50', 'https://www.tourisme-coutances.fr/explorez-les-destinations/coutances/agenda-coutances/'],
    ['50', 'https://www.tourisme-granville-terre-mer.com/sejourner/en-live/agenda/'],
    ['51', 'https://www.reims-tourisme.com/lagenda/'],
    ['51', 'https://www.chalons-tourisme.com/agenda/tout-lagenda/'],
    ['51', 'https://www.epernay-tourisme.com/profiter/agenda/tout-agenda/'],
    ['52', 'https://www.bienvenue-hautemarne.fr/villes-cites-caractere/langres/organiser-vos-vacances/agenda/'],
    ['52', 'https://www.saint-dizier.fr/actualites-et-sorties/agenda/'],
    ['53', 'https://www.laval-tourisme.com/sortez-vibrez/agenda/agenda-complet/'],
    ['54', 'https://luneville.fr/accueil/evenements/'],
    ['54', 'https://www.destination-nancy.com/sapl-destination-nancy/agenda-mice-loisirs/'],
    ['54', 'https://www.toul.fr/?page=agenda'],
    ['55', 'https://www.barleduc.fr/agenda/'],
    ['55', 'https://www.tourisme-verdun.com/agenda'],
    ['56', 'https://www.mairie-vannes.fr/agenda/'],
    ['57', 'https://www.tourisme-paysdebitche.fr/fetes-et-manifestations/lagenda/'],
    ['57', 'https://paysdeforbach.com/agenda/'],
    ['57', 'https://www.saintavold-coeurdemoselle.fr/agenda-des-manifestations/'],
    ['57', 'https://www.tourisme-sarrebourg.fr/agenda/'],
    ['57', 'https://www.sarreguemines-tourisme.com/nature-sports-loisirs/agenda/'],
    ['57', 'https://www.thionvilletourisme.fr/sejourner/agenda/'],
    ['56', 'https://www.lorientbretagnesudtourisme.fr/fr/agenda/'],
    ['56', 'https://www.labaule-guerande.com/explorer/agenda/'],
    ['56', 'https://www.auray-quiberon.fr/sortir/agenda/'],
    ['56', 'https://www.tourisme-pontivycommunaute.com/mon-sejour/tout-lagenda/agenda-des-evenements/'],
    ['56', 'https://tourisme-pays-redon.com/se-divertir/agenda-redon/'],
    ['58', 'https://culture.nevers.fr/agenda/'],
    ['58', 'https://www.clamecyhautnivernais-tourisme.fr/votre-sejour/lagenda/tout-lagenda/'],
    ['58', 'https://www.jds.fr/cosne-cours-sur-loire/agenda/'],
    ['58', 'https://www.ville-decize.fr/vivre-a-decize/agenda-des-decizois/'],
    ['58', 'https://www.jds.fr/chateau-chinon-ville-24081_V/agenda/'],
    ['59', 'https://www.dunkerque-tourisme.fr/decouvrir/agenda/'],
    ['59', 'https://www.douaisis-agglo.com/agglo/lactualite/lagenda-du-territoire'],
    ['59', 'https://www.tourismevalenciennes.fr/decouvrir/agenda/'],
    ['60', 'https://www.agglo-compiegne.fr/agenda'],
    ['60', 'https://www.chantilly-senlis-tourisme.com/fetes-et-manifestations/tout-lagenda/'],
    ['60', 'https://sortir.beauvais.fr/evenements'],
    ['60', 'https://www.creilsudoise-tourisme.fr/agenda/'],
    ['61', 'https://www.alencontourisme.com/bougez/agenda/'],
    ['61', 'https://www.flers-agglo.fr/agenda/'],
    ['61', 'https://www.normandie-tourisme.fr/beaux-detours/argentan/fetes-et-evenements-argentan/'],
    ['62', 'https://www.arraspaysdartois.com/evenements/'],
    ['62', 'https://villedelens.fr/agendas/'],
    ['62', 'https://www.bethunebruay.fr/fr/agenda'],
    ['62', 'https://www.calaisxxl.com/agenda/'],
    ['64', 'https://www.visitbayonne.com/votre-sejour/agenda/animation/'],
    ['64', 'https://www.tourismepau.com/agenda/'],
    ['65', 'https://www.tarbes.fr/agenda/'],
    ['67', 'https://www.visithaguenau.alsace/fr/agenda-des-evenements'],
    ['67', 'https://www.ot-molsheim-mutzig.com/bouger-samuser/agenda/'],
    ['67', 'https://www.selestat-haut-koenigsbourg.com/agenda/'],
    ['67', 'https://www.ville-wissembourg.eu/Agenda'],
    ['68', 'https://altkirch-alsace.fr/agenda/'],
    ['68', 'https://www.tourisme-colmar.com/fr/loisirs-fr/evenements/agenda'],
    ['68', 'https://www.tourisme-guebwiller.fr/fr/a-voir-a-faire/agenda-animations-evenements/manifestations-alsace-guebwiller-agenda/'],
    ['68', 'https://www.tourisme-mulhouse.com/a-faire-sur-place/agenda-et-grand-evenements/tout-lagenda/'],
    ['68', 'https://www.vallee-munster.eu/agenda/'],
    ['68', 'https://www.ribeauville-riquewihr.com/manifestations/agenda.htm'],
    ['68', 'https://www.tourisme-thann-cernay.fr/agenda/tout-l-agenda/'],
    ['69', 'https://www.vienne-condrieu.com/agenda/'],
    ['70', 'https://tourisme-vesoul.fr/agenda/'],
    ['70', 'https://www.jds.fr/gray/agenda/'],
    ['70', 'https://www.lure.fr/se-divertir/agenda-de-lure/'],
    ['70', 'https://www.jds.fr/luxeuil-les-bains/agenda/'],
    ['70', 'https://cbame.fr/agenda'],
    ['90', 'https://www.jds.fr/belfort/agenda/'],
    ['71', 'https://www.autun-tourisme.com/visitez-et-bougez/tout-lagenda/'],
    ['71', 'https://www.achalon.com/homepage-tourisme/s-organiser/activites/sortir/agenda-evenements/'],
    ['71', 'https://www.cluny-tourisme.com/agenda/tout-lagenda/'],
    ['71', 'https://www.creusotmontceautourisme.fr/a-voir-a-faire/agenda/'],
    ['71', 'https://www.macon-tourisme.com/agenda/tout-lagenda/'],
    ['71', 'https://www.tourisme-paraylemonial.fr/agenda.html'],
    ['71', 'https://www.tournus-tourisme.com/agenda/tout-l-agenda/'],
    ['72', 'https://www.lemans-tourisme.com/fr/agenda/'],
    ['73', 'https://www.chambery.fr/316-agenda.htm'],
    ['73', 'https://www.aixlesbains-rivieradesalpes.com/agenda/tous-les-evenements/'],
    ['73', 'https://www.albertville.fr/evenements/'],
    ['74', 'https://www.lac-annecy.com/agenda/evenements/'],
    ['74', 'https://www.thonon-leman-tourisme.com/agenda-evenements/tout-lagenda/'],
    ['76', 'https://www.dieppetourisme.com/agenda/tout-lagenda/'],
    ['76', 'https://www.fecamptourisme.com/agenda-2/agenda-complet/'],
    ['76', 'https://cote-albatre-tourisme.fr/fete-manifestation/agenda-culturel/'],
    ['80', 'https://www.tourisme-baiedesomme.fr/agenda/'],
    ['80', 'https://www.peronnehautesomme-tourisme.com/agenda/tout-lagenda/'],
    ['79', 'https://www.niortmaraispoitevin.com/agenda-et-evenements/tout-lagenda/'],
    ['79', 'https://www.tourisme-bocage.com/sejourner/agenda'],
    ['81', 'https://www.albi-tourisme.fr/sejourner/sortir/lagenda/'],
    ['81', 'https://www.ville-castres.fr/agendas/'],
    ['82', 'https://www.tourisme-tarnetgaronne.fr/montauban-rayonne/evenements-a-montauban/'],
    ['84', 'https://www.grandavignon-destinations.fr/agenda-evenements/agenda-a-avignon/'],
    ['85', 'https://www.destination-larochesuryon.fr/cote-pratique/tout-agenda/'],
    ['85', 'https://www.vendee-maraispoitevin.com/animations-on-sait-faire-la-fete/agenda-evenements/'],
    ['85', 'https://www.gochallansgois.fr/mon-sejour/agenda/tout-lagenda/'],
    ['85', 'https://www.payssaintgilles-tourisme.fr/preparer-son-sejour/agenda-et-animations/tout-lagenda/'],
    ['88', 'https://www.sortirepinal.fr/'],
    ['88', 'https://www.saint-die-des-vosges.fr/agenda/'],
    ['88', 'https://gerardmer.net/agenda.php?langue=francais'],
    ['89', 'https://www.ot-auxerre.fr/agenda/'],
    ['89', 'https://www.cc-avm.fr/agenda'],
    ['89', 'https://explore.chablis-tonnerrois.fr/fr/agenda'],
    ['89', 'https://www.joigny-tourisme.com/index.php/agenda/index.php'],
    ['89', 'https://serein-armance.fr/agenda'],
    ['89', 'https://www.tourisme-sens.com/je-suis-sur-place/agenda/']
  ]) {
    await page.fill('#agenda-links-query', code);
    assert.equal(await page.evaluate(`!!document.querySelector(${JSON.stringify(`.agenda-links-group li:not([hidden]) a[href="${url}"]`)})`), true);
  }
  await page.fill('#agenda-links-query', '01');
  assert.match(await page.text('#agenda-links-status'), /^Département : Ain\. 8 liens correspondants\.$/u);
  await page.fill('#agenda-links-query', '42');
  assert.match(await page.text('#agenda-links-status'), /^Département : Loire\. 4 liens correspondants\.$/u);
  assert.match(await page.text('.agenda-links-group li:not([hidden])'), /^Loire :/u);
  await page.fill('#agenda-links-query', '21');
  assert.match(await page.text('#agenda-links-status'), /^Département : Côte-d'Or\. 5 liens correspondants\.$/u);
  assert.equal(await page.evaluate("[...document.querySelectorAll('.agenda-links-group li:not([hidden]) a')].some(item => item.href === 'https://www.beaune-tourisme.fr/sejourner/agenda/')"), true);
  assert.equal(await page.evaluate("[...document.querySelectorAll('.agenda-links-group li:not([hidden]) a')].some(item => item.href === 'https://www.ot-montbard.fr/agenda/')"), true);
  assert.equal(await page.evaluate("[...document.querySelectorAll('.agenda-links-group li:not([hidden])')].some(item => item.textContent.includes('Dijon'))"), true);
  for (const code of ['67', '68']) {
    await page.fill('#agenda-links-query', code);
    assert.match(await page.text('.agenda-links-group li:not([hidden])'), /Alsace, Bas-Rhin et Haut-Rhin/u);
  }
  for (const [code, name] of [['25', 'Doubs'], ['39', 'Jura'], ['70', 'Haute-Saône'], ['90', 'Territoire de Belfort']]) {
    await page.fill('#agenda-links-query', code);
    const expectedCount = { '25': 6, '39': 6, '70': 6, '90': 2 }[code];
    assert.match(await page.text('#agenda-links-status'), new RegExp(`${expectedCount} lien${expectedCount > 1 ? 's correspondants' : ' correspondant'}\\.$`, 'u'));
    assert.ok((await page.text('.agenda-links-group li:not([hidden])')).includes(name));
  }
  await page.fill('#agenda-links-query', '59');
  assert.match(await page.text('#agenda-links-status'), /6 liens correspondants\.$/u);
  assert.equal(await page.evaluate("[...document.querySelectorAll('.agenda-links-group li:not([hidden])')].some(item => item.textContent.includes('Lille'))"), true);
  await page.fill('#agenda-links-query', '2a');
  assert.match(await page.text('#agenda-links-status'), /^Département : Corse-du-Sud\. 1 lien correspondant\.$/u);
  assert.match(await page.text('.agenda-links-group li:not([hidden])'), /pays d’Ajaccio/u);
  await page.fill('#agenda-links-query', '2b');
  assert.match(await page.text('#agenda-links-status'), /^Département : Haute-Corse\. 1 lien correspondant\.$/u);
  assert.match(await page.text('.agenda-links-group li:not([hidden])'), /Haute-Corse/u);
  await page.fill('#agenda-links-query', '971');
  assert.match(await page.text('#agenda-links-status'), /^Département : Guadeloupe\. 3 liens correspondants\.$/u);
  assert.match(await page.text('.agenda-links-group:not([hidden])'), /Guadeloupe\.net/u);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-group').value"), 'Guadeloupe');
  await page.fill('#agenda-links-query', 'nouvelle caledonie');
  assert.match(await page.text('.agenda-links-group:not([hidden])'), /province Sud/u);
  await page.fill('#agenda-links-query', '973');
  assert.match(await page.text('#agenda-links-status'), /^Département : Guyane\. 3 liens correspondants\.$/u);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-group').value"), 'Guyane');
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  await page.fill('#agenda-links-query', 'territoire inconnu');
  assert.match(await page.text('#agenda-links-status'), /Aucun lien/u);
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group:not([hidden])').length"), 0);
  await page.click('#agenda-links-filter button[type=reset]');
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group li:not([hidden])').length"), 604);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-group').value"), '');
  assert.equal(await page.text('#agenda-links-status'), '604 liens affichés.');
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  assert.equal(await page.evaluate("document.querySelectorAll('.primary-search input[type=search]').length"), 1);
  await page.fill('#source-commune', 'Saint-Martin');
  assert.equal(await page.evaluate("document.querySelectorAll('#commune-finder-department option').length"), 102);
  assert.match(await page.evaluate("document.querySelector('#commune-finder-department option[value=\"2A\"]').textContent"), /Corse-du-Sud/u);
  assert.match(await page.evaluate("document.querySelector('#commune-finder-department option[value=\"976\"]').textContent"), /Mayotte/u);
  await page.select('#commune-finder-department', '65');
  await page.click('#source-submit');
  await page.wait("document.querySelectorAll('#commune-finder-results button').length === 1");
  assert.deepEqual(communeRequests, ['65']);
  await page.wait("document.querySelectorAll('#source-results article').length === 1");
  assert.match(await page.text('#commune-selected'), /65360.*Hautes-Pyrénées/u);
  assert.match(await page.text('#commune-selected'), /raccourci vers les liens du département/u);
  assert.equal(await page.evaluate("document.getElementById('commune-agenda-links').hidden"), false);
  assert.equal(await page.evaluate("document.getElementById('commune-agenda-links-help').hidden"), false);
  await page.evaluate("window.confirm = () => { throw new Error('Confirmation inattendue'); }");
  await page.evaluate("document.getElementById('agenda-links-panel').open = false");
  assert.equal(await page.evaluate("document.getElementById('agenda-links-panel').open"), false);
  await page.click('#commune-agenda-links');
  assert.equal(await page.evaluate("document.getElementById('agenda-links-panel').open"), true);
  await page.click('#commune-agenda-links');
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), '65');
  await page.click('#agenda-links-restore');
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), '');
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group li:not([hidden])').length"), 604);
  assert.equal(await page.text('#agenda-links-status'), '604 liens affichés.');
  await page.fill('#agenda-links-query', 'Jura');
  await page.evaluate('window.confirm = () => false');
  await page.click('#commune-agenda-links');
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), 'Jura');
  assert.match(await page.text('#agenda-links-status'), /^2 liens correspondants\.$/u);
  assert.equal(await page.evaluate("document.getElementById('agenda-links-restore').hidden"), true);
  await page.evaluate('window.confirm = () => true');
  await page.click('#commune-agenda-links');
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), '65');
  assert.match(await page.text('#agenda-links-status'), /^Département : Hautes-Pyrénées\. 3 liens correspondants\.$/u);
  assert.equal(await page.evaluate("document.activeElement.id"), 'agenda-links-query');
  assert.deepEqual(requests, ['65360']);
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  await page.click('#agenda-links-restore');
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), 'Jura');
  assert.match(await page.text('#agenda-links-status'), /^2 liens correspondants\.$/u);
  await page.click('#commune-agenda-links');
  await page.fill('#agenda-links-query', 'Loire');
  assert.equal(await page.evaluate("document.getElementById('agenda-links-restore').hidden"), true);
  await page.wait("document.querySelectorAll('#source-results article').length === 1");
  assert.match(await page.text('#source-results'), /65360 Saint-Martin/u);
  assert.match(await page.text('#source-status'), /65360.*seul/u);
  await page.click('#source-next');
  await page.wait("document.getElementById('source-status').textContent.includes('Page 2')");
  assert.deepEqual(requests, ['65360', '65360']);
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  await page.fill('#source-commune', 'autre');
  assert.equal(await page.text('#commune-selected'), '');
  assert.equal(await page.evaluate("document.getElementById('commune-agenda-links').hidden"), true);
  assert.equal(await page.evaluate("document.getElementById('commune-agenda-links-help').hidden"), true);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
});

test('commune shortcut uses the department code and supports older directory responses', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t, { fetchDatatourisme: async () => new Response(JSON.stringify({ data: [], meta: { total: 0 } })),
    fetchCommunes: async url => new Response(JSON.stringify([
    url.searchParams.get('nom') === 'Inconnu'
      ? { ...communesFixture[1], departement: { nom: 'Territoire inconnu', code: '975' } }
      : url.searchParams.get('nom') === 'Ancien'
      ? { ...communesFixture[1], departement: { nom: 'Hautes-Pyrénées' } }
      : { ...communesFixture[1], departement: { nom: 'Libellé modifié', code: '65' } }
  ])) });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(f.base, "document.readyState === 'complete' && document.getElementById('status').textContent.includes('Aucun')");
  await page.reduceMotion();
  assert.equal(await page.evaluate("document.querySelectorAll('.primary-search input[type=search]').length"), 1);
  for (const query of ['Nouveau', 'Ancien']) {
    await page.fill('#source-commune', query);
    await page.click('#source-submit');
    await page.wait("document.querySelectorAll('#commune-finder-results button').length === 1");
    await page.click('#commune-finder-results button');
    await page.wait("!document.getElementById('source-submit').disabled && document.getElementById('source-status').textContent.startsWith('Page 1')");
    assert.equal(await page.evaluate("document.getElementById('commune-agenda-links').hidden"), false);
    await page.click('#commune-agenda-links');
    assert.equal(await page.evaluate("document.getElementById('agenda-links-query').value"), '65');
  }
  await page.fill('#source-commune', 'Inconnu');
  await page.click('#source-submit');
  await page.wait("document.querySelectorAll('#commune-finder-results button').length === 1");
  await page.click('#commune-finder-results button');
  assert.equal(await page.evaluate("document.getElementById('commune-agenda-links').hidden"), true);
  assert.match(await page.text('#commune-selected'), /Département non reconnu.*nom de territoire/u);
  assert.equal(await page.evaluate("document.getElementById('agenda-links-query').value"), '65');
});

test('public site automatically displays and updates a bounded national preview', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const publicDir = path.resolve(__dirname, '..', '..', 'docs');
  const previewRecord = {
    ...sourceRecord, Periodes_regroupees: '2099-06-15<->2099-06-16',
    Description: '<img src=x onerror=alert(1)> Une description accessible sur place.'
  };
  const setup = `<script>
    window.previewRequests = [];
    window.fetch = (input, options) => {
      const url = new URL(input);
      window.previewRequests.push({url: url.href, credentials: options.credentials, referrerPolicy: options.referrerPolicy});
      if (location.search === '?pending') return new Promise(resolve => { window.finishPreview = resolve; });
      if (location.search === '?error') return Promise.resolve(new Response('', {status: 503}));
      if (location.search === '?empty') return Promise.resolve(new Response(JSON.stringify({data: [], meta: {total: 0}})));
      if (location.search === '?multi') return Promise.resolve(new Response(JSON.stringify({data: [{
        ...${JSON.stringify(previewRecord)}, Periodes_regroupees: '2099-06-16<->2099-06-16|2099-06-15<->2099-06-15|2099-07-01<->2099-07-03'
      }], meta: {total: 1}})));
      return Promise.resolve(new Response(JSON.stringify({data: [${JSON.stringify(previewRecord)}], meta: {total: 26}})));
    };
  </script>`;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let file, type;
    if (url.pathname === '/') { file = 'index.html'; type = 'text/html'; }
    else if (url.pathname === '/public.js') { file = 'public.js'; type = 'text/javascript'; }
    else if (url.pathname === '/consultation.css') { file = 'consultation.css'; type = 'text/css'; }
    else { res.writeHead(404); res.end(); return; }
    let content = await fs.readFile(path.join(publicDir, file), 'utf8');
    if (file === 'index.html') content = content.replace('</head>', `${setup}</head>`);
    res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
    res.end(content);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const base = `http://127.0.0.1:${server.address().port}/`;
  const page = await browser.page(base, "document.querySelectorAll('#national-results article').length === 1");
  await page.viewport(320, 800);
  assert.equal(await page.evaluate(`(() => {
    const nav = document.querySelector('.quick-links');
    return [...nav.querySelectorAll('a')].every(link => {
      const rect = link.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= document.documentElement.clientWidth;
    });
  })()`), true);
  const quickLinkHeights = await page.evaluate("[...document.querySelectorAll('.quick-links a')].map(link => ({ label: link.textContent, height: link.getBoundingClientRect().height }))");
  assert.ok(quickLinkHeights.every(link => link.height >= 44), JSON.stringify(quickLinkHeights));
  await page.evaluate("document.documentElement.style.fontSize = '200%'");
  const enlargedLinks = await page.evaluate(`(() => [...document.querySelectorAll('.quick-links a')].map(link => {
    const rect = link.getBoundingClientRect();
    return { label: link.textContent, left: rect.left, right: rect.right, width: document.documentElement.clientWidth };
  }))()`);
  assert.ok(enlargedLinks.every(link => link.left >= 0 && link.right <= link.width), JSON.stringify(enlargedLinks));
  await page.evaluate("document.getElementById('agenda-links-panel').open = true");
  await page.evaluate("document.getElementById('date-start').value = '2099-06-15'; document.getElementById('date-end').value = '2099-06-16'");
  const dateFields = await page.evaluate("['date-start', 'date-end'].map(id => { const input = document.getElementById(id); return { id, width: input.clientWidth, scrollWidth: input.scrollWidth }; })");
  assert.ok(dateFields.every(input => input.scrollWidth <= input.width), JSON.stringify(dateFields));
  const enlargedLayout = await page.evaluate(`(() => ({
    width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    overflowing: [...document.querySelectorAll('body *')].filter(element => {
      const rect = element.getBoundingClientRect();
      return rect.width && (rect.left < 0 || rect.right > document.documentElement.clientWidth);
    }).slice(0, 15).map(element => ({ tag: element.tagName, id: element.id, className: element.className })),
    wideContents: [...document.querySelectorAll('body *')].filter(element =>
      element.clientWidth > 0 && element.scrollWidth > element.clientWidth
    ).slice(0, 15).map(element => ({ tag: element.tagName, id: element.id, className: element.className, width: element.clientWidth, scrollWidth: element.scrollWidth }))
  }))()`);
  assert.ok(enlargedLayout.scrollWidth <= enlargedLayout.width, JSON.stringify(enlargedLayout));
  await page.evaluate("document.getElementById('date-start').value = ''; document.getElementById('date-end').value = ''");
  await page.evaluate("document.getElementById('agenda-links-panel').open = false");
  await page.evaluate("document.documentElement.style.fontSize = ''");
  await page.evaluate("document.querySelector('.quick-links a[href=\"#autres\"]').focus()");
  await page.pressKey('Tab', 9);
  assert.equal(await page.evaluate("document.activeElement.matches('.quick-links a[href=\"#comment-chercher\"]:focus-visible') && getComputedStyle(document.activeElement).outlineStyle !== 'none'"), true);
  await page.pressKey('Enter', 13);
  await page.wait("location.hash === '#comment-chercher'");
  const guidePosition = await page.evaluate(`(() => {
    const rect = document.querySelector('#comment-chercher').getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, height: innerHeight, scrollY };
  })()`);
  assert.ok(guidePosition.bottom > 0 && guidePosition.top < guidePosition.height, JSON.stringify(guidePosition));
  await page.pressKey('Tab', 9);
  assert.equal(await page.evaluate("document.activeElement.matches('section[aria-labelledby=\"comment-chercher\"] a[href=\"#national\"]')"), true);
  await page.viewport(1200, 900);
  assert.equal(await page.text('#national-status'), '');
  assert.doesNotMatch(await page.text('.primary-search'), /Un aperçu national de DATAtourisme se charge automatiquement/u);
  const disclosure = await page.text('footer');
  assert.match(disclosure, /GitHub Pages ou le site Génération Liaison.*informations techniques habituelles de connexion.*adresse IP/u);
  assert.match(disclosure, /geo\.api\.gouv\.fr.*critères choisis.*data\.gouv\.fr/u);
  assert.match(disclosure, /aucun compte, jeton ou donnée de santé/iu);
  assert.match(disclosure, /DATAtourisme, dont la couverture est partielle/u);
  assert.doesNotMatch(disclosure, /DATAtourisme.*reçoit votre adresse IP/u);
  assert.match(await page.text('#national-results'), /Une description accessible sur place/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results img').length"), 0);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results .event-details a').length"), 0);
  for (const [incoming, expected] of [
    ['https://generation-liaison.fr', 'https://generation-liaison.fr'],
    ['https://generation-liaison.onrender.com', 'https://generation-liaison.onrender.com'],
    ['https://generation-liaison.onrender.com.attacker.test', 'https://generation-liaison.fr'],
    ['https://generation-liaison.onrender.com:444', 'https://generation-liaison.fr'],
    ['https://generation-liaison.fr@attacker.test', 'https://generation-liaison.fr']
  ]) {
    const linked = await browser.page(`${base}?application=${encodeURIComponent(incoming)}`,
      "document.querySelectorAll('#national-results .event-save').length === 1");
    assert.equal(await linked.evaluate("new URL(document.querySelector('#national-results .event-save').href).origin"), expected);
    await linked.evaluate("location.hash = '#national'");
    assert.equal(await linked.evaluate("new URL(document.querySelector('#national-results .event-save').href).origin"), expected);
    await linked.evaluate("document.documentElement.dataset.beforeReload = '1'; setTimeout(() => location.reload(), 0)");
    await linked.wait("!document.documentElement.dataset.beforeReload && document.querySelectorAll('#national-results .event-save').length === 1");
    assert.equal(await linked.evaluate("new URL(document.querySelector('#national-results .event-save').href).origin"), expected);
    await linked.close();
  }
  assert.deepEqual(await page.evaluate(`(() => {
    const request = window.previewRequests[0], url = new URL(request.url);
    return [url.searchParams.has('Code_postal_et_commune__contains'), request.credentials, request.referrerPolicy];
  })()`), [false, 'omit', 'no-referrer']);
  await page.click('#national-next');
  await page.wait("window.previewRequests.length === 2 && document.querySelectorAll('#national-results article').length === 1");
  assert.equal(await page.text('#national-status'), '');
  assert.equal(await page.evaluate("new URL(window.previewRequests[1].url).searchParams.get('page')"), '2');
  await page.evaluate(`(() => {
    const start = document.getElementById('date-start');
    start.value = '9999-12-30';
    start.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.match(await page.text('#national-status'), /modifiez ou effacez les dates ; consultez les autres pages ; recherchez une commune/u);
  await page.click('#national-dates-clear');
  assert.equal(await page.text('#national-status'), '');
  const pending = await browser.page(`${base}?pending`, "typeof window.finishPreview === 'function' && !!document.getElementById('national-submit')");
  assert.equal(await pending.evaluate("document.getElementById('national-submit').disabled"), false);
  await pending.fill('#national-city', 'Paris');
  await pending.evaluate(`window.finishPreview(new Response(JSON.stringify({data: [${JSON.stringify(previewRecord)}], meta: {total: 1}})))`);
  await pending.wait("document.getElementById('national-status').textContent.includes('critères ont changé')");
  assert.equal(await pending.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  const error = await browser.page(`${base}?error`, "document.getElementById('national-status')?.textContent.includes('indisponible')");
  assert.equal(await error.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  const empty = await browser.page(`${base}?empty`, "document.getElementById('national-status')?.textContent.includes('Aucun événement')");
  assert.equal(await empty.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  assert.match(await empty.text('#national-status'), /recherchez une commune ou un code postal/u);
  assert.doesNotMatch(await empty.text('#national-status'), /autres pages|effacez les dates/u);
  const multi = await browser.page(`${base}?multi`, "document.querySelectorAll('#national-results article').length === 3");
  assert.deepEqual(await multi.evaluate("[...document.querySelectorAll('#national-results .date-label')].map(e => e.textContent)"),
    ['lundi 15 juin 2099', 'mardi 16 juin 2099', 'Dates multiples ou à vérifier']);
  const destinations = await multi.evaluate(`[...document.querySelectorAll('#national-results .event-save')].map(a => {
    const url = new URL(a.href), data = new URLSearchParams(url.hash.slice(1));
    return {origin: url.origin, path: url.pathname, day: data.get('jour'), title: data.get('titre'), city: data.get('commune'), target: a.target, rel: a.rel};
  })`);
  assert.deepEqual(destinations.map(item => item.day), ['2099-06-15', '2099-06-16', '']);
  assert.ok(destinations.every(item => item.origin === 'https://generation-liaison.fr' && item.path === '/app-mobile.html' &&
    item.title && item.city && item.target === '_blank' && item.rel.includes('noopener')));
  await multi.evaluate(`document.getElementById('date-start').value = '2099-06-16';
    document.getElementById('date-end').value = '2099-06-16';
    document.getElementById('date-end').dispatchEvent(new Event('input', {bubbles:true}))`);
  assert.equal(await multi.evaluate("document.querySelectorAll('#national-results article').length"), 1);
  assert.equal(await multi.text('#national-results .date-label'), 'mardi 16 juin 2099');
  assert.match(await multi.text('#national-results article'), /Producteur fictif.*Licence Ouverte 2.0/us);
  assert.equal(await multi.evaluate("document.querySelector('#national-results details').open"), false);
  assert.equal(await multi.evaluate("document.querySelector('#national-results .event-action-show').checkVisibility()"), true);
  assert.equal(await multi.evaluate("document.querySelector('#national-results .event-action-hide').checkVisibility()"), false);
  assert.equal(await multi.evaluate("document.querySelector('#national-results .event-attribution').checkVisibility()"), false);
  await multi.click('#national-results summary');
  assert.equal(await multi.evaluate("document.querySelector('#national-results .event-attribution').checkVisibility()"), true);
  assert.equal(await multi.evaluate("document.querySelector('#national-results .event-action-show').checkVisibility()"), false);
  assert.equal(await multi.evaluate("document.querySelector('#national-results .event-action-hide').checkVisibility()"), true);
  await multi.click('#national-results summary');
  assert.equal(await multi.evaluate("document.querySelector('#national-results details').open"), false);
  assert.equal(await multi.evaluate("document.querySelector('#national-results .event-action-show').checkVisibility()"), true);
});

test('public site searches open sources without accessing or writing local data', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const publicDir = path.resolve(__dirname, '..', '..', 'docs');
  const allowed = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/public.js?v=20261221a', ['public.js', 'text/javascript; charset=utf-8']],
    ['/consultation.css?v=20261217a', ['consultation.css', 'text/css; charset=utf-8']]
  ]);
  const requests = [];
  const server = http.createServer(async (req, res) => {
    requests.push({ path: req.url, method: req.method });
    const asset = allowed.get(req.url);
    if (req.method !== 'GET' || !asset) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': asset[1] });
    res.end(await fs.readFile(path.join(publicDir, asset[0])));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`http://127.0.0.1:${server.address().port}/`,
    "document.readyState === 'complete' && document.querySelectorAll('#links-group option').length > 1");
  assert.equal(await page.text('a[href="#proposer-evenement"]'), 'Ajouter un événement');
  assert.equal(await page.evaluate("document.getElementById('proposal-panel').open"), false);
  assert.equal(await page.evaluate("document.getElementById('event-proposal').checkVisibility()"), false);
  await page.click('a[href="#proposer-evenement"]');
  assert.equal(await page.evaluate('location.hash'), '#proposer-evenement');
  assert.equal(await page.evaluate("document.getElementById('proposal-panel').open"), true);
  assert.equal(await page.evaluate("document.getElementById('event-proposal').checkVisibility()"), true);
  await page.click('#proposal-panel > summary');
  assert.equal(await page.evaluate("document.getElementById('proposal-panel').open"), false);
  await page.click('#proposal-panel > summary');
  assert.equal(await page.evaluate("document.getElementById('proposal-panel').open"), true);
  await page.evaluate(`(() => {
    for (const [id, value] of Object.entries({
      'proposal-title': '   ', 'proposal-city': 'Auch', 'proposal-date': '2027-06-15', 'proposal-place': 'Place du marché'
    })) document.getElementById(id).value = value;
    document.getElementById('event-proposal').requestSubmit();
  })()`);
  assert.match(await page.text('#proposal-status'), /Complétez/u);
  assert.equal(await page.evaluate("document.getElementById('proposal-send').hidden"), true);
  await page.evaluate(`(() => {
    document.getElementById('proposal-title').value = 'Vide-grenier & fête';
    document.getElementById('proposal-description').value = 'Entrée libre\\nDe 9h à 18h';
    document.getElementById('event-proposal').requestSubmit();
  })()`);
  const mailto = await page.evaluate("document.getElementById('proposal-email').getAttribute('href')");
  assert.equal(await page.evaluate("document.getElementById('proposal-send').hidden"), false);
  assert.ok(mailto.startsWith('mailto:mail@generation-liaison.fr?'));
  const mailParams = new URLSearchParams(mailto.split('?')[1]);
  assert.equal(mailParams.get('subject'), 'Proposition d’événement');
  assert.equal(mailParams.get('body'), 'Événement : Vide-grenier & fête\r\nCommune : Auch\r\nDate : 2027-06-15\r\nLieu : Place du marché\r\nPrécisions : Entrée libre\nDe 9h à 18h');
  await page.evaluate(`document.getElementById('proposal-city').dispatchEvent(new Event('input', {bubbles:true}))`);
  assert.equal(await page.evaluate("document.getElementById('proposal-send').hidden"), true);
  assert.equal(await page.text('#agenda-links-panel > summary'), 'France entière');
  assert.equal(await page.evaluate("document.getElementById('agenda-links-panel').open"), false);
  assert.equal(await page.evaluate("document.querySelectorAll('#agenda-links-panel .agenda-links-group a').length"), 604);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-panel .agenda-links-group a').checkVisibility()"), false);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-panel .agenda-links-group:last-of-type a').checkVisibility()"), false);
  await page.click('#agenda-links-panel summary');
  assert.equal(await page.evaluate("document.getElementById('agenda-links-panel').open"), true);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-panel .agenda-links-group a').checkVisibility()"), true);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-panel .agenda-links-group:last-of-type a').checkVisibility()"), true);
  await page.click('#agenda-links-panel summary');
  assert.equal(await page.evaluate("document.getElementById('agenda-links-panel').open"), false);
  await page.click('#agenda-links-panel summary');
  assert.equal(await fs.readFile(path.join(publicDir, 'consultation.css'), 'utf8'),
    await fs.readFile(path.resolve(__dirname, '..', 'consultation.css'), 'utf8'));
  assert.match(await page.evaluate('document.title'), /Agenda près de chez vous/u);
  assert.match(await page.evaluate("document.querySelector('meta[name=description]').content"), /sorties, brocantes et vide-greniers par commune ou code postal en France et outre-mer.*agendas locaux/u);
  assert.match(await page.evaluate("document.querySelector('header p').textContent"), /sortie.*annuaire d’agendas locaux/u);
  assert.match(await page.evaluate("document.querySelector('meta[name=robots]').content"), /index.*follow/u);
  assert.equal(await page.evaluate("document.querySelector('meta[property=\"og:url\"]').content"), 'https://lmdjpa-create.github.io/generation-liaison/');
  assert.equal(await page.evaluate("document.head.querySelector('meta[name=google-site-verification]').content"), 'ihMML2QQTh8hv83kEtm1gY7LrLhttkKtwCdTv42bsts');
  assert.equal(await page.evaluate("document.querySelector('link[rel=canonical]').href"), 'https://lmdjpa-create.github.io/generation-liaison/');
  assert.equal(await page.evaluate("document.querySelector('meta[name=robots]')?.content.includes('noindex') || false"), false);
  await page.evaluate("document.getElementById('national-results').innerHTML = '<h3 class=\"date-heading\">Date</h3><article class=\"event\">Exemple 1</article><article class=\"event\">Exemple 2</article>'");
  for (const width of [1200, 320]) {
    await page.viewport(width, 800);
    const layout = await page.evaluate(`(() => {
      const parent = document.getElementById('national-results').getBoundingClientRect();
      const items = [...document.querySelectorAll('#national-results article')];
      const [first, second] = items.map(item => item.getBoundingClientRect());
      const style = getComputedStyle(items[0]);
      return {parent: parent.width, first: first.width, firstX: first.left, secondX: second.left, firstBottom: first.bottom, secondTop: second.top, viewport: innerWidth, scroll: document.documentElement.scrollWidth, topLeft: style.borderTopLeftRadius, bottomLeft: style.borderBottomLeftRadius, background: style.backgroundColor, border: style.borderTopColor, borderWidth: style.borderTopWidth};
    })()`);
    assert.ok(layout.first >= layout.parent - 1);
    assert.equal(layout.firstX, layout.secondX);
    assert.ok(layout.secondTop >= layout.firstBottom);
    assert.ok(layout.scroll <= layout.viewport);
    assert.equal(layout.topLeft, '18px');
    assert.equal(layout.bottomLeft, '4px');
    assert.equal(layout.background, 'rgb(255, 255, 255)');
    assert.equal(layout.border, 'rgb(232, 222, 210)');
    assert.equal(layout.borderWidth, '5px');
    const frames = await page.evaluate(`[...document.querySelectorAll('header, main > section, .ad-slot, #national-results .date-heading, #national-results .event')].map(element => {
      const style = getComputedStyle(element);
      return {width: style.borderRightWidth, color: style.borderRightColor, clip: style.backgroundClip};
    })`);
    assert.ok(frames.length >= 8);
    for (const frame of frames) {
      assert.equal(frame.width, '5px');
      assert.equal(frame.color, 'rgb(232, 222, 210)');
      assert.equal(frame.clip, 'padding-box');
    }
  }
  await page.evaluate("document.getElementById('national-results').replaceChildren()");
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group a').length"), 604);
  for (const [query, url] of [
    ['LPO', 'https://www.lpo.fr/decouvrir-la-nature/loisirs-nature/agenda-nature'],
    ['forêt', 'https://www.onf.fr/vivre-la-foret/evenements-rendez-vous/+/2d91::agenda-evenements.html'],
    ['Monuments nationaux', 'https://www.monuments-nationaux.fr/agenda'],
    ['science', 'https://www.fetedelascience.fr/'],
    ['savoir-faire', 'https://www.entrepriseetdecouverte.fr/'],
    ['écriture', 'https://www.agenda-animation.com/lecture-et-ecriture'],
    ['astronomie', 'https://www.afastronomie.fr/manifestations'],
    ['handicap', 'https://www.monparcourshandicap.gouv.fr/agenda'],
    ['seniors', 'https://oazis.app/sorties/seniors'],
    ['SortirPartout', 'https://sortirpartout.com/'],
    ['MonPatelin', 'https://www.monpatelin.fr/'],
    ['PanneauPocket', 'https://app.panneaupocket.com/'],
    ['Saveur Marché', 'https://saveurmarche.app/marches-en-france.html'],
    ['Randopedestre', 'https://randopedestre.com/departements'],
    ['Guide Gaulois', 'https://guidegaulois.com/categorie/fete-de-village'],
    ['CourseProche', 'https://courseproche.fr/calendrier/marche'],
    ['Agenda Country', 'https://agendacountry.fr/?type=Bal']
  ]) {
    await page.fill('#links-query', query);
    assert.equal(await page.evaluate(`!!document.querySelector(${JSON.stringify(`.agenda-links-group li:not([hidden]) a[href="${url}"]`)})`), true);
  }
  for (const [code, city, url] of [
    ['02', 'Laon', 'https://www.laon.fr/VILLE_LAON_21_WEB/FR/Agenda.awp'],
    ['02', 'Saint-Quentin', 'https://www.saint-quentin.fr/264-tous-les-evenements.htm'],
    ['02', 'Château-Thierry', 'https://www.chateau-thierry.fr/agenda'],
    ['02', 'Soissons', 'https://www.grandsoissons.com/agenda/'],
    ['03', 'Moulins', 'https://www.moulins-tourisme.com/agenda/tout-lagenda/'],
    ['03', 'Vichy', 'https://www.ville-vichy.fr/sortir-bouger/agenda/'],
    ['04', 'Digne-les-Bains', 'https://www.dignelesbains-tourisme.com/agendas/tout-lagenda/'],
    ['04', 'Castellane', 'https://www.castellane-verdon.com/agenda/'],
    ['04', 'Forcalquier', 'https://www.haute-provence-tourisme.com/fr/que-faire-cette-semaine/'],
    ['04', 'Manosque', 'https://www.paysdemanosque.com/tout-l-agenda.html'],
    ['83', 'Vinon-sur-Verdon', 'https://www.paysdemanosque.com/tout-l-agenda.html'],
    ['04', 'Sisteron', 'https://www.sisteron.com/information-transversale/agenda'],
    ['04', 'Allos', 'https://www.valdallos.com/animation-agenda.html'],
    ['04', 'Barcelonnette', 'https://www.ubaye.com/agenda/tout-lagenda/'],
    ['04', 'Seyne', 'https://www.seyne.fr/fr/evenements'],
    ['05', 'Gap', 'https://www.gap-tallard-durance.fr/fr/agenda/'],
    ['05', 'Briançon', 'https://www.ville-briancon.fr/loisirs/agenda'],
    ['05', 'Embrun', 'https://www.ville-embrun.fr/evenements'],
    ['05', 'Guillestre', 'https://lequeyras.com/agenda/'],
    ['05', 'Queyras', 'https://lequeyras.com/agenda/'],
    ['05', 'Laragne-Montéglin', 'https://www.sisteron-alpesprovencales.fr/agenda/evenements-a-laragne-monteglin/'],
    ['26', 'Lachau', 'https://www.sisteron-alpesprovencales.fr/agenda/evenements-a-laragne-monteglin/'],
    ['05', 'Saint-Bonnet-en-Champsaur', 'https://www.mairie-saint-bonnet.net/vie-pratique/agenda'],
    ['05', 'Veynes', 'https://www.sources-du-buech.com/evenements.html'],
    ['05', 'Orcières', 'https://www.champsaur-valgaudemar.com/a-voir-a-faire/animations-evenements/'],
    ['05', 'Vallouise', 'https://www.paysdesecrins.com/grands-evenements-du-pays-des-ecrins/animations-et-evenements/les-temps-forts/'],
    ['05', 'Chorges', 'https://www.serreponcon.com/agenda/agenda-des-animations/'],
    ['05', 'Savines-le-Lac', 'https://www.serreponcon.com/agenda/agenda-des-animations/'],
    ['07', 'Privas', 'https://www.privas.fr/agenda'],
    ['07', 'Aubenas', 'https://www.aubenas-vals.com/sortir/evenements/tous-les-evenements/'],
    ['07', 'Vals-les-Bains', 'https://www.aubenas-vals.com/sortir/evenements/tous-les-evenements/'],
    ['07', 'Privas', 'https://www.coeur-ardeche.fr/agenda-coeur-ardeche/tout-lagenda/'],
    ['07', 'Vallon-Pont-d’Arc', 'https://www.gorges-ardeche-pontdarc.fr/agenda-fetes-evenements-sorties-ardeche/'],
    ['07', 'Annonay', 'https://www.jds.fr/annonay/agenda/'],
    ['07', 'Lamastre', 'https://www.pays-lamastre-tourisme.com/fr/agenda/'],
    ['07', 'Les Vans', 'https://www.cevennes-ardeche.com/agenda/tous-les-evenements/'],
    ['07', 'Joyeuse', 'https://www.cevennes-ardeche.com/agenda/tous-les-evenements/'],
    ['07', 'Tournon-sur-Rhône', 'https://www.ardeche-hermitage.com/fr/agenda/agenda/'],
    ['26', 'Tain-l’Hermitage', 'https://www.ardeche-hermitage.com/fr/agenda/agenda/'],
    ['08', 'Charleville-Mézières', 'https://www.charleville-sedan-tourisme.fr/tout-lagenda/'],
    ['08', 'Givet', 'https://www.valdardennetourisme.com/en-ce-moment/tous-les-evenements/'],
    ['08', 'Rethel', 'https://www.sudardennes.fr/agenda/tout-l-agenda/'],
    ['08', 'Vouziers', 'https://www.sudardennes.fr/agenda/tout-l-agenda/'],
    ['09', 'Foix', 'https://www.foix-tourisme.com/agenda/fetes-animations/'],
    ['10', 'Chaource', 'https://www.chaource.fr/agenda/'],
    ['10', 'Nogent-sur-Seine', 'https://poi.tourisme-nogentais.fr/agenda'],
    ['10', 'Romilly-sur-Seine', 'https://poi.tourisme-nogentais.fr/agenda'],
    ['10', 'Troyes', 'https://www.troyeslachampagne.com/sortez/agenda/'],
    ['12', 'Terres d’Aveyron', 'https://www.terresdaveyron.com/sejourner/agenda/tout-lagenda/'],
    ['12', 'Rodez', 'https://www.rodez-tourisme.fr/agenda/'],
    ['12', 'Millau', 'https://www.explore-millau.com/jy-vais/agenda/tout-lagenda/'],
    ['12', 'Figeac', 'https://www.tourisme-figeac.com/sejourner/agenda-des-animations/tout-l-agenda/'],
    ['13', 'Arles', 'https://www.arlestourisme.com/fr/agenda.html'],
    ['13', 'Allauch', 'https://tourisme.allauch.com/sejourner/agenda/'],
    ['13', 'Aubagne', 'https://www.tourisme-paysdaubagne.fr/preparer-son-sejour/agenda-sorties/'],
    ['13', 'Auriol', 'https://www.tourisme-paysdaubagne.fr/preparer-son-sejour/agenda-sorties/'],
    ['83', 'Saint-Zacharie', 'https://www.tourisme-paysdaubagne.fr/preparer-son-sejour/agenda-sorties/'],
    ['13', 'Cassis', 'https://www.cassis.fr/agenda'],
    ['13', 'La Ciotat', 'https://www.laciotat.com/actualite/lagenda'],
    ['13', 'Istres', 'https://www.istres-tourisme.com/istres-agenda-evenements.html'],
    ['13', 'Marignane', 'https://www.tourisme-marignane.com/agenda/tout-lagenda/'],
    ['13', 'Martigues', 'https://www.martigues-tourisme.com/agenda-manifestations.html'],
    ['13', 'Salon-de-Provence', 'https://www.salondeprovence.fr/agenda/'],
    ['13', 'Fos-sur-Mer', 'https://www.fossurmer.fr/mes-loisirs/agenda/'],
    ['13', 'Gardanne', 'https://www.tourisme-gardanne.fr/ca-bouge-a-gardanne/agenda/'],
    ['13', 'Saint-Martin-de-Crau', 'https://www.saintmartindecrau.fr/sorties-et-decouvertes/agenda/'],
    ['13', 'Saint-Rémy-de-Provence', 'https://www.mairie-saintremydeprovence.com/event/'],
    ['13', 'Tarascon', 'https://www.lecoeurdelaprovence.fr/agenda/'],
    ['13', 'Saint-Pierre-de-Mézoargues', 'https://www.lecoeurdelaprovence.fr/agenda/'],
    ['13', 'Boulbon', 'https://www.lecoeurdelaprovence.fr/agenda/'],
    ['13', 'Berre-l’Étang', 'https://www.berreletang.fr/agenda'],
    ['13', 'Châteaurenard', 'https://www.chateaurenard.com/agenda/'],
    ['13', 'La Fare-les-Oliviers', 'https://www.lafarelesoliviers.com/agenda/'],
    ['13', 'Saintes-Maries-de-la-Mer', 'https://destination-camargue.fr/a-voir-a-faire/agenda/'],
    ['13', 'Mallemort', 'https://www.mallemortdeprovence.com/fr/agenda'],
    ['13', 'Orgon', 'https://orgon.fr/agenda/'],
    ['13', 'Plan-de-Cuques', 'https://www.plandecuques.fr/agenda'],
    ['13', 'Port-Saint-Louis-du-Rhône', 'https://www.portsaintlouis-tourisme.fr/fr/visites-activites-port-saint-louis/agenda-des-manifestations'],
    ['13', 'Rognac', 'https://www.ville-rognac.fr/accueil/toutes-les-manifestations'],
    ['13', 'Auriol', 'https://mairie-auriol.fr/l-agenda'],
    ['13', 'Lambesc', 'https://www.lambesc.fr/mes-sorties/agenda-2/evenements/'],
    ['13', 'Saint-Chamas', 'https://saint-chamas.com/decouvrir-bouger/animations-et-festivites/agenda'],
    ['13', 'Trets', 'https://www.trets.fr/evenements'],
    ['13', 'Velaux', 'https://www.velaux.fr/agenda/'],
    ['13', 'Fuveau', 'https://www.mairiedefuveau.fr/evenements/'],
    ['13', 'Grans', 'https://grans.fr/agenda'],
    ['13', 'Peypin', 'https://www.peypin.fr/ca-bouge-a-peypin-'],
    ['13', 'Roquevaire', 'https://ville-de-roquevaire.fr/evenements/'],
    ['13', 'Simiane-Collongue', 'https://www.simiane-collongue.fr/mon-actualite/agenda/'],
    ['13', 'Bouc-Bel-Air', 'https://boucbelair.fr/recherche-thematique/evenements-et-culture/agenda-des-evenements/'],
    ['13', 'Le Rove', 'https://www.lerove.fr/event/'],
    ['13', 'Meyreuil', 'https://www.ville-meyreuil.fr/fr/agenda'],
    ['13', 'Rousset', 'https://ville-rousset13.fr/event/'],
    ['13', 'Ventabren', 'https://www.ventabren.fr/vivre-decouvrir/agenda/'],
    ['13', 'Carry-le-Rouet', 'https://www.otcarrylerouet.fr/agenda-carry-le-rouet.html'],
    ['13', 'Cuges-les-Pins', 'https://cuges-les-pins.fr/evenements/'],
    ['13', 'Ensuès-la-Redonne', 'https://mairie-ensues.fr/les-evenements-de-la-commune/'],
    ['13', 'Lançon-Provence', 'https://www.lancon-provence.fr/fr/agenda.html'],
    ['13', 'Sausset-les-Pins', 'https://ville-sausset-les-pins.fr/accueil/tout-lagenda/'],
    ['13', 'Cabriès', 'https://www.cabries.fr/agenda/'],
    ['13', 'Calas', 'https://www.cabries.fr/agenda/'],
    ['13', 'Éguilles', 'https://mairie-eguilles.fr/tous-les-evenements/'],
    ['13', 'Les Pennes-Mirabeau', 'https://pennes-mirabeau.org/index.php/agenda'],
    ['13', 'Mouriès', 'https://www.mouries.fr/mes-loisirs/rendez-vous/'],
    ['13', 'Rognonas', 'https://www.rognonas.fr/agenda'],
    ['13', 'Barbentane', 'https://www.barbentane.fr/actualites/agenda/'],
    ['13', 'La Roque-d’Anthéron', 'https://ville-la-roque-d-antheron.fr/culture-sport/agenda/'],
    ['13', 'Peyrolles-en-Provence', 'https://peyrolles-en-provence.fr/evenements/'],
    ['13', 'Saint-Cannat', 'https://saint-cannat.fr/agenda/'],
    ['13', 'Sénas', 'https://www.senas.fr/evenements/'],
    ['13', 'Graveson', 'https://www.graveson.fr/agenda'],
    ['13', 'Noves', 'https://noves.fr/evenements/'],
    ['13', 'Les Paluds', 'https://noves.fr/evenements/'],
    ['13', 'Saint-Andiol', 'https://www.saint-andiol.fr/agenda-des-manifestations'],
    ['13', 'Saint-Étienne-du-Grès', 'https://saintetiennedugres.com/evenements/'],
    ['13', 'Jouques', 'https://www.jouques-terredexception.fr/agenda/'],
    ['13', 'Mimet', 'https://www.mimet-tourisme.com/'],
    ['13', 'Saint-Mitre-les-Remparts', 'https://www.saintmitrelesremparts.fr/'],
    ['13', 'Venelles', 'https://venelles.fr/events/'],
    ['13', 'Aurons', 'https://vivonsaurons.com/'],
    ['13', 'La Destrousse', 'https://www.ladestrousse.fr/agenda/'],
    ['13', 'Meyrargues', 'https://www.meyrargues.fr/rechercher-un-evenement-dans-lagenda/'],
    ['13', 'Le Puy-Sainte-Réparade', 'https://ville-lepuysaintereparade.fr/news/'],
    ['13', 'Saint-Canadet', 'https://ville-lepuysaintereparade.fr/news/'],
    ['14', 'Caen', 'https://caen.fr/agenda'],
    ['14', 'Bayeux', 'https://bayeux-bessin-tourisme.com/fr/fetes-et-manifestations'],
    ['14', 'Lisieux', 'https://tourisme.lisieux-normandie.fr/agenda/agenda-complet/'],
    ['14', 'Deauville', 'https://www.indeauville.fr/agenda/'],
    ['14', 'Honfleur', 'https://www.ot-honfleur.fr/evenements/agenda/tout-lagenda/'],
    ['27', 'Honfleur', 'https://www.ot-honfleur.fr/evenements/agenda/tout-lagenda/'],
    ['27', 'Bernay', 'https://tourisme.bernaynormandie.fr/que-faire-2/agenda/'],
    ['27', 'Vernon', 'https://www.nouvelle-normandie-tourisme.com/agenda/'],
    ['15', 'Aurillac', 'https://www.paysaurillactourisme.com/evenements/agenda/'],
    ['15', 'Saint-Flour', 'https://www.pays-saint-flour.fr/agenda/'],
    ['16', 'Cognac', 'https://www.destination-cognac.com/agenda-cognac/tout-lagenda/'],
    ['16', 'Angoulême', 'https://www.angouleme-tourisme.com/agenda/nos-evenements/les-animations/'],
    ['17', 'La Rochelle', 'https://www.nous-larochelle.fr/fr/pratique/agenda/agenda-complet'],
    ['17', 'Rochefort', 'https://www.rochefort-ocean.com/organiser/agenda/agenda-complet'],
    ['17', 'Saintes', 'https://www.saintes-tourisme.fr/agenda/evenements/'],
    ['17', 'Royan', 'https://www.royanatlantique.fr/destination-royan-atlantique/balneaire-et-sauvage/royan/agenda/'],
    ['17', 'Saint-Jean-d’Angély', 'https://www.angely.net/agenda/'],
    ['18', 'Bourges', 'https://www.bourgesberrytourisme.com/agenda/'],
    ['19', 'Terres de Corrèze', 'https://www.terresdecorreze.com/agenda/tout-lagenda/'],
    ['19', 'Brive', 'https://www.brive-tourisme.com/fr/agenda/complet/'],
    ['19', 'Tulle', 'https://www.contreesvertes.com/agenda/'],
    ['22', 'Saint-Brieuc', 'https://www.baiedesaintbrieuc.com/lagenda/'],
    ['22', 'Dinan', 'https://www.dinan-agglomeration.fr/activites-et-loisirs/agenda/'],
    ['22', 'Guingamp', 'https://www.guingamp-paimpol.com/une-idee-de-sortie'],
    ['22', 'Lannion', 'https://www.bretagne-cotedegranitrose.com/ca-bouge/fetes-et-manifestations/'],
    ['22', 'Lamballe', 'https://www.lamballe-terre-mer.bzh/agenda/'],
    ['22', 'Loudéac', 'https://www.cotesdarmor.com/a-voir-a-faire/patrimoine/villes-et-villages-classes/les-autres-villes-et-villages/loudeac/agenda/'],
    ['23', 'Guéret', 'https://www.tourisme-creuse.com/monts-de-gueret/agenda/tout-lagenda/'],
    ['24', 'Périgueux', 'https://www.destination-perigueux.fr/sur-place/agenda/tout-lagenda/'],
    ['24', 'Sarlat', 'https://sarlat.fr/sortir-et-bouger/agenda/'],
    ['24', 'Bergerac', 'https://www.bergerac.fr/agenda/'],
    ['21', 'Beaune', 'https://www.beaune-tourisme.fr/sejourner/agenda/'],
    ['21', 'Montbard', 'https://www.ot-montbard.fr/agenda/'],
    ['25', 'Besançon', 'https://www.besancon-tourisme.com/fr/cote-pratique/agenda/'],
    ['25', 'Pontarlier', 'https://www.destination-haut-doubs.com/agenda.html'],
    ['25', 'Baume-les-Dames', 'https://www.baumelesdames.org/agenda.html'],
    ['25', 'Montbéliard', 'https://www.montbeliard.fr/mes-sorties-mes-activites/agenda/'],
    ['25', 'Morteau', 'https://www.jds.fr/morteau/agenda/'],
    ['01', 'Bourg-en-Bresse', 'https://www.bourgenbressedestinations.fr/preparer/agenda/'],
    ['01', 'Ambérieu-en-Bugey', 'https://ville-amberieuenbugey.fr/tout-lagenda/'],
    ['01', 'Belley', 'https://www.belley.fr/events/'],
    ['01', 'Oyonnax', 'https://www.hautbugey-tourisme.com/bouger/agenda/manifestations-evenements/'],
    ['01', 'Nantua', 'https://www.hautbugey-tourisme.com/bouger/agenda/manifestations-evenements/'],
    ['01', 'Châtillon-sur-Chalaronne', 'https://www.ccdombes.fr/decouvrir/evenements/'],
    ['01', 'Gex', 'https://www.paysdegex-montsjura.com/agenda-animations/tout-lagenda/'],
    ['01', 'Ferney-Voltaire', 'https://www.paysdegex-montsjura.com/agenda-animations/tout-lagenda/'],
    ['01', 'Trévoux', 'https://sortir.ccdsv.fr/tout-lagenda/'],
    ['11', 'Carcassonne', 'https://www.tourisme-carcassonne.fr/agenda/'],
    ['26', 'Bésayes', 'https://www.besayes.fr/agenda.html'],
    ['26', 'Valence', 'https://www.valence-romans-tourisme.com/fr/sorganiser/sorties/tous-les-evenements/'],
    ['26', 'Romans-sur-Isère', 'https://www.valence-romans-tourisme.com/fr/sorganiser/sorties/tous-les-evenements/'],
    ['26', 'Montélimar', 'https://www.dromeprovencale.fr/agenda/tout-lagenda/montelimar/'],
    ['26', 'Crest', 'https://www.valleedeladrome-tourisme.com/votre-sejour/sortir/tout-lagenda/'],
    ['26', 'Die', 'https://www.diois-tourisme.com/a-voir-et-vivre/agenda/'],
    ['26', 'Nyons', 'https://www.nyons.com/sorties-actus/agenda/'],
    ['26', 'Grignan', 'https://www.dromeprovencale.fr/agenda/tout-lagenda/grignan-valreas/'],
    ['84', 'Valréas', 'https://www.dromeprovencale.fr/agenda/tout-lagenda/grignan-valreas/'],
    ['26', 'Saint-Paul-Trois-Châteaux', 'https://www.ville-saintpaultroischateaux.fr/systeme/agenda/'],
    ['26', 'Saint-Vallier', 'https://www.saintvallier.fr/vie-quotidienne/agenda'],
    ['26', 'Saint-Donat-sur-l’Herbasse', 'https://www.ville-st-donat.fr/lessentiel/agenda'],
    ['26', 'La Chapelle-en-Vercors', 'https://lachapelleenvercors.fr/article-493-sorties'],
    ['26', 'Saint-Jean-en-Royans', 'https://lachapelleenvercors.fr/article-493-sorties'],
    ['28', 'Chartres', 'https://www.chartres.fr/agenda/'],
    ['29', 'Brest', 'https://brest.fr/agenda'],
    ['29', 'Morlaix', 'https://www.baiedemorlaix.bzh/agenda/'],
    ['29', 'Concarneau', 'https://www.deconcarneauapontaven.com/sortir/agenda-des-animation-de-concarneau-a-pont-aven/'],
    ['29', 'Pont-l’Abbé', 'https://www.destination-paysbigouden.com/agenda/'],
    ['29', 'Quimperlé', 'https://www.quimperle.bzh/agenda/'],
    ['29', 'Crozon', 'https://www.crozon-tourisme.bzh/lagenda/tout-lagenda/'],
    ['29', 'Landerneau', 'https://www.tourisme-landerneau-daoulas.fr/agenda-animations-evenements/tout-agenda-animations/'],
    ['30', 'Nîmes', 'https://www.nimes.fr/agenda/'],
    ['30', 'Alès', 'https://www.cevennes-tourisme.fr/organiser-son-sejour/agenda/agenda-complet/'],
    ['31', 'Toulouse', 'https://metropole.toulouse.fr/agenda'],
    ['31', 'Saint-Gaudens', 'https://destination-commingespyrenees.com/lagenda/'],
    ['32', 'Auch', 'https://www.tourisme-gers.com/destinations/auch/agenda-a-auch/lagenda/'],
    ['32', 'Condom', 'https://www.tourisme-gers.com/destinations/gers-armagnac/agenda/'],
    ['32', 'Mauvezin', 'https://www.tourisme-gers.com/destinations/bastides-de-lomagne/agenda/'],
    ['32', 'Mirande', 'https://www.tourisme-gers.com/destinations/astarac/agenda-en-astarac/'],
    ['32', 'Panjas', 'https://www.tourisme-gers.com/destinations/armagnac-dartagnan/agenda-en-armagnac-dartagnan/'],
    ['32', 'Cazaubon', 'https://www.tourisme-gers.com/destinations/cazaubon/agenda-cazaubon-barbotan-thermes/'],
    ['32', 'Simorre', 'https://www.tourisme-gers.com/destinations/coteaux-arrats-gimone/agenda/'],
    ['32', 'Pujaudran', 'https://www.tourisme-gers.com/destinations/gascogne-toulousaine/agenda-en-gascogne-toulousaine/tout-lagenda/'],
    ['32', 'Monblanc', 'https://www.tourisme-gers.com/destinations/le-saves/agenda-dans-le-saves/agenda/'],
    ['32', 'Marciac', 'https://www.tourisme-gers.com/destinations/coeur-sud-ouest/sortir/agenda/'],
    ['33', 'Bordeaux', 'https://www.bordeaux-tourisme.com/agenda'],
    ['33', 'Arcachon', 'https://bassin-arcachon.com/agenda-sorties-marches/agenda/'],
    ['34', 'Montpellier', 'https://agenda.montpellier.fr/'],
    ['34', 'Béziers', 'https://www.beziers-mediterranee.com/agenda/nos-agendas-pratiques/tout-lagenda/'],
    ['34', 'Agde', 'https://www.capdagde.com/fr/agenda/'],
    ['34', 'Sète', 'https://www.herault-tourisme.com/fr/decouvrir/villes-et-villages-dans-lherault/sete/agenda/'],
    ['35', 'Saint-Malo', 'https://www.saint-malo-tourisme.com/vivre-comme-chez-nous/agenda/'],
    ['35', 'Vitré', 'https://www.bretagne-vitre.com/vitre-agenda/tout-lagenda/'],
    ['35', 'Fougères', 'https://www.destination-fougeres.bzh/preparer-son-sejour/agenda-evenements/'],
    ['35', 'Redon', 'https://tourisme-pays-redon.com/se-divertir/agenda-redon/'],
    ['36', 'Châteauroux', 'https://www.chateauroux-tourisme.com/preparez-votre-sejour/que-faire/agenda/'],
    ['37', 'Tours', 'https://www.tours-tourisme.fr/agenda/'],
    ['38', 'Grenoble', 'https://www.grenoblealpesmetropole.fr/915-l-agenda-de-la-metropole.htm'],
    ['38', 'Vienne', 'https://www.vienne-condrieu.com/agenda/'],
    ['39', 'Dole', 'https://www.doletourisme.fr/agenda.htm'],
    ['39', 'Arbois', 'https://www.coeurdujura-tourisme.com/sinspirer/agenda-jura-animations/'],
    ['39', 'Poligny', 'https://www.coeurdujura-tourisme.com/sinspirer/agenda-jura-animations/'],
    ['39', 'Salins-les-Bains', 'https://www.coeurdujura-tourisme.com/sinspirer/agenda-jura-animations/'],
    ['39', 'Champagnole', 'https://www.cnjtourisme.fr/bouger/agenda/'],
    ['39', 'Nozeroy', 'https://www.cnjtourisme.fr/bouger/agenda/'],
    ['39', 'Lons-le-Saunier', 'https://www.jds.fr/lons-le-saunier/agenda/'],
    ['39', 'Saint-Claude', 'https://www.jds.fr/saint-claude/agenda/'],
    ['40', 'Mont-de-Marsan', 'https://www.montdemarsan.fr/agenda/'],
    ['40', 'Dax', 'https://www.tourismelandes.com/preparer-mon-sejour/agenda/agenda-landes/dax/'],
    ['41', 'Blois', 'https://www.blois.fr/agenda'],
    ['42', 'Saint-Étienne', 'https://www.saint-etienne.fr/agenda'],
    ['42', 'Roanne', 'https://www.roannais-tourisme.com/agenda/tous-les-evenements/'],
    ['42', 'Vienne', 'https://www.vienne-condrieu.com/agenda/'],
    ['43', 'Le Puy-en-Velay', 'https://www.lepuyenvelay-tourisme.fr/agenda/tout-lagenda/'],
    ['44', 'Nantes', 'https://metropole.nantes.fr/que-faire-a-nantes/agenda'],
    ['44', 'La Baule', 'https://www.labaule-guerande.com/explorer/agenda/'],
    ['44', 'Pornic', 'https://www.pornic.com/tout-l-agenda.html'],
    ['44', 'Saint-Nazaire', 'https://www.saint-nazaire-tourisme.com/agenda/'],
    ['44', 'Redon', 'https://tourisme-pays-redon.com/se-divertir/agenda-redon/'],
    ['45', 'Orléans', 'https://www.orleans.fr/agenda'],
    ['46', 'Figeac', 'https://www.tourisme-figeac.com/sejourner/agenda-des-animations/tout-l-agenda/'],
    ['47', 'Agen', 'https://www.agen.fr/en-ce-moment/agenda'],
    ['48', 'Mende', 'https://www.lozere-tourisme.com/agenda-evenements/agenda/mende/'],
    ['49', 'Angers', 'https://www.angers.fr/actualites-sorties/agenda/index.html'],
    ['49', 'Cholet', 'https://www.ot-cholet.fr/tout-l-agenda-a-cholet-et-dans-le-choletais.html'],
    ['49', 'Saumur', 'https://www.ot-saumur.fr/tout-lagenda/'],
    ['50', 'Cherbourg', 'https://www.encotentin.fr/cherbourg/votre-agenda/'],
    ['50', 'Coutances', 'https://www.tourisme-coutances.fr/explorez-les-destinations/coutances/agenda-coutances/'],
    ['50', 'Granville', 'https://www.tourisme-granville-terre-mer.com/sejourner/en-live/agenda/'],
    ['51', 'Reims', 'https://www.reims-tourisme.com/lagenda/'],
    ['51', 'Châlons-en-Champagne', 'https://www.chalons-tourisme.com/agenda/tout-lagenda/'],
    ['51', 'Épernay', 'https://www.epernay-tourisme.com/profiter/agenda/tout-agenda/'],
    ['52', 'Langres', 'https://www.bienvenue-hautemarne.fr/villes-cites-caractere/langres/organiser-vos-vacances/agenda/'],
    ['52', 'Saint-Dizier', 'https://www.saint-dizier.fr/actualites-et-sorties/agenda/'],
    ['53', 'Laval', 'https://www.laval-tourisme.com/sortez-vibrez/agenda/agenda-complet/'],
    ['54', 'Lunéville', 'https://luneville.fr/accueil/evenements/'],
    ['54', 'Nancy', 'https://www.destination-nancy.com/sapl-destination-nancy/agenda-mice-loisirs/'],
    ['54', 'Toul', 'https://www.toul.fr/?page=agenda'],
    ['55', 'Bar-le-Duc', 'https://www.barleduc.fr/agenda/'],
    ['55', 'Verdun', 'https://www.tourisme-verdun.com/agenda'],
    ['56', 'Saint-Barthélemy', 'https://saint-barthelemy56.bzh/le-calendrier-des-manifestations/'],
    ['56', 'Vannes', 'https://www.mairie-vannes.fr/agenda/'],
    ['56', 'Lorient', 'https://www.lorientbretagnesudtourisme.fr/fr/agenda/'],
    ['56', 'La Baule', 'https://www.labaule-guerande.com/explorer/agenda/'],
    ['56', 'Auray', 'https://www.auray-quiberon.fr/sortir/agenda/'],
    ['56', 'Pontivy', 'https://www.tourisme-pontivycommunaute.com/mon-sejour/tout-lagenda/agenda-des-evenements/'],
    ['56', 'Redon', 'https://tourisme-pays-redon.com/se-divertir/agenda-redon/'],
    ['58', 'Nevers', 'https://culture.nevers.fr/agenda/'],
    ['58', 'Clamecy', 'https://www.clamecyhautnivernais-tourisme.fr/votre-sejour/lagenda/tout-lagenda/'],
    ['58', 'Cosne-Cours-sur-Loire', 'https://www.jds.fr/cosne-cours-sur-loire/agenda/'],
    ['58', 'Decize', 'https://www.ville-decize.fr/vivre-a-decize/agenda-des-decizois/'],
    ['58', 'Château-Chinon', 'https://www.jds.fr/chateau-chinon-ville-24081_V/agenda/'],
    ['59', 'Bachy', 'https://mairie-bachy.fr/Evenements-a-venir-Circulaires.html'],
    ['59', 'Dunkerque', 'https://www.dunkerque-tourisme.fr/decouvrir/agenda/'],
    ['59', 'Douai', 'https://www.douaisis-agglo.com/agglo/lactualite/lagenda-du-territoire'],
    ['59', 'Valenciennes', 'https://www.tourismevalenciennes.fr/decouvrir/agenda/'],
    ['60', 'Compiègne', 'https://www.agglo-compiegne.fr/agenda'],
    ['60', 'Chantilly', 'https://www.chantilly-senlis-tourisme.com/fetes-et-manifestations/tout-lagenda/'],
    ['60', 'Beauvais', 'https://sortir.beauvais.fr/evenements'],
    ['60', 'Creil', 'https://www.creilsudoise-tourisme.fr/agenda/'],
    ['61', 'Alençon', 'https://www.alencontourisme.com/bougez/agenda/'],
    ['61', 'Flers', 'https://www.flers-agglo.fr/agenda/'],
    ['57', 'Bitche', 'https://www.tourisme-paysdebitche.fr/fetes-et-manifestations/lagenda/'],
    ['57', 'Forbach', 'https://paysdeforbach.com/agenda/'],
    ['57', 'Saint-Avold', 'https://www.saintavold-coeurdemoselle.fr/agenda-des-manifestations/'],
    ['57', 'Sarrebourg', 'https://www.tourisme-sarrebourg.fr/agenda/'],
    ['57', 'Sarreguemines', 'https://www.sarreguemines-tourisme.com/nature-sports-loisirs/agenda/'],
    ['57', 'Thionville', 'https://www.thionvilletourisme.fr/sejourner/agenda/'],
    ['61', 'Argentan', 'https://www.normandie-tourisme.fr/beaux-detours/argentan/fetes-et-evenements-argentan/'],
    ['62', 'Arras', 'https://www.arraspaysdartois.com/evenements/'],
    ['62', 'Lens', 'https://villedelens.fr/agendas/'],
    ['62', 'Béthune', 'https://www.bethunebruay.fr/fr/agenda'],
    ['62', 'Calais', 'https://www.calaisxxl.com/agenda/'],
    ['63', 'Clermont-Ferrand', 'https://www.clermontauvergnevolcans.com/agenda/'],
    ['64', 'Bayonne', 'https://www.visitbayonne.com/votre-sejour/agenda/animation/'],
    ['64', 'Pau', 'https://www.tourismepau.com/agenda/'],
    ['65', 'Tarbes', 'https://www.tarbes.fr/agenda/'],
    ['66', 'Perpignan', 'https://www.perpignantourisme.com/agenda/'],
    ['67', 'Haguenau', 'https://www.visithaguenau.alsace/fr/agenda-des-evenements'],
    ['67', 'Molsheim', 'https://www.ot-molsheim-mutzig.com/bouger-samuser/agenda/'],
    ['67', 'Sélestat', 'https://www.selestat-haut-koenigsbourg.com/agenda/'],
    ['67', 'Wissembourg', 'https://www.ville-wissembourg.eu/Agenda'],
    ['68', 'Altkirch', 'https://altkirch-alsace.fr/agenda/'],
    ['68', 'Colmar', 'https://www.tourisme-colmar.com/fr/loisirs-fr/evenements/agenda'],
    ['68', 'Guebwiller', 'https://www.tourisme-guebwiller.fr/fr/a-voir-a-faire/agenda-animations-evenements/manifestations-alsace-guebwiller-agenda/'],
    ['68', 'Mulhouse', 'https://www.tourisme-mulhouse.com/a-faire-sur-place/agenda-et-grand-evenements/tout-lagenda/'],
    ['68', 'Munster', 'https://www.vallee-munster.eu/agenda/'],
    ['68', 'Ribeauvillé', 'https://www.ribeauville-riquewihr.com/manifestations/agenda.htm'],
    ['68', 'Thann', 'https://www.tourisme-thann-cernay.fr/agenda/tout-l-agenda/'],
    ['69', 'Vaugneray', 'https://vaugneray.com/fr/ev/1094056/agenda-792'],
    ['69', 'Vienne', 'https://www.vienne-condrieu.com/agenda/'],
    ['70', 'Vesoul', 'https://tourisme-vesoul.fr/agenda/'],
    ['70', 'Gray', 'https://www.jds.fr/gray/agenda/'],
    ['70', 'Lure', 'https://www.lure.fr/se-divertir/agenda-de-lure/'],
    ['70', 'Luxeuil-les-Bains', 'https://www.jds.fr/luxeuil-les-bains/agenda/'],
    ['70', 'Faucogney', 'https://cbame.fr/agenda'],
    ['70', 'Mélisey', 'https://cbame.fr/agenda'],
    ['90', 'Belfort', 'https://www.jds.fr/belfort/agenda/'],
    ['71', 'Autun', 'https://www.autun-tourisme.com/visitez-et-bougez/tout-lagenda/'],
    ['71', 'Chalon-sur-Saône', 'https://www.achalon.com/homepage-tourisme/s-organiser/activites/sortir/agenda-evenements/'],
    ['71', 'Cluny', 'https://www.cluny-tourisme.com/agenda/tout-lagenda/'],
    ['71', 'Creusot', 'https://www.creusotmontceautourisme.fr/a-voir-a-faire/agenda/'],
    ['71', 'Montceau-les-Mines', 'https://www.creusotmontceautourisme.fr/a-voir-a-faire/agenda/'],
    ['71', 'Mâcon', 'https://www.macon-tourisme.com/agenda/tout-lagenda/'],
    ['71', 'Paray-le-Monial', 'https://www.tourisme-paraylemonial.fr/agenda.html'],
    ['71', 'Tournus', 'https://www.tournus-tourisme.com/agenda/tout-l-agenda/'],
    ['72', 'Le Mans', 'https://www.lemans-tourisme.com/fr/agenda/'],
    ['73', 'Chambéry', 'https://www.chambery.fr/316-agenda.htm'],
    ['73', 'Aix-les-Bains', 'https://www.aixlesbains-rivieradesalpes.com/agenda/tous-les-evenements/'],
    ['73', 'Albertville', 'https://www.albertville.fr/evenements/'],
    ['74', 'Annecy', 'https://www.lac-annecy.com/agenda/evenements/'],
    ['74', 'Thonon-les-Bains', 'https://www.thonon-leman-tourisme.com/agenda-evenements/tout-lagenda/'],
    ['76', 'Le Havre', 'https://lehavre.fr/que-faire-au-havre/agenda'],
    ['76', 'Rouen', 'https://rouen.fr/fr/agenda'],
    ['76', 'Dieppe', 'https://www.dieppetourisme.com/agenda/tout-lagenda/'],
    ['76', 'Fécamp', 'https://www.fecamptourisme.com/agenda-2/agenda-complet/'],
    ['76', 'Saint-Valery-en-Caux', 'https://cote-albatre-tourisme.fr/fete-manifestation/agenda-culturel/'],
    ['79', 'Niort', 'https://www.niortmaraispoitevin.com/agenda-et-evenements/tout-lagenda/'],
    ['79', 'Bressuire', 'https://www.tourisme-bocage.com/sejourner/agenda'],
    ['80', 'Amiens', 'https://www.amiens-tourisme.com/agenda/'],
    ['80', 'Abbeville', 'https://www.tourisme-baiedesomme.fr/agenda/'],
    ['80', 'Péronne', 'https://www.peronnehautesomme-tourisme.com/agenda/tout-lagenda/'],
    ['81', 'Albi', 'https://www.albi-tourisme.fr/sejourner/sortir/lagenda/'],
    ['81', 'Castres', 'https://www.ville-castres.fr/agendas/'],
    ['82', 'Montauban', 'https://www.tourisme-tarnetgaronne.fr/montauban-rayonne/evenements-a-montauban/'],
    ['83', 'Toulon', 'https://toulon.fr/agenda'],
    ['83', 'Brignoles', 'https://www.la-provence-verte.net/ot_brignoles/actualites.php'],
    ['83', 'Draguignan', 'https://agenda.ville-draguignan.fr/'],
    ['83', 'Fréjus', 'https://www.ville-frejus.fr/ma-ville/actualites/agenda/'],
    ['83', 'Hyères', 'https://www.hyeres.fr/agenda-hyeres/'],
    ['83', 'La Seyne-sur-Mer', 'https://www.la-seyne.fr/evenements/liste/'],
    ['83', 'Saint-Maximin-la-Sainte-Baume', 'https://st-maximin.fr/agenda/'],
    ['83', 'Saint-Raphaël', 'https://www.saint-raphael.com/fr/agenda-evenements/'],
    ['83', 'Six-Fours-les-Plages', 'https://www.ville-six-fours.fr/agenda/'],
    ['83', 'Le Beausset', 'https://www.ville-lebeausset.fr/agenda-du-beausset/'],
    ['83', 'Le Luc-en-Provence', 'https://mairie-leluc.com/evenements/'],
    ['83', 'Le Muy', 'https://www.ville-lemuy.fr/14083-tout-l-agenda.htm'],
    ['83', 'Cuers', 'https://www.cuers.fr/evenements/'],
    ['83', 'Vidauban', 'https://www.mairie-vidauban.fr/index.php/agenda-vidauban-complet'],
    ['83', 'La Garde', 'https://www.ville-lagarde.fr/agenda'],
    ['83', 'La Valette-du-Var', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-la-valette-du-var/'],
    ['83', 'Ollioules', 'https://www.ollioules.fr/evenement/'],
    ['83', 'Saint-Cyr-sur-Mer', 'https://www.saintcyrsurmer.com/a-faire/agenda-et-marches/lagenda-complet/'],
    ['83', 'Bandol', 'https://www.bandoltourisme.fr/mon-sejour/agenda-et-culture/tout-lagenda/'],
    ['83', 'Carqueiranne', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-carqueiranne/'],
    ['83', 'La Crau', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-la-crau/'],
    ['83', 'Le Pradet', 'https://www.le-pradet.fr/lagenda/'],
    ['83', 'Cogolin', 'https://www.cogolin.fr/agenda/'],
    ['83', 'La Londe-les-Maures', 'https://www.ville-lalondelesmaures.fr/culture-et-sport/agenda.html'],
    ['83', 'Saint-Tropez', 'https://www.sainttropeztourisme.com/fr/evenements-saint-tropez/agenda-evenements-saint-tropez/'],
    ['83', 'Sainte-Maxime', 'https://www.sainte-maxime.com/agenda/tout-lagenda/'],
    ['83', 'Bormes-les-Mimosas', 'https://www.bormeslesmimosas.com/agenda/tout-lagenda/'],
    ['83', 'Cavalaire-sur-Mer', 'https://www.cavalairesurmer.fr/les-ingredients-du-bonheur/le-sens-de-la-fete/tout-lagenda/'],
    ['83', 'Le Lavandou', 'https://www.ot-lelavandou.fr/agenda-lavandou/tout-lagenda/'],
    ['83', 'Saint-Mandrier-sur-Mer', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-de-saint-mandrier-sur-mer/'],
    ['83', 'Fayence', 'https://www.paysdefayence.com/agenda/tout-lagenda/'],
    ['83', 'Callian', 'https://www.paysdefayence.com/agenda/tout-lagenda/'],
    ['83', 'Grimaud', 'https://www.grimaud-provence.com/preparez/agenda/'],
    ['83', 'Le Castellet', 'https://www.ville-lecastellet.fr/agenda/'],
    ['83', 'Roquebrune-sur-Argens', 'https://www.roquebrunesurargens-tourisme.fr/categorie-touristique/events/'],
    ['83', 'La Farlède', 'https://www.lafarlede.fr/mes-loisirs/agenda/'],
    ['83', 'Pierrefeu-du-Var', 'https://www.pierrefeu-du-var.fr/evenements/'],
    ['83', 'Puget-sur-Argens', 'https://www.pugetsurargens.fr/sortez-et-bougez/culture-et-evenementiel/agenda-culturel'],
    ['83', 'Solliès-Pont', 'https://www.ville-sollies-pont.fr/fr/agenda.htm'],
    ['83', 'Aups', 'https://www.aups.fr/decouvrir-bouger/agenda'],
    ['83', 'Barjols', 'https://www.la-provence-verte.net/ot_barjols/actualites.php'],
    ['83', 'Cotignac', 'https://www.la-provence-verte.net/ot_cotignac/actualites.php'],
    ['83', 'Rians', 'https://www.la-provence-verte.net/ot_rians/actualites.php'],
    ['83', 'Garéoult', 'https://www.la-provence-verte.net/ot_gareoult/actualites.php'],
    ['83', 'Nans-les-Pins', 'https://www.la-provence-verte.net/ot_nanslespins/actualites.php'],
    ['83', 'Saint-Zacharie', 'https://saint-zacharie.fr/category/agenda/'],
    ['83', 'Tourves', 'https://www.tourves.fr/agenda'],
    ['83', 'Gassin', 'https://gassin.eu/fr/animations/'],
    ['83', 'Ramatuelle', 'https://www.ramatuelle-tourisme.com/fr/animations/'],
    ['83', 'La Croix-Valmer', 'https://www.lacroixvalmertourisme.com/fr/sortir-se-divertir/evenements'],
    ['83', 'Rayol-Canadel-sur-Mer', 'https://www.golfe-sainttropez-tourisme.fr/a-faire/agenda/toutes-les-animations/'],
    ['83', 'Forcalqueiret', 'https://www.la-provence-verte.net/ot_forcalqueiret/actualites.php'],
    ['83', 'Néoules', 'https://www.la-provence-verte.net/ot_neoules/actualites.php'],
    ['83', 'Rocbaron', 'https://www.la-provence-verte.net/ot_rocbaron/actualites.php'],
    ['83', 'Sainte-Anastasie-sur-Issole', 'https://www.la-provence-verte.net/ot_stanastasie/actualites.php'],
    ['83', 'Camps-la-Source', 'https://www.la-provence-verte.net/ot_campslasource/actualites.php'],
    ['83', 'Carcès', 'https://www.la-provence-verte.net/ot_carces/actualites.php'],
    ['83', 'Entrecasteaux', 'https://www.la-provence-verte.net/ot_entrecasteaux/actualites.php'],
    ['83', 'Le Val', 'https://www.la-provence-verte.net/ot_leval/actualites.php'],
    ['83', 'Bras', 'https://www.la-provence-verte.net/ot_bras/actualites.php'],
    ['83', 'Correns', 'https://www.la-provence-verte.net/ot_correns/actualites.php'],
    ['83', 'La Celle', 'https://www.la-provence-verte.net/ot_lacelle/actualites.php'],
    ['83', 'Pontevès', 'https://www.la-provence-verte.net/ot_ponteves/actualites.php'],
    ['83', 'Fox-Amphoux', 'https://www.la-provence-verte.net/ot_foxamphoux/actualites.php'],
    ['83', 'Pourrières', 'https://www.la-provence-verte.net/ot_pourrieres/actualites.php'],
    ['83', 'Tavernes', 'https://www.la-provence-verte.net/ot_tavernes/actualites.php'],
    ['83', 'Varages', 'https://www.la-provence-verte.net/ot_varages/actualites.php'],
    ['83', 'Cabasse', 'https://www.mairie-cabasse.fr/decouvrir-bouger/agenda'],
    ['83', 'Flassans-sur-Issole', 'https://www.flassans.fr/agenda'],
    ['83', 'Le Thoronet', 'https://www.lethoronet.org/agenda/'],
    ['83', 'Pourcieux', 'https://www.la-provence-verte.net/ot_pourcieux/actualites.php'],
    ['83', 'Carnoules', 'https://carnoules.fr/decouvrir-bouger/animations-et-festivites/agenda'],
    ['83', 'Gonfaron', 'https://www.mairie-gonfaron.fr/ma-ville/culture-et-loisirs/agenda'],
    ['83', 'Pignans', 'https://www.pignans.fr/liste-des-evenements/'],
    ['83', 'Puget-Ville', 'https://www.puget-ville.fr/culture-et-loisirs/agenda-des-festivites/agenda-festivites'],
    ['83', 'Collobrières', 'https://www.collobrieres.fr/agenda'],
    ['83', 'La Roquebrussanne', 'https://www.la-roquebrussanne.fr/decouvrir-bouger/agenda'],
    ['83', 'Les Arcs-sur-Argens', 'https://www.mairie-les-arcs-sur-argens.fr/les-loisirs-et-sorties/agenda/'],
    ['83', 'Méounes-lès-Montrieux', 'https://www.la-provence-verte.net/ot_meounes/actualites.php'],
    ['83', 'Callas', 'https://callas.fr/quotidien/agenda'],
    ['83', 'Salernes', 'https://www.ville-salernes.fr/manifestations/'],
    ['83', 'Trans-en-Provence', 'https://www.transenprovence.fr/agenda/'],
    ['83', 'Fayence', 'https://www.ville-fayence.fr/decouvrir-bouger/agenda-manifestations-fayence/agenda-fayence'],
    ['83', 'Seillans', 'https://www.seillans.fr/seillans/agenda/'],
    ['83', 'Aiguines', 'https://www.lacs-gorges-verdon.fr/sortir/agenda/135302'],
    ['83', 'Bauduen', 'https://www.lacs-gorges-verdon.fr/sortir/agenda/135302'],
    ['83', 'Tourtour', 'https://www.lacs-gorges-verdon.fr/sortir/agenda/135302'],
    ['83', 'Villecroze', 'https://mairie-villecroze.fr/vivre-a-villecroze/agenda/'],
    ['83', 'Régusse', 'https://mairie-regusse83.fr/fr/ev/1586678/agenda-1094'],
    ['83', 'Les Salles-sur-Verdon', 'https://www.lacs-gorges-verdon.fr/sortir/agenda/135302'],
    ['84', 'Saint-Saturnin-lès-Avignon', 'https://www.saintsaturnin.com/agenda/'],
    ['84', 'Avignon', 'https://www.grandavignon-destinations.fr/agenda-evenements/agenda-a-avignon/'],
    ['84', 'Apt', 'https://www.apt.fr/evenements/'],
    ['84', 'Bollène', 'https://ville-bollene.fr/fr/agenda'],
    ['84', 'Carpentras', 'https://www.carpentras.fr/agenda.html'],
    ['84', 'Cavaillon', 'https://cavaillon.fr/agenda-complet.html'],
    ['84', 'L’Isle-sur-la-Sorgue', 'https://www.islesurlasorgue.fr/evenements/'],
    ['84', 'Orange', 'https://www.poptourisme.fr/que-faire/agenda/lagenda-dorange/'],
    ['84', 'Pertuis', 'https://www.ville-pertuis.fr/mon-quotidien/lagenda'],
    ['84', 'Monteux', 'https://www.monteux.fr/mes-infos-quotidiennes/agenda'],
    ['84', 'Sorgues', 'https://www.sorgues.fr/sortir/agenda.htm'],
    ['84', 'Vaison-la-Romaine', 'https://www.vaison-la-romaine.com/agenda-evenements-ville/'],
    ['84', 'Le Thor', 'https://www.ville-lethor.fr/systeme/manifestation/'],
    ['84', 'Mazan', 'https://www.mazan.fr/agenda.html'],
    ['84', 'Pernes-les-Fontaines', 'https://www.perneslesfontaines.fr/agenda'],
    ['84', 'Malaucène', 'https://www.malaucene.fr/agenda.html'],
    ['84', 'Morières-lès-Avignon', 'https://www.ville-moriereslesavignon.fr/agenda-morieres-vaucluse/'],
    ['84', 'Mormoiron', 'https://mormoiron.fr/mymormoiron/agenda-2/'],
    ['84', 'Gordes', 'https://www.provenceguide.com/agenda/gordes/offres-8-1.html'],
    ['84', 'Saint-Didier', 'https://www.mairie-saint-didier.com/agenda-saint-didier'],
    ['84', 'Sault', 'https://www.provenceguide.com/agenda/sault/offres-8-1.html'],
    ['85', 'La Roche-sur-Yon', 'https://www.destination-larochesuryon.fr/cote-pratique/tout-agenda/'],
    ['85', 'Fontenay-le-Comte', 'https://www.vendee-maraispoitevin.com/animations-on-sait-faire-la-fete/agenda-evenements/'],
    ['85', 'Challans', 'https://www.gochallansgois.fr/mon-sejour/agenda/tout-lagenda/'],
    ['85', 'Saint-Gilles-Croix-de-Vie', 'https://www.payssaintgilles-tourisme.fr/preparer-son-sejour/agenda-et-animations/tout-lagenda/'],
    ['86', 'Poitiers', 'https://www.visitpoitiers.fr/vivre-des-experiences/evenements-et-temps-forts/tout-lagenda/'],
    ['87', 'Limoges', 'https://sortir.limoges.fr/agenda'],
    ['88', 'Épinal', 'https://www.sortirepinal.fr/'],
    ['88', 'Saint-Dié-des-Vosges', 'https://www.saint-die-des-vosges.fr/agenda/'],
    ['88', 'Gérardmer', 'https://gerardmer.net/agenda.php?langue=francais'],
    ['89', 'Auxerre', 'https://www.ot-auxerre.fr/agenda/'],
    ['89', 'Avallon', 'https://www.cc-avm.fr/agenda'],
    ['89', 'Chablis', 'https://explore.chablis-tonnerrois.fr/fr/agenda'],
    ['89', 'Tonnerre', 'https://explore.chablis-tonnerrois.fr/fr/agenda'],
    ['89', 'Joigny', 'https://www.joigny-tourisme.com/index.php/agenda/index.php'],
    ['89', 'Saint-Florentin', 'https://serein-armance.fr/agenda'],
    ['89', 'Sens', 'https://www.tourisme-sens.com/je-suis-sur-place/agenda/'],
    ['971', 'Guadeloupe.net', 'https://guadeloupe.net/agenda/culturel'],
    ['973', 'Kourou', 'https://www.ville-kourou.fr/events/'],
    ['976', 'Chiconi', 'https://www.chiconi.fr/pratique/agenda-culturel-et-sportif']
  ]) {
    await page.fill('#links-query', code);
    const linkText = await page.evaluate(`document.querySelector(${JSON.stringify(`.agenda-links-group li:not([hidden]) a[href="${url}"][target="_blank"][rel="noopener noreferrer"]`)})?.textContent || ''`);
    assert.ok(linkText.includes(city));
  }
  for (const [query, url] of [
    ['Apt', 'https://www.apt.fr/evenements/'],
    ['bollene', 'https://ville-bollene.fr/fr/agenda'],
    ['Pertuis', 'https://www.ville-pertuis.fr/mon-quotidien/lagenda'],
    ['Monteux', 'https://www.monteux.fr/mes-infos-quotidiennes/agenda'],
    ['Sorgues', 'https://www.sorgues.fr/sortir/agenda.htm'],
    ['Vaison-la-Romaine', 'https://www.vaison-la-romaine.com/agenda-evenements-ville/'],
    ['Le Thor', 'https://www.ville-lethor.fr/systeme/manifestation/'],
    ['Mazan', 'https://www.mazan.fr/agenda.html'],
    ['Pernes-les-Fontaines', 'https://www.perneslesfontaines.fr/agenda'],
    ['malaucene', 'https://www.malaucene.fr/agenda.html'],
    ['morieres-les-avignon', 'https://www.ville-moriereslesavignon.fr/agenda-morieres-vaucluse/'],
    ['Mormoiron', 'https://mormoiron.fr/mymormoiron/agenda-2/'],
    ['Gordes', 'https://www.provenceguide.com/agenda/gordes/offres-8-1.html'],
    ['Saint-Didier', 'https://www.mairie-saint-didier.com/agenda-saint-didier'],
    ['Sault', 'https://www.provenceguide.com/agenda/sault/offres-8-1.html'],
    ['Castellane', 'https://www.castellane-verdon.com/agenda/'],
    ['Forcalquier', 'https://www.haute-provence-tourisme.com/fr/que-faire-cette-semaine/'],
    ['Manosque', 'https://www.paysdemanosque.com/tout-l-agenda.html'],
    ['Vinon-sur-Verdon', 'https://www.paysdemanosque.com/tout-l-agenda.html'],
    ['Sisteron', 'https://www.sisteron.com/information-transversale/agenda'],
    ['Allos', 'https://www.valdallos.com/animation-agenda.html'],
    ['Barcelonnette', 'https://www.ubaye.com/agenda/tout-lagenda/'],
    ['Seyne', 'https://www.seyne.fr/fr/evenements'],
    ['briancon', 'https://www.ville-briancon.fr/loisirs/agenda'],
    ['Embrun', 'https://www.ville-embrun.fr/evenements'],
    ['Guillestre', 'https://lequeyras.com/agenda/'],
    ['Queyras', 'https://lequeyras.com/agenda/'],
    ['laragne-monteglin', 'https://www.sisteron-alpesprovencales.fr/agenda/evenements-a-laragne-monteglin/'],
    ['Lachau', 'https://www.sisteron-alpesprovencales.fr/agenda/evenements-a-laragne-monteglin/'],
    ['Saint-Bonnet-en-Champsaur', 'https://www.mairie-saint-bonnet.net/vie-pratique/agenda'],
    ['Veynes', 'https://www.sources-du-buech.com/evenements.html'],
    ['orcieres', 'https://www.champsaur-valgaudemar.com/a-voir-a-faire/animations-evenements/'],
    ['Vallouise', 'https://www.paysdesecrins.com/grands-evenements-du-pays-des-ecrins/animations-et-evenements/les-temps-forts/'],
    ['Chorges', 'https://www.serreponcon.com/agenda/agenda-des-animations/'],
    ['Savines-le-Lac', 'https://www.serreponcon.com/agenda/agenda-des-animations/'],
    ['Brignoles', 'https://www.la-provence-verte.net/ot_brignoles/actualites.php'],
    ['Draguignan', 'https://agenda.ville-draguignan.fr/'],
    ['frejus', 'https://www.ville-frejus.fr/ma-ville/actualites/agenda/'],
    ['hyeres', 'https://www.hyeres.fr/agenda-hyeres/'],
    ['La Seyne-sur-Mer', 'https://www.la-seyne.fr/evenements/liste/'],
    ['Saint-Maximin-la-Sainte-Baume', 'https://st-maximin.fr/agenda/'],
    ['saint-raphael', 'https://www.saint-raphael.com/fr/agenda-evenements/'],
    ['Six-Fours-les-Plages', 'https://www.ville-six-fours.fr/agenda/'],
    ['Le Beausset', 'https://www.ville-lebeausset.fr/agenda-du-beausset/'],
    ['Le Luc-en-Provence', 'https://mairie-leluc.com/evenements/'],
    ['Le Muy', 'https://www.ville-lemuy.fr/14083-tout-l-agenda.htm'],
    ['Cuers', 'https://www.cuers.fr/evenements/'],
    ['Vidauban', 'https://www.mairie-vidauban.fr/index.php/agenda-vidauban-complet'],
    ['La Garde', 'https://www.ville-lagarde.fr/agenda'],
    ['La Valette-du-Var', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-la-valette-du-var/'],
    ['Ollioules', 'https://www.ollioules.fr/evenement/'],
    ['Saint-Cyr-sur-Mer', 'https://www.saintcyrsurmer.com/a-faire/agenda-et-marches/lagenda-complet/'],
    ['Bandol', 'https://www.bandoltourisme.fr/mon-sejour/agenda-et-culture/tout-lagenda/'],
    ['Carqueiranne', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-carqueiranne/'],
    ['La Crau', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-la-crau/'],
    ['Le Pradet', 'https://www.le-pradet.fr/lagenda/'],
    ['Cogolin', 'https://www.cogolin.fr/agenda/'],
    ['La Londe-les-Maures', 'https://www.ville-lalondelesmaures.fr/culture-et-sport/agenda.html'],
    ['Saint-Tropez', 'https://www.sainttropeztourisme.com/fr/evenements-saint-tropez/agenda-evenements-saint-tropez/'],
    ['Sainte-Maxime', 'https://www.sainte-maxime.com/agenda/tout-lagenda/'],
    ['Bormes-les-Mimosas', 'https://www.bormeslesmimosas.com/agenda/tout-lagenda/'],
    ['Cavalaire-sur-Mer', 'https://www.cavalairesurmer.fr/les-ingredients-du-bonheur/le-sens-de-la-fete/tout-lagenda/'],
    ['Le Lavandou', 'https://www.ot-lelavandou.fr/agenda-lavandou/tout-lagenda/'],
    ['Saint-Mandrier-sur-Mer', 'https://www.provencemed.com/preparer-ma-venue/agenda/agenda-de-saint-mandrier-sur-mer/'],
    ['Fayence', 'https://www.paysdefayence.com/agenda/tout-lagenda/'],
    ['Seillans', 'https://www.paysdefayence.com/agenda/tout-lagenda/'],
    ['Grimaud', 'https://www.grimaud-provence.com/preparez/agenda/'],
    ['Le Castellet', 'https://www.ville-lecastellet.fr/agenda/'],
    ['Roquebrune-sur-Argens', 'https://www.roquebrunesurargens-tourisme.fr/categorie-touristique/events/'],
    ['la farlede', 'https://www.lafarlede.fr/mes-loisirs/agenda/'],
    ['Pierrefeu-du-Var', 'https://www.pierrefeu-du-var.fr/evenements/'],
    ['Puget-sur-Argens', 'https://www.pugetsurargens.fr/sortez-et-bougez/culture-et-evenementiel/agenda-culturel'],
    ['sollies-pont', 'https://www.ville-sollies-pont.fr/fr/agenda.htm'],
    ['Aups', 'https://www.aups.fr/decouvrir-bouger/agenda'],
    ['Barjols', 'https://www.la-provence-verte.net/ot_barjols/actualites.php'],
    ['Cotignac', 'https://www.la-provence-verte.net/ot_cotignac/actualites.php'],
    ['Rians', 'https://www.la-provence-verte.net/ot_rians/actualites.php'],
    ['gareoult', 'https://www.la-provence-verte.net/ot_gareoult/actualites.php'],
    ['Nans-les-Pins', 'https://www.la-provence-verte.net/ot_nanslespins/actualites.php'],
    ['Saint-Zacharie', 'https://saint-zacharie.fr/category/agenda/'],
    ['Tourves', 'https://www.tourves.fr/agenda'],
    ['Gassin', 'https://gassin.eu/fr/animations/'],
    ['Ramatuelle', 'https://www.ramatuelle-tourisme.com/fr/animations/'],
    ['La Croix-Valmer', 'https://www.lacroixvalmertourisme.com/fr/sortir-se-divertir/evenements'],
    ['Rayol-Canadel-sur-Mer', 'https://www.golfe-sainttropez-tourisme.fr/a-faire/agenda/toutes-les-animations/'],
    ['Forcalqueiret', 'https://www.la-provence-verte.net/ot_forcalqueiret/actualites.php'],
    ['neoules', 'https://www.la-provence-verte.net/ot_neoules/actualites.php'],
    ['Rocbaron', 'https://www.la-provence-verte.net/ot_rocbaron/actualites.php'],
    ['Sainte-Anastasie-sur-Issole', 'https://www.la-provence-verte.net/ot_stanastasie/actualites.php'],
    ['Camps-la-Source', 'https://www.la-provence-verte.net/ot_campslasource/actualites.php'],
    ['carces', 'https://www.la-provence-verte.net/ot_carces/actualites.php'],
    ['Entrecasteaux', 'https://www.la-provence-verte.net/ot_entrecasteaux/actualites.php'],
    ['Le Val', 'https://www.la-provence-verte.net/ot_leval/actualites.php'],
    ['Bras', 'https://www.la-provence-verte.net/ot_bras/actualites.php'],
    ['Correns', 'https://www.la-provence-verte.net/ot_correns/actualites.php'],
    ['La Celle', 'https://www.la-provence-verte.net/ot_lacelle/actualites.php'],
    ['ponteves', 'https://www.la-provence-verte.net/ot_ponteves/actualites.php'],
    ['Fox-Amphoux', 'https://www.la-provence-verte.net/ot_foxamphoux/actualites.php'],
    ['pourrieres', 'https://www.la-provence-verte.net/ot_pourrieres/actualites.php'],
    ['Tavernes', 'https://www.la-provence-verte.net/ot_tavernes/actualites.php'],
    ['Varages', 'https://www.la-provence-verte.net/ot_varages/actualites.php'],
    ['Cabasse', 'https://www.mairie-cabasse.fr/decouvrir-bouger/agenda'],
    ['Flassans-sur-Issole', 'https://www.flassans.fr/agenda'],
    ['Le Thoronet', 'https://www.lethoronet.org/agenda/'],
    ['Pourcieux', 'https://www.la-provence-verte.net/ot_pourcieux/actualites.php'],
    ['Carnoules', 'https://carnoules.fr/decouvrir-bouger/animations-et-festivites/agenda'],
    ['Gonfaron', 'https://www.mairie-gonfaron.fr/ma-ville/culture-et-loisirs/agenda'],
    ['Pignans', 'https://www.pignans.fr/liste-des-evenements/'],
    ['Puget-Ville', 'https://www.puget-ville.fr/culture-et-loisirs/agenda-des-festivites/agenda-festivites'],
    ['collobrieres', 'https://www.collobrieres.fr/agenda'],
    ['La Roquebrussanne', 'https://www.la-roquebrussanne.fr/decouvrir-bouger/agenda'],
    ['Les Arcs-sur-Argens', 'https://www.mairie-les-arcs-sur-argens.fr/les-loisirs-et-sorties/agenda/'],
    ['meounes-les-montrieux', 'https://www.la-provence-verte.net/ot_meounes/actualites.php'],
    ['Callas', 'https://callas.fr/quotidien/agenda'],
    ['Salernes', 'https://www.ville-salernes.fr/manifestations/'],
    ['Trans-en-Provence', 'https://www.transenprovence.fr/agenda/'],
    ['Fayence', 'https://www.ville-fayence.fr/decouvrir-bouger/agenda-manifestations-fayence/agenda-fayence'],
    ['Seillans', 'https://www.seillans.fr/seillans/agenda/'],
    ['Aiguines', 'https://www.lacs-gorges-verdon.fr/sortir/agenda/135302'],
    ['Bauduen', 'https://www.lacs-gorges-verdon.fr/sortir/agenda/135302'],
    ['Tourtour', 'https://www.lacs-gorges-verdon.fr/sortir/agenda/135302'],
    ['Villecroze', 'https://mairie-villecroze.fr/vivre-a-villecroze/agenda/'],
    ['regusse', 'https://mairie-regusse83.fr/fr/ev/1586678/agenda-1094'],
    ['regusse', 'https://www.lacs-gorges-verdon.fr/sortir/agenda/135302'],
    ['Les Salles-sur-Verdon', 'https://www.lacs-gorges-verdon.fr/sortir/agenda/135302'],
    ['Allauch', 'https://tourisme.allauch.com/sejourner/agenda/'],
    ['Aubagne', 'https://www.tourisme-paysdaubagne.fr/preparer-son-sejour/agenda-sorties/'],
    ['saint-zacharie', 'https://www.tourisme-paysdaubagne.fr/preparer-son-sejour/agenda-sorties/'],
    ['Cassis', 'https://www.cassis.fr/agenda'],
    ['La Ciotat', 'https://www.laciotat.com/actualite/lagenda'],
    ['Istres', 'https://www.istres-tourisme.com/istres-agenda-evenements.html'],
    ['Marignane', 'https://www.tourisme-marignane.com/agenda/tout-lagenda/'],
    ['Martigues', 'https://www.martigues-tourisme.com/agenda-manifestations.html'],
    ['salon-de-provence', 'https://www.salondeprovence.fr/agenda/'],
    ['Fos-sur-Mer', 'https://www.fossurmer.fr/mes-loisirs/agenda/'],
    ['Gardanne', 'https://www.tourisme-gardanne.fr/ca-bouge-a-gardanne/agenda/'],
    ['Saint-Martin-de-Crau', 'https://www.saintmartindecrau.fr/sorties-et-decouvertes/agenda/'],
    ['saint-remy-de-provence', 'https://www.mairie-saintremydeprovence.com/event/'],
    ['Tarascon', 'https://www.lecoeurdelaprovence.fr/agenda/'],
    ['saint-pierre-de-mezoargues', 'https://www.lecoeurdelaprovence.fr/agenda/'],
    ['Boulbon', 'https://www.lecoeurdelaprovence.fr/agenda/'],
    ['berre-l’etang', 'https://www.berreletang.fr/agenda'],
    ['chateaurenard', 'https://www.chateaurenard.com/agenda/'],
    ['La Fare-les-Oliviers', 'https://www.lafarelesoliviers.com/agenda/'],
    ['Saintes-Maries-de-la-Mer', 'https://destination-camargue.fr/a-voir-a-faire/agenda/'],
    ['Mallemort', 'https://www.mallemortdeprovence.com/fr/agenda'],
    ['Orgon', 'https://orgon.fr/agenda/'],
    ['Plan-de-Cuques', 'https://www.plandecuques.fr/agenda'],
    ['port-saint-louis-du-rhone', 'https://www.portsaintlouis-tourisme.fr/fr/visites-activites-port-saint-louis/agenda-des-manifestations'],
    ['Rognac', 'https://www.ville-rognac.fr/accueil/toutes-les-manifestations'],
    ['Auriol', 'https://mairie-auriol.fr/l-agenda'],
    ['Lambesc', 'https://www.lambesc.fr/mes-sorties/agenda-2/evenements/'],
    ['Saint-Chamas', 'https://saint-chamas.com/decouvrir-bouger/animations-et-festivites/agenda'],
    ['Trets', 'https://www.trets.fr/evenements'],
    ['Velaux', 'https://www.velaux.fr/agenda/'],
    ['Fuveau', 'https://www.mairiedefuveau.fr/evenements/'],
    ['Grans', 'https://grans.fr/agenda'],
    ['Peypin', 'https://www.peypin.fr/ca-bouge-a-peypin-'],
    ['Roquevaire', 'https://ville-de-roquevaire.fr/evenements/'],
    ['Simiane-Collongue', 'https://www.simiane-collongue.fr/mon-actualite/agenda/'],
    ['Bouc-Bel-Air', 'https://boucbelair.fr/recherche-thematique/evenements-et-culture/agenda-des-evenements/'],
    ['Le Rove', 'https://www.lerove.fr/event/'],
    ['Meyreuil', 'https://www.ville-meyreuil.fr/fr/agenda'],
    ['Rousset', 'https://ville-rousset13.fr/event/'],
    ['Ventabren', 'https://www.ventabren.fr/vivre-decouvrir/agenda/'],
    ['Carry-le-Rouet', 'https://www.otcarrylerouet.fr/agenda-carry-le-rouet.html'],
    ['Cuges-les-Pins', 'https://cuges-les-pins.fr/evenements/'],
    ['ensues-la-redonne', 'https://mairie-ensues.fr/les-evenements-de-la-commune/'],
    ['lancon-provence', 'https://www.lancon-provence.fr/fr/agenda.html'],
    ['Sausset-les-Pins', 'https://ville-sausset-les-pins.fr/accueil/tout-lagenda/'],
    ['cabries', 'https://www.cabries.fr/agenda/'],
    ['Calas', 'https://www.cabries.fr/agenda/'],
    ['eguilles', 'https://mairie-eguilles.fr/tous-les-evenements/'],
    ['Les Pennes-Mirabeau', 'https://pennes-mirabeau.org/index.php/agenda'],
    ['mouries', 'https://www.mouries.fr/mes-loisirs/rendez-vous/'],
    ['Rognonas', 'https://www.rognonas.fr/agenda'],
    ['Barbentane', 'https://www.barbentane.fr/actualites/agenda/'],
    ['antheron', 'https://ville-la-roque-d-antheron.fr/culture-sport/agenda/'],
    ['Peyrolles-en-Provence', 'https://peyrolles-en-provence.fr/evenements/'],
    ['Saint-Cannat', 'https://saint-cannat.fr/agenda/'],
    ['senas', 'https://www.senas.fr/evenements/'],
    ['Graveson', 'https://www.graveson.fr/agenda'],
    ['Noves', 'https://noves.fr/evenements/'],
    ['Les Paluds', 'https://noves.fr/evenements/'],
    ['Saint-Andiol', 'https://www.saint-andiol.fr/agenda-des-manifestations'],
    ['saint-etienne-du-gres', 'https://saintetiennedugres.com/evenements/'],
    ['Jouques', 'https://www.jouques-terredexception.fr/agenda/'],
    ['Mimet', 'https://www.mimet-tourisme.com/'],
    ['Saint-Mitre-les-Remparts', 'https://www.saintmitrelesremparts.fr/'],
    ['Venelles', 'https://venelles.fr/events/'],
    ['Aurons', 'https://vivonsaurons.com/'],
    ['La Destrousse', 'https://www.ladestrousse.fr/agenda/'],
    ['Meyrargues', 'https://www.meyrargues.fr/rechercher-un-evenement-dans-lagenda/'],
    ['puy-sainte-reparade', 'https://ville-lepuysaintereparade.fr/news/'],
    ['Saint-Canadet', 'https://ville-lepuysaintereparade.fr/news/']
  ]) {
    await page.fill('#links-query', query);
    assert.equal(await page.evaluate(`!!document.querySelector(${JSON.stringify(`.agenda-links-group li:not([hidden]) a[href="${url}"]`)})`), true);
  }
  await page.fill('#links-query', 'nouvelle caledonie');
  assert.equal(await page.evaluate("!!document.querySelector('.agenda-links-group li:not([hidden]) a[href=\"https://www.sudtourisme.nc/trouvez-votre-bonheur/agenda-de-la-province-sud/agenda-du-mois/\"][target=\"_blank\"][rel=\"noopener noreferrer\"]')"), true);
  assert.equal(await page.evaluate("!!document.querySelector('.agenda-links-group li:not([hidden]) a[href=\"https://www.tourismeprovincenord.nc/agenda-du-nord/\"][target=\"_blank\"][rel=\"noopener noreferrer\"]')"), true);
  await page.fill('#links-query', 'saint-martin');
  assert.equal(await page.evaluate("!!document.querySelector('.agenda-links-group li:not([hidden]) a[href=\"https://guidesaintmartin.com/evenements/\"][target=\"_blank\"][rel=\"noopener noreferrer\"]')"), true);
  await page.select('#links-group', 'Saint-Barthélemy');
  assert.equal(await page.evaluate("!!document.querySelector('.agenda-links-group li:not([hidden]) a[href=\"https://www.saintbarth-tourisme.com/fr\"][target=\"_blank\"][rel=\"noopener noreferrer\"]')"), true);
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group:not([hidden])').length"), 1);
  await page.select('#links-group', 'Polynésie française');
  assert.equal(await page.evaluate("!!document.querySelector('.agenda-links-group li:not([hidden]) a[href=\"https://toere.app/agenda\"][target=\"_blank\"][rel=\"noopener noreferrer\"]')"), true);
  await page.fill('#links-query', 'occitanie');
  assert.equal(await page.evaluate("!!document.querySelector('.agenda-links-group li:not([hidden]) a[href=\"https://www.fcfoccitanie.fr/agenda\"][target=\"_blank\"][rel=\"noopener noreferrer\"]')"), true);
  await page.click('#links-clear');
  assert.equal(await page.evaluate("document.querySelectorAll('input[name=titre], #save-event').length"), 0);
  assert.equal(await page.evaluate("document.querySelector('meta[name=google-adsense-account]').content"), 'ca-pub-0597328941133117');
  assert.match(await page.text('.ad-slot'), /Publicité · en préparation.*aucune publicité ni suivi publicitaire/us);
  assert.equal(await page.evaluate("document.querySelectorAll('main > .ad-slot').length"), 3);
  assert.equal(await page.evaluate("document.querySelector('section[aria-labelledby=collectivites]').nextElementSibling.id"), 'publicite-entre-agendas');
  assert.equal(await page.evaluate("document.getElementById('publicite-entre-agendas').nextElementSibling.getAttribute('aria-labelledby')"), 'autres');
  assert.equal(await page.evaluate("document.querySelector('section[aria-labelledby=autres]').nextElementSibling.className"), 'ad-slot');
  assert.deepEqual(requests.filter(request => request.path !== '/favicon.ico').map(request => request.path).sort(), ['/', '/consultation.css?v=20261217a', '/public.js?v=20261221a']);
  const national = { ...sourceRecord, Nom_du_POI: '<img src=x onerror=alert(1)>', Code_postal_et_commune: '65360#Saint-Martin',
    Periodes_regroupees: '2027-06-15<->2027-06-16|2027-02-29<->2027-03-01' };
  await page.evaluate(`window.publicRequests = []; window.fetch = async (input, options) => {
    const url = new URL(input);
    window.publicRequests.push({ host: url.hostname, query: url.search, method: options.method || 'GET', credentials: options.credentials, referrerPolicy: options.referrerPolicy });
    if (url.hostname === 'geo.api.gouv.fr') return new Response(JSON.stringify(${JSON.stringify([communesFixture[1]])}));
    if (url.hostname === 'tabular-api.data.gouv.fr') return new Response(JSON.stringify({data: [
      ${JSON.stringify(national)},
      {...${JSON.stringify(national)}, Nom_du_POI: 'Deuxième jour', Periodes_regroupees: '2027-06-16<->2027-06-16'},
      {...${JSON.stringify(national)}, Nom_du_POI: 'Premier jour', Periodes_regroupees: '2027-06-15<->2027-06-15'},
      {...${JSON.stringify(national)}, Nom_du_POI: 'Même jour', Periodes_regroupees: '2027-06-15<->2027-06-15'}
    ], meta: {total: 26}}));
    if (url.hostname === 'opendata.clermontmetropole.eu') return new Response(JSON.stringify({total_count: 1, results: [${JSON.stringify(collectiviteRecords.clermont)}]}));
    throw new Error('Requête inattendue');
  }`);
  assert.equal(await page.evaluate('window.publicRequests.length'), 0);
  assert.equal(await page.evaluate("document.querySelectorAll('.primary-search input[type=search]').length"), 1);
  await page.fill('#national-city', 'Saint-Martin');
  await page.select('#commune-department', '65');
  await page.click('#national-submit');
  await page.wait("document.querySelectorAll('#commune-results button').length === 1");
  assert.match(await page.text('#commune-selected'), /65360/u);
  assert.equal(await page.evaluate("document.getElementById('commune-agenda-links').hidden"), false);
  assert.equal(await page.evaluate("document.querySelector('.filter-frame').contains(document.getElementById('commune-agenda-links'))"), false);
  await page.fill('#links-query', 'Jura');
  await page.evaluate('window.confirm = () => false');
  await page.click('#commune-agenda-links');
  assert.equal(await page.evaluate("document.getElementById('links-query').value"), 'Jura');
  await page.evaluate('window.confirm = () => true');
  await page.click('#commune-agenda-links');
  assert.equal(await page.evaluate("document.getElementById('links-query').value"), '65');
  assert.match(await page.text('#links-status'), /Hautes-Pyrénées/u);
  assert.equal(await page.evaluate("document.activeElement.id"), 'links-query');
  await page.click('#links-restore');
  assert.equal(await page.evaluate("document.getElementById('links-query').value"), 'Jura');
  await page.click('#links-clear');
  await page.wait("document.querySelectorAll('#national-results article').length === 4");
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#national-results .date-label')].map(e => e.textContent)"),
    ['mardi 15 juin 2027', 'mercredi 16 juin 2027', 'Dates multiples ou à vérifier']);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#national-results article h3')].map(e => e.textContent)"),
    ['Premier jour', 'Même jour', 'Deuxième jour', '<img src=x onerror=alert(1)>']);
  assert.equal(await page.evaluate("document.querySelector('#national-results article .event-place').textContent"), '65360 Saint-Martin');
  for (const width of [1200, 320]) {
    await page.viewport(width, 800);
    const place = await page.evaluate(`(() => {
      const element = document.querySelector('#national-results article .event-place');
      const style = getComputedStyle(element);
      return {border: style.borderTopWidth, background: style.backgroundColor, width: element.getBoundingClientRect().width, parentWidth: element.parentElement.getBoundingClientRect().width};
    })()`);
    assert.ok(parseFloat(place.border) > 0);
    assert.notEqual(place.background, 'rgba(0, 0, 0, 0)');
    assert.ok(place.width <= place.parentWidth);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  }
  assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  await page.click('#national-today');
  const todayDates = await page.evaluate(`(() => {
    const now = new Date();
    const value = date => date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
    return [value(now), value(now)];
  })()`);
  assert.deepEqual(await page.evaluate("[document.getElementById('date-start').value, document.getElementById('date-end').value]"), todayDates);
  await page.click('#national-weekend');
  const weekend = await page.evaluate(`(() => {
    const now = new Date();
    const saturday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    saturday.setDate(saturday.getDate() + (saturday.getDay() === 0 ? -1 : 6 - saturday.getDay()));
    const sunday = new Date(saturday.getFullYear(), saturday.getMonth(), saturday.getDate() + 1);
    const value = date => date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
    return [value(saturday), value(sunday)];
  })()`);
  assert.deepEqual(await page.evaluate("[document.getElementById('date-start').value, document.getElementById('date-end').value]"), weekend);
  await page.click('#national-dates-clear');
  assert.deepEqual(await page.evaluate(`[document.getElementById('date-start').value, document.getElementById('date-end').value]`), ['', '']);
  assert.match(await page.text('#national-results'), /<img src=x onerror=alert\(1\)>/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results img').length"), 0);
  assert.match(await page.text('#national-results'), /Producteur fictif.*Licence Ouverte 2.0/us);
  assert.match(await page.text('#national-results'), /15\/06\/2027 au 16\/06\/2027/u);
  assert.doesNotMatch(await page.text('#national-results'), /2027-02-29<->2027-03-01/u);
  assert.equal(await page.evaluate("document.querySelector('#national-results h3 a')"), null);
  assert.doesNotMatch(await page.text('#national-results'), /Voir la source/u);
  assert.match(await page.text('#national-results article .event-attribution'), /Producteur fictif.*Mise à jour.*Licence Ouverte 2.0/us);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article .event-attribution').length"), 4);
  assert.equal(await page.evaluate("document.querySelector('#national-results .result-credits')"), null);
  assert.match(await page.text('#national-status'), /65360/u);
  await page.evaluate("(() => { const input = document.getElementById('date-start'); input.value = '9999-12-30'; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
  assert.match(await page.text('#national-status'), /0 résultat\(s\).*filtre de dates/us);
  assert.match(await page.text('#national-status'), /Aucun événement affiché sur cette page : modifiez ou effacez les dates ; consultez les autres pages ; essayez une autre commune/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  await page.evaluate("(() => { const input = document.getElementById('date-start'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 4);
  assert.doesNotMatch(await page.text('#national-status'), /Aucun événement affiché/u);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), false);
  await page.evaluate(`(() => {
    document.getElementById('date-start').value = '2027-06-17';
    const end = document.getElementById('date-end');
    end.value = '2027-06-15';
    end.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.match(await page.text('#national-status'), /Vérifiez les dates/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), true);
  await page.evaluate(`(() => {
    const start = document.getElementById('date-start');
    start.value = '2027-06-15';
    start.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 3);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), false);
  await page.evaluate(`(() => {
    document.getElementById('date-start').value = '';
    const end = document.getElementById('date-end');
    end.value = '';
    end.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 4);
  await page.evaluate(`(() => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const toDateValue = date => date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
    document.getElementById('date-end').value = toDateValue(yesterday);
    document.getElementById('date-end').dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.match(await page.text('#national-status'), /date de fin est passée.*aujourd’hui/us);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), true);
  await page.evaluate(`(() => {
    const today = new Date();
    const end = document.getElementById('date-end');
    end.value = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    end.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.doesNotMatch(await page.text('#national-status'), /date de fin est passée/u);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), false);
  await page.evaluate("document.getElementById('date-start').value = '1900-01-01'");
  await page.click('#national-dates-clear');
  assert.deepEqual(await page.evaluate(`[
    document.getElementById('date-start').value, document.getElementById('date-end').value,
    document.getElementById('national-city').value
  ]`), ['', '', 'Saint-Martin']);
  assert.match(await page.text('#commune-selected'), /65360/u);
  assert.equal(await page.evaluate('window.publicRequests.length'), 2);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 4);
  await page.click('#national-next');
  await page.wait("document.getElementById('national-status').textContent.includes('Page 2')");
  await page.evaluate(`(() => {
    const end = document.getElementById('date-end');
    end.value = '1900-01-01';
    end.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  await page.click('#national-dates-clear');
  assert.match(await page.text('#national-status'), /Page 2/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 4);
  assert.equal(await page.evaluate('window.publicRequests.length'), 3);
  await page.select('#collectivite-source', 'clermont');
  await page.fill('#collectivite-city', 'Clermont-Ferrand');
  await page.click('#collectivite-form button');
  await page.wait("document.querySelectorAll('#collectivite-results article').length === 1");
  assert.equal(await page.evaluate("document.querySelector('#collectivite-results article summary .event-place').className"), 'event-place');
  assert.equal(await page.evaluate("document.querySelectorAll('#collectivite-results article .event-save').length"), 1);
  assert.equal(await page.evaluate("document.querySelector('#collectivite-results h3').textContent"), 'Marché exemple');
  assert.equal(await page.evaluate("document.querySelector('#collectivite-results details a').textContent"), 'Consulter la source');
  assert.doesNotMatch(await page.text('#collectivite-results'), /Voir la source/u);
  assert.match(await page.text('#collectivite-results article .event-attribution'), /Clermont Auvergne Volcans.*Mise à jour.*Licence Ouverte/u);
  assert.match(await page.text('#collectivite-results'), /Clermont Auvergne Volcans.*Licence Ouverte 2.0/us);
  await page.fill('#links-query', '973');
  assert.match(await page.text('#links-status'), /Guyane\. 3 lien/u);
  const outgoing = await page.evaluate('window.publicRequests');
  assert.deepEqual(outgoing.map(request => request.host), [
    'geo.api.gouv.fr', 'tabular-api.data.gouv.fr', 'tabular-api.data.gouv.fr', 'opendata.clermontmetropole.eu'
  ]);
  assert.ok(outgoing.every(request => request.method === 'GET' && request.credentials === 'omit' && request.referrerPolicy === 'no-referrer'));
  assert.ok(outgoing[1].query.includes('65360'));
  assert.ok(requests.every(request => request.method === 'GET' && (allowed.has(request.path) || request.path === '/favicon.ico')));
  await page.evaluate(`(() => {
    const now = new Date();
    const date = offset => {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    };
    const yesterday = date(-1), today = date(0), tomorrow = date(1);
    const base = ${JSON.stringify(national)};
    const local = ${JSON.stringify(collectiviteRecords.clermont)};
    window.fetch = async input => {
      const url = new URL(input);
      if (url.hostname === 'geo.api.gouv.fr') return new Response('[]');
      if (url.hostname === 'tabular-api.data.gouv.fr') return new Response(JSON.stringify({data: [
        {...base, Nom_du_POI: 'Sortie passée', Periodes_regroupees: yesterday + '<->' + yesterday},
        {...base, Nom_du_POI: 'Sortie du jour', Periodes_regroupees: today + '<->' + today},
        {...base, Nom_du_POI: 'Sortie future', Periodes_regroupees: tomorrow + '<->' + tomorrow},
        {...base, Nom_du_POI: 'Sortie en cours', Periodes_regroupees: yesterday + '<->' + tomorrow},
        {...base, Nom_du_POI: 'Dates répétées', Periodes_regroupees: yesterday + '<->' + yesterday + '|' + tomorrow + '<->' + tomorrow}
      ], meta: {total: 5}}));
      window.localWhere = url.searchParams.get('where');
      return new Response(JSON.stringify({total_count: 3, results: [
        {...local, nom: 'Manifestation passée', ouverture_datedebut: yesterday, ouverture_datefin: yesterday},
        {...local, nom: 'Manifestation en cours', ouverture_datedebut: yesterday, ouverture_datefin: today},
        {...local, nom: 'Manifestation future', ouverture_datedebut: tomorrow, ouverture_datefin: tomorrow}
      ]}));
    };
  })()`);
  await page.click('#national-submit');
  await page.wait("document.querySelector('#national-results').textContent.includes('Dates répétées')");
  assert.doesNotMatch(await page.text('#national-results'), /Sortie passée/u);
  assert.match(await page.text('#national-results'), /Sortie du jour/u);
  assert.match(await page.text('#national-results'), /Sortie future/u);
  assert.match(await page.text('#national-results'), /Sortie en cours/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 4);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results .date-heading').length"), 3);
  assert.equal(await page.evaluate(`(() => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const value = String(yesterday.getDate()).padStart(2, '0') + '/' +
      String(yesterday.getMonth() + 1).padStart(2, '0') + '/' + yesterday.getFullYear();
    const article = [...document.querySelectorAll('#national-results article')]
      .find(item => item.querySelector('h3').textContent === 'Dates répétées');
    return article.textContent.includes(value);
  })()`), false);
  await page.click('#national-dates-clear');
  assert.doesNotMatch(await page.text('#national-results'), /Sortie passée/u);
  await page.click('#collectivite-form button');
  await page.wait("document.querySelector('#collectivite-results').textContent.includes('Manifestation future')");
  assert.doesNotMatch(await page.text('#collectivite-results'), /Manifestation passée/u);
  assert.match(await page.text('#collectivite-results'), /Manifestation en cours/u);
  assert.match(await page.text('#collectivite-status'), /1 résultat\(s\) passé\(s\)/u);
  assert.match(await page.evaluate('window.localWhere'), /ouverture_datefin >= date'/u);
  await page.evaluate("window.fetch = async () => new Response('', { status: 503 })");
  await page.click('#national-submit');
  await page.wait("document.getElementById('national-status').textContent.includes('indisponible')");
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), true);

  await page.select('#commune-department', '');
  await page.fill('#national-city', 'Saint-Martin');
  await page.evaluate(`window.fetch = async input => new URL(input).hostname === 'geo.api.gouv.fr'
    ? new Response('[]') : new Response(JSON.stringify({data: [], meta: {total: 0}}))`);
  await page.click('#national-submit');
  await page.wait("document.getElementById('national-status').textContent.includes('Aucun événement affiché')");
  assert.match(await page.text('#national-status'), /essayez une autre commune, un autre type ou une autre distance/u);
  assert.doesNotMatch(await page.text('#national-status'), /autres pages|effacez les dates/u);
  await page.evaluate(`window.fetch = input => new URL(input).hostname === 'geo.api.gouv.fr'
    ? Promise.resolve(new Response('[]'))
    : new Promise(resolve => { window.finishOldNational = resolve; })`);
  await page.click('#national-submit');
  await page.wait("typeof window.finishOldNational === 'function'");
  await page.fill('#national-city', 'Paris');
  assert.match(await page.text('#national-status'), /critères ont changé/u);
  await page.evaluate(`window.finishOldNational(new Response(JSON.stringify({data: [${JSON.stringify(national)}], meta: {total: 1}})))`);
  await page.wait("!document.querySelector('#national-submit').disabled");
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), true);
  await page.evaluate(`window.fetch = async input => new URL(input).hostname === 'geo.api.gouv.fr'
    ? new Response('[]') : new Response(JSON.stringify({data: [
      {...${JSON.stringify(sourceRecord)}, Nom_du_POI: 'Événement parisien', Code_postal_et_commune: '75001#Paris'}
    ], meta: {total: 1}}))`);
  await page.click('#national-submit');
  await page.wait("document.querySelectorAll('#national-results article').length === 1");
  assert.match(await page.text('#national-results'), /Événement parisien/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#commune-results button').length"), 0);
  await page.fill('#national-city', 'Saint-Martin');
  await page.select('#commune-department', '65');
  await page.evaluate(`window.fetch = input => new URL(input).hostname === 'geo.api.gouv.fr'
    ? Promise.resolve(new Response(JSON.stringify([${JSON.stringify(communesFixture[1])}])))
    : new Promise((resolve, reject) => { window.failOldNational = reject; })`);
  await page.click('#national-submit');
  await page.wait("document.querySelectorAll('#commune-results button').length === 1");
  await page.wait("typeof window.failOldNational === 'function'");
  assert.match(await page.text('#national-status'), /Recherche sur DATAtourisme/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);

  await page.select('#national-type', 'brocante');
  await page.evaluate("window.failOldNational(new Error('Ancienne recherche indisponible'))");
  await page.wait("!document.querySelector('#national-submit').disabled");
  assert.match(await page.text('#national-status'), /critères ont changé/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);

  await page.evaluate('window.fetch = () => new Promise(resolve => { window.finishOldCollectivity = resolve; })');
  await page.click('#collectivite-form button');
  await page.wait("typeof window.finishOldCollectivity === 'function'");
  await page.select('#collectivite-source', 'paris');
  await page.fill('#collectivite-city', 'Paris');
  await page.evaluate(`window.finishOldCollectivity(new Response(JSON.stringify({total_count: 1, results: [${JSON.stringify(collectiviteRecords.clermont)}]})))`);
  await page.wait("!document.querySelector('#collectivite-form button').disabled");
  assert.match(await page.text('#collectivite-status'), /critères ont changé/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#collectivite-results article').length"), 0);
  assert.equal(await page.evaluate("document.getElementById('collectivite-pages').hidden"), true);
  await page.evaluate(`window.fetch = async () => new Response(JSON.stringify({total_count: 1, results: [${JSON.stringify(collectiviteRecords.paris)}]}))`);
  await page.click('#collectivite-form button');
  await page.wait("document.querySelectorAll('#collectivite-results article').length === 1");
  assert.match(await page.text('#collectivite-results'), /Vide-grenier exemple/u);
  await page.evaluate('window.fetch = () => new Promise((resolve, reject) => { window.failOldCollectivity = reject; })');
  await page.click('#collectivite-form button');
  await page.wait("typeof window.failOldCollectivity === 'function'");
  await page.select('#collectivite-type', 'brocante');
  await page.evaluate("window.failOldCollectivity(new Error('Ancienne recherche indisponible'))");
  await page.wait("!document.querySelector('#collectivite-form button').disabled");
  assert.match(await page.text('#collectivite-status'), /critères ont changé/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#collectivite-results article').length"), 0);

  await page.select('#national-type', 'tous');
  await page.select('#commune-department', '');
  await page.fill('#national-city', 'Saint-Martin');
  await page.evaluate(`window.pendingNational = []; window.fetch = (url, options) => new URL(url).hostname === 'geo.api.gouv.fr'
    ? Promise.resolve(new Response('[]')) : new Promise(resolve => {
    window.pendingNational.push({resolve, signal: options.signal});
  })`);
  await page.click('#national-submit');
  await page.wait('window.pendingNational.length === 1');
  await page.fill('#national-city', 'Paris');
  assert.equal(await page.evaluate("document.querySelector('#national-submit').disabled"), false);
  if (await page.evaluate("typeof AbortSignal.any === 'function'")) {
    assert.equal(await page.evaluate('window.pendingNational[0].signal.aborted'), true);
  }
  await page.click('#national-submit');
  await page.wait('window.pendingNational.length === 2');
  await page.evaluate(`(() => {
    const end = document.getElementById('date-end');
    end.value = '1900-01-01';
    end.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await page.click('#national-dates-clear');
  assert.equal(await page.evaluate("document.getElementById('date-end').value"), '');
  assert.equal(await page.evaluate('window.pendingNational.length'), 2);
  assert.equal(await page.evaluate("document.querySelector('#national-submit').disabled"), true);
  await page.evaluate(`window.pendingNational[0].resolve(new Response(JSON.stringify({data: [${JSON.stringify(national)}], meta: {total: 1}})))`);
  await page.evaluate('new Promise(resolve => setTimeout(resolve, 50))');
  assert.equal(await page.evaluate("document.querySelector('#national-submit').disabled"), true);
  assert.match(await page.text('#national-status'), /Recherche sur DATAtourisme/u);
  await page.evaluate(`window.pendingNational[1].resolve(new Response(JSON.stringify({data: [
    {...${JSON.stringify(sourceRecord)}, Nom_du_POI: 'Nouvelle recherche', Code_postal_et_commune: '75001#Paris'}
  ], meta: {total: 1}})))`);
  await page.wait("document.querySelectorAll('#national-results article').length === 1");
  assert.match(await page.text('#national-results'), /Nouvelle recherche/u);

  await page.select('#collectivite-type', 'tous');
  await page.evaluate(`window.pendingCollectivity = []; window.fetch = (url, options) => new Promise((resolve, reject) => {
    window.pendingCollectivity.push({resolve, reject, signal: options.signal});
  })`);
  await page.click('#collectivite-form button');
  await page.wait('window.pendingCollectivity.length === 1');
  await page.fill('#collectivite-city', 'Paris 2');
  assert.equal(await page.evaluate("document.querySelector('#collectivite-form button').disabled"), false);
  if (await page.evaluate("typeof AbortSignal.any === 'function'")) {
    assert.equal(await page.evaluate('window.pendingCollectivity[0].signal.aborted'), true);
  }
  await page.fill('#collectivite-city', 'Paris');
  await page.click('#collectivite-form button');
  await page.wait('window.pendingCollectivity.length === 2');
  await page.evaluate("window.pendingCollectivity[0].reject(new Error('Ancienne recherche indisponible'))");
  await page.evaluate('new Promise(resolve => setTimeout(resolve, 50))');
  assert.equal(await page.evaluate("document.querySelector('#collectivite-form button').disabled"), true);
  assert.match(await page.text('#collectivite-status'), /Recherche auprès de la collectivité/u);
  await page.evaluate(`window.pendingCollectivity[1].resolve(new Response(JSON.stringify({total_count: 1, results: [${JSON.stringify(collectiviteRecords.paris)}]})))`);
  await page.wait("document.querySelectorAll('#collectivite-results article').length === 1");
  assert.match(await page.text('#collectivite-results'), /Vide-grenier exemple/u);

  await page.fill('#national-city', 'Saint-Martin');
  await page.select('#commune-department', '65');
  await page.evaluate(`window.pendingCommunes = []; window.fetch = (url, options) => new Promise(resolve => {
    window.pendingCommunes.push({resolve, signal: options.signal});
  })`);
  await page.click('#national-submit');
  await page.wait('window.pendingCommunes.length === 1');
  assert.equal(await page.evaluate("document.getElementById('commune-department').disabled"), false);
  await page.select('#commune-department', '32');
  assert.equal(await page.evaluate("document.querySelector('#national-submit').disabled"), false);
  if (await page.evaluate("typeof AbortSignal.any === 'function'")) {
    assert.equal(await page.evaluate('window.pendingCommunes[0].signal.aborted'), true);
  }
  await page.click('#national-submit');
  await page.wait('window.pendingCommunes.length === 2');
  await page.evaluate(`window.pendingCommunes[0].resolve(new Response(JSON.stringify([${JSON.stringify(communesFixture[1])}])))`);
  await page.evaluate('new Promise(resolve => setTimeout(resolve, 50))');
  assert.equal(await page.evaluate("document.querySelector('#national-submit').disabled"), false);
  assert.match(await page.text('#commune-status'), /Recherche des communes/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#commune-results button').length"), 0);
  await page.evaluate(`window.pendingCommunes[1].resolve(new Response(JSON.stringify([${JSON.stringify(communesFixture[0])}])))`);
  await page.wait("document.querySelectorAll('#commune-results button').length === 1");
  assert.match(await page.text('#commune-results'), /32300.*Gers/u);
  assert.match(await page.text('#commune-selected'), /32300.*Gers/u);
  await page.fill('#national-city', 'Autre');
  await page.evaluate('window.fetch = () => new Promise((resolve, reject) => { window.failOldCommune = reject; })');
  await page.click('#national-submit');
  await page.wait("typeof window.failOldCommune === 'function'");
  await page.fill('#national-city', 'Paris');
  await page.evaluate("window.failOldCommune(new Error('Ancienne recherche indisponible'))");
  await page.evaluate('new Promise(resolve => setTimeout(resolve, 50))');
  assert.match(await page.text('#commune-status'), /critères ont changé/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#commune-results button').length"), 0);

  await page.evaluate(`window.fetch = async () => new Response(JSON.stringify({total_count: 1, results: [{
    ...${JSON.stringify(collectiviteRecords.paris)}, title: 'Horaire à vérifier',
    date_start: '2027-06-15T10:00:00+02:00', date_end: '2027-06-15T25:00:00+02:00'
  }]}))`);
  await page.click('#collectivite-form button');
  await page.wait("document.querySelector('#collectivite-results h3')?.textContent === 'Horaire à vérifier'");
  assert.equal(await page.text('#collectivite-results .date-label'), 'Dates multiples ou à vérifier');
  assert.match(await page.text('#collectivite-results'), /2027-06-15T25:00:00\+02:00/u);

  await page.fill('#national-city', 'Saint-Martin');
  await page.select('#commune-department', '65');
  await page.evaluate(`window.fetch = async input => new URL(input).hostname === 'geo.api.gouv.fr'
    ? new Response(JSON.stringify([${JSON.stringify(communesFixture[1])}]))
    : new Response(JSON.stringify({data: [], meta: {total: 0}}))`);
  await page.click('#national-submit');
  await page.wait("document.querySelectorAll('#commune-results button').length === 1");
  await page.wait("!document.querySelector('#national-submit').disabled");
  await page.evaluate(`window.originalAny = AbortSignal.any;
    window.originalTimeout = AbortSignal.timeout;
    window.originalSetTimeout = window.setTimeout;
    AbortSignal.any = undefined;
    AbortSignal.timeout = undefined;
    window.setTimeout = (callback, delay, ...args) => {
      if (delay === 12000) window.expireSource = callback;
      return window.originalSetTimeout(callback, delay, ...args);
    };
    window.fallbackRequests = [];
    window.fetch = (url, options) => new URL(url).hostname === 'geo.api.gouv.fr'
      ? Promise.resolve(new Response('[]')) : new Promise((resolve, reject) => {
      window.fallbackRequests.push(options.signal);
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    })`);
  await page.click('#national-submit');
  await page.wait('window.fallbackRequests.length === 1');
  await page.fill('#national-city', 'Paris');
  await page.select('#commune-department', '');
  assert.equal(await page.evaluate('window.fallbackRequests[0].aborted'), true);
  assert.match(await page.text('#national-status'), /critères ont changé/u);
  await page.click('#national-submit');
  await page.wait('window.fallbackRequests.length === 2');
  await page.evaluate('window.expireSource()');
  await page.wait("document.getElementById('national-status').textContent.includes('indisponible')");
  assert.equal(await page.evaluate('window.fallbackRequests[1].aborted'), true);
  assert.equal(await page.evaluate("document.querySelector('#national-submit').disabled"), false);
  await page.evaluate(`window.compatibilityRequests = [];
    window.fetch = async (input, options) => {
      const url = new URL(input);
      window.compatibilityRequests.push({host: url.hostname, credentials: options.credentials, redirect: options.redirect});
      if (url.hostname === 'tabular-api.data.gouv.fr') return new Response(JSON.stringify({data: [{
        ...${JSON.stringify(sourceRecord)}, Nom_du_POI: 'Recherche compatible', Code_postal_et_commune: '75001#Paris'
      }], meta: {total: 1}}));
      if (url.hostname === 'geo.api.gouv.fr') return new Response(JSON.stringify([${JSON.stringify(communesFixture[0])}]));
      if (url.hostname === 'opendata.paris.fr') return new Response(JSON.stringify({total_count: 1, results: [${JSON.stringify(collectiviteRecords.paris)}]}));
      throw new Error('Requête inattendue');
    }`);
  await page.click('#national-submit');
  await page.wait("document.querySelector('#national-results h3')?.textContent === 'Recherche compatible'");
  await page.fill('#national-city', 'Saint-Martin');
  await page.select('#commune-department', '32');
  await page.click('#national-submit');
  await page.wait("document.querySelectorAll('#commune-results button').length === 1");
  await page.click('#collectivite-form button');
  await page.wait("document.querySelector('#collectivite-results h3')?.textContent === 'Vide-grenier exemple'");
  const compatibilityRequests = await page.evaluate('window.compatibilityRequests');
  assert.deepEqual(compatibilityRequests.map(request => request.host),
    ['geo.api.gouv.fr', 'tabular-api.data.gouv.fr', 'geo.api.gouv.fr', 'tabular-api.data.gouv.fr', 'opendata.paris.fr']);
  assert.ok(compatibilityRequests.every(request => request.credentials === 'omit' && request.redirect === 'error'));
  await page.evaluate('AbortSignal.any = window.originalAny; AbortSignal.timeout = window.originalTimeout; window.setTimeout = window.originalSetTimeout');
});

const collectiviteRecords = {
  nantes: { nom: 'Brocante exemple', ville: 'Nantes', date: '2027-06-15', modification: '2026-12-01T10:00:00+00:00', lieu: 'Place', adresse: 'Nantes', lien_agenda: 'https://openagenda.com/fr/exemple/events/brocante' },
  paris: { title: 'Vide-grenier exemple', address_city: 'Paris', date_start: '2027-06-15T10:00:00+00:00', date_end: '2027-06-17T17:00:00+00:00', updated_at: '2026-12-02T10:00:00+00:00', address_name: 'Place', address_street: 'Paris', url: 'https://www.paris.fr/evenements/exemple' },
  bordeaux: { uid: '12345', title_fr: 'Rencontre exemple', location_city: 'Bordeaux', firstdate_begin: '2027-06-15T10:00:00+00:00', lastdate_end: '2027-06-17T17:00:00+00:00', updatedat: '2026-12-03T10:00:00+00:00', location_name: 'Place', location_address: 'Bordeaux', originagenda_title: 'Association exemple' },
  orleans: { uid: '12346', title_fr: 'Rencontre locale', location_city: 'Olivet', firstdate_begin: '2027-06-15T10:00:00+00:00', lastdate_end: '2027-06-17T17:00:00+00:00', updatedat: '2026-12-03T10:00:00+00:00', location_name: 'Place', location_address: 'Olivet', originagenda_title: 'Agenda exemple', canonicalurl: 'https://openagenda.com/orleans-metropole/events/exemple' },
  clermont: { id: '12345', nom: 'Marché exemple', localisation_adresse_commune_nom: 'Clermont-Ferrand', localisation_adresse_nomdulieu: 'Place', localisation_adresse_adresse1: 'Rue exemple', ouverture_datedebut: '2027-06-15', ouverture_datefin: '2027-06-17', gestion_datemodification: '2026-12-03', gestion_membreproprietaire_nom: 'Clermont Auvergne Volcans' },
  occitanie: { titre: 'Atelier village', commune: 'Canet', date_debut: '2027-06-15', date_fin: '2027-06-16', adresse: 'Place du village', url: 'https://www.laregion.fr/exemple' },
  frontonnais: { uid: '45678', title_fr: 'Fête du village', location_city: 'Fronton', firstdate_begin: '2027-06-15T10:00:00+00:00', lastdate_end: '2027-06-17T17:00:00+00:00', updatedat: '2026-12-03T10:00:00+00:00', location_name: 'Place', location_address: 'Fronton', originagenda_title: 'Association du village', canonicalurl: 'https://openagenda.com/frontonnais/events/exemple' },
  auterivain: { uid: '34567', title_fr: 'Concert au village', location_city: 'Cintegabelle', firstdate_begin: '2027-06-15T10:00:00+00:00', lastdate_end: '2027-06-17T17:00:00+00:00', updatedat: '2026-12-03T10:00:00+00:00', location_name: 'Place', location_address: 'Cintegabelle', originagenda_title: 'Mairie exemple', canonicalurl: 'https://openagenda.com/ccba/events/exemple' },
  hautegaronne: { uid: '98765', title_fr: 'Atelier culturel', location_city: 'Aurignac', firstdate_begin: '2027-06-15T10:00:00+00:00', lastdate_end: '2027-06-17T17:00:00+00:00', updatedat: '2026-12-03T10:00:00+00:00', location_name: 'Musée', location_address: 'Aurignac', originagenda_title: 'Musée exemple', canonicalurl: 'https://openagenda.com/cultures-haute-garonne/events/exemple' },
  paysdelaloire: { uid: '54321', title_fr: 'Concert exemple', location_city: 'Angers', firstdate_begin: '2027-06-15T10:00:00+00:00', lastdate_end: '2027-06-17T17:00:00+00:00', updatedat: '2026-12-03T10:00:00+00:00', location_name: 'Théâtre', location_address: 'Angers', origin_title: 'Agenda culturel exemple', canonicalurl: 'https://openagenda.com/pays-de-la-loire-culture-et-patrimoine/events/exemple' }
};

function mockedCollectivite(url, total = 26) {
  const source = url.hostname.includes('nantes') ? 'nantes' : url.hostname.includes('paris') ? 'paris' : url.hostname.includes('orleans') ? 'orleans' : url.hostname.includes('clermontmetropole') ? 'clermont' :
    url.hostname.includes('laregion') ? 'occitanie' : url.hostname.includes('haute-garonne') ? (url.pathname.includes('/evenements-publics/') ? 'hautegaronne' : url.pathname.includes('/agenda-du-bassin-auterivain/') ? 'auterivain' : 'frontonnais') :
    url.hostname.includes('paysdelaloire') ? 'paysdelaloire' : 'bordeaux';
  if (source === 'occitanie' && !url.pathname.endsWith('/records')) {
    return new Response(JSON.stringify({ metas: { default: { data_processed: '2026-12-03T08:00:00+00:00' } } }));
  }
  return new Response(JSON.stringify({ total_count: total, results: [collectiviteRecords[source]] }));
}

test('collectivity search limits requests and reports source errors', async t => {
  const queries = [];
  const f = await fixture(t, { fetchCollectivites: async url => {
    queries.push(url);
    return mockedCollectivite(url);
  } });
  const endpoint = `${f.base}/api/collectivites`;
  const headers = { 'Sec-Fetch-Site': 'same-origin' };
  assert.equal((await fetch(`${endpoint}?source=nantes&commune=Nantes`)).status, 403);
  for (const [source, city] of [['nantes', 'Nantes'], ['paris', 'Paris'], ['bordeaux', 'Bordeaux'], ['orleans', 'Olivet'], ['clermont', 'Clermont-Ferrand'], ['occitanie', 'Canet'], ['frontonnais', 'Fronton'], ['auterivain', 'Cintegabelle'], ['hautegaronne', 'Aurignac'], ['paysdelaloire', 'Angers']]) {
    const url = `${endpoint}?source=${source}&commune=${city}&type=brocante&page=2&upcoming=1`;
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.results.length, 1);
    assert.equal(body.results[0].commune, city);
    assert.equal(body.page, 2);
    const recordsQuery = queries.findLast(query => query.pathname.endsWith('/records'));
    assert.equal(recordsQuery.searchParams.get('offset'), '25');
    assert.match(recordsQuery.searchParams.get('where'), /brocante.*vide-grenier/u);
    assert.match(recordsQuery.searchParams.get('where'), />= date'\d{4}-\d{2}-\d{2}'/u);
    assert.match(recordsQuery.searchParams.get('order_by'), / ASC$/u);
    if (source === 'occitanie') {
      assert.equal(body.results[0].miseAJourDuJeu, true);
      assert.equal(body.results[0].miseAJour, '2026-12-03T08:00:00+00:00');
    }
  }
  assert.equal((await fetch(`${endpoint}?source=paris&commune=Paris%22%29&page=1`, { headers })).status, 400);
  assert.equal((await fetch(`${endpoint}?source=autre&commune=Paris`, { headers })).status, 400);
  assert.equal((await fetch(`${endpoint}?source=paris&commune=Paris&page=101`, { headers })).status, 400);
  assert.equal((await fetch(`${endpoint}?source=paris&commune=Paris&upcoming=maybe`, { headers })).status, 400);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
  const bad = await fixture(t, { fetchCollectivites: async () => new Response('indisponible', { status: 503 }) });
  assert.equal((await fetch(`${bad.base}/api/collectivites?source=paris&commune=Paris`, { headers })).status, 502);
});

test('collectivity results use safe links and exclude incomplete records', async t => {
  const f = await fixture(t, { fetchCollectivites: async () => new Response(JSON.stringify({
    total_count: 2,
    results: [{ ...collectiviteRecords.paris, url: 'javascript:alert(1)' }, { ...collectiviteRecords.paris, updated_at: '' }]
  })) });
  const response = await fetch(`${f.base}/api/collectivites?source=paris&commune=Paris`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
  const body = await response.json();
  assert.equal(body.ignored, 1);
  assert.equal(body.results[0].lien, 'https://opendata.paris.fr/explore/dataset/que-faire-a-paris-/');
});

test('Pays de la Loire results preserve attribution and reject unsafe or incomplete records', async t => {
  const f = await fixture(t, { fetchCollectivites: async () => new Response(JSON.stringify({
    total_count: 3,
    results: [collectiviteRecords.paysdelaloire,
      { ...collectiviteRecords.paysdelaloire, canonicalurl: 'javascript:alert(1)' },
      { ...collectiviteRecords.paysdelaloire, origin_title: '' }]
  })) });
  const response = await fetch(`${f.base}/api/collectivites?source=paysdelaloire&commune=Angers`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ignored, 1);
  assert.equal(body.results[0].auteur, 'Agenda culturel exemple');
  assert.equal(body.results[0].lien, collectiviteRecords.paysdelaloire.canonicalurl);
  assert.match(body.results[1].lien, /^https:\/\/data\.paysdelaloire\.fr\/explore\/dataset\//u);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
});

test('Haute-Garonne results preserve attribution and reject unsafe or incomplete records', async t => {
  const f = await fixture(t, { fetchCollectivites: async () => new Response(JSON.stringify({
    total_count: 3,
    results: [collectiviteRecords.hautegaronne,
      { ...collectiviteRecords.hautegaronne, canonicalurl: 'https://openagenda.com.evil.example/' },
      { ...collectiviteRecords.hautegaronne, originagenda_title: '' }]
  })) });
  const response = await fetch(`${f.base}/api/collectivites?source=hautegaronne&commune=Aurignac`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ignored, 1);
  assert.equal(body.results[0].auteur, 'Musée exemple');
  assert.equal(body.results[0].lien, collectiviteRecords.hautegaronne.canonicalurl);
  assert.match(body.results[1].lien, /^https:\/\/data\.haute-garonne\.fr\/explore\/dataset\/evenements-publics\//u);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
});

test('Bassin Auterivain results preserve attribution and reject unsafe or incomplete records', async t => {
  const f = await fixture(t, { fetchCollectivites: async () => new Response(JSON.stringify({
    total_count: 3,
    results: [collectiviteRecords.auterivain,
      { ...collectiviteRecords.auterivain, canonicalurl: 'javascript:alert(1)' },
      { ...collectiviteRecords.auterivain, updatedat: '' }]
  })) });
  const response = await fetch(`${f.base}/api/collectivites?source=auterivain&commune=Cintegabelle`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ignored, 1);
  assert.equal(body.results[0].auteur, 'Mairie exemple');
  assert.equal(body.results[0].lien, collectiviteRecords.auterivain.canonicalurl);
  assert.match(body.results[1].lien, /^https:\/\/data\.haute-garonne\.fr\/explore\/dataset\/agenda-du-bassin-auterivain\//u);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
});

test('Orleans results preserve attribution and reject unsafe or incomplete records', async t => {
  const f = await fixture(t, { fetchCollectivites: async () => new Response(JSON.stringify({
    total_count: 3,
    results: [collectiviteRecords.orleans,
      { ...collectiviteRecords.orleans, canonicalurl: 'https://openagenda.com.evil.example/' },
      { ...collectiviteRecords.orleans, originagenda_title: '' }]
  })) });
  const response = await fetch(`${f.base}/api/collectivites?source=orleans&commune=Olivet`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ignored, 1);
  assert.equal(body.results[0].auteur, 'Agenda exemple');
  assert.equal(body.results[0].lien, collectiviteRecords.orleans.canonicalurl);
  assert.match(body.results[1].lien, /^https:\/\/data\.orleans-metropole\.fr\/explore\/dataset\/agenda-orleans-metropole\//u);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
});

test('regional results are rejected when the dataset update date is missing', async t => {
  const f = await fixture(t, { fetchCollectivites: async url => url.pathname.endsWith('/records')
    ? new Response(JSON.stringify({ total_count: 1, results: [collectiviteRecords.occitanie] }))
    : new Response(JSON.stringify({ metas: { default: {} } })) });
  const response = await fetch(`${f.base}/api/collectivites?source=occitanie&commune=Canet`, {
    headers: { 'Sec-Fetch-Site': 'same-origin' }
  });
  assert.equal(response.status, 502);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
});

test('Clermont results retain attribution and exclude incomplete records', async t => {
  const f = await fixture(t, { fetchCollectivites: async () => new Response(JSON.stringify({
    total_count: 3,
    results: [collectiviteRecords.clermont,
      { ...collectiviteRecords.clermont, id: 'javascript:alert(1)' },
      { ...collectiviteRecords.clermont, gestion_membreproprietaire_nom: '' }]
  })) });
  const response = await fetch(`${f.base}/api/collectivites?source=clermont&commune=Clermont-Ferrand`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ignored, 1);
  assert.equal(body.results[0].auteur, 'Clermont Auvergne Volcans');
  assert.equal(body.results[0].miseAJour, '2026-12-03');
  assert.match(body.results[0].lien, /^https:\/\/opendata\.clermontmetropole\.eu\/explore\/dataset\/agenda-vcf\/\?refine\.id=12345$/u);
  assert.equal(body.results[1].lien, 'https://opendata.clermontmetropole.eu/explore/dataset/agenda-vcf/');
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
});

test('browser searches each municipal source without saving results', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t, { fetchCollectivites: async url => mockedCollectivite(url) });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(f.base, "document.readyState === 'complete' && document.getElementById('status').textContent.includes('Aucun')");
  // Keep the previous result's smooth scroll from moving the next click target.
  await page.reduceMotion();
  for (const [source, city, title, license] of [
    ['nantes', 'Nantes', 'Brocante exemple', 'Licence Ouverte 2.0'],
    ['paris', 'Paris', 'Vide-grenier exemple', 'ODbL'],
    ['bordeaux', 'Bordeaux', 'Rencontre exemple', 'Licence Ouverte'],
    ['orleans', 'Olivet', 'Rencontre locale', 'Licence Ouverte 2.0'],
    ['clermont', 'Clermont-Ferrand', 'Marché exemple', 'Licence Ouverte 2.0'],
    ['occitanie', 'Canet', 'Atelier village', 'Licence Ouverte 2.0'],
    ['auterivain', 'Cintegabelle', 'Concert au village', 'Licence Ouverte 2.0'],
    ['hautegaronne', 'Aurignac', 'Atelier culturel', 'Licence Ouverte 2.0'],
    ['paysdelaloire', 'Angers', 'Concert exemple', 'Licence Ouverte 2.0'],
    ['frontonnais', 'Fronton', 'Fête du village', 'Licence Ouverte 2.0']
  ]) {
    await page.select('#collectivite-source', source);
    await page.fill('#collectivite-commune', city);
    await page.click('#collectivite-submit');
    await page.wait(`document.querySelector('#collectivite-results h3')?.textContent === ${JSON.stringify(title)}`);
    assert.equal(await page.evaluate("document.querySelector('#collectivite-results article').firstElementChild.className"), 'event-place');
    assert.equal(await page.evaluate("document.querySelector('#collectivite-results h3 a').target"), '_blank');
    assert.doesNotMatch(await page.text('#collectivite-results'), /Voir la source/u);
    assert.ok((await page.text('#collectivite-results')).includes(license));
    assert.equal(await page.evaluate("document.querySelectorAll('#collectivite-results button').length"), 0);
    if (source !== 'nantes') assert.match(await page.text('#collectivite-results'), /dates intermédiaires sont à vérifier/u);
    if (source === 'occitanie') assert.match(await page.text('#collectivite-results'), /Mise à jour du jeu/u);
  }
  assert.match(await page.text('#collectivite-results'), /Association du village.*Frontonnais/u);
  await page.click('#collectivite-next');
  await page.wait("document.getElementById('collectivite-status').textContent.includes('Page 2')");
  assert.equal(await page.evaluate("document.getElementById('collectivite-next').disabled"), true);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
});

test('local browser groups saved and source results by their exact day', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t, { fetchDatatourisme: async () => new Response(JSON.stringify({
    data: [
      { ...sourceRecord, Nom_du_POI: 'Période', Periodes_regroupees: '2027-06-15<->2027-06-16' },
      { ...sourceRecord, Nom_du_POI: 'Jour unique', Periodes_regroupees: '2027-06-15<->2027-06-15' },
      { ...sourceRecord, Nom_du_POI: 'Date inconnue', Periodes_regroupees: 'inconnue' }
    ], meta: { total: 3 }
  })) });
  await fs.writeFile(f.file, JSON.stringify([
    { ...example, titre: 'Deuxième jour', date: '2027-06-16' },
    { ...example, titre: 'Premier jour', date: '2027-06-15' }
  ]));
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(f.base, "document.querySelectorAll('#results article').length === 2");
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#results .date-heading')].map(e => e.textContent)"),
    ['mardi 15 juin 2027', 'mercredi 16 juin 2027']);
  assert.equal(await page.evaluate("document.querySelector('#results article').firstElementChild.textContent"), example.commune);
  await page.fill('#source-commune', 'Ville-exemple');
  await page.click('#source-submit');
  await page.wait("document.querySelectorAll('#source-results article').length === 3");
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#source-results .date-heading')].map(e => e.textContent)"),
    ['mardi 15 juin 2027', 'Dates multiples ou à vérifier']);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#source-results article h3')].map(e => e.textContent)"),
    ['Jour unique', 'Période', 'Date inconnue']);
  assert.equal(await page.evaluate("document.querySelector('#source-results article').firstElementChild.className"), 'event-place');
  assert.equal(await page.evaluate("document.querySelector('#source-results h3 a').href"), sourceRecord.URI_ID_du_POI);
  assert.doesNotMatch(await page.text('#source-results'), /Voir la source/u);
  assert.match(await page.text('#source-results article .event-attribution'), /Producteur fictif.*Mise à jour.*Licence Ouverte/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#source-results article .event-attribution').length"), 3);
  assert.equal(await page.evaluate("document.querySelector('#source-results .result-credits')"), null);
  assert.equal(await page.evaluate("document.querySelector('#source-results article:last-of-type button').disabled"), true);
});

test('browser prepares an import without overwriting drafts and keeps attribution after editing', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t, { fetchDatatourisme: async () => new Response(JSON.stringify({
    data: [
      { ...sourceRecord, Periodes_regroupees: provenance.periodes, Adresse_postale: '' },
      { ...sourceRecord, Nom_du_POI: 'Date inconnue', Periodes_regroupees: 'date inconnue' }
    ], meta: { total: 2 }
  })) });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(f.base, "document.readyState === 'complete' && document.getElementById('status').textContent.includes('Aucun')");
  await page.fill('#source-commune', 'Ville-exemple');
  await page.click('#source-submit');
  await page.wait("document.querySelectorAll('#source-results article').length === 2");
  assert.equal(await page.evaluate("document.querySelector('#source-results article:nth-of-type(2) button').disabled"), true);
  await page.fill('#titre', 'Saisie à conserver');
  await page.evaluate('window.confirm = () => false');
  await page.click('#source-results article:first-of-type button');
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie à conserver');
  await page.evaluate('window.confirm = () => true');
  await page.click('#source-results article:first-of-type button');
  assert.equal(await page.evaluate("document.getElementById('date').value"), '');
  assert.equal(await page.evaluate("document.getElementById('lieu').value"), '');
  assert.match(await page.text('#prepared-source'), /Producteur fictif.*Licence Ouverte 2.0.*2027-07-01/u);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
  await page.fill('#lieu', 'Lieu vérifié');
  await page.evaluate("document.getElementById('date').value = '2027-06-17'");
  await page.click('#save-event');
  assert.match(await page.text('#save-status'), /date comprise/u);
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
  await page.evaluate("document.getElementById('date').value = '2027-07-01'");
  await page.click('#save-event');
  await page.wait("document.getElementById('save-status').textContent.includes('enregistré')");
  let saved = JSON.parse(await fs.readFile(f.file, 'utf8'));
  assert.deepEqual(saved[0].source, provenance);
  assert.match(await page.text('#results'), /Producteur fictif.*2026-12-01.*Licence Ouverte 2.0/u);
  assert.equal(await page.evaluate("document.querySelector('#results h3 a').href"), provenance.url);
  assert.doesNotMatch(await page.text('#results'), /Voir la source/u);
  assert.match(await page.text('#results article .event-attribution'), /Producteur fictif.*Mise à jour.*Licence Ouverte/u);
  await page.click('#results article button:first-child');
  await page.fill('#titre', 'Événement vérifié');
  await page.click('#save-event');
  await page.wait("document.querySelector('#results h3')?.textContent === 'Événement vérifié'");
  saved = JSON.parse(await fs.readFile(f.file, 'utf8'));
  assert.deepEqual(saved[0].source, provenance);
  await page.click('#reload');
  await page.wait("document.querySelector('#results h3')?.textContent === 'Événement vérifié'");
  assert.match(await page.text('#results'), /Producteur fictif.*Licence Ouverte 2.0/u);
  await page.click('#source-results article:first-of-type button');
  await page.fill('#lieu', 'Lieu conservé');
  await page.evaluate("document.getElementById('date').value = '2027-06-15'");
  await fs.writeFile(f.file, JSON.stringify(saved, null, 2));
  await page.click('#save-event');
  await page.wait("document.getElementById('save-status').textContent.includes('liste a changé')");
  assert.equal(await page.evaluate("document.getElementById('lieu').value"), 'Lieu conservé');
  assert.match(await page.text('#prepared-source'), /Producteur fictif/u);
});

test('local browser displays open data attribution without saving it', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t, { fetchDatatourisme: async url => {
    assert.equal(url.searchParams.get('or'), '(Categories_de_POI__contains.GarageSale,Categories_de_POI__contains.BricABrac)');
    const page = Number(url.searchParams.get('page'));
    const records = [{ ...sourceRecord, Nom_du_POI: `Exemple page ${page}`, Periodes_regroupees: '2999-06-15<->2999-06-16' }];
    if (page === 1) records.push(
      { ...sourceRecord, Nom_du_POI: 'Exemple passé', Periodes_regroupees: '1900-01-01<->1900-01-02' },
      { ...sourceRecord, Nom_du_POI: 'Date inconnue', Periodes_regroupees: 'date inconnue' }
    );
    return new Response(JSON.stringify({
      data: records,
      meta: { total: 26 }
    }));
  } });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(f.base, "document.readyState === 'complete' && document.getElementById('status').textContent.includes('Aucun')");
  assert.equal(await page.evaluate("getComputedStyle(document.getElementById('source-pages')).display"), 'none');
  await page.fill('#source-commune', 'Ville-exemple');
  await page.select('#source-type', 'brocante');
  await page.click('#source-submit');
  await page.wait("document.querySelector('#source-results h3')?.textContent === 'Exemple page 1'");
  assert.match(await page.text('#source-results'), /Producteur fictif.*2026-12-01.*Licence Ouverte/u);
  assert.match(await page.text('#source-results'), /Place fictive.*15\/06\/2999 au 16\/06\/2999/u);
  assert.equal(await page.evaluate("document.querySelector('#source-results a').href"), sourceRecord.URI_ID_du_POI);
  assert.equal(await page.evaluate("document.querySelectorAll('#source-results article').length"), 3);
  await page.check('#source-upcoming');
  assert.equal(await page.evaluate("document.querySelectorAll('#source-results article').length"), 1);
  assert.match(await page.text('#source-status'), /dates non interprétables/u);
  await page.click('#source-upcoming');
  assert.equal(await page.evaluate("document.querySelectorAll('#source-results article').length"), 3);
  const setDate = async (id, value) => page.evaluate(`(() => {
    const input = document.getElementById(${JSON.stringify(id)});
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await setDate('source-date-start', '2999-06-16');
  await setDate('source-date-end', '2999-06-16');
  assert.equal(await page.evaluate("document.querySelectorAll('#source-results article').length"), 1);
  assert.match(await page.text('#source-status'), /dates non interprétables/u);
  await setDate('source-date-start', '2999-06-17');
  assert.equal(await page.evaluate("document.querySelectorAll('#source-results article').length"), 0);
  assert.match(await page.text('#source-status'), /date de début/u);
  await setDate('source-date-end', '');
  assert.equal(await page.evaluate("document.querySelectorAll('#source-results article').length"), 0);
  await setDate('source-date-start', '');
  await setDate('source-date-end', '1900-01-02');
  assert.equal(await page.text('#source-results h3'), 'Exemple passé');
  await page.check('#source-upcoming');
  assert.equal(await page.evaluate("document.querySelectorAll('#source-results article').length"), 0);
  await page.click('#source-upcoming');
  await setDate('source-date-end', '');
  assert.equal(await page.evaluate("document.querySelectorAll('#source-results article').length"), 3);
  assert.deepEqual(await page.evaluate("weekendDates(new Date(2026, 11, 31))"), ['2027-01-02', '2027-01-03']);
  assert.deepEqual(await page.evaluate("weekendDates(new Date(2027, 0, 3))"), ['2027-01-02', '2027-01-03']);
  assert.deepEqual(await page.evaluate("weekendDates(new Date(2028, 1, 28))"), ['2028-03-04', '2028-03-05']);
  await page.fill('#titre', 'Saisie conservée');
  await page.click('#source-today');
  assert.deepEqual(await page.evaluate("[sourceDateStart.value, sourceDateEnd.value]"), await page.evaluate("[localDate(new Date()), localDate(new Date())]"));
  await page.click('#source-weekend');
  assert.deepEqual(await page.evaluate("[sourceDateStart.value, sourceDateEnd.value]"), await page.evaluate("weekendDates(new Date())"));
  await page.check('#source-upcoming');
  await page.click('#source-clear-dates');
  assert.deepEqual(await page.evaluate("[sourceDateStart.value, sourceDateEnd.value, sourceUpcoming.checked]"), ['', '', true]);
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  await page.click('#source-upcoming');
  await page.click('#source-next');
  await page.wait("document.querySelector('#source-results h3')?.textContent === 'Exemple page 2'");
  assert.equal(await page.evaluate("document.getElementById('source-next').disabled"), true);
  await page.click('#source-previous');
  await page.wait("document.querySelector('#source-results h3')?.textContent === 'Exemple page 1'");
  assert.equal(await fs.readFile(f.file, 'utf8'), '[]');
});

test('local browser searches, handles errors and recovers after refresh', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file, JSON.stringify([example]));
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(f.base, "document.readyState === 'complete' && document.querySelectorAll('#results article').length === 1");
  assert.equal(await page.text('#results h3'), example.titre);
  assert.equal(await page.evaluate("!!document.querySelector('#results img')"), false);
  await page.fill('#commune', 'EPINAY');
  await page.select('#categorie', 'atelier');
  await page.click('#search button[type=submit]');
  assert.equal(await page.evaluate("document.querySelectorAll('#results article').length"), 1);
  await page.fill('#commune', 'autre');
  await page.click('#search button[type=submit]');
  assert.equal(await page.evaluate("document.querySelectorAll('#results article').length"), 0);
  await page.click('#search button[type=reset]');
  assert.equal(await page.evaluate("document.querySelectorAll('#results article').length"), 1);
  await page.viewport(320, 720);
  assert.equal(await page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);

  await fs.writeFile(f.file, '{');
  await page.click('#reload');
  await page.wait("document.getElementById('status').textContent.includes('Impossible')");
  assert.equal(await page.evaluate("document.querySelectorAll('#results article').length"), 0);
  await fs.writeFile(f.file, '[]');
  await page.click('#reload');
  await page.wait("document.getElementById('status').textContent.includes('Aucun')");
  await page.fill('#titre', 'Atelier test');
  await page.fill('#event-commune', 'Ville-exemple');
  await page.select('#event-categorie', 'atelier');
  await page.evaluate("document.getElementById('date').value = '2027-06-15'");
  await page.fill('#lieu', 'Lieu fictif');
  await page.fill('#description', 'Événement fictif');
  await page.click('#save-event');
  await page.wait("document.getElementById('save-status').textContent.includes('enregistré')");
  assert.equal(JSON.parse(await fs.readFile(f.file, 'utf8'))[0].titre, 'Atelier test');
  assert.equal(await page.text('#results h3'), 'Atelier test');

  await page.fill('#titre', 'Saisie conservée');
  await page.fill('#event-commune', 'Ville-exemple');
  await page.select('#event-categorie', 'atelier');
  await page.evaluate("document.getElementById('date').value = '2027-06-15'");
  await page.fill('#lieu', 'Lieu fictif');
  await page.fill('#description', 'Événement fictif');
  await fs.writeFile(f.file, '[]');
  await page.click('#save-event');
  await page.wait("document.getElementById('save-status').textContent.includes('liste a changé')");
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  assert.equal(await page.evaluate("document.getElementById('save-event').disabled"), true);
});

test('local browser filters event dates without changing saved events or drafts', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t);
  const events = [
    { ...example, titre: 'Passé', date: '1900-01-01' },
    { ...example, titre: 'Premier', date: '2999-06-15' },
    { ...example, titre: 'Second', date: '2999-06-16' }
  ];
  await fs.writeFile(f.file, JSON.stringify(events));
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(f.base, "document.readyState === 'complete' && document.querySelectorAll('#results article').length === 3");
  await page.fill('#titre', 'Saisie conservée');
  await page.evaluate("document.getElementById('local-date-start').value = '2999-06-15'; document.getElementById('local-date-end').value = '2999-06-15'");
  await page.click('#search button[type=submit]');
  assert.equal(await page.text('#results h3'), 'Premier');
  assert.equal(await page.evaluate("document.querySelectorAll('#results article').length"), 1);
  await page.evaluate("document.getElementById('local-date-start').value = '2999-06-16'");
  await page.click('#search button[type=submit]');
  assert.match(await page.text('#status'), /date de début/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#results article').length"), 0);
  await page.click('#search button[type=reset]');
  await page.check('#local-upcoming');
  await page.click('#search button[type=submit]');
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#results h3')].map(e => e.textContent)"), ['Premier', 'Second']);
  await page.evaluate("document.getElementById('local-date-end').value = '1900-01-01'");
  await page.click('#search button[type=submit]');
  assert.equal(await page.evaluate("document.querySelectorAll('#results article').length"), 0);
  await page.click('#search button[type=reset]');
  assert.equal(await page.evaluate("document.getElementById('local-upcoming').checked"), false);
  assert.equal(await page.evaluate("document.getElementById('local-date-end').value"), '');
  assert.equal(await page.evaluate("document.querySelectorAll('#results article').length"), 3);
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), events);
});

test('local browser can edit, cancel and confirm deletion of local events', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file, JSON.stringify([{ ...example, titre: 'Premier' }, { ...example, titre: 'Second', date: '2027-06-16' }]));
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(f.base, "document.readyState === 'complete' && document.querySelectorAll('#results article').length === 2");
  await page.click('#results article:first-of-type button:first-child');
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Premier');
  await page.fill('#titre', 'Modifié');
  await page.click('#save-event');
  await page.wait("document.querySelector('#results h3')?.textContent === 'Modifié'");
  await page.click('#results article:first-of-type button:first-child');
  await page.fill('#titre', 'Ne pas conserver');
  await page.click('#cancel-edit');
  assert.equal(await page.text('#results h3'), 'Modifié');
  await page.click('#results article:first-of-type button:nth-child(2)');
  await page.wait("document.querySelectorAll('#results article').length === 1");
  const saved = JSON.parse(await fs.readFile(f.file, 'utf8'));
  assert.deepEqual(saved.map(item => item.titre), ['Second']);
});
