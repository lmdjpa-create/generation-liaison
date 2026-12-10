'use strict';

const { fetchJson } = require('./read-json');

async function findCommunes(query, fetchImpl = fetch, departement = '') {
  const url = new URL('https://geo.api.gouv.fr/communes');
  const isPostal = /^\d{5}$/u.test(query);
  url.searchParams.set(isPostal ? 'codePostal' : 'nom', query);
  if (departement) url.searchParams.set('codeDepartement', departement);
  if (!isPostal) url.searchParams.set('boost', 'population');
  url.searchParams.set('fields', 'nom,code,codesPostaux,departement,centre');
  url.searchParams.set('limit', '10');
  const data = await fetchJson(url, fetchImpl, 128 * 1024, 'Répertoire');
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
      ...(item.centre && item.centre.type === 'Point' && Array.isArray(item.centre.coordinates) &&
          item.centre.coordinates.length === 2 &&
          item.centre.coordinates.every(Number.isFinite) &&
          Math.abs(item.centre.coordinates[0]) <= 180 && Math.abs(item.centre.coordinates[1]) <= 90
        ? { longitude: item.centre.coordinates[0], latitude: item.centre.coordinates[1] } : {}),
      codesPostaux: item.codesPostaux
    }));
  return { communes, ignored: data.length - communes.length };
}

module.exports = { findCommunes };
