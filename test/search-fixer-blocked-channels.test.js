"use strict";
// search-fixer.js の除外リスト購読（storage の初期取得・onChanged 通知 → blockedChannelKeys → カード除去 / 登録ボタン）。
// 押し下げ判定: 残す。初期取得と通知を受けてカードを除去する流れは、search-fixer.js を vm で動かす層でしか証明できない
// （正規化・500 件上限の純粋関数は lib 側のテストが持ち、ここはその結果が除去へ届くことだけを確かめる）。
// Cases（購読の入口）: 初期取得（登録あり・空）/ 通知（追加・解除・他の key だけ・local 以外の area）/
// 通知と初期取得の前後関係 / 上限 500 件の内側・外側 / 解除後に描画されたカード / 登録ボタン（未登録・空の一覧）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { SearchFixer, StorageKeys, Actions, SenderCheck } = require("./_load-actions");

// 解析は 1 回だけ。テストごとの context へ同じ Script を流す。
const script = new vm.Script(fs.readFileSync(path.join(__dirname, "../src/content/search-fixer.js"), "utf8"));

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
  script.runInContext(context);
  const settings = { [StorageKeys.SEARCH_FIXER_ENABLED]: true,
    [StorageKeys.SEARCH_FIXER_FEATURES]: { channelBlocklist: true } };
  return { card,
    async initial(blocked = []) { initialResolve({ ...settings, [StorageKeys.SEARCH_FIXER_BLOCKED_CHANNELS]: blocked }); await Promise.resolve(); await Promise.resolve(); },
    change(blocked, area = "local") { changed({ [StorageKeys.SEARCH_FIXER_BLOCKED_CHANNELS]: { newValue: blocked } }, area); },
    changeOther() { changed({ unrelated: { newValue: 1 } }, "local"); },
    navigate() { events["yt-navigate-finish"](); } };
};

const connected = (...cards) => cards.map((card) => card.isConnected);
const buttonData = (card) => ({ ...card.button.dataset });

describe("除外リストの購読", () => {
  for (const pathname of ["/results", "/feed/subscriptions"]) {
    describe(pathname, () => {
      it("初期取得の登録を除去し、未登録は残す（key は大文字小文字を区別しない）", async () => {
        const f = fixture(pathname);
        const unknown = f.card("@unknown");
        const blocked = f.card("@blocked");
        await f.initial([{ key: "@BLOCKED", name: "blocked" }]);
        assert.deepStrictEqual(connected(unknown, blocked), [true, false]);
      });

      it("初期取得が空なら何も除去しない", async () => {
        const f = fixture(pathname);
        const unknown = f.card("@unknown");
        await f.initial([]);
        assert.deepStrictEqual(connected(unknown), [true]);
      });

      it("通知で追加された登録は、表示中のカードを除去する", async () => {
        const f = fixture(pathname);
        const unknown = f.card("@unknown");
        await f.initial([]);
        f.change([{ key: "@unknown" }]);
        assert.deepStrictEqual(connected(unknown), [false]);
      });

      it("通知で解除された後に描画されたカードは残す", async () => {
        const f = fixture(pathname);
        f.card("@unknown");
        await f.initial([]);
        f.change([{ key: "@unknown" }]);
        f.change([]);
        const restored = f.card("@unknown");
        f.navigate();
        assert.deepStrictEqual(connected(restored), [true]);
      });

      it("除外リストと関係のない通知では、登録を変えない", async () => {
        const f = fixture(pathname);
        await f.initial([{ key: "@blocked" }]);
        f.changeOther();
        const blocked = f.card("@blocked");
        f.navigate();
        assert.deepStrictEqual(connected(blocked), [false]);
      });

      it("local 以外の area の通知は無視する", async () => {
        const f = fixture(pathname);
        const unknown = f.card("@unknown");
        await f.initial([]);
        f.change([{ key: "@unknown" }], "sync");
        assert.deepStrictEqual(connected(unknown), [true]);
      });

      it("500 件目までを適用し、501 件目は無視する", async () => {
        const f = fixture(pathname);
        const first = f.card("@channel0");
        const last = f.card("@channel499");
        const overflow = f.card("@channel500");
        f.change(Array.from({ length: 501 }, (_, i) => ({ key: `@channel${i}` })));
        await f.initial([]);
        assert.deepStrictEqual(connected(first, last, overflow), [false, false, true]);
      });

      it("初期取得より先に届いた通知は、初期取得で巻き戻さない", async () => {
        const f = fixture(pathname);
        const stale = f.card("@stale");
        f.change([{ key: "@other" }]);
        await f.initial([{ key: "@stale" }]);
        assert.deepStrictEqual(connected(stale), [true]);
      });
    });
  }

  describe("/results の登録ボタン", () => {
    it("未登録のカードには、key と名前を持つ登録ボタンを付ける", async () => {
      const f = fixture("/results");
      const unknown = f.card("@unknown");
      await f.initial([{ key: "@blocked" }]);
      assert.deepStrictEqual(buttonData(unknown), { cpaChannelKey: "@unknown", cpaChannelName: "@unknown" });
    });

    it("解除後に描画されたカードにも登録ボタンを付ける", async () => {
      const f = fixture("/results");
      f.card("@unknown");
      await f.initial([{ key: "@unknown" }]);
      f.change([]);
      const restored = f.card("@unknown");
      f.navigate();
      assert.deepStrictEqual(buttonData(restored), { cpaChannelKey: "@unknown", cpaChannelName: "@unknown" });
    });

    it("登録済みのカードにはボタンを付けない", async () => {
      const f = fixture("/results");
      const blocked = f.card("@blocked");
      await f.initial([{ key: "@blocked" }]);
      assert.equal(blocked.button, undefined);
    });
  });
});
