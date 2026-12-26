const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const mobileSource = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
const privacySource = fs.readFileSync(path.join(__dirname, '..', 'privacy-policy.html'), 'utf8');
const salesTerms = fs.readFileSync(path.join(__dirname, '..', 'cgv.html'), 'utf8');

test('homepage provides passive AdSense site verification without loading ads', () => {
  const head = source.slice(source.indexOf('<head>'), source.indexOf('</head>'));
  assert.match(head, /<meta name="google-adsense-account" content="ca-pub-0597328941133117"\s*\/>/);
  assert.doesNotMatch(source, /googlesyndication\.com|adsbygoogle/);
});

test('future paid offers are clearly distinguished from available services', () => {
  const start = source.indexOf('<summary>Offres et paiements : ce qui est prévu</summary>');
  assert.ok(start >= 0);
  const offers = source.slice(start, source.indexOf('</details>', start));
  const tabletPricingWarning = 'Ces prix sont indicatifs et à confirmer par devis et selon disponibilité. Premium n’est pas encore disponible. Indiquer votre intérêt ne constitue ni une commande, ni un paiement, ni un engagement.';
  const tabletInterestNotice = `${tabletPricingWarning} L’administration autorisée peut consulter votre réponse et votre adresse.`;
  assert.ok(source.includes(tabletPricingWarning));
  assert.ok(mobileSource.includes(tabletPricingWarning));
  assert.ok(salesTerms.includes(tabletPricingWarning));
  assert.match(offers, /Aucun paiement ni abonnement payant en ligne n’est actuellement activé/);
  assert.match(offers, /PayPal et Stripe pour le paiement par carte sont prévus, mais ne sont pas encore configurés/);
  assert.match(offers, /carnet de soins Premium est envisagé à 9,90 € TTC par mois, mais n’est pas disponible/);
  assert.match(offers, /carnet actuel ne doit pas contenir de données de santé/);
  assert.match(offers, /Indiquer votre intérêt ne constitue ni une commande, ni un paiement, ni un engagement/);
  assert.match(offers, /leurs tarifs et modalités restent à préciser/);
  assert.match(offers, /<h3>Feuille de route des offres<\/h3>/);
  assert.match(offers, /Aucune date de lancement n’est confirmée/);
  assert.match(offers, /Paiements : configurer et vérifier les moyens de paiement, la facturation et la résiliation/);
  assert.match(offers, /Carnet de soins : définir les fonctions[\s\S]*Aucune certification HDS n’est revendiquée/);
  assert.match(offers, /Tablettes : confirmer les prix et les conditions de livraison/);
  const louisOffer = 'Une option payante Lia pour les professionnels de santé est à l’étude, par exemple pour signaler une allergie médicamenteuse possible. Cette fonction n’existe pas encore ; sa faisabilité, sa sécurité et son statut réglementaire doivent être évalués avec des professionnels avant toute mise en service. Son prix n’est pas défini. Ne saisissez aucune donnée de patient.';
  assert.ok(offers.includes(louisOffer));
  assert.ok(mobileSource.includes(louisOffer));
  assert.match(offers, /href="\/cgv\.html"/);
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  assert.match(window.generationLiaisonTranslate(louisOffer), /does not yet exist/);
  assert.notEqual(window.generationLiaisonTranslate(tabletInterestNotice), tabletInterestNotice);
  for (const text of [
    'Offres et paiements : ce qui est prévu',
    'Feuille de route des offres',
    'Aucune date de lancement n’est confirmée pour ces projets. Les étapes ci-dessous ne constituent pas une promesse de disponibilité.',
    'Paiements : configurer et vérifier les moyens de paiement, la facturation et la résiliation avant toute souscription en ligne.',
    'Carnet de soins : définir les fonctions et vérifier les exigences de sécurité, de protection des données de santé et d’hébergement HDS avant tout lancement. Aucune certification HDS n’est revendiquée.',
    'Tablettes : confirmer les prix et les conditions de livraison avant toute commande.',
    'Des informations claires avant toute souscription',
    'Aucun paiement ni abonnement payant en ligne n’est actuellement activé. Les projets ci-dessous ne constituent ni une commande ni un engagement.',
    'Les comptes senior et proches sont actuellement gratuits.',
    'PayPal et Stripe pour le paiement par carte sont prévus, mais ne sont pas encore configurés.',
    'Un futur carnet de soins Premium est envisagé à 9,90 € TTC par mois, mais n’est pas disponible. Ses fonctions et ses conditions restent à définir. Le carnet actuel ne doit pas contenir de données de santé.',
    tabletPricingWarning,
    'Les prestations à domicile sont réalisées par les intervenants ; leurs tarifs et modalités restent à préciser. Aucun paiement n’est prélevé par l’application.',
    'Avant toute offre payante, le prix total, les conditions de paiement et de résiliation seront précisés.'
  ]) assert.notEqual(window.generationLiaisonTranslate(text), text);
});

