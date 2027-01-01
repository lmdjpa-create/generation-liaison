const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');

test('weekly forecast disclosures keep a dark blue outline in every display mode', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const accessibility = fs.readFileSync(path.join(__dirname, '..', 'accessibility.css'), 'utf8');
  const cards = ['senior', 'aidant'].map(role => {
    const match = source.match(new RegExp(`<section\\b[^>]*id="${role}-weather-card"[^>]*>[\\s\\S]*?<\\/section>`));
    assert.ok(match, role);
    return match[0];
  }).join('');
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${accessibility}</style>${styles}</head><body>${cards}</body></html>`)}`, "document.readyState === 'complete'");
    await page.evaluate("document.querySelectorAll('.weather-widget details').forEach(details => details.hidden = false)");
    for (const mode of ['', 'senior-mode', 'soft-workspace', 'guardian-mode', 'high-contrast', 'senior-mode high-contrast']) {
      await page.evaluate(`document.body.className = ${JSON.stringify(mode)}; document.documentElement.dataset.glHighContrast = ${JSON.stringify(String(mode.includes('high-contrast')))}`);
      for (const width of [320, 1024]) {
        await page.viewport(width, 800);
        for (const role of ['senior', 'aidant']) {
          const selector = `#${role}-weather-week > summary`;
          assert.equal(await page.evaluate(`(() => {
            const summary = document.querySelector(${JSON.stringify(selector)});
            const style = getComputedStyle(summary);
            return ['Top', 'Right', 'Bottom', 'Left'].every(side =>
              style['border' + side + 'Color'] === 'rgb(22, 59, 114)' &&
              style['border' + side + 'Width'] === '2px' &&
              style['border' + side + 'Style'] === 'solid') &&
              parseFloat(style.borderTopLeftRadius) >= 12 &&
              summary.getBoundingClientRect().height >= 44 &&
              summary.getBoundingClientRect().right <= innerWidth;
          })()`), true, `${role}: ${mode || 'default'}, ${width}px`);
          await page.click(selector);
          assert.equal(await page.evaluate(`document.getElementById('${role}-weather-week').open`), true);
          await page.click(selector);
          assert.equal(await page.evaluate(`document.getElementById('${role}-weather-week').open`), false);
        }
      }
    }
  } finally {
    await browser.close();
  }
});

test('staff workspace matches the outlined layout with a named blue heading and paired links', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const staff = source.slice(source.indexOf('<div id="screen-staff"'), source.indexOf('<div id="screen-aidant"'));
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body>${staff}</body></html>`)}`, "document.readyState === 'complete'");
    await page.evaluate("document.getElementById('screen-staff').classList.add('active'); document.getElementById('staff-header').hidden = false; document.getElementById('staff-name').textContent = 'Soignant Exemple'; document.querySelector('#staff-home-links .local-health-demo-link').hidden = false");
    for (const mode of ['', 'soft-workspace']) {
      await page.evaluate(`document.body.className = ${JSON.stringify(mode)}`);
      for (const width of [320, 1024]) {
        await page.viewport(width, 800);
        assert.equal(await page.evaluate(`(() => {
          const screen = document.getElementById('screen-staff');
          const links = Array.from(document.querySelectorAll('#staff-home-links > a'), link => link.getBoundingClientRect());
          const cards = Array.from(screen.querySelectorAll('.form-card, .header-mobile, button, a.public-agenda-link'));
          return screen.firstElementChild.id === 'staff-header' && Math.abs(links[0].top - links[1].top) < 1 &&
            links[1].left >= links[0].right && cards.every(card => {
              const style = getComputedStyle(card);
              return ['Top','Right','Bottom','Left'].every(side => style['border'+side+'Width'] === '2px');
            }) && Array.from(screen.querySelectorAll('.form-card > details > summary')).every(summary =>
              getComputedStyle(summary).borderTopWidth === '0px') && screen.scrollWidth <= screen.clientWidth;
        })()`), true);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('staff-header')).backgroundImage"), 'linear-gradient(120deg, rgb(243, 249, 255), rgb(220, 236, 249))');
        assert.equal(await page.evaluate(`(() => {
          const information = document.getElementById('staff-carnet-information');
          const refresh = document.getElementById('staff-refresh-residents');
          const style = getComputedStyle(information);
          return style.borderTopWidth === '2px' && parseFloat(style.borderTopLeftRadius) >= 12 &&
            refresh.getBoundingClientRect().top - information.getBoundingClientRect().bottom >= 14 &&
            refresh.nextElementSibling.getBoundingClientRect().top - refresh.getBoundingClientRect().bottom >= 14;
        })()`), true);
        assert.equal(await page.evaluate(`(() => {
          const logout = document.getElementById('staff-logout');
          const settings = document.getElementById('staff-display-settings');
          const style = getComputedStyle(settings);
          return style.borderTopWidth === '2px' && parseFloat(style.borderTopLeftRadius) >= 12 &&
            logout.getBoundingClientRect().top - logout.previousElementSibling.getBoundingClientRect().bottom >= 14 &&
            settings.getBoundingClientRect().top - logout.getBoundingClientRect().bottom >= 14;
        })()`), true);
      }
    }
  } finally {
    await browser.close();
  }
});

