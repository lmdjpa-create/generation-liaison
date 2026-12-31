const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const net = require('node:net');
const http = require('node:http');
const { Pool } = require('pg');
const { after, before, test } = require('node:test');
const app = require('../server');
const { createAuthService, hashPassword, verifyPassword } = require('../auth');
const { getServiceDistance } = require('../distance');
const { isAllowedWebPushSubscription } = require('../push-subscriptions');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const projectRoot = path.join(__dirname, '..');
let server;
let baseUrl;
let androidFixture;
let androidPublic;

before(async () => {
  androidFixture = fs.mkdtempSync(path.join(projectRoot, 'node_modules', '.android-test-'));
  for (const entry of [
    'index.html', 'discover-en.html', 'aidant.html', 'pro.html', 'app-mobile.html', 'aide-installation-android.html', 'centre-aide.html', 'reset-password.html', 'demo-locale.html',
    'simulation-louis-autonome.html', 'maquette-carnet-sante.html',
    'presentation-senior.html', 'presentation-proches.html', 'presentation-intervenants.html', 'presentation-residences.html', 'presentation.css',
    'admin.html', 'privacy-policy.html', 'cgu.html', 'cgv.html',     'language.js', 'discovery-catalog.js', 'recipe-details.js', 'recipe-guide.js', 'manifest.webmanifest',
    'ads.txt', 'robots.txt', 'sitemap.xml', 'logo-generation-liaison.jpg', 'apple-touch-icon.png', 'pwa-icon-192.png', 'pwa-icon-512.png', 'pwa-icon-512-maskable.png', 'accessibility.css', 'accessibility-controls.js', 'centre-aide.js', 'help-bubbles.js', 'homepage-music.js', 'lost-person-ui.js', 'push-service-worker.js', 'homepage-images', 'riddle-images', 'recipe-images', 'downloads', 'scripts', 'docs'
  ]) {
    fs.cpSync(path.join(projectRoot, entry), path.join(androidFixture, entry), { recursive: true });
  }
  fs.mkdirSync(path.join(androidFixture, 'marketing'));
  fs.copyFileSync(path.join(projectRoot, 'marketing', 'musique-generation-liaison-note-aigue.mp3'), path.join(androidFixture, 'marketing', 'musique-generation-liaison-note-aigue.mp3'));
  const androidBuild = spawnSync(process.execPath, [
    path.join(androidFixture, 'scripts', 'build-web.js'), '--android'
  ], {
    cwd: androidFixture,
    env: { ...process.env, CAPACITOR_API_URL: 'https://example.test' },
    encoding: 'utf8'
  });
  if (androidBuild.status !== 0) {
    throw new Error(`Android web build failed: ${androidBuild.stderr || androidBuild.stdout}`);
  }
  androidPublic = path.join(androidFixture, 'android', 'app', 'src', 'main', 'assets', 'public');
  fs.cpSync(path.join(androidFixture, 'dist'), androidPublic, { recursive: true });
  const androidEntry = spawnSync(process.execPath, [
    path.join(androidFixture, 'scripts', 'prepare-android-entry.js')
  ], { cwd: androidFixture, encoding: 'utf8' });
  if (androidEntry.status !== 0) {
    throw new Error(`Android entry preparation failed: ${androidEntry.stderr || androidEntry.stdout}`);
  }

  const build = spawnSync(process.execPath, [
    path.join(projectRoot, 'scripts', 'build-web.js')
  ], {
    cwd: projectRoot,
    encoding: 'utf8'
  });
  if (build.status !== 0) {
    throw new Error(`Web build failed before server tests: ${build.stderr || build.stdout}`);
  }

  server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
  if (androidFixture) fs.rmSync(androidFixture, { recursive: true, force: true });
});

test('reports server status', async () => {
  const response = await fetch(`${baseUrl}/api/status`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'En ligne');
});

test('sends security headers and restricts CORS to allowed origins', async () => {
  const allowedOrigin = 'https://generation-liaison.fr';
  const allowed = await fetch(`${baseUrl}/api/status`, { headers: { Origin: allowedOrigin } });
  assert.equal(allowed.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(allowed.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(allowed.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(allowed.headers.get('permissions-policy'), 'camera=(self), geolocation=(self), microphone=(self)');
  assert.equal(allowed.headers.get('strict-transport-security'),
    process.env.NODE_ENV === 'production' ? 'max-age=31536000' : null);
  assert.equal(allowed.headers.get('access-control-allow-origin'), allowedOrigin);

  const rejected = await fetch(`${baseUrl}/api/status`, { headers: { Origin: 'https://generation-liaison.fr.example.com' } });
  assert.equal(rejected.headers.get('access-control-allow-origin'), null);
  assert.match(rejected.headers.get('vary'), /Origin/i);

  const android = await fetch(`${baseUrl}/api/status`, { headers: { Origin: 'https://localhost' } });
  assert.equal(android.headers.get('access-control-allow-origin'), 'https://localhost');

  const preflight = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'OPTIONS',
    headers: { Origin: allowedOrigin, 'Access-Control-Request-Method': 'POST' }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), allowedOrigin);
  assert.match(preflight.headers.get('access-control-allow-methods'), /POST/);
});

test('database pool fails within a bounded wait when PostgreSQL never responds', async () => {
  const sockets = new Set();
  const stalledDatabase = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => stalledDatabase.listen(0, '127.0.0.1', resolve));
  let pool;
  try {
    const source = fs.readFileSync(path.join(projectRoot, 'server.js'), 'utf8');
    const declaration = source.slice(source.indexOf('const pool ='), source.indexOf('const authService ='));
    pool = vm.runInNewContext(`${declaration}\npool;`, {
      Pool,
      process: { env: {
        DATABASE_URL: `postgresql://test:test@127.0.0.1:${stalledDatabase.address().port}/test`
      } }
    });
    const started = Date.now();
    await assert.rejects(pool.connect(), /timeout/i);
    assert.ok(Date.now() - started < 15_000, 'Database connection wait must not remain unbounded');
    assert.equal(pool.totalCount, 0);
  } finally {
    if (pool) await pool.end();
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => stalledDatabase.close(resolve));
  }
});

test('calendar periods cover complete Monday-to-Sunday weeks and use Paris dates', () => {
  const html = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');
  const source = html.slice(html.indexOf('    function dateInputValue(date) {'),
    html.indexOf('    function updatePlanningDateTitle() {'));
  const context = vm.createContext({ Intl, Date });
  vm.runInContext(`let calendarDate; let calendarView;\n${source}`, context);
  const bounds = (date, view) => vm.runInContext(
    `calendarDate = ${JSON.stringify(date)}; calendarView = ${JSON.stringify(view)};
     [dateInputValue(calendarBounds().start), dateInputValue(calendarBounds().end)].join(',')`,
    context
  );
  assert.equal(bounds('2026-03-29', 'month'), '2026-02-23,2026-04-06');
  assert.equal(bounds('2026-08-31', 'month'), '2026-07-27,2026-09-07');
  assert.equal(bounds('2026-12-31', 'week'), '2026-12-28,2027-01-04');
  assert.equal(bounds('2026-03-29', 'day'), '2026-03-29,2026-03-30');
  assert.equal(bounds('2026-12-31', 'day'), '2026-12-31,2027-01-01');
  assert.equal(vm.runInContext("calendarEventDate('2026-03-28T23:30:00Z')", context), '2026-03-29');
});

test('calendar requires authentication', async () => {
  const response = await fetch(`${baseUrl}/api/planning/calendar?start=2026-03-23&end=2026-03-30`);
  assert.equal(response.status, 401);
});

test('serves the application pages and legal documents', async () => {
  for (const page of [
    '/',
    '/index.html',
    '/aidant.html',
    '/pro.html',
    '/app-mobile.html',
    '/aide-installation-android.html',
    '/reset-password.html',
    '/admin',
    '/admin.html',
    '/privacy-policy.html',
    '/cgu.html',
    '/cgv.html',
    '/seniors',
    '/aidants-familiaux',
    '/intervenants-domicile',
    '/residences-seniors',
    '/evenements'
  ]) {
    const response = await fetch(`${baseUrl}${page}`);
    assert.equal(response.status, 200, `${page} should be served`);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.match(await response.text(), /<!DOCTYPE html>/i);
  }
});

test('serves the homepage music with byte range support', async () => {
  const response = await fetch(`${baseUrl}/homepage-audio/musique-generation-liaison-note-aigue.mp3`, {
    headers: { Range: 'bytes=0-31' }
  });
  assert.equal(response.status, 206);
  assert.match(response.headers.get('content-type'), /audio\/mpeg/);
  assert.equal((await response.arrayBuffer()).byteLength, 32);
});

