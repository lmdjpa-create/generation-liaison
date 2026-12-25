package com.generationliaison.app;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import androidx.core.content.ContextCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class LostPersonDebugLocationServiceTest {
    private StatusBarNotification currentNotification(Context context) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        for (StatusBarNotification notification : manager.getActiveNotifications()) {
            if (notification.getId() == LostPersonDebugLocationService.NOTIFICATION_ID) return notification;
        }
        return null;
    }

    private StatusBarNotification waitForNotification(Context context) throws InterruptedException {
        long deadline = SystemClock.elapsedRealtime() + 10000;
        StatusBarNotification notification;
        while ((notification = currentNotification(context)) == null && SystemClock.elapsedRealtime() < deadline) {
            Thread.sleep(100);
        }
        return notification;
    }

    private String evaluate(ActivityScenario<MainActivity> scenario, String script) throws Exception {
        CountDownLatch completed = new CountDownLatch(1);
        AtomicReference<String> value = new AtomicReference<>();
        scenario.onActivity(activity -> activity.getBridge().getWebView().evaluateJavascript(script, result -> {
            value.set(result);
            completed.countDown();
        }));
        assertTrue("La page Android ne répond pas.", completed.await(5, TimeUnit.SECONDS));
        return value.get();
    }

    @Test
    public void capacitorBridgeStartsForegroundCapture() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            try {
                long pageDeadline = SystemClock.elapsedRealtime() + 20000;
                while (SystemClock.elapsedRealtime() < pageDeadline &&
                        !"true".equals(evaluate(scenario, "typeof window.GenerationLiaisonLostPersonPermission !== 'undefined'"))) {
                    Thread.sleep(200);
                }
                assertEquals("Le pont de localisation n'est pas chargé.", "true",
                    evaluate(scenario, "typeof window.GenerationLiaisonLostPersonPermission !== 'undefined'"));
                assertEquals("Le téléphone doit être déverrouillé et l'application visible.", "true",
                    evaluate(scenario, "document.hasFocus()"));
                evaluate(scenario, "(function(){window.__gpsTest='waiting';" +
                    "window.GenerationLiaisonLostPersonPermission.startDebugFix().then(function(p){" +
                    "window.__gpsTest=Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&" +
                    "Number.isFinite(p.accuracy)&&p.accuracy>=0&&Number.isFinite(p.timestamp)?'ok':'invalid';" +
                    "}).catch(function(e){var m=String(e&&e.message||'');" +
                    "window.__gpsTest=m.startsWith('Ouvrez l’application')?'app-not-ready':" +
                    "m.startsWith('Notification de localisation désactivée pendant')?'notification-lost':" +
                    "m.startsWith('Notification de localisation désactivée')?'notification-disabled':" +
                    "m.startsWith('Localisation précise ou notification Android indisponible')?'permissions-unavailable':" +
                    "m.startsWith('Aucune position GPS récente')?'no-fix':" +
                    "/pas répondu|expiré/i.test(m)?'timeout':'other-error';});return true;})()");
                long deadline = SystemClock.elapsedRealtime() + 40000;
                String result = "\"waiting\"";
                while (SystemClock.elapsedRealtime() < deadline && "\"waiting\"".equals(result)) {
                    Thread.sleep(250);
                    result = evaluate(scenario, "window.__gpsTest");
                }
                assertEquals("Le pont Android n'a pas renvoyé un relevé valide.", "\"ok\"", result);
            } finally {
                context.stopService(new Intent(context, LostPersonDebugLocationService.class));
            }
        }
    }

    @Test
    public void capacitorBridgeStopsForegroundCapture() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            try {
                long pageDeadline = SystemClock.elapsedRealtime() + 20000;
                while (SystemClock.elapsedRealtime() < pageDeadline &&
                        !"true".equals(evaluate(scenario, "typeof window.GenerationLiaisonLostPersonPermission !== 'undefined'"))) {
                    Thread.sleep(200);
                }
                assertEquals("Le pont de localisation n'est pas chargé.", "true",
                    evaluate(scenario, "typeof window.GenerationLiaisonLostPersonPermission !== 'undefined'"));
                assertEquals("Le téléphone doit être déverrouillé et l'application visible.", "true",
                    evaluate(scenario, "document.hasFocus()"));
                evaluate(scenario, "(function(){window.__gpsTest='waiting';window.__gpsStop='waiting';" +
                    "window.GenerationLiaisonLostPersonPermission.startDebugFix().then(function(){" +
                    "window.__gpsTest='completed';}).catch(function(e){" +
                    "var m=String(e&&e.message||'');window.__gpsTest=m==='Relevé de test interrompu.'?'interrupted':" +
                    "m.startsWith('Ouvrez l’application')?'app-not-ready':" +
                    "m.startsWith('Notification de localisation désactivée')?'notification-disabled':" +
                    "m.startsWith('Aucune position GPS récente')?'no-fix':'other-error';});return true;})()");
                StatusBarNotification active = waitForNotification(context);
                assertNotNull("La notification de relevé n'est pas apparue : " + evaluate(scenario, "window.__gpsTest"), active);
                evaluate(scenario, "(function(){window.GenerationLiaisonLostPersonPermission.stopDebugFix()" +
                    ".then(function(){window.__gpsStop='stopped';}).catch(function(){window.__gpsStop='error';});return true;})()");
                long deadline = SystemClock.elapsedRealtime() + 10000;
                String stop = "\"waiting\"";
                String capture = "\"waiting\"";
                while (SystemClock.elapsedRealtime() < deadline &&
                        ("\"waiting\"".equals(stop) || "\"waiting\"".equals(capture))) {
                    Thread.sleep(100);
                    stop = evaluate(scenario, "window.__gpsStop");
                    capture = evaluate(scenario, "window.__gpsTest");
                }
                assertEquals("L'arrêt via le pont Android a échoué.", "\"stopped\"", stop);
                assertEquals("Le relevé arrêté n'a pas été rejeté.", "\"interrupted\"", capture);
                long notificationDeadline = SystemClock.elapsedRealtime() + 5000;
                while (currentNotification(context) != null && SystemClock.elapsedRealtime() < notificationDeadline) {
                    Thread.sleep(100);
                }
                assertNull("La notification reste présente après l'arrêt.", currentNotification(context));
            } finally {
                context.stopService(new Intent(context, LostPersonDebugLocationService.class));
            }
        }
    }

    @Test
    public void notificationStopCancelsCapture() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        CountDownLatch completed = new CountDownLatch(1);
        AtomicInteger resultCode = new AtomicInteger(-1);
        AtomicReference<Bundle> resultData = new AtomicReference<>();
        ResultReceiver receiver = new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override
            protected void onReceiveResult(int code, Bundle data) {
                resultCode.set(code);
                resultData.set(data);
                completed.countDown();
            }
        };
        Intent service = new Intent(context, LostPersonDebugLocationService.class)
            .setAction(LostPersonDebugLocationService.ACTION_START)
            .putExtra(LostPersonDebugLocationService.EXTRA_RECEIVER, receiver)
            .putExtra("deadline", SystemClock.elapsedRealtime() + 35000);
        try (ActivityScenario<MainActivity> ignored = ActivityScenario.launch(MainActivity.class)) {
            try {
                assertNotNull("Le service de relevé est indisponible.", context.startService(service));
                StatusBarNotification active = waitForNotification(context);
                assertNotNull("La notification de relevé n'est pas apparue.", active);
                Notification.Action[] actions = active.getNotification().actions;
                assertNotNull("La notification n'a pas d'action d'arrêt.", actions);
                assertEquals(1, actions.length);
                assertNotNull(actions[0].actionIntent);
                actions[0].actionIntent.send();
                assertTrue("L'arrêt n'a pas répondu.", completed.await(10, TimeUnit.SECONDS));
                assertEquals(1, resultCode.get());
                Bundle result = resultData.get();
                assertNotNull(result);
                assertEquals("Relevé de test arrêté.", result.getString("error"));
                assertFalse(result.containsKey("latitude"));
                assertFalse(result.containsKey("longitude"));
                long deadline = SystemClock.elapsedRealtime() + 5000;
                while (currentNotification(context) != null && SystemClock.elapsedRealtime() < deadline) {
                    Thread.sleep(100);
                }
                assertNull("La notification reste présente après l'arrêt.", currentNotification(context));
            } finally {
                context.stopService(service);
            }
        }
    }

    @Test
    public void disablingNotificationChannelStopsCapture() throws Exception {
        assumeTrue(android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O);
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        // Channel settings persist; run this test only in the disposable verification app.
        assumeTrue(context.getPackageName().endsWith(".verification"));
        CountDownLatch completed = new CountDownLatch(1);
        AtomicInteger resultCode = new AtomicInteger(-1);
        AtomicReference<Bundle> resultData = new AtomicReference<>();
        ResultReceiver receiver = new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override
            protected void onReceiveResult(int code, Bundle data) {
                resultCode.set(code);
                resultData.set(data);
                completed.countDown();
            }
        };
        Intent service = new Intent(context, LostPersonDebugLocationService.class)
            .setAction(LostPersonDebugLocationService.ACTION_START)
            .putExtra(LostPersonDebugLocationService.EXTRA_RECEIVER, receiver)
            .putExtra("deadline", SystemClock.elapsedRealtime() + 35000);
        try (ActivityScenario<MainActivity> ignored = ActivityScenario.launch(MainActivity.class)) {
            try {
                assertNotNull("Le service de relevé est indisponible.", context.startService(service));
                StatusBarNotification active = waitForNotification(context);
                assertNotNull("La notification de relevé n'est pas apparue.", active);
                NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                NotificationChannel channel = manager.getNotificationChannel(active.getNotification().getChannelId());
                assertNotNull(channel);
                channel.setImportance(NotificationManager.IMPORTANCE_NONE);
                manager.createNotificationChannel(channel);
                assertEquals("Le canal de test n'a pas été désactivé.", NotificationManager.IMPORTANCE_NONE,
                    manager.getNotificationChannel(channel.getId()).getImportance());
                assertTrue("La désactivation n'a pas interrompu le relevé.", completed.await(10, TimeUnit.SECONDS));
                assertEquals(1, resultCode.get());
                Bundle result = resultData.get();
                assertNotNull(result);
                assertEquals("Notification de localisation désactivée pendant le relevé.", result.getString("error"));
                assertFalse(result.containsKey("latitude"));
                assertFalse(result.containsKey("longitude"));
            } finally {
                context.stopService(service);
            }
        }
    }

    @Test
    public void missingLocationOrNotificationPermissionRejectsCapture() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        boolean precise = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        boolean notifications = NotificationManagerCompat.from(context).areNotificationsEnabled();
        assumeTrue("Cette vérification nécessite une autorisation manquante.", !precise || !notifications);
        CountDownLatch completed = new CountDownLatch(1);
        AtomicInteger resultCode = new AtomicInteger(-1);
        AtomicReference<Bundle> resultData = new AtomicReference<>();
        ResultReceiver receiver = new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override
            protected void onReceiveResult(int code, Bundle data) {
                resultCode.set(code);
                resultData.set(data);
                completed.countDown();
            }
        };
        Intent service = new Intent(context, LostPersonDebugLocationService.class)
            .setAction(LostPersonDebugLocationService.ACTION_START)
            .putExtra(LostPersonDebugLocationService.EXTRA_RECEIVER, receiver)
            .putExtra("deadline", SystemClock.elapsedRealtime() + 35000);
        try (ActivityScenario<MainActivity> ignored = ActivityScenario.launch(MainActivity.class)) {
            try {
                assertNotNull("Le service de relevé est indisponible.", context.startService(service));
                assertTrue("Le service n'a pas répondu au refus.", completed.await(10, TimeUnit.SECONDS));
                Bundle result = resultData.get();
                assertNotNull(result);
                assertEquals(1, resultCode.get());
                assertNotNull(result.getString("error"));
                assertFalse(result.containsKey("latitude"));
                assertFalse(result.containsKey("longitude"));
            } finally {
                context.stopService(service);
            }
        }
    }

    @Test
    public void nativePublishNotificationCanStopCapture() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assumeTrue(context.getPackageName().endsWith(".verification"));
        new LostPersonDebugVault(context).clear();
        CountDownLatch completed = new CountDownLatch(1);
        AtomicInteger resultCode = new AtomicInteger(-1);
        AtomicReference<Bundle> resultData = new AtomicReference<>();
        ResultReceiver receiver = new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override
            protected void onReceiveResult(int code, Bundle data) {
                resultCode.set(code);
                resultData.set(data);
                completed.countDown();
            }
        };
        Intent service = new Intent(context, LostPersonDebugLocationService.class)
            .setAction(LostPersonDebugLocationService.ACTION_START_NATIVE_PUBLISH)
            .putExtra(LostPersonDebugLocationService.EXTRA_RECEIVER, receiver)
            .putExtra("deadline", SystemClock.elapsedRealtime() + 35000);
        try (ActivityScenario<MainActivity> ignored = ActivityScenario.launch(MainActivity.class)) {
            try {
                assertNotNull(context.startService(service));
                StatusBarNotification active = waitForNotification(context);
                assertNotNull("La notification de test n'est pas apparue.", active);
                assertTrue(active.getNotification().extras.getCharSequence(Notification.EXTRA_TEXT).toString()
                    .contains("peut être transmise"));
                assertNotNull(active.getNotification().actions);
                active.getNotification().actions[0].actionIntent.send();
                assertTrue("L'arrêt n'a pas répondu.", completed.await(10, TimeUnit.SECONDS));
                assertEquals(1, resultCode.get());
                Bundle result = resultData.get();
                assertNotNull(result);
                assertEquals("Relevé de test arrêté.", result.getString("error"));
                assertFalse(result.containsKey("latitude"));
                assertFalse(result.containsKey("longitude"));
            } finally {
                context.stopService(service);
            }
        }
    }

    @Test
    public void nativePublishDoesNotExposeLocationWithoutGrant() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assumeTrue(context.getPackageName().endsWith(".verification"));
        new LostPersonDebugVault(context).clear();
        CountDownLatch completed = new CountDownLatch(1);
        AtomicInteger resultCode = new AtomicInteger(-1);
        AtomicReference<Bundle> resultData = new AtomicReference<>();
        ResultReceiver receiver = new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override
            protected void onReceiveResult(int code, Bundle data) {
                resultCode.set(code);
                resultData.set(data);
                completed.countDown();
            }
        };
        Intent service = new Intent(context, LostPersonDebugLocationService.class)
            .setAction(LostPersonDebugLocationService.ACTION_START_NATIVE_PUBLISH)
            .putExtra(LostPersonDebugLocationService.EXTRA_RECEIVER, receiver)
            .putExtra("deadline", SystemClock.elapsedRealtime() + 35000);
        try (ActivityScenario<MainActivity> ignored = ActivityScenario.launch(MainActivity.class)) {
            try {
                assertNotNull("Le service de relevé est indisponible.", context.startService(service));
                assertTrue("Le relevé natif n'a pas répondu.", completed.await(45, TimeUnit.SECONDS));
                Bundle result = resultData.get();
                assertNotNull(result);
                assertEquals(1, resultCode.get());
                assertTrue(result.getString("error", "").startsWith("Transmission de test impossible"));
                assertFalse(result.containsKey("latitude"));
                assertFalse(result.containsKey("longitude"));
                assertFalse(result.containsKey("accuracy"));
                assertFalse(result.containsKey("timestamp"));
            } finally {
                context.stopService(service);
            }
        }
    }

    @Test
    public void foregroundCaptureReturnsARecentFix() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        CountDownLatch completed = new CountDownLatch(1);
        AtomicInteger resultCode = new AtomicInteger(-1);
        AtomicReference<Bundle> resultData = new AtomicReference<>();
        ResultReceiver receiver = new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override
            protected void onReceiveResult(int code, Bundle data) {
                resultCode.set(code);
                resultData.set(data);
                completed.countDown();
            }
        };
        Intent service = new Intent(context, LostPersonDebugLocationService.class)
            .setAction(LostPersonDebugLocationService.ACTION_START)
            .putExtra(LostPersonDebugLocationService.EXTRA_RECEIVER, receiver)
            .putExtra("deadline", SystemClock.elapsedRealtime() + 35000);
        try (ActivityScenario<MainActivity> ignored = ActivityScenario.launch(MainActivity.class)) {
            try {
                assertNotNull("Le service de relevé est indisponible.", context.startService(service));
                assertTrue("Le relevé GPS n'a pas répondu dans le délai.", completed.await(40, TimeUnit.SECONDS));
                Bundle result = resultData.get();
                assertNotNull("Le service n'a pas renvoyé de résultat.", result);
                assertEquals(result.getString("error", "Le relevé GPS a échoué."), 0, resultCode.get());
                assertTrue("La position renvoyée est incomplète.", result.containsKey("latitude") &&
                    result.containsKey("longitude") && result.containsKey("accuracy") && result.containsKey("timestamp"));
                double latitude = result.getDouble("latitude");
                double longitude = result.getDouble("longitude");
                double accuracy = result.getDouble("accuracy");
                long timestamp = result.getLong("timestamp");
                long now = System.currentTimeMillis();
                assertTrue("La position ou sa précision est invalide.",
                    Double.isFinite(latitude) && latitude >= -90 && latitude <= 90 &&
                    Double.isFinite(longitude) && longitude >= -180 && longitude <= 180 &&
                    Double.isFinite(accuracy) && accuracy >= 0);
                assertTrue("La position n'est pas récente.", timestamp > 0 && timestamp <= now + 5000 && now - timestamp <= 20000);
            } finally {
                context.stopService(service);
            }
        }
    }
}
