import fs from "node:fs";
import { connect, Touch, check, sleep, summary } from "./lib.mjs";
let { b, page, cdp, errors } = await connect(); 
await page.evaluate(() => { app.emulateMobile(true); }); await sleep(5000);
({ b, page, cdp, errors } = await connect()); const T = new Touch(cdp);
console.log("   ", await page.evaluate(() => document.body.className));
await page.keyboard.press("Escape"); await sleep(300);
await page.evaluate(() => app.commands.executeCommandById("hakoniwa:new-notebook")); await sleep(500); await page.screenshot({ path: "/tmp/e2e/m0.png" });
await page.keyboard.type("Mobile"); await page.keyboard.press("Enter"); await sleep(1500);
const st = () => page.evaluate(() => { const v = app.workspace.getLeavesOfType("hakoniwa-view").at(-1).view; return { ed: v.editing, sel: !!v.sel, cur: v.cur, n: v.boxes.length, l: app.workspace.leftSplit.collapsed, r: app.workspace.rightSplit.collapsed, items: v.store.entry(v.store.notebook.pages[v.cur].id)?.data?.items }; });
const vp = await page.evaluate(() => { const r = [...document.querySelectorAll(".hk-viewport")].at(-1).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }); console.log("   ", vp);
const cx = vp.x + vp.w / 2, cy = vp.y + vp.h / 2;
await T.drag(cx - 300, cy, cx + 200, cy); await T.drag(cx + 300, cy, cx + 200, cy); let s = await st(); check("[モバイル] 横スワイプでサイドバーが開かない", s.l && s.r && s.n === 1, s);
await T.drag(cx, vp.y + 100, cx, vp.y + 500); check("[モバイル] 下スワイプで別の画面が出ない", !(await page.evaluate(() => document.querySelector(".prompt, .modal"))));
await T.tap(vp.x + 200, vp.y + 200); await page.keyboard.type("mobile text 12"); await cdp.send("Input.insertText", { text: "数学のノート" }); await sleep(100); s = await st(); check("[モバイル] タップで入力", s.ed && s.items[0].runs[0].text === "mobile text 12数学のノート");
await page.screenshot({ path: "/tmp/e2e/m1.png" });
const c = await page.evaluate(() => { const r = document.querySelector('.hk-toolbar [aria-label="文字の色"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }); await T.tap(...c); await sleep(300); s = await st(); check("[モバイル] 指で色ボタンを押しても入力が続く", s.ed && !!(await page.$(".hk-palette")), s); await page.screenshot({ path: "/tmp/e2e/m2.png" });
const g = await page.evaluate(() => { const r = document.querySelector('.hk-swatch[data-color="#2F73DA"]').getBoundingClientRect(); return [r.x + 20, r.y + 20]; }); await T.tap(...g); await page.keyboard.type("Q"); await sleep(100); s = await st(); check("[モバイル] 指で色を選んで続きを打つ", s.items[0].runs.at(-1).text === "Q" && s.items[0].runs.at(-1).color === "#2F73DA", s.items[0].runs);
await T.tap(cx, vp.y + vp.h - 200); await T.tap(vp.x + 220, vp.y + 200); await page.screenshot({ path: "/tmp/e2e/m3.png" }); await T.tap(cx, vp.y + vp.h - 200);

// でたらめな操作
let seed = 7; const R = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); }; const end = Date.now() + 100000; let ops = 0;
const X = () => vp.x + 20 + R(vp.w - 40), Y = () => vp.y + 20 + R(vp.h - 40);
while (Date.now() < end) { ops++; const k = R(16);
  if (k < 4) await T.tap(X(), Y()); else if (k < 7) await page.keyboard.type(["ab", "x y", "123"][R(3)]); else if (k === 7) await page.keyboard.press("Enter"); else if (k === 8) await page.keyboard.press("Backspace");
  else if (k === 9) { await cdp.send("Input.imeSetComposition", { text: "へん", selectionStart: 2, selectionEnd: 2 }); if (R(2)) await cdp.send("Input.insertText", { text: "変" }); }
  else if (k === 10) await T.drag(X(), Y(), X(), Y(), { steps: 5, ms: 8 }); else if (k === 11) await T.two([X(), Y()], [X(), Y()], [X(), Y()], [X(), Y()], { steps: 5 });
  else if (k === 12) await page.keyboard.press(["Control+z", "Control+y", "Escape", "PageDown", "PageUp", "Shift+ArrowLeft", "ArrowUp"][R(7)]);
  else if (k === 13) await page.evaluate((c) => { const v = app.workspace.getLeavesOfType("hakoniwa-view").at(-1).view; if (v.sel) [() => v.applyStyle({ color: "#DE3B3B" }), () => v.applyStyle({ size: 24 }), () => v.duplicate(), () => v.applyStyle({ bold: true }), () => v.applyBox({ lineHeight: 30 })][c](); }, R(5));
  else if (k === 14 && !R(3)) await page.evaluate(() => app.workspace.getLeavesOfType("hakoniwa-view").at(-1).view.toggleMode()); else if (k === 15 && !R(4)) await page.evaluate(() => app.workspace.getLeavesOfType("hakoniwa-view").at(-1).view.fitNow());
}
await page.keyboard.press("Escape"); await page.keyboard.press("Escape"); await sleep(1500);
const m = await page.evaluate(async () => { const v = app.workspace.getLeavesOfType("hakoniwa-view").at(-1).view; const s = v.store; await s.flush(); const out = []; let boxes = 0; for (const p of s.notebook.pages) { await s.load(p.id); const e = s.entry(p.id); const f = JSON.parse(await app.vault.adapter.read(s.pagePath(p.id))); boxes += e.data.items.length; if (JSON.stringify(f.items) !== JSON.stringify(e.data.items.filter((i) => i.runs.length))) out.push(p.id); }
  // 画面とデータの食い違い
  for (const [id, pv] of v.pages) for (const [iid, el] of pv.boxes) { const it = s.entry(id).data.items.find((i) => i.id === iid); if (!it || it.runs.map((r) => r.text).join("") !== el.innerText.replace(/\u200b/g, "").replace(/\n$/, "") && it.runs.map((r) => r.text).join("").replace(/\n+$/, "") !== el.innerText.replace(/\u200b/g, "").replace(/\n+$/, "")) out.push([id, iid, it?.runs, el.innerText]); }
  return { out, pages: s.notebook.pages.length, boxes, state: s.state, orphans: s.orphans().length, nan: [v.sx, v.sy, v.scale].some((x) => !Number.isFinite(x)) }; });
console.log("   ", ops, "回操作", { ...m, out: m.out.length });
check("[耐久] 画面・データ・ファイルが一致したまま", m.out.length === 0 && m.state === "saved" && !m.nan && !m.orphans, m);
check("[耐久] エラーなし", errors.length === 0, errors.slice(0, 5));
process.exit(summary() ? 1 : 0);
