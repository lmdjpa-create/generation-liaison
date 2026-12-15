const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('Lia sharing options are compact and access requests retain essential information', { skip: !browserPath }, async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const server = http.createServer((req, res) => {
    if (req.url === '/source') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(source);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html lang="fr"><body><main></main></body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}/`, "document.readyState === 'complete'");
    const access = await page.evaluate(`(async () => {
      const source = await (await fetch('/source')).text();
      const doc = new DOMParser().parseFromString(source, 'text/html');
      for (const prefix of ['senior-louis', 'personal-louis', 'staff-louis']) {
        const form = doc.getElementById(prefix + '-form').cloneNode(true);
        const generative = form.querySelector('#senior-louis-generative-controls');
        if (generative) generative.hidden = false;
        document.querySelector('main').append(form);
      }
      return {
        help: doc.getElementById('aidant-link-help').textContent,
        guardian: doc.getElementById('aidant-guardian-link-help').textContent,
        hasEmail: !!doc.querySelector('#aidant-link-form input[type=email][required]'),
        hasSubmit: !!doc.querySelector('#aidant-link-form button[type=submit]'),
        helpPanelClosed: !doc.getElementById('aidant-link-help-details').open,
        helpLinks: [...doc.querySelectorAll('#aidant-link-help-details a')].map(link => link.textContent)
      };
    })()`);
    assert.match(access.help, /accepter.*inscription/);
    assert.match(access.guardian, /vérifie.*autres proches/);
    assert.equal(access.hasEmail, true);
    assert.equal(access.hasSubmit, true);
    assert.equal(access.helpPanelClosed, true);
    assert.deepEqual(access.helpLinks, ['Demander l’accès à un profil', 'Retirer un accès']);
    for (const prefix of ['senior-louis', 'personal-louis', 'staff-louis']) {
      const options = `#${prefix}-sharing-options`;
      assert.equal(await page.evaluate(`document.querySelector('${options}').open`), false);
      assert.equal(await page.evaluate(`document.querySelector('${options} input').checkVisibility()`), false);
      assert.match(await page.text(options), /OpenAI/);
      assert.match(await page.text(`#${prefix}-form`), /Lia peut se tromper/);
      assert.match(await page.text(`#${prefix}-form`), /envoyée à OpenAI après confirmation/);
      assert.equal(await page.evaluate(`document.querySelector('#${prefix}-suggest-next-step').checked`), true);
      assert.equal(await page.evaluate(`document.querySelector('#${prefix}-send').closest('details')`), null);
      await page.click(`${options} > summary`);
      assert.equal(await page.evaluate(`document.querySelector('${options} input').checkVisibility()`), true);
      for (const suffix of ['include-previous', 'web-search', 'share-today']) {
        assert.equal(await page.evaluate(`document.querySelector('#${prefix}-${suffix}').checked`), false);
        assert.equal(await page.evaluate(`document.querySelector('${options}').contains(document.querySelector('#${prefix}-${suffix}'))`), true);
      }
      await page.click(`${options} > summary`);
      assert.equal(await page.evaluate(`document.querySelector('${options}').open`), false);
    }
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
