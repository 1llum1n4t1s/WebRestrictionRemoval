"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { Actions, StorageKeys: K, VideoGamma, VideoRotate } = require("./_load-actions");

const scripts = ["crop-core.js", "overlay-chip.js", "video-adjust-core.js", "video-adjust-overlay.js"]
  .map((name) => new vm.Script(fs.readFileSync(path.join(__dirname, "../src/content", name), "utf8")));
const settle = () => new Promise((resolve) => setImmediate(resolve));

const makeElement = (tagName = "div") => {
  const el = { tagName: tagName.toUpperCase(), children: [], listeners: {}, styles: new Map(), textContent: "", parentNode: null,
    style: { setProperty: (k, v) => el.styles.set(k, v) },
    append(...nodes) { for (const node of nodes) { node.parentNode = el; el.children.push(node); } },
    remove() { if (el.parentNode) el.parentNode.children = el.parentNode.children.filter((c) => c !== el); el.parentNode = null; },
    setAttribute() {}, blur() {},
    addEventListener: (type, fn) => { el.listeners[type] = fn; },
    attachShadow: () => { el.shadow = makeElement("shadow"); return el.shadow; },
    click: () => el.listeners.click({ isTrusted: true, preventDefault() {}, stopPropagation() {} }) };
  return el;
};
const makeVideo = ({ width = 640, height = 360, layout = null, within = [], overlay = false } = {}) => ({
  tagName: "VIDEO", hasAttribute: () => false,
  closest: (selector) => (within.some((name) => selector.includes(name)) ? { querySelector: () => (overlay ? {} : null) } : null),
  getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: height, width, height }),
  offsetParent: layout && { clientLeft: 0, clientTop: 0, scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 0, top: 0 }) },
  offsetLeft: 0, offsetTop: 0, offsetWidth: layout?.width, offsetHeight: layout?.height,
});

const fixture = async ({ stored = {}, videos = [makeVideo()], hostname = "example.com", pathname = "/", top = true, angle = 0, modals = [] } = {}) => {
  const root = makeElement("html");
  const docListeners = {}, winListeners = {}, changed = [], rotated = [], timers = [];
  const document = { documentElement: root, body: {}, fullscreenElement: null, getElementsByTagName: () => videos, createElement: makeElement,
    querySelectorAll: (selector) => (selector === ":modal" ? modals : []), elementFromPoint: () => null,
    addEventListener: (type, fn) => { docListeners[type] = fn; }, removeEventListener: (type) => { delete docListeners[type]; } };
  const previews = [];
  const window = { innerWidth: 1280, innerHeight: 720, addEventListener: (type, fn) => { winListeners[type] = fn; }, removeEventListener() {},
    __cpaVideoGamma: { preview: (value) => previews.push(value) },
    __cpaVideoRotate: { rotate: (...args) => rotated.push(args), angle: () => angle } };
  window.top = top ? window : {};
  const context = vm.createContext({ window, document, Actions, StorageKeys: K, VideoGamma, VideoRotate, location: { hostname, pathname },
    chrome: { runtime: { id: "extension", sendMessage: async () => ({ ok: true }) }, i18n: { getMessage: () => "" },
      storage: { local: { get: async () => stored }, onChanged: { addListener: (fn) => changed.push(fn) } } },
    getComputedStyle: () => ({ position: "static" }), requestAnimationFrame: (fn) => fn(), setTimeout: (fn) => timers.push(fn), clearTimeout() {} });
  for (const script of scripts) script.runInContext(context);
  await settle();
  const chip = () => root.children[0]?.shadow.children[0];
  return { root, document, chip, docListeners, winListeners, rotated, videos, previews,
    hover: (x = 100, y = 100) => docListeners.pointermove?.({ clientX: x, clientY: y }),
    timeout: () => timers.at(-1)(),
    shown: () => (chip()?.styles.get("display") === "flex" ? chip().children.map((group) => group.styles.get("display")) : null),
    stored,
    pageshow: async (persisted = true) => { winListeners.pageshow?.({ persisted }); await settle(); },
    change: (key, newValue) => changed.forEach((fn) => fn({ [key]: { newValue } }, "local")) };
};
const GAMMA = { [K.VIDEO_GAMMA_ENABLED]: true };
const ROTATE = { [K.VIDEO_ROTATE_ENABLED]: true };

describe("チップを出す条件", () => {
  for (const [title, options, expected] of [
    ["どちらも OFF なら出さない", {}, null],
    ["ガンマだけ ON", { stored: GAMMA }, ["flex", "none"]],
    ["回転だけ ON", { stored: ROTATE }, ["none", "flex"]],
    ["モーダルの背後の動画には出さない", { stored: ROTATE, modals: [{ contains: () => false }] }, null],
    ["小さい動画には出さない",{ stored: ROTATE, videos: [makeVideo({ width: 200, height: 110 })] }, null],
    ["YouTube の動画ページは共通オーバーレイに任せる", { stored: ROTATE, hostname: "www.youtube.com", pathname: "/watch", videos: [makeVideo({ within: [".html5-video-player"], overlay: true })] }, null],
    ["YouTube のサムネイルのプレビューには出さない", { stored: ROTATE, hostname: "www.youtube.com", videos: [makeVideo({ within: ["ytd-video-preview"] })] }, null],
    ["YouTube でオーバーレイが出ないページ（ミニプレーヤーなど）には出す", { stored: ROTATE, hostname: "www.youtube.com", videos: [makeVideo({ within: [".html5-video-player"] })] }, ["none", "flex"]],
    ["YouTube のショートには出す", { stored: ROTATE, hostname: "www.youtube.com", pathname: "/shorts/abc" }, ["none", "flex"]],
    ["YouTube の埋め込みプレーヤーには出す", { stored: ROTATE, hostname: "www.youtube.com", pathname: "/embed/abc", top: false }, ["none", "flex"]],
    ["回転で見かけの幅が狭くなった動画にも、変形前の枠で出す",
      { stored: ROTATE, angle: 90, videos: [makeVideo({ width: 200, height: 360, layout: { width: 640, height: 360 } })] }, ["none", "flex"]],
  ]) {
    it(title, async () => {
      const f = await fixture(options);
      f.hover();
      assert.deepEqual(f.shown(), expected);
    });
  }

  it("設定を OFF にするとチップと監視を撤去する", async () => {
    const f = await fixture({ stored: ROTATE });
    f.hover();
    f.change(K.VIDEO_ROTATE_ENABLED, false);
    assert.deepEqual([f.root.children.length, f.docListeners.pointermove], [0, undefined]);
  });
});

