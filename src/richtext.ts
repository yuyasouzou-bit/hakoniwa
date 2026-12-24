/** 入力欄（contenteditable）の見た目と、データ（run）との行き来をまとめたもの */
import type { Run, RunStyle, TextItem } from "./model";
import { normalizeRuns, runsText, sliceRuns, styleOf } from "./model";

const ZW = "\u200b";
const ZW_ALL = /\u200b/g;

function makeSpan(doc: Document, item: TextItem, style: RunStyle): HTMLSpanElement {
  const span = doc.createElement("span");
  span.className = "hk-run";
  if (style.color) {
    span.dataset.color = style.color;
    span.style.color = style.color;
  }
  if (style.bold) {
    span.dataset.bold = "1";
    span.style.fontWeight = "700";
  }
  if (style.bg) {
    span.dataset.bg = style.bg;
    span.style.backgroundColor = style.bg;
  }
  if (style.size) {
    span.dataset.size = String(style.size);
    span.style.fontSize = `${style.size}px`;
    // 大きさの違う文字が混ざっても、1行の高さを変えない
    if (style.size !== item.fontSize) span.style.lineHeight = "0";
  }
  return span;
}

function toHex(css: string): string | undefined {
  if (/^#[0-9a-f]{6}$/i.test(css)) return css.toUpperCase();
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(css);
  if (!m || (m[4] !== undefined && Number(m[4]) === 0)) return undefined;
  return "#" + [m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** ブラウザが自分で作ったタグ（font や b など）の書式も読み取る */
function readForeign(el: HTMLElement, parent: RunStyle, item: TextItem): RunStyle {
  const st: RunStyle = { ...parent };
  const color = toHex(el.style.color || el.getAttribute("color") || "");
  if (color) st.color = color === item.color.toUpperCase() ? undefined : color;
  if (el.tagName === "B" || el.tagName === "STRONG" || Number(el.style.fontWeight) >= 600 || el.style.fontWeight === "bold") st.bold = true;
  const size = /^([\d.]+)px$/.exec(el.style.fontSize);
  if (size) st.size = Number(size[1]) === item.fontSize ? undefined : Number(size[1]);
  const bg = toHex(el.style.backgroundColor);
  if (bg) st.bg = bg;
  return styleOf(st);
}

export function hasForeign(el: HTMLElement): boolean {
  return !!el.querySelector(":not(.hk-run):not(br)");
}

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("ja", { granularity: "grapheme" }) : null;
function chars(s: string): string[] {
  return segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s);
}
/** 絵文字などを途中で切らないように、見た目の1文字を取り出す */
export function firstChar(s: string): string | undefined {
  return chars(s.slice(0, 40))[0];
}
export function lastChar(s: string): string | undefined {
  const c = chars(s.slice(-40));
  return c[c.length - 1];
}

function readStyle(el: HTMLElement, parent: RunStyle, item: TextItem): RunStyle {
  if (!el.classList.contains("hk-run")) return readForeign(el, parent, item);
  const d = el.dataset;
  return styleOf({ color: d.color, bold: d.bold === "1", bg: d.bg, size: d.size ? Number(d.size) : undefined });
}

/** caret を渡すと、その位置に「次に打つ文字」用の空の入れ物を作って返す */
export function renderRuns(el: HTMLElement, item: TextItem, caret?: { offset: number; style: RunStyle }): Text | null {
  const doc = el.ownerDocument;
  const frag = doc.createDocumentFragment();
  let holder: Text | null = null;
  const add = (runs: Run[]) => {
    for (const run of runs) {
      const span = makeSpan(doc, item, run);
      run.text.split("\n").forEach((part, i) => {
        if (i > 0) span.appendChild(doc.createElement("br"));
        if (part) span.appendChild(doc.createTextNode(part));
      });
      frag.appendChild(span);
    }
  };
  const text = runsText(item.runs);
  if (caret) {
    add(sliceRuns(item.runs, 0, caret.offset));
    const span = makeSpan(doc, item, caret.style);
    holder = doc.createTextNode(ZW);
    span.appendChild(holder);
    frag.appendChild(span);
    add(sliceRuns(item.runs, caret.offset, text.length));
  } else add(item.runs);
  // 最後の改行と空の箱は、<br> を1つ足さないと高さが出ない
  // 書式が続くように、最後の文字と同じ入れ物に入れる。
  if (!text || text.endsWith("\n")) (frag.lastElementChild ?? frag).appendChild(doc.createElement("br"));
  el.replaceChildren(frag);
  return holder;
}

export function readRuns(el: HTMLElement, item: TextItem): Run[] {
  const runs: Run[] = [];
  let lastIsBr = false;
  const push = (text: string, style: RunStyle) => {
    if (text) runs.push({ text, ...style });
  };
  const walk = (node: Node, style: RunStyle) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.nodeValue ?? "").replace(ZW_ALL, "").replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");
      if (t) lastIsBr = false;
      push(t, style);
      return;
    }
    if (!(node.nodeType === Node.ELEMENT_NODE)) return;
    const e = node as HTMLElement;
    if (e.tagName === "BR") {
      push("\n", style);
      lastIsBr = true;
      return;
    }
    const st = readStyle(e, style, item);
    if ((e.tagName === "DIV" || e.tagName === "P") && runs.length && !runs[runs.length - 1].text.endsWith("\n")) push("\n", st);
    e.childNodes.forEach((c) => walk(c, st));
  };
  el.childNodes.forEach((c) => walk(c, {}));
  if (lastIsBr) {
    const last = runs[runs.length - 1];
    last.text = last.text.slice(0, -1);
  }
  return normalizeRuns(runs);
}

