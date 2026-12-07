"use strict";

/**
 * youtube-ng-words.js の面ごとの抽出と隠す単位、復元、Shorts の送りを確認する。
 * 偽 DOM はセレクタを解釈しないので、実ページのセレクタの正しさはここでは確かめられない。
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { SearchFixer, StorageKeys, Actions, YouTubeShorts } = require("./_load-actions");
const { loadContentScript, FakeNode, createFakeDocument } = require("./_content-harness");

const HIDDEN = "__cpa-yt-ngw-hidden";

class Node extends FakeNode {
  constructor(...matchedBy) {
    super();
    this.matchedBy = matchedBy;
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches?.(selector)) return node;
    return null;
  }
}

/** セレクタごとの子要素（文字列は textContent と title / href 以外の属性なしの葉）を持つ要素。 */
const element = (children = {}, ...matchedBy) => {
  const node = new Node(...matchedBy);
  for (const [selector, value] of Object.entries(children)) {
    const leaf = new Node();
    leaf.textContent = value;
    node.keyed.set(selector, [leaf]);
  }
  return node;
};

const setup = () => {
  const document = createFakeDocument();
  const location = { pathname: "/", href: "https://www.youtube.com/" };
  const window = { addEventListener() {} };
  window.top = window;
  const h = { document, location, now: 0, timers: new Map(), subscription: null };
  let timerId = 0;
  const seam = loadContentScript("youtube-ng-words.js", {
    window, document, location,
    chrome: { runtime: { id: "test" } },
    SearchFixer, StorageKeys, Actions, YouTubeShorts,
    CleanerCore: { subscribeStored: (options) => { h.subscription = options; } },
    MutationObserver: class { observe() {} disconnect() {} },
    Date: { now: () => h.now },
    setTimeout: (callback) => { h.timers.set(++timerId, callback); return timerId; },
    clearTimeout: (id) => { h.timers.delete(id); },
  }, "{ SURFACES, SHORTS, AUTONAV }");
  Object.assign(h, seam);
  h.apply = (words, { enabled = true, ngWords = true } = {}) => h.subscription.onStored({
    [StorageKeys.SEARCH_FIXER_ENABLED]: enabled,
    [StorageKeys.SEARCH_FIXER_FEATURES]: { ngWords },
    [StorageKeys.SEARCH_FIXER_NG_WORDS]: words,
  });
  /** yt-navigate-finish を発火して即時に走査させる。 */
  h.navigate = () => { for (const listener of document.listeners.get("yt-navigate-finish") ?? []) listener(); };
  return h;
};

