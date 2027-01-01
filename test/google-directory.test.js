const assert = require('node:assert/strict');
const { test } = require('node:test');

const { searchGooglePlaces, mergeExternalProfessionals } = require('../google-directory');

test('Google Places search builds a location-biased request and marks results unverified', async () => {
  let captured;
  const places = await searchGooglePlaces({
    apiKey: 'test-key',
    query: 'coiffeur',
    city: 'Lyon',
    postalCode: '69001',
    latitude: 45.764,
    longitude: 4.8357,
    radiusKm: 25,
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return {
        ok: true,
        json: async () => ({
          places: [{
            id: 'place-1',
            displayName: { text: 'Salon Exemple' },
            formattedAddress: '10 rue Exemple, 69001 Lyon',
            addressComponents: [{ longText: 'Lyon', types: ['locality', 'political'] }],
            nationalPhoneNumber: '04 00 00 00 00',
            websiteUri: 'https://example.test',
            primaryTypeDisplayName: { text: 'Salon de coiffure' },
            regularOpeningHours: { weekdayDescriptions: ['Monday: 9:00 AM–5:00 PM'] },
            currentOpeningHours: { openNow: false },
            businessStatus: 'OPERATIONAL',
            googleMapsUri: 'https://maps.google.test/place-1'
          }]
        })
      };
    },
    languageCode: 'en'
  });
  assert.match(captured.url, /places:searchText/);
  assert.equal(captured.options.headers['X-Goog-Api-Key'], 'test-key');
  assert.equal(JSON.parse(captured.options.body).textQuery, 'coiffeur Lyon 69001');
  assert.equal(JSON.parse(captured.options.body).locationBias.circle.radius, 25000);
  assert.equal(JSON.parse(captured.options.body).languageCode, 'en');
  assert.match(captured.options.headers['X-Goog-FieldMask'], /places\.regularOpeningHours\.weekdayDescriptions/);
  assert.match(captured.options.headers['X-Goog-FieldMask'], /places\.addressComponents/);
  assert.equal(places[0].source, 'google');
  assert.equal(places[0].verified, false);
  assert.equal(places[0].external, true);
  assert.equal(places[0].activity, 'Salon de coiffure');
  assert.equal(places[0].phone, '04 00 00 00 00');
  assert.equal(places[0].city, 'Lyon');
  assert.equal(places[0].website, 'https://example.test');
  assert.deepEqual(places[0].openingHours, ['Monday: 9:00 AM–5:00 PM']);
  assert.equal(places[0].openNow, false);
  assert.equal(places[0].businessStatus, 'OPERATIONAL');
  assert.equal(places[0].mapsUrl, 'https://maps.google.test/place-1');
});

test('Google Places search is skipped without a key', async () => {
  const places = await searchGooglePlaces({
    apiKey: '',
    query: 'coiffeur',
    fetchImpl: async () => { throw new Error('Must not fetch'); }
  });
  assert.deepEqual(places, []);
});

test('Google Places results are deduplicated with SIRENE and external results', () => {
  const merged = mergeExternalProfessionals([[
    {
      name: 'Salon Exemple', address: '10 rue Exemple, 69001 Lyon', source: 'sirene',
      activity: 'coiffeur', activitySource: 'search', phone: null, openingHours: [], city: 'Lyon'
    }
  ], [
    {
      name: 'Salon Exemple', address: '10 rue Exemple, 69001 Lyon', source: 'google',
      activity: 'Salon de coiffure', activitySource: 'google',
      phone: '04 00 00 00 00', city: 'Lyon', openingHours: ['Monday: 9:00 AM–5:00 PM'],
      mapsUrl: 'https://maps.google.test/place-1'
    },
    { name: 'Autre Salon', address: '20 rue Autre, 69002 Lyon', source: 'google' }
  ]]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].source, 'sirene');
  assert.equal(merged[0].activity, 'Salon de coiffure');
  assert.equal(merged[0].phone, '04 00 00 00 00');
  assert.equal(merged[0].city, 'Lyon');
  assert.deepEqual(merged[0].openingHours, ['Monday: 9:00 AM–5:00 PM']);
  assert.equal(merged[0].mapsUrl, 'https://maps.google.test/place-1');
  assert.deepEqual(merged[0].sources, ['sirene', 'google']);
  assert.equal(merged[1].source, 'google');
});
