"use strict";

/**
 * 動画系 content script のテスト用に、必要最小限の DOM を作るヘルパー。
 *
 * 実ブラウザは使わず、本番ソースが触る要素・セレクター・イベント・Observer だけを備える。
 * セレクターは「タグ・#id・.class・[属性(=値)]・子孫(空白)・子(>)・カンマ区切り」だけを解釈する。
 */

const kebab = (key) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

class FakeStyle {
  constructor() { this.values = new Map(); }
  getPropertyValue(name) { return this.values.get(name)?.[0] ?? ""; }
  getPropertyPriority(name) { return this.values.get(name)?.[1] ?? ""; }
  setProperty(name, value, priority = "") { this.values.set(name, [String(value), priority]); }
  removeProperty(name) { this.values.delete(name); }
  set cssText(text) { this.text = text; }
  get cssText() { return this.text ?? ""; }
}

const compoundOf = (text) => {
  const compound = { tag: null, id: null, classes: [], attrs: [] };
  const head = /^[a-zA-Z][\w-]*/.exec(text);
  if (head) compound.tag = head[0].toUpperCase();
  const rest = text.slice(head ? head[0].length : 0);
  for (const m of rest.matchAll(/#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)) {
    if (m[1]) compound.id = m[1];
    else if (m[2]) compound.classes.push(m[2]);
    else compound.attrs.push({ name: m[3], value: m[4] ?? m[5] ?? m[6] ?? null });
  }
  return compound;
};

const parseSelector = (selector) => selector.split(",").map((part) => {
  const tokens = part.trim().replace(/\s*>\s*/g, " > ").split(/\s+/);
  const steps = [];
  let combinator = " ";
  for (const token of tokens) {
    if (token === ">") { combinator = ">"; continue; }
    steps.push({ combinator, compound: compoundOf(token) });
    combinator = " ";
  }
  return steps;
});

const matchesCompound = (el, c) => {
  if (c.tag && el.tagName !== c.tag) return false;
  if (c.id && el.id !== c.id) return false;
  if (!c.classes.every((name) => el.classList.contains(name))) return false;
  return c.attrs.every(({ name, value }) => {
    const actual = el.getAttribute(name);
    return value === null ? actual !== null : actual === value;
  });
};

const matchesSteps = (el, steps, index) => {
  if (!matchesCompound(el, steps[index].compound)) return false;
  if (index === 0) return true;
  if (steps[index].combinator === ">") return el.parentElement ? matchesSteps(el.parentElement, steps, index - 1) : false;
  for (let p = el.parentElement; p; p = p.parentElement) if (matchesSteps(p, steps, index - 1)) return true;
  return false;
};

class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.parentElement = null;
    this.attrs = new Map();
    this.style = new FakeStyle();
    this.listeners = [];
    this.hidden = false;
    this.textContent = "";
    this.title = "";
    this.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    const self = this;
    this.classList = {
      add: (...names) => self.#setClasses([...self.#classes(), ...names]),
      remove: (...names) => self.#setClasses(self.#classes().filter((n) => !names.includes(n))),
      contains: (name) => self.#classes().includes(name),
      toggle(name, force) {
        const has = this.contains(name);
        const next = force ?? !has;
        if (next && !has) this.add(name);
        if (!next && has) this.remove(name);
        return next;
      },
    };
    this.dataset = new Proxy({}, {
      set: (_t, key, value) => { self.setAttribute(`data-${kebab(String(key))}`, value); return true; },
      get: (_t, key) => self.getAttribute(`data-${kebab(String(key))}`) ?? undefined,
    });
  }
  #classes() { return (this.attrs.get("class") ?? "").split(/\s+/).filter(Boolean); }
  #setClasses(list) { this.attrs.set("class", [...new Set(list)].join(" ")); }
  get id() { return this.attrs.get("id") ?? ""; }
  set id(value) { this.attrs.set("id", String(value)); }
  get className() { return this.attrs.get("class") ?? ""; }
  set className(value) { this.attrs.set("class", String(value)); }
  get value() {
    if (this.tagName === "SELECT") return this._value ?? this.options[0]?.value ?? "";
    return this.attrs.get("value") ?? this._value ?? "";
  }
  set value(v) {
    if (this.tagName === "SELECT") this._value = this.options.some((o) => o.value === String(v)) ? String(v) : "";
    else if (this.tagName === "OPTION") this.attrs.set("value", String(v));
    else this._value = v;
  }
  get options() { return this.children.filter((c) => c.tagName === "OPTION"); }
  add(option) { this.append(option); }
  get isConnected() { let e = this; while (e.parentElement) e = e.parentElement; return e.isRoot === true; }
  get firstElementChild() { return this.children[0] ?? null; }
  getAttribute(name) { return this.attrs.get(name) ?? null; }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  removeAttribute(name) { this.attrs.delete(name); }
  hasAttribute(name) { return this.attrs.has(name); }
  append(...nodes) { for (const n of nodes) this.insertBefore(n, null); }
  prepend(...nodes) { nodes.reverse().forEach((n) => this.insertBefore(n, this.children[0] ?? null)); }
  insertBefore(node, ref) {
    node.remove?.();
    const index = ref ? this.children.indexOf(ref) : -1;
    if (index < 0) this.children.push(node); else this.children.splice(index, 0, node);
    node.parentElement = this;
    return node;
  }
  replaceChildren(...nodes) { for (const c of [...this.children]) c.remove(); this.append(...nodes); }
  remove() {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }
  contains(node) { for (let e = node; e; e = e.parentElement) if (e === this) return true; return false; }
  closest(selector) {
    const parsed = parseSelector(selector);
    for (let e = this; e; e = e.parentElement) if (parsed.some((steps) => matchesSteps(e, steps, steps.length - 1))) return e;
    return null;
  }
  matches(selector) { return parseSelector(selector).some((steps) => matchesSteps(this, steps, steps.length - 1)); }
  querySelectorAll(selector) {
    const parsed = parseSelector(selector);
    const found = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (parsed.some((steps) => matchesSteps(child, steps, steps.length - 1))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type, fn, options) {
    this.listeners.push({ type, fn, signal: options && typeof options === "object" ? options.signal : undefined });
  }
  removeEventListener(type, fn) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn)); }
  dispatch(type, event = {}) {
    for (const l of [...this.listeners]) if (l.type === type && !l.signal?.aborted) l.fn({ type, target: this, ...event });
  }
  dispatchEvent(event) { this.dispatch(event.type); return true; }
  getBoundingClientRect() { return this.rect; }
  focus() { this.focused = true; }
  setPointerCapture() {}
  get open() { return this._open === true; }
  set open(v) { this._open = v; }
}

/** 文書を作る。root（documentElement）配下だけが「接続済み」になる。 */
const createDocument = () => {
  const documentElement = new FakeElement("html");
  documentElement.isRoot = true;
  const body = new FakeElement("body");
  documentElement.append(body);
  const doc = new FakeElement("document");
  doc.documentElement = documentElement;
  doc.body = body;
  doc.createElement = (tag) => new FakeElement(tag);
  doc.getElementById = (id) => documentElement.querySelector(`#${id}`);
  doc.querySelector = (s) => documentElement.querySelector(s);
  doc.querySelectorAll = (s) => documentElement.querySelectorAll(s);
  doc.getElementsByTagName = (tag) => documentElement.querySelectorAll(tag);
  return doc;
};

/** コールバックを保持するだけの Observer。テストが callback を直接呼ぶ。 */
const createObserverClass = (instances) => class FakeObserver {
  constructor(callback) {
    this.callback = callback;
    this.targets = [];
    this.connected = false;
    instances.push(this);
  }
  observe(target, options) { this.targets.push({ target, options }); this.connected = true; }
  disconnect() { this.connected = false; }
};

module.exports = { FakeElement, FakeStyle, createDocument, createObserverClass };
