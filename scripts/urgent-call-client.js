const { Device } = require('@twilio/voice-sdk');

function createUrgentCallUi({ request, getSession }) {
  const senior = document.getElementById('senior-urgent-aidant');
  const aidant = document.getElementById('aidant-urgent-settings');
  const status = document.getElementById('urgent-aidant-status');
  const settingsStatus = document.getElementById('urgent-aidant-settings-status');
  const list = document.getElementById('urgent-aidant-list');
  const start = document.getElementById('urgent-aidant-start');
  const end = document.getElementById('urgent-aidant-end');
  const refresh = document.getElementById('urgent-aidant-refresh');
  const phone = document.getElementById('urgent-aidant-phone');
  const consent = document.getElementById('urgent-aidant-consent');
  const code = document.getElementById('urgent-aidant-code');
  let session = null;
  let revision = 0;
  let challengeId = null;
  let selected = [];
  let device = null;
  let callId = null;
  let busy = false;
  let timer = null;
  let checking = false;
  let attempt = 0;
  let enabled = false;
  let loadRevision = 0;
  let settingsBusy = false;
  const translate = text => window.generationLiaisonTranslate(text);
  const message = (element, text) => { element.textContent = translate(text); };
  function current(version) {
    const now = getSession();
    return version === revision && session && now?.id === session.id && now?.authorization === session.authorization;
  }
  function closeDevice() {
    if (timer) clearInterval(timer);
    timer = null;
    checking = false;
    const oldDevice = device;
    device = null;
    oldDevice?.destroy();
    busy = false;
    refresh.disabled = false;
    end.hidden = true;
    start.disabled = !enabled || selected.length === 0;
    list.querySelectorAll('input').forEach(input => { input.disabled = !enabled; });
  }
  async function load() {
    const version = revision;
    const loading = ++loadRevision;
    if (session?.role === 'senior') {
      refresh.disabled = true;
      start.disabled = true;
      list.querySelectorAll('input').forEach(input => { input.disabled = true; });
      message(status, 'Actualisation des aidants disponibles…');
    }
    try {
      const config = await request('/api/urgent-calls/config');
      if (!current(version) || loading !== loadRevision || busy) return;
      enabled = config.enabled;
      if (session.role === 'senior') {
        selected = selected.filter(id => config.aidants.some(person => person.id === id));
        list.replaceChildren();
        start.disabled = !config.enabled || selected.length === 0;
        for (const person of config.aidants) {
          const label = document.createElement('label');
          label.className = 'notification-choice';
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.disabled = !config.enabled;
          checkbox.checked = selected.includes(person.id);
          checkbox.addEventListener('change', () => {
            if (checkbox.checked && selected.length === 3) {
              checkbox.checked = false;
              message(status, 'Vous pouvez choisir au maximum trois aidants.');
              return;
            }
            selected = selected.filter(id => id !== person.id);
            if (checkbox.checked) selected.push(person.id);
            start.disabled = !config.enabled || selected.length === 0 || busy;
          });
          label.append(checkbox, document.createTextNode(` ${person.name}`));
          list.append(label);
        }
        message(status, !config.enabled ? 'Les appels urgents ne sont pas activés. Utilisez votre téléphone ou les secours.'
          : !config.aidants.length ? 'Aucun aidant associé n’a encore vérifié son numéro et accepté les appels.'
            : 'Cochez vos aidants dans l’ordre souhaité : le premier coché sera appelé en premier.');
      } else {
        phone.value = config.phone;
        consent.checked = config.consent;
        document.getElementById('urgent-aidant-send-code').disabled = !config.enabled;
        document.getElementById('urgent-aidant-confirm-code').disabled = true;
        message(settingsStatus, !config.enabled ? 'Les appels urgents ne sont pas activés.'
          : config.verified && config.consent
            ? translate('Appels autorisés. Enregistrez le numéro du service {number} dans votre téléphone et choisissez sa sonnerie.')
              .replace('{number}', config.serviceNumber)
            : 'Vérifiez votre numéro pour recevoir les appels urgents de vos seniors associés.');
      }
    } catch (error) {
      if (current(version) && loading === loadRevision) {
        if (session.role === 'senior') {
          selected = [];
          enabled = false;
          list.replaceChildren();
          start.disabled = true;
          message(status, translate('Impossible d’actualiser les aidants : {error} Appelez directement votre aidant ou les secours.').replace('{error}', error.message));
        } else message(settingsStatus, error.message);
      }
    } finally {
      if (current(version) && loading === loadRevision) refresh.disabled = false;
    }
  }
  function setSession(user) {
    const now = getSession();
    if (session?.id === user?.id && session?.role === user?.role &&
        session?.authorization === now?.authorization && !user?.passwordChangeRequired) return;
    revision++;
    attempt++;
    loadRevision++;
    settingsBusy = false;
    enabled = false;
    closeDevice();
    callId = null;
    challengeId = null;
    selected = [];
    session = user && ['senior', 'aidant'].includes(user.role) && !user.passwordChangeRequired ? now : null;
    list.replaceChildren();
    phone.value = '';
    code.value = '';
    consent.checked = false;
    phone.disabled = code.disabled = consent.disabled = false;
    document.getElementById('urgent-aidant-send-code').disabled = true;
    document.getElementById('urgent-aidant-confirm-code').disabled = true;
    document.getElementById('urgent-aidant-disable').disabled = false;
    status.textContent = settingsStatus.textContent = '';
    senior.hidden = session?.role !== 'senior';
    aidant.hidden = session?.role !== 'aidant';
    start.disabled = true;
    refresh.disabled = false;
    if (session) void load();
  }
  async function cancel() {
    const version = revision;
    const operation = ++attempt;
    const id = callId;
    callId = null;
    closeDevice();
    if (!id) return;
    busy = true;
    start.disabled = true;
    refresh.disabled = true;
    try {
      await request(`/api/urgent-calls/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
      if (current(version) && operation === attempt) message(status, 'Appel terminé. Cela ne confirme pas qu’une aide a été apportée.');
    } catch (error) {
      if (current(version) && operation === attempt) message(status, 'La fermeture de l’appel n’a pas été confirmée. Vérifiez la situation avant de rappeler.');
    } finally { if (current(version) && operation === attempt) closeDevice(); }
  }
  async function poll(version, id) {
    if (!current(version) || callId !== id || checking) return;
    checking = true;
    try {
      const result = await request(`/api/urgent-calls/${encodeURIComponent(id)}`);
      if (!current(version) || callId !== id) return;
      const labels = {
        prepared: 'Préparation de l’appel. Aucun aidant n’a encore accepté.',
        calling: 'Appel des aidants en cours. Aucun aidant n’a encore accepté.',
        accepted: 'Un aidant a accepté. Vérifiez que vous vous entendez.',
        unanswered: 'Aucun aidant n’a accepté. Appelez directement votre aidant ou les secours.',
        ended: 'Appel terminé. Cela ne confirme pas qu’une aide a été apportée.'
      };
      if (!labels[result.status]) throw new Error('État de l’appel inconnu.');
      message(status, labels[result.status]);
      if (['ended', 'unanswered'].includes(result.status)) {
        callId = null;
        closeDevice();
      }
    } catch (error) {
      if (current(version) && callId === id) {
        message(status, 'Le suivi de l’appel est indisponible. La réception n’est pas confirmée.');
      }
    } finally { if (current(version) && callId === id) checking = false; }
  }
  start.addEventListener('click', async () => {
    if (busy || !session || selected.length === 0) return;
    const version = revision;
    if (!window.confirm(translate('Confirmer l’appel urgent aux aidants sélectionnés ? Leur téléphone peut sonner. Cette fonction ne remplace pas les secours.')) ||
        !current(version)) return;
    const operation = ++attempt;
    busy = true;
    start.disabled = true;
    refresh.disabled = true;
    list.querySelectorAll('input').forEach(input => { input.disabled = true; });
    end.hidden = false;
    message(status, 'Préparation de l’appel. Autorisez le microphone si votre appareil le demande.');
    let localDevice;
    try {
      const result = await request('/api/urgent-calls', {
        method: 'POST', body: { aidantIds: [...selected], confirmed: true }
      });
      if (!current(version)) return;
      if (!busy || operation !== attempt) {
        try {
          await request(`/api/urgent-calls/${encodeURIComponent(result.callId)}/cancel`, { method: 'POST' });
        } catch (error) {
          if (current(version)) message(status, 'La fermeture de l’appel annulé n’a pas été confirmée. Vérifiez avant de rappeler.');
        }
        return;
      }
      callId = result.callId;
      localDevice = new Device(result.token, { closeProtection: true });
      device = localDevice;
      localDevice.on('error', () => {
        if (current(version) && device === localDevice) {
          message(status, 'L’appel rencontre une erreur. Sa réception n’est pas confirmée. Raccrochez avant de réessayer.');
        }
      });
      const call = await localDevice.connect({ params: { RequestId: result.callId } });
      if (!current(version) || device !== localDevice) {
        call.disconnect();
        localDevice.destroy();
        return;
      }
      call.on('disconnect', () => { if (current(version) && device === localDevice) void cancel(); });
      call.on('error', () => {
        if (current(version) && device === localDevice) message(status, 'L’appel a rencontré une erreur. Raccrochez et appelez directement votre aidant si nécessaire.');
      });
      timer = setInterval(() => { void poll(version, result.callId); }, 2000);
      void poll(version, result.callId);
    } catch (error) {
      if (current(version) && operation === attempt) {
        const id = callId;
        closeDevice();
        if (id) {
          busy = true;
          start.disabled = true;
          refresh.disabled = true;
          list.querySelectorAll('input').forEach(input => { input.disabled = true; });
          try {
            await request(`/api/urgent-calls/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
            if (!current(version) || operation !== attempt) return;
            callId = null;
          } catch (cleanupError) {
            if (current(version) && operation === attempt) {
              callId = null;
              message(status, 'La fermeture de l’appel n’a pas été confirmée. Vérifiez avant de rappeler.');
            }
            return;
          } finally {
            if (current(version) && operation === attempt) closeDevice();
          }
        }
        message(status, translate('Impossible de lancer l’appel : {error} Appelez directement votre aidant ou les secours.')
          .replace('{error}', error.message));
      }
    } finally {
      if (current(version) && operation === attempt && !busy) list.querySelectorAll('input').forEach(input => { input.disabled = !enabled; });
    }
  });
  end.addEventListener('click', () => { void cancel(); });
  refresh.addEventListener('click', () => {
    if (!busy && session?.role === 'senior') void load();
  });
  for (const [id, path] of [['urgent-aidant-send-code', '/api/urgent-calls/verification'],
    ['urgent-aidant-confirm-code', '/api/urgent-calls/verification/confirm'],
    ['urgent-aidant-disable', '/api/urgent-calls/preferences']]) {
    document.getElementById(id).addEventListener('click', async event => {
      const version = revision;
      if (!session || session.role !== 'aidant' || settingsBusy) return;
      settingsBusy = true;
      phone.disabled = code.disabled = consent.disabled = true;
      for (const control of ['urgent-aidant-send-code', 'urgent-aidant-confirm-code', 'urgent-aidant-disable']) {
        document.getElementById(control).disabled = true;
      }
      try {
        const disabling = id === 'urgent-aidant-disable';
        const body = id === 'urgent-aidant-send-code' ? { phone: phone.value.trim(), consent: consent.checked }
          : { challengeId, code: code.value.trim(), consent: consent.checked };
        const result = await request(path, { method: disabling ? 'DELETE' : 'POST', ...(!disabling ? { body } : {}) });
        if (!current(version)) return;
        if (id === 'urgent-aidant-send-code') {
          challengeId = result.challengeId;
          code.value = '';
          document.getElementById('urgent-aidant-confirm-code').disabled = false;
          message(settingsStatus, 'Code envoyé par SMS. Les appels ne sont pas encore autorisés.');
        } else {
          challengeId = null;
          code.value = '';
          await load();
          if (disabling && current(version)) message(settingsStatus, 'Appels désactivés. Un appel déjà lancé peut encore sonner.');
        }
      } catch (error) {
        if (current(version)) message(settingsStatus, error.message);
      } finally {
        if (current(version)) {
          settingsBusy = false;
          phone.disabled = code.disabled = consent.disabled = false;
          document.getElementById('urgent-aidant-send-code').disabled = !enabled;
          document.getElementById('urgent-aidant-confirm-code').disabled = !challengeId;
          document.getElementById('urgent-aidant-disable').disabled = false;
        }
      }
    });
  }
  phone.addEventListener('input', () => {
    challengeId = null;
    code.value = '';
    document.getElementById('urgent-aidant-confirm-code').disabled = true;
  });
  window.addEventListener('pagehide', () => { revision++; closeDevice(); });
  return { setSession };
}

window.createUrgentCallUi = createUrgentCallUi;
