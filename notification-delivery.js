const { applicationDefault, cert, getApps, initializeApp } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');
const webPush = require('web-push');
const twilio = require('twilio');
const { Resend } = require('resend');

const RETRY_DELAY_MS = 60 * 1000;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;

let firebaseApp;
let twilioClient;
let resendClient;

function getFirebaseApp() {
  if (firebaseApp) return firebaseApp;

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const credential = serviceAccountJson
    ? cert(JSON.parse(serviceAccountJson))
    : applicationDefault();
  firebaseApp = getApps()[0] || initializeApp({ credential });
  return firebaseApp;
}

function getTwilioClient() {
  if (!twilioClient) {
    const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN } = process.env;
    if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !process.env.TWILIO_FROM_NUMBER) {
      throw new Error('Configuration Twilio incomplète.');
    }
    twilioClient = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);
  }
  return twilioClient;
}

function getResendClient() {
  if (!resendClient) {
    if (!process.env.RESEND_API_KEY || !process.env.NOTIFICATIONS_FROM_EMAIL) {
      throw new Error('Configuration Resend incomplète.');
    }
    resendClient = new Resend(process.env.RESEND_API_KEY);
  }
  return resendClient;
}

async function sendPasswordResetEmail(email, url) {
  const result = await getResendClient().emails.send({
    from: process.env.NOTIFICATIONS_FROM_EMAIL,
    to: email,
    subject: 'Réinitialisation de votre mot de passe Génération Liaison',
    text: `Pour choisir un nouveau mot de passe, ouvrez ce lien dans les 15 minutes :\n\n${url}\n\nSi vous n’avez pas demandé cette modification, ignorez cet e-mail.`
  });
  if (result.error) throw new Error(`Échec d’envoi e-mail Resend : ${result.error.message}`);
}

async function sendAdministrativeActivation(email, url) {
  const result = await getResendClient().emails.send({
    from: process.env.NOTIFICATIONS_FROM_EMAIL,
    to: email,
    subject: 'Activation de votre compte Génération Liaison',
    text: `L’administration a créé un compte à votre adresse. Pour l’activer, choisissez votre mot de passe et acceptez les conditions en ouvrant ce lien dans les 15 minutes :\n\n${url}\n\nSi le lien a expiré, demandez-en un autre depuis « Mot de passe oublié ». Si vous ne souhaitez pas utiliser ce compte, ignorez cet e-mail et contactez l’administration.`
  });
  if (result.error) throw new Error(`Échec d’envoi e-mail Resend : ${result.error.message}`);
}

async function sendSeniorUnlinkCode(email, code) {
  const result = await getResendClient().emails.send({
    from: process.env.NOTIFICATIONS_FROM_EMAIL,
    to: email,
    subject: 'Confirmation du retrait d’un accès Génération Liaison',
    text: `Vous avez demandé le retrait de l’accès d’un aidant. Son accès est déjà suspendu.\n\nSaisissez ce code dans votre espace senior dans les 30 minutes :\n\n${code}\n\nSi vous n’avez pas demandé ce retrait, contactez l’administration.`
  });
  if (result.error) throw new Error(`Échec d’envoi e-mail Resend : ${result.error.message}`);
}

async function sendSeniorInvitation(email, appUrl) {
  const result = await getResendClient().emails.send({
    from: process.env.NOTIFICATIONS_FROM_EMAIL,
    to: email,
    subject: 'Invitation à découvrir Génération Liaison',
    text: `Un proche vous invite à découvrir Génération Liaison.\n\n` +
      `Créez votre compte ici, ou choisissez de vous connecter si vous possédez déjà un compte :\n${appUrl}\n\n` +
      `Si vous venez de créer votre compte, demandez à votre proche de vous envoyer à nouveau sa demande d’accès.\n\n` +
      `Si un proche demande accès à votre profil, vous restez libre d’accepter ou de refuser dans votre espace. ` +
      `Si vous ne souhaitez pas utiliser l’application, vous pouvez ignorer ce message.`
  });
  if (result.error) throw new Error(`Échec d’envoi e-mail Resend : ${result.error.message}`);
}