/* ---------- 文字の位置 ⇔ DOMの位置 ---------- */

function nodeLength(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").replace(ZW_ALL, "").length;
  if ((node as HTMLElement).tagName === "BR") return 1;
  let n = 0;
  node.childNodes.forEach((c) => (n += nodeLength(c)));
  return n;
}

export function pointToOffset(el: HTMLElement, node: Node, offset: number): number {
  let n = 0;
  if (node.nodeType === Node.TEXT_NODE) n = (node.nodeValue ?? "").slice(0, offset).replace(ZW_ALL, "").length;
  else for (let i = 0; i < offset && i < node.childNodes.length; i++) n += nodeLength(node.childNodes[i]);
  let cur: Node = node;
  while (cur !== el) {
    let s = cur.previousSibling;
    while (s) {
      n += nodeLength(s);
      s = s.previousSibling;
    }
    if (!cur.parentNode) break;
    cur = cur.parentNode;
  }
  return n;
}

export function offsetToPoint(el: HTMLElement, offset: number): { node: Node; offset: number } {
  let left = offset;
  let found: { node: Node; offset: number } | null = null;
  const walk = (node: Node): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.nodeValue ?? "";
      const len = raw.replace(ZW_ALL, "").length;
      if (left <= len && len > 0) {
        let i = 0;
        for (let k = left; i < raw.length && (k > 0 || raw[i] === ZW); i++) if (raw[i] !== ZW) k--;
        found = { node, offset: i };
        return true;
      }
      left -= len;
      return false;
    }
    if ((node as HTMLElement).tagName === "BR") {
      if (left === 0) {
        const parent = node.parentNode as Node;
        found = { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, node) };
        return true;
      }
      left -= 1;
      return false;
    }
    for (const c of Array.from(node.childNodes)) if (walk(c)) return true;
    return false;
  };
  for (const c of Array.from(el.childNodes)) if (walk(c)) break;
  return found ?? { node: el, offset: el.childNodes.length };
}

export interface Sel {
  start: number;
  end: number;
}

export function getSelection(el: HTMLElement, max: number): Sel | null {
  const s = el.ownerDocument.getSelection();
  if (!s || s.rangeCount === 0) return null;
  const r = s.getRangeAt(0);
  if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null;
  const start = Math.min(pointToOffset(el, r.startContainer, r.startOffset), max);
  const end = r.collapsed ? start : Math.min(pointToOffset(el, r.endContainer, r.endOffset), max);
  return { start, end };
}

export function setSelection(el: HTMLElement, sel: Sel): void {
  const s = el.ownerDocument.getSelection();
  if (!s) return;
  const a = offsetToPoint(el, sel.start);
  const b = sel.end === sel.start ? a : offsetToPoint(el, sel.end);
  s.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
}

export function setCaretIn(node: Text): void {
  node.ownerDocument.getSelection()?.collapse(node, node.length);
}

/** 画面上の点に一番近いカーソル位置 */
export function caretAtPoint(el: HTMLElement, x: number, y: number): Sel | null {
  const r = el.getBoundingClientRect();
  const px = Math.min(Math.max(x, r.left + 1), r.right - 1);
  const py = Math.min(Math.max(y, r.top + 1), r.bottom - 1);
  const doc = el.ownerDocument as Document & {
    caretRangeFromPoint?(x: number, y: number): Range | null;
    caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(px, py);
    if (range) [node, offset] = [range.startContainer, range.startOffset];
  } else if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(px, py);
    if (p) [node, offset] = [p.offsetNode, p.offset];
  }
  if (!node || !el.contains(node)) return null;
  const at = pointToOffset(el, node, offset);
  return { start: at, end: at };
}

/** カーソルの画面上の位置。空の行でも取れるようにする。 */
export function caretRect(el: HTMLElement): DOMRect | null {
  const s = el.ownerDocument.getSelection();
  if (!s || s.rangeCount === 0 || !s.focusNode || !el.contains(s.focusNode)) return null;
  const r = el.ownerDocument.createRange();
  r.setStart(s.focusNode, s.focusOffset);
  const rects = r.getClientRects();
  if (rects.length) return rects[rects.length - 1];
  const node = s.focusNode;
  const near = node.childNodes[s.focusOffset] ?? node.childNodes[s.focusOffset - 1];
  if (near && near.nodeType === Node.ELEMENT_NODE) {
    const b = (near as HTMLElement).getBoundingClientRect();
    if (b.height) return b;
  }
  return null;
}
