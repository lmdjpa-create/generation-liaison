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
    for (const [method, path] of [['GET', '/'], ['GET', '/api/posts'], ['POST', '/api/register'],
      ['POST', '/api/videos'], ['GET', '/media/exemple-1.webm'], ['GET', '/store.js'],
      ['GET', '/data/reseau.sqlite'], ['POST', '/health']]) {
      const response = await fetch(origin + path, { method });
      assert.equal(response.status, 503, `${method} ${path}`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(await response.text(), 'Réseau social en préparation. Le service n’est pas encore ouvert.\n');
    }
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
