"use strict";
// youtube-player-controls-main.js（MAIN world 側のプレーヤー操作エンジン）。
// 本番ソースを vm で動かし、postMessage の往復・プレーヤー API・時計・タイマーを手で進める代役にする。
// 押し下げ判定: 全テストを「残す」。対象は startEngine の中の閉包で純粋関数として呼べない。normalize（cccc 17）・
// command の検証（同 12）・liveTick の閾値計算（同 43）は src 取り出し候補。DOM・API・postMessage への効果は UI の層でしか確かめられない。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { FakeElement, createDocument } = require("./_fake-dom");

const source = fs.readFileSync(path.join(__dirname, "../src/content/youtube-player-controls-main.js"), "utf8");
const CHANNEL = "__cpa_youtube_player_controls_v1";
const SESSION = "0f8e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f";
const ORIGIN = "https://www.youtube.com";
const VIDEO_ID = "dQw4w9WgXcQ";
const START = 1_000_000;

const LABELS = { quality: "QualityL", rate: "RateL", volume: "VolumeL", auto: "AutoL", showPlaybackRate: "SpeedShown", showLatency: "LatencyShown",
  showHealth: "HealthShown", showEstimation: "EtaShown", showCurrent: "CurrentShown", copied: "CopiedL" };

const settingsMessage = (patch = {}) => ({
  channel: CHANNEL, session: SESSION, type: "settings",
  features: { liveLatency: true, playbackQuality: true, playbackRate: true, playerVolume: true },
  labels: { ...LABELS },
  settings: {
    quality: { values: ["hd1080", "hd720", "large", "medium", "small", "tiny", "hd1440", "hd2160", "auto"], enabled: Array(9).fill(true) },
    rate: { values: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 0.25], enabled: Array(8).fill(true) },
    volume: { values: [0, 25, 50, 75, 100], enabled: Array(5).fill(true), hideSlider: false, hideVolumeIcon: false },
    latency: { enabled: true, smooth: false, smoothAuto: false, skip: false, playbackRate: 1.1, smoothThreshold: 3, skipThreshold: 10,
      showPlaybackRate: true, showLatency: true, showHealth: true, showEstimation: true, showCurrent: true },
  },
  ...patch,
});

const withSettings = (mutate) => { const message = settingsMessage(); mutate(message); return message; };

class FakeDate {
  constructor(ms) { this.ms = ms; }
  toLocaleTimeString() { return `t${Math.round((this.ms - START) / 1000)}`; }
  static now() { return FakeDate.current; }
}

const liveApi = ({ atHead = true, current = 100, end = 100, health = "4.00", latency = "2.50", style = "" } = {}) => ({
  stats: { live_latency_style: style, buffer_health_seconds: health, live_latency_secs: latency },
  progress: { current, seekableEnd: end, isAtLiveHead: atHead },
});

