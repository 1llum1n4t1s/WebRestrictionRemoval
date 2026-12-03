"use strict";
// 配信時刻オーバーレイ（youtube-broadcast-clock.js）を、スクリプト全体を fake の document / window / fetch の上で動かして確かめる。
// 本番ソースの IIFE は何も公開しないため、rescan・activate・deactivate・配信情報の取得は
// 設定通知（CleanerCore.subscribeStored の onStored）・MutationObserver・yt-navigate-finish・video の
// イベントを通して駆動する。描画の間引きと追従描画もここで確かめる。
// 押し下げ判定: 全テスト「残す」（IIFE 内の関数で直接呼べる純粋関数が無く、押し下げ先が無い）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { BroadcastClock, SearchFixer, StorageKeys, Actions } = require("./_load-actions");

const SOURCE = fs.readFileSync(path.join(__dirname, "../src/content/youtube-broadcast-clock.js"), "utf8");
const START_MS = Date.UTC(2025, 2, 14, 12, 0, 0);
const VIDEO_A = "abcdefghijk";
const VIDEO_B = "lmnopqrstuv";
const archiveHtml = (startIso = "2025-03-14T12:00:00+00:00") =>
  `<html>"liveBroadcastDetails":{"isLiveNow":false,"startTimestamp":"${startIso}","endTimestamp":"2025-03-14T14:00:00+00:00"}</html>`;
const LIVE_HTML = `<html>"liveBroadcastDetails":{"isLiveNow":true,"startTimestamp":"2025-03-14T12:00:00+00:00"}</html>`;
const PLAIN_HTML = "<html>配信情報なしの通常動画</html>";
const expectedText = (seconds) => BroadcastClock.formatTimestamp(START_MS + seconds * 1000).replace(/　/g, "  ");

class FakeVideo {
  constructor() { this.listeners = []; this.currentTime = 0; }
  addEventListener(type, fn, capture) { this.listeners.push({ type, fn, capture }); }
  removeEventListener(type, fn) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn)); }
  types() { return this.listeners.map((l) => l.type).sort(); }
  fire(type) { for (const l of this.listeners.filter((x) => x.type === type)) l.fn(); }
}