test('homepage and mobile app expose a visible skip-to-content link', () => {
  assert.match(source, /<a class="skip-link" href="#main-content">Aller au contenu principal<\/a>/);
  assert.match(source, /<main class="landing" id="main-content" tabindex="-1">/);
  assert.match(source, /\.skip-link:focus\s*\{\s*transform: translateY\(0\)/);
  assert.match(mobileSource, /class="skip-link" href="#screen-senior" onclick="allerAuContenu\(event\)"/);
  assert.match(mobileSource, /id="screen-senior" class="screen-container active"/);
  assert.match(mobileSource, /function allerAuContenu\(event\)/);
});

test('presentation pages let keyboard users skip the navigation in both languages', () => {
  const styles = fs.readFileSync(path.join(__dirname, '..', 'presentation.css'), 'utf8');
  assert.match(styles, /\.presentation-skip:focus\s*\{\s*transform: translateY\(0\)/);
  for (const audience of ['senior', 'proches', 'intervenants', 'residences']) {
    const page = fs.readFileSync(path.join(__dirname, '..', `presentation-${audience}.html`), 'utf8');
    assert.match(page, /<a class="presentation-skip" href="#presentation-main">Aller au contenu principal<\/a>/);
    assert.match(page, /<section class="presentation-hero" id="presentation-main" tabindex="-1">/);
    assert.ok(page.indexOf('class="presentation-skip"') < page.indexOf('<nav class="presentation-nav"'));
  }
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  assert.equal(window.generationLiaisonTranslate('Aller au contenu principal'), 'Skip to main content');
});

test('homepage emergency numbers are direct telephone links', () => {
  assert.equal((source.match(/href="tel:15"/g) || []).length >= 3, true);
  assert.equal((source.match(/href="tel:112"/g) || []).length >= 3, true);
});

test('homepage links to the separate public Mon espace santé service', () => {
  const safetyNotice = source.match(/<p class="audience-safety">([\s\S]*?)<\/p>/)?.[0];
  assert.ok(safetyNotice);
  assert.match(safetyNotice, /Génération Liaison ne remplace ni un dossier médical/);
  assert.match(safetyNotice, /<a href="https:\/\/www\.monespacesante\.fr\/">Mon espace santé<\/a>/);
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  assert.equal(
    window.generationLiaisonTranslate('Pour vos documents de santé, rendez-vous sur le service public'),
    'For your health documents, visit the public service'
  );
});

test('homepage introduces the service and offers clear entry points in both languages', () => {
  const header = source.slice(source.indexOf('<header class="audience-header">'), source.indexOf('</header>'));
  assert.match(header, /<a class="landing-login" href="\/app-mobile\.html#inscription">Créer un espace gratuitement<\/a>/);
  assert.match(header, /<a class="audience-existing" href="\/app-mobile\.html#login-heading">J’ai déjà un compte<\/a>/);
  assert.match(header, /J’ai déjà un compte<\/a>\s*<a class="audience-existing" href="\/app-generation-liaison\.apk" download>Télécharger l’application Android<\/a>/);
  assert.match(mobileSource, /<form id="login-section"[\s\S]*?<h2 id="login-heading"[\s\S]*?id="auth-email"[\s\S]*?id="auth-password"/);
  assert.match(source, /<h2 id="audience-guide-title">/);
  assert.match(source, /\.audience-header-actions a:focus-visible/);
  assert.match(source, /\.audience-header-actions \{ flex-direction: column; \}/);
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  for (const [fr, en] of [
    ['Carnet et messages partagés', 'Shared journal and messages'],
    ['Rendez-vous et tâches', 'Appointments and tasks'],
    ['Des jeux gratuits pour les seniors', 'Free games for older adults'],
    ['J’ai déjà un compte', 'I already have an account'],
    ['Télécharger l’application Android', 'Download the Android app']
  ]) {
    assert.ok(header.includes(fr));
    assert.equal(window.generationLiaisonTranslate(fr), en);
  }
});

test('homepage guides each audience and offers optional fictional everyday examples', () => {
  const purpose = 'Génération Liaison est un site et une application qui aident les seniors, les personnes accompagnées, leurs proches aidants et les intervenants à partager des nouvelles et organiser le quotidien.';
  assert.ok(source.includes(`<p class="audience-purpose">${purpose}</p>`));
  const nav = source.slice(source.indexOf('<nav class="audience-guide"'), source.indexOf('</nav>', source.indexOf('<nav class="audience-guide"')));
  for (const id of ['espace-senior', 'espace-aidant', 'espace-pro', 'espace-etablissement', 'espace-soignant']) {
    assert.ok(nav.includes(`href="#${id}"`));
    assert.equal((source.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1);
  }
  const start = source.indexOf('<details class="home-examples">');
  assert.ok(start > source.indexOf('</nav>', source.indexOf('<nav class="audience-guide"')));
  const preview = source.slice(start, source.indexOf('</details>', start));
  assert.match(preview, /Ces exemples sont fictifs/);
  assert.match(preview, /autorisations de chacun/);
  for (const text of ['Un message', 'Un rendez-vous', 'Le lien au quotidien']) assert.ok(preview.includes(`<h3>${text}</h3>`));
  assert.match(source, /\.audience-guide-links a \{[\s\S]*?min-height: 56px/);
  assert.match(source, /\.home-example-grid \{[^}]*auto-fit/);
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  for (const text of [
    purpose, 'Voir des exemples du quotidien',
    'Ces exemples sont fictifs. Les informations visibles dépendent des autorisations de chacun.',
    'Un message', 'Un rendez-vous',
    'Un proche écrit : « Bonjour, je passerai te voir demain. »',
    'Une visite confirmée apparaît dans l’agenda des personnes autorisées.',
    'Un intervenant partage une nouvelle du quotidien avec les personnes autorisées.'
  ]) assert.notEqual(window.generationLiaisonTranslate(text), text);
});

test('homepage offers every audience a photo, sign-in link and detailed information', () => {
  const header = source.slice(source.indexOf('<header class="audience-header">'), source.indexOf('</header>'));
  assert.match(header, /<img src="\/logo-generation-liaison\.jpg"/);
  assert.match(header, /<span>Génération<br>Liaison<\/span>/);
  const cards = source.slice(source.indexOf('<section class="audience-list"'), source.indexOf('<p class="audience-safety">'));
  const articles = [...cards.matchAll(/<article class="audience-card">([\s\S]*?)<\/article>/g)];
  assert.equal(articles.length, 5);
  const images = articles.map(([, card]) => card.match(/<img src="\/homepage-images\/([^"]+)"/)?.[1]);
  assert.equal(new Set(images).size, 5);
  for (const image of images) assert.ok(image && fs.existsSync(path.join(__dirname, '..', 'homepage-images', image)));
  for (const [index, [title, role]] of [
    ['Senior et personne accompagnée', 'senior'], ['Proches et aidants', 'aidant'],
    ['Professionnels et intervenants', 'pro'], ['Entreprises et résidences', 'establishment'],
    ['Soignants en établissement', 'staff']
  ].entries()) {
    const card = articles[index][1];
    assert.ok(card.includes(`<h2 id="audience-${role}-title">${title}</h2>`));
    assert.match(card, /<img src="\/homepage-images\/[^"]+"[^>]*alt="[^"]+"/);
    assert.ok(card.includes(`<a id="login-${role}" class="landing-login" href="/app-mobile.html?profil=${role}" aria-labelledby="login-${role} audience-${role}-title">Se connecter</a>`));
    assert.ok(card.includes(`<summary id="info-${role}" aria-labelledby="info-${role} audience-${role}-title">Informations</summary>`));
    assert.match(card, new RegExp(`<a id="presentation-${role}" href="/presentation-[^"]+\\.html" aria-labelledby="presentation-${role} audience-${role}-title">Découvrir la présentation</a>`));
  }
  assert.match(source, /\.audience-card:nth-child\(odd\) img \{ order: 2; \}/);
  assert.match(source, /\.audience-card img \{[^}]*width: 100%;[^}]*height: auto;[^}]*aspect-ratio: 4 \/ 3;[^}]*object-fit: cover;/);
  assert.match(source, /@media \(max-width: 700px\) \{\s*\.audience-card \{ grid-template-columns: 1fr; \}/);
  assert.match(source, /\.audience-card img \{ width: min\(100%, 462px\); aspect-ratio: 16 \/ 9; justify-self: center; \}/);
  assert.match(source, /<details class="landing-more">\s*<summary>Toutes les informations sur Génération Liaison<\/summary>/);
});

test('homepage headings and disclosure titles are centered without displacing their controls', () => {
  assert.match(source, /\.landing :is\(h1, h2, h3, h4, h5, h6, summary, \.journal-preview-title\) \{ text-align: center; \}/);
  assert.match(source, /\.info-card summary, \.landing-disclosure > summary \{[\s\S]*?justify-content: center;[\s\S]*?padding-left: 36px;[\s\S]*?padding-right: 36px;/);
  assert.match(source, /\.info-card summary::after, \.landing-disclosure > summary::after \{[\s\S]*?position: absolute;[\s\S]*?right: 12px;/);
});

test('each audience has a linked, accessible presentation with closed explanations', () => {
  const pages = ['senior', 'proches', 'intervenants', 'residences'];
  for (const audience of pages) {
    const file = `presentation-${audience}.html`;
    const page = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.ok(source.includes(`href="/${file}"`), `Missing homepage link for ${audience}`);
    assert.match(page, /<html lang="fr">/);
    assert.match(page, /<h1>/);
    assert.match(page, /href="\/app-mobile\.html\?profil=(?:senior|aidant|pro|establishment)#inscription"/);
    assert.match(page, /href="\/presentation\.css"/);
    assert.match(page, /src="\/help-bubbles\.js"/);
    assert.equal((page.match(/<details data-close-on-mouse-leave>/g)     || []).length, audience === 'residences' ? 4 : 3);
    assert.doesNotMatch(page, /<details[^>]*\bopen\b/);
    assert.match(page, /href="tel:15">15<\/a> ou le <a href="tel:112">112<\/a>/);
    for (const other of pages.filter(item => item !== audience)) {
      assert.ok(page.includes(`href="/presentation-${other}.html"`));
    }
  }
  const residence = fs.readFileSync(path.join(__dirname, '..', 'presentation-residences.html'), 'utf8');
  assert.match(residence, /direction ne consulte ni les carnets ni les messages privés/);
  assert.match(residence, /L’application est gratuite\.[\s\S]*partie médicale pour les établissements restent à préciser[\s\S]*Aucun paiement en ligne ni facturation automatique/);
});

test('presentation pages guide first use and offer a role-specific sign-in without replacing registration', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  for (const [audience, role] of [['senior', 'senior'], ['proches', 'aidant'], ['intervenants', 'pro'], ['residences', 'establishment']]) {
    const page = fs.readFileSync(path.join(__dirname, '..', `presentation-${audience}.html`), 'utf8');
    const guide = page.match(/<details class="presentation-start" data-close-on-mouse-leave>([\s\S]*?)<\/details>/);
    assert.ok(guide, `Missing optional guide for ${audience}`);
    const steps = [...guide[1].matchAll(/<li>([^<]+)<\/li>/g)];
    assert.equal(steps.length, 3);
    for (const [, text] of steps) assert.notEqual(window.generationLiaisonTranslate(text), text, `Untranslated step: ${text}`);
    const sharedDeviceAdvice = guide[1].match(/<p>(Chaque personne[^<]+)<\/p>/);
    assert.ok(sharedDeviceAdvice, `Missing shared-device advice for ${audience}`);
    assert.match(sharedDeviceAdvice[1], /propre compte[\s\S]*appareil partagé[\s\S]*déconnectez-vous après utilisation[\s\S]*Ne partagez pas votre mot de passe/);
    assert.match(window.generationLiaisonTranslate(sharedDeviceAdvice[1]), /own account[\s\S]*shared device[\s\S]*sign out after use[\s\S]*Do not share your password/);
    assert.ok(page.includes(`href="/app-mobile.html?profil=${role}#inscription"`));
    assert.ok(page.includes(`href="/app-mobile.html?profil=${role}">Se connecter</a>`));
    const hint = page.match(/<p>(Pour un nouveau compte,[^<]+)<\/p>/);
    assert.ok(hint);
    assert.equal(window.generationLiaisonTranslate(hint[1]), 'For a new account, the profile for this page is preselected. You can change it in the form.');
    assert.doesNotMatch(guide[0], /\bopen\b/);
  }
  assert.equal(window.generationLiaisonTranslate('Commencer en trois étapes'), 'Get started in three steps');
});

test('professional presentation explains review limits and access permissions in both languages', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'presentation-intervenants.html'), 'utf8');
  const disclosure = page.match(/<details data-close-on-mouse-leave>\s*<summary>Vérification et confidentialité<\/summary>([\s\S]*?)<\/details>/);
  assert.ok(disclosure, 'Verification explanations must remain optional and initially closed');
  const paragraphs = [...disclosure[1].matchAll(/<p>([^<]+)<\/p>/g)].map(match => match[1]);
  assert.match(paragraphs[0], /l’administration examine la pièce d’identité et le Kbis/);
  assert.match(paragraphs[1], /L’assurance et la qualité des prestations ne sont pas vérifiées par l’application/);
  assert.match(paragraphs[1], /Présentez vos justificatifs et un devis/);
  assert.match(paragraphs[2], /ne certifie pas les compétences[\s\S]*ne donne pas automatiquement accès[\s\S]*personnes autorisées/);
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  const translated = paragraphs.map(text => window.generationLiaisonTranslate(text));
  for (const [index, text] of translated.entries()) assert.notEqual(text, paragraphs[index], 'Verification explanation must be translated');
  assert.match(translated[0], /administration reviews identification and the Kbis/);
  assert.match(translated[1], /does not verify insurance or service quality/);
  assert.match(translated[2], /does not certify professional skills[\s\S]*does not automatically grant access[\s\S]*authorized people/);
});

