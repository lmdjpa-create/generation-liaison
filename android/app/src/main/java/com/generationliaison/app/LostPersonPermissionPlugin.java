package com.generationliaison.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "LostPersonPermission")
public class LostPersonPermissionPlugin extends Plugin {
    private static final String DEBUG_SERVICE = "com.generationliaison.app.LostPersonDebugLocationService";
    private static final String DEBUG_START = "com.generationliaison.app.DEBUG_LOCATION_START";
    private static final String DEBUG_STOP = "com.generationliaison.app.DEBUG_LOCATION_STOP";
    @PluginMethod
    public void inspect(PluginCall call) {
        Context context = getContext();
        LocationManager manager = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        if (manager == null) {
            call.reject("Le service de localisation Android est indisponible.");
            return;
        }
        boolean precise = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        boolean approximate = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        boolean background = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
            ? precise || approximate
            : ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
        boolean locationEnabled = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? manager.isLocationEnabled()
            : manager.isProviderEnabled(LocationManager.GPS_PROVIDER)
                || manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER);

        JSObject result = new JSObject();
        result.put("precise", precise);
        result.put("approximate", approximate);
        result.put("background", background);
        result.put("locationEnabled", locationEnabled);
        result.put("notificationsEnabled", NotificationManagerCompat.from(context).areNotificationsEnabled());
        call.resolve(result);
    }

    @PluginMethod
    public void startDebugFix(PluginCall call) {
        Context context = getContext();
        if ((context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) {
            call.reject("Le relevé de test est réservé aux versions de développement.");
            return;
        }
        if (!getActivity().hasWindowFocus() ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED ||
                !NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            call.reject("Ouvrez l’application et autorisez la localisation précise et les notifications.");
            return;
        }
        Handler handler = new Handler(Looper.getMainLooper());
        AtomicBoolean finished = new AtomicBoolean(false);
        Runnable timeout = () -> {
            if (finished.compareAndSet(false, true)) {
                call.reject("Le relevé de test n’a pas répondu.");
            }
        };
        ResultReceiver receiver = new ResultReceiver(handler) {
            @Override
            protected void onReceiveResult(int code, Bundle data) {
                if (!finished.compareAndSet(false, true)) return;
                handler.removeCallbacks(timeout);
                if (code != 0) {
                    call.reject(data.getString("error", "Le relevé de test a échoué."));
                    return;
                }
                JSObject result = new JSObject();
                result.put("latitude", data.getDouble("latitude"));
                result.put("longitude", data.getDouble("longitude"));
                result.put("accuracy", data.getDouble("accuracy"));
                result.put("timestamp", data.getLong("timestamp"));
                call.resolve(result);
            }
        };
        Intent intent = new Intent(DEBUG_START).setClassName(context, DEBUG_SERVICE);
        intent.putExtra("receiver", receiver);
        intent.putExtra("deadline", SystemClock.elapsedRealtime() + 35000);
        try {
            // This test starts only from a visible activity; early rejection must not trigger the foreground-service deadline.
            if (context.startService(intent) == null) {
                finished.set(true);
                call.reject("Le service de relevé de test est indisponible.");
                return;
            }
            handler.postDelayed(timeout, 35000);
        } catch (IllegalStateException | SecurityException error) {
            finished.set(true);
            call.reject("Android a refusé le démarrage du relevé de test.", error);
        }
    }

    @PluginMethod
    public void stopDebugFix(PluginCall call) {
        Context context = getContext();
        if ((context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) {
            call.reject("Le relevé de test est réservé aux versions de développement.");
            return;
        }
        Intent intent = new Intent(DEBUG_STOP).setClassName(context, DEBUG_SERVICE);
        if (!context.stopService(intent)) {
            call.reject("Aucun relevé de test en cours.");
            return;
        }
        call.resolve();
    }
}
