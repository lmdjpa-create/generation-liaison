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

test('Outlook silent acquisition loads the account and saves its updated cache before returning the token', async t => {
  const account = { homeAccountId: 'account.tenant' };
  let loaded;
  let request;
  let saved;
  t.mock.method(ConfidentialClientApplication.prototype, 'getTokenCache', () => ({
    deserialize: value => { loaded = value; },
    getAccountByHomeId: async id => id === account.homeAccountId ? account : null,
    serialize: () => '{"refresh":"updated"}'
  }));
  t.mock.method(ConfidentialClientApplication.prototype, 'acquireTokenSilent', async input => {
    request = input;
    return { account, scopes: ['https://graph.microsoft.com/Calendars.ReadWrite'], accessToken: 'access-token' };
  });
  const result = await createPersonalOutlookOAuth(config).acquireAccessToken({
    homeAccountId: account.homeAccountId, serializedCache: '{"refresh":"old"}',
    saveCache: async value => { saved = value; }
  });
  assert.equal(loaded, '{"refresh":"old"}');
  assert.equal(request.account, account);
  assert.ok(request.scopes.includes('https://graph.microsoft.com/Calendars.ReadWrite'));
  assert.equal(saved, '{"refresh":"updated"}');
  assert.deepEqual(result, { accessToken: 'access-token' });
});

test('Outlook silent acquisition blocks concurrent calls in this process until the cache is saved', async t => {
  let releaseProvider;
  let releaseSave;
  let providerStarted;
  let saveStarted;
  const providerGate = new Promise(resolve => { releaseProvider = resolve; });
  const saveGate = new Promise(resolve => { releaseSave = resolve; });
  const providerEntered = new Promise(resolve => { providerStarted = resolve; });
  const saveEntered = new Promise(resolve => { saveStarted = resolve; });
  let calls = 0;
  t.mock.method(ConfidentialClientApplication.prototype, 'getTokenCache', () => ({
    deserialize: () => {},
    getAccountByHomeId: async id => ({ homeAccountId: id }),
    serialize: () => '{"cache":"updated"}'
  }));
  t.mock.method(ConfidentialClientApplication.prototype, 'acquireTokenSilent', async ({ account }) => {
    calls++;
    if (calls === 1) {
      providerStarted();
      await providerGate;
    }
    return { account, scopes: ['Calendars.ReadWrite'], accessToken: 'token' };
  });
  const first = createPersonalOutlookOAuth(config);
  const second = createPersonalOutlookOAuth(config);
  const args = {
    homeAccountId: 'serial-account.tenant', serializedCache: '{"cache":"old"}',
    saveCache: async () => {}
  };
  const pending = first.acquireAccessToken({
    ...args, saveCache: async () => { saveStarted(); await saveGate; }
  });
  try {
    await providerEntered;
    await assert.rejects(second.acquireAccessToken({ ...args, homeAccountId: args.homeAccountId.toUpperCase() }),
      error => error.code === 'OUTLOOK_SILENT_ACQUISITION_BLOCKED');
    assert.equal(calls, 1);
    releaseProvider();
    await saveEntered;
    await assert.rejects(second.acquireAccessToken(args),
      error => error.code === 'OUTLOOK_SILENT_ACQUISITION_BLOCKED');
    releaseSave();
    assert.deepEqual(await pending, { accessToken: 'token' });
    assert.deepEqual(await second.acquireAccessToken(args), { accessToken: 'token' });
    assert.equal(calls, 2);
  } finally {
    releaseProvider();
    releaseSave();
    await pending.catch(() => {});
  }
});

test('Outlook silent acquisition releases the process guard when the provider was never called', async t => {
  let present = false;
  let calls = 0;
  t.mock.method(ConfidentialClientApplication.prototype, 'getTokenCache', () => ({
    deserialize: () => {},
    getAccountByHomeId: async id => present ? { homeAccountId: id } : null,
    serialize: () => '{"cache":"updated"}'
  }));
  t.mock.method(ConfidentialClientApplication.prototype, 'acquireTokenSilent', async ({ account }) => {
    calls++;
    return { account, scopes: ['Calendars.ReadWrite'], accessToken: 'token' };
  });
  const provider = createPersonalOutlookOAuth(config);
  const args = { homeAccountId: 'preflight.tenant', serializedCache: '{"cache":"old"}', saveCache: async () => {} };
  await assert.rejects(provider.acquireAccessToken(args), /absent du cache/);
  assert.equal(calls, 0);
  present = true;
  assert.deepEqual(await provider.acquireAccessToken(args), { accessToken: 'token' });
  assert.equal(calls, 1);
});

