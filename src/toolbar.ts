import { setIcon } from "obsidian";
import type { FontKey, StylePatch, ViewMode } from "./model";
import { FONTS, LIMITS, clamp } from "./model";
import { PALETTE, colorLabel } from "./palette";
import type { SaveState } from "./store";

export interface Format {
  color: string;
  bg: string | null;
  bold: boolean;
  size: number;
  sizeMixed: boolean;
  lineHeight: number;
  /** 行間が狭すぎて文字が重なる */
  tight: boolean;
  font: FontKey;
}
export interface ToolbarState {
  format: Format | null;
  tool: boolean;
  mode: ViewMode;
  canUndo: boolean;
  canRedo: boolean;
  save: SaveState;
}
export interface ToolbarHost {
  undo(redo?: boolean): void;
  toggleTool(): void;
  toggleMode(): void;
  addPage(): void;
  pageMenu(e: MouseEvent): void;
  applyStyle(patch: StylePatch): void;
  applyBox(patch: { lineHeight?: number; font?: FontKey }): void;
  duplicate(): void;
  removeSelected(): void;
  boxMenu(e: MouseEvent): void;
  refocus(): void;
}

function paletteGrid(doc: Document, current: string | null, onPick: (hex: string) => void): HTMLElement {
  const grid = doc.createElement("div");
  grid.className = "hk-palette";
  for (let row = 0; row < 5; row++)
    for (const col of PALETTE) {
      const hex = col.shades[row];
      const b = doc.createElement("button");
      b.className = "hk-swatch";
      b.type = "button";
      b.style.setProperty("--hk-color", hex);
      b.setAttribute("aria-label", colorLabel(hex));
      b.dataset.color = hex;
      b.classList.toggle("is-active", current?.toLowerCase() === hex.toLowerCase());
      b.addEventListener("click", () => onPick(hex));
      grid.appendChild(b);
    }
  return grid;
}
export { paletteGrid };

export class Toolbar {
  readonly el: HTMLElement;
  private doc: Document;
  private undoBtn: HTMLButtonElement;
  private redoBtn: HTMLButtonElement;
  private toolBtn: HTMLButtonElement;
  private modeBtn: HTMLButtonElement;
  private saveEl: HTMLElement;
  private formatEl: HTMLElement;
  private pageEl: HTMLElement;
  private sizeInput: HTMLInputElement;
  private lineInput: HTMLInputElement;
  private colorBtn: HTMLButtonElement;
  private bgBtn: HTMLButtonElement;
  private boldBtn: HTMLButtonElement;
  private fontSel: HTMLSelectElement;
  private pop: HTMLElement | null = null;
  private popFor: HTMLElement | null = null;
  private state: ToolbarState | null = null;
  private shownMode: ViewMode | null = null;

