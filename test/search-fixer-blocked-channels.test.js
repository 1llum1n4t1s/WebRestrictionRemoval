"use strict";
// 判定: 残す。storage の初期取得・通知を受けてカードを除去する流れは、search-fixer.js を vm で動かす層でしか証明できない
// （純粋な正規化・照合の境界値は search-fixer-channels.test.js などが持つ）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { SearchFixer, StorageKeys, Actions, SenderCheck } = require("./_load-actions");

const source = fs.readFileSync(path.join(__dirname, "../src/content/search-fixer.js"), "utf8");

const fixture = (pathname) => {
  const cards = [];
  const events = {};
  let initialResolve, changed;
  const classes = { add() {}, remove() {}, toggle() {}, contains: () => false };
  function card(key) {
    let button;
    const link = { getAttribute: () => `/${key}`, textContent: key };
    const channel = { offsetParent: {}, querySelector: () => link,
      parentElement: { querySelector: () => button },
      insertAdjacentElement: (where, el) => { button = el; } };
    const result = { isConnected: true, classList: classes,
      closest: () => null,
      querySelectorAll: (selector) => selector === "ytd-channel-name" ? [channel] : [],
      querySelector: (selector) => selector.includes("ytLockupMetadataViewModelMetadata") ? link : null,
      remove() { this.isConnected = false; }, get button() { return button; } };
    cards.push(result);
    return result;
  }
  const document = { readyState: "complete", documentElement: { classList: classes },
    addEventListener: (name, fn) => { events[name] = fn; },
    getElementById: () => null, querySelector: () => null,
    querySelectorAll: (selector) => selector.includes("#primary ytd-item-section-renderer ytd-video-renderer") || selector === "yt-lockup-view-model" ? cards.filter((c) => c.isConnected) : [],
    createElement: () => ({ dataset: {}, setAttribute() {}, addEventListener() {} }) };
  const window = { addEventListener() {} }; window.top = window;
  const context = vm.createContext({ window, document, SearchFixer, StorageKeys, Actions, SenderCheck,
    location: { pathname, search: "?search_query=sample", href: `https://www.youtube.com${pathname}` },
    URL, URLSearchParams, AbortController, console,
    chrome: { runtime: { id: "extension", onMessage: { addListener() {} } },
      i18n: { getMessage: () => "Block channel" },
      storage: { local: { get: () => new Promise((resolve) => { initialResolve = resolve; }) },
        onChanged: { addListener: (fn) => { changed = fn; } } } },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, clearTimeout() {}, clearInterval() {} });
  vm.runInContext(source, context);
  const settings = { [StorageKeys.SEARCH_FIXER_ENABLED]: true,
    [StorageKeys.SEARCH_FIXER_FEATURES]: { channelBlocklist: true } };
  return { card,
    async initial(blocked = []) { initialResolve({ ...settings, [StorageKeys.SEARCH_FIXER_BLOCKED_CHANNELS]: blocked }); await Promise.resolve(); await Promise.resolve(); },
    change(blocked) { changed({ [StorageKeys.SEARCH_FIXER_BLOCKED_CHANNELS]: { newValue: blocked } }, "local"); },
    navigate() { events["yt-navigate-finish"](); } };
};

const connected = (...cards) => cards.map((card) => card.isConnected);

describe("channel blocklist", () => {
  for (const pathname of ["/results", "/feed/subscriptions"]) {
    describe(pathname, () => {
      it("the stored list removes a listed channel and keeps an unlisted one", async () => {
        const f = fixture(pathname);
        const unknown = f.card("@unknown");
        const blocked = f.card("@blocked");
        await f.initial([{ key: "@BLOCKED", name: "blocked" }]);
        assert.deepStrictEqual(connected(unknown, blocked), [true, false]);
      });

      it("an added entry removes the card already on screen", async () => {
        const f = fixture(pathname);
        const unknown = f.card("@unknown");
        await f.initial([]);
        f.change([{ key: "@unknown" }]);
        assert.deepStrictEqual(connected(unknown), [false]);
      });

      it("a card rendered after the entry was cleared is kept", async () => {
        const f = fixture(pathname);
        f.card("@unknown");
        await f.initial([]);
        f.change([{ key: "@unknown" }]);
        f.change([]);
        const restored = f.card("@unknown");
        f.navigate();
        assert.deepStrictEqual(connected(restored), [true]);
      });

      it("the first 500 entries are applied and the 501st is ignored", async () => {
        const f = fixture(pathname);
        const first = f.card("@channel0");
        const last = f.card("@channel499");
        const overflow = f.card("@channel500");
        f.change(Array.from({ length: 501 }, (_, i) => ({ key: `@channel${i}` })));
        await f.initial([]);
        assert.deepStrictEqual(connected(first, last, overflow), [false, false, true]);
      });

      it("a notification that arrived before the initial read is not rolled back by it", async () => {
        const f = fixture(pathname);
        const stale = f.card("@stale");
        f.change([{ key: "@other" }]);
        await f.initial([{ key: "@stale" }]);
        assert.deepStrictEqual(connected(stale), [true]);
      });
    });
  }

  describe("/results", () => {
    it("an unlisted card gets a block button", async () => {
      const f = fixture("/results");
      const unknown = f.card("@unknown");
      await f.initial([{ key: "@blocked" }]);
      assert.ok(unknown.button);
    });

    it("a card rendered when the list is empty gets a block button", async () => {
      const f = fixture("/results");
      f.card("@unknown");
      await f.initial([{ key: "@unknown" }]);
      f.change([]);
      const restored = f.card("@unknown");
      f.navigate();
      assert.ok(restored.button);
    });
  });
});
