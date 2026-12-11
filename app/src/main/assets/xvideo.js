// P-X: videa na X – stahování a cesta z prohlížeče videa na příspěvek. Nic nikam neposílá.
//
// X přehrává video po kouscích (blob), takže v stránce není soubor ke stažení. V datech příspěvků
// (GraphQL, které si X stahuje) ale posílá i přímé adresy MP4 v několika kvalitách – skript si je jen
// poznamená (podle ID média a k příspěvku). Záloha nezávislá na tvaru dat: hledání adres MP4 v textu. Aplikace se pak zeptá přes __pxVid.at(x, y) / __pxVid.post().
//
// Prohlížeč videa / fotky (…/status/ID/video/N): klepnutí na text příspěvku otevře příspěvek
// (odkazy, hashtagy a zmínky v textu fungují dál normálně).
(() => {
  "use strict";
  if (window.__pxVid) return;
  const byMedia = new Map();    // ID média (z adresy videa i náhledu) → video
  const byTweet = new Map();    // id příspěvku → [video, …]

  /** ID média z adresy videa nebo náhledu: amplify_video/ID, ext_tw_video/ID, tweet_video/JMÉNO (GIF). */
  const mediaKeyOf = (u) => {
    const m = /\/(?:amplify_video|ext_tw_video|tweet_video)(?:_thumb)?\/([A-Za-z0-9_-]+)/.exec(String(u || ""));
    return m ? m[1] : null;
  };
  const sizeOf = (u) => {
    const r = /\/(\d+)x(\d+)\//.exec(u);
    return r ? [+r[1], +r[2]] : [0, 0];
  };
  const sortVariants = (variants) => variants.sort((a, b) => (b.bitrate - a.bitrate) || (b.w * b.h - a.w * a.h));

  /** Médium s video_info → { key, poster, duration, gif, variants: [{ url, bitrate, w, h }] } (jen MP4). */
  const readMedia = (m) => {
    const vi = m && m.video_info;
    if (!vi || !Array.isArray(vi.variants)) return null;
    const variants = [];
    for (const v of vi.variants) {
      if (!v || !v.url || !/mp4/i.test(v.content_type || "") && !/\.mp4(\?|$)/.test(v.url)) continue;
      const [w, h] = sizeOf(v.url);
      variants.push({ url: v.url, bitrate: v.bitrate || 0, w, h });
    }
    if (!variants.length) return null;
    sortVariants(variants);
    const poster = m.media_url_https || m.media_url || "";
    return {
      key: mediaKeyOf(variants[0].url) || mediaKeyOf(poster),
      poster, duration: vi.duration_millis || 0,
      gif: m.type === "animated_gif" || /\/tweet_video\//.test(variants[0].url), variants,
    };
  };

  let added = 0;
  const remember = (tweetId, v) => {
    if (!v || !v.key) return;
    const old = byMedia.get(v.key);
    if (!old) added++;
    // úplnější záznam (víc kvalit, délka) má přednost
    if (!old || v.variants.length > old.variants.length || (!old.duration && v.duration)) byMedia.set(v.key, v);
    if (!tweetId) return;
    const list = byTweet.get(String(tweetId)) || [];
    if (!list.some((x) => x.key === v.key)) list.push(v);
    byTweet.set(String(tweetId), list);
  };

  /** Projde data X: každý objekt s video_info, příspěvek = nejbližší nadřazený rest_id (i citované, vlákna). */
  const scan = (o, depth, tid) => {
    if (!o || typeof o !== "object" || depth > 80) return;
    if (Array.isArray(o)) {
      for (const x of o) scan(x, depth + 1, tid);
      return;
    }
    if (typeof o.rest_id === "string" && (o.legacy || o.core)) tid = o.rest_id;
    else if (o.legacy && typeof o.legacy.id_str === "string" && "full_text" in o.legacy) tid = o.legacy.id_str;
    if (o.video_info) remember(tid, readMedia(o));
    for (const k in o) {
      const v = o[k];
      if (v && typeof v === "object") scan(v, depth + 1, tid);
    }
  };

  /** Záloha nezávislá na tvaru dat: všechny adresy MP4 z video.twimg.com, seskupené podle ID média. */
  const MP4 = /https:\/\/video\.twimg\.com\/[^"'\s<>]+?\.mp4(?:\?[^"'\s<>]*)?/g;
  const scanText = (text) => {
    const t = text.indexOf("\\/") >= 0 ? text.replace(/\\\//g, "/") : text;
    const groups = new Map();
    for (const m of t.matchAll(MP4)) {
      const url = m[0];
      const key = mediaKeyOf(url);
      if (!key) continue;
      const g = groups.get(key) || new Set();
      g.add(url);
      groups.set(key, g);
    }
    for (const [key, urls] of groups) {
      const old = byMedia.get(key);
      if (old && old.variants.length >= urls.size) continue;
      const variants = [...urls].map((url) => {
        const [w, h] = sizeOf(url);
        return { url, bitrate: 0, w, h };
      });
      sortVariants(variants);
      remember(null, { key, poster: old ? old.poster : "", duration: old ? old.duration : 0, gif: /\/tweet_video\//.test(variants[0].url), variants });
    }
  };

  const log = (s) => { try { if (window.PX && PX.log) PX.log(String(s).slice(0, 400)); } catch (e) {} };
  const opOf = (url) => {
    const m = /\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/.exec(url || "");
    return m ? m[1] : (/\/graphql\b/.test(url || "") ? "graphql" : "data");
  };
  /** Adresa požadavku – text, Request i URL (X posílá různě). */
  const urlOf = (input) => {
    try {
      if (typeof input === "string") return input;
      if (input && typeof input.url === "string") return input.url;
      return input ? String(input) : "";
    } catch (e) {
      return "";
    }
  };
  const occurrences = (t, w) => {
    let n = 0;
    for (let i = t.indexOf(w); i >= 0 && n < 999; i = t.indexOf(w, i + w.length)) n++;
    return n;
  };

  // diagnostika (jen do aplikace): co v datech o videích bylo a co se z toho zachytilo
  const quiet = new Set();
  let snippets = 0;
  const report = (op, text, before) => {
    const n = added - before;
    if (n > 0) {
      log("VIDEA: zachyceno " + n + " · " + op + " · celkem " + byMedia.size);
      return;
    }
    if (typeof text !== "string" || quiet.has(op)) return;
    const vi = occurrences(text, "video_info"), vt = occurrences(text, "video.twimg.com");
    if (!vi && !vt) return;
    quiet.add(op);
    log("VIDEA: v " + op + " video_info " + vi + "×, video.twimg.com " + vt + "× – nic nového nezachyceno (známých " + byMedia.size + ")");
    if (snippets < 2 && !byMedia.size) {
      snippets++;
      const i = Math.max(text.indexOf("video_info"), text.indexOf("video.twimg.com"));
      log("VIDEA UKÁZKA " + op + ": …" + text.slice(Math.max(0, i - 150), i + 220).replace(/\s+/g, " ") + "…");
    }
  };
  const scanned = (data, url) => {
    const before = added;
    try { scan(data, 0, null); } catch (e) { log("VIDEA: chyba při čtení dat " + e); }
    report(opOf(url), null, before);
  };
  const take = (text, url) => {
    if (!text || typeof text !== "string" || text.length < 20) return;
    if (text.indexOf("video_info") < 0 && text.indexOf("video.twimg.com") < 0) return;
    const before = added;
    try {
      scan(JSON.parse(text), 0, null);
    } catch (e) {
      // není JSON – zůstane hledání adres v textu
    }
    try { scanText(text); } catch (e) { log("VIDEA: chyba při hledání adres " + e); }
    report(opOf(url), text, before);
  };

  // XHR: číst odpověď až po načtení (případný filtr reklam už proběhl)
  try {
    const XP = XMLHttpRequest.prototype;
    const open = XP.open;
    XP.open = function (method, url) {
      try {
        const u = urlOf(url);
        if (/\/graphql\/|\/api\//.test(u)) {
          this.addEventListener("load", function () {
            try {
              if (this.responseType === "" || this.responseType === "text") take(this.responseText, u);
              else if (this.responseType === "json" && this.response) scanned(this.response, u);
            } catch (e) {
              // nic
            }
          });
        }
      } catch (e) {
        // nic
      }
      return open.apply(this, arguments);
    };
  } catch (e) {
    // nic
  }
  // fetch: kopie odpovědi, stránka dostane originál beze změny
  try {
    const f = window.fetch;
    if (f) window.fetch = function (input, init) {
      const p = f.apply(this, arguments);
      try {
        const url = urlOf(input);
        if (/\/graphql\/|\/api\//.test(url)) {
          p.then((r) => {
            try {
              r.clone().text().then((t) => take(t, url), () => {});
            } catch (e) {
              // tělo už přečtené
            }
          }, () => {});
        }
      } catch (e) {
        // nic
      }
      return p;
    };
  } catch (e) {
    // nic
  }

  const statusId = () => {
    const r = /\/status\/(\d+)/.exec(location.pathname);
    return r ? r[1] : null;
  };
  const mediaIndex = () => {
    const r = /\/status\/\d+\/(?:video|photo)\/(\d+)/.exec(location.pathname);
    return r ? +r[1] : 0;
  };

  /** ID média podle prvku <video> (náhled), i když ho přehrávač vymění za blob. */
  const keyOfVideo = (vid) => {
    if (!vid) return null;
    return mediaKeyOf(vid.getAttribute("poster") || "") ||
      mediaKeyOf(vid.currentSrc || vid.src || "") ||
      mediaKeyOf((vid.querySelector("source") || {}).src || "");
  };

  /** Video podle prvku <video> (náhled), jinak podle příspěvku, ve kterém je. */
  const forVideo = (vid) => {
    if (!vid) return null;
    const k = keyOfVideo(vid);
    if (k && byMedia.has(k)) return [byMedia.get(k)];
    const art = vid.closest("article");
    const time = art && art.querySelector('a[href*="/status/"] time');
    const link = time && time.closest("a");
    const r = link && /\/status\/(\d+)/.exec(link.getAttribute("href"));
    if (r && byTweet.has(r[1])) return byTweet.get(r[1]);
    const id = statusId();
    if (id && byTweet.has(id)) {
      const l = byTweet.get(id);
      const n = mediaIndex();
      return n && l[n - 1] ? [l[n - 1]] : l;
    }
    return null;
  };

  const out = (list) => (list && list.length ? JSON.stringify(list) : "");
  /** Video na stránce je, ale v datech k němu MP4 není: „?“ + ID média (může být prázdné) – aplikace zkusí síť. */
  const miss = (vid) => "?" + (keyOfVideo(vid) || "");

  window.__pxVid = {
    /** Video na místě (CSS px) – pro podržení prstu. */
    at(x, y) {
      let el = document.elementFromPoint(x, y);
      let vid = null;
      for (let e = el; e && !vid; e = e.parentElement) {
        vid = e.tagName === "VIDEO" ? e : e.querySelector && e.querySelector("video");
        if (e.tagName === "ARTICLE") break;
      }
      if (!vid) return "";
      return out(forVideo(vid)) || miss(vid);
    },
    /** Videa příspěvku, který je otevřený (stránka příspěvku nebo prohlížeč videa). */
    post() {
      const id = statusId();
      if (!id) return "";
      const l = byTweet.get(id);
      const v = document.querySelector("video");
      if (!l) return out(forVideo(v)) || (v ? miss(v) : "");
      const n = mediaIndex();
      return out(n && /\/video\//.test(location.pathname) && l[n - 1] ? [l[n - 1]] : l);
    },
    /** První známé video z ID médií (od aplikace – co přehrávač stahoval ze sítě). */
    media(keys) {
      for (const k of keys || []) if (byMedia.has(k)) return out([byMedia.get(k)]);
      return "";
    },
    id: statusId,
  };

  // prohlížeč videa / fotky: text příspěvku → příspěvek
  document.addEventListener("click", (e) => {
    const r = /^(\/[^/]+\/status\/\d+)\/(?:video|photo)\/\d+/.exec(location.pathname);
    if (!r) return;
    const t = e.target;
    if (!t || !t.closest || !t.closest('[data-testid="tweetText"]') || t.closest("a")) return;
    e.preventDefault();
    e.stopPropagation();
    const post = r[1];
    const text = t.closest('[data-testid="tweetText"]');
    // X je jednostránková aplikace – nejdřív přes jeho směrování; když prohlížeč zůstane otevřený, načíst
    history.pushState(history.state, "", post);
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
    setTimeout(() => {
      if (text.isConnected) location.assign(post);
    }, 700);
  }, true);
  const hello = () => log("VIDEA: skript běží na " + location.pathname);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", hello, { once: true });
  else hello();
})();
