const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');

const source = fs.readFileSync(path.join(__dirname, '..', 'notification-delivery.js'), 'utf8');

test('late push provider failures cannot remove a replacement registration', async () => {
  const db = new PGlite();
  await db.query('CREATE TABLE app_users (id UUID PRIMARY KEY, is_active BOOLEAN)');
  await db.query('CREATE TABLE app_sessions (token_hash TEXT PRIMARY KEY, user_id UUID, expires_at TIMESTAMPTZ)');
  await db.query('CREATE TABLE app_push_subscriptions (id UUID PRIMARY KEY, user_id UUID, platform TEXT, token TEXT, session_token_hash TEXT)');
  const userId = '00000000-0000-4000-8000-000000000003';
  await db.query('INSERT INTO app_users VALUES ($1, true)', [userId]);
  try {
    for (const platform of ['android', 'web']) {
      for (const replaced of [false, true]) {
        await db.query('DELETE FROM app_push_subscriptions');
        const oldId = '00000000-0000-4000-8000-000000000001';
        const newId = '00000000-0000-4000-8000-000000000002';
        const token = platform === 'web' ? JSON.stringify({ endpoint: 'https://push.example.test/device' }) : 'native-token';
        await db.query('INSERT INTO app_push_subscriptions (id, user_id, platform, token) VALUES ($1, $2, $3, $4)', [oldId, userId, platform, token]);
        let finish, started;
        const providerStarted = new Promise(resolve => { started = resolve; });
        const pending = new Promise(resolve => { finish = resolve; });
        const mocks = {
          'firebase-admin/app': { applicationDefault: () => ({}), getApps: () => [{}] },
          'firebase-admin/messaging': { getMessaging: () => ({ sendEachForMulticast: () => { started(); return pending; } }) },
          'web-push': { setVapidDetails() {}, sendNotification: async () => { started(); await pending; throw { statusCode: 410 }; } },
          twilio: {}, resend: {}
        };
        const context = {
          require: name => mocks[name],
          process: { env: { WEB_PUSH_PUBLIC_KEY: 'test', WEB_PUSH_PRIVATE_KEY: 'test', WEB_PUSH_SUBJECT: 'mailto:test@example.test' } },
          module: { exports: {} }, URL, console
        };
        vm.runInNewContext(`${source}\nglobalThis.testSendPush = sendPush;`, context);
        const sending = context.testSendPush({
          user_id: userId, notification_id: 'notification', subscriptions: [{ id: oldId, platform, token }], pool: db
        });
        const checked = platform === 'android' ? assert.rejects(sending, /FCM/) : sending;
        await providerStarted;
        if (replaced) await db.query('UPDATE app_push_subscriptions SET id = $1 WHERE id = $2', [newId, oldId]);
        finish({ responses: [{ success: false, error: { code: 'messaging/registration-token-not-registered' } }], failureCount: 1 });
        await checked;
        const { rows } = await db.query('SELECT id FROM app_push_subscriptions');
        assert.deepEqual(rows.map(row => row.id), replaced ? [newId] : []);
      }
    }
  } finally {
    await db.close();
  }
});

