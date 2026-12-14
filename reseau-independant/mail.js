'use strict';

const { email } = require('../entraide-independante/validation');

function readMailConfig(env = process.env) {
  const mailKey = env.RESEAU_RESEND_API_KEY || '';
  const mailFrom = env.RESEAU_MAIL_FROM || '';
  const verification = env.RESEAU_EMAIL_VERIFICATION_REQUIRED;
  if (verification !== undefined && !['true', 'false'].includes(verification)) {
    throw new Error('RESEAU_EMAIL_VERIFICATION_REQUIRED doit valoir true ou false.');
  }
  const requireVerifiedEmail = verification === 'true';
  if (Boolean(mailKey) !== Boolean(mailFrom) || (requireVerifiedEmail && !mailKey)) {
    throw new Error('Configurez RESEAU_RESEND_API_KEY et RESEAU_MAIL_FROM pour la vérification email.');
  }
  if (typeof mailKey !== 'string' || (mailKey && (mailKey.length > 512 || /\s/u.test(mailKey)))) {
    throw new Error('RESEAU_RESEND_API_KEY invalide.');
  }
  return {
    mailKey,
    mailFrom: mailFrom ? email(mailFrom) : '',
    serviceName: 'Réseau Génération Liaison',
    accountNotice: 'Ce code ne donne aucun accès au compte principal Génération Liaison.',
    requireVerifiedEmail
  };
}

module.exports = { readMailConfig };