test('professional cards have one blue outline and buttons stay bordered in both display modes', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const cards = ['pro-daily-summary', 'pro-workspace-information', 'pro-home-visit-qr-section'].map(id => {
    const match = source.match(new RegExp(`<section\\b[^>]*id="${id}"[^>]*>[\\s\\S]*?<\\/section>`));
    assert.ok(match, id);
    return match[0];
  }).join('');
  const headerStart = source.indexOf('<div class="header-mobile" id="professional-header"');
  const header = source.slice(headerStart, source.indexOf('</div>', headerStart) + '</div>'.length).replace(' hidden>', '>');
  const shortcutsStart = source.indexOf('<div id="pro-shortcuts"');
  const shortcuts = source.slice(shortcutsStart, source.indexOf('</div>', shortcutsStart) + '</div>'.length);
  const linksStart = source.indexOf('<div id="pro-home-links"');
  const links = source.slice(linksStart, source.indexOf('</div>', linksStart) + '</div>'.length);
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body><main id="screen-pro" class="screen-container active">${header}${links}${shortcuts}${cards}</main></body></html>`)}`, "document.readyState === 'complete'");
    for (const mode of ['', 'soft-workspace']) {
      await page.evaluate(`document.body.className = ${JSON.stringify(mode)}`);
      for (const width of [320, 1024]) {
        await page.viewport(width, 800);
        const borders = await page.evaluate(`Array.from(document.querySelectorAll('#screen-pro .form-card, #professional-header, #screen-pro button, #screen-pro a.public-agenda-link'), card => {
          const style = getComputedStyle(card);
          return ['Top', 'Right', 'Bottom', 'Left'].map(side => [style['border' + side + 'Width'], style['border' + side + 'Style'], style['border' + side + 'Color']]);
        })`);
        for (const card of borders) for (const side of card) assert.deepEqual(side, ['2px', 'solid', 'rgb(40, 101, 142)']);
        assert.equal(await page.evaluate(`Array.from(document.querySelectorAll('#screen-pro .form-card > details > summary')).every(summary => {
          const style = getComputedStyle(summary);
          return ['Top', 'Right', 'Bottom', 'Left'].every(side => style['border' + side + 'Width'] === '0px');
        })`), true);
        assert.equal(await page.evaluate("document.getElementById('screen-pro').scrollWidth <= document.getElementById('screen-pro').clientWidth"), true);
      }
    }
  } finally {
    await browser.close();
  }
});