describe("置く段", () => {
  for (const [title, options, top] of [
    ["他のチップが無ければ 1 段目", {}, "8px"],
    ["ゲーム画面拡大が ON なら 2 段目", { stored: { ...GAMMA, [K.VIDEO_CROP_ENABLED]: true } }, "48px"],
    ["再生速度・PiP が ON なら 2 段目", { stored: { ...GAMMA, [K.VIDEO_TOOLS_ENABLED]: true } }, "48px"],
    ["狭い動画では再生速度が 1 段下がるので 3 段目", { stored: { ...GAMMA, [K.VIDEO_TOOLS_ENABLED]: true }, videos: [makeVideo({ width: 405, height: 230 })] }, "84px"],
    ["ショートは YouTube の操作の下", { stored: GAMMA, hostname: "www.youtube.com", pathname: "/shorts/abc" }, "72px"],
  ]) {
    it(title, async () => {
      const f = await fixture({ stored: GAMMA, ...options });
      f.hover();
      assert.equal(f.chip().styles.get("top"), top);
    });
  }
});

describe("操作", () => {
  it("回転はポインターを置いた動画だけを対象にする", async () => {
    const f = await fixture({ stored: ROTATE });
    f.hover();
    for (const button of f.chip().children[1].children.slice(1)) button.click();
    assert.deepEqual(f.rotated, ["left", "right", "reset"].map((op) => [op, f.videos[0]]));
  });

  it("止まっていると消えるが、スライダーを動かしている間は消えない", async () => {
    const f = await fixture({ stored: GAMMA });
    f.hover();
    const slider = f.chip().children[0].children[1];
    slider.listeners.pointerdown({});
    f.timeout();
    assert.deepEqual(f.shown(), ["flex", "none"]);
    slider.listeners.pointerup({});
    f.timeout();
    assert.equal(f.shown(), null);
  });

  it("動画の外へ動かすとすぐ消えるが、スライダーを動かしている間は消えない", async () => {
    const f = await fixture({ stored: GAMMA });
    f.hover();
    const slider = f.chip().children[0].children[1];
    slider.listeners.pointerdown({});
    f.hover(900, 100);
    assert.deepEqual(f.shown(), ["flex", "none"]);
    slider.listeners.pointerup({});
    f.hover(900, 100);
    assert.equal(f.shown(), null);
  });

  it("全画面の切り替えで置き場所が変わったら、離れた通知が無くても消える", async () => {
    const f = await fixture({ stored: ROTATE });
    f.hover();
    const chip = f.chip();
    chip.listeners.pointerenter();
    f.document.fullscreenElement = makeElement("div");
    f.docListeners.fullscreenchange();
    f.hover();
    f.timeout();
    assert.equal(chip.styles.get("display"), "none");
  });

  it("ドラッグ中に置き場所が変わったら、チップを作り直して保存済みの値へ戻す", async () => {
    const f = await fixture({ stored: { ...GAMMA, [K.VIDEO_GAMMA_VALUE]: 0.5 } });
    f.hover();
    const slider = f.chip().children[0].children[1];
    slider.listeners.pointerdown({});
    f.document.fullscreenElement = makeElement("div");
    f.docListeners.fullscreenchange();
    assert.deepEqual([f.document.fullscreenElement.children.length, f.previews], [0, [0.5]]);
    f.hover();
    assert.equal(f.document.fullscreenElement.children.length, 1);
    assert.notEqual(f.document.fullscreenElement.children[0].shadow.children[0].children[0].children[1], slider);
  });

  it("スクロールで消えるが、スライダーを動かしている間は消えない", async () => {
    const f = await fixture({ stored: GAMMA });
    f.hover();
    const slider = f.chip().children[0].children[1];
    slider.listeners.pointerdown({});
    f.winListeners.scroll();
    assert.deepEqual(f.shown(), ["flex", "none"]);
    slider.listeners.lostpointercapture({});
    f.winListeners.scroll();
    assert.equal(f.shown(), null);
  });
});

describe("bfcache からの復帰", () => {
  it("通知を受けた後でも設定を読み直し、OFF になっていれば撤去する", async () => {
    const f = await fixture({ stored: { ...ROTATE } });
    f.hover();
    f.change(K.VIDEO_ROTATE_ENABLED, true);
    f.stored[K.VIDEO_ROTATE_ENABLED] = false;
    await f.pageshow(false);
    assert.equal(f.root.children.length, 1);
    await f.pageshow();
    assert.deepEqual([f.root.children.length, f.docListeners.pointermove], [0, undefined]);
  });
});
