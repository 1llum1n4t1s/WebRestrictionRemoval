"use strict";
// youtube-game-crop.js の描画（render / applyToVideo）と範囲指定の流れ。
// 計算そのもの（GAME_CROP）は youtube-game-crop.test.js が持つ。ここでは本番ソースを vm で動かし、
// 最小の DOM・localStorage・rAF で、保存した範囲が映像へ当たる／戻る条件を確かめる。
// 押し下げ判定: 全テスト「残す」（IIFE 内の関数で直接呼べる純粋関数が無い。計算は GAME_CROP 側で確かめ済み）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { SearchFixer, StorageKeys, Actions } = require("./_load-actions");
const { FakeElement, createDocument, createObserverClass } = require("./_fake-dom");

const source = fs.readFileSync(path.join(__dirname, "../src/content/youtube-game-crop.js"), "utf8");
// 範囲の計算と範囲エディタ（manifest ではこのスクリプトより先に読み込む共有部品）。
const coreSource = fs.readFileSync(path.join(__dirname, "../src/content/crop-core.js"), "utf8");
const STORE_KEY = SearchFixer.GAME_CROP.STORAGE_KEY;
const ON = { [StorageKeys.SEARCH_FIXER_ENABLED]: true, [StorageKeys.SEARCH_FIXER_FEATURES]: { gameCrop: true } };
const HALF = { x: 0.25, y: 0.25, w: 0.5, h: 0.5, on: true };

const add = (parent, tag, className) => {
  const el = new FakeElement(tag);
  if (className) el.className = className;
  parent.append(el);
  return el;
};

/** 800x450 のプレーヤーに、同じ大きさで映像（1920x1080）を置いた動画ページ。 */
const load = ({ saved, channel = "/@Patra", search = "?v=abc", top = true, running = false, runtimeId = "id", pathname = "/watch" } = {}) => {
  const document = createDocument();
  const mutationObservers = [];
  const resizeObservers = [];
  const frames = [];
  const overlay = { mounted: new Map(), mount(name, node) { this.mounted.set(name, node); }, remove(name) { this.mounted.delete(name); } };
  const storage = new Map(saved ? [[STORE_KEY, JSON.stringify(saved)]] : []);
  const handlers = {};
  const location = { pathname, search };
  const window = {
    __cpaGameCropRunning: running, __cpaYouTubeOverlay: overlay,
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    addEventListener: (type, fn) => { handlers[type] = fn; }, removeEventListener() {},
  };
  window.top = top ? window : {};
  const chrome = { runtime: { id: runtimeId } };
  const stored = [];
  const context = vm.createContext({
    window, document, chrome, location, SearchFixer, StorageKeys, Actions, URLSearchParams, AbortController, Event,
    CleanerCore: { subscribeStored: (config) => stored.push(config) },
    MutationObserver: createObserverClass(mutationObservers),
    ResizeObserver: createObserverClass(resizeObservers),
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
  });
  vm.runInContext(coreSource, context);
  vm.runInContext(source, context);

  const player = add(document.body, "div", "html5-video-player");
  player.id = "movie_player";
  player.clientWidth = 800;
  player.clientHeight = 450;
  const video = add(player, "video", "html5-main-video");
  Object.assign(video, { offsetLeft: 0, offsetTop: 0, offsetWidth: 800, offsetHeight: 450, offsetParent: player, videoWidth: 1920, videoHeight: 1080 });
  video.rect = { left: 0, top: 0, width: 800, height: 450 };
  if (channel) {
    const owner = add(add(document.body, "ytd-watch-metadata"), "ytd-video-owner-renderer");
    owner.append(Object.assign(new FakeElement("a"), { attrs: new Map([["href", channel]]) }));
  }
  const env = { document, window, chrome, location, player, video, overlay, storage, handlers, frames, mutationObservers, resizeObservers, stored,
    // 画面の更新（rAF）を、予約が尽きるまで流す。
    flush() { for (let i = 0; i < 10 && frames.length; i++) frames.splice(0).forEach((fn) => fn()); },
    set(settings) { stored[0].onStored(settings); },
    prop: (name) => [video.style.getPropertyValue(name), video.style.getPropertyPriority(name)],
    get chip() { return overlay.mounted.get("crop"); },
    click(button) { button.dispatch("click", { preventDefault() {}, stopPropagation() {} }); },
    saved: () => JSON.parse(storage.get(STORE_KEY) ?? "{}") };
  return env;
};

