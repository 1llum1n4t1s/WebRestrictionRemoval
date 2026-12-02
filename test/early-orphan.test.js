"use strict";
// document_start の early script が付けた pre クラスは、拡張機能の無効化・更新で context が失効した後も
// ページに残る。失効後は chrome.* のイベントが届かないため、early-framework は chrome に依存しない
// DOM 側の契機（visibilitychange / focus / pageshow）で失効を検知して撤去する必要がある。
// 判定: 残す。DOM の復帰イベントでの撤去は early-framework.test.js（chrome イベント側）と別の経路で、
// 実スクリプトを vm で動かす層でしか証明できない。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (name) => fs.readFileSync(path.join(__dirname, "../src/content", name), "utf8");
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };

const CASES = [
  {
    name: "tiktok-early.js",
    stored: { tiktokCleanerEnabled: true, tiktokCleanerFeatures: { hideComments: true, hideSuggested: true } },
    classes: ["__cpa-tt-comments", "__cpa-tt-suggested"],
  },
  {
    name: "x-early.js",
    stored: { xCleanerEnabled: true, xCleanerFeatures: { hideRightPane: true, hideTrends: true } },
    classes: ["__cpa-x-right-pane", "__cpa-x-trends"],
  },
];
const EVENTS = [["document", "visibilitychange"], ["window", "focus"], ["window", "pageshow"]];

class FakeClassList {
  constructor() { this.values = new Set(); }
  add(name) { this.values.add(name); }
  remove(name) { this.values.delete(name); }
  contains(name) { return this.values.has(name); }
}

const load = async (file, stored) => {
  const documentListeners = new Map();
  const windowListeners = new Map();
  const listen = (map) => (type, fn) => { map.set(type, fn); };
  const unlisten = (map) => (type) => { map.delete(type); };
  const root = { classList: new FakeClassList(), children: [], appendChild(el) { this.children.push(el); } };
  const document = {
    documentElement: root,
    getElementById: (id) => root.children.find((el) => el.id === id) ?? null,
    createElement: () => ({ id: "", textContent: "" }),
    addEventListener: listen(documentListeners),
    removeEventListener: unlisten(documentListeners),
  };
  // ブラウザと同様に window をグローバルそのものにする（__cpaEarlyFramework を裸の識別子で参照するため）。
  const window = {
    document, console,
    addEventListener: listen(windowListeners),
    removeEventListener: unlisten(windowListeners),
  };
  window.window = window;
  window.top = window;
  const chrome = {
    runtime: { id: "test-extension" },
    storage: {
      local: { get: async () => ({ ...stored }) },
      onChanged: { addListener() {} },
    },
  };
  window.chrome = chrome;
  const context = vm.createContext(window);
  vm.runInContext(read("early-framework.js"), context);
  vm.runInContext(read(file), context);
  await settle();
  return {
    root, chrome, documentListeners, windowListeners,
    // chrome.* のイベントは一切発火させず、DOM のイベントだけを起こす。
    fire(kind, type) { (kind === "document" ? documentListeners : windowListeners).get(type)?.({}); },
    orphan() { chrome.runtime.id = undefined; },
    applied: () => [...root.classList.values].sort(),
    listeners: () => documentListeners.size + windowListeners.size,
  };
};

for (const { name, stored, classes } of CASES) {
  describe(name, () => {
    it("applies the pre classes on load", async () => {
      const h = await load(name, stored);
      assert.deepStrictEqual(h.applied(), [...classes].sort());
    });

    for (const [kind, type] of EVENTS) {
      it(`${type} after the context is gone removes the pre classes and every DOM listener`, async () => {
        const h = await load(name, stored);
        h.orphan();
        h.fire(kind, type);
        assert.deepStrictEqual({ classes: h.applied(), listeners: h.listeners() }, { classes: [], listeners: 0 });
      });
    }

    it("DOM events while the context is valid keep the pre classes", async () => {
      const h = await load(name, stored);
      h.fire("document", "visibilitychange");
      h.fire("window", "focus");
      h.fire("window", "pageshow");
      assert.deepStrictEqual(h.applied(), [...classes].sort());
    });

    it("no pre classes (feature off) means no DOM listeners", async () => {
      const h = await load(name, {});
      assert.deepStrictEqual({ classes: h.applied(), listeners: h.listeners() }, { classes: [], listeners: 0 });
    });
  });
}
