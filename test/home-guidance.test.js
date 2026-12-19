const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('homepage guidance and fictional Lia examples work without personal input', { skip: !browserPath }, async () => {
  const root = path.join(__dirname, '..');
  const files = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/language.js': ['language.js', 'text/javascript'],
    '/accessibility-controls.js': ['accessibility-controls.js', 'text/javascript'],
    '/accessibility.css': ['accessibility.css', 'text/css'],
    '/help-bubbles.js': ['help-bubbles.js', 'text/javascript'],
    '/reset-password.html': ['reset-password.html', 'text/html; charset=utf-8']
  };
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
    const page = await browser.page(`http://127.0.0.1:${server.address().port}/`, "document.readyState === 'complete' && !!document.querySelector('.gl-quick-help')");
    await page.viewport(320, 700);
    await page.evaluate("document.documentElement.style.scrollBehavior = 'auto'");
    assert.equal(await page.evaluate("document.querySelector('.audience-header-actions a[href=\"/evenements/\"]').textContent.trim()"), 'Découvrir l’agenda près de chez vous');
    assert.equal(await page.evaluate("[...document.querySelectorAll('.audience-header-help a')].every(link => link.getBoundingClientRect().height >= 44)"), true);
    assert.equal(await page.evaluate("(() => { const link = document.querySelector('.audience-header-help a'); link.focus(); return document.activeElement === link && getComputedStyle(link).outlineStyle !== 'none'; })()"), true);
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
      ['Accueil', 'Affichage', 'Aide', 'Centre d’aide', 'Agenda près de chez vous', 'Plus']);
    assert.equal(await page.evaluate("document.querySelector('.gl-links-row > a[href=\"/evenements/\"]').getBoundingClientRect().height >= 44"), true);
    assert.equal(await page.evaluate("document.querySelector('.gl-more-links').open"), false);
    await page.click('.gl-more-links > summary');
    assert.equal(await page.evaluate("document.querySelector('.gl-more-options a[href=\"/app-mobile.html\"]').getBoundingClientRect().height > 0"), true);
    assert.equal(await page.evaluate("!!document.querySelector('.gl-more-options .gl-language-switch')"), true);
    await page.evaluate("document.querySelector('.gl-more-links > summary').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
    assert.equal(await page.evaluate("!document.querySelector('.gl-more-links').open && document.activeElement.matches('.gl-more-links > summary')"), true);
    await page.click('.home-guidance > summary');
    assert.equal(await page.evaluate("document.querySelectorAll('.home-guidance li a').length"), 5);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.home-guidance li a')].every(a => document.querySelector(a.getAttribute('href')))"), true);
    await page.click('.lia-demo > summary');
    await page.wait("document.querySelector('.lia-demo').open");
    await page.evaluate("document.querySelector('.lia-demo details > summary').focus()");
    await page.pressKey('Enter', 13);
    assert.match(await page.text('.lia-demo'), /exemples fictifs déjà rédigés/);
    assert.match(await page.text('[aria-labelledby="questions-title"] .info-card:nth-child(3)'), /L’application ne vérifie ni son assurance ni la qualité de ses prestations/);
    assert.equal(await page.evaluate("document.querySelector('.lia-demo details').open"), true);
    assert.equal(await page.evaluate("document.querySelector('.lia-demo details p').getClientRects().length > 0"), true);
    assert.equal(await page.evaluate("document.querySelectorAll('.lia-demo input, .lia-demo textarea, .lia-demo form').length"), 0);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('.gl-more-links > summary'), 'More');
    assert.equal(await page.text('.gl-links-row > a[href="/evenements/"]'), 'Events near you');
    assert.equal(await page.text('.audience-header-actions a[href="/evenements/"]'), 'Discover events near you');
    assert.equal(await page.text('.home-guidance > summary'), 'Need help choosing your space?');
    assert.equal(await page.text('.lia-demo > summary'), 'Explore examples of Lia’s answers');
    assert.match(await page.text('[aria-labelledby="questions-title"] .info-card:nth-child(3)'), /The app does not verify their insurance or the quality of their services/);
    assert.match(await page.text('.lia-demo'), /fictional, prewritten examples/);
    assert.equal(await page.text('.audience-header a[href="/reset-password.html"]'), 'Forgot your password?');
    await page.click('.audience-header a[href="/reset-password.html"]');
    await page.wait("location.pathname === '/reset-password.html' && !!document.getElementById('request-form')");
    assert.equal(await page.evaluate("!document.getElementById('request-form').hidden && document.getElementById('reset-form').hidden"), true);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
