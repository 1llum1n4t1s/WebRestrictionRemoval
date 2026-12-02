"use strict";
// background.js を vm 上で評価するテスト用の組み立て部品（test/background-*.test.js 専用）。
//
// - chrome API は拡張機能の外の端（storage / runtime / tabs / offscreen / tabCapture / fetch）だけ fake にする。
//   lib 側の定義（Actions・SenderCheck・NotebookLm など）は本物を同じ context の中で評価する。
//   host 側の定義を seed すると SenderCheck が host の `chrome`（未定義）を参照して使えない。
// - context の外へ出す値（応答・保存内容・送信記録）は JSON で host realm へ複製してから比較する。
// - 時刻・乱数・タイマー・ID は固定し、タイマーは記録して手動で発火する（実時間を待たない）。
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const G = require("./_load-actions");

const EXTENSION_ID = "test-extension";
const SRC_DIR = path.join(__dirname, "../src");
const SOURCE_FILES = [
  "shared/ui-localizer.js", "lib/actions-core.js", "lib/actions-video.js", "lib/actions-loupe.js",
  "lib/actions-volume.js", "lib/actions.js", "lib/settings-backup.js", "background/settings-sync.js",
];

// ファイルごとに 1 回だけ読み込み・構文解析し、各テストでは評価だけを行う。
const compiled = new Map();
const compile = (relative) => {
  if (!compiled.has(relative)) {
    const filename = path.join(SRC_DIR, relative);
    compiled.set(relative, new vm.Script(fs.readFileSync(filename, "utf8"), { filename }));
  }
  return compiled.get(relative);
};

/** host realm への複製（undefined のキーは落ちる）。 */
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const settle = async (turns = 8) => { for (let i = 0; i < turns; i++) await new Promise(setImmediate); };

const extensionUrl = (relative) => `chrome-extension://${EXTENSION_ID}/${relative}`;
const senders = {
  popup: () => ({ id: EXTENSION_ID, url: extensionUrl(G.ExtensionPaths.POPUP) }),
  offscreen: () => ({ id: EXTENSION_ID, url: extensionUrl(G.ExtensionPaths.OFFSCREEN) }),
  background: () => ({ id: EXTENSION_ID, url: extensionUrl(G.ExtensionPaths.BACKGROUND) }),
  /** content script。既定は YouTube の top frame。 */
  content: ({ url = "https://www.youtube.com/watch?v=abc", tab = { id: 7, windowId: 3 }, frameId = 0 } = {}) =>
    ({ id: EXTENSION_ID, url, tab, frameId }),
  foreign: () => ({ id: "other-extension", url: "https://www.youtube.com/", tab: { id: 7, windowId: 3 }, frameId: 0 }),
};

/** fetch の応答の代用品。stream を渡すとチャンクごとに読める body を持つ。 */
const fakeResponse = (text, { ok = true, status = 200, type = "basic", chunks = null } = {}) => ({
  ok, status, type,
  text: async () => text,
  body: chunks ? {
    getReader() {
      let index = 0;
      return { read: async () => (index < chunks.length
        ? { done: false, value: new TextEncoder().encode(chunks[index++]) }
        : { done: true, value: undefined }) };
    },
  } : undefined,
});

/**
 * background.js を評価する。
 * options:
 *   data           初期の storage.local
 *   firefox        true で chrome.offscreen / tabCapture を持たない環境
 *   failGet(keys)  true を返した get を reject
 *   failSet(record) Error を返した set を reject
 *   failRemove(keys) true を返した remove を reject
 *   fetch(url, init)  応答（fakeResponse）または throw
 *   runtimeSend(message)  chrome.runtime.sendMessage の応答（throw / reject 可）
 *   getContexts()  OFFSCREEN_DOCUMENT の一覧（既定は空）
 *   createDocument() / closeDocument()  offscreen の作成・破棄
 *   tabs           { query, sendMessage, captureVisibleTab, create }
 *   mediaStreamId(options)  tabCapture.getMediaStreamId の結果（{ id } か { error }）
 */
