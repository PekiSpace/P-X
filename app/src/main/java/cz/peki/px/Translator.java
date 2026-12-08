package cz.peki.px;

import android.annotation.SuppressLint;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Překladač v telefonu: skrytý WebView se stránkou z APK (assets/translator), ve které běží Bergamot od Mozilly
 * (WebAssembly ve workeru). Modely si bere ze složky files/models přes WebViewAssetLoader – na internet nesahá.
 * Po 3 minutách nečinnosti se zavře, aby nezabíral paměť (modely mají ve WebAssembly i stovky MB).
 */
final class Translator {
    interface Done {
        void ok(String json);

        void fail(String msg);
    }

    private static final String PAGE = "https://appassets.androidplatform.net/assets/translator/index.html";
    private static final long IDLE_MS = 3 * 60 * 1000;

    private final Context ctx;
    private final ViewGroup parent;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<Integer, Done> calls = new HashMap<>();
    private final List<Runnable> waiting = new ArrayList<>();
    private WebView web;
    private boolean pageReady;
    private int seq;
    private final Runnable idle = this::close;

    Translator(Context c, ViewGroup parent) {
        this.ctx = c;
        this.parent = parent;
    }

    /** Přeloží pole textů (JSON) modely dirs (např. de-en, en-cs). Výsledek je JSON pole ve stejném pořadí. */
    void translate(List<String> dirs, String textsJson, Done d) {
        String texts;
        try {
            texts = new JSONArray(textsJson).toString();   // jen platné pole řetězců – nic jiného do stránky překladače nejde
        } catch (Exception e) {
            d.fail("neplatná data");
            return;
        }
        main.removeCallbacks(idle);
        main.postDelayed(idle, IDLE_MS);
        ensure();
        Runnable r = () -> {
            int id = ++seq;
            calls.put(id, d);
            web.evaluateJavascript("PXT_translate(" + id + "," + new JSONArray(dirs) + "," + texts + ")", null);
        };
        if (pageReady) r.run();
        else waiting.add(r);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void ensure() {
        if (web != null) return;
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(ctx))
                .addPathHandler("/models/", new WebViewAssetLoader.InternalStoragePathHandler(ctx, Models.dir(ctx)))
                .build();
        web = new WebView(ctx);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "PXT");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                WebResourceResponse r = loader.shouldInterceptRequest(req.getUrl());
                // mimo soubory aplikace nic
                return r != null ? r : new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (view != web || !PAGE.equals(url)) return;
                pageReady = true;
                List<Runnable> l = new ArrayList<>(waiting);
                waiting.clear();
                for (Runnable r : l) r.run();
            }
        });
        // musí být v okně, jinak ho Android může uspat; 1×1 px a neviditelný
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(1, 1);
        web.setAlpha(0f);
        parent.addView(web, 0, lp);
        web.loadUrl(PAGE);
    }

    /** Zavře překladač a uvolní paměť (rozpracované překlady skončí chybou). */
    void close() {
        main.removeCallbacks(idle);
        if (web != null) {
            parent.removeView(web);
            web.destroy();
            web = null;
        }
        pageReady = false;
        waiting.clear();
        Map<Integer, Done> l = new HashMap<>(calls);
        calls.clear();
        for (Done d : l.values()) d.fail("překladač zavřený");
    }

    private final class Bridge {
        @JavascriptInterface
        public void done(int id, String json) {
            main.post(() -> {
                Done d = calls.remove(id);
                if (d == null) return;
                try {
                    d.ok(new JSONArray(json).toString());
                } catch (Exception e) {
                    d.fail("neplatný výsledek");
                }
            });
        }

        @JavascriptInterface
        public void error(int id, String msg) {
            main.post(() -> {
                if (id == 0) {
                    // překladač se nespustil – všechno čekající selže
                    Map<Integer, Done> l = new HashMap<>(calls);
                    calls.clear();
                    for (Done d : l.values()) d.fail(msg);
                    return;
                }
                Done d = calls.remove(id);
                if (d != null) d.fail(msg);
            });
        }

        @JavascriptInterface
        public void ready() {
        }
    }
}