  constructor(
    parent: HTMLElement,
    private host: ToolbarHost,
  ) {
    this.doc = parent.ownerDocument;
    this.el = this.div("hk-toolbar", parent);
    // ボタンを押しても、入力欄のカーソルとキーボードをそのままにする
    this.el.addEventListener("mousedown", (e) => {
      if (!(e.target as HTMLElement).closest("input, select")) e.preventDefault();
    });

    const left = this.div("hk-group", this.el);
    this.undoBtn = this.button(left, "undo-2", "元に戻す", () => host.undo());
    this.redoBtn = this.button(left, "redo-2", "やり直す", () => host.undo(true));
    this.toolBtn = this.button(left, "type", "テキストツール（オンのとき、紙をタップすると文字を打てる）", () => host.toggleTool());

    this.formatEl = this.div("hk-group hk-format", this.el);
    this.sizeInput = this.stepper(this.formatEl, "文字", "文字の大きさ", LIMITS.fontSize, (v) => host.applyStyle({ size: v }));
    this.lineInput = this.stepper(this.formatEl, "行間", "行間（1行分の高さ）", LIMITS.lineHeight, (v) => host.applyBox({ lineHeight: v }));
    this.colorBtn = this.button(this.formatEl, "baseline", "文字の色", () => this.openPalette("color"));
    this.colorBtn.classList.add("hk-color-btn");
    this.bgBtn = this.button(this.formatEl, "highlighter", "マーカー（文字の背景の色）", () => this.openPalette("bg"));
    this.bgBtn.classList.add("hk-color-btn");
    this.boldBtn = this.button(this.formatEl, "bold", "太字", () => host.applyStyle({ bold: this.state?.format?.bold ? null : true }));
    this.fontSel = this.doc.createElement("select");
    this.fontSel.className = "dropdown hk-font";
    this.fontSel.setAttribute("aria-label", "フォント");
    for (const [k, v] of Object.entries(FONTS)) {
      const o = this.doc.createElement("option");
      o.value = k;
      o.textContent = v.label;
      this.fontSel.appendChild(o);
    }
    this.fontSel.addEventListener("change", () => {
      host.applyBox({ font: this.fontSel.value as FontKey });
      host.refocus();
    });
    this.formatEl.appendChild(this.fontSel);
    this.button(this.formatEl, "copy", "箱を複製", () => host.duplicate());
    this.button(this.formatEl, "trash-2", "箱を削除", () => host.removeSelected());
    this.button(this.formatEl, "ellipsis", "箱のメニュー", (e) => host.boxMenu(e));

    this.pageEl = this.div("hk-group hk-pages", this.el);
    this.saveEl = this.div("hk-save", this.pageEl);
    this.button(this.pageEl, "file-plus-2", "次にページを追加", () => host.addPage());
    this.modeBtn = this.button(this.pageEl, "gallery-horizontal", "表示の切り替え", () => host.toggleMode());
    this.button(this.pageEl, "ellipsis", "ページのメニュー", (e) => host.pageMenu(e));
  }

  private div(cls: string, parent: HTMLElement): HTMLElement {
    const d = this.doc.createElement("div");
    d.className = cls;
    parent.appendChild(d);
    return d;
  }
  private button(parent: HTMLElement, icon: string, label: string, fn: (e: MouseEvent) => void): HTMLButtonElement {
    const b = this.doc.createElement("button");
    b.type = "button";
    b.className = "clickable-icon hk-btn";
    b.setAttribute("aria-label", label);
    setIcon(b, icon);
    b.addEventListener("click", (e) => {
      this.closePopIfOther(b);
      fn(e);
    });
    parent.appendChild(b);
    return b;
  }