const load = ({ pathname = "/watch", embedWrapper = false } = {}) => {
  FakeDate.current = START;
  const document = createDocument();
  const handlers = { message: [], pagehide: [] };
  const posted = [];
  const intervals = new Map();
  const timeouts = new Map();
  const clipboard = [];
  const calls = [];
  let timerId = 0;
  const window = {
    addEventListener: (type, fn) => { (handlers[type] ??= []).push(fn); },
    removeEventListener: (type, fn) => { handlers[type] = (handlers[type] ?? []).filter((h) => h !== fn); },
    postMessage: (data) => posted.push(JSON.parse(data)),
  };
  const location = { pathname, origin: ORIGIN };
  const env = { document, window, location, handlers, posted, intervals, timeouts, clipboard, calls, api: {}, failClipboard: false, noClipboard: false };

  const context = vm.createContext({
    window, document, location, Date: FakeDate, Number, JSON,
    navigator: { get clipboard() { return env.noClipboard ? undefined : { writeText: (url) => { if (env.failClipboard) throw new Error("denied"); clipboard.push(url); return Promise.resolve(); } }; } },
    setInterval: (fn, ms) => { intervals.set(++timerId, { fn, ms }); return timerId; },
    clearInterval: (id) => intervals.delete(id),
    setTimeout: (fn, ms) => { timeouts.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout: (id) => timeouts.delete(id),
  });
  vm.runInContext(source, context);

  // ページの構造: プレーヤー（API 付き）・動画・オーバーレイが差し込む slot。
  const player = new FakeElement("div");
  player.id = "movie_player";
  player.className = "html5-video-player";
  const video = new FakeElement("video");
  video.className = "html5-main-video";
  Object.assign(video, { playbackRate: 1, paused: false, ended: false });
  player.append(video);
  const slot = new FakeElement("div");
  slot.className = "__cpa-ypc-player";
  slot.setAttribute("data-cpa-player-session", SESSION);
  const apiDefaults = {
    getVideoData: () => ({ video_id: VIDEO_ID }),
    getPlaybackQuality: () => "hd720", getPreferredQuality: () => "hd720",
    getAvailableQualityLevels: () => ["hd1080", "hd720", "large"],
    isMuted: () => false, getVolume: () => 50, getPlaybackRate: () => 1, getPlayerState: () => 1,
    getStatsForNerds: () => ({}), getProgressState: () => ({}), getVideoStats: () => ({}), getPlayerResponse: () => ({}),
  };
  for (const name of ["setPlaybackQualityRange", "setPlaybackRate", "mute", "setVolume", "unMute", "seekToLiveHead", "playVideo"]) {
    apiDefaults[name] = (...args) => calls.push([name, ...args]);
  }
  for (const name of Object.keys(apiDefaults)) player[name] = (...args) => (env.api[name] ?? apiDefaults[name])(...args);

  Object.assign(env, { player, video, slot,
    // ページへプレーヤーを置く（埋め込みでは、slot はプレーヤーの外の新 UI の操作欄にある）。
    mountPage() {
      document.body.append(player);
      if (embedWrapper) {
        const control = new FakeElement("div");
        control.id = "player-controls";
        const menu = new FakeElement("player-fullscreen-action-menu");
        const wrapper = new FakeElement("div");
        wrapper.className = "quick-actions-wrapper";
        const overlay = new FakeElement("div");
        overlay.className = "__cpa-ypc-overlay";
        overlay.append(slot);
        wrapper.append(overlay);
        menu.append(wrapper);
        control.append(menu);
        document.body.append(control);
      } else player.append(slot);
    },
    send(data, event = {}) {
      const raw = typeof data === "string" ? data : JSON.stringify(data);
      for (const fn of [...handlers.message]) fn({ source: window, origin: ORIGIN, data: raw, ...event });
    },
    start() { env.send({ channel: CHANNEL, type: "start", session: SESSION }); },
    settings(message = settingsMessage()) { env.send(message); },
    command(kind, index) { env.send({ channel: CHANNEL, session: SESSION, type: "command", kind, index }); },
    heartbeat() { env.send({ channel: CHANNEL, session: SESSION, type: "heartbeat" }); },
    tick() { for (const t of [...intervals.values()]) if (t.ms === 250) t.fn(); },
    advance(ms) { FakeDate.current += ms; },
    types: () => posted.map((p) => p.type),
    controls: () => slot.querySelector(".__cpa-ypc-controls"),
    select: (kind) => slot.querySelectorAll(".__cpa-ypc-group").find((g) => g.querySelector(".__cpa-ypc-label")?.textContent === LABELS[kind])?.querySelector("select"),
    button: (key) => slot.querySelectorAll(".__cpa-ypc-button").find((b) => b.getAttribute("aria-label")?.startsWith(`${LABELS[key]}`)) ?? null,
    optionTexts: (kind) => env.select(kind).options.map((o) => o.textContent),
    // ページを置き、開始・設定・1 回目の tick まで進める。
    run(message) { env.mountPage(); env.start(); env.settings(message); env.tick(); },
  });
  return env;
};

describe("onMessage（メッセージの受け付け）", () => {
  it("読み込み時に available を通知する", () => {
    assert.deepEqual(load().types(), ["available"]);
  });

  it("開始通知で、slot が存在するセッションだけ受け付けて ready を返す", () => {
    const env = load();
    env.mountPage();
    env.start();
    assert.deepEqual(env.types(), ["available", "ready"]);
  });

  it("slot が無いセッションの開始通知は受け付けない", () => {
    const env = load();
    env.start();
    assert.deepEqual(env.types(), ["available"]);
  });

  it("形式の違うセッション ID の開始通知は受け付けない", () => {
    const env = load();
    env.mountPage();
    env.send({ channel: CHANNEL, type: "start", session: "not-a-uuid" });
    assert.deepEqual(env.types(), ["available"]);
  });

  it("同じセッションの開始通知を重ねて受けても、engine は 1 つだけ動く", () => {
    const env = load();
    env.mountPage();
    env.start();
    env.start();
    assert.deepEqual(env.types(), ["available", "ready"]);
  });

  it("別のオリジンの開始通知は無視する", () => {
    const env = load();
    env.mountPage();
    env.send({ channel: CHANNEL, type: "start", session: SESSION }, { origin: "https://evil.example" });
    assert.deepEqual(env.types(), ["available"]);
  });

  it("別の送信元の開始通知は無視する", () => {
    const env = load();
    env.mountPage();
    env.send({ channel: CHANNEL, type: "start", session: SESSION }, { source: {} });
    assert.deepEqual(env.types(), ["available"]);
  });

  it("12000 文字を超える開始通知は無視する", () => {
    const env = load();
    env.mountPage();
    env.send(JSON.stringify({ channel: CHANNEL, type: "start", session: SESSION, pad: "x".repeat(12000) }));
    assert.deepEqual(env.types(), ["available"]);
  });

  it("JSON でないメッセージは無視する", () => {
    const env = load();
    env.mountPage();
    env.send("{not json");
    assert.deepEqual(env.types(), ["available"]);
  });

  it("別チャンネルのメッセージは無視する", () => {
    const env = load();
    env.mountPage();
    env.send({ channel: "other", type: "start", session: SESSION });
    assert.deepEqual(env.types(), ["available"]);
  });

  /** ちょうど length 文字の設定メッセージ */
  const sizedSettings = (length) => {
    const base = JSON.stringify({ ...settingsMessage(), pad: "" });
    return JSON.stringify({ ...settingsMessage(), pad: "x".repeat(length - base.length) });
  };

  it("12000 文字ちょうどの設定メッセージは受け付ける", () => {
    const env = load();
    env.mountPage();
    env.start();
    env.settings(sizedSettings(12000));
    assert.deepEqual([...env.intervals.values()].map((t) => t.ms), [250]);
  });

  it("12001 文字の設定メッセージは無視する", () => {
    const env = load();
    env.mountPage();
    env.start();
    env.settings(sizedSettings(12001));
    assert.equal(env.intervals.size, 0);
  });

  it("別セッションの設定メッセージは無視する", () => {
    const env = load();
    env.mountPage();
    env.start();
    env.settings({ ...settingsMessage(), session: "11111111-1111-1111-1111-111111111111" });
    assert.equal(env.intervals.size, 0);
  });

  it("別オリジンの設定メッセージは無視する", () => {
    const env = load();
    env.mountPage();
    env.start();
    env.send(settingsMessage(), { origin: "https://evil.example" });
    assert.equal(env.intervals.size, 0);
  });

  it("有効な設定メッセージで、250ms ごとの tick を始める", () => {
    const env = load();
    env.mountPage();
    env.start();
    env.settings();
    assert.deepEqual([...env.intervals.values()].map((t) => t.ms), [250]);
  });

  it("stop メッセージで撤去し、以後の設定を受け付けない", () => {
    const env = load();
    env.run();
    env.send({ channel: CHANNEL, session: SESSION, type: "stop" });
    env.settings(withSettings((m) => { m.labels.quality = "Changed"; }));
    assert.deepEqual([env.controls(), env.intervals.size, env.handlers.message.length], [null, 0, 1]);
  });
});

describe("設定メッセージの検証（normalize）", () => {
  const rejected = [
    ["settings が無い", (m) => { delete m.settings; }],
    ["features が無い", (m) => { delete m.features; }],
    ["ラベルが文字列でない", (m) => { m.labels.quality = 1; }],
    ["ラベルが 160 文字を超える", (m) => { m.labels.rate = "x".repeat(161); }],
    ["ラベルが欠けている", (m) => { delete m.labels.copied; }],
    ["quality の個数が 9 でない", (m) => { m.settings.quality.values.pop(); }],
    ["quality の enabled の個数が合わない", (m) => { m.settings.quality.enabled.pop(); }],
    ["quality に未知の画質がある", (m) => { m.settings.quality.values[0] = "ultra"; }],
    ["rate が範囲（0.1〜2）を下回る", (m) => { m.settings.rate.values[0] = 0.05; }],
    ["rate が範囲を上回る", (m) => { m.settings.rate.values[0] = 2.5; }],
    ["rate が数値でない", (m) => { m.settings.rate.values[0] = "1"; }],
    ["volume が 100 を超える", (m) => { m.settings.volume.values[0] = 101; }],
    ["volume が負", (m) => { m.settings.volume.values[0] = -1; }],
    ["latency が無い", (m) => { delete m.settings.latency; }],
    ["latency.playbackRate が 1.05 未満", (m) => { m.settings.latency.playbackRate = 1.04; }],
    ["latency.playbackRate が 16 を超える", (m) => { m.settings.latency.playbackRate = 17; }],
    ["latency.smoothThreshold が 120 を超える", (m) => { m.settings.latency.smoothThreshold = 121; }],
    ["latency.skipThreshold が 1 未満", (m) => { m.settings.latency.skipThreshold = 0.5; }],
  ];
  for (const [name, mutate] of rejected) {
    it(`${name}設定は採用せず、tick も始めない`, () => {
      const env = load();
      env.mountPage();
      env.start();
      env.settings(withSettings(mutate));
      assert.equal(env.intervals.size, 0);
    });
  }

  const accepted = [
    ["rate の下限 0.1・上限 2", (m) => { m.settings.rate.values[0] = 0.1; m.settings.rate.values[1] = 2; }],
    ["volume の下限 0・上限 100", (m) => { m.settings.volume.values[0] = 0; m.settings.volume.values[1] = 100; }],
    ["latency の上限（playbackRate 16・smoothThreshold 120・skipThreshold 999999）", (m) => {
      Object.assign(m.settings.latency, { playbackRate: 16, smoothThreshold: 120, skipThreshold: 999999 });
    }],
    ["latency の下限（playbackRate 1.05・smoothThreshold 0・skipThreshold 1）", (m) => {
      Object.assign(m.settings.latency, { playbackRate: 1.05, smoothThreshold: 0, skipThreshold: 1 });
    }],
    ["160 文字ちょうどのラベル", (m) => { m.labels.rate = "x".repeat(160); }],
  ];
  for (const [name, mutate] of accepted) {
    it(`範囲の端の値（${name}）は採用する`, () => {
      const env = load();
      env.mountPage();
      env.start();
      env.settings(withSettings(mutate));
      assert.deepEqual([...env.intervals.values()].map((t) => t.ms), [250]);
    });
  }

  const rejectedEdges = [
    ["quality の個数が 10", (m) => { m.settings.quality.values.push("auto"); m.settings.quality.enabled.push(true); }],
    ["rate の個数が 7", (m) => { m.settings.rate.values.pop(); m.settings.rate.enabled.pop(); }],
    ["volume の values が配列でない", (m) => { m.settings.volume.values = "0,25,50,75,100"; }],
    ["rate の enabled が配列でない", (m) => { m.settings.rate.enabled = true; }],
    ["latency.skipThreshold が 999999 を超える", (m) => { m.settings.latency.skipThreshold = 1000000; }],
    ["latency.smoothThreshold が負", (m) => { m.settings.latency.smoothThreshold = -1; }],
    ["rate が NaN 相当（null）", (m) => { m.settings.rate.values[0] = null; }],
  ];
  for (const [name, mutate] of rejectedEdges) {
    it(`${name}の設定は採用せず、tick も始めない`, () => {
      const env = load();
      env.mountPage();
      env.start();
      env.settings(withSettings(mutate));
      assert.equal(env.intervals.size, 0);
    });
  }

  it("同じ設定を重ねて受けても UI を作り直さず、違う設定なら作り直す", () => {
    const env = load();
    env.run();
    const first = env.controls();
    env.settings();
    const same = env.controls();
    env.settings(withSettings((m) => { m.labels.quality = "Changed"; }));
    assert.deepEqual([same === first, env.controls() === first, env.controls() !== null], [true, false, true]);
  });

  it("heartbeat は設定を受けた後だけ有効で、受けるたびに期限を延ばす", () => {
    const env = load();
    env.mountPage();
    env.start();
    env.heartbeat();
    env.settings();
    env.advance(6000);
    env.heartbeat();
    env.advance(6000);
    env.tick();
    assert.deepEqual(env.types(), ["available", "ready"]);
  });
});

describe("tick（期限・ページ・UI の生成）", () => {
  it("heartbeat が 7 秒を超えて途絶えたら、撤去して expired を通知する", () => {
    const env = load();
    env.run();
    env.advance(7001);
    env.tick();
    assert.deepEqual([env.types().at(-1), env.controls(), env.intervals.size], ["expired", null, 0]);
  });

  it("開始だけ届いて設定が続かないセッションは、7 秒後に自動撤去して expired を通知する", () => {
    const env = load();
    env.mountPage();
    env.start();
    const [timeout] = env.timeouts.values();
    timeout.fn();
    assert.deepEqual([timeout.ms, env.types().at(-1)], [7000, "expired"]);
  });

  it("設定を受けたセッションは、自動撤去の timer が来ても撤去しない", () => {
    const env = load();
    env.run();
    const [timeout] = [...env.timeouts.values()];
    timeout?.fn();
    assert.deepEqual(env.types(), ["available", "ready"]);
  });

  it("動画ページ以外では UI を作らず、プレーヤーの状態を捨てる", () => {
    const env = load();
    env.run();
    env.location.pathname = "/results";
    env.tick();
    assert.equal(env.controls(), null);
  });

  it("プレーヤーが無ければ UI を作らない", () => {
    const env = load();
    env.start = () => {};
    env.settings();
    env.tick();
    assert.equal(env.controls(), null);
  });

  it("slot が見つからなければ UI を作らない", () => {
    const env = load();
    env.run();
    env.slot.remove();
    env.send({ channel: CHANNEL, session: SESSION, type: "settings", ...settingsMessage(), labels: { ...LABELS, quality: "Changed" } });
    env.tick();
    assert.equal(env.controls(), null);
  });

  it("有効な機能の選択欄を、画質・音量・速度の順で slot の先頭に作る", () => {
    const env = load();
    env.run();
    const labels = env.controls().querySelectorAll(".__cpa-ypc-label").map((l) => l.textContent);
    assert.deepEqual(labels, ["QualityL", "VolumeL", "RateL"]);
  });

  it("画質の選択肢は、設定の並びを [0..6, 8, 7] の順に並べ替え、auto は固定ラベルにする", () => {
    const env = load();
    env.run();
    assert.deepEqual(env.optionTexts("quality").filter((t) => t !== "—"), ["1080p", "720p", "480p", "360p", "240p", "144p", "1440p", "AutoL", "2160p"]);
  });

  it("速度の選択肢は [0..5, 7, 6] の順、音量の選択肢は設定の順に並べる", () => {
    const env = load();
    env.run();
    assert.deepEqual([env.optionTexts("rate"), env.optionTexts("volume")], [
      ["0.5x", "0.75x", "1x", "1.25x", "1.5x", "1.75x", "0.25x", "2x"],
      ["0%", "25%", "50%", "75%", "100%"],
    ]);
  });

  it("OFF の機能の選択欄は作らない", () => {
    const env = load();
    env.run(withSettings((m) => { m.features.playbackQuality = false; m.features.playerVolume = false; }));
    assert.deepEqual(env.controls().querySelectorAll(".__cpa-ypc-label").map((l) => l.textContent), ["RateL"]);
  });

  it("ライブ指標のボタンは、表示設定が ON のものだけを、最初は隠して作る", () => {
    const env = load();
    env.run(withSettings((m) => { m.settings.latency.showHealth = false; m.settings.latency.showEstimation = false; }));
    const labels = env.controls().querySelectorAll(".__cpa-ypc-button").map((b) => [b.getAttribute("aria-label"), b.hidden]);
    assert.deepEqual(labels, [["SpeedShown: ", true], ["LatencyShown: ", true], ["CurrentShown: ", true]]);
  });

  it("liveLatency が OFF ならライブ指標の枠を作らない", () => {
    const env = load();
    env.run(withSettings((m) => { m.features.liveLatency = false; }));
    assert.equal(env.controls().querySelector(".__cpa-ypc-live"), null);
  });

  it("同じ slot の中の UI は、tick のたびに作り直さない", () => {
    const env = load();
    env.run();
    const first = env.controls();
    env.tick();
    assert.equal(env.controls(), first);
  });

  it("埋め込みでは、プレーヤーの外にある新 UI の操作欄の slot へ UI を作る", () => {
    const env = load({ pathname: "/embed/abc", embedWrapper: true });
    env.run();
    assert.notEqual(env.controls(), null);
  });

  it("動画（video）やプレーヤーが入れ替わったら、状態を捨てて作り直す", () => {
    const env = load();
    env.run();
    const first = env.controls();
    env.api.getVideoData = () => ({ video_id: "AAAAAAAAAAA" });
    env.tick();
    assert.notEqual(env.controls(), first);
  });

  it("getVideoData が例外でも tick を止めない", () => {
    const env = load();
    env.api.getVideoData = () => { throw new Error("not ready"); };
    env.run();
    assert.notEqual(env.controls(), null);
  });

  it("広告中は UI を隠し、広告が終われば表示する", () => {
    const env = load();
    env.run();
    env.player.classList.add("ad-showing");
    env.tick();
    const during = [env.controls().hidden, env.controls().querySelector(".__cpa-ypc-live").hidden];
    env.player.classList.remove("ad-showing");
    env.player.classList.add("ad-interrupting");
    env.tick();
    const interrupting = env.controls().hidden;
    env.player.classList.remove("ad-interrupting");
    env.tick();
    assert.deepEqual([during, interrupting, env.controls().hidden], [[true, true], true, false]);
  });

  it("音量スライダー・アイコンを隠す設定は、機能が ON のときだけ player に class を付ける", () => {
    const env = load();
    env.run(withSettings((m) => { m.settings.volume.hideSlider = true; m.settings.volume.hideVolumeIcon = true; }));
    const on = [env.player.classList.contains("__cpa-ypc-hide-slider"), env.player.classList.contains("__cpa-ypc-hide-volume")];
    env.player.classList.add("ad-showing");
    env.tick();
    const ad = [env.player.classList.contains("__cpa-ypc-hide-slider"), env.player.classList.contains("__cpa-ypc-hide-volume")];
    assert.deepEqual([on, ad], [[true, true], [false, false]]);
  });

  it("playerVolume が OFF なら、隠す設定があっても class を付けない", () => {
    const env = load();
    env.run(withSettings((m) => { m.features.playerVolume = false; m.settings.volume.hideSlider = true; }));
    assert.equal(env.player.classList.contains("__cpa-ypc-hide-slider"), false);
  });

  it("設定が変わって UI を作り直すとき、付けた class も外す", () => {
    const env = load();
    env.run(withSettings((m) => { m.settings.volume.hideSlider = true; }));
    env.settings(withSettings((m) => { m.settings.volume.hideSlider = false; }));
    assert.equal(env.player.classList.contains("__cpa-ypc-hide-slider"), false);
  });

  it("yt-navigate-start でプレーヤーの状態を捨て、次の tick で作り直す", () => {
    const env = load();
    env.run();
    const first = env.controls();
    env.document.dispatch("yt-navigate-start");
    const removed = env.controls();
    env.tick();
    assert.deepEqual([removed, env.controls() !== first, env.controls() !== null], [null, true, true]);
  });

  it("文書が破棄される pagehide では撤去し、bfcache への pagehide では残す", () => {
    const env = load();
    env.run();
    env.handlers.pagehide[0]({ persisted: true });
    const kept = env.controls() !== null;
    env.handlers.pagehide[0]({ persisted: false });
    assert.deepEqual([kept, env.controls(), env.intervals.size], [true, null, 0]);
  });
});

describe("command（選択欄の操作）", () => {
  it("利用可能な画質を選ぶと、その画質を要求する", () => {
    const env = load();
    env.run();
    env.command("quality", 1);
    assert.deepEqual(env.calls, [["setPlaybackQualityRange", "hd720"]]);
  });

  it("利用可能な一覧に無い画質は、別の画質へ推測せず何もしない", () => {
    const env = load();
    env.run();
    env.command("quality", 6);
    assert.deepEqual(env.calls, []);
  });

  it("候補の一覧を返さない API では、auto 以外の画質を要求しない", () => {
    const env = load();
    env.api.getAvailableQualityLevels = () => undefined;
    env.run();
    env.command("quality", 1);
    assert.deepEqual(env.calls, []);
  });

  it("auto は利用可能な一覧に関わらず要求できる", () => {
    const env = load();
    env.api.getAvailableQualityLevels = () => undefined;
    env.run();
    env.command("quality", 8);
    assert.deepEqual(env.calls, [["setPlaybackQualityRange", "auto"]]);
  });

  it("速度を選ぶと、API と video の両方へ設定し、自動追従の対象から外す", () => {
    const env = load();
    env.run();
    env.command("rate", 0);
    assert.deepEqual([env.calls, env.video.playbackRate], [[["setPlaybackRate", 0.5]], 0.5]);
  });

  it("音量 0 はミュートにする", () => {
    const env = load();
    env.run();
    env.command("volume", 0);
    assert.deepEqual(env.calls, [["mute"]]);
  });

  it("音量 0 以外は、音量を設定してミュートを解除する", () => {
    const env = load();
    env.run();
    env.command("volume", 3);
    assert.deepEqual(env.calls, [["setVolume", 75], ["unMute"]]);
  });

  const ignored = [
    ["範囲外の index（負）", "volume", -1],
    ["範囲外の index（上限以上）", "volume", 5],
    ["整数でない index", "volume", 1.5],
    ["未知の種別", "bogus", 0],
  ];
  for (const [name, kind, index] of ignored) {
    it(`${name}の命令は無視する`, () => {
      const env = load();
      env.run();
      env.command(kind, index);
      assert.deepEqual(env.calls, []);
    });
  }

  it("機能が OFF の種別の命令は無視する", () => {
    const env = load();
    env.run(withSettings((m) => { m.features.playerVolume = false; }));
    env.command("volume", 1);
    assert.deepEqual(env.calls, []);
  });

  it("広告中の命令は無視する", () => {
    const env = load();
    env.run();
    env.player.classList.add("ad-showing");
    env.command("volume", 1);
    assert.deepEqual(env.calls, []);
  });

  it("動画ページ以外では無視する", () => {
    const env = load();
    env.run();
    env.location.pathname = "/results";
    env.command("volume", 1);
    assert.deepEqual(env.calls, []);
  });

  it("設定を受ける前の命令は無視する", () => {
    const env = load();
    env.mountPage();
    env.start();
    env.command("volume", 1);
    assert.deepEqual(env.calls, []);
  });

  it("選択欄を操作すると、その選択肢の index で命令が実行される", () => {
    const env = load();
    env.run();
    const select = env.select("volume");
    select.value = "4";
    select.dispatch("change");
    assert.deepEqual(env.calls, [["setVolume", 100], ["unMute"]]);
  });
});

describe("updateSelection（選択欄の現在値）", () => {
  it("現在値が候補にあれば、その選択肢を選ぶ", () => {
    const env = load();
    env.run();
    assert.deepEqual([env.select("quality").value, env.select("volume").value, env.select("rate").value], ["1", "2", "2"]);
  });

  it("候補にない現在値は、無効な「現在値」の選択肢として表示し、候補へ戻れば外す", () => {
    const env = load();
    env.api.getVolume = () => 33;
    env.run();
    const select = env.select("volume");
    const shown = [select.value, select.options.at(-1).textContent, select.options.at(-1).disabled, select.title];
    env.api.getVolume = () => 50;
    env.tick();
    assert.deepEqual([shown, select.options.length], [["current", "33%", true, "VolumeL: 33%"], 5]);
  });

  it("ミュート中の音量は 0 として扱う", () => {
    const env = load();
    env.api.isMuted = () => true;
    env.run();
    assert.equal(env.select("volume").value, "0");
  });

  it("音量を取得できないときは「—」を表示する", () => {
    const env = load();
    env.api.getVolume = () => undefined;
    env.run();
    assert.equal(env.select("volume").options.at(-1).textContent, "—");
  });

  it("速度が候補外（1.1）なら、候補外の値をそのまま表示する", () => {
    const env = load();
    env.run();
    env.video.playbackRate = 1.1;
    env.tick();
    assert.equal(env.select("rate").options.at(-1).textContent, "1.1x");
  });

  it("画質は、利用できない候補を無効にする", () => {
    const env = load();
    env.run();
    const disabled = env.select("quality").options.filter((o) => o.disabled).map((o) => o.textContent);
    assert.deepEqual(disabled, ["360p", "240p", "144p", "1440p", "2160p"]);
  });

  it("auto を選択中で実際の画質が別のとき、auto の表示に実際の画質を添える", () => {
    const env = load();
    env.api.getPreferredQuality = () => "auto";
    env.run();
    assert.deepEqual([env.optionTexts("quality")[7], env.select("quality").value], ["AutoL (720p)", "8"]);
  });

  it("画質が auto のときは、現在値をラベルの auto で表示する", () => {
    const env = load();
    env.api.getPlaybackQuality = () => "auto";
    env.api.getPreferredQuality = () => "tiny";
    env.run();
    assert.equal(env.select("quality").title, "QualityL: AutoL");
  });

  it("未知の画質は「—」を表示する", () => {
    const env = load();
    env.api.getPreferredQuality = () => "weird";
    env.api.getPlaybackQuality = () => "weird";
    env.run();
    assert.equal(env.select("quality").options.at(-1).textContent, "—");
  });
});

describe("liveTick（ライブ配信の指標と追従）", () => {
  const live = (env, options) => {
    const { stats, progress } = liveApi(options);
    env.api.getStatsForNerds = () => stats;
    env.api.getProgressState = () => progress;
    env.api.getVideoStats = () => ({ segduration: "2" });
  };
  const texts = (env) => ["showPlaybackRate", "showLatency", "showHealth", "showEstimation", "showCurrent"]
    .map((key) => { const b = env.button(key); return b.hidden ? null : b.textContent; });

  it("ライブでなければ、指標をすべて隠す", () => {
    const env = load();
    env.run();
    assert.deepEqual(texts(env), [null, null, null, null, null]);
  });

  it("ライブ配信で最新位置なら、速度・遅延・バッファ・現在位置を表示し、推定は出さない", () => {
    const env = load();
    live(env, { atHead: true });
    env.run();
    assert.deepEqual(texts(env), ["1.00x", "2.50s", "4.00s", null, "1:40"]);
  });

  it("最新位置にいないときは遅延を (DVR) と表示し、現在位置と末尾を並べ、到達時刻を推定する", () => {
    const env = load();
    live(env, { atHead: false, current: 3700, end: 3790 });
    env.video.playbackRate = 1.5;
    env.run();
    assert.deepEqual([env.button("showLatency").textContent, env.button("showCurrent").textContent, env.button("showEstimation").textContent],
      ["(DVR)", "1:01:40 / 1:03:10", "(t180)"]);
  });

  it("遅延が数値でなければ、最新位置でも遅延は空にして隠す", () => {
    const env = load();
    live(env, { latency: "n/a" });
    env.run();
    assert.equal(env.button("showLatency").hidden, true);
  });

  const hiddenAfter = (change) => {
    const env = load();
    live(env, {});
    env.run();
    change(env);
    env.tick();
    return env.button("showCurrent").hidden;
  };

  it("一時停止中は、再生中とみなさず指標を隠す", () => {
    assert.equal(hiddenAfter((env) => { env.video.paused = true; }), true);
  });

  it("終了後は、再生中とみなさず指標を隠す", () => {
    assert.equal(hiddenAfter((env) => { env.video.ended = true; }), true);
  });

  it("再生状態 2 は、再生中とみなさず指標を隠す", () => {
    assert.equal(hiddenAfter((env) => { env.api.getPlayerState = () => 2; }), true);
  });

  it("広告中は、再生中とみなさず指標を隠す", () => {
    assert.equal(hiddenAfter((env) => { env.player.classList.add("ad-showing"); }), true);
  });

  it("liveLatency が OFF なら、ライブでも指標を出さない", () => {
    const env = load();
    live(env, {});
    env.run(withSettings((m) => { m.features.liveLatency = false; }));
    assert.equal(env.controls().querySelector(".__cpa-ypc-live"), null);
  });

  it("再生位置・末尾が数値でなければ、ライブとはみなさない", () => {
    const env = load();
    live(env, { current: Number.NaN });
    env.run();
    assert.equal(env.button("showCurrent").hidden, true);
  });

  it("最新位置にいない間は、設定した速度へ上げて指標を強調し、追いついたら元の速度へ戻す", () => {
    const env = load();
    live(env, { atHead: false, current: 90, end: 100 });
    env.run();
    const rate = env.video.playbackRate;
    const highlighted = env.button("showPlaybackRate").classList.contains("__cpa-ypc-active");
    live(env, { atHead: true });
    env.tick();
    assert.deepEqual([rate, highlighted, env.video.playbackRate], [1.1, true, 1]);
  });

  it("追従が OFF なら、速度を変えない", () => {
    const env = load();
    live(env, { atHead: false, current: 90, end: 100 });
    env.run(withSettings((m) => { m.settings.latency.enabled = false; }));
    assert.equal(env.video.playbackRate, 1);
  });

  it("スムーズ追従では、バッファが閾値以上のときだけ速度を上げる", () => {
    const env = load();
    live(env, { atHead: true, health: "2.00" });
    env.run(withSettings((m) => { m.settings.latency.smooth = true; }));
    const below = env.video.playbackRate;
    live(env, { atHead: true, health: "3.00" });
    env.tick();
    assert.deepEqual([below, env.video.playbackRate], [1, 1.1]);
  });

  it("閾値の自動調整は、セグメント長の 2 倍を使い、取得できなければ遅延クラスで決める", () => {
    const env = load();
    live(env, { atHead: true, health: "3.90" });
    env.run(withSettings((m) => { m.settings.latency.smooth = true; m.settings.latency.smoothAuto = true; }));
    const belowSegment = env.video.playbackRate;
    live(env, { atHead: true, health: "4.00" });
    env.tick();
    assert.deepEqual([belowSegment, env.video.playbackRate], [1, 1.1]);
  });

  const fallbackCases = [
    ["ULTRA_LOW", "2.00", "1.90"],
    ["LOW", "4.00", "3.90"],
    ["NORMAL", "10.00", "9.90"],
  ];
  for (const [latencyClass, atThreshold, below] of fallbackCases) {
    it(`セグメント長が無いときの自動閾値（遅延クラス ${latencyClass}）は ${atThreshold}s`, () => {
      const env = load();
      live(env, { health: below });
      env.api.getVideoStats = () => ({});
      env.api.getPlayerResponse = () => ({ videoDetails: { latencyClass: `LATENCY_${latencyClass === "NORMAL" ? "NORMAL" : latencyClass}` } });
      env.run(withSettings((m) => { m.settings.latency.smooth = true; m.settings.latency.smoothAuto = true; }));
      const lower = env.video.playbackRate;
      live(env, { health: atThreshold });
      env.api.getVideoStats = () => ({});
      env.tick();
      assert.deepEqual([lower, env.video.playbackRate], [1, 1.1]);
    });
  }

  it("利用者が速度を変えたら、その後は自動で上書きしない", () => {
    const env = load();
    live(env, { atHead: false, current: 90, end: 100 });
    env.run();
    env.video.playbackRate = 1.5;
    env.tick();
    assert.equal(env.video.playbackRate, 1.5);
  });

  it("標準 UI で同じ値を選び直したとき（API 側だけ変わる）も、手動変更とみなす", () => {
    const env = load();
    live(env, { atHead: false, current: 90, end: 100 });
    env.run();
    env.api.getPlaybackRate = () => 1.25;
    env.tick();
    assert.equal(env.video.playbackRate, 1.1);
  });

  it("手動で 1 倍以外にした速度は、自動追従を始めない", () => {
    const env = load();
    live(env, { atHead: false, current: 90, end: 100 });
    env.video.playbackRate = 1.25;
    env.run();
    assert.equal(env.video.playbackRate, 1.25);
  });

  it("遅れが閾値以上なら最新位置へ飛ぶが、5 秒以内は繰り返さない", () => {
    const env = load();
    live(env, { atHead: false, current: 80, end: 100 });
    env.run(withSettings((m) => { m.settings.latency.skip = true; }));
    const first = env.calls.length;
    env.advance(4000);
    env.tick();
    const throttled = env.calls.length;
    env.advance(1500);
    env.tick();
    assert.deepEqual([first, throttled, env.calls.length, env.calls.slice(0, 2)], [2, 2, 4, [["seekToLiveHead"], ["playVideo"]]]);
  });

  it("遅れが閾値未満なら飛ばない", () => {
    const env = load();
    live(env, { atHead: false, current: 95, end: 100 });
    env.run(withSettings((m) => { m.settings.latency.skip = true; }));
    assert.deepEqual(env.calls, []);
  });

  it("末尾が 20 回続けて変わらないときは、再生速度ぶんで到達時刻を推定する", () => {
    const env = load();
    live(env, { atHead: false, current: 90, end: 100 });
    env.run();
    const first = env.button("showEstimation").textContent;
    for (let i = 0; i < 19; i++) env.tick();
    assert.deepEqual([first, env.button("showEstimation").textContent], ["(t100)", "(t9)"]);
  });
});

describe("copyTimestamp（現在位置のコピー）", () => {
  const liveWithClipboard = (env, current = 125.9) => {
    const { stats, progress } = liveApi({ current, end: current });
    env.api.getStatsForNerds = () => stats;
    env.api.getProgressState = () => progress;
  };

  it("現在位置のボタンを押すと、秒単位の URL をクリップボードへ書く", () => {
    const env = load();
    liveWithClipboard(env);
    env.run();
    env.button("showCurrent").dispatch("click", { preventDefault() {}, stopPropagation() {} });
    assert.deepEqual(env.clipboard, [`https://www.youtube.com/watch?v=${VIDEO_ID}&t=125s`]);
  });

  it("コピーが成功したら 4 秒間、ボタンに copied のラベルを表示する", async () => {
    const env = load();
    liveWithClipboard(env);
    env.run();
    env.button("showCurrent").dispatch("click", { preventDefault() {}, stopPropagation() {} });
    await Promise.resolve();
    await Promise.resolve();
    env.tick();
    const during = env.button("showCurrent").textContent;
    env.advance(4001);
    env.tick();
    assert.deepEqual([during, env.button("showCurrent").textContent], ["CopiedL", "2:05"]);
  });

  it("動画 ID が 11 文字の形式でなければコピーしない", () => {
    const env = load();
    env.api.getVideoData = () => ({ video_id: "short" });
    liveWithClipboard(env);
    env.run();
    env.button("showCurrent").dispatch("click", { preventDefault() {}, stopPropagation() {} });
    assert.deepEqual(env.clipboard, []);
  });

  it("再生位置が負ならコピーしない", () => {
    const env = load();
    liveWithClipboard(env, -1);
    env.run();
    env.api.getProgressState = () => ({ current: -1, seekableEnd: 10, isAtLiveHead: true });
    env.button("showCurrent").dispatch("click", { preventDefault() {}, stopPropagation() {} });
    assert.deepEqual(env.clipboard, []);
  });

  for (const [name, progress] of [["NaN", { current: NaN }], ["Infinity", { current: Infinity }], ["文字列", { current: "5" }], ["未取得（undefined）", undefined]]) {
    it(`再生位置が ${name} ならコピーしない`, () => {
      const env = load();
      liveWithClipboard(env);
      env.run();
      env.api.getProgressState = () => progress;
      env.button("showCurrent").dispatch("click", { preventDefault() {}, stopPropagation() {} });
      assert.deepEqual(env.clipboard, []);
    });
  }

  it("再生位置が 0 ちょうどならコピーする", () => {
    const env = load();
    liveWithClipboard(env);
    env.run();
    env.api.getProgressState = () => ({ current: 0, seekableEnd: 10, isAtLiveHead: true });
    env.button("showCurrent").dispatch("click", { preventDefault() {}, stopPropagation() {} });
    assert.deepEqual(env.clipboard, [`https://www.youtube.com/watch?v=${VIDEO_ID}&t=0s`]);
  });

  it("クリップボードが拒否される環境でも、例外にしない", () => {
    const env = load();
    liveWithClipboard(env);
    env.run();
    env.failClipboard = true;
    assert.doesNotThrow(() => env.button("showCurrent").dispatch("click", { preventDefault() {}, stopPropagation() {} }));
  });

  it("クリップボード API が無い環境でも、例外にしない", () => {
    const env = load();
    liveWithClipboard(env);
    env.run();
    env.noClipboard = true;
    assert.doesNotThrow(() => env.button("showCurrent").dispatch("click", { preventDefault() {}, stopPropagation() {} }));
  });
});
