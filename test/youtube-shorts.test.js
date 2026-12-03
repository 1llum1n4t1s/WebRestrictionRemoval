"use strict";
// 押し下げ判定: apply・scheduleScan・purgeShortsDom は IIFE 非公開で vm 経由でしか動かせないため全テスト「残す」。
// Cases 対応表（欠落 0）: 読込、機能フラグ（onUpdate）、html のクラス、観察の開始と停止、削除の対象（:is() 有無のフォールバック込み）、
// スキャンの予約、/shorts/ URL のリダイレクト（ポーリング・失効・例外）を同名の describe が覆う。
// 省いた low 関数（max）: computeFlags 1、onUpdate 2、startObserver 3、stopObserver 2、onYtNavigateFinish 0、
// startUrlRedirectPoll 1、stopUrlRedirectPoll 1、maybeRedirectShortsUrl 4（いずれも上の describe 経由で状態遷移として確認済み）。
// YouTube Shorts 関連の content script（youtube-shorts.js）を、本番ソースをそのまま実行して検証する。
// 設定通知（CleanerCore.subscribe の onUpdate）・MutationObserver・yt-navigate-finish・タイマーを手で駆動し、
// DOM の削除・html のクラス・/shorts/ URL のリダイレクトを結果として確かめる。
// apply / purgeShortsDom / maybeRedirectShortsUrl などは IIFE の中にあり公開されていないため、
// 公開面を広げず、これらの入口（onUpdate・observer のコールバック・イベント・タイマー）を通す。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { SearchFixer, StorageKeys, Actions, YouTubeShorts } = require("./_load-actions");

const SOURCE = fs.readFileSync(path.join(__dirname, "../src/content/youtube-shorts.js"), "utf8");
const [SHELF_SELECTOR] = YouTubeShorts.SELECTORS_SHELF;
const [CHIP_SELECTOR] = YouTubeShorts.SELECTORS_CHIP;
const [SIDEBAR_SELECTOR] = YouTubeShorts.SELECTORS_SIDEBAR;

/** 指定のセレクタに一致する偽ノード。remove() で文書から外れる。 */
const makeNode = (tag, selectors, text) => ({
  tag, selectors, text, removed: false,
  matches(selector) { return selector === this.tag; },
  querySelector(selector) {
    assert.equal(selector, "#text");
    return this.text == null ? null : { textContent: this.text };
  },
  remove() { this.removed = true; },
});
const shelf = () => makeNode("ytd-reel-shelf-renderer", [SHELF_SELECTOR]);
const chip = (text) => makeNode("yt-chip-cloud-chip-renderer", [CHIP_SELECTOR], text);
const sidebar = () => makeNode("ytd-guide-entry-renderer", [SIDEBAR_SELECTOR]);

