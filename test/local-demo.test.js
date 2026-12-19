'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { isLocalDemoEnvironment } = require('../local-demo');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

test('local demo marker is limited to the explicit isolated test configuration', () => {
  const env = { NODE_ENV: 'test', HDS_TEST_SYNTHETIC_DATA: 'true', DATABASE_URL: 'postgres://test:test@db/lia_test' };
  assert.equal(isLocalDemoEnvironment(env), true);
  for (const change of [
    { NODE_ENV: 'production' }, { HDS_TEST_SYNTHETIC_DATA: 'false' },
    { DATABASE_URL: 'postgres://test:test@remote.example/lia_test' },
    { DATABASE_URL: 'postgres://test:test@db/production' },
    { DATABASE_URL: 'https://db/lia_test' }, { DATABASE_URL: '' }
  ]) assert.equal(isLocalDemoEnvironment({ ...env, ...change }), false);
});

test('each local demo account opens the real role interface', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 120000
}, async () => {
  const origin = 'http://127.0.0.1:3081';
  const marker = await fetch(`${origin}/api/local-demo`);
  assert.equal(marker.status, 200);
  assert.deepEqual(await marker.json(), { localDemo: true });
  const roles = {
    senior: ['senior', 'screen-senior'],
    resident: ['senior', 'screen-senior'],
    aidant: ['aidant', 'screen-aidant'],
    guardian: ['aidant', 'screen-aidant'],
    pro: ['pro', 'screen-pro'],
    establishment: ['establishment', 'screen-establishment'],
    staff: ['staff', 'screen-staff']
  };
  const browser = await launchBrowser();
  try {
    for (const [role, [userRole, screen]] of Object.entries(roles)) {
      const page = await browser.page(`${origin}/demo-locale.html`, "document.readyState === 'complete'");
      await page.click(`[data-role="${role}"]`);
      await page.wait("location.pathname === '/app-mobile.html' && typeof connectedUser !== 'undefined' && !!connectedUser");
      assert.equal(await page.evaluate('connectedUser.role'), userRole, role);
      assert.equal(await page.evaluate("document.querySelector('.screen-container.active').id"), screen, role);
      await page.wait("!!document.getElementById('local-demo-banner') && !document.getElementById('local-demo-banner').hidden");
      if (role === 'guardian') {
        assert.equal(await page.evaluate('connectedUser.isLegalGuardian'), true);
        assert.equal(await page.evaluate('connectedUser.guardianVerificationStatus'), 'approved');
      }
      await page.close();
    }
    const admin = await browser.page(`${origin}/demo-locale.html`, "document.readyState === 'complete'");
    await admin.click('[data-role="admin"]');
    await admin.wait("location.pathname === '/admin.html' && !!document.getElementById('admin-view') && !document.getElementById('admin-view').hidden");
    assert.equal(await admin.evaluate("document.getElementById('admin-view').hidden"), false);
    await admin.wait("!!document.getElementById('local-demo-banner') && !document.getElementById('local-demo-banner').hidden");
    await admin.click('[data-target="demo"]');
    assert.equal(await admin.evaluate("document.querySelector('[data-section=\"demo\"]').hidden"), false);
    assert.equal(await admin.evaluate("document.querySelector('a[href=\"http://127.0.0.1:3081/demo-locale.html\"]').getAttribute('rel')"), 'noopener noreferrer');
    await admin.close();
  } finally {
    await browser.close();
  }
});