const loadBackground = async (options = {}) => {
  const data = plain(options.data ?? {});
  const writes = [];
  const removals = [];
  const warnings = [];
  const calls = { runtimeSend: [], tabsSend: [], tabsCreate: [], fetch: [], createDocument: 0, closeDocument: 0, setTitle: [], mediaStreamRequests: [] };
  const listeners = {
    onInstalled: [], onMessage: [], tabsOnRemoved: [], tabsOnActivated: [], windowsOnRemoved: [],
    storageOnChanged: [], onCommand: [],
  };
  const timers = [];
  const clock = { now: 1_700_000_000_000 };
  const event = (name) => ({ addListener: (fn) => { listeners[name].push(fn); } });
  let context;
  let contextJson;
  const toContext = (value) => (value === undefined ? undefined : contextJson.parse(JSON.stringify(value)));

  const storageLocal = {
    async get(keys) {
      const list = typeof keys === "string" ? [keys] : keys;
      if (options.failGet?.(list)) throw new Error("storage read failed");
      return toContext(Object.fromEntries(list.filter((key) => key in data).map((key) => [key, data[key]])));
    },
    async set(record) {
      const failure = options.failSet?.(plain(record));
      if (failure) throw failure;
      writes.push(plain(record));
      Object.assign(data, plain(record));
    },
    async remove(keys) {
      const list = typeof keys === "string" ? [keys] : keys;
      if (options.failRemove?.(list)) throw new Error("storage remove failed");
      removals.push([...list]);
      for (const key of list) delete data[key];
    },
  };
  const offscreen = options.firefox ? {} : {
    offscreen: {
      async createDocument() { calls.createDocument += 1; return options.createDocument?.(); },
      async closeDocument() { calls.closeDocument += 1; return options.closeDocument?.(); },
    },
    tabCapture: {
      getMediaStreamId(captureOptions, callback) {
        calls.mediaStreamRequests.push(plain(captureOptions));
        const result = options.mediaStreamId?.(plain(captureOptions)) ?? { id: "stream-default-id" };
        context.chrome.runtime.lastError = result.error ? { message: result.error } : undefined;
        callback(result.id);
        context.chrome.runtime.lastError = undefined;
      },
    },
  };
  const chrome = {
    ...offscreen,
    runtime: {
      id: EXTENSION_ID,
      getURL: extensionUrl,
      onInstalled: event("onInstalled"),
      onMessage: event("onMessage"),
      async sendMessage(message) {
        calls.runtimeSend.push(plain(message));
        return toContext(await options.runtimeSend?.(plain(message)));
      },
      async getContexts() { return toContext((await options.getContexts?.()) ?? []); },
    },
    action: { setTitle: async (arg) => { calls.setTitle.push(plain(arg)); } },
    tabs: {
      onRemoved: event("tabsOnRemoved"),
      onActivated: event("tabsOnActivated"),
      async query(queryInfo) { return toContext((await options.tabs?.query?.(plain(queryInfo))) ?? []); },
      async sendMessage(tabId, message, sendOptions) {
        calls.tabsSend.push(plain({ tabId, message, options: sendOptions }));
        return options.tabs?.sendMessage?.(tabId, plain(message), plain(sendOptions));
      },
      async captureVisibleTab(windowId, captureOptions) {
        return options.tabs?.captureVisibleTab?.(windowId, plain(captureOptions));
      },
      async create(properties) {
        calls.tabsCreate.push(plain(properties));
        return options.tabs?.create?.(plain(properties));
      },
    },
    windows: { onRemoved: event("windowsOnRemoved") },
    commands: { onCommand: event("onCommand") },
    storage: { local: storageLocal, onChanged: event("storageOnChanged") },
  };

  context = vm.createContext({
    chrome,
    console: { log() {}, error() {}, warn: (...args) => warnings.push(args.map((arg) => (Object.prototype.toString.call(arg) === "[object Error]" ? arg.message : String(arg))).join(" ")) },
    URL, URLSearchParams, TextEncoder, TextDecoder, AbortController,
    // 実時間の timeout を作らず、渡された値を記録して assert できるようにする。
    AbortSignal: { timeout: (ms) => ({ kind: "timeout", ms }), any: (signals) => ({ kind: "any", signals }) },
    fetch: async (url, init) => {
      calls.fetch.push({ url, method: init?.method, body: init?.body, headers: init?.headers, credentials: init?.credentials,
        redirect: init?.redirect, signal: init?.signal });
      return options.fetch(url, init);
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; },
    crypto: { randomUUID: () => "uuid-fixed" },
  });
  contextJson = vm.runInContext("JSON", context);
  vm.runInContext("(clock) => { Date.now = () => clock.now; Math.random = () => 0; }", context)(clock);
  for (const file of SOURCE_FILES) compile(file).runInContext(context);
  compile("background/background.js").runInContext(context);
  await vm.runInContext("Localizer.ready", context).catch(() => {});
  await vm.runInContext("offscreenHydratePromise", context);
  await settle();
  // 起動時の他の書込み・ログ・送信は対象外。以降に起きたものだけを観測する。
  writes.length = 0; removals.length = 0; warnings.length = 0;
  calls.runtimeSend.length = 0; calls.setTitle.length = 0; calls.mediaStreamRequests.length = 0; calls.createDocument = 0; calls.closeDocument = 0;

  /** onMessage リスナーへ 1 件渡し、リスナーの戻り値と sendResponse の引数（呼ばれた順）を返す。 */
  const send = async (request, sender) => {
    const responses = [];
    let respond;
    const first = new Promise((resolve) => { respond = resolve; });
    const returned = listeners.onMessage[0](toContext(request), toContext(sender), (value) => {
      responses.push(plain(value));
      respond();
    });
    if (returned === true && responses.length === 0) await first;
    await settle(2);
    return { returned, responses };
  };
  const pendingTimers = (ms) => timers.filter((timer) => !timer.cleared && !timer.fired && timer.ms === ms);
  const fire = async (timer) => { timer.fired = true; await timer.fn(); };
  return {
    context, data, writes, removals, warnings, calls, listeners, timers, clock, send, pendingTimers, fire,
    run: (code) => vm.runInContext(code, context),
    /** 保存先の変化を onChanged へ流す。 */
    changed: (changes, area = "local") => listeners.storageOnChanged.forEach((fn) => fn(toContext(changes), area)),
  };
};

module.exports = { G, loadBackground, senders, fakeResponse, plain, settle, EXTENSION_ID };
