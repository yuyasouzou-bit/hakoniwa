import fs from "node:fs";
import { connect, Touch, check, sleep, summary } from "./lib.mjs";
const { b, page, cdp, errors } = await connect(); const T = new Touch(cdp);
const st = () => page.evaluate(() => { const v = app.workspace.activeLeaf.view; const s = v.store; const pg = s.notebook.pages; return { pages: pg.map((p) => ({ ...p })), cur: v.cur, mode: v.mode, scale: v.scale, sx: v.sx, sy: v.sy, vw: v.vw, vh: v.vh, sel: v.sel, editing: v.editing, b: v.bounds(), items: Object.fromEntries(pg.map((p) => [p.id, s.entry(p.id)?.data?.items ?? null])), state: s.state, lay: v.lay, dom: v.pages.size, undo: s.undoStack.length }; });
const rect = (sel) => page.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, sel);
const pageR = async (i) => { const s = await st(); return rect(`.hk-page[data-page="${s.pages[i ?? s.cur].id}"]`); };
const items = async (i) => { const s = await st(); return s.items[s.pages[i ?? s.cur].id]; };
await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
const vp = await rect(".hk-viewport"); const cx = vp.x + vp.w / 2, cy = vp.y + vp.h / 2, by = vp.y + vp.h - 120;
let s = await st(); const n0 = s.pages.length;

// 引っぱって追加
await T.drag(cx + 150, by, cx + 110, by); check("少し引っぱっただけでは増えない", (await st()).pages.length === n0);
await T.drag(cx + 200, by, cx - 80, by, { hold: 120 }); await sleep(300); s = await st();
check("最後のページでさらにめくると新しいページ", s.pages.length === n0 + 1 && s.cur === n0, [s.pages.length, s.cur]);
await page.click('[aria-label="次にページを追加"]'); await sleep(400); s = await st();
check("ボタンでページ追加", s.pages.length === n0 + 2 && s.cur === n0 + 1);
// めくる
await T.drag(cx - 150, by, cx + 60, by); s = await st(); check("右へスワイプで前のページ", s.cur === n0 && s.sx === s.b.x0, [s.cur, s.sx, s.b]);
await T.drag(cx + 100, by, cx + 40, by, { steps: 4, ms: 8 }); s = await st(); check("短く速いスワイプでもめくれる", s.cur === n0 + 1);
await T.drag(cx, by, cx + 60, by, { steps: 6, hold: 200 }); s = await st(); check("少しだけ動かして止めると、元に戻る", s.cur === n0 + 1 && s.sx === s.b.x0);
await page.keyboard.press("PageUp"); await sleep(400); check("PageUpで前へ", (await st()).cur === n0);
await page.keyboard.press("PageDown"); await sleep(400);
// 入力中はめくらない
let p = await pageR(); await T.tap(p.x + 80, p.y + 80); await page.keyboard.type("swipe test"); 
await T.drag(cx + 200, by, cx - 200, by); s = await st(); check("入力中はスワイプしてもページが変わらず、増えない", s.cur === n0 + 1 && s.editing && s.pages.length === n0 + 2, [s.cur, s.editing]);
await page.keyboard.press("PageUp"); await sleep(200); check("入力中はPageUpでも変わらない", (await st()).cur === n0 + 1);
await page.keyboard.press("Escape"); await page.keyboard.press("Escape");

