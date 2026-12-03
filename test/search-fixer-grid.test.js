"use strict";
// search-fixer.js のグリッド表示（ホームの列数・検索結果のグリッド・CSS の組み立て）と、登録チャンネル一覧のカードへ当てる inline style。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadSearchFixer, fakeNode, fakeDocument } = require("./_search-fixer-harness");
const { FakeElement } = require("./_fake-dom");

const SEAM = `{
  applyHomeGridStyle, applySearchGridStyle, buildSearchGridCss, applyGridCardInlineStyle, onSubsGridCardClick,
  get active() { return active; }, set active(v) { active = v; },
  get features() { return features; }, set features(v) { features = v; },
  get gridItems() { return gridItems; }, set gridItems(v) { gridItems = v; }
}`;
const HOME_STYLE_ID = "__cpa-sfx-home-grid-style";
const SEARCH_STYLE_ID = "__cpa-sfx-search-grid-style";
const AUTO_COLUMNS = "repeat(var(--ytd-rich-grid-items-per-row, 3), minmax(0, 1fr))";
const fixedColumns = (columns) => `repeat(${columns}, minmax(0, 1fr))`;

/** applyHomeGridStyle が注入する CSS の全文（列数の宣言だけが可変）。 */
const homeCss = (columnsDecl) => `
      ytd-rich-grid-renderer > #contents {
        display: grid !important;
        grid-template-columns: ${columnsDecl} !important;
        grid-auto-flow: row dense !important;
        column-gap: 16px !important;
        row-gap: 24px !important;
        align-items: start !important;
      }
      ytd-rich-grid-renderer > #contents > ytd-rich-item-renderer {
        width: auto !important;
        max-width: none !important;
        min-width: 0 !important;
        margin: 0 !important;
      }
      /* 全幅の棚 (Shorts 等) と infinite scroll トリガ (continuation) は 1 行全幅。
       * continuation は display:none にすると IntersectionObserver が発火せず追加読み込みが
       * 止まるため、隠さず grid-column span のみでレイアウト維持する。 */
      ytd-rich-grid-renderer > #contents > ytd-rich-section-renderer,
      ytd-rich-grid-renderer > #contents > ytd-continuation-item-renderer {
        grid-column: 1 / -1 !important;
      }
    `;

