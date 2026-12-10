const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command } = require('@aws-sdk/client-s3');
const { openStore } = require('../store');
const { readConfig } = require('../config');
const { prepareRestore } = require('../preparer-restauration');
const { backupToObjectStorage, downloadBackup, checkLatestBackup, startBackupScheduler } = require('../sauvegarde-distante');

class FakeStorage {
  constructor() {
    this.objects = new Map();
    this.corruptReads = false;
  }

  async send(command) {
    const { Key, Bucket } = command.input;
    assert.equal(Bucket, 'sauvegardes-entraide-generation-liaison');
    if (command instanceof PutObjectCommand) {
      const chunks = [];
      for await (const chunk of command.input.Body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from([chunk]));
      }
      const body = Buffer.concat(chunks);
      assert.equal(command.input.ContentLength, body.length);
      assert.equal(command.input.ServerSideEncryption, 'AES256');
      this.objects.set(Key, { body, metadata: command.input.Metadata, modified: new Date() });
      return {};
    }
    if (command instanceof ListObjectsV2Command) {
      const objects = [...this.objects.entries()].filter(([key]) => key.startsWith(command.input.Prefix));
      const start = Number(command.input.ContinuationToken || 0);
      return {
        Contents: objects.slice(start, start + 1).map(([key, object]) => ({ Key: key, LastModified: object.modified })),
        IsTruncated: start + 1 < objects.length,
        NextContinuationToken: start + 1 < objects.length ? String(start + 1) : undefined
      };
    }
    assert.ok(command instanceof GetObjectCommand);
    const object = this.objects.get(Key);
    if (!object) throw new Error('Missing object');
    const body = Buffer.from(object.body);
    if (this.corruptReads && Key.endsWith('.sqlite')) body[0] ^= 1;
    return { Body: Readable.from([body]), ContentLength: body.length, Metadata: object.metadata,
      ServerSideEncryption: 'AES256' };
  }
}

function source(t) {
  const directory = fs.mkdtempSync(path.join(__dirname, 'remote-backup-'));
  const dataDir = path.join(directory, 'data');
  const store = openStore({ dataDir });
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  store.db.prepare(`INSERT INTO accounts(id, email, password_salt, password_hash, role, created_at)
    VALUES ('member', 'remote@example.test', 'salt', 'hash', 'member', '2026-01-01')`).run();
  store.db.prepare("INSERT INTO sessions VALUES ('token', 'member', '2026-01-01', '2027-01-01')").run();
  return dataDir;
}

test('remote backup is verified before publishing its manifest and supports isolated recovery', async t => {
  const dataDir = source(t);
  const client = new FakeStorage();
  const privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entraide-remote-test-'));
  t.after(() => fs.rmSync(privateDir, { recursive: true, force: true }));
  const key = await backupToObjectStorage(client, dataDir);
  assert.match(key, /^entraide\/.+\.json$/u);
  assert.equal(client.objects.size, 2);
  const download = path.join(privateDir, 'download.sqlite');
  await downloadBackup(client, key, download);
  const prepared = path.join(privateDir, 'prepared');
  await prepareRestore(download, prepared);
  const { DatabaseSync } = require('node:sqlite');
  const copy = new DatabaseSync(path.join(prepared, 'entraide.sqlite'), { readOnly: true });
  try {
    assert.equal(copy.prepare('SELECT email FROM accounts').get().email, 'remote@example.test');
    assert.equal(copy.prepare('SELECT count(*) AS count FROM sessions').get().count, 0);
  } finally {
    copy.close();
  }
  const original = fs.readFileSync(download);
  await assert.rejects(downloadBackup(client, key, download), /EEXIST/u);
  assert.deepEqual(fs.readFileSync(download), original);
  client.corruptReads = true;
  const corrupt = path.join(privateDir, 'corrupt.sqlite');
  await assert.rejects(downloadBackup(client, key, corrupt), /incohérente/u);
  assert.equal(fs.existsSync(corrupt), false);
  await assert.rejects(downloadBackup(client, '../outside.json', corrupt), /invalide/u);
});

