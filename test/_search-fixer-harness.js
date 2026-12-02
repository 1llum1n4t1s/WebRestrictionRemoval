"use strict";

/**
 * search-fixer.js（IIFE）を _content-harness の seam 経由で読み込み、内部関数を直接呼ぶためのヘルパー。
 *
 * 起動時の storage 読み取りは決して解決しない Promise にして、初期化が走らないようにする。
 * タイマー・rAF・MutationObserver は記録だけして実行しない（テストが `flushTimers` などで明示的に進める）。
 */

const { loadContentScript } = require("./_content-harness");
const { createDocument, createObserverClass } = require("./_fake-dom");
const { SearchFixer, StorageKeys, Actions, SenderCheck } = require("./_load-actions");

/**
 * @param {object} options
 * @param {string} options.seam IIFE 内の名前を返すオブジェクトリテラル（例: "{ extractVarAssignmentJson }"）
 * @param {string} [options.pathname]
 * @param {string} [options.search]
 * @param {object} [options.document] createDocument() の戻り値（既定は新規）
 * @param {object} [options.chrome] chrome の上書き
 * @param {object} [options.sessionStorage] sessionStorage の代用
 * @param {Function} [options.fetch]
 */
const loadSearchFixer = ({ seam, pathname = "/results", search = "?search_query=a", document = createDocument(), chrome, sessionStorage, fetch, navigator, globals: extraGlobals = {} } = {}) => {
  // scriptsDocument のような最小の代用 document にも、起動時に呼ばれる最低限の API を足す。
  const documentDefaults = { addEventListener() {}, removeEventListener() {}, readyState: "complete", querySelector: () => null, querySelectorAll: () => [] };
  for (const [key, value] of Object.entries(documentDefaults)) if (!(key in document)) document[key] = value;
  const timers = [];
  const observers = [];
  const listeners = new Map();
  const window = {
    addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
    removeEventListener() {},
    innerWidth: 1280,
  };
  window.top = window;
  const store = new Map();
  const defaultSession = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  };
  const location = { pathname, search, href: `https://www.youtube.com${pathname}${search}`, origin: "https://www.youtube.com" };
  const defaultChrome = {
    runtime: { id: "extension", onMessage: { addListener() {} } },
    i18n: { getMessage: (key) => key },
    storage: { local: { get: () => new Promise(() => {}), set: () => Promise.resolve() }, onChanged: { addListener() {} } },
  };
  const env = {
    window, document, location, store, timers, observers, listeners,
    chrome: chrome ?? defaultChrome,
    sessionStorage: sessionStorage ?? defaultSession,
  };
  env.now = 1_700_000_000_000;
  const FakeDate = class extends Date { static now() { return env.now; } };
  const globals = {
    window, document, location, SearchFixer, StorageKeys, Actions, SenderCheck,
    chrome: env.chrome, sessionStorage: env.sessionStorage,
    URL, URLSearchParams, AbortController, AbortSignal, console, Date: FakeDate, JSON, Promise,
    navigator: navigator ?? { languages: ["ja-JP", "ja"], language: "ja-JP" },
    fetch: fetch ?? (() => Promise.reject(new Error("fetch は未設定"))),
    MutationObserver: createObserverClass(observers),
    ResizeObserver: createObserverClass(observers),
    IntersectionObserver: createObserverClass(observers),
    requestAnimationFrame: (fn) => { timers.push({ fn, kind: "raf" }); return timers.length; },
    cancelAnimationFrame: (id) => { if (timers[id - 1]) timers[id - 1].cancelled = true; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms, kind: "timeout" }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cancelled = true; },
    setInterval: (fn, ms) => { timers.push({ fn, ms, kind: "interval" }); return timers.length; },
    clearInterval: (id) => { if (timers[id - 1]) timers[id - 1].cancelled = true; },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    performance: { now: () => 0 },
  };
  Object.assign(globals, extraGlobals);
  env.fns = loadContentScript("search-fixer.js", globals, seam);
  /** 記録済みのタイマー・rAF を順に実行する（実行中に増えた分は実行しない）。 */
  env.flushTimers = () => {
    const batch = timers.splice(0);
    for (const timer of batch) if (!timer.cancelled) timer.fn();
  };
  return env;
};

/** セレクターごとの結果表。文字列は完全一致、RegExp は test、関数は述語。結果が関数なら呼ぶ。 */
const lookup = (table, selector, fallback) => {
  for (const [matcher, result] of table) {
    const hit = typeof matcher === "string" ? matcher === selector : typeof matcher === "function" ? matcher(selector) : matcher.test(selector);
    if (hit) return typeof result === "function" ? result(selector) : result;
  }
  return fallback;
};

/**
 * セレクターを解釈せず、表で答える偽ノード（複合セレクターを使う本番コードを、セレクター文字列に依存せず試す）。
 * @param {object} [spec]
 * @param {Array} [spec.find] querySelector の表（既定 null）
 * @param {Array} [spec.findAll] querySelectorAll の表（既定 []）
 * @param {Array} [spec.closest] closest の表（既定 null）
 * @param {Record<string, string>} [spec.attrs]
 * @param {string} [spec.text]
 */
const fakeNode = ({ find = [], findAll = [], closest = [], attrs = {}, text = "", ...props } = {}) => {
  const classes = new Set(props.classes ?? []);
  delete props.classes;
  const node = {
    isConnected: true, removed: false, textContent: text, attrs,
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
      toggle: (name, force) => { const on = force ?? !classes.has(name); if (on) classes.add(name); else classes.delete(name); return on; },
      list: () => [...classes].sort(),
    },
    getAttribute: (name) => attrs[name] ?? null,
    hasAttribute: (name) => name in attrs,
    setAttribute: (name, value) => { attrs[name] = String(value); },
    removeAttribute: (name) => { delete attrs[name]; },
    querySelector: (selector) => lookup(find, selector, null),
    querySelectorAll: (selector) => lookup(findAll, selector, []),
    closest: (selector) => lookup(closest, selector, null),
    remove() { node.removed = true; node.isConnected = false; },
    ...props,
  };
  return node;
};

/** セレクター表で答える偽 document。 */
const fakeDocument = ({ findAll = [], find = [], ...props } = {}) => {
  const doc = {
    addEventListener() {}, removeEventListener() {}, readyState: "complete",
    documentElement: fakeNode({ attrs: {} }),
    querySelectorAll: (selector) => lookup(findAll, selector, []),
    querySelector: (selector) => lookup(find, selector, null),
    getElementById: () => null,
    ...props,
  };
  return doc;
};

/** ytInitialData を持つ <script> を載せた文書の代用（parse 系の入力用）。 */
const scriptsDocument = (...texts) => ({
  querySelectorAll: (selector) => (selector === "script" ? texts.map((textContent) => ({ textContent })) : []),
});

/**
 * observe / unobserve / disconnect / takeRecords を記録する Observer クラス（_fake-dom の FakeObserver に無い API 用）。
 * `globals: { MutationObserver: trackingObserverClass(list) }` のように渡す。
 */
const trackingObserverClass = (instances) => class TrackingObserver {
  constructor(callback, options) {
    this.callback = callback;
    this.options = options;
    this.observed = [];
    this.unobserved = [];
    this.disconnects = 0;
    this.records = [];
    instances.push(this);
  }
  observe(target, options) { this.observed.push({ target, options }); }
  unobserve(target) { this.unobserved.push(target); }
  disconnect() { this.disconnects += 1; }
  takeRecords() { return this.records.splice(0); }
};

module.exports = { loadSearchFixer, scriptsDocument, fakeNode, fakeDocument, lookup, trackingObserverClass };
