"use strict";
// ui-localizer.js の文言取得（t）・保存と解除（save / clear）・変更通知（onChange）・
// 拡張ページ向けの文書反映（applyDocumentLang / localizeDocument / mountLanguageSelect）。
// 差し込みの展開と chrome.i18n の差し替えは localizer.test.js が見る。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../src/shared/ui-localizer.js"), "utf8");
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(setImmediate); };
/** vm 内で作られた値（別 realm の Object / Array）を比較用に素のオブジェクトへ写す。 */
const plain = (value) => JSON.parse(JSON.stringify(value));
const EXTENSION_URL = "chrome-extension://abc/";

class FakeElement {
  constructor(attributes = {}, { matching = [] } = {}) {
    this.attributes = { ...attributes };
    this.textContent = "";
    this.matching = matching;
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  setAttribute(name, value) { this.attributes[name] = value; }
  matches(selector) { return this.matching.includes(selector); }
}

class FakeSelect {
  constructor() { this.options = []; this.value = ""; this.disabled = false; this.handlers = new Map(); }
  replaceChildren() { this.options = []; }
  add(option) { this.options.push(option); }
  addEventListener(type, fn) { this.handlers.set(type, fn); }
  removeEventListener(type) { this.handlers.delete(type); }
  async choose(value) { this.value = value; await this.handlers.get("change")(); }
}

class FakeOption { constructor(name, value) { this.name = name; this.value = value; } }

/** 拡張ページ（既定）・content script（href をページ側）を組み立てる。 */
const load = ({ stored = {}, native = {}, href = `${EXTENSION_URL}popup.html`, local = {}, elements = [], fetchOk = true, withStorage = true, withGetUrl = true, getFails = false } = {}) => {
  const data = { ...stored };
  const removed = [];
  const changeListeners = [];
  const localStorageData = { ...local };
  const documentElement = { lang: "" };
  const reloads = [];
  const chrome = {
    i18n: {
      getMessage: (key) => (key in native ? native[key] : ""),
      getUILanguage: () => "ja",
    },
    runtime: { getURL: (p) => `${EXTENSION_URL}${p}`, getManifest: () => ({ version: "9.9.9" }) },
    storage: {
      local: {
        get: async (keys) => {
          if (getFails) throw new Error("storage down");
          return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]]));
        },
        set: async (patch) => { Object.assign(data, patch); },
        remove: async (keys) => { removed.push(keys); for (const k of keys) delete data[k]; },
      },
      onChanged: { addListener: (fn) => changeListeners.push(fn) },
    },
  };
  if (!withStorage) delete chrome.storage;
  if (!withGetUrl) chrome.runtime = {};
  const document = { documentElement, querySelectorAll: (selector) => elements.filter((el) => el.selectors?.includes(selector)) };
  const context = vm.createContext({
    chrome, document, Option: FakeOption,
    location: { href, reload: () => reloads.push(true) },
    localStorage: {
      getItem: (k) => localStorageData[k] ?? null,
      setItem: (k, v) => { localStorageData[k] = v; },
      removeItem: (k) => { delete localStorageData[k]; },
    },
    fetch: async (url) => ({ ok: fetchOk, json: async () => ({ hello: { message: `from ${url}` } }) }),
  });
  vm.runInContext(source, context);
  return {
    Localizer: context.Localizer, data, removed, documentElement, localStorageData, reloads, chrome,
    async notify(patch) { Object.assign(data, patch); for (const fn of changeListeners) fn(Object.fromEntries(Object.keys(patch).map((k) => [k, {}])), "local"); await settle(); },
  };
};

const withSelector = (el, ...selectors) => { el.selectors = selectors; return el; };

describe("Localizer.t", () => {
  it("a key in the chosen dictionary", async () => {
    const h = load({ stored: { uiLanguage: "de", uiMessages: { hello: { m: "Hallo $1" } } } });
    await h.Localizer.ready;
    assert.equal(h.Localizer.t("hello", "Welt"), "Hallo Welt");
  });

  it("a key only the browser knows", async () => {
    const h = load({ native: { hello: "native hello" } });
    await h.Localizer.ready;
    assert.equal(h.Localizer.t("hello"), "native hello");
  });

  it("a key nobody knows uses the fallback", async () => {
    const h = load();
    await h.Localizer.ready;
    assert.equal(h.Localizer.t("missing", undefined, "fallback text"), "fallback text");
  });

  it("a key nobody knows and no fallback gives an empty string", async () => {
    const h = load();
    await h.Localizer.ready;
    assert.equal(h.Localizer.t("missing"), "");
  });

  it("a native getMessage that throws uses the fallback", async () => {
    const h = load();
    h.chrome.i18n.getMessage = () => { throw new Error("context invalidated"); };
    await h.Localizer.ready;
    assert.equal(h.Localizer.t("hello", undefined, "fallback text"), "fallback text");
  });
});

