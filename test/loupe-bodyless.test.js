"use strict";
// loupe.js が <body> を持たない文書（単体表示の SVG / XML）で、レンズ構築の例外により
// isActive が true のまま固着しないことを検証する。body が後から得られた場合は通常どおり動く。
// 判定: 残す。body の無い文書の起動は content script を vm で動かす層でしか証明できず、
// ライフサイクル全般は loupe.test.js が見る（body ありの通常起動もそちらと重なるが、ここでは対比として1例だけ持つ）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const G = require("./_load-actions");
const K = G.StorageKeys;

const source = fs.readFileSync(path.join(__dirname, "../src/content/loupe.js"), "utf8");
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };

class FakeElement {
  constructor() {
    this.style = {};
    this.children = [];
    this.id = "";
    this.removed = false;
  }
  attachShadow() { return new FakeElement(); }
  appendChild(child) { this.children.push(child); return child; }
  setAttribute() {}
  remove() { this.removed = true; }
}

const loadLoupe = async ({ enabled = true, body = null } = {}) => {
  const storage = { [K.LOUPE_ENABLED]: enabled };
  const messages = [];
  const documentListeners = new Map();
  let onChanged;
  const document = {
    hidden: false,
    body,
    documentElement: new FakeElement(),
    createElement: () => new FakeElement(),
    addEventListener(type, fn) { documentListeners.set(type, fn); },
    removeEventListener(type) { documentListeners.delete(type); },
  };
  const window = {
    innerWidth: 1000, innerHeight: 800,
    addEventListener() {}, removeEventListener() {},
  };
  window.top = window;
  const context = vm.createContext({
    window, document, console: { ...console, warn() {} },
    Loupe: G.Loupe, StorageKeys: K, Actions: G.Actions, SenderCheck: G.SenderCheck,
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    setTimeout: () => 1, clearTimeout() {},
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    chrome: {
      runtime: {
        id: "test-extension",
        onMessage: { addListener() {} },
        sendMessage: async (message) => { messages.push(message); return { ok: false }; },
      },
      storage: {
        local: { get: async (keys) => Object.fromEntries(keys.filter((key) => key in storage).map((key) => [key, storage[key]])) },
        onChanged: { addListener: (fn) => { onChanged = fn; } },
      },
    },
  });
  vm.runInContext(source, context);
  await settle();
  return {
    document, messages, documentListeners,
    // body が後から用意された（またはサイト側が差し替えた）状態で設定通知を受ける。
    notifyEnabled: async () => { onChanged({ [K.LOUPE_ENABLED]: { newValue: true } }, "local"); await settle(); },
  };
};

describe("loupe on a document without a body", () => {
  it("builds no lens, sends no capture request and subscribes to no input", async () => {
    const h = await loadLoupe();
    assert.deepStrictEqual(
      {
        lensChildren: h.document.documentElement.children.length,
        messages: h.messages.length,
        mousemove: h.documentListeners.has("mousemove"),
        click: h.documentListeners.has("click"),
      },
      { lensChildren: 0, messages: 0, mousemove: false, click: false },
    );
  });

  it("starts on the notification that arrives once a body exists", async () => {
    const h = await loadLoupe();
    h.document.body = new FakeElement();
    await h.notifyEnabled();
    assert.deepStrictEqual(
      {
        lensIds: h.document.body.children.map((child) => child.id),
        messages: h.messages.length,
        mousemove: h.documentListeners.has("mousemove"),
      },
      { lensIds: [G.Loupe.LENS_ID], messages: 1, mousemove: true },
    );
  });
});

describe("loupe on a document with a body", () => {
  it("starts as usual", async () => {
    const body = new FakeElement();
    const h = await loadLoupe({ body });
    assert.deepStrictEqual({ lenses: body.children.length, messages: h.messages.length }, { lenses: 1, messages: 1 });
  });
});
