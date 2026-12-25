package com.generationliaison.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Binder;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import java.io.IOException;
import java.net.URI;
import java.security.GeneralSecurityException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;

public class LostPersonDebugLocationService extends Service implements LocationListener {
    static final String ACTION_START = "com.generationliaison.app.DEBUG_LOCATION_START";
    static final String ACTION_START_NATIVE_PUBLISH = "com.generationliaison.app.DEBUG_LOCATION_PUBLISH";
    static final String ACTION_TEST_PUBLISH = "com.generationliaison.app.DEBUG_LOCATION_TEST_PUBLISH";
    static final String ACTION_TEST_BIND = "com.generationliaison.app.DEBUG_LOCATION_TEST_BIND";
    static final String ACTION_STOP = "com.generationliaison.app.DEBUG_LOCATION_STOP";
    static final String EXTRA_RECEIVER = "receiver";
    private static final String CHANNEL = "lost_person_debug_location";
    static final int NOTIFICATION_ID = 17291;
    private static final long TIMEOUT_MS = 30000;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private LocationManager manager;
    private ResultReceiver receiver;
    private final LostPersonFixBuffer fixes = new LostPersonFixBuffer();
    private boolean running;
    private boolean publishMode;
    private boolean syntheticCapture;
    private LostPersonDebugPositionPublisher publisher;
    private ExecutorService executor;
    private final Runnable timeout = () -> finish(null);
    private final Runnable publishTimeout = () -> finish("Délai de transmission de test dépassé.");
    private final Runnable checkNotification = new Runnable() {
        @Override public void run() {
            if (!running) return;
            if (!notificationsAvailable()) {
                finish("Notification de localisation désactivée pendant le relevé.");
                return;
            }
            handler.postDelayed(this, 1000);
        }
    };

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        if (ACTION_STOP.equals(intent.getAction())) {
            finish("Relevé de test arrêté.");
            return START_NOT_STICKY;
        }
        ResultReceiver next = intent.getParcelableExtra(EXTRA_RECEIVER);
        boolean localCapture = ACTION_START.equals(intent.getAction());
        boolean nativePublish = ACTION_START_NATIVE_PUBLISH.equals(intent.getAction());
        boolean synthetic = ACTION_TEST_PUBLISH.equals(intent.getAction()) && isVerificationApp();
        if ((!localCapture && !nativePublish && !synthetic) || next == null) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        if (running) {
            Bundle result = new Bundle();
            result.putString("error", "Un relevé de test est déjà en cours.");
            next.send(1, result);
            return START_NOT_STICKY;
        }
        receiver = next;
        publishMode = nativePublish || synthetic;
        syntheticCapture = synthetic;
        running = true;
        long deadline = intent.getLongExtra("deadline", 0);
        long remaining = deadline - SystemClock.elapsedRealtime();
        if (remaining <= 0 || remaining > TIMEOUT_MS + 5000) {
            finish("La demande de relevé de test a expiré.");
            return START_NOT_STICKY;
        }
        manager = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (manager == null || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                != PackageManager.PERMISSION_GRANTED || !NotificationManagerCompat.from(this).areNotificationsEnabled()) {
            finish("Localisation précise ou notification Android indisponible.");
            return START_NOT_STICKY;
        }
        try {
            Notification foregroundNotification = notification();
            if (!notificationsAvailable()) {
                finish("Notification de localisation désactivée.");
                return START_NOT_STICKY;
            }
            startForeground(NOTIFICATION_ID, foregroundNotification);
            boolean requested = synthetic;
            if (!synthetic) {
                for (String provider : new String[]{ LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER }) {
                    if (manager.getProvider(provider) != null && manager.isProviderEnabled(provider)) {
                        manager.requestLocationUpdates(provider, 1000, 0, this, Looper.getMainLooper());
                        requested = true;
                    }
                }
            }
            if (!requested) {
                finish("La localisation Android est désactivée.");
                return START_NOT_STICKY;
            }
            handler.postDelayed(timeout, Math.max(0, Math.min(TIMEOUT_MS, deadline - SystemClock.elapsedRealtime())));
            handler.post(checkNotification);
        } catch (SecurityException | IllegalArgumentException | IllegalStateException error) {
            finish("Impossible de démarrer le relevé Android : " + error.getClass().getSimpleName());
        }
        return START_NOT_STICKY;
    }

    private Notification notification() {
        NotificationManager notifications = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            notifications.createNotificationChannel(new NotificationChannel(
                CHANNEL, "Localisation de test", NotificationManager.IMPORTANCE_LOW));
        }
        Intent stop = new Intent(this, LostPersonDebugLocationService.class).setAction(ACTION_STOP);
        PendingIntent stopIntent = PendingIntent.getService(this, 0, stop,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle("Test de localisation en cours")
            .setContentText(publishMode
                ? "Une position de test peut être transmise. Appuyez sur Arrêter pour terminer."
                : "Aucune position n’est transmise. Appuyez sur Arrêter pour terminer.")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(0, "Arrêter", stopIntent)
            .build();
    }

    private boolean notificationsAvailable() {
        if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) return false;
        if (android.os.Build.VERSION.SDK_INT < 26) return true;
        NotificationManager notifications = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel channel = notifications.getNotificationChannel(CHANNEL);
        return channel != null && channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    @Override
    public void onLocationChanged(Location location) {
        long now = SystemClock.elapsedRealtimeNanos();
        if (!running || publisher != null || !location.hasAccuracy()) return;
        fixes.add(new LostPersonFixBuffer.Fix(location.getLatitude(), location.getLongitude(), location.getAccuracy(),
            location.getTime(), location.getElapsedRealtimeNanos()), now);
        LostPersonFixBuffer.Fix best = fixes.best(now);
        if (best != null && best.accuracy <= 15) finish(null);
    }

    private void finish(String error) {
        if (!running) {
            stopSelf();
            return;
        }
        if (publisher != null) {
            complete(error == null ? "Transmission de test interrompue." : error, null);
            return;
        }
        handler.removeCallbacks(timeout);
        try {
            if (manager != null) manager.removeUpdates(this);
        } catch (SecurityException permissionRevoked) {
            error = "Autorisation de localisation retirée pendant le relevé.";
        }
        if (error == null && ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                != PackageManager.PERMISSION_GRANTED) {
            error = "Autorisation de localisation retirée pendant le relevé.";
        }
        if (error == null && !notificationsAvailable()) {
            error = "Notification de localisation désactivée pendant le relevé.";
        }
        LostPersonFixBuffer.Fix best = fixes.best(SystemClock.elapsedRealtimeNanos());
        if (error == null && best == null) {
            error = "Aucune position GPS récente disponible.";
        }
        if (error == null && publishMode) {
            fixes.clear();
            startPublication(best);
            return;
        }
        Bundle result = new Bundle();
        if (error == null) {
            result.putDouble("latitude", best.latitude);
            result.putDouble("longitude", best.longitude);
            result.putDouble("accuracy", best.accuracy);
            result.putLong("timestamp", best.timestamp);
        } else {
            result.putString("error", error);
        }
        complete(error, result);
    }

    private void startPublication(LostPersonFixBuffer.Fix fix) {
        LostPersonDebugTransport transport = new LostPersonDebugTransport(this);
        if (syntheticCapture) {
            try {
                if (!URI.create("https://localhost:28741").equals(transport.configuredOrigin())) {
                    complete("Serveur de vérification local requis.", null);
                    return;
                }
            } catch (IOException | JSONException | IllegalArgumentException error) {
                complete("Configuration de vérification indisponible.", null);
                return;
            }
        }
        publisher = new LostPersonDebugPositionPublisher(transport,
            SystemClock::elapsedRealtimeNanos, () -> {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                        != PackageManager.PERMISSION_GRANTED || !notificationsAvailable()) {
                    throw new IOException("Location or notification unavailable");
                }
            });
        LostPersonDebugPositionPublisher current = publisher;
        executor = Executors.newSingleThreadExecutor();
        handler.postDelayed(publishTimeout, 30000);
        executor.execute(() -> {
            try {
                LostPersonDebugPositionPublisher.Outcome outcome = current.publish(fix);
                handler.post(() -> {
                    if (!running || publisher != current) return;
                    Bundle result = new Bundle();
                    result.putString("status", outcome == LostPersonDebugPositionPublisher.Outcome.POSITION_RECORDED
                        ? "position_recorded" : "no_active_search");
                    complete(null, result);
                });
            } catch (IOException | GeneralSecurityException | JSONException | IllegalArgumentException | SecurityException error) {
                handler.post(() -> {
                    if (running && publisher == current) complete("Transmission de test impossible : "
                        + error.getClass().getSimpleName(), null);
                });
            }
        });
    }

    private void complete(String error, Bundle result) {
        if (!running) return;
        running = false;
        handler.removeCallbacks(timeout);
        handler.removeCallbacks(publishTimeout);
        handler.removeCallbacks(checkNotification);
        if (publisher != null) publisher.cancel();
        publisher = null;
        if (executor != null) executor.shutdown();
        executor = null;
        fixes.clear();
        ResultReceiver callback = receiver;
        receiver = null;
        stopForeground(true);
        stopSelf();
        if (error != null) {
            result = new Bundle();
            result.putString("error", error);
        }
        if (callback != null) callback.send(error == null ? 0 : 1, result);
    }

    @Override
    public void onDestroy() {
        if (running) finish("Relevé de test interrompu.");
        super.onDestroy();
    }

    private boolean isVerificationApp() {
        return (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0
            && "com.generationliaison.app.verification".equals(getPackageName());
    }

    // The disposable verification app can exercise publication without subscribing to real locations.
    final class VerificationBinder extends Binder {
        void submitSyntheticFix() {
            handler.post(() -> {
                if (!running || !syntheticCapture || publisher != null) return;
                Location fix = new Location("synthetic");
                fix.setLatitude(0);
                fix.setLongitude(0);
                fix.setAccuracy(12);
                fix.setTime(1767261600000L);
                fix.setElapsedRealtimeNanos(SystemClock.elapsedRealtimeNanos());
                onLocationChanged(fix);
            });
        }
    }

    @Override public IBinder onBind(Intent intent) {
        return intent != null && ACTION_TEST_BIND.equals(intent.getAction()) && isVerificationApp()
            ? new VerificationBinder() : null;
    }
}
