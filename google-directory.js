const GOOGLE_PLACES_API = 'https://places.googleapis.com/v1/places:searchText';

function normalizeText(value) {
  return typeof value === 'string'
    ? value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
    : '';
}

function searchQuery(query, city = '', postalCode = '') {
  return [query, city, postalCode].filter(Boolean).join(' ').trim();
}

async function searchGooglePlaces({
  apiKey, query, city = '', postalCode = '', latitude = null, longitude = null,
  radiusKm = null, languageCode = 'fr', fetchImpl = fetch
}) {
  if (!apiKey) return [];
  const textQuery = searchQuery(query, city, postalCode);
  if (!textQuery) return [];
  const body = { textQuery, pageSize: 15, languageCode: languageCode === 'en' ? 'en' : 'fr' };
  if (latitude !== null && longitude !== null) {
    body.locationBias = {
      circle: {
        center: { latitude, longitude },
        radius: Math.min(500000, Math.max(1000, (radiusKm || 30) * 1000))
      }
    };
  }
  const response = await fetchImpl(GOOGLE_PLACES_API, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': [
        'places.id', 'places.displayName', 'places.formattedAddress', 'places.nationalPhoneNumber',
        'places.addressComponents',
        'places.internationalPhoneNumber', 'places.websiteUri', 'places.primaryTypeDisplayName',
        'places.businessStatus', 'places.regularOpeningHours.weekdayDescriptions',
        'places.currentOpeningHours.openNow', 'places.googleMapsUri'
      ].join(',')
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4000)
  });
  if (!response.ok) throw new Error('Recherche Google Places indisponible');
  const data = await response.json();
  if (!Array.isArray(data?.places)) throw new Error('Réponse Google Places invalide');
  return data.places
    .filter(place => typeof place?.displayName?.text === 'string')
    .map(place => {
      const activity = typeof place.primaryTypeDisplayName?.text === 'string'
        ? place.primaryTypeDisplayName.text.trim() : '';
      const openingHours = Array.isArray(place.regularOpeningHours?.weekdayDescriptions)
        ? place.regularOpeningHours.weekdayDescriptions
          .filter(value => typeof value === 'string' && value.trim())
          .map(value => value.trim())
          .slice(0, 7)
        : [];
      const addressComponents = Array.isArray(place.addressComponents) ? place.addressComponents : [];
      const cityComponent = [
        'locality',
        'postal_town',
        'administrative_area_level_3'
      ].map(type => addressComponents.find(component =>
        component?.types?.includes(type) && typeof component.longText === 'string' && component.longText.trim()
      )).find(Boolean);
      return {
        id: `google-${place.id || normalizeText(place.displayName.text).replace(/[^a-z0-9]+/g, '-').slice(0, 80)}`,
        name: place.displayName.text,
        activity: activity || query,
        activitySource: activity ? 'google' : 'search',
        description: null,
        photoUrl: null,
        serviceRadiusKm: null,
        verified: false,
        external: true,
        source: 'google',
        phone: place.nationalPhoneNumber || place.internationalPhoneNumber || null,
        email: null,
        address: place.formattedAddress || null,
        city: cityComponent?.longText.trim() || null,
        website: place.websiteUri || null,
        openingHours,
        openNow: typeof place.currentOpeningHours?.openNow === 'boolean'
          ? place.currentOpeningHours.openNow : null,
        businessStatus: ['OPERATIONAL', 'CLOSED_TEMPORARILY', 'CLOSED_PERMANENTLY'].includes(place.businessStatus)
          ? place.businessStatus : null,
        mapsUrl: typeof place.googleMapsUri === 'string' ? place.googleMapsUri : null,
        distanceKm: null
      };
    });
}

function mergeExternalProfessionals(groups) {
  const result = [];
  const seen = new Map();
  for (const group of groups) {
    for (const item of group) {
      const key = `${normalizeText(item.name)}|${normalizeText(item.address)}`;
      if (seen.has(key)) {
        const existing = result[seen.get(key)];
        const sources = new Set([
          ...(Array.isArray(existing.sources) ? existing.sources : []),
          existing.source,
          ...(Array.isArray(item.sources) ? item.sources : []),
          item.source
        ].filter(Boolean));
        if (sources.size) existing.sources = [...sources];
        for (const field of [
          'description', 'photoUrl', 'serviceRadiusKm', 'phone', 'email', 'website', 'city',
          'openingHours', 'openNow', 'businessStatus', 'mapsUrl'
        ]) {
          const current = existing[field];
          const incoming = item[field];
          const isEmpty = current === null || current === undefined || current === '' ||
            (Array.isArray(current) && current.length === 0);
          if (isEmpty && incoming !== null && incoming !== undefined && incoming !== '') {
            existing[field] = incoming;
          }
        }
        if (existing.activitySource === 'search' && item.activitySource === 'google') {
          existing.activity = item.activity;
          existing.activitySource = item.activitySource;
        }
        continue;
      }
      seen.set(key, result.length);
      result.push({ ...item });
    }
  }
  return result;
}

module.exports = { searchGooglePlaces, mergeExternalProfessionals, normalizeText };