async function sendRegistrationInvitation(email, appUrl, role) {
  const result = await getResendClient().emails.send({
    from: process.env.NOTIFICATIONS_FROM_EMAIL,
    to: email,
    subject: 'Invitation à créer votre compte Génération Liaison',
    text: `L’administration vous invite à créer votre compte Génération Liaison :\n\n${appUrl}\n\n` +
      `${role === 'establishment' ? 'Choisissez « Entreprise / résidence » comme type de compte.' : 'Choisissez votre type de compte.'} ` +
      `Choisissez votre mot de passe, puis acceptez les conditions si vous souhaitez vous inscrire. ` +
      `Cette invitation ne crée pas de compte et ne donne aucun accès à un dossier. Si vous ne souhaitez pas vous inscrire, ignorez ce message.`
  });
  if (result.error) throw new Error(`Échec d’envoi e-mail Resend : ${result.error.message}`);
}

function configureWebPush() {
  const { WEB_PUSH_PUBLIC_KEY, WEB_PUSH_PRIVATE_KEY, WEB_PUSH_SUBJECT } = process.env;
  if (!WEB_PUSH_PUBLIC_KEY && !WEB_PUSH_PRIVATE_KEY && !WEB_PUSH_SUBJECT) return;
  if (!WEB_PUSH_PUBLIC_KEY || !WEB_PUSH_PRIVATE_KEY || !WEB_PUSH_SUBJECT) {
    throw new Error('Configuration Web Push incomplète.');
  }
  webPush.setVapidDetails(WEB_PUSH_SUBJECT, WEB_PUSH_PUBLIC_KEY, WEB_PUSH_PRIVATE_KEY);
}

async function sendTabletStatusEmail(email, details) {
  const labels = { ordered: 'Commande en cours', shipped: 'Envoi validé',
    delivered: 'Tablette reçue', returned: 'Tablette retournée' };
  if (!labels[details.status]) throw new Error('Statut de tablette invalide pour l’e-mail.');
  const text = [
    `Bonjour ${details.name},`,
    `L’administration a mis à jour votre suivi : ${labels[details.status]}.`,
    details.orderedOn && `Commande enregistrée le : ${details.orderedOn}`,
    details.shippedOn && `Envoi validé le : ${details.shippedOn}`,
    details.receivedOn && `Réception confirmée le : ${details.receivedOn}`,
    details.returnedOn && `Retour enregistré le : ${details.returnedOn}`,
    details.model && `Modèle : ${details.model}`,
    details.reference && `Référence : ${details.reference}`,
    'Ce message concerne le suivi administratif renseigné par l’équipe, pas une preuve de paiement. En cas d’erreur, contactez l’administration.'
  ].filter(Boolean).join('\n\n');
  const result = await getResendClient().emails.send({
    from: process.env.NOTIFICATIONS_FROM_EMAIL, to: email,
    subject: `Génération Liaison — ${labels[details.status]}`, text
  }, { idempotencyKey: details.idempotencyKey, signal: AbortSignal.timeout(30000) });
  if (result.error) throw new Error(`Échec d’envoi e-mail Resend : ${result.error.message}`);
  if (!result.data?.id) throw new Error('Le service e-mail n’a pas confirmé la prise en charge.');
}

async function sendDailyDigestEmail(email, details) {
  const count = Number(details.unread);
  if (!Number.isInteger(count) || count < 1) throw new Error('Résumé quotidien sans contenu.');
  const text = [
    `Bonjour ${details.name},`,
    `Vous avez ${count} notification${count > 1 ? 's' : ''} non lue${count > 1 ? 's' : ''} dans Génération Liaison.`,
    'Ouvrez l’application pour les consulter. Ce résumé ne contient aucun détail de votre quotidien.',
    'Vous pouvez arrêter ce résumé à tout moment dans les réglages de l’application.'
  ].join('\n\n');
  const result = await getResendClient().emails.send({
    from: process.env.NOTIFICATIONS_FROM_EMAIL, to: email,
    subject: 'Génération Liaison — votre résumé du jour', text
  }, { idempotencyKey: details.idempotencyKey, signal: AbortSignal.timeout(30000) });
  if (result.error) throw new Error(`Échec d’envoi e-mail Resend : ${result.error.message}`);
  if (!result.data?.id) throw new Error('Le service e-mail n’a pas confirmé la prise en charge.');
}

