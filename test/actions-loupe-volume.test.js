"use strict";

/**
 * src/lib/actions-loupe.js / actions-volume.js の cognitive complexity が高い純粋関数のテスト。
 * Loupe.formatLoupeError / VolumeBooster.percentToSliderPosition / VolumeBooster.classifyMesSource が対象。
 *
 * 実行: `bun test ./test/actions-loupe-volume.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");

describe("Loupe.formatLoupeError", () => {
  const cases = [
    ["タブが無い（no tab）", "no tab", "loupeErrorInvalidTab"],
    ["タブ ID が不正", "invalid-tab-id", "loupeErrorInvalidTab"],
    ["タブが見つからない", "Tab not found", "loupeErrorInvalidTab"],
    ["タブを探せない", "cannot find tab 12", "loupeErrorInvalidTab"],
    ["操作が許可されないページ", "The extension is not allowed on this page", "loupeErrorUnsupportedPage"],
    ["撮影できないページ", "Cannot capture this page", "loupeErrorUnsupportedPage"],
    ["chrome: ページ", "Cannot access contents of url chrome://newtab", "loupeErrorUnsupportedPage"],
    ["edge: ページ", "edge://settings", "loupeErrorUnsupportedPage"],
    ["file: ページ", "file:///C:/a.html", "loupeErrorUnsupportedPage"],
    ["about: ページ", "about:blank", "loupeErrorUnsupportedPage"],
    ["権限不足", "permission denied", "loupeErrorPermission"],
    ["撮影回数の上限", "MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND exceeded", "loupeErrorQuota"],
    ["クォータ超過", "Quota exceeded", "loupeErrorQuota"],
    ["想定外の文言", "something random", "loupeErrorUnknown"],
    ["空文字", "", "loupeErrorUnknown"],
    ["null", null, "loupeErrorUnknown"],
    ["undefined", undefined, "loupeErrorUnknown"],
    ["数値 0", 0, "loupeErrorUnknown"],
  ];
  for (const [name, code, expected] of cases) {
    it(name, () => {
      assert.equal(G.Loupe.formatLoupeError(code), expected);
    });
  }
});

describe("VolumeBooster.percentToSliderPosition", () => {
  const cases = [
    ["0%（下端）", 0, 0],
    ["50%（等倍より下）", 50, 50],
    ["100%（等倍。スライダー中央）", 100, 100],
    ["150%（上側 1/4）", 150, 125],
    ["200%（上側の中点）", 200, 150],
    ["300%（上端）", 300, 200],
    ["上限超えは上端へ丸める", 301, 200],
    ["負値は下端へ丸める", -5, 0],
    ["NaN は既定の 100%", NaN, 100],
    ["数値でない文字列は既定の 100%", "abc", 100],
    ["数値の文字列", "150", 125],
  ];
  for (const [name, percent, expected] of cases) {
    it(name, () => {
      assert.equal(G.VolumeBooster.percentToSliderPosition(percent), expected);
    });
  }
});

describe("VolumeBooster.classifyMesSource", () => {
  const PAGE = "https://example.com/watch";
  const classify = (src, crossOrigin, page = PAGE) => G.VolumeBooster.classifyMesSource(src, crossOrigin, page);

  describe("pending（ソース未確定）", () => {
    for (const [name, src] of [["空文字", ""], ["null", null], ["undefined", undefined], ["文字列でない値", 5]]) {
      it(name, () => {
        assert.equal(classify(src, null), "pending");
      });
    }
  });

  describe("safe", () => {
    it("blob: URL", () => {
      assert.equal(classify("blob:https://example.com/uuid-1234", null), "safe");
    });

    it("data: URL", () => {
      assert.equal(classify("data:audio/mp3;base64,AAAA", null), "safe");
    });

    it("same-origin で crossorigin=anonymous", () => {
      assert.equal(classify("https://example.com/media/a.mp4", "anonymous"), "safe");
    });

    it("cross-origin で crossorigin=anonymous", () => {
      assert.equal(classify("https://cdn.other.example/a.mp4", "anonymous"), "safe");
    });

    it("cross-origin で crossorigin=use-credentials", () => {
      assert.equal(classify("https://cdn.other.example/a.mp4", "use-credentials"), "safe");
    });
  });

  describe("probe（same-origin で crossorigin なし）", () => {
    it("絶対 URL", () => {
      assert.equal(classify("https://example.com/media/a.mp4", null), "probe");
    });

    it("相対 URL はページ基準で解決する", () => {
      assert.equal(classify("/media/a.mp4", null), "probe");
    });
  });

  describe("unsafe", () => {
    it("cross-origin で crossorigin なし", () => {
      assert.equal(classify("https://cdn.other.example/a.mp4", null), "unsafe");
    });

    it("crossorigin が空文字（未知値）", () => {
      assert.equal(classify("https://cdn.other.example/a.mp4", ""), "unsafe");
    });

    it("scheme だけ違う（http）", () => {
      assert.equal(classify("http://example.com/a.mp4", null), "unsafe");
    });

    it("サブドメインだけ違う", () => {
      assert.equal(classify("https://media.example.com/a.mp4", null), "unsafe");
    });

    it("解決できない URL", () => {
      assert.equal(classify("https://[invalid", null), "unsafe");
    });

    it("未知の scheme（ftp）", () => {
      assert.equal(classify("ftp://example.com/a.mp4", null), "unsafe");
    });

    it("javascript: URL", () => {
      assert.equal(classify("javascript:void(0)", null), "unsafe");
    });

    it("ページ URL が不正で crossorigin なし", () => {
      assert.equal(classify("https://cdn.other.example/a.mp4", null, "not a url"), "unsafe");
    });

    it("ページ URL が不正で same-origin 判定できない（crossorigin ありでも blob 以外は絶対 URL が解決できず unsafe）", () => {
      assert.equal(classify("https://cdn.other.example/a.mp4", "anonymous", "not a url"), "unsafe");
    });
  });
});
