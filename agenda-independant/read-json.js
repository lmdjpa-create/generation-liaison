'use strict';

async function readJson(response, limit) {
  if (!response.body) throw new Error('Réponse de la source sans contenu.');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw new Error('Réponse de la source trop volumineuse.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const buffer = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(buffer));
}

async function fetchJson(url, fetchImpl, limit, source = 'Source') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('Délai dépassé', 'TimeoutError')), 12000);
  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: 'error' });
    if (!response.ok) throw new Error(`${source} indisponible : HTTP ${response.status}`);
    return await readJson(response, limit);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { readJson, fetchJson };
