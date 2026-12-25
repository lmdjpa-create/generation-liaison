package com.generationliaison.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class LostPersonDebugVault {
    private static final String ALIAS = "lost_person_debug_grant_v1";
    private static final int IV_LENGTH = 12;
    private static final int MAX_BYTES = 256;
    private final AtomicFile file;

    LostPersonDebugVault(Context context) {
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), "lost-person-debug-grant"));
    }

    private KeyStore keyStore() throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }

    private SecretKey getKey(boolean create) throws GeneralSecurityException, IOException {
        KeyStore store = keyStore();
        SecretKey existing = (SecretKey) store.getKey(ALIAS, null);
        if (existing != null || !create) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return generator.generateKey();
    }

    synchronized void save(String credential, String origin) throws GeneralSecurityException, IOException {
        if (credential == null || !credential.matches("[a-f0-9]{64}")) throw new IllegalArgumentException("Invalid credential");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, getKey(true));
        cipher.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        if (iv.length != IV_LENGTH) throw new GeneralSecurityException("Unexpected IV size");
        byte[] ciphertext = cipher.doFinal(credential.getBytes(StandardCharsets.UTF_8));
        FileOutputStream out = file.startWrite();
        try {
            out.write(1);
            out.write(iv);
            out.write(ciphertext);
            file.finishWrite(out);
        } catch (IOException error) {
            file.failWrite(out);
            throw error;
        }
    }

    synchronized String read(String origin) throws GeneralSecurityException, IOException {
        SecretKey key = getKey(false);
        if (key == null) throw new GeneralSecurityException("Device credential is unavailable");
        byte[] bytes;
        try (FileInputStream in = file.openRead(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[128];
            int count;
            while ((count = in.read(buffer)) != -1) {
                if (out.size() + count > MAX_BYTES) throw new IOException("Invalid credential file");
                out.write(buffer, 0, count);
            }
            bytes = out.toByteArray();
        }
        if (bytes.length < 1 + IV_LENGTH + 16 || bytes[0] != 1) throw new IOException("Invalid credential file");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, Arrays.copyOfRange(bytes, 1, 1 + IV_LENGTH)));
        cipher.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
        String credential = new String(cipher.doFinal(Arrays.copyOfRange(bytes, 1 + IV_LENGTH, bytes.length)), StandardCharsets.UTF_8);
        if (!credential.matches("[a-f0-9]{64}")) throw new GeneralSecurityException("Invalid device credential");
        return credential;
    }

    synchronized void clear() throws GeneralSecurityException, IOException {
        keyStore().deleteEntry(ALIAS);
        file.delete();
        if (file.getBaseFile().exists()) throw new IOException("Could not remove device credential");
    }
}
