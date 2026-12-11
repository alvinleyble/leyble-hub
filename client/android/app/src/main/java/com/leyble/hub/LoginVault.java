package com.leyble.hub;

import android.app.KeyguardManager;
import android.content.Context;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;

import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * The PartnerKonnect login saved for one-tap sign-in, one per Leyble Hub user on this
 * phone.
 *
 * USER ID and PASSWORD are encrypted together with an AES key that lives in the Android
 * Keystore and can only be used after the person has just shown their fingerprint or
 * screen lock (on Android 11 and later the key is bound to each prompt through a
 * CryptoObject; before that, to the few seconds after it). The encrypted bytes sit in
 * this app's private files, never in Capacitor Preferences, localStorage or IndexedDB,
 * and are never sent anywhere. Nothing in this class logs.
 *
 * If the fingerprints or the screen lock change, Android makes the key unusable; that
 * counts as no saved login, and the leftovers are deleted.
 *
 * Each user has two key slots. A new login is sealed with the slot the saved one does not
 * use, and the file names its slot, so the saved login and its key stay as they are until
 * the new file has replaced it.
 */
final class LoginVault {

    static final class Unusable extends Exception {
        Unusable(Throwable cause) { super("unusable", cause); }
    }

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int TAG_BITS = 128;
    private static final int LEGACY_VALIDITY_SECONDS = 15;
    private static final int SLOTS = 2;

    private final Context context;

    LoginVault(Context context) {
        this.context = context.getApplicationContext();
    }

    /** One-tap sign-in needs a secure screen lock (a PIN, pattern or password). */
    boolean isDeviceSecure() {
        KeyguardManager km = (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
        return km != null && km.isDeviceSecure();
    }

    /** Per-prompt binding (CryptoObject with the screen lock allowed) needs Android 11. */
    static boolean bindsToPrompt() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R;
    }

    boolean has(String userId) {
        int slot = savedSlot(userId);
        return slot >= 0 && hasKey(alias(userId, slot));
    }

    void forget(String userId) {
        //noinspection ResultOfMethodCallIgnored
        file(userId).delete();
        for (int s = 0; s < SLOTS; s++) deleteKey(alias(userId, s));
    }

    // ── Encrypting (Save) ────────────────────────────────────────────────────

    /**
     * A cipher ready to encrypt with a fresh key in the slot the saved login does not use;
     * needs the prompt before doFinal. The saved login is untouched until store().
     */
    Cipher encryptCipher(String userId) throws GeneralSecurityException, IOException {
        String alias = alias(userId, freeSlot(userId));
        deleteKey(alias);
        SecretKey key = newKey(alias);
        Cipher c = Cipher.getInstance(TRANSFORMATION);
        c.init(Cipher.ENCRYPT_MODE, key);
        return c;
    }

    /**
     * Encrypt and keep, replacing the saved login. The cipher has been unlocked by the
     * prompt. If this throws, the saved login is still the one kept.
     */
    void store(String userId, Cipher unlocked, String user, String password)
            throws GeneralSecurityException, IOException {
        int slot = freeSlot(userId);
        byte[] plain;
        try {
            plain = new JSONObject().put("u", user).put("p", password).toString().getBytes(StandardCharsets.UTF_8);
        } catch (JSONException e) {
            throw new GeneralSecurityException("encode", e);
        }
        try {
            byte[] sealed = unlocked.doFinal(plain);
            byte[] iv = unlocked.getIV();
            File f = file(userId);
            //noinspection ResultOfMethodCallIgnored
            f.getParentFile().mkdirs();
            File tmp = new File(f.getParentFile(), f.getName() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(slot);
                out.write(iv.length);
                out.write(iv);
                out.write(sealed);
            }
            if (!tmp.renameTo(f)) throw new IOException("could not keep the saved login");
            deleteKey(alias(userId, 1 - slot));
        } finally {
            Arrays.fill(plain, (byte) 0);
        }
    }

    // ── Decrypting (one tap) ─────────────────────────────────────────────────

