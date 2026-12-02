"use strict";
// ゲーム画面拡大の純粋な計算（SearchFixer.GAME_CROP）。DOM を使う描画は youtube-game-crop-render.test.js が見る。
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
const Crop = context.SearchFixer.GAME_CROP;
// vm 内で作られたオブジェクトはプロトタイプが別物なので、比較は JSON 経由にする。
const plain = (value) => JSON.parse(JSON.stringify(value ?? null));
// 浮動小数の誤差を 0.1 未満の丸めで吸収する。
const rounded = (value) => Math.round(value * 10) / 10;

const SQUARE = { x: 0, y: 0, w: 0.5, h: 0.5 };

describe("normalizeRegion", () => {
  it("a region inside the video gets on: true", () => {
    assert.deepStrictEqual(plain(Crop.normalizeRegion({ x: 0.1, y: 0.2, w: 0.5, h: 0.4 })), { x: 0.1, y: 0.2, w: 0.5, h: 0.4, on: true });
  });

  it("a region that sticks out is cut at the edge of the video and keeps on: false", () => {
    assert.deepStrictEqual(plain(Crop.normalizeRegion({ x: 0.8, y: -0.5, w: 0.5, h: 0.5, on: false })), { x: 0.8, y: 0, w: 0.2, h: 0.5, on: false });
  });

  it("a region narrower than the minimum is rejected", () => {
    assert.equal(Crop.normalizeRegion({ x: 0, y: 0, w: 0.05, h: 0.5 }), null);
  });

  it("a region that becomes too small once cut at the edge is rejected", () => {
    assert.equal(Crop.normalizeRegion({ x: 0.95, y: 0, w: 0.5, h: 0.5 }), null);
  });

  for (const [name, bad] of [
    ["null", null], ["undefined", undefined], ["a string", "x"], ["a number", 1], ["an array", []],
    ["a string coordinate", { x: "0", y: 0, w: 1, h: 1 }], ["a NaN coordinate", { x: NaN, y: 0, w: 1, h: 1 }],
  ]) {
    it(`${name} is rejected`, () => {
      assert.equal(Crop.normalizeRegion(bad), null);
    });
  }
});

describe("regionFromPoints", () => {
  const FORWARD = { x: 0.1, y: 0.1, w: 0.5, h: 0.6, on: true };

  it("a drag from the top-left to the bottom-right", () => {
    assert.deepStrictEqual(plain(Crop.regionFromPoints({ x: 0.1, y: 0.1 }, { x: 0.6, y: 0.7 })), FORWARD);
  });

  it("a drag in the opposite direction gives the same region", () => {
    assert.deepStrictEqual(plain(Crop.regionFromPoints({ x: 0.6, y: 0.7 }, { x: 0.1, y: 0.1 })), FORWARD);
  });

  it("a click without a drag is not a region", () => {
    assert.equal(Crop.regionFromPoints({ x: 0.3, y: 0.3 }, { x: 0.3, y: 0.3 }), null);
  });
});

describe("normalizeStore", () => {
  it("keeps valid entries and drops invalid ones and the empty key", () => {
    const raw = { "@a": SQUARE, "@bad": { x: 0 }, "": { x: 0, y: 0, w: 1, h: 1 } };
    assert.deepStrictEqual(Object.keys(Crop.normalizeStore(raw)), ["@a"]);
  });

  it("null becomes an empty store", () => {
    assert.deepStrictEqual(plain(Crop.normalizeStore(null)), {});
  });

  it("an array becomes an empty store", () => {
    assert.deepStrictEqual(plain(Crop.normalizeStore([1, 2])), {});
  });

  describe("over the limit", () => {
    const many = {};
    for (let i = 0; i < Crop.MAX_ENTRIES + 5; i++) many[`@c${i}`] = SQUARE;
    const kept = Object.keys(Crop.normalizeStore(many));

    it("keeps at most the limit", () => {
      assert.equal(kept.length, Crop.MAX_ENTRIES);
    });

    it("drops the oldest entries first", () => {
      assert.equal(kept[0], "@c5");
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
});

describe("computeView", () => {
  const player = { width: 100, height: 100 };
  const ok = { left: 0, top: 0, width: 100, height: 100 };
  const region = { x: 0, y: 0, w: 0.5, h: 0.5 };

  describe("a 1920x1080 video that fills a 1280x720 player", () => {
    // 範囲は左 5%・上 8%・幅 70%・高さ 70% で 896x504。縦横比は保たれ、倍率は小さい方の軸に合わせる。
    const content = { left: 0, top: 0, width: 1280, height: 720 };
    const view = Crop.computeView({ x: 0.05, y: 0.08, w: 0.7, h: 0.7 }, content, { width: 1280, height: 720 });
    const centerX = (0.05 + 0.35) * 1280;
    const centerY = (0.08 + 0.35) * 720;

    it("scales by the tighter axis", () => {
      assert.equal(rounded(view.scale), rounded(Math.min(1280 / 896, 720 / 504)));
    });

    it("moves the center of the region to the center of the player horizontally", () => {
      assert.equal(rounded(view.translateX + view.scale * centerX), 640);
    });

    it("moves the center of the region to the center of the player vertically", () => {
      assert.equal(rounded(view.translateY + view.scale * centerY), 360);
    });

    it("clips with inset()", () => {
      assert.match(view.clip, /^inset\(/);
    });
  });

  describe("a 800x450 video centered (top 225) in a tall 800x900 player", () => {
    const box = { left: 0, top: 225, width: 800, height: 450 };
    const view = Crop.computeView({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, box, { width: 800, height: 900 });

    it("scales the 400-wide region to the player width", () => {
      assert.equal(rounded(view.scale), 2);
    });

    it("keeps the region center (400, 450 in player coordinates) horizontally", () => {
      assert.equal(rounded(box.left + view.translateX + view.scale * (400 - box.left)), 400);
    });

    it("keeps the region center (400, 450 in player coordinates) vertically", () => {
      assert.equal(rounded(box.top + view.translateY + view.scale * (450 - box.top)), 450);
    });
  });

  it("a letterboxed video clips in element coordinates and excludes the margin outside the element", () => {
    // 要素は 1000x600、映像は 1000x562.5 で上下に黒帯（18.75px）。映像全体の範囲なので clip は映像部分だけを残す。
    const box = { left: 0, top: 0, width: 1000, height: 600 };
    const content = { left: 0, top: 18.75, width: 1000, height: 562.5 };
    const view = Crop.computeView({ x: 0, y: 0, w: 1, h: 1 }, content, { width: 1000, height: 600 }, box);
    assert.equal(view.clip, "inset(18.75px 0px 18.75px 0px)");
  });

  it("a video with no width draws nothing", () => {
    assert.equal(Crop.computeView(region, { ...ok, width: 0 }, player), null);
  });

  it("a player with no height draws nothing", () => {
    assert.equal(Crop.computeView(region, ok, { width: 100, height: 0 }), null);
  });

  it("an invalid region draws nothing", () => {
    assert.equal(Crop.computeView({ x: 0 }, ok, player), null);
  });

  it("a missing video box draws nothing", () => {
    assert.equal(Crop.computeView(region, undefined, player), null);
  });
});
