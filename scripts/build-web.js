const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(root, '.env') });

const output = path.join(root, 'dist');
const download = 'app-generation-liaison.apk';
const downloadSource = path.join(root, 'downloads', download);
const bundle = 'app-generation-liaison.aab';
const bundleSource = path.join(root, 'downloads', bundle);
const buildAndroid = process.argv.includes('--android');
const buildIos = process.argv.includes('--ios');
const buildNative = buildAndroid || buildIos;
const apiUrl = (process.env.CAPACITOR_API_URL || '').replace(/\/+$/, '');
let nativeAndroidOrigin;
const pages = [
  'index.html',
  'discover-en.html',
  'presentation-senior.html',
  'presentation-proches.html',
  'presentation-intervenants.html',
  'presentation-residences.html',
  'aidant.html',
  'pro.html',
  'app-mobile.html',
  'maquette-carnet-sante.html',
  'simulation-louis-autonome.html',
  'aide-installation-android.html',
  'centre-aide.html',
  'reset-password.html',
  'admin.html',
  'demo-locale.html',
  'privacy-policy.html',
  'cgu.html',
  'cgv.html'
];
const audienceRoutes = {
  'presentation-senior.html': '/seniors',
  'presentation-proches.html': '/aidants-familiaux',
  'presentation-intervenants.html': '/intervenants-domicile',
  'presentation-residences.html': '/residences-seniors'
};

if (buildNative) {
  let endpoint;
  try {
    endpoint = new URL(apiUrl);
  } catch {
    console.error('CAPACITOR_API_URL must be a valid HTTPS URL to build a native app.');
    process.exit(1);
  }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) {
    console.error('CAPACITOR_API_URL must be a valid HTTPS URL to build a native app.');
    process.exit(1);
  }
  if (buildAndroid) {
    if (endpoint.pathname !== '/' || endpoint.href !== `${endpoint.origin}/`) {
      console.error('CAPACITOR_API_URL must be an HTTPS origin without a path, query or fragment for Android.');
      process.exit(1);
    }
    nativeAndroidOrigin = endpoint.origin;
  }
}

if (!buildNative) {
  for (const [label, source] of [['Android APK', downloadSource], ['Google Play app bundle', bundleSource]]) {
    if (!fs.existsSync(source)) {
      console.error(`${label} not found at ${path.relative(root, source)}.`);
      process.exit(1);
    }
  }
}

fs.mkdirSync(output, { recursive: true });
const nativeLocationConfig = path.join(output, 'lost-person-native.json');
if (buildAndroid) {
  fs.writeFileSync(nativeLocationConfig, JSON.stringify({ apiOrigin: nativeAndroidOrigin }));
} else {
  fs.rmSync(nativeLocationConfig, { force: true });
}

fs.copyFileSync(path.join(root, 'language.js'), path.join(output, 'language.js'));
for (const file of ['ads.txt', 'robots.txt', 'sitemap.xml', 'logo-generation-liaison.jpg', 'apple-touch-icon.png', 'pwa-icon-192.png', 'pwa-icon-512.png', 'pwa-icon-512-maskable.png', 'accessibility.css', 'accessibility-controls.js', 'presentation.css', 'help-bubbles.js', 'centre-aide.js', 'manifest.webmanifest', 'discovery-catalog.js', 'recipe-details.js', 'recipe-guide.js', 'lost-person-ui.js']) {
  fs.copyFileSync(path.join(root, file), path.join(output, file));
}
fs.copyFileSync(path.join(root, 'scripts', 'homepage-analytics.js'), path.join(output, 'homepage-analytics.js'));
fs.copyFileSync(path.join(root, 'scripts', 'homepage-install.js'), path.join(output, 'homepage-install.js'));
fs.copyFileSync(path.join(root, 'homepage-music.js'), path.join(output, 'homepage-music.js'));
fs.mkdirSync(path.join(output, 'homepage-audio'), { recursive: true });
fs.copyFileSync(
  path.join(root, 'marketing', 'musique-generation-liaison-note-aigue.mp3'),
  path.join(output, 'homepage-audio', 'musique-generation-liaison-note-aigue.mp3')
);
const homepageImages = ['famille.jpg', 'soins.jpg', 'coiffure.jpg', 'senior-portrait.jpg', 'accueil-residence.jpg', 'apercu-carnet.png', 'apercu-accueil-senior.png', 'apercu-espace-proche.png'];
fs.mkdirSync(path.join(output, 'homepage-images'), { recursive: true });
for (const image of homepageImages) {
  fs.copyFileSync(path.join(root, 'homepage-images', image), path.join(output, 'homepage-images', image));
}

