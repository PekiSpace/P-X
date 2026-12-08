// P-X: hostitel překladače ve skryté stránce aplikace (https://appassets.androidplatform.net – soubory jen z APK
// a ze složky modelů v telefonu, nic z internetu). Samotný překladač – Bergamot od Mozilly (WebAssembly) –
// běží ve workeru, aby nebrzdil aplikaci. Aplikace volá PXT_translate(), výsledky vrací přes PXT.done / PXT.error.
"use strict";

let worker = null;
let booting = null;
const calls = new Map();
let seq = 1;
let loadedKey = null;
let chain = Promise.resolve();

function call(msg, transfer) {
  return new Promise((resolve, reject) => {
    const cid = seq++;
    calls.set(cid, { resolve, reject });
    msg.cid = cid;
    worker.postMessage(msg, transfer || []);
  });
}

async function get(url, type) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + " → " + r.status);
  return type === "text" ? r.text() : r.arrayBuffer();
}

function boot() {
  if (booting) return booting;
  booting = (async () => {
    const [glue, code, wasm] = await Promise.all([
      get("bergamot-translator.js", "text"),
      get("worker.js", "text"),
      get("bergamot-translator.wasm"),
    ]);
    // worker z jednoho kusu (lepidlo Mozilly + náš kód) – nic si pak nestahuje sám
    worker = new Worker(URL.createObjectURL(new Blob([glue, "\n", code], { type: "text/javascript" })));
    worker.onmessage = e => {
      const m = e.data;
      const c = calls.get(m.cid);
      if (!c) return;
      calls.delete(m.cid);
      if (m.error) c.reject(new Error(m.error));
      else c.resolve(m.result);
    };
    worker.onerror = e => {
      for (const c of calls.values()) c.reject(new Error("překladač spadl: " + (e.message || "?")));
      calls.clear();
      worker = null;
      booting = null;
      loadedKey = null;
    };
    await call({ type: "init", wasm }, [wasm]);
  })();
  booting.catch(() => { booting = null; });
  return booting;
}

/** Modely pro dvojice jazyků, např. ["de-en", "en-cs"] (přes angličtinu). */
async function useModels(dirs) {
  const key = dirs.join(",");
  if (loadedKey === key) return;
  const pairs = [];
  const transfer = [];
  for (const dir of dirs) {
    const files = JSON.parse(await get(`/models/${dir}/files.json`, "text"));
    const bufs = {};
    for (const type of Object.keys(files)) {
      bufs[type] = await get(`/models/${dir}/${type}`);
      transfer.push(bufs[type]);
    }
    const [from, to] = dir.split("-");
    pairs.push({ from, to, files, bufs });
  }
  loadedKey = null;
  await call({ type: "models", pairs }, transfer);
  loadedKey = key;
}

// eslint-disable-next-line no-unused-vars
function PXT_translate(id, dirs, texts) {
  chain = chain.then(async () => {
    try {
      await boot();
      await useModels(dirs);
      const out = await call({ type: "tr", texts });
      PXT.done(id, JSON.stringify(out));
    } catch (e) {
      PXT.error(id, String((e && e.message) || e));
    }
  });
}

boot().then(() => PXT.ready(), e => PXT.error(0, String((e && e.message) || e)));
