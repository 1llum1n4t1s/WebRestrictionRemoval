"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { FakeElement, createDocument } = require("./_fake-dom");

const source = fs.readFileSync(path.join(__dirname, "../src/content/overlay-chip.js"), "utf8");
const load = () => {
  const document = createDocument();
  document.fullscreenElement = null;
  document.createElement = (tag) => {
    const el = new FakeElement(tag);
    el.attachShadow = ({ mode }) => { el.shadowMode = mode; el.shadow = new FakeElement("shadow"); return el.shadow; };
    return el;
  };
  const context = vm.createContext({ document });
  vm.runInContext(source, context);
  return { document, context, Chip: context.__cpaOverlayChip };
};
/** イベントを送り、呼ばれたメソッドの名前を返す。 */
const fire = (element, type) => {
  const calls = [];
  element.dispatch(type, { preventDefault: () => calls.push("preventDefault"), stopPropagation: () => calls.push("stopPropagation") });
  return calls;
};
const noop = { onEnter() {}, onLeave() {} };

describe("入れ直し前の host", () => {
  it("作る host に識別属性を付け、読み込み時に旧 host を文書全体から外す", () => {
    const { document, Chip } = load();
    const { host } = Chip.createChip({}, noop);
    assert.equal(host.hasAttribute("data-cpa-overlay-chip"), true);
    const parent = new FakeElement("div");
    document.body.append(parent);
    parent.append(host);
    vm.runInContext(source, vm.createContext({ document }));
    assert.deepEqual(parent.children, []);
  });
});

describe("ダイアログの背後の動画の判定", () => {
  const video = { contains: (node) => node === video };
  const box = { left: 100, top: 100, width: 640, height: 360 };
  /** nodes を子孫に持つ要素。rect は矩形、hit は elementFromPoint の結果にする場合の最寄りのダイアログ。 */
  const element = (nodes = [], rect = box) => {
    const el = { contains: (node) => node === el || nodes.includes(node), getBoundingClientRect: () => rect };
    return el;
  };
  const hitIn = (dialog) => {
    const hit = { closest: () => dialog };
    return hit;
  };
  const behind = ({ modals = [], hit = null } = {}) => {
    const { document, Chip } = load();
    document.querySelectorAll = (selector) => (selector === ":modal" ? modals : []);
    document.elementFromPoint = () => hit;
    return Chip.isBehindDialog(video, box, 200, 200);
  };

  it("モーダルもダイアログも無ければ背後ではない", () => assert.equal(behind(), false));
  it("動画を含まないモーダルがあれば背後", () => assert.equal(behind({ modals: [element()] }), true));
  it("動画を含むモーダルの中は背後ではない", () => assert.equal(behind({ modals: [element([video])] }), false));
  it("動画自身が全画面（:modal）なら背後ではない", () => assert.equal(behind({ modals: [video] }), false));
  it("動画を含まないモーダルが後ろに控えていても、ポインターの下が別なら背後ではない", () => {
    assert.equal(behind({ modals: [element(), element([video])], hit: hitIn(null) }), false);
  });
  it("全画面の上に開いたモーダルがポインターの下にあれば背後", () => {
    const hit = hitIn(null);
    assert.equal(behind({ modals: [element([video]), element([hit])], hit }), true);
  });
  it("動画からはみ出すダイアログの下なら背後", () => {
    const dialog = element([], { left: 0, top: 0, width: 1280, height: 720 });
    assert.equal(behind({ hit: hitIn(dialog) }), true);
  });
  it("動画の枠に収まるダイアログ（プレーヤーの表示）は背後にしない", () => {
    const dialog = element([], { left: 100, top: 400, width: 640, height: 60 });
    assert.equal(behind({ hit: hitIn(dialog) }), false);
  });
  it("動画を含むダイアログの中は背後ではない", () => {
    const dialog = element([video], { left: 0, top: 0, width: 1280, height: 720 });
    assert.equal(behind({ hit: hitIn(dialog) }), false);
  });
});

