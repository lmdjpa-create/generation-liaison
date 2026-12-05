const fs = require('node:fs');
const path = require('node:path');
const { email } = require('./validation');

function loadLocalEnvironment() {
  const filename = path.join(__dirname, '.env');
  if (fs.existsSync(filename)) process.loadEnvFile(filename);
}

function readConfig(env = process.env) {
  const port = env.ENTRAIDE_PORT === undefined ? 3100 : Number(env.ENTRAIDE_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('ENTRAIDE_PORT invalide.');
  const dataDir = path.resolve(__dirname, env.ENTRAIDE_DATA_DIR || 'data');
  const relative = path.relative(__dirname, dataDir);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('ENTRAIDE_DATA_DIR doit être un sous-dossier de cette application.');
  }
  const origin = key => {
    const value = env[key] || '';
    if (!value) return '';
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value ||
        url.username || url.password) throw new Error(`${key} doit être une origine HTTP(S) exacte.`);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Error(`${key} exige HTTPS hors boucle locale.`);
    }
    return value;
  };
  const publicOrigin = origin('ENTRAIDE_PUBLIC_ORIGIN');
  const allowedOrigin = origin('ENTRAIDE_ALLOWED_ORIGIN');
  let promotionUrl = env.ENTRAIDE_GENERATION_LIAISON_URL || '';
  if (promotionUrl) {
    const url = new URL(promotionUrl);
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('ENTRAIDE_GENERATION_LIAISON_URL exige une URL HTTPS sans identifiants.');
    }
    promotionUrl = url.href;
  }
  const host = env.ENTRAIDE_HOST || '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !publicOrigin.startsWith('https://')) {
    throw new Error('Une écoute non locale exige ENTRAIDE_PUBLIC_ORIGIN en HTTPS et un proxy TLS.');
  }
  const pilotCity = (env.ENTRAIDE_PILOT_CITY || '').trim();
  if (pilotCity && (pilotCity.length > 80 || !/^[\p{L}\p{M} '’.-]+$/u.test(pilotCity))) {
    throw new Error('ENTRAIDE_PILOT_CITY doit être un nom de commune (80 caractères maximum).');
  }
  const mailKey = env.ENTRAIDE_RESEND_API_KEY || '';
  const mailFrom = env.ENTRAIDE_MAIL_FROM || '';
  const requireVerifiedEmail = env.ENTRAIDE_EMAIL_VERIFICATION_REQUIRED === 'true';
  if (Boolean(mailKey) !== Boolean(mailFrom) || (requireVerifiedEmail && !mailKey)) {
    throw new Error('Configurez ENTRAIDE_RESEND_API_KEY et ENTRAIDE_MAIL_FROM pour la vérification email.');
  }
  if (mailKey && (mailKey.length > 512 || /[\s\r\n]/u.test(mailKey))) throw new Error('ENTRAIDE_RESEND_API_KEY invalide.');
  const normalizedMailFrom = mailFrom ? email(mailFrom) : '';
  return { host, port, dataDir, publicOrigin, allowedOrigin, pilotCity, promotionUrl, mailKey, mailFrom: normalizedMailFrom, requireVerifiedEmail,
    enabled: env.ENABLE_LOCAL_EXCHANGE === 'true' };
}

module.exports = { loadLocalEnvironment, readConfig };
