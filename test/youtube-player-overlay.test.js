"use strict";
// youtube-player-overlay.js（プレイヤー操作・ゲーム画面拡大・配信時刻が共有する表示先）。
// 本番ソースを vm で動かし、最小の DOM と手動で進めるタイマー・rAF・Observer で検証する。
// 押し下げ判定: 全テストを「残す」。対象は IIFE 内の関数で、DOM への配置・寸法の style・Observer の登録という
// 効果は UI の層でしか確かめられない。寸法計算（sync、cccc 14）は src 取り出し候補。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { FakeElement, createDocument, createObserverClass } = require("./_fake-dom");

const source = fs.readFileSync(path.join(__dirname, "../src/content/youtube-player-overlay.js"), "utf8");

const add = (parent, tag, className, rect) => {
  const el = new FakeElement(tag);
  if (className) el.className = className;
  if (rect) el.rect = rect;
  parent.append(el);
  return el;
};

// 既定の動画ページ: プレーヤー（上 100・右 1000）の中に、上 400 の操作欄がある。
const load = ({ pathname = "/watch", areaClass = "ytp-chrome-bottom" } = {}) => {
  const document = createDocument();
  const mutationObservers = [];
  const resizeObservers = [];
  const frames = [];
  const cancelled = [];
  const intervals = new Map();
  const cleared = [];
  const handlers = {};
  const player = add(document.body, "div", "html5-video-player", { left: 0, top: 100, right: 1000, bottom: 700, width: 1000, height: 600 });
  player.id = "movie_player";
  const area = areaClass ? add(player, "div", areaClass, { left: 0, top: 400, right: 1000, bottom: 440, width: 1000, height: 40 }) : null;
  const chrome = { runtime: { id: "id" } };
  const window = { addEventListener: (type, fn) => { handlers[type] = fn; } };
  const context = vm.createContext({
    window, document, chrome, location: { pathname },
    CustomEvent: class { constructor(type) { this.type = type; } },
    MutationObserver: createObserverClass(mutationObservers),
    ResizeObserver: createObserverClass(resizeObservers),
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
    cancelAnimationFrame: (id) => cancelled.push(id),
    setInterval: (fn, ms) => { intervals.set(intervals.size + 1, { fn, ms }); return intervals.size; },
    clearInterval: (id) => cleared.push(id),
  });
  vm.runInContext(source, context);
  const section = (name) => { const el = new FakeElement("div"); el.name = name; return el; };
  return { document, player, area, chrome, window, handlers, mutationObservers, resizeObservers, frames, cancelled, intervals, cleared, section,
    overlay: window.__cpaYouTubeOverlay,
    get root() { return document.documentElement.querySelector(".__cpa-ypc-overlay") ?? area?.children.find((c) => c.className.includes("__cpa-ypc-overlay")) ?? null; } };
};

const names = (root) => root.children.map((c) => c.name);

describe("mount", () => {
  it("未知の名前は受け付けない", () => {
    const env = load();
    env.overlay.mount("unknown", env.section("x"));
    assert.equal(env.area.children.length, 0);
  });

  it("最初の登録で操作欄の中にオーバーレイを作り、監視と定期同期を始める", () => {
    const env = load();
    const player = env.section("player");
    env.overlay.mount("player", player);
    assert.deepEqual(
      [env.root.className, names(env.root), player.classList.contains("__cpa-ypc-section"), env.mutationObservers[0].connected, env.intervals.get(1).ms],
      ["__cpa-ypc-overlay", ["player"], true, true, 2000],
    );
  });

  it("登録の順序に関わらず player・crop・broadcast の順に並べる", () => {
    const env = load();
    env.overlay.mount("broadcast", env.section("broadcast"));
    env.overlay.mount("player", env.section("player"));
    env.overlay.mount("crop", env.section("crop"));
    assert.deepEqual(names(env.root), ["player", "crop", "broadcast"]);
  });

  it("回転チップは crop の次、broadcast の前に並べる", () => {
    const env = load();
    for (const name of ["broadcast", "rotate", "crop", "player"]) env.overlay.mount(name, env.section(name));
    assert.deepEqual(names(env.root), ["player", "crop", "rotate", "broadcast"]);
  });

  it("同じ名前を別のノードで登録し直すと、前のノードを外す", () => {
    const env = load();
    const first = env.section("first");
    env.overlay.mount("crop", first);
    env.overlay.mount("crop", env.section("second"));
    assert.deepEqual([names(env.root), first.parentElement], [["second"], null]);
  });

  it("同じノードの再登録では外さずに保つ", () => {
    const env = load();
    const node = env.section("crop");
    env.overlay.mount("crop", node);
    env.overlay.mount("crop", node);
    assert.deepEqual(names(env.root), ["crop"]);
  });
});

