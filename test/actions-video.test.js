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

describe("VideoRotate.nextAngle", () => {
  const next = (current, op) => G.VideoRotate.nextAngle(current, op);

  it("右へ 90 度", () => { assert.equal(next(0, "right"), 90); });
  it("右へ回して 360 度は 0 度へ戻る", () => { assert.equal(next(270, "right"), 0); });
  it("左へ 90 度は 270 度", () => { assert.equal(next(0, "left"), 270); });
  it("左へ回して 90 度から 0 度へ", () => { assert.equal(next(90, "left"), 0); });
  it("reset はどの角度からも 0 度", () => { assert.equal(next(180, "reset"), 0); });
  it("未知の操作は 0 度", () => { assert.equal(next(90, "bogus"), 0); });
  it("90 の倍数でない角度は最も近い向きへ丸める", () => { assert.equal(next(100, "right"), 180); });
  it("数値でない角度は 0 度として扱う", () => { assert.equal(next("abc", "right"), 90); });
});

describe("VideoRotate.fitScale", () => {
  const fit = (boxW, boxH, videoW, videoH, angle) => G.VideoRotate.fitScale(boxW, boxH, videoW, videoH, angle);

  it("0 度と 180 度は縮尺なし", () => { assert.equal(fit(1280, 720, 1920, 1080, 180), 1); });
  it("枠いっぱいの 16:9 動画を 90 度回すと縦幅に合わせて縮む", () => { assert.equal(fit(1280, 720, 1920, 1080, 90), 0.5625); });
  it("270 度も 90 度と同じ縮尺", () => { assert.equal(fit(1280, 720, 1920, 1080, 270), 0.5625); });
  it("枠より横長に余白のある縦長動画は、回すと枠いっぱいに広がる", () => { assert.equal(fit(1280, 720, 1080, 1920, 90), 1.7778); });
  it("動画の実寸が未確定（0）なら枠の縦横比を使う", () => { assert.equal(fit(1280, 720, 0, 0, 90), 0.5625); });
  it("枠の寸法が 0 なら縮尺なし", () => { assert.equal(fit(0, 720, 1920, 1080, 90), 1); });
  it("枠の寸法が数値でなければ縮尺なし", () => { assert.equal(fit("abc", 720, 1920, 1080, 90), 1); });
});

describe("VideoRotate.normalizeOp", () => {
  it("3 つの操作だけを受け付ける", () => {
    assert.deepStrictEqual(["left", "right", "reset", "up", undefined].map((op) => G.VideoRotate.normalizeOp(op)), ["left", "right", "reset", "", ""]);
  });
});