const createHarness = ({ pathname = "/", runtimeId = "test", top = true, alreadyRunning = false, body = {}, replaceThrows = false } = {}) => {
  const nodes = [];
  const queries = [];
  const classes = new Set();
  const docListeners = [];
  const observers = [];
  const timers = new Map();
  const intervals = new Map();
  let nextId = 0;
  const h = { nodes, queries, classes, docListeners, observers, timers, intervals, replaced: [], subscribed: 0, intervalsCreated: 0,
    throwOnIs: false, throwOn: new Set() };

  const documentElement = { classList: { toggle: (name, force) => { if (force) classes.add(name); else classes.delete(name); } } };
  h.documentElement = documentElement;
  const document = {
    documentElement,
    body,
    addEventListener: (type, fn) => { docListeners.push({ type, fn }); },
    removeEventListener: (type, fn) => {
      const i = docListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) docListeners.splice(i, 1);
    },
    querySelectorAll: (selector) => {
      queries.push(selector);
      if (selector.startsWith(":is(")) {
        if (h.throwOnIs) throw new Error("unsupported :is()");
        const wanted = selector.slice(4, -1).split(",");
        return nodes.filter((n) => !n.removed && n.selectors.some((s) => wanted.includes(s)));
      }
      if (h.throwOn.has(selector)) throw new Error("unsupported selector");
      return nodes.filter((n) => !n.removed && n.selectors.includes(selector));
    },
  };
  const window = { __ytShortsRemoverRunning: alreadyRunning };
  window.top = top ? window : {};
  const location = { pathname, origin: "https://www.youtube.com",
    replace: (url) => { if (replaceThrows) throw new Error("blocked"); h.replaced.push(url); } };
  const chrome = { runtime: { id: runtimeId } };
  const context = vm.createContext({
    window, document, location, chrome, encodeURIComponent,
    SearchFixer, StorageKeys, Actions, YouTubeShorts,
    CleanerCore: { subscribe: (options) => { h.subscribed++; h.options = options; } },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.observed = null; this.disconnected = false; observers.push(this); }
      observe(root, options) { this.observed = { root, options: { ...options } }; }
      disconnect() { this.disconnected = true; }
    },
    setTimeout: (fn, delay) => { timers.set(++nextId, { fn, delay }); return nextId; },
    clearTimeout: (id) => { timers.delete(id); },
    setInterval: (fn, delay) => { intervals.set(++nextId, { fn, delay }); h.intervalsCreated++; return nextId; },
    clearInterval: (id) => { intervals.delete(id); },
  });
  vm.runInContext(SOURCE, context);
  h.chrome = chrome;
  h.location = location;
  h.window = window;
  h.body = body;
  h.add = (...added) => { nodes.push(...added); return added[0]; };
  /** onUpdate を、通知の形（active / features の patch）で呼ぶ。 */
  h.set = (active, features) => h.options.onUpdate({ active, features: SearchFixer.mergeFeatures(features) });
  h.mutate = () => { for (const o of observers) if (!o.disconnected) o.callback([]); };
  h.fireTimers = () => { for (const [id, t] of [...timers]) { timers.delete(id); t.fn(); } };
  h.firePoll = () => { for (const t of [...intervals.values()]) t.fn(); };
  h.navigateFinish = () => { for (const l of docListeners.filter((x) => x.type === "yt-navigate-finish")) l.fn(); };
  return h;
};

const SHELF_ON = { removeShortsShelf: true };
const CHIP_ON = { removeShortsChip: true };
const SIDEBAR_ON = { removeShortsSidebar: true };
const REDIRECT_ON = { redirectShortsUrl: true };

describe("読込", () => {
  it("設定の購読を master・features・適用アクションの組で登録する", () => {
    const h = createHarness();
    assert.deepEqual([h.subscribed, h.options.masterKey, h.options.featuresKey, h.options.applyAction],
      [1, StorageKeys.SEARCH_FIXER_ENABLED, StorageKeys.SEARCH_FIXER_FEATURES, Actions.APPLY_SEARCH_FIXER_CS]);
  });

  it("購読の mergeFeatures は SearchFixer.mergeFeatures と同じ結果を返す", () => {
    const h = createHarness();
    assert.deepEqual({ ...h.options.mergeFeatures({ removeShortsShelf: true }) }, { ...SearchFixer.mergeFeatures({ removeShortsShelf: true }) });
  });

  it("二重に読み込まれても購読は 1 回だけ", () => {
    const h = createHarness({ alreadyRunning: true });
    assert.equal(h.subscribed, 0);
  });

  it("最初の読込で二重実行の印を立てる", () => {
    const h = createHarness();
    assert.equal(h.window.__ytShortsRemoverRunning, true);
  });

  it("top frame 以外では何もしない", () => {
    const h = createHarness({ top: false });
    assert.equal(h.subscribed, 0);
  });
});

