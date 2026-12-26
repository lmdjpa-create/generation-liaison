const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');
const catalog = require('../discovery-catalog');
const recipeDetails = require('../recipe-details');
const recipeGuide = require('../recipe-guide');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
function extract(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return source.slice(first, last);
}

function setup() {
  const nodes = new Map();
  function node(id = '') {
    return {
      id, children: [], textContent: '', innerHTML: '', value: '', hidden: false,
      maxLength: 2000, listeners: {}, attributes: {},
      replaceChildren(...items) { this.children = items; },
      append(...items) { this.children.push(...items); },
      addEventListener(event, callback) { this.listeners[event] = callback; },
      setAttribute(name, value) { this.attributes[name] = value; },
      querySelector(selector) {
        const attribute = selector.slice(1, -1);
        return this.children.find(child => Object.hasOwn(child.attributes, attribute)) || null;
      },
      focus() { this.focused = true; }
    };
  }
  const document = {
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, node(id)); return nodes.get(id); },
    createElement() { return node(); }
  };
  const calls = [];
  const context = {
    document, connectedUser: { id: 'one', role: 'senior' }, activeSeniorProfileId: '',
    window: { GenerationLiaisonDiscoveryCatalog: catalog, generationLiaisonTranslate: value => value },
    favorisDecouvertes: new Set(), favorisDecouvertesEtat: 'ready',
    favorisDecouvertesRevision: 0, favoriEnCours: false, erreurFavori: '',
    centresInteretEffectifs: () => ['musique', 'jeux'],
    themesDuTexte: () => ({ photos: [] }),
    selectionRecettesDecouverte: () => [['Soupe', 'Préparation']],
    dateCheckinBienEtre: () => '2026-03-28',
    photosNatureDecouverte: [['printemps', 'Des fleurs au printemps'], ['ete', 'Un paysage d’été']],
    photosAnimauxDecouverte: [['chat', 'Un chat']],
    photosAutresDecouverte: catalog.photosAutres,
    musiquesDecouverte: [
      ['Valse de Chopin', 'https://commons.wikimedia.org/wiki/File:Chopin.oga'],
      ['Nicaragua, au piano', 'https://commons.wikimedia.org/wiki/File:Nicaragua.opus']
    ],
    ouvrirNotifications() { calls.push('messages'); },
    ouvrirMessageDepuisBoite(role, message) { calls.push([role, message.senderName]); },
    ouvrirAgenda() { calls.push('agenda'); },
    ouvrirJeuxSenior() { calls.push('games'); },
    sauvegarderBrouillonMessage(role) { calls.push(['save', role]); },
    mettreAJourCompteurMessage() {},
    console
  };
  vm.runInNewContext(extract('    const etatAccueilPersonnalise =', '    function ouvrirRaccourciAidant'), context);
  vm.runInNewContext(extract('    let decouverteAPartager =', '    function afficherAvatarProfil()'), context);
  return { context, document, calls };
}

test('welcome prioritizes unread messages, then appointments, and does not retain another account', () => {
  const { context, document, calls } = setup();
  const panel = document.getElementById('senior-welcome-action');
  context.mettreAJourAccueilPersonnalise('senior', { hasVisit: true });
  assert.equal(panel.children[1].textContent, 'Voir mon rendez-vous');
  context.mettreAJourAccueilPersonnalise('senior', { message: { senderName: 'Marie' } });
  assert.equal(panel.children[1].textContent, 'Lire le message de Marie');
  panel.children[1].listeners.click();
  assert.deepEqual(calls, [['senior', 'Marie']]);
  context.connectedUser = { id: 'two', role: 'senior' };
  context.mettreAJourAccueilPersonnalise('senior', { message: null });
  assert.match(panel.children[0].textContent, /Bienvenue/);
});