describe("一覧と終了画面のカード", () => {
  /** 面の定義の番号と、タイトル / チャンネルの取得元から偽カードを作る。 */
  const addCard = (h, index, { title, channel }, wrapper) => {
    const surface = h.SURFACES[index];
    const children = { [surface.title[0][0]]: title };
    if (typeof surface.channel !== "function" && surface.channel.length) children[surface.channel[0][0]] = channel;
    const card = element(children, ...(surface.keep && channel === "再生中" ? [surface.keep] : []));
    const [selector, attribute] = surface.title[0];
    if (attribute) card.querySelector(selector).setAttribute(attribute, title);
    const unit = wrapper ? element({}, surface.unit) : card;
    if (wrapper) unit.append(card);
    h.document.body.append(unit);
    h.document.keyed.set(surface.card, [...(h.document.keyed.get(surface.card) ?? []), card]);
    return { card, unit };
  };

  it("どの面もタイトル一致で隠し、不一致は残す", () => {
    const h = setup();
    const cards = h.SURFACES.map((_, index) => ({
      hit: addCard(h, index, { title: "ＡＰＥＸ ランク", channel: "x" }),
      miss: addCard(h, index, { title: "料理", channel: "x" }),
    }));
    h.apply(["apex"]);
    for (const { hit, miss } of cards) {
      assert.equal(hit.unit.classList.contains(HIDDEN), true);
      assert.equal(miss.unit.classList.contains(HIDDEN), false);
    }
  });

  it("チャンネル名の一致でも隠し、枠がある面は枠ごと隠す", () => {
    const h = setup();
    const video = addCard(h, 1, { title: "配信", channel: "VALORANT 公式" });
    const shorts = addCard(h, 2, { title: "valorant clip" }, true);
    h.apply(["valorant"]);
    assert.equal(video.unit.classList.contains(HIDDEN), true);
    assert.equal(shorts.unit.classList.contains(HIDDEN), true);
    assert.equal(shorts.card.classList.contains(HIDDEN), false);
  });

  it("lockup は 1 行目のリンク、無ければ 1 行目の文字列をチャンネル名として照合する", () => {
    const h = setup();
    const linked = element({ 'a[href^="/@"], a[href^="/channel/"]': "APEX 公式" });
    const textOnly = element();
    textOnly.textContent = " A と apex ";
    const cards = [linked, textOnly].map((row) => {
      const { card, unit } = addCard(h, 0, { title: "配信" }, true);
      card.keyed.set("yt-content-metadata-view-model .ytContentMetadataViewModelMetadataRow", [row]);
      return unit;
    });
    h.apply(["apex"]);
    for (const unit of cards) assert.equal(unit.classList.contains(HIDDEN), true);
  });

  it("再生リストパネルの再生中の項目は隠さない", () => {
    const h = setup();
    const playing = addCard(h, 3, { title: "apex", channel: "再生中" });
    h.apply(["apex"]);
    assert.equal(playing.unit.classList.contains(HIDDEN), false);
  });

  it("語の削除と OFF で元に戻し、使い回された要素は判定し直す", () => {
    const h = setup();
    const { card, unit } = addCard(h, 1, { title: "apex", channel: "x" });
    h.apply(["apex"]);
    assert.equal(unit.classList.contains(HIDDEN), true);

    const title = card.querySelector("a#video-title");
    title.setAttribute("title", "料理");
    h.navigate();
    assert.equal(unit.classList.contains(HIDDEN), false);

    title.setAttribute("title", "apex 2");
    h.navigate();
    assert.equal(unit.classList.contains(HIDDEN), true);

    for (const [words, options] of [[[], {}], [["apex"], { enabled: false }], [["apex"], { ngWords: false }]]) {
      h.apply(["apex"]);
      h.apply(words, options);
      assert.equal(unit.classList.contains(HIDDEN), false);
    }
  });
});

describe("自動再生の次の動画", () => {
  it("#movie_player 内の overlay とボタンだけを使って取り消す", () => {
    const h = setup();
    const clicks = [];
    const button = (name) => Object.assign(new Node(), { click: () => clicks.push(name), getClientRects: () => [1] });
    const overlay = element({ [h.AUTONAV.title[0][0]]: "apex" });
    // 別のプレーヤーの部品は document 全体の検索では先に見つかる
    h.document.keyed.set(h.AUTONAV.overlay, [overlay]);
    h.document.keyed.set(h.AUTONAV.cancel, [button("other")]);
    h.apply(["apex"]);
    assert.deepEqual(clicks, []);

    const player = element();
    player.keyed.set(h.AUTONAV.overlay, [overlay]);
    player.keyed.set(h.AUTONAV.cancel, [button("main")]);
    h.document.keyed.set(h.AUTONAV.player, [player]);
    h.navigate();
    assert.deepEqual(clicks, ["main"]);
  });
});