describe("機能フラグ（onUpdate）", () => {
  it("master が true 以外なら、機能が ON でも何もしない", () => {
    const h = createHarness();
    h.add(shelf());
    h.set(false, { ...SHELF_ON, ...REDIRECT_ON });
    assert.deepEqual([h.nodes[0].removed, h.observers.length, h.intervals.size, [...h.classes]], [false, 0, 0, []]);
  });

  it("既定の設定（すべて OFF）では master が ON でも何もしない", () => {
    const h = createHarness();
    h.add(shelf());
    h.set(true, undefined);
    assert.deepEqual([h.nodes[0].removed, h.observers.length, h.intervals.size, [...h.classes]], [false, 0, 0, []]);
  });

  it("active だけの通知でも、保持している features で反映する", () => {
    const h = createHarness();
    h.add(shelf());
    h.options.onUpdate({ features: SearchFixer.mergeFeatures(SHELF_ON) });
    assert.equal(h.nodes[0].removed, false);
    h.options.onUpdate({ active: true });
    assert.equal(h.nodes[0].removed, true);
  });

  it("features だけの通知でも、保持している master で反映する", () => {
    const h = createHarness();
    h.add(shelf());
    h.options.onUpdate({ active: true });
    h.options.onUpdate({ features: SearchFixer.mergeFeatures(SHELF_ON) });
    assert.equal(h.nodes[0].removed, true);
  });

  it("master が truthy でも true でなければ無効", () => {
    const h = createHarness();
    h.add(shelf());
    h.options.onUpdate({ active: 1, features: SearchFixer.mergeFeatures(SHELF_ON) });
    assert.equal(h.nodes[0].removed, false);
  });
});

describe("html のクラス", () => {
  const CASES = [
    ["棚", SHELF_ON, "__cpa-yt-shorts-hide-shelf"],
    ["チップ", CHIP_ON, "__cpa-yt-shorts-hide-chip"],
    ["サイドバー", SIDEBAR_ON, "__cpa-yt-shorts-hide-sidebar"],
    ["URL リダイレクト", REDIRECT_ON, "__cpa-yt-shorts-redirect-active"],
  ];
  for (const [name, features, className] of CASES) {
    it(`${name}だけ ON なら ${className} だけを付ける`, () => {
      const h = createHarness();
      h.set(true, features);
      assert.deepEqual([...h.classes], [className]);
    });

    it(`${name}を OFF に戻すと ${className} を外す`, () => {
      const h = createHarness();
      h.set(true, features);
      h.set(true, {});
      assert.deepEqual([...h.classes], []);
    });
  }

  it("master を OFF にするとすべてのクラスを外す", () => {
    const h = createHarness();
    h.set(true, { ...SHELF_ON, ...CHIP_ON, ...SIDEBAR_ON, ...REDIRECT_ON });
    assert.equal(h.classes.size, 4);
    h.set(false, { ...SHELF_ON, ...CHIP_ON, ...SIDEBAR_ON, ...REDIRECT_ON });
    assert.equal(h.classes.size, 0);
  });
});

describe("観察の開始と停止", () => {
  it("棚・チップ・サイドバーのいずれかが ON なら body の childList を観察して購読する", () => {
    for (const features of [SHELF_ON, CHIP_ON, SIDEBAR_ON]) {
      const h = createHarness();
      h.set(true, features);
      assert.deepEqual([h.observers.length, h.observers[0].observed.root === h.body, h.observers[0].observed.options,
        h.docListeners.map((l) => l.type)], [1, true, { childList: true, subtree: true }, ["yt-navigate-finish"]]);
    }
  });

  it("body が無ければ documentElement を観察する", () => {
    const h = createHarness({ body: null });
    h.set(true, SHELF_ON);
    assert.equal(h.observers[0].observed.root, h.documentElement);
  });

  it("URL リダイレクトだけでは観察しない", () => {
    const h = createHarness();
    h.set(true, REDIRECT_ON);
    assert.deepEqual([h.observers.length, h.docListeners.length], [0, 0]);
  });

  for (const [name, features] of [["棚", SHELF_ON], ["チップ", CHIP_ON], ["サイドバー", SIDEBAR_ON]]) {
    it(`${name}だけ ON の同じ構成の再通知では観察を重ねない`, () => {
      const h = createHarness();
      h.set(true, features);
      h.set(true, features);
      assert.deepEqual([h.observers.length, h.docListeners.length], [1, 1]);
    });
  }

  it("構成が変わっても観察は継続して、即座に削除し直す", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    const added = h.add(chip("Shorts"));
    h.set(true, CHIP_ON);
    assert.deepEqual([h.observers.length, added.removed], [1, true]);
  });

  it("すべての削除機能が OFF になったら、観察・購読・予約を止める", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    h.mutate();
    assert.equal(h.timers.size, 1);
    h.set(true, {});
    assert.deepEqual([h.observers[0].disconnected, h.docListeners.length, h.timers.size], [true, 0, 0]);
  });

  it("再び ON にすると新しい観察を始める", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    h.set(true, {});
    h.set(true, SHELF_ON);
    assert.deepEqual([h.observers.length, h.observers[1].disconnected, h.docListeners.length], [2, false, 1]);
  });

  it("master を OFF にしても観察を止める", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    h.set(false, SHELF_ON);
    assert.equal(h.observers[0].disconnected, true);
  });

  it("OFF にした直後の mutation 通知で予約が残っていてもスキャンしない", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    h.mutate();
    h.set(true, {});
    h.mutate();
    assert.equal(h.timers.size, 0);
  });
});

