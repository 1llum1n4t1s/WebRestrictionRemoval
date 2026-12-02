"use strict";

/**
 * youtube-notebooklm.js（IIFE）を _content-harness の seam 経由で読み込み、内部関数と状態を直接扱うためのヘルパー。
 *
 * chrome.runtime.sendMessage・タイマー・rAF・MutationObserver・window.open・CleanerCore.subscribeStored は
 * すべて記録用の偽物にする。タイマーと rAF は記録だけして、テストが `runTimer` などで明示的に進める。
 * DOM は本スクリプトが触る範囲だけを持つ最小の偽物（セレクターは解釈せず、表で答える）。
 */

const { loadContentScript } = require("./_content-harness");
const { NotebookLm, Actions, StorageKeys, SearchFixer } = require("./_load-actions");

const SEAM = `{
  BUTTON_ANCHORS, detectPageKind, collectUrls, buildDefaultTitle, findAnchor, syncButton,
  renderPanelShell, renderPanelList, renderPanelLoading, renderPanelError,
  loadAccounts, loadNotebooks, send, runRescan, scheduleRescan, openPanel, closePanel, expireAccounts,
  get rootEl() { return rootEl; }, get btnEl() { return btnEl; }, get panelEl() { return panelEl; },
  get active() { return active; }, get sending() { return sending; },
  get notebooks() { return notebooks; }, set notebooks(v) { notebooks = v; },
  get accounts() { return accounts; }, set accounts(v) { accounts = v; },
  get accountsAt() { return accountsAt; }, set accountsAt(v) { accountsAt = v; },
  get accountIndex() { return accountIndex; }, set accountIndex(v) { accountIndex = v; },
  get accountsLoading() { return accountsLoading; },
  get panelState() { return panelState; }, set panelState(v) { panelState = v; },
  get notebooksRequestId() { return notebooksRequestId; },
  get prefetchStarted() { return prefetchStarted; }, set prefetchStarted(v) { prefetchStarted = v; },
}`;

const ACTIVE_STORED = Object.freeze({
  [StorageKeys.SEARCH_FIXER_ENABLED]: true,
  [StorageKeys.SEARCH_FIXER_FEATURES]: { notebookLmSend: true },
});

const VIDEO_A = "aaaaaaaaaaa";
const watchHref = (id) => `/watch?v=${id}`;

const defer = () => {
  const d = {};
  d.promise = new Promise((resolve, reject) => { d.resolve = resolve; d.reject = reject; });
  return d;
};

/** 偽の要素。before / after / contains / focus など、本スクリプトが使う API だけを持つ。 */
const createElementFactory = (doc) => {
  class El {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentElement = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = [];
      this.ownText = "";
      this.rects = [{}];
      this.rect = { top: 100, bottom: 130, left: 500, right: 700 };
      this.offsetWidth = 0;
      this.offsetHeight = 0;
      this.classes = new Set();
      this.insertCalls = 0;
      this.failInsert = false;
      this.focusCalls = [];
      const self = this;
      this.classList = {
        add: (name) => self.classes.add(name),
        remove: (name) => self.classes.delete(name),
        contains: (name) => self.classes.has(name),
        toggle(name, force) { if (force) self.classes.add(name); else self.classes.delete(name); return force; },
      };
    }
    get className() { return [...this.classes].join(" "); }
    set className(value) { this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
    get id() { return this.attrs.get("id") ?? ""; }
    set id(value) { this.attrs.set("id", String(value)); }
    get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(""); }
    set textContent(value) { this.ownText = String(value); for (const c of this.children) c.parentElement = null; this.children = []; }
    get isConnected() { let e = this; while (e.parentElement) e = e.parentElement; return e === doc.documentElement; }
    get nextElementSibling() { return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] ?? null; }
    get previousElementSibling() { return this.parentElement?.children[this.parentElement.children.indexOf(this) - 1] ?? null; }
    getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
    setAttribute(name, value) { this.attrs.set(name, String(value)); }
    removeAttribute(name) { this.attrs.delete(name); }
    appendChild(node) { node.remove(); node.parentElement = this; this.children.push(node); return node; }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
    before(node) { this.#insert(node, 0); }
    after(node) { this.#insert(node, 1); }
    #insert(node, offset) {
      this.insertCalls += 1;
      if (this.failInsert) throw new Error("anchor detached");
      node.remove();
      const parent = this.parentElement;
      node.parentElement = parent;
      parent.children.splice(parent.children.indexOf(this) + offset, 0, node);
    }
    contains(node) { for (let e = node; e; e = e.parentElement) if (e === this) return true; return false; }
    *descendants() { for (const c of this.children) { yield c; yield* c.descendants(); } }
    querySelectorAll(selector) {
      if (selector === "[data-nlm-focus-key]") return [...this.descendants()].filter((e) => e.dataset.nlmFocusKey !== undefined);
      return [];
    }
    addEventListener(type, fn) { this.listeners.push({ type, fn }); }
    click(extra = {}) {
      const event = { type: "click", target: this, preventDefault() {}, stopPropagation() {}, ...extra };
      for (const l of [...this.listeners]) if (l.type === "click") l.fn(event);
    }
    getClientRects() { return this.rects; }
    getBoundingClientRect() { return this.rect; }
    focus(options) { this.focusCalls.push(options); doc.focused = this; }
    find(predicate) { return [...this.descendants()].find(predicate) ?? null; }
  }
  return El;
};

