import { App, Modal, Setting } from "obsidian";
import type { SizeKey } from "./model";
import { PAGE_SIZES } from "./model";

export class NewNotebookModal extends Modal {
  constructor(
    app: App,
    private where: string,
    private size: SizeKey,
    private onDone: (name: string, size: SizeKey) => void,
  ) {
    super(app);
  }
  onOpen(): void {
    this.titleEl.setText("新しいHakoniwaノート");
    let name = "";
    const submit = () => {
      this.close();
      this.onDone(name.trim() || "新しいノート", this.size);
    };
    new Setting(this.contentEl).setName("ノートの名前").addText((t) => {
      t.setPlaceholder("新しいノート").onChange((v) => (name = v));
      t.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          submit();
        }
      });
      window.setTimeout(() => t.inputEl.focus(), 50);
    });
    new Setting(this.contentEl).setName("紙の大きさ").addDropdown((d) => {
      for (const [k, v] of Object.entries(PAGE_SIZES)) d.addOption(k, v.label);
      d.setValue(this.size).onChange((v) => (this.size = v as SizeKey));
    });
    this.contentEl.createEl("p", {
      cls: "setting-item-description",
      text: `保存先：${this.where && this.where !== "/" ? this.where : "Vaultの一番上"}`,
    });
    new Setting(this.contentEl).addButton((b) => b.setButtonText("作る").setCta().onClick(submit));
  }
  onClose(): void {
    this.contentEl.empty();
  }
}

export class ConfirmModal extends Modal {
  constructor(
    app: App,
    private title: string,
    private message: string,
    private button: string,
    private onYes: () => void,
  ) {
    super(app);
  }
  onOpen(): void {
    this.titleEl.setText(this.title);
    this.contentEl.createEl("p", { text: this.message });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("やめる").onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText(this.button)
          .setWarning()
          .onClick(() => {
            this.close();
            this.onYes();
          }),
      );
  }
  onClose(): void {
    this.contentEl.empty();
  }
}

export class GoToPageModal extends Modal {
  constructor(
    app: App,
    private total: number,
    private current: number,
    private onDone: (index: number) => void,
  ) {
    super(app);
  }
  onOpen(): void {
    this.titleEl.setText("ページへ移動");
    let value = this.current + 1;
    const submit = () => {
      this.close();
      this.onDone(Math.min(Math.max(value, 1), this.total) - 1);
    };
    new Setting(this.contentEl).setName(`ページ番号（1〜${this.total}）`).addText((t) => {
      t.inputEl.type = "number";
      t.inputEl.inputMode = "numeric";
      t.setValue(String(value)).onChange((v) => (value = Math.round(Number(v)) || 1));
      t.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") submit();
      });
      window.setTimeout(() => t.inputEl.select(), 50);
    });
    new Setting(this.contentEl).addButton((b) => b.setButtonText("移動").setCta().onClick(submit));
  }
  onClose(): void {
    this.contentEl.empty();
  }
}
