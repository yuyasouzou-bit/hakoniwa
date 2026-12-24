import type { TextItem } from "./model";
import { FONTS, isText } from "./model";
import type { PageEntry } from "./store";
import { renderRuns } from "./richtext";

/** 紙1枚ぶんの表示 */
export class PageView {
  readonly el: HTMLElement;
  readonly boxes = new Map<string, HTMLElement>();
  private note: HTMLElement | null = null;
  /** 紙の下にはみ出した文字まで含めた高さ（紙の単位） */
  extent = 0;
  width = 0;
  height = 0;

  constructor(
    doc: Document,
    readonly id: string,
  ) {
    this.el = doc.createElement("div");
    this.el.className = "hk-page";
    this.el.dataset.page = id;
  }

  setSize(w: number, h: number): void {
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.el.style.width = `${w}px`;
    this.el.style.height = `${h}px`;
    this.measure();
  }

  render(entry: PageEntry | undefined, skipText: string | null): void {
    const message = !entry || entry.loading ? "読み込み中…" : entry.error ? `このページは開けません。\n${entry.error}\nファイルはそのまま残してあります。` : entry.missing ? "このページのファイルが見つかりません。\n同期が終わるまで少し待ってください。" : null;
    if (message !== null || !entry?.data) {
      this.boxes.forEach((b) => b.remove());
      this.boxes.clear();
      if (!this.note) {
        this.note = this.el.ownerDocument.createElement("div");
        this.note.className = "hk-page-note";
        this.el.appendChild(this.note);
      }
      this.note.textContent = message ?? "";
      this.measure();
      return;
    }
    this.note?.remove();
    this.note = null;
    const alive = new Set<string>();
    let prev: Element | null = null;
    for (const item of entry.data.items) {
      if (!isText(item)) continue;
      alive.add(item.id);
      let box = this.boxes.get(item.id);
      if (!box) {
        box = this.el.ownerDocument.createElement("div");
        box.className = "hk-box";
        box.dataset.item = item.id;
        this.boxes.set(item.id, box);
      }
      const next: Element | null = prev ? prev.nextElementSibling : this.el.firstElementChild;
      if (next !== box) this.el.insertBefore(box, next);
      prev = box;
      this.styleBox(box, item);
      if (item.id !== skipText) renderRuns(box, item);
    }
    for (const [id, box] of this.boxes)
      if (!alive.has(id)) {
        box.remove();
        this.boxes.delete(id);
      }
    this.measure();
  }

  styleBox(box: HTMLElement, item: TextItem): void {
    const s = box.style;
    s.left = `${item.x}px`;
    s.top = `${item.y}px`;
    s.width = item.widthMode === "auto" ? "max-content" : `${item.width}px`;
    s.maxWidth = item.widthMode === "auto" ? `${item.width}px` : "none";
    s.minWidth = `${Math.min(item.fontSize, item.width)}px`;
    s.fontFamily = FONTS[item.font].css;
    s.fontSize = `${item.fontSize}px`;
    s.lineHeight = `${item.lineHeight}px`;
    s.color = item.color;
  }

  measure(): void {
    let bottom = this.height;
    for (const b of this.boxes.values()) bottom = Math.max(bottom, b.offsetTop + b.offsetHeight);
    this.extent = bottom;
  }
}
