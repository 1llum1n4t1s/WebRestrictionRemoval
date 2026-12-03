"use strict";
// search-fixer.js の startSubsSortLabelRepair のうち、search-fixer-subs.test.js が持たない内側の分岐を確かめる:
// 別 section のメニューが開いたときの旧 group の扱い、切断済みの見出し文字ノードの復元、/feed/channels を離れた後の補正の停止。
// 並べ替えメニューの共通の流れ（押下 → 開く → 項目選択 → 応答 → 完了通知）の各結果は search-fixer-subs.test.js が持つ。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadSearchFixer, trackingObserverClass } = require("./_search-fixer-harness");
const { createDocument, FakeElement } = require("./_fake-dom");

const SEAM = `{
  startSubsSortLabelRepair,
  get subsSortRepair() { return subsSortRepair; },
  get subsSortFrozen() { return subsSortFrozen; },
}`;
const NODE = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
const LABEL = "新しいアクティビティ";
const ORIGINAL = "名前順";

const element = (tag, id = "", text = "") => {
  const node = new FakeElement(tag);
  node.appendChild = (child) => { node.append(child); return child; };
  if (id) node.id = id;
  node.textContent = text;
  return node;
};

const channelsPayload = (urls) => ({
  data: { onResponseReceivedActions: [{ reloadContinuationItemsCommand: { targetId: "browse-feedFEchannels", continuationItems: [{ itemSectionRenderer: { contents: [
    { shelfRenderer: { content: { expandedShelfContentsRenderer: { items: urls.map((url) => ({ channelRenderer: { navigationEndpoint: { commandMetadata: { webCommandMetadata: { url } } } } })) } } } },
  ] } }] } }] },
});

/** 見出しのコンボボックス（名前順）を持つ section と、その見出し文字の Text ノード。 */
const headerSection = () => {
  const section = element("ytd-section-list-renderer");
  const container = element("div", "header-container");
  const tablist = element("div");
  tablist.setAttribute("role", "tablist");
  const button = element("button");
  button.setAttribute("role", "combobox");
  const chip = element("span");
  chip.className = "ytChipShapeText";
  const text = { nodeType: 3, data: ORIGINAL, isConnected: true };
  chip.childNodes = [text];
  chip.firstChild = text;
  button.append(chip);
  tablist.append(button);
  container.append(tablist);
  section.append(container);
  return { section, button, text };
};

/** 並べ替え UI を載せた /feed/channels で補正を始めたところ。 */
const page = ({ pathname = "/feed/channels" } = {}) => {
  const document = createDocument();
  const observers = [];
  const clock = { t: 0 };
  const env = loadSearchFixer({
    seam: SEAM, pathname, search: "", document,
    globals: { Node: NODE, Element: FakeElement, MutationObserver: trackingObserverClass(observers), IntersectionObserver: trackingObserverClass(observers), performance: { now: () => clock.t } },
  });
  env.fns.startSubsSortLabelRepair();
  const { section, button, text } = headerSection();
  const popup = element("yt-sheet-view-model");
  const menu = element("div");
  menu.setAttribute("role", "menu");
  const item = element("div", "", LABEL);
  item.setAttribute("role", "menuitem");
  menu.append(item);
  popup.append(menu);
  [["/@a"], ["/@b"]].forEach(([href]) => {
    const card = element("ytd-channel-renderer");
    const link = element("a", "main-link");
    link.setAttribute("href", href);
    card.append(link);
    section.append(card);
  });
  document.body.append(section, popup);
  const api = {
    ...env, document, section, button, text, popup, item, observers,
    press: (target = button) => document.dispatch("pointerdown", { target, isTrusted: true }),
    open: () => document.dispatch("yt-popup-opened", { target: popup }),
    send: () => popup.dispatch("yt-service-request-sent", { target: item }),
    complete: () => popup.dispatch("yt-service-request-completed", { target: item, detail: channelsPayload(["/@a", "/@b"]) }),
    finish: () => document.dispatch("yt-reload-continuation-finish", { target: section }),
    /** 2 つ目の section（別のチャンネル一覧）を足し、その見出しのボタンを返す。 */
    addSection() {
      const other = headerSection();
      document.body.append(other.section);
      return other;
    },
    /** 見出し文字の追従を続ける、本文の変更を見張る Observer（update を呼ぶ）。 */
    follower: () => observers.find((o) => o.observed[0]?.options?.childList && o.observed[0]?.options?.characterData),
    /** 自前で書いた Text ノードの変更を見張る Observer。 */
    owner: () => observers[0],
  };
  return api;
};

describe("startSubsSortLabelRepair", () => {
  describe("a menu opened on another section while the old group exists", () => {
    it("the old request is unfinished", () => {
      const p = page();
      p.press();
      p.open();
      p.send();
      const other = p.addSection();
      p.press(other.button);
      p.open();
      assert.deepEqual([p.fns.subsSortFrozen, p.fns.subsSortRepair], [true, null]);
    });

    it("the old group is fully settled", () => {
      const p = page();
      p.press();
      p.open();
      p.send();
      const state = p.fns.subsSortRepair;
      state.pending = null;
      state.group.requests.clear();
      const other = p.addSection();
      p.press(other.button);
      p.open();
      assert.deepEqual(
        [p.fns.subsSortFrozen, state.group, state.timer, p.timers[0].cancelled, state.section === other.section],
        [false, null, 0, true, true],
      );
    });

    it("the old request is unfinished but the menu is on the same section", () => {
      const p = page();
      p.press();
      p.open();
      p.send();
      p.press();
      p.open();
      assert.deepEqual([p.fns.subsSortFrozen, p.fns.subsSortRepair === null], [false, false]);
    });
  });

  describe("the written header text when its node is detached", () => {
    /** 補正を済ませ（見出しが LABEL になり）、section を外して update を 1 回走らせる。 */
    const repairedThenDetached = (mutate = () => {}) => {
      const p = page();
      p.press();
      p.open();
      p.send();
      p.complete();
      p.finish();
      assert.equal(p.text.data, LABEL);
      mutate(p);
      p.section.remove();
      p.follower().callback([]);
      return p;
    };

    it("a node that is detached and still holds the written label", () => {
      const p = repairedThenDetached((q) => { q.text.isConnected = false; });
      assert.deepEqual([p.text.data, p.fns.subsSortRepair.writes.size], [ORIGINAL, 0]);
    });

    it("a node that is detached and was changed by the site", () => {
      const p = repairedThenDetached((q) => { q.text.isConnected = false; q.text.data = "別の文字"; });
      assert.deepEqual([p.text.data, p.fns.subsSortRepair.writes.size], ["別の文字", 0]);
    });

    it("a node that is still connected", () => {
      const p = repairedThenDetached();
      assert.deepEqual([p.text.data, p.fns.subsSortRepair.writes.size, p.owner().observed.at(-1).target === p.text], [LABEL, 1, true]);
    });
  });

  describe("the header label after leaving /feed/channels", () => {
    it("the page changed before the finish event", () => {
      const p = page();
      p.press();
      p.open();
      p.send();
      p.complete();
      p.location.pathname = "/feed/subscriptions";
      p.finish();
      assert.equal(p.text.data, ORIGINAL);
    });

    it("the page changed while following the header", () => {
      const p = page();
      p.press();
      p.open();
      p.send();
      p.complete();
      p.finish();
      p.location.pathname = "/feed/subscriptions";
      p.text.data = ORIGINAL;
      p.follower().callback([]);
      assert.equal(p.text.data, ORIGINAL);
    });
  });
});
