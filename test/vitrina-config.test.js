"use strict";

/**
 * vitrina-config.test.js — webstore/vitrina/lib/config.mjs（設定の検証・文言の解決・色相・エスケープ）の純粋関数テスト。
 * loadConfig / readJson は一時フォルダーの小さな JSON だけを読む。
 */

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { LOCALES, compactMessages, defaultWorkDir, escapeHtml, hexToHue, loadConfig, readJson, resolveText, validateConfig } = require("../webstore/vitrina/lib/config.mjs");

/** すべての検査を通る最小の設定（テストごとに 1 点だけ変えて使う）。 */
const validConfig = () => {
  return {
    brand: "Acme",
    palette: { primary: "#336699", secondary: "#99cc33" },
    locales: ["en", "ja"],
    captures: [{ id: "main", kind: "popup", page: "popup.html" }],
    slides: [
      { layout: "hero", capture: "main", tagline: "Fast", chips: ["a"] },
      { layout: "feature", capture: "main", title: "Feature" },
      { layout: "wide", capture: "main", title: "Wide" },
    ],
    tiles: { tagline: "Short tagline", capture: "main" },
  };
};

describe("defaultWorkDir", () => {
  it("a Windows repo path goes under the temp folder as vitrina-<name>", () => {
    assert.equal(defaultWorkDir(String.raw`C:\Users\dev\Repo`, { platform: "win32", tmpdir: String.raw`C:\Temp` }), String.raw`C:\Temp\vitrina-Repo`);
  });

  it("a POSIX repo path goes under the temp folder as vitrina-<name>", () => {
    assert.equal(defaultWorkDir("/home/dev/proj", { platform: "linux", tmpdir: "/tmp" }), "/tmp/vitrina-proj");
  });

  it("a trailing slash on a POSIX repo path is ignored", () => {
    assert.equal(defaultWorkDir("/home/dev/proj/", { platform: "linux", tmpdir: "/tmp" }), "/tmp/vitrina-proj");
  });

  it("a Windows repo path written with forward slashes gives the same name", () => {
    assert.equal(defaultWorkDir("C:/Users/dev/Repo", { platform: "win32", tmpdir: String.raw`C:\Temp` }), String.raw`C:\Temp\vitrina-Repo`);
  });

  it("a repo name with a space is kept as is", () => {
    assert.equal(defaultWorkDir("/home/dev/my repo", { platform: "linux", tmpdir: "/tmp" }), "/tmp/vitrina-my repo");
  });

  it("a Windows drive root has an empty name", () => {
    assert.equal(defaultWorkDir("C:\\", { platform: "win32", tmpdir: String.raw`C:\Temp` }), String.raw`C:\Temp\vitrina-`);
  });

  it("a trailing backslash on a Windows repo path is ignored", () => {
    assert.equal(defaultWorkDir("C:\\Users\\dev\\Repo\\", { platform: "win32", tmpdir: String.raw`C:\Temp` }), String.raw`C:\Temp\vitrina-Repo`);
  });

  it("the POSIX root has an empty name", () => {
    assert.equal(defaultWorkDir("/", { platform: "linux", tmpdir: "/tmp" }), "/tmp/vitrina-");
  });

  it("darwin is treated as POSIX", () => {
    assert.equal(defaultWorkDir("/Users/dev/proj", { platform: "darwin", tmpdir: "/var/tmp" }), "/var/tmp/vitrina-proj");
  });

  it("a relative repo path is resolved before taking its name", () => {
    assert.equal(defaultWorkDir(".", { platform: process.platform === "win32" ? "win32" : "linux", tmpdir: path.parse(process.cwd()).root }), path.join(path.parse(process.cwd()).root, `vitrina-${path.basename(process.cwd())}`));
  });

  it("without options it uses the host temp folder", () => {
    const repo = path.resolve("repoX");
    assert.equal(defaultWorkDir(repo), path.join(os.tmpdir(), "vitrina-repoX"));
  });
});

