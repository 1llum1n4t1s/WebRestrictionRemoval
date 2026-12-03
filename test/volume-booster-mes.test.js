"use strict";
// volume-booster-mes.js（Firefox 専用の MediaElementSource 方式の音量ブースター）。
// 本番ソースを vm で動かし、AudioContext・メディア要素・storage・タイマー・fetch は手で進められる代役にする。
// DSP の中身（AudioPipeline）は audio-pipeline.test.js が持つため、ここでは呼び出しの順序と引数だけを見る。
// 判定: 残す。attach の条件・失敗時の後始末・リース更新・orphan 化は IIFE 内の状態遷移で、AudioContext・タイマー・
// storage の代役を介して vm 上で動かす層でしか証明できず、速い純粋関数のテストでは覆えない。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { StorageKeys, VolumeBooster } = require("./_load-actions");
const { FakeElement, createDocument, createObserverClass } = require("./_fake-dom");

const source = fs.readFileSync(path.join(__dirname, "../src/content/volume-booster-mes.js"), "utf8");
const gainData = (enabled, gain) => ({ [StorageKeys.VOLUME_BOOSTER_ENABLED]: enabled, [StorageKeys.VOLUME_BOOSTER_LAST_GAIN]: gain });
const ON = gainData(true, 150);
const OFF = gainData(false, 150);
const UNITY = gainData(true, 100);
const BLOB = "blob:https://example.com/0000";
const SAME_ORIGIN = "https://example.com/video.mp4";
const GAIN_KEY = [StorageKeys.VOLUME_BOOSTER_LAST_GAIN];
const NEUTRAL = { enabled: false, gain: 100, antiClip: false, nightMode: false, bassCut: false, muted: false, eqEnabled: false };

class FakeMedia extends FakeElement {
  static HAVE_METADATA = 1;
  constructor(tag = "video", { readyState = 1, paused = false, src = BLOB, crossOrigin = null, mediaKeys = null } = {}) {
    super(tag);
    Object.assign(this, { readyState, paused, ended: false, mediaKeys, srcObject: null, currentSrc: src, crossOrigin });
  }
}

