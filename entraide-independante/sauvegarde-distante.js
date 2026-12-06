const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform, addAbortSignal } = require('node:stream');
const { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command } = require('@aws-sdk/client-s3');
const { saveDatabase } = require('./sauvegarde');

const BUCKET = 'sauvegardes-entraide-generation-liaison';
const PREFIX = 'entraide/';
const MAX_SIZE = 5 * 1024 * 1024 * 1024;
const MANIFEST_LIMIT = 8192;
const TIMEOUT_MS = 5 * 60 * 1000;

function createBackupClient(credentials) {
  return new S3Client({
    region: 'eu-west-par',
    endpoint: 'https://s3.eu-west-par.io.cloud.ovh.net',
    forcePathStyle: true,
    credentials,
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED'
  });
}

function signalWithTimeout(signal) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function validateManifestKey(key) {
  if (typeof key !== 'string' ||
      !/^entraide\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f-]{36}\.json$/u.test(key)) {
    throw new Error('Identifiant de sauvegarde invalide.');
  }
}

async function readObject(client, key, signal) {
  const abortSignal = signalWithTimeout(signal);
  const response = await client.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }), {
    abortSignal
  });
  if (!response.Body || typeof response.Body[Symbol.asyncIterator] !== 'function' || typeof response.Body.destroy !== 'function') {
    throw new Error('Objet distant illisible.');
  }
  addAbortSignal(abortSignal, response.Body);
  return response;
}

async function readManifest(client, key, signal) {
  validateManifestKey(key);
  const response = await readObject(client, key, signal);
  if (response.ServerSideEncryption !== 'AES256') {
    response.Body.destroy();
    throw new Error('Le chiffrement du manifeste distant ne peut pas être vérifié.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.Body) {
    length += chunk.length;
    if (length > MANIFEST_LIMIT) throw new Error('Manifeste de sauvegarde trop volumineux.');
    chunks.push(chunk);
  }
  let manifest;
  try {
    manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('Manifeste de sauvegarde invalide.');
  }
  if (!manifest || manifest.version !== 1 || manifest.key !== key.replace(/\.json$/u, '.sqlite') ||
      !/^[a-f0-9]{64}$/u.test(manifest.sha256) ||
      !Number.isSafeInteger(manifest.size) || manifest.size < 1 || manifest.size > MAX_SIZE) {
    throw new Error('Manifeste de sauvegarde invalide.');
  }
  return manifest;
}

async function verifyRemoteObject(client, manifest, signal) {
  const response = await readObject(client, manifest.key, signal);
  if (response.ContentLength !== manifest.size || response.Metadata?.sha256 !== manifest.sha256 ||
      response.ServerSideEncryption !== 'AES256') {
    response.Body.destroy();
    throw new Error('Métadonnées de sauvegarde incohérentes.');
  }
  const hash = createHash('sha256');
  let length = 0;
  for await (const chunk of response.Body) {
    length += chunk.length;
    if (length > manifest.size) throw new Error('Sauvegarde distante trop volumineuse.');
    hash.update(chunk);
  }
  if (length !== manifest.size || hash.digest('hex') !== manifest.sha256) {
    throw new Error('La sauvegarde distante ne correspond pas à la copie locale.');
  }
}

async function checkLatestBackup(client, maxAgeMs, { now = Date.now(), signal } = {}) {
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 || !Number.isFinite(now)) {
    throw new Error('Délai de surveillance invalide.');
  }
  let token;
  const seenTokens = new Set();
  let latest;
  do {
    const page = await client.send(new ListObjectsV2Command({
      Bucket: BUCKET, Prefix: PREFIX, ContinuationToken: token
    }), { abortSignal: signalWithTimeout(signal) });
    for (const object of page.Contents || []) {
      try {
        validateManifestKey(object.Key);
      } catch {
        continue;
      }
      const stamp = object.Key.slice(PREFIX.length, PREFIX.length + 24);
      const iso = `${stamp.slice(0, 13)}:${stamp.slice(14, 16)}:${stamp.slice(17)}`;
      const created = Date.parse(iso);
      const modified = object.LastModified instanceof Date ? object.LastModified.getTime() : NaN;
      if (!Number.isFinite(created) || new Date(created).toISOString() !== iso ||
          !Number.isFinite(modified) || created > now + 5 * 60 * 1000 || modified > now + 5 * 60 * 1000) {
        throw new Error('Date de sauvegarde distante invalide.');
      }
      if (!latest || created > latest.created) latest = { key: object.Key, created, modified };
    }
    if (!page.IsTruncated) break;
    token = page.NextContinuationToken;
    if (!token || seenTokens.has(token)) throw new Error('Liste des sauvegardes distante invalide.');
    seenTokens.add(token);
  } while (true);
  if (!latest || now - Math.min(latest.created, latest.modified) > maxAgeMs) {
    throw new Error('Aucune sauvegarde récente vérifiée.');
  }
  const manifest = await readManifest(client, latest.key, signal);
  await verifyRemoteObject(client, manifest, signal);
  return latest;
}