test('push delivery skips registrations changed before each provider request', async () => {
  const db = new PGlite();
  await db.query('CREATE TABLE app_users (id UUID PRIMARY KEY, is_active BOOLEAN)');
  await db.query('CREATE TABLE app_sessions (token_hash TEXT PRIMARY KEY, user_id UUID, expires_at TIMESTAMPTZ)');
  await db.query('CREATE TABLE app_push_subscriptions (id UUID PRIMARY KEY, user_id UUID, session_token_hash TEXT)');
  const userId = '00000000-0000-4000-8000-000000000010';
  const firstId = '00000000-0000-4000-8000-000000000011';
  const secondId = '00000000-0000-4000-8000-000000000012';
  const webId = '00000000-0000-4000-8000-000000000013';
  const newId = '00000000-0000-4000-8000-000000000014';
  try {
    await db.query('INSERT INTO app_users VALUES ($1, true)', [userId]);
    for (const id of [firstId, secondId, webId]) {
      await db.query('INSERT INTO app_push_subscriptions (id, user_id) VALUES ($1, $2)', [id, userId]);
    }
    let finish, started;
    const pending = new Promise(resolve => { finish = resolve; });
    const providerStarted = new Promise(resolve => { started = resolve; });
    const sent = [];
    const mocks = {
      'firebase-admin/app': { applicationDefault: () => ({}), getApps: () => [{}] },
      'firebase-admin/messaging': { getMessaging: () => ({ sendEachForMulticast: payload => {
        sent.push(Array.from(payload.tokens)); started(); return pending;
      } }) },
      'web-push': { setVapidDetails() {}, sendNotification: async () => { throw new Error('stale web subscription sent'); } },
      twilio: {}, resend: {}
    };
    const context = {
      require: name => mocks[name],
      process: { env: { WEB_PUSH_PUBLIC_KEY: 'test', WEB_PUSH_PRIVATE_KEY: 'test', WEB_PUSH_SUBJECT: 'mailto:test@example.test' } },
      module: { exports: {} }, URL, console
    };
    vm.runInNewContext(`${source}\nglobalThis.testSendPush = sendPush;`, context);
    const subscriptions = [
      { id: firstId, platform: 'android', language: 'fr', token: 'first' },
      { id: secondId, platform: 'android', language: 'en', token: 'second' },
      { id: webId, platform: 'web', token: JSON.stringify({ endpoint: 'https://push.example.test/device' }) }
    ];
    const delivery = { user_id: userId, notification_id: 'notification', subscriptions, pool: db };
    const sending = context.testSendPush(delivery);
    await providerStarted;
    await db.query('UPDATE app_push_subscriptions SET id = $1 WHERE id = $2', [newId, secondId]);
    await db.query('DELETE FROM app_push_subscriptions WHERE id = $1', [webId]);
    finish({ responses: [{ success: true }], failureCount: 0 });
    assert.equal(await sending, true);
    assert.deepEqual(sent, [['first']]);

    await db.query("INSERT INTO app_sessions VALUES ('session', $1, CURRENT_TIMESTAMP - INTERVAL '1 second')", [userId]);
    await db.query("UPDATE app_push_subscriptions SET session_token_hash = 'session' WHERE id = $1", [firstId]);
    assert.equal(await context.testSendPush(delivery), false);
    assert.deepEqual(sent, [['first']]);

    await db.query("UPDATE app_sessions SET expires_at = CURRENT_TIMESTAMP + INTERVAL '1 hour' WHERE token_hash = 'session'");
    assert.equal(await context.testSendPush(delivery), true);
    assert.deepEqual(sent, [['first'], ['first']]);

    await db.query('UPDATE app_push_subscriptions SET session_token_hash = NULL WHERE id = $1', [firstId]);
    assert.equal(await context.testSendPush(delivery), true);
    assert.deepEqual(sent, [['first'], ['first'], ['first']]);

    await db.query('UPDATE app_users SET is_active = false WHERE id = $1', [userId]);
    assert.equal(await context.testSendPush(delivery), false);
    assert.deepEqual(sent, [['first'], ['first'], ['first']]);
  } finally {
    await db.close();
  }
});