const load = ({ data = ON, media = [], hostname = "example.com", extensionUrl = "moz-extension://abc/",
  activation = true, supportsHold = true, suspended = false, running = false } = {}) => {
  const document = createDocument();
  const mutationObservers = [];
  const contexts = [];
  const applied = [];
  const order = [];
  const warnings = [];
  const gets = [];
  const intervals = new Map();
  const timeouts = [];
  const handlers = {};
  const fetches = [];
  const fail = { context: false, eq: false, capture: false, connectTimes: 0, graph: false, apply: false, register: false, paramTimes: 0, resume: false, resumeSync: false };
  let intervalId = 0;

  class FakeParam {
    constructor() {
      this.value = 0;
      this.events = [];
      if (supportsHold) this.cancelAndHoldAtTime = (t) => this.record(["hold", t]);
    }
    record(event) {
      if (fail.paramTimes > 0) { fail.paramTimes--; throw new Error("param failed"); }
      order.push("mix");
      this.events.push(event);
    }
    cancelScheduledValues(t) { this.record(["cancel", t]); }
    setTargetAtTime(v, t, c) { this.record(["target", v, t, c]); }
    setValueAtTime(v, t) { this.record(["value", v, t]); }
  }

  class FakeAudioContext {
    constructor() {
      if (fail.context) throw new Error("no audio");
      this.currentTime = 10;
      this.state = suspended ? "suspended" : "running";
      this.destination = { name: "destination" };
      this.closed = 0;
      this.resumed = 0;
      contexts.push(this);
    }
    createGain() { return { gain: new FakeParam(), connect() {} }; }
    createDynamicsCompressor() { return { connect() {} }; }
    createMediaElementSource() {
      if (fail.capture) throw new Error("capture failed");
      const src = { connected: [], connect: (target) => {
        if (fail.connectTimes > 0) { fail.connectTimes--; throw new Error("connect failed"); }
        src.connected.push(target);
      } };
      this.source = src;
      return src;
    }
    resume() {
      this.resumed++;
      if (fail.resumeSync) throw new Error("resume threw");
      return fail.resume ? Promise.reject(new Error("blocked")) : Promise.resolve();
    }
    close() { this.closed++; return Promise.resolve(); }
  }

  const AudioPipeline = {
    applyCompressorPreset() {},
    createBassCutChain: () => ({ bassCutNodes: [] }),
    createEqChain: () => {
      if (fail.eq) throw new Error("eq failed");
      return { preampNode: {}, eqFilters: [] };
    },
    createOutputCeiling: () => ({}),
    connectAudioGraph() { if (fail.graph) throw new Error("graph failed"); },
    applySettings(state, settings) {
      if (fail.apply) throw new Error("apply failed");
      order.push("apply");
      applied.push({ state, settings: { ...settings } });
    },
  };

  const env = {
    document, contexts, applied, order, warnings, gets, intervals, timeouts, fetches, fail, handlers, data, auto: true,
    fetchGate: null, fetchResult: null, getThrows: null, onChanged: null,
    get observer() { return mutationObservers[0]; },
    get state() { return applied[0]?.state; },
    get last() { return applied.at(-1)?.settings; },
    get heartbeats() { return [...intervals.values()].filter((t) => t.ms === 5000).length; },
    media: (tag, options) => {
      const el = new FakeMedia(tag, options);
      document.body.append(el);
      return el;
    },
    // 動画を追加し、MutationObserver の通知を直接流す。
    add(options = {}, tag = "video") {
      const el = env.media(tag, options);
      env.observer.callback([{ addedNodes: [el], removedNodes: [] }]);
      return el;
    },
    removeFromDom(el) {
      el.remove();
      env.observer.callback([{ addedNodes: [], removedNodes: [el] }]);
    },
    // 保存データを差し替え、storage.onChanged を流す。
    change(next, keys = GAIN_KEY, area = "local") {
      env.data = next;
      env.onChanged(Object.fromEntries(keys.map((k) => [k, {}])), area);
    },
    // 予約済みの setTimeout を 1 巡だけ走らせる。
    runTimeouts() { for (const t of timeouts.splice(0)) t.fn(); },
    tickHeartbeat() { for (const t of [...intervals.values()]) t.fn(); },
    dry: (state) => state.dryGainNode.gain.events,
    wet: (state) => state.wetGainNode.gain.events,
    settle: async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); },
  };
  const chrome = {
    runtime: { id: "id", lastError: null, getURL: () => extensionUrl },
    storage: {
      local: {
        get: (_keys, callback) => {
          if (env.getThrows) throw env.getThrows;
          gets.push(callback);
          if (env.auto) callback(env.data);
        },
      },
      onChanged: { addListener: (fn) => { env.onChanged = fn; } },
    },
  };
  const navigator = activation === null ? {} : { userActivation: { hasBeenActive: activation } };
  const window = { __cpaVolumeBoosterMesRunning: running, addEventListener: (type, fn) => { handlers[type] = fn; } };
  const context = vm.createContext({
    window, document, chrome, navigator, AudioPipeline, VolumeBooster, StorageKeys, AudioContext: FakeAudioContext,
    location: { hostname, href: "https://example.com/watch" }, URL, AbortController, AbortSignal, Promise,
    WeakRef: class extends WeakRef {
      constructor(target) { if (fail.register) throw new Error("register failed"); super(target); }
    },
    Element: FakeElement, HTMLMediaElement: FakeMedia,
    MutationObserver: createObserverClass(mutationObservers),
    console: { warn: (_prefix, reason) => warnings.push(reason) },
    setInterval: (fn, ms) => { intervals.set(++intervalId, { fn, ms }); return intervalId; },
    clearInterval: (id) => intervals.delete(id),
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; },
    fetch: (url, init) => {
      fetches.push({ url, init });
      if (env.fetchResult instanceof Error) return Promise.reject(env.fetchResult);
      const result = env.fetchResult ?? { type: "basic", body: { cancel: () => Promise.resolve() } };
      return env.fetchGate ? env.fetchGate.then(() => result) : Promise.resolve(result);
    },
  });
  Object.assign(env, { chrome, window, navigator });
  env.initial = media.map((options) => env.media(options.tag ?? "video", options));
  vm.runInContext(source, context);
  return env;
};

const contextsOf = (env) => env.contexts.length;

describe("起動ガード", () => {
  it("同じフレームで二重に実行しても、設定を読み直さない", () => {
    assert.equal(load({ running: true }).gets.length, 0);
  });

  it("拡張の URL が Gecko（moz-extension）でなければ何もしない", () => {
    const env = load({ extensionUrl: "chrome-extension://abc/", media: [{}] });
    assert.deepEqual([env.gets.length, contextsOf(env)], [0, 0]);
  });

  it("EME（DRM）多用サイトでは起動しない", () => {
    const env = load({ hostname: "www.netflix.com", media: [{}] });
    assert.deepEqual([env.gets.length, contextsOf(env)], [0, 0]);
  });

  it("OFF の設定では、動画があっても AudioContext を作らない", () => {
    assert.equal(contextsOf(load({ data: OFF, media: [{}] })), 0);
  });

  it("100% で全サブ機能が OFF（等倍）なら、master が ON でも作らない", () => {
    assert.equal(contextsOf(load({ data: UNITY, media: [{}] })), 0);
  });
});

