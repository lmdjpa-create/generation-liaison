'use strict';

const { validDate } = require('./periodes');
const { fetchJson } = require('./read-json');
const endpoint = 'https://tabular-api.data.gouv.fr/api/resources/2c6023f2-ffce-4c1a-9728-bdc020e463b5/data/';
const fields = ['Nom_du_POI', 'Code_postal_et_commune', 'Periodes_regroupees', 'Createur_de_la_donnee', 'Date_de_mise_a_jour', 'URI_ID_du_POI', 'Categories_de_POI'];
const brocanteCategories = new Set([
  'https://www.datatourisme.fr/ontology/core#GarageSale',
  'https://www.datatourisme.fr/ontology/core#BricABrac'
]);
const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr');

const earthRadius = 6371;
const radians = degrees => degrees * Math.PI / 180;
function validRadius(latitude, longitude, radius) {
  return Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) && Math.abs(longitude) <= 180 &&
    Number.isFinite(radius) && radius > 0 && radius <= 50;
}

function distanceKm(latitude, longitude, otherLatitude, otherLongitude) {
  const lat1 = radians(latitude);
  const lat2 = radians(otherLatitude);
  const a = Math.sin((lat2 - lat1) / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(radians(otherLongitude - longitude) / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.sqrt(Math.min(1, a)));
}

async function searchDatatourisme(commune, { type = 'tous', page = 1, postal = '', latitude, longitude, radius, national = false, fetchImpl = fetch } = {}) {
  const url = new URL(endpoint);
  const around = radius !== undefined;
  if (around) {
    if (!validRadius(latitude, longitude, radius)) throw new Error('Rayon ou coordonnées invalides.');
    const angular = radius / earthRadius;
    const latitudeDelta = angular * 180 / Math.PI;
    const margin = 0.000001;
    url.searchParams.set('Latitude__greater', String(Math.max(-90, latitude - latitudeDelta) - margin));
    url.searchParams.set('Latitude__less', String(Math.min(90, latitude + latitudeDelta) + margin));
    if (Math.abs(latitude) + latitudeDelta + margin < 90) {
      const longitudeDelta = Math.asin(Math.sin(angular) / Math.cos(radians(latitude))) * 180 / Math.PI + margin;
      if (longitude - longitudeDelta > -180 && longitude + longitudeDelta < 180) {
        url.searchParams.set('Longitude__greater', String(longitude - longitudeDelta));
        url.searchParams.set('Longitude__less', String(longitude + longitudeDelta));
      }
    }
  } else if (!national) {
    url.searchParams.set('Code_postal_et_commune__contains', postal || commune);
  }
  url.searchParams.set('columns', [...fields, 'Adresse_postale', 'Description', ...(around ? ['Latitude', 'Longitude'] : [])].join(','));
  url.searchParams.set('page_size', '25');
  url.searchParams.set('page', String(page));
  if (type === 'brocante') {
    url.searchParams.set('or', '(Categories_de_POI__contains.GarageSale,Categories_de_POI__contains.BricABrac)');
  }
  const data = await fetchJson(url, fetchImpl, 1024 * 1024);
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
    const lat = record.Latitude;
    const lon = record.Longitude;
    const hasCoordinates = typeof lat === 'number' && typeof lon === 'number' &&
      Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    const distance = around && hasCoordinates ? distanceKm(latitude, longitude, lat, lon) : null;
    const matchingPlace = national || (around
      ? distance !== null && distance <= radius
      : postal
      ? postalCity.slice(0, separator).trim() === postal && normalize(postalCity.slice(separator + 1).trim()) === normalize(commune)
      : normalize(postalCity).includes(normalize(commune)));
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
      description: typeof record.Description === 'string' && record.Description.length <= 5000 ? record.Description.trim() : '',
      ...(around ? { distanceKm: Number(distance.toFixed(1)) } : {}),
      brocante,
      auteur: creator.trim(),
      miseAJour: updated,
      source: source.href
    });
  }
  return { results, total: data.meta.total, ignored, nonMatching, page };
}

module.exports = { searchDatatourisme, validRadius };
