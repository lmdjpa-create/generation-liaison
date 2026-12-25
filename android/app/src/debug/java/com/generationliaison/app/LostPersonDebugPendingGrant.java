package com.generationliaison.app;

import android.content.Context;
import android.util.AtomicFile;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;

final class LostPersonDebugPendingGrant {
    static final class Attempt {
        final String origin;
        final String registrationId;
        final String attemptId;
        final String sessionHash;

        Attempt(String origin, String registrationId, String attemptId, String sessionHash) {
            this.origin = origin;
            this.registrationId = registrationId;
            this.attemptId = attemptId;
            this.sessionHash = sessionHash;
        }
    }

    private final AtomicFile file;

    LostPersonDebugPendingGrant(Context context) {
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), "lost-person-debug-pending-grant"));
    }

    Attempt read() throws IOException, JSONException {
        FileInputStream input;
        try {
            input = file.openRead();
        } catch (FileNotFoundException error) {
            File base = file.getBaseFile();
            if (!base.exists() && !new File(base.getPath() + ".bak").exists()) return null;
            throw error;
        }
        try (FileInputStream in = input; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[256];
            int count;
            while ((count = in.read(buffer)) != -1) {
                if (output.size() + count > 2048) throw new IOException("Invalid pending device authorization");
                output.write(buffer, 0, count);
            }
            JSONObject data = new JSONObject(output.toString(StandardCharsets.UTF_8.name()));
            String origin = data.getString("origin");
            String registrationId = data.getString("registrationId");
            String attemptId = data.getString("attemptId");
            String sessionHash = data.getString("sessionHash");
            try {
                if (!LostPersonDebugTransport.apiOrigin(origin).toString().equals(origin)
                        || !LostPersonDebugTransport.validEventId(registrationId)
                        || !LostPersonDebugTransport.validEventId(attemptId)
                        || !sessionHash.matches("[a-f0-9]{64}")) {
                    throw new IOException("Invalid pending device authorization");
                }
            } catch (IllegalArgumentException error) {
                throw new IOException("Invalid pending device authorization", error);
            }
            return new Attempt(origin, registrationId, attemptId, sessionHash);
        }
    }

    void save(Attempt attempt) throws IOException, JSONException {
        if (read() != null) throw new IOException("A device authorization needs reconciliation");
        JSONObject data = new JSONObject();
        data.put("origin", attempt.origin);
        data.put("registrationId", attempt.registrationId);
        data.put("attemptId", attempt.attemptId);
        data.put("sessionHash", attempt.sessionHash);
        byte[] bytes = data.toString().getBytes(StandardCharsets.UTF_8);
        FileOutputStream output = file.startWrite();
        try {
            output.write(bytes);
            file.finishWrite(output);
        } catch (IOException error) {
            file.failWrite(output);
            throw error;
        }
    }

    void clear() throws IOException {
        file.delete();
        File base = file.getBaseFile();
        if (base.exists() || new File(base.getPath() + ".bak").exists()) {
            throw new IOException("Could not remove pending device authorization");
        }
    }
}
