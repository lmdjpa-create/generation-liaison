(() => {
  const key = 'generation-liaison-display';
  const defaults = { size: 'standard', underline: false, motion: false, contrast: false };
  const labels = {
    fr: {
      title: 'Affichage', size: 'Taille du texte', standard: 'Standard',
      large: 'Plus grand', extra: 'Très grand', underline: 'Souligner les liens',
      motion: 'Réduire les animations', contrast: 'Contraste renforcé', reset: 'Rétablir les réglages',
      storage: 'Ces réglages ne peuvent pas être enregistrés sur cet appareil.',
      invalid: 'Les réglages enregistrés sont illisibles. Les valeurs par défaut sont utilisées jusqu’à votre prochain choix.',
      links: 'Liens utiles', linksHint: 'Faites défiler horizontalement pour voir tous les liens.', home: 'Accueil', app: 'Ouvrir l’application', help: 'Centre d’aide',
      android: 'Aide à l’installation Android', download: 'Télécharger l’application Android', contact: 'Contacter l’équipe', password: 'Mot de passe oublié',
      legal: 'Mentions légales', terms: 'Conditions d’utilisation', sales: 'Projet de tarifs et CGV',
      cookies: 'Gestion des cookies', newTab: 'ouvre un nouvel onglet',
      quickHelp: 'Aide rapide', homeHelp: 'Aide', more: 'Plus', agenda: 'Agenda près de chez vous', messages: 'Lire ou envoyer un message', association: 'Accepter une demande',
      request: 'Demander un accès', privacy: 'Protéger mes informations',
      pauseNavigation: 'Arrêter le défilement de la navigation',
      resumeNavigation: 'Reprendre le défilement de la navigation',
      pauseShort: 'Pause', resumeShort: 'Reprendre',
      contactHint: 'N’envoyez pas de mot de passe, de document d’identité ni d’information de santé.'
    },
    en: {
      title: 'Display', size: 'Text size', standard: 'Standard',
      large: 'Larger', extra: 'Extra large', underline: 'Underline links',
      motion: 'Reduce motion', contrast: 'High contrast', reset: 'Reset settings',
      storage: 'These settings cannot be saved on this device.',
      invalid: 'Saved settings cannot be read. Defaults are used until you make another choice.',
      links: 'Useful links', linksHint: 'Scroll horizontally to see all links.', home: 'Home', app: 'Open the app', help: 'Help centre',
      android: 'Android installation help', download: 'Download the Android app', contact: 'Contact the team', password: 'Forgotten password',
      legal: 'Legal notice', terms: 'Terms of use', sales: 'Proposed prices and sales terms',
      cookies: 'Cookie settings', newTab: 'opens in a new tab',
      quickHelp: 'Quick help', homeHelp: 'Help', more: 'More', agenda: 'Events near you', messages: 'Read or send a message', association: 'Accept a request',
      request: 'Request access', privacy: 'Protect my information',
      pauseNavigation: 'Stop navigation scrolling',
      resumeNavigation: 'Resume navigation scrolling',
      pauseShort: 'Pause', resumeShort: 'Resume',
      contactHint: 'Do not send passwords, identity documents or health information.'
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
      settings.contrast = saved.contrast === true;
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
    root.dataset.glHighContrast = String(settings.contrast);
  }
  apply();
  window.generationLiaisonScrollBehavior = () =>
    settings.motion || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      ? 'instant' : 'smooth';

  let renderSettings = () => {};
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
    renderSettings();
  });

  function init() {
    if (document.body.hasAttribute('data-gl-hide-toolbar')) return;
    const toolbar = document.createElement('div');
    toolbar.className = 'gl-top-tools';
    const panel = document.createElement('details');
    panel.className = 'gl-display-settings';
    panel.innerHTML = '<summary></summary><div class="gl-display-options"><label><span data-label="size"></span> <select><option value="standard"></option><option value="large"></option><option value="extra"></option></select></label><label><input type="checkbox" data-setting="underline"> <span data-label="underline"></span></label><label><input type="checkbox" data-setting="motion"> <span data-label="motion"></span></label><label><input type="checkbox" data-setting="contrast"> <span data-label="contrast"></span></label><button type="button"></button><p role="status" aria-live="polite"></p></div>';
    const select = panel.querySelector('select');
    const underline = panel.querySelector('[data-setting="underline"]');
    const motion = panel.querySelector('[data-setting="motion"]');
    const contrast = panel.querySelector('[data-setting="contrast"]');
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
    const preserveWork = !!document.getElementById('auth-box') || !!document.getElementById('nav-bar') || !!document.getElementById('admin-nav') || /\/(?:app-mobile|aidant|pro|admin)\.html$/i.test(location.pathname);
    const quickHelp = document.createElement('details');
    quickHelp.className = 'gl-quick-help';
    const helpSummary = document.createElement('summary');
    const helpOptions = document.createElement('div');
    helpOptions.className = 'gl-display-options';
    const helpItems = [
      ['messages', '/centre-aide.html#help-messages'],
      ['association', '/centre-aide.html#help-association'],
      ['request', '/centre-aide.html#help-request'],
      ['password', '/centre-aide.html#help-password'],
      ['privacy', '/centre-aide.html#help-privacy'],
      ['help', '/centre-aide.html'],
      ['contact', 'mailto:mail@generation-liaison.fr']
    ].map(([label, href]) => {
      const link = document.createElement('a');
      link.href = href;
      if (preserveWork && !href.startsWith('mailto:')) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      helpOptions.append(link);
      return { label, link };
    });
    const contactHint = document.createElement('p');
    helpOptions.append(contactHint);
    quickHelp.append(helpSummary, helpOptions);
    appendItem(quickHelp);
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
    const homeToolbar = document.body.hasAttribute('data-gl-home-toolbar');
    let morePanel, moreSummary, moreOptions, agendaLink;
    if (homeToolbar) {
      if (!document.body.hasAttribute('data-gl-hide-toolbar-agenda')) {
        agendaLink = document.createElement('a');
        agendaLink.href = '/evenements/';
        if (preserveWork) {
          agendaLink.target = '_blank';
          agendaLink.rel = 'noopener noreferrer';
        }
      }
      morePanel = document.createElement('details');
      morePanel.className = 'gl-more-links';
      moreSummary = document.createElement('summary');
      moreOptions = document.createElement('div');
      moreOptions.className = 'gl-display-options gl-more-options';
      linkItems.filter(item => !['home', 'help'].includes(item.label)).forEach(item => moreOptions.append(item.link));
      if (cookieButton) moreOptions.append(cookieButton);
      morePanel.append(moreSummary, moreOptions);
      rows[0].replaceChildren(linkItems[0].link, panel, quickHelp,
        linkItems.find(item => item.label === 'help').link, ...(agendaLink ? [agendaLink] : []), morePanel);
      rows[1].remove();
      linksList.removeAttribute('aria-describedby');
      morePanel.addEventListener('keydown', event => {
        if (event.key === 'Escape' && morePanel.open) {
          event.stopPropagation();
          morePanel.open = false;
          moreSummary.focus();
        }
      });
    }
    toolbar.append(linksPanel);
    const skip = document.querySelector('.skip-link, .presentation-skip');
    if (skip) skip.after(toolbar);
    else document.body.prepend(toolbar);
    let refreshMobileNavigation = () => {};
    let updateNavigationMotionLabel = () => {};
    const appNavigation = document.getElementById('nav-bar');
    if (appNavigation) {
      linksList.after(appNavigation);
      const motionButton = document.createElement('button');
      motionButton.type = 'button';
      motionButton.className = 'gl-nav-motion-toggle';
      motionButton.hidden = true;
      appNavigation.after(motionButton);
      const mobile = window.matchMedia('(max-width: 600px)');
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
      let paused = false;
      let frame = 0;
      let lastTime = 0;
      let waitUntil = 0;
      let position = 0;
      let lastScrollLeft = 0;
      let direction = 1;
      updateNavigationMotionLabel = () => {
        const text = labels[document.documentElement.lang === 'en' ? 'en' : 'fr'];
        const label = paused ? text.resumeNavigation : text.pauseNavigation;
        motionButton.textContent = paused ? `▶ ${text.resumeShort}` : `⏸ ${text.pauseShort}`;
        motionButton.setAttribute('aria-label', label);
        motionButton.title = label;
      };
      const stopFrame = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        lastTime = 0;
      };
      const step = time => {
        frame = 0;
        if (appNavigation.scrollLeft !== lastScrollLeft) {
          pauseNavigation();
          return;
        }
        const max = Math.max(0, appNavigation.scrollWidth - appNavigation.clientWidth);
        if (!max) return;
        if (!lastTime) {
          lastTime = time;
          waitUntil = time + 1000;
        }
        if (time >= waitUntil) {
          position = Math.max(0, Math.min(max, position + direction * Math.min(time - lastTime, 60) * 0.035));
          appNavigation.scrollLeft = position;
          lastScrollLeft = appNavigation.scrollLeft;
          if ((direction > 0 && position >= max) || (direction < 0 && position <= 0)) {
            direction *= -1;
            waitUntil = time + 1200;
          }
        }
        lastTime = time;
        frame = requestAnimationFrame(step);
      };
      refreshMobileNavigation = () => {
        const overflow = appNavigation.scrollWidth > appNavigation.clientWidth + 1;
        const available = mobile.matches && !settings.motion && !reducedMotion.matches &&
          appNavigation.style.display !== 'none' && overflow;
        if (available && appNavigation.contains(document.activeElement)) paused = true;
        motionButton.hidden = !available;
        linksBar.classList.toggle('gl-nav-auto-active', available);
        updateNavigationMotionLabel();
        if (!available || paused || document.hidden || appNavigation.querySelector('details[open]')) {
          stopFrame();
        } else if (!frame) {
          position = appNavigation.scrollLeft;
          lastScrollLeft = position;
          if (position <= 0) direction = 1;
          stopFrame();
          frame = requestAnimationFrame(step);
        }
      };
      const pauseNavigation = () => {
        if (motionButton.hidden || paused) return;
        paused = true;
        refreshMobileNavigation();
      };
      for (const event of ['pointerdown', 'focusin', 'wheel', 'keydown']) {
        appNavigation.addEventListener(event, pauseNavigation);
      }
      appNavigation.addEventListener('pointerenter', event => {
        if (event.pointerType === 'mouse' || event.pointerType === 'pen') pauseNavigation();
      });
      motionButton.addEventListener('click', () => {
        paused = !paused;
        refreshMobileNavigation();
      });
      for (const details of [panel, quickHelp]) {
        details.addEventListener('toggle', () => {
          if (details.open) pauseNavigation();
          else refreshMobileNavigation();
        });
      }
      window.addEventListener('resize', refreshMobileNavigation);
      document.addEventListener('visibilitychange', refreshMobileNavigation);
      for (const query of [mobile, reducedMotion]) {
        if (query.addEventListener) query.addEventListener('change', refreshMobileNavigation);
        else if (query.addListener) query.addListener(refreshMobileNavigation);
      }
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(refreshMobileNavigation).observe(appNavigation);
      }
      const updateNavigation = () => {
        const active = appNavigation.style.display !== 'none';
        toolbar.classList.toggle('gl-auth-navigation', active);
        if (active) {
          const firstVisible = [...appNavigation.querySelectorAll('.nav-item')].find(item => getComputedStyle(item).display !== 'none');
          if (firstVisible) firstVisible.after(panel);
          else appNavigation.append(panel);
          panel.after(quickHelp);
        }
        else {
          rows[0].insertBefore(panel, rows[0].children[1] || null);
          if (homeToolbar) rows[0].insertBefore(quickHelp, linkItems.find(item => item.label === 'help').link);
          else rows[0].append(quickHelp);
        }
        refreshMobileNavigation();
      };
      new MutationObserver(updateNavigation).observe(appNavigation, { attributes: true, subtree: true, attributeFilter: ['style'] });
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
          panel.after(quickHelp);
        }
        else {
          rows[0].insertBefore(panel, rows[0].children[1] || null);
          rows[0].append(quickHelp);
        }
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
      contrast.checked = settings.contrast;
      status.textContent = !storageAvailable ? text.storage : invalidSettings ? text.invalid : '';
      linksHint.textContent = text.linksHint;
      linksList.setAttribute('aria-label', text.links);
      linkItems.forEach(({ label, link }) => {
        const name = text[label];
        link.textContent = name;
        if (link.target === '_blank') link.setAttribute('aria-label', `${name} (${text.newTab})`);
      });
      if (cookieButton) cookieButton.textContent = text.cookies;
      helpSummary.textContent = homeToolbar ? text.homeHelp : text.quickHelp;
      if (moreSummary) moreSummary.textContent = text.more;
      if (agendaLink) {
        agendaLink.textContent = text.agenda;
        if (agendaLink.target === '_blank') agendaLink.setAttribute('aria-label', `${text.agenda} (${text.newTab})`);
      }
      contactHint.textContent = text.contactHint;
      helpItems.forEach(({ label, link }) => {
        link.textContent = text[label];
        if (link.target === '_blank') link.setAttribute('aria-label', `${text[label]} (${text.newTab})`);
      });
      refreshMobileNavigation();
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
    contrast.addEventListener('change', () => { settings.contrast = contrast.checked; save(); });
    reset.addEventListener('click', () => { settings = { ...defaults }; save(); });
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape' && panel.open) {
        event.stopPropagation();
        panel.open = false;
        panel.querySelector('summary').focus();
      }
    });
    quickHelp.addEventListener('keydown', event => {
      if (event.key === 'Escape' && quickHelp.open) {
        event.stopPropagation();
        quickHelp.open = false;
        helpSummary.focus();
      }
    });
    window.addEventListener('generationliaisonlanguagechange', render);
    renderSettings = render;
    render();
  }
  if (document.readyState !== 'complete') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
