"use strict";

/**
 * popup.js の画面組み立て（DOMContentLoaded 以降）を、偽の DOM と chrome で動かす共有ヘルパー。
 *
 * - runPopup: popup.js 全体を vm で評価し、DOMContentLoaded の処理を最後まで待つ。
 *   画面の要素は getElementById が id ごとに作って返す（popup.html は読まない）。
 * - loadPopupCallback: DOMContentLoaded の中に直接書かれたイベントハンドラ（関数宣言ではない）を、
 *   呼び出し式を手掛かりに原文のまま切り出して、偽の依存を与えて評価する。
 * 関数宣言を名前で取り出すものは _popup-source.js の loadPopupFunctions を使い、ここの要素だけ借りる。
 * 外へ出る依存（chrome・Localizer・window・sessionStorage）は記録する偽物に差し替え、
 * 画面の部品（actions-*.js の定数・正規化関数）は本物を使う。
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const acorn = require("acorn");
const { FakeElement, createDocument } = require("./_fake-dom");
const G = require("./_load-actions");

const SOURCE = fs.readFileSync(path.join(__dirname, "../src/popup/popup.js"), "utf8");

/** popup.js が参照する、actions-*.js 由来の本物のグローバル。 */
const LIB_NAMES = [
  "StorageKeys", "Actions", "VolumeBooster", "VideoGamma", "VideoFill", "Loupe", "SearchFixer",
  "InstagramCleaner", "TikTokCleaner", "XCleaner", "WikipediaReader", "PopupTabs", "ColorPicker",
];

