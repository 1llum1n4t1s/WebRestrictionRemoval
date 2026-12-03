"use strict";
// 表示言語の切り替え（Localizer。共通モジュール src/shared/ui-localizer.js）。chrome.i18n を差し替え、選んだ言語を優先し、無ければ標準へ戻すことを検証する。
// 純粋関数（LANGUAGES / normalizeCode / toTag / compact / format）は直接、差し替え（install・apply・load）は chrome.i18n / storage の偽物越しに見る。
// t / save / clear / onChange / 文書への反映は localizer-document.test.js が見る。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../src/shared/ui-localizer.js"), "utf8");
/** vm 内で作られた値（別 realm の Object / Array）を比較用に素のオブジェクトへ写す。 */
const plain = (value) => JSON.parse(JSON.stringify(value));

const load = ({ stored = {}, native = {} } = {}) => {
  const listeners = [];
  const data = { ...stored };
  const chrome = {
    i18n: {
      getMessage: (key, subs) => (key in native ? `native:${key}:${[].concat(subs ?? []).join(",")}` : ""),
      getUILanguage: () => "ja",
    },
    storage: {
      local: { get: async (keys) => Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]])) },
      onChanged: { addListener: (fn) => listeners.push(fn) },
    },
  };
  const context = vm.createContext({ chrome });
  vm.runInContext(source, context);
  return {
    chrome, context, Localizer: context.Localizer, StorageKeys: context.StorageKeys,
    async change(patch) { Object.assign(data, patch); for (const fn of listeners) fn(Object.fromEntries(Object.keys(patch).map((k) => [k, {}])), "local"); await new Promise(setImmediate); },
  };
};

/** 拡張の更新後（版 2.0.0）の Service Worker。storage への書き込みを written に残し、messages.json は fetchOk のときだけ返す。 */
const loadAfterUpdate = async ({ stored, fetchOk = true }) => {
  const written = {};
  const data = { ...stored };
  const chrome = {
    i18n: { getMessage: () => "", getUILanguage: () => "ja" },
    runtime: { getManifest: () => ({ version: "2.0.0" }), getURL: (p) => `chrome-extension://x/${p}` },
    storage: {
      local: {
        get: async (keys) => Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]])),
        set: async (patch) => { Object.assign(data, patch); Object.assign(written, patch); },
      },
      onChanged: { addListener() {} },
    },
  };
  const fetch = async (url) => ({ ok: fetchOk && url.endsWith("/_locales/de/messages.json"), json: async () => ({ fresh: { message: "Neu" } }) });
  const context = vm.createContext({ chrome, location: { href: "chrome-extension://x/src/background/background.js" }, fetch });
  vm.runInContext(source, context);
  await context.Localizer.ready;
  return { chrome, written, Localizer: context.Localizer };
};

const messages = (Localizer) => Localizer.compact({
  hello: { message: "Hallo", description: "x" },
  withArg: { message: "Datei $1 von $2" },
  named: { message: "Hallo $USER$, $1", placeholders: { user: { content: "$1" } } },
  money: { message: "Preis: $$5" },
});

describe("Localizer.LANGUAGES", () => {
  it("9 言語を Toolport と同じ順で定義する", () => {
    const { Localizer } = load();
    assert.deepStrictEqual(plain(Localizer.LANGUAGES.map((l) => l.code)), ["en", "ja", "zh_CN", "zh_TW", "ko", "es", "fr", "de", "pt_BR"]);
  });
});

describe("Localizer.normalizeCode", () => {
  const { Localizer } = load();
  it("対応する言語コードはそのまま返す", () => {
    assert.equal(Localizer.normalizeCode("ko"), "ko");
  });
  for (const [name, bad] of [["未対応のコード", "xx"], ["ハイフン区切り", "zh-CN"], ["空文字", ""], ["null", null], ["undefined", undefined], ["数値", 3]]) {
    it(`${name}は null`, () => {
      assert.equal(Localizer.normalizeCode(bad), null);
    });
  }
});

describe("Localizer.toTag", () => {
  it("zh_CN は zh-CN", () => {
    assert.equal(load().Localizer.toTag("zh_CN"), "zh-CN");
  });
});

