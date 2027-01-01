const assert = require('node:assert/strict');
const { test } = require('node:test');
const googleCalendar = require('../google-calendar');

test('personal Google authorization verifies scopes and the account associated with the access token', async () => {
  const keys = ['GOOGLE_CALENDAR_CLIENT_ID', 'GOOGLE_CALENDAR_CLIENT_SECRET',
    'GOOGLE_PERSONAL_CALENDAR_REDIRECT_URI', 'GOOGLE_CALENDAR_REDIRECT_URI', 'CALENDAR_TOKEN_ENCRYPTION_KEY'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const previousFetch = global.fetch;
  Object.assign(process.env, {
    GOOGLE_CALENDAR_CLIENT_ID: 'client', GOOGLE_CALENDAR_CLIENT_SECRET: 'secret',
    GOOGLE_PERSONAL_CALENDAR_REDIRECT_URI: 'https://example.test/personal-callback',
    CALENDAR_TOKEN_ENCRYPTION_KEY: 'a'.repeat(64)
  });
  delete process.env.GOOGLE_CALENDAR_REDIRECT_URI;
  const scope = [
    'openid', 'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly'
  ].join(' ');
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    return Response.json(requests.length === 1
      ? { scope, access_token: 'access', refresh_token: 'refresh' }
      : { sub: 'account-123' });
  };
  try {
    const url = new URL(googleCalendar.personalAuthorizationUrl('state'));
    assert.equal(url.searchParams.get('redirect_uri'), 'https://example.test/personal-callback');
    assert.equal(url.searchParams.get('scope'), scope);
    assert.deepEqual(await googleCalendar.exchangePersonalAuthorizationCode('code'),
      { subject: 'account-123', refreshToken: 'refresh' });
    assert.equal(requests[0].options.body.get('redirect_uri'), 'https://example.test/personal-callback');
    assert.equal(requests[1].url, 'https://openidconnect.googleapis.com/v1/userinfo');
    assert.equal(requests[1].options.headers.Authorization, 'Bearer access');
    const encrypted = googleCalendar.encryptRefreshToken('refresh');
    assert.equal(googleCalendar.decryptRefreshToken(encrypted), 'refresh');
    assert.equal(googleCalendar.decryptCalendarSecret(encrypted), 'refresh');
    assert.equal(googleCalendar.decryptRefreshToken(googleCalendar.encryptCalendarSecret('refresh')), 'refresh');
    global.fetch = async () => Response.json({
      scope: 'openid', access_token: 'access', refresh_token: 'refresh'
    });
    await assert.rejects(googleCalendar.exchangePersonalAuthorizationCode('code'), /accès nécessaires/);
    let count = 0;
    global.fetch = async () => Response.json(++count === 1
      ? { scope, access_token: 'access', refresh_token: 'refresh' } : {});
    await assert.rejects(googleCalendar.exchangePersonalAuthorizationCode('code'), /identité/);
  } finally {
    global.fetch = previousFetch;
    keys.forEach(key => {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    });
  }
});

test('personal and professional refreshes require their own configuration independently', async () => {
  const keys = ['GOOGLE_CALENDAR_CLIENT_ID', 'GOOGLE_CALENDAR_CLIENT_SECRET',
    'GOOGLE_PERSONAL_CALENDAR_REDIRECT_URI', 'GOOGLE_CALENDAR_REDIRECT_URI', 'CALENDAR_TOKEN_ENCRYPTION_KEY'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const previousFetch = global.fetch;
  const requests = [];
  Object.assign(process.env, {
    GOOGLE_CALENDAR_CLIENT_ID: 'client', GOOGLE_CALENDAR_CLIENT_SECRET: 'secret',
    GOOGLE_PERSONAL_CALENDAR_REDIRECT_URI: 'https://example.test/personal-callback',
    CALENDAR_TOKEN_ENCRYPTION_KEY: 'a'.repeat(64)
  });
  delete process.env.GOOGLE_CALENDAR_REDIRECT_URI;
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    return Response.json({ access_token: 'fresh-access' });
  };
  try {
    assert.equal(googleCalendar.isPersonalConfigured(), true);
    assert.equal(await googleCalendar.getPersonalAccessToken('personal-refresh'), 'fresh-access');
    assert.equal(requests[0].url, 'https://oauth2.googleapis.com/token');
    assert.equal(requests[0].options.body.get('grant_type'), 'refresh_token');
    assert.equal(requests[0].options.body.get('refresh_token'), 'personal-refresh');
    await assert.rejects(googleCalendar.getAccessToken('professional-refresh'), /configuré/);
    assert.equal(requests.length, 1);

    delete process.env.GOOGLE_PERSONAL_CALENDAR_REDIRECT_URI;
    process.env.GOOGLE_CALENDAR_REDIRECT_URI = 'https://example.test/professional-callback';
    assert.equal(googleCalendar.isPersonalConfigured(), false);
    await assert.rejects(googleCalendar.getPersonalAccessToken('personal-refresh'), /configurée/);
    assert.equal(requests.length, 1);
    assert.equal(await googleCalendar.getAccessToken('professional-refresh'), 'fresh-access');
    assert.equal(requests[1].options.body.get('refresh_token'), 'professional-refresh');
  } finally {
    global.fetch = previousFetch;
    keys.forEach(key => {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    });
  }
});