async function backupToObjectStorage(client, dataDir, { signal } = {}) {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'entraide-backup-'));
  const file = path.join(directory, 'backup.sqlite');
  try {
    await saveDatabase(dataDir, file);
    const size = (await fs.promises.stat(file)).size;
    if (size < 1 || size > MAX_SIZE) throw new Error('Taille de sauvegarde non prise en charge.');
    const sha256 = await hashFile(file);
    const id = `${new Date().toISOString().replace(/:/gu, '-')}-${randomUUID()}`;
    const key = `${PREFIX}${id}.sqlite`;
    const manifestKey = `${PREFIX}${id}.json`;
    const manifest = { version: 1, key, size, sha256 };
    const stream = fs.createReadStream(file);
    try {
      await client.send(new PutObjectCommand({
        Bucket: BUCKET, Key: key, Body: stream, ContentLength: size,
        ContentType: 'application/vnd.sqlite3', Metadata: { sha256 }, ServerSideEncryption: 'AES256'
      }), { abortSignal: signalWithTimeout(signal) });
    } finally {
      stream.destroy();
    }
    await verifyRemoteObject(client, manifest, signal);
    const body = Buffer.from(JSON.stringify(manifest), 'utf8');
    await client.send(new PutObjectCommand({
      Bucket: BUCKET, Key: manifestKey, Body: body, ContentLength: body.length,
      ContentType: 'application/json', ServerSideEncryption: 'AES256'
    }), { abortSignal: signalWithTimeout(signal) });
    const confirmed = await readManifest(client, manifestKey, signal);
    if (confirmed.key !== key || confirmed.sha256 !== sha256 || confirmed.size !== size) {
      throw new Error('Le manifeste distant ne correspond pas à la sauvegarde.');
    }
    return manifestKey;
  } finally {
    await fs.promises.rm(directory, { recursive: true, force: true });
  }
}

async function downloadBackup(client, manifestKey, destination, { signal } = {}) {
  const manifest = await readManifest(client, manifestKey, signal);
  const response = await readObject(client, manifest.key, signal);
  try {
    if (response.ContentLength !== manifest.size || response.Metadata?.sha256 !== manifest.sha256 ||
        response.ServerSideEncryption !== 'AES256') {
      throw new Error('Métadonnées de sauvegarde incohérentes.');
    }
    const handle = await fs.promises.open(destination, 'wx', 0o600);
    let valid = false;
    try {
      const hash = createHash('sha256');
      let length = 0;
      const check = new Transform({
        transform(chunk, encoding, callback) {
          length += chunk.length;
          if (length > manifest.size) return callback(new Error('Sauvegarde distante trop volumineuse.'));
          hash.update(chunk);
          callback(null, chunk);
        }
      });
      await pipeline(response.Body, check, fs.createWriteStream(null, { fd: handle.fd, autoClose: false }),
        { signal: signalWithTimeout(signal) });
      if (length !== manifest.size || hash.digest('hex') !== manifest.sha256) {
        throw new Error('La sauvegarde téléchargée est incohérente.');
      }
      valid = true;
    } finally {
      await handle.close();
      if (!valid) await fs.promises.unlink(destination);
    }
  } finally {
    response.Body.destroy();
  }
}

function startBackupScheduler(run, { successDelay = 24 * 60 * 60 * 1000, retryDelay = 60 * 60 * 1000 } = {}) {
  let timer;
  let current;
  let stopped = false;
  const controller = new AbortController();
  const execute = () => {
    current = (async () => {
      let delay = retryDelay;
      try {
        const key = await run(controller.signal);
        console.log('Sauvegarde distante vérifiée :', key);
        delay = successDelay;
      } catch (error) {
        if (!stopped) {
          const knownErrors = ['AccessDenied', 'InvalidAccessKeyId', 'SignatureDoesNotMatch', 'NoSuchBucket',
            'InvalidRequest', 'NotImplemented', 'SlowDown', 'TimeoutError', 'AbortError', 'TypeError'];
          const name = knownErrors.includes(error?.name) ? error.name : 'Error';
          const status = error?.$metadata?.httpStatusCode;
          console.error('Échec de la sauvegarde distante ; une nouvelle tentative est prévue.',
            name, Number.isInteger(status) && status >= 100 && status <= 599 ? status : '');
        }
      }
      if (!stopped) {
        timer = setTimeout(execute, delay);
        timer.unref();
      }
    })();
  };
  execute();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    controller.abort();
    if (current) await current;
  };
}

module.exports = { createBackupClient, backupToObjectStorage, downloadBackup, checkLatestBackup, startBackupScheduler };
