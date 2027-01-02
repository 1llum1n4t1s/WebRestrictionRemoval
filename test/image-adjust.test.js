"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { Actions, StorageKeys: K, VideoGamma, VideoRotate } = require("./_load-actions");

const scripts = ["crop-core.js", "overlay-chip.js", "video-adjust-core.js", "image-adjust.js"]
  .map((name) => new vm.Script(fs.readFileSync(path.join(__dirname, "../src/content", name), "utf8")));
const settle = () => new Promise((resolve) => setImmediate(resolve));
const MARK = "data-cpa-image-gamma";
const GAMMA = { [K.IMAGE_GAMMA_ENABLED]: true, [K.IMAGE_GAMMA_VALUE]: 0.5 };
const ROTATE = { [K.IMAGE_ROTATE_ENABLED]: true };

const makeElement = (tag = "div", size = [0, 0]) => {
  const inline = new Map();
  const el = { tagName: tag.toUpperCase(), children: [], listeners: {}, attrs: new Map(), parentNode: null, isConnected: true, inline,
    offsetWidth: size[0], offsetHeight: size[1], naturalWidth: size[0], naturalHeight: size[1], previousElementSibling: null, offsetParent: null, offsetLeft: 0, offsetTop: 0,
    isContentEditable: false, querySelector: () => null, siteFilter: "none", animation: null,
    animate: (frames, options) => (el.animation = { id: options.id, filter: frames.filter[0], active: false, finish() { this.active = true; }, cancel() { this.active = false; },
      effect: { setKeyframes: (next) => { el.animation.filter = next.filter[0]; } } }), closest: () => null, checkVisibility: () => true, matches: () => false, hasAttribute: (k) => el.attrs.has(k), background: "rgba(0, 0, 0, 0)",
    style: { backgroundImage: "", setProperty: (k, v, p = "") => inline.set(k, [v, p]), removeProperty: (k) => inline.delete(k),
      getPropertyValue: (k) => inline.get(k)?.[0] ?? "", getPropertyPriority: (k) => inline.get(k)?.[1] ?? "" },
    append(...nodes) { for (const node of nodes) { node.parentNode = el; el.children.push(node); } },
    replaceChildren(...nodes) { el.children = []; el.append(...nodes); },
    remove() { if (el.parentNode) el.parentNode.children = el.parentNode.children.filter((c) => c !== el); el.parentNode = null; },
    setAttribute: (k, v) => el.attrs.set(k, v), removeAttribute: (k) => el.attrs.delete(k), blur() {},
    addEventListener: (type, fn) => { el.listeners[type] = fn; },
    attachShadow: () => { el.shadow = makeElement("shadow"); return el.shadow; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: el.offsetWidth, height: el.offsetHeight }) };
  return el;
};
const makeImage = (width = 600, height = 400, src = "https://e.test/a.png?size=1") => Object.assign(makeElement("img", [width, height]), { src });
const withBackdrop = (image) => {
  image.previousElementSibling = makeElement("div", [image.offsetWidth, image.offsetHeight]);
  image.previousElementSibling.style.backgroundImage = 'url("a.png")';
  return image;
};

/** 実際に見える filter。CSS の補正は、サイト自身の filter（none 以外）があると負ける。 */
const OWN = 'url("#__cpa-image-gamma")';
const shownFilter = (el) => (el.animation?.active ? el.animation.filter : el.siteFilter !== "none" || !el.attrs.has(MARK) ? el.siteFilter : OWN);