describe("attach の条件", () => {
  it("再生中の blob 動画は、AudioContext を作って attach する", () => {
    const env = load({ media: [{}] });
    assert.deepEqual([contextsOf(env), env.applied.length], [1, 1]);
  });

  it("attach は dry へ接続して始め、設定適用後に wet へクロスフェードしてリースを予約する", () => {
    const env = load({ media: [{}] });
    const { state } = env;
    assert.deepEqual(
      [env.dry(state), env.wet(state), env.contexts[0].source.connected],
      [
        [["hold", 10], ["target", 0, 10, 0.015], ["target", 1, 30, 0.015], ["value", 1, 30.075]],
        [["hold", 10], ["target", 1, 10, 0.015], ["target", 0, 30, 0.015], ["value", 0, 30.075]],
        [state.dryGainNode],
      ],
    );
  });

  it("適用する設定は保存値で、リースの更新を 5 秒間隔で始める", () => {
    const env = load({ media: [{}] });
    assert.deepEqual([env.last.gain, env.last.enabled, env.heartbeats], [150, true, 1]);
  });

  it("metadata 未取得の動画は attach せず、loadedmetadata で attach する", () => {
    const env = load({ media: [{ readyState: 0 }] });
    const before = contextsOf(env);
    env.initial[0].readyState = 1;
    env.initial[0].dispatch("loadedmetadata");
    assert.deepEqual([before, contextsOf(env)], [0, 1]);
  });

  it("一時停止中の動画は attach せず、再生開始（play）で attach する", () => {
    const env = load({ media: [{ paused: true }] });
    const before = contextsOf(env);
    env.initial[0].paused = false;
    env.initial[0].dispatch("play");
    assert.deepEqual([before, contextsOf(env)], [0, 1]);
  });

  it("DRM の mediaKeys を持つ動画は、後で条件が整っても恒久的に attach しない", () => {
    const env = load({ media: [] });
    const drm = env.add({ mediaKeys: {} });
    drm.mediaKeys = null;
    drm.dispatch("play");
    assert.equal(contextsOf(env), 0);
  });

  it("encrypted を受けた動画は、その後に条件が整っても attach しない", () => {
    const env = load({ media: [{ readyState: 0 }] });
    env.initial[0].dispatch("encrypted");
    env.initial[0].readyState = 1;
    env.initial[0].dispatch("loadedmetadata");
    assert.equal(contextsOf(env), 0);
  });

  it("まだ操作を受けていないページでは attach を保留する", () => {
    assert.equal(contextsOf(load({ activation: false, media: [{}] })), 0);
  });

  it("保留していた動画は、最初の操作（pointerdown）の後に attach する", () => {
    const env = load({ activation: false, media: [{}] });
    env.navigator.userActivation.hasBeenActive = true;
    env.document.dispatch("pointerdown");
    assert.equal(contextsOf(env), 1);
  });

  it("keydown でも保留していた動画を attach する", () => {
    const env = load({ activation: false, media: [{}] });
    env.navigator.userActivation.hasBeenActive = true;
    env.document.dispatch("keydown");
    assert.equal(contextsOf(env), 1);
  });

  it("userActivation の API が無い環境では、判定せずに attach する", () => {
    assert.equal(contextsOf(load({ activation: null, media: [{}] })), 1);
  });

  it("srcObject（MediaStream）の動画は URL が無くても安全として attach する", () => {
    const env = load({ media: [{ src: "" }] });
    env.initial[0].srcObject = {};
    env.initial[0].dispatch("loadedmetadata");
    assert.equal(contextsOf(env), 1);
  });

  it("cross-origin で crossorigin 属性が無い動画は、無音化を避けて attach しない", () => {
    assert.equal(contextsOf(load({ media: [{ src: "https://cdn.example.net/a.mp4" }] })), 0);
  });

  it("cross-origin でも crossorigin 属性付きなら attach する", () => {
    assert.equal(contextsOf(load({ media: [{ src: "https://cdn.example.net/a.mp4", crossOrigin: "anonymous" }] })), 1);
  });

  it("ソース未確定（currentSrc が空）の動画は、loadstart で再評価して attach する", () => {
    const env = load({ media: [{ src: "" }] });
    const before = contextsOf(env);
    env.initial[0].currentSrc = BLOB;
    env.initial[0].dispatch("loadstart");
    assert.deepEqual([before, contextsOf(env)], [0, 1]);
  });

  it("audio 要素も video と同じように attach する", () => {
    assert.equal(contextsOf(load({ media: [{ tag: "audio" }] })), 1);
  });

  it("attach 済みの動画は、再評価しても二重に attach しない", () => {
    const env = load({ media: [{}] });
    env.initial[0].dispatch("loadstart");
    env.initial[0].dispatch("play");
    assert.equal(contextsOf(env), 1);
  });

  it("拡張が失効していたら attach せず、orphan として後始末する", () => {
    const env = load({ media: [{}] });
    env.chrome.runtime.id = undefined;
    env.add({});
    assert.deepEqual([contextsOf(env), env.last.enabled, env.observer.connected], [1, false, false]);
  });
});

