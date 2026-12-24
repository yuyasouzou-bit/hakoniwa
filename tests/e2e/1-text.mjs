import fs from "node:fs";
import { connect, Touch, check, sleep, summary } from "./lib.mjs";
const { b, page, cdp, errors } = await connect();
const T = new Touch(cdp);
await page.evaluate(async () => { await app.plugins.setEnable(true); if (!app.plugins.plugins.hakoniwa) await app.plugins.enablePluginAndSave("hakoniwa"); document.querySelectorAll(".modal-close-button").forEach((e) => e.click()); app.workspace.leftSplit.collapse(); app.workspace.rightSplit.collapse(); });
await sleep(1500); await page.evaluate(() => { [...document.querySelectorAll(".modal button")].find((b) => /Trust/.test(b.textContent))?.click(); }); await sleep(900); await page.keyboard.press("Escape"); await sleep(300);
check("プラグインが読み込まれる", await page.evaluate(() => !!app.plugins.plugins.hakoniwa?._loaded));

// ノート作成
await page.evaluate(() => app.commands.executeCommandById("hakoniwa:new-notebook"));
await sleep(300);
await page.keyboard.type("Test");
await page.keyboard.press("Enter");
await sleep(1200);
const V = `app.workspace.getActiveViewOfType(app.workspace.activeLeaf.view.constructor)`;
const st = () => page.evaluate(() => { const v = app.workspace.activeLeaf.view; const s = v.store; const pg = s.notebook.pages; return {
  type: v.getViewType(), pages: pg.map((p) => ({ ...p })), cur: v.cur, mode: v.mode, scale: v.scale, sx: v.sx, sy: v.sy, vw: v.vw, vh: v.vh, sel: v.sel, editing: v.editing, tool: v.tool,
  items: Object.fromEntries(pg.map((p) => [p.id, s.entry(p.id)?.data?.items ?? null])), undo: s.undoStack.length, state: s.state }; });
const rect = (sel) => page.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, sel);
let s = await st();
check("ノートが開き、横めくりで始まる", s.type === "hakoniwa-view" && s.mode === "flip" && s.pages.length === 1, s);
const files = () => page.evaluate(() => app.vault.getFiles().map((f) => f.path).sort());
console.log("   ", await files());
const cur = () => st().then((s) => s.items[s.pages[s.cur].id]);
const pageR = async () => { const s = await st(); return rect(`.hk-page[data-page="${s.pages[s.cur].id}"]`); };

