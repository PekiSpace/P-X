package cz.peki.px;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Překlad stránky do češtiny přes Google Překladač nebo DeepL – podle volby v menu.
 * Dávka textů (HTML s očíslovanými značkami z translate.js) jde jedním požadavkem na vybranou službu,
 * jazyk stránky služba pozná sama. Google je bez klíče, DeepL potřebuje vlastní API klíč (DeepL API Free stačí).
 */
final class Translator {
    interface Done {
        void ok(String json);

        void fail(String msg);
    }

    static final String GOOGLE = "google";
    static final String DEEPL = "deepl";
    static final String TARGET = "cs";

    private static final String GOOGLE_URL = "https://translate.googleapis.com/translate_a/t?client=gtx&sl=auto&tl=" + TARGET + "&format=html";
    private static final ExecutorService POOL = Executors.newFixedThreadPool(2);
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private Translator() {
    }

    static String name(String engine) {
        return DEEPL.equals(engine) ? "DeepL" : "Google";
    }

    /** Přeloží pole textů (JSON) vybranou službou. Výsledek (JSON pole ve stejném pořadí) přijde na hlavním vlákně. */
    static void translate(Context c, String engine, String textsJson, Done d) {
        JSONArray in;
        try {
            in = new JSONArray(textsJson);
            for (int i = 0; i < in.length(); i++) in.getString(i);   // jen pole řetězců
        } catch (Exception e) {
            d.fail("neplatná data");
            return;
        }
        String key = Prefs.deeplKey(c);
        POOL.execute(() -> {
            try {
                JSONArray out = DEEPL.equals(engine) ? deepl(key, in) : google(in);
                if (out.length() != in.length()) throw new IOException("služba vrátila jiný počet textů");
                for (int i = 0; i < out.length(); i++) out.put(i, tidy(out.getString(i)));
                String json = out.toString();
                MAIN.post(() -> d.ok(json));
            } catch (Exception e) {
                String msg = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                MAIN.post(() -> d.fail(msg));
            }
        });
    }

    /** Google dává kolem značek mezery navíc („<a>text</a> , dál“) – před interpunkcí je smaže. */
    private static String tidy(String s) {
        return s.replaceAll("(</[a-zA-Z0-9]+>)\\s+([,.;:!?)])", "$1$2");
    }

    // ------------------------------------------------------------------ Google

    private static JSONArray google(JSONArray in) throws Exception {
        StringBuilder body = new StringBuilder();
        for (int i = 0; i < in.length(); i++) {
            if (body.length() > 0) body.append('&');
            body.append("q=").append(URLEncoder.encode(in.getString(i), "UTF-8"));
        }
        String res = post(GOOGLE_URL, "application/x-www-form-urlencoded;charset=UTF-8", null, body.toString(), "Google");
        // [["překlad","en"], …] – jeden prvek na každý text
        JSONArray a = new JSONArray(res);
        JSONArray out = new JSONArray();
        for (int i = 0; i < a.length(); i++) {
            Object o = a.get(i);
            out.put(o instanceof JSONArray ? ((JSONArray) o).getString(0) : String.valueOf(o));
        }
        if (in.length() == 1 && out.length() == 2 && !(a.get(0) instanceof JSONArray)) {
            // jediný text může přijít i jako ["překlad","en"]
            JSONArray one = new JSONArray();
            one.put(out.getString(0));
            return one;
        }
        return out;
    }

    // ------------------------------------------------------------------ DeepL

    private static JSONArray deepl(String key, JSONArray in) throws Exception {
        if (key == null || key.isEmpty()) throw new IOException("chybí API klíč DeepL (Nastavení → Překlad)");
        String host = key.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com";
        JSONObject req = new JSONObject()
                .put("text", in)
                .put("target_lang", TARGET.toUpperCase(java.util.Locale.ROOT))
                .put("tag_handling", "html");
        String res = post(host + "/v2/translate", "application/json", "DeepL-Auth-Key " + key, req.toString(), "DeepL");
        JSONArray tr = new JSONObject(res).getJSONArray("translations");
        JSONArray out = new JSONArray();
        for (int i = 0; i < tr.length(); i++) out.put(tr.getJSONObject(i).getString("text"));
        return out;
    }

    // ------------------------------------------------------------------ HTTP

    private static String post(String url, String type, String auth, String body, String who) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", type);
        if (auth != null) c.setRequestProperty("Authorization", auth);
        try {
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            c.setFixedLengthStreamingMode(b.length);
            try (OutputStream o = c.getOutputStream()) {
                o.write(b);
            }
            int code = c.getResponseCode();
            if (code != 200) throw new IOException(error(who, code));
            try (InputStream i = c.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int n;
                while ((n = i.read(buf)) > 0) out.write(buf, 0, n);
                return out.toString(StandardCharsets.UTF_8.name());
            }
        } finally {
            c.disconnect();
        }
    }

    private static String error(String who, int code) {
        switch (code) {
            case 401:
            case 403:
                return who + " odmítl klíč (" + code + ")";
            case 429:
                return who + ": moc požadavků, zkus to za chvíli";
            case 456:
                return "DeepL: vyčerpaný měsíční limit znaků";
            default:
                return who + " vrátil " + code;
        }
    }

    // ------------------------------------------------------------------ úklid po překladači Mozilly

    /** Smaže jazykové modely, které stáhl dřívější překladač od Mozilly (až stovky MB). */
    static void removeOldModels(Context c) {
        File d = new File(c.getFilesDir(), "models");
        if (!d.exists()) return;
        POOL.execute(() -> delete(d));
    }

    private static void delete(File f) {
        File[] l = f.listFiles();
        if (l != null) for (File x : l) delete(x);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