test('lost-person push stops between providers when consent or access is withdrawn', async () => {
  let allowed = true;
  let enabled = true;
  const sent = [];
  const mocks = {
    'firebase-admin/app': { applicationDefault: () => ({}), getApps: () => [{}] },
    'firebase-admin/messaging': { getMessaging: () => ({ sendEachForMulticast: async message => {
      sent.push(Array.from(message.tokens));
      allowed = false;
      return { responses: [{ success: true }], failureCount: 0 };
    } }) },
    'web-push': { setVapidDetails() {}, sendNotification: async () => { throw new Error('stale push sent'); } },
    './lost-person-feature': { get LOST_PERSON_REAL_FEATURE_ENABLED() { return enabled; } },
    './lost-person-store': { mayNotifyLostPerson: async () => allowed },
    twilio: {}, resend: {}
  };
  const context = {
    require: name => mocks[name],
    process: { env: { WEB_PUSH_PUBLIC_KEY: 'test', WEB_PUSH_PRIVATE_KEY: 'test', WEB_PUSH_SUBJECT: 'mailto:test@example.test' } },
    module: { exports: {} }, URL, console
  };
  vm.runInNewContext(`${source}\nglobalThis.testSendPush = sendPush;`, context);
  const subscriptions = [
    { id: 'fr', platform: 'android', language: 'fr', token: 'first' },
    { id: 'en', platform: 'android', language: 'en', token: 'second' },
    { id: 'web', platform: 'web', token: JSON.stringify({ endpoint: 'https://push.example.test/device' }) }
  ];
  const delivery = {
    user_id: 'user', entity_id: 'event', notification_id: 'notice',
    notification_type: 'lost_person_request', subscriptions,
    pool: { query: async (sql, params) => ({ rows: params[1].map(id => ({ id })) }) }
  };
  assert.equal(await context.testSendPush(delivery), true);
  assert.deepEqual(sent, [['first']]);
  assert.equal(await context.testSendPush(delivery), false);
  allowed = true;
  enabled = false;
  assert.equal(await context.testSendPush(delivery), false);
  assert.deepEqual(sent, [['first']]);
});

test('lost-person SMS and email are suppressed when the search is no longer authorized', async () => {
  let allowed = false;
  const sent = [];
  const mocks = {
    'firebase-admin/app': {}, 'firebase-admin/messaging': {}, 'web-push': {},
    './lost-person-feature': { LOST_PERSON_REAL_FEATURE_ENABLED: true },
    './lost-person-store': { mayNotifyLostPerson: async () => allowed },
    twilio: () => ({ messages: { create: async () => { sent.push('sms'); } } }),
    resend: { Resend: class { constructor() { this.emails = { send: async () => { sent.push('email'); return { data: { id: 'mail-id' } }; } }; } } }
  };
  const context = {
    require: name => mocks[name],
    process: { env: {
      TWILIO_ACCOUNT_SID: 'test', TWILIO_AUTH_TOKEN: 'test', TWILIO_FROM_NUMBER: '+33123456789',
      RESEND_API_KEY: 'test', NOTIFICATIONS_FROM_EMAIL: 'notifications@example.test',
      PUBLIC_APP_URL: 'https://example.test'
    } },
    module: { exports: {} }, URL, console
  };
  vm.runInNewContext(`${source}\nglobalThis.testDeliver = deliver;`, context);
  const delivery = {
    user_id: 'user', entity_id: 'event', notification_id: 'notice', notification_type: 'lost_person_request',
    pool: { query: async () => ({ rows: [{
      email: 'person@example.test', notification_phone: '+33622222222',
      email_notifications_enabled: true, sms_notifications_enabled: true
    }] }) }
  };
  for (const channel of ['sms', 'email']) {
    assert.equal(await context.testDeliver({ ...delivery, channel }), false);
  }
  assert.deepEqual(sent, []);
  allowed = true;
  for (const channel of ['sms', 'email']) {
    assert.equal(await context.testDeliver({ ...delivery, channel }), true);
  }
  assert.deepEqual(sent, ['sms', 'email']);
});

