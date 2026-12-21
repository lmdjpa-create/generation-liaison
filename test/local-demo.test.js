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

test('local demo opens the fictional health-record mockup outside administration', {
  skip: !browserPath || process.env.LOCAL_DEMO_TEST !== 'true', timeout: 60000
}, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.page('http://127.0.0.1:3081/demo-locale.html', "document.readyState === 'complete'");
    await page.click('#open-health-preview');
    await page.wait("!document.getElementById('health-preview').hidden");
    assert.equal(await page.evaluate("location.pathname"), '/demo-locale.html');
    assert.equal(await page.evaluate("document.getElementById('demo-chooser').hidden"), true);
    assert.equal(await page.evaluate("document.activeElement.id"), 'health-preview-title');
    assert.match(await page.evaluate("document.getElementById('health-preview').textContent"), /Maquette fictive en lecture seule/);
    assert.equal(await page.evaluate("document.querySelectorAll('#health-preview input, #health-preview textarea, #health-preview form').length"), 0);
    assert.equal(await page.evaluate("document.querySelectorAll('#health-preview article').length"), 4);
    for (const width of [320, 1024]) {
      await page.viewport(width, 800);
      assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    }
    await page.click('#health-preview-back');
    assert.equal(await page.evaluate("document.getElementById('health-preview').hidden"), true);
    assert.equal(await page.evaluate("document.getElementById('demo-chooser').hidden"), false);
    assert.equal(await page.evaluate("document.activeElement.id"), 'open-health-preview');
  } finally {
    await browser.close();
  }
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
      assert.equal(await page.evaluate("document.querySelector('[id^=\"family-moments-\"]')"), null);
      await page.wait("!!document.getElementById('local-demo-banner') && !document.getElementById('local-demo-banner').hidden");
      if (role === 'guardian') {
        assert.equal(await page.evaluate('connectedUser.isLegalGuardian'), true);
        assert.equal(await page.evaluate('connectedUser.guardianVerificationStatus'), 'approved');
        for (const width of [320, 1024]) {
          await page.viewport(width, 800);
          assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-dashboard')).display"), 'block');
          assert.equal(await page.evaluate("document.getElementById('guardian-header').getBoundingClientRect().top < document.getElementById('aidant-today-card').getBoundingClientRect().top"), true);
          assert.equal(await page.evaluate("document.getElementById('aidant-today-card').getBoundingClientRect().bottom <= document.getElementById('guardian-profiles').getBoundingClientRect().top"), true);
          assert.equal(await page.evaluate("document.querySelector('#guardian-dashboard .establishment-actions')"), null);
          assert.equal(await page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
        }
        assert.equal(await page.evaluate("document.getElementById('guardian-profiles').hidden"), false);
        await page.wait("document.querySelectorAll('#guardian-summary-list article').length === 2");
        assert.equal(await page.evaluate("document.querySelectorAll('#guardian-summary-list article').length"), 2);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-today-card')).borderLeftColor"), 'rgb(40, 101, 142)');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-today-card')).borderLeftWidth"), '5px');
        assert.equal(await page.evaluate("document.getElementById('aidant-followed-person').getClientRects().length"), 0);
        assert.equal(await page.evaluate("document.getElementById('aidant-respite').getClientRects().length"), 0);
        assert.equal(await page.evaluate("document.getElementById('aidant-shared-shopping-card').getClientRects().length"), 0);
        assert.equal(await page.evaluate("document.getElementById('interests-onboarding-aidant').hidden"), true);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-album-card')).display"), 'none');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-journal-card')).display"), 'none');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('aidant-discovery-choice-card')).display"), 'none');
        assert.equal(await page.evaluate("document.getElementById('guardian-task-profile-field').hidden"), false);
        assert.equal(await page.evaluate("document.querySelectorAll('#guardian-profile-buttons button').length"), 3);
        await page.click('#guardian-profile-buttons button[data-profile-id=""]');
        assert.equal(await page.evaluate('activeSeniorProfileId'), '');
        assert.match(await page.evaluate("document.getElementById('guardian-selected-profile').textContent"), /2 personnes suivies/);
        assert.equal(await page.evaluate("document.getElementById('aidant-senior-content').getClientRects().length"), 0);
        const [firstProfile, secondProfile] = await page.evaluate("Array.from(document.querySelectorAll('#guardian-profile-buttons button')).map(button => button.dataset.profileId).filter(Boolean)");
        await page.click(`#guardian-profile-buttons button[data-profile-id="${secondProfile}"]`);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-page')).display"), 'block');
        await page.evaluate("document.getElementById('guardian-person-messages').open = true");
        await page.wait("document.getElementById('guardian-person-message-list').textContent && document.getElementById('guardian-person-message-list').textContent !== 'Chargement des messages…'");
        assert.doesNotMatch(await page.evaluate("document.getElementById('guardian-person-message-list').textContent"), /indisponible|Impossible/);
        assert.notEqual(await page.evaluate("document.getElementById('aidant-shared-shopping-card').getClientRects().length"), 0);
        await page.evaluate(`window.originalShoppingPlanningRequest = planningRequest;
          planningRequest = (url, options) => url === '/api/shopping-list/shared'
            ? Promise.resolve({ lists: [
                { ownerUserId: 'owner-1', seniorProfileId: ${JSON.stringify(firstProfile)}, ownerName: 'Première personne', content: 'Pain', revision: 1 },
                { ownerUserId: 'owner-2', seniorProfileId: ${JSON.stringify(secondProfile)}, ownerName: 'Deuxième personne', content: 'Lait', revision: 1 }
              ] })
            : window.originalShoppingPlanningRequest(url, options)`);
        await page.evaluate("document.getElementById('aidant-shared-shopping-details').open = true");
        await page.wait("document.getElementById('aidant-shared-shopping-lists').children.length === 2");
        assert.equal(await page.evaluate("[...document.querySelectorAll('#aidant-shared-shopping-lists article:not([hidden])')].every(card => card.dataset.seniorProfile === activeSeniorProfileId)"), true);
        assert.equal(await page.evaluate("document.querySelector('#aidant-shared-shopping-lists article:not([hidden]) textarea').value"), 'Lait');
        await page.evaluate("document.querySelector('#aidant-shared-shopping-lists article:not([hidden]) textarea').value = 'Brouillon conservé'");
        assert.equal(await page.evaluate("document.getElementById('guardian-person-name').textContent.includes(document.getElementById('aidant-senior-select').selectedOptions[0].text)"), true);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-name')).backgroundColor"), 'rgb(215, 238, 227)');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-name')).fontWeight"), '700');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-dashboard')).display"), 'none');
        assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('aidant-senior-content')).display"), 'none');
        assert.equal(await page.evaluate('activeSeniorProfileId'), secondProfile);
        assert.equal(await page.evaluate("document.getElementById('aidant-senior-select').value"), secondProfile);
        assert.equal(await page.evaluate("document.getElementById('guardian-selected-profile').textContent.includes(document.getElementById('aidant-senior-select').selectedOptions[0].text)"), true);
        assert.equal(await page.evaluate("document.querySelector('#guardian-profile-buttons button[aria-pressed=\"true\"]').dataset.profileId"), secondProfile);
        await page.click('#guardian-person-page .establishment-actions-buttons button:first-child');
        assert.equal(await page.evaluate("document.getElementById('screen-agenda').classList.contains('active')"), true);
        assert.equal(await page.evaluate("document.getElementById('agenda-senior-context').textContent.includes(document.getElementById('aidant-senior-select').selectedOptions[0].text)"), true);
        await page.evaluate("switchScreen('aidant')");
        await page.click('#guardian-person-page .establishment-actions-buttons button:nth-child(2)');
        await page.wait("document.getElementById('screen-messages').classList.contains('active')");
        assert.equal(await page.evaluate("document.getElementById('screen-messages').classList.contains('active')"), true);
        await page.wait("document.querySelector('#message-contact-aidant option:checked')?.dataset.seniorProfileId === activeSeniorProfileId");
        assert.equal(await page.evaluate("document.getElementById('message-contact-aidant').getClientRects().length"), 0);
        assert.equal(await page.evaluate("document.getElementById('safety-messages-details').getClientRects().length"), 0);
        await page.evaluate("switchScreen('aidant')");
        assert.equal(await page.evaluate("document.body.classList.contains('guardian-person-messaging')"), false);
        assert.notEqual(firstProfile, secondProfile);
        await page.click('#guardian-person-page button');
        assert.equal(await page.evaluate("document.getElementById('aidant-shared-shopping-card').getClientRects().length"), 0);
        assert.equal(await page.evaluate('activeSeniorProfileId'), '');
        await page.click(`#guardian-profile-buttons button[data-profile-id="${secondProfile}"]`);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-page')).display"), 'block',
          await page.evaluate("JSON.stringify({ activeSeniorProfileId, selected: document.getElementById('aidant-senior-select').value, submitDisabled: document.getElementById('aidant-task-submit').disabled, message: document.getElementById('toast').textContent })"));
        await page.click('#guardian-person-page button');
        await page.click(`#guardian-profile-buttons button[data-profile-id="${firstProfile}"]`);
        assert.equal(await page.evaluate('activeSeniorProfileId'), firstProfile);
        assert.equal(await page.evaluate("document.querySelector('#aidant-shared-shopping-lists article:not([hidden]) textarea').value"), 'Pain');
        assert.equal(await page.evaluate("document.getElementById('guardian-person-name').textContent.includes(document.getElementById('aidant-senior-select').selectedOptions[0].text)"), true);
        await page.evaluate("document.getElementById('aidant-tasks-details').open = true");
        await page.select('#guardian-task-profile', secondProfile);
        assert.equal(await page.evaluate('activeSeniorProfileId'), secondProfile);
        assert.equal(await page.evaluate("document.querySelector('#aidant-shared-shopping-lists article:not([hidden]) textarea').value"), 'Brouillon conservé');
        await page.evaluate("planningRequest = window.originalShoppingPlanningRequest; document.getElementById('aidant-shared-shopping-details').open = false");
        assert.equal(await page.evaluate("document.getElementById('aidant-tasks-details').open"), true);
        assert.equal(await page.evaluate("document.getElementById('aidant-tasks-person').textContent.includes(document.getElementById('aidant-senior-select').selectedOptions[0].text)"), true);
        assert.equal(await page.evaluate("document.querySelector('#guardian-profile-buttons button[aria-pressed=\"true\"]').dataset.profileId"), secondProfile);
        await page.evaluate("window.originalGuardianConfirm = window.confirm; window.confirm = () => false; document.getElementById('aidant-task-title').value = 'Brouillon'");
        await page.select('#guardian-task-profile', firstProfile);
        assert.equal(await page.evaluate('activeSeniorProfileId'), secondProfile);
        assert.equal(await page.evaluate("document.getElementById('guardian-task-profile').value"), secondProfile);
        assert.equal(await page.evaluate("document.getElementById('aidant-task-title').value"), 'Brouillon');
        await page.evaluate("window.confirm = window.originalGuardianConfirm; document.getElementById('aidant-task-title').value = ''");
        const title = `Tâche de démonstration ${Date.now()}`;
        await page.evaluate(`document.getElementById('aidant-task-title').value = ${JSON.stringify(title)}`);
        await page.evaluate("document.getElementById('aidant-tasks-form').requestSubmit()");
        await page.wait("document.getElementById('aidant-task-submit-status').textContent === 'Tâche ajoutée.'");
        const created = await page.evaluate(`(async () => (await planningRequest('/api/shared-tasks')).tasks.find(task => task.title === ${JSON.stringify(title)}))()`);
        assert.ok(created);
        await page.select('#guardian-task-profile', firstProfile);
        assert.equal(await page.evaluate(`(async () => (await planningRequest('/api/shared-tasks')).tasks.some(task => task.title === ${JSON.stringify(title)}))()`), false);
        await page.select('#guardian-task-profile', secondProfile);
        await page.evaluate(`planningRequest('/api/shared-tasks/${created.id}', { method: 'DELETE' })`);
        await page.select('#guardian-task-profile', firstProfile);
        await page.click('#guardian-person-page button');
        for (const [button, screen] of [['#nav-notifications', 'messages'], ['#nav-agenda', 'agenda'], ['#nav-settings', 'settings']]) {
          await page.click(button);
          assert.equal(await page.evaluate(`document.getElementById('screen-${screen}').classList.contains('active')`), true);
          await page.evaluate("switchScreen('aidant')");
        }
        await page.click('#aidant-shortcuts button[onclick="ouvrirGestionAssociations()"]');
        assert.equal(await page.evaluate("document.getElementById('aidant-links-details').open"), true);
        assert.equal(await page.evaluate("document.activeElement.id"), 'aidant-guardian-link-help');
        assert.equal(await page.evaluate("document.getElementById('guardian-removal-help').hidden"), false);
        assert.equal(await page.evaluate("!!document.querySelector('#screen-settings #guardian-removal-help')"), true);
        await page.wait("[...document.querySelectorAll('#aidant-link-management button')].some(button => button.textContent === 'Demander le retrait') || document.getElementById('aidant-link-management').textContent.includes('Demande de retrait transmise à l’administration.')");
      } else if (role === 'aidant') {
        assert.notEqual(await page.evaluate("document.getElementById('aidant-shared-shopping-card').getClientRects().length"), 0);
        assert.notEqual(await page.evaluate("document.getElementById('aidant-followed-person').getClientRects().length"), 0);
        assert.notEqual(await page.evaluate("document.getElementById('aidant-respite').getClientRects().length"), 0);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-page')).display"), 'none');
        await page.evaluate("ouvrirPagePersonneTuteur(activeSeniorProfileId)");
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-person-page')).display"), 'none');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-header')).display"), 'none');
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('guardian-dashboard')).display"), 'none');
        assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('aidant-album-card')).display"), 'none');
        assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('aidant-journal-card')).display"), 'none');
        assert.notEqual(await page.evaluate("getComputedStyle(document.getElementById('aidant-discovery-choice-card')).display"), 'none');
        assert.equal(await page.evaluate("document.getElementById('guardian-task-profile-field').hidden"), true);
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
