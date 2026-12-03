"use strict";

// amazon-ranking-jump.js（ランキング移動ボタン）と amazon-merchant-info.js（販売元・出荷元バッジ）。
// ScanRunner は render / cleanup を直接呼ぶ偽物にし、CleanerCore は購読設定を捕まえる偽物にする。
// セレクタは定数から引いて偽 DOM に登録するため、「セレクタが実 Amazon の HTML に当たるか」は未検証（実ブラウザ要）。
// 押し下げ判定: 両 src は ScanRunner の render/cleanup が DOM を直接読み書きする IIFE 内の関数で、
// 純粋部分は「リンク選択」「isInternal 判定」程度。いずれも DOM 取得と一体のため全テスト「残す（src は取り出し不可）」。
// 取り出し候補: amazon-ranking-jump.js の移動先選択（最後の細分類リンク優先）、amazon-merchant-info.js の isInternal 判定。
// 重複は無く、削除したテストは無い。

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions.js");
const { loadContentScript, FakeNode, createFakeDocument } = require("./_content-harness.js");

const RANKING = G.AmazonRankingJump;
const MERCHANT = G.AmazonMerchantInfo;
const RANKING_ROOT = RANKING.ROOT_CLASS;
const MERCHANT_ROOT = MERCHANT.ROOT_CLASS;

const SUB_HREF = "https://www.amazon.co.jp/gp/bestsellers/electronics/19349884051/ref=pd_zg_hrsr_electronics";
const OTHER_SUB_HREF = "https://www.amazon.co.jp/gp/bestsellers/kitchen/2189052051/ref=pd_zg_hrsr_kitchen";
const BROAD_HREF = "https://www.amazon.co.jp/gp/bestsellers/electronics/ref=pd_zg_ts_electronics";

const createEnv = (file, { guard = false, topFrame = true } = {}) => {
  const document = createFakeDocument();
  const window = guard ? { [file === "amazon-ranking-jump.js" ? "__cpaAmazonRankingJumpRunning" : "__cpaAmazonMerchantInfoRunning"]: true } : {};
  window.top = topFrame ? window : {};
  const subscriptions = [];
  const runners = [];
  const globals = {
    window, document,
    AmazonRankingJump: RANKING,
    AmazonMerchantInfo: MERCHANT,
    StorageKeys: G.StorageKeys,
    Actions: G.Actions,
    CleanerCore: { subscribeBoolean: (config) => subscriptions.push(config) },
    ScanRunner: {
      create: (config) => {
        const runner = { config, started: 0, stopped: 0, start() { this.started++; config.render(); }, stop() { this.stopped++; config.cleanup(); } };
        runners.push(runner);
        return runner;
      },
      safeMsg: (_key, fallback) => fallback,
    },
  };
  loadContentScript(file, globals);
  return {
    document, subscriptions, runners,
    toggle: (enabled) => subscriptions[0].onUpdate(enabled),
    render: () => runners[0].config.render(),
  };
};

/** body に取り付けた id 付きの要素を作り、document の id 検索から見えるようにする。 */
const attach = (h, tag = "div", id) => {
  const node = new FakeNode(tag);
  if (id) node.setAttribute("id", id);
  h.document.body.append(node);
  return node;
};

const rankingAnchor = (href, text) => {
  const anchor = new FakeNode("a");
  anchor.href = href;
  anchor.textContent = text;
  return anchor;
};

/** 商品詳細コンテナを登録し、中のランキングリンクを返す。 */
const setContainer = (h, selector, anchors) => {
  const container = attach(h);
  container.keyed.set(RANKING.BESTSELLER_LINK_SELECTOR, anchors);
  h.document.keyed.set(selector, [container]);
  return container;
};

/** 最初の remove だけ例外にし、2 回目以降は本来の削除を行う（detached 要素の再現）。 */
const failOnce = (node) => {
  const original = node.remove.bind(node);
  let failed = false;
  node.remove = () => { if (!failed) { failed = true; throw new Error("detached"); } original(); };
};