test('SMS and email use current account consent and destination before sending', async () => {
  const db = new PGlite();
  await db.query(`CREATE TABLE app_users (
    id UUID PRIMARY KEY, is_active BOOLEAN, email TEXT, notification_phone TEXT,
    email_notifications_enabled BOOLEAN, sms_notifications_enabled BOOLEAN
  )`);
  const userId = '00000000-0000-4000-8000-000000000020';
  const sent = { sms: [], email: [] };
  try {
    await db.query(
      'INSERT INTO app_users VALUES ($1, true, $2, $3, true, true)',
      [userId, 'new@example.test', '+33622222222']
    );
    const mocks = {
      'firebase-admin/app': {}, 'firebase-admin/messaging': {}, 'web-push': {},
      twilio: () => ({ messages: { create: async message => sent.sms.push(message) } }),
      resend: { Resend: class { constructor() { this.emails = { send: async message => { sent.email.push(message); return { data: { id: 'mail-id' } }; } }; } } }
    };
    const context = {
      require: name => mocks[name],
      process: { env: {
        TWILIO_ACCOUNT_SID: 'test', TWILIO_AUTH_TOKEN: 'test', TWILIO_FROM_NUMBER: '+33123456789',
        RESEND_API_KEY: 'test', NOTIFICATIONS_FROM_EMAIL: 'notifications@example.test',
        PUBLIC_APP_URL: 'https://example.test'
      } },
      module: { exports: {} }, URL, console
    };
    vm.runInNewContext(`${source}\nglobalThis.testDeliver = deliver;`, context);
    const delivery = {
      user_id: userId, notification_id: 'notification', pool: db,
      email: 'old@example.test', phone: '+33611111111', email_enabled: true, sms_enabled: true
    };
    for (const channel of ['sms', 'email']) {
      assert.equal(await context.testDeliver({ ...delivery, channel }), true);
    }
    assert.equal(sent.sms[0].to, '+33622222222');
    assert.equal(sent.email[0].to, 'new@example.test');
    await db.query('UPDATE app_users SET email_notifications_enabled = false, sms_notifications_enabled = false WHERE id = $1', [userId]);
    for (const channel of ['sms', 'email']) {
      assert.equal(await context.testDeliver({ ...delivery, channel }), false);
    }
    await db.query('UPDATE app_users SET email = NULL, notification_phone = NULL, email_notifications_enabled = true, sms_notifications_enabled = true WHERE id = $1', [userId]);
    for (const channel of ['sms', 'email']) {
      assert.equal(await context.testDeliver({ ...delivery, channel }), false);
    }
    await db.query(
      'UPDATE app_users SET is_active = false, email = $2, notification_phone = $3 WHERE id = $1',
      [userId, 'new@example.test', '+33622222222']
    );
    for (const channel of ['sms', 'email']) {
      assert.equal(await context.testDeliver({ ...delivery, channel }), false);
      await assert.rejects(context.testDeliver({ ...delivery, channel, pool: {
        query: async () => { throw new Error('database unavailable'); }
      } }), /database unavailable/);
    }
    assert.equal(sent.sms.length, 1);
    assert.equal(sent.email.length, 1);
  } finally {
    await db.close();
  }
});

test('tablet emails contain the confirmed tracking, use idempotency, and reject unacknowledged delivery', async () => {
  const sent = [];
  let response = { data: { id: 'mail-test' } };
  const mocks = {
    'firebase-admin/app': {}, 'firebase-admin/messaging': {}, 'web-push': {}, twilio: {},
    resend: { Resend: class { constructor() {
      this.emails = { send: async (payload, options) => { sent.push({ payload, options }); return response; } };
    } } }
  };
  const context = { require: name => mocks[name], process: { env: {
    RESEND_API_KEY: 'test', NOTIFICATIONS_FROM_EMAIL: 'sender@example.test'
  } }, module: { exports: {} }, URL, console, AbortSignal };
  vm.runInNewContext(source, context);
  const send = context.module.exports.sendTabletStatusEmail;
  const details = { name: 'Personne test', status: 'shipped', shippedOn: '2020-01-02', idempotencyKey: 'tablet-revision-test' };
  await send('person@example.test', details);
  assert.equal(sent[0].payload.to, 'person@example.test');
  assert.match(sent[0].payload.subject, /Envoi validé/);
  assert.match(sent[0].payload.text, /2020-01-02/);
  assert.equal(sent[0].options.idempotencyKey, details.idempotencyKey);
  response = { error: { message: 'mail failure' } };
  await assert.rejects(send('person@example.test', details), /mail failure/);
  response = {};
  await assert.rejects(send('person@example.test', details), /confirmé la prise en charge/);
  await assert.rejects(send('person@example.test', { ...details, status: 'unknown' }), /Statut de tablette invalide/);
  assert.equal(sent.length, 3);
});