test('guardians do not see the discovery welcome but still see messages and appointments', () => {
  const { context, document } = setup();
  context.connectedUser = { id: 'guardian', role: 'aidant', isLegalGuardian: true };
  const panel = document.getElementById('aidant-welcome-action');
  context.mettreAJourAccueilPersonnalise('aidant', { hasVisit: false, message: null });
  assert.equal(panel.children.length, 0);
  context.mettreAJourAccueilPersonnalise('aidant', { hasVisit: true });
  assert.equal(panel.children[1].textContent, 'Voir mon rendez-vous');
  context.mettreAJourAccueilPersonnalise('aidant', { message: { id: 'one', senderName: 'Marie' } });
  assert.equal(panel.children[1].textContent, 'Lire le message de Marie');
  context.connectedUser = { id: 'caregiver', role: 'aidant', isLegalGuardian: false };
  context.mettreAJourAccueilPersonnalise('aidant', { hasVisit: false, message: null });
  assert.match(panel.children[0].textContent, /Bienvenue/);
});

test('favorite activities come first and sharing requires choosing a contact and an explicit action', () => {
  const { context, document, calls } = setup();
  context.afficherChoixDecouvertes();
  const choices = document.getElementById('senior-discovery-choices').innerHTML;
  assert.ok(choices.indexOf('musique') < choices.indexOf('recette'));
  assert.ok(choices.indexOf('jeux') < choices.indexOf('recette'));
  document.getElementById('senior-recipe-title').textContent = 'Soupe';
  document.getElementById('senior-recipe-content').textContent = 'Préparation';
  context.choisirDecouverte('recette');
  const panel = document.getElementById('senior-discovery-result');
  panel.children.at(-1).listeners.click();
  assert.deepEqual(calls, ['messages']);
  const input = document.getElementById('message-text-senior');
  input.value = 'Mon brouillon';
  context.ajouterDecouverteAuMessage();
  assert.equal(input.value, 'Mon brouillon');
  assert.match(document.getElementById('message-status-senior').textContent, /Choisissez un correspondant/);
  document.getElementById('message-contact-senior').value = 'contact';
  context.ajouterDecouverteAuMessage();
  assert.equal(input.value, 'Mon brouillon\n\nUne recette à découvrir : Soupe\nPréparation\n\nQuel plat aimez-vous partager avec vos proches ?');
  assert.deepEqual(calls, ['messages', ['save', 'senior']]);
  assert.equal(document.getElementById('message-discovery-senior').hidden, true);
});

test('recipe discovery cycles through at least 50 distinct complete recipes', () => {
  const { context, document } = setup();
  context.selectionRecettesDecouverte = () => catalog.recettes;
  const recipes = catalog.all.recette;
  assert.ok(recipes.length >= 50);
  assert.equal(new Set(recipes.map(item => catalog.identifier('recette', item))).size, recipes.length);
  for (const [title, content] of recipes) {
    assert.ok(title);
    assert.match(content, /^Pour 2 personnes : .+\n.+/u);
  }
  context.choisirDecouverte('recette');
  const result = document.getElementById('senior-discovery-result');
  const seen = new Set();
  for (let index = 0; index < recipes.length; index++) {
    seen.add(result.children[0].textContent);
    const next = result.children.find(child => child.textContent === 'Non, passer à la suite');
    assert.ok(next);
    next.listeners.click();
  }
  assert.equal(seen.size, recipes.length);
  assert.equal(seen.has(result.children[0].textContent), true);
});

test('discovery buttons close on a second click for every supported account profile', () => {
  for (const user of [
    { id: 'senior', role: 'senior' },
    { id: 'caregiver', role: 'aidant', seniorId: 'person' },
    { id: 'unlinked', role: 'aidant' },
    { id: 'guardian', role: 'aidant', isLegalGuardian: true }
  ]) {
    const { context, document } = setup();
    context.connectedUser = user;
    const panel = document.getElementById(`${user.role}-discovery-result`);
    const draft = document.getElementById(`message-text-${user.role}`);
    draft.value = 'Brouillon conservé';
    for (const type of ['recette', 'photo', 'musique']) {
      context.choisirDecouverte(type);
      assert.ok(panel.children.length > 0);
      panel.children.find(child => child.textContent === 'Non, passer à la suite').listeners.click();
      assert.ok(panel.children.length > 0);
      context.choisirDecouverte(type);
      assert.equal(panel.children.length, 0);
      assert.equal(document.getElementById(`message-discovery-${user.role}`).hidden, true);
      context.choisirDecouverte(type);
      assert.ok(panel.children.length > 0);
      context.choisirDecouverte(type);
      document.getElementById(`message-contact-${user.role}`).value = 'contact';
      context.ajouterDecouverteAuMessage();
      assert.equal(draft.value, 'Brouillon conservé');
    }
    context.choisirDecouverte('photo');
    context.choisirDecouverte('musique');
    assert.ok(panel.children.some(child => child.href));
  }
});

