"use strict";

/**
 * src/lib/actions-video.js の黒帯除去 (VideoFill) の cognitive complexity が高い純粋関数のテスト。
 * targetAspect と computeTransform が対象（その他は cccc 基準以下のため書かない）。
 * 1 例 1 テスト。
 *
 * 実行: `bun test ./test/actions-video.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");

describe("VideoFill.targetAspect", () => {
  const aspect = (id) => G.VideoFill.targetAspect(id);

  describe("プリセット", () => {
    it("16:9", () => { assert.equal(aspect("16:9"), 16 / 9); });
    it("16:10", () => { assert.equal(aspect("16:10"), 16 / 10); });
    it("21:9", () => { assert.equal(aspect("21:9"), 2560 / 1080); });
    it("24:10", () => { assert.equal(aspect("24:10"), 24 / 10); });
    it("32:9", () => { assert.equal(aspect("32:9"), 32 / 9); });
    it("1920x1080", () => { assert.equal(aspect("1920x1080"), 1920 / 1080); });
    it("2560x1080", () => { assert.equal(aspect("2560x1080"), 2560 / 1080); });
    it("3440x1440", () => { assert.equal(aspect("3440x1440"), 3440 / 1440); });
    it("3840x1600", () => { assert.equal(aspect("3840x1600"), 3840 / 1600); });
    it("5120x1440", () => { assert.equal(aspect("5120x1440"), 5120 / 1440); });
  });

  describe("既定ターゲット 21:9 の比", () => {
    it("未知の id", () => { assert.equal(aspect("bogus"), 2560 / 1080); });
    it("undefined", () => { assert.equal(aspect(undefined), 2560 / 1080); });
    it("null", () => { assert.equal(aspect(null), 2560 / 1080); });
  });
});

describe("VideoFill.computeTransform", () => {
  const transform = (target, width, height, mode) => G.VideoFill.computeTransform(target, width, height, mode);

  describe("zoom", () => {
    it("16:9 動画を 21:9 モニターへ（一様に拡大）", () => { assert.equal(transform(2560 / 1080, 1920, 1080, "zoom"), "scale(1.333)"); });
    it("21:9 動画を 16:9 モニターへ（動画の方がワイド）", () => { assert.equal(transform(16 / 9, 2560, 1080, "zoom"), "scale(1.333)"); });
    it("縦横比が一致した動画", () => { assert.equal(transform(16 / 9, 1920, 1080, "zoom"), ""); });
    it("誤差 0.5% 以内の縦横比（補正しない縁）", () => { assert.equal(transform(1.78, 1920, 1080, "zoom"), ""); });
    it("極端に縦長の動画は MAX_SCALE で頭打ち", () => { assert.equal(transform(32 / 9, 900, 1600, "zoom"), "scale(4)"); });
    it("未知のモードは zoom として扱う", () => { assert.equal(transform(2560 / 1080, 1920, 1080, "bogus"), "scale(1.333)"); });
    it("モード未指定は zoom として扱う", () => { assert.equal(transform(2560 / 1080, 1920, 1080, undefined), "scale(1.333)"); });
  });

  describe("stretch", () => {
    it("横が不足（16:9 動画を 21:9 モニターへ）", () => { assert.equal(transform(2560 / 1080, 1920, 1080, "stretch"), "scaleX(1.333)"); });
    it("縦が不足（21:9 動画を 16:9 モニターへ）", () => { assert.equal(transform(16 / 9, 2560, 1080, "stretch"), "scaleY(1.333)"); });
    it("縦横比が一致した動画", () => { assert.equal(transform(16 / 9, 1920, 1080, "stretch"), ""); });
    it("誤差 0.01 以内の縦横比（補正しない縁）", () => { assert.equal(transform(1.78, 1920, 1080, "stretch"), ""); });
    it("横が極端に不足した動画は MAX_SCALE で頭打ち", () => { assert.equal(transform(32 / 9, 900, 1600, "stretch"), "scaleX(4)"); });
    it("縦が極端に不足した動画は MAX_SCALE で頭打ち", () => { assert.equal(transform(9 / 16, 3200, 900, "stretch"), "scaleY(4)"); });
  });

  describe("不正な寸法", () => {
    it("動画の幅が 0（zoom）", () => { assert.equal(transform(2560 / 1080, 0, 1080, "zoom"), ""); });
    it("動画の高さが 0（zoom）", () => { assert.equal(transform(2560 / 1080, 1920, 0, "zoom"), ""); });
    it("動画の寸法が metadata 未確定（0 x 0）（zoom）", () => { assert.equal(transform(2560 / 1080, 0, 0, "zoom"), ""); });
    it("動画の幅が負（zoom）", () => { assert.equal(transform(2560 / 1080, -1920, 1080, "zoom"), ""); });
    it("目標の比が NaN（zoom）", () => { assert.equal(transform(NaN, 1920, 1080, "zoom"), ""); });
    it("目標の比が 0（zoom）", () => { assert.equal(transform(0, 1920, 1080, "zoom"), ""); });
    it("目標の比が負（zoom）", () => { assert.equal(transform(-1, 1920, 1080, "zoom"), ""); });
    it("目標の比が数値でない文字列（zoom）", () => { assert.equal(transform("abc", 1920, 1080, "zoom"), ""); });
    it("不正な寸法は stretch でも空文字", () => { assert.equal(transform(2560 / 1080, 0, 0, "stretch"), ""); });
  });
});