const buttons = (h) => h.document.documentElement.querySelectorAll(`.${RANKING_ROOT}`);
const panels = (h) => h.document.documentElement.querySelectorAll(`.${MERCHANT_ROOT}`);

describe("amazon-ranking-jump.js", () => {
  const rankingEnv = (options) => createEnv("amazon-ranking-jump.js", options);
  const [DETAIL_FIRST, DETAIL_SECOND] = RANKING.DETAIL_CONTAINER_SELECTORS;

  describe("起動と購読", () => {
    it("a top frame subscribes once with the ranking key and action", () => {
      const { subscriptions } = rankingEnv();
      assert.deepStrictEqual(
        subscriptions.map(({ masterKey, applyAction }) => ({ masterKey, applyAction })),
        [{ masterKey: G.StorageKeys.AMAZON_RANKING_JUMP_ENABLED, applyAction: G.Actions.APPLY_AMAZON_RANKING_JUMP_CS }]
      );
    });

    it("a second load subscribes nothing", () => {
      assert.deepStrictEqual(rankingEnv({ guard: true }).subscriptions, []);
    });

    it("an iframe subscribes nothing", () => {
      assert.deepStrictEqual(rankingEnv({ topFrame: false }).subscriptions, []);
    });

    it("the master on starts the runner and off stops it", () => {
      const h = rankingEnv();
      h.toggle(true);
      h.toggle(false);
      assert.deepStrictEqual([h.runners[0].started, h.runners[0].stopped], [1, 1]);
    });
  });

  describe("移動先の選択", () => {
    it("no ranking link anywhere adds no button", () => {
      const h = rankingEnv();
      h.toggle(true);
      assert.deepStrictEqual(buttons(h), []);
    });

    it("a container without links adds no button", () => {
      const h = rankingEnv();
      setContainer(h, DETAIL_FIRST, []);
      h.toggle(true);
      assert.deepStrictEqual(buttons(h), []);
    });

    it("the last subcategory link wins over a broad category link", () => {
      const h = rankingEnv();
      setContainer(h, DETAIL_FIRST, [rankingAnchor(BROAD_HREF, "Electronics"), rankingAnchor(SUB_HREF, "Headphones"), rankingAnchor(BROAD_HREF, "Again")]);
      h.toggle(true);
      assert.deepStrictEqual(buttons(h).map((b) => b.getAttribute("href")), [SUB_HREF]);
    });

    it("with several subcategory links the last in DOM order wins", () => {
      const h = rankingEnv();
      setContainer(h, DETAIL_FIRST, [rankingAnchor(SUB_HREF, "Headphones"), rankingAnchor(OTHER_SUB_HREF, "Kettles")]);
      h.toggle(true);
      assert.deepStrictEqual(buttons(h).map((b) => b.getAttribute("href")), [OTHER_SUB_HREF]);
    });

    it("only broad links fall back to the last one", () => {
      const h = rankingEnv();
      setContainer(h, DETAIL_FIRST, [rankingAnchor(BROAD_HREF, "Electronics"), rankingAnchor(`${BROAD_HREF}?x=1`, "Electronics 2")]);
      h.toggle(true);
      assert.deepStrictEqual(buttons(h).map((b) => b.getAttribute("href")), [`${BROAD_HREF}?x=1`]);
    });

    it("a link without an href is ignored", () => {
      const h = rankingEnv();
      setContainer(h, DETAIL_FIRST, [rankingAnchor(BROAD_HREF, "Electronics"), rankingAnchor("", "Broken")]);
      h.toggle(true);
      assert.deepStrictEqual(buttons(h).map((b) => b.getAttribute("href")), [BROAD_HREF]);
    });

    it("links from two containers are pooled in selector order", () => {
      const h = rankingEnv();
      setContainer(h, DETAIL_FIRST, [rankingAnchor(SUB_HREF, "Headphones")]);
      setContainer(h, DETAIL_SECOND, [rankingAnchor(OTHER_SUB_HREF, "Kettles")]);
      h.toggle(true);
      assert.deepStrictEqual(buttons(h).map((b) => b.getAttribute("href")), [OTHER_SUB_HREF]);
    });
  });

  describe("ボタンの描画", () => {
    const rendered = () => {
      const h = rankingEnv();
      setContainer(h, DETAIL_FIRST, [rankingAnchor(SUB_HREF, "  Headphones ")]);
      h.toggle(true);
      return h;
    };
    const catOf = (h) => buttons(h)[0].querySelector(`.${RANKING_ROOT}__cat`);

    it("builds a button role anchor with the localized label", () => {
      const h = rendered();
      const [button] = buttons(h);
      assert.deepStrictEqual(
        [button.getAttribute("role"), button.getAttribute("aria-label")],
        ["button", "Go to this product's ranking"]
      );
    });

    it("shows the trimmed category name and unhides it", () => {
      const h = rendered();
      assert.deepStrictEqual([catOf(h).textContent, catOf(h).classList.contains("hidden")], ["Headphones", false]);
    });

    it("a blank category name keeps the category label hidden", () => {
      const h = rankingEnv();
      setContainer(h, DETAIL_FIRST, [rankingAnchor(SUB_HREF, "   ")]);
      h.toggle(true);
      assert.deepStrictEqual([catOf(h).textContent, catOf(h).classList.contains("hidden")], ["", true]);
    });

    it("rendering again keeps a single button", () => {
      const h = rendered();
      h.render();
      assert.equal(buttons(h).length, 1);
    });

    it("a changed target updates the href and category in place", () => {
      const h = rankingEnv();
      const container = setContainer(h, DETAIL_FIRST, [rankingAnchor(SUB_HREF, "Headphones")]);
      h.toggle(true);
      container.keyed.set(RANKING.BESTSELLER_LINK_SELECTOR, [rankingAnchor(OTHER_SUB_HREF, "Kettles")]);
      h.render();
      assert.deepStrictEqual([buttons(h).length, buttons(h)[0].getAttribute("href"), catOf(h).textContent], [1, OTHER_SUB_HREF, "Kettles"]);
    });

    it("a button the page removed is placed again", () => {
      const h = rendered();
      buttons(h)[0].remove();
      h.render();
      assert.equal(buttons(h).length, 1);
    });

    it("the ranking section disappearing removes the button", () => {
      const h = rendered();
      h.document.keyed.set(DETAIL_FIRST, []);
      h.render();
      assert.deepStrictEqual(buttons(h), []);
    });

    it("a page without a ranking section and without a button does nothing", () => {
      const h = rankingEnv();
      h.toggle(true);
      assert.doesNotThrow(() => h.render());
    });
  });

  describe("挿入位置", () => {
    const place = (prepare) => {
      const h = rankingEnv();
      const nodes = prepare(h);
      setContainer(h, DETAIL_FIRST, [rankingAnchor(SUB_HREF, "Headphones")]);
      h.toggle(true);
      return { h, nodes };
    };
    const setKeyed = (h, selector, node) => h.document.keyed.set(selector, [node]);

    it("goes right before the product title", () => {
      const { h, nodes } = place((env) => {
        const column = attach(env);
        const title = new FakeNode("div");
        column.append(title);
        setKeyed(env, "#title_feature_div", title);
        return { column, title };
      });
      assert.deepStrictEqual(nodes.column.children, [buttons(h)[0], nodes.title]);
    });

    it("without a title goes first in the center column", () => {
      const { h, nodes } = place((env) => {
        const center = attach(env);
        center.append(new FakeNode("p"));
        setKeyed(env, "#centerCol", center);
        return { center };
      });
      assert.equal(nodes.center.children[0], buttons(h)[0]);
    });

    for (const selector of ["#dp-container", "#ppd", "#dp"]) {
      it(`without the earlier candidates goes first in ${selector}`, () => {
        const { h, nodes } = place((env) => {
          const container = attach(env);
          setKeyed(env, selector, container);
          return { container };
        });
        assert.equal(nodes.container.children[0], buttons(h)[0]);
      });
    }

    it("a title without a parent falls through to the center column", () => {
      const { h, nodes } = place((env) => {
        const center = attach(env);
        setKeyed(env, "#title_feature_div", new FakeNode("div"));
        setKeyed(env, "#centerCol", center);
        return { center };
      });
      assert.equal(nodes.center.children[0], buttons(h)[0]);
    });

    it("with no known container goes first in the body", () => {
      const { h } = place(() => ({}));
      assert.equal(h.document.body.children[0], buttons(h)[0]);
    });
  });

  describe("撤去", () => {
    it("the master off removes the button", () => {
      const h = rankingEnv();
      setContainer(h, DETAIL_FIRST, [rankingAnchor(SUB_HREF, "Headphones")]);
      h.toggle(true);
      h.toggle(false);
      assert.deepStrictEqual(buttons(h), []);
    });

    it("the master off also removes a leftover button from an earlier load", () => {
      const h = rankingEnv();
      const stale = attach(h);
      stale.className = RANKING_ROOT;
      h.toggle(false);
      assert.deepStrictEqual(buttons(h), []);
    });

    it("a button whose first remove throws is still cleared", () => {
      const h = rankingEnv();
      setContainer(h, DETAIL_FIRST, [rankingAnchor(SUB_HREF, "Headphones")]);
      h.toggle(true);
      failOnce(buttons(h)[0]);
      h.toggle(false);
      assert.deepStrictEqual(buttons(h), []);
    });
  });
});

