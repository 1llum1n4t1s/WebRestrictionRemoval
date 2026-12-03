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
    ["数値 42（文字列化しても該当なし）", 42, "loupeErrorUnknown"],
    ["大文字小文字を区別しない（TAB NOT FOUND）", "TAB NOT FOUND", "loupeErrorInvalidTab"],
    ["大文字小文字を区別しない（Permission）", "Permission", "loupeErrorPermission"],
    ["Error オブジェクトは文字列化して判定", new Error("permission denied"), "loupeErrorPermission"],
    ["タブの語と権限の語が両方あるとタブが優先", "tab not found: permission denied", "loupeErrorInvalidTab"],
    ["非対応ページの語と権限の語が両方あると非対応ページが優先", "Cannot access chrome: permission denied", "loupeErrorUnsupportedPage"],
    ["権限の語と回数制限の語が両方あると権限が優先", "quota permission", "loupeErrorPermission"],
  ];
  for (const [name, code, expected] of cases) {
    it(name, () => {
      assert.equal(G.Loupe.formatLoupeError(code), expected);
    });
  }
});

describe("Loupe.decodeDataUrl", () => {
  const decode = (url) => {
    const r = G.Loupe.decodeDataUrl(url);
    return r && { mime: r.mime, text: Buffer.from(r.bytes).toString("latin1") };
  };
  const cases = [
    ["base64 の jpeg", "data:image/jpeg;base64,YWJj", { mime: "image/jpeg", text: "abc" }],
    ["base64 の png", "data:image/png;base64,YWJj", { mime: "image/png", text: "abc" }],
    ["base64 の webp", "data:image/webp;base64,YWJj", { mime: "image/webp", text: "abc" }],
    ["base64 の gif", "data:image/gif;base64,YWJj", { mime: "image/gif", text: "abc" }],
    ["画像以外の MIME は octet-stream", "data:text/html;base64,YWJj", { mime: "application/octet-stream", text: "abc" }],
    ["許可外の画像 MIME（svg）は octet-stream", "data:image/svg+xml;base64,YWJj", { mime: "application/octet-stream", text: "abc" }],
    ["前後に余分な文字がある MIME は octet-stream", "data:image/jpegx;base64,YWJj", { mime: "application/octet-stream", text: "abc" }],
    ["base64 でない本文はパーセント復号する", "data:image/png,a%20b", { mime: "image/png", text: "a b" }],
    ["パーセント復号は UTF-8 のバイト列にする", "data:image/png,%E3%81%82", { mime: "image/png", text: "ã\u0081\u0082" }],
    ["空の本文", "data:image/png;base64,", { mime: "image/png", text: "" }],
    ["data URL でない文字列は null", "not-a-data-url", null],
    ["MIME が無い data URL は null", "data:,abc", null],
    ["atob が拒否する本文は null", "data:image/jpeg;base64,***", null],
    ["不正なパーセント表記は null", "data:image/png,%E0%A4%A", null],
  ];
  for (const [name, url, expected] of cases) {
    it(name, () => {
      assert.deepStrictEqual(decode(url), expected);
    });
  }
});

describe("VolumeBooster.percentToSliderPosition", () => {
  const cases = [
    ["0%（下端）", 0, 0],
    ["50%（等倍より下）", 50, 50],
    ["99%（等倍の内側すれすれ）", 99, 99],
    ["100%（等倍。スライダー中央）", 100, 100],
    ["101%（等倍の外側すれすれ）", 101, 101],
    ["150%（上側 1/4）", 150, 125],
    ["200%（上側の中点）", 200, 150],
    ["299%（上端の内側すれすれ）", 299, 200],
    ["300%（上端）", 300, 200],
    ["上限超えは上端へ丸める", 301, 200],
    ["Infinity は既定の 100%", Infinity, 100],
    ["undefined は既定の 100%", undefined, 100],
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

    it("プロトコル相対 URL はページの scheme で解決する", () => {
      assert.equal(classify("//example.com/a.mp4", null), "probe");
    });

    it("crossorigin が undefined", () => {
      assert.equal(classify("https://example.com/a.mp4", undefined), "probe");
    });

    it("crossorigin が大文字（未知値）でも same-origin なら probe", () => {
      assert.equal(classify("/media/a.mp4", "ANONYMOUS"), "probe");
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

    it("ポートだけ違う", () => {
      assert.equal(classify("https://example.com:8443/a.mp4", null), "unsafe");
    });

    it("crossorigin が undefined の cross-origin", () => {
      assert.equal(classify("https://cdn.other.example/a.mp4", undefined), "unsafe");
    });

    it("file: URL は crossorigin ありでも unsafe", () => {
      assert.equal(classify("file:///a.mp4", "anonymous"), "unsafe");
    });

    it("ページ URL が不正で相対 URL は解決できず unsafe", () => {
      assert.equal(classify("/media/a.mp4", null, "not a url"), "unsafe");
    });

    it("ページ URL が不正だと絶対 URL の blob: も解決できず unsafe（base の解析失敗は例外）", () => {
      assert.equal(classify("blob:https://example.com/x", "anonymous", "not a url"), "unsafe");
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
