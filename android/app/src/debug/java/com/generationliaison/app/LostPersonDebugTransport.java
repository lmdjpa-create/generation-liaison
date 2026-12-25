package com.generationliaison.app;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.UUID;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONException;
import org.json.JSONObject;

final class LostPersonDebugTransport implements LostPersonDebugPositionPublisher.Transport {
    private static final Object LOCK = new Object();
    private static final int LIMIT = 4096;
    private final Context context;

    static final class HttpStatusException extends IOException {
        final int status;
        HttpStatusException(int status) {
            super("Unexpected HTTP status: " + status);
            this.status = status;
        }
    }

    LostPersonDebugTransport(Context context) {
        this.context = context.getApplicationContext();
    }

    static URI apiOrigin(String value) {
        URI uri = URI.create(value);
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null ||
                uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null ||
                !(uri.getPath() == null || uri.getPath().isEmpty() || "/".equals(uri.getPath())) ||
                uri.getPort() < -1 || uri.getPort() > 65535) {
            throw new IllegalArgumentException("Invalid API origin");
        }
        return uri;
    }

    URI configuredOrigin() throws IOException, JSONException {
        try (InputStream input = context.getAssets().open("public/lost-person-native.json")) {
            return apiOrigin(new JSONObject(readLimited(input)).getString("apiOrigin"));
        }
    }

    private static String readLimited(InputStream input) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[512];
        int count;
        while ((count = input.read(buffer)) != -1) {
            if (output.size() + count > LIMIT) throw new IOException("Response too large");
            output.write(buffer, 0, count);
        }
        return output.toString(StandardCharsets.UTF_8.name());
    }

    void installCredential(String credential) throws IOException, GeneralSecurityException, JSONException {
        synchronized (LOCK) {
            new LostPersonDebugVault(context).save(credential, configuredOrigin().toString());
        }
    }

    void clearCredential() throws IOException, GeneralSecurityException {
        synchronized (LOCK) {
            new LostPersonDebugVault(context).clear();
        }
    }

    void provisionCredential(String sessionToken, String registrationId, LostPersonDebugPositionPublisher.Guard guard)
            throws IOException, GeneralSecurityException, JSONException {
        if (sessionToken == null || !sessionToken.matches("[a-fA-F0-9]{64}") ||
                !validEventId(registrationId) || guard == null) {
            throw new IllegalArgumentException("Invalid device registration");
        }
        synchronized (LOCK) {
            guard.check();
            URI origin = configuredOrigin();
            LostPersonDebugPendingGrant pending = new LostPersonDebugPendingGrant(context);
            LostPersonDebugPendingGrant.Attempt attempt = new LostPersonDebugPendingGrant.Attempt(
                origin.toString(), registrationId, UUID.randomUUID().toString(), sessionFingerprint(sessionToken));
            pending.save(attempt);
            LostPersonDebugVault vault = new LostPersonDebugVault(context);
            try {
                JSONObject body = new JSONObject();
                body.put("registrationId", registrationId);
                body.put("attemptId", attempt.attemptId);
                JSONObject result = requestWithCredential(origin, sessionToken, "POST", "/api/lost-person/device-grants", body, guard);
                Object value = result.opt("credential");
                if (!(value instanceof String) || !((String) value).matches("[a-f0-9]{64}")) {
                    throw new JSONException("Invalid device grant acknowledgement");
                }
                guard.check();
                vault.save((String) value, origin.toString());
                guard.check();
                pending.clear();
            } catch (IOException | GeneralSecurityException | JSONException error) {
                try {
                    reconcilePendingCredential(sessionToken);
                } catch (IOException | GeneralSecurityException | JSONException cleanupError) {
                    error.addSuppressed(cleanupError);
                }
                try {
                    vault.clear();
                } catch (IOException | GeneralSecurityException cleanupError) {
                    error.addSuppressed(cleanupError);
                }
                throw error;
            }
        }
    }

    boolean reconcilePendingCredential(String sessionToken) throws IOException, GeneralSecurityException, JSONException {
        if (sessionToken == null || !sessionToken.matches("[a-fA-F0-9]{64}")) {
            throw new IllegalArgumentException("Invalid session credential");
        }
        synchronized (LOCK) {
            LostPersonDebugPendingGrant pending = new LostPersonDebugPendingGrant(context);
            LostPersonDebugPendingGrant.Attempt attempt = pending.read();
            if (attempt == null) return false;
            URI origin = configuredOrigin();
            if (!origin.toString().equals(attempt.origin)) throw new IOException("Pending authorization belongs to another origin");
            if (!sessionFingerprint(sessionToken).equals(attempt.sessionHash)) {
                throw new IOException("Pending authorization belongs to another session");
            }
            JSONObject body = new JSONObject();
            body.put("registrationId", attempt.registrationId);
            body.put("attemptId", attempt.attemptId);
            JSONObject result = requestWithCredential(origin, sessionToken, "POST",
                "/api/lost-person/device-grants/cancel", body, null, 200);
            if (!Boolean.TRUE.equals(result.opt("cancelled"))) throw new JSONException("Invalid cancellation acknowledgement");
            new LostPersonDebugVault(context).clear();
            pending.clear();
            return true;
        }
    }

    boolean clearPendingForRevokedSession(String sessionHash) throws IOException, GeneralSecurityException, JSONException {
        if (sessionHash == null || !sessionHash.matches("[a-f0-9]{64}")) {
            throw new IllegalArgumentException("Invalid session fingerprint");
        }
        synchronized (LOCK) {
            LostPersonDebugPendingGrant pending = new LostPersonDebugPendingGrant(context);
            LostPersonDebugPendingGrant.Attempt attempt = pending.read();
            if (attempt != null && !sessionHash.equals(attempt.sessionHash)) {
                throw new IOException("Pending authorization belongs to another session");
            }
            new LostPersonDebugVault(context).clear();
            if (attempt != null) pending.clear();
            return true;
        }
    }

    static String sessionFingerprint(String sessionToken) throws GeneralSecurityException {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(sessionToken.getBytes(StandardCharsets.UTF_8));
        StringBuilder result = new StringBuilder(digest.length * 2);
        for (byte value : digest) {
            result.append(Character.forDigit((value & 0xff) >>> 4, 16));
            result.append(Character.forDigit(value & 0x0f, 16));
        }
        return result.toString();
    }

    void revokeCredential() throws IOException, GeneralSecurityException, JSONException {
        synchronized (LOCK) {
            JSONObject result = request("DELETE", "/api/lost-person/device/grant", null, null);
            if (!Boolean.TRUE.equals(result.opt("revoked"))) {
                throw new JSONException("Invalid revocation acknowledgement");
            }
            new LostPersonDebugVault(context).clear();
        }
    }

    @Override
    public String activeEventId(LostPersonDebugPositionPublisher.Guard guard)
            throws IOException, GeneralSecurityException, JSONException {
        if (guard == null) throw new IllegalArgumentException("Missing request guard");
        synchronized (LOCK) {
            guard.check();
            JSONObject result = request("GET", "/api/lost-person/device/search", null, guard);
            if (!(result.opt("active") instanceof Boolean) || !result.has("eventId")) {
                throw new JSONException("Invalid search state");
            }
            boolean active = result.getBoolean("active");
            String eventId = result.isNull("eventId") ? null : result.getString("eventId");
            if (active != (eventId != null) || (eventId != null && !validEventId(eventId))) {
                throw new JSONException("Invalid search state");
            }
            return eventId;
        }
    }

    @Override
    public String sendPosition(String eventId, double latitude, double longitude, double accuracy, String capturedAt,
                               LostPersonDebugPositionPublisher.Guard guard)
            throws IOException, GeneralSecurityException, JSONException {
        if (!validEventId(eventId) || !validPosition(latitude, longitude, accuracy, capturedAt) || guard == null) {
            throw new IllegalArgumentException("Invalid position");
        }
        synchronized (LOCK) {
            guard.check();
            JSONObject body = new JSONObject();
            body.put("latitude", latitude);
            body.put("longitude", longitude);
            body.put("accuracyMeters", accuracy);
            body.put("capturedAt", capturedAt);
            JSONObject result = request("POST", "/api/lost-person/device/events/" + eventId + "/positions", body, guard);
            String positionId = result.getString("positionId");
            if (!validEventId(positionId) || !capturedAt.equals(result.getString("capturedAt"))) {
                throw new JSONException("Invalid position acknowledgement");
            }
            return positionId;
        }
    }

    static boolean validEventId(String value) {
        try {
            return value != null && UUID.fromString(value).toString().equals(value);
        } catch (IllegalArgumentException error) {
            return false;
        }
    }

    static boolean validPosition(double latitude, double longitude, double accuracy, String capturedAt) {
        return Double.isFinite(latitude) && latitude >= -90 && latitude <= 90 &&
            Double.isFinite(longitude) && longitude >= -180 && longitude <= 180 &&
            Double.isFinite(accuracy) && accuracy >= 0 && capturedAt != null &&
            capturedAt.matches("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z");
    }

    private JSONObject request(String method, String path, JSONObject body, LostPersonDebugPositionPublisher.Guard guard)
            throws IOException, GeneralSecurityException, JSONException {
        if (!"DELETE".equals(method) && new LostPersonDebugPendingGrant(context).read() != null) {
            throw new IOException("A device authorization needs reconciliation");
        }
        URI origin = configuredOrigin();
        LostPersonDebugVault vault = new LostPersonDebugVault(context);
        String credential = vault.read(origin.toString());
        try {
            return requestWithCredential(origin, credential, method, path, body, guard);
        } catch (HttpStatusException error) {
            if (error.status == 401) vault.clear();
            throw error;
        }
    }

    private JSONObject requestWithCredential(URI origin, String credential, String method, String path, JSONObject body,
                                             LostPersonDebugPositionPublisher.Guard guard)
            throws IOException, JSONException {
        return requestWithCredential(origin, credential, method, path, body, guard, method.equals("POST") ? 201 : 200);
    }

    private JSONObject requestWithCredential(URI origin, String credential, String method, String path, JSONObject body,
                                             LostPersonDebugPositionPublisher.Guard guard, int expectedStatus)
            throws IOException, JSONException {
        if (body == null && guard != null) guard.check();
        HttpsURLConnection connection = (HttpsURLConnection) origin.resolve(path).toURL().openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(10000);
        connection.setReadTimeout(10000);
        connection.setUseCaches(false);
        connection.setRequestMethod(method);
        connection.setRequestProperty("Authorization", "Bearer " + credential);
        connection.setRequestProperty("Accept", "application/json");
        try {
            if (body != null) {
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream output = connection.getOutputStream()) {
                    if (guard != null) guard.check();
                    output.write(bytes);
                }
            }
            int status = connection.getResponseCode();
            if (status != expectedStatus) {
                throw new HttpStatusException(status);
            }
            try (InputStream input = connection.getInputStream()) {
                return new JSONObject(readLimited(input));
            }
        } finally {
            connection.disconnect();
        }
    }
}