function isConfigured() {
  const firebaseConfigured = Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_APPLICATION_CREDENTIALS
  );
  const webPushConfigured = Boolean(
    process.env.WEB_PUSH_PUBLIC_KEY && process.env.WEB_PUSH_PRIVATE_KEY && process.env.WEB_PUSH_SUBJECT
  );
  return {
    push: firebaseConfigured || webPushConfigured,
    nativePush: firebaseConfigured,
    webPush: webPushConfigured,
    sms: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER),
    email: Boolean(process.env.RESEND_API_KEY && process.env.NOTIFICATIONS_FROM_EMAIL)
  };
}

function publicConfiguration() {
  return {
    webPushPublicKey: process.env.WEB_PUSH_PUBLIC_KEY || null,
    channels: isConfigured()
  };
}

function externalNotification(notificationType, language = 'fr') {
  const english = language === 'en';
  if (notificationType === 'discovery_reminder') {
    return {
      title: 'Génération Liaison',
      body: english ? 'A reminder to explore the app, if you wish.' : 'Un rappel pour découvrir l’application, si vous le souhaitez.'
    };
  }
  const title = notificationType === 'emergency_alert'
    ? english ? 'Emergency alert' : 'Alerte d’urgence'
    : notificationType === 'wellbeing_safety_check'
      ? english ? 'Unanswered safety check' : 'Vérification de sécurité sans réponse'
      : 'Génération Liaison';
  return {
    title,
    body: english
      ? 'Sign in to the app to view this notification.'
      : 'Connectez-vous à l’application pour consulter cette notification.'
  };
}

function notificationUrl(notificationId) {
  const base = new URL(process.env.PUBLIC_APP_URL || 'https://generation-liaison.onrender.com');
  if (base.protocol !== 'https:' || base.username || base.password) {
    throw new Error('PUBLIC_APP_URL doit être une URL HTTPS valide.');
  }
  const url = new URL('/app-mobile.html', base);
  url.searchParams.set('notification', notificationId);
  return url.toString();
}

async function lostPersonDeliveryCurrent(delivery) {
  if (delivery.notification_type !== 'lost_person_request') return true;
  const { LOST_PERSON_REAL_FEATURE_ENABLED } = require('./lost-person-feature');
  if (!LOST_PERSON_REAL_FEATURE_ENABLED) return false;
  const { mayNotifyLostPerson } = require('./lost-person-store');
  return mayNotifyLostPerson(delivery.pool, delivery.entity_id, delivery.user_id);
}

