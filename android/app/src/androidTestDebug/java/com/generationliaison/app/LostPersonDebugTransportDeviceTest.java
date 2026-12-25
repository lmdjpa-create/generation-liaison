package com.generationliaison.app;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import android.util.Base64;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManagerFactory;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class LostPersonDebugTransportDeviceTest {
    private static final String ORIGIN = "https://localhost:28741";
    private static final String EVENT = "90a30e2e-6a5a-4401-8c77-f640e40356bf";

    private int serverCounter(String name) throws Exception {
        return serverRequest("/test/counters").getInt(name);
    }

    private org.json.JSONObject serverRequest(String path) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(ORIGIN + path).openConnection();
        connection.setConnectTimeout(5000);
        connection.setReadTimeout(5000);
        try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[128];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            return new org.json.JSONObject(output.toString("UTF-8"));
        } finally {
            connection.disconnect();
        }
    }

    private String evaluate(ActivityScenario<MainActivity> scenario, String script) throws Exception {
        CountDownLatch completed = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        scenario.onActivity(activity -> activity.getBridge().getWebView().evaluateJavascript(script, value -> {
            result.set(value);
            completed.countDown();
        }));
        assertTrue("La page Android ne répond pas.", completed.await(5, TimeUnit.SECONDS));
        return result.get();
    }

    private String sessionFingerprint(String sessionToken) throws Exception {
        byte[] hash = MessageDigest.getInstance("SHA-256").digest(sessionToken.getBytes("UTF-8"));
        StringBuilder result = new StringBuilder(hash.length * 2);
        for (byte value : hash) {
            result.append(Character.forDigit((value & 0xff) >>> 4, 16));
            result.append(Character.forDigit(value & 0x0f, 16));
        }
        return result.toString();
    }

    private SSLSocketFactory localTestSocketFactory(String encodedCertificate) throws Exception {
        Certificate certificate = CertificateFactory.getInstance("X.509").generateCertificate(
            new ByteArrayInputStream(Base64.decode(encodedCertificate, Base64.DEFAULT)));
        KeyStore trusted = KeyStore.getInstance(KeyStore.getDefaultType());
        trusted.load(null);
        trusted.setCertificateEntry("local-test", certificate);
        TrustManagerFactory trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        trust.init(trusted);
        SSLContext ssl = SSLContext.getInstance("TLS");
        ssl.init(null, trust.getTrustManagers(), null);
        return ssl.getSocketFactory();
    }

    @Test
    public void localHttpsTransportHandlesGrantPositionRevocationAndFailures() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        String encodedCertificate = InstrumentationRegistry.getArguments().getString("local_test_certificate");
        assumeTrue(context.getPackageName().endsWith(".verification") && encodedCertificate != null);
        try (java.io.InputStream input = context.getAssets().open("public/lost-person-native.json")) {
            java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[128];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            assertEquals(ORIGIN, new org.json.JSONObject(output.toString("UTF-8")).getString("apiOrigin"));
        }

        SSLSocketFactory testSocketFactory = localTestSocketFactory(encodedCertificate);
        SSLSocketFactory previous = HttpsURLConnection.getDefaultSSLSocketFactory();
        LostPersonDebugVault vault = new LostPersonDebugVault(context);
        LostPersonDebugPendingGrant pending = new LostPersonDebugPendingGrant(context);
        LostPersonDebugTransport transport = new LostPersonDebugTransport(context);
        String credential = new String(new char[64]).replace('\0', 'a');
        try {
            pending.clear();
            vault.clear();
            transport.installCredential(credential);
            try {
                transport.activeEventId(() -> {});
                fail("Un certificat local non fiable ne doit pas être accepté.");
            } catch (javax.net.ssl.SSLHandshakeException expected) {
                // Expected.
            }
            assertEquals(credential, vault.read(ORIGIN));
            HttpsURLConnection.setDefaultSSLSocketFactory(testSocketFactory);
            String session = new String(new char[64]).replace('\0', '1');
            transport.provisionCredential(session, EVENT, () -> {});
            assertEquals(credential, vault.read(ORIGIN));
            assertNull(pending.read());
            int grantsBefore = serverCounter("grantRequests");
            try {
                transport.provisionCredential(session, EVENT, () -> {
                    throw new LostPersonDebugPositionPublisher.CancelledException();
                });
                fail("Une autorisation annulée ne doit pas être demandée.");
            } catch (LostPersonDebugPositionPublisher.CancelledException expected) {
                assertEquals(grantsBefore, serverCounter("grantRequests"));
            }
            for (int cancelAt : new int[] { 3, 4 }) {
                int cancellationsBefore = serverCounter("grantCancellations");
                int cancelledIssuedBefore = serverCounter("grantCancelledIssued");
                AtomicInteger provisionChecks = new AtomicInteger();
                try {
                    transport.provisionCredential(session, EVENT, () -> {
                        if (provisionChecks.incrementAndGet() == cancelAt) throw new LostPersonDebugPositionPublisher.CancelledException();
                    });
                    fail("Une autorisation annulée ne doit pas être conservée.");
                } catch (LostPersonDebugPositionPublisher.CancelledException expected) {
                    assertEquals(cancelAt, provisionChecks.get());
                }
                assertEquals(cancellationsBefore + 1, serverCounter("grantCancellations"));
                assertEquals(cancelledIssuedBefore + 1, serverCounter("grantCancelledIssued"));
                assertNull(pending.read());
                try {
                    vault.read(ORIGIN);
                    fail("L'autorisation annulée ne doit pas être conservée.");
                } catch (java.security.GeneralSecurityException expected) {
                    // Expected.
                }
                transport.provisionCredential(session, EVENT, () -> {});
            }
            AtomicInteger failedCleanupChecks = new AtomicInteger();
            try {
                transport.provisionCredential(new String(new char[64]).replace('\0', '5'), EVENT, () -> {
                    if (failedCleanupChecks.incrementAndGet() == 3) throw new LostPersonDebugPositionPublisher.CancelledException();
                });
                fail("L'échec de révocation doit être signalé.");
            } catch (LostPersonDebugPositionPublisher.CancelledException expected) {
                assertEquals(1, expected.getSuppressed().length);
                assertTrue(expected.getSuppressed()[0] instanceof LostPersonDebugTransport.HttpStatusException);
            }
            LostPersonDebugPendingGrant.Attempt pendingAttempt = pending.read();
            assertNotNull("La tentative non révoquée doit rester récupérable.", pendingAttempt);
            assertEquals(ORIGIN, pendingAttempt.origin);
            assertEquals(EVENT, pendingAttempt.registrationId);
            assertTrue(LostPersonDebugTransport.validEventId(pendingAttempt.attemptId));
            assertNotEquals(new String(new char[64]).replace('\0', '5'), pendingAttempt.sessionHash);
            try (InputStream input = new java.io.FileInputStream(new java.io.File(
                    context.getNoBackupFilesDir(), "lost-person-debug-pending-grant"));
                    ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[256];
                int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                String stored = output.toString("UTF-8");
                assertFalse(stored.contains(new String(new char[64]).replace('\0', '5')));
                assertFalse(stored.contains(new String(new char[64]).replace('\0', '9')));
            }
            int blockedGrantCount = serverCounter("grantRequests");
            try {
                new LostPersonDebugTransport(context).provisionCredential(session, EVENT, () -> {});
                fail("Une tentative en attente doit bloquer une nouvelle autorisation.");
            } catch (java.io.IOException expected) {
                assertEquals(blockedGrantCount, serverCounter("grantRequests"));
            }
            transport.installCredential(credential);
            int blockedSearchCount = serverCounter("searchRequests");
            try {
                transport.activeEventId(() -> {});
                fail("Une tentative en attente doit bloquer la recherche distante.");
            } catch (java.io.IOException expected) {
                assertEquals(blockedSearchCount, serverCounter("searchRequests"));
            }
            int blockedPositionCount = serverCounter("positionRequests");
            try {
                transport.sendPosition(EVENT, 0, 0, 12, "2026-01-01T10:00:00.000Z", () -> {});
                fail("Une tentative en attente doit bloquer les positions.");
            } catch (java.io.IOException expected) {
                assertEquals(blockedPositionCount, serverCounter("positionRequests"));
            }
            int cancellationsBeforeWrongSession = serverCounter("grantCancellations");
            try {
                new LostPersonDebugTransport(context).reconcilePendingCredential(session);
                fail("Une autre session ne doit pas annuler cette tentative.");
            } catch (java.io.IOException expected) {
                assertEquals(cancellationsBeforeWrongSession, serverCounter("grantCancellations"));
                assertNotNull(pending.read());
            }
            int cancelledIssuedBeforeRetry = serverCounter("grantCancelledIssued");
            assertTrue(new LostPersonDebugTransport(context).reconcilePendingCredential(
                new String(new char[64]).replace('\0', '5')));
            assertEquals(cancelledIssuedBeforeRetry + 1, serverCounter("grantCancelledIssued"));
            assertNull(pending.read());
            assertFalse(transport.reconcilePendingCredential(session));
            try {
                vault.read(ORIGIN);
                fail("L'autorisation locale doit être effacée malgré l'échec de révocation.");
            } catch (java.security.GeneralSecurityException expected) {
                // Expected.
            }
            transport.provisionCredential(session, EVENT, () -> {});
            for (char invalidSession : new char[] { '2', '3', '4' }) {
                try {
                    transport.provisionCredential(new String(new char[64]).replace('\0', invalidSession), EVENT, () -> {});
                    fail("La réponse de création invalide doit être refusée.");
                } catch (LostPersonDebugTransport.HttpStatusException | org.json.JSONException expected) {
                    assertNull(pending.read());
                }
                transport.provisionCredential(session, EVENT, () -> {});
            }
            int lostBefore = serverCounter("lostGrantResponses");
            int issuedBefore = serverCounter("grantCancelledIssued");
            try {
                transport.provisionCredential(new String(new char[64]).replace('\0', '8'), EVENT, () -> {});
                fail("Une réponse perdue doit être signalée.");
            } catch (java.io.IOException expected) {
                assertEquals(lostBefore + 1, serverCounter("lostGrantResponses"));
                assertEquals(issuedBefore + 1, serverCounter("grantCancelledIssued"));
                assertNull(pending.read());
            }
            String lostSession = new String(new char[64]).replace('\0', '0');
            lostBefore = serverCounter("lostGrantResponses");
            issuedBefore = serverCounter("grantCancelledIssued");
            try {
                transport.provisionCredential(lostSession, EVENT, () -> {});
                fail("Une réponse perdue et une annulation échouée doivent être signalées.");
            } catch (java.io.IOException expected) {
                assertEquals(1, expected.getSuppressed().length);
                assertTrue(expected.getSuppressed()[0] instanceof LostPersonDebugTransport.HttpStatusException);
                assertEquals(lostBefore + 1, serverCounter("lostGrantResponses"));
                assertEquals(issuedBefore, serverCounter("grantCancelledIssued"));
                assertNotNull(pending.read());
            }
            assertTrue(new LostPersonDebugTransport(context).reconcilePendingCredential(lostSession));
            assertEquals(issuedBefore + 1, serverCounter("grantCancelledIssued"));
            assertNull(pending.read());
            transport.provisionCredential(session, EVENT, () -> {});
            assertEquals(EVENT, transport.activeEventId(() -> {}));
            int searchesBefore = serverCounter("searchRequests");
            AtomicInteger searchChecks = new AtomicInteger();
            try {
                transport.activeEventId(() -> {
                    if (searchChecks.incrementAndGet() == 2) throw new LostPersonDebugPositionPublisher.CancelledException();
                });
                fail("Une recherche annulée ne doit pas être transmise.");
            } catch (LostPersonDebugPositionPublisher.CancelledException expected) {
                assertEquals(2, searchChecks.get());
            }
            assertEquals(searchesBefore, serverCounter("searchRequests"));
            LostPersonDebugPositionPublisher publisher =
                new LostPersonDebugPositionPublisher(transport, SystemClock::elapsedRealtimeNanos);
            long now = SystemClock.elapsedRealtimeNanos();
            LostPersonFixBuffer fixes = new LostPersonFixBuffer();
            fixes.add(new LostPersonFixBuffer.Fix(1, 1, 30, 1767261600000L, now), now);
            fixes.add(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L, now), now);
            LostPersonFixBuffer.Fix synthetic = fixes.best(now);
            assertNotNull(synthetic);
            assertEquals(LostPersonDebugPositionPublisher.Outcome.POSITION_RECORDED, publisher.publish(synthetic));
            int before = serverCounter("positionBytes");
            AtomicInteger checks = new AtomicInteger();
            try {
                transport.sendPosition(EVENT, 0, 0, 12, "2026-01-01T10:00:00.000Z", () -> {
                    if (checks.incrementAndGet() == 2) throw new LostPersonDebugPositionPublisher.CancelledException();
                });
                fail("Une position annulée ne doit pas être envoyée.");
            } catch (LostPersonDebugPositionPublisher.CancelledException expected) {
                assertEquals(2, checks.get());
            }
            assertEquals("Le serveur a reçu un corps de position annulé.", before, serverCounter("positionBytes"));
            transport.installCredential(new String(new char[64]).replace('\0', '6'));
            LostPersonDebugPositionPublisher pendingPublisher =
                new LostPersonDebugPositionPublisher(transport, SystemClock::elapsedRealtimeNanos);
            ExecutorService worker = Executors.newSingleThreadExecutor();
            int heldBefore = serverCounter("heldSearchRequests");
            int positionsBefore = serverCounter("positionRequests");
            boolean released = false;
            try {
                Future<LostPersonDebugPositionPublisher.Outcome> future = worker.submit(() ->
                    pendingPublisher.publish(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L,
                        SystemClock.elapsedRealtimeNanos())));
                long deadline = SystemClock.elapsedRealtime() + 5000;
                while (serverCounter("heldSearchRequests") == heldBefore && SystemClock.elapsedRealtime() < deadline) {
                    Thread.sleep(25);
                }
                assertEquals(heldBefore + 1, serverCounter("heldSearchRequests"));
                pendingPublisher.cancel();
                assertTrue(serverRequest("/test/release-search").getBoolean("released"));
                released = true;
                try {
                    future.get(5, TimeUnit.SECONDS);
                    fail("La recherche annulée ne doit pas transmettre de position.");
                } catch (ExecutionException expected) {
                    assertTrue(expected.getCause() instanceof LostPersonDebugPositionPublisher.CancelledException);
                }
                assertEquals(positionsBefore, serverCounter("positionRequests"));
            } finally {
                pendingPublisher.cancel();
                if (!released && serverCounter("heldSearchRequests") > heldBefore) serverRequest("/test/release-search");
                worker.shutdownNow();
                worker.awaitTermination(10, TimeUnit.SECONDS);
            }
            transport.installCredential(credential);
            transport.revokeCredential();
            try {
                vault.read(ORIGIN);
                fail("L'autorisation locale n'a pas été effacée.");
            } catch (java.security.GeneralSecurityException expected) {
                // Expected.
            }

            transport.installCredential(new String(new char[64]).replace('\0', 'b'));
            try {
                transport.activeEventId(() -> {});
                fail("La redirection ne doit pas être suivie.");
            } catch (LostPersonDebugTransport.HttpStatusException expected) {
                assertEquals(302, expected.status);
            }

            String unavailable = new String(new char[64]).replace('\0', 'd');
            transport.installCredential(unavailable);
            try {
                transport.activeEventId(() -> {});
                fail("Le serveur indisponible doit être signalé.");
            } catch (LostPersonDebugTransport.HttpStatusException expected) {
                assertEquals(503, expected.status);
            }
            assertEquals(unavailable, vault.read(ORIGIN));

            transport.installCredential(new String(new char[64]).replace('\0', 'f'));
            try {
                publisher.publish(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L,
                    SystemClock.elapsedRealtimeNanos()));
                fail("Une recherche fermée ne doit pas accepter de position.");
            } catch (LostPersonDebugTransport.HttpStatusException expected) {
                assertEquals(409, expected.status);
            }

            transport.installCredential(new String(new char[64]).replace('\0', 'e'));
            try {
                publisher.publish(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L,
                    SystemClock.elapsedRealtimeNanos()));
                fail("Une autorisation retirée ne doit pas accepter de position.");
            } catch (LostPersonDebugTransport.HttpStatusException expected) {
                assertEquals(401, expected.status);
            }
            try {
                vault.read(ORIGIN);
                fail("L'autorisation retirée doit être effacée.");
            } catch (java.security.GeneralSecurityException expected) {
                // Expected.
            }

            transport.installCredential(new String(new char[64]).replace('\0', 'c'));
            try {
                transport.activeEventId(() -> {});
                fail("L'autorisation refusée doit être signalée.");
            } catch (LostPersonDebugTransport.HttpStatusException expected) {
                assertEquals(401, expected.status);
            }
            try {
                vault.read(ORIGIN);
                fail("L'autorisation refusée doit être effacée.");
            } catch (java.security.GeneralSecurityException expected) {
                // Expected.
            }
        } finally {
            HttpsURLConnection.setDefaultSSLSocketFactory(previous);
            pending.clear();
            vault.clear();
        }
    }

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
        do {
            notification = currentNotification(context);
            if (notification != null) return notification;
            Thread.sleep(100);
        } while (SystemClock.elapsedRealtime() < deadline);
        return null;
    }

    @Test
    public void authenticatedAppReconcilesPendingGrantWithoutExposingSession() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        String encodedCertificate = InstrumentationRegistry.getArguments().getString("local_test_certificate");
        assumeTrue("com.generationliaison.app.verification".equals(context.getPackageName()) && encodedCertificate != null);
        SSLSocketFactory previous = HttpsURLConnection.getDefaultSSLSocketFactory();
        String session = new String(new char[64]).replace('\0', '1');
        LostPersonDebugPendingGrant pending = new LostPersonDebugPendingGrant(context);
        LostPersonDebugVault vault = new LostPersonDebugVault(context);
        try {
            pending.clear();
            vault.clear();
            pending.save(new LostPersonDebugPendingGrant.Attempt(
                ORIGIN, EVENT, java.util.UUID.randomUUID().toString(), sessionFingerprint(session)));
            HttpsURLConnection.setDefaultSSLSocketFactory(localTestSocketFactory(encodedCertificate));
            try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
                long pageDeadline = SystemClock.elapsedRealtime() + 20000;
                while (SystemClock.elapsedRealtime() < pageDeadline &&
                        !"true".equals(evaluate(scenario,
                            "typeof window.GenerationLiaisonLostPersonGrantRecovery !== 'undefined'"))) {
                    Thread.sleep(200);
                }
                assertEquals("Le pont de reprise Android n’est pas chargé.", "true",
                    evaluate(scenario, "typeof window.GenerationLiaisonLostPersonGrantRecovery !== 'undefined'"));
                assertEquals("\"true\"", evaluate(scenario,
                    "(function(){localStorage.setItem('generation-liaison-mobile-session','" + session + "');return 'true';})()"));
                int cancellationsBefore = serverCounter("grantCancellations");
                assertEquals("\"started\"", evaluate(scenario,
                    "(function(){window.__grantRecovery='waiting';" +
                    "window.GenerationLiaisonLostPersonGrantRecovery.reconcilePending()" +
                    ".then(function(result){window.__grantRecovery=JSON.stringify(result);})" +
                    ".catch(function(){window.__grantRecovery='error';});return 'started';})()"));
                long deadline = SystemClock.elapsedRealtime() + 10000;
                String result = "\"waiting\"";
                while (SystemClock.elapsedRealtime() < deadline && "\"waiting\"".equals(result)) {
                    Thread.sleep(100);
                    result = evaluate(scenario, "window.__grantRecovery");
                }
                Object decodedResult = new org.json.JSONTokener(result).nextValue();
                assertTrue("Le résultat Capacitor doit être un objet JSON sérialisé.", decodedResult instanceof String);
                String response = (String) decodedResult;
                assertEquals("{\"reconciled\":true}", response);
                assertFalse("La session ne doit pas être renvoyée vers JavaScript.", response.contains(session));
                assertEquals(cancellationsBefore + 1, serverCounter("grantCancellations"));
                assertNull(pending.read());
            }
        } finally {
            HttpsURLConnection.setDefaultSSLSocketFactory(previous);
            pending.clear();
            vault.clear();
        }
    }

    @Test
    public void revokedSessionCleanupClearsOnlyTheMatchingLocalGrant() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assumeTrue("com.generationliaison.app.verification".equals(context.getPackageName()));
        String session = new String(new char[64]).replace('\0', '1');
        String otherSession = new String(new char[64]).replace('\0', '5');
        String deviceCredential = new String(new char[64]).replace('\0', 'a');
        LostPersonDebugPendingGrant pending = new LostPersonDebugPendingGrant(context);
        LostPersonDebugVault vault = new LostPersonDebugVault(context);
        try {
            pending.clear();
            vault.clear();
            pending.save(new LostPersonDebugPendingGrant.Attempt(
                ORIGIN, EVENT, java.util.UUID.randomUUID().toString(), sessionFingerprint(session)));
            vault.save(deviceCredential, ORIGIN);
            try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
                long pageDeadline = SystemClock.elapsedRealtime() + 20000;
                while (SystemClock.elapsedRealtime() < pageDeadline &&
                        !"true".equals(evaluate(scenario,
                            "typeof window.GenerationLiaisonLostPersonGrantRecovery !== 'undefined'"))) {
                    Thread.sleep(200);
                }
                assertEquals("true",
                    evaluate(scenario, "typeof window.GenerationLiaisonLostPersonGrantRecovery !== 'undefined'"));
                evaluate(scenario,
                    "(function(){localStorage.setItem('generation-liaison-mobile-session','" + otherSession + "');return true;})()");
                assertEquals("\"started\"", evaluate(scenario,
                    "(function(){window.__sessionCleanup='waiting';" +
                    "window.GenerationLiaisonLostPersonGrantRecovery.clearPendingAfterSessionRevocation()" +
                    ".then(function(result){window.__sessionCleanup=JSON.stringify(result);})" +
                    ".catch(function(){window.__sessionCleanup='error';});return 'started';})()"));
                long mismatchDeadline = SystemClock.elapsedRealtime() + 5000;
                String mismatch = "\"waiting\"";
                while (SystemClock.elapsedRealtime() < mismatchDeadline && "\"waiting\"".equals(mismatch)) {
                    Thread.sleep(100);
                    mismatch = evaluate(scenario, "window.__sessionCleanup");
                }
                assertEquals("\"error\"", mismatch);
                assertNotNull(pending.read());
                assertEquals(deviceCredential, vault.read(ORIGIN));

                evaluate(scenario,
                    "(function(){localStorage.setItem('generation-liaison-mobile-session','" + session + "');return true;})()");
                assertEquals("\"started\"", evaluate(scenario,
                    "(function(){window.__sessionCleanup='waiting';" +
                    "window.GenerationLiaisonLostPersonGrantRecovery.prepareSessionRevocation()" +
                    ".then(function(result){window.__sessionCleanup=JSON.stringify(result);})" +
                    ".catch(function(){window.__sessionCleanup='error';});return 'started';})()"));
                long prepareDeadline = SystemClock.elapsedRealtime() + 5000;
                String prepared = "\"waiting\"";
                while (SystemClock.elapsedRealtime() < prepareDeadline && "\"waiting\"".equals(prepared)) {
                    Thread.sleep(100);
                    prepared = evaluate(scenario, "window.__sessionCleanup");
                }
                assertEquals("{\"prepared\":true}", new org.json.JSONTokener(prepared).nextValue());
                evaluate(scenario, "localStorage.removeItem('generation-liaison-mobile-session');true");
                assertEquals("\"started\"", evaluate(scenario,
                    "(function(){window.__sessionCleanup='waiting';" +
                    "window.GenerationLiaisonLostPersonGrantRecovery.clearPendingAfterSessionRevocation()" +
                    ".then(function(result){window.__sessionCleanup=JSON.stringify(result);})" +
                    ".catch(function(){window.__sessionCleanup='error';});return 'started';})()"));
                long clearDeadline = SystemClock.elapsedRealtime() + 5000;
                String cleared = "\"waiting\"";
                while (SystemClock.elapsedRealtime() < clearDeadline && "\"waiting\"".equals(cleared)) {
                    Thread.sleep(100);
                    cleared = evaluate(scenario, "window.__sessionCleanup");
                }
                Object decodedResult = new org.json.JSONTokener(cleared).nextValue();
                assertTrue(decodedResult instanceof String);
                assertEquals("{\"cleared\":true}", decodedResult);
                assertNull(pending.read());
                try {
                    vault.read(ORIGIN);
                    fail("L’autorisation locale doit être effacée après révocation de la session.");
                } catch (java.security.GeneralSecurityException expected) {
                    // Expected.
                }
            }
        } finally {
            pending.clear();
            vault.clear();
        }
    }

    @Test
    public void syntheticServicePublishesAndNotificationStopsPendingSearch() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        String encodedCertificate = InstrumentationRegistry.getArguments().getString("local_test_certificate");
        assumeTrue("com.generationliaison.app.verification".equals(context.getPackageName()) && encodedCertificate != null);
        SSLSocketFactory previous = HttpsURLConnection.getDefaultSSLSocketFactory();
        LostPersonDebugTransport transport = new LostPersonDebugTransport(context);
        CountDownLatch bound = new CountDownLatch(1);
        AtomicReference<LostPersonDebugLocationService.VerificationBinder> binder = new AtomicReference<>();
        ServiceConnection connection = new ServiceConnection() {
            @Override public void onServiceConnected(ComponentName name, IBinder service) {
                binder.set((LostPersonDebugLocationService.VerificationBinder) service);
                bound.countDown();
            }
            @Override public void onServiceDisconnected(ComponentName name) {}
        };
        Intent service = new Intent(context, LostPersonDebugLocationService.class);
        boolean didBind = false;
        boolean held = false;
        boolean heldPosition = false;
        HttpsURLConnection.setDefaultSSLSocketFactory(localTestSocketFactory(encodedCertificate));
        try (ActivityScenario<MainActivity> ignored = ActivityScenario.launch(MainActivity.class)) {
            try {
                didBind = context.bindService(new Intent(service).setAction(LostPersonDebugLocationService.ACTION_TEST_BIND),
                    connection, Context.BIND_AUTO_CREATE);
                assertTrue("La liaison au service de vérification a échoué.", didBind);
                assertTrue("Le service de vérification ne répond pas.", bound.await(10, TimeUnit.SECONDS));
                assertNotNull(binder.get());

                transport.installCredential(new String(new char[64]).replace('\0', 'a'));
                int positionsBefore = serverCounter("positionRequests");
                CountDownLatch published = new CountDownLatch(1);
                AtomicInteger publishCode = new AtomicInteger(-1);
                AtomicReference<Bundle> publishResult = new AtomicReference<>();
                ResultReceiver publishReceiver = new ResultReceiver(new Handler(Looper.getMainLooper())) {
                    @Override protected void onReceiveResult(int code, Bundle data) {
                        publishCode.set(code);
                        publishResult.set(data);
                        published.countDown();
                    }
                };
                assertNotNull(context.startService(new Intent(service)
                    .setAction(LostPersonDebugLocationService.ACTION_TEST_PUBLISH)
                    .putExtra(LostPersonDebugLocationService.EXTRA_RECEIVER, publishReceiver)
                    .putExtra("deadline", SystemClock.elapsedRealtime() + 30000)));
                assertNotNull("La notification de publication est absente.", waitForNotification(context));
                binder.get().submitSyntheticFix();
                assertTrue("La publication fictive ne répond pas.", published.await(10, TimeUnit.SECONDS));
                assertEquals(0, publishCode.get());
                assertEquals("position_recorded", publishResult.get().getString("status"));
                assertFalse(publishResult.get().containsKey("latitude"));
                assertFalse(publishResult.get().containsKey("longitude"));
                assertEquals(positionsBefore + 1, serverCounter("positionRequests"));

                transport.installCredential(new String(new char[64]).replace('\0', '6'));
                int heldBefore = serverCounter("heldSearchRequests");
                positionsBefore = serverCounter("positionRequests");
                CountDownLatch stopped = new CountDownLatch(1);
                AtomicInteger stopCode = new AtomicInteger(-1);
                AtomicReference<Bundle> stopResult = new AtomicReference<>();
                ResultReceiver stopReceiver = new ResultReceiver(new Handler(Looper.getMainLooper())) {
                    @Override protected void onReceiveResult(int code, Bundle data) {
                        stopCode.set(code);
                        stopResult.set(data);
                        stopped.countDown();
                    }
                };
                assertNotNull(context.startService(new Intent(service)
                    .setAction(LostPersonDebugLocationService.ACTION_TEST_PUBLISH)
                    .putExtra(LostPersonDebugLocationService.EXTRA_RECEIVER, stopReceiver)
                    .putExtra("deadline", SystemClock.elapsedRealtime() + 30000)));
                StatusBarNotification notification = waitForNotification(context);
                assertNotNull("La notification de publication est absente.", notification);
                binder.get().submitSyntheticFix();
                long deadline = SystemClock.elapsedRealtime() + 5000;
                while (serverCounter("heldSearchRequests") == heldBefore && SystemClock.elapsedRealtime() < deadline) {
                    Thread.sleep(25);
                }
                assertEquals(heldBefore + 1, serverCounter("heldSearchRequests"));
                held = true;
                Notification.Action[] actions = notification.getNotification().actions;
                assertNotNull(actions);
                assertEquals(1, actions.length);
                actions[0].actionIntent.send();
                assertTrue("L'arrêt du service ne répond pas.", stopped.await(5, TimeUnit.SECONDS));
                assertEquals(1, stopCode.get());
                assertEquals("Relevé de test arrêté.", stopResult.get().getString("error"));
                assertFalse(stopResult.get().containsKey("latitude"));
                assertFalse(stopResult.get().containsKey("longitude"));
                long notificationDeadline = SystemClock.elapsedRealtime() + 3000;
                while (currentNotification(context) != null && SystemClock.elapsedRealtime() < notificationDeadline) {
                    Thread.sleep(50);
                }
                assertNull("La notification reste présente après l'arrêt.", currentNotification(context));
                assertTrue(serverRequest("/test/release-search").getBoolean("released"));
                held = false;
                transport.clearCredential();
                assertEquals("Une position a été transmise après l'arrêt.", positionsBefore, serverCounter("positionRequests"));

                transport.installCredential(new String(new char[64]).replace('\0', '7'));
                int heldPositionsBefore = serverCounter("heldPositionRequests");
                int acceptedBefore = serverCounter("acceptedPositions");
                positionsBefore = serverCounter("positionRequests");
                CountDownLatch stoppedAfterSend = new CountDownLatch(1);
                AtomicInteger stoppedAfterSendCode = new AtomicInteger(-1);
                AtomicInteger stoppedAfterSendCallbacks = new AtomicInteger();
                AtomicReference<Bundle> stoppedAfterSendResult = new AtomicReference<>();
                ResultReceiver stoppedAfterSendReceiver = new ResultReceiver(new Handler(Looper.getMainLooper())) {
                    @Override protected void onReceiveResult(int code, Bundle data) {
                        stoppedAfterSendCode.set(code);
                        stoppedAfterSendResult.set(data);
                        stoppedAfterSendCallbacks.incrementAndGet();
                        stoppedAfterSend.countDown();
                    }
                };
                assertNotNull(context.startService(new Intent(service)
                    .setAction(LostPersonDebugLocationService.ACTION_TEST_PUBLISH)
                    .putExtra(LostPersonDebugLocationService.EXTRA_RECEIVER, stoppedAfterSendReceiver)
                    .putExtra("deadline", SystemClock.elapsedRealtime() + 30000)));
                notification = waitForNotification(context);
                assertNotNull("La notification de publication est absente.", notification);
                binder.get().submitSyntheticFix();
                deadline = SystemClock.elapsedRealtime() + 5000;
                while (serverCounter("heldPositionRequests") == heldPositionsBefore
                        && SystemClock.elapsedRealtime() < deadline) {
                    Thread.sleep(25);
                }
                assertEquals(heldPositionsBefore + 1, serverCounter("heldPositionRequests"));
                heldPosition = true;
                assertEquals(acceptedBefore + 1, serverCounter("acceptedPositions"));
                actions = notification.getNotification().actions;
                assertNotNull(actions);
                assertEquals(1, actions.length);
                actions[0].actionIntent.send();
                assertTrue("L'arrêt après envoi ne répond pas.", stoppedAfterSend.await(5, TimeUnit.SECONDS));
                assertEquals(1, stoppedAfterSendCode.get());
                assertEquals("Relevé de test arrêté.", stoppedAfterSendResult.get().getString("error"));
                assertFalse(stoppedAfterSendResult.get().containsKey("latitude"));
                assertFalse(stoppedAfterSendResult.get().containsKey("longitude"));
                assertTrue(serverRequest("/test/release-position").getBoolean("released"));
                heldPosition = false;
                transport.clearCredential();
                InstrumentationRegistry.getInstrumentation().waitForIdleSync();
                assertEquals("Une seconde position a été transmise.", positionsBefore + 1, serverCounter("positionRequests"));
                assertEquals("La position déjà reçue ne peut pas être annulée.", acceptedBefore + 1,
                    serverCounter("acceptedPositions"));
                assertEquals("Le service a répondu plusieurs fois.", 1, stoppedAfterSendCallbacks.get());
            } finally {
                if (held) serverRequest("/test/release-search");
                if (heldPosition) serverRequest("/test/release-position");
                context.stopService(service);
                if (didBind) context.unbindService(connection);
                transport.clearCredential();
            }
        } finally {
            HttpsURLConnection.setDefaultSSLSocketFactory(previous);
        }
    }

    @Test
    public void syntheticServiceRejectsNonLocalOrigin() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assumeTrue("com.generationliaison.app.verification".equals(context.getPackageName())
            && "true".equals(InstrumentationRegistry.getArguments().getString("nonlocal_origin_test")));
        assertEquals("https://example.test", new LostPersonDebugTransport(context).configuredOrigin().toString());
        CountDownLatch bound = new CountDownLatch(1);
        CountDownLatch completed = new CountDownLatch(1);
        AtomicReference<LostPersonDebugLocationService.VerificationBinder> binder = new AtomicReference<>();
        AtomicReference<Bundle> result = new AtomicReference<>();
        AtomicInteger resultCode = new AtomicInteger(-1);
        ServiceConnection connection = new ServiceConnection() {
            @Override public void onServiceConnected(ComponentName name, IBinder service) {
                binder.set((LostPersonDebugLocationService.VerificationBinder) service);
                bound.countDown();
            }
            @Override public void onServiceDisconnected(ComponentName name) {}
        };
        ResultReceiver receiver = new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override protected void onReceiveResult(int code, Bundle data) {
                resultCode.set(code);
                result.set(data);
                completed.countDown();
            }
        };
        Intent service = new Intent(context, LostPersonDebugLocationService.class);
        boolean didBind = false;
        try (ActivityScenario<MainActivity> ignored = ActivityScenario.launch(MainActivity.class)) {
            try {
                didBind = context.bindService(new Intent(service).setAction(LostPersonDebugLocationService.ACTION_TEST_BIND),
                    connection, Context.BIND_AUTO_CREATE);
                assertTrue(didBind);
                assertTrue(bound.await(10, TimeUnit.SECONDS));
                assertNotNull(binder.get());
                assertNotNull(context.startService(new Intent(service)
                    .setAction(LostPersonDebugLocationService.ACTION_TEST_PUBLISH)
                    .putExtra(LostPersonDebugLocationService.EXTRA_RECEIVER, receiver)
                    .putExtra("deadline", SystemClock.elapsedRealtime() + 30000)));
                assertNotNull("La notification de publication est absente.", waitForNotification(context));
                binder.get().submitSyntheticFix();
                assertTrue("Le refus de publication ne répond pas.", completed.await(10, TimeUnit.SECONDS));
                assertEquals(1, resultCode.get());
                assertEquals("Serveur de vérification local requis.", result.get().getString("error"));
                assertFalse(result.get().containsKey("latitude"));
                assertFalse(result.get().containsKey("longitude"));
            } finally {
                context.stopService(service);
                if (didBind) context.unbindService(connection);
            }
        }
    }
}