test('public presentations offer visible email help with sensitive-information warnings in both languages', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  for (const audience of ['senior', 'proches', 'intervenants', 'residences']) {
    const page = fs.readFileSync(path.join(__dirname, '..', `presentation-${audience}.html`), 'utf8');
    const help = page.match(/<section class="presentation-content presentation-help" aria-labelledby="presentation-help-title">([\s\S]*?)<\/section>/);
    assert.ok(help, `Missing public help for ${audience}`);
    assert.match(help[1], /<h2 id="presentation-help-title">Besoin d’aide pour démarrer \?<\/h2>/);
    assert.match(help[1], /<a class="presentation-button secondary" href="mailto:mail@generation-liaison\.fr">mail@generation-liaison\.fr<\/a>/);
    assert.doesNotMatch(help[1], /<form\b/);
    assert.doesNotMatch(help[1], /<details\b/);
    const warning = help[1].match(/<p>([^<]+)<\/p>/);
    assert.ok(warning);
    assert.match(warning[1], /mot de passe[\s\S]*document d’identité[\s\S]*information de santé/);
    assert.equal(window.generationLiaisonTranslate(warning[1]), 'Do not email passwords, identity documents or health information.');
  }
  assert.equal(window.generationLiaisonTranslate('Besoin d’aide pour démarrer ?'), 'Need help getting started?');
});

test('residence help distinguishes role access, sharing, device permissions and privacy limits in both languages', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'presentation-residences.html'), 'utf8');
  assert.match(page, /<summary>Accès et tarifs<\/summary><p>[^<]+<\/p><\/details>\s*<details id="residence-privacy-help"/);
  const help = page.slice(page.indexOf('<details id="residence-privacy-help"'), page.indexOf('</section>', page.indexOf('<details id="residence-privacy-help"')));
  assert.ok(help.startsWith('<details id="residence-privacy-help"'));
  assert.doesNotMatch(help, /<details[^>]*(?:\bopen\b|data-close-on-mouse-leave)/);
  assert.match(help, /Tous les aidants associés actifs et les soignants autorisés peuvent lire cette messagerie/);
  assert.match(help, /Il ne voit pas la messagerie collective entre proches et soignants et ne peut pas y écrire/);
  assert.match(help, /Seul le résident ou son représentant légal vérifié et associé par l’administration/);
  assert.match(help, /pas sur un soignant choisi individuellement/);
  assert.match(help, /Son espace ne permet pas de lire le carnet d’établissement ni les messages privés/);
  assert.match(help, /toute personne connaissant le mot de passe temporaire peut activer le compte/);
  assert.match(help, /Les refuser n’accorde ni ne retire un partage de carnet/);
  assert.match(help, /sans effacer automatiquement les anciennes contributions/);
  assert.match(help, /déjà lu, copié, photographié ou imprimé/);
  assert.match(help, /Aucune certification HDS n’est revendiquée/);
  assert.match(help, /confirmation avant envoi ne filtre pas automatiquement les textes/);
  assert.match(help, /Il n’existe pas de délai automatique unique/);
  assert.match(help, /href="\/privacy-policy\.html"/);
  assert.match(help, /href="\/cgu\.html#mentions-legales"/);
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  const texts = [...help.matchAll(/<(?:summary|h3|p|li|a)(?:\s[^>]*)?>([^<]+)<\/(?:summary|h3|p|li|a)>/g)];
  assert.ok(texts.length > 35);
  for (const [, text] of texts) {
    if (/^\d+$/.test(text)) continue;
    assert.notEqual(window.generationLiaisonTranslate(text), text, `Untranslated residence privacy help: ${text}`);
  }
});