test('personal Google calendar list includes hidden and read-only calendars across pages', async () => {
  const previousFetch = global.fetch;
  const urls = [];
  const pages = [
    { items: [
      { id: 'one@example.test', summary: 'Premier', primary: true, accessRole: 'owner' },
      { id: 'read-only', summary: 'Famille', accessRole: 'reader' }
    ], nextPageToken: 'next' },
    { items: [{ id: 'hidden', summary: 'Ancien nom', summaryOverride: 'Privé',
      hidden: true, timeZone: 'Europe/Paris', accessRole: 'writer' }] }
  ];
  global.fetch = async url => { urls.push(new URL(url)); return Response.json(pages.shift()); };
  try {
    const result = await googleCalendar.listPersonalCalendars('access');
    assert.deepEqual(result.map(({ id, name, canSync, hidden }) => [id, name, canSync, hidden]), [
      ['one@example.test', 'Premier', true, false],
      ['read-only', 'Famille', false, false],
      ['hidden', 'Privé', true, true]
    ]);
    assert.equal(result[2].timeZone, 'Europe/Paris');
    assert.equal(urls[0].searchParams.get('showHidden'), 'true');
    assert.equal(urls[1].searchParams.get('pageToken'), 'next');
    assert.equal(urls[0].searchParams.has('minAccessRole'), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test('personal Google calendar listing rejects invalid pages and pagination cycles', async () => {
  const previousFetch = global.fetch;
  try {
    for (const response of [
      {}, { items: null }, { items: [{ id: 'missing-role' }] },
      { items: [{ id: 'one', accessRole: 'owner', deleted: true }] },
      { items: [], nextPageToken: '' }
    ]) {
      global.fetch = async () => Response.json(response);
      await assert.rejects(googleCalendar.listPersonalCalendars('access'));
    }
    global.fetch = async () => Response.json({ items: [], nextPageToken: 'loop' });
    await assert.rejects(googleCalendar.listPersonalCalendars('access'), /pagination déjà utilisé/);
    let calls = 0;
    global.fetch = async () => Response.json(++calls === 1
      ? { items: [{ id: 'same', accessRole: 'writer' }], nextPageToken: 'next' }
      : { items: [{ id: 'same', accessRole: 'writer' }] });
    await assert.rejects(googleCalendar.listPersonalCalendars('access'), /dupliqué/);
  } finally {
    global.fetch = previousFetch;
  }
});

test('personal calendar pages preserve full history, recurring events and deleted changes', async () => {
  const previousFetch = global.fetch;
  const requests = [];
  const pages = [
    { items: [{ id: 'old', start: { date: '1999-01-01' } }, { id: 'series', recurrence: ['RRULE:FREQ=WEEKLY'] }],
      nextPageToken: 'next/page' },
    { items: [{ id: 'removed', status: 'cancelled' }], nextSyncToken: 'sync+token' },
    { items: [{ id: 'exception', recurringEventId: 'series' }], nextPageToken: 'change-page' },
    { items: [], nextSyncToken: 'sync2' }
  ];
  global.fetch = async (url, options) => {
    requests.push({ url: new URL(url), options });
    return Response.json(pages.shift());
  };
  try {
    const first = await googleCalendar.listPersonalEventsPage('access', 'user/calendar@example.test');
    const second = await googleCalendar.listPersonalEventsPage('access', 'user/calendar@example.test', {
      pageToken: first.nextPageToken
    });
    const update = await googleCalendar.listPersonalEventsPage('access', 'user/calendar@example.test', {
      syncToken: second.nextSyncToken
    });
    const updateEnd = await googleCalendar.listPersonalEventsPage('access', 'user/calendar@example.test', {
      syncToken: second.nextSyncToken, pageToken: update.nextPageToken
    });
    assert.equal(first.events[0].start.date, '1999-01-01');
    assert.deepEqual(first.events[1].recurrence, ['RRULE:FREQ=WEEKLY']);
    assert.equal(second.events[0].status, 'cancelled');
    assert.equal(update.events[0].recurringEventId, 'series');
    assert.equal(first.nextSyncToken, null);
    assert.equal(second.nextSyncToken, 'sync+token');
    assert.equal(update.nextSyncToken, null);
    assert.equal(updateEnd.nextSyncToken, 'sync2');
    for (const { url, options } of requests) {
      assert.equal(url.pathname, '/calendar/v3/calendars/user%2Fcalendar%40example.test/events');
      assert.equal(url.searchParams.get('singleEvents'), 'false');
      assert.equal(url.searchParams.get('showDeleted'), 'true');
      assert.equal(url.searchParams.get('showHiddenInvitations'), 'true');
      assert.equal(url.searchParams.has('timeMin'), false);
      assert.equal(url.searchParams.has('timeMax'), false);
      assert.equal(options.headers.Authorization, 'Bearer access');
    }
    assert.equal(requests[1].url.searchParams.get('pageToken'), 'next/page');
    assert.equal(requests[2].url.searchParams.get('syncToken'), 'sync+token');
    assert.equal(requests[3].url.searchParams.get('syncToken'), 'sync+token');
    assert.equal(requests[3].url.searchParams.get('pageToken'), 'change-page');
  } finally {
    global.fetch = previousFetch;
  }
});

test('personal calendar pages reject incomplete responses and propagate expired sync tokens', async () => {
  const previousFetch = global.fetch;
  try {
    for (const response of [
      {}, { items: [] }, { items: [], nextPageToken: '' },
      { items: [], nextPageToken: 'next', nextSyncToken: 'sync' }
    ]) {
      global.fetch = async () => Response.json(response);
      await assert.rejects(googleCalendar.listPersonalEventsPage('access', 'primary'), /incomplète ou invalide/);
    }
    global.fetch = async () => ({ ok: false, status: 410 });
    await assert.rejects(googleCalendar.listPersonalEventsPage('access', 'primary', { syncToken: 'expired' }),
      error => error.status === 410);
    await assert.rejects(googleCalendar.listPersonalEventsPage('access', ''), /obligatoire/);
    await assert.rejects(googleCalendar.listPersonalEventsPage('access', 'primary', { pageToken: '' }), /invalide/);
  } finally {
    global.fetch = previousFetch;
  }
});

test('personal calendar staging processes every page before returning the new sync token', async () => {
  const previousFetch = global.fetch;
  const requests = [];
  const saved = [];
  const pages = [
    { items: [{ id: 'old' }], nextPageToken: 'first' },
    { items: [], nextPageToken: 'second' },
    { items: [{ id: 'deleted', status: 'cancelled' }], nextSyncToken: 'new-sync' }
  ];
  global.fetch = async url => {
    requests.push(new URL(url));
    return Response.json(pages.shift());
  };
  try {
    const token = await googleCalendar.stagePersonalEvents('access', 'primary', async events => {
      await Promise.resolve();
      saved.push(events);
    }, { syncToken: 'old-sync' });
    assert.equal(token, 'new-sync');
    assert.deepEqual(saved, [[{ id: 'old' }], [], [{ id: 'deleted', status: 'cancelled' }]]);
    assert.deepEqual(requests.map(url => url.searchParams.get('pageToken')), [null, 'first', 'second']);
    assert.deepEqual(requests.map(url => url.searchParams.get('syncToken')), ['old-sync', 'old-sync', 'old-sync']);
  } finally {
    global.fetch = previousFetch;
  }
});

test('personal calendar staging rejects repeated pages, storage failures and expired tokens', async () => {
  const previousFetch = global.fetch;
  try {
    const pages = [
      { items: [{ id: 'first' }], nextPageToken: 'loop' },
      { items: [{ id: 'duplicate' }], nextPageToken: 'loop' }
    ];
    const staged = [];
    global.fetch = async () => Response.json(pages.shift());
    await assert.rejects(googleCalendar.stagePersonalEvents('access', 'primary', async events => {
      staged.push(events);
    }), /pagination déjà utilisé/);
    assert.deepEqual(staged, [[{ id: 'first' }]]);

    global.fetch = async () => Response.json({ items: [{ id: 'last' }], nextSyncToken: 'new' });
    await assert.rejects(googleCalendar.stagePersonalEvents('access', 'primary', async () => {
      throw new Error('storage failed');
    }), /storage failed/);

    global.fetch = async () => ({ ok: false, status: 410 });
    await assert.rejects(googleCalendar.stagePersonalEvents('access', 'primary', async () => {
      assert.fail('Aucune page ne doit être sauvegardée.');
    }, { syncToken: 'expired' }), error => error.status === 410);
    await assert.rejects(googleCalendar.stagePersonalEvents('access', 'primary', null), /obligatoire/);
  } finally {
    global.fetch = previousFetch;
  }
});

test('personal Google changes use explicit event versions and preserve unrelated fields', async () => {
  const previousFetch = global.fetch;
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url: new URL(url), options });
    if (options.method === 'DELETE') return new Response(null, { status: 204 });
    return Response.json({ id: 'event/id', etag: '"version-2"', description: 'privé',
      attachments: [{ fileUrl: 'https://example.test/attachment' }] });
  };
  try {
    const read = await googleCalendar.getPersonalEvent('access', 'calendar/id', 'event/id');
    assert.equal(read.description, 'privé');
    const changes = {
      summary: 'Nouveau titre',
      start: { date: '2030-01-01' },
      end: { date: '2030-01-02' }
    };
    const updated = await googleCalendar.patchPersonalEvent('access', 'calendar/id', 'event/id', '"version-1"', changes);
    assert.equal(updated.etag, '"version-2"');
    assert.equal(updated.attachments.length, 1);
    const patch = requests[1];
    assert.equal(patch.url.pathname, '/calendar/v3/calendars/calendar%2Fid/events/event%2Fid');
    assert.equal(patch.url.searchParams.get('conferenceDataVersion'), '1');
    assert.equal(patch.url.searchParams.get('supportsAttachments'), 'true');
    assert.equal(patch.url.searchParams.has('sendUpdates'), false);
    assert.equal(patch.options.method, 'PATCH');
    assert.equal(patch.options.headers['If-Match'], '"version-1"');
    assert.deepEqual(JSON.parse(patch.options.body), changes);
    await googleCalendar.deletePersonalEvent('access', 'calendar/id', 'event/id', '"version-2"', { confirmed: true });
    assert.equal(requests[2].options.method, 'DELETE');
    assert.equal(requests[2].options.headers['If-Match'], '"version-2"');
  } finally {
    global.fetch = previousFetch;
  }
});

test('personal Google modifications reject unsafe inputs and surface conflicts without retrying', async () => {
  const previousFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; return { ok: false, status: 412 }; };
  try {
    for (const etag of [undefined, '', '*', 'W/"weak"', '"one", "two"']) {
      await assert.rejects(googleCalendar.patchPersonalEvent('access', 'calendar', 'event', etag, { summary: 'titre' }),
        /version précise/);
      await assert.rejects(googleCalendar.deletePersonalEvent('access', 'calendar', 'event', etag, { confirmed: true }),
        /version précise/);
    }
    await assert.rejects(googleCalendar.deletePersonalEvent('access', 'calendar', 'event', '"v1"'), /confirmée/);
    for (const changes of [{}, { attendees: [] }, { start: {} },
      { start: { date: '2030-01-01', dateTime: '2030-01-01T10:00:00Z' } }]) {
      await assert.rejects(googleCalendar.patchPersonalEvent('access', 'calendar', 'event', '"v1"', changes));
    }
    assert.equal(calls, 0);
    await assert.rejects(googleCalendar.patchPersonalEvent('access', 'calendar', 'event', '"v1"', { summary: 'titre' }),
      error => error.status === 412);
    await assert.rejects(googleCalendar.deletePersonalEvent('access', 'calendar', 'event', '"v1"', { confirmed: true }),
      error => error.status === 412);
    assert.equal(calls, 2);
    global.fetch = async () => ({ ok: false, status: 404 });
    await assert.rejects(googleCalendar.getPersonalEvent('access', 'calendar', 'event'), error => error.status === 404);
    global.fetch = async () => Response.json({ id: 'another-event', etag: '"v2"' });
    await assert.rejects(googleCalendar.getPersonalEvent('access', 'calendar', 'event'), /identité/);
    global.fetch = async () => Response.json({ id: 'event' });
    await assert.rejects(googleCalendar.patchPersonalEvent('access', 'calendar', 'event', '"v1"', { summary: 'titre' }),
      /version précise/);
  } finally {
    global.fetch = previousFetch;
  }
});

