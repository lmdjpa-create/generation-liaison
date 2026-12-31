const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { after, before, test } = require('node:test');
const { createIpRateLimiter } = require('../request-protection');

function request(limiter, ip) {
  const result = { headers: {}, statusCode: 200, next: false };
  const res = {
    set(name, value) { result.headers[name] = value; return this; },
    status(code) { result.statusCode = code; return this; },
    json(body) { result.body = body; return this; }
  };
  limiter({ ip }, res, () => { result.next = true; });
  return result;
}

test('limits each IP independently and resets at the window boundary', () => {
  let time = 0;
  const limiter = createIpRateLimiter({ limit: 2, windowMs: 60_000, message: 'limited', now: () => time });
  assert.equal(request(limiter, 'a').headers['RateLimit-Remaining'], '1');
  assert.equal(request(limiter, 'a').headers['RateLimit-Remaining'], '0');
  time = 1000;
  const blocked = request(limiter, 'a');
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.headers['Retry-After'], '59');
  assert.equal(blocked.headers['RateLimit-Reset'], '59');
  assert.deepEqual(blocked.body, { error: 'limited' });
  assert.equal(request(limiter, 'b').next, true);
  time = 60_000;
  assert.equal(request(limiter, 'a').next, true);
});

test('bounds stored IPs without evicting active quotas and cleans expired entries', () => {
  let time = 0;
  const limiter = createIpRateLimiter({ limit: 1, windowMs: 1000, message: 'limited', maxKeys: 1, now: () => time });
  assert.equal(request(limiter, 'a').next, true);
  assert.equal(request(limiter, 'b').statusCode, 429);
  assert.equal(request(limiter, 'a').statusCode, 429);
  time = 1000;
  assert.equal(request(limiter, 'b').next, true);
});

process.env.NODE_ENV = 'production';
process.env.TRUST_PROXY_HOPS = '1';
delete process.env.CORS_ALLOWED_ORIGINS;
const app = require('../server');
let server;
let baseUrl;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test('sends security headers and permits only exact CORS origins', async () => {
  const allowed = await fetch(`${baseUrl}/api/status`, { headers: { Origin: 'https://generation-liaison.fr' } });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://generation-liaison.fr');
  assert.equal(allowed.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(allowed.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(allowed.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(allowed.headers.get('permissions-policy'), 'camera=(self), geolocation=(self), microphone=(self)');
  assert.equal(allowed.headers.get('strict-transport-security'), 'max-age=31536000');
  assert.equal(allowed.headers.get('ratelimit-limit'), null);
  const denied = await fetch(`${baseUrl}/api/status`, { headers: { Origin: 'https://generation-liaison.fr.example.com' } });
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  assert.match(denied.headers.get('vary'), /Origin/i);
  const preflight = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:3000', 'Access-Control-Request-Method': 'POST' }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:3000');
});

test('enforces global, registration and password-reset production quotas', async () => {
  for (const [path, limit, ip] of [
    ['/api/auth/register', 10, '203.0.113.10'],
    ['/api/auth/password-reset/request', 5, '203.0.113.11'],
    ['/api/unknown', 600, '203.0.113.12']
  ]) {
    const options = {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:3000', 'Access-Control-Request-Method': 'POST', 'X-Forwarded-For': ip }
    };
    for (let i = 0; i < limit; i++) {
      const response = await fetch(`${baseUrl}${path}`, options);
      assert.equal(response.status, 204, `${path} request ${i + 1}`);
    }
    const blocked = await fetch(`${baseUrl}${path}`, options);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('ratelimit-limit'), String(limit));
    const status = await fetch(`${baseUrl}/api/status`, { headers: { 'X-Forwarded-For': ip } });
    assert.equal(status.status, 200);
  }
});

test('applies production login quota before parsing and respects trusted client IPs', async () => {
  for (let i = 0; i < 30; i++) {
    const response = await fetch(`${baseUrl}/API/AUTH/LOGIN/`, {
      method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.1', 'Content-Type': 'application/json' }, body: '{'
    });
    assert.equal(response.status, 400);
  }
  const blocked = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.1', 'Content-Type': 'application/json' }, body: '{'
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('ratelimit-limit'), '30');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  const other = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.2', 'Content-Type': 'application/json' }, body: '{'
  });
  assert.equal(other.status, 400);
});

test('rejects invalid trusted proxy hop settings on startup', () => {
  const result = spawnSync(process.execPath, ['-e', "require('./server')"], {
    cwd: require('node:path').join(__dirname, '..'),
    env: { ...process.env, TRUST_PROXY_HOPS: '6' },
    encoding: 'utf8'
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /TRUST_PROXY_HOPS must be an integer/);
});

test('uses configured origins and quotas for test and other non-production environments', () => {
  const script = `
    const app = require('./server');
    const server = app.listen(0, '127.0.0.1', async () => {
      try {
        const base = 'http://127.0.0.1:' + server.address().port;
        const allowed = await fetch(base + '/api/unknown', { headers: { Origin: 'https://custom.example' } });
        const denied = await fetch(base + '/api/unknown', { headers: { Origin: 'https://generation-liaison.fr' } });
        const login = await fetch(base + '/api/auth/login', { method: 'OPTIONS', headers: {
          Origin: 'https://custom.example', 'Access-Control-Request-Method': 'POST'
        } });
        const register = await fetch(base + '/api/auth/register', { method: 'OPTIONS', headers: {
          Origin: 'https://custom.example', 'Access-Control-Request-Method': 'POST'
        } });
        const reset = await fetch(base + '/api/auth/password-reset/request', { method: 'OPTIONS', headers: {
          Origin: 'https://custom.example', 'Access-Control-Request-Method': 'POST'
        } });
        console.log(JSON.stringify([
          allowed.headers.get('access-control-allow-origin'), allowed.headers.get('ratelimit-limit'),
          denied.headers.get('access-control-allow-origin'), login.headers.get('ratelimit-limit'),
          register.headers.get('ratelimit-limit'), reset.headers.get('ratelimit-limit'),
          allowed.headers.get('strict-transport-security')
        ]));
      } finally { server.close(); }
    });
  `;
  for (const [environment, limits] of [
    ['test', ['600000', '30000', '10000', '5000']],
    ['development', ['6000', '300', '100', '50']],
    ['staging', ['6000', '300', '100', '50']],
    [undefined, ['6000', '300', '100', '50']]
  ]) {
    const env = { ...process.env, TRUST_PROXY_HOPS: '0', CORS_ALLOWED_ORIGINS: 'https://custom.example' };
    if (environment === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = environment;
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: require('node:path').join(__dirname, '..'), env, encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout.trim().split('\n').pop()), [
      'https://custom.example', limits[0], null, limits[1], limits[2], limits[3], null
    ]);
  }
});