/** レイヤー上のドラッグ（離しても確定しない）。 */
const drag = (env, from, to) => {
  const layer = env.player.querySelector(".__cpa-gc-layer");
  const event = (point, extra = {}) => ({ clientX: point[0], clientY: point[1], button: 0, pointerId: 1, preventDefault() {}, stopPropagation() {}, ...extra });
  layer.dispatch("pointerdown", event(from));
  layer.dispatch("pointermove", event(to));
  layer.dispatch("pointerup", event(to));
};

const pressKey = (env, key, target) => env.document.dispatch("keydown", { key, target, preventDefault() {}, stopPropagation() {} });
/** 範囲エディタのボタン（確定 / キャンセル）を押す。 */
const press = (env, className) => env.click(env.player.querySelector(className));
/** ドラッグで囲んで「確定」する。 */
const select = (env, from, to) => {
  drag(env, from, to);
  press(env, ".__cpa-gc-confirm");
};

describe("起動条件", () => {
  it("二重に実行しても購読は増えない", () => {
    assert.equal(load({ running: true }).stored.length, 0);
  });

  it("top frame ではない埋め込みでは購読しない", () => {
    assert.equal(load({ top: false }).stored.length, 0);
  });

  it("拡張の context が無ければ購読しない", () => {
    assert.equal(load({ runtimeId: null }).stored.length, 0);
  });

  it("通常の top frame では設定の購読を始める", () => {
    assert.equal(load().stored.length, 1);
  });
});