    /** A cipher ready to decrypt the saved login; needs the prompt before doFinal. */
    Cipher decryptCipher(String userId) throws Unusable, GeneralSecurityException, IOException {
        Sealed saved = read(userId);
        String alias = alias(userId, saved.slot);
        KeyStore ks = keyStore();
        if (!ks.containsAlias(alias)) throw new Unusable(null);
        SecretKey key = (SecretKey) ks.getKey(alias, null);
        Cipher c = Cipher.getInstance(TRANSFORMATION);
        try {
            c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, saved.iv));
        } catch (KeyPermanentlyInvalidatedException e) {
            throw new Unusable(e);
        }
        return c;
    }

    /** USER ID and PASSWORD, from a cipher the prompt unlocked. */
    String[] open(String userId, Cipher unlocked) throws Unusable, GeneralSecurityException, IOException {
        Sealed saved = read(userId);
        byte[] plain = null;
        try {
            plain = unlocked.doFinal(saved.sealed);
            JSONObject o = new JSONObject(new String(plain, StandardCharsets.UTF_8));
            return new String[] { o.getString("u"), o.getString("p") };
        } catch (AEADBadTagException | JSONException e) {
            throw new Unusable(e);
        } finally {
            if (plain != null) Arrays.fill(plain, (byte) 0);
        }
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    private static String safe(String userId) {
        return userId == null ? "none" : userId.replaceAll("[^A-Za-z0-9_-]", "_");
    }

    private static String alias(String userId, int slot) {
        return "leyblehub.partnerkonnect.login." + safe(userId) + (slot == 0 ? "" : "." + slot);
    }

    private File file(String userId) {
        return new File(new File(context.getFilesDir(), "partnerkonnect"), "login-" + safe(userId) + ".bin");
    }

    private static KeyStore keyStore() throws GeneralSecurityException, IOException {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        return ks;
    }

    private static boolean hasKey(String alias) {
        try {
            return keyStore().containsAlias(alias);
        } catch (GeneralSecurityException | IOException e) {
            return false;
        }
    }

    private static void deleteKey(String alias) {
        try {
            KeyStore ks = keyStore();
            if (ks.containsAlias(alias)) ks.deleteEntry(alias);
        } catch (GeneralSecurityException | IOException ignored) {
            // Nothing more can be removed.
        }
    }

    /** The slot the saved login's file names, or -1 when there is none to read. */
    private int savedSlot(String userId) {
        File f = file(userId);
        if (!f.isFile()) return -1;
        try (InputStream in = new FileInputStream(f)) {
            int slot = in.read();
            return slot >= 0 && slot < SLOTS ? slot : -1;
        } catch (IOException e) {
            return -1;
        }
    }

    private int freeSlot(String userId) {
        return savedSlot(userId) == 0 ? 1 : 0;
    }

    private static final class Sealed {
        final int slot;
        final byte[] iv;
        final byte[] sealed;

        Sealed(int slot, byte[] iv, byte[] sealed) {
            this.slot = slot;
            this.iv = iv;
            this.sealed = sealed;
        }
    }

    /** The saved login's file: its slot, the IV, and the sealed bytes. */
    private Sealed read(String userId) throws Unusable, IOException {
        byte[] all = readAll(file(userId));
        if (all.length < 2) throw new Unusable(null);
        int slot = all[0];
        int ivLen = all[1];
        if (slot < 0 || slot >= SLOTS || ivLen <= 0 || ivLen > 32 || all.length < 2 + ivLen + 16) {
            throw new Unusable(null);
        }
        return new Sealed(slot, Arrays.copyOfRange(all, 2, 2 + ivLen), Arrays.copyOfRange(all, 2 + ivLen, all.length));
    }

    private static SecretKey newKey(String alias) throws GeneralSecurityException {
        KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(alias,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true);
        if (bindsToPrompt()) {
            b.setUserAuthenticationParameters(0,
                KeyProperties.AUTH_BIOMETRIC_STRONG | KeyProperties.AUTH_DEVICE_CREDENTIAL);
        } else {
            //noinspection deprecation
            b.setUserAuthenticationValidityDurationSeconds(LEGACY_VALIDITY_SECONDS);
        }
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        g.init(b.build());
        return g.generateKey();
    }

    private static byte[] readAll(File f) throws IOException {
        try (InputStream in = new FileInputStream(f); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > 64 * 1024) throw new IOException("too large");
            }
            return out.toByteArray();
        }
    }
}