const load = async ({ stored = {}, images = [makeImage()], under = images, save = async () => ({ ok: true }), leftovers = null } = {}) => {
  const root = makeElement("html"), body = makeElement("body");
  if (leftovers) body.append(leftovers.svg);
  const docListeners = {}, winListeners = {}, changed = [], timers = new Map(), sent = [], sizeObservers = [];
  let message, timerId = 0, mutate = null, tick = null;
  const document = { documentElement: root, body, fullscreenElement: null, createElement: makeElement,
    getElementsByTagName: () => images, elementsFromPoint: () => under,
    getElementById: (id) => body.children.find((c) => c.id === id) ?? null,
    addEventListener: (type, fn) => { docListeners[type] = fn; }, removeEventListener: (type) => { delete docListeners[type]; } };
  if (leftovers) {
    document.getAnimations = () => leftovers.animations;
    document.querySelectorAll = (selector) => (selector === `[${MARK}]` ? leftovers.marked : []);
  }
  const window = { innerWidth: 1280, innerHeight: 720, addEventListener: (type, fn) => { winListeners[type] = fn; },
    __cpaVideoGamma: { buildFilter: (exponent) => ({ exponent }) } };
  const runtime = { id: "extension", onMessage: { addListener: (fn) => { message = fn; } },
    sendMessage: (request) => { sent.push(request); return save(request); } };
  const context = vm.createContext({ window, document, Actions, StorageKeys: K, VideoGamma, VideoRotate,
    SenderCheck: { isFromBackground: (sender) => sender?.fromBackground === true },
    chrome: { runtime, i18n: { getMessage: () => "" }, storage: { local: { get: async () => ({ ...stored }) }, onChanged: { addListener: (fn) => changed.push(fn) } } },
    getComputedStyle: (el) => ({ filter: shownFilter(el), objectFit: "fill", opacity: "1", backgroundColor: el.background }), requestAnimationFrame: (fn) => { fn(); return 0; }, cancelAnimationFrame() {},
    setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => { tick = null; },
    setTimeout: (fn) => { timers.set(++timerId, fn); return timerId; }, clearTimeout: (id) => timers.delete(id),
    MutationObserver: class { constructor(fn) { mutate = fn; } observe() {} disconnect() { mutate = null; } },
    ResizeObserver: class { constructor(fn) { this.fn = fn; this.targets = new Set(); sizeObservers.push(this); }
      observe(el) { this.targets.add(el); this.fn([{ target: el }]); } unobserve(el) { this.targets.delete(el); } disconnect() { this.targets.clear(); } } });
  for (const script of scripts) script.runInContext(context);
  await settle();
  const chip = () => root.children[0]?.shadow.children[0];
  const env = { root, body, images, under, runtime, sent, docListeners, winListeners, stored, chip,
    runTimers: () => { const run = [...timers.values()]; timers.clear(); run.forEach((fn) => fn()); },
    hover: () => docListeners.pointermove?.({ clientX: 10, clientY: 10 }),
    shown: () => (chip()?.inline.get("display")[0] === "flex" ? chip().children.map((g) => g.inline.get("display")[0]) : null),
    slider: () => chip().children[0].children[1],
    drag: (exponent) => { env.slider().value = String(VideoGamma.valueToSlider(exponent)); env.slider().listeners.input(); },
    commit: async (isTrusted = true) => { env.slider().listeners.change({ isTrusted }); await settle(); },
    press: (index) => chip().children[1].children[index + 1].listeners.click({ isTrusted: true, preventDefault() {}, stopPropagation() {} }),
    marks: () => images.map((img) => img.attrs.has(MARK)),
    exponent: () => body.children[0]?.children[0].exponent ?? null,
    resize: (el, width, height) => { el.offsetWidth = width; el.offsetHeight = height; for (const o of sizeObservers) if (o.targets.has(el)) o.fn([{ target: el }]); },
    mutate: () => mutate?.([]), tick: () => tick?.(),
    change: (patch) => changed.forEach((fn) => fn(Object.fromEntries(Object.entries(patch).map(([k, newValue]) => [k, { newValue }])), "local")),
    send: (data, sender = { fromBackground: true }) => message({ action: Actions.APPLY_IMAGE_ADJUST_CS, data }, sender) };
  return env;
};