test('presentation examples stay fictional, optional and permission-aware in both languages', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  const requirements = [
    ['senior', /rendez-vous[\s\S]*personnes autorisées/, /appointments[\s\S]*authorized people/],
    ['proches', /accès accordés[\s\S]*tâches partagées[\s\S]*disponible/, /access granted[\s\S]*shared tasks[\s\S]*available task/],
    ['intervenants', /après validation[\s\S]*notification dans l’application[\s\S]*ne confirme pas votre accord/, /account is approved[\s\S]*in-app notification[\s\S]*does not confirm your agreement/],
    ['residences', /activation[\s\S]*résident autorise[\s\S]*soignants autorisés[\s\S]*direction ne consulte ni le carnet ni les messages privés/, /activated[\s\S]*resident authorizes[\s\S]*Authorized staff[\s\S]*management cannot read the journal or private messages/]
  ];
  for (const [audience, frenchRequirement, englishRequirement] of requirements) {
    const page = fs.readFileSync(path.join(__dirname, '..', `presentation-${audience}.html`), 'utf8');
    const example = page.match(/<details class="presentation-example" data-close-on-mouse-leave>\s*<summary>Un exemple du quotidien<\/summary>\s*<p>([^<]+)<\/p>\s*<\/details>/);
    assert.ok(example, `Missing optional example for ${audience}`);
    assert.match(example[1], /^Exemple fictif : /);
    assert.match(example[1], frenchRequirement);
    const translated = window.generationLiaisonTranslate(example[1]);
    assert.match(translated, /^Fictional example: /);
    assert.match(translated, englishRequirement);
  }
  assert.equal(window.generationLiaisonTranslate('Un exemple du quotidien'), 'A day-to-day example');
});

test('presentations distinguish free coordination, conditional personal Lia and unavailable care offers', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  for (const audience of ['senior', 'proches', 'intervenants']) {
    const page = fs.readFileSync(path.join(__dirname, '..', `presentation-${audience}.html`), 'utf8');
    const options = page.match(/<details class="presentation-options" data-close-on-mouse-leave>\s*<summary>Fonctions et options<\/summary>([\s\S]*?)<\/details>/);
    assert.ok(options, `Missing optional availability explanation for ${audience}`);
    const paragraphs = [...options[1].matchAll(/<p>([^<]+)<\/p>/g)].map(match => match[1]);
    assert.match(paragraphs[0], /coordination[\s\S]*gratuites[\s\S]*tarifs sont convenus directement/);
    assert.match(paragraphs[1], /Premium actif[\s\S]*distincte du futur carnet de soins[\s\S]*n’est pas disponible à la commande/);
    assert.match(paragraphs[2], /Aucun paiement en ligne ni facturation automatique/);
    const translated = paragraphs.map(text => window.generationLiaisonTranslate(text));
    assert.match(translated[0], /coordination[\s\S]*free[\s\S]*prices are agreed directly/);
    assert.match(translated[1], /active Premium subscription[\s\S]*separate from the future care record[\s\S]*not available to order/);
    assert.match(translated[2], /Online payments and automatic invoicing are not currently available/);
  }
  const residence = fs.readFileSync(path.join(__dirname, '..', 'presentation-residences.html'), 'utf8');
  const terms = residence.match(/<summary>Accès et tarifs<\/summary><p>([^<]+)<\/p>/);
  assert.ok(terms);
  assert.match(terms[1], /activé manuellement[\s\S]*Ce projet n’est pas disponible à la commande/);
  assert.match(window.generationLiaisonTranslate(terms[1]), /activated manually[\s\S]*This project is not available to order/);
  assert.equal(window.generationLiaisonTranslate('Fonctions et options'), 'Features and options');
});

test('senior and caregiver presentations distinguish access removal from contacts and previously displayed information', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  for (const [audience, title] of [['senior', 'Choisir les personnes autorisées'], ['proches', 'Respecter le choix de votre proche']]) {
    const page = fs.readFileSync(path.join(__dirname, '..', `presentation-${audience}.html`), 'utf8');
    const disclosure = page.match(new RegExp(`<details data-close-on-mouse-leave>\\s*<summary>${title}</summary>([\\s\\S]*?)</details>`));
    assert.ok(disclosure, `Missing optional access explanation for ${audience}`);
    const paragraphs = [...disclosure[1].matchAll(/<p>([^<]+)<\/p>/g)].map(match => match[1]);
    assert.equal(paragraphs.length, 4);
    const translated = paragraphs.map(text => window.generationLiaisonTranslate(text));
    if (audience === 'senior') {
      assert.match(paragraphs[1], /Demander le retrait[\s\S]*suspend[\s\S]*confirmation[\s\S]*code envoyé par e-mail/);
      assert.match(translated[1], /Request removal[\s\S]*suspends[\s\S]*confirmation[\s\S]*code sent by email/);
    } else {
      assert.match(paragraphs[1], /Demander le retrait[\s\S]*administration[\s\S]*ne supprime ni votre compte ni celui/);
      assert.match(translated[1], /Request removal[\s\S]*administration[\s\S]*does not delete your account or your relative’s account/);
    }
    assert.match(paragraphs[2], /ne supprime pas les contacts[\s\S]*alertes d’urgence[\s\S]*messagerie entre contacts mutuels/);
    assert.match(translated[2], /does not remove separately saved contacts[\s\S]*Emergency alerts[\s\S]*messaging between mutual contacts/);
    assert.match(paragraphs[3], /déjà affichées[\s\S]*peuvent rester visibles[\s\S]*rafraîchissement/);
    assert.match(translated[3], /already displayed[\s\S]*may remain visible[\s\S]*screen is refreshed/);
  }
});

test('residence presentation distinguishes contact records from accounts, access and actual use', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'presentation-residences.html'), 'utf8');
  const disclosure = page.match(/<details data-close-on-mouse-leave>\s*<summary>Gérer les accès<\/summary>([\s\S]*?)<\/details>/);
  assert.ok(disclosure, 'Contact explanations must remain optional and initially closed');
  const paragraphs = [...disclosure[1].matchAll(/<p>([^<]+)<\/p>/g)].map(match => match[1]);
  assert.equal(paragraphs.length, 3);
  assert.match(paragraphs[0], /Avec leur accord[\s\S]*comptes individuels[\s\S]*sans e-mail/);
  assert.match(paragraphs[1], /ne crée pas de compte[\s\S]*n’accorde aucun accès au carnet ni aux messages/);
  assert.match(paragraphs[2], /même personne[\s\S]*compte et comme contact[\s\S]*ne mesurent pas l’utilisation réelle/);
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  const translated = paragraphs.map(text => window.generationLiaisonTranslate(text));
  assert.match(translated[0], /With their consent[\s\S]*individual accounts/);
  assert.match(translated[1], /does not create an account or grant access to the journal or messages/);
  assert.match(translated[2], /same person[\s\S]*account and a contact[\s\S]*do not measure actual use/);
});

