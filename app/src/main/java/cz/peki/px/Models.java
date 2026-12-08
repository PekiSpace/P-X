package cz.peki.px;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Jazykové modely pro překlad (Mozilla, stejné jako ve Firefoxu). Stahují se jen při prvním překladu
 * z daného jazyka, z Remote Settings Mozilly; nic jiného se tam neposílá. Do češtiny se překládá
 * přes angličtinu (Mozilla má jen model angličtina → čeština), takže z jiného jazyka jsou potřeba dva modely.
 * Uložené jsou ve files/models/<z>-<do>/ (model, lex, vocab … + files.json s názvy) a kontrolují se SHA-256.
 */
final class Models {
    static final String TARGET = "cs";
    private static final String RS = "https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records";
    private static final String CDN = "https://firefox-settings-attachments.cdn.mozilla.net/";

    interface Progress {
        void at(long done, long total);
    }

    /** Co se pro jednu dvojici stáhne. */
    static final class Plan {
        final String key;
        final List<String[]> files = new ArrayList<>();   // typ, název, umístění, sha256
        long bytes;

        Plan(String key) {
            this.key = key;
        }
    }

    private Models() {
    }

    static File dir(Context c) {
        File d = new File(c.getFilesDir(), "models");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    static boolean has(Context c, String key) {
        return new File(new File(dir(c), key), "files.json").exists();
    }

    /** Dvojice potřebné pro překlad z jazyka src do češtiny. */
    static List<String> needed(String src) {
        if ("en".equals(src)) return Arrays.asList("en-" + TARGET);
        return Arrays.asList(src + "-en", "en-" + TARGET);
    }

    static String langName(String code) {
        String n = Locale.forLanguageTag(code).getDisplayLanguage(new Locale("cs"));
        return n == null || n.isEmpty() || n.equals(code) ? code : n;
    }

    // ------------------------------------------------------------------ Remote Settings

    private static String get(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(20000);
        c.setReadTimeout(30000);
        try {
            if (c.getResponseCode() != 200) throw new IOException("Mozilla vrátila " + c.getResponseCode());
            try (InputStream in = c.getInputStream()) {
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                byte[] b = new byte[16384];
                int n;
                while ((n = in.read(b)) > 0) out.write(b, 0, n);
                return out.toString(StandardCharsets.UTF_8.name());
            }
        } finally {
            c.disconnect();
        }
    }

    /** Verze 1.x a 2.x bez omezení na kanál – ty umí překladač v aplikaci (Bergamot v0.6.0). */
    private static int[] version(JSONObject r) {
        if (!r.optString("filter_expression", "").isEmpty()) return null;
        String v = r.optString("version");
        if (!v.matches("[12]\\.\\d+")) return null;
        String[] p = v.split("\\.");
        return new int[]{Integer.parseInt(p[0]), Integer.parseInt(p[1])};
    }

    /** Vybere soubory nejnovější použitelné verze; null = Mozilla tuhle dvojici nemá. */
    static Plan plan(String key) throws IOException {
        String[] ft = key.split("-");
        JSONArray data;
        try {
            data = new JSONObject(get(RS + "?fromLang=" + ft[0] + "&toLang=" + ft[1])).getJSONArray("data");
        } catch (org.json.JSONException e) {
            throw new IOException("nečitelná odpověď Mozilly");
        }
        Map<String, JSONObject> best = new HashMap<>();
        Map<String, int[]> bestV = new HashMap<>();
        for (int i = 0; i < data.length(); i++) {
            JSONObject r = data.optJSONObject(i);
            if (r == null) continue;
            int[] v = version(r);
            if (v == null || r.optJSONObject("attachment") == null) continue;
            String type = r.optString("fileType");
            int[] old = bestV.get(type);
            if (old == null || v[0] > old[0] || (v[0] == old[0] && v[1] > old[1])) {
                best.put(type, r);
                bestV.put(type, v);
            }
        }
        // všechny soubory ze stejné hlavní verze jako model
        int[] mv = bestV.get("model");
        if (mv == null) return null;
        Plan p = new Plan(key);
        for (Map.Entry<String, JSONObject> e : best.entrySet()) {
            if (bestV.get(e.getKey())[0] != mv[0]) continue;
            JSONObject a = e.getValue().optJSONObject("attachment");
            p.files.add(new String[]{e.getKey(), e.getValue().optString("name"), a.optString("location"), a.optString("hash")});
            p.bytes += a.optLong("size");
        }
        boolean vocab = false, src = false, trg = false;
        for (String[] f : p.files) {
            if (f[0].equals("vocab")) vocab = true;
            if (f[0].equals("srcvocab")) src = true;
            if (f[0].equals("trgvocab")) trg = true;
        }
        return vocab || (src && trg) ? p : null;
    }

    /** Jazyky, ze kterých Mozilla umí překládat (do angličtiny, odtud do češtiny) – kód → název. */
    static List<String> sources(Context c) throws IOException {
        String cached = Prefs.of(c).getString("tr_sources", null);
        long at = Prefs.of(c).getLong("tr_sources_at", 0);
        if (cached != null && System.currentTimeMillis() - at < 7L * 24 * 3600 * 1000) {
            return new ArrayList<>(Arrays.asList(cached.split(",")));
        }
        TreeSet<String> s = new TreeSet<>();
        try {
            JSONArray data = new JSONObject(get(RS + "?toLang=en&fileType=model")).getJSONArray("data");
            for (int i = 0; i < data.length(); i++) {
                JSONObject r = data.optJSONObject(i);
                if (r != null && version(r) != null) s.add(r.optString("fromLang"));
            }
        } catch (org.json.JSONException e) {
            throw new IOException("nečitelná odpověď Mozilly");
        }
        s.add("en");
        s.remove(TARGET);
        s.remove("");
        Prefs.of(c).edit().putString("tr_sources", String.join(",", s)).putLong("tr_sources_at", System.currentTimeMillis()).apply();
        return new ArrayList<>(s);
    }

    // ------------------------------------------------------------------ stažení

    /** Stáhne soubory dvojice do dočasné složky, ověří SHA-256 a pak ji přejmenuje – nikdy nezůstane půlka. */
    static void download(Context c, Plan p, long already, long total, Progress cb, AtomicBoolean cancel) throws IOException {
        File tmp = new File(dir(c), p.key + ".part");
        deleteTree(tmp);
        //noinspection ResultOfMethodCallIgnored
        tmp.mkdirs();
        long done = already;
        JSONObject names = new JSONObject();
        try {
            for (String[] f : p.files) {
                File out = new File(tmp, f[0]);
                HttpURLConnection con = (HttpURLConnection) new URL(CDN + f[2]).openConnection();
                con.setConnectTimeout(20000);
                con.setReadTimeout(30000);
                try {
                    if (con.getResponseCode() != 200) throw new IOException("Mozilla vrátila " + con.getResponseCode());
                    MessageDigest md = MessageDigest.getInstance("SHA-256");
                    try (InputStream in = con.getInputStream(); FileOutputStream os = new FileOutputStream(out)) {
                        byte[] buf = new byte[64 * 1024];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            if (cancel.get()) throw new InterruptedIOException("zrušeno");
                            os.write(buf, 0, n);
                            md.update(buf, 0, n);
                            done += n;
                            cb.at(done, total);
                        }
                    }
                    StringBuilder hex = new StringBuilder();
                    for (byte b : md.digest()) hex.append(String.format(Locale.ROOT, "%02x", b));
                    if (!f[3].isEmpty() && !hex.toString().equalsIgnoreCase(f[3])) throw new IOException("poškozený soubor " + f[1]);
                } catch (java.security.NoSuchAlgorithmException e) {
                    throw new IOException(e);
                } finally {
                    con.disconnect();
                }
                names.put(f[0], f[1]);
            }
            try (FileOutputStream os = new FileOutputStream(new File(tmp, "files.json"))) {
                os.write(names.toString().getBytes(StandardCharsets.UTF_8));
            }
            File fin = new File(dir(c), p.key);
            deleteTree(fin);
            if (!tmp.renameTo(fin)) throw new IOException("model nejde uložit");
        } catch (org.json.JSONException e) {
            deleteTree(tmp);
            throw new IOException(e);
        } catch (IOException e) {
            deleteTree(tmp);
            throw e;
        }
    }

    // ------------------------------------------------------------------ správa

    /** Stažené dvojice: klíč a velikost v bajtech. */
    static List<Object[]> installed(Context c) {
        List<Object[]> l = new ArrayList<>();
        File[] ds = dir(c).listFiles();
        if (ds == null) return l;
        Arrays.sort(ds);
        for (File d : ds) {
            if (!d.isDirectory() || d.getName().endsWith(".part") || !new File(d, "files.json").exists()) continue;
            long size = 0;
            File[] fs = d.listFiles();
            if (fs != null) for (File f : fs) size += f.length();
            l.add(new Object[]{d.getName(), size});
        }
        return l;
    }

    static void delete(Context c, String key) {
        deleteTree(new File(dir(c), key));
    }

    static String pairName(String key) {
        String[] p = key.split("-");
        return p.length == 2 ? langName(p[0]) + " → " + langName(p[1]) : key;
    }

    private static void deleteTree(File f) {
        File[] fs = f.listFiles();
        if (fs != null) for (File x : fs) deleteTree(x);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
