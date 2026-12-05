'use strict';

async function findCommunes(query, fetchImpl = fetch, departement = '') {
  const url = new URL('https://geo.api.gouv.fr/communes');
  const isPostal = /^\d{5}$/u.test(query);
  url.searchParams.set(isPostal ? 'codePostal' : 'nom', query);
  if (departement) url.searchParams.set('codeDepartement', departement);
  if (!isPostal) url.searchParams.set('boost', 'population');
  url.searchParams.set('fields', 'nom,code,codesPostaux,departement');
  url.searchParams.set('limit', '10');
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
  if (!response.ok) throw new Error(`Répertoire indisponible : HTTP ${response.status}`);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 128 * 1024) throw new Error('Réponse du répertoire trop volumineuse.');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(data) || data.length > 10) throw new Error('Format du répertoire inattendu.');
  const communes = data.filter(item => item && typeof item.nom === 'string' && item.nom.trim() && item.nom.length <= 80 &&
    !/[\u0000-\u001f\u007f#]/u.test(item.nom) &&
    typeof item.code === 'string' && /^[0-9A-Z]{5}$/u.test(item.code) &&
    item.departement && typeof item.departement.nom === 'string' &&
    (!departement || item.departement.code === departement) &&
    item.departement.nom.length <= 100 && !/[\u0000-\u001f\u007f]/u.test(item.departement.nom) &&
    Array.isArray(item.codesPostaux) && item.codesPostaux.length > 0 && item.codesPostaux.length <= 50 &&
    item.codesPostaux.every(code => typeof code === 'string' && /^\d{5}$/u.test(code)))
    .map(item => ({
      nom: item.nom.trim(),
      code: item.code,
      departement: item.departement.nom,
      ...(typeof item.departement.code === 'string' && /^(?:0[1-9]|[1-9][0-9]|2[AB]|97[0-9])$/u.test(item.departement.code)
        ? { codeDepartement: item.departement.code } : {}),
      codesPostaux: item.codesPostaux
    }));
  return { communes, ignored: data.length - communes.length };
}

module.exports = { findCommunes };
