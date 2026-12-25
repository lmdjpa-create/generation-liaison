package com.generationliaison.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.security.GeneralSecurityException;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

@CapacitorPlugin(name = "LostPersonGrantRecovery")
public class LostPersonGrantRecoveryPlugin extends Plugin {
    private static final String READ_SESSION =
        "(function(){try{return JSON.stringify({token:localStorage.getItem('generation-liaison-mobile-session')||''})}" +
        "catch(e){return JSON.stringify({token:''})}})()";
    private volatile String sessionHashForRevocation;

    @PluginMethod
    public void reconcilePending(PluginCall call) {
        Context context = getContext();
        LostPersonDebugPendingGrant pending = new LostPersonDebugPendingGrant(context);
        try {
            if (pending.read() == null) {
                resolve(call, false);
                return;
            }
        } catch (IOException | JSONException error) {
            call.reject("L’autorisation Android en attente ne peut pas être lue.");
            return;
        }
        withSessionToken(call, sessionToken -> new Thread(() -> {
            try {
                boolean reconciled = new LostPersonDebugTransport(context)
                    .reconcilePendingCredential(sessionToken);
                resolve(call, reconciled);
            } catch (IOException | GeneralSecurityException | JSONException | IllegalArgumentException error) {
                call.reject("La révocation Android en attente n’a pas pu être confirmée.");
            }
        }, "lost-person-grant-recovery").start());
    }

    @PluginMethod
    public void prepareSessionRevocation(PluginCall call) {
        sessionHashForRevocation = null;
        withSessionToken(call, sessionToken -> {
            try {
                sessionHashForRevocation = LostPersonDebugTransport.sessionFingerprint(sessionToken);
                JSObject result = new JSObject();
                result.put("prepared", true);
                call.resolve(result);
            } catch (GeneralSecurityException error) {
                call.reject("La session Android ne peut pas être préparée pour sa révocation.");
            }
        });
    }

    @PluginMethod
    public void clearPendingAfterSessionRevocation(PluginCall call) {
        String sessionHash = sessionHashForRevocation;
        sessionHashForRevocation = null;
        if (sessionHash != null) {
            clearForRevokedSession(call, sessionHash);
            return;
        }
        withSessionToken(call, sessionToken -> {
            try {
                clearForRevokedSession(call, LostPersonDebugTransport.sessionFingerprint(sessionToken));
            } catch (GeneralSecurityException error) {
                call.reject("La session Android ne peut pas être vérifiée.");
            }
        });
    }

    @PluginMethod
    public void abortSessionRevocation(PluginCall call) {
        sessionHashForRevocation = null;
        call.resolve();
    }

    private void clearForRevokedSession(PluginCall call, String sessionHash) {
        Context context = getContext();
        new Thread(() -> {
            try {
                boolean cleared = new LostPersonDebugTransport(context)
                    .clearPendingForRevokedSession(sessionHash);
                JSObject result = new JSObject();
                result.put("cleared", cleared);
                call.resolve(result);
            } catch (IOException | GeneralSecurityException | JSONException | IllegalArgumentException error) {
                call.reject("Les données Android de localisation n’ont pas pu être effacées.");
            }
        }, "lost-person-grant-cleanup").start();
    }

    private void withSessionToken(PluginCall call, SessionTokenOperation operation) {
        WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView == null) {
            call.reject("La session de l’application est indisponible.");
            return;
        }
        new Handler(Looper.getMainLooper()).post(() ->
            webView.evaluateJavascript(READ_SESSION, encoded -> {
                String sessionToken;
                try {
                    Object value = new JSONTokener(encoded).nextValue();
                    if (!(value instanceof String)) throw new JSONException("Invalid session response");
                    sessionToken = new JSONObject((String) value).getString("token");
                    if (!sessionToken.matches("[a-fA-F0-9]{64}")) {
                        throw new JSONException("Session unavailable");
                    }
                } catch (JSONException | NullPointerException error) {
                    call.reject("La session de l’application est indisponible.");
                    return;
                }
                operation.run(sessionToken);
            })
        );
    }

    private interface SessionTokenOperation {
        void run(String sessionToken);
    }

    private static void resolve(PluginCall call, boolean reconciled) {
        JSObject result = new JSObject();
        result.put("reconciled", reconciled);
        call.resolve(result);
    }
}
