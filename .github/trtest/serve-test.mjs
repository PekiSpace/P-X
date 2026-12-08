// Test v Chromiu: skrytá stránka překladače (assets/translator) + translate.js na ukázkové stránce
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
const root = process.cwd();
const srv = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split("?")[0]);
  let f = null;
  if (u.startsWith("/assets/")) f = path.join(root, "app/src/main", u);
  else if (u.startsWith("/models/")) f = path.join(root, "tmpmodels", u.slice(8));
  else if (u === "/page.html") { res.writeHead(200, { "content-type": "text/html" }); return res.end(
    `<html lang="en"><body><h1>Good morning</h1><p>The weather is nice today and I am going for a <a href="#" id="lnk">walk</a> with my <b>old dog</b>.</p><div>Loose text in a mixed container<p>And a paragraph with <code>code()</code> inside.</p></div><code>do not translate</code><div id="later"></div></body></html>`); }
  if (!f || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": f.endsWith(".js") ? "text/javascript" : f.endsWith(".html") ? "text/html" : "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
}).listen(8080);
const browser = await chromium.launch();
const tr = await browser.newPage();
tr.on("console", m => console.log("[překladač]", m.text()));
await tr.addInitScript(() => { window.PXT = { done(id, j) { window.__res = [id, j]; }, error(id, m) { window.__err = [id, m]; }, ready() { window.__ready = 1; } }; });
await tr.goto("http://localhost:8080/assets/translator/index.html");
await tr.waitForFunction(() => window.__ready || window.__err, null, { timeout: 60000 });
console.log("ready", await tr.evaluate(() => [window.__ready, window.__err]));
const page = await browser.newPage();
await page.addInitScript(() => { window.PX = { trBatch(id, j) { (window.__batches = window.__batches || []).push([id, j]); } }; });
await page.goto("http://localhost:8080/page.html");
await page.evaluate(fs.readFileSync("app/src/main/assets/translate.js", "utf8"));
async function pump() {
  for (let k = 0; k < 10; k++) {
    const b = await page.evaluate(() => (window.__batches || []).splice(0));
    if (!b.length) { await page.waitForTimeout(300); continue; }
    for (const [id, j] of b) {
      console.log("dávka", id, j);
      const t0 = Date.now();
      await tr.evaluate(([i, d]) => { window.__res = null; PXT_translate(i, ["en-cs"], JSON.parse(d)); }, [id, j]);
      await tr.waitForFunction(() => window.__res || window.__err, null, { timeout: 120000 });
      const [rid, out] = await tr.evaluate(() => window.__res || window.__err);
      console.log("výsledek", rid, out, (Date.now() - t0) + " ms");
      await page.evaluate(([i, o]) => window.__pxTr.apply(i, JSON.parse(o)), [id, out]);
    }
  }
}
await pump();
console.log("stránka:", await page.evaluate(() => document.body.innerText));
await page.evaluate(() => { document.getElementById("later").innerHTML = "<p>New posts are loading below.</p>"; });
await page.waitForTimeout(500);
await pump();
console.log("po doplnění:", await page.evaluate(() => document.body.innerText));
await page.evaluate(() => window.__pxTr.restore());
console.log("odkaz:", await page.evaluate(() => document.getElementById("lnk").outerHTML));
console.log("původní:", await page.evaluate(() => document.body.innerText));
await browser.close();
srv.close();