async function sendPush(delivery) {
  const subscriptions = delivery.subscriptions || [];
  if (!subscriptions.length) return false;
  const stillRegistered = async candidates => {
    if (!candidates.length) return [];
    const { rows } = await delivery.pool.query(
      `SELECT subscription.id FROM app_push_subscriptions subscription
       JOIN app_users account ON account.id = subscription.user_id AND account.is_active = TRUE
       LEFT JOIN app_sessions session ON session.token_hash = subscription.session_token_hash
         AND session.user_id = subscription.user_id
       WHERE subscription.user_id = $1 AND subscription.id = ANY($2::uuid[])
         AND (subscription.session_token_hash IS NULL OR session.expires_at > CURRENT_TIMESTAMP)`,
      [delivery.user_id, candidates.map(subscription => subscription.id)]
    );
    const ids = new Set(rows.map(row => row.id));
    return candidates.filter(subscription => ids.has(subscription.id));
  };
  const nativeGroups = new Map();
  for (const subscription of subscriptions.filter(item => item.platform === 'android')) {
    const language = subscription.language === 'en' ? 'en' : 'fr';
    nativeGroups.set(language, [...(nativeGroups.get(language) || []), subscription]);
  }
  const webCandidates = subscriptions.filter(subscription => subscription.platform === 'web');
  let sent = false;

  if (nativeGroups.size) {
    let failureCount = 0;
    for (const [language, candidates] of nativeGroups) {
      const group = await stillRegistered(candidates);
      if (!group.length) continue;
      if (!await lostPersonDeliveryCurrent(delivery)) break;
      const result = await getMessaging(getFirebaseApp()).sendEachForMulticast({
        tokens: group.map(subscription => subscription.token),
        notification: externalNotification(delivery.notification_type, language),
        data: {
          notificationId: delivery.notification_id,
          url: `/app-mobile.html?notification=${encodeURIComponent(delivery.notification_id)}`
        }
      });
      sent = true;
      const invalidIds = result.responses
        .map((response, index) => ({ response, id: group[index].id }))
        .filter(({ response }) => !response.success &&
          ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(response.error?.code))
        .map(({ id }) => id);
      if (invalidIds.length) {
        await delivery.pool.query(
          'DELETE FROM app_push_subscriptions WHERE id = ANY($1::uuid[])',
          [invalidIds]
        );
      }
      failureCount += result.failureCount;
    }
    if (failureCount) {
      throw new Error(`${failureCount} notification(s) push FCM non distribuée(s).`);
    }
  }

  const currentWebSubscriptions = await stillRegistered(webCandidates);
  if (currentWebSubscriptions.length && await lostPersonDeliveryCurrent(delivery)) {
    if (!process.env.WEB_PUSH_PUBLIC_KEY || !process.env.WEB_PUSH_PRIVATE_KEY || !process.env.WEB_PUSH_SUBJECT) {
      throw new Error('Configuration Web Push incomplète.');
    }
    const webSubscriptions = currentWebSubscriptions.map(subscription => ({
      id: subscription.id,
      language: subscription.language === 'en' ? 'en' : 'fr',
      subscription: JSON.parse(subscription.token)
    }));
    configureWebPush();
    const results = await Promise.allSettled(webSubscriptions.map(({ language, subscription }) => {
      const notification = externalNotification(delivery.notification_type, language);
      return webPush.sendNotification(subscription, JSON.stringify({
        title: notification.title,
        body: notification.body,
        language,
        notificationType: delivery.notification_type,
        data: {
          notificationId: delivery.notification_id,
          url: `/app-mobile.html?notification=${encodeURIComponent(delivery.notification_id)}`
        }
      }));
    }));
    const expiredIds = webSubscriptions
      .filter((_, index) => {
        const result = results[index];
        return result.status === 'rejected' && [404, 410].includes(result.reason?.statusCode);
      })
      .map(({ id }) => id);
    if (expiredIds.length) {
      await delivery.pool.query('DELETE FROM app_push_subscriptions WHERE id = ANY($1::uuid[])', [expiredIds]);
    }
    if (results.some(result => result.status === 'rejected' && ![404, 410].includes(result.reason?.statusCode))) {
      throw new Error('Une ou plusieurs notifications Web Push n’ont pas été distribuées.');
    }
    sent = true;
  }

  return sent;
}