test('presentation alert explanations keep external channels optional and distinguish delivery from checking the app', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  for (const [audience, title] of [['senior', 'Une interface simple'], ['proches', 'Organiser le quotidien'], ['intervenants', 'Rendez-vous et tâches']]) {
    const page = fs.readFileSync(path.join(__dirname, '..', `presentation-${audience}.html`), 'utf8');
    const disclosure = page.match(new RegExp(`<details data-close-on-mouse-leave>\\s*<summary>${title}</summary>([\\s\\S]*?)</details>`));
    assert.ok(disclosure, `Missing optional alert explanation for ${audience}`);
    const paragraphs = [...disclosure[1].matchAll(/<p>([^<]+)<\/p>/g)].map(match => match[1]);
    const alertParagraphs = paragraphs.filter(text => text.startsWith('Les alertes de rendez-vous et de messages'));
    assert.equal(alertParagraphs.length, 1);
    const text = alertParagraphs[0];
    assert.match(text, /^Les alertes de rendez-vous et de messages[\s\S]*sont facultatives/);
    assert.match(text, /canaux disponibles[\s\S]*réglages[\s\S]*autorisation[\s\S]*navigateur/);
    assert.match(text, /réception n’est pas garantie[\s\S]*consultez aussi votre espace dans l’application/);
    const translated = window.generationLiaisonTranslate(text);
    assert.match(translated, /^Appointment and message alerts[\s\S]*are optional/);
    assert.match(translated, /available channels[\s\S]*settings[\s\S]*require permission[\s\S]*browser/);
    assert.match(translated, /Delivery is not guaranteed[\s\S]*check your workspace in the app/);
    assert.match(page, /href="tel:15">15<\/a> ou le <a href="tel:112">112<\/a>/);
  }
});

test('presentation directory requests remain provisional until timely professional acceptance', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  for (const [audience, title] of [['senior', 'Une interface simple'], ['proches', 'Organiser le quotidien'], ['intervenants', 'Rendez-vous et tâches']]) {
    const page = fs.readFileSync(path.join(__dirname, '..', `presentation-${audience}.html`), 'utf8');
    const disclosure = page.match(new RegExp(`<details data-close-on-mouse-leave>\\s*<summary>${title}</summary>([\\s\\S]*?)</details>`));
    assert.ok(disclosure);
    const explanation = disclosure[1].match(/<p>(Dans l’annuaire,[^<]+)<\/p>/);
    assert.ok(explanation, `Missing directory confirmation explanation for ${audience}`);
    assert.match(explanation[1], /provisoirement[\s\S]*15 minutes à partir de sa création/);
    const translated = window.generationLiaisonTranslate(explanation[1]);
    assert.match(translated, /In the directory[\s\S]*temporarily[\s\S]*15 minutes from its creation/);
    if (audience === 'intervenants') {
      assert.match(explanation[1], /Acceptez-la ou refusez-la[\s\S]*avant l’expiration[\s\S]*Seule une acceptation enregistrée/);
      assert.match(translated, /Accept or refuse[\s\S]*before it expires[\s\S]*Only an acceptance recorded/);
    } else {
      assert.match(explanation[1], /n’est confirmé qu’après acceptation[\s\S]*Vérifiez le statut[\s\S]*refus ou d’expiration/);
      assert.match(translated, /confirmed only after the professional accepts[\s\S]*Check your request status[\s\S]*refused or expires/);
    }
  }
});

test('public help separates email recovery from establishment accounts without email', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  for (const audience of ['senior', 'proches', 'intervenants', 'residences']) {
    const page = fs.readFileSync(path.join(__dirname, '..', `presentation-${audience}.html`), 'utf8');
    const help = page.match(/<section class="presentation-content presentation-help"[^>]*>([\s\S]*?)<\/section>/);
    assert.ok(help);
    const link = help[1].match(/href="\/reset-password\.html">([^<]+)<\/a>/);
    assert.ok(link, `Missing recovery link for ${audience}`);
    assert.match(link[1], /compte avec e-mail/);
    assert.equal(window.generationLiaisonTranslate(link[1]), 'Forgot your password? (account with email)');
    const instructions = help[1].match(/<p>(Pour les comptes sans e-mail[^<]+)<\/p>/);
    assert.ok(instructions);
    assert.match(instructions[1], /créés par un établissement[\s\S]*direction[\s\S]*mot de passe temporaire[\s\S]*être changé/);
    assert.match(window.generationLiaisonTranslate(instructions[1]), /without email[\s\S]*management[\s\S]*temporary password must then be changed/);
    assert.doesNotMatch(help[1], /<form\b/);
  }
});

test('homepage proposals are individually collapsed and retain their descriptions', () => {
  for (const title of [
    'Pour les personnes accompagnées', 'Pour les proches et aidants', 'Pour les professionnels', 'Pour les entreprises et résidences',
    'Carnet de liaison', 'Rendez-vous et services', 'Notifications et assistance',
    'Garder le lien au quotidien', 'Services à domicile', 'Une question ?'
  ]) {
    const section = source.split('<details class="info-card">')
      .find(part => part.trimStart().startsWith(`<summary>${title}</summary>`));
    assert.ok(section, `Missing collapsed proposal: ${title}`);
    assert.match(section.split('</details>')[0], /<p>/);
  }
});

test('homepage presentation links describe each audience in French and English', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  for (const [page, text, english] of [
    ['senior', 'Découvrir le carnet pour les seniors et personnes accompagnées', 'Explore the shared journal for older adults and people receiving support'],
    ['proches', 'Découvrir le carnet pour les proches et aidants', 'Explore the shared journal for family and caregivers'],
    ['intervenants', 'Découvrir le carnet pour les intervenants à domicile', 'Explore the shared journal for home service providers'],
    ['residences', 'Découvrir le carnet pour les entreprises et résidences', 'Explore the shared journal for businesses and residences']
  ]) {
    assert.ok(source.includes(`<a href="/presentation-${page}.html">${text}</a>`));
    assert.equal(window.generationLiaisonTranslate(text), english);
  }
});

test('homepage explanations start closed while direct access and emergency information remain visible', () => {
  for (const summary of [
    'À qui s’adresse Génération Liaison ?', 'Voir les aperçus de l’interface senior',
    'Exemple de carnet de liaison', 'Vos échanges restent privés et sécurisés',
    'Entreprises et résidences : un espace pour la direction', 'Informations sur les prestataires',
    'Une application gratuite', 'Comment accéder à l’application ?',
    'Aide et informations légales'
  ]) {
    const escaped = summary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(source, new RegExp(`<details class="landing-disclosure"(?: id="[^"]+")?>\\s*<summary(?: id="[^"]+")?>${escaped}</summary>`));
  }
  assert.match(source, /<\/details>\s*<a class="landing-login" href="\/app-mobile\.html#inscription">/);
  assert.match(source, /<\/details>\s*<p>Bon à savoir :[\s\S]*<a href="tel:15">15<\/a> ou le <a href="tel:112">112<\/a>/);
  const script = source.slice(source.lastIndexOf('<script>') + '<script>'.length, source.lastIndexOf('</script>'));
  const elements = { 'entreprises-details': { open: false }, 'exemple-carnet-details': { open: false } };
  const context = { document: { getElementById: id => elements[id] } };
  const start = script.indexOf('    function ouvrirRubriqueAccueil(id)');
  const end = script.indexOf('    function redirectLegacyDashboard()', start);
  vm.runInNewContext(`${script.slice(start, end)}\nouvrirRubriqueAccueil('entreprises-details'); ouvrirRubriqueAccueil('exemple-carnet-details');`, context);
  assert.equal(elements['entreprises-details'].open, true);
  assert.equal(elements['exemple-carnet-details'].open, true);
});