test('professional shopping triangle sits next to the cart and toggles the panel', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const start = source.indexOf('<details class="senior-disclosure" id="pro-shared-shopping-details">');
  const details = source.slice(start, source.indexOf('</details>', start) + '</details>'.length);
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head><body><main id="screen-pro" class="screen-container active">${details}</main></body></html>`)}`, "document.readyState === 'complete'");
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      assert.equal(await page.evaluate(`(() => {
        const summary = document.querySelector('#pro-shared-shopping-details > summary');
        const icon = summary.querySelector('.tile-icon');
        const style = getComputedStyle(summary);
        const triangle = getComputedStyle(summary, '::before');
        return style.display === 'flex' && style.listStyleType === 'none' &&
          triangle.borderLeftWidth === '8px' && icon.getBoundingClientRect().left > summary.getBoundingClientRect().left &&
          document.documentElement.scrollWidth <= innerWidth;
      })()`), true);
      await page.click('#pro-shared-shopping-details > summary');
      assert.equal(await page.evaluate("document.getElementById('pro-shared-shopping-details').open"), true);
      assert.notEqual(await page.evaluate("getComputedStyle(document.querySelector('#pro-shared-shopping-details > summary'), '::before').transform"), 'none');
      await page.click('#pro-shared-shopping-details > summary');
      assert.equal(await page.evaluate("document.getElementById('pro-shared-shopping-details').open"), false);
    }
  } finally {
    await browser.close();
  }
});

test('shared shopping headings use the same colors for each account and respect high contrast', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const accessibility = fs.readFileSync(path.join(__dirname, '..', 'accessibility.css'), 'utf8');
  const roles = [
    { screen: 'main-app-senior', id: 'senior-shopping-details', mode: 'senior-mode' },
    { screen: 'screen-aidant', id: 'aidant-shared-shopping-details', mode: 'soft-workspace' },
    { screen: 'screen-aidant', id: 'aidant-shared-shopping-details', mode: 'soft-workspace guardian-mode' },
    { screen: 'screen-pro', id: 'pro-shared-shopping-details', mode: 'soft-workspace' }
  ];
  const browser = await launchBrowser();
  try {
    for (const role of roles) {
      const start = source.indexOf(`<details class="senior-disclosure" id="${role.id}">`);
      assert.notEqual(start, -1);
      const summary = source.slice(start, source.indexOf('</summary>', start) + '</summary>'.length);
      const markup = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${accessibility}</style>${styles}</head><body class="${role.mode}"><main id="${role.screen}" class="screen-container active"><section class="form-card">${summary}</details></section></main></body></html>`;
      const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(markup)}`, "document.readyState === 'complete'");
      for (const width of [320, 1024]) {
        await page.viewport(width, 800);
        const colors = await page.evaluate(`(() => {
          const style = getComputedStyle(document.querySelector('#${role.id} > summary'));
          return [style.backgroundImage, style.color];
        })()`);
        assert.deepEqual(colors, ['linear-gradient(120deg, rgb(243, 251, 247), rgb(220, 239, 231))', 'rgb(24, 60, 52)']);
      }
      await page.evaluate("document.body.classList.add('high-contrast'); document.documentElement.dataset.glHighContrast = 'true'");
      assert.deepEqual(await page.evaluate(`(() => {
        const style = getComputedStyle(document.querySelector('#${role.id} > summary'));
        return [style.backgroundColor, style.backgroundImage, style.color];
      })()`), ['rgb(255, 255, 255)', 'none', 'rgb(0, 0, 0)']);
    }
  } finally {
    await browser.close();
  }
});

function setup() {
  const elements = new Map();
  const values = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', hidden: false, open: false, children: [],
      replaceChildren(...children) { this.children = children; this.value = children[0]?.value || ''; },
      append(child) { this.children.push(child); }
    });
    return elements.get(id);
  }
  const context = {
    connectedUser: { id: 'one', role: 'senior' },
    SERVER_URL: '',
    window: { generationLiaisonTranslate: value => value, generationLiaisonLocale: () => 'fr-FR',
      generationLiaisonFormatDate: (date, options) => new Intl.DateTimeFormat('fr-FR', options).format(date) },
    document: { getElementById: element, createElement: () => ({ textContent: '' }) },
    localStorage: {
      getItem: key => values.get(key) || null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key)
    },
    Option: function(text, value) { this.text = text; this.value = value; },
    authHeaders: includeSenior => { assert.equal(includeSenior, false); return {}; },
    readResponse: async response => {
      if (!response.ok) throw new Error(response.error);
      return response.data;
    }
  };
  const start = source.indexOf('    let meteoLoadId = 0;');
  const end = source.indexOf('    async function choisirCommune(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), context);
  return { context, element, values };
}