test('establishment invitation explains that the recipient chooses the role and creates the account', async () => {
  const sent = [];
  const mocks = {
    'firebase-admin/app': {}, 'firebase-admin/messaging': {}, 'web-push': {}, twilio: {},
    resend: { Resend: class { constructor() { this.emails = { send: async payload => { sent.push(payload); return {}; } }; } } }
  };
  const context = {
    require: name => mocks[name],
    process: { env: { RESEND_API_KEY: 'test', NOTIFICATIONS_FROM_EMAIL: 'sender@example.test' } },
    module: { exports: {} }, URL, console
  };
  vm.runInNewContext(source, context);
  await context.module.exports.sendRegistrationInvitation('company@example.test', 'https://example.test/app-mobile.html#inscription', 'establishment');
  assert.match(sent[0].text, /Entreprise \/ résidence/);
  assert.match(sent[0].text, /ne crée pas de compte et ne donne aucun accès/);
  assert.match(sent[0].text, /#inscription/);
  await context.module.exports.sendAdministrativeActivation('person@example.test', 'https://example.test/reset-password.html#token');
  assert.equal(sent[1].to, 'person@example.test');
  assert.match(sent[1].text, /choisissez votre mot de passe et acceptez les conditions/);
  assert.match(sent[1].text, /15 minutes/);
  assert.match(sent[1].text, /Mot de passe oublié/);
});

async function deliverSms(enabled, reminderStillValid = null, reminderType = 'task_reminder') {
  const sends = [];
  const updates = [];
  let tick;
  const env = {
    TWILIO_ACCOUNT_SID: 'test', TWILIO_AUTH_TOKEN: 'test', TWILIO_FROM_NUMBER: '+33123456789',
    PUBLIC_APP_URL: 'https://example.test'
  };
  const row = {
    id: 'delivery', notification_id: 'notification-id', user_id: 'user',
    channel: 'sms', attempts: 0, title: 'Nouveau message',
    notification_phone: '+33612345678', sms_notifications_enabled: enabled
  };
  if (reminderStillValid !== null) {
    row.notification_type = reminderType;
    row.entity_id = 'task';
  }
  let claimed = false;
  const pool = {
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('SELECT delivery.id')) {
            if (claimed) return { rows: [] };
            claimed = true;
            return { rows: [row] };
          }
          return { rows: [] };
        },
        release() {}
      };
    },
    async query(sql, params) {
      if (sql.includes('FROM app_shared_tasks task')) {
        return { rows: reminderStillValid ? [{}] : [] };
      }
      if (sql.includes('FROM app_personal_events event')) {
        return { rows: reminderStillValid ? [{}] : [] };
      }
      if (sql.includes('FROM app_users WHERE')) {
        return { rows: [{ notification_phone: '+33612345678', sms_notifications_enabled: enabled }] };
      }
      updates.push(params);
      return { rows: [] };
    }
  };
  const mocks = {
    'firebase-admin/app': {},
    'firebase-admin/messaging': {},
    'web-push': {},
    twilio: () => ({ messages: { create: async message => sends.push(message) } }),
    resend: {}
  };
  const context = {
    require: name => mocks[name],
    process: { env },
    module: { exports: {} },
    URL,
    console,
    setInterval: callback => { tick = callback; return { unref() {} }; }
  };
  vm.runInNewContext(source, context);
  context.module.exports.startDeliveryWorker(pool);
  await tick();
  return { sends, updates };
}