test('personal Google creation uses a stable id and checks its private ownership marker', async () => {
  const previousFetch = global.fetch;
  const eventId = 'ab0123456789';
  const syncId = '12345678-1234-4234-8234-123456789abc';
  const details = {
    eventId, syncId, title: 'Rendez-vous',
    start: new Date('2030-01-01T10:00:00Z'), end: new Date('2030-01-01T10:30:00Z')
  };
  const saved = { id: eventId, etag: '"version-1"', status: 'confirmed', visibility: 'private',
    extendedProperties: { private: { generationLiaisonPersonalSyncId: syncId } } };
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url: new URL(url), options });
    return Response.json(saved);
  };
  try {
    assert.deepEqual(await googleCalendar.createPersonalEvent('access', 'calendar/id', details), saved);
    assert.equal(requests[0].url.pathname, '/calendar/v3/calendars/calendar%2Fid/events');
    assert.equal(requests[0].url.searchParams.has('sendUpdates'), false);
    assert.equal(requests[0].options.method, 'POST');
    assert.deepEqual(JSON.parse(requests[0].options.body), {
      id: eventId, summary: 'Rendez-vous', visibility: 'private',
      start: { dateTime: '2030-01-01T10:00:00.000Z' }, end: { dateTime: '2030-01-01T10:30:00.000Z' },
      extendedProperties: { private: { generationLiaisonPersonalSyncId: syncId } }
    });
    assert.deepEqual(googleCalendar.validatePersonalCreatedEvent(saved, eventId, syncId), saved);
    for (const invalid of [
      { ...saved, extendedProperties: { private: {} } },
      { ...saved, visibility: 'public' }, { ...saved, status: 'cancelled' },
      { ...saved, id: 'different' }, { ...saved, etag: undefined }
    ]) {
      assert.throws(() => googleCalendar.validatePersonalCreatedEvent(invalid, eventId, syncId));
    }
    assert.throws(() => googleCalendar.validatePersonalCreatedEvent(saved, eventId, undefined));
    global.fetch = async () => ({ ok: false, status: 409 });
    await assert.rejects(googleCalendar.createPersonalEvent('access', 'calendar/id', details),
      error => error.status === 409);
  } finally {
    global.fetch = previousFetch;
  }
});