const commune = (code, name, latitude) => ({
  code, nom: name, codesPostaux: ['75000'], centre: { coordinates: [2.35, latitude] }
});
const data = {
  temperature: 16, code: 0,
  days: Array.from({ length: 7 }, (_, index) => ({
    date: `2026-03-0${index + 1}`, min: 4, max: 17, code: 3
  }))
};

test('senior weather, discovery and wellbeing cards have a complete border', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const section = id => {
    const match = source.match(new RegExp(`<section\\b[^>]*id="${id}"[^>]*>[\\s\\S]*?<\\/section>`));
    assert.ok(match, id);
    return match[0];
  };
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head>
      <body class="senior-mode"><main class="screen-container active">
      ${section('senior-weather-card')}${section('senior-discovery-card')}${section('wellbeing-checkin-panel')}
      ${section('senior-next-visit')}${section('aidant-weather-card')}</main></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}`, "document.readyState === 'complete'");
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      for (const expanded of [false, true]) {
        await page.evaluate(`document.getElementById('wellbeing-checkin-details').open = ${expanded}`);
        for (const sky of ['', 'cloud', 'rain', 'storm', 'snow', 'fog']) {
          await page.evaluate(`document.getElementById('senior-weather-card').dataset.sky = ${JSON.stringify(sky)}`);
          const result = await page.evaluate(`(() => {
            const ids = ['senior-weather-card', 'senior-discovery-card', 'wellbeing-checkin-panel'];
            const sides = ['Top', 'Right', 'Bottom', 'Left'];
            const reference = getComputedStyle(document.getElementById('senior-next-visit')).borderTopColor;
            return { reference, borders: ids.map(id => {
              const style = getComputedStyle(document.getElementById(id));
              return sides.map(side => [style['border' + side + 'Width'], style['border' + side + 'Style'], style['border' + side + 'Color']]);
            }) };
          })()`);
          for (const borders of result.borders) {
            for (const border of borders) assert.deepEqual(border, ['2px', 'solid', result.reference]);
          }
        }
      }
    }
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-weather-card')).borderTopWidth"), '0px');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('caregiver cards and controls have complete borders without changing the senior view', { skip: !browserPath }, async () => {
  const styles = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const heading = source.slice(source.indexOf('<div class="aidant-heading-row">'), source.indexOf('<div id="home-informations-aidant">'));
  const section = id => {
    const match = source.match(new RegExp(`<section\\b[^>]*id="${id}"[^>]*>[\\s\\S]*?<\\/section>`));
    assert.ok(match, id);
    return match[0];
  };
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styles}</head>
      <body class="soft-workspace"><main id="screen-aidant" class="screen-container active">
      ${heading}<a class="public-agenda-link" href="#">Agenda</a>
      ${section('aidant-shared-shopping-card')}${section('aidant-weather-card')}
      ${section('aidant-today-card')}${section('aidant-discovery-choice-card')}
      <button id="caregiver-button">Messages</button>
      </main>${section('senior-next-visit')}</body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}`, "document.readyState === 'complete'");
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      for (const sky of ['', 'cloud', 'rain', 'storm', 'snow', 'fog']) {
        await page.evaluate(`document.getElementById('aidant-weather-card').dataset.sky = ${JSON.stringify(sky)}`);
        const borders = await page.evaluate(`(() => {
          const selectors = ['.aidant-greeting', '#aidant-followed-person', '#aidant-shared-shopping-card', '#aidant-weather-card', '#aidant-today-card',
            '#aidant-discovery-choice-card', '#aidant-weather-card button', '#caregiver-button', '#screen-aidant .account-avatar',
            '#screen-aidant .public-agenda-link', '#aidant-shared-shopping-details > summary'];
          return selectors.map(selector => {
            const style = getComputedStyle(document.querySelector(selector));
            return ['Top', 'Right', 'Bottom', 'Left'].map(side =>
              [style['border' + side + 'Width'], style['border' + side + 'Style']]);
          });
        })()`);
        for (const border of borders) {
          for (const side of border) assert.deepEqual(side, ['2px', 'solid']);
        }
      }
      assert.equal(await page.evaluate("document.getElementById('screen-aidant').scrollWidth <= document.getElementById('screen-aidant').clientWidth"), true);
      assert.equal(await page.evaluate(`(() => {
        const greeting = document.querySelector('.aidant-greeting').getBoundingClientRect();
        const followed = document.getElementById('aidant-followed-person').getBoundingClientRect();
        return followed.left >= greeting.right && Math.abs(followed.top - greeting.top) < 1;
      })()`), true);
      assert.equal(await page.evaluate(`(() => {
        const summary = document.querySelector('#aidant-shared-shopping-details > summary');
        const icon = summary.querySelector('.tile-icon').getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(summary.lastChild);
        const label = range.getBoundingClientRect();
        return getComputedStyle(summary).display === 'flex' && icon.right < label.left &&
          icon.top < label.bottom && label.top < icon.bottom &&
          getComputedStyle(summary, '::before').borderLeftWidth === '8px';
      })()`), true);
    }
    await page.click('#aidant-shared-shopping-details .tile-icon');
    assert.equal(await page.evaluate("document.getElementById('aidant-shared-shopping-details').open"), true);
    await page.evaluate("document.querySelector('#aidant-shared-shopping-details > summary').focus()");
    assert.equal(await page.evaluate("document.activeElement === document.querySelector('#aidant-shared-shopping-details > summary')"), true);
    await page.click('#aidant-shared-shopping-details > summary');
    assert.equal(await page.evaluate("document.getElementById('aidant-shared-shopping-details').open"), false);
    await page.evaluate("document.body.classList.add('guardian-mode')");
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-followed-person')).display"), 'none');
    await page.pressKey('Tab', 9);
    await page.evaluate("document.getElementById('caregiver-button').focus()");
    assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('caregiver-button')).outlineStyle"), 'none');
    assert.equal(await page.evaluate("getComputedStyle(document.getElementById('senior-next-visit')).borderTopWidth"), '2px');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('home screens show weather before the daily information', () => {
  const seniorInfo = source.slice(source.indexOf('id="home-informations-senior"'), source.indexOf('id="senior-home-links"'));
  const aidantInfo = source.slice(source.indexOf('id="home-informations-aidant"'), source.indexOf('id="aidant-home-links"'));
  assert.match(seniorInfo, /id="senior-weather-title"/);
  assert.match(seniorInfo, /id="senior-next-visit"/);
  assert.match(seniorInfo, /<section class="form-card" id="senior-today-card">[\s\S]*<h2>Mes informations du jour<\/h2>[\s\S]*id="senior-today-inbox"[\s\S]*<\/section>\s*<section class="form-card" id="senior-next-visit" aria-labelledby="senior-next-visit-title">\s*<h2 id="senior-next-visit-title">Prochaine visite<\/h2>\s*<p[^>]*id="senior-next-visit-text"/);
  assert.match(aidantInfo, /id="aidant-weather-title"/);
  assert.match(aidantInfo, /id="aidant-daily-summary"/);
  assert.ok(seniorInfo.indexOf('id="senior-weather-title"') < seniorInfo.indexOf('id="senior-next-visit"'));
  assert.ok(aidantInfo.indexOf('id="aidant-weather-title"') < aidantInfo.indexOf('id="aidant-daily-summary"'));
  assert.ok(aidantInfo.indexOf('id="aidant-weather-card"') < aidantInfo.indexOf('id="aidant-shared-shopping-card"'));
  assert.match(source, /id="settings-weather"[\s\S]*id="weather-enabled"[^>]*type="checkbox"[^>]*checked/);
  const warning = 'Les prévisions peuvent être inexactes ou indisponibles. Consultez les alertes officielles pour votre sécurité.';
  const settings = source.slice(source.indexOf('id="settings-weather"'), source.indexOf('id="settings-senior-voice"'));
  assert.equal(settings.split(warning).length - 1, 2);
  assert.ok(!seniorInfo.includes('Réglages de la météo'));
  assert.ok(!aidantInfo.includes('Réglages de la météo'));
});

