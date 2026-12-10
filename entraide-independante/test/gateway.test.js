const assert = require('node:assert/strict');
const { test } = require('node:test');
const { gatewayClientIp } = require('../passerelle');

test('gateway accepts only authenticated valid addresses and normalizes IPv6', () => {
  const secret = 'a'.repeat(64);
  const valid = { 'x-entraide-gateway-key': secret, 'x-entraide-client-ip': '2001:0DB8:0:0:0:0:0:1' };
  assert.equal(gatewayClientIp(valid, secret), '2001:db8::1');
  assert.equal(gatewayClientIp({ ...valid, 'x-entraide-client-ip': '::ffff:192.0.2.1' }, secret), '192.0.2.1');
  assert.throws(() => gatewayClientIp({ ...valid, 'x-entraide-gateway-key': 'b'.repeat(64) }, secret));
  assert.throws(() => gatewayClientIp({ ...valid, 'x-entraide-client-ip': 'not-an-ip' }, secret));
  assert.throws(() => gatewayClientIp({ ...valid, 'x-entraide-client-ip': 'fe80::1%eth0' }, secret));
});

test('worker replaces untrusted headers, refuses worker subrequests and never follows redirects', async () => {
  const { forward } = await import('../passerelle-cloudflare.mjs');
  const secret = 'a'.repeat(64);
  const env = { ENTRAIDE_GATEWAY_SECRET: secret };
  const request = new Request('https://example.workers.dev/api/status?x=1', { headers: {
    'cf-connecting-ip': '203.0.113.1', 'x-entraide-client-ip': '203.0.113.2',
    'x-entraide-gateway-key': 'attacker', 'x-forwarded-for': '203.0.113.3'
  } });
  let upstream;
  await forward(request, env, req => { upstream = req; return new Response(null, { status: 302 }); });
  assert.equal(upstream.url, 'https://entraide-pilote-independant.onrender.com/api/status?x=1');
  assert.equal(upstream.headers.get('x-entraide-client-ip'), '203.0.113.1');
  assert.equal(upstream.headers.get('x-entraide-gateway-key'), secret);
  assert.equal(upstream.headers.has('x-forwarded-for'), false);
  assert.equal(upstream.redirect, 'manual');
  const workerRequest = new Request('https://example.workers.dev/', { headers: {
    'cf-connecting-ip': '203.0.113.1', 'cf-worker': 'example.com'
  } });
  assert.equal((await forward(workerRequest, env)).status, 403);
  assert.equal((await forward(request, {})).status, 503);
});

test('worker forwards a form body and authorization only to the fixed upstream', async () => {
  const { forward } = await import('../passerelle-cloudflare.mjs');
  const body = JSON.stringify({ email: 'member@example.test', password: 'sample-password' });
  const request = new Request('https://example.workers.dev//attacker.example/api/auth/login?next=1', {
    method: 'POST',
    headers: {
      'cf-connecting-ip': '203.0.113.1',
      'content-type': 'application/json',
      'authorization': 'Bearer sample-token',
      'x-real-ip': '203.0.113.2'
    },
    body
  });
  let upstream;
  const response = await forward(request, { ENTRAIDE_GATEWAY_SECRET: 'a'.repeat(64) }, async req => {
    upstream = req;
    assert.equal(await req.text(), body);
    return new Response('ok', { status: 201 });
  });
  assert.equal(response.status, 201);
  assert.equal(new URL(upstream.url).origin, 'https://entraide-pilote-independant.onrender.com');
  assert.equal(new URL(upstream.url).pathname, '//attacker.example/api/auth/login');
  assert.equal(upstream.headers.get('authorization'), 'Bearer sample-token');
  assert.equal(upstream.headers.has('x-real-ip'), false);
});
