"use strict";
// video-tools.js（YouTube 以外の動画の再生速度・PiP チップの content script）を vm で動かし、
// 有効化の切り替え・速度の段階・PiP の出し分け・YouTube 本体の除外を確かめる。
// 判定: 残す。本番ソースを vm で動かす層でしか、メッセージの検証と撤去の完全さを証明できない。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { Actions, StorageKeys } = require("./_load-actions");

const script = new vm.Script(fs.readFileSync(path.join(__dirname, "../src/content/video-tools.js"), "utf8"));
const settle = () => new Promise((resolve) => setImmediate(resolve));

const makeElement = (tagName = "div") => {
  const el = { tagName: tagName.toUpperCase(), children: [], listeners: {}, styles: new Map(), attrs: new Map(), textContent: "", title: "", parentNode: null,
    style: { setProperty: (k, v) => el.styles.set(k, v) },
    append(...nodes) { for (const node of nodes) { node.parentNode = el; el.children.push(node); } },
    remove() { if (el.parentNode) el.parentNode.children = el.parentNode.children.filter((c) => c !== el); el.parentNode = null; },
    setAttribute: (k, v) => el.attrs.set(k, v),
    addEventListener: (type, fn) => { el.listeners[type] = fn; },
    attachShadow: () => { const root = makeElement("shadow"); el.shadow = root; return root; },
    click: () => el.listeners.click({ preventDefault() {}, stopPropagation() {} }) };
  return el;
};

const makeVideo = ({ rate = 1, pip = true, width = 640, height = 360 } = {}) => {
  const video = { tagName: "VIDEO", playbackRate: rate, pipCalls: 0, disablePictureInPicture: false,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: height, width, height }) };
  if (pip) video.requestPictureInPicture = async () => { video.pipCalls += 1; document_.pictureInPictureElement = video; };
  return video;
};
let document_;

const fixture = ({ stored = false, hostname = "example.com", top = true, videos = [] } = {}) => {
  let message;
  const docListeners = {};
  const root = makeElement("html");
  document_ = { documentElement: root, fullscreenElement: null, pictureInPictureElement: null, pictureInPictureEnabled: true,
    getElementsByTagName: () => videos, createElement: makeElement,
    addEventListener: (type, fn) => { docListeners[type] = fn; },
    removeEventListener: (type) => { delete docListeners[type]; },
    exitPictureInPicture: async () => { document_.pictureInPictureElement = null; } };
  const added = { onMessage: 0, onChanged: 0 };
  const chrome = { runtime: { id: "extension", onMessage: { addListener: (fn) => { message = fn; added.onMessage += 1; } } },
    storage: { local: { get: async () => ({ [StorageKeys.VIDEO_TOOLS_ENABLED]: stored }) }, onChanged: { addListener: () => { added.onChanged += 1; } } },
    i18n: { getMessage: () => "" } };
  const win = { innerWidth: 1280, innerHeight: 720, addEventListener() {}, removeEventListener() {} };
  win.top = top ? win : {};
  const context = vm.createContext({ window: win, document: document_, chrome, Actions, StorageKeys, location: { hostname },
    requestAnimationFrame: (fn) => fn(), setTimeout: () => 1, clearTimeout() {},
    SenderCheck: { isFromBackground: (sender) => sender?.fromBackground === true } });
  script.runInContext(context);
  const chipOf = () => root.children[0]?.shadow?.children[0];
  const button = (index) => chipOf().children[index];
  return {
    root, added, docListeners, chipOf, button,
    send(data, sender = { fromBackground: true }, action = Actions.APPLY_VIDEO_TOOLS_CS) { message({ action, data }, sender); },
    hover(x = 100, y = 100) { docListeners.pointermove({ clientX: x, clientY: y }); },
  };
};