describe("ポインターの下の見えている動画", () => {
  const videoBox = () => ({ left: 300, top: 0, width: 400, height: 300 });
  const setup = ({ frame = {}, middle = {}, video: videoStyle = {}, visible = true, fullscreen = false } = {}) => {
    const { document, context, Chip } = load();
    const base = { display: "block", position: "static", overflowX: "visible", overflowY: "visible", contain: "none", willChange: "auto", transform: "none" };
    const make = (style, parentElement) => ({ style: { ...base, ...style }, parentElement, matches: () => false,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }) });
    const outer = make({ overflowX: "hidden", overflowY: "hidden", ...frame }, document.body);
    const video = Object.assign(make(videoStyle, make(middle, outer)), { checkVisibility: () => visible });
    context.getComputedStyle = (el) => el.style;
    document.getElementsByTagName = () => [video];
    document.querySelectorAll = () => [];
    document.elementFromPoint = () => null;
    if (fullscreen) document.fullscreenElement = video;
    return { Chip, video, at: (x) => Chip.videoAt(x, 100, videoBox) === video };
  };

  for (const [title, options, x, expected] of [
    ["枠の中に見えている部分では選ぶ", {}, 350, true],
    ["枠に切り取られた部分では選ばない", {}, 500, false],
    ["切り取らない枠なら、はみ出した部分でも選ぶ", { frame: { overflowX: "visible", overflowY: "visible" } }, 500, true],
    ["縦だけ切り取る枠なら、横へはみ出した部分でも選ぶ", { frame: { overflowX: "visible", overflowY: "clip" } }, 500, true],
    ["位置の基準でない枠は、absolute の動画を切り取らない", { video: { position: "absolute" } }, 500, true],
    ["位置の基準の枠は、absolute の動画を切り取る", { video: { position: "absolute" }, frame: { position: "relative" } }, 500, false],
    ["fixed の動画は枠に切り取られない", { video: { position: "fixed" }, frame: { position: "relative" } }, 500, true],
    ["transform のある枠は fixed の動画も切り取る", { video: { position: "fixed" }, frame: { transform: "matrix(1, 0, 0, 1, 0, 0)" } }, 500, false],
    ["fixed の親の中の動画は、その外の枠に切り取られない", { middle: { position: "fixed" } }, 500, true],
    ["全画面の動画は枠に切り取られない", { fullscreen: true }, 500, true],
    ["非表示の動画は選ばない", { visible: false }, 350, false],
  ]) {
    it(title, () => assert.equal(setup(options).at(x), expected));
  }

  it("チップの基準は見えている部分にし、見えていなければ元の枠にする", () => {
    const widths = [true, false].map((visible) => {
      const { Chip, video } = setup({ visible });
      return Chip.placementBox(video, videoBox).width;
    });
    assert.deepEqual(widths, [100, 400]);
  });
});

describe("チップを出す大きさ", () => {
  const isLargeEnough = (width, height, closest) => load().Chip.isLargeEnough({ closest }, { width, height });

  for (const [title, width, height, expected] of [
    ["サムネイルほどの横長には出さない", 360, 202, false],
    ["長い辺が足りなければ出さない", 399, 300, false],
    ["短い辺が足りなければ出さない", 500, 224, false],
    ["横長の下限には出す", 400, 225, true],
    ["縦長も同じ基準で出す", 225, 400, true],
  ]) {
    it(title, () => assert.equal(isLargeEnough(width, height), expected));
  }

  it("一覧のサムネイルの枠の中は、大きくても出さない", () => {
    assert.equal(isLargeEnough(640, 360, () => ({})), false);
  });
});

describe("操作チップの共有部品", () => {
  it("閉じたシャドウ DOM の中に、隠した状態で作る", () => {
    const { Chip } = load();
    const { host, shadow, chip } = Chip.createChip({ ...Chip.SURFACE, display: "flex" }, noop);
    assert.deepEqual([host.shadowMode, shadow.children[0] === chip, chip.style.getPropertyValue("display")], ["closed", true, "none"]);
  });

  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click", "dblclick", "keydown", "keyup", "contextmenu"]) {
    it(`${type} をページへ届かせない`, () => {
      const { Chip } = load();
      assert.deepEqual(fire(Chip.createChip({}, noop).chip, type), ["stopPropagation"]);
    });
  }

  it("ボタンはフォーカスを奪わず、クリックで操作だけを呼ぶ", () => {
    const { Chip } = load();
    let clicked = 0;
    const button = Chip.createButton(() => { clicked += 1; }, { padding: "0 10px" });
    assert.deepEqual([button.tabIndex, fire(button, "mousedown"), fire(button, "click"), clicked, button.style.getPropertyValue("padding")],
      [-1, ["preventDefault"], ["preventDefault", "stopPropagation"], 1, "0 10px"]);
  });

  for (const [tag, inside] of [["div", true], ["video", false], ["img", false]]) {
    it(`${tag} の全画面表示中は${inside ? "その中" : "ページの直下"}に置く`, () => {
      const { document, Chip } = load();
      const { host } = Chip.createChip({}, noop);
      document.fullscreenElement = new FakeElement(tag);
      Chip.mountHost(host);
      assert.equal(host.parentNode === (inside ? document.fullscreenElement : document.documentElement), true);
    });
  }

  it("二重に読み込まれても作り直さない", () => {
    const { context, Chip } = load();
    vm.runInContext(source, context);
    assert.equal(context.__cpaOverlayChip, Chip);
  });
});