test('personal Google creation rejects invalid or unrepresentable events before sending', async () => {
  const previousFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; throw new Error('unexpected request'); };
  const details = {
    eventId: 'ab0123456789', syncId: '12345678-1234-4234-8234-123456789abc', title: 'Titre',
    start: new Date('2030-01-01T10:00:00Z'), end: new Date('2030-01-01T10:30:00Z')
  };
  try {
    for (const invalid of [
      { ...details, eventId: 'invalid-id' }, { ...details, syncId: '' }, { ...details, title: ' ' },
      { ...details, start: new Date('invalid') }, { ...details, end: details.start },
      { ...details, recurrence: ['RRULE:FREQ=DAILY'] }, { ...details, allDay: true }
    ]) {
      await assert.rejects(googleCalendar.createPersonalEvent('access', 'calendar', invalid));
    }
    assert.equal(calls, 0);
  } finally {
    global.fetch = previousFetch;
  }
});

test('lists all overlapping Google event pages and excludes only the moved or transparent events', async () => {
  const previousFetch = global.fetch;
  const urls = [];
  global.fetch = async url => {
    urls.push(new URL(url));
    return Response.json(urls.length === 1
      ? { items: [{ id: 'moved', status: 'confirmed' }, { id: 'free', transparency: 'transparent' }], nextPageToken: 'next' }
      : { items: [{ id: 'other', status: 'confirmed' }] });
  };
  try {
    const start = new Date('2030-01-01T10:00:00Z');
    const end = new Date('2030-01-01T11:00:00Z');
    assert.equal(await googleCalendar.hasOtherBusyEvents('token', start, end, 'moved'), true);
    assert.equal(urls.length, 2);
    assert.equal(urls[0].searchParams.get('singleEvents'), 'true');
    assert.equal(urls[0].searchParams.get('timeMin'), start.toISOString());
    assert.equal(urls[0].searchParams.get('timeMax'), end.toISOString());
    assert.equal(urls[1].searchParams.get('pageToken'), 'next');
    global.fetch = async () => Response.json({ items: [
      { id: 'moved', status: 'confirmed' }, { id: 'free', transparency: 'transparent' },
      { id: 'deleted', status: 'cancelled' }
    ] });
    assert.equal(await googleCalendar.hasOtherBusyEvents('token', start, end, 'moved'), false);
    global.fetch = async () => Response.json({});
    await assert.rejects(googleCalendar.hasOtherBusyEvents('token', start, end, 'moved'));
  } finally {
    global.fetch = previousFetch;
  }
});

