package app.fyrway.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.regex.Pattern;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Credentials storage backed by the Android Keystore.
 * A non-exportable AES-256-GCM key lives in AndroidKeyStore; values are encrypted with it and
 * the ciphertext (IV + data) is stored in private SharedPreferences. Excluded from backups.
 * (Replaces the deprecated androidx.security EncryptedSharedPreferences.)
 */
@CapacitorPlugin(name = "FyrwaySecureStorage")
public class FyrwaySecureStoragePlugin extends Plugin {
    private static final String KEY_ALIAS = "fyrway_secure_storage_v1";
    private static final String PREFS = "fyrway_secure_storage";
    private static final Pattern KEY_PATTERN = Pattern.compile("^[A-Za-z0-9._:-]{1,128}$");
    private static final int MAX_VALUE = 64 * 1024;

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
        }
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return gen.generateKey();
    }

    private String validKey(PluginCall call) {
        String k = call.getString("key");
        if (k == null || !KEY_PATTERN.matcher(k).matches()) {
            call.reject("invalid key");
            return null;
        }
        return k;
    }

    @PluginMethod
    public void get(PluginCall call) {
        String k = validKey(call);
        if (k == null) return;
        String stored = prefs().getString(k, null);
        JSObject ret = new JSObject();
        if (stored == null) {
            ret.put("value", null);
            call.resolve(ret);
            return;
        }
        try {
            ByteBuffer buf = ByteBuffer.wrap(Base64.decode(stored, Base64.NO_WRAP));
            byte[] iv = new byte[12];
            buf.get(iv);
            byte[] ct = new byte[buf.remaining()];
            buf.get(ct);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
            ret.put("value", new String(c.doFinal(ct), StandardCharsets.UTF_8));
            call.resolve(ret);
        } catch (Exception e) {
            // Key invalidated (e.g. restored onto another device): treat as missing.
            ret.put("value", null);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void set(PluginCall call) {
        String k = validKey(call);
        if (k == null) return;
        String v = call.getString("value");
        if (v == null || v.length() > MAX_VALUE) {
            call.reject("invalid value");
            return;
        }
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key());
            byte[] iv = c.getIV();
            byte[] ct = c.doFinal(v.getBytes(StandardCharsets.UTF_8));
            ByteBuffer out = ByteBuffer.allocate(iv.length + ct.length).put(iv).put(ct);
            prefs().edit().putString(k, Base64.encodeToString(out.array(), Base64.NO_WRAP)).apply();
            call.resolve();
        } catch (Exception e) {
            call.reject("Keystore encryption failed", e);
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String k = validKey(call);
        if (k == null) return;
        prefs().edit().remove(k).apply();
        call.resolve();
    }
}
