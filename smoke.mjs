// Verify whole-borough selection loads via massing without crashing.
import puppeteer from "puppeteer";
const URL = "http://127.0.0.1:8092";
const b = await puppeteer.launch({ headless: "new", args: ["--no-sandbox","--enable-unsafe-swiftshader","--use-gl=angle","--use-angle=swiftshader","--ignore-gpu-blocklist","--max-old-space-size=2048"] });
const p = await b.newPage();
await p.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
p.on("pageerror", (e) => console.log("PAGEERR:", e.message));
p.on("console", (m) => { const t = m.text(); if (/error|crash|out of memory|\[perf\]/i.test(t)) console.log("CONSOLE:", t); });
await p.goto(URL, { waitUntil: "networkidle2", timeout: 60000 });
await new Promise((r) => setTimeout(r, 4000));
const click = async (txt) => { const h = await p.evaluateHandle((t) => [...document.querySelectorAll("button")].find((e) => e.textContent.trim().toLowerCase() === t.toLowerCase() || e.textContent.trim().toLowerCase().includes(t.toLowerCase())), txt); const el = h.asElement(); if (!el) throw new Error("no btn " + txt); await el.click(); };

const target = process.argv[2] || "Manhattan";
console.log("selecting borough:", target);
await click(target);
// wait for boundary to load + Generate enabled
await new Promise((r) => setTimeout(r, 2500));
const t0 = Date.now();
await click("Generate 3D model");
let ok = false, err = null;
for (let i = 0; i < 120; i++) {
  ok = await p.evaluate(() => [...document.querySelectorAll("button")].some((e) => e.textContent.includes("Approve")));
  err = await p.evaluate(() => { const el=[...document.querySelectorAll("div")].find(d=>/too many to build|Synthesis failed|having a problem/i.test(d.textContent||"")); return el? el.textContent.slice(0,120):null; });
  if (ok || err) break;
  await new Promise((r) => setTimeout(r, 1000));
}
console.log("reached review:", ok, "| elapsed", ((Date.now()-t0)/1000).toFixed(1)+"s");
if (err) console.log("ERROR shown:", err);
if (ok) {
  const stats = await p.evaluate(() => { const m=document.body.innerText.match(/([\d,]+)\s*\n?\s*Buildings/i); return document.body.innerText.replace(/\s+/g," ").slice(0,400); });
  console.log("review text:", stats);
  const cb = await p.$eval("canvas", (c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
  await p.screenshot({ path: "borough.png", clip: cb });
  console.log("saved borough.png");
}
await b.close();
