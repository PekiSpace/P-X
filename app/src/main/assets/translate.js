// P-X: překlad stránky v telefonu (Mozilla Bergamot). Texty stránky jdou jen do aplikace, nikam na internet.
// Překládá textové uzly po dávkách – nejdřív to, co je vidět; nově přidaný obsah (rolování, načítání) průběžně.
// Strukturu stránky nemění (jen text v uzlech), „Původní stránka“ vrátí původní texty.
(function () {
  if (window.__pxTr) {
    window.__pxTr.resume();
    return;
  }
  if (!document.body || !window.PX) return;
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|CODE|PRE|TEXTAREA|INPUT|SELECT|OPTION|SVG|MATH|KBD|SAMP|VAR|IFRAME|CANVAS|TEMPLATE|TITLE|HEAD)$/;
  const LETTER = /\p{L}/u;
  const done = new WeakSet();
  const orig = [];
  const pending = new Map();
  let queue = [];
  let busy = false;
  let seq = 1;
  let stopped = false;
  let obs = null;

  const no = e => SKIP.test(e.tagName) || e.isContentEditable || e.getAttribute("translate") === "no"
    || (e.classList && e.classList.contains("notranslate"));

  function skipped(el) {
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) if (no(e)) return true;
    return false;
  }

  function add(n) {
    if (done.has(n)) return;
    const t = n.nodeValue;
    if (!t || t.trim().length < 2 || !LETTER.test(t)) return;
    done.add(n);
    queue.push(n);
  }

  function collect(root) {
    if (root.nodeType === 3) {
      if (root.parentElement && !skipped(root.parentElement)) add(root);
      return;
    }
    if (root.nodeType !== 1 || skipped(root)) return;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: n => n.nodeType === 1
        ? (no(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP)
        : NodeFilter.FILTER_ACCEPT,
    });
    let n;
    while ((n = w.nextNode())) add(n);
  }

  /** Nejdřív to, co je na obrazovce, pak pod ní, nakonec nad ní a skryté. */
  function order() {
    const h = innerHeight;
    const dist = new Map();
    for (const n of queue) {
      const e = n.parentElement;
      let d = 1e9;
      if (e) {
        const r = e.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) d = 5e8;
        else if (r.bottom < 0) d = 1e5 - r.bottom;
        else if (r.top > h) d = r.top;
        else d = 0;
      }
      dist.set(n, d);
    }
    queue.sort((a, b) => dist.get(a) - dist.get(b));
  }

  function next() {
    if (busy || stopped || !queue.length) return;
    const nodes = [];
    const texts = [];
    let chars = 0;
    while (queue.length && nodes.length < 50 && chars < 2500) {
      const n = queue.shift();
      if (!n.isConnected) continue;
      const t = n.nodeValue.trim();
      if (!t) continue;
      nodes.push(n);
      texts.push(t.replace(/­/g, ""));
      chars += t.length;
    }
    if (!nodes.length) return;
    busy = true;
    const id = seq++;
    pending.set(id, nodes);
    PX.trBatch(id, JSON.stringify(texts));
  }

  window.__pxTr = {
    apply(id, out) {
      const nodes = pending.get(id);
      pending.delete(id);
      busy = false;
      if (nodes && !stopped) {
        nodes.forEach((n, i) => {
          const tr = out[i];
          if (tr == null || !n.isConnected) return;
          const v = n.nodeValue;
          const ws = /^(\s*)[\s\S]*?(\s*)$/.exec(v);
          orig.push([n, v]);
          n.nodeValue = ws[1] + tr + ws[2];
        });
      }
      next();
    },
    fail(id) {
      pending.delete(id);
      busy = false;
    },
    resume() {
      next();
    },
    restore() {
      stopped = true;
      if (obs) obs.disconnect();
      for (const [n, v] of orig) if (n.isConnected) n.nodeValue = v;
      orig.length = 0;
      queue = [];
      pending.clear();
      delete window.__pxTr;
    },
  };

  collect(document.body);
  order();
  next();
  let timer = 0;
  obs = new MutationObserver(ms => {
    for (const m of ms) for (const n of m.addedNodes) collect(n);
    if (!timer) timer = setTimeout(() => {
      timer = 0;
      next();
    }, 150);
  });
  obs.observe(document.body, { childList: true, subtree: true });
})();
