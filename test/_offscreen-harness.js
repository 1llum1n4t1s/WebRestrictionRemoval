"use strict";
// offscreen.js を vm 上で評価するテスト用の組み立て部品（test/offscreen-*.test.js 専用）。
//
// 外の世界（getUserMedia・AudioContext・chrome.runtime・window）だけを fake にし、
// DSP の組み立て（audio-pipeline.js）と定義（actions-core.js / actions-volume.js）は本物を同じ context で評価する。
// 解放の順序契約（track stop → ctx.close）を観測できるよう、log へ発生順に記録する。
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const G = require("./_load-actions");

const EXTENSION_ID = "test-extension";
const STREAM_ID = "stream-id-for-test";
const SRC_DIR = path.join(__dirname, "../src");
const SOURCE_FILES = ["lib/actions-core.js", "lib/actions-video.js", "lib/actions-loupe.js", "lib/actions-volume.js", "lib/actions.js", "lib/audio-pipeline.js", "offscreen/offscreen.js"];

const compiled = new Map();
const compile = (relative) => {
  if (!compiled.has(relative)) {
    const filename = path.join(SRC_DIR, relative);
    compiled.set(relative, new vm.Script(fs.readFileSync(filename, "utf8"), { filename }));
  }
  return compiled.get(relative);
};

const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const settle = async (turns = 8) => { for (let i = 0; i < turns; i++) await new Promise(setImmediate); };

/** 任意のプロパティ参照・呼び出しを受け流す AudioNode / AudioParam の代用品。 */
const anyNode = () => {
  const props = { value: 0, connect: (next) => next, disconnect() {} };
  return new Proxy(function node() {}, {
    // 未定義のプロパティは入れ子の代用品を返す（gain.setValueAtTime など）。
    // then は thenable と誤認されないよう undefined にする。
    get: (t, key) => {
      if (key === "then" || typeof key === "symbol") return undefined;
      if (!(key in props)) props[key] = anyNode();
      return props[key];
    },
    set: (t, key, value) => { props[key] = value; return true; },
    apply: () => undefined,
  });
};

const senders = {
  background: () => ({ id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}/${G.ExtensionPaths.BACKGROUND}` }),
  popup: () => ({ id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}/${G.ExtensionPaths.POPUP}` }),
};

/**
 * options:
 *   failOn          ctx の指定メソッド（"createGain" など）を失敗させる
 *   deferStream     getUserMedia を resolveStream / rejectStream まで保留する
 *   mandatoryFails  1 回目（mandatory 形式）の getUserMedia だけ reject する
 *   streamFails     getUserMedia を常に reject する
 *   suspended       AudioContext を "suspended" で始める
 *   resumeFails     resume() を reject する
 *   closeFails      ctx.close() を reject する
 *   streamInactive  作成直後から stream を inactive にする
 */
