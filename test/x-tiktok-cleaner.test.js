"use strict";

// x-cleaner.js（クラス付与・「フォロー中」タブ切替）と tiktok-cleaner.js（クラス付与）。
// CleanerCore は購読設定を捕まえるだけの偽物にし、onUpdate を直接呼んで駆動する。
// 押し下げ判定: 対象は IIFE 内のクロージャで、DOM・タイマー・observer に依存するため純粋関数へ移せない。
// 全 describe を「残す（src は取り出し不可）」とする。取り出し候補は src/content/x-cleaner.js の
// switchToFollowingTab（:141、cccc max=9。タブ選択状態と試行済みフラグの判定）。
// x-cleaner の純粋部分（isHomePath・mergeFeatures）は actions のテストが持つ。

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions.js");
const { loadContentScript, FakeNode, createFakeDocument } = require("./_content-harness.js");

const TAB_SELECTOR = '[role="tablist"] [role="tab"]';

class FakeTab extends FakeNode {
  constructor(selected) {
    super("div");
    this.setAttribute("aria-selected", String(selected));
    this.clicks = 0;
  }
  click() { this.clicks++; }
}

/** 共通の偽ブラウザ環境。guard / topFrame で起動ガードを切り替えられる。 */
const createEnv = ({ file, guardKey, pathname = "/home", topFrame = true, guard = false }) => {
  const document = createFakeDocument();
  const windowListeners = new Map();
  const window = {
    addEventListener: (type, listener) => windowListeners.set(type, listener),
  };
  if (guard) window[guardKey] = true;
  window.top = topFrame ? window : {};
  const chrome = { runtime: { id: "extension-id" } };
  const location = { pathname };
  const subscriptions = [];
  const frames = new Map();
  const timeouts = new Map();
  const observers = [];
  let nextId = 1;
  class FakeObserver {
    constructor(callback) { this.callback = callback; this.disconnected = false; this.targets = []; observers.push(this); }
    observe(target, options) { this.targets.push([target, options]); }
    disconnect() { this.disconnected = true; }
  }
  const globals = {
    window, document, chrome, location,
    CleanerCore: { subscribe: (config) => subscriptions.push(config) },
    StorageKeys: G.StorageKeys,
    Actions: G.Actions,
    XCleaner: G.XCleaner,
    TikTokCleaner: G.TikTokCleaner,
    MutationObserver: FakeObserver,
    requestAnimationFrame: (callback) => { const id = nextId++; frames.set(id, callback); return id; },
    cancelAnimationFrame: (id) => frames.delete(id),
    setTimeout: (callback, delay) => { const id = nextId++; timeouts.set(id, { callback, delay }); return id; },
    clearTimeout: (id) => timeouts.delete(id),
  };
  loadContentScript(file, globals);
  const root = document.documentElement;
  return {
    root, chrome, location, subscriptions, observers, windowListeners, document, window,
    update: (patch) => subscriptions[0].onUpdate(patch),
    classes: () => root.classList.toArray(),
    runFrames: () => { const run = [...frames.values()]; frames.clear(); run.forEach((callback) => callback()); },
    runTimeouts: () => { const run = [...timeouts.values()]; timeouts.clear(); run.forEach((timer) => timer.callback()); },
    pendingFrames: () => frames.size,
    pendingTimeouts: () => [...timeouts.values()].map((timer) => timer.delay),
    setTabs: (...tabs) => document.keyed.set(TAB_SELECTOR, tabs),
    mergeFeatures: (raw) => subscriptions[0].mergeFeatures(raw),
  };
};

const xEnv = (options = {}) => createEnv({ file: "x-cleaner.js", guardKey: "__cpaXCleanerRunning", ...options });
const ttEnv = (options = {}) => createEnv({ file: "tiktok-cleaner.js", guardKey: "__cpaTikTokCleanerRunning", ...options });
const on = (...keys) => ({ active: true, features: G.XCleaner.mergeFeatures(Object.fromEntries(keys.map((key) => [key, true]))) });

