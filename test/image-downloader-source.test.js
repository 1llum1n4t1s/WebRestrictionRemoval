"use strict";

// image-downloader.js の「対象にできる画像か」の判定
// （passesSizeThreshold / collectSrcsetCandidates / isVisible / hasVisibleXPhotoBackground / readImageSrcOrNull）。
// computed style・矩形・属性はテストが指定する。実ブラウザの srcset 解決・描画は未検証。

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createEnv } = require("./_image-downloader-env.js");

const X_SRC = "https://pbs.twimg.com/media/ABC?format=jpg&name=small";
const X_LARGE_BG = 'url("https://pbs.twimg.com/media/ABC?format=jpg&name=large")';
const BOX = { left: 0, top: 0, width: 100, height: 100 };

describe("image-downloader.js image eligibility", () => {
  describe("passesSizeThreshold", () => {
    const { api } = createEnv();
    for (const [name, img, expected] of [
      ["naturalWidth exactly 200", { naturalWidth: 200 }, true],
      ["width exactly 200", { width: 200 }, true],
      ["clientWidth exactly 200", { clientWidth: 200 }, true],
      ["naturalHeight exactly 200", { naturalHeight: 200 }, true],
      ["height exactly 200", { height: 200 }, true],
      ["clientHeight exactly 200", { clientHeight: 200 }, true],
      ["a wide but short image", { naturalWidth: 400, naturalHeight: 50 }, true],
      ["a tall but narrow image", { naturalWidth: 50, naturalHeight: 400 }, true],
      ["every side just under 200", { naturalWidth: 199, width: 199, clientWidth: 199, naturalHeight: 199, height: 199, clientHeight: 199 }, false],
      ["no size information", {}, false],
      ["zero sizes", { naturalWidth: 0, naturalHeight: 0 }, false],
    ]) {
      it(`${name} is ${expected ? "large enough" : "too small"}`, () => {
        assert.equal(api.passesSizeThreshold(img), expected);
      });
    }
  });

  describe("collectSrcsetCandidates", () => {
    const { api } = createEnv();
    const A = "https://x.test/a.jpg";
    const B = "https://x.test/b.jpg";
    const C = "https://x.test/c.jpg";

    it("without srcset it returns the current src alone", () => {
      assert.deepStrictEqual(api.collectSrcsetCandidates({ currentSrc: A, src: B }), [A]);
    });

    it("without srcset or currentSrc it falls back to src", () => {
      assert.deepStrictEqual(api.collectSrcsetCandidates({ src: B }), [B]);
    });

    it("without any source it returns nothing", () => {
      assert.deepStrictEqual(api.collectSrcsetCandidates({}), []);
    });

    it("width descriptors are sorted largest first", () => {
      assert.deepStrictEqual(api.collectSrcsetCandidates({ srcset: `${A} 320w, ${B} 1080w, ${C} 640w` }), [B, C, A]);
    });

    it("pixel density descriptors are sorted largest first, decimals included", () => {
      assert.deepStrictEqual(api.collectSrcsetCandidates({ srcset: `${A} 1x, ${B} 2.5x, ${C} 2x` }), [B, C, A]);
    });

    it("the current src is appended when the srcset lacks it", () => {
      assert.deepStrictEqual(api.collectSrcsetCandidates({ srcset: `${A} 100w, ${B} 200w`, currentSrc: C }), [B, A, C]);
    });

    it("the current src is not repeated when the srcset has it", () => {
      assert.deepStrictEqual(api.collectSrcsetCandidates({ srcset: `${A} 100w, ${B} 200w`, currentSrc: A }), [B, A]);
    });

    it("entries without a valid descriptor are skipped", () => {
      assert.deepStrictEqual(api.collectSrcsetCandidates({ srcset: `${A}, ${B} 200w, ${C} wide` }), [B]);
    });

    it("extra whitespace around entries is ignored", () => {
      assert.deepStrictEqual(api.collectSrcsetCandidates({ srcset: `  ${A}   100w  ,   ${B} 200w ` }), [B, A]);
    });

    it("a srcset with no valid entry falls back to the current src", () => {
      assert.deepStrictEqual(api.collectSrcsetCandidates({ srcset: "garbage", currentSrc: A }), [A]);
    });

    it("a srcset with no valid entry and no fallback returns nothing", () => {
      assert.deepStrictEqual(api.collectSrcsetCandidates({ srcset: "garbage" }), []);
    });

    // 既知の不具合（修正対象外）: srcset をすべてのカンマで分割するため、URL 自体にカンマを含む候補が壊れる。
    it.skip("a URL that contains a comma stays whole (known defect: srcset is split on every comma)", () => {
      const comma = "https://x.test/w_100,h_100/a.jpg";
      assert.deepStrictEqual(api.collectSrcsetCandidates({ srcset: `${comma} 100w, ${B} 200w` }), [B, comma]);
    });

    // 上の不具合の現状を固定する。skip を外して修正したら、このテストごと削除する。
    it("a URL that contains a comma is currently cut at the comma into a broken fragment (bug: srcset is split on every comma)", () => {
      const comma = "https://x.test/w_100,h_100/a.jpg";
      assert.deepStrictEqual(api.collectSrcsetCandidates({ srcset: `${comma} 100w, ${B} 200w` }), [B, "h_100/a.jpg"]);
    });
  });

  describe("isVisible", () => {
    const visibleEl = (env) => env.element("div");

    it("nothing is not visible", () => {
      const { api } = createEnv();
      assert.equal(api.isVisible(null), false);
    });

    it("an element detached from the document is not visible", () => {
      const env = createEnv();
      const el = visibleEl(env);
      el.remove();
      assert.equal(env.api.isVisible(el), false);
    });

    it("an element without a layout parent is not visible", () => {
      const env = createEnv();
      const el = visibleEl(env);
      el.offsetParent = null;
      assert.equal(env.api.isVisible(el), false);
    });

    it("a fixed element without a layout parent is visible", () => {
      const env = createEnv();
      const el = visibleEl(env);
      el.offsetParent = null;
      el.computed.position = "fixed";
      assert.equal(env.api.isVisible(el), true);
    });

    it("display none is not visible", () => {
      const env = createEnv();
      const el = visibleEl(env);
      el.computed.display = "none";
      assert.equal(env.api.isVisible(el), false);
    });

    it("visibility hidden is not visible", () => {
      const env = createEnv();
      const el = visibleEl(env);
      el.computed.visibility = "hidden";
      assert.equal(env.api.isVisible(el), false);
    });

    it("opacity 0 is not visible", () => {
      const env = createEnv();
      const el = visibleEl(env);
      el.computed.opacity = "0";
      assert.equal(env.api.isVisible(el), false);
    });

    it("a faint but non-zero opacity is visible", () => {
      const env = createEnv();
      const el = visibleEl(env);
      el.computed.opacity = "0.01";
      assert.equal(env.api.isVisible(el), true);
    });

    it("a normal element is visible and its style is read once", () => {
      const env = createEnv();
      const el = visibleEl(env);
      assert.deepStrictEqual({ visible: env.api.isVisible(el), reads: env.styleReads.length }, { visible: true, reads: 1 });
    });
  });

  describe("hasVisibleXPhotoBackground", () => {
    /** X の写真: 透明な img と、同じ写真を背景にした兄弟 div。 */
    const photo = ({ site = "x", imgSrc = X_SRC, background = X_LARGE_BG, bgRect = BOX } = {}) => {
      const env = createEnv({ site });
      const frame = env.element("div", { attrs: { "data-testid": "tweetPhoto" } });
      const img = env.image({ src: imgSrc, parent: frame });
      img.computed.opacity = "0";
      const bg = env.element("div", { parent: frame });
      bg.rect = bgRect;
      bg.computed.backgroundImage = background;
      return { env, frame, img, bg };
    };

    it("a transparent image with a visible background of the same photo qualifies", () => {
      const { env, img } = photo();
      assert.equal(env.api.hasVisibleXPhotoBackground(img), true);
    });

    it("an unquoted background url qualifies", () => {
      const { env, img } = photo({ background: "url(https://pbs.twimg.com/media/ABC?format=jpg&name=large)" });
      assert.equal(env.api.hasVisibleXPhotoBackground(img), true);
    });

    it("a single-quoted background url qualifies", () => {
      const { env, img } = photo({ background: "url('https://pbs.twimg.com/media/ABC?format=jpg&name=large')" });
      assert.equal(env.api.hasVisibleXPhotoBackground(img), true);
    });

    it("a matching background after a non-matching sibling qualifies", () => {
      const { env, frame, img, bg } = photo();
      const other = env.element("div", { parent: frame });
      other.rect = BOX;
      frame.children = [img, other, bg];
      assert.equal(env.api.hasVisibleXPhotoBackground(img), true);
    });

    it("other sites never qualify", () => {
      const { env, img } = photo({ site: "tiktok" });
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("an image that is not transparent does not qualify", () => {
      const { env, img } = photo();
      img.computed.opacity = "1";
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("an image outside a tweet photo does not qualify", () => {
      const { env, img, frame } = photo();
      frame.setAttribute("data-testid", "other");
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("an image that is not an X post photo does not qualify", () => {
      const { env, img } = photo({ imgSrc: "https://example.com/a.jpg" });
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("a hidden image (display none) does not qualify", () => {
      const { env, img } = photo();
      img.computed.display = "none";
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("an ancestor with hidden visibility does not qualify", () => {
      const { env, img, frame } = photo();
      frame.computed.visibility = "hidden";
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("an ancestor that is fully transparent does not qualify", () => {
      const { env, img, frame } = photo();
      frame.computed.opacity = "0";
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("a background of a different photo does not qualify", () => {
      const { env, img } = photo({ background: 'url("https://pbs.twimg.com/media/OTHER?format=jpg&name=large")' });
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("a sibling without a background image does not qualify", () => {
      const { env, img } = photo({ background: "none" });
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("a background from outside X's image CDN does not qualify", () => {
      const { env, img } = photo({ background: 'url("https://example.com/media/ABC?format=jpg&name=large")' });
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("a background element with no width does not qualify", () => {
      const { env, img } = photo({ bgRect: { left: 0, top: 0, width: 0, height: 100 } });
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("a background element with no height does not qualify", () => {
      const { env, img } = photo({ bgRect: { left: 0, top: 0, width: 100, height: 0 } });
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("a hidden background element does not qualify", () => {
      const { env, img, bg } = photo();
      bg.computed.display = "none";
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });

    it("a photo whose only child is the image does not qualify", () => {
      const { env, img, bg } = photo();
      bg.remove();
      assert.equal(env.api.hasVisibleXPhotoBackground(img), false);
    });
  });

  describe("readImageSrcOrNull", () => {
    const card = (env) => env.element("div");

    it("nothing yields null", () => {
      const env = createEnv();
      assert.equal(env.api.readImageSrcOrNull(null), null);
    });

    it("a detached image yields null", () => {
      const env = createEnv();
      const img = env.image({ src: "https://x.test/a.jpg", parent: card(env) });
      img.remove();
      assert.equal(env.api.readImageSrcOrNull(img), null);
    });

    it("an image without a source yields null", () => {
      const env = createEnv();
      const img = env.image({ src: "", parent: card(env) });
      assert.equal(env.api.readImageSrcOrNull(img), null);
    });

    it("a data URI yields null", () => {
      const env = createEnv();
      const img = env.image({ src: "data:image/png;base64,AAAA", parent: card(env) });
      assert.equal(env.api.readImageSrcOrNull(img), null);
    });

    it("the current src wins over src", () => {
      const env = createEnv();
      const img = env.image({ src: "https://x.test/current.jpg", parent: card(env) });
      img.src = "https://x.test/plain.jpg";
      assert.equal(env.api.readImageSrcOrNull(img), "https://x.test/current.jpg");
    });

    it("src is used when there is no current src", () => {
      const env = createEnv();
      const img = env.image({ src: "https://x.test/plain.jpg", parent: card(env) });
      img.currentSrc = "";
      assert.equal(env.api.readImageSrcOrNull(img), "https://x.test/plain.jpg");
    });

    it("a too-small image yields null without reading its style", () => {
      const env = createEnv();
      const img = env.image({ src: "https://x.test/a.jpg", width: 100, height: 100, parent: card(env) });
      assert.deepStrictEqual({ result: env.api.readImageSrcOrNull(img), reads: env.styleReads.length }, { result: null, reads: 0 });
    });

    it("a hidden image yields null", () => {
      const env = createEnv();
      const img = env.image({ src: "https://x.test/a.jpg", parent: card(env) });
      img.computed.display = "none";
      assert.equal(env.api.readImageSrcOrNull(img), null);
    });

    it("a visible large image yields its src", () => {
      const env = createEnv();
      const img = env.image({ src: "https://x.test/a.jpg", parent: card(env) });
      assert.equal(env.api.readImageSrcOrNull(img), "https://x.test/a.jpg");
    });

    it("a transparent X image backed by a visible photo background yields its src", () => {
      const env = createEnv({ site: "x" });
      const frame = env.element("div", { attrs: { "data-testid": "tweetPhoto" } });
      const img = env.image({ src: X_SRC, parent: frame });
      img.computed.opacity = "0";
      const bg = env.element("div", { parent: frame });
      bg.rect = BOX;
      bg.computed.backgroundImage = X_LARGE_BG;
      assert.equal(env.api.readImageSrcOrNull(img), X_SRC);
    });
  });
});