describe("Localizer.save", () => {
  it("a supported language stores the dictionary, the version and the local copy", async () => {
    const h = load();
    await h.Localizer.ready;
    await h.Localizer.save("de");
    assert.deepStrictEqual(plain(h.data), {
      uiLanguage: "de",
      uiMessages: { hello: { m: `from ${EXTENSION_URL}_locales/de/messages.json` } },
      uiMessagesVersion: "9.9.9",
    });
    assert.equal(h.localStorageData.cpaUiLanguage, "de");
    assert.equal(h.Localizer.code, "de");
  });

  it("an unsupported language is rejected", async () => {
    const h = load();
    await h.Localizer.ready;
    await assert.rejects(h.Localizer.save("xx"), new Error("unsupported-language"));
  });

  it("a locale file that cannot be fetched is rejected and nothing is stored", async () => {
    const h = load({ fetchOk: false });
    await h.Localizer.ready;
    await assert.rejects(h.Localizer.save("de"), new Error("locale-fetch-failed"));
    assert.deepStrictEqual(plain(h.data), {});
  });

  it("a content script context is rejected", async () => {
    const h = load({ href: "https://example.com/page" });
    await h.Localizer.ready;
    await assert.rejects(h.Localizer.save("de"), new Error("localizer-write-not-allowed-in-this-context"));
  });

  it("an environment without storage cannot save", async () => {
    const h = load({ withStorage: false });
    await h.Localizer.ready;
    await assert.rejects(h.Localizer.save("de"), new Error("localizer-unavailable"));
  });
});

describe("Localizer.clear", () => {
  it("removes the three keys and the local copy", async () => {
    const h = load({ stored: { uiLanguage: "de", uiMessages: { hello: { m: "Hallo" } }, uiMessagesVersion: "1" }, local: { cpaUiLanguage: "de" } });
    await h.Localizer.ready;
    await h.Localizer.clear();
    assert.deepStrictEqual(plain(h.removed), [["uiLanguage", "uiMessages", "uiMessagesVersion"]]);
    assert.deepStrictEqual({ ...h.localStorageData }, {});
    assert.equal(h.Localizer.code, null);
  });

  it("a content script context is rejected", async () => {
    const h = load({ href: "https://example.com/page" });
    await h.Localizer.ready;
    await assert.rejects(h.Localizer.clear(), new Error("localizer-write-not-allowed-in-this-context"));
  });

  it("an environment without storage cannot clear", async () => {
    const h = load({ withStorage: false });
    await h.Localizer.ready;
    await assert.rejects(h.Localizer.clear(), new Error("localizer-unavailable"));
  });
});

describe("Localizer.onChange", () => {
  it("a listener that is not a function is rejected", async () => {
    const h = load();
    await h.Localizer.ready;
    assert.throws(() => h.Localizer.onChange("nope"), new TypeError("listener must be a function"));
  });

  it("a storage change notifies the current language code", async () => {
    const h = load();
    await h.Localizer.ready;
    const seen = [];
    h.Localizer.onChange((code) => seen.push(code));
    await h.notify({ uiLanguage: "fr", uiMessages: { hello: { m: "Salut" } } });
    assert.deepStrictEqual(seen, ["fr"]);
  });

  it("the same state is not notified twice", async () => {
    const h = load();
    await h.Localizer.ready;
    const seen = [];
    h.Localizer.onChange((code) => seen.push(code));
    await h.notify({ uiLanguage: "fr", uiMessages: { hello: { m: "Salut" } } });
    await h.notify({ uiLanguage: "fr" });
    assert.deepStrictEqual(seen, ["fr"]);
  });

  it("a stopped listener is not called", async () => {
    const h = load();
    await h.Localizer.ready;
    const seen = [];
    const stop = h.Localizer.onChange((code) => seen.push(code));
    stop();
    await h.notify({ uiLanguage: "fr", uiMessages: { hello: { m: "Salut" } } });
    assert.deepStrictEqual(seen, []);
  });

  it("a listener that throws does not stop the next one", async () => {
    const h = load();
    await h.Localizer.ready;
    const seen = [];
    h.Localizer.onChange(() => { throw new Error("broken listener"); });
    h.Localizer.onChange((code) => seen.push(code));
    await h.notify({ uiLanguage: "fr", uiMessages: { hello: { m: "Salut" } } });
    assert.deepStrictEqual(seen, ["fr"]);
  });

  it("a change to unrelated keys is ignored", async () => {
    const h = load();
    await h.Localizer.ready;
    const seen = [];
    h.Localizer.onChange((code) => seen.push(code));
    await h.notify({ somethingElse: 1 });
    assert.deepStrictEqual(seen, []);
  });
});

