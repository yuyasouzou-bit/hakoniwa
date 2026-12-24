import { FileView, Menu, Notice, Scope, setIcon } from "obsidian";
import type { TFile, WorkspaceLeaf } from "obsidian";
import type HakoniwaPlugin from "./main";
import type { FontKey, Item, RunStyle, SizeKey, StylePatch, TextItem, ViewMode } from "./model";
import { PAGE_SIZES, applyStyle, clamp, isText, maxFontSize, newId, patchStyle, rangeStyle, replaceRange, round2, runsText } from "./model";
import type { Bounds, Layout, PageBox } from "./layout";
import { MAX_SCALE, MIN_SCALE, PAD, computeLayout, fitScale, pageAtMiddle, rubber, scrollBounds } from "./layout";
import type { Sel } from "./richtext";
import { caretAtPoint, caretRect, firstChar, getSelection, hasForeign, lastChar, pointToOffset, readRuns, renderRuns, setCaretIn, setSelection } from "./richtext";
import { ConfirmModal, GoToPageModal } from "./modals";
import { PageView } from "./pageview";
import type { NotebookStore } from "./store";
import { Toolbar } from "./toolbar";
import type { Format, ToolbarHost } from "./toolbar";

export const VIEW_TYPE = "hakoniwa-view";

/** 指で選びやすい最低の大きさ（画面のpx） */
const MIN_HIT = 44;
const HIT_PAD = 8;
const EDGE = 20;
const MIN_AUTO_WIDTH = 140;
const FLIP_DIST = 0.22;
const PULL_DIST = 100;

interface Pt {
  x: number;
  y: number;
}
interface Pointer extends Pt {
  id: number;
  sx: number;
  sy: number;
  touch: boolean;
  /** 入力中の箱の中。文字の選択はブラウザに任せる。 */
  native: boolean;
}
interface BoxRef {
  page: string;
  item: string;
}

type Gesture =
  | { kind: "pending"; onSelected: boolean; handle: string | null }
  | { kind: "pan"; from: Pt; start: Pt; horizontal: boolean; atLeft: boolean; atRight: boolean; pull: number; trail: { t: number; x: number; y: number }[] }
  | { kind: "pinch"; dist: number; scale: number; index: number; lx: number; ly: number }
  | { kind: "move"; from: Pt; x: number; y: number }
  | { kind: "two"; a: Pt; b: Pt }
  | { kind: "copy"; from: Pt; x: number; y: number; ghost: HTMLElement }
  | { kind: "resize"; side: "l" | "r"; from: Pt; x: number; width: number }
  | { kind: "none" };

export class HakoniwaView extends FileView implements ToolbarHost {
  private store: NotebookStore | null = null;
  private storeRefs: ReturnType<NotebookStore["on"]>[] = [];
  private pages = new Map<string, PageView>();

  private viewport!: HTMLElement;
  private stage!: HTMLElement;
  private frame!: HTMLElement;
  private grip!: HTMLElement;
  private pullEl!: HTMLElement;
  private pill!: HTMLButtonElement;
  private toolbar!: Toolbar;

  private mode: ViewMode = "flip";
  private cur = 0;
  private scale = 1;
  private sx = 0;
  private sy = 0;
  private vw = 0;
  private vh = 0;
  private autoFit = true;
  private inset = 0;
  private boxes: PageBox[] = [];
  private lay: Layout = { pages: [], slots: [], width: 0, height: 0 };

  private tool = true;
  private sel: BoxRef | null = null;
  private editing = false;
  private composing = false;
  private afterCompose: (() => void)[] = [];
  private quietBlur = false;
  private textSel: Sel = { start: 0, end: 0 };
  /** カーソルだけのときに選んだ書式。次に打つ文字に使う。 */
  private typing: RunStyle | null = null;