describe("Localizer.compact", () => {
  const { Localizer } = load();
  it("description を捨てて { m } にする", () => {
    assert.deepStrictEqual(plain(Localizer.compact({ hello: { message: "Hallo", description: "x" } })), { hello: { m: "Hallo" } });
  });

  it("placeholders は p として残す", () => {
    assert.deepStrictEqual(plain(Localizer.compact({ named: { message: "Hi $U$", placeholders: { u: { content: "$1" } } } })), { named: { m: "Hi $U$", p: { u: { content: "$1" } } } });
  });

  it("message が文字列でないキーは捨てる", () => {
    assert.deepStrictEqual(plain(Localizer.compact({ a: { message: 3 }, b: {}, c: null, d: { message: "ok" } })), { d: { m: "ok" } });
  });

  for (const [name, input] of [["null", null], ["文字列", "text"], ["undefined", undefined]]) {
    it(`${name}の入力は空の辞書`, () => {
      assert.deepStrictEqual(plain(Localizer.compact(input)), {});
    });
  }
});

describe("Localizer.format", () => {
  const { Localizer } = load();
  it("引数が無ければ $1 は空", () => {
    assert.equal(Localizer.format({ m: "Datei $1" }), "Datei ");
  });

  it("配列の引数を $1 $2 に順に差し込む", () => {
    assert.equal(Localizer.format({ m: "Datei $1 von $2" }, ["a.txt", "3"]), "Datei a.txt von 3");
  });

  it("配列でない引数は $1 になる", () => {
    assert.equal(Localizer.format({ m: "Datei $1" }, "a.txt"), "Datei a.txt");
  });

  it("足りない引数は空", () => {
    assert.equal(Localizer.format({ m: "Datei $1 von $2" }, "a.txt"), "Datei a.txt von ");
  });

  it("null の引数は無いものとして扱う", () => {
    assert.equal(Localizer.format({ m: "Datei $1" }, null), "Datei ");
  });

  it("$10 は $1 のあとに 0", () => {
    assert.equal(Localizer.format({ m: "$10" }, ["a"]), "a0");
  });

  it("$$ はドル記号", () => {
    assert.equal(Localizer.format({ m: "Preis: $$5" }), "Preis: $5");
  });

  it("placeholders の $1 を引数で展開する", () => {
    assert.equal(Localizer.format({ m: "Hallo $USER$, $1", p: { user: { content: "$1" } } }, "Yuro"), "Hallo Yuro, Yuro");
  });

  it("placeholders の名前は大文字小文字を区別しない", () => {
    assert.equal(Localizer.format({ m: "$user$ / $USER$", p: { User: { content: "x" } } }), "x / x");
  });

  it("placeholders の名前の正規表現記号は文字として扱う", () => {
    assert.equal(Localizer.format({ m: "$a.b$ $axb$", p: { "a.b": { content: "X" } } }), "X $axb$");
  });

  it("content の無い placeholders は空", () => {
    assert.equal(Localizer.format({ m: "[$U$]", p: { u: {} } }), "[]");
  });

  it("placeholders に置いた $ の並びは再度展開しない", () => {
    assert.equal(Localizer.format({ m: "$U$", p: { u: { content: "$$" } } }), "$");
  });
});