test('a corrupted uploaded copy is never marked as a verified backup', async t => {
  const client = new FakeStorage();
  client.corruptReads = true;
  await assert.rejects(backupToObjectStorage(client, source(t)), /ne correspond pas/u);
  assert.equal(client.objects.size, 1);
  assert.ok([...client.objects.keys()].every(key => key.endsWith('.sqlite')));
});

test('backup monitoring checks freshness and integrity across listing pages', async t => {
  const client = new FakeStorage();
  await assert.rejects(checkLatestBackup(client, 3600000), /Aucune sauvegarde récente/u);
  const key = await backupToObjectStorage(client, source(t));
  const modified = client.objects.get(key).modified.getTime();
  const oldKey = 'entraide/2020-01-01T00-00-00.000Z-00000000-0000-0000-0000-000000000000.json';
  client.objects = new Map([[oldKey, { body: Buffer.from('{}'), modified: new Date(modified) }], ...client.objects]);
  assert.equal((await checkLatestBackup(client, 3600000, { now: modified + 1000 })).key, key);
  await assert.rejects(checkLatestBackup(client, 3600000, { now: modified + 3600001 }), /Aucune sauvegarde récente/u);
  client.objects.get(key).modified = new Date(modified + 3600001);
  await assert.rejects(checkLatestBackup(client, 3600000, { now: modified + 3600001 }), /Aucune sauvegarde récente/u);
  client.objects.get(key).modified = new Date(modified);
  await assert.rejects(checkLatestBackup(client, 3600000, { now: modified - 300001 }), /Date de sauvegarde/u);
  client.corruptReads = true;
  await assert.rejects(checkLatestBackup(client, 3600000, { now: modified }), /ne correspond pas/u);
  await assert.rejects(checkLatestBackup(client, 0), /Délai de surveillance/u);
});

test('independent monitoring requires only listing and reading backups', async t => {
  const storage = new FakeStorage();
  const key = await backupToObjectStorage(storage, source(t));
  const before = [...storage.objects].map(([name, object]) => [name, Buffer.from(object.body)]);
  const operations = [];
  const readOnly = {
    send(command, options) {
      assert.ok(command instanceof ListObjectsV2Command || command instanceof GetObjectCommand);
      operations.push(command.constructor.name);
      return storage.send(command, options);
    }
  };
  assert.equal((await checkLatestBackup(readOnly, 3600000)).key, key);
  assert.ok(operations.includes('ListObjectsV2Command'));
  assert.equal(operations.filter(name => name === 'GetObjectCommand').length, 2);
  assert.deepEqual([...storage.objects].map(([name, object]) => [name, object.body]), before);
});

test('backup monitoring aborts stalled manifest and backup streams', async t => {
  const client = new FakeStorage();
  await backupToObjectStorage(client, source(t));
  const send = client.send.bind(client);
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    assert.equal(milliseconds, 5 * 60 * 1000);
    const deadline = new AbortController();
    deadlines.push(deadline);
    return deadline.signal;
  });
  for (const { suffix, timeout } of [
    { suffix: '.json', timeout: false },
    { suffix: '.sqlite', timeout: false },
    { suffix: '.sqlite', timeout: true }
  ]) {
    let started;
    const reading = new Promise(resolve => { started = resolve; });
    let stalled;
    client.send = async command => {
      const response = await send(command);
      if (command instanceof GetObjectCommand && command.input.Key.endsWith(suffix)) {
        response.Body.destroy();
        stalled = new Readable({ read() { started(); } });
        response.Body = stalled;
      }
      return response;
    };
    const controller = new AbortController();
    const checking = checkLatestBackup(client, 3600000, { signal: controller.signal });
    await reading;
    if (timeout) deadlines.at(-1).abort(new DOMException('Délai dépassé', 'TimeoutError'));
    else controller.abort();
    await assert.rejects(checking, error => error.name === 'AbortError');
    assert.equal(stalled.destroyed, true);
  }
});

