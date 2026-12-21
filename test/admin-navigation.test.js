const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('administrator can open the public outings agenda without sharing the session', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('<section id="admin-view"');
  const end = source.indexOf('<button id="refresh-button"', start);
  assert.ok(start >= 0 && end > start);
  assert.match(source.slice(start, end), /<a class="button secondary public-agenda-link" href="https:\/\/lmdjpa-create\.github\.io\/generation-liaison\/\?application=https%3A%2F%2Fgeneration-liaison\.fr" target="_blank" rel="noopener noreferrer">Agenda des sorties<\/a>/);
});

test('administrator space checks do not contain the health-record mockup', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('<section class="panel" data-section="demo"');
  const end = source.indexOf('</section>', start) + '</section>'.length;
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(source.slice(start, end), /carnet de sant[ée]/i);
});

test('administrator navigation moves focus to the selected section heading', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    (function initAdminNav() {');
  const end = source.indexOf('    })();', start) + '    })();'.length;
  assert.ok(start >= 0 && end > start);

  const heading = () => ({
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    focus() { this.focused = true; }
  });
  const panels = ['overview', 'accounts', 'demo'].map(section => ({
    dataset: { section },
    hidden: false,
    heading: heading(),
    querySelector(selector) { return selector === 'h2' ? this.heading : null; }
  }));
  const items = ['overview', 'accounts', 'demo'].map(target => ({
    dataset: { target },
    classList: { toggle(name, active) { this[name] = active; } },
    setAttribute(name, value) { this[name] = value; }
  }));
  const nav = {
    querySelectorAll: () => items,
    addEventListener(name, handler) { this.handler = handler; }
  };
  const stats = { hidden: true };
  const context = {
    document: {
      getElementById: id => id === 'admin-nav' ? nav : stats,
      querySelectorAll: () => panels
    },
    adminCan: () => true,
    window: { scrollTo() {} }
  };

  vm.runInNewContext(source.slice(start, end), context);
  assert.equal(panels[0].heading.focused, undefined);
  nav.handler({ target: { closest: () => items[1] } });

  assert.equal(panels[0].hidden, true);
  assert.equal(panels[1].hidden, false);
  assert.equal(panels[1].heading.attributes.tabindex, '-1');
  assert.equal(panels[1].heading.focused, true);
  assert.equal(items[1]['aria-current'], 'page');
  nav.handler({ target: { closest: () => items[2] } });
  assert.equal(panels[1].hidden, true);
  assert.equal(panels[2].hidden, false);
  assert.equal(panels[2].heading.focused, true);
  assert.equal(items[2]['aria-current'], 'page');
  assert.match(source, /\.admin-content \.panel h2:focus\s*\{\s*outline: 3px solid #163b72/);
});

test('administrator navigation adapts to screen size and keeps sections accessible', {
  skip: !browserPath, timeout: 60000
}, async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const style = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const nav = source.slice(source.indexOf('<nav class="side-nav"'), source.indexOf('</nav>', source.indexOf('<nav class="side-nav"')) + '</nav>'.length);
  const start = source.indexOf('    (function initAdminNav() {');
  const end = source.indexOf('    })();', start) + '    })();'.length;
  assert.ok(style.includes('.side-nav') && nav.includes('data-target="accounts"') && start >= 0 && end > start);
  const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">${style}
    <main class="shell"><div class="admin-body">${nav}<div class="admin-content">
      <section id="stats" class="stats"></section>
      <section class="panel" data-section="overview"><h2>Vue d’ensemble</h2></section>
      <section class="panel" data-section="accounts"><h2>Comptes</h2></section>
      <section class="panel" data-section="demo"><h2>Vérifier les espaces</h2></section>
    </div></div></main>
    <script>const adminCan = () => true; let showAdminSection; ${source.slice(start, end)}</script>`;
  const browser = await launchBrowser();
  try {
    const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, "document.readyState === 'complete'");
    for (const width of [320, 768, 1200]) {
      await page.viewport(width, 800);
      const layout = await page.evaluate(`(() => {
        const nav = document.querySelector('.side-nav').getBoundingClientRect();
        const content = document.querySelector('.admin-content').getBoundingClientRect();
        return { nav: { left: nav.left, right: nav.right, bottom: nav.bottom },
          content: { left: content.left, top: content.top },
          overflow: document.documentElement.scrollWidth > innerWidth };
      })()`);
      assert.equal(layout.overflow, false, `no page overflow at ${width}px`);
      if (width > 900) assert.ok(layout.nav.right <= layout.content.left, 'navigation is beside the content');
      else assert.ok(layout.nav.bottom <= layout.content.top, 'navigation is above the content');
    }
    await page.click('[data-target="accounts"]');
    assert.equal(await page.evaluate(`document.querySelector('[data-section="accounts"]').hidden`), false);
    assert.equal(await page.evaluate(`document.querySelector('[data-section="overview"]').hidden`), true);
    assert.equal(await page.evaluate(`document.activeElement.textContent`), 'Comptes');
    assert.equal(await page.evaluate(`document.querySelector('[data-target="accounts"]').getAttribute('aria-current')`), 'page');
    await page.click('[data-target="demo"]');
    assert.equal(await page.evaluate(`document.querySelector('[data-section="demo"]').hidden`), false);
    assert.equal(await page.evaluate(`document.querySelector('[data-section="accounts"]').hidden`), true);
    assert.equal(await page.evaluate('document.activeElement.textContent'), 'Vérifier les espaces');
  } finally {
    await browser.close();
  }
});