/** buildSearchGridCss が返す CSS の全文（列数の宣言だけが可変）。 */
const searchCss = (columnsDecl) => `
      ytd-search ytd-two-column-search-results-renderer {
        width: 100% !important;
        max-width: 98% !important;
        margin: 0 auto !important;
      }
      ytd-search ytd-two-column-search-results-renderer #primary {
        max-width: 100% !important;
        padding-right: 0 !important;
      }
      ytd-search ytd-item-section-renderer { max-width: 100% !important; }
      /* grid クラスは全 section を束ねる外側コンテナ
       * (ytd-section-list-renderer > #contents) に付く。これを単一グリッドにする。 */
      ytd-search #contents.yt-grid-active {
        display: grid !important;
        grid-template-columns: ${columnsDecl} !important;
        /* align-items:start + grid-auto-rows:max-content でカードが行内の最長カードに
         * 引き伸ばされず、各カードが自身のコンテンツ高さに収まる（subsChannelsGrid と同様）。 */
        align-items: start !important;
        grid-auto-rows: max-content !important;
        column-gap: 16px !important;
        row-gap: 28px !important;
        margin-top: 24px !important;
      }
      /* 中間ラッパ (各 section と内側 #contents) を display:contents で畳み、全 section の
       * ytd-video-renderer を外側グリッドの直接アイテムとして連続配置する。これをやらないと
       * section ごとに独立グリッドになり、追加読み込みの新 section が左端から再配置されて
       * 境界に隙間ができる。 */
      ytd-search #contents.yt-grid-active > ytd-item-section-renderer,
      ytd-search #contents.yt-grid-active ytd-item-section-renderer > #contents {
        display: contents !important;
      }
      /* 空の構造ラッパは hide（mid-stream で 1 セル占有して隙間を作るのを防ぐ）。
       * section 内の #continuations は旧トリガで通常空。広告も消す。 */
      ytd-search #contents.yt-grid-active ytd-item-section-renderer > #header,
      ytd-search #contents.yt-grid-active ytd-item-section-renderer > #spinner-container,
      ytd-search #contents.yt-grid-active ytd-item-section-renderer > #continuations,
      ytd-search #contents.yt-grid-active ytd-search-pyv-renderer,
      ytd-search #contents.yt-grid-active ytd-ad-slot-renderer {
        display: none !important;
      }
      /* infinite scroll の本体トリガ (外側 ytd-continuation-item-renderer) は display:none に
       * すると IntersectionObserver が発火せず追加読み込みが止まるため、隠さず全幅 span で
       * レイアウト維持する（末尾に来るので隙間は最下部のみで実害なし）。 */
      ytd-search #contents.yt-grid-active > ytd-continuation-item-renderer {
        grid-column: 1 / -1 !important;
      }
      /* 動画以外の横長要素（棚 / チャンネル / 横スクロールリスト / プレイリスト lockup 等）は
       * display:contents で外側グリッドのアイテムに昇格するので 1 行全幅にする。
       * （shelf/channel/reel 等は対応機能 ON 時は removeDistractions が DOM 削除する。） */
      ytd-search #contents.yt-grid-active ytd-shelf-renderer,
      ytd-search #contents.yt-grid-active ytd-reel-shelf-renderer,
      ytd-search #contents.yt-grid-active grid-shelf-view-model,
      ytd-search #contents.yt-grid-active ytd-channel-renderer,
      ytd-search #contents.yt-grid-active ytd-horizontal-card-list-renderer,
      ytd-search #contents.yt-grid-active yt-lockup-view-model {
        grid-column: 1 / -1 !important;
      }
      ytd-search #contents.yt-grid-active ytd-video-renderer {
        width: 100% !important;
        margin: 0 !important;
        padding: 0 !important;
        max-width: none !important;
      }
      ytd-search #contents.yt-grid-active ytd-video-renderer #dismissible {
        display: flex !important;
        flex-direction: column !important;
        height: 100% !important;
      }
      ytd-search #contents.yt-grid-active ytd-video-renderer ytd-thumbnail {
        width: 100% !important;
        max-width: 100% !important;
        min-width: 100% !important;
        aspect-ratio: 16 / 9;
        margin-right: 0 !important;
        margin-bottom: 12px !important;
      }
      ytd-search #contents.yt-grid-active ytd-video-renderer ytd-thumbnail a,
      ytd-search #contents.yt-grid-active ytd-video-renderer ytd-thumbnail img {
        border-radius: 12px !important;
      }
      /* 検索結果の text-wrapper は本来サムネ右の flex カラム（高さ 0 で overflow 前提）。
       * grid カードでは縦積みにするため display:block にして自然な高さを持たせる。
       * これをやらないと中の title / channel が height:0 の親に切られて見えなくなる。 */
      ytd-search #contents.yt-grid-active ytd-video-renderer .text-wrapper {
        display: block !important;
        width: 100% !important;
        padding-top: 4px !important;
      }
      /* ホームフィードのグリッドカードに見た目を揃えるため、検索固有のはみ出しノイズを除去。
       * metadata-snippet-container は通常版と -one-line 版の 2 バリアントあるので部分一致で両対応。 */
      ytd-search #contents.yt-grid-active ytd-video-renderer #description-text,
      ytd-search #contents.yt-grid-active ytd-video-renderer [class*="metadata-snippet-container"],
      ytd-search #contents.yt-grid-active ytd-video-renderer #buttons,
      ytd-search #contents.yt-grid-active ytd-video-renderer #expandable-metadata,
      ytd-search #contents.yt-grid-active ytd-video-renderer ytd-badge-supported-renderer {
        display: none !important;
      }
      ytd-search #contents.yt-grid-active ytd-video-renderer #channel-info {
        padding: 0 !important;
        margin-top: 6px !important;
      }
      ytd-search #contents.yt-grid-active ytd-video-renderer #video-title {
        font-size: 1.4rem !important;
        line-height: 2.0rem !important;
        font-weight: 500 !important;
        max-height: 4.0rem !important;
        display: -webkit-box !important;
        -webkit-line-clamp: 2 !important;
        -webkit-box-orient: vertical !important;
        overflow: hidden !important;
      }
      ytd-search #contents.yt-grid-active ytd-video-renderer .cpa-sfx-demoted {
        opacity: 0.15;
      }
    `;