describe("same-origin のリダイレクト確認（probe）", () => {
  it("same-origin の動画は、1 バイトの Range GET（redirect: manual）で確認してから attach する", async () => {
    const env = load({ media: [{ src: SAME_ORIGIN }] });
    await env.settle();
    const { url, init } = env.fetches[0];
    assert.deepEqual(
      [url, init.method, init.headers.Range, init.redirect, init.credentials, init.cache, contextsOf(env)],
      [SAME_ORIGIN, "GET", "bytes=0-0", "manual", "same-origin", "no-store", 1],
    );
  });

  it("opaqueredirect が返る動画は attach せず、結果を覚えて再確認しない", async () => {
    const env = load({ media: [] });
    env.fetchResult = { type: "opaqueredirect" };
    const el = env.add({ src: SAME_ORIGIN });
    await env.settle();
    el.dispatch("loadstart");
    await env.settle();
    assert.deepEqual([contextsOf(env), env.fetches.length], [0, 1]);
  });

  it("確認できた結果も覚えて、同じ URL の別の動画では再確認しない", async () => {
    const env = load({ media: [{ src: SAME_ORIGIN }] });
    await env.settle();
    env.add({ src: SAME_ORIGIN });
    await env.settle();
    assert.deepEqual([contextsOf(env), env.fetches.length], [2, 1]);
  });

  it("通信エラーで確認できなかった動画は attach せず、次のイベントで再確認する", async () => {
    const env = load({ media: [] });
    env.fetchResult = new Error("network");
    const el = env.add({ src: SAME_ORIGIN });
    await env.settle();
    el.dispatch("loadstart");
    await env.settle();
    assert.deepEqual([contextsOf(env), env.fetches.length], [0, 2]);
  });

  it("確認中に OFF になったら attach しない", async () => {
    const env = load({ media: [] });
    let release;
    env.fetchGate = new Promise((resolve) => { release = resolve; });
    env.add({ src: SAME_ORIGIN });
    env.change(OFF);
    release();
    await env.settle();
    assert.equal(contextsOf(env), 0);
  });

  it("確認中にソースが変わったら、その場では attach せず新しいソースで再評価する", async () => {
    const env = load({ media: [] });
    let release;
    env.fetchGate = new Promise((resolve) => { release = resolve; });
    const el = env.add({ src: SAME_ORIGIN });
    el.currentSrc = BLOB;
    release();
    await env.settle();
    assert.deepEqual([contextsOf(env), env.fetches.length], [1, 1]);
  });

  it("確認の結果の記憶は 64 件で一度空にし、古い URL は再確認する", async () => {
    const env = load({ media: [] });
    for (let i = 0; i < 65; i++) env.add({ src: `https://example.com/video-${i}.mp4` });
    await env.settle();
    env.add({ src: "https://example.com/video-0.mp4" });
    await env.settle();
    assert.deepEqual([contextsOf(env), env.fetches.length], [66, 66]);
  });

  it("確認中に DRM の mediaKeys が付いた動画は attach しない", async () => {
    const env = load({ media: [] });
    let release;
    env.fetchGate = new Promise((resolve) => { release = resolve; });
    const el = env.add({ src: SAME_ORIGIN });
    el.mediaKeys = {};
    release();
    await env.settle();
    assert.equal(contextsOf(env), 0);
  });

  it("確認中の動画を、別のイベントで二重に確認・attach しない", async () => {
    const env = load({ media: [] });
    let release;
    env.fetchGate = new Promise((resolve) => { release = resolve; });
    const el = env.add({ src: SAME_ORIGIN });
    el.dispatch("loadstart");
    release();
    await env.settle();
    assert.deepEqual([contextsOf(env), env.fetches.length], [1, 1]);
  });
});

