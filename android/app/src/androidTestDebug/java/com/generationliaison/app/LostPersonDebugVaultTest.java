package com.generationliaison.app;

import static org.junit.Assert.*;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class LostPersonDebugVaultTest {
    @Test
    public void credentialIsEncryptedBoundToOriginAndRemovable() throws Exception {
        android.content.Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        LostPersonDebugVault vault = new LostPersonDebugVault(context);
        String credential = new String(new char[64]).replace('\0', 'a');
        String origin = "https://example.test";
        vault.clear();
        try {
            vault.save(credential, origin);
            assertEquals(credential, vault.read(origin));
            byte[] stored;
            try (FileInputStream input = new FileInputStream(new File(context.getNoBackupFilesDir(), "lost-person-debug-grant"));
                 ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[128];
                int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                stored = output.toByteArray();
            }
            assertFalse(new String(stored, StandardCharsets.ISO_8859_1).contains(credential));
            try {
                vault.read("https://other.example.test");
                fail("Credential was not bound to the configured origin");
            } catch (GeneralSecurityException expected) {
                // Expected.
            }
        } finally {
            vault.clear();
        }
        assertFalse(new File(context.getNoBackupFilesDir(), "lost-person-debug-grant").exists());
    }
}
