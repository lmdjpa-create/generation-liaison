'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { createMail } = require('../../entraide-independante/mail');
const { readMailConfig } = require('../mail');
const { createApplication } = require('../serveur');

test('network email configuration is optional and rejects incomplete or invalid settings', () => {
  const empty = readMailConfig({});
  assert.equal(createMail(empty), null);
  assert.equal(empty.requireVerifiedEmail, false);
  for (const env of [
    { RESEAU_EMAIL_VERIFICATION_REQUIRED: 'yes' },
    { RESEAU_EMAIL_VERIFICATION_REQUIRED: 'true' },
    { RESEAU_RESEND_API_KEY: 'key' },
    { RESEAU_MAIL_FROM: 'service@example.test' },
    { RESEAU_RESEND_API_KEY: 'bad key', RESEAU_MAIL_FROM: 'service@example.test' },
    { RESEAU_RESEND_API_KEY: 'key', RESEAU_MAIL_FROM: 'invalid' }
  ]) assert.throws(() => readMailConfig(env));
});

test('network startup rejects missing verification configuration before opening storage', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'serveur.js')], {
    encoding: 'utf8',
    env: { ...process.env, RESEAU_EMAIL_VERIFICATION_REQUIRED: 'true', RESEAU_RESEND_API_KEY: '', RESEAU_MAIL_FROM: '' }
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Configurez RESEAU_RESEND_API_KEY et RESEAU_MAIL_FROM/u);
});

test('network verification and recovery use the configured simulated transport', async () => {
  const config = readMailConfig({
    RESEAU_RESEND_API_KEY: 'test-key',
    RESEAU_MAIL_FROM: 'service@example.test',
    RESEAU_EMAIL_VERIFICATION_REQUIRED: 'true'
  });
  const calls = [];
  let resolveReset;
  const resetSent = new Promise(resolve => { resolveReset = resolve; });
  let failDelivery = false;
  const mail = createMail(config, async (url, options) => {
    calls.push({ url, options });
    if (failDelivery) return { ok: false };
    if (calls.length === 2) resolveReset();
    return { ok: true, json: async () => ({ id: 'accepted' }) };
  });
  const app = createApplication({ memory: true, mail, requireVerifiedEmail: config.requireVerifiedEmail });
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    async function post(path, data, token) {
      const response = await fetch(origin + path, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(data)
      });
      return { status: response.status, body: await response.json() };
    }
    const member = await post('/api/register', { email: 'membre@example.test', password: 'mot-de-passe-valide' });
    assert.equal(member.status, 201);
    const token = member.body.token;
    const publication = { alias: 'Camille', city: 'Lyon', text: 'Bonjour' };
    assert.equal((await post('/api/posts', publication, token)).body.code, 'email_verification_required');
    assert.equal((await post('/api/email/send', {}, token)).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.resend.com/emails');
    const sent = JSON.parse(calls[0].options.body);
    assert.equal(sent.from, 'service@example.test');
    assert.deepEqual(sent.to, ['membre@example.test']);
    assert.match(sent.subject, /Réseau Génération Liaison/);
    assert.doesNotMatch(sent.text, /service Entraide/);
    assert.match(sent.text, /aucun accès au compte principal Génération Liaison/);
    const code = /\n\n([A-Za-z0-9_-]{43})\n\n/u.exec(sent.text);
    assert.ok(code);
    assert.equal((await post('/api/email/verify', { code: code[1] }, token)).body.emailVerified, true);
    assert.equal((await post('/api/posts', publication, token)).status, 201);

    const unknown = await post('/api/password/request', { email: 'absent@example.test' });
    const recovery = await post('/api/password/request', { email: 'membre@example.test' });
    assert.deepEqual(recovery.body, unknown.body);
    let timer;
    try {
      await Promise.race([resetSent, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Envoi simulé de récupération non reçu.')), 5000);
      })]);
    } finally { clearTimeout(timer); }
    const resetMessage = JSON.parse(calls[1].options.body);
    assert.match(resetMessage.subject, /Récupération.*Réseau Génération Liaison/);
    const resetCode = /\n\n([A-Za-z0-9_-]{43})\n\n/u.exec(resetMessage.text);
    assert.ok(resetCode);
    const reset = { email: 'membre@example.test', code: resetCode[1], newPassword: 'nouveau-mot-de-passe' };
    assert.equal((await post('/api/password/reset', reset)).status, 200);
    assert.equal((await post('/api/password/reset', reset)).body.code, 'invalid_code');
    const me = await fetch(`${origin}/api/me`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(me.status, 401);
    assert.equal((await post('/api/login', { email: reset.email, password: reset.newPassword })).status, 200);

    const other = await post('/api/register', { email: 'autre@example.test', password: 'mot-de-passe-valide' });
    failDelivery = true;
    const failed = await post('/api/email/send', {}, other.body.token);
    assert.equal(failed.status, 503);
    assert.equal(failed.body.code, 'mail_unavailable');
    assert.doesNotMatch(JSON.stringify(failed.body), /test-key|service@example\.test/u);
    assert.equal(app.store.db.prepare("SELECT COUNT(*) AS n FROM email_challenges WHERE purpose = 'verify'").get().n, 0);
  } finally { await app.close(); }
});

test('network mail delivery failures are not reported as success', async () => {
  const config = readMailConfig({ RESEAU_RESEND_API_KEY: 'test-key', RESEAU_MAIL_FROM: 'service@example.test' });
  for (const response of [{ ok: false }, { ok: true, json: async () => ({}) }]) {
    const mail = createMail(config, async () => response);
    await assert.rejects(mail.sendCode('membre@example.test', 'reset', 'code'));
  }
});