describe("画像ガンマ補正の対象", () => {
  it("OFF の間はページに何も加えない", async () => {
    const env = await load({ stored: { [K.IMAGE_GAMMA_VALUE]: 0.5 } });
    assert.deepEqual([env.marks(), env.body.children.length, Object.keys(env.docListeners)], [[false], 0, []]);
  });

  it("1.0 のときは印も filter も付けない", async () => {
    const env = await load({ stored: { [K.IMAGE_GAMMA_ENABLED]: true } });
    assert.deepEqual([env.marks(), env.exponent()], [[false], null]);
  });

  it("縦横とも 100px 以上の画像だけに付ける", async () => {
    const env = await load({ stored: GAMMA, images: [makeImage(100, 100), makeImage(99, 400), makeImage(728, 90)] });
    assert.deepEqual([env.marks(), env.exponent()], [[true, false, false], 0.5]);
  });

  it("大きさの変化に合わせて付け外しする", async () => {
    const env = await load({ stored: GAMMA, images: [makeImage(0, 0)] });
    env.resize(env.images[0], 300, 200);
    assert.deepEqual(env.marks(), [true]);
    env.resize(env.images[0], 0, 0);
    assert.deepEqual(env.marks(), [false]);
  });

  it("後から加わった画像にも付ける", async () => {
    const env = await load({ stored: GAMMA });
    env.images.push(makeImage());
    env.mutate();
    assert.deepEqual(env.marks(), [true, true]);
  });

  it("背景で絵を描く直前の要素にも付け、OFF で両方から外す", async () => {
    const env = await load({ stored: GAMMA, images: [withBackdrop(makeImage())] });
    const backdrop = env.images[0].previousElementSibling;
    assert.equal(backdrop.attrs.has(MARK), true);
    env.change({ [K.IMAGE_GAMMA_ENABLED]: false });
    assert.deepEqual([env.marks(), backdrop.attrs.has(MARK), env.body.children.length], [[false], false, 0]);
  });

  for (const [title, edit] of [
    ["離れた場所にある", (el) => { el.offsetLeft = 700; }],
    ["大きさが違う", (el) => { el.offsetWidth = el.offsetHeight = 40; }],
    ["それ自体が画像の", (el) => { el.tagName = "IMG"; }],
  ]) {
    it(title + "直前の要素には付けない", async () => {
      const image = withBackdrop(makeImage());
      edit(image.previousElementSibling);
      const env = await load({ stored: GAMMA, images: [image] });
      assert.deepEqual([env.marks(), image.previousElementSibling.attrs.has(MARK)], [[true], false]);
    });
  }

  it("編集中の本文にある画像には付けない", async () => {
    const env = await load({ stored: GAMMA, images: [Object.assign(makeImage(), { isContentEditable: true })] });
    assert.deepEqual(env.marks(), [false]);
  });

  it("サイト自身の filter がある要素では、それを残して補正を足し、OFF で外す", async () => {
    const image = withBackdrop(makeImage());
    image.previousElementSibling.siteFilter = "brightness(1)";
    const env = await load({ stored: GAMMA, images: [image] });
    const shown = () => [image, image.previousElementSibling].map(shownFilter);
    assert.deepEqual(shown(), [OWN, "brightness(1) " + OWN]);
    env.change({ [K.IMAGE_GAMMA_ENABLED]: false });
    assert.deepEqual(shown(), ["none", "brightness(1)"]);
  });

  it("サイトが filter を後から変えたら、新しい値に足し直す", async () => {
    const env = await load({ stored: GAMMA });
    const [image] = env.images;
    const seen = ["blur(2px)", "brightness(0.9)", "none"].map((filter) => {
      image.siteFilter = filter;
      env.tick();
      return shownFilter(image);
    });
    assert.deepEqual(seen, ["blur(2px) " + OWN, "brightness(0.9) " + OWN, OWN]);
  });

  it("値が変わらない読み直しでは、アニメーションを書き直さない", async () => {
    const image = makeImage();
    image.siteFilter = "brightness(1)";
    const env = await load({ stored: GAMMA, images: [image] });
    let writes = 0;
    image.animation.effect.setKeyframes = () => { writes++; };
    env.tick();
    env.tick();
    assert.equal(writes, 0);
  });

  it("入れ直し前の補正（アニメーション・印・SVG）は読み込み時に外す", async () => {
    const svg = Object.assign(makeElement("svg"), { id: "__cpa-image-gamma-svg" });
    const marked = makeImage();
    marked.setAttribute(MARK, "");
    let cancelled = [];
    const animations = ["__cpa-image-gamma", "site"].map((id) => ({ id, cancel: () => cancelled.push(id) }));
    const env = await load({ leftovers: { svg, marked: [marked], animations } });
    assert.deepEqual([cancelled, marked.attrs.has(MARK), env.body.children], [["__cpa-image-gamma"], false, []]);
  });

  it("ページが filter を消したら作り直す", async () => {
    const env = await load({ stored: GAMMA });
    env.body.children = [];
    env.mutate();
    assert.equal(env.exponent(), 0.5);
  });
});

