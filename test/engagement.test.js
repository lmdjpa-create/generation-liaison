const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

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
      maxLength: 2000, listeners: {},
      replaceChildren(...items) { this.children = items; },
      append(...items) { this.children.push(...items); },
      addEventListener(event, callback) { this.listeners[event] = callback; },
      querySelector() { return null; },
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
    window: { generationLiaisonTranslate: value => value },
    centresInteretEffectifs: () => ['musique', 'jeux'],
    themesDuTexte: () => ({ photos: [] }),
    selectionRecettesDecouverte: () => [['Soupe', 'Préparation']],
    dateCheckinBienEtre: () => '2026-03-28',
    photosNatureDecouverte: [['printemps', 'Des fleurs au printemps'], ['ete', 'Un paysage d’été']],
    photosAnimauxDecouverte: [['chat', 'Un chat']],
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

test('activities can be browsed and only the selected discovery is added to a draft', () => {
  const { context, document, calls } = setup();
  context.selectionRecettesDecouverte = () => [['Soupe', 'Préparation'], ['Salade', 'Autre préparation']];
  context.centresInteretEffectifs = () => ['nature'];
  const panel = document.getElementById('senior-discovery-result');
  for (const [type, nextLabel] of [
    ['recette', 'Voir une autre recette'],
    ['photo', 'Voir une autre photo'],
    ['musique', 'Découvrir une autre musique']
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
      assert.match(link.href, /^https:\/\/commons\.wikimedia\.org\//);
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
  panel.children.find(child => child.textContent === 'Découvrir une autre musique').listeners.click();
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
