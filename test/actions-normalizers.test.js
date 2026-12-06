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

const TIKTOK_DEFAULTS = { hideComments: false, hideSuggested: false, imageDownload: false };
const INSTAGRAM_DEFAULTS = {
  reels: false, explore: false, stories: false, storiesAll: false, threads: false, vanity: false,
  blockVideos: false, comments: false, notes: false, msgCounters: false, videoControls: false, imageDownload: false,
};
const X_DEFAULTS = {
  hideRightPane: false, hideTrends: false, hideWhoToFollow: false, hideMessagesDock: false, hidePromoted: false,
  hidePremiumUpsell: false, hideGrok: false, hideEngagementCounts: false, followingTabDefault: false, imageDownload: false,
};

// 公開経路で観測できる既定値はすべて false のため、`stored[key] === false` で false を採る分岐は
// 「既定値のまま」と区別できない（到達できても結果が変わらない）。ここでは「false は false のまま」を固定する。
describe("mergeBooleanFeatures（各クリーナーの mergeFeatures 経由）", () => {
  const merge = (stored) => G.TikTokCleaner.mergeFeatures(stored);

  describe("保存値がオブジェクトでない", () => {
    for (const [name, stored] of [["undefined", undefined], ["null", null], ["数値 0", 0], ["文字列", "x"], ["空配列", []]]) {
      it(`${name}は既定値`, () => assert.deepEqual(merge(stored), TIKTOK_DEFAULTS));
    }

    it("InstagramCleaner は自分の既定値", () => assert.deepEqual(G.InstagramCleaner.mergeFeatures(undefined), INSTAGRAM_DEFAULTS));
    it("XCleaner は自分の既定値", () => assert.deepEqual(G.XCleaner.mergeFeatures(undefined), X_DEFAULTS));
  });

  describe("保存値がオブジェクト", () => {
    it("true の項目を採る", () => {
      assert.deepEqual(merge({ hideComments: true }), { ...TIKTOK_DEFAULTS, hideComments: true });
    });

    it("false の項目は false のまま", () => {
      assert.deepEqual(merge({ hideComments: false }), TIKTOK_DEFAULTS);
    });

    it("指定が無い項目は既定値で埋める", () => {
      assert.deepEqual(merge({ imageDownload: true }), { ...TIKTOK_DEFAULTS, imageDownload: true });
    });

    it("全項目 true", () => {
      assert.deepEqual(merge({ hideComments: true, hideSuggested: true, imageDownload: true }), { hideComments: true, hideSuggested: true, imageDownload: true });
    });

    for (const [name, value] of [["文字列 \"true\"", "true"], ["数値 1", 1], ["null", null]]) {
      it(`真偽値でない項目（${name}）は既定値`, () => assert.deepEqual(merge({ hideComments: value }), TIKTOK_DEFAULTS));
    }

    it("既定値に無いキーは捨てる", () => {
      assert.deepEqual(merge({ unknown: true }), TIKTOK_DEFAULTS);
    });

    it("空オブジェクトは既定値", () => {
      assert.deepEqual(merge({}), TIKTOK_DEFAULTS);
    });
  });

  describe("戻り値と入力の独立", () => {
    it("既定値と別のオブジェクトを返す", () => {
      assert.notEqual(merge({}), G.TikTokCleaner.DEFAULT_FEATURES);
    });

    it("返した値を書き換えても既定値は変わらない", () => {
      merge({ hideComments: true }).hideSuggested = true;
      assert.deepEqual({ ...G.TikTokCleaner.DEFAULT_FEATURES }, TIKTOK_DEFAULTS);
    });

    it("入力を変更しない", () => {
      const stored = { hideComments: true, unknown: 1 };
      merge(stored);
      assert.deepEqual(stored, { hideComments: true, unknown: 1 });
    });
  });

  describe("クリーナーごとの配線", () => {
    it("InstagramCleaner は自分の項目を採る", () => {
      assert.deepEqual(G.InstagramCleaner.mergeFeatures({ imageDownload: true, reels: true }), { ...INSTAGRAM_DEFAULTS, imageDownload: true, reels: true });
    });

    it("InstagramCleaner は他クリーナーの項目を捨てる", () => {
      assert.deepEqual(G.InstagramCleaner.mergeFeatures({ hideComments: true }), INSTAGRAM_DEFAULTS);
    });

    it("XCleaner は自分の項目を採る", () => {
      assert.deepEqual(G.XCleaner.mergeFeatures({ imageDownload: true, hideTrends: true }), { ...X_DEFAULTS, imageDownload: true, hideTrends: true });
    });

    it("XCleaner は他クリーナーの項目を捨てる", () => {
      assert.deepEqual(G.XCleaner.mergeFeatures({ reels: true }), X_DEFAULTS);
    });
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
    ["スラッシュだけが重なる", "///"],
    ["空文字", ""],
    ["サブパス", "/home/extra"],
    ["先頭に余計なパス", "/x/home"],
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
  const DEFAULTS = {
    theme: "original", font: "sans", fontSize: 18, contentWidth: 960, lineHeight: 1.85,
    headingFont: "inherit", linkStyle: "color", coverImage: "hide", borderRadius: "rounded", articleStyle: "full",
  };
  const norm = (input) => ({ ...spec.normalizeAppearance(input) });

  it("既定の外観は期待のリテラルと一致する", () => {
    assert.deepEqual({ ...spec.DEFAULT_APPEARANCE }, DEFAULTS);
  });

  describe("入力がオブジェクトでない", () => {
    for (const [name, value] of [["null", null], ["undefined", undefined], ["空オブジェクト", {}], ["文字列", "dark"], ["空配列", []]]) {
      it(`${name}は既定の外観`, () => assert.deepEqual(norm(value), DEFAULTS));
    }

    it("既定の外観と別のオブジェクトを返す", () => {
      assert.notEqual(spec.normalizeAppearance(null), spec.DEFAULT_APPEARANCE);
    });
  });

  describe("1 項目だけを渡す", () => {
    const cases = [
      ["theme: 既知の値", "theme", "dark", "dark"],
      ["theme: 新しいテーマ", "theme", "one-dark", "one-dark"],
      ["theme: 未知の値は original", "theme", "unknown", "original"],
      ["font: sans", "font", "sans", "sans"],
      ["font: serif", "font", "serif", "serif"],
      ["font: 未知の値は sans", "font", "bad", "sans"],
      ["fontSize: 範囲内", "fontSize", 20, 20],
      ["fontSize: 下限 14 ちょうど", "fontSize", 14, 14],
      ["fontSize: 下限 13 は 14 に揃える", "fontSize", 13, 14],
      ["fontSize: 上限 24 ちょうど", "fontSize", 24, 24],
      ["fontSize: 上限 25 は 24 に揃える", "fontSize", 25, 24],
      ["fontSize: 上限 99 は 24 に揃える", "fontSize", 99, 24],
      ["fontSize: 小数は丸める", "fontSize", 19.5, 20],
      ["fontSize: 下限の外の小数も揃える", "fontSize", 13.4, 14],
      ["fontSize: 上限の外の小数も揃える", "fontSize", 24.4, 24],
      ["fontSize: 文字列は既定", "fontSize", "20", 18],
      ["fontSize: NaN は既定", "fontSize", NaN, 18],
      ["fontSize: Infinity は既定", "fontSize", Infinity, 18],
      ["contentWidth: 範囲内", "contentWidth", 973, 973],
      ["contentWidth: 下限 640 ちょうど", "contentWidth", 640, 640],
      ["contentWidth: 下限 639 は 640 に揃える", "contentWidth", 639, 640],
      ["contentWidth: 下限 1 は 640 に揃える", "contentWidth", 1, 640],
      ["contentWidth: 上限 1200 ちょうど", "contentWidth", 1200, 1200],
      ["contentWidth: 上限 1201 は 1200 に揃える", "contentWidth", 1201, 1200],
      ["contentWidth: 上限 5000 は 1200 に揃える", "contentWidth", 5000, 1200],
      ["contentWidth: Infinity は既定", "contentWidth", Infinity, 960],
      ["lineHeight: 刻み 0.05 に丸める", "lineHeight", 1.32, 1.3],
      ["lineHeight: 刻みに合う値", "lineHeight", 1.55, 1.55],
      ["lineHeight: 下限 1.3 ちょうど", "lineHeight", 1.3, 1.3],
      ["lineHeight: 下限 1.29 は 1.3 に揃える", "lineHeight", 1.29, 1.3],
      ["lineHeight: 下限 0.5 は 1.3 に揃える", "lineHeight", 0.5, 1.3],
      ["lineHeight: 上限 2.4 ちょうど", "lineHeight", 2.4, 2.4],
      ["lineHeight: 上限 2.41 は 2.4 に揃える", "lineHeight", 2.41, 2.4],
      ["lineHeight: 上限 9 は 2.4 に揃える", "lineHeight", 9, 2.4],
      ["lineHeight: 文字列は既定", "lineHeight", "1.55", 1.85],
      ["lineHeight: NaN は既定", "lineHeight", NaN, 1.85],
      ["lineHeight: Infinity は既定", "lineHeight", Infinity, 1.85],
      ["lineHeight: -Infinity は既定", "lineHeight", -Infinity, 1.85],
      ["headingFont: inherit", "headingFont", "inherit", "inherit"],
      ["headingFont: sans", "headingFont", "sans", "sans"],
      ["headingFont: serif", "headingFont", "serif", "serif"],
      ["headingFont: 未知の値は inherit", "headingFont", "bad", "inherit"],
      ["linkStyle: underline", "linkStyle", "underline", "underline"],
      ["linkStyle: color", "linkStyle", "color", "color"],
      ["linkStyle: 未知の値は color", "linkStyle", "bad", "color"],
      ["coverImage: show", "coverImage", "show", "show"],
      ["coverImage: hide", "coverImage", "hide", "hide"],
      ["coverImage: 未知の値は hide", "coverImage", "bad", "hide"],
      ["coverImage: 真偽値は hide", "coverImage", true, "hide"],
      ["borderRadius: square", "borderRadius", "square", "square"],
      ["borderRadius: rounded", "borderRadius", "rounded", "rounded"],
      ["borderRadius: 未知の値は rounded", "borderRadius", "bad", "rounded"],
      ["articleStyle: full", "articleStyle", "full", "full"],
      ["articleStyle: pictures", "articleStyle", "pictures", "pictures"],
      ["articleStyle: text", "articleStyle", "text", "text"],
      ["articleStyle: 未知の値は full", "articleStyle", "bad", "full"],
    ];
    for (const [name, key, input, expected] of cases) {
      it(name, () => assert.deepEqual(norm({ [key]: input }), { ...DEFAULTS, [key]: expected }));
    }
  });

  describe("同梱書体", () => {
    const FONT_KEYS = ["noto-sans-jp", "ibm-plex-sans-jp", "m-plus-2", "m-plus-rounded-1c", "murecho", "zen-kaku-gothic-new", "line-seed-jp"];

    it("FONTS は 7 書体の key を持つ", () => {
      assert.deepEqual(spec.FONTS.map(({ key }) => key), FONT_KEYS);
    });

    for (const key of FONT_KEYS) {
      it(`font ${key} を採る`, () => assert.deepEqual(norm({ font: key }), { ...DEFAULTS, font: key }));
      it(`headingFont ${key} を採る`, () => assert.deepEqual(norm({ headingFont: key }), { ...DEFAULTS, headingFont: key }));
    }
  });

  describe("複数項目", () => {
    it("明示した値と範囲外を揃えた値を同時に返す", () => {
      assert.deepEqual(norm({ theme: "dark", font: "serif", fontSize: 99, contentWidth: 1 }), { ...DEFAULTS, theme: "dark", font: "serif", fontSize: 24, contentWidth: 640 });
    });

    it("旧設定は値を保ち、新しい項目は既定値で補う", () => {
      assert.deepEqual(norm({ theme: "dark", font: "serif", fontSize: 19, contentWidth: 973 }), { ...DEFAULTS, theme: "dark", font: "serif", fontSize: 19, contentWidth: 973 });
    });

    it("未知のキーは捨てる", () => {
      assert.deepEqual(norm({ unknown: true }), DEFAULTS);
    });

    it("入力を変更しない", () => {
      const input = { fontSize: 99 };
      spec.normalizeAppearance(input);
      assert.deepEqual(input, { fontSize: 99 });
    });
  });
});

describe("PopupTabs.normalizeSubTabs", () => {
  const norm = G.PopupTabs.normalizeSubTabs;

  for (const id of ["tune", "youtube", "x", "instagram", "tiktok", "wikipedia", "amazon", "picker", "memo", "settings"]) {
    it(`親タブ ${id} のサブタブを残す`, () => assert.deepEqual(norm({ [id]: "sub" }), { [id]: "sub" }));
  }

  it("全ての親タブを同時に残す", () => {
    const all = { tune: "a", youtube: "b", x: "c", instagram: "d", tiktok: "e", wikipedia: "f", amazon: "j", picker: "g", memo: "h", settings: "i" };
    assert.deepEqual(norm(all), all);
  });

  it("複数の親タブを同時に残す", () => {
    assert.deepEqual(norm({ tune: "video", youtube: "watch_page" }), { tune: "video", youtube: "watch_page" });
  });

  it("1 文字のサブタブ id も残す（空文字の内側すれすれ）", () => {
    assert.deepEqual(norm({ tune: "a" }), { tune: "a" });
  });

  it("未知の親タブは捨てる", () => {
    assert.deepEqual(norm({ nope: "x" }), {});
  });

  it("有効な親タブと未知の親タブが混在すると有効な方だけ残す", () => {
    assert.deepEqual(norm({ tune: "video", nope: "x" }), { tune: "video" });
  });

  it("文字列でない値は捨てる", () => {
    assert.deepEqual(norm({ tune: 1 }), {});
  });

  it("空文字は捨てる", () => {
    assert.deepEqual(norm({ youtube: "" }), {});
  });

  it("入力を変更しない", () => {
    const input = { tune: "video", nope: 1 };
    norm(input);
    assert.deepEqual(input, { tune: "video", nope: 1 });
  });

  for (const [name, value] of [["undefined", undefined], ["null", null], ["文字列", "tune"], ["配列", ["tune"]], ["数値 0", 0], ["false", false]]) {
    it(`壊れた値（${name}）は空オブジェクト`, () => assert.deepEqual(norm(value), {}));
  }
});