let p = await pageR();
// 1回のタップで箱ができて打てる
await T.tap(p.x + 100, p.y + 120);
s = await st();
check("紙を1回タップで入力開始", s.editing && !!s.sel, s);
await page.keyboard.type("abc");
await cdp.send("Input.insertText", { text: "日本語" });
await page.keyboard.press("Enter");
await cdp.send("Input.insertText", { text: "二行目" });
await sleep(100);
let it = (await cur())[0];
check("文字と改行が入る", it.runs.map((r) => r.text).join("") === "abc日本語\n二行目", it);
// 外をタップ -> 新しい箱は作らず未選択
await T.tap(p.x + 300, p.y + 500);
s = await st();
check("箱の外のタップで未選択、箱は増えない", !s.editing && !s.sel && (await cur()).length === 1, s.sel);
// 選択→入力
let r = await rect(".hk-box");
await T.tap(r.x + r.w / 2, r.y + r.h / 2); s = await st();
check("未選択の箱は1回目で選択だけ", !!s.sel && !s.editing);
await sleep(700);
await T.tap(r.x + r.w / 2, r.y + r.h / 2); s = await st();
check("2回目（間が空いても）で入力", s.editing);
await T.tap(p.x + 300, p.y + 500);
// 小さい箱の当たり判定
await T.tap(p.x + 60, p.y + 400);
await page.keyboard.type("i");
await T.tap(p.x + 300, p.y + 600);
const small = await page.evaluate(() => { const e = [...document.querySelectorAll(".hk-box")].pop(); const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
await T.tap(small.x + small.w / 2 + 19, small.y + small.h / 2 + 19); s = await st();
check(`小さい箱（${small.w.toFixed()}×${small.h.toFixed()}px）を外側19pxずれて押しても選べる`, !!s.sel && !s.editing, s.sel);
// Deleteキー
await page.keyboard.press("Delete");
check("Deleteで箱を消す", (await cur()).length === 1);
await page.keyboard.press("Control+z"); await sleep(100);
check("元に戻す", (await cur()).length === 2);
await page.keyboard.press("Control+y"); await sleep(100);
check("やり直す", (await cur()).length === 1);

// 部分色
r = await rect(".hk-box");
await T.tap(r.x + 5, r.y + 5); await T.tap(r.x + 5, r.y + 5);
await page.keyboard.press("Control+Home");
await page.keyboard.press("Shift+ArrowRight"); await page.keyboard.press("Shift+ArrowRight");
await sleep(60);
await page.click('.hk-toolbar [aria-label="文字の色"]');
await page.click('.hk-palette [data-color="#DE3B3B"]');
await sleep(60);
it = (await cur())[0];
check("選んだ文字だけ赤くなる", JSON.stringify(it.runs[0]) === JSON.stringify({ text: "ab", color: "#DE3B3B" }) && it.runs[1].text.startsWith("c日") && !it.runs[1].color, it.runs);
s = await st();
check("色を変えた後も入力中のまま、選択も残る", s.editing && (await page.evaluate(() => getSelection().toString())) === "ab");
// カーソルだけで色を選んでから打つ
await page.keyboard.press("Control+End");
await page.click('.hk-toolbar [aria-label="文字の色"]');
await page.click('.hk-palette [data-color="#2F73DA"]');
await cdp.send("Input.insertText", { text: "青" }); await page.keyboard.type("B"); await sleep(60);
it = (await cur())[0];
check("色を選んでから打つと、続きがその色", JSON.stringify(it.runs.at(-1)) === JSON.stringify({ text: "青B", color: "#2F73DA" }), it.runs);
await page.keyboard.press("Control+b"); await page.keyboard.type("X"); await sleep(60);
it = (await cur())[0];
check("太字を選んで打つ", it.runs.at(-1).bold === true && it.runs.at(-1).text === "X", it.runs);
await page.keyboard.press("Enter"); await page.keyboard.type("Y"); await sleep(60);
it = (await cur())[0];
check("改行しても書式が続く", it.runs.at(-1).text === "X\nY" && it.runs.at(-1).bold, it.runs);
for (let i = 0; i < 3; i++) await page.keyboard.press("Backspace");
await sleep(60);

// 日本語変換
const before = (await cur())[0].runs.map((r) => r.text).join("");
await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
await cdp.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
await sleep(900); // 自動保存をまたぐ
await cdp.send("Input.imeSetComposition", { text: "日本", selectionStart: 2, selectionEnd: 2 });
await cdp.send("Input.insertText", { text: "日本" }); await sleep(100);
check("変換中に自動保存されても、文字が二重にならない", (await cur())[0].runs.map((r) => r.text).join("") === before + "日本", (await cur())[0].runs);
await cdp.send("Input.imeSetComposition", { text: "かく", selectionStart: 2, selectionEnd: 2 });
await page.click('.hk-toolbar [aria-label="文字の色"]'); await page.click('.hk-palette [data-color="#2F9E44"]'); await sleep(150);
let tx = (await cur())[0].runs.map((r) => r.text).join("");
check("変換中に色ボタンを押しても文字が壊れない", tx === before + "日本かく", tx);
await cdp.send("Input.insertText", { text: "緑" }); await sleep(80);
check("その後に打った文字は選んだ色", (await cur())[0].runs.at(-1).color === "#2F9E44", (await cur())[0].runs);

// 入力中に動かす
let i0 = (await cur())[0];
let g = await rect(".hk-handle-grip");
await T.drag(g.x + g.w / 2, g.y + g.h / 2, g.x + g.w / 2 + 80, g.y + g.h / 2 + 60);
s = await st(); it = (await cur())[0];
check("入力中につまみで動かせて、入力が続く", s.editing && Math.abs((it.x - i0.x) * s.scale - 80) < 1.5 && Math.abs((it.y - i0.y) * s.scale - 60) < 1.5 && (await page.evaluate(() => document.activeElement.classList.contains("hk-box"))), [i0.x, it.x, s.scale, s.editing]);
await page.keyboard.type("Z"); await sleep(50);
check("動かした後もそのまま打てる", (await cur())[0].runs.at(-1).text.endsWith("Z"));
await T.tap(p.x + 300, p.y + 600);

// 選択中の箱：1本指で移動、2本指でコピー
r = await rect(".hk-box"); const mid = [r.x + r.w / 2, r.y + r.h / 2];
i0 = (await cur())[0];
await T.drag(mid[0], mid[1], mid[0] + 60, mid[1]);
check("未選択の箱はドラッグしても動かない", (await cur())[0].x === i0.x);
await sleep(300); p = await pageR();
r = await rect(".hk-box"); mid[0] = r.x + r.w / 2; mid[1] = r.y + r.h / 2;
await T.tap(...mid);
await T.drag(mid[0], mid[1], mid[0] + 50, mid[1] + 70); s = await st(); it = (await cur())[0];
check("選択中の箱は1本指で動く", Math.abs((it.x - i0.x) * s.scale - 50) < 1.5 && !s.editing, [i0.x, it.x]);
r = await rect(".hk-box"); mid[0] = r.x + r.w / 2; mid[1] = r.y + r.h / 2;
await T.two(mid, [mid[0] + 150, mid[1] + 120], [mid[0] + 20, mid[1] + 200], [mid[0] + 170, mid[1] + 320]);
let items = await cur();
check("2本指で動かすとコピー。元の箱はそのまま", items.length === 2 && items[0].x === it.x && items[0].y === it.y && Math.abs((items[1].y - it.y) * s.scale - 200) < 4, items.map((i) => [i.x, i.y]));
s = await st(); check("コピーした方が選ばれている", s.sel?.item === items[1].id);

// 幅
await page.keyboard.press("Escape");
r = await rect(".hk-box"); await T.tap(r.x + 10, r.y + 10);
let h = await rect(".hk-handle-r");
const fs0 = await page.evaluate(() => getComputedStyle(document.querySelector(".hk-box")).fontSize);
await T.drag(h.x + 10, h.y + 22, h.x + 10 - r.w / 2, h.y + 22);
it = (await cur())[0]; const r2 = await rect(".hk-box");
check("幅を変えると固定になり、折り返して高さが増える", it.widthMode === "fixed" && Math.abs(r2.w - r.w / 2) < 3 && r2.h > r.h, [r, r2, it.width]);
check("幅を変えても文字の大きさは同じ", fs0 === (await page.evaluate(() => getComputedStyle(document.querySelector(".hk-box")).fontSize)));
h = await rect(".hk-handle-r"); await T.tap(h.x + 10, h.y + 22); await T.tap(h.x + 10, h.y + 22);
check("つまみをダブルタップで自動の幅", (await cur())[0].widthMode === "auto");

// 数字の指定
await page.fill('.hk-toolbar input[aria-label^="行間"]', "30"); await page.keyboard.press("Enter"); await sleep(80);
check("行間を数字で指定", (await cur())[0].lineHeight === 30);
await page.click('.hk-toolbar [aria-label="文字の大きさを大きく"]'); await sleep(50);
check("＋で文字サイズを変えても行間は同じ", (await cur())[0].fontSize === 15 && (await cur())[0].lineHeight === 30);
await page.keyboard.press("Escape");

// 何も打たない箱
p = await pageR(); const n = (await cur()).length;
await T.tap(p.x + 60, p.y + p.h - 60); await T.tap(p.x + 400, p.y + p.h - 160);
check("空の箱は自動で消える", (await cur()).length === n);
// 右端
await T.tap(p.x + p.w - 6, p.y + p.h - 200); await page.keyboard.type("right edge text"); await sleep(50);
it = (await cur()).at(-1);
check("右端でも1文字ずつ折り返さない", it.width >= 139 && it.x < 595 - 150, [it.x, it.width]);
await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
await sleep(900);
await page.screenshot({ path: "/tmp/e2e/s1.png" });

// 保存
s = await st(); const f = `/tmp/e2e/vault/Test/pages/${s.pages[0].id}.json`;
const disk = JSON.parse(fs.readFileSync(f, "utf8"));
check("ファイルに保存されている", JSON.stringify(disk.items) === JSON.stringify(await cur()) && s.state === "saved", s.state);
check("エラーなし", errors.length === 0, errors);
await b.close(); process.exit(summary() ? 1 : 0);