describe("amazon-merchant-info.js", () => {
  const merchantEnv = (options) => createEnv("amazon-merchant-info.js", options);
  const [INTERNAL_OLD, INTERNAL_CART, INTERNAL_DP] = MERCHANT.IS_INTERNAL_CONTAINER_SELECTORS;

  /** 販売元・出荷元の div（値 span 入り）を登録する。値が null なら div だけ置く。 */
  function setSeller(h, { seller, shipper } = {}) {
    const put = (id, value) => {
      const div = attach(h, "div", id);
      if (value !== undefined) {
        const span = new FakeNode("span");
        span.textContent = value;
        div.keyed.set(MERCHANT.VALUE_SELECTOR, [span]);
      }
      return div;
    };
    if (seller !== undefined) put(MERCHANT.MERCHANT_DIV_ID, seller);
    if (shipper !== undefined) put(MERCHANT.FULFILLER_DIV_ID, shipper);
  }

  /** isInternal の JSON script を持つコンテナを登録する。 */
  function setScripts(h, selector, texts) {
    const container = attach(h);
    container.keyed.set("script", texts.map((text) => Object.assign(new FakeNode("script"), { ownText: text })));
    h.document.keyed.set(selector, [container]);
  }

  const panelOf = (h) => panels(h)[0];
  const field = (h, suffix) => panelOf(h).querySelector(`.${MERCHANT_ROOT}__${suffix}`).textContent;

  describe("起動と購読", () => {
    it("a top frame subscribes once with the merchant key and action", () => {
      const { subscriptions } = merchantEnv();
      assert.deepStrictEqual(
        subscriptions.map(({ masterKey, applyAction }) => ({ masterKey, applyAction })),
        [{ masterKey: G.StorageKeys.AMAZON_MERCHANT_INFO_ENABLED, applyAction: G.Actions.APPLY_AMAZON_MERCHANT_INFO_CS }]
      );
    });

    it("a second load subscribes nothing", () => {
      assert.deepStrictEqual(merchantEnv({ guard: true }).subscriptions, []);
    });

    it("an iframe subscribes nothing", () => {
      assert.deepStrictEqual(merchantEnv({ topFrame: false }).subscriptions, []);
    });

    it("the master on starts the runner and off stops it", () => {
      const h = merchantEnv();
      h.toggle(true);
      h.toggle(false);
      assert.deepStrictEqual([h.runners[0].started, h.runners[0].stopped], [1, 1]);
    });
  });

  describe("販売元・出荷元の読み取り", () => {
    it("no seller div adds no badge", () => {
      const h = merchantEnv();
      h.toggle(true);
      assert.deepStrictEqual(panels(h), []);
    });

    it("a seller div without a value span adds no badge", () => {
      const h = merchantEnv();
      setSeller(h, { seller: undefined });
      attach(h, "div", MERCHANT.MERCHANT_DIV_ID);
      h.toggle(true);
      assert.deepStrictEqual(panels(h), []);
    });

    it("a blank seller value adds no badge", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "   " });
      h.toggle(true);
      assert.deepStrictEqual(panels(h), []);
    });

    it("shows the trimmed seller and shipper", () => {
      const h = merchantEnv();
      setSeller(h, { seller: " Shop A ", shipper: "Amazon.co.jp" });
      h.toggle(true);
      assert.deepStrictEqual([field(h, "seller"), field(h, "shipper")], ["Sold: Shop A", "Ships: Amazon.co.jp"]);
    });

    it("a missing fulfiller div reuses the seller", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Amazon.co.jp" });
      h.toggle(true);
      assert.equal(field(h, "shipper"), "Ships: Amazon.co.jp");
    });

    it("a blank fulfiller value reuses the seller", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A", shipper: "  " });
      h.toggle(true);
      assert.equal(field(h, "shipper"), "Ships: Shop A");
    });
  });

  describe("バッジの種類", () => {
    const variantOf = (h) => [panelOf(h).getAttribute("data-variant"), panelOf(h).querySelector(`.${MERCHANT_ROOT}__icon`).textContent];

    it("isInternal true is the amazon variant", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      setScripts(h, INTERNAL_OLD, ['{"isInternal":true}']);
      h.toggle(true);
      assert.deepStrictEqual(variantOf(h), ["amazon", "📦"]);
    });

    it("isInternal false is the marketplace variant even for an Amazon-like name", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Amazon.co.jp" });
      setScripts(h, INTERNAL_OLD, ['{"isInternal":false}']);
      h.toggle(true);
      assert.deepStrictEqual(variantOf(h), ["marketplace", "🛒"]);
    });

    it("no flag and an Amazon-like name is unknown rather than trusted", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Amazon Renewed Hub" });
      h.toggle(true);
      assert.deepStrictEqual(variantOf(h), ["unknown", "❓"]);
    });

    it("no flag and another seller is the marketplace variant", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      h.toggle(true);
      assert.deepStrictEqual(variantOf(h), ["marketplace", "🛒"]);
    });

    it("a script that is not valid JSON is skipped for the next one", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      setScripts(h, INTERNAL_OLD, ["not json", '{"isInternal":true}']);
      h.toggle(true);
      assert.deepStrictEqual(variantOf(h), ["amazon", "📦"]);
    });

    it("a script without a boolean flag falls through to the next container", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      setScripts(h, INTERNAL_OLD, ['{"isInternal":"yes"}']);
      setScripts(h, INTERNAL_CART, ['{"isInternal":true}']);
      h.toggle(true);
      assert.deepStrictEqual(variantOf(h), ["amazon", "📦"]);
    });

    it("the first container with a boolean decides", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      setScripts(h, INTERNAL_OLD, ['{"isInternal":false}']);
      setScripts(h, INTERNAL_CART, ['{"isInternal":true}']);
      h.toggle(true);
      assert.deepStrictEqual(variantOf(h), ["marketplace", "🛒"]);
    });

    it("the last fallback container is used when the earlier ones are absent", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      setScripts(h, INTERNAL_DP, ['{"isInternal":true}']);
      h.toggle(true);
      assert.deepStrictEqual(variantOf(h), ["amazon", "📦"]);
    });
  });

  describe("アクセシビリティ表示", () => {
    const labelFor = (isInternal, seller, shipper) => {
      const h = merchantEnv();
      setSeller(h, { seller, shipper });
      if (isInternal !== null) setScripts(h, INTERNAL_OLD, [JSON.stringify({ isInternal })]);
      h.toggle(true);
      return panelOf(h).getAttribute("aria-label");
    };

    it("amazon reads as fulfilled by Amazon", () => {
      assert.equal(labelFor(true, "Amazon.co.jp", "Amazon.co.jp"), "Amazon-fulfilled: Sold Amazon.co.jp / Ships Amazon.co.jp");
    });

    it("marketplace reads as a marketplace listing", () => {
      assert.equal(labelFor(false, "Shop A", "FBA"), "Marketplace listing: Sold Shop A / Ships FBA");
    });

    it("unknown reads as an unverified seller", () => {
      assert.equal(labelFor(null, "Amazon Renewed Hub", "Amazon Renewed Hub"), "Seller unverified: Sold Amazon Renewed Hub / Ships Amazon Renewed Hub");
    });

    it("the panel is a non-clickable image role span", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      h.toggle(true);
      assert.deepStrictEqual([panelOf(h).tagName, panelOf(h).getAttribute("role")], ["SPAN", "img"]);
    });
  });

  describe("再描画", () => {
    it("rendering again keeps a single badge", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      h.toggle(true);
      h.render();
      assert.equal(panels(h).length, 1);
    });

    it("a changed isInternal updates the variant in place", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      setScripts(h, INTERNAL_OLD, ['{"isInternal":true}']);
      h.toggle(true);
      setScripts(h, INTERNAL_OLD, ['{"isInternal":false}']);
      h.render();
      assert.deepStrictEqual([panels(h).length, panelOf(h).getAttribute("data-variant")], [1, "marketplace"]);
    });

    it("a badge the page removed is placed again", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      h.toggle(true);
      panelOf(h).remove();
      h.render();
      assert.equal(panels(h).length, 1);
    });

    it("the seller disappearing removes the badge", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      h.toggle(true);
      h.document.getElementById(MERCHANT.MERCHANT_DIV_ID).remove();
      h.render();
      assert.deepStrictEqual(panels(h), []);
    });
  });

  describe("挿入位置", () => {
    const place = (prepare) => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      const nodes = prepare(h);
      h.toggle(true);
      return { h, nodes };
    };

    it("goes right after the ranking button", () => {
      const { h, nodes } = place((env) => {
        const column = attach(env);
        const button = new FakeNode("a");
        button.className = RANKING_ROOT;
        const after = new FakeNode("p");
        column.append(button, after);
        return { column, button, after };
      });
      assert.deepStrictEqual(nodes.column.children, [nodes.button, panelOf(h), nodes.after]);
    });

    it("without a ranking button goes right before the product title", () => {
      const { h, nodes } = place((env) => {
        const column = attach(env);
        const title = new FakeNode("div");
        column.append(title);
        env.document.keyed.set("#title_feature_div", [title]);
        return { column, title };
      });
      assert.deepStrictEqual(nodes.column.children, [panelOf(h), nodes.title]);
    });

    for (const selector of ["#centerCol", "#dp-container", "#ppd", "#dp"]) {
      it(`without the earlier candidates goes first in ${selector}`, () => {
        const { h, nodes } = place((env) => {
          const container = attach(env);
          env.document.keyed.set(selector, [container]);
          return { container };
        });
        assert.equal(nodes.container.children[0], panelOf(h));
      });
    }

    it("with no known container goes first in the body", () => {
      const { h } = place(() => ({}));
      assert.equal(h.document.body.children[0], panelOf(h));
    });
  });

  describe("撤去", () => {
    it("the master off removes the badge", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      h.toggle(true);
      h.toggle(false);
      assert.deepStrictEqual(panels(h), []);
    });

    it("the master off also removes a leftover badge from an earlier load", () => {
      const h = merchantEnv();
      attach(h).className = MERCHANT_ROOT;
      h.toggle(false);
      assert.deepStrictEqual(panels(h), []);
    });

    it("a badge whose first remove throws is still cleared", () => {
      const h = merchantEnv();
      setSeller(h, { seller: "Shop A" });
      h.toggle(true);
      failOnce(panelOf(h));
      h.toggle(false);
      assert.deepStrictEqual(panels(h), []);
    });
  });
});
