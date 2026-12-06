const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { createServer, prepareData, validateEvents } = require('../serveur');
const { readJson, fetchJson } = require('../read-json');
const { periodDay, formatPeriods, boundsDay, groupByDay, dayLabel } = require('../periodes');
const { browserPath, launchBrowser } = require('../../entraide-independante/test/browser-driver');

const example = {
  titre: '<img src=x onerror=alert(1)>',
  commune: 'Épinay-exemple',
  categorie: 'atelier',
  date: '2027-06-15',
  lieu: 'Lieu fictif',
  description: 'Exemple fictif'
};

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
  assert.equal(body.nonMatching, 2);
  assert.equal((await fetch(`${url}&postal=32300`, { headers })).status, 400);
  assert.equal((await fetch(`${f.base}/api/datatourisme?commune=Saint-Martin&postal=6536`, { headers })).status, 400);
});

test('browser can select a village without overwriting an event draft', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const requests = [];
  const communeRequests = [];
  const f = await fixture(t, {
    fetchCommunes: async url => {
      communeRequests.push(url.searchParams.get('codeDepartement'));
      return new Response(JSON.stringify(communesFixture));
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
  assert.equal(await page.evaluate("document.querySelectorAll('section[aria-labelledby=\"titre-autres-agendas\"] a[target=\"_blank\"][rel=\"noopener noreferrer\"]').length"), 150);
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
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group').length"), 24);
  assert.equal(await page.evaluate("[...document.querySelectorAll('.agenda-links-group')].find(group => group.querySelector('h3').textContent === 'Occitanie').contains(document.querySelector('a[href=\"https://www.lozere-tourisme.com/agenda-evenements/agenda/\"]'))"), true);
  await page.fill('#titre', 'Saisie conservée');
  assert.equal(await page.evaluate("document.querySelectorAll('#agenda-links-group option').length"), 25);
  await page.select('#agenda-links-group', 'Guadeloupe');
  assert.match(await page.text('#agenda-links-status'), /^3 liens correspondants\.$/u);
  assert.match(await page.text('.agenda-links-group:not([hidden])'), /Marie-Galante/u);
  await page.select('#agenda-links-group', 'La Réunion');
  assert.match(await page.text('#agenda-links-status'), /^4 liens correspondants\.$/u);
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group:not([hidden])').length"), 1);
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  await page.select('#agenda-links-group', 'Occitanie');
  assert.match(await page.text('#agenda-links-status'), /^16 liens correspondants\.$/u);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), 'Occitanie');
  assert.match(await page.text('.agenda-links-group:not([hidden])'), /Lozère/u);
  await page.select('#agenda-links-group', '');
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group li:not([hidden])').length"), 150);
  assert.equal(await page.text('#agenda-links-status'), '150 liens affichés.');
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
  assert.match(await page.text('#agenda-links-status'), /^2 liens correspondants\.$/u);
  await page.fill('#agenda-links-query', 'indre');
  assert.match(await page.text('#agenda-links-status'), /^2 liens correspondants\.$/u);
  await page.fill('#agenda-links-query', '63');
  assert.match(await page.text('#agenda-links-status'), /^Département : Puy-de-Dôme\. 1 lien correspondant\.$/u);
  assert.match(await page.text('.agenda-links-group li:not([hidden])'), /Puy-de-Dôme/u);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), '63');
  for (const [code, city] of [['12', 'Terres d’Aveyron'], ['19', 'Terres de Corrèze'], ['26', 'Bésayes'], ['56', 'Saint-Barthélemy'], ['59', 'Bachy'], ['69', 'Vaugneray'], ['84', 'Saint-Saturnin-lès-Avignon']]) {
    await page.fill('#agenda-links-query', code);
    assert.ok((await page.text('.agenda-links-group:not([hidden])')).includes(city));
  }
  await page.fill('#agenda-links-query', '01');
  assert.match(await page.text('#agenda-links-status'), /^Département : Ain\. 1 lien correspondant\.$/u);
  await page.fill('#agenda-links-query', '42');
  assert.match(await page.text('#agenda-links-status'), /^Département : Loire\. 1 lien correspondant\.$/u);
  assert.match(await page.text('.agenda-links-group li:not([hidden])'), /^Loire :/u);
  await page.fill('#agenda-links-query', '21');
  assert.match(await page.text('#agenda-links-status'), /^Département : Côte-d'Or\. 3 liens correspondants\.$/u);
  assert.equal(await page.evaluate("[...document.querySelectorAll('.agenda-links-group li:not([hidden])')].some(item => item.textContent.includes('Dijon'))"), true);
  for (const code of ['67', '68']) {
    await page.fill('#agenda-links-query', code);
    assert.match(await page.text('.agenda-links-group li:not([hidden])'), /Alsace, Bas-Rhin et Haut-Rhin/u);
  }
  for (const [code, name] of [['25', 'Doubs'], ['39', 'Jura'], ['70', 'Haute-Saône'], ['90', 'Territoire de Belfort']]) {
    await page.fill('#agenda-links-query', code);
    assert.match(await page.text('#agenda-links-status'), /1 lien correspondant\.$/u);
    assert.ok((await page.text('.agenda-links-group li:not([hidden])')).includes(name));
  }
  await page.fill('#agenda-links-query', '59');
  assert.match(await page.text('#agenda-links-status'), /3 liens correspondants\.$/u);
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
  assert.match(await page.text('#agenda-links-status'), /^Département : Guyane\. 2 liens correspondants\.$/u);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-group').value"), 'Guyane');
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  await page.fill('#agenda-links-query', 'territoire inconnu');
  assert.match(await page.text('#agenda-links-status'), /Aucun lien/u);
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group:not([hidden])').length"), 0);
  await page.click('#agenda-links-filter button[type=reset]');
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group li:not([hidden])').length"), 150);
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-group').value"), '');
  assert.equal(await page.text('#agenda-links-status'), '150 liens affichés.');
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  await page.click('.commune-help summary');
  await page.fill('#commune-finder-query', 'Saint-Martin');
  assert.equal(await page.evaluate("document.querySelectorAll('#commune-finder-department option').length"), 102);
  assert.match(await page.evaluate("document.querySelector('#commune-finder-department option[value=\"2A\"]').textContent"), /Corse-du-Sud/u);
  assert.match(await page.evaluate("document.querySelector('#commune-finder-department option[value=\"976\"]').textContent"), /Mayotte/u);
  await page.select('#commune-finder-department', '65');
  await page.click('#commune-finder-submit');
  await page.wait("document.querySelectorAll('#commune-finder-results button').length === 1");
  assert.deepEqual(communeRequests, ['65']);
  await page.click('#commune-finder-results button:first-child');
  assert.match(await page.text('#commune-selected'), /65360.*Hautes-Pyrénées/u);
  assert.match(await page.text('#commune-selected'), /raccourci vers les liens du département/u);
  assert.equal(await page.evaluate("document.getElementById('commune-agenda-links').hidden"), false);
  assert.equal(await page.evaluate("document.getElementById('commune-agenda-links-help').hidden"), false);
  await page.evaluate("window.confirm = () => { throw new Error('Confirmation inattendue'); }");
  await page.click('#commune-agenda-links');
  await page.click('#commune-agenda-links');
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), '65');
  await page.click('#agenda-links-restore');
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), '');
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group li:not([hidden])').length"), 150);
  assert.equal(await page.text('#agenda-links-status'), '150 liens affichés.');
  await page.fill('#agenda-links-query', 'Jura');
  await page.evaluate('window.confirm = () => false');
  await page.click('#commune-agenda-links');
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), 'Jura');
  assert.match(await page.text('#agenda-links-status'), /^1 lien correspondant\.$/u);
  assert.equal(await page.evaluate("document.getElementById('agenda-links-restore').hidden"), true);
  await page.evaluate('window.confirm = () => true');
  await page.click('#commune-agenda-links');
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), '65');
  assert.match(await page.text('#agenda-links-status'), /^Département : Hautes-Pyrénées\. 1 lien correspondant\.$/u);
  assert.equal(await page.evaluate("document.activeElement.id"), 'agenda-links-query');
  assert.deepEqual(requests, []);
  assert.equal(await page.evaluate("document.getElementById('titre').value"), 'Saisie conservée');
  await page.click('#agenda-links-restore');
  assert.equal(await page.evaluate("document.querySelector('#agenda-links-query').value"), 'Jura');
  assert.match(await page.text('#agenda-links-status'), /^1 lien correspondant\.$/u);
  await page.click('#commune-agenda-links');
  await page.fill('#agenda-links-query', 'Loire');
  assert.equal(await page.evaluate("document.getElementById('agenda-links-restore').hidden"), true);
  await page.click('#source-submit');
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
  const f = await fixture(t, { fetchCommunes: async url => new Response(JSON.stringify([
    url.searchParams.get('nom') === 'Inconnu'
      ? { ...communesFixture[1], departement: { nom: 'Territoire inconnu', code: '975' } }
      : url.searchParams.get('nom') === 'Ancien'
      ? { ...communesFixture[1], departement: { nom: 'Hautes-Pyrénées' } }
      : { ...communesFixture[1], departement: { nom: 'Libellé modifié', code: '65' } }
  ])) });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(f.base, "document.readyState === 'complete' && document.getElementById('status').textContent.includes('Aucun')");
  await page.click('.commune-help summary');
  for (const query of ['Nouveau', 'Ancien']) {
    await page.fill('#commune-finder-query', query);
    await page.click('#commune-finder-submit');
    await page.wait("document.querySelectorAll('#commune-finder-results button').length === 1");
    await page.click('#commune-finder-results button');
    assert.equal(await page.evaluate("document.getElementById('commune-agenda-links').hidden"), false);
    await page.click('#commune-agenda-links');
    assert.equal(await page.evaluate("document.getElementById('agenda-links-query').value"), '65');
  }
  await page.fill('#commune-finder-query', 'Inconnu');
  await page.click('#commune-finder-submit');
  await page.wait("document.querySelectorAll('#commune-finder-results button').length === 1");
  await page.click('#commune-finder-results button');
  assert.equal(await page.evaluate("document.getElementById('commune-agenda-links').hidden"), true);
  assert.match(await page.text('#commune-selected'), /Département non reconnu.*nom de territoire/u);
  assert.equal(await page.evaluate("document.getElementById('agenda-links-query').value"), '65');
});