async function deliver(delivery) {
  if (delivery.notification_type === 'agenda_reminder') {
    const { rows } = await delivery.pool.query(
      `SELECT 1 FROM app_personal_events event
       JOIN app_users owner ON owner.id = event.owner_user_id AND owner.is_active = TRUE
       WHERE event.id = $2 AND event.owner_user_id = $1 AND event.reminder_minutes IS NOT NULL
         AND event.reminder_last_notification_id = $3
         AND event.reminder_last_occurrence > CURRENT_TIMESTAMP`,
      [delivery.user_id, delivery.entity_id, delivery.notification_id]
    );
    if (!rows.length) return false;
  }
  if (delivery.notification_type === 'birthday_reminder') {
    const { rows } = await delivery.pool.query(
      `SELECT 1 FROM app_personal_events event
       JOIN app_users owner ON owner.id = event.owner_user_id AND owner.is_active = TRUE
       WHERE event.id = $2 AND event.owner_user_id = $1 AND event.birth_date IS NOT NULL`,
      [delivery.user_id, delivery.entity_id]
    );
    if (!rows.length) return false;
  }
  if (delivery.notification_type === 'task_reminder') {
    const { rows } = await delivery.pool.query(
      `SELECT 1 FROM app_shared_tasks task
       JOIN app_aidant_senior_links link ON link.senior_profile_id = task.senior_id
         AND link.aidant_user_id = $1 AND link.suspended_at IS NULL
       JOIN app_users aidant ON aidant.id = link.aidant_user_id AND aidant.is_active = TRUE
         AND aidant.task_reminders_enabled = TRUE
         AND (NOT aidant.is_legal_guardian OR aidant.guardian_verification_status = 'approved')
       JOIN app_users senior ON senior.senior_id = task.senior_id
         AND senior.role = 'senior' AND senior.is_active = TRUE
       WHERE task.id = $2 AND NOT task.completed
         AND task.due_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Paris')::date
         AND (task.assignee_user_id IS NULL OR task.assignee_user_id = aidant.id)
         AND (task.assignee_user_id IS NULL OR task.assignment_status IS DISTINCT FROM 'pending')`,
      [delivery.user_id, delivery.entity_id]
    );
    if (!rows.length) return false;
  }
  if (delivery.notification_type === 'task_assignment') {
    const { rows } = await delivery.pool.query(
      `SELECT 1 FROM app_shared_tasks task
       JOIN app_users senior ON senior.senior_id = task.senior_id
         AND senior.role = 'senior' AND senior.is_active = TRUE
       JOIN app_users assignee ON assignee.id = task.assignee_user_id AND assignee.is_active = TRUE
       WHERE task.id = $2 AND task.assignee_user_id = $1 AND NOT task.completed
         AND ((assignee.role = 'pro' AND assignee.verification_status = 'approved'
           AND assignee.directory_listed = TRUE
           AND assignee.home_latitude IS NOT NULL AND assignee.home_longitude IS NOT NULL
           AND EXISTS (SELECT 1 FROM app_shared_directory entry
             WHERE entry.senior_id = task.senior_id AND entry.professional_user_id = assignee.id))
           OR (assignee.role = 'aidant' AND task.assignment_status = 'pending'
             AND task.assignment_notice_id = $3
             AND (NOT assignee.is_legal_guardian OR assignee.guardian_verification_status = 'approved')
             AND EXISTS (SELECT 1 FROM app_aidant_senior_links link
               WHERE link.senior_profile_id = task.senior_id AND link.aidant_user_id = assignee.id
                 AND link.suspended_at IS NULL)))`,
      [delivery.user_id, delivery.entity_id, delivery.notification_id]
    );
    if (!rows.length) return false;
  }
  if (delivery.channel === 'push') {
    return sendPush(delivery);
  }
  if (delivery.channel !== 'sms' && delivery.channel !== 'email') {
    throw new Error(`Canal de notification inconnu : ${delivery.channel}`);
  }
  const { rows } = await delivery.pool.query(
    `SELECT email, notification_phone, email_notifications_enabled, sms_notifications_enabled
     FROM app_users WHERE id = $1 AND is_active = TRUE`,
    [delivery.user_id]
  );
  const account = rows[0];
  if (!account) return false;
  if (!await lostPersonDeliveryCurrent(delivery)) return false;
  if (delivery.channel === 'sms') {
    if (!account.sms_notifications_enabled || !account.notification_phone) return false;
    const client = getTwilioClient();
    const notification = externalNotification(delivery.notification_type);
    await client.messages.create({
      body: `${notification.title} : ${notification.body} ${notificationUrl(delivery.notification_id)}`,
      from: process.env.TWILIO_FROM_NUMBER,
      to: account.notification_phone
    });
    return true;
  }
  if (!account.email_notifications_enabled || !account.email) return false;
  const client = getResendClient();
  const notification = externalNotification(delivery.notification_type);
  const result = await client.emails.send({
    from: process.env.NOTIFICATIONS_FROM_EMAIL,
    to: account.email,
    subject: notification.title,
    text: `${notification.body}\n\n${notificationUrl(delivery.notification_id)}`
  }, {
    idempotencyKey: `notification-${delivery.notification_id}-${delivery.user_id}-email`
  });
  if (result.error) throw new Error(`Échec d’envoi e-mail Resend : ${result.error.message}`);
  if (!result.data?.id) throw new Error('Le service e-mail n’a pas confirmé la prise en charge.');
  return true;
}

