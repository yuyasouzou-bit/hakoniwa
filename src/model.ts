export const FORMAT_VERSION = 1;

export type ViewMode = "flip" | "scroll";
export type FontKey = "gothic" | "mincho" | "maru" | "mono";

export interface RunStyle {
  color?: string;
  bold?: boolean;
  size?: number;
  bg?: string;
}
export interface Run extends RunStyle {
  text: string;
}
/** null は「その書式を消す」の意味 */
export type StylePatch = { [K in keyof RunStyle]?: RunStyle[K] | null };

export interface TextItem {
  type: "text";
  id: string;
  x: number;
  y: number;
  /** auto のときは折り返す位置（最大幅）、fixed のときは箱の幅 */
  width: number;
  widthMode: "auto" | "fixed";
  font: FontKey;
  fontSize: number;
  /** 1行分の高さ（pt） */
  lineHeight: number;
  color: string;
  runs: Run[];
}
/** 将来の版で増える種類。中身に触らず、そのまま残す。 */
export interface UnknownItem {
  type: string;
  [k: string]: unknown;
}
export type Item = TextItem | UnknownItem;

export interface PageSize {
  width: number;
  height: number;
}
export interface PageData {
  version: number;
  id: string;
  size: PageSize;
  template: string;
  items: Item[];
}
export interface PageRef {
  id: string;
  width: number;
  height: number;
}
export interface NotebookData {
  version: number;
  id: string;
  viewMode: ViewMode;
  pages: PageRef[];
}

export type SizeKey = "a4-portrait" | "a4-landscape" | "ipad-portrait" | "ipad-landscape";
export const PAGE_SIZES: Record<SizeKey, { label: string; size: PageSize }> = {
  "a4-portrait": { label: "A4 縦", size: { width: 595, height: 842 } },
  "a4-landscape": { label: "A4 横", size: { width: 842, height: 595 } },
  "ipad-portrait": { label: "iPadの画面 縦", size: { width: 595, height: 856 } },
  "ipad-landscape": { label: "iPadの画面 横", size: { width: 842, height: 585 } },
};

export const FONTS: Record<FontKey, { label: string; css: string }> = {
  gothic: {
    label: "ゴシック",
    css: '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", Meiryo, "Noto Sans JP", "Noto Sans CJK JP", sans-serif',
  },
  mincho: {
    label: "明朝",
    css: '"Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", "Noto Serif CJK JP", serif',
  },
  maru: {
    label: "丸ゴシック",
    css: '"Hiragino Maru Gothic ProN", "BIZ UDPGothic", "Yu Gothic UI", Meiryo, "Noto Sans CJK JP", sans-serif',
  },
  mono: {
    label: "等幅",
    css: 'Menlo, Consolas, "Hiragino Sans", "MS Gothic", "Noto Sans Mono CJK JP", monospace',
  },
};

export const LIMITS = {
  fontSize: { min: 4, max: 200 },
  lineHeight: { min: 4, max: 400 },
};

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), Math.max(lo, hi));
}
export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

let seq = 0;
/** 2台で同時にページを足しても名前がぶつからないIDにする */
export function newId(prefix: string): string {
  seq = (seq + 1) % 1296;
  const rnd = Math.floor(Math.random() * 36 ** 5).toString(36).padStart(5, "0");
  return `${prefix}-${Date.now().toString(36)}${seq.toString(36).padStart(2, "0")}${rnd}`;
}

export function isText(i: Item): i is TextItem {
  return i.type === "text" && Array.isArray((i as TextItem).runs);
}

export function newPage(id: string, size: PageSize): PageData {
  return { version: FORMAT_VERSION, id, size: { ...size }, template: "blank", items: [] };
}

/* ---------- 文字のまとまり（run）の計算 ---------- */

const STYLE_KEYS = ["color", "bold", "size", "bg"] as const;