const createHarness = ({ pathname = "/watch", search = `?v=${VIDEO_A}`, html = archiveHtml(), sessionStore = {}, withVideo = true, top = true, orphanAtLoad = false, times = 1 } = {}) => {
  const clock = { now: 10_000_000, perf: 1000 };
  const frames = [];
  const timers = [];
  const store = new Map(Object.entries(sessionStore));
  const mounted = [];
  const removed = [];
  const docListeners = [];
  const windowListeners = [];
  const observers = [];
  const fetches = [];
  const h = { clock, mounted, removed, fetches, observers, store, docListeners, windowListeners, html };
  h.video = withVideo ? new FakeVideo() : null;
  h.fetchHandler = async () => ({ ok: true, text: async () => h.html });
  h.sessionWrites = [];
  h.subscribeCount = 0;
  h.sessionReads = 0;

  const createElement = () => {
    const el = {
      children: [], attrs: {}, className: "", writes: 0, _text: "",
      setAttribute(name, value) { this.attrs[name] = value; },
      appendChild(child) { this.children.push(child); return child; },
      get textContent() { return this._text; },
      set textContent(value) { this._text = value; this.writes++; },
    };
    return el;
  };
  const document = {
    documentElement: {},
    createElement,
    querySelector: () => h.video,
    addEventListener: (type, fn, capture) => { docListeners.push({ type, fn, capture }); },
    removeEventListener: (type, fn) => {
      const i = docListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) docListeners.splice(i, 1);
    },
  };
  const window = {
    __cpaYouTubeOverlay: {
      mount: (name, el) => { mounted.push({ name, el }); },
      remove: (name) => { removed.push(name); },
    },
    sessionStorage: {
      getItem: (key) => { h.sessionReads++; return store.has(key) ? store.get(key) : null; },
      setItem: (key, value) => { h.sessionWrites.push(key); store.set(key, value); },
    },
    addEventListener: (type, fn) => { windowListeners.push({ type, fn }); },
  };
  window.top = top ? window : {};
  const chrome = { runtime: { id: orphanAtLoad ? undefined : "test" }, i18n: { getMessage: (key) => (key === "bcOverlayLabel" ? "配信時刻" : "") } };
  const context = vm.createContext({
    BroadcastClock, SearchFixer, StorageKeys, Actions,
    CleanerCore: { subscribeStored: (options) => { h.subscribeCount++; h.onStored = options.onStored; } },
    window, document, chrome,
    location: { pathname, search },
    HTMLVideoElement: FakeVideo,
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.observing = false; this.disconnectCount = 0; observers.push(this); }
      observe() { this.observing = true; }
      disconnect() { this.observing = false; this.disconnectCount++; }
    },
    AbortController, AbortSignal, JSON, encodeURIComponent,
    Date: { now: () => clock.now },
    performance: { now: () => clock.perf },
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
    setTimeout: (fn, delay) => { timers.push({ fn, delay, live: true }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].live = false; },
    fetch: (url, init) => { fetches.push({ url, init }); return h.fetchHandler(url, init); },
  });
  for (let i = 0; i < times; i++) vm.runInContext(SOURCE, context);
  h.context = context;
  h.window = window;
  h.location = context.location;

  h.settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };
  h.flushFrames = () => { while (frames.length) frames.shift()(); };
  /** 予約中のタイマー（取り消されていないもの）。 */
  h.liveTimers = () => timers.filter((t) => t.live);
  /** 予約中のタイマーを、その遅延だけ時刻を進めて 1 件ずつ発火する。 */
  h.fireTimers = () => {
    for (const t of h.liveTimers()) { t.live = false; clock.perf += t.delay; t.fn(); }
  };
  h.setStored = (master, features) => {
    h.onStored({ [StorageKeys.SEARCH_FIXER_ENABLED]: master, [StorageKeys.SEARCH_FIXER_FEATURES]: features });
  };
  h.turnOn = async () => { h.setStored(true, { broadcastClock: true }); await h.settle(); };
  /** yt-navigate-finish を発火し、続く rAF の rescan と非同期の取得を最後まで進める。 */
  h.navigateFinish = async () => {
    for (const l of docListeners.filter((x) => x.type === "yt-navigate-finish")) l.fn();
    h.flushFrames();
    await h.settle();
  };
  h.mutate = async () => {
    for (const o of observers) o.callback();
    h.flushFrames();
    await h.settle();
  };
  h.goto = (nextPath, nextSearch = "") => { h.location.pathname = nextPath; h.location.search = nextSearch; };
  h.invalidate = () => { chrome.runtime.id = undefined; };
  h.pagehide = (persisted) => { for (const l of windowListeners.filter((x) => x.type === "pagehide")) l.fn({ persisted }); };
  h.overlay = () => mounted.at(-1)?.el ?? null;
  h.text = () => h.overlay()?.children[1]?.textContent ?? null;
  return h;
};

describe("読込", () => {
  it("top frame では設定の購読を 1 回始める", () => {
    assert.equal(createHarness().subscribeCount, 1);
  });

  it("2 回読み込んでも購読は 1 回だけ", () => {
    assert.equal(createHarness({ times: 2 }).subscribeCount, 1);
  });

  it("top frame 以外では購読しない", () => {
    assert.equal(createHarness({ top: false }).subscribeCount, 0);
  });

  it("context が失効した状態で読み込んだら購読しない", () => {
    assert.equal(createHarness({ orphanAtLoad: true }).subscribeCount, 0);
  });
});

describe("computeActive（設定通知による有効判定）", () => {
  it("master と broadcastClock の両方が true なら有効にする", async () => {
    const h = createHarness();
    await h.turnOn();
    assert.equal(h.mounted.length, 1);
  });

  it("master が false なら有効にしない", async () => {
    const h = createHarness();
    h.setStored(false, { broadcastClock: true });
    await h.settle();
    assert.equal(h.fetches.length, 0);
  });

  it("master が文字列 \"true\" なら有効にしない", async () => {
    const h = createHarness();
    h.setStored("true", { broadcastClock: true });
    await h.settle();
    assert.equal(h.fetches.length, 0);
  });

  it("broadcastClock が false なら有効にしない", async () => {
    const h = createHarness();
    h.setStored(true, { broadcastClock: false });
    await h.settle();
    assert.equal(h.fetches.length, 0);
  });

  it("features が未設定（既定は OFF）なら有効にしない", async () => {
    const h = createHarness();
    h.setStored(true, undefined);
    await h.settle();
    assert.equal(h.fetches.length, 0);
  });
});

