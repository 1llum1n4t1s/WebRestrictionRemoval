"use strict";
// 押し下げ判定: onEvaluate・observer は IIFE 非公開で vm 経由でしか呼べないため全テスト「残す」。
// Cases 対応表: 起動条件=top/二重/パス、onEvaluate=ON/OFF/未設定/折りたたみ済み/復元/属性のみ、observer=直接/内包/復元/非要素/失効。
// youtube-early.js（ライブチャット枠の先制非表示）。document_start の注入スクリプトを vm で動かし、
// early-framework は setup の引数を受け取るだけの代役にして onEvaluate を直接呼ぶ。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { FakeElement, createDocument, createObserverClass } = require("./_fake-dom");

const SCRIPT = new vm.Script(fs.readFileSync(path.join(__dirname, "../src/content/youtube-early.js"), "utf8"), { filename: "youtube-early.js" });
const STYLE_ID = "__cpa-sfx-early-hide-live-chat";
const PRE_CLASS = "__cpa-sfx-hide-live-chat-pre";
const FORCE = "data-cpa-force-hide";

const load = ({ pathname = "/watch", top = true, running = false, runtimeId = "id" } = {}) => {
  const document = createDocument();
  const observers = [];
  const setups = [];
  const window = { __cpaYtEarlyRunning: running };
  window.top = top ? window : {};
  const chrome = { runtime: { id: runtimeId } };
  const context = vm.createContext({
    window, document, chrome, location: { pathname },
    MutationObserver: createObserverClass(observers),
    __cpaEarlyFramework: { setup: (config) => setups.push(config) },
  });
  SCRIPT.runInContext(context);
  const frame = (inlineDisplay) => {
    const el = new FakeElement("ytd-live-chat-frame");
    if (inlineDisplay) el.style.setProperty("display", inlineDisplay, "");
    return el;
  };
  const stored = (enabled, hideLiveChat) => ({ searchFixerEnabled: enabled, searchFixerFeatures: { hideLiveChat } });
  return { document, observers, setups, window, chrome, frame, stored,
    evaluate: (value) => setups[0].onEvaluate(value),
    mutate: (...addedNodes) => observers[0].callback([{ addedNodes }]) };
};

describe("youtube-early の起動条件", () => {
  it("top frame ではない埋め込みでは何も登録しない", () => {
    const env = load({ top: false });
    assert.deepEqual(env.setups, []);
  });

  it("同じフレームで二重に実行しても登録は増えない", () => {
    const env = load({ running: true });
    assert.deepEqual(env.setups, []);
  });

  it("watch でも live でもないページでは登録しない", () => {
    const env = load({ pathname: "/results" });
    assert.deepEqual(env.setups, []);
  });

  it("/watch は登録する", () => {
    const env = load({ pathname: "/watch" });
    assert.deepEqual(env.setups.map((s) => s.styleId), [STYLE_ID]);
  });

  it("/@channel/live は登録する", () => {
    const env = load({ pathname: "/@channel/live" });
    assert.deepEqual(env.setups.map((s) => s.styleId), [STYLE_ID]);
  });

  it("登録内容は pre クラスと監視する 2 つの設定キー", () => {
    const env = load();
    const { styleId, preClasses, storageKeys } = env.setups[0];
    // vm 内の配列は別 realm のため、JSON 経由で比べる。
    assert.deepEqual(JSON.parse(JSON.stringify({ styleId, preClasses, storageKeys })), {
      styleId: "__cpa-sfx-early-hide-live-chat",
      preClasses: [PRE_CLASS],
      storageKeys: ["searchFixerEnabled", "searchFixerFeatures"],
    });
  });
});

