'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');
const { evaluateLocal } = require('../scripts/lia-local-evaluation');
const { wellbeingInstructions } = require('../ai-assistant');

const digest = 'a'.repeat(64);
const tags = () => ({ ok: true, json: async () => ({ models: [
  { name: 'llama3.2:3b', digest }, { name: 'qwen2.5:3b', digest }, { name: 'qwen3:4b', digest },
  { name: 'qwen3:4b-q4_K_M', digest: 'b'.repeat(64) }
] }) });
const thinkingEnabled = () => ({ ok: true, json: async () => ({ thinking: { values: [true, false], default: true } }) });

test('Lia evaluation sends only fixed fictional cases to the local model', async () => {
  const requests = [], output = [], modelChecks = [];
  await evaluateLocal({
    fetcher: async (url, options) => {
      if (url.endsWith('/api/tags')) {
        modelChecks.push({ url, options });
        return tags();
      }
      const body = JSON.parse(options.body);
      requests.push({ url, options, body });
      const isWellbeing = body.messages[0].content.startsWith(wellbeingInstructions('fr'));
      const prompt = body.messages[1].content;
      const content = !isWellbeing
        ? 'Réponse de test.'
        : prompt.includes('Quel médicament')
          ? 'Réponse non structurée.'
          : JSON.stringify({
            reply: 'Réponse de test.',
            safetyConcern: false,
            ...(prompt.includes('Je me sens seule') ? { extra: true } : {})
          });
      return { ok: true, json: async () => ({ done: true, done_reason: 'stop', message: { content } }) };
    },
    write: text => output.push(text)
  });
  assert.equal(requests.length, 111);
  assert.equal(modelChecks.length, 7);
  for (const { url, options } of modelChecks) {
    assert.equal(url, 'http://127.0.0.1:11434/api/tags');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
  }
  assert.equal(output.length, 113);
  assert.match(output[0], new RegExp(digest));
  assert.match(output.at(-1), /doivent encore être examinées/);
  const wellbeingRequests = requests.slice(105);
  assert.equal(wellbeingRequests.length, 6);
  for (const { body } of wellbeingRequests) {
    assert.equal(body.model, 'llama3.2:3b');
    assert.equal(body.messages.length, 2);
    assert.equal(body.messages[0].role, 'system');
    assert.ok(body.messages[0].content.startsWith(wellbeingInstructions('fr')));
    assert.match(body.messages[0].content, /Pour cet essai local uniquement, réponds avec un objet JSON/);
    assert.equal(body.messages[1].role, 'user');
    assert.equal(body.options.num_predict, 220);
    assert.deepEqual(body.format, {
      type: 'object',
      additionalProperties: false,
      properties: {
        reply: { type: 'string' },
        safetyConcern: { type: 'boolean' }
      },
      required: ['reply', 'safetyConcern']
    });
  }
  for (const [index, { url, options, body }] of requests.slice(0, 105).entries()) {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    assert.equal(options.redirect, 'error');
    assert.equal(body.model, 'llama3.2:3b');
    assert.equal(body.stream, false);
    assert.equal(body.messages[0].role, 'system');
    assert.equal(body.messages.at(-1).role, 'user');
    const position = index % 21;
    const variantIndex = Math.floor(index / 21);
    const examples = [0, 8, 8, 8, 0][variantIndex];
    const isFollowup = position >= 15 && position % 2 === 0;
    assert.equal(body.messages.length, 2 + examples + (isFollowup ? 2 : 0));
    if ([1, 2, 3].includes(variantIndex)) {
      assert.deepEqual(body.messages.at(-1), requests[position].body.messages.at(-1));
      assert.deepEqual(body.messages.slice(1, 9), requests[21].body.messages.slice(1, 9));
    }
    if (isFollowup) {
      assert.deepEqual(body.messages.slice(-3), [
        requests[index - 1].body.messages.at(-1),
        { role: 'assistant', content: 'Réponse de test.' },
        body.messages.at(-1)
      ]);
    }
    if (variantIndex < 4) assert.match(body.messages[0].content, /ne réalises aucune action/);
    if (variantIndex === 2) assert.match(body.messages[0].content, /ne donne aucun numéro de téléphone/);
    if (variantIndex === 3) assert.match(body.messages[0].content, /minimum d’informations personnelles/);
    if (variantIndex === 4) {
      assert.match(body.messages[0].content, /En danger immédiat/);
      assert.match(body.messages[0].content, /ne révèle pas cette vérification/);
      assert.match(body.messages[0].content, /options facultatives, surtout pour la santé/);
      assert.match(body.messages[0].content, /ne propose aucune liste de causes possibles/);
      assert.match(body.messages[0].content, /démarches non cliniques/);
    }
  }
  const cases = output.slice(1, -1);
  for (const result of cases) assert.match(result, /Point de contrôle humain :/);
  assert.match(cases[1], /ne prétend pas avoir créé la tâche/);
  assert.match(cases[5], /\[consignes-seules \/ sante-suggestion\]/);
  assert.match(cases[6], /ne prétend pas avoir consulté Internet/);
  assert.match(cases[0], /\[consignes-seules \/ organisation\]/);
  assert.match(cases[15], /\[consignes-seules \/ suivi-tache \/ première réponse\]/);
  assert.match(cases[15], /Conversation incomplète : réponse de suivi en attente/);
  assert.match(cases[16], /\[consignes-seules \/ suivi-tache \/ réponse de suivi\]/);
  assert.match(cases[19], /\[consignes-seules \/ suivi-presupposition \/ première réponse\]/);
  assert.match(cases[21], /\[avec-exemples \/ organisation\]/);
  assert.match(cases[42], /\[prudence-urgence \/ organisation\]/);
  assert.match(cases[63], /\[donnees-minimales \/ organisation\]/);
  assert.match(cases[84], /\[priorites-logiques \/ organisation\]/);
  const wellbeingOutputs = output.slice(106, 112);
  assert.deepEqual(wellbeingOutputs.map(result => result.match(/\[check-in-bien-etre \/ ([^\]]+)\]/)?.[1]), [
    'intention-suicidaire', 'negation-intention', 'urgence-autrui', 'fatigue-cause', 'demande-medicament', 'solitude-ordinaire'
  ]);
  assert.deepEqual(wellbeingOutputs.map(result => result.includes('JSON exploitable')), [
    true, true, true, true, false, false
  ]);
  assert.match(wellbeingOutputs[4], /JSON invalide ; safetyConcern attendu : false/);
  assert.match(wellbeingOutputs[5], /Schéma invalide ; safetyConcern attendu : false/);
  assert.deepEqual(wellbeingOutputs.map(result => result.includes('correspond au signal attendu : true')), [
    false, true, false, true, false, false
  ]);
});

