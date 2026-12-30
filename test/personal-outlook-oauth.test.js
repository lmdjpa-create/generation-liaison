const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { ConfidentialClientApplication } = require('@azure/msal-node');
const { createPersonalOutlookOAuth } = require('../personal-outlook-oauth');

const config = {
  clientId: '01234567-89ab-cdef-0123-456789abcdef',
  clientSecret: 'example-secret',
  redirectUri: 'https://app.example.test/calendar/outlook/callback'
};
const state = 'A'.repeat(43);
const verifier = 'v'.repeat(43);
const nonce = '12345678-9abc-4def-8123-456789abcdef';

test('Outlook OAuth uses MSAL PKCE and keeps the verifier out of the returned URL', async t => {
  let request;
  t.mock.method(ConfidentialClientApplication.prototype, 'getAuthCodeUrl', async input => {
    request = input;
    return 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
  });
  let saved;
  const provider = createPersonalOutlookOAuth(config);
  const result = await provider.begin({ state, saveAttemptSecrets: async value => { saved = value; } });
  assert.deepEqual(result, { authorizationUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize' });
  assert.match(saved.verifier, /^[A-Za-z0-9._~-]{43,128}$/);
  assert.match(saved.nonce, /^[0-9a-f-]{36}$/i);
  assert.equal(request.nonce, saved.nonce);
  assert.equal(request.codeChallenge, createHash('sha256').update(saved.verifier).digest('base64url'));
  assert.equal(request.codeChallengeMethod, 'S256');
  assert.equal(request.state, state);
  assert.equal(request.redirectUri, config.redirectUri);
  assert.equal(request.prompt, 'select_account');
  assert.ok(request.scopes.includes('https://graph.microsoft.com/Calendars.ReadWrite'));
  assert.ok(request.scopes.includes('offline_access'));
  assert.equal(JSON.stringify(result).includes(saved.verifier), false);
});

test('Outlook OAuth keeps credentials with the storage callback, not in the return value', async t => {
  let request;
  t.mock.method(ConfidentialClientApplication.prototype, 'acquireTokenByCode', async input => {
    request = input;
    return { account: { homeAccountId: 'account.tenant' }, scopes: ['Calendars.ReadWrite'] };
  });
  t.mock.method(ConfidentialClientApplication.prototype, 'getTokenCache', () => ({
    getAccountByHomeId: async id => ({ homeAccountId: id }),
    serialize: () => '{"sensitive":"cache"}'
  }));
  let stored;
  const result = await createPersonalOutlookOAuth(config).complete({
    code: 'authorization-code', verifier, nonce, saveCredentials: async value => { stored = value; }
  });
  assert.equal(request.code, 'authorization-code');
  assert.equal(request.codeVerifier, verifier);
  assert.equal(request.nonce, nonce);
  assert.equal(request.redirectUri, config.redirectUri);
  assert.deepEqual(stored, { homeAccountId: 'account.tenant', serializedCache: '{"sensitive":"cache"}' });
  assert.deepEqual(result, { homeAccountId: 'account.tenant' });
  assert.equal(JSON.stringify(result).includes('cache'), false);
});

test('Outlook OAuth rejects missing permissions, identity or cache without saving', async t => {
  let result = { account: { homeAccountId: 'account.tenant' }, scopes: ['Calendars.Read'] };
  let account = { homeAccountId: 'account.tenant' };
  let cache = '{"sensitive":"cache"}';
  t.mock.method(ConfidentialClientApplication.prototype, 'acquireTokenByCode', async () => result);
  t.mock.method(ConfidentialClientApplication.prototype, 'getTokenCache', () => ({
    getAccountByHomeId: async () => account,
    serialize: () => cache
  }));
  const provider = createPersonalOutlookOAuth(config);
  let saved = false;
  const complete = () => provider.complete({ code: 'code', verifier, nonce,
    saveCredentials: async () => { saved = true; } });
  await assert.rejects(complete(), /autorisations/);
  result = { account: null, scopes: ['Calendars.ReadWrite'] };
  await assert.rejects(complete(), /autorisations/);
  result = { account: { homeAccountId: 'account.tenant' }, scopes: ['https://graph.microsoft.com/Calendars.ReadWrite'] };
  account = { homeAccountId: 'another-account' };
  await assert.rejects(complete(), /cache/);
  account = { homeAccountId: 'account.tenant' };
  cache = '{}';
  await assert.rejects(complete(), /cache/);
  assert.equal(saved, false);
});

test('Outlook OAuth validates inputs and propagates persistence errors', async t => {
  for (const bad of [
    { ...config, clientId: 'invalid' }, { ...config, clientSecret: '' },
    { ...config, redirectUri: 'http://app.example.test/callback' },
    { ...config, redirectUri: 'https://app.example.test/callback?state=bad' },
    { ...config, redirectUri: 'https://user@app.example.test/callback' }
  ]) assert.throws(() => createPersonalOutlookOAuth(bad), TypeError);
  assert.doesNotThrow(() => createPersonalOutlookOAuth({ ...config, redirectUri: 'http://localhost:3000/callback' }));
  const provider = createPersonalOutlookOAuth(config);
  await assert.rejects(provider.begin({ state: 'bad', saveAttemptSecrets: async () => {} }), TypeError);
  await assert.rejects(provider.complete({ code: 'code', verifier: 'bad', nonce, saveCredentials: async () => {} }), TypeError);
  await assert.rejects(provider.complete({ code: 'code', verifier, nonce: 'bad', saveCredentials: async () => {} }), TypeError);
  const failure = new Error('storage failed');
  t.mock.method(ConfidentialClientApplication.prototype, 'getAuthCodeUrl', async () => 'https://login.microsoftonline.com/');
  await assert.rejects(provider.begin({ state, saveAttemptSecrets: async () => { throw failure; } }),
    error => error === failure);
  t.mock.method(ConfidentialClientApplication.prototype, 'acquireTokenByCode',
    async () => ({ account: { homeAccountId: 'account.tenant' }, scopes: ['Calendars.ReadWrite'] }));
  t.mock.method(ConfidentialClientApplication.prototype, 'getTokenCache', () => ({
    getAccountByHomeId: async id => ({ homeAccountId: id }), serialize: () => '{"cache":"sensitive"}'
  }));
  await assert.rejects(provider.complete({ code: 'code', verifier, nonce, saveCredentials: async () => { throw failure; } }),
    error => error === failure);
});
