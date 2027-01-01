const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');

test('meal responses play different short melodies without blocking their journal entries', async () => {
  const card = extract('        <section class="form-card meal-delivery-card"', '        <div class="senior-simple-only"');
  assert.match(card, /onclick="repondreLivraisonRepas\(true\)"/);
  assert.match(card, /onclick="repondreLivraisonRepas\(false\)"/);
  assert.doesNotMatch(card, /Votre réponse est enregistrée dans le carnet|Le livreur et vos proches ne reçoivent pas d’alerte automatique/);
  const sounds = [];
  const entries = [];
  const warnings = [];
  class AudioContext {
    constructor() { this.currentTime = 0; this.destination = {}; }
    resume() { return Promise.resolve(); }
    createOscillator() {
      const sound = { notes: [], times: [], stops: [], frequency: { setValueAtTime: (note, time) => { sound.notes.push(note); sound.times.push(time); } },
        connect() {}, disconnect() {}, start() {}, stop: time => sound.stops.push(time) };
      sounds.push(sound);
      return sound;
    }
    createGain() {
      return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} };
    }
  }
  const context = {
    window: { AudioContext },
    console: { warn: (...args) => warnings.push(args) },
    actionSenior: (...args) => entries.push(args)
  };
  vm.runInNewContext(extract('    let mealAudioContext;', '    const recentSeniorActions = new Map();'), context);
  context.repondreLivraisonRepas(true);
  await new Promise(resolve => setImmediate(resolve));
  context.repondreLivraisonRepas(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(entries, [['Repas livré avec succès', 'meal_delivery'], ['Alerte : Repas non reçu', 'meal_delivery']]);
  assert.equal(sounds.length, 2);
  assert.notDeepEqual(sounds[0].notes, sounds[1].notes);
  assert.deepEqual(sounds.map(sound => sound.stops[0]), [1, 1]);
  assert.deepEqual(sounds.map(sound => sound.notes.length), [5, 5]);
  assert.ok(sounds[0].notes.every((note, index, notes) => index === 0 || note > notes[index - 1]));
  assert.ok(sounds[0].times[1] < sounds[1].times[1]);
  assert.deepEqual(sounds[1].times, [0, 0.2, 0.4, 0.6, 0.8]);
  assert.equal(sounds[0].stops.length, 2);
  assert.equal(warnings.length, 0);

  context.window.AudioContext = class { constructor() { throw new Error('Audio bloqué'); } };
  const unavailable = { ...context, actionSenior: (...args) => entries.push(args) };
  vm.runInNewContext(extract('    let mealAudioContext;', '    const recentSeniorActions = new Map();'), unavailable);
  unavailable.repondreLivraisonRepas(true);
  assert.equal(entries.length, 3);
  assert.equal(warnings.length, 1);
});

test('meal melodies produce distinct audible-level notes in the browser', { skip: !browserPath }, async () => {
  const music = extract('    let mealAudioContext;', '    const recentSeniorActions = new Map();');
  const browser = await launchBrowser();
  try {
    const markup = `<!doctype html><button id="yes" onclick="repondreLivraisonRepas(true)">Oui</button><button id="no" onclick="repondreLivraisonRepas(false)">Non</button>
      <script>
        window.AudioContext = class extends OfflineAudioContext {
          constructor() { super(1, 48000, 48000); window.lastAudio = this; }
          resume() { return Promise.resolve(); }
        };
        function actionSenior() {}
        ${music}
      </script>`;
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(markup)}`, "document.readyState === 'complete'");
    const melodies = [];
    for (const [selector, offsets] of [['#yes', [0, 0.14, 0.28, 0.42, 0.64]], ['#no', [0, 0.2, 0.4, 0.6, 0.8]]]) {
      await page.click(selector);
      melodies.push(await page.evaluate(`(async () => {
        const samples = (await window.lastAudio.startRendering()).getChannelData(0);
        return ${JSON.stringify(offsets)}.map(offset => {
          const begin = Math.floor((offset + 0.04) * 48000);
          const end = Math.floor((offset + 0.07) * 48000);
          let sum = 0, crossings = 0;
          for (let i = begin; i < end; i++) {
            sum += samples[i] * samples[i];
            if (i > begin && samples[i - 1] <= 0 && samples[i] > 0) crossings++;
          }
          return { rms: Math.sqrt(sum / (end - begin)), crossings };
        });
      })()`));
    }
    assert.ok(melodies.flat().every(note => note.rms > 0.06), JSON.stringify(melodies));
    assert.notDeepEqual(melodies[0].map(note => note.crossings), melodies[1].map(note => note.crossings));
  } finally {
    await browser.close();
  }
});

test('senior communication shortcuts are paired above discovery and keep their actions', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const actions = extract('        <div id="senior-communication-actions"', '        <section class="form-card" id="senior-discovery-card"');
  const date = source.match(/<div[^>]*id="date-senior"[^>]*>[\s\S]*?<\/div>/);
  assert.ok(date);
  const browser = await launchBrowser();
  try {
    const markup = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body><main id="main-app-senior" class="screen-container active">${date[0]}<section id="senior-today-card"><h2>Mes informations du jour</h2></section><section id="senior-next-visit"><h2 id="senior-next-visit-title">Prochaine visite</h2></section><section class="meal-delivery-card"><h2>Livraison de repas</h2><p class="meal-delivery-question">Avez-vous reçu votre repas ?</p><div class="action-tiles"><button>Oui</button><button>Non</button></div></section><section id="wellbeing-checkin-panel"><div class="wellbeing-mood-bar"><h2 id="wellbeing-mood-title">Vérification de bien-être</h2><div class="wellbeing-mood-choices"><button>Bien</button><button>Moyen</button></div></div></section>${actions}<section id="senior-discovery-card"><h2 id="senior-discovery-choice-title">Une idée pour vous</h2><div class="discovery-choices"><button>Recette</button><button>Photo</button></div></section></main><script>window.ouvrirVisioSenior = () => window.action = 'video'; window.switchScreen = screen => window.action = screen;</script></body></html>`;
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(markup)}`, "document.readyState === 'complete'");
    assert.equal(await page.evaluate(`(() => {
      const style = getComputedStyle(document.getElementById('date-senior'));
      return parseFloat(style.fontSize) >= 24 && Number(style.fontWeight) >= 700;
    })()`), true);
    for (const withPhoto of [false, true]) {
      await page.evaluate(`document.getElementById('senior-today-card').classList.toggle('has-daily-photo', ${withPhoto})`);
      assert.equal(await page.evaluate(`['#senior-today-card > h2', '#senior-next-visit-title', '#wellbeing-mood-title', '#senior-discovery-choice-title'].every(selector => {
        const heading = document.querySelector(selector);
        const box = heading.getBoundingClientRect();
        const parent = heading.parentElement.getBoundingClientRect();
        return getComputedStyle(heading).textAlign === 'center' &&
          Math.abs((box.left + box.right) / 2 - (parent.left + parent.right) / 2) < 1;
      })`), true, `centred headings, photo: ${withPhoto}`);
    }
    assert.equal(await page.evaluate(`(() => {
      const headings = ['#senior-today-card > h2', '#senior-next-visit-title', '.meal-delivery-card > h2', '#wellbeing-mood-title', '#senior-discovery-choice-title'];
      return headings.every(selector => {
        const style = getComputedStyle(document.querySelector(selector));
        return style.marginTop === '0px' && style.marginBottom === '12px';
      }) && ['.meal-delivery-card .action-tiles', '.wellbeing-mood-choices', '.discovery-choices'].every(selector =>
        getComputedStyle(document.querySelector(selector)).gap === '12px') &&
        getComputedStyle(document.querySelector('.meal-delivery-card .action-tiles')).marginBottom === '0px';
    })()`), true);
    for (const mode of ['senior-mode', 'senior-mode senior-large']) {
      await page.evaluate(`document.body.className = ${JSON.stringify(mode)}`);
      for (const width of [320, 1024]) {
        await page.viewport(width, 800);
        for (const zoom of mode.includes('senior-large') ? [1] : [1, 2]) {
          await page.evaluate(`document.body.style.zoom = ${zoom}`);
          assert.equal(await page.evaluate(`(() => {
            const group = document.getElementById('senior-communication-actions');
            const buttons = Array.from(group.querySelectorAll('button'));
            const [video, contacts] = buttons.map(button => button.getBoundingClientRect());
            return group.nextElementSibling.id === 'senior-discovery-card' &&
              buttons.length === 2 && Math.abs(video.width - contacts.width) < 1 &&
              Math.abs(video.top - contacts.top) < 1 && contacts.left >= video.right &&
              video.width >= 44 && video.height >= 44 && contacts.height >= 44 &&
              contacts.right <= innerWidth && group.scrollWidth <= group.clientWidth &&
              buttons.every(button => button.scrollWidth <= button.clientWidth);
          })()`), true, `${mode}, ${width}px, zoom ${zoom}`);
        }
      }
    }
    await page.evaluate("document.body.className = 'senior-mode'; document.body.style.zoom = '1'");
    await page.click('#senior-communication-actions button:first-child');
    assert.equal(await page.evaluate('window.action'), 'video');
    await page.click('#senior-communication-actions button:last-child');
    assert.equal(await page.evaluate('window.action'), 'contacts');
    await page.evaluate("document.body.className = 'senior-mode senior-simple'");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('senior-communication-actions')).display"), 'none');
  } finally {
    await browser.close();
  }
});

test('professional account keeps agenda, tasks, QR arrival and messages in direct shortcuts', () => {
  const professional = source.slice(source.indexOf('<div id="screen-pro"'), source.indexOf('<div id="screen-settings"'));
  const shortcuts = professional.match(/<div id="pro-shortcuts"[\s\S]*?<\/div>/);
  assert.ok(shortcuts);
  assert.match(shortcuts[0], /onclick="ouvrirAgenda\(\)"/);
  assert.match(shortcuts[0], /getElementById\('pro-intervention-tasks-details'\)/);
  assert.match(shortcuts[0], /getElementById\('pro-home-visit-qr-details'\)/);
  assert.match(shortcuts[0], /id="pro-notifications-tile"[^>]*onclick="ouvrirNotifications\(\)"/);
});

test('senior simple actions include a no-call shortcut to the emergency section', () => {
  assert.match(source, /onclick="ouvrirSectionSecoursSenior\(\)"[^>]*>[\s\S]*?<span>Secours<\/span>/);
  assert.match(source, /id="emergency-call-heading" tabindex="-1"/);
  assert.match(source, /function ouvrirSectionSecoursSenior\(\)[\s\S]*emergency-call-heading[\s\S]*emergency-call-card/);
});

test('funeral wishes are a closed disclosure inside the senior establishment journal', () => {
  const more = source.slice(source.indexOf('<div id="screen-more"'), source.indexOf('<div id="screen-senior-pro"'));
  const details = [];
  let matches = 0;
  for (const token of more.matchAll(/<\/?details\b[^>]*>|<section\b[^>]*id="senior-funeral-wishes"[^>]*>/gi)) {
    if (token[0].startsWith('</details')) {
      details.pop();
    } else if (token[0].startsWith('<details')) {
      details.push(token[0]);
    } else {
      matches++;
      assert.match(details.at(-1), /id="senior-establishment-journal"/);
      assert.doesNotMatch(details.at(-1), /\sopen(?:[=\s>])/);
    }
  }
  assert.equal(matches, 1);
  const wishes = more.slice(more.indexOf('id="senior-funeral-wishes"'));
  assert.match(wishes, /^\s*[^>]*>\s*<details class="senior-disclosure senior-tab-disclosure">\s*<summary>Mes volontés après mon décès<\/summary>/);
});

test('funeral wishes example does not collect personal wishes or claim legal validity', () => {
  const start = source.indexOf('<section class="form-card" id="senior-funeral-wishes"');
  const end = source.indexOf('<section class="form-card" id="senior-game-section"', start);
  assert.ok(start >= 0 && end > start);
  const section = source.slice(start, end);
  assert.doesNotMatch(section, /<(?:input|textarea|form|button)\b/i);
  assert.match(section, /exemple fictif/i);
  assert.match(section, /ne crée pas de testament ni de document juridique/);
  assert.match(section, /ne recueille, n’enregistre et ne transmet ici aucune volonté personnelle/);
  assert.match(section, /uniquement les obsèques, pas la succession ni les directives médicales/);
  assert.match(section, /Aucun proche n’est prévenu automatiquement/);
  assert.match(section, /entièrement à la main.*daté précisément.*signé/);
  assert.match(section, /Ces conditions ne garantissent pas à elles seules la validité/);
  assert.match(section, /Ne vous contentez pas de signer un texte tapé ou écrit par une autre personne/);
  assert.match(section, /Autre exemple fictif, sans valeur juridique.*crémation/);
  assert.match(section, /Illustration entièrement fictive, sans valeur juridique/);
  assert.match(section, /ne constitue pas un document à imprimer ou à signer/);
  assert.match(section, /Date fictive.*Signature fictive/);
  assert.match(section, /ne peut pas être simplement imprimé puis signé/);
  assert.match(section, /service-public\.gouv\.fr\/particuliers\/vosdroits\/F770/);
  assert.match(section, /legifrance\.gouv\.fr\/loda\/article_lc\/LEGIARTI000022508670/);
  assert.match(section, /https:\/\/www\.notaires\.fr\/fr\/directory/);
  assert.match(section, /Un testament peut être modifié ou révoqué/);
  assert.match(section, /service-public\.gouv\.fr\/particuliers\/vosdroits\/F14935/);
  assert.match(section, /service-public\.gouv\.fr\/particuliers\/vosdroits\/F1558/);
  assert.match(section, /service-public\.gouv\.fr\/particuliers\/vosdroits\/F17059/);
});

test('senior shortcuts pair decorative pictograms with their existing readable actions', () => {
  const actions = source.slice(source.indexOf('id="senior-simple-actions"'), source.indexOf('id="wellbeing-checkin-panel"'));
  for (const [action, label] of [['ouvrirNotifications()', 'Messages'], ['ouvrirJournalSenior()', 'Mon journal'],
    ['ouvrirAgenda()', 'Mes rendez-vous'], ["switchScreen('contacts')", 'Mes contacts'],
    ['ouvrirJeuxSenior()', 'Jeux gratuits']]) {
    assert.ok(actions.includes(`onclick="${action}"><svg aria-hidden="true"`));
    assert.ok(actions.includes(`<span>${label}</span>`));
  }
});

test('senior explanations stay closed until hover or focus lasts two seconds', () => {
  assert.match(source, /function configurerExplicationsTemporisees\(\)/);
  assert.match(source, /}, 2000\);/);
  const details = {
    open: false,
    dataset: {},
    listeners: {},
    querySelector() { return { addEventListener() {} }; },
    addEventListener(type, handler) { this.listeners[type] = handler; }
  };
  let timer;
  const context = {
    document: {
      querySelectorAll: selector => {
        assert.equal(selector, '.senior-explanation:not([data-help-enhanced])');
        return [details];
      },
      addEventListener() {}
    },
    setTimeout(callback, delay) {
      assert.equal(delay, 2000);
      timer = callback;
      return 1;
    },
    clearTimeout() {}
  };
  vm.runInNewContext(extract('    function configurerExplicationsTemporisees()', '    async function initApp'), context);
  context.configurerExplicationsTemporisees();
  details.listeners.pointerenter();
  timer();
  assert.equal(details.open, true);
  assert.equal(details.dataset.helpHoverOpen, 'true');
  details.listeners.pointerleave();
  assert.equal(details.open, false);
});

test('notification cards provide a visible close button', () => {
  assert.match(source, /\.notification-card-close\s*\{/);
  assert.match(source, /const ajouterFermerNotification = card =>/);
  assert.match(source, /close\.textContent = 'Fermer'/);
  assert.match(source, /typeof close\.addEventListener === 'function'/);
  assert.match(source, /if \(typeof card\.remove === 'function'\) card\.remove\(\)/);
});

test('switching between sign-in and registration moves focus into the visible form', () => {
  const focused = [];
  const heading = label => ({ focus() { focused.push(label); } });
  const login = { style: {}, querySelector: selector => selector === 'h2' ? heading('login') : null };
  const registrationHeading = heading('registration');
  const register = { style: {} };
  const registrationStep = { querySelector: selector => selector === 'h3' ? registrationHeading : null };
  const preparation = { checked: false };
  const context = {
    document: {
      getElementById(id) {
        return {
          'reg-device-settings-accepted': preparation,
          'reg-location-consent': { checked: false },
          'login-section': login,
          'register-section': register,
          'reg-step-1': registrationStep
        }[id];
      }
    },
    annulerPreparationInscription() {},
    registrationStep: 1, registrationTimezoneLoadId: 0, chargerFuseauxInscription() {}
  };
  vm.runInNewContext(extract('    function basculerFormulaire(estInscription)', '    function afficherChampsInscriptionProfessionnel()'), context);
  context.basculerFormulaire(true);
  assert.equal(login.style.display, 'none');
  assert.equal(register.style.display, 'block');
  assert.deepEqual(focused, ['registration']);
  preparation.checked = true;
  context.basculerFormulaire(false);
  assert.equal(preparation.checked, false);
  assert.equal(login.style.display, 'block');
  assert.equal(register.style.display, 'none');
  assert.deepEqual(focused, ['registration', 'login']);
  assert.match(source, /<h2 id="login-heading" tabindex="-1"/);
});

test('the simplified game shortcut opens the existing games without changing the display preference or game state', () => {
  const calls = [];
  const details = { open: false, scrollIntoView: () => calls.push('scroll') };
  const summary = { focus: () => calls.push('focus') };
  const context = {
    connectedUser: { id: 'alice', role: 'senior' },
    document: { getElementById: id => ({ 'senior-games-details': details, 'senior-games-summary': summary })[id] },
    switchScreen: screen => calls.push(screen)
  };
  vm.runInNewContext(extract('    function ouvrirSectionSenior(', '    function allerAuContenu('), context);
  context.ouvrirJeuxSenior();
  assert.equal(details.open, true);
  assert.deepEqual(calls, ['more', 'scroll', 'focus']);
  context.connectedUser = { id: 'other', role: 'aidant' };
  context.ouvrirJeuxSenior();
  assert.deepEqual(calls, ['more', 'scroll', 'focus']);
  const hiddenInSimpleView = extract('        body.senior-simple .senior-full-only,', '        body.senior-simple #senior-simple-actions button,');
  assert.doesNotMatch(hiddenInSimpleView, /#senior-game-section/);
  assert.match(hiddenInSimpleView, /#senior-album-section/);
});

test('shared sections and senior subsections have an accessible sticky home navigation', () => {
  assert.match(source, /\.section-navigation\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0/s);
  for (const id of ['more', 'senior-pro', 'messages', 'settings', 'agenda', 'directory', 'contacts']) {
    const start = source.indexOf(`id="screen-${id}"`);
    const section = source.slice(start, start + 450);
    assert.match(section, /<nav class="section-navigation" aria-label="Navigation">/);
    assert.match(section, /Retour à l’accueil/);
    assert.match(section, /switchScreen\((?:connectedUser\.role|'senior')\)/);
  }
});

test('mobile app and PWA shell support tablette installation', () => {
  assert.match(source, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(source, /<meta name="theme-color" content="#17684f">/);
  assert.match(source, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/);
  const pushWorker = fs.readFileSync(path.join(__dirname, '..', 'push-service-worker.js'), 'utf8');
  assert.match(pushWorker, /generation-liaison-shell-v3/);
  assert.doesNotMatch(pushWorker, /api\/.*cache|cache.*(message|conversation|history)/i);
});

test('daily recipe follows the senior shopping list', () => {
  assert.match(source, /id="senior-shopping-status"[\s\S]*?<\/details>\s*<\/section>\s*<section class="form-card" id="senior-daily-recipe">/);
});

test('message emoji picker is available for every account role', () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    assert.match(source, new RegExp(`id="message-emojis-${role}"`));
    assert.match(source, new RegExp(`ajouterEmojiMessagerie\\('${role}', '😊'\\)`));
    assert.match(source, new RegExp(`id="message-text-${role}" maxlength="2000"`));
    assert.match(source, new RegExp(`id="message-count-${role}"`));
  }
  assert.match(source, /function ajouterEmojiMessagerie\(role, emoji\)/);
  assert.match(source, /function configurerCompteursMessages\(\)/);
});

test('emoji insertion respects cursor position and the message length limit', () => {
  const input = {
    value: 'Bonjour',
    selectionStart: 3,
    selectionEnd: 3,
    maxLength: 2000,
    focused: false,
    setRangeText(emoji, start, end, mode) {
      this.value = this.value.slice(0, start) + emoji + this.value.slice(end);
      this.selectionStart = start + emoji.length;
      this.selectionEnd = start + emoji.length;
    },
    dispatchEvent() {},
    focus() { this.focused = true; }
  };
  const context = {
    document: {
      getElementById(id) { return id === 'message-text-senior' ? input : null; }
    },
    Event: function() { return {}; },
    annulerPropositionMessage() {}
  };
  vm.runInNewContext(extract('    function ajouterEmojiMessagerie(role, emoji)', '    function configurerDicteeMessagerie()'), context);
  context.ajouterEmojiMessagerie('senior', '❤️');
  assert.equal(input.value, 'Bon❤️jour');
  assert.equal(input.selectionStart, 5);
  assert.equal(input.focused, true);

  input.value = 'x'.repeat(1999);
  input.selectionStart = 1999;
  input.selectionEnd = 1999;
  context.ajouterEmojiMessagerie('senior', '😊');
  assert.equal(input.value.length, 1999);

  input.value = 'x'.repeat(1999);
  input.selectionStart = 1999;
  input.selectionEnd = 1999;
  context.ajouterEmojiMessagerie('senior', '👍');
  assert.equal(input.value.length, 1999);
});

test('failed message sending keeps the draft and explains that it can be retried', () => {
  assert.match(source, /button\.textContent = window\.generationLiaisonTranslate\('Envoi…'\)/);
  assert.match(source, /Votre brouillon est conservé\. Vérifiez la conversation avant de réessayer/);
  assert.match(source, /const brouillonEnvoye = select\.value === contactId && text\.value\.trim\(\) === message/);
  assert.match(source, /30000/);
  assert.match(source, /Délai d’envoi dépassé/);
  assert.ok((source.match(/abortController\.abort\(\)/g) || []).length >= 2);
  assert.match(source, /button\.textContent = envoiEchoue/);
  assert.match(source, /window\.generationLiaisonTranslate\('Réessayer'\)/);
});

test('message connection status announces offline mode without sending drafts', () => {
  const statuses = Object.fromEntries(['senior', 'aidant', 'pro'].map(role => [role, { textContent: '' }]));
  const context = {
    navigator: { onLine: false },
    document: { getElementById: id => statuses[id.replace('message-network-', '')] },
    window: { generationLiaisonTranslate: text => text }
  };
  vm.runInNewContext(extract('    function actualiserConnexionMessagerie()', '    function configurerCompteursMessages()'), context);
  context.actualiserConnexionMessagerie();
  for (const role of ['senior', 'aidant', 'pro']) {
    assert.match(statuses[role].textContent, /connexion interrompue/);
    assert.match(source, new RegExp(`id="message-network-${role}"[^>]*aria-live="polite"`));
  }
  context.navigator.onLine = true;
  context.actualiserConnexionMessagerie();
  assert.equal(statuses.senior.textContent, '');
  assert.match(source, /navigator\.onLine === false[\s\S]*?ne sera pas envoyé automatiquement/);
  assert.match(source, /Vérifiez la conversation avant de réessayer : l’envoi a peut-être abouti/);
});

test('message drafts stay in session storage and are cleared on logout', () => {
  assert.match(source, /generation-liaison:draft:/);
  assert.match(source, /sessionStorage\.setItem\(key, input\.value\)/);
  assert.match(source, /restaurerBrouillonMessage\(role\)/);
  assert.match(source, /effacerBrouillonsMessages\(\)/);
  assert.match(source, /reinitialiserChoixTablette\(\)[\s\S]*?effacerBrouillonsMessages\(\)/);
  assert.match(source, /\['senior', 'aidant', 'pro'\]\.forEach\(role => \{\s*document\.getElementById\(`message-contact-\$\{role\}`\)\.replaceChildren\(\)/);
  for (const role of ['senior', 'aidant', 'pro']) {
    assert.match(source, new RegExp(`effacerBrouillonMessage\\('${role}'\\)`));
  }
  assert.match(source, /function effacerBrouillonMessage\(role\)/);
});

test('sending a draft clears only the matching contact draft and keeps unrelated drafts', () => {
  const storage = new Map([
    ['generation-liaison:draft:senior:alice', 'Bonjour'],
    ['generation-liaison:draft:senior:bob', 'À répondre plus tard']
  ]);
  const context = {
    sessionStorage: {
      getItem: key => storage.get(key) || null,
      removeItem: key => storage.delete(key)
    },
    console: { warn() {} }
  };
  vm.runInNewContext(
    extract('    const brouillonsMessagesEnMemoire = new Map();', '    function effacerBrouillonMessage(role)') +
      '\nglobalThis.drafts = brouillonsMessagesEnMemoire;',
    context
  );
  context.retirerBrouillonMessageEnvoye('senior', 'alice', 'Bonjour');
  assert.equal(storage.has('generation-liaison:draft:senior:alice'), false);
  assert.equal(storage.get('generation-liaison:draft:senior:bob'), 'À répondre plus tard');
  context.drafts.set('generation-liaison:draft:senior:alice', 'Nouveau brouillon');
  context.retirerBrouillonMessageEnvoye('senior', 'alice', 'Bonjour');
  assert.equal(context.drafts.get('generation-liaison:draft:senior:alice'), 'Nouveau brouillon');
  context.retirerBrouillonMessageEnvoye('senior', 'alice', 'Nouveau brouillon');
  assert.equal(context.drafts.get('generation-liaison:draft:senior:alice'), '');
});

test('message character counters update and warn at the limit', () => {
  const input = {
    value: 'Bonjour',
    maxLength: 2000,
    style: {},
    listeners: {},
    addEventListener(type, handler) { this.listeners[type] = handler; }
  };
  const count = { textContent: '', style: {} };
  const status = { textContent: '' };
  const context = {
    document: {
      getElementById(id) {
        if (id === 'message-text-senior') return input;
        if (id === 'message-count-senior') return count;
        if (id === 'message-status-senior') return status;
        return null;
      }
    },
    window: { generationLiaisonTranslate: text => text }
  };
  vm.runInNewContext(
    extract('    function mettreAJourCompteurMessage(role)', '    function configurerDicteeMessagerie()') +
    '\n    globalThis.configureCounters = configurerCompteursMessages;',
    context
  );
  context.configureCounters();
  assert.equal(count.textContent, '7 / 2 000');
  input.value = 'x'.repeat(2000);
  input.listeners.input();
  assert.equal(count.textContent, '2000 / 2 000');
  assert.equal(count.style.color, '#b42318');
  assert.equal(status.textContent, '');
});

test('professional workspace explains its areas and assigned tasks in separate tabs', () => {
  const pro = source.slice(source.indexOf('id="screen-pro"'), source.indexOf('id="screen-settings"'));
  assert.match(pro, /<details class="senior-disclosure senior-tab-disclosure" data-close-on-mouse-leave>[\s\S]*?Comprendre les espaces[\s\S]*?proches autorisés[\s\S]*?coordonnées ne leur sont pas transmises/);
  const guide = pro.slice(pro.indexOf('id="pro-workspace-information"'), pro.indexOf('id="pro-shortcuts"'));
  for (const label of [
    'Accueil et informations du jour', 'Listes de courses partagées', 'Annuaire intérieur et extérieur',
    'Demandes et propositions de rendez-vous', 'Agenda et planning des visites', 'Mes tâches confiées',
    'Arrivée par QR', 'Journal du quotidien', 'Agenda des services du quotidien',
    'Contacts, messages et appels vidéo', 'Réglages et notifications',
    'Vérification du compte professionnel', 'Liens complémentaires'
  ]) assert.ok(guide.includes(`<strong>${label}</strong>`), `Missing workspace description: ${label}`);
  assert.match(guide, /adresse complète.*après confirmation.*consentement/);
  assert.match(guide, /geo\.api\.gouv\.fr/);
  assert.match(pro, /<details class="senior-disclosure senior-tab-disclosure" id="pro-intervention-tasks-details">[\s\S]*?Mes tâches confiées[\s\S]*?ne remplace pas votre accord[\s\S]*?id="pro-intervention-tasks-list"/);
});

test('all account summaries center Today and use the shared shopping-list label', () => {
  for (const [role, heading] of [
    ['senior', 'h2'], ['aidant', 'h3'], ['pro', 'h3']
  ]) {
    assert.match(source, new RegExp(`<${heading} id="${role}-daily-summary-title" class="daily-summary-title">Aujourd’hui<\\/${heading}>`));
  }
  assert.match(source, /\.daily-summary-title\s*\{\s*text-align:\s*center;\s*\}/);
  for (const role of ['senior', 'aidant', 'pro']) {
    assert.match(source, new RegExp(`id="${role}(?:-shared-shopping-details|-shopping-details)"[\\s\\S]*?🛒<\\/span>Listes de courses partagées`));
  }
});

function extract(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return source.slice(first, last);
}

test('message bubbles and calendar appointments offer explicit read-aloud controls', () => {
  assert.match(source, /item\.append\(createReadAloudButton\(message\.body, 'Écouter le message'\)\)/);
  assert.match(source, /summaryContent\.append\(createReadAloudButton\(label, 'Écouter le rendez-vous'\)\)/);
  assert.match(source, /details\.append\(createReadAloudButton\(label, 'Écouter le rendez-vous'\)\)/);
  assert.match(source, /window\.addEventListener\('generationliaisonlanguagechange', refreshReadAloudButtons\)/);
  assert.match(source, /if \(document\.hidden\) stopReadAloud\(\)/);
  assert.match(source, /Les personnes à proximité peuvent entendre le contenu/);
});

function readAloudTestContext(supported = true) {
  const buttons = [];
  const utterances = [];
  const toasts = [];
  let cancelCount = 0;
  const context = {
    document: {
      createElement: () => {
        const button = {
          dataset: {}, attributes: {}, listeners: {},
          setAttribute(name, value) { this.attributes[name] = value; },
          getAttribute(name) { return this.attributes[name] || null; },
          addEventListener(name, callback) { this.listeners[name] = callback; }
        };
        buttons.push(button);
        return button;
      },
      querySelectorAll: () => buttons
    },
    window: {
      speechSynthesis: supported ? {
        speak: utterance => utterances.push(utterance),
        cancel: () => { cancelCount++; }
      } : null,
      generationLiaisonTranslate: value => value,
      generationLiaisonLocale: () => 'fr-FR',
      clearTimeout() {}
    },
    SpeechSynthesisUtterance: supported ? class {
      constructor(text) { this.text = text; }
    } : undefined,
    showToast: (...args) => toasts.push(args),
    messageDictation: null,
    taskDictation: null,
    wellbeingDictation: null,
    emergencyVoiceRecognition: null,
    emergencyVoiceStopRequested: false,
    emergencyVoiceStopTimer: null,
    emergencyVoiceStopTimedOut: false,
    emergencyVoiceStopNotice: null,
    louisAccueil: null,
    console
  };
  vm.runInNewContext(extract('    let activeReadAloud = null;', '    const videoCallState = {'), context);
  return { context, buttons, utterances, toasts, get cancelCount() { return cancelCount; } };
}

test('read-aloud button starts, stops and resets speech state', () => {
  const testContext = readAloudTestContext();
  const { context, utterances } = testContext;
  const button = context.createReadAloudButton('Bonjour Jeanne', 'Écouter le message');
  assert.equal(button.textContent, '🔊 Écouter');
  assert.equal(button.attributes['aria-pressed'], 'false');
  button.listeners.click();
  assert.equal(utterances[0].text, 'Bonjour Jeanne');
  assert.equal(utterances[0].lang, 'fr-FR');
  assert.equal(button.textContent, 'Arrêter la lecture');
  assert.equal(button.attributes['aria-pressed'], 'true');
  utterances[0].onend();
  assert.equal(button.textContent, '🔊 Écouter');
  assert.equal(button.attributes['aria-pressed'], 'false');
  button.listeners.click();
  button.listeners.click();
  assert.equal(utterances.length, 2);
  assert.equal(button.attributes['aria-pressed'], 'false');
  assert.equal(testContext.cancelCount, 1);
});

test('read-aloud button reports unsupported devices and synthesis errors', () => {
  const unsupported = readAloudTestContext(false);
  const unsupportedButton = unsupported.context.createReadAloudButton('Bonjour', 'Écouter le message');
  unsupportedButton.listeners.click();
  assert.equal(unsupported.toasts[0][0], 'La lecture vocale n’est pas disponible sur cet appareil.');

  const failed = readAloudTestContext();
  const failedButton = failed.context.createReadAloudButton('Bonjour', 'Écouter le message');
  failedButton.listeners.click();
  failed.utterances[0].onerror({ error: 'synthesis-failed' });
  assert.equal(failed.toasts[0][0], 'La lecture a échoué. Vérifiez le son et les réglages de votre appareil.');
  assert.equal(failedButton.attributes['aria-pressed'], 'false');
});

test('read-aloud controls keep the current language after ending or stopping', () => {
  const { context, utterances } = readAloudTestContext();
  const button = context.createReadAloudButton('Bonjour', 'Écouter le message');
  context.window.generationLiaisonTranslate = text => ({
    '🔊 Écouter': '🔊 Listen',
    'Écouter le message': 'Listen to the message',
    'Arrêter la lecture': 'Stop reading'
  })[text] || text;
  context.window.generationLiaisonLocale = () => 'en-US';
  context.refreshReadAloudButtons();
  button.listeners.click();
  assert.equal(utterances[0].lang, 'en-US');
  utterances[0].onend();
  assert.equal(button.textContent, '🔊 Listen');
  assert.equal(button.attributes['aria-label'], 'Listen to the message');
  button.listeners.click();
  button.listeners.click();
  assert.equal(button.textContent, '🔊 Listen');
  assert.equal(button.attributes['aria-label'], 'Listen to the message');
  button.listeners.click();
  context.window.generationLiaisonTranslate = text => text;
  context.refreshReadAloudButtons();
  assert.equal(button.textContent, '🔊 Écouter');
  assert.equal(button.attributes['aria-label'], 'Écouter le message');
  utterances[2].onend();
  assert.equal(button.textContent, '🔊 Écouter');
});

test('starting message or task dictation resets any active read-aloud button', () => {
  const testContext = readAloudTestContext();
  const { context, utterances } = testContext;
  const elements = new Map();
  context.document.getElementById = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', disabled: false, maxLength: 1200, open: true
    });
    return elements.get(id);
  };
  context.connectedUser = { id: 'alice', role: 'senior', seniorId: 'senior-1' };
  context.messageDictation = null;
  context.taskDictation = null;
  context.window.SpeechRecognition = class {
    start() {}
    abort() {}
  };
  vm.runInNewContext(extract('    function annulerDicteeMessage()', '    function annulerPropositionMessage()'), context);
  vm.runInNewContext(extract('    function annulerDicteeTache()', '    function annulerPropositionTache()'), context);
  const button = context.createReadAloudButton('Bonjour', 'Écouter le message');

  button.listeners.click();
  context.dicterMessage('senior');
  assert.equal(button.attributes['aria-pressed'], 'false');
  assert.equal(button.textContent, '🔊 Écouter');
  assert.equal(testContext.cancelCount, 1);
  utterances[0].onend();
  assert.equal(button.attributes['aria-pressed'], 'false');
  context.annulerDicteeMessage();

  button.listeners.click();
  context.dicterTache('senior');
  assert.equal(button.attributes['aria-pressed'], 'false');
  assert.equal(testContext.cancelCount, 2);
  context.annulerDicteeTache();
  context.dicterTache('senior');
  assert.equal(testContext.cancelCount, 3);
  context.annulerDicteeTache();
});

test('read-aloud waits until message or task dictation has finished', () => {
  const { context, utterances, toasts } = readAloudTestContext();
  const elements = new Map();
  context.document.getElementById = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', disabled: false, maxLength: 1200, open: true, focus() {}
    });
    return elements.get(id);
  };
  context.connectedUser = { id: 'alice', role: 'senior', seniorId: 'senior-1' };
  const recognitions = [];
  context.window.SpeechRecognition = class {
    constructor() { recognitions.push(this); }
    start() {}
    stop() {}
  };
  context.annulerPropositionMessage = () => {};
  vm.runInNewContext(extract('    function annulerDicteeMessage()', '    function annulerPropositionMessage()'), context);
  vm.runInNewContext(extract('    function annulerDicteeTache()', '    function annulerPropositionTache()'), context);
  const button = context.createReadAloudButton('Bonjour', 'Écouter le message');

  for (const [start, stop, inputId] of [
    [() => context.dicterMessage('senior'), () => context.dicterMessage('senior'), 'message-text-senior'],
    [() => context.dicterTache('senior', 'note'), () => context.dicterTache('senior', 'note'), 'senior-task-note']
  ]) {
    start();
    const recognition = recognitions[recognitions.length - 1];
    button.listeners.click();
    assert.equal(utterances.length, 0);
    assert.equal(button.attributes['aria-pressed'], 'false');
    assert.equal(toasts[toasts.length - 1][0], 'Arrêtez la dictée avant de lancer la lecture.');
    stop();
    button.listeners.click();
    assert.equal(utterances.length, 0);
    recognition.onresult({ resultIndex: 0, results: [{ 0: { transcript: 'Texte dicté' }, isFinal: true }] });
    assert.equal(context.document.getElementById(inputId).value, 'Texte dicté');
    recognition.onend();
  }
  button.listeners.click();
  assert.equal(utterances.length, 1);
  assert.equal(button.attributes['aria-pressed'], 'true');
});

test('wellbeing dictation and read-aloud do not play over each other', () => {
  const testContext = readAloudTestContext();
  const { context, utterances, toasts } = testContext;
  const elements = new Map();
  context.document.getElementById = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', disabled: false, listeners: {},
      addEventListener(name, callback) { this.listeners[name] = callback; },
      focus() {}
    });
    return elements.get(id);
  };
  let recognition;
  context.window.SpeechRecognition = class {
    constructor() { recognition = this; }
    start() {}
  };
  vm.runInNewContext(extract("    document.getElementById('wellbeing-dictation-button').addEventListener", "    document.getElementById('wellbeing-checkin-form').addEventListener"), context);
  const button = context.createReadAloudButton('Bonjour', 'Écouter le message');
  const dictationButton = context.document.getElementById('wellbeing-dictation-button');

  button.listeners.click();
  dictationButton.listeners.click({ currentTarget: dictationButton });
  assert.equal(button.attributes['aria-pressed'], 'false');
  assert.equal(testContext.cancelCount, 1);
  utterances[0].onend();
  button.listeners.click();
  assert.equal(utterances.length, 1);
  assert.equal(toasts[toasts.length - 1][0], 'Arrêtez la dictée avant de lancer la lecture.');
  recognition.onresult({ results: [[{ transcript: 'Tout va bien' }]] });
  assert.equal(context.document.getElementById('wellbeing-checkin-response').value, 'Tout va bien');
  recognition.onend();
  button.listeners.click();
  assert.equal(utterances.length, 2);
  assert.equal(button.attributes['aria-pressed'], 'true');
  utterances[1].onend();
  dictationButton.listeners.click({ currentTarget: dictationButton });
  recognition.onerror({ error: 'not-allowed' });
  button.listeners.click();
  assert.equal(utterances.length, 2);
  recognition.onend();
  context.window.SpeechRecognition = class { start() { throw new Error('start failed'); } };
  dictationButton.listeners.click({ currentTarget: dictationButton });
  assert.equal(dictationButton.disabled, false);
  button.listeners.click();
  assert.equal(utterances.length, 3);
});

test('emergency voice confirmation stops and blocks read-aloud until recognition ends', () => {
  const testContext = readAloudTestContext();
  const { context, utterances, toasts } = testContext;
  const elements = new Map();
  context.document.getElementById = id => {
    if (!elements.has(id)) elements.set(id, {
      textContent: '', disabled: false, hidden: false, listeners: {},
      addEventListener(name, callback) { this.listeners[name] = callback; }
    });
    return elements.get(id);
  };
  let recognition;
  let confirmations = 0;
  context.emergencyNumberSelected = '112';
  context.emergencyAlertStarted = false;
  context.emergencyConfirmationRevision = 0;
  context.surveillerArretConfirmationVocaleUrgence = () => { context.emergencyVoiceStopRequested = true; };
  context.confirmerAppelUrgence = () => { confirmations++; };
  context.window.SpeechRecognition = class {
    constructor() { recognition = this; }
    start() {}
    abort() { this.aborted = true; }
  };
  vm.runInNewContext(extract("    document.getElementById('emergency-call-confirm-voice').addEventListener", '    const humeursBienEtre ='), context);
  const readButton = context.createReadAloudButton('Bonjour', 'Écouter le message');
  const voiceButton = context.document.getElementById('emergency-call-confirm-voice');
  readButton.listeners.click();
  voiceButton.listeners.click({ currentTarget: voiceButton });
  assert.equal(readButton.attributes['aria-pressed'], 'false');
  assert.equal(testContext.cancelCount, 1);
  readButton.listeners.click();
  assert.equal(utterances.length, 1);
  assert.equal(toasts[toasts.length - 1][0], 'Attendez la fin de la confirmation vocale d’urgence avant de lancer la lecture.');
  recognition.onresult({ results: [[{ transcript: 'Je confirme l’appel d’urgence' }]] });
  assert.equal(confirmations, 1);
  recognition.onend();
  readButton.listeners.click();
  assert.equal(utterances.length, 2);
  utterances[1].onend();
  voiceButton.listeners.click({ currentTarget: voiceButton });
  recognition.onerror({ error: 'not-allowed' });
  readButton.listeners.click();
  assert.equal(utterances.length, 2);
  recognition.onend();
  context.window.SpeechRecognition = class { start() { throw new Error('start failed'); } };
  voiceButton.listeners.click({ currentTarget: voiceButton });
  assert.equal(voiceButton.disabled, false);
  readButton.listeners.click();
  assert.equal(utterances.length, 3);
});

test('emergency passport uses current contacts and keeps entered details client-side', async () => {
  const elements = new Map();
  function element(tag = '') {
    return {
      tag, value: '', textContent: '', hidden: false, disabled: false, children: [],
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; }
    };
  }
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, element(id));
    return elements.get(id);
  };
  for (const [id, value] of [
    ['senior-passport-address', '1 rue du Test'],
    ['senior-passport-allergies', 'Arachides'],
    ['senior-passport-treatments', 'Traitement à vérifier'],
    ['senior-passport-routines', 'Appeler ma fille'],
    ['senior-passport-providers', 'Pharmacie du quartier']
  ]) getElementById(id).value = value;
  const requests = [];
  const context = {
    emergencyPassportRevision: 0,
    connectedUser: { id: 'senior-id', role: 'senior', name: 'Camille' },
    window: {
      generationLiaisonTranslate: value => value,
      generationLiaisonTranslateError: (message, fallback) => message || fallback,
      generationLiaisonLocale: () => 'fr-FR'
    },
    document: { getElementById, createElement: tag => element(tag) },
    makeTextElement(tag, text) { const result = element(tag); result.textContent = text; return result; },
    planningRequest: async (url, options) => {
      requests.push({ url, options });
      return { contacts: [{ name: 'Médecin', description: 'Médecin traitant', phone: '0102030405' }] };
    }
  };
  const start = source.indexOf('    async function preparerPasseportUrgence()');
  const end = source.indexOf('    function imprimerPasseportUrgence()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.prepare = preparerPasseportUrgence;`, context);
  await context.prepare();
  assert.deepEqual(requests, [{ url: '/api/key-contacts', options: undefined }]);
  assert.equal(getElementById('senior-passport-preview').hidden, false);
  assert.equal(getElementById('senior-passport-print').hidden, false);
  const rendered = JSON.stringify(getElementById('senior-passport-preview').children);
  for (const value of ['Camille', '1 rue du Test', 'Arachides', 'Traitement à vérifier', 'Appeler ma fille', 'Pharmacie du quartier', '0102030405']) {
    assert.ok(rendered.includes(value), `Missing passport detail: ${value}`);
  }
  assert.match(source, /Elles restent dans cette page et ne sont pas enregistrées par l’application/);
});

function voiceTestContext() {
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', textContent: '', hidden: false, disabled: false, maxLength: 2000, style: {},
    handlers: {}, addEventListener(type, handler) { this.handlers[type] = handler; }, focus() {}
  };
  const context = {
    document: { getElementById: element, addEventListener(type, handler) { this[type] = handler; } },
    window: { generationLiaisonTranslate: value => value, generationLiaisonLocale: () => 'fr-FR' },
    connectedUser: { id: 'senior', role: 'senior' },
    messageDictation: null, messageRewriteRevision: 0, messageRewriteOriginal: '',
    console, clearTimeout, setTimeout
  };
  element('message-contact-senior').value = 'contact';
  vm.runInNewContext(extract('    function annulerDicteeMessage()', '    function rafraichirConversationVisible()'), context);
  return { context, element };
}

test('message dictation handles unsupported devices, microphone errors and stale results', () => {
  const { context, element } = voiceTestContext();
  context.dicterMessageSenior();
  assert.match(element('message-dictation-status').textContent, /pas disponible/);
  let recognition;
  context.window.SpeechRecognition = function() {
    recognition = this;
    this.start = () => {};
    this.stop = () => {};
    this.abort = () => {};
  };
  context.dicterMessageSenior();
  recognition.onerror({ error: 'not-allowed' });
  recognition.onend();
  assert.match(element('message-dictation-status').textContent, /refusé/);
  element('message-text-senior').value = 'a'.repeat(1999);
  context.dicterMessageSenior();
  recognition.onresult({ resultIndex: 0, results: [[{ transcript: 'bonjour' }]] });
  assert.equal(element('message-text-senior').value.length, 2000);
  assert.match(element('message-dictation-status').textContent, /coupée/);
  context.annulerDicteeMessage();
  element('message-text-senior').value = 'original';
  recognition.onresult({ resultIndex: 0, results: [[{ transcript: 'tardif' }]] });
  assert.equal(element('message-text-senior').value, 'original');
});

test('professional dictation creates an editable draft and ignores results after a contact change', () => {
  const { context, element } = voiceTestContext();
  context.connectedUser = { id: 'professional', role: 'pro' };
  element('message-contact-pro').value = 'contact';
  let inputEvents = 0;
  element('message-text-pro').dispatchEvent = event => {
    assert.equal(event.type, 'input');
    inputEvents++;
  };
  context.Event = class { constructor(type) { this.type = type; } };
  let recognition;
  context.window.SpeechRecognition = function() {
    recognition = this;
    this.start = () => {};
    this.abort = () => { this.aborted = true; };
  };
  context.configurerDicteeMessagerie();
  element('message-dictation-pro').handlers.click();
  recognition.onresult({ resultIndex: 0, results: [[{ transcript: 'Bonjour' }]] });
  assert.equal(element('message-text-pro').value, 'Bonjour');
  assert.equal(inputEvents, 1);
  assert.match(element('message-dictation-status-pro').textContent, /Vérifiez/);
  element('message-contact-pro').value = 'another-contact';
  context.restaurerBrouillonMessage = () => {};
  element('message-list-pro').replaceChildren = () => {};
  context.appliquerChangementCorrespondantMessage('pro');
  assert.equal(recognition.aborted, true);
  recognition.onresult({ resultIndex: 0, results: [[{ transcript: 'Trop tard' }]] });
  assert.equal(element('message-text-pro').value, 'Bonjour');
  assert.equal(element('message-dictation-pro').disabled, false);
  assert.equal(element('message-dictation-status-pro').textContent, '');
  const proForm = source.slice(source.indexOf('<form id="message-form-pro">'), source.indexOf('</form>', source.indexOf('<form id="message-form-pro">')));
  assert.match(proForm, /fournisseur peut traiter votre voix/);
  assert.match(proForm, /Ne dictez pas de données de santé ou d’informations sensibles/);
});

test('AI message suggestion requires confirmation and only applies after an explicit choice', async () => {
  const { context, element } = voiceTestContext();
  let calls = 0;
  let resolve;
  context.seniorLinksRequest = async () => {
    calls++;
    return new Promise(done => { resolve = done; });
  };
  context.window.confirm = () => false;
  element('message-text-senior').value = 'Bonjour';
  await context.proposerReformulationMessage();
  assert.equal(calls, 0);
  context.window.confirm = () => true;
  const pending = context.proposerReformulationMessage();
  element('message-text-senior').value = 'Modifié';
  resolve({ suggestion: 'Proposition périmée' });
  await pending;
  assert.equal(element('message-rewrite-result').hidden, true);
  const next = context.proposerReformulationMessage();
  resolve({ suggestion: 'Bonjour, comment allez-vous ?' });
  await next;
  assert.equal(element('message-text-senior').value, 'Modifié');
  assert.equal(element('message-rewrite-result').hidden, false);
  context.configurerDicteeMessagerie();
  element('message-rewrite-apply').handlers.click();
  assert.equal(element('message-text-senior').value, 'Bonjour, comment allez-vous ?');
  assert.equal(element('message-rewrite-result').hidden, true);
});

test('professional writing assistance requires consent and discards suggestions after a contact change', async () => {
  const { context, element } = voiceTestContext();
  context.connectedUser = { id: 'professional', role: 'pro' };
  element('message-contact-pro').value = 'contact';
  element('message-text-pro').value = 'Je passe demain';
  let resolve;
  const requests = [];
  context.seniorLinksRequest = async (url, options) => {
    requests.push({ url, options });
    return new Promise(done => { resolve = done; });
  };
  let confirmation;
  context.window.confirm = text => { confirmation = text; return false; };
  context.configurerDicteeMessagerie();
  await element('message-rewrite-pro').handlers.click();
  assert.equal(requests.length, 0);
  assert.match(confirmation, /OpenAI/);
  assert.match(confirmation, /donnée de santé/);
  context.window.confirm = () => true;
  const pending = element('message-rewrite-pro').handlers.click();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.body.confirmed, true);
  assert.equal(requests[0].options.body.message, 'Je passe demain');
  element('message-contact-pro').value = 'other';
  context.restaurerBrouillonMessage = () => {};
  element('message-list-pro').replaceChildren = () => {};
  context.appliquerChangementCorrespondantMessage('pro');
  const resolveOld = resolve;
  const next = element('message-rewrite-pro').handlers.click();
  resolveOld({ suggestion: 'Proposition périmée' });
  await pending;
  assert.equal(element('message-rewrite-result-pro').hidden, true);
  assert.equal(element('message-rewrite-pro').disabled, true);
  resolve({ suggestion: 'Je passerai demain.' });
  await next;
  assert.equal(element('message-text-pro').value, 'Je passe demain');
  assert.equal(element('message-rewrite-result-pro').hidden, false);
  let dispatched = false;
  context.Event = class { constructor(type) { this.type = type; } };
  element('message-text-pro').dispatchEvent = event => { dispatched = event.type === 'input'; };
  element('message-rewrite-apply-pro').handlers.click();
  assert.equal(element('message-text-pro').value, 'Je passerai demain.');
  assert.equal(dispatched, true);
  assert.equal(element('message-rewrite-result-pro').hidden, true);
});

test('senior speech output is removed while dictation and emergency confirmation remain available', () => {
  assert.doesNotMatch(source, /settings-senior-voice|wellbeing-question-speak/);
  assert.match(source, /SpeechSynthesisUtterance/);
  assert.match(source, /lireLouisAujourdhui/);
  assert.match(source, /id="message-dictation-senior"/);
  assert.match(source, /id="emergency-call-confirm-voice"/);
});

test('message dictation stops when the page becomes hidden', () => {
  const { context } = voiceTestContext();
  let aborted = false;
  let taskCancelled = false;
  context.interrompreConfirmationVocaleUrgence = () => {};
  context.annulerDicteeTache = () => { taskCancelled = true; };
  context.annulerPropositionTache = () => {};
  context.window.SpeechRecognition = function() {
    this.start = () => {};
    this.abort = () => { aborted = true; };
  };
  context.dicterMessageSenior();
  const start = source.lastIndexOf("    document.addEventListener('visibilitychange', () => {");
  const end = source.indexOf('    });', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end + '    });'.length), context);
  context.document.hidden = true;
  context.document.visibilitychange();
  assert.equal(aborted, true);
  assert.equal(taskCancelled, true);
});

test('message contacts show availability per contact rather than a premium requirement', async () => {
  const select = {
    value: '', options: [],
    replaceChildren(option) { this.options = [option]; },
    add(option) { this.options.push(option); }
  };
  const status = { textContent: '' };
  const list = { children: [], replaceChildren() { this.children = []; }, append(...items) { this.children.push(...items); } };
  const context = {
    connectedUser: { id: 'senior', role: 'senior' },
    window: { generationLiaisonTranslate: text => text },
    document: {
      getElementById: id => id.startsWith('message-contact-') ? select : id === 'message-multiple-contacts' ? list : status,
      createElement: () => ({ append(...items) { this.children = items; } }),
      createTextNode: text => ({ textContent: text })
    },
    Option: function(text, value) { this.text = text; this.value = value; this.dataset = {}; },
    seniorLinksRequest: async () => ({
      premium: false, contacts: [
        { id: 'aidant', name: 'Aidant', premium: false, canSend: true },
        { id: 'autre', name: 'Autre', premium: true, canSend: false }
      ]
    })
  };
  vm.runInNewContext(
    `${extract('    async function chargerCorrespondants(role,', '    async function ouvrirConversation(')}\n` +
    'globalThis.loadContacts = chargerCorrespondants;', context
  );
  assert.equal(await context.loadContacts('senior'), true);
  assert.equal(select.options[1].text, 'Aidant');
  assert.match(select.options[2].text, /envoi indisponible/);
  assert.equal(list.children[0].children[0].disabled, false);
  assert.equal(list.children[2].children[0].disabled, true);
  assert.equal(status.textContent, '');
});

test('superseded contact requests do not replace the current account UI or show late errors', async () => {
  for (const [fail, changeAccount] of [[false, false], [true, false], [false, true], [true, true]]) {
    let active = true;
    let resolveRequest;
    let rejectRequest;
    const request = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
    const status = { textContent: 'current' };
    const select = { value: '', replaceChildren() { throw new Error('stale update'); } };
    const logged = [];
    const context = {
      connectedUser: { id: 'user', role: 'pro' },
      document: { getElementById: id => id.startsWith('message-contact-') ? select : status },
      window: { generationLiaisonTranslateError: message => message },
      console: { error: (...args) => logged.push(args) },
      seniorLinksRequest: () => request
    };
    vm.runInNewContext(`${extract('    async function chargerCorrespondants(role,', '    function appliquerFiltreMessages(')}\nthis.load = chargerCorrespondants;`, context);
    const loading = context.load('pro', () => active);
    if (changeAccount) context.connectedUser = { id: 'new-user', role: 'pro' };
    else active = false;
    if (fail) rejectRequest(new Error('late error'));
    else resolveRequest({ contacts: [{ id: 'old', name: 'Old' }] });
    assert.equal(await loading, false);
    assert.equal(status.textContent, 'current');
    assert.equal(logged.length, fail ? 1 : 0);
  }
});

test('a late read confirmation does not finalize a superseded conversation', async () => {
  let active = true;
  let finishRead;
  let enteredRead;
  const entered = new Promise(resolve => { enteredRead = resolve; });
  const read = new Promise(resolve => { finishRead = resolve; });
  const select = { value: 'contact', options: [{ value: 'contact' }], selectedOptions: [{ text: 'Contact' }] };
  const status = { textContent: 'current' };
  const container = { replaceChildren() {}, append() {} };
  let refreshes = 0;
  const context = {
    connectedUser: { id: 'user', role: 'pro' }, openMessageConversations: {},
    messageLoadRevisions: { aidant: 0, pro: 0 }, authenticatedViewRevision: 0,
    document: {
      getElementById: id => id.startsWith('message-contact-') ? select
        : id.startsWith('message-list-') ? container : id.startsWith('message-filter-') ? { value: 'all' } : status,
      createElement: () => ({ style: { setProperty() {} }, setAttribute() {}, append() {} })
    },
    window: { generationLiaisonTranslate: text => text },
    stopReadAloud() {}, reinitialiserPhotoMessages() {}, chargerPhotoMessages() {},
    makeTextElement: () => ({}), formatDateTime: () => '', createReadAloudButton: () => ({}),
    appliquerFiltreMessages() {}, chargerNotifications: () => { refreshes++; },
    seniorLinksRequest: async (url, options) => {
      if (options) { enteredRead(); return read; }
      return { messages: [{ id: 'message', mine: false, body: 'Bonjour', readAt: null }] };
    }
  };
  vm.runInNewContext(`${extract('    async function ouvrirConversation(role, focusId', '    let seniorConversationLoadingRevision')}\nthis.open = ouvrirConversation;`, context);
  const opening = context.open('pro', 'message', () => active);
  await entered;
  active = false;
  finishRead({});
  assert.equal(await opening, false);
  assert.equal(context.openMessageConversations.pro, undefined);
  assert.equal(status.textContent, 'current');
  assert.equal(refreshes, 0);
});

test('superseded message requests do not render or report errors to the current view', async () => {
  for (const fail of [false, true]) {
    let active = true;
    let resolveRequest;
    let rejectRequest;
    const request = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
    const status = { textContent: 'current' };
    const select = { value: 'contact' };
    const container = { replaceChildren() { throw new Error('stale update'); } };
    const logged = [];
    const context = {
      connectedUser: { id: 'user', role: 'pro' },
      messageLoadRevisions: { aidant: 0, pro: 0 }, authenticatedViewRevision: 0,
      document: { getElementById: id => id.startsWith('message-contact-') ? select : id.startsWith('message-list-') ? container : status },
      window: { generationLiaisonTranslateError: message => message },
      console: { error: (...args) => logged.push(args) },
      stopReadAloud() {}, seniorLinksRequest: () => request
    };
    vm.runInNewContext(`${extract('    async function ouvrirConversation(role, focusId', '    let seniorConversationLoadingRevision')}\nthis.open = ouvrirConversation;`, context);
    const opening = context.open('pro', 'message', () => active);
    active = false;
    if (fail) rejectRequest(new Error('late error'));
    else resolveRequest({ messages: [{ id: 'message', mine: false }] });
    assert.equal(await opening, false);
    assert.equal(status.textContent, 'current');
    assert.equal(logged.length, fail ? 1 : 0);
  }
});

test('shopping-list empty contact state follows the selected language', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = source.indexOf('    async function chargerDestinatairesCourses()');
  const end = source.indexOf('    async function seniorLinksRequest(', start);
  assert.ok(start >= 0 && end > start);
  const status = { textContent: '' };
  const list = { replaceChildren() {}, append() {} };
  const shareList = { replaceChildren() {}, append() {} };
  const context = {
    shoppingListRevision: 0,
    connectedUser: { id: 'senior', role: 'senior' },
    window: {
      generationLiaisonTranslate: text => text === 'Aucun correspondant disponible dans votre messagerie.'
        ? 'No contacts are available for messaging.' : text
    },
    document: {
      getElementById: id => id === 'senior-shopping-contacts' ? list
        : id === 'senior-shopping-share-contacts' ? shareList : status,
      createElement: () => ({ append() {} }),
      createTextNode: value => value
    },
    seniorLinksRequest: async () => ({ contacts: [] }),
    planningRequest: async () => ({ recipientIds: [] })
  };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.load = chargerDestinatairesCourses;`, context);
  await context.load();
  assert.equal(status.textContent, 'No contacts are available for messaging.');
});

test('multiple message delivery confirms selected recipients and keeps the draft on failure', async () => {
  const chosen = [
    { value: 'a', checked: true, parentElement: { textContent: 'Alice' } },
    { value: 'b', checked: true, parentElement: { textContent: 'Bruno' } }
  ];
  const nodes = {
    'message-contact-senior': { value: '' },
    'message-text-senior': { value: 'Bonjour' },
    'message-status-senior': { textContent: '' },
    'message-quick-received': { disabled: false },
    'message-quick-well': { disabled: false }
  };
  let confirmed = false;
  let calls = [];
  let fails = false;
  let simple = false;
  const context = {
    connectedUser: { id: 'senior', role: 'senior' },
    document: {
      body: { classList: { contains: () => simple } },
      getElementById: id => nodes[id],
      querySelectorAll: () => chosen.filter(item => item.checked),
      querySelector: () => ({ disabled: false })
    },
    window: { confirm: () => confirmed, generationLiaisonTranslate: text => text, generationLiaisonTranslateError: (message, fallback) => message || fallback },
    annulerDicteeMessage() {}, annulerPropositionMessage() {},
    ouvrirConversation: async () => {},
    seniorLinksRequest: async (url, options) => {
      calls.push({ url, options });
      if (fails) throw new Error('Envoi impossible');
    }
  };
  vm.runInNewContext(extract('    async function envoyerMessage(role)', '    async function repondreInvitation('), context);
  await context.envoyerMessage('senior');
  assert.equal(calls.length, 0);
  confirmed = true;
  fails = true;
  await context.envoyerMessage('senior');
  assert.equal(nodes['message-text-senior'].value, 'Bonjour');
  assert.ok(chosen.every(item => item.checked));
  fails = false;
  await context.envoyerMessage('senior');
  assert.equal(calls[1].url, '/api/messages/multiple');
  assert.deepEqual(Array.from(calls[1].options.body.recipients), ['a', 'b']);
  assert.equal(nodes['message-text-senior'].value, '');
  assert.ok(chosen.every(item => !item.checked));
  chosen.forEach(item => { item.checked = true; });
  simple = true;
  nodes['message-text-senior'].value = 'Bonjour';
  nodes['message-contact-senior'].value = 'alice';
  await context.envoyerMessage('senior');
  assert.equal(calls[2].url, '/api/messages/alice');
});

test('quick replies send only to the selected contact, keep the draft, and report errors', async () => {
  const nodes = {
    'message-contact-senior': { value: '' },
    'message-text-senior': { value: 'Brouillon' },
    'message-status-senior': { textContent: '' },
    'message-quick-received': { disabled: false },
    'message-quick-well': { disabled: false }
  };
  const submit = { disabled: false };
  const calls = [];
  let resolve;
  let canRefresh = true;
  const context = {
    connectedUser: { id: 'senior', role: 'senior' },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: (message, fallback) => message || fallback },
    document: { getElementById: id => nodes[id], querySelector: () => submit },
    seniorLinksRequest: (url, options) => {
      calls.push({ url, options });
      return new Promise((done, reject) => { resolve = { done, reject }; });
    },
    ouvrirConversation: async () => canRefresh
  };
  vm.runInNewContext(extract('    async function envoyerReponseRapide(', '    async function repondreInvitation('), context);
  await context.envoyerReponseRapide('Bien reçu');
  assert.match(nodes['message-status-senior'].textContent, /Choisissez/);
  nodes['message-contact-senior'].value = 'alice';
  const pending = context.envoyerReponseRapide('Bien reçu');
  assert.equal(nodes['message-status-senior'].textContent, 'Envoi du message…');
  await context.envoyerReponseRapide('Tout va bien');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/messages/alice');
  assert.equal(calls[0].options.body.message, 'Bien reçu');
  assert.equal(submit.disabled, true);
  resolve.done();
  await pending;
  assert.equal(nodes['message-text-senior'].value, 'Brouillon');
  assert.equal(nodes['message-status-senior'].textContent, 'Message envoyé.');
  assert.equal(submit.disabled, false);
  const failed = context.envoyerReponseRapide('Tout va bien');
  resolve.reject(new Error('Accès refusé'));
  await failed;
  assert.equal(nodes['message-status-senior'].textContent, 'Accès refusé Vérifiez la conversation avant de réessayer : l’envoi a peut-être abouti.');
  assert.equal(submit.disabled, false);
  canRefresh = false;
  const sentWithoutRefresh = context.envoyerReponseRapide('Tout va bien');
  resolve.done();
  await sentWithoutRefresh;
  assert.match(nodes['message-status-senior'].textContent, /Message envoyé.*Impossible de rafraîchir/);
  await context.envoyerReponseRapide('Autre texte');
  assert.equal(calls.length, 3);
  context.window.generationLiaisonTranslate = text => ({
    'Bien reçu': 'Received', 'Message envoyé.': 'Message sent.'
  })[text] || text;
  canRefresh = true;
  const english = context.envoyerReponseRapide('Bien reçu');
  assert.equal(calls[3].options.body.message, 'Received');
  resolve.done();
  await english;
  assert.equal(nodes['message-status-senior'].textContent, 'Message sent.');
});

test('senior conversation loading is cleared safely when a newer request replaces it', async () => {
  const nodes = {
    'message-contact-senior': { value: 'alice' },
    'message-open-senior': { disabled: false },
    'message-loading-senior': { hidden: true },
    'message-more-unread-senior': { hidden: false }
  };
  const pending = [];
  const context = {
    connectedUser: { id: 'senior', role: 'senior' },
    document: { getElementById: id => nodes[id] },
    ouvrirConversation: () => new Promise(resolve => pending.push(resolve))
  };
  vm.runInNewContext(extract('    let seniorConversationLoadingRevision = 0;', '    function reinitialiserPhotoMessages()'), context);
  const first = context.ouvrirConversationSenior();
  assert.equal(nodes['message-loading-senior'].hidden, false);
  assert.equal(nodes['message-open-senior'].disabled, true);
  context.reinitialiserChargementConversationSenior();
  assert.equal(nodes['message-more-unread-senior'].hidden, true);
  nodes['message-contact-senior'].value = 'bob';
  const second = context.ouvrirConversationSenior();
  pending[0](false);
  await first;
  assert.equal(nodes['message-loading-senior'].hidden, false);
  assert.equal(nodes['message-open-senior'].disabled, true);
  pending[1](true);
  assert.equal(await second, true);
  assert.equal(nodes['message-loading-senior'].hidden, true);
  assert.equal(nodes['message-open-senior'].disabled, false);
});

test('senior send reports a successful delivery even if conversation refresh fails', async () => {
  const nodes = {
    'message-contact-senior': { value: 'alice' },
    'message-text-senior': { value: 'Bonjour' },
    'message-status-senior': { textContent: '' },
    'message-quick-received': { disabled: false },
    'message-quick-well': { disabled: false }
  };
  const button = { disabled: false };
  const context = {
    connectedUser: { id: 'senior', role: 'senior' },
    document: {
      body: { classList: { contains: () => true } },
      getElementById: id => nodes[id],
      querySelector: () => button
    },
    window: { generationLiaisonTranslate: text => text },
    annulerDicteeMessage() {}, annulerPropositionMessage() {},
    seniorLinksRequest: async () => ({}), ouvrirConversation: async () => false
  };
  vm.runInNewContext(extract('    async function envoyerMessage(role)', '    async function repondreInvitation('), context);
  await context.envoyerMessage('senior');
  assert.equal(nodes['message-text-senior'].value, '');
  assert.match(nodes['message-status-senior'].textContent, /Message envoyé.*Impossible de rafraîchir/);
  assert.equal(button.disabled, false);
});

test('a late send cannot clear another correspondent’s identical draft', async () => {
  const nodes = {
    'message-contact-senior': { value: 'alice' },
    'message-text-senior': { value: 'Bonjour' },
    'message-status-senior': { textContent: '' },
    'message-quick-received': { disabled: false },
    'message-quick-well': { disabled: false }
  };
  let resolve;
  const context = {
    connectedUser: { id: 'senior', role: 'senior' },
    document: {
      body: { classList: { contains: () => true } },
      getElementById: id => nodes[id],
      querySelector: () => ({ disabled: false })
    },
    window: { generationLiaisonTranslate: text => text },
    annulerDicteeMessage() {}, annulerPropositionMessage() {},
    seniorLinksRequest: () => new Promise(done => { resolve = done; }),
    ouvrirConversation: async () => true
  };
  vm.runInNewContext(extract('    async function envoyerMessage(role)', '    async function repondreInvitation('), context);
  const pending = context.envoyerMessage('senior');
  nodes['message-contact-senior'].value = 'bob';
  nodes['message-text-senior'].value = 'Bonjour';
  resolve();
  await pending;
  assert.equal(nodes['message-text-senior'].value, 'Bonjour');
});

test('removed presentation choice cannot be restored from an old preference', () => {
  assert.doesNotMatch(source, /Présentation douce|settings-presentation|presentation-jardin|generation-liaison-presentation-/);
  assert.match(source, /id="settings-senior-display"/);
});

test('senior simplified view is temporarily disabled without erasing preferences', () => {
  const classes = new Set(), values = new Map(), selected = [{ checked: true }, { checked: true }];
  const displayElements = { 'senior-large-toggle': { setAttribute() {} }, 'senior-large-status': {} };
  const context = {
    connectedUser: { id: 'alice', role: 'senior' },
    document: {
      body: { classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) } },
      getElementById: id => displayElements[id],
      querySelectorAll: () => selected
    },
    window: { generationLiaisonTranslate: text => text },
    localStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) },
    planifierLectureSenior() {},
    showToast() {}
  };
  vm.runInNewContext(extract('    function initialiserVueSenior(user)', '    async function setAuthenticatedView(user)'), context);
  context.initialiserVueSenior(context.connectedUser);
  assert.equal(classes.has('senior-simple'), false);
  assert.equal(classes.has('simple-mode'), false);
  assert.ok(selected.every(input => input.checked));
  values.set('generation-liaison-senior-simple-alice', 'true');
  context.initialiserVueSenior(context.connectedUser);
  assert.equal(classes.has('senior-simple'), false);
  context.changerVueSenior(true);
  assert.equal(values.get('generation-liaison-senior-simple-alice'), 'true');
  assert.equal(classes.has('senior-simple'), false);
  context.changerTailleSenior();
  assert.equal(classes.has('senior-large'), true);
  assert.equal(values.get('generation-liaison-senior-large-alice'), 'true');
  context.initialiserVueSenior({ id: 'bob', role: 'senior' });
  assert.equal(classes.has('senior-simple'), false);
  assert.equal(classes.has('senior-large'), false);
  context.initialiserVueSenior({ id: 'alice', role: 'aidant' });
  assert.equal(classes.has('senior-simple'), false);
  assert.equal(classes.has('simple-mode'), true);
  context.initialiserVueSenior(context.connectedUser);
  assert.equal(classes.has('senior-large'), true);
  context.changerTailleSenior();
  assert.equal(classes.has('senior-large'), false);
  context.changerVueSenior(false);
  assert.equal(classes.has('senior-simple'), false);
  assert.equal(classes.has('simple-mode'), false);
  assert.equal(values.get('generation-liaison-senior-simple-alice'), 'true');
  context.initialiserVueSenior(context.connectedUser);
  assert.equal(classes.has('senior-simple'), false);
  context.connectedUser = { id: 'helper', role: 'aidant' };
  context.initialiserVueSenior(context.connectedUser);
  assert.equal(classes.has('simple-mode'), true);
  context.changerVueSimplifiee(false);
  assert.equal(classes.has('simple-mode'), false);
  assert.equal(values.get('generation-liaison-simple-helper'), 'false');
  context.initialiserVueSenior({ id: 'other', role: 'pro' });
  assert.equal(classes.has('simple-mode'), true);
  context.initialiserVueSenior(context.connectedUser);
  assert.equal(classes.has('simple-mode'), false);
  context.changerVueSimplifiee(true);
  assert.equal(classes.has('simple-mode'), true);
  for (const role of ['pro', 'establishment', 'staff']) {
    context.connectedUser = { id: role, role };
    context.initialiserVueSenior(context.connectedUser);
    assert.equal(classes.has('simple-mode'), true, `${role} defaults to simplified view`);
    assert.equal(classes.has('senior-simple'), false);
    context.changerVueSimplifiee(false);
    context.initialiserVueSenior(context.connectedUser);
    assert.equal(classes.has('simple-mode'), false, `${role} retains the choice`);
  }
});

test('other account types can adjust simplified display while senior view is unavailable', () => {
  const settings = extract('<div id="screen-settings"', '<div id="screen-agenda"');
  assert.match(settings, /id="settings-senior-display"[\s\S]*La vue simplifiée senior est temporairement indisponible/);
  assert.doesNotMatch(settings, /onclick="changerVueSenior\(/);
  assert.match(settings, /id="settings-simple-display"[\s\S]*changerVueSimplifiee\(false\)/);
  for (const [start, end] of [['screen-establishment', 'screen-staff'], ['screen-staff', 'screen-aidant']]) {
    const section = extract(`<div id="${start}"`, `<div id="${end}"`);
    assert.match(section, /Réglages d’affichage[\s\S]*changerVueSimplifiee\(false\)/);
  }
  assert.match(source, /body\.simple-mode \.screen-container \{ font-size: 1\.1rem/);
  assert.doesNotMatch(source, /body\.simple-mode[^{]*emergency-call-card[^{]*\{[^}]*display:\s*none/);
});

test('accessibility controls move into each role’s display settings', () => {
  const section = { hidden: true, append(node) { node.parentElement = this; } };
  const details = { parentElement: section };
  const targets = {
    senior: { append(node) { node.parentElement = this; } },
    simple: { append(node) { node.parentElement = this; } },
    establishment: { append(node) { node.parentElement = this; } },
    staff: { append(node) { node.parentElement = this; } }
  };
  const context = {
    document: {
      getElementById(id) {
        return {
          'settings-accessibility': section,
          'settings-accessibility-details': details,
          'establishment-display-settings': targets.establishment,
          'staff-display-settings': targets.staff
        }[id] || null;
      },
      querySelector(selector) {
        return selector === '#settings-senior-display > details' ? targets.senior
          : selector === '#settings-simple-display > details' ? targets.simple : null;
      }
    }
  };
  vm.runInNewContext(extract('    function placerReglagesAccessibilite(role)', '    function changerContrasteEleve()'), context);
  for (const [role, target] of [
    ['senior', targets.senior], ['aidant', targets.simple], ['pro', targets.simple],
    ['establishment', targets.establishment], ['staff', targets.staff]
  ]) {
    context.placerReglagesAccessibilite(role);
    assert.equal(details.parentElement, target, role);
    assert.equal(section.hidden, true, role);
  }
  context.placerReglagesAccessibilite('unknown');
  assert.equal(details.parentElement, section);
  assert.equal(section.hidden, false);
  assert.match(source, /if \(openingAccountSession\) fermerPanneauxOuverts\(\);/);
});

test('navigation closes open disclosures and button-controlled information panels', () => {
  const details = { open: true };
  const controlled = { hidden: false };
  const button = {
    attributes: { 'aria-controls': 'panel-a panel-b', 'aria-expanded': 'true' },
    getAttribute(name) { return this.attributes[name]; },
    setAttribute(name, value) { this.attributes[name] = value; }
  };
  let closedEstablishment = 0;
  let closedLostHelp = 0;
  const context = {
    document: {
      querySelectorAll(selector) {
        return selector === 'details[open]' ? [details] : [button];
      },
      getElementById(id) { return id === 'panel-a' ? controlled : null; }
    },
    fermerActionsEtablissement() { closedEstablishment++; },
    fermerAidePerduFictive() { closedLostHelp++; }
  };
  vm.runInNewContext(extract('    function fermerPanneauxOuverts()', '    function switchScreen('), context);
  context.fermerPanneauxOuverts();
  assert.equal(details.open, false);
  assert.equal(controlled.hidden, true);
  assert.equal(button.attributes['aria-expanded'], 'false');
  assert.equal(closedEstablishment, 1);
  assert.equal(closedLostHelp, 1);
  assert.match(source, /function switchScreen\([\s\S]{0,5000}fermerPanneauxOuverts\(\);/);
});

test('professional starting city appears before radius and unconfirmed edits cannot be saved', () => {
  const start = source.indexOf('<section class="form-card" id="professional-location-card">');
  const end = source.indexOf('</section>', start);
  const card = source.slice(start, end);
  assert.ok(card.indexOf('id="pro-home-city"') < card.indexOf('id="pro-service-radius"'));
  assert.match(card, /id="pro-home-postcode"/);
  assert.match(card, /id="pro-city-select"/);
  assert.match(card, /geo\.api\.gouv\.fr/);
  assert.match(source, /if \(professionalLocationCityDirty\)/);
  assert.match(source, /professionalHomeCoordinates\?\.latitude \?\? null/);
});

test('daily journals center their entries and keep concise safety notices', () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const journal = extract(`id="${role}-journal-details"`, `id="${role}-journal-list"`);
    assert.match(journal, /Journal du quotidien|Carnet|journal/i);
    assert.doesNotMatch(journal, /Archive des nouvelles|Le nom de l’auteur|État et étapes de vos visites/);
    assert.match(journal, /ne surveille pas|ne remplace pas un dossier médical/);
  }
  assert.match(source, /:is\(#senior-journal-list, #aidant-journal-list, #pro-journal-list\) \.progress-item\s*\{\s*text-align:\s*center/);
  assert.match(extract('id="senior-journal-details"', '</details>'), /Avant d’imprimer/);
  assert.match(extract('id="aidant-journal-details"', '</details>'), /Avant d’imprimer/);
});

test('journal buttons share centered typography and link to timed help for each role', () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    assert.match(source, new RegExp(`<details class="senior-explanation journal-help" data-help-for="#${role}-journal-details > summary">[\\s\\S]*?<div class="gl-help-bubble">`));
  }
  assert.match(source, /:is\(#senior-journal-details, #aidant-journal-details, #pro-journal-details\) > summary\s*\{[^}]*align-items:\s*center;[^}]*font-size:\s*1\.125rem;/);
  assert.match(source, /\.journal-help\[data-help-enhanced\] > summary \{ display: none; \}/);
  assert.match(source, /@media \(hover: none\) \{\s*\.screen-container:not\(#screen-aidant\) \.journal-help\[data-help-enhanced\] > summary/);
});

test('simplified journal shortcut opens the senior journal without hiding safety follow-up', () => {
  const calls = [];
  const context = {
    connectedUser: { role: 'senior' },
    switchScreen: screen => calls.push(screen),
    ouvrirSectionSenior: (details, target) => calls.push([details, target])
  };
  vm.runInNewContext(extract('    function ouvrirJournalSenior()', '    function switchScreen('), context);
  context.ouvrirJournalSenior();
  assert.deepEqual(calls, ['more', ['senior-journal-details', 'senior-journal-details']]);
  assert.doesNotMatch(source, /body\.senior-simple #wellbeing-checkin-details\s*\{/);
  assert.doesNotMatch(source, /body\.senior-simple #wellbeing-safety-result\s*\{/);
  context.connectedUser.role = 'aidant';
  context.ouvrirJournalSenior();
  assert.equal(calls.length, 2);
});

test('today shortcuts display unread notification counts', () => {
  const badges = {};
  const context = {
    document: { getElementById: id => badges[id] || (badges[id] = {}) },
    window: { generationLiaisonTranslate: text => text }
  };
  vm.runInNewContext(extract('    function actualiserCompteurNotifications(count)', '    function notificationVisible(entry)'), context);
  context.actualiserCompteurNotifications(2);
  assert.equal(badges['home-notification-count-senior'].textContent, '2 non lues');
  assert.equal(badges['home-notification-count-senior'].hidden, false);
  context.actualiserCompteurNotifications(0);
  assert.equal(badges['home-notification-count-senior'].hidden, true);
});

test('sharing settings discard responses for a previous accompanied person', async () => {
  const pending = [];
  const nodes = {
    'aidant-sharing-consents': { children: [], replaceChildren(...items) { this.children = items; }, append(item) { this.children.push(item); } },
    'aidant-note-recipient': { replaceChildren() {}, add() {} }
  };
  const context = {
    connectedUser: { id: 'aidant', role: 'aidant' },
    activeSeniorProfileId: 'first',
    consentLoadId: 0,
    window: { generationLiaisonTranslate: text => text },
    document: { getElementById: id => nodes[id] },
    makeTextElement: (tag, text) => ({ tag, text }),
    Option: function Option(text, value) { this.text = text; this.value = value; },
    planningRequest: () => new Promise(resolve => pending.push(resolve))
  };
  vm.runInNewContext(extract('    async function chargerConsentements(role)', '    function configurerFormulairesInformationsPersonne()'), context);
  const first = context.chargerConsentements('aidant');
  context.activeSeniorProfileId = 'second';
  const second = context.chargerConsentements('aidant');
  pending[1]([]);
  await second;
  pending[0]([{ name: 'Ancien profil', consented: true }]);
  await first;
  assert.equal(nodes['aidant-sharing-consents'].children[0].text, 'Aucune demande de partage en attente.');
});

test('key contacts render safe call links and discard responses from a previous profile', async () => {
  const nodes = {
    'aidant-key-contacts-status': { textContent: '' },
    'aidant-key-contacts-list': {
      children: [], replaceChildren() { this.children = []; },
      append(item) { this.children.push(item); }
    }
  };
  const requests = [];
  let emptyContacts = false;
  const makeNode = tag => ({
    tagName: tag, children: [], textContent: '',
    append(...items) { this.children.push(...items); },
    setAttribute() {}, addEventListener(type, handler) { this[type] = handler; }
  });
  const context = {
    keyContactsLoadId: 0,
    document: { getElementById: id => nodes[id], createElement: makeNode },
    makeTextElement: (tag, text) => ({ tagName: tag, textContent: text }),
    planningRequest: () => emptyContacts ? Promise.resolve({ contacts: [] }) : new Promise(resolve => requests.push(resolve)),
    window: {
      confirm: () => true,
      generationLiaisonTranslate: value => value === 'Aucun contact pour le moment.'
        ? 'No key contacts at the moment.' : value
    }
  };
  vm.runInNewContext(extract('    async function chargerContactsUtiles(', '    async function chargerTachesPartagees('), context);
  const old = context.chargerContactsUtiles('aidant');
  const current = context.chargerContactsUtiles('aidant');
  requests[1]({ contacts: [{ id: 'one', name: '<img>', description: 'Voisin', phone: '+33123456789' }] });
  await current;
  const row = nodes['aidant-key-contacts-list'].children[0];
  assert.equal(row.children[0].textContent, '<img>');
  assert.equal(row.children[2].href, 'tel:+33123456789');
  requests[0]({ contacts: [{ id: 'old', name: 'Ancien profil', description: 'Voisin', phone: '123' }] });
  await old;
  assert.equal(nodes['aidant-key-contacts-list'].children[0].children[0].textContent, '<img>');
  emptyContacts = true;
  await context.chargerContactsUtiles('aidant');
  assert.equal(nodes['aidant-key-contacts-status'].textContent, 'No key contacts at the moment.');
});

test('the optional color game can be played locally without sending data', () => {
  const elements = {
    'color-game-question': { textContent: '' }, 'color-game-status': { textContent: '' }
  };
  const context = {
    document: { getElementById: id => elements[id] },
    window: { generationLiaisonTranslate: text => text },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  context.repondreJeuCouleur('Vert');
  assert.match(elements['color-game-status'].textContent, /réessayer/);
  context.repondreJeuCouleur('Rouge');
  assert.match(elements['color-game-status'].textContent, /Bravo/);
  context.nouvelleCouleur();
  assert.match(elements['color-game-question'].textContent, /Bleu/);
  context.Math.random = () => 0.99;
  context.nouvelleCouleur();
  assert.match(elements['color-game-question'].textContent, /Jaune/);
  context.repondreJeuCouleur('Jaune');
  assert.match(elements['color-game-status'].textContent, /Bravo/);
});

test('arithmetic and riddles allow retries and start a different round', () => {
  const elements = {};
  const element = id => elements[id] ||= { textContent: '' };
  const context = {
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);

  context.repondreJeuCalcul(0);
  assert.match(element('math-game-status').textContent, /réessayer/);
  context.repondreJeuCalcul(1);
  assert.match(element('math-game-status').textContent, /Bravo/);
  context.nouveauCalcul();
  assert.match(element('math-game-question').textContent, /1 \+ 1/);
  assert.equal(element('math-game-status').textContent, '');
  assert.deepEqual([0, 1, 2].map(i => element(`math-game-choice-${i}`).textContent), [1, 2, 3]);
  context.repondreJeuCalcul(1);
  assert.match(element('math-game-status').textContent, /Bravo/);

  context.indiceDevinette();
  assert.equal(element('riddle-game-hint').textContent, 'Indice : Cet animal aime parfois ronronner.');
  assert.equal(element('riddle-game-status').textContent, '');
  context.repondreDevinette(1);
  assert.match(element('riddle-game-status').textContent, /réessayer/);
  context.indiceDevinette();
  assert.match(element('riddle-game-status').textContent, /réessayer/);
  context.repondreDevinette(0);
  assert.match(element('riddle-game-status').textContent, /Bravo/);
  context.nouvelleDevinette();
  assert.match(element('riddle-game-question').textContent, /fruit/);
  assert.equal(element('riddle-game-label-1').textContent, 'La banane');
  assert.equal(element('riddle-game-image-1').src, 'riddle-images/banane.jpg');
  assert.equal(element('riddle-game-label-3').textContent, 'La fraise');
  assert.equal(element('riddle-game-image-3').src, 'riddle-images/fraise.jpg');
  assert.equal(element('riddle-game-status').textContent, '');
  assert.equal(element('riddle-game-hint').textContent, '');
  context.indiceDevinette();
  assert.equal(element('riddle-game-hint').textContent, 'Indice : On l’épluche avant de le manger.');
  context.repondreDevinette(1);
  assert.match(element('riddle-game-status').textContent, /Bravo/);
  for (let round = 0; round < 5; round++) {
    context.nouvelleDevinette();
    const riddle = vm.runInNewContext('devinettesJeu[devinetteCourante]', context);
    assert.equal(riddle.choix.length, 4);
    assert.equal(element('riddle-game-hint').textContent, '');
    context.indiceDevinette();
    assert.equal(element('riddle-game-hint').textContent, `Indice : ${riddle.indice}`);
    riddle.choix.forEach((choice, index) => {
      assert.equal(element(`riddle-game-label-${index}`).textContent, choice.texte);
      assert.equal(element(`riddle-game-image-${index}`).src, `riddle-images/${choice.image}.jpg`);
      assert.ok(fs.existsSync(path.join(__dirname, '..', 'riddle-images', `${choice.image}.jpg`)));
    });
    context.repondreDevinette(riddle.reponse);
    assert.match(element('riddle-game-status').textContent, /Bravo/);
  }
});

test('games have named controls and are available in the senior full view', () => {
  const games = extract('<section class="form-card" id="senior-game-section"', '<section class="form-card" id="senior-album-section"');
  assert.match(games, /Jeux gratuits/);
  assert.match(games, /Petits calculs/);
  assert.match(games, /Devinettes/);
  assert.match(games, /Rien n’est enregistré ni partagé/);
  assert.equal((games.match(/class="game-choice(?: riddle-choice)?"/g) || []).length, 17);
  assert.equal((games.match(/class="game-choice riddle-choice"/g) || []).length, 4);
  const facile = games.slice(games.indexOf('<span>Niveau facile</span>'), games.indexOf('<span>Niveau intermédiaire</span>'));
  const intermediaire = games.slice(games.indexOf('<span>Niveau intermédiaire</span>'), games.indexOf('<span>Niveau avancé</span>'));
  const avance = games.slice(games.indexOf('<span>Niveau avancé</span>'));
  for (const nom of ['Les couleurs', 'Petits calculs', 'Devinettes']) assert.ok(facile.includes(`<summary>${nom}</summary>`));
  for (const nom of ['Morpion', 'Jeu des paires', 'Deviner le nombre', 'Sudoku 6 × 6']) assert.ok(intermediaire.includes(`<summary>${nom}</summary>`));
  for (const nom of ['Sudoku 9 × 9', 'Suites logiques', 'Mots mêlés']) assert.ok(avance.includes(`<summary>${nom}</summary>`));
  assert.ok(!avance.includes('<summary>Sudoku 6 × 6</summary>'));
  for (const classe of ['game-level-easy', 'game-level-medium', 'game-level-hard', 'game-level-letters']) {
    assert.match(games, new RegExp(`class="game-level ${classe}"`));
  }
  assert.match(games, /<span>Jeux de lettres<\/span>/);
  assert.match(games, /<summary>Mots croisés<\/summary>/);
  assert.doesNotMatch(games, /class="game-level-icons"/);
});

test('tic-tac-toe handles moves, wins, a draw and restarting without losing accessible labels', () => {
  const elements = {};
  const element = id => elements[id] ||= {
    textContent: '', attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; }
  };
  const context = {
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);

  context.nouveauMorpion();
  context.jouerMorpion(4);
  assert.equal(element('morpion-4').textContent, 'X');
  assert.equal(element('morpion-0').textContent, 'O');
  assert.equal(element('morpion-4').attributes['data-symbol'], 'X');
  assert.equal(element('morpion-0').attributes['data-symbol'], 'O');
  assert.match(element('morpion-4').attributes['aria-label'], /Ligne 2, colonne 2 : croix/);
  assert.equal(element('morpion-4').attributes['aria-disabled'], 'true');
  assert.match(element('morpion-status').textContent, /ligne 1, colonne 1/);
  context.jouerMorpion(4);
  assert.equal(element('morpion-1').textContent, '');

  vm.runInNewContext("grilleMorpion = ['X','X','','O','O','','','','']; morpionTermine = false;", context);
  context.jouerMorpion(2);
  assert.match(element('morpion-status').textContent, /vous avez gagné/);
  assert.equal(element('morpion-5').textContent, '');
  context.jouerMorpion(5);
  assert.equal(element('morpion-5').textContent, '');

  vm.runInNewContext("grilleMorpion = ['O','O','','X','','','X','','']; morpionTermine = false;", context);
  context.jouerMorpion(8);
  assert.match(element('morpion-status').textContent, /ordinateur a gagné/);
  assert.equal(element('morpion-2').textContent, 'O');

  vm.runInNewContext("grilleMorpion = ['X','O','X','X','O','O','O','X','']; morpionTermine = false;", context);
  context.jouerMorpion(8);
  assert.match(element('morpion-status').textContent, /Match nul/);
  context.nouveauMorpion();
  assert.equal(element('morpion-8').textContent, '');
  assert.equal(element('morpion-8').attributes['data-symbol'], '');
  assert.equal(element('morpion-8').attributes['aria-disabled'], 'false');
  assert.match(element('morpion-8').attributes['aria-label'], /vide/);
  assert.match(element('morpion-status').textContent, /vous de jouer/);
});

test('tic-tac-toe supports taking turns together without resetting a game when the next mode changes', () => {
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', textContent: '', attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; }
  };
  const context = {
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  element('morpion-next-mode').value = 'deux';
  context.nouveauMorpion();
  assert.match(element('morpion-current-mode').textContent, /à deux/);
  assert.match(element('morpion-status').textContent, /croix.*jouer/);
  context.jouerMorpion(0);
  assert.equal(element('morpion-0').textContent, 'X');
  assert.equal(element('morpion-1').textContent, '');
  assert.match(element('morpion-status').textContent, /ronds.*jouer/);
  element('morpion-next-mode').value = 'ordinateur';
  context.jouerMorpion(0);
  assert.match(element('morpion-status').textContent, /ronds.*jouer/);
  context.jouerMorpion(3);
  context.jouerMorpion(1);
  context.jouerMorpion(4);
  context.jouerMorpion(2);
  assert.match(element('morpion-status').textContent, /croix ont gagné/);
  context.jouerMorpion(5);
  assert.equal(element('morpion-5').textContent, '');
  context.nouveauMorpion();
  assert.match(element('morpion-current-mode').textContent, /ordinateur/);
  context.jouerMorpion(4);
  assert.equal(element('morpion-0').textContent, 'O');

  element('morpion-next-mode').value = 'deux';
  context.nouveauMorpion();
  [0, 3, 1, 4, 8, 5].forEach(index => context.jouerMorpion(index));
  assert.match(element('morpion-status').textContent, /ronds ont gagné/);
  context.nouveauMorpion();
  [0, 1, 2, 4, 3, 5, 7, 6, 8].forEach(index => context.jouerMorpion(index));
  assert.match(element('morpion-status').textContent, /Match nul/);
});

test('riddles cover all questions before repeating and keep their images and answers together', () => {
  const elements = {};
  const element = id => elements[id] ||= { textContent: '', src: '' };
  const context = {
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  const count = vm.runInNewContext('devinettesJeu.length', context);
  const seen = new Set([0]);
  for (let i = 1; i < count; i++) {
    context.nouvelleDevinette();
    const index = vm.runInNewContext('devinetteCourante', context);
    const riddle = vm.runInNewContext('devinettesJeu[devinetteCourante]', context);
    assert.equal(seen.has(index), false);
    seen.add(index);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'riddle-images', `${riddle.choix[riddle.reponse].image}.jpg`)));
    context.repondreDevinette(riddle.reponse);
    assert.match(element('riddle-game-status').textContent, /Bravo/);
  }
  const previous = vm.runInNewContext('devinetteCourante', context);
  context.nouvelleDevinette();
  assert.notEqual(vm.runInNewContext('devinetteCourante', context), previous);
});

test('matching pairs stay visible until the next choice and restart with four pairs', () => {
  const node = () => ({
    _textContent: '', children: [], attributes: {},
    get textContent() { return this._textContent; },
    set textContent(value) { this._textContent = value; this.children = []; },
    setAttribute(name, value) { this.attributes[name] = value; },
    appendChild(child) { this.children.push(child); }
  });
  const elements = {};
  const element = id => elements[id] ||= node();
  const context = {
    document: { getElementById: element, createElementNS: () => node() },
    window: { generationLiaisonTranslate: text => text },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  context.retournerCarte(0);
  context.retournerCarte(1);
  assert.equal(element('memory-0').children[0].children[0].attributes.href, '#memory-image-pomme');
  assert.equal(element('memory-1').children[0].children[0].attributes.href, '#memory-image-chat');
  assert.match(element('memory-0').attributes['aria-label'], /Pomme/);
  assert.match(element('memory-status').textContent, /différentes/);
  context.retournerCarte(2);
  assert.equal(element('memory-0').textContent, '?');
  assert.equal(element('memory-1').textContent, '?');
  assert.equal(element('memory-2').children[0].children[0].attributes.href, '#memory-image-fleur');
  context.retournerCarte(7);
  assert.match(element('memory-status').textContent, /Paire trouvée/);
  assert.equal(element('memory-progress').textContent, 'Paires trouvées : 1 sur 4.');
  assert.match(element('memory-2').attributes['aria-label'], /Fleur, paire trouvée/);
  context.retournerCarte(2);
  context.retournerCarte(0);
  context.retournerCarte(6);
  context.retournerCarte(1);
  context.retournerCarte(4);
  context.retournerCarte(3);
  context.retournerCarte(5);
  assert.match(element('memory-status').textContent, /toutes les paires/);
  assert.equal(element('memory-progress').textContent, 'Paires trouvées : 4 sur 4.');
  context.nouveauJeuPaires();
  assert.equal(element('memory-progress').textContent, 'Paires trouvées : 0 sur 4.');
  assert.equal(element('memory-0').textContent, '?');
  assert.equal(element('memory-0').children.length, 0);
  assert.equal(element('memory-0').attributes['aria-disabled'], 'false');
  const values = Array.from(vm.runInNewContext('cartesPaires', context));
  assert.deepEqual(values.slice().sort(), ['Chat', 'Chat', 'Fleur', 'Fleur', 'Pomme', 'Pomme', 'Soleil', 'Soleil']);
});

test('number guessing gives higher and lower hints, stops after success and restarts', () => {
  const elements = {};
  const element = id => elements[id] ||= {
    textContent: '', attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; }
  };
  const context = {
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text },
    Math: { random: () => 0.4, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  context.devinerNombre(2);
  assert.match(element('number-game-status').textContent, /plus grand que 2/);
  assert.equal(element('number-game-range').textContent, 'Nombres possibles : 3 à 10.');
  assert.equal(element('number-1').attributes['data-elimine'], 'true');
  assert.equal(element('number-2').attributes['aria-disabled'], 'true');
  assert.equal(element('number-2').attributes['aria-label'], 'Nombre 2, déjà écarté');
  assert.equal(element('number-3').attributes['aria-disabled'], 'false');
  context.devinerNombre(1);
  assert.match(element('number-game-status').textContent, /plus grand que 2/);
  context.devinerNombre(8);
  assert.match(element('number-game-status').textContent, /plus petit que 8/);
  assert.equal(element('number-game-range').textContent, 'Nombres possibles : 3 à 7.');
  assert.equal(element('number-8').attributes['aria-disabled'], 'true');
  assert.equal(element('number-7').attributes['aria-disabled'], 'false');
  context.devinerNombre(5);
  assert.match(element('number-game-status').textContent, /Bravo.*5/);
  assert.equal(element('number-1').attributes['aria-disabled'], 'true');
  assert.equal(element('number-5').attributes['aria-disabled'], 'true');
  context.devinerNombre(1);
  assert.match(element('number-game-status').textContent, /Bravo.*5/);
  context.nouveauNombreSecret();
  assert.equal(element('number-1').attributes['aria-disabled'], 'false');
  assert.equal(element('number-1').attributes['data-elimine'], 'false');
  assert.equal(element('number-game-range').textContent, 'Nombres possibles : 1 à 10.');
  assert.match(element('number-game-status').textContent, /Choisissez/);
  context.devinerNombre(5);
  assert.match(element('number-game-status').textContent, /Bravo/);
});

test('sudoku generates solvable unique grids, validates entries and starts a fresh game', () => {
  const elements = {};
  const element = id => elements[id] ||= {
    textContent: '', children: [],
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); }
  };
  const context = {
    window: { generationLiaisonTranslate: text => text },
    document: {
      getElementById: element,
      createElement: () => ({ value: '', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } })
    },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  context.nouveauSudoku();
  const cells = element('sudoku-grid').children;
  assert.equal(cells.length, 36);
  assert.ok(cells.filter(cell => !cell.readOnly).length >= 18);
  assert.match(cells[0].attributes['aria-label'], /Ligne 1, colonne 1/);
  const puzzle = cells.map(cell => Number(cell.value));
  assert.equal(context.compterSolutionsSudoku(puzzle.slice()), 1);
  context.verifierSudoku();
  assert.match(element('sudoku-status').textContent, /Complétez/);
  const editable = cells.find(cell => !cell.readOnly);
  editable.value = '7';
  context.verifierSudoku();
  assert.match(element('sudoku-status').textContent, /chiffre de 1 à 6/);

  const solution = puzzle.slice();
  function solve() {
    const index = solution.indexOf(0);
    if (index < 0) return true;
    for (let n = 1; n <= 6; n++) {
      const row = Math.floor(index / 6), col = index % 6;
      const conflict = solution.some((value, i) => value === n &&
        (Math.floor(i / 6) === row || i % 6 === col ||
         (Math.floor(Math.floor(i / 6) / 2) === Math.floor(row / 2) && Math.floor((i % 6) / 3) === Math.floor(col / 3))));
      if (!conflict) {
        solution[index] = n;
        if (solve()) return true;
        solution[index] = 0;
      }
    }
    return false;
  }
  assert.ok(solve());
  cells.forEach((cell, index) => { if (!cell.readOnly) cell.value = String(solution[index]); });
  const editableIndex = cells.indexOf(editable);
  editable.value = String(solution[Math.floor(editableIndex / 6) * 6 + (editableIndex + 1) % 6]);
  context.verifierSudoku();
  assert.match(element('sudoku-status').textContent, /répétition/);
  editable.value = String(solution[editableIndex]);
  context.verifierSudoku();
  assert.match(element('sudoku-status').textContent, /Bravo/);
  context.Math.random = () => 0.9;
  context.nouveauSudoku();
  assert.notDeepEqual(element('sudoku-grid').children.map(cell => Number(cell.value)), puzzle);
  assert.equal(context.compterSolutionsSudoku(element('sudoku-grid').children.map(cell => Number(cell.value))), 1);
  assert.match(element('sudoku-status').textContent, /Complétez/);
});

test('both sudokus can check filled cells without changing the grid or claiming a solution', () => {
  const elements = {};
  const element = id => elements[id] ||= {
    textContent: '', children: [],
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); }
  };
  const context = {
    window: { generationLiaisonTranslate: text => text },
    document: {
      getElementById: element,
      createElement: () => ({ value: '', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } })
    },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  for (const [size, height, start, check, gridId, statusId] of [
    [6, 2, 'nouveauSudoku', 'verifierCasesSudoku', 'sudoku-grid', 'sudoku-status'],
    [9, 3, 'nouveauSudoku9', 'verifierCasesSudoku9', 'sudoku-9-grid', 'sudoku-9-status']
  ]) {
    context[start]();
    const cells = element(gridId).children;
    context[check]();
    assert.match(element(statusId).textContent, /Remplissez une case blanche/);
    const index = cells.findIndex((cell, i) => !cell.readOnly &&
      cells.slice(Math.floor(i / size) * size, (Math.floor(i / size) + 1) * size).some(other => other.readOnly));
    const row = Math.floor(index / size), column = index % size;
    const input = cells[index];
    input.value = 'x';
    const before = cells.map(cell => cell.value);
    context[check]();
    assert.match(element(statusId).textContent, new RegExp(`Ligne ${row + 1}, colonne ${column + 1}.*1 à ${size}`));
    assert.deepEqual(cells.map(cell => cell.value), before);
    input.value = cells.slice(row * size, (row + 1) * size).find(cell => cell.readOnly).value;
    context[check]();
    assert.match(element(statusId).textContent, new RegExp(`Ligne ${row + 1}, colonne ${column + 1}.*répété`));
    const puzzle = cells.map(cell => cell.readOnly ? Number(cell.value) : 0);
    input.value = String(context.candidatsSudoku(puzzle, index, size, height)[0]);
    context[check]();
    assert.match(element(statusId).textContent, /Aucune répétition.*peuvent toutefois être incorrects/);
  }
});

test('9x9 sudoku provides a unique puzzle, validates entries and keeps both grids independent', () => {
  const elements = {};
  const element = id => elements[id] ||= {
    textContent: '', children: [],
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); }
  };
  const context = {
    window: { generationLiaisonTranslate: text => text },
    document: {
      getElementById: element,
      createElement: () => ({ value: '', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } })
    },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  context.initialiserSudoku();
  const sixCells = element('sudoku-grid').children;
  const sixEditable = sixCells.find(cell => !cell.readOnly);
  sixEditable.value = '4';
  context.initialiserSudoku9();
  const cells = element('sudoku-9-grid').children;
  assert.equal(cells.length, 81);
  assert.equal(cells.filter(cell => cell.readOnly).length, 30);
  assert.match(cells[80].attributes['aria-label'], /Ligne 9, colonne 9/);
  assert.match(cells[2].className, /block-right/);
  assert.match(cells[18].className, /block-bottom/);
  const puzzle = cells.map(cell => Number(cell.value));
  assert.equal(context.compterSolutionsSudoku(puzzle.slice(), 9, 3), 1);
  context.verifierSudoku9();
  assert.match(element('sudoku-9-status').textContent, /1 à 9/);
  const editable = cells.find(cell => !cell.readOnly);
  editable.value = '0';
  context.verifierSudoku9();
  assert.match(element('sudoku-9-status').textContent, /1 à 9/);
  context.initialiserSudoku9();
  assert.equal(editable.value, '0');
  const box = Array(81).fill(0);
  box[10] = 7;
  assert.ok(!Array.from(context.candidatsSudoku(box, 0, 9, 3)).includes(7));

  const solution = puzzle.slice();
  function solve() {
    let best = -1, candidates = null;
    for (let i = 0; i < 81; i++) {
      if (solution[i]) continue;
      const row = Math.floor(i / 9), col = i % 9;
      const choices = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(n => !solution.some((value, j) =>
        value === n && (Math.floor(j / 9) === row || j % 9 === col ||
          (Math.floor(Math.floor(j / 9) / 3) === Math.floor(row / 3) && Math.floor((j % 9) / 3) === Math.floor(col / 3)))));
      if (!choices.length) return false;
      if (!candidates || choices.length < candidates.length) { best = i; candidates = choices; }
    }
    if (best === -1) return true;
    for (const n of candidates) {
      solution[best] = n;
      if (solve()) return true;
      solution[best] = 0;
    }
    return false;
  }
  assert.ok(solve());
  cells.forEach((cell, index) => { if (!cell.readOnly) cell.value = String(solution[index]); });
  const index = cells.indexOf(editable);
  editable.value = String(solution[Math.floor(index / 9) * 9 + (index + 1) % 9]);
  context.verifierSudoku9();
  assert.match(element('sudoku-9-status').textContent, /répétition/);
  editable.value = String(solution[index]);
  context.verifierSudoku9();
  assert.match(element('sudoku-9-status').textContent, /Bravo/);
  context.Math.random = () => 0.9;
  context.nouveauSudoku9();
  const next = element('sudoku-9-grid').children.map(cell => Number(cell.value));
  assert.notDeepEqual(next, puzzle);
  assert.equal(context.compterSolutionsSudoku(next.slice(), 9, 3), 1);
  assert.equal(sixEditable.value, '4');
  assert.match(element('sudoku-9-status').textContent, /Complétez/);
});

test('logical sequences accept retries, reject invalid answers and generate both kinds of puzzle', () => {
  const elements = {};
  const element = id => elements[id] ||= { value: '', textContent: '' };
  const context = {
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  context.verifierSuite();
  assert.match(element('sequence-status').textContent, /nombre entier/);
  element('sequence-answer').value = '32';
  context.verifierSuite();
  assert.match(element('sequence-status').textContent, /réessayer/);
  element('sequence-answer').value = '64';
  context.verifierSuite();
  assert.match(element('sequence-status').textContent, /Bravo/);
  context.nouvelleSuite();
  assert.equal(element('sequence-question').textContent, '1, 2, 4, 8, 16, …');
  assert.equal(element('sequence-answer').value, '');
  element('sequence-answer').value = '32';
  context.verifierSuite();
  assert.match(element('sequence-status').textContent, /Bravo/);
  context.Math.random = () => 0.9;
  context.nouvelleSuite();
  assert.equal(element('sequence-question').textContent, '8, 12, 19, 29, 42, …');
  assert.match(element('sequence-hint').textContent, /écart/);
  element('sequence-answer').value = '58';
  context.verifierSuite();
  assert.match(element('sequence-status').textContent, /Bravo/);
});

test('word search finds words in both directions, reports errors and restarts', () => {
  const elements = {};
  const element = id => elements[id] ||= {
    textContent: '', children: [],
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); }
  };
  const context = {
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' },
    document: {
      getElementById: element,
      createElement: tag => ({
        tagName: tag,
        attributes: {}, handlers: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        addEventListener(name, handler) { this.handlers[name] = handler; }
      })
    },
    Math: { random: () => 0, floor: Math.floor, abs: Math.abs, max: Math.max, sign: Math.sign }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  context.initialiserMotsMeles();
  const cells = element('word-grid').children;
  assert.equal(cells.length, 64);
  assert.match(cells[0].attributes['aria-label'], /Ligne 1, colonne 1/);
  cells[0].handlers.click();
  assert.equal(cells[0].attributes['aria-pressed'], 'true');
  cells[10].handlers.click();
  assert.match(element('word-status').textContent, /alignées/);
  const words = Array.from(vm.runInNewContext('themesMotsMeles[themeMotsMeles].mots', context));
  const placement = Array.from(vm.runInNewContext('emplacementsMotsMeles.get(themesMotsMelesActifs[themeMotsMeles].mots[0])', context));
  cells[10].handlers.click();
  const status = element('word-status').textContent;
  context.indiceMotsMeles();
  assert.equal(element('word-status').textContent, status);
  assert.equal(cells[10].attributes['aria-pressed'], 'true');
  assert.equal(vm.runInNewContext('motsTrouves.length', context), 0);
  assert.equal(placement.map(index => cells[index].textContent).join(''), words[0]);
  assert.match(cells[placement[0]].className, /hint/);
  assert.match(cells[placement[0]].attributes['aria-label'], new RegExp(`début de ${words[0]}`));
  assert.equal(element('word-hint').textContent,
    `Indice : ${words[0]} commence ligne ${Math.floor(placement[0] / 8) + 1}, colonne ${placement[0] % 8 + 1}.`);
  cells[10].handlers.click();
  function findWord(word) {
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const endRow = r + dr * (word.length - 1), endCol = c + dc * (word.length - 1);
        if (endRow < 0 || endRow >= 8 || endCol < 0 || endCol >= 8) continue;
        if ([...word].every((letter, i) => cells[(r + dr * i) * 8 + c + dc * i].textContent === letter)) {
          return [r * 8 + c, endRow * 8 + endCol];
        }
      }
    }
    return null;
  }
  for (const word of words) {
    const positions = findWord(word);
    assert.ok(positions, `${word} must be present in the grid`);
    cells[positions[0]].handlers.click();
    cells[positions[1]].handlers.click();
    const listedWord = element('word-list').children.find(child => child.textContent === word);
    assert.equal(listedWord.tagName, 's');
    assert.ok(element('word-list').children.some(child => child.className === 'word-found-sr' && child.textContent === ' (trouvé)'));
    assert.match(cells[positions[0]].className, /found/);
    if (word === words[0]) {
      assert.equal(element('word-hint').textContent, '');
      assert.ok(!cells.some(cell => cell.className.includes('hint')));
      cells[positions[0]].handlers.click();
      cells[positions[1]].handlers.click();
      assert.match(element('word-status').textContent, /déjà été trouvé/);
    }
  }
  assert.match(element('word-status').textContent, /tous les mots/);
  context.indiceMotsMeles();
  assert.match(element('word-hint').textContent, /Tous les mots/);
  context.nouveauxMotsMeles();
  assert.equal(element('word-grid').children.length, 64);
  assert.ok(!element('word-list').children.some(child => child.tagName === 's' || child.className === 'word-found-sr'));
  assert.match(element('word-status').textContent, /première lettre/);
  assert.equal(element('word-hint').textContent, '');
  context.indiceMotsMeles();
  assert.match(element('word-hint').textContent, /Indice/);
  context.nouveauxMotsMeles();
  assert.equal(element('word-hint').textContent, '');
  assert.ok(!element('word-grid').children.some(cell => cell.className.includes('hint')));
});

test('word search hints use valid positions when placement falls back to rows', () => {
  const elements = {};
  let draws = 0;
  const node = () => ({
    textContent: '', children: [], attributes: {}, handlers: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, handler) { this.handlers[name] = handler; },
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); }
  });
  const context = {
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' },
    document: { getElementById: id => elements[id] ||= node(), createElement: node },
    Math: { random: () => draws++ === 0 ? 0 : 0.06, floor: Math.floor, abs: Math.abs, max: Math.max, sign: Math.sign }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  vm.runInNewContext("themesMotsMeles[0].mots = ['AAAAAAAA', 'BBBBBBBB', 'CCCCCCCC', 'DDDDDDDD', 'EEEEEEEE', 'FFFFFFFF', 'GGGGGGGG', 'HHHHHHHH']", context);
  draws = 0;
  context.initialiserMotsMeles();
  const cells = elements['word-grid'].children;
  for (const [index, letter] of [...'ABCDEFGH'].entries()) {
    const word = letter.repeat(8);
    const positions = Array.from(vm.runInNewContext(`emplacementsMotsMeles.get('${word}')`, context));
    assert.deepEqual(positions, Array.from({ length: 8 }, (_, column) => index * 8 + column));
    context.indiceMotsMeles();
    assert.match(cells[positions[0]].className, /hint/);
    assert.match(elements['word-hint'].textContent, new RegExp(`Indice : ${word} commence ligne ${index + 1}, colonne 1`));
    context.choisirLettreMot(positions[0]);
    context.choisirLettreMot(positions[7]);
  }
});

test('crosswords render intersecting clues, check answers and restart with a different puzzle', () => {
  const createNode = tag => ({
    tagName: tag, value: '', textContent: '', children: [], attributes: {}, handlers: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, handler) { this.handlers[name] = handler; },
    append(child) { this.children.push(child); },
    replaceChildren() { this.children = []; }
  });
  const elements = {};
  const element = id => elements[id] ||= createNode('div');
  const context = {
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' },
    document: { getElementById: element, createElement: createNode },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(extract("    let couleurJeu = 'Rouge';", '    function annulerDicteeMessage()'), context);
  context.initialiserMotsCroises();
  const cells = element('crossword-grid').children;
  assert.equal(cells.length, 169);
  assert.match(element('crossword-theme').textContent, /ciel/);
  assert.ok(element('crossword-clues').children.some(node => node.textContent.startsWith('7. Moment')));
  const intersection = cells[3 * 13 + 6].children.find(node => node.tagName === 'input');
  assert.match(intersection.attributes['aria-label'], /Horizontal 6, Vertical 7/);
  assert.equal(cells[3 * 13 + 6].children[0].textContent, '7');
  context.verifierMotsCroises();
  assert.match(element('crossword-status').textContent, /Complétez toutes/);
  const solution = [
    'G..C..COMETE.', 'AURORE...C...', 'L..N.....L...', 'A..SATELLITE.',
    'X..T..Q..P..P', 'I..E..U..S..L', 'E..LUMIERE..A', '...L..N.....N',
    '...ATMOSPHERE', '...T..X.....T', '...I.ZENITH.E', '...O.........',
    '...NEBULEUSE.'
  ].join('');
  const puzzles = vm.runInNewContext('grillesMotsCroises', context);
  const checkCrossings = (puzzle, expected) => {
    const positions = new Map();
    assert.ok(puzzle.mots.length >= 10);
    for (const word of puzzle.mots) {
      for (let i = 0; i < word.mot.length; i++) {
        const row = word.ligne + (word.direction === 'vertical' ? i : 0);
        const column = word.colonne + (word.direction === 'horizontal' ? i : 0);
        assert.ok(row < 13 && column < 13);
        const index = row * 13 + column;
        assert.equal(expected[index], word.mot[i], `${word.mot} at ${row},${column}`);
        positions.set(index, (positions.get(index) || 0) + 1);
      }
    }
    for (const word of puzzle.mots) {
      assert.ok([...word.mot].some((_, i) => {
        const row = word.ligne + (word.direction === 'vertical' ? i : 0);
        const column = word.colonne + (word.direction === 'horizontal' ? i : 0);
        return positions.get(row * 13 + column) > 1;
      }), `${word.mot} should cross another word`);
    }
  };
  checkCrossings(puzzles[0], solution);
  cells.forEach((cell, index) => {
    const input = cell.children.find(node => node.tagName === 'input');
    assert.equal(Boolean(input), solution[index] !== '.');
    if (input) input.value = solution[index];
  });
  const first = cells[0].children.find(node => node.tagName === 'input');
  first.value = 'é';
  first.handlers.input();
  assert.equal(first.value, 'E');
  context.verifierMotsCroises();
  assert.match(element('crossword-status').textContent, /réessayer/);
  first.value = 'G';
  context.initialiserMotsCroises();
  assert.equal(element('crossword-grid').children, cells);
  context.verifierMotsCroises();
  assert.match(element('crossword-status').textContent, /Bravo/);
  context.nouveauxMotsCroises();
  const next = element('crossword-grid').children;
  assert.match(element('crossword-theme').textContent, /patrimoine/);
  assert.ok(next.every(cell => cell.children.filter(node => node.tagName === 'input').every(input => input.value === '')));
  const nextSolution = [
    '..........A..', '....D...H.R..', 'MEMOIRE.E.C..', '....C...R.H.A',
    '....TRADITION', '....I...T.V.T', '.TEMOIGNAGE.I', '....N...G.S.Q',
    'CHRONIQUE...U', '....A.......A', 'PATRIMOINE..I', '....R.......R',
    '...GENEALOGIE'
  ].join('');
  checkCrossings(puzzles[1], nextSolution);
  next.forEach((cell, index) => {
    const input = cell.children.find(node => node.tagName === 'input');
    assert.equal(Boolean(input), nextSolution[index] !== '.');
    if (input) input.value = nextSolution[index];
  });
  context.verifierMotsCroises();
  assert.match(element('crossword-status').textContent, /Bravo/);
});

test('birthday form submits the birth date and keeps it when saving fails', async () => {
  let handler;
  let resetCount = 0;
  let refreshCount = 0;
  let fail = false;
  let submitted;
  const nodes = {
    'birthday-form': { addEventListener: (_, fn) => { handler = fn; }, reset: () => { resetCount++; }, querySelector: () => birthdayButton },
    'birthday-name': { value: 'Alice' },
    'birthday-date': { value: '1950-02-28' },
    'birthday-calendar-details': { open: true },
    'birthday-picker-year': { disabled: false },
    'birthday-view-date': { hidden: true },
    'birthday-message': { textContent: '', dataset: {} }
  };
  const birthdayButton = { disabled: false };
  const context = {
    calendarRevision: 0, calendarSessionRevision: 0, uncertainBirthday: null, birthdayDraftRevision: 0,
    document: { getElementById: id => nodes[id] },
    planningRequest: async (url, options) => {
      submitted = { url, options };
      if (fail) throw new Error('Erreur de sauvegarde');
      return { id: 'saved' };
    },
    definirMessageFormulaireAgenda: (element, text) => { element.textContent = text; },
    afficherErreurFormulaireAgenda: (element, error, fallback) => { element.textContent = error.message || fallback; },
    chargerCalendrier: () => { refreshCount++; },
    actualiserJourAnniversaire() {}
  };
  vm.runInNewContext(extract("        document.getElementById('birthday-form').addEventListener('submit'", "        document.getElementById('planning-next-day')"), context);
  await handler({ preventDefault() {} });
  assert.equal(submitted.url, '/api/agenda/birthdays');
  assert.equal(submitted.options.body.name, 'Alice');
  assert.equal(submitted.options.body.birthDate, '1950-02-28');
  assert.equal(resetCount, 1);
  assert.equal(refreshCount, 1);
  fail = true;
  await handler({ preventDefault() {} });
  assert.equal(nodes['birthday-message'].textContent, 'Erreur de sauvegarde');
  assert.equal(resetCount, 1);
});

test('senior settings remain accessible from navigation and the association shortcut', () => {
  const dashboard = extract('<div id="main-app-senior"', '<!-- 👨‍👩‍👧 2. INTERFACE AIDANT -->');
  assert.match(dashboard, /ouvrirGestionAssociations\(\)/);
  assert.match(source, /<button id="nav-settings"[^>]*onclick="switchScreen\('settings'\)"/);
});

test('next appointment displays Paris time, handles empty and failed loads, and ignores stale responses', async () => {
  const text = { textContent: '' };
  const readButton = { remove() {} };
  const readButtons = [];
  text.after = button => readButtons.push(button);
  let response = { events: [{ title: 'Médecin', scheduledAt: '2026-03-29T08:30:00Z' }] };
  let resolveRequest;
  const context = {
    connectedUser: { id: 'senior', role: 'senior' },
    nextVisitLoadId: 0, nextVisitEvent: null, nextVisitMessage: '',
    document: { getElementById: id => id === 'senior-next-visit-read' ? readButton : text },
    window: { generationLiaisonTranslate: value => value, generationLiaisonLocale: () => 'fr-FR',
      generationLiaisonFormatDate: (date, options) => new Intl.DateTimeFormat('fr-FR', options).format(date) },
    createReadAloudButton: (label, ariaLabel) => ({ label, ariaLabel }),
    stopReadAloud() {},
    planningRequest: async path => {
      assert.equal(path, '/api/planning/calendar?next=1');
      if (response instanceof Error) throw response;
      if (response === null) return new Promise(resolve => { resolveRequest = resolve; });
      return response;
    },
    console: { error() {} }, Intl, Date
  };
  vm.runInNewContext(
    `${extract('    function afficherProchainRendezVous()', '    function renderCalendar()')}\n` +
    'globalThis.loadNext = chargerProchainRendezVous;', context
  );
  await context.loadNext();
  assert.match(text.textContent, /29 mars 2026/);
  assert.match(text.textContent, /10:30.*Médecin/);
  context.connectedUser.agendaTimeZone = 'America/New_York';
  await context.loadNext();
  assert.match(text.textContent, /04:30.*Médecin/);
  response = { events: [] };
  await context.loadNext();
  assert.equal(text.textContent, 'Aucun rendez-vous à venir.');
  response = new Error('offline');
  await context.loadNext();
  assert.equal(text.textContent, 'Impossible de charger le prochain rendez-vous.');
  response = null;
  const old = context.loadNext();
  context.connectedUser = null;
  resolveRequest({ events: [{ title: 'Ancien compte', scheduledAt: '2026-03-29T08:30:00Z' }] });
  await old;
  assert.equal(text.textContent, 'Impossible de charger le prochain rendez-vous.');
  assert.equal(readButtons.length, 2);
  assert.equal(readButtons[0].ariaLabel, 'Écouter le rendez-vous');
});

test('companionship and daily services have one control each on the senior home', () => {
  const tiles = extract('<div id="screen-more"', '<!-- 👨‍👩‍👧 2. INTERFACE AIDANT -->');
  const dashboard = extract('<div id="main-app-senior"', '<!-- 👨‍👩‍👧 2. INTERFACE AIDANT -->');
  assert.doesNotMatch(tiles, /ouvrirSectionSenior/);
  for (const label of ['Mon assistant personnel Lia (version payante)', 'Contacter l’équipe', 'Services du quotidien']) {
    assert.equal(dashboard.split(label).length - 1, 1, label);
  }
  assert.match(dashboard, /<summary><span class="tile-icon"[^>]*>🤝<\/span>Mon assistant personnel Lia \(version payante\)<\/summary>/);
  assert.match(dashboard, /<summary><span class="tile-icon"[^>]*>🏠<\/span><span>Services du quotidien<\/span><\/summary>/);
  assert.match(tiles, /switchScreen\('directory'\)/);
  assert.doesNotMatch(tiles, /Mon agenda/);
  assert.doesNotMatch(dashboard, /Voir l’agenda/);
});

test('senior feature sections retain their content and can open programmatically', () => {
  assert.match(source, /id="senior-louis-chat-unavailable"[^>]*hidden/);
  assert.match(source, /id="senior-louis-generative-controls" hidden/);
  assert.match(source, /id="senior-louis-send" disabled hidden/);
  assert.match(source, /result\.generativeChatAvailable === true/);
  for (const [id, content] of [
    ['senior-following-details', 'senior-live-following'],
    ['senior-note-details', 'senior-person-note-form'],
    ['senior-assistant-details', 'assistant-handoff-button'],
    ['senior-services-details', 'senior-service-area']
  ]) {
    const start = source.search(new RegExp(`<details class="senior-disclosure(?: senior-tab-disclosure)?" id="${id}">`));
    const end = source.indexOf(`id="${content}"`, start);
    assert.ok(start >= 0 && end > start, `${id} must contain ${content}`);
    assert.match(source.slice(start, end), /<summary><span class="tile-icon"/);
  }
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { open: false, scrollIntoView() { this.scrolled = true; } });
    return elements.get(id);
  };
  const context = { document: { getElementById: element } };
  vm.runInNewContext(
    `${extract('    function ouvrirSectionSenior(detailsId, targetId)', '    function switchScreen(')}\n` +
    'globalThis.openSection = ouvrirSectionSenior;', context
  );
  assert.match(source, /<summary><span class="tile-icon"[^>]*>💬<\/span><span>Envoyer à l’équipe<\/span><\/summary>/);
  for (const [details, target] of [
    ['senior-services-details', 'senior-service-area'],
    ['senior-assistant-details', 'assistant-chat-panel']
  ]) {
    context.openSection(details, target);
    assert.equal(element(details).open, true);
    assert.equal(element(target).scrolled, true);
  }
});

test('senior chat availability hides OpenAI controls but keeps local assistance available', () => {
  assert.match(source, /<summary>Réglages personnels de Lia \(Premium\)<\/summary>/);
  assert.match(source, /Lia ne surveille personne, n’appelle pas les secours et ne remplace pas un professionnel/);
  const seniorForm = extract('<form id="senior-louis-form"', '</form>');
  const generativeControlsEnd = seniorForm.indexOf('</div>', seniorForm.indexOf('id="senior-louis-generative-controls"'));
  const taskPreparation = seniorForm.indexOf('onclick="ouvrirPreparationTacheLouis()"');
  const teamHandoff = seniorForm.indexOf('id="assistant-handoff-button"');
  assert.ok(generativeControlsEnd >= 0 && taskPreparation > generativeControlsEnd);
  assert.ok(teamHandoff > generativeControlsEnd);
  const elements = new Map([
    ['senior-louis-chat-unavailable', { hidden: true }],
    ['senior-louis-generative-controls', { hidden: true }],
    ['senior-louis-send', { hidden: false, disabled: false }],
    ['senior-louis-share-today', { checked: true }],
    ['senior-louis-web-search', { checked: true }]
  ]);
  const context = {
    document: { getElementById: id => elements.get(id) || null },
    window: { generationLiaisonTranslate: value => value }
  };
  vm.runInNewContext(
    `${extract('    function actualiserDisponibiliteChatSenior(available)', '    async function chargerProfilLouis(prefix)')}\n` +
    'globalThis.updateAvailability = actualiserDisponibiliteChatSenior;',
    context
  );
  context.updateAvailability(false);
  assert.equal(elements.get('senior-louis-chat-unavailable').hidden, false);
  assert.equal(elements.get('senior-louis-generative-controls').hidden, true);
  assert.equal(elements.get('senior-louis-send').hidden, true);
  assert.equal(elements.get('senior-louis-send').disabled, true);
  assert.equal(elements.get('senior-louis-share-today').checked, false);
  assert.equal(elements.get('senior-louis-web-search').checked, false);
  context.updateAvailability(true);
  assert.equal(elements.get('senior-louis-chat-unavailable').hidden, true);
  assert.equal(elements.get('senior-louis-generative-controls').hidden, false);
  assert.equal(elements.get('senior-louis-send').hidden, false);
});

test('emergency and passport appear at the end of the senior home', () => {
  const dashboard = extract('<div id="main-app-senior"', '<!-- 👨‍👩‍👧 2. INTERFACE AIDANT -->');
  const order = ['Livraison de repas', 'id="wellbeing-checkin-details"',
    'id="senior-assistant-details"', 'onclick="ouvrirVisioSenior()"', 'id="senior-discovery-card"',
    'id="senior-more-button"', 'id="senior-pro-button"',
    'class="form-card emergency-call-card"', 'id="senior-passport-section"'].map(item => dashboard.indexOf(item));
  assert.ok(order.every((position, index) => position >= 0 && (index === 0 || order[index - 1] < position)));
  assert.equal(dashboard.split('id="senior-assistant-details"').length - 1, 1);
  assert.equal(dashboard.split('id="wellbeing-checkin-details"').length - 1, 1);
});

test('sharing consent management is removed from the senior home but available in settings', () => {
  const dashboard = extract('<div id="main-app-senior"', '<!-- 👨‍👩‍👧 2. INTERFACE AIDANT -->');
  const settings = extract('<div id="screen-settings"', '<div id="screen-agenda"');
  assert.doesNotMatch(dashboard, /senior-sharing-consents|senior-consents-details/);
  assert.match(settings, /<details class="senior-tab-disclosure" id="senior-consents-details">[\s\S]*?id="senior-sharing-consents"/);
});

test('senior professional sections use consistent closed tabs and retain their controls', () => {
  const professional = extract('<div id="screen-senior-pro"', '<!-- 👨‍👩‍👧 2. INTERFACE AIDANT -->');
  assert.doesNotMatch(professional, /<h1>Pro<\/h1>\s*<summary>/);
  for (const [id, control] of [
    ['senior-services-details', 'senior-service-area'],
    ['senior-following-details', 'senior-live-following'],
    ['senior-note-details', 'senior-person-note-form'],
    ['senior-tasks-details', 'senior-tasks-form'],
    ['senior-history-details', 'senior-history-list']
  ]) {
    const start = professional.search(new RegExp(`<details class="[^"]*senior-tab-disclosure[^"]*" id="${id}"`));
    const end = professional.indexOf(`id="${control}"`, start);
    assert.ok(start >= 0 && end > start, `${id} must retain ${control}`);
    assert.match(professional.slice(start, end), /<summary><span class="tile-icon"/);
    assert.doesNotMatch(professional.slice(start, professional.indexOf('>', start)), /\sopen(?:\s|>)/);
  }
  assert.match(professional, /<section class="form-card" id="senior-pro-directory-action">\s*<button[^>]*onclick="switchScreen\('directory'\)"/);
  assert.match(source, /#senior-pro-directory-action > \.action-tile\s*\{[^}]*width:\s*100%;[^}]*padding:\s*14px 18px;/);
  assert.match(professional, /data-help-for="#senior-services-details > summary"/);
  assert.match(professional, /data-help-for="#senior-following-details > summary"/);
  assert.match(source, /#screen-senior-pro \.senior-explanation\[data-help-enhanced\] > summary\s*\{\s*display:\s*none;/);
  assert.match(source, /@media \(hover: none\) \{[\s\S]*?#screen-senior-pro \.senior-explanation\[data-help-enhanced\] > summary::before\s*\{\s*content:\s*'\?';/);
});

test('senior tabs retain controls and results', () => {
  const agenda = extract('<div id="screen-agenda"', '<div id="screen-directory"');
  const directory = extract('<div id="screen-directory"', '<div id="screen-contacts"');
  const contacts = extract('<div id="screen-contacts"', '<div id="screen-video-call"');
  assert.match(agenda, /<details class="senior-tab-disclosure">[\s\S]*?id="personal-event-form"/);
  assert.match(agenda, /id="calendar-grid"/);
  assert.match(directory, /<details class="senior-tab-disclosure"[^>]*>\s*<summary>[\s\S]*?Chercher un professionnel<\/summary>[\s\S]*?id="directory-search-form"[\s\S]*?id="directory-results"[\s\S]*?<\/details>/);
  assert.match(directory, /<details class="senior-tab-disclosure">\s*<summary>[\s\S]*?Annuaire partagé<\/summary>[\s\S]*?id="shared-directory-refresh"[\s\S]*?id="shared-directory-results"[\s\S]*?<\/details>/);
  assert.match(directory, /<details class="senior-tab-disclosure" id="directory-requester-bookings-details">\s*<summary>[\s\S]*?Mes demandes de rendez-vous[\s\S]*?<\/summary>[\s\S]*?id="directory-requester-bookings"[\s\S]*?<\/details>/);
  assert.equal((directory.match(/<details class="senior-tab-disclosure"[^>]*>/g) || []).length, 3);
  assert.match(source, /#screen-directory \.senior-tab-disclosure > summary,[\s\S]*?display:\s*flex;/);
  assert.match(contacts, /<details class="senior-tab-disclosure" id="contacts-add-details">[\s\S]*?id="add-app-contact-form"[\s\S]*?<\/details>[\s\S]*?<details class="senior-tab-disclosure">[\s\S]*?id="contacts-list"[\s\S]*?<\/details>/);
  assert.match(contacts, /id="senior-key-contacts-section" hidden>[\s\S]*?id="senior-key-contacts-details"[\s\S]*?id="senior-key-contacts-list"/);
  assert.match(contacts, /Vos fiches de contacts sont privées\./);
  assert.match(agenda, /<details class="senior-tab-disclosure" id="agenda-calendar-details">[\s\S]*?id="calendar-selected-day"[\s\S]*?<\/details>/);
  assert.match(agenda, /<details class="senior-tab-disclosure">[\s\S]*?Modifications depuis Google<\/summary>[\s\S]*?id="calendar-google-requests"[\s\S]*?<\/details>/);
  for (const role of ['senior', 'aidant', 'pro']) {
    const today = extract(`<div id="home-informations-${role}"`, role === 'senior' ? '<section class="form-card" id="senior-home-links"' : role === 'aidant' ? '<section class="form-card" id="aidant-home-links"' : '<section class="form-card" id="pro-workspace-information"');
    assert.match(today, new RegExp(`id="notifications-${role}"`));
    assert.match(source, new RegExp(`<details class="senior-tab-disclosure" id="message-details-${role}">[\\s\\S]*?id="message-form-${role}"[\\s\\S]*?<\\/details>`));
  }
});

test('professional sections and settings retain their controls in closed tabs', () => {
  const professional = extract('<div id="screen-pro"', '<div id="screen-messages"');
  const settings = extract('<div id="screen-settings"', '<div id="screen-agenda"');
  for (const [label, control] of [
    ['Demandes et propositions de rendez-vous', 'directory-professional-bookings'],
    ['Agenda des services du quotidien', 'pro-service-planning'],
    ['Coordination de l’équipe', 'member-form']
  ]) {
    assert.match(professional, new RegExp(`<details class="senior-tab-disclosure"[^>]*>\\s*<summary>[^<]*<span[^>]*>[^<]*<\\/span>${label}[\\s\\S]*?<\\/summary>[\\s\\S]*?id="${control}"`));
  }
  for (const [section, label, control] of [
    ['settings-senior-display', 'Réglages d’affichage', 'temporairement indisponible'],
    ['notification-settings-pro', 'Mes préférences de notification', 'notification-preferences-form'],
    ['calendar-google-settings', 'Synchronisation du planning avec Google', 'calendar-google-sync-toggle'],
    ['directory-profile-panel', 'Annuaire national et rendez-vous', 'directory-profile-form'],
    ['professional-location-card', 'Mon point de départ et mon rayon d’intervention', 'professional-location-form']
  ]) {
    const start = settings.indexOf(`id="${section}"`);
    const end = settings.indexOf('</section>', start);
    const card = settings.slice(start, end);
    assert.match(card, new RegExp(`<details class="senior-tab-disclosure">\\s*<summary>[\\s\\S]*?${label}<\\/summary>`));
    assert.ok(card.includes(control));
  }
});

test('agenda shows the selected day and keeps explanations and Google controls available', () => {
  const agenda = extract('<div id="screen-agenda"', '<div id="screen-directory"');
  assert.match(agenda, /id="calendar-day"[^>]*aria-pressed="true"/);
  assert.ok(agenda.indexOf('id="calendar-selected-day"') < agenda.indexOf('Explications sur l’agenda'));
  assert.ok(agenda.indexOf('id="calendar-selected-day"') >= 0);
  const settings = extract('<div id="screen-settings"', '<div id="screen-agenda"');
  assert.match(settings, /id="calendar-google-settings"/);
  assert.doesNotMatch(agenda, /id="calendar-google-settings"/);
  assert.match(agenda, /<details class="senior-disclosure senior-explanation" data-help-for="#calendar-today">\s*<summary>Explications sur l’agenda<\/summary>[\s\S]*?chevauche/);
  assert.match(settings, /<summary>Explications<\/summary>[\s\S]*?la mise en pause ne supprime pas/i);
  assert.match(settings, /id="calendar-google-sync-toggle"/);
  assert.match(agenda, /id="calendar-google-requests"/);
});

test('day view displays only the selected day and preserves week and month views', () => {
  const elements = new Map();
  const node = tag => ({
    tag, children: [], attrs: {}, dataset: {}, hidden: false, listeners: {}, classList: { add() {} },
    replaceChildren(...items) { this.children = items; },
    append(...items) { this.children.push(...items); },
    setAttribute(name, value) { this.attrs[name] = value; },
    addEventListener(name, listener) { this.listeners[name] = listener; }
  });
  const element = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  const context = {
    calendarDate: '2026-03-29',
    calendarView: 'day', calendarSessionRevision: 0, calendarPendingDeletions: new Map(), calendarUncertainDeletions: new Map(),
    calendarEvents: [
      { kind: 'personal', id: 'personal', title: 'Médecin', scheduledAt: '2026-03-29T08:00:00Z', durationMinutes: 30 },
      { kind: 'directory', title: 'En attente', status: 'pending', scheduledAt: '2026-03-29T10:00:00Z', durationMinutes: 30 },
      { kind: 'visit', title: 'Autre jour', scheduledAt: '2026-03-28T08:30:00Z', durationMinutes: 30 }
    ],
    connectedUser: { role: 'senior' },
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR',
      generationLiaisonFormatDate: (date, options, locale) => new Intl.DateTimeFormat(locale || 'fr-FR', options).format(date) },
    stopReadAloud() {},
    createReadAloudButton: (text, ariaLabel) => ({ tag: 'button', textContent: text, ariaLabel }),
    document: { getElementById: element, createElement: node },
    makeTextElement: (tag, text, className) => ({ tag, textContent: text, className }),
    Date, Intl
  };
  vm.runInNewContext(
    `${extract('    function dateInputValue(date)', '    async function chargerPartagesAgenda(')}\n` +
    'globalThis.render = renderCalendar; globalThis.setView = definirVueCalendrier; globalThis.today = () => calendarEventDate(new Date());', context
  );
  context.setView('day');
  element('calendar-title').dataset.agendaFormTranslation = 'Agenda';
  context.render();
  assert.equal(element('calendar-title').dataset.agendaFormTranslation, undefined);
  assert.equal(element('calendar-scroll').hidden, true);
  assert.equal(element('calendar-week-summary').hidden, true);
  assert.match(element('calendar-title').textContent, /29 mars 2026/);
  const details = element('calendar-selected-day').children;
  assert.equal(details.filter(item => item.tag === 'p').length, 2);
  assert.equal(details.filter(item => item.tag === 'button').length, 3);
  assert.ok(details.some(item => item.textContent?.includes('Médecin')));
  assert.ok(details.some(item => item.textContent?.includes('en attente')));
  assert.ok(details.some(item => item.textContent === 'Supprimer ce rendez-vous'));
  assert.ok(details.every(item => !item.textContent?.includes('Autre jour')));
  assert.equal(element('calendar-day').attrs['aria-pressed'], 'true');
  context.calendarEvents = [];
  context.render();
  assert.ok(element('calendar-selected-day').children.some(item => item.textContent === 'Aucun rendez-vous pour cette date.'));
  context.setView('week');
  context.render();
  assert.equal(element('calendar-scroll').hidden, false);
  assert.equal(element('calendar-grid').children.length, 14);
  assert.equal(element('calendar-week').attrs['aria-pressed'], 'true');
  assert.equal(element('calendar-week-summary').hidden, false);
  assert.ok(element('calendar-week-summary-content').children.some(item =>
    item.textContent === 'Aucun rendez-vous pour cette semaine.'));
  context.setView('month');
  context.render();
  assert.equal(element('calendar-week-summary').hidden, true);
  assert.equal(element('calendar-month').attrs['aria-pressed'], 'true');
  assert.equal(element('calendar-grid').children.length, 49);
  context.calendarDate = '2026-03-14';
  context.render();
  assert.equal(element('calendar-grid').children.length, 49);
  context.calendarDate = context.today();
  context.render();
  let dateCells = element('calendar-grid').children.slice(7);
  assert.equal(dateCells.filter(cell => cell.attrs['aria-current'] === 'date').length, 1);
  assert.equal(dateCells.find(cell => cell.attrs['aria-current'] === 'date').attrs['aria-pressed'], 'true');
  assert.equal(dateCells.every(cell => cell.tag === 'button'), true);
  assert.equal(element('calendar-selected-day').attrs['data-today'], 'true');
  const otherDay = new Date(`${context.calendarDate}T12:00:00Z`);
  const originalMonth = otherDay.getUTCMonth();
  otherDay.setUTCDate(otherDay.getUTCDate() + 1);
  if (otherDay.getUTCMonth() !== originalMonth) otherDay.setUTCDate(otherDay.getUTCDate() - 2);
  const otherDayValue = otherDay.toISOString().slice(0, 10);
  dateCells.find(cell => cell.dataset.calendarDay === otherDayValue).listeners.click();
  assert.equal(context.calendarDate, otherDayValue);
  dateCells = element('calendar-grid').children.slice(7);
  assert.equal(dateCells.find(cell => cell.attrs['aria-current'] === 'date').attrs['aria-pressed'], 'false');
  assert.equal(element('calendar-selected-day').attrs['data-today'], 'false');
  context.setView('day');
  context.calendarDate = context.today();
  context.render();
  assert.match(element('calendar-title').textContent, /^Aujourd’hui ·/);
  assert.equal(element('calendar-selected-day').attrs['data-today'], 'true');
});

test('weekly summary orders authorized events by Paris day and time', () => {
  const elements = new Map();
  const node = () => ({
    children: [], attrs: {}, dataset: {}, hidden: false, classList: { add() {} },
    replaceChildren(...items) { this.children = items; },
    append(...items) { this.children.push(...items); },
    setAttribute(name, value) { this.attrs[name] = value; },
    addEventListener() {}
  });
  const element = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  const context = {
    calendarDate: '2026-03-29', calendarView: 'week', calendarSessionRevision: 0, calendarPendingDeletions: new Map(), calendarUncertainDeletions: new Map(),
    calendarEvents: [
      { kind: 'visit', title: 'Dernier', scheduledAt: '2026-03-29T10:00:00Z', durationMinutes: 30 },
      { kind: 'directory', title: 'À confirmer', status: 'pending', scheduledAt: '2026-03-29T08:00:00Z', durationMinutes: 30 },
      { kind: 'personal', title: 'Minuit', scheduledAt: '2026-03-28T23:30:00Z', durationMinutes: 60 },
      { kind: 'visit', title: 'Hors semaine', scheduledAt: '2026-03-29T22:00:00Z', durationMinutes: 30 }
    ],
    connectedUser: { role: 'senior' },
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR',
      generationLiaisonFormatDate: (date, options, locale) => new Intl.DateTimeFormat(locale || 'fr-FR', options).format(date) },
    stopReadAloud() {},
    createReadAloudButton: (text, ariaLabel) => ({ tag: 'button', textContent: text, ariaLabel }),
    document: { getElementById: element, createElement: node },
    makeTextElement: (tag, text, className) => ({ tag, textContent: text, className }),
    Date, Intl
  };
  vm.runInNewContext(
    `${extract('    function dateInputValue(date)', '    async function chargerPartagesAgenda(')}\n` +
    'globalThis.render = renderCalendar;', context
  );
  context.render();
  const children = element('calendar-week-summary-content').children;
  assert.equal(element('calendar-week-summary').hidden, false);
  assert.equal(children.filter(item => item.tag === 'button').length, 3);
  assert.match(children[0].textContent, /dimanche 29 mars/);
  const appointmentLabels = children.filter(item => item.tag === 'p');
  assert.match(appointmentLabels[0].textContent, /00:30.*Minuit/);
  assert.match(appointmentLabels[1].textContent, /10:00.*À confirmer.*en attente/);
  assert.match(appointmentLabels[2].textContent, /12:00.*Dernier/);
  assert.ok(children.every(item => !item.textContent?.includes('Hors semaine')));
});

test('weekly summary is cleared while the agenda reloads and remains hidden on failure', async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      hidden: false, textContent: '', dataset: {}, children: ['Ancien rendez-vous'],
      replaceChildren() { this.children = []; }
    });
    return elements.get(id);
  };
  let rejectRequest;
  const context = {
    connectedUser: { id: 'senior' }, calendarDate: '2026-12-31',
    calendarView: 'week', calendarLoadId: 0,
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: (message, fallback) => message || fallback },
    document: { getElementById: element },
    planningRequest: () => new Promise((resolve, reject) => { rejectRequest = reject; }),
    Date
  };
  vm.runInNewContext(
    `${extract('    function dateInputValue(date)', '    function dateTimeInputValue(date)')}\n` +
    `${extract('    function calendarBounds()', '    function calendarEventDate(')}\n` +
    `${extract('    async function chargerCalendrier()', '    async function chargerModificationsGoogle()')}\n` +
    'globalThis.loadCalendar = chargerCalendrier;', context
  );
  const loading = context.loadCalendar();
  assert.equal(element('calendar-title').textContent, 'Agenda');
  assert.equal(element('calendar-title').dataset.agendaFormTranslation, 'Agenda');
  assert.equal(element('calendar-week-summary').hidden, true);
  assert.deepEqual(element('calendar-week-summary-content').children, []);
  rejectRequest(new Error('Connexion indisponible'));
  await loading;
  assert.equal(element('calendar-title').textContent, 'Agenda');
  assert.equal(element('calendar-week-summary').hidden, true);
  assert.equal(element('calendar-message').textContent, 'Connexion indisponible');
});

test('calendar arrows move by day, week or month across date boundaries', () => {
  const context = { calendarDate: '2026-12-31', calendarView: 'day', chargerCalendrier() {}, Date };
  vm.runInNewContext(
    `${extract('    function dateInputValue(date)', '    function dateTimeInputValue(date)')}\n` +
    `${extract('    function decalerCalendrier(offset)', '    function updatePlanningDateTitle()')}\n` +
    'globalThis.move = decalerCalendrier;', context
  );
  context.move(1);
  assert.equal(context.calendarDate, '2027-01-01');
  context.calendarView = 'week';
  context.move(-1);
  assert.equal(context.calendarDate, '2026-12-25');
  context.calendarView = 'month';
  context.calendarDate = '2026-01-31';
  context.move(1);
  assert.equal(context.calendarDate, '2026-02-28');
});

test('a new day re-enables the senior check-in form', () => {
  const elements = {
    'wellbeing-checkin-form': { hidden: true },
    'wellbeing-checkin-submit': { disabled: true },
    'wellbeing-checkin-result': { hidden: false, replaceChildren() {} },
    'wellbeing-safety-result': { replaceChildren() {} }
  };
  const context = {
    document: { getElementById: id => elements[id] },
    wellbeingSafetyTimer: null
  };
  vm.runInNewContext(
    `${extract('    function afficherCheckinBienEtre(checkin)', '    function afficherSuiviSecuriteBienEtre')}\n` +
    'globalThis.showCheckin = afficherCheckinBienEtre;', context
  );
  context.showCheckin(null);
  assert.equal(elements['wellbeing-checkin-form'].hidden, false);
  assert.equal(elements['wellbeing-checkin-submit'].disabled, false);
  assert.equal(elements['wellbeing-checkin-result'].hidden, true);
});

test('wellbeing replies are labelled as indicative and include a clear medical disclaimer', () => {
  const node = () => ({
    hidden: false, textContent: '', children: [],
    replaceChildren() { this.children = []; },
    append(...items) { this.children.push(...items); },
    setAttribute() {}
  });
  const elements = {
    'wellbeing-checkin-form': { hidden: false },
    'wellbeing-checkin-submit': { disabled: false },
    'wellbeing-checkin-result': node(),
    'wellbeing-safety-result': node()
  };
  const context = {
    document: { getElementById: id => elements[id], createElement: node },
    wellbeingSafetyTimer: null,
    window: { generationLiaisonTranslate: text => text },
    makeTextElement: (tag, text = '') => Object.assign(node(), { tagName: tag, textContent: text }),
    afficherSuiviSecuriteBienEtre() {}
  };
  vm.runInNewContext(
    `${extract('    function afficherCheckinBienEtre(checkin)', '    function afficherSuiviSecuriteBienEtre')}\n` +
    'globalThis.showCheckin = afficherCheckinBienEtre;', context
  );
  context.showCheckin({ response: 'Je me sens bien.', assistantReply: 'Merci de me l’avoir dit.' });
  const displayedText = elements['wellbeing-checkin-result'].children.map(child => child.textContent);
  assert.ok(displayedText.includes('Réponse indicative de votre assistant IA'));
  const disclaimerIndex = displayedText.indexOf('Lia peut se tromper. Ce texte ne constitue pas un diagnostic ni un avis médical. Si vous avez une question de santé, vous pourriez demander l’avis d’un professionnel.');
  const replyIndex = displayedText.indexOf('Merci de me l’avoir dit.');
  assert.ok(disclaimerIndex >= 0);
  assert.ok(replyIndex > disclaimerIndex);
});

test('mood choices open the appropriate question without sending or losing text', () => {
  const choices = ['bien', 'moyen', 'mal'].map(value => ({
    dataset: { wellbeingMood: value }, setAttribute(name, value) { this[name] = value; }
  }));
  const elements = {
    'wellbeing-mood-prompt': {},
    'wellbeing-mood-status': {},
    'wellbeing-checkin-response': { value: 'Mon message', required: true },
    'wellbeing-checkin-details': { open: false }
  };
  const context = {
    connectedUser: { id: 'alice', role: 'senior' },
    wellbeingLoadedDate: 'today', currentWellbeingCheckin: null, humeurBienEtre: null,
    dateCheckinBienEtre: () => 'today',
    window: { generationLiaisonTranslate: text => text },
    document: {
      getElementById: id => elements[id],
      querySelectorAll: () => choices
    },
    planningRequest() { throw new Error('A mood choice must not send anything'); }
  };
  vm.runInNewContext(
    `${extract('    const humeursBienEtre = {', '    function afficherCheckinBienEtre(checkin)')}\n` +
    'globalThis.choose = choisirHumeurBienEtre;', context
  );
  for (const [value, expected] of [['bien', /bien/], ['moyen', /préciser/], ['mal', /15 ou le 112/]]) {
    context.choose(value);
    assert.match(elements['wellbeing-mood-prompt'].textContent, expected);
    assert.equal(elements['wellbeing-checkin-response'].value, 'Mon message');
    assert.equal(elements['wellbeing-checkin-response'].required, false);
    assert.equal(elements['wellbeing-checkin-details'].open, true);
    assert.equal(choices.find(choice => choice.dataset.wellbeingMood === value)['aria-pressed'], 'true');
  }
  context.currentWellbeingCheckin = { id: 'already-saved' };
  context.choose('bien');
  assert.match(elements['wellbeing-mood-prompt'].textContent, /15 ou le 112/);
});

test('mood is submitted only on confirmation, with the optional text', async () => {
  let submit;
  const requests = [];
  const elements = {
    'wellbeing-checkin-form': { addEventListener: (name, fn) => { submit = fn; } },
    'wellbeing-checkin-response': { value: 'Je suis fatiguée.' },
    'wellbeing-checkin-submit': { disabled: false },
    'wellbeing-checkin-status': {},
    'wellbeing-share-confirmation': { checked: false }
  };
  const context = {
    document: { getElementById: id => elements[id], querySelectorAll: () => [] },
    connectedUser: { id: 'alice', role: 'senior' },
    wellbeingLoadedDate: 'today', wellbeingLoadId: 1, currentWellbeingCheckin: null,
    humeurBienEtre: 'moyen', humeursBienEtre: { moyen: { message: 'Je me sens moyennement bien.' } },
    dateCheckinBienEtre: () => 'today',
    planningRequest: async (url, options) => {
      requests.push({ url, options });
      return { checkin: { response: options.body.message }, sharedWithCount: 0 };
    },
    afficherCheckinBienEtre: checkin => { context.currentWellbeingCheckin = checkin; },
    window: { generationLiaisonTranslate: text => text, generationLiaisonLocale: () => 'fr-FR' }
  };
  vm.runInNewContext(extract("    document.getElementById('wellbeing-checkin-form').addEventListener('submit'",
    '    async function chargerAssistantConversation()'), context);
  assert.equal(requests.length, 0);
  await submit({ preventDefault() {} });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.body.message, 'Je me sens moyennement bien. Je suis fatiguée.');
  await submit({ preventDefault() {} });
  assert.equal(requests.length, 1);
});

test('uncertain check-in submissions advise checking before retry without losing the draft', async () => {
  let submit;
  const elements = {
    'wellbeing-checkin-form': { addEventListener: (name, fn) => { submit = fn; } },
    'wellbeing-checkin-response': { value: 'Mon texte' },
    'wellbeing-checkin-submit': { disabled: false },
    'wellbeing-checkin-status': {},
    'wellbeing-share-confirmation': { checked: false }
  };
  let failure;
  let requests = 0;
  const context = {
    document: { getElementById: id => elements[id], querySelectorAll: () => [] },
    connectedUser: { id: 'alice', role: 'senior' },
    wellbeingLoadedDate: 'today', wellbeingLoadId: 1, currentWellbeingCheckin: null,
    humeurBienEtre: null, humeursBienEtre: {},
    dateCheckinBienEtre: () => 'today',
    planningRequest: async () => { requests++; throw failure; },
    window: {
      generationLiaisonTranslate: text => text,
      generationLiaisonTranslateError: message => message,
      generationLiaisonLocale: () => 'fr-FR'
    }
  };
  vm.runInNewContext(extract("    document.getElementById('wellbeing-checkin-form').addEventListener('submit'",
    '    async function chargerAssistantConversation()'), context);
  for (const status of [undefined, 409, 502]) {
    failure = Object.assign(new Error('Échec'), { status });
    await submit({ preventDefault() {} });
    assert.match(elements['wellbeing-checkin-status'].textContent, /peut-être été enregistrée.*avant de réessayer.*secours locaux/);
    assert.equal(elements['wellbeing-checkin-response'].value, 'Mon texte');
    assert.equal(elements['wellbeing-checkin-submit'].disabled, false);
  }
  assert.equal(requests, 3);
  failure = Object.assign(new Error('Saisie incorrecte'), { status: 400 });
  await submit({ preventDefault() {} });
  assert.equal(elements['wellbeing-checkin-status'].textContent, 'Saisie incorrecte');
  assert.equal(requests, 4);
});

test('check-in loading retries failures and ignores another account’s late response', async () => {
  const choices = [{ disabled: false }, { disabled: false }, { disabled: false }];
  const elements = {
    'wellbeing-checkin-status': {},
    'wellbeing-checkin-retry': { hidden: true },
    'wellbeing-checkin-details': { open: false },
    'wellbeing-checkin-form': { hidden: false },
    'wellbeing-checkin-result': { hidden: false },
    'wellbeing-aidant-contacts': { replaceChildren() {}, append() {} }
  };
  let resolve;
  const context = {
    connectedUser: { id: 'alice', role: 'senior' },
    wellbeingLoadedDate: null, wellbeingLoadId: 0,
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: (message, fallback) => message || fallback },
    document: {
      documentElement: { lang: 'fr' },
      getElementById: id => elements[id],
      querySelectorAll: () => choices
    },
    dateCheckinBienEtre: () => 'today',
    reinitialiserHumeurBienEtre: () => choices.forEach(choice => { choice.disabled = true; }),
    afficherCheckinBienEtre: checkin => { context.shown = checkin; },
    planningRequest: async () => { throw new Error('Chargement impossible'); },
    makeTextElement: () => ({})
  };
  vm.runInNewContext(extract('    async function chargerCheckinBienEtre()', '    async function chargerCheckinsPartages()'), context);
  await context.chargerCheckinBienEtre();
  assert.equal(elements['wellbeing-checkin-retry'].hidden, false);
  assert.equal(elements['wellbeing-checkin-details'].open, true);
  assert.ok(choices.every(choice => choice.disabled));
  assert.equal(elements['wellbeing-checkin-result'].hidden, true);
  context.planningRequest = url => url === '/api/wellbeing/check-in?language=fr'
    ? new Promise(done => { resolve = done; }) : Promise.resolve({ contacts: [] });
  const pending = context.chargerCheckinBienEtre();
  context.connectedUser = { id: 'bob', role: 'senior' };
  resolve({ checkin: { response: 'Privé' } });
  await pending;
  assert.equal(context.shown, undefined);
  assert.equal(context.wellbeingLoadedDate, null);
  context.planningRequest = async url => url === '/api/wellbeing/check-in?language=fr'
    ? { checkin: null } : { contacts: [] };
  await context.chargerCheckinBienEtre();
  assert.equal(context.wellbeingLoadedDate, 'today');
  assert.equal(context.shown, null);
  assert.ok(choices.every(choice => !choice.disabled));
});

test('check-in is collapsed while safety follow-up remains outside the collapsed content', () => {
  const checkin = extract('        <section class="form-card" id="wellbeing-checkin-panel"',
    '        <section class="form-card" id="assistant-chat-panel">');
  assert.match(checkin, /<details class="senior-disclosure" id="wellbeing-checkin-details">/);
  assert.match(checkin, /Le texte envoyé est transmis à OpenAI pour produire un signal indicatif de sécurité/);
  assert.match(checkin, /L’application affiche un message fixe, et non une réponse générée librement par l’IA/);
  assert.match(checkin, /<textarea id="wellbeing-checkin-response" aria-describedby="wellbeing-openai-disclosure"/);
  assert.match(checkin, /Le partage avec les aidants est facultatif et se confirme séparément/);
  assert.match(checkin, /L’IA peut se tromper ou ne pas repérer une situation urgente/);
  assert.match(checkin, /Vérification de bien-être/);
  assert.match(checkin, /data-wellbeing-mood="bien"[^>]*>[\s\S]*?Tout va bien aujourd’hui<\/button>/);
  assert.match(checkin, /Choisir une humeur ne prévient personne/);
  assert.match(checkin, /<\/details>\s*<p id="wellbeing-checkin-status"[^>]*role="status"[^>]*><\/p>\s*<button[^>]*id="wellbeing-checkin-retry"[\s\S]*?<\/button>\s*<div id="wellbeing-safety-result"/);
});

test('safety follow-up is rendered separately from the collapsed check-in', () => {
  const nodes = () => ({ children: [], replaceChildren() { this.children = []; }, append(...items) { this.children.push(...items); }, setAttribute() {}, addEventListener() {} });
  const elements = {
    'wellbeing-checkin-form': { hidden: false },
    'wellbeing-checkin-submit': { disabled: false },
    'wellbeing-checkin-result': nodes(),
    'wellbeing-safety-result': nodes()
  };
  const checkin = { safetyConcern: true, safetyCheckStatus: 'awaiting_response', response: 'Bonjour', assistantReply: 'Bonjour' };
  const context = {
    document: { getElementById: id => elements[id], createElement: nodes },
    wellbeingSafetyTimer: null,
    window: { generationLiaisonTranslate: text => text },
    makeTextElement: nodes,
    afficherSuiviSecuriteBienEtre: (container, value) => container.append(value)
  };
  vm.runInNewContext(
    `${extract('    function afficherCheckinBienEtre(checkin)', '    function afficherSuiviSecuriteBienEtre')}\n` +
    'globalThis.showCheckin = afficherCheckinBienEtre;', context
  );
  context.showCheckin(checkin);
  assert.equal(elements['wellbeing-checkin-form'].hidden, true);
  assert.equal(elements['wellbeing-safety-result'].children[0], checkin);
  assert.equal(elements['wellbeing-checkin-result'].children.includes(checkin), false);
  context.showCheckin(null);
  assert.equal(elements['wellbeing-safety-result'].children.length, 0);
});

test('safety actions remain visible outside the closed check-in and retain the response timer', () => {
  const node = () => ({
    children: [], replaceChildren() { this.children = []; },
    append(...items) { this.children.push(...items); },
    setAttribute() {}, addEventListener() {}
  });
  const elements = {
    'wellbeing-checkin-form': { hidden: false },
    'wellbeing-checkin-submit': { disabled: false },
    'wellbeing-checkin-result': node(),
    'wellbeing-safety-result': node()
  };
  let timeout;
  const context = {
    document: { getElementById: id => elements[id], createElement: node },
    window: { setTimeout: (callback, delay) => { timeout = { callback, delay }; return 1; }, clearTimeout() {}, generationLiaisonTranslate: text => text },
    wellbeingSafetyTimer: null,
    makeTextElement: (tag, text) => ({ ...node(), textContent: text }),
    enregistrerReponseSecurite: (id, response) => { context.response = { id, response }; }
  };
  vm.runInNewContext(
    `${extract('    function afficherCheckinBienEtre(checkin)', '    async function enregistrerReponseSecurite')}\n` +
    'globalThis.showCheckin = afficherCheckinBienEtre;', context
  );
  const checkin = { id: 'check-1', response: 'Bonjour', assistantReply: 'Bonjour', safetyConcern: true };
  context.showCheckin({ ...checkin, safetyCheckStatus: 'awaiting_response' });
  assert.equal(elements['wellbeing-safety-result'].children[0].children[2].children.length, 2);
  assert.match(elements['wellbeing-safety-result'].children[0].children[1].textContent,
    /essaiera de prévenir.*notification peut échouer/);
  assert.equal(timeout.delay, 60000);
  timeout.callback();
  assert.equal(context.response.id, 'check-1');
  assert.equal(context.response.response, 'no_response');
  context.showCheckin({ ...checkin, safetyCheckStatus: 'needs_help' });
  assert.equal(elements['wellbeing-safety-result'].children[0].children[2].children.length, 2);
  assert.match(elements['wellbeing-safety-result'].children[0].children[1].textContent, /En France.*Dans un autre pays, contactez les secours locaux/);
  context.showCheckin({ ...checkin, safetyCheckStatus: 'no_response', safetyNotifiedAidants: 2 });
  assert.match(elements['wellbeing-safety-result'].children[0].children[1].textContent, /2 aidant\(s\).*secours locaux/);
  context.showCheckin({ ...checkin, safetyConcern: false });
  assert.equal(elements['wellbeing-safety-result'].children.length, 0);
});

test('a failed safety response does not claim an alert was delivered or retry automatically', async () => {
  const status = {};
  const requests = [];
  const context = {
    currentWellbeingCheckin: { id: 'check-1', safetyCheckStatus: 'awaiting_response' },
    wellbeingSafetyTimer: 1,
    window: { clearTimeout() {} },
    planningRequest: async (url, options) => {
      requests.push({ url, options });
      throw new Error('network');
    },
    texteTraduitBienEtre: (element, text) => { element.textContent = text; }
  };
  vm.runInNewContext(extract('    async function enregistrerReponseSecurite', '    async function chargerCheckinBienEtre'), context);
  await context.enregistrerReponseSecurite('check-1', 'no_response', status);
  assert.equal(requests.length, 1);
  assert.equal(context.wellbeingSafetyTimer, null);
  assert.equal(context.currentWellbeingCheckin.safetyCheckStatus, 'awaiting_response');
  assert.match(status.textContent, /alerte n’a pas pu être confirmée.*Aucun appel.*secours locaux/);

  context.currentWellbeingCheckin = { id: 'other', safetyCheckStatus: 'awaiting_response' };
  status.textContent = 'unchanged';
  await context.enregistrerReponseSecurite('check-1', 'needs_help', status);
  assert.equal(status.textContent, 'unchanged');
});

test('senior shortcuts open the messages page', () => {
  const more = source.indexOf('id="screen-more"');
  const shortcut = source.indexOf('onclick="ouvrirNotifications()"', more);
  const tiles = extract('<div id="screen-more"', '<!-- 👨‍👩‍👧 2. INTERFACE AIDANT -->');
  assert.ok(shortcut > more);
  assert.match(tiles, /<button type="button" class="action-tile" onclick="ouvrirNotifications\(\)"/);
  assert.doesNotMatch(source, /id="home-notification-count-senior"/);
  const dashboard = extract('<div id="main-app-senior"', '<div id="screen-more"');
  assert.match(dashboard, /id="notifications-senior"/);
  assert.doesNotMatch(dashboard, /id="message-form-senior"/);
  const page = extract('<div id="screen-messages"', '<div id="screen-settings"');
  assert.match(page, /onclick="switchScreen\(connectedUser\.role\)"/);
  for (const role of ['senior', 'aidant', 'pro']) {
    assert.doesNotMatch(page, new RegExp(`id="notifications-${role}"`));
    assert.match(page, new RegExp(`id="message-form-${role}"`));
  }
});

test('pending invitations retain actions and are read when visible', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const timers = new Map();
    let timerId = 0;
    const requests = [];
    const errors = [];
    const badge = {};
    const rect = { top: 0, bottom: 100, left: 0, right: 100, width: 100, height: 100 };
    const node = tag => ({
      tag, children: [], listeners: {}, dataset: {}, isConnected: true, rect: { ...rect },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(event, callback) { this.listeners[event] = callback; },
      getBoundingClientRect() { return this.rect; },
      classList: { remove(name) { this.removed = name; } }
    });

    const container = node('div');
    const screen = { active: false, classList: { contains: () => screen.active }, getBoundingClientRect: () => rect };
    const context = {
      connectedUser: { id: 'user', role },
      notificationLoadId: 0, notificationCountLoadId: 0, notificationReadEntries: [],
      invitationResponsesPending: new Map(), authHeaders: () => ({ Authorization: 'Bearer session' }),
      document: {
        hidden: true,
        getElementById: id => id === 'notification-unread-count' || id.startsWith('home-notification-count-')
          ? badge : id === `screen-${role}` ? screen : container,
        createElement: node,
        querySelectorAll: () => container.children.filter(card => card.className?.includes('unread') && !card.classList.removed)
      },
      window: { innerWidth: 100, innerHeight: 100, generationLiaisonTranslate: text => text, generationLiaisonTranslateError: (message, fallback) => message || fallback, handlePendingNotification() { this.opened = true; } },
      setTimeout: (callback, delay) => { assert.equal(delay, 2000); timers.set(++timerId, callback); return timerId; },
      clearTimeout: id => timers.delete(id),
      makeTextElement: (tag, text) => Object.assign(node(tag), { textContent: text }),
      formatDateTime: () => 'date',
      planningRequest: async (url, options) => {
        requests.push({ url, options });
        if (url === '/api/notifications') return {
          unreadCount: requests.some(item => item.options?.method === 'PATCH' && item.url.endsWith('first')) ? 2 : 3,
          notifications: [
            { id: 'message', type: 'private_message', senderUserId: 'other', title: 'Message', message: 'Bonjour', read: false },
            { id: 'first', type: 'service_booking_invite', entityStatus: 'requested', title: 'Demande', message: 'Service', read: false },
            { id: 'old', type: 'care_visit_invite', entityStatus: 'accepted', title: 'Invitation', message: 'Rendez-vous', read: false },
            { id: 'invite', type: 'care_visit_invite', entityStatus: 'pending', title: 'Invitation', message: 'Rendez-vous', read: false }
          ]
        };
        if (url.endsWith('invite')) throw new Error('Lecture impossible');
      },
      showToast: message => errors.push(message),
      repondreInvitation() {}
    };
    vm.runInNewContext(
      `${extract('    function actualiserCompteurNotifications(count)', '    async function chargerCorrespondants(role,')}\n` +
      'globalThis.load = chargerNotifications; globalThis.check = surveillerNotificationsVisibles;', context
    );
    context.invitationResponsesPending.set('invite', { userId: 'user', role, authorization: 'Bearer session' });
    await context.load();
    assert.equal(requests[0].options.includeSenior, false);
    assert.equal(badge.textContent, '3 non lues');
    assert.equal(timers.size, 0);
    assert.equal(container.children.length, 2);
    const [firstInvitation, invitation] = container.children;
    assert.match(firstInvitation.className, /\bnotification-bubble\b/);
    assert.match(invitation.className, /\bnotification-bubble\b/);
    const firstMetadata = firstInvitation.children.find(child => child.tag === 'small');
    const invitationMetadata = invitation.children.find(child => child.tag === 'small');
    assert.equal(firstMetadata.textContent, 'date · ');
    assert.equal(firstMetadata.children[0].textContent, 'Non lu');
    assert.equal(firstInvitation.children.find(child => child.className === 'notification-actions').children.length, 2);
    assert.equal(invitation.children.find(child => child.className === 'notification-actions').children.length, 2);
    assert.ok(invitation.children.find(child => child.className === 'notification-actions').children.every(button => button.disabled));
    assert.ok(firstInvitation.children.find(child => child.className === 'notification-actions').children.every(button => !button.disabled));

    invitation.rect = { ...rect, top: 150, bottom: 250 };
    context.document.hidden = false;
    context.check();
    assert.equal(timers.size, 0);
    screen.active = true;
    context.check();
    assert.equal(timers.size, 1);
    const first = [...timers.values()][0];
    timers.clear();
    await first();
    assert.equal(firstMetadata.children[0].textContent, 'Lu');
    assert.equal(badge.textContent, '2 non lues');
    assert.equal(requests.filter(item => item.options?.method === 'PATCH').length, 1);
    assert.equal(requests.find(item => item.options?.method === 'PATCH').options.includeSenior, false);
    assert.equal(requests.filter(item => item.url === '/api/notifications').at(-1).options.includeSenior, false);

    invitation.rect = { ...rect };
    context.check();
    const second = [...timers.values()][0];
    timers.clear();
    context.document.hidden = true;
    await second();
    assert.equal(requests.filter(item => item.options?.method === 'PATCH').length, 1);
    context.document.hidden = false;
    context.check();
    await [...timers.values()][0]();
    assert.equal(errors[0], 'Lecture impossible');
    assert.equal(invitationMetadata.children[0].textContent, 'Non lu');
  }
});

test('unread personal reminders appear on each home and can be closed or opened', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    let authorization = 'Bearer session';
    let read = false;
    let fail = true;
    const calls = [];
    const node = () => ({
      children: [], dataset: {}, classList: { remove() {} },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(event, callback) { this[event] = callback; }
    });
    const container = node();
    const errors = [];
    const context = {
      connectedUser: { id: 'user', role }, notificationLoadId: 0, notificationCountLoadId: 0,
      notificationReadEntries: [], invitationResponsesPending: new Map(),
      authHeaders: () => ({ Authorization: authorization }),
      document: { getElementById: () => container, createElement: node },
      window: {
        generationLiaisonTranslate: text => text,
        generationLiaisonTranslateAgendaReminder: notice => ({ title: notice.title, message: notice.message }),
        generationLiaisonTranslateError: message => message
      },
      clearTimeout() {}, surveillerNotificationsVisibles() {}, actualiserCompteurNotifications() {},
      formatDateTime: () => 'date',
      makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
      afficherTexteNotification: (element, text) => { element.textContent = text; },
      showToast: message => errors.push(message),
      ouvrirAgenda: () => calls.push('agenda'),
      planningRequest: async (url, options) => {
        if (options?.method === 'PATCH') {
          calls.push(url);
          if (fail) throw new Error('Lecture impossible');
          read = true;
        }
        return { unreadCount: read ? 0 : 1, notifications: [
          { id: 'reminder', type: 'agenda_reminder', title: 'Rappel de rendez-vous', message: 'Votre rendez-vous approche.', read },
          { id: 'old', type: 'agenda_reminder', title: 'Ancien', message: 'Ancien', read: true }
        ] };
      }
    };
    vm.runInNewContext(extract('    async function chargerNotifications()', '    function traduireMessageSecurite(body)'), context);
    await context.chargerNotifications();
    assert.equal(container.children.length, 1);
    assert.equal(context.notificationReadEntries[0].id, 'reminder');
    const card = container.children[0];
    const open = card.children.find(child => child.textContent === 'Voir mon agenda');
    const close = card.children.find(child => child.textContent === 'Fermer');
    authorization = 'Bearer autre-session';
    open.click();
    await close.click();
    assert.deepEqual(calls, []);
    authorization = 'Bearer session';
    open.click();
    assert.deepEqual(calls, ['agenda']);
    await close.click();
    assert.deepEqual(errors, ['Lecture impossible']);
    assert.equal(container.children.length, 1);
    fail = false;
    await close.click();
    assert.equal(container.children.length, 0);
    assert.equal(calls.filter(call => call === '/api/notifications/reminder').length, 2);
  }
});

test('association notices can be read in the app and open the correct settings', async () => {
  for (const [role, type] of [['senior', 'senior_link_request'], ['senior', 'senior_link_decision'], ['aidant', 'senior_link_decision']]) {
    let authorization = 'Bearer session';
    const node = () => ({
      children: [], dataset: {}, classList: { remove() {} },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      addEventListener(event, callback) { this[event] = callback; }
    });
    const container = node();
    const screens = [];
    const context = {
      connectedUser: { id: 'user', role }, notificationLoadId: 0, notificationCountLoadId: 0,
      notificationReadEntries: [], invitationResponsesPending: new Map(),
      authHeaders: () => ({ Authorization: authorization }),
      document: { getElementById: () => container, createElement: node },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      clearTimeout() {}, surveillerNotificationsVisibles() {}, actualiserCompteurNotifications() {},
      formatDateTime: () => 'date',
      makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
      afficherTexteNotification: (element, text) => { element.textContent = text; },
      ouvrirGestionAssociations: () => { screens.push('associations'); return false; },
      planningRequest: async () => ({ unreadCount: 1, notifications: [{
        id: 'notice', type, title: 'Réponse', message: 'Une demande vous attend.', read: false
      }] })
    };
    vm.runInNewContext(`${extract('    async function chargerNotifications()', '    function traduireMessageSecurite(body)')}\nglobalThis.load = chargerNotifications;`, context);
    await context.load();
    assert.equal(container.children.length, 1);
    assert.equal(context.notificationReadEntries[0].id, 'notice');
    const card = container.children[0];
    if (type === 'senior_link_request') assert.match(card.children[1].textContent, /demande vous attend/);
    const button = card.children.find(child => child.textContent === 'Gérer mes associations');
    assert.equal(button.textContent, 'Gérer mes associations');
    authorization = 'Bearer new';
    button.click();
    assert.deepEqual(screens, []);
    authorization = 'Bearer session';
    button.click();
    assert.deepEqual(screens, ['associations']);
  }
});

test('a decision notice closes only after associations load in the current settings session', async () => {
  let authorization = 'Bearer session';
  let loadResult = false;
  let settingsActive = true;
  const requests = [];
  const notices = [
    { id: 'notice', type: 'senior_link_decision', title: 'Réponse', message: 'Réponse', read: true },
    { id: 'another', type: 'senior_link_decision', title: 'Autre réponse', message: 'Réponse', read: true }
  ];
  const node = () => ({
    children: [], dataset: {}, classList: { remove() {}, contains: () => true },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(event, callback) { this[event] = callback; }
  });
  const container = node();
  const context = {
    connectedUser: { id: 'user', role: 'aidant' }, notificationLoadId: 0, notificationCountLoadId: 0,
    notificationReadEntries: [], invitationResponsesPending: new Map(),
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: id => id === 'screen-settings' ? { classList: { contains: () => settingsActive } } : id === 'aidant-links-details' ? { open: true } : container, createElement: node },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    clearTimeout() {}, surveillerNotificationsVisibles() {}, actualiserCompteurNotifications() {}, showToast() {},
    formatDateTime: () => 'date', makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    ouvrirGestionAssociations: () => true,
    chargerGestionAssociations: async () => loadResult,
    planningRequest: async (url, options) => {
      if (options?.method === 'POST') {
        requests.push(url);
        notices[0].associationReviewed = true;
      }
      return { unreadCount: 0, notifications: notices };
    }
  };
  vm.runInNewContext(extract('    async function chargerNotifications()', '    function traduireMessageSecurite(body)'), context);
  await context.chargerNotifications();
  const button = container.children[0].children.find(child => child.textContent === 'Gérer mes associations');
  await button.click();
  assert.deepEqual(requests, []);
  loadResult = true;
  settingsActive = false;
  await button.click();
  assert.deepEqual(requests, []);
  settingsActive = true;
  authorization = 'Bearer another-session';
  await button.click();
  assert.deepEqual(requests, []);
  authorization = 'Bearer session';
  await button.click();
  assert.deepEqual(requests, ['/api/notifications/notice/association-reviewed']);
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].children[0].textContent, 'Autre réponse');
});

test('a senior can accept a named sharing request directly from its notification', async () => {
  const calls = [];
  let release;
  const response = new Promise(resolve => { release = resolve; });
  const node = () => ({
    children: [], dataset: {}, classList: { remove() {} },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(event, callback) { this[event] = callback; },
    remove() { this.removed = true; }
  });
  const container = node();
  const context = {
    connectedUser: { id: 'senior', role: 'senior' }, notificationLoadId: 0, notificationCountLoadId: 0,
    notificationReadEntries: [], invitationResponsesPending: new Map(), associationResponsesPending: new Map(),
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    document: { getElementById: () => container, createElement: node },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    clearTimeout() {}, surveillerNotificationsVisibles() {}, actualiserCompteurNotifications() {},
    formatDateTime: () => 'date', showToast() {}, chargerGestionAssociations: async () => {},
    makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    planningRequest: async () => ({ unreadCount: 1, notifications: [{
      id: 'notice', entityId: 'request', requesterName: 'Camille', type: 'senior_link_request',
      title: 'Demande de partage', message: '', read: false
    }] }),
    seniorLinksRequest: (url, options) => { calls.push({ url, options }); return response; }
  };
  vm.runInNewContext(extract('    async function chargerNotifications()', '    function traduireMessageSecurite(body)'), context);
  await context.chargerNotifications();
  const card = container.children[0];
  assert.match(card.children[1].textContent, /Camille.*tâches/);
  const accept = card.children.find(item => item.textContent === 'Accepter');
  const decline = card.children.find(item => item.textContent === 'Refuser');
  const action = accept.click();
  assert.equal(accept.disabled, true);
  assert.equal(decline.disabled, true);
  assert.equal(calls[0].url, '/api/senior-links/requests/request/decision');
  assert.equal(calls[0].options.body.decision, 'accept');
  release({});
  await action;
  assert.equal(card.removed, true);
});

test('visit change notifications appear in today without response buttons and become read when visible', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const rect = { top: 0, bottom: 100, left: 0, right: 100, width: 100, height: 100 };
    const node = tag => ({
      tag, children: [], dataset: {}, isConnected: true,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      getBoundingClientRect: () => rect,
      classList: { remove() {} }
    });
    const container = node('div');
    const screen = { classList: { contains: () => true }, getBoundingClientRect: () => rect };
    const badge = {};
    let timer;
    const requests = [];
    const context = {
      connectedUser: { id: 'user', role }, notificationLoadId: 0, notificationCountLoadId: 0,
      notificationReadEntries: [], invitationResponsesPending: new Map(), authHeaders: () => ({}),
      document: {
        hidden: false,
        getElementById: id => id === `screen-${role}` ? screen : id === `notifications-${role}` ? container : badge,
        createElement: node
      },
      window: { innerWidth: 100, innerHeight: 100, generationLiaisonTranslate: text => text,
        generationLiaisonTranslateVisitNotice: notification => notification,
        generationLiaisonTranslateError: message => { throw new Error(message); } },
      setTimeout: (callback, delay) => { assert.equal(delay, 2000); timer = callback; return 1; },
      clearTimeout() {},
      makeTextElement: (tag, text) => Object.assign(node(tag), { textContent: text }),
      formatDateTime: () => 'date',
      planningRequest: async (url, options) => {
        requests.push({ url, options });
        if (url === '/api/notifications') return {
          unreadCount: 1,
          notifications: [
            { id: 'changed', type: 'care_visit_changed', title: 'Rendez-vous réaffecté',
              message: 'La visite ne vous est plus affectée.', read: false },
            { id: 'message', type: 'private_message', title: 'Message', message: 'Bonjour', read: false }
          ]
        };
        if (url === '/api/notifications/unread-count') return { unreadCount: 0 };
        return {};
      }
    };
    vm.runInNewContext(
      `${extract('    function actualiserCompteurNotifications(count)', '    async function chargerCorrespondants(role,')}\n` +
      'globalThis.load = chargerNotifications;', context
    );
    await context.load();
    assert.equal(container.children.length, 1);
    const card = container.children[0];
    assert.equal(card.children[0].textContent, 'Rendez-vous réaffecté');
    assert.equal(card.children[1].textContent, 'La visite ne vous est plus affectée.');
    assert.ok(!card.children.some(child => child.className === 'notification-actions'));
    assert.equal(card.children[2].children[0].textContent, 'Non lu');
    assert.equal(typeof timer, 'function');
    await timer();
    assert.ok(requests.some(item => item.url === '/api/notifications/changed' && item.options?.method === 'PATCH'));
    assert.equal(card.children[2].children[0].textContent, 'Lu');
  }
});

test('late notification read responses never update or alert another account or role', async () => {
  for (const [fail, change] of [[false, 'account'], [true, 'account'], [false, 'role'], [true, 'role'], [false, 'replaced'], [true, 'replaced']]) {
    let timer;
    let resolveRequest;
    let rejectRequest;
    const request = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
    const errors = [];
    const logs = [];
    const status = { textContent: 'Non lu' };
    const card = { isConnected: true, classList: { remove() { throw new Error('stale update'); } } };
    const entry = { id: 'notice', userId: 'old', role: 'pro', card, status };
    let refreshes = 0;
    const context = {
      connectedUser: { id: 'old', role: 'pro' }, notificationLoadId: 0, notificationReadEntries: [entry],
      authHeaders: () => ({}),
      notificationVisible: () => true,
      setTimeout: callback => { timer = callback; return 1; }, clearTimeout() {},
      planningRequest: () => request, rafraichirCompteurNotifications: () => { refreshes++; },
      showToast: message => errors.push(message),
      console: { error: (...args) => logs.push(args) },
      window: { generationLiaisonTranslateError: message => message }
    };
    vm.runInNewContext(`${extract('    function surveillerNotificationsVisibles()', '    async function chargerMessagesAdministration()')}\nthis.check = surveillerNotificationsVisibles;`, context);
    context.check();
    const pending = timer();
    if (change === 'account') context.connectedUser = { id: 'new', role: 'pro' };
    if (change === 'role') context.connectedUser = { id: 'old', role: 'aidant' };
    if (change === 'replaced') context.notificationReadEntries = [];
    if (fail) rejectRequest(new Error('late error'));
    else resolveRequest({});
    await pending;
    assert.equal(status.textContent, 'Non lu');
    assert.equal(refreshes, change === 'replaced' && !fail ? 1 : 0);
    assert.deepEqual(errors, []);
    assert.equal(logs.length, fail ? 1 : 0);
  }
});

test('a removed notification refreshes the current list without affecting another account', async () => {
  for (const scenario of ['current', 'replacement', 'account', 'already-refreshing', 'refresh-error', 'other-error']) {
    let timer;
    let rejectRead;
    const request = new Promise((resolve, reject) => { rejectRead = reject; });
    const status = { textContent: 'Non lu' };
    const card = { isConnected: true, classList: { remove() {} } };
    const entry = { id: 'notice', userId: 'old', role: 'pro', card, status };
    const toasts = [];
    const logs = [];
    let refreshes = 0;
    const context = {
      connectedUser: { id: 'old', role: 'pro' }, notificationReadEntries: [entry],
      authHeaders: () => ({}),
      notificationVisible: () => true,
      setTimeout: callback => { timer = callback; return 1; }, clearTimeout() {},
      planningRequest: () => request,
      chargerNotifications: async () => {
        refreshes++;
        if (scenario === 'refresh-error') throw new Error('Refresh failed');
      },
      showToast: message => toasts.push(message),
      console: { error: (...args) => logs.push(args) },
      window: { generationLiaisonTranslateError: message => message }
    };
    vm.runInNewContext(`${extract('    function surveillerNotificationsVisibles()', '    async function chargerMessagesAdministration()')}\nthis.check = surveillerNotificationsVisibles;`, context);
    context.check();
    const pending = timer();
    if (scenario === 'replacement') {
      context.notificationReadEntries = [{ ...entry, card: { isConnected: true }, timer: 12 }];
    }
    if (scenario === 'account') context.connectedUser = { id: 'new', role: 'pro' };
    if (scenario === 'already-refreshing') entry.failed = true;
    const error = new Error('Notification introuvable.');
    error.status = scenario === 'other-error' ? 500 : 404;
    rejectRead(error);
    await pending;
    assert.equal(refreshes, ['current', 'replacement', 'refresh-error'].includes(scenario) ? 1 : 0);
    assert.deepEqual(toasts, scenario === 'refresh-error' ? ['Refresh failed']
      : scenario === 'other-error' ? ['Notification introuvable.'] : []);
    assert.equal(status.textContent, 'Non lu');
    assert.equal(logs.length, ['account', 'refresh-error'].includes(scenario) ? 1 : 0);
  }
});

test('a confirmed read updates a replacement card and cancels its pending timer', async () => {
  let timer;
  let finishRead;
  const pending = new Promise(resolve => { finishRead = resolve; });
  const oldCard = { isConnected: false };
  const oldEntry = { id: 'notice', userId: 'user', role: 'pro', card: oldCard, status: {} };
  const status = { textContent: 'Non lu' };
  const removed = [];
  const cleared = [];
  const newEntry = {
    id: 'notice', userId: 'user', role: 'pro', timer: 12, status,
    card: { isConnected: true, classList: { remove: value => removed.push(value) } }
  };
  const otherEntry = { id: 'other', userId: 'user', role: 'pro' };
  let refreshed = 0;
  const context = {
    connectedUser: { id: 'user', role: 'pro' }, notificationLoadId: 7, notificationReadEntries: [oldEntry],
    authHeaders: () => ({}),
    notificationVisible: () => true, setTimeout: callback => { timer = callback; return 1; },
    clearTimeout: id => cleared.push(id), planningRequest: () => pending,
    rafraichirCompteurNotifications: () => { refreshed++; },
    window: { generationLiaisonTranslate: text => text }
  };
  vm.runInNewContext(`${extract('    function surveillerNotificationsVisibles()', '    async function chargerMessagesAdministration()')}\nthis.check = surveillerNotificationsVisibles;`, context);
  context.check();
  const reading = timer();
  context.notificationReadEntries = [newEntry, otherEntry];
  finishRead({});
  await reading;
  assert.equal(status.textContent, 'Lu');
  assert.deepEqual(removed, ['unread']);
  assert.deepEqual(cleared, [12]);
  assert.equal(context.notificationReadEntries.length, 1);
  assert.equal(context.notificationReadEntries[0], otherEntry);
  assert.equal(context.notificationLoadId, 8);
  assert.equal(refreshed, 1);
});

test('a list requested before a confirmed read cannot restore unread cards', async () => {
  let timer;
  let finishList;
  let listRequests = 0;
  const badge = {};
  const container = { updates: 0, replaceChildren() { this.updates++; } };
  const status = { textContent: 'Non lu' };
  const card = { isConnected: true, classList: { remove() {} } };
  const entry = { id: 'notice', userId: 'user', role: 'pro', card, status };
  const context = {
    connectedUser: { id: 'user', role: 'pro' }, notificationLoadId: 0,
    notificationCountLoadId: 0, notificationReadEntries: [entry],
    authHeaders: () => ({}),
    document: { getElementById: id => id === 'notifications-pro' ? container : badge },
    window: { generationLiaisonTranslate: text => text },
    setTimeout: callback => { timer = callback; return 1; }, clearTimeout() {},
    planningRequest: (url, options) => {
      if (options?.method === 'PATCH') return Promise.resolve({});
      if (++listRequests === 1) return new Promise(resolve => { finishList = resolve; });
      return Promise.resolve({ unreadCount: 1 });
    }
  };
  vm.runInNewContext(`${extract('    function actualiserCompteurNotifications(count)', '    async function chargerCorrespondants(role,')}\nthis.load = chargerNotifications; this.check = surveillerNotificationsVisibles;`, context);
  context.notificationVisible = () => true;
  context.check();
  const oldList = context.load();
  await timer();
  finishList({ unreadCount: 2, notifications: [{ id: 'notice', type: 'care_visit_invite', entityStatus: 'pending', read: false }] });
  await oldList;
  assert.equal(status.textContent, 'Lu');
  assert.equal(container.updates, 0);
  assert.equal(badge.textContent, '1 non lue');
});

test('an older notification list cannot overwrite a newer unread count', async () => {
  const pending = [];
  const badge = {};
  const container = { replaceChildren() {} };
  const context = {
    connectedUser: { id: 'user', role: 'pro' }, notificationLoadId: 0,
    notificationCountLoadId: 0, notificationReadEntries: [],
    authHeaders: () => ({}),
    document: {
      getElementById: id => id === 'notifications-pro' ? container : badge
    },
    window: { generationLiaisonTranslate: text => text },
    planningRequest: () => new Promise(resolve => pending.push(resolve))
  };
  vm.runInNewContext(`${extract('    function actualiserCompteurNotifications(count)', '    async function chargerCorrespondants(role,')}\nthis.load = chargerNotifications; this.refresh = rafraichirCompteurNotifications;`, context);
  const oldList = context.load();
  const newCount = context.refresh('user', 'pro');
  pending[1]({ unreadCount: 1 });
  await newCount;
  pending[0]({ unreadCount: 2, notifications: [] });
  await oldList;
  assert.equal(badge.textContent, '1 non lue');
});

test('notification count ignores older responses and reports current failures', async () => {
  const pending = [];
  const counts = [];
  const errors = [];
  const logs = [];
  const context = {
    connectedUser: { id: 'user', role: 'pro' }, notificationCountLoadId: 0,
    authHeaders: () => ({}),
    planningRequest: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    actualiserCompteurNotifications: count => counts.push(count),
    showToast: message => errors.push(message), console: { error: (...args) => logs.push(args) },
    window: { generationLiaisonTranslateError: (message, fallback) => message || fallback }
  };
  vm.runInNewContext(`${extract('    async function rafraichirCompteurNotifications(userId, role,', '    function surveillerNotificationsVisibles()')}\nthis.refresh = rafraichirCompteurNotifications;`, context);
  const first = context.refresh('user', 'pro');
  const second = context.refresh('user', 'pro');
  pending[1].resolve({ unreadCount: 2 });
  await second;
  pending[0].resolve({ unreadCount: 3 });
  await first;
  assert.deepEqual(counts, [2]);
  const stale = context.refresh('user', 'pro');
  const current = context.refresh('user', 'pro');
  pending[2].reject(new Error('old error'));
  pending[3].reject(new Error('offline'));
  await Promise.all([stale, current]);
  assert.deepEqual(errors, ['offline']);
  assert.equal(logs.length, 1);
});

test('notification loading errors cannot update a different account or role', async () => {
  for (const change of ['account', 'role', 'none']) {
    let rejectLoad;
    const pending = new Promise((resolve, reject) => { rejectLoad = reject; });
    const container = { children: [], replaceChildren(...children) { this.children = children; } };
    const logs = [];
    const context = {
      connectedUser: { id: 'old', role: 'pro' }, notificationLoadId: 0, notificationCountLoadId: 0,
      authHeaders: () => ({}),
      document: { getElementById: () => container },
      planningRequest: () => pending,
      makeTextElement: (tag, text) => ({ tag, text }),
      window: { generationLiaisonTranslateError: message => message },
      console: { error: (...args) => logs.push(args) }
    };
    vm.runInNewContext(`${extract('    async function chargerNotifications()', '    function traduireMessageSecurite(')}\nthis.load = chargerNotifications;`, context);
    const loading = context.load();
    if (change === 'account') context.connectedUser = { id: 'new', role: 'pro' };
    if (change === 'role') context.connectedUser = { id: 'old', role: 'aidant' };
    rejectLoad(new Error('offline'));
    await loading;
    assert.equal(container.children.length, change === 'none' ? 1 : 0);
    assert.equal(logs.length, change === 'none' ? 0 : 1);
    if (change === 'none') assert.equal(container.children[0].text, 'offline');
  }
});

test('notification lists and counters ignore responses from an earlier session', async () => {
  for (const kind of ['list', 'counter']) {
    for (const fail of [false, true]) {
      let authorization = 'Bearer old';
      let resolveRequest;
      let rejectRequest;
      const pending = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
      const container = { updates: 0, replaceChildren() { this.updates++; } };
      const badge = { textContent: 'current' };
      const logs = [];
      const toasts = [];
      const context = {
        connectedUser: { id: 'user', role: 'pro' }, notificationLoadId: 0,
        notificationCountLoadId: 0, notificationReadEntries: [],
        authHeaders: () => ({ Authorization: authorization }),
        document: { getElementById: id => id === 'notifications-pro' ? container : badge },
        planningRequest: () => pending,
        console: { error: (...args) => logs.push(args) },
        showToast: message => toasts.push(message),
        window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message }
      };
      vm.runInNewContext(`${extract('    function actualiserCompteurNotifications(count)', '    async function chargerCorrespondants(role,')}\nthis.load = chargerNotifications; this.refresh = rafraichirCompteurNotifications;`, context);
      const loading = kind === 'list' ? context.load() : context.refresh('user', 'pro');
      authorization = 'Bearer new';
      if (fail) rejectRequest(new Error('old session'));
      else resolveRequest({ unreadCount: 4, notifications: [] });
      await loading;
      assert.equal(container.updates, 0);
      assert.equal(badge.textContent, 'current');
      assert.deepEqual(toasts, []);
      assert.equal(logs.length, fail ? 1 : 0);
    }
  }
});

test('notification read timers and replies cannot affect a reconnected session', async () => {
  for (const phase of ['before-timer', 'success', 'missing', 'failure']) {
    let authorization = 'Bearer old';
    let timer;
    let resolveRead;
    let rejectRead;
    let requests = 0;
    let refreshes = 0;
    const pending = new Promise((resolve, reject) => { resolveRead = resolve; rejectRead = reject; });
    const status = { textContent: 'Non lu' };
    const entry = { id: 'notice', userId: 'user', role: 'pro', authorization, status,
      card: { isConnected: true, classList: { remove() { throw new Error('stale update'); } } } };
    const toasts = [];
    const logs = [];
    const context = {
      connectedUser: { id: 'user', role: 'pro' }, notificationReadEntries: [entry],
      authHeaders: () => ({ Authorization: authorization }), notificationVisible: () => true,
      setTimeout: callback => { timer = callback; return 1; }, clearTimeout() {},
      planningRequest: () => { requests++; return pending; },
      rafraichirCompteurNotifications: () => { refreshes++; },
      chargerNotifications: () => { refreshes++; },
      showToast: message => toasts.push(message), console: { error: (...args) => logs.push(args) },
      window: { generationLiaisonTranslateError: message => message }
    };
    vm.runInNewContext(`${extract('    function surveillerNotificationsVisibles()', '    async function chargerMessagesAdministration()')}\nthis.check = surveillerNotificationsVisibles;`, context);
    context.check();
    if (phase === 'before-timer') authorization = 'Bearer new';
    const reading = timer();
    authorization = 'Bearer new';
    if (phase === 'missing' || phase === 'failure') {
      rejectRead(Object.assign(new Error('old session'), { status: phase === 'missing' ? 404 : 500 }));
    } else resolveRead({});
    await reading;
    assert.equal(requests, phase === 'before-timer' ? 0 : 1);
    assert.equal(refreshes, 0);
    assert.equal(status.textContent, 'Non lu');
    assert.deepEqual(toasts, []);
    assert.equal(logs.length, ['missing', 'failure'].includes(phase) ? 1 : 0);
  }
});

test('invitation buttons from an old session cannot submit in the new session', async () => {
  let authorization = 'Bearer old';
  const node = () => ({
    children: [], dataset: {}, isConnected: true,
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(event, callback) { this[event] = callback; }
  });
  const container = node();
  const badge = {};
  const responses = [];
  const context = {
    connectedUser: { id: 'user', role: 'pro' }, notificationLoadId: 0, notificationCountLoadId: 0,
    notificationReadEntries: [], invitationResponsesPending: new Map(),
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: id => id === 'notifications-pro' ? container : badge, createElement: node },
    window: { generationLiaisonTranslate: text => text }, clearTimeout() {},
    planningRequest: async () => ({ unreadCount: 0, notifications: [
      { id: 'invite', type: 'care_visit_invite', entityStatus: 'pending', read: true }
    ] }),
    makeTextElement: () => node(), formatDateTime: () => '',
    repondreInvitation: (...args) => responses.push(args)
  };
  vm.runInNewContext(`${extract('    function actualiserCompteurNotifications(count)', '    async function chargerCorrespondants(role,')}\nthis.load = chargerNotifications;`, context);
  context.surveillerNotificationsVisibles = () => {};
  await context.load();
  const actions = container.children[0].children[3].children;
  authorization = 'Bearer new';
  actions[0].click();
  actions[1].click();
  assert.deepEqual(responses, []);
});

test('an in-flight invitation response disables both actions even after a card refresh', async () => {
  for (const fail of [false, true]) {
    let finish;
    let reject;
    const pending = new Promise((resolve, rejectPromise) => { finish = resolve; reject = rejectPromise; });
    const groups = [];
    const group = () => {
      const actions = [{ disabled: false }, { disabled: false }];
      const result = { dataset: { notificationId: 'notice' }, querySelectorAll: () => actions };
      actions.forEach(button => { button.closest = () => result; });
      return { result, actions };
    };
    const old = group();
    groups.push(old.result);
    const requests = [];
    const context = {
      connectedUser: { id: 'user', role: 'senior' }, invitationResponsesPending: new Map(),
      document: { getElementById: () => ({ querySelectorAll: () => groups }) },
      authHeaders: () => ({ Authorization: 'Bearer session' }),
      planningRequest: (url, options) => {
        requests.push({ url, options });
        return requests.length === 1 ? pending : Promise.resolve({});
      },
      chargerNotifications: async () => {}, chargerPlanningPro: async () => {}, chargerPlanningServices: async () => {},
      window: { generationLiaisonTranslateError: message => message }, showToast() {}
    };
    vm.runInNewContext(extract('    function definirActionsInvitation(', '    function formatDateTime('), context);
    const notification = { id: 'notice', type: 'care_visit_invite', entityId: 'visit' };
    const first = context.repondreInvitation(notification, 'accepted', old.actions[0]);
    assert.ok(old.actions.every(button => button.disabled));
    const replacement = group();
    replacement.actions.forEach(button => { button.disabled = true; });
    groups.splice(0, groups.length, replacement.result);
    const second = context.repondreInvitation(notification, 'declined', replacement.actions[1]);
    await second;
    assert.equal(requests.length, 1);
    if (fail) reject(new Error('offline'));
    else finish({});
    await first;
    assert.equal(context.invitationResponsesPending.size, 0);
    assert.ok(old.actions.every(button => button.disabled === !fail));
    assert.ok(replacement.actions.every(button => button.disabled === !fail));
    assert.equal(requests.length, fail ? 1 : 2);
  }
});

test('an old invitation response cannot unlock a newer session response', async () => {
  for (const failOld of [false, true]) {
    let token = 'Bearer old';
    const deferred = [];
    const group = () => {
      const buttons = [{ disabled: false }, { disabled: false }];
      const actions = { dataset: { notificationId: 'notice' }, querySelectorAll: () => buttons };
      buttons.forEach(button => { button.closest = () => actions; });
      return { actions, buttons };
    };
    const old = group();
    const current = group();
    const visible = [old.actions];
    const context = {
      connectedUser: { id: 'user', role: 'senior' }, invitationResponsesPending: new Map(),
      document: { getElementById: () => ({ querySelectorAll: () => visible }) },
      authHeaders: () => ({ Authorization: token }),
      planningRequest: () => new Promise((resolve, reject) => deferred.push({ resolve, reject })),
      chargerNotifications: async () => {}, chargerPlanningPro: async () => {}, chargerPlanningServices: async () => {},
      window: { generationLiaisonTranslateError: message => message }, showToast() {}, console: { error() {} }
    };
    vm.runInNewContext(extract('    function definirActionsInvitation(', '    function formatDateTime('), context);
    const notification = { id: 'notice', type: 'care_visit_invite', entityId: 'visit' };
    const first = context.repondreInvitation(notification, 'accepted', old.buttons[0]);
    token = 'Bearer new';
    visible.splice(0, visible.length, current.actions);
    const second = context.repondreInvitation(notification, 'declined', current.buttons[1]);
    assert.equal(deferred.length, 2);
    if (failOld) deferred[0].reject(new Error('old error'));
    else deferred[0].resolve({});
    await first;
    assert.equal(context.invitationResponsesPending.size, 1);
    assert.ok(current.buttons.every(button => button.disabled));
    deferred[1].reject(new Error('new error'));
    await second;
    assert.equal(context.invitationResponsesPending.size, 0);
    assert.ok(current.buttons.every(button => !button.disabled));
  }
});

test('invitation responses report saved and failed operations accurately', async () => {
  for (const kind of ['care_visit_invite', 'service_booking_invite']) {
    for (const failure of ['none', 'answer', 'read', 'refresh']) {
      const requests = [];
      const toasts = [];
      const logs = [];
      const button = { disabled: false };
      const context = {
        connectedUser: { id: 'user', role: 'senior' }, invitationResponsesPending: new Map(),
        document: { getElementById: () => null },
        authHeaders: () => ({ Authorization: 'Bearer session' }),
        planningRequest: async (url, options) => {
          requests.push({ url, options });
          if (requests.length === 1 && failure === 'answer') throw new Error('answer failed');
          if (requests.length === 2 && failure === 'read') throw new Error('read failed');
        },
        chargerNotifications: async () => { if (failure === 'refresh') throw new Error('refresh failed'); },
        chargerPlanningPro: async () => {}, chargerPlanningServices: async () => {},
        window: { generationLiaisonTranslateError: message => message },
        console: { error: (...args) => logs.push(args) },
        showToast: (...args) => toasts.push(args)
      };
      vm.runInNewContext(extract('    function definirActionsInvitation(', '    function formatDateTime('), context);
      await context.repondreInvitation({ type: kind, entityId: 'visit', id: 'notice' }, 'accepted', button);
      assert.match(requests[0].url, kind === 'care_visit_invite' ? /visits\/visit\/response/ : /bookings\/visit/);
      if (kind === 'care_visit_invite') assert.equal(requests[0].options.body.notificationId, 'notice');
      if (kind === 'service_booking_invite') assert.equal(requests[0].options.body.expectedStatus, 'requested');
      assert.equal(button.disabled, failure !== 'answer');
      if (failure === 'answer') {
        assert.equal(requests.length, 1);
        assert.equal(toasts[0][0], 'answer failed');
      } else {
        assert.equal(requests.length, 2);
        assert.equal(toasts[0][0], failure === 'read'
          ? 'Réponse enregistrée, mais la notification n’a pas pu être marquée comme lue.'
          : failure === 'refresh' ? 'Réponse enregistrée, mais impossible d’actualiser les données.'
            : 'Rendez-vous accepté et ajouté à votre agenda.');
      }
      assert.equal(logs.length, ['read', 'refresh'].includes(failure) ? 1 : 0);
    }
  }
});

test('invitation refusal uses the correct status and requires a connected account', async () => {
  for (const kind of ['care_visit_invite', 'service_booking_invite']) {
    const requests = [];
    const toasts = [];
    const context = {
      connectedUser: null, invitationResponsesPending: new Map(), document: { getElementById: () => null },
      authHeaders: () => ({ Authorization: 'Bearer session' }),
      planningRequest: async (url, options) => { requests.push({ url, options }); },
      chargerNotifications: async () => {}, chargerPlanningPro: async () => {}, chargerPlanningServices: async () => {},
      window: { generationLiaisonTranslateError: message => message }, showToast: (...args) => toasts.push(args)
    };
    vm.runInNewContext(extract('    function definirActionsInvitation(', '    function formatDateTime('), context);
    const notification = { type: kind, entityId: 'visit', id: 'notice' };
    const button = { disabled: false };
    await context.repondreInvitation(notification, 'declined', button);
    assert.equal(requests.length, 0);
    assert.equal(button.disabled, false);
    assert.equal(toasts[0][0], 'Veuillez vous connecter pour continuer.');
    context.connectedUser = { id: 'user', role: 'senior' };
    await context.repondreInvitation(notification, 'declined', button);
    assert.equal(kind === 'care_visit_invite' ? requests[0].options.body.acceptanceStatus : requests[0].options.body.status,
      kind === 'care_visit_invite' ? 'declined' : 'cancelled');
    if (kind === 'care_visit_invite') assert.equal(requests[0].options.body.notificationId, 'notice');
    if (kind === 'service_booking_invite') assert.equal(requests[0].options.body.expectedStatus, 'requested');
    assert.equal(toasts[1][0], 'Demande de rendez-vous refusée.');
  }
});

test('stale invitation errors refresh the list without hiding the original error', async () => {
  for (const [status, refreshFailure] of [[404, false], [409, false], [409, true], [500, false]]) {
    let refreshes = 0;
    const toasts = [];
    const logs = [];
    const button = { disabled: false };
    const context = {
      connectedUser: { id: 'user', role: 'pro' }, invitationResponsesPending: new Map(),
      document: { getElementById: () => null }, authHeaders: () => ({ Authorization: 'Bearer session' }),
      planningRequest: async () => { const error = new Error('answer rejected'); error.status = status; throw error; },
      chargerNotifications: async () => { refreshes++; if (refreshFailure) throw new Error('refresh failed'); },
      window: { generationLiaisonTranslateError: message => message },
      showToast: (...args) => toasts.push(args), console: { error: (...args) => logs.push(args) }
    };
    vm.runInNewContext(extract('    function definirActionsInvitation(', '    function formatDateTime('), context);
    await context.repondreInvitation({ type: 'service_booking_invite', entityId: 'visit', id: 'notice' }, 'declined', button);
    assert.equal(refreshes, status === 500 ? 0 : 1);
    assert.equal(toasts[0][0], 'answer rejected');
    assert.equal(logs.length, refreshFailure ? 1 : 0);
    assert.equal(button.disabled, false);
  }
});

test('an invitation conflict refresh cannot alert a different session', async () => {
  let token = 'Bearer old';
  let entered;
  let finish;
  const waiting = new Promise(resolve => { entered = resolve; });
  const refresh = new Promise(resolve => { finish = resolve; });
  const toasts = [];
  const context = {
    connectedUser: { id: 'user', role: 'pro' }, invitationResponsesPending: new Map(),
    document: { getElementById: () => null }, authHeaders: () => ({ Authorization: token }),
    planningRequest: async () => { const error = new Error('already handled'); error.status = 409; throw error; },
    chargerNotifications: () => { entered(); return refresh; },
    window: { generationLiaisonTranslateError: message => message }, showToast: (...args) => toasts.push(args)
  };
  vm.runInNewContext(extract('    function definirActionsInvitation(', '    function formatDateTime('), context);
  const result = context.repondreInvitation({ type: 'care_visit_invite', entityId: 'visit', id: 'notice' }, 'declined', { disabled: false });
  await waiting;
  token = 'Bearer new';
  finish();
  await result;
  assert.deepEqual(toasts, []);
  assert.equal(context.invitationResponsesPending.size, 0);
});

test('invitation responses stop when account, role or session changes', async () => {
  for (const phase of ['answer', 'answer-error', 'read', 'read-error', 'refresh', 'refresh-error']) {
    for (const change of ['account', 'role', 'token']) {
      let token = 'Bearer old';
      let entered;
      let resolveDeferred;
      let rejectDeferred;
      const waiting = new Promise(resolve => { entered = resolve; });
      const deferred = new Promise((resolve, reject) => { resolveDeferred = resolve; rejectDeferred = reject; });
      const requests = [];
      const toasts = [];
      const logs = [];
      let refreshes = 0;
      const context = {
        connectedUser: { id: 'old', role: 'senior' }, invitationResponsesPending: new Map(),
        document: { getElementById: () => null },
        authHeaders: () => ({ Authorization: token }),
        planningRequest: (url, options) => {
          requests.push({ url, options });
          if ((phase.startsWith('answer') && requests.length === 1) ||
              (phase.startsWith('read') && requests.length === 2)) {
            entered();
            return deferred;
          }
          return Promise.resolve({});
        },
        chargerNotifications: () => {
          refreshes++;
          if (phase.startsWith('refresh')) { entered(); return deferred; }
          return Promise.resolve();
        },
        chargerPlanningPro: async () => {}, chargerPlanningServices: async () => {},
        window: { generationLiaisonTranslateError: message => message },
        console: { error: (...args) => logs.push(args) },
        showToast: (...args) => toasts.push(args)
      };
      vm.runInNewContext(extract('    function definirActionsInvitation(', '    function formatDateTime('), context);
      const response = context.repondreInvitation(
        { type: 'care_visit_invite', entityId: 'visit', id: 'notice' }, 'accepted', { disabled: false }
      );
      await waiting;
      if (change === 'account') context.connectedUser = { id: 'new', role: 'senior' };
      if (change === 'role') context.connectedUser = { id: 'old', role: 'aidant' };
      if (change === 'token') token = 'Bearer new';
      if (phase.endsWith('error')) rejectDeferred(new Error('late error'));
      else resolveDeferred({});
      await response;
      assert.equal(requests.length, phase.startsWith('answer') ? 1 : 2, `${phase}/${change}`);
      assert.equal(refreshes, phase.startsWith('refresh') ? 1 : 0, `${phase}/${change}`);
      assert.deepEqual(toasts, [], `${phase}/${change}`);
      assert.equal(logs.length, phase.endsWith('error') ? 1 : 0, `${phase}/${change}`);
    }
  }
});

test('read receipts refresh only for the open and visible conversation', () => {
  const calls = [];
  const select = { value: 'contact' };
  const container = { contains: element => element === 'in-list', scrollTop: 0 };
  const context = {
    connectedUser: { id: 'senior', role: 'senior' }, activeReadAloud: null,
    openMessageConversations: { senior: 'contact' },
    document: { getElementById: id => id === 'message-contact-senior' ? select : container },
    notificationVisible: () => context.visible,
    ouvrirConversation: (role, focusId, isCurrent) => calls.push({ role, isCurrent }),
    visible: true
  };
  vm.runInNewContext(
    `${extract('    function rafraichirConversationVisible()', '    async function envoyerMessage(role)')}\n` +
    'globalThis.refresh = rafraichirConversationVisible;', context
  );
  context.refresh();
  assert.equal(calls[0].isCurrent(), true);
  context.document.activeElement = 'in-list';
  assert.equal(calls[0].isCurrent(), false);
  context.refresh();
  context.document.activeElement = null;
  context.activeReadAloud = { button: {} };
  context.refresh();
  context.activeReadAloud = null;
  container.scrollTop = 40;
  context.refresh();
  container.scrollTop = 0;
  context.visible = false;
  context.refresh();
  context.visible = true;
  select.value = 'different';
  context.refresh();
  assert.deepEqual(calls.map(call => call.role), ['senior']);
});

test('senior unread messages advance only after confirmed individual reading', async () => {
  const elements = new Map(), calls = [];
  const node = () => ({
    children: [], attributes: {}, listeners: {}, style: { setProperty() {} },
    hidden: false,
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name]; },
    append(...items) { items.forEach(item => { item.parent = this; this.children.push(item); }); },
    replaceChildren(...items) { this.children = []; this.append(...items); },
    addEventListener(name, callback) { this.listeners[name] = callback; },
    querySelector(selector) { return this.children.find(child => selector === '[data-mark-message-read]' && 'data-mark-message-read' in child.attributes); },
    querySelectorAll() { return this.children.filter(child => 'data-message-direction' in child.attributes); },
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
    focus() { context.document.activeElement = this; },
    scrollIntoView() {}
  });
  const element = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  const select = element('message-contact-senior');
  select.value = 'contact';
  select.options = [{ value: 'contact' }];
  select.selectedOptions = [{ text: 'Camille' }];
  const filter = element('message-filter-senior');
  filter.value = 'unread';
  let shouldFail = false;
  const context = {
    connectedUser: { id: 'senior', role: 'senior' }, seniorMessageLoadRevision: 0, authenticatedViewRevision: 0,
    openMessageConversations: {}, accountPhotoObjectUrl: null,
    document: { getElementById: element, createElement: node },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: () => 'Erreur' },
    stopReadAloud() {}, reinitialiserPhotoMessages() {}, chargerPhotoMessages() {},
    makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
    createReadAloudButton: () => node(), formatDateTime: () => 'date',
    chargerNotifications() {}, chargerBoiteReception() {},
    seniorLinksRequest: async (url, options) => {
      calls.push({ url, options });
      if (options) {
        if (shouldFail) throw new Error('offline');
        return {};
      }
      return { hasMore: true, messages: [
        { id: 'old', mine: false, body: 'Lu', readAt: 'today' },
        { id: 'first', mine: false, body: 'Bonjour', readAt: null },
        { id: 'second', mine: false, body: 'À bientôt', readAt: null }
      ] };
    }
  };
  vm.runInNewContext(
    `${extract('    function appliquerFiltreMessages(', '    function reinitialiserFiltresMessages()')}\n` +
    `${extract('    async function ouvrirConversation(role, focusId', '    let seniorConversationLoadingRevision')}`, context);
  assert.equal(await context.ouvrirConversation('senior'), true);
  const list = element('message-list-senior');
  assert.deepEqual(list.children.map(item => item.hidden), [true, false, false]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\?view=unread$/);
  assert.equal(element('message-more-unread-senior').hidden, false);
  const firstButton = list.children[1].querySelector('[data-mark-message-read]');
  shouldFail = true;
  await firstButton.listeners.click();
  assert.equal(firstButton.disabled, false);
  assert.equal(list.children[1].hidden, false);
  assert.equal(element('message-status-senior').textContent, 'Erreur');
  shouldFail = false;
  context.document.activeElement = firstButton;
  await firstButton.listeners.click();
  assert.deepEqual(Array.from(calls.at(-1).options.body.ids), ['first']);
  assert.deepEqual(list.children.map(item => item.hidden), [true, true, false]);
  assert.equal(context.document.activeElement, list.children[2]);
  filter.value = 'all';
  context.appliquerFiltreMessages(list, filter, element('message-filter-status-senior'));
  assert.deepEqual(list.children.map(item => item.hidden), [false, false, false]);

  filter.value = 'unread';
  context.appliquerFiltreMessages(list, filter, element('message-filter-status-senior'));
  let finishLoad;
  const load = new Promise(resolve => { finishLoad = resolve; });
  context.seniorLinksRequest = async (url, options) => options ? {} : load;
  const pendingLoad = context.ouvrirConversation('senior');
  const secondButton = list.children[2].querySelector('[data-mark-message-read]');
  await secondButton.listeners.click();
  finishLoad({ messages: [{ id: 'second', mine: false, body: 'À bientôt', readAt: null }] });
  assert.equal(await pendingLoad, false);
  assert.deepEqual(list.children.map(item => item.hidden), [true, true, true]);
  assert.match(element('message-filter-status-senior').textContent, /Aucun message non lu/);

  let finishRead;
  context.seniorLinksRequest = async (url, options) => options
    ? new Promise(resolve => { finishRead = resolve; })
    : { messages: [{ id: 'new', mine: false, body: 'Bonjour', readAt: null }] };
  await context.ouvrirConversation('senior');
  const pendingRead = list.children[0].querySelector('[data-mark-message-read]').listeners.click();
  context.authenticatedViewRevision++;
  element('message-status-senior').textContent = 'Nouvelle session';
  finishRead({});
  await pendingRead;
  assert.equal(element('message-status-senior').textContent, 'Nouvelle session');
  assert.equal(list.children[0].hidden, false);

  const paths = [];
  context.seniorLinksRequest = async url => {
    paths.push(url);
    return { messages: [{ id: 'old', mine: false, body: 'Déjà lu', readAt: 'today' }] };
  };
  assert.equal(await context.ouvrirConversation('senior', 'old'), true);
  assert.deepEqual(paths, ['/api/messages/contact?focus=old&view=unread', '/api/messages/contact?focus=old']);
  assert.equal(filter.value, 'all');
  assert.equal(element('message-more-unread-senior').hidden, true);

  let finishFilteredLoad;
  const filteredLoad = new Promise(resolve => { finishFilteredLoad = resolve; });
  paths.length = 0;
  filter.value = 'unread';
  context.seniorLinksRequest = async url => {
    paths.push(url);
    return paths.length === 1 ? filteredLoad : { messages: [] };
  };
  const pendingFilter = context.ouvrirConversation('senior');
  filter.value = 'all';
  finishFilteredLoad({ messages: [] });
  assert.equal(await pendingFilter, true);
  assert.deepEqual(paths, ['/api/messages/contact?view=unread', '/api/messages/contact']);

  filter.value = 'unread';
  context.seniorLinksRequest = async () => ({ messages: [{ id: 'm1', mine: false, body: 'À lire', readAt: null }] });
  await context.ouvrirConversation('senior');
  let finishMark, finishStale, loads = 0;
  context.seniorLinksRequest = (url, options) => {
    if (options) return new Promise(resolve => { finishMark = resolve; });
    if (++loads === 1) return new Promise(resolve => { finishStale = resolve; });
    return Promise.resolve({ messages: [
      { id: 'older', mine: true, body: 'Réponse précédente', readAt: null },
      { id: 'm1', mine: false, body: 'À lire', readAt: 'today' }
    ] });
  };
  const marking = list.children[0].querySelector('[data-mark-message-read]').listeners.click();
  filter.value = 'all';
  const staleAll = context.ouvrirConversation('senior');
  finishMark({});
  await marking;
  await new Promise(resolve => setImmediate(resolve));
  finishStale({ messages: [{ id: 'm1', mine: false, body: 'À lire', readAt: null }] });
  assert.equal(await staleAll, false);
  assert.equal(list.getAttribute('data-loaded-filter'), 'all');
  assert.deepEqual(list.children.map(item => item.getAttribute('data-message-id')), ['older', 'm1']);
});

test('message direction filter keeps transmissions visible and reports an empty selection', () => {
  const entries = ['sent', 'received'].map(direction => ({
    hidden: false, getAttribute: () => direction
  }));
  const transmission = { hidden: false };
  const container = { querySelectorAll: () => entries };
  const filter = { value: 'sent' };
  const status = {};
  const context = { window: { generationLiaisonTranslate: text => text } };
  vm.runInNewContext(extract('    function appliquerFiltreMessages(', '    function reinitialiserFiltresMessages()'), context);
  context.appliquerFiltreMessages(container, filter, status);
  assert.deepEqual(entries.map(entry => entry.hidden), [false, true]);
  assert.equal(transmission.hidden, false);
  assert.equal(status.hidden, true);
  filter.value = 'received';
  context.appliquerFiltreMessages(container, filter, status);
  assert.deepEqual(entries.map(entry => entry.hidden), [true, false]);
  filter.value = 'all';
  context.appliquerFiltreMessages(container, filter, status);
  assert.deepEqual(entries.map(entry => entry.hidden), [false, false]);
  container.querySelectorAll = () => [entries[0]];
  filter.value = 'received';
  context.appliquerFiltreMessages(container, filter, status);
  assert.equal(status.hidden, false);
  assert.match(status.textContent, /Aucun message/);
});

test('opening a caregiver conversation marks received messages read and displays sender receipts', async () => {
  const container = { children: [], replaceChildren() { this.children = []; }, append(item) { this.children.push(item); } };
  const select = { value: 'contact', options: [{ value: '' }, { value: 'contact' }], selectedOptions: [{ text: 'Contact' }] };
  const status = {};
  const filter = { value: 'all' };
  const calls = [];
  let senderRead = false;
  const context = {
    connectedUser: { id: 'aidant', role: 'aidant' },
    messageLoadRevisions: { aidant: 0, pro: 0 }, authenticatedViewRevision: 0,
    openMessageConversations: {},
    stopReadAloud() {},
    createReadAloudButton: (text, ariaLabel) => ({ text, ariaLabel }),
    window: { generationLiaisonTranslate: text => text },
    accountPhotoObjectUrl: null, messagePhotoObjectUrl: null, messagePhotoLoadId: 0,
    SERVER_URL: '', authHeaders: () => ({}), fetch: async () => ({ status: 404 }),
    document: {
      getElementById: id => id === 'message-contact-aidant' ? select : id === 'message-list-aidant' ? container : id === 'message-filter-aidant' ? filter : status,
      createElement: () => ({
        children: [], style: { setProperty() {} }, setAttribute() {},
        addEventListener() {},
        append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; }
      })
    },
    makeTextElement: (tag, text) => ({ tag, text }),
    appliquerFiltreMessages() {},
    formatDateTime: () => 'date',
    chargerNotifications() {},
    seniorLinksRequest: async (url, options) => {
      calls.push({ url, options });
      if (options) return {};
      return { messages: [
        { id: 'sent', mine: true, body: 'Bonjour', readAt: senderRead ? 'today' : null },
        { id: 'received', mine: false, body: 'Bonjour', readAt: null }
      ] };
    }
  };
  vm.runInNewContext(
    `${extract('    async function ouvrirConversation(role, focusId', '    function rafraichirConversationVisible()')}\n` +
    'globalThis.open = ouvrirConversation;', context
  );
  assert.equal(await context.open('aidant'), true);
  assert.match(container.children[0].children[2].text, /Non lu/);
  assert.deepEqual(Array.from(calls[1].options.body.ids), ['received']);
  senderRead = true;
  assert.equal(await context.open('aidant'), true);
  assert.match(container.children[0].children[2].text, /· Lu/);
  filter.value = 'sent';
  const before = calls.length;
  assert.equal(await context.open('aidant'), true);
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1).options, undefined);
});

test('caregivers and professionals can open older unread pages without automatic advancement', async () => {
  for (const role of ['aidant', 'pro']) {
    const nodes = new Map(), calls = [];
    const node = () => ({
      children: [], attributes: {}, style: { setProperty() {} }, hidden: false,
      setAttribute(name, value) { this.attributes[name] = value; },
      getAttribute(name) { return this.attributes[name]; },
      addEventListener() {},
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      querySelectorAll() { return this.children.filter(item => item.attributes?.['data-message-direction']); }
    });
    const element = id => {
      if (!nodes.has(id)) nodes.set(id, node());
      return nodes.get(id);
    };
    const select = element(`message-contact-${role}`);
    Object.assign(select, { value: 'contact', options: [{ value: 'contact' }], selectedOptions: [{ text: 'Camille' }] });
    const filter = element(`message-filter-${role}`);
    filter.value = 'unread';
    const unread = Array.from({ length: 101 }, (_, index) => ({
      id: `m${index}`, mine: false, body: `Message ${index}`, readAt: null
    }));
    const context = {
      connectedUser: { id: role, role }, authenticatedViewRevision: 0,
      messageLoadRevisions: { aidant: 0, pro: 0 }, openMessageConversations: {}, accountPhotoObjectUrl: null,
      document: { getElementById: element, createElement: node },
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: () => 'Erreur' },
      stopReadAloud() {}, reinitialiserPhotoMessages() {}, chargerPhotoMessages() {},
      makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
      createReadAloudButton: node, formatDateTime: () => 'date', chargerNotifications() {},
      notificationVisible: () => true,
      seniorLinksRequest: async (url, options) => {
        calls.push({ url, options });
        if (options) {
          options.body.ids.forEach(id => { unread.find(message => message.id === id).readAt = 'today'; });
          return {};
        }
        const remaining = unread.filter(message => !message.readAt);
        return { messages: remaining.slice(0, 100).map(message => ({ ...message })), hasMore: remaining.length > 100 };
      }
    };
    vm.runInNewContext(
      `${extract('    function appliquerFiltreMessages(', '    function reinitialiserFiltresMessages()')}\n` +
      `${extract('    async function ouvrirConversation(role, focusId', '    let seniorConversationLoadingRevision')}\n` +
      `${extract('    function rafraichirConversationVisible()', '    async function envoyerMessage(role)')}`, context);
    assert.equal(await context.ouvrirConversation(role), true);
    assert.match(calls[0].url, /\?view=unread$/);
    assert.equal(calls[1].options.body.ids.length, 100);
    assert.equal(element(`message-more-unread-${role}`).hidden, false);
    context.rafraichirConversationVisible();
    assert.equal(calls.length, 2);
    assert.equal(await context.ouvrirConversation(role), true);
    assert.deepEqual(Array.from(calls[3].options.body.ids), ['m100']);
    assert.equal(element(`message-more-unread-${role}`).hidden, true);

    let finishOld;
    const raceCalls = [];
    context.seniorLinksRequest = (url, options) => {
      raceCalls.push({ url, options });
      if (raceCalls.length === 1) return new Promise(resolve => { finishOld = resolve; });
      return Promise.resolve({ messages: [] });
    };
    const oldFilter = context.ouvrirConversation(role);
    filter.value = 'all';
    assert.equal(await context.ouvrirConversation(role), true);
    finishOld({ messages: [{ id: 'm100', mine: false, body: 'Ancien', readAt: null }] });
    assert.equal(await oldFilter, false);
    assert.equal(raceCalls.length, 2);
    assert.equal(element(`message-list-${role}`).children[0].textContent, 'Aucun message pour le moment.');

    let finish;
    filter.value = 'unread';
    context.seniorLinksRequest = () => new Promise(resolve => { finish = resolve; });
    const stale = context.ouvrirConversation(role);
    context.authenticatedViewRevision++;
    finish({ messages: [{ id: 'm100', mine: false, body: 'Ancien', readAt: null }] });
    assert.equal(await stale, false);
    assert.equal(calls.length, 4);
  }
});

test('professional heading and subtitle keep their readable colour in the pastel header', () => {
  assert.match(source, /#professional-header > h3,\s*#professional-header > span,\s*#professional-header > p\s*\{\s*color:\s*#1b3d58;/);
  assert.match(source, /id="professional-header"[^>]*>[\s\S]*?<h3/);
});

test('soft button colours cover care roles and are cleared on logout', () => {
  const login = extract('    async function setAuthenticatedView(user)', '        initialiserVueSenior(user);');
  const logout = extract('    async function deconnecterUtilisateur(', "        activeSeniorProfileId = '';");
  assert.match(login, /classList\.toggle\('soft-workspace', \['aidant', 'pro', 'staff', 'establishment'\]\.includes\(user\.role\)\)/);
  assert.match(logout, /classList\.remove\('senior-mode', 'senior-simple', 'senior-large', 'high-contrast', 'soft-workspace', 'simple-mode', 'staff-mode', 'establishment-mode', 'guardian-mode', 'guardian-profile-open', 'guardian-home-no-profile'\)/);
  assert.match(source, /body\.soft-workspace :is\(\.screen-container, #nav-bar\) button/);
  assert.match(source, /button:is\(\[aria-pressed="true"\], \.selected, \.active\)/);
  assert.match(source, /button:is\(\.decline, \.btn-danger, \[data-close-account\], #settings-logout\)/);
});

test('senior button colours leave emergency and game controls unchanged', () => {
  const seniorStyles = extract('        body.senior-mode :is(.screen-container, #nav-bar) button:not(', '        @media print {');
  assert.match(seniorStyles, /:not\(#senior-game-section button, \.emergency-call-actions button\)/);
  assert.match(seniorStyles, /linear-gradient\(120deg, #dff3e8, #bfe3d2\)/);
  assert.match(seniorStyles, /button:not\([^)]*\):is\(\[aria-pressed="true"\], \.selected, \.active\)/);
});

test('message bubbles use the full conversation width and stay left-aligned', () => {
  const listStyle = extract('        [id^="message-list-"]', '        .message-bubble {');
  const bubbleStyle = extract('        .message-bubble {', '        .message-bubble p');
  const ownStyle = extract('        .message-bubble.mine {', '        input, select, textarea');
  assert.match(listStyle, /align-items:\s*flex-start/);
  assert.match(bubbleStyle, /width:\s*100%/);
  assert.match(bubbleStyle, /box-sizing:\s*border-box/);
  assert.doesNotMatch(ownStyle, /align-self:\s*flex-end/);
});

test('message bubbles distinguish participants and keep contact colours when options are reordered', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const container = { children: [], setAttribute() {}, replaceChildren() { this.children = []; }, append(item) { this.children.push(item); } };
    const select = {
      value: 'alice', options: [{ value: '' }, { value: 'alice' }, { value: 'bob' }],
      selectedOptions: [{ text: 'Alice' }]
    };
    const status = {};
    const context = {
      connectedUser: { id: 'user', role }, seniorMessageLoadRevision: 0, authenticatedViewRevision: 0,
      messageLoadRevisions: { aidant: 0, pro: 0 },
      openMessageConversations: {},
      stopReadAloud() {},
      createReadAloudButton: (text, ariaLabel) => ({ text, ariaLabel }),
      window: { generationLiaisonTranslate: text => text },
      accountPhotoObjectUrl: null, messagePhotoObjectUrl: null, messagePhotoLoadId: 0,
      SERVER_URL: '', authHeaders: () => ({}), fetch: async () => ({ status: 404 }),
      document: {
        getElementById: id => id === `message-contact-${role}` ? select : id === `message-list-${role}` ? container : status,
        createElement: () => ({
          children: [], style: { setProperty(name, value) { this[name] = value; } },
          setAttribute() {}, addEventListener() {}, append(...items) { this.children.push(...items); },
          replaceChildren(...items) { this.children = items; }
        })
      },
      makeTextElement: (tag, text) => ({ tag, text }),
      appliquerFiltreMessages() {},
      formatDateTime: () => 'date',
      seniorLinksRequest: async () => ({ messages: [
        { id: 'sent', mine: true, body: 'Bonjour', readAt: 'today' },
        { id: 'received', mine: false, body: 'Bonjour', readAt: 'today' }
      ] })
    };
    vm.runInNewContext(
      `${extract('    async function ouvrirConversation(role, focusId', '    function rafraichirConversationVisible()')}\n` +
      'globalThis.open = ouvrirConversation;', context
    );
    assert.equal(await context.open(role), true);
    assert.equal(container.children[0].className, 'message-bubble mine');
    assert.equal(container.children[1].className, 'message-bubble');
    assert.equal(container.children[0].children[0].children[0].textContent, '🧑');
    assert.equal(container.children[1].children[0].children[0].textContent, '🧑');
    assert.equal(container.children[0].children[3].ariaLabel, 'Écouter le message');
    assert.equal(container.children[1].children[3].ariaLabel, 'Écouter le message');
    const aliceColour = container.children[1].style['--message-background'];
    assert.match(aliceColour, /^hsl\(/);
    select.options.reverse();
    assert.equal(await context.open(role), true);
    assert.equal(container.children[1].style['--message-background'], aliceColour);
    select.value = 'bob';
    select.selectedOptions = [{ text: 'Bob' }];
    assert.equal(await context.open(role), true);
    assert.notEqual(container.children[1].style['--message-background'], aliceColour);
  }
});

test('message avatars use only available shared contact photos and discard stale loads', async () => {
  const revoked = [];
  let resolvePhoto;
  const avatar = () => ({ children: [], replaceChildren(...items) { this.children = items; } });
  const select = { value: 'alice' };
  const context = {
    connectedUser: { id: 'user', role: 'aidant' },
    messagePhotoLoadId: 0, messagePhotoObjectUrl: null,
    SERVER_URL: '', authHeaders: () => ({ Authorization: 'Bearer test' }),
    document: { createElement: () => ({}) },
    URL: { createObjectURL: () => 'blob:photo', revokeObjectURL: url => revoked.push(url) },
    fetch: async (url, options) => {
      assert.equal(url, '/api/contacts/alice/photo');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.headers.Authorization, 'Bearer test');
      return { status: 200, ok: true, blob: () => new Promise(resolve => { resolvePhoto = resolve; }) };
    },
    console
  };
  vm.runInNewContext(
    `${extract('    function reinitialiserPhotoMessages()', '    let couleurJeu')}\n` +
    'globalThis.loadPhoto = chargerPhotoMessages; globalThis.resetPhoto = reinitialiserPhotoMessages;',
    context
  );
  const first = avatar();
  const pending = context.loadPhoto('alice', 'user', 'aidant', select, [first]);
  await new Promise(setImmediate);
  context.resetPhoto();
  resolvePhoto({});
  await pending;
  assert.equal(first.children.length, 0);

  const second = avatar();
  const loaded = context.loadPhoto('alice', 'user', 'aidant', select, [second]);
  await new Promise(setImmediate);
  resolvePhoto({});
  await loaded;
  assert.equal(second.children[0].src, 'blob:photo');
  assert.equal(second.children[0].alt, '');
  context.resetPhoto();
  assert.deepEqual(revoked, ['blob:photo']);

  context.fetch = async () => ({ status: 404 });
  const unavailable = avatar();
  await context.loadPhoto('alice', 'user', 'aidant', select, [unavailable]);
  assert.equal(unavailable.children.length, 0);
});

test('device notifications can be enabled directly in each account settings', () => {
  const section = extract('<section class="form-card" id="notifications-panel-senior"', '<section class="form-card" id="notifications-panel-aidant"');
  assert.doesNotMatch(section, /enable-push-button|ouvrirNotificationsSurAppareil/);
  for (const [role, next] of [['senior', 'aidant'], ['aidant', 'pro'], ['pro', null]]) {
    const start = source.indexOf(`<section class="form-card notification-settings" id="notification-settings-${role}"`);
    const end = next ? source.indexOf(`<section class="form-card notification-settings" id="notification-settings-${next}"`, start) : source.indexOf('<section class="form-card" style="text-align:left;" id="settings-senior-links">', start);
    assert.ok(start >= 0 && end > start);
    const preferences = source.slice(start, end);
    assert.match(preferences, new RegExp(`<button[^>]*class="enable-push-button"[^>]*data-role="${role}"[^>]*disabled[^>]*>Activer les notifications sur cet appareil</button>`));
    assert.match(preferences, /l’application est fermée/);
    assert.match(preferences, /La déconnexion les désactive/);
  }
});

test('notification activation is offered only when the server is configured', async () => {
  const inputs = new Map();
  const form = { querySelector: key => {
    if (!inputs.has(key)) inputs.set(key, {});
    return inputs.get(key);
  } };
  const button = {};
  const pushStatus = {};
  const channelStatus = {};
  let configured = false;
  const context = {
    connectedUser: { id: 'user', role: 'senior' },
    authHeaders: () => ({ Authorization: 'Bearer session' }), notificationPreferencesRevision: 0, notificationPreferencesSaving: null,
    notificationPreferencesSession: { userId: 'user', role: 'senior', authorization: 'Bearer session' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    document: { querySelector: selector => {
      if (selector.startsWith('.notification-preferences-form')) return form;
      if (selector.startsWith('.enable-push-button')) return button;
      return selector.endsWith('.push-status') ? pushStatus : channelStatus;
    } },
    window: { generationLiaisonTranslate: text => text },
    localStorage: { getItem: () => null },
    PUSH_TOKEN_KEY: 'push',
    planningRequest: async url => url.endsWith('/preferences')
      ? { phone: '', emailEnabled: false, smsEnabled: false }
      : { channels: { email: false, sms: false, webPush: configured } }
  };
  vm.runInNewContext(
    `${extract('    async function synchroniserLangueAbonnementPush()', '    async function activerNotificationsPush(button)')}\n` +
    'globalThis.loadPreferences = chargerPreferencesNotification;', context
  );
  for (const role of ['senior', 'aidant', 'pro']) {
    context.connectedUser.role = role;
    context.notificationPreferencesSession.role = role;
    configured = false;
    await context.loadPreferences();
    assert.equal(button.disabled, true);
    assert.match(pushStatus.textContent, /pas encore configuré/);
    configured = true;
    await context.loadPreferences();
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, 'Activer les notifications sur cet appareil');
  }
});

test('notification preferences ignore stale sessions and do not reload during a save', async () => {
  let authorization = 'Bearer old';
  const pending = [];
  const fields = {
    '[data-notification-phone]': { value: '' },
    '[data-email-enabled]': { checked: false },
    '[data-sms-enabled]': { checked: false },
    'button[type="submit"]': { disabled: false }
  };
  const form = {
    dataset: { role: 'aidant' },
    querySelector: key => fields[key],
    reset() { fields['[data-notification-phone]'].value = ''; fields['[data-email-enabled]'].checked = false; fields['[data-sms-enabled]'].checked = false; },
    addEventListener(event, callback) { this[event] = callback; }
  };
  const pushButton = {}, status = {}, channels = {}, toasts = [];
  const context = {
    connectedUser: { id: 'user', role: 'aidant' }, notificationPreferencesRevision: 0,
    notificationPreferencesSession: null, notificationPreferencesSaving: null, notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    authHeaders: () => ({ Authorization: authorization }),
    document: {
      querySelector: selector => selector.startsWith('.notification-preferences-form') ? form
        : selector.startsWith('.enable-push-button') ? pushButton
          : selector.endsWith('.push-status') ? status : channels,
      querySelectorAll: selector => selector === '.notification-preferences-form' ? [form] : []
    },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    localStorage: { getItem: () => null }, PUSH_TOKEN_KEY: 'push',
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    planningRequest: (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject })),
    showToast: message => toasts.push(message), console: { error() {} }
  };
  vm.runInNewContext(
    `${extract('    async function synchroniserLangueAbonnementPush()', '    async function activerNotificationsPush(button)')}\n` +
    `${extract('    function configurerPreferencesNotification()', '    async function demanderClotureCompte(button)')}\n` +
    'globalThis.load = chargerPreferencesNotification; globalThis.configure = configurerPreferencesNotification; globalThis.session = actualiserSessionPreferencesNotification;', context
  );
  context.configure();
  context.session(context.connectedUser);
  authorization = 'Bearer other-session';
  await context.load();
  await form.submit({ preventDefault() {} });
  assert.equal(pending.length, 0);
  assert.match(toasts.pop(), /session a changé/);
  authorization = 'Bearer old';
  const old = context.load();
  assert.ok(pending.slice(0, 2).every(request => request.options.includeSenior === false));
  authorization = 'Bearer new';
  context.session(context.connectedUser);
  const current = context.load();
  pending[0].resolve({ phone: 'old', emailEnabled: true, smsEnabled: true });
  pending[1].resolve({ channels: { email: true, sms: true, webPush: true } });
  await old;
  assert.equal(fields['[data-notification-phone]'].value, '');
  pending[2].resolve({ phone: 'new', emailEnabled: false, smsEnabled: false });
  pending[3].resolve({ channels: { email: true, sms: true, webPush: true } });
  await current;
  assert.equal(fields['[data-notification-phone]'].value, 'new');
  fields['[data-notification-phone]'].value = '+33612345678';
  const saving = form.submit({ preventDefault() {} });
  assert.equal(pending[4].options.includeSenior, false);
  assert.equal(fields['button[type="submit"]'].disabled, true);
  await context.load();
  assert.equal(pending.length, 5);
  context.session(null);
  assert.equal(fields['[data-notification-phone]'].value, '');
  assert.equal(fields['button[type="submit"]'].disabled, false);
  authorization = 'Bearer another';
  pending[4].resolve({ phone: 'old saved value' });
  await saving;
  assert.equal(fields['[data-notification-phone]'].value, '');
  assert.deepEqual(toasts, []);
  context.session(context.connectedUser);
  fields['[data-notification-phone]'].value = '+33612345678';
  const saved = form.submit({ preventDefault() {} });
  pending[5].resolve({ phone: '+33612345678' });
  await saved;
  assert.equal(fields['[data-notification-phone]'].value, '+33612345678');
  assert.equal(fields['button[type="submit"]'].disabled, false);
  assert.deepEqual(toasts, ['Préférences de notification enregistrées']);
  const failed = form.submit({ preventDefault() {} });
  pending[6].reject(new Error('Enregistrement impossible.'));
  await failed;
  assert.equal(fields['[data-notification-phone]'].value, '+33612345678');
  assert.equal(fields['button[type="submit"]'].disabled, false);
  assert.equal(toasts.at(-1), 'Enregistrement impossible.');
  const loadingEdited = context.load();
  fields['[data-notification-phone]'].value = 'nouveau brouillon';
  fields['[data-sms-enabled]'].checked = true;
  pending[7].resolve({ phone: 'serveur', emailEnabled: true, smsEnabled: false });
  pending[8].resolve({ channels: { email: true, sms: false, webPush: true } });
  await loadingEdited;
  assert.equal(fields['[data-notification-phone]'].value, 'nouveau brouillon');
  assert.equal(fields['[data-email-enabled]'].checked, true);
  assert.equal(fields['[data-sms-enabled]'].checked, true);
  assert.equal(fields['[data-sms-enabled]'].disabled, false);
  fields['[data-notification-phone]'].value = '+33612345678';
  const editedDuringSave = form.submit({ preventDefault() {} });
  fields['[data-notification-phone]'].value = 'édition ultérieure';
  pending[9].resolve({ phone: '+33 6 12 34 56 78' });
  await editedDuringSave;
  assert.equal(fields['[data-notification-phone]'].value, 'édition ultérieure');
  assert.match(toasts.at(-1), /modifications récentes ne sont pas encore enregistrées/);
  context.notificationPushOperations.add(authorization);
  const loadingWhilePushChanges = context.load();
  pending[10].resolve({ phone: 'serveur', emailEnabled: true, smsEnabled: true });
  pending[11].resolve({ channels: { email: true, sms: true, webPush: true } });
  await loadingWhilePushChanges;
  assert.equal(pushButton.disabled, true);
  context.notificationPushOperations.delete(authorization);
});

test('iOS AppDelegate forwards APNs registration and failure callbacks to Capacitor', () => {
  const delegate = fs.readFileSync(path.join(__dirname, '..', 'ios', 'App', 'App', 'AppDelegate.swift'), 'utf8');
  assert.match(delegate, /didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data/);
  assert.match(delegate, /\.capacitorDidRegisterForRemoteNotifications/);
  assert.match(delegate, /didFailToRegisterForRemoteNotificationsWithError error: Error/);
  assert.match(delegate, /\.capacitorDidFailToRegisterForRemoteNotifications/);
});

test('iOS native push is unavailable without affecting Android or existing removal', async () => {
  const form = { querySelector: () => ({}) };
  const button = {};
  const status = {};
  let platform = 'ios';
  let token = null;
  let permissionRequests = 0;
  const context = {
    connectedUser: { id: 'user-1', role: 'senior' },
    authHeaders: () => ({ Authorization: 'Bearer session' }), notificationPreferencesRevision: 0, notificationPreferencesSaving: null,
    notificationPreferencesSession: { userId: 'user-1', role: 'senior', authorization: 'Bearer session' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    document: { querySelector: selector => {
      if (selector.startsWith('.notification-preferences-form')) return form;
      if (selector.startsWith('.enable-push-button')) return button;
      return status;
    } },
    window: { Capacitor: { getPlatform: () => platform }, requestNativePushPermission: async () => { permissionRequests++; } },
    localStorage: { getItem: key => key === 'push' ? token : null, setItem() {} },
    PUSH_TOKEN_KEY: 'push',
    planningRequest: async url => url.endsWith('/preferences')
      ? { phone: '', emailEnabled: false, smsEnabled: false }
      : { channels: { email: false, sms: false, nativePush: true } },
    console
  };
  vm.runInNewContext(
    `${extract('    async function demanderNotificationsAutomatiquement(user)', '    async function chargerPreferencesNotification()')}\n` +
    `${extract('    async function chargerPreferencesNotification()', '    async function activerNotificationsPush(button)')}\n` +
    'globalThis.loadPreferences = chargerPreferencesNotification; globalThis.requestAutomatically = demanderNotificationsAutomatiquement;', context
  );
  await context.requestAutomatically(context.connectedUser);
  assert.equal(permissionRequests, 0);
  await context.loadPreferences();
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /iPhone ne sont pas encore disponibles/);
  token = 'existing';
  await context.loadPreferences();
  assert.equal(button.disabled, false);
  assert.match(button.textContent, /Désactiver/);
  assert.match(status.textContent, /ne sont pas encore disponibles/);
  token = null;
  platform = 'android';
  await context.loadPreferences();
  assert.equal(button.disabled, false);
  assert.match(status.textContent, /prêtes à être activées/);
});

test('notification permission is requested once only when supported and configured', async () => {
  const stored = new Map();
  const status = {};
  const calls = [];
  const notification = { permission: 'default', requestPermission: async () => { calls.push('permission'); return 'granted'; } };
  const context = {
    connectedUser: { id: 'user-1', role: 'senior' },
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    notificationPreferencesSession: { userId: 'user-1', role: 'senior', authorization: 'Bearer session' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    navigator: { serviceWorker: {} },
    window: { PushManager: {}, Notification: notification },
    Notification: notification,
    localStorage: {
      getItem: key => stored.get(key) || null,
      setItem: (key, value) => stored.set(key, value)
    },
    PUSH_TOKEN_KEY: 'push',
    planningRequest: async () => ({ channels: { webPush: true } }),
    document: { querySelector: () => status },
    showToast: message => calls.push(message),
    console
  };
  vm.runInNewContext(
    `${extract('    async function demanderNotificationsAutomatiquement(user)', '    async function chargerPreferencesNotification()')}\n` +
    'globalThis.requestAutomatically = demanderNotificationsAutomatiquement;', context
  );
  await context.requestAutomatically(context.connectedUser);
  assert.equal(calls.filter(item => item === 'permission').length, 1);
  assert.match(status.textContent, /Activez les notifications dans les réglages/);
  await context.requestAutomatically(context.connectedUser);
  assert.equal(calls.filter(item => item === 'permission').length, 1);
  context.connectedUser = { id: 'user-2', role: 'aidant' };
  context.notificationPreferencesSession = { userId: 'user-2', role: 'aidant', authorization: 'Bearer session' };
  stored.set('pushWasDisabled', '1');
  await context.requestAutomatically(context.connectedUser);
  stored.delete('pushWasDisabled');
  notification.permission = 'denied';
  await context.requestAutomatically(context.connectedUser);
  assert.equal(calls.filter(item => item === 'permission').length, 1);
  notification.permission = 'default';
  context.planningRequest = async () => ({ channels: { webPush: false } });
  await context.requestAutomatically(context.connectedUser);
  assert.equal(calls.filter(item => item === 'permission').length, 1);
  assert.equal(stored.has('generation-liaison-push-requested-user-2'), false);
  context.planningRequest = async () => {
    context.connectedUser = null;
    return { channels: { webPush: true } };
  };
  await context.requestAutomatically({ id: 'user-2', role: 'aidant' });
  assert.equal(calls.filter(item => item === 'permission').length, 1);
});

test('automatic notification permission ignores an earlier session of the same account', async () => {
  for (const phase of ['configuration', 'permission']) {
    let authorization = 'Bearer old';
    let finishConfiguration, finishPermission;
    const configuration = new Promise(resolve => { finishConfiguration = resolve; });
    const permission = new Promise(resolve => { finishPermission = resolve; });
    const stored = new Map(), calls = [], status = {};
    const notification = {
      permission: 'default',
      requestPermission: () => { calls.push('permission'); return permission; }
    };
    const context = {
      connectedUser: { id: 'user', role: 'senior' },
      authHeaders: () => ({ Authorization: authorization }),
      notificationPreferencesSession: { userId: 'user', role: 'senior', authorization },
      notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
      navigator: { serviceWorker: {} }, window: { PushManager: {}, Notification: notification },
      Notification: notification, PUSH_TOKEN_KEY: 'push',
      localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value) },
      planningRequest: (url, options) => {
        assert.equal(url, '/api/notifications/config');
        assert.equal(options.includeSenior, false);
        return configuration;
      },
      document: { querySelector: () => status },
      afficherTexteNotification: (element, text) => { element.textContent = text; },
      showToast: message => calls.push(message), console: { error() {} }
    };
    vm.runInNewContext(
      `${extract('    async function demanderNotificationsAutomatiquement(user)', '    async function synchroniserLangueAbonnementPush()')}\n` +
      'globalThis.requestAutomatically = demanderNotificationsAutomatiquement;', context
    );
    const request = context.requestAutomatically(context.connectedUser);
    if (phase === 'permission') {
      finishConfiguration({ channels: { webPush: true } });
      await new Promise(setImmediate);
      assert.deepEqual(calls, ['permission']);
    }
    authorization = 'Bearer new';
    if (phase === 'configuration') finishConfiguration({ channels: { webPush: true } });
    else finishPermission('granted');
    await request;
    assert.deepEqual(calls, phase === 'configuration' ? [] : ['permission']);
    assert.equal(status.textContent, undefined);
    assert.equal(stored.has('generation-liaison-push-requested-user'), phase === 'permission');
  }
});

test('automatic notification permission cannot use an outdated view or overlap a push change', async () => {
  let authorization = 'Bearer new', requests = 0;
  const context = {
    connectedUser: { id: 'user', role: 'senior' },
    authHeaders: () => ({ Authorization: authorization }),
    notificationPreferencesSession: { userId: 'user', role: 'senior', authorization: 'Bearer old' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    navigator: { serviceWorker: {} }, window: { PushManager: {}, Notification: {} },
    Notification: { permission: 'default' }, PUSH_TOKEN_KEY: 'push',
    localStorage: { getItem: () => null, setItem() {} },
    planningRequest: async () => { requests++; return { channels: { webPush: false } }; },
    console: { error() {} }
  };
  vm.runInNewContext(
    `${extract('    async function demanderNotificationsAutomatiquement(user)', '    async function synchroniserLangueAbonnementPush()')}\n` +
    'globalThis.requestAutomatically = demanderNotificationsAutomatiquement;', context
  );
  await context.requestAutomatically(context.connectedUser);
  assert.equal(requests, 0);
  authorization = 'Bearer old';
  context.notificationPushOperations.add(authorization);
  await context.requestAutomatically(context.connectedUser);
  assert.equal(requests, 0);
  context.notificationPushOperations.clear();
  let finish, permissionRequests = 0;
  const pending = new Promise(resolve => { finish = resolve; });
  context.planningRequest = () => pending;
  context.Notification.requestPermission = () => { permissionRequests++; return 'granted'; };
  const request = context.requestAutomatically(context.connectedUser);
  context.notificationPushOperations.add(authorization);
  finish({ channels: { webPush: true } });
  await request;
  assert.equal(permissionRequests, 0);
});

test('a late permission response cannot overwrite a completed push deactivation', async () => {
  let finish;
  const permission = new Promise(resolve => { finish = resolve; });
  const stored = new Map(), status = {}, toasts = [];
  const context = {
    connectedUser: { id: 'user', role: 'senior' },
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    notificationPreferencesSession: { userId: 'user', role: 'senior', authorization: 'Bearer session' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    window: {
      Capacitor: { getPlatform: () => 'android', isNativePlatform: () => true },
      requestNativePushPermission: () => permission, generationLiaisonTranslate: text => text
    },
    PUSH_TOKEN_KEY: 'push',
    localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    planningRequest: async () => ({ channels: { nativePush: true } }),
    document: { querySelector: () => status },
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    chargerPreferencesNotification: async () => {}, showToast: text => toasts.push(text), console: { error() {} }
  };
  vm.runInNewContext(
    extract('    async function demanderNotificationsAutomatiquement(user)', '    async function synchroniserLangueAbonnementPush()') +
    extract('    async function desactiverNotificationsPush(button)', '    function actualiserCompteurNotifications(count)') +
    'globalThis.requestAutomatically = demanderNotificationsAutomatiquement; globalThis.disablePush = desactiverNotificationsPush;', context
  );
  const request = context.requestAutomatically(context.connectedUser);
  await new Promise(setImmediate);
  await context.disablePush({ dataset: { role: 'senior' } });
  assert.equal(status.textContent, 'Notifications push désactivées sur cet appareil.');
  finish('granted');
  await request;
  assert.equal(status.textContent, 'Notifications push désactivées sur cet appareil.');
  assert.deepEqual(toasts, ['Notifications push désactivées']);
});

test('automatic native permission requests respect previously refused permissions', async () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'push-client.js'), 'utf8');
  const start = client.indexOf('window.requestNativePushPermission = async');
  const end = client.indexOf('window.registerNativePush = async', start);
  assert.ok(start >= 0 && end > start);
  let state = 'denied';
  let requests = 0;
  const context = {
    window: {},
    PushNotifications: {
      checkPermissions: async () => ({ receive: state }),
      requestPermissions: async () => { requests++; return { receive: 'granted' }; }
    }
  };
  vm.runInNewContext(client.slice(start, end), context);
  assert.equal(await context.window.requestNativePushPermission(true), 'denied');
  assert.equal(requests, 0);
  state = 'prompt-with-rationale';
  assert.equal(await context.window.requestNativePushPermission(true), 'prompt-with-rationale');
  assert.equal(requests, 0);
  state = 'prompt';
  assert.equal(await context.window.requestNativePushPermission(true), 'granted');
  assert.equal(requests, 1);
});

test('iOS native push registration does not request permission or register a token', async () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'push-client.js'), 'utf8');
  const start = client.indexOf('window.registerNativePush = async');
  const end = client.indexOf('window.unregisterNativePush = async', start);
  assert.ok(start >= 0 && end > start);
  let requests = 0;
  const context = {
    window: {
      Capacitor: { getPlatform: () => 'ios' },
      requestNativePushPermission: async () => { requests++; return 'granted'; }
    }
  };
  vm.runInNewContext(client.slice(start, end), context);
  await assert.rejects(context.window.registerNativePush('https://example.test', 'session'), /pas encore disponibles/);
  assert.equal(requests, 0);
});

test('web push activation stops local updates when its session changes', async () => {
  for (const phase of ['permission', 'configuration', 'browser-registration', 'subscription', 'post']) {
    let authorization = 'Bearer old', finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const calls = [], stored = new Map(), status = {};
    const button = { dataset: { role: 'aidant' } };
    const subscription = { toJSON: () => ({ endpoint: 'https://push.example.test/device' }) };
    const context = {
      connectedUser: { id: 'user', role: 'aidant' },
      authHeaders: () => ({ Authorization: authorization }),
      notificationPreferencesSession: { userId: 'user', role: 'aidant', authorization },
      notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
      window: { PushManager: {}, Notification: {}, generationLiaisonTranslate: text => text },
      Notification: { permission: phase === 'permission' ? 'default' : 'granted',
        requestPermission: () => pending },
      navigator: { serviceWorker: { register: async () => phase === 'browser-registration'
        ? pending : { pushManager: { getSubscription: async () => phase === 'subscription' ? pending : subscription } } } },
      document: { documentElement: { lang: 'fr' }, querySelector: () => status },
      localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
      PUSH_TOKEN_KEY: 'push',
      planningRequest: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith('/config')) return phase === 'configuration' ? pending : { webPushPublicKey: 'key' };
        if (phase === 'post') return pending;
        throw new Error('registration should not be sent');
      },
      afficherTexteNotification: (element, text) => { element.textContent = text; },
      chargerPreferencesNotification: async () => {}, showToast: () => { throw new Error('stale toast'); }, console: { error() {} }
    };
    vm.runInNewContext(
      `${extract('    async function activerNotificationsPush(button)', '    function configurerPreferencesNotification()')}\n` +
      'cleVapidVersOctets = () => []; globalThis.enablePush = activerNotificationsPush;', context
    );
    const activating = context.enablePush(button);
    await new Promise(setImmediate);
    authorization = 'Bearer new';
    finish(phase === 'permission' ? 'granted' : phase === 'configuration'
      ? { webPushPublicKey: 'key' } : phase === 'post' ? {} : phase === 'subscription'
        ? subscription : { pushManager: { getSubscription: async () => subscription } });
    await activating;
    assert.equal(calls.some(call => call.url.endsWith('/push-subscriptions')), phase === 'post');
    assert.equal(stored.has('push'), false);
    assert.equal(status.textContent, undefined);
  }
});

test('native push does not post a token after its session changes', async () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'push-client.js'), 'utf8');
  const start = client.indexOf('window.registerNativePush = async');
  const end = client.indexOf('window.unregisterNativePush = async', start);
  let current = true, registration, posted = false;
  const context = {
    window: { Capacitor: { getPlatform: () => 'android' }, requestNativePushPermission: async () => 'granted' },
    PushNotifications: {
      addListener: async (event, callback) => {
        if (event === 'registration') registration = callback;
        return { remove: async () => {} };
      },
      register: async () => {}
    },
    fetch: async () => { posted = true; }, document: { documentElement: { lang: 'fr' } },
    setTimeout: () => 1, clearTimeout() {}
  };
  vm.runInNewContext(client.slice(start, end), context);
  const request = context.window.registerNativePush('', 'token', () => current);
  const rejected = assert.rejects(request, /session a changé/);
  await new Promise(setImmediate);
  current = false;
  await registration({ value: 'token' });
  await rejected;
  assert.equal(posted, false);
});

test('native push retains the server registration identifier', async () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'push-client.js'), 'utf8');
  const start = client.indexOf('window.registerNativePush = async');
  const end = client.indexOf('window.unregisterNativePush = async', start);
  let registration;
  const context = {
    window: { Capacitor: { getPlatform: () => 'android' }, requestNativePushPermission: async () => 'granted' },
    PushNotifications: {
      addListener: async (event, callback) => {
        if (event === 'registration') registration = callback;
        return { remove: async () => {} };
      },
      register: async () => {}
    },
    fetch: async () => ({ ok: true, json: async () => ({ registrationId: 'server-id' }) }),
    document: { documentElement: { lang: 'fr' } }, setTimeout: () => 1, clearTimeout() {}
  };
  vm.runInNewContext(client.slice(start, end), context);
  const request = context.window.registerNativePush('', 'token');
  await new Promise(setImmediate);
  await registration({ value: 'device' });
  const result = await request;
  assert.equal(result.registrationId, 'server-id');
  assert.equal(result.token, 'device');
});

test('native push settles when listener cleanup fails', async () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'push-client.js'), 'utf8');
  const start = client.indexOf('window.registerNativePush = async');
  const end = client.indexOf('window.unregisterNativePush = async', start);
  for (const phase of ['registration', 'registrationError', 'timeout']) {
    const listeners = {}, removed = [], errors = [];
    let timeout, posted = false;
    const context = {
      window: { Capacitor: { getPlatform: () => 'android' }, requestNativePushPermission: async () => 'granted' },
      PushNotifications: {
        addListener: async (event, callback) => {
          listeners[event] = callback;
          return { remove: async () => {
            removed.push(event);
            if (event === 'registration') throw new Error('cleanup failed');
          } };
        },
        register: async () => {}
      },
      fetch: async () => { posted = true; },
      document: { documentElement: { lang: 'fr' } },
      setTimeout: callback => { timeout = callback; return 1; }, clearTimeout() {},
      console: { error: (...args) => errors.push(args) }
    };
    vm.runInNewContext(client.slice(start, end), context);
    const request = context.window.registerNativePush('', 'token');
    const rejected = assert.rejects(request, phase === 'registration' ? /cleanup failed/
      : phase === 'registrationError' ? /device error/ : /service push n’a pas répondu/);
    await new Promise(setImmediate);
    if (phase === 'registration') await listeners.registration({ value: 'device' });
    else if (phase === 'registrationError') await listeners.registrationError({ error: 'device error' });
    else await timeout();
    await rejected;
    assert.deepEqual(removed.sort(), ['registration', 'registrationError']);
    assert.equal(posted, false);
    assert.equal(errors.length, phase === 'registration' ? 0 : 1);
    await listeners.registration({ value: 'device' });
    assert.equal(posted, false);
  }
});

test('native push settles when listener cleanup never responds', async () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'push-client.js'), 'utf8');
  const start = client.indexOf('window.registerNativePush = async');
  const end = client.indexOf('window.unregisterNativePush = async', start);
  for (const phase of ['registration', 'registrationError', 'timeout']) {
    const listeners = {}, timers = new Map(), removed = [], errors = [];
    let timerId = 0, finishRemoval, posted = false;
    const context = {
      window: { Capacitor: { getPlatform: () => 'android' }, requestNativePushPermission: async () => 'granted' },
      PushNotifications: {
        addListener: async (event, callback) => {
          listeners[event] = callback;
          return { remove: () => {
            removed.push(event);
            return event === 'registration' ? new Promise(resolve => { finishRemoval = resolve; }) : Promise.resolve();
          } };
        },
        register: async () => {}
      },
      fetch: async () => { posted = true; },
      document: { documentElement: { lang: 'fr' } },
      setTimeout: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
      clearTimeout: id => timers.delete(id),
      console: { error: (...args) => errors.push(args) }
    };
    vm.runInNewContext(client.slice(start, end), context);
    const request = context.window.registerNativePush('', 'token');
    const rejected = assert.rejects(request, phase === 'registration' ? /nettoyage des écouteurs push a expiré/
      : phase === 'registrationError' ? /device error/ : /service push n’a pas répondu/);
    await new Promise(setImmediate);
    if (phase === 'registration') void listeners.registration({ value: 'device' });
    else if (phase === 'registrationError') void listeners.registrationError({ error: 'device error' });
    else void [...timers.values()].find(timer => timer.delay === 20000).callback();
    await new Promise(setImmediate);
    assert.deepEqual(removed.sort(), ['registration', 'registrationError']);
    const cleanupTimer = [...timers.values()].find(timer => timer.delay === 5000);
    assert.ok(cleanupTimer);
    cleanupTimer.callback();
    await rejected;
    assert.equal(timers.size, 0);
    assert.equal(posted, false);
    assert.equal(errors.length, phase === 'registration' ? 0 : 1);
    finishRemoval();
    await listeners.registration({ value: 'device' });
    assert.equal(posted, false);
  }
});

test('native push cleans a listener whose cached registration arrives during setup', async () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'push-client.js'), 'utf8');
  const start = client.indexOf('window.registerNativePush = async');
  const end = client.indexOf('window.unregisterNativePush = async', start);
  let removed = 0, registrations = 0, posted = 0;
  const context = {
    window: { Capacitor: { getPlatform: () => 'android' }, requestNativePushPermission: async () => 'granted' },
    PushNotifications: {
      addListener: async (event, callback) => {
        if (event === 'registration') void callback({ value: 'device' });
        return { remove: async () => { removed++; } };
      },
      register: async () => { registrations++; }
    },
    fetch: async () => { posted++; return { ok: true, json: async () => ({ registrationId: 'server-id' }) }; },
    document: { documentElement: { lang: 'fr' } },
    setTimeout: () => 1, clearTimeout() {}, console
  };
  vm.runInNewContext(client.slice(start, end), context);
  const result = await context.window.registerNativePush('', 'token');
  await new Promise(setImmediate);
  assert.equal(result.registrationId, 'server-id');
  assert.equal(posted, 1);
  assert.equal(removed, 1);
  assert.equal(registrations, 0);
});

test('native push waits for listener installation before cleaning up a cached event', async () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'push-client.js'), 'utf8');
  const start = client.indexOf('window.registerNativePush = async');
  const end = client.indexOf('window.unregisterNativePush = async', start);
  for (const phase of ['registration', 'registrationError']) {
    let registration, posted = false, finishInstallation;
    const removed = [];
    const context = {
      window: { Capacitor: { getPlatform: () => 'android' }, requestNativePushPermission: async () => 'granted' },
      PushNotifications: {
        addListener: async (event, callback) => {
          if (event === 'registration') registration = callback;
          if (event === phase) {
            void registration({ value: 'device' });
            await new Promise(resolve => { finishInstallation = resolve; });
          }
          return { remove: async () => {
            removed.push(event);
            if (event === phase) throw new Error('cleanup failed');
          } };
        },
        register: async () => { throw new Error('unexpected registration'); }
      },
      fetch: async () => { posted = true; },
      document: { documentElement: { lang: 'fr' } },
      setTimeout: () => 1, clearTimeout() {}, console
    };
    vm.runInNewContext(client.slice(start, end), context);
    const request = context.window.registerNativePush('', 'token');
    const rejected = assert.rejects(request, /cleanup failed/);
    await new Promise(setImmediate);
    assert.equal(posted, false);
    finishInstallation();
    await rejected;
    assert.equal(posted, false);
    assert.deepEqual(removed.sort(), phase === 'registration' ? ['registration'] : ['registration', 'registrationError']);
  }
});

test('native push cleans a listener installed after the attempt times out', async () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'push-client.js'), 'utf8');
  const start = client.indexOf('window.registerNativePush = async');
  const end = client.indexOf('window.unregisterNativePush = async', start);
  for (const phase of ['registration', 'registrationError']) {
    const listeners = {}, removed = [];
    let finishInstallation, timeout, posted = false, registrations = 0;
    const context = {
      window: { Capacitor: { getPlatform: () => 'android' }, requestNativePushPermission: async () => 'granted' },
      PushNotifications: {
        addListener: async (event, callback) => {
          listeners[event] = callback;
          if (event === phase) await new Promise(resolve => { finishInstallation = resolve; });
          return { remove: async () => { removed.push(event); } };
        },
        register: async () => { registrations++; }
      },
      fetch: async () => { posted = true; },
      document: { documentElement: { lang: 'fr' } },
      setTimeout: (callback, delay) => { if (delay === 20000) timeout = callback; return delay; },
      clearTimeout() {}, console
    };
    vm.runInNewContext(client.slice(start, end), context);
    const request = context.window.registerNativePush('', 'token');
    const rejected = assert.rejects(request, /service push n’a pas répondu/);
    await new Promise(setImmediate);
    await timeout();
    await rejected;
    await listeners.registration({ value: 'late-device' });
    finishInstallation();
    await new Promise(setImmediate);
    assert.deepEqual(removed.sort(), phase === 'registration' ? ['registration'] : ['registration', 'registrationError']);
    assert.equal(posted, false);
    assert.equal(registrations, 0);
  }
});

test('web push activation uses account scope rather than the selected senior', async () => {
  const stored = new Map(), calls = [], status = {};
  const button = { dataset: { role: 'aidant' } };
  const subscription = { toJSON: () => ({ endpoint: 'https://push.example.test/device' }) };
  const context = {
    connectedUser: { id: 'user', role: 'aidant' },
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    notificationPreferencesSession: { userId: 'user', role: 'aidant', authorization: 'Bearer session' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    window: { PushManager: {}, Notification: {}, generationLiaisonTranslate: text => text },
    Notification: { permission: 'granted' },
    navigator: { serviceWorker: { register: async () => ({
      pushManager: { getSubscription: async () => subscription }
    }) } },
    document: { documentElement: { lang: 'fr' }, querySelector: () => status },
    localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    PUSH_TOKEN_KEY: 'push',
    planningRequest: async (url, options) => {
      calls.push({ url, options });
      return url.endsWith('/config') ? { webPushPublicKey: 'key' } : { registrationId: 'server-id' };
    },
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    chargerPreferencesNotification: async () => {}, showToast() {}
  };
  vm.runInNewContext(
    `${extract('    async function activerNotificationsPush(button)', '    function configurerPreferencesNotification()')}\n` +
    'cleVapidVersOctets = () => []; globalThis.enablePush = activerNotificationsPush;', context
  );
  await context.enablePush(button);
  assert.deepEqual(calls.map(call => call.url), ['/api/notifications/config', '/api/notifications/push-subscriptions']);
  assert.ok(calls.every(call => call.options.includeSenior === false));
  assert.equal(JSON.parse(stored.get('push')).platform, 'web');
  assert.equal(JSON.parse(stored.get('push')).registrationId, 'server-id');
});

test('push activation and deactivation cannot overlap in the same session', async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const stored = new Map(), calls = [], status = {};
  const button = { dataset: { role: 'aidant' } };
  const context = {
    connectedUser: { id: 'user', role: 'aidant' },
    authHeaders: () => ({ Authorization: 'Bearer original-token' }),
    notificationPreferencesSession: { userId: 'user', role: 'aidant', authorization: 'Bearer original-token' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    window: {
      Capacitor: { getPlatform: () => 'android', isNativePlatform: () => true },
      registerNativePush: (url, token) => { calls.push(['register', token]); return pending; },
      unregisterNativePush: async () => calls.push(['unregister']),
      generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message
    },
    SERVER_URL: '', PUSH_TOKEN_KEY: 'push',
    document: { querySelector: () => status },
    localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    planningRequest: async (url, options) => { calls.push([options.method]); return {}; },
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    chargerPreferencesNotification: async () => {}, showToast() {}, console: { error() {} }
  };
  vm.runInNewContext(
    extract('    async function activerNotificationsPush(button)', '    function configurerPreferencesNotification()') +
    extract('    async function desactiverNotificationsPush(button)', '    function actualiserCompteurNotifications(count)') +
    'globalThis.enablePush = activerNotificationsPush; globalThis.disablePush = desactiverNotificationsPush;', context
  );
  const enabling = context.enablePush(button);
  button.disabled = false;
  await context.enablePush(button);
  await context.disablePush(button);
  assert.deepEqual(calls, [['register', 'original-token']]);
  assert.equal(stored.has('pushWasDisabled'), false);
  finish({ platform: 'android', token: 'device' });
  await enabling;
  await context.disablePush(button);
  assert.deepEqual(calls, [['register', 'original-token'], ['DELETE']]);
  assert.equal(stored.has('push'), false);
  assert.equal(context.notificationPushOperations.size, 0);
  context.window.registerNativePush = async () => { throw new Error('registration failed'); };
  await context.enablePush(button);
  assert.equal(status.textContent, 'registration failed');
  assert.equal(context.notificationPushOperations.size, 0);
  context.window.registerNativePush = async () => ({ platform: 'android', token: 'new-device' });
  await context.enablePush(button);
  assert.equal(JSON.parse(stored.get('push')).token, 'new-device');
});

function createPushLanguageRace() {
  let authorization = 'Bearer old', finish, reject;
  const pending = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  const stored = new Map([['push', JSON.stringify({ platform: 'android', token: 'device' })]]);
  const status = {}, calls = [];
  const context = {
    connectedUser: { id: 'user', role: 'senior' },
    authHeaders: () => ({ Authorization: authorization }),
    notificationPreferencesSession: { userId: 'user', role: 'senior', authorization },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    window: {
      Capacitor: { getPlatform: () => 'android', isNativePlatform: () => true },
      unregisterNativePush: async () => calls.push({ method: 'unregister' }),
      registerNativePush: async () => { calls.push({ method: 'register' }); return { platform: 'android', token: 'device' }; },
      generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message
    },
    document: { documentElement: { lang: 'fr' }, querySelector: () => status },
    PUSH_TOKEN_KEY: 'push', SERVER_URL: '',
    localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    planningRequest: (url, options) => {
      calls.push({ method: options.method, body: options.body });
      if (options.method === 'PATCH' && calls.filter(call => call.method === 'PATCH').length === 1) return pending;
      return Promise.resolve({});
    },
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    chargerPreferencesNotification: async () => {}, showToast() {}, console: { error() {} }
  };
  vm.runInNewContext(
    extract('    async function synchroniserLangueAbonnementPush()', '    function actualiserSessionPreferencesNotification(user)') +
    extract('    async function activerNotificationsPush(button)', '    function configurerPreferencesNotification()') +
    extract('    async function desactiverNotificationsPush(button)', '    function actualiserCompteurNotifications(count)') +
    'globalThis.sync = synchroniserLangueAbonnementPush; globalThis.enablePush = activerNotificationsPush; globalThis.disablePush = desactiverNotificationsPush;', context
  );
  return {
    context, calls, stored, finish, reject,
    setAuthorization: value => { authorization = value; }
  };
}

test('push deactivation waits for an earlier language update', async () => {
  for (const outcome of ['success', 'failure', 'session-change']) {
    const app = createPushLanguageRace();
    const syncing = app.context.sync();
    const queued = app.context.sync();
    const disabling = app.context.disablePush({ dataset: { role: 'senior' } });
    await app.context.sync();
    assert.deepEqual(app.calls.map(call => call.method), ['PATCH']);
    if (outcome === 'session-change') app.setAuthorization('Bearer new');
    if (outcome === 'failure') app.reject(new Error('network error'));
    else app.finish({});
    await syncing;
    await queued;
    await disabling;
    assert.deepEqual(app.calls.map(call => call.method),
      outcome === 'session-change' ? ['PATCH'] : ['PATCH', 'DELETE']);
    assert.equal(app.stored.has('push'), outcome === 'session-change');
    assert.equal(app.context.notificationPushLanguageSyncs.size, 0);
    assert.equal(app.context.notificationPushOperations.size, 0);
  }
});

test('push activation waits for an earlier language update', async () => {
  const app = createPushLanguageRace();
  const syncing = app.context.sync();
  const enabling = app.context.enablePush({ dataset: { role: 'senior' } });
  assert.deepEqual(app.calls.map(call => call.method), ['PATCH']);
  app.finish({});
  await syncing;
  await enabling;
  assert.deepEqual(app.calls.map(call => call.method), ['PATCH', 'register']);
  assert.equal(app.context.notificationPushOperations.size, 0);
});

test('push language updates are ordered and use the latest language', async () => {
  const app = createPushLanguageRace();
  const first = app.context.sync();
  app.context.document.documentElement.lang = 'en';
  const second = app.context.sync();
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].body.language, 'fr');
  app.finish({});
  await Promise.all([first, second]);
  assert.deepEqual(app.calls.map(call => call.body.language), ['fr', 'en']);
  assert.equal(app.context.notificationPushLanguageSyncs.size, 0);
});

test('language synchronization saves its identifier without overwriting a newer registration', async () => {
  for (const replaced of [false, true]) {
    const app = createPushLanguageRace();
    const syncing = app.context.sync();
    if (replaced) {
      app.stored.set('push', JSON.stringify({ platform: 'android', token: 'device', registrationId: 'new-id' }));
    }
    app.finish({ registrationId: 'old-id' });
    await syncing;
    assert.equal(JSON.parse(app.stored.get('push')).registrationId, replaced ? 'new-id' : 'old-id');
  }
});

test('a session without push ownership can explicitly activate the device', async () => {
  const stored = new Map([['push', JSON.stringify({ platform: 'android', token: 'device' })]]);
  const fields = {}, status = {}, calls = [];
  const button = {
    dataset: { role: 'senior' },
    addEventListener(name, callback) { this[name] = callback; }
  };
  const form = {
    dataset: { role: 'senior' },
    querySelector: key => fields[key] || (fields[key] = {}),
    addEventListener() {}
  };
  const context = {
    connectedUser: { id: 'user', role: 'senior' },
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    notificationPreferencesSession: { userId: 'user', role: 'senior', authorization: 'Bearer session' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(),
    notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    window: {
      Capacitor: { getPlatform: () => 'android' },
      registerNativePush: async () => { calls.push('activate'); return { platform: 'android', token: 'device' }; },
      generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message
    },
    document: {
      documentElement: { lang: 'fr' },
      querySelector: selector => selector.startsWith('.enable-push-button') ? button : status,
      querySelectorAll: selector => selector === '.notification-preferences-form' ? [form]
        : selector === '.enable-push-button' ? [button] : []
    },
    SERVER_URL: '', PUSH_TOKEN_KEY: 'push',
    localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    planningRequest: async () => { const error = new Error('not registered'); error.status = 404; throw error; },
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    chargerPreferencesNotification: async () => {}, showToast() {}, console: { error() {} },
    desactiverNotificationsPush: async () => { calls.push('disable'); }
  };
  vm.runInNewContext(
    extract('    async function synchroniserLangueAbonnementPush()', '    function actualiserSessionPreferencesNotification(user)') +
    extract('    async function activerNotificationsPush(button)', '    async function demanderClotureCompte(button)') +
    'globalThis.sync = synchroniserLangueAbonnementPush; globalThis.configure = configurerPreferencesNotification;', context
  );
  context.configure();
  await context.sync();
  assert.match(status.textContent, /pas inscrit pour cette session/);
  assert.equal(button.textContent, 'Activer les notifications sur cet appareil');
  assert.equal(context.notificationPushUnavailableAuthorization, 'Bearer session');
  await button.click();
  assert.deepEqual(calls, ['activate']);
  assert.equal(context.notificationPushUnavailableAuthorization, null);
  await button.click();
  assert.deepEqual(calls, ['activate', 'disable']);
});

test('a stale language-update failure cannot change the active push control', async () => {
  const app = createPushLanguageRace();
  const syncing = app.context.sync();
  app.context.notificationPushRevision++;
  const error = new Error('not registered');
  error.status = 404;
  app.reject(error);
  await syncing;
  assert.equal(app.context.notificationPushUnavailableAuthorization, null);
  assert.deepEqual(app.calls.map(call => call.method), ['PATCH']);
});

test('a late language failure cannot mark a newer registration unavailable', async () => {
  const app = createPushLanguageRace();
  const button = {}, status = {};
  app.context.document.querySelector = selector => selector.startsWith('.enable-push-button') ? button : status;
  app.stored.set('push', JSON.stringify({ platform: 'android', token: 'device', registrationId: 'old-id' }));
  const syncing = app.context.sync();
  assert.equal(app.calls[0].body.registrationId, 'old-id');
  const replacement = JSON.stringify({ platform: 'android', token: 'device', registrationId: 'new-id' });
  app.stored.set('push', replacement);
  const error = new Error('not registered');
  error.status = 404;
  app.reject(error);
  await syncing;
  assert.equal(app.context.notificationPushUnavailableAuthorization, null);
  assert.equal(app.stored.get('push'), replacement);
  assert.equal(button.textContent, undefined);
  assert.equal(status.textContent, undefined);
});

test('an expired session is reported only for the current push registration', async () => {
  for (const replaced of [false, true]) {
    const app = createPushLanguageRace();
    const button = {}, status = {};
    app.context.document.querySelector = selector => selector.startsWith('.enable-push-button') ? button : status;
    const syncing = app.context.sync();
    if (replaced) app.stored.set('push', JSON.stringify({ platform: 'android', token: 'device', registrationId: 'new-id' }));
    const error = new Error('expired');
    error.status = 401;
    app.reject(error);
    await syncing;
    assert.equal(button.disabled, replaced ? undefined : true);
    assert.equal(status.textContent, replaced ? undefined : 'Votre session a expiré. Reconnectez-vous.');
    assert.equal(app.context.notificationPushUnavailableAuthorization, null);
  }
});

test('a later successful language check restores the push control', async () => {
  const app = createPushLanguageRace();
  const button = {}, status = {};
  app.context.document.querySelector = selector => selector.startsWith('.enable-push-button') ? button : status;
  const first = app.context.sync();
  const error = new Error('not registered');
  error.status = 404;
  app.reject(error);
  await first;
  assert.equal(app.context.notificationPushUnavailableAuthorization, 'Bearer old');
  app.stored.set('push', JSON.stringify({ platform: 'android', token: 'device', registrationId: 'new-id' }));
  app.context.planningRequest = async () => ({ registrationId: 'new-id' });
  await app.context.sync();
  assert.equal(app.context.notificationPushUnavailableAuthorization, null);
  assert.equal(button.textContent, 'Désactiver les notifications sur cet appareil');
  assert.equal(button.disabled, false);
  assert.equal(status.textContent, 'Cet appareil est inscrit pour les notifications push.');
});

test('a late push deactivation does not change the new session on this device', async () => {
  let authorization = 'Bearer old', finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const stored = new Map([['push', JSON.stringify({ platform: 'web', token: 'old-token' })]]);
  const status = {}, button = { dataset: { role: 'aidant' } };
  const context = {
    connectedUser: { id: 'user', role: 'aidant' },
    authHeaders: () => ({ Authorization: authorization }),
    notificationPreferencesSession: { userId: 'user', role: 'aidant', authorization },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    navigator: { serviceWorker: { getRegistration: async () => { throw new Error('must not touch the device'); } } },
    document: { querySelector: () => status },
    localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    PUSH_TOKEN_KEY: 'push',
    planningRequest: async () => pending,
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    chargerPreferencesNotification: async () => {}, showToast: () => { throw new Error('stale toast'); }, console: { error() {} }
  };
  vm.runInNewContext(
    `${extract('    async function desactiverNotificationsPush(button)', '    function actualiserCompteurNotifications(count)')}\n` +
    'globalThis.disablePush = desactiverNotificationsPush;', context
  );
  const disabling = context.disablePush(button);
  await new Promise(setImmediate);
  authorization = 'Bearer new';
  const newPush = JSON.stringify({ platform: 'web', token: 'new-token' });
  stored.set('push', newPush);
  finish({});
  await disabling;
  assert.equal(stored.get('push'), newPush);
  assert.equal(stored.has('pushWasDisabled'), false);
  assert.equal(status.textContent, undefined);
});

test('a late push deactivation preserves a newer registration in the same session', async () => {
  const app = createPushLanguageRace();
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const calls = [];
  app.stored.set('push', JSON.stringify({ platform: 'android', token: 'device', registrationId: 'old-id' }));
  app.context.planningRequest = (url, options) => { calls.push(options); return pending; };
  app.context.chargerPreferencesNotification = async () => { calls.push('refresh'); };
  app.context.showToast = () => { throw new Error('must not display stale success'); };
  const disabling = app.context.disablePush({ dataset: { role: 'senior' } });
  app.stored.set('push', JSON.stringify({ platform: 'android', token: 'device', registrationId: 'new-id' }));
  finish({});
  await disabling;
  assert.equal(calls[0].body.registrationId, 'old-id');
  assert.equal(calls[1], 'refresh');
  assert.equal(JSON.parse(app.stored.get('push')).registrationId, 'new-id');
  assert.equal(app.stored.has('pushWasDisabled'), false);
});

test('a later activation is not reported as disabled after preferences refresh', async () => {
  const app = createPushLanguageRace();
  const status = {}, toasts = [];
  let finish, refreshes = 0;
  const pending = new Promise(resolve => { finish = resolve; });
  app.context.document.querySelector = () => status;
  app.context.planningRequest = async () => ({});
  app.context.chargerPreferencesNotification = async () => {
    refreshes++;
    if (refreshes === 1) await pending;
    status.textContent = 'registered';
  };
  app.context.showToast = (...args) => toasts.push(args);
  const disabling = app.context.disablePush({ dataset: { role: 'senior' } });
  await new Promise(setImmediate);
  const replacement = JSON.stringify({ platform: 'android', token: 'device', registrationId: 'new-id' });
  app.stored.set('push', replacement);
  app.stored.delete('pushWasDisabled');
  finish();
  await disabling;
  assert.equal(app.stored.get('push'), replacement);
  assert.equal(refreshes, 2);
  assert.equal(status.textContent, 'registered');
  assert.deepEqual(toasts, []);
});

test('a push ownership conflict does not unsubscribe the device', async () => {
  const stored = new Map([['push', JSON.stringify({ platform: 'web', token: 'shared-token' })]]);
  const status = {}, button = { dataset: { role: 'aidant' } }, toasts = [];
  let unsubscribed = false;
  const context = {
    connectedUser: { id: 'user', role: 'aidant' },
    authHeaders: () => ({ Authorization: 'Bearer old' }),
    notificationPreferencesSession: { userId: 'user', role: 'aidant', authorization: 'Bearer old' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    navigator: { serviceWorker: { getRegistration: async () => {
      unsubscribed = true;
      throw new Error('device must not be touched');
    } } },
    document: { querySelector: () => status },
    localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    PUSH_TOKEN_KEY: 'push',
    planningRequest: async () => { throw new Error('Cet appareil est utilisé par une autre session.'); },
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    showToast: (...args) => toasts.push(args)
  };
  vm.runInNewContext(
    `${extract('    async function desactiverNotificationsPush(button)', '    function actualiserCompteurNotifications(count)')}\n` +
    'globalThis.disablePush = desactiverNotificationsPush;', context
  );
  await context.disablePush(button);
  assert.equal(unsubscribed, false);
  assert.equal(stored.has('push'), true);
  assert.equal(stored.has('pushWasDisabled'), false);
  assert.match(status.textContent, /autre session/);
  assert.equal(toasts[0][1], false);
});

test('removing a legacy iOS push registration leaves activation disabled', async () => {
  const stored = new Map([['push', JSON.stringify({ platform: 'ios', token: 'legacy-token' })]]);
  const status = {};
  const button = { dataset: { role: 'senior' } };
  const calls = [];
  const context = {
    connectedUser: { id: 'user', role: 'senior' },
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    notificationPreferencesSession: { userId: 'user', role: 'senior', authorization: 'Bearer session' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    window: {
      Capacitor: { getPlatform: () => 'ios', isNativePlatform: () => true },
      unregisterNativePush: async () => calls.push('unregister'),
      generationLiaisonTranslate: text => text
    },
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    document: { querySelector: () => status },
    localStorage: {
      getItem: key => stored.get(key) || null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: key => stored.delete(key)
    },
    PUSH_TOKEN_KEY: 'push',
    planningRequest: async (path, options) => calls.push({ path, method: options.method, body: options.body, includeSenior: options.includeSenior }),
    chargerPreferencesNotification: async () => {},
    showToast: () => {}
  };
  vm.runInNewContext(
    `${extract('    async function desactiverNotificationsPush(button)', '    function actualiserCompteurNotifications(count)')}\n` +
    'globalThis.disablePush = desactiverNotificationsPush;', context
  );
  await context.disablePush(button);
  assert.equal(calls[0].method, 'DELETE');
  assert.equal(calls[0].includeSenior, false);
  assert.equal(calls[0].body.platform, 'ios');
  assert.equal(calls.length, 1);
  assert.equal(stored.has('push'), false);
  assert.equal(button.disabled, true);
});

test('disabling web push preserves the device subscription for a later activation', async () => {
  const stored = new Map([['push', JSON.stringify({ platform: 'web', token: 'device' })]]);
  const calls = [], status = {}, button = { dataset: { role: 'aidant' } };
  let unsubscribed = false;
  const subscription = {
    toJSON: () => ({ endpoint: 'https://push.example.test/device' }),
    unsubscribe: async () => { unsubscribed = true; }
  };
  const context = {
    connectedUser: { id: 'user', role: 'aidant' },
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    notificationPreferencesSession: { userId: 'user', role: 'aidant', authorization: 'Bearer session' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    window: { PushManager: {}, Notification: {}, generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    Notification: { permission: 'granted' },
    navigator: { serviceWorker: {
      getRegistration: async () => ({ pushManager: { getSubscription: async () => subscription } }),
      register: async () => ({ pushManager: { getSubscription: async () => subscription } })
    } },
    document: { documentElement: { lang: 'fr' }, querySelector: () => status },
    localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    PUSH_TOKEN_KEY: 'push',
    planningRequest: async (url, options) => {
      calls.push({ url, options });
      return url.endsWith('/config') ? { webPushPublicKey: 'key' } : {};
    },
    afficherTexteNotification: (element, text) => { element.textContent = text; },
    chargerPreferencesNotification: async () => {}, showToast() {}
  };
  vm.runInNewContext(
    extract('    async function activerNotificationsPush(button)', '    function configurerPreferencesNotification()') +
    extract('    async function desactiverNotificationsPush(button)', '    function actualiserCompteurNotifications(count)') +
    'globalThis.enablePush = activerNotificationsPush; globalThis.disablePush = desactiverNotificationsPush;', context
  );
  await context.disablePush(button);
  assert.equal(stored.has('push'), false);
  assert.equal(unsubscribed, false);
  await context.enablePush(button);
  assert.equal(unsubscribed, false);
  assert.equal(JSON.parse(JSON.parse(stored.get('push')).token).endpoint, 'https://push.example.test/device');
  assert.deepEqual(calls.map(call => call.options.method || 'GET'), ['DELETE', 'GET', 'POST']);
});

test('emergency choices retain safety guidance, confirmation and local numbers', () => {
  const emergency = extract('<section class="form-card emergency-call-card"', '<section class="form-card" id="notifications-panel-senior"');
  assert.doesNotMatch(emergency, /<summary>Explications sur l’appel<\/summary>/);
  assert.match(emergency, /En France, utilisez ces numéros\. Dans un autre pays, contactez les secours locaux\./);
  assert.match(emergency, /<button type="button" data-emergency-number="15">/);
  assert.match(emergency, /<button type="button" data-emergency-number="112">/);
  assert.match(emergency, /<details id="senior-lost-guidance">\s*<summary>Je suis perdu<\/summary>/);
  assert.match(emergency, /Aucun proche n’est prévenu automatiquement et aucune position n’est envoyée/);
  assert.match(emergency, /id="urgent-aidant-start" disabled/);
  assert.match(emergency, /<summary>Autre numéro de secours local<\/summary>\s*<form id="local-emergency-form"/);
  assert.match(emergency, /<\/details>\s*<div class="emergency-call-actions">\s*<button type="button" id="emergency-call-confirm-click">/);
  assert.match(emergency, /<\/div>\s*<p id="emergency-call-status"[^>]*role="status"/);
  assert.match(emergency, /vous devrez lancer l’appel sur votre téléphone/i);
});

test('a known local emergency number opens the dialer without notifying caregivers', () => {
  const form = { addEventListener(type, handler) { this[type] = handler; } };
  const number = {
    value: '', attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
    focus() { this.focused = true; },
    scrollIntoView() { this.scrolled = true; }
  };
  const status = { textContent: '' };
  const elements = {
    'local-emergency-form': form,
    'local-emergency-number': number,
    'local-emergency-status': status
  };
  const context = {
    document: { getElementById: id => elements[id] },
    window: { location: { href: '' }, generationLiaisonTranslate: text => text }
  };
  vm.runInNewContext(extract("    function actualiserNumeroSecoursLocal()", '    let emergencyNumberSelected = null;'), context);
  const event = { preventDefault() {} };
  for (const invalid of ['', '12#34', 'tel:112', '1234567890123456']) {
    number.value = invalid;
    form.submit(event);
    assert.equal(context.window.location.href, '');
    assert.match(status.textContent, /chiffres uniquement/);
    assert.equal(number.attributes['aria-invalid'], 'true');
    assert.equal(number.focused, true);
  }
  context.actualiserNumeroSecoursLocal();
  assert.equal(number.attributes['aria-invalid'], undefined);
  assert.equal(status.textContent, '');
  number.value = ' 911 ';
  form.submit(event);
  assert.equal(context.window.location.href, 'tel:911');
  assert.match(status.textContent, /Aucun aidant/);
  number.value = '+44123';
  form.submit(event);
  assert.equal(context.window.location.href, 'tel:+44123');
});

test('emergency calls require confirmation and can be confirmed again after a completed attempt', async () => {
  const makeElement = () => ({
    hidden: true, disabled: false, textContent: '', listeners: {},
    addEventListener(type, handler) { this.listeners[type] = handler; },
    removeAttribute(name) { delete this[name]; }
  });
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  const numbers = ['15', '112'].map(number => ({ ...makeElement(), dataset: { emergencyNumber: number } }));
  const controls = ['emergency-call-confirm-click', 'emergency-call-confirm-voice', 'emergency-call-cancel'].map(element);
  element('emergency-call-confirmation').querySelectorAll = () => controls;
  const requests = [];
  const timers = new Map();
  let nextTimer = 0;
  const context = {
    connectedUser: { id: 'senior-1', role: 'senior' },
    authHeaders: () => ({ Authorization: 'Bearer senior-1' }),
    emergencyVoiceRecognition: null,
    emergencyVoiceStopRequested: false,
    emergencyVoiceStopTimer: null,
    emergencyVoiceStopTimedOut: false,
    emergencyVoiceStopNotice: null,
    stopReadAloud() {},
    document: {
      getElementById: element,
      querySelectorAll: selector => selector === '[data-emergency-number]' ? numbers : []
    },
    window: {
      location: { href: '' },
      setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
      clearTimeout(id) { timers.delete(id); },
      generationLiaisonTranslate: text => text
    },
    planningRequest: async (url, options) => {
      requests.push({ url, number: options.body.number, confirmed: options.body.confirmed });
      return { notificationsQueued: 0 };
    }
  };
  vm.runInNewContext(
    extract('    let emergencyNumberSelected = null;', '    function afficherCheckinBienEtre(checkin)'), context
  );
  numbers[1].listeners.click();
  assert.equal(element('emergency-call-confirmation').hidden, false);
  assert.equal(requests.length, 0);
  assert.equal(context.window.location.href, '');
  element('emergency-call-confirm-click').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests[0], { url: '/api/emergency-alert', number: '112', confirmed: true });
  assert.equal(context.window.location.href, 'tel:112');
  assert.ok(controls.every(button => !button.disabled));
  numbers[0].listeners.click();
  assert.equal(element('emergency-call-confirmation').hidden, false);
  assert.equal(element('emergency-call-confirm-click').disabled, false);
  let recognition;
  context.window.generationLiaisonLocale = () => 'en-US';
  context.window.SpeechRecognition = class {
    constructor() { recognition = this; }
    start() {}
    abort() { this.aborted = true; this.abortCount = (this.abortCount || 0) + 1; }
  };
  element('emergency-call-confirm-voice').listeners.click({ currentTarget: element('emergency-call-confirm-voice') });
  assert.equal(recognition.lang, 'fr-FR');
  for (const phrase of ['Je ne confirme pas : je confirme l’appel d’urgence', 'Ne dites pas je confirme l’appel d’urgence']) {
    recognition.onresult({ results: [[{ transcript: phrase }]] });
    assert.equal(requests.length, 1);
    assert.equal(context.window.location.href, 'tel:112');
    assert.match(element('emergency-call-status').textContent, /phrase n’a pas été reconnue/i);
  }
  recognition.onresult({ results: [[{ transcript: 'Je confirme l’appel d’urgence' }]] });
  assert.equal(recognition.aborted, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests[1], { url: '/api/emergency-alert', number: '15', confirmed: false });
  assert.equal(context.window.location.href, 'tel:15');
  assert.equal(element('emergency-call-confirm-voice').disabled, true);
  assert.equal(element('emergency-call-confirm-click').disabled, false);
  recognition.onend();
  assert.equal(element('emergency-call-confirm-voice').disabled, false);

  context.window.location.href = '';
  context.document.addEventListener = (name, handler) => { context.document[name] = handler; };
  context.annulerDicteeMessage = () => {};
  context.annulerDicteeTache = () => {};
  context.annulerPropositionTache = () => {};
  const visibilityStart = source.lastIndexOf("    document.addEventListener('visibilitychange', () => {");
  const visibilityEnd = source.indexOf('    });', visibilityStart);
  vm.runInNewContext(source.slice(visibilityStart, visibilityEnd + '    });'.length), context);
  context.window.addEventListener = (name, handler) => { context.window[name] = handler; };
  vm.runInNewContext("window.addEventListener('pagehide', interrompreConfirmationVocaleUrgence);", context);
  assert.match(source, /window\.addEventListener\('pagehide', interrompreConfirmationVocaleUrgence\)/);
  numbers[1].listeners.click();
  element('emergency-call-confirm-voice').listeners.click({ currentTarget: element('emergency-call-confirm-voice') });
  const hiddenRecognition = recognition;
  context.document.hidden = true;
  context.document.visibilitychange();
  context.window.pagehide();
  assert.equal(hiddenRecognition.aborted, true);
  assert.equal(hiddenRecognition.abortCount, 1);
  assert.match(element('emergency-call-status').textContent, /Arrêt du micro en cours/);
  hiddenRecognition.onresult({ results: [[{ transcript: 'Je confirme l’appel d’urgence' }]] });
  assert.equal(requests.length, 2);
  assert.equal(context.window.location.href, '');
  const [stopTimerId, stopTimer] = [...timers.entries()].find(([, timer]) => timer.delay === 10000);
  assert.ok(stopTimer);
  timers.delete(stopTimerId);
  stopTimer.callback();
  assert.match(element('emergency-call-status').textContent, /n’a pas été confirmé/);
  assert.equal(element('emergency-call-confirm-click').disabled, false);
  context.window.generationLiaisonTranslate = text => text === 'Le micro est arrêté. Vous pouvez réessayer ou confirmer avec le bouton.'
    ? 'The microphone has stopped. You can try again or confirm using the button.' : text;
  hiddenRecognition.onend();
  assert.match(element('emergency-call-status').textContent, /microphone has stopped/);
  context.window.generationLiaisonTranslate = text => text;

  numbers[1].listeners.click();
  element('emergency-call-confirm-voice').listeners.click({ currentTarget: element('emergency-call-confirm-voice') });
  recognition.onerror({ error: 'not-allowed' });
  recognition.onresult({ results: [[{ transcript: 'Je confirme l’appel d’urgence' }]] });
  assert.equal(requests.length, 2);
  assert.equal(context.window.location.href, '');
  recognition.onend();

  numbers[1].listeners.click();
  element('emergency-call-confirm-voice').listeners.click({ currentTarget: element('emergency-call-confirm-voice') });
  recognition.abort = () => recognition.onend();
  context.interrompreConfirmationVocaleUrgence();
  assert.match(element('emergency-call-status').textContent, /micro est arrêté/);
  assert.equal(element('emergency-call-confirm-voice').disabled, false);

  numbers[1].listeners.click();
  element('emergency-call-confirm-voice').listeners.click({ currentTarget: element('emergency-call-confirm-voice') });
  const replacedRecognition = recognition;
  numbers[0].listeners.click();
  assert.equal(replacedRecognition.aborted, true);
  replacedRecognition.onresult({ results: [[{ transcript: 'Je confirme l’appel d’urgence' }]] });
  assert.equal(requests.length, 2);
  assert.equal(context.window.location.href, '');
  element('emergency-call-status').textContent = 'Message plus récent';
  const [replacementTimerId, replacementTimer] = [...timers.entries()].find(([, timer]) => timer.delay === 10000);
  timers.delete(replacementTimerId);
  replacementTimer.callback();
  assert.equal(element('emergency-call-status').textContent, 'Message plus récent');
  replacedRecognition.onend();
  assert.equal(element('emergency-call-status').textContent, 'Message plus récent');

  numbers[1].listeners.click();
  element('emergency-call-confirm-voice').listeners.click({ currentTarget: element('emergency-call-confirm-voice') });
  const cancelledRecognition = recognition;
  element('emergency-call-cancel').listeners.click();
  assert.equal(cancelledRecognition.aborted, true);
  numbers[0].listeners.click();
  cancelledRecognition.onresult({ results: [[{ transcript: 'Je confirme l’appel d’urgence' }]] });
  cancelledRecognition.onerror({ error: 'aborted' });
  assert.equal(requests.length, 2);
  assert.equal(context.window.location.href, '');
  assert.match(element('emergency-call-status').textContent, /Arrêt du micro en cours/);
  element('emergency-call-confirm-click').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests[2], { url: '/api/emergency-alert', number: '15', confirmed: true });
  assert.equal(element('emergency-call-confirm-voice').disabled, true);
  assert.equal(element('emergency-call-confirm-click').disabled, false);
  cancelledRecognition.onend();
  assert.equal(element('emergency-call-confirm-voice').disabled, false);

  let resolveSlowRequest;
  context.planningRequest = () => new Promise(resolve => { resolveSlowRequest = resolve; });
  numbers[1].listeners.click();
  element('emergency-call-confirm-voice').listeners.click({ currentTarget: element('emergency-call-confirm-voice') });
  recognition.onresult({ results: [[{ transcript: 'Je confirme l’appel d’urgence' }]] });
  const [requestTimerId, requestTimer] = [...timers.entries()].reverse().find(([, timer]) => timer.delay === 1500);
  timers.delete(requestTimerId);
  requestTimer.callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element('emergency-call-confirm-voice').disabled, true);
  recognition.onend();
  assert.equal(element('emergency-call-confirm-voice').disabled, false);
  resolveSlowRequest({ notificationsQueued: 0 });
  await new Promise(resolve => setImmediate(resolve));

  context.window.location.href = '';
  numbers[1].listeners.click();
  element('emergency-call-confirm-voice').listeners.click({ currentTarget: element('emergency-call-confirm-voice') });
  const previousAccountRecognition = recognition;
  context.reinitialiserConfirmationUrgence();
  assert.equal(previousAccountRecognition.aborted, true);
  assert.equal(element('emergency-call-confirmation').hidden, true);
  previousAccountRecognition.onresult({ results: [[{ transcript: 'Je confirme l’appel d’urgence' }]] });
  element('emergency-call-confirm-click').listeners.click();
  assert.equal(requests.length, 3);
  assert.equal(context.window.location.href, '');
  previousAccountRecognition.onend();
});

test('late emergency alerts cannot affect a different account or its new request', async () => {
  for (const timing of ['before-timeout', 'after-timeout', 'changed-token']) {
    const makeElement = () => ({
      hidden: true, disabled: false, textContent: '', listeners: {},
      addEventListener(type, handler) { this.listeners[type] = handler; },
      removeAttribute(name) { delete this[name]; }
    });
    const elements = new Map();
    const element = id => {
      if (!elements.has(id)) elements.set(id, makeElement());
      return elements.get(id);
    };
    const numbers = ['112', '15'].map(number => ({ ...makeElement(), dataset: { emergencyNumber: number } }));
    const controls = ['emergency-call-confirm-click', 'emergency-call-confirm-voice', 'emergency-call-cancel'].map(element);
    element('emergency-call-confirmation').querySelectorAll = () => controls;
    const requests = [], timers = [];
    let token = 'first';
    const context = {
      connectedUser: { id: 'first', role: 'senior' },
      authHeaders: () => ({ Authorization: `Bearer ${token}` }),
      emergencyVoiceRecognition: null, emergencyVoiceStopRequested: false,
      emergencyVoiceStopTimer: null, emergencyVoiceStopTimedOut: false, emergencyVoiceStopNotice: null,
      document: { getElementById: element, querySelectorAll: () => numbers },
      window: {
        location: { href: '' }, generationLiaisonTranslate: text => text,
        setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; },
        clearTimeout() {}
      },
      planningRequest: (url, options) => new Promise(resolve => requests.push({ url, options, resolve }))
    };
    vm.runInNewContext(extract('    let emergencyNumberSelected = null;', '    function afficherCheckinBienEtre(checkin)'), context);
    numbers[0].listeners.click();
    element('emergency-call-confirm-click').listeners.click();
    assert.equal(requests.length, 1);
    if (timing === 'after-timeout') {
      timers.find(timer => timer.delay === 1500).callback();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(context.window.location.href, 'tel:112');
    }
    if (timing === 'changed-token') {
      token = 'replacement';
      requests[0].resolve({ notificationsQueued: 7 });
      await new Promise(resolve => setImmediate(resolve));
    } else {
      context.reinitialiserConfirmationUrgence();
      context.connectedUser = { id: 'second', role: 'senior' };
      token = 'second';
    }
    context.window.location.href = '';
    assert.equal(element('emergency-call-confirmation').hidden, true);
    assert.equal(element('emergency-call-next-action').hidden, true);
    assert.equal(element('emergency-call-status').textContent, '');
    assert.equal(element('emergency-call-link').href, undefined);
    numbers[1].listeners.click();
    element('emergency-call-confirm-click').listeners.click();
    assert.equal(requests.length, 2);
    if (timing !== 'changed-token') requests[0].resolve({ notificationsQueued: 7 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(context.window.location.href, '');
    assert.equal(element('emergency-call-confirmation').hidden, false);
    assert.match(element('emergency-call-status').textContent, /Préparation/);
    assert.equal(controls[0].disabled, true);
    requests[1].resolve({ notificationsQueued: 0 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(context.window.location.href, 'tel:15');
    assert.match(element('emergency-call-status').textContent, /Aucun contact/);
    assert.equal(controls[0].disabled, false);
  }
});

test('professional QR check-in validates the token format before recording an assigned visit', async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { disabled: false, value: '', textContent: '' });
    return elements.get(id);
  };
  const requests = [];
  let refreshed = 0;
  const context = {
    connectedUser: { role: 'pro', id: 'professional-id' },
    document: { getElementById: element },
    window: {
      generationLiaisonTranslate: text => text,
      generationLiaisonTranslateError: error => error
    },
    planningRequest: async (url, options) => {
      requests.push({ url, options });
      return { stage: 'arrived' };
    },
    chargerPlanningPro: async () => { refreshed++; }
  };
  vm.runInNewContext(
    extract('    async function validerArriveeParQr(rawCode)', '    async function demarrerScanQrVisite()'),
    context
  );
  await context.validerArriveeParQr('not-a-qr');
  assert.equal(requests.length, 0);
  assert.match(element('pro-home-visit-qr-status').textContent, /QR non reconnu/);
  await context.validerArriveeParQr(`GLV1:${'a'.repeat(43)}`);
  assert.equal(requests[0].url, '/api/planning/visits/qr-arrival');
  assert.equal(requests[0].options.body.token, 'a'.repeat(43));
  assert.equal(element('pro-home-visit-qr-code').value, '');
  assert.equal(element('pro-home-visit-qr-status').textContent, 'Arrivée enregistrée pour votre visite.');
  assert.equal(refreshed, 1);
});

test('professional messages shortcut stays separate from today', () => {
  assert.match(source, /#pro-notifications-tile\s*\{\s*width:\s*100%;\s*\}/);
  assert.match(source, /id="home-informations-pro"/);
  assert.doesNotMatch(source, /id="home-notification-count-pro"/);
});

test('focus indicators cover form fields and controls across account screens', () => {
  assert.match(source, /input:focus, select:focus, textarea:focus\s*\{\s*outline:\s*3px solid #163b72/);
  assert.match(source, /\.screen-container :is\(button, a, summary\):focus-visible\s*\{\s*outline:\s*3px solid #163b72/);
});

test('mobile navigation has a skip link and reports the current page', () => {
  assert.match(source, /class="skip-link" href="#screen-senior" onclick="allerAuContenu\(event\)"/);
  assert.match(source, /function allerAuContenu\(event\)/);
  assert.match(source, /n\.removeAttribute\('aria-current'\)/);
  assert.match(source, /activeNav\.setAttribute\('aria-current', 'page'\)/);
});

test('the notification shortcut opens the separate page', () => {
  const calls = [];
  const context = {
    connectedUser: { role: 'senior' },
    switchScreen: screen => calls.push(screen),
    document: { body: { classList: { toggle() {} } }, getElementById: () => ({ open: false }) }
  };
  vm.runInNewContext(
    `${extract('    function ouvrirNotifications(', '    function ouvrirAgenda()')}\n` +
    'globalThis.openNotifications = ouvrirNotifications;', context
  );
  context.openNotifications();
  assert.deepEqual(calls, ['messages']);
});

test('opening an inbox message loads correspondents only once while regular navigation still loads them', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const elements = new Map();
    const element = id => {
      if (!elements.has(id)) elements.set(id, {
        value: '', open: false, classList: { add() {} },
        scrollIntoView() {}
      });
      return elements.get(id);
    };
    let contactLoads = 0;
    const context = {
      connectedUser: { id: role, role, verificationStatus: 'approved' },
      videoCallState: { active: false },
      document: { body: { classList: { toggle() {} } }, getElementById: element, querySelectorAll: () => [] },
      fermerPanneauxOuverts() {},
      annulerDicteeMessage() {},
      annulerDicteeTache() {},
      annulerPropositionTache() {},
      annulerPropositionMessage() {},
      reinitialiserChargementConversationSenior() {},
      sauvegarderBrouillonMessage() {},
      appliquerChangementCorrespondantMessage() {},
      arreterAccueilLouis() {},
      fermerAccueilLouis() {},
      effacerApercuLouis() {},
      stopReadAloud() {},
      interrompreConfirmationVocaleUrgence() {},
      chargerNotifications() {},
      chargerMessagesSecurite() {},
      chargerCorrespondants: async () => { contactLoads++; return true; },
      ouvrirConversation: async () => true,
      showToast: message => { throw new Error(message); }
    };
    vm.runInNewContext(
      extract('    function switchScreen(', '    function ouvrirAgenda()') +
      extract('    async function ouvrirMessageDepuisBoite(role, message)', '    async function chargerBoiteReception(role)'),
      context
    );
    context.ouvrirNotifications();
    assert.equal(contactLoads, 1);
    contactLoads = 0;
    await context.ouvrirMessageDepuisBoite(role, { id: 'message', senderUserId: 'contact' });
    assert.equal(contactLoads, 1);
    assert.equal(element(`message-contact-${role}`).value, 'contact');
    assert.equal(element(`message-details-${role}`).open, true);
    if (role === 'aidant') {
      contactLoads = 0;
      await context.ouvrirMessageDepuisBoite(role, { safety: true });
      assert.equal(contactLoads, 1);
      assert.equal(element('safety-messages-details').open, true);
    }
  }
});

test('opening an inbox conversation restores only its own draft, including without storage', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    for (const storageAvailable of [true, false]) {
      const elements = new Map(), storage = new Map();
      const element = id => {
        if (!elements.has(id)) elements.set(id, {
          value: '', textContent: '', hidden: false, children: ['old'],
          replaceChildren(...children) { this.children = children; },
          scrollIntoView() {}
        });
        return elements.get(id);
      };
      const context = {
        connectedUser: { id: 'user', role },
        document: { getElementById: element },
        sessionStorage: {
          setItem(key, value) { if (!storageAvailable) throw new Error('blocked'); storage.set(key, value); },
          getItem(key) { if (!storageAvailable) throw new Error('blocked'); return storage.get(key) || null; },
          removeItem(key) { if (!storageAvailable) throw new Error('blocked'); storage.delete(key); }
        },
        console: { warn() {} },
        typeDuringLoad: true,
        ouvrirNotifications() {}, annulerDicteeMessage() {}, annulerPropositionMessage() {},
        reinitialiserChargementConversationSenior() {},
        chargerCorrespondants: async () => {
          if (context.typeDuringLoad) {
            input.value = 'Brouillon saisi pendant le chargement';
            context.typeDuringLoad = false;
          }
          return true;
        },
        ouvrirConversation: async () => true,
        showToast: message => { throw new Error(message); }
      };
      vm.runInNewContext(
        extract('    function mettreAJourCompteurMessage(role)', '    function configurerCompteursMessages()') +
        extract('    async function ouvrirMessageDepuisBoite(role, message)', '    async function chargerBoiteReception(role)'),
        context
      );
      const select = element(`message-contact-${role}`);
      const input = element(`message-text-${role}`);
      select.value = 'bob';
      input.value = 'Brouillon pour Bob';
      context.sauvegarderBrouillonMessage(role);
      select.value = 'alice';
      input.value = 'Brouillon pour Alice';
      await context.ouvrirMessageDepuisBoite(role, { id: '1', senderUserId: 'bob' });
      assert.equal(input.value, 'Brouillon pour Bob');
      select.value = 'alice';
      context.restaurerBrouillonMessage(role);
      assert.equal(input.value, 'Brouillon saisi pendant le chargement');
      select.value = 'bob';
      context.restaurerBrouillonMessage(role);
      assert.deepEqual(element(`message-list-${role}`).children, []);
      await context.ouvrirMessageDepuisBoite(role, { id: '2', senderUserId: 'carol' });
      assert.equal(input.value, '');
      await context.ouvrirMessageDepuisBoite(role, { id: '3', senderUserId: 'alice' });
      assert.equal(input.value, 'Brouillon saisi pendant le chargement');
      context.effacerBrouillonsMessages();
    }
  }
});

test('opening a senior message notification opens the separate page and conversation', async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      open: false, value: '', children: [],
      replaceChildren(...children) { this.children = children; },
      scrollIntoView() { this.scrolled = true; },
      append() {}
    });
    return elements.get(id);
  };
  const id = '0b4a1f2c-1234-4567-8123-123456789abc';
  const calls = [];
  const context = {
    pendingNotificationId: id, notificationOpeningRevision: 0, authHeaders: () => ({ Authorization: 'Bearer session' }),
    connectedUser: { id: 'senior', role: 'senior' },
    window: {
      pendingPushNotificationId: '',
      location: { href: `https://example.test/app-mobile.html?notification=${id}` },
      history: { replaceState() {} },
      generationLiaisonTranslateError: message => message
    },
    document: {
      getElementById: element,
      createElement: () => ({ append() {} })
    },
    URL,
    chargerMessagesAdministration: async () => ({ announcements: [] }),
    switchScreen: screen => calls.push([screen]),
    seniorLinksRequest: async () => ({
      type: 'private_message', senderUserId: 'contact', entityId: 'message',
      title: 'Message', message: 'Bonjour', createdAt: '2026-01-01'
    }),
    makeTextElement: () => ({}),
    formatDateTime: () => '',
    annulerDicteeMessage() {},
    annulerPropositionMessage() {},
    reinitialiserChargementConversationSenior() {},
    chargerCorrespondants: async () => true,
    ouvrirConversation: async (role, focus) => { calls.push([role, focus]); return true; },
    showToast: message => { throw new Error(message); }
  };
  vm.runInNewContext(
    extract('    function mettreAJourCompteurMessage(role)', '    function configurerCompteursMessages()') +
    extract('        function contenuNotification(notification)', '        let pendingNotificationId') +
    extract('        window.handlePendingNotification = async () => {',
      "        window.addEventListener('generation-notification-opened'"), context
  );
  element('message-contact-senior').value = 'contact';
  element('message-text-senior').value = 'Brouillon pour ce contact';
  context.sauvegarderBrouillonMessage('senior');
  element('message-contact-senior').value = 'autre';
  element('message-text-senior').value = 'Brouillon privé pour une autre personne';
  await context.window.handlePendingNotification();
  assert.equal(element('message-text-senior').value, 'Brouillon pour ce contact');
  element('message-contact-senior').value = 'autre';
  context.restaurerBrouillonMessage('senior');
  assert.equal(element('message-text-senior').value, 'Brouillon privé pour une autre personne');
  assert.equal(element('message-details-senior').open, true);
  assert.equal(element('messages-senior').scrolled, true);
  assert.deepEqual(calls, [['messages'], ['senior', 'message']]);
});

test('a notification in a closed tab is not marked visible', () => {
  const rect = { top: 0, bottom: 100, left: 0, right: 100, height: 100, width: 100 };
  const card = { isConnected: true, closest: () => ({}), getBoundingClientRect: () => rect };
  const context = {
    connectedUser: { id: 'user', role: 'aidant' },
    document: { hidden: false, getElementById: () => ({ classList: { contains: () => true }, getBoundingClientRect: () => rect }) },
    window: { innerWidth: 100, innerHeight: 100 }, Math
  };
  vm.runInNewContext(`${extract('    function notificationVisible(entry)', '    function surveillerNotificationsVisibles()')}\nglobalThis.visible = notificationVisible;`, context);
  const entry = { userId: 'user', role: 'aidant', card };
  assert.equal(context.visible(entry), false);
  card.closest = () => null;
  assert.equal(context.visible(entry), true);
});

test('opening a professional notification shows it in today and marks it read', async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      open: false, replaceChildren() {}, scrollIntoView() { this.scrolled = true; }
    });
    return elements.get(id);
  };
  const id = '0b4a1f2c-1234-4567-8123-123456789abc';
  const requests = [];
  const context = {
    pendingNotificationId: id, notificationOpeningRevision: 0, authHeaders: () => ({ Authorization: 'Bearer session' }),
    connectedUser: { id: 'pro', role: 'pro', verificationStatus: 'approved' },
    window: { pendingPushNotificationId: '', location: { href: `https://example.test/?notification=${id}` }, history: { replaceState() {} }, generationLiaisonTranslateError: message => message },
    document: { getElementById: element, createElement: () => ({ append() {} }) },
    URL, switchScreen() {}, makeTextElement: () => ({}), formatDateTime: () => '',
    chargerMessagesAdministration: async () => ({ announcements: [] }),
    seniorLinksRequest: async (path, options) => {
      requests.push([path, options]);
      return { type: 'other', title: 'Rappel', message: 'Information', createdAt: '2026-01-01' };
    },
    chargerNotifications: async () => {},
    showToast: message => { throw new Error(message); }
  };
  vm.runInNewContext(extract('        function contenuNotification(notification)', '        let pendingNotificationId') +
    extract('        window.handlePendingNotification = async () => {',
    "        window.addEventListener('generation-notification-opened'"), context);
  await context.window.handlePendingNotification();
  assert.equal(element('notification-opened-pro').scrolled, true);
  assert.equal(requests[1][1].body.read, true);
});

test('opening a notification removes only its own link after success', async () => {
  for (const kind of ['announcement', 'notification']) {
    for (const newerLink of [false, true]) {
      const id = '0b4a1f2c-1234-4567-8123-123456789abc';
      const newerId = '0b4a1f2c-1234-4567-8123-123456789abd';
      const replacements = [];
      let finish;
      let notifyStarted;
      const started = new Promise(resolve => { notifyStarted = resolve; });
      const pending = new Promise(resolve => { finish = resolve; });
      const element = { replaceChildren() {}, scrollIntoView() {} };
      const context = {
        pendingNotificationId: id, notificationOpeningRevision: 0,
        authHeaders: () => ({ Authorization: 'Bearer session' }),
        connectedUser: { id: 'pro', role: 'pro', verificationStatus: 'approved' },
        window: {
          pendingPushNotificationId: '',
          location: { href: `https://example.test/app-mobile.html?other=1&notification=${id}#today` },
          history: { replaceState: (state, title, url) => replacements.push(url) },
          generationLiaisonTranslateError: message => message
        },
        document: { getElementById: () => element, createElement: () => ({ append() {} }) },
        URL, switchScreen() {}, makeTextElement: () => ({}), formatDateTime: () => '',
        chargerMessagesAdministration: () => {
          if (kind === 'announcement') { notifyStarted(); return pending; }
          return Promise.resolve({ announcements: [] });
        },
        seniorLinksRequest: (path, options) => {
          if (options) { notifyStarted(); return pending; }
          return Promise.resolve({ type: 'other', title: 'Rappel', message: 'Information' });
        },
        chargerNotifications: async () => {},
        showToast: message => { throw new Error(message); }
      };
      vm.runInNewContext(extract('        function contenuNotification(notification)', '        let pendingNotificationId') +
        extract('        window.handlePendingNotification = async () => {',
          "        window.addEventListener('generation-notification-opened'"), context);
      const opening = context.window.handlePendingNotification();
      await started;
      if (newerLink) context.window.location.href = `https://example.test/app-mobile.html?other=1&notification=${newerId}#today`;
      finish(kind === 'announcement' ? { announcements: [{ id }] } : {});
      await opening;
      assert.deepEqual(replacements, newerLink ? [] : ['/app-mobile.html?other=1#today']);
      assert.equal(context.pendingNotificationId, '');
    }
  }
});

test('opening a removed notification clears only its stale link and keeps other failures retryable', async () => {
  for (const scenario of ['open-404', 'patch-404', 'open-500', 'refresh-404', 'newer-link']) {
    const id = '0b4a1f2c-1234-4567-8123-123456789abc';
    const newerId = '0b4a1f2c-1234-4567-8123-123456789abd';
    const errors = [];
    const replacements = [];
    let removed = 0;
    let refreshes = 0;
    const missing = Object.assign(new Error('Notification introuvable.'), { status: 404 });
    const element = { replaceChildren() {}, scrollIntoView() {} };
    const context = {
      pendingNotificationId: id, notificationOpeningRevision: 0, authHeaders: () => ({ Authorization: 'Bearer session' }),
      connectedUser: { id: 'pro', role: 'pro', verificationStatus: 'approved' },
      window: {
        pendingPushNotificationId: '',
        location: { href: `https://example.test/app-mobile.html?other=1&notification=${scenario === 'newer-link' ? newerId : id}#today` },
        history: { replaceState: (state, title, url) => replacements.push(url) },
        generationLiaisonTranslateError: message => message
      },
      document: { getElementById: () => element, createElement: () => ({ append() {}, remove() { removed++; } }) },
      URL, switchScreen() {}, makeTextElement: () => ({}), formatDateTime: () => '',
      chargerMessagesAdministration: async () => ({ announcements: [] }),
      seniorLinksRequest: async (path, options) => {
        if (!options && (scenario === 'open-404' || scenario === 'newer-link')) throw missing;
        if (!options && scenario === 'open-500') throw Object.assign(new Error('Erreur serveur.'), { status: 500 });
        if (options && scenario === 'patch-404') throw missing;
        return { type: 'other', title: 'Rappel', message: 'Information' };
      },
      chargerNotifications: async () => {
        refreshes++;
        if (scenario === 'refresh-404') throw missing;
      },
      showToast: message => errors.push(message)
    };
    vm.runInNewContext(extract('        function contenuNotification(notification)', '        let pendingNotificationId') +
      extract('        window.handlePendingNotification = async () => {',
        "        window.addEventListener('generation-notification-opened'"), context);
    await context.window.handlePendingNotification();
    const removedNotification = ['open-404', 'patch-404', 'newer-link'].includes(scenario);
    assert.equal(context.pendingNotificationId, removedNotification ? '' : id, scenario);
    assert.equal(refreshes, removedNotification || scenario === 'refresh-404' ? 1 : 0, scenario);
    assert.deepEqual(replacements, removedNotification && scenario !== 'newer-link' ? ['/app-mobile.html?other=1#today'] : [], scenario);
    assert.equal(removed, scenario === 'patch-404' ? 1 : 0, scenario);
    assert.equal(errors.length, 1, scenario);
    assert.equal(errors[0], scenario === 'open-500' ? 'Erreur serveur.' : 'Notification introuvable.', scenario);
  }
});

test('opening a safety message notification goes to the automatic messages inbox', async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      open: false, replaceChildren() {}, scrollIntoView() { this.scrolled = true; }
    });
    return elements.get(id);
  };
  const id = '0b4a1f2c-1234-4567-8123-123456789abc';
  const screens = [];
  const context = {
    pendingNotificationId: id, notificationOpeningRevision: 0, authHeaders: () => ({ Authorization: 'Bearer session' }),
    connectedUser: { id: 'aidant', role: 'aidant' },
    window: { pendingPushNotificationId: '', location: { href: `https://example.test/?notification=${id}` }, history: { replaceState() {} }, generationLiaisonTranslateError: message => message },
    document: { getElementById: element, createElement: () => ({ append() {} }) },
    URL, switchScreen: screen => screens.push(screen), makeTextElement: () => ({}), formatDateTime: () => '',
    chargerMessagesAdministration: async () => ({ announcements: [] }),
    seniorLinksRequest: async () => ({ type: 'wellbeing_safety_check', safetyMessageId: 'message', title: 'Alerte', message: 'Alerte', createdAt: '2026-01-01' }),
    chargerNotifications: async () => {},
    showToast: message => { throw new Error(message); }
  };
  vm.runInNewContext(extract('        function contenuNotification(notification)', '        let pendingNotificationId') +
    extract('        window.handlePendingNotification = async () => {',
    "        window.addEventListener('generation-notification-opened'"), context);
  await context.window.handlePendingNotification();
  assert.deepEqual(screens, ['messages']);
  assert.equal(element('safety-messages-details').open, true);
  assert.equal(element('safety-messages-details').scrolled, true);
});

test('notification opening ignores late results and errors after an account or role change', async () => {
  for (const phase of ['conversation', 'safety-patch', 'other-patch', 'refresh', 'patch-error']) {
    const elements = new Map();
    const element = id => {
      if (!elements.has(id)) elements.set(id, {
        open: false, value: '', replaceChildren() {}, scrollIntoView() { this.scrolled = true; }
      });
      return elements.get(id);
    };
    const id = '0b4a1f2c-1234-4567-8123-123456789abc';
    const role = phase === 'conversation' ? 'senior' : phase === 'safety-patch' ? 'aidant' : 'pro';
    let resolveDeferred;
    let rejectDeferred;
    let entered;
    const waiting = new Promise(resolve => { entered = resolve; });
    const deferred = new Promise((resolve, reject) => { resolveDeferred = resolve; rejectDeferred = reject; });
    let refreshes = 0;
    let navigationClears = 0;
    const errors = [];
    const loggedErrors = [];
    const context = {
      pendingNotificationId: id, notificationOpeningRevision: 0, authHeaders: () => ({ Authorization: 'Bearer session' }),
      connectedUser: { id: 'old', role, verificationStatus: 'approved' },
      window: {
        pendingPushNotificationId: '', location: { href: `https://example.test/?notification=${id}` },
        history: { replaceState() { navigationClears++; } }, generationLiaisonTranslateError: message => message
      },
      document: { getElementById: element, createElement: () => ({ append() {} }) },
      URL, console: { error: (...args) => loggedErrors.push(args) },
      switchScreen() {}, makeTextElement: () => ({}), formatDateTime: () => '',
      chargerMessagesAdministration: async () => ({ announcements: [] }),
      seniorLinksRequest: async (path, options) => {
        if (!options) return phase === 'conversation'
          ? { type: 'private_message', senderUserId: 'contact', entityId: 'message' }
          : phase === 'safety-patch' ? { type: 'wellbeing_safety_check', safetyMessageId: 'message' }
            : { type: 'other' };
        if (phase.endsWith('patch') || phase === 'patch-error') { entered(); return deferred; }
        return {};
      },
      chargerNotifications: async () => {
        refreshes++;
        if (phase === 'refresh') { entered(); return deferred; }
      },
      sauvegarderBrouillonMessage() {}, appliquerChangementCorrespondantMessage() {},
      chargerCorrespondants: async () => true,
      ouvrirConversation: async () => { entered(); return deferred; },
      showToast: message => errors.push(message)
    };
    vm.runInNewContext(extract('        function contenuNotification(notification)', '        let pendingNotificationId') +
      extract('        window.handlePendingNotification = async () => {',
        "        window.addEventListener('generation-notification-opened'"), context);
    const opening = context.window.handlePendingNotification();
    await waiting;
    context.connectedUser = phase === 'patch-error'
      ? { id: 'old', role: 'aidant' } : { id: 'new', role };
    if (phase === 'patch-error') rejectDeferred(Object.assign(new Error('Ancien compte'), { status: 404 }));
    else resolveDeferred(true);
    await opening;
    assert.equal(navigationClears, 0, phase);
    assert.equal(context.pendingNotificationId, id, phase);
    assert.deepEqual(errors, [], phase);
    assert.equal(loggedErrors.length, phase === 'patch-error' ? 1 : 0, phase);
    if (phase === 'conversation') {
      assert.equal(element('message-details-senior').open, false);
      assert.equal(element('messages-senior').scrolled, undefined);
    }
    if (phase.endsWith('patch') || phase === 'patch-error') assert.equal(refreshes, 0, phase);
  }
});

test('notification opening stops after the same account reconnects with another session', async () => {
  for (const phase of ['announcement', 'open', 'patch', 'refresh', 'open-404']) {
    let authorization = 'Bearer old';
    let resolveDeferred;
    let rejectDeferred;
    let started;
    const waiting = new Promise(resolve => { started = resolve; });
    const deferred = new Promise((resolve, reject) => { resolveDeferred = resolve; rejectDeferred = reject; });
    const id = '0b4a1f2c-1234-4567-8123-123456789abc';
    const events = [];
    const logs = [];
    const element = { replaceChildren() { events.push('render'); }, scrollIntoView() {} };
    const context = {
      pendingNotificationId: id, notificationOpeningRevision: 0,
      authHeaders: () => ({ Authorization: authorization }),
      connectedUser: { id: 'user', role: 'pro', verificationStatus: 'approved' },
      window: { pendingPushNotificationId: '', location: { href: `https://example.test/?notification=${id}` },
        history: { replaceState() { events.push('clear'); } }, generationLiaisonTranslateError: message => message },
      document: { getElementById: () => element, createElement: () => ({ append() {}, remove() { events.push('remove'); } }) },
      URL, console: { error: (...args) => logs.push(args) },
      switchScreen: () => events.push('navigate'), makeTextElement: () => ({}), formatDateTime: () => '',
      chargerMessagesAdministration: async () => {
        if (phase === 'announcement') { started(); return deferred; }
        return { announcements: [] };
      },
      seniorLinksRequest: async (path, options) => {
        if (!options && (phase === 'open' || phase === 'open-404')) { started(); return deferred; }
        if (options && phase === 'patch') { started(); return deferred; }
        return { type: 'other', title: 'Rappel', message: 'Information' };
      },
      chargerNotifications: async () => {
        events.push('refresh');
        if (phase === 'refresh') { started(); return deferred; }
      },
      showToast: () => events.push('toast')
    };
    vm.runInNewContext(extract('        function contenuNotification(notification)', '        let pendingNotificationId') +
      extract('        window.handlePendingNotification = async () => {',
        "        window.addEventListener('generation-notification-opened'"), context);
    const opening = context.window.handlePendingNotification();
    await waiting;
    const before = events.slice();
    authorization = 'Bearer new';
    if (phase === 'open-404') rejectDeferred(Object.assign(new Error('Introuvable'), { status: 404 }));
    else resolveDeferred(phase === 'announcement' ? { announcements: [] } : { type: 'other' });
    await opening;
    assert.deepEqual(events, before, phase);
    assert.equal(context.pendingNotificationId, id, phase);
    assert.equal(logs.length, phase === 'open-404' ? 1 : 0, phase);
  }
});

test('a newer notification supersedes an earlier opening without losing its pending state', async () => {
  for (const newerFinishesFirst of [false, true]) {
    for (const rejectOld of [false, true]) {
      const firstId = '0b4a1f2c-1234-4567-8123-123456789abc';
      const secondId = '1b4a1f2c-1234-4567-8123-123456789abc';
      const deferred = [];
      const screens = [];
      const requests = [];
      const errors = [];
      const logged = [];
      let clears = 0;
      const context = {
        pendingNotificationId: firstId, notificationOpeningRevision: 0, authHeaders: () => ({ Authorization: 'Bearer session' }),
        connectedUser: { id: 'user', role: 'pro', verificationStatus: 'approved' },
        window: {
          pendingPushNotificationId: '', location: { href: `https://example.test/?notification=${firstId}` },
          history: { replaceState() { clears++; } }, generationLiaisonTranslateError: message => message
        },
        document: { getElementById: () => ({ replaceChildren() {}, scrollIntoView() {} }), createElement: () => ({ append() {} }) },
        URL, console: { error: (...args) => logged.push(args) },
        chargerMessagesAdministration: () => new Promise((resolve, reject) => deferred.push({ resolve, reject })),
        seniorLinksRequest: async path => { requests.push(path); return { type: 'other' }; },
        chargerNotifications: async () => {},
        switchScreen: screen => screens.push(screen), makeTextElement: () => ({}), formatDateTime: () => '',
        showToast: message => errors.push(message)
      };
      vm.runInNewContext(extract('        function contenuNotification(notification)', '        let pendingNotificationId') +
        extract('        window.handlePendingNotification = async () => {',
          "        window.addEventListener('generation-notification-opened'"), context);
      const oldOpening = context.window.handlePendingNotification();
      context.window.pendingPushNotificationId = secondId;
      const newOpening = context.window.handlePendingNotification();
      const finishOld = async () => {
        if (rejectOld) deferred[0].reject(new Error('ancienne ouverture'));
        else deferred[0].resolve({ announcements: [] });
        await oldOpening;
      };
      const finishNew = async () => { deferred[1].resolve({ announcements: [] }); await newOpening; };
      if (newerFinishesFirst) {
        await finishNew();
        await finishOld();
      } else {
        await finishOld();
        assert.equal(context.pendingNotificationId, secondId);
        assert.equal(clears, 0);
        await finishNew();
      }
      assert.deepEqual(screens, ['informations-pro']);
      assert.equal(requests.filter(path => path.includes('/open/')).length, 1);
      assert.ok(requests[0].includes(secondId));
      assert.equal(clears, 0);
      assert.deepEqual(errors, []);
      assert.equal(logged.length, rejectOld ? 1 : 0);
    }
  }
});

test('opening an announcement notification works in the staff workspace', async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { open: false, scrollIntoView() { this.scrolled = true; } });
    return elements.get(id);
  };
  const id = '0b4a1f2c-1234-4567-8123-123456789abc';
  const context = {
    pendingNotificationId: id, notificationOpeningRevision: 0, authHeaders: () => ({ Authorization: 'Bearer session' }),
    connectedUser: { id: 'staff-1', role: 'staff' },
    window: { pendingPushNotificationId: '', location: { href: `https://example.test/?notification=${id}` }, history: { replaceState() {} } },
    document: { getElementById: element },
    URL,
    chargerMessagesAdministration: async () => ({ announcements: [{ id }] }),
    seniorLinksRequest: async () => { throw new Error('Unexpected unrestricted notification request'); },
    showToast: message => { throw new Error(message); }
  };
  vm.runInNewContext(extract('        window.handlePendingNotification = async () => {',
    "        window.addEventListener('generation-notification-opened'"), context);
  await context.window.handlePendingNotification();
  assert.equal(element('admin-announcements').hidden, false);
  assert.equal(element('admin-announcements').scrolled, true);
});

test('conversation list keeps chronological order and accessible previews', () => {
  assert.match(source, /new Date\(b\.createdAt\) - new Date\(a\.createdAt\)/);
  assert.match(source, /previewText\.length > 140/);
  assert.match(source, /setAttribute\(\s*'aria-label'/);
  assert.match(source, /messages non lus/);
});

test('staff received-message shortcut respects the selected resident', () => {
  const nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', textContent: '', focus() { this.focused = true; } });
    return nodes.get(id);
  };
  const loads = [], filters = [];
  const context = {
    connectedUser: { role: 'staff' },
    document: { getElementById: element },
    window: { generationLiaisonTranslate: value => value },
    appliquerFiltreMessages: (...args) => filters.push(args),
    chargerCarnetEtablissement: role => loads.push(role)
  };
  vm.runInNewContext(extract('    function ouvrirMessagesRecusSoignant()', '    async function chargerCarnetEtablissement(role,'), context);
  context.ouvrirMessagesRecusSoignant();
  assert.equal(element('care-message-filter-staff').value, 'received');
  assert.equal(element('care-staff-resident').focused, true);
  assert.equal(element('care-staff-status').textContent, 'Choisissez un résident, puis affichez son carnet.');
  assert.deepEqual(loads, []);
  element('care-staff-resident').value = 'resident';
  context.ouvrirMessagesRecusSoignant();
  assert.deepEqual(loads, ['staff']);
  assert.equal(element('care-message-filter-staff').focused, true);
  context.connectedUser.role = 'establishment';
  context.ouvrirMessagesRecusSoignant();
  assert.equal(filters.length, 2);
  assert.deepEqual(loads, ['staff']);
  assert.match(source, /onclick="ouvrirMessagesRecusSoignant\(\)"/);
});

test('today inbox shows received messages and opens the selected conversation', async () => {
  const elements = new Map();
  const node = () => ({
    children: [], textContent: '', value: '', listeners: {}, attributes: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, callback) { this.listeners[name] = callback; },
    setAttribute(name, value) { this.attributes[name] = value; },
    scrollIntoView() { this.scrolled = true; }
  });
  const element = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  const opened = [];
  const context = {
    connectedUser: { id: 'aidant', role: 'aidant' }, inboxLoadId: 0,
    window: { generationLiaisonTranslate: value => value },
    document: { getElementById: element, createElement: node },
    planningRequest: async path => path.endsWith('safety-alerts')
      ? { messages: [{ id: 'safety', seniorName: 'Marie', body: 'Alerte', createdAt: '2026-01-02' }] }
      : { hasMore: true, messages: [
        { id: 'latest', senderUserId: 'contact', senderName: 'Camille', body: 'Le plus récent',
          read: true, readAt: '2026-01-03T13:15:00.000Z', unreadCount: 2, createdAt: '2026-01-03T13:00:00.000Z' },
        { id: 'other', senderUserId: 'other-contact', senderName: 'Alex', body: 'Un autre échange',
          read: false, readAt: null, unreadCount: 3, createdAt: '2025-12-31T10:00:00.000Z' }
      ] },
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    traduireMessageSecurite: text => text,
    formatDateTime: value => `date:${value}`,
    ouvrirNotifications: () => opened.push('messages'),
    sauvegarderBrouillonMessage() {},
    appliquerChangementCorrespondantMessage() {},
    chargerCorrespondants: async () => true,
    ouvrirConversation: async (role, id) => { opened.push([role, id]); return true; },
    showToast: message => { throw new Error(message); }
  };
  vm.runInNewContext(`function mettreAJourAccueilPersonnalise() {}\n${extract('    async function ouvrirMessageDepuisBoite(role, message)', '    async function chargerCorrespondants(role,')}`, context);
  await context.chargerBoiteReception('aidant');
  const [card, safety, other, limitNotice] = element('aidant-today-inbox').children;
  assert.equal(safety.children[0].textContent, 'Message automatique pour Marie');
  assert.equal(safety.children[3].textContent, 'Voir le message automatique');
  assert.match(safety.attributes['aria-label'], /date:2026-01-02.*Voir le message automatique/);
  await safety.listeners.click();
  assert.equal(element('safety-messages-details').open, true);
  assert.equal(element('safety-messages-details').scrolled, true);
  opened.length = 0;
  assert.equal(card.children[0].textContent, 'Camille');
  assert.equal(card.children[1].textContent, 'Le plus récent');
  assert.match(card.children[2].textContent, /Ouvert le date:2026-01-03T13:15:00\.000Z/);
  assert.match(card.children[2].textContent, /2 messages non lus dans cette conversation/);
  assert.equal(card.children[3].textContent, 'Ouvrir la conversation');
  assert.match(card.attributes['aria-label'], /Ouvert le date:2026-01-03T13:15:00\.000Z.*2 messages non lus.*Ouvrir la conversation/);
  assert.match(card.className, /unread/);
  assert.equal(other.children[0].textContent, 'Alex');
  assert.match(other.className, /unread/);
  assert.match(other.children[2].textContent, /Non lu.*3 messages non lus/);
  assert.match(limitNotice.textContent, /priorité celles avec des messages non lus/);
  await card.listeners.click();
  assert.deepEqual(opened, ['messages', ['aidant', '']]);
  assert.equal(element('message-filter-aidant').value, 'unread');
  const load = context.planningRequest;
  context.planningRequest = path => path.endsWith('safety-alerts')
    ? Promise.reject(new Error('Indisponible')) : load(path);
  await context.chargerBoiteReception('aidant');
  assert.equal(element('aidant-today-inbox').children[0].children[0].textContent, 'Camille');
  assert.equal(element('aidant-today-inbox').children.some(child => /messages automatiques n’ont pas pu/.test(child.textContent)), true);
  const retry = element('aidant-today-inbox').children.at(-1);
  assert.equal(retry.textContent, 'Réessayer');
  let finishSafety;
  let safetyRequests = 0;
  context.planningRequest = path => path.endsWith('safety-alerts')
    ? (safetyRequests++, new Promise(resolve => { finishSafety = resolve; })) : load(path);
  const pending = retry.listeners.click();
  assert.equal(retry.disabled, true);
  assert.equal(retry.textContent, 'Chargement des messages…');
  await retry.listeners.click();
  assert.equal(safetyRequests, 1);
  finishSafety({ messages: [{ id: 'safety', seniorName: 'Marie', body: 'Alerte', createdAt: '2026-01-02' }] });
  await pending;
  assert.equal(element('aidant-today-inbox').children.some(child => /pas pu être chargés/.test(child.textContent)), false);
  assert.equal(element('aidant-today-inbox').children[1].children[0].textContent, 'Message automatique pour Marie');
});

test('senior inbox filters unread conversations without hiding older-message limits', async () => {
  const elements = new Map(), attributes = new Map();
  const node = () => ({
    children: [], textContent: '', value: '', hidden: false, className: '', listeners: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, callback) { this.listeners[name] = callback; },
    setAttribute(name, value) { attributes.set(`${this.id}:${name}`, value); }
  });
  const element = id => {
    if (!elements.has(id)) {
      const item = node();
      item.id = id;
      elements.set(id, item);
    }
    return elements.get(id);
  };
  let hasMore = true, unreadCounts = [2, 0];
  const context = {
    connectedUser: { id: 'senior', role: 'senior' }, inboxLoadId: 0,
    window: { generationLiaisonTranslate: value => value },
    document: { getElementById: element, createElement: node },
    planningRequest: async () => ({
      hasMore,
      messages: [
        { senderName: 'Camille', body: 'À bientôt', unreadCount: unreadCounts[0], createdAt: '2026-01-03' },
        { senderName: 'Alex', body: 'Bonjour', unreadCount: unreadCounts[1], createdAt: '2026-01-02' }
      ]
    }),
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    formatDateTime: value => value
  };
  vm.runInNewContext(`function mettreAJourAccueilPersonnalise() {}\n${extract('    async function ouvrirMessageDepuisBoite(role, message)', '    async function chargerCorrespondants(role,')}`, context);
  await context.chargerBoiteReception('senior');
  let cards = element('senior-today-inbox').children.filter(card =>
    typeof card.className === 'string' && card.className.includes('today-inbox-item'));
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map(card => card.hidden), [false, true]);
  assert.equal(attributes.get('senior-today-unread-filter:aria-pressed'), 'true');
  assert.equal(element('senior-today-unread-filter').textContent, 'Afficher toutes les conversations');
  assert.equal(element('senior-today-unread-status').textContent, 'Une conversation contient des messages non lus.');
  unreadCounts = [2, 1];
  await context.chargerBoiteReception('senior');
  assert.equal(element('senior-today-unread-status').textContent, '2 conversations contiennent des messages non lus.');
  unreadCounts = [0, 0];
  await context.chargerBoiteReception('senior');
  assert.equal(element('senior-today-unread-status').textContent, 'Aucun message non lu parmi les conversations affichées.');
  hasMore = false;
  await context.chargerBoiteReception('senior');
  assert.equal(element('senior-today-unread-status').textContent, 'Aucun message non lu.');
  context.basculerFiltreMessagesNonLusSenior();
  assert.equal(element('senior-today-unread-status').textContent, '');
  assert.equal(element('senior-today-unread-filter').textContent, 'Afficher uniquement les messages non lus');
  assert.equal(attributes.get('senior-today-unread-filter:aria-pressed'), 'false');
});

test('today inbox distinguishes failed conversations from automatic messages', async () => {
  const elements = new Map();
  const node = () => ({
    children: [], textContent: '', listeners: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, callback) { this.listeners[name] = callback; }
  });
  const element = id => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  const context = {
    connectedUser: { id: 'aidant', role: 'aidant' }, inboxLoadId: 0,
    window: { generationLiaisonTranslate: value => value },
    document: { getElementById: element, createElement: node },
    planningRequest: async path => {
      if (path.endsWith('safety-alerts')) return { messages: [] };
      throw new Error('Indisponible');
    },
    makeTextElement: (tag, text) => ({ tag, textContent: text })
  };
  vm.runInNewContext(`function mettreAJourAccueilPersonnalise() {}\n${extract('    async function ouvrirMessageDepuisBoite(role, message)', '    async function chargerCorrespondants(role,')}`, context);
  await context.chargerBoiteReception('aidant');
  const children = element('aidant-today-inbox').children;
  assert.equal(children[0].textContent, 'Les conversations n’ont pas pu être chargées.');
  assert.equal(children[1].textContent, 'Réessayer');
  assert.equal(children.some(child => /Aucun message/.test(child.textContent)), false);
});

test('English inbox translates interface text without changing message content', async () => {
  const nodes = new Map();
  const node = () => ({
    children: [], textContent: '', listeners: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, callback) { this.listeners[name] = callback; }
  });
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  };
  const labels = {
    'Non lu': 'Unread', 'Message automatique pour': 'Automatic message for',
    'Ouvrir la conversation': 'Open conversation', 'Voir le message automatique': 'View automatic message'
  };
  const context = {
    connectedUser: { id: 'caregiver', role: 'aidant' }, inboxLoadId: 0,
    window: { generationLiaisonTranslate: value => labels[value] || value },
    document: { getElementById: element, createElement: node },
    planningRequest: async path => path.endsWith('safety-alerts')
      ? { messages: [{ seniorName: 'Marie', body: 'Bonjour', createdAt: '2026-01-02' }] }
      : { messages: [{ senderName: 'Camille', body: 'Bonjour', read: false, unreadCount: 1, createdAt: '2026-01-03' }] },
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    traduireMessageSecurite: text => text,
    formatDateTime: value => value
  };
  vm.runInNewContext(`function mettreAJourAccueilPersonnalise() {}\n${extract('    async function ouvrirMessageDepuisBoite(role, message)', '    async function chargerCorrespondants(role,')}`, context);
  await context.chargerBoiteReception('aidant');
  const [conversation, automatic] = element('aidant-today-inbox').children;
  assert.equal(conversation.children[1].textContent, 'Bonjour');
  assert.match(conversation.children[2].textContent, /Unread/);
  assert.equal(conversation.children[3].textContent, 'Open conversation');
  assert.equal(automatic.children[0].textContent, 'Automatic message for Marie');
  assert.equal(automatic.children[1].textContent, 'Bonjour');
  assert.equal(automatic.children[3].textContent, 'View automatic message');
});

test('SMS-style inbox groups private messages by correspondent for every messaging role', async () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const elements = new Map();
    const node = () => ({
      children: [], textContent: '', value: '', listeners: {},
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = [...children]; },
      addEventListener(name, callback) { this.listeners[name] = callback; }
    });
    const element = id => {
      if (!elements.has(id)) elements.set(id, node());
      return elements.get(id);
    };
    const requests = [];
    const context = {
      connectedUser: { id: role, role }, inboxLoadId: 0,
      window: { generationLiaisonTranslate: value => value },
      document: { getElementById: element, createElement: node },
      planningRequest: async path => (requests.push(path), path.endsWith('safety-alerts') ? { messages: [] } : { messages: [
          { id: 'latest', senderUserId: 'contact', senderName: 'Camille', body: 'Réponse récente',
            read: true, readAt: '2026-02-02T12:15:00.000Z', unreadCount: 0, createdAt: '2026-02-02T12:00:00.000Z' }
        ] }),
      makeTextElement: (tag, text) => ({ tag, textContent: text }),
      formatDateTime: value => `date:${value}`,
      ouvrirNotifications() {},
      chargerCorrespondants: async () => true,
      ouvrirConversation: async () => true,
      showToast() {}
    };
    vm.runInNewContext(`function mettreAJourAccueilPersonnalise() {}\n${extract('    async function ouvrirMessageDepuisBoite(role, message)', '    async function chargerCorrespondants(role,')}`, context);
    await context.chargerBoiteReception(role);
    assert.ok(requests.includes('/api/messages/inbox?view=conversations&unreadFirst=1'));
    const inbox = element(`${role}-today-inbox`);
    assert.equal(inbox.children.length, 1, `${role} should show one thread per correspondent`);
    assert.equal(inbox.children[0].children[0].textContent, 'Camille');
    assert.equal(inbox.children[0].children[1].textContent, 'Réponse récente');
    assert.match(inbox.children[0].children[2].textContent, /Ouvert le date:2026-02-02T12:15:00\.000Z/);
  }
});

test('messages are inside today without a notifications section for each role', () => {
  for (const role of ['senior', 'aidant', 'pro']) {
    const start = source.indexOf(`<div id="home-informations-${role}"`);
    const end = source.indexOf(role === 'senior' ? '<section class="form-card" id="senior-home-links"' : role === 'aidant'
      ? '<section class="form-card" id="aidant-home-links"' : '<details class="senior-disclosure" data-close-on-mouse-leave>', start);
    const screen = source.slice(start, end);
    const inbox = screen.indexOf(`id="${role}-today-inbox"`);
    const section = screen.lastIndexOf('<section', inbox);
    assert.ok(section >= 0 && inbox > section);
    assert.match(screen.slice(section, inbox), role === 'senior' ? /<h2>Mes informations du jour<\/h2>/ : /Aujourd’hui/);
    if (role === 'senior') assert.equal((screen.match(/<h2>Mes informations du jour<\/h2>/g) || []).length, 1);
    assert.doesNotMatch(screen, /<h[23]>[^<]*notifications/i);
    if (role === 'aidant') {
      assert.match(screen, /<\/div>\s*<h3>Messages reçus<\/h3>/);
    }
  }
});

test('today messages scroll without an on-screen history', () => {
  assert.match(source, /\.today-inbox-list\s*\{[^}]*max-height:\s*22rem;[^}]*overflow-y:\s*auto;/);
  for (const role of ['senior', 'aidant', 'pro']) {
    const start = source.indexOf(`<div id="home-informations-${role}"`);
    const end = source.indexOf(role === 'senior' ? '<section class="form-card" id="senior-home-links"' : role === 'aidant'
      ? '<section class="form-card" id="aidant-home-links"' : '<details class="senior-disclosure" data-close-on-mouse-leave>', start);
    const screen = source.slice(start, end);
    assert.doesNotMatch(screen, /Historique des 30 derniers jours/);
    assert.match(screen, new RegExp(`id="${role}-today-inbox"[^>]*role="region"[^>]*tabindex="0"`));
  }
});

test('contact video calls use the selected contact and report failures without a fake call', async () => {
  assert.match(source, /addEventListener\('click', \(\) => appelerContactEnVisio\(contact\)\)/);
  assert.match(source, /onclick="ouvrirVisioSenior\(\)"/);
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      classList: { add() {}, remove() {} },
      replaceChildren() {}
    });
    return elements.get(id);
  };
  const calls = [];
  const context = {
    connectedUser: { id: 'senior' },
    videoCallState: { active: false, callFrame: null, localStream: null, revision: 0 },
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    document: { getElementById: element, querySelectorAll: () => [] },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: (message, fallback) => message || fallback,
      DailyIframe: { createFrame() { throw new Error('unexpected frame'); } } },
    console: { warn() {} },
    fermerPanneauxOuverts() {},
    setVideoCallPlaceholder() {},
    switchScreen: screen => calls.push({ screen }),
    showToast: (message, success) => calls.push({ message, success }),
    planningRequest: async (url, options) => {
      calls.push({ url, contactId: options.body.contactId, includeSenior: options.includeSenior });
      throw new Error('Contact indisponible');
    }
  };
  vm.runInNewContext(
    `${extract('    async function fermerSalleVideo(', "    document.getElementById('end-call-button')?.addEventListener")}\n` +
    'globalThis.callContact = appelerContactEnVisio;', context
  );
  await context.callContact({ id: 'contact-1', name: 'Contact' });
  assert.deepEqual(calls[0], { url: '/api/video/token', contactId: 'contact-1', includeSenior: false });
  assert.deepEqual(calls[1], { screen: 'contacts' });
  assert.deepEqual(calls[2], { message: 'Contact indisponible', success: false });
  assert.equal(context.videoCallState.active, false);

  calls.length = 0;
  context.planningRequest = async () => ({ callId: 'call', roomUrl: 'https://example.test/room', token: 'token' });
  context.window.DailyIframe = {
    createFrame: parent => ({
      on() {},
      async join(options) {
        assert.equal(parent, element('remote-video'));
        calls.push({ url: options.url, token: options.token });
      }
    })
  };
  await context.callContact({ id: 'contact-1', name: 'Contact' });
  assert.deepEqual(calls[0], { url: 'https://example.test/room', token: 'token' });
  assert.equal(context.videoCallState.active, true);
});

test('video SDK loading shares pending requests and retries failed, invalid or timed-out loads', async () => {
  for (const failure of ['network', 'invalid', 'timeout']) {
    const scripts = [];
    const timers = new Map();
    const context = {
      window: { generationLiaisonTranslate: text => text },
      document: {
        createElement: () => ({ remove() { this.removed = true; } }),
        head: { appendChild: script => scripts.push(script) }
      },
      setTimeout: callback => { timers.set(1, callback); return 1; },
      clearTimeout: id => timers.delete(id)
    };
    vm.runInNewContext(
      `${extract('    let videoSdkLoading = null;', '    async function demarrerAppelVideo(')}\n` +
      'globalThis.loadSdk = chargerSdkVideo;', context
    );
    const first = context.loadSdk();
    assert.equal(context.loadSdk(), first);
    assert.equal(scripts.length, 1);
    if (failure === 'network') scripts[0].onerror();
    if (failure === 'invalid') {
      context.window.DailyIframe = { createFrame: true };
      scripts[0].onload();
    }
    if (failure === 'timeout') timers.get(1)();
    await assert.rejects(first, /Le SDK Daily n’est pas disponible/);
    assert.equal(scripts[0].removed, true);
    assert.equal(scripts[0].onload, null);
    assert.equal(scripts[0].onerror, null);
    assert.equal(timers.size, 0);

    const retry = context.loadSdk();
    assert.equal(scripts.length, 2);
    const sdk = { createFrame() {} };
    context.window.DailyIframe = sdk;
    scripts[1].onload();
    assert.equal(await retry, sdk);
    assert.equal(await context.loadSdk(), sdk);
    assert.equal(scripts.length, 2);
    assert.equal(timers.size, 0);
  }
});

test('video calls do not create or accept an invitation when Daily is unavailable', async () => {
  const requests = [];
  const messages = [];
  const element = () => ({ classList: { add() {}, remove() {} }, replaceChildren() {} });
  const context = {
    connectedUser: { id: 'senior' },
    videoCallState: { active: false, revision: 0 },
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    document: {
      getElementById: element, querySelectorAll: () => [],
      createElement: () => ({ remove() {} }),
      head: { appendChild: script => queueMicrotask(() => script.onerror()) }
    },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text },
    setTimeout, clearTimeout, console: { warn() {} },
    fermerPanneauxOuverts() {},
    setVideoCallPlaceholder() {}, switchScreen() {},
    planningRequest: (...args) => { requests.push(args); },
    showToast: (...args) => messages.push(args)
  };
  vm.runInNewContext(
    `${extract('    async function fermerSalleVideo(', "    document.getElementById('end-call-button')?.addEventListener")}\n` +
    'globalThis.callContact = appelerContactEnVisio; globalThis.join = rejoindreAppelVideo;', context
  );
  for (const sdk of [undefined, { createFrame: true }]) {
    context.window.DailyIframe = sdk;
    await context.callContact({ id: 'contact' });
    await context.join('call');
  }
  assert.equal(requests.length, 0);
  assert.equal(context.videoCallState.active, false);
  assert.equal(messages.length, 4);
  for (const message of messages) {
    assert.equal(message[0], 'Le SDK Daily n’est pas disponible pour cette session.');
  }
});

test('video SDK readiness gates invitations and rejects cancelled or changed sessions', async () => {
  for (const change of ['none', 'cancel', 'logout', 'account', 'session']) {
    const scripts = [];
    const requests = [];
    const messages = [];
    let frames = 0;
    let joins = 0;
    let authorization = 'Bearer first-session';
    const element = () => ({ classList: { add() {}, remove() {} }, replaceChildren() {} });
    const context = {
      connectedUser: { id: 'senior' },
      videoCallState: { active: false, revision: 0 },
      authHeaders: () => ({ Authorization: authorization }),
      document: {
        getElementById: element, querySelectorAll: () => [],
        createElement: () => ({ remove() {} }),
        head: { appendChild: script => scripts.push(script) }
      },
      window: { generationLiaisonTranslate: text => text },
      setTimeout, clearTimeout, fermerPanneauxOuverts() {}, setVideoCallPlaceholder() {}, switchScreen() {},
      planningRequest: async (...args) => {
        requests.push(args);
        return { callId: 'call', roomUrl: 'https://example.test/room', token: 'test-token' };
      },
      showToast: (...args) => messages.push(args)
    };
    vm.runInNewContext(
      `${extract('    async function fermerSalleVideo(', "    document.getElementById('end-call-button')?.addEventListener")}\n` +
      'globalThis.callContact = appelerContactEnVisio; globalThis.endCall = terminerAppelVideo;', context
    );
    const pending = context.callContact({ id: 'contact' });
    await context.callContact({ id: 'another-contact' });
    assert.equal(scripts.length, 1);
    assert.equal(requests.length, 0);
    if (change === 'cancel') context.endCall(false, false);
    if (change === 'logout') context.connectedUser = null;
    if (change === 'account') context.connectedUser = { id: 'another-user' };
    if (change === 'session') authorization = 'Bearer next-session';
    context.window.DailyIframe = {
      createFrame() {
        frames++;
        return { on() {}, async join() { joins++; } };
      }
    };
    scripts[0].onload();
    await pending;
    const expected = change === 'none' ? 1 : 0;
    assert.equal(requests.length, expected);
    assert.equal(frames, expected);
    assert.equal(joins, expected);
    assert.equal(messages.length, expected);
  }
});

test('an incomplete video response closes its room and reports a failure', async () => {
  const calls = [];
  const element = () => ({ classList: { add() {}, remove() {} }, replaceChildren() {} });
  const context = {
    connectedUser: { id: 'senior' },
    videoCallState: { active: false, callFrame: null, localStream: null, revision: 0 },
    authHeaders: () => ({ Authorization: 'Bearer session' }), SERVER_URL: '',
    document: { getElementById: element, querySelectorAll: () => [] },
    window: { DailyIframe: { createFrame() { throw new Error('must not open'); } },
      generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text },
    console: { warn() {}, error() {} },
    fermerPanneauxOuverts() {},
    setVideoCallPlaceholder() {}, switchScreen() {},
    planningRequest: async () => ({ callId: 'call', roomUrl: 'https://example.test/room' }),
    fetch: async (url, options) => { calls.push([url, options.method]); return { ok: true }; },
    showToast: text => calls.push(['toast', text])
  };
  vm.runInNewContext(
    `${extract('    async function fermerSalleVideo(', "    document.getElementById('end-call-button')?.addEventListener")}\n` +
    'globalThis.callContact = appelerContactEnVisio;', context
  );
  await context.callContact({ id: 'contact' });
  assert.equal(context.videoCallState.active, false);
  assert.deepEqual(calls, [
    ['/api/video/calls/call/end', 'POST'],
    ['toast', 'Le service vidéo a renvoyé une réponse incomplète.']
  ]);
});

test('a late video invitation cannot reopen the camera after logout or cancellation', async () => {
  let resolveCall;
  const requests = [];
  const elements = new Map();
  const context = {
    connectedUser: { id: 'senior' },
    videoCallState: { active: false, callFrame: null, localStream: null, revision: 0 },
    authHeaders: () => ({ Authorization: 'Bearer old-session' }),
    SERVER_URL: '',
    fetch: async (url, options) => { requests.push({ url, options }); return { ok: true }; },
    document: {
      getElementById: id => {
        if (!elements.has(id)) elements.set(id, { classList: { add() {}, remove() {} }, replaceChildren() {} });
        return elements.get(id);
      },
      querySelectorAll: () => []
    },
    window: { generationLiaisonTranslate: text => text, DailyIframe: { createFrame() { throw new Error('must not open'); } } },
    console, fermerPanneauxOuverts() {}, setVideoCallPlaceholder() {}, switchScreen() {}, showToast() {},
    planningRequest: () => new Promise(resolve => { resolveCall = resolve; })
  };
  vm.runInNewContext(
    `${extract('    async function fermerSalleVideo(', "    document.getElementById('end-call-button')?.addEventListener")}\n` +
    'globalThis.callContact = appelerContactEnVisio; globalThis.endCall = terminerAppelVideo;', context
  );
  const pending = context.callContact({ id: 'contact', name: 'Contact' });
  await new Promise(setImmediate);
  context.endCall(false, false);
  context.connectedUser = null;
  resolveCall({ callId: 'call-1', roomUrl: 'https://example.test/room', token: 'token' });
  await pending;
  await new Promise(setImmediate);
  assert.equal(context.videoCallState.active, false);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/video/calls/call-1/end');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer old-session');
});

test('video status closes an expired invitation and ignores an old call after reconnecting', async () => {
  const pending = [];
  const calls = [];
  let authorization = 'Bearer first';
  const context = {
    videoCallState: { active: true, callId: 'old', revision: 1, authorization, statusChecking: false, statusError: false },
    authHeaders: () => ({ Authorization: authorization }),
    planningRequest: () => new Promise(resolve => pending.push(resolve)),
    terminerAppelVideo: () => { calls.push('end'); context.videoCallState.active = false; },
    window: { generationLiaisonTranslate: text => text },
    showToast: text => calls.push(text), console
  };
  vm.runInNewContext(extract('    async function actualiserEtatAppelVideo()', '    function terminerAppelVideo('), context);
  const old = context.actualiserEtatAppelVideo();
  authorization = 'Bearer second';
  Object.assign(context.videoCallState, { active: true, callId: 'new', revision: 2, authorization, statusChecking: false });
  const current = context.actualiserEtatAppelVideo();
  pending[0]({ status: 'ended' });
  await old;
  assert.equal(context.videoCallState.statusChecking, true);
  assert.equal(calls.length, 0);
  pending[1]({ status: 'expired' });
  await current;
  assert.deepEqual(calls, ['end', 'L’invitation vidéo a expiré sans réponse.']);
});

test('video status distinguishes an expired session from denied access, network failure and a missing call', async () => {
  for (const status of [401, 403, 404, 503]) {
    const calls = [];
    const error = Object.assign(new Error('Erreur'), { status });
    const context = {
      videoCallState: { active: true, callId: 'call', revision: 1, authorization: 'Bearer session', statusChecking: false, statusError: false },
      authHeaders: () => ({ Authorization: 'Bearer session' }),
      planningRequest: async () => { throw error; },
      terminerAppelVideo: (...args) => { calls.push(['end', ...args]); context.videoCallState.active = false; },
      deconnecterUtilisateur: async options => calls.push(['logout', options.sessionAlreadyRevoked]),
      window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
      showToast: text => calls.push(['toast', text]), console: { error() {} }
    };
    vm.runInNewContext(extract('    async function actualiserEtatAppelVideo()', '    function terminerAppelVideo('), context);
    await context.actualiserEtatAppelVideo();
    if (status === 401) {
      assert.deepEqual(calls, [['end', false, false, false], ['logout', true]]);
    } else if (status === 403) {
      assert.deepEqual(calls, [['end', false, true, false], ['toast', 'Accès à la visio refusé. L’appel est fermé sur cet appareil ; la fermeture de la salle n’est pas confirmée.']]);
    } else if (status === 404) {
      assert.deepEqual(calls, [['end', false], ['toast', 'Cet appel n’est plus disponible.']]);
    } else {
      assert.deepEqual(calls, [['toast', 'Erreur']]);
      assert.equal(context.videoCallState.active, true);
    }
  }
});

test('active video invitations offer join and decline actions only to the current session', async () => {
  const node = () => ({
    children: [], dataset: {}, classList: { remove() {} },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(type, handler) { this[type] = handler; }
  });
  const container = node();
  const actions = [];
  let authorization = 'Bearer first';
  let entityStatus = 'ringing';
  let failClose = false;
  const context = {
    connectedUser: { id: 'user', role: 'senior' },
    notificationLoadId: 0, notificationCountLoadId: 0, notificationReadEntries: [],
    invitationResponsesPending: new Map(),
    authHeaders: () => ({ Authorization: authorization }),
    document: { getElementById: id => id === 'notifications-senior' ? container : node(), createElement: node },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: message => message },
    clearTimeout() {}, surveillerNotificationsVisibles() {},
    actualiserCompteurNotifications() {}, formatDateTime: () => 'date',
    makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
    showToast: text => actions.push(['error', text]),
    rejoindreAppelVideo: async id => { actions.push(['join', id]); },
    planningRequest: async (url, options) => {
      if (url === '/api/notifications') return { unreadCount: 0, notifications: [
        { id: 'notice', type: 'video_call_invite', entityId: 'call', entityStatus, read: true }
      ] };
      actions.push([url, options.method, options.includeSenior]);
      if (failClose) {
        entityStatus = 'ended';
        throw new Error('Fermeture non confirmée');
      }
    }
  };
  vm.runInNewContext(`${extract('    async function chargerNotifications()', '    function traduireMessageSecurite(body)')}\nglobalThis.load = chargerNotifications;`, context);
  await context.load();
  const buttons = container.children[0].children.find(child => child.className === 'notification-actions').children;
  assert.equal(buttons[0].textContent, 'Rejoindre l’appel vidéo');
  authorization = 'Bearer second';
  buttons[0].click();
  await buttons[1].click();
  assert.equal(actions.length, 0);
  await context.load();
  const fresh = container.children[0].children.find(child => child.className === 'notification-actions').children;
  fresh[0].click();
  await new Promise(setImmediate);
  assert.deepEqual(actions, [['join', 'call']]);
  await context.load();
  await container.children[0].children.find(child => child.className === 'notification-actions').children[1].click();
  assert.deepEqual(actions.at(-1), ['/api/video/calls/call/end', 'POST', false]);
  failClose = true;
  await container.children[0].children.find(child => child.className === 'notification-actions').children[1].click();
  assert.deepEqual(actions.at(-1), ['error', 'Fermeture non confirmée']);
  assert.equal(container.children.length, 0);
});

test('text enlargement is available to every role, per account', () => {
  const classes = new Set(), values = new Map();
  const elements = { 'senior-large-toggle': { setAttribute() {} }, 'senior-large-status': {}, 'high-contrast-toggle': { setAttribute() {} } };
  const context = {
    connectedUser: { id: 'pro1', role: 'pro' },
    document: { body: { classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) } }, getElementById: id => elements[id] },
    window: { generationLiaisonTranslate: text => text },
    localStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) }
  };
  vm.runInNewContext(extract('    function initialiserTailleSenior(user)', '    function initialiserContrasteEleve(user)') + extract('    function initialiserContrasteEleve(user)', '    function changerContrasteEleve()') + extract('    function changerTailleSenior()', '    function changerVueSimplifiee(enabled)'), context);
  context.changerTailleSenior();
  assert.equal(classes.has('senior-large'), true);
  assert.equal(values.get('generation-liaison-senior-large-pro1'), 'true');
  context.initialiserTailleSenior({ id: 'pro2', role: 'establishment' });
  assert.equal(classes.has('senior-large'), false);
});

test('simplified senior view hides secondary home sections', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  for (const id of ['assistant-chat-panel', 'senior-shopping-section', 'senior-daily-recipe', 'senior-funeral-wishes', 'senior-next-visit']) {
    assert.match(html, new RegExp('body\\.senior-simple #' + id + '[,\\s{]'), id);
  }
});
