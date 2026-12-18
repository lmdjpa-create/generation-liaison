'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { getAiProviderConfig, isAiProviderConfigured, postResponses } = require('../ai-provider');

const ENV_KEYS = ['AI_PROVIDER', 'AI_BASE_URL', 'AI_API_KEY', 'AI_MODEL', 'OPENAI_API_KEY', 'OPENAI_MODEL'];

async function withEnvironment(values, callback) {
  const previous = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
  for (const key of ENV_KEYS) {
    if (Object.hasOwn(values, key)) process.env[key] = values[key];
    else delete process.env[key];
  }
  try {
    return await callback();
  } finally {
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

test('defaults to OpenAI and supports the legacy OpenAI environment variables', () => {
  const config = getAiProviderConfig({
    env: { OPENAI_API_KEY: 'legacy-key', OPENAI_MODEL: 'legacy-model' },
    apiKey: ''
  });
  assert.equal(config.provider, 'openai');
  assert.equal(config.endpoint, 'https://api.openai.com/v1/responses');
  assert.equal(config.apiKey, 'legacy-key');
  assert.equal(config.model, 'legacy-model');
  assert.equal(config.enabled, true);
});

test('blocks a custom provider in production while disclosures identify OpenAI', () => {
  assert.throws(() => getAiProviderConfig({
    env: {
      NODE_ENV: 'production',
      AI_PROVIDER: 'openai-compatible',
      AI_BASE_URL: 'https://inference.example.test/v1',
      AI_API_KEY: 'custom-key',
      AI_MODEL: 'custom-model'
    }
  }), error => error.status === 503 && /notice de confidentialité et les consentements identifient OpenAI/.test(error.message));
});

test('accepts a configured Responses-compatible HTTPS endpoint and uses AI_* settings', () => {
  const config = getAiProviderConfig({
    env: {
      AI_PROVIDER: 'openai-compatible',
      AI_BASE_URL: 'https://inference.example.test/v1/',
      AI_API_KEY: 'custom-key',
      AI_MODEL: 'custom-model'
    }
  });
  assert.equal(config.endpoint, 'https://inference.example.test/v1/responses');
  assert.equal(config.apiKey, 'custom-key');
  assert.equal(config.model, 'custom-model');
});

test('rejects insecure or ambiguous custom endpoints', () => {
  for (const AI_BASE_URL of [
    'http://inference.example.test/v1',
    'https://user:password@inference.example.test/v1',
    'https://inference.example.test/v1/responses',
    'https://inference.example.test/v1?redirect=elsewhere'
  ]) {
    assert.throws(() => getAiProviderConfig({
      env: { AI_PROVIDER: 'openai-compatible', AI_BASE_URL, AI_API_KEY: 'custom-key' }
    }), error => error.status === 503);
  }
});

test('never falls back to an OpenAI key for a custom provider', () => {
  assert.throws(() => getAiProviderConfig({
    env: {
      AI_PROVIDER: 'openai-compatible',
      AI_BASE_URL: 'https://inference.example.test/v1',
      OPENAI_API_KEY: 'legacy-openai-key'
    }
  }), error => error.status === 503);
});

test('requires a model for a custom provider instead of borrowing the OpenAI model', () => {
  assert.throws(() => getAiProviderConfig({
    env: {
      AI_PROVIDER: 'openai-compatible',
      AI_BASE_URL: 'https://inference.example.test/v1',
      AI_API_KEY: 'custom-key',
      OPENAI_MODEL: 'legacy-model'
    }
  }), error => error.status === 503 && /AI_MODEL est requis/.test(error.message));
});

test('disabled provider reports unconfigured and cannot make a request', async () => {
  await withEnvironment({ AI_PROVIDER: 'disabled' }, async () => {
    const originalFetch = global.fetch;
    let called = false;
    global.fetch = async () => { called = true; };
    try {
      assert.equal(isAiProviderConfigured(), false);
      await assert.rejects(postResponses({ body: {} }), error => error.status === 503);
      assert.equal(called, false);
    } finally {
      global.fetch = originalFetch;
    }
  });
});

test('custom provider request uses the configured endpoint and cannot follow redirects', async () => {
  await withEnvironment({
    AI_PROVIDER: 'openai-compatible',
    AI_BASE_URL: 'https://inference.example.test/v1',
    AI_API_KEY: 'custom-key',
    AI_MODEL: 'custom-model'
  }, async () => {
    const originalFetch = global.fetch;
    let request;
    global.fetch = async (url, options) => {
      request = { url, options };
      return new Response('{}', { status: 200 });
    };
    try {
      await postResponses({ model: 'ignored-model', body: { input: 'synthetic' } });
      assert.equal(request.url, 'https://inference.example.test/v1/responses');
      assert.equal(request.options.redirect, 'error');
      assert.equal(request.options.headers.Authorization, 'Bearer custom-key');
      assert.equal(JSON.parse(request.options.body).model, 'custom-model');
    } finally {
      global.fetch = originalFetch;
    }
  });
});