describe("activate", () => {
  it("有効にすると MutationObserver と yt-navigate-finish の監視を始める", async () => {
    const h = createHarness();
    await h.turnOn();
    assert.deepEqual([h.observers.length, h.observers[0].observing, h.docListeners.map((l) => l.type)], [1, true, ["yt-navigate-finish"]]);
  });

  it("有効なまま再通知しても監視を重ねない", async () => {
    const h = createHarness();
    await h.turnOn();
    await h.turnOn();
    assert.deepEqual([h.observers.length, h.docListeners.length], [1, 1]);
  });

  it("拡張機能の context が失効していれば有効にしない", async () => {
    const h = createHarness();
    h.invalidate();
    await h.turnOn();
    assert.deepEqual([h.observers.length, h.fetches.length], [0, 0]);
  });

  it("MutationObserver が通知しても rAF が来るまで rescan しない", async () => {
    const h = createHarness({ withVideo: true });
    await h.turnOn();
    h.fetches.length = 0;
    h.goto("/watch", `?v=${VIDEO_B}`);
    h.observers[0].callback();
    await h.settle();
    assert.equal(h.fetches.length, 0);
  });

  it("MutationObserver の通知を rAF で 1 回にまとめて rescan する", async () => {
    const info = { startMs: START_MS, endMs: null, isLiveNow: false };
    const h = createHarness({ sessionStore: { [`${BroadcastClock.CACHE_PREFIX}${VIDEO_A}`]: JSON.stringify(info) } });
    await h.turnOn();
    h.mounted.length = 0;
    h.observers[0].callback();
    h.observers[0].callback();
    h.flushFrames();
    await h.settle();
    assert.equal(h.mounted.length, 1);
  });

  it("rAF で rescan した後は、次の通知でまた rescan する", async () => {
    const info = { startMs: START_MS, endMs: null, isLiveNow: false };
    const h = createHarness({ sessionStore: { [`${BroadcastClock.CACHE_PREFIX}${VIDEO_A}`]: JSON.stringify(info) } });
    await h.turnOn();
    h.mounted.length = 0;
    await h.mutate();
    await h.mutate();
    assert.equal(h.mounted.length, 2);
  });

  it("MutationObserver の通知時に context が失効していれば無効にする", async () => {
    const h = createHarness();
    await h.turnOn();
    h.invalidate();
    h.observers[0].callback();
    assert.deepEqual([h.observers[0].observing, h.docListeners.length], [false, 0]);
  });
});

describe("deactivate", () => {
  it("OFF にするとオーバーレイを撤去する", async () => {
    const h = createHarness();
    await h.turnOn();
    h.removed.length = 0;
    h.setStored(true, { broadcastClock: false });
    assert.deepEqual(h.removed, ["broadcast"]);
  });

  it("OFF にすると MutationObserver を止める", async () => {
    const h = createHarness();
    await h.turnOn();
    h.setStored(false, {});
    assert.equal(h.observers[0].observing, false);
  });

  it("OFF にすると yt-navigate-finish の監視を外す", async () => {
    const h = createHarness();
    await h.turnOn();
    h.setStored(false, {});
    assert.deepEqual(h.docListeners, []);
  });

  it("OFF にすると追従中の video の listener を外す", async () => {
    const h = createHarness();
    await h.turnOn();
    h.setStored(false, {});
    assert.deepEqual(h.video.types(), []);
  });

  it("OFF にすると取得中の fetch を中止する", async () => {
    const h = createHarness();
    let signal;
    h.fetchHandler = (url, init) => { signal = init.signal; return new Promise(() => {}); };
    await h.turnOn();
    h.setStored(false, {});
    assert.equal(signal.aborted, true);
  });

  it("OFF の後に届いた取得結果ではオーバーレイを出さない", async () => {
    const h = createHarness();
    let release;
    h.fetchHandler = () => new Promise((resolve) => { release = () => resolve({ ok: true, text: async () => archiveHtml() }); });
    await h.turnOn();
    h.setStored(false, {});
    h.removed.length = 0;
    release();
    await h.settle();
    assert.deepEqual([h.mounted.length, h.removed.length], [0, 0]);
  });

  it("有効でないときの OFF 通知でもオーバーレイを撤去する", () => {
    const h = createHarness();
    h.setStored(false, {});
    assert.deepEqual(h.removed, ["broadcast"]);
  });

  it("bfcache 凍結（persisted）の pagehide では解放しない", async () => {
    const h = createHarness();
    await h.turnOn();
    h.removed.length = 0;
    h.pagehide(true);
    assert.deepEqual([h.removed.length, h.observers[0].observing], [0, true]);
  });

  it("実際の破棄（persisted でない）の pagehide で解放する", async () => {
    const h = createHarness();
    await h.turnOn();
    h.pagehide(false);
    assert.deepEqual([h.observers[0].observing, h.docListeners.length], [false, 0]);
  });
});