test('homepage describes daily tasks and shopping list sharing accurately', () => {
  const block = source.slice(source.indexOf('aria-labelledby="features-title"'), source.indexOf('aria-labelledby="daily-life-title"'));
  assert.match(block, /Les informations du jour[\s\S]*bulles colorées/);
  assert.match(block, /Tâches du quotidien[\s\S]*annuaire partagé[\s\S]*notification dans l’application[\s\S]*ne voit que les tâches qui lui sont confiées/);
  assert.match(block, /Liste de courses[\s\S]*privée par défaut[\s\S]*autoriser certains contacts à la consulter et à la modifier[\s\S]*copie par message[\s\S]*ne se synchronise pas/);
});

test('homepage keeps direct application access and the emergency warning visible', () => {
  assert.match(source, /<a class="landing-login" href="\/app-mobile\.html#inscription">Créer un espace gratuitement/);
  assert.match(source, /<\/div>\s*<p class="info-note">Génération Liaison ne remplace ni un professionnel de santé ni un service d’urgence\.[\s\S]*?<a href="tel:15">15<\/a> ou le <a href="tel:112">112<\/a>\.<\/p>/);
});

test('homepage speaks to families and uses practical family FAQs', () => {
  const intro = source.slice(source.indexOf('<section class="landing-card"'), source.indexOf('id="privacy-title"'));
  assert.match(intro, /Un carnet de liaison pour les proches, les intervenants et les établissements/);
  assert.match(intro, /seniors et toute personne ayant besoin d’accompagnement au quotidien, notamment en situation de handicap/);
  assert.match(source, /choisissez le profil « Personne accompagnée » dans l’application/);
  const features = source.slice(source.indexOf('aria-labelledby="features-title"'), source.indexOf('aria-labelledby="questions-title"'));
  assert.doesNotMatch(features, /Une demande de service doit être acceptée|Les demandes restent soumises|réponses peuvent être inexactes/);
  const faq = source.slice(source.indexOf('aria-labelledby="questions-title"'), source.indexOf('id="connexion"'));
  assert.match(faq, /Mon proche n’est pas à l’aise avec Internet, comment faire/);
  assert.match(faq, /Un proche peut l’aider à créer son compte/);
  assert.match(faq, /Combien de proches peut-on associer à un carnet/);
  assert.match(faq, /la personne accompagnée doit accepter chaque demande/);
  assert.match(faq, /20 correspondants au maximum/);
  assert.match(faq, /Faut-il télécharger une application sur téléphone/);
  assert.match(faq, /Comment sont sélectionnés les prestataires à domicile/);
  assert.match(faq, /attestation d’assurance/);
  assert.doesNotMatch(faq, /réponses de l’assistant|demande de service doit être acceptée/);
});

test('personal Lia is presented for every role and gated by paid access', () => {
  assert.match(mobileSource, /Lia personnelle est disponible uniquement avec la version payante active/);
  assert.match(mobileSource, /id="personal-louis-panel"/);
  assert.match(mobileSource, /id="senior-louis-save"/);
  assert.match(mobileSource, /id="staff-louis-save"/);
  assert.match(mobileSource, /id="personal-louis-today"/);
  assert.match(mobileSource, /id="senior-louis-today"/);
  assert.match(mobileSource, /id="staff-louis-today"/);
  assert.match(mobileSource, /id="senior-louis-today"/);
  assert.match(mobileSource, /id="personal-louis-today"/);
  assert.match(mobileSource, /id="staff-louis-today"/);
  assert.match(source, /Lia, votre aide personnelle pour le quotidien/);
  assert.match(source, /Senior :|Aidant :|Professionnel ou soignant/);
  const faq = source.slice(source.indexOf('aria-labelledby="questions-title"'), source.indexOf('id="connexion"'));
  assert.doesNotMatch(faq, /Les réponses de l’assistant/);
});

test('privacy and health data information remains available near the top without unverified guarantees', () => {
  const start = source.indexOf('<section class="landing-info privacy-highlight"');
  const end = source.indexOf('</section>', start);
  assert.ok(start > source.indexOf('id="landing-title"') && start < source.indexOf('id="presentation"'));
  const block = source.slice(start, end);
  assert.match(block, /Vos échanges restent privés et sécurisés/);
  assert.match(block, /La connexion au site est chiffrée et l’accès au carnet est réservé aux personnes autorisées/);
  assert.match(block, /La personne accompagnée accepte les demandes des aidants/);
  assert.match(block, /partage avec les soignants de l’établissement nécessite l’accord du résident ou de son représentant légal vérifié/);
  assert.match(block, /nouvelles du quotidien, pas aux données de santé/);
  assert.match(block, /href="\/privacy-policy\.html"/);
  assert.doesNotMatch(block, /Render|PostgreSQL|HDS|région.*confirmer/);
  assert.match(block, /<details class="landing-disclosure">\s*<summary id="privacy-title">/);
  assert.match(block, /<\/details>\s*<p>Bon à savoir :[\s\S]*<a href="tel:15">15<\/a> ou le <a href="tel:112">112<\/a>/);
  assert.match(privacySource, /base PostgreSQL de production sont configurées sur Render/);
  assert.doesNotMatch(privacySource, /Supabase/);
  assert.match(privacySource, /conditions de chiffrement et la conservation des sauvegardes\s+dépendent de la configuration du service et des conditions de Render/);
  assert.match(privacySource, /Aucune certification HDS n’est revendiquée/);
});

test('homepage exposes an indexable public agenda link', () => {
  assert.match(source, /href="\/evenements">Agenda Génération Liaison : sorties, brocantes et vide-greniers près de chez vous<\/a>/);
  const sitemap = fs.readFileSync(path.join(__dirname, '..', 'sitemap.xml'), 'utf8');
  assert.match(sitemap, /<loc>https:\/\/generation-liaison\.fr\/evenements\/<\/loc>/);
});

test('homepage metadata and reassurance match the updated presentation', () => {
  const title = 'Carnet de liaison pour seniors et aidants | Génération Liaison';
  const description = 'Site et application gratuits pour seniors, aidants et proches : carnet de liaison, messages, rendez-vous et tâches sur le web et Android.';
  assert.ok(source.includes(`<title>${title}</title>`));
  assert.ok(source.includes(`<meta name="description" content="${description}"`));
  assert.ok(source.includes(`<meta property="og:title" content="${title}"`));
  assert.ok(source.includes(`<meta property="og:description" content="${description}"`));
  assert.match(source, /<meta property="og:image" content="https:\/\/generation-liaison\.fr\/logo-generation-liaison\.jpg"/);
  assert.match(source, /<meta property="og:image:alt" content="Logo Génération Liaison"/);
  assert.match(source, /<meta name="twitter:card" content="summary"/);
  assert.ok(source.includes(`<meta name="twitter:title" content="${title}"`));
  assert.ok(source.includes(`<meta name="twitter:description" content="${description}"`));
  assert.match(source, /"@type": "SoftwareApplication"/);
  const structuredDataMatch = source.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(structuredDataMatch);
  const structuredData = JSON.parse(structuredDataMatch[1]);
  assert.equal(structuredData.description, description);
  assert.equal(structuredData.applicationCategory, 'LifestyleApplication');
  assert.equal(structuredData.operatingSystem, 'Web browser, Android');
  assert.equal(structuredData.inLanguage, 'fr');
  assert.equal(structuredData.isAccessibleForFree, true);
  assert.equal(structuredData.offers.price, '0');
  assert.equal(structuredData.screenshot, 'https://generation-liaison.fr/homepage-images/apercu-carnet.png');
  assert.equal(structuredData.featureList.length, 4);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'homepage-images', 'apercu-accueil-senior.png')));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'logo-generation-liaison.jpg')));
  assert.match(source, /Application gratuite · ✓ Aucun suivi statistique dans l’espace connecté · ✓ Accessible sans installation/);
  const header = source.slice(source.indexOf('<header class="audience-header">'), source.indexOf('</header>'));
  assert.match(header, /Disponible dès aujourd’hui[\s\S]*application Android[\s\S]*Sur iPhone/);
  assert.doesNotMatch(header, /futur carnet de soins Premium|Aucun paiement n’est actuellement activé/);
  assert.match(source, /L’application est gratuite\. Le futur carnet de soins Premium est envisagé à 9,90 € TTC par mois/);
  assert.match(source, /Bon à savoir :[\s\S]*?<a href="tel:15">15<\/a> ou le <a href="tel:112">112<\/a>/);
  assert.match(source, /href="mailto:mail@generation-liaison\.fr"/);
  assert.match(source, /id="analytics-settings">Gestion des cookies/);
});

