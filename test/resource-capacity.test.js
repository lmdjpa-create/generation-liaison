const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { databaseCapacity, readContainerMemory } = require('../resource-capacity');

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
  const capacity = {
    sampledAt: '2026-01-01T10:00:00.000Z',
    processMemory: { rssBytes: '1048576', heapUsedBytes: '524288', heapTotalBytes: '1048576' },
    containerMemory: { source: 'cgroup-v2', usedBytes: '1048576', limitBytes: '4194304', availableBytes: '3145728' },
    database: { usedBytes: '2097152', limitBytes: null, availableBytes: null },
    liaStorage: {
      usedBytes: '1048576',
      conversationsBytes: '524288',
      voiceJournalBytes: '262144',
      wellbeingBytes: '262144'
    }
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
      createElement: () => ({ textContent: '' })
    },
    adminRequest: async () => capacity
  };
  vm.runInNewContext(`${source.slice(start, end)}\nthis.load = loadResourceCapacity;`, context);

  await context.load();

  assert.equal(button.disabled, false);
  assert.match(status.textContent, /Mesure actualisée à/);
  assert.ok(details.children.some(row => /Base PostgreSQL : taille actuelle 2 MiB ; quota et espace restant inconnus\./.test(row.textContent)));
  assert.ok(details.children.some(row => /Tables Lia .*1 MiB, soit 50% de la base PostgreSQL\./.test(row.textContent)));
  assert.ok(details.children.some(row => /Détail Lia — conversations et profils : 512 KiB\./.test(row.textContent)));
  assert.ok(details.children.some(row => /Détail Lia — journal vocal : 256 KiB\./.test(row.textContent)));
  assert.ok(details.children.some(row => /Détail Lia — bien-être et sécurité : 256 KiB\./.test(row.textContent)));
  assert.ok(details.children.some(row => /25% du plafond/.test(row.textContent)));

  capacity.database = { usedBytes: '2097152', limitBytes: '4194304', availableBytes: '2097152' };
  await context.load();
  assert.ok(details.children.some(row => /50% du quota configuré/.test(row.textContent)));

  capacity.database = { usedBytes: '2097152', limitBytes: null, availableBytes: null };
  capacity.containerMemory = { source: null, usedBytes: null, limitBytes: null, availableBytes: null };
  await context.load();
  assert.ok(details.children.some(row => /Limite mémoire du conteneur non exposée/.test(row.textContent)));
});