describe("rescan（URL・video・配信情報の再評価）", () => {
  it("watch ページ以外ではオーバーレイを出さず fetch もしない", async () => {
    const h = createHarness({ pathname: "/feed/subscriptions", search: "" });
    await h.turnOn();
    assert.deepEqual([h.mounted.length, h.fetches.length], [0, 0]);
  });

  it("watch ページ以外では撤去する", async () => {
    const h = createHarness({ pathname: "/results", search: "?search_query=x" });
    await h.turnOn();
    assert.deepEqual(h.removed, ["broadcast"]);
  });

  it("動画 ID が取れない watch ページでは fetch しない", async () => {
    const h = createHarness({ search: "?v=short" });
    await h.turnOn();
    assert.equal(h.fetches.length, 0);
  });

  it("/live/<id> でも動画 ID を取って fetch する", async () => {
    const h = createHarness({ pathname: `/live/${VIDEO_A}`, search: "" });
    await h.turnOn();
    assert.equal(h.fetches[0].url, `/watch?v=${VIDEO_A}`);
  });

  it("video が無ければ fetch せずオーバーレイを出さない", async () => {
    const h = createHarness({ withVideo: false });
    await h.turnOn();
    assert.deepEqual([h.fetches.length, h.mounted.length], [0, 0]);
  });

  it("アーカイブなら配信開始時刻から実時刻を描画する", async () => {
    const h = createHarness();
    h.video.currentTime = 90;
    await h.turnOn();
    assert.equal(h.text(), expectedText(90));
  });

  it("オーバーレイを \"broadcast\" の名前で載せる", async () => {
    const h = createHarness();
    await h.turnOn();
    assert.equal(h.mounted[0].name, "broadcast");
  });

  it("オーバーレイの見出しは i18n の文言を使う", async () => {
    const h = createHarness();
    await h.turnOn();
    assert.equal(h.overlay().children[0].children[0].textContent, "配信時刻");
  });

  it("追従中の video に 3 種の listener を付ける", async () => {
    const h = createHarness();
    await h.turnOn();
    assert.deepEqual(h.video.types(), ["loadedmetadata", "seeked", "timeupdate"]);
  });

  it("同じ表示なら textContent を書き直さない", async () => {
    const h = createHarness();
    await h.turnOn();
    const writesAfterFirst = h.overlay().children[1].writes;
    await h.navigateFinish();
    assert.equal(h.overlay().children[1].writes, writesAfterFirst);
  });

  it("配信情報が既知なら再取得せずオーバーレイを出し直す", async () => {
    const h = createHarness();
    await h.turnOn();
    await h.navigateFinish();
    assert.deepEqual([h.fetches.length, h.mounted.length], [1, 2]);
  });

  it("video が差し替わったら古い video の listener を外して新しい video へ付ける", async () => {
    const h = createHarness();
    await h.turnOn();
    const oldVideo = h.video;
    h.video = new FakeVideo();
    await h.navigateFinish();
    assert.deepEqual([oldVideo.types(), h.video.types()], [[], ["loadedmetadata", "seeked", "timeupdate"]]);
  });

  it("watch ページから離れたら video の listener を外して撤去する", async () => {
    const h = createHarness();
    await h.turnOn();
    h.removed.length = 0;
    h.goto("/feed/subscriptions");
    await h.navigateFinish();
    assert.deepEqual([h.video.types(), h.removed], [[], ["broadcast"]]);
  });

  it("動画 ID が取れなくなったら video の listener を外して撤去する", async () => {
    const h = createHarness();
    await h.turnOn();
    h.removed.length = 0;
    h.goto("/watch", "");
    await h.navigateFinish();
    assert.deepEqual([h.video.types(), h.removed], [[], ["broadcast"]]);
  });

  it("loadedmetadata で rescan する", async () => {
    const h = createHarness({ withVideo: true });
    await h.turnOn();
    h.fetches.length = 0;
    h.goto("/watch", `?v=${VIDEO_B}`);
    h.video.fire("loadedmetadata");
    await h.settle();
    assert.equal(h.fetches.length, 1);
  });

  it("context が失効していれば rescan しない", async () => {
    const h = createHarness();
    await h.turnOn();
    h.fetches.length = 0;
    h.invalidate();
    h.goto("/watch", `?v=${VIDEO_B}`);
    h.video.fire("loadedmetadata");
    await h.settle();
    assert.equal(h.fetches.length, 0);
  });

  it("有効でなければ yt-navigate-finish では rescan しない", async () => {
    const h = createHarness();
    await h.turnOn();
    const listeners = [...h.docListeners];
    h.setStored(false, {});
    h.fetches.length = 0;
    h.goto("/watch", `?v=${VIDEO_B}`);
    for (const l of listeners) l.fn();
    h.flushFrames();
    await h.settle();
    assert.equal(h.fetches.length, 0);
  });

  it("予約した rAF の前に無効になったら rescan しない", async () => {
    const h = createHarness();
    await h.turnOn();
    h.fetches.length = 0;
    h.goto("/watch", `?v=${VIDEO_B}`);
    for (const l of [...h.docListeners]) l.fn();
    h.setStored(false, {});
    h.flushFrames();
    await h.settle();
    assert.equal(h.fetches.length, 0);
  });

  it("watch 以外のページは URL に v= があっても対象外", async () => {
    const h = createHarness({ pathname: "/results", search: `?search_query=x&v=${VIDEO_A}` });
    await h.turnOn();
    assert.deepEqual([h.fetches.length, h.mounted.length], [0, 0]);
  });

  it("表示中に video が無くなったらオーバーレイを撤去する", async () => {
    const h = createHarness();
    await h.turnOn();
    h.removed.length = 0;
    h.video = null;
    await h.navigateFinish();
    assert.deepEqual(h.removed, ["broadcast"]);
  });
});