const setup = ({ pathname = "/", flags = [], gridItems = 0, active = true, document } = {}) => {
  const env = loadSearchFixer({ seam: SEAM, pathname, document });
  env.fns.active = active;
  env.fns.features = Object.fromEntries(flags.map((flag) => [flag, true]));
  env.fns.gridItems = gridItems;
  return env;
};

/**
 * `<style>` の注入先を持つ偽 document。注入・削除と、textContent への書き込み回数を記録する。
 * `styleWith(id, css)` で、注入済みの `<style>` を先に置ける。
 */
const styleHost = (extra = {}) => {
  const styles = new Map();
  const documentElement = fakeNode();
  documentElement.appendChild = (style) => { styles.set(style.id, style); return style; };
  const newStyle = (id = "") => {
    let text = "";
    const style = fakeNode({ id });
    style.writes = 0;
    Object.defineProperty(style, "textContent", { get: () => text, set: (value) => { style.writes++; text = value; } });
    style.remove = () => { styles.delete(style.id); };
    return style;
  };
  const document = fakeDocument({ documentElement, getElementById: (id) => styles.get(id) ?? null, createElement: () => newStyle(), ...extra });
  const styleWith = (id, css) => {
    const style = newStyle(id);
    style.textContent = css;
    style.writes = 0;
    styles.set(id, style);
    return style;
  };
  return { document, styles, styleWith };
};

describe("applyHomeGridStyle", () => {
  describe("グリッド化する", () => {
    for (const columns of [4, 5, 6]) {
      it(`列数を ${columns} に指定したホームでは、${columns} 列の style を 1 つ注入する`, () => {
        const host = styleHost();
        setup({ gridItems: columns, document: host.document }).fns.applyHomeGridStyle();
        assert.deepEqual(
          [[...host.styles.keys()], host.styles.get(HOME_STYLE_ID).textContent],
          [[HOME_STYLE_ID], homeCss(fixedColumns(columns))],
        );
      });
    }

    it("列数が自動でも homeGrid が ON なら、YouTube 標準の列数の変数で注入する", () => {
      const host = styleHost();
      setup({ flags: ["homeGrid"], document: host.document }).fns.applyHomeGridStyle();
      assert.equal(host.styles.get(HOME_STYLE_ID).textContent, homeCss(AUTO_COLUMNS));
    });

    it("登録フィード（/feed/subscriptions）でも注入する", () => {
      const host = styleHost();
      setup({ pathname: "/feed/subscriptions", gridItems: 4, document: host.document }).fns.applyHomeGridStyle();
      assert.deepEqual([...host.styles.keys()], [HOME_STYLE_ID]);
    });

  });

  describe("グリッド化しない（注入済みの style は外す）", () => {
    it("列数が自動で homeGrid も OFF", () => {
      const host = styleHost();
      host.styleWith(HOME_STYLE_ID, ".old {}");
      setup({ document: host.document }).fns.applyHomeGridStyle();
      assert.equal(host.styles.size, 0);
    });

    it("列数が 4・5・6 以外の値で homeGrid が OFF", () => {
      const host = styleHost();
      setup({ gridItems: 3, document: host.document }).fns.applyHomeGridStyle();
      assert.equal(host.styles.size, 0);
    });

    it("マスターが OFF", () => {
      const host = styleHost();
      host.styleWith(HOME_STYLE_ID, ".old {}");
      setup({ gridItems: 5, active: false, document: host.document }).fns.applyHomeGridStyle();
      assert.equal(host.styles.size, 0);
    });

    it("チャンネルページ（/@handle）", () => {
      const host = styleHost();
      host.styleWith(HOME_STYLE_ID, ".old {}");
      setup({ pathname: "/@handle/videos", gridItems: 5, document: host.document }).fns.applyHomeGridStyle();
      assert.equal(host.styles.size, 0);
    });

    it("/feed/channels は登録チャンネルのグリッドが担当するので対象外", () => {
      const host = styleHost();
      setup({ pathname: "/feed/channels", gridItems: 5, document: host.document }).fns.applyHomeGridStyle();
      assert.equal(host.styles.size, 0);
    });

    it("対象外で style も無ければ何もしない", () => {
      const host = styleHost();
      setup({ pathname: "/watch", gridItems: 5, document: host.document }).fns.applyHomeGridStyle();
      assert.equal(host.styles.size, 0);
    });
  });

  describe("注入済みの style", () => {
    it("内容が同じなら書き換えず、style も増やさない", () => {
      const host = styleHost();
      const env = setup({ gridItems: 4, document: host.document });
      env.fns.applyHomeGridStyle();
      const first = host.styles.get(HOME_STYLE_ID);
      const writes = first.writes;
      env.fns.applyHomeGridStyle();
      assert.deepEqual([host.styles.get(HOME_STYLE_ID) === first, first.writes, host.styles.size], [true, writes, 1]);
    });

    it("列数が変わったら、同じ style の内容を書き換える", () => {
      const host = styleHost();
      const env = setup({ gridItems: 4, document: host.document });
      env.fns.applyHomeGridStyle();
      const style = host.styles.get(HOME_STYLE_ID);
      env.fns.gridItems = 6;
      env.fns.applyHomeGridStyle();
      assert.deepEqual(
        [host.styles.get(HOME_STYLE_ID) === style, style.textContent],
        [true, homeCss(fixedColumns(6))],
      );
    });
  });
});

