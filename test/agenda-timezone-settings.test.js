const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
const start = source.indexOf('    let reglageFuseauSession = null;');
const end = source.indexOf('    function actualiserSessionPreferencesNotification(', start);
assert.ok(start >= 0 && end > start);

function createSettings() {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      const el = {
        id, disabled: false, hidden: false, open: false, textContent: '', dataset: {},
        children: [], _value: '',
        replaceChildren(...children) { this.children = children; this._value = children[0]?.value || ''; },
        append(child) { this.children.push(child); },
        get value() { return this._value; },
        set value(value) {
          this._value = id === 'settings-agenda-country' || id === 'settings-agenda-zone'
            ? this.children.some(child => child.value === value) ? value : ''
            : value;
        }
      };
      elements.set(id, el);
    }
    return elements.get(id);
  }
  const pending = [];
  const refresh = [];
  const context = {
    document: {
      documentElement: { lang: 'fr' },
      getElementById: element,
      createElement: () => ({ value: '', textContent: '' }),
      querySelector: () => element('personal-save')
    },
    window: { generationLiaisonTranslate: value => value },
    console: { error() {} },
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    planningRequest: (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject })),
    definirMessageFormulaireAgenda: (el, text) => { el.textContent = text; },
    actualiserFuseauAgenda: () => refresh.push('labels'),
    actualiserJourRendezVousSaisi: () => {},
    renderPersonalEventDatePicker: () => {},
    afficherCalendrierAnniversaire: () => { refresh.push('birthday'); },
    chargerCalendrier: () => { refresh.push('calendar'); },
    chargerSyntheseQuotidienne: () => { refresh.push('summary'); },
    chargerHistoriqueQuotidien: () => { refresh.push('history'); },
    chargerProchainRendezVous: () => { refresh.push('next'); },
    chargerRecapitulatifTuteur: () => {},
    effacerResumeLouis: () => { refresh.push('lia'); }
  };
  vm.runInNewContext(`
    let connectedUser = null, calendarLoadId = 0, nextVisitLoadId = 0, calendarDate = '2027-01-01';
    ${source.slice(start, end)}
    globalThis.setUser = user => { actualiserSessionReglageFuseau(user); connectedUser = user; };
    globalThis.getUser = () => connectedUser;
    globalThis.load = chargerReglageFuseauAgenda;
    globalThis.save = enregistrerReglageFuseauAgenda;
    globalThis.changeCountry = modifierPaysFuseauAgenda;
    globalThis.changeZone = modifierZoneFuseauAgenda;
  `, context);
  element('personal-event-datepicker').hidden = true;
  return { context, element, pending, refresh };
}

const countries = [
  { code: 'FR', name: 'France', timeZones: ['Europe/Paris'] },
  { code: 'CA', name: 'Canada', timeZones: ['America/Toronto', 'America/Vancouver'] }
];

function resolveLoad(app, country, timeZone) {
  app.pending.shift().resolve({ countries });
  app.pending.shift().resolve({ country, timeZone });
}

test('settings save refreshes agenda while preserving an unfinished appointment', async () => {
  const app = createSettings();
  app.context.setUser({ id: 'one', role: 'senior', agendaCountry: null, agendaTimeZone: null });
  const loading = app.context.load();
  resolveLoad(app, null, null);
  await loading;
  app.element('settings-agenda-country').value = 'CA';
  app.context.changeCountry();
  app.element('settings-agenda-zone').value = 'America/Toronto';
  app.context.changeZone();
  app.element('personal-event-date').value = '2027-03-01';
  app.element('personal-event-time').value = '10:00';
  app.element('birthday-calendar-details').open = true;
  const saving = app.context.save();
  assert.equal(app.element('personal-save').disabled, true);
  const request = app.pending.shift();
  assert.equal(request.url, '/api/agenda/timezone');
  assert.equal(request.options.body.timeZone, 'America/Toronto');
  request.resolve({ country: 'CA', timeZone: 'America/Toronto' });
  await saving;
  assert.equal(app.context.getUser().agendaTimeZone, 'America/Toronto');
  assert.equal(app.element('personal-event-date').value, '2027-03-01');
  assert.equal(app.element('personal-event-time').value, '10:00');
  assert.match(app.element('personal-event-message').textContent, /Vérifiez/);
  assert.equal(app.element('personal-save').disabled, false);
  assert.deepEqual(app.refresh, ['labels', 'birthday', 'calendar', 'summary', 'history', 'next', 'lia']);
});

test('a late load cannot replace another session and editing survives a refresh', async () => {
  const app = createSettings();
  app.context.setUser({ id: 'one', role: 'senior', agendaCountry: null, agendaTimeZone: null });
  const old = app.context.load();
  app.context.setUser({ id: 'two', role: 'aidant', agendaCountry: null, agendaTimeZone: null });
  resolveLoad(app, 'FR', 'Europe/Paris');
  await old;
  assert.equal(app.context.getUser().agendaTimeZone, null);
  const loading = app.context.load();
  resolveLoad(app, 'FR', 'Europe/Paris');
  await loading;
  app.element('settings-agenda-country').value = 'CA';
  app.context.changeCountry();
  app.element('settings-agenda-zone').value = 'America/Vancouver';
  app.context.changeZone();
  const reload = app.context.load();
  resolveLoad(app, 'FR', 'Europe/Paris');
  await reload;
  assert.equal(app.element('settings-agenda-country').value, 'CA');
  assert.equal(app.element('settings-agenda-zone').value, 'America/Vancouver');
  assert.match(app.element('settings-agenda-timezone-status').textContent, /pas encore enregistrées/);
});

test('uncertain saves require reloading before retrying', async () => {
  const app = createSettings();
  app.context.setUser({ id: 'one', role: 'senior', agendaCountry: null, agendaTimeZone: null });
  const loading = app.context.load();
  resolveLoad(app, null, null);
  await loading;
  app.element('settings-agenda-country').value = 'FR';
  app.context.changeCountry();
  const saving = app.context.save();
  app.pending.shift().reject(new Error('network error'));
  await saving;
  assert.equal(app.element('settings-agenda-timezone-retry').hidden, false);
  assert.equal(app.element('settings-agenda-timezone-save').disabled, true);
  assert.match(app.element('settings-agenda-timezone-status').textContent, /incertain/);
});

test('a late save cannot change another session or leave its appointment button disabled', async () => {
  const app = createSettings();
  app.context.setUser({ id: 'one', role: 'senior', agendaCountry: null, agendaTimeZone: null });
  const loading = app.context.load();
  resolveLoad(app, null, null);
  await loading;
  app.element('settings-agenda-country').value = 'FR';
  app.context.changeCountry();
  const saving = app.context.save();
  assert.equal(app.element('personal-save').disabled, true);
  app.context.setUser({ id: 'two', role: 'senior', agendaCountry: null, agendaTimeZone: null });
  assert.equal(app.element('personal-save').disabled, false);
  app.pending.shift().resolve({ country: 'FR', timeZone: 'Europe/Paris' });
  await saving;
  assert.equal(app.context.getUser().agendaTimeZone, null);
  assert.equal(app.element('settings-agenda-timezone-status').textContent, '');
});
