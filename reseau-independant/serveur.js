'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createAuth } = require('../entraide-independante/auth');
const { ApiError, fail, object, text, uuid } = require('../entraide-independante/validation');
const { openStore, searchKey } = require('./store');

const assets = new Map([
  ['/', ['application-v2.html', 'text/html; charset=utf-8']],
  ['/application.js', ['application-v2.js', 'text/javascript; charset=utf-8']],
  ['/application.css', ['application-v2.css', 'text/css; charset=utf-8']],
  ['/media/exemple-1.webm', ['media/exemple-1.webm', 'video/webm']],
  ['/media/exemple-2.webm', ['media/exemple-2.webm', 'video/webm']],
  ['/media/exemple-3.webm', ['media/exemple-3.webm', 'video/webm']]
]);
const headers = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
};

async function body(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) {
    fail(415, 'content_type', 'Envoyez du JSON.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 4096) fail(413, 'too_large', 'Données trop volumineuses.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { fail(400, 'invalid_json', 'JSON invalide.'); }
}

function createApplication({ memory = false, now = () => Date.now() } = {}) {
  const store = openStore({ memory, now });
  const auth = createAuth(store);
  const { db } = store;
  const timestamp = () => new Date(now()).toISOString();
  function account(req, admin = false) {
    if (!/^Bearer [a-f0-9]{64}$/i.test(req.headers.authorization || '')) fail(401, 'authentication_required', 'Connectez-vous au réseau.');
    const session = auth.authenticate(req.headers.authorization);
    if (admin && session.account.role !== 'admin') fail(403, 'forbidden', 'Accès administrateur requis.');
    return session;
  }
  function actionLimit(accountId, action, max) {
    store.purge();
    const count = db.prepare('SELECT COUNT(*) AS n FROM action_events WHERE account_id=? AND action=? AND created_at>?')
      .get(accountId, action, now() - 3600000).n;
    if (count >= max) fail(429, 'rate_limit', 'Trop de demandes. Réessayez plus tard.');
    db.prepare('INSERT INTO action_events(account_id,action,created_at) VALUES (?,?,?)').run(accountId, action, now());
  }
  const server = http.createServer(async (req, res) => {
    const send = (status, data, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { ...headers, 'Content-Type': type });
      res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
    };
    try {
      const host = `127.0.0.1:${req.socket.localPort}`;
      if (req.headers.host !== host) fail(403, 'host', 'Adresse locale requise.');
      if (!req.url.startsWith('/') || req.url.startsWith('//')) fail(400, 'url', 'Adresse invalide.');
      const url = new URL(req.url, `http://${host}`);
      if (req.method !== 'GET' && req.headers.origin !== `http://${host}`) fail(403, 'origin', 'Origine locale requise.');
      const asset = assets.get(url.pathname);
      if (req.method === 'GET' && asset) {
        if (asset[1] !== 'video/webm') return send(200, await fs.readFile(path.join(__dirname, asset[0]), 'utf8'), asset[1]);
        const content = await fs.readFile(path.join(__dirname, asset[0]));
        let start = 0;
        let end = content.length - 1;
        if (req.headers.range) {
          const match = /^bytes=(\d*)-(\d*)$/u.exec(req.headers.range);
          if (!match || (!match[1] && !match[2])) {
            res.writeHead(416, { ...headers, 'Content-Range': `bytes */${content.length}` }); return res.end();
          }
          if (!match[1]) {
            const suffix = Number(match[2]);
            if (!Number.isSafeInteger(suffix) || suffix < 1) {
              res.writeHead(416, { ...headers, 'Content-Range': `bytes */${content.length}` }); return res.end();
            }
            start = Math.max(0, content.length - suffix);
          } else {
            start = Number(match[1]);
            if (match[2]) end = Math.min(Number(match[2]), end);
          }
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= content.length || end < start) {
            res.writeHead(416, { ...headers, 'Content-Range': `bytes */${content.length}` }); return res.end();
          }
        }
        res.writeHead(req.headers.range ? 206 : 200, {
          ...headers, 'Content-Type': asset[1], 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
          ...(req.headers.range ? { 'Content-Range': `bytes ${start}-${end}/${content.length}` } : {})
        });
        return res.end(content.subarray(start, end + 1));
      }
      if (url.pathname === '/api/register' && req.method === 'POST') {
        const result = await auth.register(await body(req), req.socket.remoteAddress);
        return send(201, { token: result.token, user: { role: result.user.role } });
      }
      if (url.pathname === '/api/login' && req.method === 'POST') {
        const result = await auth.login(await body(req), req.socket.remoteAddress);
        return send(200, { token: result.token, user: { role: result.user.role } });
      }
      if (url.pathname === '/api/me' && req.method === 'GET') {
        return send(200, { role: account(req).account.role });
      }
      if (url.pathname === '/api/logout' && req.method === 'POST') {
        await body(req);
        return send(200, auth.logout(account(req).tokenHash));
      }
      if (url.pathname === '/api/posts' && req.method === 'GET') {
        const types = url.searchParams.getAll('type');
        const queries = url.searchParams.getAll('q');
        const cursors = url.searchParams.getAll('before');
        if ([...url.searchParams.keys()].some(key => !['type', 'q', 'before'].includes(key)) || types.length > 1 || queries.length > 1 || cursors.length > 1 ||
            (queries.length && (queries[0].length > 100 || /[\u0000-\u001f\u007f]/u.test(queries[0]))) ||
            (cursors.length && !/^[a-zA-Z0-9-]{1,128}$/u.test(cursors[0])) ||
            (types.length && !['local', 'professionnel'].includes(types[0]))) fail(400, 'filter', 'Recherche ou filtre invalide.');
        const fields = 'id,alias,city,text,type,created_at';
        const type = types[0] || '';
        const query = searchKey(queries[0] || '');
        const cursor = cursors.length
          ? db.prepare("SELECT id,created_at FROM posts WHERE id=? AND status='published'").get(cursors[0])
          : null;
        if (cursors.length && !cursor) fail(409, 'changed', 'Le fil a changé. Actualisez les publications.');
        const posts = db.prepare(`SELECT ${fields} FROM posts WHERE status='published'
          AND (?='' OR type=?)
          AND (?='' OR instr(reseau_search_key(alias || ' ' || city || ' ' || text), ?) > 0)
          AND (?='' OR created_at < ? OR (created_at = ? AND id < ?))
          ORDER BY created_at DESC,id DESC LIMIT 101`).all(type, type, query, query,
          cursor ? cursor.id : '', cursor ? cursor.created_at : '', cursor ? cursor.created_at : '', cursor ? cursor.id : '');
        const hasMore = posts.length > 100;
        if (hasMore) posts.pop();
        return send(200, { posts, nextCursor: hasMore ? posts[posts.length - 1].id : null });
      }
      if (url.pathname === '/api/posts' && req.method === 'POST') {
        const { account: user } = account(req);
        const input = object(await body(req), ['alias', 'city', 'text', 'type']);
        const alias = text(input.alias, 60, 'pseudo');
        const city = text(input.city, 80, 'commune');
        const content = text(input.text, 500, 'message');
        const type = input.type === undefined ? 'local' : input.type;
        if (!['local', 'professionnel'].includes(type)) fail(400, 'type', 'Type de publication invalide.');
        const id = randomUUID();
        store.transaction(() => {
          actionLimit(user.id, 'post', 10);
          db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,type,status,created_at) VALUES (?,?,?,?,?,?,'pending',?)")
            .run(id, user.id, alias, city, content, type, timestamp());
        });
        return send(201, { id, status: 'pending' });
      }
      const report = url.pathname.match(/^\/api\/posts\/([^/]+)\/report$/u);
      if (report && req.method === 'POST') {
        const { account: user } = account(req);
        const id = uuid(report[1]);
        const reason = text(object(await body(req), ['reason']).reason, 500, 'signalement');
        store.transaction(() => {
          if (!db.prepare("SELECT id FROM posts WHERE id=? AND status='published'").get(id)) fail(404, 'not_found', 'Publication introuvable.');
          if (db.prepare('SELECT id FROM reports WHERE post_id=? AND reporter_id=?').get(id, user.id)) fail(409, 'duplicate', 'Publication déjà signalée.');
          actionLimit(user.id, 'report', 20);
          db.prepare('INSERT INTO reports(id,post_id,reporter_id,reason,created_at) VALUES (?,?,?,?,?)')
            .run(randomUUID(), id, user.id, reason, timestamp());
        });
        return send(201, { reported: true });
      }
      if (url.pathname === '/api/admin/posts' && req.method === 'GET') {
        account(req, true);
        const posts = db.prepare("SELECT id,alias,city,text,type,status,created_at FROM posts WHERE status IN ('pending','published') ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,created_at DESC,id DESC LIMIT 100").all();
        const reports = db.prepare("SELECT r.id,r.post_id,r.reason,r.created_at,p.text FROM reports r JOIN posts p ON p.id=r.post_id WHERE r.status='open' ORDER BY r.created_at LIMIT 100").all();
        return send(200, { posts, reports });
      }
      const moderation = url.pathname.match(/^\/api\/admin\/posts\/([^/]+)$/u);
      if (moderation && req.method === 'POST') {
        account(req, true);
        const id = uuid(moderation[1]);
        const action = object(await body(req), ['action']).action;
        if (!['publish', 'remove'].includes(action)) fail(400, 'action', 'Action invalide.');
        const result = action === 'publish'
          ? db.prepare("UPDATE posts SET status='published' WHERE id=? AND status='pending'").run(id)
          : db.prepare("UPDATE posts SET status='removed' WHERE id=? AND status IN ('pending','published')").run(id);
        if (!result.changes) fail(409, 'changed', 'Publication introuvable ou déjà modifiée.');
        return send(200, { status: action === 'publish' ? 'published' : 'removed' });
      }
      const review = url.pathname.match(/^\/api\/admin\/reports\/([^/]+)$/u);
      if (review && req.method === 'POST') {
        account(req, true);
        object(await body(req), []);
        const result = db.prepare("UPDATE reports SET status='resolved' WHERE id=? AND status='open'").run(uuid(review[1]));
        if (!result.changes) fail(409, 'changed', 'Signalement introuvable ou déjà traité.');
        return send(200, { resolved: true });
      }
      fail(404, 'not_found', 'Adresse introuvable.');
    } catch (error) {
      if (!(error instanceof ApiError)) console.error('Erreur du réseau local :', error);
      if (!res.headersSent) send(error instanceof ApiError ? error.status : 500,
        { error: error instanceof ApiError ? error.message : 'Erreur interne du réseau local.' });
    }
  });
  return { server, store, close: async () => {
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
  } };
}

if (require.main === module) {
  const port = Number(process.env.RESEAU_PORT || 3220);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('RESEAU_PORT invalide.');
  const app = createApplication();
  app.server.listen(port, '127.0.0.1', () => console.log(`Réseau local uniquement : http://127.0.0.1:${port}/`));
}

module.exports = { createApplication };