test('homepage leads with available features and clear access options', () => {
  const start = source.indexOf('<section class="live-capabilities"');
  const end = source.indexOf('</section>', start);
  assert.ok(start > source.indexOf('</header>') && end > start);
  const section = source.slice(start, end);
  for (const text of [
    'Des outils concrets, déjà accessibles gratuitement',
    'Carnet de liaison partagé',
    'Messages et rendez-vous',
    'Tâches et liste de courses',
    'Une interface adaptée',
    'Voir un aperçu du carnet',
    'Découvrir l’agenda près de chez vous'
  ]) assert.ok(section.includes(text), `Missing available feature: ${text}`);
  assert.match(source, /Disponible dès aujourd’hui[\s\S]*sur le web sans installer de fichier[\s\S]*application Android[\s\S]*Sur iPhone, ajoutez le site à l’écran d’accueil depuis Safari[\s\S]*Pas besoin d’acheter une tablette dédiée pour commencer/);
  assert.doesNotMatch(source, /aggregateRating|reviewCount/);
});

test('updated homepage copy remains available in English', () => {
  const window = { localStorage: { getItem: () => 'en' } };
  const document = { documentElement: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8'), { window, document });
  for (const text of [
    'Un carnet de liaison pour les proches, les intervenants et les établissements',
    'Pour les entreprises et résidences',
    'Entreprises et résidences : un espace pour la direction',
    'Lors de l’inscription, choisissez « Entreprise / résidence ».',
    'Que vous soyez senior ou que vous ayez besoin d’accompagnement pour une autre raison, choisissez le profil « Personne accompagnée » dans l’application.',
    '✓ Application gratuite · ✓ Aucun suivi statistique dans l’espace connecté · ✓ Accessible sans installation',
    'Le carnet de liaison pour garder le lien au quotidien',
    'Carnet et messages partagés',
    'Rendez-vous et tâches',
    'Des jeux gratuits pour les seniors',
    'Disponible dès aujourd’hui : accédez au service sur le web sans installer de fichier, ou téléchargez l’application Android. Sur iPhone, ajoutez le site à l’écran d’accueil depuis Safari. Pas besoin d’acheter une tablette dédiée pour commencer : utilisez le téléphone ou la tablette connectés à Internet que vous avez déjà.',
    'Des outils concrets, déjà accessibles gratuitement',
    'Voici ce que vous pouvez utiliser dès votre première connexion.',
    'Carnet de liaison partagé',
    'Partagez des nouvelles du quotidien avec les proches et intervenants autorisés.',
    'Messages et rendez-vous',
    'Échangez avec vos contacts et retrouvez les rendez-vous dans l’agenda.',
    'Tâches et liste de courses',
    'Organisez les actions à plusieurs et choisissez qui peut consulter la liste.',
    'Une interface adaptée',
    'Retrouvez les messages, rendez-vous et jeux gratuits dans l’espace senior.',
    'Voir un aperçu du carnet',
    'Découvrir l’agenda près de chez vous',
    'Une tablette : achat ou location',
    'Achat envisagé à 299 € TTC, ou location par Génération Liaison envisagée à 29,90 € TTC par mois, avec Premium obligatoire à 9 € TTC par mois : soit 38,90 € TTC par mois, avec un engagement minimum de 12 mois.',
    'L’application est gratuite. Le futur carnet de soins Premium est envisagé à 9,90 € TTC par mois ; il n’est pas encore disponible. Aucun paiement n’est actuellement activé dans l’application.',
    'Faut-il télécharger une application sur téléphone ?',
    'Comment sont sélectionnés les prestataires à domicile ?',
    'Gestion des cookies'
  ]) {
    assert.notEqual(window.generationLiaisonTranslate(text), text);
  }
});

test('homepage presents the organization workspace and the actual registration and privacy rules', () => {
  const start = source.indexOf('<section class="landing-info" id="entreprises"');
  assert.ok(start > 0);
  const block = source.slice(start, source.indexOf('</section>', start));
  assert.match(source, /href="#entreprises" onclick="ouvrirRubriqueAccueil\('entreprises-details'\)">Découvrir l’espace entreprises et résidences/);
  for (const title of ['Résidents', 'Soignants', 'Intervenants']) assert.match(block, new RegExp(`<h3>${title}</h3>`));
  assert.match(block, /résident ou son représentant légal vérifié choisit le partage/);
  assert.match(block, /direction ne consulte pas les carnets ni les messages privés/);
  assert.match(block, /activé manuellement[\s\S]*options de tablettes sont indicatives[\s\S]*aucun paiement en ligne/);
  assert.match(block, /href="\/app-mobile\.html#inscription">Créer un compte établissement/);
  assert.match(block, /choisissez « Entreprise \/ résidence »/);
  assert.match(mobileSource, /<option value="establishment">🏢 Entreprise \/ résidence<\/option>/);
});

test('the access section has one link to the application', () => {
  const access = source.split('<section class="landing-card" id="connexion"')[1].split('</section>')[0];
  assert.equal((access.match(/href="\/app-mobile\.html"/g) || []).length, 1);
});

test('homepage shows a responsive, readable fictional journal example beside direct application access', () => {
  const preview = source.indexOf('<figure class="landing-preview" id="exemple-carnet">');
  const link = source.indexOf('class="landing-login" href="/app-mobile.html#inscription"');
  assert.ok(link >= 0 && preview > link);
  const example = source.slice(preview, source.indexOf('</figure>', preview));
  assert.match(example, /role="group" aria-label="Exemple fictif de carnet de liaison"/);
  assert.match(example, /Un proche · Aujourd’hui à 9 h 30/);
  assert.match(example, /Un intervenant à domicile · Aujourd’hui à 8 h 15/);
  assert.doesNotMatch(example, /Un soignant/);
  assert.match(source, /\.journal-preview-entry p\s*\{\s*margin: 0;\s*font-size: 1rem;/);
  assert.doesNotMatch(example, /<img/);
  assert.match(source, /<figcaption>Un aperçu du carnet de liaison avec des données fictives\.<\/figcaption>/);
  assert.match(source, /href="#exemple-carnet" onclick="ouvrirRubriqueAccueil\('exemple-carnet-details'\)">Voir un exemple de carnet<\/a>/);
});

test('homepage does not advertise the unavailable simplified senior view', () => {
  assert.doesNotMatch(source, /vue simplifiée/i);
  assert.doesNotMatch(source, /apercu-accueil-senior\.png/);
});

test('homepage immediately shows real senior controls with pictograms', () => {
  const preview = source.slice(source.indexOf('<figure class="landing-interface-preview">'), source.indexOf('</figure>', source.indexOf('<figure class="landing-interface-preview">')));
  assert.match(preview, /src="\/homepage-images\/apercu-espace-proche\.png"/);
  assert.match(preview, /alt="Espace Proche de l’interface senior/);
  assert.match(preview, /Capture en français/);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'homepage-images', 'apercu-espace-proche.png')));
});

