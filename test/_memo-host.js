"use strict";
// メモ帳の背景処理（memo-service.js / memo-sync.js / memo-crypto.js）を、偽の chrome（storage・runtime・時計・タイマー）で動かす共通部品。
// 複数の端末（host）が同じクラウド（world.sync）を共有できる。
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const nodeCrypto = require("node:crypto");
const G = require("./_load-actions");

const K = G.StorageKeys;
// SenderCheck は globalThis.chrome を参照するため、テスト用の拡張 ID と URL を用意する。
globalThis.chrome = { runtime: { id: "ext", getURL: (p) => `chrome-extension://ext/${p}` } };
const copy = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const SOURCES = ["src/lib/memo-crypto.js", "src/background/memo-service.js", "src/background/memo-sync.js"];

const createWorld = () => ({ sync: {}, hosts: [], now: 1_000_000 });

const createHost = (world, { device = "A", local = {}, sources = SOURCES } = {}) => {
  const data = { local: copy(local) };
  const listeners = [];
  const connectListeners = [];
  const timers = new Map();
  const log = { delays: [], syncSets: [], syncRemoves: [], warnings: [] };
  const fail = { localSet: null, syncSet: null };
  let timerId = 0;
  const pending = new Set();
  const track = (promise) => {
    const tracked = promise.then(() => {}, () => {}).finally(() => pending.delete(tracked));
    pending.add(tracked);
    return promise;
  };
  const emit = (changes, area) => {
    track(new Promise((resolve) => setImmediate(() => {
      listeners.forEach((fn) => fn(copy(changes), area));
      resolve();
    })));
  };
  const diff = (store, values) => {
    const changes = {};
    for (const [key, value] of Object.entries(values)) {
      if (JSON.stringify(store[key]) === JSON.stringify(value)) continue;
      changes[key] = { oldValue: copy(store[key]), newValue: copy(value) };
      store[key] = copy(value);
    }
    return changes;
  };
  const getFrom = (store, keys) => Object.fromEntries(
    (keys == null ? Object.keys(store) : Array.isArray(keys) ? keys : [keys])
      .filter((key) => key in store).map((key) => [key, copy(store[key])]));
  const localArea = {
    async get(keys) { return getFrom(data.local, keys); },
    async set(values) {
      if (fail.localSet) throw fail.localSet;
      const changes = diff(data.local, copy(values));
      if (Object.keys(changes).length) emit(changes, "local");
    },
    async remove(keys) {
      const changes = {};
      for (const key of [].concat(keys)) {
        if (!(key in data.local)) continue;
        changes[key] = { oldValue: copy(data.local[key]) };
        delete data.local[key];
      }
      if (Object.keys(changes).length) emit(changes, "local");
    },
  };
  const syncArea = {
    async get(keys) { return getFrom(world.sync, keys); },
    async set(values) {
      log.syncSets.push(Object.keys(values));
      if (fail.syncSet) throw fail.syncSet;
      const changes = diff(world.sync, copy(values));
      if (Object.keys(changes).length) world.hosts.forEach((h) => h.emitSync(changes));
    },
    async remove(keys) {
      const list = [].concat(keys);
      log.syncRemoves.push(list);
      const changes = {};
      for (const key of list) {
        if (!(key in world.sync)) continue;
        changes[key] = { oldValue: copy(world.sync[key]) };
        delete world.sync[key];
      }
      if (Object.keys(changes).length) world.hosts.forEach((h) => h.emitSync(changes));
    },
  };
  const sandbox = {
    chrome: {
      storage: { local: localArea, sync: syncArea, onChanged: { addListener: (fn) => listeners.push(fn) } },
      runtime: { id: "ext", getURL: globalThis.chrome.runtime.getURL, onConnect: { addListener: (fn) => connectListeners.push(fn) } },
      i18n: { getMessage: (key) => (key === "memoConflictSeparatorLocal" ? "===" : "---") },
    },
    StorageKeys: K, SenderCheck: G.SenderCheck,
    crypto: nodeCrypto.webcrypto, TextEncoder, TextDecoder, btoa, atob,
    Date: { now: () => world.now },
    console: { warn: (...args) => log.warnings.push(args) },
    setTimeout: (fn, delay) => { log.delays.push(delay); timers.set(++timerId, fn); return timerId; },
    clearTimeout: (id) => timers.delete(id),
  };
  // 端末ごとに別の device ID を返す。
  let uuid = 0;
  sandbox.crypto = {
    getRandomValues: (array) => nodeCrypto.webcrypto.getRandomValues(array),
    subtle: new Proxy(nodeCrypto.webcrypto.subtle, {
      get: (target, name) => (typeof target[name] === "function"
        ? (...args) => track(target[name](...args))
        : target[name]),
    }),
    randomUUID: () => `${device}-${++uuid}`,
  };
  const context = vm.createContext(sandbox);
  for (const file of sources) vm.runInContext(read(file), context);

  // 実時間は待たず、未完了の WebCrypto と storage 変更通知がなくなるまで待つ。
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const settle = async () => {
    // tick の間にマイクロタスクが出尽くすので、その後に未完了が無ければ静止している。
    for (await tick(); pending.size; await tick()) await Promise.all([...pending]);
  };
  const host = {
    data, log, fail, settle, sandbox,
    emitSync: (changes) => emit(changes, "sync"),
    setLocal: async (values) => { await localArea.set(values); await settle(); },
    // 待機中のタイマーを全部実行する。
    async runTimers() {
      const fns = [...timers.values()];
      timers.clear();
      for (const fn of fns) fn();
      await settle();
    },
    pendingTimers: () => timers.size,
    popupSender: { id: "ext", url: globalThis.chrome.runtime.getURL(G.ExtensionPaths.POPUP) },
    connect(sender = host.popupSender, name = "vuora-memo") {
      const sent = [];
      const msgListeners = [];
      const discListeners = [];
      const port = {
        name, sender, disconnected: false,
        postMessage: (message) => sent.push(copy(message)),
        disconnect() { port.disconnected = true; },
        onMessage: { addListener: (fn) => msgListeners.push(fn) },
        onDisconnect: { addListener: (fn) => discListeners.push(fn) },
      };
      connectListeners.forEach((fn) => fn(port));
      let nextId = 0;
      return {
        port, sent,
        send: (message) => msgListeners.forEach((fn) => fn(message)),
        async request(message) {
          const id = ++nextId;
          msgListeners.forEach((fn) => fn({ id, ...message }));
          await settle();
          return sent.find((m) => m.id === id);
        },
        close: async () => { discListeners.forEach((fn) => fn()); await settle(); },
        events: (name) => sent.filter((m) => m.event === name),
      };
    },
  };
  world.hosts.push(host);
  return host;
};

module.exports = { G, K, createWorld, createHost, copy };