// 拡大
p = await pageR(); const s0 = (await st()).scale; const wrap0 = await page.evaluate(() => [...document.querySelectorAll(".hk-box")].map((e) => [e.offsetWidth, e.offsetHeight]));
await T.two([cx - 60, cy], [cx + 60, cy], [cx - 180, cy], [cx + 180, cy]); s = await st();
check("2本指を広げて3倍に拡大", Math.abs(s.scale / s0 - 3) < 0.15, s.scale / s0);
check("拡大しても折り返しと行の高さが同じ", JSON.stringify(wrap0) === JSON.stringify(await page.evaluate(() => [...document.querySelectorAll(".hk-box")].map((e) => [e.offsetWidth, e.offsetHeight]))));
check("真ん中を中心に拡大される", Math.abs(s.sx + s.vw / 2 - (s.lay.pages[s.cur].x + s.lay.pages[s.cur].w / 2)) < 12, [s.sx]);
const c1 = s.cur;
await T.drag(cx, cy, cx + 150, cy + 40, { hold: 100 }); s = await st(); check("拡大中のスワイプは紙の中を動くだけ", s.cur === c1 && s.sx > s.b.x0);
await T.drag(cx - 100, cy, cx + 300, cy, { hold: 100 }); await T.drag(cx - 100, cy, cx + 300, cy, { hold: 100 }); s = await st();
const edge = s.cur === c1 && s.sx === s.b.x0; await T.drag(cx - 100, cy, cx + 250, cy); s = await st();
check("端まで動かし、もう一度スワイプするとめくれる", edge && s.cur === c1 - 1, [edge, s.cur]);
await T.two([cx - 200, cy], [cx + 200, cy], [cx - 30, cy], [cx + 30, cy]); await sleep(300); s = await st(); check("縮めると画面ぴったりに戻る", Math.abs(s.scale - s0) < 0.01, s.scale);