export function styleOf(r: RunStyle): RunStyle {
  const s: RunStyle = {};
  if (r.color) s.color = r.color;
  if (r.bold) s.bold = true;
  if (r.size) s.size = r.size;
  if (r.bg) s.bg = r.bg;
  return s;
}
export function sameStyle(a: RunStyle, b: RunStyle): boolean {
  return STYLE_KEYS.every((k) => (a[k] || undefined) === (b[k] || undefined));
}
export function runsText(runs: Run[]): string {
  return runs.map((r) => r.text).join("");
}
export function normalizeRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const last = out[out.length - 1];
    if (last && sameStyle(last, r)) last.text += r.text;
    else out.push({ text: r.text, ...styleOf(r) });
  }
  return out;
}
export function sliceRuns(runs: Run[], start: number, end: number): Run[] {
  const out: Run[] = [];
  let pos = 0;
  for (const r of runs) {
    const a = Math.max(start, pos);
    const b = Math.min(end, pos + r.text.length);
    if (a < b) out.push({ ...r, text: r.text.slice(a - pos, b - pos) });
    pos += r.text.length;
  }
  return out;
}
export function patchStyle(s: RunStyle, patch: StylePatch): RunStyle {
  const out: Record<string, unknown> = { ...styleOf(s) };
  for (const k of STYLE_KEYS) {
    if (!(k in patch)) continue;
    const v = patch[k];
    if (v === null || v === undefined || v === false) delete out[k];
    else out[k] = v;
  }
  return out as RunStyle;
}
export function applyStyle(runs: Run[], start: number, end: number, patch: StylePatch): Run[] {
  const len = runsText(runs).length;
  return normalizeRuns([
    ...sliceRuns(runs, 0, start),
    ...sliceRuns(runs, start, end).map((r) => ({ text: r.text, ...patchStyle(r, patch) })),
    ...sliceRuns(runs, end, len),
  ]);
}
export function replaceRange(runs: Run[], start: number, end: number, text: string, style: RunStyle): Run[] {
  const len = runsText(runs).length;
  return normalizeRuns([
    ...sliceRuns(runs, 0, start),
    { text, ...styleOf(style) },
    ...sliceRuns(runs, end, len),
  ]);
}
/** カーソル位置で次に打つ文字の書式（1つ前の文字に合わせる） */
export function styleAt(runs: Run[], offset: number): RunStyle {
  let pos = 0;
  for (const r of runs) {
    pos += r.text.length;
    if (offset <= pos) return styleOf(r);
  }
  const last = runs[runs.length - 1];
  return last ? styleOf(last) : {};
}
/** 範囲全体で共通の書式。混ざっている項目は mixed に入る。 */
export function rangeStyle(runs: Run[], start: number, end: number): { style: RunStyle; mixed: Set<keyof RunStyle> } {
  const mixed = new Set<keyof RunStyle>();
  if (start >= end) return { style: styleAt(runs, start), mixed };
  const part = sliceRuns(runs, start, end);
  const style = part.length ? styleOf(part[0]) : {};
  for (const r of part) for (const k of STYLE_KEYS) if ((r[k] || undefined) !== (style[k] || undefined)) mixed.add(k);
  return { style, mixed };
}
export function maxFontSize(item: TextItem): number {
  return item.runs.reduce((m, r) => Math.max(m, r.size ?? item.fontSize), item.fontSize);
}

/* ---------- 読み込みと書き出し ---------- */

export class FormatError extends Error {}

function num(v: unknown, fallback: number, lo = -1e5, hi = 1e5): number {
  return typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
}
function str(v: unknown, fallback: string): string {
  return typeof v === "string" ? v : fallback;
}
const COLOR = /^#[0-9a-f]{3,8}$/i;
function color(v: unknown): string | undefined {
  return typeof v === "string" && COLOR.test(v) ? v : undefined;
}

function parseJson(text: string): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new FormatError("ファイルの中身が壊れていて読めません。");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new FormatError("Hakoniwaのファイルではないようです。");
  const o = raw as Record<string, unknown>;
  if (num(o.version, 0) > FORMAT_VERSION) throw new FormatError("新しい版のHakoniwaで作られています。プラグインを更新してください。");
  return o;
}

