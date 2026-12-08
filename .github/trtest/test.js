// Test: Bergamot (WASM od Mozilly) + modely z Remote Settings – en→cs a de→en→cs (pivot)
const fs = require("fs");
eval(fs.readFileSync(__dirname + "/bergamot-translator.js", "utf8") + "\nglobalThis.loadBergamot = loadBergamot;");
const ALIGN = { model: 256, lex: 64, vocab: 64, srcvocab: 64, trgvocab: 64 };
function cfg(o) { const ind = "            "; let r = "\n"; for (const [k, v] of Object.entries(o)) r += `${ind}${k}: ${v}\n`; return r + ind; }
function makeModel(b, dir, from, to) {
  const files = JSON.parse(fs.readFileSync(`${dir}/${from}${to}/files.json`));
  const mem = {};
  for (const [type, name] of Object.entries(files)) {
    const buf = fs.readFileSync(`${dir}/${from}${to}/${type}`);
    const m = new b.AlignedMemory(buf.byteLength, ALIGN[type]);
    m.getByteArrayView().set(new Uint8Array(buf));
    mem[type] = m;
  }
  const vl = new b.AlignedMemoryList();
  if (mem.vocab) vl.push_back(mem.vocab); else { vl.push_back(mem.srcvocab); vl.push_back(mem.trgvocab); }
  const config = cfg({ "beam-size": "1", normalize: "1.0", "word-penalty": "0", "max-length-break": "128", "mini-batch-words": "1024",
    workspace: "128", "max-length-factor": "2.0", "skip-cost": "true", "cpu-threads": "0", quiet: "true", "quiet-translation": "true",
    "gemm-precision": files.model.endsWith("intgemm8.bin") ? "int8shiftAll" : "int8shiftAlphaAll", alignment: "soft" });
  return new b.TranslationModel(from, to, config, mem.model, mem.lex ?? null, vl, null);
}
(async () => {
  const wasm = fs.readFileSync(process.argv[2]);
  const t0 = Date.now();
  const b = await new Promise((res, rej) => {
    const m = loadBergamot({ INITIAL_MEMORY: 41943040, print: console.log, onAbort() { rej(new Error("abort")); },
      onRuntimeInitialized: async () => { await Promise.resolve(); res(m); }, wasmBinary: wasm });
  });
  console.log("init ms", Date.now() - t0);
  const svc = new b.BlockingService({ cacheSize: 0 });
  const encs = makeModel(b, process.argv[3], "en", "cs");
  const deen = makeModel(b, process.argv[3], "de", "en");
  function tr(models, text, html) {
    const msgs = new b.VectorString(), opts = new b.VectorResponseOptions();
    msgs.push_back(text); opts.push_back({ qualityScores: false, alignment: true, html: !!html });
    const t = Date.now();
    const r = models.length === 1 ? svc.translate(models[0], msgs, opts) : svc.translateViaPivoting(models[0], models[1], msgs, opts);
    const out = r.get(0).getTranslatedText();
    console.log(`[${Date.now() - t} ms] ${text}\n  → ${out}`);
    return out;
  }
  tr([encs], "Hello world. The weather is nice today and I am going for a walk with my dog.");
  tr([encs], "<p>This is <b>bold</b> and <a href='#'>a link</a>.</p>", true);
  tr([deen, encs], "Guten Morgen! Ich habe heute keine Zeit, aber morgen komme ich gerne vorbei.");
})().catch(e => { console.error(e); process.exit(1); });
