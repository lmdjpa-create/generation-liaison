const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const ready = "document.readyState === 'complete' && !document.getElementById('demo').hidden";

test('independent page demonstrations work locally without publishing content', {
  skip: !browserPath, timeout: 120000
}, async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const pageUrl = folder => pathToFileURL(path.join(__dirname, '..', folder, 'demonstration.html')).href;
  const social = await browser.page(pageUrl('reseau-independant'), ready);
  await social.fill('#message', '<img src=x onerror=alert(1)>');
  await social.click('#preview-form button[type=submit]');
  assert.equal(await social.evaluate("document.getElementById('preview-text').textContent"), '<img src=x onerror=alert(1)>');
  assert.equal(await social.evaluate("!!document.querySelector('#my-preview img')"), false);
  await social.click('.reaction');
  assert.equal(await social.evaluate("document.querySelector('.reaction').getAttribute('aria-pressed')"), 'true');
  await social.click('#remove-preview');
  assert.equal(await social.evaluate("document.getElementById('my-preview').hidden && !document.getElementById('message').value"), true);
  await social.viewport(320, 720);
  assert.equal(await social.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);

  const agenda = await browser.page(pageUrl('agenda-independant'), ready);
  await agenda.fill('#commune', 'VILLÉ-EXEMPLE');
  await agenda.select('#type', 'brocante');
  await agenda.click('#search-form button[type=submit]');
  assert.deepEqual(await agenda.evaluate("[...document.querySelectorAll('#results h3')].map(node => node.textContent)"), ['Brocante de quartier']);
  await agenda.fill('#commune', 'sans résultat');
  await agenda.click('#search-form button[type=submit]');
  assert.equal(await agenda.evaluate("document.querySelectorAll('#results article').length"), 0);
  await agenda.click('#search-form button[type=reset]');
  assert.equal(await agenda.evaluate("document.querySelectorAll('#results article').length"), 3);
  await agenda.viewport(320, 720);
  assert.equal(await agenda.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
});
