"use strict";

/**
 * youtube-unsubscribed-home.js の判定と復元、読み込み停止、一覧の取得条件を確認する。
 * 偽 DOM は属性の前方一致などを解釈しないので、実ページのセレクタの正しさはここでは確かめられない。
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { SearchFixer, StorageKeys, Actions } = require("./_load-actions");
const { loadContentScript } = require("./_content-harness");
const { createDocument, createObserverClass } = require("./_fake-dom");

const HIDDEN = "__cpa-yt-unsub-hidden";
const BLOCKED = "__cpa-yt-unsub-blocked";
const BUTTON = ".__cpa-yt-unsub-more";
const SUBSCRIBED_ID = "UCsubscribed0000000000";
const accountScript = (datasyncId) => `ytcfg.set({"LOGGED_IN":true,"SESSION_INDEX":"0","DATASYNC_ID":"${datasyncId}"});`;
const ACCOUNT_SCRIPT = accountScript("111||");

const channelsData = {
  contents: {
    twoColumnBrowseResultsRenderer: {
      tabs: [{ tabRenderer: { tabIdentifier: "FEchannels", content: [{ channelRenderer: {
        channelId: SUBSCRIBED_ID,
        navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: "/@Subscribed" } } },
        subscribeButton: { subscribeButtonRenderer: { subscribed: true } },
      } }] } }],
    },
  },
};
const channelsHtml = (account = ACCOUNT_SCRIPT, data = channelsData) =>
  `<script>${account}</script><script>var ytInitialData = ${JSON.stringify(data)};</script>`;

const flush = () => new Promise((resolve) => setImmediate(resolve));

const setup = ({ pathname = "/", html = channelsHtml(), ok = true } = {}) => {
  const document = createDocument();
  const make = (tag, parent, attributes = {}) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    parent.append(node);
    return node;
  };
  document.scripts = [{ textContent: ACCOUNT_SCRIPT }];
  const browse = make("ytd-browse", document.body, { "page-subtype": "home" });
  const grid = make("ytd-rich-grid-renderer", browse);
  const contents = make("div", grid, { id: "contents" });
  const location = { pathname, search: "", hostname: "www.youtube.com" };
  const window = { addEventListener() {} };
  window.top = window;
  const storage = new Map();
  const h = { document, location, contents, grid, storage, now: 1_000_000, fetches: 0, html, ok, observers: [] };
  let subscription = null;
  loadContentScript("youtube-unsubscribed-home.js", {
    window, document, location,
    chrome: { runtime: { id: "test" }, i18n: { getMessage: (key) => key } },
    SearchFixer, StorageKeys, Actions,
    CleanerCore: { subscribeStored: (options) => { subscription = options; } },
    MutationObserver: createObserverClass(h.observers),
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value); },
      removeItem: (key) => { storage.delete(key); },
    },
    fetch: async () => {
      h.fetches += 1;
      await h.gate;
      return { ok: h.ok, headers: { get: () => null }, text: async () => h.html };
    },
    performance: { now: () => 1000 },
    Date: { now: () => h.now },
    setTimeout: () => 1,
    clearTimeout: () => {},
    console: { log() {} },
  });

  /** 以後の応答を、返り値の関数を呼ぶまで止める。 */
  h.hold = () => {
    let release;
    h.gate = new Promise((resolve) => { release = resolve; });
    return async () => {
      release();
      await flush();
    };
  };
  h.subscribe = () => {
    const control = document.createElement("yt-subscribe-button-view-model");
    document.body.append(control);
    document.dispatch("click", { target: control });
  };
  h.apply = async ({ enabled = true, feature = true } = {}) => {
    subscription.onStored({
      [StorageKeys.SEARCH_FIXER_ENABLED]: enabled,
      [StorageKeys.SEARCH_FIXER_FEATURES]: { hideUnsubscribedHome: feature },
    });
    await flush();
  };
  /** grid への追加として MutationObserver を呼ぶ。 */
  h.mutate = async () => {
    h.observers.at(-1).callback([{ target: contents }]);
    await flush();
  };
  h.navigate = async () => {
    document.dispatch("yt-navigate-finish");
    await flush();
  };
  h.card = (...hrefs) => {
    const card = make("ytd-rich-item-renderer", contents);
    const metadata = make("div", card, { class: "ytLockupMetadataViewModelMetadata" });
    for (const href of hrefs) make("a", metadata, { href });
    return card;
  };
  /** 1 回分の追加読み込み: 古い続きの要素を外し、カードと新しい続きの要素を足す。 */
  h.load = async (...hrefs) => {
    contents.querySelector("ytd-continuation-item-renderer")?.remove();
    for (const href of hrefs) h.card(href);
    make("ytd-continuation-item-renderer", contents);
    await h.mutate();
  };
  h.hidden = (card) => card.classList.contains(HIDDEN);
  h.blocked = () => document.documentElement.classList.contains(BLOCKED);
  h.button = () => grid.querySelector(BUTTON);
  return h;
};