describe("Localizer の getMessage の差し替え", () => {
  const withDictionary = async () => {
    const h = load({ stored: { uiLanguage: "de", uiMessages: messages(load().Localizer) } });
    await h.Localizer.ready;
    return h;
  };

  describe("選んだ言語に文言がある", () => {
    it("キーの文言を返す", async () => {
      const h = await withDictionary();
      assert.equal(h.chrome.i18n.getMessage("hello"), "Hallo");
    });

    it("差し込みを展開する", async () => {
      const h = await withDictionary();
      assert.equal(h.chrome.i18n.getMessage("withArg", ["a.txt", "3"]), "Datei a.txt von 3");
    });

    it("getUILanguage は選んだ言語のタグ", async () => {
      const h = await withDictionary();
      assert.equal(h.chrome.i18n.getUILanguage(), "de");
    });
  });

  describe("ブラウザ標準へ戻す", () => {
    const native = { hello: 1, other: 1 };
    for (const [name, stored] of [
      ["未選択", {}],
      ["不正な言語コード", { uiLanguage: "xx", uiMessages: {} }],
      ["辞書が無い", { uiLanguage: "de" }],
      ["言語コードが無い", { uiMessages: { hello: { m: "Hallo" } } }],
    ]) {
      it(`${name}なら getMessage は標準の文言`, async () => {
        const h = load({ stored, native });
        await h.Localizer.ready;
        assert.equal(h.chrome.i18n.getMessage("hello"), "native:hello:");
      });

      it(`${name}なら getUILanguage は標準`, async () => {
        const h = load({ stored, native });
        await h.Localizer.ready;
        assert.equal(h.chrome.i18n.getUILanguage(), "ja");
      });
    }

    it("選んだ言語に無いキーは標準へ", async () => {
      const h = load({ stored: { uiLanguage: "de", uiMessages: { hello: { m: "Hallo" } } }, native });
      await h.Localizer.ready;
      assert.equal(h.chrome.i18n.getMessage("other", ["x"]), "native:other:x");
    });
  });

  describe("storage の変更", () => {
    it("言語の選択が後から反映される（文言）", async () => {
      const h = load({ native: { hello: 1 } });
      await h.Localizer.ready;
      await h.change({ uiLanguage: "fr", uiMessages: { hello: { m: "Bonjour" } } });
      assert.equal(h.chrome.i18n.getMessage("hello"), "Bonjour");
    });

    it("言語の選択が後から反映される（code）", async () => {
      const h = load({ native: { hello: 1 } });
      await h.Localizer.ready;
      await h.change({ uiLanguage: "fr", uiMessages: { hello: { m: "Bonjour" } } });
      assert.equal(h.Localizer.code, "fr");
    });

    it("自動へ戻すと標準の文言に戻る", async () => {
      const h = load({ native: { hello: 1 }, stored: { uiLanguage: "fr", uiMessages: { hello: { m: "Bonjour" } } } });
      await h.Localizer.ready;
      await h.change({ uiLanguage: undefined, uiMessages: undefined });
      assert.equal(h.chrome.i18n.getMessage("hello"), "native:hello:");
    });

    it("自動へ戻すと code は null", async () => {
      const h = load({ native: { hello: 1 }, stored: { uiLanguage: "fr", uiMessages: { hello: { m: "Bonjour" } } } });
      await h.Localizer.ready;
      await h.change({ uiLanguage: undefined, uiMessages: undefined });
      assert.equal(h.Localizer.code, null);
    });
  });
});

describe("Localizer.ensureFresh（更新後）", () => {
  const OLD = { uiLanguage: "de", uiMessages: { old: { m: "Alt" } }, uiMessagesVersion: "1.0.0" };

  it("更新前は新しいキーが無く標準へ戻る", async () => {
    const h = await loadAfterUpdate({ stored: OLD });
    assert.equal(h.chrome.i18n.getMessage("fresh"), "");
  });

  it("版の違う辞書を messages.json から作り直して書く", async () => {
    const h = await loadAfterUpdate({ stored: OLD });
    await h.Localizer.ensureFresh();
    assert.deepStrictEqual(plain(h.written), { uiLanguage: "de", uiMessages: { fresh: { m: "Neu" } }, uiMessagesVersion: "2.0.0" });
  });

  it("作り直したあとは選んだ言語の新しいキーが出る", async () => {
    const h = await loadAfterUpdate({ stored: OLD });
    await h.Localizer.ensureFresh();
    assert.equal(h.chrome.i18n.getMessage("fresh"), "Neu");
  });

  it("版が同じなら何も書かない", async () => {
    const h = await loadAfterUpdate({ stored: { ...OLD, uiMessagesVersion: "2.0.0" } });
    await h.Localizer.ensureFresh();
    assert.deepStrictEqual(plain(h.written), {});
  });

  it("版が同じでも辞書が無ければ作り直す", async () => {
    const h = await loadAfterUpdate({ stored: { uiLanguage: "de", uiMessagesVersion: "2.0.0" } });
    await h.Localizer.ensureFresh();
    assert.deepStrictEqual(plain(h.written), { uiLanguage: "de", uiMessages: { fresh: { m: "Neu" } }, uiMessagesVersion: "2.0.0" });
  });

  it("作り直しを2回続けても書き込みは1回分", async () => {
    const h = await loadAfterUpdate({ stored: OLD });
    await h.Localizer.ensureFresh();
    for (const key of Object.keys(h.written)) delete h.written[key];
    await h.Localizer.ensureFresh();
    assert.deepStrictEqual(plain(h.written), {});
  });

  it("messages.json を取得できなければ書かず、保存済みの辞書で続ける", async () => {
    const h = await loadAfterUpdate({ stored: OLD, fetchOk: false });
    await h.Localizer.ensureFresh();
    assert.deepStrictEqual(plain(h.written), {});
  });

  it("言語を選んでいなければ何も書かない", async () => {
    const h = await loadAfterUpdate({ stored: {} });
    await h.Localizer.ensureFresh();
    assert.deepStrictEqual(plain(h.written), {});
  });
});