describe("ガンマ値の操作", () => {
  it("動かしている間は保存せずに試し、離したら画像用の保存を頼む", async () => {
    const env = await load({ stored: { [K.IMAGE_GAMMA_ENABLED]: true } });
    env.hover();
    env.slider().listeners.pointerdown({});
    env.drag(2);
    assert.deepEqual([env.exponent(), env.sent.length], [2, 0]);
    env.slider().listeners.pointerup({});
    await env.commit();
    assert.deepEqual(JSON.parse(JSON.stringify(env.sent)), [{ action: Actions.IMAGE_GAMMA_SET_VALUE, data: { value: 2 } }]);
  });

  it("保存できなければ保存済みの値へ戻す", async () => {
    const env = await load({ stored: GAMMA, save: async () => ({ ok: false }) });
    env.hover();
    env.drag(2);
    await env.commit();
    assert.equal(env.exponent(), 0.5);
  });

  it("試している間に別の画像へ移っても、保存済みの値を取り違えない", async () => {
    const env = await load({ stored: GAMMA, images: [makeImage(), makeImage()], save: async () => ({ ok: false }) });
    env.hover();
    env.drag(2);
    env.images.reverse();
    env.hover();
    await env.commit();
    assert.equal(env.exponent(), 0.5);
  });

  it("動かしている間に届いた通知で、試している値を巻き戻さない", async () => {
    const env = await load({ stored: GAMMA });
    env.hover();
    env.slider().listeners.pointerdown({});
    env.drag(2);
    env.change({ [K.IMAGE_GAMMA_VALUE]: 0.7 });
    assert.equal(env.exponent(), 2);
  });

  for (const [title, interrupt] of [
    ["OFF になったら、次の ON で", (env) => { env.change({ [K.IMAGE_GAMMA_ENABLED]: false }); env.change({ [K.IMAGE_GAMMA_ENABLED]: true }); }],
    ["全画面が切り替わったら", (env) => env.docListeners.fullscreenchange()],
  ]) {
    it("動かしている間に" + title + "保存済みの値へ戻る", async () => {
      const env = await load({ stored: { ...GAMMA, ...ROTATE } });
      env.hover();
      env.slider().listeners.pointerdown({});
      env.drag(2);
      interrupt(env);
      assert.equal(env.exponent(), 0.5);
    });
  }

  it("ページの JS が作ったイベントでは保存しない", async () => {
    const env = await load({ stored: GAMMA });
    env.hover();
    env.drag(2);
    await env.commit(false);
    assert.deepEqual(env.sent, []);
  });
});