describe("登録の通知と has", () => {
  const listen = (env) => {
    const events = [];
    env.document.addEventListener("__cpa-overlay-sections", () => events.push(env.overlay.has("rotate")));
    return events;
  };

  it("登録の有無を has で返す", () => {
    const env = load();
    env.overlay.mount("crop", env.section("crop"));
    assert.deepEqual([env.overlay.has("crop"), env.overlay.has("player")], [true, false]);
  });

  it("新しく登録したときと外したときだけ通知し、差し替え・再登録・未登録の撤去では通知しない", () => {
    const env = load();
    const events = listen(env);
    const node = env.section("crop");
    env.overlay.mount("crop", node);
    env.overlay.mount("crop", node);
    env.overlay.mount("crop", env.section("other"));
    env.overlay.remove("player");
    assert.equal(events.length, 1);
    env.overlay.remove("crop");
    assert.equal(events.length, 2);
  });

  it("通知の時点で登録の状態は更新済み", () => {
    const env = load();
    const events = listen(env);
    env.overlay.mount("rotate", env.section("rotate"));
    env.overlay.remove("rotate");
    assert.deepEqual(events, [true, false]);
  });
});

describe("sync（配置と寸法）", () => {
  it("操作欄の上端からプレーヤー上端までを高さ、プレーヤー右端までを幅に使う", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    const style = (name) => env.root.style.getPropertyValue(name);
    // 高さ: 400 - 100 - 8 = 292。幅: 1000 - 0 - 12 = 988。ポップオーバー: max(120, 292 - 0 - 8) = 284。
    assert.deepEqual(
      [style("--ypc-available-height"), style("--ypc-available-width"), style("--ypc-popover-max-height")],
      ["292px", "988px", "284px"],
    );
  });

  it("ポップオーバーの上限は 120px を下回らない", () => {
    const env = load();
    env.area.rect = { ...env.area.rect, top: 150 };
    env.overlay.mount("player", env.section("player"));
    assert.equal(env.root.style.getPropertyValue("--ypc-popover-max-height"), "120px");
  });

  it("ポップオーバーの上限が 121px になる高さではそのまま使う", () => {
    const env = load();
    env.area.rect = { ...env.area.rect, top: 237 };
    env.overlay.mount("player", env.section("player"));
    assert.equal(env.root.style.getPropertyValue("--ypc-popover-max-height"), "121px");
  });

  it("ポップオーバーの上限が 120px ちょうどになる高さでは 120px を使う", () => {
    const env = load();
    env.area.rect = { ...env.area.rect, top: 236 };
    env.overlay.mount("player", env.section("player"));
    assert.equal(env.root.style.getPropertyValue("--ypc-popover-max-height"), "120px");
  });

  it("操作欄がプレーヤーより上にあっても高さと幅は負にならない", () => {
    const env = load();
    env.area.rect = { ...env.area.rect, top: 50 };
    env.player.rect = { ...env.player.rect, right: 0 };
    env.overlay.mount("player", env.section("player"));
    const style = (name) => env.root.style.getPropertyValue(name);
    assert.deepEqual([style("--ypc-available-height"), style("--ypc-available-width")], ["0px", "0px"]);
  });

  it("配置先は .ytp-chrome-bottom を最優先にする", () => {
    const env = load();
    const left = add(env.player, "div", "ytp-left-controls");
    env.overlay.mount("player", env.section("player"));
    assert.deepEqual([env.area.children.length, left.children.length], [1, 0]);
  });

  it("下部の操作欄が無ければ .ytp-left-controls へ置く", () => {
    const env = load({ areaClass: null });
    const left = add(env.player, "div", "ytp-left-controls");
    env.overlay.mount("player", env.section("player"));
    assert.equal(left.children.length, 1);
  });

  it("新 UI の左操作群 .ytwPlayerControlsLeftControls へも置ける", () => {
    const env = load({ areaClass: null });
    const left = add(env.player, "div", "ytwPlayerControlsLeftControls");
    env.overlay.mount("player", env.section("player"));
    assert.equal(left.children.length, 1);
  });

  it("全画面メニューの quick-actions-wrapper へも置ける", () => {
    const env = load({ areaClass: null });
    const menu = add(env.player, "player-fullscreen-action-menu");
    const wrapper = add(menu, "div", "quick-actions-wrapper");
    env.overlay.mount("player", env.section("player"));
    assert.equal(wrapper.children.length, 1);
  });

  it("埋め込みでは、プレーヤーの外にある新 UI の操作欄へ置く", () => {
    const env = load({ pathname: "/embed/abc", areaClass: null });
    const controls = add(env.document.body, "div");
    controls.id = "player-controls";
    const menu = add(controls, "player-fullscreen-action-menu");
    const wrapper = add(menu, "div", "quick-actions-wrapper");
    env.overlay.mount("player", env.section("player"));
    assert.equal(wrapper.children.length, 1);
  });

  it("埋め込み以外では、プレーヤーの外の操作欄は使わない", () => {
    const env = load({ areaClass: null });
    const controls = add(env.document.body, "div");
    controls.id = "player-controls";
    const wrapper = add(add(controls, "player-fullscreen-action-menu"), "div", "quick-actions-wrapper");
    env.overlay.mount("player", env.section("player"));
    assert.equal(wrapper.children.length, 0);
  });

  it("操作欄が見つからなければ、オーバーレイを DOM から外す", () => {
    const env = load({ areaClass: null });
    env.overlay.mount("player", env.section("player"));
    assert.equal(env.root, null);
  });

  it("対象外のページでは配置しない", () => {
    const env = load({ pathname: "/results" });
    env.overlay.mount("player", env.section("player"));
    assert.equal(env.area.children.length, 0);
  });

  it("/live/ のページも対象にする", () => {
    const env = load({ pathname: "/live/abc" });
    env.overlay.mount("player", env.section("player"));
    assert.equal(env.area.children.length, 1);
  });

  it("プレーヤーと操作欄とオーバーレイの寸法変化を一度だけ監視し、同じ組なら増やさない", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    env.overlay.mount("crop", env.section("crop"));
    const targets = env.resizeObservers[0].targets.map((t) => t.target);
    assert.deepEqual([env.resizeObservers.length, targets], [1, [env.player, env.area, env.root]]);
  });

  it("操作欄が差し替わったら監視し直す", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    env.area.remove();
    const next = add(env.player, "div", "ytp-chrome-bottom", { left: 0, top: 400, right: 1000, bottom: 440, width: 1000, height: 40 });
    env.handlers.pageshow({});
    assert.deepEqual(env.resizeObservers[0].targets.slice(3).map((t) => t.target), [env.player, next, env.root]);
  });
});