test('multiple communes require a choice and show seven days', async () => {
  const { context, element, values } = setup();
  context.rechercherCommunes = async () => [commune('1', 'Paris', 48.86), commune('2', 'Parisy', 49)];
  let requests = 0;
  context.fetch = async (url, options) => {
    if (url === '/api/weather/location') return { ok: true, data: { location: JSON.parse(options.body).location } };
    requests++;
    assert.equal(url, '/api/weather');
    assert.equal(JSON.parse(options.body).latitude, 49);
    return { ok: true, data };
  };
  await context.chargerMeteo('senior');
  assert.equal(requests, 0);
  element('senior-weather-search').value = 'Paris';
  await context.rechercherMeteo('senior');
  assert.equal(element('senior-weather-choice').hidden, false);
  await context.confirmerCommuneMeteo('senior');
  assert.match(element('senior-weather-search-status').textContent, /Choisissez/);
  assert.equal(requests, 0);
  element('senior-weather-choice').value = '2';
  await context.confirmerCommuneMeteo('senior');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(element('senior-weather-status').textContent, /Parisy.*16 °C.*dégagé/);
  assert.equal(element('senior-weather-days').children.length, 7);
  assert.equal(element('senior-weather-week').hidden, false);
  assert.equal(context.connectedUser.weatherCommune.name, 'Parisy');
  assert.equal(values.has('generation-liaison-weather-one'), false);
});

