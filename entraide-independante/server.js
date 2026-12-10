const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { openStore } = require('./store');
const { createAuth } = require('./auth');
const { createExchange } = require('./exchange');
const { ApiError, fail } = require('./validation');
const { loadLocalEnvironment, readConfig } = require('./config');
const { createMail } = require('./mail');
const { gatewayClientIp } = require('./passerelle');

const BODY_LIMIT = 16384;

async function readBody(req) {
  if (Number(req.headers['content-length']) > BODY_LIMIT) {
    req.resume();
    fail(413, 'body_too_large', 'Corps JSON limité à 16 Ko.');
  }
  const chunks = await new Promise((resolve, reject) => {
    let length = 0;
    let rejected = false;
    const buffers = [];
    req.on('data', chunk => {
      if (rejected) return;
      length += chunk.length;
      if (length > BODY_LIMIT) {
        rejected = true;
        reject(new ApiError(413, 'body_too_large', 'Corps JSON limité à 16 Ko.'));
        return;
      }
      buffers.push(chunk);
    });
    req.on('end', () => resolve(buffers));
    req.on('aborted', () => reject(new ApiError(400, 'invalid_json', 'Requête interrompue.')));
    req.on('error', () => reject(new ApiError(400, 'invalid_json', 'Requête interrompue.')));
  });
  const length = chunks.reduce((size, chunk) => size + chunk.length, 0);
  if (!length) return undefined;
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    fail(415, 'json_required', 'Utilisez Content-Type: application/json.');
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    fail(400, 'invalid_json', 'Corps JSON invalide.');
  }
}

function requireAdmin(account) {
  if (account.role !== 'admin') fail(403, 'admin_required', 'Cette action est réservée à l’équipe de modération.');
}