describe("hexToHue", () => {
  const cases = [
    ["pure red", "#ff0000", 0],
    ["pure yellow (red and green tie, red wins)", "#ffff00", 60],
    ["pure green", "#00ff00", 120],
    ["pure cyan (green and blue tie, green wins)", "#00ffff", 180],
    ["pure blue", "#0000ff", 240],
    ["pure magenta (negative sector wraps)", "#ff00ff", 300],
    ["an orange (red max, green above blue)", "#ff8000", 30],
    ["a spring green (green max)", "#00ff80", 150],
    ["a violet (blue max)", "#8000ff", 270],
    ["an upper-case hex string", "#FF0000", 0],
    ["a hue that rounds up (33.88 gives 34)", "#ff9000", 34],
    ["a red tilted slightly toward blue wraps 360 to 0", "#ff0001", 0],
    ["a mid grey (no saturation)", "#808080", 0],
    ["black", "#000000", 0],
    ["white", "#ffffff", 0],
  ];
  for (const [name, hex, hue] of cases) {
    it(`${name}`, () => {
      assert.equal(hexToHue(hex), hue);
    });
  }

  for (const [name, value] of [["a colour name", "red"], ["a 3-digit hex", "#fff"], ["a 7-digit hex", "#ff00000"], ["an 8-digit hex (with alpha)", "#ff0000ff"], ["a hex without the hash", "ff0000"], ["a hex with a non-hex digit", "#gg0000"], ["a hex with surrounding spaces", " #ff0000 "], ["an empty string", ""]]) {
    it(`rejects ${name}`, () => {
      assert.throws(() => hexToHue(value), { message: `色は #RRGGBB で指定してください: ${value}` });
    });
  }
});

describe("compactMessages", () => {
  it("a plain message becomes { m }", () => {
    assert.deepStrictEqual(compactMessages({ hello: { message: "Hi" } }), { hello: { m: "Hi" } });
  });

  it("a message with placeholders keeps them as p", () => {
    const placeholders = { name: { content: "$1" } };
    assert.deepStrictEqual(compactMessages({ greet: { message: "Hi $NAME$", placeholders } }), { greet: { m: "Hi $NAME$", p: placeholders } });
  });

  it("an empty placeholders object still counts as placeholders", () => {
    assert.deepStrictEqual(compactMessages({ k: { message: "x", placeholders: {} } }), { k: { m: "x", p: {} } });
  });

  it("an empty message string is kept", () => {
    assert.deepStrictEqual(compactMessages({ k: { message: "" } }), { k: { m: "" } });
  });

  it("an entry whose message is not a string is dropped", () => {
    assert.deepStrictEqual(compactMessages({ k: { message: 5 } }), {});
  });

  it("an entry without a message is dropped", () => {
    assert.deepStrictEqual(compactMessages({ k: { description: "d" } }), {});
  });

  it("a null entry is dropped", () => {
    assert.deepStrictEqual(compactMessages({ k: null }), {});
  });

  it("only valid entries survive in a mixed object", () => {
    assert.deepStrictEqual(compactMessages({ a: { message: "A" }, b: {}, c: { message: "C" } }), { a: { m: "A" }, c: { m: "C" } });
  });

  it("an empty object gives an empty object", () => {
    assert.deepStrictEqual(compactMessages({}), {});
  });

  it("an entry that is a string is dropped", () => {
    assert.deepStrictEqual(compactMessages({ k: "text" }), {});
  });

  it("an array is read by index (current behaviour)", () => {
    assert.deepStrictEqual(compactMessages([{ message: "a" }]), { 0: { m: "a" } });
  });

  it("a null placeholders value is not kept", () => {
    assert.deepStrictEqual(compactMessages({ k: { message: "x", placeholders: null } }), { k: { m: "x" } });
  });

  for (const [name, value] of [["null", null], ["undefined", undefined], ["a string", "text"], ["a number", 7]]) {
    it(`${name} gives an empty object`, () => {
      assert.deepStrictEqual(compactMessages(value), {});
    });
  }
});

