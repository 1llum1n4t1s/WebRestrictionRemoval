"use strict";
// 同梱した kagayoi-support-footer.js の描画（言語の写像・ラベルの優先順・評価ページ URL・非表示条件）。
// 部品の正本の挙動は Kagayoi.Support 側のテストが見る。ここでは同梱版が拡張ページの環境（chrome.runtime）で
// 組み立てる値と、正本との契約（kagayoi-support.test.js）が見ない分岐だけを、DOM の代役で確かめる。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../src/shared/kagayoi-support-footer.js"), "utf8");
const EXTENSION_URL = "chrome-extension://abcdefgh/";

class FakeNode {
  constructor(tag = "") {
    this.tag = tag; this.children = []; this.attributes = {}; this.className = ""; this.textContent = "";
    this.href = ""; this.hidden = false; this.isConnected = true;
  }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
  hasAttribute(name) { return name in this.attributes; }
  addEventListener() {}
  get childElementCount() { return this.children.length; }
  replaceChildren(...nodes) { this.children = nodes; }
}

class FakeHost extends FakeNode {
  constructor() { super("host"); this.shadowRoot = new FakeNode("shadow"); this.scopedLang = null; }
  attachShadow() { return this.shadowRoot; }
  closest() { return this.scopedLang ? { getAttribute: () => this.scopedLang } : null; }
}

/** 拡張ページの環境（chrome.runtime がある）でフッター部品を読み込み、host を作って描画する。 */
const setup = ({ attributes = {}, manifest = { version: "1.2.3" }, id = "abcdefghijklmnopabcdefghijklmnop", messages = {}, uiLanguage = "ja", htmlLang = "", baseUrl = EXTENSION_URL, noApi = false } = {}) => {
  let Footer;
  const documentElement = { lang: htmlLang };
  const document = {
    documentElement, scripts: [], baseURI: "https://preview.example/",
    createElement: (tag) => new FakeNode(tag),
    createDocumentFragment: () => new FakeNode("fragment"),
  };
  const context = vm.createContext({
    document, URL, setTimeout, clearTimeout, HTMLElement: FakeHost, Promise,
    customElements: { get: () => undefined, define: (name, cls) => { if (name === "kagayoi-support-footer") Footer = cls; }, whenDefined: () => new Promise(() => {}) },
    window: { open() {} },
    ...(noApi ? {} : {
      chrome: {
        runtime: { id, getURL: (p) => `${baseUrl}${p}`, getManifest: () => manifest },
        i18n: { getMessage: (key) => messages[key] ?? "", getUILanguage: () => uiLanguage },
      },
    }),
  });
  vm.runInContext(source, context);
  const host = new Footer();
  for (const [name, value] of Object.entries(attributes)) host.setAttribute(name, value);
  host.connectedCallback();
  const stack = host.shadowRoot.children[1];
  const rate = stack?.children.find((child) => child.className === "item rate") ?? null;
  const contact = stack?.children.find((child) => child.tag === "fragment") ?? null;
  return { Footer, host, stack, rate, contact, button: contact?.children[0], popup: contact?.children[1] };
};

describe("resolveLanguage", () => {
  const { resolveLanguage } = setup().Footer.i18n;
  const cases = [
    ["a japanese tag", "ja-JP", "ja"],
    ["a portuguese tag", "pt-PT", "pt_BR"],
    ["an english tag", "en-GB", "en"],
    ["a german tag", "de", "de"],
    ["a korean tag", "ko-KR", "ko"],
    ["an underscore separated code", "zh_TW", "zh_TW"],
    ["traditional chinese by region", "zh-HK", "zh_TW"],
    ["traditional chinese by script", "zh-Hant-CN", "zh_TW"],
    ["simplified chinese by script", "zh-Hans-TW", "zh_CN"],
    ["a bare chinese tag", "zh", "zh_CN"],
    ["an unsupported language", "ru", "en"],
    ["an empty tag", "", "en"],
    ["a missing tag", undefined, "en"],
    ["an upper case tag", "JA", "ja"],
  ];
  for (const [name, tag, expected] of cases) {
    it(name, () => {
      assert.equal(resolveLanguage(tag), expected);
    });
  }
});

