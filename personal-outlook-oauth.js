const { ConfidentialClientApplication, CryptoProvider } = require('@azure/msal-node');

const scopes = ['openid', 'offline_access', 'https://graph.microsoft.com/Calendars.ReadWrite'];
const statePattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createPersonalOutlookOAuth({ clientId, clientSecret, redirectUri }) {
  if (typeof clientId !== 'string' ||
      !uuidPattern.test(clientId) ||
      typeof clientSecret !== 'string' || !clientSecret.trim() || typeof redirectUri !== 'string') {
    throw new TypeError('La connexion Outlook n’est pas correctement configurée.');
  }
  let redirect;
  try {
    redirect = new URL(redirectUri);
  } catch {
    throw new TypeError('L’adresse de retour Outlook est invalide.');
  }
  if (redirect.username || redirect.password || redirect.search || redirect.hash ||
      (redirect.protocol !== 'https:' &&
       !(redirect.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname)))) {
    throw new TypeError('L’adresse de retour Outlook est invalide.');
  }
  const config = {
    auth: { clientId, clientSecret, authority: 'https://login.microsoftonline.com/common' }
  };

  async function begin({ state, saveAttemptSecrets }) {
    if (typeof state !== 'string' || !statePattern.test(state) || typeof saveAttemptSecrets !== 'function') {
      throw new TypeError('La session et la sauvegarde de la demande Outlook sont obligatoires.');
    }
    const crypto = new CryptoProvider();
    const { verifier, challenge } = await crypto.generatePkceCodes();
    const nonce = crypto.createNewGuid();
    const client = new ConfidentialClientApplication(config);
    const authorizationUrl = await client.getAuthCodeUrl({
      scopes, redirectUri, state, nonce, codeChallenge: challenge, codeChallengeMethod: 'S256',
      prompt: 'select_account'
    });
    await saveAttemptSecrets({ verifier, nonce });
    return { authorizationUrl };
  }

  async function complete({ code, verifier, nonce, saveCredentials }) {
    if (typeof code !== 'string' || !code.trim() || code.length > 8192 ||
        typeof verifier !== 'string' || !verifierPattern.test(verifier) ||
        typeof nonce !== 'string' || !uuidPattern.test(nonce) ||
        typeof saveCredentials !== 'function') {
      throw new TypeError('La réponse et la sauvegarde de la connexion Outlook sont obligatoires.');
    }
    const client = new ConfidentialClientApplication(config);
    const result = await client.acquireTokenByCode({ code, codeVerifier: verifier, nonce, redirectUri, scopes });
    const homeAccountId = result?.account?.homeAccountId;
    const granted = Array.isArray(result?.scopes) ? result.scopes.map(scope =>
      typeof scope === 'string' ? scope.toLowerCase().replace(/^https:\/\/graph\.microsoft\.com\//, '') : ''
    ) : [];
    if (typeof homeAccountId !== 'string' || !homeAccountId.trim() ||
        !granted.includes('calendars.readwrite')) {
      throw new Error('Microsoft n’a pas confirmé le compte et les autorisations Outlook nécessaires.');
    }
    const cache = client.getTokenCache();
    const account = await cache.getAccountByHomeId(homeAccountId);
    const serializedCache = cache.serialize();
    if (!account || account.homeAccountId !== homeAccountId ||
        typeof serializedCache !== 'string' || !serializedCache || serializedCache === '{}') {
      throw new Error('Microsoft n’a pas confirmé le cache de connexion Outlook.');
    }
    await saveCredentials({ homeAccountId, serializedCache });
    return { homeAccountId };
  }

  return { begin, complete };
}

module.exports = { createPersonalOutlookOAuth };