describe("Shorts の再生画面", () => {
  const shortsPage = () => {
    const h = setup();
    const clicks = [];
    const video = { muted: false };
    const button = (name) => ({ disabled: false, visible: true, click: () => clicks.push(name),
      getClientRects() { return this.visible ? [1] : []; } });
    const up = button("up");
    const down = button("down");
    h.document.keyed.set(h.SHORTS.video, [video]);
    h.document.keyed.set(h.SHORTS.up, [up]);
    h.document.keyed.set(h.SHORTS.down, [down]);
    const show = (id, index, title, channel = "ch") => {
      h.location.pathname = `/shorts/video-${id}`;
      const sequence = new Node();
      sequence.setAttribute("id", String(index));
      h.document.keyed.set(h.SHORTS.sequence, [sequence]);
      for (const [[[selector]], text] of [[h.SHORTS.title, title], [h.SHORTS.channel, channel]]) {
        h.document.keyed.set(selector, [element({ x: "" })]);
        h.document.keyed.get(selector)[0].textContent = text;
      }
      h.navigate();
    };
    return Object.assign(h, { clicks, video, up, down, show });
  };

  it("一致したら消音して 1 回だけ次へ送り、不一致で音を戻す", () => {
    const h = shortsPage();
    h.apply(["apex"]);
    h.show("a", 0, "apex");
    h.navigate();
    assert.deepEqual(h.clicks, ["down"]);
    assert.equal(h.video.muted, true);
    h.show("b", 1, "料理");
    assert.equal(h.video.muted, false);
  });

  it("利用者の消音は解除せず、OFF では自分の消音を戻す", () => {
    const h = shortsPage();
    h.video.muted = true;
    h.apply(["apex"]);
    h.show("a", 0, "apex");
    h.show("b", 1, "料理");
    assert.equal(h.video.muted, true);
    h.video.muted = false;
    h.show("c", 2, "apex 2");
    h.apply([]);
    assert.equal(h.video.muted, false);
  });

  it("上へ戻ってきた一致動画は上へ抜け、戻れないときは下へ送る", () => {
    const h = shortsPage();
    h.apply(["apex"]);
    h.show("b", 2, "料理");
    h.show("a", 1, "apex");
    assert.deepEqual(h.clicks, ["up"]);
    h.up.visible = false;
    h.show("z", 0, "apex 0");
    assert.deepEqual(h.clicks, ["up", "down"]);
  });

  it("URL だけ先に変わって前の動画の表示が残る間は送らない", () => {
    const h = shortsPage();
    h.apply(["apex"]);
    h.show("a", 0, "apex", "ch1");
    h.show("b", 0, "apex", "ch1");
    assert.deepEqual(h.clicks, ["down"]);
    h.show("b", 1, "料理", "ch1");
    assert.deepEqual(h.clicks, ["down"]);
    assert.equal(h.video.muted, false);
  });

  it("同じ表示が続く本当の別動画は、待ち時間の後に送る", () => {
    const h = shortsPage();
    h.apply(["apex"]);
    h.show("a", 0, "apex");
    h.show("b", 1, "apex");
    assert.deepEqual(h.clicks, ["down"]);
    h.now += 1500;
    h.navigate();
    assert.deepEqual(h.clicks, ["down", "down"]);
  });

  it("連続スキップは 20 回で止め、不一致を挟むと数え直す", () => {
    const h = shortsPage();
    h.apply(["apex"]);
    for (let i = 0; i < 25; i += 1) h.show(`v${i}`, i, `apex ${i}`);
    assert.equal(h.clicks.length, 20);
    assert.equal(h.video.muted, false);
    h.show("ok", 25, "料理");
    h.show("again", 26, "apex");
    assert.equal(h.clicks.length, 21);
  });

  it("上へ送っても変わらなければ下へ 1 回送り直し、それでも駄目なら音を戻す", () => {
    const h = shortsPage();
    h.apply(["apex"]);
    h.show("b", 2, "料理");
    h.show("a", 1, "apex");
    h.apply(["apex"]); // 同じ語の再通知では送り直さない
    assert.deepEqual(h.clicks, ["up"]);
    h.now += 2000;
    h.navigate();
    assert.deepEqual(h.clicks, ["up", "down"]);
    assert.equal(h.video.muted, true);
    h.now += 2000;
    h.navigate();
    h.navigate();
    assert.deepEqual(h.clicks, ["up", "down"]);
    assert.equal(h.video.muted, false);
  });
});