/** textContent の代入で子を消す・子の文字を連結して読む、最小限の DOM 互換を足した要素。 */
class PopupElement extends FakeElement {
  get textContent() {
    return this.children.length ? this.children.map((c) => c.textContent).join("") : this._text ?? "";
  }
  set textContent(value) {
    for (const child of [...this.children]) child.remove();
    this._text = String(value);
  }
  appendChild(node) { this.append(node); return node; }
  after(...nodes) {
    const siblings = this.parentElement.children;
    const ref = siblings[siblings.indexOf(this) + 1] ?? null;
    for (const node of nodes) this.parentElement.insertBefore(node, ref);
  }
  toggleAttribute(name, force) {
    const next = force ?? !this.hasAttribute(name);
    if (next) this.setAttribute(name, ""); else this.removeAttribute(name);
    return next;
  }
  matches(selector) {
    if (selector === ":popover-open") return this.popoverOpen === true;
    return super.matches(selector);
  }
  checkValidity() { return this.valid !== false; }
  reportValidity() { this.reported = (this.reported ?? 0) + 1; }
  focus() {
    super.focus();
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  hidePopover() { this.popoverOpen = false; }
  showPopover() { this.popoverOpen = true; }
  click() { this.dispatch("click"); }
}

/** タブ（レールのボタン）: 名前とアイコンの子を持つ。setActiveTab・refreshCategoryStatus が読む。 */
const createTab = (name) => {
  const tab = new PopupElement("button");
  const label = new PopupElement("span");
  label.className = "category-rail-name";
  label.textContent = name;
  const icon = new PopupElement("svg");
  const use = new PopupElement("use");
  use.setAttribute("href", `#ic-${name}`);
  icon.append(use);
  const status = new PopupElement("span");
  status.className = "category-rail-status";
  tab.append(icon, label, status);
  return tab;
};

const TAB_IDS = [
  ["tabYoutube", "YouTube"], ["tabX", "X"], ["tabInstagram", "Instagram"], ["tabTikTok", "TikTok"],
  ["tabWikipedia", "Wikipedia"], ["tabAmazon", "Amazon"], ["tabTune", "Tune"], ["tabPicker", "Picker"], ["tabMemo", "Memo"], ["tabSettings", "Settings"],
];

/** 要素を作る偽 document。getElementById は id ごとに作って body に付ける（missingIds の id だけ null）。 */
const createPopupDocument = ({ missingIds = [] } = {}) => {
  const doc = createDocument();
  const own = (element) => { element.ownerDocument = doc; return element; };
  doc.createElement = (tag) => own(new PopupElement(tag));
  doc.createElementNS = (_ns, tag) => own(new PopupElement(tag));
  doc.createDocumentFragment = () => own(new PopupElement("fragment"));
  doc.activeElement = null;
  const tabs = new Map(TAB_IDS);
  // id ごとに 1 回だけ作る。毎回木を走査すると O(n²) になり、runPopup が遅くなる
  const made = new Map();
  doc.getElementById = (id) => {
    if (missingIds.includes(id)) return null;
    if (made.has(id)) return made.get(id);
    const tag = id.endsWith("Select") || id === "volumeEqPreset" ? "select" : "div";
    const element = own(tabs.has(id) ? createTab(tabs.get(id)) : new PopupElement(tag));
    element.id = id;
    doc.body.append(element);
    made.set(id, element);
    return element;
  };
  return doc;
};

/**
 * popup.js を評価し、DOMContentLoaded の処理が終わるまで待つ。options で偽の環境を変える。
 * prepare(document) は評価の前に呼ばれ、要素の初期状態（hidden など）を決められる。
 */
const runPopup = async ({
  stored = {}, gecko = false, eyeDropper = true, localizerReady = Promise.resolve(),
  manifest = { version: "9.9.9" }, session = {}, tabs = [], missingIds = [], prepare = () => {},
} = {}) => {
  const document = createPopupDocument({ missingIds });
  prepare(document);
  const log = { messages: [], storageSets: [], onChanged: [], tabQueries: 0, warnings: [], sessionRemoved: [] };
  const sessionData = new Map(Object.entries(session));
  const window = {
    innerHeight: 600,
    addEventListener() {},
    close() {},
    ...(eyeDropper ? { EyeDropper: function EyeDropper() {} } : {}),
  };
  const chrome = {
    i18n: { getMessage: (key) => key },
    runtime: {
      getManifest: () => { if (manifest instanceof Error) throw manifest; return manifest; },
      getURL: () => (gecko ? "moz-extension://x/" : "chrome-extension://x/"),
      sendMessage: async (message) => { log.messages.push(JSON.parse(JSON.stringify(message))); return { ok: true }; },
    },
    storage: {
      local: {
        get: async () => stored,
        set: async (data) => { log.storageSets.push(JSON.parse(JSON.stringify(data))); },
      },
      onChanged: { addListener: (fn) => log.onChanged.push(fn) },
    },
    tabs: { query: async () => { log.tabQueries += 1; return tabs; } },
  };
  if (!gecko) { chrome.offscreen = {}; chrome.tabCapture = {}; }
  const localizerCalls = [];
  const Localizer = {
    applyDocumentLang: () => localizerCalls.push("applyDocumentLang"),
    ready: localizerReady,
    ensureFresh: async () => { localizerCalls.push("ensureFresh"); },
    localizeDocument: () => localizerCalls.push("localizeDocument"),
    mountLanguageSelect: () => localizerCalls.push("mountLanguageSelect"),
  };
  const libs = Object.fromEntries(LIB_NAMES.map((name) => [name, G[name]]));
  const context = vm.createContext({
    console: { ...console, warn: (...args) => log.warnings.push(args.join(" ")) },
    document, window, chrome, Localizer, ...libs,
    sessionStorage: {
      getItem: (key) => sessionData.get(key) ?? null,
      removeItem: (key) => { log.sessionRemoved.push(key); sessionData.delete(key); },
    },
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout, clearTimeout, Date, Promise,
  });
  vm.runInContext(SOURCE, context, { filename: "popup.js" });
  const handler = document.listeners.find((l) => l.type === "DOMContentLoaded").fn;
  await handler();
  return { document, chrome, window, context, log, localizerCalls };
};

/** ソース内の「呼び出し式の最後の引数が関数」を原文のまま切り出して評価する。match は呼び出し式の原文を受ける述語。 */
let sourceAst = null;
const loadPopupCallback = (match, globals = {}) => {
  const hits = [];
  const walk = (node) => {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "CallExpression" && node.arguments.length) {
      const last = node.arguments.at(-1);
      if ((last.type === "ArrowFunctionExpression" || last.type === "FunctionExpression") && match(SOURCE.slice(node.start, node.end))) {
        hits.push(SOURCE.slice(last.start, last.end));
      }
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") walk(value);
    }
  };
  // 全文の構文解析は約 8 ms かかるので、ファイル内で 1 回にする
  sourceAst ??= acorn.parse(SOURCE, { ecmaVersion: "latest", sourceType: "script" });
  walk(sourceAst);
  if (hits.length !== 1) throw new Error(`popup.js のコールバックが ${hits.length} 件ある`);
  const context = vm.createContext({ console, ...globals });
  return { callback: vm.runInContext(`"use strict";(${hits[0]})`, context), context };
};

module.exports = { PopupElement, createPopupDocument, runPopup, loadPopupCallback };
