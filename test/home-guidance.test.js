const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const presentationPages = ['presentation-residences.html', 'presentation-intervenants.html', 'presentation-senior.html', 'presentation-proches.html'];

async function toggleDetails(page, selector) {
  const details = `document.querySelector(${JSON.stringify(selector)}).parentElement`;
  const wasOpen = await page.evaluate(`${details}.open`);
  await page.evaluate(`new Promise(resolve => {
    document.querySelector(${JSON.stringify(selector)}).scrollIntoView({behavior:'instant',block:'center'});
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`);
  await page.wait(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    const rect = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })()`);
  await page.click(selector);
  await page.wait(`${details}.open === ${!wasOpen}`);
}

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
    '/logo-generation-liaison.jpg': ['logo-generation-liaison.jpg', 'image/jpeg'],
    '/presentation.css': ['presentation.css', 'text/css'],
    '/help-bubbles.js': ['help-bubbles.js', 'text/javascript'],
    '/homepage-music.js': ['homepage-music.js', 'text/javascript'],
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
      await toggleDetails(residence, '.gl-display-settings > summary');
      await residence.select('.gl-display-settings select', 'large');
      assert.equal(await residence.evaluate('document.documentElement.dataset.glTextSize'), 'large');
      await residence.select('.gl-display-settings select', 'standard');
      await toggleDetails(residence, '.gl-display-settings > summary');
      await toggleDetails(residence, '.gl-quick-help > summary');
      assert.equal(await residence.evaluate("!!document.querySelector('.gl-quick-help a[href=\"/centre-aide.html#help-messages\"]')"), true);
      await toggleDetails(residence, '.gl-quick-help > summary');
      await toggleDetails(residence, '.gl-more-links > summary');
      for (const href of ['/app-mobile.html', '/reset-password.html', '/app-generation-liaison.apk', '/cgu.html#mentions-legales', '/cgv.html', '/aide-installation-android.html', 'mailto:mail@generation-liaison.fr', '/cgu.html']) {
        assert.equal(await residence.evaluate(`!!document.querySelector('.gl-more-links a[href="${href}"]')`), true, href);
      }
      assert.equal(await residence.evaluate("!!document.querySelector('.gl-links-bar > .gl-language-switch')"), true);
      await residence.evaluate("document.querySelector('.gl-more-links > summary').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
      assert.equal(await residence.evaluate("!document.querySelector('.gl-more-links').open && document.activeElement.matches('.gl-more-links > summary')"), true);
      await residence.close();
    }
    const page = await browser.page(`http://127.0.0.1:${server.address().port}/`, "document.readyState === 'complete' && !!document.querySelector('.gl-quick-help')");
    assert.equal(await page.evaluate("getComputedStyle(document.body, '::before').display"), 'none');
    await page.evaluate("document.getElementById('analytics-consent').hidden = false");
    for (const [width, maxHeight] of [[320, 240], [1013, 190]]) {
      await page.viewport(width, 700);
      assert.ok(await page.evaluate("document.querySelector('.audience-header .landing-brand').getBoundingClientRect().height") <= maxHeight, `brand height at ${width}px`);
      assert.equal(await page.evaluate(`(() => {
        const consent = document.getElementById('analytics-consent');
        const copy = consent.querySelector('p:not(#analytics-status)').getBoundingClientRect();
        const actions = consent.querySelector('.analytics-consent-actions').getBoundingClientRect();
        const buttons = [...consent.querySelectorAll('.analytics-consent-actions button')];
        return buttons.length === 2 && buttons.every(button => button.getBoundingClientRect().width > 0) &&
          consent.scrollWidth <= consent.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
          (${width} <= 640 ? actions.top >= copy.bottom : actions.left >= copy.right);
      })()`), true, `consent layout at ${width}px`);
    }
    await page.evaluate("document.getElementById('analytics-consent').hidden = true");
    await page.viewport(320, 700);
    assert.deepEqual(await page.evaluate(`(() => {
      const audio = document.getElementById('homepage-music-primary');
      const button = document.getElementById('homepage-music-toggle');
      return { controls: audio.controls, autoplay: audio.autoplay, loop: audio.loop,
        label: document.getElementById(audio.getAttribute('aria-labelledby')).textContent.trim(),
        button: button.textContent.trim(), pressed: button.getAttribute('aria-pressed') };
    })()`), { controls: false, autoplay: false, loop: false, label: 'Musique d’accueil',
      button: 'Écouter la musique', pressed: 'false' });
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
    await page.click('#homepage-music-toggle');
    await page.wait("document.getElementById('homepage-music-primary').paused === false");
    await page.wait("Number.isFinite(document.getElementById('homepage-music-primary').duration)");
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('#homepage-music-toggle'), 'Pause music');
    await page.wait("document.getElementById('homepage-music-status').textContent === 'Music is playing. There will be a one-second pause between plays.'");
    assert.equal(await page.text('#homepage-music-status'), 'Music is playing. There will be a one-second pause between plays.');
    await page.evaluate("window.generationLiaisonSetLanguage('fr')");
    assert.equal(await page.text('#homepage-music-toggle'), 'Mettre la musique en pause');
    assert.equal(await page.evaluate("document.getElementById('homepage-music-primary').src === document.getElementById('homepage-music-secondary').src"), true);
    assert.equal(await page.evaluate("document.getElementById('homepage-music-primary').loop === false && document.getElementById('homepage-music-secondary').loop === false"), true);
    await page.evaluate("document.getElementById('homepage-music-primary').dispatchEvent(new Event('ended'))");
    await page.evaluate("window.generationLiaisonSetLanguage('en')");
    assert.equal(await page.text('#homepage-music-status'), 'One-second pause before the music resumes.');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(await page.evaluate("document.getElementById('homepage-music-secondary').paused"), true);
    await page.wait("!document.getElementById('homepage-music-secondary').paused");
    await page.evaluate("document.getElementById('homepage-music-secondary').dispatchEvent(new Event('ended'))");
    await page.click('#homepage-music-toggle');
    await page.wait("document.getElementById('homepage-music-primary').paused && document.getElementById('homepage-music-secondary').paused");
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.equal(await page.evaluate("document.getElementById('homepage-music-primary').paused && document.getElementById('homepage-music-secondary').paused"), true);
    assert.equal(await page.text('#homepage-music-toggle'), 'Play music');
    assert.equal(await page.text('#homepage-music-status'), 'Music paused.');
    await page.evaluate(`(() => {
      const audio = document.getElementById('homepage-music-secondary');
      audio.originalPlay = audio.play;
      audio.play = () => Promise.reject(new Error('blocked for test'));
    })()`);
    await page.click('#homepage-music-toggle');
    await page.wait("document.getElementById('homepage-music-status').textContent.includes('browser blocked')");
    await page.evaluate("window.generationLiaisonSetLanguage('fr')");
    assert.match(await page.text('#homepage-music-status'), /lecture a été refusée/);
    await page.evaluate("document.getElementById('homepage-music-secondary').play = document.getElementById('homepage-music-secondary').originalPlay");
    await page.click('#homepage-music-toggle');
    await page.wait("!document.getElementById('homepage-music-secondary').paused");
    await page.evaluate("document.getElementById('homepage-music-secondary').dispatchEvent(new Event('error'))");
    assert.equal(await page.text('#homepage-music-status'), 'Lecture indisponible. Appuyez de nouveau sur Écouter.');
    assert.equal(await page.evaluate("document.getElementById('homepage-music-toggle').getAttribute('aria-pressed')"), 'false');
    assert.equal(await page.evaluate("document.getElementById('homepage-music-primary').paused && document.getElementById('homepage-music-secondary').paused"), true);
    await page.click('#homepage-music-toggle');
    await page.wait("!document.getElementById('homepage-music-secondary').paused");
    await page.evaluate(`(() => {
      const audio = document.getElementById('homepage-music-primary');
      audio.originalPlay = audio.play;
      audio.play = async () => {
        await new Promise(resolve => { window.finishDelayedMusicPlay = resolve; });
        return audio.originalPlay();
      };
      document.getElementById('homepage-music-secondary').dispatchEvent(new Event('ended'));
    })()`);
    await page.wait("typeof window.finishDelayedMusicPlay === 'function'");
    await page.evaluate(`(() => {
      const volume = document.getElementById('homepage-music-volume');
      volume.value = '60';
      volume.dispatchEvent(new Event('input'));
      window.finishDelayedMusicPlay();
    })()`);
    await page.wait("!document.getElementById('homepage-music-primary').paused");
    await page.wait("document.getElementById('homepage-music-status').textContent.startsWith('Musique en écoute')");
    assert.equal(await page.evaluate("document.getElementById('homepage-music-primary').volume"), 0.6);
    await page.click('#homepage-music-toggle');
    await page.evaluate("document.getElementById('homepage-music-primary').play = document.getElementById('homepage-music-primary').originalPlay");
    await toggleDetails(page, '.gl-display-settings > summary');
    await page.select('.gl-display-settings select', 'extra');
    for (const width of [320, 375, 1013]) {
      await page.viewport(width, 700);
      assert.equal(await page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
    }
    await page.viewport(320, 700);
    await page.select('.gl-display-settings select', 'standard');
    await toggleDetails(page, '.gl-display-settings > summary');
    assert.deepEqual(await page.evaluate("[...document.querySelector('.gl-links-row').children].map(el => el.tagName === 'DETAILS' ? el.querySelector('summary').textContent : el.textContent)"),
      ['Accueil', 'Affichage', 'Aide', 'Centre d’aide', 'Plus']);
    assert.equal(await page.evaluate("document.querySelector('.gl-links-row > a[href=\"/evenements/\"]')"), null);
    assert.equal(await page.evaluate("document.querySelector('.gl-more-links').open"), false);
    await toggleDetails(page, '.gl-more-links > summary');
    assert.equal(await page.evaluate("document.querySelector('.gl-more-options a[href=\"/app-mobile.html\"]').getBoundingClientRect().height > 0"), true);
    assert.equal(await page.evaluate("!!document.querySelector('.gl-links-bar > .gl-language-switch')"), true);
    await page.evaluate("document.querySelector('.gl-more-links > summary').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
    assert.equal(await page.evaluate("!document.querySelector('.gl-more-links').open && document.activeElement.matches('.gl-more-links > summary')"), true);
    await toggleDetails(page, '.home-guidance > summary');
    assert.equal(await page.evaluate("document.querySelectorAll('.home-guidance li a').length"), 5);
    assert.equal(await page.evaluate("[...document.querySelectorAll('.home-guidance li a')].every(a => document.querySelector(a.getAttribute('href')))"), true);
    await toggleDetails(page, '.lia-demo > summary');
    await toggleDetails(page, '.lia-demo details > summary');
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