describe("画像の回転", () => {
  const styles = (el) => ["rotate", "scale"].map((prop) => el.inline.get(prop)?.[0] ?? null);
  const LEFT = 0, RIGHT = 1, RESET = 2;

  it("90 度ずつ回して枠に収め、元に戻すと元の inline 値になる", async () => {
    const image = makeImage();
    image.style.setProperty("scale", "0.9", "important");
    const env = await load({ stored: ROTATE, images: [image] });
    env.hover();
    env.press(RIGHT);
    assert.deepEqual(styles(image), ["90deg", "0.6667"]);
    env.press(RIGHT);
    assert.deepEqual(styles(image), ["180deg", "1"]);
    env.press(RESET);
    assert.deepEqual([image.inline.get("rotate"), image.inline.get("scale")], [undefined, ["0.9", "important"]]);
  });

  it("左右に余白のある枠の中の縦長の画像は、右へ回すと枠いっぱいに広げる", async () => {
    const image = makeImage(400, 600);
    const parent = Object.assign(makeElement("div", [900, 600]), { clientWidth: 900, clientHeight: 600 });
    image.getBoundingClientRect = () => ({ left: 250, top: 0, width: 400, height: 600 });
    parent.getBoundingClientRect = () => ({ left: 0, top: 0, width: 900, height: 600 });
    image.parentElement = parent;
    const env = await load({ stored: ROTATE, images: [image] });
    env.hover();
    env.press(RIGHT);
    assert.deepEqual(styles(image), ["90deg", "1.5"]);
  });

  it("背景で絵を描く直前の要素も一緒に回す", async () => {
    const env = await load({ stored: ROTATE, images: [withBackdrop(makeImage())] });
    env.hover();
    env.press(LEFT);
    assert.deepEqual(styles(env.images[0].previousElementSibling), ["270deg", "0.6667"]);
  });

  for (const [title, src, expected] of [
    ["サイズ違いへの差し替えでは回転を保つ", "https://e.test/a.png?size=2", "90deg"],
    ["別の画像への差し替えで元に戻す", "https://e.test/b.png", null],
    ["クエリで区別する別の画像でも元に戻す", "https://e.test/a.png?size=1&id=2", null],
  ]) {
    it(title, async () => {
      const env = await load({ stored: ROTATE });
      env.hover();
      env.press(RIGHT);
      env.images[0].src = src;
      env.docListeners.load({ target: env.images[0] });
      assert.equal(styles(env.images[0])[0], expected);
    });
  }

  it("枠の大きさが変わったら倍率を計算し直す", async () => {
    const env = await load({ stored: ROTATE });
    env.hover();
    env.press(RIGHT);
    env.resize(env.images[0], 400, 400);
    assert.deepEqual(styles(env.images[0]), ["90deg", "1"]);
  });

  it("回している間だけ、元の値と当てた値を属性に持つ", async () => {
    const image = makeImage();
    image.style.setProperty("scale", "0.9", "important");
    const env = await load({ stored: ROTATE, images: [image] });
    env.hover();
    env.press(RIGHT);
    assert.deepEqual(JSON.parse(image.attrs.get("data-cpa-style-image")).scale, ["0.9", "important", "0.6667", "important"]);
    env.press(RESET);
    assert.equal(image.attrs.has("data-cpa-style-image"), false);
  });

  it("サイトが書き換えた値は、次の当て直しで元の値として取り直す", async () => {
    const env = await load({ stored: ROTATE });
    env.hover();
    env.press(RIGHT);
    env.images[0].style.setProperty("scale", "2");
    env.resize(env.images[0], 600, 400);
    assert.equal(env.images[0].inline.get("scale")[0], "0.6667");
    env.press(RESET);
    assert.deepEqual(env.images[0].inline.get("scale"), ["2", ""]);
  });

  it("OFF にすると元に戻し、サイトが書き換えた値は残す", async () => {
    const env = await load({ stored: ROTATE });
    env.hover();
    env.press(RIGHT);
    env.images[0].style.setProperty("scale", "2");
    env.change({ [K.IMAGE_ROTATE_ENABLED]: false });
    assert.deepEqual(styles(env.images[0]), [null, "2"]);
  });
});

