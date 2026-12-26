const { createHash, randomBytes, randomUUID } = require('node:crypto');

function eligibleRecipientsSql(seniorExpression = '$1') {
  return `
  SELECT recipient.id, recipient.name,
         CASE WHEN recipient.role = 'establishment' THEN 'establishment'
              WHEN recipient.is_legal_guardian THEN 'guardian' ELSE 'aidant' END AS recipient_kind,
         CASE WHEN recipient.role = 'aidant' THEN (
           SELECT link.linked_at FROM app_aidant_senior_links link
           WHERE link.senior_profile_id = senior.senior_id AND link.aidant_user_id = recipient.id
             AND link.suspended_at IS NULL
         ) ELSE (
           SELECT care.consented_at FROM establishment_care_consent care
           WHERE care.resident_user_id = senior.id AND care.establishment_user_id = recipient.id
             AND care.revoked_at IS NULL
         ) END AS relationship_at
  FROM app_users senior
  JOIN app_users recipient ON recipient.is_active = TRUE
  WHERE senior.id = ${seniorExpression} AND senior.role = 'senior' AND senior.is_active = TRUE
    AND (
      (recipient.role = 'aidant'
       AND (NOT recipient.is_legal_guardian OR recipient.guardian_verification_status = 'approved')
       AND EXISTS (
         SELECT 1 FROM app_aidant_senior_links link
         WHERE link.senior_profile_id = senior.senior_id
           AND link.aidant_user_id = recipient.id AND link.suspended_at IS NULL
       ))
      OR
      (recipient.role = 'establishment' AND recipient.establishment_subscription_active = TRUE
       AND EXISTS (
         SELECT 1 FROM establishment_resident_accounts membership
         JOIN establishment_care_consent care ON care.resident_user_id = membership.resident_user_id
           AND care.establishment_user_id = membership.establishment_user_id
         WHERE membership.resident_user_id = senior.id
           AND membership.establishment_user_id = recipient.id
           AND care.consented_at IS NOT NULL AND care.revoked_at IS NULL
       ))
    )`;
}

async function listLostPersonRecipients(db, seniorId) {
  const { rows } = await db.query(
    `SELECT eligible.id, eligible.name, eligible.recipient_kind,
            (allowed.recipient_user_id IS NOT NULL) AS authorized
     FROM (${eligibleRecipientsSql()}) eligible
     LEFT JOIN app_lost_person_allowed_recipients allowed
       ON allowed.senior_user_id = $1 AND allowed.recipient_user_id = eligible.id
      AND allowed.relationship_at = eligible.relationship_at
     ORDER BY eligible.name, eligible.id`,
    [seniorId]
  );
  return rows;
}