describe("rescan（動画の切り替えと取得の競合）", () => {
  it("動画が変わったら古いオーバーレイを撤去してから取り直す", async () => {
    const h = createHarness();
    await h.turnOn();
    h.removed.length = 0;
    h.goto("/watch", `?v=${VIDEO_B}`);
    await h.navigateFinish();
    assert.deepEqual([h.removed.length >= 1, h.fetches.map((f) => f.url)], [true, [`/watch?v=${VIDEO_A}`, `/watch?v=${VIDEO_B}`]]);
  });

  it("動画が変わったら取得中の fetch を中止する", async () => {
    const h = createHarness();
    const signals = [];
    h.fetchHandler = (url, init) => { signals.push(init.signal); return new Promise(() => {}); };
    await h.turnOn();
    h.goto("/watch", `?v=${VIDEO_B}`);
    await h.navigateFinish();
    assert.deepEqual(signals.map((s) => s.aborted), [true, false]);
  });

  it("同じ動画の取得中は fetch を重ねない", async () => {
    const h = createHarness();
    h.fetchHandler = () => new Promise(() => {});
    await h.turnOn();
    await h.navigateFinish();
    await h.navigateFinish();
    assert.equal(h.fetches.length, 1);
  });

  it("旧動画の取得結果が遅れて届いても、新動画の表示を上書きしない", async () => {
    const h = createHarness();
    const releases = {};
    h.fetchHandler = (url) => new Promise((resolve) => {
      releases[url] = (html) => resolve({ ok: true, text: async () => html });
    });
    await h.turnOn();
    h.goto("/watch", `?v=${VIDEO_B}`);
    await h.navigateFinish();
    releases[`/watch?v=${VIDEO_B}`](archiveHtml("2025-03-14T12:00:00+00:00"));
    await h.settle();
    releases[`/watch?v=${VIDEO_A}`](archiveHtml("2000-01-01T00:00:00+00:00"));
    await h.settle();
    assert.equal(h.text(), expectedText(0));
  });

  it("旧動画の取得失敗は新動画の backoff を汚さない", async () => {
    const h = createHarness();
    const releases = {};
    h.fetchHandler = (url) => new Promise((resolve, reject) => { releases[url] = { resolve, reject }; });
    await h.turnOn();
    h.goto("/watch", `?v=${VIDEO_B}`);
    await h.navigateFinish();
    releases[`/watch?v=${VIDEO_A}`].reject(new Error("aborted"));
    await h.settle();
    releases[`/watch?v=${VIDEO_B}`].resolve({ ok: false });
    await h.settle();
    h.clock.now += 2000;
    await h.navigateFinish();
    assert.equal(h.fetches.filter((f) => f.url === `/watch?v=${VIDEO_B}`).length, 2);
  });

  it("取得中に context が失効したらオーバーレイを出さない", async () => {
    const h = createHarness();
    let release;
    h.fetchHandler = () => new Promise((resolve) => { release = () => resolve({ ok: true, text: async () => archiveHtml() }); });
    await h.turnOn();
    h.invalidate();
    release();
    await h.settle();
    assert.equal(h.mounted.length, 0);
  });
});

