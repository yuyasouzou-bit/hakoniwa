import http from "node:http"; import fs from "node:fs";
import { webkit, check, sleep, summary } from "./lib.mjs";
const root = { "/app/": "/tmp/obs/app/", "/plugin/": "/home/claude/hakoniwa/", "/": "/tmp/e2e/web/" };
const srv = http.createServer((q, a) => { const u = q.url === "/" ? "/index.html" : q.url.split("?")[0]; for (const k in root) if (u.startsWith(k)) { try { const d = fs.readFileSync(root[k] + u.slice(k.length)); a.writeHead(200, { "content-type": u.endsWith("css") ? "text/css" : u.endsWith("js") ? "text/javascript" : "text/html" }); return a.end(d); } catch { break; } } a.writeHead(404); a.end(); }).listen(8123);
const br = await webkit.launch(); const ctx = await br.newContext({ viewport: { width: 820, height: 1100 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
const page = await ctx.newPage(); await page.goto("http://127.0.0.1:8123/"); await page.waitForFunction(() => window.ready, null, { timeout: 15000 }); await sleep(300);
const tap = async (x, y) => { await page.touchscreen.tap(x, y); await sleep(100); };
const st = () => page.evaluate(() => ({ sel: !!view.sel, editing: view.editing, scale: view.scale, items: view.store.entry(view.store.notebook.pages[view.cur].id).data.items, ts: view.textSel, active: document.activeElement.className, html: view.selEl()?.innerHTML }));
const txt = async () => (await st()).items.map((i) => i.runs.map((r) => r.text).join(""));
const box = (i = 0) => page.evaluate((i) => { const r = document.querySelectorAll(".hk-box")[i].getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, i);
console.log(await page.evaluate(() => navigator.userAgent));
await tap(200, 200); let s = await st(); check("[WebKit] 1回のタップで入力欄にカーソルが入る", s.editing && s.active.includes("hk-box"), s);
await page.keyboard.type("hello"); await page.keyboard.press("Enter"); await sleep(50); await page.keyboard.type("two"); await page.keyboard.press("Enter"); await page.keyboard.press("Enter"); await page.keyboard.type("four"); await sleep(60);
check("[WebKit] 改行と空行", (await txt())[0] === "hello\ntwo\n\nfour", await st());
check("[WebKit] 高さが4行ぶん", Math.abs((await box()).h / s.scale - 84) < 1, (await box()).h / s.scale);
for (let i = 0; i < 6; i++) await page.keyboard.press("Backspace"); await sleep(60); check("[WebKit] 改行をまたいで消す", (await txt())[0] === "hello\ntwo", await st());
await page.keyboard.press("Enter"); await sleep(40); let c = await page.evaluate(() => { const v = view; const e = v.selEl().getBoundingClientRect(); return [e.height / v.scale, v.textSel]; }); check("[WebKit] 最後の空行も見える", Math.abs(c[0] - 63) < 1, c);
await page.keyboard.press("Backspace"); await sleep(40);
// 選択して色
for (let i = 0; i < 2; i++) await page.keyboard.press("Shift+ArrowLeft"); await sleep(60);
await page.tap('[aria-label="文字の色"]'); await sleep(60); await page.tap('.hk-swatch[data-color="#DE3B3B"]'); await sleep(100); s = await st();
check("[WebKit] 選んだ文字だけ色が変わる", JSON.stringify(s.items[0].runs) === JSON.stringify([{ text: "hello\nt" }, { text: "wo", color: "#DE3B3B" }]), s.items[0].runs);
check("[WebKit] ボタンを押しても入力欄から外れない", s.editing && s.active.includes("hk-box") && (await page.evaluate(() => getSelection().toString())) === "wo", s);
await page.keyboard.press("ArrowRight"); await sleep(40); await page.tap('[aria-label="文字の色"]'); await sleep(60); await page.tap('.hk-swatch[data-color="#2F73DA"]'); await sleep(60); await page.keyboard.type("BLUE"); await sleep(60); s = await st();
check("[WebKit] 色を選んでから打つ", JSON.stringify(s.items[0].runs.at(-1)) === JSON.stringify({ text: "BLUE", color: "#2F73DA" }), [s.items[0].runs, s.html]);
await page.tap('[aria-label="太字"]'); await page.keyboard.type("b"); await page.keyboard.press("Enter"); await page.keyboard.type("c"); await sleep(60); s = await st(); check("[WebKit] 太字と改行後の書式", s.items[0].runs.at(-1).bold && s.items[0].runs.at(-1).text === "b\nc", s.items[0].runs);
// 大きさ混在でも行の高さは同じ
const h0 = (await box()).h; await page.keyboard.press("Shift+ArrowLeft"); await sleep(40); for (let i = 0; i < 4; i++) await page.tap('[aria-label="文字の大きさを大きく"]'); await sleep(80); s = await st();
check("[WebKit] 一部だけ大きくしても、行の高さが変わらない", s.items[0].runs.some((r) => r.size === 18) && Math.abs((await box()).h - h0) < 0.6, [h0, (await box()).h, s.items[0].runs]);
// 全部消して打ち直す
await page.keyboard.press("Backspace"); await page.keyboard.type("k"); await sleep(50); check("[WebKit] 消した後も書式が続く", (await st()).items[0].runs.at(-1).text === "b\nk", (await st()).items[0].runs); await page.evaluate(() => { const e = view.selEl(); getSelection().selectAllChildren(e); }); await sleep(60); await page.keyboard.press("Backspace"); await sleep(40); await page.keyboard.type("again"); await sleep(60); check("[WebKit] 全部消してから打ち直す", (await txt())[0] === "again", await st());
// 拡大してカーソル位置
await tap(500, 900); check("[WebKit] 外のタップで未選択", !(await st()).sel);
await tap(200, 500); for (let i = 0; i < 12; i++) await page.keyboard.type("The quick brown fox jumps. "); await tap(600, 1000);
await page.evaluate(() => { view.zoomBy(2.2, { x: 200, y: 450 }); }); await sleep(100);
let b = await box(1); const [cpos, at] = await page.evaluate(() => { const e = document.querySelectorAll(".hk-box")[1]; const t = e.querySelector(".hk-run").firstChild; const r = document.createRange(); for (let i = 60; i < 300; i++) { r.setStart(t, i); r.setEnd(t, i + 1); const q = r.getBoundingClientRect(); if (q.left > 300 && q.right < 600 && q.top > 300 && q.bottom < 900 && t.data[i] !== " ") return [[q.left + 1, q.top + q.height / 2], i]; } });
await tap(...cpos); await tap(...cpos); s = await st(); check("[WebKit] 拡大中も、押した文字の所にカーソル", s.editing && s.ts.start === at, [s.ts, at]);
const cr = await page.evaluate(() => { const r = getSelection().getRangeAt(0).getClientRects()[0]; return r && [r.left, r.top, r.height]; }); check("[WebKit] カーソルの表示位置が合う", cr && Math.abs(cr[0] - cpos[0] + 1) < 3, [cr, cpos]);
await page.screenshot({ path: "/tmp/e2e/w1.png" });
// キーボードが出た（画面が縮んだ）
await page.keyboard.press("End"); await page.evaluate(() => { document.getElementById("leaf").style.bottom = "420px"; }); await sleep(300);
const vis = await page.evaluate(() => { const r = getSelection().getRangeAt(0).getClientRects()[0] ?? view.selEl().getBoundingClientRect(); const v = view.viewport.getBoundingClientRect(); return [r.top >= v.top - 1, r.bottom <= v.bottom + 1, r.top, r.bottom, v.top, v.bottom, view.editing]; });
check("[WebKit] キーボードが出ても、カーソルが隠れない", vis[0] && vis[1] && vis[6], vis);
check("[WebKit] エラーなし", (await page.evaluate(() => errs)).length === 0, await page.evaluate(() => errs));
await br.close(); srv.close(); process.exit(summary() ? 1 : 0);