describe("attach の失敗", () => {
  it("AudioContext を作れなければ記録して終わる", () => {
    const env = load({ media: [] });
    env.fail.context = true;
    env.add({});
    assert.deepEqual([env.warnings, contextsOf(env)], [["mes-dsp-prepare-before-capture-failed"], 0]);
  });

  it("capture 前のノード作成が失敗したら ctx を close し、以後 attach しない", () => {
    const env = load({ media: [] });
    env.fail.eq = true;
    const el = env.add({});
    env.fail.eq = false;
    el.dispatch("play");
    assert.deepEqual([env.warnings, env.contexts[0].closed, contextsOf(env)], [["mes-dsp-prepare-before-capture-failed"], 1, 1]);
  });

  it("capture が失敗したら ctx を close し、以後 attach しない", () => {
    const env = load({ media: [] });
    env.fail.capture = true;
    const el = env.add({});
    env.fail.capture = false;
    el.dispatch("play");
    assert.deepEqual([env.warnings, env.contexts[0].closed, contextsOf(env)], [["mes-attach-capture-failed"], 1, 1]);
  });

  it("dry への接続が失敗したら、close せず source を出力へ直結して音を残す", () => {
    const env = load({ media: [] });
    env.fail.connectTimes = 1;
    env.add({});
    const [ctx] = env.contexts;
    assert.deepEqual([env.warnings, ctx.closed, ctx.source.connected], [["mes-dsp-connect-after-capture-failed"], 0, [ctx.destination]]);
  });

  it("直結も失敗したら、close せず記録だけ残す", () => {
    const env = load({ media: [] });
    env.fail.connectTimes = 2;
    env.add({});
    assert.deepEqual([env.warnings, env.contexts[0].closed], [["mes-dsp-connect-after-capture-failed", "mes-bypass-connect-failed"], 0]);
  });

  it("dry 確立後に wet の接続が失敗したら、直結を足さず ctx を生かす", () => {
    const env = load({ media: [] });
    env.fail.graph = true;
    env.add({});
    const [ctx] = env.contexts;
    assert.deepEqual([env.warnings, ctx.closed, ctx.source.connected.length], [["mes-dsp-connect-after-capture-failed"], 0, 1]);
  });

  it("状態の登録に失敗したら、直結を足さず以後 attach しない", () => {
    const env = load({ media: [] });
    env.fail.register = true;
    const el = env.add({});
    env.fail.register = false;
    el.dispatch("play");
    assert.deepEqual([env.warnings, env.contexts[0].source.connected.length, contextsOf(env)], [["mes-state-register-failed"], 1, 1]);
  });

  it("設定の適用に失敗したら、記録して graph を維持し、再 attach しない", () => {
    const env = load({ media: [] });
    env.fail.apply = true;
    const el = env.add({});
    env.fail.apply = false;
    el.dispatch("play");
    assert.deepEqual([env.warnings, env.contexts[0].closed, contextsOf(env)], [["mes-settings-apply-failed"], 0, 1]);
  });

  it("同じ理由の記録は、大量の動画があっても一度だけ出す", () => {
    const env = load({ media: [] });
    env.fail.context = true;
    env.add({});
    env.add({});
    assert.deepEqual(env.warnings, ["mes-dsp-prepare-before-capture-failed"]);
  });

  it("suspended の AudioContext は attach 直後に resume を試みる", () => {
    assert.equal(load({ suspended: true, media: [{}] }).contexts[0].resumed, 1);
  });

  it("resume が拒否されたら記録する", async () => {
    const env = load({ suspended: true, media: [] });
    env.fail.resume = true;
    env.add({});
    await env.settle();
    assert.deepEqual(env.warnings, ["mes-resume-failed"]);
  });

  it("resume が同期的に例外でも記録する", () => {
    const env = load({ suspended: true, media: [] });
    env.fail.resumeSync = true;
    env.add({});
    assert.deepEqual(env.warnings, ["mes-resume-failed"]);
  });
});

