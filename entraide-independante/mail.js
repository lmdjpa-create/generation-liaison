function createMail(config, send = fetch) {
  if (!config.mailKey || !config.mailFrom) return null;
  return {
    async sendCode(address, purpose, code) {
      const verifying = purpose === 'verify';
      const subject = verifying ? 'Vérification de votre email Entraide' : 'Récupération de votre compte Entraide';
      const text = `${verifying ? 'Pour vérifier votre email' : 'Pour choisir un nouveau mot de passe'}, ` +
        `saisissez ce code dans le service Entraide dans les 15 minutes :\n\n${code}\n\n` +
        'Ce code ne donne aucun accès à Génération Liaison. Si vous ne l’avez pas demandé, ignorez cet email.';
      const response = await send('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.mailKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: config.mailFrom, to: [address], subject, text }),
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) throw new Error('Email delivery failed');
      const result = await response.json();
      if (!result.id) throw new Error('Email delivery was not confirmed');
    }
  };
}

module.exports = { createMail };
