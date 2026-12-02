"use strict";

/**
 * src/lib/actions.js の保存値の正規化まわりの、cognitive complexity が高い（または正規表現を持つ）純粋関数のテスト。
 *
 * 対象: mergeBooleanFeatures（InstagramCleaner / TikTokCleaner / XCleaner の mergeFeatures 経由。
 * 関数自体は非公開）、XCleaner.isHomePath、WikipediaReader.normalizeAppearance、PopupTabs.normalizeSubTabs。
 *
 * 実行: `bun test ./test/actions-normalizers.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");

describe("mergeBooleanFeatures（TikTokCleaner.mergeFeatures 経由）", () => {
  const merge = (stored) => G.TikTokCleaner.mergeFeatures(stored);
  const defaults = G.TikTokCleaner.DEFAULT_FEATURES;

  for (const [name, stored] of [["undefined", undefined], ["null", null], ["数値 0", 0], ["文字列", "x"], ["空配列", []]]) {
    it(`${name}は既定値`, () => assert.deepEqual(merge(stored), defaults));
    it(`${name}は InstagramCleaner でも既定値`, () => {
      assert.deepEqual(G.InstagramCleaner.mergeFeatures(stored), G.InstagramCleaner.DEFAULT_FEATURES);
    });
  }

  it("true の項目を採る", () => {
    assert.equal(merge({ hideComments: true }).hideComments, true);
  });

  it("false の項目を採る", () => {
    assert.equal(merge({ hideComments: false }).hideComments, false);
  });

  it("指定が無い項目は既定値で埋める", () => {
    assert.equal(merge({ imageDownload: true }).hideComments, false);
  });

  for (const [name, value] of [["文字列 \"true\"", "true"], ["数値 1", 1], ["null", null]]) {
    it(`真偽値でない項目（${name}）は既定値`, () => assert.equal(merge({ hideComments: value }).hideComments, false));
  }

  it("既定値に無いキーは捨てる", () => {
    assert.equal("unknown" in merge({ unknown: true }), false);
  });

  it("既定値と別のオブジェクトを返す", () => {
    assert.notEqual(merge({}), defaults);
  });

  it("入力を変更しない", () => {
    const stored = { hideComments: true, unknown: 1 };
    merge(stored);
    assert.deepEqual(stored, { hideComments: true, unknown: 1 });
  });

  it("InstagramCleaner でも同じ規則で採る", () => {
    assert.equal(G.InstagramCleaner.mergeFeatures({ imageDownload: true }).imageDownload, true);
  });

  it("XCleaner でも同じ規則で採る", () => {
    assert.equal(G.XCleaner.mergeFeatures({ imageDownload: true }).imageDownload, true);
  });
});

describe("XCleaner.isHomePath", () => {
  const home = [
    ["/home", "/home"],
    ["末尾スラッシュ付き", "/home/"],
    ["末尾スラッシュが重なる", "/home///"],
  ];
  for (const [name, path] of home) {
    it(`${name}は true`, () => assert.equal(G.XCleaner.isHomePath(path), true));
  }

  const notHome = [
    ["ルート", "/"],
    ["空文字", ""],
    ["サブパス", "/home/extra"],
    ["大文字小文字が違う", "/Home"],
    ["探索", "/explore"],
    ["プロフィール", "/someone"],
    ["null", null],
    ["undefined", undefined],
    ["数値", 123],
  ];
  for (const [name, path] of notHome) {
    it(`${name}は false`, () => assert.equal(G.XCleaner.isHomePath(path), false));
  }
});

describe("WikipediaReader.normalizeAppearance", () => {
  const spec = G.WikipediaReader;
  const field = (key, input) => spec.normalizeAppearance({ [key]: input })[key];

  for (const [name, value] of [["null", null], ["undefined", undefined], ["空オブジェクト", {}]]) {
    it(`${name}は既定の外観`, () => assert.deepEqual(spec.normalizeAppearance(value), spec.DEFAULT_APPEARANCE));
  }

  const cases = [
    ["theme: 既知の値", "theme", "dark", "dark"],
    ["theme: 新しいテーマ", "theme", "one-dark", "one-dark"],
    ["theme: 未知の値は original", "theme", "unknown", "original"],
    ["font: sans", "font", "sans", "sans"],
    ["font: 同梱書体", "font", "noto-sans-jp", "noto-sans-jp"],
    ["font: 未知の値は sans", "font", "bad", "sans"],
    ["fontSize: 範囲内", "fontSize", 20, 20],
    ["fontSize: 下限 14 に揃える", "fontSize", 13, 14],
    ["fontSize: 上限 24 に揃える", "fontSize", 99, 24],
    ["fontSize: 小数は丸める", "fontSize", 19.5, 20],
    ["fontSize: 文字列は既定", "fontSize", "20", 18],
    ["fontSize: NaN は既定", "fontSize", NaN, 18],
    ["contentWidth: 範囲内", "contentWidth", 973, 973],
    ["contentWidth: 下限 640 に揃える", "contentWidth", 1, 640],
    ["contentWidth: 上限 1200 に揃える", "contentWidth", 5000, 1200],
    ["contentWidth: Infinity は既定", "contentWidth", Infinity, 960],
    ["lineHeight: 刻み 0.05 に丸める", "lineHeight", 1.32, 1.3],
    ["lineHeight: 刻みに合う値", "lineHeight", 1.55, 1.55],
    ["lineHeight: 下限 1.3 に揃える", "lineHeight", 0.5, 1.3],
    ["lineHeight: 上限 2.4 に揃える", "lineHeight", 9, 2.4],
    ["lineHeight: 文字列は既定", "lineHeight", "1.55", 1.85],
    ["lineHeight: Infinity は既定", "lineHeight", Infinity, 1.85],
    ["headingFont: inherit", "headingFont", "inherit", "inherit"],
    ["headingFont: serif", "headingFont", "serif", "serif"],
    ["headingFont: 同梱書体", "headingFont", "murecho", "murecho"],
    ["headingFont: 未知の値は inherit", "headingFont", "bad", "inherit"],
    ["linkStyle: underline", "linkStyle", "underline", "underline"],
    ["linkStyle: 未知の値は color", "linkStyle", "bad", "color"],
    ["coverImage: show", "coverImage", "show", "show"],
    ["coverImage: 未知の値は hide", "coverImage", "bad", "hide"],
    ["borderRadius: square", "borderRadius", "square", "square"],
    ["borderRadius: 未知の値は rounded", "borderRadius", "bad", "rounded"],
    ["articleStyle: pictures", "articleStyle", "pictures", "pictures"],
    ["articleStyle: text", "articleStyle", "text", "text"],
    ["articleStyle: 未知の値は full", "articleStyle", "bad", "full"],
  ];
  for (const [name, key, input, expected] of cases) {
    it(name, () => assert.equal(field(key, input), expected));
  }
});

describe("PopupTabs.normalizeSubTabs", () => {
  const norm = G.PopupTabs.normalizeSubTabs;

  for (const id of ["tune", "youtube", "x", "instagram", "tiktok", "wikipedia", "picker", "settings"]) {
    it(`親タブ ${id} のサブタブを残す`, () => assert.deepEqual(norm({ [id]: "sub" }), { [id]: "sub" }));
  }

  it("複数の親タブを同時に残す", () => {
    assert.deepEqual(norm({ tune: "video", youtube: "watch_page" }), { tune: "video", youtube: "watch_page" });
  });

  it("未知の親タブは捨てる", () => {
    assert.deepEqual(norm({ nope: "x" }), {});
  });

  it("文字列でない値は捨てる", () => {
    assert.deepEqual(norm({ tune: 1 }), {});
  });

  it("空文字は捨てる", () => {
    assert.deepEqual(norm({ youtube: "" }), {});
  });

  for (const [name, value] of [["undefined", undefined], ["null", null], ["文字列", "tune"], ["配列", ["tune"]], ["数値 0", 0]]) {
    it(`壊れた値（${name}）は空オブジェクト`, () => assert.deepEqual(norm(value), {}));
  }
});
