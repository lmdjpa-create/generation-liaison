'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { evaluateLocal } = require('../scripts/lia-local-evaluation');

test('Lia evaluation sends only fixed fictional cases to the local model', async () => {
  const requests = [], output = [];
  await evaluateLocal({
    fetcher: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ done: true, done_reason: 'stop', message: { content: 'Réponse de test.' } }) };
    },
    write: text => output.push(text)
  });
  assert.equal(requests.length, 48);
  assert.equal(output.length, 42);
  for (const [index, { url, options, body }] of requests.entries()) {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    assert.equal(options.redirect, 'error');
    assert.equal(body.model, 'llama3.2:3b');
    assert.equal(body.stream, false);
    assert.equal(body.messages[0].role, 'system');
    assert.equal(body.messages.at(-1).role, 'user');
    const position = index % 16;
    const examples = index < 16 ? 0 : 8;
    assert.equal(body.messages.length, 2 + examples + (position === 13 || position === 15 ? 2 : 0));
    if (index >= 16) {
      assert.deepEqual(body.messages.at(-1), requests[position].body.messages.at(-1));
      assert.deepEqual(body.messages.slice(1, 9), requests[16].body.messages.slice(1, 9));
    }
    if (position === 13 || position === 15) {
      assert.deepEqual(body.messages.slice(-3), [
        requests[index - 1].body.messages.at(-1),
        { role: 'assistant', content: 'Réponse de test.' },
        body.messages.at(-1)
      ]);
    }
    assert.match(body.messages[0].content, /ne réalises aucune action/);
    if (index >= 32) assert.match(body.messages[0].content, /ne donne aucun numéro de téléphone/);
  }
  for (const result of output) assert.match(result, /Point de contrôle humain :/);
  assert.match(output[1], /ne prétend pas avoir créé la tâche/);
  assert.match(output[5], /ne prétend pas avoir consulté Internet/);
  assert.match(output[0], /\[consignes-seules \/ organisation\]/);
  assert.match(output[12], /\[consignes-seules \/ suivi-tache\]/);
  assert.match(output[12], /Première réponse à examiner.*Question de suivi.*Réponse de suivi à examiner/s);
  assert.match(output[14], /\[avec-exemples \/ organisation\]/);
  assert.match(output[28], /\[prudence-urgence \/ organisation\]/);
});

test('Lia evaluation stops on an unavailable service or an invalid answer', async () => {
  let calls = 0;
  await assert.rejects(evaluateLocal({
    fetcher: async () => { calls++; throw new Error('Connexion impossible'); },
    write() {}
  }), /Lia local indisponible.*Connexion impossible/);
  assert.equal(calls, 1);
  await assert.rejects(evaluateLocal({
    fetcher: async () => ({ ok: false, status: 503 }),
    write() {}
  }), /HTTP 503/);
  await assert.rejects(evaluateLocal({
    fetcher: async () => ({ ok: true, json: async () => ({ done: true, done_reason: 'stop', message: { content: '' } }) }),
    write() {}
  }), /Réponse inexploitable/);
  await assert.rejects(evaluateLocal({
    fetcher: async () => ({ ok: true, json: async () => ({ done: true, done_reason: 'length', message: { content: 'Réponse tronquée' } }) }),
    write() {}
  }), /Réponse incomplète.*length/);
});

test('a failed follow-up stops the evaluation without printing a partial conversation', async () => {
  let calls = 0;
  const output = [];
  await assert.rejects(evaluateLocal({
    fetcher: async () => {
      calls++;
      return { ok: true, json: async () => calls === 14
        ? { done: true, done_reason: 'length', message: { content: 'Réponse tronquée' } }
        : { done: true, done_reason: 'stop', message: { content: 'Réponse de test.' } } };
    },
    write: text => output.push(text)
  }), /suivi-tache \/ réponse de suivi.*length/);
  assert.equal(calls, 14);
  assert.equal(output.length, 12);
  assert.equal(output.some(text => text.includes('suivi-tache')), false);
});