const loadOffscreen = (options = {}) => {
  const log = [];
  const warnings = [];
  const constraints = [];
  const sentToBackground = [];
  const streams = [];
  const contexts = [];
  const pendingStreams = [];
  const windowListeners = new Map();
  const messageListeners = [];

  const makeStream = () => {
    const trackListeners = [];
    const streamListeners = [];
    const track = {
      readyState: "live",
      stop() { log.push("track.stop"); },
      addEventListener(type, fn) { if (type === "ended") trackListeners.push(fn); },
    };
    const stream = {
      active: options.streamInactive !== true,
      getTracks: () => [track],
      getAudioTracks: () => [track],
      addEventListener(type, fn) { if (type === "inactive") streamListeners.push(fn); },
    };
    streams.push({ stream, track, endTrack: () => { track.readyState = "ended"; trackListeners.forEach((fn) => fn()); },
      endStream: () => { stream.active = false; streamListeners.forEach((fn) => fn()); } });
    return stream;
  };
  class FakeAudioContext {
    constructor() {
      this.state = options.suspended ? "suspended" : "running";
      this.currentTime = 0;
      this.destination = anyNode();
      contexts.push(this);
      return new Proxy(this, {
        get: (t, key) => {
          if (key in t) return t[key];
          if (typeof key === "string" && key.startsWith("create")) {
            return () => {
              if (key === options.failOn) throw new Error(`${key} failed`);
              return anyNode();
            };
          }
          return undefined;
        },
        set: (t, key, value) => { t[key] = value; return true; },
      });
    }
    async resume() {
      log.push("ctx.resume");
      if (options.resumeFails) throw new Error("resume failed");
      this.state = "running";
    }
    async close() {
      log.push("ctx.close");
      this.state = "closed";
      if (options.closeFails) throw new Error("close failed");
    }
  }
  const context = vm.createContext({
    console: { log() {}, error() {}, warn: (...args) => warnings.push(args.map((arg) => (Object.prototype.toString.call(arg) === "[object Error]" ? arg.message : String(arg))).join(" ")) },
    window: { addEventListener: (type, fn) => windowListeners.set(type, fn) },
    navigator: {
      mediaDevices: {
        getUserMedia: (request) => {
          constraints.push(plain(request));
          if (options.streamFails || (options.mandatoryFails && constraints.length === 1)) {
            return Promise.reject(new Error(`getUserMedia ${constraints.length} failed`));
          }
          if (options.deferStream) {
            return new Promise((resolve, reject) => { pendingStreams.push({ resolve: () => resolve(makeStream()), reject }); });
          }
          return Promise.resolve(makeStream());
        },
      },
    },
    AudioContext: FakeAudioContext,
    chrome: {
      runtime: {
        id: EXTENSION_ID,
        getURL: (p) => `chrome-extension://${EXTENSION_ID}/${p}`,
        onMessage: { addListener: (fn) => { messageListeners.push(fn); } },
        sendMessage: (message) => { sentToBackground.push(plain(message)); return Promise.resolve(); },
      },
    },
  });
  for (const file of SOURCE_FILES) compile(file).runInContext(context);

  const A = G.Offscreen;
  /** onMessage リスナーへ 1 件渡す。同期応答なら即、非同期応答なら応答まで待つ。 */
  const send = async (message, sender = senders.background()) => {
    const responses = [];
    let respond;
    const first = new Promise((resolve) => { respond = resolve; });
    const returned = messageListeners[0](message, sender, (value) => { responses.push(plain(value)); respond(); });
    if (returned === true && responses.length === 0) await first;
    return { returned, responses };
  };
  const setGainMessage = (overrides = {}) => ({
    target: A.TARGET, action: A.ACTION_VOLUME_SET_GAIN, tabId: 5, streamId: STREAM_ID, gain: 100,
    antiClip: false, nightMode: false, bassCut: false, muted: false, eqEnabled: false, eqGains: [], eqPreamp: 0,
    ...overrides,
  });
  return {
    log, warnings, constraints, sentToBackground, streams, contexts,
    send,
    /** SET_GAIN を送り、応答を返す。 */
    setGain: async (overrides) => (await send(setGainMessage(overrides))).responses[0],
    /** SET_GAIN を送り、応答を待たず Promise を返す（初期化中の割り込みを作る）。 */
    setGainPending: (overrides) => send(setGainMessage(overrides)).then((result) => result.responses[0]),
    command: async (action, extra = {}) => (await send({ target: A.TARGET, action, ...extra })),
    pagehide: () => windowListeners.get("pagehide")({}),
    resolveStream: (index = 0) => pendingStreams[index].resolve(),
    rejectStream: (error, index = 0) => pendingStreams[index].reject(error),
    activeCount: () => vm.runInContext("volumeQueryActive().activeCount", context),
    settle,
  };
};

module.exports = { G, loadOffscreen, senders, settle, STREAM_ID, EXTENSION_ID };