/**
 * @param {object} [options]
 * @param {string} [options.pathname] 初期の location.pathname（既定 "/"＝対象外ページ）
 * @param {string} [options.search]
 * @param {string} [options.title] document.title
 * @param {boolean} [options.top] false で window.top を別物にする
 * @param {boolean} [options.running] true で二重実行ガードを立てた状態にする
 * @param {string|undefined} [options.runtimeId] chrome.runtime.id（null で context 失効）
 */
const loadNotebookLm = ({ pathname = "/", search = "", title = "", top = true, running = false, runtimeId = "extension" } = {}) => {
  // 既定値の置換は undefined にも効くので、context 失効は null で表す。
  const timers = [];
  const rafs = [];
  const observers = [];
  const documentListeners = new Map();
  const windowListeners = new Map();
  const messages = [];
  const openCalls = [];

  const env = {
    timers, rafs, observers, documentListeners, windowListeners, messages, openCalls,
    now: 1_700_000_000_000,
    cards: [],
    selectorTable: new Map(),
    queries: [],
    i18n: {},
    openResult: {},
    subscription: null,
    handlers: {
      [Actions.NOTEBOOK_LM_ACCOUNTS]: () => ({ ok: false }),
      [Actions.NOTEBOOK_LM_LIST]: () => ({ ok: true, notebooks: [] }),
      [Actions.NOTEBOOK_LM_SEND]: () => ({ ok: true, opened: true }),
    },
  };

  const doc = { focused: null, title };
  const El = createElementFactory(doc);
  const html = new El("html");
  const body = new El("body");
  html.appendChild(body);
  doc.documentElement = html;
  doc.body = body;
  doc.createElement = (tag) => new El(tag);
  Object.defineProperty(doc, "activeElement", { get: () => (doc.focused?.isConnected ? doc.focused : body) });
  doc.querySelectorAll = (selector) => {
    env.queries.push(selector);
    if (selector.includes('a[href*="/watch?v="]')) return env.cards;
    return env.selectorTable.get(selector) ?? [];
  };
  doc.addEventListener = (type, fn) => { documentListeners.set(type, [...(documentListeners.get(type) ?? []), fn]); };
  doc.removeEventListener = (type, fn) => { documentListeners.set(type, (documentListeners.get(type) ?? []).filter((f) => f !== fn)); };

  const window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(type, fn) { windowListeners.set(type, [...(windowListeners.get(type) ?? []), fn]); },
    removeEventListener(type, fn) { windowListeners.set(type, (windowListeners.get(type) ?? []).filter((f) => f !== fn)); },
    open(...args) { openCalls.push(args); return env.openResult; },
  };
  window.top = top ? window : {};
  if (running) window.__cpaNotebookLmRunning = true;

  const location = { pathname, search, href: `https://www.youtube.com${pathname}${search}` };
  const chrome = {
    runtime: {
      id: runtimeId,
      sendMessage(message) {
        messages.push(message);
        return new Promise((resolve) => resolve(env.handlers[message.action]?.(message)));
      },
    },
    i18n: { getMessage: (key) => env.i18n[key] ?? "" },
  };

  const FakeDate = class extends Date { static now() { return env.now; } };
  const record = (kind) => (fn, ms) => { timers.push({ fn, ms, kind, cancelled: false }); return timers.length; };
  const globals = {
    window, document: doc, location, chrome, Date: FakeDate,
    NotebookLm, Actions, StorageKeys, SearchFixer,
    CleanerCore: { subscribeStored(config) { env.subscription = config; } },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.targets = []; this.connected = false; observers.push(this); }
      observe(target, options) { this.targets.push({ target, options }); this.connected = true; }
      disconnect() { this.connected = false; }
    },
    requestAnimationFrame: (fn) => { rafs.push(fn); return rafs.length; },
    setTimeout: record("timeout"),
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cancelled = true; },
  };

  Object.assign(env, { window, document: doc, location, chrome, body, El });
  env.fns = loadContentScript("youtube-notebooklm.js", globals, SEAM);

  env.go = (nextPath, nextSearch = "") => {
    location.pathname = nextPath;
    location.search = nextSearch;
    location.href = `https://www.youtube.com${nextPath}${nextSearch}`;
  };
  env.onStored = (stored) => env.subscription.onStored(stored);
  env.activate = () => env.onStored(ACTIVE_STORED);
  env.deactivate = () => env.onStored({});
  /** 記録済みの未取消タイマーを idx 番目から実行する。 */
  env.runTimer = (index) => { const t = timers[index]; if (!t.cancelled) t.fn(); };
  env.pendingTimers = (ms) => timers.filter((t) => !t.cancelled && (ms === undefined || t.ms === ms));
  /** マイクロタスクと即時キューを流して、await の連鎖を進める。 */
  env.settle = async () => { for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve)); };
  /** kind 用アンカーを body 配下に置き、BUTTON_ANCHORS の selectors[index] で見つかるようにする。 */
  env.mountAnchor = (kind, { index = 0, visible = true } = {}) => {
    const el = doc.createElement("div");
    el.rects = visible ? [{}] : [];
    body.appendChild(el);
    const selector = env.fns.BUTTON_ANCHORS[kind].selectors[index].selector;
    env.selectorTable.set(selector, [...(env.selectorTable.get(selector) ?? []), el]);
    return el;
  };
  env.setCards = (...ids) => { env.cards = ids.map((id) => ({ getAttribute: () => watchHref(id) })); };
  env.sent = (action) => messages.filter((m) => m.action === action);
  return env;
};

module.exports = { loadNotebookLm, defer, ACTIVE_STORED, VIDEO_A, watchHref, Actions, StorageKeys, NotebookLm };