test('the account municipality is the default until an override or opt-out is chosen', async () => {
  const { context, element, values } = setup();
  context.connectedUser.accountCommune = { name: 'Lyon', code: '69123', latitude: 45.76, longitude: 4.84 };
  const calls = [];
  context.fetch = async (url, options) => {
    if (url === '/api/weather/location') return { ok: true, data: { location: JSON.parse(options.body).location } };
    calls.push(JSON.parse(options.body));
    return { ok: true, data };
  };
  await context.chargerMeteo('senior');
  assert.match(element('senior-weather-status').textContent, /Lyon/);
  assert.equal(calls[0].latitude, 45.76);
  values.set('generation-liaison-weather-one', JSON.stringify({ name: 'Paris', latitude: 48.86, longitude: 2.35 }));
  await context.chargerMeteo('senior');
  assert.match(element('senior-weather-status').textContent, /Paris/);
  context.reglerMeteo(false);
  await context.chargerMeteo('senior');
  assert.equal(calls.length, 2);
  assert.equal(element('senior-weather-card').hidden, true);
  assert.equal(values.get('generation-liaison-weather-enabled-one'), 'false');
  context.reglerMeteo(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 3);
  assert.match(element('senior-weather-status').textContent, /Paris/);
  await context.utiliserCommuneCompteMeteo('senior');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 4);
  assert.match(element('senior-weather-status').textContent, /Lyon/);
});