test('requests Calendar event and free/busy scopes and encrypts refresh tokens', () => {
  const keys = [
    'GOOGLE_CALENDAR_CLIENT_ID',
    'GOOGLE_CALENDAR_CLIENT_SECRET',
    'GOOGLE_CALENDAR_REDIRECT_URI',
    'CALENDAR_TOKEN_ENCRYPTION_KEY'
  ];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, {
    GOOGLE_CALENDAR_CLIENT_ID: 'test-client-id',
    GOOGLE_CALENDAR_CLIENT_SECRET: 'test-client-secret',
    GOOGLE_CALENDAR_REDIRECT_URI: 'https://example.test/api/calendar/google/callback',
    CALENDAR_TOKEN_ENCRYPTION_KEY: 'a'.repeat(64)
  });

  test('planning events are private and Google updates use an etag precondition', async () => {
    const previousFetch = global.fetch;
    const requests = [];
    global.fetch = async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200, json: async () => ({ id: 'gl12345', etag: '"v1"' }) };
    };
    try {
      const start = new Date('2030-01-01T10:00:00Z');
      const end = new Date('2030-01-01T10:30:00Z');
      await googleCalendar.createPlanningEvent('token', { eventId: 'gl12345', syncId: 'reference', start, end });
      const payload = JSON.parse(requests[0].options.body);
      assert.equal(payload.visibility, 'private');
      assert.equal(payload.summary, 'Rendez-vous — Génération Liaison');
      assert.equal(payload.extendedProperties.private.generationLiaisonSyncId, 'reference');
      assert.equal(payload.description, undefined);
      assert.equal(payload.attendees, undefined);
      await googleCalendar.updatePlanningEvent('token', 'gl12345', '"v1"', { start, end });
      assert.equal(requests[1].options.headers['If-Match'], '"v1"');
    } finally {
      global.fetch = previousFetch;
    }
  });

  test('Google precondition failures are exposed to the synchronization worker', async () => {
    const previousFetch = global.fetch;
    global.fetch = async () => ({ ok: false, status: 412 });
    try {
      await assert.rejects(googleCalendar.updatePlanningEvent('token', 'gl12345', '"v1"', {
        start: new Date('2030-01-01T10:00:00Z'), end: new Date('2030-01-01T10:30:00Z')
      }), error => error.status === 412);
    } finally {
      global.fetch = previousFetch;
    }
  });
  try {
    const authorization = new URL(googleCalendar.authorizationUrl('one-time-state'));
    assert.deepEqual(authorization.searchParams.get('scope').split(' '), [
      'https://www.googleapis.com/auth/calendar.events',
      'https://www.googleapis.com/auth/calendar.freebusy'
    ]);

    const encrypted = googleCalendar.encryptRefreshToken('example-refresh-token');
    assert.notEqual(encrypted, 'example-refresh-token');
    assert.equal(googleCalendar.decryptRefreshToken(encrypted), 'example-refresh-token');
    const tampered = encrypted.split('.');
    tampered[2] = `${tampered[2][0] === 'A' ? 'B' : 'A'}${tampered[2].slice(1)}`;
    assert.throws(
      () => googleCalendar.decryptRefreshToken(tampered.join('.')),
      /Unsupported state|unable to authenticate/i
    );
  } finally {
    keys.forEach(key => {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    });
  }
});