describe("Localizer の読み込み（実行環境）", () => {
  it("差し替えが効かない環境では、選んだ言語を名乗らずブラウザ標準のまま動かす", async () => {
    const frozen = Object.freeze({ getMessage: () => "native", getUILanguage: () => "ja" });
    const chrome = {
      i18n: frozen,
      storage: {
        local: { get: async () => ({ uiLanguage: "de", uiMessages: { hello: { m: "Hallo" } } }) },
        onChanged: { addListener() {} },
      },
    };
    const context = vm.createContext({ chrome });
    vm.runInContext(source, context);
    await context.Localizer.ready;
    assert.deepStrictEqual(
      { installed: context.Localizer.installed, code: context.Localizer.code, message: chrome.i18n.getMessage("hello") },
      { installed: false, code: null, message: "native" },
    );
  });

  it("chrome が無い環境（テスト・サービスワーカー外）でも読み込みで throw せず、言語は自動", async () => {
    const context = vm.createContext({});
    vm.runInContext(source, context);
    await context.Localizer.ready;
    assert.equal(context.Localizer.code, null);
  });

  it("storage.onChanged の登録が失敗しても保存済みの言語で動く", async () => {
    const chrome = {
      i18n: { getMessage: () => "", getUILanguage: () => "ja" },
      storage: {
        local: { get: async () => ({ uiLanguage: "de", uiMessages: { hello: { m: "Hallo" } } }) },
        onChanged: { addListener() { throw new Error("document destroyed"); } },
      },
    };
    const context = vm.createContext({ chrome });
    vm.runInContext(source, context);
    await context.Localizer.ready;
    assert.equal(chrome.i18n.getMessage("hello"), "Hallo");
  });

  it("chrome と browser が別の i18n でも、両方で選んだ言語を使う", async () => {
    const makeI18n = () => ({ getMessage: () => "", getUILanguage: () => "ja" });
    const chrome = { i18n: makeI18n(), storage: { local: { get: async () => ({ uiLanguage: "de", uiMessages: { hello: { m: "Hallo" } } }) }, onChanged: { addListener() {} } } };
    const browser = { i18n: makeI18n() };
    const context = vm.createContext({ chrome, browser });
    vm.runInContext(source, context);
    await context.Localizer.ready;
    assert.deepStrictEqual({ chrome: chrome.i18n.getMessage("hello"), browser: browser.i18n.getMessage("hello") }, { chrome: "Hallo", browser: "Hallo" });
  });

  it("storage が無い環境でも t は標準の文言を返す", async () => {
    const chrome = { i18n: { getMessage: (key) => `native:${key}`, getUILanguage: () => "ja" } };
    const context = vm.createContext({ chrome });
    vm.runInContext(source, context);
    await context.Localizer.ready;
    assert.equal(context.Localizer.t("hello"), "native:hello");
  });
});