describe("render / applyToVideo（チップと映像への適用）", () => {
  it("設定が OFF の間は、チップも拡大も出さない", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set({});
    assert.deepEqual([env.chip, env.prop("scale")], [undefined, ["", ""]]);
  });

  it("master が ON でも gameCrop が OFF なら出さない", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set({ [StorageKeys.SEARCH_FIXER_ENABLED]: true, [StorageKeys.SEARCH_FIXER_FEATURES]: { gameCrop: false } });
    assert.equal(env.chip, undefined);
  });

  it("保存済みの範囲が ON なら、映像へ拡大・移動・切り抜きを important で当てる", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    assert.deepEqual(
      [env.prop("transform-origin"), env.prop("scale"), env.prop("translate"), env.prop("clip-path")],
      [["0 0", "important"], ["2", "important"], ["-400px -225px", "important"], ["inset(112.5px 200px 112.5px 200px)", "important"]],
    );
  });

  it("範囲が無いチャンネルでは、範囲指定だけのチップを出して映像は触らない", () => {
    const env = load();
    env.set(ON);
    const [label, toggle, select, remove] = env.chip.children;
    assert.deepEqual(
      [label.textContent, toggle.hidden, select.textContent, remove.hidden, env.prop("scale")],
      ["Game screen", true, "Select area", true, ["", ""]],
    );
  });

  it("範囲があれば、チップは拡大 ON・範囲変更・削除を出す", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    const [, toggle, select, remove] = env.chip.children;
    assert.deepEqual(
      [toggle.textContent, toggle.getAttribute("aria-pressed"), toggle.hidden, select.textContent, remove.hidden],
      ["Zoom: ON", "true", false, "Change area", false],
    );
  });

  it("範囲が OFF なら、チップは拡大 OFF を示し映像は触らない", () => {
    const env = load({ saved: { "@patra": { ...HALF, on: false } } });
    env.set(ON);
    const toggle = env.chip.children[1];
    assert.deepEqual([toggle.textContent, toggle.getAttribute("aria-pressed"), env.prop("scale")], ["Zoom: OFF", "false", ["", ""]]);
  });

  it("映像部分が要素より小さいときは、要素ではなく映像部分に範囲を当てる", () => {
    const env = load({ saved: { "@patra": { x: 0, y: 0, w: 1, h: 1, on: true } } });
    Object.assign(env.video, { offsetWidth: 1000, offsetHeight: 600 });
    env.player.clientWidth = 1000;
    env.player.clientHeight = 600;
    env.set(ON);
    assert.equal(env.prop("clip-path")[0], "inset(18.75px 0px 18.75px 0px)");
  });

  it("映像のサイズが未確定なら、要素全体を映像として扱う", () => {
    const env = load({ saved: { "@patra": { x: 0, y: 0, w: 1, h: 1, on: true } } });
    Object.assign(env.video, { videoWidth: 0, videoHeight: 0, offsetWidth: 1000, offsetHeight: 600 });
    env.player.clientWidth = 1000;
    env.player.clientHeight = 600;
    env.set(ON);
    assert.equal(env.prop("clip-path")[0], "inset(0px 0px 0px 0px)");
  });

  it("元の inline 値は退避し、OFF にすると important も含めて戻す", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.video.style.setProperty("scale", "1.5", "");
    env.video.style.setProperty("translate", "1px 2px", "important");
    env.set(ON);
    env.set({});
    assert.deepEqual(
      [env.prop("scale"), env.prop("translate"), env.prop("clip-path"), env.prop("transform-origin")],
      [["1.5", ""], ["1px 2px", "important"], ["", ""], ["", ""]],
    );
  });

  it("広告中は元の表示に戻し、広告が終われば拡大し直す", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.player.classList.add("ad-showing");
    env.mutationObservers[0].callback([{ target: env.player }]);
    env.flush();
    const during = env.prop("scale");
    env.player.classList.remove("ad-showing");
    env.mutationObservers[0].callback([{ target: env.player }]);
    env.flush();
    assert.deepEqual([during, env.prop("scale")], [["", ""], ["2", "important"]]);
  });

  it("割り込み広告（ad-interrupting）でも元の表示に戻す", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.player.classList.add("ad-interrupting");
    env.mutationObservers[0].callback([{ target: env.player }]);
    env.flush();
    assert.deepEqual(env.prop("scale"), ["", ""]);
  });

  it("指定中と拡大中は黒帯除去を外す目印と通知を出し、拡大をやめると外す", () => {
    const env = load({ saved: { "@patra": HALF } });
    const seen = [];
    env.video.addEventListener("__cpa-game-crop-hold", () => seen.push(env.video.hasAttribute("data-cpa-game-crop")));
    env.set(ON);
    env.click(env.chip.children[2]); // 選び直し中も保つ
    env.flush();
    const during = env.video.hasAttribute("data-cpa-game-crop");
    env.set({});
    assert.deepEqual([during, env.video.hasAttribute("data-cpa-game-crop"), seen.at(-1)], [true, false, false]);
  });

  it("チャンネル欄の読み込み前に指定した範囲は、読み込み後にチャンネルへ移して拡大する", () => {
    const env = load({ channel: null });
    env.set(ON);
    env.click(env.chip.children[2]);
    select(env, [200, 112.5], [600, 337.5]);
    env.flush();
    const owner = add(add(env.document.body, "ytd-watch-metadata"), "ytd-video-owner-renderer");
    owner.append(Object.assign(new FakeElement("a"), { attrs: new Map([["href", "/@Patra"]]) }));
    env.mutationObservers[0].callback([{ target: owner }]);
    env.flush();
    assert.deepEqual([env.saved(), env.prop("scale")], [{ "@patra": HALF }, ["2", "important"]]);
  });

  it("寸法が変わらない再描画では、映像の style を書き直さない", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.video.style.removeProperty("scale");
    env.mutationObservers[0].callback([{ target: env.player }]);
    env.flush();
    assert.deepEqual(env.prop("scale"), ["", ""]);
  });

  it("プレーヤーの大きさが変わったら当て直す", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.player.clientWidth = 400;
    env.player.clientHeight = 225;
    env.mutationObservers[0].callback([{ target: env.player }]);
    env.flush();
    assert.deepEqual(env.prop("scale"), ["1", "important"]);
  });

  it("プレーヤーの高さが 0 など描画できない寸法なら、拡大を外す", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.player.clientHeight = 0;
    env.mutationObservers[0].callback([{ target: env.player }]);
    env.flush();
    assert.deepEqual(env.prop("scale"), ["", ""]);
  });

  it("video がプレーヤーの内側に繋がっていなければ、拡大を外す", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.video.offsetParent = null;
    env.mutationObservers[0].callback([{ target: env.player }]);
    env.flush();
    assert.deepEqual(env.prop("scale"), ["", ""]);
  });

  it("offset の連鎖をたどって、入れ子の要素内の映像の位置を求める", () => {
    const env = load({ saved: { "@patra": HALF } });
    const wrapper = add(env.player, "div");
    Object.assign(wrapper, { offsetLeft: 0, offsetTop: 225, offsetParent: env.player });
    wrapper.append(env.video);
    Object.assign(env.video, { offsetLeft: 0, offsetTop: 0, offsetWidth: 800, offsetHeight: 450, offsetParent: wrapper });
    env.player.clientHeight = 900;
    env.set(ON);
    assert.deepEqual(env.prop("translate"), ["-400px -225px", "important"]);
  });

  it("動画ページではない場所では、チップを撤去して映像を触らない", () => {
    const env = load({ saved: { "@patra": HALF }, pathname: "/results" });
    env.set(ON);
    assert.deepEqual([env.chip, env.prop("scale")], [undefined, ["", ""]]);
  });

  it("/live/ のページも動画ページとして扱う", () => {
    const env = load({ saved: { "@patra": HALF }, pathname: "/live/abc" });
    env.set(ON);
    assert.deepEqual(env.prop("scale"), ["2", "important"]);
  });

  it("SPA 遷移で動画ページを離れたら、チップを撤去して映像を戻す", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.location.pathname = "/results";
    env.mutationObservers[0].callback([{ target: env.player }]);
    env.flush();
    assert.deepEqual([env.chip, env.prop("scale")], [undefined, ["", ""]]);
  });

  it("プレーヤーと動画が作り直されたら、旧要素を戻して新しい動画に当てる", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    const next = add(env.document.body, "div", "html5-video-player");
    next.clientWidth = 800;
    next.clientHeight = 450;
    const video = add(next, "video", "html5-main-video");
    Object.assign(video, { offsetLeft: 0, offsetTop: 0, offsetWidth: 800, offsetHeight: 450, offsetParent: next, videoWidth: 1920, videoHeight: 1080 });
    env.player.id = "";
    next.id = "movie_player";
    env.mutationObservers[0].callback([{ target: next }]);
    env.flush();
    assert.deepEqual([env.prop("scale"), video.style.getPropertyValue("scale")], [["", ""], "2"]);
  });

  it("拡張が失効したら、拡大とチップを片付ける", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.chrome.runtime.id = undefined;
    env.mutationObservers[0].callback([{ target: env.player }]);
    env.flush();
    assert.deepEqual([env.prop("scale"), env.chip, env.mutationObservers[0].connected], [["", ""], undefined, false]);
  });

  it("保存データの変更（別タブ）は、再読み込みして描画し直す", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.storage.set(STORE_KEY, JSON.stringify({ "@patra": { ...HALF, on: false } }));
    env.handlers.storage({ key: STORE_KEY });
    env.flush();
    assert.deepEqual(env.prop("scale"), ["", ""]);
  });

  it("別のキーの storage 変更は無視する", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.storage.set(STORE_KEY, JSON.stringify({}));
    env.handlers.storage({ key: "other" });
    env.flush();
    assert.deepEqual(env.prop("scale"), ["2", "important"]);
  });

  it("pagehide は bfcache 凍結では残し、破棄では片付ける", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.handlers.pagehide({ persisted: true });
    const kept = env.prop("scale");
    env.handlers.pagehide({ persisted: false });
    assert.deepEqual([kept, env.prop("scale")], [["2", "important"], ["", ""]]);
  });
});

