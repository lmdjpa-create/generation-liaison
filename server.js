const express = require('express');
const cors = require('cors');
const { createIpRateLimiter } = require('./request-protection');
const path = require('path');
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { databaseCapacity, readContainerMemory } = require('./resource-capacity');
const { Pool } = require('pg');
const { AuthError, createAuthService, TERMS_VERSION, validateTabletSettings, validateResidentLocation, lockAuditActor } = require('./auth');
const { reviewAccountClosure } = require('./account-closure-review');
const { isAiProviderConfigured } = require('./ai-provider');
const { getServiceDistance } = require('./distance');
const notificationDelivery = require('./notification-delivery');
const { registerUrgentCalls } = require('./urgent-calls');
const { isAllowedWebPushSubscription } = require('./push-subscriptions');
const googleCalendar = require('./google-calendar');
const {
  startPersonalGoogleImportCleanup, stageGoogleCalendarImport, stageGoogleCalendarChanges
} = require('./personal-google-import');
const { createPersonalGoogleConnection } = require('./personal-google-connection');
const { applyInitialPersonalGoogleImport } = require('./personal-google-initial-import');
const { applyPersonalGoogleChanges } = require('./personal-google-changes-import');
const {
  previewSimpleGoogleConflict, previewSimpleGoogleDeletion,
  recordSimpleGoogleConflictDecision, verifySimpleGoogleConflictDecision
} = require('./personal-google-conflict-preview');
const { cancelGoogleConflictDecision } = require('./personal-google-decisions');
const { assertLegacyBookingsSafeForLink, assertScheduleAvailable, lockScheduleParticipants } = require('./schedule-conflicts');
const { startTaskReminderWorker } = require('./task-reminders');
const { startDiscoveryReminderWorker } = require('./discovery-reminders');
const discoveryCatalog = require('./discovery-catalog');
const { startDailyDigestWorker } = require('./daily-digest');
const { startBirthdayReminderWorker } = require('./birthday-reminders');
const { startAgendaReminderWorker } = require('./agenda-reminders');
const { personalOccurrencesQuery } = require('./agenda-occurrence-sql');
const { getAgendaCountries, getCountryTimeZones, resolveAgendaOccurrence, convertParisPublicEvent } = require('./agenda-timezone');
const { createPlanningGoogleSync } = require('./planning-google-sync');
const { searchGooglePlaces, mergeExternalProfessionals } = require('./google-directory');
const {
  generateAdminReply,
  generateWellbeingAssessment,
  wellbeingFixedReply,
  generatePersonalReply,
  suggestMessageRewrite,
  suggestJournalSummary,
  suggestTask,
  reviewSiteMetrics
} = require('./ai-assistant');
const { createSiteMonitor, siteArea } = require('./site-monitor');
const { startSiteAlertWorker } = require('./site-monitor-alerts');
const { createWeatherService } = require('./weather');
const { isLocalDemoEnvironment } = require('./local-demo');
const {
  LOST_PERSON_REAL_FEATURE_ENABLED, LOST_PERSON_WEB_FEATURE_ENABLED, LOST_PERSON_WEB_CONSENT_VERSION
} = require('./lost-person-feature');
const {
  eligibleRecipientsSql, listLostPersonRecipients, setLostPersonRecipients,
  setLostPersonConsent, createLostPersonDeviceGrant, cancelLostPersonDeviceGrantAttempt, revokeLostPersonDeviceGrant,
  getLostPersonDeviceSearch, recordLostPersonDevicePosition, validLostPersonPosition,
  startLostPersonEvent, getLostPersonPosition, closeLostPersonEvent
} = require('./lost-person-store');
const {
  availableSlots,
  dateInTimeZone,
  getDailyRange,
  isValidIsoDate,
  isValidTimeZone,
  normalizeWeeklyAvailability,
  zonedDateTimeToUtc
} = require('./directory');

require('dotenv').config();

const app = express();
const trustProxyHops = process.env.TRUST_PROXY_HOPS === undefined ? '0' : process.env.TRUST_PROXY_HOPS;
if (!/^[0-5]$/.test(trustProxyHops)) {
  throw new Error('TRUST_PROXY_HOPS must be an integer between 0 and 5.');
}
app.set('trust proxy', Number(trustProxyHops));
const SENIOR_GENERATIVE_CHAT_ENABLED = false;
if (process.env.LOST_PERSON_REAL_FEATURE_ENABLED === 'true') {
  console.error('La localisation Android en arrière-plan et les alertes externes restent désactivées malgré la configuration.');
}
const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 10_000
    })
  : null;
const authService = createAuthService(pool);
const personalGoogleConnection = createPersonalGoogleConnection({ pool, calendar: googleCalendar });
const coordinatorEmails = new Set(
  (process.env.PLANNING_COORDINATOR_EMAILS || '')
    .split(',')
    .map(email => email.trim().toLowerCase())
    .filter(Boolean)
);
const fullAdminEmails = new Set(
  (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map(email => email.trim().toLowerCase())
    .filter(Boolean)
);
const adminRoleEmails = Object.fromEntries([
  ['read', 'ADMIN_READONLY_EMAILS'], ['accounts', 'ADMIN_ACCOUNTS_EMAILS'], ['tablets', 'ADMIN_TABLETS_EMAILS']
].map(([role, variable]) => [role, new Set((process.env[variable] || '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean))]));
const adminEmails = new Set([...fullAdminEmails, ...Object.values(adminRoleEmails).flatMap(emails => [...emails])]);

function getAdminPermissions(email) {
  const key = typeof email === 'string' ? email.toLowerCase() : '';
  const full = fullAdminEmails.has(key);
  const accounts = full || adminRoleEmails.accounts.has(key);
  const tablets = full || adminRoleEmails.tablets.has(key);
  return { read: adminEmails.has(key), accounts, tablets, full };
}
const adminAccessCode = process.env.ADMIN_ACCESS_CODE || '';
const adminAccessCodeHash = adminAccessCode.length >= 32
  ? createHash('sha256').update(adminAccessCode).digest()
  : null;
const assistantMessageTimes = new Map();
const seniorLinkRequestTimes = new Map();
const seniorInvitationTimes = new Map();
const siteMonitor = createSiteMonitor();
const weatherService = createWeatherService({ apiKey: process.env.VISUAL_CROSSING_API_KEY });
const weatherRequestTimes = new Map();
const residentLoginTimes = new Map();

const allowedOrigins = new Set((process.env.CORS_ALLOWED_ORIGINS === undefined
  ? 'https://generation-liaison.fr,https://www.generation-liaison.fr,https://generation-liaison.onrender.com,capacitor://localhost,https://localhost,http://localhost,http://localhost:3000,http://127.0.0.1:3000'
  : process.env.CORS_ALLOWED_ORIGINS).split(',').map(origin => origin.trim()).filter(Boolean));
const production = process.env.NODE_ENV === 'production';
const quotaMultiplier = production ? 1 : process.env.NODE_ENV === 'test' ? 1000 : 10;
const limitMessage = 'Trop de requêtes. Réessayez plus tard.';
const apiLimiter = createIpRateLimiter({ limit: 600 * quotaMultiplier, windowMs: 60_000, message: limitMessage });
const authLimiters = {
  '/api/auth/login': createIpRateLimiter({ limit: 30 * quotaMultiplier, windowMs: 60_000, message: limitMessage }),
  '/api/auth/register': createIpRateLimiter({ limit: 10 * quotaMultiplier, windowMs: 60_000, message: limitMessage }),
  '/api/auth/password-reset/request': createIpRateLimiter({ limit: 5 * quotaMultiplier, windowMs: 60_000, message: limitMessage })
};

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=(self)');
  res.vary('Origin');
  if (production) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
});
app.use(cors({
  origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
  preflightContinue: true
}));
app.use((req, res, next) => {
  const requestPath = req.path.toLowerCase().replace(/\/$/, '');
  if (!requestPath.startsWith('/api/') || requestPath === '/api/status') return next();
  return apiLimiter(req, res, () => {
    const limiter = authLimiters[requestPath];
    return limiter ? limiter(req, res, next) : next();
  });
});
app.use((req, res, next) => {
  if (req.method === 'OPTIONS' && res.get('Access-Control-Allow-Origin')) return res.sendStatus(204);
  return next();
});
app.use((req, res, next) => {
  if (req.path.startsWith('/api/') && !req.path.startsWith('/api/admin/site-monitor') &&
      !(req.path === '/api/weather' && !process.env.VISUAL_CROSSING_API_KEY)) {
    const area = siteArea(req.path);
    res.on('finish', () => siteMonitor.record(res.statusCode, area));
  }
  next();
});
app.use(express.json());
app.get('/api/local-demo', (req, res) => {
  if (!isLocalDemoEnvironment(process.env)) return res.sendStatus(404);
  res.set('Cache-Control', 'no-store').json({ localDemo: true });
});
app.get('/admin', (req, res) => res.sendFile('admin.html', { root: path.join(__dirname, 'dist') }));
const audiencePages = {
    '/seniors': 'presentation-senior.html',
    '/aidants-familiaux': 'presentation-proches.html',
    '/intervenants-domicile': 'presentation-intervenants.html',
    '/residences-seniors': 'presentation-residences.html'
};
for (const [route, file] of Object.entries(audiencePages)) {
    app.get(route, (req, res) => res.sendFile(file, { root: path.join(__dirname, 'dist') }));
}
app.get('/evenements', (req, res) => res.sendFile('evenements/index.html', { root: path.join(__dirname, 'dist') }));
app.use(express.static(path.join(__dirname, 'dist')));

function sendApiError(res, error, fallbackMessage) {
  if (error instanceof AuthError) {
    return res.status(error.status).json({ error: error.message });
  }

  console.error(error);
  return res.status(500).json({ error: fallbackMessage });
}

async function getEstablishmentAccountManagementContext(user) {
  if (user.role === 'establishment') return { ownerId: user.id, isDirector: true };
  if (user.role !== 'staff' || user.establishmentStaffRole !== 'access_manager') return null;
  const { rows } = await pool.query(
    `SELECT owner.id AS owner_id
     FROM establishment_resident_accounts membership
     JOIN app_users manager ON manager.id = membership.resident_user_id
     JOIN app_users owner ON owner.id = membership.establishment_user_id
     WHERE manager.id = $1 AND manager.role = 'staff' AND manager.is_active
       AND membership.staff_access_role = 'access_manager'
       AND owner.role = 'establishment' AND owner.is_active AND owner.establishment_subscription_active`,
    [user.id]
  );
  return rows[0] ? { ownerId: rows[0].owner_id, isDirector: false } : null;
}

function canAccessAccountSettings(req) {
  return (req.method === 'GET' && req.path === '/api/notifications/config') ||
    (['GET', 'PUT'].includes(req.method) && req.path === '/api/notifications/preferences') ||
    (['POST', 'PATCH', 'DELETE'].includes(req.method) && req.path === '/api/notifications/push-subscriptions') ||
    (req.method === 'PUT' && req.path === '/api/account/profile') ||
    (['GET', 'PUT'].includes(req.method) && req.path === '/api/account/birth-date') ||
    (['GET', 'PUT'].includes(req.method) && req.path === '/api/account/tablet-interest') ||
    (['GET', 'PUT'].includes(req.method) && req.path === '/api/account/daily-digest') ||
    (['GET', 'PUT'].includes(req.method) && req.path === '/api/account/discovery-reminder') ||
    (['GET', 'PUT', 'DELETE'].includes(req.method) && req.path === '/api/account/profile-photo') ||
    (req.method === 'POST' && req.path === '/api/account/closure-request') ||
    (req.method === 'POST' && req.path === '/api/account/concern-report');
}

function canPendingProfessionalAccess(req) {
  return req.path === '/api/auth/me' ||
    req.path === '/api/auth/logout' ||
    req.path === '/api/notifications' ||
    canAccessAccountSettings(req) ||
    req.path.startsWith('/api/professional-verification/documents');
}

function matchesDocumentSignature(buffer, contentType) {
  if (!Buffer.isBuffer(buffer)) return false;
  if (contentType === 'application/pdf') return buffer.subarray(0, 5).toString() === '%PDF-';
  if (contentType === 'image/jpeg') return buffer.length >= 3 &&
    buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (contentType === 'image/png') {
    return buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  return false;
}

function hashOAuthState(state) {
  return createHash('sha256').update(state).digest('hex');
}

function isValidUuid(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function hasValidCoordinates(latitude, longitude) {
  return typeof latitude === 'number' && Number.isFinite(latitude) &&
    latitude >= -90 && latitude <= 90 &&
    typeof longitude === 'number' && Number.isFinite(longitude) &&
    longitude >= -180 && longitude <= 180;
}

async function getCalendarAccessToken(encryptedRefreshToken) {
  if (!encryptedRefreshToken) return null;
  return googleCalendar.getAccessToken(googleCalendar.decryptRefreshToken(encryptedRefreshToken));
}

const planningGoogleSync = createPlanningGoogleSync({
  pool, calendar: googleCalendar, getAccessToken: getCalendarAccessToken, notify: insertAppNotification
});
let planningSyncWorkerStarted = false;

async function getProfessionalBusyIntervals(client, professionalId, start, end, accessToken) {
  const { rows } = await client.query(
    `SELECT scheduled_at AS start_at,
            scheduled_at + duration_minutes * INTERVAL '1 minute' AS end_at
     FROM app_directory_bookings
     WHERE professional_user_id = $1
       AND (status = 'confirmed' OR (status = 'pending' AND hold_expires_at > CURRENT_TIMESTAMP))
       AND scheduled_at < $3
       AND scheduled_at + duration_minutes * INTERVAL '1 minute' > $2
     UNION ALL
     SELECT scheduled_at,
            scheduled_at + duration_minutes * INTERVAL '1 minute'
     FROM planning_visits
     WHERE assigned_user_id = $1 AND status = 'scheduled'
       AND acceptance_status = 'accepted'
       AND scheduled_at < $3
       AND scheduled_at + duration_minutes * INTERVAL '1 minute' > $2
     UNION ALL
     SELECT booking.requested_at,
            booking.requested_at + INTERVAL '30 minutes'
     FROM planning_service_bookings booking
     JOIN planning_service_partners partner ON partner.id = booking.partner_id
     WHERE partner.user_id = $1 AND booking.status IN ('requested', 'confirmed')
       AND booking.requested_at < $3
       AND booking.requested_at + INTERVAL '30 minutes' > $2`,
    [professionalId, start, end]
  );
  const externalBusy = accessToken ? await googleCalendar.getBusyIntervals(accessToken, start, end) : [];
  return [
    ...externalBusy,
    ...rows.map(row => ({ start: new Date(row.start_at), end: new Date(row.end_at) }))
  ];
}

function redirectCalendarResult(res, status) {
  const appUrl = process.env.PUBLIC_APP_URL || 'https://generation-liaison.onrender.com';
  const target = new URL('/app-mobile.html', appUrl);
  target.searchParams.set('calendar', status);
  return res.redirect(target.toString());
}

function redirectPersonalCalendarResult(res, status) {
  const appUrl = process.env.PUBLIC_APP_URL || 'https://generation-liaison.onrender.com';
  const target = new URL('/app-mobile.html', appUrl);
  target.searchParams.set('personalCalendar', status);
  return res.redirect(target.toString());
}

function canPendingLegalGuardianAccess(req) {
  return (['/api/auth/me', '/api/auth/logout'].includes(req.path)) ||
    canAccessAccountSettings(req) ||
    (req.method === 'GET' && req.path === '/api/legal-guardian/documents') ||
    (req.method === 'PUT' && /^\/api\/legal-guardian\/documents\/(identity|guardianship)$/.test(req.path));
}

function canAccessAnnouncements(req) {
  return (req.method === 'GET' && req.path === '/api/announcements') ||
    (['PATCH', 'DELETE'].includes(req.method) && /^\/api\/announcements\/[0-9a-f-]+$/i.test(req.path));
}

function canManageEstablishmentAccounts(req) {
  return (['GET', 'POST'].includes(req.method) &&
      ['/api/establishment/residents', '/api/establishment/staff'].includes(req.path)) ||
    (req.method === 'PATCH' &&
      /^\/api\/establishment\/(?:residents|staff)\/[0-9a-f-]+\/status$/i.test(req.path)) ||
    (req.method === 'POST' &&
      /^\/api\/establishment\/(?:residents|staff)\/[0-9a-f-]+\/reset-password$/i.test(req.path));
}

function requireAuth(req, res, next) {
  const authorization = req.get('authorization') || '';
  const match = authorization.match(/^Bearer ([a-f0-9]{64})$/i);
  if (!match) {
    return res.status(401).json({ error: 'Veuillez vous connecter pour continuer.' });
  }

  authService.authenticate(match[1])
    .then(user => {
      if (!user) {
        return res.status(401).json({ error: 'Votre session a expiré. Reconnectez-vous.' });
      }

      req.authUser = addUserAccessFlags(user);
      req.authToken = match[1];
      if (user.passwordChangeRequired && !(
        (req.method === 'GET' && req.path === '/api/auth/me') ||
        (req.method === 'POST' && ['/api/auth/logout', '/api/auth/change-resident-password'].includes(req.path))
      )) return res.status(403).json({ error: 'Changez d’abord votre mot de passe provisoire.' });
      if (user.role === 'establishment' && !(
        canAccessAnnouncements(req) ||
        (req.method === 'GET' && req.path === '/api/assistant/daily-journal') ||
        (['GET', 'POST'].includes(req.method) && req.path === '/api/contacts') ||
        (req.method === 'GET' && /^\/api\/contacts\/[0-9a-f-]+\/photo$/i.test(req.path)) ||
        (['PUT', 'DELETE'].includes(req.method) && /^\/api\/contacts\/[0-9a-f-]+(\/photo)?$/i.test(req.path)) ||
        (req.method === 'GET' && hasActivePremium(req.authUser) && ['/api/notifications', '/api/messages/inbox'].includes(req.path)) ||
        (req.method === 'POST' && req.path === '/api/assistant/daily-journal') ||
        (req.method === 'POST' && req.path === '/api/assistant/journal-summary') ||
        (['GET', 'PUT'].includes(req.method) && req.path === '/api/account/tablet-interest') ||
        (['GET', 'PUT'].includes(req.method) && req.path === '/api/account/daily-digest') ||
        (req.method === 'GET' && req.path === '/api/auth/me') ||
        (req.method === 'POST' && ['/api/auth/logout', '/api/account/closure-request'].includes(req.path)) ||
        (['GET', 'PUT'].includes(req.method) && req.path === '/api/establishment') ||
        (['GET', 'PUT'].includes(req.method) && req.path === '/api/establishment/registration-document') ||
        (['GET', 'POST'].includes(req.method) && req.path === '/api/establishment/contacts') ||
        (['PUT', 'DELETE'].includes(req.method) && /^\/api\/establishment\/contacts\/[0-9a-f-]+$/i.test(req.path)) ||
        (['GET', 'POST'].includes(req.method) && req.path === '/api/establishment/residents') ||
        (req.method === 'GET' && ['/api/establishment/account-audit', '/api/establishment/consent-audit'].includes(req.path)) ||
        (req.method === 'PATCH' && /^\/api\/establishment\/residents\/[0-9a-f-]+\/status$/i.test(req.path)) ||
        (req.method === 'GET' && /^\/api\/establishment\/residents\/[0-9a-f-]+\/care-history$/i.test(req.path)) ||
        (req.method === 'PUT' && /^\/api\/establishment\/residents\/[0-9a-f-]+\/location$/i.test(req.path)) ||
        (req.method === 'POST' && /^\/api\/establishment\/residents\/[0-9a-f-]+\/reset-password$/i.test(req.path)) ||
        (['GET', 'POST'].includes(req.method) && req.path === '/api/establishment/staff') ||
        (req.method === 'POST' && req.path === '/api/establishment/announcements') ||
        (req.method === 'GET' && req.path === '/api/establishment/announcements/recipients') ||
        (req.method === 'POST' && /^\/api\/establishment\/staff\/[0-9a-f-]+\/(reset-password|disable)$/i.test(req.path)) ||
        (req.method === 'PATCH' && /^\/api\/establishment\/staff\/[0-9a-f-]+\/(status|role)$/i.test(req.path))
      )) {
        return res.status(403).json({ error: 'Cette fonction n’est pas disponible dans l’espace établissement.' });
      }
      if (user.role === 'staff' && user.establishmentStaffRole === 'access_manager' &&
          !((req.method === 'GET' && req.path === '/api/auth/me') ||
            (req.method === 'POST' && req.path === '/api/auth/logout') ||
            (req.method === 'POST' && req.path === '/api/auth/change-resident-password') ||
            canManageEstablishmentAccounts(req))) {
        return res.status(403).json({ error: 'Cette fonction n’est pas disponible dans le rôle gestionnaire des accès.' });
      }
      if (user.role === 'staff' && user.establishmentStaffRole !== 'access_manager' && !(
        canAccessAnnouncements(req) ||
        (req.method === 'GET' && ['/api/notifications', '/api/messages/inbox', '/api/assistant/daily-journal'].includes(req.path)) ||
        (['GET', 'POST'].includes(req.method) && req.path === '/api/contacts') ||
        (req.method === 'GET' && /^\/api\/contacts\/[0-9a-f-]+\/photo$/i.test(req.path)) ||
        (['PUT', 'DELETE'].includes(req.method) && /^\/api\/contacts\/[0-9a-f-]+(\/photo)?$/i.test(req.path)) ||
        (req.method === 'POST' && req.path === '/api/assistant/daily-journal') ||
        (req.method === 'POST' && req.path === '/api/assistant/journal-summary') ||
        (req.method === 'GET' && ['/api/auth/me', '/api/care/residents', '/api/care/entries', '/api/assistant/context/today', '/api/assistant/profile', '/api/assistant/conversation'].includes(req.path)) ||
        (req.method === 'DELETE' && /^\/api\/care\/entries\/[0-9a-f-]+$/i.test(req.path)) ||
        (req.method === 'PATCH' && /^\/api\/care\/entries\/[0-9a-f-]+\/read$/i.test(req.path)) ||
        (req.method === 'POST' && ['/api/auth/logout', '/api/auth/change-resident-password', '/api/care/entries', '/api/assistant/profile', '/api/assistant/message', '/api/assistant/handoff'].includes(req.path)) ||
        (req.method === 'PATCH' && req.path === '/api/assistant/profile')
      )) return res.status(403).json({ error: 'Cette fonction n’est pas disponible dans l’espace soignant.' });
      if (user.role === 'aidant' && user.isLegalGuardian &&
          user.guardianVerificationStatus !== 'approved' && !canPendingLegalGuardianAccess(req) && !canAccessAnnouncements(req)) {
        return res.status(403).json({
          error: user.guardianVerificationStatus === 'rejected'
            ? 'Votre justificatif de tutelle doit être complété avant l’accès aux profils.'
            : 'Votre tutelle doit être vérifiée par l’administration avant l’accès aux profils.'
        });
      }
      if (user.role === 'pro' && user.verificationStatus !== 'approved' && !canPendingProfessionalAccess(req) && !canAccessAnnouncements(req)) {
        return res.status(403).json({
          error: user.verificationStatus === 'rejected'
            ? 'Votre dossier doit être complété avant l’accès à l’espace intervenant.'
            : 'Votre dossier est en cours de vérification. L’accès intervenant sera ouvert après validation.'
        });
      }
      if (user.role !== 'aidant') return next();
      const selectedSeniorId = req.get('x-senior-profile-id');
      if (!selectedSeniorId) {
        req.authUser.seniorId = null;
        return next();
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(selectedSeniorId)) {
        return res.status(400).json({ error: 'Profil senior sélectionné invalide.' });
      }
      pool.query(
        `SELECT link.senior_profile_id
         FROM app_aidant_senior_links link
         JOIN app_users senior ON senior.senior_id = link.senior_profile_id
         WHERE link.aidant_user_id = $1
           AND link.senior_profile_id = $2
           AND link.suspended_at IS NULL
           AND senior.role = 'senior'
           AND senior.is_active = TRUE`,
        [user.id, selectedSeniorId]
      ).then(({ rows }) => {
        if (!rows[0]) {
          return res.status(403).json({ error: 'Ce profil senior n’est pas associé à votre compte.' });
        }
        req.authUser.seniorId = rows[0].senior_profile_id;
        return next();
      }).catch(error => sendApiError(res, error, 'Impossible de vérifier l’accès au profil senior.'));
    })
    .catch(error => sendApiError(res, error, 'Impossible de vérifier la session.'));
}

function requireAidantSeniorContext(req, res, next) {
  if (req.authUser.role === 'aidant' && !req.authUser.seniorId) {
    return res.status(409).json({ error: 'Aucun senior associé ou sélectionné pour cette action.' });
  }
  return next();
}

registerUrgentCalls(app, { pool, requireAuth, sendApiError });

app.put('/api/weather/location', requireAuth, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'La météo est réservée aux espaces senior et aidant.' });
  }
  const { location, migrate } = req.body || {};
  if ((migrate !== undefined && typeof migrate !== 'boolean') ||
      (location !== null && (!location || typeof location !== 'object' ||
        typeof location.name !== 'string' || !location.name.trim() || location.name.trim().length > 120 ||
        !hasValidCoordinates(location.latitude, location.longitude)))) {
    return res.status(400).json({ error: 'La commune choisie est invalide.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_users
       SET weather_commune_name = $2, weather_commune_latitude = $3,
           weather_commune_longitude = $4, weather_commune_updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND is_active = TRUE AND ($5::boolean = FALSE OR weather_commune_updated_at IS NULL)
       RETURNING weather_commune_name, weather_commune_latitude, weather_commune_longitude`,
      [req.authUser.id, location?.name.trim() || null, location?.latitude ?? null, location?.longitude ?? null, migrate === true]
    );
    if (rows[0]) {
      return res.json({
        location: rows[0].weather_commune_name
          ? { name: rows[0].weather_commune_name, latitude: rows[0].weather_commune_latitude, longitude: rows[0].weather_commune_longitude }
          : null
      });
    }
    const current = await pool.query(
      `SELECT weather_commune_name, weather_commune_latitude, weather_commune_longitude
       FROM app_users WHERE id = $1 AND is_active = TRUE`, [req.authUser.id]
    );
    if (!current.rows[0]) return res.status(401).json({ error: 'Votre session a expiré. Reconnectez-vous.' });
    const row = current.rows[0];
    return res.json({
      location: row.weather_commune_name
        ? { name: row.weather_commune_name, latitude: row.weather_commune_latitude, longitude: row.weather_commune_longitude }
        : null
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer la commune météo.');
  }
});

app.post('/api/weather', requireAuth, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'La météo est réservée aux espaces senior et aidant.' });
  }
  if (!hasValidCoordinates(req.body?.latitude, req.body?.longitude)) {
    return res.status(400).json({ error: 'La commune choisie est invalide.' });
  }
  if (!process.env.VISUAL_CROSSING_API_KEY) {
    return res.status(503).json({ error: 'La météo n’est pas encore configurée.' });
  }
  const now = Date.now();
  for (const [id, times] of weatherRequestTimes) {
    if (times[times.length - 1] <= now - 60_000) weatherRequestTimes.delete(id);
  }
  const recent = (weatherRequestTimes.get(req.authUser.id) || []).filter(time => time > now - 60_000);
  if (recent.length >= 20) {
    return res.status(429).json({ error: 'Trop de demandes météo. Réessayez dans une minute.' });
  }
  recent.push(now);
  weatherRequestTimes.set(req.authUser.id, recent);
  try {
    const result = await weatherService.getWeather(req.body.latitude, req.body.longitude);
    return res.json(result);
  } catch {
    console.error('Le service météo est indisponible ou a renvoyé une réponse invalide.');
    return res.status(503).json({ error: 'La météo est momentanément indisponible. Réessayez plus tard.' });
  }
});

function addUserAccessFlags(user) {
  return {
    ...user,
    isCoordinator: user.role === 'pro' && typeof user.email === 'string' && coordinatorEmails.has(user.email.toLowerCase()),
    isAdmin: typeof user.email === 'string' && adminEmails.has(user.email.toLowerCase()),
    adminPermissions: getAdminPermissions(user.email)
  };
}

function requireAdmin(req, res, next) {
  if (!req.authUser.isAdmin) {
    return res.status(403).json({ error: 'Cette page est réservée aux administrateurs autorisés.' });
  }
  if (!adminAccessCodeHash) {
    return res.status(503).json({ error: 'Le code de sécurité administrateur n’est pas configuré.' });
  }
  const providedCode = req.get('x-admin-access-code') || '';
  const providedHash = createHash('sha256').update(providedCode).digest();
  if (!timingSafeEqual(adminAccessCodeHash, providedHash)) {
    return res.status(403).json({ error: 'Code de sécurité administrateur incorrect.' });
  }
  const permissions = getAdminPermissions(req.authUser.email);
  req.authUser.adminPermissions = permissions;
  const accountPath = req.path === '/api/admin/accounts' ||
    /^\/api\/admin\/accounts\/[^/]+(?:$|\/(?:closure|premium|verification|guardian-verification|verification-documents|guardian-documents|senior-links)(?:\/[^/]+)?$)/.test(req.path);
  const tabletPath = /^\/api\/admin\/accounts\/[^/]+\/(?:administrative|tablet-mail|tablet-transactions)(?:\/|$)/.test(req.path);
  const readable = req.method === 'GET' && (
    ['/api/admin/overview', '/api/admin/monthly-statistics/export', '/api/admin/establishments'].includes(req.path) ||
    /^\/api\/admin\/accounts\/[^/]+\/details$/.test(req.path)
  );
  const accountOperation = (accountPath && !tabletPath) ||
    /^\/api\/admin\/(?:account-invitations|account-closure-requests|senior-link-requests|senior-link-removals|establishments)(?:\/|$)/.test(req.path);
  const tabletOperation = tabletPath || req.path === '/api/admin/tablet-interests';
  if (!permissions.full && !readable &&
      !(permissions.accounts && accountOperation) && !(permissions.tablets && tabletOperation)) {
    return res.status(403).json({ error: 'Vos droits administratifs ne permettent pas cette action.' });
  }
  return next();
}

const independentServiceDefinitions = [
  { id: 'exchange', name: 'Dons et troc', prefix: 'INDEPENDENT_EXCHANGE' },
  { id: 'social', name: 'Réseau social local', prefix: 'INDEPENDENT_SOCIAL' },
  { id: 'agenda', name: 'Agenda associatif', prefix: 'INDEPENDENT_AGENDA' }
];

function independentServiceLinks(kind) {
  return independentServiceDefinitions.map(({ id, name, prefix }) => {
    const value = process.env[`${prefix}_${kind}_URL`];
    if (!value) return { id, name, url: null };
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error('Invalid independent service URL');
    }
    return { id, name, url: url.href };
  });
}

app.get('/api/independent-services', (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const services = independentServiceLinks('PUBLIC').filter(service => service.url);
    return res.json({ services });
  } catch (error) {
    console.error('Configuration des adresses publiques des services indépendants invalide.');
    return res.status(503).json({ error: 'La configuration des services indépendants est invalide.' });
  }
});

app.get('/api/admin/independent-services', requireAuth, requireAdmin, (req, res) => {
  try {
    const services = independentServiceLinks('ADMIN');
    res.set('Cache-Control', 'private, no-store');
    return res.json({ services });
  } catch (error) {
    console.error('Configuration des administrations indépendantes invalide.');
    return res.status(503).json({ error: 'La configuration des services indépendants est invalide.' });
  }
});

function validateAssistantMessage(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 1200) {
    return null;
  }
  return value.trim();
}

app.post('/api/emergency-alert', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Cette alerte est réservée au compte senior.' });
  }
  const { number, confirmationMethod, confirmed, voiceConfirmationPhrase } = req.body || {};
  if (!['15', '112'].includes(number)) {
    return res.status(400).json({ error: 'Choisissez le 15 ou le 112.' });
  }
  if (confirmationMethod === 'click' && confirmed !== true) {
    return res.status(400).json({ error: 'Confirmez une deuxième fois avant de continuer.' });
  }
  if (confirmationMethod === 'voice' &&
      voiceConfirmationPhrase !== 'Je confirme l’appel d’urgence') {
    return res.status(400).json({ error: 'La confirmation vocale n’a pas été reconnue.' });
  }
  if (!['click', 'voice'].includes(confirmationMethod)) {
    return res.status(400).json({ error: 'Confirmez l’action par un bouton ou par la phrase demandée.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: aidants } = await client.query(
      `SELECT contact.contact_user_id
       FROM app_user_contacts contact
       JOIN app_users aidant ON aidant.id = contact.contact_user_id
       WHERE contact.user_id = $1
         AND aidant.role = 'aidant'
         AND aidant.is_active = TRUE
       FOR SHARE OF contact, aidant`,
      [req.authUser.id]
    );
    const alertId = randomUUID();
    const time = new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' });
    const seniorName = (req.authUser.name || req.authUser.seniorName || 'Le senior')
      .trim().split(/\s+/)[0];
    for (const aidant of aidants) {
      const message = `${seniorName} a confirmé une demande d’appel au ${number} à ${time} (heure de Paris). L’application ne peut pas vérifier que l’appel a été passé ou abouti.`;
      const notificationId = await insertAppNotification(
        client,
        aidant.contact_user_id,
        'emergency_alert',
        `Alerte d’urgence : appel au ${number} demandé`,
        message,
        'emergency_alert',
        alertId
      );
      await insertSafetyMessage(client, req.authUser.id, aidant.contact_user_id, notificationId, message);
    }
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.status(201).json({ notificationsQueued: aidants.length });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de préparer les notifications aux aidants.');
  } finally {
    client?.release();
  }
});

function realLostPersonFeatureDisabled(res) {
  res.set('Cache-Control', 'private, no-store');
  return res.status(503).json({
    error: 'La localisation et les alertes réelles ne sont pas activées.',
    enabled: false
  });
}

app.get('/api/lost-person/status', requireAuth, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!['senior', 'aidant', 'establishment'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Ce dispositif est réservé aux seniors, aidants et établissements.' });
  }
  if (!LOST_PERSON_WEB_FEATURE_ENABLED) {
    return res.json({ enabled: false, active: false });
  }
  const requestedSenior = req.query.seniorUserId;
  if (requestedSenior !== undefined &&
      (typeof requestedSenior !== 'string' || !isValidUuid(requestedSenior))) {
    return res.status(400).json({ error: 'Compte senior invalide.' });
  }
  if (req.authUser.role === 'senior' && requestedSenior !== undefined &&
      requestedSenior.toLowerCase() !== req.authUser.id) {
    return res.status(403).json({ error: 'Cette recherche est réservée à votre compte.' });
  }
  try {
    const where = req.authUser.role === 'senior'
      ? 'WHERE event.senior_user_id = $1'
      : `WHERE EXISTS (
           SELECT 1 FROM app_lost_person_recipients recipient
           JOIN app_lost_person_allowed_recipients allowed
             ON allowed.senior_user_id = event.senior_user_id AND allowed.recipient_user_id = recipient.recipient_user_id
           JOIN app_lost_person_consent consent ON consent.senior_user_id = event.senior_user_id
             AND consent.consented = TRUE AND consent.consent_version = $2
           WHERE recipient.event_id = event.id AND recipient.recipient_user_id = $1
         ) AND EXISTS (
           SELECT 1 FROM (${eligibleRecipientsSql('event.senior_user_id')}) eligible
           JOIN app_lost_person_allowed_recipients allowed
             ON allowed.senior_user_id = event.senior_user_id AND allowed.recipient_user_id = eligible.id
            AND allowed.relationship_at = eligible.relationship_at
           WHERE eligible.id = $1
         )`;
    const { rows } = await pool.query(
      `SELECT event.id, event.senior_user_id, event.status, event.opened_at, event.closed_at, event.expires_at
       FROM app_lost_person_events event
       ${where} AND event.consent_version = $2
         AND ($3::uuid IS NULL OR event.senior_user_id = $3)
       ORDER BY (event.status = 'active') DESC, opened_at DESC LIMIT 1`,
      [req.authUser.id, LOST_PERSON_WEB_CONSENT_VERSION, requestedSenior?.toLowerCase() || null]
    );
    const event = rows[0] || null;
    res.json({
      enabled: true, mode: 'web', consentVersion: LOST_PERSON_WEB_CONSENT_VERSION,
      active: event?.status === 'active', event
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de lire l’état du dispositif réel.');
  }
});

app.get('/api/lost-person/consent', requireAuth, async (req, res) => {
  if (!LOST_PERSON_WEB_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Le consentement est réservé au senior concerné.' });
  }
  try {
    const { rows } = await pool.query(
      'SELECT consented, consent_version FROM app_lost_person_consent WHERE senior_user_id = $1',
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({
      consented: rows[0]?.consented === true && rows[0]?.consent_version === LOST_PERSON_WEB_CONSENT_VERSION,
      consentVersion: rows[0]?.consent_version || null
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger le consentement.');
  }
});

app.put('/api/lost-person/consent', requireAuth, async (req, res) => {
  if (!LOST_PERSON_WEB_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Le consentement est réservé au senior concerné.' });
  }
  const { consented, consentVersion } = req.body || {};
  if (typeof consented !== 'boolean' || typeof consentVersion !== 'string' ||
      !consentVersion.trim() || consentVersion.trim().length > 32 ||
      (consented && consentVersion !== LOST_PERSON_WEB_CONSENT_VERSION)) {
    return res.status(400).json({ error: 'Consentement ou version de consentement invalide.' });
  }
  try {
    await setLostPersonConsent(pool, req.authUser.id, consented, consentVersion.trim());
    res.set('Cache-Control', 'private, no-store');
    res.json({ consented, consentVersion: consentVersion.trim() });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer le consentement.');
  }
});

app.post('/api/lost-person/device-grants', requireAuth, async (req, res) => {
  if (!LOST_PERSON_REAL_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  res.set('Cache-Control', 'private, no-store');
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Cette autorisation est réservée au senior concerné.' });
  }
  const { registrationId, attemptId } = req.body || {};
  if (!isValidUuid(registrationId) || !isValidUuid(attemptId)) {
    return res.status(400).json({ error: 'Inscription ou tentative Android invalide.' });
  }
  try {
    const sessionHash = createHash('sha256').update(req.authToken).digest('hex');
    const credential = await createLostPersonDeviceGrant(pool, req.authUser.id, sessionHash, registrationId, attemptId);
    if (!credential) return res.status(403).json({ error: 'Consentement ou inscription Android indisponible.' });
    res.status(201).json({ credential });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’autoriser cet appareil.');
  }
});

app.post('/api/lost-person/device-grants/cancel', requireAuth, async (req, res) => {
  if (!LOST_PERSON_REAL_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  res.set('Cache-Control', 'private, no-store');
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Cette autorisation est réservée au senior concerné.' });
  }
  const { registrationId, attemptId } = req.body || {};
  if (!isValidUuid(registrationId) || !isValidUuid(attemptId)) {
    return res.status(400).json({ error: 'Inscription ou tentative Android invalide.' });
  }
  try {
    const sessionHash = createHash('sha256').update(req.authToken).digest('hex');
    const cancelled = await cancelLostPersonDeviceGrantAttempt(pool, req.authUser.id, sessionHash, registrationId, attemptId);
    if (!cancelled) return res.status(403).json({ error: 'Inscription Android indisponible.' });
    res.json({ cancelled: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’annuler cette autorisation.');
  }
});

app.delete('/api/lost-person/device/grant', async (req, res) => {
  if (!LOST_PERSON_REAL_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  res.set('Cache-Control', 'private, no-store');
  const credential = (req.get('authorization') || '').match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!credential) return res.status(401).json({ error: 'Autorisation de l’appareil invalide.' });
  try {
    await revokeLostPersonDeviceGrant(pool, credential);
    res.json({ revoked: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de retirer l’autorisation de cet appareil.');
  }
});

app.get('/api/lost-person/device/search', async (req, res) => {
  if (!LOST_PERSON_REAL_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  res.set('Cache-Control', 'private, no-store');
  const credential = (req.get('authorization') || '').match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!credential) return res.status(401).json({ error: 'Autorisation de l’appareil invalide.' });
  try {
    const result = await getLostPersonDeviceSearch(pool, credential);
    if (!result) return res.status(401).json({ error: 'Autorisation de l’appareil expirée ou retirée.' });
    res.json({ active: Boolean(result.eventId), eventId: result.eventId });
  } catch (error) {
    sendApiError(res, error, 'Impossible de vérifier la recherche sur cet appareil.');
  }
});

app.post('/api/lost-person/device/events/:eventId/positions', async (req, res) => {
  if (!LOST_PERSON_REAL_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  res.set('Cache-Control', 'private, no-store');
  const credential = (req.get('authorization') || '').match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!credential) return res.status(401).json({ error: 'Autorisation de l’appareil invalide.' });
  if (!isValidUuid(req.params.eventId)) return res.status(400).json({ error: 'Identifiant de recherche invalide.' });
  try {
    const result = await recordLostPersonDevicePosition(pool, credential, req.params.eventId, req.body);
    if (!result) return res.status(401).json({ error: 'Autorisation de l’appareil expirée ou retirée.' });
    if (result.error === 'invalid_position') return res.status(400).json({ error: 'Position, précision ou heure invalide.' });
    if (result.error === 'inactive_event') return res.status(409).json({ error: 'Cette recherche n’est plus active.' });
    res.status(201).json(result);
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer la position de cet appareil.');
  }
});

app.get('/api/lost-person/recipients', requireAuth, async (req, res) => {
  if (!LOST_PERSON_WEB_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Cette liste est réservée au senior concerné.' });
  }
  try {
    const recipients = await listLostPersonRecipients(pool, req.authUser.id);
    res.set('Cache-Control', 'private, no-store');
    res.json({ recipients });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les destinataires.');
  }
});

app.put('/api/lost-person/recipients', requireAuth, async (req, res) => {
  if (!LOST_PERSON_WEB_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Seul le senior concerné peut choisir les destinataires.' });
  }
  const { recipientIds } = req.body || {};
  if (!Array.isArray(recipientIds) || recipientIds.length > 100 ||
      recipientIds.some(id => !isValidUuid(id)) ||
      new Set(recipientIds.map(id => id.toLowerCase())).size !== recipientIds.length) {
    return res.status(400).json({ error: 'Liste de destinataires invalide.' });
  }
  try {
    const result = await setLostPersonRecipients(pool, req.authUser.id, recipientIds.map(id => id.toLowerCase()));
    if (result === 'consent_required') return res.status(403).json({ error: 'Le consentement à la localisation est requis.' });
    if (result === 'ineligible_recipient') return res.status(400).json({ error: 'Un destinataire choisi n’est plus autorisé.' });
    res.set('Cache-Control', 'private, no-store');
    res.json({ saved: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer les destinataires.');
  }
});

async function beginLostPersonSearch(req, res, seniorId) {
  try {
    const result = await startLostPersonEvent(pool, seniorId, req.authUser.id, async (client, event) => {
      if (event.actorId !== event.seniorId) {
        await insertAppNotification(
          client, event.seniorId, 'lost_person_request', 'Demande de localisation',
          'Une recherche a été ouverte par une personne autorisée. La position peut être indisponible.',
          'lost_person', event.eventId
        );
      }
      for (const recipient of event.recipients) {
        if (recipient.id === event.actorId) continue;
        await insertAppNotification(
          client, recipient.id, 'lost_person_request', 'Recherche ouverte',
          'Une recherche a été ouverte. La position peut être indisponible. En cas de danger, appelez le 112.',
          'lost_person', event.eventId
        );
      }
    }, LOST_PERSON_WEB_CONSENT_VERSION);
    if (result.error === 'consent_required') {
      return res.status(403).json({ error: 'Un consentement réel est requis avant le déclenchement.' });
    }
    if (result.error === 'not_authorized') {
      return res.status(403).json({ error: 'Vous n’êtes pas autorisé à demander cette localisation.' });
    }
    res.set('Cache-Control', 'private, no-store');
    res.status(result.created ? 201 : 200).json({ eventId: result.eventId, active: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de déclencher le dispositif réel.');
  }
}

app.post('/api/lost-person/events', requireAuth, async (req, res) => {
  if (!LOST_PERSON_WEB_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Seul le senior peut déclencher son suivi.' });
  }
  await beginLostPersonSearch(req, res, req.authUser.id);
});

app.post('/api/lost-person/requests', requireAuth, async (req, res) => {
  if (!LOST_PERSON_WEB_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  if (!['aidant', 'establishment'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette demande est réservée aux aidants et établissements autorisés.' });
  }
  const { seniorUserId } = req.body || {};
  if (!isValidUuid(seniorUserId)) return res.status(400).json({ error: 'Compte senior invalide.' });
  await beginLostPersonSearch(req, res, seniorUserId.toLowerCase());
});

app.post('/api/lost-person/events/:eventId/positions', requireAuth, async (req, res) => {
  if (!LOST_PERSON_WEB_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Seule la personne concernée peut partager sa position.' });
  }
  if (!isValidUuid(req.params.eventId)) return res.status(400).json({ error: 'Identifiant d’événement invalide.' });
  const { latitude, longitude, accuracyMeters, capturedAt, source } = req.body || {};
  if (!validLostPersonPosition(req.body) || source !== 'device' ||
      Date.parse(capturedAt) < Date.now() - 2 * 60 * 1000) {
    return res.status(400).json({ error: 'Position, précision ou heure invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: consent } = await client.query(
      `SELECT senior_user_id FROM app_lost_person_consent
       WHERE senior_user_id = $1 AND consented = TRUE AND consent_version = $2 FOR SHARE`,
      [req.authUser.id, LOST_PERSON_WEB_CONSENT_VERSION]
    );
    if (!consent[0]) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Le consentement à la localisation n’est plus actif.' });
    }
    const { rows } = await client.query(
      `SELECT id
       FROM app_lost_person_events
       WHERE id = $1 AND senior_user_id = $2 AND status = 'active' AND consent_version = $3
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
       FOR UPDATE`,
      [req.params.eventId, req.authUser.id, LOST_PERSON_WEB_CONSENT_VERSION]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Cette alerte n’est plus active.' });
    }
    const positionId = randomUUID();
    await client.query(
      `INSERT INTO app_lost_person_positions
       (id, event_id, latitude, longitude, accuracy_meters, captured_at, source)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7)`,
      [positionId, req.params.eventId, latitude, longitude, accuracyMeters, capturedAt, source]
    );
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.status(201).json({ positionId, capturedAt });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer la position.');
  } finally {
    client?.release();
  }
});

app.get('/api/lost-person/events/:eventId/position', requireAuth, async (req, res) => {
  if (!LOST_PERSON_WEB_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  if (!['senior', 'aidant', 'establishment'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Ce dispositif est réservé aux seniors, aidants et établissements.' });
  }
  if (!isValidUuid(req.params.eventId)) return res.status(400).json({ error: 'Identifiant d’événement invalide.' });
  try {
    const result = await getLostPersonPosition(pool, req.params.eventId, req.authUser.id, LOST_PERSON_WEB_CONSENT_VERSION);
    if (!result) return res.status(404).json({ error: 'Recherche introuvable ou inaccessible.' });
    res.set('Cache-Control', 'private, no-store');
    res.json(result);
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger la position.');
  }
});

app.post('/api/lost-person/events/:eventId/close', requireAuth, async (req, res) => {
  if (!LOST_PERSON_WEB_FEATURE_ENABLED) return realLostPersonFeatureDisabled(res);
  if (!isValidUuid(req.params.eventId)) return res.status(400).json({ error: 'Identifiant d’événement invalide.' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 32) : '';
  if (!['found', 'cancelled', 'expired', 'administrator'].includes(reason)) {
    return res.status(400).json({ error: 'Motif de clôture invalide.' });
  }
  try {
    const event = await closeLostPersonEvent(pool, req.params.eventId, req.authUser.id, reason);
    if (!event) return res.status(409).json({ error: 'Cette alerte ne peut pas être clôturée par ce compte.' });
    res.set('Cache-Control', 'private, no-store');
    res.json(event);
  } catch (error) {
    sendApiError(res, error, 'Impossible de clôturer la demande.');
  }
});

app.get('/api/wellbeing/check-in', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'La vérification de bien-être est réservée au compte senior.' });
  }
  try {
    const today = dateInTimeZone(new Date(), 'Europe/Paris');
    const { rows } = await pool.query(
      `SELECT id, response, assistant_reply, safety_concern, safety_check_status,
              safety_notified_aidants, emergency_number, created_at, expires_at
       FROM app_wellbeing_checkins
       WHERE user_id = $1 AND checkin_date = $2::date
         AND expires_at > CURRENT_TIMESTAMP`,
      [req.authUser.id, today]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({
      checkin: rows[0] ? {
        id: rows[0].id,
        response: rows[0].response,
        assistantReply: wellbeingFixedReply(
          rows[0].safety_concern,
          req.query.language === 'en' ? 'en' : 'fr'
        ),
        safetyConcern: rows[0].safety_concern,
        safetyCheckStatus: rows[0].safety_check_status,
        safetyNotifiedAidants: rows[0].safety_notified_aidants,
        emergencyNumber: rows[0].emergency_number,
        createdAt: rows[0].created_at,
        expiresAt: rows[0].expires_at
      } : null
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger votre vérification de bien-être.');
  }
});

app.post('/api/wellbeing/check-in', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'La vérification de bien-être est réservée au compte senior.' });
  }
  const response = validateAssistantMessage(req.body?.message);
  if (!response) {
    return res.status(400).json({ error: 'Écrivez une réponse de 1 à 1 200 caractères.' });
  }
  const language = req.body?.language === undefined ? 'fr' : req.body.language;
  if (language !== 'fr' && language !== 'en') {
    return res.status(400).json({ error: 'Choisissez une langue prise en charge.' });
  }

  const recipientUserIds = req.body?.recipientUserIds;
  if (!Array.isArray(recipientUserIds) || recipientUserIds.length > 10 ||
      recipientUserIds.some(id => !isValidUuid(id)) ||
      new Set(recipientUserIds).size !== recipientUserIds.length) {
    return res.status(400).json({ error: 'Vérifiez les aidants sélectionnés.' });
  }
  if (recipientUserIds.length && req.body?.shareConfirmed !== true) {
    return res.status(400).json({ error: 'Confirmez le partage avec les aidants sélectionnés.' });
  }
  if (!recipientUserIds.length && req.body?.shareConfirmed === true) {
    return res.status(400).json({ error: 'Sélectionnez au moins un aidant avant de confirmer le partage.' });
  }

  const checkinDate = dateInTimeZone(new Date(), 'Europe/Paris');
  let client;
  let transactionOpen = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    transactionOpen = true;
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`wellbeing-checkin:${req.authUser.id}:${checkinDate}`]
    );
    const { rows: existing } = await client.query(
      `SELECT id FROM app_wellbeing_checkins
       WHERE user_id = $1 AND checkin_date = $2::date
         AND expires_at > CURRENT_TIMESTAMP`,
      [req.authUser.id, checkinDate]
    );
    if (existing[0]) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(409).json({ error: 'Votre vérification de bien-être du jour est déjà enregistrée.' });
    }

    if (recipientUserIds.length) {
      const { rows: contacts } = await client.query(
        `SELECT contact.contact_user_id
         FROM app_user_contacts contact
         JOIN app_users aidant ON aidant.id = contact.contact_user_id
         WHERE contact.user_id = $1
           AND contact.contact_user_id = ANY($2::uuid[])
           AND aidant.role = 'aidant'
           AND aidant.is_active = TRUE`,
        [req.authUser.id, recipientUserIds]
      );
      if (contacts.length !== recipientUserIds.length) {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return res.status(400).json({ error: 'Un aidant sélectionné n’est plus un contact actif autorisé.' });
      }
    }

    const { rows: settings } = await client.query('SELECT enabled FROM app_ai_settings WHERE id = 1');
    if (settings[0]?.enabled !== true) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(503).json({ error: 'La réponse IA de bien-être est actuellement désactivée par l’équipe.' });
    }
    const assessment = await generateWellbeingAssessment({
      message: response,
      language,
      apiKey: process.env.AI_API_KEY,
      model: process.env.AI_MODEL
    });
    const safetyCheckStatus = assessment.safetyConcern ? 'awaiting_response' : 'not_needed';

    await client.query(
      `DELETE FROM app_notifications
       WHERE entity_type = 'wellbeing_checkin'
         AND entity_id IN (
           SELECT id
           FROM app_wellbeing_checkins
           WHERE user_id = $1 AND checkin_date = $2::date
             AND expires_at <= CURRENT_TIMESTAMP
         )`,
      [req.authUser.id, checkinDate]
    );
    await client.query(
      `DELETE FROM app_wellbeing_checkins
       WHERE user_id = $1 AND checkin_date = $2::date
         AND expires_at <= CURRENT_TIMESTAMP`,
      [req.authUser.id, checkinDate]
    );
    const checkinId = randomUUID();
    const { rows } = await client.query(
      `INSERT INTO app_wellbeing_checkins
         (id, user_id, checkin_date, response, assistant_reply,
          safety_concern, safety_check_status)
       VALUES ($1, $2, $3::date, $4, $5, $6, $7)
       ON CONFLICT (user_id, checkin_date) DO NOTHING
       RETURNING id, response, assistant_reply, safety_concern,
                 safety_check_status, safety_notified_aidants,
                 emergency_number, created_at, expires_at`,
      [
        checkinId,
        req.authUser.id,
        checkinDate,
        response,
        assessment.reply,
        assessment.safetyConcern,
        safetyCheckStatus
      ]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(409).json({ error: 'Votre vérification de bien-être du jour est déjà enregistrée.' });
    }

    if (recipientUserIds.length) {
      const { rows: shares } = await client.query(
        `INSERT INTO app_wellbeing_checkin_shares
           (checkin_id, recipient_user_id, consented_at)
         SELECT $1, contact.contact_user_id, CURRENT_TIMESTAMP
         FROM app_user_contacts contact
         JOIN app_users aidant ON aidant.id = contact.contact_user_id
         WHERE contact.user_id = $2
           AND contact.contact_user_id = ANY($3::uuid[])
           AND aidant.role = 'aidant'
           AND aidant.is_active = TRUE
         RETURNING recipient_user_id`,
        [checkinId, req.authUser.id, recipientUserIds]
      );
      if (shares.length !== recipientUserIds.length) {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return res.status(400).json({ error: 'La liste des aidants a changé. Rechargez-la puis réessayez.' });
      }
      for (const share of shares) {
        await insertAppNotification(
          client,
          share.recipient_user_id,
          'wellbeing_checkin',
          'Nouvelle vérification de bien-être',
          'Un nouveau message est disponible dans l’application.',
          'wellbeing_checkin',
          checkinId
        );
      }
    }

    await client.query('COMMIT');
    transactionOpen = false;
    res.set('Cache-Control', 'private, no-store');
    res.status(201).json({
      checkin: {
        id: rows[0].id,
        response: rows[0].response,
        assistantReply: rows[0].assistant_reply,
        safetyConcern: rows[0].safety_concern,
        safetyCheckStatus: rows[0].safety_check_status,
        safetyNotifiedAidants: rows[0].safety_notified_aidants,
        emergencyNumber: rows[0].emergency_number,
        createdAt: rows[0].created_at,
        expiresAt: rows[0].expires_at
      },
      sharedWithCount: recipientUserIds.length
    });
  } catch (error) {
    if (client && transactionOpen) {
      await client.query('ROLLBACK');
      transactionOpen = false;
    }
    if (error.status) return res.status(error.status).json({ error: error.message });
    sendApiError(res, error, 'Impossible d’enregistrer votre vérification de bien-être.');
  } finally {
    client?.release();
  }
});

app.post('/api/wellbeing/check-in/:checkinId/safety-response', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Cette vérification est réservée au compte senior.' });
  }
  if (!isValidUuid(req.params.checkinId) ||
      !['safe', 'needs_help', 'no_response'].includes(req.body?.response)) {
    return res.status(400).json({ error: 'La réponse de sécurité est invalide.' });
  }

  const { response } = req.body;
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, safety_check_status, safety_notified_aidants,
              created_at <= CURRENT_TIMESTAMP - INTERVAL '60 seconds' AS no_response_due
       FROM app_wellbeing_checkins
       WHERE id = $1 AND user_id = $2 AND safety_concern = TRUE
         AND expires_at > CURRENT_TIMESTAMP
       FOR UPDATE`,
      [req.params.checkinId, req.authUser.id]
    );
    const checkin = rows[0];
    if (!checkin) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Vérification de sécurité introuvable.' });
    }
    if (checkin.safety_check_status !== 'awaiting_response') {
      await client.query('ROLLBACK');
      if (checkin.safety_check_status === response) {
        res.set('Cache-Control', 'private, no-store');
        return res.json({
          safetyCheckStatus: checkin.safety_check_status,
          notifiedAidants: checkin.safety_notified_aidants
        });
      }
      return res.status(409).json({ error: 'Cette vérification de sécurité a déjà été traitée.' });
    }
    if (response === 'no_response' && !checkin.no_response_due) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Le délai de 60 secondes n’est pas encore écoulé.' });
    }

    let notifiedAidants = 0;
    if (response === 'no_response') {
      notifiedAidants = await notifyEmergencyAidants(client, req.authUser, {
        type: 'wellbeing_safety_check',
        title: 'Vérification de sécurité sans réponse',
        message: 'Le senior n’a pas répondu à la question de sécurité après sa vérification de bien-être. Veuillez essayer de le joindre. L’application n’a pas appelé les secours et ne peut pas vérifier son état.',
        checkinId: checkin.id
      });
    }
    await client.query(
      `UPDATE app_wellbeing_checkins
       SET safety_check_status = $2,
           safety_notified_aidants = $3
       WHERE id = $1`,
      [checkin.id, response, notifiedAidants]
    );
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.json({ safetyCheckStatus: response, notifiedAidants });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer la réponse de sécurité.');
  } finally {
    client?.release();
  }
});

app.post('/api/wellbeing/check-in/:checkinId/emergency-alert', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Cette alerte est réservée au compte senior.' });
  }
  if (!isValidUuid(req.params.checkinId) || !['18', '112'].includes(req.body?.number)) {
    return res.status(400).json({ error: 'Choisissez le 18 ou le 112.' });
  }
  const { number, confirmationMethod, confirmed, voiceConfirmationPhrase } = req.body;
  if (confirmationMethod === 'click' && confirmed !== true) {
    return res.status(400).json({ error: 'Confirmez une deuxième fois avant de continuer.' });
  }
  if (confirmationMethod === 'voice' &&
      voiceConfirmationPhrase !== 'Je confirme l’appel d’urgence') {
    return res.status(400).json({ error: 'La confirmation vocale n’a pas été reconnue.' });
  }
  if (!['click', 'voice'].includes(confirmationMethod)) {
    return res.status(400).json({ error: 'Confirmez l’action par un bouton ou par la phrase demandée.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, safety_check_status, emergency_number, safety_notified_aidants
       FROM app_wellbeing_checkins
       WHERE id = $1 AND user_id = $2 AND safety_concern = TRUE
         AND expires_at > CURRENT_TIMESTAMP
       FOR UPDATE`,
      [req.params.checkinId, req.authUser.id]
    );
    const checkin = rows[0];
    if (!checkin) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Confirmez d’abord que vous avez besoin d’aide.' });
    }
    if (checkin.safety_check_status === 'emergency_confirmed' && checkin.emergency_number === number) {
      await client.query('ROLLBACK');
      res.set('Cache-Control', 'private, no-store');
      return res.json({ notificationsQueued: checkin.safety_notified_aidants });
    }
    if (checkin.safety_check_status !== 'needs_help') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Confirmez d’abord que vous avez besoin d’aide.' });
    }

    const time = new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' });
    const seniorName = (req.authUser.name || req.authUser.seniorName || 'Le senior')
      .trim().split(/\s+/)[0];
    const notifiedAidants = await notifyEmergencyAidants(client, req.authUser, {
      type: 'emergency_alert',
      title: `Alerte d’urgence : appel au ${number} demandé`,
      message: `${seniorName} a confirmé une demande d’appel au ${number} à ${time} (heure de Paris). L’application ne peut pas vérifier que l’appel a été passé ou abouti.`,
      checkinId: checkin.id
    });
    await client.query(
      `UPDATE app_wellbeing_checkins
       SET safety_check_status = 'emergency_confirmed',
           emergency_number = $2,
           safety_notified_aidants = $3
       WHERE id = $1`,
      [checkin.id, number, notifiedAidants]
    );
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.status(201).json({ notificationsQueued: notifiedAidants });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de préparer les notifications aux aidants.');
  } finally {
    client?.release();
  }
});

app.get('/api/wellbeing/shared-check-ins', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (req.authUser.role !== 'aidant') {
    return res.status(403).json({ error: 'Ces vérifications de bien-être partagées sont réservées au compte aidant.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT checkin.id, checkin.response, checkin.created_at,
              owner.name AS senior_name
       FROM app_wellbeing_checkins checkin
       LEFT JOIN app_wellbeing_checkin_shares share
         ON share.checkin_id = checkin.id AND share.recipient_user_id = $1
       JOIN app_users owner ON owner.id = checkin.user_id
       WHERE owner.senior_id = $2
         AND checkin.expires_at > CURRENT_TIMESTAMP
         AND owner.is_active = TRUE
         AND (
           (share.checkin_id IS NOT NULL AND EXISTS (
             SELECT 1
             FROM app_user_contacts contact
             WHERE contact.user_id = owner.id
               AND contact.contact_user_id = $1
           ))
           OR EXISTS (
             SELECT 1
             FROM app_aidant_senior_links link
             JOIN app_users guardian ON guardian.id = link.aidant_user_id
             WHERE link.aidant_user_id = $1
               AND link.senior_profile_id = owner.senior_id
               AND link.suspended_at IS NULL
               AND guardian.is_legal_guardian = TRUE
               AND guardian.guardian_verification_status = 'approved'
           )
         )
       ORDER BY checkin.created_at DESC
       LIMIT 30`,
      [req.authUser.id, req.authUser.seniorId]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({
      checkins: rows.map(row => ({
        id: row.id,
        seniorName: row.senior_name,
        response: row.response,
        createdAt: row.created_at
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les vérifications de bien-être partagées.');
  }
});

function limitAssistantMessages(userId) {
  const now = Date.now();
  const recent = (assistantMessageTimes.get(userId) || []).filter(time => now - time < 60_000);
  if (recent.length >= 8) {
    assistantMessageTimes.set(userId, recent);
    return false;
  }
  recent.push(now);
  assistantMessageTimes.set(userId, recent);
  return true;
}

app.post('/api/messages/rewrite', requireAuth, async (req, res) => {
  if (!['senior', 'pro'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette aide est réservée aux seniors et aux intervenants.' });
  }
  const { message, confirmed } = req.body || {};
  if (confirmed !== true) {
    return res.status(400).json({ error: 'Confirmez l’envoi de votre brouillon à OpenAI.' });
  }
  if (typeof message !== 'string' || !message.trim() || message.length > 2000) {
    return res.status(400).json({ error: 'Écrivez un message de 1 à 2 000 caractères.' });
  }
  if (!limitAssistantMessages(req.authUser.id)) {
    return res.status(429).json({ error: 'Vous avez fait plusieurs demandes. Réessayez dans une minute.' });
  }
  try {
    const { rows } = await pool.query('SELECT enabled FROM app_ai_settings WHERE id = 1');
    if (rows[0]?.enabled !== true) {
      return res.status(503).json({ error: 'L’assistant IA est actuellement désactivé par l’équipe.' });
    }
    const suggestion = await suggestMessageRewrite({
      message: message.trim(), apiKey: process.env.AI_API_KEY,
      model: process.env.AI_MODEL
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ suggestion });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    sendApiError(res, error, 'Impossible de préparer une proposition.');
  }
});

app.post('/api/shared-tasks/suggestion', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette aide est réservée aux seniors et aux aidants.' });
  }
  const { text, confirmed } = req.body || {};
  if (confirmed !== true) {
    return res.status(400).json({ error: 'Confirmez l’envoi de votre brouillon à OpenAI.' });
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 1200) {
    return res.status(400).json({ error: 'Écrivez une note de 1 à 1 200 caractères.' });
  }
  if (!limitAssistantMessages(req.authUser.id)) {
    return res.status(429).json({ error: 'Vous avez fait plusieurs demandes. Réessayez dans une minute.' });
  }
  try {
    const { rows } = await pool.query('SELECT enabled FROM app_ai_settings WHERE id = 1');
    if (rows[0]?.enabled !== true) {
      return res.status(503).json({ error: 'L’assistant IA est actuellement désactivé par l’équipe.' });
    }
    const suggestion = await suggestTask({
      text: text.trim(), today: dateInTimeZone(new Date(), 'Europe/Paris'),
      apiKey: process.env.AI_API_KEY,
      model: process.env.AI_MODEL
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ suggestion });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    sendApiError(res, error, 'Impossible de préparer une proposition.');
  }
});

app.get('/api/assistant/profile', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro', 'staff'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Le profil personnel de Lia n’est pas disponible pour ce type de compte.' });
  }
  if (!hasActivePremium(req.authUser)) {
    return res.status(402).json({ error: 'Lia personnelle est disponible uniquement avec la version payante active.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT enabled, consented_at, language, custom_instructions
       FROM app_ai_profiles WHERE user_id = $1`,
      [req.authUser.id]
    );
    const profile = rows[0];
    res.set('Cache-Control', 'private, no-store');
    res.json({
      enabled: profile?.enabled === true && Boolean(profile.consented_at),
      generativeChatAvailable: req.authUser.role !== 'senior' || SENIOR_GENERATIVE_CHAT_ENABLED,
      consented: Boolean(profile?.consented_at),
      language: profile?.language || 'fr',
      customInstructions: profile?.custom_instructions || ''
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger le profil personnel de Lia.');
  }
});

app.patch('/api/assistant/profile', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro', 'staff'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Le profil personnel de Lia n’est pas disponible pour ce type de compte.' });
  }
  if (!hasActivePremium(req.authUser)) {
    return res.status(402).json({ error: 'Lia personnelle est disponible uniquement avec la version payante active.' });
  }
  const enabled = req.body?.enabled;
  const consent = req.body?.consent;
  const language = req.body?.language;
  const customInstructions = req.body?.customInstructions;
  if (typeof enabled !== 'boolean' || typeof consent !== 'boolean' ||
      (language !== 'fr' && language !== 'en') ||
      (customInstructions !== undefined && (typeof customInstructions !== 'string' || customInstructions.length > 2000))) {
    return res.status(400).json({ error: 'Vérifiez le consentement, la langue et les préférences personnelles.' });
  }
  if (enabled && !consent) {
    return res.status(400).json({ error: 'Confirmez explicitement le profil personnel avant de l’activer.' });
  }
  try {
    const consentedAt = consent ? new Date().toISOString() : null;
    const effectiveInstructions = consent ? (customInstructions ?? '') : '';
    const { rows } = await pool.query(
      `INSERT INTO app_ai_profiles (user_id, enabled, consented_at, language, custom_instructions)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         consented_at = EXCLUDED.consented_at,
         language = EXCLUDED.language,
         custom_instructions = EXCLUDED.custom_instructions,
         updated_at = CURRENT_TIMESTAMP
       RETURNING enabled, consented_at, language, custom_instructions`,
      [req.authUser.id, enabled && consent, consentedAt, language, effectiveInstructions]
    );
    const profile = rows[0];
    res.set('Cache-Control', 'private, no-store');
    res.json({
      enabled: profile.enabled && Boolean(profile.consented_at),
      generativeChatAvailable: req.authUser.role !== 'senior' || SENIOR_GENERATIVE_CHAT_ENABLED,
      consented: Boolean(profile.consented_at),
      language: profile.language,
      customInstructions: profile.custom_instructions
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer le profil personnel de Lia.');
  }
});

app.get('/api/assistant/conversation', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro', 'staff'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette conversation est réservée aux comptes senior, aidant, professionnel ou soignant.' });
  }
  if (!hasActivePremium(req.authUser)) {
    return res.status(402).json({ error: 'Lia personnelle est disponible uniquement avec la version payante active.' });
  }
  try {
    await pool.query(`DELETE FROM app_ai_conversations WHERE expires_at <= CURRENT_TIMESTAMP`);
    const { rows } = await pool.query(
        `SELECT conversation.id, conversation.status, conversation.expires_at,
                message.role, message.content, message.sources, message.created_at
         FROM app_ai_conversations conversation
         LEFT JOIN LATERAL (
           SELECT role, content, sources, created_at
           FROM app_ai_messages
           WHERE conversation_id = conversation.id
           ORDER BY created_at DESC
           LIMIT 100
         ) message ON TRUE
         WHERE conversation.user_id = $1 AND conversation.expires_at > CURRENT_TIMESTAMP
         ORDER BY message.created_at ASC`,
        [req.authUser.id]
      );
    const conversation = rows[0];
    const { rows: profileRows } = await pool.query(
      `SELECT enabled, consented_at, language, custom_instructions
       FROM app_ai_profiles WHERE user_id = $1`,
      [req.authUser.id]
    );
    const profile = profileRows[0];
    res.json({
      assistantEnabled: (req.authUser.role !== 'senior' || SENIOR_GENERATIVE_CHAT_ENABLED) &&
        profile?.enabled === true && Boolean(profile.consented_at),
      generativeChatAvailable: req.authUser.role !== 'senior' || SENIOR_GENERATIVE_CHAT_ENABLED,
      personalConsent: Boolean(profile?.consented_at),
      language: profile?.language || 'fr',
      customInstructions: profile?.custom_instructions || '',
      assistantConfigured: isAiProviderConfigured(),
      status: conversation?.status || null,
      expiresAt: conversation?.expires_at || null,
      messages: rows.filter(row => row.role).map(row => ({
        role: row.role === 'admin' ? 'team' : row.role,
        content: row.content,
        sources: Array.isArray(row.sources) ? row.sources : [],
        createdAt: row.created_at
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger la conversation.');
  }
});

const videoInvitationStatusSql = `
  SELECT call.status FROM app_video_calls call
  WHERE call.id = notification.entity_id AND call.callee_user_id = notification.user_id
    AND call.created_at > CURRENT_TIMESTAMP - INTERVAL '5 minutes'
    AND EXISTS (
      SELECT 1 FROM app_user_contacts c JOIN app_users caller ON caller.id = c.user_id
      WHERE c.user_id = call.caller_user_id AND c.contact_user_id = call.callee_user_id
        AND caller.is_active = TRUE
        AND caller.role IN ('senior', 'aidant', 'pro')
        AND (caller.role <> 'pro' OR caller.verification_status = 'approved')
        AND (caller.role <> 'aidant' OR NOT caller.is_legal_guardian OR caller.guardian_verification_status = 'approved')
    )`;

async function buildAssistantTodayContext(user, language = 'fr') {
  const viewerTimeZone = user.agendaTimeZone || 'Europe/Paris';
  const today = dateInTimeZone(new Date(), viewerTimeZone);
  const tomorrow = new Date(`${today}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const appointments = [];
  const tasks = [];

  if (user.role === 'senior') {
    const agenda = await loadPersonalAgenda(user, today, tomorrow.toISOString().slice(0, 10), [], false, viewerTimeZone);
    appointments.push(...agenda.filter(item => dateInTimeZone(new Date(item.scheduledAt), viewerTimeZone) === today)
      .map(item => ({ title: item.title, scheduledAt: item.scheduledAt, person: item.person || null })));
  } else if (user.role === 'aidant' && user.seniorId) {
    const seniorResult = await pool.query(
      `SELECT senior.id, senior.senior_id, senior.name
       FROM app_users senior
       JOIN app_aidant_senior_links link ON link.senior_profile_id = senior.senior_id
       WHERE senior.senior_id = $1 AND senior.role = 'senior' AND senior.is_active = TRUE
         AND link.aidant_user_id = $2 AND link.suspended_at IS NULL
       LIMIT 1`,
      [user.seniorId, user.id]
    );
    const senior = seniorResult.rows[0];
    if (!senior) {
      const error = new Error('Ce profil senior n’est plus associé à votre compte.');
      error.status = 403;
      throw error;
    }
    const agenda = await loadPersonalAgenda(
      user, today, tomorrow.toISOString().slice(0, 10), [], false, viewerTimeZone, [senior.id]
    );
    appointments.push(...agenda.filter(item =>
      item.kind === 'shared' && dateInTimeZone(new Date(item.scheduledAt), viewerTimeZone) === today)
      .map(item => ({ title: item.title, scheduledAt: item.scheduledAt, person: senior.name })));
    const taskResult = await pool.query(
      `SELECT title, due_date FROM app_shared_tasks
       WHERE senior_id = $1 AND completed = FALSE
         AND (due_date IS NULL OR due_date <= $2::date)
       ORDER BY due_date ASC NULLS LAST, created_at DESC LIMIT 20`,
      [senior.senior_id, today]
    );
    tasks.push(...taskResult.rows.map(row => ({ title: row.title, person: senior.name, dueDate: row.due_date })));
  } else if (user.role === 'pro') {
    const visitResult = await pool.query(
      `SELECT visit.id, visit.scheduled_at, visit.status, recipient.name AS recipient_name
       FROM planning_visits visit
       JOIN planning_recipients recipient ON recipient.id = visit.recipient_id
       WHERE visit.assigned_user_id = $1
         AND visit.acceptance_status = 'accepted'
         AND visit.scheduled_at >= ($2::date::timestamp AT TIME ZONE $3::text)
         AND visit.scheduled_at < (($2::date + 1)::timestamp AT TIME ZONE $3::text)
       ORDER BY visit.scheduled_at`,
      [user.id, today, viewerTimeZone]
    );
    appointments.push(...visitResult.rows.map(row => ({
      title: `Intervention chez ${row.recipient_name}`,
      scheduledAt: row.scheduled_at,
      status: row.status
    })));
  } else if (user.role === 'staff') {
    const residentResult = await pool.query(
      `SELECT resident.id, resident.name, resident.senior_id
       FROM establishment_resident_accounts staff_link
       JOIN app_users staff ON staff.id = staff_link.resident_user_id AND staff.role = 'staff' AND staff.is_active
       JOIN app_users owner ON owner.id = staff_link.establishment_user_id AND owner.role = 'establishment'
         AND owner.is_active AND owner.establishment_subscription_active
       JOIN establishment_resident_accounts resident_link ON resident_link.establishment_user_id = owner.id
       JOIN app_users resident ON resident.id = resident_link.resident_user_id AND resident.role = 'senior' AND resident.is_active
       JOIN establishment_care_consent consent ON consent.resident_user_id = resident.id
         AND consent.establishment_user_id = owner.id AND consent.consented_at IS NOT NULL AND consent.revoked_at IS NULL
       WHERE staff.id = $1 ORDER BY resident.name, resident.id`,
      [user.id]
    );
    for (const resident of residentResult.rows) {
      if (!resident.senior_id) continue;
      const taskResult = await pool.query(
        `SELECT title, to_char(due_date, 'YYYY-MM-DD') AS due_date
         FROM app_shared_tasks
         WHERE senior_id = $1 AND completed = FALSE
           AND (due_date IS NULL OR due_date <= $2::date)
         ORDER BY due_date ASC NULLS LAST, created_at DESC LIMIT 20`,
        [resident.senior_id, today]
      );
      tasks.push(...taskResult.rows.map(row => ({ title: row.title, dueDate: row.due_date, person: resident.name })));
    }
  }

  const notifications = await pool.query(
    `SELECT count(*)::integer AS count FROM app_notifications notification
     WHERE notification.user_id = $1 AND notification.read_at IS NULL
       AND (notification.notification_type <> 'video_call_invite' OR (${videoInvitationStatusSql}) = 'ringing')`,
    [user.id]
  );
  const inbox = await pool.query(
    `SELECT count(*)::integer AS count ${accessibleIncomingMessages} AND message.read_at IS NULL`,
    [user.id]
  );
  const english = language === 'en';
  const lines = [
    english ? `Authorized context for today, ${today}.` : `Contexte autorisé pour Aujourd’hui, ${today}.`,
    english
      ? `${notifications.rows[0].count} unread notification(s).`
      : `${notifications.rows[0].count} notification(s) non lue(s).`,
    english
      ? `${inbox.rows[0].count} unread message(s).`
      : `${inbox.rows[0].count} message(s) non lu(s).`
  ];
  if (user.role === 'aidant' && !user.seniorId) {
    lines.push(english ? 'No supported person selected; their appointments and tasks were not checked.' :
      'Aucune personne accompagnée sélectionnée : ses rendez-vous et tâches n’ont pas été consultés.');
  } else if (appointments.length) {
    lines.push(english ? 'Appointments or interventions today:' : 'Rendez-vous ou interventions aujourd’hui :');
    appointments.forEach(item => {
      const time = item.scheduledAt
        ? new Intl.DateTimeFormat(english ? 'en-US' : 'fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: viewerTimeZone }).format(new Date(item.scheduledAt))
        : '';
      lines.push(`- ${time ? `${time} — ` : ''}${item.title}${item.person ? ` — ${item.person}` : ''}`);
    });
  } else lines.push(english ? 'No appointment or intervention found for today.' : 'Aucun rendez-vous ou intervention trouvé pour aujourd’hui.');
  if (tasks.length) {
    lines.push(english ? 'Tasks to complete:' : 'Tâches à réaliser :');
    tasks.forEach(item => lines.push(`- ${item.person ? `${item.person} — ` : ''}${item.title}`));
  }
  return lines.join('\n');
}

app.post('/api/assistant/message', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro', 'staff'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette conversation n’est pas disponible pour ce type de compte.' });
  }
  if (!hasActivePremium(req.authUser)) {
    return res.status(402).json({ error: 'Lia personnelle est disponible uniquement avec la version payante active.' });
  }
  const content = validateAssistantMessage(req.body?.message);
  if (!content) return res.status(400).json({ error: 'Écrivez une question de 1 à 1 200 caractères.' });
  if (req.body?.includeTodayContext !== undefined && typeof req.body.includeTodayContext !== 'boolean') {
    return res.status(400).json({ error: 'Choix de partage du résumé invalide.' });
  }
  if (req.body?.includePreviousContext !== undefined && typeof req.body.includePreviousContext !== 'boolean') {
    return res.status(400).json({ error: 'Choix d’inclusion de l’échange invalide.' });
  }
  if (req.body?.suggestNextStep !== undefined && typeof req.body.suggestNextStep !== 'boolean') {
    return res.status(400).json({ error: 'Choix de suggestion de Lia invalide.' });
  }
  if (req.body?.webSearch !== undefined && typeof req.body.webSearch !== 'boolean') {
    return res.status(400).json({ error: 'Choix de recherche Internet invalide.' });
  }
  const webSearch = req.body?.webSearch === true;
  if (webSearch && (req.body?.includeTodayContext === true || req.body?.includePreviousContext === true)) {
    return res.status(400).json({
      error: 'Pour rechercher sur Internet, décochez le résumé du jour et les messages précédents. La recherche utilise uniquement votre demande actuelle.'
    });
  }
  if (!limitAssistantMessages(req.authUser.id)) {
    return res.status(429).json({ error: 'Vous avez fait plusieurs demandes. Réessayez dans une minute.' });
  }
  try {
    const { rows: settings } = await pool.query('SELECT enabled FROM app_ai_settings WHERE id = 1');
    if (settings[0]?.enabled !== true) {
      return res.status(503).json({ error: 'Lia est actuellement désactivée par l’équipe.' });
    }
    const { rows: profiles } = await pool.query(
      `SELECT enabled, consented_at, language, custom_instructions
       FROM app_ai_profiles WHERE user_id = $1`,
      [req.authUser.id]
    );
    const profile = profiles[0];
    if (!profile?.enabled || !profile.consented_at) {
      return res.status(403).json({ error: 'Activez d’abord votre profil personnel Lia et confirmez votre consentement.' });
    }
    if (req.authUser.role === 'senior' && !SENIOR_GENERATIVE_CHAT_ENABLED) {
      return res.status(503).json({ error: 'Le chat génératif de Lia est temporairement désactivé pour les comptes senior.' });
    }
    if (!isAiProviderConfigured()) {
      return res.status(503).json({ error: 'Lia n’est pas encore configuré par l’équipe.' });
    }
    let prompt = content;
    if (req.body?.includeTodayContext === true) {
      const context = await buildAssistantTodayContext(req.authUser, profile.language);
      prompt = `${context}\n\nDemande de l’utilisateur : ${content}`;
    }
    const messages = [];
    if (req.body?.includePreviousContext === true) {
      const { rows: previousMessages } = await pool.query(
        `SELECT message.role, message.content
         FROM app_ai_conversations conversation
         JOIN app_ai_messages message ON message.conversation_id = conversation.id
         WHERE conversation.user_id = $1
           AND conversation.status = 'open'
           AND conversation.expires_at > CURRENT_TIMESTAMP
           AND message.role IN ('user', 'assistant')
         ORDER BY message.created_at DESC, message.id DESC
         LIMIT 2`,
        [req.authUser.id]
      );
      if (!previousMessages.length) {
        return res.status(409).json({
          error: 'Aucun échange récent de Lia n’est disponible. Décochez l’option ou envoyez votre question sans contexte précédent.'
        });
      }
      messages.push(...previousMessages.reverse());
    }
    messages.push({ role: 'user', content: prompt });
    const generated = await generatePersonalReply({
      role: req.authUser.role,
      name: req.authUser.name,
      messages,
      language: profile.language,
      customInstructions: profile.custom_instructions,
      suggestNextStep: req.body?.suggestNextStep !== false,
      webSearch,
      apiKey: process.env.AI_API_KEY,
      model: process.env.AI_MODEL
    });
    const { reply, sources } = generated;
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await client.query(`DELETE FROM app_ai_conversations WHERE expires_at <= CURRENT_TIMESTAMP`);
      const { rows: conversations } = await client.query(
        `INSERT INTO app_ai_conversations (id, user_id, status, expires_at)
         VALUES ($1, $2, 'open', CURRENT_TIMESTAMP + INTERVAL '30 days')
         ON CONFLICT (user_id) DO UPDATE SET
           status = CASE WHEN app_ai_conversations.status = 'human_requested'
             THEN app_ai_conversations.status ELSE 'open' END,
           expires_at = GREATEST(app_ai_conversations.expires_at, CURRENT_TIMESTAMP + INTERVAL '30 days'),
           updated_at = CURRENT_TIMESTAMP
         RETURNING id`,
        [randomUUID(), req.authUser.id]
      );
      const conversationId = conversations[0].id;
      await client.query(
        `INSERT INTO app_ai_messages (conversation_id, role, content, sources)
         VALUES ($1, 'user', $2, '[]'::jsonb), ($1, 'assistant', $3, $4::jsonb)`,
        [conversationId, content, reply, JSON.stringify(sources)]
      );
      await client.query('COMMIT');
    } catch (error) {
      if (client) await client.query('ROLLBACK');
      throw error;
    } finally {
      client?.release();
    }
    res.set('Cache-Control', 'private, no-store');
    res.json({ reply, sources });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    sendApiError(res, error, 'Lia n’a pas pu préparer de réponse.');
  }
});

app.post('/api/assistant/handoff', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro', 'staff'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette demande est réservée aux comptes senior, aidant, professionnel ou soignant.' });
  }
  if (!hasActivePremium(req.authUser)) {
    return res.status(402).json({ error: 'Lia personnelle est disponible uniquement avec la version payante active.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query(`DELETE FROM app_ai_conversations WHERE expires_at <= CURRENT_TIMESTAMP`);
    const { rows } = await client.query(
      `INSERT INTO app_ai_conversations
         (id, user_id, status, human_requested_at, expires_at)
       VALUES ($1, $2, 'human_requested', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '30 days')
       ON CONFLICT (user_id) DO UPDATE
       SET status = 'human_requested',
           human_requested_at = CURRENT_TIMESTAMP,
           expires_at = CURRENT_TIMESTAMP + INTERVAL '30 days',
           updated_at = CURRENT_TIMESTAMP
       WHERE app_ai_conversations.status <> 'human_requested'
       RETURNING id`,
      [randomUUID(), req.authUser.id]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Votre demande a déjà été transmise à l’équipe.' });
    }
    await client.query(
      `INSERT INTO app_ai_messages (conversation_id, role, content)
       VALUES ($1, 'user', 'Je souhaite parler à une personne de l’équipe.')`,
      [rows[0].id]
    );
    await client.query('COMMIT');
    res.json({ status: 'human_requested' });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de transmettre votre demande à l’équipe.');
  } finally {
    client?.release();
  }
});

app.get('/api/admin/site-monitor', requireAuth, requireAdmin, (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(siteMonitor.snapshot());
});

app.get('/api/admin/resource-capacity', requireAuth, requireAdmin, async (req, res) => {
  try {
    const [{ rows }, containerMemory] = await Promise.all([
      pool.query(`
        WITH relation_sizes AS (
          SELECT relname, pg_total_relation_size(relid) AS bytes
          FROM pg_statio_user_tables
          WHERE schemaname = current_schema()
        ), lia_storage AS (
          SELECT
            COALESCE(SUM(bytes) FILTER (WHERE relname IN (
              'app_ai_conversations', 'app_ai_messages', 'app_ai_profiles', 'app_ai_settings'
            )), 0) AS conversations_bytes,
            COALESCE(SUM(bytes) FILTER (WHERE relname = 'app_louis_daily_entries'), 0) AS voice_journal_bytes,
            COALESCE(SUM(bytes) FILTER (WHERE relname IN (
              'app_wellbeing_checkins', 'app_safety_messages'
            )), 0) AS wellbeing_bytes,
            COALESCE(SUM(bytes) FILTER (WHERE relname IN (
              'app_users', 'senior_profiles', 'app_user_contacts', 'app_family_photos',
              'app_professional_verification_documents', 'app_legal_guardian_verification_documents',
              'establishment_registration_documents'
            )), 0) AS profiles_documents_bytes,
            COALESCE(SUM(bytes) FILTER (WHERE relname NOT IN (
              'app_ai_conversations', 'app_ai_messages', 'app_ai_profiles', 'app_ai_settings',
              'app_louis_daily_entries', 'app_wellbeing_checkins', 'app_safety_messages',
              'app_users', 'senior_profiles', 'app_user_contacts', 'app_family_photos',
              'app_professional_verification_documents', 'app_legal_guardian_verification_documents',
              'establishment_registration_documents'
            )), 0) AS other_tables_bytes,
            COALESCE(SUM(bytes), 0) AS used_bytes
          FROM relation_sizes
        )
        SELECT pg_database_size(current_database())::text AS database_used_bytes,
          conversations_bytes::text AS conversations_bytes,
          voice_journal_bytes::text AS voice_journal_bytes,
          wellbeing_bytes::text AS wellbeing_bytes,
          profiles_documents_bytes::text AS profiles_documents_bytes,
          other_tables_bytes::text AS other_tables_bytes,
          used_bytes::text AS application_tables_bytes
        FROM lia_storage`),
      readContainerMemory()
    ]);
    const processMemory = process.memoryUsage();
    res.set('Cache-Control', 'private, no-store');
    res.json({
      sampledAt: new Date().toISOString(),
      processMemory: {
        rssBytes: String(processMemory.rss),
        heapUsedBytes: String(processMemory.heapUsed),
        heapTotalBytes: String(processMemory.heapTotal)
      },
      containerMemory,
      database: databaseCapacity(rows[0]?.database_used_bytes),
      liaStorage: {
        usedBytes: rows[0]?.application_tables_bytes || '0',
        conversationsBytes: rows[0]?.conversations_bytes || '0',
        voiceJournalBytes: rows[0]?.voice_journal_bytes || '0',
        wellbeingBytes: rows[0]?.wellbeing_bytes || '0',
        profilesDocumentsBytes: rows[0]?.profiles_documents_bytes || '0',
        otherTablesBytes: rows[0]?.other_tables_bytes || '0'
      }
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de mesurer les ressources du serveur.');
  }
});

app.post('/api/admin/site-monitor/review', requireAuth, requireAdmin, async (req, res) => {
  if (req.body?.confirmed !== true) {
    return res.status(400).json({ error: 'Confirmez l’envoi des compteurs anonymes à OpenAI.' });
  }
  const language = req.body?.language === undefined ? 'fr' : req.body.language;
  if (language !== 'fr' && language !== 'en') {
    return res.status(400).json({ error: 'Choisissez une langue prise en charge.' });
  }
  if (!limitAssistantMessages(req.authUser.id)) {
    return res.status(429).json({ error: 'Vous avez fait plusieurs demandes. Réessayez dans une minute.' });
  }
  try {
    const metrics = siteMonitor.snapshot();
    const review = await reviewSiteMetrics({
      metrics, language, apiKey: process.env.AI_API_KEY,
      model: process.env.AI_MODEL
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ metrics, review });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    sendApiError(res, error, 'Impossible d’analyser les compteurs.');
  }
});

app.get('/api/admin/assistant/settings', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT enabled, custom_instructions FROM app_ai_settings WHERE id = 1`);
    res.json({
      enabled: rows[0]?.enabled === true,
      customInstructions: rows[0]?.custom_instructions || '',
      configured: isAiProviderConfigured()
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger le réglage de l’assistant.');
  }
});

app.patch('/api/admin/assistant/settings', requireAuth, requireAdmin, async (req, res) => {
  const hasEnabled = Object.prototype.hasOwnProperty.call(req.body || {}, 'enabled');
  const hasInstructions = Object.prototype.hasOwnProperty.call(req.body || {}, 'customInstructions');
  const customInstructions = req.body?.customInstructions;
  if ((!hasEnabled && !hasInstructions) ||
      (hasEnabled && typeof req.body.enabled !== 'boolean') ||
      (hasInstructions && (typeof customInstructions !== 'string' || customInstructions.length > 2000))) {
    return res.status(400).json({ error: 'Indiquez un réglage valide pour l’assistant (consignes limitées à 2 000 caractères).' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_ai_settings
       SET enabled = COALESCE($1, enabled),
           custom_instructions = COALESCE($2, custom_instructions),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = 1
       RETURNING enabled, custom_instructions`,
      [hasEnabled ? req.body.enabled : null, hasInstructions ? customInstructions.trim() : null]
    );
    res.json({
      enabled: rows[0].enabled,
      customInstructions: rows[0].custom_instructions
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier le réglage de l’assistant.');
  }
});

app.post('/api/admin/assistant/chat', requireAuth, requireAdmin, async (req, res) => {
  const messages = req.body?.messages;
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 10 ||
      messages.some(message =>
        !message || !['user', 'assistant'].includes(message.role) ||
        typeof message.content !== 'string' || !message.content.trim() || message.content.length > 1200
      ) || messages[messages.length - 1]?.role !== 'user') {
    return res.status(400).json({ error: 'Envoyez une conversation valide de 1 à 10 messages.' });
  }
  if (!limitAssistantMessages(req.authUser.id)) {
    return res.status(429).json({ error: 'Vous avez fait plusieurs demandes. Réessayez dans une minute.' });
  }
  try {
    const reply = await generateAdminReply({
      messages,
      name: req.authUser.name,
      language: req.body?.language === 'en' ? 'en' : 'fr',
      apiKey: process.env.AI_API_KEY,
      model: process.env.AI_MODEL
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ reply });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    sendApiError(res, error, 'Impossible de répondre à votre question.');
  }
});

app.get('/api/admin/assistant/handoffs', requireAuth, requireAdmin, async (req, res) => {
  try {
    await pool.query(`DELETE FROM app_ai_conversations WHERE expires_at <= CURRENT_TIMESTAMP`);
    const { rows } = await pool.query(
      `SELECT conversation.id, account.name, conversation.updated_at,
              message.role, message.content, message.sources, message.created_at
       FROM app_ai_conversations conversation
       JOIN app_users account ON account.id = conversation.user_id AND account.role = 'senior'
       LEFT JOIN LATERAL (
         SELECT role, content, sources, created_at
         FROM app_ai_messages
         WHERE conversation_id = conversation.id
         ORDER BY created_at DESC
         LIMIT 40
       ) message ON TRUE
       WHERE conversation.status = 'human_requested'
         AND conversation.expires_at > CURRENT_TIMESTAMP
       ORDER BY conversation.updated_at ASC, message.created_at ASC`
    );
    const handoffs = new Map();
    for (const row of rows) {
      if (!handoffs.has(row.id)) {
        handoffs.set(row.id, {
          id: row.id,
          seniorName: row.name,
          updatedAt: row.updated_at,
          messages: []
        });
      }
      if (row.role) {
        handoffs.get(row.id).messages.push({
          role: row.role,
          content: row.content,
          sources: Array.isArray(row.sources) ? row.sources : [],
          createdAt: row.created_at
        });
      }
    }
    res.json({ handoffs: [...handoffs.values()] });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les demandes de contact.');
  }
});

app.post('/api/admin/assistant/handoffs/:conversationId/reply', requireAuth, requireAdmin, async (req, res) => {
  const content = validateAssistantMessage(req.body?.message);
  if (!content) {
    return res.status(400).json({ error: 'Écrivez une réponse de 1 à 1 200 caractères.' });
  }
  if (!isValidUuid(req.params.conversationId)) {
    return res.status(400).json({ error: 'Identifiant de conversation invalide.' });
  }
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT id FROM app_ai_conversations
         WHERE id = $1 AND status = 'human_requested'
           AND expires_at > CURRENT_TIMESTAMP
         FOR UPDATE`,
        [req.params.conversationId]
      );
      if (!rows[0]) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Cette demande n’existe plus ou a expiré.' });
      }
      await client.query(
        `INSERT INTO app_ai_messages (conversation_id, role, content)
         VALUES ($1, 'admin', $2)`,
        [req.params.conversationId, content]
      );
      await client.query(
        `UPDATE app_ai_conversations
         SET status = 'open', updated_at = CURRENT_TIMESTAMP,
             expires_at = CURRENT_TIMESTAMP + INTERVAL '30 days'
         WHERE id = $1`,
        [req.params.conversationId]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    res.json({ status: 'open' });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’envoyer la réponse.');
  }
});

async function ensureCoordinatorOrganization(user) {
  const organizationId = randomUUID();
  await pool.query(
    `INSERT INTO planning_organizations (id, name, coordinator_user_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (coordinator_user_id) DO NOTHING`,
    [organizationId, `Équipe de ${user.name}`, user.id]
  );
  const { rows } = await pool.query(
    `SELECT id FROM planning_organizations WHERE coordinator_user_id = $1`,
    [user.id]
  );
  const organization = rows[0];
  if (!organization) {
    throw new Error('Impossible de charger l’équipe de coordination.');
  }
  await pool.query(
    `INSERT INTO planning_org_members (organization_id, user_id, role)
     VALUES ($1, $2, 'coordinator')
     ON CONFLICT (organization_id, user_id) DO UPDATE SET role = 'coordinator'`,
    [organization.id, user.id]
  );
  return organization.id;
}

function requireCoordinator(req, res, next) {
  if (!req.authUser.isCoordinator) {
    return res.status(403).json({ error: 'Cette action est réservée au coordinateur autorisé.' });
  }

  ensureCoordinatorOrganization(req.authUser)
    .then(organizationId => {
      req.planningOrganizationId = organizationId;
      next();
    })
    .catch(error => sendApiError(res, error, 'Impossible de charger l’équipe de coordination.'));
}

function requiredText(value, maxLength, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw new AuthError(400, `Vérifiez le champ « ${label} » (maximum ${maxLength} caractères).`);
  }
  return value.trim();
}

function optionalText(value, maxLength, label) {
  if (typeof value !== 'string' || value.trim().length > maxLength) {
    throw new AuthError(400, `Vérifiez le champ « ${label} » (maximum ${maxLength} caractères).`);
  }
  return value.trim() || null;
}

function normalizeProfilePhotoUrl(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new AuthError(400, 'Le lien de la photo doit être une URL valide.');
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 2000) {
    throw new AuthError(400, 'Le lien de la photo est trop long.');
  }
  try {
    const parsedUrl = new URL(trimmed);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error('Protocol unsupported');
    }
  } catch {
    throw new AuthError(400, 'Le lien de la photo doit commencer par http:// ou https://.');
  }
  return trimmed;
}

function hasActivePremium(user) {
  const status = String(user?.premiumStatus || user?.premium_status || 'inactive').toLowerCase();
  if (status === 'active' || status === 'trial') {
    const expiry = user?.premiumUntil ?? user?.premium_until;
    if (!expiry) return true;
    const time = new Date(expiry).getTime();
    return Number.isFinite(time) ? time > Date.now() : true;
  }
  return false;
}

async function createDailyRoom(roomName) {
  const apiKey = process.env.DAILY_API_KEY;
  if (!apiKey) {
    throw new Error('Configurez DAILY_API_KEY pour activer la visio.');
  }

  const response = await fetch('https://api.daily.co/v1/rooms', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      name: roomName,
      privacy: 'private',
      properties: {
        exp: Math.floor(Date.now() / 1000) + 3600,
        eject_at_room_exp: true,
        max_participants: 2,
        enable_knocking: false,
        start_video_off: false,
        start_audio_off: false,
        enable_chat: true,
        enable_recording: []
      }
    })
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error || payload?.message || 'Impossible de créer la salle Daily.';
    throw new Error(message);
  }

  if (!payload.url && !payload.room_url) throw new Error('Daily n’a pas fourni l’adresse de la salle.');
  return {
    roomName,
    roomUrl: payload.url || payload.room_url,
    room: payload
  };
}

async function createDailyToken(roomName, userName) {
  const apiKey = process.env.DAILY_API_KEY;
  if (!apiKey) {
    throw new Error('Configurez DAILY_API_KEY pour activer la visio.');
  }

  const response = await fetch('https://api.daily.co/v1/meeting-tokens', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      properties: {
        room_name: roomName,
        user_name: userName,
        is_owner: false,
        exp: Math.floor((Date.now() + 60 * 60 * 1000) / 1000)
      }
    })
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error || payload?.message || 'Impossible de générer le jeton de visio.';
    throw new Error(message);
  }

  const token = payload.token || payload.meeting_token;
  if (!token) throw new Error('Daily n’a pas fourni de jeton de visio.');
  return token;
}

async function deleteDailyRoom(roomName) {
  const apiKey = process.env.DAILY_API_KEY;
  if (!apiKey) throw new Error('Configurez DAILY_API_KEY pour fermer la salle vidéo.');
  const response = await fetch(`https://api.daily.co/v1/rooms/${encodeURIComponent(roomName)}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${apiKey}` }
  });
  if (!response.ok && response.status !== 404) throw new Error('Impossible de fermer la salle vidéo.');
}

async function insertAppNotification(client, userId, type, title, message, entityType, entityId) {
  if (!userId) return;
  const notificationId = randomUUID();
  await client.query(
    `INSERT INTO app_notifications
       (id, user_id, notification_type, title, message, entity_type, entity_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [notificationId, userId, type, title, message, entityType, entityId]
  );
  for (const channel of ['push', 'sms', 'email']) {
    await client.query(
      `INSERT INTO app_notification_deliveries
         (id, notification_id, user_id, channel)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (notification_id, user_id, channel) DO NOTHING`,
      [randomUUID(), notificationId, userId, channel]
    );
  }
  return notificationId;
}

function validAnnouncement({ audience, title, message }, audiences) {
  return audiences.includes(audience) &&
    typeof title === 'string' && Boolean(title.trim()) && title.trim().length <= 160 &&
    typeof message === 'string' && Boolean(message.trim()) && message.trim().length <= 500;
}

app.post('/api/admin/announcements', requireAuth, requireAdmin, async (req, res) => {
  const { audience, title, message } = req.body || {};
  const roles = ['senior', 'aidant', 'pro', 'establishment', 'staff'];
  if (!validAnnouncement({ audience, title, message }, ['all', ...roles])) {
    return res.status(400).json({ error: 'Choisissez les destinataires et renseignez un titre et un message valides.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id FROM app_users WHERE is_active = TRUE AND role = ANY($1::varchar[])`,
      [audience === 'all' ? roles : [audience]]
    );
    const announcementId = randomUUID();
    for (const user of rows) {
      await insertAppNotification(client, user.id, 'admin_announcement', title.trim(), message.trim(), 'admin_announcement', announcementId);
    }
    await client.query('COMMIT');
    res.status(201).json({ recipients: rows.length });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’envoyer le message de l’administration.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/establishment/announcements/recipients', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  try {
    const { rows } = await pool.query(
      `SELECT owner.id, (
         SELECT COALESCE(json_agg(json_build_object('id', recipient.id, 'name', recipient.name, 'role', recipient.role,
           'roomNumber', recipient.room_number, 'floor', recipient.floor, 'wing', recipient.wing)
           ORDER BY recipient.name, recipient.id), '[]'::json)
         FROM establishment_resident_accounts account JOIN app_users recipient ON recipient.id = account.resident_user_id
         WHERE account.establishment_user_id = owner.id AND recipient.is_active AND recipient.role IN ('senior', 'staff')
       ) AS recipients FROM app_users owner
       WHERE owner.id = $1 AND owner.role = 'establishment' AND owner.is_active AND owner.establishment_subscription_active`,
      [req.authUser.id]
    );
    if (!rows.length) return res.status(403).json({ error: 'L’abonnement de l’établissement doit être actif.' });
    res.set('Cache-Control', 'private, no-store').json({ recipients: rows[0].recipients });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les destinataires de l’établissement.');
  }
});

app.post('/api/establishment/announcements', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') {
    return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  }
  const { audience, title, message, recipientIds } = req.body || {};
  if (!validAnnouncement({ audience, title, message }, ['all', 'senior', 'staff', 'selected']) ||
      (recipientIds !== undefined && (!Array.isArray(recipientIds) || !recipientIds.length || !recipientIds.every(isValidUuid))) ||
      (audience === 'selected' && recipientIds === undefined)) {
    return res.status(400).json({ error: 'Choisissez les destinataires et renseignez un titre et un message valides.' });
  }
  const selectedIds = recipientIds === undefined ? null : [...new Set(recipientIds)];
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const owner = await client.query(
      `SELECT id, CURRENT_TIMESTAMP + INTERVAL '5 days' AS expires_at FROM app_users WHERE id = $1 AND role = 'establishment'
       AND is_active = TRUE AND establishment_subscription_active = TRUE FOR UPDATE`,
      [req.authUser.id]
    );
    if (!owner.rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'L’abonnement de l’établissement doit être actif.' });
    }
    const { rows } = await client.query(
      `SELECT account.resident_user_id AS id
       FROM establishment_resident_accounts account
       JOIN app_users recipient ON recipient.id = account.resident_user_id
       WHERE account.establishment_user_id = $1 AND recipient.is_active = TRUE
         AND recipient.role = ANY($2::varchar[]) AND ($3::uuid[] IS NULL OR recipient.id = ANY($3))
       ORDER BY recipient.name, recipient.id FOR SHARE OF account, recipient`,
      [req.authUser.id, ['all', 'selected'].includes(audience) ? ['senior', 'staff'] : [audience], selectedIds]
    );
    if (selectedIds && rows.length !== selectedIds.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Un destinataire n’est plus accessible à votre établissement. Actualisez la liste.' });
    }
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Aucun destinataire actif ne correspond à votre choix.' });
    }
    const announcementId = randomUUID();
    for (const user of rows) {
      await insertAppNotification(client, user.id, 'establishment_announcement', title.trim(), message.trim(), 'establishment_announcement', announcementId);
    }
    await client.query('COMMIT');
    res.status(201).json({ recipients: rows.length, expiresAt: owner.rows[0].expires_at });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’envoyer le message de l’établissement.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/announcements', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `WITH visible_announcements AS (
         (SELECT id, title, message, notification_type, read_at, created_at
          FROM app_notifications WHERE user_id = $1 AND notification_type = 'admin_announcement'
            AND created_at > CURRENT_TIMESTAMP - INTERVAL '5 days'
         )
         UNION ALL
         SELECT id, title, message, notification_type, read_at, created_at
         FROM app_notifications WHERE user_id = $1 AND notification_type = 'establishment_announcement'
           AND created_at > CURRENT_TIMESTAMP - INTERVAL '5 days'
       )
       SELECT id, title, message, notification_type, read_at, created_at,
          created_at + INTERVAL '5 days' AS expires_at,
          (EXTRACT(EPOCH FROM (created_at + INTERVAL '5 days' - CURRENT_TIMESTAMP)) * 1000)::double precision AS remaining_ms
       FROM visible_announcements
       ORDER BY created_at DESC`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ announcements: rows.map(row => ({
      id: row.id, title: row.title, message: row.message, type: row.notification_type,
      read: Boolean(row.read_at), createdAt: row.created_at, expiresAt: row.expires_at, remainingMs: row.remaining_ms
    })) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les messages de l’administration.');
  }
});

app.patch('/api/announcements/:id', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.id) || req.body?.read !== true) {
    return res.status(400).json({ error: 'Indiquez le message à marquer comme lu.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_notifications SET read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
       WHERE id = $1 AND user_id = $2
         AND notification_type IN ('admin_announcement', 'establishment_announcement')
       RETURNING id`,
      [req.params.id, req.authUser.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Message introuvable.' });
    res.json({ read: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier ce message.');
  }
});

app.delete('/api/announcements/:id', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Message invalide.' });
  try {
    const { rows } = await pool.query(
      `DELETE FROM app_notifications
       WHERE id = $1 AND user_id = $2 AND read_at IS NOT NULL
         AND notification_type IN ('admin_announcement', 'establishment_announcement')
       RETURNING id`,
      [req.params.id, req.authUser.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Message lu introuvable.' });
    res.json({ deleted: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’effacer ce message.');
  }
});

async function notifyEmergencyAidants(client, senior, { type, title, message, checkinId }) {
  const { rows } = await client.query(
    `SELECT contact.contact_user_id
     FROM app_user_contacts contact
     JOIN app_users aidant ON aidant.id = contact.contact_user_id
     WHERE contact.user_id = $1
       AND aidant.role = 'aidant'
       AND aidant.is_active = TRUE
     FOR SHARE OF contact, aidant`,
    [senior.id]
  );
  for (const aidant of rows) {
    const notificationId = await insertAppNotification(
      client,
      aidant.contact_user_id,
      type,
      title,
      message,
      checkinId ? 'wellbeing_checkin' : 'emergency_alert',
      checkinId || randomUUID()
    );
    await insertSafetyMessage(client, senior.id, aidant.contact_user_id, notificationId, message);
  }
  return rows.length;
}

async function insertSafetyMessage(client, seniorId, recipientId, notificationId, message) {
  await client.query(
    `INSERT INTO app_safety_messages (id, senior_user_id, recipient_id, notification_id, body)
     VALUES ($1, $2, $3, $4, $5)`,
    [randomUUID(), seniorId, recipientId, notificationId, message]
  );
}

app.get('/api/contacts', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT c.id, c.contact_user_id, c.nickname,
              u.name, u.email, u.role, COALESCE(c.phone, u.notification_phone) AS phone,
              c.first_name, c.last_name, c.email AS private_email, c.birth_date::text AS birth_date,
              c.city, c.postal_code, (c.private_photo IS NOT NULL) AS has_private_photo,
              u.profile_photo_url AS photo_url,
              ((u.role = 'pro' OR u.share_account_photo) AND u.account_photo IS NOT NULL AND u.is_active) AS has_shared_photo,
              u.premium_status, u.premium_until,
              location.room_number AS "roomNumber", location.floor, location.wing
       FROM app_user_contacts c
       JOIN app_users u ON u.id = c.contact_user_id
       LEFT JOIN LATERAL (
         SELECT u.room_number, u.floor, u.wing WHERE u.role = 'senior' AND (
           EXISTS (SELECT 1 FROM app_aidant_senior_links link WHERE link.aidant_user_id = $1
             AND link.senior_profile_id = u.senior_id AND link.suspended_at IS NULL)
           OR EXISTS (SELECT 1 FROM app_shared_directory directory WHERE directory.professional_user_id = $1
             AND directory.senior_id = u.senior_id)
           OR EXISTS (SELECT 1 FROM establishment_resident_accounts membership
             WHERE membership.resident_user_id = u.id AND membership.establishment_user_id = $1)
           OR EXISTS (SELECT 1 FROM establishment_resident_accounts staff_membership
             JOIN app_users staff ON staff.id = staff_membership.resident_user_id AND staff.role = 'staff' AND staff.is_active
             JOIN app_users owner ON owner.id = staff_membership.establishment_user_id AND owner.is_active AND owner.establishment_subscription_active
             JOIN establishment_resident_accounts resident_membership ON resident_membership.establishment_user_id = owner.id
             JOIN establishment_care_consent consent ON consent.resident_user_id = resident_membership.resident_user_id
               AND consent.establishment_user_id = owner.id AND consent.consented_at IS NOT NULL AND consent.revoked_at IS NULL
             WHERE staff.id = $1 AND resident_membership.resident_user_id = u.id)
         )
       ) location ON TRUE
       WHERE c.user_id = $1
       ORDER BY u.name ASC` ,
      [req.authUser.id]
    );
    res.json({
      contacts: rows.map(row => ({
        id: row.contact_user_id,
        contactId: row.contact_user_id,
        name: [row.first_name, row.last_name].filter(Boolean).join(' ') || row.nickname || row.name,
        roomNumber: row.roomNumber, floor: row.floor, wing: row.wing,
        role: row.role,
        phone: row.phone || null,
        firstName: row.first_name || '',
        lastName: row.last_name || '',
        email: row.private_email || '',
        birthDate: row.birth_date || '',
        city: row.city || '',
        postalCode: row.postal_code || '',
        photoUrl: row.photo_url || null,
        hasSharedPhoto: row.has_private_photo || row.has_shared_photo,
        premium: hasActivePremium(row)
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger vos contacts.');
  }
});

app.post('/api/contacts', requireAuth, async (req, res) => {
  let contactUserId = req.body?.contactUserId || req.body?.id || req.body?.contactId;
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!contactUserId && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Choisissez un contact valide.' });
  }
  try {
    if (!contactUserId) {
      const { rows } = await pool.query("SELECT id FROM app_users WHERE email = $1 AND is_active = TRUE AND role <> 'establishment'", [email]);
      if (!rows[0]) return res.status(404).json({ error: 'Ce contact n’existe pas ou ne peut pas être ajouté.' });
      contactUserId = rows[0].id;
    }
    if (!isValidUuid(String(contactUserId))) {
      return res.status(400).json({ error: 'Choisissez un contact valide.' });
    }
    const { rows } = await pool.query(
      `WITH target AS (
         SELECT id, name, notification_phone, profile_photo_url, role
         FROM app_users
         WHERE id = $1 AND is_active = TRUE AND role <> 'establishment'
       )
       INSERT INTO app_user_contacts (id, user_id, contact_user_id, nickname)
       SELECT $2, $3, target.id, target.name
       FROM target
       WHERE target.id <> $3
       ON CONFLICT (user_id, contact_user_id) DO UPDATE SET nickname = EXCLUDED.nickname
       RETURNING id, contact_user_id, nickname` ,
      [contactUserId, randomUUID(), req.authUser.id]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: 'Ce contact n’existe pas ou ne peut pas être ajouté.' });
    }

    res.status(201).json({
      id: rows[0].contact_user_id,
      contactId: rows[0].contact_user_id,
      name: rows[0].nickname || 'Contact'
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’ajouter ce contact.');
  }
});

const CONTACT_TEXT_FIELDS = { firstName: 'first_name', lastName: 'last_name', city: 'city' };

app.put('/api/contacts/:contactId', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.contactId)) return res.status(400).json({ error: 'Contact invalide.' });
  const body = req.body || {};
  const invalidDetails = { error: 'Vérifiez les informations du contact (nom, e-mail, date de naissance, code postal).' };
  const sets = [];
  const values = [req.authUser.id, req.params.contactId];
  const assign = (column, value) => { values.push(value); sets.push(`${column} = $${values.length}`); };
  if (body.phone !== undefined) {
    if (typeof body.phone !== 'string' || body.phone.length > 40) {
      return res.status(400).json({ error: 'Saisissez un numéro de téléphone valide.' });
    }
    const phone = body.phone.trim();
    const digitCount = (phone.match(/\d/g) || []).length;
    if (phone && (!/^\+?[0-9][0-9(). -]*$/.test(phone) || digitCount < 6 || digitCount > 15)) {
      return res.status(400).json({ error: 'Saisissez un numéro de téléphone valide.' });
    }
    assign('phone', phone);
  }
  for (const [field, column] of Object.entries(CONTACT_TEXT_FIELDS)) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== 'string' || body[field].trim().length > 120) return res.status(400).json(invalidDetails);
    assign(column, body[field].trim() || null);
  }
  if (body.email !== undefined) {
    const email = typeof body.email === 'string' ? body.email.trim() : null;
    if (email === null || email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      return res.status(400).json(invalidDetails);
    }
    assign('email', email || null);
  }
  if (body.postalCode !== undefined) {
    const postalCode = typeof body.postalCode === 'string' ? body.postalCode.trim() : null;
    if (postalCode === null || !/^[0-9A-Za-z -]{0,20}$/.test(postalCode)) return res.status(400).json(invalidDetails);
    assign('postal_code', postalCode || null);
  }
  if (body.birthDate !== undefined) {
    const birthDate = body.birthDate;
    if (birthDate !== '' && (!isValidIsoDate(birthDate) || birthDate < '1900-01-01' ||
        birthDate > dateInTimeZone(new Date(), 'Europe/Paris'))) {
      return res.status(400).json(invalidDetails);
    }
    assign('birth_date', birthDate || null);
  }
  if (!sets.length) return res.status(400).json(invalidDetails);
  try {
    const { rows } = await pool.query(
      `UPDATE app_user_contacts SET ${sets.join(', ')}
       WHERE user_id = $1 AND contact_user_id = $2
       RETURNING phone, first_name, last_name, email, birth_date::text AS birth_date, city, postal_code`,
      values
    );
    if (!rows[0]) return res.status(404).json({ error: 'Contact introuvable.' });
    const row = rows[0];
    res.json({
      phone: row.phone, firstName: row.first_name || '', lastName: row.last_name || '', email: row.email || '',
      birthDate: row.birth_date || '', city: row.city || '', postalCode: row.postal_code || ''
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer le numéro de téléphone.');
  }
});

const parseContactPhoto = express.raw({ type: ['image/jpeg', 'image/png'], limit: '2mb' });
app.put('/api/contacts/:contactId/photo', requireAuth, (req, res, next) => {
  parseContactPhoto(req, res, error => {
    if (error?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'La photo ne doit pas dépasser 2 Mo.' });
    }
    if (error) return next(error);
    next();
  });
}, async (req, res) => {
  if (!isValidUuid(req.params.contactId)) return res.status(400).json({ error: 'Contact invalide.' });
  const contentType = req.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png'].includes(contentType) || !matchesDocumentSignature(req.body, contentType)) {
    return res.status(400).json({ error: 'Choisissez une image JPEG ou PNG valide (2 Mo maximum).' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_user_contacts SET private_photo = $3, private_photo_content_type = $4
       WHERE user_id = $1 AND contact_user_id = $2 RETURNING id`,
      [req.authUser.id, req.params.contactId, req.body, contentType]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Contact introuvable.' });
    res.json({ uploaded: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer la photo du contact.');
  }
});

app.delete('/api/contacts/:contactId/photo', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.contactId)) return res.status(400).json({ error: 'Contact invalide.' });
  try {
    const { rows } = await pool.query(
      `UPDATE app_user_contacts SET private_photo = NULL, private_photo_content_type = NULL
       WHERE user_id = $1 AND contact_user_id = $2 RETURNING id`,
      [req.authUser.id, req.params.contactId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Contact introuvable.' });
    res.json({ deleted: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de supprimer la photo du contact.');
  }
});

app.get('/api/contacts/:contactId/photo', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.contactId)) return res.status(400).json({ error: 'Contact invalide.' });
  try {
    const { rows } = await pool.query(
      `SELECT COALESCE(c.private_photo, u.account_photo) AS photo,
              CASE WHEN c.private_photo IS NOT NULL THEN c.private_photo_content_type
                   ELSE u.account_photo_content_type END AS content_type
       FROM app_user_contacts c
       JOIN app_users u ON u.id = c.contact_user_id
       WHERE c.user_id = $1 AND c.contact_user_id = $2 AND u.is_active = TRUE
         AND (c.private_photo IS NOT NULL
              OR ((u.role = 'pro' OR u.share_account_photo = TRUE) AND u.account_photo IS NOT NULL))`,
      [req.authUser.id, req.params.contactId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Photo de contact indisponible.' });
    res.set({ 'Cache-Control': 'private, no-store', 'Content-Type': rows[0].content_type,
      'X-Content-Type-Options': 'nosniff' });
    res.send(rows[0].photo);
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger la photo du contact.');
  }
});

app.delete('/api/contacts/:contactId', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.contactId)) return res.status(400).json({ error: 'Contact invalide.' });
  try {
    const result = await pool.query(
      'DELETE FROM app_user_contacts WHERE user_id = $1 AND contact_user_id = $2 RETURNING id',
      [req.authUser.id, req.params.contactId]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Contact introuvable.' });
    res.json({ removed: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de supprimer ce contact.');
  }
});

app.post('/api/video/token', requireAuth, async (req, res) => {
  let roomName;
  let client;
  try {
    const contactId = req.body?.contactId || req.body?.contactUserId || req.body?.id;
    if (!isValidUuid(String(contactId || ''))) {
      return res.status(400).json({ error: 'Sélectionnez un contact valide pour l’appel.' });
    }

    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.premium_status, u.premium_until
       FROM app_user_contacts c
       JOIN app_users u ON u.id = c.contact_user_id
       WHERE c.user_id = $1 AND c.contact_user_id = $2 AND u.is_active = TRUE
         AND u.role IN ('senior', 'aidant', 'pro')
         AND (u.role <> 'pro' OR u.verification_status = 'approved')
         AND (u.role <> 'aidant' OR NOT u.is_legal_guardian OR u.guardian_verification_status = 'approved')`,
      [req.authUser.id, contactId]
    );

    if (!rows[0]) {
      return res.status(403).json({ error: 'Vous devez enregistrer ce contact avant de l’appeler.' });
    }

    const contact = rows[0];

    if (!process.env.DAILY_API_KEY) throw new Error('Configurez DAILY_API_KEY pour activer la visio.');
    roomName = `generation-liaison-${randomUUID().replace(/-/g, '')}`;
    const room = await createDailyRoom(roomName);
    const token = await createDailyToken(roomName, req.authUser.name);

    const callId = randomUUID();
    client = await pool.connect();
    await client.query('BEGIN');
    const target = await client.query(
      `SELECT c.id FROM app_user_contacts c
       JOIN app_users u ON u.id = c.contact_user_id
       WHERE c.user_id = $1 AND c.contact_user_id = $2 AND u.is_active = TRUE
         AND u.role IN ('senior', 'aidant', 'pro')
         AND (u.role <> 'pro' OR u.verification_status = 'approved')
         AND (u.role <> 'aidant' OR NOT u.is_legal_guardian OR u.guardian_verification_status = 'approved')
       FOR UPDATE OF c, u`,
      [req.authUser.id, contactId]
    );
    if (!target.rows.length) throw new AuthError(403, 'Ce contact n’est plus disponible pour la visio.');
    await client.query(
      `INSERT INTO app_video_calls (id, caller_user_id, callee_user_id, room_name, room_url, status, started_at)
       VALUES ($1, $2, $3, $4, $5, 'ringing', CURRENT_TIMESTAMP)`,
      [callId, req.authUser.id, contactId, roomName, room.roomUrl]
    );
    await client.query(
      `INSERT INTO app_notifications
         (id, user_id, notification_type, title, message, entity_type, entity_id)
       VALUES ($1, $2, 'video_call_invite', 'Appel vidéo', $3, 'video_call', $4)`,
      [randomUUID(), contactId, `${req.authUser.name} vous invite à un appel vidéo.`, callId]
    );
    await client.query('COMMIT');
    roomName = null;

    res.set('Cache-Control', 'private, no-store');
    res.json({
      callId,
      roomName: room.roomName,
      roomUrl: room.roomUrl,
      token,
      contactName: contact.name
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    if (roomName) {
      try { await deleteDailyRoom(roomName); }
      catch (cleanupError) { console.error('Fermeture de la salle vidéo impossible :', cleanupError); }
    }
    sendApiError(res, error, 'Impossible de lancer l’appel vidéo.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/video/calls/:callId/join', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.callId)) return res.status(400).json({ error: 'Appel invalide.' });
  try {
    const { rows } = await pool.query(
      `SELECT call.room_name, call.room_url, caller.name
       FROM app_video_calls call JOIN app_users caller ON caller.id = call.caller_user_id
       WHERE call.id = $1 AND call.callee_user_id = $2 AND call.status = 'ringing'
         AND call.created_at > CURRENT_TIMESTAMP - INTERVAL '5 minutes'
         AND caller.is_active = TRUE
         AND caller.role IN ('senior', 'aidant', 'pro')
         AND (caller.role <> 'pro' OR caller.verification_status = 'approved')
         AND (caller.role <> 'aidant' OR NOT caller.is_legal_guardian OR caller.guardian_verification_status = 'approved')
         AND EXISTS (SELECT 1 FROM app_user_contacts c
           WHERE c.user_id = call.caller_user_id AND c.contact_user_id = call.callee_user_id)`,
      [req.params.callId, req.authUser.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Cet appel n’est plus disponible.' });
    const token = await createDailyToken(rows[0].room_name, req.authUser.name);
    const claimed = await pool.query(
      `UPDATE app_video_calls SET status = 'connected'
       WHERE id = $1 AND callee_user_id = $2 AND status = 'ringing'
         AND created_at > CURRENT_TIMESTAMP - INTERVAL '5 minutes'
         AND EXISTS (SELECT 1 FROM app_users caller WHERE caller.id = caller_user_id AND caller.is_active = TRUE
           AND caller.role IN ('senior', 'aidant', 'pro')
           AND (caller.role <> 'pro' OR caller.verification_status = 'approved')
           AND (caller.role <> 'aidant' OR NOT caller.is_legal_guardian OR caller.guardian_verification_status = 'approved'))
         AND EXISTS (SELECT 1 FROM app_user_contacts c
           WHERE c.user_id = caller_user_id AND c.contact_user_id = callee_user_id)
       RETURNING id`,
      [req.params.callId, req.authUser.id]
    );
    if (!claimed.rows.length) return res.status(404).json({ error: 'Cet appel n’est plus disponible.' });
    res.set('Cache-Control', 'private, no-store');
    res.json({ callId: req.params.callId, roomUrl: rows[0].room_url, token, contactName: rows[0].name });
  } catch (error) {
    sendApiError(res, error, 'Impossible de rejoindre l’appel vidéo.');
  }
});

app.get('/api/video/calls/:callId', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.callId)) return res.status(400).json({ error: 'Appel invalide.' });
  try {
    const { rows } = await pool.query(
      `SELECT CASE
         WHEN call.status = 'ringing' AND call.created_at <= CURRENT_TIMESTAMP - INTERVAL '5 minutes'
           THEN 'expired'
         WHEN call.status IN ('ringing', 'connected') AND NOT EXISTS (
           SELECT 1 FROM app_user_contacts c JOIN app_users caller ON caller.id = c.user_id
           JOIN app_users recipient ON recipient.id = c.contact_user_id
           WHERE c.user_id = call.caller_user_id AND c.contact_user_id = call.callee_user_id
             AND caller.is_active = TRUE AND recipient.is_active = TRUE
             AND caller.role IN ('senior', 'aidant', 'pro')
             AND recipient.role IN ('senior', 'aidant', 'pro')
             AND (caller.role <> 'pro' OR caller.verification_status = 'approved')
             AND (caller.role <> 'aidant' OR NOT caller.is_legal_guardian OR caller.guardian_verification_status = 'approved')
             AND (recipient.role <> 'pro' OR recipient.verification_status = 'approved')
             AND (recipient.role <> 'aidant' OR NOT recipient.is_legal_guardian OR recipient.guardian_verification_status = 'approved')
         ) THEN 'unavailable'
         ELSE call.status END AS status
       FROM app_video_calls call
       WHERE call.id = $1 AND (call.caller_user_id = $2 OR call.callee_user_id = $2)`,
      [req.params.callId, req.authUser.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Appel introuvable.' });
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: rows[0].status });
  } catch (error) {
    sendApiError(res, error, 'Impossible de vérifier l’appel vidéo.');
  }
});

app.post('/api/video/calls/:callId/end', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.callId)) return res.status(400).json({ error: 'Appel invalide.' });
  try {
    const { rows } = await pool.query(
      `UPDATE app_video_calls SET status = 'ended', ended_at = COALESCE(ended_at, CURRENT_TIMESTAMP)
       WHERE id = $1 AND (caller_user_id = $2 OR callee_user_id = $2)
       RETURNING room_name`,
      [req.params.callId, req.authUser.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Appel introuvable.' });
    await deleteDailyRoom(rows[0].room_name);
    res.json({ ended: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de fermer l’appel vidéo.');
  }
});

app.get('/api/status', (req, res) => {
  res.json({
    status: 'En ligne',
    message: 'Le serveur de Génération Liaison fonctionne parfaitement !'
  });
});

async function loadAdminMonthlyStatistics(from = null, to = null) {
  const { rows } = await pool.query(
    `SELECT to_char(month, 'YYYY-MM') AS month,
            COALESCE(registrations, 0) AS registrations, COALESCE(tablet_sales, 0) AS sales,
            COALESCE(account_count, 0) AS closures
     FROM app_admin_monthly_metrics FULL JOIN app_account_closure_monthly_counts USING (month)
     WHERE ($1::date IS NULL OR month >= $1::date) AND ($2::date IS NULL OR month <= $2::date)
     ORDER BY month DESC`, [from ? `${from}-01` : null, to ? `${to}-01` : null]);
  return rows.map(row => ({ month: row.month, registrations: Number(row.registrations), sales: Number(row.sales), closures: Number(row.closures) }));
}

app.get('/api/admin/monthly-statistics/export', requireAuth, requireAdmin, async (req, res) => {
  const validMonth = value => typeof value === 'string' && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value);
  const { from, to } = req.query;
  if (!validMonth(from) || !validMonth(to) || from > to) {
    return res.status(400).json({ error: 'Choisissez une période mensuelle valide.' });
  }
  try {
    const months = await loadAdminMonthlyStatistics(from, to);
    const csv = '\uFEFFMois;Inscriptions de comptes;Quantité de tablettes vendues;Désinscriptions enregistrées\r\n' +
      months.map(row => `${row.month};${row.registrations};${row.sales};${row.closures}`).join('\r\n');
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Disposition', `attachment; filename="statistiques-${from}-${to}.csv"`);
    res.type('text/csv').send(csv);
  } catch (error) {
    sendApiError(res, error, 'Impossible d’exporter les statistiques mensuelles.');
  }
});

app.get('/api/admin/overview', requireAuth, requireAdmin, async (req, res) => {
  try {
    const queryOperational = sql => req.authUser.adminPermissions.full ? pool.query(sql) : Promise.resolve({ rows: [] });
    const [
      summaryResult,
      usersResult,
      partnersResult,
      bookingsResult,
      visitsResult,
      recipientsResult,
      professionalsResult,
      redEvaluationsResult
    ] = await Promise.all([
      pool.query(
        `WITH tablet_summary AS (
           SELECT
             COALESCE(SUM(quantity) FILTER (WHERE kind = 'sale' AND cancelled_at IS NULL), 0)::int AS tablet_sales,
             COALESCE(SUM(quantity) FILTER (WHERE kind = 'rental' AND cancelled_at IS NULL AND ended_on IS NULL), 0)::int AS tablet_rentals,
             (COUNT(*) FILTER (WHERE cancelled_at IS NULL))::int AS tablet_transaction_count,
             (COUNT(*) FILTER (WHERE kind = 'sale' AND cancelled_at IS NULL))::int AS tablet_sale_record_count,
             (COUNT(*) FILTER (WHERE kind = 'rental' AND cancelled_at IS NULL))::int AS tablet_rental_record_count
           FROM app_admin_tablet_transactions
         ),
         tablet_months AS (
           SELECT to_char(started_on, 'YYYY-MM') AS month,
             (COUNT(*) FILTER (WHERE kind = 'sale'))::int AS sales,
             (COUNT(*) FILTER (WHERE kind = 'rental'))::int AS rentals
           FROM app_admin_tablet_transactions
           WHERE cancelled_at IS NULL
           GROUP BY to_char(started_on, 'YYYY-MM')
         )
         SELECT
           (SELECT COUNT(*)::int FROM app_users) AS account_count,
           (SELECT COUNT(*)::int FROM planning_organizations) AS organization_count,
           (SELECT COUNT(*)::int FROM planning_recipients
            WHERE consent_at IS NOT NULL AND consent_revoked_at IS NULL) AS shared_profiles,
           (SELECT COUNT(*)::int FROM planning_visits
            WHERE scheduled_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
              AND scheduled_at < CURRENT_TIMESTAMP + INTERVAL '90 days') AS care_visits,
           (SELECT COUNT(*)::int FROM planning_service_partners WHERE active = TRUE) AS active_partners,
           (SELECT COUNT(*)::int FROM planning_service_bookings booking
            JOIN planning_recipients recipient ON recipient.id = booking.recipient_id
            WHERE booking.status = 'requested'
              AND recipient.consent_at IS NOT NULL
              AND recipient.consent_revoked_at IS NULL) AS pending_bookings,
           tablet_summary.tablet_sales,
           tablet_summary.tablet_rentals,
           tablet_summary.tablet_transaction_count,
           tablet_summary.tablet_sale_record_count,
           tablet_summary.tablet_rental_record_count,
           (SELECT COALESCE(json_agg(json_build_object('month', month, 'sales', sales, 'rentals', rentals)
              ORDER BY month), '[]'::json) FROM tablet_months) AS tablet_transaction_months,
           (SELECT COALESCE(SUM(account_count), 0)::bigint FROM app_account_closure_monthly_counts) AS closure_total,
           (SELECT COALESCE(json_agg(json_build_object('month', to_char(month, 'YYYY-MM'), 'count', account_count)
              ORDER BY month DESC), '[]'::json) FROM app_account_closure_monthly_counts) AS closure_months
         FROM tablet_summary`
      ),
      pool.query(
        `SELECT user_account.id, user_account.name, user_account.email, user_account.role,
                user_account.room_number, user_account.floor, user_account.wing,
                user_account.is_active, user_account.verification_status,
                user_account.premium_status, user_account.premium_until,
                CASE WHEN user_account.role = 'staff' THEN COALESCE((
                  SELECT parent.establishment_subscription_active FROM establishment_resident_accounts membership
                  JOIN app_users parent ON parent.id = membership.establishment_user_id
                  WHERE membership.resident_user_id = user_account.id
                ), FALSE) ELSE user_account.establishment_subscription_active END AS managed_subscription_active,
                user_account.senior_id, user_account.is_legal_guardian,
                user_account.guardian_verification_status,
                (SELECT COUNT(*)::int
                 FROM app_professional_verification_documents document
                 WHERE document.user_id = user_account.id
                   AND document.document_type = 'identity') AS has_identity_document,
                (SELECT COUNT(*)::int
                 FROM app_professional_verification_documents document
                 WHERE document.user_id = user_account.id
                   AND document.document_type = 'kbis') AS has_kbis_document,
                (SELECT COUNT(*)::int
                 FROM app_legal_guardian_verification_documents document
                 WHERE document.user_id = user_account.id
                   AND document.document_type = 'identity') AS has_guardian_identity_document,
                (SELECT COUNT(*)::int
                 FROM app_legal_guardian_verification_documents document
                 WHERE document.user_id = user_account.id
                   AND document.document_type = 'guardianship') AS has_guardianship_document,
                (SELECT COALESCE(json_agg(json_build_object(
                   'id', profile.id, 'name', profile.name
                 ) ORDER BY profile.name), '[]'::json)
                 FROM app_aidant_senior_links link
                 JOIN senior_profiles profile ON profile.id = link.senior_profile_id
                 WHERE link.aidant_user_id = user_account.id) AS linked_seniors,
                user_account.created_at, senior.name AS profile_name, metadata.country, metadata.tablet_status,
                metadata.tablet_email_unconfirmed_at,
                COUNT(DISTINCT member.organization_id)::int AS team_count
         FROM app_users user_account
         JOIN senior_profiles senior ON senior.id = user_account.senior_id
         LEFT JOIN app_admin_account_metadata metadata ON metadata.user_id = user_account.id
         LEFT JOIN planning_org_members member ON member.user_id = user_account.id
         GROUP BY user_account.id, senior.name, metadata.country, metadata.tablet_status, metadata.tablet_email_unconfirmed_at
         ORDER BY user_account.created_at DESC`
      ),
      queryOperational(
        `SELECT partner.id, partner.display_name, partner.service_type, partner.service_area,
                partner.billing_model, partner.active, account.name AS account_name,
                account.email, organization.name AS organization_name,
                COUNT(booking.id)::int AS booking_count
         FROM planning_service_partners partner
         JOIN app_users account ON account.id = partner.user_id
         JOIN planning_organizations organization ON organization.id = partner.organization_id
         LEFT JOIN planning_service_bookings booking ON booking.partner_id = partner.id
         GROUP BY partner.id, account.id, organization.id
         ORDER BY partner.active DESC, partner.display_name
         LIMIT 500`
      ),
      queryOperational(
        `SELECT booking.id, booking.requested_at, booking.status,
                partner.display_name AS partner_name, partner.service_type,
                recipient.name AS recipient_name, organization.name AS organization_name
         FROM planning_service_bookings booking
         JOIN planning_service_partners partner
           ON partner.id = booking.partner_id AND partner.organization_id = booking.organization_id
         JOIN planning_recipients recipient
           ON recipient.id = booking.recipient_id AND recipient.organization_id = booking.organization_id
         JOIN planning_organizations organization ON organization.id = booking.organization_id
         WHERE recipient.consent_at IS NOT NULL AND recipient.consent_revoked_at IS NULL
           AND booking.requested_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
           AND booking.requested_at < CURRENT_TIMESTAMP + INTERVAL '90 days'
         ORDER BY booking.requested_at DESC
         LIMIT 500`
      ),
      queryOperational(
        `SELECT visit.id, visit.organization_id, visit.scheduled_at, visit.visit_type, visit.status,
                visit.acceptance_status,
                visit.assigned_user_id, visit.recipient_id,
                recipient.name AS recipient_name, account.name AS professional_name,
                organization.name AS organization_name,
                COALESCE((
                  SELECT json_agg(json_build_object(
                    'id', member.user_id,
                    'name', member_account.name,
                    'email', member_account.email
                  ) ORDER BY member_account.name)
                  FROM planning_org_members member
                  JOIN app_users member_account ON member_account.id = member.user_id
                  WHERE member.organization_id = visit.organization_id
                    AND member.role = 'professional'
                    AND member_account.is_active = TRUE
                    AND member_account.verification_status = 'approved'
                ), '[]'::json) AS professionals
         FROM planning_visits visit
         JOIN planning_recipients recipient
           ON recipient.id = visit.recipient_id AND recipient.organization_id = visit.organization_id
         JOIN app_users account ON account.id = visit.assigned_user_id
         JOIN planning_organizations organization ON organization.id = visit.organization_id
         WHERE recipient.consent_at IS NOT NULL
           AND recipient.consent_revoked_at IS NULL
           AND visit.scheduled_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
           AND visit.scheduled_at < CURRENT_TIMESTAMP + INTERVAL '90 days'
         ORDER BY visit.scheduled_at DESC
         LIMIT 500`
      ),
      queryOperational(
        `SELECT recipient.id, recipient.name, recipient.organization_id,
                organization.name AS organization_name
         FROM planning_recipients recipient
         JOIN planning_organizations organization ON organization.id = recipient.organization_id
         WHERE recipient.consent_at IS NOT NULL AND recipient.consent_revoked_at IS NULL
         ORDER BY organization.name, recipient.name
         LIMIT 1000`
      ),
      queryOperational(
        `SELECT member.organization_id, member.user_id, account.name, account.email,
                organization.name AS organization_name
         FROM planning_org_members member
         JOIN app_users account ON account.id = member.user_id
           AND account.is_active = TRUE AND account.verification_status = 'approved'
         JOIN planning_organizations organization ON organization.id = member.organization_id
         WHERE member.role = 'professional'
         ORDER BY organization.name, account.name
         LIMIT 1000`
      ),
      queryOperational(
        `SELECT evaluation.id, evaluation.comment, evaluation.created_at,
                visit.scheduled_at, visit.visit_type,
                recipient.name AS recipient_name,
                professional.name AS professional_name,
                author.name AS author_name, author.role AS author_role
         FROM planning_visit_evaluations evaluation
         JOIN planning_visits visit ON visit.id = evaluation.visit_id
         JOIN planning_recipients recipient
           ON recipient.id = evaluation.recipient_id
          AND recipient.organization_id = evaluation.organization_id
         JOIN app_users professional ON professional.id = visit.assigned_user_id
         JOIN app_users author ON author.id = evaluation.rated_by
         WHERE evaluation.rating = 'red'
         ORDER BY evaluation.created_at DESC
         LIMIT 100`
      )
    ]);

    for (const visit of visitsResult.rows) {
      await pool.query(
        `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
         SELECT $1, $2, $3, 'admin_schedule_view'
         WHERE NOT EXISTS (
           SELECT 1 FROM planning_access_audit
           WHERE recipient_id = $2 AND user_id = $3 AND action = 'admin_schedule_view'
             AND created_at > CURRENT_TIMESTAMP - INTERVAL '5 minutes'
         )`,
        [visit.organization_id, visit.recipient_id, req.authUser.id]
      );
    }

    const summary = summaryResult.rows[0];
    res.set('Cache-Control', 'private, no-store');
    res.json({
      permissions: req.authUser.adminPermissions,
      monthlyStatistics: await loadAdminMonthlyStatistics(),
      summary: {
        accounts: summary.account_count,
        organizations: summary.organization_count,
        sharedProfiles: summary.shared_profiles,
        careVisits: summary.care_visits,
        activePartners: summary.active_partners,
        pendingBookings: summary.pending_bookings,
        tabletSales: summary.tablet_sales,
        tabletRentals: summary.tablet_rentals,
        tabletTransactionRecords: {
          total: summary.tablet_transaction_count,
          sales: summary.tablet_sale_record_count,
          rentals: summary.tablet_rental_record_count
        },
        tabletTransactionMonths: summary.tablet_transaction_months,
        accountClosures: { total: Number(summary.closure_total), months: summary.closure_months }
      },
      accounts: usersResult.rows.map(row => ({
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        active: row.is_active,
        verificationStatus: row.verification_status,
        verificationDocuments: {
          identity: row.has_identity_document > 0,
          kbis: row.has_kbis_document > 0
        },
        isLegalGuardian: row.is_legal_guardian,
        guardianVerificationStatus: row.guardian_verification_status,
        guardianVerificationDocuments: {
          identity: row.has_guardian_identity_document > 0,
          guardianship: row.has_guardianship_document > 0
        },
        seniorProfileId: row.senior_id,
        linkedSeniors: row.linked_seniors || [],
        premiumStatus: row.premium_status,
        premiumUntil: row.premium_until,
        premiumActive: hasActivePremium(row),
        administrator: typeof row.email === 'string' && adminEmails.has(row.email.toLowerCase()),
        profileName: row.profile_name,
        roomNumber: row.room_number, floor: row.floor, wing: row.wing,
        country: row.country,
        tabletStatus: row.tablet_status ?? 'unknown',
        tabletEmailUnconfirmed: Boolean(row.tablet_email_unconfirmed_at),
        establishmentSubscriptionActive: Boolean(row.managed_subscription_active),
        teamCount: row.team_count,
        createdAt: row.created_at
      })),
      partners: partnersResult.rows.map(row => ({
        id: row.id,
        displayName: row.display_name,
        serviceType: row.service_type,
        serviceArea: row.service_area,
        billingModel: row.billing_model,
        active: row.active,
        accountName: row.account_name,
        email: row.email,
        organizationName: row.organization_name,
        bookingCount: row.booking_count
      })),
      bookings: bookingsResult.rows.map(row => ({
        id: row.id,
        scheduledAt: row.requested_at,
        status: row.status,
        partnerName: row.partner_name,
        serviceType: row.service_type,
        recipientName: row.recipient_name,
        organizationName: row.organization_name
      })),
      careVisits: visitsResult.rows.map(row => ({
        id: row.id,
        scheduledAt: row.scheduled_at,
        visitType: row.visit_type,
        status: row.status,
        acceptanceStatus: row.acceptance_status,
        assignedUserId: row.assigned_user_id,
        recipientName: row.recipient_name,
        professionalName: row.professional_name,
        organizationName: row.organization_name,
        professionals: row.professionals
      })),
      careRecipients: recipientsResult.rows.map(row => ({
        id: row.id,
        name: row.name,
        organizationId: row.organization_id,
        organizationName: row.organization_name
      })),
      careProfessionals: professionalsResult.rows.map(row => ({
        organizationId: row.organization_id,
        userId: row.user_id,
        name: row.name,
        email: row.email,
        organizationName: row.organization_name
      })),
      redEvaluations: redEvaluationsResult.rows.map(row => ({
        id: row.id,
        comment: row.comment,
        createdAt: row.created_at,
        scheduledAt: row.scheduled_at,
        visitType: row.visit_type,
        recipientName: row.recipient_name,
        professionalName: row.professional_name,
        authorName: row.author_name,
        authorRole: row.author_role
      })),
      limits: { accounts: 500, partners: 500, bookings: 500, careVisits: 500 }
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger le tableau de bord administrateur.');
  }
});

const administrativeAccountColumns = `
  account.id, account.name, account.email, account.role, account.is_active,
  account.room_number, account.floor, account.wing,
  account.premium_status, account.premium_until, account.created_at,
  account.verification_status, account.verification_reviewed_at,
  account.is_legal_guardian, account.guardian_verification_status, account.guardian_reviewed_at,
  account.establishment_subscription_active, profile.id AS profile_id, profile.name AS profile_name,
  profile.created_at AS profile_created_at,
  metadata.country, establishment.id AS establishment_id, establishment.name AS establishment_name,
  establishment.establishment_subscription_active AS parent_subscription_active`;
const administrativeAccountJoins = `
  LEFT JOIN senior_profiles profile ON profile.id = account.senior_id
  LEFT JOIN app_admin_account_metadata metadata ON metadata.user_id = account.id
  LEFT JOIN establishment_resident_accounts membership ON membership.resident_user_id = account.id
  LEFT JOIN app_users establishment ON establishment.id = membership.establishment_user_id`;

function administrativeDay(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value &&
    value >= '0001-01-01' && value <= new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' }) ? value : undefined;
}

function administrativeAccount(row) {
  return {
    id: row.id, profileId: row.profile_id, registered: Boolean(row.id),
    name: row.name ?? row.profile_name, email: row.email, role: row.role,
    roomNumber: row.room_number, floor: row.floor, wing: row.wing,
    active: row.is_active, country: row.country, profileName: row.profile_name,
    createdAt: row.created_at, profileCreatedAt: row.profile_created_at, premiumStatus: row.premium_status,
    premiumActive: row.id ? hasActivePremium(row) : null,
    premiumStartedAt: null, premiumUntil: row.premium_until,
    verificationStatus: row.verification_status, verificationReviewedAt: row.verification_reviewed_at,
    isLegalGuardian: row.is_legal_guardian, guardianVerificationStatus: row.guardian_verification_status,
    guardianReviewedAt: row.guardian_reviewed_at,
    establishmentSubscriptionActive: row.establishment_subscription_active,
    establishment: row.establishment_id ? {
      id: row.establishment_id, name: row.establishment_name, subscriptionActive: row.parent_subscription_active
    } : null
  };
}

function savedPostalAddress(row) {
  const address = {
    street: row.delivery_street, postalCode: row.delivery_postal_code,
    city: row.delivery_city, country: row.delivery_country
  };
  return Object.values(address).some(Boolean) ? address : null;
}

app.get('/api/admin/accounts/:accountId/details', requireAuth, requireAdmin, async (req, res) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.accountId)) {
    return res.status(400).json({ error: 'Identifiant de compte invalide.' });
  }
  res.set('Cache-Control', 'private, no-store');
  try {
    const { rows } = await pool.query(
      `SELECT ${administrativeAccountColumns},
         account.tablet_purchase_interest, company.tablet_interest, company.tablet_quantity,
         company.name AS company_name, company.description AS company_description,
         company.address AS company_address, company.phone AS company_phone, company.email AS company_email,
         account.delivery_street, account.delivery_postal_code, account.delivery_city, account.delivery_country,
         metadata.tablet_status, to_char(metadata.tablet_received_on, 'YYYY-MM-DD') AS tablet_received_on,
         to_char(metadata.tablet_returned_on, 'YYYY-MM-DD') AS tablet_returned_on,
         to_char(metadata.tablet_ordered_on, 'YYYY-MM-DD') AS tablet_ordered_on,
         to_char(metadata.tablet_shipped_on, 'YYYY-MM-DD') AS tablet_shipped_on,
         metadata.tablet_email_sent_at, metadata.tablet_email_status, metadata.tablet_email_unconfirmed_at,
         metadata.tablet_email_revision = metadata.updated_at AS tablet_email_current,
         metadata.tablet_model, metadata.tablet_reference, metadata.updated_at
       FROM app_users account ${administrativeAccountJoins}
       LEFT JOIN establishment_profiles company ON company.user_id = account.id
       WHERE account.id = $1`, [req.params.accountId]);
    if (!rows.length) return res.status(404).json({ error: 'Compte introuvable.' });
    const { rows: relationships } = await pool.query(
      `WITH target AS (SELECT id, role, senior_id FROM app_users WHERE id = $1),
       teams AS (
         SELECT id FROM planning_organizations WHERE coordinator_user_id = $1
         UNION SELECT organization_id FROM planning_org_members WHERE user_id = $1
         UNION SELECT recipient.organization_id FROM planning_recipients recipient
           JOIN target ON target.role = 'senior' AND target.senior_id = recipient.senior_id
       ), links AS (
         SELECT link.aidant_user_id AS user_id, NULL::uuid AS profile_id,
           'caregiver' AS kind, link.linked_at, link.suspended_at, NULL::uuid AS organization_id,
           'attachment' AS date_kind
         FROM app_aidant_senior_links link JOIN target
           ON target.role = 'senior' AND target.senior_id = link.senior_profile_id
         UNION ALL
         SELECT person.id, link.senior_profile_id, 'senior', link.linked_at, link.suspended_at, NULL, 'attachment'
         FROM app_aidant_senior_links link
           LEFT JOIN app_users person ON person.senior_id = link.senior_profile_id AND person.role = 'senior'
         WHERE link.aidant_user_id = $1
         UNION ALL
         SELECT CASE WHEN membership.establishment_user_id = $1 THEN membership.resident_user_id
           ELSE membership.establishment_user_id END, NULL, 'establishment', NULL::timestamptz,
           NULL::timestamptz, NULL, 'attachment'
         FROM establishment_resident_accounts membership
         WHERE membership.establishment_user_id = $1 OR membership.resident_user_id = $1
         UNION ALL
         SELECT link.aidant_user_id, NULL, 'establishment_caregiver', link.linked_at, link.suspended_at, NULL, 'attachment'
         FROM establishment_resident_accounts membership
         JOIN app_users resident ON resident.id = membership.resident_user_id AND resident.role = 'senior'
         JOIN app_aidant_senior_links link ON link.senior_profile_id = resident.senior_id
         WHERE membership.establishment_user_id = $1
         UNION ALL
         SELECT member.user_id, NULL, 'team_member', member.created_at, NULL, member.organization_id, 'membership'
         FROM planning_org_members member JOIN teams ON teams.id = member.organization_id
         WHERE member.user_id <> $1
         UNION ALL
         SELECT organization.coordinator_user_id, NULL, 'team_member', organization.created_at,
           NULL, organization.id, 'organization'
         FROM planning_organizations organization JOIN teams ON teams.id = organization.id
         WHERE organization.coordinator_user_id <> $1 AND NOT EXISTS (
           SELECT 1 FROM planning_org_members member WHERE member.organization_id = organization.id
             AND member.user_id = organization.coordinator_user_id)
         UNION ALL
         SELECT person.id, recipient.senior_id, 'team_recipient', recipient.created_at,
           recipient.consent_revoked_at, recipient.organization_id, 'recipient'
         FROM planning_recipients recipient JOIN teams ON teams.id = recipient.organization_id
           CROSS JOIN target LEFT JOIN app_users person
             ON person.senior_id = recipient.senior_id AND person.role = 'senior'
         WHERE target.role <> 'senior' AND recipient.senior_id <> target.senior_id
       )
       SELECT ${administrativeAccountColumns}, links.kind, links.linked_at, links.suspended_at,
         links.date_kind, organization.id AS organization_id, organization.name AS organization_name
       FROM links LEFT JOIN app_users account ON account.id = links.user_id
       LEFT JOIN senior_profiles profile ON profile.id = COALESCE(links.profile_id, account.senior_id)
       LEFT JOIN app_admin_account_metadata metadata ON metadata.user_id = account.id
       LEFT JOIN establishment_resident_accounts membership ON membership.resident_user_id = account.id
       LEFT JOIN app_users establishment ON establishment.id = membership.establishment_user_id
       LEFT JOIN planning_organizations organization ON organization.id = links.organization_id
       WHERE account.id IS DISTINCT FROM $1 AND profile.id IS NOT NULL
       ORDER BY COALESCE(account.name, profile.name), account.id, profile.id, links.kind`,
      [req.params.accountId]);
    const people = new Map();
    const seen = new Map();
    for (const row of relationships) {
      const key = row.id ? `account:${row.id}` : `profile:${row.profile_id}`;
      if (!people.has(key)) {
        people.set(key, { ...administrativeAccount(row), relationships: [] });
        seen.set(key, new Set());
      }
      const link = {
        kind: row.kind, linkedAt: row.linked_at, suspendedAt: row.suspended_at,
        dateKind: row.date_kind, organizationId: row.organization_id, organizationName: row.organization_name
      };
      const signature = JSON.stringify(link);
      if (!seen.get(key).has(signature)) {
        people.get(key).relationships.push(link);
        seen.get(key).add(signature);
      }
    }
    const { rows: tabletTransactions } = await pool.query(
      `SELECT id, kind, quantity, to_char(started_on, 'YYYY-MM-DD') AS "startedOn",
         to_char(ended_on, 'YYYY-MM-DD') AS "endedOn", cancelled_at AS "cancelledAt"
       FROM app_admin_tablet_transactions WHERE user_id = $1 ORDER BY created_at DESC, id`,
      [req.params.accountId]);
    const row = rows[0];
    res.json({
      account: {
        ...administrativeAccount(row),
        company: row.role === 'establishment' ? {
          name: row.company_name, description: row.company_description, address: row.company_address,
          phone: row.company_phone, email: row.company_email
        } : null,
        tablet: {
          status: row.tablet_status ?? 'unknown', receivedOn: row.tablet_received_on,
          returnedOn: row.tablet_returned_on, model: row.tablet_model, reference: row.tablet_reference,
          orderedOn: row.tablet_ordered_on, shippedOn: row.tablet_shipped_on,
          emailSentAt: row.tablet_email_sent_at, emailStatus: row.tablet_email_status,
          emailUnconfirmedAt: row.tablet_email_unconfirmed_at,
          emailCurrent: Boolean(row.tablet_email_current),
          updatedAt: row.updated_at, purchaseInterest: row.tablet_purchase_interest,
          establishmentInterest: row.tablet_interest, quantityRequested: row.tablet_quantity
        },
        deliveryAddress: savedPostalAddress(row)
      },
      tabletTransactions,
      peopleCount: people.size, people: [...people.values()]
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger la fiche administrative.');
  }
});

app.patch('/api/admin/accounts/:accountId/administrative', requireAuth, requireAdmin, async (req, res) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.accountId)) {
    return res.status(400).json({ error: 'Identifiant de compte invalide.' });
  }
  const body = req.body;
  const text = value => value === null || value === '' ? null :
    typeof value === 'string' && value.trim().length <= 120 && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() || null : undefined;
  const date = administrativeDay;
  const country = text(body?.country);
  const model = text(body?.tabletModel);
  const reference = text(body?.tabletReference);
  const received = date(body?.tabletReceivedOn);
  const returned = date(body?.tabletReturnedOn);
  const ordered = date(body?.tabletOrderedOn);
  const shipped = date(body?.tabletShippedOn);
  if ([country, model, reference, received, returned, ordered, shipped].includes(undefined) ||
      !['unknown', 'none', 'ordered', 'shipped', 'delivered', 'returned'].includes(body?.tabletStatus) ||
      (body.tabletStatus === 'ordered' && !ordered) ||
      (body.tabletStatus === 'shipped' && !shipped) ||
      (ordered && shipped && shipped < ordered) ||
      (ordered && received && received < ordered) ||
      (shipped && received && received < shipped) ||
      (['delivered', 'returned'].includes(body.tabletStatus) && !received) ||
      (body.tabletStatus === 'returned' && (!returned || returned < received)) ||
      (body.tabletStatus !== 'returned' && returned) ||
      (['unknown', 'none', 'ordered', 'shipped'].includes(body.tabletStatus) && received) ||
      (['unknown', 'none', 'ordered'].includes(body.tabletStatus) && shipped) ||
      (['unknown', 'none'].includes(body.tabletStatus) && ordered)) {
    return res.status(400).json({ error: 'Vérifiez le pays, la tablette et les dates réelles de réception ou de retour.' });
  }
  res.set('Cache-Control', 'private, no-store');
  try {
    const result = await pool.query(
      `INSERT INTO app_admin_account_metadata
         (user_id, country, tablet_status, tablet_received_on, tablet_returned_on, tablet_model, tablet_reference, updated_by,
          tablet_ordered_on, tablet_shipped_on)
       SELECT id, $2, $3, $4, $5, $6, $7, $8, $9, $10 FROM app_users WHERE id = $1 AND is_active = TRUE
       ON CONFLICT (user_id) DO UPDATE SET country = EXCLUDED.country, tablet_status = EXCLUDED.tablet_status,
         tablet_received_on = EXCLUDED.tablet_received_on, tablet_returned_on = EXCLUDED.tablet_returned_on,
         tablet_model = EXCLUDED.tablet_model, tablet_reference = EXCLUDED.tablet_reference,
         tablet_ordered_on = EXCLUDED.tablet_ordered_on, tablet_shipped_on = EXCLUDED.tablet_shipped_on,
         updated_at = CURRENT_TIMESTAMP, updated_by = EXCLUDED.updated_by, tablet_email_unconfirmed_at = NULL
       RETURNING user_id`,
      [req.params.accountId, country, body.tabletStatus, received, returned,
        ['unknown', 'none'].includes(body.tabletStatus) ? null : model,
        ['unknown', 'none'].includes(body.tabletStatus) ? null : reference, req.authUser.id, ordered, shipped]);
    if (!result.rows.length) return res.status(404).json({ error: 'Compte actif introuvable.' });
    res.json({ success: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer la fiche administrative.');
  }
});

app.post('/api/admin/accounts/:accountId/tablet-mail', requireAuth, requireAdmin, async (req, res) => {
  if (!isValidUuid(req.params.accountId) || req.body?.confirmed !== true) {
    return res.status(400).json({ error: 'Confirmez l’envoi du suivi par e-mail.' });
  }
  if (!notificationDelivery.isConfigured().email) {
    return res.status(503).json({ error: 'Le service d’envoi des e-mails n’est pas configuré.' });
  }
  let claim;
  try {
    const { rows } = await pool.query(
      `UPDATE app_admin_account_metadata metadata SET tablet_email_pending_at = CURRENT_TIMESTAMP
       FROM app_users account WHERE metadata.user_id = account.id AND account.id = $1 AND account.is_active = TRUE
         AND account.email IS NOT NULL AND metadata.tablet_status IN ('ordered', 'shipped', 'delivered', 'returned')
         AND (metadata.tablet_email_pending_at IS NULL OR metadata.tablet_email_pending_at < CURRENT_TIMESTAMP - INTERVAL '2 minutes')
         AND metadata.tablet_email_revision IS DISTINCT FROM metadata.updated_at
       RETURNING account.email, account.name, metadata.user_id, metadata.updated_at::text AS updated_at,
         metadata.tablet_email_pending_at::text AS tablet_email_pending_at, metadata.tablet_status, metadata.tablet_model, metadata.tablet_reference,
         to_char(metadata.tablet_ordered_on, 'YYYY-MM-DD') AS ordered_on,
         to_char(metadata.tablet_shipped_on, 'YYYY-MM-DD') AS shipped_on,
         to_char(metadata.tablet_received_on, 'YYYY-MM-DD') AS received_on,
         to_char(metadata.tablet_returned_on, 'YYYY-MM-DD') AS returned_on`, [req.params.accountId]);
    if (!rows.length) return res.status(409).json({ error: 'Vérifiez l’e-mail et le suivi : aucun envoi disponible, déjà envoyé ou en cours.' });
    claim = rows[0];
    await notificationDelivery.sendTabletStatusEmail(claim.email, {
      name: claim.name, status: claim.tablet_status, model: claim.tablet_model,
      reference: claim.tablet_reference, orderedOn: claim.ordered_on, shippedOn: claim.shipped_on,
      receivedOn: claim.received_on, returnedOn: claim.returned_on,
      idempotencyKey: `tablet-${claim.user_id}-${encodeURIComponent(claim.updated_at)}`
    });
    const recorded = await pool.query(
      `UPDATE app_admin_account_metadata SET tablet_email_sent_at = CURRENT_TIMESTAMP,
         tablet_email_revision = $2, tablet_email_status = $3, tablet_email_pending_at = NULL, tablet_email_unconfirmed_at = NULL
       WHERE user_id = $1 AND tablet_email_pending_at = $4 RETURNING tablet_email_sent_at`,
      [claim.user_id, claim.updated_at, claim.tablet_status, claim.tablet_email_pending_at]);
    if (!recorded.rows.length) return res.status(409).json({ error: 'L’e-mail a été transmis mais la fiche a changé. Vérifiez le suivi avant de réessayer.' });
    res.json({ success: true, message: 'E-mail transmis au service d’envoi.',
      sentAt: recorded.rows[0].tablet_email_sent_at, status: claim.tablet_status });
  } catch (error) {
    if (claim) {
      try {
        await pool.query(`UPDATE app_admin_account_metadata SET tablet_email_pending_at = NULL,
          tablet_email_unconfirmed_at = CASE WHEN updated_at = $3 THEN CURRENT_TIMESTAMP ELSE tablet_email_unconfirmed_at END
          WHERE user_id = $1 AND tablet_email_pending_at = $2`, [claim.user_id, claim.tablet_email_pending_at, claim.updated_at]);
      } catch (cleanupError) { console.error('Validation e-mail tablette non libérée :', cleanupError); }
    }
    sendApiError(res, error, 'Impossible d’envoyer ou de confirmer le suivi. Un e-mail a pu être transmis ; vérifiez avant de réessayer.');
  }
});

app.post('/api/admin/accounts/:accountId/tablet-transactions', requireAuth, requireAdmin, async (req, res) => {
  const { id, kind, quantity, startedOn, confirmed } = req.body || {};
  if (!isValidUuid(req.params.accountId) || !isValidUuid(id) || confirmed !== true ||
      !['sale', 'rental'].includes(kind) || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000 ||
      !administrativeDay(startedOn)) {
    return res.status(400).json({ error: 'Confirmez le type, la quantité et la date réelle de cette vente ou location.' });
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO app_admin_tablet_transactions (id, user_id, kind, quantity, started_on, created_by)
       SELECT $2, id, $3, $4, $5, $6 FROM app_users WHERE id = $1 AND is_active = TRUE
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      [req.params.accountId, id, kind, quantity, startedOn, req.authUser.id]);
    if (!rows.length) {
      const existing = await pool.query(
        `SELECT id FROM app_admin_tablet_transactions WHERE id = $1 AND user_id = $2 AND kind = $3
         AND quantity = $4 AND started_on = $5 AND cancelled_at IS NULL`,
        [id, req.params.accountId, kind, quantity, startedOn]);
      if (!existing.rows.length) return res.status(409).json({ error: 'Compte actif indisponible ou enregistrement déjà utilisé.' });
    }
    res.status(rows.length ? 201 : 200).json({ id });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer cette vente ou location.');
  }
});

app.patch('/api/admin/accounts/:accountId/tablet-transactions/:transactionId', requireAuth, requireAdmin, async (req, res) => {
  const { action, endedOn, confirmed } = req.body || {};
  if (!isValidUuid(req.params.accountId) || !isValidUuid(req.params.transactionId) || confirmed !== true ||
      !['end', 'cancel'].includes(action) || (action === 'end' && !administrativeDay(endedOn))) {
    return res.status(400).json({ error: 'Confirmez la correction ou la date réelle de fin de location.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_admin_tablet_transactions transaction SET
         ended_on = CASE WHEN $3 = 'end' THEN $4::date ELSE ended_on END,
         cancelled_at = CASE WHEN $3 = 'cancel' THEN CURRENT_TIMESTAMP ELSE cancelled_at END
       FROM app_users account WHERE transaction.id = $1 AND transaction.user_id = $2
         AND account.id = transaction.user_id AND account.is_active = TRUE AND transaction.cancelled_at IS NULL
         AND ($3 = 'cancel' OR (transaction.kind = 'rental' AND transaction.ended_on IS NULL AND $4::date >= transaction.started_on))
       RETURNING transaction.id`,
      [req.params.transactionId, req.params.accountId, action, action === 'end' ? endedOn : null]);
    if (!rows.length) return res.status(409).json({ error: 'Enregistrement indisponible ou date de fin incohérente.' });
    res.json({ success: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de corriger cette vente ou location.');
  }
});

app.get('/api/admin/accounts/:accountId/verification-documents', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT document.document_type, document.content_type, document.uploaded_at
       FROM app_professional_verification_documents document
       JOIN app_users account ON account.id = document.user_id
       WHERE account.id = $1 AND account.role = 'pro'
       ORDER BY document.document_type`,
      [req.params.accountId]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({
      documents: rows.map(row => ({
        type: row.document_type,
        contentType: row.content_type,
        uploadedAt: row.uploaded_at
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les justificatifs.');
  }
});

app.get('/api/admin/accounts/:accountId/verification-documents/:documentType', requireAuth, requireAdmin, async (req, res) => {
  if (!['identity', 'kbis'].includes(req.params.documentType)) {
    return res.status(400).json({ error: 'Type de justificatif invalide.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT document.content_type, document.file_data
       FROM app_professional_verification_documents document
       JOIN app_users account ON account.id = document.user_id
       WHERE account.id = $1 AND account.role = 'pro' AND document.document_type = $2`,
      [req.params.accountId, req.params.documentType]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Justificatif introuvable.' });
    const extension = rows[0].content_type === 'application/pdf'
      ? 'pdf'
      : rows[0].content_type === 'image/png' ? 'png' : 'jpg';
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="${req.params.documentType}.${extension}"`,
      'X-Content-Type-Options': 'nosniff'
    });
    res.type(rows[0].content_type).send(rows[0].file_data);
  } catch (error) {
    sendApiError(res, error, 'Impossible de télécharger le justificatif.');
  }
});

app.get('/api/admin/accounts/:accountId/guardian-documents/:documentType', requireAuth, requireAdmin, async (req, res) => {
  if (!['identity', 'guardianship'].includes(req.params.documentType)) {
    return res.status(400).json({ error: 'Type de justificatif invalide.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT document.content_type, document.file_data
       FROM app_legal_guardian_verification_documents document
       JOIN app_users account ON account.id = document.user_id
       WHERE account.id = $1 AND account.role = 'aidant'
         AND account.is_legal_guardian = TRUE
         AND document.document_type = $2`,
      [req.params.accountId, req.params.documentType]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Justificatif introuvable.' });
    const extension = rows[0].content_type === 'application/pdf'
      ? 'pdf'
      : rows[0].content_type === 'image/png' ? 'png' : 'jpg';
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="${req.params.documentType}.${extension}"`,
      'X-Content-Type-Options': 'nosniff'
    });
    res.type(rows[0].content_type).send(rows[0].file_data);
  } catch (error) {
    sendApiError(res, error, 'Impossible de télécharger le justificatif de tutelle.');
  }
});

app.patch('/api/admin/accounts/:accountId/guardian-verification', requireAuth, requireAdmin, async (req, res) => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const { verificationStatus } = req.body || {};
  if (!uuidPattern.test(req.params.accountId) ||
      !['approved', 'rejected'].includes(verificationStatus)) {
    return res.status(400).json({ error: 'Décision de vérification invalide.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: targetRows } = await client.query(
      `SELECT id, name, guardian_verification_status
       FROM app_users
       WHERE id = $1 AND role = 'aidant' AND is_legal_guardian = TRUE
       FOR UPDATE`,
      [req.params.accountId]
    );
    if (!targetRows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Compte tuteur légal introuvable.' });
    }
    if (targetRows[0].guardian_verification_status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Seuls les dossiers de tutelle en attente peuvent être examinés.' });
    }
    if (verificationStatus === 'approved') {
      const { rows: documents } = await client.query(
        `SELECT COUNT(DISTINCT document_type)::int AS count
         FROM app_legal_guardian_verification_documents
         WHERE user_id = $1 AND document_type IN ('identity', 'guardianship')`,
        [req.params.accountId]
      );
      if (documents[0].count !== 2) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'La pièce d’identité et le justificatif de tutelle sont requis.' });
      }
    }
    const { rows } = await client.query(
      `UPDATE app_users
       SET guardian_verification_status = $2,
           guardian_reviewed_at = CURRENT_TIMESTAMP,
           guardian_reviewed_by = $3
       WHERE id = $1
       RETURNING id, guardian_verification_status`,
      [req.params.accountId, verificationStatus, req.authUser.id]
    );
    const approved = verificationStatus === 'approved';
    await insertAppNotification(
      client,
      rows[0].id,
      approved ? 'guardian_verification_approved' : 'guardian_verification_rejected',
      approved ? 'Tutelle légale vérifiée' : 'Justificatifs de tutelle à compléter',
      approved
        ? 'Vos justificatifs ont été vérifiés. L’administration peut maintenant associer des profils seniors à votre compte.'
        : 'Vos justificatifs de tutelle n’ont pas été validés. Veuillez contacter l’administration pour les compléter.',
      'guardian_verification',
      null
    );
    if (approved) {
      await client.query(
        'DELETE FROM app_legal_guardian_verification_documents WHERE user_id = $1',
        [rows[0].id]
      );
    }
    await client.query('COMMIT');
    res.json({ accountId: rows[0].id, verificationStatus: rows[0].guardian_verification_status });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer la décision sur la tutelle.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/admin/accounts/:accountId/senior-links', requireAuth, requireAdmin, async (req, res) => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const seniorUserId = req.body?.seniorUserId;
  if (!uuidPattern.test(req.params.accountId) || typeof seniorUserId !== 'string' || !uuidPattern.test(seniorUserId)) {
    return res.status(400).json({ error: 'Compte aidant ou compte senior invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: seniors } = await client.query(
      `SELECT senior_id FROM app_users WHERE id = $1 AND role = 'senior' AND is_active = TRUE`,
      [seniorUserId]
    );
    if (!seniors[0]?.senior_id) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Le profil senior est indisponible.' });
    }
    await lockScheduleParticipants(client, null, seniors[0].senior_id);
    await assertLegacyBookingsSafeForLink(client, req.params.accountId, seniors[0].senior_id);
    const { rows } = await client.query(
      `INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
       SELECT aidant.id, senior.senior_id, $3
       FROM app_users aidant
       JOIN app_users senior ON senior.id = $2 AND senior.role = 'senior' AND senior.is_active = TRUE
       WHERE aidant.id = $1
         AND aidant.role = 'aidant'
         AND aidant.is_active = TRUE
         AND aidant.is_legal_guardian = TRUE
         AND aidant.guardian_verification_status = 'approved'
       ON CONFLICT (aidant_user_id, senior_profile_id) DO NOTHING
       RETURNING senior_profile_id`,
      [req.params.accountId, seniorUserId, req.authUser.id]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Seuls les tuteurs légaux vérifiés peuvent être associés par l’administration ; les autres aidants doivent obtenir l’accord du senior.' });
    }
    await client.query('COMMIT');
    res.status(201).json({ seniorProfileId: rows[0].senior_profile_id });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’associer ce profil senior.');
  } finally {
    if (client) client.release();
  }
});

app.delete('/api/admin/accounts/:accountId/senior-links/:seniorProfileId', requireAuth, requireAdmin, async (req, res) => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(req.params.accountId) || !uuidPattern.test(req.params.seniorProfileId)) {
    return res.status(400).json({ error: 'Compte aidant ou profil senior invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await lockScheduleParticipants(client, null, req.params.seniorProfileId);
    const { rowCount } = await client.query(
      `DELETE FROM app_aidant_senior_links
       WHERE aidant_user_id = $1 AND senior_profile_id = $2 AND suspended_at IS NULL`,
      [req.params.accountId, req.params.seniorProfileId]
    );
    if (!rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Association introuvable ou suspendue en attente de confirmation du senior.' });
    }
    await client.query(
      `UPDATE app_aidant_unlink_requests request
       SET status = 'completed', resolved_at = CURRENT_TIMESTAMP
       FROM app_users senior
       WHERE request.aidant_user_id = $1 AND request.senior_user_id = senior.id
         AND senior.senior_id = $2 AND request.status = 'pending'
         AND request.requested_by = 'aidant'`,
      [req.params.accountId, req.params.seniorProfileId]
    );
    await client.query('COMMIT');
    res.json({ removed: true });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de retirer cette association.');
  } finally {
    if (client) client.release();
  }
});

app.patch('/api/admin/accounts/:accountId/verification', requireAuth, requireAdmin, async (req, res) => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const { verificationStatus } = req.body || {};
  if (!uuidPattern.test(req.params.accountId) ||
      !['approved', 'rejected'].includes(verificationStatus)) {
    return res.status(400).json({ error: 'Décision de vérification invalide.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: targetRows } = await client.query(
      `SELECT id, name, role, verification_status, (account_photo IS NOT NULL) AS has_account_photo
       FROM app_users WHERE id = $1 FOR UPDATE`,
      [req.params.accountId]
    );
    if (!targetRows[0] || targetRows[0].role !== 'pro') {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Compte intervenant introuvable.' });
    }
    if (targetRows[0].verification_status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Seuls les dossiers en attente peuvent être examinés.' });
    }
    if (verificationStatus === 'approved') {
      if (!targetRows[0].has_account_photo) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Une photo de profil est requise avant validation.' });
      }
      const { rows: documents } = await client.query(
        `SELECT COUNT(DISTINCT document_type)::int AS count
         FROM app_professional_verification_documents
         WHERE user_id = $1 AND document_type IN ('identity', 'kbis')`,
        [req.params.accountId]
      );
      if (documents[0].count !== 2) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'La pièce d’identité et le Kbis sont requis avant validation.' });
      }
    }
    const { rows } = await client.query(
      `UPDATE app_users
       SET verification_status = $2,
           verification_reviewed_at = CURRENT_TIMESTAMP,
           verification_reviewed_by = $3,
           verification_rejection_reason = NULL
       WHERE id = $1
       RETURNING id, verification_status`,
      [req.params.accountId, verificationStatus, req.authUser.id]
    );
    const approved = verificationStatus === 'approved';
    await insertAppNotification(
      client,
      rows[0].id,
      approved ? 'professional_verification_approved' : 'professional_verification_rejected',
      approved ? 'Dossier intervenant validé' : 'Dossier intervenant à compléter',
      approved
        ? 'Votre dossier a été validé. Vous pouvez maintenant accéder à votre espace intervenant.'
        : 'Votre dossier n’a pas été validé. Veuillez vous reconnecter et compléter vos justificatifs.',
      'professional_verification',
      null
    );
    await client.query(
      'DELETE FROM app_professional_verification_documents WHERE user_id = $1',
      [rows[0].id]
    );
    await client.query('COMMIT');
    res.json({ accountId: rows[0].id, verificationStatus: rows[0].verification_status });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer la décision de vérification.');
  } finally {
    if (client) client.release();
  }
});

app.patch('/api/admin/accounts/:accountId', requireAuth, requireAdmin, async (req, res) => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(req.params.accountId)) {
    return res.status(400).json({ error: 'Identifiant de compte invalide.' });
  }
  if (typeof req.body?.active !== 'boolean') {
    return res.status(400).json({ error: 'Indiquez si le compte doit être actif.' });
  }
  if (!req.body.active && req.params.accountId === req.authUser.id) {
    return res.status(409).json({ error: 'Vous ne pouvez pas suspendre votre propre compte.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: targetAccounts } = await client.query(
      'SELECT email FROM app_users WHERE id = $1 FOR UPDATE',
      [req.params.accountId]
    );
    if (!targetAccounts[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Compte introuvable.' });
    }
    if (req.body.active) {
      const { rows: closureRequests } = await client.query(
        `SELECT id
         FROM app_account_closure_requests
         WHERE user_id = $1
         LIMIT 1`,
        [req.params.accountId]
      );
      if (closureRequests.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'Ce compte a demandé sa clôture et ne peut pas être réactivé depuis cet écran.'
        });
      }
    }
    if (!req.body.active) {
      if (targetAccounts[0] && typeof targetAccounts[0].email === 'string' && adminEmails.has(targetAccounts[0].email.toLowerCase())) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Un compte administrateur ne peut pas être suspendu depuis cet écran.' });
      }
    }
    const { rows } = await client.query(
      `UPDATE app_users
       SET is_active = $2
       WHERE id = $1
       RETURNING id, is_active`,
      [req.params.accountId, req.body.active]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Compte introuvable.' });
    }
    if (!rows[0].is_active) {
      await client.query('DELETE FROM app_sessions WHERE user_id = $1', [rows[0].id]);
    }
    await client.query('COMMIT');
    res.json({ accountId: rows[0].id, active: rows[0].is_active });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de modifier ce compte.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/admin/accounts/:accountId/closure', requireAuth, requireAdmin, async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!isValidUuid(req.params.accountId) || req.body?.confirmed !== true ||
      reason.length < 20 || reason.length > 500) {
    return res.status(400).json({ error: 'Confirmez la clôture et indiquez son motif (20 à 500 caractères).' });
  }
  try {
    const result = await authService.requestAccountClosure(req.params.accountId, null, {
      actorId: req.authUser.id, adminEmails, reason
    });
    res.status(201).json({ ...result, message: 'Compte désactivé et clôture à examiner. La suppression complète nécessite un traitement administratif.' });
  } catch (error) {
    sendApiError(res, error, 'Impossible de lancer la clôture.');
  }
});

app.post('/api/admin/accounts', requireAuth, requireAdmin, async (req, res) => {
  if (req.body?.confirmed !== true) {
    return res.status(400).json({ error: 'Confirmez l’accord de la personne avant de créer son compte.' });
  }
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (adminEmails.has(email)) {
    return res.status(409).json({ error: 'Un compte administrateur ne peut pas être créé depuis cet écran.' });
  }
  if (!notificationDelivery.isConfigured().email) {
    return res.status(503).json({ error: 'L’envoi d’e-mails doit être configuré pour créer un compte.' });
  }
  let appUrl;
  try {
    appUrl = new URL(process.env.PUBLIC_APP_URL || 'https://generation-liaison.onrender.com');
    if (appUrl.protocol !== 'https:' || appUrl.username || appUrl.password) throw new Error('URL publique invalide.');
  } catch (error) {
    return sendApiError(res, error, 'Impossible de préparer le lien d’activation.');
  }
  try {
    const account = await authService.createAdministrativeAccount(req.authUser.id, req.body);
    try {
      const token = await authService.createPasswordReset(email);
      if (!token) throw new Error('Lien d’activation indisponible.');
      const link = new URL('/reset-password.html', appUrl);
      link.hash = token;
      await notificationDelivery.sendAdministrativeActivation(email, link.toString());
      res.set('Cache-Control', 'no-store').status(201).json({ ...account, activationEmailSent: true });
    } catch (error) {
      console.error('Échec de l’envoi du lien d’activation :', error.message);
      res.set('Cache-Control', 'no-store').status(201).json({ ...account, activationEmailSent: false });
    }
  } catch (error) {
    sendApiError(res, error, 'Impossible de créer le compte.');
  }
});

app.post('/api/admin/account-invitations', requireAuth, requireAdmin, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const role = req.body?.role;
  if (role !== undefined && role !== 'establishment') {
    return res.status(400).json({ error: 'Type d’invitation invalide.' });
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Saisissez une adresse e-mail valide.' });
  }
  if (!notificationDelivery.isConfigured().email) {
    return res.status(503).json({ error: 'L’envoi d’e-mails n’est pas configuré.' });
  }
  try {
    const appUrl = new URL(process.env.PUBLIC_APP_URL || 'https://generation-liaison.onrender.com');
    if (appUrl.protocol !== 'https:' || appUrl.username || appUrl.password) {
      throw new Error('PUBLIC_APP_URL doit être une URL HTTPS valide.');
    }
    const registrationUrl = new URL('/app-mobile.html', appUrl);
    if (role === 'establishment') registrationUrl.hash = 'inscription';
    await notificationDelivery.sendRegistrationInvitation(email, registrationUrl.toString(), role);
    res.status(202).json({ message: 'Invitation transmise. La personne devra créer son compte elle-même.' });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’envoyer l’invitation.');
  }
});

app.patch('/api/admin/accounts/:accountId/premium', requireAuth, requireAdmin, async (req, res) => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(req.params.accountId)) {
    return res.status(400).json({ error: 'Identifiant de compte invalide.' });
  }
  const status = req.body?.status;
  if (!['active', 'trial', 'inactive'].includes(status)) {
    return res.status(400).json({ error: 'Choisissez un abonnement actif, un essai ou aucun abonnement.' });
  }
  let until = null;
  if (status !== 'inactive' && req.body.until) {
    until = new Date(req.body.until);
    if (Number.isNaN(until.getTime()) || until.getTime() <= Date.now()) {
      return res.status(400).json({ error: 'La date de fin doit être dans le futur.' });
    }
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_users
       SET premium_status = $2, premium_until = $3
       WHERE id = $1
       RETURNING id, premium_status, premium_until`,
      [req.params.accountId, status, until]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Compte introuvable.' });
    res.json({
      accountId: rows[0].id,
      premiumStatus: rows[0].premium_status,
      premiumUntil: rows[0].premium_until,
      premiumActive: hasActivePremium(rows[0])
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier l’abonnement.');
  }
});

app.get('/api/admin/account-closure-requests', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT request.id, request.status, request.requested_at,
              request.requested_at + INTERVAL '30 days' AS due_at,
              request.updated_at, request.ai_reviewed_at,
              request.ai_review_summary, request.ai_review_inventory,
              request.initiated_by, request.initiation_reason,
              account.name, account.email, account.role, account.premium_status
       FROM app_account_closure_requests request
       JOIN app_users account ON account.id = request.user_id
       WHERE request.status IN ('pending', 'processing')
       ORDER BY request.requested_at ASC
       LIMIT 200`
    );
    res.json({
      requests: rows.map(row => ({
        id: row.id,
        status: row.status,
        requestedAt: row.requested_at,
        dueAt: row.due_at,
        updatedAt: row.updated_at,
        aiReviewedAt: row.ai_reviewed_at,
        aiReviewSummary: row.ai_review_summary,
        aiReviewInventory: row.ai_review_inventory,
        initiatedBy: row.initiated_by,
        initiationReason: row.initiation_reason,
        name: row.name,
        email: row.email,
        role: row.role,
        premiumStatus: row.premium_status
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les demandes de clôture.');
  }
});

app.post('/api/admin/account-closure-requests/:requestId/ai-review', requireAuth, requireAdmin, async (req, res) => {
  if (!isValidUuid(req.params.requestId)) {
    return res.status(400).json({ error: 'Identifiant de demande invalide.' });
  }
  if (!isAiProviderConfigured()) {
    return res.status(503).json({
      error: 'L’analyse IA des demandes de clôture n’est pas configurée par l’équipe.'
    });
  }

  try {
    await authService.ensureSchema();
    const { rows } = await pool.query(
      `WITH target AS (
         SELECT request.id, request.status, account.id AS user_id, account.senior_id,
                account.role, account.premium_status, account.premium_until, account.terms_accepted_at
         FROM app_account_closure_requests request
         JOIN app_users account ON account.id = request.user_id
         WHERE request.id = $1
       ),
       recipient_scope AS (
         SELECT recipient.id, recipient.organization_id
         FROM planning_recipients recipient
         JOIN target ON recipient.senior_id = target.senior_id OR recipient.created_by = target.user_id
       ),
       organization_scope AS (
         SELECT organization.id
         FROM planning_organizations organization
         JOIN target ON organization.coordinator_user_id = target.user_id
         UNION
         SELECT membership.organization_id
         FROM planning_org_members membership
         JOIN target ON membership.user_id = target.user_id
         UNION
         SELECT organization_id FROM recipient_scope
       ),
       related_recipient_scope AS (
         SELECT id, organization_id FROM recipient_scope
         UNION
         SELECT recipient.id, recipient.organization_id
         FROM planning_recipients recipient
         JOIN organization_scope ON organization_scope.id = recipient.organization_id
       ),
       partner_scope AS (
         SELECT partner.id
         FROM planning_service_partners partner
         JOIN target ON partner.user_id = target.user_id
         UNION
         SELECT partner.id
         FROM planning_service_partners partner
         JOIN organization_scope ON organization_scope.id = partner.organization_id
       ),
       visit_scope AS (
         SELECT visit.id, visit.recipient_id, visit.organization_id
         FROM planning_visits visit
         JOIN target ON visit.assigned_user_id = target.user_id OR visit.created_by = target.user_id
         UNION
         SELECT visit.id, visit.recipient_id, visit.organization_id
         FROM planning_visits visit
         JOIN related_recipient_scope ON related_recipient_scope.id = visit.recipient_id
         UNION
         SELECT visit.id, visit.recipient_id, visit.organization_id
         FROM planning_visits visit
         JOIN organization_scope ON organization_scope.id = visit.organization_id
       )
       SELECT target.status, target.role, target.premium_status, target.premium_until,
         CASE WHEN target.terms_accepted_at IS NULL THEN 0 ELSE 1 END AS account_compliance_records,
         (SELECT count(*) FROM app_professional_verification_documents item
          WHERE item.user_id = target.user_id) AS professional_documents,
         (SELECT count(*) FROM app_notifications item
          WHERE item.user_id = target.user_id) AS notifications,
         (SELECT count(*) FROM app_private_messages item
          WHERE item.sender_id = target.user_id OR item.recipient_id = target.user_id)
         + (SELECT count(*) FROM app_safety_messages item
          WHERE item.senior_user_id = target.user_id OR item.recipient_id = target.user_id) AS private_messages,
         (SELECT count(*) FROM app_notification_deliveries item
          WHERE item.user_id = target.user_id) AS notification_deliveries,
         (SELECT count(*) FROM app_push_subscriptions item
          WHERE item.user_id = target.user_id) AS push_subscriptions,
         (SELECT count(*) FROM app_directory_bookings item
          WHERE item.requester_user_id = target.user_id OR item.professional_user_id = target.user_id) AS directory_bookings,
         (SELECT count(*) FROM planning_organizations item
          WHERE item.id IN (SELECT id FROM organization_scope)) AS organizations,
         (SELECT count(*) FROM planning_org_members item
          WHERE item.user_id = target.user_id OR item.organization_id IN (SELECT id FROM organization_scope)) AS team_memberships,
         (SELECT count(*) FROM partner_scope) AS service_partners,
         (SELECT count(*) FROM app_logs item
          WHERE item.senior_id = target.senior_id) AS liaison_logs,
         (SELECT count(*) FROM app_shared_tasks item
          WHERE (target.role = 'senior' AND item.senior_id = target.senior_id)
             OR item.assignee_user_id = target.user_id
             OR (target.role = 'aidant' AND EXISTS (
               SELECT 1 FROM app_aidant_senior_links link
               WHERE link.aidant_user_id = target.user_id AND link.senior_profile_id = item.senior_id
             ))) AS shared_tasks,
         (SELECT count(*) FROM app_shared_directory item
          WHERE (target.role = 'senior' AND item.senior_id = target.senior_id)
             OR item.professional_user_id = target.user_id
             OR (target.role = 'aidant' AND EXISTS (
               SELECT 1 FROM app_aidant_senior_links link
               WHERE link.aidant_user_id = target.user_id AND link.senior_profile_id = item.senior_id
             ))) AS shared_directory,
         (SELECT count(*) FROM related_recipient_scope) AS planning_recipients,
         (SELECT count(*) FROM planning_recipient_notes item
          WHERE item.recipient_id IN (SELECT id FROM related_recipient_scope)) AS shared_notes,
         (SELECT count(*) FROM visit_scope) AS care_visits,
         (SELECT count(*) FROM planning_service_bookings item
          WHERE item.created_by = target.user_id OR item.recipient_id IN (SELECT id FROM related_recipient_scope)
             OR item.partner_id IN (SELECT id FROM partner_scope)
             OR item.organization_id IN (SELECT id FROM organization_scope)) AS service_bookings,
         (SELECT count(*) FROM planning_visit_events item
          WHERE item.user_id = target.user_id OR item.visit_id IN (SELECT id FROM visit_scope)
             OR item.recipient_id IN (SELECT id FROM related_recipient_scope)
             OR item.organization_id IN (SELECT id FROM organization_scope)) AS visit_events,
         (SELECT count(*) FROM planning_visit_evaluations item
          WHERE item.rated_by = target.user_id OR item.recipient_id IN (SELECT id FROM related_recipient_scope)) AS visit_evaluations,
         (SELECT count(*) FROM planning_access_audit item
          WHERE item.user_id = target.user_id OR item.recipient_id IN (SELECT id FROM related_recipient_scope)
             OR item.organization_id IN (SELECT id FROM organization_scope)) AS planning_access_audits,
         (SELECT count(*) FROM app_ai_conversations conversation
          JOIN app_ai_messages message ON message.conversation_id = conversation.id
          WHERE conversation.user_id = target.user_id) AS ai_messages,
         (SELECT count(*) FROM app_wellbeing_checkins item
          WHERE item.user_id = target.user_id) AS wellbeing_checkins,
         (SELECT count(*) FROM app_wellbeing_checkin_shares share
          JOIN app_wellbeing_checkins checkin ON checkin.id = share.checkin_id
          WHERE share.recipient_user_id = target.user_id
             OR checkin.user_id = target.user_id) AS wellbeing_checkin_shares
       FROM target`,
      [req.params.requestId]
    );
    const account = rows[0];
    if (!account) {
      return res.status(404).json({ error: 'Demande de clôture introuvable.' });
    }
    if (!['pending', 'processing'].includes(account.status)) {
      return res.status(409).json({ error: 'Cette demande n’est plus en cours de traitement.' });
    }

    const inventory = Object.fromEntries([
      ['professionalDocuments', account.professional_documents],
      ['notifications', account.notifications],
      ['privateMessages', account.private_messages],
      ['notificationDeliveries', account.notification_deliveries],
      ['pushSubscriptions', account.push_subscriptions],
      ['directoryBookings', account.directory_bookings],
      ['accountComplianceRecords', account.account_compliance_records],
      ['organizations', account.organizations],
      ['teamMemberships', account.team_memberships],
      ['servicePartners', account.service_partners],
      ['liaisonLogs', account.liaison_logs],
      ['sharedTasks', account.shared_tasks],
      ['sharedDirectory', account.shared_directory],
      ['planningRecipients', account.planning_recipients],
      ['sharedNotes', account.shared_notes],
      ['careVisits', account.care_visits],
      ['serviceBookings', account.service_bookings],
      ['visitEvents', account.visit_events],
      ['visitEvaluations', account.visit_evaluations],
      ['planningAccessAudits', account.planning_access_audits],
      ['aiMessages', account.ai_messages],
      ['wellbeingCheckins', account.wellbeing_checkins],
      ['wellbeingCheckinShares', account.wellbeing_checkin_shares]
    ].map(([key, value]) => [key, Number(value)]));
    const premiumUntil = account.premium_until ? new Date(account.premium_until) : null;
    const accountTier = ['active', 'trial'].includes(account.premium_status) &&
      (!premiumUntil || premiumUntil.getTime() > Date.now())
      ? 'premium_or_trial'
      : 'free_or_inactive';
    const summary = await reviewAccountClosure({
      accountRole: account.role,
      accountTier,
      inventory,
      apiKey: process.env.AI_API_KEY,
      model: process.env.AI_MODEL
    });

    const { rows: updated } = await pool.query(
      `UPDATE app_account_closure_requests
       SET ai_reviewed_at = CURRENT_TIMESTAMP,
           ai_review_summary = $2::jsonb,
           ai_review_inventory = $3::jsonb,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status IN ('pending', 'processing')
       RETURNING ai_reviewed_at`,
      [req.params.requestId, JSON.stringify(summary), JSON.stringify(inventory)]
    );
    if (!updated[0]) {
      return res.status(409).json({
        error: 'La demande a changé de statut pendant l’analyse. Actualisez la liste avant de continuer.'
      });
    }
    res.json({
      reviewedAt: updated[0].ai_reviewed_at,
      summary,
      inventory,
      accountTier
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de préparer l’analyse IA de cette demande.');
  }
});

app.patch('/api/admin/account-closure-requests/:requestId', requireAuth, requireAdmin, async (req, res) => {
  if (!isValidUuid(req.params.requestId)) {
    return res.status(400).json({ error: 'Identifiant de demande invalide.' });
  }
  const { status, resolutionNote } = req.body || {};
  if (!['processing', 'completed'].includes(status)) {
    return res.status(400).json({ error: 'Statut de traitement invalide.' });
  }
  if (status === 'completed' &&
      (typeof resolutionNote !== 'string' || resolutionNote.trim().length < 20 ||
       resolutionNote.trim().length > 1000)) {
    return res.status(400).json({
      error: 'Décrivez le traitement et les éventuelles données conservées (20 à 1000 caractères).'
    });
  }

  try {
    const previousStatus = status === 'processing' ? 'pending' : 'processing';
    const { rows } = await pool.query(
      `UPDATE app_account_closure_requests
       SET status = $2,
           updated_at = CURRENT_TIMESTAMP,
           handled_at = CASE WHEN $2 = 'completed' THEN CURRENT_TIMESTAMP ELSE NULL END,
           handled_by = CASE WHEN $2 = 'completed' THEN $3 ELSE NULL END,
           resolution_note = CASE WHEN $2 = 'completed' THEN $4 ELSE NULL END
       WHERE id = $1 AND status = $5
         AND ($2 != 'completed' OR ai_reviewed_at IS NOT NULL)
       RETURNING id, status`,
      [
        req.params.requestId,
        status,
        req.authUser.id,
        status === 'completed' ? resolutionNote.trim() : null,
        previousStatus
      ]
    );
    if (!rows[0]) {
      const { rows: closureRequests } = await pool.query(
        `SELECT status, ai_reviewed_at
         FROM app_account_closure_requests
         WHERE id = $1`,
        [req.params.requestId]
      );
      if (status === 'completed' && closureRequests[0] &&
          closureRequests[0].status === 'processing' && !closureRequests[0].ai_reviewed_at) {
        return res.status(409).json({
          error: 'L’analyse IA doit être effectuée et examinée par un administrateur avant de clôturer la demande.'
        });
      }
      return res.status(409).json({
        error: 'La demande a déjà changé de statut. Actualisez la liste avant de réessayer.'
      });
    }
    res.json({ requestId: rows[0].id, status: rows[0].status });
  } catch (error) {
    sendApiError(res, error, 'Impossible de mettre à jour la demande de clôture.');
  }
});

app.post('/api/admin/care-visits', requireAuth, requireAdmin, async (req, res) => {
  const { recipientId, organizationId, assignedUserId, scheduledAt, durationMinutes, visitType } = req.body || {};
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof recipientId !== 'string' || !uuidPattern.test(recipientId) ||
      typeof organizationId !== 'string' || !uuidPattern.test(organizationId) ||
      typeof assignedUserId !== 'string' || !uuidPattern.test(assignedUserId)) {
    return res.status(400).json({ error: 'Sélectionnez une personne et un intervenant valides.' });
  }
  if (typeof scheduledAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(scheduledAt) ||
      !Number.isFinite(Date.parse(scheduledAt)) || Date.parse(scheduledAt) <= Date.now()) {
    return res.status(400).json({ error: 'Choisissez une date future avec son fuseau horaire.' });
  }
  if (!Number.isInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > 480) {
    return res.status(400).json({ error: 'La durée doit être comprise entre 15 minutes et 8 heures.' });
  }

  let client;
  try {
    const type = requiredText(visitType, 120, 'type de rendez-vous');
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `WITH inserted AS (
         INSERT INTO planning_visits
           (id, organization_id, recipient_id, assigned_user_id, scheduled_at,
            duration_minutes, visit_type, created_by, acceptance_status)
         SELECT $1, recipient.organization_id, recipient.id, member.user_id, $5,
                $6, $7, $8, 'pending'
         FROM planning_recipients recipient
         JOIN planning_org_members member
           ON member.organization_id = recipient.organization_id
          AND member.user_id = $4
          AND member.role = 'professional'
         JOIN app_users account
           ON account.id = member.user_id
          AND account.is_active = TRUE AND account.verification_status = 'approved'
         WHERE recipient.id = $2
           AND recipient.organization_id = $3
           AND recipient.consent_at IS NOT NULL
           AND recipient.consent_revoked_at IS NULL
         RETURNING id, recipient_id, assigned_user_id
       )
       SELECT inserted.id, inserted.assigned_user_id, recipient.name AS recipient_name
       FROM inserted
       JOIN planning_recipients recipient ON recipient.id = inserted.recipient_id`,
      [
        randomUUID(),
        recipientId,
        organizationId,
        assignedUserId,
        scheduledAt,
        durationMinutes,
        type,
        req.authUser.id
      ]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Vérifiez que la personne a autorisé le partage et que l’intervenant appartient à son équipe.' });
    }
    await insertAppNotification(
      client,
      rows[0].assigned_user_id,
      'care_visit_invite',
      'Demande de rendez-vous à accepter',
      `Une visite « ${type} » pour ${rows[0].recipient_name} est proposée le ${new Date(scheduledAt).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })} (heure de Paris). Acceptez-la pour l’ajouter aux agendas.`,
      'care_visit',
      rows[0].id
    );
    await client.query('COMMIT');
    res.status(201).json({ visitId: rows[0].id, acceptanceStatus: 'pending' });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de planifier ce rendez-vous.');
  } finally {
    if (client) client.release();
  }
});

app.patch('/api/admin/care-visits/:visitId', requireAuth, requireAdmin, async (req, res) => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(req.params.visitId)) {
    return res.status(400).json({ error: 'Identifiant de rendez-vous invalide.' });
  }
  const { scheduledAt, assignedUserId, expectedVisit } = req.body || {};
  if (scheduledAt === undefined && assignedUserId === undefined) {
    return res.status(400).json({ error: 'Indiquez le nouvel horaire ou l’intervenant.' });
  }
  if (scheduledAt !== undefined &&
      (typeof scheduledAt !== 'string' ||
       !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(scheduledAt) ||
       !Number.isFinite(Date.parse(scheduledAt)) || Date.parse(scheduledAt) <= Date.now())) {
    return res.status(400).json({ error: 'Choisissez une date future avec son fuseau horaire.' });
  }
  if (assignedUserId !== undefined &&
      (typeof assignedUserId !== 'string' || !uuidPattern.test(assignedUserId))) {
    return res.status(400).json({ error: 'Sélectionnez un intervenant valide.' });
  }
  if (expectedVisit !== undefined &&
      (!expectedVisit || typeof expectedVisit !== 'object' || Array.isArray(expectedVisit) ||
       typeof expectedVisit.scheduledAt !== 'string' ||
       !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(expectedVisit.scheduledAt) ||
       !Number.isFinite(Date.parse(expectedVisit.scheduledAt)) ||
       typeof expectedVisit.assignedUserId !== 'string' || !uuidPattern.test(expectedVisit.assignedUserId) ||
       !['pending', 'accepted', 'declined', 'cancelled'].includes(expectedVisit.acceptanceStatus))) {
    return res.status(400).json({ error: 'Les données attendues du rendez-vous sont invalides.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: currentRows } = await client.query(
      `SELECT visit.id, visit.organization_id, visit.recipient_id, visit.assigned_user_id, visit.scheduled_at, visit.acceptance_status,
              visit.visit_type, recipient.name AS recipient_name, recipient.senior_id,
              senior_account.id AS senior_user_id,
              organization.coordinator_user_id
       FROM planning_visits visit
       JOIN planning_recipients recipient
         ON recipient.id = visit.recipient_id
        AND recipient.organization_id = visit.organization_id
       LEFT JOIN app_users senior_account ON senior_account.senior_id = recipient.senior_id
       JOIN planning_organizations organization ON organization.id = visit.organization_id
       WHERE visit.id = $1
         AND recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
         AND visit.status = 'scheduled'
         AND visit.acceptance_status <> 'cancelled'
       FOR UPDATE OF visit, recipient`,
      [req.params.visitId]
    );
    const currentVisit = currentRows[0];
    if (!currentVisit) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Rendez-vous introuvable, terminé ou non modifiable.' });
    }
    if (expectedVisit &&
        (Date.parse(expectedVisit.scheduledAt) !== new Date(currentVisit.scheduled_at).getTime() ||
         expectedVisit.assignedUserId.toLowerCase() !== currentVisit.assigned_user_id.toLowerCase() ||
         expectedVisit.acceptanceStatus !== currentVisit.acceptance_status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Le rendez-vous a changé. Actualisez la liste avant de réessayer.' });
    }
    const targetUserId = assignedUserId ?? currentVisit.assigned_user_id;
    const { rows: members } = await client.query(
      `SELECT user_account.id
       FROM planning_org_members member
       JOIN app_users user_account ON user_account.id = member.user_id
       WHERE member.organization_id = $1
         AND member.user_id = $2
         AND member.role = 'professional'
         AND user_account.is_active = TRUE
         AND user_account.verification_status = 'approved'`,
      [currentVisit.organization_id, targetUserId]
    );
    if (!members[0]) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'L’intervenant doit être actif et membre de la même équipe.' });
    }
    if (['accepted', 'pending'].includes(currentVisit.acceptance_status) &&
        targetUserId.toLowerCase() === currentVisit.assigned_user_id.toLowerCase() &&
        (scheduledAt === undefined || Date.parse(scheduledAt) === new Date(currentVisit.scheduled_at).getTime())) {
      await client.query('COMMIT');
      return res.json({ visitId: currentVisit.id, updated: false, acceptanceStatus: currentVisit.acceptance_status });
    }
    await client.query(
      `UPDATE planning_visits
       SET scheduled_at = COALESCE($2::timestamptz, scheduled_at),
           assigned_user_id = $3,
           acceptance_status = 'pending'
       WHERE id = $1`,
      [currentVisit.id, scheduledAt ?? null, targetUserId]
    );
    await client.query(
      `DELETE FROM app_notifications
       WHERE entity_type = 'care_visit'
         AND entity_id = $1
         AND notification_type = 'care_visit_invite'`,
      [currentVisit.id]
    );
    await client.query(
      `DELETE FROM app_notifications
       WHERE entity_type = 'care_visit'
         AND entity_id = $1
         AND user_id = $2
         AND notification_type = 'care_visit_changed'
         AND title = 'Rendez-vous réaffecté'`,
      [currentVisit.id, targetUserId]
    );
    await insertAppNotification(
      client,
      targetUserId,
      'care_visit_invite',
      'Demande de rendez-vous à accepter',
      `Une visite « ${currentVisit.visit_type} » pour ${currentVisit.recipient_name} est proposée le ${new Date(scheduledAt || currentVisit.scheduled_at).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })} (heure de Paris). Acceptez-la pour l’ajouter aux agendas.`,
      'care_visit',
      currentVisit.id
    );
    const notificationTargets = new Set([
      currentVisit.senior_user_id,
      currentVisit.coordinator_user_id,
      currentVisit.assigned_user_id
    ]);
    notificationTargets.delete(null);
    notificationTargets.delete(targetUserId);
    for (const userId of notificationTargets) {
      await insertAppNotification(
        client,
        userId,
        'care_visit_changed',
        userId === currentVisit.assigned_user_id
          ? 'Rendez-vous réaffecté'
          : 'Rendez-vous modifié, en attente d’acceptation',
        userId === currentVisit.assigned_user_id
          ? `La visite « ${currentVisit.visit_type} » pour ${currentVisit.recipient_name} ne vous est plus affectée.`
          : `La visite « ${currentVisit.visit_type} » pour ${currentVisit.recipient_name} a été modifiée et attend l’accord de l’intervenant.`,
        'care_visit',
        currentVisit.id
      );
    }
    await client.query('COMMIT');
    res.json({ visitId: currentVisit.id, updated: true, acceptanceStatus: 'pending' });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de modifier ce rendez-vous.');
  } finally {
    if (client) client.release();
  }
});

app.patch('/api/admin/service-partners/:partnerId', requireAuth, requireAdmin, async (req, res) => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(req.params.partnerId)) {
    return res.status(400).json({ error: 'Identifiant partenaire invalide.' });
  }
  const { active, billingModel } = req.body || {};
  if (active !== undefined && typeof active !== 'boolean') {
    return res.status(400).json({ error: 'Le statut actif doit être vrai ou faux.' });
  }
  if (billingModel !== undefined && !['subscription', 'per_completed_booking'].includes(billingModel)) {
    return res.status(400).json({ error: 'Choisissez un mode de rémunération valide.' });
  }
  if (active === undefined && billingModel === undefined) {
    return res.status(400).json({ error: 'Indiquez le statut ou le mode de rémunération à modifier.' });
  }

  try {
    const { rows } = await pool.query(
      `UPDATE planning_service_partners
       SET active = COALESCE($2, active),
           billing_model = COALESCE($3, billing_model)
       WHERE id = $1
       RETURNING id, active, billing_model`,
      [req.params.partnerId, active ?? null, billingModel ?? null]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'Partenaire introuvable.' });
    }
    res.json({ partnerId: rows[0].id, active: rows[0].active, billingModel: rows[0].billing_model });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier ce partenaire.');
  }
});

app.patch('/api/admin/service-bookings/:bookingId', requireAuth, requireAdmin, async (req, res) => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(req.params.bookingId)) {
    return res.status(400).json({ error: 'Identifiant de rendez-vous invalide.' });
  }
  const { status, expectedStatus } = req.body || {};
  if (!['confirmed', 'completed', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Choisissez un statut de rendez-vous valide.' });
  }
  if (expectedStatus !== undefined && !['requested', 'confirmed'].includes(expectedStatus)) {
    return res.status(400).json({ error: 'Le statut attendu du rendez-vous est invalide.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT booking.id, booking.status, booking.organization_id, booking.recipient_id, booking.requested_at,
              booking.created_by, partner.user_id, partner.display_name,
              recipient.senior_id, recipient.name AS recipient_name,
              senior_account.id AS senior_user_id,
              organization.coordinator_user_id
       FROM planning_service_bookings booking
       JOIN planning_service_partners partner
         ON partner.id = booking.partner_id
        AND partner.organization_id = booking.organization_id
       JOIN planning_recipients recipient
         ON recipient.id = booking.recipient_id
        AND recipient.organization_id = booking.organization_id
       LEFT JOIN app_users senior_account ON senior_account.senior_id = recipient.senior_id
       JOIN planning_organizations organization ON organization.id = booking.organization_id
       WHERE booking.id = $1
         AND recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
       FOR UPDATE OF booking`,
      [req.params.bookingId]
    );
    const booking = rows[0];
    if (!booking) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Rendez-vous introuvable.' });
    }
    if (expectedStatus !== undefined && booking.status !== expectedStatus) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Le statut du rendez-vous a changé. Actualisez la liste avant de réessayer.' });
    }
    const allowed =
      (status === 'confirmed' && booking.status === 'requested') ||
      (status === 'completed' && booking.status === 'confirmed') ||
      (status === 'cancelled' && ['requested', 'confirmed'].includes(booking.status));
    if (!allowed) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Ce changement n’est pas possible pour le statut actuel ou le consentement est retiré.' });
    }
    if (status === 'confirmed') {
      await lockScheduleParticipants(client, booking.user_id, booking.senior_id);
      await assertScheduleAvailable(client, {
        professionalId: booking.user_id, seniorId: booking.senior_id,
        start: booking.requested_at, durationMinutes: 30,
        excludeKind: 'service', excludeId: booking.id
      });
    }
    await client.query(
      `UPDATE planning_service_bookings
       SET status = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [booking.id, status]
    );
    if (status === 'confirmed' || status === 'cancelled') {
      const notificationTargets = new Set([
        booking.senior_user_id,
        booking.created_by,
        booking.coordinator_user_id,
        booking.user_id
      ]);
      notificationTargets.delete(null);
      notificationTargets.delete(req.authUser.id);
      const declined = status === 'cancelled' && booking.status === 'requested';
      for (const userId of notificationTargets) {
        await insertAppNotification(
          client,
          userId,
          declined ? 'service_booking_declined' : status === 'cancelled'
            ? 'service_booking_cancelled'
            : 'service_booking_confirmed',
          declined ? 'Demande de rendez-vous refusée' : status === 'cancelled'
            ? 'Rendez-vous annulé'
            : 'Rendez-vous accepté',
          declined
            ? `La demande de rendez-vous « ${booking.display_name} » pour ${booking.recipient_name} a été refusée par l’administration.`
            : status === 'cancelled'
              ? `Le rendez-vous « ${booking.display_name} » pour ${booking.recipient_name} a été annulé par l’administration.`
              : `Le rendez-vous « ${booking.display_name} » pour ${booking.recipient_name} est accepté et ajouté à l’agenda.`,
          'service_booking',
          booking.id
        );
      }
    }
    await client.query('COMMIT');
    res.json({ bookingId: booking.id, status });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de modifier ce rendez-vous.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const registration = req.body || {};
    if (registration.acceptedTerms !== true || registration.acceptedTermsVersion !== TERMS_VERSION) {
      return res.status(400).json({
        error: 'Vous devez accepter les conditions générales d’utilisation en vigueur.'
      });
    }
    const channels = notificationDelivery.isConfigured();
    if (registration.emailNotificationsEnabled === true && !channels.email) {
      return res.status(503).json({ error: 'Les notifications e-mail ne sont pas encore configurées par l’administrateur.' });
    }
    if (registration.smsNotificationsEnabled === true && !channels.sms) {
      return res.status(503).json({ error: 'Les notifications SMS ne sont pas encore configurées par l’administrateur.' });
    }
    const result = await authService.register(registration);
    res.status(201).json({ ...result, user: addUserAccessFlags(result.user) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de créer le compte.');
  }
});

app.get('/api/account/tablet-interest', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT tablet_purchase_interest, delivery_street, delivery_postal_code, delivery_city, delivery_country
       FROM app_users WHERE id = $1 AND is_active = TRUE`, [req.authUser.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Compte indisponible.' });
    const row = result.rows[0];
    res.set('Cache-Control', 'no-store');
    res.json({
      tabletInterest: row.tablet_purchase_interest,
      postalAddress: savedPostalAddress(row)
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger votre choix de tablette.');
  }
});

app.put('/api/account/tablet-interest', requireAuth, async (req, res) => {
  try {
    const { tabletInterest, postalAddress } = req.body || {};
    const address = validateTabletSettings(tabletInterest, postalAddress);
    const result = await pool.query(
      `UPDATE app_users SET tablet_purchase_interest = $2, delivery_street = $3,
       delivery_postal_code = $4, delivery_city = $5, delivery_country = $6
       WHERE id = $1 AND is_active = TRUE RETURNING id`,
      [req.authUser.id, tabletInterest, address?.street || null, address?.postalCode || null,
        address?.city || null, address?.country || null]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Compte indisponible.' });
    res.set('Cache-Control', 'no-store');
    res.json({ tabletInterest, postalAddress: address });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer votre choix de tablette.');
  }
});

app.get('/api/admin/tablet-interests', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT name, email, tablet_purchase_interest, delivery_street, delivery_postal_code,
              delivery_city, delivery_country
       FROM app_users WHERE is_active = TRUE AND tablet_purchase_interest IN ('purchase', 'purchase_premium', 'rental_premium')
       ORDER BY created_at DESC`
    );
    res.set('Cache-Control', 'no-store');
    res.json({ interests: result.rows.map(row => ({
      name: row.name, email: row.email, tabletInterest: row.tablet_purchase_interest,
      postalAddress: { street: row.delivery_street, postalCode: row.delivery_postal_code,
        city: row.delivery_city, country: row.delivery_country }
    })) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les intérêts pour les tablettes.');
  }
});

app.post('/api/account/closure-request', requireAuth, async (req, res) => {
  if (req.authUser.isAdmin) {
    return res.status(409).json({
      error: 'Pour clôturer un compte administrateur, contactez un autre administrateur ou le support.'
    });
  }
  try {
    const result = await authService.requestAccountClosure(req.authUser.id, req.body?.password);
    res.json({
      requested: true,
      ...result,
      message: 'Votre compte est désactivé et votre demande d’effacement a été transmise à l’équipe.'
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer la demande de clôture.');
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const result = await authService.login(req.body || {});
    res.json({ ...result, user: addUserAccessFlags(result.user) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de se connecter.');
  }
});

app.post('/api/auth/resident-login', async (req, res) => {
  const now = Date.now();
  for (const [key, timestamps] of residentLoginTimes) {
    if (timestamps[timestamps.length - 1] <= now - 60_000) residentLoginTimes.delete(key);
  }
  const key = req.ip;
  const recent = (residentLoginTimes.get(key) || []).filter(time => time > now - 60_000);
  if (recent.length >= 30) return res.status(429).json({ error: 'Trop de tentatives. Réessayez dans une minute.' });
  recent.push(now);
  residentLoginTimes.set(key, recent);
  try {
    const result = await authService.loginEstablishmentResident(req.body || {});
    res.json({ ...result, user: addUserAccessFlags(result.user) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de se connecter.');
  }
});

app.post('/api/auth/change-resident-password', requireAuth, async (req, res) => {
  try {
    const result = await authService.changeEstablishmentResidentPassword(
      req.authUser.id, req.body?.currentPassword, req.body?.newPassword,
      req.body?.acceptedTerms, req.body?.acceptedTermsVersion
    );
    res.json({ ...result, user: addUserAccessFlags(result.user) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier le mot de passe.');
  }
});

app.post('/api/auth/password-reset/request', async (req, res) => {
  if (!notificationDelivery.isConfigured().email) {
    return res.status(503).json({ error: 'La récupération par e-mail n’est pas encore configurée.' });
  }
  try {
    const appUrl = new URL(process.env.PUBLIC_APP_URL || 'https://generation-liaison.onrender.com');
    if (appUrl.protocol !== 'https:' || appUrl.username || appUrl.password) {
      throw new Error('PUBLIC_APP_URL doit être une URL HTTPS valide.');
    }
    const email = req.body?.email;
    const token = await authService.createPasswordReset(email);
    if (token) {
      const link = new URL('/reset-password.html', appUrl);
      link.hash = token;
      notificationDelivery.sendPasswordResetEmail(email.trim().toLowerCase(), link.toString()).catch(error => {
        console.error('Échec de l’envoi du lien de réinitialisation :', error.message);
      });
    }
    return res.json({ message: 'Si un compte actif correspond à cette adresse, un e-mail sera envoyé.' });
  } catch (error) {
    return sendApiError(res, error, 'Impossible de demander la réinitialisation.');
  }
});

app.post('/api/auth/password-reset/confirm', async (req, res) => {
  try {
    await authService.resetPassword(req.body?.token, req.body?.password, req.body?.acceptedTerms, req.body?.acceptedTermsVersion);
    return res.json({ message: 'Votre mot de passe a été modifié. Vous pouvez vous connecter.' });
  } catch (error) {
    return sendApiError(res, error, 'Impossible de modifier le mot de passe.');
  }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.authUser });
});

app.get('/api/establishment', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  try {
    const { rows } = await pool.query(
      `SELECT p.name, p.description, p.address, p.phone, p.email, p.tablet_interest, p.tablet_quantity,
              u.establishment_subscription_active AS active,
              u.establishment_user_count AS user_count
       FROM app_users u LEFT JOIN establishment_profiles p ON p.user_id = u.id WHERE u.id = $1`,
      [req.authUser.id]
    );
    const row = rows[0];
    res.set('Cache-Control', 'no-store').json({
      active: row.active,
      userCount: row.user_count,
      profile: row.name === null ? null : { name: row.name, description: row.description, address: row.address, phone: row.phone, email: row.email, tablet_interest: row.tablet_interest, tablet_quantity: row.tablet_quantity }
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger la fiche établissement.');
  }
});

app.put('/api/establishment', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  const { name, description, address, phone, email, tablet_interest, tablet_quantity } = req.body || {};
  const fields = [name, description, address, phone, email];
  if (fields.some(value => typeof value !== 'string') || !name.trim() ||
      name.trim().length > 120 || description.trim().length > 1000 ||
      address.trim().length > 300 || phone.trim().length > 40 || email.trim().length > 254 ||
      (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) ||
      !['none', 'rental', 'purchase'].includes(tablet_interest) ||
      (tablet_interest === 'none' ? tablet_quantity !== null :
        !Number.isInteger(tablet_quantity) || tablet_quantity < 1 || tablet_quantity > 1000)) {
    return res.status(400).json({ error: 'Vérifiez le nom et les coordonnées de l’établissement.' });
  }
  try {
    const { rows } = await pool.query(
      `WITH active AS (
         SELECT id FROM app_users WHERE id = $1 AND role = 'establishment'
           AND is_active = TRUE AND establishment_subscription_active = TRUE FOR UPDATE
       )
       INSERT INTO establishment_profiles (user_id, name, description, address, phone, email, tablet_interest, tablet_quantity)
       SELECT id, $2, $3, $4, $5, $6, $7, $8 FROM active
       ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description,
         address = EXCLUDED.address, phone = EXCLUDED.phone, email = EXCLUDED.email,
         tablet_interest = EXCLUDED.tablet_interest, tablet_quantity = EXCLUDED.tablet_quantity, updated_at = CURRENT_TIMESTAMP
       RETURNING user_id`,
      [req.authUser.id, ...fields.map(value => value.trim()), tablet_interest, tablet_quantity]
    );
    if (!rows.length) return res.status(403).json({ error: 'L’abonnement n’est pas actif. Contactez l’administration pour modifier la fiche.' });
    res.json({ saved: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer la fiche établissement.');
  }
});

app.get('/api/establishment/contacts', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  try {
    const { rows } = await pool.query(
      'SELECT id, category, name, phone, email FROM establishment_contacts WHERE user_id = $1 ORDER BY name, id',
      [req.authUser.id]
    );
    res.set('Cache-Control', 'no-store').json({ contacts: rows });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les coordonnées.');
  }
});

function validateEstablishmentContact(body) {
  if (!body || !['resident', 'caregiver', 'intervenant'].includes(body.category) ||
      typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 120 ||
      typeof body.phone !== 'string' || body.phone.trim().length > 40 ||
      typeof body.email !== 'string' || body.email.trim().length > 254 ||
      (body.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim()))) return null;
  return [body.category, body.name.trim(), body.phone.trim(), body.email.trim()];
}

app.post('/api/establishment/contacts', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  const fields = validateEstablishmentContact(req.body);
  if (!fields) return res.status(400).json({ error: 'Vérifiez le type, le nom et les coordonnées.' });
  try {
    const { rows } = await pool.query(
      `WITH active AS (SELECT id FROM app_users WHERE id = $1 AND is_active = TRUE
        AND role = 'establishment' AND establishment_subscription_active = TRUE FOR UPDATE)
       INSERT INTO establishment_contacts (id, user_id, category, name, phone, email)
       SELECT $2, id, $3, $4, $5, $6 FROM active RETURNING id`,
      [req.authUser.id, randomUUID(), ...fields]
    );
    if (!rows.length) return res.status(403).json({ error: 'L’abonnement doit être actif pour modifier les coordonnées.' });
    res.status(201).json({ id: rows[0].id });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’ajouter ces coordonnées.');
  }
});

app.put('/api/establishment/contacts/:id', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  const fields = validateEstablishmentContact(req.body);
  if (!isValidUuid(req.params.id) || !fields) return res.status(400).json({ error: 'Vérifiez le type, le nom et les coordonnées.' });
  try {
    const { rows } = await pool.query(
      `WITH active AS (SELECT id FROM app_users WHERE id = $1 AND is_active = TRUE
        AND role = 'establishment' AND establishment_subscription_active = TRUE FOR UPDATE)
       UPDATE establishment_contacts SET category = $3, name = $4, phone = $5, email = $6
       WHERE user_id IN (SELECT id FROM active) AND id = $2 RETURNING id`,
      [req.authUser.id, req.params.id, ...fields]
    );
    if (!rows.length) return res.status(404).json({ error: 'Coordonnées introuvables ou abonnement inactif.' });
    res.json({ saved: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier ces coordonnées.');
  }
});

app.delete('/api/establishment/contacts/:id', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Identifiant invalide.' });
  try {
    const { rows } = await pool.query(
      `WITH active AS (SELECT id FROM app_users WHERE id = $1 AND is_active = TRUE
        AND role = 'establishment' AND establishment_subscription_active = TRUE FOR UPDATE)
       DELETE FROM establishment_contacts WHERE user_id IN (SELECT id FROM active) AND id = $2 RETURNING id`,
      [req.authUser.id, req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Coordonnées introuvables ou abonnement inactif.' });
    res.json({ deleted: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de supprimer ces coordonnées.');
  }
});

app.get(['/api/establishment/account-audit', '/api/establishment/consent-audit'], requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') {
    return res.status(403).json({ error: 'Accès réservé au Directeur.' });
  }
  const before = req.query.before;
  if (before !== undefined && !isValidUuid(before)) {
    return res.status(400).json({ error: 'Repère du registre invalide.' });
  }
  const accountAudit = req.path.endsWith('/account-audit');
  const table = accountAudit ? 'establishment_account_audit' : 'establishment_care_audit';
  const targetColumn = accountAudit ? 'target_user_id' : 'resident_user_id';
  const actorColumn = accountAudit ? 'actor_user_id' : 'user_id';
  const actionFilter = accountAudit ? '' : "AND event.action IN ('consent', 'revoke')";
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const owner = await client.query(
      `SELECT id FROM app_users WHERE id = $1 AND role = 'establishment'
       AND is_active AND establishment_subscription_active FOR SHARE`, [req.authUser.id]
    );
    if (!owner.rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Établissement ou abonnement inactif.' });
    }
    if (before) {
      const cursor = await client.query(
        `SELECT event.id FROM ${table} event
         JOIN establishment_resident_accounts account ON account.resident_user_id = event.${targetColumn}
           AND account.establishment_user_id = event.establishment_user_id
         WHERE event.id = $1 AND event.establishment_user_id = $2 ${actionFilter}`,
        [before, req.authUser.id]
      );
      if (!cursor.rows.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Repère du registre invalide.' });
      }
    }
    const { rows } = await client.query(
      `SELECT event.id, event.action, ${accountAudit ? 'event.detail' : 'NULL::varchar AS detail'},
              event.created_at AS "createdAt", target.name AS "targetName", target.role AS "targetRole",
              actor.name AS "actorName"
       FROM ${table} event
       JOIN establishment_resident_accounts account ON account.resident_user_id = event.${targetColumn}
         AND account.establishment_user_id = event.establishment_user_id
       JOIN app_users target ON target.id = event.${targetColumn}
       LEFT JOIN app_users actor ON actor.id = event.${actorColumn}
       WHERE event.establishment_user_id = $1 ${actionFilter}
         AND ($2::uuid IS NULL OR (event.created_at, event.id) <
           (SELECT created_at, id FROM ${table} WHERE id = $2))
       ORDER BY event.created_at DESC, event.id DESC LIMIT 101`,
      [req.authUser.id, before || null]
    );
    await client.query('COMMIT');
    const events = rows.slice(0, 100);
    res.set('Cache-Control', 'private, no-store').json({
      events, nextCursor: rows.length > 100 ? events[events.length - 1].id : null
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de charger le registre.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/establishment/residents', requireAuth, async (req, res) => {
  try {
    const context = await getEstablishmentAccountManagementContext(req.authUser);
    if (!context) return res.status(403).json({ error: 'Accès réservé à la gestion des comptes de l’établissement.' });
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.first_name, u.last_name, u.is_active AS active, account.identifier,
              u.room_number AS "roomNumber", u.floor, u.wing,
              CASE WHEN consent.revoked_at IS NOT NULL THEN 'refused'
                   WHEN consent.consented_at IS NOT NULL THEN 'granted'
                   ELSE 'undecided' END AS "careConsent"
       FROM establishment_resident_accounts account JOIN app_users u ON u.id = account.resident_user_id
       LEFT JOIN establishment_care_consent consent ON consent.resident_user_id = u.id
         AND consent.establishment_user_id = account.establishment_user_id
       WHERE account.establishment_user_id = $1 AND u.role = 'senior' ORDER BY u.is_active DESC, u.name, u.id`,
      [context.ownerId]
    );
    const residents = context.isDirector ? rows : rows.map(({ roomNumber, floor, wing, careConsent, ...resident }) => resident);
    res.set('Cache-Control', 'no-store').json({ residents });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les accès résidents.');
  }
});

app.post('/api/establishment/residents', requireAuth, async (req, res) => {
  try {
    const context = await getEstablishmentAccountManagementContext(req.authUser);
    if (!context) return res.status(403).json({ error: 'Accès réservé à la gestion des comptes de l’établissement.' });
    const resident = await authService.createEstablishmentResident(context.ownerId, req.body || {}, 'senior', 'care', req.authUser.id);
    res.set('Cache-Control', 'no-store').status(201).json(resident);
  } catch (error) {
    sendApiError(res, error, 'Impossible de créer l’accès résident.');
  }
});

app.patch('/api/establishment/residents/:id/status', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.id) || typeof req.body?.active !== 'boolean') {
    return res.status(400).json({ error: 'Identifiant ou état du compte invalide.' });
  }
  let client;
  try {
    const context = await getEstablishmentAccountManagementContext(req.authUser);
    if (!context) return res.status(403).json({ error: 'Accès réservé à la gestion des comptes de l’établissement.' });
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT resident.id, resident.is_active
       FROM establishment_resident_accounts account
       JOIN app_users owner ON owner.id = account.establishment_user_id
       JOIN app_users resident ON resident.id = account.resident_user_id
       WHERE owner.id = $1 AND owner.role = 'establishment' AND owner.is_active
         AND owner.establishment_subscription_active
         AND resident.id = $2 AND resident.role = 'senior'
       FOR UPDATE OF owner, account, resident`, [context.ownerId, req.params.id]
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Compte introuvable ou abonnement inactif.' });
    }
    if (rows[0].is_active !== req.body.active) {
      await lockAuditActor(client, req.authUser.id);
      await client.query('UPDATE app_users SET is_active = $2 WHERE id = $1', [req.params.id, req.body.active]);
      if (!req.body.active) await client.query('DELETE FROM app_sessions WHERE user_id = $1', [req.params.id]);
      await client.query(
        `INSERT INTO establishment_account_audit (id, establishment_user_id, target_user_id, actor_user_id, action)
         VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), context.ownerId, req.params.id, req.authUser.id, req.body.active ? 'reactivate' : 'suspend']
      );
    }
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store').json({ active: req.body.active });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de modifier l’accès du résident.');
  } finally {
    if (client) client.release();
  }
});

app.put('/api/establishment/residents/:id/location', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Identifiant invalide.' });
  let client;
  try {
    const location = validateResidentLocation(req.body || {});
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT resident.id FROM establishment_resident_accounts account
       JOIN app_users owner ON owner.id = account.establishment_user_id
       JOIN app_users resident ON resident.id = account.resident_user_id
       WHERE owner.id = $1 AND owner.role = 'establishment' AND owner.is_active
         AND owner.establishment_subscription_active AND resident.id = $2 AND resident.role = 'senior' AND resident.is_active
       FOR UPDATE OF owner, account, resident`, [req.authUser.id, req.params.id]
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Résident inaccessible ou abonnement inactif.' });
    }
    await client.query('UPDATE app_users SET room_number = $2, floor = $3, wing = $4 WHERE id = $1',
      [req.params.id, location.roomNumber, location.floor, location.wing]);
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store').json(location);
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer la chambre, l’étage et l’aile.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/establishment/residents/:id/reset-password', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Identifiant invalide.' });
  try {
    const context = await getEstablishmentAccountManagementContext(req.authUser);
    if (!context) return res.status(403).json({ error: 'Accès réservé à la gestion des comptes de l’établissement.' });
    await authService.resetEstablishmentResidentPassword(context.ownerId, req.params.id, req.body?.password, 'senior', req.authUser.id);
    res.json({ reset: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de réinitialiser ce mot de passe.');
  }
});

app.get('/api/establishment/staff', requireAuth, async (req, res) => {
  try {
    const context = await getEstablishmentAccountManagementContext(req.authUser);
    if (!context) return res.status(403).json({ error: 'Accès réservé à la gestion des comptes de l’établissement.' });
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.first_name, u.last_name, u.is_active AS active,
              account.identifier, account.staff_access_role AS "accessRole"
       FROM establishment_resident_accounts account JOIN app_users u ON u.id = account.resident_user_id
       WHERE account.establishment_user_id = $1 AND u.role = 'staff'
       ORDER BY u.is_active DESC, u.name, u.id`, [context.ownerId]
    );
    res.set('Cache-Control', 'no-store').json({ staff: rows });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les comptes soignants.');
  }
});

app.post('/api/establishment/staff', requireAuth, async (req, res) => {
  try {
    const context = await getEstablishmentAccountManagementContext(req.authUser);
    if (!context) return res.status(403).json({ error: 'Accès réservé à la gestion des comptes de l’établissement.' });
    const staffAccessRole = req.body?.staffAccessRole || 'care';
    if (!['care', 'access_manager'].includes(staffAccessRole)) {
      return res.status(400).json({ error: 'Rôle d’accès du personnel invalide.' });
    }
    if (!context.isDirector && staffAccessRole !== 'care') {
      return res.status(403).json({ error: 'Seul le Directeur peut attribuer le rôle gestionnaire des accès.' });
    }
    const staff = await authService.createEstablishmentResident(
      context.ownerId, req.body || {}, 'staff', staffAccessRole, req.authUser.id
    );
    res.set('Cache-Control', 'no-store').status(201).json(staff);
  } catch (error) {
    sendApiError(res, error, 'Impossible de créer le compte soignant.');
  }
});

app.post('/api/establishment/staff/:id/reset-password', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Identifiant invalide.' });
  try {
    const context = await getEstablishmentAccountManagementContext(req.authUser);
    if (!context) return res.status(403).json({ error: 'Accès réservé à la gestion des comptes de l’établissement.' });
    await authService.resetEstablishmentResidentPassword(context.ownerId, req.params.id, req.body?.password, 'staff', req.authUser.id);
    res.json({ reset: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de réinitialiser ce mot de passe.');
  }
});

app.post('/api/establishment/staff/:id/disable', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Identifiant invalide.' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT staff.id FROM establishment_resident_accounts account
       JOIN app_users owner ON owner.id = account.establishment_user_id
       JOIN app_users staff ON staff.id = account.resident_user_id
       WHERE owner.id = $1 AND owner.role = 'establishment' AND owner.is_active
         AND owner.establishment_subscription_active AND staff.id = $2 AND staff.role = 'staff' AND staff.is_active
       FOR UPDATE OF owner, account, staff`, [req.authUser.id, req.params.id]
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Compte introuvable ou abonnement inactif.' });
    }
    await lockAuditActor(client, req.authUser.id);
    await client.query('UPDATE app_users SET is_active = FALSE WHERE id = $1', [req.params.id]);
    await client.query('DELETE FROM app_sessions WHERE user_id = $1', [req.params.id]);
    await client.query(
      `INSERT INTO establishment_account_audit (id, establishment_user_id, target_user_id, actor_user_id, action)
       VALUES ($1, $2, $3, $4, 'suspend')`,
      [randomUUID(), req.authUser.id, req.params.id, req.authUser.id]
    );
    await client.query('COMMIT');
    res.json({ disabled: true });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de désactiver le compte.');
  } finally {
    if (client) client.release();
  }
});

app.patch('/api/establishment/staff/:id/status', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.id) || typeof req.body?.active !== 'boolean') {
    return res.status(400).json({ error: 'Identifiant ou état du compte invalide.' });
  }
  let client;
  try {
    const context = await getEstablishmentAccountManagementContext(req.authUser);
    if (!context) return res.status(403).json({ error: 'Accès réservé à la gestion des comptes de l’établissement.' });
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT staff.id, staff.is_active
       FROM establishment_resident_accounts account
       JOIN app_users owner ON owner.id = account.establishment_user_id
       JOIN app_users staff ON staff.id = account.resident_user_id
       WHERE owner.id = $1 AND owner.role = 'establishment' AND owner.is_active
         AND owner.establishment_subscription_active
         AND staff.id = $2 AND staff.role = 'staff'
       FOR UPDATE OF owner, account, staff`, [context.ownerId, req.params.id]
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Compte introuvable ou abonnement inactif.' });
    }
    if (rows[0].is_active !== req.body.active) {
      await lockAuditActor(client, req.authUser.id);
      await client.query('UPDATE app_users SET is_active = $2 WHERE id = $1', [req.params.id, req.body.active]);
      if (!req.body.active) await client.query('DELETE FROM app_sessions WHERE user_id = $1', [req.params.id]);
      await client.query(
        `INSERT INTO establishment_account_audit (id, establishment_user_id, target_user_id, actor_user_id, action)
         VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), context.ownerId, req.params.id, req.authUser.id, req.body.active ? 'reactivate' : 'suspend']
      );
    }
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store').json({ active: req.body.active });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de modifier l’accès du soignant.');
  } finally {
    if (client) client.release();
  }
});

app.patch('/api/establishment/staff/:id/role', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Seul le Directeur peut modifier les rôles du personnel.' });
  if (!isValidUuid(req.params.id) || !['care', 'access_manager'].includes(req.body?.accessRole)) {
    return res.status(400).json({ error: 'Identifiant ou rôle du personnel invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT account.resident_user_id, account.staff_access_role
       FROM establishment_resident_accounts account
       JOIN app_users owner ON owner.id = account.establishment_user_id
       JOIN app_users staff ON staff.id = account.resident_user_id
       WHERE owner.id = $1 AND owner.role = 'establishment' AND owner.is_active
         AND owner.establishment_subscription_active
         AND staff.id = $2 AND staff.role = 'staff'
       FOR UPDATE OF owner, account, staff`, [req.authUser.id, req.params.id]
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Compte introuvable ou abonnement inactif.' });
    }
    if (rows[0].staff_access_role !== req.body.accessRole) {
      await lockAuditActor(client, req.authUser.id);
      await client.query(
        'UPDATE establishment_resident_accounts SET staff_access_role = $2 WHERE resident_user_id = $1',
        [req.params.id, req.body.accessRole]
      );
      await client.query('DELETE FROM app_sessions WHERE user_id = $1', [req.params.id]);
      await client.query(
        `INSERT INTO establishment_account_audit (id, establishment_user_id, target_user_id, actor_user_id, action, detail)
         VALUES ($1, $2, $3, $4, 'role_change', $5)`,
        [randomUUID(), req.authUser.id, req.params.id, req.authUser.id, req.body.accessRole]
      );
    }
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store').json({ accessRole: req.body.accessRole });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de modifier le rôle du personnel.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/care/consent', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) return res.status(403).json({ error: 'Accès interdit.' });
  try {
    const { rows } = await pool.query(
      `SELECT resident.id, COALESCE(profile.name, owner.name) AS establishment_name,
              (consent.consented_at IS NOT NULL AND consent.revoked_at IS NULL) AS consented,
              (consent.consented_at IS NOT NULL OR consent.revoked_at IS NOT NULL) AS decided
       FROM app_users resident
       JOIN establishment_resident_accounts account ON account.resident_user_id = resident.id
       JOIN app_users owner ON owner.id = account.establishment_user_id AND owner.role = 'establishment'
       LEFT JOIN establishment_profiles profile ON profile.user_id = owner.id
       LEFT JOIN establishment_care_consent consent ON consent.resident_user_id = resident.id
         AND consent.establishment_user_id = owner.id
       WHERE resident.senior_id = $1 AND resident.role = 'senior' AND resident.is_active`, [req.authUser.seniorId]
    );
    res.set('Cache-Control', 'private, no-store').json({ establishment: rows[0] || null });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger l’accord de partage.');
  }
});

app.post('/api/care/consent', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) return res.status(403).json({ error: 'Accès interdit.' });
  if (typeof req.body?.consented !== 'boolean') return res.status(400).json({ error: 'Indiquez votre décision.' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT resident.id, owner.id AS owner_id, owner.is_active AS owner_active,
              owner.establishment_subscription_active
       FROM app_users resident
       JOIN establishment_resident_accounts account ON account.resident_user_id = resident.id
       JOIN app_users owner ON owner.id = account.establishment_user_id AND owner.role = 'establishment'
       WHERE resident.senior_id = $1 AND resident.role = 'senior' AND resident.is_active
       FOR UPDATE OF resident, account, owner`, [req.authUser.seniorId]
    );
    const target = rows[0];
    if (!target) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Aucun établissement associé.' });
    }
    if (req.authUser.role === 'aidant') {
      const guardian = await client.query(
        `SELECT link.aidant_user_id FROM app_aidant_senior_links link
         JOIN app_users guardian ON guardian.id = link.aidant_user_id
         JOIN app_users verifier ON verifier.id = link.linked_by
         WHERE link.aidant_user_id = $1 AND link.senior_profile_id = $2 AND link.suspended_at IS NULL
           AND guardian.is_active AND guardian.is_legal_guardian AND guardian.guardian_verification_status = 'approved'
           AND lower(verifier.email) = ANY($3::text[])
         FOR UPDATE OF link, guardian`, [req.authUser.id, req.authUser.seniorId, Array.from(adminEmails)]
      );
      if (!guardian.rows.length) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Seul le résident ou son représentant légal vérifié et associé par l’administration peut décider.' });
      }
    }
    if (req.body.consented && (!target.owner_active || !target.establishment_subscription_active)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'L’abonnement de l’établissement est inactif.' });
    }
    await client.query(
      `INSERT INTO establishment_care_consent (resident_user_id, establishment_user_id, consented_by, consented_at, revoked_at)
       VALUES ($1, $2, CASE WHEN $4 THEN $3::uuid ELSE NULL END,
               CASE WHEN $4 THEN CURRENT_TIMESTAMP ELSE NULL END, CASE WHEN $4 THEN NULL ELSE CURRENT_TIMESTAMP END)
       ON CONFLICT (resident_user_id) DO UPDATE SET establishment_user_id = EXCLUDED.establishment_user_id,
         consented_by = CASE WHEN $4 THEN $3::uuid ELSE establishment_care_consent.consented_by END,
         consented_at = CASE WHEN $4 THEN CURRENT_TIMESTAMP ELSE establishment_care_consent.consented_at END,
         revoked_at = CASE WHEN $4 THEN NULL ELSE CURRENT_TIMESTAMP END`,
      [target.id, target.owner_id, req.authUser.id, req.body.consented]
    );
    await client.query(
      `INSERT INTO establishment_care_audit (id, resident_user_id, user_id, action, establishment_user_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), target.id, req.authUser.id, req.body.consented ? 'consent' : 'revoke', target.owner_id]
    );
    await client.query('COMMIT');
    res.json({ consented: req.body.consented });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer l’accord.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/care/residents', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'staff') return res.status(403).json({ error: 'Accès réservé aux soignants.' });
  try {
    const { rows } = await pool.query(
      `SELECT resident.id, resident.name, resident.room_number AS "roomNumber", resident.floor, resident.wing
       FROM establishment_resident_accounts staff_link
       JOIN app_users staff ON staff.id = staff_link.resident_user_id AND staff.is_active AND staff.role = 'staff'
       JOIN app_users owner ON owner.id = staff_link.establishment_user_id AND owner.is_active
         AND owner.role = 'establishment' AND owner.establishment_subscription_active
       JOIN establishment_resident_accounts resident_link ON resident_link.establishment_user_id = owner.id
       JOIN app_users resident ON resident.id = resident_link.resident_user_id AND resident.is_active AND resident.role = 'senior'
       JOIN establishment_care_consent consent ON consent.resident_user_id = resident.id
         AND consent.establishment_user_id = owner.id AND consent.consented_at IS NOT NULL AND consent.revoked_at IS NULL
       WHERE staff.id = $1 ORDER BY resident.name, resident.id`, [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store').json({ residents: rows });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les résidents autorisés.');
  }
});

async function careEntries(req, res) {
  if (!['senior', 'aidant', 'staff'].includes(req.authUser.role)) return res.status(403).json({ error: 'Accès interdit.' });
  const isWrite = req.method === 'POST';
  const isDelete = req.method === 'DELETE';
  const isRead = req.method === 'PATCH';
  const residentId = req.authUser.role === 'staff' ? (isWrite ? req.body?.residentId : req.query.residentId) : null;
  const before = isWrite ? null : req.query.before;
  const kind = isWrite ? req.body?.kind : null;
  const content = isWrite ? req.body?.content : null;
  if (req.authUser.role === 'staff' && !isValidUuid(residentId)) return res.status(400).json({ error: 'Résident invalide.' });
  if ((isDelete || isRead) && (!isValidUuid(req.params.id) || req.authUser.role === 'senior')) {
    return res.status(400).json({ error: 'Message invalide.' });
  }
  if (before !== undefined && before !== null && !isValidUuid(before)) return res.status(400).json({ error: 'Repère du carnet invalide.' });
  if (isWrite && req.body?.nonMedical !== true) {
    return res.status(400).json({ error: 'Confirmez que le texte ne contient aucune donnée de santé.' });
  }
  if (isWrite && (!['message', 'transmission'].includes(kind) ||
      typeof content !== 'string' || !content.trim() || content.length > 2000 ||
      (kind === 'message' && req.authUser.role === 'senior') ||
      (kind === 'transmission' && req.authUser.role !== 'staff'))) {
    return res.status(400).json({ error: 'Vérifiez le type et le contenu du message.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const targetResult = await client.query(
      `SELECT resident.id, owner.id AS owner_id
       FROM app_users resident
       JOIN establishment_resident_accounts account ON account.resident_user_id = resident.id
       JOIN app_users owner ON owner.id = account.establishment_user_id
       JOIN establishment_care_consent consent ON consent.resident_user_id = resident.id
         AND consent.establishment_user_id = owner.id
       WHERE resident.role = 'senior' AND resident.is_active AND owner.role = 'establishment'
         AND owner.is_active AND owner.establishment_subscription_active
         AND consent.consented_at IS NOT NULL AND consent.revoked_at IS NULL
         AND (($1::uuid IS NOT NULL AND resident.id = $1) OR ($1::uuid IS NULL AND resident.senior_id = $2))
       FOR UPDATE OF resident, account, owner, consent`, [residentId, req.authUser.seniorId]
    );
    const target = targetResult.rows[0];
    let permitted = Boolean(target);
    if (permitted && req.authUser.role === 'staff') {
      const staff = await client.query(
        `SELECT staff.id FROM establishment_resident_accounts link
         JOIN app_users staff ON staff.id = link.resident_user_id
         WHERE staff.id = $1 AND staff.role = 'staff' AND staff.is_active AND link.establishment_user_id = $2
         FOR UPDATE OF link, staff`, [req.authUser.id, target.owner_id]
      );
      permitted = Boolean(staff.rows.length);
    }
    if (permitted && req.authUser.role === 'aidant') {
      const link = await client.query(
        `SELECT link.aidant_user_id FROM app_aidant_senior_links link
         JOIN app_users aidant ON aidant.id = link.aidant_user_id
         WHERE aidant.id = $1 AND aidant.is_active AND link.senior_profile_id = $2 AND link.suspended_at IS NULL
         FOR UPDATE OF link, aidant`, [req.authUser.id, req.authUser.seniorId]
      );
      permitted = Boolean(link.rows.length);
    }
    if (!permitted) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Ce carnet n’est pas accessible.' });
    }
    let result;
    if (isWrite) {
      result = await client.query(
        `INSERT INTO establishment_care_entries (id, resident_user_id, establishment_user_id, author_user_id, author_name, kind, content)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, author_name, kind, content, created_at`,
        [randomUUID(), target.id, target.owner_id, req.authUser.id, req.authUser.name, kind, content.trim()]
      );
    } else if (isRead) {
      result = await client.query(
        `INSERT INTO establishment_care_message_views (entry_id, user_id)
         SELECT id, $1 FROM establishment_care_entries
         WHERE id = $2 AND resident_user_id = $3 AND establishment_user_id = $4 AND kind = 'message'
         ON CONFLICT (entry_id, user_id) DO UPDATE SET read_at = establishment_care_message_views.read_at
         WHERE establishment_care_message_views.hidden_at IS NULL
         RETURNING entry_id`,
        [req.authUser.id, req.params.id, target.id, target.owner_id]
      );
      if (!result.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Message introuvable.' });
      }
    } else if (isDelete) {
      result = await client.query(
        `UPDATE establishment_care_message_views message_view
         SET hidden_at = CURRENT_TIMESTAMP
         FROM establishment_care_entries entry
         WHERE message_view.entry_id = entry.id AND message_view.user_id = $1 AND message_view.hidden_at IS NULL
           AND entry.id = $2 AND entry.resident_user_id = $3 AND entry.establishment_user_id = $4
           AND entry.kind = 'message'
         RETURNING entry.id`,
        [req.authUser.id, req.params.id, target.id, target.owner_id]
      );
      if (!result.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Message lu introuvable.' });
      }
    } else {
      if (before) {
        const cursor = await client.query(
          `SELECT id FROM establishment_care_entries
           WHERE id = $1 AND resident_user_id = $2 AND establishment_user_id = $3
             AND ($4::boolean = FALSE OR kind = 'transmission')`,
          [before, target.id, target.owner_id, req.authUser.role === 'senior']
        );
        if (!cursor.rows.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Repère du carnet invalide.' });
        }
      }
      result = await client.query(
        `SELECT id, author_name, kind, content, created_at, COALESCE(author_user_id = $5::uuid, FALSE) AS mine,
          EXISTS (SELECT 1 FROM establishment_care_message_views message_view
            WHERE message_view.entry_id = establishment_care_entries.id AND message_view.user_id = $5
              AND message_view.read_at IS NOT NULL AND message_view.hidden_at IS NULL) AS read
         FROM establishment_care_entries
         WHERE resident_user_id = $1 AND establishment_user_id = $2 AND ($3::boolean = FALSE OR kind = 'transmission')
           AND NOT EXISTS (SELECT 1 FROM establishment_care_message_views message_view
             WHERE message_view.entry_id = establishment_care_entries.id AND message_view.user_id = $5 AND message_view.hidden_at IS NOT NULL)
           AND ($4::uuid IS NULL OR (created_at, id) <
             (SELECT created_at, id FROM establishment_care_entries WHERE id = $4))
         ORDER BY created_at DESC, id DESC LIMIT 101`,
        [target.id, target.owner_id, req.authUser.role === 'senior', before || null, req.authUser.id]
      );
    }
    await client.query(
      `INSERT INTO establishment_care_audit (id, resident_user_id, user_id, action) VALUES ($1, $2, $3, $4)`,
      [randomUUID(), target.id, req.authUser.id, isWrite ? `write_${kind}` : isDelete ? 'hide_message' : 'read']
    );
    if (req.method === 'GET') {
      await client.query(
        `INSERT INTO establishment_care_consultations
         (id, resident_user_id, establishment_user_id, user_id, user_name, user_role)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [randomUUID(), target.id, target.owner_id, req.authUser.id, req.authUser.name, req.authUser.role]
      );
    }
    await client.query('COMMIT');
    if (isDelete) return res.json({ deleted: true });
    if (isRead) return res.json({ read: true });
    const entries = result.rows.slice(0, 100);
    res.set('Cache-Control', 'private, no-store').status(isWrite ? 201 : 200).json({
      entries, nextCursor: result.rows.length > 100 ? entries[entries.length - 1].id : null
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’accéder au carnet de l’établissement.');
  } finally {
    if (client) client.release();
  }
}

app.get('/api/care/entries', requireAuth, requireAidantSeniorContext, careEntries);
app.post('/api/care/entries', requireAuth, requireAidantSeniorContext, careEntries);
app.delete('/api/care/entries/:id', requireAuth, requireAidantSeniorContext, careEntries);
app.patch('/api/care/entries/:id/read', requireAuth, requireAidantSeniorContext, careEntries);

app.get('/api/establishment/residents/:id/care-history', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') {
    return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  }
  const before = req.query.before;
  if (!isValidUuid(req.params.id) || (before !== undefined && !isValidUuid(before))) {
    return res.status(400).json({ error: 'Identifiant ou repère de l’historique invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const target = await client.query(
      `SELECT resident.id
       FROM establishment_resident_accounts account
       JOIN app_users owner ON owner.id = account.establishment_user_id
       JOIN app_users resident ON resident.id = account.resident_user_id
       WHERE owner.id = $1 AND owner.role = 'establishment' AND owner.is_active
         AND owner.establishment_subscription_active AND resident.id = $2 AND resident.role = 'senior'
       FOR SHARE OF owner, account, resident`, [req.authUser.id, req.params.id]
    );
    if (!target.rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Cet historique n’est pas accessible à votre établissement.' });
    }
    if (before) {
      const cursor = await client.query(
        `SELECT id FROM establishment_care_consultations
         WHERE id = $1 AND establishment_user_id = $2 AND resident_user_id = $3`,
        [before, req.authUser.id, req.params.id]
      );
      if (!cursor.rows.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Repère de l’historique invalide.' });
      }
    }
    const { rows } = await client.query(
      `SELECT id, user_name, user_role, created_at
       FROM establishment_care_consultations
       WHERE establishment_user_id = $1 AND resident_user_id = $2
         AND ($3::uuid IS NULL OR (created_at, id) <
           (SELECT created_at, id FROM establishment_care_consultations WHERE id = $3))
       ORDER BY created_at DESC, id DESC LIMIT 101`,
      [req.authUser.id, req.params.id, before || null]
    );
    await client.query('COMMIT');
    const consultations = rows.slice(0, 100);
    res.set('Cache-Control', 'private, no-store').json({
      consultations,
      nextCursor: rows.length > 100 ? consultations[consultations.length - 1].id : null
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de charger l’historique des consultations.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/admin/establishments', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.name AS account_name, u.email AS account_email, u.is_active AS account_active,
              u.establishment_subscription_active AS active,
              u.establishment_user_count AS user_count,
              p.name, p.description, p.address, p.phone, p.email, p.tablet_interest, p.tablet_quantity,
              document.country AS registration_country, document.uploaded_at AS registration_document_uploaded_at,
              document.revision AS registration_document_revision,
              document.file_name AS registration_document_name,
              document.verification_status AS registration_document_verification_status,
              document.verified_at AS registration_document_verified_at
       FROM app_users u LEFT JOIN establishment_profiles p ON p.user_id = u.id
       LEFT JOIN establishment_registration_documents document ON document.user_id = u.id
       WHERE u.role = 'establishment' ORDER BY u.created_at DESC`
    );
    res.set('Cache-Control', 'no-store').json({ establishments: rows });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les établissements.');
  }
});

app.get('/api/establishment/registration-document', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
  try {
    const { rows } = await pool.query(
      'SELECT country, uploaded_at, file_name, verification_status, verified_at FROM establishment_registration_documents WHERE user_id = $1', [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store').json({ document: rows[0] || null });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger le justificatif.');
  }
});

app.put('/api/establishment/registration-document', requireAuth,
  express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: '10mb' }),
  async (req, res) => {
    if (req.authUser.role !== 'establishment') return res.status(403).json({ error: 'Accès réservé à l’établissement.' });
    const country = typeof req.query.country === 'string' ? req.query.country.trim() : '';
    const contentType = req.get('content-type')?.split(';')[0].trim().toLowerCase();
    let fileName = null;
    const encodedName = req.get('x-document-name');
    if (encodedName !== undefined) {
      try {
        fileName = decodeURIComponent(encodedName).trim();
      } catch (error) {
        if (!(error instanceof URIError)) throw error;
        return res.status(400).json({ error: 'Le nom du fichier est invalide (255 caractères maximum, sans chemin).' });
      }
      if (!fileName || fileName.length > 255 || /[\\/\u0000-\u001f\u007f]/.test(fileName)) {
        return res.status(400).json({ error: 'Le nom du fichier est invalide (255 caractères maximum, sans chemin).' });
      }
    }
    if (!country || country.length > 120 || !matchesDocumentSignature(req.body, contentType)) {
      return res.status(400).json({ error: 'Indiquez le pays et choisissez un fichier PDF, JPEG ou PNG valide (10 Mo maximum).' });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const { rows } = await client.query(
        "SELECT id FROM app_users WHERE id = $1 AND role = 'establishment' AND is_active = TRUE FOR UPDATE", [req.authUser.id]
      );
      if (!rows.length) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Compte établissement indisponible.' });
      }
      await client.query(
        `INSERT INTO establishment_registration_documents (user_id, country, content_type, file_data, revision, file_name, verification_status)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending')
         ON CONFLICT (user_id) DO UPDATE SET country = EXCLUDED.country, content_type = EXCLUDED.content_type,
           file_data = EXCLUDED.file_data, revision = EXCLUDED.revision, uploaded_at = CURRENT_TIMESTAMP,
           file_name = EXCLUDED.file_name, verification_status = 'pending', verified_at = NULL, verified_by = NULL`,
        [req.authUser.id, country, contentType, req.body, randomUUID(), fileName]
      );
      await client.query('COMMIT');
      res.set('Cache-Control', 'private, no-store').json({ uploaded: true });
    } catch (error) {
      if (client) await client.query('ROLLBACK');
      sendApiError(res, error, 'Impossible d’enregistrer le justificatif.');
    } finally {
      if (client) client.release();
    }
  }
);

app.get('/api/admin/establishments/:id/registration-document', requireAuth, requireAdmin, async (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Établissement invalide.' });
  try {
    const { rows } = await pool.query(
      `SELECT d.content_type, d.file_data FROM establishment_registration_documents d
       JOIN app_users u ON u.id = d.user_id WHERE u.id = $1 AND u.role = 'establishment'`, [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Justificatif introuvable.' });
    const extension = rows[0].content_type === 'application/pdf' ? 'pdf' : rows[0].content_type === 'image/png' ? 'png' : 'jpg';
    res.set({ 'Cache-Control': 'private, no-store', 'Content-Disposition': `attachment; filename="immatriculation.${extension}"`,
      'X-Content-Type-Options': 'nosniff' }).type(rows[0].content_type).send(rows[0].file_data);
  } catch (error) {
    sendApiError(res, error, 'Impossible de télécharger le justificatif.');
  }
});

app.patch('/api/admin/establishments/:id/registration-document/verification', requireAuth, requireAdmin, async (req, res) => {
  const { revision, status, confirmed } = req.body || {};
  if (!isValidUuid(req.params.id) || !isValidUuid(revision) ||
      !['approved', 'rejected'].includes(status) || confirmed !== true) {
    return res.status(400).json({ error: 'Choisissez une décision et confirmez l’examen manuel de cette version du justificatif.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE establishment_registration_documents document
       SET verification_status = $3, verified_at = CURRENT_TIMESTAMP, verified_by = $4
       WHERE document.user_id = $1 AND document.revision = $2
         AND EXISTS (SELECT 1 FROM app_users owner WHERE owner.id = document.user_id AND owner.role = 'establishment')
       RETURNING verification_status, verified_at`, [req.params.id, revision, status, req.authUser.id]
    );
    if (!rows.length) return res.status(409).json({ error: 'Le justificatif a changé ou a déjà été supprimé. Actualisez la liste.' });
    res.set('Cache-Control', 'private, no-store').json(rows[0]);
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer la vérification du justificatif.');
  }
});

app.delete('/api/admin/establishments/:id/registration-document', requireAuth, requireAdmin, async (req, res) => {
  if (!isValidUuid(req.params.id) || !isValidUuid(req.body?.revision)) {
    return res.status(400).json({ error: 'Établissement ou version du justificatif invalide.' });
  }
  try {
    const { rows } = await pool.query(
      'DELETE FROM establishment_registration_documents WHERE user_id = $1 AND revision = $2 RETURNING user_id', [req.params.id, req.body.revision]
    );
    if (!rows.length) return res.status(409).json({ error: 'Le justificatif a changé ou a déjà été supprimé. Actualisez la liste.' });
    res.set('Cache-Control', 'private, no-store').json({ deleted: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de supprimer le justificatif.');
  }
});

app.post('/api/admin/establishments/:id/accounts', requireAuth, requireAdmin, async (req, res) => {
  const { role, confirmed } = req.body || {};
  if (!isValidUuid(req.params.id) || !['senior', 'staff'].includes(role) || confirmed !== true) {
    return res.status(400).json({ error: 'Vérifiez le type de compte et confirmez l’accord de la personne.' });
  }
  try {
    const account = await authService.createEstablishmentResident(req.params.id, req.body, role, 'care', req.authUser.id);
    res.set('Cache-Control', 'no-store').status(201).json(account);
  } catch (error) {
    sendApiError(res, error, 'Impossible de créer le compte rattaché à l’établissement.');
  }
});

app.patch('/api/admin/establishments/:id/subscription', requireAuth, requireAdmin, async (req, res) => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(req.params.id) || typeof req.body?.active !== 'boolean') {
    return res.status(400).json({ error: 'Statut d’abonnement invalide.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_users SET establishment_subscription_active = $2
       WHERE id = $1 AND role = 'establishment' AND is_active = TRUE RETURNING establishment_subscription_active`,
      [req.params.id, req.body.active]
    );
    if (!rows.length) return res.status(404).json({ error: 'Établissement introuvable.' });
    res.json({ active: rows[0].establishment_subscription_active });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier l’abonnement.');
  }
});

app.patch('/api/admin/establishments/:id/users', requireAuth, requireAdmin, async (req, res) => {
  if (!isValidUuid(req.params.id) || !Number.isInteger(req.body?.count) ||
      req.body.count < 1 || req.body.count > 100000) {
    return res.status(400).json({ error: 'Saisissez un nombre de personnes compris entre 1 et 100 000.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_users SET establishment_user_count = $2
       WHERE id = $1 AND role = 'establishment' AND is_active = TRUE RETURNING establishment_user_count`,
      [req.params.id, req.body.count]
    );
    if (!rows.length) return res.status(404).json({ error: 'Établissement introuvable.' });
    res.json({ count: rows[0].establishment_user_count });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer le nombre de personnes.');
  }
});

app.put('/api/account/profile', requireAuth, async (req, res) => {
  const { civility, shareAccountPhoto } = req.body || {};
  if (!['mr', 'mrs', 'unspecified'].includes(civility)) {
    return res.status(400).json({ error: 'Sélectionnez une civilité valide.' });
  }
  if (shareAccountPhoto !== undefined && typeof shareAccountPhoto !== 'boolean') {
    return res.status(400).json({ error: 'Choisissez une option de partage valide.' });
  }
  try {
    const { rows } = await pool.query(
      'UPDATE app_users SET civility = $1, share_account_photo = COALESCE($2, share_account_photo) WHERE id = $3 RETURNING share_account_photo',
      [civility, shareAccountPhoto ?? null, req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ civility, shareAccountPhoto: rows[0].share_account_photo });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier votre profil.');
  }
});

app.post('/api/account/concern-report', requireAuth, async (req, res) => {
  const { message, confirmed } = req.body || {};
  if (confirmed !== true) {
    return res.status(400).json({ error: 'Confirmez que votre signalement ne contient aucune donnée de santé.' });
  }
  if (typeof message !== 'string' || message.trim().length < 5 || message.length > 1200) {
    return res.status(400).json({ error: 'Décrivez votre préoccupation en 5 à 1 200 caractères.' });
  }
  if (!limitAssistantMessages(req.authUser.id)) {
    return res.status(429).json({ error: 'Vous avez fait plusieurs demandes. Réessayez dans une minute.' });
  }
  try {
    await pool.query(
      'INSERT INTO app_concern_reports (id, user_id, message) VALUES ($1, $2, $3)',
      [randomUUID(), req.authUser.id, message.trim()]
    );
    res.status(201).json({ ok: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’envoyer votre signalement.');
  }
});

app.get('/api/admin/concern-reports', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT r.id, r.message, r.created_at AS "createdAt", u.name, u.email, u.role
       FROM app_concern_reports r JOIN app_users u ON u.id = r.user_id
       ORDER BY r.created_at DESC LIMIT 100`
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ reports: rows });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les signalements.');
  }
});

app.get('/api/account/birth-date', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT birth_date::text AS birth_date FROM app_users WHERE id = $1', [req.authUser.id]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ birthDate: rows[0]?.birth_date || '' });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger votre date de naissance.');
  }
});

app.put('/api/account/birth-date', requireAuth, async (req, res) => {
  const birthDate = req.body?.birthDate;
  if (!isValidIsoDate(birthDate) || birthDate < '1900-01-01' || birthDate > dateInTimeZone(new Date(), 'Europe/Paris')) {
    return res.status(400).json({ error: 'Saisissez votre date de naissance, qui ne peut pas être dans le futur.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      'UPDATE app_users SET birth_date = $2 WHERE id = $1 RETURNING name, birth_event_id', [req.authUser.id, birthDate]
    );
    const eventId = rows[0].birth_event_id;
    const updated = eventId ? await client.query(
      `UPDATE app_personal_events SET birth_date = $3::date, recurrence = 'yearly',
         starts_at = ($3::date + TIME '09:00') AT TIME ZONE 'Europe/Paris'
       WHERE id = $1 AND owner_user_id = $2 RETURNING id`, [eventId, req.authUser.id, birthDate]
    ) : { rows: [] };
    if (!updated.rows.length) {
      const newId = randomUUID();
      await client.query(
        `INSERT INTO app_personal_events
           (id, owner_user_id, title, starts_at, duration_minutes, recurrence, birth_date, is_private)
         VALUES ($1, $2, $3, ($4::date + TIME '09:00') AT TIME ZONE 'Europe/Paris', 15, 'yearly', $4::date, FALSE)`,
        [newId, req.authUser.id, `Anniversaire de ${rows[0].name}`, birthDate]
      );
      await client.query('UPDATE app_users SET birth_event_id = $2 WHERE id = $1', [req.authUser.id, newId]);
    }
    await client.query('COMMIT');
    res.json({ birthDate });
  } catch (error) {
    await client?.query('ROLLBACK').catch(() => {});
    sendApiError(res, error, 'Impossible d’enregistrer votre date de naissance.');
  } finally {
    client?.release();
  }
});

const dailyInterestChoices = new Set(['sale', 'sucre', 'nature', 'animaux', 'musique', 'jeux']);
const discoveryIds = Object.fromEntries(Object.entries(discoveryCatalog.all).map(([kind, items]) =>
  [kind, new Set(items.map(item => discoveryCatalog.identifier(kind, item)))]));

app.get('/api/account/discovery-favorites', requireAuth, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette fonction est réservée aux seniors et aux aidants.' });
  }
  try {
    const { rows } = await pool.query(
      'SELECT kind, item_id FROM app_discovery_favorites WHERE user_id = $1 ORDER BY created_at DESC, item_id',
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ favorites: rows.map(row => ({ kind: row.kind, id: row.item_id })) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger vos découvertes aimées.');
  }
});

app.put('/api/account/discovery-favorites', requireAuth, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette fonction est réservée aux seniors et aux aidants.' });
  }
  const { kind, id, favorite } = req.body || {};
  if (!Object.hasOwn(discoveryIds, kind) || typeof id !== 'string' ||
      !discoveryIds[kind].has(id) || typeof favorite !== 'boolean') {
    return res.status(400).json({ error: 'Choisissez une découverte valide.' });
  }
  try {
    if (favorite) {
      await pool.query(
        'INSERT INTO app_discovery_favorites (user_id, kind, item_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [req.authUser.id, kind, id]
      );
    } else {
      await pool.query(
        'DELETE FROM app_discovery_favorites WHERE user_id = $1 AND kind = $2 AND item_id = $3',
        [req.authUser.id, kind, id]
      );
    }
    res.set('Cache-Control', 'private, no-store');
    res.json({ kind, id, favorite });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer votre choix. Réessayez.');
  }
});

app.get('/api/account/daily-interests', requireAuth, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette fonction est réservée aux seniors et aux aidants.' });
  }
  try {
    const { rows } = await pool.query('SELECT daily_interests, daily_interest_text FROM app_users WHERE id = $1', [req.authUser.id]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ interests: rows[0].daily_interests, text: rows[0].daily_interest_text || '' });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger vos centres d’intérêt.');
  }
});

app.put('/api/account/daily-interests', requireAuth, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette fonction est réservée aux seniors et aux aidants.' });
  }
  const interests = req.body?.interests;
  const text = req.body?.text;
  if (!Array.isArray(interests) || interests.length > dailyInterestChoices.size ||
      interests.some(value => typeof value !== 'string' || !dailyInterestChoices.has(value)) ||
      new Set(interests).size !== interests.length ||
      typeof text !== 'string' || text.length > 200 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
    return res.status(400).json({ error: 'Choisissez des centres d’intérêt valides.' });
  }
  try {
    const trimmed = text.trim();
    await pool.query('UPDATE app_users SET daily_interests = $1::jsonb, daily_interest_text = $2 WHERE id = $3',
      [JSON.stringify(interests), trimmed || null, req.authUser.id]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ interests, text: trimmed });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer vos centres d’intérêt.');
  }
});

app.get('/api/account/profile-photo', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT account_photo, account_photo_content_type FROM app_users WHERE id = $1',
      [req.authUser.id]
    );
    if (!rows[0]?.account_photo) return res.status(404).json({ error: 'Aucune photo de profil enregistrée.' });
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Type': rows[0].account_photo_content_type,
      'X-Content-Type-Options': 'nosniff'
    });
    res.send(rows[0].account_photo);
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger votre photo de profil.');
  }
});

const parseAccountPhoto = express.raw({ type: ['image/jpeg', 'image/png'], limit: '2mb' });
app.put('/api/account/profile-photo', requireAuth, (req, res, next) => {
  parseAccountPhoto(req, res, error => {
    if (error?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'La photo ne doit pas dépasser 2 Mo.' });
    }
    if (error) return next(error);
    next();
  });
}, async (req, res) => {
  const contentType = req.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png'].includes(contentType) || !matchesDocumentSignature(req.body, contentType)) {
    return res.status(400).json({ error: 'Choisissez une image JPEG ou PNG valide (2 Mo maximum).' });
  }
  try {
    await pool.query(
      'UPDATE app_users SET account_photo = $1, account_photo_content_type = $2 WHERE id = $3',
      [req.body, contentType, req.authUser.id]
    );
    res.json({ uploaded: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer votre photo de profil.');
  }
});

app.delete('/api/account/profile-photo', requireAuth, async (req, res) => {
  if (req.authUser.role === 'pro') {
    return res.status(403).json({ error: 'Une photo de profil est obligatoire pour les intervenants. Vous pouvez la remplacer.' });
  }
  try {
    await pool.query(
      'UPDATE app_users SET account_photo = NULL, account_photo_content_type = NULL WHERE id = $1',
      [req.authUser.id]
    );
    res.json({ deleted: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de supprimer votre photo de profil.');
  }
});

function requireFamilyAlbum(req, res, next) {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'L’album est réservé au senior et à ses aidants associés.' });
  }
  return requireAidantSeniorContext(req, res, next);
}

app.get('/api/family-album', requireAuth, requireFamilyAlbum, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT photo.id, photo.approved, photo.created_at AS "createdAt",
              photo.author_user_id AS "authorId", author.name AS "authorName",
              author.role AS "authorRole"
       FROM app_family_photos photo JOIN app_users author ON author.id = photo.author_user_id
       WHERE photo.senior_profile_id = $1
         AND (photo.approved OR $2 = 'senior' OR photo.author_user_id = $3)
       ORDER BY photo.created_at DESC, photo.id DESC`,
      [req.authUser.seniorId, req.authUser.role, req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ photos: rows });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger l’album.');
  }
});

app.get('/api/family-album/:id/photo', requireAuth, requireFamilyAlbum, async (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(404).json({ error: 'Photo introuvable.' });
  try {
    const { rows } = await pool.query(
      `SELECT file_data, content_type FROM app_family_photos
       WHERE id = $1 AND senior_profile_id = $2
         AND (approved OR $3 = 'senior' OR author_user_id = $4)`,
      [req.params.id, req.authUser.seniorId, req.authUser.role, req.authUser.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Photo introuvable.' });
    res.set({ 'Cache-Control': 'private, no-store', 'Content-Type': rows[0].content_type, 'X-Content-Type-Options': 'nosniff' });
    res.send(rows[0].file_data);
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger la photo.');
  }
});

app.post('/api/family-album', requireAuth, requireFamilyAlbum, (req, res, next) => {
  parseAccountPhoto(req, res, error => {
    if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'La photo ne doit pas dépasser 2 Mo.' });
    if (error) return next(error);
    next();
  });
}, async (req, res) => {
  const contentType = req.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png'].includes(contentType) || !matchesDocumentSignature(req.body, contentType)) {
    return res.status(400).json({ error: 'Choisissez une image JPEG ou PNG valide (2 Mo maximum).' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: activeUsers } = await client.query(
      `SELECT id FROM app_users WHERE id = $1 AND is_active = TRUE FOR SHARE`,
      [req.authUser.id]
    );
    if (!activeUsers[0]) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Ce compte n’est plus actif.' });
    }
    if (req.authUser.role === 'aidant') {
      const { rows: links } = await client.query(
        `SELECT link.senior_profile_id FROM app_aidant_senior_links link
         JOIN app_users senior ON senior.senior_id = link.senior_profile_id
         WHERE link.aidant_user_id = $1 AND link.senior_profile_id = $2
           AND link.suspended_at IS NULL AND senior.role = 'senior' AND senior.is_active = TRUE
         FOR SHARE OF link, senior`,
        [req.authUser.id, req.authUser.seniorId]
      );
      if (!links[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Ce profil senior n’est plus associé à votre compte.' });
      }
    }
    await client.query('SELECT id FROM senior_profiles WHERE id = $1 FOR UPDATE', [req.authUser.seniorId]);
    const { rows } = await client.query('SELECT COUNT(*)::int AS count FROM app_family_photos WHERE senior_profile_id = $1', [req.authUser.seniorId]);
    if (rows[0].count >= 50) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'L’album contient déjà 50 photos. Supprimez une photo avant d’en ajouter une.' });
    }
    const id = randomUUID();
    const approved = req.authUser.role === 'senior';
    await client.query(
      `INSERT INTO app_family_photos (id, senior_profile_id, author_user_id, content_type, file_data, approved)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, req.authUser.seniorId, req.authUser.id, contentType, req.body, approved]
    );
    await client.query('COMMIT');
    res.status(201).json({ id, approved });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’ajouter la photo.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/family-album/:id/approve', requireAuth, requireFamilyAlbum, async (req, res) => {
  if (req.authUser.role !== 'senior') return res.status(403).json({ error: 'Seul le senior peut accepter une photo.' });
  if (!isValidUuid(req.params.id)) return res.status(404).json({ error: 'Photo introuvable.' });
  try {
    const { rows } = await pool.query(
      `UPDATE app_family_photos SET approved = TRUE WHERE id = $1 AND senior_profile_id = $2 RETURNING id`,
      [req.params.id, req.authUser.seniorId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Photo introuvable.' });
    res.json({ approved: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’accepter la photo.');
  }
});

app.delete('/api/family-album/:id', requireAuth, requireFamilyAlbum, async (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(404).json({ error: 'Photo introuvable.' });
  try {
    const { rows } = await pool.query(
      `DELETE FROM app_family_photos WHERE id = $1 AND senior_profile_id = $2
       AND ($3 = 'senior' OR author_user_id = $4) RETURNING id`,
      [req.params.id, req.authUser.seniorId, req.authUser.role, req.authUser.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Photo introuvable.' });
    res.json({ deleted: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de supprimer la photo.');
  }
});

app.get('/api/calendar/google/callback', async (req, res) => {
  const { code, state, error: authorizationError } = req.query;
  if (typeof state !== 'string' || state.length > 256) {
    return redirectCalendarResult(res, 'error');
  }
  try {
    await authService.ensureSchema();
    const { rows } = await pool.query(
      `DELETE FROM app_google_calendar_oauth_states
       WHERE state_hash = $1 AND expires_at > CURRENT_TIMESTAMP
       RETURNING user_id`,
      [hashOAuthState(state)]
    );
    if (!rows[0]) return redirectCalendarResult(res, 'error');
    if (authorizationError || typeof code !== 'string' || !code) {
      return redirectCalendarResult(res, 'denied');
    }

    const refreshToken = await googleCalendar.exchangeAuthorizationCode(code);
    const { rows: updated } = await pool.query(
      `UPDATE app_users
       SET google_calendar_refresh_token = $2,
           google_calendar_connected_at = CURRENT_TIMESTAMP,
           planning_google_sync_enabled = FALSE
       WHERE id = $1 AND role = 'pro'
         AND verification_status = 'approved' AND is_active = TRUE
       RETURNING id`,
      [rows[0].user_id, googleCalendar.encryptRefreshToken(refreshToken)]
    );
    return redirectCalendarResult(res, updated[0] ? 'connected' : 'error');
  } catch (callbackError) {
    console.error('Connexion Google Calendar impossible :', callbackError);
    return redirectCalendarResult(res, 'error');
  }
});

app.get('/api/agenda/google/callback', async (req, res) => {
  const { code, state, error: authorizationError } = req.query;
  if (authorizationError) return redirectPersonalCalendarResult(res, 'denied');
  try {
    await personalGoogleConnection.complete({ state, code });
    return redirectPersonalCalendarResult(res, 'connected');
  } catch (error) {
    console.error('Connexion de l’agenda Google personnel impossible :', error);
    return redirectPersonalCalendarResult(res, 'error');
  }
});

app.get('/api/agenda/google/status', requireAuth, async (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT connection.owner_user_id IS NOT NULL AS connected,
              selected.calendar_id, selected.sync_token IS NOT NULL AS synchronized
       FROM app_users account
       LEFT JOIN app_personal_google_connections connection ON connection.owner_user_id = account.id
       LEFT JOIN app_personal_google_calendars selected ON selected.owner_user_id = account.id
       WHERE account.id = $1`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({
      configured: googleCalendar.isPersonalConfigured(),
      connected: Boolean(rows[0]?.connected),
      calendars: rows.filter(row => row.calendar_id).map(row => ({
        id: row.calendar_id, synchronized: row.synchronized
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de vérifier la connexion à Google Agenda.');
  }
});

app.post('/api/agenda/google/connect', requireAuth, async (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  if (!googleCalendar.isPersonalConfigured()) {
    return res.status(503).json({ error: 'La connexion Google Agenda personnelle n’est pas encore configurée.' });
  }
  try {
    const sessionHash = createHash('sha256').update(req.authToken).digest('hex');
    const result = await personalGoogleConnection.begin({
      userId: req.authUser.id, sessionHash, consent: req.body?.consent === true
    });
    res.set('Cache-Control', 'private, no-store');
    res.json(result);
  } catch (error) {
    sendApiError(res, error, 'Impossible de démarrer la connexion à Google Agenda.');
  }
});

app.get('/api/agenda/google/calendars', requireAuth, async (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  try {
    const sessionHash = createHash('sha256').update(req.authToken).digest('hex');
    const { calendars } = await personalGoogleConnection.listCalendars({
      userId: req.authUser.id, sessionHash
    });
    const { rows: selected } = await pool.query(
      `SELECT calendar_id, sync_token IS NOT NULL AS synchronized
       FROM app_personal_google_calendars WHERE owner_user_id = $1`,
      [req.authUser.id]
    );
    const selectedById = new Map(selected.map(row => [row.calendar_id, row.synchronized]));
    res.set('Cache-Control', 'private, no-store');
    res.json({
      calendars: calendars.map(calendar => ({
        ...calendar,
        selected: selectedById.has(calendar.id),
        synchronized: selectedById.get(calendar.id) === true
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les agendas Google.');
  }
});

app.post('/api/agenda/google/calendars/select', requireAuth, async (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  try {
    const sessionHash = createHash('sha256').update(req.authToken).digest('hex');
    const result = await personalGoogleConnection.selectCalendar({
      userId: req.authUser.id, sessionHash, calendarId: req.body?.calendarId,
      consent: req.body?.consent === true
    });
    res.set('Cache-Control', 'private, no-store');
    res.json(result);
  } catch (error) {
    sendApiError(res, error, 'Impossible de sélectionner cet agenda Google.');
  }
});

app.get('/api/agenda/google/conflicts/preview', requireAuth, async (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  try {
    const sessionHash = createHash('sha256').update(req.authToken).digest('hex');
    const options = {
      pool, calendar: googleCalendar, ownerUserId: req.authUser.id, sessionHash,
      calendarId: req.query.calendarId, runId: req.query.runId, eventId: req.query.eventId
    };
    const preview = req.query.reviewType === 'deletion'
      ? await previewSimpleGoogleDeletion(options)
      : await previewSimpleGoogleConflict(options);
    res.set('Cache-Control', 'private, no-store');
    res.json(preview);
  } catch (error) {
    sendApiError(res, error, 'Impossible de comparer les versions du rendez-vous.');
  }
});

app.post('/api/agenda/google/conflicts/decision', requireAuth, async (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  try {
    const sessionHash = createHash('sha256').update(req.authToken).digest('hex');
    const decision = await recordSimpleGoogleConflictDecision({
      pool, calendar: googleCalendar, ownerUserId: req.authUser.id, sessionHash,
      calendarId: req.body?.calendarId, runId: req.body?.runId, eventId: req.body?.eventId,
      choice: req.body?.choice, confirmed: req.body?.confirmed, expected: req.body?.expected,
      reviewType: req.body?.reviewType
    });
    res.set('Cache-Control', 'private, no-store');
    res.json(decision);
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer votre choix.');
  }
});

app.post('/api/agenda/google/sync', requireAuth, async (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  const calendarId = req.body?.calendarId;
  if (typeof calendarId !== 'string' || !calendarId.trim()) {
    return res.status(400).json({ error: 'Choisissez un agenda Google à synchroniser.' });
  }
  const requestedRunId = req.body?.runId;
  if (requestedRunId !== undefined &&
      (typeof requestedRunId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestedRunId))) {
    return res.status(400).json({ error: 'La collecte à reprendre est invalide.' });
  }
  let runId = requestedRunId;
  try {
    const { rows } = await pool.query(
      `SELECT sync_token FROM app_personal_google_calendars
       WHERE owner_user_id = $1 AND calendar_id = $2 AND consent_id IS NOT NULL`,
      [req.authUser.id, calendarId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Cet agenda Google n’est pas sélectionné.' });
    const options = { pool, calendar: googleCalendar, ownerUserId: req.authUser.id, calendarId };
    const initial = rows[0].sync_token === null;
    if (runId) {
      const { rows: pendingRuns } = await pool.query(
        `SELECT run_kind FROM app_personal_google_import_runs
         WHERE id = $1 AND owner_user_id = $2 AND calendar_id = $3 AND state = 'ready'`,
        [runId, req.authUser.id, calendarId]
      );
      if (!pendingRuns.length) return res.status(409).json({ error: 'La collecte à reprendre a expiré.' });
      if (pendingRuns[0].run_kind === 'initial') {
        await applyInitialPersonalGoogleImport({ pool, ownerUserId: req.authUser.id, calendarId, runId });
      } else if (pendingRuns[0].run_kind === 'incremental') {
        const sessionHash = createHash('sha256').update(req.authToken).digest('hex');
        const { rows: decisions } = await pool.query(
          `SELECT decision_id, event_id FROM app_personal_google_conflict_decisions
           WHERE run_id = $1 ORDER BY event_id COLLATE "C"`,
          [runId]
        );
        for (const decision of decisions) {
          try {
            await verifySimpleGoogleConflictDecision({
              ...options, sessionHash, decisionId: decision.decision_id
            });
          } catch (error) {
            if (error.status !== 409) throw error;
            await cancelGoogleConflictDecision({
              ...options, sessionHash, decisionId: decision.decision_id, confirmed: true
            });
            await pool.query(
              `DELETE FROM app_personal_google_pending_conflicts
               WHERE run_id = $1 AND event_id = $2`,
              [runId, decision.event_id]
            );
          }
        }
        await applyPersonalGoogleChanges({ ...options, runId, allowResolvedConflicts: true });
      } else {
        return res.status(409).json({ error: 'Ce type de collecte ne peut pas être repris.' });
      }
    } else {
      const staged = initial
        ? await stageGoogleCalendarImport(options)
        : await stageGoogleCalendarChanges(options);
      runId = staged.runId;
      if (initial) await applyInitialPersonalGoogleImport({ pool, ownerUserId: req.authUser.id, calendarId, runId });
      else await applyPersonalGoogleChanges({ ...options, runId });
    }
    res.set('Cache-Control', 'private, no-store');
    res.json({ synchronized: true, initial });
  } catch (error) {
    if (error.eventId && error.message === 'Une suppression Google nécessite une décision avant toute modification locale.') {
      return res.status(409).json({
        error: 'Google a supprimé un rendez-vous. Choisissez si vous souhaitez le conserver ici ou le supprimer aussi de votre agenda.',
        reviewRequired: true, reviewType: 'deletion', runId, eventId: error.eventId
      });
    }
    if (error.eventId && error.message === 'Les deux versions de cet événement ont changé et nécessitent une décision.') {
      return res.status(409).json({
        error: 'Un rendez-vous a été modifié dans les deux agendas. Examinez les deux versions avant de relancer la synchronisation.',
        reviewRequired: true, runId: requestedRunId || runId, eventId: error.eventId
      });
    }
    if (error.message === 'Cet événement Google ne peut pas encore être importé sans perte.') {
      return res.status(422).json({
        error: 'Un événement Google ne peut pas être importé sans perte. Aucun rendez-vous n’a été ajouté ni modifié.'
      });
    }
    if (error.message === 'Une suppression Google nécessite une confirmation avant toute modification locale.') {
      return res.status(409).json({
        error: 'Une suppression dans Google Agenda demande une décision explicite. Aucun changement local n’a été appliqué.'
      });
    }
    if (error.message === 'Les deux versions de cet événement ont changé et nécessitent une décision.' ||
        error.message === 'Cet événement Google nécessite une décision avant le rapprochement.') {
      return res.status(409).json({
        error: 'Un rendez-vous a été modifié dans les deux agendas. Examinez les deux versions avant de relancer la synchronisation.'
      });
    }
    sendApiError(res, error, 'Impossible de synchroniser les rendez-vous Google Agenda.');
  }
});

app.get('/api/calendar/google/status', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'La connexion Google Calendar est réservée aux intervenants.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT google_calendar_connected_at
       FROM app_users WHERE id = $1`,
      [req.authUser.id]
    );
    res.json({
      configured: googleCalendar.isConfigured(),
      connected: Boolean(rows[0]?.google_calendar_connected_at),
      connectedAt: rows[0]?.google_calendar_connected_at || null
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de vérifier la connexion Google Calendar.');
  }
});

app.post('/api/calendar/google/connect', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'La connexion Google Calendar est réservée aux intervenants.' });
  }
  if (!googleCalendar.isConfigured()) {
    return res.status(503).json({ error: 'Google Calendar n’est pas encore configuré par l’administrateur.' });
  }
  const state = randomBytes(32).toString('base64url');
  try {
    await pool.query(
      `DELETE FROM app_google_calendar_oauth_states
       WHERE user_id = $1 OR expires_at <= CURRENT_TIMESTAMP`,
      [req.authUser.id]
    );
    await pool.query(
      `INSERT INTO app_google_calendar_oauth_states (state_hash, user_id, expires_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '10 minutes')`,
      [hashOAuthState(state), req.authUser.id]
    );
    res.json({ authorizationUrl: googleCalendar.authorizationUrl(state) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de démarrer la connexion Google Calendar.');
  }
});

app.get('/api/calendar/planning/status', requireAuth, async (req, res) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    const settings = await planningGoogleSync.getSettings(req.authUser);
    res.json({
      ...settings,
      workerError: planningSyncWorkerStarted ? settings.workerError
        : 'Le service de synchronisation du planning n’est pas démarré.'
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de vérifier la synchronisation du planning.');
  }
});

app.post('/api/calendar/planning/status', requireAuth, async (req, res) => {
  try {
    res.json(await planningGoogleSync.setEnabled(req.authUser, req.body?.enabled));
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier la synchronisation du planning.');
  }
});

app.get('/api/calendar/planning/requests', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès aux modifications de l’agenda refusé.' });
  }
  try {
    res.set('Cache-Control', 'private, no-store');
    res.json({ requests: await planningGoogleSync.list(req.authUser) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les modifications Google.');
  }
});

app.post('/api/calendar/planning/requests/:id', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant', 'pro'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Réponse à la modification non autorisée.' });
  }
  if (!isValidUuid(req.params.id)) {
    return res.status(400).json({ error: 'Identifiant de modification invalide.' });
  }
  try {
    res.json(await planningGoogleSync.respond(req.authUser, req.params.id, req.body?.decision));
  } catch (error) {
    sendApiError(res, error, 'Impossible de répondre à la modification Google.');
  }
});

app.post('/api/calendar/planning/confirm-reconnect', requireAuth, async (req, res) => {
  if (req.body?.sameCalendar !== true) {
    return res.status(400).json({ error: 'Confirmez que vous avez reconnecté le même agenda Google.' });
  }
  try {
    await planningGoogleSync.confirmReconnect(req.authUser);
    res.json({ confirmed: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de reprendre la synchronisation Google.');
  }
});

app.post('/api/calendar/planning/change-calendar', requireAuth, async (req, res) => {
  if (req.body?.newCalendar !== true) {
    return res.status(400).json({ error: 'Confirmez que vous avez connecté un autre agenda Google.' });
  }
  try {
    await planningGoogleSync.changeCalendar(req.authUser);
    res.json({ confirmed: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de changer d’agenda Google.');
  }
});

app.get('/api/directory/profile', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Le profil annuaire est réservé aux intervenants.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT directory_listed, directory_activity, directory_description, directory_city,
              profile_photo_url,
              appointment_duration_minutes, appointment_timezone, appointment_weekly_hours,
              google_calendar_connected_at, home_latitude, home_longitude, service_radius_km
       FROM app_users WHERE id = $1`,
      [req.authUser.id]
    );
    const profile = rows[0];
    if (!profile) return res.status(404).json({ error: 'Compte intervenant introuvable.' });
    res.set('Cache-Control', 'private, no-store');
    res.json({
      listed: profile.directory_listed,
      activity: profile.directory_activity || '',
      city: profile.directory_city || '',
      description: profile.directory_description || '',
      photoUrl: profile.profile_photo_url || null,
      durationMinutes: profile.appointment_duration_minutes,
      timeZone: profile.appointment_timezone,
      weeklyAvailability: profile.appointment_weekly_hours,
      calendarConnected: Boolean(profile.google_calendar_connected_at),
      hasHomeLocation: profile.home_latitude !== null && profile.home_longitude !== null,
      serviceRadiusKm: profile.service_radius_km
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger votre profil annuaire.');
  }
});

app.put('/api/directory/profile', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Le profil annuaire est réservé aux intervenants.' });
  }
  const { listed, activity, city, description, photoUrl, durationMinutes, timeZone, weeklyAvailability } = req.body || {};
  if (typeof listed !== 'boolean' || !Number.isInteger(durationMinutes) ||
      durationMinutes < 15 || durationMinutes > 240 || durationMinutes % 15 !== 0 ||
      !isValidTimeZone(timeZone)) {
    return res.status(400).json({ error: 'Vérifiez votre choix d’affichage, la durée et le fuseau horaire.' });
  }
  let normalizedActivity = null;
  let normalizedCity = null;
  let normalizedDescription = null;
  let normalizedPhotoUrl = null;
  let normalizedHours;
  try {
    if (typeof activity !== 'string' || activity.trim().length > 160 ||
        typeof city !== 'string' || city.trim().length > 120 ||
        typeof description !== 'string' || description.trim().length > 500) {
      throw new AuthError(400, 'Vérifiez votre activité, votre ville et votre présentation.');
    }
    normalizedActivity = activity.trim() || null;
    normalizedCity = city.trim() || null;
    normalizedDescription = description.trim() || null;
    normalizedPhotoUrl = normalizeProfilePhotoUrl(photoUrl);
    normalizedHours = normalizeWeeklyAvailability(weeklyAvailability);
  } catch (error) {
    return sendApiError(res, error, 'Vérifiez votre activité, votre photo et vos horaires.');
  }

  if (listed && (!normalizedActivity || !normalizedCity || normalizedHours.length === 0)) {
    return res.status(400).json({ error: 'Pour publier votre profil, indiquez une activité, une ville et au moins un horaire de rendez-vous.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_users
       SET directory_listed = $2,
           directory_activity = $3,
           directory_city = $4,
           directory_description = $5,
           profile_photo_url = $6,
           appointment_duration_minutes = $7,
           appointment_timezone = $8,
           appointment_weekly_hours = $9::jsonb
       WHERE id = $1 AND role = 'pro'
         AND ($2 = FALSE OR (
           verification_status = 'approved'
           AND is_active = TRUE
           AND home_latitude IS NOT NULL
           AND home_longitude IS NOT NULL
         ))
       RETURNING directory_listed` ,
      [
        req.authUser.id,
        listed,
        normalizedActivity,
        normalizedCity,
        normalizedDescription,
        normalizedPhotoUrl,
        durationMinutes,
        timeZone,
        JSON.stringify(normalizedHours)
      ]
    );
    if (!rows[0]) {
      return res.status(409).json({
        error: 'Pour publier l’annuaire, votre dossier doit être validé et votre domicile enregistré.'
      });
    }
    res.json({ listed: rows[0].directory_listed });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer votre profil annuaire.');
  }
});

const externalProfessionalFields = {
  name: 120, activity: 160, phone: 32, email: 254, address: 200, city: 80, postalCode: 10
};

function normalizeExternalProfessional(body) {
  const value = {};
  for (const [field, max] of Object.entries(externalProfessionalFields)) {
    const raw = body?.[field];
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      throw new AuthError(400, 'Les champs doivent être du texte.');
    }
    const text = (raw || '').trim();
    if (text.length > max) throw new AuthError(400, `Le champ « ${field} » est trop long.`);
    value[field] = text || null;
  }
  if (!value.name || value.name.length < 2 || !value.activity) {
    throw new AuthError(400, 'Indiquez au moins le nom et l’activité.');
  }
  if (!value.phone && !value.email) {
    throw new AuthError(400, 'Indiquez au moins un téléphone ou un e-mail.');
  }
  if (value.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) {
    throw new AuthError(400, 'Adresse e-mail invalide.');
  }
  return value;
}

function prepareExternalProfessionalImport(items) {
  if (!Array.isArray(items) || !items.length) throw new AuthError(400, 'Liste invalide.');
  if (items.length > 500) throw new AuthError(400, 'L’import est limité à 500 lignes. Aucune ligne n’a été ajoutée.');
  const rows = items.map((item, index) => {
    try {
      return { line: index + 1, professional: normalizeExternalProfessional(item), error: null };
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      return { line: index + 1, professional: null, error: error.message };
    }
  });
  const ready = rows.filter(row => row.professional).length;
  return { rows, ready, rejected: rows.length - ready };
}

app.post('/api/admin/external-professionals/import-preview', requireAuth, requireAdmin, (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    res.json(prepareExternalProfessionalImport(req.body?.items));
  } catch (error) {
    sendApiError(res, error, 'Impossible de prévisualiser l’import.');
  }
});

app.get('/api/admin/external-professionals', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, activity, phone, email, address, city, postal_code
       FROM app_external_professionals ORDER BY name ASC, id ASC`
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({
      professionals: rows.map(row => ({
        id: row.id, name: row.name, activity: row.activity, phone: row.phone, email: row.email,
        address: row.address, city: row.city, postalCode: row.postal_code
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les intervenants extérieurs.');
  }
});

app.post('/api/admin/external-professionals', requireAuth, requireAdmin, async (req, res) => {
  try {
    const value = normalizeExternalProfessional(req.body);
    await pool.query(
      `INSERT INTO app_external_professionals
         (id, name, activity, phone, email, address, city, postal_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [randomUUID(), value.name, value.activity, value.phone, value.email,
        value.address, value.city, value.postalCode]
    );
    res.status(201).json({ created: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’ajouter cet intervenant.');
  }
});

app.post('/api/admin/external-professionals/import', requireAuth, requireAdmin, async (req, res) => {
  try {
    const prepared = prepareExternalProfessionalImport(req.body?.items);
    const records = prepared.rows.filter(row => row.professional).map(({ professional: value }) =>
      [randomUUID(), value.name, value.activity, value.phone, value.email, value.address, value.city, value.postalCode]);
    const rejectedLines = prepared.rows.filter(row => row.error).map(({ line, error }) => ({ line, error }));
    if (records.length) {
      const placeholders = records.map((record, index) => `(${record.map((_, column) => `$${index * record.length + column + 1}`).join(',')})`);
      await pool.query(
        `INSERT INTO app_external_professionals
           (id, name, activity, phone, email, address, city, postal_code)
         VALUES ${placeholders.join(',')}`,
        records.flat()
      );
    }
    res.status(201).json({ imported: records.length, rejected: rejectedLines.length, rejectedLines });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’importer la liste.');
  }
});

app.patch('/api/admin/external-professionals/:id', requireAuth, requireAdmin, async (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Identifiant invalide.' });
  try {
    const value = normalizeExternalProfessional(req.body);
    const { rowCount } = await pool.query(
      `UPDATE app_external_professionals SET name = $2, activity = $3, phone = $4, email = $5,
         address = $6, city = $7, postal_code = $8 WHERE id = $1`,
      [req.params.id, value.name, value.activity, value.phone, value.email, value.address, value.city, value.postalCode]);
    if (!rowCount) return res.status(404).json({ error: 'Intervenant introuvable.' });
    res.json({ updated: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier cet intervenant.');
  }
});

const PUBLIC_DIRECTORY_ACTIVITY_CODES = {
  'coiff': '96.02A',
  'esthetic|beaute|manucure': '96.02B',
  'infirm': '86.90D',
  'kine|masseur': '86.90E',
  'ambulan': '86.90A',
  'dentist': '86.23Z',
  'medecin|generaliste': '86.21Z',
  'pharmac': '47.73Z',
  'aide a domicile|aide-menager|aide menager': '88.10A',
  'taxi': '49.32Z',
  'plombi': '43.22A',
  'electricien': '43.21A',
  'menage|nettoyage': '81.21Z'
};

const PUBLIC_DIRECTORY_ARRONDISSEMENTS = {
  '75056': Array.from({ length: 20 }, (_, index) => `751${String(index + 1).padStart(2, '0')}`),
  '69123': Array.from({ length: 9 }, (_, index) => `693${81 + index}`),
  '13055': Array.from({ length: 16 }, (_, index) => `132${String(index + 1).padStart(2, '0')}`)
};

app.get('/api/admin/external-professionals/lookup/:siret', requireAuth, requireAdmin, async (req, res) => {
  const siret = req.params.siret.replace(/\s/g, '');
  if (!/^\d{14}$/.test(siret)) {
    return res.status(400).json({ error: 'Un SIRET contient 14 chiffres.' });
  }
  try {
    const response = await fetch(
      `https://recherche-entreprises.api.gouv.fr/search?q=${siret}&per_page=1`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!response.ok) throw new Error('Service indisponible');
    const data = await response.json();
    const company = data.results?.[0];
    const place = [company?.siege, ...(company?.matching_etablissements || [])]
      .find(item => item?.siret === siret);
    if (!company || !place) return res.status(404).json({ error: 'SIRET introuvable.' });
    res.json({
      name: company.nom_complet,
      address: [place.numero_voie, place.type_voie, place.libelle_voie].filter(Boolean).join(' '),
      postalCode: place.code_postal || '',
      city: place.libelle_commune || '',
      active: place.etat_administratif === 'A'
    });
  } catch (error) {
    res.status(502).json({ error: 'Recherche SIRET indisponible pour le moment.' });
  }
});

app.delete('/api/admin/external-professionals/:id', requireAuth, requireAdmin, async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    return res.status(400).json({ error: 'Identifiant invalide.' });
  }
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM app_external_professionals WHERE id = $1',
      [req.params.id]
    );
    if (!rowCount) return res.status(404).json({ error: 'Intervenant introuvable.' });
    res.json({ deleted: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de supprimer cet intervenant.');
  }
});

app.post('/api/directory/search', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’annuaire non autorisé.' });
  }
  if (req.authUser.role === 'pro' && req.authUser.verificationStatus !== 'approved') {
    return res.status(403).json({ error: 'Compte professionnel en attente de validation.' });
  }
  const query = typeof req.body?.q === 'string' ? req.body.q.trim() : '';
  const latitude = req.body?.latitude === undefined || req.body.latitude === null
    ? null
    : Number(req.body.latitude);
  const longitude = req.body?.longitude === undefined || req.body.longitude === null
    ? null
    : Number(req.body.longitude);
  const radiusKm = req.body?.radiusKm === undefined || req.body.radiusKm === null
    ? null
    : req.body.radiusKm;
  const availableDay = req.body?.availableDay === undefined || req.body.availableDay === null
    ? null
    : req.body.availableDay;
  const limit = Math.min(30, Math.max(1, Number.parseInt(req.body?.limit, 10) || 20));
  const offset = Math.max(0, Number.parseInt(req.body?.offset, 10) || 0);
  if (query.length > 120 || offset > 10000 ||
      (req.body?.postalCodeProvided !== undefined && typeof req.body.postalCodeProvided !== 'boolean') ||
      ((latitude === null) !== (longitude === null)) ||
      (latitude !== null && !hasValidCoordinates(latitude, longitude)) ||
      (radiusKm !== null && (!Number.isInteger(radiusKm) || radiusKm < 1 || radiusKm > 500 || latitude === null)) ||
      (availableDay !== null && (!Number.isInteger(availableDay) || availableDay < 0 || availableDay > 6))) {
    return res.status(400).json({ error: 'Vérifiez le filtre ou la position de recherche.' });
  }
  try {
    const { rows } = await pool.query(
      `WITH matches AS (
       SELECT id, name, directory_activity, directory_description, directory_city, profile_photo_url, service_radius_km,
              appointment_duration_minutes, appointment_timezone, appointment_weekly_hours, created_at,
              CASE WHEN $2::double precision IS NULL THEN NULL ELSE
                6371 * 2 * asin(sqrt(LEAST(1,
                  power(sin(radians(home_latitude - $2) / 2), 2) +
                  cos(radians($2)) * cos(radians(home_latitude)) *
                  power(sin(radians(home_longitude - $3) / 2), 2)
                )))
              END AS exact_distance_km
       FROM app_users
       WHERE role = 'pro'
         AND is_active = TRUE
         AND verification_status = 'approved'
         AND directory_listed = TRUE
         AND home_latitude IS NOT NULL AND home_longitude IS NOT NULL
         AND ($1 = '' OR name ILIKE '%' || $1 || '%'
              OR directory_activity ILIKE '%' || $1 || '%'
              OR directory_description ILIKE '%' || $1 || '%')
           AND ($7::integer IS NULL OR EXISTS (
             SELECT 1
             FROM jsonb_array_elements(COALESCE(appointment_weekly_hours, '[]'::jsonb)) availability
             WHERE availability->>'dayOfWeek' = $7::text
           ))
       )
       SELECT *, round(exact_distance_km::numeric)::integer AS distance_km
       FROM matches
       WHERE $6::double precision IS NULL OR exact_distance_km <= $6
       ORDER BY exact_distance_km ASC NULLS LAST, created_at DESC, id ASC
       LIMIT $4 OFFSET $5`,
      [query, latitude, longitude, limit + 1, offset, radiusKm, availableDay]
    );
    const hasMore = rows.length > limit;
    let externalProfessionals = [];
    let searchCity = typeof req.body?.city === 'string' ? req.body.city.trim().slice(0, 80) : '';
    let searchPostalCode = typeof req.body?.postalCode === 'string' ? req.body.postalCode.trim().slice(0, 10) : '';
    let searchCommuneCode = typeof req.body?.communeCode === 'string' ? req.body.communeCode.trim().slice(0, 5) : '';
    const postalCodeProvided = req.body?.postalCodeProvided !== false && /^\d{5}$/.test(searchPostalCode);
    let localityStatus = 'not_requested';
    let publicDirectoryStatus = 'not_requested';
    if (offset === 0 && latitude !== null && !searchCity && !searchPostalCode) {
      try {
        const geo = await fetch(
          `https://geo.api.gouv.fr/communes?lat=${latitude}&lon=${longitude}&fields=code,nom,codesPostaux`,
          { signal: AbortSignal.timeout(3000) }
        );
        if (!geo.ok) throw new Error('Service de communes indisponible');
        const communes = await geo.json();
        if (!Array.isArray(communes)) throw new Error('Réponse de communes invalide');
        const commune = communes[0];
        searchCity = typeof commune?.nom === 'string' ? commune.nom : '';
        searchCommuneCode = typeof commune?.code === 'string' ? commune.code : '';
        searchPostalCode = typeof commune?.codesPostaux?.[0] === 'string' ? commune.codesPostaux[0] : '';
        localityStatus = searchCity || searchPostalCode ? 'available' : 'unavailable';
      } catch (error) {
        localityStatus = 'unavailable';
        console.warn('Recherche de commune indisponible.');
      }
    }
    if (offset === 0 && availableDay === null && (latitude === null || searchCity || searchPostalCode)) {
      const { rows: externals } = await pool.query(
        `SELECT id, name, activity, phone, email, address, city, postal_code
         FROM app_external_professionals
         WHERE ($1 = '' OR name ILIKE '%' || $1 || '%' OR activity ILIKE '%' || $1 || '%')
           AND (($2 = '' AND $3 = '') OR ($3 <> '' AND postal_code LIKE left($3, 2) || '%')
                OR ($2 <> '' AND lower(city) = lower($2)))
         ORDER BY name ASC LIMIT 30`,
        [query, searchCity, searchPostalCode]
      );
      externalProfessionals = externals.map(row => ({
        id: row.id,
        name: row.name,
        activity: row.activity,
        description: null,
        photoUrl: null,
        serviceRadiusKm: null,
        verified: false,
        external: true,
        phone: row.phone,
        email: row.email,
        address: [row.address, row.postal_code].filter(Boolean).join(', ') || null,
        city: row.city || null,
        distanceKm: null
      }));
    }
    if (offset === 0 && availableDay === null) {
      const { rows: pending } = await pool.query(
        `SELECT id, name, verification_status, directory_activity, directory_description, directory_city, profile_photo_url,
                service_radius_km, appointment_duration_minutes, appointment_timezone,
                appointment_weekly_hours
         FROM app_users
         WHERE role = 'pro' AND is_active = TRUE AND verification_status = 'pending'
           AND directory_listed = TRUE AND COALESCE(directory_activity, '') <> ''
           AND ($1 = '' OR name ILIKE '%' || $1 || '%' OR directory_activity ILIKE '%' || $1 || '%')
         ORDER BY name ASC LIMIT 30`,
        [query]
      );
      externalProfessionals.push(...pending.map(row => ({
        id: row.id,
        name: row.name,
        activity: row.directory_activity,
        description: row.directory_description,
        city: row.directory_city || null,
        photoUrl: row.profile_photo_url || null,
        serviceRadiusKm: row.service_radius_km,
        durationMinutes: row.appointment_duration_minutes,
        timeZone: row.appointment_timezone,
        weeklyAvailability: normalizeWeeklyAvailability(row.appointment_weekly_hours || []),
        verificationStatus: row.verification_status,
        verified: false,
        external: true,
        phone: null,
        address: null,
        distanceKm: null
      })));
    }
    if (offset === 0 && availableDay === null && query &&
        (/^\d{5}$/.test(searchPostalCode) || /^[0-9AB]{5}$/i.test(searchCommuneCode))) {
      try {
        const arrondissements = PUBLIC_DIRECTORY_ARRONDISSEMENTS[searchCommuneCode];
        const arrondissementPostalCode = arrondissements?.some((_, index) =>
          searchPostalCode === `${searchCommuneCode.slice(0, 2)}0${String(index + 1).padStart(2, '0')}`
        );
        const place = arrondissements
          ? postalCodeProvided && arrondissementPostalCode
            ? `code_postal=${searchPostalCode}`
            : `code_commune=${[searchCommuneCode, ...arrondissements].join(',')}`
          : /^[0-9AB]{5}$/i.test(searchCommuneCode)
            ? `code_commune=${searchCommuneCode}` : `code_postal=${searchPostalCode}`;
        const normalizedQuery = query.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        const naf = Object.entries(PUBLIC_DIRECTORY_ACTIVITY_CODES)
          .find(([pattern]) => new RegExp(pattern).test(normalizedQuery))?.[1];
        const criteria = naf ? `activite_principale=${naf}` : `q=${encodeURIComponent(query)}`;
        const response = await fetch(
          `https://recherche-entreprises.api.gouv.fr/search?${criteria}&${place}&etat_administratif=A&per_page=15`,
          { signal: AbortSignal.timeout(4000) }
        );
        if (!response.ok) throw new Error('Annuaire public indisponible');
        const data = await response.json();
        if (!Array.isArray(data?.results)) throw new Error('Réponse de l’annuaire public invalide');
        const found = data.results.map(company => ({
            company,
            place: (company.matching_etablissements || []).find(item => item.etat_administratif === 'A')
          })).filter(item => item.place);
        externalProfessionals.push(...found.map(({ company, place }) => {
            const declaredActivity = typeof company.libelle_activite_principale === 'string'
              ? company.libelle_activite_principale.trim() : '';
            return {
              id: `sirene-${place.siret || company.siren}`, name: company.nom_complet,
              activity: declaredActivity || query,
              activitySource: declaredActivity ? 'sirene' : 'search',
              source: 'sirene',
              description: null, photoUrl: null, serviceRadiusKm: null, verified: false, external: true,
              phone: null, email: null,
              address: [place.numero_voie, place.type_voie, place.libelle_voie, place.code_postal].filter(Boolean).join(' ') || null,
              city: place.libelle_commune || null,
              distanceKm: null
            };
          }));
        publicDirectoryStatus = 'available';
      } catch (error) {
        publicDirectoryStatus = 'unavailable';
        console.warn('Recherche dans l’annuaire public indisponible.');
      }
    }
    if (offset === 0 && availableDay === null && query && process.env.GOOGLE_PLACES_API_KEY) {
      try {
        const googleResults = await searchGooglePlaces({
          apiKey: process.env.GOOGLE_PLACES_API_KEY,
          query,
          city: searchCity,
          postalCode: searchPostalCode,
          latitude,
          longitude,
          radiusKm: radiusKm || 30,
          languageCode: req.body?.languageCode === 'en' ? 'en' : 'fr'
        });
        externalProfessionals = mergeExternalProfessionals([externalProfessionals, googleResults]);
        publicDirectoryStatus = 'available';
      } catch (error) {
        if (publicDirectoryStatus !== 'available') publicDirectoryStatus = 'unavailable';
        console.warn('Recherche Google Places indisponible.');
      }
    }
    res.set('Cache-Control', 'private, no-store');
    res.json({
      professionals: [...rows.slice(0, limit).map(row => ({
        id: row.id,
        name: row.name,
        activity: row.directory_activity,
        description: row.directory_description,
        city: row.directory_city || null,
        photoUrl: row.profile_photo_url || null,
        serviceRadiusKm: row.service_radius_km,
        durationMinutes: row.appointment_duration_minutes,
        timeZone: row.appointment_timezone,
        weeklyAvailability: normalizeWeeklyAvailability(row.appointment_weekly_hours || []),
        verificationStatus: 'approved',
        verified: true,
        distanceKm: row.distance_km
      })), ...externalProfessionals],
      localityStatus,
      publicDirectoryStatus,
      hasMore,
      nextOffset: hasMore ? offset + limit : null
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger l’annuaire des professionnels.');
  }
});

app.get('/api/directory/:professionalId/availability', requireAuth, async (req, res) => {
  const isProfessionalOwner = req.authUser.role === 'pro' && req.authUser.id === req.params.professionalId;
  if (!['senior', 'aidant'].includes(req.authUser.role) && !isProfessionalOwner) {
    return res.status(403).json({ error: 'Les disponibilités sont réservées aux participants du rendez-vous.' });
  }
  const date = req.query.date;
  if (!isValidUuid(req.params.professionalId) || !isValidIsoDate(date)) {
    return res.status(400).json({ error: 'Choisissez un intervenant et une date valides.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT appointment_timezone, appointment_weekly_hours, appointment_duration_minutes,
              google_calendar_refresh_token
       FROM app_users
       WHERE id = $1 AND role = 'pro' AND is_active = TRUE
         AND verification_status = 'approved' AND directory_listed = TRUE`,
      [req.params.professionalId]
    );
    const professional = rows[0];
    if (!professional) {
      return res.status(404).json({ error: 'Cet intervenant n’est plus disponible dans l’annuaire.' });
    }
    const range = getDailyRange(date, professional.appointment_timezone);
    const now = new Date();
    const maximumDate = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    if (!range.start || !range.end || range.end <= now || range.start > maximumDate) {
      return res.status(400).json({ error: 'Choisissez une date entre aujourd’hui et dans 60 jours.' });
    }
    const accessToken = await getCalendarAccessToken(professional.google_calendar_refresh_token);
    const busyIntervals = await getProfessionalBusyIntervals(
      pool,
      req.params.professionalId,
      range.start,
      range.end,
      accessToken
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({
      date,
      timeZone: professional.appointment_timezone,
      durationMinutes: professional.appointment_duration_minutes,
      slots: availableSlots({
        date,
        timeZone: professional.appointment_timezone,
        weeklyAvailability: normalizeWeeklyAvailability(professional.appointment_weekly_hours),
        durationMinutes: professional.appointment_duration_minutes,
        busyIntervals
      }).filter(slot => new Date(slot.start) <= maximumDate)
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de vérifier les disponibilités Google Calendar.');
  }
});

app.post('/api/directory/:professionalId/bookings', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'La réservation est réservée aux seniors et aux aidants.' });
  }
  if (!isValidUuid(req.params.professionalId) ||
      typeof req.body?.start !== 'string' ||
      !Number.isFinite(Date.parse(req.body.start)) ||
      new Date(req.body.start).toISOString() !== req.body.start) {
    return res.status(400).json({ error: 'Choisissez un créneau valide dans l’annuaire.' });
  }

  let client;
  let accessToken;
  let createdEventId;
  let bookingId;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await lockScheduleParticipants(client, req.params.professionalId, req.authUser.seniorId);
    if (req.authUser.role === 'aidant') {
      const { rows: links } = await client.query(
        `SELECT link.senior_profile_id FROM app_aidant_senior_links link
         JOIN app_users aidant ON aidant.id = link.aidant_user_id
         JOIN app_users senior ON senior.senior_id = link.senior_profile_id AND senior.role = 'senior'
         WHERE link.aidant_user_id = $1 AND link.senior_profile_id = $2
           AND link.suspended_at IS NULL AND senior.is_active = TRUE AND aidant.is_active = TRUE
           AND (aidant.is_legal_guardian = FALSE OR aidant.guardian_verification_status = 'approved')
         FOR SHARE OF link, aidant, senior`,
        [req.authUser.id, req.authUser.seniorId]
      );
      if (!links[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Ce profil senior n’est plus associé à votre compte.' });
      }
    }
    const { rows: profiles } = await client.query(
      `SELECT id FROM senior_profiles
       WHERE id = $1 AND home_city IS NOT NULL AND BTRIM(home_city) <> ''
       FOR SHARE`,
      [req.authUser.seniorId]
    );
    if (!profiles[0]) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Enregistrez votre ville dans Réglages avant de demander un rendez-vous.' });
    }
    const { rows } = await client.query(
      `SELECT id, appointment_timezone, appointment_weekly_hours,
              appointment_duration_minutes, google_calendar_refresh_token
       FROM app_users
       WHERE id = $1 AND role = 'pro' AND is_active = TRUE
         AND verification_status = 'approved' AND directory_listed = TRUE
         AND home_latitude IS NOT NULL AND home_longitude IS NOT NULL
       FOR UPDATE`,
      [req.params.professionalId]
    );
    const professional = rows[0];
    if (!professional) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Cet intervenant n’est plus disponible dans l’annuaire.' });
    }

    const start = new Date(req.body.start);
    const appointmentDate = dateInTimeZone(start, professional.appointment_timezone);
    const range = getDailyRange(appointmentDate, professional.appointment_timezone);
    const maximumDate = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    if (!range.start || !range.end || start <= new Date() || start >= range.end ||
        range.end <= new Date() || start > maximumDate ||
        range.start > maximumDate) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Choisissez un créneau futur, dans les 60 prochains jours.' });
    }

    accessToken = await getCalendarAccessToken(professional.google_calendar_refresh_token);
    const busyIntervals = await getProfessionalBusyIntervals(
      client,
      professional.id,
      range.start,
      range.end,
      accessToken
    );
    const requestedSlots = availableSlots({
      date: appointmentDate,
      timeZone: professional.appointment_timezone,
      weeklyAvailability: normalizeWeeklyAvailability(professional.appointment_weekly_hours),
      durationMinutes: professional.appointment_duration_minutes,
      busyIntervals
    });
    const selectedSlot = requestedSlots.find(slot => slot.start === req.body.start);
    if (!selectedSlot) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Ce créneau vient d’être pris ou n’est plus disponible.' });
    }

    await assertScheduleAvailable(client, {
      professionalId: professional.id,
      seniorId: req.authUser.seniorId,
      start: selectedSlot.start,
      durationMinutes: professional.appointment_duration_minutes
    });
    bookingId = randomUUID();
    createdEventId = accessToken
      ? await googleCalendar.createHoldEvent(accessToken, {
        start: new Date(selectedSlot.start),
        end: new Date(selectedSlot.end),
        bookingId
      })
      : null;
    await client.query(
      `INSERT INTO app_directory_bookings
         (id, requester_user_id, professional_user_id, scheduled_at,
          duration_minutes, google_event_id, senior_profile_id, hold_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP + INTERVAL '15 minutes')`,
      [
        bookingId,
        req.authUser.id,
        professional.id,
        selectedSlot.start,
        professional.appointment_duration_minutes,
        createdEventId,
        req.authUser.seniorId
      ]
    );
    await insertAppNotification(
      client,
      professional.id,
      'directory_booking',
      'Nouvelle demande de rendez-vous',
      'Une nouvelle demande de rendez-vous attend votre réponse dans l’application.',
      'directory_booking',
      bookingId
    );
    await insertAppNotification(
      client,
      req.authUser.id,
      'directory_booking',
      'Demande de rendez-vous envoyée',
      'Votre créneau est réservé provisoirement pendant 15 minutes, dans l’attente de la réponse du professionnel.',
      'directory_booking',
      bookingId
    );
    await client.query('COMMIT');
    return res.status(201).json({
      id: bookingId,
      status: 'pending',
      holdExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString()
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    if (createdEventId && accessToken) {
      try {
        await googleCalendar.deleteHoldEvent(accessToken, createdEventId);
      } catch (cleanupError) {
        console.error('Suppression du blocage Google Calendar impossible :', cleanupError);
      }
    }
    return sendApiError(res, error, 'Impossible de réserver ce créneau.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/directory/booking-contacts', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Cette liste est réservée aux professionnels.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT senior.senior_id, senior.name
       FROM app_directory_bookings booking
       JOIN app_users senior ON senior.senior_id = booking.senior_profile_id
         AND senior.role = 'senior' AND senior.is_active = TRUE
       JOIN app_users professional ON professional.id = booking.professional_user_id
       WHERE booking.professional_user_id = $1 AND booking.status = 'confirmed'
         AND professional.role = 'pro' AND professional.is_active = TRUE
         AND professional.verification_status = 'approved' AND professional.directory_listed = TRUE
       ORDER BY senior.name, senior.senior_id`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({
      clients: rows.map(row => ({ seniorProfileId: row.senior_id, name: row.name }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les personnes déjà accompagnées.');
  }
});

app.get('/api/senior/home-address', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Seul le compte senior peut consulter ces coordonnées.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT home_city, home_address, home_address_share_consent, home_address_share_consented_at
       FROM senior_profiles WHERE id = $1`,
      [req.authUser.seniorId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Profil senior introuvable.' });
    res.set('Cache-Control', 'private, no-store');
    res.json({
      city: rows[0].home_city || '',
      address: rows[0].home_address || '',
      shareAddressAfterAcceptance: rows[0].home_address_share_consent,
      consentUpdatedAt: rows[0].home_address_share_consented_at
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les coordonnées du domicile.');
  }
});

app.put('/api/senior/home-address', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Seul le compte senior peut modifier ces coordonnées.' });
  }
  let city;
  let address;
  try {
    city = requiredText(req.body?.city, 120, 'ville').replace(/\s+/g, ' ');
    address = (optionalText(req.body?.address ?? '', 500, 'adresse') || '').replace(/\s+/g, ' ');
  } catch (error) {
    return sendApiError(res, error, 'Indiquez une ville valide et une adresse de 500 caractères maximum.');
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(city + address)) {
    return res.status(400).json({ error: 'Les coordonnées contiennent des caractères non autorisés.' });
  }
  if (typeof req.body?.shareAddressAfterAcceptance !== 'boolean') {
    return res.status(400).json({ error: 'Choisissez si l’adresse peut être partagée après acceptation.' });
  }
  if (req.body.shareAddressAfterAcceptance && !address) {
    return res.status(400).json({ error: 'Saisissez une adresse avant d’autoriser son partage.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE senior_profiles
       SET home_city = $2, home_address = NULLIF($3, ''),
           home_address_share_consent = $4,
           home_address_share_consented_at = CASE WHEN $4 THEN CURRENT_TIMESTAMP ELSE NULL END
       WHERE id = $1
       RETURNING home_city, home_address, home_address_share_consent, home_address_share_consented_at`,
      [req.authUser.seniorId, city, address, req.body.shareAddressAfterAcceptance]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Profil senior introuvable.' });
    res.set('Cache-Control', 'private, no-store');
    res.json({
      city: rows[0].home_city,
      address: rows[0].home_address || '',
      shareAddressAfterAcceptance: rows[0].home_address_share_consent,
      consentUpdatedAt: rows[0].home_address_share_consented_at
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer les coordonnées du domicile.');
  }
});

app.post('/api/directory/bookings/propose', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Seul un professionnel peut proposer un rendez-vous à un client connu.' });
  }
  const seniorProfileId = req.body?.seniorProfileId;
  if (!isValidUuid(seniorProfileId) ||
      typeof req.body?.start !== 'string' ||
      !Number.isFinite(Date.parse(req.body.start)) ||
      new Date(req.body.start).toISOString() !== req.body.start) {
    return res.status(400).json({ error: 'Choisissez une personne et un créneau valides.' });
  }

  let client;
  let accessToken;
  let createdEventId;
  let bookingId;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await lockScheduleParticipants(client, req.authUser.id, seniorProfileId);
    const { rows: clients } = await client.query(
      `SELECT senior.id, senior.email, senior_profile.home_city
       FROM app_users senior
       JOIN senior_profiles senior_profile ON senior_profile.id = senior.senior_id
       WHERE senior.senior_id = $1 AND senior.role = 'senior' AND senior.is_active = TRUE
         AND EXISTS (
           SELECT 1 FROM app_directory_bookings prior
           WHERE prior.professional_user_id = $2 AND prior.senior_profile_id = $1
             AND prior.status = 'confirmed'
         )
       FOR SHARE OF senior, senior_profile`,
      [seniorProfileId, req.authUser.id]
    );
    if (!clients[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Cette personne ne figure pas parmi vos clients confirmés.' });
    }
    if (!clients[0].home_city?.trim()) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'La personne doit enregistrer sa ville dans Réglages avant de recevoir une proposition.' });
    }
    const { rows: professionals } = await client.query(
      `SELECT id, appointment_timezone, appointment_weekly_hours,
              appointment_duration_minutes, google_calendar_refresh_token
       FROM app_users
       WHERE id = $1 AND role = 'pro' AND is_active = TRUE
         AND verification_status = 'approved' AND directory_listed = TRUE
         AND home_latitude IS NOT NULL AND home_longitude IS NOT NULL
       FOR UPDATE`,
      [req.authUser.id]
    );
    const professional = professionals[0];
    if (!professional) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Votre profil professionnel n’est plus disponible dans l’annuaire.' });
    }

    const start = new Date(req.body.start);
    const appointmentDate = dateInTimeZone(start, professional.appointment_timezone);
    const range = getDailyRange(appointmentDate, professional.appointment_timezone);
    const maximumDate = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    if (!range.start || !range.end || start <= new Date() || start >= range.end ||
        range.end <= new Date() || start > maximumDate || range.start > maximumDate) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Choisissez un créneau futur, dans les 60 prochains jours.' });
    }

    accessToken = await getCalendarAccessToken(professional.google_calendar_refresh_token);
    const busyIntervals = await getProfessionalBusyIntervals(
      client,
      professional.id,
      range.start,
      range.end,
      accessToken
    );
    const requestedSlots = availableSlots({
      date: appointmentDate,
      timeZone: professional.appointment_timezone,
      weeklyAvailability: normalizeWeeklyAvailability(professional.appointment_weekly_hours),
      durationMinutes: professional.appointment_duration_minutes,
      busyIntervals
    });
    const selectedSlot = requestedSlots.find(slot => slot.start === req.body.start);
    if (!selectedSlot) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Ce créneau vient d’être pris ou n’est plus disponible.' });
    }
    await assertScheduleAvailable(client, {
      professionalId: professional.id,
      seniorId: seniorProfileId,
      start: selectedSlot.start,
      durationMinutes: professional.appointment_duration_minutes
    });

    bookingId = randomUUID();
    createdEventId = accessToken
      ? await googleCalendar.createHoldEvent(accessToken, {
        start: new Date(selectedSlot.start),
        end: new Date(selectedSlot.end),
        bookingId
      })
      : null;
    await client.query(
      `INSERT INTO app_directory_bookings
         (id, requester_user_id, professional_user_id, scheduled_at,
          duration_minutes, google_event_id, senior_profile_id, hold_expires_at)
       VALUES ($1, $2, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP + INTERVAL '15 minutes')`,
      [
        bookingId,
        professional.id,
        selectedSlot.start,
        professional.appointment_duration_minutes,
        createdEventId,
        seniorProfileId
      ]
    );
    const { rows: recipients } = await client.query(
      `SELECT senior.id
       FROM app_users senior
       WHERE senior.role = 'senior' AND senior.senior_id = $1 AND senior.is_active = TRUE
       UNION
       SELECT aidant.id
       FROM app_aidant_senior_links link
       JOIN app_users aidant ON aidant.id = link.aidant_user_id
       WHERE link.senior_profile_id = $1 AND link.suspended_at IS NULL
         AND aidant.is_active = TRUE
         AND (aidant.is_legal_guardian = FALSE OR aidant.guardian_verification_status = 'approved')`,
      [seniorProfileId]
    );
    for (const recipient of recipients) {
      await insertAppNotification(
        client,
        recipient.id,
        'directory_booking',
        'Proposition de rendez-vous à valider',
        'Un soignant avec lequel vous avez déjà eu un rendez-vous confirmé propose un créneau. Acceptez ou refusez la proposition dans vos demandes de rendez-vous. Le créneau est réservé provisoirement pendant 15 minutes.',
        'directory_booking',
        bookingId
      );
    }
    await client.query('COMMIT');
    return res.status(201).json({
      id: bookingId,
      status: 'pending',
      holdExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString()
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    if (createdEventId && accessToken) {
      try {
        await googleCalendar.deleteHoldEvent(accessToken, createdEventId);
      } catch (cleanupError) {
        console.error('Suppression du blocage Google Calendar impossible :', cleanupError);
      }
    }
    return sendApiError(res, error, 'Impossible de proposer ce rendez-vous.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/directory/bookings', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant', 'pro'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès aux demandes de rendez-vous refusé.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT booking.id, booking.requester_user_id, booking.professional_user_id,
              booking.scheduled_at, booking.duration_minutes, booking.status,
              booking.hold_expires_at, booking.created_at,
              requester.name AS requester_name, professional.name AS professional_name,
              professional.appointment_timezone, booking.senior_profile_id, requester.role AS requester_role,
              senior.name AS senior_name,
              CASE WHEN $1 = 'pro' AND senior.id IS NOT NULL
                   THEN senior_profile.home_city ELSE NULL END AS senior_city,
              CASE WHEN $1 = 'pro' AND booking.status = 'confirmed'
                         AND senior.id IS NOT NULL AND senior_profile.home_address_share_consent
                   THEN senior_profile.home_address ELSE NULL END AS senior_address
       FROM app_directory_bookings booking
       JOIN app_users requester ON requester.id = booking.requester_user_id
       JOIN app_users professional ON professional.id = booking.professional_user_id
       LEFT JOIN app_users senior ON senior.senior_id = booking.senior_profile_id
         AND senior.role = 'senior' AND senior.is_active = TRUE
       LEFT JOIN senior_profiles senior_profile ON senior_profile.id = booking.senior_profile_id
       WHERE (($1 = 'pro' AND booking.professional_user_id = $2)
          OR ($1 IN ('senior', 'aidant') AND (
            booking.senior_profile_id = $3 OR
            (booking.senior_profile_id IS NULL AND requester.role = 'aidant'
              AND (booking.status = 'confirmed' OR
                (booking.status = 'pending' AND booking.hold_expires_at > CURRENT_TIMESTAMP))
              AND EXISTS (
              SELECT 1 FROM app_aidant_senior_links link
              WHERE link.aidant_user_id = requester.id AND link.senior_profile_id = $3)))))
         AND ($1 <> 'aidant' OR EXISTS (
           SELECT 1 FROM app_aidant_senior_links access_link
           JOIN app_users access_user ON access_user.id = access_link.aidant_user_id
           JOIN app_users senior ON senior.senior_id = access_link.senior_profile_id
             AND senior.role = 'senior' AND senior.is_active = TRUE
           WHERE access_link.aidant_user_id = $2 AND access_link.senior_profile_id = $3
             AND access_link.suspended_at IS NULL AND access_user.is_active = TRUE
             AND (access_user.is_legal_guardian = FALSE OR access_user.guardian_verification_status = 'approved')))
       ORDER BY booking.scheduled_at DESC
       LIMIT 100`,
      [req.authUser.role, req.authUser.id, req.authUser.seniorId]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({
      bookings: rows.map(row => ({
        id: req.authUser.role !== 'pro' && !row.senior_profile_id ? null : row.id,
        professionalId: req.authUser.role !== 'pro' && !row.senior_profile_id ? null : row.professional_user_id,
        requesterId: req.authUser.role === 'pro' ? row.requester_user_id : null,
        professionalName: req.authUser.role !== 'pro' && !row.senior_profile_id
          ? 'Créneau réservé : personne non identifiée' : row.professional_name,
        requesterName: req.authUser.role === 'pro' ? row.requester_name : null,
        seniorName: req.authUser.role === 'pro' ? row.senior_name : null,
        seniorCity: req.authUser.role === 'pro' ? row.senior_city : null,
        seniorAddress: req.authUser.role === 'pro' ? row.senior_address : null,
        createdByRole: row.requester_role,
        timeZone: req.authUser.role !== 'pro' && !row.senior_profile_id ? 'Europe/Paris' : row.appointment_timezone,
        scheduledAt: row.scheduled_at,
        durationMinutes: row.duration_minutes,
        status: req.authUser.role !== 'pro' && !row.senior_profile_id ? 'occupied' : row.status,
        holdExpiresAt: req.authUser.role !== 'pro' && !row.senior_profile_id ? null : row.hold_expires_at,
        createdAt: req.authUser.role !== 'pro' && !row.senior_profile_id ? null : row.created_at
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les demandes de rendez-vous.');
  }
});

app.patch('/api/directory/bookings/:bookingId', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['pro', 'senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Seuls les participants peuvent répondre à cette demande.' });
  }
  if (!isValidUuid(req.params.bookingId) ||
      !['confirmed', 'declined'].includes(req.body?.decision)) {
    return res.status(400).json({ error: 'Décision ou demande invalide.' });
  }

  let client;
  let accessToken;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT booking.id, booking.requester_user_id, booking.professional_user_id,
              booking.scheduled_at, booking.google_event_id, booking.status,
              booking.duration_minutes, booking.hold_expires_at, professional.google_calendar_refresh_token,
              requester.email AS requester_email, requester.role AS requester_role,
              booking.senior_profile_id, senior.id AS senior_user_id, senior.email AS senior_email
       FROM app_directory_bookings booking
       JOIN app_users professional ON professional.id = booking.professional_user_id
       JOIN app_users requester ON requester.id = booking.requester_user_id
       LEFT JOIN app_users senior ON senior.senior_id = booking.senior_profile_id
         AND senior.role = 'senior' AND senior.is_active = TRUE
       WHERE booking.id = $1
         AND (
           ($2 = 'pro' AND booking.professional_user_id = $3
             AND booking.requester_user_id <> $3)
           OR ($2 = 'senior' AND booking.requester_user_id = booking.professional_user_id
             AND booking.senior_profile_id = $4)
           OR ($2 = 'aidant' AND booking.requester_user_id = booking.professional_user_id
             AND booking.senior_profile_id = $4 AND EXISTS (
               SELECT 1 FROM app_aidant_senior_links link
               JOIN app_users aidant ON aidant.id = link.aidant_user_id
               WHERE link.aidant_user_id = $3 AND link.senior_profile_id = $4
                 AND link.suspended_at IS NULL AND aidant.is_active = TRUE
                 AND (aidant.is_legal_guardian = FALSE OR aidant.guardian_verification_status = 'approved')
             ))
         )
       FOR UPDATE OF booking`,
      [req.params.bookingId, req.authUser.role, req.authUser.id, req.authUser.seniorId]
    );
    const booking = rows[0];
    if (!booking || booking.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Demande introuvable ou déjà traitée.' });
    }
    if (new Date(booking.hold_expires_at) <= new Date()) {
      await client.query(
        `UPDATE app_directory_bookings
         SET status = 'expired', hold_expires_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [booking.id]
      );
      await insertAppNotification(
        client,
        booking.requester_user_id,
        'directory_booking',
        'Réservation provisoire expirée',
        'Le délai de réponse de 15 minutes est dépassé. Choisissez un autre créneau si besoin.',
        'directory_booking',
        booking.id
      );
      if (booking.requester_role === 'pro') {
        const { rows: recipients } = await client.query(
          `SELECT senior.id
           FROM app_users senior
           WHERE senior.role = 'senior' AND senior.senior_id = $1 AND senior.is_active = TRUE
           UNION
           SELECT aidant.id
           FROM app_aidant_senior_links link
           JOIN app_users aidant ON aidant.id = link.aidant_user_id
           WHERE link.senior_profile_id = $1 AND link.suspended_at IS NULL
             AND aidant.is_active = TRUE
             AND (aidant.is_legal_guardian = FALSE OR aidant.guardian_verification_status = 'approved')`,
          [booking.senior_profile_id]
        );
        for (const recipient of recipients) {
          await insertAppNotification(
            client,
            recipient.id,
            'directory_booking',
            'Proposition de rendez-vous expirée',
            'La proposition du soignant a expiré. Choisissez un autre créneau si besoin.',
            'directory_booking',
            booking.id
          );
        }
      }
      await client.query('COMMIT');
      try {
        if (booking.google_event_id) {
          accessToken = await getCalendarAccessToken(booking.google_calendar_refresh_token);
          if (accessToken) await googleCalendar.deleteHoldEvent(accessToken, booking.google_event_id);
        }
      } catch (cleanupError) {
        console.error(`Suppression du blocage expiré ${booking.id} impossible :`, cleanupError);
      }
      return res.status(409).json({ error: 'La réservation provisoire a expiré. Le créneau doit être réservé à nouveau.' });
    }

    if (req.body.decision === 'confirmed') {
      let seniorIds = booking.senior_profile_id ? [booking.senior_profile_id] : [];
      if (!booking.senior_profile_id && booking.requester_role === 'aidant') {
        const { rows: links } = await client.query(
          `SELECT senior_profile_id FROM app_aidant_senior_links
           WHERE aidant_user_id = $1`,
          [booking.requester_user_id]
        );
        seniorIds = links.map(link => link.senior_profile_id);
      }
      await lockScheduleParticipants(client, booking.professional_user_id, seniorIds);
      if (!booking.senior_profile_id && booking.requester_role === 'aidant') {
        const { rows: currentLinks } = await client.query(
          `SELECT senior_profile_id FROM app_aidant_senior_links WHERE aidant_user_id = $1`,
          [booking.requester_user_id]
        );
        const currentIds = currentLinks.map(link => link.senior_profile_id).sort();
        if (JSON.stringify(currentIds) !== JSON.stringify([...seniorIds].sort())) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Les profils liés ont changé. Actualisez la demande avant de répondre.' });
        }
      }
      if (new Date(booking.hold_expires_at) <= new Date()) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'La réservation provisoire a expiré. Le créneau doit être réservé à nouveau.' });
      }
      for (const seniorId of seniorIds.length ? seniorIds : [null]) {
        await assertScheduleAvailable(client, {
          professionalId: booking.professional_user_id, seniorId,
          start: booking.scheduled_at, durationMinutes: booking.duration_minutes,
          excludeKind: 'directory', excludeId: booking.id
        });
      }
    }
    accessToken = booking.google_event_id
      ? await getCalendarAccessToken(booking.google_calendar_refresh_token)
      : null;
    if (accessToken) {
      if (req.body.decision === 'confirmed') {
        const attendeeEmail = booking.requester_role === 'pro'
          ? booking.senior_email : booking.requester_email;
        await googleCalendar.confirmHoldEvent(accessToken, booking.google_event_id, attendeeEmail);
      } else {
        await googleCalendar.deleteHoldEvent(accessToken, booking.google_event_id);
      }
    }
    await client.query(
      `UPDATE app_directory_bookings
       SET status = $2, hold_expires_at = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [booking.id, req.body.decision]
    );
    const notification = req.body.decision === 'confirmed'
      ? ['Rendez-vous confirmé', booking.requester_role === 'pro'
        ? 'Le senior ou son aidant a accepté votre proposition de rendez-vous.'
        : 'Le professionnel a confirmé votre demande de rendez-vous.']
      : [booking.requester_role === 'pro' ? 'Proposition refusée' : 'Demande refusée',
        booking.requester_role === 'pro'
          ? 'Le senior ou son aidant ne peut pas accepter ce créneau. Vous pouvez en proposer un autre.'
          : 'Le professionnel ne peut pas accepter ce créneau. Vous pouvez en choisir un autre.'];
    await insertAppNotification(
      client,
      booking.requester_user_id,
      'directory_booking',
      notification[0],
      notification[1],
      'directory_booking',
      booking.id
    );
    await client.query('COMMIT');
    return res.json({ id: booking.id, status: req.body.decision });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    return sendApiError(res, error, 'Impossible de traiter cette demande de rendez-vous.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/professional-verification/documents', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Cette vérification est réservée aux comptes intervenants.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT document_type, content_type, uploaded_at
       FROM app_professional_verification_documents
       WHERE user_id = $1
       ORDER BY document_type`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({
      verificationStatus: req.authUser.verificationStatus,
      requiredDocuments: ['identity', 'kbis'],
      documents: rows.map(row => ({
        type: row.document_type,
        contentType: row.content_type,
        uploadedAt: row.uploaded_at
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger l’état de vos justificatifs.');
  }
});

app.put(
  '/api/professional-verification/documents/:documentType',
  requireAuth,
  express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: '10mb' }),
  async (req, res) => {
    if (req.authUser.role !== 'pro') {
      return res.status(403).json({ error: 'Cette vérification est réservée aux comptes intervenants.' });
    }
    if (!['identity', 'kbis'].includes(req.params.documentType)) {
      return res.status(400).json({ error: 'Type de justificatif invalide.' });
    }
    if (req.authUser.verificationStatus === 'approved') {
      return res.status(409).json({ error: 'Votre dossier est déjà validé.' });
    }
    const contentType = req.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!matchesDocumentSignature(req.body, contentType)) {
      return res.status(400).json({ error: 'Utilisez un fichier PDF, JPEG ou PNG valide (10 Mo maximum).' });
    }

    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO app_professional_verification_documents
           (id, user_id, document_type, content_type, file_data)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, document_type) DO UPDATE
         SET content_type = EXCLUDED.content_type,
             file_data = EXCLUDED.file_data,
             uploaded_at = CURRENT_TIMESTAMP`,
        [randomUUID(), req.authUser.id, req.params.documentType, contentType, req.body]
      );
      await client.query(
        `UPDATE app_users
         SET verification_status = 'pending',
             verification_reviewed_at = NULL,
             verification_reviewed_by = NULL,
             verification_rejection_reason = NULL
         WHERE id = $1 AND verification_status = 'rejected'`,
        [req.authUser.id]
      );
      await client.query('COMMIT');
      res.json({ documentType: req.params.documentType, uploaded: true });
    } catch (error) {
      if (client) await client.query('ROLLBACK');
      sendApiError(res, error, 'Impossible d’enregistrer ce justificatif.');
    } finally {
      if (client) client.release();
    }
  }
);

app.get('/api/legal-guardian/documents', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'aidant' || !req.authUser.isLegalGuardian) {
    return res.status(403).json({ error: 'Cette vérification est réservée aux tuteurs légaux.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT document_type, content_type, uploaded_at
       FROM app_legal_guardian_verification_documents
       WHERE user_id = $1
       ORDER BY document_type`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({
      verificationStatus: req.authUser.guardianVerificationStatus,
      requiredDocuments: ['identity', 'guardianship'],
      documents: rows.map(row => ({
        type: row.document_type,
        contentType: row.content_type,
        uploadedAt: row.uploaded_at
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger l’état de vos justificatifs de tutelle.');
  }
});

app.put(
  '/api/legal-guardian/documents/:documentType',
  requireAuth,
  express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: '10mb' }),
  async (req, res) => {
    if (req.authUser.role !== 'aidant' || !req.authUser.isLegalGuardian) {
      return res.status(403).json({ error: 'Cette vérification est réservée aux tuteurs légaux.' });
    }
    if (!['identity', 'guardianship'].includes(req.params.documentType)) {
      return res.status(400).json({ error: 'Type de justificatif invalide.' });
    }
    if (req.authUser.guardianVerificationStatus === 'approved') {
      return res.status(409).json({ error: 'Votre tutelle est déjà vérifiée.' });
    }
    const contentType = req.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!matchesDocumentSignature(req.body, contentType)) {
      return res.status(400).json({ error: 'Utilisez un fichier PDF, JPEG ou PNG valide (10 Mo maximum).' });
    }

    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO app_legal_guardian_verification_documents
           (id, user_id, document_type, content_type, file_data)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, document_type) DO UPDATE
         SET content_type = EXCLUDED.content_type,
             file_data = EXCLUDED.file_data,
             uploaded_at = CURRENT_TIMESTAMP`,
        [randomUUID(), req.authUser.id, req.params.documentType, contentType, req.body]
      );
      await client.query(
        `UPDATE app_users
         SET guardian_verification_status = 'pending',
             guardian_reviewed_at = NULL,
             guardian_reviewed_by = NULL
         WHERE id = $1 AND guardian_verification_status = 'rejected'`,
        [req.authUser.id]
      );
      await client.query('COMMIT');
      res.json({ documentType: req.params.documentType, uploaded: true });
    } catch (error) {
      if (client) await client.query('ROLLBACK');
      sendApiError(res, error, 'Impossible d’enregistrer ce justificatif de tutelle.');
    } finally {
      if (client) client.release();
    }
  }
);

app.get('/api/aidant/seniors', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'aidant') {
    return res.status(403).json({ error: 'Cette liste est réservée aux comptes aidants.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT profile.id, profile.name, senior.room_number AS "roomNumber", senior.floor, senior.wing
       FROM app_aidant_senior_links link
       JOIN app_users senior
         ON senior.senior_id = link.senior_profile_id
        AND senior.role = 'senior'
        AND senior.is_active = TRUE
       JOIN senior_profiles profile ON profile.id = link.senior_profile_id
       WHERE link.aidant_user_id = $1
         AND link.suspended_at IS NULL
       ORDER BY profile.name`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ seniors: rows.map(row => ({ id: row.id, name: row.name, roomNumber: row.roomNumber, floor: row.floor, wing: row.wing })) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les profils seniors associés.');
  }
});

app.get('/api/senior-links', requireAuth, async (req, res) => {
  const { id, role } = req.authUser;
  if (!['aidant', 'senior'].includes(role)) {
    return res.status(403).json({ error: 'Cette fonction est réservée aux seniors et aux aidants.' });
  }
  try {
    const [links, requests] = await Promise.all([
      pool.query(
        `SELECT link.senior_profile_id, link.aidant_user_id, senior.id AS senior_user_id, senior.name AS senior_name,
                aidant.name AS aidant_name, link.suspended_at,
                removal.id AS removal_id, removal.requested_by, removal.code_sent_at
         FROM app_aidant_senior_links link
         JOIN app_users senior ON senior.senior_id = link.senior_profile_id AND senior.role = 'senior'
         JOIN app_users aidant ON aidant.id = link.aidant_user_id
         LEFT JOIN app_aidant_unlink_requests removal
           ON removal.aidant_user_id = aidant.id AND removal.senior_user_id = senior.id
          AND removal.status = 'pending'
         WHERE ($2 = 'senior' AND senior.id = $1) OR ($2 = 'aidant' AND aidant.id = $1)
         ORDER BY senior.name, aidant.name`,
        [id, role]
      ),
      pool.query(
        `SELECT request.id, aidant.name AS aidant_name, aidant.email AS aidant_email,
                request.created_at
         FROM app_aidant_link_requests request
         JOIN app_users aidant ON aidant.id = request.aidant_user_id
         WHERE request.senior_user_id = $1 AND request.status = 'pending'
           AND aidant.is_active = TRUE AND aidant.is_legal_guardian = FALSE
         ORDER BY request.created_at`,
        [id]
      )
    ]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ links: links.rows, requests: role === 'senior' ? requests.rows : [] });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les associations.');
  }
});

app.post('/api/senior-links/requests', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'aidant' || req.authUser.isLegalGuardian) {
    return res.status(403).json({ error: 'Les tuteurs légaux doivent contacter l’administration pour associer un profil.' });
  }
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Saisissez une adresse e-mail valide.' });
  }
  const now = Date.now();
  const recent = (seniorLinkRequestTimes.get(req.authUser.id) || []).filter(time => now - time < 60_000);
  if (recent.length >= 5) return res.status(429).json({ error: 'Trop de demandes. Réessayez dans une minute.' });
  recent.push(now);
  seniorLinkRequestTimes.set(req.authUser.id, recent);
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO app_aidant_link_requests (id, aidant_user_id, senior_user_id)
       SELECT $1, $2, senior.id FROM app_users senior
       WHERE lower(senior.email) = $3 AND senior.role = 'senior' AND senior.is_active = TRUE
         AND NOT EXISTS (
           SELECT 1 FROM app_aidant_senior_links link
           WHERE link.aidant_user_id = $2 AND link.senior_profile_id = senior.senior_id
         )
       ON CONFLICT (aidant_user_id, senior_user_id) WHERE status = 'pending' DO NOTHING
       RETURNING id, senior_user_id`,
      [randomUUID(), req.authUser.id, email]
    );
    if (rows[0]) {
      await insertAppNotification(client, rows[0].senior_user_id, 'senior_link_request',
        'Demande de partage', 'Une demande d’accès à votre profil vous attend dans votre espace senior.',
        'senior_link', rows[0].id);
    }
    await client.query('COMMIT');
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    return sendApiError(res, error, 'Impossible d’envoyer la demande.');
  } finally {
    if (client) client.release();
  }

  const message = 'Si ce compte senior existe et peut recevoir la demande, elle lui sera présentée dans son espace.';
  if (!notificationDelivery.isConfigured().email) {
    return res.status(202).json({ message: `${message} L’e-mail d’invitation n’a pas été envoyé : le service e-mail n’est pas configuré.` });
  }

  const invitationKey = createHash('sha256').update(email).digest('hex');
  for (const [key, time] of seniorInvitationTimes) {
    if (now - time >= 10 * 60_000) seniorInvitationTimes.delete(key);
  }
  if (seniorInvitationTimes.has(invitationKey)) {
    return res.status(202).json({ message: `${message} Une invitation a déjà été demandée récemment pour cette adresse.` });
  }
  seniorInvitationTimes.set(invitationKey, now);
  try {
    const appUrl = new URL(process.env.PUBLIC_APP_URL || 'https://generation-liaison.onrender.com');
    if (appUrl.protocol !== 'https:' || appUrl.username || appUrl.password) {
      throw new Error('PUBLIC_APP_URL doit être une URL HTTPS valide.');
    }
    await notificationDelivery.sendSeniorInvitation(email, new URL('/app-mobile.html#inscription', appUrl).toString());
    return res.status(202).json({ message: `${message} L’e-mail d’invitation a été transmis au service d’envoi.` });
  } catch (error) {
    seniorInvitationTimes.delete(invitationKey);
    console.error('Échec de l’envoi de l’invitation senior :', error);
    return res.status(202).json({ message: `${message} L’e-mail d’invitation n’a pas pu être envoyé. Réessayez plus tard.` });
  }
});

async function createSeniorAssociation(client, aidantId, seniorId, linkedBy) {
  await lockScheduleParticipants(client, null, seniorId);
  await assertLegacyBookingsSafeForLink(client, aidantId, seniorId);
  const link = await client.query(
    `INSERT INTO app_aidant_senior_links (aidant_user_id, senior_profile_id, linked_by)
     VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING senior_profile_id`,
    [aidantId, seniorId, linkedBy]
  );
  if (!link.rowCount) throw new AuthError(409, 'Une association existe déjà ou est suspendue.');
}

app.post('/api/senior-links/requests/:id/decision', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') return res.status(403).json({ error: 'Action réservée au senior concerné.' });
  if (!isValidUuid(req.params.id) || !['accept', 'decline'].includes(req.body?.decision)) {
    return res.status(400).json({ error: 'Demande ou décision invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT request.id, request.aidant_user_id FROM app_aidant_link_requests request
       JOIN app_users aidant ON aidant.id = request.aidant_user_id
       WHERE request.id = $1 AND request.senior_user_id = $2 AND request.status = 'pending'
         AND aidant.is_active = TRUE AND aidant.is_legal_guardian = FALSE
       FOR UPDATE OF request`,
      [req.params.id, req.authUser.id]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Demande introuvable ou déjà traitée.' });
    }
    if (req.body.decision === 'accept') {
      await createSeniorAssociation(client, rows[0].aidant_user_id, req.authUser.seniorId, req.authUser.id);
    }
    await client.query(
      `UPDATE app_aidant_link_requests SET status = $2, resolved_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [req.params.id, req.body.decision === 'accept' ? 'accepted' : 'declined']
    );
    await client.query(
      `DELETE FROM app_notifications WHERE user_id = $1 AND notification_type = 'senior_link_request'
       AND entity_type = 'senior_link' AND entity_id = $2`,
      [req.authUser.id, req.params.id]
    );
    await insertAppNotification(client, rows[0].aidant_user_id, 'senior_link_decision',
      'Réponse à votre demande', 'La personne a répondu à votre demande d’accès. Consultez votre espace.',
      'senior_link', req.params.id);
    await client.query('COMMIT');
    res.json({ accepted: req.body.decision === 'accept' });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de traiter la demande.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/admin/senior-link-requests', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT request.id, request.created_at, senior.name AS senior_name, senior.email AS senior_email,
              aidant.name AS aidant_name, aidant.email AS aidant_email
       FROM app_aidant_link_requests request
       JOIN app_users senior ON senior.id = request.senior_user_id
       JOIN app_users aidant ON aidant.id = request.aidant_user_id
       WHERE request.status = 'pending' AND senior.role = 'senior' AND senior.is_active = TRUE
         AND senior.admin_password_change_required = FALSE
         AND aidant.role = 'aidant' AND aidant.is_active = TRUE AND aidant.is_legal_guardian = FALSE
       ORDER BY request.created_at`
    );
    res.set('Cache-Control', 'private, no-store').json({ requests: rows });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les demandes d’accès.');
  }
});

app.post('/api/admin/senior-link-requests/:id/confirm', requireAuth, requireAdmin, async (req, res) => {
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  if (!isValidUuid(req.params.id) || req.body?.confirmed !== true || note.length < 20 || note.length > 500) {
    return res.status(400).json({ error: 'Confirmez l’accord du senior et indiquez comment il a été vérifié (20 à 500 caractères).' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT request.id, request.aidant_user_id, request.senior_user_id, senior.senior_id
       FROM app_aidant_link_requests request
       JOIN app_users senior ON senior.id = request.senior_user_id
       JOIN app_users aidant ON aidant.id = request.aidant_user_id
       WHERE request.id = $1 AND request.status = 'pending'
         AND senior.role = 'senior' AND senior.is_active = TRUE AND senior.admin_password_change_required = FALSE
         AND aidant.role = 'aidant' AND aidant.is_active = TRUE AND aidant.is_legal_guardian = FALSE
       FOR UPDATE OF request, senior, aidant`,
      [req.params.id]
    );
    const pending = rows[0];
    if (!pending) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Demande introuvable ou déjà traitée.' });
    }
    await createSeniorAssociation(client, pending.aidant_user_id, pending.senior_id, req.authUser.id);
    await client.query(
      `UPDATE app_aidant_link_requests SET status = 'accepted', resolved_at = CURRENT_TIMESTAMP,
              confirmed_by_admin = $2, admin_confirmation_note = $3 WHERE id = $1`,
      [pending.id, req.authUser.id, note]
    );
    await client.query(
      `DELETE FROM app_notifications WHERE user_id = $1 AND notification_type = 'senior_link_request'
       AND entity_type = 'senior_link' AND entity_id = $2`,
      [pending.senior_user_id, pending.id]
    );
    await insertAppNotification(client, pending.senior_user_id, 'senior_link_decision',
      'Accès accordé à un aidant', 'L’administration a confirmé votre accord pour une demande d’accès. Vous pouvez suspendre cet accès dans vos réglages.',
      'senior_link', pending.id);
    await insertAppNotification(client, pending.aidant_user_id, 'senior_link_decision',
      'Réponse à votre demande', 'L’administration a confirmé l’accord de la personne. Consultez votre espace.',
      'senior_link', pending.id);
    await client.query('COMMIT');
    res.json({ accepted: true });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de confirmer la demande.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/senior-links/removals', requireAuth, async (req, res) => {
  const otherId = req.body?.otherUserId;
  if (!['senior', 'aidant'].includes(req.authUser.role) || !isValidUuid(otherId)) {
    return res.status(400).json({ error: 'Association invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const seniorId = req.authUser.role === 'senior' ? req.authUser.id : otherId;
    const aidantId = req.authUser.role === 'aidant' ? req.authUser.id : otherId;
    const { rows } = await client.query(
      `SELECT link.senior_profile_id FROM app_aidant_senior_links link
       JOIN app_users senior ON senior.senior_id = link.senior_profile_id AND senior.role = 'senior'
       WHERE senior.id = $1 AND link.aidant_user_id = $2 FOR UPDATE OF link`,
      [seniorId, aidantId]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Association introuvable.' });
    }
    if (req.authUser.role === 'senior') {
      await client.query(
        `UPDATE app_aidant_senior_links SET suspended_at = COALESCE(suspended_at, CURRENT_TIMESTAMP)
         WHERE aidant_user_id = $1 AND senior_profile_id = $2`,
        [aidantId, rows[0].senior_profile_id]
      );
    }
    await client.query(
      `INSERT INTO app_aidant_unlink_requests (id, aidant_user_id, senior_user_id, requested_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (aidant_user_id, senior_user_id) WHERE status = 'pending'
       DO UPDATE SET requested_by = CASE WHEN EXCLUDED.requested_by = 'senior' THEN 'senior'
                                        ELSE app_aidant_unlink_requests.requested_by END`,
      [randomUUID(), aidantId, seniorId, req.authUser.role]
    );
    await client.query('COMMIT');
    res.status(202).json({ suspended: req.authUser.role === 'senior' });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de demander le retrait.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/admin/senior-link-removals', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT request.id, request.requested_by, request.created_at, request.code_sent_at, request.code_expires_at,
              request.code_expires_at <= CURRENT_TIMESTAMP AS code_expired,
              aidant.name AS aidant_name, senior.name AS senior_name,
              aidant.id AS aidant_id, senior.senior_id
       FROM app_aidant_unlink_requests request
       JOIN app_users aidant ON aidant.id = request.aidant_user_id
       JOIN app_users senior ON senior.id = request.senior_user_id
       WHERE request.status = 'pending' ORDER BY request.created_at`
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ requests: rows });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les demandes de retrait.');
  }
});

app.post('/api/admin/senior-link-removals/:id/send-code', requireAuth, requireAdmin, async (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Demande invalide.' });
  if (!notificationDelivery.isConfigured().email) {
    return res.status(503).json({ error: 'L’envoi d’e-mails n’est pas configuré.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT request.id, request.code_sent_at, senior.email
       FROM app_aidant_unlink_requests request
       JOIN app_users senior ON senior.id = request.senior_user_id
       WHERE request.id = $1 AND request.requested_by = 'senior'
         AND request.status = 'pending' AND senior.is_active = TRUE
       FOR UPDATE OF request`,
      [req.params.id]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Demande de senior introuvable.' });
    }
    if (rows[0].code_sent_at && Date.now() - new Date(rows[0].code_sent_at).getTime() < 60_000) {
      await client.query('ROLLBACK');
      return res.status(429).json({ error: 'Patientez une minute avant de renvoyer un code.' });
    }
    const code = randomBytes(16).toString('hex');
    await notificationDelivery.sendSeniorUnlinkCode(rows[0].email, code);
    await client.query(
      `UPDATE app_aidant_unlink_requests SET code_hash = $2, code_sent_at = CURRENT_TIMESTAMP,
         code_expires_at = CURRENT_TIMESTAMP + INTERVAL '30 minutes' WHERE id = $1`,
      [req.params.id, createHash('sha256').update(code).digest('hex')]
    );
    await client.query('COMMIT');
    res.json({ sent: true });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’envoyer le code de confirmation.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/senior-links/removals/:id/confirm', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') return res.status(403).json({ error: 'Action réservée au senior concerné.' });
  const code = typeof req.body?.code === 'string' ? req.body.code.trim().toLowerCase() : '';
  if (!isValidUuid(req.params.id) || !/^[0-9a-f]{32}$/.test(code)) {
    return res.status(400).json({ error: 'Code de confirmation invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await lockScheduleParticipants(client, null, req.authUser.seniorId);
    const hash = createHash('sha256').update(code).digest('hex');
    const { rows } = await client.query(
      `UPDATE app_aidant_unlink_requests SET status = 'completed', resolved_at = CURRENT_TIMESTAMP,
         code_hash = NULL, code_expires_at = NULL
       WHERE id = $1 AND senior_user_id = $2 AND requested_by = 'senior' AND status = 'pending'
         AND code_hash = $3 AND code_expires_at > CURRENT_TIMESTAMP
       RETURNING aidant_user_id`,
      [req.params.id, req.authUser.id, hash]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Code invalide, expiré ou déjà utilisé.' });
    }
    await client.query(
      `DELETE FROM app_aidant_senior_links WHERE aidant_user_id = $1 AND senior_profile_id = $2`,
      [rows[0].aidant_user_id, req.authUser.seniorId]
    );
    await client.query('COMMIT');
    res.json({ removed: true });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de confirmer le retrait.');
  } finally {
    if (client) client.release();
  }
});

const accessibleIncomingMessages = `
       FROM app_private_messages message
       JOIN app_users sender ON sender.id = message.sender_id AND sender.is_active = TRUE
       WHERE message.recipient_id = $1 AND message.recipient_hidden_at IS NULL
         AND (
           (EXISTS (SELECT 1 FROM app_user_contacts contact
             WHERE contact.user_id = $1 AND contact.contact_user_id = sender.id)
            AND EXISTS (SELECT 1 FROM app_user_contacts contact
             WHERE contact.user_id = sender.id AND contact.contact_user_id = $1))
           OR EXISTS (
             SELECT 1 FROM app_aidant_senior_links link
             JOIN app_users senior ON senior.senior_id = link.senior_profile_id
               AND senior.role = 'senior' AND senior.is_active = TRUE
             JOIN app_users aidant ON aidant.id = link.aidant_user_id
               AND aidant.role = 'aidant' AND aidant.is_active = TRUE
               AND (NOT aidant.is_legal_guardian OR aidant.guardian_verification_status = 'approved')
             WHERE link.suspended_at IS NULL AND
               ((senior.id = $1 AND aidant.id = sender.id) OR
                (senior.id = sender.id AND aidant.id = $1))
           )
         )`;

app.get('/api/assistant/daily-journal', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro', 'staff', 'establishment'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Ce carnet personnel n’est pas disponible pour ce compte.' });
  }
  if (!hasActivePremium(req.authUser)) {
    return res.status(402).json({ error: 'Lia personnelle est disponible uniquement avec la version payante active.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT id, response, created_at AS "createdAt"
       FROM app_louis_daily_entries
       WHERE user_id = $1 AND expires_at > CURRENT_TIMESTAMP
       ORDER BY created_at DESC, id DESC LIMIT 100`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ entries: rows });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger votre carnet personnel.');
  }
});

app.post('/api/assistant/daily-journal', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro', 'staff', 'establishment'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Ce carnet personnel n’est pas disponible pour ce compte.' });
  }
  if (!hasActivePremium(req.authUser)) {
    return res.status(402).json({ error: 'Lia personnelle est disponible uniquement avec la version payante active.' });
  }
  const message = validateAssistantMessage(req.body?.message);
  if (!message) return res.status(400).json({ error: 'Écrivez une réponse de 1 à 1 200 caractères.' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO app_louis_daily_entries (user_id, response)
       SELECT id, $2 FROM app_users WHERE id = $1 AND is_active = TRUE FOR SHARE
       RETURNING id, response, created_at AS "createdAt"`,
      [req.authUser.id, message]
    );
    if (!rows.length) return res.status(401).json({ error: 'Cette session n’est plus active.' });
    res.set('Cache-Control', 'private, no-store');
    res.status(201).json({ entry: rows[0] });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer votre réponse dans le carnet personnel.');
  }
});

app.post('/api/assistant/journal-summary', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro', 'staff', 'establishment'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Ce carnet personnel n’est pas disponible pour ce compte.' });
  }
  if (!hasActivePremium(req.authUser)) {
    return res.status(402).json({ error: 'Lia personnelle est disponible uniquement avec la version payante active.' });
  }
  if (req.body?.confirmed !== true) {
    return res.status(400).json({ error: 'Confirmez l’envoi de votre carnet à OpenAI, sans donnée de santé.' });
  }
  if (!limitAssistantMessages(req.authUser.id)) {
    return res.status(429).json({ error: 'Vous avez fait plusieurs demandes. Réessayez dans une minute.' });
  }
  try {
    const { rows: settings } = await pool.query('SELECT enabled FROM app_ai_settings WHERE id = 1');
    if (settings[0]?.enabled !== true) {
      return res.status(503).json({ error: 'L’assistant IA est actuellement désactivé par l’équipe.' });
    }
    const { rows } = await pool.query(
      `SELECT response FROM app_louis_daily_entries
       WHERE user_id = $1 AND expires_at > CURRENT_TIMESTAMP AND created_at > CURRENT_TIMESTAMP - INTERVAL '7 days'
       ORDER BY created_at ASC, id ASC LIMIT 30`,
      [req.authUser.id]
    );
    if (!rows.length) {
      return res.status(404).json({ error: 'Aucune note des 7 derniers jours à résumer.' });
    }
    const entries = rows.map(row => `- ${row.response}`).join('\n').slice(0, 6000);
    const summary = await suggestJournalSummary({
      entries, apiKey: process.env.AI_API_KEY,
      model: process.env.AI_MODEL
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ summary });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    sendApiError(res, error, 'Impossible de résumer votre carnet.');
  }
});

app.get('/api/assistant/context/today', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro', 'staff'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Ce contexte quotidien n’est pas disponible pour ce type de compte.' });
  }
  if (!hasActivePremium(req.authUser)) {
    return res.status(402).json({ error: 'Lia personnelle est disponible uniquement avec la version payante active.' });
  }
  try {
    const language = req.query.language === 'en' ? 'en' : 'fr';
    const text = await buildAssistantTodayContext(req.authUser, language);
    res.set('Cache-Control', 'private, no-store');
    res.json({ text });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    sendApiError(res, error, 'Impossible de préparer le résumé Lia du jour.');
  }
});

app.get('/api/messages/unread-count', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT count(*)::integer AS count ${accessibleIncomingMessages} AND message.read_at IS NULL`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ count: rows[0].count });
  } catch (error) {
    sendApiError(res, error, 'Impossible de compter les messages non lus.');
  }
});

app.get('/api/messages/inbox', requireAuth, async (req, res) => {
  try {
    if (req.query.view === 'conversations') {
      const { rows } = await pool.query(
        `SELECT * FROM (
           SELECT message.id, message.body, message.created_at, message.read_at,
                  sender.id AS sender_id, sender.name AS sender_name,
                  row_number() OVER (PARTITION BY sender.id ORDER BY message.created_at DESC, message.id DESC) AS position,
                  count(*) FILTER (WHERE message.read_at IS NULL) OVER (PARTITION BY sender.id)::integer AS unread_count
           ${accessibleIncomingMessages}
         ) conversations WHERE position = 1
         ORDER BY CASE WHEN $2::boolean THEN unread_count > 0 ELSE FALSE END DESC, created_at DESC, id DESC LIMIT 21`,
        [req.authUser.id, req.query.unreadFirst === '1']
      );
      res.set('Cache-Control', 'private, no-store');
      return res.json({
        hasMore: rows.length > 20,
        messages: rows.slice(0, 20).map(row => ({
          id: row.id, body: row.body, createdAt: row.created_at, read: Boolean(row.read_at),
          readAt: row.read_at, unreadCount: row.unread_count,
          senderUserId: row.sender_id, senderName: row.sender_name
        }))
      });
    }
    const { rows } = await pool.query(
      `SELECT message.id, message.body, message.created_at, message.read_at,
              sender.id AS sender_id, sender.name AS sender_name
       ${accessibleIncomingMessages}
       ORDER BY message.created_at DESC, message.id DESC LIMIT 20`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ messages: rows.map(row => ({
      id: row.id, body: row.body, createdAt: row.created_at, read: Boolean(row.read_at), readAt: row.read_at,
      senderUserId: row.sender_id, senderName: row.sender_name
    })) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger la boîte de réception.');
  }
});

app.get('/api/messages/contacts', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT other.id, other.name, other.premium_status, other.premium_until, association.linked,
              CASE WHEN association.linked THEN other.senior_id ELSE NULL END AS senior_profile_id
       FROM app_users other
       CROSS JOIN LATERAL (
         SELECT EXISTS (
           SELECT 1 FROM app_aidant_senior_links link
           JOIN app_users senior ON senior.senior_id = link.senior_profile_id
             AND senior.role = 'senior' AND senior.is_active = TRUE
           JOIN app_users aidant ON aidant.id = link.aidant_user_id
             AND aidant.role = 'aidant' AND aidant.is_active = TRUE
             AND (aidant.is_legal_guardian = FALSE OR aidant.guardian_verification_status = 'approved')
           WHERE link.suspended_at IS NULL AND
             ((senior.id = $1 AND aidant.id = other.id) OR
              (senior.id = other.id AND aidant.id = $1))
         ) AS linked
       ) association
       WHERE other.id <> $1 AND other.is_active = TRUE AND (
         (EXISTS (SELECT 1 FROM app_user_contacts contact
           WHERE contact.user_id = $1 AND contact.contact_user_id = other.id)
          AND EXISTS (SELECT 1 FROM app_user_contacts contact
           WHERE contact.user_id = other.id AND contact.contact_user_id = $1))
         OR association.linked
       )
       ORDER BY other.name, other.id`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ contacts: rows.map(row => ({
      id: row.id, name: row.name, premium: hasActivePremium(row), seniorProfileId: row.senior_profile_id,
      canSend: true
    })),
      premium: hasActivePremium(req.authUser) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger vos correspondants.');
  }
});

async function findMessageLink(client, userId, contactId, lock = false) {
  const { rows } = await client.query(
    `SELECT contact.premium_status, contact.premium_until, account.premium_status AS own_premium_status,
            account.premium_until AS own_premium_until
     FROM app_users account
     JOIN app_users contact ON contact.id = $2 AND contact.is_active = TRUE
     WHERE account.id = $1 AND account.is_active = TRUE AND account.id <> contact.id
     ${lock ? 'FOR SHARE OF account, contact' : ''}`,
    [userId, contactId]
  );
  if (!rows[0]) return null;
  const linked = await client.query(
    `SELECT link.aidant_user_id FROM app_aidant_senior_links link
     JOIN app_users senior ON senior.senior_id = link.senior_profile_id
       AND senior.role = 'senior' AND senior.is_active = TRUE
     JOIN app_users aidant ON aidant.id = link.aidant_user_id
       AND aidant.role = 'aidant' AND aidant.is_active = TRUE
       AND (aidant.is_legal_guardian = FALSE OR aidant.guardian_verification_status = 'approved')
     WHERE link.suspended_at IS NULL AND
       ((senior.id = $1 AND aidant.id = $2) OR
        (senior.id = $2 AND aidant.id = $1))
     ${lock ? 'FOR SHARE OF link' : ''}`,
    [userId, contactId]
  );
  if (linked.rows.length) return { ...rows[0], linked: true };
  const saved = await client.query(
    `SELECT id FROM app_user_contacts
     WHERE (user_id = $1 AND contact_user_id = $2) OR (user_id = $2 AND contact_user_id = $1)
     ${lock ? 'FOR SHARE' : ''}`,
    [userId, contactId]
  );
  return saved.rows.length === 2 ? { ...rows[0], linked: false } : null;
}

app.post('/api/messages/multiple', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Cet envoi est réservé au compte senior.' });
  }
  const recipients = req.body?.recipients;
  const body = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!Array.isArray(recipients) || recipients.length < 1 || recipients.length > 20 ||
      !recipients.every(isValidUuid) ||
      new Set(recipients.map(id => id.toLowerCase())).size !== recipients.length) {
    return res.status(400).json({ error: 'Choisissez entre 1 et 20 correspondants différents.' });
  }
  if (!body || body.length > 2000) {
    return res.status(400).json({ error: 'Écrivez un message de 1 à 2 000 caractères.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const ids = recipients.map(id => id.toLowerCase()).sort();
    for (const id of ids) {
      const contact = await findMessageLink(client, req.authUser.id, id, true);
      if (!contact) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Un correspondant n’est plus autorisé. Aucun message n’a été envoyé.' });
      }
    }
    for (const recipientId of ids) {
      const id = randomUUID();
      await client.query(
        'INSERT INTO app_private_messages (id, sender_id, recipient_id, body) VALUES ($1, $2, $3, $4)',
        [id, req.authUser.id, recipientId, body]
      );
      await insertAppNotification(client, recipientId, 'private_message', 'Nouveau message',
        'Vous avez reçu un nouveau message. Ouvrez la messagerie pour le lire.', 'private_message', id);
    }
    await client.query('COMMIT');
    res.status(201).json({ sent: ids.length });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’envoyer les messages.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/messages/safety-alerts', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT message.id, message.body, message.created_at, message.read_at, senior.name
       FROM app_safety_messages message
       JOIN app_users senior ON senior.id = message.senior_user_id AND senior.is_active = TRUE
       WHERE message.recipient_id = $1 AND message.hidden_at IS NULL
         AND message.created_at > CURRENT_TIMESTAMP - INTERVAL '30 days'
       ORDER BY message.created_at DESC, message.id DESC LIMIT 50`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ messages: rows.map(row => ({
      id: row.id, body: row.body, createdAt: row.created_at, read: Boolean(row.read_at),
      seniorName: row.name.trim().split(/\s+/)[0]
    })) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les messages de sécurité.');
  }
});

app.patch('/api/messages/safety-alerts/:id/read', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Message invalide.' });
  try {
    const { rows } = await pool.query(
      `UPDATE app_safety_messages message SET read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
       FROM app_users senior
       WHERE message.id = $1 AND message.recipient_id = $2 AND message.hidden_at IS NULL
         AND message.created_at > CURRENT_TIMESTAMP - INTERVAL '30 days'
         AND senior.id = message.senior_user_id AND senior.is_active = TRUE
       RETURNING message.id`,
      [req.params.id, req.authUser.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Message introuvable.' });
    res.json({ read: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de marquer ce message comme lu.');
  }
});

app.delete('/api/messages/safety-alerts/:id', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Message invalide.' });
  try {
    const { rows } = await pool.query(
      `UPDATE app_safety_messages message SET hidden_at = CURRENT_TIMESTAMP
       FROM app_users senior
       WHERE message.id = $1 AND message.recipient_id = $2 AND message.hidden_at IS NULL
         AND message.read_at IS NOT NULL AND message.created_at > CURRENT_TIMESTAMP - INTERVAL '30 days'
         AND senior.id = message.senior_user_id AND senior.is_active = TRUE
       RETURNING message.id`,
      [req.params.id, req.authUser.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Message lu introuvable.' });
    res.json({ deleted: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’effacer ce message.');
  }
});

app.get('/api/messages/:contactId', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.contactId)) return res.status(400).json({ error: 'Correspondant invalide.' });
  if (req.query.focus !== undefined && !isValidUuid(req.query.focus)) {
    return res.status(400).json({ error: 'Message invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    if (!await findMessageLink(client, req.authUser.id, req.params.contactId, true)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Ce correspondant n’est pas associé à votre compte.' });
    }
    const { rows } = await client.query(
      `WITH recent AS (
         SELECT id, sender_id, recipient_id, body, read_at, created_at
         FROM app_private_messages
         WHERE ((sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1))
           AND ((sender_id = $1 AND sender_hidden_at IS NULL) OR (recipient_id = $1 AND recipient_hidden_at IS NULL))
           AND (NOT $4::boolean OR (sender_id = $2 AND recipient_id = $1 AND read_at IS NULL) OR id = $3::uuid)
         ORDER BY CASE WHEN id = $3::uuid THEN 0 ELSE 1 END, created_at DESC, id DESC LIMIT 101
       ), page AS (
         SELECT * FROM recent
         ORDER BY CASE WHEN id = $3::uuid THEN 0 ELSE 1 END, created_at DESC, id DESC LIMIT 100
       )
       SELECT page.*, (SELECT count(*) > 100 FROM recent) AS has_more
       FROM page ORDER BY created_at, id`,
      [req.authUser.id, req.params.contactId, req.query.focus || null, req.query.view === 'unread']
    );
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.json({ hasMore: rows.length > 0 && rows[0].has_more, messages: rows.map(row => ({
      id: row.id, mine: row.sender_id === req.authUser.id, body: row.body,
      readAt: row.read_at, createdAt: row.created_at
    })) });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de charger les messages.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/messages/:contactId', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.contactId)) return res.status(400).json({ error: 'Correspondant invalide.' });
  const body = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!body || body.length > 2000) return res.status(400).json({ error: 'Écrivez un message de 1 à 2 000 caractères.' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const contact = await findMessageLink(client, req.authUser.id, req.params.contactId, true);
    if (!contact) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Ce correspondant n’est pas associé à votre compte.' });
    }
    const id = randomUUID();
    await client.query(
      'INSERT INTO app_private_messages (id, sender_id, recipient_id, body) VALUES ($1, $2, $3, $4)',
      [id, req.authUser.id, req.params.contactId, body]
    );
    await insertAppNotification(client, req.params.contactId, 'private_message', 'Nouveau message',
      'Vous avez reçu un nouveau message. Ouvrez la messagerie pour le lire.', 'private_message', id);
    await client.query('COMMIT');
    res.status(201).json({ id });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’envoyer le message.');
  } finally {
    if (client) client.release();
  }
});

app.patch('/api/messages/:contactId/read', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.contactId) || !Array.isArray(req.body?.ids) ||
      req.body.ids.length > 100 || !req.body.ids.every(isValidUuid)) {
    return res.status(400).json({ error: 'Messages à marquer comme lus invalides.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    if (!await findMessageLink(client, req.authUser.id, req.params.contactId, true)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Ce correspondant n’est pas associé à votre compte.' });
    }
    await client.query(
      `UPDATE app_private_messages SET read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
       WHERE id = ANY($1::uuid[]) AND recipient_id = $2 AND sender_id = $3`,
      [req.body.ids, req.authUser.id, req.params.contactId]
    );
    await client.query(
      `UPDATE app_notifications SET read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
       WHERE user_id = $1 AND entity_type = 'private_message' AND entity_id = ANY($2::uuid[])`,
      [req.authUser.id, req.body.ids]
    );
    await client.query('COMMIT');
    res.json({ read: true });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de confirmer la lecture des messages.');
  } finally {
    if (client) client.release();
  }
});

app.delete('/api/messages/:contactId/:messageId', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.contactId) || !isValidUuid(req.params.messageId)) {
    return res.status(400).json({ error: 'Message ou correspondant invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    if (!await findMessageLink(client, req.authUser.id, req.params.contactId, true)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Ce correspondant n’est pas associé à votre compte.' });
    }
    const { rows } = await client.query(
      `UPDATE app_private_messages
       SET sender_hidden_at = CASE WHEN sender_id = $1 THEN CURRENT_TIMESTAMP ELSE sender_hidden_at END,
           recipient_hidden_at = CASE WHEN recipient_id = $1 THEN CURRENT_TIMESTAMP ELSE recipient_hidden_at END
       WHERE id = $3 AND read_at IS NOT NULL
         AND ((sender_id = $1 AND recipient_id = $2 AND sender_hidden_at IS NULL)
           OR (recipient_id = $1 AND sender_id = $2 AND recipient_hidden_at IS NULL))
       RETURNING id, recipient_id`,
      [req.authUser.id, req.params.contactId, req.params.messageId]
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Message lu introuvable.' });
    }
    if (rows[0].recipient_id === req.authUser.id) {
      await client.query(
        `DELETE FROM app_notifications
         WHERE user_id = $1 AND entity_type = 'private_message' AND entity_id = $2`,
        [req.authUser.id, req.params.messageId]
      );
    }
    await client.query('COMMIT');
    res.json({ deleted: true });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’effacer ce message.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/notifications', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT notification.id, notification.notification_type, notification.title,
              notification.message, notification.entity_type, notification.entity_id,
              notification.read_at, notification.created_at, notification.association_reviewed_at,
              (SELECT aidant.name FROM app_aidant_link_requests request
               JOIN app_users aidant ON aidant.id = request.aidant_user_id
               WHERE notification.notification_type = 'senior_link_request'
                 AND request.id = notification.entity_id AND request.senior_user_id = notification.user_id
                 AND request.status = 'pending' AND aidant.is_active = TRUE AND aidant.is_legal_guardian = FALSE
               LIMIT 1) AS requester_name,
              CASE WHEN notification.entity_type = 'private_message' THEN (
                SELECT message.sender_id FROM app_private_messages message
                WHERE message.id = notification.entity_id AND message.recipient_id = notification.user_id
              ) ELSE NULL END AS sender_user_id,
              (SELECT message.id FROM app_safety_messages message
               JOIN app_users senior ON senior.id = message.senior_user_id AND senior.is_active = TRUE
               WHERE message.notification_id = notification.id AND message.recipient_id = notification.user_id
                 AND message.hidden_at IS NULL
                 AND message.created_at > CURRENT_TIMESTAMP - INTERVAL '30 days'
               LIMIT 1) AS safety_message_id,
              CASE
                WHEN notification.entity_type = 'care_visit' THEN (
                  SELECT visit.acceptance_status
                  FROM planning_visits visit
                  WHERE visit.id = notification.entity_id
                )
                WHEN notification.entity_type = 'service_booking' THEN (
                  SELECT booking.status
                  FROM planning_service_bookings booking
                  WHERE booking.id = notification.entity_id
                )
                WHEN notification.entity_type = 'video_call' THEN (
                  ${videoInvitationStatusSql}
                )
                ELSE NULL
              END AS entity_status
       FROM app_notifications notification
       WHERE notification.user_id = $1
         AND (notification.notification_type <> 'senior_link_request' OR EXISTS (
           SELECT 1 FROM app_aidant_link_requests request
           JOIN app_users aidant ON aidant.id = request.aidant_user_id
           WHERE request.id = notification.entity_id AND request.senior_user_id = notification.user_id
             AND request.status = 'pending' AND aidant.is_active = TRUE AND aidant.is_legal_guardian = FALSE
         ))
       ORDER BY notification.created_at DESC
       LIMIT 50`,
      [req.authUser.id]
    );
    res.json({
      unreadCount: rows.filter(row => !row.read_at &&
        (row.notification_type !== 'video_call_invite' || row.entity_status === 'ringing')).length,
      notifications: rows.map(row => ({
        id: row.id,
        type: row.notification_type,
        title: row.title,
        message: row.message,
        entityType: row.entity_type,
        entityId: row.entity_id,
        entityStatus: row.entity_status,
        senderUserId: row.sender_user_id,
        requesterName: row.requester_name,
        safetyMessageId: row.safety_message_id,
        read: Boolean(row.read_at),
        associationReviewed: Boolean(row.association_reviewed_at),
        createdAt: row.created_at
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger vos notifications.');
  }
});

app.get('/api/notifications/open/:notificationId', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.notificationId)) return res.status(400).json({ error: 'Identifiant de notification invalide.' });
  try {
    const { rows } = await pool.query(
      `SELECT notification.id, notification.notification_type, notification.entity_id,
              notification.title, notification.message, notification.created_at,
              message.sender_id,
              (SELECT safety.id FROM app_safety_messages safety
               JOIN app_users senior ON senior.id = safety.senior_user_id AND senior.is_active = TRUE
               WHERE safety.notification_id = notification.id AND safety.recipient_id = notification.user_id
                 AND safety.hidden_at IS NULL
                 AND safety.created_at > CURRENT_TIMESTAMP - INTERVAL '30 days'
               LIMIT 1) AS safety_message_id
       FROM app_notifications notification
       LEFT JOIN app_private_messages message ON notification.entity_type = 'private_message'
         AND message.id = notification.entity_id AND message.recipient_id = notification.user_id
       WHERE notification.id = $1 AND notification.user_id = $2`,
      [req.params.notificationId, req.authUser.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Notification introuvable.' });
    res.set('Cache-Control', 'private, no-store');
    res.json({
      id: rows[0].id, type: rows[0].notification_type,
      title: rows[0].title, message: rows[0].message, createdAt: rows[0].created_at,
      entityId: rows[0].entity_id, senderUserId: rows[0].sender_id, safetyMessageId: rows[0].safety_message_id
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger cette notification.');
  }
});

app.post('/api/planning/visits/:visitId/evaluation', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Seule la personne accompagnée ou son aidant peut évaluer la visite.' });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.visitId)) {
    return res.status(400).json({ error: 'Identifiant de visite invalide.' });
  }
  const { rating, comment } = req.body || {};
  if (!['green', 'orange', 'red'].includes(rating)) {
    return res.status(400).json({ error: 'Choisissez une pastille verte, orange ou rouge.' });
  }
  if (comment !== undefined && (typeof comment !== 'string' || comment.trim().length > 1500)) {
    return res.status(400).json({ error: 'Le commentaire est limité à 1 500 caractères.' });
  }
  const normalizedComment = typeof comment === 'string' ? comment.trim() || null : null;
  if (rating === 'red' && !normalizedComment) {
    return res.status(400).json({ error: 'Expliquez le problème dans un commentaire avant de signaler la visite en rouge.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: visits } = await client.query(
      `SELECT visit.id, visit.organization_id, visit.recipient_id
       FROM planning_visits visit
       JOIN planning_recipients recipient
         ON recipient.id = visit.recipient_id
        AND recipient.organization_id = visit.organization_id
       WHERE visit.id = $1
         AND visit.status = 'completed'
         AND visit.acceptance_status = 'accepted'
         AND recipient.senior_id = $2
         AND recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
       FOR UPDATE OF visit, recipient`,
      [req.params.visitId, req.authUser.seniorId]
    );
    if (!visits[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Visite terminée introuvable ou évaluation non autorisée.' });
    }
    const { rows: existing } = await client.query(
      `SELECT rating FROM planning_visit_evaluations
       WHERE visit_id = $1 AND rated_by = $2`,
      [visits[0].id, req.authUser.id]
    );
    const { rows: evaluations } = await client.query(
      `INSERT INTO planning_visit_evaluations
         (id, visit_id, organization_id, recipient_id, rated_by, rating, comment)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (visit_id, rated_by) DO UPDATE
       SET rating = EXCLUDED.rating,
           comment = EXCLUDED.comment,
           updated_at = CURRENT_TIMESTAMP
       RETURNING id, rating, comment`,
      [
        randomUUID(),
        visits[0].id,
        visits[0].organization_id,
        visits[0].recipient_id,
        req.authUser.id,
        rating,
        normalizedComment
      ]
    );

    if (rating === 'red' && existing[0]?.rating !== 'red') {
      const { rows: administrators } = await client.query(
        `SELECT id FROM app_users
         WHERE is_active = TRUE AND lower(email) = ANY($1::text[])`,
        [Array.from(adminEmails)]
      );
      for (const administrator of administrators) {
        await insertAppNotification(
          client,
          administrator.id,
          'visit_evaluation_red',
          'Signalement rouge après une intervention',
          'Une prestation terminée a reçu une évaluation rouge. Consultez le signalement dans l’espace administrateur.',
          'visit_evaluation',
          evaluations[0].id
        );
      }
    }

    await client.query('COMMIT');
    res.json({
      evaluation: {
        rating: evaluations[0].rating,
        comment: evaluations[0].comment
      }
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer votre évaluation.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/notifications/config', requireAuth, (req, res) => {
  res.json(notificationDelivery.publicConfiguration());
});

app.get('/api/notifications/preferences', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT notification_phone, email_notifications_enabled, sms_notifications_enabled
       FROM app_users
       WHERE id = $1`,
      [req.authUser.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Compte introuvable.' });
    res.json({
      phone: rows[0].notification_phone || '',
      emailEnabled: rows[0].email_notifications_enabled,
      smsEnabled: rows[0].sms_notifications_enabled
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger vos préférences de notification.');
  }
});

app.put('/api/notifications/preferences', requireAuth, async (req, res) => {
  const { phone, emailEnabled, smsEnabled } = req.body || {};
  if (typeof emailEnabled !== 'boolean' || typeof smsEnabled !== 'boolean' ||
      (phone !== undefined && phone !== null && typeof phone !== 'string')) {
    return res.status(400).json({ error: 'Vérifiez vos choix de notification.' });
  }
  const normalizedPhone = typeof phone === 'string' ? phone.trim() : '';
  if (smsEnabled && !/^\+[1-9]\d{7,14}$/.test(normalizedPhone)) {
    return res.status(400).json({ error: 'Saisissez un numéro mobile au format international, par exemple +33612345678.' });
  }
  const configuredChannels = notificationDelivery.isConfigured();
  if ((emailEnabled && !configuredChannels.email) || (smsEnabled && !configuredChannels.sms)) {
    return res.status(503).json({ error: 'Le canal demandé n’est pas encore configuré par l’administrateur.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_users
       SET notification_phone = $2,
           email_notifications_enabled = $3,
           sms_notifications_enabled = $4,
           email_notifications_consent_at = CASE
             WHEN $3 THEN COALESCE(email_notifications_consent_at, CURRENT_TIMESTAMP)
             ELSE NULL
           END,
           sms_notifications_consent_at = CASE
             WHEN $4 THEN COALESCE(sms_notifications_consent_at, CURRENT_TIMESTAMP)
             ELSE NULL
           END
       WHERE id = $1
       RETURNING notification_phone, email_notifications_enabled, sms_notifications_enabled`,
      [req.authUser.id, smsEnabled ? normalizedPhone : null, emailEnabled, smsEnabled]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Compte introuvable.' });
    res.json({
      phone: rows[0].notification_phone || '',
      emailEnabled: rows[0].email_notifications_enabled,
      smsEnabled: rows[0].sms_notifications_enabled
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer vos préférences de notification.');
  }
});

app.post('/api/notifications/push-subscriptions', requireAuth, async (req, res) => {
  const { platform, token, language = 'fr' } = req.body || {};
  if (!['android', 'ios', 'web'].includes(platform) ||
      typeof token !== 'string' || !token.trim() || token.length > 8192 ||
      !['fr', 'en'].includes(language)) {
    return res.status(400).json({ error: 'Inscription push invalide.' });
  }
  if (platform === 'ios') {
    return res.status(503).json({ error: 'Les notifications push de l’application iPhone ne sont pas encore disponibles.' });
  }
  const configuredChannels = notificationDelivery.isConfigured();
  if ((platform === 'web' && !configuredChannels.webPush) ||
      (platform !== 'web' && !configuredChannels.nativePush)) {
    return res.status(503).json({ error: 'Les notifications push ne sont pas encore configurées pour cet appareil.' });
  }
  const normalizedToken = token.trim();
  if (platform === 'web' && !isAllowedWebPushSubscription(normalizedToken)) {
    return res.status(400).json({ error: 'Abonnement Web Push invalide ou fournisseur non autorisé.' });
  }
  try {
    const sessionHash = createHash('sha256').update(req.authToken).digest('hex');
    const result = await pool.query(
      `INSERT INTO app_push_subscriptions (id, user_id, platform, token, language, session_token_hash)
       SELECT $1, $2, $3, $4, $5, session.token_hash
       FROM app_sessions session
       WHERE session.token_hash = $6 AND session.user_id = $2 AND session.expires_at > CURRENT_TIMESTAMP
       ON CONFLICT (platform, token)
       DO UPDATE SET id = EXCLUDED.id, user_id = EXCLUDED.user_id, language = EXCLUDED.language,
         session_token_hash = EXCLUDED.session_token_hash, created_at = CURRENT_TIMESTAMP
       RETURNING id`,
      [randomUUID(), req.authUser.id, platform, normalizedToken, language, sessionHash]
    );
    if (!result.rows.length) return res.status(401).json({ error: 'Votre session a expiré. Reconnectez-vous.' });
    res.status(201).json({ registered: true, registrationId: result.rows[0].id });
  } catch (error) {
    if (error.code === '23503' && error.constraint === 'app_push_subscriptions_session_token_hash_fkey') {
      return res.status(401).json({ error: 'Votre session a expiré. Reconnectez-vous.' });
    }
    sendApiError(res, error, 'Impossible d’enregistrer cet appareil pour les notifications.');
  }
});

app.patch('/api/notifications/push-subscriptions', requireAuth, async (req, res) => {
  const { platform, token, language, registrationId } = req.body || {};
  if (!['android', 'ios', 'web'].includes(platform) ||
      typeof token !== 'string' || !token.trim() || token.length > 8192 ||
      !['fr', 'en'].includes(language) ||
      (registrationId !== undefined && !isValidUuid(registrationId))) {
    return res.status(400).json({ error: 'Inscription push invalide.' });
  }
  try {
    const sessionHash = createHash('sha256').update(req.authToken).digest('hex');
    const result = await pool.query(
      `UPDATE app_push_subscriptions
       SET language = $5,
           id = CASE WHEN session_token_hash IS NULL THEN $6::uuid ELSE id END,
           session_token_hash = COALESCE(session_token_hash, $4)
       WHERE user_id = $1 AND platform = $2 AND token = $3
         AND (session_token_hash = $4 OR session_token_hash IS NULL)
         AND ($7::uuid IS NULL OR id = $7::uuid)
         AND EXISTS (
           SELECT 1 FROM app_sessions session
           WHERE session.token_hash = $4 AND session.user_id = $1 AND session.expires_at > CURRENT_TIMESTAMP
         )
       RETURNING id`,
      [req.authUser.id, platform, token.trim(), sessionHash, language, randomUUID(), registrationId || null]
    );
    if (!result.rows.length) {
      const session = await pool.query(
        'SELECT 1 FROM app_sessions WHERE token_hash = $1 AND user_id = $2 AND expires_at > CURRENT_TIMESTAMP',
        [sessionHash, req.authUser.id]
      );
      if (!session.rows.length) return res.status(401).json({ error: 'Votre session a expiré. Reconnectez-vous.' });
      return res.status(404).json({ error: 'Cet appareil n’est pas inscrit pour cette session.' });
    }
    res.json({ updated: true, registrationId: result.rows[0].id });
  } catch (error) {
    if (error.code === '23503' && error.constraint === 'app_push_subscriptions_session_token_hash_fkey') {
      return res.status(401).json({ error: 'Votre session a expiré. Reconnectez-vous.' });
    }
    sendApiError(res, error, 'Impossible de mettre à jour la langue des notifications push.');
  }
});

app.delete('/api/notifications/push-subscriptions', requireAuth, async (req, res) => {
  const { platform, token, registrationId } = req.body || {};
  if (!['android', 'ios', 'web'].includes(platform) ||
      typeof token !== 'string' || !token.trim() || token.length > 8192 ||
      (registrationId !== undefined && !isValidUuid(registrationId))) {
    return res.status(400).json({ error: 'Inscription push invalide.' });
  }
  try {
    const result = await pool.query(
      `DELETE FROM app_push_subscriptions
       WHERE user_id = $1 AND platform = $2 AND token = $3
         AND (session_token_hash = $4 OR session_token_hash IS NULL)
         AND ($5::uuid IS NULL OR id = $5::uuid)
       RETURNING id`,
      [req.authUser.id, platform, token.trim(), createHash('sha256').update(req.authToken).digest('hex'), registrationId || null]
    );
    if (!result.rows.length) {
      const existing = await pool.query(
        'SELECT id FROM app_push_subscriptions WHERE platform = $1 AND token = $2',
        [platform, token.trim()]
      );
      if (existing.rows.length) {
        return res.status(409).json({ error: 'Cet appareil a été réinscrit ou est utilisé par une autre session. Actualisez ses réglages de notifications.' });
      }
    }
    res.json({ registered: false });
  } catch (error) {
    sendApiError(res, error, 'Impossible de désactiver les notifications sur cet appareil.');
  }
});

app.post('/api/notifications/:notificationId/association-reviewed', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.notificationId)) {
    return res.status(400).json({ error: 'Identifiant de notification invalide.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_notifications
       SET association_reviewed_at = COALESCE(association_reviewed_at, CURRENT_TIMESTAMP),
           read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
       WHERE id = $1 AND user_id = $2 AND notification_type = 'senior_link_decision'
       RETURNING id`,
      [req.params.notificationId, req.authUser.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Notification introuvable.' });
    res.json({ reviewed: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de fermer cette notification.');
  }
});

app.patch('/api/notifications/:notificationId', requireAuth, async (req, res) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.notificationId)) {
    return res.status(400).json({ error: 'Identifiant de notification invalide.' });
  }
  if (req.body?.read !== true) {
    return res.status(400).json({ error: 'Indiquez que la notification a été lue.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE app_notifications
       SET read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [req.params.notificationId, req.authUser.id]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'Notification introuvable.' });
    }
    res.json({ read: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier cette notification.');
  }
});

app.put('/api/planning/professional-location', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Le rayon d’intervention est réservé aux comptes professionnels.' });
  }
  const { latitude, longitude, serviceRadiusKm } = req.body || {};
  const hasLatitude = latitude !== undefined && latitude !== null;
  const hasLongitude = longitude !== undefined && longitude !== null;
  if (hasLatitude !== hasLongitude ||
      (hasLatitude &&
        (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
         typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180)) ||
      (!hasLatitude && !req.authUser.hasHomeLocation) ||
      !Number.isInteger(serviceRadiusKm) || serviceRadiusKm < 1 || serviceRadiusKm > 500) {
    return res.status(400).json({ error: 'Enregistrez une position valide et un rayon compris entre 1 et 500 km.' });
  }

  try {
    const { rows } = await pool.query(
      `UPDATE app_users
       SET home_latitude = COALESCE($2, home_latitude),
           home_longitude = COALESCE($3, home_longitude),
           service_radius_km = $4
       WHERE id = $1 AND role = 'pro'
       RETURNING service_radius_km, home_latitude, home_longitude`,
      [req.authUser.id, hasLatitude ? latitude : null, hasLongitude ? longitude : null, serviceRadiusKm]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'Compte professionnel introuvable.' });
    }
    res.json({
      serviceRadiusKm: rows[0].service_radius_km,
      hasHomeLocation: rows[0].home_latitude !== null && rows[0].home_longitude !== null
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer votre zone d’intervention.');
  }
});

app.post('/api/auth/logout', requireAuth, async (req, res) => {
  try {
    await authService.logout(req.authToken);
    res.status(204).end();
  } catch (error) {
    sendApiError(res, error, 'Impossible de fermer la session.');
  }
});

app.get('/api/planning/consents', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette page est réservée à la personne accompagnée et à son aidant.' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT recipient.id, recipient.name, organization.name AS organization_name,
              recipient.consent_at, recipient.consent_revoked_at
       FROM planning_recipients recipient
       JOIN planning_organizations organization ON organization.id = recipient.organization_id
       WHERE recipient.senior_id = $1
       ORDER BY recipient.created_at DESC`,
      [req.authUser.seniorId]
    );
    res.json(rows.map(row => ({
      id: row.id,
      name: row.name,
      organizationName: row.organization_name,
      consented: Boolean(row.consent_at && !row.consent_revoked_at)
    })));
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les demandes de partage.');
  }
});

app.post('/api/planning/consents/:recipientId', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette action est réservée à la personne accompagnée et à son aidant.' });
  }
  if (typeof req.body?.consented !== 'boolean') {
    return res.status(400).json({ error: 'Indiquez si vous autorisez ou retirez le partage.' });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.recipientId)) {
    return res.status(400).json({ error: 'Demande de partage invalide.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE planning_recipients
       SET consented_by = CASE WHEN $3 THEN $2::uuid ELSE NULL END,
           consent_at = CASE WHEN $3 THEN CURRENT_TIMESTAMP ELSE consent_at END,
           consent_revoked_at = CASE WHEN $3 THEN NULL ELSE CURRENT_TIMESTAMP END,
           phone = CASE WHEN $3 THEN phone ELSE NULL END,
           address = CASE WHEN $3 THEN address ELSE NULL END,
           latitude = CASE WHEN $3 THEN latitude ELSE NULL END,
           longitude = CASE WHEN $3 THEN longitude ELSE NULL END,
           position_consented_by = CASE WHEN $3 THEN position_consented_by ELSE NULL END,
           position_consent_at = CASE WHEN $3 THEN position_consent_at ELSE NULL END,
           emergency_contact_name = CASE WHEN $3 THEN emergency_contact_name ELSE NULL END,
           emergency_contact_phone = CASE WHEN $3 THEN emergency_contact_phone ELSE NULL END,
           access_instructions = CASE WHEN $3 THEN access_instructions ELSE NULL END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND senior_id = $4
       RETURNING id`,
      [req.params.recipientId, req.authUser.id, req.body.consented, req.authUser.seniorId]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Demande de partage introuvable.' });
    }

    if (!req.body.consented) {
      await client.query(
        `DELETE FROM app_notifications
         WHERE entity_type = 'google_schedule_change' AND entity_id IN (
           SELECT sync.id FROM planning_google_events sync
           WHERE (sync.entity_kind = 'visit' AND sync.entity_id IN (
             SELECT visit.id FROM planning_visits visit WHERE visit.recipient_id = $1
           )) OR (sync.entity_kind = 'service' AND sync.entity_id IN (
             SELECT booking.id FROM planning_service_bookings booking WHERE booking.recipient_id = $1
           ))
         )`,
        [req.params.recipientId]
      );
      await client.query(
        `UPDATE planning_google_events sync SET senior_id = NULL, proposal = NULL
         WHERE (sync.entity_kind = 'visit' AND sync.entity_id IN (
           SELECT visit.id FROM planning_visits visit WHERE visit.recipient_id = $1
         )) OR (sync.entity_kind = 'service' AND sync.entity_id IN (
           SELECT booking.id FROM planning_service_bookings booking WHERE booking.recipient_id = $1
         ))`,
        [req.params.recipientId]
      );
      await client.query(
        `DELETE FROM app_notifications
         WHERE entity_id IN (
           SELECT visit.id FROM planning_visits visit WHERE visit.recipient_id = $1
           UNION
           SELECT booking.id FROM planning_service_bookings booking WHERE booking.recipient_id = $1
         )`,
        [req.params.recipientId]
      );
      await client.query(
        `DELETE FROM planning_visits
         WHERE recipient_id = $1`,
        [req.params.recipientId]
      );
      await client.query(
        `DELETE FROM planning_recipient_notes WHERE recipient_id = $1`,
        [req.params.recipientId]
      );
      await client.query(
        `DELETE FROM planning_service_bookings WHERE recipient_id = $1`,
        [req.params.recipientId]
      );
    }
    await client.query('COMMIT');
    res.json({ consented: req.body.consented });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de modifier l’autorisation de partage.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/planning/coordinator', requireAuth, requireCoordinator, async (req, res) => {
  try {
    const [membersResult, recipientsResult, visitsResult, servicePartnersResult] = await Promise.all([
      pool.query(
        `SELECT user_account.id, user_account.name, user_account.email
         FROM planning_org_members member
         JOIN app_users user_account ON user_account.id = member.user_id
         WHERE member.organization_id = $1 AND member.role = 'professional'
           AND user_account.is_active = TRUE
           AND user_account.verification_status = 'approved'
         ORDER BY user_account.name`,
        [req.planningOrganizationId]
      ),
      pool.query(
        `SELECT recipient.id, recipient.name,
                (recipient.consent_at IS NOT NULL AND recipient.consent_revoked_at IS NULL) AS consented,
                CASE WHEN recipient.consent_at IS NOT NULL AND recipient.consent_revoked_at IS NULL
                  THEN recipient.phone ELSE NULL END AS phone,
                CASE WHEN recipient.consent_at IS NOT NULL AND recipient.consent_revoked_at IS NULL
                  THEN recipient.address ELSE NULL END AS address,
                CASE WHEN recipient.consent_at IS NOT NULL AND recipient.consent_revoked_at IS NULL
                  THEN recipient.emergency_contact_name ELSE NULL END AS emergency_contact_name,
                CASE WHEN recipient.consent_at IS NOT NULL AND recipient.consent_revoked_at IS NULL
                  THEN recipient.emergency_contact_phone ELSE NULL END AS emergency_contact_phone,
                CASE WHEN recipient.consent_at IS NOT NULL AND recipient.consent_revoked_at IS NULL
                  THEN recipient.access_instructions ELSE NULL END AS access_instructions
         FROM planning_recipients recipient
         WHERE recipient.organization_id = $1
         ORDER BY recipient.name`,
        [req.planningOrganizationId]
      ),
      pool.query(
        `SELECT visit.id, visit.scheduled_at, visit.visit_type,
                recipient.name AS recipient_name, recipient.id AS recipient_id
         FROM planning_visits visit
         JOIN planning_recipients recipient
           ON recipient.id = visit.recipient_id
          AND recipient.organization_id = visit.organization_id
         WHERE visit.organization_id = $1
           AND visit.acceptance_status = 'accepted'
           AND recipient.consent_at IS NOT NULL
           AND recipient.consent_revoked_at IS NULL
           AND visit.scheduled_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
           AND visit.scheduled_at < CURRENT_TIMESTAMP + INTERVAL '30 days'
         ORDER BY visit.scheduled_at DESC`,
        [req.planningOrganizationId]
      ),
      pool.query(
        `SELECT partner.id, partner.user_id, partner.service_type, partner.display_name,
                partner.service_area, partner.billing_model, user_account.name AS member_name
         FROM planning_service_partners partner
         JOIN app_users user_account ON user_account.id = partner.user_id
         WHERE partner.organization_id = $1 AND partner.active = TRUE
         ORDER BY partner.service_type, partner.display_name`,
        [req.planningOrganizationId]
      )
    ]);
    await pool.query(
      `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
       SELECT recipient.organization_id, recipient.id, $2, 'contact_view'
       FROM planning_recipients recipient
       WHERE recipient.organization_id = $1
         AND recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM planning_access_audit audit
           WHERE audit.recipient_id = recipient.id AND audit.user_id = $2
             AND audit.action = 'contact_view'
             AND audit.created_at > CURRENT_TIMESTAMP - INTERVAL '5 minutes'
         )`,
      [req.planningOrganizationId, req.authUser.id]
    );
    for (const visit of visitsResult.rows) {
      await pool.query(
        `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
         SELECT $1, $2, $3, 'coordinator_schedule_view'
         WHERE NOT EXISTS (
           SELECT 1 FROM planning_access_audit
           WHERE recipient_id = $2 AND user_id = $3 AND action = 'coordinator_schedule_view'
             AND created_at > CURRENT_TIMESTAMP - INTERVAL '5 minutes'
         )`,
        [req.planningOrganizationId, visit.recipient_id, req.authUser.id]
      );
    }
    res.json({
      members: membersResult.rows,
      visits: visitsResult.rows.map(row => ({
        id: row.id,
        scheduledAt: row.scheduled_at,
        visitType: row.visit_type,
        recipientName: row.recipient_name
      })),
      servicePartners: servicePartnersResult.rows.map(row => ({
        id: row.id,
        userId: row.user_id,
        serviceType: row.service_type,
        displayName: row.display_name,
        serviceArea: row.service_area,
        billingModel: row.billing_model,
        memberName: row.member_name
      })),
      recipients: recipientsResult.rows.map(row => ({
        id: row.id,
        name: row.name,
        consented: row.consented,
        phone: row.phone,
        address: row.address,
        emergencyContactName: row.emergency_contact_name,
        emergencyContactPhone: row.emergency_contact_phone,
        accessInstructions: row.access_instructions
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger le planning de l’équipe.');
  }
});

app.post('/api/planning/services/partners', requireAuth, requireCoordinator, async (req, res) => {
  const { memberId, serviceType, billingModel } = req.body || {};
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof memberId !== 'string' || !uuidPattern.test(memberId)) {
    return res.status(400).json({ error: 'Sélectionnez un intervenant valide.' });
  }
  if (!['meal_delivery', 'hairdresser', 'housekeeping'].includes(serviceType)) {
    return res.status(400).json({ error: 'Choisissez un service du quotidien valide.' });
  }
  if (!['subscription', 'per_completed_booking'].includes(billingModel)) {
    return res.status(400).json({ error: 'Choisissez un mode de rémunération valide.' });
  }

  try {
    const displayName = requiredText(req.body?.displayName, 160, 'nom du service');
    const serviceArea = optionalText(req.body?.serviceArea ?? '', 160, 'zone d’intervention');
    const { rows } = await pool.query(
      `INSERT INTO planning_service_partners
         (id, organization_id, user_id, service_type, display_name, service_area, billing_model)
       SELECT $1, $2, member.user_id, $4, $5, $6, $7
       FROM planning_org_members member
       JOIN app_users account
         ON account.id = member.user_id
        AND account.is_active = TRUE
        AND account.verification_status = 'approved'
       WHERE member.organization_id = $2
         AND member.user_id = $3
         AND member.role = 'professional'
       ON CONFLICT (organization_id, user_id, service_type)
       DO UPDATE SET display_name = EXCLUDED.display_name,
                     service_area = EXCLUDED.service_area,
                     billing_model = EXCLUDED.billing_model,
                     active = TRUE
       RETURNING id, display_name, service_type, service_area, billing_model`,
      [randomUUID(), req.planningOrganizationId, memberId, serviceType, displayName, serviceArea, billingModel]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'Cet intervenant doit d’abord être ajouté à l’équipe.' });
    }
    res.status(201).json({
      partner: {
        id: rows[0].id,
        displayName: rows[0].display_name,
        serviceType: rows[0].service_type,
        serviceArea: rows[0].service_area,
        billingModel: rows[0].billing_model
      }
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer ce partenaire.');
  }
});

app.get('/api/planning/services/catalog', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Le catalogue est réservé à la personne accompagnée et à son aidant.' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT partner.id, partner.display_name, partner.service_type, partner.service_area,
              organization.name AS organization_name,
              ratings.rating_count, ratings.rating_average,
              recipient.id AS recipient_id, recipient.name AS recipient_name
       FROM planning_service_partners partner
       JOIN planning_organizations organization ON organization.id = partner.organization_id
       LEFT JOIN (
         SELECT booking.partner_id, COUNT(review.booking_id)::int AS rating_count,
                ROUND(AVG(review.rating)::numeric, 1) AS rating_average
         FROM planning_service_reviews review
         JOIN planning_service_bookings booking
           ON booking.id = review.booking_id AND booking.status = 'completed'
         JOIN planning_recipients reviewed_recipient
           ON reviewed_recipient.id = review.recipient_id
          AND reviewed_recipient.consent_at IS NOT NULL
          AND reviewed_recipient.consent_revoked_at IS NULL
         GROUP BY booking.partner_id
       ) ratings ON ratings.partner_id = partner.id
       JOIN planning_org_members member
         ON member.organization_id = partner.organization_id
        AND member.user_id = partner.user_id
        AND member.role = 'professional'
       JOIN app_users professional
         ON professional.id = member.user_id
        AND professional.is_active = TRUE
        AND professional.verification_status = 'approved'
       JOIN planning_recipients recipient
         ON recipient.organization_id = partner.organization_id
        AND recipient.senior_id = $1
        AND recipient.consent_at IS NOT NULL
        AND recipient.consent_revoked_at IS NULL
       WHERE partner.active = TRUE
       ORDER BY partner.service_type, partner.display_name`,
      [req.authUser.seniorId]
    );
    res.json({
      partners: rows.map(row => ({
        id: row.id,
        displayName: row.display_name,
        serviceType: row.service_type,
        serviceArea: row.service_area,
        organizationName: row.organization_name,
        ratingCount: row.rating_count || 0,
        ratingAverage: row.rating_average === null ? null : Number(row.rating_average),
        recipientId: row.recipient_id,
        recipientName: row.recipient_name
      }))
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les services disponibles.');
  }
});

function parseFutureParisAppointment(scheduledAt) {
  const localStart = typeof scheduledAt === 'string' &&
    /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(scheduledAt);
  const zonedStart = typeof scheduledAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(scheduledAt);
  const startsAt = localStart && isValidIsoDate(localStart[1])
    ? zonedDateTimeToUtc(localStart[1], `${localStart[2]}:${localStart[3]}`, 'Europe/Paris')
    : zonedStart ? new Date(scheduledAt) : null;
  if (!startsAt || !Number.isFinite(startsAt.getTime()) || startsAt.getTime() <= Date.now()) {
    throw new AuthError(400, 'Choisissez une date et une heure futures valides (heure de Paris).');
  }
  if (localStart) {
    const timeFormatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
    const ambiguous = [-3600000, 3600000].some(offset => {
      const other = new Date(startsAt.getTime() + offset);
      return dateInTimeZone(other, 'Europe/Paris') === localStart[1] &&
        timeFormatter.format(other) === `${localStart[2]}:${localStart[3]}`;
    });
    if (ambiguous) {
      throw new AuthError(400, 'Cette heure existe deux fois à Paris lors du changement d’heure. Choisissez une autre heure.');
    }
  }
  return startsAt;
}

app.post('/api/planning/services/bookings', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Seule la personne accompagnée ou son aidant peut demander un service.' });
  }
  const { partnerId, scheduledAt } = req.body || {};
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof partnerId !== 'string' || !uuidPattern.test(partnerId)) {
    return res.status(400).json({ error: 'Sélectionnez un partenaire valide.' });
  }
  let client;
  try {
    const startsAt = parseFutureParisAppointment(scheduledAt);
    const requestNote = optionalText(req.body?.requestNote ?? '', 500, 'précision pratique');
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `WITH inserted AS (
         INSERT INTO planning_service_bookings
           (id, organization_id, recipient_id, partner_id, created_by, requested_at, request_note)
         SELECT $1, partner.organization_id, recipient.id, partner.id, $4, $5, $6
         FROM planning_service_partners partner
         JOIN planning_org_members member
           ON member.organization_id = partner.organization_id
          AND member.user_id = partner.user_id
          AND member.role = 'professional'
         JOIN app_users professional
           ON professional.id = member.user_id
          AND professional.is_active = TRUE
          AND professional.verification_status = 'approved'
         JOIN planning_recipients recipient
           ON recipient.organization_id = partner.organization_id
          AND recipient.senior_id = $3
          AND recipient.consent_at IS NOT NULL
          AND recipient.consent_revoked_at IS NULL
         WHERE partner.id = $2 AND partner.active = TRUE
         RETURNING id, recipient_id, partner_id
       )
       SELECT inserted.id, recipient.name AS recipient_name, partner.user_id,
              partner.display_name, organization.coordinator_user_id
       FROM inserted
       JOIN planning_recipients recipient ON recipient.id = inserted.recipient_id
       JOIN planning_service_partners partner ON partner.id = inserted.partner_id
       JOIN planning_organizations organization ON organization.id = partner.organization_id`,
      [randomUUID(), partnerId, req.authUser.seniorId, req.authUser.id, startsAt.toISOString(), requestNote]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Partenaire indisponible ou partage non autorisé.' });
    }
    const booking = rows[0];
    await insertAppNotification(
      client,
      booking.user_id,
      'service_booking_invite',
      'Nouvelle demande de rendez-vous',
      `${booking.recipient_name} demande un rendez-vous « ${booking.display_name} » le ${startsAt.toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })} (heure de Paris).`,
      'service_booking',
      booking.id
    );
    await client.query('COMMIT');
    res.status(201).json({ bookingId: booking.id, status: 'requested' });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’envoyer la demande de rendez-vous.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/planning/services/bookings', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant', 'pro'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès au planning des services non autorisé.' });
  }

  let scheduleDate = null;
  if (req.query.date !== undefined) {
    const value = req.query.date;
    const parsedDate = typeof value === 'string' ? new Date(`${value}T00:00:00.000Z`) : null;
    if (typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !Number.isFinite(parsedDate?.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== value) {
      return res.status(400).json({ error: 'Choisissez une date de planning valide.' });
    }
    scheduleDate = value;
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT booking.id, booking.requested_at, booking.status, booking.request_note,
              CASE WHEN $2 IN ('senior', 'aidant') THEN service_review.rating ELSE NULL END AS family_rating,
              partner.display_name, partner.service_type, partner.service_area,
              recipient.id AS recipient_id, recipient.name AS recipient_name,
              CASE WHEN booking.status IN ('confirmed', 'completed')
                         AND ((partner.user_id = $3 AND $2 = 'pro') OR $5)
                   THEN recipient.phone ELSE NULL END AS recipient_phone,
              CASE WHEN booking.status IN ('confirmed', 'completed')
                         AND ((partner.user_id = $3 AND $2 = 'pro') OR $5)
                   THEN recipient.address ELSE NULL END AS recipient_address,
              CASE WHEN booking.status IN ('confirmed', 'completed')
                          AND partner.user_id = $3 AND $2 = 'pro'
                   THEN recipient.latitude ELSE NULL END AS recipient_latitude,
              CASE WHEN booking.status IN ('confirmed', 'completed')
                          AND partner.user_id = $3 AND $2 = 'pro'
                   THEN recipient.longitude ELSE NULL END AS recipient_longitude,
              professional.home_latitude, professional.home_longitude, professional.service_radius_km
       FROM planning_service_bookings booking
       JOIN planning_service_partners partner
         ON partner.id = booking.partner_id
        AND partner.organization_id = booking.organization_id
       JOIN planning_recipients recipient
         ON recipient.id = booking.recipient_id
        AND recipient.organization_id = booking.organization_id
       LEFT JOIN planning_service_reviews service_review
         ON service_review.booking_id = booking.id
       LEFT JOIN app_users professional
         ON professional.id = $3 AND $2 = 'pro'
       WHERE recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
         AND (
           ($2 = 'pro' AND partner.user_id = $3 AND EXISTS (
             SELECT 1 FROM planning_org_members member
             WHERE member.organization_id = booking.organization_id
               AND member.user_id = $3 AND member.role = 'professional'
           ))
           OR ($5 AND EXISTS (
             SELECT 1 FROM planning_organizations organization
             WHERE organization.id = booking.organization_id
               AND organization.coordinator_user_id = $3
           ))
           OR ($2 IN ('senior', 'aidant') AND recipient.senior_id = $4)
         )
         AND ($1::date IS NULL OR (
           booking.requested_at >= ($1::date::timestamp AT TIME ZONE 'Europe/Paris')
           AND booking.requested_at < (($1::date + 1)::timestamp AT TIME ZONE 'Europe/Paris')
         ))
         AND ($1::date IS NOT NULL OR (
           booking.requested_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
           AND booking.requested_at < CURRENT_TIMESTAMP + INTERVAL '90 days'
         ))
         AND ($2 != 'pro' OR booking.status != 'requested')
       ORDER BY booking.requested_at`,
      [scheduleDate, req.authUser.role, req.authUser.id, req.authUser.seniorId, req.authUser.isCoordinator]
    );
    if (req.authUser.role === 'pro') {
      for (const row of rows) {
        if (row.recipient_phone || row.recipient_address) {
          await client.query(
            `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
             SELECT booking.organization_id, $1, $2, 'service_contact_view'
             FROM planning_service_bookings booking
             WHERE booking.id = $3
               AND NOT EXISTS (
                 SELECT 1 FROM planning_access_audit
                 WHERE recipient_id = $1 AND user_id = $2 AND action = 'service_contact_view'
                   AND created_at > CURRENT_TIMESTAMP - INTERVAL '5 minutes'
               )`,
            [row.recipient_id, req.authUser.id, row.id]
          );
        }
      }
    }
    await client.query('COMMIT');
    res.json({
      bookings: rows.map(row => ({
        id: row.id,
        scheduledAt: row.requested_at,
        status: row.status,
        requestNote: row.request_note,
        familyRating: row.family_rating === null ? null : Number(row.family_rating),
        serviceType: row.service_type,
        partnerName: row.display_name,
        serviceArea: row.service_area,
        ...getServiceDistance(
          row.home_latitude,
          row.home_longitude,
          row.recipient_latitude,
          row.recipient_longitude,
          row.service_radius_km
        ),
        recipient: {
          name: row.recipient_name,
          phone: row.recipient_phone,
          address: row.recipient_address
        }
      }))
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de charger les rendez-vous de services.');
  } finally {
    if (client) client.release();
  }
});

app.patch('/api/planning/services/bookings/:bookingId', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant', 'pro'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Modification du rendez-vous non autorisée.' });
  }
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(req.params.bookingId)) {
    return res.status(400).json({ error: 'Identifiant de rendez-vous invalide.' });
  }
  const { status, expectedStatus } = req.body || {};
  if (!['confirmed', 'completed', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Choisissez un statut de rendez-vous valide.' });
  }
  if (expectedStatus !== undefined && expectedStatus !== 'requested') {
    return res.status(400).json({ error: 'Le statut attendu de l’invitation est invalide.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT booking.id, booking.status, booking.organization_id, booking.recipient_id, booking.requested_at,
              booking.created_by, partner.user_id, partner.display_name,
              recipient.senior_id, recipient.name AS recipient_name,
              senior_account.id AS senior_user_id,
              organization.coordinator_user_id
       FROM planning_service_bookings booking
       JOIN planning_service_partners partner
         ON partner.id = booking.partner_id
        AND partner.organization_id = booking.organization_id
       JOIN planning_recipients recipient
         ON recipient.id = booking.recipient_id
        AND recipient.organization_id = booking.organization_id
       LEFT JOIN app_users senior_account ON senior_account.senior_id = recipient.senior_id
       JOIN planning_organizations organization ON organization.id = booking.organization_id
       WHERE booking.id = $1
         AND recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
         AND (
           (partner.user_id = $2 AND $3 = 'pro' AND EXISTS (
             SELECT 1 FROM planning_org_members member
             WHERE member.organization_id = booking.organization_id
               AND member.user_id = $2 AND member.role = 'professional'
           ))
           OR EXISTS (
             SELECT 1 FROM planning_organizations organization
             WHERE organization.id = booking.organization_id
               AND organization.coordinator_user_id = $2
           )
           OR ($3 IN ('senior', 'aidant') AND recipient.senior_id = $4)
         )
       FOR UPDATE OF booking`,
      [req.params.bookingId, req.authUser.id, req.authUser.role, req.authUser.seniorId]
    );
    const booking = rows[0];
    if (!booking) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Rendez-vous introuvable ou accès non autorisé.' });
    }
    if (expectedStatus === 'requested' && booking.status !== 'requested') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Cette invitation a déjà été traitée. Actualisez les notifications.' });
    }
    const isFamily = ['senior', 'aidant'].includes(req.authUser.role);
    const isAssignedPartner = req.authUser.role === 'pro' && booking.user_id === req.authUser.id;
    const allowed = isFamily
      ? status === 'cancelled' && ['requested', 'confirmed'].includes(booking.status)
      : (status === 'confirmed' && booking.status === 'requested' && isAssignedPartner) ||
        (status === 'completed' && booking.status === 'confirmed' &&
          (isAssignedPartner || req.authUser.isCoordinator)) ||
        (status === 'cancelled' && ['requested', 'confirmed'].includes(booking.status) &&
          (isAssignedPartner || req.authUser.isCoordinator));
    if (!allowed) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Ce changement n’est pas possible pour le statut actuel du rendez-vous.' });
    }
    if (status === 'confirmed') {
      await lockScheduleParticipants(client, booking.user_id, booking.senior_id);
      await assertScheduleAvailable(client, {
        professionalId: booking.user_id, seniorId: booking.senior_id,
        start: booking.requested_at, durationMinutes: 30,
        excludeKind: 'service', excludeId: booking.id
      });
    }
    await client.query(
      `UPDATE planning_service_bookings
       SET status = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [booking.id, status]
    );
    const notificationTargets = new Set([
      booking.senior_user_id,
      booking.created_by,
      booking.coordinator_user_id,
      booking.user_id
    ]);
    notificationTargets.delete(null);
    notificationTargets.delete(req.authUser.id);
    const isRefused = status === 'cancelled' && booking.status === 'requested' && isAssignedPartner;
    if (status === 'confirmed' || isRefused) {
      for (const userId of notificationTargets) {
        await insertAppNotification(
          client,
          userId,
          isRefused ? 'service_booking_declined' : 'service_booking_confirmed',
          isRefused ? 'Demande de rendez-vous refusée' : 'Rendez-vous accepté',
          isRefused
            ? `La demande de rendez-vous « ${booking.display_name} » pour ${booking.recipient_name} a été refusée.`
            : `Le rendez-vous « ${booking.display_name} » pour ${booking.recipient_name} est accepté et ajouté à l’agenda.`,
          'service_booking',
          booking.id
        );
      }
    } else if (status === 'cancelled') {
      for (const userId of notificationTargets) {
        await insertAppNotification(
          client,
          userId,
          'service_booking_cancelled',
          'Rendez-vous annulé',
          isFamily
            ? `Le rendez-vous « ${booking.display_name} » pour ${booking.recipient_name} a été annulé par la personne ou son aidant.`
            : `Le rendez-vous « ${booking.display_name} » pour ${booking.recipient_name} a été annulé.`,
          'service_booking',
          booking.id
        );
      }
    }
    await client.query('COMMIT');
    res.json({ bookingId: booking.id, status });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de modifier le rendez-vous.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/planning/services/bookings/:bookingId/review', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Seule la personne accompagnée ou son aidant peut noter une prestation.' });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.bookingId)) {
    return res.status(400).json({ error: 'Identifiant de rendez-vous invalide.' });
  }
  const { rating } = req.body || {};
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ error: 'Choisissez une note entre 1 et 5.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT booking.id, booking.organization_id, booking.recipient_id
       FROM planning_service_bookings booking
       JOIN planning_recipients recipient
         ON recipient.id = booking.recipient_id
        AND recipient.organization_id = booking.organization_id
       WHERE booking.id = $1
         AND booking.status = 'completed'
         AND recipient.senior_id = $2
         AND recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
       FOR UPDATE OF booking, recipient`,
      [req.params.bookingId, req.authUser.seniorId]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Prestation terminée introuvable ou évaluation non autorisée.' });
    }
    const review = await client.query(
      `INSERT INTO planning_service_reviews
         (booking_id, organization_id, recipient_id, rated_by, rating)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (booking_id) DO NOTHING
       RETURNING rating`,
      [rows[0].id, rows[0].organization_id, rows[0].recipient_id, req.authUser.id, rating]
    );
    if (!review.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Une note a déjà été enregistrée pour cette prestation.' });
    }
    await client.query(
      `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
       VALUES ($1, $2, $3, 'service_review')`,
      [rows[0].organization_id, rows[0].recipient_id, req.authUser.id]
    );
    await client.query('COMMIT');
    res.status(201).json({ rating: review.rows[0].rating, verified: true });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer votre avis.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/planning/members', requireAuth, requireCoordinator, async (req, res) => {
  let email;
  try {
    email = requiredText(req.body?.email, 254, 'e-mail').toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AuthError(400, 'Saisissez une adresse e-mail valide.');
    }
    const { rows } = await pool.query(
      `SELECT id, name, email, role, is_active, verification_status
       FROM app_users WHERE email = $1`,
      [email]
    );
    const professional = rows[0];
    if (!professional || professional.role !== 'pro') {
      return res.status(404).json({ error: 'Aucun compte professionnel actif ne correspond à cette adresse.' });
    }
    if (!professional.is_active || professional.verification_status !== 'approved') {
      return res.status(409).json({ error: 'Cet intervenant doit d’abord faire valider son dossier.' });
    }
    if (professional.id === req.authUser.id) {
      return res.status(400).json({ error: 'Le compte coordinateur ne peut pas être ajouté comme intervenant.' });
    }

    await pool.query(
      `INSERT INTO planning_org_members (organization_id, user_id, role)
       VALUES ($1, $2, 'professional')
       ON CONFLICT (organization_id, user_id) DO NOTHING`,
      [req.planningOrganizationId, professional.id]
    );
    res.status(201).json({
      member: { id: professional.id, name: professional.name, email: professional.email }
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’ajouter cet intervenant.');
  }
});

app.post('/api/planning/recipients', requireAuth, requireCoordinator, async (req, res) => {
  try {
    const email = requiredText(req.body?.seniorEmail, 254, 'e-mail de la personne').toLowerCase();
    const name = requiredText(req.body?.name, 120, 'nom de la personne');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AuthError(400, 'Saisissez une adresse e-mail valide pour la personne ou son aidant.');
    }
    const { rows } = await pool.query(
      `SELECT user_account.senior_id
       FROM app_users user_account
       WHERE user_account.email = $1 AND user_account.role IN ('senior', 'aidant')`,
      [email]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'Aucun compte senior ou aidant ne correspond à cette adresse.' });
    }

    const { rows: recipients } = await pool.query(
      `INSERT INTO planning_recipients
         (id, organization_id, senior_id, name, created_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (organization_id, senior_id) DO NOTHING
       RETURNING id, name`,
      [randomUUID(), req.planningOrganizationId, rows[0].senior_id, name, req.authUser.id]
    );
    if (!recipients[0]) {
      return res.status(409).json({ error: 'Cette personne figure déjà dans l’équipe.' });
    }
    res.status(201).json({
      recipient: recipients[0],
      consentRequired: true
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de créer la demande de partage.');
  }
});

app.put('/api/planning/recipients/:recipientId/contact', requireAuth, requireCoordinator, async (req, res) => {
  try {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.recipientId)) {
      throw new AuthError(400, 'Identifiant de personne invalide.');
    }
    const phone = requiredText(req.body?.phone, 40, 'téléphone');
    const address = requiredText(req.body?.address, 500, 'adresse');
    const emergencyContactName = requiredText(req.body?.emergencyContactName, 120, 'contact d’urgence');
    const emergencyContactPhone = requiredText(req.body?.emergencyContactPhone, 40, 'téléphone du contact d’urgence');
    const accessInstructions = optionalText(req.body?.accessInstructions ?? '', 500, 'consignes d’accès');
    const hasLatitude = req.body?.latitude !== undefined && req.body.latitude !== null;
    const hasLongitude = req.body?.longitude !== undefined && req.body.longitude !== null;
    if (hasLatitude !== hasLongitude) {
      throw new AuthError(400, 'La position GPS doit comporter latitude et longitude.');
    }
    const latitude = hasLatitude ? req.body.latitude : null;
    const longitude = hasLongitude ? req.body.longitude : null;
    if (hasLatitude &&
        (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
         typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180)) {
      throw new AuthError(400, 'La position GPS du domicile est invalide.');
    }
    if (hasLatitude && req.body?.locationConsent !== true) {
      throw new AuthError(400, 'Confirmez l’accord de la personne avant d’enregistrer sa position GPS.');
    }
    for (const [label, value] of [['téléphone', phone], ['téléphone du contact d’urgence', emergencyContactPhone]]) {
      if (!/^[+0-9().\s-]{6,40}$/.test(value)) {
        throw new AuthError(400, `Vérifiez le champ « ${label} ».`);
      }
    }

    const { rows } = await pool.query(
      `UPDATE planning_recipients
       SET phone = $3, address = $4,
           latitude = COALESCE($8, latitude), longitude = COALESCE($9, longitude),
           position_consented_by = CASE WHEN $10 AND $8 IS NOT NULL THEN $11::uuid ELSE position_consented_by END,
           position_consent_at = CASE WHEN $10 AND $8 IS NOT NULL THEN CURRENT_TIMESTAMP ELSE position_consent_at END,
           emergency_contact_name = $5, emergency_contact_phone = $6,
           access_instructions = $7, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND organization_id = $2
         AND consent_at IS NOT NULL AND consent_revoked_at IS NULL
       RETURNING id`,
      [
        req.params.recipientId,
        req.planningOrganizationId,
        phone,
        address,
        emergencyContactName,
        emergencyContactPhone,
        accessInstructions,
        latitude,
        longitude,
        hasLatitude && req.body.locationConsent === true,
        req.authUser.id
      ]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'Personne introuvable ou partage non autorisé.' });
    }
    await pool.query(
      `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
       VALUES ($1, $2, $3, 'contact_updated')`,
      [req.planningOrganizationId, req.params.recipientId, req.authUser.id]
    );
    res.json({ updated: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer les coordonnées.');
  }
});

app.post('/api/planning/visits', requireAuth, requireCoordinator, async (req, res) => {
  let client;
  try {
    const { recipientId, assignedUserId, scheduledAt, durationMinutes, visitType } = req.body || {};
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (typeof recipientId !== 'string' || !uuidPattern.test(recipientId) ||
        typeof assignedUserId !== 'string' || !uuidPattern.test(assignedUserId)) {
      throw new AuthError(400, 'Sélectionnez une personne et un intervenant valides.');
    }
    const startsAt = parseFutureParisAppointment(scheduledAt);
    if (!Number.isInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > 480) {
      throw new AuthError(400, 'La durée doit être comprise entre 15 minutes et 8 heures.');
    }
    const type = requiredText(visitType, 120, 'type de visite');

    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `WITH inserted AS (
         INSERT INTO planning_visits
           (id, organization_id, recipient_id, assigned_user_id, scheduled_at,
            duration_minutes, visit_type, created_by, acceptance_status)
         SELECT $1, recipient.organization_id, recipient.id, member.user_id, $5,
                $6, $7, $8, 'pending'
         FROM planning_recipients recipient
         JOIN planning_org_members member
           ON member.organization_id = recipient.organization_id
          AND member.user_id = $4 AND member.role = 'professional'
         JOIN app_users professional
           ON professional.id = member.user_id
          AND professional.is_active = TRUE
          AND professional.verification_status = 'approved'
         WHERE recipient.id = $2 AND recipient.organization_id = $3
           AND recipient.consent_at IS NOT NULL
           AND recipient.consent_revoked_at IS NULL
         RETURNING id, recipient_id, assigned_user_id
       )
       SELECT inserted.id, inserted.assigned_user_id, recipient.name AS recipient_name
       FROM inserted
       JOIN planning_recipients recipient ON recipient.id = inserted.recipient_id`,
      [
        randomUUID(),
        recipientId,
        req.planningOrganizationId,
        assignedUserId,
        startsAt.toISOString(),
        durationMinutes,
        type,
        req.authUser.id
      ]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Vérifiez que la personne a autorisé le partage et que l’intervenant appartient à l’équipe.' });
    }
    await insertAppNotification(
      client,
      rows[0].assigned_user_id,
      'care_visit_invite',
      'Demande de rendez-vous à accepter',
      `Une visite « ${type} » pour ${rows[0].recipient_name} est proposée le ${startsAt.toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })} (heure de Paris). Acceptez-la pour l’ajouter aux agendas.`,
      'care_visit',
      rows[0].id
    );
    await client.query('COMMIT');
    res.status(201).json({ visitId: rows[0].id, acceptanceStatus: 'pending' });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de planifier cette visite.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/planning/visits/:visitId/response', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Seul l’intervenant concerné peut répondre à cette demande.' });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.visitId)) {
    return res.status(400).json({ error: 'Identifiant de rendez-vous invalide.' });
  }
  const { acceptanceStatus, notificationId } = req.body || {};
  if (!['accepted', 'declined'].includes(acceptanceStatus)) {
    return res.status(400).json({ error: 'Acceptez ou refusez la demande de rendez-vous.' });
  }
  if (notificationId !== undefined &&
      (typeof notificationId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(notificationId))) {
    return res.status(400).json({ error: 'Identifiant de notification invalide.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT visit.id, visit.organization_id, visit.recipient_id, visit.created_by,
              visit.scheduled_at, visit.duration_minutes, visit.visit_type, recipient.senior_id,
              senior_account.id AS senior_user_id, recipient.name AS recipient_name,
              organization.coordinator_user_id
       FROM planning_visits visit
       JOIN planning_recipients recipient
         ON recipient.id = visit.recipient_id
        AND recipient.organization_id = visit.organization_id
       LEFT JOIN app_users senior_account ON senior_account.senior_id = recipient.senior_id
       JOIN planning_organizations organization ON organization.id = visit.organization_id
       JOIN planning_org_members member
         ON member.organization_id = visit.organization_id
        AND member.user_id = visit.assigned_user_id
        AND member.role = 'professional'
        JOIN app_users professional
         ON professional.id = member.user_id
        AND professional.is_active = TRUE
        AND professional.verification_status = 'approved'
       WHERE visit.id = $1
         AND visit.assigned_user_id = $2
         AND visit.acceptance_status = 'pending'
         AND recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
       FOR UPDATE OF visit, recipient`,
      [req.params.visitId, req.authUser.id]
    );
    const visit = rows[0];
    if (!visit) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Demande introuvable, déjà traitée ou non affectée à votre compte.' });
    }
    if (notificationId !== undefined) {
      const { rows: invitations } = await client.query(
        `SELECT id FROM app_notifications
         WHERE id = $1 AND user_id = $2 AND notification_type = 'care_visit_invite'
           AND entity_type = 'care_visit' AND entity_id = $3`,
        [notificationId, req.authUser.id, visit.id]
      );
      if (!invitations[0]) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Cette invitation n’est plus à jour. Actualisez les notifications.' });
      }
    }

    if (acceptanceStatus === 'accepted') {
      await lockScheduleParticipants(client, req.authUser.id, visit.senior_id);
      await assertScheduleAvailable(client, {
        professionalId: req.authUser.id, seniorId: visit.senior_id,
        start: visit.scheduled_at, durationMinutes: visit.duration_minutes,
        excludeKind: 'visit', excludeId: visit.id
      });
    }
    await client.query(
      `UPDATE planning_visits
       SET acceptance_status = $2
       WHERE id = $1`,
      [visit.id, acceptanceStatus]
    );
    const notificationTargets = new Set([
      visit.senior_user_id,
      visit.created_by,
      visit.coordinator_user_id
    ]);
    notificationTargets.delete(null);
    notificationTargets.delete(req.authUser.id);
    for (const userId of notificationTargets) {
      await insertAppNotification(
        client,
        userId,
        acceptanceStatus === 'accepted' ? 'care_visit_accepted' : 'care_visit_declined',
        acceptanceStatus === 'accepted' ? 'Rendez-vous accepté' : 'Rendez-vous refusé',
        acceptanceStatus === 'accepted'
          ? `La visite « ${visit.visit_type} » pour ${visit.recipient_name} est acceptée et ajoutée aux agendas.`
          : `La demande de visite « ${visit.visit_type} » pour ${visit.recipient_name} a été refusée.`,
        'care_visit',
        visit.id
      );
    }
    await client.query('COMMIT');
    res.json({ visitId: visit.id, acceptanceStatus });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer votre réponse au rendez-vous.');
  } finally {
    if (client) client.release();
  }
});

const AGENDA_ROLES = ['senior', 'aidant', 'pro'];

async function listAgendaPartners(user) {
  if (user.role === 'senior') {
    const { rows } = await pool.query(
      `SELECT aidant.id, aidant.name, 'aidant' AS role
       FROM app_users me
       JOIN app_aidant_senior_links link ON link.senior_profile_id = me.senior_id
       JOIN app_users aidant ON aidant.id = link.aidant_user_id
       WHERE me.id = $1 AND link.suspended_at IS NULL AND aidant.is_active = TRUE
         AND (aidant.is_legal_guardian = FALSE OR aidant.guardian_verification_status = 'approved')`,
      [user.id]
    );
    return rows;
  }
  if (user.role === 'aidant') {
    const { rows } = await pool.query(
      `SELECT senior.id, senior.name, 'senior' AS role
       FROM app_aidant_senior_links link
       JOIN app_users senior ON senior.senior_id = link.senior_profile_id
         AND senior.role = 'senior' AND senior.is_active = TRUE
       WHERE link.aidant_user_id = $1 AND link.suspended_at IS NULL`,
      [user.id]
    );
    return rows;
  }
  return [];
}

async function loadPersonalAgenda(
  user, start, end, otherEvents, next = false, viewerTimeZone = 'Europe/Paris', sharedOwnerIds = null
) {
  const bounds = `$2::date::timestamp AT TIME ZONE $4::text`;
  const endBounds = `$3::date::timestamp AT TIME ZONE $4::text`;
  const { rows: own } = await pool.query(
    personalOccurrencesQuery(`SELECT id, title, description, starts_at, duration_minutes, recurrence, recurrence_timezone, recurrence_start_date, recurrence_local_time, birth_date FROM app_personal_events
     WHERE owner_user_id = $1 AND starts_at < ${endBounds}
       AND (recurrence <> 'none' OR starts_at >= ${bounds})`, '$4::text'),
    [user.id, start, end, viewerTimeZone]
  );
  const partners = next ? [] : await listAgendaPartners(user);
  const partnerIds = partners.map(partner => partner.id)
    .filter(id => !sharedOwnerIds || sharedOwnerIds.includes(id));
  const { rows: shared } = partnerIds.length ? await pool.query(
    personalOccurrencesQuery(`SELECT event.id, event.title, event.starts_at, event.duration_minutes, event.recurrence, event.recurrence_timezone, event.recurrence_start_date, event.recurrence_local_time, event.birth_date, owner.name AS owner_name
     FROM app_agenda_share_requests share
     JOIN app_personal_events event ON event.owner_user_id = share.owner_user_id
     JOIN app_users owner ON owner.id = share.owner_user_id
     WHERE share.requester_user_id = $1 AND share.status = 'accepted'
       AND share.owner_user_id = ANY($4::uuid[])
       AND NOT event.is_private
       AND event.starts_at < $3::date::timestamp AT TIME ZONE $5::text
       AND (event.recurrence <> 'none' OR event.starts_at >= $2::date::timestamp AT TIME ZONE $5::text)`, '$5::text'),
    [user.id, start, end, partnerIds, viewerTimeZone]
  ) : { rows: [] };
  for (const event of [...own, ...shared]) {
    if (!event.occurrence_at) throw new Error('Une occurrence reste impossible après le changement d’heure.');
    event.starts_at = event.occurrence_at;
  }
  const span = event => {
    const from = new Date(event.scheduledAt || event.starts_at).getTime();
    return [from, from + (event.durationMinutes || event.duration_minutes) * 60000];
  };
  const mine = [...otherEvents, ...own];
  const overlaps = (event, list) => {
    if (event.birth_date) return false;
    const [from, to] = span(event);
    return list.some(item => {
      if (item.birth_date) return false;
      const [otherFrom, otherTo] = span(item);
      return from < otherTo && otherFrom < to;
    });
  };
  return [
    ...own.map(row => ({
      id: row.id, kind: 'personal', scheduledAt: row.starts_at, durationMinutes: row.duration_minutes,
      title: row.title, description: row.description, person: null, status: 'confirmed', recurrence: row.recurrence,
      conflict: !next && overlaps(row, [...otherEvents, ...own.filter(item => item.id !== row.id)].concat(shared))
    })),
    ...shared.map(row => ({
      id: row.id, kind: 'shared', scheduledAt: row.starts_at, durationMinutes: row.duration_minutes,
      title: row.title, person: row.owner_name, status: 'confirmed', recurrence: row.recurrence, conflict: overlaps(row, mine)
    }))
  ];
}

app.get('/api/planning/calendar', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  const next = req.query.next === '1';
  const viewerTimeZone = req.authUser.agendaTimeZone || 'Europe/Paris';
  if (next && req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Accès au prochain rendez-vous non autorisé.' });
  }
  const start = next ? '0001-01-01' : req.query.start;
  const end = next ? '9999-12-31' : req.query.end;
  const validDate = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  if (!validDate(start) || !validDate(end) ||
      Date.parse(`${end}T00:00:00Z`) <= Date.parse(`${start}T00:00:00Z`) ||
      (!next && Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`) > 42 * 86400000)) {
    return res.status(400).json({ error: 'Choisissez une période valide de 42 jours maximum.' });
  }
  try {
    const { rows } = await pool.query(
      `WITH bounds AS (
         SELECT $1::date::timestamp AT TIME ZONE $8::text AS start_at,
                $2::date::timestamp AT TIME ZONE $8::text AS end_at,
                ($3 <> 'aidant' OR EXISTS (
                  SELECT 1 FROM app_aidant_senior_links access_link
                  JOIN app_users access_user ON access_user.id = access_link.aidant_user_id
                  JOIN app_users senior ON senior.senior_id = access_link.senior_profile_id
                    AND senior.role = 'senior' AND senior.is_active = TRUE
                  WHERE access_link.aidant_user_id = $4 AND access_link.senior_profile_id = $5
                    AND access_link.suspended_at IS NULL AND access_user.is_active = TRUE
                    AND (access_user.is_legal_guardian = FALSE OR access_user.guardian_verification_status = 'approved')
                )) AS authorized
       )
       SELECT visit.id, 'visit' AS kind, visit.scheduled_at, visit.duration_minutes,
              visit.visit_type AS title, visit.status,
              CASE WHEN $3 = 'pro' THEN recipient.name ELSE NULL END AS person,
              NULL::text AS home_address
       FROM planning_visits visit
       JOIN planning_recipients recipient ON recipient.id = visit.recipient_id
         AND recipient.organization_id = visit.organization_id
       JOIN planning_org_members member ON member.organization_id = visit.organization_id
         AND member.user_id = visit.assigned_user_id AND member.role = 'professional'
       JOIN app_users professional ON professional.id = visit.assigned_user_id
         AND professional.is_active = TRUE AND professional.verification_status = 'approved'
       CROSS JOIN bounds
       WHERE bounds.authorized AND recipient.consent_at IS NOT NULL AND recipient.consent_revoked_at IS NULL
         AND visit.acceptance_status = 'accepted'
         AND (NOT $7::boolean OR (visit.scheduled_at >= CURRENT_TIMESTAMP AND visit.status = 'scheduled'))
         AND visit.scheduled_at >= bounds.start_at AND visit.scheduled_at < bounds.end_at
         AND (($3 IN ('senior', 'aidant') AND recipient.senior_id = $5)
           OR ($3 = 'pro' AND (visit.assigned_user_id = $4 OR ($6 AND EXISTS (
             SELECT 1 FROM planning_organizations org
             WHERE org.id = visit.organization_id AND org.coordinator_user_id = $4
           )))))
       UNION ALL
       SELECT booking.id, 'service', booking.requested_at, 30,
              partner.display_name, booking.status,
              CASE WHEN $3 = 'pro' THEN recipient.name ELSE NULL END,
              NULL::text
       FROM planning_service_bookings booking
       JOIN planning_service_partners partner ON partner.id = booking.partner_id
         AND partner.organization_id = booking.organization_id
       JOIN planning_recipients recipient ON recipient.id = booking.recipient_id
         AND recipient.organization_id = booking.organization_id
       CROSS JOIN bounds
       WHERE bounds.authorized AND recipient.consent_at IS NOT NULL AND recipient.consent_revoked_at IS NULL
         AND booking.status IN ('confirmed', 'completed')
         AND (NOT $7::boolean OR (booking.requested_at >= CURRENT_TIMESTAMP AND booking.status = 'confirmed'))
         AND booking.requested_at >= bounds.start_at AND booking.requested_at < bounds.end_at
         AND (($3 IN ('senior', 'aidant') AND recipient.senior_id = $5)
           OR ($3 = 'pro' AND ((partner.user_id = $4 AND EXISTS (
             SELECT 1 FROM planning_org_members member
             WHERE member.organization_id = booking.organization_id
               AND member.user_id = $4 AND member.role = 'professional'
           )) OR ($6 AND EXISTS (
             SELECT 1 FROM planning_organizations org
             WHERE org.id = booking.organization_id AND org.coordinator_user_id = $4
           )))))
       UNION ALL
       SELECT CASE WHEN $3 <> 'pro' AND booking.senior_profile_id IS NULL THEN NULL ELSE booking.id END,
              'directory', booking.scheduled_at, booking.duration_minutes,
              CASE WHEN $3 = 'pro' AND senior_account.id IS NOT NULL THEN senior_profile.name
                   WHEN $3 = 'pro' THEN requester.name
                   WHEN booking.senior_profile_id IS NULL THEN 'Créneau réservé : personne non identifiée'
                   ELSE professional.name END,
              CASE WHEN $3 <> 'pro' AND booking.senior_profile_id IS NULL THEN 'occupied' ELSE booking.status END,
              CASE WHEN $3 = 'pro' AND senior_account.id IS NOT NULL THEN senior_profile.home_city ELSE NULL END,
              CASE WHEN $3 = 'pro' AND booking.status = 'confirmed'
                         AND senior_account.id IS NOT NULL
                         AND senior_profile.home_address_share_consent
                   THEN senior_profile.home_address ELSE NULL END
       FROM app_directory_bookings booking
       JOIN app_users requester ON requester.id = booking.requester_user_id
       JOIN app_users professional ON professional.id = booking.professional_user_id
       LEFT JOIN senior_profiles senior_profile ON senior_profile.id = booking.senior_profile_id
       LEFT JOIN app_users senior_account ON senior_account.senior_id = booking.senior_profile_id
         AND senior_account.role = 'senior' AND senior_account.is_active = TRUE
       CROSS JOIN bounds
       WHERE bounds.authorized AND booking.status IN ('pending', 'confirmed')
         AND (NOT $7::boolean OR (booking.scheduled_at >= CURRENT_TIMESTAMP AND booking.status = 'confirmed'
                                  AND booking.senior_profile_id = $5))
         AND (booking.status <> 'pending' OR booking.hold_expires_at > CURRENT_TIMESTAMP)
         AND booking.scheduled_at >= bounds.start_at AND booking.scheduled_at < bounds.end_at
         AND (($3 = 'pro' AND booking.professional_user_id = $4)
           OR ($3 IN ('senior', 'aidant') AND (
             booking.senior_profile_id = $5 OR
             (booking.senior_profile_id IS NULL AND requester.role = 'aidant'
              AND EXISTS (SELECT 1 FROM app_aidant_senior_links link
                          WHERE link.aidant_user_id = booking.requester_user_id
                            AND link.senior_profile_id = $5)))))
       ORDER BY scheduled_at
       LIMIT CASE WHEN $7::boolean THEN 1 ELSE NULL END`,
      [start, end, req.authUser.role, req.authUser.id, req.authUser.seniorId, req.authUser.isCoordinator, next, viewerTimeZone]
    );
    res.set('Cache-Control', 'private, no-store');
    const planningEvents = rows.map(row => ({
      id: row.id,
      kind: row.kind,
      scheduledAt: row.scheduled_at,
      durationMinutes: row.duration_minutes,
      title: row.title,
      person: row.person,
      homeAddress: row.home_address || null,
      status: row.status
    }));
    let personalEvents;
    if (next) {
      const today = dateInTimeZone(new Date(), viewerTimeZone);
      const endDate = new Date(`${today}T12:00:00Z`);
      endDate.setUTCDate(endDate.getUTCDate() + 370);
      personalEvents = (await loadPersonalAgenda(req.authUser, today, endDate.toISOString().slice(0, 10), [], true, viewerTimeZone))
        .filter(event => new Date(event.scheduledAt) >= new Date());
      const { rows: upcoming } = await pool.query(
        `SELECT id, title, starts_at, duration_minutes, recurrence FROM app_personal_events
         WHERE owner_user_id = $1 AND starts_at >= CURRENT_TIMESTAMP ORDER BY starts_at LIMIT 1`,
        [req.authUser.id]
      );
      if (upcoming[0]) {
        const row = upcoming[0];
        personalEvents.push({
          id: row.id, kind: 'personal', scheduledAt: row.starts_at,
          durationMinutes: row.duration_minutes, title: row.title, person: null,
          status: 'confirmed', recurrence: row.recurrence
        });
      }
    } else {
      personalEvents = await loadPersonalAgenda(req.authUser, start, end, planningEvents, false, viewerTimeZone);
    }
    const events = [...planningEvents, ...personalEvents]
      .sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt));
    res.json({ events: next ? events.slice(0, 1) : events });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger l’agenda.');
  }
});

async function withSharedTasks(req, res, operation, resource = 'tâches partagées') {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès non autorisé.' });
  }
  if (!req.authUser.seniorId) {
    return res.status(409).json({ error: 'Sélectionnez une personne accompagnée.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    if (req.authUser.role === 'aidant') {
      const link = await client.query(
        `SELECT 1 FROM app_aidant_senior_links
         WHERE aidant_user_id = $1 AND senior_profile_id = $2 AND suspended_at IS NULL
         FOR SHARE`,
        [req.authUser.id, req.authUser.seniorId]
      );
      if (!link.rows.length) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Ce profil senior n’est plus associé à votre compte.' });
      }
    }
    const accounts = await client.query(
      `SELECT id FROM app_users
       WHERE is_active = TRUE AND
         ((id = $1 AND role = $3 AND (role != 'aidant' OR NOT is_legal_guardian OR guardian_verification_status = 'approved'))
          OR (senior_id = $2 AND role = 'senior'))
       FOR SHARE`,
      [req.authUser.id, req.authUser.seniorId, req.authUser.role]
    );
    if (accounts.rows.length !== (req.authUser.role === 'senior' ? 1 : 2)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Ce profil senior n’est pas disponible.' });
    }
    const result = await operation(client, req.authUser.seniorId);
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    return res.status(result.status).json(result.body);
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    return sendApiError(res, error, `Impossible de gérer : ${resource}.`);
  } finally {
    if (client) client.release();
  }
}

app.get('/api/key-contacts', requireAuth, (req, res) => withSharedTasks(req, res, async (client, seniorId) => {
  const { rows } = await client.query(
    `SELECT id, name, description, phone FROM app_key_contacts
     WHERE senior_id = $1 ORDER BY created_at, id`, [seniorId]
  );
  return { status: 200, body: { contacts: rows } };
}, 'contacts utiles'));

app.post('/api/key-contacts', requireAuth, (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
  const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  if (!name || name.length > 120 || !description || description.length > 120 ||
      rawPhone.length > 40 || !/^\+?[0-9 ()\-\.]+$/.test(rawPhone) ||
      /^\+\d{1,3}\s*\(0\)/.test(rawPhone)) {
    return res.status(400).json({ error: 'Indiquez un nom, un rôle et un numéro de téléphone valides.' });
  }
  const phone = rawPhone.replace(/[ ()\-\.]/g, '');
  if (!/^\+?[0-9]{3,20}$/.test(phone)) {
    return res.status(400).json({ error: 'Indiquez un numéro de téléphone valide.' });
  }
  return withSharedTasks(req, res, async (client, seniorId) => {
    const id = randomUUID();
    await client.query(
      'INSERT INTO app_key_contacts (id, senior_id, name, description, phone) VALUES ($1, $2, $3, $4, $5)',
      [id, seniorId, name, description, phone]
    );
    return { status: 201, body: { id } };
  }, 'contacts utiles');
});

app.delete('/api/key-contacts/:id', requireAuth, (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Contact invalide.' });
  return withSharedTasks(req, res, async (client, seniorId) => {
    const { rows } = await client.query(
      'DELETE FROM app_key_contacts WHERE id = $1 AND senior_id = $2 RETURNING id',
      [req.params.id, seniorId]
    );
    return rows.length ? { status: 200, body: { deleted: true } }
      : { status: 404, body: { error: 'Contact introuvable.' } };
  }, 'contacts utiles');
});

app.get('/api/shared-directory', requireAuth, (req, res) => withSharedTasks(req, res, async (client, seniorId) => {
  const { rows } = await client.query(
    `SELECT entry.professional_user_id AS id, professional.name, professional.directory_activity AS activity,
            professional.directory_description AS description, professional.directory_city AS city,
            professional.profile_photo_url AS "photoUrl",
            professional.service_radius_km AS "serviceRadiusKm"
     FROM app_shared_directory entry
     LEFT JOIN app_users professional ON professional.id = entry.professional_user_id
       AND professional.role = 'pro' AND professional.is_active = TRUE
       AND professional.verification_status = 'approved' AND professional.directory_listed = TRUE
       AND professional.home_latitude IS NOT NULL AND professional.home_longitude IS NOT NULL
     WHERE entry.senior_id = $1 ORDER BY entry.created_at, entry.professional_user_id`,
    [seniorId]
  );
  return { status: 200, body: { professionals: rows } };
}, 'annuaire partagé'));

app.post('/api/shared-directory/:id', requireAuth, (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Professionnel invalide.' });
  return withSharedTasks(req, res, async (client, seniorId) => {
    const professional = await client.query(
      `SELECT id FROM app_users WHERE id = $1 AND role = 'pro' AND is_active = TRUE
       AND verification_status = 'approved' AND directory_listed = TRUE
       AND home_latitude IS NOT NULL AND home_longitude IS NOT NULL FOR SHARE`, [req.params.id]
    );
    if (!professional.rows.length) return { status: 404, body: { error: 'Professionnel vérifié indisponible.' } };
    await client.query(
      `INSERT INTO app_shared_directory (senior_id, professional_user_id) VALUES ($1, $2)
       ON CONFLICT (senior_id, professional_user_id) DO NOTHING`, [seniorId, req.params.id]
    );
    return { status: 200, body: { saved: true } };
  }, 'annuaire partagé');
});

app.delete('/api/shared-directory/:id', requireAuth, (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Professionnel invalide.' });
  return withSharedTasks(req, res, async (client, seniorId) => {
    const { rows } = await client.query(
      'DELETE FROM app_shared_directory WHERE senior_id = $1 AND professional_user_id = $2 RETURNING professional_user_id',
      [seniorId, req.params.id]
    );
    if (rows.length) {
      await client.query(
        'UPDATE app_shared_tasks SET assignee_user_id = NULL, assignment_status = NULL, assignment_notice_id = NULL WHERE senior_id = $1 AND assignee_user_id = $2',
        [seniorId, req.params.id]
      );
    }
    return rows.length ? { status: 200, body: { deleted: true } }
      : { status: 404, body: { error: 'Professionnel introuvable dans cet annuaire.' } };
  }, 'annuaire partagé');
});

app.get('/api/account/discovery-reminder', requireAuth, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Réglage réservé aux seniors et aux aidants.' });
  }
  try {
    const { rows } = await pool.query('SELECT discovery_reminder_frequency FROM app_users WHERE id = $1', [req.authUser.id]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ frequency: rows[0].discovery_reminder_frequency });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger le rappel.');
  }
});

app.put('/api/account/discovery-reminder', requireAuth, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Réglage réservé aux seniors et aux aidants.' });
  }
  const frequency = req.body?.frequency;
  if (!['off', 'daily', 'weekly'].includes(frequency)) {
    return res.status(400).json({ error: 'Choisissez off, daily ou weekly.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT discovery_reminder_frequency FROM app_users WHERE id = $1 AND is_active = TRUE FOR UPDATE',
      [req.authUser.id]
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'Votre session a expiré. Reconnectez-vous.' });
    }
    if (rows[0].discovery_reminder_frequency !== frequency) {
      await client.query(
        `UPDATE app_users SET discovery_reminder_frequency = $2::varchar,
           discovery_reminder_next_date = CASE WHEN $2::varchar = 'off' THEN NULL
             ELSE (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Paris')::date +
               CASE WHEN $2::varchar = 'daily' THEN 1 ELSE 7 END END
         WHERE id = $1`,
        [req.authUser.id, frequency]
      );
      await client.query(
        `DELETE FROM app_notifications notification
         WHERE notification.user_id = $1 AND notification.notification_type = 'discovery_reminder'
           AND EXISTS (SELECT 1 FROM app_notification_deliveries delivery
             WHERE delivery.notification_id = notification.id AND delivery.status IN ('queued', 'processing'))`,
        [req.authUser.id]
      );
    }
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.json({ frequency });
  } catch (error) {
    await client?.query('ROLLBACK').catch(() => {});
    sendApiError(res, error, 'Impossible de modifier le rappel.');
  } finally {
    client?.release();
  }
});

app.get('/api/account/task-reminders', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'aidant') return res.status(403).json({ error: 'Réglage réservé aux aidants.' });
  try {
    const { rows } = await pool.query('SELECT task_reminders_enabled FROM app_users WHERE id = $1', [req.authUser.id]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ enabled: rows[0].task_reminders_enabled });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les rappels de tâches.');
  }
});

app.put('/api/account/task-reminders', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'aidant') return res.status(403).json({ error: 'Réglage réservé aux aidants.' });
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'Choisissez si les rappels sont activés.' });
  try {
    await pool.query('UPDATE app_users SET task_reminders_enabled = $1 WHERE id = $2', [req.body.enabled, req.authUser.id]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ enabled: req.body.enabled });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier les rappels de tâches.');
  }
});

app.get('/api/account/daily-digest', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT daily_digest_enabled FROM app_users WHERE id = $1', [req.authUser.id]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ enabled: rows[0].daily_digest_enabled, available: notificationDelivery.isConfigured().email });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger le résumé quotidien.');
  }
});

app.put('/api/account/daily-digest', requireAuth, async (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'Choisissez si le résumé quotidien est activé.' });
  try {
    await pool.query('UPDATE app_users SET daily_digest_enabled = $1, daily_digest_last_sent = NULL WHERE id = $2', [req.body.enabled, req.authUser.id]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ enabled: req.body.enabled });
  } catch (error) {
    sendApiError(res, error, 'Impossible de modifier le résumé quotidien.');
  }
});

app.get('/api/shared-tasks/assignees', requireAuth, (req, res) => withSharedTasks(req, res, async (client, seniorId) => {
  const { rows } = await client.query(
    `SELECT account.id, account.name, account.role FROM app_users account
     WHERE account.is_active = TRUE AND (
       (account.role = 'senior' AND account.senior_id = $1)
       OR (account.role = 'aidant'
         AND (NOT account.is_legal_guardian OR account.guardian_verification_status = 'approved')
         AND EXISTS (SELECT 1 FROM app_aidant_senior_links link
           WHERE link.aidant_user_id = account.id AND link.senior_profile_id = $1
             AND link.suspended_at IS NULL))
       OR (account.role = 'pro' AND account.verification_status = 'approved'
         AND account.directory_listed = TRUE
         AND account.home_latitude IS NOT NULL AND account.home_longitude IS NOT NULL
         AND EXISTS (SELECT 1 FROM app_shared_directory entry
           WHERE entry.professional_user_id = account.id AND entry.senior_id = $1)))
     ORDER BY account.name, account.id`, [seniorId]
  );
  return { status: 200, body: { assignees: rows } };
}));

app.get('/api/shared-tasks', requireAuth, (req, res) => withSharedTasks(req, res, async (client, seniorId) => {
  const { rows } = await client.query(
    `SELECT task.id, task.title, task.completed, to_char(task.due_date, 'YYYY-MM-DD') AS "dueDate",
            (task.assignee_user_id IS NOT NULL) AS assigned,
            (task.assignee_user_id IS NOT NULL AND task.assignee_user_id = $2) AS "assignedToMe",
            (SELECT account.role = 'pro' FROM app_users account WHERE account.id = task.assignee_user_id) AS "assignedToProfessional",
            CASE WHEN task.assignee_user_id IS NOT NULL THEN COALESCE(task.assignment_status, 'unknown')
                 WHEN task.assignment_status = 'declined' THEN 'declined' ELSE 'unassigned' END AS "assignmentStatus",
            CASE WHEN task.assignee_user_id = $2 AND task.assignment_status = 'pending'
                 THEN task.assignment_notice_id ELSE NULL END AS "assignmentProposalId",
            assignee.name AS "assigneeName"
     FROM app_shared_tasks task
     LEFT JOIN app_users assignee ON assignee.id = task.assignee_user_id AND assignee.is_active = TRUE
       AND ((assignee.role = 'senior' AND assignee.senior_id = task.senior_id)
         OR (assignee.role = 'aidant'
           AND (NOT assignee.is_legal_guardian OR assignee.guardian_verification_status = 'approved')
           AND EXISTS (SELECT 1 FROM app_aidant_senior_links link
             WHERE link.aidant_user_id = assignee.id AND link.senior_profile_id = task.senior_id
               AND link.suspended_at IS NULL))
         OR (assignee.role = 'pro' AND assignee.verification_status = 'approved'
           AND assignee.directory_listed = TRUE
           AND assignee.home_latitude IS NOT NULL AND assignee.home_longitude IS NOT NULL
           AND EXISTS (SELECT 1 FROM app_shared_directory entry
             WHERE entry.professional_user_id = assignee.id AND entry.senior_id = task.senior_id)))
     WHERE task.senior_id = $1
     ORDER BY task.completed, task.due_date NULLS LAST, task.created_at, task.id`, [seniorId, req.authUser.id]
  );
  return { status: 200, body: { tasks: rows } };
}));

app.post('/api/shared-tasks', requireAuth, (req, res) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  if (!title || title.length > 120) {
    return res.status(400).json({ error: 'Indiquez une tâche de 120 caractères maximum.' });
  }
  const dueDate = req.body?.dueDate === undefined ? null : req.body.dueDate;
  if (dueDate !== null && (!isValidIsoDate(dueDate) || dueDate.startsWith('0000-'))) {
    return res.status(400).json({ error: 'Choisissez une date valide.' });
  }
  return withSharedTasks(req, res, async (client, seniorId) => {
    const id = randomUUID();
    await client.query('INSERT INTO app_shared_tasks (id, senior_id, title, due_date) VALUES ($1, $2, $3, $4)',
      [id, seniorId, title, dueDate]);
    return { status: 201, body: { id } };
  });
});

app.patch('/api/shared-tasks/:id', requireAuth, (req, res) => {
  const hasCompleted = Object.prototype.hasOwnProperty.call(req.body || {}, 'completed');
  const hasDueDate = Object.prototype.hasOwnProperty.call(req.body || {}, 'dueDate');
  if (!isValidUuid(req.params.id) || (!hasCompleted && !hasDueDate) ||
      (hasCompleted && typeof req.body.completed !== 'boolean') ||
      (hasDueDate && req.body.dueDate !== null &&
       (!isValidIsoDate(req.body.dueDate) || req.body.dueDate.startsWith('0000-')))) {
    return res.status(400).json({ error: 'Tâche ou état invalide.' });
  }
  return withSharedTasks(req, res, async (client, seniorId) => {
    const { rows } = await client.query(
      `UPDATE app_shared_tasks SET
         completed = CASE WHEN $1::boolean THEN $2::boolean ELSE completed END,
         due_date = CASE WHEN $3::boolean THEN $4::date ELSE due_date END
       WHERE id = $5 AND senior_id = $6 RETURNING id`,
      [hasCompleted, hasCompleted ? req.body.completed : null,
        hasDueDate, hasDueDate ? req.body.dueDate : null, req.params.id, seniorId]
    );
    return rows.length ? { status: 200, body: { updated: true } }
      : { status: 404, body: { error: 'Tâche introuvable.' } };
  });
});

app.delete('/api/shared-tasks/:id', requireAuth, (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Tâche invalide.' });
  return withSharedTasks(req, res, async (client, seniorId) => {
    const { rows } = await client.query('DELETE FROM app_shared_tasks WHERE id = $1 AND senior_id = $2 RETURNING id',
      [req.params.id, seniorId]);
    return rows.length ? { status: 200, body: { deleted: true } }
      : { status: 404, body: { error: 'Tâche introuvable.' } };
  });
});

app.post('/api/shared-tasks/:id/assign', requireAuth, (req, res) => {
  if (!isValidUuid(req.params.id) || !isValidUuid(req.body?.assigneeId)) {
    return res.status(400).json({ error: 'Tâche ou personne invalide.' });
  }
  return withSharedTasks(req, res, async (client, seniorId) => {
    const account = await client.query(
      `SELECT role, senior_id FROM app_users WHERE id = $1 AND is_active = TRUE
       AND (role = 'senior' OR (role = 'aidant'
         AND (NOT is_legal_guardian OR guardian_verification_status = 'approved'))
         OR (role = 'pro' AND verification_status = 'approved' AND directory_listed = TRUE
           AND home_latitude IS NOT NULL AND home_longitude IS NOT NULL))
       FOR SHARE`, [req.body.assigneeId]
    );
    const target = account.rows[0];
    if (!target || (target.role === 'senior' && target.senior_id !== seniorId)) {
      return { status: 403, body: { error: 'Cette personne ne peut pas accéder à ce profil.' } };
    }
    if (target.role === 'aidant') {
      const link = await client.query(
        `SELECT 1 FROM app_aidant_senior_links
         WHERE aidant_user_id = $1 AND senior_profile_id = $2 AND suspended_at IS NULL FOR SHARE`,
        [req.body.assigneeId, seniorId]
      );
      if (!link.rows.length) {
        return { status: 403, body: { error: 'Cette personne ne peut pas accéder à ce profil.' } };
      }
    }
    if (target.role === 'pro') {
      const entry = await client.query(
        `SELECT 1 FROM app_shared_directory WHERE senior_id = $1 AND professional_user_id = $2 FOR SHARE`,
        [seniorId, req.body.assigneeId]
      );
      if (!entry.rows.length) {
        return { status: 403, body: { error: 'Ajoutez d’abord cet intervenant à l’annuaire partagé.' } };
      }
    }
    const { rows } = await client.query(
      `UPDATE app_shared_tasks SET assignee_user_id = $1,
         assignment_status = CASE WHEN $4::boolean THEN 'pending' ELSE NULL END,
         assignment_notice_id = NULL
       WHERE id = $2 AND senior_id = $3 AND assignee_user_id IS NULL AND completed = FALSE
       RETURNING id`, [req.body.assigneeId, req.params.id, seniorId, target.role === 'aidant']
    );
    if (rows.length && (target.role === 'pro' || target.role === 'aidant')) {
      const noticeId = await insertAppNotification(client, req.body.assigneeId, 'task_assignment',
        target.role === 'aidant' ? 'Proposition de tâche' : 'Nouvelle tâche confiée',
        target.role === 'aidant' ? 'Une tâche vous est proposée. Vous pouvez l’accepter ou la refuser.'
          : 'Une tâche vous a été confiée. Consultez votre espace intervenant.',
        'shared_task', rows[0].id);
      if (target.role === 'aidant') {
        await client.query('UPDATE app_shared_tasks SET assignment_notice_id = $1 WHERE id = $2', [noticeId, rows[0].id]);
      }
    }
    return rows.length ? { status: 200, body: { assigned: true, assignmentStatus: target.role === 'aidant' ? 'pending' : 'unknown' } }
      : { status: 409, body: { error: 'Cette tâche est introuvable, terminée ou déjà attribuée. Actualisez la liste.' } };
  });
});

app.post('/api/shared-tasks/:id/respond', requireAuth, (req, res) => {
  const { proposalId, decision } = req.body || {};
  if (!isValidUuid(req.params.id) || !isValidUuid(proposalId) || !['accept', 'decline'].includes(decision)) {
    return res.status(400).json({ error: 'Proposition ou réponse invalide.' });
  }
  if (req.authUser.role !== 'aidant') return res.status(403).json({ error: 'Réponse réservée à l’aidant concerné.' });
  return withSharedTasks(req, res, async (client, seniorId) => {
    const { rows } = await client.query(
      `UPDATE app_shared_tasks SET
         assignment_status = $1::varchar,
         assignee_user_id = CASE WHEN $1::varchar = 'declined' THEN NULL ELSE assignee_user_id END,
         assignment_notice_id = NULL
       WHERE id = $2 AND senior_id = $3 AND assignee_user_id = $4
         AND assignment_status = 'pending' AND assignment_notice_id = $5 AND NOT completed
       RETURNING id`,
      [decision === 'accept' ? 'accepted' : 'declined', req.params.id, seniorId, req.authUser.id, proposalId]
    );
    return rows.length ? { status: 200, body: { assignmentStatus: decision === 'accept' ? 'accepted' : 'declined' } }
      : { status: 409, body: { error: 'Cette proposition n’est plus disponible. Actualisez la liste.' } };
  });
});

app.post('/api/shared-tasks/:id/claim', requireAuth, (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Tâche invalide.' });
  return withSharedTasks(req, res, async (client, seniorId) => {
    const { rows } = await client.query(
      `UPDATE app_shared_tasks SET assignee_user_id = $1, assignment_status = 'accepted', assignment_notice_id = NULL
       WHERE id = $2 AND senior_id = $3 AND assignee_user_id IS NULL AND completed = FALSE
       RETURNING id`, [req.authUser.id, req.params.id, seniorId]
    );
    return rows.length ? { status: 200, body: { claimed: true } }
      : { status: 409, body: { error: 'Cette tâche est introuvable, terminée ou déjà prise en charge. Actualisez la liste.' } };
  });
});

app.delete('/api/shared-tasks/:id/claim', requireAuth, (req, res) => {
  if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Tâche invalide.' });
  return withSharedTasks(req, res, async (client, seniorId) => {
    const { rows } = await client.query(
      `UPDATE app_shared_tasks SET assignee_user_id = NULL, assignment_status = NULL, assignment_notice_id = NULL
       WHERE id = $1 AND senior_id = $2 AND assignee_user_id IS NOT NULL
         AND (assignee_user_id = $3 OR $4::boolean OR EXISTS (
           SELECT 1 FROM app_users assignee WHERE assignee.id = assignee_user_id AND assignee.role = 'pro'
         ))
       RETURNING id`, [req.params.id, seniorId, req.authUser.id, req.authUser.role === 'senior']
    );
    return rows.length ? { status: 200, body: { released: true } }
      : { status: 409, body: { error: 'Impossible de libérer cette tâche. Actualisez la liste.' } };
  });
});

app.get('/api/shopping-list', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') return res.status(403).json({ error: 'Cette liste est privée et réservée au senior.' });
  try {
    const { rows } = await pool.query('SELECT content, revision, updated_at FROM app_shopping_lists WHERE user_id = $1', [req.authUser.id]);
    res.set('Cache-Control', 'private, no-store');
    res.json({
      content: rows[0]?.content || '',
      revision: Number(rows[0]?.revision || 0),
      updatedAt: rows[0]?.updated_at || null
    });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger votre liste de courses.');
  }
});

app.put('/api/shopping-list', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') return res.status(403).json({ error: 'Cette liste est privée et réservée au senior.' });
  if (typeof req.body?.content !== 'string' || req.body.content.length > 1800) {
    return res.status(400).json({ error: 'La liste ne doit pas dépasser 1 800 caractères.' });
  }
  const expectedRevision = req.body.expectedRevision;
  if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
    return res.status(400).json({ error: 'Version de liste invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const active = await client.query("SELECT id FROM app_users WHERE id = $1 AND role = 'senior' AND is_active = TRUE FOR UPDATE", [req.authUser.id]);
    if (!active.rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Ce compte n’est plus disponible.' });
    }
    const current = await client.query('SELECT revision FROM app_shopping_lists WHERE user_id = $1 FOR UPDATE', [req.authUser.id]);
    const currentRevision = Number(current.rows[0]?.revision || 0);
    if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'La liste a changé depuis son chargement. Actualisez-la avant de réessayer.' });
    }
    const revision = currentRevision + 1;
    await client.query(`INSERT INTO app_shopping_lists (user_id, content, revision, updated_at) VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
      ON CONFLICT (user_id) DO UPDATE SET content = EXCLUDED.content, revision = EXCLUDED.revision, updated_at = EXCLUDED.updated_at`,
    [req.authUser.id, req.body.content, revision]);
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.json({ saved: true, revision });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer votre liste de courses.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/shopping-list/shares', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') return res.status(403).json({ error: 'Seul le senior peut gérer le partage de cette liste.' });
  try {
    const { rows } = await pool.query(
      `SELECT share.recipient_user_id AS id
       FROM app_shopping_list_shares share
       JOIN app_user_contacts contact
         ON contact.user_id = share.owner_user_id AND contact.contact_user_id = share.recipient_user_id
       JOIN app_users recipient
         ON recipient.id = share.recipient_user_id AND recipient.is_active = TRUE AND recipient.role <> 'establishment'
       WHERE share.owner_user_id = $1
       ORDER BY recipient.name, recipient.id`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ recipientIds: rows.map(row => row.id) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les personnes autorisées.');
  }
});

app.put('/api/shopping-list/shares', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') return res.status(403).json({ error: 'Seul le senior peut gérer le partage de cette liste.' });
  const recipientIds = req.body?.recipientIds;
  if (!Array.isArray(recipientIds) || recipientIds.length > 100 ||
      recipientIds.some(id => typeof id !== 'string' || !isValidUuid(id)) ||
      new Set(recipientIds).size !== recipientIds.length) {
    return res.status(400).json({ error: 'Sélection de contacts invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const active = await client.query("SELECT id FROM app_users WHERE id = $1 AND role = 'senior' AND is_active = TRUE FOR UPDATE", [req.authUser.id]);
    if (!active.rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Ce compte n’est plus disponible.' });
    }
    if (recipientIds.length) {
      const eligible = await client.query(
        `SELECT contact.contact_user_id
         FROM app_user_contacts contact
         JOIN app_users recipient ON recipient.id = contact.contact_user_id
           AND recipient.is_active = TRUE AND recipient.role <> 'establishment'
         WHERE contact.user_id = $1 AND contact.contact_user_id = ANY($2::uuid[])
         FOR SHARE OF recipient`,
        [req.authUser.id, recipientIds]
      );
      if (eligible.rows.length !== recipientIds.length) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Vous ne pouvez partager cette liste qu’avec vos contacts actifs.' });
      }
    }
    await client.query('DELETE FROM app_shopping_list_shares WHERE owner_user_id = $1', [req.authUser.id]);
    if (recipientIds.length) {
      await client.query(
        `INSERT INTO app_shopping_list_shares (owner_user_id, recipient_user_id)
         SELECT $1, contact.contact_user_id
         FROM app_user_contacts contact
         WHERE contact.user_id = $1 AND contact.contact_user_id = ANY($2::uuid[])`,
        [req.authUser.id, recipientIds]
      );
    }
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.json({ saved: true, recipientIds });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de mettre à jour le partage de la liste.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/shopping-list/shared', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès réservé aux comptes personnels.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT owner.id AS "ownerUserId", owner.name AS "ownerName", owner.senior_id AS "seniorProfileId",
              COALESCE(list.content, '') AS content, COALESCE(list.revision, 0) AS revision,
              list.updated_at AS "updatedAt"
       FROM app_shopping_list_shares share
       JOIN app_users owner ON owner.id = share.owner_user_id
         AND owner.role = 'senior' AND owner.is_active = TRUE
       JOIN app_user_contacts contact ON contact.user_id = owner.id
         AND contact.contact_user_id = share.recipient_user_id
       LEFT JOIN app_shopping_lists list ON list.user_id = owner.id
       WHERE share.recipient_user_id = $1
       ORDER BY owner.name, owner.id`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ lists: rows.map(row => ({ ...row, revision: Number(row.revision) })) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les listes partagées avec vous.');
  }
});

app.put('/api/shopping-list/shared/:ownerUserId', requireAuth, async (req, res) => {
  if (!['senior', 'aidant', 'pro'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès réservé aux comptes personnels.' });
  }
  if (!isValidUuid(req.params.ownerUserId) || req.params.ownerUserId === req.authUser.id ||
      typeof req.body?.content !== 'string' || req.body.content.length > 1800 ||
      !Number.isSafeInteger(req.body?.expectedRevision) || req.body.expectedRevision < 0) {
    return res.status(400).json({ error: 'Liste ou version invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const owner = await client.query(
      "SELECT id FROM app_users WHERE id = $1 AND role = 'senior' AND is_active = TRUE FOR UPDATE",
      [req.params.ownerUserId]
    );
    if (!owner.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Cette liste partagée n’est plus disponible.' });
    }
    const permission = await client.query(
      `SELECT share.owner_user_id
       FROM app_shopping_list_shares share
       JOIN app_user_contacts contact ON contact.user_id = share.owner_user_id
         AND contact.contact_user_id = share.recipient_user_id
       WHERE share.owner_user_id = $1 AND share.recipient_user_id = $2
       FOR UPDATE OF share`,
      [req.params.ownerUserId, req.authUser.id]
    );
    if (!permission.rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Le senior ne partage plus cette liste avec vous.' });
    }
    const current = await client.query('SELECT revision FROM app_shopping_lists WHERE user_id = $1 FOR UPDATE', [req.params.ownerUserId]);
    const currentRevision = Number(current.rows[0]?.revision || 0);
    if (req.body.expectedRevision !== currentRevision) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'La liste a été modifiée. Actualisez-la avant de réessayer.' });
    }
    const revision = currentRevision + 1;
    await client.query(`INSERT INTO app_shopping_lists (user_id, content, revision, updated_at) VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
      ON CONFLICT (user_id) DO UPDATE SET content = EXCLUDED.content, revision = EXCLUDED.revision, updated_at = EXCLUDED.updated_at`,
    [req.params.ownerUserId, req.body.content, revision]);
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.json({ saved: true, revision });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer les changements à cette liste.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/intervention-tasks', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') return res.status(403).json({ error: 'Accès réservé aux intervenants.' });
  try {
    const { rows } = await pool.query(
      `SELECT task.id, task.title, task.completed, to_char(task.due_date, 'YYYY-MM-DD') AS "dueDate",
              senior.name AS "seniorName", senior.room_number AS "roomNumber", senior.floor, senior.wing
       FROM app_shared_tasks task
       JOIN app_shared_directory entry ON entry.senior_id = task.senior_id
         AND entry.professional_user_id = task.assignee_user_id
       JOIN app_users senior ON senior.senior_id = task.senior_id AND senior.role = 'senior' AND senior.is_active = TRUE
       JOIN app_users professional ON professional.id = task.assignee_user_id AND professional.role = 'pro'
         AND professional.is_active = TRUE AND professional.verification_status = 'approved'
         AND professional.directory_listed = TRUE
         AND professional.home_latitude IS NOT NULL AND professional.home_longitude IS NOT NULL
       WHERE task.assignee_user_id = $1
       ORDER BY task.completed, task.due_date NULLS LAST, task.created_at, task.id`,
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ tasks: rows });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les tâches confiées.');
  }
});

app.patch('/api/intervention-tasks/:id', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') return res.status(403).json({ error: 'Accès réservé aux intervenants.' });
  if (!isValidUuid(req.params.id) || typeof req.body?.completed !== 'boolean') {
    return res.status(400).json({ error: 'Tâche ou état invalide.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const access = await client.query(
      `SELECT task.id FROM app_shared_tasks task
       JOIN app_shared_directory entry ON entry.senior_id = task.senior_id
         AND entry.professional_user_id = task.assignee_user_id
       JOIN app_users senior ON senior.senior_id = task.senior_id AND senior.role = 'senior' AND senior.is_active = TRUE
       JOIN app_users professional ON professional.id = task.assignee_user_id AND professional.role = 'pro'
         AND professional.is_active = TRUE AND professional.verification_status = 'approved'
         AND professional.directory_listed = TRUE
         AND professional.home_latitude IS NOT NULL AND professional.home_longitude IS NOT NULL
       WHERE task.id = $1 AND task.assignee_user_id = $2
       FOR UPDATE OF task FOR SHARE OF entry, senior, professional`,
      [req.params.id, req.authUser.id]
    );
    if (!access.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Tâche introuvable ou accès retiré.' });
    }
    await client.query('UPDATE app_shared_tasks SET completed = $1 WHERE id = $2', [req.body.completed, req.params.id]);
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.json({ updated: true });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de modifier la tâche confiée.');
  } finally {
    if (client) client.release();
  }
});

const agendaTimezoneOptionsCache = new Map();
async function agendaTimezoneOptions(language) {
  const cached = agendaTimezoneOptionsCache.get(language);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;
  const entry = {
    expiresAt: Date.now() + 60 * 60 * 1000,
    promise: (async () => {
      const { rows } = await pool.query('SELECT name FROM pg_timezone_names');
      const supported = new Set(rows.map(row => row.name));
      return getAgendaCountries(language).map(country => ({
        ...country, timeZones: country.timeZones.filter(zone => supported.has(zone))
      })).filter(country => country.timeZones.length);
    })()
  };
  agendaTimezoneOptionsCache.set(language, entry);
  try {
    return await entry.promise;
  } catch (error) {
    if (agendaTimezoneOptionsCache.get(language) === entry) agendaTimezoneOptionsCache.delete(language);
    throw error;
  }
}

async function sendAgendaTimezoneOptions(req, res, isPublic = false) {
  try {
    const countries = await agendaTimezoneOptions(req.query.lang === 'en' ? 'en' : 'fr');
    res.set('Cache-Control', isPublic ? 'public, max-age=3600' : 'private, no-store');
    return res.json({ countries });
  } catch (error) {
    return sendApiError(res, error, 'Impossible de charger les fuseaux horaires.');
  }
}

app.get('/api/auth/agenda-timezone-options', (req, res) => sendAgendaTimezoneOptions(req, res, true));

app.get('/api/agenda/timezone-options', requireAuth, async (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  return sendAgendaTimezoneOptions(req, res);
});

app.get('/api/agenda/timezone', requireAuth, (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  res.set('Cache-Control', 'private, no-store');
  return res.json({
    country: req.authUser.agendaCountry,
    timeZone: req.authUser.agendaTimeZone
  });
});

app.post('/api/agenda/convert-public-event', requireAuth, (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  const { date, time, timeZone } = req.body || {};
  if (timeZone !== req.authUser.agendaTimeZone) {
    return res.status(400).json({ error: 'Vérifiez votre fuseau horaire avant d’ajouter le rendez-vous.' });
  }
  try {
    const converted = convertParisPublicEvent(date, time, timeZone || 'Europe/Paris');
    if (!timeZone && zonedDateTimeToUtc(converted.date, converted.time, 'Europe/Paris')?.getTime() !== converted.instant.getTime()) {
      return res.status(400).json({ error: 'Cette date ne peut pas être importée précisément dans votre fuseau horaire.' });
    }
    res.set('Cache-Control', 'private, no-store');
    return res.json({ date: converted.date, time: converted.time, timeZone });
  } catch (error) {
    if (error instanceof RangeError) return res.status(400).json({ error: error.message });
    return sendApiError(res, error, 'Impossible de convertir l’heure de la sortie.');
  }
});

app.put('/api/agenda/timezone', requireAuth, async (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  const { country, timeZone } = req.body || {};
  let zones;
  try {
    zones = getCountryTimeZones(country);
  } catch (error) {
    if (error instanceof RangeError) return res.status(400).json({ error: 'Choisissez un pays valide.' });
    return sendApiError(res, error, 'Impossible de vérifier les fuseaux horaires.');
  }
  if (typeof timeZone !== 'string' || !zones.includes(timeZone)) {
    return res.status(400).json({ error: 'Choisissez un fuseau horaire proposé pour ce pays.' });
  }
  try {
    const supported = await pool.query('SELECT 1 FROM pg_timezone_names WHERE name = $1', [timeZone]);
    if (!supported.rows.length) return res.status(400).json({ error: 'Ce fuseau horaire n’est pas disponible.' });
    const { rows } = await pool.query(
      `UPDATE app_users SET agenda_country = $1, agenda_timezone = $2
       WHERE id = $3 AND is_active = TRUE RETURNING agenda_country, agenda_timezone`,
      [country, timeZone, req.authUser.id]
    );
    if (!rows.length) return res.status(401).json({ error: 'Cette session n’est plus active.' });
    res.set('Cache-Control', 'private, no-store');
    res.json({ country: rows[0].agenda_country, timeZone: rows[0].agenda_timezone });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer votre fuseau horaire.');
  }
});

app.post('/api/agenda/birthdays', requireAuth, async (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const birthDate = req.body?.birthDate;
  const today = dateInTimeZone(new Date(), req.authUser.agendaTimeZone || 'Europe/Paris');
  if (!name || name.length > 100) {
    return res.status(400).json({ error: 'Indiquez un nom de 100 caractères maximum.' });
  }
  if (!isValidIsoDate(birthDate) || birthDate.slice(0, 4) === '0000' || birthDate > today) {
    return res.status(400).json({ error: 'Choisissez une date de naissance valide, pas dans le futur.' });
  }
  try {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO app_personal_events
         (id, owner_user_id, title, starts_at, duration_minutes, recurrence, birth_date, is_private)
       VALUES ($1, $2, $3, ($4::date + TIME '09:00') AT TIME ZONE 'Europe/Paris', 15, 'yearly', $4::date, FALSE)`,
      [id, req.authUser.id, `Anniversaire de ${name}`, birthDate]
    );
    res.status(201).json({ id });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer l’anniversaire.');
  }
});

app.post('/api/agenda/events', requireAuth, async (req, res) => {
  if (!AGENDA_ROLES.includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Accès à l’agenda non autorisé.' });
  }
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
  const start = req.body?.start;
  const recurrence = req.body?.recurrence === undefined ? 'none' : req.body.recurrence;
  const timeZone = req.body?.timeZone;
  const localStart = typeof start === 'string' && /^(\d{4}-\d{2}-\d{2})T([0-2]\d:[0-5]\d)$/.exec(start);
  const duration = Number(req.body?.durationMinutes);
  const reminderMinutes = req.body?.reminderMinutes === undefined ? null : req.body.reminderMinutes;
  if (!title || title.length > 120) {
    return res.status(400).json({ error: 'Indiquez un titre de 120 caractères maximum.' });
  }
  if ((req.body?.description !== undefined && typeof req.body.description !== 'string') ||
      description.length > 500) {
    return res.status(400).json({ error: 'La description doit contenir au maximum 500 caractères.' });
  }
  if (!Number.isInteger(duration) || duration < 5 || duration > 1440) {
    return res.status(400).json({ error: 'Choisissez une durée entre 5 minutes et 24 heures.' });
  }
  if (!['none', 'weekly', 'monthly', 'yearly'].includes(recurrence)) {
    return res.status(400).json({ error: 'Choisissez une répétition valide.' });
  }
  if (timeZone !== undefined &&
      ((timeZone !== null && typeof timeZone !== 'string') ||
       timeZone !== req.authUser.agendaTimeZone || !localStart)) {
    return res.status(400).json({ error: 'Vérifiez votre fuseau horaire avant d’ajouter le rendez-vous.' });
  }
  let startsAt;
  if (localStart) {
    if (isValidIsoDate(localStart[1]) && Number(localStart[2].slice(0, 2)) < 24) {
      try {
        startsAt = timeZone == null
          ? zonedDateTimeToUtc(localStart[1], localStart[2], 'Europe/Paris')
          : resolveAgendaOccurrence(localStart[1], localStart[2], timeZone, { shiftMissing: recurrence !== 'none' });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
      }
    }
  } else {
    startsAt = new Date(start);
  }
  if (typeof start !== 'string' || !startsAt || !Number.isFinite(startsAt.getTime())) {
    return res.status(400).json({ error: 'Choisissez une date et une heure valides.' });
  }
  if (reminderMinutes !== null && ![60, 120, 480, 720, 1440].includes(reminderMinutes)) {
    return res.status(400).json({ error: 'Choisissez un délai de rappel valide.' });
  }
  try {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO app_personal_events (id, owner_user_id, title, description, starts_at, duration_minutes, recurrence, reminder_minutes,
         recurrence_timezone, recurrence_start_date, recurrence_local_time, is_private)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, FALSE)`,
      [id, req.authUser.id, title, description, startsAt.toISOString(), duration, recurrence, reminderMinutes,
        timeZone ?? null, timeZone && recurrence !== 'none' ? localStart[1] : null,
        timeZone && recurrence !== 'none' ? localStart[2] : null]
    );
    res.status(201).json({ id });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’enregistrer le rendez-vous.');
  }
});

app.delete('/api/agenda/events/:id', requireAuth, async (req, res) => {
  if (!isValidUuid(req.params.id)) {
    return res.status(400).json({ error: 'Identifiant de rendez-vous invalide.' });
  }
  try {
    const { rows } = await pool.query(
      `WITH removed AS (
         DELETE FROM app_personal_events WHERE id = $1 AND owner_user_id = $2 RETURNING id
       ), deleted_notifications AS (
         DELETE FROM app_notifications notification USING removed
         WHERE notification.user_id = $2 AND notification.entity_type IN ('birthday', 'personal_event')
           AND notification.entity_id = removed.id
       )
       SELECT id FROM removed`,
      [req.params.id, req.authUser.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Rendez-vous introuvable.' });
    res.json({ deleted: true });
  } catch (error) {
    sendApiError(res, error, 'Impossible de supprimer le rendez-vous.');
  }
});

app.get('/api/agenda/shares', requireAuth, async (req, res) => {
  try {
    const partners = await listAgendaPartners(req.authUser);
    const partnerIds = partners.map(partner => partner.id);
    const { rows } = partnerIds.length ? await pool.query(
      `SELECT id, requester_user_id, owner_user_id, status FROM app_agenda_share_requests
       WHERE status IN ('pending', 'accepted')
         AND ((requester_user_id = $1 AND owner_user_id = ANY($2::uuid[]))
           OR (owner_user_id = $1 AND requester_user_id = ANY($2::uuid[])))`,
      [req.authUser.id, partnerIds]
    ) : { rows: [] };
    res.set('Cache-Control', 'private, no-store');
    res.json({ partners: partners.map(partner => {
      const outgoing = rows.find(row => row.requester_user_id === req.authUser.id && row.owner_user_id === partner.id);
      const incoming = rows.find(row => row.owner_user_id === req.authUser.id && row.requester_user_id === partner.id);
      return {
        userId: partner.id, name: partner.name, role: partner.role,
        outgoing: outgoing ? { id: outgoing.id, status: outgoing.status } : null,
        incoming: incoming ? { id: incoming.id, status: incoming.status } : null
      };
    }) });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les partages d’agenda.');
  }
});

app.post('/api/agenda/shares', requireAuth, async (req, res) => {
  const ownerId = req.body?.ownerUserId;
  if (!isValidUuid(ownerId)) {
    return res.status(400).json({ error: 'Agenda demandé invalide.' });
  }
  try {
    const partners = await listAgendaPartners(req.authUser);
    if (!partners.some(partner => partner.id === ownerId)) {
      return res.status(403).json({ error: 'Cet agenda n’est pas associé à votre compte.' });
    }
    const { rows } = await pool.query(
      `INSERT INTO app_agenda_share_requests (id, requester_user_id, owner_user_id)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id`,
      [randomUUID(), req.authUser.id, ownerId]
    );
    if (!rows[0]) return res.status(409).json({ error: 'Une demande de partage existe déjà.' });
    res.status(201).json({ id: rows[0].id });
  } catch (error) {
    sendApiError(res, error, 'Impossible d’envoyer la demande de partage.');
  }
});

app.post('/api/agenda/shares/:id', requireAuth, async (req, res) => {
  const decision = req.body?.decision;
  if (!isValidUuid(req.params.id) || !['accept', 'decline', 'revoke'].includes(decision)) {
    return res.status(400).json({ error: 'Réponse à la demande invalide.' });
  }
  try {
    const status = decision === 'accept' ? 'accepted' : decision === 'decline' ? 'declined' : 'revoked';
    // Seul le propriétaire répond ; le demandeur peut seulement annuler son propre accès.
    const { rows } = await pool.query(
      `UPDATE app_agenda_share_requests SET status = $3, resolved_at = CURRENT_TIMESTAMP
       WHERE id = $1
         AND (($4 IN ('accept', 'decline') AND owner_user_id = $2 AND status = 'pending')
           OR ($4 = 'revoke' AND (owner_user_id = $2 OR requester_user_id = $2) AND status IN ('pending', 'accepted')))
       RETURNING id`,
      [req.params.id, req.authUser.id, status, decision]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Demande introuvable ou déjà traitée.' });
    res.json({ status });
  } catch (error) {
    sendApiError(res, error, 'Impossible de répondre à la demande de partage.');
  }
});

app.get('/api/planning/today', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Le planning est réservé aux comptes professionnels.' });
  }

  let scheduleDate = null;
  if (req.query.date !== undefined) {
    const value = req.query.date;
    const parsedDate = typeof value === 'string' ? new Date(`${value}T00:00:00.000Z`) : null;
    if (typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !Number.isFinite(parsedDate?.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== value) {
      return res.status(400).json({ error: 'Choisissez une date de planning valide.' });
    }
    scheduleDate = value;
  }

  let client;
  try {
    client = await pool.connect();
    const { rows: membership } = await client.query(
      `SELECT 1 FROM planning_org_members
       WHERE user_id = $1 AND role = 'professional'
       LIMIT 1`,
      [req.authUser.id]
    );
    if (!membership[0]) {
      return res.json({ visits: [] });
    }

    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT visit.id, visit.scheduled_at, visit.duration_minutes, visit.visit_type, visit.status,
              recipient.id AS recipient_id, recipient.name, recipient.phone, recipient.address,
              recipient.latitude AS recipient_latitude, recipient.longitude AS recipient_longitude,
              recipient.emergency_contact_name, recipient.emergency_contact_phone,
              professional.home_latitude, professional.home_longitude, professional.service_radius_km,
              recipient.access_instructions,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'type', event.event_type,
                  'note', event.practical_note,
                  'createdAt', event.created_at
                ) ORDER BY event.created_at)
                FROM planning_visit_events event
                WHERE event.visit_id = visit.id
              ), '[]'::json) AS progress,
              COALESCE((
                SELECT json_agg(json_build_object('type', recent.event_type, 'createdAt', recent.created_at, 'note', recent.practical_note)
                                ORDER BY recent.created_at DESC)
                FROM (
                  SELECT event.event_type, event.created_at,
                         CASE WHEN event.share_with_team THEN event.practical_note ELSE NULL END AS practical_note
                  FROM planning_visits colleague_visit
                  JOIN planning_org_members colleague_member
                    ON colleague_member.organization_id = colleague_visit.organization_id
                   AND colleague_member.user_id = colleague_visit.assigned_user_id
                   AND colleague_member.role = 'professional'
                  JOIN app_users colleague
                    ON colleague.id = colleague_visit.assigned_user_id AND colleague.is_active = TRUE
                   AND colleague.verification_status = 'approved'
                  JOIN planning_visit_events event
                    ON event.visit_id = colleague_visit.id
                   AND event.organization_id = colleague_visit.organization_id
                   AND event.recipient_id = colleague_visit.recipient_id
                   AND event.user_id = colleague_visit.assigned_user_id
                  WHERE colleague_visit.organization_id = visit.organization_id
                    AND colleague_visit.recipient_id = visit.recipient_id
                    AND colleague_visit.assigned_user_id <> $1
                    AND colleague_visit.acceptance_status = 'accepted'
                    AND event.event_type IN ('arrived', 'started', 'completed')
                    AND event.created_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
                  ORDER BY event.created_at DESC
                  LIMIT 100
                ) recent
              ), '[]'::json) AS team_progress,
              COALESCE((
                SELECT json_agg(json_build_object('scheduledAt', recent.scheduled_at, 'status', recent.shared_status)
                                ORDER BY recent.scheduled_at)
                FROM (
                  SELECT colleague_visit.scheduled_at,
                    CASE WHEN colleague_visit.status = 'completed' THEN 'completed'
                         WHEN EXISTS (
                           SELECT 1 FROM planning_visit_events event
                           WHERE event.visit_id = colleague_visit.id
                             AND event.event_type IN ('arrived', 'started')
                         ) THEN 'in_progress'
                         ELSE 'planned' END AS shared_status
                  FROM planning_visits colleague_visit
                  JOIN planning_org_members colleague_member
                    ON colleague_member.organization_id = colleague_visit.organization_id
                   AND colleague_member.user_id = colleague_visit.assigned_user_id
                   AND colleague_member.role = 'professional'
                  JOIN app_users colleague
                    ON colleague.id = colleague_visit.assigned_user_id AND colleague.is_active = TRUE
                   AND colleague.verification_status = 'approved'
                  WHERE colleague_visit.organization_id = visit.organization_id
                    AND colleague_visit.recipient_id = visit.recipient_id
                    AND colleague_visit.assigned_user_id <> $1
                    AND colleague_visit.acceptance_status = 'accepted'
                    AND colleague_visit.scheduled_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
                    AND colleague_visit.scheduled_at < CURRENT_TIMESTAMP + INTERVAL '30 days'
                  ORDER BY colleague_visit.scheduled_at
                  LIMIT 100
                ) recent
              ), '[]'::json) AS team_visits
       FROM planning_visits visit
       JOIN planning_recipients recipient
         ON recipient.id = visit.recipient_id
        AND recipient.organization_id = visit.organization_id
       JOIN planning_org_members member
         ON member.organization_id = visit.organization_id
        AND member.user_id = visit.assigned_user_id
        AND member.role = 'professional'
       JOIN app_users professional
         ON professional.id = visit.assigned_user_id
        AND professional.is_active = TRUE
        AND professional.verification_status = 'approved'
       WHERE visit.assigned_user_id = $1
         AND visit.acceptance_status = 'accepted'
         AND recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
         AND visit.scheduled_at >= (
           COALESCE($2::date, (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Paris')::date)::timestamp
           AT TIME ZONE 'Europe/Paris'
         )
         AND visit.scheduled_at < (
           (COALESCE($2::date, (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Paris')::date) + 1)::timestamp
           AT TIME ZONE 'Europe/Paris'
         )
       ORDER BY visit.scheduled_at`,
      [req.authUser.id, scheduleDate]
    );
    for (const row of rows) {
      await client.query(
        `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
         SELECT organization_id, $1, $2, 'schedule_view'
         FROM planning_recipients
         WHERE id = $1
           AND NOT EXISTS (
             SELECT 1 FROM planning_access_audit
             WHERE recipient_id = $1 AND user_id = $2 AND action = 'schedule_view'
               AND created_at > CURRENT_TIMESTAMP - INTERVAL '5 minutes'
           )`,
        [row.recipient_id, req.authUser.id]
      );
    }
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.json({
      visits: rows.map(row => ({
        id: row.id,
        scheduledAt: row.scheduled_at,
        durationMinutes: row.duration_minutes,
        visitType: row.visit_type,
        status: row.status,
        progress: row.progress,
        teamProgress: row.team_progress,
        teamVisits: row.team_visits,
        ...getServiceDistance(
          row.home_latitude,
          row.home_longitude,
          row.recipient_latitude,
          row.recipient_longitude,
          row.service_radius_km
        ),
        recipient: {
          name: row.name,
          phone: row.phone,
          address: row.address,
          emergencyContactName: row.emergency_contact_name,
          emergencyContactPhone: row.emergency_contact_phone,
          accessInstructions: row.access_instructions
        }
      }))
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de charger votre planning.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/planning/following', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Le suivi est réservé à la personne accompagnée et à son aidant.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT visit.id, visit.scheduled_at, visit.visit_type, visit.status,
              recipient.id AS recipient_id, recipient.name,
              evaluation.rating AS user_rating,
              evaluation.comment AS user_rating_comment,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'type', event.event_type,
                  'note', CASE WHEN $3 = 'aidant' THEN event.practical_note ELSE NULL END,
                  'createdAt', event.created_at,
                  'authorRole', author.role
                ) ORDER BY event.created_at)
                FROM planning_visit_events event
                JOIN app_users author ON author.id = event.user_id
                WHERE event.visit_id = visit.id
              ), '[]'::json) AS progress
       FROM planning_recipients recipient
       JOIN planning_visits visit
         ON visit.recipient_id = recipient.id
        AND visit.organization_id = recipient.organization_id
       LEFT JOIN planning_visit_evaluations evaluation
         ON evaluation.visit_id = visit.id AND evaluation.rated_by = $2
       WHERE recipient.senior_id = $1
         AND visit.acceptance_status = 'accepted'
         AND recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
         AND visit.scheduled_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
         AND visit.scheduled_at < CURRENT_TIMESTAMP + INTERVAL '14 days'
       ORDER BY visit.scheduled_at`,
      [req.authUser.seniorId, req.authUser.id, req.authUser.role]
    );
    const recipientIds = [...new Set(rows.map(row => row.recipient_id))];
    for (const recipientId of recipientIds) {
      await client.query(
        `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
         SELECT organization_id, id, $2, 'shared_status_view'
         FROM planning_recipients
         WHERE id = $1
           AND NOT EXISTS (
             SELECT 1 FROM planning_access_audit
             WHERE recipient_id = $1 AND user_id = $2 AND action = 'shared_status_view'
               AND created_at > CURRENT_TIMESTAMP - INTERVAL '5 minutes'
           )`,
        [recipientId, req.authUser.id]
      );
    }
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.json({
      visits: rows.map(row => ({
        id: row.id,
        scheduledAt: row.scheduled_at,
        visitType: row.visit_type,
        status: row.status,
        evaluation: row.user_rating ? {
          rating: row.user_rating,
          comment: row.user_rating_comment
        } : null,
        progress: row.progress
      }))
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de charger le suivi des interventions.');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/planning/visits/:visitId/notes', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Ces transmissions sont réservées à l’équipe professionnelle autorisée.' });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.visitId)) {
    return res.status(400).json({ error: 'Identifiant de visite invalide.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: accessRows } = await client.query(
      `SELECT visit.organization_id, visit.recipient_id
       FROM planning_visits visit
       JOIN planning_recipients recipient
         ON recipient.id = visit.recipient_id
        AND recipient.organization_id = visit.organization_id
       WHERE visit.id = $1
         AND visit.acceptance_status = 'accepted'
         AND recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
         AND (
           (visit.assigned_user_id = $2 AND EXISTS (
             SELECT 1 FROM planning_org_members member
             WHERE member.organization_id = visit.organization_id
               AND member.user_id = $2 AND member.role = 'professional'
           ))
           OR EXISTS (
             SELECT 1 FROM planning_organizations organization
             WHERE organization.id = visit.organization_id
               AND organization.coordinator_user_id = $2
           )
         )
       FOR UPDATE OF visit, recipient`,
      [req.params.visitId, req.authUser.id]
    );
    if (!accessRows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Visite introuvable ou accès non autorisé.' });
    }

    const { rows } = await client.query(
      `SELECT note.id, note.note_type, note.importance, note.source_name, note.source_date, note.content, note.created_at,
              author.name AS author_name, author.role AS author_role
       FROM planning_recipient_notes note
       JOIN app_users author ON author.id = note.author_user_id
       WHERE note.recipient_id = $1
         AND note.organization_id = $2
         AND note.created_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
       ORDER BY note.created_at DESC
       LIMIT 200`,
      [accessRows[0].recipient_id, accessRows[0].organization_id]
    );
    await client.query(
      `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
       VALUES ($1, $2, $3, 'recommendations_view')`,
      [accessRows[0].organization_id, accessRows[0].recipient_id, req.authUser.id]
    );
    await client.query('COMMIT');
    res.json({
      notes: rows.map(row => ({
        id: row.id,
        type: row.note_type,
        importance: row.importance,
        sourceName: row.source_name,
        sourceDate: row.source_date,
        content: row.content,
        authorName: row.author_name,
        authorRole: row.author_role,
        createdAt: row.created_at
      }))
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de charger les recommandations et transmissions.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/planning/visits/:visitId/notes', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Seuls les comptes professionnels autorisés peuvent ajouter une transmission d’équipe.' });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.visitId)) {
    return res.status(400).json({ error: 'Identifiant de visite invalide.' });
  }

  const { type } = req.body || {};
  if (type !== 'colleague_note') {
    return res.status(400).json({ error: 'Seules les nouvelles de liaison sont acceptées.' });
  }
  const { importance } = req.body || {};
  if (!['information', 'follow_up', 'priority'].includes(importance)) {
    return res.status(400).json({ error: 'Choisissez un niveau d’importance valide.' });
  }

  let content;
  try {
    content = requiredText(req.body?.content, 1500, 'transmission');
  } catch (error) {
    return sendApiError(res, error, 'Vérifiez les champs de la transmission.');
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `WITH eligible AS (
         SELECT visit.organization_id, recipient.id AS recipient_id
         FROM planning_visits visit
         JOIN planning_recipients recipient
           ON recipient.id = visit.recipient_id
          AND recipient.organization_id = visit.organization_id
         WHERE visit.id = $2
           AND recipient.consent_at IS NOT NULL
           AND recipient.consent_revoked_at IS NULL
           AND (
             (visit.assigned_user_id = $3 AND EXISTS (
               SELECT 1 FROM planning_org_members member
               WHERE member.organization_id = visit.organization_id
                 AND member.user_id = $3 AND member.role = 'professional'
             ))
             OR EXISTS (
               SELECT 1 FROM planning_organizations organization
               WHERE organization.id = visit.organization_id
                 AND organization.coordinator_user_id = $3
             )
           )
         FOR UPDATE OF visit, recipient
       )
       INSERT INTO planning_recipient_notes
         (id, organization_id, recipient_id, author_user_id, note_type, importance, source_name, source_date, content)
       SELECT $1, eligible.organization_id, eligible.recipient_id, $3, $4, $5, $6, $7, $8
       FROM eligible
       RETURNING id, organization_id, recipient_id, created_at`,
      [randomUUID(), req.params.visitId, req.authUser.id, type, importance, null, null, content]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Visite introuvable ou accès non autorisé.' });
    }
    await client.query(
      `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
       VALUES ($1, $2, $3, 'recommendation_added')`,
      [rows[0].organization_id, rows[0].recipient_id, req.authUser.id]
    );
    await client.query('COMMIT');
    res.status(201).json({ id: rows[0].id, createdAt: rows[0].created_at });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer la transmission.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/planning/recipients/:recipientId/notes', requireAuth, requireAidantSeniorContext, async (req, res) => {
  if (!['senior', 'aidant'].includes(req.authUser.role)) {
    return res.status(403).json({ error: 'Cette transmission est réservée à la personne accompagnée et à son aidant.' });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.recipientId)) {
    return res.status(400).json({ error: 'Identifiant de personne invalide.' });
  }

  let content;
  const { importance } = req.body || {};
  if (!['information', 'follow_up', 'priority'].includes(importance)) {
    return res.status(400).json({ error: 'Choisissez un niveau d’importance valide.' });
  }
  try {
    content = requiredText(req.body?.content, 1500, 'information');
  } catch (error) {
    return sendApiError(res, error, 'Vérifiez le contenu de votre information.');
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `WITH eligible AS (
         SELECT recipient.organization_id, recipient.id AS recipient_id
         FROM planning_recipients recipient
         WHERE recipient.id = $3
           AND recipient.senior_id = $6
           AND recipient.consent_at IS NOT NULL
           AND recipient.consent_revoked_at IS NULL
         FOR UPDATE
       )
       INSERT INTO planning_recipient_notes
         (id, organization_id, recipient_id, author_user_id, note_type, importance, content)
       SELECT $1, eligible.organization_id, eligible.recipient_id, $2, 'person_note', $4, $5
       FROM eligible
       RETURNING id, organization_id, recipient_id, created_at`,
      [randomUUID(), req.authUser.id, req.params.recipientId, importance, content, req.authUser.seniorId]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Personne introuvable ou partage non autorisé.' });
    }
    await client.query(
      `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
       VALUES ($1, $2, $3, 'person_note_added')`,
      [rows[0].organization_id, rows[0].recipient_id, req.authUser.id]
    );
    await client.query('COMMIT');
    res.status(201).json({ id: rows[0].id, createdAt: rows[0].created_at });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer votre information.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/planning/visits/:visitId/progress', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Cette action est réservée aux comptes professionnels.' });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.visitId)) {
    return res.status(400).json({ error: 'Identifiant de visite invalide.' });
  }

  const { stage } = req.body || {};
  if (!['arrived', 'started', 'completed'].includes(stage)) {
    return res.status(400).json({ error: 'Étape de visite invalide.' });
  }
  if (req.body?.shareWithTeam !== undefined && typeof req.body.shareWithTeam !== 'boolean') {
    return res.status(400).json({ error: 'Choisissez si la note peut être partagée avec l’équipe.' });
  }

  let note;
  try {
    note = optionalText(req.body?.note ?? '', 500, 'note pratique');
  } catch (error) {
    return sendApiError(res, error, 'Vérifiez la note pratique.');
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT visit.id, visit.organization_id, visit.recipient_id, visit.status,
              recipient.senior_id
       FROM planning_visits visit
       JOIN planning_recipients recipient
         ON recipient.id = visit.recipient_id
        AND recipient.organization_id = visit.organization_id
       JOIN planning_org_members member
         ON member.organization_id = visit.organization_id
        AND member.user_id = visit.assigned_user_id
        AND member.role = 'professional'
       WHERE visit.id = $1
         AND visit.assigned_user_id = $2
         AND visit.acceptance_status = 'accepted'
         AND recipient.consent_at IS NOT NULL
         AND recipient.consent_revoked_at IS NULL
       FOR UPDATE OF visit, recipient`,
      [req.params.visitId, req.authUser.id]
    );
    const visit = rows[0];
    if (!visit || visit.status === 'completed') {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Visite introuvable, déjà terminée ou non affectée à votre compte.' });
    }

    const { rows: previousEvents } = await client.query(
      `SELECT event_type FROM planning_visit_events WHERE visit_id = $1`,
      [visit.id]
    );
    const completedStages = new Set(previousEvents.map(event => event.event_type));
    const allowedNextStage = completedStages.has('started')
      ? 'completed'
      : completedStages.has('arrived')
        ? 'started'
        : 'arrived';
    if (stage !== allowedNextStage) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Respectez l’ordre des étapes : arrivée, début, puis fin de visite.' });
    }

    await client.query(
      `INSERT INTO planning_visit_events
         (id, visit_id, organization_id, recipient_id, user_id, event_type, practical_note, share_with_team)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [randomUUID(), visit.id, visit.organization_id, visit.recipient_id, req.authUser.id, stage, note,
        Boolean(note && req.body?.shareWithTeam)]
    );
    if (stage === 'completed') {
      await client.query(
        `UPDATE planning_visits SET status = 'completed', completed_at = CURRENT_TIMESTAMP WHERE id = $1`,
        [visit.id]
      );
    }
    await client.query(
      `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
       VALUES ($1, $2, $3, $4)`,
      [visit.organization_id, visit.recipient_id, req.authUser.id, `visit_${stage}`]
    );
    await client.query('COMMIT');
    res.json({ stage, completed: stage === 'completed' });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de terminer la visite.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/home-visit-qr/rotate', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Le code QR du domicile est réservé au senior.' });
  }
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const active = await client.query(
      "SELECT id FROM app_users WHERE id = $1 AND role = 'senior' AND is_active = TRUE FOR UPDATE",
      [req.authUser.id]
    );
    if (!active.rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Ce compte n’est plus disponible.' });
    }
    const { rows } = await client.query(
      `INSERT INTO app_home_visit_qr_tokens (senior_user_id, token_hash)
       VALUES ($1, $2)
       ON CONFLICT (senior_user_id) DO UPDATE
         SET token_hash = EXCLUDED.token_hash, created_at = CURRENT_TIMESTAMP
       RETURNING created_at`,
      [req.authUser.id, tokenHash]
    );
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.json({ token, createdAt: rows[0].created_at });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible de créer le code QR du domicile.');
  } finally {
    if (client) client.release();
  }
});

app.delete('/api/home-visit-qr', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'senior') {
    return res.status(403).json({ error: 'Le code QR du domicile est réservé au senior.' });
  }
  try {
    const result = await pool.query(
      'DELETE FROM app_home_visit_qr_tokens WHERE senior_user_id = $1 RETURNING senior_user_id',
      [req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ revoked: result.rows.length > 0 });
  } catch (error) {
    sendApiError(res, error, 'Impossible de désactiver le code QR du domicile.');
  }
});

app.post('/api/planning/visits/qr-arrival', requireAuth, async (req, res) => {
  if (req.authUser.role !== 'pro') {
    return res.status(403).json({ error: 'Le scan du code QR est réservé aux intervenants.' });
  }
  const token = req.body?.token;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return res.status(400).json({ error: 'Code QR invalide.' });
  }
  const tokenHash = createHash('sha256').update(token).digest('hex');
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const authorization = await client.query(
      `SELECT senior.id AS "seniorUserId", senior.senior_id AS "seniorProfileId"
       FROM app_home_visit_qr_tokens qr
       JOIN app_users senior ON senior.id = qr.senior_user_id
         AND senior.role = 'senior' AND senior.is_active = TRUE
       WHERE qr.token_hash = $1
       FOR SHARE OF qr, senior`,
      [tokenHash]
    );
    if (!authorization.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Code QR inconnu ou désactivé.' });
    }
    const { rows: visits } = await client.query(
      `SELECT visit.id, visit.organization_id, visit.recipient_id
       FROM planning_visits visit
       JOIN planning_recipients recipient ON recipient.id = visit.recipient_id
         AND recipient.organization_id = visit.organization_id
         AND recipient.senior_id = $1
         AND recipient.consent_at IS NOT NULL AND recipient.consent_revoked_at IS NULL
       JOIN planning_org_members member ON member.organization_id = visit.organization_id
         AND member.user_id = visit.assigned_user_id AND member.role = 'professional'
       JOIN app_users professional ON professional.id = visit.assigned_user_id
         AND professional.role = 'pro' AND professional.is_active = TRUE
         AND professional.verification_status = 'approved'
       WHERE visit.assigned_user_id = $2
         AND visit.acceptance_status = 'accepted'
         AND visit.status = 'scheduled'
         AND visit.scheduled_at <= CURRENT_TIMESTAMP + INTERVAL '15 minutes'
         AND visit.scheduled_at + (visit.duration_minutes * INTERVAL '1 minute') >= CURRENT_TIMESTAMP - INTERVAL '60 minutes'
       ORDER BY visit.scheduled_at DESC, visit.id
       LIMIT 2
       FOR UPDATE OF visit, recipient`,
      [authorization.rows[0].seniorProfileId, req.authUser.id]
    );
    if (!visits.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Aucune visite admissible pour ce code QR à cette heure.' });
    }
    if (visits.length > 1) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Plusieurs visites correspondent. Utilisez le suivi manuel de visite.' });
    }
    const visit = visits[0];
    const previousArrival = await client.query(
      "SELECT 1 FROM planning_visit_events WHERE visit_id = $1 AND event_type = 'arrived' LIMIT 1",
      [visit.id]
    );
    if (previousArrival.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Aucune visite admissible pour ce code QR à cette heure.' });
    }
    await client.query(
      `INSERT INTO planning_visit_events
         (id, visit_id, organization_id, recipient_id, user_id, event_type, practical_note, share_with_team)
       VALUES ($1, $2, $3, $4, $5, 'arrived', NULL, FALSE)`,
      [randomUUID(), visit.id, visit.organization_id, visit.recipient_id, req.authUser.id]
    );
    await client.query(
      `INSERT INTO planning_access_audit (organization_id, recipient_id, user_id, action)
       VALUES ($1, $2, $3, 'visit_arrived_qr')`,
      [visit.organization_id, visit.recipient_id, req.authUser.id]
    );
    await client.query('COMMIT');
    res.set('Cache-Control', 'private, no-store');
    res.json({ stage: 'arrived' });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendApiError(res, error, 'Impossible d’enregistrer l’arrivée par QR.');
  } finally {
    if (client) client.release();
  }
});

app.post('/api/logs', requireAuth, requireAidantSeniorContext, async (req, res) => {
  const { content, log_type: logType } = req.body || {};
  const authorIds = { senior: 1, aidant: 2, pro: 3 };
  const allowedTypes = {
    senior: new Set(['meal_delivery', 'family_note']),
    aidant: new Set(['family_note', 'meal_delivery']),
    pro: new Set(['medical_report'])
  };

  if (typeof content !== 'string' || !content.trim() || content.length > 2000 ||
      !allowedTypes[req.authUser.role].has(logType)) {
    return res.status(400).json({ error: 'Vérifiez le contenu et le type de note.' });
  }

  try {
    await authService.ensureSchema();
    const { rows } = await pool.query(
      `INSERT INTO app_logs (senior_id, author_id, author_user_id, content, log_type)
       SELECT $1, $2, author.id, $4, $5
       FROM (SELECT id FROM app_users WHERE id = $3 AND is_active = TRUE FOR SHARE) author
       RETURNING id, senior_id, author_id, content, log_type, created_at`,
      [req.authUser.seniorId, authorIds[req.authUser.role], req.authUser.id, content.trim(), logType]
    );
    if (!rows.length) return res.status(401).json({ error: 'Cette session n’est plus active.' });
    res.status(201).json(rows[0]);
  } catch (error) {
    sendApiError(res, error, 'Erreur lors de l’enregistrement.');
  }
});

app.get('/api/meals/today', (req, res) => {
  res.json([
    {
      id: 101,
      title: 'Filet de colin sauce citronnée, purée de carottes douce',
      type: 'Médicalisé',
      tags: ['Sans sel ajouté'],
      price: 8.9
    },
    {
      id: 102,
      title: 'Rôti de veau au jus, petits pois et pommes grenailles',
      type: 'Traditionnel',
      tags: ['Diabétique compatible'],
      price: 10.5
    },
    {
      id: 103,
      title: 'Velouté de potimarron aux châtaignes',
      type: 'Plaisir',
      tags: ['Végétarien'],
      price: 7.5
    }
  ]);
});

app.get('/api/logs/weekly-family', requireAuth, requireFamilyAlbum, async (req, res) => {
  try {
    const end = dateInTimeZone(new Date(), 'Europe/Paris');
    const startDate = new Date(`${end}T00:00:00Z`);
    startDate.setUTCDate(startDate.getUTCDate() - 6);
    const start = startDate.toISOString().slice(0, 10);
    const { rows } = await pool.query(
      `SELECT log.author_id, author.name AS author_name, log.content, log.log_type, log.created_at
       FROM app_logs log
       LEFT JOIN app_users author ON author.id = log.author_user_id AND author.is_active
       WHERE log.senior_id = $1 AND log.log_type = 'family_note'
         AND log.created_at >= ($2::date::timestamp AT TIME ZONE 'Europe/Paris')
         AND log.created_at < (($3::date + 1)::timestamp AT TIME ZONE 'Europe/Paris')
       ORDER BY log.created_at DESC, log.id DESC
       LIMIT 1001`,
      [req.authUser.seniorId, start, end]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json({ start, end, notes: rows.slice(0, 1000), truncated: rows.length > 1000 });
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger les nouvelles familiales.');
  }
});

app.get('/api/logs/all', requireAuth, requireAidantSeniorContext, async (req, res) => {
  const before = req.query.before;
  if (before !== undefined && (typeof before !== 'string' || !/^[1-9]\d{0,18}$/.test(before) || BigInt(before) > 9223372036854775807n)) {
    return res.status(400).json({ error: 'Le repère du carnet est invalide.' });
  }
  try {
    await authService.ensureSchema();
    if (before !== undefined) {
      const cursor = await pool.query('SELECT id FROM app_logs WHERE senior_id = $1 AND id = $2', [req.authUser.seniorId, before]);
      if (!cursor.rows.length) return res.status(400).json({ error: 'Le repère du carnet est invalide.' });
    }
    const { rows } = await pool.query(
      `SELECT log.id, log.senior_id, log.author_id, author.name AS author_name,
              CASE WHEN author.id = $3 OR (
                author.account_photo IS NOT NULL AND (author.role = 'pro' OR author.share_account_photo = TRUE)
                AND EXISTS (SELECT 1 FROM app_user_contacts c
                            WHERE c.user_id = $3 AND c.contact_user_id = author.id)
              ) THEN author.id ELSE NULL END AS author_photo_contact_id,
              log.content, log.log_type, log.created_at
       FROM app_logs log
       LEFT JOIN app_users author ON author.id = log.author_user_id AND author.is_active
       WHERE log.senior_id = $1
         AND ($2::bigint IS NULL OR (log.created_at, log.id) <
              (SELECT created_at, id FROM app_logs WHERE senior_id = $1 AND id = $2::bigint))
       ORDER BY log.created_at DESC, log.id DESC
       LIMIT 100`,
      [req.authUser.seniorId, before || null, req.authUser.id]
    );
    res.set('Cache-Control', 'private, no-store');
    res.json(rows);
  } catch (error) {
    sendApiError(res, error, 'Impossible de charger le carnet.');
  }
});

app.post('/api/video/urgency', requireAuth, requireAidantSeniorContext, async (req, res) => {
  const videoUrl = `https://meet.jit.si/GenerationLiaison_Urgence_${randomBytes(12).toString('hex')}`;
  const authorId = { senior: 1, aidant: 2, pro: 3 }[req.authUser.role];

  try {
    await authService.ensureSchema();
    const { rows } = await pool.query(
      `INSERT INTO app_logs (senior_id, author_id, author_user_id, content, log_type)
       SELECT $1, $2, author.id, $4, 'medical_report'
       FROM (SELECT id FROM app_users WHERE id = $3 AND is_active = TRUE FOR SHARE) author
       RETURNING id`,
      [req.authUser.seniorId, authorId, req.authUser.id, `Demande d’appel vidéo urgent : ${videoUrl}`]
    );
    if (!rows.length) return res.status(401).json({ error: 'Cette session n’est plus active.' });
    res.status(201).json({ url: videoUrl });
  } catch (error) {
    sendApiError(res, error, 'Impossible de créer l’appel vidéo.');
  }
});

async function expireDirectoryBookingHolds() {
  const { rows } = await pool.query(
    `UPDATE app_directory_bookings
     SET status = 'expired', hold_expires_at = NULL, updated_at = CURRENT_TIMESTAMP
     WHERE status = 'pending' AND hold_expires_at <= CURRENT_TIMESTAMP
     RETURNING id, requester_user_id, professional_user_id, google_event_id`
  );
  for (const booking of rows) {
    try {
      const { rows: professionals } = await pool.query(
        `SELECT google_calendar_refresh_token FROM app_users WHERE id = $1`,
        [booking.professional_user_id]
      );
      if (booking.google_event_id && professionals[0]?.google_calendar_refresh_token) {
        const accessToken = await getCalendarAccessToken(professionals[0].google_calendar_refresh_token);
        await googleCalendar.deleteHoldEvent(accessToken, booking.google_event_id);
      }
      await insertAppNotification(
        pool,
        booking.requester_user_id,
        'directory_booking',
        'Réservation provisoire expirée',
        'Le professionnel n’a pas répondu dans les 15 minutes. Choisissez un autre créneau si besoin.',
        'directory_booking',
        booking.id
      );
    } catch (error) {
      console.error(`Expiration de la réservation ${booking.id} incomplète :`, error);
    }
  }
}

function startDirectoryBookingCleanup() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await expireDirectoryBookingHolds();
    } catch (error) {
      console.error('Nettoyage des réservations annuaire impossible :', error);
    } finally {
      running = false;
    }
  }, 60 * 1000);
  timer.unref();
}

function startPlanningGoogleSync() {
  planningSyncWorkerStarted = true;
  let running = false;
  const synchronize = async () => {
    if (running) return;
    running = true;
    try {
      await planningGoogleSync.run();
    } catch (error) {
      console.error('Synchronisation du planning Google impossible :', error);
    } finally {
      running = false;
    }
  };
  synchronize();
  const timer = setInterval(synchronize, 30 * 1000);
  timer.unref();
}

function startAssistantConversationCleanup() {
  const cleanExpiredConversations = async () => {
    try {
      await pool.query(`DELETE FROM app_ai_conversations WHERE expires_at <= CURRENT_TIMESTAMP`);
      await pool.query(`DELETE FROM app_louis_daily_entries WHERE expires_at <= CURRENT_TIMESTAMP`);
    } catch (error) {
      console.error('Nettoyage des conversations IA expirées impossible :', error);
    }
  };
  cleanExpiredConversations();
  const timer = setInterval(cleanExpiredConversations, 24 * 60 * 60 * 1000);
  timer.unref();
}

function startWellbeingCheckinCleanup() {
  const cleanExpiredCheckins = async () => {
    try {
      await pool.query(
        `DELETE FROM app_notifications
         WHERE entity_type = 'wellbeing_checkin'
           AND entity_id IN (
             SELECT id FROM app_wellbeing_checkins WHERE expires_at <= CURRENT_TIMESTAMP
           )`
      );
      await pool.query(
        `DELETE FROM app_wellbeing_checkins WHERE expires_at <= CURRENT_TIMESTAMP`
      );
      await pool.query(
        `DELETE FROM app_safety_messages WHERE created_at <= CURRENT_TIMESTAMP - INTERVAL '30 days'`
      );
    } catch (error) {
      console.error('Nettoyage des check-ins de bien-être expirés impossible :', error);
    }
  };
  cleanExpiredCheckins();
  const timer = setInterval(cleanExpiredCheckins, 60 * 60 * 1000);
  timer.unref();
}

const PORT = process.env.PORT || 3000;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`🚀 Serveur démarré sur : http://localhost:${PORT}`);
  });
  authService.ensureSchema()
    .then(() => {
      notificationDelivery.startDeliveryWorker(pool);
      startTaskReminderWorker(pool, insertAppNotification);
      startDiscoveryReminderWorker(pool, insertAppNotification);
      if (notificationDelivery.isConfigured().email) {
        startDailyDigestWorker(pool, notificationDelivery.sendDailyDigestEmail);
      }
      startBirthdayReminderWorker(pool, insertAppNotification);
      startAgendaReminderWorker(pool, insertAppNotification);
      startSiteAlertWorker(pool, siteMonitor, fullAdminEmails, insertAppNotification);
      startDirectoryBookingCleanup();
      startPlanningGoogleSync();
      startPersonalGoogleImportCleanup(pool);
      startAssistantConversationCleanup();
      startWellbeingCheckinCleanup();
    })
    .catch(error => {
      console.error('Impossible de démarrer le service de notifications :', error);
    });
}

module.exports = app;
