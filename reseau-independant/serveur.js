'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { isIP } = require('node:net');
const { randomUUID } = require('node:crypto');
const { createAuth } = require('../entraide-independante/auth');
const { createMail } = require('../entraide-independante/mail');
const { ApiError, fail, object, text, uuid } = require('../entraide-independante/validation');
const { readMailConfig } = require('./mail');
const { openStore, searchKey } = require('./store');

const assets = new Map([
  ['/', ['application-v2.html', 'text/html; charset=utf-8']],
  ['/evenements', ['evenements.html', 'text/html; charset=utf-8']],
  ['/evenements.js', ['evenements.js', 'text/javascript; charset=utf-8']],
  ['/dates-sorties.js', ['dates-sorties.js', 'text/javascript; charset=utf-8']],
  ['/application.js', ['application-v2.js', 'text/javascript; charset=utf-8']],
  ['/application.css', ['application-v2.css', 'text/css; charset=utf-8']],
  ['/media/exemple-1.webm', ['media/exemple-1.webm', 'video/webm']],
  ['/media/exemple-2.webm', ['media/exemple-2.webm', 'video/webm']],
  ['/media/exemple-3.webm', ['media/exemple-3.webm', 'video/webm']]
]);
const headers = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob:; media-src 'self' blob:; frame-src https://lmdjpa-create.github.io/generation-liaison/; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
};