describe("範囲の指定と保存", () => {
  it("チップの『範囲を指定』から囲んだ範囲を、チャンネルごとに保存して拡大する", () => {
    const env = load();
    env.set(ON);
    env.click(env.chip.children[2]);
    select(env, [200, 112.5], [600, 337.5]);
    env.flush();
    assert.deepEqual([env.saved(), env.prop("scale"), env.player.querySelector(".__cpa-gc-layer")], [{ "@patra": HALF }, ["2", "important"], null]);
  });

  it("囲んでいる間は拡大を外し、全体を見せる", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.click(env.chip.children[2]);
    env.flush();
    assert.deepEqual(env.prop("scale"), ["", ""]);
  });

  it("Esc で取り消すと、保存済みの範囲で拡大し直す", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.click(env.chip.children[2]);
    pressKey(env, "Escape");
    env.flush();
    assert.deepEqual([env.prop("scale"), env.player.querySelector(".__cpa-gc-layer")], [["2", "important"], null]);
  });

  it("クリックだけ（範囲にならない）では保存しない", () => {
    const env = load();
    env.set(ON);
    env.click(env.chip.children[2]);
    select(env, [200, 112.5], [200, 112.5]);
    env.flush();
    assert.deepEqual(env.saved(), {});
  });

  it("動画の外へはみ出して囲んでも、映像の端で切って保存する", () => {
    const env = load();
    env.set(ON);
    env.click(env.chip.children[2]);
    select(env, [-100, -100], [400, 225]);
    env.flush();
    assert.deepEqual(env.saved(), { "@patra": { x: 0, y: 0, w: 0.5, h: 0.5, on: true } });
  });

  it("囲んでいる間に別の動画へ移ったら、前の動画のチャンネルへ保存しない", () => {
    const env = load();
    env.set(ON);
    env.click(env.chip.children[2]);
    env.location.search = "?v=other";
    select(env, [200, 112.5], [600, 337.5]);
    env.flush();
    assert.deepEqual(env.saved(), {});
  });

  it("チャンネルを特定できない動画の範囲は、保存せずその動画の間だけ保持する", () => {
    const env = load({ channel: null });
    env.set(ON);
    env.click(env.chip.children[2]);
    select(env, [200, 112.5], [600, 337.5]);
    env.flush();
    assert.deepEqual([env.saved(), env.prop("scale")], [{}, ["2", "important"]]);
  });

  it("チャンネル欄が前の動画のままの間に指定しても、前のチャンネルを上書きせず、切り替わった後のチャンネルへ保存する", () => {
    const env = load({ saved: { "@patra": HALF } });
    const flexy = add(env.document.body, "ytd-watch-flexy");
    flexy.setAttribute("video-id", "abc");
    env.set(ON);
    env.location.search = "?v=other";
    env.click(env.chip.children[2]);
    select(env, [0, 0], [400, 225]);
    env.flush();
    const during = env.saved();
    flexy.setAttribute("video-id", "other");
    env.document.body.querySelector("ytd-video-owner-renderer").children[0].setAttribute("href", "/@Other");
    env.mutationObservers[0].callback([{ target: flexy }]);
    env.flush();
    assert.deepEqual([during, env.saved()], [{ "@patra": HALF }, { "@patra": HALF, "@other": { x: 0, y: 0, w: 0.5, h: 0.5, on: true } }]);
  });

  it("チャンネル不明の動画の範囲は、別の動画へ移ると捨てる", () => {
    const env = load({ channel: null });
    env.set(ON);
    env.click(env.chip.children[2]);
    select(env, [200, 112.5], [600, 337.5]);
    env.flush();
    for (const search of ["?v=other", "?v=abc"]) {
      env.location.search = search;
      env.mutationObservers[0].callback([{ target: env.player }]);
      env.flush();
    }
    assert.deepEqual(env.prop("scale"), ["", ""]);
  });

  it("『拡大』のボタンで、範囲を消さずに ON と OFF を切り替える", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.click(env.chip.children[1]);
    env.flush();
    assert.deepEqual([env.saved(), env.prop("scale")], [{ "@patra": { ...HALF, on: false } }, ["", ""]]);
  });

  it("保存先（localStorage）が書き込みを拒否しても、例外にせず拡大の切り替えは反映する", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.window.localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
    assert.doesNotThrow(() => env.click(env.chip.children[1]));
    env.flush();
    assert.deepEqual([env.saved(), env.prop("scale")], [{ "@patra": HALF }, ["", ""]]);
  });

  it("『拡大』のボタンを続けて 2 回押すと、元の ON に戻る", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.click(env.chip.children[1]);
    env.click(env.chip.children[1]);
    env.flush();
    assert.deepEqual([env.saved(), env.prop("scale")], [{ "@patra": HALF }, ["2", "important"]]);
  });

  it("『削除』のボタンで保存した範囲を消し、映像を戻す", () => {
    const env = load({ saved: { "@patra": HALF } });
    env.set(ON);
    env.click(env.chip.children[3]);
    env.flush();
    assert.deepEqual([env.saved(), env.prop("scale")], [{}, ["", ""]]);
  });
});