// 押し下げ判定: readJson / loadConfig は fs（一時フォルダーの実ファイル）を読むのが対象そのもの。
// 数バイトの JSON なので 1 件 1 ms 未満で、より速い層に置き直せない。検証の中身は validateConfig 側の純粋関数テストが覆う。
// → 残す。外へ出る依存（fs）の失敗（ENOENT・壊れた JSON）は下の各テストで返るものを確かめる。
describe("readJson / loadConfig (temp folder)", () => {
  let dir;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vitrina-config-test-"));
  });
  after(() => {
    fs.rmSync(dir, { recursive: true });
  });

  /** 設定ファイルを置き、repoRoot（= dir 内の専用フォルダー）を返す。 */
  function repoWith(name, config, { file = path.join("webstore", "store-assets.json") } = {}) {
    const root = path.join(dir, name);
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), JSON.stringify(config));
    return root;
  }

  it("readJson parses plain JSON", () => {
    const file = path.join(dir, "plain.json");
    fs.writeFileSync(file, '{"a":1}');
    assert.deepStrictEqual(readJson(file), { a: 1 });
  });

  it("readJson strips a leading BOM", () => {
    const file = path.join(dir, "bom.json");
    fs.writeFileSync(file, "\uFEFF" + '{"a":1}');
    assert.deepStrictEqual(readJson(file), { a: 1 });
  });

  it("readJson rejects invalid JSON", () => {
    const file = path.join(dir, "broken.json");
    fs.writeFileSync(file, "{oops");
    assert.throws(() => readJson(file), SyntaxError);
  });

  it("readJson rejects a missing file", () => {
    assert.throws(() => readJson(path.join(dir, "absent.json")), { code: "ENOENT" });
  });

  it("readJson rejects an empty file", () => {
    const file = path.join(dir, "empty.json");
    fs.writeFileSync(file, "");
    assert.throws(() => readJson(file), SyntaxError);
  });

  it("readJson keeps non-ASCII text", () => {
    const file = path.join(dir, "utf8.json");
    fs.writeFileSync(file, '{"a":"日本語 ✓"}');
    assert.deepStrictEqual(readJson(file), { a: "日本語 ✓" });
  });

  it("loadConfig reads webstore/store-assets.json under the repo root by default and fills every derived field", () => {
    const root = repoWith("default", validConfig());
    assert.deepStrictEqual(loadConfig(root), {
      ...validConfig(),
      configFile: path.join(root, "webstore", "store-assets.json"),
      repoRoot: root,
      extensionDir: path.resolve(root, "."),
      iconFile: path.join(root, "icons", "icon.svg"),
      fixturesDir: path.join(root, "webstore", "fixtures"),
    });
  });

  it("loadConfig resolves configured relative paths against the repo root", () => {
    const root = repoWith("custom", { ...validConfig(), extensionDir: "ext", icon: "art/logo.svg", fixturesDir: "fx" });
    const cfg = loadConfig(root);
    assert.deepStrictEqual({ extensionDir: cfg.extensionDir, iconFile: cfg.iconFile, fixturesDir: cfg.fixturesDir }, { extensionDir: path.join(root, "ext"), iconFile: path.join(root, "art", "logo.svg"), fixturesDir: path.join(root, "fx") });
  });

  it("loadConfig keeps an absolute icon path as it is", () => {
    const icon = path.join(dir, "elsewhere", "logo.svg");
    const root = repoWith("absicon", { ...validConfig(), icon });
    assert.equal(loadConfig(root).iconFile, icon);
  });

  it("loadConfig keeps an empty locale list written in the file", () => {
    const root = repoWith("nolocales", { ...validConfig(), locales: [] });
    assert.deepStrictEqual(loadConfig(root).locales, []);
  });

  it("loadConfig resolves a relative explicit config path against the current directory", () => {
    const root = repoWith("relative", validConfig());
    const other = path.join(root, "rel.json");
    fs.writeFileSync(other, JSON.stringify(validConfig()));
    assert.equal(loadConfig(root, path.relative(process.cwd(), other)).configFile, other);
  });

  it("loadConfig rejects a config file that is not valid JSON", () => {
    const root = repoWith("badjson", validConfig());
    fs.writeFileSync(path.join(root, "webstore", "store-assets.json"), "{oops");
    assert.throws(() => loadConfig(root), SyntaxError);
  });

  it("loadConfig defaults locales to all nine", () => {
    const { locales: _omitted, ...withoutLocales } = validConfig();
    const root = repoWith("alllocales", withoutLocales);
    assert.deepStrictEqual(loadConfig(root).locales, [...LOCALES]);
  });

  it("loadConfig keeps the locales written in the file", () => {
    const root = repoWith("somelocales", { ...validConfig(), locales: ["de"] });
    assert.deepStrictEqual(loadConfig(root).locales, ["de"]);
  });

  it("loadConfig reads an explicit config path instead of the default", () => {
    const root = repoWith("explicit", { ...validConfig(), brand: "Default" });
    const other = path.join(root, "other.json");
    fs.writeFileSync(other, JSON.stringify({ ...validConfig(), brand: "Other" }));
    const cfg = loadConfig(root, other);
    assert.deepStrictEqual({ brand: cfg.brand, configFile: cfg.configFile }, { brand: "Other", configFile: other });
  });

  it("loadConfig reports one validation error with the file name", () => {
    const root = repoWith("oneerror", { ...validConfig(), brand: "日本語" });
    const file = path.join(root, "webstore", "store-assets.json");
    assert.throws(() => loadConfig(root), { message: `${file} の検証に失敗しました:\n- brand は ASCII の英字ワードマークで指定してください` });
  });

  it("loadConfig joins several validation errors one per line", () => {
    const root = repoWith("twoerrors", { ...validConfig(), brand: "日本語", palette: {} });
    assert.throws(() => loadConfig(root), (error) => error.message.endsWith("\n- brand は ASCII の英字ワードマークで指定してください\n- palette.primary / secondary は #RRGGBB で指定してください"));
  });

  it("loadConfig rejects a missing config file", () => {
    assert.throws(() => loadConfig(path.join(dir, "norepo")), { code: "ENOENT" });
  });
});

