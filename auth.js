const { promisify } = require('node:util');
const {
  createHash,
  randomBytes,
  randomUUID,
  scrypt: scryptCallback,
  timingSafeEqual
} = require('node:crypto');
const { LOST_PERSON_WEB_FEATURE_ENABLED, LOST_PERSON_WEB_CONSENT_VERSION } = require('./lost-person-feature');
const { getCountryTimeZones } = require('./agenda-timezone');

const scrypt = promisify(scryptCallback);
const SESSION_DURATION_DAYS = 30;
const TERMS_VERSION = '2026-11-03.1';
const PASSWORD_LENGTH = 64;
const PASSWORD_MIN_LENGTH = 12;
const DUMMY_SALT = Buffer.alloc(16, 1);
const DUMMY_HASH = Buffer.alloc(PASSWORD_LENGTH, 1);
const roles = new Set(['senior', 'aidant', 'pro', 'establishment']);

class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function lockAuditActor(client, actorId) {
  if (!actorId) throw new AuthError(401, 'Cette session n’est plus active.');
  const { rows } = await client.query('SELECT id FROM app_users WHERE id = $1 AND is_active = TRUE FOR SHARE', [actorId]);
  if (!rows.length) throw new AuthError(401, 'Cette session n’est plus active.');
}

function validateTabletSettings(tabletInterest, postalAddress, { requireAddress = false } = {}) {
  if (!['none', 'purchase', 'purchase_premium', 'rental_premium'].includes(tabletInterest)) {
    throw new AuthError(400, 'Indiquez votre choix concernant la tablette.');
  }
  let address = null;
  if (postalAddress !== undefined && postalAddress !== null) {
    const limits = { street: 300, postalCode: 20, city: 120, country: 120 };
    if (typeof postalAddress !== 'object' || Array.isArray(postalAddress) ||
        Object.entries(limits).some(([key, limit]) =>
          typeof postalAddress[key] !== 'string' || !postalAddress[key].trim() ||
          postalAddress[key].trim().length > limit || /[\u0000-\u001f\u007f]/.test(postalAddress[key]))) {
      throw new AuthError(400, 'Complétez toute votre adresse postale.');
    }
    address = Object.fromEntries(Object.keys(limits).map(key => [key, postalAddress[key].trim()]));
  }
  if ((requireAddress || tabletInterest !== 'none') && !address) {
    throw new AuthError(400, 'Complétez toute votre adresse postale.');
  }
  return address;
}

function validateResidentLocation(value = {}) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AuthError(400, 'Vérifiez la chambre, l’étage et l’aile.');
  }
  const { roomNumber, floor, wing } = value;
  const fields = { roomNumber, floor, wing };
  const limits = { roomNumber: 40, floor: 40, wing: 80 };
  if (Object.entries(fields).some(([key, value]) => value != null &&
      (typeof value !== 'string' || value.trim().length > limits[key] || /[\u0000-\u001f\u007f]/.test(value)))) {
    throw new AuthError(400, 'Vérifiez la chambre (40 caractères maximum), l’étage (40) et l’aile (80).');
  }
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value?.trim() || null]));
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