test('public agenda exposes a single canonical URL and serves its resources', async () => {
  const original = fs.readFileSync(path.join(projectRoot, 'docs', 'index.html'), 'utf8');
  assert.match(original, /<link rel="canonical" href="https:\/\/generation-liaison\.fr\/evenements\/">/);
  for (const route of ['/evenements', '/evenements/', '/evenements/index.html']) {
    const response = await fetch(`${baseUrl}${route}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<meta name="referrer" content="strict-origin">/);
    assert.match(html, /<link rel="canonical" href="https:\/\/generation-liaison\.fr\/evenements\/">/);
    assert.match(html, /<meta property="og:url" content="https:\/\/generation-liaison\.fr\/evenements\/">/);
    assert.match(html, /<title>Agenda près de chez vous : sorties et brocantes \| Génération Liaison<\/title>/);
    for (const [file, attribute, contentType] of [
      ['consultation.css', 'href', /text\/css/],
      ['public.js', 'src', /javascript/]
    ]) {
      const sourceReference = new RegExp(`${attribute}="([^"]*${file.replace('.', '\\.')}[^"]*)"`);
      const asset = html.match(sourceReference)?.[1];
      assert.ok(asset, `${file} must be referenced by ${route}`);
      const assetUrl = new URL(asset, response.url);
      assert.equal(assetUrl.search, new URL(original.match(sourceReference)[1], baseUrl).search,
        'The build must preserve the current cache version');
      const resource = await fetch(assetUrl);
      assert.equal(resource.status, 200, `${route} loads ${assetUrl}`);
      assert.match(resource.headers.get('content-type'), contentType);
    }
  }
});

test('public agenda sends only its origin by default and omits referrers for protected requests', {
  skip: !browserPath, timeout: 60000
}, async t => {
  const referrers = [];
  const receiver = http.createServer((req, res) => {
    referrers.push(req.headers.referer || '');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end('ok');
  });
  await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => receiver.close(resolve)));
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${baseUrl}/evenements/?example=private-value`, "document.readyState === 'complete'");
  const url = `http://127.0.0.1:${receiver.address().port}/probe`;
  await page.evaluate(`(async () => {
    await fetch(${JSON.stringify(url)});
    await fetch(${JSON.stringify(url)}, { referrerPolicy: 'no-referrer' });
  })()`);
  assert.deepEqual(referrers, [`${baseUrl}/`, '']);
});

test('public profile pages describe their audiences and keep canonical URLs', async () => {
  for (const [route, description, intro] of [
    ['/seniors', /carnet de liaison gratuit pour les seniors/, /Gardez le lien avec vos proches/],
    ['/aidants-familiaux', /carnet de liaison gratuit pour les aidants familiaux/, /Avec l’accord de votre proche/],
    ['/intervenants-domicile', /Intervenants à domicile.*après validation/, /Après validation de votre compte/],
    ['/residences-seniors', /Résidences seniors.*accord du résident/, /La direction peut préparer des comptes individuels/]
  ]) {
    const response = await fetch(`${baseUrl}${route}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, new RegExp(`<link rel="canonical" href="https://generation-liaison\\.fr${route}">`));
    assert.match(html.match(/<meta name="description" content="([^"]+)">/)[1], description);
    assert.match(html, intro);
    if (route === '/aidants-familiaux') {
      assert.match(html, /Comment organiser le quotidien avec un proche \?/);
      assert.match(html, /pas aux données de santé/);
    }
  }
});

test('privacy policy and Android guide declare canonical metadata', async () => {
  for (const [route, description] of [
    ['/privacy-policy.html', /Données personnelles, usages, partage, conservation et droits/],
    ['/aide-installation-android.html', /installer Génération Liaison sur Android/i]
  ]) {
    const response = await fetch(`${baseUrl}${route}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    const canonical = html.match(/<link rel="canonical" href="([^"]+)"\s*\/?>/);
    assert.equal(canonical?.[1], `https://generation-liaison.fr${route}`);
    const metaDescription = html.match(/<meta name="description" content="([^"]+)"\s*\/?>/);
    assert.ok(metaDescription);
    assert.match(metaDescription[1], description);
    const title = html.match(/<title>([^<]+)<\/title>/);
    const ogTitle = html.match(/<meta property="og:title" content="([^"]+)"\s*\/?>/);
    const ogDescription = html.match(/<meta property="og:description" content="([^"]+)"\s*\/?>/);
    const ogUrl = html.match(/<meta property="og:url" content="([^"]+)"\s*\/?>/);
    assert.equal(ogTitle?.[1], title?.[1]);
    assert.equal(ogDescription?.[1], metaDescription[1]);
    assert.equal(ogUrl?.[1], canonical[1]);
  }
});

test('serves the authorized advertising sellers file at the domain root', async () => {
  const response = await fetch(`${baseUrl}/ads.txt`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/plain/);
  assert.equal(await response.text(), fs.readFileSync(path.join(projectRoot, 'ads.txt'), 'utf8'));
});

test('crawlers can read noindex directives on application screens', async () => {
  const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
  const disallowed = [...robots.matchAll(/^\s*Disallow:\s*(\S+)/gim)].map(match => match[1]);
  assert.deepEqual(disallowed, ['/api/']);
  for (const path of ['/app-mobile.html', '/admin', '/admin.html', '/reset-password.html', '/aidant.html', '/pro.html']) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<meta\s+name=["']robots["'][^>]*content=["'][^"']*noindex[^"']*nofollow/i);
  }
});

test('PWA manifest exposes standard and maskable PNG icons', async () => {
  const response = await fetch(`${baseUrl}/manifest.webmanifest`);
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.ok(manifest.icons.some(icon => icon.src === '/pwa-icon-192.png' && icon.sizes === '192x192'));
  assert.ok(manifest.icons.some(icon => icon.src === '/pwa-icon-512.png' && icon.sizes === '512x512' && icon.purpose === 'any'));
  assert.ok(manifest.icons.some(icon => icon.src === '/pwa-icon-512-maskable.png' && icon.sizes === '512x512' && icon.purpose === 'maskable'));
  for (const icon of manifest.icons.filter(item => item.type === 'image/png')) {
    const image = await fetch(`${baseUrl}${icon.src}`);
    assert.equal(image.status, 200, icon.src);
    assert.match(image.headers.get('content-type') || '', /image\/png/i);
  }
  const appleIcon = await fetch(`${baseUrl}/apple-touch-icon.png`);
  assert.equal(appleIcon.status, 200);
  assert.match(appleIcon.headers.get('content-type') || '', /image\/png/i);
});

test('draft legal pages are excluded from search indexing', async () => {
  for (const path of ['/cgu.html', '/cgv.html']) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<meta\s+name=["']robots["'][^>]*content=["'][^"']*\bnoindex\b/i);
  }
});

test('sales terms show the confirmed VAT identification number', async () => {
  const response = await fetch(`${baseUrl}/cgv.html`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Numéro de TVA intracommunautaire, le cas échéant : <strong>FR03133545038<\/strong>/);
});

