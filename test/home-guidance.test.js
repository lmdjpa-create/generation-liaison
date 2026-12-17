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
    '/help-bubbles.js': ['help-bubbles.js', 'text/javascript']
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
    await page.click('.home-guidance > summary');
    assert.equal(await page.evaluate("document.querySelectorAll('.home-guidance li a').length"), 5);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.home-guidance li a')].every(a => document.querySelector(a.getAttribute('href')))"), true);
    await page.click('.lia-demo > summary');
    await page.wait("document.querySelector('.lia-demo').open");
    await page.evaluate("document.querySelector('.lia-demo details > summary').focus()");
    await page.pressKey('Enter', 13);
    assert.match(await page.text('.lia-demo'), /exemples fictifs déjà rédigés/);
    assert.equal(await page.evaluate("document.querySelector('.lia-demo details').open"), true);
    assert.equal(await page.evaluate("document.querySelector('.lia-demo details p').getClientRects().length > 0"), true);
    assert.equal(await page.evaluate("document.querySelectorAll('.lia-demo input, .lia-demo textarea, .lia-demo form').length"), 0);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('.home-guidance > summary'), 'Need help choosing your space?');
    assert.equal(await page.text('.lia-demo > summary'), 'Explore examples of Lia’s answers');
    assert.match(await page.text('.lia-demo'), /fictional, prewritten examples/);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
