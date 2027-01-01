const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('app, help and admin scroll shortcuts respect reduced-motion preferences', () => {
  for (const file of ['app-mobile.html', 'admin.html', 'centre-aide.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const calls = [...source.matchAll(/\.scrollIntoView(?:\?\.)?\(\s*(\{[^}]*\})?\s*\)/g)];
    assert.ok(calls.length > 0, `${file} includes scroll actions`);
    for (const [, options] of calls) {
      assert.match(options || '', /\bbehavior\s*:/, `${file}: scrollIntoView must specify motion behavior`);
    }
  }
});

test('mobile navigation scrolls automatically and remains controllable', { skip: !browserPath }, async () => {
  const root = path.join(__dirname, '..');
  const source = fs.readFileSync(path.join(root, 'app-mobile.html'), 'utf8');
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const nav = source.slice(source.indexOf('<nav class="nav-bar"'), source.indexOf('</nav>', source.indexOf('<nav class="nav-bar"')) + '</nav>'.length);
  const server = http.createServer((req, res) => {
    if (req.url === '/accessibility-controls.js' || req.url === '/accessibility.css') {
      res.writeHead(200, { 'Content-Type': req.url.endsWith('.js') ? 'text/javascript' : 'text/css' });
      res.end(fs.readFileSync(path.join(root, req.url.slice(1))));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="fr"><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}<link rel="stylesheet" href="/accessibility.css"><script defer src="/accessibility-controls.js"></script></head><body class="senior-mode"><a class="skip-link" href="#content">Aller au contenu</a>${nav}<main id="content">Contenu</main><script>function switchScreen() {} function ouvrirAgenda() {} function ouvrirNotifications() {}</script></body></html>`);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}`, "!!document.querySelector('.gl-nav-motion-toggle')");
    await page.reduceMotion(false);
    await page.viewport(320, 800);
    await page.evaluate(`document.querySelector('#nav-bar').style.display = 'flex';
      for (const id of ['senior', 'proche', 'contacts', 'agenda', 'settings']) document.querySelector('#nav-' + id).style.display = 'flex';
      for (const id of ['aidant', 'pro']) document.querySelector('#nav-' + id).style.display = 'none';`);
    await page.wait("!document.querySelector('.gl-nav-motion-toggle').hidden");
    await page.wait("document.querySelector('#nav-bar').scrollLeft > 10", 5000);
    await page.evaluate("document.querySelector('#nav-bar').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'touch' }))");
    const touchAt = await page.evaluate("document.querySelector('#nav-bar').scrollLeft");
    assert.match(await page.evaluate("document.querySelector('.gl-nav-motion-toggle').getAttribute('aria-label')"), /Arrêter/);
    await page.wait(`document.querySelector('#nav-bar').scrollLeft > ${touchAt + 5}`, 5000);
    for (const pointerType of ['mouse', 'pen']) {
      await page.evaluate(`document.querySelector('#nav-bar').dispatchEvent(new PointerEvent('pointerenter', { pointerType: '${pointerType}' }))`);
      assert.match(await page.evaluate("document.querySelector('.gl-nav-motion-toggle').getAttribute('aria-label')"), /Reprendre/);
      const hoverAt = await page.evaluate("document.querySelector('#nav-bar').scrollLeft");
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.equal(await page.evaluate("document.querySelector('#nav-bar').scrollLeft"), hoverAt);
      await page.click('.gl-nav-motion-toggle');
      await page.wait(`document.querySelector('#nav-bar').scrollLeft > ${hoverAt + 5}`, 5000);
    }
    const external = await page.evaluate(`new Promise(resolve => {
      const nav = document.querySelector('#nav-bar');
      document.querySelector('#nav-settings').scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'end' });
      const requested = nav.scrollLeft;
      requestAnimationFrame(() => requestAnimationFrame(() => resolve({
        requested, actual: nav.scrollLeft,
        label: document.querySelector('.gl-nav-motion-toggle').getAttribute('aria-label')
      })));
    })`);
    assert.ok(external.requested > 0);
    assert.equal(external.actual, external.requested);
    assert.match(external.label, /Reprendre/);
    await page.click('.gl-nav-motion-toggle');
    await page.wait(`Math.abs(document.querySelector('#nav-bar').scrollLeft - ${external.requested}) > 5`, 5000);
    assert.match(await page.evaluate("document.querySelector('.gl-nav-motion-toggle').getAttribute('aria-label')"), /Arrêter/);
    await page.evaluate("document.querySelector('#nav-bar').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
    await page.evaluate("document.querySelector('#nav-bar').scrollLeft = 0");
    await page.click('.gl-nav-motion-toggle');
    await page.wait("document.querySelector('#nav-bar').scrollLeft > 10", 5000);
    await page.click('.gl-nav-motion-toggle');
    assert.match(await page.evaluate("document.querySelector('.gl-nav-motion-toggle').getAttribute('aria-label')"), /Reprendre/);
    const stoppedAt = await page.evaluate("document.querySelector('#nav-bar').scrollLeft");
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal(await page.evaluate("document.querySelector('#nav-bar').scrollLeft"), stoppedAt);
    await page.click('.gl-nav-motion-toggle');
    await page.wait(`document.querySelector('#nav-bar').scrollLeft > ${stoppedAt + 5}`, 5000);
    await page.evaluate("document.querySelector('#nav-bar').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
    assert.match(await page.evaluate("document.querySelector('.gl-nav-motion-toggle').getAttribute('aria-label')"), /Reprendre/);
    await page.evaluate("document.querySelector('#nav-bar').scrollLeft = 0");
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal(await page.evaluate("document.querySelector('#nav-bar').scrollLeft"), 0);
    await page.click('.gl-nav-motion-toggle');
    await page.evaluate("document.querySelector('.gl-display-settings').open = true");
    await page.wait("document.querySelector('.gl-nav-motion-toggle').getAttribute('aria-label').includes('Reprendre')");
    await page.evaluate("document.querySelector('.gl-display-settings').open = false");
    await page.click('.gl-nav-motion-toggle');
    await page.reduceMotion(true);
    await page.wait("document.querySelector('.gl-nav-motion-toggle').hidden");
    const reducedAt = await page.evaluate("document.querySelector('#nav-bar').scrollLeft");
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal(await page.evaluate("document.querySelector('#nav-bar').scrollLeft"), reducedAt);
    await page.reduceMotion(false);
    await page.wait("!document.querySelector('.gl-nav-motion-toggle').hidden");
    await page.evaluate(`(() => { const input = document.querySelector('[data-setting="motion"]');
      input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    assert.equal(await page.evaluate("document.querySelector('.gl-nav-motion-toggle').hidden"), true);
    await page.evaluate(`(() => { const input = document.querySelector('[data-setting="motion"]');
      input.checked = false; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await page.viewport(1024, 800);
    await page.wait("document.querySelector('.gl-nav-motion-toggle').hidden");
    await page.viewport(320, 800);
    await page.evaluate("document.querySelector('#nav-bar').style.display = 'none'");
    await page.wait("document.querySelector('.gl-nav-motion-toggle').hidden");
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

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
      '/admin.html': ['admin.html', 'text/html; charset=utf-8'],
      '/maquette-carnet-sante.html': ['maquette-carnet-sante.html', 'text/html; charset=utf-8'],
      '/simulation-louis-autonome.html': ['simulation-louis-autonome.html', 'text/html; charset=utf-8'],
      '/riddle-images/credits.html': ['riddle-images/credits.html', 'text/html; charset=utf-8']
    };
    if (files[req.url]) {
      const [file, type] = files[req.url];
      res.writeHead(200, { 'Content-Type': type });
      res.end(fs.readFileSync(path.join(root, file)));
    } else if (req.url === '/app-layout') {
      const source = fs.readFileSync(path.join(root, 'app-mobile.html'), 'utf8');
      const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
      const nav = source.slice(source.indexOf('<nav class="nav-bar"'), source.indexOf('</nav>', source.indexOf('<nav class="nav-bar"')) + '</nav>'.length);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const body = source.match(/<body[^>]*>/)[0];
      res.end(`<!doctype html><html lang="fr"><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}<link rel="stylesheet" href="/accessibility.css"><script defer src="/language.js"></script><script defer src="/accessibility-controls.js"></script></head>${body}<a class="skip-link" href="#content">Aller au contenu</a>${nav}<main id="content" class="screen-container active"><div style="height:1500px">Contenu</div></main><script>function switchScreen(name){window.lastScreen=name} function ouvrirAgenda(){window.lastScreen='agenda'} function ouvrirNotifications(){window.lastScreen='messages'}</script></body></html>`);
    } else if (req.url === '/admin-layout') {
      const source = fs.readFileSync(path.join(root, 'admin.html'), 'utf8');
      const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
      const nav = source.slice(source.indexOf('<nav class="side-nav"'), source.indexOf('</nav>', source.indexOf('<nav class="side-nav"')) + '</nav>'.length);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="fr"><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}<link rel="stylesheet" href="/accessibility.css"><script defer src="/language.js"></script><script defer src="/accessibility-controls.js"></script></head><body data-gl-hide-toolbar><section id="admin-view" hidden><div class="admin-body">${nav}<main style="height:1500px">Administration</main></div></section></body></html>`);
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const blockedStorage = req.url === '/blocked'
        ? '<script>Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } });</script>'
        : '';
      const smallScreen = req.url === '/small-screen'
        ? '<style>body{display:flex;flex-direction:column;height:100dvh;overflow:hidden}#content{flex:1;overflow:auto}</style>'
        : '';
      res.end(`<!doctype html><html lang="fr"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>html{scroll-behavior:smooth}</style><link rel="stylesheet" href="/accessibility.css">${smallScreen}${blockedStorage}<script defer src="/language.js"></script><script defer src="/accessibility-controls.js"></script></head><body><a class="skip-link" href="#content">Aller au contenu</a><main id="content"><a href="/other">Page suivante</a><button id="analytics-settings" onclick="window.cookieSettingsOpened=true">Cookies</button></main></body></html>`);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const origin = `http://127.0.0.1:${server.address().port}`;
    const ready = "document.readyState === 'complete' && !!document.querySelector('.gl-display-settings')";
    const page = await browser.page(origin, ready);
    await page.reduceMotion(false);
    assert.notEqual(await page.evaluate("getComputedStyle(document.body, '::before').display"), 'none');
    await page.evaluate(`document.querySelector('main').insertAdjacentHTML('beforeend',
      '<div id="focus-test"><input type="text"><input type="checkbox"><select><option>Choix</option></select><textarea></textarea><button aria-pressed="true">Activé</button><button role="tab" aria-selected="true">Sélectionné</button><button class="nav-item active">Navigation</button></div>')`);
    for (const contrast of [false, true]) {
      await page.evaluate(`document.documentElement.dataset.glHighContrast = '${contrast}'`);
      for (const selector of ['input[type=text]', 'input[type=checkbox]', 'select', 'textarea',
        'button[aria-pressed]', 'button[aria-selected]', 'button.nav-item.active']) {
        const focus = await page.evaluate(`(() => {
          const element = document.querySelector('#focus-test ${selector}');
          element.focus({ focusVisible: true });
          const style = getComputedStyle(element);
          return { visible: element.matches(':focus-visible'), width: style.outlineWidth,
            offset: style.outlineOffset, color: style.outlineColor };
        })()`);
        assert.deepEqual(focus, { visible: true, width: '3px', offset: '3px',
          color: contrast ? 'rgb(0, 60, 145)' : 'rgb(22, 59, 114)' }, `${selector}, contrast=${contrast}`);
      }
    }
    await page.evaluate("document.querySelector('#focus-test button.nav-item.active').blur()");
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#focus-test button.nav-item.active')).outlineColor"), 'rgb(0, 0, 0)');
    await page.evaluate("document.querySelector('#focus-test').remove(); document.documentElement.dataset.glHighContrast = 'false'");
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
    assert.equal(await page.evaluate("document.querySelector('.gl-useful-links').contains(document.querySelector('.gl-display-settings'))"), true);
    assert.equal(await page.evaluate("document.querySelector('.gl-useful-links nav').contains(document.querySelector('.gl-display-settings'))"), true);
    assert.equal(await page.evaluate("document.querySelector('.gl-links-bar').lastElementChild.matches('.gl-language-switch')"), true);
    assert.equal(await page.evaluate("document.querySelector('.gl-language-switch').getBoundingClientRect().left >= document.querySelector('.gl-useful-links nav').getBoundingClientRect().right"), true);
    assert.equal(await page.text('.gl-display-settings summary'), 'Affichage');
    assert.equal(await page.evaluate("document.querySelector('.gl-links-row').firstElementChild.getAttribute('href')"), '/');
    assert.equal(await page.evaluate("document.querySelector('.gl-useful-links').tagName"), 'DIV');
    assert.equal(await page.evaluate("document.querySelector('.gl-useful-links nav a').getBoundingClientRect().height > 0"), true);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.gl-links-row > a, .gl-cookie-settings')].every(element => { const style = getComputedStyle(element); const reference = getComputedStyle(document.querySelector('.gl-display-settings summary')); return style.borderStyle === reference.borderStyle && style.borderWidth === reference.borderWidth && style.borderRadius === reference.borderRadius && element.getBoundingClientRect().height >= 44; })"), true);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.gl-links-row > a, .gl-cookie-settings')].every(element => getComputedStyle(element).fontSize === getComputedStyle(document.querySelector('.gl-display-settings summary')).fontSize)"), true);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.gl-links-row')].every(row => [...row.children].slice(1).every((item, index) => item.getBoundingClientRect().left - row.children[index].getBoundingClientRect().right <= 5))"), true);
    assert.equal(await page.evaluate("document.querySelector('.gl-useful-links a[href=\"/cgu.html#mentions-legales\"]') !== null"), true);
    assert.equal(await page.evaluate("document.querySelector('.gl-useful-links a[href=\"/privacy-policy.html\"]')"), null);
    assert.equal(await page.evaluate("document.querySelectorAll('.gl-useful-links a[href^=\"https://www.pexels.com/\"]').length"), 0);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    assert.equal(await page.evaluate("new Set([...document.querySelectorAll('.gl-useful-links nav > *')].map(element => element.getBoundingClientRect().top)).size"), 2);
    assert.equal(await page.evaluate("document.querySelector('.gl-useful-links nav').scrollWidth > document.querySelector('.gl-useful-links nav').clientWidth"), true);
    assert.match(await page.text('.gl-useful-links-hint'), /défiler horizontalement/);
    await page.click('.gl-cookie-settings');
    assert.equal(await page.evaluate('window.cookieSettingsOpened'), true);
    await page.click('.gl-language-switch button[aria-label="English"]');
    assert.equal(await page.text('.gl-useful-links a[href="/centre-aide.html"]'), 'Help centre');
    assert.equal(await page.evaluate("document.querySelector('.gl-language-switch button[aria-label=\"English\"]').getAttribute('aria-pressed')"), 'true');
    await page.click('.gl-language-switch button:first-child');
    await page.click('.gl-display-settings summary');
    await page.select('.gl-display-settings select', 'large');
    assert.equal(await page.evaluate('getComputedStyle(document.documentElement).fontSize'), '18px');
    assert.equal(await page.evaluate('getComputedStyle(document.body).fontWeight'), '400');
    await page.select('.gl-display-settings select', 'extra');
    assert.equal(await page.evaluate("[...document.querySelectorAll('.gl-links-row > a, .gl-cookie-settings')].every(element => getComputedStyle(element).fontSize === getComputedStyle(document.querySelector('.gl-display-settings summary')).fontSize)"), true);
    assert.equal(await page.evaluate("[...document.body.querySelectorAll('*')].every(element => getComputedStyle(element).fontWeight === '700')"), true);
    await page.check('[data-setting="underline"]');
    await page.check('[data-setting="motion"]');
    await page.check('[data-setting="contrast"]');
    assert.equal(await page.evaluate('document.documentElement.dataset.glHighContrast'), 'true');
    await page.wait("getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)'");
    await page.evaluate("window.openSenior('content', 'content')");
    assert.equal(await page.evaluate('window.lastScrollOptions.behavior'), 'instant');
    assert.equal(await page.evaluate('getComputedStyle(document.documentElement).scrollBehavior'), 'auto');
    assert.equal(await page.evaluate('getComputedStyle(document.documentElement).fontSize'), '20px');
    assert.match(await page.evaluate('getComputedStyle(document.querySelector("main a")).textDecorationLine'), /underline/);
    assert.equal(await page.evaluate('document.documentElement.dataset.glReduceMotion'), 'true');
    for (const [file, expected] of [['cgu.html', '20px'], ['cgv.html', '20px'], ['aide-installation-android.html', '20px']]) {
      const actual = await browser.page(`${origin}/${file}`, ready);
      await actual.wait(`getComputedStyle(document.body).fontSize === ${JSON.stringify(expected)}`);
      assert.equal(await actual.evaluate('getComputedStyle(document.body).fontSize'), expected, file);
      assert.equal(await actual.evaluate("[...document.querySelectorAll('.gl-links-row > a, .gl-cookie-settings')].every(element => getComputedStyle(element).fontSize === getComputedStyle(document.querySelector('.gl-display-settings summary')).fontSize)"), true);
      if (file === 'cgv.html') {
        await actual.viewport(320, 700);
        assert.equal(await actual.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
        assert.equal(await actual.evaluate("document.querySelector('.table-scroll').scrollWidth > document.querySelector('.table-scroll').clientWidth"), true);
        await actual.evaluate("document.querySelector('.table-scroll').focus()");
        await actual.pressKey('ArrowRight', 39);
        await actual.wait("document.querySelector('.table-scroll').scrollLeft > 0");
        assert.equal(await actual.evaluate("getComputedStyle(document.getElementById('pricing-scroll-hint')).display"), 'block');
        await actual.evaluate("window.generationLiaisonSetLanguage('en')");
        assert.equal(await actual.text('#pricing-scroll-hint'), 'Scroll the table to the right to see the other columns.');
        await actual.evaluate("window.generationLiaisonSetLanguage('fr')");
      }
      await actual.close();
    }
    const next = await browser.page(`${origin}/other`, ready);
    await next.reduceMotion(false);
    assert.equal(await next.evaluate('getComputedStyle(document.documentElement).fontSize'), '20px');
    assert.equal(await next.evaluate('document.querySelector("[data-setting=underline]").checked'), true);
    assert.equal(await next.evaluate('document.querySelector("[data-setting=contrast]").checked'), true);
    await next.evaluate("document.documentElement.lang='en'; window.dispatchEvent(new Event('generationliaisonlanguagechange'))");
    assert.equal(await next.text('.gl-display-settings summary'), 'Display');
    assert.equal(await next.evaluate("document.querySelector('.gl-useful-links nav').getAttribute('aria-label')"), 'Useful links');
    assert.equal(await next.text('.gl-useful-links-hint'), 'Scroll horizontally to see all links.');
    assert.equal(await next.text('.gl-useful-links a[href="/centre-aide.html"]'), 'Help centre');
    await next.click('.gl-display-settings summary');
    await next.click('.gl-display-settings button');
    assert.equal(await next.evaluate('getComputedStyle(document.documentElement).fontSize'), '16px');
    assert.equal(await next.evaluate('document.documentElement.dataset.glUnderlineLinks'), 'false');
    assert.equal(await next.evaluate('document.documentElement.dataset.glReduceMotion'), 'false');
    assert.equal(await next.evaluate('document.documentElement.dataset.glHighContrast'), 'false');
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
    assert.equal(await small.evaluate("document.querySelector('.gl-useful-links nav').scrollWidth > document.querySelector('.gl-useful-links nav').clientWidth"), true);
    assert.equal(await small.evaluate("new Set([...document.querySelectorAll('.gl-useful-links nav > *')].map(element => element.getBoundingClientRect().top)).size"), 2);
    await small.evaluate("[...document.querySelectorAll('.gl-links-row > a, .gl-cookie-settings')].at(-1).focus()");
    assert.equal(await small.evaluate("document.querySelector('.gl-useful-links nav').scrollLeft > 0"), true);
    assert.equal(await small.evaluate("document.querySelector('.gl-language-switch').getBoundingClientRect().right <= innerWidth"), true);
    assert.equal(await small.evaluate("document.querySelector('#content').getBoundingClientRect().height > 0"), true);
    await small.click('.gl-display-settings summary');
    assert.equal(await small.evaluate("document.querySelector('.gl-display-settings').open"), true);
    assert.equal(await small.evaluate("document.querySelector('#content').getBoundingClientRect().height > 0"), true);
    await small.select('.gl-display-settings select', 'extra');
    await small.click('.gl-display-settings summary');
    assert.equal(await small.evaluate("new Set([...document.querySelectorAll('.gl-useful-links nav > *')].map(element => element.getBoundingClientRect().top)).size"), 2);
    assert.equal(await small.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    for (const file of ['maquette-carnet-sante.html', 'simulation-louis-autonome.html', 'riddle-images/credits.html']) {
      const actual = await browser.page(`${origin}/${file}`, ready);
      assert.equal(await actual.evaluate("!!document.querySelector('.gl-useful-links nav a[href=\"/centre-aide.html\"]')"), true);
      await actual.viewport(320, 700);
      assert.equal(await actual.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
      await actual.close();
    }
    const layout = await browser.page(`${origin}/app-layout`, ready);
    await layout.reduceMotion(false);
    await layout.evaluate("document.documentElement.dataset.glHighContrast = 'false'");
    assert.equal(await layout.evaluate("document.body.hasAttribute('data-gl-app-shell') && getComputedStyle(document.body, '::before').display === 'none'"), true);
    const loginLinks = ['Accueil', 'Affichage', 'Aide', 'Centre d’aide', 'Plus'];
    for (const width of [1013, 320]) {
      await layout.viewport(width, 700);
      assert.deepEqual(await layout.evaluate("[...document.querySelector('.gl-links-row').children].map(item => item.matches('details') ? item.querySelector('summary').textContent : item.textContent)"), loginLinks);
      assert.equal(await layout.evaluate("getComputedStyle(document.querySelector('.gl-useful-links-hint')).display"), 'none');
      assert.equal(await layout.evaluate("document.querySelector('.gl-links-nav').scrollWidth <= document.querySelector('.gl-links-nav').clientWidth"), true);
      assert.equal(await layout.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    }
    await layout.viewport(320, 500);
    assert.equal(await layout.evaluate("document.querySelector('.gl-more-links').contains(document.querySelector('a[href=\"/reset-password.html\"]'))"), true);
    assert.equal(await layout.evaluate("document.querySelector('.gl-links-row a[href=\"/evenements/\"]') === null"), true);
    assert.equal(await layout.evaluate("document.getElementById('nav-agenda') !== null"), true);
    assert.equal(await layout.evaluate("!!document.querySelector('.gl-links-bar > .gl-language-switch')"), true);
    for (const width of [320, 375, 414]) {
      await layout.viewport(width, 500);
      assert.equal(await layout.evaluate("[...document.querySelectorAll('.gl-language-switch button')].every(button => { const r = button.getBoundingClientRect(); return r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })"), true);
    }
    await layout.click('.gl-language-switch button:nth-child(2)');
    assert.equal(await layout.evaluate("document.documentElement.lang"), 'en');
    await layout.click('.gl-language-switch button:nth-child(1)');
    assert.equal(await layout.evaluate("document.documentElement.lang"), 'fr');
    await layout.viewport(320, 500);
    assert.equal(await layout.evaluate("document.querySelector('.gl-more-links summary').getBoundingClientRect().height"), await layout.evaluate("document.querySelector('.gl-display-settings summary').getBoundingClientRect().height"));
    assert.equal(await layout.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await layout.evaluate(`document.body.classList.add('soft-workspace');
      document.querySelector('#content').insertAdjacentHTML('beforeend', '<div id="palette-test"><button>A</button><button>B</button><button>C</button><button>D</button><button class="btn-danger">Danger</button><button aria-pressed="true">Actif</button><button disabled>Indisponible</button></div>')`);
    const palette = await layout.evaluate(`Array.from(document.querySelectorAll('#palette-test button'), button => {
      const style = getComputedStyle(button);
      return { background: style.backgroundImage, color: style.color, shadow: style.boxShadow, disabled: button.disabled };
    })`);
    assert.equal(new Set(palette.slice(0, 4).map(button => button.background)).size, 4);
    assert.match(palette[4].background, /248, 222, 219/);
    assert.notEqual(palette[5].shadow, 'none');
    assert.equal(palette[6].disabled, true);
    for (const button of palette) {
      const colors = [button.color, ...button.background.match(/rgba?\([^)]+\)/g)];
      const luminance = value => {
        const rgb = value.match(/[\d.]+/g).slice(0, 3).map(Number).map(channel => {
          channel /= 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
      };
      for (const background of colors.slice(1)) {
        const [light, dark] = [luminance(colors[0]), luminance(background)].sort((a, b) => b - a);
        assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, JSON.stringify(button));
      }
    }
    await layout.evaluate("document.body.classList.add('high-contrast')");
    assert.deepEqual(await layout.evaluate(`(() => {
      const style = getComputedStyle(document.querySelector('#palette-test button'));
      return {color: style.borderColor, width: style.borderTopWidth};
    })()`), { color: 'rgb(0, 0, 0)', width: '2px' });
    await layout.evaluate("document.body.classList.remove('high-contrast')");
    await layout.evaluate("document.documentElement.dataset.glHighContrast = 'true'");
    assert.deepEqual(await layout.evaluate(`(() => {
      const style = getComputedStyle(document.querySelector('#palette-test button'));
      return {color: style.color, background: style.backgroundColor, image: style.backgroundImage};
    })()`), { color: 'rgb(0, 0, 0)', background: 'rgb(255, 255, 255)', image: 'none' });
    await layout.evaluate("document.documentElement.dataset.glHighContrast = 'false'; document.body.classList.replace('soft-workspace', 'senior-mode')");
    assert.match(await layout.evaluate("getComputedStyle(document.querySelector('#palette-test button')).backgroundImage"), /191, 227, 210/);
    await layout.evaluate("document.documentElement.dataset.glHighContrast = 'true'");
    assert.deepEqual(await layout.evaluate(`(() => {
      const style = getComputedStyle(document.querySelector('#palette-test button'));
      return {color: style.color, background: style.backgroundColor, image: style.backgroundImage};
    })()`), { color: 'rgb(0, 0, 0)', background: 'rgb(255, 255, 255)', image: 'none' });
    await layout.evaluate(`document.body.classList.add('senior-simple');
      document.querySelector('#content').insertAdjacentHTML('beforeend', '<div id="main-app-senior"><div id="senior-simple-actions"><button>Simplifié</button></div></div>')`);
    assert.deepEqual(await layout.evaluate(`(() => {
      const style = getComputedStyle(document.querySelector('#senior-simple-actions button'));
      return {color: style.color, background: style.backgroundColor, image: style.backgroundImage};
    })()`), { color: 'rgb(0, 0, 0)', background: 'rgb(255, 255, 255)', image: 'none' });
    await layout.evaluate("document.querySelector('#main-app-senior').remove(); document.body.classList.remove('senior-simple')");
    await layout.evaluate("document.documentElement.dataset.glHighContrast = 'false'; document.querySelector('#palette-test').remove(); document.body.classList.remove('senior-mode')");
    await layout.evaluate("document.body.classList.add('senior-mode'); document.querySelector('#nav-bar').style.display='flex'; for (const id of ['senior','proche','contacts','agenda','settings']) document.querySelector('#nav-'+id).style.display='flex'; for (const id of ['aidant','pro']) document.querySelector('#nav-'+id).style.display='none'");
    await layout.wait("document.querySelector('.gl-top-tools').classList.contains('gl-auth-navigation')");
    assert.equal(await layout.evaluate("document.querySelector('.gl-links-bar').contains(document.querySelector('#nav-bar'))"), true);
    assert.equal(await layout.evaluate("document.querySelector('#nav-bar').contains(document.querySelector('.gl-display-settings'))"), true);
    assert.equal(await layout.evaluate("document.querySelector('#nav-bar').contains(document.querySelector('.gl-quick-help'))"), true);
    assert.equal(await layout.evaluate("document.querySelector('.gl-links-bar > .gl-language-switch') !== null"), true);
    await layout.click('.gl-quick-help summary');
    assert.equal(await layout.evaluate("document.querySelector('.gl-quick-help a[href=\"/centre-aide.html#help-messages\"]').target"), '_blank');
    await layout.evaluate("document.querySelector('.gl-quick-help summary').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
    assert.equal(await layout.evaluate("document.activeElement.matches('.gl-quick-help summary') && !document.querySelector('.gl-quick-help').open"), true);
    assert.ok(await layout.evaluate("Math.abs(document.querySelector('.gl-display-settings summary').getBoundingClientRect().height - document.querySelector('#nav-senior').getBoundingClientRect().height) < 1"));
    await layout.click('.gl-display-settings summary');
    assert.equal(await layout.evaluate("document.querySelector('.gl-display-settings').open"), true);
    assert.equal(await layout.evaluate("document.querySelector('#content').getBoundingClientRect().height > 0"), true);
    await layout.evaluate("document.querySelector('.gl-display-settings select').scrollIntoView({behavior:'instant', block:'center', inline:'center'})");
    const controlBounds = await layout.evaluate("(() => { const r = document.querySelector('.gl-display-settings select').getBoundingClientRect(); const n = document.querySelector('#nav-bar').getBoundingClientRect(); return {control: r.toJSON(), nav: n.toJSON()}; })()");
    assert.ok(controlBounds.control.left >= controlBounds.nav.left - 1 && controlBounds.control.right <= controlBounds.nav.right + 1 && controlBounds.control.top >= controlBounds.nav.top - 1 && controlBounds.control.bottom <= controlBounds.nav.bottom + 1, JSON.stringify(controlBounds));
    await layout.select('.gl-display-settings select', 'large');
    assert.equal(await layout.evaluate("document.documentElement.dataset.glTextSize"), 'large');
    await layout.click('.gl-display-settings summary');
    assert.equal(await layout.evaluate("getComputedStyle(document.querySelector('.gl-links-nav')).display"), 'none');
    assert.equal(await layout.evaluate("document.querySelector('.gl-language-switch').getBoundingClientRect().right <= innerWidth"), true);
    assert.equal(await layout.evaluate("document.querySelector('#nav-bar').getBoundingClientRect().bottom <= document.querySelector('#content').getBoundingClientRect().top"), true);
    assert.equal(await layout.evaluate("document.querySelector('#content').getBoundingClientRect().height >= 100"), true);
    const navTop = await layout.evaluate("document.querySelector('#nav-bar').getBoundingClientRect().top");
    await layout.evaluate("document.querySelector('#content').scrollTop = 500");
    assert.equal(await layout.evaluate("document.querySelector('#nav-bar').getBoundingClientRect().top"), navTop);
    await layout.click('#nav-agenda');
    assert.equal(await layout.evaluate('window.lastScreen'), 'agenda');
    await layout.evaluate("document.body.classList.add('senior-large')");
    assert.equal(await layout.evaluate("document.querySelector('#content').getBoundingClientRect().height > 0"), true);
    await layout.evaluate("document.body.classList.remove('senior-large', 'senior-mode')");
    const roles = {
      senior: ['senior', 'proche', 'contacts', 'agenda', 'settings'],
      aidant: ['aidant', 'directory', 'contacts', 'agenda', 'notifications', 'settings'],
      pro: ['pro', 'contacts', 'agenda', 'notifications', 'settings'],
      staff: ['staff', 'settings'],
      establishment: ['establishment', 'settings']
    };
    for (const [role, visible] of Object.entries(roles)) {
      await layout.evaluate(`(() => {
        const visible = ${JSON.stringify(visible)};
        for (const button of document.querySelectorAll('#nav-bar .nav-item')) {
          button.style.display = visible.includes(button.id.slice(4)) ? 'flex' : 'none';
        }
      })()`);
      await layout.wait(`document.querySelector('#nav-${visible[0]}').nextElementSibling.matches('.gl-display-settings')`);
      for (const [width, height] of [[320, 500], [768, 700], [1280, 800]]) {
        await layout.viewport(width, height);
        assert.equal(await layout.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `${role} ${width}px`);
        assert.ok(await layout.evaluate("document.querySelector('#content').getBoundingClientRect().height >= 100"), `${role} ${width}px content`);
        assert.equal(await layout.evaluate("document.querySelector('.gl-language-switch').getBoundingClientRect().right <= innerWidth"), true);
        await layout.click('.gl-display-settings summary');
        await layout.evaluate("document.querySelector('.gl-display-settings select').scrollIntoView({behavior:'instant', block:'center', inline:'center'})");
        await layout.wait(`(() => {
          const c = document.querySelector('.gl-display-settings select').getBoundingClientRect();
          const n = document.querySelector('#nav-bar').getBoundingClientRect();
          return c.left >= n.left - 1 && c.right <= n.right + 1 && c.top >= n.top - 1 && c.bottom <= n.bottom + 1;
        })()`);
        await layout.click('.gl-display-settings summary');
        await layout.click('.gl-quick-help summary');
        await layout.evaluate("document.querySelector('.gl-quick-help a').scrollIntoView({behavior:'instant', block:'center', inline:'center'})");
        await layout.wait(`(() => {
          const c = document.querySelector('.gl-quick-help a').getBoundingClientRect();
          const n = document.querySelector('#nav-bar').getBoundingClientRect();
          return c.left >= n.left - 1 && c.right <= n.right + 1 && c.top >= n.top - 1 && c.bottom <= n.bottom + 1;
        })()`);
        await layout.click('.gl-quick-help summary');
      }
    }
    await layout.viewport(320, 500);
    await layout.evaluate(`(() => {
      document.body.classList.add('senior-mode', 'senior-large');
      const visible = ${JSON.stringify(roles.senior)};
      for (const button of document.querySelectorAll('#nav-bar .nav-item')) {
        button.style.display = visible.includes(button.id.slice(4)) ? 'flex' : 'none';
      }
    })()`);
    await layout.wait("document.querySelector('#nav-senior').nextElementSibling.matches('.gl-display-settings')");
    assert.equal(await layout.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    assert.ok(await layout.evaluate("document.querySelector('#content').getBoundingClientRect().height >= 100"));
    await layout.click('.gl-display-settings summary');
    await layout.evaluate("document.querySelector('.gl-display-settings select').scrollIntoView({behavior:'instant', block:'center', inline:'center'})");
    await layout.wait(`(() => {
      const c = document.querySelector('.gl-display-settings select').getBoundingClientRect();
      const n = document.querySelector('#nav-bar').getBoundingClientRect();
      return c.left >= n.left - 1 && c.right <= n.right + 1 && c.top >= n.top - 1 && c.bottom <= n.bottom + 1;
    })()`);
    const seniorBounds = await layout.evaluate(`(() => {
      const c = document.querySelector('.gl-display-settings select').getBoundingClientRect();
      const n = document.querySelector('#nav-bar').getBoundingClientRect();
      return { c: c.toJSON(), n: n.toJSON(), fits: c.left >= n.left - 1 && c.right <= n.right + 1 && c.top >= n.top - 1 && c.bottom <= n.bottom + 1 };
    })()`);
    assert.equal(seniorBounds.fits, true, JSON.stringify(seniorBounds));
    await layout.click('.gl-display-settings summary');
    await layout.click('.gl-quick-help summary');
    await layout.evaluate("document.querySelector('.gl-quick-help a').scrollIntoView({behavior:'instant', block:'center', inline:'center'})");
    await layout.wait(`(() => {
      const c = document.querySelector('.gl-quick-help a').getBoundingClientRect();
      const n = document.querySelector('#nav-bar').getBoundingClientRect();
      return c.left >= n.left - 1 && c.right <= n.right + 1 && c.top < n.bottom && c.bottom > n.top;
    })()`);
    await layout.click('.gl-quick-help summary');
    await layout.evaluate("document.body.classList.remove('senior-mode', 'senior-large')");
    await layout.evaluate("document.querySelector('#nav-bar').style.display='none'");
    await layout.wait("!document.querySelector('.gl-top-tools').classList.contains('gl-auth-navigation')");
    assert.notEqual(await layout.evaluate("getComputedStyle(document.querySelector('.gl-links-nav')).display"), 'none');
    assert.equal(await layout.evaluate("document.querySelector('.gl-links-nav').contains(document.querySelector('.gl-display-settings'))"), true);
    assert.deepEqual(await layout.evaluate("[...document.querySelector('.gl-links-row').children].map(item => item.matches('details') ? item.querySelector('summary').textContent : item.textContent)"), loginLinks);
    assert.equal(await layout.evaluate("!!document.querySelector('.gl-links-bar > .gl-language-switch')"), true);
    await layout.close();
    await page.select('.gl-display-settings select', 'extra');
    const adminPage = await browser.page(`${origin}/admin.html`, "document.readyState === 'complete'");
    assert.equal(await adminPage.evaluate("document.querySelector('.gl-top-tools')"), null);
    assert.equal(await adminPage.evaluate("document.documentElement.dataset.glTextSize"), 'extra');
    await adminPage.close();
    const admin = await browser.page(`${origin}/admin-layout`, "document.readyState === 'complete'");
    await admin.viewport(320, 500);
    assert.equal(await admin.evaluate("document.querySelector('.gl-top-tools')"), null);
    assert.equal(await admin.evaluate("document.documentElement.dataset.glTextSize"), 'extra');
    await admin.evaluate("document.querySelector('#admin-view').hidden = false");
    assert.equal(await admin.evaluate("document.querySelector('#admin-view .admin-body').contains(document.querySelector('#admin-nav'))"), true);
    assert.equal(await admin.evaluate("getComputedStyle(document.querySelector('#admin-nav')).display !== 'none'"), true);
    assert.notEqual(await admin.evaluate("getComputedStyle(document.querySelector('#admin-nav .nav-item:not(.active)')).backgroundColor"), 'rgba(0, 0, 0, 0)');
    assert.notEqual(await admin.evaluate("getComputedStyle(document.querySelector('#admin-nav .nav-item:not(.active)')).backgroundColor"),
      await admin.evaluate("getComputedStyle(document.querySelector('#admin-nav .nav-item.active')).backgroundColor"));
    await admin.evaluate(`document.querySelector('#admin-view main').insertAdjacentHTML('beforeend',
      '<section class="panel" data-section="accounts"><div class="external-review-summary"><button class="button secondary" aria-pressed="false">Non sélectionné</button><button class="button secondary" aria-pressed="true">Sélectionné</button></div></section>')`);
    assert.notEqual(await admin.evaluate("getComputedStyle(document.querySelector('.external-review-summary [aria-pressed=true]')).boxShadow"), 'none');
    assert.notEqual(await admin.evaluate("getComputedStyle(document.querySelector('.external-review-summary [aria-pressed=false]')).backgroundColor"), 'rgb(255, 255, 255)');
    await page.select('.gl-display-settings select', 'large');
    await admin.wait("document.documentElement.dataset.glTextSize === 'large'");
    await admin.evaluate("document.querySelector('#admin-view').hidden = true");
    assert.equal(await admin.evaluate("document.querySelector('.gl-top-tools')"), null);
    await admin.close();
    await blocked.click('.gl-display-settings summary');
    await blocked.select('.gl-display-settings select', 'large');
    await blocked.wait("getComputedStyle(document.documentElement).fontSize === '18px'");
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