describe("範囲の調整（確定する前に引っ張る）", () => {
  const open = (saved) => {
    const env = load(saved ? { saved: { "@patra": saved } } : {});
    env.set(ON);
    env.click(env.chip.children[2]);
    return env;
  };
  const rectStyle = (env, name) => env.player.querySelector(".__cpa-gc-rect").style.getPropertyValue(name);

  it("囲んだだけでは保存せず、確定するまでレイヤーを残す", () => {
    const env = open();
    drag(env, [200, 112.5], [600, 337.5]);
    env.flush();
    assert.deepEqual([env.saved(), env.prop("scale"), !!env.player.querySelector(".__cpa-gc-layer")], [{}, ["", ""], true]);
  });

  it("囲んだ範囲の角のハンドルを引っ張ると、反対側の角を保って大きさを変える", () => {
    const env = open();
    drag(env, [200, 112.5], [600, 337.5]);
    drag(env, [600, 337.5], [700, 400]);
    press(env, ".__cpa-gc-confirm");
    assert.deepEqual(env.saved(), { "@patra": { x: 0.25, y: 0.25, w: 0.625, h: 0.6389, on: true } });
  });

  it("辺のハンドルを引っ張ると、その辺だけが動く", () => {
    const env = open();
    drag(env, [200, 112.5], [600, 337.5]);
    drag(env, [400, 337.5], [400, 450]);
    press(env, ".__cpa-gc-confirm");
    assert.deepEqual(env.saved(), { "@patra": { x: 0.25, y: 0.25, w: 0.5, h: 0.75, on: true } });
  });

  it("範囲の内側をドラッグすると、大きさを保って動かす", () => {
    const env = open();
    drag(env, [200, 112.5], [600, 337.5]);
    drag(env, [400, 225], [440, 247.5]);
    press(env, ".__cpa-gc-confirm");
    assert.deepEqual(env.saved(), { "@patra": { x: 0.3, y: 0.3, w: 0.5, h: 0.5, on: true } });
  });

  it("映像の端に近い位置で離すと、端へ吸着する", () => {
    const env = open();
    drag(env, [200, 112.5], [600, 337.5]);
    drag(env, [600, 337.5], [795, 445]);
    press(env, ".__cpa-gc-confirm");
    assert.deepEqual(env.saved(), { "@patra": { x: 0.25, y: 0.25, w: 0.75, h: 0.75, on: true } });
  });

  it("保存済みの範囲から調整を始め、確定すると上書きする", () => {
    const env = open(HALF);
    drag(env, [600, 337.5], [680, 360]);
    press(env, ".__cpa-gc-confirm");
    assert.deepEqual(env.saved(), { "@patra": { x: 0.25, y: 0.25, w: 0.6, h: 0.55, on: true } });
  });

  it("保存済みの範囲の外側から囲み直すと、新しい範囲に置き換わる", () => {
    const env = open(HALF);
    drag(env, [40, 45], [200, 135]);
    press(env, ".__cpa-gc-confirm");
    assert.deepEqual(env.saved(), { "@patra": { x: 0.05, y: 0.1, w: 0.2, h: 0.2, on: true } });
  });

  it("小さすぎる囲み直し（クリックだけ）では、元の範囲を残す", () => {
    const env = open(HALF);
    drag(env, [40, 45], [41, 46]);
    press(env, ".__cpa-gc-confirm");
    assert.deepEqual(env.saved(), { "@patra": HALF });
  });

  it("最小の大きさより小さくはならない", () => {
    const env = open(HALF);
    drag(env, [600, 337.5], [0, 0]);
    press(env, ".__cpa-gc-confirm");
    assert.deepEqual(env.saved(), { "@patra": { x: 0.25, y: 0.25, w: 0.1, h: 0.1, on: true } });
  });

  it("キャンセルでは保存せず、元の範囲で拡大し直す", () => {
    const env = open(HALF);
    drag(env, [600, 337.5], [680, 360]);
    press(env, ".__cpa-gc-cancel");
    env.flush();
    assert.deepEqual([env.saved(), env.prop("scale"), env.player.querySelector(".__cpa-gc-layer")], [{ "@patra": HALF }, ["2", "important"], null]);
  });

  it("Enter で確定する（ボタンにフォーカスがあるときはボタンの操作に任せる）", () => {
    const env = open();
    drag(env, [200, 112.5], [600, 337.5]);
    pressKey(env, "Enter", { tagName: "BUTTON" });
    assert.deepEqual(env.saved(), {});
    pressKey(env, "Enter", { tagName: "BODY" });
    assert.deepEqual(env.saved(), { "@patra": HALF });
  });

  it("範囲が無い間は確定のボタンを出さず、囲むと出す", () => {
    const env = open();
    const confirm = env.player.querySelector(".__cpa-gc-confirm");
    const before = confirm.hidden;
    drag(env, [200, 112.5], [600, 337.5]);
    assert.deepEqual([before, confirm.hidden], [true, false]);
  });

  it("囲んでいる範囲を、映像の割合の位置と大きさで表示する", () => {
    const env = open(HALF);
    assert.deepEqual(["left", "top", "width", "height"].map((name) => rectStyle(env, name)), ["200px", "112.5px", "400px", "225px"]);
  });

  it("確定ボタンは範囲の下に置き、下に入らなければ上に置く", () => {
    const env = open(HALF);
    const bar = env.player.querySelector(".__cpa-gc-bar");
    env.player.querySelector(".__cpa-gc-layer").rect = { left: 0, top: 0, width: 800, height: 450, right: 800, bottom: 450 };
    drag(env, [400, 337.5], [400, 337.5]);
    const below = Number.parseFloat(bar.style.getPropertyValue("top"));
    drag(env, [400, 337.5], [400, 450]);
    const above = Number.parseFloat(bar.style.getPropertyValue("top"));
    assert.deepEqual([below > 337.5, above < 337.5], [true, true]);
  });
});