async function hashPassword(password, salt = randomBytes(16)) {
  const hash = await scrypt(password, salt, PASSWORD_LENGTH);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

async function verifyPassword(password, salt, expectedHash) {
  const actualHash = await scrypt(password, Buffer.from(salt, 'hex'), PASSWORD_LENGTH);
  const expected = Buffer.from(expectedHash, 'hex');
  return actualHash.length === expected.length && timingSafeEqual(actualHash, expected);
}

function createAuthService(pool) {
  let schemaInitialization;

  async function ensureSchema() {
    if (!pool) {
      throw new AuthError(503, 'Le service de connexion n’est pas configuré.');
    }

    if (!schemaInitialization) {
      schemaInitialization = pool.query(`
        SET LOCAL lock_timeout = '5s';
        SET LOCAL statement_timeout = '30s';
        CREATE TABLE IF NOT EXISTS senior_profiles (
          id UUID PRIMARY KEY,
          name VARCHAR(120) NOT NULL,
          home_city VARCHAR(120),
          home_address VARCHAR(500),
          home_address_share_consent BOOLEAN NOT NULL DEFAULT FALSE,
          home_address_share_consented_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE senior_profiles
          ADD COLUMN IF NOT EXISTS home_city VARCHAR(120),
          ADD COLUMN IF NOT EXISTS home_address VARCHAR(500),
          ADD COLUMN IF NOT EXISTS home_address_share_consent BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS home_address_share_consented_at TIMESTAMPTZ;
        CREATE TABLE IF NOT EXISTS app_users (
          id UUID PRIMARY KEY,
          senior_id UUID NOT NULL UNIQUE REFERENCES senior_profiles(id) ON DELETE CASCADE,
          name VARCHAR(120) NOT NULL,
          email VARCHAR(254) NOT NULL UNIQUE,
          role VARCHAR(16) NOT NULL CHECK (role IN ('senior', 'aidant', 'pro', 'establishment', 'staff')),
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          verification_status VARCHAR(16) NOT NULL DEFAULT 'approved'
            CHECK (verification_status IN ('pending', 'approved', 'rejected')),
          verification_reviewed_at TIMESTAMPTZ,
          verification_reviewed_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
          verification_rejection_reason VARCHAR(500),
          home_latitude DOUBLE PRECISION,
          home_longitude DOUBLE PRECISION,
          service_radius_km SMALLINT NOT NULL DEFAULT 30 CHECK (service_radius_km BETWEEN 1 AND 500),
          premium_status VARCHAR(16) NOT NULL DEFAULT 'inactive'
            CHECK (premium_status IN ('inactive', 'active', 'trial', 'expired')),
          premium_until TIMESTAMPTZ,
          password_salt CHAR(32) NOT NULL,
          password_hash CHAR(128) NOT NULL,
          terms_accepted_at TIMESTAMPTZ,
          terms_version VARCHAR(32),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_users DROP CONSTRAINT IF EXISTS app_users_role_check;
        ALTER TABLE app_users ADD CONSTRAINT app_users_role_check
          CHECK (role IN ('senior', 'aidant', 'pro', 'establishment', 'staff'));
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS establishment_subscription_active BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS establishment_user_count INTEGER
          CHECK (establishment_user_count BETWEEN 1 AND 100000);
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS admin_password_change_required BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS created_by_admin UUID REFERENCES app_users(id) ON DELETE SET NULL;
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS room_number VARCHAR(40);
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS floor VARCHAR(40);
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS wing VARCHAR(80);
        ALTER TABLE app_users ALTER COLUMN email DROP NOT NULL;
        CREATE TABLE IF NOT EXISTS establishment_resident_accounts (
          resident_user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          establishment_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          identifier VARCHAR(32) NOT NULL UNIQUE,
          birth_date DATE NOT NULL,
          staff_access_role VARCHAR(24) NOT NULL DEFAULT 'care'
            CHECK (staff_access_role IN ('care', 'access_manager')),
          password_change_required BOOLEAN NOT NULL DEFAULT TRUE,
          failed_attempts INTEGER NOT NULL DEFAULT 0,
          locked_until TIMESTAMPTZ
        );
        ALTER TABLE establishment_resident_accounts
          ADD COLUMN IF NOT EXISTS staff_access_role VARCHAR(24) NOT NULL DEFAULT 'care'
          CHECK (staff_access_role IN ('care', 'access_manager'));
        ALTER TABLE establishment_resident_accounts ENABLE ROW LEVEL SECURITY;
        CREATE TABLE IF NOT EXISTS establishment_account_audit (
          id UUID PRIMARY KEY,
          establishment_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          target_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          actor_user_id UUID REFERENCES app_users(id) ON DELETE SET NULL,
          action VARCHAR(32) NOT NULL CHECK (action IN ('create', 'reset_password', 'suspend', 'reactivate', 'role_change')),
          detail VARCHAR(24),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS establishment_account_audit_owner_idx
          ON establishment_account_audit (establishment_user_id, created_at DESC, id DESC);
        ALTER TABLE establishment_account_audit ENABLE ROW LEVEL SECURITY;
        CREATE TABLE IF NOT EXISTS establishment_care_consent (
          resident_user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          establishment_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          consented_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
          consented_at TIMESTAMPTZ,
          revoked_at TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS establishment_care_entries (
          id UUID PRIMARY KEY,
          resident_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          establishment_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          author_user_id UUID REFERENCES app_users(id) ON DELETE SET NULL,
          author_name VARCHAR(120) NOT NULL,
          kind VARCHAR(16) NOT NULL CHECK (kind IN ('transmission', 'message')),
          content VARCHAR(2000) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS establishment_care_message_views (
          entry_id UUID NOT NULL REFERENCES establishment_care_entries(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          read_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          hidden_at TIMESTAMPTZ,
          PRIMARY KEY (entry_id, user_id)
        );
        ALTER TABLE establishment_care_message_views ENABLE ROW LEVEL SECURITY;
        CREATE TABLE IF NOT EXISTS establishment_care_audit (
          id UUID PRIMARY KEY,
          resident_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          user_id UUID REFERENCES app_users(id) ON DELETE SET NULL,
          action VARCHAR(32) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE establishment_care_audit ADD COLUMN IF NOT EXISTS establishment_user_id UUID REFERENCES app_users(id) ON DELETE SET NULL;
        ALTER TABLE establishment_care_consent ENABLE ROW LEVEL SECURITY;
        ALTER TABLE establishment_care_entries ENABLE ROW LEVEL SECURITY;
        ALTER TABLE establishment_care_audit ENABLE ROW LEVEL SECURITY;
        CREATE TABLE IF NOT EXISTS establishment_care_consultations (
          id UUID PRIMARY KEY,
          resident_user_id UUID NOT NULL,
          establishment_user_id UUID NOT NULL,
          user_id UUID NOT NULL,
          user_name VARCHAR(120) NOT NULL,
          user_role VARCHAR(16) NOT NULL CHECK (user_role IN ('senior', 'aidant', 'staff')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS establishment_care_consultations_resident_idx
          ON establishment_care_consultations (establishment_user_id, resident_user_id, created_at DESC, id DESC);
        ALTER TABLE establishment_care_consultations ENABLE ROW LEVEL SECURITY;
        CREATE OR REPLACE FUNCTION prevent_care_consultation_changes() RETURNS TRIGGER AS $$
        BEGIN
          RAISE EXCEPTION 'L’historique des consultations ne peut être modifié ni supprimé.'
            USING ERRCODE = '55000';
        END;
        $$ LANGUAGE plpgsql;
        DROP TRIGGER IF EXISTS care_consultations_immutable ON establishment_care_consultations;
        CREATE TRIGGER care_consultations_immutable
          BEFORE UPDATE OR DELETE OR TRUNCATE ON establishment_care_consultations
          FOR EACH STATEMENT EXECUTE FUNCTION prevent_care_consultation_changes();
        CREATE TABLE IF NOT EXISTS establishment_profiles (
          user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          name VARCHAR(120) NOT NULL,
          description VARCHAR(1000) NOT NULL DEFAULT '',
          address VARCHAR(300) NOT NULL DEFAULT '',
          phone VARCHAR(40) NOT NULL DEFAULT '',
          email VARCHAR(254) NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE establishment_profiles
          ADD COLUMN IF NOT EXISTS tablet_interest VARCHAR(16) NOT NULL DEFAULT 'none'
            CHECK (tablet_interest IN ('none', 'rental', 'purchase')),
          ADD COLUMN IF NOT EXISTS tablet_quantity INTEGER CHECK (tablet_quantity BETWEEN 1 AND 1000);
        CREATE TABLE IF NOT EXISTS establishment_contacts (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          category VARCHAR(16) NOT NULL CHECK (category IN ('resident', 'caregiver', 'intervenant')),
          name VARCHAR(120) NOT NULL,
          phone VARCHAR(40) NOT NULL DEFAULT '',
          email VARCHAR(254) NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE establishment_contacts DROP CONSTRAINT IF EXISTS establishment_contacts_category_check;
        ALTER TABLE establishment_contacts ADD CONSTRAINT establishment_contacts_category_check
          CHECK (category IN ('resident', 'caregiver', 'intervenant'));
        CREATE INDEX IF NOT EXISTS establishment_contacts_owner_idx ON establishment_contacts (user_id);
        ALTER TABLE establishment_profiles ENABLE ROW LEVEL SECURITY;
        ALTER TABLE establishment_contacts ENABLE ROW LEVEL SECURITY;
        CREATE TABLE IF NOT EXISTS establishment_registration_documents (
          user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          country VARCHAR(120) NOT NULL,
          revision UUID NOT NULL,
          content_type VARCHAR(32) NOT NULL,
          file_data BYTEA NOT NULL,
          uploaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE establishment_registration_documents ENABLE ROW LEVEL SECURITY;
        ALTER TABLE establishment_registration_documents
          ADD COLUMN IF NOT EXISTS file_name VARCHAR(255),
          ADD COLUMN IF NOT EXISTS verification_status VARCHAR(16) CHECK (verification_status IN ('pending', 'approved', 'rejected')),
          ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS verified_by UUID REFERENCES app_users(id) ON DELETE SET NULL;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS terms_version VARCHAR(32);
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS first_name VARCHAR(120),
          ADD COLUMN IF NOT EXISTS last_name VARCHAR(120);
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS civility VARCHAR(16) NOT NULL DEFAULT 'unspecified'
            CHECK (civility IN ('mr', 'mrs', 'unspecified')),
          ADD COLUMN IF NOT EXISTS account_photo BYTEA,
          ADD COLUMN IF NOT EXISTS account_photo_content_type VARCHAR(32),
          ADD COLUMN IF NOT EXISTS share_account_photo BOOLEAN NOT NULL DEFAULT TRUE;
        ALTER TABLE app_users ALTER COLUMN share_account_photo SET DEFAULT TRUE;
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS birth_date DATE;
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS birth_event_id UUID;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS verification_status VARCHAR(16) NOT NULL DEFAULT 'approved',
          ADD COLUMN IF NOT EXISTS verification_reviewed_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS verification_reviewed_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS verification_rejection_reason VARCHAR(500);
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS is_legal_guardian BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS guardian_verification_status VARCHAR(16) NOT NULL DEFAULT 'not_required'
            CHECK (guardian_verification_status IN ('not_required', 'pending', 'approved', 'rejected')),
          ADD COLUMN IF NOT EXISTS guardian_reviewed_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS guardian_reviewed_by UUID REFERENCES app_users(id) ON DELETE SET NULL;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS home_latitude DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS home_longitude DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS service_radius_km SMALLINT NOT NULL DEFAULT 30;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS account_commune_name VARCHAR(120),
          ADD COLUMN IF NOT EXISTS account_commune_code VARCHAR(5),
          ADD COLUMN IF NOT EXISTS account_commune_latitude DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS account_commune_longitude DOUBLE PRECISION;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS delivery_street VARCHAR(300),
          ADD COLUMN IF NOT EXISTS delivery_postal_code VARCHAR(20),
          ADD COLUMN IF NOT EXISTS delivery_city VARCHAR(120),
          ADD COLUMN IF NOT EXISTS delivery_country VARCHAR(120),
          ADD COLUMN IF NOT EXISTS tablet_purchase_interest VARCHAR(24) NOT NULL DEFAULT 'none';
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS weather_commune_name VARCHAR(120),
          ADD COLUMN IF NOT EXISTS weather_commune_latitude DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS weather_commune_longitude DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS weather_commune_updated_at TIMESTAMPTZ;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS daily_interests JSONB,
          ADD COLUMN IF NOT EXISTS daily_interest_text VARCHAR(200);
        CREATE TABLE IF NOT EXISTS app_discovery_favorites (
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          kind VARCHAR(10) NOT NULL CHECK (kind IN ('photo', 'musique', 'recette')),
          item_id VARCHAR(120) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (user_id, kind, item_id)
        );
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS notification_phone VARCHAR(16),
          ADD COLUMN IF NOT EXISTS email_notifications_enabled BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS sms_notifications_enabled BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS email_notifications_consent_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS sms_notifications_consent_at TIMESTAMPTZ;
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS task_reminders_enabled BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS discovery_reminder_frequency VARCHAR(8) NOT NULL DEFAULT 'off'
            CHECK (discovery_reminder_frequency IN ('off', 'daily', 'weekly')),
          ADD COLUMN IF NOT EXISTS discovery_reminder_next_date DATE;
        CREATE INDEX IF NOT EXISTS app_users_discovery_reminder_due_idx
          ON app_users (discovery_reminder_next_date, id)
          WHERE discovery_reminder_frequency IN ('daily', 'weekly') AND is_active = TRUE;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS daily_digest_enabled BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS daily_digest_last_sent DATE;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS planning_google_sync_enabled BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS premium_status VARCHAR(16) NOT NULL DEFAULT 'inactive'
          CHECK (premium_status IN ('inactive', 'active', 'trial', 'expired')),
          ADD COLUMN IF NOT EXISTS premium_until TIMESTAMPTZ;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS directory_listed BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS directory_activity VARCHAR(160),
          ADD COLUMN IF NOT EXISTS directory_description VARCHAR(500),
          ADD COLUMN IF NOT EXISTS directory_city VARCHAR(120),
          ADD COLUMN IF NOT EXISTS profile_photo_url TEXT,
          ADD COLUMN IF NOT EXISTS profile_photo BYTEA,
          ADD COLUMN IF NOT EXISTS profile_photo_content_type VARCHAR(64),
          ADD COLUMN IF NOT EXISTS profile_photo_updated_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS appointment_duration_minutes SMALLINT NOT NULL DEFAULT 60,
          ADD COLUMN IF NOT EXISTS appointment_timezone VARCHAR(64) NOT NULL DEFAULT 'Europe/Paris',
          ADD COLUMN IF NOT EXISTS appointment_weekly_hours JSONB NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS google_calendar_refresh_token TEXT,
          ADD COLUMN IF NOT EXISTS google_calendar_connected_at TIMESTAMPTZ;
        ALTER TABLE app_users
          ADD COLUMN IF NOT EXISTS agenda_country CHAR(2),
          ADD COLUMN IF NOT EXISTS agenda_timezone VARCHAR(64);
        UPDATE app_users
        SET verification_status = 'pending'
        WHERE role = 'pro'
          AND verification_status = 'approved'
          AND verification_reviewed_at IS NULL;
        CREATE TABLE IF NOT EXISTS app_professional_verification_documents (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          document_type VARCHAR(24) NOT NULL CHECK (document_type IN ('identity', 'kbis')),
          content_type VARCHAR(64) NOT NULL CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
          file_data BYTEA NOT NULL,
          uploaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (user_id, document_type)
        );
        CREATE TABLE IF NOT EXISTS app_legal_guardian_verification_documents (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          document_type VARCHAR(24) NOT NULL CHECK (document_type IN ('identity', 'guardianship')),
          content_type VARCHAR(64) NOT NULL CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
          file_data BYTEA NOT NULL,
          uploaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (user_id, document_type)
        );
        CREATE TABLE IF NOT EXISTS app_aidant_senior_links (
          aidant_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          senior_profile_id UUID NOT NULL REFERENCES senior_profiles(id) ON DELETE CASCADE,
          linked_by UUID NOT NULL REFERENCES app_users(id),
          linked_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (aidant_user_id, senior_profile_id)
        );
        ALTER TABLE app_aidant_senior_links
          ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;
        CREATE INDEX IF NOT EXISTS app_aidant_senior_links_profile_idx
          ON app_aidant_senior_links (senior_profile_id, aidant_user_id);
        CREATE TABLE IF NOT EXISTS app_admin_account_metadata (
          user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          country VARCHAR(120),
          tablet_status VARCHAR(16) NOT NULL DEFAULT 'unknown'
            CHECK (tablet_status IN ('unknown', 'none', 'ordered', 'shipped', 'delivered', 'returned')),
          tablet_ordered_on DATE,
          tablet_shipped_on DATE,
          tablet_received_on DATE,
          tablet_returned_on DATE,
          tablet_model VARCHAR(120),
          tablet_reference VARCHAR(120),
          tablet_email_pending_at TIMESTAMPTZ,
          tablet_email_sent_at TIMESTAMPTZ,
          tablet_email_revision TIMESTAMPTZ,
          tablet_email_status VARCHAR(16),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_by UUID REFERENCES app_users(id) ON DELETE SET NULL
        );
        ALTER TABLE app_admin_account_metadata
          ADD COLUMN IF NOT EXISTS tablet_ordered_on DATE,
          ADD COLUMN IF NOT EXISTS tablet_shipped_on DATE,
          ADD COLUMN IF NOT EXISTS tablet_email_pending_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS tablet_email_sent_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS tablet_email_revision TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS tablet_email_status VARCHAR(16);
        ALTER TABLE app_admin_account_metadata DROP CONSTRAINT IF EXISTS app_admin_account_metadata_tablet_status_check;
        ALTER TABLE app_admin_account_metadata ADD CONSTRAINT app_admin_account_metadata_tablet_status_check
          CHECK (tablet_status IN ('unknown', 'none', 'ordered', 'shipped', 'delivered', 'returned'));
        ALTER TABLE app_admin_account_metadata ENABLE ROW LEVEL SECURITY;
        CREATE TABLE IF NOT EXISTS app_admin_tablet_transactions (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          kind VARCHAR(8) NOT NULL CHECK (kind IN ('sale', 'rental')),
          quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
          started_on DATE NOT NULL,
          ended_on DATE CHECK (ended_on IS NULL OR (kind = 'rental' AND ended_on >= started_on)),
          cancelled_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_by UUID REFERENCES app_users(id) ON DELETE SET NULL
        );
        CREATE INDEX IF NOT EXISTS app_admin_tablet_transactions_user_idx ON app_admin_tablet_transactions (user_id);
        ALTER TABLE app_admin_tablet_transactions ENABLE ROW LEVEL SECURITY;
        CREATE TABLE IF NOT EXISTS app_family_photos (
          id UUID PRIMARY KEY,
          senior_profile_id UUID NOT NULL REFERENCES senior_profiles(id) ON DELETE CASCADE,
          author_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          content_type VARCHAR(32) NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
          file_data BYTEA NOT NULL,
          approved BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS app_family_photos_profile_idx
          ON app_family_photos (senior_profile_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS app_aidant_link_requests (
          id UUID PRIMARY KEY,
          aidant_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          senior_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          status VARCHAR(16) NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'accepted', 'declined')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          resolved_at TIMESTAMPTZ
        );
        ALTER TABLE app_aidant_link_requests
          ADD COLUMN IF NOT EXISTS confirmed_by_admin UUID REFERENCES app_users(id) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS admin_confirmation_note TEXT;
        CREATE UNIQUE INDEX IF NOT EXISTS app_aidant_link_requests_pending_idx
          ON app_aidant_link_requests (aidant_user_id, senior_user_id)
          WHERE status = 'pending';
        CREATE TABLE IF NOT EXISTS app_aidant_unlink_requests (
          id UUID PRIMARY KEY,
          aidant_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          senior_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          requested_by VARCHAR(16) NOT NULL CHECK (requested_by IN ('aidant', 'senior')),
          status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed')),
          code_hash CHAR(64),
          code_expires_at TIMESTAMPTZ,
          code_sent_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          resolved_at TIMESTAMPTZ
        );
        CREATE UNIQUE INDEX IF NOT EXISTS app_aidant_unlink_requests_pending_idx
          ON app_aidant_unlink_requests (aidant_user_id, senior_user_id)
          WHERE status = 'pending';
        CREATE TABLE IF NOT EXISTS app_notifications (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          notification_type VARCHAR(64) NOT NULL,
          title VARCHAR(160) NOT NULL,
          message VARCHAR(500) NOT NULL,
          entity_type VARCHAR(64),
          entity_id UUID,
          read_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS app_lost_person_consent (
          senior_user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          consented BOOLEAN NOT NULL DEFAULT FALSE,
          consented_at TIMESTAMPTZ,
          revoked_at TIMESTAMPTZ,
          consent_version VARCHAR(32) NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS app_lost_person_allowed_recipients (
          senior_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          recipient_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          authorized_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          relationship_at TIMESTAMPTZ,
          PRIMARY KEY (senior_user_id, recipient_user_id),
          CHECK (senior_user_id <> recipient_user_id)
        );
        ALTER TABLE app_lost_person_allowed_recipients ADD COLUMN IF NOT EXISTS relationship_at TIMESTAMPTZ;
        CREATE TABLE IF NOT EXISTS app_lost_person_events (
          id UUID PRIMARY KEY,
          senior_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          status VARCHAR(16) NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'closed', 'expired', 'failed')),
          opened_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          closed_at TIMESTAMPTZ,
          closed_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
          close_reason VARCHAR(32),
          expires_at TIMESTAMPTZ,
          consent_version VARCHAR(32) NOT NULL
        );
        ALTER TABLE app_lost_person_events ALTER COLUMN expires_at DROP NOT NULL;
        CREATE INDEX IF NOT EXISTS app_lost_person_events_senior_active_idx
          ON app_lost_person_events (senior_user_id, opened_at DESC)
          WHERE status = 'active';
        CREATE TABLE IF NOT EXISTS app_lost_person_positions (
          id UUID PRIMARY KEY,
          event_id UUID NOT NULL REFERENCES app_lost_person_events(id) ON DELETE CASCADE,
          latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
          longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
          accuracy_meters DOUBLE PRECISION CHECK (accuracy_meters IS NULL OR accuracy_meters >= 0),
          captured_at TIMESTAMPTZ NOT NULL,
          source VARCHAR(16) NOT NULL CHECK (source IN ('device', 'address')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS app_lost_person_positions_event_idx
          ON app_lost_person_positions (event_id, captured_at DESC);
        CREATE TABLE IF NOT EXISTS app_lost_person_recipients (
          event_id UUID NOT NULL REFERENCES app_lost_person_events(id) ON DELETE CASCADE,
          recipient_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          recipient_kind VARCHAR(16) NOT NULL CHECK (recipient_kind IN ('aidant', 'guardian', 'establishment')),
          notified_at TIMESTAMPTZ,
          acknowledged_at TIMESTAMPTZ,
          delivery_status VARCHAR(16) NOT NULL DEFAULT 'pending'
            CHECK (delivery_status IN ('pending', 'queued', 'delivered', 'failed', 'closed')),
          PRIMARY KEY (event_id, recipient_user_id)
        );
        ALTER TABLE app_lost_person_recipients
          DROP CONSTRAINT IF EXISTS app_lost_person_recipients_recipient_kind_check;
        ALTER TABLE app_lost_person_recipients
          ADD CONSTRAINT app_lost_person_recipients_recipient_kind_check
          CHECK (recipient_kind IN ('aidant', 'guardian', 'establishment'));
        CREATE TABLE IF NOT EXISTS app_site_alert_state (
          area VARCHAR(32) PRIMARY KEY,
          last_sent_at TIMESTAMPTZ NOT NULL
        );
        ALTER TABLE app_notifications
          ALTER COLUMN notification_type TYPE VARCHAR(64),
          ALTER COLUMN entity_type TYPE VARCHAR(64);
        ALTER TABLE app_notifications ADD COLUMN IF NOT EXISTS association_reviewed_at TIMESTAMPTZ;
        CREATE TABLE IF NOT EXISTS app_private_messages (
          id UUID PRIMARY KEY,
          sender_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          recipient_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          body VARCHAR(2000) NOT NULL,
          read_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CHECK (sender_id <> recipient_id)
        );
        ALTER TABLE app_private_messages
          ADD COLUMN IF NOT EXISTS sender_hidden_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS recipient_hidden_at TIMESTAMPTZ;
        CREATE INDEX IF NOT EXISTS app_private_messages_participants_date_idx
          ON app_private_messages (sender_id, recipient_id, created_at);
        CREATE TABLE IF NOT EXISTS app_safety_messages (
          id UUID PRIMARY KEY,
          senior_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          recipient_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          notification_id UUID REFERENCES app_notifications(id) ON DELETE SET NULL,
          body VARCHAR(2000) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_safety_messages
          ADD COLUMN IF NOT EXISTS notification_id UUID REFERENCES app_notifications(id) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;
        CREATE INDEX IF NOT EXISTS app_safety_messages_recipient_date_idx
          ON app_safety_messages (recipient_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS app_safety_messages_notification_idx
          ON app_safety_messages (notification_id);
        CREATE TABLE IF NOT EXISTS app_shopping_lists (
          user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          content VARCHAR(1800) NOT NULL,
          revision BIGINT NOT NULL DEFAULT 1,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_shopping_lists
          ADD COLUMN IF NOT EXISTS revision BIGINT NOT NULL DEFAULT 1,
          ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
        CREATE TABLE IF NOT EXISTS app_shopping_list_shares (
          owner_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          recipient_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          granted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (owner_user_id, recipient_user_id),
          CHECK (owner_user_id <> recipient_user_id)
        );
        CREATE INDEX IF NOT EXISTS app_shopping_list_shares_recipient_idx
          ON app_shopping_list_shares (recipient_user_id, owner_user_id);
        CREATE TABLE IF NOT EXISTS app_google_calendar_oauth_states (
          state_hash CHAR(64) PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS app_user_contacts (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          contact_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          nickname VARCHAR(80),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (user_id, contact_user_id),
          CHECK (user_id <> contact_user_id)
        );
        CREATE TABLE IF NOT EXISTS app_urgent_call_preferences (
          user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          phone VARCHAR(16) NOT NULL,
          enabled BOOLEAN NOT NULL DEFAULT FALSE,
          verified_at TIMESTAMPTZ,
          challenge_id UUID NOT NULL,
          requested_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          verification_attempts INTEGER NOT NULL DEFAULT 0,
          request_count INTEGER NOT NULL DEFAULT 1,
          window_started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS app_urgent_calls (
          id UUID PRIMARY KEY,
          senior_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          session_token_hash CHAR(64) NOT NULL,
          parent_sid VARCHAR(34) UNIQUE,
          dial_position INTEGER NOT NULL DEFAULT -1,
          status VARCHAR(24) NOT NULL DEFAULT 'prepared'
            CHECK (status IN ('prepared', 'calling', 'accepted', 'unanswered', 'ended')),
          accepted_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
          accepted_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_urgent_calls ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;
        CREATE INDEX IF NOT EXISTS app_urgent_calls_senior_date_idx
          ON app_urgent_calls (senior_user_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS app_urgent_call_targets (
          call_id UUID NOT NULL REFERENCES app_urgent_calls(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          aidant_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          phone VARCHAR(16) NOT NULL,
          PRIMARY KEY (call_id, position)
        );
        ALTER TABLE app_user_contacts ADD COLUMN IF NOT EXISTS phone VARCHAR(40);
        ALTER TABLE app_user_contacts
          ADD COLUMN IF NOT EXISTS first_name VARCHAR(120),
          ADD COLUMN IF NOT EXISTS last_name VARCHAR(120),
          ADD COLUMN IF NOT EXISTS email VARCHAR(254),
          ADD COLUMN IF NOT EXISTS birth_date DATE,
          ADD COLUMN IF NOT EXISTS city VARCHAR(120),
          ADD COLUMN IF NOT EXISTS postal_code VARCHAR(20),
          ADD COLUMN IF NOT EXISTS private_photo BYTEA,
          ADD COLUMN IF NOT EXISTS private_photo_content_type VARCHAR(32);
        CREATE TABLE IF NOT EXISTS app_wellbeing_checkins (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          checkin_date DATE NOT NULL,
          response VARCHAR(1200) NOT NULL,
          assistant_reply VARCHAR(800) NOT NULL,
          safety_concern BOOLEAN NOT NULL DEFAULT FALSE,
          safety_check_status VARCHAR(24) NOT NULL DEFAULT 'not_needed'
            CHECK (safety_check_status IN
              ('not_needed', 'awaiting_response', 'safe', 'needs_help', 'no_response', 'emergency_confirmed')),
          safety_notified_aidants INTEGER NOT NULL DEFAULT 0,
          emergency_number VARCHAR(3) CHECK (emergency_number IN ('18', '112')),
          expires_at TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '30 days'),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (user_id, checkin_date)
        );
        ALTER TABLE app_wellbeing_checkins
          ADD COLUMN IF NOT EXISTS safety_concern BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS safety_check_status VARCHAR(24) NOT NULL DEFAULT 'not_needed'
            CHECK (safety_check_status IN
              ('not_needed', 'awaiting_response', 'safe', 'needs_help', 'no_response', 'emergency_confirmed')),
          ADD COLUMN IF NOT EXISTS safety_notified_aidants INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS emergency_number VARCHAR(3)
            CHECK (emergency_number IN ('18', '112'));
        CREATE TABLE IF NOT EXISTS app_wellbeing_checkin_shares (
          checkin_id UUID NOT NULL REFERENCES app_wellbeing_checkins(id) ON DELETE CASCADE,
          recipient_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          consented_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (checkin_id, recipient_user_id)
        );
        CREATE INDEX IF NOT EXISTS app_wellbeing_checkins_expiry_idx
          ON app_wellbeing_checkins (expires_at);
        CREATE INDEX IF NOT EXISTS app_wellbeing_shares_recipient_idx
          ON app_wellbeing_checkin_shares (recipient_user_id, consented_at DESC);
        CREATE TABLE IF NOT EXISTS app_video_calls (
          id UUID PRIMARY KEY,
          caller_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          callee_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          room_name VARCHAR(160) NOT NULL,
          room_url TEXT,
          status VARCHAR(16) NOT NULL DEFAULT 'created'
            CHECK (status IN ('created', 'ringing', 'connected', 'ended')),
          started_at TIMESTAMPTZ,
          ended_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS app_directory_bookings (
          id UUID PRIMARY KEY,
          requester_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          professional_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          scheduled_at TIMESTAMPTZ NOT NULL,
          duration_minutes SMALLINT NOT NULL CHECK (duration_minutes BETWEEN 15 AND 240),
          google_event_id VARCHAR(256) NOT NULL,
          status VARCHAR(16) NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'confirmed', 'declined', 'expired')),
          hold_expires_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CHECK ((status = 'pending' AND hold_expires_at IS NOT NULL) OR
                 (status != 'pending' AND hold_expires_at IS NULL))
        );
        ALTER TABLE app_directory_bookings
          ALTER COLUMN google_event_id DROP NOT NULL;
        CREATE TABLE IF NOT EXISTS app_external_professionals (
          id UUID PRIMARY KEY,
          name VARCHAR(120) NOT NULL,
          activity VARCHAR(160) NOT NULL,
          phone VARCHAR(32),
          email VARCHAR(254),
          address VARCHAR(200),
          city VARCHAR(80),
          postal_code VARCHAR(10),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_directory_bookings
          ADD COLUMN IF NOT EXISTS senior_profile_id UUID REFERENCES senior_profiles(id) ON DELETE SET NULL;
        UPDATE app_directory_bookings booking
        SET senior_profile_id = requester.senior_id
        FROM app_users requester
        WHERE booking.requester_user_id = requester.id AND requester.role = 'senior'
          AND booking.senior_profile_id IS NULL AND requester.senior_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS app_notifications_user_date_idx
          ON app_notifications (user_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS app_push_subscriptions (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          platform VARCHAR(16) NOT NULL CHECK (platform IN ('android', 'ios', 'web')),
          token TEXT NOT NULL,
          language VARCHAR(2) NOT NULL DEFAULT 'fr' CHECK (language IN ('fr', 'en')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (platform, token)
        );
        ALTER TABLE app_push_subscriptions
          ADD COLUMN IF NOT EXISTS language VARCHAR(2) NOT NULL DEFAULT 'fr'
            CHECK (language IN ('fr', 'en'));
        CREATE TABLE IF NOT EXISTS app_notification_deliveries (
          id UUID PRIMARY KEY,
          notification_id UUID NOT NULL REFERENCES app_notifications(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          channel VARCHAR(16) NOT NULL CHECK (channel IN ('push', 'sms', 'email')),
          status VARCHAR(16) NOT NULL DEFAULT 'queued'
            CHECK (status IN ('queued', 'processing', 'sent', 'skipped')),
          attempts SMALLINT NOT NULL DEFAULT 0,
          last_error VARCHAR(500),
          next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (notification_id, user_id, channel)
        );
        CREATE INDEX IF NOT EXISTS app_notification_deliveries_queue_idx
          ON app_notification_deliveries (next_attempt_at, created_at)
          WHERE status IN ('queued', 'processing');
        CREATE TABLE IF NOT EXISTS app_sessions (
          token_hash CHAR(64) PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS personal_google_generation BIGINT NOT NULL DEFAULT 0;
        CREATE TABLE IF NOT EXISTS app_personal_google_connections (
          owner_user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          google_subject VARCHAR(255) NOT NULL,
          refresh_token TEXT NOT NULL,
          connected_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS app_personal_google_calendars (
          owner_user_id UUID NOT NULL REFERENCES app_personal_google_connections(owner_user_id) ON DELETE CASCADE,
          calendar_id TEXT NOT NULL,
          consent_id UUID NOT NULL,
          selected_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (owner_user_id, calendar_id)
        );
        ALTER TABLE app_personal_google_calendars ADD COLUMN IF NOT EXISTS consent_id UUID;
        ALTER TABLE app_personal_google_calendars ADD COLUMN IF NOT EXISTS sync_token TEXT;
        ALTER TABLE app_personal_google_calendars ADD COLUMN IF NOT EXISTS sync_generation BIGINT NOT NULL DEFAULT 0;
        CREATE TABLE IF NOT EXISTS app_personal_google_oauth_states (
          state_hash CHAR(64) PRIMARY KEY,
          owner_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          session_token_hash CHAR(64) NOT NULL REFERENCES app_sessions(token_hash) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL
        );
        ALTER TABLE app_personal_google_oauth_states
          ADD COLUMN IF NOT EXISTS connection_generation BIGINT NOT NULL DEFAULT 0;
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS personal_outlook_generation BIGINT NOT NULL DEFAULT 0;
        CREATE TABLE IF NOT EXISTS app_personal_outlook_connections (
          owner_user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          home_account_id TEXT NOT NULL,
          encrypted_cache TEXT NOT NULL,
          connected_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS app_personal_outlook_oauth_states (
          state_hash CHAR(64) PRIMARY KEY,
          owner_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          session_token_hash CHAR(64) NOT NULL REFERENCES app_sessions(token_hash) ON DELETE CASCADE,
          encrypted_secrets TEXT NOT NULL,
          connection_generation BIGINT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL
        );
        CREATE INDEX IF NOT EXISTS app_personal_outlook_oauth_states_expiry_idx
          ON app_personal_outlook_oauth_states (expires_at);
        ALTER TABLE app_push_subscriptions
          ADD COLUMN IF NOT EXISTS session_token_hash CHAR(64)
          REFERENCES app_sessions(token_hash) ON DELETE CASCADE;
        CREATE INDEX IF NOT EXISTS app_push_subscriptions_session_idx
          ON app_push_subscriptions (session_token_hash)
          WHERE session_token_hash IS NOT NULL;
        CREATE TABLE IF NOT EXISTS app_lost_person_grant_attempts (
          subscription_id UUID NOT NULL REFERENCES app_push_subscriptions(id) ON UPDATE CASCADE ON DELETE CASCADE,
          session_token_hash CHAR(64) NOT NULL REFERENCES app_sessions(token_hash) ON DELETE CASCADE,
          attempt_id UUID NOT NULL,
          senior_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          status VARCHAR(16) NOT NULL CHECK (status IN ('issued', 'cancelled')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (subscription_id, session_token_hash, attempt_id)
        );
        CREATE TABLE IF NOT EXISTS app_lost_person_device_grants (
          subscription_id UUID PRIMARY KEY REFERENCES app_push_subscriptions(id) ON UPDATE CASCADE ON DELETE CASCADE,
          issued_subscription_id UUID NOT NULL,
          senior_user_id UUID NOT NULL REFERENCES app_lost_person_consent(senior_user_id) ON DELETE CASCADE,
          session_token_hash CHAR(64) NOT NULL REFERENCES app_sessions(token_hash) ON DELETE CASCADE,
          credential_hash CHAR(64) NOT NULL UNIQUE,
          attempt_id UUID,
          consent_version VARCHAR(32) NOT NULL,
          consented_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_lost_person_device_grants ADD COLUMN IF NOT EXISTS attempt_id UUID;
        CREATE TABLE IF NOT EXISTS app_password_resets (
          user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          token_hash CHAR(64) NOT NULL UNIQUE,
          expires_at TIMESTAMPTZ NOT NULL,
          requested_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS app_account_closure_requests (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          status VARCHAR(16) NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'processing', 'completed')),
          requested_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          handled_at TIMESTAMPTZ,
          handled_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
          resolution_note VARCHAR(1000)
        );
        ALTER TABLE app_account_closure_requests
          ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          ADD COLUMN IF NOT EXISTS initiated_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS initiation_reason VARCHAR(500),
          ADD COLUMN IF NOT EXISTS handled_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS handled_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS resolution_note VARCHAR(1000),
          ADD COLUMN IF NOT EXISTS ai_reviewed_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS ai_review_summary JSONB,
          ADD COLUMN IF NOT EXISTS ai_review_inventory JSONB;
        CREATE UNIQUE INDEX IF NOT EXISTS app_account_closure_requests_open_user_idx
          ON app_account_closure_requests (user_id)
          WHERE status IN ('pending', 'processing');
        CREATE INDEX IF NOT EXISTS app_account_closure_requests_status_date_idx
          ON app_account_closure_requests (status, requested_at);
        CREATE INDEX IF NOT EXISTS app_account_closure_requests_user_date_idx
          ON app_account_closure_requests (user_id, requested_at);
        CREATE TABLE IF NOT EXISTS app_account_closure_monthly_counts (
          month DATE PRIMARY KEY CHECK (EXTRACT(DAY FROM month) = 1),
          account_count BIGINT NOT NULL CHECK (account_count >= 0)
        );
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS closure_counted BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE app_account_closure_monthly_counts ENABLE ROW LEVEL SECURITY;
        CREATE OR REPLACE FUNCTION record_account_closure_month() RETURNS TRIGGER AS $$
        BEGIN
          WITH first_closures AS (
            SELECT user_id, MIN(requested_at) AS requested_at FROM newly_closed_accounts GROUP BY user_id
          ), counted AS (
            UPDATE app_users account SET closure_counted = TRUE FROM first_closures first
            WHERE account.id = first.user_id AND account.closure_counted = FALSE
            RETURNING first.requested_at
          )
          INSERT INTO app_account_closure_monthly_counts (month, account_count)
            SELECT date_trunc('month', requested_at AT TIME ZONE 'Europe/Paris')::date, COUNT(*) FROM counted
            GROUP BY 1 ON CONFLICT (month) DO UPDATE
              SET account_count = app_account_closure_monthly_counts.account_count + EXCLUDED.account_count;
          RETURN NULL;
        END;
        $$ LANGUAGE plpgsql;
        DROP TRIGGER IF EXISTS account_closure_month_counter ON app_account_closure_requests;
        CREATE TRIGGER account_closure_month_counter AFTER INSERT ON app_account_closure_requests
          REFERENCING NEW TABLE AS newly_closed_accounts
          FOR EACH STATEMENT EXECUTE FUNCTION record_account_closure_month();
        WITH legacy_closures AS (
          SELECT user_id, MIN(requested_at) AS requested_at FROM app_account_closure_requests GROUP BY user_id
        ), counted AS (
          UPDATE app_users account SET closure_counted = TRUE FROM legacy_closures first
          WHERE account.id = first.user_id AND account.closure_counted = FALSE
          RETURNING first.requested_at
        )
        INSERT INTO app_account_closure_monthly_counts (month, account_count)
          SELECT date_trunc('month', requested_at AT TIME ZONE 'Europe/Paris')::date, COUNT(*) FROM counted
          GROUP BY 1 ON CONFLICT (month) DO UPDATE
            SET account_count = app_account_closure_monthly_counts.account_count + EXCLUDED.account_count;
        CREATE TABLE IF NOT EXISTS app_admin_monthly_metrics (
          month DATE PRIMARY KEY CHECK (EXTRACT(DAY FROM month) = 1),
          registrations BIGINT NOT NULL DEFAULT 0 CHECK (registrations >= 0),
          tablet_sales BIGINT NOT NULL DEFAULT 0 CHECK (tablet_sales >= 0)
        );
        ALTER TABLE app_admin_monthly_metrics ENABLE ROW LEVEL SECURITY;
        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS registration_counted BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE app_admin_tablet_transactions ADD COLUMN IF NOT EXISTS sales_counted BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE app_admin_account_metadata ADD COLUMN IF NOT EXISTS tablet_email_unconfirmed_at TIMESTAMPTZ;
        CREATE OR REPLACE FUNCTION record_admin_registrations() RETURNS TRIGGER AS $$
        BEGIN
          WITH counted AS (
            UPDATE app_users account SET registration_counted = TRUE FROM newly_registered_accounts added
            WHERE account.id = added.id AND account.registration_counted = FALSE
            RETURNING account.created_at
          )
          INSERT INTO app_admin_monthly_metrics (month, registrations)
            SELECT date_trunc('month', created_at AT TIME ZONE 'Europe/Paris')::date, COUNT(*) FROM counted GROUP BY 1
            ON CONFLICT (month) DO UPDATE SET registrations = app_admin_monthly_metrics.registrations + EXCLUDED.registrations;
          RETURN NULL;
        END;
        $$ LANGUAGE plpgsql;
        DROP TRIGGER IF EXISTS admin_registration_counter ON app_users;
        CREATE TRIGGER admin_registration_counter AFTER INSERT ON app_users
          REFERENCING NEW TABLE AS newly_registered_accounts FOR EACH STATEMENT EXECUTE FUNCTION record_admin_registrations();
        WITH counted AS (
          UPDATE app_users SET registration_counted = TRUE WHERE registration_counted = FALSE RETURNING created_at
        )
        INSERT INTO app_admin_monthly_metrics (month, registrations)
          SELECT date_trunc('month', created_at AT TIME ZONE 'Europe/Paris')::date, COUNT(*) FROM counted GROUP BY 1
          ON CONFLICT (month) DO UPDATE SET registrations = app_admin_monthly_metrics.registrations + EXCLUDED.registrations;
        CREATE OR REPLACE FUNCTION mark_admin_sale_counted() RETURNS TRIGGER AS $$
        BEGIN
          NEW.sales_counted := TRUE;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        CREATE OR REPLACE FUNCTION record_admin_sales() RETURNS TRIGGER AS $$
        BEGIN
          IF TG_OP = 'UPDATE' THEN
            IF OLD.sales_counted AND OLD.kind = 'sale' AND OLD.cancelled_at IS NULL THEN
              UPDATE app_admin_monthly_metrics SET tablet_sales = tablet_sales - OLD.quantity
                WHERE month = date_trunc('month', OLD.started_on)::date;
              IF NOT FOUND THEN RAISE EXCEPTION 'Missing monthly sale aggregate'; END IF;
            END IF;
          END IF;
          IF NEW.sales_counted AND NEW.kind = 'sale' AND NEW.cancelled_at IS NULL THEN
            INSERT INTO app_admin_monthly_metrics (month, tablet_sales)
              VALUES (date_trunc('month', NEW.started_on)::date, NEW.quantity)
              ON CONFLICT (month) DO UPDATE SET tablet_sales = app_admin_monthly_metrics.tablet_sales + EXCLUDED.tablet_sales;
          END IF;
          RETURN NULL;
        END;
        $$ LANGUAGE plpgsql;
        DROP TRIGGER IF EXISTS admin_sale_marker ON app_admin_tablet_transactions;
        CREATE TRIGGER admin_sale_marker BEFORE INSERT ON app_admin_tablet_transactions
          FOR EACH ROW EXECUTE FUNCTION mark_admin_sale_counted();
        DROP TRIGGER IF EXISTS admin_sale_counter ON app_admin_tablet_transactions;
        CREATE TRIGGER admin_sale_counter AFTER INSERT OR UPDATE ON app_admin_tablet_transactions
          FOR EACH ROW EXECUTE FUNCTION record_admin_sales();
        UPDATE app_admin_tablet_transactions SET sales_counted = TRUE WHERE sales_counted = FALSE;
        CREATE TABLE IF NOT EXISTS app_ai_conversations (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL UNIQUE REFERENCES app_users(id) ON DELETE CASCADE,
          status VARCHAR(24) NOT NULL DEFAULT 'open'
            CHECK (status IN ('open', 'human_requested')),
          human_requested_at TIMESTAMPTZ,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS app_ai_messages (
          id BIGSERIAL PRIMARY KEY,
          conversation_id UUID NOT NULL REFERENCES app_ai_conversations(id) ON DELETE CASCADE,
          role VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant', 'admin')),
          content VARCHAR(1200) NOT NULL,
          sources JSONB NOT NULL DEFAULT '[]'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_ai_messages
          ADD COLUMN IF NOT EXISTS sources JSONB NOT NULL DEFAULT '[]'::jsonb;
        CREATE INDEX IF NOT EXISTS app_ai_messages_conversation_idx
          ON app_ai_messages (conversation_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS app_ai_settings (
          id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
          enabled BOOLEAN NOT NULL DEFAULT TRUE,
          custom_instructions VARCHAR(2000) NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_ai_settings
          ADD COLUMN IF NOT EXISTS custom_instructions VARCHAR(2000) NOT NULL DEFAULT '';
        INSERT INTO app_ai_settings (id, enabled)
        VALUES (1, TRUE)
        ON CONFLICT (id) DO NOTHING;
        CREATE TABLE IF NOT EXISTS app_concern_reports (
          id UUID PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          message VARCHAR(1200) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS app_concern_reports_created_idx
          ON app_concern_reports (created_at DESC);
        CREATE TABLE IF NOT EXISTS app_ai_profiles (
          user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          enabled BOOLEAN NOT NULL DEFAULT FALSE,
          consented_at TIMESTAMPTZ,
          language VARCHAR(2) NOT NULL DEFAULT 'fr'
            CHECK (language IN ('fr', 'en')),
          custom_instructions VARCHAR(2000) NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS app_louis_daily_entries (
          id BIGSERIAL PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          response VARCHAR(1200) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          expires_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP + INTERVAL '30 days'
        );
        CREATE INDEX IF NOT EXISTS app_louis_daily_entries_user_idx
          ON app_louis_daily_entries (user_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS app_logs (
          id BIGSERIAL PRIMARY KEY,
          senior_id UUID NOT NULL REFERENCES senior_profiles(id) ON DELETE CASCADE,
          author_id SMALLINT NOT NULL,
          content TEXT NOT NULL,
          log_type VARCHAR(32) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_logs
          ADD COLUMN IF NOT EXISTS author_user_id UUID REFERENCES app_users(id) ON DELETE SET NULL;
        CREATE TABLE IF NOT EXISTS planning_organizations (
          id UUID PRIMARY KEY,
          name VARCHAR(160) NOT NULL,
          coordinator_user_id UUID NOT NULL UNIQUE REFERENCES app_users(id) ON DELETE CASCADE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS planning_org_members (
          organization_id UUID NOT NULL REFERENCES planning_organizations(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          role VARCHAR(20) NOT NULL CHECK (role IN ('coordinator', 'professional')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (organization_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS planning_recipients (
          id UUID PRIMARY KEY,
          organization_id UUID NOT NULL REFERENCES planning_organizations(id) ON DELETE CASCADE,
          senior_id UUID NOT NULL REFERENCES senior_profiles(id) ON DELETE CASCADE,
          name VARCHAR(120) NOT NULL,
          phone VARCHAR(40),
          address VARCHAR(500),
          latitude DOUBLE PRECISION,
          longitude DOUBLE PRECISION,
          position_consented_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
          position_consent_at TIMESTAMPTZ,
          emergency_contact_name VARCHAR(120),
          emergency_contact_phone VARCHAR(40),
          access_instructions VARCHAR(500),
          consented_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
          consent_at TIMESTAMPTZ,
          consent_revoked_at TIMESTAMPTZ,
          created_by UUID NOT NULL REFERENCES app_users(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (organization_id, senior_id)
        );
        ALTER TABLE planning_recipients
          ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS position_consented_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS position_consent_at TIMESTAMPTZ;
        CREATE TABLE IF NOT EXISTS planning_visits (
          id UUID PRIMARY KEY,
          organization_id UUID NOT NULL REFERENCES planning_organizations(id) ON DELETE CASCADE,
          recipient_id UUID NOT NULL REFERENCES planning_recipients(id) ON DELETE CASCADE,
          assigned_user_id UUID NOT NULL REFERENCES app_users(id),
          scheduled_at TIMESTAMPTZ NOT NULL,
          duration_minutes SMALLINT NOT NULL CHECK (duration_minutes BETWEEN 15 AND 480),
          visit_type VARCHAR(120) NOT NULL,
          status VARCHAR(16) NOT NULL DEFAULT 'scheduled'
            CHECK (status IN ('scheduled', 'completed')),
          acceptance_status VARCHAR(16) NOT NULL DEFAULT 'accepted'
            CHECK (acceptance_status IN ('pending', 'accepted', 'declined', 'cancelled')),
          completed_at TIMESTAMPTZ,
          created_by UUID NOT NULL REFERENCES app_users(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CHECK ((status = 'scheduled' AND completed_at IS NULL) OR
                 (status = 'completed' AND completed_at IS NOT NULL))
        );
        ALTER TABLE planning_visits
          ADD COLUMN IF NOT EXISTS acceptance_status VARCHAR(16) NOT NULL DEFAULT 'accepted'
          CHECK (acceptance_status IN ('pending', 'accepted', 'declined'));
        ALTER TABLE planning_visits
          DROP CONSTRAINT IF EXISTS planning_visits_acceptance_status_check;
        ALTER TABLE planning_visits
          ADD CONSTRAINT planning_visits_acceptance_status_check
          CHECK (acceptance_status IN ('pending', 'accepted', 'declined', 'cancelled'));
        CREATE TABLE IF NOT EXISTS planning_service_partners (
          id UUID PRIMARY KEY,
          organization_id UUID NOT NULL REFERENCES planning_organizations(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          service_type VARCHAR(32) NOT NULL
            CHECK (service_type IN ('meal_delivery', 'hairdresser', 'housekeeping')),
          display_name VARCHAR(160) NOT NULL,
          service_area VARCHAR(160),
          billing_model VARCHAR(24) NOT NULL DEFAULT 'per_completed_booking'
            CHECK (billing_model IN ('subscription', 'per_completed_booking')),
          active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (organization_id, user_id, service_type)
        );
        ALTER TABLE planning_service_partners
          ADD COLUMN IF NOT EXISTS billing_model VARCHAR(24) NOT NULL DEFAULT 'per_completed_booking'
          CHECK (billing_model IN ('subscription', 'per_completed_booking'));
        CREATE TABLE IF NOT EXISTS planning_service_bookings (
          id UUID PRIMARY KEY,
          organization_id UUID NOT NULL REFERENCES planning_organizations(id) ON DELETE CASCADE,
          recipient_id UUID NOT NULL REFERENCES planning_recipients(id) ON DELETE CASCADE,
          partner_id UUID NOT NULL REFERENCES planning_service_partners(id) ON DELETE CASCADE,
          created_by UUID NOT NULL REFERENCES app_users(id),
          requested_at TIMESTAMPTZ NOT NULL,
          status VARCHAR(16) NOT NULL DEFAULT 'requested'
            CHECK (status IN ('requested', 'confirmed', 'completed', 'cancelled')),
          request_note VARCHAR(500),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS planning_service_reviews (
          booking_id UUID PRIMARY KEY REFERENCES planning_service_bookings(id) ON DELETE CASCADE,
          organization_id UUID NOT NULL REFERENCES planning_organizations(id) ON DELETE CASCADE,
          recipient_id UUID NOT NULL REFERENCES planning_recipients(id) ON DELETE CASCADE,
          rated_by UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS planning_service_reviews_org_rating_idx
          ON planning_service_reviews (organization_id, rating);
        CREATE TABLE IF NOT EXISTS planning_google_events (
          id UUID PRIMARY KEY,
          professional_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          senior_id UUID,
          entity_kind VARCHAR(16) NOT NULL CHECK (entity_kind IN ('visit', 'service')),
          entity_id UUID NOT NULL,
          google_event_id VARCHAR(256) NOT NULL,
          connection_key CHAR(64) NOT NULL,
          snapshot_start TIMESTAMPTZ NOT NULL,
          snapshot_duration SMALLINT NOT NULL,
          state VARCHAR(16) NOT NULL DEFAULT 'new'
            CHECK (state IN ('new', 'active', 'restore', 'retired')),
          proposal JSONB,
          last_error TEXT,
          last_checked_at TIMESTAMPTZ,
          UNIQUE (professional_id, entity_kind, entity_id),
          UNIQUE (professional_id, google_event_id)
        );
        ALTER TABLE planning_google_events ADD COLUMN IF NOT EXISTS connection_key CHAR(64);
        ALTER TABLE planning_google_events ALTER COLUMN senior_id DROP NOT NULL;
        CREATE INDEX IF NOT EXISTS planning_google_events_due_idx
          ON planning_google_events (professional_id, last_checked_at);
        CREATE TABLE IF NOT EXISTS planning_visit_events (
          id UUID PRIMARY KEY,
          visit_id UUID NOT NULL REFERENCES planning_visits(id) ON DELETE CASCADE,
          organization_id UUID NOT NULL REFERENCES planning_organizations(id) ON DELETE CASCADE,
          recipient_id UUID NOT NULL REFERENCES planning_recipients(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          event_type VARCHAR(16) NOT NULL
            CHECK (event_type IN ('arrived', 'started', 'completed')),
          practical_note VARCHAR(500),
          share_with_team BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (visit_id, event_type)
        );
        CREATE TABLE IF NOT EXISTS app_home_visit_qr_tokens (
          senior_user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
          token_hash CHAR(64) NOT NULL UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE planning_visit_events
          ADD COLUMN IF NOT EXISTS share_with_team BOOLEAN NOT NULL DEFAULT FALSE;
        CREATE TABLE IF NOT EXISTS planning_visit_evaluations (
          id UUID PRIMARY KEY,
          visit_id UUID NOT NULL REFERENCES planning_visits(id) ON DELETE CASCADE,
          organization_id UUID NOT NULL REFERENCES planning_organizations(id) ON DELETE CASCADE,
          recipient_id UUID NOT NULL REFERENCES planning_recipients(id) ON DELETE CASCADE,
          rated_by UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          rating VARCHAR(8) NOT NULL CHECK (rating IN ('green', 'orange', 'red')),
          comment VARCHAR(1500),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (visit_id, rated_by),
          CHECK (rating != 'red' OR (comment IS NOT NULL AND length(trim(comment)) > 0))
        );
        CREATE TABLE IF NOT EXISTS planning_recipient_notes (
          id UUID PRIMARY KEY,
          organization_id UUID NOT NULL REFERENCES planning_organizations(id) ON DELETE CASCADE,
          recipient_id UUID NOT NULL REFERENCES planning_recipients(id) ON DELETE CASCADE,
          author_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          note_type VARCHAR(32) NOT NULL
            CHECK (note_type IN ('person_note', 'colleague_note', 'doctor_recommendation')),
          importance VARCHAR(16) NOT NULL DEFAULT 'information'
            CHECK (importance IN ('information', 'follow_up', 'priority')),
          source_name VARCHAR(120),
          source_date DATE,
          content VARCHAR(1500) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CHECK (
            (note_type = 'doctor_recommendation' AND source_name IS NOT NULL AND source_date IS NOT NULL) OR
            (note_type != 'doctor_recommendation' AND source_name IS NULL AND source_date IS NULL)
          )
        );
        ALTER TABLE planning_recipient_notes
          ADD COLUMN IF NOT EXISTS importance VARCHAR(16) NOT NULL DEFAULT 'information'
          CHECK (importance IN ('information', 'follow_up', 'priority'));
        CREATE TABLE IF NOT EXISTS planning_access_audit (
          id BIGSERIAL PRIMARY KEY,
          organization_id UUID NOT NULL REFERENCES planning_organizations(id) ON DELETE CASCADE,
          recipient_id UUID NOT NULL REFERENCES planning_recipients(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          action VARCHAR(32) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS app_sessions_expiry_idx ON app_sessions (expires_at);
        CREATE INDEX IF NOT EXISTS app_logs_senior_created_idx ON app_logs (senior_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS app_logs_senior_cursor_idx ON app_logs (senior_id, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS planning_visits_assigned_date_idx
          ON planning_visits (assigned_user_id, scheduled_at);
        CREATE INDEX IF NOT EXISTS planning_visits_org_date_idx
          ON planning_visits (organization_id, scheduled_at);
        CREATE INDEX IF NOT EXISTS planning_service_partners_directory_idx
          ON planning_service_partners (organization_id, service_type, active);
        CREATE INDEX IF NOT EXISTS planning_service_bookings_partner_date_idx
          ON planning_service_bookings (partner_id, requested_at);
        CREATE INDEX IF NOT EXISTS planning_service_bookings_recipient_date_idx
          ON planning_service_bookings (recipient_id, requested_at);
        CREATE INDEX IF NOT EXISTS planning_recipients_consent_idx
          ON planning_recipients (senior_id, consent_revoked_at);
        CREATE INDEX IF NOT EXISTS planning_access_audit_user_date_idx
          ON planning_access_audit (user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS planning_visit_events_visit_date_idx
          ON planning_visit_events (visit_id, created_at);
        CREATE INDEX IF NOT EXISTS planning_visit_evaluations_rating_date_idx
          ON planning_visit_evaluations (rating, created_at DESC);
        CREATE INDEX IF NOT EXISTS app_directory_bookings_professional_slot_idx
          ON app_directory_bookings (professional_user_id, scheduled_at)
          WHERE status IN ('pending', 'confirmed');
        CREATE INDEX IF NOT EXISTS app_directory_bookings_expiry_idx
          ON app_directory_bookings (hold_expires_at)
          WHERE status = 'pending';
        CREATE INDEX IF NOT EXISTS app_users_directory_idx
          ON app_users (verification_status, directory_listed, created_at DESC)
          WHERE role = 'pro' AND is_active = TRUE;
        CREATE INDEX IF NOT EXISTS planning_recipient_notes_recipient_date_idx
          ON planning_recipient_notes (recipient_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS app_personal_events (
          id UUID PRIMARY KEY,
          owner_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          title VARCHAR(120) NOT NULL,
          starts_at TIMESTAMPTZ NOT NULL,
          duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 5 AND 1440),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_personal_events ADD COLUMN IF NOT EXISTS recurrence VARCHAR(10) NOT NULL DEFAULT 'none';
        ALTER TABLE app_personal_events ADD COLUMN IF NOT EXISTS recurrence_timezone VARCHAR(64);
        ALTER TABLE app_personal_events ADD COLUMN IF NOT EXISTS recurrence_start_date DATE;
        ALTER TABLE app_personal_events ADD COLUMN IF NOT EXISTS recurrence_local_time TIME;
        ALTER TABLE app_personal_events ADD COLUMN IF NOT EXISTS birth_date DATE;
        ALTER TABLE app_personal_events ADD COLUMN IF NOT EXISTS birthday_last_reminded_year INTEGER;
        ALTER TABLE app_personal_events ADD COLUMN IF NOT EXISTS reminder_minutes INTEGER;
        ALTER TABLE app_personal_events ADD COLUMN IF NOT EXISTS reminder_last_occurrence TIMESTAMPTZ;
        ALTER TABLE app_personal_events ADD COLUMN IF NOT EXISTS reminder_last_notification_id UUID;
        ALTER TABLE app_personal_events ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE app_personal_events ALTER COLUMN is_private SET DEFAULT TRUE;
        ALTER TABLE app_personal_events ADD COLUMN IF NOT EXISTS description VARCHAR(500) NOT NULL DEFAULT '';
        CREATE INDEX IF NOT EXISTS app_personal_events_reminder_idx
          ON app_personal_events (starts_at) WHERE reminder_minutes IS NOT NULL;
        CREATE INDEX IF NOT EXISTS app_personal_events_owner_date_idx
          ON app_personal_events (owner_user_id, starts_at);
        CREATE TABLE IF NOT EXISTS app_personal_google_event_links (
          owner_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          google_subject VARCHAR(255) NOT NULL,
          calendar_id TEXT NOT NULL,
          google_event_id TEXT NOT NULL,
          google_etag TEXT NOT NULL,
          local_event_id UUID UNIQUE REFERENCES app_personal_events(id) ON DELETE SET NULL,
          base_title VARCHAR(120) NOT NULL,
          base_starts_at TIMESTAMPTZ NOT NULL,
          base_duration_minutes INTEGER NOT NULL,
          PRIMARY KEY (owner_user_id, google_subject, calendar_id, google_event_id)
        );
        CREATE INDEX IF NOT EXISTS app_personal_google_event_links_source_idx
          ON app_personal_google_event_links (owner_user_id, calendar_id, google_event_id);
        CREATE TABLE IF NOT EXISTS app_personal_google_import_runs (
          id UUID PRIMARY KEY,
          owner_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          calendar_id TEXT NOT NULL,
          previous_sync_token TEXT,
          next_sync_token TEXT,
          state TEXT NOT NULL DEFAULT 'collecting' CHECK (state IN ('collecting', 'ready')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          completed_at TIMESTAMPTZ,
          CHECK ((state = 'collecting' AND next_sync_token IS NULL AND completed_at IS NULL)
            OR (state = 'ready' AND next_sync_token IS NOT NULL AND completed_at IS NOT NULL))
        );
        ALTER TABLE app_personal_google_import_runs ADD COLUMN IF NOT EXISTS google_subject VARCHAR(255);
        ALTER TABLE app_personal_google_import_runs ADD COLUMN IF NOT EXISTS consent_id UUID;
        ALTER TABLE app_personal_google_import_runs ADD COLUMN IF NOT EXISTS previous_generation BIGINT NOT NULL DEFAULT 0;
        ALTER TABLE app_personal_google_import_runs ADD COLUMN IF NOT EXISTS run_kind TEXT;
        UPDATE app_personal_google_import_runs SET run_kind =
          CASE WHEN previous_sync_token IS NULL THEN 'initial' ELSE 'incremental' END
          WHERE run_kind IS NULL;
        ALTER TABLE app_personal_google_import_runs ALTER COLUMN run_kind SET DEFAULT 'initial';
        ALTER TABLE app_personal_google_import_runs ALTER COLUMN run_kind SET NOT NULL;
        ALTER TABLE app_personal_google_import_runs ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ
          NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '30 minutes');
        CREATE INDEX IF NOT EXISTS app_personal_google_import_runs_owner_idx
          ON app_personal_google_import_runs (owner_user_id, created_at);
        CREATE INDEX IF NOT EXISTS app_personal_google_import_runs_collecting_expiry_idx
          ON app_personal_google_import_runs (lease_expires_at) WHERE state = 'collecting';
        CREATE INDEX IF NOT EXISTS app_personal_google_import_runs_ready_expiry_idx
          ON app_personal_google_import_runs (completed_at) WHERE state = 'ready';
        CREATE TABLE IF NOT EXISTS app_personal_google_import_items (
          run_id UUID NOT NULL REFERENCES app_personal_google_import_runs(id) ON DELETE CASCADE,
          event_id TEXT NOT NULL,
          payload JSONB NOT NULL,
          PRIMARY KEY (run_id, event_id)
        );
        CREATE TABLE IF NOT EXISTS app_personal_google_conflict_decisions (
          run_id UUID NOT NULL,
          event_id TEXT NOT NULL,
          decision_id UUID NOT NULL,
          choice TEXT NOT NULL CHECK (choice IN ('keep_local', 'keep_google')),
          local_snapshot JSONB NOT NULL,
          baseline_snapshot JSONB NOT NULL,
          google_snapshot JSONB NOT NULL,
          staged_snapshot JSONB,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (run_id, event_id),
          FOREIGN KEY (run_id, event_id)
            REFERENCES app_personal_google_import_items(run_id, event_id) ON DELETE CASCADE
        );
        ALTER TABLE app_personal_google_conflict_decisions ADD COLUMN IF NOT EXISTS decision_id UUID;
        ALTER TABLE app_personal_google_conflict_decisions ADD COLUMN IF NOT EXISTS staged_snapshot JSONB;
        UPDATE app_personal_google_conflict_decisions SET decision_id = gen_random_uuid() WHERE decision_id IS NULL;
        ALTER TABLE app_personal_google_conflict_decisions ALTER COLUMN decision_id SET NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS app_personal_google_conflict_decisions_id_idx
          ON app_personal_google_conflict_decisions (decision_id);
        CREATE TABLE IF NOT EXISTS app_personal_google_pending_conflicts (
          run_id UUID NOT NULL,
          event_id TEXT NOT NULL,
          PRIMARY KEY (run_id, event_id),
          FOREIGN KEY (run_id, event_id)
            REFERENCES app_personal_google_import_items(run_id, event_id) ON DELETE CASCADE
        );
        INSERT INTO app_personal_google_pending_conflicts (run_id, event_id)
          SELECT run_id, event_id FROM app_personal_google_conflict_decisions
          ON CONFLICT DO NOTHING;
        CREATE TABLE IF NOT EXISTS app_shared_tasks (
          id UUID PRIMARY KEY,
          senior_id UUID NOT NULL REFERENCES senior_profiles(id) ON DELETE CASCADE,
          title VARCHAR(120) NOT NULL,
          completed BOOLEAN NOT NULL DEFAULT FALSE,
          due_date DATE,
          assignee_user_id UUID REFERENCES app_users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE app_shared_tasks ADD COLUMN IF NOT EXISTS due_date DATE;
        ALTER TABLE app_shared_tasks ADD COLUMN IF NOT EXISTS assignee_user_id UUID REFERENCES app_users(id) ON DELETE SET NULL;
        ALTER TABLE app_shared_tasks ADD COLUMN IF NOT EXISTS assignment_status VARCHAR(16);
        ALTER TABLE app_shared_tasks ADD COLUMN IF NOT EXISTS assignment_notice_id UUID;
        CREATE INDEX IF NOT EXISTS app_shared_tasks_senior_idx
          ON app_shared_tasks (senior_id, created_at);
        CREATE TABLE IF NOT EXISTS app_key_contacts (
          id UUID PRIMARY KEY,
          senior_id UUID NOT NULL REFERENCES senior_profiles(id) ON DELETE CASCADE,
          name VARCHAR(120) NOT NULL,
          description VARCHAR(120) NOT NULL,
          phone VARCHAR(21) NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS app_key_contacts_senior_idx
          ON app_key_contacts (senior_id, created_at);
        CREATE TABLE IF NOT EXISTS app_task_reminders (
          task_id UUID NOT NULL REFERENCES app_shared_tasks(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          due_date DATE NOT NULL,
          PRIMARY KEY (task_id, user_id, due_date)
        );
        CREATE TABLE IF NOT EXISTS app_shared_directory (
          senior_id UUID NOT NULL REFERENCES senior_profiles(id) ON DELETE CASCADE,
          professional_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (senior_id, professional_user_id)
        );
        CREATE TABLE IF NOT EXISTS app_agenda_share_requests (
          id UUID PRIMARY KEY,
          requester_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          owner_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
          status VARCHAR(16) NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'accepted', 'declined', 'revoked')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          resolved_at TIMESTAMPTZ
        );
        CREATE UNIQUE INDEX IF NOT EXISTS app_agenda_share_requests_open_idx
          ON app_agenda_share_requests (requester_user_id, owner_user_id)
          WHERE status IN ('pending', 'accepted');
      `).catch(error => {
        schemaInitialization = undefined;
        throw error;
      });
    }

    await schemaInitialization;
  }

  async function createSession(client, userId) {
    const token = randomBytes(32).toString('hex');
    await client.query(
      `INSERT INTO app_sessions (token_hash, user_id, expires_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP + ($3 * INTERVAL '1 day'))`,
      [hashToken(token), userId, SESSION_DURATION_DAYS]
    );
    return token;
  }

  function publicUser(row) {
    return {
      id: row.id,
      name: row.name,
      firstName: row.first_name || null,
      lastName: row.last_name || null,
      ...(row.role === 'senior' ? { roomNumber: row.room_number || null, floor: row.floor || null, wing: row.wing || null } : {}),
      civility: row.civility || 'unspecified',
      hasAccountPhoto: row.has_account_photo === true,
      shareAccountPhoto: row.share_account_photo === true,
      email: row.email,
      role: row.role,
      ...(row.role === 'staff' ? { establishmentStaffRole: row.establishment_staff_role || 'care' } : {}),
      passwordChangeRequired: row.password_change_required === true,
      isActive: row.is_active !== false,
      verificationStatus: row.verification_status || 'approved',
      isLegalGuardian: row.is_legal_guardian === true,
      guardianVerificationStatus: row.guardian_verification_status || 'not_required',
      seniorId: row.senior_id,
      seniorName: row.role === 'senior'
        ? row.senior_name || row.name
        : row.senior_name && row.senior_name !== row.name ? row.senior_name : null,
      serviceRadiusKm: row.service_radius_km ?? null,
      agendaCountry: row.agenda_country || null,
      agendaTimeZone: row.agenda_timezone || null,
      premiumStatus: row.premium_status || 'inactive',
      premiumUntil: row.premium_until || null,
      isPremium: (() => {
        const status = (row.premium_status || 'inactive').toLowerCase();
        if (status === 'active') {
          if (!row.premium_until) return true;
          const expiry = new Date(row.premium_until).getTime();
          return Number.isFinite(expiry) ? expiry > Date.now() : true;
        }
        return false;
      })(),
      photoUrl: row.profile_photo_url || null,
      accountCommune: row.account_commune_name && row.account_commune_code &&
        Number.isFinite(row.account_commune_latitude) && Number.isFinite(row.account_commune_longitude)
        ? { name: row.account_commune_name, code: row.account_commune_code,
            latitude: row.account_commune_latitude, longitude: row.account_commune_longitude }
        : null,
      weatherCommuneConfigured: Boolean(row.weather_commune_updated_at),
      weatherCommune: row.weather_commune_name &&
        Number.isFinite(row.weather_commune_latitude) && Number.isFinite(row.weather_commune_longitude)
        ? { name: row.weather_commune_name, latitude: row.weather_commune_latitude, longitude: row.weather_commune_longitude }
        : null,
      hasHomeLocation: row.home_latitude !== null && row.home_latitude !== undefined &&
        row.home_longitude !== null && row.home_longitude !== undefined
    };
  }

  async function register({
    name,
    firstName,
    lastName,
    civility = 'unspecified',
    birthDate,
    email,
    password,
    role,
    seniorName,
    isLegalGuardian = false,
    homeLatitude,
    homeLongitude,
    serviceRadiusKm,
    accountCommune,
    postalAddress,
    tabletInterest = 'none',
    requireAccountCommune = false,
    notificationPhone,
    emailNotificationsEnabled = false,
    smsNotificationsEnabled = false,
    acceptedTerms,
    acceptedTermsVersion,
    agendaCountry,
    agendaTimeZone,
    locationSharingConsent = false,
    locationSharingConsentVersion
  }) {
    await ensureSchema();

    if (acceptedTerms !== true || acceptedTermsVersion !== TERMS_VERSION) {
      throw new AuthError(400, 'Vous devez accepter les conditions générales d’utilisation en vigueur.');
    }
    if (typeof locationSharingConsent !== 'boolean' ||
        (locationSharingConsent && (role !== 'senior' ||
          locationSharingConsentVersion !== LOST_PERSON_WEB_CONSENT_VERSION))) {
      throw new AuthError(400, 'Le consentement à la localisation doit être donné par le senior et correspondre à la version en vigueur.');
    }
    if (locationSharingConsent && !LOST_PERSON_WEB_FEATURE_ENABLED) {
      throw new AuthError(503, 'La localisation web n’est pas disponible.');
    }

    const hasSeparateNames = firstName !== undefined || lastName !== undefined;
    if ((hasSeparateNames && (typeof firstName !== 'string' || typeof lastName !== 'string')) ||
        (!hasSeparateNames && typeof name !== 'string') || typeof email !== 'string' ||
        (seniorName !== undefined && seniorName !== null && typeof seniorName !== 'string')) {
      throw new AuthError(400, 'Complétez tous les champs du formulaire.');
    }

    const normalizedEmail = email.trim().toLowerCase();
    const normalizedFirstName = hasSeparateNames ? firstName.trim() : null;
    const normalizedLastName = hasSeparateNames ? lastName.trim() : null;
    if (hasSeparateNames && (!normalizedFirstName || !normalizedLastName)) {
      throw new AuthError(400, 'Saisissez votre prénom et votre nom.');
    }
    const normalizedName = hasSeparateNames ? `${normalizedFirstName} ${normalizedLastName}` : name.trim();
    if (!normalizedName || normalizedName.length > 120) {
      throw new AuthError(400, 'Vérifiez les noms saisis.');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 254) {
      throw new AuthError(400, 'Saisissez une adresse e-mail valide.');
    }
    if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH || password.length > 256) {
      throw new AuthError(400, `Le mot de passe doit contenir au moins ${PASSWORD_MIN_LENGTH} caractères.`);
    }
    if (!roles.has(role)) {
      throw new AuthError(400, 'Sélectionnez un rôle valide.');
    }
    const hasAgendaPreference = agendaCountry != null || agendaTimeZone != null;
    if (hasAgendaPreference) {
      let zones;
      try {
        zones = getCountryTimeZones(agendaCountry);
      } catch (error) {
        if (error instanceof RangeError) throw new AuthError(400, 'Choisissez un pays valide.');
        throw error;
      }
      if (!['senior', 'aidant', 'pro'].includes(role) ||
          typeof agendaTimeZone !== 'string' || !zones.includes(agendaTimeZone)) {
        throw new AuthError(400, 'Choisissez un fuseau horaire proposé pour ce pays.');
      }
    }
    if (!['mr', 'mrs', 'unspecified'].includes(civility)) {
      throw new AuthError(400, 'Sélectionnez une civilité valide.');
    }
    if (typeof birthDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate) ||
        new Date(`${birthDate}T00:00:00Z`).toISOString().slice(0, 10) !== birthDate ||
        birthDate < '1900-01-01' || birthDate > new Date().toISOString().slice(0, 10)) {
      throw new AuthError(400, 'Saisissez votre date de naissance, qui ne peut pas être dans le futur.');
    }
    if (typeof isLegalGuardian !== 'boolean' || (isLegalGuardian && role !== 'aidant')) {
      throw new AuthError(400, 'Le statut de tuteur légal est réservé aux comptes aidants.');
    }
    const normalizedSeniorName = role === 'senior'
      ? normalizedName
      : typeof seniorName === 'string' ? seniorName.trim() : '';
    if (normalizedSeniorName.length > 120) {
      throw new AuthError(400, 'Vérifiez les noms saisis.');
    }
    if (typeof emailNotificationsEnabled !== 'boolean' || typeof smsNotificationsEnabled !== 'boolean' ||
        (notificationPhone !== undefined && notificationPhone !== null && typeof notificationPhone !== 'string')) {
      throw new AuthError(400, 'Vérifiez vos choix de notification.');
    }
    const normalizedPhone = typeof notificationPhone === 'string' ? notificationPhone.trim() : '';
    if (smsNotificationsEnabled && !/^\+[1-9]\d{7,14}$/.test(normalizedPhone)) {
      throw new AuthError(400, 'Pour recevoir les SMS, saisissez un numéro au format international, par exemple +33612345678.');
    }
    if (role === 'pro' &&
        (typeof homeLatitude !== 'number' || !Number.isFinite(homeLatitude) ||
         homeLatitude < -90 || homeLatitude > 90 ||
         typeof homeLongitude !== 'number' || !Number.isFinite(homeLongitude) ||
         homeLongitude < -180 || homeLongitude > 180 ||
         !Number.isInteger(serviceRadiusKm) || serviceRadiusKm < 1 || serviceRadiusKm > 500)) {
      throw new AuthError(400, 'Pour un compte intervenant, enregistrez une position au domicile et un rayon de 1 à 500 km.');
    }
    if (typeof requireAccountCommune !== 'boolean') {
      throw new AuthError(400, 'Vérifiez les informations de votre compte.');
    }
    if (role !== 'pro' && requireAccountCommune && !accountCommune) {
      throw new AuthError(400, 'Choisissez la commune de votre compte.');
    }
    if (accountCommune !== undefined && accountCommune !== null &&
        (role === 'pro' || typeof accountCommune !== 'object' ||
         typeof accountCommune.name !== 'string' || !accountCommune.name.trim() ||
         accountCommune.name.trim().length > 120 || typeof accountCommune.code !== 'string' ||
         !/^[0-9A-Z]{5}$/.test(accountCommune.code) ||
         !Number.isFinite(accountCommune.latitude) || accountCommune.latitude < -90 || accountCommune.latitude > 90 ||
         !Number.isFinite(accountCommune.longitude) || accountCommune.longitude < -180 || accountCommune.longitude > 180)) {
      throw new AuthError(400, 'Choisissez une commune de compte valide.');
    }
    const deliveryAddress = validateTabletSettings(tabletInterest, postalAddress, { requireAddress: true });

    const userId = randomUUID();
    const seniorId = randomUUID();
    const storedHomeLatitude = role === 'pro' ? homeLatitude : null;
    const storedHomeLongitude = role === 'pro' ? homeLongitude : null;
    const storedServiceRadius = role === 'pro' ? serviceRadiusKm : 30;
    const passwordCredentials = await hashPassword(password);
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      if (hasAgendaPreference) {
        const supported = await client.query('SELECT 1 FROM pg_timezone_names WHERE name = $1', [agendaTimeZone]);
        if (!supported.rows.length) throw new AuthError(400, 'Ce fuseau horaire n’est pas disponible.');
      }
      await client.query(
        'INSERT INTO senior_profiles (id, name) VALUES ($1, $2)',
        [seniorId, normalizedSeniorName || normalizedName]
      );
      const { rows } = await client.query(
        `INSERT INTO app_users
           (id, senior_id, name, email, role, home_latitude, home_longitude, service_radius_km,
            password_salt, password_hash, verification_status, notification_phone,
            email_notifications_enabled, sms_notifications_enabled, is_legal_guardian,
            guardian_verification_status,
            email_notifications_consent_at, sms_notifications_consent_at, terms_accepted_at, terms_version,
            first_name, last_name, civility, account_commune_name, account_commune_code,
            account_commune_latitude, account_commune_longitude,
            delivery_street, delivery_postal_code, delivery_city, delivery_country, tablet_purchase_interest,
            birth_date, agenda_country, agenda_timezone)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
                 CASE WHEN $15 THEN 'pending' ELSE 'not_required' END,
                 CASE WHEN $13 THEN CURRENT_TIMESTAMP ELSE NULL END,
                 CASE WHEN $14 THEN CURRENT_TIMESTAMP ELSE NULL END,
                 CURRENT_TIMESTAMP, $16, $17, $18, $19, $20,                  $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31)
         RETURNING id, senior_id, name, first_name, last_name, civility, share_account_photo, email, role, verification_status,
                   home_latitude, home_longitude, service_radius_km,
                   is_legal_guardian, guardian_verification_status, account_commune_name, account_commune_code,
                   account_commune_latitude, account_commune_longitude, agenda_country, agenda_timezone`,
        [
          userId,
          seniorId,
          normalizedName,
          normalizedEmail,
          role,
          storedHomeLatitude,
          storedHomeLongitude,
          storedServiceRadius,
          passwordCredentials.salt,
          passwordCredentials.hash,
          role === 'pro' ? 'pending' : 'approved',
          smsNotificationsEnabled ? normalizedPhone : null,
          emailNotificationsEnabled,
          smsNotificationsEnabled,
          isLegalGuardian,
          TERMS_VERSION,
          normalizedFirstName,
          normalizedLastName,
          civility,
          accountCommune?.name.trim() || null,
          accountCommune?.code || null,
          accountCommune?.latitude ?? null,
          accountCommune?.longitude ?? null,
          deliveryAddress?.street ?? null,
          deliveryAddress?.postalCode ?? null,
          deliveryAddress?.city ?? null,
          deliveryAddress?.country ?? null,
          tabletInterest,
          birthDate,
          hasAgendaPreference ? agendaCountry : null,
          hasAgendaPreference ? agendaTimeZone : null
        ]
      );
      if (locationSharingConsent) {
        await client.query(
          `INSERT INTO app_lost_person_consent
           (senior_user_id, consented, consented_at, consent_version)
           VALUES ($1, TRUE, CURRENT_TIMESTAMP, $2)`,
          [userId, LOST_PERSON_WEB_CONSENT_VERSION]
        );
      }
      const birthdayEventId = randomUUID();
      await client.query(
        `INSERT INTO app_personal_events
           (id, owner_user_id, title, starts_at, duration_minutes, recurrence, birth_date, is_private)
         VALUES ($1, $2, $3, ($4::date + TIME '09:00') AT TIME ZONE 'Europe/Paris', 15, 'yearly', $4::date, FALSE)`,
        [birthdayEventId, userId, `Anniversaire de ${normalizedName}`, birthDate]
      );
      await client.query('UPDATE app_users SET birth_event_id = $2 WHERE id = $1', [userId, birthdayEventId]);
      rows[0].senior_name = normalizedSeniorName || null;
      const token = await createSession(client, userId);
      await client.query('COMMIT');
      return { token, user: publicUser(rows[0]) };
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') {
        throw new AuthError(409, 'Un compte existe déjà pour cette adresse e-mail.');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function createPasswordReset(email) {
    if (typeof email !== 'string' || email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      throw new AuthError(400, 'Saisissez une adresse e-mail valide.');
    }
    await ensureSchema();
    const token = randomBytes(32).toString('hex');
    const { rows } = await pool.query(
      `INSERT INTO app_password_resets (user_id, token_hash, expires_at)
       SELECT id, $2, CURRENT_TIMESTAMP + INTERVAL '15 minutes'
       FROM app_users WHERE email = $1 AND is_active = TRUE
       ON CONFLICT (user_id) DO UPDATE
       SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at,
           requested_at = CURRENT_TIMESTAMP
       WHERE app_password_resets.requested_at <= CURRENT_TIMESTAMP - INTERVAL '1 minute'
       RETURNING user_id`,
      [email.trim().toLowerCase(), hashToken(token)]
    );
    return rows.length ? token : null;
  }

  async function resetPassword(token, password, acceptedTerms, acceptedTermsVersion) {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
      throw new AuthError(400, 'Ce lien est invalide ou a expiré. Demandez un nouveau lien.');
    }
    if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH || password.length > 256) {
      throw new AuthError(400, `Le mot de passe doit contenir au moins ${PASSWORD_MIN_LENGTH} caractères.`);
    }
    await ensureSchema();
    const credentials = await hashPassword(password);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `DELETE FROM app_password_resets
         WHERE token_hash = $1 AND expires_at > CURRENT_TIMESTAMP
         RETURNING user_id`,
        [hashToken(token)]
      );
      if (!rows.length) {
        throw new AuthError(400, 'Ce lien est invalide ou a expiré. Demandez un nouveau lien.');
      }
      const { rows: users } = await client.query(
        'SELECT id, admin_password_change_required FROM app_users WHERE id = $1 AND is_active = TRUE FOR UPDATE',
        [rows[0].user_id]
      );
      if (!users.length) {
        throw new AuthError(400, 'Ce lien est invalide ou a expiré. Demandez un nouveau lien.');
      }
      if (users[0].admin_password_change_required && (acceptedTerms !== true || acceptedTermsVersion !== TERMS_VERSION)) {
        throw new AuthError(400, 'Pour activer votre compte, acceptez les conditions générales d’utilisation en vigueur.');
      }
      await client.query(
        `UPDATE app_users SET password_salt = $2, password_hash = $3,
         terms_accepted_at = CASE WHEN admin_password_change_required THEN CURRENT_TIMESTAMP ELSE terms_accepted_at END,
         terms_version = CASE WHEN admin_password_change_required THEN $4 ELSE terms_version END,
         admin_password_change_required = FALSE WHERE id = $1`,
        [rows[0].user_id, credentials.salt, credentials.hash, TERMS_VERSION]
      );
      await client.query('DELETE FROM app_sessions WHERE user_id = $1', [rows[0].user_id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function createAdministrativeAccount(adminId, { firstName, lastName, email, role }) {
    await ensureSchema();
    if (typeof firstName !== 'string' || typeof lastName !== 'string' ||
        !firstName.trim() || !lastName.trim() || `${firstName.trim()} ${lastName.trim()}`.length > 120 ||
        typeof email !== 'string' || email.trim().length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
        !roles.has(role)) {
      throw new AuthError(400, 'Vérifiez les noms, l’e-mail et le rôle.');
    }
    const userId = randomUUID();
    const seniorId = randomUUID();
    const name = `${firstName.trim()} ${lastName.trim()}`;
    const credentials = await hashPassword(randomBytes(32).toString('hex'));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO senior_profiles (id, name) VALUES ($1, $2)', [seniorId, name]);
      await client.query(
        `INSERT INTO app_users (id, senior_id, name, first_name, last_name, email, role,
           password_salt, password_hash, verification_status, admin_password_change_required, created_by_admin)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, $11)`,
        [userId, seniorId, name, firstName.trim(), lastName.trim(), email.trim().toLowerCase(), role,
          credentials.salt, credentials.hash, role === 'pro' ? 'pending' : 'approved', adminId]
      );
      await client.query('COMMIT');
      return { id: userId };
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') throw new AuthError(409, 'Un compte existe déjà pour cette adresse e-mail.');
      throw error;
    } finally {
      client.release();
    }
  }

  async function createEstablishmentResident(ownerId, { firstName, lastName, birthDate, password, roomNumber, floor, wing }, accountRole = 'senior', staffAccessRole = 'care', actorId = null) {
    await ensureSchema();
    if (!['senior', 'staff'].includes(accountRole)) throw new AuthError(400, 'Type de compte invalide.');
    if (!['care', 'access_manager'].includes(staffAccessRole) || (accountRole !== 'staff' && staffAccessRole !== 'care')) {
      throw new AuthError(400, 'Rôle d’accès du personnel invalide.');
    }
    const location = validateResidentLocation({ roomNumber, floor, wing });
    if (accountRole !== 'senior' && Object.values(location).some(Boolean)) {
      throw new AuthError(400, 'La chambre, l’étage et l’aile concernent uniquement les résidents.');
    }
    if (typeof firstName !== 'string' || typeof lastName !== 'string' ||
        !firstName.trim() || !lastName.trim() ||
        `${firstName.trim()} ${lastName.trim()}`.length > 120 ||
        typeof birthDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate) ||
        !Number.isFinite(Date.parse(`${birthDate}T00:00:00Z`)) ||
        new Date(`${birthDate}T00:00:00Z`).toISOString().slice(0, 10) !== birthDate ||
        birthDate > new Date().toISOString().slice(0, 10) ||
        typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH || password.length > 256) {
      throw new AuthError(400, 'Vérifiez les noms, la date de naissance et le mot de passe provisoire (12 caractères minimum).');
    }
    const credentials = await hashPassword(password);
    const userId = randomUUID();
    const seniorId = randomUUID();
    const identifier = randomBytes(12).toString('hex');
    const name = `${firstName.trim()} ${lastName.trim()}`;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT id FROM app_users WHERE id = $1 AND role = 'establishment' AND is_active = TRUE
         AND establishment_subscription_active = TRUE FOR UPDATE`, [ownerId]
      );
      if (!rows.length) throw new AuthError(403, 'Un abonnement actif est nécessaire pour créer un accès.');
      await client.query('INSERT INTO senior_profiles (id, name) VALUES ($1, $2)', [seniorId, name]);
      await client.query(
        `INSERT INTO app_users (id, senior_id, name, first_name, last_name, email, role, password_salt, password_hash, room_number, floor, wing)
         VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, $8, $9, $10, $11)`,
        [userId, seniorId, name, firstName.trim(), lastName.trim(), accountRole, credentials.salt, credentials.hash,
          location.roomNumber, location.floor, location.wing]
      );
      await client.query(
        `INSERT INTO establishment_resident_accounts (resident_user_id, establishment_user_id, identifier, birth_date, staff_access_role)
         VALUES ($1, $2, $3, $4, $5)`, [userId, ownerId, identifier, birthDate, staffAccessRole]
      );
      await lockAuditActor(client, actorId);
      await client.query(
        `INSERT INTO establishment_account_audit (id, establishment_user_id, target_user_id, actor_user_id, action, detail)
         VALUES ($1, $2, $3, $4, 'create', $5)`,
        [randomUUID(), ownerId, userId, actorId, accountRole === 'staff' ? staffAccessRole : null]
      );
      await client.query('COMMIT');
      return { id: userId, identifier };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function loginEstablishmentResident({ identifier, firstName, lastName, birthDate, password }) {
    await ensureSchema();
    if (typeof identifier !== 'string' || !/^[0-9a-f]{24}$/i.test(identifier) ||
        typeof firstName !== 'string' || typeof lastName !== 'string' ||
        typeof birthDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate) ||
        typeof password !== 'string' || password.length > 256) {
      throw new AuthError(400, 'Complétez les informations de connexion.');
    }
    const client = await pool.connect();
    let failed = false;
    let result;
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT u.*, s.name AS senior_name, account.password_change_required, account.staff_access_role AS establishment_staff_role, account.failed_attempts,
                (account.locked_until > CURRENT_TIMESTAMP) AS locked,
                account.birth_date::text AS birth_date, (u.account_photo IS NOT NULL) AS has_account_photo
         FROM establishment_resident_accounts account
         JOIN app_users u ON u.id = account.resident_user_id
         JOIN senior_profiles s ON s.id = u.senior_id
         WHERE account.identifier = $1 FOR UPDATE OF account, u`,
        [identifier.toLowerCase()]
      );
      const row = rows[0];
      const matches = await verifyPassword(password, row?.password_salt || DUMMY_SALT.toString('hex'),
        row?.password_hash || DUMMY_HASH.toString('hex'));
      const valid = row && row.is_active && !row.locked && matches &&
        row.first_name.toLocaleLowerCase('fr-FR') === firstName.trim().toLocaleLowerCase('fr-FR') &&
        row.last_name.toLocaleLowerCase('fr-FR') === lastName.trim().toLocaleLowerCase('fr-FR') &&
        row.birth_date === birthDate;
      if (!valid) {
        if (row && !row.locked) {
          await client.query(
            `UPDATE establishment_resident_accounts
             SET failed_attempts = CASE WHEN locked_until IS NOT NULL AND locked_until <= CURRENT_TIMESTAMP THEN 1 ELSE failed_attempts + 1 END,
             locked_until = CASE WHEN locked_until IS NOT NULL AND locked_until <= CURRENT_TIMESTAMP THEN NULL
               WHEN failed_attempts + 1 >= 5 THEN CURRENT_TIMESTAMP + INTERVAL '15 minutes' ELSE NULL END
             WHERE resident_user_id = $1`, [row.id]
          );
        }
        failed = true;
      } else {
        await client.query(
          'UPDATE establishment_resident_accounts SET failed_attempts = 0, locked_until = NULL WHERE resident_user_id = $1',
          [row.id]
        );
        result = { token: await createSession(client, row.id), user: publicUser(row) };
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    if (failed) throw new AuthError(401, 'Informations incorrectes ou accès temporairement bloqué. Réessayez plus tard.');
    return result;
  }

  async function resetEstablishmentResidentPassword(ownerId, residentId, password, accountRole = 'senior', actorId = null) {
    await ensureSchema();
    if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH || password.length > 256) {
      throw new AuthError(400, 'Le mot de passe provisoire doit contenir au moins 12 caractères.');
    }
    const credentials = await hashPassword(password);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT account.resident_user_id FROM establishment_resident_accounts account
         JOIN app_users owner ON owner.id = account.establishment_user_id
         JOIN app_users resident ON resident.id = account.resident_user_id
         WHERE owner.id = $1 AND account.resident_user_id = $2 AND owner.role = 'establishment'
           AND owner.is_active = TRUE AND owner.establishment_subscription_active = TRUE AND resident.is_active = TRUE
           AND resident.role = $3
         FOR UPDATE OF owner, account, resident`, [ownerId, residentId, accountRole]
      );
      if (!rows.length) throw new AuthError(404, 'Compte introuvable ou abonnement inactif.');
      await client.query('UPDATE app_users SET password_salt = $2, password_hash = $3 WHERE id = $1',
        [residentId, credentials.salt, credentials.hash]);
      await client.query(
        `UPDATE establishment_resident_accounts SET password_change_required = TRUE, failed_attempts = 0, locked_until = NULL
         WHERE resident_user_id = $1`, [residentId]
      );
      await client.query('DELETE FROM app_sessions WHERE user_id = $1', [residentId]);
      await lockAuditActor(client, actorId);
      await client.query(
        `INSERT INTO establishment_account_audit (id, establishment_user_id, target_user_id, actor_user_id, action)
         VALUES ($1, $2, $3, $4, 'reset_password')`,
        [randomUUID(), ownerId, residentId, actorId]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function changeEstablishmentResidentPassword(userId, currentPassword, newPassword, acceptedTerms, acceptedTermsVersion) {
    await ensureSchema();
    if (acceptedTerms !== true || acceptedTermsVersion !== TERMS_VERSION) {
      throw new AuthError(400, 'Vous devez accepter les conditions générales d’utilisation en vigueur.');
    }
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' ||
        newPassword.length < PASSWORD_MIN_LENGTH || newPassword.length > 256 || newPassword === currentPassword) {
      throw new AuthError(400, 'Choisissez un nouveau mot de passe différent, de 12 caractères minimum.');
    }
    const credentials = await hashPassword(newPassword);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT u.*, s.name AS senior_name, account.password_change_required,
                account.staff_access_role AS establishment_staff_role,
                (u.account_photo IS NOT NULL) AS has_account_photo
         FROM app_users u JOIN senior_profiles s ON s.id = u.senior_id
         JOIN establishment_resident_accounts account ON account.resident_user_id = u.id
         WHERE u.id = $1 AND u.is_active = TRUE FOR UPDATE OF u, account`, [userId]
      );
      const row = rows[0];
      if (!row || !row.password_change_required ||
          !await verifyPassword(currentPassword, row.password_salt, row.password_hash)) {
        throw new AuthError(401, 'Mot de passe provisoire incorrect ou accès indisponible.');
      }
      await client.query(
        `UPDATE app_users SET password_salt = $2, password_hash = $3, terms_accepted_at = CURRENT_TIMESTAMP,
         terms_version = $4 WHERE id = $1`, [userId, credentials.salt, credentials.hash, TERMS_VERSION]
      );
      await client.query('UPDATE establishment_resident_accounts SET password_change_required = FALSE WHERE resident_user_id = $1', [userId]);
      await client.query('DELETE FROM app_sessions WHERE user_id = $1', [userId]);
      const token = await createSession(client, userId);
      await client.query('COMMIT');
      return { token, user: publicUser({ ...row, password_change_required: false }) };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function login({ email, password }) {
    await ensureSchema();
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      throw new AuthError(400, 'Saisissez votre adresse e-mail et votre mot de passe.');
    }

    const normalizedEmail = email.trim().toLowerCase();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT u.id, u.senior_id, u.name, u.first_name, u.last_name, u.email, u.role, u.is_active,
                COALESCE((SELECT account.staff_access_role FROM establishment_resident_accounts account
                          WHERE account.resident_user_id = u.id), 'care') AS establishment_staff_role,
                u.room_number, u.floor, u.wing,
              u.verification_status,
              u.is_legal_guardian, u.guardian_verification_status,
              u.home_latitude, u.home_longitude, u.service_radius_km,
              u.agenda_country, u.agenda_timezone,
              u.account_commune_name, u.account_commune_code, u.account_commune_latitude, u.account_commune_longitude,
              u.weather_commune_name, u.weather_commune_latitude, u.weather_commune_longitude, u.weather_commune_updated_at,
              u.premium_status, u.premium_until,
              u.profile_photo_url, u.civility, u.share_account_photo, (u.account_photo IS NOT NULL) AS has_account_photo,
              u.admin_password_change_required AS password_change_required,
              u.password_salt, u.password_hash,
              s.name AS senior_name
         FROM app_users u
         JOIN senior_profiles s ON s.id = u.senior_id
         WHERE u.email = $1 FOR UPDATE OF u`,
        [normalizedEmail]
      );
      const row = rows[0];
      const matches = row
        ? await verifyPassword(password, row.password_salt, row.password_hash)
        : await verifyPassword(password, DUMMY_SALT.toString('hex'), DUMMY_HASH.toString('hex'));

      if (!row || !row.is_active || !matches) {
        throw new AuthError(401, 'Adresse e-mail ou mot de passe incorrect.');
      }
      const token = await createSession(client, row.id);
      await client.query('COMMIT');
      return { token, user: publicUser(row) };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function authenticate(token) {
    await ensureSchema();
    const { rows } = await pool.query(
      `SELECT u.id, u.senior_id, u.name, u.first_name, u.last_name, u.email, u.role, u.is_active,
              COALESCE((SELECT account.staff_access_role FROM establishment_resident_accounts account
                        WHERE account.resident_user_id = u.id), 'care') AS establishment_staff_role,
              u.room_number, u.floor, u.wing,
              u.verification_status,
              u.is_legal_guardian, u.guardian_verification_status,
              u.home_latitude, u.home_longitude, u.service_radius_km,
              u.agenda_country, u.agenda_timezone,
              u.account_commune_name, u.account_commune_code, u.account_commune_latitude, u.account_commune_longitude,
              u.weather_commune_name, u.weather_commune_latitude, u.weather_commune_longitude, u.weather_commune_updated_at,
              u.premium_status, u.premium_until,
              u.profile_photo_url, u.civility, u.share_account_photo, (u.account_photo IS NOT NULL) AS has_account_photo,
              (u.admin_password_change_required OR COALESCE((SELECT account.password_change_required FROM establishment_resident_accounts account
                        WHERE account.resident_user_id = u.id), FALSE)) AS password_change_required,
              s.name AS senior_name
       FROM app_sessions session
       JOIN app_users u ON u.id = session.user_id
       JOIN senior_profiles s ON s.id = u.senior_id
       WHERE session.token_hash = $1 AND session.expires_at > CURRENT_TIMESTAMP
         AND u.is_active = TRUE`,
      [hashToken(token)]
    );
    return rows[0] ? publicUser(rows[0]) : null;
  }

  async function logout(token) {
    await ensureSchema();
    await pool.query('DELETE FROM app_sessions WHERE token_hash = $1', [hashToken(token)]);
  }

  async function requestAccountClosure(userId, password, administrative = null) {
    await ensureSchema();
    if (!administrative && (typeof password !== 'string' || !password)) {
      throw new AuthError(400, 'Saisissez votre mot de passe pour confirmer la clôture du compte.');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT id, email, is_active, password_salt, password_hash
         FROM app_users
         WHERE id = $1
         FOR UPDATE`,
        [userId]
      );
      const account = rows[0];
      if (!account || (!administrative && !account.is_active)) {
        throw new AuthError(409, 'Ce compte est déjà clôturé ou indisponible.');
      }
      if (administrative && (userId === administrative.actorId ||
          (account.email && administrative.adminEmails.has(account.email.toLowerCase())))) {
        throw new AuthError(409, 'Un compte administrateur ne peut pas être clôturé depuis cet écran.');
      }
      if (administrative) {
        const existing = await client.query('SELECT id FROM app_account_closure_requests WHERE user_id = $1 LIMIT 1', [userId]);
        if (existing.rows.length) throw new AuthError(409, 'Une clôture existe déjà pour ce compte.');
      }
      if (!administrative && !await verifyPassword(password, account.password_salt, account.password_hash)) {
        throw new AuthError(401, 'Le mot de passe est incorrect. La demande n’a pas été enregistrée.');
      }

      const requestId = randomUUID();
      const { rows: requestRows } = await client.query(
        `INSERT INTO app_account_closure_requests (id, user_id, initiated_by, initiation_reason)
         VALUES ($1, $2, $3, $4)
         RETURNING id, requested_at`,
        [requestId, userId, administrative?.actorId || null, administrative?.reason || null]
      );
      await client.query(
        `UPDATE app_users
         SET is_active = FALSE,
             establishment_subscription_active = FALSE,
             establishment_user_count = NULL,
             directory_listed = FALSE,
             directory_activity = NULL,
             directory_description = NULL,
             directory_city = NULL,
             profile_photo_url = NULL,
             profile_photo = NULL,
             profile_photo_content_type = NULL,
             account_photo = NULL,
             account_photo_content_type = NULL,
             share_account_photo = FALSE,
             civility = 'unspecified',
             home_latitude = NULL,
             home_longitude = NULL,
             account_commune_name = NULL,
             account_commune_code = NULL,
             account_commune_latitude = NULL,
             account_commune_longitude = NULL,
             delivery_street = NULL,
             delivery_postal_code = NULL,
             delivery_city = NULL,
             delivery_country = NULL,
             tablet_purchase_interest = 'none',
             daily_interests = NULL,
             daily_interest_text = NULL,
             weather_commune_name = NULL,
             weather_commune_latitude = NULL,
             weather_commune_longitude = NULL,
             weather_commune_updated_at = NULL,
             google_calendar_refresh_token = NULL,
             google_calendar_connected_at = NULL,
             notification_phone = NULL,
             email_notifications_enabled = FALSE,
             sms_notifications_enabled = FALSE,
             email_notifications_consent_at = NULL,
             sms_notifications_consent_at = NULL
         WHERE id = $1`,
        [userId]
      );
      await client.query('DELETE FROM app_sessions WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM app_discovery_favorites WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM establishment_profiles WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM establishment_registration_documents WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM establishment_contacts WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM establishment_account_audit WHERE target_user_id = $1 OR establishment_user_id = $1', [userId]);
      await client.query('UPDATE establishment_account_audit SET actor_user_id = NULL WHERE actor_user_id = $1', [userId]);
      await client.query('DELETE FROM establishment_resident_accounts WHERE resident_user_id = $1', [userId]);
      await client.query('DELETE FROM establishment_care_consent WHERE resident_user_id = $1', [userId]);
      await client.query('DELETE FROM establishment_care_entries WHERE resident_user_id = $1', [userId]);
      await client.query('DELETE FROM establishment_care_audit WHERE resident_user_id = $1', [userId]);
      await client.query(
        `UPDATE establishment_care_entries SET author_user_id = NULL, author_name = 'Compte clôturé'
         WHERE author_user_id = $1`, [userId]
      );
      await client.query('UPDATE establishment_care_audit SET user_id = NULL WHERE user_id = $1', [userId]);
      await client.query('UPDATE app_logs SET author_user_id = NULL WHERE author_user_id = $1', [userId]);
      await client.query('DELETE FROM app_shopping_lists WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM app_shopping_list_shares WHERE owner_user_id = $1 OR recipient_user_id = $1', [userId]);
      await client.query('DELETE FROM app_home_visit_qr_tokens WHERE senior_user_id = $1', [userId]);
      await client.query(
        `DELETE FROM planning_service_reviews
         WHERE rated_by = $1 OR recipient_id IN (
           SELECT id FROM planning_recipients
           WHERE senior_id = (SELECT senior_id FROM app_users WHERE id = $1 AND role = 'senior')
         )`,
        [userId]
      );
      await client.query('DELETE FROM app_louis_daily_entries WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM app_admin_account_metadata WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM app_admin_tablet_transactions WHERE user_id = $1', [userId]);
      await client.query(
        `DELETE FROM app_family_photos
         WHERE author_user_id = $1 OR senior_profile_id = (SELECT senior_id FROM app_users WHERE id = $1)`,
        [userId]
      );
      await client.query(
        'DELETE FROM app_key_contacts WHERE senior_id = (SELECT senior_id FROM app_users WHERE id = $1 AND role = $2)',
        [userId, 'senior']
      );
      await client.query('DELETE FROM app_push_subscriptions WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM app_lost_person_events WHERE senior_user_id = $1', [userId]);
      await client.query('DELETE FROM app_lost_person_consent WHERE senior_user_id = $1', [userId]);
      await client.query(
        'DELETE FROM app_lost_person_allowed_recipients WHERE senior_user_id = $1 OR recipient_user_id = $1',
        [userId]
      );
      await client.query('DELETE FROM app_lost_person_recipients WHERE recipient_user_id = $1', [userId]);
      await client.query('UPDATE app_lost_person_events SET closed_by = NULL WHERE closed_by = $1', [userId]);
      await client.query('DELETE FROM app_google_calendar_oauth_states WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM app_personal_google_connections WHERE owner_user_id = $1', [userId]);
      await client.query('DELETE FROM app_personal_google_oauth_states WHERE owner_user_id = $1', [userId]);
      await client.query('DELETE FROM app_personal_outlook_connections WHERE owner_user_id = $1', [userId]);
      await client.query('DELETE FROM app_personal_outlook_oauth_states WHERE owner_user_id = $1', [userId]);
      await client.query('DELETE FROM app_personal_google_import_runs WHERE owner_user_id = $1', [userId]);
      await client.query('DELETE FROM app_personal_google_event_links WHERE owner_user_id = $1', [userId]);
      await client.query(
        `DELETE FROM app_user_contacts
         WHERE user_id = $1 OR contact_user_id = $1`,
        [userId]
      );
      await client.query('COMMIT');
      return {
        requestId: requestRows[0].id,
        requestedAt: requestRows[0].requested_at
      };
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') {
        throw new AuthError(409, 'Une demande de clôture est déjà en cours pour ce compte.');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return { authenticate, createPasswordReset, ensureSchema, login, logout, register, requestAccountClosure, resetPassword,
    createAdministrativeAccount,
    createEstablishmentResident, loginEstablishmentResident, resetEstablishmentResidentPassword, changeEstablishmentResidentPassword };
}

module.exports = {
  AuthError,
  PASSWORD_MIN_LENGTH,
  TERMS_VERSION,
  createAuthService,
  hashPassword,
  lockAuditActor,
  validateTabletSettings,
  validateResidentLocation,
  verifyPassword
};
