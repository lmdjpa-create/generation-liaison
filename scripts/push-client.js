import { PushNotifications } from '@capacitor/push-notifications';
import { Browser } from '@capacitor/browser';

window.openCalendarAuthorization = async url => Browser.open({ url });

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
    const cleanup = async () => {
      clearTimeout(timeout);
      await registrationListener?.remove();
      await errorListener?.remove();
    };
    const timeout = setTimeout(async () => {
      await cleanup();
      reject(new Error('Le service push n’a pas répondu.'));
    }, 20000);
    try {
      registrationListener = await PushNotifications.addListener('registration', async ({ value }) => {
        await cleanup();
        try {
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
      });
      errorListener = await PushNotifications.addListener('registrationError', async error => {
        await cleanup();
        reject(new Error(error?.error || 'Échec de l’inscription aux notifications push.'));
      });
      await PushNotifications.register();
    } catch (error) {
      await cleanup();
      reject(error);
    }
  });
};

window.unregisterNativePush = async () => PushNotifications.unregister();