function createApplication({ config = readConfig(), store = openStore({ dataDir: config.dataDir }), mail = createMail(config) } = {}) {
  if (config.requireVerifiedEmail && !mail) throw new Error('La vérification email requiert un service d’envoi configuré.');
  const auth = createAuth(store, { mail, requireVerifiedEmail: Boolean(config.requireVerifiedEmail) });
  const exchange = createExchange(store, config);
  const promotion = {
    title: 'Découvrez Génération Liaison',
    message: 'Génération Liaison accompagne les seniors, leurs proches et les professionnels. Ce lien ne connecte pas vos comptes.',
    url: config.promotionUrl || null
  };
  const federation = { status: 'not_available', direction: 'inbound-only',
    message: 'Accès direct des comptes Génération Liaison non opérationnel : fédération sécurisée à concevoir séparément.' };
  const services = [
    { id: 'local-exchange', name: 'Entraide près de chez moi', status: config.enabled ? 'pilot' : 'disabled', promotion },
    { id: 'social-network', name: 'Réseau social', status: 'preparing', promotion },
    { id: 'agenda', name: 'Agenda', status: 'preparing', promotion }
  ];
  const routes = [];
  function route(method, pattern, handler, options = {}) {
    routes.push({ method, pattern, handler, ...options });
  }
  route('GET', /^\/health$/, () => {
    store.db.prepare('SELECT key FROM settings LIMIT 1').get();
    return { status: 'ok' };
  });
  route('GET', /^\/api\/status$/, () => ({ app: 'entraide-independante', services, federation,
    email: { available: Boolean(mail), verificationRequired: Boolean(config.requireVerifiedEmail) } }));
  route('GET', /^\/api\/services$/, () => ({ services, federation }));
  route('GET', /^\/api\/social-network$/, () => ({ status: 'preparing', promotion }));
  route('GET', /^\/api\/agenda$/, () => ({ status: 'preparing', promotion }));
  route('POST', /^\/api\/auth\/register$/, ctx => auth.register(ctx.body, ctx.ip), { status: 201 });
  route('POST', /^\/api\/auth\/login$/, ctx => auth.login(ctx.body, ctx.ip));
  route('GET', /^\/api\/auth\/me$/, ctx => ({ user: auth.user(ctx.account) }), { authenticated: true });
  route('POST', /^\/api\/auth\/logout$/, ctx => auth.logout(ctx.tokenHash), { authenticated: true });
  route('POST', /^\/api\/auth\/email\/send$/, ctx => auth.sendVerification(ctx.account, ctx.tokenHash, ctx.ip), { authenticated: true });
  route('POST', /^\/api\/auth\/email\/verify$/, ctx => auth.verifyEmail(ctx.account, ctx.tokenHash, ctx.body, ctx.ip), { authenticated: true });
  route('POST', /^\/api\/auth\/password\/request$/, ctx => auth.requestReset(ctx.body, ctx.ip));
  route('POST', /^\/api\/auth\/password\/reset$/, ctx => auth.resetPassword(ctx.body, ctx.ip));
  route('POST', /^\/api\/account\/password$/, ctx => auth.changePassword(ctx.account, ctx.tokenHash, ctx.body, ctx.ip), { authenticated: true });
  route('DELETE', /^\/api\/account$/, ctx => auth.remove(ctx.account, ctx.tokenHash, ctx.body, ctx.ip), { authenticated: true });
  route('GET', /^\/api\/admin\/accounts$/, ctx => auth.accounts(ctx.search), { authenticated: true, admin: true });
  route('POST', /^\/api\/admin\/accounts\/search$/, ctx => auth.searchAccounts(ctx.body), { authenticated: true, admin: true });
  route('PATCH', /^\/api\/admin\/accounts\/([^/]+)$/, ctx => auth.moderateAccount(ctx.account, ctx.params[0], ctx.body), { authenticated: true, admin: true });
  const local = { authenticated: true, local: true };
  const admin = { authenticated: true, local: true, admin: true };
  route('GET', /^\/api\/local-exchange$/, ctx => {
    auth.throttlePublic(ctx.ip);
    return exchange.getListings(ctx.account, ctx.search);
  }, { local: true, optionalAuth: true });
  route('GET', /^\/api\/local-exchange\/participation$/, ctx => exchange.getParticipation(ctx.account), local);
  route('PUT', /^\/api\/local-exchange\/participation$/, ctx => exchange.setParticipation(ctx.account, ctx.body), local);
  route('POST', /^\/api\/local-exchange$/, ctx => exchange.createListing(ctx.account, ctx.body), { ...local, status: 201 });
  route('PATCH', /^\/api\/local-exchange\/([^/]+)$/, ctx => exchange.editListing(ctx.account, ctx.params[0], ctx.body), local);
  route('DELETE', /^\/api\/local-exchange\/([^/]+)$/, ctx => exchange.removeListing(ctx.account, ctx.params[0]), local);
  route('POST', /^\/api\/local-exchange\/([^/]+)\/report$/, ctx => exchange.createReport(ctx.account, ctx.params[0], ctx.body),
    { ...local, status: 201 });
  route('POST', /^\/api\/local-exchange\/([^/]+)\/contact-requests$/, ctx => exchange.requestContact(ctx.account, ctx.params[0], ctx.body),
    { ...local, status: 201 });
  route('GET', /^\/api\/local-exchange\/contact-requests$/, ctx => exchange.getContacts(ctx.account, ctx.search), local);
  route('PATCH', /^\/api\/local-exchange\/contact-requests\/([^/]+)$/, ctx => exchange.decideContact(ctx.account, ctx.params[0], ctx.body), local);
  route('GET', /^\/api\/local-exchange\/contact-requests\/([^/]+)\/messages$/, ctx => exchange.getMessages(ctx.account, ctx.params[0]), local);
  route('POST', /^\/api\/local-exchange\/contact-requests\/([^/]+)\/messages\/read$/, ctx => exchange.markMessagesRead(ctx.account, ctx.params[0], ctx.body), local);
  route('POST', /^\/api\/local-exchange\/contact-requests\/([^/]+)\/messages$/, ctx => exchange.sendMessage(ctx.account, ctx.params[0], ctx.body),
    { ...local, status: 201 });
  route('GET', /^\/api\/local-exchange\/contact-requests\/([^/]+)\/donor-info$/, ctx => exchange.getDonorInfo(ctx.account, ctx.params[0]), local);
  route('PUT', /^\/api\/local-exchange\/contact-requests\/([^/]+)\/donor-info$/, ctx => exchange.shareDonorInfo(ctx.account, ctx.params[0], ctx.body), local);
  route('DELETE', /^\/api\/local-exchange\/contact-requests\/([^/]+)\/donor-info$/, ctx => exchange.revokeDonorInfo(ctx.account, ctx.params[0]), local);
  route('GET', /^\/api\/admin\/local-exchange\/listings$/, ctx => exchange.adminListings(ctx.account, ctx.search), admin);
  route('PATCH', /^\/api\/admin\/local-exchange\/listings\/([^/]+)$/, ctx => exchange.moderateListing(ctx.account, ctx.params[0], ctx.body), admin);
  route('GET', /^\/api\/admin\/local-exchange\/reports$/, ctx => exchange.adminReports(ctx.search), admin);
  route('PATCH', /^\/api\/admin\/local-exchange\/reports\/([^/]+)$/, ctx => exchange.reviewReport(ctx.account, ctx.params[0], ctx.body), admin);

  function send(res, status, value) {
    if (res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  }
  const server = http.createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const url = new URL(req.url, 'http://entraide.invalid');
      const pathname = url.pathname.replace(/\/+$/u, '') || '/';
      if (config.maintenance && !(req.method === 'GET' && pathname === '/health')) {
        req.resume();
        return send(res, 503, { code: 'maintenance', message: 'Service temporairement indisponible.' });
      }
      const health = req.method === 'GET' && pathname === '/health';
      const ip = config.gatewaySecret && !health ?
        gatewayClientIp(req.headers, config.gatewaySecret) : (req.socket.remoteAddress || 'unknown');
      const origin = req.headers.origin;
      const ownOrigin = config.publicOrigin || `http://${req.headers.host}`;
      if (origin) {
        if (origin !== ownOrigin && origin !== config.allowedOrigin) fail(403, 'origin_forbidden', 'Origine non autorisée.');
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === 'GET' && ['/', '/index.html'].includes(pathname)) {
        const file = path.join(__dirname, 'index.html');
        if (!fs.existsSync(file)) fail(404, 'not_found', 'Interface indisponible.');
        const html = fs.readFileSync(file, 'utf8');
        if (!html.includes('<script>')) throw new Error('Script de l’interface introuvable.');
        const nonce = randomBytes(16).toString('base64');
        res.setHeader('Content-Security-Policy', [
          "default-src 'none'",
          `script-src 'nonce-${nonce}'`,
          "style-src 'unsafe-inline'",
          "img-src 'self' data:",
          "connect-src 'self'",
          "base-uri 'none'",
          "form-action 'self'",
          "frame-ancestors 'none'"
        ].join('; '));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html.replace('<script>', `<script nonce="${nonce}">`));
        return;
      }
      const matching = routes.filter(r => r.pattern.test(pathname));
      const target = matching.find(r => r.method === req.method);
      if (!target) {
        if (matching.length) {
          res.setHeader('Allow', matching.map(r => r.method).join(', '));
          fail(405, 'method_not_allowed', 'Méthode non autorisée.');
        }
        fail(404, 'not_found', 'Route introuvable.');
      }
      if (config.promotionUrl && target.local) {
        res.setHeader('Link', `<${config.promotionUrl}>; rel="related"; title="Generation Liaison"`);
      }
      const ctx = { search: url.searchParams, params: pathname.match(target.pattern).slice(1), ip };
      if (target.authenticated) Object.assign(ctx, auth.authenticate(req.headers.authorization));
      if (target.optionalAuth && req.headers.authorization) Object.assign(ctx, auth.authenticate(req.headers.authorization));
      if (target.admin) requireAdmin(ctx.account);
      if (target.local && !config.enabled) {
        if (req.method === 'GET' && pathname === '/api/local-exchange') {
          send(res, 200, { enabled: false, listings: [] });
          return;
        }
        fail(503, 'disabled', 'Le pilote dons/troc est désactivé.');
      }
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) ctx.body = await readBody(req);
      if (target.authenticated || (target.optionalAuth && req.headers.authorization)) {
        Object.assign(ctx, auth.authenticate(req.headers.authorization));
        if (target.admin) requireAdmin(ctx.account);
      }
      if (config.requireVerifiedEmail && ctx.account && !ctx.account.email_verified && (target.admin || (target.local && target.authenticated))) {
        const withdrawal = req.method === 'DELETE' ||
          (req.method === 'PUT' && pathname === '/api/local-exchange/participation' && ctx.body && ctx.body.enabled === false) ||
          (req.method === 'PATCH' && /^\/api\/local-exchange\/contact-requests\/[^/]+$/.test(pathname) && ctx.body && ctx.body.decision === 'closed');
        if (!withdrawal) fail(403, 'email_verification_required', 'Vérifiez votre email avant de participer ou de modérer.');
      }
      const result = await target.handler(ctx);
      send(res, target.status || 200, result);
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
        send(res, error.status, { error: error.message, code: error.code });
      } else {
        console.error('Erreur interne du service Entraide.', error.code || error.name || 'Error');
        send(res, 503, { error: 'Service temporairement indisponible.', code: 'unavailable' });
      }
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  server.keepAliveTimeout = 5000;
  const purgeTimer = setInterval(() => {
    try { store.purge(); } catch (error) {
      console.error('Purge du service Entraide impossible.', error.code || error.name || 'Error');
    }
  }, 3600000);
  purgeTimer.unref();
  let stopBackup;
  let backupClient;
  if (config.backupCredentials) {
    const { createBackupClient, backupToObjectStorage, startBackupScheduler } = require('./sauvegarde-distante');
    backupClient = createBackupClient(config.backupCredentials);
    server.once('listening', () => {
      stopBackup = startBackupScheduler(signal => backupToObjectStorage(backupClient, config.dataDir, { signal }));
    });
  }
  async function close() {
    clearInterval(purgeTimer);
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (stopBackup) await stopBackup();
    if (backupClient) backupClient.destroy();
    await auth.drainMail();
    store.close();
  }
  return { server, store, auth, close };
}

if (require.main === module) {
  try {
    loadLocalEnvironment();
    const config = readConfig();
    const app = createApplication({ config });
    app.server.on('error', error => {
      console.error(`Démarrage impossible : ${error.code || 'erreur serveur'}.`);
      app.close().finally(() => { process.exitCode = 1; });
    });
    app.server.listen(config.port, config.host, () => {
      console.log(`Entraide indépendante : http://${config.host}:${config.port} — dons/troc ${config.enabled ? 'activés' : 'désactivés'}.`);
      console.log('Réseau social et agenda en préparation. Fédération Génération Liaison non disponible.');
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
      app.close().catch(() => { process.exitCode = 1; });
    });
  } catch (error) {
    console.error(`Démarrage impossible : ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { createApplication };
