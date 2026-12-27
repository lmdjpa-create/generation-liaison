(function () {
  function createLostPersonUi({
    request: sendRequest, getSession, capturePosition, foregroundReady, inspectAndroid = null, onReady = () => {},
    labelPerson = person => person.name || [person.first_name, person.last_name].filter(Boolean).join(' ')
  }) {
    const element = id => document.getElementById(`lost-person-${id}`);
    const translate = text => window.generationLiaisonTranslate?.(text) || text;
    const card = element('settings');
    const seniorPanel = element('senior');
    const requesterPanel = element('requester');
    const recipientList = element('recipient-list');
    const target = element('target');
    const status = element('status');
    const positionText = element('position');
    const consentStatus = element('consent-status');
    const recipientStatus = element('recipient-status');
    const mapLink = element('map');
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
    const androidSettings = element('android-settings');
    const androidCheck = element('android-check');
    const androidStatus = element('android-status');
    let session = null;
    let revision = 0;
    let loadRevision = 0;
    let eventId = null;
    let consented = false;
    let busy = false;
    let consentVersion = null;
    let captureRevision = 0;
    let announced = false;
    let refreshTimer = null;
    let staleTimer = null;
    let recipientEdits = 0;
    let recipientDirty = false;
    let targetLoading = false;
    let targetChosen = false;
    let androidInspection = 0;
    let androidInspectBusy = false;
    const requests = new Set();

    async function request(path, options = {}) {
      const controller = new AbortController();
      requests.add(controller);
      const timer = setTimeout(() => controller.abort('timeout'), 15000);
      try {
        return await sendRequest(path, { ...options, signal: controller.signal });
      } catch (error) {
        if (controller.signal.aborted) throw new Error('La requête a été interrompue ou a dépassé le délai. Actualisez pour vérifier son résultat avant de réessayer.');
        throw error;
      } finally {
        clearTimeout(timer);
        requests.delete(controller);
      }
    }

    function clearPosition() {
      clearTimeout(staleTimer);
      staleTimer = null;
      positionText.textContent = '';
      mapLink.hidden = true;
      mapLink.removeAttribute('href');
    }

    function scheduleRefresh() {
      clearTimeout(refreshTimer);
      refreshTimer = null;
      if (!session || card.hidden || !card.querySelector('details').open ||
          document.visibilityState === 'hidden' || busy || targetLoading) return;
      const version = revision;
      refreshTimer = setTimeout(async () => {
        if (!current(version) || busy || targetLoading || card.hidden ||
            !card.querySelector('details').open || document.visibilityState === 'hidden') return;
        await load({ automatic: true });
        if (current(version)) scheduleRefresh();
      }, 30000);
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        captureRevision++;
        androidInspection++;
        androidInspectBusy = false;
        androidStatus.textContent = '';
      }
      updateControls();
      scheduleRefresh();
    });
    card.querySelector('details').addEventListener('toggle', scheduleRefresh);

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
      clearPosition();
      clearTimeout(refreshTimer);
      refreshTimer = null;
      requests.forEach(controller => controller.abort('session_changed'));
      consentStatus.textContent = '';
      recipientStatus.textContent = '';
      element('recipient-empty').hidden = true;
      document.querySelectorAll('.real-location-link').forEach(link => { link.hidden = true; });
      consentConfirmation.checked = false;
      fieldset.disabled = true;
      seniorStart.disabled = true;
      updateLocation.hidden = true;
      requestButton.disabled = true;
      close.hidden = true;
      eventId = null;
      consented = false;
      busy = false;
      consentVersion = null;
      captureRevision++;
      announced = false;
      recipientEdits++;
      recipientDirty = false;
      targetLoading = false;
      targetChosen = false;
      androidInspection++;
      androidInspectBusy = false;
      androidSettings.hidden = true;
      androidStatus.textContent = '';
    }

    function updateControls() {
      androidSettings.hidden = session?.role !== 'senior' || typeof inspectAndroid !== 'function';
      androidCheck.disabled = androidInspectBusy || document.visibilityState === 'hidden';
      const ready = foregroundReady() === true;
      enable.disabled = busy || consented || !ready || !consentConfirmation.checked;
      disable.disabled = busy || !consented;
      fieldset.disabled = busy || !consented;
      seniorStart.disabled = busy || !consented || !ready || Boolean(eventId);
      updateLocation.hidden = session?.role !== 'senior' || !eventId;
      updateLocation.disabled = busy || !consented || !ready;
      requestButton.disabled = busy || targetLoading || !target.value || Boolean(eventId);
      target.disabled = busy;
      refresh.disabled = busy;
      close.disabled = busy;
      close.hidden = !eventId;
    }

    function renderPosition(result) {
      clearPosition();
      if (!result.position) {
        positionText.textContent = 'Aucune position disponible pour cette recherche.';
        return;
      }
      const position = result.position;
      const when = new Date(position.capturedAt);
      const time = Number.isFinite(when.getTime()) ? when.toLocaleString('fr-FR') : 'heure inconnue';
      const accuracy = typeof position.accuracyMeters === 'number' && Number.isFinite(position.accuracyMeters)
        ? `${Math.round(position.accuracyMeters)} m` : 'inconnue';
      const old = !Number.isFinite(when.getTime()) || Date.now() - when.getTime() >= 2 * 60 * 1000;
      positionText.textContent = `Dernière position connue : ${position.latitude}, ${position.longitude} · précision : ${accuracy} · relevée le ${time}.${old ? ' Position ancienne : elle ne représente pas forcément la position actuelle.' : ''}`;
      if (Number.isFinite(position.latitude) && position.latitude >= -90 && position.latitude <= 90 &&
          Number.isFinite(position.longitude) && position.longitude >= -180 && position.longitude <= 180) {
        const url = new URL('https://www.openstreetmap.org/');
        url.searchParams.set('mlat', position.latitude);
        url.searchParams.set('mlon', position.longitude);
        url.hash = `map=16/${position.latitude}/${position.longitude}`;
        mapLink.href = url.href;
        mapLink.hidden = false;
      }
      if (!old) {
        const version = revision;
        const activeEvent = eventId;
        staleTimer = setTimeout(() => {
          if (current(version) && eventId === activeEvent) renderPosition(result);
        }, Math.max(1, when.getTime() + 2 * 60 * 1000 - Date.now()));
      }
    }

    async function load({ automatic = false } = {}) {
      const version = revision;
      const loading = ++loadRevision;
      if (!session) return;
      try {
        const selectedTarget = session.role !== 'senior' ? target.value : '';
        const state = await request(`/api/lost-person/status${selectedTarget ? `?seniorUserId=${encodeURIComponent(selectedTarget)}` : ''}`);
        if (!current(version) || loading !== loadRevision) return;
        if (!state.enabled || state.mode !== 'web' || !state.consentVersion) {
          reset();
          return;
        }
        if (session.role !== 'senior' && targetChosen && !selectedTarget) {
          state.active = false;
          state.event = null;
        }
        card.hidden = false;
        consentVersion = state.consentVersion;
        document.querySelectorAll('.real-location-link').forEach(link => {
          link.hidden = link.dataset.locationRole !== session.role;
        });
        seniorPanel.hidden = session.role !== 'senior';
        requesterPanel.hidden = session.role === 'senior';
        eventId = state.active ? state.event?.id : null;
        if (session.role === 'senior') {
          const [consent, choices] = await Promise.all([
            request('/api/lost-person/consent'), automatic && announced ? null : request('/api/lost-person/recipients')
          ]);
          if (!current(version) || loading !== loadRevision) return;
          consented = consent.consented === true;
          consentStatus.textContent = !foregroundReady()
            ? 'Ouvrez le site en HTTPS dans un navigateur proposant la localisation.'
            : consented ? 'Autorisation enregistrée.' : 'La localisation n’est pas autorisée.';
          if (!consented) {
            recipientDirty = false;
            recipientStatus.textContent = '';
          }
          const checked = new Set([...recipientList.querySelectorAll('input:checked')].map(input => input.value));
          if (choices) {
            recipientList.replaceChildren();
            element('recipient-empty').hidden = choices.recipients.length !== 0;
          }
          for (const person of choices?.recipients || []) {
            const label = document.createElement('label');
            label.className = 'notification-choice';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.value = person.id;
            checkbox.checked = recipientDirty ? checked.has(person.id) : person.authorized === true;
            label.append(checkbox, document.createTextNode(` ${person.name}`));
            recipientList.append(label);
          }
        } else {
          const people = session.role === 'aidant'
            ? (await request('/api/senior-links')).links.filter(link => !link.suspended_at)
              .map(link => ({
                id: link.senior_user_id, name: labelPerson({
                  name: link.senior_name, roomNumber: link.roomNumber, floor: link.floor, wing: link.wing
                })
              }))
            : (await request('/api/establishment/residents')).residents
              .map(person => ({ id: person.id, name: labelPerson(person) }));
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
          status.textContent = 'Recherche en cours. La personne doit garder la page ouverte et partager sa position. Une position peut être ancienne ou indisponible.';
        } else {
          clearPosition();
          status.textContent = session.role !== 'senior' && !target.value
            ? 'Choisissez une personne à rechercher.' : 'Aucune recherche en cours.';
        }
        targetLoading = false;
        updateControls();
        if (!announced) {
          announced = true;
          onReady();
        }
        if (!automatic) scheduleRefresh();
      } catch (error) {
        if (current(version) && loading === loadRevision) {
          clearPosition();
          targetLoading = false;
          status.textContent = `Impossible de charger la recherche : ${error.message}`;
          updateControls();
          if (!automatic) scheduleRefresh();
        }
      }
    }

    async function run(action) {
      const version = revision;
      if (!current(version) || busy) return;
      busy = true;
      clearTimeout(refreshTimer);
      loadRevision++;
      updateControls();
      try {
        await action(version);
      } catch (error) {
        if (current(version)) {
          if ([401, 403, 404, 409].includes(error.status)) {
            eventId = null;
            clearPosition();
          }
          status.textContent = error.message;
        }
      } finally {
        if (current(version)) {
          busy = false;
          updateControls();
          scheduleRefresh();
        }
      }
    }

    androidCheck.addEventListener('click', async () => {
      if (card.hidden || androidSettings.hidden || androidCheck.disabled || !session || session.role !== 'senior') return;
      const version = revision;
      const checking = ++androidInspection;
      androidInspectBusy = true;
      androidStatus.textContent = translate('Vérification des réglages Android…');
      updateControls();
      let timeout;
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => inspectAndroid()),
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error('La vérification Android a dépassé le délai. Réessayez.')), 15000);
          })
        ]);
        if (!current(version) || checking !== androidInspection || document.visibilityState === 'hidden') return;
        if (!result || ['precise', 'approximate', 'background', 'locationEnabled', 'notificationsEnabled']
            .some(key => typeof result[key] !== 'boolean')) {
          throw new Error('La réponse Android est incomplète. Mettez l’application à jour et réessayez.');
        }
        androidStatus.textContent = [
          result.locationEnabled ? 'Localisation du téléphone : activée.' : 'Localisation du téléphone : désactivée.',
          result.precise ? 'Localisation : précise.' : result.approximate ? 'Localisation : approximative.' : 'Localisation : non autorisée.',
          result.background ? 'Localisation en arrière-plan : autorisée.' : 'Localisation en arrière-plan : non autorisée.',
          result.notificationsEnabled ? 'Notifications Android : activées.' : 'Notifications Android : désactivées.'
        ].map(translate).join(' ');
      } catch (error) {
        if (current(version) && checking === androidInspection && document.visibilityState !== 'hidden') {
          const message = typeof error?.message === 'string' && error.message
            ? error.message : 'La vérification Android est indisponible.';
          androidStatus.textContent = translate('Vérification Android impossible :') + ' ' + translate(message);
        }
      } finally {
        clearTimeout(timeout);
        if (current(version) && checking === androidInspection) {
          androidInspectBusy = false;
          updateControls();
        }
      }
    });

    consentConfirmation.addEventListener('change', updateControls);
    target.addEventListener('change', () => {
      loadRevision++;
      eventId = null;
      clearPosition();
      clearTimeout(refreshTimer);
      targetLoading = true;
      targetChosen = true;
      status.textContent = 'Chargement de la recherche…';
      updateControls();
      void load();
    });
    recipientList.addEventListener('change', () => {
      recipientDirty = true;
      recipientEdits++;
      recipientStatus.textContent = 'Choix modifiés : enregistrez-les pour appliquer les autorisations.';
    });
    mapLink.addEventListener('click', event => {
      if (!window.confirm(translate('Ouvrir OpenStreetMap transmet cette dernière position connue à ce service externe. Elle peut être ancienne. Voulez-vous continuer ?'))) event.preventDefault();
    });
    refresh.addEventListener('click', () => { void run(async () => load()); });
    enable.addEventListener('click', () => { void run(async version => {
      if (!consentConfirmation.checked || foregroundReady() !== true) throw new Error('Utilisez un navigateur sécurisé proposant la localisation.');
      await request('/api/lost-person/consent', { method: 'PUT', body: { consented: true, consentVersion } });
      if (!current(version)) return;
      await load();
    }); });
    disable.addEventListener('click', () => { void run(async version => {
      await request('/api/lost-person/consent', { method: 'PUT', body: { consented: false, consentVersion } });
      if (!current(version)) return;
      consented = false;
      eventId = null;
      clearPosition();
      recipientDirty = false;
      recipientStatus.textContent = '';
      consentConfirmation.checked = false;
      await load();
    }); });
    saveRecipients.addEventListener('click', () => { void run(async version => {
      const recipientIds = [...recipientList.querySelectorAll('input:checked')].map(input => input.value);
      const edits = recipientEdits;
      await request('/api/lost-person/recipients', { method: 'PUT', body: { recipientIds } });
      if (current(version)) {
        if (edits === recipientEdits) {
          recipientDirty = false;
          recipientStatus.textContent = 'Choix des personnes autorisées enregistré.';
        }
        status.textContent = 'Choix des personnes autorisées enregistré.';
      }
    }); });
    async function sendCurrentPosition(version) {
      if (!consented || foregroundReady() !== true || !eventId) throw new Error('La localisation n’est pas disponible ou autorisée.');
      if (document.visibilityState === 'hidden') throw new Error('Gardez la page visible pour partager votre position.');
      const capturing = captureRevision;
      const activeEvent = eventId;
      const position = await capturePosition();
      if (!current(version)) return;
      if (capturing !== captureRevision || document.visibilityState === 'hidden' || eventId !== activeEvent) {
        throw new Error('La page a été masquée : aucune nouvelle position n’a été envoyée. Réessayez avec la page visible.');
      }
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
      if (!consented || foregroundReady() !== true) throw new Error('La localisation n’est pas disponible ou autorisée.');
      if (document.visibilityState === 'hidden') throw new Error('Gardez la page visible pour partager votre position.');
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
      if (!eventId || !window.confirm(translate('Terminer la recherche et supprimer les positions enregistrées ?'))) return;
      await request(`/api/lost-person/events/${encodeURIComponent(eventId)}/close`, { method: 'POST', body: { reason: 'found' } });
      if (!current(version)) return;
      eventId = null;
      clearPosition();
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
      if (session && !user.passwordChangeRequired) {
        card.hidden = false;
        status.textContent = 'Chargement de la recherche…';
        void load();
      }
    }
    return { setSession };
  }
  window.createLostPersonUi = createLostPersonUi;
})();
