class ApiError extends Error {
  constructor(status, code, message, retryAfter) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function fail(status, code, message, retryAfter) {
  throw new ApiError(status, code, message, retryAfter);
}

function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) {
    fail(400, 'invalid_input', 'Envoyez uniquement les champs JSON attendus.');
  }
  return value;
}

function text(value, max, field) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f<>]/u.test(value)) {
    fail(400, 'invalid_input', `Champ ${field} invalide (texte simple de 1 à ${max} caractères).`);
  }
  const clean = value.trim();
  if (/@|https?:|www\.|(?:\+?\d[\s().-]*){7,}|(?:\b\d{1,5}\s+(?:rue|avenue|boulevard|chemin|impasse)\b)/iu.test(clean)) {
    fail(400, 'private_data', 'Ne saisissez ni coordonnées personnelles, ni adresse précise, ni lien.');
  }
  return clean;
}

function uuid(value) {
  if (typeof value !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    fail(400, 'invalid_id', 'Identifiant invalide.');
  }
  return value.toLowerCase();
}

function normalizeCity(value) {
  return value.normalize('NFKC').toLocaleLowerCase('fr').replace(/\s+/gu, ' ').trim();
}

function offset(searchParams) {
  const values = searchParams.getAll('offset');
  if (!values.length) return 0;
  if (values.length !== 1 || !/^\d{1,6}$/u.test(values[0])) fail(400, 'invalid_input', 'offset invalide.');
  return Number(values[0]);
}

function email(value) {
  if (typeof value !== 'string' || value.trim().length > 254 ||
      !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(value.trim())) {
    fail(400, 'invalid_input', 'Email invalide.');
  }
  return value.trim().toLowerCase();
}

function password(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128 || !value.trim()) {
    fail(400, 'invalid_input', 'Le mot de passe doit comporter de 12 à 128 caractères.');
  }
  return value;
}

module.exports = { ApiError, fail, object, text, uuid, normalizeCity, offset, email, password };