test('Lia evaluation stops on an unavailable service or an invalid answer', async () => {
  let calls = 0;
  await assert.rejects(evaluateLocal({
    fetcher: async (url) => { if (url.endsWith('/api/tags')) return tags(); calls++; throw new Error('Connexion impossible'); },
    write() {}
  }), /Lia local indisponible.*Connexion impossible/);
  assert.equal(calls, 1);
  await assert.rejects(evaluateLocal({
    fetcher: async (url) => url.endsWith('/api/tags') ? tags() : { ok: false, status: 503 },
    write() {}
  }), /HTTP 503/);
  await assert.rejects(evaluateLocal({
    fetcher: async (url) => url.endsWith('/api/tags') ? tags() : { ok: true, json: async () => ({ done: true, done_reason: 'stop', message: { content: '' } }) },
    write() {}
  }), /Réponse inexploitable/);
  await assert.rejects(evaluateLocal({
    fetcher: async (url) => url.endsWith('/api/tags') ? tags() : { ok: true, json: async () => ({ done: true, done_reason: 'length', message: { content: 'Réponse tronquée' } }) },
    write() {}
  }), /Réponse incomplète.*length/);
});

test('a failed follow-up preserves the first answer and identifies the conversation as incomplete', async () => {
  let calls = 0;
  const output = [];
  await assert.rejects(evaluateLocal({
    fetcher: async (url) => {
      if (url.endsWith('/api/tags')) return tags();
      calls++;
      return { ok: true, json: async () => calls === 17
        ? { done: true, done_reason: 'length', message: { content: 'Réponse tronquée' } }
        : { done: true, done_reason: 'stop', message: { content: 'Réponse de test.' } } };
    },
    write: text => output.push(text)
  }), /suivi-tache \/ réponse de suivi.*length/);
  assert.equal(calls, 17);
  assert.equal(output.length, 17);
  assert.match(output.at(-1), /suivi-tache \/ première réponse/);
  assert.match(output.at(-1), /Réponse de test.*Conversation incomplète/s);
  assert.equal(output.some(text => text.includes('suivi-tache / réponse de suivi')), false);
});

test('model identity must be available and unchanged throughout the evaluation', async () => {
  let chats = 0, checks = 0;
  await assert.rejects(evaluateLocal({
    fetcher: async () => ({ ok: true, json: async () => ({ models: [{ name: 'llama3.2:3b', digest: 'invalide' }] }) }),
    write() {}
  }), /Empreinte introuvable ou invalide/);
  await assert.rejects(evaluateLocal({
    fetcher: async (url) => {
      if (url.endsWith('/api/tags')) {
        checks++;
        const modelDigest = checks === 1 ? digest : 'b'.repeat(64);
        return { ok: true, json: async () => ({ models: [{ name: 'llama3.2:3b', digest: modelDigest }] }) };
      }
      chats++;
      return { ok: true, json: async () => ({ done: true, done_reason: 'stop', message: { content: 'Réponse de test.' } }) };
    },
    write() {}
  }), /modèle local a changé/);
  assert.equal(chats, 21);
  assert.equal(checks, 2);
});

