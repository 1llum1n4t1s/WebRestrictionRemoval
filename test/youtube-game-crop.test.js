"use strict";
// ゲーム画面拡大の純粋な計算（共有部品 crop-core.js の __cpaCrop と、YouTube 固有の SearchFixer.GAME_CROP）。
// DOM を使う描画は youtube-game-crop-render.test.js、ハンドルでの調整と範囲エディタは crop-core.test.js が見る。
// cccc 基準: normalizeRegion / regionFromPoints / computeView は low（max <= 5）で新規には書かない。既存の検証は形だけ整えて残す。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const context = vm.createContext({ URL });
for (const file of ["src/shared/ui-localizer.js", "src/lib/actions-core.js", "src/lib/actions.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
}
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/content/crop-core.js"), "utf8"), context, { filename: "src/content/crop-core.js" });
const Crop = context.SearchFixer.GAME_CROP;
const Core = context.__cpaCrop;
// vm 内で作られたオブジェクトはプロトタイプが別物なので、比較は JSON 経由にする。
const plain = (value) => JSON.parse(JSON.stringify(value ?? null));

describe("normalizeRegion", () => {
  it("a region inside the video gets on: true", () => {
    assert.deepStrictEqual(plain(Core.normalizeRegion({ x: 0.1, y: 0.2, w: 0.5, h: 0.4 })), { x: 0.1, y: 0.2, w: 0.5, h: 0.4, on: true });
  });

  it("a region that sticks out is cut at the edge of the video and keeps on: false", () => {
    assert.deepStrictEqual(plain(Core.normalizeRegion({ x: 0.8, y: -0.5, w: 0.5, h: 0.5, on: false })), { x: 0.8, y: 0, w: 0.2, h: 0.5, on: false });
  });

  it("a region narrower than the minimum is rejected", () => {
    assert.equal(Core.normalizeRegion({ x: 0, y: 0, w: 0.05, h: 0.5 }), null);
  });

  it("a region that becomes too small once cut at the edge is rejected", () => {
    assert.equal(Core.normalizeRegion({ x: 0.95, y: 0, w: 0.5, h: 0.5 }), null);
  });

  it("null is rejected", () => { assert.equal(Core.normalizeRegion(null), null); });
  it("undefined is rejected", () => { assert.equal(Core.normalizeRegion(undefined), null); });
  it("a string is rejected", () => { assert.equal(Core.normalizeRegion("x"), null); });
  it("a number is rejected", () => { assert.equal(Core.normalizeRegion(1), null); });
  it("an array is rejected", () => { assert.equal(Core.normalizeRegion([]), null); });
  it("a string coordinate is rejected", () => { assert.equal(Core.normalizeRegion({ x: "0", y: 0, w: 1, h: 1 }), null); });
  it("a NaN coordinate is rejected", () => { assert.equal(Core.normalizeRegion({ x: NaN, y: 0, w: 1, h: 1 }), null); });
});

describe("regionFromPoints", () => {
  const FORWARD = { x: 0.1, y: 0.1, w: 0.5, h: 0.6, on: true };

  it("a drag from the top-left to the bottom-right", () => {
    assert.deepStrictEqual(plain(Core.regionFromPoints({ x: 0.1, y: 0.1 }, { x: 0.6, y: 0.7 })), FORWARD);
  });

  it("a drag in the opposite direction gives the same region", () => {
    assert.deepStrictEqual(plain(Core.regionFromPoints({ x: 0.6, y: 0.7 }, { x: 0.1, y: 0.1 })), FORWARD);
  });

  it("a click without a drag is not a region", () => {
    assert.equal(Core.regionFromPoints({ x: 0.3, y: 0.3 }, { x: 0.3, y: 0.3 }), null);
  });
});

describe("normalizeStore", () => {
  it("keeps valid entries and drops invalid ones and the empty key", () => {
    const raw = { "@a": { x: 0, y: 0, w: 0.5, h: 0.5 }, "@bad": { x: 0 }, "": { x: 0, y: 0, w: 1, h: 1 } };
    assert.deepStrictEqual(plain(Core.normalizeStore(raw)), { "@a": { x: 0, y: 0, w: 0.5, h: 0.5, on: true } });
  });

  it("null becomes an empty store", () => {
    assert.deepStrictEqual(plain(Core.normalizeStore(null)), {});
  });

  it("an array becomes an empty store", () => {
    assert.deepStrictEqual(plain(Core.normalizeStore([1, 2])), {});
  });

  describe("over the limit (100 entries)", () => {
    const store = (from, to) => {
      const entries = {};
      for (let i = from; i < to; i++) entries[`@c${i}`] = { x: 0, y: 0, w: 0.5, h: 0.5 };
      return entries;
    };
    const stored = (from, to) => {
      const entries = {};
      for (let i = from; i < to; i++) entries[`@c${i}`] = { x: 0, y: 0, w: 0.5, h: 0.5, on: true };
      return entries;
    };

    it("exactly the limit keeps every entry", () => {
      assert.deepStrictEqual(plain(Core.normalizeStore(store(0, 100))), stored(0, 100));
    });

    it("one over the limit drops the oldest entry", () => {
      assert.deepStrictEqual(plain(Core.normalizeStore(store(0, 101))), stored(1, 101));
    });

    it("five over the limit drops the five oldest entries", () => {
      assert.deepStrictEqual(plain(Core.normalizeStore(store(0, 105))), stored(5, 105));
    });
  });
});

describe("channelKey", () => {
  it("a /@handle path is lowercased", () => {
    assert.equal(Crop.channelKey("/@Patra"), "@patra");
  });

  it("a full URL with a /@handle path", () => {
    assert.equal(Crop.channelKey("https://www.youtube.com/@Patra/videos"), "@patra");
  });

  it("a /channel/UC… path is lowercased", () => {
    assert.equal(Crop.channelKey("/channel/UCabcdefghijklmnopqrstuv"), "channel/ucabcdefghijklmnopqrstuv");
  });

  it("a watch URL has no channel", () => {
    assert.equal(Crop.channelKey("/watch?v=abc"), null);
  });

  it("a legacy /user/ path has no channel", () => {
    assert.equal(Crop.channelKey("/user/foo"), null);
  });

  it("null has no channel", () => {
    assert.equal(Crop.channelKey(null), null);
  });

  it("undefined has no channel", () => { assert.equal(Crop.channelKey(undefined), null); });
  it("a number has no channel", () => { assert.equal(Crop.channelKey(5), null); });
  it("an object has no channel", () => { assert.equal(Crop.channelKey({}), null); });
  it("an empty string has no channel", () => { assert.equal(Crop.channelKey(""), null); });
  it("a blank string has no channel", () => { assert.equal(Crop.channelKey("   "), null); });
  it("a URL that cannot be parsed has no channel", () => { assert.equal(Crop.channelKey("http://"), null); });
  it("a bare /@ has no channel", () => { assert.equal(Crop.channelKey("/@"), null); });
  it("an empty handle before a slash has no channel", () => { assert.equal(Crop.channelKey("/@/x"), null); });
  it("a query string after the handle is ignored", () => { assert.equal(Crop.channelKey("/@a?x=1"), "@a"); });
  it("a hash after the handle is ignored", () => { assert.equal(Crop.channelKey("/@a#z"), "@a"); });
  it("a sub path after an uppercase handle is ignored and the handle is lowercased", () => { assert.equal(Crop.channelKey("/@A/B"), "@a"); });
  it("a percent-encoded handle is decoded", () => { assert.equal(Crop.channelKey("/@%E3%81%82"), "@あ"); });
  it("a channel id with exactly the minimum 20 characters after UC is accepted", () => {
    assert.equal(Crop.channelKey("/channel/UC12345678901234567890"), "channel/uc12345678901234567890");
  });
  it("a channel id one character short of the minimum has no channel", () => {
    assert.equal(Crop.channelKey("/channel/UC1234567890123456789"), null);
  });
  it("a channel id with - and _ keeps them and drops the sub path", () => {
    assert.equal(Crop.channelKey("/channel/UC-_abcdefghijklmnopqrs/videos"), "channel/uc-_abcdefghijklmnopqrs");
  });
  it("a m.youtube.com URL is read by its path", () => { assert.equal(Crop.channelKey("https://m.youtube.com/@Foo"), "@foo"); });

  // 現状の挙動の固定。壊れた % シーケンスの href（DOM 由来）で decodeURIComponent が投げる。
  it("a malformed percent sequence currently throws URIError", () => {
    assert.throws(() => Crop.channelKey("/@%E0%A4%A"), (error) => error.name === "URIError");
  });

  // 正しい挙動（保存対象外として null を返す）。実装の修正待ち。
  it("a malformed percent sequence has no channel", { skip: "decodeURIComponent が URIError を投げるバグ。src 修正後に有効化する" }, () => {
    assert.equal(Crop.channelKey("/@%E0%A4%A"), null);
  });
});

describe("computeView", () => {
  const player = { width: 100, height: 100 };
  const ok = { left: 0, top: 0, width: 100, height: 100 };
  const region = { x: 0, y: 0, w: 0.5, h: 0.5 };

  describe("a 1920x1080 video that fills a 1280x720 player", () => {
    // 範囲は左 5%・上 8%・幅 70%・高さ 70% で 896x504。縦横比は保たれ、倍率は小さい方の軸に合わせる。
    const content = { left: 0, top: 0, width: 1280, height: 720 };
    const view = Core.computeView({ x: 0.05, y: 0.08, w: 0.7, h: 0.7 }, content, { width: 1280, height: 720 });

    it("scales by the tighter axis, centers the region on the player and clips with inset()", () => {
      assert.deepStrictEqual(plain(view), {
        scale: 1.4286, translateX: -91.4286, translateY: -82.2857, clip: "inset(57.6px 320px 158.4px 64px)",
      });
    });
  });

  describe("a 800x450 video centered (top 225) in a tall 800x900 player", () => {
    const box = { left: 0, top: 225, width: 800, height: 450 };
    const view = Core.computeView({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, box, { width: 800, height: 900 });

    it("scales the 400-wide region to the player width and keeps its center (400, 450) in place", () => {
      assert.deepStrictEqual(plain(view), { scale: 2, translateX: -400, translateY: -225, clip: "inset(112.5px 200px 112.5px 200px)" });
    });
  });

  it("a letterboxed video clips in element coordinates and excludes the margin outside the element", () => {
    // 要素は 1000x600、映像は 1000x562.5 で上下に黒帯（18.75px）。映像全体の範囲なので clip は映像部分だけを残す。
    const box = { left: 0, top: 0, width: 1000, height: 600 };
    const content = { left: 0, top: 18.75, width: 1000, height: 562.5 };
    const view = Core.computeView({ x: 0, y: 0, w: 1, h: 1 }, content, { width: 1000, height: 600 }, box);
    assert.deepStrictEqual(plain(view), { scale: 1, translateX: 0, translateY: 0, clip: "inset(18.75px 0px 18.75px 0px)" });
  });

  it("a video with no width draws nothing", () => {
    assert.equal(Core.computeView(region, { ...ok, width: 0 }, player), null);
  });

  it("a player with no height draws nothing", () => {
    assert.equal(Core.computeView(region, ok, { width: 100, height: 0 }), null);
  });

  it("an invalid region draws nothing", () => {
    assert.equal(Core.computeView({ x: 0 }, ok, player), null);
  });

  it("a missing video box draws nothing", () => {
    assert.equal(Core.computeView(region, undefined, player), null);
  });
});