function retryDelay(attempts) {
  return Math.min(RETRY_DELAY_MS * (2 ** Math.max(0, attempts - 1)), MAX_RETRY_DELAY_MS);
}

async function claimDelivery(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT delivery.id, delivery.notification_id, delivery.user_id,
              delivery.channel, delivery.attempts, notification.title,
              notification.notification_type, notification.entity_id
       FROM app_notification_deliveries delivery
       JOIN app_notifications notification ON notification.id = delivery.notification_id
       JOIN app_users account ON account.id = delivery.user_id
       WHERE (delivery.status = 'queued'
              AND delivery.next_attempt_at <= CURRENT_TIMESTAMP)
          OR (delivery.status = 'processing'
              AND delivery.updated_at < CURRENT_TIMESTAMP - INTERVAL '10 minutes')
       ORDER BY delivery.created_at
       LIMIT 1
       FOR UPDATE OF delivery SKIP LOCKED
       `
    );
    const row = rows[0];
    if (!row) {
      await client.query('COMMIT');
      return null;
    }
    await client.query(
      `UPDATE app_notification_deliveries
       SET status = 'processing', attempts = attempts + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [row.id]
    );
    await client.query('COMMIT');

    const subscriptions = row.channel === 'push'
      ? (await pool.query(
        `SELECT id, platform, token, language
         FROM app_push_subscriptions
         WHERE user_id = $1`,
        [row.user_id]
      )).rows
      : [];
    return {
      ...row,
      attempts: row.attempts + 1,
      subscriptions,
      pool
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function processNextDelivery(pool) {
  const delivery = await claimDelivery(pool);
  if (!delivery) return false;
  try {
    const sent = await deliver(delivery);
    await pool.query(
      `UPDATE app_notification_deliveries
       SET status = $2, last_error = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [delivery.id, sent ? 'sent' : 'skipped']
    );
  } catch (error) {
    console.error(`Échec d’envoi ${delivery.channel} pour ${delivery.notification_id} :`, error);
    await pool.query(
      `UPDATE app_notification_deliveries
       SET status = 'queued', last_error = $2,
           updated_at = CURRENT_TIMESTAMP,
           next_attempt_at = CURRENT_TIMESTAMP + ($3 * INTERVAL '1 millisecond')
       WHERE id = $1`,
      [delivery.id, String(error.message || error).slice(0, 500), retryDelay(delivery.attempts)]
    );
  }
  return true;
}

function startDeliveryWorker(pool) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      for (let count = 0; count < 25; count += 1) {
        if (!await processNextDelivery(pool)) break;
      }
    } catch (error) {
      console.error('Erreur du service de notifications :', error);
    } finally {
      running = false;
    }
  }, 5000);
  timer.unref();
  return timer;
}

module.exports = {
  isConfigured,
  publicConfiguration,
  sendPasswordResetEmail,
  sendAdministrativeActivation,
  sendSeniorUnlinkCode,
  sendSeniorInvitation,
  sendRegistrationInvitation,
  sendTabletStatusEmail,
  sendDailyDigestEmail,
  startDeliveryWorker
};
