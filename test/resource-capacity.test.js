const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { databaseCapacity, readContainerMemory } = require('../resource-capacity');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

function sampleCapacity() {
  return {
    sampledAt: '2026-01-01T10:00:00.000Z',
    processMemory: { rssBytes: '1048576', heapUsedBytes: '524288', heapTotalBytes: '1048576' },
    containerMemory: { source: 'cgroup-v2', usedBytes: '1048576', limitBytes: '4194304', availableBytes: '3145728' },
    database: { usedBytes: '2097152', limitBytes: null, availableBytes: null },
    liaStorage: {
      usedBytes: '1048576',
      conversationsBytes: '262144',
      voiceJournalBytes: '262144',
      wellbeingBytes: '262144',
      profilesDocumentsBytes: '131072',
      otherTablesBytes: '131072'
    }
  };
}

function fakeReadFile(files) {
  return async filePath => {
    if (!files.has(filePath)) {
      const error = new Error('not found');
      error.code = 'ENOENT';
      throw error;
    }
    return files.get(filePath);
  };
}

test('container memory reports the cgroup v2 limit and remaining capacity', async () => {
  const memory = await readContainerMemory(fakeReadFile(new Map([
    ['/sys/fs/cgroup/memory.current', '134217728\n'],
    ['/sys/fs/cgroup/memory.max', '536870912\n']
  ])));

  assert.deepEqual(memory, {
    source: 'cgroup-v2',
    usedBytes: '134217728',
    limitBytes: '536870912',
    availableBytes: '402653184'
  });
});

test('unlimited or unavailable cgroup limits are not reported as remaining capacity', async () => {
  const unlimited = await readContainerMemory(fakeReadFile(new Map([
    ['/sys/fs/cgroup/memory.current', '134217728'],
    ['/sys/fs/cgroup/memory.max', 'max']
  ])));
  assert.deepEqual(unlimited, {
    source: 'cgroup-v2',
    usedBytes: '134217728',
    limitBytes: null,
    availableBytes: null
  });

  const unavailable = await readContainerMemory(fakeReadFile(new Map()));
  assert.deepEqual(unavailable, {
    source: null,
    usedBytes: null,
    limitBytes: null,
    availableBytes: null
  });
});

test('container memory falls back to cgroup v1', async () => {
  const memory = await readContainerMemory(fakeReadFile(new Map([
    ['/sys/fs/cgroup/memory/memory.usage_in_bytes', '1048576'],
    ['/sys/fs/cgroup/memory/memory.limit_in_bytes', '4194304']
  ])));

  assert.deepEqual(memory, {
    source: 'cgroup-v1',
    usedBytes: '1048576',
    limitBytes: '4194304',
    availableBytes: '3145728'
  });
});

test('database capacity uses only a valid configured quota and never returns negative free space', () => {
  assert.deepEqual(databaseCapacity('750'), {
    usedBytes: '750',
    limitBytes: null,
    availableBytes: null
  });
  assert.deepEqual(databaseCapacity('750', '1000'), {
    usedBytes: '750',
    limitBytes: '1000',
    availableBytes: '250'
  });
  assert.deepEqual(databaseCapacity('1200', '1000'), {
    usedBytes: '1200',
    limitBytes: '1000',
    availableBytes: '0'
  });
  assert.throws(() => databaseCapacity('750', 'unknown'), /positive integer number of bytes/);
});

