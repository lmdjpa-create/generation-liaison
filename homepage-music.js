'use strict';

(function initialiserMusiqueAccueil() {
    const container = document.querySelector('.homepage-music');
    if (!container) return;
    const primary = document.getElementById('homepage-music-primary');
    const secondary = document.getElementById('homepage-music-secondary');
    const toggle = document.getElementById('homepage-music-toggle');
    const volume = document.getElementById('homepage-music-volume');
    const status = document.getElementById('homepage-music-status');
    if (!primary || !secondary || !toggle || !volume || !status) return;

    let active = primary;
    let standby = secondary;
    let gapTimer = null;
    let playing = false;
    let revision = 0;
    let statusMessage = 'Musique en pause.';
    const gapSeconds = 1;
    const targetVolume = () => Number(volume.value) / 100;

    primary.loop = false;
    secondary.loop = false;
    primary.volume = targetVolume();
    secondary.volume = 0;

    function actualiserTextes() {
        const traduire = window.generationLiaisonTranslate || (text => text);
        toggle.setAttribute('aria-pressed', String(playing));
        toggle.textContent = traduire(playing ? 'Mettre la musique en pause' : 'Écouter la musique');
        status.textContent = traduire(statusMessage);
    }

    function afficherEtat() {
        statusMessage = playing
            ? 'Musique en écoute. Une pause d’une seconde séparera chaque passage.'
            : 'Musique en pause.';
        actualiserTextes();
    }

    function afficherMessage(message) {
        statusMessage = message;
        actualiserTextes();
    }

    window.addEventListener('generationliaisonlanguagechange', actualiserTextes);

    function annulerAttente() {
        if (gapTimer !== null) {
            clearTimeout(gapTimer);
            gapTimer = null;
        }
    }

    toggle.addEventListener('click', async () => {
        if (playing) {
            playing = false;
            revision++;
            annulerAttente();
            primary.pause();
            secondary.pause();
            afficherEtat();
            return;
        }
        const currentRevision = ++revision;
        playing = true;
        active.volume = targetVolume();
        try {
            await active.play();
            if (currentRevision !== revision) return;
            active.volume = targetVolume();
            standby.pause();
            standby.currentTime = 0;
            standby.volume = 0;
            afficherEtat();
        } catch (error) {
            if (currentRevision !== revision) return;
            playing = false;
            console.error('Lecture de la musique impossible.', error);
            afficherMessage('La lecture a été refusée par le navigateur. Appuyez de nouveau sur Écouter.');
        }
    });

    volume.addEventListener('input', () => {
        const target = targetVolume();
        active.volume = target;
        standby.volume = 0;
    });

    for (const audio of [primary, secondary]) {
        audio.addEventListener('error', () => {
            if (!playing || audio !== active || gapTimer !== null) return;
            playing = false;
            revision++;
            annulerAttente();
            primary.pause();
            secondary.pause();
            console.error('Erreur pendant la lecture de la musique.', audio.error);
            afficherMessage('Lecture indisponible. Appuyez de nouveau sur Écouter.');
        });
        audio.addEventListener('ended', () => {
            if (audio !== active || !playing || gapTimer !== null) return;
            audio.pause();
            audio.currentTime = 0;
            audio.volume = 0;
            standby.volume = 0;
            afficherMessage('Pause d’une seconde avant la reprise de la musique.');
            const currentRevision = revision;
            gapTimer = setTimeout(async () => {
                gapTimer = null;
                if (!playing || currentRevision !== revision) return;
                standby.currentTime = 0;
                standby.volume = targetVolume();
                try {
                    await standby.play();
                    if (!playing || currentRevision !== revision) return;
                    active = standby;
                    standby = audio;
                    active.volume = targetVolume();
                    standby.pause();
                    standby.currentTime = 0;
                    standby.volume = 0;
                    afficherEtat();
                } catch (error) {
                    if (currentRevision !== revision) return;
                    playing = false;
                    console.error('Lecture de la boucle musicale impossible.', error);
                    afficherMessage('Lecture indisponible. Appuyez de nouveau sur Écouter.');
                }
            }, gapSeconds * 1000);
        });
    }

    afficherEtat();
})();
