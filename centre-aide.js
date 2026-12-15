(() => {
  const search = document.querySelector('.help-search');
  const query = document.getElementById('help-query');
  const status = search.querySelector('[role="status"]');
  const clear = document.getElementById('help-clear');
  const openResults = document.getElementById('help-open-results');
  const closeResults = document.getElementById('help-close-results');
  const contact = document.getElementById('help-no-results-contact');
  const topics = [...document.querySelectorAll('.help-topics details')];
  const print = document.getElementById('print-guide');
  const offline = document.getElementById('help-offline');
  const normalize = value => value.normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

  function filter() {
    const terms = normalize(query.value).split(/\s+/).filter(Boolean);
    let visible = 0;
    for (const topic of topics) {
      const text = normalize(topic.textContent);
      topic.hidden = !terms.every(term => text.includes(term));
      if (!topic.hidden) visible++;
    }
    const english = document.documentElement.lang === 'en';
    clear.textContent = english ? 'Clear search' : 'Effacer la recherche';
    openResults.textContent = english ? 'Show matching answers' : 'Afficher les réponses trouvées';
    closeResults.textContent = english ? 'Collapse matching answers' : 'Replier les réponses trouvées';
    contact.querySelector('a').textContent = english ? 'Contact the team' : 'Contacter l’équipe';
    clear.hidden = !query.value;
    openResults.hidden = !terms.length || !visible;
    closeResults.hidden = !terms.length || !visible;
    contact.hidden = !terms.length || !!visible;
    status.textContent = !terms.length ? '' : visible
      ? english ? `${visible} result(s)` : `${visible} résultat(s)`
      : english ? 'No results. Try another word or contact the team.' : 'Aucun résultat. Essayez un autre mot ou contactez l’équipe.';
  }

  function openLinkedTopic() {
    const topic = topics.find(item => item.id && `#${item.id}` === location.hash);
    if (!topic) return;
    if (topic.hidden) {
      query.value = '';
      filter();
    }
    topic.open = true;
    topic.querySelector('summary').focus({ preventScroll: true });
    topic.scrollIntoView({ block: 'start', behavior: globalThis.generationLiaisonScrollBehavior?.() ?? 'smooth' });
  }

  function updateConnection() {
    offline.hidden = navigator.onLine !== false;
    offline.textContent = document.documentElement.lang === 'en'
      ? 'Your browser reports that this device is offline. This help stays readable while the page is open, but links and features that need the internet may not work.'
      : 'Votre navigateur indique que cet appareil est hors ligne. Cette aide reste lisible tant que la page est ouverte, mais les liens et fonctions qui nécessitent internet peuvent ne pas fonctionner.';
  }

  search.hidden = false;
  print.hidden = false;
  query.addEventListener('input', filter);
  clear.addEventListener('click', () => {
    query.value = '';
    filter();
    query.focus();
  });
  openResults.addEventListener('click', () => {
    topics.filter(topic => !topic.hidden).forEach(topic => { topic.open = true; });
  });
  closeResults.addEventListener('click', () => {
    topics.filter(topic => !topic.hidden).forEach(topic => { topic.open = false; });
  });
  window.addEventListener('generationliaisonlanguagechange', filter);
  window.addEventListener('generationliaisonlanguagechange', updateConnection);
  window.addEventListener('online', updateConnection);
  window.addEventListener('offline', updateConnection);
  window.addEventListener('hashchange', openLinkedTopic);
  window.addEventListener('load', () => {
    const hash = location.hash;
    requestAnimationFrame(() => {
      if (location.hash === hash && (document.activeElement === document.body || document.activeElement === document.documentElement)) {
        openLinkedTopic();
      }
    });
  }, { once: true });
  print.addEventListener('click', () => window.print());
  updateConnection();
  openLinkedTopic();
})();