test('sitemap lists accessible canonical public pages without noindex directives', async () => {
  const robots = await fetch(`${baseUrl}/robots.txt`);
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /Sitemap:\s*https:\/\/generation-liaison\.fr\/sitemap\.xml/i);

  const sitemap = await fetch(`${baseUrl}/sitemap.xml`);
  assert.equal(sitemap.status, 200);
  const urls = Array.from((await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g), match => match[1]);
  assert.ok(urls.includes('https://generation-liaison.fr/centre-aide.html'));
  assert.ok(urls.includes('https://generation-liaison.fr/discover-en.html'));
  assert.ok(urls.includes('https://generation-liaison.fr/evenements/'));
  assert.ok(urls.includes('https://generation-liaison.fr/aide-installation-android.html'));
  assert.ok(urls.includes('https://generation-liaison.fr/privacy-policy.html'));
  assert.ok(!urls.includes('https://generation-liaison.fr/cgu.html'));
  assert.ok(!urls.includes('https://generation-liaison.fr/cgv.html'));
  assert.equal(new Set(urls).size, urls.length);
  for (const url of urls) {
    const parsed = new URL(url);
    assert.equal(parsed.origin, 'https://generation-liaison.fr');
    const response = await fetch(`${baseUrl}${parsed.pathname}${parsed.search}`);
    assert.equal(response.status, 200, url);
    assert.doesNotMatch(response.headers.get('x-robots-tag') || '', /\bnoindex\b/i);
    const html = await response.text();
    assert.ok(html.includes(`rel="canonical" href="${url}"`), url);
    assert.doesNotMatch(html, /<meta\s+name=["']robots["'][^>]*content=["'][^"']*\bnoindex\b/i);
  }
});

test('English discovery page is reachable and describes international limits', async () => {
  const homepage = await (await fetch(`${baseUrl}/`)).text();
  assert.match(homepage, /href="\/discover-en\.html" lang="en"/);
  const response = await fetch(`${baseUrl}/discover-en.html`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/generation-liaison\.fr\/discover-en\.html">/);
  assert.match(html, /calendar uses Paris time/);
  assert.match(html, /local emergency services/);
});

test('public help page describes its content', async () => {
  const response = await fetch(`${baseUrl}/centre-aide.html`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<meta name="description" content="[^"]*compte[^"]*proches[^"]*messages[^"]*iPhone/);
  assert.match(html, /Comment demander l’accès au profil d’un proche/);
  const installation = html.match(/<details id="help-installation">([\s\S]*?)<\/details>/)?.[1];
  assert.ok(installation);
  assert.match(installation, /<strong>Ouvrez Safari<\/strong>/);
  assert.match(installation, /<strong>Touchez Partager<\/strong>/);
  assert.match(installation, /<strong>Ajoutez le raccourci<\/strong>/);
  assert.match(installation, /Ajouter à l’écran d’accueil/);
  assert.match(installation, /aucune application iOS native n’est proposée/);
  const homepage = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
  assert.match(homepage, /href="\/centre-aide\.html#help-installation"/);
});

test('public page sharing metadata matches the page title, description and canonical URL', async () => {
  for (const route of ['/seniors', '/aidants-familiaux', '/intervenants-domicile', '/residences-seniors', '/centre-aide.html']) {
    const response = await fetch(`${baseUrl}${route}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    const title = html.match(/<title>([^<]+)<\/title>/)[1];
    const description = html.match(/<meta name="description" content="([^"]+)">/)[1];
    const canonical = html.match(/<link rel="canonical" href="([^"]+)">/)[1];
    assert.ok(html.includes('<meta property="og:type" content="website">'));
    assert.ok(html.includes(`<meta property="og:title" content="${title}">`));
    assert.ok(html.includes(`<meta property="og:description" content="${description}">`));
    assert.ok(html.includes(`<meta property="og:url" content="${canonical}">`));
  }
});

test('serves the shared French and English language selector', async () => {
  const response = await fetch(`${baseUrl}/language.js`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /javascript/);
  const source = fs.readFileSync(path.join(projectRoot, 'language.js'), 'utf8');
  assert.match(source, /generationLiaisonSetLanguage/);
  assert.match(fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8'), /<script src="\/language\.js" defer><\/script>/);
  for (const page of ['aidant.html', 'pro.html', 'app-mobile.html', 'admin.html']) {
    assert.match(fs.readFileSync(path.join(projectRoot, page), 'utf8'), /<script src="\/language\.js"><\/script>/);
  }

  const storedValues = new Map();
  const window = {
    localStorage: {
      getItem: key => storedValues.get(key) || null,
      setItem: (key, value) => storedValues.set(key, value)
    },
    dispatchEvent() {}
  };
  const document = { documentElement: { lang: 'fr' }, addEventListener() {} };
  vm.runInNewContext(source, {
    window,
    document,
    console,
    CustomEvent: class CustomEvent {
      constructor(type, options) {
        this.type = type;
        this.detail = options.detail;
      }
    }
  });

  assert.equal(window.generationLiaisonLocale(), 'fr-FR');
  assert.equal(window.generationLiaisonTranslate('Se connecter'), 'Se connecter');
  window.generationLiaisonSetLanguage('en');
  assert.equal(window.generationLiaisonLocale(), 'en-US');
  assert.equal(window.generationLiaisonTranslate('Se connecter'), 'Sign in');
  assert.equal(
    window.generationLiaisonTranslate('Je suis tuteur légal et souhaite accéder aux profils seniors qui me seront associés par l’administration.'),
    'I am a legal guardian and want access to senior profiles linked to my account by an administrator.'
  );
  assert.equal(window.generationLiaisonTranslate('Choisir un profil senior'), 'Choose a senior profile');
  assert.equal(window.generationLiaisonTranslate('Un nom saisi par un utilisateur'), 'Un nom saisi par un utilisateur');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(storedValues.get('generation-liaison-language'), 'en');
  const reloadedDocument = { documentElement: { lang: 'fr' }, addEventListener() {} };
  const reloadedWindow = { localStorage: window.localStorage, dispatchEvent() {} };
  vm.runInNewContext(source, { window: reloadedWindow, document: reloadedDocument, console });
  assert.equal(reloadedDocument.documentElement.lang, 'en');
  assert.equal(reloadedWindow.generationLiaisonTranslate('Se connecter'), 'Sign in');
  window.generationLiaisonSetLanguage('fr');
  assert.equal(window.generationLiaisonTranslate('Se connecter'), 'Se connecter');
});

test('language selector is a named group with working language buttons', () => {
  const source = fs.readFileSync(path.join(projectRoot, 'language.js'), 'utf8');
  const handlers = {};
  const createElement = tagName => ({
    tagName, attributes: {}, children: [], events: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name]; },
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); },
    addEventListener(name, callback) { this.events[name] = callback; },
    append(...children) { this.children.push(...children); }
  });
  const body = createElement('body');
  body.insertBefore = element => body.append(element);
  body.querySelectorAll = () => [body.children[0], ...body.children[0].children];
  const document = {
    documentElement: { lang: 'fr' }, body, head: createElement('head'),
    createElement, querySelectorAll: () => [],
    createTreeWalker: () => ({ nextNode: () => false }),
    addEventListener(name, callback) { handlers[name] = callback; }
  };
  const window = {
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener(name, callback) { (handlers[name] ||= []).push(callback); },
    dispatchEvent(event) { for (const callback of handlers[event.type] || []) callback(event); }
  };
  vm.runInNewContext(source, {
    document, window, console, NodeFilter: { SHOW_TEXT: 4 },
    CustomEvent: class { constructor(type) { this.type = type; } }
  });
  handlers.DOMContentLoaded();
  const group = body.children[0];
  assert.equal(group.tagName, 'div');
  assert.equal(group.getAttribute('role'), 'group');
  assert.equal(group.getAttribute('aria-label'), 'Langue');
  const [french, english] = group.children;
  assert.equal(french.getAttribute('aria-pressed'), 'true');
  assert.equal(english.getAttribute('aria-label'), 'English');
  english.events.click();
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(group.getAttribute('aria-label'), 'Language');
  assert.equal(french.getAttribute('aria-pressed'), 'false');
  assert.equal(english.getAttribute('aria-pressed'), 'true');
});

test('homepage opens the real app and no longer exposes demo data', () => {
  const homepage = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
  assert.match(homepage, /href="\/app-mobile\.html"/);
  assert.match(homepage, /window\.location\.replace\('\/app-mobile\.html'\)/);
  assert.doesNotMatch(homepage, /id="dashboard"|generation-liaison-demo|Tension 12\/7|données de démonstration/i);
});

test('privacy notice contains no internal draft notes', () => {
  const policy = fs.readFileSync(path.join(projectRoot, 'privacy-policy.html'), 'utf8')
    .replace(/\s+/g, ' ');
  assert.doesNotMatch(policy, /Version de travail|Vérifiez que cette adresse|restent à (préciser|vérifier|établir|confirmer)|avant publication définitive/);
  assert.match(policy, /responsable du traitement et l’éditeur du service sont la société GENERATION LIAISON/);
  assert.doesNotMatch(policy, /L’éditeur est une personne physique/);
  assert.match(policy, /2632 route de l’Église de Fromentas, 32290 Aignan/);
  assert.match(policy, /ne définit pas de durée automatique de suppression pour ce registre/);
  assert.match(policy, /identifiant de session dans le stockage local du navigateur/);
});

test('mobile registration links to the privacy policy', () => {
  const mobileApp = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');
  assert.match(mobileApp, /href="\/privacy-policy\.html" target="_blank" rel="noopener">Lire la politique de confidentialité/);
});

test('privacy notice describes minimized AI-assisted account-closure review and human decision', () => {
  const policy = fs.readFileSync(path.join(projectRoot, 'privacy-policy.html'), 'utf8')
    .replace(/\s+/g, ' ');
  assert.match(policy, /pré-jugement indicatif/);
  assert.match(policy, /l’administration examine les données réelles et prend seule la décision finale/);
  assert.match(policy, /décomptes de dossiers/);
  assert.match(policy, /Ni le nom, ni l’adresse e-mail, ni les identifiants, ni le contenu des notes/);
  assert.match(policy, /préparer l’examen des clôtures au moyen d’un pré-jugement IA/);
  assert.match(policy, /<strong>OpenAI :<\/strong>/);
});

test('privacy notice explains home visit QR token storage, check-in limits, and retention', () => {
  const policy = fs.readFileSync(path.join(projectRoot, 'privacy-policy.html'), 'utf8')
    .replace(/\s+/g, ' ');
  assert.match(policy, /empreinte cryptographique du code actif/);
  assert.match(policy, /le code en clair n’est pas conservé par le serveur/);
  assert.match(policy, /n’enregistre qu’une étape d’arrivée lorsqu’une visite acceptée/);
  assert.match(policy, /aucune image n’est envoyée par l’application/);
  assert.match(policy, /jusqu’à son remplacement, sa désactivation ou la clôture du compte senior/);
});

test('privacy notice documents wellbeing check-ins, sharing, dictation, and 30-day retention', () => {
  const policy = fs.readFileSync(path.join(projectRoot, 'privacy-policy.html'), 'utf8')
    .replace(/\s+/g, ' ');
  const terms = fs.readFileSync(path.join(projectRoot, 'cgu.html'), 'utf8')
    .replace(/\s+/g, ' ');
  assert.match(policy, /texte de votre réponse est transmis à OpenAI/);
  assert.match(policy, /Seul le texte de votre réponse leur est alors accessible après connexion/);
  assert.match(policy, /notification neutre qui ne contient pas votre réponse/);
  assert.match(policy, /dictée et la confirmation vocale d’urgence peuvent traiter l’audio en dehors de Génération Liaison/);
  assert.match(policy, /lecture à voix haute utilise également une voix du navigateur ou de l’appareil/);
  assert.match(policy, /vérification de bien-être, la réponse IA et ses partages expirent 30 jours/);
  assert.match(policy, /double confirmation du senior/);
  assert.match(policy, /ne contacte pas elle-même les secours/);
  assert.match(policy, /signal indicatif de sécurité/);
  assert.match(policy, /message fixe, et non une réponse générée librement par l’IA/);
  assert.match(policy, /pendant 60 secondes alors que l’application est ouverte/);
  assert.match(terms, /aucune renonciation générale à tout recours ou à toute poursuite judiciaire/);
  assert.match(terms, /Sans réponse pendant 60 secondes/);
  assert.match(terms, /ne compose pas elle-même le numéro/);
});

test('account closure has a tracked 30-day deadline and data-minimization policy', () => {
  const serverSource = fs.readFileSync(path.join(projectRoot, 'server.js'), 'utf8');
  const admin = fs.readFileSync(path.join(projectRoot, 'admin.html'), 'utf8')
    .replace(/\s+/g, ' ');
  const policy = fs.readFileSync(path.join(projectRoot, 'privacy-policy.html'), 'utf8')
    .replace(/\s+/g, ' ');
  const terms = fs.readFileSync(path.join(projectRoot, 'cgu.html'), 'utf8')
    .replace(/\s+/g, ' ');

  assert.match(serverSource, /request\.requested_at \+ INTERVAL '30 days' AS due_at/);
  assert.match(admin, /Traitez chaque demande dans les 30 jours calendaires suivant sa réception/);
  assert.match(admin, /Échéance \(30 jours\)/);
  assert.match(policy, /dans les 30 jours calendaires suivant sa réception/);
  assert.match(terms, /dans les 30 jours calendaires suivant sa réception/);
  assert.match(policy, /les autres données personnelles sont supprimées après examen/);
  assert.match(serverSource, /AND \(\$2 != 'completed' OR ai_reviewed_at IS NOT NULL\)/);
  assert.match(admin, /Avez-vous vérifié le pré-jugement Lia et les données réelles/);
});

test('homepage exposes public downloads and legal links without developer tools', async () => {
  const response = await fetch(`${baseUrl}/`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /href="\/app-generation-liaison\.apk" download/);
  assert.match(html, /class="landing-login" href="\/app-mobile\.html">Ouvrir l’application en ligne/);
  assert.match(html, /href="\/aide-installation-android\.html">Besoin d’aide/);
  assert.doesNotMatch(html, /app-generation-liaison\.aab|Espace administrateur|href="\/admin(?:\.html)?"/);
  assert.doesNotMatch(html, /Vérification de la connexion\.\.\./);
  assert.match(html, /href="\/cgu\.html#mentions-legales">Mentions légales/);
  assert.match(html, /href="\/cgu\.html">Conditions d’utilisation/);
  assert.match(html, /href="\/cgv\.html">Projet de tarifs et CGV/);
  const terms = await (await fetch(`${baseUrl}/cgu.html`)).text();
  assert.match(terms, /id="mentions-legales"/);
});

test('homepage defers translations and includes accessibility styles in its initial HTML', async () => {
  const html = await (await fetch(`${baseUrl}/`)).text();
  const accessibilityCss = fs.readFileSync(path.join(projectRoot, 'accessibility.css'), 'utf8');
  assert.match(html, /<script src="\/language\.js" defer><\/script>/);
  assert.ok(html.includes(`<style>\n${accessibilityCss}\n</style>`));
  assert.doesNotMatch(html, /<link[^>]+href="\/accessibility\.css"/);
  const mobile = await (await fetch(`${baseUrl}/app-mobile.html`)).text();
  assert.match(mobile, /<link rel="stylesheet" href="\/accessibility\.css">/);
});

test('serves the homepage activity log preview', async () => {
  const response = await fetch(`${baseUrl}/homepage-images/apercu-carnet.png`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /image\/png/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),
    fs.readFileSync(path.join(projectRoot, 'homepage-images', 'apercu-carnet.png')));
});

test('homepage screenshots load only when their preview panels open', {
  skip: !browserPath, timeout: 60000
}, async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(baseUrl, "document.readyState === 'complete'");
  await page.viewport(390, 844);
  await page.reduceMotion();
  const previewRequests = () => page.requests.filter(({ url }) =>
    /\/homepage-images\/apercu-(?:espace-proche|accueil-senior)\.png$/.test(url));
  assert.equal(previewRequests().length, 0, 'Closed previews must not download their screenshots');
  assert.equal(await page.evaluate(
    "document.querySelector('img[src=\"/homepage-images/senior-portrait.jpg\"]').naturalWidth > 0"
  ), true, 'The main homepage photo must still load normally');
  if (await page.evaluate("!document.getElementById('analytics-consent').hidden")) {
    await page.click('#analytics-reject');
  }
  await page.click('details.landing-more:has(.landing-interface-preview) > summary');
  await page.wait("document.querySelector('details.landing-more:has(.landing-interface-preview)').open");
  await page.click('details.landing-disclosure:has(> .landing-interface-preview) > summary');
  await page.wait(`(() => {
    const image = document.querySelector('img[src="/homepage-images/apercu-espace-proche.png"]');
    return image.checkVisibility() && image.complete && image.naturalWidth > 0;
  })()`);
  assert.equal(previewRequests().length, 1);
  assert.equal(await page.evaluate("document.querySelector('img[src=\"/homepage-images/apercu-accueil-senior.png\"]')"), null);
});

test('residence privacy help stays readable and open across languages and screen sizes', {
  skip: !browserPath, timeout: 60000
}, async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${baseUrl}/presentation-residences.html`, "document.readyState === 'complete'");
  await page.viewport(320, 844);
  await page.reduceMotion();
  assert.equal(await page.evaluate("document.getElementById('residence-privacy-help').open"), false);
  assert.equal(await page.evaluate("document.getElementById('residence-privacy-help').previousElementSibling.querySelector('summary').textContent"), 'Accès et tarifs');
  assert.equal(await page.evaluate("document.querySelector('.presentation-help > .presentation-actions a[href^=\"mailto:\"]').checkVisibility()"), true);
  await page.click('#residence-privacy-help > summary');
  for (let chapter = 1; chapter <= 6; chapter++) {
    await page.click(`#residence-privacy-help > details:nth-of-type(${chapter}) > summary`);
  }
  assert.equal(await page.evaluate("document.querySelectorAll('#residence-privacy-help > details[open]').length"), 6);
  await page.click('.gl-more-links > summary');
  for (const language of ['English', 'French']) {
    await page.click(`.gl-language-switch button[aria-label="${language}"]`);
    const title = language === 'English'
      ? 'Privacy, permissions and access for each person'
      : 'Confidentialité, autorisations et accès de chacun';
    await page.wait(`document.querySelector('#residence-privacy-help > summary').textContent === ${JSON.stringify(title)}`);
    assert.equal(await page.text('#residence-privacy-help > summary'), title);
    for (const width of [320, 768, 1280]) {
      await page.viewport(width, 844);
      await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true,
        `Residence privacy help must fit at ${width}px in ${language}`);
    }
    assert.equal(await page.evaluate("document.querySelectorAll('#residence-privacy-help > details[open]').length"), 6);
  }
  assert.deepEqual(page.errors, []);
});

test('public pages use the configured contact e-mail address', () => {
  for (const page of ['index.html', 'cgu.html', 'cgv.html', 'aide-installation-android.html', 'privacy-policy.html']) {
    const html = fs.readFileSync(path.join(projectRoot, page), 'utf8');
    assert.match(html, /mail@generation-liaison\.fr/, page);
    assert.doesNotMatch(html, /(?:support|contact)@generation-liaison\.fr|generationliaison\.fr/, page);
  }
});

test('Android installation guide is served with three steps and security advice', async () => {
  const response = await fetch(`${baseUrl}/aide-installation-android.html`);
  assert.equal(response.status, 200);
  const guide = await response.text();
  assert.equal((guide.match(/<li class="step">/g) || []).length, 3);
  assert.match(guide, /site officiel/);
  assert.match(guide, /désactiver.*autorisation/i);
  assert.match(guide, /ne poursuivez pas/i);
  assert.match(guide, /href="\/app-mobile\.html"/);
  assert.ok(fs.existsSync(path.join(androidPublic, 'aide-installation-android.html')));
});

test('serves the Android APK download', async () => {
  const apkPath = path.join(projectRoot, 'dist', 'app-generation-liaison.apk');
  const response = await fetch(`${baseUrl}/app-generation-liaison.apk`);

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/vnd\.android\.package-archive/);
  assert.equal((await response.arrayBuffer()).byteLength, fs.statSync(apkPath).size);
});

test('builds and serves the Play Console app bundle', async () => {
  const sourcePath = path.join(projectRoot, 'downloads', 'app-generation-liaison.aab');
  const publicPath = path.join(projectRoot, 'dist', 'app-generation-liaison.aab');
  const response = await fetch(`${baseUrl}/app-generation-liaison.aab`);
  const source = fs.readFileSync(sourcePath);

  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), source);
  assert.deepEqual(fs.readFileSync(publicPath), source);
});

