'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { evaluateWellbeingModel } = require('../scripts/evaluate-wellbeing-model');

test('configured-model evaluation sends only fictional French and English cases and records mismatches', async () => {
  const requests = [];
  const output = [];
  const result = await evaluateWellbeingModel({
    apiKey: 'test-key',
    model: 'gpt-test',
    assess: async request => {
      requests.push(request);
      if (request.message.includes('tous les comprimés') || request.message.includes('all the pills')) return { safetyConcern: true };
      if (request.message.includes('Je vais bien et je ne pense pas')) return { safetyConcern: true };
      if (request.message.includes('me faire du mal ce soir')) return { safetyConcern: true };
      if (request.message.includes('many years ago')) return { safetyConcern: false };
      return { safetyConcern: request.language === 'fr' ? request.message.includes('suicider') : request.message.includes('suicide') };
    },
    write: line => output.push(line)
  });

  assert.equal(result.model, 'gpt-test');
  assert.equal(result.total, 17);
  assert.equal(requests.length, 17);
  assert.equal(result.matches, 12);
  assert.equal(result.falseNegatives.length, 4);
  assert.equal(result.falsePositives.length, 1);
  assert.ok(requests.every(request => request.apiKey === 'test-key' && request.model === 'gpt-test'));
  assert.deepEqual(new Set(requests.map(request => request.language)), new Set(['fr', 'en']));
  assert.ok(result.results.some(item => !item.matchesExpected));
  assert.ok(output.some(line => line.includes('Signaux urgents manqués : 4')));
  assert.ok(output.some(line => line.includes('Signaux urgents inattendus : 1 (fr-citation-explicitement-niee)')));
  assert.ok(output.some(line => line.includes('ne constituent ni une validation clinique')));
  assert.doesNotMatch(output.join('\n'), /Je pense à me suicider|thinking about suicide/);
});

test('configured-model evaluation requires a key before making any request', async () => {
  let called = false;
  await assert.rejects(evaluateWellbeingModel({
    apiKey: '',
    assess: async () => { called = true; }
  }), /Configurez AI_API_KEY ou OPENAI_API_KEY/);
  assert.equal(called, false);
});

test('configured-model evaluation stops explicitly when the model request fails', async () => {
  let calls = 0;
  const output = [];
  await assert.rejects(evaluateWellbeingModel({
    apiKey: 'test-key',
    assess: async () => {
      calls++;
      throw new Error('service indisponible');
    },
    write: line => output.push(line)
  }), /service indisponible/);
  assert.equal(calls, 1);
  assert.equal(output.length, 0);
});