describe("チップ", () => {
  for (const [title, options, expected] of [
    ["ガンマだけ ON", { stored: GAMMA }, ["flex", "none"]],
    ["回転だけ ON", { stored: ROTATE }, ["none", "flex"]],
    ["小さい画像には出さない", { stored: ROTATE, images: [makeImage(159, 100)] }, null],
    ["動画の下にある画像には出さない", { stored: ROTATE, under: [makeElement("video"), makeImage()] }, null],
    ["不透明な覆いの下にある画像には出さない", { stored: ROTATE, under: [Object.assign(makeElement(), { background: "rgb(255, 255, 255)" }), makeImage()] }, null],
    ["編集中の本文にある画像には出さない", { stored: ROTATE, images: [Object.assign(makeImage(), { isContentEditable: true })] }, null],
    ["リンクなどの下にある画像には出す", { stored: ROTATE, under: [makeElement("a"), makeImage()] }, ["none", "flex"]],
  ]) {
    it(title, async () => {
      const env = await load(options);
      env.hover();
      assert.deepEqual(env.shown(), expected);
    });
  }

  for (const [title, outer, hasVideo, expected] of [
    ["inert の枠に入れてリンクで覆った画像にも出す", [600, 400], false, ["none", "flex"]],
    ["モーダルの後ろで inert になったページの画像には出さない", [1280, 4000], false, null],
    ["inert の枠に動画もある画像には出さない", [600, 400], true, null],
  ]) {
    it(title, async () => {
      const image = makeImage(), region = makeElement(), parent = makeElement("div", outer);
      region.querySelector = () => (hasVideo ? makeElement("video") : null);
      image.closest = (selector) => (selector === "[inert]" ? region : null);
      parent.querySelector = () => image;
      const env = await load({ stored: ROTATE, images: [image], under: [makeElement("a", [600, 400]), parent] });
      env.hover();
      assert.deepEqual(env.shown(), expected);
    });
  }

  for (const [title, leave] of [
    ["画像の外へ動く", (env) => { env.under.length = 0; env.hover(); }],
    ["ページの外へ出る", (env) => env.docListeners.pointerout({ pointerType: "mouse", relatedTarget: null })],
  ]) {
    it(title + "と、待たずに消える", async () => {
      const env = await load({ stored: ROTATE, under: [makeImage()] });
      env.hover();
      assert.deepEqual(env.shown(), ["none", "flex"]);
      leave(env);
      assert.equal(env.shown(), null);
    });
  }

  it("チップの上にある間は、画像から外れても消さない", async () => {
    const env = await load({ stored: ROTATE, under: [makeImage()] });
    env.hover();
    env.chip().listeners.pointerenter();
    env.under.length = 0;
    env.hover();
    assert.deepEqual(env.shown(), ["none", "flex"]);
  });

  it("止まっていると消え、スクロールでも消える", async () => {
    const env = await load({ stored: ROTATE });
    env.hover();
    env.runTimers();
    assert.equal(env.shown(), null);
    env.hover();
    env.docListeners.scroll();
    assert.equal(env.shown(), null);
  });
});

describe("設定の通知と撤去", () => {
  const clean = (env) => [env.marks(), env.root.children.length, env.body.children.length, Object.keys(env.docListeners)];
  const CLEAN = [[false], 0, 0, []];

  it("background からの通知を反映し、それ以外の送信元は無視する", async () => {
    const env = await load();
    env.send({ gamma: true, gammaValue: 2, rotate: true }, { fromBackground: false });
    assert.equal(env.exponent(), null);
    env.send({ gamma: true, gammaValue: 2, rotate: true });
    assert.equal(env.exponent(), 2);
  });

  it("拡張の更新後は、次の操作で全部取り除く", async () => {
    const env = await load({ stored: { ...GAMMA, ...ROTATE } });
    env.hover();
    env.press(1);
    delete env.runtime.id;
    env.docListeners.pointermove({ clientX: 1, clientY: 1 });
    assert.deepEqual([clean(env), env.images[0].inline.size], [CLEAN, 0]);
  });

  it("ページの破棄で取り除き、bfcache への退避では残す", async () => {
    const env = await load({ stored: GAMMA });
    env.winListeners.pagehide({ persisted: true });
    assert.deepEqual(env.marks(), [true]);
    env.winListeners.pagehide({ persisted: false });
    assert.deepEqual(clean(env), CLEAN);
  });

  it("bfcache からの復帰で設定を読み直す", async () => {
    const env = await load({ stored: { ...GAMMA } });
    env.change({ [K.IMAGE_GAMMA_ENABLED]: true });
    env.stored[K.IMAGE_GAMMA_ENABLED] = false;
    env.winListeners.pageshow({ persisted: true });
    await settle();
    assert.deepEqual(clean(env), CLEAN);
  });
});
