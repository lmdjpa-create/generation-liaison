const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const presentationPages = ['presentation-residences.html', 'presentation-intervenants.html', 'presentation-senior.html', 'presentation-proches.html'];

test('presentation pages use the compact homepage toolbar', () => {
  for (const file of presentationPages) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.match(source, /<body\b[^>]*\bdata-gl-home-toolbar\b/, file);
  }
});

test('homepage guidance and fictional Lia examples work without personal input', { skip: !browserPath }, async () => {
  const root = path.join(__dirname, '..');
  const files = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/language.js': ['language.js', 'text/javascript'],
    '/accessibility-controls.js': ['accessibility-controls.js', 'text/javascript'],
    '/accessibility.css': ['accessibility.css', 'text/css'],
    '/presentation.css': ['presentation.css', 'text/css'],
    '/help-bubbles.js': ['help-bubbles.js', 'text/javascript'],
    '/homepage-audio/musique-generation-liaison-note-aigue.mp3': ['marketing/musique-generation-liaison-note-aigue.mp3', 'audio/mpeg'],
    '/reset-password.html': ['reset-password.html', 'text/html; charset=utf-8']
  };
  for (const file of presentationPages) files[`/${file}`] = [file, 'text/html; charset=utf-8'];
  const server = http.createServer((req, res) => {
    const file = files[req.url];
    if (!file) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': file[1] });
    res.end(fs.readFileSync(path.join(root, file[0])));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    for (const file of presentationPages) {
      const residence = await browser.page(`http://127.0.0.1:${server.address().port}/${file}`, "document.readyState === 'complete' && !!document.querySelector('.gl-more-links')");
      for (const width of [320, 1013]) {
        await residence.viewport(width, 700);
        assert.equal(await residence.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
      }
      assert.deepEqual(await residence.evaluate("[...document.querySelector('.gl-links-row').children].map(el => el.tagName === 'DETAILS' ? el.querySelector('summary').textContent : el.textContent)"),
        ['Accueil', 'Affichage', 'Aide', 'Centre d’aide', 'Agenda près de chez vous', 'Plus']);
      await residence.click('.gl-display-settings > summary');
      await residence.select('.gl-display-settings select', 'large');
      assert.equal(await residence.evaluate('document.documentElement.dataset.glTextSize'), 'large');
      await residence.select('.gl-display-settings select', 'standard');
      await residence.click('.gl-display-settings > summary');
      await residence.click('.gl-quick-help > summary');
      assert.equal(await residence.evaluate("!!document.querySelector('.gl-quick-help a[href=\"/centre-aide.html#help-messages\"]')"), true);
      await residence.click('.gl-quick-help > summary');
      await residence.click('.gl-more-links > summary');
      for (const href of ['/app-mobile.html', '/reset-password.html', '/app-generation-liaison.apk', '/cgu.html#mentions-legales', '/cgv.html', '/aide-installation-android.html', 'mailto:mail@generation-liaison.fr', '/cgu.html']) {
        assert.equal(await residence.evaluate(`!!document.querySelector('.gl-more-links a[href="${href}"]')`), true, href);
      }
      assert.equal(await residence.evaluate("!!document.querySelector('.gl-links-bar > .gl-language-switch')"), true);
      await residence.evaluate("document.querySelector('.gl-more-links > summary').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
      assert.equal(await residence.evaluate("!document.querySelector('.gl-more-links').open && document.activeElement.matches('.gl-more-links > summary')"), true);
      await residence.close();
    }
    const page = await browser.page(`http://127.0.0.1:${server.address().port}/`, "document.readyState === 'complete' && !!document.querySelector('.gl-quick-help')");
    await page.viewport(320, 700);
    assert.deepEqual(await page.evaluate(`(() => {
      const audio = document.querySelector('.homepage-music audio');
      return { controls: audio.controls, autoplay: audio.autoplay, loop: audio.loop,
        label: document.getElementById(audio.getAttribute('aria-labelledby')).textContent.trim() };
    })()`), { controls: true, autoplay: true, loop: true, label: 'Musique d’accueil' });
    assert.equal(await page.evaluate("document.querySelector('main').lastElementChild.matches('.homepage-music')"), true);
    assert.equal(await page.evaluate("document.querySelector('main').lastElementChild.previousElementSibling.matches('.audience-footer-help')"), true);
    assert.equal(await page.evaluate("document.querySelector('.audience-header .audience-footer-help')"), null);
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.audience-footer-help a')].map(link => link.getAttribute('href'))"),
      ['/centre-aide.html', '/reset-password.html', '#homepage-music', '/discover-en.html']);
    assert.equal(await page.evaluate("document.querySelector('.homepage-music').getBoundingClientRect().height > 0"), true);
    await page.evaluate("document.documentElement.style.scrollBehavior = 'auto'");
    assert.equal(await page.evaluate("document.querySelector('.audience-header-actions a[href=\"/evenements/\"]').textContent.trim()"), 'Découvrir l’agenda près de chez vous');
    assert.equal(await page.evaluate("[...document.querySelectorAll('.audience-footer-help a')].every(link => link.getBoundingClientRect().height >= 44)"), true);
    assert.equal(await page.evaluate("(() => { const link = document.querySelector('.audience-footer-help a'); link.focus(); return document.activeElement === link && getComputedStyle(link).outlineStyle !== 'none'; })()"), true);
    await page.click('.audience-footer-help a[href="#homepage-music"]');
    assert.equal(await page.evaluate("location.hash === '#homepage-music' && document.activeElement.id === 'homepage-music'"), true);
    await page.click('.homepage-music a[href="#main-content"]');
    assert.equal(await page.evaluate("location.hash === '#main-content' && document.activeElement.id === 'main-content'"), true);
    await page.evaluate(`(() => {
      const button = document.createElement('button');
      button.id = 'music-test-toggle';
      button.textContent = 'Test audio';
      button.onclick = () => {
        const audio = document.querySelector('.homepage-music audio');
        if (audio.paused) audio.play(); else audio.pause();
      };
      document.body.appendChild(button);
      document.querySelector('.homepage-music audio').pause();
    })()`);
    await page.click('#music-test-toggle');
    await page.wait("!document.querySelector('.homepage-music audio').paused");
    await page.wait("Number.isFinite(document.querySelector('.homepage-music audio').duration)");
    await page.evaluate("(() => { const audio = document.querySelector('.homepage-music audio'); audio.currentTime = audio.duration - 0.2; })()");
    await page.wait("(() => { const audio = document.querySelector('.homepage-music audio'); return !audio.paused && audio.currentTime < 2; })()");
    await page.click('#music-test-toggle');
    await page.wait("document.querySelector('.homepage-music audio').paused");
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(await page.evaluate("document.querySelector('.homepage-music audio').paused"), true);
    await page.evaluate("document.getElementById('music-test-toggle').remove()");
    await page.click('.gl-display-settings > summary');
    await page.select('.gl-display-settings select', 'extra');
    for (const width of [320, 375, 1013]) {
      await page.viewport(width, 700);
      assert.equal(await page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
    }
    await page.viewport(320, 700);
    await page.select('.gl-display-settings select', 'standard');
    await page.click('.gl-display-settings > summary');
    assert.deepEqual(await page.evaluate("[...document.querySelector('.gl-links-row').children].map(el => el.tagName === 'DETAILS' ? el.querySelector('summary').textContent : el.textContent)"),
      ['Accueil', 'Affichage', 'Aide', 'Centre d’aide', 'Plus']);
    assert.equal(await page.evaluate("document.querySelector('.gl-links-row > a[href=\"/evenements/\"]')"), null);
    assert.equal(await page.evaluate("document.querySelector('.gl-more-links').open"), false);
    await page.click('.gl-more-links > summary');
    assert.equal(await page.evaluate("document.querySelector('.gl-more-options a[href=\"/app-mobile.html\"]').getBoundingClientRect().height > 0"), true);
    assert.equal(await page.evaluate("!!document.querySelector('.gl-links-bar > .gl-language-switch')"), true);
    await page.evaluate("document.querySelector('.gl-more-links > summary').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
    assert.equal(await page.evaluate("!document.querySelector('.gl-more-links').open && document.activeElement.matches('.gl-more-links > summary')"), true);
    await page.click('.home-guidance > summary');
    assert.equal(await page.evaluate("document.querySelectorAll('.home-guidance li a').length"), 5);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.home-guidance li a')].every(a => document.querySelector(a.getAttribute('href')))"), true);
    await page.click('.lia-demo > summary');
    await page.click('.lia-demo details > summary');
    assert.match(await page.text('.lia-demo'), /exemples fictifs déjà rédigés/);
    assert.match(await page.text('[aria-labelledby="questions-title"] .info-card:nth-child(3)'), /L’application ne vérifie ni son assurance ni la qualité de ses prestations/);
    assert.equal(await page.evaluate("document.querySelector('.lia-demo details').open"), true);
    assert.equal(await page.evaluate("document.querySelectorAll('.lia-demo input, .lia-demo textarea, .lia-demo form').length"), 0);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('#homepage-music-label'), 'Welcome music');
    assert.equal(await page.evaluate("document.querySelector('.audience-footer-help').getAttribute('aria-label')"), 'Shortcuts');
    assert.equal(await page.text('.audience-footer-help a[href="#homepage-music"]'), 'Music: play and pause');
    assert.equal(await page.text('.homepage-music a[href="#main-content"]'), 'Back to the top of the page');
    assert.match(await page.text('.install-guide'), /Edit Actions.*Add to Home Screen/);
    assert.equal(await page.text('.gl-more-links > summary'), 'More');
    assert.equal(await page.evaluate("document.querySelector('.gl-links-row > a[href=\"/evenements/\"]')"), null);
    assert.equal(await page.text('.audience-header-actions a[href="/evenements/"]'), 'Discover events near you');
    assert.equal(await page.text('.home-guidance > summary'), 'Need help choosing your space?');
    assert.equal(await page.text('.lia-demo > summary'), 'Explore examples of Lia’s answers');
    assert.match(await page.text('[aria-labelledby="questions-title"] .info-card:nth-child(3)'), /The app does not verify their insurance or the quality of their services/);
    assert.match(await page.text('.lia-demo'), /fictional, prewritten examples/);
    assert.equal(await page.text('.audience-footer-help a[href="/reset-password.html"]'), 'Forgot your password?');
    await page.click('.audience-footer-help a[href="/reset-password.html"]');
    await page.wait("location.pathname === '/reset-password.html' && !!document.getElementById('request-form')");
    assert.equal(await page.evaluate("!document.getElementById('request-form').hidden && document.getElementById('reset-form').hidden"), true);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