describe("applySearchGridStyle", () => {
  const OUTER_SELECTOR = "ytd-search ytd-section-list-renderer > #contents";
  const ACTIVE_SELECTOR = "#contents.yt-grid-active";

  describe("グリッド化する", () => {
    it("外側の #contents すべてに yt-grid-active を付ける", () => {
      const outers = [fakeNode(), fakeNode()];
      const host = styleHost({ findAll: [[OUTER_SELECTOR, outers]] });
      setup({ pathname: "/results", flags: ["searchGrid"], document: host.document }).fns.applySearchGridStyle();
      assert.deepEqual(outers.map((outer) => outer.classList.contains("yt-grid-active")), [true, true]);
    });

    it("列数の設定から組み立てた CSS を、検索用の id で 1 つ注入する", () => {
      const host = styleHost();
      const env = setup({ pathname: "/results", flags: ["searchGrid"], gridItems: 5, document: host.document });
      env.fns.applySearchGridStyle();
      assert.deepEqual(
        [[...host.styles.keys()], host.styles.get(SEARCH_STYLE_ID).textContent === env.fns.buildSearchGridCss(5)],
        [[SEARCH_STYLE_ID], true],
      );
    });

    it("注入済みで内容が同じなら書き換えない", () => {
      const host = styleHost();
      const env = setup({ pathname: "/results", flags: ["searchGrid"], gridItems: 5, document: host.document });
      const style = host.styleWith(SEARCH_STYLE_ID, env.fns.buildSearchGridCss(5));
      env.fns.applySearchGridStyle();
      assert.equal(style.writes, 0);
    });

    it("注入済みで内容が古ければ、同じ style の内容を書き換える", () => {
      const host = styleHost();
      const env = setup({ pathname: "/results", flags: ["searchGrid"], gridItems: 5, document: host.document });
      const style = host.styleWith(SEARCH_STYLE_ID, ".old {}");
      env.fns.applySearchGridStyle();
      assert.deepEqual([host.styles.get(SEARCH_STYLE_ID) === style, style.textContent === env.fns.buildSearchGridCss(5)], [true, true]);
    });
  });

  describe("グリッド化しない（style と yt-grid-active を外す）", () => {
    const stale = (host) => {
      host.styleWith(SEARCH_STYLE_ID, ".old {}");
      const active = fakeNode({ classes: ["yt-grid-active"] });
      return active;
    };

    it("searchGrid が OFF", () => {
      const host = styleHost();
      const active = stale(host);
      host.document.querySelectorAll = (selector) => (selector === ACTIVE_SELECTOR ? [active] : []);
      setup({ pathname: "/results", document: host.document }).fns.applySearchGridStyle();
      assert.deepEqual([host.styles.size, active.classList.contains("yt-grid-active")], [0, false]);
    });

    it("検索結果以外のページ", () => {
      const host = styleHost();
      const active = stale(host);
      host.document.querySelectorAll = (selector) => (selector === ACTIVE_SELECTOR ? [active] : []);
      setup({ pathname: "/", flags: ["searchGrid"], document: host.document }).fns.applySearchGridStyle();
      assert.deepEqual([host.styles.size, active.classList.contains("yt-grid-active")], [0, false]);
    });

    it("マスターが OFF", () => {
      const host = styleHost();
      stale(host);
      setup({ pathname: "/results", flags: ["searchGrid"], active: false, document: host.document }).fns.applySearchGridStyle();
      assert.equal(host.styles.size, 0);
    });

    it("style が無く、掃除する対象も無ければ何もしない", () => {
      const host = styleHost();
      setup({ pathname: "/results", document: host.document }).fns.applySearchGridStyle();
      assert.equal(host.styles.size, 0);
    });
  });
});