test('late weather or commune results never appear after account or input changes', async () => {
  const { context, element, values } = setup();
  context.connectedUser.weatherCommuneConfigured = true;
  context.connectedUser.weatherCommune = { name: 'Paris', latitude: 48.86, longitude: 2.35 };
  let finishWeather;
  context.fetch = () => new Promise(resolve => { finishWeather = resolve; });
  const pending = context.chargerMeteo('senior');
  context.connectedUser = { id: 'two', role: 'aidant' };
  context.reinitialiserMeteo();
  finishWeather({ ok: true, data });
  await pending;
  assert.match(element('senior-weather-status').textContent, /Choisissez/);
  assert.equal(element('senior-weather-week').hidden, true);
  await context.chargerMeteo('aidant');
  assert.match(element('aidant-weather-status').textContent, /Choisissez/);

  let finishSearch;
  context.rechercherCommunes = () => new Promise(resolve => { finishSearch = resolve; });
  element('aidant-weather-search').value = 'Paris';
  const search = context.rechercherMeteo('aidant');
  element('aidant-weather-search').value = 'Lyon';
  context.annulerRechercheMeteo('aidant');
  finishSearch([commune('1', 'Paris', 48)]);
  await search;
  assert.equal(element('aidant-weather-choice').hidden, true);
  assert.equal(values.has('generation-liaison-weather-two'), false);
});

test('a late forecast cannot overwrite a newly selected municipality', async () => {
  const { context, element, values } = setup();
  context.connectedUser.weatherCommuneConfigured = true;
  context.connectedUser.weatherCommune = { name: 'Paris', latitude: 48, longitude: 2 };
  const pending = [];
  context.fetch = () => new Promise(resolve => pending.push(resolve));
  const older = context.chargerMeteo('senior');
  context.connectedUser.weatherCommune = { name: 'Lyon', latitude: 45, longitude: 4 };
  const newer = context.chargerMeteo('senior');
  pending[1]({ ok: true, data });
  await newer;
  pending[0]({ ok: true, data: { ...data, temperature: 2 } });
  await older;
  assert.match(element('senior-weather-status').textContent, /Lyon.*16 °C/);
  assert.doesNotMatch(element('senior-weather-status').textContent, /Paris/);
});

test('disabling weather ignores an in-flight forecast and persists for that account', async () => {
  const { context, element, values } = setup();
  context.connectedUser.accountCommune = { name: 'Lyon', code: '69123', latitude: 45.76, longitude: 4.84 };
  let finish;
  context.fetch = () => new Promise(resolve => { finish = resolve; });
  const pending = context.chargerMeteo('senior');
  context.reglerMeteo(false);
  finish({ ok: true, data });
  await pending;
  assert.equal(element('senior-weather-card').hidden, true);
  assert.equal(element('senior-weather-week').hidden, true);
  assert.equal(values.get('generation-liaison-weather-enabled-one'), 'false');
  await context.chargerMeteo('senior');
  assert.equal(element('weather-enabled').checked, false);
});

test('configuration and commune-search errors are visible', async () => {
  const { context, element, values } = setup();
  context.connectedUser.weatherCommuneConfigured = true;
  context.connectedUser.weatherCommune = { name: 'Paris', latitude: 48, longitude: 2 };
  context.fetch = async () => ({ ok: false, error: 'La météo n’est pas encore configurée.' });
  await context.chargerMeteo('senior');
  assert.match(element('senior-weather-status').textContent, /pas encore configurée/);
  context.rechercherCommunes = async () => { throw new Error('Aucune commune trouvée.'); };
  await context.rechercherMeteo('senior');
  assert.match(element('senior-weather-search-status').textContent, /Aucune commune/);
});

test('automatic refresh waits thirty minutes, respects visibility and opt-out, and resumes on return', async () => {
  const { context, element, values } = setup();
  let now = 100000000;
  context.Date = class extends Date { static now() { return now; } };
  context.connectedUser.accountCommune = { name: 'Lyon', latitude: 45.76, longitude: 4.84 };
  let calls = 0;
  context.fetch = async () => { calls++; return { ok: true, data }; };
  await context.chargerMeteo('senior');
  now += 29 * 60 * 1000;
  context.actualiserMeteoSiNecessaire();
  assert.equal(calls, 1);
  now += 60 * 1000;
  context.document.hidden = true;
  context.actualiserMeteoSiNecessaire();
  assert.equal(calls, 1);
  context.document.hidden = false;
  context.actualiserMeteoSiNecessaire();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  context.reglerMeteo(false);
  now += 31 * 60 * 1000;
  context.actualiserMeteoSiNecessaire();
  assert.equal(calls, 2);
  assert.equal(element('senior-weather-card').hidden, true);
  assert.equal(values.get('generation-liaison-weather-enabled-one'), 'false');
});

