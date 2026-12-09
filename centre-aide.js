(() => {
  const search = document.querySelector('.help-search');
  const query = document.getElementById('help-query');
  const status = search.querySelector('[role="status"]');
  const topics = [...document.querySelectorAll('.help-topics details')];
  const print = document.getElementById('print-guide');
  const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().trim();

  function filter() {
    const terms = normalize(query.value).split(/\s+/).filter(Boolean);
    let visible = 0;
    for (const topic of topics) {
      const text = normalize(topic.textContent);
      topic.hidden = !terms.every(term => text.includes(term));
      if (!topic.hidden) visible++;
    }
    const english = document.documentElement.lang === 'en';
    status.textContent = !terms.length ? '' : visible
      ? english ? `${visible} result(s)` : `${visible} résultat(s)`
      : english ? 'No results. Try another word or contact the team.' : 'Aucun résultat. Essayez un autre mot ou contactez l’équipe.';
  }

  search.hidden = false;
  print.hidden = false;
  query.addEventListener('input', filter);
  window.addEventListener('generationliaisonlanguagechange', filter);
  print.addEventListener('click', () => window.print());
})();