describe("設定の反映（storage の変更）", () => {
  it("音量関連のキーが変わったら読み直し、attach 済みの動画へリース付きで適用する", () => {
    const env = load({ media: [{}] });
    env.change(gainData(true, 200));
    assert.deepEqual([env.last.gain, env.dry(env.state).length], [200, 8]);
  });

  it("有効化は DSP の設定を先に済ませてから、wet へのクロスフェードを予約する", () => {
    const env = load({ media: [{}] });
    assert.deepEqual(env.order, ["apply", "mix", "mix", "mix", "mix", "mix", "mix", "mix", "mix"]);
  });

  it("OFF にすると、出力の dry への退避を先に予約してから DSP を中立へ戻す", () => {
    const env = load({ media: [{}] });
    const mark = env.order.length;
    env.change(OFF);
    assert.deepEqual(env.order.slice(mark), ["mix", "mix", "mix", "mix", "apply"]);
  });

  it("OFF にしても graph は残し、中立設定へ戻して dry へ退避し、リース更新を止める", () => {
    const env = load({ media: [{}] });
    env.change(OFF);
    assert.deepEqual(
      [env.last, env.dry(env.state).slice(-2), env.wet(env.state).slice(-2), env.heartbeats, env.contexts[0].closed],
      [{ ...NEUTRAL, eqGains: env.last.eqGains, eqPreamp: env.last.eqPreamp }, [["hold", 10], ["target", 1, 10, 0.015]], [["hold", 10], ["target", 0, 10, 0.015]], 0, 0],
    );
  });

  it("等倍（100% で全サブ機能 OFF）への変更も、中立設定へ戻す", () => {
    const env = load({ media: [{}] });
    env.change(UNITY);
    assert.deepEqual([env.last.enabled, env.last.gain, env.heartbeats], [false, 100, 0]);
  });

  it("OFF でも attach 済みの動画が残る間は、DOM 除去の監視を続ける", () => {
    const env = load({ media: [{}] });
    env.change(OFF);
    assert.equal(env.observer.connected, true);
  });

  it("attach 済みが無ければ、OFF で監視を止める", () => {
    const env = load({ media: [] });
    env.change(OFF);
    assert.equal(env.observer.connected, false);
  });

  it("OFF の間は、追加された動画を attach しない", () => {
    const env = load({ media: [{}] });
    env.change(OFF);
    env.add({});
    assert.equal(contextsOf(env), 1);
  });

  it("OFF から ON に戻すと、既存の動画を再び attach 済みの設定で処理する", () => {
    const env = load({ data: OFF, media: [{}] });
    env.change(ON);
    assert.deepEqual([contextsOf(env), env.last.enabled], [1, true]);
  });

  it("関係のないキーの変化は無視する", () => {
    const env = load({ media: [{}] });
    const before = env.gets.length;
    env.change(ON, ["unrelated"]);
    assert.equal(env.gets.length, before);
  });

  it("local 以外の領域の変化は無視する", () => {
    const env = load({ media: [{}] });
    const before = env.gets.length;
    env.change(ON, GAIN_KEY, "sync");
    assert.equal(env.gets.length, before);
  });

  it("読み取りが前後して完了しても、新しい要求の結果を古い結果で上書きしない", () => {
    const env = load({ media: [{}] });
    env.auto = false;
    env.change(gainData(true, 200));
    env.change(gainData(true, 250));
    const [older, newer] = env.gets.slice(-2);
    newer(gainData(true, 250));
    older(gainData(true, 200));
    assert.equal(env.last.gain, 250);
  });

  it("読み取りの lastError が拡張の失効なら、orphan として後始末する", () => {
    const env = load({ media: [{}] });
    env.auto = false;
    env.change(ON);
    env.chrome.runtime.lastError = new Error("Extension context invalidated.");
    env.gets.at(-1)(undefined);
    assert.deepEqual([env.last.enabled, env.observer.connected], [false, false]);
  });

  it("読み取り中に orphan 化したら、遅れて届いた結果は適用しない", () => {
    const env = load({ media: [{}] });
    env.auto = false;
    env.change(gainData(true, 200));
    const [pending] = env.gets.slice(-1);
    env.chrome.runtime.id = undefined;
    env.change(ON);
    env.chrome.runtime.id = "id";
    const before = env.last;
    pending(gainData(true, 200));
    assert.deepEqual([env.last, env.last.enabled], [before, false]);
  });

  it("読み取りの lastError が別の失敗なら、記録して設定は変えない", () => {
    const env = load({ media: [{}] });
    env.auto = false;
    env.change(gainData(true, 200));
    env.chrome.runtime.lastError = new Error("storage unavailable");
    env.gets.at(-1)(undefined);
    assert.deepEqual([env.warnings, env.last.gain], [["mes-storage-read-failed"], 150]);
  });

  it("読み取りが同期的に例外（拡張の失効）なら、orphan として後始末する", () => {
    const env = load({ media: [{}] });
    env.getThrows = new Error("Extension context invalidated.");
    env.change(ON);
    assert.deepEqual([env.last.enabled, env.observer.connected], [false, false]);
  });

  it("読み取りが同期的に別の例外なら、記録するだけにする", () => {
    const env = load({ media: [{}] });
    env.getThrows = new Error("boom");
    env.change(ON);
    assert.deepEqual([env.warnings, env.last.enabled], [["mes-storage-read-failed"], true]);
  });

  it("storage の通知が来た時点で拡張が失効していたら、orphan として後始末する", () => {
    const env = load({ media: [{}] });
    env.chrome.runtime.id = undefined;
    env.change(ON);
    assert.deepEqual([env.last.enabled, env.observer.connected], [false, false]);
  });

  it("orphan 化した後は、以後の通知を処理しない", () => {
    const env = load({ media: [{}] });
    env.chrome.runtime.id = undefined;
    env.change(ON);
    env.chrome.runtime.id = "id";
    const before = env.gets.length;
    env.change(gainData(true, 200));
    assert.equal(env.gets.length, before);
  });
});