describe("削除の対象", () => {
  it("棚だけ ON なら棚だけを削除し、チップとサイドバーは残す", () => {
    const h = createHarness();
    const [s, c, g] = [shelf(), chip("Shorts"), sidebar()];
    h.add(s, c, g);
    h.set(true, SHELF_ON);
    assert.deepEqual([s.removed, c.removed, g.removed], [true, false, false]);
  });

  it("サイドバーだけ ON ならサイドバーだけを削除する", () => {
    const h = createHarness();
    const [s, c, g] = [shelf(), chip("Shorts"), sidebar()];
    h.add(s, c, g);
    h.set(true, SIDEBAR_ON);
    assert.deepEqual([s.removed, c.removed, g.removed], [false, false, true]);
  });

  it("ON の機能のセレクタを :is() にまとめて 1 回で検索する", () => {
    const h = createHarness();
    h.set(true, { ...SHELF_ON, ...SIDEBAR_ON });
    const expected = ":is(" + [...YouTubeShorts.SELECTORS_SHELF, ...YouTubeShorts.SELECTORS_SIDEBAR].join(",") + ")";
    assert.deepEqual(h.queries, [expected]);
  });

  it("3 機能すべて ON なら 3 つの対象を削除する", () => {
    const h = createHarness();
    const [s, c, g] = [shelf(), chip("Shorts"), sidebar()];
    h.add(s, c, g);
    h.set(true, { ...SHELF_ON, ...CHIP_ON, ...SIDEBAR_ON });
    assert.deepEqual([s.removed, c.removed, g.removed], [true, true, true]);
  });

  describe("チップ", () => {
    for (const [label, text, removed] of [
      ["ラベルが Shorts", "Shorts", true],
      ["前後に空白があっても Shorts", "  Shorts \n", true],
      ["別のラベル", "すべて", false],
      ["大文字小文字が違う", "shorts", false],
      ["テキスト要素が無い", null, false],
      ["ラベルを含むだけ", "Shorts 動画", false],
    ]) {
      it(`${label}チップは${removed ? "削除する" : "残す"}`, () => {
        const h = createHarness();
        const node = h.add(chip(text));
        h.set(true, CHIP_ON);
        assert.equal(node.removed, removed);
      });
    }

    it("Shorts 以外のチップを巻き込まない", () => {
      const h = createHarness();
      const [keep, drop] = [chip("動画"), chip("Shorts")];
      h.add(keep, drop);
      h.set(true, CHIP_ON);
      assert.deepEqual([keep.removed, drop.removed], [false, true]);
    });
  });
});

