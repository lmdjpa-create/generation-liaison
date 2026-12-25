const https = require('node:https');
const fs = require('node:fs');

const [keyFile, certFile] = process.argv.slice(2);
if (!keyFile || !certFile) throw new Error('Provide a temporary localhost key and certificate.');

const eventId = '90a30e2e-6a5a-4401-8c77-f640e40356bf';
const positionId = 'bcd29067-c546-4b79-bc82-23fec4b5a30f';
let positionBytes = 0;
let searchRequests = 0;
let grantRequests = 0;
let grantRevocations = 0;
let grantCancellations = 0;
let grantCancelledIssued = 0;
let grantCancellationFailures = 0;
let lostGrantCancellationFailures = 0;
let lostGrantResponses = 0;
const grantAttempts = new Map();
let positionRequests = 0;
let acceptedPositions = 0;
let heldSearchRequests = 0;
let heldSearch = null;
let heldPositionRequests = 0;
let heldPosition = null;
const server = https.createServer({
  key: fs.readFileSync(keyFile),
  cert: fs.readFileSync(certFile)
}, (req, res) => {
  const respond = (status, data, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(data));
  };
  const auth = req.headers.authorization;
  if (req.method === 'GET' && req.url === '/test/counters') {
    return respond(200, {
      positionBytes, searchRequests, grantRequests, grantRevocations, grantCancellations,
      grantCancelledIssued, grantCancellationFailures, lostGrantCancellationFailures, lostGrantResponses, positionRequests,
      acceptedPositions, heldSearchRequests, heldPositionRequests
    });
  }
  if (req.method === 'GET' && req.url === '/test/release-search') {
    if (!heldSearch) return respond(200, { released: false });
    const release = heldSearch;
    heldSearch = null;
    release();
    return respond(200, { released: true });
  }
  if (req.method === 'GET' && req.url === '/test/release-position') {
    if (!heldPosition) return respond(200, { released: false });
    const release = heldPosition;
    heldPosition = null;
    release();
    return respond(200, { released: true });
  }
  if (req.method === 'GET' && req.url === '/api/lost-person/device/search') searchRequests++;
  if (req.method === 'POST' && req.url === `/api/lost-person/device/events/${eventId}/positions`) positionRequests++;
  if (auth === `Bearer ${'6'.repeat(64)}` && req.method === 'GET' && req.url === '/api/lost-person/device/search') {
    if (heldSearch) return respond(409, { error: 'already waiting' });
    heldSearchRequests++;
    const timer = setTimeout(() => {
      heldSearch = null;
      respond(503, { error: 'test timeout' });
    }, 8000);
    const release = () => {
      clearTimeout(timer);
      respond(200, { active: true, eventId });
    };
    heldSearch = release;
    res.on('close', () => {
      clearTimeout(timer);
      if (heldSearch === release) heldSearch = null;
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/api/lost-person/device-grants') {
    grantRequests++;
    if (auth === `Bearer ${'2'.repeat(64)}`) return respond(302, {}, { Location: '/redirect-target' });
    if (auth === `Bearer ${'4'.repeat(64)}`) return respond(503, { error: 'unavailable' });
    if (![ '0', '1', '3', '5', '8' ].some(value => auth === `Bearer ${value.repeat(64)}`)) {
      return respond(401, { error: 'invalid' });
    }
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 4096) req.destroy();
    });
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        if (data.registrationId !== eventId ||
            !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.attemptId)) {
          return respond(400, { error: 'invalid' });
        }
        const key = `${auth}:${data.registrationId}:${data.attemptId}`;
        if (grantAttempts.has(key)) return respond(403, { error: 'attempt already used' });
        grantAttempts.set(key, 'issued');
        if (auth === `Bearer ${'3'.repeat(64)}`) return respond(201, { credential: 'invalid' });
        if ([`Bearer ${'0'.repeat(64)}`, `Bearer ${'8'.repeat(64)}`].includes(auth)) {
          lostGrantResponses++;
          req.socket.destroy();
          return;
        }
        return respond(201, { credential: (auth === `Bearer ${'5'.repeat(64)}` ? '9' : 'a').repeat(64) });
      } catch {
        return respond(400, { error: 'invalid' });
      }
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/api/lost-person/device-grants/cancel') {
    if (![ '0', '1', '2', '3', '4', '5', '8' ].some(value => auth === `Bearer ${value.repeat(64)}`)) {
      return respond(401, { error: 'invalid' });
    }
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 4096) req.destroy();
    });
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        if (data.registrationId !== eventId ||
            !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.attemptId)) {
          return respond(400, { error: 'invalid' });
        }
        if (auth === `Bearer ${'5'.repeat(64)}` && grantCancellationFailures === 0) {
          grantCancellationFailures++;
          return respond(503, { error: 'simulated cancellation failure' });
        }
        if (auth === `Bearer ${'0'.repeat(64)}` && lostGrantCancellationFailures === 0) {
          lostGrantCancellationFailures++;
          return respond(503, { error: 'simulated cancellation failure' });
        }
        grantCancellations++;
        const key = `${auth}:${data.registrationId}:${data.attemptId}`;
        if (grantAttempts.get(key) === 'issued') grantCancelledIssued++;
        grantAttempts.set(key, 'cancelled');
        return respond(200, { cancelled: true });
      } catch {
        return respond(400, { error: 'invalid' });
      }
    });
    return;
  }
  if (auth === `Bearer ${'b'.repeat(64)}` && req.url === '/api/lost-person/device/search') {
    return respond(302, {}, { Location: '/redirect-target' });
  }
  if (req.url === '/redirect-target') return respond(200, { active: true, eventId });
  if (auth === `Bearer ${'d'.repeat(64)}`) return respond(503, { error: 'disabled' });
  if ([`Bearer ${'f'.repeat(64)}`, `Bearer ${'e'.repeat(64)}`].includes(auth)) {
    if (req.method === 'GET' && req.url === '/api/lost-person/device/search') {
      return respond(200, { active: true, eventId });
    }
    if (req.method === 'POST' && req.url === `/api/lost-person/device/events/${eventId}/positions`) {
      return respond(auth === `Bearer ${'f'.repeat(64)}` ? 409 : 401, { error: 'inactive' });
    }
  }
  if (![ `Bearer ${'a'.repeat(64)}`, `Bearer ${'7'.repeat(64)}` ].includes(auth)) {
    return respond(401, { error: 'invalid' });
  }
  if (req.method === 'GET' && req.url === '/api/lost-person/device/search') {
    return respond(200, { active: true, eventId });
  }
  if (auth === `Bearer ${'a'.repeat(64)}` && req.method === 'DELETE' && req.url === '/api/lost-person/device/grant') {
    grantRevocations++;
    return respond(200, { revoked: true });
  }
  if (req.method === 'POST' && req.url === `/api/lost-person/device/events/${eventId}/positions`) {
    let body = '';
    req.on('data', chunk => {
      positionBytes += chunk.length;
      body += chunk;
      if (body.length > 4096) req.destroy();
    });
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        if (data.latitude !== 0 || data.longitude !== 0 || data.accuracyMeters !== 12 ||
            data.capturedAt !== '2026-01-01T10:00:00.000Z') return respond(400, { error: 'invalid' });
        if (auth === `Bearer ${'7'.repeat(64)}` && heldPosition) {
          return respond(409, { error: 'already waiting' });
        }
        acceptedPositions++;
        if (auth === `Bearer ${'7'.repeat(64)}`) {
          heldPositionRequests++;
          const timer = setTimeout(() => {
            heldPosition = null;
            respond(503, { error: 'test timeout' });
          }, 8000);
          const release = () => {
            clearTimeout(timer);
            respond(201, { positionId, capturedAt: data.capturedAt });
          };
          heldPosition = release;
          res.on('close', () => {
            clearTimeout(timer);
            if (heldPosition === release) heldPosition = null;
          });
          return;
        }
        return respond(201, { positionId, capturedAt: data.capturedAt });
      } catch {
        return respond(400, { error: 'invalid' });
      }
    });
    return;
  }
  return respond(404, { error: 'not found' });
});

server.listen(28741, '127.0.0.1', () => console.log('Local HTTPS test server ready.'));
