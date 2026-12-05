const { createHash, randomUUID } = require('node:crypto');
const { fail, object, text, uuid, normalizeCity, offset, email } = require('./validation');

function listing(row, userId) {
  return { id: row.id, kind: row.kind, title: row.title, description: row.description,
    city: row.city, own: row.owner_id === userId, status: row.status };
}

function contact(row, userId, pilotCity) {
  const canSeeTitle = row.owner_id === userId ||
    (row.listing_status === 'published' && !row.owner_suspended && (!pilotCity || row.city_key === pilotCity));
  return { id: row.id, listingId: row.listing_id, direction: row.requester_id === userId ? 'outgoing' : 'incoming',
    listingTitle: canSeeTitle ? row.listing_title : null,
    status: row.status, available: row.listing_status === 'published' && !row.owner_suspended && !row.requester_suspended,
    unreadMessages: row.status === 'accepted' && row.listing_status === 'published' && !row.owner_suspended && !row.requester_suspended
      ? (row.unread_messages || 0) : 0,
    createdAt: row.created_at, updatedAt: row.updated_at };
}

function message(row, userId) {
  return { id: row.id, text: row.text, own: row.sender_id === userId, createdAt: row.created_at };
}

function report(row) {
  return { id: row.id, listingId: row.listing_id, listing: JSON.parse(row.listing_snapshot), reason: row.reason,
    status: row.status, note: row.note, createdAt: row.created_at, reviewedAt: row.reviewed_at };
}

function snapshot(row) {
  const value = listing(row, null);
  delete value.own;
  return JSON.stringify(value);
}

function listingRevision(row) {
  return createHash('sha256').update(JSON.stringify([snapshot(row), row.revision])).digest('hex');
}