describe("動画の再生速度・PiP（video-tools.js）", () => {
  it("設定が OFF のままなら、ポインターを置いてもチップを作らない", async () => {
    const video = makeVideo();
    const f = fixture({ stored: false, videos: [video] });
    await settle();
    assert.equal(f.docListeners.pointermove, undefined);
    assert.equal(f.root.children.length, 0);
  });

  it("保存された設定が ON なら、動画にポインターを置くとチップが出る", async () => {
    const f = fixture({ stored: true, videos: [makeVideo()] });
    await settle();
    f.hover();
    assert.equal(f.chipOf().styles.get("display"), "flex");
    assert.equal(f.button(1).textContent, "1x");
  });

  it("小さい動画には出さない", async () => {
    const f = fixture({ stored: true, videos: [makeVideo({ width: 200, height: 100 })] });
    await settle();
    f.hover(50, 50);
    assert.equal(f.root.children.length, 0);
  });

  it("＋で 1 段階上げ、−で 1 段階下げ、速度表示で 1 倍へ戻る", async () => {
    const video = makeVideo({ rate: 1 });
    const f = fixture({ stored: true, videos: [video] });
    await settle();
    f.hover();
    f.button(2).click();
    assert.equal(video.playbackRate, 1.25);
    assert.equal(f.button(1).textContent, "1.25x");
    f.button(0).click();
    f.button(0).click();
    assert.equal(video.playbackRate, 0.75);
    f.button(1).click();
    assert.equal(video.playbackRate, 1);
  });

  it("段階の間の速度からは近い段階へ寄せ、両端を超えない", async () => {
    const video = makeVideo({ rate: 1.1 });
    const f = fixture({ stored: true, videos: [video] });
    await settle();
    f.hover();
    f.button(2).click();
    assert.equal(video.playbackRate, 1.25);
    video.playbackRate = 1.1;
    f.button(0).click();
    assert.equal(video.playbackRate, 1);
    video.playbackRate = 4;
    f.button(2).click();
    assert.equal(video.playbackRate, 4);
    video.playbackRate = 0.25;
    f.button(0).click();
    assert.equal(video.playbackRate, 0.25);
    // 段階の外（他の拡張などが設定した値）では、逆向きに動かさない。
    video.playbackRate = 8;
    f.button(2).click();
    assert.equal(video.playbackRate, 8);
    video.playbackRate = 0.1;
    f.button(0).click();
    assert.equal(video.playbackRate, 0.1);
  });

  it("幅の狭い動画では、右上のゲーム画面拡大のチップと重ならないよう 1 段下げる", async () => {
    const wide = fixture({ stored: true, videos: [makeVideo({ width: 640 })] });
    await settle();
    wide.hover();
    assert.equal(wide.chipOf().styles.get("top"), "8px");
    const narrow = fixture({ stored: true, videos: [makeVideo({ width: 300, height: 200 })] });
    await settle();
    narrow.hover();
    assert.equal(narrow.chipOf().styles.get("top"), "44px");
  });

  it("ボタンはクリックでフォーカスを奪わない（サイトのキー操作を邪魔しない）", async () => {
    const f = fixture({ stored: true, videos: [makeVideo()] });
    await settle();
    f.hover();
    let prevented = false;
    f.button(2).listeners.mousedown({ preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(f.button(2).tabIndex, -1);
  });

  it("PiP ボタンで切り替え、対応していない動画ではボタンを隠す", async () => {
    const video = makeVideo();
    const f = fixture({ stored: true, videos: [video] });
    await settle();
    f.hover();
    assert.equal(f.button(3).styles.get("display"), "");
    f.button(3).click();
    await settle();
    assert.equal(video.pipCalls, 1);
    f.button(3).click();
    await settle();
    assert.equal(document_.pictureInPictureElement, null);

    const unsupported = fixture({ stored: true, videos: [makeVideo({ pip: false })] });
    await settle();
    unsupported.hover();
    assert.equal(unsupported.button(3).styles.get("display"), "none");
  });

  it("background の通知で ON/OFF でき、OFF でチップを撤去する", async () => {
    const f = fixture({ stored: false, videos: [makeVideo()] });
    await settle();
    f.send({ enabled: true });
    f.hover();
    assert.equal(f.root.children.length, 1);
    f.send({ enabled: false });
    assert.equal(f.root.children.length, 0);
    assert.equal(f.docListeners.pointermove, undefined);
  });

  it("background 以外の送信元・真偽値でない値・別の action は無視する", async () => {
    const f = fixture({ stored: false, videos: [makeVideo()] });
    await settle();
    f.send({ enabled: true }, { fromBackground: false });
    f.send({ enabled: "true" });
    f.send({ enabled: true }, { fromBackground: true }, Actions.APPLY_VIDEO_CROP_CS);
    assert.equal(f.docListeners.pointermove, undefined);
  });

  it("YouTube 本体の top frame では何も登録しない（埋め込みの iframe は対象）", async () => {
    const own = fixture({ stored: true, hostname: "www.youtube.com", top: true, videos: [makeVideo()] });
    await settle();
    assert.deepEqual(own.added, { onMessage: 0, onChanged: 0 });
    const embedded = fixture({ stored: true, hostname: "www.youtube.com", top: false, videos: [makeVideo()] });
    await settle();
    assert.equal(embedded.added.onMessage, 1);
  });
});
