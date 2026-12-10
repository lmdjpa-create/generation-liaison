const fs = require('node:fs');
const path = require('node:path');
const { email } = require('./validation');

function loadLocalEnvironment() {
  const filename = path.join(__dirname, '.env');
  if (fs.existsSync(filename)) process.loadEnvFile(filename);
}

function verifyDataMount(dataDir, { platform = process.platform, mountInfo } = {}) {
  if (platform !== 'linux') throw new Error('La vérification du point de montage exige Linux.');
  if (!fs.statSync(dataDir).isDirectory()) throw new Error('Le stockage doit être un dossier existant.');
  const resolved = fs.realpathSync(dataDir);
  const mounts = mountInfo === undefined ? fs.readFileSync('/proc/self/mountinfo', 'utf8') : mountInfo;
  const mounted = mounts.split('\n').some(line => {
    const mountPath = line.split(' ')[4];
    return mountPath && mountPath.replace(/\\(040|011|012|134)/gu,
      (_, code) => String.fromCharCode(parseInt(code, 8))) === resolved;
  });
  if (!mounted) throw new Error('Le dossier de données n’est pas un point de montage actif.');
}

function readBackupCredentials(env = process.env) {
  const accessKeyId = env.ENTRAIDE_BACKUP_S3_ACCESS_KEY || '';
  const secretAccessKey = env.ENTRAIDE_BACKUP_S3_SECRET_KEY || '';
  if (!accessKeyId || !secretAccessKey || accessKeyId.length > 512 || secretAccessKey.length > 512 ||
      /[\s\r\n]/u.test(accessKeyId) || /[\s\r\n]/u.test(secretAccessKey)) {
    throw new Error('Les identifiants S3 de sauvegarde sont absents ou invalides.');
  }
  return { accessKeyId, secretAccessKey };
}

function readConfig(env = process.env) {
  const portValue = env.ENTRAIDE_PORT === undefined ? env.PORT : env.ENTRAIDE_PORT;
  const port = portValue === undefined ? 3100 : Number(portValue);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('ENTRAIDE_PORT ou PORT invalide.');
  const dataDir = path.resolve(__dirname, env.ENTRAIDE_DATA_DIR || 'data');
  const relative = path.relative(__dirname, dataDir);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('ENTRAIDE_DATA_DIR doit être un sous-dossier de cette application.');
  }
  if (env.ENTRAIDE_REQUIRE_MOUNT !== undefined && !['true', 'false'].includes(env.ENTRAIDE_REQUIRE_MOUNT)) {
    throw new Error('ENTRAIDE_REQUIRE_MOUNT doit valoir true ou false.');
  }
  if (env.ENTRAIDE_REQUIRE_MOUNT === 'true') verifyDataMount(dataDir);
  if (env.ENTRAIDE_MAINTENANCE !== undefined && !['true', 'false'].includes(env.ENTRAIDE_MAINTENANCE)) {
    throw new Error('ENTRAIDE_MAINTENANCE doit valoir true ou false.');
  }
  if (env.ENTRAIDE_RENDER_ORIGIN !== undefined && !['true', 'false'].includes(env.ENTRAIDE_RENDER_ORIGIN)) {
    throw new Error('ENTRAIDE_RENDER_ORIGIN doit valoir true ou false.');
  }
  if (env.ENTRAIDE_BACKUP_ENABLED !== undefined && !['true', 'false'].includes(env.ENTRAIDE_BACKUP_ENABLED)) {
    throw new Error('ENTRAIDE_BACKUP_ENABLED doit valoir true ou false.');
  }
  const backupCredentials = env.ENTRAIDE_BACKUP_ENABLED === 'true' ? readBackupCredentials(env) : null;
  const gatewaySecret = env.ENTRAIDE_GATEWAY_SECRET === undefined ? '' : env.ENTRAIDE_GATEWAY_SECRET;
  if (env.ENTRAIDE_GATEWAY_SECRET !== undefined &&
      (typeof gatewaySecret !== 'string' || !/^[a-f0-9]{64}$/u.test(gatewaySecret))) {
    throw new Error('ENTRAIDE_GATEWAY_SECRET doit contenir 64 caractères hexadécimaux minuscules.');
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
  let publicOrigin = origin('ENTRAIDE_PUBLIC_ORIGIN');
  if (!publicOrigin && env.ENTRAIDE_RENDER_ORIGIN === 'true') {
    if (env.RENDER !== 'true' || !env.RENDER_EXTERNAL_URL) {
      throw new Error('L’origine Render exige RENDER_EXTERNAL_URL sur Render.');
    }
    publicOrigin = origin('RENDER_EXTERNAL_URL');
    if (!publicOrigin.startsWith('https://')) throw new Error('L’origine Render exige HTTPS.');
  }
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
  if (env.RENDER === 'true' && !['127.0.0.1', 'localhost', '::1'].includes(host) &&
      env.ENTRAIDE_MAINTENANCE !== 'true') {
    throw new Error('Sur Render, la maintenance est obligatoire tant que les quotas derrière le proxy ne sont pas sécurisés.');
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
  return { host, port, dataDir, publicOrigin, allowedOrigin, pilotCity, promotionUrl, mailKey, mailFrom: normalizedMailFrom, requireVerifiedEmail, backupCredentials, gatewaySecret,
    maintenance: env.ENTRAIDE_MAINTENANCE === 'true',
    enabled: env.ENABLE_LOCAL_EXCHANGE === 'true' };
}

module.exports = { loadLocalEnvironment, readConfig, readBackupCredentials, verifyDataMount };
