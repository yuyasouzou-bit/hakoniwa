import { createRequire } from "node:module";
const require = createRequire("/opt/npm-tools/node_modules/");
export const { chromium, webkit } = require("playwright");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
export function check(name, cond, info) {
  if (cond) { ok++; console.log("  ok  ", name); }
  else { bad++; console.log("  FAIL", name, info === undefined ? "" : JSON.stringify(info)); }
}
export const summary = () => { console.log(`\n${ok} ok, ${bad} failed`); return bad; };

export async function connect() {
  const b = await chromium.connectOverCDP("http://127.0.0.1:9333");
  let page;
  for (const c of b.contexts()) for (const p of c.pages()) if (p.url().includes("index.html")) page = p;
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.stack || e)));
  page.on("console", (m) => { if (m.type() === "error" && /hakoniwa/i.test(m.text() + m.location().url)) errors.push(m.text()); });
  const cdp = await page.context().newCDPSession(page);
  return { b, page, cdp, errors };
}
export class Touch {
  constructor(cdp) { this.cdp = cdp; }
  async send(type, pts) { await this.cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map((p, i) => ({ x: p[0], y: p[1], id: p[2] ?? i })) }); }
  async tap(x, y) { await this.send("touchStart", [[x, y]]); await sleep(30); await this.send("touchEnd", []); await sleep(120); }
  async drag(x0, y0, x1, y1, { steps = 10, ms = 12, hold = 0 } = {}) {
    await this.send("touchStart", [[x0, y0]]);
    for (let i = 1; i <= steps; i++) { await this.send("touchMove", [[x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps]]); await sleep(ms); }
    if (hold) await sleep(hold);
    await this.send("touchEnd", []); await sleep(450);
  }
  async two(a0, b0, a1, b1, { steps = 10 } = {}) {
    await this.send("touchStart", [[...a0, 0]]); await sleep(20);
    await this.send("touchStart", [[...a0, 0], [...b0, 1]]); await sleep(20);
    const l = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    for (let i = 1; i <= steps; i++) { await this.send("touchMove", [[...l(a0, a1, i / steps), 0], [...l(b0, b1, i / steps), 1]]); await sleep(14); }
    await this.send("touchEnd", []); await sleep(450);
  }
}
