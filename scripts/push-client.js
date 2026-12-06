import { PushNotifications } from '@capacitor/push-notifications';
import { Browser } from '@capacitor/browser';

window.openExternalPage = async url => Browser.open({ url });
window.openCalendarAuthorization = window.openExternalPage;

if (window.Capacitor?.isNativePlatform()) {
  PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
    window.pendingPushNotificationId = notification.data?.notificationId;
    window.dispatchEvent(new Event('generation-notification-opened'));
  }).catch(error => console.error('Impossible de suivre l’ouverture des notifications :', error));
}

window.requestNativePushPermission = async (automatic = false) => {
  let permission = await PushNotifications.checkPermissions();
  if (permission.receive !== 'granted' && (!automatic || permission.receive === 'prompt')) {
    permission = await PushNotifications.requestPermissions();
  }
  return permission.receive;
};

window.registerNativePush = async (serverUrl, sessionToken, isCurrentSession = () => true) => {
  if (window.Capacitor?.getPlatform?.() === 'ios') {
    throw new Error('Les notifications sur l’application iPhone ne sont pas encore disponibles.');
  }
  if (await window.requestNativePushPermission() !== 'granted') {
    throw new Error('Autorisez les notifications dans les réglages de votre appareil.');
  }
  if (!isCurrentSession()) throw new Error('La session a changé pendant l’activation des notifications.');

  return new Promise(async (resolve, reject) => {
    let registrationListener;
    let errorListener;
    let finished = false;
    let installingListener = false;
    let pendingEvent;
    const dispatch = callback => {
      if (installingListener) {
        if (!pendingEvent) pendingEvent = callback;
        return;
      }
      return callback();
    };
    const dispatchPending = () => {
      installingListener = false;
      const callback = pendingEvent;
      pendingEvent = undefined;
      if (callback) void callback();
    };
    const finish = () => {
      if (finished) return false;
      finished = true;
      return true;
    };
    const cleanup = async () => {
      clearTimeout(timeout);
      const listeners = [registrationListener, errorListener].filter(Boolean);
      registrationListener = undefined;
      errorListener = undefined;
      if (!listeners.length) return;
      let cleanupTimeout;
      try {
        const results = await Promise.race([
          Promise.allSettled(listeners.map(listener => Promise.resolve().then(() => listener.remove()))),
          new Promise((_, reject) => {
            cleanupTimeout = setTimeout(() => reject(new Error('Le nettoyage des écouteurs push a expiré.')), 5000);
          })
        ]);
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      } finally {
        clearTimeout(cleanupTimeout);
      }
    };
    const cleanupAfterFailure = async () => {
      try {
        await cleanup();
      } catch (error) {
        console.error('Nettoyage des écouteurs push impossible :', error);
      }
    };
    const timeout = setTimeout(async () => {
      if (!finish()) return;
      await cleanupAfterFailure();
      reject(new Error('Le service push n’a pas répondu.'));
    }, 20000);
    try {
      installingListener = true;
      registrationListener = await PushNotifications.addListener('registration', ({ value }) => dispatch(async () => {
        if (!finish()) return;
        try {
          await cleanup();
          if (!isCurrentSession()) throw new Error('La session a changé pendant l’activation des notifications.');
          const response = await fetch(`${serverUrl}/api/notifications/push-subscriptions`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${sessionToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              platform: window.Capacitor.getPlatform(),
              token: value,
              language: document.documentElement.lang === 'en' ? 'en' : 'fr'
            })
          });
          if (!response.ok) throw new Error('Impossible d’enregistrer cet appareil pour les notifications.');
          const result = await response.json();
          resolve({ platform: window.Capacitor.getPlatform(), token: value, registrationId: result.registrationId });
        } catch (error) {
          reject(error);
        }
      }));
      dispatchPending();
      if (finished) {
        await cleanupAfterFailure();
        return;
      }
      installingListener = true;
      errorListener = await PushNotifications.addListener('registrationError', error => dispatch(async () => {
        if (!finish()) return;
        await cleanupAfterFailure();
        reject(new Error(error?.error || 'Échec de l’inscription aux notifications push.'));
      }));
      dispatchPending();
      if (finished) {
        await cleanupAfterFailure();
        return;
      }
      await PushNotifications.register();
    } catch (error) {
      if (!finish()) {
        console.error('Initialisation des notifications push devenue obsolète :', error);
        await cleanupAfterFailure();
        return;
      }
      await cleanupAfterFailure();
      reject(error);
    }
  });
};

window.unregisterNativePush = async () => PushNotifications.unregister();
