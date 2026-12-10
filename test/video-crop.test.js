"use strict";
// video-crop.js（YouTube 以外の動画のゲーム画面拡大）を、本番ソースと共有部品 crop-core.js ごと vm で動かす。
// 範囲の計算・エディタの操作そのものは crop-core.test.js / youtube-game-crop-render.test.js が見る。
// ここでは、有効化の切り替え（保存値・通知・OFF→ON）、チップ、範囲の確定から映像への適用と復元、
// 黒帯除去・回転を外す目印、YouTube 本体の除外を確かめる。
// 判定: 全テスト「残す」（IIFE 内の関数で直接呼べない。シャドウ DOM・ストレージ・通知の接続は vm でしか証明できない）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { Actions, StorageKeys } = require("./_load-actions");
const { FakeElement, createDocument, createObserverClass } = require("./_fake-dom");

const source = fs.readFileSync(path.join(__dirname, "../src/content/video-crop.js"), "utf8");
const coreSource = fs.readFileSync(path.join(__dirname, "../src/content/crop-core.js"), "utf8");
const HOLD_ATTR = "data-cpa-game-crop";
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** 800x450 の動画（映像 1920x1080）を 1 本置いたページ。 */
const load = async ({ stored = false, hostname = "example.com", top = true } = {}) => {
  const document = createDocument();
  // シャドウ DOM は closed なので、テストが中身へ届くよう attachShadow を差し替える。
  const hosts = [];
  document.createElement = (tag) => {
    const el = new FakeElement(tag);
    el.attachShadow = () => { el.shadow = new FakeElement("shadow"); hosts.push(el); return el.shadow; };
    return el;
  };
  const resizeObservers = [];
  const frames = [];
  const holds = [];
  let message;
  const storageChanged = [];
  const video = new FakeElement("video");
  document.body.append(video);
  Object.assign(video, { offsetWidth: 800, offsetHeight: 450, videoWidth: 1920, videoHeight: 1080 });
  video.rect = { left: 0, top: 0, right: 800, bottom: 450, width: 800, height: 450 };
  video.dispatchEvent = (event) => { holds.push(video.hasAttribute(HOLD_ATTR)); return event && true; };
  const window = { innerWidth: 1280, innerHeight: 720, addEventListener() {}, removeEventListener() {} };
  window.top = top ? window : {};
  document.fullscreenElement = null;
  const chrome = { runtime: { id: "extension", onMessage: { addListener: (fn) => { message = fn; } } },
    storage: { local: { get: async () => ({ [StorageKeys.VIDEO_CROP_ENABLED]: stored }) }, onChanged: { addListener: (fn) => storageChanged.push(fn) } },
    i18n: { getMessage: () => "" } };
  const context = vm.createContext({ window, document, chrome, location: { hostname }, StorageKeys, Actions, Event,
    SenderCheck: { isFromBackground: (sender) => sender?.fromBackground === true },
    getComputedStyle: () => ({ objectFit: "contain" }),
    ResizeObserver: createObserverClass(resizeObservers),
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; }, cancelAnimationFrame() {},
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {} });
  vm.runInContext(coreSource, context);
  vm.runInContext(source, context);
  await settle();
  const env = { document, video, hosts, resizeObservers, holds, storageChanged,
    flush() { for (let i = 0; i < 10 && frames.length; i++) frames.splice(0).forEach((fn) => fn()); },
    send(data, sender = { fromBackground: true }, action = Actions.APPLY_VIDEO_CROP_CS) { message({ action, data }, sender); },
    hover(x = 100, y = 100) { document.dispatch("pointermove", { clientX: x, clientY: y }); env.flush(); },
    get chip() { return hosts[0]?.shadow.children[0]; },
    prop: (name) => [video.style.getPropertyValue(name), video.style.getPropertyPriority(name)],
    click(button) { button.dispatch("click", { preventDefault() {}, stopPropagation() {} }); },
    button: (index) => env.chip.children[index] };
  return env;
};

