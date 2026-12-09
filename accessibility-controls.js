(() => {
  const key = 'generation-liaison-display';
  const defaults = { size: 'standard', underline: false, motion: false };
  const labels = {
    fr: {
      title: 'Affichage', size: 'Taille du texte', standard: 'Standard',
      large: 'Plus grand', extra: 'Très grand', underline: 'Souligner les liens',
      motion: 'Réduire les animations', reset: 'Rétablir les réglages',
      storage: 'Ces réglages ne peuvent pas être enregistrés sur cet appareil.',
      invalid: 'Les réglages enregistrés sont illisibles. Les valeurs par défaut sont utilisées jusqu’à votre prochain choix.',
      links: 'Liens utiles', linksHint: 'Faites défiler horizontalement pour voir tous les liens.', home: 'Accueil', app: 'Ouvrir l’application', help: 'Centre d’aide',
      android: 'Aide à l’installation Android', download: 'Télécharger l’application Android', contact: 'Contacter l’équipe', password: 'Mot de passe oublié',
      legal: 'Mentions légales', terms: 'Conditions d’utilisation', sales: 'Projet de tarifs et CGV',
      cookies: 'Gestion des cookies', newTab: 'ouvre un nouvel onglet'
    },
    en: {
      title: 'Display', size: 'Text size', standard: 'Standard',
      large: 'Larger', extra: 'Extra large', underline: 'Underline links',
      motion: 'Reduce motion', reset: 'Reset settings',
      storage: 'These settings cannot be saved on this device.',
      invalid: 'Saved settings cannot be read. Defaults are used until you make another choice.',
      links: 'Useful links', linksHint: 'Scroll horizontally to see all links.', home: 'Home', app: 'Open the app', help: 'Help centre',
      android: 'Android installation help', download: 'Download the Android app', contact: 'Contact the team', password: 'Forgotten password',
      legal: 'Legal notice', terms: 'Terms of use', sales: 'Proposed prices and sales terms',
      cookies: 'Cookie settings', newTab: 'opens in a new tab'
    }
  };
  let settings = { ...defaults };
  let storageAvailable = true;
  let invalidSettings = false;
  function readSettings(raw) {
    settings = { ...defaults };
    invalidSettings = false;
    if (raw === null) return;
    try {
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
        throw new TypeError('Display settings must be an object.');
      }
      if (['standard', 'large', 'extra'].includes(saved.size)) settings.size = saved.size;
      settings.underline = saved.underline === true;
      settings.motion = saved.motion === true;
    } catch (error) {
      invalidSettings = true;
      console.warn('Invalid saved display settings.', error);
    }
  }
  let rawSettings;
  try {
    rawSettings = localStorage.getItem(key);
  } catch (error) {
    storageAvailable = false;
    console.warn('Unable to read display settings.', error);
  }
  if (rawSettings !== null && rawSettings !== undefined) {
    readSettings(rawSettings);
  }

  function apply() {
    const root = document.documentElement;
    root.dataset.glTextSize = settings.size;
    root.dataset.glUnderlineLinks = String(settings.underline);
    root.dataset.glReduceMotion = String(settings.motion);
  }
  apply();
  window.generationLiaisonScrollBehavior = () =>
    settings.motion || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      ? 'instant' : 'smooth';

  function init() {
    const toolbar = document.createElement('div');
    toolbar.className = 'gl-top-tools';
    const panel = document.createElement('details');
    panel.className = 'gl-display-settings';
    panel.innerHTML = '<summary></summary><div class="gl-display-options"><label><span data-label="size"></span> <select><option value="standard"></option><option value="large"></option><option value="extra"></option></select></label><label><input type="checkbox" data-setting="underline"> <span data-label="underline"></span></label><label><input type="checkbox" data-setting="motion"> <span data-label="motion"></span></label><button type="button"></button><p role="status" aria-live="polite"></p></div>';
    const select = panel.querySelector('select');
    const underline = panel.querySelector('[data-setting="underline"]');
    const motion = panel.querySelector('[data-setting="motion"]');
    const status = panel.querySelector('[role="status"]');
    const reset = panel.querySelector('button');
    const linksPanel = document.createElement('div');
    linksPanel.className = 'gl-useful-links';
    const linksHint = document.createElement('p');
    linksHint.className = 'gl-useful-links-hint';
    linksHint.id = 'gl-useful-links-hint';
    const linksList = document.createElement('nav');
    linksList.className = 'gl-links-nav';
    linksList.setAttribute('aria-describedby', linksHint.id);
    const linksBar = document.createElement('div');
    linksBar.className = 'gl-links-bar';
    linksBar.append(linksList);
    linksPanel.append(linksHint, linksBar);
    const rows = [document.createElement('div'), document.createElement('div')];
    rows.forEach(row => { row.className = 'gl-links-row'; linksList.append(row); });
    let itemCount = 0;
    function appendItem(item) {
      rows[itemCount % 2].append(item);
      itemCount += 1;
    }
    appendItem(panel);
    const languageSwitch = document.querySelector('.gl-language-switch');
    if (languageSwitch) linksBar.append(languageSwitch);
    itemCount = 2;
    const preserveWork = !!document.getElementById('auth-box') || /\/(?:app-mobile|aidant|pro|admin)\.html$/i.test(location.pathname);
    const linkItems = [
      ['home', '/'], ['app', '/app-mobile.html'], ['help', '/centre-aide.html'], ['password', '/reset-password.html'],
      ['android', '/aide-installation-android.html'],
      ...((window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) ? [] : [['download', '/app-generation-liaison.apk']]),
      ['contact', 'mailto:mail@generation-liaison.fr'],
      ['legal', '/cgu.html#mentions-legales'], ['terms', '/cgu.html'], ['sales', '/cgv.html']
    ].map(([label, href]) => {
      const link = document.createElement('a');
      link.href = href;
      if (label === 'download') link.setAttribute('download', '');
      if (preserveWork && !href.startsWith('mailto:')) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      appendItem(link);
      return { label, link };
    });
    rows[0].prepend(linkItems[0].link);
    const cookieSettings = document.getElementById('analytics-settings');
    let cookieButton;
    if (cookieSettings) {
      cookieButton = document.createElement('button');
      cookieButton.type = 'button';
      cookieButton.className = 'gl-cookie-settings';
      cookieButton.addEventListener('click', () => { cookieSettings.click(); });
      appendItem(cookieButton);
    }
    toolbar.append(linksPanel);
    const skip = document.querySelector('.skip-link, .presentation-skip');
    if (skip) skip.after(toolbar);
    else document.body.prepend(toolbar);
    const appNavigation = document.getElementById('nav-bar');
    if (appNavigation) {
      linksList.after(appNavigation);
      const updateNavigation = () => {
        const active = appNavigation.style.display !== 'none';
        toolbar.classList.toggle('gl-auth-navigation', active);
        if (active) {
          const firstVisible = [...appNavigation.querySelectorAll('.nav-item')].find(item => getComputedStyle(item).display !== 'none');
          if (firstVisible) firstVisible.after(panel);
          else appNavigation.append(panel);
        }
        else rows[0].insertBefore(panel, rows[0].children[1] || null);
      };
      new MutationObserver(updateNavigation).observe(appNavigation, { attributes: true, attributeFilter: ['style'] });
      updateNavigation();
    }
    const adminNavigation = document.getElementById('admin-nav');
    const adminView = document.getElementById('admin-view');
    if (adminNavigation && adminView) {
      linksList.after(adminNavigation);
      document.body.classList.add('gl-admin-navigation');
      const updateNavigation = () => {
        adminNavigation.hidden = adminView.hidden;
        toolbar.classList.toggle('gl-auth-navigation', !adminView.hidden);
        if (!adminView.hidden) {
          const firstVisible = [...adminNavigation.querySelectorAll('.nav-item')].find(item => getComputedStyle(item).display !== 'none');
          if (firstVisible) firstVisible.after(panel);
          else adminNavigation.append(panel);
        }
        else rows[0].insertBefore(panel, rows[0].children[1] || null);
      };
      new MutationObserver(updateNavigation).observe(adminView, { attributes: true, attributeFilter: ['hidden'] });
      updateNavigation();
    }

    function render() {
      const text = labels[document.documentElement.lang === 'en' ? 'en' : 'fr'];
      panel.querySelector('summary').textContent = text.title;
      panel.querySelectorAll('[data-label]').forEach(node => { node.textContent = text[node.dataset.label]; });
      panel.querySelectorAll('option').forEach(node => { node.textContent = text[node.value]; });
      reset.textContent = text.reset;
      select.value = settings.size;
      underline.checked = settings.underline;
      motion.checked = settings.motion;
      status.textContent = !storageAvailable ? text.storage : invalidSettings ? text.invalid : '';
      linksHint.textContent = text.linksHint;
      linksList.setAttribute('aria-label', text.links);
      linkItems.forEach(({ label, link }) => {
        const name = text[label];
        link.textContent = name;
        if (link.target === '_blank') link.setAttribute('aria-label', `${name} (${text.newTab})`);
      });
      if (cookieButton) cookieButton.textContent = text.cookies;
    }
    function save() {
      apply();
      try {
        localStorage.setItem(key, JSON.stringify(settings));
        storageAvailable = true;
        invalidSettings = false;
      } catch (error) {
        storageAvailable = false;
        console.warn('Unable to save display settings.', error);
      }
      render();
    }
    select.addEventListener('change', () => { settings.size = select.value; save(); });
    underline.addEventListener('change', () => { settings.underline = underline.checked; save(); });
    motion.addEventListener('change', () => { settings.motion = motion.checked; save(); });
    reset.addEventListener('click', () => { settings = { ...defaults }; save(); });
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape' && panel.open) {
        event.stopPropagation();
        panel.open = false;
        panel.querySelector('summary').focus();
      }
    });
    window.addEventListener('generationliaisonlanguagechange', render);
    window.addEventListener('storage', event => {
      if (event.key !== key && event.key !== null) return;
      try {
        if (event.storageArea !== localStorage) return;
      } catch (error) {
        console.warn('Unable to access display settings storage.', error);
        return;
      }
      readSettings(event.newValue);
      storageAvailable = true;
      apply();
      render();
    });
    render();
  }
  if (document.readyState !== 'complete') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