describe(":is() が使えない環境のフォールバック", () => {
  const unsupported = () => {
    const h = createHarness();
    h.throwOnIs = true;
    return h;
  };

  it("セレクタごとに検索して削除する", () => {
    const h = unsupported();
    const [s, g] = [shelf(), sidebar()];
    h.add(s, g);
    h.set(true, { ...SHELF_ON, ...SIDEBAR_ON });
    assert.deepEqual([s.removed, g.removed], [true, true]);
  });

  it("チップは Shorts のラベルだけを削除する", () => {
    const h = unsupported();
    const [keep, drop] = [chip("動画"), chip("Shorts")];
    h.add(keep, drop);
    h.set(true, CHIP_ON);
    assert.deepEqual([keep.removed, drop.removed], [false, true]);
  });

  it("前後に空白のある Shorts チップも削除する", () => {
    const h = unsupported();
    const node = h.add(chip(" Shorts "));
    h.set(true, CHIP_ON);
    assert.equal(node.removed, true);
  });

  it("テキスト要素が無いチップは残す", () => {
    const h = unsupported();
    const node = h.add(chip(null));
    h.set(true, CHIP_ON);
    assert.equal(node.removed, false);
  });

  it("あるセレクタが未対応で例外でも、残りのセレクタは処理する", () => {
    const h = unsupported();
    h.throwOn.add(SHELF_SELECTOR);
    const [s, g] = [shelf(), sidebar()];
    h.add(s, g);
    h.set(true, { ...SHELF_ON, ...SIDEBAR_ON });
    assert.deepEqual([s.removed, g.removed], [false, true]);
  });

  it("検索は :is() の 1 回の後に個別のセレクタを順に試す", () => {
    const h = unsupported();
    h.set(true, CHIP_ON);
    assert.deepEqual(h.queries, [`:is(${CHIP_SELECTOR})`, CHIP_SELECTOR]);
  });
});

describe("スキャンの予約", () => {
  it("mutation は 150 ms の debounce で 1 回にまとめてスキャンする", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    const added = h.add(shelf());
    h.mutate();
    h.mutate();
    h.mutate();
    assert.deepEqual([...h.timers.values()].map((t) => t.delay), [150]);
    assert.equal(added.removed, false);
    h.fireTimers();
    assert.equal(added.removed, true);
  });

  it("スキャンが終わったら、次の mutation で再び予約する", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    h.mutate();
    h.fireTimers();
    const added = h.add(shelf());
    h.mutate();
    assert.equal(h.timers.size, 1);
    h.fireTimers();
    assert.equal(added.removed, true);
  });

  it("予約から実行までに全機能が OFF になっていたら削除しない", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    const added = h.add(shelf());
    h.mutate();
    h.set(true, REDIRECT_ON);
    h.fireTimers();
    assert.equal(added.removed, false);
  });

  it("停止して予約を捨てた後でも、再開すれば再び予約できる", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    h.mutate();
    h.set(true, {});
    h.set(true, SHELF_ON);
    h.mutate();
    assert.equal(h.timers.size, 1);
  });

  it("SPA 遷移の完了では debounce を待たずに即時にスキャンする", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    const added = h.add(shelf());
    h.navigateFinish();
    assert.equal(added.removed, true);
  });

  it("即時スキャンは予約済みの debounce を取り消す", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    h.mutate();
    h.navigateFinish();
    assert.equal(h.timers.size, 0);
  });

  it("即時スキャンの後は、次の mutation で再び予約できる", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    h.mutate();
    h.navigateFinish();
    h.mutate();
    assert.equal(h.timers.size, 1);
  });

  it("拡張 context が失効したら、mutation の通知で観察とポーリングを止める", () => {
    const h = createHarness();
    h.set(true, { ...SHELF_ON, ...REDIRECT_ON });
    h.chrome.runtime.id = undefined;
    h.mutate();
    assert.deepEqual([h.observers[0].disconnected, h.intervals.size, h.timers.size], [true, 0, 0]);
  });

  it("拡張 context が失効したら、遷移完了の通知でも止めて削除しない", () => {
    const h = createHarness();
    h.set(true, SHELF_ON);
    const added = h.add(shelf());
    h.chrome.runtime.id = undefined;
    h.navigateFinish();
    assert.deepEqual([h.observers[0].disconnected, added.removed], [true, false]);
  });
});