test('SMS notification uses an authenticated app link without including the message content', async () => {
  const { sends, updates } = await deliverSms(true);
  assert.equal(sends.length, 1);
  assert.match(sends[0].body, /https:\/\/example\.test\/app-mobile\.html\?notification=notification-id/);
  assert.match(sends[0].body, /Connectez-vous/);
  assert.equal(updates[0][1], 'sent');
});

test('SMS is not sent when the recipient has not opted in', async () => {
  const { sends, updates } = await deliverSms(false);
  assert.equal(sends.length, 0);
  assert.equal(updates[0][1], 'skipped');
});

test('queued task reminders are skipped after access or eligibility changes', async () => {
  const { sends, updates } = await deliverSms(true, false);
  assert.equal(sends.length, 0);
  assert.equal(updates[0][1], 'skipped');
});

test('queued professional task notifications respect current eligibility and SMS consent', async () => {
  const eligible = await deliverSms(true, true, 'task_assignment');
  assert.equal(eligible.sends.length, 1);
  assert.doesNotMatch(eligible.sends[0].body, /task|senior/i);
  assert.equal(eligible.updates[0][1], 'sent');
  const revoked = await deliverSms(true, false, 'task_assignment');
  assert.equal(revoked.sends.length, 0);
  assert.equal(revoked.updates[0][1], 'skipped');
  const disabled = await deliverSms(false, true, 'task_assignment');
  assert.equal(disabled.sends.length, 0);
  assert.equal(disabled.updates[0][1], 'skipped');
});

test('queued birthday reminders are skipped after deletion', async () => {
  const { sends, updates } = await deliverSms(true, false, 'birthday_reminder');
  assert.equal(sends.length, 0);
  assert.equal(updates[0][1], 'skipped');
});

test('queued agenda reminders are private and skipped when no longer eligible', async () => {
  const eligible = await deliverSms(true, true, 'agenda_reminder');
  assert.equal(eligible.sends.length, 1);
  assert.doesNotMatch(eligible.sends[0].body, /task|rendez-vous privé/u);
  const revoked = await deliverSms(true, false, 'agenda_reminder');
  assert.equal(revoked.sends.length, 0);
  assert.equal(revoked.updates[0][1], 'skipped');
});