function createExchange(store, config) {
  const { db, now, transaction } = store;
  const pilotCity = normalizeCity(config.pilotCity || '');
  const iso = () => new Date(now()).toISOString();
  const normalizeSearch = value => value.normalize('NFKD').toLocaleLowerCase('fr').replace(/\p{M}/gu, '').trim();
  db.function('normalize_search', { deterministic: true }, normalizeSearch);
  function write(user, action, fn, { participation = true, daily = 120, limited = true } = {}) {
    return transaction(() => {
      store.purge();
      if (!db.prepare('SELECT id FROM accounts WHERE id = ? AND suspended = 0').get(user.id)) {
        fail(401, 'invalid_session', 'Compte indisponible.');
      }
      if (participation && !db.prepare('SELECT account_id FROM participation WHERE account_id = ?').get(user.id)) {
        fail(403, 'participation_required', 'Inscrivez-vous volontairement au pilote avant cette action.');
      }
      const counts = db.prepare(`SELECT
        SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) AS hourly,
        SUM(CASE WHEN action = ? THEN 1 ELSE 0 END) AS daily
        FROM action_events WHERE account_id = ? AND created_at > ?`).get(now() - 3600000, action, user.id, now() - 86400000);
      if (limited && (counts.hourly >= 120 || counts.daily >= daily)) {
        fail(429, 'rate_limit', 'Trop de demandes. Réessayez plus tard.', 3600);
      }
      const result = fn();
      db.prepare('INSERT INTO action_events(account_id, action, created_at) VALUES (?, ?, ?)').run(user.id, action, now());
      return result;
    });
  }
  function findListing(value) {
    const row = db.prepare('SELECT * FROM listings WHERE id = ?').get(uuid(value));
    if (!row) fail(404, 'not_found', 'Annonce introuvable.');
    return row;
  }
  function visible(row, user) {
    return row.owner_id === user.id || (row.status === 'published' && (!pilotCity || row.city_key === pilotCity));
  }
  function findContact(value, user) {
    const row = db.prepare(`SELECT r.*, l.owner_id, l.status AS listing_status, l.title AS listing_title, l.city_key,
      owner.suspended AS owner_suspended, requester.suspended AS requester_suspended
      FROM contact_requests r JOIN listings l ON l.id = r.listing_id
      JOIN accounts owner ON owner.id = l.owner_id JOIN accounts requester ON requester.id = r.requester_id
      WHERE r.id = ? AND (r.requester_id = ? OR l.owner_id = ?)`).get(uuid(value), user.id, user.id);
    if (!row) fail(404, 'not_found', 'Demande introuvable.');
    return row;
  }
  function getListings(user, search) {
    const accountId = user ? user.id : null;
    function filter(key, max) {
      const values = search.getAll(key);
      if (values.length > 1 || (values[0] && (values[0].length > max || /[\u0000-\u001f\u007f]/u.test(values[0])))) {
        fail(400, 'invalid_input', `Filtre ${key} invalide.`);
      }
      return values[0] ? normalizeSearch(values[0]) : '';
    }
    const query = filter('q', 100);
    const city = filter('city', 80);
    const kind = filter('kind', 4);
    if (kind && !['don', 'troc'].includes(kind)) fail(400, 'invalid_input', 'Filtre kind invalide.');
    const rows = db.prepare(`SELECT * FROM listings
      WHERE (owner_id = ? OR (status = 'published' AND (? = '' OR city_key = ?)
        AND EXISTS (SELECT 1 FROM accounts WHERE id = listings.owner_id AND suspended = 0)))
        AND (? = '' OR kind = ?)
        AND (? = '' OR instr(normalize_search(city), ?) > 0)
        AND (? = '' OR instr(normalize_search(title), ?) > 0 OR instr(normalize_search(description), ?) > 0)
      ORDER BY created_at DESC, id LIMIT 200 OFFSET ?`)
      .all(accountId, pilotCity, pilotCity, kind, kind, city, city, query, query, query, offset(search));
    return { enabled: true, listings: rows.map(row => ({
      ...listing(row, accountId),
      ...(row.owner_id === accountId && row.status === 'pending' ? { revision: listingRevision(row) } : {})
    })) };
  }
  function getParticipation(user) {
    return { participating: Boolean(db.prepare('SELECT account_id FROM participation WHERE account_id = ?').get(user.id)) };
  }
  function setParticipation(user, value) {
    const enabled = object(value, ['enabled']).enabled;
    if (typeof enabled !== 'boolean') fail(400, 'invalid_input', 'enabled doit être un booléen.');
    return write(user, 'participation', () => {
      if (enabled) {
        db.prepare('INSERT OR IGNORE INTO participation(account_id, joined_at) VALUES (?, ?)').run(user.id, iso());
      } else {
        db.prepare('DELETE FROM participation WHERE account_id = ?').run(user.id);
        db.prepare('UPDATE reports SET reporter_id = NULL WHERE reporter_id = ?').run(user.id);
      }
      return { participating: enabled };
    }, { participation: false, daily: 10, limited: enabled });
  }
  function listingFields(value) {
    const input = object(value, ['kind', 'title', 'description', 'city']);
    if (!['don', 'troc'].includes(input.kind)) fail(400, 'invalid_input', 'kind doit être don ou troc.');
    let city = text(input.city, 80, 'city');
    if (!/^[\p{L}\p{M} '’.-]+$/u.test(city)) fail(400, 'invalid_input', 'Indiquez seulement le nom de la commune.');
    if (pilotCity && normalizeCity(city) !== pilotCity) fail(400, 'city_outside_pilot', 'Cette commune ne fait pas partie du pilote.');
    if (pilotCity) city = config.pilotCity.trim();
    return { kind: input.kind,
      title: text(input.title, 100, 'title'), description: text(input.description, 1000, 'description'),
      city, city_key: normalizeCity(city) };
  }
  function createListing(user, value) {
    const row = { id: randomUUID(), owner_id: user.id, ...listingFields(value), status: 'pending', created_at: iso() };
    return write(user, 'listing', () => {
      if (db.prepare('SELECT COUNT(*) AS count FROM listings WHERE owner_id = ?').get(user.id).count >= 5) {
        fail(429, 'listing_limit', 'Retirez une annonce avant d’en créer une autre (maximum 5).', 3600);
      }
      db.prepare(`INSERT INTO listings(id, owner_id, kind, title, description, city, city_key, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.id, user.id, row.kind, row.title, row.description, row.city, row.city_key, row.status, row.created_at);
      return { listing: listing(row, user.id) };
    }, { daily: 20 });
  }
  function editListing(user, value, input) {
    const listingId = uuid(value);
    const data = object(input, ['kind', 'title', 'description', 'city', 'revision']);
    if (typeof data.revision !== 'string' || !/^[a-f0-9]{64}$/u.test(data.revision)) {
      fail(400, 'invalid_input', 'Version de l’annonce invalide.');
    }
    const fields = listingFields({ kind: data.kind, title: data.title, description: data.description, city: data.city });
    return write(user, 'edit-listing', () => {
      const row = findListing(listingId);
      if (row.owner_id !== user.id) fail(403, 'owner_required', 'Seul l’auteur peut modifier cette annonce.');
      if (row.status !== 'pending') fail(409, 'invalid_state', 'Seule une annonce en attente peut être modifiée.');
      if (listingRevision(row) !== data.revision) {
        fail(409, 'listing_changed', 'Cette annonce a changé. Actualisez avant de la modifier.');
      }
      db.prepare('UPDATE listings SET kind = ?, title = ?, description = ?, city = ?, city_key = ?, revision = revision + 1 WHERE id = ?')
        .run(fields.kind, fields.title, fields.description, fields.city, fields.city_key, row.id);
      Object.assign(row, fields);
      row.revision++;
      return { listing: { ...listing(row, user.id), revision: listingRevision(row) } };
    }, { daily: 20 });
  }
  function removeListing(user, value) {
    const listingId = uuid(value);
    return write(user, 'remove', () => {
      const row = findListing(listingId);
      if (row.owner_id !== user.id) fail(403, 'owner_required', 'Seul l’auteur peut retirer cette annonce.');
      db.prepare('DELETE FROM listings WHERE id = ?').run(listingId);
      return { removed: true };
    }, { limited: false });
  }
  function createReport(user, value, input) {
    const listingId = uuid(value);
    const reason = text(object(input, ['reason']).reason, 500, 'reason');
    return write(user, 'report', () => {
      const row = findListing(listingId);
      if (!visible(row, user)) fail(404, 'not_found', 'Annonce introuvable.');
      if (db.prepare('SELECT id FROM reports WHERE listing_id = ? AND reporter_id = ?').get(row.id, user.id)) {
        fail(409, 'duplicate', 'Vous avez déjà signalé cette annonce.');
      }
      const reportId = randomUUID();
      db.prepare(`INSERT INTO reports(id, listing_id, reporter_id, listing_snapshot, reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(reportId, row.id, user.id, snapshot(row), reason, iso());
      return { report: { id: reportId, status: 'open' } };
    }, { daily: 10 });
  }
  function requestContact(user, value, input) {
    const listingId = uuid(value);
    if (input !== undefined) object(input, []);
    return write(user, 'contact', () => {
      const l = findListing(listingId);
      if (l.status !== 'published' || !visible(l, user)) fail(404, 'not_found', 'Annonce introuvable.');
      if (l.owner_id === user.id) fail(409, 'self_contact', 'Vous ne pouvez pas contacter votre propre annonce.');
      if (db.prepare('SELECT id FROM contact_requests WHERE listing_id = ? AND requester_id = ?').get(l.id, user.id)) {
        fail(409, 'duplicate', 'Cette demande existe déjà, même si elle a été refusée ou fermée.');
      }
      const row = { id: randomUUID(), listing_id: l.id, requester_id: user.id,
        status: 'pending', listing_status: l.status, owner_suspended: 0, requester_suspended: 0,
        owner_id: l.owner_id, listing_title: l.title, city_key: l.city_key,
        created_at: iso(), updated_at: iso() };
      db.prepare(`INSERT INTO contact_requests(id, listing_id, requester_id, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(row.id, l.id, user.id, row.status, row.created_at, row.updated_at);
      return { request: contact(row, user.id, pilotCity) };
    }, { daily: 10 });
  }
  function getContacts(user, search) {
    const rows = db.prepare(`SELECT r.*, l.owner_id, l.title AS listing_title, l.city_key,
      l.status AS listing_status, owner.suspended AS owner_suspended,
      requester.suspended AS requester_suspended,
      (SELECT COUNT(*) FROM messages m WHERE m.request_id = r.id AND m.sender_id <> ?
        AND NOT EXISTS (SELECT 1 FROM message_reads mr WHERE mr.message_id = m.id AND mr.account_id = ?)) AS unread_messages
      FROM contact_requests r JOIN listings l ON l.id = r.listing_id
      JOIN accounts owner ON owner.id = l.owner_id JOIN accounts requester ON requester.id = r.requester_id
      WHERE r.requester_id = ? OR l.owner_id = ? ORDER BY r.created_at DESC, r.id LIMIT 200 OFFSET ?`)
      .all(user.id, user.id, user.id, user.id, offset(search));
    return { requests: rows.map(row => contact(row, user.id, pilotCity)) };
  }
  function decideContact(user, value, input) {
    const requestId = uuid(value);
    const decision = object(input, ['decision']).decision;
    if (!['accepted', 'refused', 'closed'].includes(decision)) fail(400, 'invalid_input', 'Décision invalide.');
    return write(user, 'decision', () => {
      const row = findContact(requestId, user);
      if (decision !== 'closed' && (row.listing_status !== 'published' || row.owner_suspended || row.requester_suspended)) {
        fail(409, 'contact_unavailable', 'Ce contact est temporairement indisponible.');
      }
      if (decision !== 'closed' && row.owner_id !== user.id) fail(403, 'owner_required', 'Seul le destinataire peut accepter ou refuser.');
      if ((decision !== 'closed' && row.status !== 'pending') ||
          (decision === 'closed' && !['pending', 'accepted'].includes(row.status))) {
        fail(409, 'invalid_state', 'Cette demande ne peut plus changer d’état.');
      }
      row.status = decision;
      row.updated_at = iso();
      db.prepare('UPDATE contact_requests SET status = ?, updated_at = ? WHERE id = ?').run(decision, row.updated_at, row.id);
      if (decision === 'closed') {
        db.prepare('DELETE FROM messages WHERE request_id = ?').run(row.id);
        db.prepare('DELETE FROM donor_info WHERE request_id = ?').run(row.id);
      }
      return { request: contact(row, user.id, pilotCity) };
    }, { limited: decision !== 'closed' });
  }
  function getMessages(user, value) {
    const row = findContact(value, user);
    if (row.status !== 'accepted' || row.listing_status !== 'published' || row.owner_suspended || row.requester_suspended) fail(404, 'not_found', 'Conversation acceptée introuvable.');
    return { messages: db.prepare('SELECT * FROM messages WHERE request_id = ? ORDER BY created_at, rowid LIMIT 200')
      .all(row.id).map(m => message(m, user.id)) };
  }
  function markMessagesRead(user, value, input) {
    const requestId = uuid(value);
    const ids = object(input, ['messageIds']).messageIds;
    if (!Array.isArray(ids) || ids.length > 200 || new Set(ids).size !== ids.length) {
      fail(400, 'invalid_input', 'Liste de messages invalide.');
    }
    const messageIds = ids.map(uuid);
    if (new Set(messageIds).size !== messageIds.length) fail(400, 'invalid_input', 'Liste de messages invalide.');
    return write(user, 'read-messages', () => {
      const request = findContact(requestId, user);
      if (request.status !== 'accepted' || request.listing_status !== 'published' || request.owner_suspended || request.requester_suspended) {
        fail(404, 'not_found', 'Conversation acceptée introuvable.');
      }
      const find = db.prepare('SELECT sender_id FROM messages WHERE id = ? AND request_id = ?');
      const mark = db.prepare('INSERT OR IGNORE INTO message_reads(message_id, account_id) VALUES (?, ?)');
      for (const id of messageIds) {
        const row = find.get(id, requestId);
        if (!row) fail(400, 'invalid_input', 'Message absent de cette conversation.');
        if (row.sender_id !== user.id) mark.run(id, user.id);
      }
      const unreadMessages = db.prepare(`SELECT COUNT(*) AS count FROM messages m WHERE m.request_id = ? AND m.sender_id <> ?
        AND NOT EXISTS (SELECT 1 FROM message_reads mr WHERE mr.message_id = m.id AND mr.account_id = ?)`)
        .get(requestId, user.id, user.id).count;
      return { unreadMessages };
    }, { daily: 300 });
  }
  function sendMessage(user, value, input) {
    const requestId = uuid(value);
    const content = text(object(input, ['text']).text, 1000, 'text');
    return write(user, 'message', () => {
      const r = findContact(requestId, user);
      if (r.status !== 'accepted' || r.listing_status !== 'published' || r.owner_suspended || r.requester_suspended) {
        fail(409, 'contact_not_accepted', 'Le contact doit être accepté et l’annonce publiée.');
      }
      const count = db.prepare(`SELECT COUNT(*) AS total,
        SUM(CASE WHEN sender_id = ? AND created_at > ? THEN 1 ELSE 0 END) AS hourly
        FROM messages WHERE request_id = ?`).get(user.id, new Date(now() - 3600000).toISOString(), r.id);
      if (count.total >= 200 || count.hourly >= 30) fail(429, 'message_limit', 'Limite de messages atteinte.', 3600);
      const row = { id: randomUUID(), request_id: r.id, sender_id: user.id, text: content, created_at: iso() };
      db.prepare('INSERT INTO messages(id, request_id, sender_id, text, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(row.id, r.id, user.id, content, row.created_at);
      return { message: message(row, user.id) };
    });
  }
  function adminListings(user, search) {
    return { listings: db.prepare(`SELECT l.*, a.suspended AS owner_suspended FROM listings l
      JOIN accounts a ON a.id = l.owner_id ORDER BY l.created_at, l.id LIMIT 200 OFFSET ?`)
      .all(offset(search)).map(row => ({ ...listing(row, user.id), revision: listingRevision(row), ownerSuspended: Boolean(row.owner_suspended) })) };
  }
  function getDonorInfo(user, value) {
    const request = findContact(value, user);
    if (request.status !== 'accepted' || request.listing_status !== 'published' || request.owner_suspended || request.requester_suspended) {
      fail(404, 'not_found', 'Informations acceptées introuvables.');
    }
    const row = db.prepare('SELECT * FROM donor_info WHERE request_id = ?').get(request.id);
    return { sharedInfo: row ? {
      alias: row.alias, details: row.details, phone: row.phone, email: row.email, updatedAt: row.updated_at
    } : null };
  }
  function shareDonorInfo(user, value, input) {
    const requestId = uuid(value);
    const data = object(input, ['alias', 'details', 'phone', 'email']);
    const alias = text(data.alias, 60, 'alias');
    const details = text(data.details, 500, 'details');
    let phone = null;
    if (data.phone !== undefined && data.phone !== null && data.phone !== '') {
      if (typeof data.phone !== 'string' || !/^\+?[0-9 .()\-]{7,30}$/u.test(data.phone.trim()) ||
          !/^\d{7,15}$/u.test(data.phone.replace(/\D/gu, ''))) {
        fail(400, 'invalid_input', 'Numéro de téléphone invalide.');
      }
      phone = data.phone.trim();
    }
    const sharedEmail = data.email === undefined || data.email === null || data.email === '' ? null : email(data.email);
    return write(user, 'share', () => {
      const request = findContact(requestId, user);
      if (request.owner_id !== user.id) fail(403, 'owner_required', 'Seul le donneur peut partager ces informations.');
      if (request.status !== 'accepted' || request.listing_status !== 'published' || request.owner_suspended || request.requester_suspended) {
        fail(409, 'contact_not_accepted', 'Acceptez cette demande avant de partager des informations.');
      }
      db.prepare(`INSERT INTO donor_info(request_id, alias, details, phone, email, updated_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(request_id) DO UPDATE SET alias = excluded.alias, details = excluded.details,
          phone = excluded.phone, email = excluded.email, updated_at = excluded.updated_at`)
        .run(request.id, alias, details, phone, sharedEmail, iso());
      return getDonorInfo(user, request.id);
    });
  }
  function revokeDonorInfo(user, value) {
    const requestId = uuid(value);
    return write(user, 'revoke-share', () => {
      const request = findContact(requestId, user);
      if (request.owner_id !== user.id) fail(403, 'owner_required', 'Seul le donneur peut retirer ces informations.');
      db.prepare('DELETE FROM donor_info WHERE request_id = ?').run(request.id);
      return { sharedInfo: null };
    }, { limited: false });
  }
  function moderateListing(user, value, input) {
    const listingId = uuid(value);
    const data = object(input, ['action', 'revision']);
    const action = data.action;
    if (!['approve', 'remove'].includes(action)) fail(400, 'invalid_input', 'Action invalide.');
    return write(user, 'moderation', () => {
      const row = findListing(listingId);
      if (action === 'approve') {
        if (row.owner_id === user.id) fail(403, 'self_moderation', 'Une autre personne doit valider votre annonce.');
        if (row.status !== 'pending') fail(409, 'invalid_state', 'Cette annonce est déjà publiée.');
        if (db.prepare('SELECT suspended FROM accounts WHERE id = ?').get(row.owner_id).suspended) {
          fail(409, 'account_suspended', 'Le compte auteur est suspendu : l’annonce ne peut pas être publiée.');
        }
        if (typeof data.revision !== 'string' || !/^[a-f0-9]{64}$/u.test(data.revision)) {
          fail(400, 'invalid_input', 'Version de l’annonce invalide.');
        }
        if (listingRevision(row) !== data.revision) {
          fail(409, 'listing_changed', 'Cette annonce a changé depuis votre lecture. Actualisez et contrôlez-la à nouveau.');
        }
        if (pilotCity && row.city_key !== pilotCity) fail(409, 'city_outside_pilot', 'Annonce hors de la commune du pilote.');
        text(row.title, 100, 'title');
        text(row.description, 1000, 'description');
        text(row.city, 80, 'city');
      }
      db.prepare(`INSERT INTO moderation(id, listing_id, listing_snapshot, actor_id, action, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(randomUUID(), row.id, snapshot(row), user.id, action, iso());
      if (action === 'remove') {
        db.prepare('DELETE FROM listings WHERE id = ?').run(row.id);
        return { removed: true };
      }
      db.prepare("UPDATE listings SET status = 'published', revision = revision + 1 WHERE id = ?").run(row.id);
      row.status = 'published';
      return { listing: listing(row, user.id) };
    }, { participation: false, limited: action !== 'remove' });
  }
  function adminReports(search) {
    return { reports: db.prepare(`SELECT * FROM reports WHERE created_at >= ?
      ORDER BY (status = 'open') DESC, created_at, id LIMIT 200 OFFSET ?`)
      .all(new Date(now() - 90 * 86400000).toISOString(), offset(search)).map(report) };
  }
  function reviewReport(user, value, input) {
    const reportId = uuid(value);
    const data = object(input, ['action', 'note']);
    if (!['resolve', 'dismiss'].includes(data.action)) fail(400, 'invalid_input', 'Action invalide.');
    const note = text(data.note, 500, 'note');
    return write(user, 'review', () => {
      const row = db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId);
      if (!row) fail(404, 'not_found', 'Signalement introuvable.');
      if (row.status !== 'open') fail(409, 'invalid_state', 'Ce signalement est déjà traité.');
      db.prepare('UPDATE reports SET status = ?, note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?')
        .run(data.action === 'resolve' ? 'resolved' : 'dismissed', note, user.id, iso(), row.id);
      return { report: report(db.prepare('SELECT * FROM reports WHERE id = ?').get(row.id)) };
    }, { participation: false });
  }
  return { getListings, getParticipation, setParticipation, createListing, editListing, removeListing, createReport,
    requestContact, getContacts, decideContact, getMessages, markMessagesRead, sendMessage,
    getDonorInfo, shareDonorInfo, revokeDonorInfo,
    adminListings, moderateListing, adminReports, reviewReport };
}

module.exports = { createExchange };