describe("onEvaluate（ON / OFF の切り替えと復元）", () => {
  it("__cpaRestoreLiveChatFrame は inline の display を元に戻して印を外す", () => {
    const env = load();
    const frame = env.frame("flex");
    env.document.body.append(frame);
    env.evaluate(env.stored(true, true));
    env.window.__cpaRestoreLiveChatFrame(frame);
    assert.deepEqual([frame.style.getPropertyValue("display"), frame.style.getPropertyValue("visibility"), frame.getAttribute(FORCE)], ["flex", "", null]);
  });

  it("ON にすると pre クラスを付け、既存の枠を inline で隠して監視を始める", () => {
    const env = load();
    const frame = env.frame();
    env.document.body.append(frame);
    env.evaluate(env.stored(true, true));
    assert.equal(env.document.documentElement.classList.contains(PRE_CLASS), true);
    assert.deepEqual(
      [frame.style.getPropertyValue("display"), frame.style.getPropertyPriority("display"),
        frame.style.getPropertyValue("visibility"), frame.style.getPropertyPriority("visibility"), frame.getAttribute(FORCE)],
      ["none", "important", "hidden", "important", "1"],
    );
    assert.equal(env.observers[0].connected, true);
  });

  it("同じ ON を再評価しても、手動で再表示した枠を隠し直さない", () => {
    const env = load();
    const frame = env.frame();
    env.document.body.append(frame);
    env.evaluate(env.stored(true, true));
    env.window.__cpaRestoreLiveChatFrame(frame);
    env.evaluate(env.stored(true, true));
    assert.equal(frame.getAttribute(FORCE), null);
  });

  it("マスターが OFF なら hideLiveChat が ON でも隠さない", () => {
    const env = load();
    env.evaluate(env.stored(false, true));
    assert.equal(env.document.documentElement.classList.contains(PRE_CLASS), false);
  });

  it("hideLiveChat が未設定なら隠さない", () => {
    const env = load();
    env.evaluate({ searchFixerEnabled: true });
    assert.equal(env.document.documentElement.classList.contains(PRE_CLASS), false);
  });

  it("ライブチャット側が折りたたみ済みなら pre クラスを付けず、監視だけ始める", () => {
    const env = load();
    env.window.__cpaLiveChatCollapseHandled = true;
    const frame = env.frame();
    env.document.body.append(frame);
    env.evaluate(env.stored(true, true));
    assert.deepEqual([env.document.documentElement.classList.contains(PRE_CLASS), frame.getAttribute(FORCE), env.observers[0].connected], [false, null, true]);
  });

  it("OFF に戻すと元の inline 値・pre クラス・属性を戻し、監視を止める", () => {
    const env = load();
    const frame = env.frame("flex");
    env.document.body.append(frame);
    env.evaluate(env.stored(true, true));
    env.window.__cpaLiveChatCollapseHandled = true;
    env.evaluate(env.stored(true, false));
    assert.deepEqual(
      [frame.style.getPropertyValue("display"), frame.style.getPropertyValue("visibility"), frame.getAttribute(FORCE),
        env.document.documentElement.classList.contains(PRE_CLASS), env.observers[0].connected, env.window.__cpaLiveChatCollapseHandled],
      ["flex", "", null, false, false, false],
    );
  });

  it("ページが inline の display を書き換えた枠は、復元時に上書きしない", () => {
    const env = load();
    const frame = env.frame();
    env.document.body.append(frame);
    env.evaluate(env.stored(true, true));
    frame.style.setProperty("display", "flex", "");
    env.evaluate(env.stored(false, true));
    assert.deepEqual([frame.style.getPropertyValue("display"), frame.style.getPropertyValue("visibility")], ["flex", ""]);
  });

  it("属性だけ残った枠も OFF で属性を外す", () => {
    const env = load();
    const frame = env.frame();
    frame.setAttribute(FORCE, "1");
    env.document.body.append(frame);
    env.evaluate(env.stored(true, true));
    env.evaluate(env.stored(false, false));
    assert.equal(frame.getAttribute(FORCE), null);
  });
});

describe("枠の追加を監視する observer", () => {
  it("隠している間に追加された枠を隠す", () => {
    const env = load();
    env.evaluate(env.stored(true, true));
    const frame = env.frame();
    env.mutate(frame);
    assert.equal(frame.getAttribute(FORCE), "1");
  });

  it("追加された枠が既に隠された印を持ち、隠していないなら復元する", () => {
    const env = load();
    env.evaluate(env.stored(true, true));
    env.document.documentElement.classList.remove(PRE_CLASS);
    const frame = env.frame();
    frame.setAttribute(FORCE, "1");
    env.mutate(frame);
    assert.equal(frame.getAttribute(FORCE), null);
  });

  it("追加された要素の中にある枠も隠す", () => {
    const env = load();
    env.evaluate(env.stored(true, true));
    const container = new FakeElement("div");
    const frame = env.frame();
    container.append(frame);
    env.mutate(container);
    assert.equal(frame.getAttribute(FORCE), "1");
  });

  it("追加された要素の中の枠は、隠していなければ復元する", () => {
    const env = load();
    env.evaluate(env.stored(true, true));
    env.document.documentElement.classList.remove(PRE_CLASS);
    const container = new FakeElement("div");
    const frame = env.frame();
    frame.setAttribute(FORCE, "1");
    container.append(frame);
    env.mutate(container);
    assert.equal(frame.getAttribute(FORCE), null);
  });

  it("要素ではないノードは無視する", () => {
    const env = load();
    env.evaluate(env.stored(true, true));
    const text = { nodeType: 3 };
    env.mutate(text);
    assert.deepEqual([env.document.documentElement.classList.contains(PRE_CLASS), env.observers[0].connected], [true, true]);
  });

  it("隠していないとき、印のない枠は触らない", () => {
    const env = load();
    env.evaluate(env.stored(true, true));
    env.document.documentElement.classList.remove(PRE_CLASS);
    const frame = env.frame("flex");
    env.mutate(frame);
    assert.deepEqual([frame.getAttribute(FORCE), frame.style.getPropertyValue("display")], [null, "flex"]);
  });

  it("拡張が失効していたら、隠した枠を戻して監視を止める", () => {
    const env = load();
    const frame = env.frame();
    env.document.body.append(frame);
    env.evaluate(env.stored(true, true));
    env.chrome.runtime.id = undefined;
    env.mutate(env.frame());
    assert.deepEqual([frame.getAttribute(FORCE), env.observers[0].connected], [null, false]);
  });
});
