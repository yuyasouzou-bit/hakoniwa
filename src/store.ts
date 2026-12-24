/** ノート1冊ぶんのデータ、自動保存、元に戻す。画面からは独立している。 */
import { Events, Notice, TFile, TFolder, normalizePath } from "obsidian";
import type { App, TAbstractFile } from "obsidian";
import type { Item, NotebookData, PageData, PageRef, PageSize, ViewMode } from "./model";
import { FORMAT_VERSION, mergePages, newId, newPage, parseNotebook, parsePage, serializeNotebook, serializePage } from "./model";

const SAVE_DELAY = 600;
const RETRY_DELAY = 5000;
const HISTORY_MAX = 200;
const GROUP_MS = 1000;

export interface PageEntry {
  id: string;
  data: PageData | null;
  error: string | null;
  missing: boolean;
  /** 最後に読み書きしたファイルの中身。まだファイルがなければ null */
  saved: string | null;
  rev: number;
  savedRev: number;
  timer: number | null;
  loading: Promise<void> | null;
}

interface HistoryEntry {
  changes: { id: string; before: string; after: string }[];
  group: string | null;
  time: number;
  fresh: boolean;
}

export type SaveState = "saved" | "saving" | "error";

export function joinPath(dir: string, name: string): string {
  return normalizePath(dir && dir !== "/" ? `${dir}/${name}` : name);
}

async function ensureFolder(app: App, path: string): Promise<void> {
  if (!path || path === "/" || app.vault.getAbstractFileByPath(path)) return;
  const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  await ensureFolder(app, parent);
  try {
    await app.vault.createFolder(path);
  } catch (e) {
    if (!(await app.vault.adapter.exists(path))) throw e;
  }
}

/** 新しいノートを作り、開くためのファイルを返す */
export async function createNotebook(app: App, parent: string, name: string, size: PageSize, viewMode: ViewMode): Promise<TFile> {
  const base = name.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/^[._\s]+/, "").trim() || "新しいノート";
  await ensureFolder(app, parent);
  let title = base;
  for (let i = 2; await app.vault.adapter.exists(joinPath(parent, title)); i++) title = `${base} ${i}`;
  const dir = joinPath(parent, title);
  await ensureFolder(app, joinPath(dir, "pages"));
  const page = newPage(newId("p"), size);
  await app.vault.create(joinPath(dir, `pages/${page.id}.json`), serializePage(page));
  const nb: NotebookData = {
    version: FORMAT_VERSION,
    id: newId("n"),
    viewMode,
    pages: [{ id: page.id, ...size }],
  };
  return app.vault.create(joinPath(dir, `${title}.hakoniwa`), serializeNotebook(nb));
}

export class NotebookStore extends Events {
  notebook!: NotebookData;
  refs = 0;
  state: SaveState = "saved";

  private pages = new Map<string, PageEntry>();
  private indexSaved = "";
  private indexBase: PageRef[] = [];
  private indexDirty = false;
  private indexTimer: number | null = null;
  private removed = new Set<string>();
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private queue: Promise<void> = Promise.resolve();
  private locks = new Map<string, number>();
  private warned = false;
  private unref: (() => void)[] = [];

  constructor(
    private app: App,
    readonly file: TFile,
    private defaultSize: () => PageSize,
  ) {
    super();
  }

  get dir(): string {
    return this.file.parent?.path ?? "";
  }
  private pagePath(id: string): string {
    return joinPath(this.dir, `pages/${id}.json`);
  }
  /** ノートごと削除された後に、ファイルを作り直してしまわないための確認 */
  private get alive(): boolean {
    return this.app.vault.getAbstractFileByPath(this.file.path) === this.file;
  }

  async open(): Promise<void> {
    const text = await this.app.vault.read(this.file);
    if (text.trim() === "") {
      this.notebook = { version: FORMAT_VERSION, id: newId("n"), viewMode: "flip", pages: [] };
      this.indexSaved = text;
    } else {
      this.notebook = parseNotebook(text);
      this.indexSaved = text;
    }
    this.indexBase = [...this.notebook.pages];
    if (!this.notebook.pages.length) this.addPage(0, this.defaultSize());

    const v = this.app.vault;
    const onChange = (f: TAbstractFile) => this.onVaultChange(f);
    const refs = [v.on("modify", onChange), v.on("create", onChange), v.on("delete", onChange)];
    this.unref.push(() => refs.forEach((r) => v.offref(r)));
  }

  async close(): Promise<void> {
    await this.flush();
    this.unref.forEach((f) => f());
    this.unref = [];
  }

  /* ---------- 読み込み ---------- */

  entry(id: string): PageEntry | undefined {
    return this.pages.get(id);
  }
  indexOf(id: string): number {
    return this.notebook.pages.findIndex((p) => p.id === id);
  }