describe("/shorts/ URL のリダイレクト", () => {
  it("ON にした時点で Shorts の URL なら /watch?v= へ置き換える", () => {
    const h = createHarness({ pathname: "/shorts/abcDEF_-123" });
    h.set(true, REDIRECT_ON);
    assert.deepEqual(h.replaced, ["https://www.youtube.com/watch?v=abcDEF_-123"]);
  });

  it("Shorts 以外のページでは置き換えない", () => {
    const h = createHarness({ pathname: "/watch" });
    h.set(true, REDIRECT_ON);
    assert.deepEqual(h.replaced, []);
  });

  it("動画 ID が 6 文字未満なら置き換えない", () => {
    const h = createHarness({ pathname: "/shorts/abcde" });
    h.set(true, REDIRECT_ON);
    assert.deepEqual(h.replaced, []);
  });

  it("動画 ID が 6 文字ちょうどなら置き換える", () => {
    const h = createHarness({ pathname: "/shorts/abcdef" });
    h.set(true, REDIRECT_ON);
    assert.deepEqual(h.replaced, ["https://www.youtube.com/watch?v=abcdef"]);
  });

  it("動画 ID の後ろのパスは捨てる", () => {
    const h = createHarness({ pathname: "/shorts/abcdef/extra" });
    h.set(true, REDIRECT_ON);
    assert.deepEqual(h.replaced, ["https://www.youtube.com/watch?v=abcdef"]);
  });

  it("1 秒ごとのポーリングを 1 つだけ起動する", () => {
    const h = createHarness();
    h.set(true, REDIRECT_ON);
    h.set(true, REDIRECT_ON);
    assert.deepEqual([h.intervalsCreated, [...h.intervals.values()].map((t) => t.delay)], [1, [1000]]);
  });

  it("ポーリングで SPA 遷移後の Shorts URL も置き換える", () => {
    const h = createHarness({ pathname: "/" });
    h.set(true, REDIRECT_ON);
    h.location.pathname = "/shorts/zzzzzz1";
    h.firePoll();
    assert.deepEqual(h.replaced, ["https://www.youtube.com/watch?v=zzzzzz1"]);
  });

  it("OFF にするとポーリングを止め、再度 ON にすると起動し直す", () => {
    const h = createHarness();
    h.set(true, REDIRECT_ON);
    h.set(true, {});
    assert.equal(h.intervals.size, 0);
    h.set(true, REDIRECT_ON);
    assert.deepEqual([h.intervals.size, h.intervalsCreated], [1, 2]);
  });

  it("master を OFF にしてもポーリングを止める", () => {
    const h = createHarness();
    h.set(true, REDIRECT_ON);
    h.set(false, REDIRECT_ON);
    assert.equal(h.intervals.size, 0);
  });

  it("拡張 context が失効したらポーリングを止めて置き換えない", () => {
    const h = createHarness();
    h.set(true, REDIRECT_ON);
    h.chrome.runtime.id = undefined;
    h.location.pathname = "/shorts/abcdef";
    h.firePoll();
    assert.deepEqual([h.intervals.size, h.replaced], [0, []]);
  });

  it("置き換えが例外でも握りつぶして次の周期に任せる", () => {
    const h = createHarness({ pathname: "/shorts/abcdef", replaceThrows: true });
    h.set(true, REDIRECT_ON);
    assert.deepEqual([h.intervals.size, h.replaced], [1, []]);
  });

  it("棚の削除とは独立に動く", () => {
    const h = createHarness({ pathname: "/shorts/abcdef" });
    h.set(true, { ...SHELF_ON, ...REDIRECT_ON });
    h.set(true, REDIRECT_ON);
    assert.deepEqual([h.observers[0].disconnected, h.intervals.size], [true, 1]);
  });
});