describe("buildSearchGridCss", () => {
  const css = (columns) => setup().fns.buildSearchGridCss(columns);

  for (const columns of [4, 5, 6]) {
    it(`${columns} を渡すと ${columns} 列の固定にする`, () => {
      assert.equal(css(columns), searchCss(fixedColumns(columns)));
    });
  }

  it("4 を超える値も、その列数の固定にする", () => {
    assert.equal(css(7), searchCss(fixedColumns(7)));
  });

  it("0（自動）はホームと同じ列数の変数にする", () => {
    assert.equal(css(0), searchCss(AUTO_COLUMNS));
  });

  it("3 は固定列の下限（4）に届かないので自動にする", () => {
    assert.equal(css(3), searchCss(AUTO_COLUMNS));
  });

  it("負の値も自動にする", () => {
    assert.equal(css(-1), searchCss(AUTO_COLUMNS));
  });
});

describe("applyGridCardInlineStyle", () => {
  class Container extends FakeElement {
    appendChild(node) { this.append(node); return node; }
  }
  const child = (parent, id, Kind = FakeElement, tag = "div") => {
    const node = new Kind(tag);
    node.id = id;
    parent.append(node);
    return node;
  };
  /** 登録チャンネル一覧のカード。#metadata の中の #video-count と #avatar-section の中の #avatar は、整列前の位置にある。 */
  const buildCard = ({ href = "/@a", name = "Name" } = {}) => {
    const card = new FakeElement("ytd-channel-renderer");
    const avatarSection = child(card, "avatar-section");
    const avatar = child(avatarSection, "avatar");
    const info = child(card, "info-section", Container);
    const main = child(info, "main-link", FakeElement, "a");
    main.setAttribute("href", href);
    const title = child(main, "channel-title");
    const text = child(title, "text");
    text.textContent = name;
    const subscribers = child(info, "subscribers");
    const buttons = child(info, "buttons");
    const count = child(child(card, "metadata"), "video-count");
    const description = child(card, "description");
    const memberships = child(card, "channel-memberships-button");
    return { card, avatarSection, avatar, info, main, title, text, subscribers, buttons, count, description, memberships };
  };
  const apply = (card) => {
    const env = setup();
    env.fns.applyGridCardInlineStyle(card);
    return env;
  };
  const important = (node, prop) => [node.style.getPropertyValue(prop), node.style.getPropertyPriority(prop)];

  describe("チャンネル名と href の更新（毎回行う）", () => {
    it("名前は #channel-title #text から取り、data-cpa-clean-name に入れる", () => {
      const { card, main } = buildCard({ name: "Alice" });
      apply(card);
      assert.equal(main.getAttribute("data-cpa-clean-name"), "Alice");
    });

    it("名前は複数行なら 1 行目だけ（説明文を含めない）", () => {
      const { card, main } = buildCard({ name: "Alice\n説明の行" });
      apply(card);
      assert.equal(main.getAttribute("data-cpa-clean-name"), "Alice");
    });

    it("#text が無ければ #channel-title から取る", () => {
      const { card, main, text, title } = buildCard();
      text.remove();
      title.textContent = "Title Only";
      apply(card);
      assert.equal(main.getAttribute("data-cpa-clean-name"), "Title Only");
    });

    it("#channel-title も無ければ #main-link 全体の 1 行目から取る", () => {
      const { card, main, title } = buildCard();
      title.remove();
      main.textContent = "Main Text\nrest";
      apply(card);
      assert.equal(main.getAttribute("data-cpa-clean-name"), "Main Text");
    });

    it("整列済みのカードでも、再 bind で変わった名前に更新する", () => {
      const { card, main, text } = buildCard({ name: "Old" });
      const env = apply(card);
      text.textContent = "New";
      env.fns.applyGridCardInlineStyle(card);
      assert.equal(main.getAttribute("data-cpa-clean-name"), "New");
    });

    it("#main-link が無いカードでも例外にせず、名前も href も記録しない", () => {
      const { card, main } = buildCard();
      main.remove();
      apply(card);
      assert.equal(card.getAttribute("data-cpa-card-href"), null);
    });

    it("初めて見た href は前後の空白を除いて記録し、古いサムネは探さない", () => {
      const { card } = buildCard({ href: "  /@a  " });
      const thumb = child(card, "thumb-holder");
      thumb.className = "__cpa-sfx-subs-thumb";
      card.setAttribute("data-cpa-subs-card", "");
      apply(card);
      assert.deepEqual([card.getAttribute("data-cpa-card-href"), card.contains(thumb), card.hasAttribute("data-cpa-subs-card")], ["/@a", true, true]);
    });

    it("href が空白だけなら記録しない", () => {
      const { card } = buildCard({ href: "   " });
      apply(card);
      assert.equal(card.getAttribute("data-cpa-card-href"), null);
    });

    it("href が変わっていなければ、サムネも印も残す", () => {
      const { card } = buildCard();
      const env = apply(card);
      const thumb = child(card, "thumb-holder");
      thumb.className = "__cpa-sfx-subs-thumb";
      card.setAttribute("data-cpa-subs-card", "");
      env.fns.applyGridCardInlineStyle(card);
      assert.deepEqual([card.contains(thumb), card.hasAttribute("data-cpa-subs-card")], [true, true]);
    });

    it("href が変わったら（別チャンネルへ再 bind）、古いサムネと走査済みの印を外して href を更新する", () => {
      const { card, main } = buildCard({ href: "/@a" });
      const env = apply(card);
      const thumb = child(card, "thumb-holder");
      thumb.className = "__cpa-sfx-subs-thumb";
      card.setAttribute("data-cpa-subs-card", "");
      main.setAttribute("href", "/@b");
      env.fns.applyGridCardInlineStyle(card);
      assert.deepEqual([card.contains(thumb), card.hasAttribute("data-cpa-subs-card"), card.getAttribute("data-cpa-card-href")], [false, false, "/@b"]);
    });

    it("href が変わったら、整列済みの印も外して構造のスタイルを当て直す", () => {
      const { card, main, info } = buildCard({ href: "/@a" });
      const env = apply(card);
      info.style.removeProperty("position");
      main.setAttribute("href", "/@b");
      env.fns.applyGridCardInlineStyle(card);
      assert.deepEqual([card.hasAttribute("data-cpa-subs-styled"), important(info, "position")], [true, ["relative", "important"]]);
    });

    it("href が変わっても古いサムネが無ければ、そのまま更新する", () => {
      const { card, main } = buildCard({ href: "/@a" });
      const env = apply(card);
      main.setAttribute("href", "/@b");
      env.fns.applyGridCardInlineStyle(card);
      assert.equal(card.getAttribute("data-cpa-card-href"), "/@b");
    });
  });

  describe("構造のスタイル（カードごとに 1 回）", () => {
    it("整列済みの印があれば、名前の更新だけして構造には触れない", () => {
      const { card, main, info } = buildCard();
      card.setAttribute("data-cpa-subs-styled", "");
      apply(card);
      assert.deepEqual(
        [main.getAttribute("data-cpa-clean-name"), main.style.getPropertyValue("font-size"), info.style.getPropertyValue("display"), card.listeners.length],
        ["Name", "", "", 0],
      );
    });

    it("整列済みの印を付ける", () => {
      const { card } = buildCard();
      apply(card);
      assert.equal(card.hasAttribute("data-cpa-subs-styled"), true);
    });

    it("カード全体の click を #main-link へ転送する共通 handler を 1 つだけ登録する", () => {
      const { card } = buildCard();
      const env = apply(card);
      assert.deepEqual(
        [card.listeners.map((listener) => [listener.type, listener.fn === env.fns.onSubsGridCardClick]), card.hasAttribute("data-cpa-card-click")],
        [[["click", true]], true],
      );
    });

    it("登録済みの印があれば、handler を重ねて登録しない", () => {
      const { card } = buildCard();
      card.setAttribute("data-cpa-card-click", "");
      apply(card);
      assert.equal(card.listeners.length, 0);
    });

    it("#avatar を #info-section の先頭へ移す", () => {
      const { card, avatar, info, main } = buildCard();
      apply(card);
      assert.deepEqual([avatar.parentElement === info, info.children[0] === avatar, info.children[1] === main], [true, true, true]);
    });

    it("#avatar が既に #info-section の中にあれば動かさない", () => {
      const { card, avatar, info, main, buttons } = buildCard();
      info.append(avatar);
      apply(card);
      assert.deepEqual([info.children.indexOf(avatar) - info.children.indexOf(buttons), info.children.indexOf(main)], [1, 0]);
    });

    it("#info-section が無ければ #avatar も #video-count も動かさず、例外にしない", () => {
      const { card, avatar, avatarSection, count, info } = buildCard();
      info.remove();
      apply(card);
      assert.deepEqual([avatar.parentElement === avatarSection, count.parentElement.id], [true, "metadata"]);
    });

    it("#video-count を #info-section の末尾へ移す", () => {
      const { card, count, info } = buildCard();
      apply(card);
      assert.equal(info.children.at(-1) === count, true);
    });

    it("#video-count が既に #info-section の中にあれば動かさない", () => {
      const { card, count, info, buttons } = buildCard();
      info.insertBefore(count, buttons);
      apply(card);
      assert.equal(info.children.indexOf(count) < info.children.indexOf(buttons), true);
    });

    it("#info-section を縦並びの flex にし、アバター用の余白を左に空ける", () => {
      const { card, info } = buildCard();
      apply(card);
      assert.deepEqual(
        ["position", "display", "flex-direction", "align-items", "gap", "padding", "margin"].map((prop) => important(info, prop)),
        [["relative", "important"], ["flex", "important"], ["column", "important"], ["stretch", "important"], ["4px", "important"], ["12px 0 4px 48px", "important"], ["0", "important"]],
      );
    });

    it("#main-link は元の文字を隠し、全幅のブロックにする", () => {
      const { card, main } = buildCard();
      apply(card);
      assert.deepEqual(
        ["font-size", "color", "line-height", "display", "flex", "min-height", "max-height", "width", "margin", "padding", "overflow"].map((prop) => important(main, prop)),
        [["0", "important"], ["transparent", "important"], ["0", "important"], ["block", "important"], ["0 0 auto", "important"], ["auto", "important"], ["none", "important"], ["100%", "important"], ["0", "important"], ["0", "important"], ["visible", "important"]],
      );
    });

    it("#main-link の子要素はすべて display:none にする", () => {
      const { card, main } = buildCard();
      child(main, "extra");
      apply(card);
      assert.deepEqual(main.children.map((node) => important(node, "display")), [["none", "important"], ["none", "important"]]);
    });

    it("#video-count は 1 行の小さな文字にする", () => {
      const { card, count } = buildCard();
      apply(card);
      assert.deepEqual(
        ["display", "font-size", "line-height", "font-weight", "white-space", "overflow", "text-overflow", "max-width", "color", "font-feature-settings", "margin", "padding", "border"]
          .map((prop) => important(count, prop)),
        [
          ["block", "important"], ["12px", "important"], ["1.4", "important"], ["400", "important"], ["nowrap", "important"], ["hidden", "important"],
          ["ellipsis", "important"], ["100%", "important"], ["var(--cpa-subs-fg-secondary)", "important"], ['"tnum" 1', "important"],
          ["0", "important"], ["0", "important"], ["0", "important"],
        ],
      );
    });

    it("#subscribers（ハンドル）を隠す", () => {
      const { card, subscribers } = buildCard();
      apply(card);
      assert.deepEqual(important(subscribers, "display"), ["none", "important"]);
    });

    it("#description を隠す", () => {
      const { card, description } = buildCard();
      apply(card);
      assert.deepEqual(important(description, "display"), ["none", "important"]);
    });

    it("メンバーシップのボタンを隠す", () => {
      const { card, memberships } = buildCard();
      apply(card);
      assert.deepEqual(important(memberships, "display"), ["none", "important"]);
    });

    it("#info-section 直下の登録ボタン（#buttons）を隠す", () => {
      const { card, buttons } = buildCard();
      apply(card);
      assert.deepEqual(important(buttons, "display"), ["none", "important"]);
    });

    it("対象の要素が 1 つも無いカードは、印だけ付けて例外にしない", () => {
      const card = new FakeElement("ytd-channel-renderer");
      apply(card);
      assert.equal(card.hasAttribute("data-cpa-subs-styled"), true);
    });
  });
});