describe("sync（拡張の失効）", () => {
  it("chrome.runtime.id が無ければ撤去し、以後の登録を受け付けない", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    const root = env.root;
    env.chrome.runtime.id = undefined;
    env.handlers.pageshow({});
    env.overlay.mount("crop", env.section("crop"));
    assert.deepEqual([root.parentElement, env.root, env.mutationObservers[0].connected], [null, null, false]);
  });

  it("chrome.runtime の参照が例外を投げても撤去する", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    Object.defineProperty(env.chrome, "runtime", { get() { throw new Error("Extension context invalidated."); } });
    env.handlers.pageshow({});
    assert.equal(env.root, null);
  });
});

describe("remove", () => {
  it("一部を外しても残りの登録は保つ", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    env.overlay.mount("crop", env.section("crop"));
    env.overlay.remove("crop");
    assert.deepEqual(names(env.root), ["player"]);
  });

  it("最後の登録を外すと、オーバーレイ・監視・定期同期を片付ける", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    const root = env.root;
    env.overlay.remove("player");
    assert.deepEqual([root.parentElement, env.mutationObservers[0].connected, env.resizeObservers[0].connected, env.cleared], [null, false, false, [1]]);
  });

  it("登録の無い名前を外しても何も起きない", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    env.overlay.remove("crop");
    assert.deepEqual(names(env.root), ["player"]);
  });
});

describe("再同期の予約", () => {
  it("オーバーレイ外の変化は rAF で一度だけ同期を予約する", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    const outside = new FakeElement("div");
    env.mutationObservers[0].callback([{ target: outside }, { target: outside }]);
    assert.equal(env.frames.length, 1);
  });

  it("オーバーレイ内の変化では予約しない", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    env.mutationObservers[0].callback([{ target: env.root.children[0] }]);
    assert.equal(env.frames.length, 0);
  });

  it("予約した rAF が走ると、操作欄の移動に追従する", () => {
    const env = load({ areaClass: null });
    env.overlay.mount("player", env.section("player"));
    const next = add(env.player, "div", "ytp-chrome-bottom");
    env.mutationObservers[0].callback([{ target: new FakeElement("div") }]);
    env.frames[0]();
    assert.equal(next.children.length, 1);
  });

  it("定期同期も操作欄の再生成に追従する", () => {
    const env = load({ areaClass: null });
    env.overlay.mount("player", env.section("player"));
    const next = add(env.player, "div", "ytp-chrome-bottom");
    env.intervals.get(1).fn();
    assert.equal(next.children.length, 1);
  });
});

describe("ページのライフサイクル", () => {
  it("bfcache へ入るだけの pagehide では撤去しない", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    env.handlers.pagehide({ persisted: true });
    assert.deepEqual(names(env.root), ["player"]);
  });

  it("文書が破棄される pagehide では撤去する", () => {
    const env = load();
    env.overlay.mount("player", env.section("player"));
    env.handlers.pagehide({ persisted: false });
    assert.equal(env.root, null);
  });

  it("pageshow は登録があれば同期し直す", () => {
    const env = load({ areaClass: null });
    env.overlay.mount("player", env.section("player"));
    const next = add(env.player, "div", "ytp-chrome-bottom");
    env.handlers.pageshow({});
    assert.equal(next.children.length, 1);
  });

  it("二重に読み込まれても最初の公開 API を保つ", () => {
    const env = load();
    const first = env.overlay;
    vm.runInContext(source, vm.createContext({ window: env.window }));
    assert.equal(env.window.__cpaYouTubeOverlay, first);
  });
});
