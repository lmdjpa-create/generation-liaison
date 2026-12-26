const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const {
  listLostPersonRecipients, setLostPersonRecipients, setLostPersonConsent,
  createLostPersonDeviceGrant: issueLostPersonDeviceGrant, cancelLostPersonDeviceGrantAttempt,
  getLostPersonDeviceGrant, revokeLostPersonDeviceGrant,
  getLostPersonDeviceSearch, recordLostPersonDevicePosition,
  validLostPersonPosition,
  startLostPersonEvent, getLostPersonPosition, mayNotifyLostPerson, closeLostPersonEvent
} = require('../lost-person-store');

const createLostPersonDeviceGrant = (pool, seniorId, session, subscription, attempt = randomUUID()) =>
  issueLostPersonDeviceGrant(pool, seniorId, session, subscription, attempt);

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE app_users (
      id uuid PRIMARY KEY, senior_id uuid NOT NULL, name text NOT NULL,
      role text NOT NULL, is_active boolean NOT NULL DEFAULT TRUE,
      is_legal_guardian boolean NOT NULL DEFAULT FALSE,
      guardian_verification_status text NOT NULL DEFAULT 'not_required',
      establishment_subscription_active boolean NOT NULL DEFAULT FALSE,
      admin_password_change_required boolean NOT NULL DEFAULT FALSE
    );
    CREATE TABLE app_aidant_senior_links (
      aidant_user_id uuid NOT NULL, senior_profile_id uuid NOT NULL, suspended_at timestamptz,
      linked_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE establishment_resident_accounts (
      resident_user_id uuid NOT NULL, establishment_user_id uuid NOT NULL,
      password_change_required boolean NOT NULL DEFAULT FALSE
    );
    CREATE TABLE establishment_care_consent (
      resident_user_id uuid NOT NULL, establishment_user_id uuid NOT NULL,
      consented_at timestamptz, revoked_at timestamptz
    );
    CREATE TABLE app_lost_person_consent (
      senior_user_id uuid PRIMARY KEY, consented boolean NOT NULL,
      consented_at timestamptz, revoked_at timestamptz,
      consent_version text NOT NULL, updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE app_lost_person_allowed_recipients (
      senior_user_id uuid NOT NULL, recipient_user_id uuid NOT NULL,
      relationship_at timestamptz, authorized_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (senior_user_id, recipient_user_id)
    );
    CREATE TABLE app_sessions (
      token_hash char(64) PRIMARY KEY, user_id uuid NOT NULL REFERENCES app_users(id),
      expires_at timestamptz NOT NULL
    );
    CREATE TABLE app_push_subscriptions (
      id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES app_users(id), platform text NOT NULL,
      session_token_hash char(64) REFERENCES app_sessions(token_hash) ON DELETE CASCADE
    );
    CREATE TABLE app_lost_person_grant_attempts (
      subscription_id uuid NOT NULL REFERENCES app_push_subscriptions(id) ON UPDATE CASCADE ON DELETE CASCADE,
      session_token_hash char(64) NOT NULL REFERENCES app_sessions(token_hash) ON DELETE CASCADE,
      attempt_id uuid NOT NULL, senior_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      status text NOT NULL CHECK (status IN ('issued', 'cancelled')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (subscription_id, session_token_hash, attempt_id)
    );
    CREATE TABLE app_lost_person_device_grants (
      subscription_id uuid PRIMARY KEY REFERENCES app_push_subscriptions(id) ON UPDATE CASCADE ON DELETE CASCADE,
      issued_subscription_id uuid NOT NULL,
      senior_user_id uuid NOT NULL REFERENCES app_lost_person_consent(senior_user_id) ON DELETE CASCADE,
      session_token_hash char(64) NOT NULL REFERENCES app_sessions(token_hash) ON DELETE CASCADE,
      credential_hash char(64) NOT NULL UNIQUE,
      attempt_id uuid,
      consent_version text NOT NULL, consented_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE app_lost_person_events (
      id uuid PRIMARY KEY, senior_user_id uuid NOT NULL, status text NOT NULL,
      opened_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      closed_at timestamptz, closed_by uuid, close_reason text,
      expires_at timestamptz, consent_version text
    );
    CREATE TABLE app_lost_person_positions (
      id uuid PRIMARY KEY, event_id uuid NOT NULL, latitude double precision NOT NULL,
      longitude double precision NOT NULL, accuracy_meters double precision,
      captured_at timestamptz NOT NULL, source text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE app_lost_person_recipients (
      event_id uuid NOT NULL, recipient_user_id uuid NOT NULL, recipient_kind text,
      delivery_status text NOT NULL DEFAULT 'pending', PRIMARY KEY (event_id, recipient_user_id)
    );
  `);
  const senior = randomUUID();
  const otherSenior = randomUUID();
  const recipient = randomUUID();
  const event = randomUUID();
  const otherEvent = randomUUID();
  const profile = randomUUID();
  const establishment = randomUUID();
  await db.query(
    `INSERT INTO app_users (id, senior_id, name, role, establishment_subscription_active)
     VALUES ($1, $2, 'Senior', 'senior', FALSE),
            ($3, $4, 'Autre', 'senior', FALSE),
            ($5, $6, 'Aidant', 'aidant', FALSE),
            ($7, $8, 'Résidence', 'establishment', TRUE)`,
    [senior, profile, otherSenior, randomUUID(), recipient, randomUUID(), establishment, randomUUID()]
  );
  await db.query('INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id) VALUES ($1, $2)', [recipient, profile]);
  await db.query('INSERT INTO establishment_resident_accounts VALUES ($1, $2)', [senior, establishment]);
  await db.query('INSERT INTO establishment_care_consent VALUES ($1, $2, CURRENT_TIMESTAMP, NULL)', [senior, establishment]);
  await db.query(
    `INSERT INTO app_lost_person_events (id, senior_user_id, status)
     VALUES ($1, $2, 'active'), ($3, $4, 'active')`,
    [event, senior, otherEvent, otherSenior]
  );
  await db.query(
    `INSERT INTO app_lost_person_positions
       (id, event_id, latitude, longitude, accuracy_meters, captured_at, source)
     VALUES ($1, $2, 48, 2, 20, CURRENT_TIMESTAMP, 'device'),
            ($3, $4, 49, 3, 30, CURRENT_TIMESTAMP, 'device')`,
    [randomUUID(), event, randomUUID(), otherEvent]
  );
  await db.query(
    `INSERT INTO app_lost_person_recipients (event_id, recipient_user_id, recipient_kind, delivery_status)
     VALUES ($1, $2, 'aidant', 'queued')`,
    [event, recipient]
  );
  const pool = {
    query: db.query.bind(db),
    async connect() {
      return { query: db.query.bind(db), release() {} };
    }
  };
  return { db, pool, senior, otherSenior, recipient, establishment, event, otherEvent };
}

test('web searches require their own consent version and retire incompatible searches', async () => {
  const f = await fixture();
  try {
    await setLostPersonConsent(f.pool, f.senior, true, 'old-version');
    assert.deepEqual(await startLostPersonEvent(f.pool, f.senior, f.senior, async () => {}, 'web-version'),
      { error: 'consent_required' });
    assert.equal(await getLostPersonPosition(f.pool, f.event, f.senior, 'web-version'), null);
    await setLostPersonConsent(f.pool, f.senior, true, 'web-version');
    const started = await startLostPersonEvent(f.pool, f.senior, f.senior, async () => {}, 'web-version');
    assert.equal(started.created, true);
    assert.notEqual(started.eventId, f.event);
    assert.deepEqual(await getLostPersonPosition(f.pool, started.eventId, f.senior, 'web-version'),
      { eventId: started.eventId, position: null });
    assert.equal((await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1',
      [f.event])).rows[0].count, 0);
    assert.equal((await f.db.query('SELECT status FROM app_lost_person_events WHERE id = $1',
      [f.event])).rows[0].status, 'closed');
  } finally {
    await f.db.close();
  }
});

test('device grant is bound to consent, Android registration, and the active session', async () => {
  const f = await fixture();
  try {
    const subscription = randomUUID();
    const session = 'a'.repeat(64);
    await f.db.query("INSERT INTO app_sessions VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 hour')", [session, f.senior]);
    await f.db.query("INSERT INTO app_push_subscriptions VALUES ($1, $2, 'android', $3)", [subscription, f.senior, session]);
    assert.equal(await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription), null);
    await setLostPersonConsent(f.pool, f.senior, true, 'v1');
    assert.equal(await createLostPersonDeviceGrant(f.pool, f.otherSenior, session, subscription), null);
    await f.db.query("UPDATE app_push_subscriptions SET platform = 'web' WHERE id = $1", [subscription]);
    assert.equal(await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription), null);
    await f.db.query("UPDATE app_push_subscriptions SET platform = 'android' WHERE id = $1", [subscription]);
    assert.equal(await createLostPersonDeviceGrant(f.pool, f.senior, 'b'.repeat(64), subscription), null);
    const credential = await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription);
    assert.match(credential, /^[a-f0-9]{64}$/);
    assert.deepEqual(await getLostPersonDeviceGrant(f.pool, credential), {
      senior_user_id: f.senior, subscription_id: subscription
    });
    const stored = await f.db.query('SELECT credential_hash FROM app_lost_person_device_grants');
    assert.notEqual(stored.rows[0].credential_hash, credential);
    assert.equal(await getLostPersonDeviceGrant(f.pool, 'bad credential'), null);
    const replacement = await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription);
    assert.notEqual(replacement, credential);
    assert.equal(await getLostPersonDeviceGrant(f.pool, credential), null);
    await f.db.query("UPDATE app_sessions SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE token_hash = $1", [session]);
    assert.equal(await getLostPersonDeviceGrant(f.pool, replacement), null);
    assert.equal(await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription), null);
    await f.db.query("UPDATE app_sessions SET expires_at = CURRENT_TIMESTAMP + INTERVAL '1 hour' WHERE token_hash = $1", [session]);
    assert.ok(await getLostPersonDeviceGrant(f.pool, replacement));
    await f.db.query("UPDATE app_users SET is_active = FALSE WHERE id = $1", [f.senior]);
    assert.equal(await getLostPersonDeviceGrant(f.pool, replacement), null);
    await f.db.query("UPDATE app_users SET is_active = TRUE WHERE id = $1", [f.senior]);
    await f.db.query("UPDATE app_users SET admin_password_change_required = TRUE WHERE id = $1", [f.senior]);
    assert.equal(await getLostPersonDeviceGrant(f.pool, replacement), null);
    assert.equal(await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription), null);
    await f.db.query("UPDATE app_users SET admin_password_change_required = FALSE WHERE id = $1", [f.senior]);
    await f.db.query("UPDATE establishment_resident_accounts SET password_change_required = TRUE WHERE resident_user_id = $1", [f.senior]);
    assert.equal(await getLostPersonDeviceGrant(f.pool, replacement), null);
    await f.db.query("UPDATE establishment_resident_accounts SET password_change_required = FALSE WHERE resident_user_id = $1", [f.senior]);
    const newSubscription = randomUUID();
    await f.db.query('UPDATE app_push_subscriptions SET id = $1 WHERE id = $2', [newSubscription, subscription]);
    assert.equal(await getLostPersonDeviceGrant(f.pool, replacement), null);
    const afterReregistration = await createLostPersonDeviceGrant(f.pool, f.senior, session, newSubscription);
    assert.ok(await getLostPersonDeviceGrant(f.pool, afterReregistration));
    await setLostPersonConsent(f.pool, f.senior, false, 'v1');
    await setLostPersonConsent(f.pool, f.senior, true, 'v1');
    assert.equal(await getLostPersonDeviceGrant(f.pool, afterReregistration), null);
    const afterConsent = await createLostPersonDeviceGrant(f.pool, f.senior, session, newSubscription);
    await setLostPersonConsent(f.pool, f.senior, true, 'v2');
    await setLostPersonConsent(f.pool, f.senior, true, 'v1');
    assert.equal(await getLostPersonDeviceGrant(f.pool, afterConsent), null);
    const afterVersion = await createLostPersonDeviceGrant(f.pool, f.senior, session, newSubscription);
    await f.db.query('DELETE FROM app_sessions WHERE token_hash = $1', [session]);
    assert.equal(await getLostPersonDeviceGrant(f.pool, afterVersion), null);
    assert.equal((await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_device_grants')).rows[0].count, 0);
  } finally {
    await f.db.close();
  }
});

test('cancelling an issuance attempt prevents late issuance and does not revoke a replacement', async () => {
  const f = await fixture();
  try {
    const subscription = randomUUID();
    const session = 'a'.repeat(64);
    await f.db.query("INSERT INTO app_sessions VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 hour')", [session, f.senior]);
    await f.db.query("INSERT INTO app_push_subscriptions VALUES ($1, $2, 'android', $3)", [subscription, f.senior, session]);
    await setLostPersonConsent(f.pool, f.senior, true, 'v1');
    const early = randomUUID();
    assert.equal(await cancelLostPersonDeviceGrantAttempt(f.pool, f.otherSenior, session, subscription, early), false);
    assert.equal(await cancelLostPersonDeviceGrantAttempt(f.pool, f.senior, 'b'.repeat(64), subscription, early), false);
    assert.equal(await cancelLostPersonDeviceGrantAttempt(f.pool, f.senior, session, subscription, early), true);
    assert.equal(await cancelLostPersonDeviceGrantAttempt(f.pool, f.senior, session, subscription, early), true);
    assert.equal(await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription, early), null);

    const issued = randomUUID();
    const old = await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription, issued);
    assert.ok(old);
    assert.equal(await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription, issued), null);
    assert.ok(await getLostPersonDeviceGrant(f.pool, old));
    const current = await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription);
    assert.ok(current);
    assert.equal(await cancelLostPersonDeviceGrantAttempt(f.pool, f.senior, session, subscription, issued), true);
    assert.ok(await getLostPersonDeviceGrant(f.pool, current));
    const currentAttempt = (await f.db.query(
      'SELECT attempt_id FROM app_lost_person_device_grants WHERE subscription_id = $1', [subscription]
    )).rows[0].attempt_id;
    assert.equal(await cancelLostPersonDeviceGrantAttempt(f.pool, f.senior, session, subscription, currentAttempt), true);
    assert.equal(await getLostPersonDeviceGrant(f.pool, current), null);
    assert.equal(await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription, currentAttempt), null);
    await f.db.query('DELETE FROM app_sessions WHERE token_hash = $1', [session]);
    assert.equal((await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_grant_attempts')).rows[0].count, 0);
  } finally {
    await f.db.close();
  }
});

test('revoking a device grant affects only its exact credential, not a replacement', async () => {
  const f = await fixture();
  try {
    const subscription = randomUUID();
    const otherSubscription = randomUUID();
    const session = 'a'.repeat(64);
    await f.db.query("INSERT INTO app_sessions VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 hour')", [session, f.senior]);
    await f.db.query("INSERT INTO app_push_subscriptions VALUES ($1, $3, 'android', $4), ($2, $3, 'android', $4)",
      [subscription, otherSubscription, f.senior, session]);
    await setLostPersonConsent(f.pool, f.senior, true, 'v1');
    const old = await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription);
    const other = await createLostPersonDeviceGrant(f.pool, f.senior, session, otherSubscription);
    const current = await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription);
    assert.equal(await revokeLostPersonDeviceGrant(f.pool, old), false);
    assert.ok(await getLostPersonDeviceGrant(f.pool, current));
    assert.equal(await revokeLostPersonDeviceGrant(f.pool, current), true);
    assert.equal(await revokeLostPersonDeviceGrant(f.pool, current), false);
    assert.equal(await getLostPersonDeviceSearch(f.pool, current), null);
    assert.ok(await getLostPersonDeviceGrant(f.pool, other));
    assert.equal(await revokeLostPersonDeviceGrant(f.pool, 'invalid'), false);
  } finally {
    await f.db.close();
  }
});

test('device position writes require a current grant and an active search for its owner', async () => {
  const f = await fixture();
  try {
    const subscription = randomUUID();
    const session = 'a'.repeat(64);
    await f.db.query("INSERT INTO app_sessions VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 hour')", [session, f.senior]);
    await f.db.query("INSERT INTO app_push_subscriptions VALUES ($1, $2, 'android', $3)", [subscription, f.senior, session]);
    await setLostPersonConsent(f.pool, f.senior, true, 'v1');
    const credential = await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription);
    assert.deepEqual(await getLostPersonDeviceSearch(f.pool, credential), { eventId: f.event });
    const position = { latitude: 48, longitude: 2, accuracyMeters: 12, capturedAt: '2026-01-01T10:00:00.000Z' };
    assert.deepEqual(await recordLostPersonDevicePosition(f.pool, credential, f.otherEvent, position), { error: 'inactive_event' });
    assert.deepEqual(await recordLostPersonDevicePosition(f.pool, credential, f.event, { ...position, accuracyMeters: -1 }), { error: 'invalid_position' });
    const rotated = await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription);
    assert.equal(await recordLostPersonDevicePosition(f.pool, credential, f.event, position), null);
    assert.deepEqual(await getLostPersonDeviceSearch(f.pool, rotated), { eventId: f.event });
    await f.db.query("UPDATE app_sessions SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE token_hash = $1", [session]);
    assert.equal(await recordLostPersonDevicePosition(f.pool, rotated, f.event, position), null);
    await f.db.query("UPDATE app_sessions SET expires_at = CURRENT_TIMESTAMP + INTERVAL '1 hour' WHERE token_hash = $1", [session]);
    const result = await recordLostPersonDevicePosition(f.pool, rotated, f.event, position);
    assert.equal(result.capturedAt, position.capturedAt);
    const stored = await f.db.query('SELECT source, accuracy_meters FROM app_lost_person_positions WHERE id = $1', [result.positionId]);
    assert.deepEqual(stored.rows[0], { source: 'device', accuracy_meters: 12 });
    await closeLostPersonEvent(f.pool, f.event, f.senior, 'found');
    assert.deepEqual(await getLostPersonDeviceSearch(f.pool, rotated), { eventId: null });
    assert.deepEqual(await recordLostPersonDevicePosition(f.pool, rotated, f.event, position), { error: 'inactive_event' });
    await setLostPersonConsent(f.pool, f.senior, false, 'v1');
    assert.equal(await getLostPersonDeviceSearch(f.pool, rotated), null);
    assert.equal(await recordLostPersonDevicePosition(f.pool, rotated, f.event, position), null);
    assert.equal((await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1', [f.event])).rows[0].count, 0);
  } finally {
    await f.db.close();
  }
});

test('location capture times must be real ISO timestamps without excessive future skew', () => {
  const now = Date.parse('2026-01-01T10:00:00.000Z');
  const position = { latitude: 48, longitude: 2, accuracyMeters: 12, capturedAt: '2026-01-01T10:05:00.000Z' };
  assert.equal(validLostPersonPosition(position, now), true);
  assert.equal(validLostPersonPosition({ ...position, capturedAt: '2026-01-01T10:05:00.001Z' }, now), false);
  assert.equal(validLostPersonPosition({ ...position, capturedAt: '2026-02-31T10:00:00.000Z' }, now), false);
  assert.equal(validLostPersonPosition({ ...position, capturedAt: '1' }, now), false);
  assert.equal(validLostPersonPosition({ ...position, latitude: 91 }, now), false);
});

test('a failed device position write rolls back its transaction', async () => {
  const f = await fixture();
  try {
    const subscription = randomUUID();
    const session = 'a'.repeat(64);
    await f.db.query("INSERT INTO app_sessions VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 hour')", [session, f.senior]);
    await f.db.query("INSERT INTO app_push_subscriptions VALUES ($1, $2, 'android', $3)", [subscription, f.senior, session]);
    await setLostPersonConsent(f.pool, f.senior, true, 'v1');
    const credential = await createLostPersonDeviceGrant(f.pool, f.senior, session, subscription);
    const failingPool = {
      async connect() {
        return {
          query: (sql, params) => {
            if (sql.includes('INSERT INTO app_lost_person_positions')) throw new Error('insertion failed');
            return f.db.query(sql, params);
          },
          release() {}
        };
      }
    };
    const position = { latitude: 48, longitude: 2, accuracyMeters: 12, capturedAt: '2026-01-01T10:00:00.000Z' };
    await assert.rejects(recordLostPersonDevicePosition(failingPool, credential, f.event, position), /insertion failed/);
    const { rows } = await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1', [f.event]);
    assert.equal(rows[0].count, 1);
    assert.deepEqual(await getLostPersonDeviceSearch(f.pool, credential), { eventId: f.event });
  } finally {
    await f.db.close();
  }
});

test('withdrawing consent closes searches and removes only that senior’s positions', async () => {
  const f = await fixture();
  try {
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    await setLostPersonConsent(f.pool, f.senior, false, '1');
    const consent = await f.db.query('SELECT consented, revoked_at FROM app_lost_person_consent WHERE senior_user_id = $1', [f.senior]);
    assert.equal(consent.rows[0].consented, false);
    assert.ok(consent.rows[0].revoked_at);
    const events = await f.db.query('SELECT id, status, close_reason FROM app_lost_person_events ORDER BY id');
    assert.deepEqual(events.rows.find(row => row.id === f.event), { id: f.event, status: 'closed', close_reason: 'consent_revoked' });
    assert.equal(events.rows.find(row => row.id === f.otherEvent).status, 'active');
    const positions = await f.db.query('SELECT event_id FROM app_lost_person_positions');
    assert.deepEqual(positions.rows, [{ event_id: f.otherEvent }]);
    const recipients = await f.db.query('SELECT delivery_status FROM app_lost_person_recipients WHERE event_id = $1', [f.event]);
    assert.equal(recipients.rows[0].delivery_status, 'closed');
  } finally {
    await f.db.close();
  }
});

test('closing a search removes positions atomically; an unrelated user cannot close it', async () => {
  const f = await fixture();
  try {
    assert.equal(await closeLostPersonEvent(f.pool, f.event, randomUUID(), 'found'), null);
    assert.equal((await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1', [f.event])).rows[0].count, 1);
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    await setLostPersonRecipients(f.pool, f.senior, [f.recipient]);
    const result = await closeLostPersonEvent(f.pool, f.event, f.recipient, 'found');
    assert.equal(result.status, 'closed');
    assert.equal((await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1', [f.event])).rows[0].count, 0);
    assert.equal((await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1', [f.otherEvent])).rows[0].count, 1);
  } finally {
    await f.db.close();
  }
});

test('only explicitly selected eligible recipients are authorized and withdrawal clears the selection', async () => {
  const f = await fixture();
  try {
    assert.equal(await setLostPersonRecipients(f.pool, f.senior, [f.recipient]), 'consent_required');
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    assert.ok((await listLostPersonRecipients(f.pool, f.senior)).every(row => !row.authorized));
    assert.equal(await setLostPersonRecipients(f.pool, f.senior, [f.recipient, f.establishment]), null);
    assert.deepEqual((await listLostPersonRecipients(f.pool, f.senior)).map(row => [row.id, row.authorized]), [
      [f.recipient, true], [f.establishment, true]
    ]);
    assert.equal((await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_recipients WHERE event_id = $1', [f.event])).rows[0].count, 2);
    assert.equal(await setLostPersonRecipients(f.pool, f.senior, [f.otherSenior]), 'ineligible_recipient');
    assert.equal((await listLostPersonRecipients(f.pool, f.senior)).filter(row => row.authorized).length, 2);
    await setLostPersonConsent(f.pool, f.senior, false, '1');
    assert.equal((await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_allowed_recipients')).rows[0].count, 0);
  } finally {
    await f.db.close();
  }
});

test('removing authorization or suspending an association stops recipient access', async () => {
  const f = await fixture();
  try {
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    await setLostPersonRecipients(f.pool, f.senior, [f.recipient]);
    await f.db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1', [f.recipient]);
    assert.equal(await closeLostPersonEvent(f.pool, f.event, f.recipient, 'found'), null);
    assert.equal((await listLostPersonRecipients(f.pool, f.senior)).some(row => row.id === f.recipient), false);
    await f.db.query('UPDATE app_aidant_senior_links SET suspended_at = NULL WHERE aidant_user_id = $1', [f.recipient]);
    assert.equal(await setLostPersonRecipients(f.pool, f.senior, []), null);
    assert.equal(await closeLostPersonEvent(f.pool, f.event, f.recipient, 'found'), null);
    assert.equal((await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_recipients WHERE event_id = $1', [f.event])).rows[0].count, 0);
  } finally {
    await f.db.close();
  }
});

test('location notifications require an active search, consent, and current recipient authorization', async () => {
  const f = await fixture();
  try {
    assert.equal(await mayNotifyLostPerson(f.pool, f.event, f.senior), false);
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    assert.equal(await mayNotifyLostPerson(f.pool, f.event, f.senior), true);
    assert.equal(await mayNotifyLostPerson(f.pool, f.event, f.recipient), false);
    await setLostPersonRecipients(f.pool, f.senior, [f.recipient, f.establishment]);
    assert.equal(await mayNotifyLostPerson(f.pool, f.event, f.recipient), true);
    assert.equal(await mayNotifyLostPerson(f.pool, f.event, f.establishment), true);
    assert.equal(await mayNotifyLostPerson(f.pool, f.event, f.otherSenior), false);
    await f.db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1', [f.recipient]);
    assert.equal(await mayNotifyLostPerson(f.pool, f.event, f.recipient), false);
    await f.db.query('UPDATE establishment_care_consent SET revoked_at = CURRENT_TIMESTAMP WHERE resident_user_id = $1', [f.senior]);
    assert.equal(await mayNotifyLostPerson(f.pool, f.event, f.establishment), false);
    await f.db.query("UPDATE app_lost_person_events SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE id = $1", [f.event]);
    assert.equal(await mayNotifyLostPerson(f.pool, f.event, f.senior), false);
    await f.db.query('UPDATE app_lost_person_events SET expires_at = NULL WHERE id = $1', [f.event]);
    await setLostPersonConsent(f.pool, f.senior, false, '1');
    assert.equal(await mayNotifyLostPerson(f.pool, f.event, f.senior), false);
  } finally {
    await f.db.close();
  }
});

test('a remote search requires active consent and an explicitly authorized eligible requester', async () => {
  const f = await fixture();
  try {
    const notify = async () => {};
    assert.deepEqual(await startLostPersonEvent(f.pool, f.senior, f.recipient, notify), { error: 'consent_required' });
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    assert.deepEqual(await startLostPersonEvent(f.pool, f.senior, f.recipient, notify), { error: 'not_authorized' });
    await setLostPersonRecipients(f.pool, f.senior, [f.recipient]);
    await f.db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1', [f.recipient]);
    assert.deepEqual(await startLostPersonEvent(f.pool, f.senior, f.recipient, notify), { error: 'not_authorized' });
    await f.db.query('UPDATE app_aidant_senior_links SET suspended_at = NULL WHERE aidant_user_id = $1', [f.recipient]);
    await f.db.query("UPDATE app_lost_person_events SET status = 'closed' WHERE id = $1", [f.event]);
    let notified = null;
    const result = await startLostPersonEvent(f.pool, f.senior, f.recipient, async (client, event) => {
      notified = event;
    });
    assert.equal(result.created, true);
    assert.equal(notified.seniorId, f.senior);
    assert.equal(notified.actorId, f.recipient);
    assert.deepEqual(notified.recipients.map(row => row.id), [f.recipient]);
    const event = await f.db.query('SELECT status, expires_at FROM app_lost_person_events WHERE id = $1', [result.eventId]);
    assert.deepEqual(event.rows[0], { status: 'active', expires_at: null });
    assert.deepEqual(await startLostPersonEvent(f.pool, f.senior, f.senior, notify), {
      eventId: result.eventId, created: false
    });
  } finally {
    await f.db.close();
  }
});

test('a notification preparation failure does not leave a search open', async () => {
  const f = await fixture();
  try {
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    await f.db.query("UPDATE app_lost_person_events SET status = 'closed' WHERE id = $1", [f.event]);
    await assert.rejects(startLostPersonEvent(f.pool, f.senior, f.senior, async () => {
      throw new Error('test notification failure');
    }), /test notification failure/);
    const active = await f.db.query(
      "SELECT count(*)::int AS count FROM app_lost_person_events WHERE senior_user_id = $1 AND status = 'active'",
      [f.senior]
    );
    assert.equal(active.rows[0].count, 0);
  } finally {
    await f.db.close();
  }
});

test('only the senior and currently authorized recipients can read an active position', async () => {
  const f = await fixture();
  try {
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    assert.equal(await getLostPersonPosition(f.pool, f.event, f.recipient), null);
    assert.equal(await getLostPersonPosition(f.pool, f.event, f.otherSenior), null);
    await setLostPersonRecipients(f.pool, f.senior, [f.recipient]);
    const result = await getLostPersonPosition(f.pool, f.event, f.recipient);
    assert.equal(result.eventId, f.event);
    assert.equal(result.position.latitude, 48);
    assert.equal(result.position.longitude, 2);
    assert.equal(result.position.accuracyMeters, 20);
    assert.ok(result.position.capturedAt);
    assert.equal(result.position.source, 'device');
    await f.db.query('UPDATE app_aidant_senior_links SET suspended_at = CURRENT_TIMESTAMP WHERE aidant_user_id = $1', [f.recipient]);
    assert.equal(await getLostPersonPosition(f.pool, f.event, f.recipient), null);
    assert.ok(await getLostPersonPosition(f.pool, f.event, f.senior));
    await setLostPersonConsent(f.pool, f.senior, false, '1');
    assert.equal(await getLostPersonPosition(f.pool, f.event, f.senior), null);
  } finally {
    await f.db.close();
  }
});

test('a director loses access if residence membership or care consent ends', async () => {
  const f = await fixture();
  try {
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    await setLostPersonRecipients(f.pool, f.senior, [f.establishment]);
    assert.ok(await getLostPersonPosition(f.pool, f.event, f.establishment));
    await f.db.query('UPDATE establishment_care_consent SET revoked_at = CURRENT_TIMESTAMP WHERE resident_user_id = $1', [f.senior]);
    assert.equal(await getLostPersonPosition(f.pool, f.event, f.establishment), null);
    assert.deepEqual(await startLostPersonEvent(f.pool, f.senior, f.establishment, async () => {}), { error: 'not_authorized' });
    await f.db.query('UPDATE establishment_care_consent SET revoked_at = NULL WHERE resident_user_id = $1', [f.senior]);
    await f.db.query('DELETE FROM establishment_resident_accounts WHERE resident_user_id = $1', [f.senior]);
    assert.equal(await getLostPersonPosition(f.pool, f.event, f.establishment), null);
  } finally {
    await f.db.close();
  }
});

test('a renewed association does not silently restore an earlier location grant', async () => {
  const f = await fixture();
  try {
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    await setLostPersonRecipients(f.pool, f.senior, [f.recipient]);
    assert.ok(await getLostPersonPosition(f.pool, f.event, f.recipient));
    await f.db.query("UPDATE app_aidant_senior_links SET linked_at = linked_at + INTERVAL '1 second' WHERE aidant_user_id = $1", [f.recipient]);
    assert.equal(await getLostPersonPosition(f.pool, f.event, f.recipient), null);
    assert.equal((await listLostPersonRecipients(f.pool, f.senior)).find(row => row.id === f.recipient).authorized, false);
    assert.equal(await setLostPersonRecipients(f.pool, f.senior, [f.recipient]), null);
    assert.ok(await getLostPersonPosition(f.pool, f.event, f.recipient));
  } finally {
    await f.db.close();
  }
});

test('an active search with no fix reports an unavailable position', async () => {
  const f = await fixture();
  try {
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    await f.db.query('DELETE FROM app_lost_person_positions WHERE event_id = $1', [f.event]);
    assert.deepEqual(await getLostPersonPosition(f.pool, f.event, f.senior), {
      eventId: f.event, position: null
    });
  } finally {
    await f.db.close();
  }
});

test('a deletion failure rolls back closure and leaves positions intact', async () => {
  const f = await fixture();
  try {
    const failingPool = {
      async connect() {
        return {
          query(sql, values) {
            if (sql.startsWith('DELETE FROM app_lost_person_positions')) throw new Error('test deletion failure');
            return f.db.query(sql, values);
          },
          release() {}
        };
      }
    };
    await assert.rejects(closeLostPersonEvent(failingPool, f.event, f.senior, 'found'), /test deletion failure/);
    assert.equal((await f.db.query('SELECT status FROM app_lost_person_events WHERE id = $1', [f.event])).rows[0].status, 'active');
    assert.equal((await f.db.query('SELECT count(*)::int AS count FROM app_lost_person_positions WHERE event_id = $1', [f.event])).rows[0].count, 1);
  } finally {
    await f.db.close();
  }
});

test('a deletion failure also rolls back consent withdrawal', async () => {
  const f = await fixture();
  try {
    await setLostPersonConsent(f.pool, f.senior, true, '1');
    const failingPool = {
      async connect() {
        return {
          query(sql, values) {
            if (sql.startsWith('DELETE FROM app_lost_person_positions')) throw new Error('test deletion failure');
            return f.db.query(sql, values);
          },
          release() {}
        };
      }
    };
    await assert.rejects(setLostPersonConsent(failingPool, f.senior, false, '1'), /test deletion failure/);
    assert.equal((await f.db.query('SELECT consented FROM app_lost_person_consent WHERE senior_user_id = $1', [f.senior])).rows[0].consented, true);
    assert.equal((await f.db.query('SELECT status FROM app_lost_person_events WHERE id = $1', [f.event])).rows[0].status, 'active');
  } finally {
    await f.db.close();
  }
});