test('public site searches open sources without accessing or writing local data', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const publicDir = path.resolve(__dirname, '..', '..', 'docs');
  const allowed = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/public.js', ['public.js', 'text/javascript; charset=utf-8']],
    ['/consultation.css', ['consultation.css', 'text/css; charset=utf-8']]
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
  assert.equal(await fs.readFile(path.join(publicDir, 'consultation.css'), 'utf8'),
    await fs.readFile(path.resolve(__dirname, '..', 'consultation.css'), 'utf8'));
  assert.match(await page.evaluate('document.title'), /Agenda près de chez vous/u);
  assert.match(await page.evaluate("document.querySelector('meta[name=description]').content"), /événements.*France et outre-mer/u);
  assert.equal(await page.evaluate("document.head.querySelector('meta[name=google-site-verification]').content"), 'ihMML2QQTh8hv83kEtm1gY7LrLhttkKtwCdTv42bsts');
  assert.equal(await page.evaluate("document.querySelector('link[rel=canonical]').href"), 'https://lmdjpa-create.github.io/generation-liaison/');
  assert.equal(await page.evaluate("document.querySelector('meta[name=robots]')?.content.includes('noindex') || false"), false);
  await page.evaluate("document.getElementById('national-results').innerHTML = '<h3 class=\"date-heading\">Date</h3><article class=\"event\">Exemple 1</article><article class=\"event\">Exemple 2</article><details class=\"result-credits\"><summary>Sources</summary></details>'");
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
    assert.equal(layout.background, 'rgb(237, 240, 243)');
    assert.equal(layout.border, 'rgb(232, 222, 210)');
    assert.equal(layout.borderWidth, '5px');
    const frames = await page.evaluate(`[...document.querySelectorAll('header, main > section, .commune-help, .ad-slot, #national-results .date-heading, #national-results .result-credits, #national-results .event')].map(element => {
      const style = getComputedStyle(element);
      return {width: style.borderRightWidth, color: style.borderRightColor, clip: style.backgroundClip};
    })`);
    assert.ok(frames.length >= 10);
    for (const frame of frames) {
      assert.equal(frame.width, '5px');
      assert.equal(frame.color, 'rgb(232, 222, 210)');
      assert.equal(frame.clip, 'padding-box');
    }
  }
  await page.evaluate("document.getElementById('national-results').replaceChildren()");
  assert.equal(await page.evaluate("document.querySelectorAll('.agenda-links-group a').length"), 150);
  for (const [code, city, url] of [
    ['12', 'Terres d’Aveyron', 'https://www.terresdaveyron.com/sejourner/agenda/tout-lagenda/'],
    ['19', 'Terres de Corrèze', 'https://www.terresdecorreze.com/agenda/tout-lagenda/'],
    ['26', 'Bésayes', 'https://www.besayes.fr/agenda.html'],
    ['56', 'Saint-Barthélemy', 'https://saint-barthelemy56.bzh/le-calendrier-des-manifestations/'],
    ['59', 'Bachy', 'https://mairie-bachy.fr/Evenements-a-venir-Circulaires.html'],
    ['69', 'Vaugneray', 'https://vaugneray.com/fr/ev/1094056/agenda-792'],
    ['84', 'Saint-Saturnin-lès-Avignon', 'https://www.saintsaturnin.com/agenda/'],
    ['971', 'Guadeloupe.net', 'https://guadeloupe.net/agenda/culturel']
  ]) {
    await page.fill('#links-query', code);
    assert.ok((await page.text('.agenda-links-group:not([hidden])')).includes(city));
    assert.equal(await page.evaluate(`!!document.querySelector(${JSON.stringify(`.agenda-links-group li:not([hidden]) a[href="${url}"][target="_blank"][rel="noopener noreferrer"]`)})`), true);
  }
  await page.fill('#links-query', 'nouvelle caledonie');
  assert.equal(await page.evaluate("!!document.querySelector('.agenda-links-group li:not([hidden]) a[href=\"https://www.sudtourisme.nc/trouvez-votre-bonheur/agenda-de-la-province-sud/agenda-du-mois/\"][target=\"_blank\"][rel=\"noopener noreferrer\"]')"), true);
  await page.fill('#links-query', 'occitanie');
  assert.equal(await page.evaluate("!!document.querySelector('.agenda-links-group li:not([hidden]) a[href=\"https://www.fcfoccitanie.fr/agenda\"][target=\"_blank\"][rel=\"noopener noreferrer\"]')"), true);
  await page.click('#links-clear');
  assert.equal(await page.evaluate("document.querySelectorAll('input[name=titre], #save-event').length"), 0);
  assert.equal(await page.evaluate("document.querySelector('meta[name=google-adsense-account]').content"), 'ca-pub-0597328941133117');
  assert.match(await page.text('.ad-slot'), /Publicité · en préparation.*aucune publicité ni suivi publicitaire/us);
  assert.equal(await page.evaluate("document.querySelectorAll('.ad-slot').length"), 3);
  assert.equal(await page.evaluate("document.querySelector('section[aria-labelledby=collectivites]').nextElementSibling.id"), 'publicite-entre-agendas');
  assert.equal(await page.evaluate("document.getElementById('publicite-entre-agendas').nextElementSibling.getAttribute('aria-labelledby')"), 'autres');
  assert.equal(await page.evaluate("document.querySelector('section[aria-labelledby=autres]').nextElementSibling.className"), 'ad-slot');
  assert.deepEqual(requests.filter(request => request.path !== '/favicon.ico').map(request => request.path).sort(), ['/', '/consultation.css', '/public.js']);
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
  await page.click('.commune-help summary');
  await page.fill('#commune-query', 'Saint-Martin');
  await page.select('#commune-department', '65');
  await page.click('#commune-form button');
  await page.wait("document.querySelectorAll('#commune-results button').length === 1");
  await page.click('#commune-results button');
  assert.match(await page.text('#commune-selected'), /65360/u);
  await page.click('#national-form button');
  await page.wait("document.querySelectorAll('#national-results article').length === 4");
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#national-results .date-heading')].map(e => e.textContent)"),
    ['mardi 15 juin 2027', 'mercredi 16 juin 2027', 'Dates multiples ou à vérifier']);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#national-results article h3')].map(e => e.textContent)"),
    ['Premier jour', 'Même jour', 'Deuxième jour', '<img src=x onerror=alert(1)>']);
  assert.equal(await page.evaluate("document.querySelector('#national-results article').firstElementChild.textContent"), '65360 Saint-Martin');
  assert.equal(await page.evaluate("document.querySelector('#national-results article').firstElementChild.className"), 'event-place');
  assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.match(await page.text('#national-results'), /<img src=x onerror=alert\(1\)>/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results img').length"), 0);
  assert.match(await page.text('#national-results'), /Producteur fictif.*Licence Ouverte 2.0/us);
  assert.match(await page.text('#national-results'), /15\/06\/2027 au 16\/06\/2027/u);
  assert.match(await page.text('#national-results'), /2027-02-29<->2027-03-01 \(à vérifier\)/u);
  assert.equal(await page.evaluate("document.querySelector('#national-results h3 a').href"), sourceRecord.URI_ID_du_POI);
  assert.equal(await page.evaluate("document.querySelector('#national-results h3 a').target"), '_blank');
  assert.equal(await page.evaluate("document.querySelector('#national-results h3 a').rel"), 'noopener noreferrer');
  assert.doesNotMatch(await page.text('#national-results'), /Voir la source/u);
  assert.doesNotMatch(await page.text('#national-results article'), /Producteur fictif|Mise à jour|Licence Ouverte/u);
  assert.equal(await page.evaluate("document.querySelector('#national-results .result-credits').open"), false);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results .result-credits li').length"), 4);
  await page.click('#national-results .result-credits summary');
  assert.equal(await page.evaluate("document.querySelector('#national-results .result-credits').open"), true);
  assert.match(await page.text('#national-results .result-credits'), /Premier jour.*Producteur fictif.*Licence Ouverte 2.0/us);
  assert.match(await page.text('#national-status'), /65360/u);
  await page.evaluate("(() => { const input = document.getElementById('date-start'); input.value = '9999-12-30'; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
  assert.match(await page.text('#national-status'), /0 résultat\(s\).*filtre de dates/us);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  await page.evaluate("(() => { const input = document.getElementById('date-start'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 4);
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
    const upcoming = document.getElementById('upcoming');
    upcoming.checked = true;
    upcoming.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.match(await page.text('#national-status'), /date de fin est passée.*décochez/us);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), true);
  await page.evaluate(`(() => {
    const upcoming = document.getElementById('upcoming');
    upcoming.checked = false;
    upcoming.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.doesNotMatch(await page.text('#national-status'), /date de fin est passée/u);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), false);
  await page.evaluate(`(() => {
    const today = new Date();
    const end = document.getElementById('date-end');
    end.value = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    document.getElementById('upcoming').checked = true;
    end.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.doesNotMatch(await page.text('#national-status'), /date de fin est passée/u);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), false);
  await page.evaluate("document.getElementById('date-start').value = '1900-01-01'");
  await page.click('#national-dates-clear');
  assert.deepEqual(await page.evaluate(`[
    document.getElementById('date-start').value, document.getElementById('date-end').value,
    document.getElementById('upcoming').checked, document.getElementById('national-city').value
  ]`), ['', '', false, 'Saint-Martin']);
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
  assert.equal(await page.evaluate("document.querySelector('#collectivite-results article').firstElementChild.className"), 'event-place');
  assert.equal(await page.evaluate("document.querySelector('#collectivite-results h3 a').textContent"), 'Marché exemple');
  assert.doesNotMatch(await page.text('#collectivite-results'), /Voir la source/u);
  assert.doesNotMatch(await page.text('#collectivite-results article'), /Clermont Auvergne Volcans|Mise à jour|Licence Ouverte/u);
  assert.match(await page.text('#collectivite-results'), /Clermont Auvergne Volcans.*Licence Ouverte 2.0/us);
  await page.fill('#links-query', '973');
  assert.match(await page.text('#links-status'), /Guyane\. 2 lien/u);
  const outgoing = await page.evaluate('window.publicRequests');
  assert.deepEqual(outgoing.map(request => request.host), [
    'geo.api.gouv.fr', 'tabular-api.data.gouv.fr', 'tabular-api.data.gouv.fr', 'opendata.clermontmetropole.eu'
  ]);
  assert.ok(outgoing.every(request => request.method === 'GET' && request.credentials === 'omit' && request.referrerPolicy === 'no-referrer'));
  assert.ok(outgoing[1].query.includes('65360'));
  assert.ok(requests.every(request => request.method === 'GET' && (allowed.has(request.path) || request.path === '/favicon.ico')));
  await page.evaluate("window.fetch = async () => new Response('', { status: 503 })");
  await page.click('#national-form button');
  await page.wait("document.getElementById('national-status').textContent.includes('indisponible')");
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), true);

  await page.fill('#national-city', 'Saint-Martin');
  await page.evaluate('window.fetch = () => new Promise(resolve => { window.finishOldNational = resolve; })');
  await page.click('#national-form button');
  await page.wait("typeof window.finishOldNational === 'function'");
  await page.fill('#national-city', 'Paris');
  assert.match(await page.text('#national-status'), /critères ont changé/u);
  await page.evaluate(`window.finishOldNational(new Response(JSON.stringify({data: [${JSON.stringify(national)}], meta: {total: 1}})))`);
  await page.wait("!document.querySelector('#national-form button').disabled");
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);
  assert.equal(await page.evaluate("document.getElementById('national-pages').hidden"), true);
  await page.evaluate(`window.fetch = async () => new Response(JSON.stringify({data: [
    {...${JSON.stringify(sourceRecord)}, Nom_du_POI: 'Événement parisien', Code_postal_et_commune: '75001#Paris'}
  ], meta: {total: 1}}))`);
  await page.click('#national-form button');
  await page.wait("document.querySelectorAll('#national-results article').length === 1");
  assert.match(await page.text('#national-results'), /Événement parisien/u);
  await page.click('#commune-results button');
  assert.match(await page.text('#national-status'), /critères ont changé/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#national-results article').length"), 0);

  await page.evaluate('window.fetch = () => new Promise((resolve, reject) => { window.failOldNational = reject; })');
  await page.click('#national-form button');
  await page.wait("typeof window.failOldNational === 'function'");
  await page.select('#national-type', 'brocante');
  await page.evaluate("window.failOldNational(new Error('Ancienne recherche indisponible'))");
  await page.wait("!document.querySelector('#national-form button').disabled");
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
  await page.fill('#national-city', 'Saint-Martin');
  await page.evaluate(`window.pendingNational = []; window.fetch = (url, options) => new Promise(resolve => {
    window.pendingNational.push({resolve, signal: options.signal});
  })`);
  await page.click('#national-form button');
  await page.wait('window.pendingNational.length === 1');
  await page.fill('#national-city', 'Paris');
  assert.equal(await page.evaluate("document.querySelector('#national-form button').disabled"), false);
  if (await page.evaluate("typeof AbortSignal.any === 'function'")) {
    assert.equal(await page.evaluate('window.pendingNational[0].signal.aborted'), true);
  }
  await page.click('#national-form button');
  await page.wait('window.pendingNational.length === 2');
  await page.evaluate(`(() => {
    const end = document.getElementById('date-end');
    end.value = '1900-01-01';
    end.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await page.click('#national-dates-clear');
  assert.equal(await page.evaluate("document.getElementById('date-end').value"), '');
  assert.equal(await page.evaluate('window.pendingNational.length'), 2);
  assert.equal(await page.evaluate("document.querySelector('#national-form button').disabled"), true);
  await page.evaluate(`window.pendingNational[0].resolve(new Response(JSON.stringify({data: [${JSON.stringify(national)}], meta: {total: 1}})))`);
  await page.evaluate('new Promise(resolve => setTimeout(resolve, 50))');
  assert.equal(await page.evaluate("document.querySelector('#national-form button').disabled"), true);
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

  await page.evaluate(`window.pendingCommunes = []; window.fetch = (url, options) => new Promise(resolve => {
    window.pendingCommunes.push({resolve, signal: options.signal});
  })`);
  await page.click('#commune-form button');
  await page.wait('window.pendingCommunes.length === 1');
  assert.equal(await page.evaluate("document.getElementById('commune-department').disabled"), false);
  await page.select('#commune-department', '32');
  assert.equal(await page.evaluate("document.querySelector('#commune-form button').disabled"), false);
  if (await page.evaluate("typeof AbortSignal.any === 'function'")) {
    assert.equal(await page.evaluate('window.pendingCommunes[0].signal.aborted'), true);
  }
  await page.click('#commune-form button');
  await page.wait('window.pendingCommunes.length === 2');
  await page.evaluate(`window.pendingCommunes[0].resolve(new Response(JSON.stringify([${JSON.stringify(communesFixture[1])}])))`);
  await page.evaluate('new Promise(resolve => setTimeout(resolve, 50))');
  assert.equal(await page.evaluate("document.querySelector('#commune-form button').disabled"), true);
  assert.match(await page.text('#commune-status'), /Recherche des communes/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#commune-results button').length"), 0);
  await page.evaluate(`window.pendingCommunes[1].resolve(new Response(JSON.stringify([${JSON.stringify(communesFixture[0])}])))`);
  await page.wait("document.querySelectorAll('#commune-results button').length === 1");
  assert.match(await page.text('#commune-results'), /32300.*Gers/u);
  await page.click('#commune-results button');
  assert.match(await page.text('#commune-selected'), /32300.*Gers/u);
  await page.evaluate('window.fetch = () => new Promise((resolve, reject) => { window.failOldCommune = reject; })');
  await page.click('#commune-form button');
  await page.wait("typeof window.failOldCommune === 'function'");
  await page.fill('#commune-query', 'Autre');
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
  assert.equal(await page.text('#collectivite-results .date-heading'), 'Dates multiples ou à vérifier');
  assert.match(await page.text('#collectivite-results'), /2027-06-15T25:00:00\+02:00/u);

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
    window.fetch = (url, options) => new Promise((resolve, reject) => {
      window.fallbackRequests.push(options.signal);
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    })`);
  await page.click('#national-form button');
  await page.wait('window.fallbackRequests.length === 1');
  await page.fill('#national-city', 'Paris');
  assert.equal(await page.evaluate('window.fallbackRequests[0].aborted'), true);
  assert.match(await page.text('#national-status'), /critères ont changé/u);
  await page.click('#national-form button');
  await page.wait('window.fallbackRequests.length === 2');
  await page.evaluate('window.expireSource()');
  await page.wait("document.getElementById('national-status').textContent.includes('indisponible')");
  assert.equal(await page.evaluate('window.fallbackRequests[1].aborted'), true);
  assert.equal(await page.evaluate("document.querySelector('#national-form button').disabled"), false);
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
  await page.click('#national-form button');
  await page.wait("document.querySelector('#national-results h3')?.textContent === 'Recherche compatible'");
  await page.fill('#commune-query', 'Saint-Martin');
  await page.click('#commune-form button');
  await page.wait("document.querySelectorAll('#commune-results button').length === 1");
  await page.click('#collectivite-form button');
  await page.wait("document.querySelector('#collectivite-results h3')?.textContent === 'Vide-grenier exemple'");
  const compatibilityRequests = await page.evaluate('window.compatibilityRequests');
  assert.deepEqual(compatibilityRequests.map(request => request.host),
    ['tabular-api.data.gouv.fr', 'geo.api.gouv.fr', 'opendata.paris.fr']);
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
  assert.doesNotMatch(await page.text('#source-results article'), /Producteur fictif|Mise à jour|Licence Ouverte/u);
  assert.equal(await page.evaluate("document.querySelectorAll('#source-results .result-credits li').length"), 3);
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
  assert.doesNotMatch(await page.text('#results article'), /Producteur fictif|Mise à jour|Licence Ouverte/u);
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