  private stepper(parent: HTMLElement, text: string, label: string, lim: { min: number; max: number }, set: (v: number) => void): HTMLInputElement {
    const wrap = this.div("hk-num", parent);
    const cap = this.doc.createElement("span");
    cap.textContent = text;
    wrap.appendChild(cap);
    const step = (d: number) => {
      const v = Number(input.value);
      if (Number.isFinite(v) && v > 0) set(clamp(Math.round((v + d) * 10) / 10, lim.min, lim.max));
    };
    this.button(wrap, "minus", `${label}を小さく`, () => step(-1));
    const input = this.doc.createElement("input");
    input.type = "number";
    input.inputMode = "decimal";
    input.step = "0.5";
    input.min = String(lim.min);
    input.max = String(lim.max);
    input.setAttribute("aria-label", label);
    const commit = () => {
      const v = Number(input.value);
      if (Number.isFinite(v) && v > 0) set(clamp(Math.round(v * 10) / 10, lim.min, lim.max));
      this.refresh();
    };
    input.addEventListener("change", commit);
    input.addEventListener("focus", () => input.select());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        input.blur(); // ここで change が起きる
        this.host.refocus();
      }
    });
    wrap.appendChild(input);
    this.button(wrap, "plus", `${label}を大きく`, () => step(1));
    return input;
  }

  update(state: ToolbarState): void {
    this.state = state;
    this.refresh();
  }

  private refresh(): void {
    const s = this.state;
    if (!s) return;
    const f = s.format;
    this.undoBtn.disabled = !s.canUndo;
    this.redoBtn.disabled = !s.canRedo;
    this.toolBtn.classList.toggle("is-active", s.tool);
    this.toolBtn.setAttribute("aria-pressed", String(s.tool));
    this.formatEl.classList.toggle("is-hidden", !f);
    this.pageEl.classList.toggle("is-hidden", !!f);
    if (this.shownMode !== s.mode) {
      this.shownMode = s.mode;
      setIcon(this.modeBtn, s.mode === "flip" ? "gallery-horizontal" : "gallery-vertical");
      this.modeBtn.setAttribute("aria-label", s.mode === "flip" ? "今は横めくり。押すと縦スクロール" : "今は縦スクロール。押すと横めくり");
    }
    this.saveEl.textContent = s.save === "saving" ? "保存中…" : s.save === "error" ? "保存できていません" : "保存済み";
    this.saveEl.classList.toggle("is-error", s.save === "error");
    if (!f) {
      this.closePop();
      return;
    }
    const active = this.doc.activeElement;
    if (active !== this.sizeInput) this.sizeInput.value = f.sizeMixed ? "" : String(f.size);
    this.sizeInput.placeholder = f.sizeMixed ? "混在" : "";
    if (active !== this.lineInput) this.lineInput.value = String(f.lineHeight);
    const lineWrap = this.lineInput.parentElement as HTMLElement;
    lineWrap.classList.toggle("is-warning", f.tight);
    lineWrap.title = f.tight ? "行間が文字より小さいので、文字が重なります" : "";
    this.colorBtn.style.setProperty("--hk-color", f.color);
    this.bgBtn.style.setProperty("--hk-color", f.bg ?? "transparent");
    this.boldBtn.classList.toggle("is-active", f.bold);
    this.fontSel.value = f.font;
    this.pop?.querySelectorAll<HTMLElement>(".hk-swatch").forEach((b) => {
      const cur = this.popFor === this.bgBtn ? f.bg : f.color;
      b.classList.toggle("is-active", !!cur && b.dataset.color?.toLowerCase() === cur.toLowerCase());
    });
  }

  private openPalette(kind: "color" | "bg"): void {
    const btn = kind === "color" ? this.colorBtn : this.bgBtn;
    if (this.popFor === btn) return this.closePop();
    this.closePop();
    const f = this.state?.format;
    if (!f) return;
    const pop = this.div("hk-popover", this.el.parentElement as HTMLElement);
    pop.addEventListener("mousedown", (e) => e.preventDefault());
    pop.appendChild(
      paletteGrid(this.doc, kind === "color" ? f.color : f.bg, (hex) => {
        this.host.applyStyle(kind === "color" ? { color: hex } : { bg: hex });
        this.closePop();
      }),
    );
    if (kind === "bg") {
      const none = this.doc.createElement("button");
      none.type = "button";
      none.className = "hk-none";
      none.textContent = "マーカーなし";
      none.addEventListener("click", () => {
        this.host.applyStyle({ bg: null });
        this.closePop();
      });
      pop.appendChild(none);
    }
    this.pop = pop;
    this.popFor = btn;
    const host = (this.el.parentElement as HTMLElement).getBoundingClientRect();
    const r = btn.getBoundingClientRect();
    const left = clamp(r.left + r.width / 2 - host.left - pop.offsetWidth / 2, 8, host.width - pop.offsetWidth - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${r.bottom - host.top + 6}px`;
  }
  get popoverOpen(): boolean {
    return !!this.pop;
  }
  private closePopIfOther(btn: HTMLElement): void {
    if (this.popFor && this.popFor !== btn) this.closePop();
  }
  closePop(): void {
    this.pop?.remove();
    this.pop = null;
    this.popFor = null;
  }
}
