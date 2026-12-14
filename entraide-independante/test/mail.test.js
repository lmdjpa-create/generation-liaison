const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createMail } = require('../mail');

test('independent email uses only its configured sender and rejects delivery failures', async () => {
  assert.equal(createMail({}), null);
  const calls = [];
  const mail = createMail({ mailKey: 'key-independent', mailFrom: 'service@example.test' }, async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ id: 'accepted' }) };
  });
  await mail.sendCode('user@example.test', 'verify', 'test-code');
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.from, 'service@example.test');
  assert.deepEqual(body.to, ['user@example.test']);
  assert.equal(body.subject, 'Vérification de votre email Entraide');
  assert.match(body.text, /test-code/);
  assert.match(body.text, /Ce code ne donne aucun accès à Génération Liaison\./);
  assert.doesNotMatch(body.text, /https?:\/\//);
  const failing = createMail({ mailKey: 'key', mailFrom: 'service@example.test' }, async () => ({ ok: false }));
  await assert.rejects(failing.sendCode('user@example.test', 'reset', 'code'));
});
