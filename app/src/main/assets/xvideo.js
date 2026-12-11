// P-X: videa na X – stahování a cesta z prohlížeče videa na příspěvek. Nic nikam neposílá.
//
// X přehrává video po kouscích (blob), takže v stránce není soubor ke stažení. V datech příspěvků
// (GraphQL, které si X stahuje) ale posílá i přímé adresy MP4 v několika kvalitách – skript si je jen
// poznamená (k náhledu videa a k příspěvku). Aplikace se pak zeptá přes __pxVid.at(x, y) / __pxVid.post().
//
// Prohlížeč videa / fotky (…/status/ID/video/N): klepnutí na text příspěvku otevře příspěvek
// (odkazy, hashtagy a zmínky v textu fungují dál normálně).
(() => {
  "use strict";
  if (window.__pxVid) return;
  const byPoster = new Map();   // cesta náhledu (pbs.twimg.com/…) → video
  const byTweet = new Map();    // id příspěvku → [video, …]

  const posterKey = (u) => {
    try {
      const x = new URL(u, location.href);
      return x.pathname.replace(/\.(jpg|jpeg|png|webp)$/i, "");
    } catch (e) {
      return null;
    }
  };

  /** Jedno médium z dat X → { poster, duration, variants: [{ url, bitrate, w, h }] } (jen MP4). */
  const readMedia = (m) => {
    const vi = m && m.video_info;
    if (!vi || !Array.isArray(vi.variants)) return null;
    const variants = [];
    for (const v of vi.variants) {
      if (!v || !v.url || !/mp4/i.test(v.content_type || "")) continue;
      const r = /\/(\d+)x(\d+)\//.exec(v.url);
      variants.push({ url: v.url, bitrate: v.bitrate || 0, w: r ? +r[1] : 0, h: r ? +r[2] : 0 });
    }
    if (!variants.length) return null;
    variants.sort((a, b) => (b.bitrate - a.bitrate) || (b.w * b.h - a.w * a.h));
    return { poster: m.media_url_https || "", duration: vi.duration_millis || 0, gif: m.type === "animated_gif", variants };
  };

  const remember = (tweetId, list) => {
    if (!list.length) return;
    if (tweetId) byTweet.set(String(tweetId), list);
    for (const v of list) {
      const k = posterKey(v.poster);
      if (k) byPoster.set(k, v);
    }
  };

  /** Projde data X a najde příspěvky s videem (i citované, i ve vláknech). */
  const scan = (o, depth) => {
    if (!o || typeof o !== "object" || depth > 60) return;
    if (Array.isArray(o)) {
      for (const x of o) scan(x, depth + 1);
      return;
    }
    const leg = o.legacy;
    const media = leg && leg.extended_entities && leg.extended_entities.media;
    if (Array.isArray(media)) {
      const list = [];
      for (const m of media) {
        const v = readMedia(m);
        if (v) list.push(v);
      }
      remember(o.rest_id || leg.id_str, list);
    }
    for (const k in o) {
      const v = o[k];
      if (v && typeof v === "object") scan(v, depth + 1);
    }
  };

  const log = (s) => { try { if (window.PX && PX.log) PX.log(String(s).slice(0, 300)); } catch (e) {} };
  const opOf = (url) => {
    const m = /\/graphql\/[^/]+\/([A-Za-z0-9_]+)/.exec(url || "");
    return m ? m[1] : "";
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
  const count = () => byPoster.size;
  const scanned = (data, url) => {
    const before = count();
    scan(data, 0);
    const n = count() - before;
    if (n > 0) log("VIDEA: zachyceno " + n + " · " + (opOf(url) || "data") + " · celkem " + count());
  };
  const take = (text, url) => {
    if (!text || typeof text !== "string" || text.length < 20 || text.indexOf("video_info") < 0) return;
    try {
      scanned(JSON.parse(text), url);
    } catch (e) {
      // není JSON
    }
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

  /** Video podle prvku <video> (náhled), jinak podle příspěvku, ve kterém je. */
  const forVideo = (vid) => {
    if (!vid) return null;
    const k = posterKey(vid.getAttribute("poster") || "");
    if (k && byPoster.has(k)) return [byPoster.get(k)];
    const art = vid.closest("article");
    const link = art && art.querySelector('a[href*="/status/"] time') && art.querySelector('a[href*="/status/"] time').closest("a");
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

  window.__pxVid = {
    /** Video na místě (CSS px) – pro podržení prstu. */
    at(x, y) {
      let el = document.elementFromPoint(x, y);
      let vid = null;
      for (let e = el; e && !vid; e = e.parentElement) {
        vid = e.tagName === "VIDEO" ? e : e.querySelector && e.querySelector("video");
        if (e.tagName === "ARTICLE") break;
      }
      return out(forVideo(vid));
    },
    /** Videa příspěvku, který je otevřený (stránka příspěvku nebo prohlížeč videa). */
    post() {
      const id = statusId();
      if (!id) return "";
      const l = byTweet.get(id);
      if (!l) {
        const v = document.querySelector("video");
        return out(forVideo(v));
      }
      const n = mediaIndex();
      return out(n && /\/video\//.test(location.pathname) && l[n - 1] ? [l[n - 1]] : l);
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
})();
