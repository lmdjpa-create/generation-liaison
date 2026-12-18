const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  generateAdminReply,
  generatePersonalReply,
  generateReply,
  generateWellbeingAssessment,
  generateWellbeingReply,
  suggestMessageRewrite,
  suggestTask,
  reviewSiteMetrics
} = require('../ai-assistant');

test('requires a configured AI provider on the server', async () => {
  await assert.rejects(
    generateReply({ name: 'Jeanne', messages: [], apiKey: '' }),
    error => error.status === 503
  );
});

test('personal Lia uses role-specific, non-medical instructions', async () => {
  const originalFetch = global.fetch;
  let payload;
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({ output_text: 'Je peux vous aider à préparer votre demande.' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  try {
    await generatePersonalReply({
      role: 'staff',
      name: 'Nora',
      messages: [{ role: 'user', content: 'Comment préparer une transmission ?' }],
      apiKey: 'test-key',
      customInstructions: 'Réponds avec trois points.',
      language: 'fr'
    });
    assert.equal(payload.tools, undefined);
    assert.match(payload.instructions, /tu aides un soignant/i);
    assert.match(payload.instructions, /ne peux modifier aucun compte, document ou dossier/i);
    assert.match(payload.instructions, /pose une question simple plutôt que d’inventer/i);
    assert.match(payload.instructions, /Utilise tes connaissances générales/);
    assert.match(payload.instructions, /distingue-les des informations personnelles/);
    assert.match(payload.instructions, /Formule les propositions comme des options facultatives/);
    assert.match(payload.instructions, /ne recommande aucun médicament, dosage ou geste de soin/);
    assert.match(payload.instructions, /ne propose aucune liste de causes possibles/);
    assert.match(payload.instructions, /Tu peux suggérer de demander l’avis d’un professionnel/);
    assert.match(payload.instructions, /pas accès à Internet ni aux sources en temps réel/);
    assert.match(payload.instructions, /N’invente jamais de source, de lien ou de citation/);
    assert.match(payload.instructions, /uniquement si elles sont compatibles avec les règles ci-dessus/);
    assert.match(payload.instructions, /Prends une initiative limitée/);
    assert.match(payload.instructions, /une seule prochaine étape concrète et facultative/);
    assert.match(payload.instructions, /demande l’accord explicite de la personne et attends une confirmation claire/);
    assert.match(payload.instructions, /tu ne reçois que le message actuel/);
    assert.match(payload.instructions, /au plus les deux derniers messages de sa conversation/);
    assert.match(payload.instructions, /Un « oui » ne vaut accord que s’il répond directement à ta question précédente/);
    assert.match(payload.instructions, /aucun brouillon n’est envoyé, partagé ou enregistré par toi/);
    assert.match(payload.instructions, /Never send, share, or save a draft/);
    assert.match(payload.instructions, /toute action externe exige une confirmation distincte dans l’application/);
    assert.match(payload.instructions, /Bonjour Nora/);
    assert.match(payload.instructions, /Réponds avec trois points/);
    assert.equal(payload.store, false);
    await generatePersonalReply({
      role: 'senior',
      name: 'Alice',
      messages: [{ role: 'user', content: 'Hello' }],
      apiKey: 'test-key',
      language: 'en',
      suggestNextStep: false
    });
    assert.match(payload.instructions, /Hello Alice/);
    assert.match(payload.instructions, /without proactively suggesting a next step/);
    assert.doesNotMatch(payload.instructions, /take limited initiative/);
  } finally {
    global.fetch = originalFetch;
  }
  await assert.rejects(
    generatePersonalReply({ role: 'admin', name: 'Test', messages: [], apiKey: 'test-key' }),
    TypeError
  );
});

test('rejects malformed API keys without exposing them or calling OpenAI', async () => {
  const originalFetch = global.fetch;
  let fetchCalled = false;
  global.fetch = async () => { fetchCalled = true; };
  try {
    for (const apiKey of ['sk-test’cle', 'sk-test\ncle', ' sk-test', '"sk-test"', 'sk-test secret']) {
      await assert.rejects(
        generateAdminReply({ messages: [{ role: 'user', content: 'Bonjour' }], apiKey }),
        error => error.status === 503 && /clé du fournisseur IA.*invalide/.test(error.message) && !error.message.includes(apiKey)
      );
    }
    assert.equal(fetchCalled, false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('site review follows the selected language without claiming quota monitoring or web access', async () => {
  const originalFetch = global.fetch;
  let payload;
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({ output_text: 'Vérifiez les compteurs.' }), { status: 200 });
  };
  try {
    const metrics = { requests: 2, serverErrors: 0 };
    await reviewSiteMetrics({ metrics, apiKey: 'test-key' });
    assert.match(payload.instructions, /quota journalier du fournisseur météo/);
    assert.match(payload.instructions, /rechercher un autre fournisseur/);
    assert.match(payload.instructions, /Ne déduis pas l'utilisation du quota/);
    assert.match(payload.instructions, /pas accès à Internet ni au quota météo/);
    assert.match(payload.instructions, /Réponds en français/);
    assert.deepEqual(payload.input, [{ role: 'user', content: JSON.stringify(metrics) }]);
    await reviewSiteMetrics({ metrics, apiKey: 'test-key', language: 'en' });
    assert.match(payload.instructions, /Réponds en anglais/);
    await assert.rejects(
      reviewSiteMetrics({ metrics, apiKey: 'test-key', language: 'es' }),
      TypeError
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('message rewrite sends only the draft with storage disabled and rejects oversized output', async () => {
  const originalFetch = global.fetch;
  let payload;
  let output = 'Bonjour, comment allez-vous ?';
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({ output_text: output }), { status: 200 });
  };
  try {
    assert.equal(await suggestMessageRewrite({ message: 'Bonjour, ça va ?', apiKey: 'test-key' }), output);
    assert.equal(payload.store, false);
    assert.deepEqual(payload.input, [{ role: 'user', content: 'Bonjour, ça va ?' }]);
    assert.match(payload.instructions, /n'invente aucune information/);
    output = 'a'.repeat(2001);
    await assert.rejects(suggestMessageRewrite({ message: 'Bonjour', apiKey: 'test-key' }), error => error.status === 502);
  } finally {
    global.fetch = originalFetch;
  }
});

test('task suggestion sends only confirmed text with no storage and rejects invalid structured output', async () => {
  const originalFetch = global.fetch;
  let payload;
  let output = JSON.stringify({ title: 'Acheter du pain', dueDate: '2028-07-16' });
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({ output_text: output }), { status: 200 });
  };
  try {
    const result = await suggestTask({ text: 'Acheter du pain demain', today: '2028-07-15', apiKey: 'test-key' });
    assert.deepEqual(result, { title: 'Acheter du pain', dueDate: '2028-07-16' });
    assert.equal(payload.store, false);
    assert.deepEqual(payload.input, [{ role: 'user', content: 'Acheter du pain demain' }]);
    assert.match(payload.instructions, /Date de référence à Paris : 2028-07-15/);
    assert.equal(payload.text.format.type, 'json_schema');
    for (const invalid of ['{', JSON.stringify({ title: '', dueDate: null }),
      JSON.stringify({ title: 'x'.repeat(121), dueDate: null }),
      JSON.stringify({ title: 'Pain', dueDate: '2028-02-30' }),
      JSON.stringify({ title: 'Pain', dueDate: null, extra: true })]) {
      output = invalid;
      await assert.rejects(suggestTask({ text: 'Pain', today: '2028-07-15', apiKey: 'test-key' }),
        error => error.status === 502);
    }
    output = JSON.stringify({ title: ' Pain ', dueDate: null });
    assert.deepEqual(await suggestTask({ text: 'Pain', today: '2028-07-15', apiKey: 'test-key' }),
      { title: 'Pain', dueDate: null });
  } finally {
    global.fetch = originalFetch;
  }
});

test('sends only the supplied conversation and disables API response storage', async () => {
  const originalFetch = global.fetch;
  let requestUrl;
  let requestOptions;
  global.fetch = async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return new Response(JSON.stringify({ output_text: 'Bonjour Jeanne.' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };

  try {
    const reply = await generateReply({
      name: 'Jeanne',
      messages: [{ role: 'user', content: 'Bonjour' }],
      apiKey: 'test-key'
    });
    const body = JSON.parse(requestOptions.body);

    assert.equal(requestUrl, 'https://api.openai.com/v1/responses');
    assert.equal(requestOptions.headers.Authorization, 'Bearer test-key');
    assert.equal(body.store, false);
    assert.match(body.instructions, /Jeanne/);
    assert.deepEqual(body.input, [{ role: 'user', content: 'Bonjour' }]);
    assert.equal(reply, 'Bonjour Jeanne.');
  } finally {
    global.fetch = originalFetch;
  }
});

test('adds administrator instructions without replacing the assistant safety rules', async () => {
  const originalFetch = global.fetch;
  let payload;
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({ output_text: 'Bonjour.' }), { status: 200 });
  };
  try {
    await generateReply({
      name: 'Jeanne',
      messages: [{ role: 'user', content: 'Bonjour' }],
      apiKey: 'test-key',
      customInstructions: 'Utilise des phrases très courtes.'
    });
    assert.match(payload.instructions, /Utilise des phrases très courtes/);
    assert.match(payload.instructions, /Tu ne poses pas de diagnostic/);
    assert.match(payload.instructions, /ne demandes pas d’informations médicales/i);
    assert.match(payload.instructions, /ne déduis ni cause, diagnostic, traitement, efficacité, risque ou pronostic/);
    assert.match(payload.instructions, /présente la consultation d’un professionnel de santé comme une possibilité/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('Lia admin greets an administrator by name in the selected language', async () => {
  const originalFetch = global.fetch;
  let payload;
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({ output_text: 'Hello Alice.' }), { status: 200 });
  };
  try {
    await generateAdminReply({
      name: 'Alice',
      language: 'en',
      messages: [{ role: 'user', content: 'How do I manage accounts?' }],
      apiKey: 'test-key'
    });
    assert.match(payload.instructions, /Hello Alice/);
    assert.match(payload.instructions, /Reply in English/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('Lia admin greets by name and follows the selected language', async () => {
  const originalFetch = global.fetch;
  let payload;
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({ output_text: 'Hello Alice.' }), { status: 200 });
  };
  try {
    await generateAdminReply({
      name: 'Alice',
      language: 'en',
      messages: [{ role: 'user', content: 'How does this work?' }],
      apiKey: 'test-key'
    });
    assert.match(payload.instructions, /Hello Alice/);
    assert.match(payload.instructions, /Reply in English/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('admin chat uses only submitted messages and has no site or action access', async () => {
  const originalFetch = global.fetch;
  let payload;
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({ output_text: 'Je peux vous expliquer les rubriques.' }), { status: 200 });
  };
  try {
    const messages = [{ role: 'user', content: 'Comment gérer les services ?' }];
    const reply = await generateAdminReply({ messages, apiKey: 'test-key' });
    assert.equal(reply, 'Je peux vous expliquer les rubriques.');
    assert.equal(payload.store, false);
    assert.deepEqual(payload.input, messages);
    assert.match(payload.instructions, /Tu es Lia, l’assistant personnel de l’administrateur/);
    assert.match(payload.instructions, /n’as pas accès aux données réelles du site/);
    assert.match(payload.instructions, /Tu ne peux exécuter aucune action administrative/);
    assert.match(payload.instructions, /proposition en étapes/);
    assert.match(payload.instructions, /Lia/);
    assert.match(payload.instructions, /proposition en étapes/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('sends only the submitted wellbeing text to OpenAI without storing the response', async () => {
  const originalFetch = global.fetch;
  let requestOptions;
  global.fetch = async (url, options) => {
    requestOptions = options;
    return new Response(JSON.stringify({ output_text: 'Merci de me l’avoir dit.' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };

  try {
    const reply = await generateWellbeingReply({
      message: 'Je me sens bien ce matin.',
      apiKey: 'test-key'
    });
    const body = JSON.parse(requestOptions.body);

    assert.equal(body.store, false);
    assert.match(body.instructions, /sans diagnostic/);
    assert.match(body.instructions, /ne liste pas de causes possibles, même sous forme d’hypothèses/);
    assert.match(body.instructions, /Ne transforme pas les émotions ordinaires en diagnostic/);
    assert.match(body.instructions, /présente-la comme une possibilité facultative/);
    assert.match(body.instructions, /ne promets pas qu’elle guérira, apaisera ou aidera/);
    assert.match(body.instructions, /en deux phrases au maximum et moins de 40 mots/);
    assert.match(body.instructions, /Ne suppose pas la localisation et ne cite aucun numéro de téléphone/);
    assert.match(body.instructions, /ne promets jamais de suivi ni de disponibilité future/);
    assert.doesNotMatch(body.instructions, /\b(?:112|18)\b/);
    assert.match(body.instructions, /Ne suppose pas la localisation/);
    assert.match(body.instructions, /secours locaux/);
    assert.deepEqual(body.input, [{ role: 'user', content: 'Je me sens bien ce matin.' }]);
    assert.equal(reply, 'Merci de me l’avoir dit.');
  } finally {
    global.fetch = originalFetch;
  }
});

test('returns a structured safety signal and fixed emergency message', async () => {
  const originalFetch = global.fetch;
  let requestOptions;
  global.fetch = async (url, options) => {
    requestOptions = options;
    return new Response(JSON.stringify({
      output_text: JSON.stringify({
        safetyConcern: true
      })
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };

  try {
    const assessment = await generateWellbeingAssessment({
      message: 'Je suis en danger et j’ai besoin d’aide.',
      apiKey: 'test-key'
    });
    const body = JSON.parse(requestOptions.body);

    assert.equal(body.store, false);
    assert.equal(body.text.format.name, 'wellbeing_checkin_assessment');
    assert.deepEqual(body.text.format.schema.required, ['safetyConcern']);
    assert.deepEqual(body.text.format.schema.properties, { safetyConcern: { type: 'boolean' } });
    assert.match(body.instructions, /Tu analyses uniquement le texte d’un check-in/);
    assert.match(body.instructions, /Ne réponds pas à la personne/);
    assert.match(body.instructions, /une intention de se faire du mal ou de se suicider/);
    assert.deepEqual(body.input, [{
      role: 'user',
      content: 'Je suis en danger et j’ai besoin d’aide.'
    }]);
    assert.deepEqual(assessment, {
      reply: 'Si vous-même ou une autre personne est en danger immédiat, contactez les secours locaux ou demandez à une personne proche de le faire. L’application ne passe pas d’appel automatiquement.',
      safetyConcern: true
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test('wellbeing assessment uses the requested language without assuming a location', async () => {
  const originalFetch = global.fetch;
  let payload;
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({
      output_text: JSON.stringify({ safetyConcern: true })
    }), { status: 200 });
  };
  try {
    const assessment = await generateWellbeingAssessment({ message: 'I need help.', apiKey: 'test-key', language: 'en' });
    assert.match(payload.instructions, /Analyze the check-in text only/);
    assert.match(payload.instructions, /Do not respond to the person/);
    assert.match(payload.instructions, /Return only the requested JSON object with safetyConcern/);
    assert.match(payload.instructions, /intent to self-harm or die by suicide/);
    assert.deepEqual(assessment, {
      reply: 'If you or someone else is in immediate danger, contact local emergency services or ask someone nearby to do so. The app will not place a call automatically.',
      safetyConcern: true
    });
    assert.deepEqual(payload.input, [{ role: 'user', content: 'I need help.' }]);
    await assert.rejects(generateWellbeingAssessment({ message: 'Hello', apiKey: 'test-key', language: 'xx' }), TypeError);
  } finally {
    global.fetch = originalFetch;
  }
});

test('rejects malformed structured wellbeing safety assessments', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(JSON.stringify({
    output_text: JSON.stringify({ safetyConcern: 'maybe' })
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });

  try {
    await assert.rejects(
      generateWellbeingAssessment({
        message: 'Je vais bien.',
        apiKey: 'test-key'
      }),
      error => error.status === 502
    );
    global.fetch = async () => new Response(JSON.stringify({
      output_text: JSON.stringify({ safetyConcern: false, reply: 'generated and ignored' })
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
    await assert.rejects(
      generateWellbeingAssessment({ message: 'Je vais bien.', apiKey: 'test-key' }),
      error => error.status === 502
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('personal Lia searches only when requested and returns safe, unique source links', async () => {
  const originalFetch = global.fetch;
  let payload;
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({
      output_text: 'Les informations actuelles sont disponibles dans les sources.',
      output: [{
        content: [{
          annotations: [
            { type: 'url_citation', url: 'https://example.test/a', title: ' Source A ' },
            { type: 'url_citation', url: 'https://example.test/a', title: 'Source A duplicate' },
            { type: 'url_citation', url: 'http://example.test/insecure', title: 'Insecure' },
            { type: 'url_citation', url: 'https://user:pass@example.test/private', title: 'Credential URL' },
            { type: 'url_citation', url: 'javascript:alert(1)', title: 'Script URL' },
            { type: 'url_citation', url: 'https://example.test/no-title', title: '  ' },
            ...['b', 'c', 'd', 'e', 'f'].map(key => ({
              type: 'url_citation',
              url: `https://example.test/${key}`,
              title: `Source ${key.toUpperCase()}`
            }))
          ]
        }]
      }]
    }), { status: 200 });
  };
  try {
    const result = await generatePersonalReply({
      role: 'senior',
      name: 'Private Name',
      messages: [{ role: 'user', content: 'Quel est le dernier résultat public ?' }],
      apiKey: 'test-key',
      customInstructions: 'Private saved preference',
      webSearch: true
    });

    assert.equal(payload.store, false);
    assert.deepEqual(payload.tools, [{ type: 'web_search', search_context_size: 'low' }]);
    assert.deepEqual(payload.input, [{
      role: 'user',
      content: 'Quel est le dernier résultat public ?'
    }]);
    assert.doesNotMatch(payload.instructions, /Private Name|Private saved preference/);
    assert.match(payload.instructions, /Fonde les requêtes uniquement sur la demande actuelle/);
    assert.match(payload.instructions, /Privilégie d’abord les sources officielles ou primaires/);
    assert.match(payload.instructions, /signale les divergences importantes/);
    assert.deepEqual(result, {
      reply: 'Les informations actuelles sont disponibles dans les sources.',
      sources: [
        { title: 'Source A', url: 'https://example.test/a' },
        { title: 'example.test', url: 'https://example.test/no-title' },
        { title: 'Source B', url: 'https://example.test/b' },
        { title: 'Source C', url: 'https://example.test/c' },
        { title: 'Source D', url: 'https://example.test/d' }
      ]
    });
  } finally {
    global.fetch = originalFetch;
  }
});