describe("resolveBroadcastInfo（配信情報の取得と cache）", () => {
  it("same-origin 認証付き・redirect: manual で /watch を取得する", async () => {
    const h = createHarness();
    await h.turnOn();
    const { url, init } = h.fetches[0];
    assert.deepEqual([url, init.credentials, init.redirect], [`/watch?v=${VIDEO_A}`, "same-origin", "manual"]);
  });

  it("アーカイブは肯定 cache として sessionStorage へ保存する", async () => {
    const h = createHarness();
    await h.turnOn();
    assert.deepEqual(JSON.parse(h.store.get(`${BroadcastClock.CACHE_PREFIX}${VIDEO_A}`)), { startMs: START_MS, endMs: START_MS + 2 * 3600 * 1000, isLiveNow: false });
  });

  it("cache があれば fetch せずに描画する", async () => {
    const info = { startMs: START_MS, endMs: null, isLiveNow: false };
    const h = createHarness({ sessionStore: { [`${BroadcastClock.CACHE_PREFIX}${VIDEO_A}`]: JSON.stringify(info) } });
    h.video.currentTime = 5;
    await h.turnOn();
    assert.deepEqual([h.fetches.length, h.text()], [0, expectedText(5)]);
  });

  it("壊れた cache は無いものとして取得する", async () => {
    const h = createHarness({ sessionStore: { [`${BroadcastClock.CACHE_PREFIX}${VIDEO_A}`]: "{not json" } });
    await h.turnOn();
    assert.equal(h.fetches.length, 1);
  });

  it("通常動画は否定 cache を保存し、オーバーレイを出さない", async () => {
    const h = createHarness({ html: PLAIN_HTML });
    await h.turnOn();
    assert.deepEqual([JSON.parse(h.store.get(`${BroadcastClock.CACHE_PREFIX}${VIDEO_A}`)), h.mounted.length], [{ none: true }, 0]);
  });

  it("保存に失敗しても、通常動画と確定したら再取得しない", async () => {
    const h = createHarness({ html: PLAIN_HTML });
    h.window.sessionStorage.setItem = () => { throw new Error("QuotaExceededError"); };
    await h.turnOn();
    await h.navigateFinish();
    await h.navigateFinish();
    assert.equal(h.fetches.length, 1);
  });

  it("通常動画と確定した後は sessionStorage も読み直さない", async () => {
    const h = createHarness({ html: PLAIN_HTML });
    h.window.sessionStorage.setItem = () => { throw new Error("QuotaExceededError"); };
    await h.turnOn();
    for (let i = 0; i < 3; i++) await h.navigateFinish();
    assert.equal(h.sessionReads, 1);
  });

  it("配信中（isLiveNow）の cache は表示しない", async () => {
    const info = { startMs: START_MS, endMs: null, isLiveNow: true };
    const h = createHarness({ sessionStore: { [`${BroadcastClock.CACHE_PREFIX}${VIDEO_A}`]: JSON.stringify(info) } });
    await h.turnOn();
    assert.equal(h.mounted.length, 0);
  });

  it("res.ok が false なら本文が読めても使わない", async () => {
    const h = createHarness();
    h.fetchHandler = async () => ({ ok: false, text: async () => archiveHtml() });
    await h.turnOn();
    assert.equal(h.mounted.length, 0);
  });

  it("通常動画と確定したら、以後の rescan で再取得しない", async () => {
    const h = createHarness({ html: PLAIN_HTML });
    await h.turnOn();
    await h.navigateFinish();
    await h.navigateFinish();
    assert.equal(h.fetches.length, 1);
  });

  it("否定 cache があれば fetch しない", async () => {
    const h = createHarness({ sessionStore: { [`${BroadcastClock.CACHE_PREFIX}${VIDEO_A}`]: JSON.stringify({ none: true }) } });
    await h.turnOn();
    assert.deepEqual([h.fetches.length, h.mounted.length], [0, 0]);
  });

  it("通常動画と確定した後、別の動画へ移れば再び取得する", async () => {
    const h = createHarness({ html: PLAIN_HTML });
    await h.turnOn();
    h.goto("/watch", `?v=${VIDEO_B}`);
    await h.navigateFinish();
    assert.equal(h.fetches.length, 2);
  });

  it("配信中のライブは cache せずオーバーレイを出さない", async () => {
    const h = createHarness({ html: LIVE_HTML });
    await h.turnOn();
    assert.deepEqual([h.store.size, h.mounted.length], [0, 0]);
  });

  it("res.ok が false なら cache せずオーバーレイを出さない", async () => {
    const h = createHarness();
    h.fetchHandler = async () => ({ ok: false });
    await h.turnOn();
    assert.deepEqual([h.store.size, h.mounted.length], [0, 0]);
  });

  it("fetch が例外でも cache せずオーバーレイを出さない", async () => {
    const h = createHarness();
    h.fetchHandler = async () => { throw new Error("network"); };
    await h.turnOn();
    assert.deepEqual([h.store.size, h.mounted.length], [0, 0]);
  });

  it("sessionStorage への保存が失敗してもオーバーレイを出す", async () => {
    const h = createHarness();
    h.window.sessionStorage.setItem = () => { throw new Error("QuotaExceededError"); };
    await h.turnOn();
    assert.equal(h.mounted.length, 1);
  });

  it("sessionStorage が読めなくても取得して続行する", async () => {
    const h = createHarness();
    h.window.sessionStorage.getItem = () => { throw new Error("blocked"); };
    await h.turnOn();
    assert.equal(h.fetches.length, 1);
  });
});

