const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

test('experimental Android transport is not exposed through the Capacitor bridge', () => {
  const root = path.join(__dirname, '..');
  for (const variant of ['debug', 'release']) {
    const registrar = fs.readFileSync(path.join(root, 'android', 'app', 'src', variant, 'java', 'com', 'generationliaison', 'app', 'LostPersonBuildPlugins.java'), 'utf8');
    assert.doesNotMatch(registrar, /registerPlugin\s*\(\s*LostPersonDebugTransport(?:Plugin)?\.class/);
  }
  const client = fs.readFileSync(path.join(root, 'scripts', 'geolocation-client.js'), 'utf8');
  assert.doesNotMatch(client, /registerPlugin\s*\(\s*['"]LostPersonDebugTransport['"]/);
  const transport = fs.readFileSync(path.join(root, 'android', 'app', 'src', 'debug', 'java', 'com', 'generationliaison', 'app', 'LostPersonDebugTransport.java'), 'utf8');
  assert.doesNotMatch(transport, /@CapacitorPlugin|@PluginMethod|PluginCall/);
});

test('web builds require current downloads and native assets omit downloadable builds', () => {
  const root = path.join(__dirname, '..');
  const fixture = fs.mkdtempSync(path.join(root, 'node_modules', '.android-assets-test-'));
  try {
    for (const entry of [
      'index.html', 'discover-en.html', 'aidant.html', 'pro.html', 'app-mobile.html', 'aide-installation-android.html', 'centre-aide.html', 'centre-aide.js', 'demo-locale.html',
      'simulation-louis-autonome.html', 'maquette-carnet-sante.html',
      'presentation-senior.html', 'presentation-proches.html', 'presentation-intervenants.html', 'presentation-residences.html', 'presentation.css',
      'reset-password.html', 'admin.html', 'privacy-policy.html', 'cgu.html', 'cgv.html',
      'language.js', 'discovery-catalog.js', 'recipe-details.js', 'recipe-guide.js', 'manifest.webmanifest', 'ads.txt', 'robots.txt', 'sitemap.xml', 'logo-generation-liaison.jpg', 'apple-touch-icon.png', 'pwa-icon-192.png', 'pwa-icon-512.png', 'pwa-icon-512-maskable.png', 'accessibility.css', 'accessibility-controls.js', 'help-bubbles.js',
      'homepage-music.js', 'lost-person-ui.js',
      'homepage-images', 'riddle-images', 'recipe-images', 'push-service-worker.js', 'scripts', 'docs'
    ]) {
      fs.cpSync(path.join(root, entry), path.join(fixture, entry), { recursive: true });
    }
    fs.mkdirSync(path.join(fixture, 'marketing'));
    fs.copyFileSync(path.join(root, 'marketing', 'musique-generation-liaison-note-aigue.mp3'), path.join(fixture, 'marketing', 'musique-generation-liaison-note-aigue.mp3'));
    fs.mkdirSync(path.join(fixture, 'downloads'));
    for (const file of ['app-generation-liaison.apk', 'app-generation-liaison.aab']) {
      fs.writeFileSync(path.join(fixture, 'downloads', file), 'previous release');
    }
    const build = (args, apiUrl = 'https://generation-liaison.onrender.com') => spawnSync(process.execPath, [path.join(fixture, 'scripts', 'build-web.js'), ...args], {
      cwd: fixture, encoding: 'utf8',
      env: { ...process.env, CAPACITOR_API_URL: apiUrl }
    });
    for (const invalid of ['https://example.test/api', 'https://example.test?test=1', 'https://example.test#fragment',
      'https://example.test?', 'https://example.test#']) {
      const result = build(['--android'], invalid);
      assert.notEqual(result.status, 0, invalid);
      assert.match(result.stderr, /HTTPS origin without a path, query or fragment/);
      assert.equal(fs.existsSync(path.join(fixture, 'dist')), false);
    }
    const web = build([]);
    assert.equal(web.status, 0, web.stderr);
    const musicFile = 'musique-generation-liaison-note-aigue.mp3';
    const assertMusic = () => {
      assert.deepEqual(fs.readFileSync(path.join(fixture, 'dist', 'homepage-audio', musicFile)),
        fs.readFileSync(path.join(root, 'marketing', musicFile)));
      assert.deepEqual(fs.readdirSync(path.join(fixture, 'dist', 'homepage-audio')), [musicFile]);
      assert.deepEqual(fs.readFileSync(path.join(fixture, 'dist', 'homepage-music.js')),
        fs.readFileSync(path.join(root, 'homepage-music.js')));
      assert.equal(fs.existsSync(path.join(fixture, 'dist', 'marketing')), false);
    };
    const assertRecipes = () => {
      for (const file of ['recipe-details.js', 'recipe-guide.js']) {
        assert.deepEqual(fs.readFileSync(path.join(fixture, 'dist', file)), fs.readFileSync(path.join(root, file)));
      }
      const images = fs.readdirSync(path.join(root, 'recipe-images')).sort();
      assert.equal(images.length, 50);
      assert.deepEqual(fs.readdirSync(path.join(fixture, 'dist', 'recipe-images')).sort(), images);
      for (const image of images) {
        assert.deepEqual(fs.readFileSync(path.join(fixture, 'dist', 'recipe-images', image)),
          fs.readFileSync(path.join(root, 'recipe-images', image)));
      }
    };
    assertMusic();
    assertRecipes();
    assert.deepEqual(fs.readFileSync(path.join(fixture, 'dist', 'lost-person-ui.js')),
      fs.readFileSync(path.join(root, 'lost-person-ui.js')));
    const audienceRoutes = {
      'presentation-senior.html': '/seniors',
      'presentation-proches.html': '/aidants-familiaux',
      'presentation-intervenants.html': '/intervenants-domicile',
      'presentation-residences.html': '/residences-seniors'
    };
    const linkedPages = ['index.html', 'centre-aide.html', ...Object.keys(audienceRoutes)];
    const assertAudienceLinks = native => {
      for (const page of linkedPages) {
        const source = fs.readFileSync(path.join(root, page), 'utf8');
        const built = fs.readFileSync(path.join(fixture, 'dist', page), 'utf8');
        for (const [file, route] of Object.entries(audienceRoutes)) {
          if (!source.includes(`href="/${file}"`)) continue;
          assert.ok(built.includes(`href="${native ? `/${file}` : route}"`), `${page}: missing ${file} link`);
          if (!native) assert.ok(!built.includes(`href="/${file}"`), `${page}: noncanonical ${file} link`);
        }
      }
    };
    assertAudienceLinks(false);
    assert.equal(fs.existsSync(path.join(fixture, 'dist', 'manifest.webmanifest')), true);
    for (const icon of ['apple-touch-icon.png', 'pwa-icon-192.png', 'pwa-icon-512.png', 'pwa-icon-512-maskable.png']) {
      assert.equal(fs.existsSync(path.join(fixture, 'dist', icon)), true, `${icon} was not copied to the web build`);
    }
    assert.equal(fs.readFileSync(path.join(fixture, 'dist', 'ads.txt'), 'utf8'),
      fs.readFileSync(path.join(root, 'ads.txt'), 'utf8'));
    const webAgenda = fs.readFileSync(path.join(fixture, 'dist', 'evenements', 'index.html'), 'utf8');
    assert.match(webAgenda, /<meta name="referrer" content="strict-origin">/);
    assert.match(webAgenda, /<a href="https:\/\/generation-liaison\.fr\/privacy-policy\.html">Politique de confidentialité<\/a>/);
    for (const file of ['centre-aide.html', 'centre-aide.js']) {
      assert.equal(fs.existsSync(path.join(fixture, 'dist', file)), true);
    }
    for (const file of ['presentation-senior.html', 'presentation-proches.html', 'presentation-intervenants.html', 'presentation-residences.html', 'presentation.css']) {
      assert.equal(fs.existsSync(path.join(fixture, 'dist', file)), true);
    }
    for (const file of ['senior-portrait.jpg', 'accueil-residence.jpg']) {
      assert.equal(fs.existsSync(path.join(fixture, 'dist', 'homepage-images', file)), true);
    }
    for (const file of ['app-generation-liaison.apk', 'app-generation-liaison.aab']) {
      assert.equal(fs.existsSync(path.join(fixture, 'dist', file)), true);
    }
    const apk = path.join(fixture, 'downloads', 'app-generation-liaison.apk');
    const publicApk = path.join(fixture, 'dist', 'app-generation-liaison.apk');
    fs.renameSync(apk, `${apk}.backup`);
    fs.writeFileSync(publicApk, 'old release');
    const missingApk = build([]);
    assert.notEqual(missingApk.status, 0);
    assert.match(missingApk.stderr, /Android APK not found/);
    assert.equal(fs.readFileSync(publicApk, 'utf8'), 'old release');
    const android = build(['--android']);
    assert.equal(android.status, 0, android.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fixture, 'dist', 'lost-person-native.json'), 'utf8')), {
      apiOrigin: 'https://generation-liaison.onrender.com'
    });
    assertMusic();
    assertRecipes();
    assertAudienceLinks(true);
    const androidAgenda = fs.readFileSync(path.join(fixture, 'dist', 'evenements', 'index.html'), 'utf8');
    assert.match(androidAgenda, /<meta name="referrer" content="no-referrer">/);
    assert.match(androidAgenda, /<a href="https:\/\/generation-liaison\.fr\/privacy-policy\.html">Politique de confidentialité<\/a>/);
    fs.renameSync(`${apk}.backup`, apk);
    const bundle = path.join(fixture, 'downloads', 'app-generation-liaison.aab');
    fs.renameSync(bundle, `${bundle}.backup`);
    const missingBundle = build([]);
    assert.notEqual(missingBundle.status, 0);
    assert.match(missingBundle.stderr, /Google Play app bundle not found/);
    fs.renameSync(`${bundle}.backup`, bundle);
    for (const file of ['app-generation-liaison.apk', 'app-generation-liaison.aab']) {
      assert.equal(fs.existsSync(path.join(fixture, 'dist', file)), false);
    }
    assert.match(fs.readFileSync(path.join(fixture, 'dist', 'app-mobile.html'), 'utf8'), /generation-liaison\.onrender\.com/);
    const ios = build(['--ios']);
    assert.equal(ios.status, 0, ios.stderr);
    assert.equal(fs.existsSync(path.join(fixture, 'dist', 'lost-person-native.json')), false);
    assertMusic();
    assertRecipes();
    assertAudienceLinks(true);
    const iosAgenda = fs.readFileSync(path.join(fixture, 'dist', 'evenements', 'index.html'), 'utf8');
    assert.match(iosAgenda, /<meta name="referrer" content="no-referrer">/);
    assert.match(iosAgenda, /<a href="https:\/\/generation-liaison\.fr\/privacy-policy\.html">Politique de confidentialité<\/a>/);
    for (const file of ['app-generation-liaison.apk', 'app-generation-liaison.aab']) {
      assert.equal(fs.existsSync(path.join(fixture, 'dist', file)), false);
    }
    const publicPath = path.join(fixture, 'ios', 'App', 'App', 'public');
    fs.cpSync(path.join(fixture, 'dist'), publicPath, { recursive: true });
    const entry = spawnSync(process.execPath, [path.join(fixture, 'scripts', 'prepare-ios-entry.js')], {
      cwd: fixture, encoding: 'utf8'
    });
    assert.equal(entry.status, 0, entry.stderr);
    const iosEntry = fs.readFileSync(path.join(publicPath, 'index.html'), 'utf8');
    assert.match(iosEntry, /const SERVER_URL = "https:\/\/generation-liaison\.onrender\.com";/);
    assert.match(iosEntry, /id="auth-box"/);
    const normalizedAndroid = build(['--android'], 'https://GENERATION-LIAISON.ONRENDER.COM:443/');
    assert.equal(normalizedAndroid.status, 0, normalizedAndroid.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fixture, 'dist', 'lost-person-native.json'), 'utf8')), {
      apiOrigin: 'https://generation-liaison.onrender.com'
    });
    const invalidIos = spawnSync(process.execPath, [path.join(fixture, 'scripts', 'build-web.js'), '--ios'], {
      cwd: fixture, encoding: 'utf8', env: { ...process.env, CAPACITOR_API_URL: 'http://example.test' }
    });
    assert.notEqual(invalidIos.status, 0);
    assert.match(invalidIos.stderr, /CAPACITOR_API_URL must be a valid HTTPS URL/);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