describe("リースの定期更新", () => {
  it("定期更新で、attach 済みの動画のリースを延長する", () => {
    const env = load({ media: [{}] });
    env.tickHeartbeat();
    assert.deepEqual([env.dry(env.state).length, env.wet(env.state).length, env.last.gain], [8, 8, 150]);
  });

  it("定期更新の時点で master が OFF になっていたら、中立へ戻して更新を止める", () => {
    const env = load({ media: [{}] });
    env.data = OFF;
    env.tickHeartbeat();
    assert.deepEqual([env.last.enabled, env.heartbeats, env.dry(env.state).slice(-2)], [false, 0, [["hold", 10], ["target", 1, 10, 0.015]]]);
  });

  it("定期更新の読み取りが失敗したら、リースを延ばさず記録して更新を止める", () => {
    const env = load({ media: [{}] });
    env.auto = false;
    env.tickHeartbeat();
    env.chrome.runtime.lastError = new Error("storage unavailable");
    env.gets.at(-1)(undefined);
    assert.deepEqual([env.warnings, env.heartbeats, env.dry(env.state).length], [["mes-lease-heartbeat-failed"], 0, 4]);
  });

  it("定期更新の読み取りが拡張の失効なら、orphan として中立へ戻す", () => {
    const env = load({ media: [{}] });
    env.auto = false;
    env.tickHeartbeat();
    env.chrome.runtime.lastError = new Error("Extension context invalidated.");
    env.gets.at(-1)(undefined);
    assert.deepEqual([env.last.enabled, env.observer.connected], [false, false]);
  });

  it("lastError の参照自体が例外なら、拡張の失効として扱う", () => {
    const env = load({ media: [{}] });
    env.auto = false;
    env.tickHeartbeat();
    Object.defineProperty(env.chrome.runtime, "lastError", { get() { throw new Error("gone"); } });
    env.gets.at(-1)(undefined);
    assert.deepEqual([env.last.enabled, env.observer.connected], [false, false]);
  });

  it("定期更新の時点で拡張が失効していたら、更新を止めて orphan として後始末する", () => {
    const env = load({ media: [{}] });
    env.chrome.runtime.id = undefined;
    env.tickHeartbeat();
    assert.deepEqual([env.heartbeats, env.last.enabled], [0, false]);
  });

  it("前回の確認が終わるまでは、次の確認を始めない", () => {
    const env = load({ media: [{}] });
    env.auto = false;
    env.tickHeartbeat();
    env.tickHeartbeat();
    assert.equal(env.gets.length, 2, "初回の読み取りと、定期更新の 1 回だけ");
  });

  it("確認の完了前に更新が止められたら、遅れて届いた結果は無視する", () => {
    const env = load({ media: [{}] });
    env.auto = false;
    env.tickHeartbeat();
    env.handlers.pagehide({ persisted: true });
    const before = env.applied.length;
    env.gets.at(-1)(OFF);
    assert.equal(env.applied.length, before);
  });

  it("確認の読み取りが同期的に例外（拡張の失効）なら、orphan として後始末する", () => {
    const env = load({ media: [{}] });
    env.getThrows = new Error("Extension context invalidated.");
    env.tickHeartbeat();
    assert.deepEqual([env.last.enabled, env.heartbeats], [false, 0]);
  });

  it("確認の読み取りが同期的に別の例外なら、記録して更新を止める", () => {
    const env = load({ media: [{}] });
    env.getThrows = new Error("boom");
    env.tickHeartbeat();
    assert.deepEqual([env.warnings, env.heartbeats], [["mes-lease-heartbeat-failed"], 0]);
  });
});

describe("リースの予約（scheduleLeasedParam）", () => {
  it("cancelAndHoldAtTime が無い環境では、現在値を固定して予約し直す", () => {
    const env = load({ supportsHold: false, media: [{}] });
    assert.deepEqual(env.dry(env.state), [
      ["cancel", 10], ["value", 1, 10], ["target", 0, 10, 0.015], ["target", 1, 30, 0.015], ["value", 1, 30.075],
    ]);
  });

  it("片側の予約が失敗したら、両側を即時の bypass（dry=1 / wet=0）へ倒して記録する", () => {
    const env = load({ media: [{}] });
    env.fail.paramTimes = 1;
    env.tickHeartbeat();
    assert.deepEqual(
      [env.warnings, env.dry(env.state).slice(-2), env.wet(env.state).slice(-2)],
      [["mes-lease-automation-failed"], [["hold", 10], ["target", 1, 10, 0.015]], [["hold", 10], ["target", 0, 10, 0.015]]],
    );
  });

  it("中立化の設定適用が例外でも、出力は dry へ倒して記録する", () => {
    const env = load({ media: [{}] });
    env.fail.apply = true;
    env.change(OFF);
    assert.deepEqual([env.warnings, env.dry(env.state).slice(-2)], [["mes-settings-apply-failed"], [["hold", 10], ["target", 1, 10, 0.015]]]);
  });
});

