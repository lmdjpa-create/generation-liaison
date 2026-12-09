const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('display preferences apply, persist across pages, translate and reset', { skip: !browserPath }, async () => {
  const root = path.join(__dirname, '..');
  const server = http.createServer((req, res) => {
    const files = {
      '/accessibility.css': ['accessibility.css', 'text/css'],
      '/accessibility-controls.js': ['accessibility-controls.js', 'text/javascript'],
      '/language.js': ['language.js', 'text/javascript'],
      '/cgu.html': ['cgu.html', 'text/html; charset=utf-8'],
      '/cgv.html': ['cgv.html', 'text/html; charset=utf-8'],
      '/aide-installation-android.html': ['aide-installation-android.html', 'text/html; charset=utf-8'],
      '/admin.html': ['admin.html', 'text/html; charset=utf-8']
    };
    if (files[req.url]) {
      const [file, type] = files[req.url];
      res.writeHead(200, { 'Content-Type': type });
      res.end(fs.readFileSync(path.join(root, file)));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const blockedStorage = req.url === '/blocked'
        ? '<script>Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } });</script>'
        : '';
      const smallScreen = req.url === '/small-screen'
        ? '<style>body{display:flex;flex-direction:column;height:100dvh;overflow:hidden}#content{flex:1;overflow:auto}</style>'
        : '';
      res.end(`<!doctype html><html lang="fr"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>html{scroll-behavior:smooth}</style><link rel="stylesheet" href="/accessibility.css">${smallScreen}${blockedStorage}<script defer src="/accessibility-controls.js"></script></head><body><a class="skip-link" href="#content">Aller au contenu</a><main id="content"><a href="/other">Page suivante</a><button id="analytics-settings" onclick="window.cookieSettingsOpened=true">Cookies</button></main></body></html>`);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const origin = `http://127.0.0.1:${server.address().port}`;
    const ready = "document.readyState === 'complete' && !!document.querySelector('.gl-display-settings')";
    const page = await browser.page(origin, ready);
    const appSource = fs.readFileSync(path.join(root, 'app-mobile.html'), 'utf8');
    const start = appSource.indexOf('    function ouvrirSectionSenior(detailsId, targetId)');
    const end = appSource.indexOf('    function ouvrirJournalSenior()', start);
    assert.ok(start >= 0 && end > start);
    const openSection = `${appSource.slice(start, end)}; return ouvrirSectionSenior;`;
    await page.evaluate(`window.openSenior = new Function(${JSON.stringify(openSection)})(); document.getElementById('content').scrollIntoView = options => { window.lastScrollOptions = options; };`);
    await page.evaluate("window.openSenior('content', 'content')");
    assert.equal(await page.evaluate('window.lastScrollOptions.behavior'), 'smooth');
    assert.equal(await page.evaluate('getComputedStyle(document.documentElement).scrollBehavior'), 'smooth');
    await page.viewport(320, 700);
    await page.click('.gl-useful-links summary');
    assert.equal(await page.evaluate("document.querySelector('.gl-useful-links a[href=\"/cgu.html#mentions-legales\"]') !== null"), true);
    assert.equal(await page.evaluate("document.querySelector('.gl-useful-links a[href=\"/privacy-policy.html\"]') !== null"), true);
    assert.equal(await page.evaluate("document.querySelectorAll('.gl-useful-links a[href^=\"https://www.pexels.com/\"]').length"), 2);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await page.click('.gl-useful-links button');
    assert.equal(await page.evaluate('window.cookieSettingsOpened'), true);
    await page.click('.gl-display-settings summary');
    await page.select('.gl-display-settings select', 'large');
    assert.equal(await page.evaluate('getComputedStyle(document.documentElement).fontSize'), '18px');
    await page.select('.gl-display-settings select', 'extra');
    await page.check('[data-setting="underline"]');
    await page.check('[data-setting="motion"]');
    await page.evaluate("window.openSenior('content', 'content')");
    assert.equal(await page.evaluate('window.lastScrollOptions.behavior'), 'instant');
    assert.equal(await page.evaluate('getComputedStyle(document.documentElement).scrollBehavior'), 'auto');
    assert.equal(await page.evaluate('getComputedStyle(document.documentElement).fontSize'), '20px');
    assert.match(await page.evaluate('getComputedStyle(document.querySelector("main a")).textDecorationLine'), /underline/);
    assert.equal(await page.evaluate('document.documentElement.dataset.glReduceMotion'), 'true');
    for (const [file, expected] of [['cgu.html', '20px'], ['cgv.html', '20px'], ['aide-installation-android.html', '20px'], ['admin.html', '18.75px']]) {
      const actual = await browser.page(`${origin}/${file}`, ready);
      assert.equal(await actual.evaluate('getComputedStyle(document.body).fontSize'), expected);
      await actual.close();
    }
    const next = await browser.page(`${origin}/other`, ready);
    assert.equal(await next.evaluate('getComputedStyle(document.documentElement).fontSize'), '20px');
    assert.equal(await next.evaluate('document.querySelector("[data-setting=underline]").checked'), true);
    await next.evaluate("document.documentElement.lang='en'; window.dispatchEvent(new Event('generationliaisonlanguagechange'))");
    assert.equal(await next.text('.gl-display-settings summary'), 'Display and accessibility');
    assert.equal(await next.text('.gl-useful-links summary'), 'Useful links');
    assert.equal(await next.text('.gl-useful-links a[href="/centre-aide.html"]'), 'Help centre');
    await next.click('.gl-display-settings summary');
    await next.click('.gl-display-settings button');
    assert.equal(await next.evaluate('getComputedStyle(document.documentElement).fontSize'), '16px');
    assert.equal(await next.evaluate('document.documentElement.dataset.glUnderlineLinks'), 'false');
    assert.equal(await next.evaluate('document.documentElement.dataset.glReduceMotion'), 'false');
    assert.equal(await next.evaluate('window.generationLiaisonScrollBehavior()'), 'smooth');
    await next.evaluate("window.matchMedia = query => ({ matches: query === '(prefers-reduced-motion: reduce)' })");
    assert.equal(await next.evaluate('window.generationLiaisonScrollBehavior()'), 'instant');
    await next.evaluate("document.querySelector('.gl-display-settings select').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
    assert.equal(await next.evaluate("document.activeElement.matches('.gl-display-settings summary') && !document.querySelector('.gl-display-settings').open"), true);
    await next.evaluate("localStorage.setItem('generation-liaison-display', JSON.stringify({size:'invalid', underline:'true', motion:1}))");
    const invalid = await browser.page(`${origin}/invalid`, ready);
    assert.equal(await invalid.evaluate('document.documentElement.dataset.glTextSize'), 'standard');
    assert.equal(await invalid.evaluate('document.documentElement.dataset.glUnderlineLinks'), 'false');
    assert.equal(await invalid.evaluate('document.documentElement.dataset.glReduceMotion'), 'false');
    const blocked = await browser.page(`${origin}/blocked`, ready);
    assert.match(await blocked.text('.gl-display-settings [role=status]'), /ne peuvent pas être enregistrés/);
    const app = await browser.page(`${origin}/app-mobile.html`, ready);
    assert.equal(await app.evaluate("document.querySelector('.gl-useful-links a[href=\"/centre-aide.html\"]').target"), '_blank');
    assert.match(await app.evaluate("document.querySelector('.gl-useful-links a[href=\"/centre-aide.html\"]').getAttribute('aria-label')"), /nouvel onglet/);
    const small = await browser.page(`${origin}/small-screen`, ready);
    await small.viewport(320, 500);
    await small.click('.gl-useful-links summary');
    assert.equal(await small.evaluate("document.querySelector('.gl-useful-links nav').scrollHeight > document.querySelector('.gl-useful-links nav').clientHeight"), true);
    assert.equal(await small.evaluate("document.querySelector('#content').getBoundingClientRect().height > 0"), true);
    await small.click('.gl-display-settings summary');
    await small.wait("!document.querySelector('.gl-useful-links').open");
    assert.equal(await small.evaluate("document.querySelector('.gl-display-settings').open"), true);
    await blocked.click('.gl-display-settings summary');
    await blocked.select('.gl-display-settings select', 'large');
    assert.equal(await blocked.evaluate('getComputedStyle(document.documentElement).fontSize'), '18px');
    assert.match(await blocked.text('.gl-display-settings [role=status]'), /ne peuvent pas être enregistrés/);
    await next.evaluate("localStorage.setItem('generation-liaison-display', '{broken')");
    const corrupt = await browser.page(`${origin}/corrupt`, ready);
    assert.equal(await corrupt.evaluate('document.documentElement.dataset.glTextSize'), 'standard');
    assert.match(await corrupt.text('.gl-display-settings [role=status]'), /réglages enregistrés sont illisibles/i);
    await corrupt.evaluate("document.documentElement.lang='en'; window.dispatchEvent(new Event('generationliaisonlanguagechange'))");
    assert.match(await corrupt.text('.gl-display-settings [role=status]'), /Saved settings cannot be read/);
    await corrupt.click('.gl-display-settings summary');
    await corrupt.select('.gl-display-settings select', 'large');
    assert.equal(await corrupt.text('.gl-display-settings [role=status]'), '');
    const restored = await browser.page(`${origin}/restored`, ready);
    assert.equal(await restored.evaluate('getComputedStyle(document.documentElement).fontSize'), '18px');
    assert.equal(await restored.text('.gl-display-settings [role=status]'), '');
    await corrupt.select('.gl-display-settings select', 'extra');
    await restored.wait("document.documentElement.dataset.glTextSize === 'extra'");
    assert.equal(await restored.evaluate("document.querySelector('.gl-display-settings select').value"), 'extra');
    await corrupt.check('[data-setting="underline"]');
    await restored.wait("document.documentElement.dataset.glUnderlineLinks === 'true'");
    await corrupt.check('[data-setting="motion"]');
    await restored.wait("window.generationLiaisonScrollBehavior() === 'instant'");
    assert.equal(await restored.evaluate("document.querySelector('[data-setting=motion]').checked"), true);
    await restored.evaluate("window.dispatchEvent(new StorageEvent('storage', { key: 'generation-liaison-display', newValue: null, storageArea: sessionStorage }))");
    assert.equal(await restored.evaluate('document.documentElement.dataset.glTextSize'), 'extra');
    await next.evaluate("localStorage.setItem('generation-liaison-display', '{broken')");
    await restored.wait("document.querySelector('.gl-display-settings [role=status]').textContent.includes('illisibles')");
    assert.equal(await restored.evaluate('document.documentElement.dataset.glTextSize'), 'standard');
    await corrupt.click('.gl-display-settings button');
    await restored.wait("document.querySelector('.gl-display-settings [role=status]').textContent === ''");
    assert.equal(await restored.evaluate('document.documentElement.dataset.glTextSize'), 'standard');
    await corrupt.select('.gl-display-settings select', 'extra');
    await restored.wait("document.documentElement.dataset.glTextSize === 'extra'");
    await next.evaluate("localStorage.clear()");
    await restored.wait("document.documentElement.dataset.glTextSize === 'standard'");
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