test('discovery images reserve space while loading', { skip: !browserPath, timeout: 30000 }, async () => {
  const choose = extract('    function choisirDecouverte(', '    function actualiserLangueDecouverte()');
  const styles = [
    source.match(/\.recipe-illustration\s*\{[^}]+\}/)[0],
    source.match(/\.daily-photo\s*\{[^}]+\}/)[0],
    source.match(/\.discovery-result \.daily-photo\s*\{[^}]+\}/)[0]
  ].join('\n');
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style>
    <script src="/discovery-catalog.js"></script></head><body>
    <div id="senior-discovery-result" class="discovery-result"></div><button id="message-discovery-senior" hidden></button>
    <script>
      const connectedUser = { id: 'test', role: 'senior' };
      const favorisDecouvertes = new Set();
      const { photosNature: photosNatureDecouverte, photosAnimaux: photosAnimauxDecouverte,
        photosAutres: photosAutresDecouverte } = window.GenerationLiaisonDiscoveryCatalog;
      let decouverteAffichee, decouverteAPartager;
      window.generationLiaisonTranslate = text => text;
      function centresInteretEffectifs() { return []; }
      function themesDuTexte() { return { photos: [] }; }
      function selectionRecettesDecouverte() { return window.GenerationLiaisonDiscoveryCatalog.recettes; }
      function dateCheckinBienEtre() { return window.testDate; }
      function cleFavoriDecouverte(type, id) { return type + ':' + id; }
      function actualiserBoutonFavori() {}
      ${choose}
    </script></body></html>`;
  let imageResponse;
  let markImageRequested;
  let imageFile;
  const server = http.createServer((request, response) => {
    if (request.url === '/discovery-catalog.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      response.end(fs.readFileSync(path.join(__dirname, '..', 'discovery-catalog.js')));
    } else if (request.url.startsWith('/recipe-images/') || request.url.startsWith('/riddle-images/')) {
      imageResponse = response;
      imageFile = path.join(__dirname, '..', request.url.startsWith('/recipe-images/') ? 'recipe-images' : 'riddle-images', path.basename(request.url));
      markImageRequested();
    } else {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(html);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}/`,
      "document.readyState === 'complete' && !!window.GenerationLiaisonDiscoveryCatalog");
    await page.viewport(375, 750);
    for (const [type, selector, date] of [
      ['recette', '.recipe-illustration', '2026-03-28'],
      ['photo', '.daily-photo', '2026-03-28'],
      ['photo', '.daily-photo', '2026-03-29']
    ]) {
      const imageRequested = new Promise(resolve => { markImageRequested = resolve; });
      await page.evaluate(`window.testDate = '${date}'; choisirDecouverte('${type}', 0)`);
      await page.wait(`document.querySelector('${selector}') && !document.querySelector('${selector}').complete`);
      let timer;
      try {
        await Promise.race([imageRequested, new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Discovery image request timed out.')), 10000);
        })]);
      } finally {
        clearTimeout(timer);
      }
      const positions = `(() => {
        const image = document.querySelector('${selector}');
        const next = [...document.querySelectorAll('#senior-discovery-result button')]
          .find(button => button.textContent === 'Non, passer à la suite');
        return { height: image.getBoundingClientRect().height, buttonTop: next.getBoundingClientRect().top };
      })()`;
      const before = await page.evaluate(positions);
      assert.ok(before.height > 0, `${type} ${date}`);
      imageResponse.writeHead(200, { 'Content-Type': 'image/jpeg' });
      imageResponse.end(fs.readFileSync(imageFile));
      await page.wait(`document.querySelector('${selector}').naturalWidth > 0`);
      const after = await page.evaluate(positions);
      assert.ok(Math.abs(after.height - before.height) < 1, `${type} ${date}`);
      assert.ok(Math.abs(after.buttonTop - before.buttonTop) < 1, `${type} ${date}`);
    }
  } finally {
    if (imageResponse && !imageResponse.writableEnded) imageResponse.end();
    if (browser) await browser.close();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('recipe search matches names and ingredients without accents and opens the selected recipe', () => {
  const { context, document } = setup();
  const input = document.getElementById('senior-recipe-query');
  const list = document.getElementById('senior-recipe-results');
  const count = document.getElementById('senior-recipe-count');
  context.afficherCatalogueRecettes('senior');
  assert.equal(list.children.length, catalog.all.recette.length);
  assert.equal(count.textContent, '50 recettes trouvées.');

  input.value = 'EPINARDS';
  context.afficherCatalogueRecettes('senior');
  assert.equal(list.children.length, 1);
  assert.equal(count.textContent, '1 recette trouvée.');
  list.children[0].children[0].listeners.click();
  assert.equal(document.getElementById('senior-discovery-result').children[0].textContent, 'Omelette aux épinards');
  assert.equal(document.getElementById('senior-recipe-search').open, false);

  input.value = 'ingredient absent';
  context.afficherCatalogueRecettes('senior');
  assert.equal(list.children.length, 0);
  assert.equal(count.textContent, 'Aucune recette trouvée.');

  input.value = 'ciboulette';
  context.afficherCatalogueRecettes('senior');
  assert.equal(list.children[0].children[0].textContent, 'Pommes de terre au fromage blanc');

  context.window.GenerationLiaisonRecipeGuide = recipeGuide;
  input.value = 'paprika';
  context.afficherCatalogueRecettes('senior');
  assert.ok(list.children.some(entry => entry.children[0].textContent === 'Omelette aux courgettes'));
});

test('recipe search follows the selected language and rejects a different role', () => {
  const { context, document } = setup();
  const input = document.getElementById('senior-recipe-query');
  const list = document.getElementById('senior-recipe-results');
  context.window.generationLiaisonTranslate = text => text === 'Omelette aux épinards' ? 'Spinach omelette' : text;
  input.value = 'spinach';
  context.afficherCatalogueRecettes('senior');
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].children[0].textContent, 'Spinach omelette');
  context.connectedUser = { id: 'two', role: 'aidant' };
  list.children[0].children[0].listeners.click();
  assert.equal(document.getElementById('aidant-discovery-result').children.length, 0);
  context.afficherCatalogueRecettes('senior');
  assert.equal(list.children.length, 1);
});