describe("Localizer.applyDocumentLang", () => {
  it("a chosen language in the local copy", async () => {
    const h = load({ local: { cpaUiLanguage: "zh_CN" } });
    assert.equal(h.Localizer.applyDocumentLang(), "zh-CN");
    assert.equal(h.documentElement.lang, "zh-CN");
  });

  it("an invalid local copy falls back to the browser language", async () => {
    const h = load({ local: { cpaUiLanguage: "xx" } });
    assert.equal(h.Localizer.applyDocumentLang(), "ja");
    assert.equal(h.documentElement.lang, "ja");
  });

  it("no local copy uses the browser language", async () => {
    const h = load();
    assert.equal(h.Localizer.applyDocumentLang(), "ja");
  });

  it("a page outside the extension is left alone", async () => {
    const h = load({ href: "https://example.com/page", local: { cpaUiLanguage: "de" } });
    assert.equal(h.Localizer.applyDocumentLang(), null);
    assert.equal(h.documentElement.lang, "");
  });

  it("no browser language and no local copy sets nothing", async () => {
    const h = load();
    h.chrome.i18n.getUILanguage = () => "";
    assert.equal(h.Localizer.applyDocumentLang(), null);
    assert.equal(h.documentElement.lang, "");
  });
});

describe("Localizer.localizeDocument", () => {
  it("data-i18n replaces the text", async () => {
    const el = withSelector(new FakeElement({ "data-i18n": "hello" }), "[data-i18n]");
    const h = load({ native: { hello: "Hello" }, elements: [el] });
    await h.Localizer.ready;
    h.Localizer.localizeDocument();
    assert.equal(el.textContent, "Hello");
  });

  it("a missing key keeps the text written in the HTML", async () => {
    const el = withSelector(new FakeElement({ "data-i18n": "missing" }), "[data-i18n]");
    el.textContent = "English fallback";
    const h = load({ elements: [el] });
    await h.Localizer.ready;
    h.Localizer.localizeDocument();
    assert.equal(el.textContent, "English fallback");
  });

  it("data-i18n-attr sets each attribute and skips malformed pairs", async () => {
    const el = withSelector(new FakeElement({ "data-i18n-attr": "title:tip; aria-label : label ;broken;:nokey;noattr:;placeholder:missing" }), "[data-i18n-attr]");
    const h = load({ native: { tip: "Tip", label: "Label" }, elements: [el] });
    await h.Localizer.ready;
    h.Localizer.localizeDocument();
    assert.deepStrictEqual(el.attributes, {
      "data-i18n-attr": "title:tip; aria-label : label ;broken;:nokey;noattr:;placeholder:missing",
      title: "Tip",
      "aria-label": "Label",
    });
  });

  it("a scope that matches the selector is localized too", async () => {
    const scope = new FakeElement({ "data-i18n": "hello" }, { matching: ["[data-i18n]"] });
    scope.querySelectorAll = () => [];
    const h = load({ native: { hello: "Hello" } });
    await h.Localizer.ready;
    h.Localizer.localizeDocument(scope);
    assert.equal(scope.textContent, "Hello");
  });

  it("a scope without querySelectorAll is ignored", async () => {
    const h = load();
    await h.Localizer.ready;
    assert.doesNotThrow(() => h.Localizer.localizeDocument({}));
  });
});

