"use strict";

/**
 * src/lib/actions-video.js の黒帯除去 (VideoFill) の cognitive complexity が高い純粋関数のテスト。
 * targetAspect と computeTransform が対象（その他は cccc 基準以下のため書かない）。
 *
 * 実行: `bun test ./test/actions-video.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");

const ULTRAWIDE = 2560 / 1080;

describe("VideoFill.targetAspect", () => {
  const known = [
    ["16:9", 16 / 9],
    ["16:10", 16 / 10],
    ["21:9", 2560 / 1080],
    ["24:10", 24 / 10],
    ["32:9", 32 / 9],
    ["1920x1080", 1920 / 1080],
    ["2560x1080", 2560 / 1080],
    ["3440x1440", 3440 / 1440],
    ["3840x1600", 3840 / 1600],
    ["5120x1440", 5120 / 1440],
  ];
  for (const [id, expected] of known) {
    it(`プリセット ${id}`, () => {
      assert.equal(G.VideoFill.targetAspect(id), expected);
    });
  }

  for (const [name, id] of [["未知の id", "bogus"], ["undefined", undefined], ["null", null]]) {
    it(`${name} は既定ターゲット 21:9 の比`, () => {
      assert.equal(G.VideoFill.targetAspect(id), ULTRAWIDE);
    });
  }
});

describe("VideoFill.computeTransform", () => {
  describe("zoom", () => {
    it("16:9 動画を 21:9 モニターへ（一様に拡大）", () => {
      assert.equal(G.VideoFill.computeTransform(ULTRAWIDE, 1920, 1080, "zoom"), "scale(1.333)");
    });

    it("21:9 動画を 16:9 モニターへ（動画の方がワイド）", () => {
      assert.equal(G.VideoFill.computeTransform(16 / 9, 2560, 1080, "zoom"), "scale(1.333)");
    });

    it("縦横比が一致した動画", () => {
      assert.equal(G.VideoFill.computeTransform(16 / 9, 1920, 1080, "zoom"), "");
    });

    it("誤差 0.5% 以内の縦横比（補正しない縁）", () => {
      assert.equal(G.VideoFill.computeTransform(1.78, 1920, 1080, "zoom"), "");
    });

    it("極端に縦長の動画は MAX_SCALE で頭打ち", () => {
      assert.equal(G.VideoFill.computeTransform(32 / 9, 900, 1600, "zoom"), "scale(4)");
    });

    it("未知のモードは zoom として扱う", () => {
      assert.equal(G.VideoFill.computeTransform(ULTRAWIDE, 1920, 1080, "bogus"), "scale(1.333)");
    });

    it("モード未指定は zoom として扱う", () => {
      assert.equal(G.VideoFill.computeTransform(ULTRAWIDE, 1920, 1080, undefined), "scale(1.333)");
    });
  });

  describe("stretch", () => {
    it("横が不足（16:9 動画を 21:9 モニターへ）", () => {
      assert.equal(G.VideoFill.computeTransform(ULTRAWIDE, 1920, 1080, "stretch"), "scaleX(1.333)");
    });

    it("縦が不足（21:9 動画を 16:9 モニターへ）", () => {
      assert.equal(G.VideoFill.computeTransform(16 / 9, 2560, 1080, "stretch"), "scaleY(1.333)");
    });

    it("縦横比が一致した動画", () => {
      assert.equal(G.VideoFill.computeTransform(16 / 9, 1920, 1080, "stretch"), "");
    });

    it("誤差 0.01 以内の縦横比（補正しない縁）", () => {
      assert.equal(G.VideoFill.computeTransform(1.78, 1920, 1080, "stretch"), "");
    });

    it("横が極端に不足した動画は MAX_SCALE で頭打ち", () => {
      assert.equal(G.VideoFill.computeTransform(32 / 9, 900, 1600, "stretch"), "scaleX(4)");
    });

    it("縦が極端に不足した動画は MAX_SCALE で頭打ち", () => {
      assert.equal(G.VideoFill.computeTransform(9 / 16, 3200, 900, "stretch"), "scaleY(4)");
    });
  });

  describe("不正な寸法", () => {
    const invalid = [
      ["動画の幅が 0", [ULTRAWIDE, 0, 1080]],
      ["動画の高さが 0", [ULTRAWIDE, 1920, 0]],
      ["動画の寸法が metadata 未確定（0 x 0）", [ULTRAWIDE, 0, 0]],
      ["動画の幅が負", [ULTRAWIDE, -1920, 1080]],
      ["目標の比が NaN", [NaN, 1920, 1080]],
      ["目標の比が 0", [0, 1920, 1080]],
      ["目標の比が負", [-1, 1920, 1080]],
      ["目標の比が数値でない文字列", ["abc", 1920, 1080]],
    ];
    for (const [name, [target, w, h]] of invalid) {
      it(`${name}（zoom）`, () => {
        assert.equal(G.VideoFill.computeTransform(target, w, h, "zoom"), "");
      });
    }

    it("不正な寸法は stretch でも空文字", () => {
      assert.equal(G.VideoFill.computeTransform(ULTRAWIDE, 0, 0, "stretch"), "");
    });
  });
});