  load(id: string): Promise<void> {
    let e = this.pages.get(id);
    if (e?.loading) return e.loading;
    if (e && (e.data || e.error || e.missing)) return Promise.resolve();
    if (!e) {
      e = { id, data: null, error: null, missing: false, saved: null, rev: 0, savedRev: 0, timer: null, loading: null };
      this.pages.set(id, e);
    }
    const entry = e;
    entry.loading = this.readPage(entry).finally(() => {
      entry.loading = null;
      this.trigger("page", id);
    });
    return entry.loading;
  }

  private async readPage(e: PageEntry): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(this.pagePath(e.id));
    e.error = null;
    e.missing = false;
    if (!(f instanceof TFile)) {
      e.missing = true;
      return;
    }
    try {
      const text = await this.app.vault.read(f);
      e.saved = text;
      e.data = parsePage(text, e.id);
    } catch (err) {
      e.data = null;
      e.error = err instanceof Error ? err.message : String(err);
    }
  }

  /** 見えていないページを片づけて、メモリを空ける */
  release(keep: Set<string>): void {
    for (const [id, e] of this.pages) {
      if (keep.has(id) || e.loading || e.rev !== e.savedRev || this.locks.has(id)) continue;
      this.pages.delete(id);
    }
  }

  /** 入力中のページは、外からの変更で勝手に描き直さない */
  lock(id: string): void {
    this.locks.set(id, (this.locks.get(id) ?? 0) + 1);
  }
  unlock(id: string): void {
    const n = (this.locks.get(id) ?? 1) - 1;
    if (n > 0) this.locks.set(id, n);
    else {
      this.locks.delete(id);
      this.checkPage(id);
    }
  }

  /* ---------- 変更と「元に戻す」 ---------- */

  /**
   * ページの中身を変える。before と after を記録するので、必ずここを通す。
   * 同じ group が短い間に続いたら、1回分の「元に戻す」にまとめる。
   */
  transact(ids: string[], fn: () => void, group: string | null = null, origin: unknown = null): void {
    const entries = ids.map((id) => this.pages.get(id)).filter((e): e is PageEntry => !!e?.data);
    const before = entries.map((e) => JSON.stringify(e.data!.items));
    fn();
    const changes = entries
      .map((e, i) => ({ id: e.id, before: before[i], after: JSON.stringify(e.data!.items) }))
      .filter((c) => c.before !== c.after);
    if (!changes.length) return;
    const now = Date.now();
    const top = this.undoStack[this.undoStack.length - 1];
    if (group && top && top.group === group && (top.fresh || now - top.time < GROUP_MS) && top.changes.length === 1 && changes.length === 1 && top.changes[0].id === changes[0].id) {
      top.changes[0].after = changes[0].after;
      top.time = now;
      top.fresh = false;
      if (top.changes[0].before === top.changes[0].after) this.undoStack.pop();
    } else {
      this.undoStack.push({ changes, group, time: now, fresh: group !== null });
      if (this.undoStack.length > HISTORY_MAX) this.undoStack.shift();
    }
    this.redoStack = [];
    for (const c of changes) {
      this.markDirty(c.id);
      this.trigger("page", c.id, origin);
    }
    this.trigger("history");
  }

  /** 次の変更を、前の変更とまとめない */
  breakGroup(): void {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top) {
      top.group = null;
      top.fresh = false;
    }
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** 変わったページのIDを返す */
  async undo(redo = false): Promise<string | null> {
    const from = redo ? this.redoStack : this.undoStack;
    const h = from.pop();
    if (!h) return null;
    for (const c of h.changes) {
      await this.load(c.id);
      const e = this.pages.get(c.id);
      if (!e?.data) continue;
      e.data.items = JSON.parse(redo ? c.after : c.before) as Item[];
      this.markDirty(c.id);
    }
    h.group = null;
    h.fresh = false;
    (redo ? this.undoStack : this.redoStack).push(h);
    for (const c of h.changes) this.trigger("page", c.id);
    this.trigger("history");
    return h.changes[h.changes.length - 1].id;
  }

  private clearHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.trigger("history");
  }

  /* ---------- ページの追加・削除 ---------- */

  addPage(at: number, size: PageSize): string {
    const id = newId("p");
    const data = newPage(id, size);
    this.pages.set(id, { id, data, error: null, missing: false, saved: null, rev: 1, savedRev: 0, timer: null, loading: null });
    this.notebook.pages.splice(at, 0, { id, width: size.width, height: size.height });
    this.indexDirty = true;
    this.scheduleIndex(0);
    this.trigger("index");
    return id;
  }

  setPageSize(id: string, size: PageSize): void {
    const ref = this.notebook.pages.find((p) => p.id === id);
    const e = this.pages.get(id);
    if (!ref || !e?.data) return;
    ref.width = size.width;
    ref.height = size.height;
    e.data.size = { ...size };
    this.markDirty(id);
    this.markIndexDirty();
    this.trigger("index");
  }

  async deletePage(id: string): Promise<void> {
    const i = this.indexOf(id);
    if (i < 0) return;
    const size = { width: this.notebook.pages[i].width, height: this.notebook.pages[i].height };
    this.notebook.pages.splice(i, 1);
    this.removed.add(id);
    const e = this.pages.get(id);
    if (e?.timer) window.clearTimeout(e.timer);
    this.pages.delete(id);
    this.clearHistory();
    if (!this.notebook.pages.length) this.addPage(0, size);
    else this.trigger("index");
    this.indexDirty = true;
    await this.enqueue(() => this.writeIndex());
    const f = this.app.vault.getAbstractFileByPath(this.pagePath(id));
    if (f instanceof TFile) await this.app.fileManager.trashFile(f);
  }

  setViewMode(mode: ViewMode): void {
    if (this.notebook.viewMode === mode) return;
    this.notebook.viewMode = mode;
    this.markIndexDirty();
  }

  /** 一覧に載っていないページ（同期の行き違いなどで残ったもの） */
  orphans(): string[] {
    const folder = this.app.vault.getAbstractFileByPath(joinPath(this.dir, "pages"));
    if (!(folder instanceof TFolder)) return [];
    const known = new Set(this.notebook.pages.map((p) => p.id));
    return folder.children
      .filter((f): f is TFile => f instanceof TFile && f.extension === "json" && f.basename.startsWith("p-"))
      .map((f) => f.basename)
      .filter((id) => !known.has(id) && !this.removed.has(id))
      .sort();
  }
  async restoreOrphans(): Promise<number> {
    let n = 0;
    for (const id of this.orphans()) {
      await this.load(id);
      const d = this.pages.get(id)?.data;
      if (!d) continue;
      this.notebook.pages.push({ id, width: d.size.width, height: d.size.height });
      n++;
    }
    if (n) {
      this.markIndexDirty();
      this.trigger("index");
    }
    return n;
  }

  /* ---------- 保存 ---------- */

  private markDirty(id: string): void {
    const e = this.pages.get(id);
    if (!e) return;
    e.rev++;
    this.schedulePage(e, SAVE_DELAY);
    this.updateState();
  }
  private schedulePage(e: PageEntry, delay: number): void {
    if (e.timer) window.clearTimeout(e.timer);
    e.timer = window.setTimeout(() => {
      e.timer = null;
      void this.enqueue(() => this.writePage(e));
    }, delay);
  }
  private markIndexDirty(): void {
    this.indexDirty = true;
    this.scheduleIndex(SAVE_DELAY);
    this.updateState();
  }
  private scheduleIndex(delay: number): void {
    if (this.indexTimer) window.clearTimeout(this.indexTimer);
    this.indexTimer = window.setTimeout(() => {
      this.indexTimer = null;
      void this.enqueue(() => this.writeIndex());
    }, delay);
  }

  /** 読み書きは1つずつ順番に行う */
  private enqueue(job: () => Promise<void>): Promise<void> {
    const run = this.queue.then(job).catch((err) => {
      console.error("[Hakoniwa]", err);
      this.state = "error";
      this.trigger("save-state");
      if (!this.warned) {
        this.warned = true;
        new Notice("Hakoniwa：保存できませんでした。もう一度試します。このノートは閉じないでください。", 8000);
      }
    });
    this.queue = run;
    return run;
  }

  /** 残っている変更を今すぐ全部保存する */
  flush(): Promise<void> {
    for (const e of this.pages.values()) {
      if (e.timer) window.clearTimeout(e.timer);
      e.timer = null;
      if (e.rev !== e.savedRev) void this.enqueue(() => this.writePage(e));
    }
    if (this.indexTimer) window.clearTimeout(this.indexTimer);
    this.indexTimer = null;
    if (this.indexDirty) void this.enqueue(() => this.writeIndex());
    return this.queue;
  }

  private async writeFile(path: string, text: string): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) return this.app.vault.modify(f, text);
    await ensureFolder(this.app, path.slice(0, path.lastIndexOf("/")));
    try {
      await this.app.vault.create(path, text);
    } catch (e) {
      // 一覧にはまだ出ていないが、ファイルはもうある場合
      if (!(await this.app.vault.adapter.exists(path))) throw e;
      await this.app.vault.adapter.write(path, text);
    }
  }

  private async writePage(e: PageEntry): Promise<void> {
    if (!e.data || e.rev === e.savedRev || !this.alive || this.removed.has(e.id)) return;
    const rev = e.rev;
    const text = serializePage(e.data);
    const prev = e.saved;
    try {
      if (text !== prev) {
        const f = this.app.vault.getAbstractFileByPath(this.pagePath(e.id));
        if (f instanceof TFile) {
          const disk = await this.app.vault.read(f);
          if (disk !== prev && disk !== text) await this.keepOther(e.id, disk);
        }
        e.saved = text;
        await this.writeFile(this.pagePath(e.id), text);
      }
      e.savedRev = rev;
      if (e.rev !== rev && !e.timer) this.schedulePage(e, SAVE_DELAY);
      this.warned = false;
    } catch (err) {
      e.saved = prev;
      this.schedulePage(e, RETRY_DELAY);
      throw err;
    }
    this.updateState();
  }

  /** 同じページが別の場所でも変わっていた。相手の内容を消さず、次のページとして残す。 */
  private async keepOther(id: string, text: string): Promise<void> {
    let other: PageData;
    try {
      other = parsePage(text, id);
    } catch {
      return; // 壊れた内容は残しても開けない
    }
    if (!other.items.length) return;
    const copy: PageData = { ...other, id: newId("p") };
    const body = serializePage(copy);
    await this.writeFile(this.pagePath(copy.id), body);
    this.notebook.pages.splice(this.indexOf(id) + 1, 0, { id: copy.id, width: copy.size.width, height: copy.size.height });
    this.markIndexDirty();
    this.trigger("index");
    new Notice("Hakoniwa：同じページが別の端末でも変わっていました。相手の内容は、次のページに入れてあります。", 10000);
  }

  private async writeIndex(): Promise<void> {
    if (!this.indexDirty || !this.alive) return;
    // 一覧より先に、新しいページの中身を保存する
    for (const p of this.notebook.pages) {
      const e = this.pages.get(p.id);
      if (e?.data && e.saved === null) await this.writePage(e);
    }
    const disk = await this.app.vault.read(this.file);
    if (disk !== this.indexSaved) this.mergeIndex(disk);
    this.indexDirty = false;
    const text = serializeNotebook(this.notebook);
    const prev = this.indexSaved;
    if (text !== disk) {
      this.indexSaved = text;
      try {
        await this.app.vault.modify(this.file, text);
      } catch (err) {
        this.indexSaved = prev;
        this.indexDirty = true;
        this.scheduleIndex(RETRY_DELAY);
        throw err;
      }
    } else this.indexSaved = disk;
    this.indexBase = [...this.notebook.pages];
    this.updateState();
  }

  private mergeIndex(text: string): void {
    let theirs: NotebookData;
    try {
      theirs = parseNotebook(text);
    } catch {
      return;
    }
    const dirty = (id: string) => {
      const e = this.pages.get(id);
      return !!e && (e.rev !== e.savedRev || this.locks.has(id));
    };
    this.notebook.pages = mergePages(this.indexBase, this.notebook.pages, theirs.pages, dirty);
    this.trigger("index");
  }

  private updateState(): void {
    const busy = this.indexDirty || [...this.pages.values()].some((e) => e.rev !== e.savedRev);
    const next: SaveState = busy ? "saving" : "saved";
    if (next === this.state) return;
    this.state = next;
    this.trigger("save-state");
  }

  /* ---------- 同期などで、外からファイルが変わったとき ---------- */

  private onVaultChange(f: TAbstractFile): void {
    if (f === this.file) {
      void this.enqueue(() => this.checkIndex());
      return;
    }
    const prefix = joinPath(this.dir, "pages") + "/";
    if (!f.path.startsWith(prefix) || !f.path.endsWith(".json")) return;
    this.checkPage(f.path.slice(prefix.length, -".json".length));
  }

  private async checkIndex(): Promise<void> {
    if (!this.alive || this.indexDirty) return; // 未保存の変更があれば、保存のときに合わせる
    const disk = await this.app.vault.read(this.file);
    if (disk === this.indexSaved || this.indexDirty) return;
    let theirs: NotebookData;
    try {
      theirs = parseNotebook(disk);
    } catch {
      return;
    }
    if (!theirs.pages.length) return;
    const mode = this.notebook.viewMode;
    this.notebook = { ...theirs, viewMode: mode };
    this.indexSaved = disk;
    this.indexBase = [...theirs.pages];
    this.trigger("index");
  }

  private checkPage(id: string): void {
    if (!this.pages.has(id)) return;
    void this.enqueue(async () => {
      const e = this.pages.get(id);
      if (!e || e.loading || e.rev !== e.savedRev || this.locks.has(id) || !this.alive) return;
      const f = this.app.vault.getAbstractFileByPath(this.pagePath(id));
      if (!(f instanceof TFile)) return; // 表示中の内容は残しておく
      const disk = await this.app.vault.read(f);
      if (disk === e.saved || e.rev !== e.savedRev || this.locks.has(id)) return;
      await this.readPage(e);
      this.clearHistory();
      this.trigger("page", id);
    });
  }
}