/** 範囲の指定を始め、ドラッグで囲んで「確定」する（x 200→600, y 112.5→337.5 は、動画の中央 1/2）。 */
const selectHalf = (env) => {
  env.hover();
  env.click(env.button(2));
  const frame = env.hosts[0].shadow.children.find((child) => child !== env.chip);
  const layer = frame.querySelector(".__cpa-gc-layer");
  const event = (x, y) => ({ clientX: x, clientY: y, button: 0, pointerId: 1, preventDefault() {}, stopPropagation() {} });
  layer.dispatch("pointerdown", event(200, 112.5));
  layer.dispatch("pointermove", event(600, 337.5));
  layer.dispatch("pointerup", event(600, 337.5));
  env.click(frame.querySelector(".__cpa-gc-confirm"));
  env.flush();
};

describe("起動条件", () => {
  it("YouTube 本体の top frame では何も始めない（専用の content script が担当する）", async () => {
    const env = await load({ stored: true, hostname: "www.youtube.com" });
    env.hover();
    assert.deepEqual([env.hosts.length, env.storageChanged.length], [0, 0]);
  });

  it("YouTube の埋め込み iframe では動く", async () => {
    const env = await load({ stored: true, hostname: "www.youtube.com", top: false });
    env.hover();
    assert.equal(env.hosts.length, 1);
  });

  it("設定が OFF のままなら、ポインターを置いてもチップを作らない", async () => {
    const env = await load({ stored: false });
    env.hover();
    assert.equal(env.hosts.length, 0);
  });
});

describe("有効化の切り替え", () => {
  it("保存された設定が ON なら、動画にポインターを置くとチップが出る", async () => {
    const env = await load({ stored: true });
    env.hover();
    assert.deepEqual([env.chip.style.getPropertyValue("display"), env.chip.style.getPropertyValue("right")], ["flex", "488px"]);
  });

  it("background の通知で ON/OFF でき、OFF でチップのホストを撤去する", async () => {
    const env = await load({ stored: false });
    env.send({ enabled: true });
    env.hover();
    assert.equal(env.hosts[0].isConnected, true);
    env.send({ enabled: false });
    assert.equal(env.hosts[0].isConnected, false);
  });

  it("background 以外の送信元・真偽値でない値・別の action は無視する", async () => {
    const env = await load({ stored: false });
    env.send({ enabled: true }, { fromBackground: false });
    env.send({ enabled: "true" });
    env.send({ enabled: true }, { fromBackground: true }, Actions.APPLY_VIDEO_TOOLS_CS);
    env.hover();
    assert.equal(env.hosts.length, 0);
  });
});

describe("範囲の確定から映像への適用", () => {
  const HALF_STYLE = [["0 0", "important"], ["2", "important"], ["-400px -225px", "important"]];
  const styleOf = (env) => [env.prop("transform-origin"), env.prop("scale"), env.prop("translate")];

  it("囲んで確定すると、映像へ拡大・移動を important で当て、黒帯除去・回転を外す目印を付ける", async () => {
    const env = await load({ stored: true });
    selectHalf(env);
    assert.deepEqual(styleOf(env), HALF_STYLE);
    assert.equal(env.video.hasAttribute(HOLD_ATTR), true);
  });

  it("元の inline 値は、削除したときに元へ戻る", async () => {
    const env = await load({ stored: true });
    env.video.style.setProperty("scale", "1.1", "");
    selectHalf(env);
    env.hover();
    env.click(env.button(3));
    assert.deepEqual([env.prop("scale"), env.prop("translate"), env.video.hasAttribute(HOLD_ATTR)], [["1.1", ""], ["", ""], false]);
  });

  it("OFF にすると映像を元に戻し、ON に戻すと保持している範囲を当て直して監視も張り直す", async () => {
    const env = await load({ stored: true });
    selectHalf(env);
    env.send({ enabled: false });
    assert.deepEqual([env.prop("scale"), env.video.hasAttribute(HOLD_ATTR)], [["", ""], false]);
    env.send({ enabled: true });
    assert.deepEqual(styleOf(env), HALF_STYLE);
    const observed = env.resizeObservers.at(-1);
    assert.equal(observed.connected && observed.targets.some((entry) => entry.target === env.video), true);
  });

  it("「拡大: OFF」にすると映像を戻し、範囲は残す", async () => {
    const env = await load({ stored: true });
    selectHalf(env);
    env.hover();
    env.click(env.button(1));
    assert.deepEqual([env.prop("scale"), env.button(1).getAttribute("aria-pressed")], [["", ""], "false"]);
  });
});
