"use strict";
// 押し下げ判定: applySubscriptionsRelevant を search-fixer.js から切り出して動かす純粋寄りのテストで、これ以上押し下げられないため「残す」。
// Cases 対応表: describe「applySubscriptionsRelevant」の各 it が、全分岐・空・境界を 1 例ずつ覆う（欠落 0）。
// 登録フィードの「関連が強い」欄を隠す applySubscriptionsRelevant を、本番ソースの該当関数だけ切り出して検証する。
// 関数は search-fixer.js の IIFE 内にあり公開されていない（search-fixer.js は別担当の所有で取り出せない）ため、
// 切り出して実行する形を残している。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { SearchFixer } = require("./_load-actions");

const source = fs.readFileSync(path.join(__dirname, "../src/content/search-fixer.js"), "utf8");
const start = source.indexOf("  function applySubscriptionsRelevant(");
const fn = source.slice(start, source.indexOf("  function purgeFeedDistractions()", start));

const section = (title) => ({ title, hidden: false,
  querySelector(selector) {
    assert.equal(selector, "ytd-rich-shelf-renderer #rich-shelf-header h2");
    return this.title == null ? null : { textContent: this.title };
  },
  get classList() { return { toggle: (name, value) => {
    assert.equal(name, "__cpa-sfx-hide-subs-relevant"); this.hidden = value;
  } }; },
});

const TITLES = ["関連が強い", " Most relevant ", "ショート", "新しい順", null, "関連が強い動画について"];

const createPage = ({ hide = true, titles = TITLES } = {}) => {
  const sections = titles.map(section);
  const context = vm.createContext({ active: true,
    features: { ...SearchFixer.mergeFeatures({}), hideSubscriptionsRelevant: hide },
    location: { pathname: "/feed/subscriptions" }, document: { querySelectorAll: () => sections } });
  vm.runInContext(fn, context);
  return { sections, context,
    apply: (arg = "") => vm.runInContext(`applySubscriptionsRelevant(${arg})`, context),
    get hidden() { return sections.map((s) => s.hidden); } };
};

const NONE_HIDDEN = [false, false, false, false, false, false];

describe("applySubscriptionsRelevant", () => {
  describe("隠す対象", () => {
    it("既定（個別 OFF）では何も隠さない", () => {
      const page = createPage({ hide: false });
      page.apply();
      assert.deepEqual(page.hidden, NONE_HIDDEN);
    });

    it("見出しが「関連が強い」「Most relevant」の欄だけを隠す（前後の空白は無視、部分一致・見出し無しは隠さない）", () => {
      const page = createPage();
      page.apply();
      assert.deepEqual(page.hidden, [true, true, false, false, false, false]);
    });

    it("英語の見出しは大文字小文字を区別しない", () => {
      const page = createPage({ titles: ["MOST RELEVANT", "most relevant"] });
      page.apply();
      assert.deepEqual(page.hidden, [true, true]);
    });

    it("設定値が true 以外（真値でも）なら隠さない", () => {
      const page = createPage({ hide: 1 });
      page.apply();
      assert.deepEqual(page.hidden, NONE_HIDDEN);
    });

    it("遅延追加された欄にも適用する", () => {
      const page = createPage();
      page.apply();
      page.sections.push(section("関連が強い"));
      page.apply();
      assert.equal(page.sections.at(-1).hidden, true);
    });

    it("再利用されて見出しが変わった欄は再判定して復元する", () => {
      const page = createPage();
      page.apply();
      page.sections[0].title = "新しい順";
      page.apply();
      assert.equal(page.sections[0].hidden, false);
    });
  });

  describe("復元", () => {
    it("マスター OFF で復元する", () => {
      const page = createPage();
      page.apply();
      page.context.active = false;
      page.apply();
      assert.deepEqual(page.hidden, NONE_HIDDEN);
    });

    it("個別 OFF で復元する", () => {
      const page = createPage();
      page.apply();
      page.context.features.hideSubscriptionsRelevant = false;
      page.apply();
      assert.deepEqual(page.hidden, NONE_HIDDEN);
    });

    it("引数 false（終了時）で復元する", () => {
      const page = createPage();
      page.apply();
      page.apply("false");
      assert.deepEqual(page.hidden, NONE_HIDDEN);
    });
  });

  describe("対象ページ", () => {
    for (const pathname of ["/", "/results", "/watch", "/feed/subscriptions/shorts"]) {
      it(`${pathname} では隠さず、隠していた欄も復元する`, () => {
        const page = createPage();
        page.apply();
        page.context.location.pathname = pathname;
        page.apply();
        assert.deepEqual(page.hidden, NONE_HIDDEN);
      });
    }
  });
});