test('admin resource display shows actual database use without inventing its quota', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    function formatCapacityBytes(');
  const end = source.indexOf("    document.getElementById('site-monitor-review')", start);
  assert.ok(start >= 0 && end > start);

  const button = { disabled: false };
  const status = { textContent: '' };
  const details = {
    children: [],
    replaceChildren(...children) { this.children = children; }
  };
  const capacity = sampleCapacity();
  const node = tag => {
    let text = '';
    return {
      tag, children: [], style: {}, attributes: {},
      get textContent() { return text + this.children.map(child => child.textContent).join(''); },
      set textContent(value) { text = value; this.children = []; },
      append(...children) { this.children.push(...children); },
      setAttribute(name, value) { this.attributes[name] = value; }
    };
  };
  const context = {
    window: {
      generationLiaisonTranslate: text => text,
      generationLiaisonLocale: () => 'en-US',
      generationLiaisonTranslateError: message => message
    },
    document: {
      getElementById(id) {
        return {
          'resource-capacity-refresh': button,
          'resource-capacity-status': status,
          'resource-capacity-details': details
        }[id];
      },
      createElement: node
    },
    adminRequest: async () => capacity
  };
  vm.runInNewContext(`${source.slice(start, end)}\nthis.load = loadResourceCapacity;`, context);

  await context.load();

  assert.equal(button.disabled, false);
  assert.match(status.textContent, /Mesure actualisée à/);
  const detailedRows = () => details.children[1].children.slice(1);
  const charts = () => details.children[0].children;
  const widths = chart => chart.children[1].children.map(row => row.children[1]?.children[0].style.width);
  assert.ok(detailedRows().some(row => /Base PostgreSQL : taille actuelle 2 MiB ; quota et espace restant inconnus\./.test(row.textContent)));
  assert.ok(detailedRows().some(row => /Tables applicatives du schéma courant, index inclus : 1 MiB, soit 50% de la base PostgreSQL\./.test(row.textContent)));
  assert.ok(detailedRows().some(row => /Détail Lia — conversations et profils : 256 KiB\./.test(row.textContent)));
  assert.ok(detailedRows().some(row => /Détail Lia — journal vocal : 256 KiB\./.test(row.textContent)));
  assert.ok(detailedRows().some(row => /Détail Lia — bien-être et sécurité : 256 KiB\./.test(row.textContent)));
  assert.ok(detailedRows().some(row => /Détail Lia — profils, photos et justificatifs : 128 KiB\./.test(row.textContent)));
  assert.ok(detailedRows().some(row => /Détail Lia — autres tables applicatives : 128 KiB\./.test(row.textContent)));
  assert.ok(detailedRows().some(row => /25% du plafond/.test(row.textContent)));
  assert.equal(charts().length, 5);
  assert.deepEqual(widths(charts()[0]), ['100%', '50%', '100%']);
  assert.deepEqual(widths(charts()[1]), ['25%', '75%']);
  assert.deepEqual(widths(charts()[2]), [undefined, undefined]);
  assert.match(charts()[2].textContent, /Quota PostgreSQL inconnu/);
  assert.deepEqual(widths(charts()[3]), ['50%', '100%']);
  assert.deepEqual(widths(charts()[4]), ['25%', '25%', '25%', '12.5%', '12.5%']);
  assert.equal(details.children[1].tag, 'details');

  capacity.database = { usedBytes: '2097152', limitBytes: '4194304', availableBytes: '2097152' };
  await context.load();
  assert.ok(detailedRows().some(row => /50% du quota configuré/.test(row.textContent)));
  assert.deepEqual(widths(charts()[2]), ['50%', '50%']);

  capacity.database = { usedBytes: '6291456', limitBytes: '4194304', availableBytes: '0' };
  await context.load();
  assert.deepEqual(widths(charts()[2]), ['100%', '0%']);
  assert.match(charts()[2].textContent, /150% utilisés/);

  capacity.database = { usedBytes: '2097152', limitBytes: null, availableBytes: null };
  capacity.containerMemory = { source: null, usedBytes: null, limitBytes: null, availableBytes: null };
  capacity.liaStorage = {
    usedBytes: '0',
    conversationsBytes: '0',
    voiceJournalBytes: '0',
    wellbeingBytes: '0',
    profilesDocumentsBytes: '0',
    otherTablesBytes: '0'
  };
  await context.load();
  assert.ok(detailedRows().some(row => /Limite mémoire du conteneur non exposée/.test(row.textContent)));
  assert.deepEqual(widths(charts()[1]), [undefined, undefined]);
  assert.deepEqual(widths(charts()[4]), [undefined, undefined, undefined, undefined, undefined]);
  assert.doesNotMatch(charts().map(chart => chart.textContent).join(''), /NaN|Infinity/);
  context.adminRequest = async () => { throw new Error('Mesure indisponible'); };
  await context.load();
  assert.equal(details.children.length, 0);
  assert.equal(status.textContent, 'Mesure indisponible');
  assert.equal(button.disabled, false);
});

test('resource diagrams remain readable on mobile and expose the underlying measurements', {
  skip: !browserPath, timeout: 60000
}, async t => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const style = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + '</style>'.length);
  const start = source.indexOf('    function formatCapacityBytes(');
  const end = source.indexOf("    document.getElementById('site-monitor-review')", start);
  const html = `<!doctype html><html lang="fr"><meta name="viewport" content="width=device-width, initial-scale=1">${style}
    <main class="shell"><section class="panel">
      <button id="resource-capacity-refresh">Actualiser les ressources</button>
      <p id="resource-capacity-status" role="status"></p><div id="resource-capacity-details"></div>
    </section></main><script>
      window.generationLiaisonTranslate = text => text;
      window.generationLiaisonLocale = () => 'fr-FR';
      window.generationLiaisonTranslateError = message => message;
      const adminRequest = async () => (${JSON.stringify(sampleCapacity())});
      ${source.slice(start, end)}
      document.getElementById('resource-capacity-refresh').addEventListener('click', loadResourceCapacity);
      loadResourceCapacity();
    </script></html>`;
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    "document.querySelectorAll('.resource-capacity-chart').length === 5");
  for (const width of [320, 768, 1280]) {
    await page.viewport(width, 800);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth'), false, `${width}px`);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('.accounting-chart-track')]
      .every(track => track.getAttribute('aria-hidden') === 'true' && track.getBoundingClientRect().width > 0)`), true);
  }
  assert.equal(await page.evaluate("document.querySelector('.resource-capacity-measures').open"), false);
  await page.click('.resource-capacity-measures summary');
  assert.match(await page.text('.resource-capacity-measures'), /Détail Lia — journal vocal : 256 KiB/);
  assert.equal(await page.evaluate("document.querySelectorAll('.resource-capacity-chart')[2].querySelectorAll('.accounting-chart-track').length"), 0);
  await page.click('#resource-capacity-refresh');
  await page.wait("!document.getElementById('resource-capacity-refresh').disabled");
  assert.equal(await page.evaluate("document.querySelectorAll('.resource-capacity-chart').length"), 5);
  assert.deepEqual(page.errors, []);
});
