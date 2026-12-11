package cz.peki.px;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Záloha celé aplikace do jednoho souboru: nastavení (i nastavení webů, schované prvky, nezabezpečené weby, účty),
 * záložky, Rychlý přístup, historie, otevřené panely, vlastní seznam blokování (hosts) a uložená hesla.
 * Bez šifrování je to čitelný JSON (hesla v něm jsou vidět), se šifrováním PBKDF2-SHA256 + AES-256-GCM heslem zálohy.
 * Přihlášení na webech (cookies) zálohovat nejde – WebView je nevydá.
 */
final class Backup {
    static final String KIND = "P-X záloha";
    private static final byte[] MAGIC = "PXBAK1\n".getBytes(StandardCharsets.US_ASCII);
    private static final String[] FILES = {"bookmarks.json", "favs.json", "history.json", "tabs.json", "hosts.txt"};
    /** klíče, které patří k tomuhle telefonu (zámek hesel, odvozený seznam webů s hesly …) */
    private static final Set<String> LOCAL = new HashSet<>(Arrays.asList(Prefs.PW_LOCK, "pw_hosts", "notif_asked"));

    private Backup() {
    }

    // ------------------------------------------------------------------ vytvoření

    /** JSON se vším (hesla potřebují odemčený trezor – jinak Vault.NeedAuth). */
    static String build(Context c, String app) throws Exception {
        JSONObject root = new JSONObject();
        root.put("kind", KIND);
        root.put("v", 1);
        root.put("app", app);
        root.put("created", System.currentTimeMillis());
        root.put("prefs", prefsJson(Prefs.of(c)));
        JSONObject files = new JSONObject();
        for (String name : FILES) {
            File f = new File(c.getFilesDir(), name);
            if (f.exists()) files.put(name, new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8));
        }
        root.put("files", files);
        root.put("logins", new JSONObject(Vault.get(c).backupJson()));
        return root.toString();
    }

    static byte[] plain(String json) {
        return json.getBytes(StandardCharsets.UTF_8);
    }

    static byte[] encrypt(String json, char[] password) throws Exception {
        ByteArrayOutputStream z = new ByteArrayOutputStream();
        try (GZIPOutputStream g = new GZIPOutputStream(z)) {
            g.write(json.getBytes(StandardCharsets.UTF_8));
        }
        byte[] salt = new byte[16];
        new SecureRandom().nextBytes(salt);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, derive(password, salt));
        byte[] enc = c.doFinal(z.toByteArray());
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(MAGIC);
        out.write(salt);
        out.write(c.getIV());
        out.write(enc);
        return out.toByteArray();
    }

    // ------------------------------------------------------------------ čtení

    static boolean encrypted(byte[] data) {
        if (data.length < MAGIC.length + 28) return false;
        for (int i = 0; i < MAGIC.length; i++) if (data[i] != MAGIC[i]) return false;
        return true;
    }

    /** Nešifrovaná záloha → JSON, nebo null, když to záloha není. */
    static JSONObject readPlain(byte[] data) {
        try {
            JSONObject o = new JSONObject(new String(data, StandardCharsets.UTF_8));
            return KIND.equals(o.optString("kind")) ? o : null;
        } catch (Exception e) {
            return null;
        }
    }

    /** Šifrovaná záloha; špatné heslo = výjimka. */
    static JSONObject decrypt(byte[] data, char[] password) throws Exception {
        int p = MAGIC.length;
        byte[] salt = Arrays.copyOfRange(data, p, p + 16);
        byte[] iv = Arrays.copyOfRange(data, p + 16, p + 28);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, derive(password, salt), new GCMParameterSpec(128, iv));
        byte[] z = c.doFinal(data, p + 28, data.length - p - 28);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (GZIPInputStream g = new GZIPInputStream(new ByteArrayInputStream(z))) {
            byte[] b = new byte[16384];
            int n;
            while ((n = g.read(b)) > 0) out.write(b, 0, n);
        }
        JSONObject o = new JSONObject(out.toString("UTF-8"));
        if (!KIND.equals(o.optString("kind"))) throw new IllegalArgumentException("není záloha");
        return o;
    }

    // ------------------------------------------------------------------ obnova

    /**
     * Obnoví zálohu. replace = všechno nahradit tím, co je v záloze; jinak přidat k současným datům
     * (nastavení jen chybějící, záložky / Rychlý přístup / historie / hosts / hesla sloučit). Hesla potřebují odemčený trezor.
     */
    static void restore(Context c, JSONObject root, boolean replace) throws Exception {
        // hesla první – když chce ověření, nic jiného se ještě nezměnilo
        JSONObject lg = root.optJSONObject("logins");
        if (lg != null) {
            List<Vault.Login> in = Vault.parseBackupJson(lg.toString());
            if (replace) Vault.get(c).replaceAll(in);
            else Vault.get(c).merge(in);
        }
        JSONObject prefs = root.optJSONObject("prefs");
        if (prefs != null) restorePrefs(Prefs.of(c), prefs, replace);
        JSONObject files = root.optJSONObject("files");
        if (files != null) {
            for (String name : FILES) {
                if (!files.has(name)) continue;
                String in = files.optString(name);
                File f = new File(c.getFilesDir(), name);
                String out;
                if (replace || !f.exists()) out = in;
                else if (name.equals("tabs.json")) continue;          // otevřené panely jen při nahrazení
                else if (name.equals("hosts.txt")) out = mergeLines(read(f), in);
                else out = mergeByUrl(read(f), in);
                File tmp = new File(c.getFilesDir(), name + ".restore");
                Files.write(tmp.toPath(), out.getBytes(StandardCharsets.UTF_8));
                if (!tmp.renameTo(f)) throw new java.io.IOException("soubor " + name + " nejde zapsat");
            }
        }
    }

    private static String read(File f) throws Exception {
        return new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
    }

    /** Pole záznamů s "url" – současné zůstanou, ze zálohy přibudou chybějící. */
    private static String mergeByUrl(String cur, String in) {
        try {
            JSONArray a = new JSONArray(cur);
            JSONArray b = new JSONArray(in);
            Set<String> have = new HashSet<>();
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o != null) have.add(o.optString("url") + "\u0000" + o.optString("folder"));
            }
            for (int i = 0; i < b.length(); i++) {
                JSONObject o = b.optJSONObject(i);
                if (o != null && have.add(o.optString("url") + "\u0000" + o.optString("folder"))) a.put(o);
            }
            return a.toString();
        } catch (Exception e) {
            return cur;
        }
    }

    private static String mergeLines(String cur, String in) {
        Set<String> have = new HashSet<>(Arrays.asList(cur.split("\n")));
        StringBuilder sb = new StringBuilder(cur);
        if (sb.length() > 0 && sb.charAt(sb.length() - 1) != '\n') sb.append('\n');
        for (String l : in.split("\n")) if (!l.trim().isEmpty() && have.add(l)) sb.append(l).append('\n');
        return sb.toString();
    }

    // ------------------------------------------------------------------ nastavení

    private static JSONObject prefsJson(SharedPreferences p) throws Exception {
        JSONObject o = new JSONObject();
        for (Map.Entry<String, ?> e : p.getAll().entrySet()) {
            if (LOCAL.contains(e.getKey())) continue;
            Object v = e.getValue();
            JSONObject x = new JSONObject();
            if (v instanceof Boolean) x.put("t", "b").put("v", v);
            else if (v instanceof Integer) x.put("t", "i").put("v", v);
            else if (v instanceof Long) x.put("t", "l").put("v", v);
            else if (v instanceof Float) x.put("t", "f").put("v", ((Float) v).doubleValue());
            else if (v instanceof String) x.put("t", "s").put("v", v);
            else if (v instanceof Set) {
                JSONArray a = new JSONArray();
                for (Object s : (Set<?>) v) a.put(String.valueOf(s));
                x.put("t", "set").put("v", a);
            } else continue;
            o.put(e.getKey(), x);
        }
        return o;
    }

    private static void restorePrefs(SharedPreferences p, JSONObject in, boolean replace) throws Exception {
        Map<String, Object> keep = new LinkedHashMap<>();
        Map<String, ?> cur = p.getAll();
        for (String k : LOCAL) if (cur.containsKey(k)) keep.put(k, cur.get(k));
        SharedPreferences.Editor ed = p.edit();
        if (replace) ed.clear();
        for (Iterator<String> it = in.keys(); it.hasNext(); ) {
            String k = it.next();
            if (LOCAL.contains(k)) continue;
            JSONObject x = in.optJSONObject(k);
            if (x == null) continue;
            String t = x.optString("t");
            if (t.equals("set")) {
                Set<String> s = new HashSet<>();
                JSONArray a = x.optJSONArray("v");
                if (a != null) for (int i = 0; i < a.length(); i++) s.add(a.optString(i));
                if (!replace && cur.get(k) instanceof Set) for (Object o : (Set<?>) cur.get(k)) s.add(String.valueOf(o));
                ed.putStringSet(k, s);
                continue;
            }
            if (!replace && cur.containsKey(k)) continue;
            switch (t) {
                case "b": ed.putBoolean(k, x.optBoolean("v")); break;
                case "i": ed.putInt(k, x.optInt("v")); break;
                case "l": ed.putLong(k, x.optLong("v")); break;
                case "f": ed.putFloat(k, (float) x.optDouble("v")); break;
                case "s": ed.putString(k, x.optString("v")); break;
                default: break;
            }
        }
        if (replace) {
            for (Map.Entry<String, Object> e : keep.entrySet()) {
                Object v = e.getValue();
                if (v instanceof Boolean) ed.putBoolean(e.getKey(), (Boolean) v);
                else if (v instanceof String) ed.putString(e.getKey(), (String) v);
                else if (v instanceof Set) {
                    Set<String> s = new HashSet<>();
                    for (Object o : (Set<?>) v) s.add(String.valueOf(o));
                    ed.putStringSet(e.getKey(), s);
                }
            }
        }
        ed.commit();
    }

    private static SecretKey derive(char[] password, byte[] salt) throws Exception {
        PBEKeySpec spec = new PBEKeySpec(password, salt, 210000, 256);
        byte[] k = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
        spec.clearPassword();
        return new SecretKeySpec(k, "AES");
    }
}
