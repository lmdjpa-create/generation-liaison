const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  stageOutlookEvents, stageOutlookCalendars, readOutlookSeriesChanges, readOutlookException,
  stageOutlookSeriesExceptions, compareOutlookUtcTimes
} = require('../personal-outlook-events');

test('Outlook UTC comparisons retain seven fractional digits without converting the original values', () => {
  for (const [first, second, expected] of [
    ['2025-01-01T10:00:00', '2025-01-01T10:00:00.0000000', 0],
    ['2025-01-01T10:00:00.1', '2025-01-01T10:00:00.1000000', 0],
    ['2025-01-01T10:00:00.1234566', '2025-01-01T10:00:00.1234567', -1],
    ['2025-01-01T10:00:00.9999999', '2025-01-01T10:00:01', -1],
    ['2024-02-29T23:59:59.9999999', '2024-03-01T00:00:00', -1],
    ['2030-01-01T00:00:00', '2029-12-31T23:59:59.9999999', 1]
  ]) {
    assert.equal(compareOutlookUtcTimes(first, second), expected);
    assert.equal(compareOutlookUtcTimes(second, first), expected === 0 ? 0 : -expected);
  }
  for (const invalid of [
    null, '', '0000-01-01T00:00:00', '2025-02-29T00:00:00',
    '2025-01-01T24:00:00', '2025-01-01T10:00:00Z',
    '2025-01-01T10:00:00+00:00', '2025-01-01T10:00:00.12345678'
  ]) {
    assert.throws(() => compareOutlookUtcTimes(invalid, '2025-01-01T10:00:00'), TypeError);
    assert.throws(() => compareOutlookUtcTimes('2025-01-01T10:00:00', invalid), TypeError);
  }
});

