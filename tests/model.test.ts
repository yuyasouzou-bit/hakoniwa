import assert from "node:assert/strict";
import { test } from "node:test";
import { computeLayout, scrollBounds } from "../src/layout";
import { applyStyle, mergePages, newId, normalizeRuns, parseNotebook, parsePage, rangeStyle, replaceRange, serializePage, sliceRuns } from "../src/model";

const R = [{ text: "あいう" }, { text: "えお", color: "#DE3B3B" }];

test("一部だけ色を変える", () => {
  assert.deepEqual(applyStyle(R, 1, 4, { color: "#2F73DA" }), [
    { text: "あ" },
    { text: "いうえ", color: "#2F73DA" },
    { text: "お", color: "#DE3B3B" },
  ]);
  assert.deepEqual(applyStyle(R, 0, 5, { color: null }), [{ text: "あいうえお" }]);
});

test("文字の入れかえと切り出し", () => {
  assert.deepEqual(replaceRange(R, 2, 4, "X\n", { bold: true }), [{ text: "あい" }, { text: "X\n", bold: true }, { text: "お", color: "#DE3B3B" }]);
  assert.deepEqual(sliceRuns(R, 2, 4), [{ text: "う" }, { text: "え", color: "#DE3B3B" }]);
  assert.deepEqual(normalizeRuns([{ text: "" }, { text: "a" }, { text: "b" }]), [{ text: "ab" }]);
});

test("混ざった書式がわかる", () => {
  assert.ok(rangeStyle(R, 0, 5).mixed.has("color"));
  assert.equal(rangeStyle(R, 3, 5).mixed.size, 0);
});

test("保存して読み直すと同じ。空の箱と知らない種類の扱い", () => {
  const src = JSON.stringify({
    version: 1,
    size: { width: 595, height: 842 },
    template: "cornell",
    future: 1,
    items: [
      { type: "text", id: "a", x: 1, y: 2, width: 100, widthMode: "fixed", fontSize: 14, lineHeight: 21, runs: [{ text: "x", color: "bad" }], extra: true },
      { type: "text", id: "b", runs: [] },
      { type: "ink", id: "c", points: [1, 2] },
    ],
  });
  const p = parsePage(src, "p-1");
  const again = JSON.parse(serializePage(p));
  assert.equal(again.future, 1);
  assert.equal(again.items.length, 2);
  assert.equal(again.items[0].extra, true);
  assert.deepEqual(again.items[0].runs, [{ text: "x" }]);
  assert.deepEqual(again.items[1], { type: "ink", id: "c", points: [1, 2] });
  assert.equal(serializePage(parsePage(serializePage(p), "p-1")), serializePage(p));
});

test("壊れたファイルや新しい版は、読まずに知らせる", () => {
  assert.throws(() => parsePage("{", "p"), /壊れて/);
  assert.throws(() => parsePage('{"version":9,"items":[]}', "p"), /新しい版/);
  assert.throws(() => parseNotebook("[]"));
  assert.deepEqual(parseNotebook('{"pages":[{"id":"../x"},{"id":"p-1"},{"id":"p-1"}]}').pages.map((p) => p.id), ["p-1"]);
});

test("2台で別々にページを変えても、両方残る", () => {
  const p = (id: string) => ({ id, width: 1, height: 1 });
  const ids = (a: { id: string }[]) => a.map((x) => x.id).join("");
  const base = [p("a"), p("b"), p("c")];
  // 手元で X を足し、相手は Y を足して c を消した
  assert.equal(ids(mergePages(base, [p("a"), p("X"), p("b"), p("c")], [p("a"), p("b"), p("Y")], () => false)), "aXbY");
  // 相手が消したページに、手元の未保存の変更がある
  assert.equal(ids(mergePages(base, base, [p("a"), p("b")], (i) => i === "c")), "abc");
  // 手元で消したページは戻らない
  assert.equal(ids(mergePages(base, [p("a"), p("c")], base, () => false)), "ac");
});

test("ページの並べ方", () => {
  const boxes = [
    { w: 595, h: 842, extent: 842 },
    { w: 842, h: 595, extent: 900 },
  ];
  const f = computeLayout("flip", boxes, 800, 1000, 1);
  assert.deepEqual(f.slots, [{ left: 0, width: 800 }, { left: 800, width: 866 }]);
  assert.equal(scrollBounds("flip", f, boxes, 1, 800, 1000, 1, 0).x1, 866);
  const s = computeLayout("scroll", boxes, 800, 1000, 1);
  assert.equal(s.pages[1].y, 12 + 842 + 16);
  assert.equal(s.height, 12 + 842 + 16 + 900 + 12);
});

test("IDはぶつからない", () => {
  assert.equal(new Set(Array.from({ length: 5000 }, () => newId("p"))).size, 5000);
});
