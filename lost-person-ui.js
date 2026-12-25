(function () {
  function createLostPersonUi({ request, getSession, capturePosition, backgroundReady }) {
    const element = id => document.getElementById(`lost-person-${id}`);
    const card = element('settings');
    const seniorPanel = element('senior');
    const requesterPanel = element('requester');
    const recipientList = element('recipient-list');
    const target = element('target');
    const status = element('status');
    const positionText = element('position');
    const consentStatus = element('consent-status');
    const consentConfirmation = element('consent-confirm');
    const fieldset = element('recipient-fieldset');
    const enable = element('enable');
    const disable = element('disable');
    const saveRecipients = element('save-recipients');
    const seniorStart = element('senior-start');
    const updateLocation = element('update-location');
    const requestButton = element('request');
    const refresh = element('refresh');
    const close = element('close');
    let session = null;
    let revision = 0;
    let loadRevision = 0;
    let eventId = null;
    let consented = false;
    let busy = false;

    function current(version) {
      const now = getSession();
      return version === revision && session && now?.id === session.id &&
        now?.role === session.role && now?.authorization === session.authorization;
    }

    function reset() {
      card.hidden = true;
      seniorPanel.hidden = true;
      requesterPanel.hidden = true;
      recipientList.replaceChildren();
      target.replaceChildren();
      status.textContent = '';
      positionText.textContent = '';
      consentStatus.textContent = '';
      consentConfirmation.checked = false;
      fieldset.disabled = true;
      seniorStart.disabled = true;
      updateLocation.hidden = true;
      requestButton.disabled = true;
      close.hidden = true;
      eventId = null;
      consented = false;
      busy = false;
    }

    function updateControls() {
      const ready = backgroundReady() === true;
      enable.disabled = busy || !ready || !consentConfirmation.checked;
      disable.disabled = busy || !consented;
      fieldset.disabled = busy || !consented;
      seniorStart.disabled = busy || !consented || !ready || Boolean(eventId);
      updateLocation.hidden = session?.role !== 'senior' || !eventId;
      updateLocation.disabled = busy || !consented || !ready;
      requestButton.disabled = busy || !target.value || Boolean(eventId);
      refresh.disabled = busy;
      close.disabled = busy;
      close.hidden = !eventId;
    }

    function renderPosition(result) {
      if (!result.position) {
        positionText.textContent = 'Aucune position disponible pour cette recherche.';
        return;
      }
      const position = result.position;
      const when = new Date(position.capturedAt);
      const time = Number.isFinite(when.getTime()) ? when.toLocaleString('fr-FR') : 'heure inconnue';
      const accuracy = typeof position.accuracyMeters === 'number' && Number.isFinite(position.accuracyMeters)
        ? `${Math.round(position.accuracyMeters)} m` : 'inconnue';
      positionText.textContent = `Dernière position connue : ${position.latitude}, ${position.longitude} · précision : ${accuracy} · relevée le ${time} · source : ${position.source === 'device' ? 'téléphone' : 'adresse'}.`;
    }

    async function load() {
      const version = revision;
      const loading = ++loadRevision;
      if (!session) return;
      try {
        const state = await request('/api/lost-person/status');
        if (!current(version) || loading !== loadRevision) return;
        if (!state.enabled) {
          reset();
          return;
        }
        card.hidden = false;
        seniorPanel.hidden = session.role !== 'senior';
        requesterPanel.hidden = session.role === 'senior';
        eventId = state.active ? state.event?.id : null;
        if (session.role === 'senior') {
          const [consent, choices] = await Promise.all([
            request('/api/lost-person/consent'), request('/api/lost-person/recipients')
          ]);
          if (!current(version) || loading !== loadRevision) return;
          consented = consent.consented === true;
          consentStatus.textContent = !backgroundReady()
            ? 'La localisation Android en arrière-plan n’est pas disponible sur cet appareil.'
            : consented ? 'Autorisation enregistrée.' : 'La localisation n’est pas autorisée.';
          recipientList.replaceChildren();
          for (const person of choices.recipients) {
            const label = document.createElement('label');
            label.className = 'notification-choice';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.value = person.id;
            checkbox.checked = person.authorized === true;
            label.append(checkbox, document.createTextNode(` ${person.name}`));
            recipientList.append(label);
          }
        } else {
          const people = session.role === 'aidant'
            ? (await request('/api/senior-links')).links.filter(link => !link.suspended_at)
              .map(link => ({ id: link.senior_user_id, name: link.senior_name }))
            : (await request('/api/establishment/residents')).residents
              .map(person => ({ id: person.id, name: `${person.first_name} ${person.last_name}`.trim() }));
          if (!current(version) || loading !== loadRevision) return;
          const previous = target.value;
          target.replaceChildren();
          const placeholder = document.createElement('option');
          placeholder.value = '';
          placeholder.textContent = 'Choisissez une personne';
          target.append(placeholder);
          for (const person of people) {
            const option = document.createElement('option');
            option.value = person.id;
            option.textContent = person.name;
            target.append(option);
          }
          const selected = state.active ? state.event?.senior_user_id : previous;
          target.value = people.some(person => person.id === selected) ? selected : '';
        }
        if (eventId) {
          const result = await request(`/api/lost-person/events/${encodeURIComponent(eventId)}/position`);
          if (!current(version) || loading !== loadRevision) return;
          renderPosition(result);
          status.textContent = 'Recherche en cours. Une position peut être ancienne ou indisponible.';
        } else {
          positionText.textContent = '';
          status.textContent = 'Aucune recherche en cours.';
        }
        updateControls();
      } catch (error) {
        if (current(version) && loading === loadRevision) {
          positionText.textContent = '';
          status.textContent = `Impossible de charger la recherche : ${error.message}`;
          updateControls();
        }
      }
    }

    async function run(action) {
      const version = revision;
      if (!current(version) || busy) return;
      busy = true;
      loadRevision++;
      updateControls();
      try {
        await action(version);
      } catch (error) {
        if (current(version)) status.textContent = error.message;
      } finally {
        if (current(version)) {
          busy = false;
          updateControls();
        }
      }
    }

    consentConfirmation.addEventListener('change', updateControls);
    target.addEventListener('change', updateControls);
    refresh.addEventListener('click', () => { void run(async () => load()); });
    enable.addEventListener('click', () => { void run(async version => {
      if (!consentConfirmation.checked || backgroundReady() !== true) throw new Error('Activez d’abord la localisation Android en arrière-plan sur cet appareil.');
      await request('/api/lost-person/consent', { method: 'PUT', body: { consented: true, consentVersion: '2026-12-24-v1' } });
      if (!current(version)) return;
      await load();
    }); });
    disable.addEventListener('click', () => { void run(async version => {
      await request('/api/lost-person/consent', { method: 'PUT', body: { consented: false, consentVersion: '2026-12-24-v1' } });
      if (!current(version)) return;
      await load();
    }); });
    saveRecipients.addEventListener('click', () => { void run(async version => {
      const recipientIds = [...recipientList.querySelectorAll('input:checked')].map(input => input.value);
      await request('/api/lost-person/recipients', { method: 'PUT', body: { recipientIds } });
      if (current(version)) status.textContent = 'Choix des personnes autorisées enregistré.';
    }); });
    async function sendCurrentPosition(version) {
      if (!consented || backgroundReady() !== true || !eventId) throw new Error('La localisation Android n’est pas disponible ou autorisée.');
      const position = await capturePosition();
      if (!current(version)) return;
      if (!Number.isFinite(position.timestamp)) throw new Error('L’heure du relevé GPS est indisponible.');
      await request(`/api/lost-person/events/${encodeURIComponent(eventId)}/positions`, {
        method: 'POST',
        body: {
          latitude: position.latitude, longitude: position.longitude, accuracyMeters: position.accuracy,
          capturedAt: new Date(position.timestamp).toISOString(), source: 'device'
        }
      });
      if (current(version)) await load();
    }
    seniorStart.addEventListener('click', () => { void run(async version => {
      if (!consented || backgroundReady() !== true) throw new Error('La localisation Android n’est pas disponible ou autorisée.');
      const result = await request('/api/lost-person/events', { method: 'POST', body: {} });
      if (!current(version)) return;
      eventId = result.eventId;
      status.textContent = 'Recherche ouverte. Acquisition de votre position…';
      try {
        await sendCurrentPosition(version);
      } catch (error) {
        throw new Error(`Recherche ouverte, mais position non envoyée : ${error.message}`);
      }
    }); });
    updateLocation.addEventListener('click', () => { void run(sendCurrentPosition); });
    requestButton.addEventListener('click', () => { void run(async version => {
      if (!target.value) throw new Error('Choisissez une personne.');
      const result = await request('/api/lost-person/requests', { method: 'POST', body: { seniorUserId: target.value } });
      if (!current(version)) return;
      eventId = result.eventId;
      await load();
    }); });
    close.addEventListener('click', () => { void run(async version => {
      if (!eventId || !window.confirm('Terminer la recherche et supprimer les positions enregistrées ?')) return;
      await request(`/api/lost-person/events/${encodeURIComponent(eventId)}/close`, { method: 'POST', body: { reason: 'found' } });
      if (!current(version)) return;
      await load();
    }); });

    function setSession(user) {
      const now = getSession();
      if (user && session?.id === user.id && session.role === user.role && session.authorization === now?.authorization) return;
      revision++;
      loadRevision++;
      reset();
      session = user && ['senior', 'aidant', 'establishment'].includes(user.role) && now?.authorization
        ? { id: user.id, role: user.role, authorization: now.authorization } : null;
      if (session && !user.passwordChangeRequired) void load();
    }
    return { setSession };
  }
  window.createLostPersonUi = createLostPersonUi;
})();