describe("x-cleaner.js", () => {
  describe("起動ガード", () => {
    it("a top frame subscribes once with the X keys and action", () => {
      const { subscriptions } = xEnv();
      assert.deepStrictEqual(
        subscriptions.map(({ masterKey, featuresKey, applyAction }) => ({ masterKey, featuresKey, applyAction })),
        [{ masterKey: G.StorageKeys.X_CLEANER_ENABLED, featuresKey: G.StorageKeys.X_CLEANER_FEATURES, applyAction: G.Actions.APPLY_X_CLEANER_CS }]
      );
    });

    it("a second load subscribes nothing", () => {
      assert.equal(xEnv({ guard: true }).subscriptions.length, 0);
    });

    it("an iframe subscribes nothing", () => {
      assert.equal(xEnv({ topFrame: false }).subscriptions.length, 0);
    });

    it("mergeFeatures fills the defaults for missing keys", () => {
      assert.deepStrictEqual(xEnv().mergeFeatures({ hideTrends: true }), G.XCleaner.mergeFeatures({ hideTrends: true }));
    });
  });

  describe("html のクラス", () => {
    it("the master on with one feature adds only that class", () => {
      const h = xEnv();
      h.update(on("hideTrends"));
      assert.deepStrictEqual(h.classes(), ["__cpa-x-trends"]);
    });

    it("every class feature on adds every class", () => {
      const h = xEnv();
      h.update(on(...Object.keys(G.XCleaner.BODY_CLASS)));
      assert.deepStrictEqual(h.classes(), Object.values(G.XCleaner.BODY_CLASS).sort());
    });

    it("followingTabDefault alone adds no class", () => {
      const h = xEnv();
      h.update(on("followingTabDefault"));
      assert.deepStrictEqual(h.classes(), []);
    });

    it("the master off removes the classes", () => {
      const h = xEnv();
      h.update(on("hideTrends", "hideGrok"));
      h.update({ active: false });
      assert.deepStrictEqual(h.classes(), []);
    });

    it("a features-only patch keeps the master state", () => {
      const h = xEnv();
      h.update({ active: true });
      h.update({ features: G.XCleaner.mergeFeatures({ hideGrok: true }) });
      assert.deepStrictEqual(h.classes(), ["__cpa-x-grok"]);
    });

    it("an orphaned script removes the classes it set", () => {
      const h = xEnv();
      h.update(on("hideTrends"));
      h.chrome.runtime.id = undefined;
      h.update({ features: G.XCleaner.mergeFeatures({ hideTrends: true }) });
      assert.deepStrictEqual(h.classes(), []);
    });

    it("a document without a root element changes nothing", () => {
      const h = xEnv();
      h.document.documentElement = null;
      h.update(on("hideTrends"));
      assert.deepStrictEqual(h.classes(), []);
    });
  });

  describe("タブ監視の開始と停止", () => {
    it("followingTabDefault on observes the whole document once", () => {
      const h = xEnv();
      h.update(on("followingTabDefault"));
      assert.deepStrictEqual(h.observers.map((o) => o.targets), [[[h.root, { childList: true, subtree: true }]]]);
    });

    it("followingTabDefault on schedules a frame and the 250 ms fallback timer", () => {
      const h = xEnv();
      h.update(on("followingTabDefault"));
      assert.deepStrictEqual([h.pendingFrames(), h.pendingTimeouts()], [1, [250]]);
    });

    it("a second update keeps the same observer", () => {
      const h = xEnv();
      h.update(on("followingTabDefault"));
      h.update(on("followingTabDefault", "hideTrends"));
      assert.equal(h.observers.length, 1);
    });

    it("the feature off disconnects the observer and cancels both pending scans", () => {
      const h = xEnv();
      h.update(on("followingTabDefault"));
      h.update(on());
      assert.deepStrictEqual([h.observers[0].disconnected, h.pendingFrames(), h.pendingTimeouts()], [true, 0, []]);
    });

    it("an orphaned script does not start observing", () => {
      const h = xEnv();
      h.chrome.runtime.id = undefined;
      h.update(on("followingTabDefault"));
      assert.equal(h.observers.length, 0);
    });

    it("a feature turned back on after off observes again with a new observer", () => {
      const h = xEnv();
      h.update(on("followingTabDefault"));
      h.update(on());
      h.update(on("followingTabDefault"));
      assert.equal(h.observers.length, 2);
    });

    it("a disconnect that throws is ignored", () => {
      const h = xEnv();
      h.update(on("followingTabDefault"));
      h.observers[0].disconnect = () => { throw new Error("already disconnected"); };
      assert.doesNotThrow(() => h.update(on()));
    });

    it("the observer callback schedules a scan only once per frame", () => {
      const h = xEnv();
      h.update(on("followingTabDefault"));
      h.runFrames();
      h.observers[0].callback();
      h.observers[0].callback();
      assert.equal(h.pendingFrames(), 1);
    });
  });

  describe("switchToFollowingTab", () => {
    const setup = ({ pathname = "/home", forYou = true, following = false } = {}) => {
      const h = xEnv({ pathname });
      const tabs = [new FakeTab(forYou), new FakeTab(following)];
      h.setTabs(...tabs);
      h.update(on("followingTabDefault"));
      return { h, tabs };
    };

    it("for-you selected on home clicks the following tab", () => {
      const { h, tabs } = setup();
      h.runFrames();
      assert.deepStrictEqual(tabs.map((tab) => tab.clicks), [0, 1]);
    });

    it("the fallback timer also clicks when no frame fires", () => {
      const { h, tabs } = setup();
      h.runTimeouts();
      assert.deepStrictEqual(tabs.map((tab) => tab.clicks), [0, 1]);
    });

    it("a second scan on the same page does not click again", () => {
      const { h, tabs } = setup();
      h.runFrames();
      h.runTimeouts();
      assert.deepStrictEqual(tabs.map((tab) => tab.clicks), [0, 1]);
    });

    it("the following tab already selected is left alone", () => {
      const { h, tabs } = setup({ forYou: false, following: true });
      h.runFrames();
      assert.deepStrictEqual(tabs.map((tab) => tab.clicks), [0, 0]);
    });

    it("a user switch back to for-you after the following tab was seen is not overridden", () => {
      const { h, tabs } = setup({ forYou: false, following: true });
      h.runFrames();
      tabs[0].setAttribute("aria-selected", "true");
      tabs[1].setAttribute("aria-selected", "false");
      h.observers[0].callback();
      h.runFrames();
      assert.deepStrictEqual(tabs.map((tab) => tab.clicks), [0, 0]);
    });

    it("neither tab selected (a pinned list is open) does not click", () => {
      const { h, tabs } = setup({ forYou: false, following: false });
      h.runFrames();
      assert.deepStrictEqual(tabs.map((tab) => tab.clicks), [0, 0]);
    });

    it("a page that is not home does not click", () => {
      const { h, tabs } = setup({ pathname: "/someone/status/1" });
      h.runFrames();
      assert.deepStrictEqual(tabs.map((tab) => tab.clicks), [0, 0]);
    });

    it("fewer than two tabs yet waits and clicks once both are rendered", () => {
      const h = xEnv();
      const forYou = new FakeTab(true);
      h.setTabs(forYou);
      h.update(on("followingTabDefault"));
      h.runFrames();
      const following = new FakeTab(false);
      h.setTabs(forYou, following);
      h.observers[0].callback();
      h.runFrames();
      assert.deepStrictEqual([forYou.clicks, following.clicks], [0, 1]);
    });

    it("navigating away and back to home clicks again", () => {
      const { h, tabs } = setup();
      h.runFrames();
      h.location.pathname = "/explore";
      h.observers[0].callback();
      h.runFrames();
      h.location.pathname = "/home";
      h.observers[0].callback();
      h.runFrames();
      assert.deepStrictEqual(tabs.map((tab) => tab.clicks), [0, 2]);
    });

    it("the feature turned off before the scan runs does not click", () => {
      const { h, tabs } = setup();
      h.update({ features: G.XCleaner.mergeFeatures({}) });
      h.runFrames();
      assert.deepStrictEqual(tabs.map((tab) => tab.clicks), [0, 0]);
    });

    it("an orphaned script at scan time disconnects instead of clicking", () => {
      const { h, tabs } = setup();
      h.chrome.runtime.id = undefined;
      h.runFrames();
      assert.deepStrictEqual([tabs.map((tab) => tab.clicks), h.observers[0].disconnected], [[0, 0], true]);
    });
  });

  describe("window のイベント", () => {
    it("popstate schedules a scan", () => {
      const h = xEnv();
      h.windowListeners.get("popstate")();
      assert.deepStrictEqual([h.pendingFrames(), h.pendingTimeouts()], [1, [250]]);
    });

    it("pagehide that is not a bfcache freeze detaches the watcher", () => {
      const h = xEnv();
      h.update(on("followingTabDefault"));
      h.windowListeners.get("pagehide")({ persisted: false });
      assert.deepStrictEqual([h.observers[0].disconnected, h.pendingFrames(), h.pendingTimeouts()], [true, 0, []]);
    });

    it("pagehide for a bfcache freeze keeps the watcher", () => {
      const h = xEnv();
      h.update(on("followingTabDefault"));
      h.windowListeners.get("pagehide")({ persisted: true });
      assert.equal(h.observers[0].disconnected, false);
    });
  });
});

