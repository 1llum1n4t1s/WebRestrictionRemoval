"use strict";
// youtube-player-controls.js（isolated world 側の橋渡し・設定パネル）。
// 本番ソースを vm で動かし、保存値の通知（onStored）・MAIN との postMessage・設定パネルの操作を外から検証する。
// 押し下げ判定: 全テストを「残す」。対象は IIFE 内の関数で純粋関数として呼べず、DOM・chrome.runtime・postMessage への
// 効果は UI の層でしか確かめられない。命令の検証（limits）は src 取り出し候補（onMessage の無名関数、cccc 6）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { SearchFixer, StorageKeys, Actions } = require("./_load-actions");
const { FakeElement, createDocument } = require("./_fake-dom");

const source = fs.readFileSync(path.join(__dirname, "../src/content/youtube-player-controls.js"), "utf8");
const CHANNEL = "__cpa_youtube_player_controls_v1";
const ORIGIN = "https://www.youtube.com";

const enabledStored = (features = {}, extra = {}) => ({
  [StorageKeys.SEARCH_FIXER_ENABLED]: true,
  [StorageKeys.SEARCH_FIXER_FEATURES]: { liveLatency: true, playbackQuality: true, playbackRate: true, playerVolume: true, ...features },
  ...extra,
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

const load = ({ pathname = "/watch" } = {}) => {
  const document = createDocument();
  const handlers = {};
  const posted = [];
  const intervals = new Map();
  const mounted = new Map();
  const subscriptions = [];
  const runtimeListeners = [];
  const sent = [];
  let uuid = 0;
  let timerId = 0;
  const env = { document, handlers, posted, intervals, mounted, sent, response: { ok: true }, pending: null };
  const window = {
    addEventListener: (type, fn) => { (handlers[type] ??= []).push(fn); },
    removeEventListener: (type, fn) => { handlers[type] = (handlers[type] ?? []).filter((h) => h !== fn); },
    postMessage: (data, origin) => posted.push({ ...JSON.parse(data), origin }),
    __cpaYouTubeOverlay: {
      // 本番のオーバーレイと同じく、名前ごとに操作欄（overlay）へ部品を載せる。
      mount(name, node) {
        const overlay = new FakeElement("div");
        overlay.className = "__cpa-ypc-overlay";
        overlay.append(node);
        document.body.append(overlay);
        mounted.set(name, overlay);
      },
      remove(name) { mounted.get(name)?.remove(); mounted.delete(name); },
    },
  };
  const location = { pathname, origin: ORIGIN };
  const chrome = {
    runtime: {
      id: "ext-id",
      sendMessage: (request) => { sent.push(JSON.parse(JSON.stringify(request))); return env.pending ? env.pending.promise : Promise.resolve(env.response); },
      onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
    },
    i18n: { getMessage: (key) => `m:${key}` },
  };
  const context = vm.createContext({
    window, document, location, chrome, SearchFixer, StorageKeys, Actions, AbortController, Number, Object, Set, Array, String, JSON,
    Node: FakeElement,
    Option: function Option(text, value) { const option = new FakeElement("option"); option.textContent = text; option.value = value; return option; },
    crypto: { randomUUID: () => `uuid-${++uuid}` },
    SenderCheck: { isFromBackground: (sender) => sender?.fromBackground === true },
    CleanerCore: { subscribeStored: (config) => subscriptions.push(config) },
    setInterval: (fn, ms) => { intervals.set(++timerId, { fn, ms }); return timerId; },
    clearInterval: (id) => intervals.delete(id),
  });
  vm.runInContext(source, context);

  Object.assign(env, { chrome, location, window, subscription: subscriptions[0], subscriptions,
    apply(stored) { env.subscription.onStored(stored); },
    types: () => posted.map((p) => p.type),
    send(data, event = {}) {
      const raw = typeof data === "string" ? data : JSON.stringify(data);
      for (const fn of [...(handlers.message ?? [])]) fn({ source: window, origin: ORIGIN, data: raw, ...event });
    },
    bridge(type, extra = {}) { env.send({ channel: CHANNEL, type, ...extra }); },
    command(request, sender = { fromBackground: true }) { for (const fn of runtimeListeners) fn(request, sender); },
    heartbeat() { [...intervals.values()].find((t) => t.ms === 2000)?.fn(); },
    session: () => posted.find((p) => p.type === "start")?.session,
    panel: () => mounted.get("player")?.querySelector(".__cpa-ypc-settings"),
    inputs: () => env.panel().querySelectorAll("input, select"),
    input: (label) => env.inputs().find((i) => i.getAttribute("aria-label") === label),
    // 利用者の操作（isTrusted あり）として change を流し、保存の往復が済むまで待つ。
    async change(input, mutate) { mutate?.(input); input.dispatch("change", { isTrusted: true }); await flush(); },
  });
  return env;
};

const featureLabel = (key) => `m:feat_sf_${key}_label`;
const WATCH_KEYS = ["hideComments", "hideLiveChat", "broadcastClock", "liveLatency", "playbackQuality", "playbackRate", "playerVolume", "redirectShortsUrl", "playlistReverse", "gameCrop"];

describe("起動とセッションの開始（refresh）", () => {
  it("購読は、設定・機能・プレーヤー設定・同期世代の 4 キーを対象にする", () => {
    const env = load();
    assert.deepEqual([[...env.subscription.keys], env.subscription.applyAction], [
      [StorageKeys.SEARCH_FIXER_ENABLED, StorageKeys.SEARCH_FIXER_FEATURES, StorageKeys.YOUTUBE_PLAYER_SETTINGS, StorageKeys.SETTINGS_SYNC_APPLIED],
      Actions.APPLY_SEARCH_FIXER_CS,
    ]);
  });

  it("有効な動画ページでは、セッションを作り、slot を載せ、start と settings を MAIN へ送る", () => {
    const env = load();
    env.apply(enabledStored({ playerVolume: false }));
    const slot = env.mounted.get("player").querySelector(".__cpa-ypc-player");
    assert.deepEqual([env.types(), env.posted[0].origin, slot.dataset.cpaPlayerSession, env.posted[1].features], [
      ["start", "settings"], ORIGIN, "uuid-1",
      { liveLatency: true, playbackQuality: true, playbackRate: true, playerVolume: false },
    ]);
  });

  it("settings には、ラベル（i18n 名の対応）と正規化した再生設定を載せる", () => {
    const env = load();
    env.apply(enabledStored());
    const { labels, settings } = env.posted[1];
    assert.deepEqual([labels, settings.latency.playbackRate, settings.quality.values.length], [
      { quality: "m:ypcQuality", rate: "m:ypcRate", volume: "m:ypcVolume", auto: "m:yp_auto", showPlaybackRate: "m:yp_showPlaybackRate",
        showLatency: "m:yp_showLatency", showHealth: "m:yp_showHealth", showEstimation: "m:yp_showEstimation", showCurrent: "m:yp_showCurrent", copied: "m:ypcCopied" },
      1.1, 9,
    ]);
  });

  it("機能は、マスターが ON かつ各機能が true のものだけ有効にする", () => {
    const env = load();
    env.apply({ [StorageKeys.SEARCH_FIXER_ENABLED]: true, [StorageKeys.SEARCH_FIXER_FEATURES]: { liveLatency: true, playbackRate: "yes" } });
    assert.deepEqual(env.posted[1].features, { liveLatency: true, playbackQuality: false, playbackRate: false, playerVolume: false });
  });

  it("マスターが OFF ならセッションを作らない", () => {
    const env = load();
    env.apply({ [StorageKeys.SEARCH_FIXER_ENABLED]: false, [StorageKeys.SEARCH_FIXER_FEATURES]: { liveLatency: true } });
    assert.deepEqual([env.posted, env.mounted.size], [[], 0]);
  });

  for (const pathname of ["/watch", "/embed/abc", "/live/abc"]) {
    it(`${pathname} は対象のページとしてセッションを作る`, () => {
      const env = load({ pathname });
      env.apply(enabledStored());
      assert.equal(env.mounted.has("player"), true);
    });
  }

  for (const pathname of ["/results", "/", "/watch/other", "/embedded/abc", "/shorts/abc"]) {
    it(`${pathname} は対象外のページとしてセッションを作らない`, () => {
      const env = load({ pathname });
      env.apply(enabledStored());
      assert.deepEqual([env.posted, env.mounted.size], [[], 0]);
    });
  }

  it("同じセッションでの再実行は、新しいセッションや slot を作らず start と settings を再送する", () => {
    const env = load();
    env.apply(enabledStored());
    env.apply(enabledStored());
    assert.deepEqual([env.types(), env.posted.map((p) => p.session), env.mounted.size], [
      ["start", "settings", "start", "settings"], ["uuid-1", "uuid-1", "uuid-1", "uuid-1"], 1,
    ]);
  });

  it("無効になったら、stop を送ってセッションと slot を片付ける", () => {
    const env = load();
    env.apply(enabledStored());
    env.apply({ [StorageKeys.SEARCH_FIXER_ENABLED]: false });
    assert.deepEqual([env.types().at(-1), env.mounted.size], ["stop", 0]);
  });

  it("対象外のページへ移ったら、stop を送ってセッションを片付ける", () => {
    const env = load();
    env.apply(enabledStored());
    env.location.pathname = "/results";
    env.apply(enabledStored());
    assert.deepEqual([env.types().at(-1), env.mounted.size], ["stop", 0]);
  });

  it("拡張が失効（runtime.id なし）していたら、セッションを作らず片付けて以後動かない", () => {
    const env = load();
    env.apply(enabledStored());
    env.chrome.runtime.id = "";
    env.apply(enabledStored());
    env.chrome.runtime.id = "ext-id";
    env.apply(enabledStored());
    assert.deepEqual([env.types(), env.intervals.size, env.handlers.message.length], [["start", "settings", "stop"], 0, 0]);
  });

  it("refresh の途中で例外が出ても、片付けて以後動かない", () => {
    const env = load();
    env.window.__cpaYouTubeOverlay.mount = () => { throw new Error("overlay"); };
    env.apply(enabledStored());
    assert.deepEqual([env.intervals.size, env.handlers.message.length], [0, 0]);
  });
});

describe("MAIN との橋渡し（onBridge）", () => {
  it("available を受けたら、セッションを開始する", () => {
    const env = load();
    env.apply({ [StorageKeys.SEARCH_FIXER_ENABLED]: false });
    env.apply(enabledStored());
    const before = env.posted.length;
    env.bridge("available");
    assert.deepEqual(env.types().slice(before), ["start", "settings"]);
  });

  it("状態がまだ無い間の available では何もしない", () => {
    const env = load();
    env.bridge("available");
    assert.deepEqual(env.posted, []);
  });

  it("同じセッションの ready を受けたら、設定を再送する", () => {
    const env = load();
    env.apply(enabledStored());
    env.bridge("ready", { session: "uuid-1" });
    assert.deepEqual(env.types().slice(-1), ["settings"]);
  });

  it("別のセッションの ready は無視する", () => {
    const env = load();
    env.apply(enabledStored());
    const before = env.posted.length;
    env.bridge("ready", { session: "other" });
    assert.deepEqual(env.posted.slice(before), []);
  });

  it("別のセッションの expired は無視する", () => {
    const env = load();
    env.apply(enabledStored());
    const before = env.posted.length;
    env.bridge("expired", { session: "other" });
    assert.deepEqual(env.posted.slice(before), []);
  });

  it("同じセッションの expired を受けたら、停止してから新しいセッションで開始し直す", () => {
    const env = load();
    env.apply(enabledStored());
    env.bridge("expired", { session: "uuid-1" });
    assert.deepEqual(env.posted.slice(2).map((p) => [p.type, p.session]), [["stop", "uuid-1"], ["start", "uuid-2"], ["settings", "uuid-2"]]);
  });

  describe("受信メッセージの検証", () => {
    const ready = { channel: CHANNEL, type: "ready", session: "uuid-1" };
    /** ちょうど length 文字の ready メッセージ */
    const sized = (length) => {
      const base = JSON.stringify({ ...ready, pad: "" });
      return JSON.stringify({ ...ready, pad: "x".repeat(length - base.length) });
    };
    const loaded = () => {
      const env = load();
      env.apply(enabledStored());
      return { env, before: env.posted.length };
    };

    it("別のオリジンのメッセージは無視する", () => {
      const { env, before } = loaded();
      env.send(ready, { origin: "https://evil.example" });
      assert.deepEqual(env.posted.slice(before), []);
    });

    it("別の送信元のメッセージは無視する", () => {
      const { env, before } = loaded();
      env.send(ready, { source: {} });
      assert.deepEqual(env.posted.slice(before), []);
    });

    it("256 文字ちょうどのメッセージは受け付ける", () => {
      const { env, before } = loaded();
      env.send(sized(256));
      assert.deepEqual(env.types().slice(before), ["settings"]);
    });

    it("257 文字のメッセージは無視する", () => {
      const { env, before } = loaded();
      env.send(sized(257));
      assert.deepEqual(env.posted.slice(before), []);
    });

    it("JSON でないメッセージは無視する", () => {
      const { env, before } = loaded();
      env.send("{not json");
      assert.deepEqual(env.posted.slice(before), []);
    });

    it("別チャンネルのメッセージは無視する", () => {
      const { env, before } = loaded();
      env.send({ ...ready, channel: "other" });
      assert.deepEqual(env.posted.slice(before), []);
    });

    it("文字列でない data のメッセージは無視する", () => {
      const { env, before } = loaded();
      env.send(ready, { data: 1 });
      assert.deepEqual(env.posted.slice(before), []);
    });
  });
});

describe("heartbeat と画面遷移・ページの出入り", () => {
  it("2 秒ごとに、セッションがあれば heartbeat を送り、続けて状態を再評価する", () => {
    const env = load();
    env.apply(enabledStored());
    env.heartbeat();
    assert.deepEqual([[...env.intervals.values()].map((t) => t.ms), env.types().slice(2)], [[2000], ["heartbeat", "start", "settings"]]);
  });

  it("セッションが無いときの heartbeat は、heartbeat を送らない", () => {
    const env = load();
    env.apply({ [StorageKeys.SEARCH_FIXER_ENABLED]: false });
    env.heartbeat();
    assert.deepEqual(env.posted, []);
  });

  it("heartbeat の時点で拡張が失効していたら、後始末をして止まる", () => {
    const env = load();
    env.apply(enabledStored());
    env.chrome.runtime.id = "";
    env.heartbeat();
    assert.deepEqual([env.intervals.size, env.types().at(-1)], [0, "stop"]);
  });

  it("後始末では、MAIN への停止通知・interval・各 listener を解除する", () => {
    const env = load();
    env.apply(enabledStored());
    env.chrome.runtime.id = "";
    env.heartbeat();
    const remaining = env.document.listeners.map((l) => l.type);
    assert.deepEqual([env.handlers.message.length, env.handlers.popstate.length, remaining], [0, 0, []]);
  });

  it("yt-navigate-start でセッションを止め、yt-navigate-finish で新しいセッションを始める", () => {
    const env = load();
    env.apply(enabledStored());
    env.document.dispatch("yt-navigate-start");
    const stopped = [env.types().at(-1), env.mounted.size];
    env.document.dispatch("yt-navigate-finish");
    assert.deepEqual([stopped, env.posted.at(-1).session], [["stop", 0], "uuid-2"]);
  });

  it("popstate と pageshow でも、状態を再評価してセッションを始める", () => {
    const env = load();
    env.apply(enabledStored());
    env.document.dispatch("yt-navigate-start");
    env.handlers.popstate[0]();
    env.document.dispatch("yt-navigate-start");
    env.handlers.pageshow[0]();
    assert.deepEqual(env.posted.filter((p) => p.type === "start").map((p) => p.session), ["uuid-1", "uuid-2", "uuid-3"]);
  });

  it("文書が破棄される pagehide では後始末し、bfcache への pagehide では何もしない", () => {
    const env = load();
    env.apply(enabledStored());
    env.handlers.pagehide[0]({ persisted: true });
    const kept = env.intervals.size;
    env.handlers.pagehide[0]({ persisted: false });
    assert.deepEqual([kept, env.intervals.size, env.types().at(-1)], [1, 0, "stop"]);
  });

  it("後始末の後は、通知・遷移・コマンドのどれも受け付けない", () => {
    const env = load();
    env.apply(enabledStored());
    env.handlers.pagehide[0]({ persisted: false });
    const before = env.posted.length;
    env.document.dispatch("yt-navigate-finish");
    env.apply(enabledStored());
    env.command({ action: "YOUTUBE_PLAYER_COMMAND", kind: "volume", index: 1 });
    assert.deepEqual(env.posted.slice(before), []);
  });
});

describe("background からの操作命令", () => {
  const request = (kind, index) => ({ action: "YOUTUBE_PLAYER_COMMAND", kind, index });

  it("検証を通った命令を、セッション付きで MAIN へ中継する", () => {
    const env = load();
    env.apply(enabledStored());
    env.command(request("quality", 8));
    assert.deepEqual(env.posted.at(-1), { channel: CHANNEL, session: "uuid-1", type: "command", kind: "quality", index: 8, origin: ORIGIN });
  });

  const limits = [["quality", 8, 9], ["rate", 7, 8], ["volume", 4, 5]];
  for (const [kind, last, over] of limits) {
    it(`${kind} は index ${last} まで受け付け、${over} 以上は中継しない`, () => {
      const env = load();
      env.apply(enabledStored());
      const before = env.posted.length;
      env.command(request(kind, last));
      const accepted = env.posted.length;
      env.command(request(kind, over));
      assert.deepEqual([accepted - before, env.posted.length - accepted], [1, 0]);
    });
  }

  const rejected = [
    ["負の index", request("volume", -1)],
    ["整数でない index", request("volume", 1.5)],
    ["文字列の index", request("volume", "1")],
    ["未知の種別", request("bogus", 0)],
    ["継承された名前（toString）の種別", request("toString", 0)],
    ["別の action", { action: "OTHER", kind: "volume", index: 0 }],
    ["空の命令", undefined],
  ];
  for (const [name, value] of rejected) {
    it(`${name}の命令は中継しない`, () => {
      const env = load();
      env.apply(enabledStored());
      const before = env.posted.length;
      env.command(value);
      assert.deepEqual(env.posted.slice(before), []);
    });
  }

  it("background 以外の送信元の命令は中継しない", () => {
    const env = load();
    env.apply(enabledStored());
    const before = env.posted.length;
    env.command(request("volume", 1), { fromBackground: false });
    assert.deepEqual(env.posted.slice(before), []);
  });

  it("セッションが無いときは中継しない", () => {
    const env = load();
    env.command(request("volume", 1));
    assert.deepEqual(env.posted, []);
  });

  it("対象外のページでは中継しない", () => {
    const env = load();
    env.apply(enabledStored());
    env.location.pathname = "/results";
    env.command(request("volume", 1));
    assert.deepEqual(env.types(), ["start", "settings"]);
  });
});

describe("設定パネルの構築と表示（updateSettingsPanel）", () => {
  it("歯車の見出し（文言とツールチップ）と、保存エラー表示用の status 領域を作る", () => {
    const env = load();
    env.apply(enabledStored());
    const summary = env.panel().querySelector("summary");
    const status = env.panel().querySelector(".__cpa-ypc-save-status");
    assert.deepEqual([summary.title, summary.querySelector("span").textContent, status.getAttribute("role"), status.textContent], [
      "m:ypcWatchSettings", "m:ypcWatchSettings", "status", "",
    ]);
  });

  it("動画ページの機能ごとに、スイッチ（checkbox）を作り、遅延の項目を末尾へ置く", () => {
    const env = load();
    env.apply(enabledStored());
    const items = env.panel().querySelectorAll(".__cpa-ypc-setting-item");
    const first = items.map((item) => item.querySelector("input").getAttribute("aria-label"));
    assert.deepEqual([first, items.at(-1).classList.contains("__cpa-ypc-setting-item--wide")], [
      WATCH_KEYS.filter((k) => k !== "liveLatency").concat("liveLatency").map(featureLabel), true,
    ]);
  });

  it("スイッチは role=switch、説明文は aria-describedby でセッション付きの id に結びつける", () => {
    const env = load();
    env.apply(enabledStored());
    const input = env.input(featureLabel("hideComments"));
    const described = env.panel().querySelector(`#${input.getAttribute("aria-describedby")}`);
    assert.deepEqual([input.type, input.getAttribute("role"), described.textContent, input.getAttribute("aria-describedby")], [
      "checkbox", "switch", "m:feat_sf_hideComments_desc", "__cpa-ypc-desc-uuid-1-0",
    ]);
  });

  it("ライブ遅延と音量には、詳細設定の枠を作り、配列の設定は入力にしない", () => {
    const env = load();
    env.apply(enabledStored());
    const advanced = env.panel().querySelectorAll(".__cpa-ypc-advanced").map((d) => d.querySelectorAll("input, select").map((i) => i.getAttribute("aria-label")));
    assert.deepEqual(advanced, [
      ["m:yp_hideSlider", "m:yp_hideVolumeIcon"],
      ["m:yp_enabled", "m:yp_playbackRate", "m:yp_showPlaybackRate", "m:yp_showLatency", "m:yp_showHealth", "m:yp_showEstimation", "m:yp_showCurrent",
        "m:yp_smooth", "m:yp_smoothThreshold", "m:yp_smoothAuto", "m:yp_skip", "m:yp_skipThreshold"],
    ]);
  });

  it("数値の設定は選択欄にし、再生速度には「×」を付ける", () => {
    const env = load();
    env.apply(enabledStored());
    const rate = env.input("m:yp_playbackRate");
    assert.deepEqual([rate.tagName, rate.options.map((o) => o.textContent).slice(0, 3), env.input("m:yp_smoothThreshold").options[1].textContent], [
      "SELECT", ["1.05×", "1.1×", "1.15×"], "0.5",
    ]);
  });

  it("保存値を入力へ反映する（スイッチは checked、選択欄は現在値）", () => {
    const env = load();
    env.apply(enabledStored({ hideComments: true }));
    assert.deepEqual([env.input(featureLabel("hideComments")).checked, env.input(featureLabel("hideLiveChat")).checked,
      env.input("m:yp_playbackRate").value, env.input("m:yp_enabled").checked, env.input("m:yp_skipThreshold").value], [true, false, "1.1", true, "300"]);
  });

  it("選択肢に無い保存値は、選択肢へ足して選ぶ", () => {
    const env = load();
    env.apply(enabledStored({}, { [StorageKeys.YOUTUBE_PLAYER_SETTINGS]: { latency: { skipThreshold: 777 } } }));
    const select = env.input("m:yp_skipThreshold");
    assert.deepEqual([select.value, select.options.at(-1).textContent], ["777", "777"]);
  });

  it("再評価のたびにパネルを作り直さず、保存値の変更だけを反映する", () => {
    const env = load();
    env.apply(enabledStored());
    const first = env.panel();
    env.apply(enabledStored({ hideComments: true }));
    assert.deepEqual([env.panel() === first, env.input(featureLabel("hideComments")).checked, env.panel().querySelectorAll("summary").length], [true, true, 1]);
  });

  it("セッションが変われば、新しい slot に作り直す", () => {
    const env = load();
    env.apply(enabledStored());
    const first = env.panel();
    env.document.dispatch("yt-navigate-start");
    env.apply(enabledStored());
    assert.deepEqual([env.panel() !== first, env.input(featureLabel("hideComments")).getAttribute("aria-describedby")], [true, "__cpa-ypc-desc-uuid-2-0"]);
  });
});

describe("設定の保存（addInput の change）", () => {
  it("機能のスイッチを操作すると、同期世代を添えて保存を依頼し、成功したら表示を確定する", async () => {
    const env = load();
    env.apply(enabledStored({}, { [StorageKeys.SETTINGS_SYNC_APPLIED]: "gen-7" }));
    const input = env.input(featureLabel("hideComments"));
    await env.change(input, (i) => { i.checked = true; });
    assert.deepEqual([env.sent, input.checked, input.disabled, env.panel().querySelector(".__cpa-ypc-save-status").textContent], [
      [{ action: "APPLY_YOUTUBE_WATCH_FEATURE", key: "hideComments", value: true, syncGeneration: "gen-7" }], true, false, "",
    ]);
  });

  it("同期世代が無いときは null を添える", async () => {
    const env = load();
    env.apply(enabledStored());
    await env.change(env.input(featureLabel("hideComments")), (i) => { i.checked = true; });
    assert.equal(env.sent[0].syncGeneration, null);
  });

  it("選択欄を操作すると、数値にして該当グループの設定として保存を依頼し、成功したら反映する", async () => {
    const env = load();
    env.apply(enabledStored());
    const select = env.input("m:yp_playbackRate");
    await env.change(select, (s) => { s.value = "1.5"; });
    assert.deepEqual([env.sent, select.value], [
      [{ action: "APPLY_YOUTUBE_PLAYER_SETTINGS", data: { latency: { playbackRate: 1.5 } }, syncGeneration: null }], "1.5",
    ]);
  });

  it("音量グループのスイッチは volume として保存を依頼する", async () => {
    const env = load();
    env.apply(enabledStored());
    await env.change(env.input("m:yp_hideSlider"), (i) => { i.checked = true; });
    assert.deepEqual(env.sent[0].data, { volume: { hideSlider: true } });
  });

  it("利用者の操作でない change（isTrusted なし）は無視する", async () => {
    const env = load();
    env.apply(enabledStored());
    const input = env.input(featureLabel("hideComments"));
    input.checked = true;
    input.dispatch("change", { isTrusted: false });
    await flush();
    assert.deepEqual(env.sent, []);
  });

  it("保存の応答が ok でなければ、エラーを表示して入力を保存値へ戻し、次に成功すれば消す", async () => {
    const env = load();
    env.apply(enabledStored());
    const input = env.input(featureLabel("hideComments"));
    const status = env.panel().querySelector(".__cpa-ypc-save-status");
    env.response = { ok: false };
    await env.change(input, (i) => { i.checked = true; });
    const failed = [status.textContent, input.checked, input.disabled];
    env.response = { ok: true };
    await env.change(input, (i) => { i.checked = true; });
    assert.deepEqual([failed, status.textContent, input.checked], [["m:ypcSaveError", false, false], "", true]);
  });

  it("保存の呼び出しが例外でも、エラーを表示して入力を有効に戻す", async () => {
    const env = load();
    env.apply(enabledStored());
    const input = env.input(featureLabel("hideComments"));
    env.chrome.runtime.sendMessage = () => Promise.reject(new Error("network"));
    await env.change(input, (i) => { i.checked = true; });
    assert.deepEqual([env.panel().querySelector(".__cpa-ypc-save-status").textContent, input.disabled, input.checked], ["m:ypcSaveError", false, false]);
  });

  it("別の入力が失敗している間は、片方が成功してもエラー表示を残す", async () => {
    const env = load();
    env.apply(enabledStored());
    const status = env.panel().querySelector(".__cpa-ypc-save-status");
    env.response = { ok: false };
    await env.change(env.input(featureLabel("hideComments")), (i) => { i.checked = true; });
    env.response = { ok: true };
    await env.change(env.input(featureLabel("hideLiveChat")), (i) => { i.checked = true; });
    assert.equal(status.textContent, "m:ypcSaveError");
  });

  it("保存中は入力を無効にし、その間の再評価でも書き換えない", async () => {
    const env = load();
    env.apply(enabledStored());
    const input = env.input(featureLabel("hideComments"));
    let release;
    env.pending = { promise: new Promise((resolve) => { release = resolve; }) };
    input.checked = true;
    input.dispatch("change", { isTrusted: true });
    const during = input.disabled;
    env.apply(enabledStored());
    const untouched = input.checked;
    release({ ok: true });
    await flush();
    assert.deepEqual([during, untouched, input.disabled], [true, true, false]);
  });

  it("保存の応答を待つ間に保存値が更新されたら、古い応答でその確定値を上書きしない", async () => {
    const env = load();
    env.apply(enabledStored());
    const input = env.input(featureLabel("hideComments"));
    let release;
    env.pending = { promise: new Promise((resolve) => { release = resolve; }) };
    input.checked = true;
    input.dispatch("change", { isTrusted: true });
    env.apply(enabledStored({ hideComments: false }));
    release({ ok: true });
    await flush();
    assert.equal(input.checked, false);
  });

  it("保存の応答を待つ間にセッションが変わったら、パネルを更新しない", async () => {
    const env = load();
    env.apply(enabledStored());
    const input = env.input(featureLabel("hideComments"));
    let release;
    env.pending = { promise: new Promise((resolve) => { release = resolve; }) };
    input.checked = true;
    input.dispatch("change", { isTrusted: true });
    env.document.dispatch("yt-navigate-start");
    release({ ok: true });
    await flush();
    assert.deepEqual([env.panel(), input.disabled], [undefined, false]);
  });
});

describe("設定パネルの開閉と外側の操作", () => {
  const open = (env) => {
    const panel = env.panel();
    panel.open = true;
    panel.dispatch("toggle");
    return panel;
  };
  const inside = (env) => env.panel().querySelector("summary");
  const outsideNode = (env) => { const el = new FakeElement("div"); env.document.body.append(el); return el; };

  it("開くと document の pointerdown・keydown を監視し、閉じると解除する", () => {
    const env = load();
    env.apply(enabledStored());
    const panel = open(env);
    const opened = env.document.listeners.map((l) => l.type).filter((t) => !t.startsWith("yt-")).sort();
    panel.open = false;
    panel.dispatch("toggle");
    env.document.dispatch("pointerdown", { target: outsideNode(env) });
    assert.deepEqual([opened, panel.open], [["keydown", "pointerdown"], false]);
  });

  it("オーバーレイの外の操作では閉じ、中の操作では閉じない", () => {
    const env = load();
    env.apply(enabledStored());
    const panel = open(env);
    env.document.dispatch("pointerdown", { target: inside(env) });
    const stays = panel.open;
    env.document.dispatch("pointerdown", { target: outsideNode(env) });
    assert.deepEqual([stays, panel.open], [true, false]);
  });

  it("対象が Node でない操作は、外側の操作として閉じる", () => {
    const env = load();
    env.apply(enabledStored());
    const panel = open(env);
    env.document.dispatch("pointerdown", { target: {} });
    assert.equal(panel.open, false);
  });

  it("表示先から外れている間の操作では、閉じる", () => {
    const env = load();
    env.apply(enabledStored());
    const panel = open(env);
    const target = inside(env);
    env.mounted.get("player").remove();
    env.document.dispatch("pointerdown", { target });
    assert.equal(panel.open, false);
  });

  it("オーバーレイ内の Escape で閉じ、歯車へフォーカスを戻し、YouTube 側へは伝えない", () => {
    const env = load();
    env.apply(enabledStored());
    const panel = open(env);
    let stopped = false;
    env.document.dispatch("keydown", { key: "Escape", target: inside(env), stopPropagation: () => { stopped = true; } });
    assert.deepEqual([panel.open, stopped, inside(env).focused], [false, true, true]);
  });

  it("Escape 以外のキー・オーバーレイ外の Escape では閉じない", () => {
    const env = load();
    env.apply(enabledStored());
    const panel = open(env);
    env.document.dispatch("keydown", { key: "Enter", target: inside(env), stopPropagation() {} });
    env.document.dispatch("keydown", { key: "Escape", target: outsideNode(env), stopPropagation() {} });
    assert.equal(panel.open, true);
  });

  it("パネル内のクリック・キー操作は、ページ側へ伝えない", () => {
    const env = load();
    env.apply(enabledStored());
    const stopped = [];
    for (const type of ["click", "dblclick", "keydown", "keyup", "pointerdown"]) env.panel().dispatch(type, { stopPropagation: () => stopped.push(type) });
    assert.deepEqual(stopped, ["click", "dblclick", "keydown", "keyup", "pointerdown"]);
  });

  it("セッションを止めたら、開いている間の監視も解除する", () => {
    const env = load();
    env.apply(enabledStored());
    const panel = open(env);
    const { signal } = env.document.listeners.find((l) => l.type === "pointerdown");
    env.document.dispatch("yt-navigate-start");
    assert.deepEqual([signal.aborted, panel.open], [true, true]);
  });
});