test('each recipe has detailed French steps and its own illustration', () => {
  const recipes = catalog.all.recette;
  assert.deepEqual(Object.keys(recipeDetails).sort(), recipes.map(item => item[0]).sort());
  assert.deepEqual(Object.keys(recipeGuide.recipes).sort(), recipes.map(item => item[0]).sort());
  assert.equal(new Set(recipes.map(catalog.recipeIllustration)).size, recipes.length);
  for (const recipe of recipes) {
    assert.ok(recipeDetails[recipe[0]].length >= 3);
    assert.ok(recipeDetails[recipe[0]].every(step => step.trim()));
    const guide = recipeGuide.recipes[recipe[0]];
    assert.ok(guide.ingredients.length >= 2 && guide.ingredients.every(ingredient => ingredient.trim()));
    assert.ok(guide.preparation && guide.cuisson && guide.ustensiles && guide.conseil);
    const formatted = recipeGuide.format(recipe, recipeDetails[recipe[0]]);
    assert.match(formatted, /^Pour 2 personnes\n\nPréparation :/);
    assert.match(formatted, /\n\nUstensiles :/);
    assert.match(formatted, /\n\nIngrédients :\n- /);
    assert.match(formatted, /\n\nÉtapes :\n1\. /);
    assert.match(formatted, /\n\nConseil :/);
    const image = catalog.recipeIllustration(recipe);
    assert.ok(fs.existsSync(path.join(__dirname, '..', image.slice(1))));
  }
  assert.equal(catalog.recipeIllustration(recipes.find(item => item[0] === 'Velouté de courgettes')), '/recipe-images/veloute-de-courgettes.jpg');
  assert.equal(catalog.recipeIllustration(recipes.find(item => item[0] === 'Compote pomme-poire')), '/recipe-images/compote-pomme-poire.jpg');
});