describe("validateConfig", () => {
  /** 設定を 1 点だけ変えて、出るエラー全件を返す。 */
  const errorsOf = (change) => {
    const cfg = validConfig();
    change(cfg);
    return validateConfig(cfg);
  };

  it("a minimal valid config has no errors", () => {
    assert.deepStrictEqual(validateConfig(validConfig()), []);
  });

  describe("brand", () => {
    const message = "brand は ASCII の英字ワードマークで指定してください";
    for (const [name, value] of [["missing", undefined], ["empty", ""], ["Japanese", "日本語"], ["with a tab", "Ac\tme"], ["with DEL (0x7f)", "Ac\u007fme"], ["with a unit separator (0x1f)", "Ac\u001fme"], ["with an accent", "Café"]]) {
      it(`${name} is rejected`, () => {
        assert.deepStrictEqual(errorsOf((c) => (c.brand = value)), [message]);
      });
    }
    it("a name with a space is accepted", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.brand = "Acme Pro")), []);
    });
    it("the edges of printable ASCII (space and tilde) are accepted", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.brand = " ~")), []);
    });
  });

  describe("palette", () => {
    const message = "palette.primary / secondary は #RRGGBB で指定してください";
    it("missing palette is rejected", () => {
      assert.deepStrictEqual(errorsOf((c) => delete c.palette), [message]);
    });
    it("a primary that is not hex is rejected", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.palette.primary = "blue")), [message]);
    });
    it("a missing secondary is rejected", () => {
      assert.deepStrictEqual(errorsOf((c) => delete c.palette.secondary), [message]);
    });
    it("a 3-digit secondary is rejected", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.palette.secondary = "#abc")), [message]);
    });
    it("a missing primary is rejected", () => {
      assert.deepStrictEqual(errorsOf((c) => delete c.palette.primary), [message]);
    });
    it("a null palette is rejected", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.palette = null)), [message]);
    });
    it("a bad primary and a bad secondary give one error, not two", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.palette = { primary: "x", secondary: "y" })), [message]);
    });
    it("upper-case hex is accepted", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.palette.primary = "#ABCDEF")), []);
    });
  });

  describe("locales", () => {
    it("an unsupported locale is rejected by name", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.locales = ["en", "xx"])), ["未対応のロケール: xx"]);
    });
    it("every supported locale is accepted", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.locales = [...LOCALES])), []);
    });
    it("an empty locale list is accepted", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.locales = [])), []);
    });
    it("every unsupported locale is reported, in order", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.locales = ["xx", "en", "yy"])), ["未対応のロケール: xx", "未対応のロケール: yy"]);
    });
    it("a locale in the wrong case is unsupported", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.locales = ["EN"])), ["未対応のロケール: EN"]);
    });
    it("locales written as a string are read character by character (current behaviour)", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.locales = "en")), ["未対応のロケール: e", "未対応のロケール: n"]);
    });
  });

  describe("captures", () => {
    const withCapture = (extra) => errorsOf((c) => c.captures.push(extra));
    it("a capture without an id is rejected", () => {
      assert.deepStrictEqual(withCapture({ kind: "popup", page: "p.html" }), ["captures[].id が必要です"]);
    });
    it("a duplicated id is rejected", () => {
      assert.deepStrictEqual(withCapture({ id: "main", kind: "popup", page: "p.html" }), ["captures の id が重複: main"]);
    });
    it("a kind other than popup or page is rejected", () => {
      assert.deepStrictEqual(withCapture({ id: "b", kind: "tab" }), ["captures[b].kind は popup か page"]);
    });
    it("a popup without a page is rejected", () => {
      assert.deepStrictEqual(withCapture({ id: "b", kind: "popup" }), ["captures[b].page（拡張内のパス）が必要です"]);
    });
    it("a page capture without a url is rejected", () => {
      assert.deepStrictEqual(withCapture({ id: "b", kind: "page", fixture: "f.html" }), ["captures[b] は url と fixture が必要です"]);
    });
    it("a page capture without a fixture is rejected", () => {
      assert.deepStrictEqual(withCapture({ id: "b", kind: "page", url: "https://example.com/" }), ["captures[b] は url と fixture が必要です"]);
    });
    it("a page capture with url and fixture is accepted", () => {
      assert.deepStrictEqual(withCapture({ id: "b", kind: "page", url: "https://example.com/", fixture: "f.html" }), []);
    });
    it("a capture with nothing in it reports the missing id and the kind under an undefined label", () => {
      assert.deepStrictEqual(withCapture({}), ["captures[].id が必要です", "captures[undefined].kind は popup か page"]);
    });
    it("a page capture missing both url and fixture is one error", () => {
      assert.deepStrictEqual(withCapture({ id: "b", kind: "page" }), ["captures[b] は url と fixture が必要です"]);
    });
    it("a popup capture with a page is accepted", () => {
      assert.deepStrictEqual(withCapture({ id: "b", kind: "popup", page: "options.html" }), []);
    });
    it("captures that are not an array count as none, so references to them fail", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.captures = "main")), ["slides[0].capture が captures に無い: main", "slides[1].capture が captures に無い: main", "slides[2].capture が captures に無い: main", "tiles.capture が captures に無い: main"]);
    });
  });

  describe("slide count", () => {
    const base = validConfig().slides;
    const withCount = (n) => errorsOf((c) => (c.slides = Array.from({ length: n }, (_, i) => base[Math.min(i, 2)].layout === "hero" && i > 0 ? base[1] : base[Math.min(i, 2)])));
    it("2 slides are rejected", () => {
      assert.deepStrictEqual(withCount(2), ["slides は 3〜5 枚（現在 2）"]);
    });
    it("3 slides are accepted", () => {
      assert.deepStrictEqual(withCount(3), []);
    });
    it("5 slides are accepted", () => {
      assert.deepStrictEqual(withCount(5), []);
    });
    it("6 slides are rejected", () => {
      assert.deepStrictEqual(withCount(6), ["slides は 3〜5 枚（現在 6）"]);
    });
    it("slides that are not an array count as 0", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.slides = "x")), ["slides は 3〜5 枚（現在 0）"]);
    });
  });

  describe("slide layouts", () => {
    const slideErrors = (index, change) =>
      errorsOf((c) => {
        change(c.slides[index], c);
      });
    it("an unknown layout is rejected", () => {
      assert.deepStrictEqual(slideErrors(1, (s) => (s.layout = "grid")), ["slides[1].layout は hero/feature/wide/steps"]);
    });
    it("a non-steps slide pointing at an unknown capture is rejected", () => {
      assert.deepStrictEqual(slideErrors(1, (s) => (s.capture = "nope")), ["slides[1].capture が captures に無い: nope"]);
    });
    it("a steps slide needs no capture", () => {
      assert.deepStrictEqual(slideErrors(2, (s) => Object.assign(s, { layout: "steps", capture: undefined, steps: [1, 2, 3] })), []);
    });
    it("a steps slide pointing at an unknown capture is fine", () => {
      assert.deepStrictEqual(slideErrors(2, (s) => Object.assign(s, { layout: "steps", capture: "nope", steps: [1, 2, 3] })), []);
    });
    it("a steps slide without a title is rejected", () => {
      assert.deepStrictEqual(slideErrors(2, (s) => Object.assign(s, { layout: "steps", capture: undefined, title: undefined, steps: [1, 2, 3] })), ["slides[2].title が必要"]);
    });
    it("the errors of one slide come in the order of the checks", () => {
      assert.deepStrictEqual(slideErrors(1, (s) => Object.assign(s, { layout: "hero", capture: "nope", title: undefined, bullets: ["a", "b", "c", "d"] })), ["slides[1].capture が captures に無い: nope", "slides[1]: hero は 1 枚目だけ", "slides[1]: hero は tagline と chips（1〜3）が必要", "slides[1].bullets は 3 つまで"]);
    });
    it("the errors of several slides keep the slide order", () => {
      assert.deepStrictEqual(errorsOf((c) => { c.slides[1].title = undefined; c.slides[2].title = undefined; }), ["slides[1].title が必要", "slides[2].title が必要"]);
    });
    it("a hero slide that is not first is rejected", () => {
      assert.deepStrictEqual(slideErrors(1, (s) => Object.assign(s, { layout: "hero", tagline: "t", chips: ["a"] })), ["slides[1]: hero は 1 枚目だけ"]);
    });
    it("a hero slide without a tagline is rejected", () => {
      assert.deepStrictEqual(slideErrors(0, (s) => delete s.tagline), ["slides[0]: hero は tagline と chips（1〜3）が必要"]);
    });
    it("a hero slide with chips that are not an array is rejected", () => {
      assert.deepStrictEqual(slideErrors(0, (s) => (s.chips = "a")), ["slides[0]: hero は tagline と chips（1〜3）が必要"]);
    });
    it("a hero slide with no chips is rejected", () => {
      assert.deepStrictEqual(slideErrors(0, (s) => (s.chips = [])), ["slides[0]: hero は tagline と chips（1〜3）が必要"]);
    });
    it("a hero slide with 4 chips is rejected", () => {
      assert.deepStrictEqual(slideErrors(0, (s) => (s.chips = ["a", "b", "c", "d"])), ["slides[0]: hero は tagline と chips（1〜3）が必要"]);
    });
    it("a hero slide with 3 chips is accepted", () => {
      assert.deepStrictEqual(slideErrors(0, (s) => (s.chips = ["a", "b", "c"])), []);
    });
    it("a hero slide needs no title", () => {
      assert.deepStrictEqual(slideErrors(0, (s) => delete s.title), []);
    });
    it("a non-hero slide without a title is rejected", () => {
      assert.deepStrictEqual(slideErrors(1, (s) => delete s.title), ["slides[1].title が必要"]);
    });
    it("4 bullets are rejected", () => {
      assert.deepStrictEqual(slideErrors(1, (s) => (s.bullets = ["a", "b", "c", "d"])), ["slides[1].bullets は 3 つまで"]);
    });
    it("3 bullets are accepted", () => {
      assert.deepStrictEqual(slideErrors(1, (s) => (s.bullets = ["a", "b", "c"])), []);
    });
    for (const [name, steps] of [["missing", undefined], ["not an array", "abc"], ["2 items", [1, 2]], ["4 items", [1, 2, 3, 4]]]) {
      it(`a steps slide with steps ${name} is rejected`, () => {
        assert.deepStrictEqual(slideErrors(2, (s) => Object.assign(s, { layout: "steps", steps })), ["slides[2].steps は 3 つ"]);
      });
    }
  });

  describe("ignoreSameAsEn", () => {
    it("an absent list is accepted", () => {
      assert.deepStrictEqual(errorsOf(() => {}), []);
    });
    it("a list of non-empty strings is accepted", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.ignoreSameAsEn = ["Open settings", ".selector"])), []);
    });
    it("an empty list is accepted", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.ignoreSameAsEn = [])), []);
    });
    const message = "ignoreSameAsEn は空でない文字列（文言そのものか CSS セレクター）の配列";
    for (const [name, value] of [["a string instead of a list", "text"], ["null", null], ["an empty string", [""]], ["a blank string", ["  "]], ["a number", [1]], ["a valid text followed by a bad one", ["ok", ""]]]) {
      it(`${name} is rejected`, () => {
        assert.deepStrictEqual(errorsOf((c) => (c.ignoreSameAsEn = value)), [message]);
      });
    }
  });

  describe("tiles", () => {
    const message = "tiles.tagline は英語 1 行 40 字以内";
    it("missing tiles give both the tagline and the capture error", () => {
      assert.deepStrictEqual(errorsOf((c) => delete c.tiles), [message, "tiles.capture が captures に無い: undefined"]);
    });
    it("a tagline that is not a string is rejected", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.tiles.tagline = 5)), [message]);
    });
    it("an empty tagline is rejected", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.tiles.tagline = "")), [message]);
    });
    it("a 1-character tagline is accepted", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.tiles.tagline = "a")), []);
    });
    it("a 40-character tagline is accepted", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.tiles.tagline = "a".repeat(40))), []);
    });
    it("a 41-character tagline is rejected", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.tiles.tagline = "a".repeat(41))), [message]);
    });
    it("40 astral characters (80 UTF-16 units) are accepted because they count as characters", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.tiles.tagline = "😀".repeat(40))), []);
    });
    it("a tile capture that is not in captures is rejected", () => {
      assert.deepStrictEqual(errorsOf((c) => (c.tiles.capture = "nope")), ["tiles.capture が captures に無い: nope"]);
    });
  });
});

