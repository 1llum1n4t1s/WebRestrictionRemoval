"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { Actions, StorageKeys } = require("./_load-actions");

const script = new vm.Script(fs.readFileSync(path.join(__dirname, "../src/content/video-tools.js"), "utf8"));
const chipParts = new vm.Script(fs.readFileSync(path.join(__dirname, "../src/content/overlay-chip.js"), "utf8"));
const core = new vm.Script(fs.readFileSync(path.join(__dirname, "../src/content/crop-core.js"), "utf8"));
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
  const video = { tagName: "VIDEO", playbackRate: rate, pipCalls: 0, disablePictureInPicture: false, hasAttribute: () => false,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: height, width, height }) };
  if (pip) video.requestPictureInPicture = async () => { video.pipCalls += 1; document_.pictureInPictureElement = video; };
  return video;
};
let document_;

const fixture = ({ stored = false, hostname = "example.com", top = true, videos = [], angle = 0, modals = [] } = {}) => {
  const events = {};
  let timer = null;
  const values = { stored, fail: false };
  let message;
  const docListeners = {};
  const root = makeElement("html");
  document_ = { documentElement: root, fullscreenElement: null, pictureInPictureElement: null, pictureInPictureEnabled: true,
    getElementsByTagName: () => videos, createElement: makeElement,
    querySelectorAll: (selector) => (selector === ":modal" ? modals : []), elementFromPoint: () => null,
    addEventListener: (type, fn) => { docListeners[type] = fn; },
    removeEventListener: (type) => { delete docListeners[type]; },
    exitPictureInPicture: async () => { document_.pictureInPictureElement = null; } };
  const added = { onMessage: 0, onChanged: 0 };
  const chrome = { runtime: { id: "extension", onMessage: { addListener: (fn) => { message = fn; added.onMessage += 1; } } },
    storage: { local: { get: async () => { if (values.fail) throw new Error("storage down"); return { [StorageKeys.VIDEO_TOOLS_ENABLED]: values.stored }; } }, onChanged: { addListener: () => { added.onChanged += 1; } } },
    i18n: { getMessage: () => "" } };
  const win = { innerWidth: 1280, innerHeight: 720, addEventListener: (type, fn) => { events[type] = fn; }, removeEventListener() {},
    __cpaVideoRotate: { angle: () => angle } };
  win.top = top ? win : {};
  const context = vm.createContext({ window: win, document: document_, chrome, Actions, StorageKeys, location: { hostname },
    getComputedStyle: () => ({ position: "static" }),
    requestAnimationFrame: (fn) => fn(), setTimeout: (fn) => { timer = fn; return 1; }, clearTimeout: () => { timer = null; },
    SenderCheck: { isFromBackground: (sender) => sender?.fromBackground === true } });
  core.runInContext(context);
  chipParts.runInContext(context);
  script.runInContext(context);
  const chipOf = () => root.children[0]?.shadow?.children[0];
  const button = (index) => chipOf().children[index];
  return {
    values,
    /** 予約中の「チップを消す」タイマーを進める（予約が無ければ何も起きない）。 */
    elapse() { const fn = timer; timer = null; fn?.(); },
    async pageshow(persisted = true) { events.pageshow?.({ persisted }); await settle(); },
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

  it("チップの上でポインターを動かしている間は消えず、離れてから消える", async () => {
    const f = fixture({ stored: true, videos: [makeVideo()] });
    await settle();
    f.hover();
    f.chipOf().listeners.pointerenter();
    f.hover(20, 20);
    f.elapse();
    assert.equal(f.chipOf().styles.get("display"), "flex");
    f.chipOf().listeners.pointerleave();
    f.elapse();
    assert.equal(f.chipOf().styles.get("display"), "none");
    f.hover();
    assert.equal(f.chipOf().styles.get("display"), "flex");
  });

  for (const [title, type, event, expected] of [
    ["動画の外へ動かすと、時間を待たずに消える", "pointermove", { clientX: 900, clientY: 100 }, "none"],
    ["ページの外へ出ると、時間を待たずに消える", "pointerout", { clientX: 100, clientY: 0, relatedTarget: null, pointerType: "mouse" }, "none"],
    ["動画の外の iframe に入ると、時間を待たずに消える", "pointerout", { clientX: 900, clientY: 100, relatedTarget: { tagName: "IFRAME" }, pointerType: "mouse" }, "none"],
    ["動画の上の iframe に入っても消えない", "pointerout", { clientX: 100, clientY: 100, relatedTarget: { tagName: "IFRAME" }, pointerType: "mouse" }, "flex"],
    ["タッチの指を離しただけでは消えない", "pointerout", { clientX: 100, clientY: 100, relatedTarget: null, pointerType: "touch" }, "flex"],
  ]) {
    it(title, async () => {
      const f = fixture({ stored: true, videos: [makeVideo()] });
      await settle();
      f.hover();
      f.docListeners[type](event);
      assert.equal(f.chipOf().styles.get("display"), expected);
    });
  }

  it("全画面の切り替えで置き場所が変わったら、離れた通知が無くても消える", async () => {
    const f = fixture({ stored: true, videos: [makeVideo()] });
    await settle();
    f.hover();
    const chip = f.chipOf();
    chip.listeners.pointerenter();
    document_.fullscreenElement = makeElement("div");
    f.docListeners.fullscreenchange();
    assert.equal(chip.styles.get("display"), "flex");
    f.elapse();
    assert.equal(chip.styles.get("display"), "none");
  });

  it("モーダルの背後の動画は飛ばし、モーダル内の動画を対象にする", async () => {
    const behind = makeVideo({ width: 400, height: 240 });
    const inside = makeVideo();
    const f = fixture({ stored: true, videos: [behind, inside], modals: [{ contains: (node) => node === inside }] });
    await settle();
    f.hover();
    f.button(2).click();
    assert.deepEqual([behind.playbackRate, inside.playbackRate > 1], [1, true]);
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
    const narrow = fixture({ stored: true, videos: [makeVideo({ width: 405, height: 230 })] });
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

describe("video-tools.js: bfcache からの復帰", () => {
  it("通知を受けた後でも設定を読み直す。読み取りに失敗したら現状のまま", async () => {
    const f = fixture({ videos: [makeVideo()] });
    await settle();
    f.send({ enabled: true });
    f.values.fail = true;
    await f.pageshow();
    assert.notEqual(f.docListeners.pointermove, undefined);
    f.values.fail = false;
    await f.pageshow(false);
    assert.notEqual(f.docListeners.pointermove, undefined);
    await f.pageshow();
    assert.equal(f.docListeners.pointermove, undefined);
  });
});

describe("video-tools.js: 回転中の動画のチップ", () => {
  it("回した後の見かけの矩形ではなく、変形前の枠で判定して置く", async () => {
    const video = makeVideo();
    Object.assign(video, { hasAttribute: () => false, offsetLeft: 0, offsetTop: 0, offsetWidth: 640, offsetHeight: 360,
      offsetParent: { clientLeft: 0, clientTop: 0, scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 0, top: 0 }) },
      getBoundingClientRect: () => ({ left: 220, top: -80, right: 420, bottom: 440, width: 200, height: 520 }) });
    const f = fixture({ stored: true, videos: [video], angle: 90 });
    await settle();
    f.hover(100, 100);
    assert.deepEqual([f.chipOf()?.styles.get("left"), f.chipOf()?.styles.get("top")], ["8px", "8px"]);
  });
});