test('homepage visibly explains service verification limits without promising insurance checks', () => {
  const start = source.indexOf('<section class="landing-info" aria-labelledby="daily-life-title">');
  const block = source.slice(start, source.indexOf('<div class="info-grid">', start));
  assert.ok(start >= 0);
  assert.match(block, /dépendent des équipes associées et de leur disponibilité/);
  assert.match(block, /l’administration examine la pièce d’identité et le Kbis/);
  assert.match(block, /L’assurance et la qualité des prestations ne sont pas vérifiées/);
});

test('homepage pricing distinguishes the free app, medical section and external services', () => {
  const start = source.indexOf('<section class="landing-info" aria-labelledby="pricing-title">');
  assert.ok(start > 0);
  const pricing = source.slice(start, source.indexOf('</section>', start));
  assert.match(pricing, /L’application est gratuite\. Le futur carnet de soins Premium est envisagé à 9,90 € TTC par mois/);
  assert.match(pricing, /il n’est pas encore disponible/);
  assert.match(pricing, /Aucun paiement n’est actuellement activé dans l’application/);
  assert.doesNotMatch(pricing, /disponibilité et des autorisations nécessaires/);
  assert.doesNotMatch(pricing, /nécessitent un accès Premium/);
  assert.match(pricing, /prestations à domicile sont indépendantes.*peuvent être facturées par le prestataire/);
  assert.doesNotMatch(pricing, /phase de lancement/);
  assert.match(pricing, /href="\/cgv\.html"/);
});

test('sales terms and partner settings do not present payments as active', () => {
  assert.match(salesTerms, /Compte famille\/senior<\/td><td>Gratuit/);
  assert.match(salesTerms, /Futur carnet de soins Premium<\/td><td>9,90 € TTC \/ mois/);
  assert.match(salesTerms, /29,90 € TTC \/ mois \/ tablette avec Premium obligatoire à 9 € TTC \/ mois, soit 38,90 € TTC \/ mois avec un engagement minimum de 12 mois/);
  assert.match(salesTerms, /aucun paiement par carte ou PayPal ne sont actuellement activés/);
  assert.doesNotMatch(salesTerms, /1 € HT par prestation réalisée|15 € HT \/ mois/);
  for (const html of [mobileSource, fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8')]) {
    assert.match(html, /paramètres techniques ; aucun paiement n’est activé/);
  }
});

test('tablet purchase and rental are visible without opening further information', () => {
  assert.match(source, /<a class="tablet-highlight" href="#tablettes">Découvrir l’achat ou la location d’une tablette<\/a>/);
  const start = source.indexOf('<section class="landing-info" id="tablettes"');
  const end = source.indexOf('</section>', start);
  assert.ok(start > 0 && end < source.indexOf('<details class="landing-more">'));
  const section = source.slice(start, end);
  assert.match(section, /achat ou location/i);
  assert.match(section, /299 € TTC/);
  assert.match(section, /29,90 € TTC par mois/);
  assert.match(section, /Premium obligatoire à 9 € TTC par mois : soit 38,90 € TTC par mois, avec un engagement minimum de 12 mois/);
  assert.match(section, /à confirmer par devis et selon disponibilité/);
  assert.match(section, /location par Génération Liaison/);
  assert.match(section, /compte senior, proche ou intervenant \? Connectez-vous et ouvrez « Réglages », puis « Tablette et adresse de livraison »/);
  assert.match(section, /Pour un compte établissement, retrouvez ce choix dans les actions de l’établissement/);
  assert.match(section, /Les marques et modèles proposés évoluent selon les stocks disponibles et seront indiqués avant toute commande/);
  assert.match(salesTerms, /Les marques et modèles proposés évoluent selon les stocks disponibles et seront indiqués avant toute commande/);
  assert.match(section, /ne constitue ni une commande, ni un paiement, ni un engagement/);
  assert.match(section, /href="\/app-mobile\.html#inscription"/);
});

test('homepage preview uses scalable text instead of image-baked captions', () => {
  const preview = source.slice(source.indexOf('<figure class="landing-preview"'), source.indexOf('</figure>', source.indexOf('<figure class="landing-preview"')));
  assert.match(preview, /journal-preview-entry/);
  assert.doesNotMatch(preview, /<img/);
  assert.match(source, /\.journal-preview\s*\{[\s\S]*?width: 100%/);
  assert.match(source, /\.landing-preview\s*\{\s*max-width: 520px/);
});

test('home screen instructions distinguish Android and iPhone and retain the separate Android download', () => {
  const start = source.indexOf('<div class="install-guide"');
  const end = source.indexOf('<a class="landing-download-link"', start);
  assert.ok(start > 0 && end > start);
  const guide = source.slice(start, end);
  assert.match(source.slice(source.indexOf('<section class="landing-card" id="connexion"'), start), /aucune application iOS native n’est proposée/);
  assert.equal((guide.match(/<li>/g) || []).length, 3);
  assert.match(guide, /Sur iPhone : ajouter le site à l’écran d’accueil/);
  assert.match(guide, /iPhone, ouvrez Génération Liaison dans Safari/);
  assert.match(guide, /Touchez le bouton Partager/);
  assert.match(guide, /Sur Android.*trois points/);
  assert.match(guide, /Ajouter à l’écran d’accueil/);
  assert.match(guide, /menus peuvent varier selon la version d’iOS/);
  assert.match(source.slice(end), /href="\/app-generation-liaison\.apk" download/);
});

test('homepage image descriptions are alternative text rather than visible captions', () => {
  for (const [file, description] of [
    ['famille.jpg', 'Une femme sourit en tenant les mains d’une personne âgée, près d’un autre proche.'],
    ['coiffure.jpg', 'Une coiffeuse coupe les cheveux d’une personne âgée.']
  ]) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'homepage-images', file)));
    assert.equal(source.split(description).length - 1, 1);
    assert.ok(source.includes(`alt="${description}"`));
  }
});

test('opening the app does not wait for a connection check', () => {
  const script = source.slice(source.lastIndexOf('<script>') + '<script>'.length, source.lastIndexOf('</script>'));
  let requests = 0;
  const status = { dataset: {}, textContent: '' };
  const window = {
    location: { hash: '', replace() {} },
    addEventListener() {},
    setTimeout() {},
    setInterval() {}
  };
  vm.runInNewContext(script, {
    window,
    document: { getElementById: () => status },
    navigator: { onLine: true },
    AbortController,
    fetch() { requests++; return new Promise(() => {}); }
  });
  assert.equal(requests, 0);
  assert.doesNotMatch(source, /Vérification de la connexion\.\.\./);
  assert.match(source, /<a class="landing-login" href="\/app-mobile\.html">Ouvrir l’application en ligne/);
});

test('readable app text and weather controls stay senior-friendly', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  assert.match(app, /\.helper-text \{[^}]*font-size: 0\.9375rem/);
  assert.match(app, /\.schedule-notice \{[^}]*font-size: 1rem/);
  assert.match(app, /weather-widget button \{ min-height: 48px/);
  assert.match(app, /weather-widget details > summary \{ min-height: 44px/);
});
