const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('help search, language, printable guide and no-script fallback', { skip: !browserPath }, async () => {
  const root = path.join(__dirname, '..');
  const allowed = new Set(['centre-aide.html', 'centre-aide.js', 'language.js', 'presentation.css', 'accessibility.css', 'accessibility-controls.js']);
  const server = http.createServer((req, res) => {
    const file = req.url === '/noscript' ? 'centre-aide.html' : req.url.slice(1);
    if (!allowed.has(file)) {
      res.writeHead(404);
      res.end();
      return;
    }
    const content = fs.readFileSync(path.join(root, file), 'utf8');
    res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.css') ? 'text/css' : 'text/javascript' });
    res.end(req.url === '/noscript' ? content.replace(/<script[^>]*><\/script>/g, '') : content);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const origin = `http://127.0.0.1:${server.address().port}`;
    const page = await browser.page(`${origin}/centre-aide.html`, "document.readyState === 'complete' && !document.querySelector('.help-search').hidden");
    await page.viewport(320, 700);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await page.fill('#help-query', 'REINITIALISATION');
    assert.equal(await page.evaluate("!document.querySelector('.help-topics details:nth-of-type(2)').hidden"), true);
    await page.fill('#help-query', 'introuvablexyz');
    assert.match(await page.text('.help-search [role=status]'), /Aucun résultat/);
    assert.equal(await page.evaluate("document.querySelectorAll('.help-topics details:not([hidden])').length"), 0);
    await page.fill('#help-query', '');
    assert.equal(await page.evaluate("document.querySelectorAll('.help-topics details:not([hidden])').length"), 9);
    await page.fill('#help-query', 'microphone');
    assert.equal(await page.evaluate("!document.getElementById('help-permissions').hidden"), true);
    assert.match(await page.text('#help-permissions'), /carnet personnel privé pendant 30 jours/);
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('h1'), 'Help centre');
    await page.fill('#help-query', 'password');
    assert.equal(await page.evaluate("!document.querySelector('.help-topics details:nth-of-type(2)').hidden"), true);
    assert.match(await page.text('.help-search [role=status]'), /result/);
    await page.fill('#help-query', 'device permissions');
    assert.equal(await page.evaluate("!document.getElementById('help-permissions').hidden"), true);
    assert.match(await page.text('#help-permissions'), /private personal journal for 30 days/);
    assert.equal(await page.text('#guide-title'), 'Printable getting-started guide');
    assert.equal(await page.text('#profiles-title'), 'Help for your profile');
    assert.equal(await page.evaluate("document.querySelectorAll('.help-profiles a').length"), 4);
    await page.evaluate('window.print = () => { window.guidePrintRequested = true; }');
    await page.click('#print-guide');
    assert.equal(await page.evaluate('window.guidePrintRequested'), true);
    const noScript = await browser.page(`${origin}/noscript`, "document.readyState === 'complete'");
    assert.equal(await noScript.evaluate("document.querySelector('.help-search').hidden && document.querySelectorAll('.help-topics details:not([hidden])').length === 9 && !document.querySelector('.help-guide').hidden"), true);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