test('the official S3 client streams signed uploads and downloads using the S3 protocol', async t => {
  const objects = new Map();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const key = decodeURIComponent(url.pathname);
    if (!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')) {
      res.writeHead(403).end();
      return;
    }
    if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
      const prefix = '/sauvegardes-entraide-generation-liaison/';
      const entries = [...objects.keys()].filter(item => item.startsWith(prefix)).map(item =>
        `<Contents><Key>${item.slice(prefix.length)}</Key><LastModified>${new Date().toISOString()}</LastModified></Contents>`).join('');
      res.writeHead(200, { 'content-type': 'application/xml' }).end(
        `<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${entries}</ListBucketResult>`);
      return;
    }
    if (req.method === 'PUT') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      objects.set(key, { body: Buffer.concat(chunks), sha256: req.headers['x-amz-meta-sha256'],
        encryption: req.headers['x-amz-server-side-encryption'] });
      res.writeHead(200, { ETag: '"test"' }).end();
      return;
    }
    const object = objects.get(key);
    if (!object) {
      res.writeHead(404).end();
      return;
    }
    const headers = { 'content-length': object.body.length, 'x-amz-server-side-encryption': object.encryption };
    if (object.sha256) headers['x-amz-meta-sha256'] = object.sha256;
    res.writeHead(200, headers).end(object.body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = new S3Client({ endpoint: `http://127.0.0.1:${server.address().port}`, region: 'eu-west-par',
    forcePathStyle: true, credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
  t.after(() => client.destroy());
  const privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entraide-s3-test-'));
  t.after(() => fs.rmSync(privateDir, { recursive: true, force: true }));
  const key = await backupToObjectStorage(client, source(t));
  const destination = path.join(privateDir, 'backup.sqlite');
  await downloadBackup(client, key, destination);
  assert.equal((await checkLatestBackup(client, 3600000)).key, key);
  assert.equal(objects.size, 2);
  assert.ok(fs.statSync(destination).size > 0);
});

test('remote backup configuration is opt-in and rejects missing or malformed credentials', () => {
  assert.equal(readConfig({}).backupCredentials, null);
  assert.throws(() => readConfig({ ENTRAIDE_BACKUP_ENABLED: 'yes' }), /true ou false/u);
  assert.throws(() => readConfig({ ENTRAIDE_BACKUP_ENABLED: 'true' }), /identifiants S3/u);
  assert.throws(() => readConfig({ ENTRAIDE_BACKUP_ENABLED: 'true',
    ENTRAIDE_BACKUP_S3_ACCESS_KEY: 'access', ENTRAIDE_BACKUP_S3_SECRET_KEY: 'bad secret' }), /identifiants S3/u);
  assert.deepEqual(readConfig({ ENTRAIDE_BACKUP_ENABLED: 'true',
    ENTRAIDE_BACKUP_S3_ACCESS_KEY: 'access', ENTRAIDE_BACKUP_S3_SECRET_KEY: 'secret' }).backupCredentials,
  { accessKeyId: 'access', secretAccessKey: 'secret' });
});

test('scheduler retries failures and stops without overlapping backup operations', async () => {
  const originalError = console.error;
  const originalLog = console.log;
  let calls = 0;
  let active = 0;
  let finish;
  const completed = new Promise(resolve => { finish = resolve; });
  console.error = () => {};
  console.log = () => {};
  let stop;
  try {
    stop = startBackupScheduler(async () => {
      assert.equal(++active, 1);
      calls++;
      await new Promise(resolve => setTimeout(resolve, 2));
      active--;
      if (calls === 1) throw new Error('failure');
      finish();
      return 'verified.json';
    }, { successDelay: 10000, retryDelay: 5 });
    const timeout = setTimeout(() => finish(), 1000);
    await completed;
    clearTimeout(timeout);
    assert.equal(calls, 2);
  } finally {
    if (stop) await stop();
    console.error = originalError;
    console.log = originalLog;
  }
});

test('scheduler logs a safe error category without the error message', async () => {
  const originalError = console.error;
  const lines = [];
  let notify;
  const logged = new Promise(resolve => { notify = resolve; });
  console.error = (...args) => { lines.push(args); notify(); };
  let stop;
  try {
    stop = startBackupScheduler(async () => {
      throw Object.assign(new Error('private credential must not be logged'), {
        name: 'AccessDenied', $metadata: { httpStatusCode: 403 }
      });
    });
    await logged;
    assert.deepEqual(lines[0].slice(1), ['AccessDenied', 403]);
    assert.doesNotMatch(JSON.stringify(lines), /private credential/u);
  } finally {
    if (stop) await stop();
    console.error = originalError;
  }
});