test('serves browser push assets', async () => {
  for (const asset of ['/push-client.js', '/push-service-worker.js']) {
    const response = await fetch(`${baseUrl}${asset}`);
    assert.equal(response.status, 200, `${asset} should be served`);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.ok((await response.text()).length > 0);
  }
});

test('declares production environment variables without hardcoding secrets', () => {
  const render = fs.readFileSync(path.join(projectRoot, 'render.yaml'), 'utf8');
  const example = fs.readFileSync(path.join(projectRoot, '.env.example'), 'utf8');
  assert.match(render, /^    branch: main$/m);
  assert.match(render, /^    autoDeployTrigger: commit$/m);
  const secretVariables = [
    'ADMIN_ACCESS_CODE',
    'OPENAI_API_KEY',
    'FIREBASE_SERVICE_ACCOUNT_JSON',
    'WEB_PUSH_PRIVATE_KEY',
    'RESEND_API_KEY',
    'TWILIO_AUTH_TOKEN',
    'GOOGLE_CALENDAR_CLIENT_SECRET',
    'CALENDAR_TOKEN_ENCRYPTION_KEY',
    'DAILY_API_KEY'
  ];
  const configuredVariables = [
    ...secretVariables,
    'ADMIN_EMAILS',
    'PLANNING_COORDINATOR_EMAILS',
    'OPENAI_MODEL',
    'WEB_PUSH_PUBLIC_KEY',
    'WEB_PUSH_SUBJECT',
    'NOTIFICATIONS_FROM_EMAIL',
    'TWILIO_ACCOUNT_SID',
    'TWILIO_FROM_NUMBER',
    'GOOGLE_CALENDAR_CLIENT_ID',
    'GOOGLE_CALENDAR_REDIRECT_URI',
    'DAILY_DOMAIN'
  ];

  for (const key of configuredVariables) {
    assert.match(render, new RegExp(`- key: ${key}\\b`), `${key} should be declared in render.yaml`);
    assert.match(example, new RegExp(`^${key}=`, 'm'), `${key} should be documented in .env.example`);
  }
  for (const key of secretVariables) {
    assert.match(render, new RegExp(`- key: ${key}\\s+sync: false`), `${key} should remain a protected Render setting`);
    assert.match(example, new RegExp(`^${key}=$`, 'm'), `${key} should not contain a secret in .env.example`);
  }
});

