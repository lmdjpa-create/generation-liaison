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
  ['/evenements', ['evenements.html', 'text/html; charset=utf-8']],
  ['/evenements.js', ['evenements.js', 'text/javascript; charset=utf-8']],
  ['/application.js', ['application-v2.js', 'text/javascript; charset=utf-8']],
  ['/application.css', ['application-v2.css', 'text/css; charset=utf-8']],
  ['/media/exemple-1.webm', ['media/exemple-1.webm', 'video/webm']],
  ['/media/exemple-2.webm', ['media/exemple-2.webm', 'video/webm']],
  ['/media/exemple-3.webm', ['media/exemple-3.webm', 'video/webm']]
]);
const headers = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; frame-src https://lmdjpa-create.github.io/generation-liaison/; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
};

const maxVideoBytes = 20 * 1024 * 1024;
function logInternalError(error) {
  const code = error && typeof error.code === 'string' && /^[A-Z0-9_]{1,60}$/u.test(error.code) ? error.code : 'INTERNAL';
  console.error('Erreur interne du réseau local.', code);
}
async function videoBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > maxVideoBytes) fail(413, 'too_large', 'Vidéo trop volumineuse (20 Mo maximum).');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sendVideo(req, res, content, type) {
  const bytes = Buffer.from(content);
  let start = 0;
  let end = bytes.length - 1;
  if (req.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/u.exec(req.headers.range);
    if (!match || (!match[1] && !match[2])) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${bytes.length}` }); return res.end();
    }
    if (!match[1]) {
      const suffix = Number(match[2]);
      if (!Number.isSafeInteger(suffix) || suffix < 1) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${bytes.length}` }); return res.end();
      }
      start = Math.max(0, bytes.length - suffix);
    } else {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), end);
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= bytes.length || end < start) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${bytes.length}` }); return res.end();
    }
  }
  res.writeHead(req.headers.range ? 206 : 200, {
    ...headers, 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
    ...(req.headers.range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {})
  });
  return res.end(bytes.subarray(start, end + 1));
}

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

function createApplication({ memory = false, now = () => Date.now(), mail = null, requireVerifiedEmail = false } = {}) {
  if ((mail && typeof mail.sendCode !== 'function') || (requireVerifiedEmail && !mail)) {
    throw new Error('La vérification email requiert un service d’envoi valide.');
  }
  const store = openStore({ memory, now });
  const auth = createAuth(store, { mail, requireVerifiedEmail });
  const { db } = store;
  const timestamp = () => new Date(now()).toISOString();
  function account(req, admin = false, verified = false) {
    if (!/^Bearer [a-f0-9]{64}$/i.test(req.headers.authorization || '')) fail(401, 'authentication_required', 'Connectez-vous au réseau.');
    const session = auth.authenticate(req.headers.authorization);
    if (admin && session.account.role !== 'admin') fail(403, 'forbidden', 'Accès administrateur requis.');
    if ((admin || verified) && requireVerifiedEmail && !session.account.email_verified) {
      fail(403, 'email_verification_required', 'Vérifiez votre adresse e-mail avant cette action.');
    }
    return session;
  }
  function publicUser(row) {
    const user = auth.user(row);
    return { role: user.role, emailVerified: user.emailVerified, emailAvailable: user.emailAvailable, verificationRequired: user.verificationRequired };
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
      if (url.pathname === '/health' && req.method === 'GET') {
        try {
          db.prepare('SELECT key FROM settings LIMIT 1').get();
          return send(200, { status: 'ok' });
        } catch (error) {
          logInternalError(error);
          return send(503, { status: 'unavailable' });
        }
      }
      const asset = assets.get(url.pathname);
      if (req.method === 'GET' && asset) {
        if (asset[1] !== 'video/webm') return send(200, await fs.readFile(path.join(__dirname, asset[0]), 'utf8'), asset[1]);
        return sendVideo(req, res, await fs.readFile(path.join(__dirname, asset[0])), asset[1]);
      }
      if (url.pathname === '/api/status' && req.method === 'GET') {
        return send(200, { emailAvailable: Boolean(mail), verificationRequired: requireVerifiedEmail });
      }
      if (url.pathname === '/api/register' && req.method === 'POST') {
        const result = await auth.register(await body(req), req.socket.remoteAddress);
        return send(201, { token: result.token, user: { role: result.user.role, emailVerified: result.user.emailVerified,
          emailAvailable: result.user.emailAvailable, verificationRequired: result.user.verificationRequired } });
      }
      if (url.pathname === '/api/login' && req.method === 'POST') {
        const result = await auth.login(await body(req), req.socket.remoteAddress);
        return send(200, { token: result.token, user: { role: result.user.role, emailVerified: result.user.emailVerified,
          emailAvailable: result.user.emailAvailable, verificationRequired: result.user.verificationRequired } });
      }
      if (url.pathname === '/api/me' && req.method === 'GET') {
        return send(200, publicUser(account(req).account));
      }
      if (url.pathname === '/api/my-posts' && req.method === 'GET') {
        const { account: user } = account(req);
        const cursors = url.searchParams.getAll('before');
        const statuses = url.searchParams.getAll('status');
        if ([...url.searchParams.keys()].some(key => !['before', 'status'].includes(key)) || cursors.length > 1 || statuses.length > 1 ||
            (statuses.length && !['pending', 'published', 'removed'].includes(statuses[0])) ||
            (cursors.length && !/^[a-zA-Z0-9-]{1,128}$/u.test(cursors[0]))) fail(400, 'filter', 'Recherche invalide.');
        const selectedStatus = statuses[0] || '';
        const cursor = cursors.length
          ? db.prepare("SELECT id,created_at FROM posts WHERE owner_id=? AND id=? AND (?='' OR status=?)")
            .get(user.id, cursors[0], selectedStatus, selectedStatus)
          : null;
        if (cursors.length && !cursor) fail(409, 'changed', 'La liste a changé. Actualisez vos publications.');
        const posts = db.prepare(`SELECT id,alias,city,text,type,status,created_at,
          EXISTS(SELECT 1 FROM event_announcements WHERE post_id=posts.id) AS is_event,
          EXISTS(SELECT 1 FROM post_videos WHERE post_id=posts.id) AS has_video
          FROM posts WHERE owner_id=? AND (?='' OR status=?)
          AND (?='' OR created_at < ? OR (created_at = ? AND id < ?))
          ORDER BY created_at DESC,id DESC LIMIT 21`).all(user.id, selectedStatus, selectedStatus, cursor ? cursor.id : '',
          cursor ? cursor.created_at : '', cursor ? cursor.created_at : '', cursor ? cursor.id : '');
        const hasMore = posts.length > 20;
        if (hasMore) posts.pop();
        return send(200, { posts, nextCursor: hasMore ? posts[posts.length - 1].id : null });
      }
      const withdraw = url.pathname.match(/^\/api\/my-posts\/([^/]+)\/withdraw$/u);
      if (withdraw && req.method === 'POST') {
        const { account: user } = account(req);
        const id = uuid(withdraw[1]);
        object(await body(req), []);
        const post = db.prepare('SELECT status FROM posts WHERE id=? AND owner_id=?').get(id, user.id);
        if (!post) fail(404, 'not_found', 'Publication introuvable.');
        const result = db.prepare("UPDATE posts SET status='removed' WHERE id=? AND owner_id=? AND status IN ('pending','published')").run(id, user.id);
        if (!result.changes) fail(409, 'changed', 'Cette publication a déjà été retirée.');
        return send(200, { status: 'removed' });
      }
      if (url.pathname === '/api/logout' && req.method === 'POST') {
        await body(req);
        return send(200, auth.logout(account(req).tokenHash));
      }
      if (url.pathname === '/api/account/password' && req.method === 'POST') {
        const session = account(req);
        return send(200, await auth.changePassword(session.account, session.tokenHash, await body(req), req.socket.remoteAddress));
      }
      if (url.pathname === '/api/email/send' && req.method === 'POST') {
        const session = account(req);
        object(await body(req), []);
        return send(200, await auth.sendVerification(session.account, session.tokenHash, req.socket.remoteAddress));
      }
      if (url.pathname === '/api/email/verify' && req.method === 'POST') {
        const session = account(req);
        const result = auth.verifyEmail(session.account, session.tokenHash, await body(req), req.socket.remoteAddress);
        return send(200, { emailVerified: result.user.emailVerified });
      }
      if (url.pathname === '/api/password/request' && req.method === 'POST') {
        return send(200, auth.requestReset(await body(req), req.socket.remoteAddress));
      }
      if (url.pathname === '/api/password/reset' && req.method === 'POST') {
        return send(200, await auth.resetPassword(await body(req), req.socket.remoteAddress));
      }
      if (url.pathname === '/api/service-draft' && req.method === 'GET') {
        const { account: user } = account(req);
        const draft = db.prepare('SELECT kind,title,city,description,revision,updated_at FROM service_drafts WHERE account_id=?').get(user.id);
        return send(200, { draft: draft || null });
      }
      if (url.pathname === '/api/service-draft' && (req.method === 'PUT' || req.method === 'DELETE')) {
        const { account: user } = account(req);
        const input = object(await body(req), req.method === 'PUT' ? ['kind', 'title', 'city', 'description', 'revision'] : ['revision']);
        const revision = input.revision === null ? null : uuid(input.revision);
        if (req.method === 'DELETE') {
          if (!revision) fail(400, 'invalid_input', 'Version du brouillon invalide.');
          const result = db.prepare('DELETE FROM service_drafts WHERE account_id=? AND revision=?').run(user.id, revision);
          if (!result.changes) fail(409, 'changed', 'Le brouillon a changé. Rechargez-le avant de le supprimer.');
          return send(200, { deleted: true });
        }
        if (!['offer', 'request'].includes(input.kind)) fail(400, 'invalid_input', 'Type de service invalide.');
        const title = text(input.title, 80, 'titre');
        const city = text(input.city, 80, 'commune');
        const description = text(input.description, 500, 'description');
        const nextRevision = store.transaction(() => {
          const current = db.prepare('SELECT revision FROM service_drafts WHERE account_id=?').get(user.id);
          if ((current ? current.revision : null) !== revision) fail(409, 'changed', 'Le brouillon a changé. Rechargez-le avant de l’enregistrer.');
          actionLimit(user.id, 'service_draft', 30);
          const next = randomUUID();
          db.prepare(`INSERT INTO service_drafts(account_id,kind,title,city,description,revision,updated_at)
            VALUES (?,?,?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET kind=excluded.kind,title=excluded.title,
            city=excluded.city,description=excluded.description,revision=excluded.revision,updated_at=excluded.updated_at`)
            .run(user.id, input.kind, title, city, description, next, timestamp());
          return next;
        });
        return send(200, { revision: nextRevision });
      }
      if (url.pathname === '/api/events' && req.method === 'GET') {
        const cursors = url.searchParams.getAll('before');
        const cities = url.searchParams.getAll('city');
        if ([...url.searchParams.keys()].some(key => !['before', 'city'].includes(key)) || cursors.length > 1 || cities.length > 1 ||
            (cities.length && (cities[0].length > 80 || /[\u0000-\u001f\u007f]/u.test(cities[0]))) ||
            (cursors.length && !/^[a-zA-Z0-9-]{1,128}$/u.test(cursors[0]))) fail(400, 'filter', 'Recherche invalide.');
        const cursor = cursors.length ? db.prepare(`SELECT p.id,p.created_at FROM posts p
          JOIN event_announcements e ON e.post_id=p.id WHERE p.id=? AND p.status='published'`).get(cursors[0]) : null;
        if (cursors.length && !cursor) fail(409, 'changed', 'Les annonces ont changé. Actualisez la liste.');
        const city = searchKey(cities[0] || '');
        const posts = db.prepare(`SELECT p.id,p.alias,p.city,p.text,p.created_at,e.event_date FROM posts p
          JOIN event_announcements e ON e.post_id=p.id WHERE p.status='published'
          AND (?='' OR reseau_search_key(p.city)=?)
          AND (?='' OR p.created_at < ? OR (p.created_at = ? AND p.id < ?))
          ORDER BY p.created_at DESC,p.id DESC LIMIT 101`).all(city, city, cursor ? cursor.id : '',
          cursor ? cursor.created_at : '', cursor ? cursor.created_at : '', cursor ? cursor.id : '');
        const hasMore = posts.length > 100;
        if (hasMore) posts.pop();
        return send(200, { posts, nextCursor: hasMore ? posts[posts.length - 1].id : null });
      }
      if (url.pathname === '/api/events' && req.method === 'POST') {
        const { account: user } = account(req, false, true);
        const input = object(await body(req), ['alias', 'city', 'title', 'date', 'time', 'description']);
        const alias = text(input.alias, 60, 'pseudo');
        const city = text(input.city, 80, 'commune');
        const title = text(input.title, 80, 'titre');
        const description = text(input.description, 500, 'description');
        const date = input.date;
        if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date) || date < '0001-01-01' ||
            !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
          fail(400, 'date', 'Date de l’événement invalide.');
        }
        const time = input.time === undefined ? '' : input.time;
        if (typeof time !== 'string' || (time && !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time))) {
          fail(400, 'time', 'Heure de début invalide.');
        }
        const id = randomUUID();
        store.transaction(() => {
          actionLimit(user.id, 'post', 10);
          db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,type,status,created_at) VALUES (?,?,?,?,?,'local','pending',?)")
            .run(id, user.id, alias, city, `Événement : ${title}\nDate : ${date}${time ? ` à ${time}` : ''}\n${description}`, timestamp());
          db.prepare('INSERT INTO event_announcements(post_id,event_date) VALUES (?,?)').run(id, date);
        });
        return send(201, { id, status: 'pending' });
      }
      if (url.pathname === '/api/posts' && req.method === 'GET') {
        const types = url.searchParams.getAll('type');
        const queries = url.searchParams.getAll('q');
        const cities = url.searchParams.getAll('city');
        const cursors = url.searchParams.getAll('before');
        if ([...url.searchParams.keys()].some(key => !['type', 'q', 'city', 'before'].includes(key)) || types.length > 1 || queries.length > 1 || cities.length > 1 || cursors.length > 1 ||
            (queries.length && (queries[0].length > 100 || /[\u0000-\u001f\u007f]/u.test(queries[0]))) ||
            (cities.length && (cities[0].length > 80 || /[\u0000-\u001f\u007f]/u.test(cities[0]))) ||
            (cursors.length && !/^[a-zA-Z0-9-]{1,128}$/u.test(cursors[0])) ||
            (types.length && !['local', 'professionnel'].includes(types[0]))) fail(400, 'filter', 'Recherche ou filtre invalide.');
        const fields = 'id,alias,city,text,type,created_at,EXISTS(SELECT 1 FROM post_videos WHERE post_id=posts.id) AS has_video';
        const type = types[0] || '';
        const query = searchKey(queries[0] || '');
        const city = searchKey(cities[0] || '');
        const cursor = cursors.length
          ? db.prepare("SELECT id,created_at FROM posts WHERE id=? AND status='published'").get(cursors[0])
          : null;
        if (cursors.length && !cursor) fail(409, 'changed', 'Le fil a changé. Actualisez les publications.');
        const posts = db.prepare(`SELECT ${fields} FROM posts WHERE status='published'
          AND (?='' OR type=?)
          AND (?='' OR instr(reseau_search_key(alias || ' ' || city || ' ' || text), ?) > 0)
          AND (?='' OR reseau_search_key(city)=?)
          AND (?='' OR created_at < ? OR (created_at = ? AND id < ?))
          ORDER BY created_at DESC,id DESC LIMIT 101`).all(type, type, query, query, city, city,
          cursor ? cursor.id : '', cursor ? cursor.created_at : '', cursor ? cursor.created_at : '', cursor ? cursor.id : '');
        const hasMore = posts.length > 100;
        if (hasMore) posts.pop();
        return send(200, { posts, nextCursor: hasMore ? posts[posts.length - 1].id : null });
      }
      if (url.pathname === '/api/posts' && req.method === 'POST') {
        const { account: user } = account(req, false, true);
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
      if (url.pathname === '/api/videos' && req.method === 'POST') {
        const { account: user } = account(req, false, true);
        const contentType = req.headers['content-type'];
        if (!['video/webm', 'video/mp4'].includes(contentType)) fail(415, 'content_type', 'Choisissez une vidéo WebM ou MP4.');
        if (Number(req.headers['content-length']) > maxVideoBytes) fail(413, 'too_large', 'Vidéo trop volumineuse (20 Mo maximum).');
        let metadata;
        try { metadata = JSON.parse(decodeURIComponent(req.headers['x-post-metadata'] || '')); }
        catch (error) {
          if (error instanceof SyntaxError || error instanceof URIError) fail(400, 'metadata', 'Informations de publication invalides.');
          throw error;
        }
        const input = object(metadata, ['alias', 'city', 'text', 'type']);
        const alias = text(input.alias, 60, 'pseudo');
        const city = text(input.city, 80, 'commune');
        const description = text(input.text, 500, 'message');
        if (!['local', 'professionnel'].includes(input.type)) fail(400, 'type', 'Type de publication invalide.');
        const content = await videoBody(req);
        const valid = contentType === 'video/webm'
          ? content.length >= 4 && content.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
          : content.length >= 12 && content.toString('ascii', 4, 8) === 'ftyp';
        if (!valid) fail(400, 'video', 'Le fichier ne correspond pas au format vidéo indiqué.');
        const id = randomUUID();
        store.transaction(() => {
          actionLimit(user.id, 'post', 10);
          db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,type,status,created_at) VALUES (?,?,?,?,?,?,'pending',?)")
            .run(id, user.id, alias, city, description, input.type, timestamp());
          db.prepare('INSERT INTO post_videos(post_id,content_type,content) VALUES (?,?,?)').run(id, contentType, content);
        });
        return send(201, { id, status: 'pending' });
      }
      const video = url.pathname.match(/^\/api\/posts\/([^/]+)\/video$/u);
      if (video && req.method === 'GET') {
        const id = uuid(video[1]);
        const record = db.prepare('SELECT p.status,p.owner_id,v.content_type,v.content FROM posts p JOIN post_videos v ON v.post_id=p.id WHERE p.id=?').get(id);
        if (!record || record.status === 'removed') fail(404, 'not_found', 'Vidéo introuvable.');
        if (record.status !== 'published') {
          const session = account(req);
          if (session.account.id !== record.owner_id) account(req, true);
        }
        return sendVideo(req, res, record.content, record.content_type);
      }
      const report = url.pathname.match(/^\/api\/posts\/([^/]+)\/report$/u);
      if (report && req.method === 'POST') {
        const { account: user } = account(req, false, true);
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
        const posts = db.prepare("SELECT id,alias,city,text,type,status,created_at,EXISTS(SELECT 1 FROM post_videos WHERE post_id=posts.id) AS has_video FROM posts WHERE status IN ('pending','published') ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,created_at DESC,id DESC LIMIT 100").all();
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
      if (!(error instanceof ApiError)) {
        logInternalError(error);
      }
      if (!res.headersSent) send(error instanceof ApiError ? error.status : 500,
        { error: error instanceof ApiError ? error.message : 'Erreur interne du réseau local.',
          ...(error instanceof ApiError ? { code: error.code } : {}) });
    }
  });
  return { server, store, close: async () => {
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await auth.drainMail();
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