describe("Localizer.mountLanguageSelect", () => {
  it("no select returns a no-op", async () => {
    const h = load();
    await h.Localizer.ready;
    assert.equal(h.Localizer.mountLanguageSelect(null)(), undefined);
  });

  it("auto comes first, then the nine languages, with auto selected by default", async () => {
    const h = load({ native: { languageAuto: "Automatic" } });
    await h.Localizer.ready;
    const select = new FakeSelect();
    h.Localizer.mountLanguageSelect(select);
    assert.deepStrictEqual(select.options.map((o) => o.value), ["auto", "en", "ja", "zh_CN", "zh_TW", "ko", "es", "fr", "de", "pt_BR"]);
    assert.equal(select.options[0].name, "Automatic");
    assert.equal(select.value, "auto");
  });

  it("the chosen language is preselected", async () => {
    const h = load({ stored: { uiLanguage: "de", uiMessages: { hello: { m: "Hallo" } } } });
    await h.Localizer.ready;
    const select = new FakeSelect();
    h.Localizer.mountLanguageSelect(select);
    assert.equal(select.value, "de");
  });

  it("choosing a language saves it and reloads the page", async () => {
    const h = load();
    await h.Localizer.ready;
    const select = new FakeSelect();
    h.Localizer.mountLanguageSelect(select);
    await select.choose("de");
    assert.equal(h.data.uiLanguage, "de");
    assert.equal(h.reloads.length, 1);
  });

  it("choosing auto clears the language and reloads the page", async () => {
    const h = load({ stored: { uiLanguage: "de", uiMessages: { hello: { m: "Hallo" } } } });
    await h.Localizer.ready;
    const select = new FakeSelect();
    h.Localizer.mountLanguageSelect(select);
    await select.choose("auto");
    assert.deepStrictEqual(plain(h.removed), [["uiLanguage", "uiMessages", "uiMessagesVersion"]]);
    assert.equal(h.reloads.length, 1);
  });

  it("onApplied replaces the reload and re-enables the select", async () => {
    const h = load();
    await h.Localizer.ready;
    const select = new FakeSelect();
    const applied = [];
    h.Localizer.mountLanguageSelect(select, { onApplied: async (chosen) => { applied.push(chosen); } });
    await select.choose("fr");
    assert.deepStrictEqual({ applied, reloads: h.reloads.length, disabled: select.disabled }, { applied: ["fr"], reloads: 0, disabled: false });
  });

  it("a failed save restores the previous selection and re-enables the select", async () => {
    const h = load({ fetchOk: false });
    await h.Localizer.ready;
    const select = new FakeSelect();
    h.Localizer.mountLanguageSelect(select);
    await select.choose("de");
    assert.deepStrictEqual({ value: select.value, disabled: select.disabled, reloads: h.reloads.length }, { value: "auto", disabled: false, reloads: 0 });
  });

  it("the returned function detaches the handler", async () => {
    const h = load();
    await h.Localizer.ready;
    const select = new FakeSelect();
    h.Localizer.mountLanguageSelect(select)();
    assert.equal(select.handlers.size, 0);
  });
});

describe("読み込み時の状態の反映", () => {
  it("a local copy is removed when storage no longer holds a language", async () => {
    const h = load({ local: { cpaUiLanguage: "de" } });
    await h.Localizer.ready;
    assert.deepStrictEqual(plain(h.localStorageData), {});
  });

  it("a local copy follows the language stored by another page", async () => {
    const h = load({ stored: { uiLanguage: "fr", uiMessages: { hello: { m: "Salut" } } } });
    await h.Localizer.ready;
    assert.deepStrictEqual(plain(h.localStorageData), { cpaUiLanguage: "fr" });
  });

  it("a storage read failure leaves the language automatic", async () => {
    const h = load({ getFails: true, stored: { uiLanguage: "fr", uiMessages: { hello: { m: "Salut" } } } });
    await h.Localizer.ready;
    assert.equal(h.Localizer.code, null);
  });

  for (const scheme of ["moz-extension", "safari-web-extension"]) {
    it(`a ${scheme} page is an extension page even without getURL`, async () => {
      const h = load({ href: `${scheme}://abc/popup.html`, withGetUrl: false });
      assert.equal(h.Localizer.applyDocumentLang(), "ja");
    });
  }

  it("a web page is not an extension page without getURL", async () => {
    const h = load({ href: "https://example.com/", withGetUrl: false });
    assert.equal(h.Localizer.applyDocumentLang(), null);
  });
});

describe("Localizer.ensureFresh", () => {
  it("a content script context writes nothing", async () => {
    const h = load({ href: "https://example.com/page", stored: { uiLanguage: "de", uiMessagesVersion: "1.0.0" } });
    await h.Localizer.ready;
    await h.Localizer.ensureFresh();
    assert.equal(h.data.uiMessagesVersion, "1.0.0");
  });

  it("no chosen language writes nothing", async () => {
    const h = load();
    await h.Localizer.ready;
    await h.Localizer.ensureFresh();
    assert.deepStrictEqual(plain(h.data), {});
  });
});
