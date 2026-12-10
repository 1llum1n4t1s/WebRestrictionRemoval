"use strict";
// 共有部品 crop-core.js の、ハンドルでの調整に使う純粋な計算（resizeRegion / moveRegion / snapValue / hitTest）。
// 範囲の正規化と拡大の変換は youtube-game-crop.test.js、範囲エディタの操作は youtube-game-crop-render.test.js が見る。
// 判定: 残す。掴んだ辺だけが動く・反転しない・最小の大きさを保つ、という調整の不変条件はここでしか固定できない。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/content/crop-core.js"), "utf8"), context, { filename: "src/content/crop-core.js" });
const Core = context.__cpaCrop;
// vm 内で作られたオブジェクトはプロトタイプが別物なので、比較は JSON 経由にする。
const plain = (value) => JSON.parse(JSON.stringify(value ?? null));
const REGION = { x: 0.25, y: 0.25, w: 0.5, h: 0.5, on: true };

describe("resizeRegion", () => {
  it("a corner handle moves its two edges and keeps the opposite corner", () => {
    assert.deepStrictEqual(plain(Core.resizeRegion(REGION, "se", { x: 0.9, y: 0.8 })), { x: 0.25, y: 0.25, w: 0.65, h: 0.55, on: true });
  });
  it("an edge handle moves only that edge", () => {
    assert.deepStrictEqual(plain(Core.resizeRegion(REGION, "w", { x: 0.1, y: 0.9 })), { x: 0.1, y: 0.25, w: 0.65, h: 0.5, on: true });
  });
  it("dragging an edge past the opposite edge stops at the minimum size without flipping", () => {
    const r = plain(Core.resizeRegion(REGION, "e", { x: 0, y: 0.5 }));
    assert.equal(r.x, 0.25);
    assert.ok(Math.abs(r.w - Core.MIN_SIZE) < 1e-9, "最小の大きさ（浮動小数の誤差は許す）");
  });
  it("dragging beyond the video is clamped to its edge", () => {
    const r = plain(Core.resizeRegion(REGION, "nw", { x: -2, y: -2 }));
    assert.deepStrictEqual([r.x, r.y, r.w, r.h], [0, 0, 0.75, 0.75]);
  });
  it("the minimum-size result survives normalizeRegion despite float error", () => {
    const shrunk = Core.resizeRegion({ x: 0.3, y: 0.3, w: 0.4, h: 0.4, on: true }, "nw", { x: 0.9, y: 0.9 });
    assert.notEqual(Core.normalizeRegion(shrunk), null);
  });
});

describe("moveRegion", () => {
  it("moves without changing the size", () => {
    assert.deepStrictEqual(plain(Core.moveRegion(REGION, 0.1, -0.05)), { x: 0.35, y: 0.2, w: 0.5, h: 0.5, on: true });
  });
  it("stops at the edges of the video", () => {
    const r = plain(Core.moveRegion(REGION, 5, -5));
    assert.deepStrictEqual([r.x, r.y], [0.5, 0]);
  });
});

describe("snapValue", () => {
  it("snaps to 0 and 1 within 10px of the edge", () => {
    assert.deepStrictEqual([Core.snapValue(0.01, 800), Core.snapValue(0.99, 800)], [0, 1]);
  });
  it("leaves values farther than 10px from the edge", () => {
    assert.deepStrictEqual([Core.snapValue(0.02, 800), Core.snapValue(0.5, 800)], [0.02, 0.5]);
  });
  it("leaves the value when the size is unknown", () => {
    assert.equal(Core.snapValue(0.001, 0), 0.001);
  });
});

describe("snapMoved", () => {
  const box = { width: 800, height: 450 };
  it("snaps a moved region's edge to the video edge and keeps its size", () => {
    const r = plain(Core.snapMoved({ x: 0.005, y: 0.4, w: 0.5, h: 0.5 }, box));
    assert.deepStrictEqual([r.x, r.w], [0, 0.5]);
  });
  it("snaps the far edge too", () => {
    const r = plain(Core.snapMoved({ x: 0.495, y: 0.25, w: 0.5, h: 0.5 }, box));
    assert.deepStrictEqual([r.x, r.w], [0.5, 0.5]);
  });
});

describe("hitTest", () => {
  const rect = { left: 100, top: 100, right: 300, bottom: 200 };
  it("a corner within 14px hits the corner handle", () => {
    assert.equal(Core.hitTest(rect, 110, 108), "nw");
  });
  it("the middle of an edge hits the edge handle", () => {
    assert.deepStrictEqual([Core.hitTest(rect, 200, 100), Core.hitTest(rect, 300, 150)], ["n", "e"]);
  });
  it("a handle can be grabbed from outside the region", () => {
    assert.equal(Core.hitTest(rect, 308, 207), "se");
  });
  it("the inside of the region moves it", () => {
    assert.equal(Core.hitTest(rect, 200, 150), "move");
  });
  it("outside the region and the handles hits nothing", () => {
    assert.equal(Core.hitTest(rect, 50, 50), null);
  });
});
