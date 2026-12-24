import { App, PluginSettingTab, Setting } from "obsidian";
import type HakoniwaPlugin from "./main";
import type { FontKey, SizeKey, ViewMode } from "./model";
import { FONTS, LIMITS, PAGE_SIZES, clamp } from "./model";
import { BLACK } from "./palette";
import { paletteGrid } from "./toolbar";

export interface HakoniwaSettings {
  folder: string;
  viewMode: ViewMode;
  pageSize: SizeKey;
  fontSize: number;
  lineHeight: number;
  font: FontKey;
  color: string;
}
export const DEFAULTS: HakoniwaSettings = {
  folder: "",
  viewMode: "flip",
  pageSize: "a4-portrait",
  fontSize: 14,
  lineHeight: 21,
  font: "gothic",
  color: BLACK,
};

export class HakoniwaSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: HakoniwaPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl: el, plugin } = this;
    const s = plugin.settings;
    const save = () => void plugin.saveSettings();
    el.empty();

    new Setting(el).setName("新しいノート").setHeading();
    new Setting(el)
      .setName("保存するフォルダ")
      .setDesc("空のままなら、Vaultの一番上に作ります。")
      .addText((t) =>
        t
          .setPlaceholder("例：ノート/数学")
          .setValue(s.folder)
          .onChange((v) => {
            s.folder = v.trim().replace(/^\/+|\/+$/g, "");
            save();
          }),
      );
    new Setting(el).setName("最初の表示").addDropdown((d) =>
      d
        .addOption("flip", "横めくり")
        .addOption("scroll", "縦スクロール")
        .setValue(s.viewMode)
        .onChange((v) => {
          s.viewMode = v as ViewMode;
          save();
        }),
    );
    new Setting(el).setName("紙の大きさ").addDropdown((d) => {
      for (const [k, v] of Object.entries(PAGE_SIZES)) d.addOption(k, v.label);
      d.setValue(s.pageSize).onChange((v) => {
        s.pageSize = v as SizeKey;
        save();
      });
    });

    new Setting(el).setName("新しい文字").setDesc("これから作る箱に使います。今ある箱は変わりません。").setHeading();
    const number = (name: string, desc: string, key: "fontSize" | "lineHeight") =>
      new Setting(el)
        .setName(name)
        .setDesc(desc)
        .addText((t) => {
          t.inputEl.type = "number";
          t.inputEl.inputMode = "decimal";
          t.inputEl.step = "0.5";
          t.setValue(String(s[key]));
          t.inputEl.addEventListener("change", () => {
            const v = Number(t.getValue());
            if (Number.isFinite(v) && v > 0) s[key] = clamp(v, LIMITS[key].min, LIMITS[key].max);
            t.setValue(String(s[key]));
            save();
          });
        });
    number("文字の大きさ", "単位はpt", "fontSize");
    number("行間", "1行分の高さ。単位はpt", "lineHeight");
    new Setting(el).setName("フォント").addDropdown((d) => {
      for (const [k, v] of Object.entries(FONTS)) d.addOption(k, v.label);
      d.setValue(s.font).onChange((v) => {
        s.font = v as FontKey;
        save();
      });
    });
    const color = new Setting(el).setName("文字の色");
    color.settingEl.classList.add("hk-setting-color");
    color.controlEl.appendChild(
      paletteGrid(el.ownerDocument, s.color, (hex) => {
        s.color = hex;
        save();
        color.controlEl.querySelectorAll<HTMLElement>(".hk-swatch").forEach((b) => b.classList.toggle("is-active", b.dataset.color === hex));
      }),
    );
  }
}