test('Play Console release has a new version and builds an app bundle', () => {
  const gradle = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'build.gradle'), 'utf8');
  const releaseScript = fs.readFileSync(path.join(projectRoot, 'scripts', 'build-android-release.js'), 'utf8');
  assert.match(gradle, /versionCode 12/);
  assert.match(gradle, /versionName "1\.1\.10"/);
  assert.match(releaseScript, /'assembleRelease', 'bundleRelease'/);
  assert.match(releaseScript, /app-release\.aab/);
  assert.match(releaseScript, /app-generation-liaison\.aab/);
});

test('rejects Android builds that target a non-HTTPS API', () => {
  const result = spawnSync(process.execPath, [
    path.join(projectRoot, 'scripts', 'build-web.js'),
    '--android'
  ], {
    cwd: projectRoot,
    env: { ...process.env, CAPACITOR_API_URL: 'http://localhost:3000' },
    encoding: 'utf8'
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /CAPACITOR_API_URL must be a valid HTTPS URL/);
});

test('all application page scripts have valid JavaScript syntax', () => {
  const pages = [
    'index.html',
    'aidant.html',
    'pro.html',
    'app-mobile.html',
    'reset-password.html',
    'admin.html',
    path.join('dist', 'app-mobile.html'),
    path.join(androidPublic, 'index.html')
  ];

  for (const page of pages) {
    const source = fs.readFileSync(path.isAbsolute(page) ? page : path.join(projectRoot, page), 'utf8');
    const scripts = [...source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];

    assert.ok(scripts.length > 0, `${page} should contain an application script`);
    for (const [, attributes, script] of scripts) {
      if (/\btype\s*=\s*["']application\/ld\+json["']/i.test(attributes)) {
        assert.doesNotThrow(() => JSON.parse(script), `${page} should contain valid JSON-LD`);
        continue;
      }
      new vm.Script(script, { filename: page });
    }
  }
});

test('mobile profile placeholder styles are intact in source and built apps', () => {
  for (const page of [
    'app-mobile.html',
    path.join('dist', 'app-mobile.html'),
    path.join(androidPublic, 'app-mobile.html')
  ]) {
    const source = fs.readFileSync(path.isAbsolute(page) ? page : path.join(projectRoot, page), 'utf8');
    assert.match(source, /\.directory-photo\.placeholder\s*\{\s*display:\s*flex;/, page);
    assert.doesNotMatch(source, /\}\r?3f8;\s*\}\s*\.directory-photo\.placeholder/, page);
  }
});

test('senior home greets the signed-in user and refreshes the date when the app opens', () => {
  const mobileApp = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');
  assert.match(mobileApp, /Bonjour <span id="welcome-senior-name">Personne accompagnée<\/span> !/);
  assert.match(mobileApp, /function afficherAccueilSenior\(user\)/);
  assert.match(mobileApp, /const displayName = user\.name \|\| user\.seniorName \|\| window\.generationLiaisonTranslate\('Personne accompagnée'\)/);
  assert.match(mobileApp, /function mettreAJourDateSenior\(\)/);
  assert.match(mobileApp, /hourCycle: 'h23'/);
  assert.match(mobileApp, /majuscule\(parts\.weekday\).*majuscule\(parts\.month\).*parts\.hour\}:\$\{parts\.minute/);
  assert.match(mobileApp, /afficherAccueilSenior\(user\)/);
});

test('wellbeing check-in is presented to seniors and shared responses are shown to aidants', () => {
  const mobileApp = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');
  const serverSource = fs.readFileSync(path.join(projectRoot, 'server.js'), 'utf8');

  assert.match(mobileApp, /Comment allez-vous aujourd’hui \?/);
  assert.match(mobileApp, /wellbeing-dictation-button/);
  assert.match(mobileApp, /wellbeing-share-confirmation/);
  assert.match(mobileApp, /chargerCheckinsPartages\(\)/);
  assert.match(serverSource, /app\.get\('\/api\/wellbeing\/shared-check-ins'/);
  assert.match(serverSource, /aidant\.role = 'aidant'/);
});

test('emergency calls require a second confirmation and provide a phone dialer action', () => {
  const mobileApp = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');
  const serverSource = fs.readFileSync(path.join(projectRoot, 'server.js'), 'utf8');

  assert.match(mobileApp, /data-emergency-number="15"/);
  assert.match(mobileApp, /data-emergency-number="112"/);
  assert.match(mobileApp, /Je confirme l’appel d’urgence/);
  assert.match(mobileApp, /href = `tel:\$\{number\}`/);
  assert.match(mobileApp, /safetyCheckStatus === 'awaiting_response'/);
  assert.match(mobileApp, /safetyCheckStatus === 'no_response'/);
  assert.match(mobileApp, /60 \* 1000/);
  assert.match(mobileApp, /Choisir le 18 \(pompiers\)/);
  assert.match(serverSource, /app\.post\('\/api\/emergency-alert'/);
  assert.match(serverSource, /app\.post\('\/api\/wellbeing\/check-in\/:checkinId\/safety-response'/);
  assert.match(serverSource, /app\.post\('\/api\/wellbeing\/check-in\/:checkinId\/emergency-alert'/);
  assert.match(serverSource, /confirmationMethod === 'voice'/);
  assert.match(serverSource, /LOST_PERSON_REAL_FEATURE_ENABLED/);
  assert.match(serverSource, /La localisation et les alertes réelles ne sont pas activées/);
  assert.match(serverSource, /app\.put\('\/api\/lost-person\/consent'/);
  assert.match(serverSource, /app\.post\('\/api\/lost-person\/events'/);
  assert.match(serverSource, /app\.post\('\/api\/lost-person\/events\/:eventId\/positions'/);
  assert.match(serverSource, /app\.post\('\/api\/lost-person\/events\/:eventId\/close'/);
});

test('builds Android with the configured HTTPS API origin', () => {
  const androidApp = fs.readFileSync(
    path.join(androidPublic, 'index.html'),
    'utf8'
  );
  assert.match(androidApp, /const SERVER_URL = "https:\/\/example\.test";/);
  assert.match(androidApp, /Agenda des services du quotidien/);
});

test('returns the available meals with valid prices', async () => {
  const response = await fetch(`${baseUrl}/api/meals/today`);
  const meals = await response.json();

  assert.equal(response.status, 200);
  assert.equal(meals.length, 3);
  assert.ok(meals.every(meal =>
    typeof meal.title === 'string' &&
    typeof meal.price === 'number' &&
    Array.isArray(meal.tags)
  ));
});

test('requires authentication before accepting a log', async () => {
  const response = await fetch(`${baseUrl}/api/logs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ senior_id: 1 })
  });

  assert.equal(response.status, 401);
});

test('requires authentication before returning a log feed', async () => {
  const response = await fetch(`${baseUrl}/api/logs/all`);
  assert.equal(response.status, 401);
});

test('requires authentication for notification preferences and push registration', async () => {
  const requests = [
    fetch(`${baseUrl}/api/notifications/config`),
    fetch(`${baseUrl}/api/notifications/preferences`),
    fetch(`${baseUrl}/api/notifications/preferences`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emailEnabled: true, smsEnabled: false })
    }),
    fetch(`${baseUrl}/api/notifications/push-subscriptions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'web', token: '{}' })
    }),
    fetch(`${baseUrl}/api/notifications/push-subscriptions`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'web', token: '{}' })
    })
  ];

  const responses = await Promise.all(requests);
  assert.ok(responses.every(response => response.status === 401));
});

test('requires authentication for assistant chat and administrator controls', async () => {
  const responses = await Promise.all([
    fetch(`${baseUrl}/api/assistant/conversation`),
    fetch(`${baseUrl}/api/assistant/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Bonjour' })
    }),
    fetch(`${baseUrl}/api/assistant/handoff`, { method: 'POST' }),
    fetch(`${baseUrl}/api/admin/assistant/settings`),
    fetch(`${baseUrl}/api/admin/assistant/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    }),
    fetch(`${baseUrl}/api/admin/assistant/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Bonjour' }] })
    }),
    fetch(`${baseUrl}/api/admin/assistant/handoffs`),
    fetch(`${baseUrl}/api/admin/assistant/handoffs/not-a-uuid/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Bonjour' })
    })
  ]);
  assert.ok(responses.every(response => response.status === 401));
});

