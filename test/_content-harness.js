"use strict";

/**
 * content script（IIFE）を host と同じ realm で評価するテスト用ヘルパー。
 *
 * `vm.createContext` だと配列・オブジェクトの prototype が別 realm になり deepStrictEqual が通らないため、
 * 自由変数（window / document / chrome / 各 lib のグローバル）を `new Function` の引数で渡して評価する。
 * IIFE 内の関数へは、末尾の `})();` の直前に差し込む seam 式（`__seam({...})`）経由で届く。
 */

const fs = require("node:fs");
const path = require("node:path");

const CONTENT_DIR = path.join(__dirname, "..", "src", "content");
const IIFE_END = "})();";

/**
 * @param {string} file src/content 配下のファイル名
 * @param {Record<string, unknown>} globals 自由変数として渡すグローバル
 * @param {string} [seamExpr] IIFE 内の名前を返すオブジェクトリテラル（例: "{ money, checkedUrl }"）
 * @returns {Record<string, any>} seam で受け取った値（seamExpr が無ければ空）
 */
const loadContentScript = (file, globals, seamExpr) => {
  let source = fs.readFileSync(path.join(CONTENT_DIR, file), "utf8").replace(/\r\n/g, "\n");
  if (seamExpr) {
    const index = source.lastIndexOf(IIFE_END);
    if (index < 0) throw new Error(`${file}: IIFE の終端が見つからない`);
    source = `${source.slice(0, index)}__seam(${seamExpr});\n${source.slice(index)}`;
  }
  let seam = {};
  const names = Object.keys(globals);
  new Function(...names, "__seam", source)(...names.map((name) => globals[name]), (value) => { seam = value; });
  return seam;
};

class FakeClassList {
  constructor() { this.values = new Set(); }
  add(name) { this.values.add(name); }
  remove(name) { this.values.delete(name); }
  contains(name) { return this.values.has(name); }
  toggle(name, force) {
    if (force) this.add(name); else this.remove(name);
    return force;
  }
  toArray() { return [...this.values].sort(); }
}

/**
 * 最小の偽ノード。セレクタは解釈せず、`keyed[selector]` に登録した結果を返す（セレクタ文字列が
 * 定数から来るため、テストは定数経由で登録する）。`.class` と `#id` だけは子孫から探す。
 */
class FakeNode {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList();
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.dataset = {};
    this.keyed = new Map();
    this.ownText = "";
    this.removed = false;
  }
  get className() { return this.classList.toArray().join(" "); }
  set className(value) { this.classList = new FakeClassList(); for (const c of value.split(/\s+/).filter(Boolean)) this.classList.add(c); }
  get id() { return this.attributes.get("id") ?? ""; }
  get firstChild() { return this.children[0] ?? null; }
  get isConnected() { return !this.removed && (this.parentElement?.isConnected ?? this.isRoot === true); }
  get textContent() { return this.ownText + this.children.map((child) => child.textContent).join(""); }
  set textContent(value) { this.ownText = String(value); this.children = []; }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  append(...nodes) { for (const node of nodes) this.#adopt(node, this.children.length); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  insertBefore(node, reference) {
    const index = reference ? this.children.indexOf(reference) : -1;
    this.#adopt(node, index < 0 ? this.children.length : index);
  }
  insertAdjacentElement(position, node) {
    if (position !== "afterend") throw new Error(`未対応の位置: ${position}`);
    const parent = this.parentElement;
    parent.#adopt(node, parent.children.indexOf(this) + 1);
  }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
    this.removed = true;
  }
  #adopt(node, index) {
    node.remove();
    node.removed = false;
    node.parentElement = this;
    this.children.splice(index, 0, node);
  }
  *descendants() {
    for (const child of this.children) { yield child; yield* child.descendants(); }
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector) {
    if (this.keyed.has(selector)) return this.keyed.get(selector);
    if (selector.startsWith(".")) return [...this.descendants()].filter((node) => node.classList.contains(selector.slice(1)));
    if (selector.startsWith("#")) return [...this.descendants()].filter((node) => node.id === selector.slice(1));
    return [];
  }
  matches(selector) { return (this.matchedBy ?? []).includes(selector); }
}

/** document の偽物。ルート（html / body）と、セレクタ登録つきの検索を持つ。 */
const createFakeDocument = () => {
  const documentElement = new FakeNode("html");
  documentElement.isRoot = true;
  const body = new FakeNode("body");
  documentElement.append(body);
  const listeners = new Map();
  const document = {
    documentElement,
    body,
    keyed: new Map(),
    createElement: (tag) => new FakeNode(tag),
    getElementById(id) { return [...documentElement.descendants()].find((node) => node.id === id) ?? null; },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
    querySelectorAll(selector) {
      if (this.keyed.has(selector)) return this.keyed.get(selector);
      return documentElement.querySelectorAll(selector);
    },
    addEventListener(type, listener) { listeners.set(type, [...(listeners.get(type) ?? []), listener]); },
    removeEventListener(type, listener) { listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== listener)); },
    listeners,
  };
  return document;
};

module.exports = { loadContentScript, FakeClassList, FakeNode, createFakeDocument };