test('Outlook silent acquisition rejects invalid accounts, permissions, tokens and caches', async t => {
  let account = { homeAccountId: 'validation-account-0.tenant' };
  let cachedAccount = account;
  let result = { account, scopes: ['Calendars.ReadWrite'], accessToken: 'access-token' };
  let updatedCache = '{"refresh":"updated"}';
  let saved = false;
  t.mock.method(ConfidentialClientApplication.prototype, 'getTokenCache', () => ({
    deserialize: () => {},
    getAccountByHomeId: async () => cachedAccount,
    serialize: () => updatedCache
  }));
  t.mock.method(ConfidentialClientApplication.prototype, 'acquireTokenSilent', async () => result);
  const provider = createPersonalOutlookOAuth(config);
  const acquire = () => provider.acquireAccessToken({
    homeAccountId: account.homeAccountId, serializedCache: '{"cache":"old"}',
    saveCache: async () => { saved = true; }
  });
  await assert.rejects(provider.acquireAccessToken({
    homeAccountId: '', serializedCache: '{}', saveCache: async () => {}
  }), TypeError);
  cachedAccount = { homeAccountId: 'other' };
  await assert.rejects(acquire(), /absent du cache/);
  cachedAccount = account;
  for (const [index, bad] of [
    () => null,
    () => ({ account: { homeAccountId: 'other' }, scopes: ['Calendars.ReadWrite'], accessToken: 'token' }),
    () => ({ account, scopes: ['Calendars.Read'], accessToken: 'token' }),
    () => ({ account, scopes: ['Calendars.ReadWrite'], accessToken: 'bad token' }),
    () => ({ account, scopes: ['Calendars.ReadWrite'], accessToken: '' })
  ].entries()) {
    account = { homeAccountId: `validation-account-${index + 1}.tenant` };
    cachedAccount = account;
    result = bad();
    await assert.rejects(acquire(), /Microsoft n’a pas confirmé/);
  }
  account = { homeAccountId: 'validation-cache.tenant' };
  cachedAccount = account;
  result = { account, scopes: ['Calendars.ReadWrite'], accessToken: 'token' };
  updatedCache = '{}';
  await assert.rejects(acquire(), /cache/);
  assert.equal(saved, false);
});

test('Outlook silent acquisition rejects a real empty MSAL cache without saving', async () => {
  let saved = false;
  await assert.rejects(createPersonalOutlookOAuth(config).acquireAccessToken({
    homeAccountId: 'account.tenant', serializedCache: '{}',
    saveCache: async () => { saved = true; }
  }), /absent du cache/);
  assert.equal(saved, false);
});

test('Outlook silent acquisition propagates provider and persistence failures without returning a token', async t => {
  let account = { homeAccountId: 'provider-failure.tenant' };
  const failure = new Error('provider failed');
  let providerFails = true;
  let persistenceFails = true;
  t.mock.method(ConfidentialClientApplication.prototype, 'getTokenCache', () => ({
    deserialize: () => {},
    getAccountByHomeId: async () => account,
    serialize: () => '{"cache":"updated"}'
  }));
  t.mock.method(ConfidentialClientApplication.prototype, 'acquireTokenByCode', async () => ({
    account, scopes: ['Calendars.ReadWrite']
  }));
  t.mock.method(ConfidentialClientApplication.prototype, 'acquireTokenSilent', async () => {
    if (providerFails) throw failure;
    return { account, scopes: ['Calendars.ReadWrite'], accessToken: 'token' };
  });
  const provider = createPersonalOutlookOAuth(config);
  let saveCalls = 0;
  const acquire = () => provider.acquireAccessToken({
    homeAccountId: account.homeAccountId, serializedCache: '{"cache":"old"}',
    saveCache: async () => {
      saveCalls++;
      if (persistenceFails) throw failure;
    }
  });
  await assert.rejects(acquire(), error => error === failure);
  assert.equal(saveCalls, 0);
  await assert.rejects(acquire(), error => error.code === 'OUTLOOK_SILENT_ACQUISITION_BLOCKED');
  providerFails = false;
  persistenceFails = false;
  await provider.complete({ code: 'reauthorization-code', verifier, nonce, saveCredentials: async () => {} });
  assert.deepEqual(await acquire(), { accessToken: 'token' });
  assert.equal(saveCalls, 1);

  account = { homeAccountId: 'storage-failure.tenant' };
  persistenceFails = true;
  await assert.rejects(acquire(), error => error === failure);
  assert.equal(saveCalls, 2);
  await assert.rejects(acquire(), error => error.code === 'OUTLOOK_SILENT_ACQUISITION_BLOCKED');
  persistenceFails = false;
  await provider.complete({ code: 'reauthorization-code', verifier, nonce, saveCredentials: async () => {} });
  assert.deepEqual(await acquire(), { accessToken: 'token' });
  assert.equal(saveCalls, 3);
});
