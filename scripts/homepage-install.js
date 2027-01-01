(() => {
  const button = document.getElementById('pwa-install-button');
  const status = document.getElementById('pwa-install-status');
  if (!button || !status) return;

  let installPrompt = null;
  const translate = text => typeof window.generationLiaisonTranslate === 'function'
    ? window.generationLiaisonTranslate(text)
    : text;

  function showStatus(text) {
    status.textContent = translate(text);
    status.hidden = false;
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
    status.textContent = '';
    status.hidden = true;
    button.hidden = false;
  });

  button.addEventListener('click', async () => {
    const prompt = installPrompt;
    if (!prompt) return;

    installPrompt = null;
    button.hidden = true;
    try {
      await prompt.prompt();
      const { outcome } = await prompt.userChoice;
      showStatus(outcome === 'accepted'
        ? 'La demande d’installation a été acceptée.'
        : 'Vous pouvez ajouter le site plus tard depuis le menu de votre navigateur.');
    } catch (error) {
      console.error('Impossible de lancer l’installation de la version web.', error);
      showStatus('Impossible de lancer l’installation. Utilisez le menu de votre navigateur pour ajouter le site.');
    }
  });

  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    button.hidden = true;
    showStatus('La version web a été installée.');
  });
})();
