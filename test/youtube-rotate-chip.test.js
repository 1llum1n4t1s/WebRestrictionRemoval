"use strict";
// youtube-rotate-chip.js（YouTube のオーバーレイに出す「動画の回転」チップ）。
// 本番の youtube-player-overlay.js と同じ vm に載せ、他機能の登録に相乗りして出入りすることと、
// 押したときに video-rotate.js の公開口へ操作が渡ることを確かめる。
// 判定: 残す。オーバーレイの通知への追従と、単独では表示しない条件（既定 OFF）は、2 つのスクリプトを並べて動かす層でしか証明できない。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { FakeElement, createDocument, createObserverClass } = require("./_fake-dom");

const read = (name) => fs.readFileSync(path.join(__dirname, "../src/content", name), "utf8");
const overlaySource = read("youtube-player-overlay.js");
const chipSource = read("youtube-rotate-chip.js");

const MESSAGES = { videoRotateName: "動画の回転", videoRotateLeft: "左へ 90°", videoRotateRight: "右へ 90°", videoRotateReset: "元に戻す" };

const load = () => {
  const document = createDocument();
  const player = new FakeElement("div");
  player.className = "html5-video-player";
  player.id = "movie_player";
  player.rect = { left: 0, top: 100, right: 1000, bottom: 700, width: 1000, height: 600 };
  const area = new FakeElement("div");
  area.className = "ytp-chrome-bottom";
  area.rect = { left: 0, top: 400, right: 1000, bottom: 440, width: 1000, height: 40 };
  player.append(area);
  document.body.append(player);
  const rotated = [];
  const window = { addEventListener() {} };
  const context = vm.createContext({
    window, document, location: { pathname: "/watch" },
    chrome: { runtime: { id: "id" }, i18n: { getMessage: (key) => MESSAGES[key] ?? "" } },
    CustomEvent: class { constructor(type) { this.type = type; } },
    MutationObserver: createObserverClass([]),
    ResizeObserver: createObserverClass([]),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setInterval: () => 1,
    clearInterval() {},
  });
  window.__cpaVideoRotate = { rotate: (op) => rotated.push(op) };
  vm.runInContext(overlaySource, context);
  return { document, area, window, rotated, context,
    loadChip: () => vm.runInContext(chipSource, context),
    host: (name) => { const el = new FakeElement("div"); el.name = name; window.__cpaYouTubeOverlay.mount(name, el); return el; } };
};

const chipOf = (env) => env.area.querySelector(".__cpa-rot-section");
const buttons = (chip) => chip.querySelectorAll("button");

describe("動画の回転チップ（youtube-rotate-chip.js）", () => {
  it("他の機能がオーバーレイを出していないときは、単独で出さない", () => {
    const env = load();
    env.loadChip();
    assert.equal(chipOf(env), null);
  });

  it("他の機能が登録されると同じオーバーレイへ出て、全て外れると一緒に消える", () => {
    const env = load();
    env.loadChip();
    env.host("crop");
    assert.notEqual(chipOf(env), null);
    env.window.__cpaYouTubeOverlay.remove("crop");
    assert.equal(chipOf(env), null);
    assert.equal(env.area.querySelector(".__cpa-ypc-overlay"), null);
  });

  it("チップより先にオーバーレイが表示されていても、読み込み時に出す", () => {
    const env = load();
    env.host("broadcast");
    env.loadChip();
    assert.notEqual(chipOf(env), null);
  });

  it("player・crop・broadcast のどれか 1 つでも残っていれば出し続ける", () => {
    const env = load();
    env.loadChip();
    env.host("player");
    env.host("broadcast");
    env.window.__cpaYouTubeOverlay.remove("player");
    assert.notEqual(chipOf(env), null);
  });

  it("ラベルとボタン 3 つを i18n の文言で作る", () => {
    const env = load();
    env.loadChip();
    env.host("crop");
    const chip = chipOf(env);
    assert.deepEqual(
      [chip.querySelector(".__cpa-ypc-label").textContent, buttons(chip).map((b) => b.textContent), buttons(chip).map((b) => b.title)],
      ["動画の回転", ["左へ 90°", "右へ 90°", "元に戻す"], ["左へ 90°", "右へ 90°", "元に戻す"]],
    );
  });

  it("ボタンを押すと回転の公開口へ left / right / reset を渡し、イベントは伝えない", () => {
    const env = load();
    env.loadChip();
    env.host("crop");
    const stopped = [];
    for (const button of buttons(chipOf(env))) {
      button.dispatch("click", { preventDefault() {}, stopPropagation: () => stopped.push(button.className) });
    }
    assert.deepEqual([env.rotated, stopped.length], [["left", "right", "reset"], 3]);
  });

  it("回転の公開口がまだ無くても押して落ちない", () => {
    const env = load();
    env.loadChip();
    env.host("crop");
    delete env.window.__cpaVideoRotate;
    assert.doesNotThrow(() => buttons(chipOf(env))[0].dispatch("click", { preventDefault() {}, stopPropagation() {} }));
  });

  it("チップ上の dblclick・キー・ポインター操作は動画へ伝えない", () => {
    const env = load();
    env.loadChip();
    env.host("crop");
    const chip = chipOf(env);
    const stopped = [];
    for (const type of ["dblclick", "keydown", "keyup", "pointerdown"]) chip.dispatch(type, { stopPropagation: () => stopped.push(type) });
    assert.deepEqual(stopped, ["dblclick", "keydown", "keyup", "pointerdown"]);
  });

  it("消えて再び出るときは同じチップを使い回す", () => {
    const env = load();
    env.loadChip();
    env.host("crop");
    const first = chipOf(env);
    env.window.__cpaYouTubeOverlay.remove("crop");
    env.host("crop");
    assert.equal(chipOf(env), first);
  });

  it("二重に読み込んでも通知を重ねて登録しない", () => {
    const env = load();
    env.loadChip();
    env.loadChip();
    env.host("crop");
    assert.equal(env.area.querySelectorAll(".__cpa-rot-section").length, 1);
  });
});
