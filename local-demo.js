'use strict';

function isLocalDemoEnvironment(env) {
  if (env.NODE_ENV !== 'test' || env.HDS_TEST_SYNTHETIC_DATA !== 'true') return false;
  try {
    const database = new URL(env.DATABASE_URL);
    return ['postgres:', 'postgresql:'].includes(database.protocol) &&
      ['db', 'localhost', '127.0.0.1', '[::1]'].includes(database.hostname) &&
      database.pathname === '/lia_test';
  } catch {
    return false;
  }
}

module.exports = { isLocalDemoEnvironment };