describe("resolveText", () => {
  const messages = {
    en: { title: { message: "Hello" }, withPh: { message: "Hi $NAME$", placeholders: { name: { content: "$1" } } }, dollarName: { message: "Hi $NAME$" }, dollarOne: { message: "Pay $1" }, dollarZero: { message: "Pay $0" }, dollarDouble: { message: "Pay $$" }, onlyPh: { message: "Plain", placeholders: {} }, lone: { message: "costs $ABC" }, bad: { message: 5 } },
    ja: { title: { message: "こんにちは" } },
  };

  it("a plain string is shared by every locale", () => {
    assert.equal(resolveText("Vuora", { locale: "ja", messages }), "Vuora");
  });

  it("an empty string is returned as is", () => {
    assert.equal(resolveText("", { locale: "ja", messages }), "");
  });

  it("a { msg } value reads the message of the locale", () => {
    assert.equal(resolveText({ msg: "title" }, { locale: "ja", messages }), "こんにちは");
  });

  it("a { msg } value works for en too", () => {
    assert.equal(resolveText({ msg: "title" }, { locale: "en", messages }), "Hello");
  });

  it("a { msg } value with a key missing in that locale is rejected (no English fallback)", () => {
    assert.throws(() => resolveText({ msg: "dollarName" }, { locale: "ja", messages }), /_locales\/ja に message が無い: dollarName/);
  });

  it("a { msg } value in a locale that has no messages is rejected", () => {
    assert.throws(() => resolveText({ msg: "title" }, { locale: "de", messages }), /_locales\/de に message が無い: title/);
  });

  it("a { msg } value with no messages at all is rejected", () => {
    assert.throws(() => resolveText({ msg: "title" }, { locale: "en", messages: undefined }), /message が無い: title/);
  });

  it("a { msg } entry whose message is not a string is rejected", () => {
    assert.throws(() => resolveText({ msg: "bad" }, { locale: "en", messages }), /message が無い: bad/);
  });

  it("a message with a placeholders block is rejected", () => {
    assert.throws(() => resolveText({ msg: "withPh" }, { locale: "en", messages }), /placeholders を含む message は画像に使えません: withPh/);
  });

  it("a message with a $NAME$ token is rejected", () => {
    assert.throws(() => resolveText({ msg: "dollarName" }, { locale: "en", messages }), /placeholders を含む/);
  });

  it("a message with a $1 token is rejected", () => {
    assert.throws(() => resolveText({ msg: "dollarOne" }, { locale: "en", messages }), /placeholders を含む/);
  });

  it("a message with $0 is not a placeholder", () => {
    assert.equal(resolveText({ msg: "dollarZero" }, { locale: "en", messages }), "Pay $0");
  });

  it("a message with a placeholders block but no token is still rejected", () => {
    assert.throws(() => resolveText({ msg: "onlyPh" }, { locale: "en", messages }), /placeholders を含む/);
  });

  it("a message with a double dollar sign is not a placeholder", () => {
    assert.equal(resolveText({ msg: "dollarDouble" }, { locale: "en", messages }), "Pay $$");
  });

  it("a message with a lone $ and no closing $ is not a placeholder", () => {
    assert.equal(resolveText({ msg: "lone" }, { locale: "en", messages }), "costs $ABC");
  });

  it("a per-locale object gives the text of the locale", () => {
    assert.equal(resolveText({ en: "Hello", ja: "やあ" }, { locale: "ja", messages }), "やあ");
  });

  it("a per-locale object without that locale is rejected (no English fallback)", () => {
    assert.throws(() => resolveText({ en: "Hello" }, { locale: "ja", messages }), /ja の文言が無い（英語へ代替しません）: \{"en":"Hello"\}/);
  });

  it("a per-locale object with an empty text is rejected", () => {
    assert.throws(() => resolveText({ en: "Hello", ja: "" }, { locale: "ja", messages }), /ja の文言が無い/);
  });

  it("a per-locale object with a non-string text is rejected", () => {
    assert.throws(() => resolveText({ ja: 5 }, { locale: "ja", messages }), /ja の文言が無い/);
  });

  it("a { msg } value whose msg is not a string falls through to the per-locale form", () => {
    assert.throws(() => resolveText({ msg: 5 }, { locale: "ja", messages }), /ja の文言が無い/);
  });

  it("the value shown in a per-locale error is cut at 80 characters", () => {
    const value = { en: "x".repeat(200) };
    assert.throws(() => resolveText(value, { locale: "ja", messages }), (error) => error.message.endsWith(`: ${JSON.stringify(value).slice(0, 80)}`));
  });

  for (const [name, value, shown] of [["null", null, "null"], ["a number", 5, "5"], ["undefined", undefined, undefined]]) {
    it(`${name} is rejected as a bad format`, () => {
      assert.throws(() => resolveText(value, { locale: "en", messages }), { message: `文言の形式が不正です: ${shown}` });
    });
  }
});

describe("escapeHtml", () => {
  const cases = [
    ["an ampersand", "a&b", "a&amp;b"],
    ["a less-than sign", "a<b", "a&lt;b"],
    ["a greater-than sign", "a>b", "a&gt;b"],
    ["a double quote", 'a"b', "a&quot;b"],
    ["a single quote", "a'b", "a&#39;b"],
    ["all five together", `&<>"'`, "&amp;&lt;&gt;&quot;&#39;"],
    ["an already escaped entity (escaped again)", "&amp;", "&amp;amp;"],
    ["text with nothing to escape", "plain text", "plain text"],
    ["non-ASCII text", "日本語 ✓", "日本語 ✓"],
    ["an empty string", "", ""],
  ];
  for (const [name, input, expected] of cases) {
    it(`${name}`, () => {
      assert.equal(escapeHtml(input), expected);
    });
  }

  for (const [name, input, expected] of [["a number", 42, "42"], ["null", null, "null"], ["undefined", undefined, "undefined"]]) {
    it(`${name} is turned into text first`, () => {
      assert.equal(escapeHtml(input), expected);
    });
  }
});