test('a saved account preference overrides and removes an old device choice', async () => {
  const { context, element, values } = setup();
  values.set('generation-liaison-weather-one', JSON.stringify({ name: 'Paris', latitude: 48, longitude: 2 }));
  context.connectedUser.weatherCommuneConfigured = true;
  context.connectedUser.weatherCommune = { name: 'Lyon', latitude: 45, longitude: 4 };
  context.fetch = async (url, options) => {
    assert.equal(url, '/api/weather');
    assert.equal(JSON.parse(options.body).latitude, 45);
    return { ok: true, data };
  };
  await context.chargerMeteo('senior');
  assert.match(element('senior-weather-status').textContent, /Lyon/);
  assert.equal(values.has('generation-liaison-weather-one'), false);
});

test('failed save keeps the previous location and displays an error', async () => {
  const { context, element } = setup();
  context.connectedUser.accountCommune = { name: 'Lyon', latitude: 45, longitude: 4 };
  context.rechercherCommunes = async () => [commune('1', 'Paris', 48)];
  context.fetch = async () => ({ ok: false, error: 'Impossible d’enregistrer la commune météo.' });
  element('senior-weather-search').value = 'Paris';
  await context.rechercherMeteo('senior');
  assert.match(element('senior-weather-search-status').textContent, /Impossible d’enregistrer/);
  assert.equal(context.connectedUser.weatherCommuneConfigured, undefined);
});

test('migration errors are visible and never discard the old choice', async () => {
  const { context, element, values } = setup();
  const key = 'generation-liaison-weather-one';
  values.set(key, JSON.stringify({ name: 'Paris', latitude: 48, longitude: 2 }));
  context.fetch = async () => ({ ok: false, error: 'Votre session a expiré. Reconnectez-vous.' });
  await context.chargerMeteo('senior');
  assert.match(element('senior-weather-status').textContent, /session a expiré/);
  assert.ok(values.has(key));
  assert.equal(context.connectedUser.weatherCommuneConfigured, undefined);
});

test('a late legacy migration cannot replace a newly saved location', async () => {
  const { context, element, values } = setup();
  values.set('generation-liaison-weather-one', JSON.stringify({ name: 'Paris', latitude: 48, longitude: 2 }));
  context.rechercherCommunes = async () => [commune('1', 'Lyon', 45)];
  let finishMigration;
  context.fetch = async (url, options) => {
    if (url === '/api/weather/location') {
      const request = JSON.parse(options.body);
      if (request.migrate) return new Promise(resolve => { finishMigration = resolve; });
      return { ok: true, data: { location: request.location } };
    }
    return { ok: true, data };
  };
  const migration = context.chargerMeteo('senior');
  element('senior-weather-search').value = 'Lyon';
  await context.rechercherMeteo('senior');
  finishMigration({ ok: true, data: { location: { name: 'Paris', latitude: 48, longitude: 2 } } });
  await migration;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.connectedUser.weatherCommune.name, 'Lyon');
  assert.match(element('senior-weather-status').textContent, /Lyon/);
});

test('disabling weather while a location is being saved preserves the opt-out', async () => {
  const { context, element } = setup();
  context.rechercherCommunes = async () => [commune('1', 'Lyon', 45)];
  let finishSave;
  context.fetch = () => new Promise(resolve => { finishSave = resolve; });
  element('senior-weather-search').value = 'Lyon';
  const save = context.rechercherMeteo('senior');
  await new Promise(resolve => setImmediate(resolve));
  context.reglerMeteo(false);
  finishSave({ ok: true, data: { location: { name: 'Lyon', latitude: 45, longitude: 2.35 } } });
  await save;
  assert.equal(context.connectedUser.weatherCommune.name, 'Lyon');
  assert.equal(element('senior-weather-card').hidden, true);
});