test('an incomplete recipe guide is reported instead of displaying invented details', () => {
  assert.throws(() => recipeGuide.format(['Recette inconnue'], ['Préparer.']), /Fiche de recette incomplète/);
});

test('recipe actions are presented as separate numbered steps', () => {
  const recipe = catalog.all.recette.find(item => item[0] === 'Omelette aux courgettes');
  const steps = recipeGuide.separateSteps(recipeDetails[recipe[0]]);
  assert.ok(steps.length > recipeDetails[recipe[0]].length);
  assert.match(recipeGuide.format(recipe, recipeDetails[recipe[0]]), /\n4\. /);
});

test('seasonings include optional spices and measured salt and pepper only for savory recipes', () => {
  const desserts = new Set(catalog.desserts.map(item => item[0]));
  for (const recipe of catalog.all.recette) {
    const guide = recipeGuide.recipes[recipe[0]];
    const directions = recipeGuide.seasoning(recipe).join(' ');
    if (guide.epice) {
      assert.match(guide.epice[0], /facultatif/);
      assert.ok(guide.ingredients.includes(guide.epice[0]));
      assert.ok(directions.includes(guide.epice[1]));
    } else {
      assert.match(guide.ingredients.join(' '), /cannelle/);
      assert.match(recipeDetails[recipe[0]].join(' '), /cannelle/);
    }
    if (desserts.has(recipe[0])) {
      assert.equal(guide.selPoivre, false);
      assert.doesNotMatch(guide.ingredients.join(' '), /sel et 1 de poivre/);
    } else {
      assert.equal(guide.selPoivre, true);
      assert.match(guide.ingredients.join(' '), /pincée de sel et 1 de poivre/);
      assert.match(directions, /recommandations de santé/);
    }
  }
});

test('French discovery displays detailed steps while English retains its translated summary', () => {
  const { context, document } = setup();
  const recipe = catalog.all.recette.find(item => item[0] === 'Compote pomme-poire');
  context.selectionRecettesDecouverte = () => [recipe];
  context.window.GenerationLiaisonRecipeDetails = recipeDetails;
  context.window.GenerationLiaisonRecipeGuide = recipeGuide;
  context.window.generationLiaisonLocale = () => 'fr-FR';
  context.choisirDecouverte('recette');
  let panel = document.getElementById('senior-discovery-result');
  assert.match(panel.children.find(child => child.className === 'daily-recipe-content').textContent, /Étapes :\n1\./);
  assert.match(panel.children.find(child => child.className === 'daily-recipe-content').textContent, /Ingrédients :\n- 2 pommes\n- 1 poire/);
  assert.equal(panel.children.find(child => child.className === 'recipe-illustration').src, '/recipe-images/compote-pomme-poire.jpg');
  context.window.generationLiaisonLocale = () => 'en-US';
  context.window.generationLiaisonTranslate = text => text === recipe[1] ? 'Translated summary' : text;
  context.actualiserLangueDecouverte();
  panel = document.getElementById('senior-discovery-result');
  assert.equal(panel.children.find(child => child.className === 'daily-recipe-content').textContent, 'Translated summary');
});

test('a shared discovery never replaces a draft that is too long', () => {
  const { context, document } = setup();
  document.getElementById('senior-recipe-title').textContent = 'Soupe';
  document.getElementById('senior-recipe-content').textContent = 'Préparation';
  context.choisirDecouverte('recette');
  document.getElementById('senior-discovery-result').children.at(-1).listeners.click();
  document.getElementById('message-contact-senior').value = 'contact';
  const input = document.getElementById('message-text-senior');
  input.value = 'Texte';
  input.maxLength = 6;
  context.ajouterDecouverteAuMessage();
  assert.equal(input.value, 'Texte');
  assert.match(document.getElementById('message-status-senior').textContent, /trop long/);
});

