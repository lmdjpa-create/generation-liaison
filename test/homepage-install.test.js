const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const homepage = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const mobileApp = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
const installScript = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'homepage-install.js'), 'utf8');
const languageScript = fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8');

function createHarness() {
  const listeners = {};
  const buttonListeners = {};
  const button = {
    hidden: true,
    addEventListener(name, callback) {
      buttonListeners[name] = callback;
    }
  };
  const status = { hidden: true, textContent: '' };
  const document = {
    getElementById(id) {
      return id === 'pwa-install-button' ? button : id === 'pwa-install-status' ? status : null;
    }
  };
  const window = {
    generationLiaisonTranslate: text => `EN:${text}`,
    addEventListener(name, callback) {
      listeners[name] = callback;
    }
  };
  vm.runInNewContext(installScript, {
    document,
    window,
    console: { error() {} }
  });
  return { button, buttonListeners, listeners, status };
}

test('homepage exposes a browser-triggered install action without replacing platform-specific guidance', () => {
  assert.match(homepage, /<script src="\/homepage-install\.js" defer><\/script>/);
  assert.match(homepage, /id="pwa-install-button" hidden>Installer la version web<\/button>/);
  assert.match(homepage, /id="pwa-install-status" role="status" aria-live="polite" hidden/);
  assert.match(homepage, /le bouton « Installer la version web » s’affiche lorsqu’une installation est proposée/);
  assert.match(homepage, /Sur iPhone : ajouter le site à l’écran d’accueil/);
  assert.match(homepage, /Télécharger l’application Android/);
  assert.match(mobileApp, /<script defer src="\/homepage-install\.js"><\/script>/);
  assert.match(mobileApp, /id="pwa-install-button" hidden>Installer la version web<\/button>/);
  assert.match(mobileApp, /id="pwa-install-status" role="status" aria-live="polite" hidden/);
  assert.match(mobileApp, /Sur iPhone, ouvrez cette page dans Safari, touchez « Partager », puis « Ajouter à l’écran d’accueil »/);
});

test('install prompt labels and status messages translate into English', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(languageScript, { window, document });
  assert.equal(window.generationLiaisonTranslate('Installer la version web'), 'Install the web app');
  assert.equal(window.generationLiaisonTranslate('Sur iPhone, ouvrez cette page dans Safari, touchez « Partager », puis « Ajouter à l’écran d’accueil ».'),
    'On iPhone, open this page in Safari, tap “Share”, then “Add to Home Screen”.');
  assert.equal(window.generationLiaisonTranslate('La version web a été installée.'), 'The web app has been installed.');
  assert.match(window.generationLiaisonTranslate('Non, Génération Liaison fonctionne directement dans un navigateur Internet. Sur les navigateurs compatibles, le bouton « Installer la version web » s’affiche lorsqu’une installation est proposée. Sur Android, une application distincte est aussi disponible au téléchargement. Sur iPhone, utilisez « Partager » dans Safari puis « Ajouter à l’écran d’accueil ».'),
    /In compatible browsers, the “Install the web app” button appears when installation is available/);
});

test('supported browsers reveal the install button and report accepted or declined prompts', async () => {
  const { button, buttonListeners, listeners, status } = createHarness();
  let prevented = false;
  let prompted = false;
  listeners.beforeinstallprompt({
    preventDefault() {
      prevented = true;
    },
    async prompt() {
      prompted = true;
    },
    userChoice: Promise.resolve({ outcome: 'accepted' })
  });

  assert.equal(prevented, true);
  assert.equal(button.hidden, false);
  await buttonListeners.click();
  assert.equal(prompted, true);
  assert.equal(button.hidden, true);
  assert.equal(status.hidden, false);
  assert.equal(status.textContent, 'EN:La demande d’installation a été acceptée.');

  listeners.beforeinstallprompt({
    preventDefault() {},
    async prompt() {},
    userChoice: Promise.resolve({ outcome: 'dismissed' })
  });
  await buttonListeners.click();
  assert.equal(status.textContent, 'EN:Vous pouvez ajouter le site plus tard depuis le menu de votre navigateur.');
});

test('failed prompts and completed installations provide accessible feedback', async () => {
  const { button, buttonListeners, listeners, status } = createHarness();
  listeners.beforeinstallprompt({
    preventDefault() {},
    async prompt() {
      throw new Error('prompt failed');
    }
  });
  await buttonListeners.click();
  assert.equal(button.hidden, true);
  assert.equal(status.hidden, false);
  assert.equal(status.textContent, 'EN:Impossible de lancer l’installation. Utilisez le menu de votre navigateur pour ajouter le site.');

  listeners.appinstalled();
  assert.equal(status.textContent, 'EN:La version web a été installée.');
});