describe("カードの判定", () => {
  it("未登録のカードだけを隠し、登録済み・キーなし・広告は残す", async () => {
    const h = setup();
    const other = h.card("/@other");
    const handle = h.card("/@SUBSCRIBED");
    const id = h.card(`/channel/${SUBSCRIBED_ID}`);
    const collab = h.card("/@other", "/@subscribed");
    const mix = h.card();
    const ad = h.card("/@other");
    ad.append(h.document.createElement("ytd-ad-slot-renderer"));
    await h.apply();
    assert.deepEqual([other, handle, id, collab, mix, ad].map(h.hidden), [true, false, false, false, false, false]);
    assert.equal(h.fetches, 1);
  });

  it("要素が使い回されたら判定し直し、ホーム以外へ移ると戻す", async () => {
    const h = setup();
    const card = h.card("/@other");
    await h.apply();
    card.querySelector("a").setAttribute("href", "/@subscribed");
    await h.mutate();
    assert.equal(h.hidden(card), false);
    card.querySelector("a").setAttribute("href", "/@other");
    await h.mutate();
    h.location.pathname = "/watch";
    await h.navigate();
    assert.equal(h.hidden(card), false);
  });

  for (const [name, options] of [
    ["取得に失敗した", { ok: false }],
    ["取得した HTML のアカウントが違う", { html: channelsHtml(accountScript("222||")) }],
    ["一覧に続きがある", { html: channelsHtml(ACCOUNT_SCRIPT, { contents: { ...channelsData.contents, more: { continuationItemRenderer: {} } } }) }],
  ]) {
    it(`${name}ときは 1 枚も隠さず、取得を繰り返さない`, async () => {
      const h = setup(options);
      const card = h.card("/@other");
      await h.apply();
      await h.mutate();
      await h.mutate();
      assert.equal(h.hidden(card), false);
      assert.equal(h.fetches, 1);
    });
  }

  it("アカウントが分からないときは取得もしない", async () => {
    const h = setup();
    h.document.scripts = [];
    const card = h.card("/@other");
    await h.apply();
    assert.equal(h.hidden(card), false);
    assert.equal(h.fetches, 0);
  });
});