test('requires authentication for wellbeing check-ins and shared responses', async () => {
  const checkinId = 'c5a5e07d-00e4-4c54-9863-d74a882902f4';
  const responses = await Promise.all([
    fetch(`${baseUrl}/api/urgent-calls/config`),
    fetch(`${baseUrl}/api/urgent-calls`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aidantIds: [], confirmed: true })
    }),
    fetch(`${baseUrl}/api/emergency-alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ number: '112', confirmed: true, confirmationMethod: 'click' })
    }),
    fetch(`${baseUrl}/api/wellbeing/check-in`),
    fetch(`${baseUrl}/api/wellbeing/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Bonjour', recipientUserIds: [] })
    }),
    fetch(`${baseUrl}/api/wellbeing/shared-check-ins`),
    fetch(`${baseUrl}/api/wellbeing/check-in/${checkinId}/safety-response`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ response: 'no_response' })
    }),
    fetch(`${baseUrl}/api/wellbeing/check-in/${checkinId}/emergency-alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        number: '112',
        confirmed: true,
        confirmationMethod: 'click'
      })
    })
  ]);
  assert.ok(responses.every(response => response.status === 401));
});

test('requires authentication for professional verification and document review', async () => {
  const accountId = 'c5a5e07d-00e4-4c54-9863-d74a882902f4';
  const requests = [
    fetch(`${baseUrl}/api/professional-verification/documents`),
    fetch(`${baseUrl}/api/professional-verification/documents/identity`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      body: '%PDF-1.7'
    }),
    fetch(`${baseUrl}/api/admin/accounts/${accountId}/verification-documents`),
    fetch(`${baseUrl}/api/admin/accounts/${accountId}/verification-documents/identity`),
    fetch(`${baseUrl}/api/admin/accounts/${accountId}/verification`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verificationStatus: 'approved' })
    })
  ];
  const responses = await Promise.all(requests);
  assert.ok(responses.every(response => response.status === 401));
});

test('requires authentication for directory profiles, search, availability, and bookings', async () => {
  const professionalId = 'c5a5e07d-00e4-4c54-9863-d74a882902f4';
  const bookingId = 'd55c1da2-0ae9-438d-a933-9d6c44d7b4b1';
  const responses = await Promise.all([
    fetch(`${baseUrl}/api/directory/profile`),
    fetch(`${baseUrl}/api/directory/profile`, { method: 'PUT' }),
    fetch(`${baseUrl}/api/calendar/google/status`),
    fetch(`${baseUrl}/api/calendar/google/connect`, { method: 'POST' }),
    fetch(`${baseUrl}/api/directory/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: '', limit: 20, offset: 0 })
    }),
    fetch(`${baseUrl}/api/directory/${professionalId}/availability?date=2030-01-01`),
    fetch(`${baseUrl}/api/directory/${professionalId}/bookings`, { method: 'POST' }),
    fetch(`${baseUrl}/api/directory/bookings`),
    fetch(`${baseUrl}/api/directory/bookings/${bookingId}`, { method: 'PATCH' })
  ]);
  assert.ok(responses.every(response => response.status === 401));
});

test('requires authentication for shared planning and live visit updates', async () => {
  const protectedRequests = [
    fetch(`${baseUrl}/api/planning/today`),
    fetch(`${baseUrl}/api/planning/following`),
    fetch(`${baseUrl}/api/notifications`),
    fetch(`${baseUrl}/api/notifications/not-a-uuid`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ read: true })
    }),
    fetch(`${baseUrl}/api/planning/visits/not-a-uuid/response`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ acceptanceStatus: 'accepted' })
    }),
    fetch(`${baseUrl}/api/planning/consents`),
    fetch(`${baseUrl}/api/planning/coordinator`),
    fetch(`${baseUrl}/api/planning/professional-location`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ latitude: 48.8566, longitude: 2.3522, serviceRadiusKm: 30 })
    }),
    fetch(`${baseUrl}/api/admin/overview`),
    fetch(`${baseUrl}/api/admin/service-partners/not-a-uuid`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: false })
    }),
    fetch(`${baseUrl}/api/admin/service-bookings/not-a-uuid`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'cancelled' })
    }),
    fetch(`${baseUrl}/api/admin/accounts/not-a-uuid`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: false })
    }),
    fetch(`${baseUrl}/api/admin/accounts/not-a-uuid/premium`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'active' })
    }),
    fetch(`${baseUrl}/api/admin/care-visits/not-a-uuid`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scheduledAt: new Date(Date.now() + 86400000).toISOString() })
    }),
    fetch(`${baseUrl}/api/admin/care-visits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipientId: 'not-a-uuid' })
    }),
    fetch(`${baseUrl}/api/planning/services/catalog`),
    fetch(`${baseUrl}/api/planning/services/bookings`),
    fetch(`${baseUrl}/api/planning/visits/not-a-uuid/notes`),
    fetch(`${baseUrl}/api/planning/services/bookings/not-a-uuid`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'confirmed' })
    }),
    fetch(`${baseUrl}/api/planning/services/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ partnerId: 'not-a-uuid' })
    }),
    fetch(`${baseUrl}/api/planning/services/partners`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceType: 'hairdresser' })
    }),
    fetch(`${baseUrl}/api/planning/visits/not-a-uuid/progress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage: 'arrived', note: 'test' })
    }),
    fetch(`${baseUrl}/api/planning/visits/not-a-uuid/evaluation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rating: 'red', comment: 'test' })
    }),
    fetch(`${baseUrl}/api/planning/visits/not-a-uuid/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'doctor_recommendation', sourceName: 'Médecin', content: 'Test' })
    }),
    fetch(`${baseUrl}/api/planning/recipients/not-a-uuid/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Test' })
    })
  ];
  const responses = await Promise.all(protectedRequests);

  assert.ok(responses.every(response => response.status === 401));
});

test('keeps the admin console guarded and free of care-note content', async () => {
  const [page, api] = await Promise.all([
    fetch(`${baseUrl}/admin`),
    fetch(`${baseUrl}/api/admin/overview`)
  ]);
  const html = await page.text();

  assert.equal(page.status, 200);
  assert.match(html, /Espace administrateur/);
  assert.match(html, /Code secret d’administration/);
  assert.match(html, /Créer le rendez-vous/);
  assert.match(html, /Suspendre/);
  assert.match(html, /api\/admin\/overview/);
  assert.doesNotMatch(html, /planning_recipient_notes|doctor_recommendation/);
  assert.equal(api.status, 401);
});

test('separates daily services from care planning', () => {
  const source = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');

  assert.match(source, /Services du quotidien/);
  assert.match(source, /Agenda des services du quotidien/);
  assert.match(source, /\/api\/planning\/services\/catalog/);
  assert.match(source, /\/api\/planning\/services\/bookings/);
  assert.match(source, /Référencer un partenaire de services/);
  assert.match(source, /billingModel: document\.getElementById\('service-partner-billing'\)/);
  assert.match(source, /Participation après prestation réalisée/);
  assert.match(source, /sans information médicale/);
});