fs.cpSync(path.join(root, 'riddle-images'), path.join(output, 'riddle-images'), { recursive: true });
fs.cpSync(path.join(root, 'recipe-images'), path.join(output, 'recipe-images'), { recursive: true });

for (const page of pages) {
  const sourcePath = path.join(root, page);
  let content = fs.readFileSync(sourcePath, 'utf8');

  if (page === 'index.html') {
    const stylesheet = '<link rel="stylesheet" href="/accessibility.css">';
    if (!content.includes(stylesheet)) {
      throw new Error('Homepage accessibility stylesheet reference is missing.');
    }
    const accessibilityCss = fs.readFileSync(path.join(root, 'accessibility.css'), 'utf8');
    content = content.replace(stylesheet, () => `<style>\n${accessibilityCss}\n</style>`);
  }

  if ((page === 'app-mobile.html' || page === 'reset-password.html') && apiUrl) {
    content = content.replace(
      'const SERVER_URL = window.APP_API_BASE_URL || window.location.origin;',
      `const SERVER_URL = ${JSON.stringify(apiUrl)};`
    );
  }

  if (!buildNative) {
    for (const [file, route] of Object.entries(audienceRoutes)) {
      content = content.replaceAll(`href="/${file}"`, `href="${route}"`);
    }
  }

  fs.writeFileSync(path.join(output, page), content);
}

const agendaOutput = path.join(output, 'evenements');
const agendaDocs = path.join(root, 'docs');
fs.mkdirSync(agendaOutput, { recursive: true });
let agendaPage = fs.readFileSync(path.join(agendaDocs, 'index.html'), 'utf8');
if (!buildNative) {
  const referrer = '<meta name="referrer" content="no-referrer">';
  if (agendaPage.split(referrer).length !== 2) {
    throw new Error('Public agenda referrer policy is missing or duplicated.');
  }
  agendaPage = agendaPage.replace(referrer, '<meta name="referrer" content="strict-origin">');
}
agendaPage = agendaPage.replace(
  /(href|src)="(consultation\.css|public\.js)(\?[^"]*)?"/g,
  '$1="/evenements/$2$3"'
);
fs.writeFileSync(path.join(agendaOutput, 'index.html'), agendaPage);
fs.copyFileSync(path.join(agendaDocs, 'consultation.css'), path.join(agendaOutput, 'consultation.css'));
fs.copyFileSync(path.join(agendaDocs, 'public.js'), path.join(agendaOutput, 'public.js'));

esbuild.buildSync({
  entryPoints: [path.join(root, 'scripts', 'urgent-call-client.js')],
  outfile: path.join(output, 'urgent-call-client.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020']
});
esbuild.buildSync({
  entryPoints: [path.join(root, 'scripts', 'push-client.js')],
  outfile: path.join(output, 'push-client.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020']
});
esbuild.buildSync({
  entryPoints: [path.join(root, 'scripts', 'geolocation-client.js')],
  outfile: path.join(output, 'geolocation-client.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020']
});
esbuild.buildSync({
  entryPoints: [path.join(root, 'scripts', 'qr-client.js')],
  outfile: path.join(output, 'qr-client.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020']
});
fs.copyFileSync(
  path.join(root, 'push-service-worker.js'),
  path.join(output, 'push-service-worker.js')
);

const destinationPath = path.join(output, download);
const bundleDestinationPath = path.join(output, bundle);
if (buildNative) {
  fs.rmSync(destinationPath, { force: true });
  fs.rmSync(bundleDestinationPath, { force: true });
} else {
  fs.copyFileSync(downloadSource, destinationPath);
  console.log(`Android APK copied to ${path.relative(root, destinationPath)}.`);
  fs.copyFileSync(bundleSource, bundleDestinationPath);
  console.log(`Google Play app bundle copied to ${path.relative(root, bundleDestinationPath)}.`);
}

console.log(`Web files copied to ${path.relative(root, output)}.`);