test('Outlook event listing stages all pages without a date cutoff and preserves raw events', async () => {
  const previousFetch = global.fetch;
  const calendarId = 'calendar/+id';
  const base = `https://graph.microsoft.com/v1.0/me/calendars/${encodeURIComponent(calendarId)}/events`;
  const next = `${base}?$skiptoken=next%2Fpage`;
  const requests = [];
  const pages = [
    { value: [{ id: 'old', start: { dateTime: '1999-01-01T10:00:00', timeZone: 'UTC' } }],
      '@odata.nextLink': next },
    { value: [], '@odata.nextLink': `${base}?$skip=2` },
    { value: [{ id: 'series', type: 'seriesMaster', recurrence: { pattern: { type: 'weekly' } } }] }
  ];
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    return Response.json(pages.shift());
  };
  const staged = [];
  try {
    await stageOutlookEvents('access', calendarId, async events => staged.push(events));
    assert.deepEqual(requests.map(request => request.url), [base, next, `${base}?$skip=2`]);
    for (const request of requests) {
      assert.equal(request.options.headers.Authorization, 'Bearer access');
      assert.equal(request.options.headers.Prefer, 'IdType="ImmutableId"');
      assert.equal(request.options.redirect, 'error');
      const url = new URL(request.url);
      assert.equal(url.searchParams.has('startDateTime'), false);
      assert.equal(url.searchParams.has('endDateTime'), false);
      assert.equal(url.searchParams.has('$filter'), false);
    }
    assert.equal(staged.length, 3);
    assert.equal(staged[0][0].start.dateTime, '1999-01-01T10:00:00');
    assert.deepEqual(staged[1], []);
    assert.equal(staged[2][0].type, 'seriesMaster');
    assert.equal(staged[2][0].recurrence.pattern.type, 'weekly');
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook pagination rejects links that could leak credentials or narrow the collection', async () => {
  const previousFetch = global.fetch;
  const base = 'https://graph.microsoft.com/v1.0/me/calendars/calendar/events';
  const invalid = [
    'https://example.test/events?$skiptoken=x',
    `https://graph.microsoft.com.evil.test/v1.0/me/calendars/calendar/events?$skiptoken=x`,
    `http://graph.microsoft.com/v1.0/me/calendars/calendar/events?$skiptoken=x`,
    `https://user@graph.microsoft.com/v1.0/me/calendars/calendar/events?$skiptoken=x`,
    'https://graph.microsoft.com/v1.0/me/calendars/other/events?$skiptoken=x',
    `${base}?$skiptoken=x&$filter=subject%20eq%20%27x%27`,
    `${base}?$skiptoken=x&$skiptoken=y`,
    `${base}?$top=10`,
    `${base}?$skiptoken=x#fragment`,
    '',
    null
  ];
  try {
    for (const next of invalid) {
      let calls = 0;
      let staged = false;
      global.fetch = async () => {
        calls++;
        return Response.json({ value: [{ id: 'one' }], '@odata.nextLink': next });
      };
      await assert.rejects(stageOutlookEvents('access', 'calendar', async () => { staged = true; }), /pagination/);
      assert.equal(calls, 1);
      assert.equal(staged, false);
    }
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook listing rejects repeated pages, duplicate events and invalid responses', async () => {
  const previousFetch = global.fetch;
  const next = 'https://graph.microsoft.com/v1.0/me/calendars/calendar/events?$skiptoken=next';
  try {
    let responses = [
      { value: [{ id: 'one' }], '@odata.nextLink': next },
      { value: [{ id: 'two' }], '@odata.nextLink': next }
    ];
    let staged = 0;
    global.fetch = async () => Response.json(responses.shift());
    await assert.rejects(stageOutlookEvents('access', 'calendar', async () => { staged++; }), /déjà utilisé/);
    assert.equal(staged, 1);

    responses = [
      { value: [{ id: 'one' }], '@odata.nextLink': next },
      { value: [{ id: 'one' }] }
    ];
    await assert.rejects(stageOutlookEvents('access', 'calendar', async () => {}), /dupliqué/);
    for (const result of [{}, { value: [null] }, { value: [{ id: ' ' }] },
      { value: [], '@odata.deltaLink': next }]) {
      global.fetch = async () => Response.json(result);
      await assert.rejects(stageOutlookEvents('access', 'calendar', async () => {}));
    }
    global.fetch = async () => ({ status: 429 });
    await assert.rejects(stageOutlookEvents('access', 'calendar', async () => {}), error => error.status === 429);
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook listing propagates storage failures and validates inputs before requests', async () => {
  const previousFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; return Response.json({ value: [{ id: 'one' }] }); };
  try {
    for (const args of [
      ['', 'calendar', async () => {}], ['access\nbad', 'calendar', async () => {}],
      ['access', '..', async () => {}], ['access', '', async () => {}], ['access', 'calendar', null]
    ]) {
      await assert.rejects(stageOutlookEvents(...args), TypeError);
    }
    assert.equal(calls, 0);
    const storageError = new Error('storage failed');
    await assert.rejects(stageOutlookEvents('access', 'calendar', async () => { throw storageError; }),
      error => error === storageError);
    assert.equal(calls, 1);
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook calendars are listed across pages without inferring unknown permissions or exposing owner details', async () => {
  const previousFetch = global.fetch;
  const base = 'https://graph.microsoft.com/v1.0/me/calendars';
  const requests = [];
  const responses = [
    { value: [
      { id: 'own', name: 'Personnel', canEdit: true, canViewPrivateItems: true, isDefaultCalendar: true,
        owner: { address: 'private@example.test' } },
      { id: 'shared', name: 'Partagé', canEdit: false, canViewPrivateItems: false }
    ], '@odata.nextLink': `${base}?$skiptoken=next` },
    { value: [{ id: 'unknown', name: null }] }
  ];
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    return Response.json(responses.shift());
  };
  const pages = [];
  try {
    await stageOutlookCalendars('access', async calendars => pages.push(calendars));
    assert.deepEqual(requests.map(request => request.url), [base, `${base}?$skiptoken=next`]);
    assert.equal(requests[0].options.headers.Authorization, 'Bearer access');
    assert.equal(requests[1].options.redirect, 'error');
    assert.deepEqual(pages, [
      [
        { id: 'own', name: 'Personnel', canEdit: true, canViewPrivateItems: true, isDefaultCalendar: true },
        { id: 'shared', name: 'Partagé', canEdit: false, canViewPrivateItems: false, isDefaultCalendar: null }
      ],
      [{ id: 'unknown', name: null, canEdit: null, canViewPrivateItems: null, isDefaultCalendar: null }]
    ]);
    assert.equal(JSON.stringify(pages).includes('private@example.test'), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook calendar listing rejects untrusted pages and propagates staging errors', async () => {
  const previousFetch = global.fetch;
  const base = 'https://graph.microsoft.com/v1.0/me/calendars';
  let requests = 0;
  try {
    for (const result of [
      { value: [{ id: 'one', name: 'Agenda', canEdit: 'true' }] },
      { value: [{ id: 'one', name: 7 }] },
      { value: [{ id: 'one' }, { id: 'one' }] },
      { value: [], '@odata.nextLink': 'https://evil.example/?$skiptoken=x' },
      { value: [], '@odata.nextLink': `${base}?$filter=canEdit%20eq%20true&$skiptoken=x` }
    ]) {
      global.fetch = async () => { requests++; return Response.json(result); };
      let staged = false;
      await assert.rejects(stageOutlookCalendars('access', async () => { staged = true; }));
      assert.equal(staged, false);
    }
    const before = requests;
    await assert.rejects(stageOutlookCalendars('bad token', async () => {}), TypeError);
    await assert.rejects(stageOutlookCalendars('access', null), TypeError);
    assert.equal(requests, before);
    const failure = new Error('staging failed');
    global.fetch = async () => Response.json({ value: [] });
    await assert.rejects(stageOutlookCalendars('access', async () => { throw failure; }),
      error => error === failure);
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook calendar listing rejects duplicates across pages without staging the invalid page', async () => {
  const previousFetch = global.fetch;
  const base = 'https://graph.microsoft.com/v1.0/me/calendars';
  const responses = [
    { value: [{ id: 'one' }], '@odata.nextLink': `${base}?$skiptoken=next` },
    { value: [{ id: 'one' }] }
  ];
  global.fetch = async () => Response.json(responses.shift());
  const pages = [];
  try {
    await assert.rejects(stageOutlookCalendars('access', async calendars => pages.push(calendars)), /dupliqué/);
    assert.equal(pages.length, 1);
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook series metadata keeps cancelled occurrences distinct from modified exceptions', async () => {
  const previousFetch = global.fetch;
  const calendarId = 'calendar/+id';
  const seriesId = 'series/+id';
  let request;
  global.fetch = async (url, options) => {
    request = { url: new URL(url), options };
    return Response.json({
      id: seriesId, type: 'seriesMaster', changeKey: 'version',
      cancelledOccurrences: ['cancelled-1'],
      exceptionOccurrences: [{ id: 'exception-1', subject: 'Modified' }]
    });
  };
  try {
    const result = await readOutlookSeriesChanges('access', calendarId, seriesId);
    assert.equal(request.url.origin, 'https://graph.microsoft.com');
    assert.equal(request.url.pathname,
      `/v1.0/me/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(seriesId)}`);
    assert.equal(request.url.searchParams.get('$select'),
      'id,type,changeKey,cancelledOccurrences,exceptionOccurrences');
    assert.equal(request.url.searchParams.get('$expand'), 'exceptionOccurrences');
    assert.equal(request.options.headers.Authorization, 'Bearer access');
    assert.equal(request.options.headers.Prefer, 'IdType="ImmutableId"');
    assert.equal(request.options.redirect, 'error');
    assert.deepEqual(result, {
      id: seriesId, changeKey: 'version', cancelledOccurrences: ['cancelled-1'],
      exceptionOccurrences: [{ id: 'exception-1', subject: 'Modified' }]
    });
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook series metadata rejects incomplete, paginated, duplicated or mismatched responses', async () => {
  const previousFetch = global.fetch;
  const valid = { id: 'series', type: 'seriesMaster', changeKey: 'version',
    cancelledOccurrences: [], exceptionOccurrences: [] };
  try {
    for (const result of [
      null, { ...valid, id: 'other' }, { ...valid, type: 'singleInstance' },
      { ...valid, changeKey: '' }, { ...valid, cancelledOccurrences: null },
      { ...valid, exceptionOccurrences: undefined }, { ...valid, '@odata.nextLink': 'next' },
      { ...valid, 'exceptionOccurrences@odata.nextLink': 'next' },
      { ...valid, 'exceptionOccurrences@odata.deltaLink': 'next' },
      { ...valid, cancelledOccurrences: ['one', 'one'] },
      { ...valid, cancelledOccurrences: [' '] },
      { ...valid, exceptionOccurrences: [{ id: 'one' }, { id: 'one' }] },
      { ...valid, exceptionOccurrences: [{ id: 'one', changeKey: null }] },
      { ...valid, exceptionOccurrences: [{ id: 'one', changeKey: ' ' }] },
      { ...valid, exceptionOccurrences: [{ id: 'one', changeKey: 123 }] },
      { ...valid, exceptionOccurrences: [null] }
    ]) {
      global.fetch = async () => Response.json(result);
      await assert.rejects(readOutlookSeriesChanges('access', 'calendar', 'series'));
    }
    let calls = 0;
    global.fetch = async () => { calls++; return { status: 404 }; };
    for (const args of [
      ['', 'calendar', 'series'], ['access\nbad', 'calendar', 'series'],
      ['access', '..', 'series'], ['access', 'calendar', '..']
    ]) {
      await assert.rejects(readOutlookSeriesChanges(...args), TypeError);
    }
    assert.equal(calls, 0);
    await assert.rejects(readOutlookSeriesChanges('access', 'calendar', 'series'),
      error => error.status === 404);
    assert.equal(calls, 1);
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook exception reading preserves original and changed dates and the raw event', async () => {
  const previousFetch = global.fetch;
  const calendarId = 'calendar/+id';
  const seriesId = 'series/+id';
  const exceptionId = 'exception/+id';
  const event = {
    id: exceptionId, type: 'exception', seriesMasterId: seriesId, changeKey: 'version',
    originalStart: '2025-03-30T08:00:00.1234567Z',
    start: { dateTime: '2025-04-01T10:00:00.1234567', timeZone: 'UTC' },
    end: { dateTime: '2025-04-01T11:00:00.1234567', timeZone: 'UTC' },
    body: { contentType: 'text', content: 'Private detail' }, isAllDay: false
  };
  let request;
  global.fetch = async (url, options) => {
    request = { url: new URL(url), options };
    return Response.json(event);
  };
  try {
    const result = await readOutlookException('access', calendarId, seriesId, exceptionId);
    assert.deepEqual(result, event);
    assert.equal(request.url.origin, 'https://graph.microsoft.com');
    assert.equal(request.url.pathname,
      `/v1.0/me/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(exceptionId)}`);
    assert.equal(request.url.search, '');
    assert.equal(request.options.headers.Authorization, 'Bearer access');
    assert.equal(request.options.headers.Prefer, 'IdType="ImmutableId"');
    assert.equal(request.options.redirect, 'error');
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook exception reading rejects mismatches and propagates errors without inferring deletion', async () => {
  const previousFetch = global.fetch;
  const valid = {
    id: 'exception', type: 'exception', seriesMasterId: 'series', changeKey: 'version',
    originalStart: '2025-01-01T10:00:00Z',
    start: { dateTime: '2025-01-01T10:00:00', timeZone: 'UTC' },
    end: { dateTime: '2025-01-01T11:00:00', timeZone: 'UTC' }
  };
  try {
    for (const result of [
      null, { ...valid, id: 'other' }, { ...valid, type: 'occurrence' },
      { ...valid, seriesMasterId: 'other' }, { ...valid, changeKey: '' },
      { ...valid, originalStart: null }, { ...valid, start: null },
      { ...valid, originalStart: '2025-01-01T10:00:00' },
      { ...valid, originalStart: '2025-02-29T10:00:00Z' },
      { ...valid, originalStart: '0000-01-01T10:00:00Z' },
      { ...valid, originalStart: '2025-01-01T10:00:00+00:00' },
      { ...valid, originalStart: '2025-01-01T10:00:00.12345678Z' },
      { ...valid, end: { dateTime: '', timeZone: 'UTC' } },
      { ...valid, end: { dateTime: '2025-01-01T11:00:00', timeZone: '' } },
      { ...valid, end: { dateTime: '2025-01-01T11:00:00', timeZone: 'Europe/Paris' } },
      { ...valid, end: { dateTime: '2025-01-01T11:00:00Z', timeZone: 'UTC' } },
      { ...valid, end: { dateTime: '2025-01-01T24:00:00', timeZone: 'UTC' } },
      { ...valid, end: { dateTime: '2025-02-30T11:00:00', timeZone: 'UTC' } },
      { ...valid, '@odata.nextLink': 'https://example.test/' }
    ]) {
      global.fetch = async () => Response.json(result);
      await assert.rejects(readOutlookException('access', 'calendar', 'series', 'exception'));
    }
    let calls = 0;
    global.fetch = async () => { calls++; return { status: 404 }; };
    for (const args of [
      ['', 'calendar', 'series', 'exception'], ['access\nbad', 'calendar', 'series', 'exception'],
      ['access', '..', 'series', 'exception'], ['access', 'calendar', '..', 'exception'],
      ['access', 'calendar', 'series', '..']
    ]) {
      await assert.rejects(readOutlookException(...args), TypeError);
    }
    assert.equal(calls, 0);
    await assert.rejects(readOutlookException('access', 'calendar', 'series', 'exception'),
      error => error.status === 404);
    assert.equal(calls, 1);
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook series collection stages exceptions and rechecks the series before returning', async () => {
  const previousFetch = global.fetch;
  const master = {
    id: 'series', type: 'seriesMaster', changeKey: 'version',
    cancelledOccurrences: ['cancelled-1', 'cancelled-2'],
    exceptionOccurrences: [{ id: 'one' }, { id: 'two' }]
  };
  const event = id => ({
    id, type: 'exception', seriesMasterId: 'series', changeKey: `version-${id}`,
    originalStart: '2025-01-01T10:00:00Z',
    start: { dateTime: '2025-01-01T10:00:00', timeZone: 'UTC' },
    end: { dateTime: '2025-01-01T11:00:00', timeZone: 'UTC' }
  });
  const results = [
    master, event('one'), event('two'),
    { ...master, cancelledOccurrences: ['cancelled-2', 'cancelled-1'],
      exceptionOccurrences: [{ id: 'two' }, { id: 'one' }] },
    event('one'), event('two'), master
  ];
  const calls = [];
  global.fetch = async url => { calls.push(new URL(url)); return Response.json(results.shift()); };
  const staged = [];
  try {
    const result = await stageOutlookSeriesExceptions('access', 'calendar', 'series', 'version',
      async exception => staged.push(exception));
    assert.deepEqual(staged, [event('one'), event('two')]);
    assert.deepEqual(result, {
      seriesId: 'series', changeKey: 'version',
      cancelledOccurrences: ['cancelled-1', 'cancelled-2'], exceptionCount: 2
    });
    assert.deepEqual(calls.map(url => url.pathname), [
      '/v1.0/me/calendars/calendar/events/series', '/v1.0/me/calendars/calendar/events/one',
      '/v1.0/me/calendars/calendar/events/two', '/v1.0/me/calendars/calendar/events/series',
      '/v1.0/me/calendars/calendar/events/one', '/v1.0/me/calendars/calendar/events/two',
      '/v1.0/me/calendars/calendar/events/series'
    ]);
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook series collection checks exception versions when metadata supplies them', async () => {
  const previousFetch = global.fetch;
  const master = exceptions => ({
    id: 'series', type: 'seriesMaster', changeKey: 'master-version',
    cancelledOccurrences: [], exceptionOccurrences: exceptions
  });
  const event = id => ({
    id, type: 'exception', seriesMasterId: 'series', changeKey: `version-${id}`,
    originalStart: '2025-01-01T10:00:00Z',
    start: { dateTime: '2025-01-01T10:00:00', timeZone: 'UTC' },
    end: { dateTime: '2025-01-01T11:00:00', timeZone: 'UTC' }
  });
  const first = master([{ id: 'one', changeKey: 'version-one' }, { id: 'two' }]);
  const unchanged = master([{ id: 'two' }, { id: 'one', changeKey: 'version-one' }]);
  try {
    let responses = [first, event('one'), event('two'), unchanged, event('one'), event('two'), unchanged];
    global.fetch = async () => Response.json(responses.shift());
    const staged = [];
    await stageOutlookSeriesExceptions('access', 'calendar', 'series', 'master-version',
      async value => staged.push(value));
    assert.deepEqual(staged, [event('one'), event('two')]);

    responses = [first, { ...event('one'), changeKey: 'new-version' }];
    global.fetch = async () => Response.json(responses.shift());
    let count = 0;
    await assert.rejects(stageOutlookSeriesExceptions('access', 'calendar', 'series', 'master-version',
      async () => { count++; }), /exception Outlook a changé/);
    assert.equal(count, 0);

    for (const after of [
      master([{ id: 'one', changeKey: 'new-version' }, { id: 'two' }]),
      master([{ id: 'one' }, { id: 'two' }]),
      master([{ id: 'one', changeKey: 'version-one' }, { id: 'two', changeKey: 'version-two' }])
    ]) {
      responses = [first, event('one'), event('two'), after];
      global.fetch = async () => Response.json(responses.shift());
      count = 0;
      await assert.rejects(stageOutlookSeriesExceptions('access', 'calendar', 'series', 'master-version',
        async () => { count++; }), /série Outlook a changé pendant sa collecte/);
      assert.equal(count, 2);
    }
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook series collection rejects changes during exception revalidation', async () => {
  const previousFetch = global.fetch;
  const master = {
    id: 'series', type: 'seriesMaster', changeKey: 'version',
    cancelledOccurrences: [], exceptionOccurrences: [{ id: 'one' }]
  };
  const event = {
    id: 'one', type: 'exception', seriesMasterId: 'series', changeKey: 'event-version',
    originalStart: '2025-01-01T10:00:00Z',
    start: { dateTime: '2025-01-01T10:00:00', timeZone: 'UTC' },
    end: { dateTime: '2025-01-01T11:00:00', timeZone: 'UTC' }
  };
  try {
    for (const finalRead of [
      { ...event, changeKey: 'changed' },
      { status: 404 }
    ]) {
      const responses = [master, event, master, finalRead];
      global.fetch = async () => {
        const value = responses.shift();
        return value.status === 404 ? value : Response.json(value);
      };
      const staged = [];
      await assert.rejects(stageOutlookSeriesExceptions('access', 'calendar', 'series', 'version',
        async item => staged.push(item)), error =>
        finalRead.status === 404 ? error.status === 404 : /exception Outlook a changé/.test(error.message));
      assert.deepEqual(staged, [event]);
    }
    const responses = [master, event, master, event, { ...master, changeKey: 'new-version' }];
    global.fetch = async () => Response.json(responses.shift());
    await assert.rejects(stageOutlookSeriesExceptions('access', 'calendar', 'series', 'version', async () => {}),
      /série Outlook a changé pendant sa collecte/);
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook series collection stops on stale, changed, or failed observations', async () => {
  const previousFetch = global.fetch;
  const master = {
    id: 'series', type: 'seriesMaster', changeKey: 'version',
    cancelledOccurrences: ['cancelled'], exceptionOccurrences: [{ id: 'one' }]
  };
  const exception = {
    id: 'one', type: 'exception', seriesMasterId: 'series', changeKey: 'one-version',
    originalStart: '2025-01-01T10:00:00Z',
    start: { dateTime: '2025-01-01T10:00:00', timeZone: 'UTC' },
    end: { dateTime: '2025-01-01T11:00:00', timeZone: 'UTC' }
  };
  try {
    let calls = 0;
    global.fetch = async () => { calls++; return Response.json(master); };
    for (const args of [
      ['', 'calendar', 'series', 'version', async () => {}],
      ['access', '..', 'series', 'version', async () => {}],
      ['access', 'calendar', '..', 'version', async () => {}],
      ['access', 'calendar', 'series', '', async () => {}],
      ['access', 'calendar', 'series', 'version', null]
    ]) await assert.rejects(stageOutlookSeriesExceptions(...args), TypeError);
    assert.equal(calls, 0);
    await assert.rejects(stageOutlookSeriesExceptions('access', 'calendar', 'series', 'old', async () => {}),
      /depuis sa collecte/);
    assert.equal(calls, 1);
    for (const after of [
      { ...master, changeKey: 'new-version' },
      { ...master, cancelledOccurrences: [] },
      { ...master, exceptionOccurrences: [{ id: 'other' }] }
    ]) {
      const responses = [master, exception, after];
      global.fetch = async () => Response.json(responses.shift());
      const staged = [];
      await assert.rejects(stageOutlookSeriesExceptions('access', 'calendar', 'series', 'version',
        async item => staged.push(item)), /pendant sa collecte/);
      assert.deepEqual(staged, [exception]);
    }
    const failure = new Error('temporary storage failed');
    let responses = [master, exception];
    global.fetch = async () => Response.json(responses.shift());
    await assert.rejects(stageOutlookSeriesExceptions('access', 'calendar', 'series', 'version',
      async () => { throw failure; }), error => error === failure);
    assert.equal(responses.length, 0);
    responses = [master];
    global.fetch = async () => responses.length ? Response.json(responses.shift()) : { status: 404 };
    await assert.rejects(stageOutlookSeriesExceptions('access', 'calendar', 'series', 'version', async () => {}),
      error => error.status === 404);
  } finally {
    global.fetch = previousFetch;
  }
});

test('Outlook series collection checks the master twice even when there are no exceptions', async () => {
  const previousFetch = global.fetch;
  const master = { id: 'series', type: 'seriesMaster', changeKey: 'version',
    cancelledOccurrences: [], exceptionOccurrences: [] };
  let calls = 0;
  global.fetch = async () => { calls++; return Response.json(master); };
  try {
    const result = await stageOutlookSeriesExceptions('access', 'calendar', 'series', 'version',
      async () => { throw new Error('No exception should be staged'); });
    assert.deepEqual(result, { seriesId: 'series', changeKey: 'version', cancelledOccurrences: [], exceptionCount: 0 });
    assert.equal(calls, 2);
  } finally {
    global.fetch = previousFetch;
  }
});