describe("render", () => {
  describe("外部環境", () => {
    it("a page outside an extension hides the footer", () => {
      const { host } = setup({ noApi: true });
      assert.equal(host.hidden, true);
    });

    it("a page with an extension shows contact and rate", () => {
      const { host, button, rate } = setup();
      assert.deepStrictEqual({ hidden: host.hidden, button: button.textContent, rate: rate.href }, {
        hidden: false, button: "お問い合わせ", rate: "https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop",
      });
    });
  });

  describe("ラベルの優先順", () => {
    it("an attribute wins over the extension locale", () => {
      const { button } = setup({ attributes: { "contact-label": "Ask us" }, messages: { kagayoiSupportContact: "From locale" } });
      assert.equal(button.textContent, "Ask us");
    });

    it("the extension locale wins over the built-in label", () => {
      const { button } = setup({ messages: { kagayoiSupportContact: "From locale" } });
      assert.equal(button.textContent, "From locale");
    });

    it("the built-in label follows the browser language", () => {
      const { button } = setup({ uiLanguage: "de" });
      assert.equal(button.textContent, "Support kontaktieren");
    });

    it("html lang wins over the browser language", () => {
      const { button } = setup({ htmlLang: "fr", uiLanguage: "de" });
      assert.equal(button.textContent, "Contacter le support");
    });

    it("the rate label follows the same order", () => {
      const { rate } = setup({ attributes: { "rate-label": "Stars?" } });
      assert.equal(rate.children[0].textContent, "Stars?");
    });
  });

  describe("評価ページの URL", () => {
    it("an https store-url attribute is used as is", () => {
      const { rate } = setup({ attributes: { "store-url": "https://example.com/reviews" } });
      assert.equal(rate.href, "https://example.com/reviews");
    });

    it("a store-url that is not https is ignored", () => {
      const { rate } = setup({ attributes: { "store-url": "http://example.com/reviews" } });
      assert.equal(rate.href, "https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop");
    });

    it("an Edge update url points at the Edge add-ons store", () => {
      const { rate } = setup({ manifest: { update_url: "https://edge.microsoft.com/extensionwebstorebase/v1/crx" } });
      assert.equal(rate.href, "https://microsoftedge.microsoft.com/addons/detail/abcdefghijklmnopabcdefghijklmnop");
    });

    it("Firefox uses the gecko id as the add-on slug", () => {
      const { rate } = setup({ baseUrl: "moz-extension://uuid/", manifest: { browser_specific_settings: { gecko: { id: "tool@example.com" } } } });
      assert.equal(rate.href, "https://addons.mozilla.org/firefox/addon/tool%40example.com/");
    });

    it("an amo-slug attribute wins over the gecko id", () => {
      const { rate } = setup({ baseUrl: "moz-extension://uuid/", attributes: { "amo-slug": "my-tool" }, manifest: { browser_specific_settings: { gecko: { id: "tool@example.com" } } } });
      assert.equal(rate.href, "https://addons.mozilla.org/firefox/addon/my-tool/");
    });

    it("Firefox without any slug has no rate link", () => {
      const { rate } = setup({ baseUrl: "moz-extension://uuid/" });
      assert.equal(rate, null);
    });

    it("a missing extension id has no rate link", () => {
      const { rate } = setup({ id: "" });
      assert.equal(rate, null);
    });
  });

  describe("表示する項目", () => {
    it("hide-contact leaves only the rate link", () => {
      const { stack } = setup({ attributes: { "hide-contact": "" } });
      assert.deepStrictEqual(stack.children.map((child) => child.className), ["item rate"]);
    });

    it("hide-rate leaves only the contact button", () => {
      const { stack } = setup({ attributes: { "hide-rate": "" } });
      assert.deepStrictEqual(stack.children.map((child) => child.tag), ["fragment"]);
    });

    it("nothing left to show hides the footer", () => {
      const { host } = setup({ attributes: { "hide-contact": "", "hide-rate": "" } });
      assert.equal(host.hidden, true);
    });

    it("a second render with the same language and labels keeps the first content", () => {
      const { host } = setup();
      const first = host.shadowRoot.children;
      host.render({ runtime: { id: "abcdefghijklmnopabcdefghijklmnop", getURL: (p) => `${EXTENSION_URL}${p}`, getManifest: () => ({}) }, i18n: { getMessage: () => "", getUILanguage: () => "ja" } });
      assert.equal(host.shadowRoot.children, first);
    });
  });

  describe("問い合わせポップアップへ渡す値", () => {
    it("the product id, the manifest name and the version", () => {
      const { popup } = setup({ attributes: { "product-id": " web-tool " }, manifest: { name: "Sample Tool", version: "1.2.3" } });
      assert.deepStrictEqual(popup.attributes, {
        lang: "ja", "hide-trigger": "", "product-id": "web-tool", "dialog-title": "お問い合わせ",
        "product-name": "Sample Tool", "app-version": "1.2.3",
      });
    });

    it("a localized manifest name is looked up in the locale", () => {
      const { popup } = setup({ manifest: { name: "__MSG_appName__", version: "1.2.3" }, messages: { appName: "Localized Tool" } });
      assert.equal(popup.attributes["product-name"], "Localized Tool");
    });

    it("a localized manifest name that cannot be resolved gives no product name", () => {
      const { popup } = setup({ manifest: { name: "__MSG_appName__", version: "1.2.3" } });
      assert.equal("product-name" in popup.attributes, false);
    });

    it("the product-name attribute wins over the manifest", () => {
      const { popup } = setup({ attributes: { "product-name": "Explicit" }, manifest: { name: "Sample Tool", version: "1.2.3" } });
      assert.equal(popup.attributes["product-name"], "Explicit");
    });

    it("optional attributes are passed on and the language keeps its BCP 47 form", () => {
      const { popup } = setup({
        htmlLang: "zh-TW",
        attributes: { "api-base": "https://api.example", "os-version": "11", locale: "zh-TW", diagnostics: "on", "firefox-data-consent": "", "app-version": "9.9.9", "dialog-title": "Help" },
      });
      assert.deepStrictEqual(popup.attributes, {
        lang: "zh-TW", "hide-trigger": "", "product-id": "", "dialog-title": "Help",
        "api-base": "https://api.example", "os-version": "11", locale: "zh-TW", diagnostics: "on",
        "firefox-data-consent": "", "app-version": "9.9.9",
      });
    });
  });
});
