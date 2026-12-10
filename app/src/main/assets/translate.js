// P-X: překlad stránky do češtiny. Texty jdou do aplikace a ta je pošle vybrané službě (Google Překladač / DeepL).
//
// Překládá po celcích: odstavec / nadpis / příspěvek i s odkazy a zvýrazněním uvnitř jde do překladače jako jedna
// věta (HTML s očíslovanými značkami), takže překlad drží souvislosti. Výsledek se pak vrátí do PŮVODNÍCH textových
// uzlů podle značek – stránka nedostane nové prvky, odkazy a skripty webu (React …) fungují dál.
// Nejdřív to, co je vidět; nově přidaný obsah (rolování, načítání) průběžně. „Původní stránka“ vrátí původní texty.
(function () {
  if (window.__pxTr) {
    window.__pxTr.resume();
    return;
  }
  if (!document.body || !window.PX) return;
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|CODE|PRE|TEXTAREA|INPUT|SELECT|OPTION|SVG|MATH|KBD|SAMP|VAR|IFRAME|CANVAS|TEMPLATE|TITLE|HEAD|OBJECT|VIDEO|AUDIO)$/;
  const INLINE = /^(A|ABBR|B|BDI|BDO|BR|CITE|DATA|DFN|EM|FONT|I|IMG|INS|DEL|LABEL|MARK|Q|S|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|WBR|BIG|TT|STRIKE)$/;
  const VOID = /^(BR|IMG|WBR)$/;
  const LETTER = /\p{L}/u;
  const MAX_HTML = 4000;
  const seen = new WeakSet();     // celky a uzly, které už jsou ve frontě / přeložené
  const orig = [];                // [textový uzel, původní text]
  const pending = new Map();
  let queue = [];
  let busy = false;
  let seq = 1;
  let stopped = false;
  let obs = null;

  const no = e => SKIP.test(e.tagName) || e.isContentEditable || e.getAttribute("translate") === "no"
    || (e.classList && e.classList.contains("notranslate"));
  const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const blank = n => !n.nodeValue || !n.nodeValue.trim();

  function skipped(el) {
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) if (no(e)) return true;
    return false;
  }

  /** Jen řádkové prvky a text uvnitř (a je tam co překládat)? Pak je element jeden celek. */
  function inlineOnly(el) {
    let letters = false;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      if (n.nodeType === 3) {
        if (!letters && LETTER.test(n.nodeValue)) letters = true;
      } else if (!INLINE.test(n.tagName) && !no(n)) return false;
    }
    return letters;
  }

  /** Celek → HTML s očíslovanými značkami (data-p) a seznamy textových uzlů po prvcích. */
  function serialize(root) {
    const els = [root];
    const texts = [[]];
    function walk(el, k) {
      let h = "";
      for (const c of el.childNodes) {
        if (c.nodeType === 3) {
          if (!blank(c)) texts[k].push(c);
          h += esc(c.nodeValue);
        } else if (c.nodeType === 1) {
          const i = els.length;
          els.push(c);
          texts.push([]);
          const tag = c.tagName.toLowerCase();
          if (VOID.test(c.tagName)) h += `<${tag} data-p="${i}">`;
          else if (no(c)) h += `<span data-p="${i}"></span>`;  // nepřekládat – jen místo v textu
          else h += `<${tag} data-p="${i}">` + walk(c, i) + `</${tag}>`;
        }
      }
      return h;
    }
    const html = walk(root, 0);
    return { html, els, texts };
  }

  function addUnit(u) {
    if (seen.has(u.node)) return;
    seen.add(u.node);
    queue.push(u);
  }

  function addText(n) {
    if (seen.has(n) || blank(n) || n.nodeValue.trim().length < 2 || !LETTER.test(n.nodeValue)) return;
    addUnit({ node: n, html: esc(n.nodeValue.trim()), els: null, texts: null });
  }

  function addElement(el) {
    const s = serialize(el);
    if (s.html.length > MAX_HTML) {
      // moc velký kus – po jednotlivých textech
      seen.add(el);
      for (const list of s.texts) for (const t of list) addText(t);
      return;
    }
    addUnit({ node: el, html: s.html, els: s.els, texts: s.texts });
  }

  function collect(root) {
    if (root.nodeType === 3) {
      if (root.parentElement && !skipped(root.parentElement) && !inUnit(root)) addText(root);
      return;
    }
    if (root.nodeType !== 1 || skipped(root)) return;
    if (inUnit(root)) {
      // přidané do už přeloženého celku (web dopsal text) – po jednotlivých textech
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let t;
      while ((t = w.nextNode())) if (!skipped(t.parentElement)) addText(t);
      return;
    }
    const stack = [root];
    while (stack.length) {
      const el = stack.pop();
      if (seen.has(el) || no(el)) continue;
      if (inlineOnly(el)) {
        addElement(el);
        continue;
      }
      // smíšený prvek: bloky dovnitř, volné texty zvlášť
      const kids = Array.from(el.childNodes);
      for (let i = kids.length - 1; i >= 0; i--) {
        const c = kids[i];
        if (c.nodeType === 3) addText(c);
        else if (c.nodeType === 1) stack.push(c);
      }
    }
  }

  function inUnit(n) {
    for (let e = n.parentElement; e && e !== document.body; e = e.parentElement) if (seen.has(e)) return true;
    return false;
  }

  /** Nejdřív to, co je na obrazovce, pak pod ní, nakonec nad ní a skryté. */
  function order() {
    const h = innerHeight;
    const dist = new Map();
    for (const u of queue) {
      const e = u.node.nodeType === 1 ? u.node : u.node.parentElement;
      let d = 1e9;
      if (e) {
        const r = e.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) d = 5e8;
        else if (r.bottom < 0) d = 1e5 - r.bottom;
        else if (r.top > h) d = r.top;
        else d = 0;
      }
      dist.set(u, d);
    }
    queue.sort((a, b) => dist.get(a) - dist.get(b));
  }

  function next() {
    if (busy || stopped || !queue.length) return;
    const units = [];
    const htmls = [];
    let chars = 0;
    while (queue.length && units.length < 30 && chars < 3000) {
      const u = queue.shift();
      if (!u.node.isConnected) continue;
      units.push(u);
      htmls.push(u.html.replace(/­/g, ""));
      chars += u.html.length;
    }
    if (!units.length) return;
    busy = true;
    const id = seq++;
    pending.set(id, units);
    PX.trBatch(window.__pxK, id, JSON.stringify(htmls));
  }

  function setText(n, value) {
    if (n.nodeValue === value) return;
    orig.push([n, n.nodeValue]);
    n.nodeValue = value;
  }

  /** Přeložený text do původního uzlu – mezery na začátku a konci zůstanou původní. */
  function put(n, tr) {
    const ws = /^(\s*)[\s\S]*?(\s*)$/.exec(n.nodeValue);
    setText(n, ws[1] + tr.trim() + ws[2]);
  }

  function applyUnit(u, out) {
    const tpl = document.createElement("template");
    if (!u.els) {
      tpl.innerHTML = out;
      put(u.node, tpl.content.textContent);
      return;
    }
    tpl.innerHTML = `<div data-p="0">${out}</div>`;
    for (const t of tpl.content.querySelectorAll("[data-p]")) {
      const k = +t.getAttribute("data-p");
      const src = u.texts[k];
      if (!src || !src.length) continue;
      const got = [];
      for (const c of t.childNodes) if (c.nodeType === 3 && c.nodeValue.trim()) got.push(c.nodeValue);
      if (got.length === src.length) {
        src.forEach((n, i) => { if (n.isConnected) put(n, got[i]); });
      } else {
        // jiný počet kousků – celý text prvku do prvního uzlu, ostatní prázdné
        const all = got.join(" ").replace(/\s+/g, " ");
        src.forEach((n, i) => {
          if (!n.isConnected) return;
          if (i === 0) put(n, all);
          else setText(n, "");
        });
      }
    }
  }

  window.__pxTr = {
    apply(id, out) {
      const units = pending.get(id);
      pending.delete(id);
      busy = false;
      if (units && !stopped) {
        units.forEach((u, i) => {
          if (out[i] == null || !u.node.isConnected) return;
          try {
            applyUnit(u, out[i]);
          } catch (e) {
            // jeden celek se nepovedl – ostatní dál
          }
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
      for (let i = orig.length - 1; i >= 0; i--) {
        const [n, v] = orig[i];
        if (n.isConnected) n.nodeValue = v;
      }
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