describe("fetch 失敗時の指数 backoff", () => {
  const failing = async () => ({ ok: false });

  it("失敗直後は再取得しない", async () => {
    const h = createHarness();
    h.fetchHandler = failing;
    await h.turnOn();
    await h.navigateFinish();
    assert.equal(h.fetches.length, 1);
  });

  it("2000 ms 経つと再取得する", async () => {
    const h = createHarness();
    h.fetchHandler = failing;
    await h.turnOn();
    h.clock.now += 2000;
    await h.navigateFinish();
    assert.equal(h.fetches.length, 2);
  });

  it("1999 ms ではまだ再取得しない", async () => {
    const h = createHarness();
    h.fetchHandler = failing;
    await h.turnOn();
    h.clock.now += 1999;
    await h.navigateFinish();
    assert.equal(h.fetches.length, 1);
  });

  it("連続失敗の 2 回目は 3999 ms ではまだ再取得しない", async () => {
    const h = createHarness();
    h.fetchHandler = failing;
    await h.turnOn();
    h.clock.now += 2000;
    await h.navigateFinish();
    h.clock.now += 3999;
    await h.navigateFinish();
    assert.equal(h.fetches.length, 2);
  });

  it("連続失敗の 2 回目は 4000 ms で再取得する", async () => {
    const h = createHarness();
    h.fetchHandler = failing;
    await h.turnOn();
    h.clock.now += 2000;
    await h.navigateFinish();
    h.clock.now += 4000;
    await h.navigateFinish();
    assert.equal(h.fetches.length, 3);
  });

  it("待ちの上限（60000 ms）に達した後の 59999 ms ではまだ再取得しない", async () => {
    const h = createHarness();
    h.fetchHandler = failing;
    await h.turnOn();
    for (const wait of [2000, 4000, 8000, 16000, 32000, 60000]) {
      h.clock.now += wait;
      await h.navigateFinish();
    }
    h.clock.now += 59999;
    await h.navigateFinish();
    assert.equal(h.fetches.length, 7);
  });

  it("上限に達した後も 60000 ms で再取得する", async () => {
    const h = createHarness();
    h.fetchHandler = failing;
    await h.turnOn();
    for (const wait of [2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
      h.clock.now += wait;
      await h.navigateFinish();
    }
    assert.equal(h.fetches.length, 8);
  });

  it("配信中のライブも backoff で再取得を間引く", async () => {
    const h = createHarness({ html: LIVE_HTML });
    await h.turnOn();
    await h.navigateFinish();
    assert.equal(h.fetches.length, 1);
  });

  it("成功すると backoff を解く", async () => {
    const h = createHarness();
    h.fetchHandler = failing;
    await h.turnOn();
    h.fetchHandler = async () => ({ ok: true, text: async () => archiveHtml() });
    h.clock.now += 2000;
    await h.navigateFinish();
    assert.equal(h.mounted.length, 1);
  });

  it("新しい動画には backoff を持ち越さない", async () => {
    const h = createHarness();
    h.fetchHandler = failing;
    await h.turnOn();
    h.goto("/watch", `?v=${VIDEO_B}`);
    await h.navigateFinish();
    assert.equal(h.fetches.length, 2);
  });
});

describe("buildOverlay / render", () => {
  it("オーバーレイは role=status・aria-live=off を持つ", async () => {
    const h = createHarness();
    await h.turnOn();
    assert.deepEqual(h.overlay().attrs, { role: "status", "aria-live": "off" });
  });

  it("再生位置が負でも配信開始時刻を表示する", async () => {
    const h = createHarness();
    h.video.currentTime = -5;
    await h.turnOn();
    assert.equal(h.text(), expectedText(0));
  });

  it("seeked は間引き中でも即時に時刻を描き直す", async () => {
    const h = createHarness();
    await h.turnOn();
    h.video.fire("timeupdate");
    h.flushFrames();
    h.video.currentTime = 600;
    h.video.fire("seeked");
    h.flushFrames();
    assert.equal(h.text(), expectedText(600));
  });

  it("timeupdate は間引き中なら即時には描かない", async () => {
    const h = createHarness();
    await h.turnOn();
    h.video.fire("timeupdate");
    h.flushFrames();
    h.video.currentTime = 600;
    h.video.fire("timeupdate");
    h.flushFrames();
    assert.equal(h.text(), expectedText(0));
  });

  it("オーバーレイを出し直すと間引きを解いて、続く timeupdate をすぐ描く", async () => {
    const h = createHarness();
    await h.turnOn();
    h.video.fire("timeupdate");
    h.flushFrames();
    await h.navigateFinish();
    h.video.currentTime = 600;
    h.video.fire("timeupdate");
    h.flushFrames();
    assert.equal(h.text(), expectedText(600));
  });

  it("間引き中の最後の timeupdate は、間引き明けに 1 回だけ追従描画する", async () => {
    const h = createHarness();
    await h.turnOn();
    h.video.fire("timeupdate");
    h.flushFrames();
    h.clock.perf += 100;
    h.video.currentTime = 11.5;
    h.video.fire("timeupdate");
    h.video.fire("timeupdate");
    h.flushFrames();
    assert.equal(h.text(), expectedText(0));
    assert.deepEqual(h.liveTimers().map((t) => t.delay), [150]);
    h.fireTimers();
    h.flushFrames();
    assert.equal(h.text(), expectedText(11.5));
  });

  it("オーバーレイの撤去で追従描画の予約を取り消す", async () => {
    const h = createHarness();
    await h.turnOn();
    h.video.fire("timeupdate");
    h.flushFrames();
    h.clock.perf += 100;
    h.video.fire("timeupdate");
    assert.equal(h.liveTimers().length, 1);
    h.setStored(true, { broadcastClock: false });
    assert.equal(h.liveTimers().length, 0);
  });

  it("全角スペースは半角 2 つに置き換えて表示する", async () => {
    const h = createHarness();
    await h.turnOn();
    assert.equal(h.text().includes("　"), false);
  });
});
