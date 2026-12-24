import type { ViewMode } from "./model";
import { clamp } from "./model";

export const PAD = 12;
export const GAP = 16;
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 5;

export interface PageBox {
  w: number;
  h: number;
  /** 紙の下にはみ出した文字も含めた高さ */
  extent: number;
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Bounds {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}
export interface Layout {
  pages: Rect[];
  /** 横めくりのときの、各ページの区画 */
  slots: { left: number; width: number }[];
  width: number;
  height: number;
}

/** 位置はすべて画面のpx。scale をかけた後の大きさで並べる。 */
export function computeLayout(mode: ViewMode, pages: PageBox[], vw: number, vh: number, scale: number): Layout {
  const out: Layout = { pages: [], slots: [], width: vw, height: vh };
  if (mode === "flip") {
    let left = 0;
    for (const p of pages) {
      const w = p.w * scale;
      const h = p.h * scale;
      const width = Math.max(vw, w + PAD * 2);
      out.slots.push({ left, width });
      out.pages.push({ x: left + (width - w) / 2, y: h + PAD * 2 <= vh ? (vh - h) / 2 : PAD, w, h });
      left += width;
    }
    out.width = left;
  } else {
    const maxW = pages.reduce((m, p) => Math.max(m, p.w * scale), 0);
    out.width = Math.max(vw, maxW + PAD * 2);
    let y = PAD;
    pages.forEach((p, i) => {
      const w = p.w * scale;
      const h = p.h * scale;
      out.pages.push({ x: (out.width - w) / 2, y, w, h });
      y += (i === pages.length - 1 ? Math.max(h, p.extent * scale) : h) + GAP;
    });
    out.height = y - GAP + PAD;
  }
  return out;
}

export function scrollBounds(
  mode: ViewMode,
  l: Layout,
  pages: PageBox[],
  cur: number,
  vw: number,
  vh: number,
  scale: number,
  insetBottom: number,
): Bounds {
  if (mode === "flip") {
    const s = l.slots[cur];
    const p = l.pages[cur];
    if (!s || !p) return { x0: 0, x1: 0, y0: 0, y1: 0 };
    const bottom = p.y + Math.max(p.h, pages[cur].extent * scale) + PAD;
    return { x0: s.left, x1: s.left + s.width - vw, y0: 0, y1: Math.max(0, bottom - vh + insetBottom) };
  }
  const y1 = Math.max(0, l.height - vh + insetBottom);
  // 中身が画面より小さいときは上に寄せたまま動かさない
  return { x0: 0, x1: Math.max(0, l.width - vw), y0: 0, y1 };
}

export function fitScale(mode: ViewMode, w: number, h: number, vw: number, vh: number): number {
  const byW = (vw - PAD * 2) / w;
  const byH = (vh - PAD * 2) / h;
  return clamp(mode === "flip" ? Math.min(byW, byH) : Math.min(byW, 1.8), MIN_SCALE, MAX_SCALE);
}

/** 縦スクロールのとき、画面の真ん中にあるページ */
export function pageAtMiddle(l: Layout, scrollY: number, vh: number): number {
  const mid = scrollY + vh / 2;
  for (let i = 0; i < l.pages.length; i++) if (mid < l.pages[i].y + l.pages[i].h + GAP / 2) return i;
  return Math.max(0, l.pages.length - 1);
}

export function rubber(over: number, size: number): number {
  const c = 0.55;
  return (Math.sign(over) * (Math.abs(over) * c * size)) / (size + c * Math.abs(over));
}