describe("DOM の変化を見る observer", () => {
  it("active のときだけ observer を作る", () => {
    assert.equal(load({ data: OFF, media: [{}] }).observer, undefined);
  });

  it("追加された要素の中にある動画も attach する", () => {
    const env = load({ media: [] });
    const container = new FakeElement("div");
    const el = new FakeMedia("video");
    container.append(el);
    env.document.body.append(container);
    env.observer.callback([{ addedNodes: [container], removedNodes: [] }]);
    assert.equal(contextsOf(env), 1);
  });

  it("要素ではないノードは無視する", () => {
    const env = load({ media: [] });
    env.observer.callback([{ addedNodes: [{ nodeType: 3 }], removedNodes: [{ nodeType: 3 }] }]);
    assert.equal(contextsOf(env), 0);
  });

  it("拡張が失効していたら、orphan として後始末する", () => {
    const env = load({ media: [{}] });
    env.chrome.runtime.id = undefined;
    env.observer.callback([{ addedNodes: [], removedNodes: [] }]);
    assert.deepEqual([env.last.enabled, env.observer.connected], [false, false]);
  });

  it("DOM から外れた動画は 30 秒の猶予後も外れたままなら、AudioContext を close して解放する", () => {
    const env = load({ media: [] });
    const el = env.add({});
    el.paused = true;
    env.removeFromDom(el);
    const wait = env.timeouts[0].ms;
    env.runTimeouts();
    assert.deepEqual([wait, env.contexts[0].closed, env.heartbeats], [30000, 1, 0]);
  });

  it("猶予の間に挿入し直された動画は、close しない", () => {
    const env = load({ media: [] });
    const el = env.add({});
    env.removeFromDom(el);
    env.document.body.append(el);
    env.runTimeouts();
    assert.equal(env.contexts[0].closed, 0);
  });

  it("外れた要素の中の動画も、同じ猶予で解放する", () => {
    const env = load({ media: [] });
    const container = new FakeElement("div");
    const el = new FakeMedia("video");
    container.append(el);
    env.document.body.append(container);
    env.observer.callback([{ addedNodes: [container], removedNodes: [] }]);
    el.paused = true;
    container.remove();
    env.observer.callback([{ addedNodes: [], removedNodes: [container] }]);
    env.runTimeouts();
    assert.equal(env.contexts[0].closed, 1);
  });

  it("外れていても再生中なら猶予を延長し、上限（10 回）を超えたら close する", () => {
    const env = load({ media: [] });
    const el = env.add({});
    env.removeFromDom(el);
    for (let i = 0; i < 10; i++) env.runTimeouts();
    const before = env.contexts[0].closed;
    env.runTimeouts();
    assert.deepEqual([before, env.contexts[0].closed], [0, 1]);
  });

  it("再生が止まれば、延長せずに close する", () => {
    const env = load({ media: [] });
    const el = env.add({});
    env.removeFromDom(el);
    env.runTimeouts();
    el.ended = true;
    env.runTimeouts();
    assert.equal(env.contexts[0].closed, 1);
  });

  it("attach していない動画の除去には、猶予の予約を作らない", () => {
    const env = load({ media: [] });
    const el = new FakeMedia("video");
    env.observer.callback([{ addedNodes: [], removedNodes: [el] }]);
    assert.equal(env.timeouts.length, 0);
  });

  it("OFF で attach 済みの動画が全て解放されたら、監視も止める", () => {
    const env = load({ media: [] });
    const el = env.add({});
    el.paused = true;
    env.change(OFF);
    env.removeFromDom(el);
    env.runTimeouts();
    assert.equal(env.observer.connected, false);
  });

  it("orphan 化した後は、猶予が過ぎても close しない", () => {
    const env = load({ media: [] });
    const el = env.add({});
    el.paused = true;
    env.removeFromDom(el);
    env.chrome.runtime.id = undefined;
    env.change(ON);
    env.runTimeouts();
    assert.equal(env.contexts[0].closed, 0);
  });
});

describe("再生・音量変更・操作での resume", () => {
  it("play で、suspended のままの AudioContext を resume する", () => {
    const env = load({ suspended: true, media: [{}] });
    env.initial[0].dispatch("play");
    assert.equal(env.contexts[0].resumed, 2);
  });

  it("volumechange（unmute など）でも suspended を resume する", () => {
    const env = load({ suspended: true, media: [{}] });
    env.initial[0].dispatch("volumechange");
    assert.equal(env.contexts[0].resumed, 2);
  });

  it("running の AudioContext は resume しない", () => {
    const env = load({ media: [{}] });
    env.initial[0].dispatch("volumechange");
    assert.equal(env.contexts[0].resumed, 0);
  });

  it("ユーザー操作（pointerdown）で、suspended の AudioContext を resume する", () => {
    const env = load({ suspended: true, media: [{}] });
    env.document.dispatch("pointerdown");
    assert.equal(env.contexts[0].resumed, 2);
  });
});

describe("ページのライフサイクル", () => {
  it("bfcache へ入る pagehide は、リース更新だけ止めて graph は残す", () => {
    const env = load({ media: [{}] });
    env.handlers.pagehide({ persisted: true });
    assert.deepEqual([env.heartbeats, env.contexts[0].closed, env.observer.connected], [0, 0, true]);
  });

  it("文書が破棄される pagehide は、AudioContext を close して監視と更新を止める", () => {
    const env = load({ media: [{}] });
    env.handlers.pagehide({ persisted: false });
    assert.deepEqual([env.contexts[0].closed, env.heartbeats, env.observer.connected], [1, 0, false]);
  });

  it("破棄後は、動画のイベントを受けても再評価しない", () => {
    const env = load({ media: [{ paused: true }] });
    env.handlers.pagehide({ persisted: false });
    env.initial[0].paused = false;
    env.initial[0].dispatch("play");
    assert.equal(contextsOf(env), 0);
  });

  it("bfcache から復帰したら、設定を読み直す", () => {
    const env = load({ media: [{}] });
    const before = env.gets.length;
    env.handlers.pageshow({ persisted: true });
    assert.equal(env.gets.length, before + 1);
  });

  it("通常の pageshow では読み直さない", () => {
    const env = load({ media: [{}] });
    const before = env.gets.length;
    env.handlers.pageshow({ persisted: false });
    assert.equal(env.gets.length, before);
  });

  it("orphan 化では close せず中立へ戻し、リース更新と監視を止める", () => {
    const env = load({ media: [{}] });
    env.chrome.runtime.id = undefined;
    env.tickHeartbeat();
    assert.deepEqual([env.contexts[0].closed, env.last.enabled, env.heartbeats, env.observer.connected], [0, false, 0, false]);
  });
});
