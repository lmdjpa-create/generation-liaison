'use strict';

const OPENAI_RESPONSES_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4.1-mini';
const SUPPORTED_PROVIDERS = new Set(['openai', 'openai-compatible', 'disabled']);

function configurationError(message) {
  const error = new Error(message);
  error.status = 503;
  return error;
}

function responseEndpoint(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw configurationError('L’adresse du fournisseur IA est invalide.');
  }

  const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
  if (!['https:', 'http:'].includes(url.protocol) ||
      (url.protocol === 'http:' && !loopbackHosts.has(url.hostname)) ||
      url.username || url.password || url.search || url.hash ||
      url.pathname.replace(/\/+$/, '').endsWith('/responses')) {
    throw configurationError('L’adresse du fournisseur IA doit être une URL HTTPS valide.');
  }

  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path}/responses`;
}

function getAiProviderConfig({ env = process.env, apiKey, model } = {}) {
  const provider = (env.AI_PROVIDER || 'openai').trim();
  if (!SUPPORTED_PROVIDERS.has(provider)) {
    throw configurationError('Le fournisseur IA configuré n’est pas pris en charge.');
  }
  if (provider === 'openai-compatible' && env.NODE_ENV === 'production') {
    throw configurationError('Le fournisseur IA personnalisé est bloqué en production tant que la notice de confidentialité et les consentements identifient OpenAI.');
  }
  if (provider === 'disabled') {
    return { provider, endpoint: null, apiKey: '', model: '', enabled: false };
  }

  const configuredBaseUrl = typeof env.AI_BASE_URL === 'string' ? env.AI_BASE_URL.trim() : '';
  let baseUrl;
  if (provider === 'openai') {
    if (configuredBaseUrl && configuredBaseUrl.replace(/\/+$/, '') !== OPENAI_RESPONSES_BASE_URL) {
      throw configurationError('Utilisez AI_PROVIDER=openai-compatible pour un fournisseur personnalisé.');
    }
    baseUrl = OPENAI_RESPONSES_BASE_URL;
  } else {
    baseUrl = configuredBaseUrl;
    if (!baseUrl) throw configurationError('AI_BASE_URL est requis pour le fournisseur IA compatible.');
  }

  const envApiKey = typeof env.AI_API_KEY === 'string' && env.AI_API_KEY
    ? env.AI_API_KEY
    : undefined;
  const selectedApiKey = envApiKey !== undefined
    ? envApiKey
    : apiKey !== undefined && apiKey !== ''
      ? apiKey
      : provider === 'openai'
        ? env.OPENAI_API_KEY || ''
        : '';
  if (typeof selectedApiKey !== 'string' ||
      (provider === 'openai'
        ? !/^[A-Za-z0-9._~+/-]+=*$/.test(selectedApiKey)
        : !selectedApiKey || selectedApiKey.length > 4096 || /[\r\n]/.test(selectedApiKey))) {
    throw configurationError('La clé du fournisseur IA est absente ou invalide.');
  }

  const configuredModel = typeof env.AI_MODEL === 'string' ? env.AI_MODEL.trim() : '';
  const suppliedModel = typeof model === 'string' ? model.trim() : '';
  if (provider === 'openai-compatible' && !configuredModel && !suppliedModel) {
    throw configurationError('AI_MODEL est requis pour le fournisseur IA compatible.');
  }
  const selectedModel = configuredModel || suppliedModel ||
    (provider === 'openai' && typeof env.OPENAI_MODEL === 'string' && env.OPENAI_MODEL.trim()) ||
    DEFAULT_MODEL;
  if (selectedModel.length > 200 || /[\r\n]/.test(selectedModel)) {
    throw configurationError('Le modèle IA configuré est invalide.');
  }

  return {
    provider,
    endpoint: responseEndpoint(baseUrl),
    apiKey: selectedApiKey,
    model: selectedModel,
    enabled: true
  };
}

function isAiProviderConfigured(env = process.env) {
  try {
    return getAiProviderConfig({ env }).enabled;
  } catch {
    return false;
  }
}

async function postResponses({ apiKey, model, body, timeoutMs = 20000 }) {
  const config = getAiProviderConfig({ apiKey, model });
  if (!config.enabled) {
    throw configurationError('Le fournisseur IA est désactivé.');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(config.endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ...body, model: config.model })
    });
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  getAiProviderConfig,
  isAiProviderConfigured,
  postResponses
};
