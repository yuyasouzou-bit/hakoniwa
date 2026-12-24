import { Notice, Plugin, TFile, TFolder } from "obsidian";
import { NewNotebookModal } from "./modals";
import { FONTS, PAGE_SIZES } from "./model";
import type { HakoniwaSettings } from "./settings";
import { DEFAULTS, HakoniwaSettingTab } from "./settings";
import { NotebookStore, createNotebook } from "./store";
import { HakoniwaView, VIEW_TYPE } from "./view";

export default class HakoniwaPlugin extends Plugin {
  settings: HakoniwaSettings = { ...DEFAULTS };
  /** 同じノートを2つの画面で開いても、データは1つにする */
  private stores = new Map<TFile, { store: NotebookStore; ready: Promise<void> }>();

  async onload(): Promise<void> {
    await this.loadSettings();
    this.registerView(VIEW_TYPE, (leaf) => new HakoniwaView(leaf, this));
    this.registerExtensions(["hakoniwa"], VIEW_TYPE);
    this.addSettingTab(new HakoniwaSettingTab(this.app, this));

    this.addRibbonIcon("notebook-pen", "新しいHakoniwaノート", () => this.askNew(this.settings.folder));
    this.addCommand({ id: "new-notebook", name: "新しいノートを作る", callback: () => this.askNew(this.settings.folder) });
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFolder)) return;
        menu.addItem((i) => i.setTitle("新しいHakoniwaノート").setIcon("notebook-pen").onClick(() => this.askNew(file.path)));
      }),
    );
    this.registerEvent(this.app.workspace.on("quit", (tasks) => tasks.add(() => this.flushAll())));
  }

  onunload(): void {
    void this.flushAll();
  }

  private flushAll(): Promise<void> {
    return Promise.all([...this.stores.values()].map((s) => s.store.flush())).then(() => undefined);
  }

  private askNew(folder: string): void {
    new NewNotebookModal(this.app, folder, this.settings.pageSize, async (name, size) => {
      try {
        const file = await createNotebook(this.app, folder, name, PAGE_SIZES[size].size, this.settings.viewMode);
        await this.app.workspace.getLeaf(true).openFile(file);
      } catch (e) {
        console.error("[Hakoniwa]", e);
        new Notice(`ノートを作れませんでした：${e instanceof Error ? e.message : String(e)}`);
      }
    }).open();
  }

  async acquire(file: TFile): Promise<NotebookStore> {
    let s = this.stores.get(file);
    if (!s) {
      const store = new NotebookStore(this.app, file, () => PAGE_SIZES[this.settings.pageSize].size);
      s = { store, ready: store.open() };
      this.stores.set(file, s);
    }
    s.store.refs++;
    try {
      await s.ready;
    } catch (e) {
      s.store.refs--;
      if (this.stores.get(file) === s) this.stores.delete(file);
      throw e;
    }
    return s.store;
  }

  async releaseStore(store: NotebookStore): Promise<void> {
    store.refs--;
    await store.flush();
    if (store.refs > 0) return;
    this.stores.delete(store.file);
    await store.close();
  }

  async loadSettings(): Promise<void> {
    const raw = ((await this.loadData()) ?? {}) as Partial<HakoniwaSettings>;
    this.settings = { ...DEFAULTS, ...raw };
    if (!(this.settings.font in FONTS)) this.settings.font = DEFAULTS.font;
    if (!(this.settings.pageSize in PAGE_SIZES)) this.settings.pageSize = DEFAULTS.pageSize;
  }
  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