function parseText(o: Record<string, unknown>): TextItem {
  const runs: Run[] = [];
  for (const r of Array.isArray(o.runs) ? o.runs : []) {
    if (!r || typeof r.text !== "string") continue;
    runs.push({
      text: r.text.replace(/\r\n?/g, "\n"),
      ...styleOf({
        color: color(r.color),
        bold: r.bold === true,
        size: typeof r.size === "number" ? clamp(r.size, LIMITS.fontSize.min, LIMITS.fontSize.max) : undefined,
        bg: color(r.bg),
      }),
    });
  }
  const font = str(o.font, "gothic");
  return {
    ...o, // 知らない項目も消さない
    type: "text",
    id: str(o.id, "") || newId("t"),
    x: num(o.x, 0),
    y: num(o.y, 0),
    width: num(o.width, 240, 8),
    widthMode: o.widthMode === "fixed" ? "fixed" : "auto",
    font: (font in FONTS ? font : "gothic") as FontKey,
    fontSize: num(o.fontSize, 14, LIMITS.fontSize.min, LIMITS.fontSize.max),
    lineHeight: num(o.lineHeight, 21, LIMITS.lineHeight.min, LIMITS.lineHeight.max),
    color: color(o.color) ?? "#1A1A1A",
    runs: normalizeRuns(runs),
  };
}

export function parsePage(text: string, id: string): PageData {
  const o = parseJson(text);
  if (!Array.isArray(o.items)) throw new FormatError("ページの中身が見つかりません。");
  const size = (o.size ?? {}) as Record<string, unknown>;
  const items: Item[] = [];
  const seen = new Set<string>();
  for (const it of o.items as Record<string, unknown>[]) {
    if (!it || typeof it !== "object") continue;
    if (it.type === "text") {
      const t = parseText(it);
      if (seen.has(t.id)) t.id = newId("t");
      seen.add(t.id);
      items.push(t);
    } else items.push(it as UnknownItem);
  }
  return {
    ...o,
    version: FORMAT_VERSION,
    id,
    size: { width: num(size.width, 595, 50, 10000), height: num(size.height, 842, 50, 10000) },
    template: str(o.template, "blank"),
    items,
  };
}

export function serializePage(p: PageData): string {
  // 文字のない箱は保存しない
  const items = p.items.filter((i) => !isText(i) || runsText(i.runs).length > 0);
  return JSON.stringify({ ...p, items }, null, 1) + "\n";
}

export function parseNotebook(text: string): NotebookData {
  const o = parseJson(text);
  if (!Array.isArray(o.pages)) throw new FormatError("ページの一覧が見つかりません。");
  const pages: PageRef[] = [];
  const seen = new Set<string>();
  for (const p of o.pages as Record<string, unknown>[]) {
    const id = p && typeof p.id === "string" ? p.id : "";
    if (!/^[\w-]+$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    pages.push({ id, width: num(p.width, 595, 50, 10000), height: num(p.height, 842, 50, 10000) });
  }
  return {
    ...o,
    version: FORMAT_VERSION,
    id: str(o.id, "") || newId("n"),
    viewMode: o.viewMode === "scroll" ? "scroll" : "flip",
    pages,
  };
}

export function serializeNotebook(n: NotebookData): string {
  return JSON.stringify(n, null, 1) + "\n";
}

/**
 * ほかの端末でページ一覧が変わっていたときに、両方の変更を合わせる。
 * base = 最後に読み書きした一覧、ours = 手元、theirs = ファイルの中身
 */
export function mergePages(base: PageRef[], ours: PageRef[], theirs: PageRef[], keep: (id: string) => boolean): PageRef[] {
  const inBase = new Set(base.map((p) => p.id));
  const inTheirs = new Set(theirs.map((p) => p.id));
  // 相手が消したページは消す。ただし手元に未保存の変更があれば残す。
  const out = ours.filter((p) => inTheirs.has(p.id) || !inBase.has(p.id) || keep(p.id));
  const have = new Set(ours.map((p) => p.id));
  theirs.forEach((p, i) => {
    if (have.has(p.id) || inBase.has(p.id)) return; // すでにある、または手元で消した
    let at = 0;
    for (let k = i - 1; k >= 0; k--) {
      const j = out.findIndex((q) => q.id === theirs[k].id);
      if (j >= 0) {
        at = j + 1;
        break;
      }
    }
    out.splice(at, 0, p);
    have.add(p.id);
  });
  return out;
}