const maxVideoBytes = 20 * 1024 * 1024;
const maxProfilePhotoBytes = 5 * 1024 * 1024;
const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
function validImage(type, content) {
  return type === 'image/jpeg' ? content.length >= 3 && content.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    : type === 'image/png' ? content.length >= 8 && content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    : type === 'image/webp' && content.length >= 12 && content.toString('ascii', 0, 4) === 'RIFF' && content.toString('ascii', 8, 12) === 'WEBP';
}
const categories = ['rencontre', 'bal', 'soiree', 'promenade', 'atelier', 'nouvelle', 'autre'];
function postCategory(value) {
  if (value === undefined || value === '') return null;
  if (!categories.includes(value)) fail(400, 'category', 'Type de sortie invalide.');
  return value;
}
function postTopic(value) {
  if (value === undefined || value === '') return null;
  if (!['service', 'troc'].includes(value)) fail(400, 'topic', 'Sujet de publication invalide.');
  return value;
}
function feedFormat(values) {
  if (values.length > 1 || (values.length && !['photo', 'video', 'event', 'service', 'troc'].includes(values[0]))) {
    fail(400, 'filter', 'Format de publication invalide.');
  }
  return values[0] || '';
}
function categoryFilter(values) {
  if (values.length > 1 || (values.length && ![...categories, 'non-classe'].includes(values[0]))) {
    fail(400, 'filter', 'Recherche invalide.');
  }
  return values[0] || '';
}
function sortOrder(values, allowed = ['recent', 'oldest']) {
  if (values.length > 1 || (values.length && !allowed.includes(values[0]))) {
    fail(400, 'filter', 'Tri invalide.');
  }
  return values[0] || 'recent';
}
function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value) && value >= '0001-01-01' &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}
function eventLink(value, code = 'event_link') {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > 500 || /[\s\u0000-\u001f\u007f]/u.test(value)) {
    fail(400, code, 'Indiquez un lien HTTPS valide, sans identifiant ni mot de passe.');
  }
  let url;
  try { url = new URL(value); }
  catch { fail(400, code, 'Indiquez un lien HTTPS valide, sans identifiant ni mot de passe.'); }
  const host = url.hostname.replace(/\.$/u, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !host.includes('.') ||
      isIP(host.replace(/^\[|\]$/gu, '')) || /(?:^|\.)(?:localhost|local|internal)$/iu.test(host)) {
    fail(400, code, 'Indiquez un lien HTTPS public, sans identifiant ni mot de passe.');
  }
  return url.href;
}
function eventInput(value) {
  const input = object(value, ['alias', 'city', 'title', 'date', 'time', 'description', 'link', 'category']);
  const alias = text(input.alias, 60, 'pseudo');
  const city = text(input.city, 80, 'commune');
  const title = text(input.title, 80, 'titre');
  const description = text(input.description, 500, 'description');
  const link = eventLink(input.link);
  const category = postCategory(input.category);
  const date = input.date;
  if (!validDate(date)) fail(400, 'date', 'Date de l’événement invalide.');
  const time = input.time === undefined ? '' : input.time;
  if (typeof time !== 'string' || (time && !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time))) {
    fail(400, 'time', 'Heure de début invalide.');
  }
  return { alias, city, title, description, link, category, date, time };
}
function omitEmptyEventLink(post) {
  if (post.event_link === null) delete post.event_link;
  if (post.event_date === null) delete post.event_date;
  if (post.source_link === null) delete post.source_link;
  if (post.category === null) delete post.category;
  if (post.topic === null) delete post.topic;
  if (!post.has_image) delete post.has_image;
  if (!post.has_profile_photo) delete post.has_profile_photo;
  return post;
}
function logInternalError(error) {
  const code = error && typeof error.code === 'string' && /^[A-Z0-9_]{1,60}$/u.test(error.code) ? error.code : 'INTERNAL';
  console.error('Erreur interne du réseau local.', code);
}
async function mediaBody(req, maxBytes = maxVideoBytes) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > maxBytes) fail(413, 'too_large', `Fichier trop volumineux (${maxBytes / 1024 / 1024} Mo maximum).`);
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
  function insertEvent(id, owner, event) {
    db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,type,status,created_at,category) VALUES (?,?,?,?,?,'local','pending',?,?)")
      .run(id, owner, event.alias, event.city, `Événement : ${event.title}\nDate : ${event.date}${event.time ? ` à ${event.time}` : ''}\n${event.description}`, timestamp(), event.category);
    db.prepare('INSERT INTO event_announcements(post_id,event_date,event_link) VALUES (?,?,?)').run(id, event.date, event.link);
  }
  const personalReaction = db.prepare(`SELECT
    EXISTS(SELECT 1 FROM post_likes WHERE account_id=? AND post_id=?) AS liked,
    EXISTS(SELECT 1 FROM post_favorites WHERE account_id=? AND post_id=?) AS favorite`);
  const personalFollow = db.prepare(`SELECT owner_id=? AS own,
    EXISTS(SELECT 1 FROM account_follows WHERE follower_id=? AND followed_id=posts.owner_id) AS following
    FROM posts WHERE id=?`);
  function withPersonalReactions(posts, accountId) {
    if (!accountId) return posts;
    return posts.map(post => {
      const state = personalReaction.get(accountId, post.id, accountId, post.id);
      const follow = personalFollow.get(accountId, accountId, post.id);
      return { ...post, liked: Boolean(state.liked), favorite: Boolean(state.favorite),
        own: Boolean(follow.own), following: Boolean(follow.following) };
    });
  }
  const feedFields = `posts.id,posts.alias,posts.city,posts.text,posts.type,posts.created_at,posts.source_link,posts.category,posts.topic,
    EXISTS(SELECT 1 FROM post_videos WHERE post_id=posts.id) AS has_video,
    EXISTS(SELECT 1 FROM post_images WHERE post_id=posts.id) AS has_image,
    EXISTS(SELECT 1 FROM profile_photos WHERE account_id=posts.owner_id AND status='published') AS has_profile_photo,
    (SELECT event_link FROM event_announcements WHERE post_id=posts.id) AS event_link,
    (SELECT event_date FROM event_announcements WHERE post_id=posts.id) AS event_date,
    (SELECT COUNT(*) FROM post_likes WHERE post_id=posts.id) AS likes_count`;
  function adminReportsPage(after) {
    const cursor = after ? db.prepare("SELECT id,created_at FROM reports WHERE id=? AND status='open'").get(after) : null;
    if (after && !cursor) fail(409, 'changed', 'Les signalements ont changé. Actualisez la modération.');
    const reports = db.prepare(`SELECT r.id,r.post_id,r.reason,r.created_at,p.text,
      (SELECT event_date FROM event_announcements WHERE post_id=p.id) AS event_date
      FROM reports r JOIN posts p ON p.id=r.post_id WHERE r.status='open'
      AND (?='' OR (r.created_at,r.id) > (?,?))
      ORDER BY r.created_at ASC,r.id ASC LIMIT 101`)
      .all(after, cursor ? cursor.created_at : '', cursor ? cursor.id : '');
    const hasMore = reports.length > 100;
    if (hasMore) reports.pop();
    reports.forEach(report => { if (report.event_date === null) delete report.event_date; });
    return { reports, nextCursor: hasMore ? reports[reports.length - 1].id : null };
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
      if (url.pathname === '/api/profile-photo' && req.method === 'GET') {
        const { account: user } = account(req);
        const rows = db.prepare('SELECT status FROM profile_photos WHERE account_id=?').all(user.id);
        return send(200, { published: rows.some(row => row.status === 'published'), pending: rows.some(row => row.status === 'pending') });
      }
      if (url.pathname === '/api/profile-photo' && req.method === 'POST') {
        const { account: user } = account(req, false, true);
        const type = req.headers['content-type'];
        if (!imageTypes.includes(type)) fail(415, 'content_type', 'Choisissez une photo JPEG, PNG ou WebP.');
        if (Number(req.headers['content-length']) > maxProfilePhotoBytes) fail(413, 'too_large', 'Fichier trop volumineux (5 Mo maximum).');
        const content = await mediaBody(req, maxProfilePhotoBytes);
        account(req, false, true);
        if (!validImage(type, content)) fail(400, 'image', 'Le fichier ne correspond pas au format indiqué.');
        store.transaction(() => {
          actionLimit(user.id, 'profile_photo', 10);
          db.prepare("DELETE FROM profile_photos WHERE account_id=? AND status='pending'").run(user.id);
          db.prepare("INSERT INTO profile_photos(id,account_id,status,content_type,content,created_at) VALUES (?,?,'pending',?,?,?)")
            .run(randomUUID(), user.id, type, content, timestamp());
        });
        return send(201, { status: 'pending' });
      }
      if (url.pathname === '/api/profile-photo' && req.method === 'DELETE') {
        const { account: user } = account(req);
        db.prepare('DELETE FROM profile_photos WHERE account_id=?').run(user.id);
        return send(200, { removed: true });
      }
      const ownProfilePhoto = url.pathname.match(/^\/api\/profile-photo\/(pending|published)$/u);
      if (ownProfilePhoto && req.method === 'GET') {
        const { account: user } = account(req);
        const photo = db.prepare('SELECT content_type,content FROM profile_photos WHERE account_id=? AND status=?').get(user.id, ownProfilePhoto[1]);
        if (!photo) fail(404, 'not_found', 'Photo introuvable.');
        return sendVideo(req, res, photo.content, photo.content_type);
      }
      if (url.pathname === '/api/favorites' && req.method === 'GET') {
        const { account: user } = account(req);
        const cursors = url.searchParams.getAll('before');
        if ([...url.searchParams.keys()].some(key => key !== 'before') || cursors.length > 1 ||
            (cursors.length && !/^[a-zA-Z0-9-]{1,128}$/u.test(cursors[0]))) fail(400, 'filter', 'Recherche invalide.');
        const cursor = cursors.length ? db.prepare(`SELECT f.post_id,f.created_at FROM post_favorites f
          JOIN posts p ON p.id=f.post_id WHERE f.account_id=? AND f.post_id=? AND p.status='published'`).get(user.id, cursors[0]) : null;
        if (cursors.length && !cursor) fail(409, 'changed', 'Les favoris ont changé. Actualisez la liste.');
        const posts = db.prepare(`SELECT ${feedFields} FROM posts JOIN post_favorites f ON f.post_id=posts.id
          WHERE f.account_id=? AND posts.status='published'
          AND (?='' OR f.created_at < ? OR (f.created_at = ? AND posts.id < ?))
          ORDER BY f.created_at DESC,posts.id DESC LIMIT 21`).all(user.id, cursor ? cursor.post_id : '',
          cursor ? cursor.created_at : '', cursor ? cursor.created_at : '', cursor ? cursor.post_id : '');
        const hasMore = posts.length > 20;
        if (hasMore) posts.pop();
        return send(200, { posts: withPersonalReactions(posts.map(omitEmptyEventLink), user.id), nextCursor: hasMore ? posts[posts.length - 1].id : null });
      }
      if (url.pathname === '/api/following' && req.method === 'GET') {
        const { account: user } = account(req);
        const values = url.searchParams.getAll('before');
        if ([...url.searchParams.keys()].some(key => key !== 'before') || values.length > 1 ||
            (values.length && !/^[a-f0-9-]{36}$/iu.test(values[0]))) fail(400, 'filter', 'Recherche invalide.');
        const cursor = values.length ? db.prepare('SELECT id,created_at FROM account_follows WHERE follower_id=? AND id=?').get(user.id, uuid(values[0])) : null;
        if (values.length && !cursor) fail(409, 'changed', 'Vos abonnements ont changé. Actualisez la liste.');
        const follows = db.prepare(`SELECT f.id,p.alias,p.city FROM account_follows f
          LEFT JOIN posts p ON p.id=(SELECT id FROM posts WHERE owner_id=f.followed_id AND status='published' ORDER BY created_at DESC,id DESC LIMIT 1)
          WHERE f.follower_id=? AND (?='' OR (f.created_at,f.id) < (?,?))
          ORDER BY f.created_at DESC,f.id DESC LIMIT 21`)
          .all(user.id, cursor ? cursor.id : '', cursor ? cursor.created_at : '', cursor ? cursor.id : '');
        const hasMore = follows.length > 20;
        if (hasMore) follows.pop();
        return send(200, { follows, nextCursor: hasMore ? follows[follows.length - 1].id : null });
      }
      const following = url.pathname.match(/^\/api\/following\/([^/]+)$/u);
      if (following && req.method === 'DELETE') {
        const { account: user } = account(req);
        const result = db.prepare('DELETE FROM account_follows WHERE follower_id=? AND id=?').run(user.id, uuid(following[1]));
        if (!result.changes) fail(404, 'not_found', 'Abonnement introuvable.');
        return send(200, { removed: true });
      }
      const followPost = url.pathname.match(/^\/api\/posts\/([^/]+)\/follow$/u);
      if (followPost && req.method === 'POST') {
        const { account: user } = account(req, false, true);
        const id = uuid(followPost[1]);
        const input = object(await body(req), ['active']);
        account(req, false, true);
        if (typeof input.active !== 'boolean') fail(400, 'invalid_input', 'Action invalide.');
        store.transaction(() => {
          const post = db.prepare("SELECT owner_id FROM posts WHERE id=? AND status='published'").get(id);
          if (!post) fail(404, 'not_found', 'Publication introuvable.');
          if (post.owner_id === user.id) fail(400, 'invalid_follow', 'Vous ne pouvez pas suivre votre propre compte.');
          const exists = db.prepare('SELECT 1 FROM account_follows WHERE follower_id=? AND followed_id=?').get(user.id, post.owner_id);
          if (input.active && !exists) {
            actionLimit(user.id, 'follow', 180);
            db.prepare('INSERT INTO account_follows(id,follower_id,followed_id,created_at) VALUES (?,?,?,?)')
              .run(randomUUID(), user.id, post.owner_id, timestamp());
          } else if (!input.active && exists) {
            db.prepare('DELETE FROM account_follows WHERE follower_id=? AND followed_id=?').run(user.id, post.owner_id);
          }
        });
        return send(200, { following: input.active });
      }
      const reaction = url.pathname.match(/^\/api\/posts\/([^/]+)\/reaction$/u);
      if (reaction && req.method === 'POST') {
        const { account: user } = account(req, false, true);
        const id = uuid(reaction[1]);
        const input = object(await body(req), ['kind', 'active']);
        if (!['like', 'favorite'].includes(input.kind) || typeof input.active !== 'boolean') {
          fail(400, 'invalid_input', 'Action invalide.');
        }
        const table = input.kind === 'like' ? 'post_likes' : 'post_favorites';
        const result = store.transaction(() => {
          if (!db.prepare("SELECT id FROM posts WHERE id=? AND status='published'").get(id)) fail(404, 'not_found', 'Publication introuvable.');
          const exists = Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE account_id=? AND post_id=?`).get(user.id, id));
          if (input.active && !exists) {
            actionLimit(user.id, `post_${input.kind}`, 180);
            db.prepare(`INSERT INTO ${table}(account_id,post_id,created_at) VALUES (?,?,?)`).run(user.id, id, timestamp());
          } else if (!input.active && exists) {
            db.prepare(`DELETE FROM ${table} WHERE account_id=? AND post_id=?`).run(user.id, id);
          }
          const state = personalReaction.get(user.id, id, user.id, id);
          return { liked: Boolean(state.liked), favorite: Boolean(state.favorite),
            likes_count: db.prepare('SELECT COUNT(*) AS count FROM post_likes WHERE post_id=?').get(id).count };
        });
        return send(200, result);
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
        const posts = db.prepare(`SELECT id,alias,city,text,type,status,created_at,source_link,category,topic,
          EXISTS(SELECT 1 FROM event_announcements WHERE post_id=posts.id) AS is_event,
          (SELECT event_link FROM event_announcements WHERE post_id=posts.id) AS event_link,
          (SELECT event_date FROM event_announcements WHERE post_id=posts.id) AS event_date,
          EXISTS(SELECT 1 FROM post_videos WHERE post_id=posts.id) AS has_video,
          EXISTS(SELECT 1 FROM post_images WHERE post_id=posts.id) AS has_image
          FROM posts WHERE owner_id=? AND (?='' OR status=?)
          AND (?='' OR created_at < ? OR (created_at = ? AND id < ?))
          ORDER BY created_at DESC,id DESC LIMIT 21`).all(user.id, selectedStatus, selectedStatus, cursor ? cursor.id : '',
          cursor ? cursor.created_at : '', cursor ? cursor.created_at : '', cursor ? cursor.id : '');
        const hasMore = posts.length > 20;
        if (hasMore) posts.pop();
        return send(200, { posts: posts.map(omitEmptyEventLink), nextCursor: hasMore ? posts[posts.length - 1].id : null });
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
        const queries = url.searchParams.getAll('q');
        const fromDates = url.searchParams.getAll('from');
        const untilDates = url.searchParams.getAll('until');
        const category = categoryFilter(url.searchParams.getAll('category'));
        const sort = sortOrder(url.searchParams.getAll('sort'), ['recent', 'oldest', 'event-date-asc', 'event-date-desc']);
        if ([...url.searchParams.keys()].some(key => !['before', 'city', 'q', 'category', 'sort', 'from', 'until'].includes(key)) || cursors.length > 1 || cities.length > 1 || queries.length > 1 ||
            (cities.length && (cities[0].length > 80 || /[\u0000-\u001f\u007f]/u.test(cities[0]))) ||
            (queries.length && (queries[0].length > 100 || /[\u0000-\u001f\u007f]/u.test(queries[0]))) ||
            (cursors.length && !/^[a-zA-Z0-9-]{1,128}$/u.test(cursors[0]))) fail(400, 'filter', 'Recherche invalide.');
        if (fromDates.length > 1 || untilDates.length > 1 ||
            (fromDates.length && !validDate(fromDates[0])) || (untilDates.length && !validDate(untilDates[0])) ||
            (fromDates.length && untilDates.length && fromDates[0] > untilDates[0])) {
          fail(400, 'date_filter', 'Indiquez une période valide : la date de début doit précéder ou égaler la date de fin.');
        }
        const cursor = cursors.length ? db.prepare(`SELECT p.id,p.created_at,e.event_date FROM posts p
          JOIN event_announcements e ON e.post_id=p.id WHERE p.id=? AND p.status='published'`).get(cursors[0]) : null;
        if (cursors.length && !cursor) fail(409, 'changed', 'Les annonces ont changé. Actualisez la liste.');
        const city = searchKey(cities[0] || '');
        const query = searchKey(queries[0] || '');
        const ascending = sort === 'oldest' || sort === 'event-date-asc';
        const comparison = ascending ? '>' : '<';
        const direction = ascending ? 'ASC' : 'DESC';
        const field = sort.startsWith('event-date-') ? 'e.event_date' : 'p.created_at';
        const cursorDate = cursor ? (field === 'e.event_date' ? cursor.event_date : cursor.created_at) : '';
        const posts = db.prepare(`SELECT p.id,p.alias,p.city,p.text,p.created_at,p.category,e.event_date,e.event_link,
          EXISTS(SELECT 1 FROM post_images WHERE post_id=p.id) AS has_image,
          EXISTS(SELECT 1 FROM post_videos WHERE post_id=p.id) AS has_video FROM posts p
          JOIN event_announcements e ON e.post_id=p.id WHERE p.status='published'
          AND (?='' OR reseau_search_key(p.city)=?)
          AND (?='' OR instr(reseau_search_key(p.alias || ' ' || p.city || ' ' || p.text), ?) > 0)
          AND (?='' OR (?='non-classe' AND p.category IS NULL) OR p.category=?)
          AND (?='' OR e.event_date>=?) AND (?='' OR e.event_date<=?)
          AND (?='' OR (${field},p.created_at,p.id) ${comparison} (?,?,?))
          ORDER BY ${field} ${direction},p.created_at ${direction},p.id ${direction} LIMIT 101`)
          .all(city, city, query, query, category, category, category, fromDates[0] || '', fromDates[0] || '', untilDates[0] || '', untilDates[0] || '', cursor ? cursor.id : '', cursorDate,
            cursor ? cursor.created_at : '', cursor ? cursor.id : '');
        const hasMore = posts.length > 100;
        if (hasMore) posts.pop();
        return send(200, { posts: posts.map(post => {
          if (!post.has_video) delete post.has_video;
          return omitEmptyEventLink(post);
        }), nextCursor: hasMore ? posts[posts.length - 1].id : null });
      }
      if (url.pathname === '/api/events' && req.method === 'POST') {
        const { account: user } = account(req, false, true);
        const event = eventInput(await body(req));
        const id = randomUUID();
        store.transaction(() => {
          actionLimit(user.id, 'post', 10);
          insertEvent(id, user.id, event);
        });
        return send(201, { id, status: 'pending' });
      }
      if (url.pathname === '/api/posts' && req.method === 'GET') {
        const types = url.searchParams.getAll('type');
        const queries = url.searchParams.getAll('q');
        const cities = url.searchParams.getAll('city');
        const cursors = url.searchParams.getAll('before');
        const following = url.searchParams.getAll('following');
        const category = categoryFilter(url.searchParams.getAll('category'));
        const format = feedFormat(url.searchParams.getAll('format'));
        const sort = sortOrder(url.searchParams.getAll('sort'));
        if ([...url.searchParams.keys()].some(key => !['type', 'q', 'city', 'before', 'category', 'sort', 'following', 'format'].includes(key)) || types.length > 1 || queries.length > 1 || cities.length > 1 || cursors.length > 1 || following.length > 1 ||
            (following.length && following[0] !== '1') ||
            (queries.length && (queries[0].length > 100 || /[\u0000-\u001f\u007f]/u.test(queries[0]))) ||
            (cities.length && (cities[0].length > 80 || /[\u0000-\u001f\u007f]/u.test(cities[0]))) ||
            (cursors.length && !/^[a-zA-Z0-9-]{1,128}$/u.test(cursors[0])) ||
            (types.length && !['local', 'professionnel'].includes(types[0]))) fail(400, 'filter', 'Recherche ou filtre invalide.');
        const user = req.headers.authorization ? account(req).account : null;
        if (following.length && !user) fail(401, 'authentication_required', 'Connectez-vous pour voir les personnes suivies.');
        const type = types[0] || '';
        const query = searchKey(queries[0] || '');
        const city = searchKey(cities[0] || '');
        const cursor = cursors.length
          ? db.prepare("SELECT id,created_at FROM posts WHERE id=? AND status='published'").get(cursors[0])
          : null;
        if (cursors.length && !cursor) fail(409, 'changed', 'Le fil a changé. Actualisez les publications.');
        const comparison = sort === 'oldest' ? '>' : '<';
        const direction = sort === 'oldest' ? 'ASC' : 'DESC';
        const posts = db.prepare(`SELECT ${feedFields} FROM posts WHERE status='published'
          AND (?=0 OR EXISTS(SELECT 1 FROM account_follows WHERE follower_id=? AND followed_id=posts.owner_id))
          AND (?='' OR type=?)
          AND (?='' OR instr(reseau_search_key(alias || ' ' || city || ' ' || text), ?) > 0)
          AND (?='' OR reseau_search_key(city)=?)
          AND (?='' OR (?='non-classe' AND category IS NULL) OR category=?)
          AND (?='' OR (?='photo' AND EXISTS(SELECT 1 FROM post_images WHERE post_id=posts.id))
            OR (?='video' AND EXISTS(SELECT 1 FROM post_videos WHERE post_id=posts.id))
            OR (?='event' AND EXISTS(SELECT 1 FROM event_announcements WHERE post_id=posts.id))
            OR (? IN ('service','troc') AND topic=?))
          AND (?='' OR created_at ${comparison} ? OR (created_at = ? AND id ${comparison} ?))
          ORDER BY created_at ${direction},id ${direction} LIMIT 101`).all(following.length, user ? user.id : '', type, type, query, query, city, city, category, category, category,
          format, format, format, format, format, format,
          cursor ? cursor.id : '', cursor ? cursor.created_at : '', cursor ? cursor.created_at : '', cursor ? cursor.id : '');
        const hasMore = posts.length > 100;
        if (hasMore) posts.pop();
        return send(200, { posts: withPersonalReactions(posts.map(omitEmptyEventLink), user && user.id), nextCursor: hasMore ? posts[posts.length - 1].id : null });
      }
      if (url.pathname === '/api/posts' && req.method === 'POST') {
        const { account: user } = account(req, false, true);
        const input = object(await body(req), ['alias', 'city', 'text', 'type', 'link', 'category', 'topic']);
        const alias = text(input.alias, 60, 'pseudo');
        const city = text(input.city, 80, 'commune');
        const content = text(input.text, 500, 'message');
        const type = input.type === undefined ? 'local' : input.type;
        const link = eventLink(input.link, 'source_link');
        const category = postCategory(input.category);
        const topic = postTopic(input.topic);
        if (!['local', 'professionnel'].includes(type)) fail(400, 'type', 'Type de publication invalide.');
        const id = randomUUID();
        store.transaction(() => {
          actionLimit(user.id, 'post', 10);
          db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,type,status,created_at,source_link,category,topic) VALUES (?,?,?,?,?,?,'pending',?,?,?,?)")
            .run(id, user.id, alias, city, content, type, timestamp(), link, category, topic);
        });
        return send(201, { id, status: 'pending' });
      }
      if (['/api/videos', '/api/images', '/api/events/media'].includes(url.pathname) && req.method === 'POST') {
        const { account: user } = account(req, false, true);
        const isEvent = url.pathname === '/api/events/media';
        const contentType = req.headers['content-type'];
        const videoTypes = ['video/webm', 'video/mp4'];
        const isImage = isEvent ? imageTypes.includes(contentType) : url.pathname === '/api/images';
        const allowed = isEvent ? [...imageTypes, ...videoTypes] : isImage ? imageTypes : videoTypes;
        if (!allowed.includes(contentType)) fail(415, 'content_type', isEvent ? 'Choisissez une photo JPEG, PNG ou WebP, ou une vidéo WebM ou MP4.' : isImage ? 'Choisissez une image JPEG, PNG ou WebP.' : 'Choisissez une vidéo WebM ou MP4.');
        if (Number(req.headers['content-length']) > maxVideoBytes) fail(413, 'too_large', 'Fichier trop volumineux (20 Mo maximum).');
        let metadata;
        try { metadata = JSON.parse(decodeURIComponent(req.headers['x-post-metadata'] || '')); }
        catch (error) {
          if (error instanceof SyntaxError || error instanceof URIError) fail(400, 'metadata', 'Informations de publication invalides.');
          throw error;
        }
        const event = isEvent ? eventInput(metadata) : null;
        const input = isEvent ? null : object(metadata, ['alias', 'city', 'text', 'type', 'link', 'category', 'topic']);
        const alias = isEvent ? null : text(input.alias, 60, 'pseudo');
        const city = isEvent ? null : text(input.city, 80, 'commune');
        const description = isEvent ? null : text(input.text, 500, 'message');
        const link = isEvent ? null : eventLink(input.link, 'source_link');
        const category = isEvent ? null : postCategory(input.category);
        const topic = isEvent ? null : postTopic(input.topic);
        if (!isEvent && !['local', 'professionnel'].includes(input.type)) fail(400, 'type', 'Type de publication invalide.');
        const content = await mediaBody(req);
        account(req, false, true);
        const valid = isImage ? validImage(contentType, content) : contentType === 'video/webm'
          ? content.length >= 4 && content.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
          : content.length >= 12 && content.toString('ascii', 4, 8) === 'ftyp';
        if (!valid) fail(400, isImage ? 'image' : 'video', 'Le fichier ne correspond pas au format indiqué.');
        const id = randomUUID();
        store.transaction(() => {
          actionLimit(user.id, 'post', 10);
          if (isEvent) insertEvent(id, user.id, event);
          else db.prepare("INSERT INTO posts(id,owner_id,alias,city,text,type,status,created_at,source_link,category,topic) VALUES (?,?,?,?,?,?,'pending',?,?,?,?)")
            .run(id, user.id, alias, city, description, input.type, timestamp(), link, category, topic);
          db.prepare(`INSERT INTO ${isImage ? 'post_images' : 'post_videos'}(post_id,content_type,content) VALUES (?,?,?)`).run(id, contentType, content);
        });
        return send(201, { id, status: 'pending' });
      }
      const publicProfilePhoto = url.pathname.match(/^\/api\/posts\/([^/]+)\/profile-photo$/u);
      if (publicProfilePhoto && req.method === 'GET') {
        const photo = db.prepare(`SELECT f.content_type,f.content FROM posts p
          JOIN profile_photos f ON f.account_id=p.owner_id AND f.status='published'
          WHERE p.id=? AND p.status='published'`).get(uuid(publicProfilePhoto[1]));
        if (!photo) fail(404, 'not_found', 'Photo introuvable.');
        return sendVideo(req, res, photo.content, photo.content_type);
      }
      const media = url.pathname.match(/^\/api\/posts\/([^/]+)\/(video|image)$/u);
      if (media && req.method === 'GET') {
        const id = uuid(media[1]);
        const table = media[2] === 'image' ? 'post_images' : 'post_videos';
        const record = db.prepare(`SELECT p.status,p.owner_id,v.content_type,v.content FROM posts p JOIN ${table} v ON v.post_id=p.id WHERE p.id=?`).get(id);
        if (!record || record.status === 'removed') fail(404, 'not_found', 'Média introuvable.');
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
        const values = url.searchParams.getAll('before');
        if ([...url.searchParams.keys()].some(key => key !== 'before') || values.length > 1 ||
            (values.length && !/^(?:pending|published)\.[a-zA-Z0-9-]{1,128}$/u.test(values[0]))) {
          fail(400, 'filter', 'Recherche invalide.');
        }
        const [cursorStatus, cursorId] = values.length ? values[0].split('.') : ['', ''];
        const cursor = cursorId ? db.prepare("SELECT id,status,created_at FROM posts WHERE id=? AND status=?").get(cursorId, cursorStatus) : null;
        if (cursorId && !cursor) fail(409, 'changed', 'Les publications ont changé. Actualisez la modération.');
        const rank = cursorStatus === 'published' ? 1 : 0;
        const posts = db.prepare(`SELECT id,alias,city,text,type,status,created_at,source_link,category,topic,
          EXISTS(SELECT 1 FROM post_videos WHERE post_id=posts.id) AS has_video,
          EXISTS(SELECT 1 FROM post_images WHERE post_id=posts.id) AS has_image,
          (SELECT event_link FROM event_announcements WHERE post_id=posts.id) AS event_link,
          (SELECT event_date FROM event_announcements WHERE post_id=posts.id) AS event_date
          FROM posts WHERE status IN ('pending','published') AND (?='' OR
          CASE status WHEN 'pending' THEN 0 ELSE 1 END > ? OR
          (CASE status WHEN 'pending' THEN 0 ELSE 1 END = ? AND (created_at,id) < (?,?)))
          ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,created_at DESC,id DESC LIMIT 101`)
          .all(cursorId, rank, rank, cursor ? cursor.created_at : '', cursorId);
        const hasMore = posts.length > 100;
        if (hasMore) posts.pop();
        const reportPage = adminReportsPage('');
        return send(200, { posts: posts.map(omitEmptyEventLink), reports: reportPage.reports,
          nextPostsCursor: hasMore ? `${posts[posts.length - 1].status}.${posts[posts.length - 1].id}` : null,
          nextReportsCursor: reportPage.nextCursor });
      }
      if (url.pathname === '/api/admin/profile-photos' && req.method === 'GET') {
        account(req, true);
        const values = url.searchParams.getAll('after');
        if ([...url.searchParams.keys()].some(key => key !== 'after') || values.length > 1 ||
            (values.length && !/^[a-f0-9-]{36}$/iu.test(values[0]))) fail(400, 'filter', 'Recherche invalide.');
        const cursor = values.length ? db.prepare('SELECT id,created_at FROM profile_photos WHERE id=?').get(uuid(values[0])) : null;
        if (values.length && !cursor) fail(409, 'changed', 'Les photos ont changé. Actualisez la modération.');
        const photos = db.prepare(`SELECT f.id,f.status,f.created_at,
          (SELECT alias FROM posts WHERE owner_id=f.account_id AND status IN ('pending','published') ORDER BY created_at DESC,id DESC LIMIT 1) AS alias
          FROM profile_photos f WHERE (?='' OR (f.created_at,f.id) > (?,?)) ORDER BY f.created_at,f.id LIMIT 101`)
          .all(cursor ? cursor.id : '', cursor ? cursor.created_at : '', cursor ? cursor.id : '');
        const hasMore = photos.length > 100;
        if (hasMore) photos.pop();
        return send(200, { photos, nextCursor: hasMore ? photos[photos.length - 1].id : null });
      }
      const adminProfilePhoto = url.pathname.match(/^\/api\/admin\/profile-photos\/([^/]+)$/u);
      if (adminProfilePhoto && req.method === 'GET') {
        account(req, true);
        const photo = db.prepare('SELECT content_type,content FROM profile_photos WHERE id=?').get(uuid(adminProfilePhoto[1]));
        if (!photo) fail(404, 'not_found', 'Photo introuvable.');
        return sendVideo(req, res, photo.content, photo.content_type);
      }
      if (adminProfilePhoto && req.method === 'POST') {
        account(req, true);
        const id = uuid(adminProfilePhoto[1]);
        const action = object(await body(req), ['action']).action;
        account(req, true);
        if (!['publish', 'remove'].includes(action)) fail(400, 'action', 'Action invalide.');
        store.transaction(() => {
          const photo = db.prepare('SELECT account_id,status FROM profile_photos WHERE id=?').get(id);
          if (!photo || (action === 'publish' && photo.status !== 'pending')) fail(409, 'changed', 'Photo introuvable ou déjà modifiée.');
          if (action === 'publish') {
            db.prepare("DELETE FROM profile_photos WHERE account_id=? AND status='published'").run(photo.account_id);
            db.prepare("UPDATE profile_photos SET status='published' WHERE id=? AND status='pending'").run(id);
          } else db.prepare('DELETE FROM profile_photos WHERE id=?').run(id);
        });
        return send(200, { status: action === 'publish' ? 'published' : 'removed' });
      }
      if (url.pathname === '/api/admin/reports' && req.method === 'GET') {
        account(req, true);
        const values = url.searchParams.getAll('after');
        if ([...url.searchParams.keys()].some(key => key !== 'after') || values.length > 1 ||
            (values.length && !/^[a-zA-Z0-9-]{1,128}$/u.test(values[0]))) fail(400, 'filter', 'Recherche invalide.');
        return send(200, adminReportsPage(values[0] || ''));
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
  const mailConfig = readMailConfig();
  const app = createApplication({ mail: createMail(mailConfig), requireVerifiedEmail: mailConfig.requireVerifiedEmail });
  app.server.listen(port, '127.0.0.1', () => console.log(`Réseau local uniquement : http://127.0.0.1:${port}/`));
}

module.exports = { createApplication };