test('family moments are absent while messaging and discoveries remain available', () => {
  const help = fs.readFileSync(path.join(__dirname, '..', 'centre-aide.html'), 'utf8');
  assert.doesNotMatch(source, /family-moments|family-question|Moments en famille/);
  assert.doesNotMatch(help, /help-family-moments|Moments en famille/);
  for (const role of ['senior', 'aidant']) {
    assert.match(source, new RegExp(`id="message-form-${role}"`));
    assert.match(source, new RegExp(`id="message-discovery-${role}"`));
  }
});

test('activities can be browsed and only the selected discovery is added to a draft', () => {
  const { context, document, calls } = setup();
  context.selectionRecettesDecouverte = () => [['Soupe', 'Préparation'], ['Salade', 'Autre préparation']];
  context.centresInteretEffectifs = () => ['nature'];
  const panel = document.getElementById('senior-discovery-result');
  for (const [type, nextLabel] of [
    ['recette', 'Non, passer à la suite'],
    ['photo', 'Non, passer à la suite'],
    ['musique', 'Non, passer à la suite']
  ]) {
    context.choisirDecouverte(type);
    const first = panel.children[0].textContent || panel.children[0].src;
    const next = panel.children.find(child => child.textContent === nextLabel);
    assert.ok(next, type);
    next.listeners.click();
    const selected = panel.children[0].textContent || panel.children[0].src;
    assert.notEqual(selected, first, type);
    assert.equal(panel.children.find(child => child.textContent === nextLabel).focused, true);
    assert.ok(panel.children.some(child => /souvenir|plat/.test(child.textContent)));
    if (type === 'musique') {
      const link = panel.children.find(child => child.href);
      assert.match(link.href, /^https:\/\/(?:commons\.wikimedia\.org|archive\.org)\//);
      assert.equal(link.target, '_blank');
      panel.children.at(-1).listeners.click();
      document.getElementById('message-contact-senior').value = 'contact';
      context.ajouterDecouverteAuMessage();
      assert.match(document.getElementById('message-text-senior').value, new RegExp(selected));
      assert.ok(document.getElementById('message-text-senior').value.includes(link.href));
    }
  }
  assert.deepEqual(calls, ['messages', ['save', 'senior']]);
});

test('changing language preserves the selected discovery and pending share', () => {
  const { context, document } = setup();
  context.choisirDecouverte('musique');
  const panel = document.getElementById('senior-discovery-result');
  panel.children.find(child => child.textContent === 'Non, passer à la suite').listeners.click();
  const selected = panel.children[0].textContent;
  panel.children.at(-1).listeners.click();
  const pending = document.getElementById('message-discovery-senior');
  assert.equal(pending.hidden, false);
  context.window.generationLiaisonTranslate = text => `EN: ${text}`;
  context.actualiserLangueDecouverte();
  assert.equal(panel.children[0].textContent, `EN: ${selected}`);
  assert.equal(pending.hidden, false);
  document.getElementById('message-contact-senior').value = 'contact';
  context.ajouterDecouverteAuMessage();
  assert.match(document.getElementById('message-text-senior').value, /EN: Une musique à découvrir/);
  assert.match(document.getElementById('message-text-senior').value, /EN: Quelle musique/);
});

test('heart saves and removes a favorite while no skips without changing interests', async () => {
  const { context, document } = setup();
  const requests = [];
  context.planningRequest = async (url, options) => { requests.push({ url, ...options }); return {}; };
  const panel = document.getElementById('senior-discovery-result');
  context.choisirDecouverte('photo');
  const first = panel.children[0].src;
  const heart = () => panel.querySelector('[data-discovery-like]');
  assert.equal(heart().attributes['aria-pressed'], 'false');
  await heart().listeners.click();
  assert.equal(heart().attributes['aria-pressed'], 'true');
  assert.equal(requests[0].body.favorite, true);
  panel.children.find(child => child.textContent === 'Non, passer à la suite').listeners.click();
  assert.notEqual(panel.children[0].src, first);
  assert.equal(requests.length, 1);
  assert.deepEqual(context.centresInteretEffectifs(), ['musique', 'jeux']);
  context.choisirDecouverte('photo', 0);
  assert.equal(panel.children[0].src, first);
  assert.equal(heart().attributes['aria-pressed'], 'true');
  await heart().listeners.click();
  assert.equal(heart().attributes['aria-pressed'], 'false');
  assert.equal(requests[1].body.favorite, false);
});

test('a failed favorite save does not claim success', async () => {
  const { context, document } = setup();
  context.planningRequest = async () => { throw new Error('offline'); };
  context.choisirDecouverte('photo');
  const panel = document.getElementById('senior-discovery-result');
  const heart = panel.querySelector('[data-discovery-like]');
  await heart.listeners.click();
  assert.equal(heart.attributes['aria-pressed'], 'false');
  assert.match(panel.querySelector('[data-discovery-favorite-status]').textContent, /Impossible/);
});

test('reminder preferences load, save and report errors without an automatic opt-in', async () => {
  const { context, document } = setup();
  const requests = [];
  context.planningRequest = async (url, options) => {
    requests.push([url, options]);
    return { frequency: options.method === 'PUT' ? options.body.frequency : 'off' };
  };
  vm.runInNewContext(extract('    let revisionRappelDecouverte =', '    function basculerFormulaire('), context);
  await context.chargerRappelDecouverte();
  const select = document.getElementById('discovery-reminder-frequency');
  assert.equal(select.value, 'off');
  select.value = 'weekly';
  await context.enregistrerRappelDecouverte();
  assert.equal(requests[1][1].body.frequency, 'weekly');
  assert.match(document.getElementById('discovery-reminder-status').textContent, /enregistré/);
  context.planningRequest = async () => { throw new Error('offline'); };
  await context.chargerRappelDecouverte();
  assert.equal(document.getElementById('discovery-reminder-save').disabled, true);
  assert.match(document.getElementById('discovery-reminder-status').textContent, /Impossible/);
});

test('a late reminder response cannot display the previous account preference', async () => {
  const { context, document } = setup();
  let release;
  context.planningRequest = () => new Promise(resolve => { release = resolve; });
  vm.runInNewContext(extract('    let revisionRappelDecouverte =', '    function basculerFormulaire('), context);
  const pending = context.chargerRappelDecouverte();
  context.connectedUser = { id: 'two', role: 'senior' };
  release({ frequency: 'weekly' });
  await pending;
  assert.notEqual(document.getElementById('discovery-reminder-frequency').value, 'weekly');
  assert.equal(document.getElementById('discovery-reminder-save').disabled, true);
});

test('switching languages updates reminder status without changing the saved choice', async () => {
  const { context, document } = setup();
  let release;
  context.planningRequest = async (url, options) => options.method === 'PUT'
    ? new Promise(resolve => { release = resolve; })
    : { frequency: 'off' };
  vm.runInNewContext(extract('    let revisionRappelDecouverte =', '    function basculerFormulaire('), context);
  await context.chargerRappelDecouverte();
  const select = document.getElementById('discovery-reminder-frequency');
  const status = document.getElementById('discovery-reminder-status');
  select.value = 'weekly';
  const saving = context.enregistrerRappelDecouverte();
  context.window.generationLiaisonTranslate = text => ({
    'Enregistrement…': 'Saving…',
    'Votre rappel est enregistré.': 'Your reminder is saved.'
  }[text] || text);
  context.actualiserLangueRappelDecouverte();
  assert.equal(status.textContent, 'Saving…');
  assert.equal(select.value, 'weekly');
  assert.equal(select.disabled, true);
  release({ frequency: 'weekly' });
  await saving;
  assert.equal(status.textContent, 'Your reminder is saved.');
  context.window.generationLiaisonTranslate = text => text;
  context.actualiserLangueRappelDecouverte();
  assert.equal(status.textContent, 'Votre rappel est enregistré.');
  assert.equal(select.value, 'weekly');
  assert.equal(select.disabled, false);
  context.console = { error() {} };
  context.planningRequest = async () => { throw new Error('offline'); };
  await context.chargerRappelDecouverte();
  context.window.generationLiaisonTranslate = text => ({
    'Impossible de charger le rappel. Réessayez.': 'Unable to load the reminder. Try again.'
  }[text] || text);
  context.actualiserLangueRappelDecouverte();
  assert.equal(status.textContent, 'Unable to load the reminder. Try again.');
  assert.equal(select.disabled, true);
});
