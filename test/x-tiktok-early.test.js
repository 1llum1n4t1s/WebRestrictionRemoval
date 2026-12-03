"use strict";

// x-early.js / tiktok-early.js の onEvaluate（保存値 → <html> の pre クラス）と起動ガード。
// pre クラスの失効後撤去は early-orphan.test.js が持つ。
// 押し下げ判定: onEvaluate は IIFE 内のメソッドで、<html> の classList を直接変える（cccc max=7）ため純粋関数へ移せない。
// 全 describe を「残す（src は取り出し不可）」とする。取り出し候補は x-early.js:65 / tiktok-early.js:64 の onEvaluate
// （保存値 → 付けるクラス一覧を返す純粋関数にできる）。

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadContentScript, FakeClassList } = require("./_content-harness.js");

const SITES = [
  {
    file: "x-early.js",
    guardKey: "__cpaXEarlyRunning",
    enabledKey: "xCleanerEnabled",
    featuresKey: "xCleanerFeatures",
    features: { hideRightPane: "__cpa-x-right-pane", hideTrends: "__cpa-x-trends", hideWhoToFollow: "__cpa-x-who-to-follow" },
    styleId: "__cpa-x-early-style",
  },
  {
    file: "tiktok-early.js",
    guardKey: "__cpaTtEarlyRunning",
    enabledKey: "tiktokCleanerEnabled",
    featuresKey: "tiktokCleanerFeatures",
    features: { hideComments: "__cpa-tt-comments", hideSuggested: "__cpa-tt-suggested" },
    styleId: "__cpa-tt-early-style",
  },
];

/** early script を読み込み、framework.setup に渡された設定と <html> の classList を返す。 */
const load = (site, { topFrame = true, guard = false } = {}) => {
  const classList = new FakeClassList();
  const window = guard ? { [site.guardKey]: true } : {};
  window.top = topFrame ? window : {};
  const setups = [];
  loadContentScript(site.file, {
    window,
    document: { documentElement: { classList } },
    __cpaEarlyFramework: { setup: (config) => setups.push(config) },
  });
  return { classList, setups, window };
};

for (const site of SITES) {
  describe(site.file, () => {
    describe("起動ガード", () => {
      it("a top frame registers one setup and marks itself running", () => {
        const { setups, window } = load(site);
        assert.deepStrictEqual([setups.length, window[site.guardKey]], [1, true]);
      });

      it("an iframe registers nothing", () => {
        const { setups } = load(site, { topFrame: false });
        assert.equal(setups.length, 0);
      });

      it("a second load registers nothing", () => {
        const { setups } = load(site, { guard: true });
        assert.equal(setups.length, 0);
      });
    });

    describe("setup の設定", () => {
      it("passes the style id, pre classes and storage keys", () => {
        const [config] = load(site).setups;
        assert.deepStrictEqual(
          { styleId: config.styleId, preClasses: config.preClasses, storageKeys: config.storageKeys },
          {
            styleId: site.styleId,
            preClasses: Object.values(site.features),
            storageKeys: [site.enabledKey, site.featuresKey],
          }
        );
      });

      it("hides nothing until a pre class is on html", () => {
        const [config] = load(site).setups;
        const bareRules = config.cssText.split("}").filter((rule) => rule && !/^html\./.test(rule));
        assert.deepStrictEqual(bareRules, []);
      });
    });

    describe("onEvaluate", () => {
      const evaluate = (stored, before = []) => {
        const { classList, setups } = load(site);
        for (const cls of before) classList.add(cls);
        setups[0].onEvaluate(stored);
        return classList.toArray();
      };
      const [firstKey, firstClass] = Object.entries(site.features)[0];

      for (const [key, cls] of Object.entries(site.features)) {
        it(`${key} on with the master on adds ${cls}`, () => {
          const stored = { [site.enabledKey]: true, [site.featuresKey]: { [key]: true } };
          assert.deepStrictEqual(evaluate(stored), [cls]);
        });
      }

      it("every feature on adds every pre class", () => {
        const features = Object.fromEntries(Object.keys(site.features).map((key) => [key, true]));
        const stored = { [site.enabledKey]: true, [site.featuresKey]: features };
        assert.deepStrictEqual(evaluate(stored), Object.values(site.features).sort());
      });

      it("the master off adds nothing even with a feature on", () => {
        const stored = { [site.enabledKey]: false, [site.featuresKey]: { [firstKey]: true } };
        assert.deepStrictEqual(evaluate(stored), []);
      });

      it("a truthy but non-true master is treated as off", () => {
        const stored = { [site.enabledKey]: "true", [site.featuresKey]: { [firstKey]: true } };
        assert.deepStrictEqual(evaluate(stored), []);
      });

      it("a truthy but non-true feature is treated as off", () => {
        const stored = { [site.enabledKey]: true, [site.featuresKey]: { [firstKey]: 1 } };
        assert.deepStrictEqual(evaluate(stored), []);
      });

      it("nothing stored adds nothing", () => {
        assert.deepStrictEqual(evaluate({}), []);
      });

      it("a features value that is not an object adds nothing", () => {
        const stored = { [site.enabledKey]: true, [site.featuresKey]: "hideRightPane" };
        assert.deepStrictEqual(evaluate(stored), []);
      });

      it("a null features value adds nothing", () => {
        const stored = { [site.enabledKey]: true, [site.featuresKey]: null };
        assert.deepStrictEqual(evaluate(stored), []);
      });

      it("a feature turned off removes the class it added before", () => {
        const stored = { [site.enabledKey]: true, [site.featuresKey]: { [firstKey]: false } };
        assert.deepStrictEqual(evaluate(stored, [firstClass]), []);
      });

      it("the master turned off removes every pre class", () => {
        const stored = { [site.enabledKey]: false, [site.featuresKey]: {} };
        assert.deepStrictEqual(evaluate(stored, Object.values(site.features)), []);
      });

      it("a class that is not a pre class stays", () => {
        const stored = { [site.enabledKey]: false };
        assert.deepStrictEqual(evaluate(stored, ["other-page-class"]), ["other-page-class"]);
      });
    });
  });
}
