'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createMaintenanceServer } = require('../maintenance');

test('maintenance exposes health only, not the application', async () => {
  const server = createMaintenanceServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${origin}/health`);
    assert.equal(health.status, 200);
    const landing = await fetch(`${origin}/?source=test`);
    assert.equal(landing.status, 503);
    assert.match(landing.headers.get('content-type'), /^text\/html/u);
    assert.equal(landing.headers.get('cache-control'), 'no-store');
    assert.equal(landing.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(landing.headers.get('x-frame-options'), 'DENY');
    assert.match(await landing.text(), /Aucune publication, inscription ou messagerie n’est encore disponible/u);

    for (const [method, path] of [['GET', '/index.html'], ['GET', '/demonstration.html'],
      ['GET', '/api/posts'], ['POST', '/api/register'],
      ['POST', '/api/videos'], ['GET', '/media/exemple-1.webm'], ['GET', '/store.js'],
      ['GET', '/data/reseau.sqlite'], ['POST', '/health']]) {
      const response = await fetch(origin + path, { method });
      assert.equal(response.status, 503, `${method} ${path}`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(await response.text(), 'Réseau social en préparation. Le service n’est pas encore ouvert.\n');
    }
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