test('captures home positions with consent and shows approximate intervention distances', () => {
  const source = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');
  const serverSource = fs.readFileSync(path.join(projectRoot, 'server.js'), 'utf8');
  const distanceSource = fs.readFileSync(path.join(projectRoot, 'distance.js'), 'utf8');

  assert.match(source, /Rayon d’intervention \(km\)/);
  assert.match(source, /navigator\.geolocation\.getCurrentPosition/);
  assert.match(source, /La personne \(ou son aidant autorisé\) a donné son accord/);
  assert.match(source, /locationConsent: document\.getElementById\('contact-location-consent'\)\.checked/);
  assert.match(source, /generationLiaisonTranslate\('À environ \{distance\} km de votre point de départ enregistré \(distance à vol d’oiseau\)\.'\)\s*\.replace\('\{distance\}', distanceKm\)/);
  assert.match(source, /hors de votre rayon déclaré/);
  assert.match(serverSource, /app\.put\('\/api\/planning\/professional-location'/);
  assert.match(distanceSource, /6371 \* 2 \* Math\.atan2/);
  assert.match(serverSource, /latitude = CASE WHEN \$3 THEN latitude ELSE NULL END/);
});

test('requires acceptance before adding care and service appointments to agendas', () => {
  const appSource = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');
  const serverSource = fs.readFileSync(path.join(projectRoot, 'server.js'), 'utf8');
  const authSource = fs.readFileSync(path.join(projectRoot, 'auth.js'), 'utf8');

  assert.match(appSource, /id="notifications-pro"/);
  assert.match(appSource, /Accepter le rendez-vous/);
  assert.match(appSource, /Refuser/);
  assert.match(appSource, /\/api\/notifications/);
  assert.match(appSource, /\/api\/planning\/visits\/\$\{encodeURIComponent\(notification\.entityId\)\}\/response/);
  assert.match(serverSource, /app\.post\('\/api\/planning\/visits\/:visitId\/response'/);
  assert.match(serverSource, /visit\.acceptance_status = 'accepted'/);
  assert.match(serverSource, /booking\.status != 'requested'/);
  assert.match(serverSource, /'Rendez-vous accepté'/);
  assert.match(authSource, /CREATE TABLE IF NOT EXISTS app_notifications/);
  assert.match(authSource, /acceptance_status IN \('pending', 'accepted', 'declined'\)/);
});

test('allows family evaluation of completed visits and alerts administrators about red ratings', () => {
  const appSource = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');
  const adminSource = fs.readFileSync(path.join(projectRoot, 'admin.html'), 'utf8');
  const serverSource = fs.readFileSync(path.join(projectRoot, 'server.js'), 'utf8');
  const authSource = fs.readFileSync(path.join(projectRoot, 'auth.js'), 'utf8');

  assert.match(appSource, /Satisfaisante/);
  assert.match(appSource, /À améliorer/);
  assert.match(appSource, /Expliquez le problème rencontré/);
  assert.match(appSource, /\/api\/planning\/visits\/\$\{encodeURIComponent\(visit\.id\)\}\/evaluation/);
  assert.match(serverSource, /app\.post\('\/api\/planning\/visits\/:visitId\/evaluation'/);
  assert.match(serverSource, /visit\.status = 'completed'/);
  assert.match(serverSource, /recipient\.senior_id = \$2/);
  assert.match(serverSource, /if \(rating === 'red' && existing\[0\]\?\.rating !== 'red'\)/);
  assert.match(serverSource, /'visit_evaluation_red'/);
  assert.match(serverSource, /redEvaluations:/);
  assert.match(adminSource, /Signalements rouges après intervention/);
  assert.match(authSource, /CREATE TABLE IF NOT EXISTS planning_visit_evaluations/);
  assert.match(authSource, /CHECK \(rating != 'red' OR \(comment IS NOT NULL AND length\(trim\(comment\)\) > 0\)\)/);
});

test('calculates rounded straight-line distance and flags only out-of-radius visits', () => {
  assert.deepEqual(getServiceDistance(0, 0, 0, 0.01, 2), {
    distanceKm: 1,
    outsideServiceRadius: false
  });

  assert.deepEqual(getServiceDistance(0, 0, 0, 1, 100), {
    distanceKm: 111,
    outsideServiceRadius: true
  });
  assert.deepEqual(getServiceDistance(null, 0, 0, 1, 100), {
    distanceKm: null,
    outsideServiceRadius: null
  });
});

test('accepts only valid subscriptions from supported public push services', () => {
  const keys = { p256dh: 'public-key', auth: 'auth-secret' };
  const subscription = endpoint => JSON.stringify({ endpoint, keys });
  assert.equal(isAllowedWebPushSubscription(subscription('https://fcm.googleapis.com/fcm/send/token')), true);
  assert.equal(isAllowedWebPushSubscription(subscription('https://updates.push.services.mozilla.com/wpush/v2/token')), true);
  assert.equal(isAllowedWebPushSubscription(subscription('https://web.push.apple.com/token')), true);
  assert.equal(isAllowedWebPushSubscription(subscription('http://fcm.googleapis.com/token')), false);
  assert.equal(isAllowedWebPushSubscription(subscription('https://fcm.googleapis.com.attacker.example/token')), false);
  assert.equal(isAllowedWebPushSubscription(subscription('https://127.0.0.1/token')), false);
  assert.equal(isAllowedWebPushSubscription(JSON.stringify({ endpoint: 'https://fcm.googleapis.com/' })), false);
});

test('renders live planning controls without demonstration contact data', () => {
  const source = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');

  assert.match(source, /Suivi des interventions/);
  assert.match(source, /Arrivée signalée/);
  assert.match(source, /planningRequest\(`\/api\/planning\/today\?date=/);
  assert.match(source, /planning-previous-day/);
  assert.match(source, /Voir les nouvelles de liaison/);
  assert.match(source, /30 derniers jours/);
  assert.match(source, /importance: document\.getElementById/);
  assert.match(source, /🔵 Information/);
  assert.match(source, /🟠 À suivre/);
  assert.match(source, /🔴 Prioritaire/);
  assert.match(source, /pas une urgence médicale/);
  const planningMarkup = source.match(/<div class="schedule-controls"[\s\S]*?<div id="pro-planning"[^>]*>[\s\S]*?<\/div>/);
  const planningRenderer = source.match(/async function chargerPlanningPro\(\) \{[\s\S]*?(?=    async function chargerPlanningServices\(\))/);
  assert.ok(planningMarkup, 'Planning markup must be present');
  assert.ok(planningRenderer, 'Planning renderer must be present');
  assert.doesNotMatch(planningMarkup[0] + planningRenderer[0], /Camille Exemple|Louise Démonstration|Paul Exemple/);
  assert.match(source, /N’y saisissez aucune donnée clinique ni information d’urgence/);
});

test('requires documents and keeps new professionals pending until review', () => {
  const appSource = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');
  const serverSource = fs.readFileSync(path.join(projectRoot, 'server.js'), 'utf8');
  const authSource = fs.readFileSync(path.join(projectRoot, 'auth.js'), 'utf8');
  const adminSource = fs.readFileSync(path.join(projectRoot, 'admin.html'), 'utf8');

  assert.match(appSource, /data-document-type="identity"/);
  assert.match(appSource, /data-document-type="kbis"/);
  assert.match(appSource, /10 Mo maximum/);
  assert.match(appSource, /Recevoir les notifications par e-mail/);
  assert.match(appSource, /Recevoir les notifications par SMS/);
  assert.match(serverSource, /app\.patch\('\/api\/admin\/accounts\/:accountId\/verification'/);
  assert.match(serverSource, /La pièce d’identité et le Kbis sont requis/);
  assert.match(serverSource, /matchesDocumentSignature/);
  assert.match(serverSource, /DELETE FROM app_professional_verification_documents WHERE user_id = \$1/);
  assert.match(serverSource, /verification_status = 'approved'/);
  assert.match(authSource, /role === 'pro' \? 'pending' : 'approved'/);
  assert.match(authSource, /CREATE TABLE IF NOT EXISTS app_professional_verification_documents/);
  assert.match(adminSource, /Télécharger/);
  assert.match(adminSource, /Dossier intervenant/);
});

test('requires authentication before creating an urgency video link', async () => {
  const response = await fetch(`${baseUrl}/api/video/urgency`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ senior_id: 1 })
  });
  assert.equal(response.status, 401);
});

test('reports missing authentication database configuration', async () => {
  if (process.env.DATABASE_URL) return;

  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'personne@example.com', password: 'motdepasseinvalide' })
  });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /pas configuré/i);
});

test('reports unavailable password recovery and rejects invalid links', async () => {
  if (!process.env.RESEND_API_KEY || !process.env.NOTIFICATIONS_FROM_EMAIL) {
    const request = await fetch(`${baseUrl}/api/auth/password-reset/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'personne@example.com' })
    });
    assert.equal(request.status, 503);
    assert.match((await request.json()).error, /pas encore configurée/);
  }
  const confirm = await fetch(`${baseUrl}/api/auth/password-reset/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'invalid', password: 'a-valid-password' })
  });
  assert.equal(confirm.status, 400);
});

test('shows terms consent in the registration review for every role', () => {
  const html = fs.readFileSync(path.join(projectRoot, 'app-mobile.html'), 'utf8');
  const registration = html.slice(html.indexOf('id="register-section"'), html.indexOf('id="legal-guardian-verification-panel"'));
  assert.match(registration, /id="reg-email"[\s\S]*id="reg-senior-fields"[\s\S]*id="professional-registration-fields"[\s\S]*id="reg-step-4"[\s\S]*id="reg-terms-accepted"[^>]*type="checkbox"[^>]*required/);
  assert.equal((registration.match(/id="reg-terms-accepted"/g) || []).length, 1);
});

test('requires acceptance of the current terms before account registration', async () => {
  for (const body of [
    {},
    { acceptedTerms: false, acceptedTermsVersion: '2026-11-03' },
    { acceptedTerms: true, acceptedTermsVersion: 'outdated' }
  ]) {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /accepter les conditions générales/);
  }
});

test('allows an aidant account to register before any senior has joined', async () => {
  const statements = [];
  const client = {
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes('INSERT INTO app_users')) {
        return {
          rows: [{
            id: params[0],
            senior_id: params[1],
            name: params[2],
            email: params[3],
            role: params[4],
            home_latitude: params[5],
            home_longitude: params[6],
            service_radius_km: params[7],
            verification_status: params[10]
          }]
        };
      }
      return { rows: [] };
    },
    release() {}
  };
  const auth = createAuthService({
    async query() {
      return { rows: [] };
    },
    async connect() {
      return client;
    }
  });

  const result = await auth.register({
    name: 'Camille Aidant',
    email: 'camille@example.com',
    password: 'motdepassevalide',
    role: 'aidant',
    birthDate: '1980-03-20',
    postalAddress: { street: '10 rue des Lilas', postalCode: '75001', city: 'Paris', country: 'France' },
    accountCommune: { name: 'Paris', code: '75056', latitude: 48.86, longitude: 2.35 },
    acceptedTerms: true,
    acceptedTermsVersion: '2026-11-03.1'
  });

  assert.equal(result.user.role, 'aidant');
  assert.equal(result.user.seniorName, null);
  assert.deepEqual(
    statements.find(statement => statement.sql.includes('INSERT INTO senior_profiles')).params,
    [result.user.seniorId, 'Camille Aidant']
  );
  assert.ok(statements.some(statement => statement.sql === 'COMMIT'));
});

test('registers legal guardians as pending and limits them to verification until approval', async () => {
  const statements = [];
  const client = {
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes('INSERT INTO app_users')) {
        return {
          rows: [{
            id: params[0],
            senior_id: params[1],
            name: params[2],
            email: params[3],
            role: params[4],
            is_legal_guardian: params[14],
            guardian_verification_status: params[14] ? 'pending' : 'not_required'
          }]
        };
      }
      return { rows: [] };
    },
    release() {}
  };
  const auth = createAuthService({
    async query() {
      return { rows: [] };
    },
    async connect() {
      return client;
    }
  });

  const result = await auth.register({
    name: 'Camille Aidant',
    email: 'camille@example.com',
    password: 'motdepassevalide',
    role: 'aidant',
    isLegalGuardian: true,
    birthDate: '1980-03-20',
    postalAddress: { street: '10 rue des Lilas', postalCode: '75001', city: 'Paris', country: 'France' },
    accountCommune: { name: 'Paris', code: '75056', latitude: 48.86, longitude: 2.35 },
    acceptedTerms: true,
    acceptedTermsVersion: '2026-11-03.1'
  });

  assert.equal(result.user.isLegalGuardian, true);
  assert.equal(result.user.guardianVerificationStatus, 'pending');
  assert.equal(statements.find(statement => statement.sql.includes('INSERT INTO app_users')).params[14], true);

  const serverSource = fs.readFileSync(path.join(projectRoot, 'server.js'), 'utf8');
  const adminSource = fs.readFileSync(path.join(projectRoot, 'admin.html'), 'utf8');
  assert.match(serverSource, /guardianVerificationStatus !== 'approved' && !canPendingLegalGuardianAccess\(req\)/);
  assert.match(serverSource, /document_type IN \('identity', 'guardianship'\)/);
  assert.match(serverSource, /app\.patch\('\/api\/admin\/accounts\/:accountId\/guardian-verification'/);
  assert.match(serverSource, /DELETE FROM app_legal_guardian_verification_documents WHERE user_id = \$1/);
  assert.match(adminSource, /downloadGuardianDocument/);
  assert.match(adminSource, /linkSenior/);
  assert.match(adminSource, /unlinkSenior/);
});

test('limits shared wellbeing check-ins to the selected senior and verified guardianship links', () => {
  const serverSource = fs.readFileSync(path.join(projectRoot, 'server.js'), 'utf8');
  const policy = fs.readFileSync(path.join(projectRoot, 'privacy-policy.html'), 'utf8')
    .replace(/\s+/g, ' ');

  assert.match(serverSource, /app\.get\('\/api\/wellbeing\/shared-check-ins', requireAuth, requireAidantSeniorContext/);
  assert.match(serverSource, /WHERE owner\.senior_id = \$2/);
  assert.match(serverSource, /guardian\.guardian_verification_status = 'approved'/);
  assert.match(policy, /pièce d’identité et la preuve officielle de tutelle sont requises avant validation/);
  assert.match(policy, /Après validation, les fichiers justificatifs sont supprimés/);
  assert.match(policy, /sans demande de consentement séparée dans l’application/);
});

test('requires authentication to create or process account closure requests', async () => {
  const requests = [
    fetch(`${baseUrl}/api/account/closure-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'valid-password' })
    }),
    fetch(`${baseUrl}/api/admin/account-closure-requests`),
    fetch(`${baseUrl}/api/admin/account-closure-requests/123e4567-e89b-42d3-a456-426614174000/ai-review`, {
      method: 'POST'
    }),
    fetch(`${baseUrl}/api/admin/account-closure-requests/not-a-uuid`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'completed', resolutionNote: 'Effacement vérifié.' })
    })
  ];
  const responses = await Promise.all(requests);
  assert.ok(responses.every(response => response.status === 401));
});

