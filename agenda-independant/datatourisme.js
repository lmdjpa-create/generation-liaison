'use strict';

const { validDate } = require('./periodes');
const endpoint = 'https://tabular-api.data.gouv.fr/api/resources/2c6023f2-ffce-4c1a-9728-bdc020e463b5/data/';
const fields = ['Nom_du_POI', 'Code_postal_et_commune', 'Periodes_regroupees', 'Createur_de_la_donnee', 'Date_de_mise_a_jour', 'URI_ID_du_POI', 'Categories_de_POI'];
const brocanteCategories = new Set([
  'https://www.datatourisme.fr/ontology/core#GarageSale',
  'https://www.datatourisme.fr/ontology/core#BricABrac'
]);
const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr');

async function searchDatatourisme(commune, { type = 'tous', page = 1, postal = '', fetchImpl = fetch } = {}) {
  const url = new URL(endpoint);
  url.searchParams.set('Code_postal_et_commune__contains', postal || commune);
  url.searchParams.set('columns', [...fields, 'Adresse_postale'].join(','));
  url.searchParams.set('page_size', '25');
  url.searchParams.set('page', String(page));
  if (type === 'brocante') {
    url.searchParams.set('or', '(Categories_de_POI__contains.GarageSale,Categories_de_POI__contains.BricABrac)');
  }
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
  if (!response.ok) throw new Error(`Source indisponible : HTTP ${response.status}`);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new Error('Réponse de la source trop volumineuse.');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(data.data) || !data.meta || !Number.isInteger(data.meta.total) || data.meta.total < 0 || data.data.length > 25) {
    throw new Error('Format de la source inattendu.');
  }
  const results = [];
  let ignored = 0;
  let nonMatching = 0;
  for (const record of data.data) {
    const values = fields.map(field => record && record[field]);
    if (values.some(value => typeof value !== 'string' || !value.trim() || value.length > 2000 ||
      /[\u0000-\u001f\u007f]/u.test(value))) { ignored++; continue; }
    const [title, postalCity, periods, creator, updated, link, categories] = values;
    const brocante = categories.split('|').some(value => brocanteCategories.has(value));
    const separator = postalCity.indexOf('#');
    const matchingPlace = postal
      ? postalCity.slice(0, separator).trim() === postal && normalize(postalCity.slice(separator + 1).trim()) === normalize(commune)
      : normalize(postalCity).includes(normalize(commune));
    if (!matchingPlace || (type === 'brocante' && !brocante)) {
      nonMatching++;
      continue;
    }
    let source;
    try { source = new URL(link); } catch { ignored++; continue; }
    if (separator < 0 || !postalCity.slice(separator + 1).trim() ||
        !validDate(updated) ||
        source.protocol !== 'https:' || source.hostname !== 'data.datatourisme.fr' || source.username || source.password || source.port) {
      ignored++;
      continue;
    }
    results.push({
      titre: title.trim(),
      commune: postalCity.slice(separator + 1).trim(),
      codePostal: postalCity.slice(0, separator).trim(),
      periodes: periods.trim(),
      lieu: typeof record.Adresse_postale === 'string' && record.Adresse_postale.length <= 500 ? record.Adresse_postale.trim() : '',
      brocante,
      auteur: creator.trim(),
      miseAJour: updated,
      source: source.href
    });
  }
  return { results, total: data.meta.total, ignored, nonMatching, page };
}

module.exports = { searchDatatourisme };