// 表示の切り替え
await page.keyboard.press("PageDown"); await sleep(400);
const c2 = (await st()).cur; await page.click('.hk-pages [aria-label^="今は"]'); await sleep(200); s = await st();
check("縦スクロールに切り替えても同じページと拡大率", s.mode === "scroll" && s.cur === c2 && Math.abs(s.scale - s0) < 0.01, [s.cur, c2, s.scale, s0]);
await T.drag(cx, cy - 200, cx, cy + 300, { steps: 6, ms: 8 }); await sleep(900); s = await st(); check("縦にスクロールする", s.cur < c2, s.cur);
// ページをまたいで箱を移す
await page.evaluate(() => { const v = app.workspace.activeLeaf.view; v.sy = v.lay.pages[1].y - v.vh / 2; v.clampScroll(); v.paint(); }); await sleep(300);
p = await pageR(0); await T.tap(p.x + 200, p.y + p.h - 60); await page.keyboard.type("move me"); await page.keyboard.press("Escape"); await sleep(50);
const a0 = (await items(0)).length, a1 = (await items(1)).length;
let r = await page.evaluate(() => { const r = app.workspace.activeLeaf.view.selEl().getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
await T.drag(r[0], r[1], r[0], r[1] + 200); check("箱を次のページへドラッグで移せる", (await items(0)).length === a0 - 1 && (await items(1)).length === a1 + 1, [a0, a1, (await items(0)).length, (await items(1)).length]);
await page.keyboard.press("Control+z"); await sleep(150); check("それも1回で元に戻る", (await items(0)).length === a0 && (await items(1)).length === a1);
await page.keyboard.press("Escape");

// 一番下まで打つ
await page.click('.hk-pages [aria-label^="今は"]'); await sleep(200);
await page.evaluate(() => app.workspace.activeLeaf.view.jumpTo(app.workspace.activeLeaf.view.boxes.length - 1)); await sleep(200);
p = await pageR(); await T.tap(p.x + 80, p.y + p.h - 100);
for (let i = 0; i < 20; i++) { await page.keyboard.type("line " + i); await page.keyboard.press("Enter"); }
await sleep(200); s = await st();
r = await page.evaluate(() => { const v = app.workspace.activeLeaf.view; const e = v.selEl().getBoundingClientRect(), vp = v.viewport.getBoundingClientRect(); return [e.bottom, vp.bottom, v.boxes[v.cur].extent, v.boxes[v.cur].h]; });
check("紙からはみ出しても打ち続けられ、カーソルが見える", r[0] <= r[1] && r[2] > r[3] + 200, r);
await page.screenshot({ path: "/tmp/e2e/s2.png" });
await page.keyboard.press("Escape"); await page.keyboard.press("Escape"); await sleep(900);

// 外からの変更（同期）
s = await st(); const id = s.pages[s.cur].id; const f = `/tmp/e2e/vault/Test/pages/${id}.json`;
let d = JSON.parse(fs.readFileSync(f, "utf8")); check("はみ出した文字も保存される", d.items.at(-1).runs[0].text.includes("line 19"));
d.items.push({ type: "text", id: "ext", x: 50, y: 50, width: 200, widthMode: "auto", font: "gothic", fontSize: 20, lineHeight: 30, color: "#B02222", runs: [{ text: "同期で来た文字" }] });
fs.writeFileSync(f, JSON.stringify(d)); await sleep(1200);
check("外からの変更がすぐ表示される", (await page.evaluate(() => document.querySelector(".hk-stage").textContent)).includes("同期で来た文字"));
await page.evaluate(() => { const v = app.workspace.activeLeaf.view; v.sy = 0; v.paint(); });
// 編集中に外から変わった
p = await pageR(); await T.tap(p.x + 300, p.y + 300); await page.keyboard.type("mine"); 
d.items.push({ ...d.items.at(-1), id: "ext2", y: 100, runs: [{ text: "相手の文字" }] }); fs.writeFileSync(f, JSON.stringify(d));
await sleep(1600); await page.keyboard.type("!"); await sleep(900); s = await st();
const other = s.pages[s.pages.findIndex((x) => x.id === id) + 1];
const mine = JSON.parse(fs.readFileSync(f, "utf8")); const theirs = other && JSON.parse(fs.readFileSync(`/tmp/e2e/vault/Test/pages/${other.id}.json`, "utf8"));
check("同時に変わったら、自分の内容も相手の内容も残る", JSON.stringify(mine).includes("mine") && JSON.stringify(theirs ?? "").includes("相手の文字"), [s.pages.length, other]);
check("入力は続いている", s.editing && (await items()).at(-1).runs[0].text === "mine!");
await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
// 一覧に外からページ追加
const nbf = "/tmp/e2e/vault/Test/Test.hakoniwa"; await sleep(800); let nb = JSON.parse(fs.readFileSync(nbf, "utf8"));
fs.writeFileSync("/tmp/e2e/vault/Test/pages/p-ext.json", JSON.stringify({ version: 1, id: "p-ext", size: { width: 595, height: 842 }, template: "blank", items: [] }));
nb.pages.push({ id: "p-ext", width: 595, height: 842 }); fs.writeFileSync(nbf, JSON.stringify(nb)); await sleep(1200);
check("別の端末で増えたページが一覧に出る", (await st()).pages.at(-1).id === "p-ext");
// 壊れたページ
fs.writeFileSync("/tmp/e2e/vault/Test/pages/p-ext.json", "{broken"); await sleep(600);
await page.evaluate(() => app.workspace.activeLeaf.view.jumpTo(99)); await sleep(500);
check("壊れたページは説明を出す", (await page.evaluate(() => document.querySelector(".hk-page-note")?.textContent ?? "")).includes("壊れて"));
await T.tap(cx, cy); await sleep(900); check("壊れたファイルを上書きしない", fs.readFileSync("/tmp/e2e/vault/Test/pages/p-ext.json", "utf8") === "{broken");
fs.unlinkSync("/tmp/e2e/vault/Test/pages/p-ext.json"); await page.evaluate(() => app.workspace.activeLeaf.view.jumpTo(0)); await sleep(300);

// 名前の変更と開き直し
const total = (await st()).pages.length; const texts = JSON.stringify(await items(0));
await page.evaluate(() => app.fileManager.renameFile(app.vault.getAbstractFileByPath("Test"), "数学")); await sleep(500);
p = await pageR(); await T.tap(p.x + 40, p.y + 40); await page.keyboard.type("after rename"); await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
await page.evaluate(() => app.workspace.activeLeaf.detach()); await sleep(900);
check("フォルダ名を変えた直後の入力も、閉じるときに保存", fs.readdirSync("/tmp/e2e/vault/数学/pages").some((x) => fs.readFileSync("/tmp/e2e/vault/数学/pages/" + x, "utf8").includes("after rename")) && !fs.existsSync("/tmp/e2e/vault/Test"));
await page.evaluate(() => app.workspace.getLeaf(true).openFile(app.vault.getAbstractFileByPath("数学/Test.hakoniwa"))); await sleep(900); s = await st();
check("開き直しても全部残っている", s.pages.length === total && JSON.stringify(s.items[s.pages[0].id]).includes(texts.slice(1, -1)), [total, s.pages.length]);
// 2画面
await page.evaluate(async () => { const l = app.workspace.getLeaf("split"); await l.openFile(app.vault.getAbstractFileByPath("数学/Test.hakoniwa")); }); await sleep(800);
const same = await page.evaluate(() => { const v = []; v.push(...app.workspace.getLeavesOfType("hakoniwa-view").map((l) => l.view)); const [a, b] = v; b.jumpTo(0); const it = a.store.entry(a.store.notebook.pages[0].id).data.items[0]; a.store.transact([a.store.notebook.pages[0].id], () => (it.runs = [{ text: "両方に出る" }])); return [v.length, a.store === b.store, [...document.querySelectorAll(".hk-stage")].map((e) => e.textContent.includes("両方に出る"))]; });
check("同じノートを2画面で開いても食い違わない", same[0] === 2 && same[1] && same[2].every(Boolean), same);
await page.evaluate(() => app.workspace.activeLeaf.detach()); await sleep(400);

// 長いノート
const t = await page.evaluate(async () => { const v = app.workspace.getLeavesOfType("hakoniwa-view")[0].view; app.workspace.setActiveLeaf(v.leaf, { focus: true }); const s = v.store; for (let i = 0; i < 150; i++) { const id = s.addPage(s.notebook.pages.length, { width: 595, height: 842 }); const d = s.entry(id).data; for (let k = 0; k < 12; k++) d.items.push({ type: "text", id: `t-${i}-${k}`, x: 40, y: 40 + k * 60, width: 500, widthMode: "auto", font: "gothic", fontSize: 14, lineHeight: 21, color: "#1A1A1A", runs: [{ text: "あいうえおかきくけこさしすせそ".repeat(6) }] }); } await s.flush(); const t0 = performance.now(); let k = 0; for (let i = 0; i < 160; i++) { v.jumpTo(i); k = Math.max(k, v.pages.size); await new Promise((r) => setTimeout(r, 12)); } return { ms: Math.round(performance.now() - t0), dom: k, mem: s.pages.size }; });
await sleep(500); check("150ページあっても、用意するのは前後だけ", t.dom <= 3 && t.mem <= 6, t);
// ページ削除
await page.evaluate(() => app.workspace.activeLeaf.view.jumpTo(5)); await sleep(200); const before = await st();
await page.click('[aria-label="ページのメニュー"]'); await sleep(200); await page.screenshot({ path: "/tmp/e2e/s3.png" });
await page.locator(".menu-item", { hasText: "このページを削除" }).click(); await sleep(200); await page.locator(".modal button", { hasText: "削除する" }).click(); await sleep(700); s = await st();
check("ページを削除", s.pages.length === before.pages.length - 1 && !s.pages.some((x) => x.id === before.pages[5].id) && !fs.existsSync(`/tmp/e2e/vault/数学/pages/${before.pages[5].id}.json`));
// 大きさ
await page.click('[aria-label="ページのメニュー"]'); await sleep(150); await page.locator(".menu-item", { hasText: "A4 横" }).click(); await sleep(300); s = await st(); p = await pageR();
check("ページをA4横に変える", s.pages[s.cur].width === 842 && p.w > p.h, s.pages[s.cur]);
// ノートごと削除
await page.evaluate(() => app.vault.delete(app.vault.getAbstractFileByPath("数学"), true)); await sleep(1500);
check("ノートを消した後に、ファイルが復活しない", !fs.existsSync("/tmp/e2e/vault/数学"));
check("エラーなし", errors.length === 0, errors);
process.exit(summary() ? 1 : 0);