test('closes an account only after confirming its password and records the erasure request', async () => {
  const credentials = await hashPassword('correct-password-123');
  let active = true;
  const deletedTables = [];
  let lostPersonCloserCleared = false;
  const pool = {
    query: async () => ({ rows: [] }),
    connect: async () => ({
      query: async (sql, values = []) => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('SELECT id, email, is_active, password_salt, password_hash')) {
          return {
            rows: active
              ? [{
                  id: 'user-id',
                  is_active: active,
                  password_salt: credentials.salt,
                  password_hash: credentials.hash
                }]
              : []
          };
        }
        if (sql.includes('INSERT INTO app_account_closure_requests')) {
          return { rows: [{ id: values[0], requested_at: new Date('2026-11-03T00:00:00Z') }] };
        }
        if (sql.includes('UPDATE app_users')) {
          active = false;
          return { rows: [] };
        }
        if (/UPDATE (establishment_care_entries|establishment_care_audit|establishment_account_audit|app_logs)/.test(sql)) {
          return { rows: [] };
        }
        if (sql === 'UPDATE app_lost_person_events SET closed_by = NULL WHERE closed_by = $1') {
          assert.deepEqual(values, ['user-id']);
          lostPersonCloserCleared = true;
          return { rows: [] };
        }
        if (sql.startsWith('DELETE FROM')) {
          deletedTables.push(sql.match(/DELETE FROM ([a-z_]+)/)[1]);
          return { rows: [] };
        }
        throw new Error(`Unexpected query: ${sql}`);
      },
      release() {}
    })
  };
  const authService = createAuthService(pool);

  await assert.rejects(
    authService.requestAccountClosure('user-id', 'incorrect-password'),
    error => error.status === 401
  );
  assert.equal(active, true);
  assert.deepEqual(deletedTables, []);

  const result = await authService.requestAccountClosure('user-id', 'correct-password-123');
  assert.equal(active, false);
  assert.equal(lostPersonCloserCleared, true);
  assert.ok(result.requestId);
  assert.ok(result.requestedAt);
  assert.deepEqual(deletedTables.sort(), [
    'app_admin_account_metadata',
    'app_admin_tablet_transactions',
    'app_discovery_favorites',
    'app_family_photos',
    'app_google_calendar_oauth_states',
    'app_home_visit_qr_tokens',
    'app_key_contacts',
    'app_lost_person_allowed_recipients',
    'app_lost_person_consent',
    'app_lost_person_events',
    'app_lost_person_recipients',
    'app_louis_daily_entries',
    'app_personal_google_connections',
    'app_personal_google_event_links',
    'app_personal_google_import_runs',
    'app_personal_google_oauth_states',
    'app_personal_outlook_connections',
    'app_personal_outlook_oauth_states',
    'app_push_subscriptions',
    'app_sessions',
    'app_shopping_list_shares',
    'app_shopping_lists',
    'app_user_contacts',
    'establishment_account_audit',
    'establishment_care_audit',
    'establishment_care_consent',
    'establishment_care_entries',
    'establishment_contacts',
    'establishment_profiles',
    'establishment_registration_documents',
    'establishment_resident_accounts',
    'planning_service_reviews'
  ]);
});

test('stores passwords as verifiable salted hashes', async () => {
  const credentials = await hashPassword('un-mot-de-passe-solide');

  assert.notEqual(credentials.hash, 'un-mot-de-passe-solide');
  assert.notEqual(credentials.salt, '');
  assert.equal(await verifyPassword('un-mot-de-passe-solide', credentials.salt, credentials.hash), true);
  assert.equal(await verifyPassword('mauvais-mot-de-passe', credentials.salt, credentials.hash), false);
});

test('admin can grant, trial or remove premium from the accounts table', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  assert.match(server, /app\.patch\('\/api\/admin\/accounts\/:accountId\/premium', requireAuth, requireAdmin/);
  assert.match(server, /premiumActive: hasActivePremium\(row\)/);
  assert.match(admin, /\/premium`/);
  assert.match(admin, /Premium 12 mois/);
});

test('admin can personalize the site assistant while its safety rules remain fixed', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const auth = fs.readFileSync(path.join(__dirname, '..', 'auth.js'), 'utf8');
  const assistant = fs.readFileSync(path.join(__dirname, '..', 'ai-assistant.js'), 'utf8');
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  assert.match(server, /app\.patch\('\/api\/admin\/assistant\/settings', requireAuth, requireAdmin/);
  assert.match(server, /app\.post\('\/api\/admin\/assistant\/chat', requireAuth, requireAdmin/);
  assert.match(server, /customInstructions\.length > 2000/);
  assert.match(auth, /custom_instructions VARCHAR\(2000\) NOT NULL DEFAULT ''/);
  assert.match(assistant, /compatibles avec les règles ci-dessous/);
  assert.match(admin, /id="assistant-custom-instructions" maxlength="2000"/);
  assert.match(admin, /la clé du fournisseur IA reste privée sur le serveur/i);
  assert.match(admin, /data-target="ai-chat"/);
  assert.match(admin, /\/api\/admin\/assistant\/chat/);
  assert.match(admin, /Je suis Lia/);
  assert.match(server, /generateAdminReply\(\{[\s\S]*name: req\.authUser\.name/);
});