test('external notifications use fixed text across channels while keeping urgent alerts identifiable', async () => {
  const sent = { native: [], web: [], sms: [], email: [] };
  let emailResponse = { data: { id: 'notification-email-id' } };
  const mocks = {
    'firebase-admin/app': { applicationDefault: () => ({}), getApps: () => [{}] },
    'firebase-admin/messaging': {
      getMessaging: () => ({
        sendEachForMulticast: async payload => {
          sent.native.push(payload);
          return { responses: payload.tokens.map(() => ({ success: true })), failureCount: 0 };
        }
      })
    },
    'web-push': {
      setVapidDetails() {},
      sendNotification: async (_, payload) => sent.web.push(JSON.parse(payload))
    },
    twilio: () => ({ messages: { create: async payload => sent.sms.push(payload) } }),
    resend: { Resend: class { constructor() {
      this.emails = { send: async (payload, options) => {
        sent.email.push({ payload, options });
        return emailResponse;
      } };
    } } }
  };
  const context = {
    require: name => mocks[name],
    process: { env: {
      TWILIO_ACCOUNT_SID: 'test', TWILIO_AUTH_TOKEN: 'test', TWILIO_FROM_NUMBER: '+33123456789',
      RESEND_API_KEY: 'test', NOTIFICATIONS_FROM_EMAIL: 'notifications@example.test',
      WEB_PUSH_PUBLIC_KEY: 'test', WEB_PUSH_PRIVATE_KEY: 'test', WEB_PUSH_SUBJECT: 'mailto:test@example.test',
      PUBLIC_APP_URL: 'https://example.test'
    } },
    module: { exports: {} }, URL, console
  };
  vm.runInNewContext(`${source}\nglobalThis.testDeliver = deliver; globalThis.testExternalNotification = externalNotification;`, context);
  assert.match(context.testExternalNotification('discovery_reminder', 'fr').body, /rappel pour découvrir/);
  assert.match(context.testExternalNotification('discovery_reminder', 'en').body, /reminder to explore/);
  const delivery = {
    title: 'Secret personnel : Alice',
    user_id: 'user',
    notification_id: 'notification-id',
    notification_type: 'private_message',
    subscriptions: [
      { id: 'native-fr', platform: 'android', token: 'native-token-fr', language: 'fr' },
      { id: 'native-en', platform: 'android', token: 'native-token-en', language: 'en' },
      { platform: 'ios', token: 'legacy-apns-token' },
      { id: 'web-fr', platform: 'web', token: JSON.stringify({ endpoint: 'https://example.test/fr' }), language: 'fr' },
      { id: 'web-en', platform: 'web', token: JSON.stringify({ endpoint: 'https://example.test/en' }), language: 'en' }
    ],
    pool: { query: async (sql, params) => sql.includes('FROM app_users WHERE')
      ? { rows: [{ email: 'user@example.test', notification_phone: '+33612345678', email_notifications_enabled: true, sms_notifications_enabled: true }] }
      : { rows: params[1].map(id => ({ id })) } },
    sms_enabled: true, phone: '+33612345678', email_enabled: true, email: 'user@example.test'
  };
  for (const channel of ['push', 'sms', 'email']) {
    assert.equal(await context.testDeliver({ ...delivery, channel }), true);
  }
  const output = JSON.stringify(sent);
  assert.doesNotMatch(output, /Secret personnel|Alice/);
  assert.match(sent.sms[0].body, /notification=notification-id/);
  assert.match(sent.email[0].payload.text, /notification=notification-id/);
  assert.equal(sent.email[0].payload.subject, 'Génération Liaison');
  assert.equal(sent.email[0].options.idempotencyKey, 'notification-notification-id-user-email');
  await context.testDeliver({ ...delivery, channel: 'email' });
  assert.equal(sent.email[1].options.idempotencyKey, sent.email[0].options.idempotencyKey);
  emailResponse = {};
  await assert.rejects(
    context.testDeliver({ ...delivery, channel: 'email' }),
    /n’a pas confirmé la prise en charge/
  );
  assert.equal(sent.native[0].data.notificationId, 'notification-id');
  assert.deepEqual(Array.from(sent.native[0].tokens), ['native-token-fr']);
  assert.equal(sent.native[1].notification.body, 'Sign in to the app to view this notification.');
  assert.deepEqual(Array.from(sent.native[1].tokens), ['native-token-en']);
  assert.equal(sent.web[0].data.notificationId, 'notification-id');
  assert.equal(sent.native[0].notification.title, 'Génération Liaison');
  assert.equal(sent.web[0].title, 'Génération Liaison');
  assert.equal(sent.web[1].body, 'Sign in to the app to view this notification.');
  await context.testDeliver({ ...delivery, channel: 'push', notification_type: 'emergency_alert' });
  assert.equal(sent.native[2].notification.title, 'Alerte d’urgence');
  assert.equal(sent.native[3].notification.title, 'Emergency alert');
  assert.equal(sent.web[2].title, 'Alerte d’urgence');
  assert.equal(sent.web[3].title, 'Emergency alert');
  assert.equal(sent.web[3].notificationType, 'emergency_alert');
  await context.testDeliver({ ...delivery, channel: 'sms', notification_type: 'wellbeing_safety_check' });
  assert.match(sent.sms[1].body, /^Vérification de sécurité sans réponse/);
  assert.equal(await context.testDeliver({ ...delivery, channel: 'push', subscriptions: [
    { platform: 'ios', token: 'legacy-apns-token' }
  ] }), false);
  assert.equal(sent.native.length, 4);
});