describe("tiktok-cleaner.js", () => {
  // cccc 判定: applyBodyClasses は max=3（regex=yes はコメント中の「/rere」を数えた誤検出）。
  // 条件分岐は 3 つだけなので、結果ごとに 1 例ずつに留める。
  const onTt = (...keys) => ({ active: true, features: G.TikTokCleaner.mergeFeatures(Object.fromEntries(keys.map((key) => [key, true]))) });

  it("a top frame subscribes once with the TikTok keys and action", () => {
    const { subscriptions } = ttEnv();
    assert.deepStrictEqual(
      subscriptions.map(({ masterKey, featuresKey, applyAction }) => ({ masterKey, featuresKey, applyAction })),
      [{ masterKey: G.StorageKeys.TIKTOK_CLEANER_ENABLED, featuresKey: G.StorageKeys.TIKTOK_CLEANER_FEATURES, applyAction: G.Actions.APPLY_TIKTOK_CLEANER_CS }]
    );
  });

  it("an iframe subscribes nothing", () => {
    assert.equal(ttEnv({ topFrame: false }).subscriptions.length, 0);
  });

  it("the master on adds the class of each feature that is on", () => {
    const h = ttEnv();
    h.update(onTt("hideComments"));
    assert.deepStrictEqual(h.classes(), ["__cpa-tt-comments"]);
  });

  it("the master off removes the classes", () => {
    const h = ttEnv();
    h.update(onTt("hideComments", "hideSuggested"));
    h.update({ active: false });
    assert.deepStrictEqual(h.classes(), []);
  });

  it("an orphaned script removes the classes it set", () => {
    const h = ttEnv();
    h.update(onTt("hideSuggested"));
    h.chrome.runtime.id = undefined;
    h.update({ features: G.TikTokCleaner.mergeFeatures({ hideSuggested: true }) });
    assert.deepStrictEqual(h.classes(), []);
  });
});