  private pointers = new Map<number, Pointer>();
  private gesture: Gesture = { kind: "none" };
  private raf = 0;
  private wheelSum = 0;
  private wheelAt = 0;
  private lastFlip = 0;
  private lastHandleTap = 0;
  private stateTimer = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: HakoniwaPlugin,
  ) {
    super(leaf);
    this.icon = "notebook-pen";
    // Ctrl+B はObsidian本体が先に受け取るので、ここで登録する
    this.scope = new Scope(this.app.scope);
    this.scope.register(["Mod"], "b", () => {
      if (!this.sel) return;
      this.toggleBold();
      return false;
    });
  }

  getViewType(): string {
    return VIEW_TYPE;
  }
  getDisplayText(): string {
    return this.file?.basename ?? "Hakoniwa";
  }
  canAcceptExtension(ext: string): boolean {
    return ext === "hakoniwa";
  }
  private get win(): Window {
    return this.contentEl.ownerDocument.defaultView ?? window;
  }

  /* ================= 画面の組み立て ================= */

  async onOpen(): Promise<void> {
    await super.onOpen();
    const root = this.contentEl;
    const doc = root.ownerDocument;
    root.replaceChildren();
    root.classList.add("hk-view");
    this.toolbar = new Toolbar(root, this);

    const div = (cls: string, parent: HTMLElement) => {
      const d = doc.createElement("div");
      d.className = cls;
      parent.appendChild(d);
      return d;
    };
    const area = div("hk-area", root);
    this.viewport = div("hk-viewport", area);
    this.viewport.tabIndex = -1;
    // Obsidianの「横スワイプでサイドバーを開く」を、紙の上では止める
    this.viewport.style.touchAction = "none";
    this.viewport.dataset.ignoreSwipe = "true";
    this.stage = div("hk-stage", this.viewport);
    this.frame = div("hk-frame is-hidden", this.viewport);
    for (const h of ["grip", "l", "r"]) {
      const el = div(`hk-handle hk-handle-${h}`, this.frame);
      el.dataset.handle = h;
      if (h === "grip") {
        setIcon(el, "grip-horizontal");
        this.grip = el;
      }
    }
    this.pullEl = div("hk-pull", area);
    this.pill = doc.createElement("button");
    this.pill.type = "button";
    this.pill.className = "hk-pill";
    this.pill.setAttribute("aria-label", "ページへ移動");
    this.pill.addEventListener("click", () => this.askPage());
    area.appendChild(this.pill);

    const v = this.viewport;
    this.registerDomEvent(v, "pointerdown", (e) => this.onDown(e));
    this.registerDomEvent(v, "pointermove", (e) => this.onMove(e));
    this.registerDomEvent(v, "pointerup", (e) => this.onUp(e, false));
    this.registerDomEvent(v, "pointercancel", (e) => this.onUp(e, true));
    // 紙や枠を押したとき、入力欄からカーソルが外れないようにする
    this.registerDomEvent(v, "mousedown", (e) => {
      if (!this.inEditor(e.target)) e.preventDefault();
    });
    v.addEventListener("touchend", (e) => {
      if (!this.inEditor(e.target) && e.cancelable) e.preventDefault();
    });
    v.addEventListener("touchmove", (e) => {
      if (this.gesture.kind !== "none" && e.cancelable) e.preventDefault();
    }, { passive: false });
    this.registerDomEvent(v, "wheel", (e) => this.onWheel(e), { passive: false });
    this.registerDomEvent(v, "contextmenu", (e) => {
      if (!this.inEditor(e.target)) e.preventDefault();
    });
    this.registerDomEvent(v, "dragstart", (e) => e.preventDefault());
    // 文字を打つと、ブラウザが勝手にスクロールすることがある。紙の位置に置きかえる。
    this.registerDomEvent(v, "scroll", () => {
      if (!v.scrollTop && !v.scrollLeft) return;
      this.sx += v.scrollLeft;
      this.sy += v.scrollTop;
      v.scrollTop = 0;
      v.scrollLeft = 0;
      this.paint();
    });
    this.registerDomEvent(root, "scroll", () => {
      root.scrollTop = 0;
      root.scrollLeft = 0;
    });

    this.registerDomEvent(v, "beforeinput", (e) => this.onBeforeInput(e as InputEvent));
    this.registerDomEvent(v, "input", () => this.onInput());
    this.registerDomEvent(v, "compositionstart", () => (this.composing = true));
    this.registerDomEvent(v, "compositionend", () => this.onCompositionEnd());
    this.registerDomEvent(v, "paste", (e) => this.onPaste(e));
    this.registerDomEvent(v, "focusout", () => this.onBlur());
    this.registerDomEvent(doc, "selectionchange", () => this.onSelectionChange());
    this.registerDomEvent(doc, "keydown", (e) => this.onKey(e), { capture: true });
    this.registerDomEvent(doc, "pointerdown", (e) => {
      const t = e.target as HTMLElement | null;
      if (this.toolbar.popoverOpen && !t?.closest(".hk-popover, .hk-color-btn")) this.toolbar.closePop();
    }, { capture: true });
    this.registerDomEvent(doc, "visibilitychange", () => {
      if (doc.visibilityState === "hidden") void this.store?.flush();
    });
    this.registerDomEvent(this.win, "pagehide", () => void this.store?.flush());

    const ro = new ResizeObserver(() => this.onViewportResize());
    ro.observe(this.viewport);
    this.register(() => ro.disconnect());
    const vv = this.win.visualViewport;
    if (vv) {
      const f = () => this.onViewportResize();
      vv.addEventListener("resize", f);
      this.register(() => vv.removeEventListener("resize", f));
    }
  }

  async onClose(): Promise<void> {
    this.win.cancelAnimationFrame(this.raf);
    await super.onClose();
  }

  async onLoadFile(file: TFile): Promise<void> {
    await super.onLoadFile(file);
    let store: NotebookStore;
    try {
      store = await this.plugin.acquire(file);
    } catch (e) {
      this.showFatal(e instanceof Error ? e.message : String(e));
      return;
    }
    if (this.file !== file) {
      await this.plugin.releaseStore(store);
      return;
    }
    this.contentEl.querySelector(".hk-fatal")?.remove();
    this.store = store;
    this.mode = store.notebook.viewMode;
    this.storeRefs = [
      store.on("page", (id: unknown, origin: unknown) => this.onPageChange(id as string, origin)),
      store.on("index", () => this.onIndexChange()),
      store.on("history", () => this.refreshToolbar()),
      store.on("save-state", () => this.refreshToolbar()),
    ];
    const last = this.app.loadLocalStorage(this.memoryKey()) as { page?: string } | null;
    const i = last?.page ? store.indexOf(last.page) : 0;
    this.cur = Math.max(0, i);
    this.autoFit = true;
    this.vw = this.viewport.clientWidth;
    this.vh = this.viewport.clientHeight;
    this.refit();
    this.jumpTo(this.cur);
    this.refreshToolbar();
  }

  async onUnloadFile(file: TFile): Promise<void> {
    this.stopAnim();
    this.endEdit();
    this.sel = null;
    this.cancelGesture();
    const store = this.store;
    this.store = null;
    if (store) {
      this.storeRefs.forEach((r) => store.offref(r));
      this.storeRefs = [];
      await this.plugin.releaseStore(store);
    }
    this.pages.forEach((p) => p.el.remove());
    this.pages.clear();
    this.frame.classList.add("is-hidden");
    await super.onUnloadFile(file);
  }

  private showFatal(message: string): void {
    const d = this.contentEl.ownerDocument.createElement("div");
    d.className = "hk-fatal";
    d.textContent = `このノートは開けません。\n${message}\nファイルはそのまま残してあります。`;
    this.contentEl.appendChild(d);
  }
  private memoryKey(): string {
    return `hakoniwa:${this.store?.notebook.id ?? ""}`;
  }

  /* ================= ページの並びと位置 ================= */

  private refBoxes(): void {
    const s = this.store;
    this.boxes = s
      ? s.notebook.pages.map((p) => {
          const v = this.pages.get(p.id);
          return { w: p.width, h: p.height, extent: Math.max(p.height, v?.extent ?? 0) };
        })
      : [];
    this.lay = computeLayout(this.mode, this.boxes, this.vw, this.vh, this.scale);
  }
  private bounds(): Bounds {
    return scrollBounds(this.mode, this.lay, this.boxes, this.cur, this.vw, this.vh, this.scale, this.inset);
  }
  private clampScroll(): void {
    const b = this.bounds();
    this.sx = clamp(this.sx, b.x0, b.x1);
    this.sy = clamp(this.sy, b.y0, b.y1);
  }

  private refit(): void {
    const p = this.store?.notebook.pages[this.cur];
    if (!p || !this.vw || !this.vh) return;
    this.scale = fitScale(this.mode, p.width, p.height, this.vw, this.vh);
    this.refBoxes();
  }

  private jumpTo(i: number): void {
    this.cur = clamp(i, 0, Math.max(0, this.boxes.length - 1));
    const p = this.lay.pages[this.cur];
    if (!p) return;
    if (this.mode === "flip") this.sx = this.lay.slots[this.cur].left;
    else {
      this.sx = Math.max(0, (this.lay.width - this.vw) / 2);
      this.sy = p.y - PAD;
    }
    this.clampScroll();
    this.paint();
  }

  goTo(i: number, align: "start" | "end" = "start"): void {
    if (!this.lay.pages[i]) return;
    if (this.mode === "flip") {
      this.cur = i;
      const b = this.bounds();
      this.animate(align === "start" ? b.x0 : b.x1, clamp(this.sy, b.y0, b.y1));
    } else {
      const b = this.bounds();
      this.animate(this.sx, clamp(this.lay.pages[i].y - PAD, b.y0, b.y1));
    }
    this.lastFlip = performance.now();
  }

  /** 画面に出すページだけを用意する */
  private syncPages(): void {
    const s = this.store;
    if (!s) return;
    const refs = s.notebook.pages;
    const want = new Set<string>();
    let a = this.cur;
    let b = this.cur;
    if (this.mode === "scroll") {
      const l = this.lay.pages;
      a = l.findIndex((p) => p.y + p.h >= this.sy);
      if (a < 0) a = this.cur;
      b = a;
      while (b + 1 < l.length && l[b + 1].y <= this.sy + this.vh) b++;
    }
    for (let i = Math.max(0, a - 1); i <= Math.min(refs.length - 1, b + 1); i++) want.add(refs[i].id);
    if (this.sel && s.indexOf(this.sel.page) >= 0) want.add(this.sel.page);

    for (const [id, v] of this.pages)
      if (!want.has(id)) {
        v.el.remove();
        this.pages.delete(id);
      }
    for (const id of want) {
      const i = s.indexOf(id);
      const ref = refs[i];
      let v = this.pages.get(id);
      if (!v) {
        v = new PageView(this.stage.ownerDocument, id);
        v.setSize(ref.width, ref.height);
        this.pages.set(id, v);
        this.stage.appendChild(v.el);
        v.render(s.entry(id), null);
        void s.load(id);
      } else v.setSize(ref.width, ref.height);
      // 下にはみ出した文字が、次の紙に隠れないようにする
      v.el.style.zIndex = String(this.sel?.page === id ? refs.length + 1 : refs.length - i);
    }
    s.release(want);
  }

  private paint(): void {
    const s = this.store;
    if (!s || !this.lay.pages.length) return;
    if (this.mode === "scroll") {
      const end = this.bounds().y1;
      this.cur = end > 0 && this.sy >= end - 1 ? this.lay.pages.length - 1 : pageAtMiddle(this.lay, this.sy, this.vh);
    }
    this.syncPages();
    const dpr = this.win.devicePixelRatio || 1;
    const snap = (v: number) => Math.round(v * dpr) / dpr;
    this.stage.style.transform = `translate(${snap(-this.sx)}px, ${snap(-this.sy)}px)`;
    for (const [id, v] of this.pages) {
      const p = this.lay.pages[s.indexOf(id)];
      if (p) v.el.style.transform = `translate(${snap(p.x)}px, ${snap(p.y)}px) scale(${this.scale})`;
    }
    this.placeFrame();
    this.pill.textContent = `${this.cur + 1} / ${s.notebook.pages.length}`;
    this.rememberPage();
  }

  private rememberPage(): void {
    this.win.clearTimeout(this.stateTimer);
    this.stateTimer = this.win.setTimeout(() => {
      const id = this.store?.notebook.pages[this.cur]?.id;
      if (id) this.app.saveLocalStorage(this.memoryKey(), { page: id });
    }, 400);
  }

  private onViewportResize(): void {
    const w = this.viewport.clientWidth;
    const h = this.viewport.clientHeight;
    const rect = this.viewport.getBoundingClientRect();
    const vv = this.win.visualViewport;
    // キーボードが紙に重なっている分（Obsidian側で縮んだ分は含まない）
    const inset = vv && this.editing ? Math.max(0, Math.round(rect.bottom - (vv.offsetTop + vv.height))) : 0;
    if (!w || !h || (w === this.vw && h === this.vh && inset === this.inset)) return;
    const keep = this.cur;
    const wChanged = w !== this.vw;
    const first = !this.vw;
    this.vw = w;
    this.vh = h;
    this.inset = inset;
    if (!this.store) return;
    if (this.autoFit && !this.editing) this.refit();
    else this.refBoxes();
    if (first || wChanged || (this.autoFit && !this.editing)) this.jumpTo(keep);
    else {
      this.clampScroll();
      this.paint();
    }
    if (this.editing) this.showCaret();
  }

  private onIndexChange(): void {
    const s = this.store;
    if (!s) return;
    if (this.sel && s.indexOf(this.sel.page) < 0) this.dropSelection();
    const id = [...this.pages.keys()].find((k) => s.indexOf(k) === this.cur);
    this.refBoxes();
    this.cur = clamp(id ? s.indexOf(id) : this.cur, 0, this.boxes.length - 1);
    this.clampScroll();
    this.paint();
    this.refreshToolbar();
  }

  private onPageChange(id: string, origin: unknown): void {
    const s = this.store;
    const v = this.pages.get(id);
    if (!s || !v) return;
    const editingHere = this.editing && this.sel?.page === id;
    if (origin === this) v.measure();
    else {
      v.render(s.entry(id), null);
      if (this.sel?.page === id && !this.selItem()) this.dropSelection();
      else if (editingHere) this.syncEditable();
    }
    const old = this.lay.height;
    this.refBoxes();
    if (this.gesture.kind === "none" && !this.raf && old !== this.lay.height) this.clampScroll();
    this.paint();
    this.refreshToolbar();
  }

  /* ================= 動き ================= */

  private stopAnim(): void {
    this.win.cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
  private animate(tx: number, ty: number, ms = 240): void {
    this.stopAnim();
    const x0 = this.sx;
    const y0 = this.sy;
    if (Math.abs(tx - x0) < 0.5 && Math.abs(ty - y0) < 0.5) {
      this.sx = tx;
      this.sy = ty;
      this.paint();
      return;
    }
    const t0 = performance.now();
    const step = () => {
      const t = clamp((performance.now() - t0) / ms, 0, 1);
      const k = 1 - (1 - t) ** 3;
      this.sx = x0 + (tx - x0) * k;
      this.sy = y0 + (ty - y0) * k;
      this.raf = t < 1 ? this.win.requestAnimationFrame(step) : 0;
      this.paint();
    };
    this.raf = this.win.requestAnimationFrame(step);
  }
  /** 指を離した後の、なめらかな動き */
  private glide(vx: number, vy: number): void {
    this.stopAnim();
    let last = performance.now();
    const step = () => {
      const now = performance.now();
      const dt = Math.min(40, now - last);
      last = now;
      const k = Math.exp(-dt / 325);
      this.sx += vx * dt;
      this.sy += vy * dt;
      vx *= k;
      vy *= k;
      const b = this.bounds();
      if (this.sx <= b.x0 || this.sx >= b.x1) vx = 0;
      if (this.sy <= b.y0 || this.sy >= b.y1) vy = 0;
      this.clampScroll();
      this.raf = Math.hypot(vx, vy) > 0.03 ? this.win.requestAnimationFrame(step) : 0;
      this.paint();
    };
    this.raf = this.win.requestAnimationFrame(step);
  }
  private settle(): void {
    const b = this.bounds();
    this.animate(clamp(this.sx, b.x0, b.x1), clamp(this.sy, b.y0, b.y1));
  }

  private local(e: { clientX: number; clientY: number }): Pt {
    const r = this.viewport.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  /** 紙の上のある点が、画面の at に来るように拡大する */
  private zoomTo(scale: number, index: number, lx: number, ly: number, at: Pt): void {
    this.scale = clamp(scale, MIN_SCALE, MAX_SCALE);
    this.refBoxes();
    const p = this.lay.pages[index];
    if (!p) return;
    this.sx = p.x + lx * this.scale - at.x;
    this.sy = p.y + ly * this.scale - at.y;
  }
  private pagePoint(at: Pt, index = this.indexAt(at)): { index: number; lx: number; ly: number } {
    const p = this.lay.pages[index];
    return { index, lx: (at.x + this.sx - p.x) / this.scale, ly: (at.y + this.sy - p.y) / this.scale };
  }
  private indexAt(at: Pt): number {
    if (this.mode === "flip") return this.cur;
    const y = at.y + this.sy;
    let best = this.cur;
    let dist = Infinity;
    this.lay.pages.forEach((p, i) => {
      const d = Math.max(p.y - y, y - p.y - p.h, 0);
      if (d < dist) [dist, best] = [d, i];
    });
    return best;
  }
  private zoomBy(f: number, at: Pt): void {
    this.stopAnim();
    const p = this.pagePoint(at);
    this.autoFit = false;
    this.zoomTo(this.scale * f, p.index, p.lx, p.ly, at);
    this.clampScroll();
    this.paint();
  }
  private fitNow(): void {
    this.autoFit = true;
    const keep = this.cur;
    this.refit();
    this.jumpTo(keep);
  }

  /* ================= 指とマウス ================= */

  private inEditor(t: EventTarget | null): boolean {
    if (!this.editing || !(t instanceof (this.win as Window & typeof globalThis).Node)) return false;
    return !!this.selEl()?.contains(t);
  }

  private onDown(e: PointerEvent): void {
    if (!this.store || (e.pointerType === "mouse" && e.button !== 0)) return;
    const native = this.inEditor(e.target);
    const p: Pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, touch: e.pointerType !== "mouse", native };
    if (e.isPrimary && this.pointers.size) {
      this.pointers.clear(); // 取りこぼした指が残っていたら捨てる
      this.cancelGesture();
    }
    if (this.pointers.size >= 2) return;
    this.pointers.set(p.id, p);
    this.stopAnim();

    if (this.pointers.size === 1) {
      if (native) return;
      this.capture(e.pointerId);
      const handle = (e.target as HTMLElement).closest<HTMLElement>("[data-handle]")?.dataset.handle ?? null;
      this.gesture = { kind: "pending", handle, onSelected: !this.editing && !handle && this.hitsSelected(p) };
      return;
    }

    // 2本目の指
    const [a, b] = [...this.pointers.values()];
    this.capture(a.id);
    this.capture(b.id);
    const g = this.gesture;
    const onBox = !this.editing && ((g.kind === "pending" && g.onSelected) || (g.kind === "move" && !this.editing));
    if (onBox) {
      if (g.kind === "move") this.restoreBox();
      this.gesture = { kind: "two", a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } };
    } else {
      this.cancelGesture();
      this.startPinch();
    }
  }
  private capture(id: number): void {
    try {
      this.viewport.setPointerCapture(id);
    } catch {
      /* すでに離れた指 */
    }
  }

  private startPinch(): void {
    const [a, b] = [...this.pointers.values()];
    const mid = this.local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
    const p = this.pagePoint(mid);
    this.gesture = { kind: "pinch", dist: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), scale: this.scale, ...p };
  }

  private onMove(e: PointerEvent): void {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    const g = this.gesture;
    const at = { x: e.clientX, y: e.clientY };
    switch (g.kind) {
      case "pending": {
        const dx = p.x - p.sx;
        const dy = p.y - p.sy;
        if (Math.hypot(dx, dy) < (p.touch ? 8 : 4)) return;
        const from = { x: p.sx, y: p.sy };
        const item = this.selItem();
        if ((g.handle === "grip" || g.onSelected) && item) {
          this.gesture = { kind: "move", from, x: item.x, y: item.y };
          this.moveBox(at);
        } else if ((g.handle === "l" || g.handle === "r") && item) {
          const el = this.selEl() as HTMLElement;
          this.gesture = { kind: "resize", side: g.handle, from, x: item.x, width: el.offsetWidth };
        } else this.startPan(at, Math.abs(dx) > Math.abs(dy));
        return;
      }
      case "pan":
        return this.movePan(g, at);
      case "pinch": {
        if (this.pointers.size < 2) return;
        const [a, b] = [...this.pointers.values()];
        const mid = this.local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
        this.autoFit = false;
        this.zoomTo((g.scale * Math.hypot(a.x - b.x, a.y - b.y)) / g.dist, g.index, g.lx, g.ly, mid);
        this.paint();
        return;
      }
      case "move":
        return this.moveBox(at);
      case "resize":
        return this.resizeBox(g, at);
      case "two":
        return this.decideTwo(g);
      case "copy":
        return this.moveCopy(g);
    }
  }

  private onUp(e: PointerEvent, cancelled: boolean): void {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX || p.x;
    p.y = e.clientY || p.y;
    this.pointers.delete(e.pointerId);
    const g = this.gesture;
    if (cancelled) {
      this.cancelGesture();
      this.settle();
      return;
    }
    switch (g.kind) {
      case "pending":
        this.gesture = { kind: "none" };
        if (g.handle) this.tapHandle(g.handle);
        else this.tap(p);
        return;
      case "pan":
        this.gesture = { kind: "none" };
        return this.endPan(g);
      case "pinch":
        if (this.pointers.size) {
          const rest = [...this.pointers.values()][0];
          rest.sx = rest.x;
          rest.sy = rest.y;
          this.startPan({ x: rest.x, y: rest.y }, false);
        } else this.endPinch();
        return;
      case "move":
        this.gesture = { kind: "none" };
        return this.dropBox(p);
      case "resize":
        this.gesture = { kind: "none" };
        return this.commitResize();
      case "two":
        // 動かさずに離した。何もしない。
        if (!this.pointers.size) this.gesture = { kind: "none" };
        return;
      case "copy":
        if (!this.pointers.size) {
          this.gesture = { kind: "none" };
          this.dropCopy(g);
        }
        return;
    }
  }

  private cancelGesture(): void {
    const g = this.gesture;
    this.gesture = { kind: "none" };
    if (g.kind === "move" || g.kind === "resize") this.restoreBox();
    if (g.kind === "copy") g.ghost.remove();
    this.pullEl.classList.remove("is-shown");
  }

  /* ---------- 紙の移動とページめくり ---------- */

  private startPan(at: Pt, horizontal: boolean): void {
    const b = this.bounds();
    this.gesture = {
      kind: "pan",
      from: at,
      start: { x: this.sx, y: this.sy },
      horizontal,
      atLeft: this.sx <= b.x0 + 1,
      atRight: this.sx >= b.x1 - 1,
      pull: 0,
      trail: [{ t: performance.now(), ...at }],
    };
  }

  private movePan(g: Extract<Gesture, { kind: "pan" }>, at: Pt): void {
    const b = this.bounds();
    const last = this.boxes.length - 1;
    let x = g.start.x - (at.x - g.from.x);
    let y = g.start.y - (at.y - g.from.y);
    // 入力中は、うっかりページが変わらないようにする
    const flips = this.mode === "flip" && g.horizontal && !this.editing;
    if (flips && b.y0 === b.y1) y = b.y0;
    g.pull = 0;
    if (x < b.x0) {
      if (!(flips && g.atLeft && this.cur > 0)) x = b.x0 + rubber(x - b.x0, this.vw);
    } else if (x > b.x1) {
      if (flips && g.atRight && this.cur === last) g.pull = x - b.x1;
      if (!(flips && g.atRight && this.cur < last)) x = b.x1 + rubber(x - b.x1, this.vw);
    }
    if (y < b.y0) y = b.y0 + rubber(y - b.y0, this.vh);
    else if (y > b.y1) {
      if (this.mode === "scroll" && !this.editing) g.pull = y - b.y1;
      y = b.y1 + rubber(y - b.y1, this.vh);
    }
    this.sx = x;
    this.sy = y;
    const now = performance.now();
    g.trail.push({ t: now, ...at });
    while (g.trail.length > 2 && now - g.trail[0].t > 90) g.trail.shift();
    this.paint();
    this.showPull(g.pull);
  }

  private showPull(d: number): void {
    const el = this.pullEl;
    el.classList.toggle("is-shown", d > 24);
    el.classList.toggle("is-ready", d >= PULL_DIST);
    el.classList.toggle("is-side", this.mode === "flip");
    el.textContent = d >= PULL_DIST ? "離すとページを追加" : "さらに引っぱるとページを追加";
  }

  private endPan(g: Extract<Gesture, { kind: "pan" }>): void {
    this.pullEl.classList.remove("is-shown");
    if (g.pull >= PULL_DIST) return this.addPage(this.boxes.length);
    if (this.belowFit()) return this.fitNow();
    const a = g.trail[0];
    const z = g.trail[g.trail.length - 1];
    const dt = z.t - a.t;
    const still = performance.now() - z.t > 80;
    const vx = dt > 0 && !still ? -(z.x - a.x) / dt : 0;
    const vy = dt > 0 && !still ? -(z.y - a.y) / dt : 0;
    const b = this.bounds();
    if (this.mode === "flip" && g.horizontal && !this.editing) {
      const right = this.sx - b.x1;
      const left = b.x0 - this.sx;
      if (g.atRight && right > 8 && this.cur < this.boxes.length - 1 && (right > this.vw * FLIP_DIST || vx > 0.3)) return this.goTo(this.cur + 1, "start");
      if (g.atLeft && left > 8 && this.cur > 0 && (left > this.vw * FLIP_DIST || vx < -0.3)) return this.goTo(this.cur - 1, "end");
    }
    const out = this.sx < b.x0 || this.sx > b.x1 || this.sy < b.y0 || this.sy > b.y1;
    if (out || Math.hypot(vx, vy) < 0.05) this.settle();
    else this.glide(vx, vy);
  }

  private endPinch(): void {
    this.gesture = { kind: "none" };
    if (this.belowFit()) this.fitNow();
    else this.settle();
  }
  /** 横めくりでは、画面ぴったりより小さくしない */
  private belowFit(): boolean {
    const p = this.store?.notebook.pages[this.cur];
    return this.mode === "flip" && !this.editing && !!p && this.scale < fitScale("flip", p.width, p.height, this.vw, this.vh) - 0.001;
  }

  private onWheel(e: WheelEvent): void {
    if (!this.store) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) return this.zoomBy(Math.exp(-clamp(e.deltaY, -60, 60) * 0.008), this.local(e));
    const unit = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? this.vh : 1;
    let dx = e.deltaX * unit;
    let dy = e.deltaY * unit;
    if (e.shiftKey && !dx) [dx, dy] = [dy, 0];
    if (this.raf && this.mode === "flip") return;
    this.stopAnim();
    const b = this.bounds();
    const x = clamp(this.sx + dx, b.x0, b.x1);
    const y = clamp(this.sy + dy, b.y0, b.y1);
    if (this.mode === "flip" && !this.editing && x === this.sx && y === this.sy) {
      // もう動けないので、ページをめくる
      const now = performance.now();
      if (now - this.wheelAt > 250) this.wheelSum = 0;
      this.wheelAt = now;
      this.wheelSum += Math.abs(dx) > Math.abs(dy) ? dx : dy;
      if (Math.abs(this.wheelSum) > 60 && now - this.lastFlip > 450) {
        const d = Math.sign(this.wheelSum);
        this.wheelSum = 0;
        this.flipBy(d);
      }
      return;
    }
    this.sx = x;
    this.sy = y;
    this.paint();
  }

  private flipBy(d: number): void {
    const i = this.cur + d;
    if (i < 0 || i >= this.boxes.length) return;
    this.dropSelection();
    if (this.mode === "flip") this.sy = d > 0 ? 0 : this.sy;
    this.goTo(i, d > 0 ? "start" : "end");
  }

  /* ---------- タップ ---------- */

  private hitRect(el: HTMLElement): { l: number; t: number; r: number; b: number } {
    const r = el.getBoundingClientRect();
    const px = Math.max(HIT_PAD, (MIN_HIT - r.width) / 2);
    const py = Math.max(HIT_PAD, (MIN_HIT - r.height) / 2);
    return { l: r.left - px, t: r.top - py, r: r.right + px, b: r.bottom + py };
  }
  private hitsSelected(p: Pt): boolean {
    const el = this.selEl();
    if (!el) return false;
    const h = this.hitRect(el);
    return p.x >= h.l && p.x <= h.r && p.y >= h.t && p.y <= h.b;
  }
  private hitTest(p: Pt): BoxRef | null {
    let best: { ref: BoxRef; d: number } | null = null;
    for (const v of this.pages.values())
      for (const [id, el] of v.boxes) {
        const h = this.hitRect(el);
        if (p.x < h.l || p.x > h.r || p.y < h.t || p.y > h.b) continue;
        const r = el.getBoundingClientRect();
        const d = Math.hypot(Math.max(r.left - p.x, 0, p.x - r.right), Math.max(r.top - p.y, 0, p.y - r.bottom));
        // 同じ近さなら、上に重なっている箱を選ぶ
        if (!best || d <= best.d) best = { ref: { page: v.id, item: id }, d };
      }
    return best?.ref ?? null;
  }

  /** 選択中なら1回、未選択なら「選択 → もう1回」で入力に入る */
  private tap(p: Pt): void {
    const hit = this.hitTest(p);
    const same = !!hit && hit.item === this.sel?.item;
    if (this.editing) {
      if (same) return this.placeCaret(p);
      this.endEdit();
      this.select(hit);
      return;
    }
    if (this.sel) {
      if (same || (!hit && this.hitsSelected(p))) this.startEdit(p);
      else this.select(hit);
      return;
    }
    if (hit) this.select(hit);
    else if (this.tool) this.createBox(p);
  }

  private tapHandle(h: string): void {
    if (h === "grip") return;
    const now = performance.now();
    if (now - this.lastHandleTap < 400) {
      this.lastHandleTap = 0;
      this.autoWidth();
    } else this.lastHandleTap = now;
  }

  private createBox(p: Pt): void {
    const s = this.store;
    if (!s) return;
    const at = this.pagePoint(this.local({ clientX: p.x, clientY: p.y }));
    const ref = s.notebook.pages[at.index];
    const data = ref && s.entry(ref.id)?.data;
    if (!data || at.lx < 0 || at.ly < 0 || at.lx > ref.width || at.ly > ref.height) return;
    const d = this.plugin.settings;
    let x = at.lx;
    if (ref.width - EDGE - x < MIN_AUTO_WIDTH) x = Math.max(EDGE, ref.width - EDGE - MIN_AUTO_WIDTH);
    const item: TextItem = {
      type: "text",
      id: newId("t"),
      x: round2(x),
      y: round2(Math.max(0, at.ly - d.lineHeight / 2)),
      width: round2(ref.width - EDGE - x),
      widthMode: "auto",
      font: d.font,
      fontSize: d.fontSize,
      lineHeight: d.lineHeight,
      color: d.color,
      runs: [],
    };
    s.transact([ref.id], () => data.items.push(item), `edit:${item.id}`);
    this.select({ page: ref.id, item: item.id });
    this.startEdit(null);
  }

  /* ================= 箱の選択と入力 ================= */

  private selItem(): TextItem | null {
    if (!this.sel) return null;
    const it = this.store?.entry(this.sel.page)?.data?.items.find((i) => (i as TextItem).id === this.sel?.item);
    return it && isText(it) ? it : null;
  }
  private selEl(): HTMLElement | null {
    return this.sel ? (this.pages.get(this.sel.page)?.boxes.get(this.sel.item) ?? null) : null;
  }

  private select(ref: BoxRef | null): void {
    this.selEl()?.classList.remove("is-selected");
    this.sel = ref;
    this.selEl()?.classList.add("is-selected");
    this.paint();
    this.refreshToolbar();
  }
  private dropSelection(): void {
    this.endEdit();
    if (this.sel) this.select(null);
  }

  private syncEditable(): void {
    const el = this.selEl();
    if (!el) return;
    el.classList.add("is-editing");
    if (!el.isContentEditable) {
      el.setAttribute("contenteditable", "true");
      el.spellcheck = false;
    }
  }

  private startEdit(p: Pt | null): void {
    const el = this.selEl();
    const item = this.selItem();
    if (!el || !item || !this.store || !this.sel) return;
    this.editing = true;
    this.typing = null;
    this.store.lock(this.sel.page);
    this.syncEditable();
    el.focus({ preventScroll: true });
    if (p) this.placeCaret(p);
    else this.setSel({ start: runsText(item.runs).length, end: runsText(item.runs).length });
    this.placeFrame();
    this.refreshToolbar();
    this.showCaret();
  }

  private placeCaret(p: Pt): void {
    const el = this.selEl();
    if (!el) return;
    el.focus({ preventScroll: true });
    const len = this.textLength();
    this.setSel(caretAtPoint(el, p.x, p.y) ?? { start: len, end: len });
    this.refreshToolbar();
  }
  private textLength(): number {
    const it = this.selItem();
    return it ? runsText(it.runs).length : 0;
  }
  private setSel(s: Sel): void {
    const el = this.selEl();
    if (!el) return;
    const len = this.textLength();
    this.textSel = { start: clamp(s.start, 0, len), end: clamp(s.end, 0, len) };
    setSelection(el, this.textSel);
  }

  /** 今のカーソル位置を読み取る（変換の直後は、まだ通知が来ていないことがある） */
  private pullSel(): void {
    const el = this.selEl();
    if (!this.editing || !el || el.ownerDocument.activeElement !== el) return;
    this.textSel = getSelection(el, this.textLength()) ?? this.textSel;
  }

  private endEdit(): void {
    if (!this.editing) return;
    const el = this.selEl();
    const item = this.selItem();
    const s = this.store;
    const page = this.sel?.page;
    this.quietBlur = true;
    el?.blur(); // 変換中の文字はここで確定する
    this.quietBlur = false;
    if (this.composing) this.onCompositionEnd();
    this.editing = false;
    this.typing = null;
    this.inset = 0;
    if (el) {
      if (item && s && page) this.readBack(el, item, page);
      el.removeAttribute("contenteditable");
      el.classList.remove("is-editing");
    }
    if (s && page) {
      const data = s.entry(page)?.data;
      if (item && data && runsText(item.runs).trim() === "") {
        // 何も打たなかった箱は消す
        s.transact([page], () => (data.items = data.items.filter((i) => i !== item)), `edit:${item.id}`);
      } else if (item && el) renderRuns(el, item);
      s.breakGroup();
      s.unlock(page);
    }
    if (this.sel && !this.selItem()) this.sel = null;
    this.win.getSelection()?.removeAllRanges();
    this.paint();
    this.refreshToolbar();
  }

  /** 入力欄の中身をデータに写す */
  private readBack(el: HTMLElement, item: TextItem, page: string): void {
    const runs = readRuns(el, item);
    this.store?.transact([page], () => (item.runs = runs), `edit:${item.id}`, this);
  }

  private onInput(): void {
    const el = this.selEl();
    const item = this.selItem();
    if (!this.editing || !el || !item || !this.sel) return;
    this.typing = null;
    this.readBack(el, item, this.sel.page);
    if (!this.composing && !el.firstChild) renderRuns(el, item);
    this.showCaret();
  }

  private onCompositionEnd(): void {
    this.composing = false;
    this.onInput();
    const el = this.selEl();
    if (el && this.editing && hasForeign(el)) {
      // ブラウザが自分で作った書式を、こちらの形に直す
      this.pullSel();
      this.redrawSelected();
    }
    const jobs = this.afterCompose;
    this.afterCompose = [];
    jobs.forEach((f) => f());
  }
  /** 日本語の変換中なら、確定させてから実行する */
  private settled(fn: () => void): void {
    if (!this.composing) return fn();
    this.afterCompose.push(fn);
    const el = this.selEl();
    this.quietBlur = true;
    el?.blur();
    el?.focus({ preventScroll: true });
    this.quietBlur = false;
    if (this.composing) this.onCompositionEnd();
  }

  private onBeforeInput(e: InputEvent): void {
    if (!this.editing || !this.inEditor(e.target)) return;
    const t = e.inputType;
    // 変換中の文字はブラウザに任せる
    if (this.composing || e.isComposing || !e.cancelable) return;
    if (t === "insertParagraph" || t === "insertLineBreak") {
      e.preventDefault();
      this.insertText("\n");
    } else if (t === "insertText" && e.data && !this.win.getSelection()?.isCollapsed) {
      // 選択した文字の上から打ったとき。ブラウザに任せると書式が崩れる。
      e.preventDefault();
      this.insertText(e.data);
    } else if (t === "insertReplacementText") {
      const text = e.data ?? e.dataTransfer?.getData("text/plain");
      const range = this.targetSel(e);
      if (!text || !range) return;
      e.preventDefault();
      this.insertText(text, range);
    } else if (t.startsWith("delete") && t !== "deleteByDrag" && t !== "deleteCompositionText") {
      e.preventDefault();
      this.deleteText(e);
    } else if (t === "historyUndo" || t === "historyRedo") {
      e.preventDefault();
      this.undo(t === "historyRedo");
    } else if (t === "formatBold") {
      e.preventDefault();
      this.toggleBold();
    } else if (t.startsWith("format") || t === "insertFromDrop" || t === "deleteByDrag" || t === "insertFromPaste") {
      e.preventDefault();
    }
  }
  private onPaste(e: ClipboardEvent): void {
    if (!this.editing) return;
    e.preventDefault();
    e.stopPropagation();
    const text = e.clipboardData?.getData("text/plain").replace(/\r\n?/g, "\n");
    if (text) this.insertText(text);
  }

  private targetSel(e: InputEvent): Sel | null {
    const el = this.selEl();
    const r = e.getTargetRanges?.()[0];
    if (!el || !r || !el.contains(r.startContainer) || !el.contains(r.endContainer)) return null;
    const len = this.textLength();
    return { start: Math.min(pointToOffset(el, r.startContainer, r.startOffset), len), end: Math.min(pointToOffset(el, r.endContainer, r.endOffset), len) };
  }

  /** 文字を消す。見えない文字や改行のところでも、必ず1回で1文字消えるようにする。 */
  private deleteText(e: InputEvent): void {
    const el = this.selEl();
    const item = this.selItem();
    if (!el || !item || !this.sel || !this.store) return;
    const text = runsText(item.runs);
    let s = getSelection(el, text.length) ?? this.textSel;
    if (s.start === s.end) {
      const t = e.inputType;
      const forward = t.includes("Forward");
      const wide = t !== "deleteContentBackward" && t !== "deleteContentForward" ? this.targetSel(e) : null;
      if (wide && wide.end > wide.start) s = wide;
      else if (forward) s = { start: s.start, end: s.start + (firstChar(text.slice(s.start))?.length ?? 0) };
      else s = { start: s.start - (lastChar(text.slice(0, s.start))?.length ?? 0), end: s.start };
    }
    this.typing = null;
    if (s.start === s.end) return;
    const { start, end } = s;
    this.store.transact([this.sel.page], () => (item.runs = replaceRange(item.runs, start, end, "", {})), `edit:${item.id}`, this);
    this.textSel = { start, end: start };
    this.redrawSelected();
    this.showCaret();
  }

  private insertText(text: string, range?: Sel): void {
    const el = this.selEl();
    const item = this.selItem();
    if (!el || !item || !this.sel || !this.store) return;
    const s = range ?? getSelection(el, this.textLength()) ?? this.textSel;
    const style = this.typing ?? rangeStyle(item.runs, s.start, s.end).style;
    this.store.transact([this.sel.page], () => (item.runs = replaceRange(item.runs, s.start, s.end, text, style)), `edit:${item.id}`, this);
    const at = s.start + text.length;
    // 改行した後も、同じ書式で打ち続けられるようにする
    const holder = renderRuns(el, item, { offset: at, style });
    this.textSel = { start: at, end: at };
    if (holder) setCaretIn(holder);
    this.pages.get(this.sel.page)?.measure();
    this.refBoxes();
    this.showCaret();
    this.refreshToolbar();
  }

  private onSelectionChange(): void {
    const el = this.selEl();
    if (!this.editing || !el || this.composing) return;
    if (el.ownerDocument.activeElement !== el) return;
    const s = getSelection(el, this.textLength());
    if (!s) return;
    if (this.typing && (s.start !== this.textSel.start || s.end !== this.textSel.end)) this.typing = null;
    this.textSel = s;
    this.refreshToolbar();
  }

  private onBlur(): void {
    if (!this.editing || this.quietBlur) return;
    this.win.setTimeout(() => {
      if (!this.editing || this.quietBlur) return;
      const doc = this.contentEl.ownerDocument;
      const a = doc.activeElement;
      // ツールバーの数字を直しているときや、別のアプリに切りかえたときは続ける
      if (a === this.selEl() || !doc.hasFocus() || (a && this.toolbar.el.contains(a))) return;
      this.endEdit();
    }, 60);
  }

  refocus(): void {
    if (!this.editing) return;
    this.selEl()?.focus({ preventScroll: true });
    this.setSel(this.textSel);
  }

  /** カーソルがキーボードや画面の外に隠れないように、紙を動かす */
  private showCaret(): void {
    const el = this.selEl();
    if (!this.editing || !el || this.gesture.kind !== "none") return;
    this.refBoxes();
    const r = caretRect(el) ?? el.getBoundingClientRect();
    const v = this.viewport.getBoundingClientRect();
    const top = v.top + 12;
    const bottom = v.bottom - this.inset - 28;
    const left = v.left + 12;
    const right = v.right - 12;
    if (r.bottom > bottom) this.sy += Math.min(r.bottom - bottom, r.top - top);
    else if (r.top < top) this.sy -= top - r.top;
    if (r.left > right) this.sx += r.left - right;
    else if (r.left < left) this.sx -= left - r.left;
    this.clampScroll();
    this.paint();
  }

  /* ================= 書式 ================= */

  private wholeText(): boolean {
    return this.textSel.start === 0 && this.textSel.end === this.textLength();
  }

  applyStyle(patch: StylePatch): void {
    this.settled(() => this.applyStyleNow(patch));
  }
  private applyStyleNow(patch: StylePatch): void {
    const item = this.selItem();
    const el = this.selEl();
    if (!item || !el || !this.sel || !this.store) return;
    this.pullSel();
    const len = this.textLength();
    const { start, end } = this.textSel;

    if (this.editing && start === end && len > 0) {
      // カーソルだけのとき：次に打つ文字から変える
      const style = patchStyle(this.typing ?? rangeStyle(item.runs, start, start).style, patch);
      this.typing = style;
      const focused = el.ownerDocument.activeElement === el;
      const holder = renderRuns(el, item, { offset: start, style });
      if (holder && focused) setCaretIn(holder);
      this.refreshToolbar();
      return;
    }

    const whole = !this.editing || len === 0 || this.wholeText();
    this.store.breakGroup();
    this.store.transact(
      [this.sel.page],
      () => {
        if (!whole) {
          item.runs = applyStyle(item.runs, start, end, patch);
          return;
        }
        const rest: StylePatch = { ...patch };
        if (patch.color) {
          item.color = patch.color;
          rest.color = null;
        }
        if (patch.size) {
          item.fontSize = patch.size;
          rest.size = null;
        }
        item.runs = applyStyle(item.runs, 0, len, rest);
      },
      len === 0 ? `edit:${item.id}` : null,
      this,
    );
    if (this.editing && len === 0 && (patch.bold !== undefined || patch.bg !== undefined)) this.typing = patchStyle(this.typing ?? {}, { bold: patch.bold, bg: patch.bg });
    this.redrawSelected();
  }

  applyBox(patch: { lineHeight?: number; font?: FontKey }): void {
    this.settled(() => {
      const item = this.selItem();
      if (!item || !this.sel || !this.store) return;
      this.store.transact([this.sel.page], () => Object.assign(item, patch), `box:${item.id}`, this);
      this.redrawSelected();
    });
  }

  /** 書式を変えた後に描き直し、文字の選択を元に戻す */
  private redrawSelected(): void {
    const item = this.selItem();
    const el = this.selEl();
    const v = this.sel && this.pages.get(this.sel.page);
    if (!item || !el || !v) return;
    const focused = this.editing && el.ownerDocument.activeElement === el;
    v.styleBox(el, item);
    const holder = renderRuns(el, item, this.editing && this.typing ? { offset: this.textSel.start, style: this.typing } : undefined);
    if (focused) holder ? setCaretIn(holder) : this.setSel(this.textSel);
    v.measure();
    this.refBoxes();
    this.paint();
    this.refreshToolbar();
  }

  private toggleBold(): void {
    this.applyStyle({ bold: this.format()?.bold ? null : true });
  }

  private format(): Format | null {
    const item = this.selItem();
    if (!item) return null;
    const len = this.textLength();
    const s = this.editing ? this.textSel : { start: 0, end: len };
    const { style, mixed } = rangeStyle(item.runs, s.start, s.end);
    const st = this.editing && this.typing ? this.typing : style;
    return {
      color: st.color ?? item.color,
      bg: st.bg ?? null,
      bold: !!st.bold && !mixed.has("bold"),
      size: st.size ?? item.fontSize,
      sizeMixed: mixed.has("size"),
      lineHeight: item.lineHeight,
      tight: item.lineHeight < maxFontSize(item),
      font: item.font,
    };
  }

  private refreshToolbar(): void {
    const s = this.store;
    if (!s) return;
    this.toolbar.update({
      format: this.format(),
      tool: this.tool,
      mode: this.mode,
      canUndo: s.canUndo,
      canRedo: s.canRedo,
      save: s.state,
    });
    this.viewport.classList.toggle("is-text-tool", this.tool);
  }

  /* ================= 箱の移動・コピー・幅 ================= */

  private placeFrame(): void {
    const el = this.selEl();
    const f = this.frame;
    f.classList.toggle("is-hidden", !el);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const v = this.viewport.getBoundingClientRect();
    const x = r.left - v.left;
    const y = r.top - v.top;
    f.style.transform = `translate(${x - 4}px, ${y - 4}px)`;
    f.style.width = `${r.width + 8}px`;
    f.style.height = `${r.height + 8}px`;
    f.classList.toggle("is-editing", this.editing);
    // つまみは、ふだんは箱の上。入らないときは箱の下、それも無理なら画面の上の端に出す。
    const gx = clamp(x + r.width / 2, Math.min(40, this.vw / 2), Math.max(this.vw - 40, this.vw / 2));
    const below = y + r.height + 4;
    const gy = y >= 40 ? y - 40 : below <= this.vh - this.inset - 40 ? below : 4;
    this.grip.style.left = `${gx - x + 4}px`;
    this.grip.style.top = `${gy - y + 4}px`;
  }

  private moveBox(at: Pt): void {
    const g = this.gesture;
    const el = this.selEl();
    if (g.kind !== "move" || !el) return;
    el.style.left = `${g.x + (at.x - g.from.x) / this.scale}px`;
    el.style.top = `${g.y + (at.y - g.from.y) / this.scale}px`;
    this.placeFrame();
  }
  /** 動かしかけた箱を、データの位置に戻す */
  private restoreBox(): void {
    const el = this.selEl();
    const item = this.selItem();
    if (el && item && this.sel) this.pages.get(this.sel.page)?.styleBox(el, item);
    this.placeFrame();
  }

  /** 箱がどのページのどこに置かれたか */
  private dropTarget(el: HTMLElement, from: string): { page: string; x: number; y: number } | null {
    const s = this.store;
    if (!s) return null;
    const r = el.getBoundingClientRect();
    const v = this.viewport.getBoundingClientRect();
    let index = s.indexOf(from);
    if (this.mode === "scroll" && !this.editing) {
      // 箱の上の端が別の紙にあれば、そのページの箱にする
      const at = this.indexAt({ x: r.left - v.left, y: r.top - v.top + Math.min(r.height, 20) / 2 });
      if (s.entry(s.notebook.pages[at]?.id)?.data) index = at;
    }
    const p = this.lay.pages[index];
    const ref = s.notebook.pages[index];
    if (!p || !ref) return null;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    // 紙の外に出て、見つからなくなるのを防ぐ
    return {
      page: ref.id,
      x: round2(clamp((r.left - v.left + this.sx - p.x) / this.scale, 24 - w, ref.width - 24)),
      y: round2(clamp((r.top - v.top + this.sy - p.y) / this.scale, 16 - h, ref.height - 16)),
    };
  }

  private dropBox(_p: Pt): void {
    const el = this.selEl();
    const item = this.selItem();
    const s = this.store;
    if (!el || !item || !this.sel || !s) return;
    const from = this.sel.page;
    const t = this.dropTarget(el, from);
    if (!t) return this.restoreBox();
    s.breakGroup();
    if (t.page === from) {
      s.transact([from], () => {
        item.x = t.x;
        item.y = t.y;
      }, null, this);
      s.breakGroup();
      this.restoreBox();
    } else this.moveToPage(item, t.page, t.x, t.y);
  }

  private moveToPage(item: TextItem, to: string, x: number, y: number): void {
    const s = this.store;
    if (!s || !this.sel) return;
    const from = this.sel.page;
    const a = s.entry(from)?.data;
    const b = s.entry(to)?.data;
    if (!a || !b) return;
    this.select(null);
    const moved: TextItem = { ...item, x, y };
    s.transact([from, to], () => {
      a.items = a.items.filter((i) => i !== item);
      b.items.push(moved);
    });
    this.select({ page: to, item: moved.id });
  }

  private async sendToNeighbor(d: 1 | -1): Promise<void> {
    const s = this.store;
    this.endEdit();
    const item = this.selItem();
    if (!s || !item || !this.sel) return;
    const ref = s.notebook.pages[s.indexOf(this.sel.page) + d];
    if (!ref) return;
    await s.load(ref.id);
    if (!s.entry(ref.id)?.data || !this.selItem()) {
      new Notice("そのページを開けないので、移せませんでした。");
      return;
    }
    const y = item.y > ref.height - 16 ? EDGE : item.y;
    this.moveToPage(item, ref.id, clamp(item.x, 0, ref.width - 24), y);
    const i = s.indexOf(ref.id);
    if (this.mode === "flip") this.goTo(i);
  }

  /** 2本の指が逆向きなら拡大、そうでなければコピー */
  private decideTwo(g: Extract<Gesture, { kind: "two" }>): void {
    if (this.pointers.size < 2) return;
    const [a, b] = [...this.pointers.values()];
    const va = { x: a.x - g.a.x, y: a.y - g.a.y };
    const vb = { x: b.x - g.b.x, y: b.y - g.b.y };
    const la = Math.hypot(va.x, va.y);
    const lb = Math.hypot(vb.x, vb.y);
    if (Math.max(la, lb) < 12) return;
    if (la > 4 && lb > 4 && va.x * vb.x + va.y * vb.y < 0) return this.startPinch();
    const el = this.selEl();
    const item = this.selItem();
    if (!el || !item) return;
    const ghost = el.cloneNode(true) as HTMLElement;
    ghost.classList.add("hk-ghost");
    el.parentElement?.appendChild(ghost);
    const from = { x: (g.a.x + g.b.x) / 2, y: (g.a.y + g.b.y) / 2 };
    this.gesture = { kind: "copy", from, x: item.x, y: item.y, ghost };
    this.moveCopy(this.gesture);
  }
  private moveCopy(g: Extract<Gesture, { kind: "copy" }>): void {
    if (this.pointers.size < 2) return; // 1本離した後は、その場所で待つ
    const [a, b] = [...this.pointers.values()];
    // 片方の指だけ動かしたときも、その分ちゃんと動くように、大きく動いた方に合わせる
    const m = [a, b].map((p) => ({ x: p.x - p.sx, y: p.y - p.sy }));
    const d = Math.hypot(m[0].x, m[0].y) > Math.hypot(m[1].x, m[1].y) ? m[0] : m[1];
    g.ghost.style.left = `${g.x + d.x / this.scale}px`;
    g.ghost.style.top = `${g.y + d.y / this.scale}px`;
  }
  private dropCopy(g: Extract<Gesture, { kind: "copy" }>): void {
    const item = this.selItem();
    const t = this.sel && this.dropTarget(g.ghost, this.sel.page);
    g.ghost.remove();
    if (item && t) this.addCopy(item, t.page, t.x, t.y);
  }
  private addCopy(item: TextItem, page: string, x: number, y: number): void {
    const data = this.store?.entry(page)?.data;
    if (!data || !this.store) return;
    const copy = JSON.parse(JSON.stringify(item)) as TextItem;
    copy.id = newId("t");
    copy.x = x;
    copy.y = y;
    this.store.breakGroup();
    this.store.transact([page], () => data.items.push(copy as Item));
    this.select({ page, item: copy.id });
  }

  duplicate(): void {
    this.endEdit();
    const item = this.selItem();
    const ref = this.sel && this.store?.notebook.pages.find((p) => p.id === this.sel?.page);
    if (item && ref) this.addCopy(item, ref.id, Math.min(item.x + 14, ref.width - 24), Math.min(item.y + 14, ref.height - 16));
  }

  removeSelected(): void {
    this.endEdit();
    const item = this.selItem();
    const page = this.sel?.page;
    const data = page ? this.store?.entry(page)?.data : null;
    if (!item || !page || !data || !this.store) return;
    this.select(null);
    this.store.breakGroup();
    this.store.transact([page], () => (data.items = data.items.filter((i) => i !== item)));
  }

  private resizeBox(g: Extract<Gesture, { kind: "resize" }>, at: Pt): void {
    const el = this.selEl();
    const item = this.selItem();
    if (!el || !item) return;
    const d = (at.x - g.from.x) / this.scale;
    const min = Math.max(24, item.fontSize * 1.5);
    const w = Math.max(min, g.width + (g.side === "r" ? d : -d));
    el.style.width = `${w}px`;
    el.style.maxWidth = "none";
    if (g.side === "l") el.style.left = `${g.x + g.width - w}px`;
    this.placeFrame();
  }
  private commitResize(): void {
    const el = this.selEl();
    const item = this.selItem();
    if (!el || !item || !this.sel) return;
    const width = round2(parseFloat(el.style.width) || el.offsetWidth);
    const x = round2(parseFloat(el.style.left));
    this.store?.transact([this.sel.page], () => Object.assign(item, { width, x, widthMode: "fixed" }), null, this);
    this.redrawSelected();
  }
  private autoWidth(): void {
    const item = this.selItem();
    const ref = this.sel && this.store?.notebook.pages.find((p) => p.id === this.sel?.page);
    if (!item || !ref) return;
    const width = round2(Math.max(MIN_AUTO_WIDTH, ref.width - EDGE - item.x));
    this.store?.transact([ref.id], () => Object.assign(item, { width, widthMode: "auto" }), null, this);
    this.redrawSelected();
  }

  /* ================= ボタンとキー ================= */

  undo(redo = false): void {
    this.settled(() => void this.undoNow(redo));
  }
  private async undoNow(redo: boolean): Promise<void> {
    const s = this.store;
    if (!s) return;
    this.typing = null;
    const id = await s.undo(redo);
    if (!id || this.store !== s) return;
    const item = this.selItem();
    if (this.editing && item) {
      const len = runsText(item.runs).length;
      this.selEl()?.focus({ preventScroll: true });
      this.setSel({ start: len, end: len });
      this.showCaret();
    }
    const i = s.indexOf(id);
    const seen = this.mode === "flip" ? i === this.cur : this.pages.has(id);
    if (i >= 0 && !seen) this.goTo(i);
    this.refreshToolbar();
  }

  toggleTool(): void {
    this.tool = !this.tool;
    this.dropSelection();
    this.refreshToolbar();
  }

  toggleMode(): void {
    const s = this.store;
    if (!s) return;
    this.stopAnim();
    this.dropSelection();
    const keep = this.cur;
    this.mode = this.mode === "flip" ? "scroll" : "flip";
    s.setViewMode(this.mode);
    this.refBoxes();
    this.jumpTo(keep);
    this.refreshToolbar();
  }

  addPage(at = this.cur + 1): void {
    const s = this.store;
    if (!s) return;
    this.dropSelection();
    const prev = s.notebook.pages[clamp(at - 1, 0, s.notebook.pages.length - 1)];
    s.addPage(at, { width: prev.width, height: prev.height });
    this.refBoxes();
    this.goTo(at);
  }

  private askPage(): void {
    const s = this.store;
    if (!s) return;
    this.dropSelection();
    new GoToPageModal(this.app, s.notebook.pages.length, this.cur, (i) => this.jumpTo(i)).open();
  }

  pageMenu(e: MouseEvent): void {
    const s = this.store;
    const ref = s?.notebook.pages[this.cur];
    if (!s || !ref) return;
    const m = new Menu();
    m.addItem((i) => i.setTitle("画面に合わせる").setIcon("maximize").onClick(() => this.fitNow()));
    m.addItem((i) => i.setTitle("ページへ移動…").setIcon("arrow-right-to-line").onClick(() => this.askPage()));
    m.addSeparator();
    m.addItem((i) => i.setTitle("前にページを追加").setIcon("arrow-up-to-line").onClick(() => this.addPage(this.cur)));
    for (const k of Object.keys(PAGE_SIZES) as SizeKey[]) {
      const { label, size } = PAGE_SIZES[k];
      const on = size.width === ref.width && size.height === ref.height;
      m.addItem((i) =>
        i
          .setTitle(`このページを ${label} にする`)
          .setChecked(on)
          .onClick(() => {
            s.setPageSize(ref.id, size);
            if (this.autoFit) this.fitNow();
          }),
      );
    }
    m.addSeparator();
    const lost = s.orphans().length;
    if (lost)
      m.addItem((i) =>
        i
          .setTitle(`一覧にないページを最後に戻す（${lost}）`)
          .setIcon("history")
          .onClick(async () => {
            const n = await s.restoreOrphans();
            new Notice(`${n}ページを最後に戻しました。`);
          }),
      );
    m.addItem((i) =>
      i
        .setTitle("このページを削除…")
        .setIcon("trash-2")
        .setWarning(true)
        .onClick(() => {
          new ConfirmModal(this.app, "ページを削除", `${this.cur + 1}ページ目を削除します。「元に戻す」では戻せません。`, "削除する", () => {
            this.dropSelection();
            void s.deletePage(ref.id);
          }).open();
        }),
    );
    m.showAtMouseEvent(e);
  }

  boxMenu(e: MouseEvent): void {
    const s = this.store;
    if (!s || !this.sel) return;
    const i = s.indexOf(this.sel.page);
    const m = new Menu();
    m.addItem((x) => x.setTitle("幅を自動に戻す").setIcon("move-horizontal").onClick(() => this.autoWidth()));
    if (i + 1 < s.notebook.pages.length) m.addItem((x) => x.setTitle("次のページへ移す").setIcon("arrow-right").onClick(() => void this.sendToNeighbor(1)));
    if (i > 0) m.addItem((x) => x.setTitle("前のページへ移す").setIcon("arrow-left").onClick(() => void this.sendToNeighbor(-1)));
    m.showAtMouseEvent(e);
  }

  private onKey(e: KeyboardEvent): void {
    if (this.app.workspace.getActiveViewOfType(HakoniwaView) !== this || !this.store) return;
    const t = e.target as HTMLElement;
    const doc = this.contentEl.ownerDocument;
    if (doc.querySelector(".modal-container, .menu, .suggestion-container")) return;
    if (!this.contentEl.contains(t) && t !== doc.body) return;
    if (t.closest?.("input, select")) return;
    if (e.isComposing || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    let used = true;
    if (mod && !e.altKey && key === "z") this.undo(e.shiftKey);
    else if (mod && !e.altKey && !e.shiftKey && key === "y") this.undo(true);
    else if (e.key === "Escape" && this.toolbar.popoverOpen) this.toolbar.closePop();
    else if (e.key === "Escape" && this.editing) this.endEdit();
    else if (e.key === "Escape" && this.sel) this.select(null);
    else if (this.editing) used = false;
    else if (e.key === "PageDown") this.flipBy(1);
    else if (e.key === "PageUp") this.flipBy(-1);
    else if (this.sel && (e.key === "Delete" || e.key === "Backspace")) this.removeSelected();
    else if (this.sel && e.key === "Enter" && !mod) this.startEdit(null);
    else if (!this.sel && !mod && this.mode === "flip" && e.key === "ArrowRight") this.flipBy(1);
    else if (!this.sel && !mod && this.mode === "flip" && e.key === "ArrowLeft") this.flipBy(-1);
    else used = false;
    if (used) {
      e.preventDefault();
      e.stopPropagation();
    }
  }
}
