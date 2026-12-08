// P-X: překladač ve workeru – Bergamot (Marian) od Mozilly, stejný jako ve Firefoxu.
// Nastavení modelu převzaté z Firefoxu (toolkit/components/translations/content/translations-engine.worker.js, MPL 2.0).
/* global loadBergamot */
"use strict";

const ALIGN = { model: 256, lex: 64, vocab: 64, srcvocab: 64, trgvocab: 64 };
let B = null;
let svc = null;
let models = [];

function config(o) {
  const ind = "            ";
  let r = "\n";
  for (const [k, v] of Object.entries(o)) r += `${ind}${k}: ${v}\n`;
  return r + ind;
}

function makeModel(p) {
  const mem = {};
  for (const [type, buf] of Object.entries(p.bufs)) {
    if (!ALIGN[type]) continue;
    const m = new B.AlignedMemory(buf.byteLength, ALIGN[type]);
    m.getByteArrayView().set(new Uint8Array(buf));
    mem[type] = m;
  }
  const vocabs = new B.AlignedMemoryList();
  if (mem.vocab) vocabs.push_back(mem.vocab);
  else if (mem.srcvocab && mem.trgvocab) {
    vocabs.push_back(mem.srcvocab);
    vocabs.push_back(mem.trgvocab);
  } else throw new Error("model bez slovníku");
  const cfg = config({
    "beam-size": "1",
    normalize: "1.0",
    "word-penalty": "0",
    "max-length-break": "128",
    "mini-batch-words": "1024",
    workspace: "128",
    "max-length-factor": "2.0",
    "skip-cost": "true",
    "cpu-threads": "0",
    quiet: "true",
    "quiet-translation": "true",
    "gemm-precision": String(p.files.model || "").endsWith("intgemm8.bin") ? "int8shiftAll" : "int8shiftAlphaAll",
    alignment: "soft",
  });
  return new B.TranslationModel(p.from, p.to, cfg, mem.model, mem.lex || null, vocabs, null);
}

function init(wasm) {
  return new Promise((resolve, reject) => {
    const mod = loadBergamot({
      INITIAL_MEMORY: 41943040,
      print() {},
      printErr() {},
      onAbort() {
        reject(new Error("WebAssembly překladače nejde spustit"));
      },
      onRuntimeInitialized: async () => {
        await Promise.resolve();
        resolve(mod);
      },
      wasmBinary: wasm,
    });
  });
}

function translate(texts) {
  if (!models.length) throw new Error("nejsou načtené modely");
  const msgs = new B.VectorString();
  const opts = new B.VectorResponseOptions();
  let res = null;
  try {
    for (const t of texts) {
      msgs.push_back(t);
      opts.push_back({ qualityScores: false, alignment: false, html: false });
    }
    res = models.length === 1
      ? svc.translate(models[0], msgs, opts)
      : svc.translateViaPivoting(models[0], models[1], msgs, opts);
    const out = [];
    for (let i = 0; i < res.size(); i++) out.push(res.get(i).getTranslatedText());
    return out;
  } finally {
    msgs.delete();
    opts.delete();
    if (res && res.delete) res.delete();
  }
}

onmessage = async e => {
  const m = e.data;
  try {
    let result = null;
    if (m.type === "init") {
      B = await init(m.wasm);
      svc = new B.BlockingService({ cacheSize: 0 });
    } else if (m.type === "models") {
      for (const x of models) {
        try {
          x.delete();
        } catch (ignored) {
          // už uvolněný
        }
      }
      models = [];
      models = m.pairs.map(makeModel);
    } else if (m.type === "tr") {
      result = translate(m.texts);
    }
    postMessage({ cid: m.cid, result });
  } catch (err) {
    postMessage({ cid: m.cid, error: String((err && err.message) || err) });
  }
};