describe("一覧のキャッシュ", () => {
  it("TTL 内は使い回し、切れたら取り直す", async () => {
    const h = setup();
    h.card("/@other");
    await h.apply();
    h.now += SearchFixer.SUBS_KEYS_TTL_MS - 1;
    await h.mutate();
    assert.equal(h.fetches, 1);
    h.now += 1;
    await h.mutate();
    assert.equal(h.fetches, 2);
  });

  it("別アカウントのキャッシュは使わずに取り直す", async () => {
    const h = setup();
    h.storage.set(SearchFixer.SUBS_KEYS_CACHE_KEY, JSON.stringify({ account: "9|", ts: h.now, keys: ["@other"] }));
    const card = h.card("/@other");
    await h.apply();
    assert.equal(h.fetches, 1);
    assert.equal(h.hidden(card), true);
  });

  it("登録ボタンが押されたら次の判定で取り直す", async () => {
    const h = setup();
    h.card("/@other");
    await h.apply();
    h.subscribe();
    assert.equal(h.storage.size, 0);
    await h.mutate();
    assert.equal(h.fetches, 2);
  });

  it("取り直し中は直前の一覧で隠したままにし、完了したら新しい一覧を使う", async () => {
    const h = setup();
    const card = h.card("/@added");
    await h.apply();
    await h.load("/@other");
    await h.load("/@other");
    await h.load("/@other");
    const release = h.hold();
    h.subscribe();
    await h.mutate();
    assert.equal(h.fetches, 2);
    assert.deepEqual([h.hidden(card), h.blocked()], [true, true]);
    const added = { channelRenderer: {
      navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: "/@added" } } },
      subscribeButton: { subscribeButtonRenderer: { subscribed: true } },
    } };
    h.html = channelsHtml(ACCOUNT_SCRIPT, { contents: { ...channelsData.contents, added } });
    await release();
    assert.equal(h.hidden(card), false);
  });

  it("期限切れの取り直しに失敗したら直前の一覧を捨て、抑制中も使わない", async () => {
    const h = setup();
    const card = h.card("/@other");
    await h.apply();
    const release = h.hold();
    h.now += SearchFixer.SUBS_KEYS_TTL_MS;
    await h.mutate();
    assert.equal(h.hidden(card), true);
    h.ok = false;
    await release();
    assert.equal(h.hidden(card), false);
    await h.mutate();
    assert.equal(h.hidden(card), false);
    assert.equal(h.fetches, 2);
  });

  it("/feed/channels では通信せず document から保存する", async () => {
    const h = setup({ pathname: "/feed/channels" });
    h.document.scripts = [{ textContent: ACCOUNT_SCRIPT }, { textContent: `var ytInitialData = ${JSON.stringify(channelsData)};` }];
    await h.apply();
    assert.equal(h.fetches, 0);
    assert.match(h.storage.get(SearchFixer.SUBS_KEYS_CACHE_KEY), /@subscribed/);
  });
});

describe("読み込みの停止", () => {
  it("追加分が続けて 2 回全部隠れたら止め、ボタンで 1 回分だけ解除する", async () => {
    const h = setup();
    await h.apply();
    await h.load("/@other");
    await h.load("/@other");
    assert.equal(h.blocked(), false);
    await h.load("/@other");
    assert.equal(h.blocked(), true);
    assert.equal(h.button().textContent, "ytUnsubscribedHomeLoadMore");

    h.button().dispatch("click");
    await h.mutate();
    assert.equal(h.blocked(), false);
    assert.equal(h.button(), null);
    await h.load("/@other");
    assert.equal(h.blocked(), true);
  });

  it("表示されるカードが追加されたら数え直す", async () => {
    const h = setup();
    await h.apply();
    await h.load("/@other");
    await h.load("/@other");
    await h.load("/@subscribed");
    await h.load("/@other");
    assert.equal(h.blocked(), false);
  });

  it("OFF でクラスとボタンを消して元に戻し、OFF の間は取得しない", async () => {
    const h = setup();
    await h.apply();
    await h.load("/@other");
    await h.load("/@other");
    await h.load("/@other");
    await h.apply({ feature: false });
    assert.equal(h.blocked(), false);
    assert.equal(h.button(), null);
    assert.equal(h.contents.querySelectorAll(`.${HIDDEN}`).length, 0);

    const off = setup();
    off.card("/@other");
    await off.apply({ enabled: false });
    await off.apply({ feature: false });
    assert.equal(off.fetches, 0);
  });
});