async function setLostPersonRecipients(pool, seniorId, recipientIds) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: consent } = await client.query(
      `SELECT senior_user_id FROM app_lost_person_consent
       WHERE senior_user_id = $1 AND consented = TRUE FOR UPDATE`,
      [seniorId]
    );
    if (!consent[0]) {
      await client.query('ROLLBACK');
      return 'consent_required';
    }
    const candidates = await listLostPersonRecipients(client, seniorId);
    const eligible = new Set(candidates.map(candidate => candidate.id));
    if (recipientIds.some(id => !eligible.has(id))) {
      await client.query('ROLLBACK');
      return 'ineligible_recipient';
    }
    await client.query(
      `DELETE FROM app_lost_person_allowed_recipients
       WHERE senior_user_id = $1 AND NOT (recipient_user_id = ANY($2::uuid[]))`,
      [seniorId, recipientIds]
    );
    await client.query(
      `INSERT INTO app_lost_person_allowed_recipients (senior_user_id, recipient_user_id, relationship_at)
       SELECT $1, eligible.id, eligible.relationship_at
       FROM (${eligibleRecipientsSql()}) eligible WHERE eligible.id = ANY($2::uuid[])
       ON CONFLICT (senior_user_id, recipient_user_id) DO UPDATE
       SET relationship_at = EXCLUDED.relationship_at, authorized_at = CURRENT_TIMESTAMP`,
      [seniorId, recipientIds]
    );
    await client.query(
      `DELETE FROM app_lost_person_recipients
       WHERE event_id IN (SELECT id FROM app_lost_person_events WHERE senior_user_id = $1 AND status = 'active')
         AND NOT (recipient_user_id = ANY($2::uuid[]))`,
      [seniorId, recipientIds]
    );
    await client.query(
      `INSERT INTO app_lost_person_recipients (event_id, recipient_user_id, recipient_kind)
       SELECT event.id, eligible.id, eligible.recipient_kind
       FROM app_lost_person_events event
       CROSS JOIN (${eligibleRecipientsSql()}) eligible
       JOIN app_lost_person_allowed_recipients allowed
         ON allowed.senior_user_id = $1 AND allowed.recipient_user_id = eligible.id
        AND allowed.relationship_at = eligible.relationship_at
       WHERE event.senior_user_id = $1 AND event.status = 'active'
       ON CONFLICT (event_id, recipient_user_id) DO NOTHING`,
      [seniorId]
    );
    await client.query('COMMIT');
    return null;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function setLostPersonConsent(pool, seniorId, consented, consentVersion) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO app_lost_person_consent
       (senior_user_id, consented, consented_at, revoked_at, consent_version)
       VALUES ($1, $2, CASE WHEN $2 THEN CURRENT_TIMESTAMP ELSE NULL END,
               CASE WHEN $2 THEN NULL ELSE CURRENT_TIMESTAMP END, $3)
       ON CONFLICT (senior_user_id) DO UPDATE SET
         consented = EXCLUDED.consented,
         consented_at = CASE
           WHEN NOT EXCLUDED.consented THEN app_lost_person_consent.consented_at
           WHEN app_lost_person_consent.consented AND app_lost_person_consent.consent_version = EXCLUDED.consent_version
             THEN app_lost_person_consent.consented_at
           ELSE CURRENT_TIMESTAMP END,
         revoked_at = CASE WHEN EXCLUDED.consented THEN NULL ELSE CURRENT_TIMESTAMP END,
         consent_version = EXCLUDED.consent_version,
         updated_at = CURRENT_TIMESTAMP`,
      [seniorId, consented, consentVersion]
    );
    await client.query(
      `DELETE FROM app_lost_person_device_grants grant_record
       WHERE grant_record.senior_user_id = $1 AND NOT EXISTS (
         SELECT 1 FROM app_lost_person_consent consent
         WHERE consent.senior_user_id = $1 AND consent.consented = TRUE
           AND consent.consent_version = grant_record.consent_version
           AND consent.consented_at = grant_record.consented_at
       )`,
      [seniorId]
    );
    if (!consented) {
      await client.query('DELETE FROM app_lost_person_allowed_recipients WHERE senior_user_id = $1', [seniorId]);
      await client.query(
        `UPDATE app_lost_person_events
         SET status = 'closed', closed_at = CURRENT_TIMESTAMP, closed_by = $1, close_reason = 'consent_revoked'
         WHERE senior_user_id = $1 AND status = 'active'`,
        [seniorId]
      );
      await client.query(
        `DELETE FROM app_lost_person_positions
         WHERE event_id IN (SELECT id FROM app_lost_person_events WHERE senior_user_id = $1)`,
        [seniorId]
      );
      await client.query(
        `UPDATE app_lost_person_recipients SET delivery_status = 'closed'
         WHERE event_id IN (SELECT id FROM app_lost_person_events WHERE senior_user_id = $1)`,
        [seniorId]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function lockLostPersonDeviceRegistration(client, seniorId, sessionHash, subscriptionId) {
  const { rows } = await client.query(
    `SELECT subscription.id FROM app_push_subscriptions subscription
     JOIN app_sessions session ON session.token_hash = subscription.session_token_hash
       AND session.user_id = subscription.user_id AND session.expires_at > CURRENT_TIMESTAMP
     JOIN app_users senior ON senior.id = subscription.user_id
       AND senior.role = 'senior' AND senior.is_active = TRUE
       AND senior.admin_password_change_required = FALSE
     WHERE subscription.id = $1 AND subscription.user_id = $2
       AND subscription.platform = 'android' AND session.token_hash = $3
       AND NOT EXISTS (
         SELECT 1 FROM establishment_resident_accounts resident
         WHERE resident.resident_user_id = senior.id AND resident.password_change_required = TRUE
       )
     FOR UPDATE OF subscription, session`,
    [subscriptionId, seniorId, sessionHash]
  );
  return Boolean(rows[0]);
}

async function createLostPersonDeviceGrant(pool, seniorId, sessionHash, subscriptionId, attemptId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: consent } = await client.query(
      `SELECT consent_version, consented_at FROM app_lost_person_consent
       WHERE senior_user_id = $1 AND consented = TRUE AND consented_at IS NOT NULL FOR UPDATE`,
      [seniorId]
    );
    if (!consent[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    if (!await lockLostPersonDeviceRegistration(client, seniorId, sessionHash, subscriptionId)) {
      await client.query('ROLLBACK');
      return null;
    }
    const attempt = await client.query(
      `INSERT INTO app_lost_person_grant_attempts
         (subscription_id, session_token_hash, attempt_id, senior_user_id, status)
       VALUES ($1, $2, $3, $4, 'issued')
       ON CONFLICT (subscription_id, session_token_hash, attempt_id) DO NOTHING
       RETURNING attempt_id`,
      [subscriptionId, sessionHash, attemptId, seniorId]
    );
    if (!attempt.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    const credential = randomBytes(32).toString('hex');
    const credentialHash = createHash('sha256').update(credential).digest('hex');
    await client.query(
      `INSERT INTO app_lost_person_device_grants
         (subscription_id, issued_subscription_id, senior_user_id, session_token_hash, credential_hash, attempt_id, consent_version, consented_at)
       SELECT $1, $1, $2, $3, $4, $5, consent_version, consented_at
       FROM app_lost_person_consent WHERE senior_user_id = $2 AND consented = TRUE
       ON CONFLICT (subscription_id) DO UPDATE SET
         issued_subscription_id = EXCLUDED.issued_subscription_id,
         senior_user_id = EXCLUDED.senior_user_id, session_token_hash = EXCLUDED.session_token_hash,
         credential_hash = EXCLUDED.credential_hash, attempt_id = EXCLUDED.attempt_id, consent_version = EXCLUDED.consent_version,
         consented_at = EXCLUDED.consented_at, created_at = CURRENT_TIMESTAMP`,
      [subscriptionId, seniorId, sessionHash, credentialHash, attemptId]
    );
    await client.query('COMMIT');
    return credential;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function cancelLostPersonDeviceGrantAttempt(pool, seniorId, sessionHash, subscriptionId, attemptId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (!await lockLostPersonDeviceRegistration(client, seniorId, sessionHash, subscriptionId)) {
      await client.query('ROLLBACK');
      return false;
    }
    await client.query(
      `INSERT INTO app_lost_person_grant_attempts
         (subscription_id, session_token_hash, attempt_id, senior_user_id, status)
       VALUES ($1, $2, $3, $4, 'cancelled')
       ON CONFLICT (subscription_id, session_token_hash, attempt_id)
       DO UPDATE SET status = 'cancelled'`,
      [subscriptionId, sessionHash, attemptId, seniorId]
    );
    await client.query(
      `DELETE FROM app_lost_person_device_grants
       WHERE subscription_id = $1 AND issued_subscription_id = $1
         AND session_token_hash = $2 AND attempt_id = $3 AND senior_user_id = $4`,
      [subscriptionId, sessionHash, attemptId, seniorId]
    );
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function findDeviceGrant(db, credentialHash, lock = false) {
  const { rows } = await db.query(
    `SELECT grant_record.senior_user_id, grant_record.subscription_id
     FROM app_lost_person_device_grants grant_record
     JOIN app_users senior ON senior.id = grant_record.senior_user_id
       AND senior.role = 'senior' AND senior.is_active = TRUE
       AND senior.admin_password_change_required = FALSE
     JOIN app_lost_person_consent consent ON consent.senior_user_id = senior.id
       AND consent.consented = TRUE AND consent.consent_version = grant_record.consent_version
       AND consent.consented_at = grant_record.consented_at
     JOIN app_sessions session ON session.token_hash = grant_record.session_token_hash
       AND session.user_id = senior.id AND session.expires_at > CURRENT_TIMESTAMP
     JOIN app_push_subscriptions subscription ON subscription.id = grant_record.subscription_id
       AND subscription.user_id = senior.id AND subscription.platform = 'android'
       AND subscription.session_token_hash = session.token_hash
     WHERE grant_record.credential_hash = $1 AND subscription.id = grant_record.issued_subscription_id
       AND NOT EXISTS (
         SELECT 1 FROM establishment_resident_accounts resident
         WHERE resident.resident_user_id = senior.id AND resident.password_change_required = TRUE
       )
     ${lock ? 'FOR UPDATE OF senior FOR SHARE OF grant_record, session, subscription' : ''}`,
    [credentialHash]
  );
  return rows[0] || null;
}

// Identification only: location operations must recheck the grant and consent in their own transaction.
async function getLostPersonDeviceGrant(db, credential) {
  if (typeof credential !== 'string' || !/^[a-f0-9]{64}$/.test(credential)) return null;
  return findDeviceGrant(db, createHash('sha256').update(credential).digest('hex'));
}

async function revokeLostPersonDeviceGrant(db, credential) {
  if (typeof credential !== 'string' || !/^[a-f0-9]{64}$/.test(credential)) return false;
  const hash = createHash('sha256').update(credential).digest('hex');
  const { rows } = await db.query(
    'DELETE FROM app_lost_person_device_grants WHERE credential_hash = $1 RETURNING subscription_id',
    [hash]
  );
  return rows.length > 0;
}

async function withLostPersonDevice(pool, credential, action) {
  if (typeof credential !== 'string' || !/^[a-f0-9]{64}$/.test(credential)) return null;
  const hash = createHash('sha256').update(credential).digest('hex');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const candidate = await client.query(
      'SELECT senior_user_id FROM app_lost_person_device_grants WHERE credential_hash = $1', [hash]
    );
    if (!candidate.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    const seniorId = candidate.rows[0].senior_user_id;
    const consent = await client.query(
      'SELECT senior_user_id FROM app_lost_person_consent WHERE senior_user_id = $1 AND consented = TRUE FOR SHARE',
      [seniorId]
    );
    if (!consent.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    const grant = await findDeviceGrant(client, hash, true);
    if (!grant || grant.senior_user_id !== seniorId) {
      await client.query('ROLLBACK');
      return null;
    }
    const resident = await client.query(
      'SELECT password_change_required FROM establishment_resident_accounts WHERE resident_user_id = $1 FOR SHARE',
      [seniorId]
    );
    if (resident.rows.some(row => row.password_change_required)) {
      await client.query('ROLLBACK');
      return null;
    }
    const result = await action(client, seniorId);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function getLostPersonDeviceSearch(pool, credential) {
  return withLostPersonDevice(pool, credential, async (client, seniorId) => {
    const { rows } = await client.query(
      `SELECT id FROM app_lost_person_events
       WHERE senior_user_id = $1 AND status = 'active'
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
       ORDER BY opened_at DESC LIMIT 1`,
      [seniorId]
    );
    return { eventId: rows[0]?.id || null };
  });
}

function validLostPersonPosition(position, now = Date.now()) {
  const { latitude, longitude, accuracyMeters, capturedAt } = position || {};
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
      typeof accuracyMeters !== 'number' || !Number.isFinite(accuracyMeters) || accuracyMeters < 0 ||
      typeof capturedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(capturedAt)) return false;
  const timestamp = Date.parse(capturedAt);
  return Number.isFinite(timestamp) && timestamp <= now + 5 * 60 * 1000 &&
    new Date(timestamp).toISOString() === capturedAt;
}

async function recordLostPersonDevicePosition(pool, credential, eventId, position) {
  if (!validLostPersonPosition(position)) return { error: 'invalid_position' };
  const { latitude, longitude, accuracyMeters, capturedAt } = position;
  return withLostPersonDevice(pool, credential, async (client, seniorId) => {
    const { rows } = await client.query(
      `SELECT id FROM app_lost_person_events
       WHERE id = $1 AND senior_user_id = $2 AND status = 'active'
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP) FOR UPDATE`,
      [eventId, seniorId]
    );
    if (!rows[0]) return { error: 'inactive_event' };
    const positionId = randomUUID();
    await client.query(
      `INSERT INTO app_lost_person_positions
       (id, event_id, latitude, longitude, accuracy_meters, captured_at, source)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz, 'device')`,
      [positionId, eventId, latitude, longitude, accuracyMeters, capturedAt]
    );
    return { positionId, capturedAt };
  });
}

async function startLostPersonEvent(pool, seniorId, actorId, onStarted, consentVersion = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: consent } = await client.query(
      `SELECT consent_version FROM app_lost_person_consent
       WHERE senior_user_id = $1 AND consented = TRUE FOR UPDATE`,
      [seniorId]
    );
    if (!consent[0] || (consentVersion !== null && consent[0].consent_version !== consentVersion)) {
      await client.query('ROLLBACK');
      return { error: 'consent_required' };
    }
    const { rows: recipients } = await client.query(
      `SELECT eligible.id, eligible.recipient_kind
       FROM (${eligibleRecipientsSql()}) eligible
       JOIN app_lost_person_allowed_recipients allowed
         ON allowed.senior_user_id = $1 AND allowed.recipient_user_id = eligible.id
        AND allowed.relationship_at = eligible.relationship_at`,
      [seniorId]
    );
    if (actorId !== seniorId && !recipients.some(recipient => recipient.id === actorId)) {
      await client.query('ROLLBACK');
      return { error: 'not_authorized' };
    }
    const { rows: active } = await client.query(
      `SELECT id, consent_version FROM app_lost_person_events
       WHERE senior_user_id = $1 AND status = 'active'
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
       LIMIT 1 FOR UPDATE`,
      [seniorId]
    );
    if (active[0] && (consentVersion === null || active[0].consent_version === consentVersion)) {
      await client.query('COMMIT');
      return { eventId: active[0].id, created: false };
    }
    if (active[0]) {
      await client.query(
        `UPDATE app_lost_person_events SET status = 'closed', closed_at = CURRENT_TIMESTAMP,
         closed_by = $2, close_reason = 'consent_changed' WHERE id = $1`,
        [active[0].id, seniorId]
      );
      await client.query('DELETE FROM app_lost_person_positions WHERE event_id = $1', [active[0].id]);
      await client.query(
        "UPDATE app_lost_person_recipients SET delivery_status = 'closed' WHERE event_id = $1",
        [active[0].id]
      );
    }
    const eventId = randomUUID();
    await client.query(
      `INSERT INTO app_lost_person_events (id, senior_user_id, status, expires_at, consent_version)
       VALUES ($1, $2, 'active', NULL, $3)`,
      [eventId, seniorId, consent[0].consent_version]
    );
    for (const recipient of recipients) {
      await client.query(
        `INSERT INTO app_lost_person_recipients (event_id, recipient_user_id, recipient_kind)
         VALUES ($1, $2, $3)`,
        [eventId, recipient.id, recipient.recipient_kind]
      );
    }
    await onStarted(client, { eventId, seniorId, actorId, recipients });
    await client.query('COMMIT');
    return { eventId, created: true };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function getLostPersonPosition(db, eventId, actorId, consentVersion = null) {
  const { rows } = await db.query(
    `SELECT event.id AS event_id, position.latitude, position.longitude,
            position.accuracy_meters, position.captured_at, position.source
     FROM app_lost_person_events event
     JOIN app_users senior ON senior.id = event.senior_user_id AND senior.role = 'senior' AND senior.is_active = TRUE
     JOIN app_lost_person_consent consent ON consent.senior_user_id = senior.id AND consent.consented = TRUE
     LEFT JOIN LATERAL (
       SELECT latitude, longitude, accuracy_meters, captured_at, source
       FROM app_lost_person_positions WHERE event_id = event.id
       ORDER BY captured_at DESC, created_at DESC LIMIT 1
     ) position ON TRUE
     WHERE event.id = $1 AND event.status = 'active'
       AND ($3::text IS NULL OR (event.consent_version = $3 AND consent.consent_version = $3))
       AND (event.expires_at IS NULL OR event.expires_at > CURRENT_TIMESTAMP)
       AND (event.senior_user_id = $2 OR (
         EXISTS (
           SELECT 1 FROM app_lost_person_recipients recipient
           JOIN app_lost_person_allowed_recipients allowed
             ON allowed.senior_user_id = event.senior_user_id AND allowed.recipient_user_id = recipient.recipient_user_id
           WHERE recipient.event_id = event.id AND recipient.recipient_user_id = $2
         )
         AND EXISTS (
           SELECT 1 FROM (${eligibleRecipientsSql('event.senior_user_id')}) eligible
           JOIN app_lost_person_allowed_recipients allowed
             ON allowed.senior_user_id = event.senior_user_id AND allowed.recipient_user_id = eligible.id
            AND allowed.relationship_at = eligible.relationship_at
           WHERE eligible.id = $2
         )
       ))`,
    [eventId, actorId, consentVersion]
  );
  if (!rows[0]) return null;
  const row = rows[0];
  return {
    eventId: row.event_id,
    position: row.latitude === null ? null : {
      latitude: row.latitude, longitude: row.longitude, accuracyMeters: row.accuracy_meters,
      capturedAt: row.captured_at, source: row.source
    }
  };
}

async function mayNotifyLostPerson(db, eventId, userId) {
  const { rows } = await db.query(
    `SELECT 1
     FROM app_lost_person_events event
     JOIN app_users senior ON senior.id = event.senior_user_id
       AND senior.role = 'senior' AND senior.is_active = TRUE
     JOIN app_users recipient ON recipient.id = $2 AND recipient.is_active = TRUE
     JOIN app_lost_person_consent consent ON consent.senior_user_id = senior.id AND consent.consented = TRUE
     WHERE event.id = $1 AND event.status = 'active'
       AND (event.expires_at IS NULL OR event.expires_at > CURRENT_TIMESTAMP)
       AND (event.senior_user_id = recipient.id OR (
         EXISTS (
           SELECT 1 FROM app_lost_person_recipients event_recipient
           WHERE event_recipient.event_id = event.id AND event_recipient.recipient_user_id = recipient.id
         )
         AND EXISTS (
           SELECT 1 FROM (${eligibleRecipientsSql('event.senior_user_id')}) eligible
           JOIN app_lost_person_allowed_recipients allowed
             ON allowed.senior_user_id = event.senior_user_id AND allowed.recipient_user_id = eligible.id
            AND allowed.relationship_at = eligible.relationship_at
           WHERE eligible.id = recipient.id
         )
       ))`,
    [eventId, userId]
  );
  return rows.length > 0;
}

async function closeLostPersonEvent(pool, eventId, actorId, reason) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE app_lost_person_events event
       SET status = 'closed', closed_at = CURRENT_TIMESTAMP, closed_by = $2, close_reason = $3
       WHERE event.id = $1 AND event.status = 'active'
         AND (event.senior_user_id = $2 OR EXISTS (
           SELECT 1 FROM app_lost_person_recipients recipient
           WHERE recipient.event_id = event.id AND recipient.recipient_user_id = $2
             AND EXISTS (
               SELECT 1 FROM app_lost_person_allowed_recipients allowed
               JOIN app_lost_person_consent consent ON consent.senior_user_id = allowed.senior_user_id
               WHERE allowed.senior_user_id = event.senior_user_id
                 AND allowed.recipient_user_id = $2 AND consent.consented = TRUE
             )
             AND EXISTS (
               SELECT 1 FROM (${eligibleRecipientsSql('event.senior_user_id')}) eligible
               JOIN app_lost_person_allowed_recipients allowed
                 ON allowed.senior_user_id = event.senior_user_id AND allowed.recipient_user_id = eligible.id
                AND allowed.relationship_at = eligible.relationship_at
               WHERE eligible.id = $2
             )
         ))
       RETURNING id, status, closed_at`,
      [eventId, actorId, reason]
    );
    if (rows[0]) {
      await client.query('DELETE FROM app_lost_person_positions WHERE event_id = $1', [eventId]);
      await client.query(
        `UPDATE app_lost_person_recipients SET delivery_status = 'closed' WHERE event_id = $1`,
        [eventId]
      );
    }
    await client.query('COMMIT');
    return rows[0] || null;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  eligibleRecipientsSql,
  listLostPersonRecipients,
  setLostPersonRecipients,
  setLostPersonConsent,
  createLostPersonDeviceGrant,
  cancelLostPersonDeviceGrantAttempt,
  getLostPersonDeviceGrant,
  revokeLostPersonDeviceGrant,
  getLostPersonDeviceSearch,
  recordLostPersonDevicePosition,
  validLostPersonPosition,
  startLostPersonEvent,
  getLostPersonPosition,
  mayNotifyLostPerson,
  closeLostPersonEvent
};
