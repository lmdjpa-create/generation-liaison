const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const { createAuthService } = require('../auth');
const { createApplication } = require('../entraide-independante/server');
const { openStore } = require('../entraide-independante/store');
const { createApplication: createNetwork } = require('../reseau-independant/serveur');

test('federation remains unavailable and existing source/service identity boundaries stay isolated', async t => {
  const db = new PGlite();
  const query = async (sql, params) => {
    if (!params && sql.includes(';')) return (await db.exec(sql)).at(-1);
    return db.query(sql, params);
  };
  const pool = { query, async connect() { return { query, release() {} }; } };
  const sourceAuth = createAuthService(pool);
  const pg = require('pg');
  const originalPool = pg.Pool;
  const envKeys = ['DATABASE_URL', 'ADMIN_EMAILS', 'PLANNING_COORDINATOR_EMAILS'];
  const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  let sourceServer;
  const service = createApplication({
    config: { enabled: true, pilotCity: '', publicOrigin: '', allowedOrigin: '' },
    store: openStore({ memory: true })
  });
  const network = createNetwork({ memory: true });
  t.after(async () => {
    if (sourceServer) await new Promise(resolve => sourceServer.close(resolve));
    await service.close();
    await network.close();
    pg.Pool = originalPool;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
    await db.close();
  });
  await sourceAuth.ensureSchema();
  process.env.DATABASE_URL = 'postgresql://isolated.invalid/federation-boundary-test';
  process.env.ADMIN_EMAILS = 'source-admin@example.test';
  process.env.PLANNING_COORDINATOR_EMAILS = 'source-coordinator@example.test';
  pg.Pool = class { constructor() { return pool; } };
  const sourceApp = require('../server');
  sourceServer = sourceApp.listen(0, '127.0.0.1');
  service.server.listen(0, '127.0.0.1');
  network.server.listen(0, '127.0.0.1');
  await Promise.all([once(sourceServer, 'listening'), once(service.server, 'listening'), once(network.server, 'listening')]);
  const sourceBase = `http://127.0.0.1:${sourceServer.address().port}`;
  const serviceBase = `http://127.0.0.1:${service.server.address().port}`;
  const networkBase = `http://127.0.0.1:${network.server.address().port}`;
  async function request(base, route, token, method = 'GET', body) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (base === networkBase && method !== 'GET') headers.Origin = networkBase;
    const response = await fetch(base + route, { method, headers,
      body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    return { status: response.status, data: await response.json(), location: response.headers.get('Location') };
  }
  async function sourcePerson(role, withEmail) {
    const id = randomUUID();
    const seniorId = randomUUID();
    const token = randomBytes(32).toString('hex');
    const email = !withEmail ? null : role === 'senior' ? 'source-admin@example.test'
      : role === 'pro' ? 'source-coordinator@example.test' : `${role}-${randomUUID()}@example.test`;
    await query('INSERT INTO senior_profiles(id, name) VALUES ($1, $2)', [seniorId, 'Profil privé source']);
    await query(`INSERT INTO app_users
      (id, senior_id, name, email, role, verification_status, verification_reviewed_at, password_salt, password_hash)
      VALUES ($1, $2, $3, $4, $5, 'approved', CURRENT_TIMESTAMP, $6, $7)`,
    [id, seniorId, 'Nom privé source', email, role, '0'.repeat(32), '0'.repeat(128)]);
    await query(`INSERT INTO app_sessions(token_hash, user_id, expires_at)
      VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
    [createHash('sha256').update(token).digest('hex'), id]);
    return { id, seniorId, email, role, token };
  }
  const people = [];
  for (const role of ['senior', 'aidant', 'pro', 'establishment', 'staff']) {
    for (const withEmail of [true, false]) {
      await t.test(`${role}: source authentication ${withEmail ? 'with' : 'without'} email is not service authentication`, async () => {
        const person = await sourcePerson(role, withEmail);
        people.push(person);
        const me = await request(sourceBase, '/api/auth/me', person.token);
        assert.equal(me.status, 200);
        assert.equal(me.data.user.role, role);
        assert.equal(me.data.user.id, person.id);
        assert.equal(me.data.user.email, person.email);
        if (!withEmail) {
          assert.equal(me.data.user.isCoordinator, false);
          assert.equal(me.data.user.isAdmin, false);
        }
        if (withEmail && role === 'senior') assert.equal(me.data.user.isAdmin, true);
        if (withEmail && role === 'pro') assert.equal(me.data.user.isCoordinator, true);
        assert.equal((await request(serviceBase, '/api/auth/me', person.token)).status, 401);
        assert.equal((await request(serviceBase, '/api/admin/accounts', person.token)).status, 401);
        assert.equal((await request(networkBase, '/api/me', person.token)).status, 401);
        assert.equal((await request(networkBase, '/api/admin/posts', person.token)).status, 401);
        assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM accounts').get().count, 0);
        assert.equal(network.store.db.prepare('SELECT COUNT(*) AS count FROM accounts').get().count, 0);
      });
    }
  }
  await t.test('same-email local accounts and service administrators grant no source access or implicit participation', async () => {
    const source = people[0];
    const external = await service.auth.register({ email: source.email, password: 'Independent-boundary-password-123!' }, 'isolated-test');
    assert.notEqual(external.user.id, source.id);
    assert.equal(external.user.role, 'member');
    assert.equal(external.user.identitySource, 'local');
    assert.equal(external.user.participating, false);
    assert.equal((await request(sourceBase, '/api/auth/me', external.token)).status, 401);
    assert.equal((await request(sourceBase, '/api/admin/overview', external.token)).status, 401);
    assert.equal((await request(serviceBase, '/api/local-exchange', external.token, 'POST',
      { kind: 'don', title: 'Chaise', description: 'En bon état.', city: 'Lyon' })).data.code, 'participation_required');
    await service.auth.createAdmin('service-admin@example.test', 'Independent-admin-password-123!');
    const administrator = await service.auth.login({ email: 'service-admin@example.test', password: 'Independent-admin-password-123!' }, 'isolated-test');
    assert.equal((await request(sourceBase, '/api/admin/overview', administrator.token)).status, 401);
    const own = (await request(serviceBase, '/api/auth/me', external.token)).data;
    const serialized = JSON.stringify(own);
    for (const privateValue of ['Nom privé source', 'Profil privé source', source.id, source.seniorId, source.token]) {
      assert.equal(serialized.includes(privateValue), false);
    }
  });
  await t.test('same-email network account is independent until a trusted federation exists', async () => {
    const source = people[0];
    const signup = await request(networkBase, '/api/register', undefined, 'POST',
      { email: source.email, password: 'Independent-network-password-123!' });
    assert.equal(signup.status, 201);
    assert.equal(signup.data.user.role, 'member');
    assert.equal((await request(networkBase, '/api/me', source.token)).status, 401);
    assert.equal((await request(sourceBase, '/api/auth/me', signup.data.token)).status, 401);
    assert.equal((await request(networkBase, '/api/admin/posts', signup.data.token)).status, 403);
  });
  await t.test('mandatory source password changes remain enforced for every role and email mode', async () => {
    for (const person of people) {
      await query('UPDATE app_users SET admin_password_change_required = TRUE WHERE id = $1', [person.id]);
      const me = await request(sourceBase, '/api/auth/me', person.token);
      assert.equal(me.status, 200);
      assert.equal(me.data.user.passwordChangeRequired, true);
      const restricted = await request(sourceBase, '/api/messages/rewrite', person.token, 'POST', { message: 'Bonjour' });
      assert.equal(restricted.status, 403);
      assert.match(restricted.data.error, /mot de passe provisoire/iu);
      assert.equal((await request(serviceBase, '/api/auth/me', person.token)).status, 401);
      assert.equal((await request(networkBase, '/api/me', person.token)).status, 401);
    }
  });
  await t.test('expired/revoked source sessions and disabled accounts do not authenticate', async () => {
    async function freshSession(userId) {
      const token = randomBytes(32).toString('hex');
      await query(`INSERT INTO app_sessions(token_hash, user_id, expires_at)
        VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 day')`,
      [createHash('sha256').update(token).digest('hex'), userId]);
      return token;
    }
    for (const person of people) {
      await query("UPDATE app_sessions SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE user_id = $1", [person.id]);
      assert.equal(await sourceAuth.authenticate(person.token), null);
      assert.equal((await request(sourceBase, '/api/auth/me', person.token)).status, 401);
      assert.equal((await request(serviceBase, '/api/auth/me', person.token)).status, 401);
      assert.equal((await request(networkBase, '/api/me', person.token)).status, 401);
      const revoked = await freshSession(person.id);
      assert.equal((await request(sourceBase, '/api/auth/me', revoked)).status, 200);
      await sourceAuth.logout(revoked);
      assert.equal(await sourceAuth.authenticate(revoked), null);
      assert.equal((await request(sourceBase, '/api/auth/me', revoked)).status, 401);
      assert.equal((await request(serviceBase, '/api/auth/me', revoked)).status, 401);
      assert.equal((await request(networkBase, '/api/me', revoked)).status, 401);
      const inactive = await freshSession(person.id);
      assert.equal((await request(sourceBase, '/api/auth/me', inactive)).status, 200);
      await query('UPDATE app_users SET is_active = FALSE WHERE id = $1', [person.id]);
      assert.equal(await sourceAuth.authenticate(inactive), null);
      assert.equal((await request(sourceBase, '/api/auth/me', inactive)).status, 401);
      assert.equal((await request(serviceBase, '/api/auth/me', inactive)).status, 401);
      assert.equal((await request(networkBase, '/api/me', inactive)).status, 401);
    }
  });
  await t.test('unimplemented callbacks reject redirect/CSRF/replay attempts without creating a grant', async () => {
    const status = (await request(serviceBase, '/api/status')).data;
    assert.equal(status.federation.status, 'not_available');
    assert.equal(status.federation.direction, 'inbound-only');
    const before = service.store.db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count;
    const attacks = [
      '/api/auth/federation?redirect_uri=https%3A%2F%2Funconfigured.example.test',
      '/api/auth/federation/callback?code=fictitious-code&state=untrusted-state',
      '/api/auth/federation/callback?code=fictitious-code&state=untrusted-state'
    ];
    for (const route of attacks) {
      const response = await request(serviceBase, route);
      assert.equal(response.status, 404);
      assert.equal(response.location, null);
    }
    const forged = await request(serviceBase, '/api/auth/federation', undefined, 'POST',
      { issuer: 'https://unconfigured.example.test', code: 'fictitious-code', role: 'admin' });
    assert.equal(forged.status, 404);
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count, before);
    assert.equal(service.store.db.prepare('SELECT COUNT(*) AS count FROM participation').get().count, 0);
    assert.equal((await request(serviceBase, '/api/generation-liaison/accounts')).status, 404);
  });
  await t.test('network rejects unimplemented federation callbacks without creating sessions', async () => {
    const before = network.store.db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count;
    for (const route of [
      '/api/auth/federation?redirect_uri=https%3A%2F%2Funconfigured.example.test',
      '/api/auth/federation/callback?code=fictitious-code&state=untrusted-state',
      '/api/auth/federation/callback?code=fictitious-code&state=untrusted-state'
    ]) {
      const response = await request(networkBase, route);
      assert.equal(response.status, 404);
      assert.equal(response.location, null);
    }
    assert.equal(network.store.db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count, before);
  });
});