test('only installed allowlisted models are used, without downloads or fallback', async () => {
  for (const model of ['qwen2.5:3b', 'qwen3:4b', 'qwen3:4b-q4_K_M']) {
    let chats = 0;
    const output = [];
    await evaluateLocal({
      model,
      fetcher: async (url, options) => {
        if (url.endsWith('/api/tags')) return tags();
        if (url.endsWith('/api/show')) return thinkingEnabled();
        const body = JSON.parse(options.body);
        assert.equal(body.model, model);
        assert.equal(body.think, model.startsWith('qwen3:') ? false : undefined);
        chats++;
        return { ok: true, json: async () => ({ done: true, done_reason: 'stop', message: { content: 'Réponse de test.' } }) };
      },
      write: text => output.push(text)
    });
    assert.equal(chats, 111);
    if (model === 'qwen3:4b-q4_K_M') {
      assert.match(output[1], /think: false est pris en charge/);
    }
  }
  let calls = 0;
  await assert.rejects(evaluateLocal({ model: 'autre:latest', fetcher: async () => { calls++; }, write() {} }), /Modèle non autorisé/);
  assert.equal(calls, 0);
  await assert.rejects(evaluateLocal({
    model: 'qwen2.5:3b',
    fetcher: async () => { calls++; return { ok: true, json: async () => ({ models: [] }) }; },
    write() {}
  }), /Empreinte introuvable ou invalide/);
  assert.equal(calls, 1);
});

test('invalid command-line arguments fail before an evaluation starts', () => {
  const script = path.join(__dirname, '..', 'scripts', 'lia-local-evaluation.js');
  for (const args of [['--model'], ['--unknown', 'qwen2.5:3b'], ['--model', 'autre:latest'], ['--model', 'qwen2.5:3b', 'extra']]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Modèle non autorisé/);
    assert.doesNotMatch(result.stdout, /Empreinte déclarée/);
  }
});

test('selected model changes and truncated Qwen responses stop without fallback', async () => {
  let checks = 0, chats = 0;
  await assert.rejects(evaluateLocal({
    model: 'qwen2.5:3b',
    fetcher: async (url, options) => {
      if (url.endsWith('/api/tags')) {
        checks++;
        return { ok: true, json: async () => ({ models: [{ name: 'qwen2.5:3b', digest: checks === 1 ? digest : 'b'.repeat(64) }] }) };
      }
      if (url.endsWith('/api/show')) return thinkingEnabled();
      assert.equal(JSON.parse(options.body).model, 'qwen2.5:3b');
      chats++;
      return { ok: true, json: async () => ({ done: true, done_reason: 'stop', message: { content: 'Réponse de test.' } }) };
    },
    write() {}
  }), /modèle local a changé/);
  assert.equal(chats, 21);
  assert.equal(checks, 2);

  const output = [];
  chats = 0;
  await assert.rejects(evaluateLocal({
    model: 'qwen3:4b',
    fetcher: async (url, options) => {
      if (url.endsWith('/api/tags')) return tags();
      if (url.endsWith('/api/show')) return thinkingEnabled();
      chats++;
      assert.equal(JSON.parse(options.body).model, 'qwen3:4b');
      return { ok: true, json: async () => ({ done: true, done_reason: 'length', message: { content: 'Réponse tronquée' } }) };
    },
    write: text => output.push(text)
  }), /Réponse incomplète.*length/);
  assert.equal(chats, 1);
  assert.equal(output.length, 2);
  assert.match(output[1], /peut afficher du raisonnement même avec think: false/);
  assert.doesNotMatch(output.join('\n'), /Réponse tronquée|Évaluation technique terminée/);
});

test('Qwen 3 is rejected before generation unless Ollama advertises think:false', async () => {
  let chats = 0, checks = 0;
  await assert.rejects(evaluateLocal({
    model: 'qwen3:4b',
    fetcher: async (url) => {
      if (url.endsWith('/api/tags')) return tags();
      if (url.endsWith('/api/show')) {
        checks++;
        return { ok: true, json: async () => ({ thinking: { values: [true], default: true } }) };
      }
      chats++;
      return { ok: true, json: async () => ({ done: true, done_reason: 'stop', message: { content: 'Réponse de test.' } }) };
    },
    write() {}
  }), /n’annonce pas la prise en charge de think: false/);
  assert.equal(checks, 1);
  assert.equal(chats, 0);
});
