"use strict";

/**
 * vitrina-checks.test.js — webstore/vitrina/lib/checks.mjs の検査ロジックのテスト。
 * detectFontMismatches / detectUiDefects は純粋関数。checkOne は非公開なので、
 * 一時フォルダーに置いたタイル画像（IHDR だけの PNG・JPEG ヘッダー）を verifyImages へ渡して確かめる。
 */

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { detectFontMismatches, detectUiDefects, verifyImages } = require("../webstore/vitrina/lib/checks.mjs");
const { headerOnlyPng, jpegSof, JPEG_SOI } = require("./_vitrina-png.js");

describe("detectFontMismatches", () => {
  const yahei = { family: "Microsoft YaHei UI", glyphs: 3 };
  const run = (overrides) => detectFontMismatches({ locale: "ja", text: "日本語", fonts: [yahei], ...overrides });

  it("a Japanese text drawn with a Simplified-Chinese font is reported", () => {
    assert.deepStrictEqual(run({}), [{ kind: "font-mismatch", text: "日本語", detail: "Microsoft YaHei UI（zh_CN 向け・3 グリフ）" }]);
  });

  it("a Korean text drawn with a Japanese font is reported with the font's language", () => {
    assert.deepStrictEqual(run({ locale: "ko", text: "한국어", fonts: [{ family: "Noto Sans JP", glyphs: 3 }] }), [{ kind: "font-mismatch", text: "한국어", detail: "Noto Sans JP（ja 向け・3 グリフ）" }]);
  });

  it("a Traditional-Chinese text drawn with a Korean font is reported", () => {
    assert.deepStrictEqual(run({ locale: "zh_TW", text: "繁體", fonts: [{ family: "Malgun Gothic", glyphs: 2 }] }), [{ kind: "font-mismatch", text: "繁體", detail: "Malgun Gothic（ko 向け・2 グリフ）" }]);
  });

  it("a Simplified-Chinese text drawn with a Traditional-Chinese font is reported", () => {
    assert.deepStrictEqual(run({ locale: "zh_CN", text: "简体", fonts: [{ family: "Microsoft JhengHei UI", glyphs: 2 }] }), [{ kind: "font-mismatch", text: "简体", detail: "Microsoft JhengHei UI（zh_TW 向け・2 グリフ）" }]);
  });

  it("a font for the same language is not a mismatch", () => {
    assert.deepStrictEqual(run({ fonts: [{ family: "Yu Gothic UI", glyphs: 3 }] }), []);
  });

  it("a non-CJK font is not a mismatch", () => {
    assert.deepStrictEqual(run({ fonts: [{ family: "Segoe UI", glyphs: 3 }] }), []);
  });

  it("no fonts gives no mismatch", () => {
    assert.deepStrictEqual(run({ fonts: [] }), []);
  });

  it("fonts omitted gives no mismatch", () => {
    assert.deepStrictEqual(detectFontMismatches({ locale: "ja", text: "日本語" }), []);
  });

  it("a text without CJK characters is ignored", () => {
    assert.deepStrictEqual(run({ text: "Hello" }), []);
  });

  it("a locale outside ja / zh_CN / zh_TW / ko is ignored", () => {
    assert.deepStrictEqual(run({ locale: "en" }), []);
  });

  it("a font that drew only whitespace is ignored (glyphs equal to whitespace count)", () => {
    assert.deepStrictEqual(run({ text: "日 本", fonts: [{ family: "Microsoft YaHei UI", glyphs: 1 }] }), []);
  });

  it("a font that drew one glyph more than the whitespace count is reported", () => {
    assert.deepStrictEqual(run({ text: "日 本", fonts: [{ family: "Microsoft YaHei UI", glyphs: 2 }] }), [{ kind: "font-mismatch", text: "日 本", detail: "Microsoft YaHei UI（zh_CN 向け・2 グリフ）" }]);
  });

  it("every whitespace character is counted, not just the first", () => {
    assert.deepStrictEqual(run({ text: "日  本", fonts: [{ family: "Microsoft YaHei UI", glyphs: 2 }] }), []);
  });

  it("an ideographic space counts as whitespace", () => {
    assert.deepStrictEqual(run({ text: "日　本", fonts: [{ family: "Microsoft YaHei UI", glyphs: 1 }] }), []);
  });

  it("each mismatching font gets its own entry", () => {
    const fonts = [{ family: "Microsoft YaHei UI", glyphs: 2 }, { family: "Segoe UI", glyphs: 5 }, { family: "Malgun Gothic", glyphs: 4 }];
    assert.deepStrictEqual(run({ fonts }), [
      { kind: "font-mismatch", text: "日本語", detail: "Microsoft YaHei UI（zh_CN 向け・2 グリフ）" },
      { kind: "font-mismatch", text: "日本語", detail: "Malgun Gothic（ko 向け・4 グリフ）" },
    ]);
  });

  it("the reported text is cut at 60 characters", () => {
    assert.deepStrictEqual(run({ text: "日".repeat(61) }), [{ kind: "font-mismatch", text: "日".repeat(60), detail: "Microsoft YaHei UI（zh_CN 向け・3 グリフ）" }]);
  });

  it("a text of exactly 60 characters is reported whole", () => {
    assert.deepStrictEqual(run({ text: "日".repeat(60) }), [{ kind: "font-mismatch", text: "日".repeat(60), detail: "Microsoft YaHei UI（zh_CN 向け・3 グリフ）" }]);
  });

  it("a kanji outside the BMP (U+20000) is not treated as CJK", () => {
    assert.deepStrictEqual(run({ text: "\u{20000}" }), []);
  });

  it("a CJK character among Latin text is enough to be checked", () => {
    assert.deepStrictEqual(run({ text: "Hello 日" }), [{ kind: "font-mismatch", text: "Hello 日", detail: "Microsoft YaHei UI（zh_CN 向け・3 グリフ）" }]);
  });

  // CJK 判定の範囲の縁（内側すれすれ・外側すれすれ）。
  const edges = [
    ["U+303F (just before kana)", "〿", false],
    ["U+3040 (first kana block char)", "぀", true],
    ["U+30FF (last kana block char)", "ヿ", true],
    ["U+3100 (just after kana block)", "㄀", false],
    ["U+33FF (just before extension A)", "㏿", false],
    ["U+3400 (first extension A char)", "㐀", true],
    ["U+9FFF (last unified ideograph)", "鿿", true],
    ["U+A000 (just after)", "ꀀ", false],
    ["U+ABFF (just before Hangul)", "꯿", false],
    ["U+AC00 (first Hangul syllable)", "가", true],
    ["U+D7AF (last in range)", "힯", true],
    ["U+D7B0 (just after)", "ힰ", false],
  ];
  for (const [name, char, hit] of edges) {
    it(`${name} is ${hit ? "" : "not "}treated as CJK`, () => {
      assert.deepStrictEqual(run({ text: char }), hit ? [{ kind: "font-mismatch", text: char, detail: "Microsoft YaHei UI（zh_CN 向け・3 グリフ）" }] : []);
    });
  }
});

describe("detectUiDefects", () => {
  const item = (text, extra = {}) => ({ text, ...extra });

  it("no texts give no defects", () => {
    assert.deepStrictEqual(detectUiDefects({ locale: "en", texts: [] }), []);
  });

  it("an overflow description becomes an overflow defect", () => {
    assert.deepStrictEqual(detectUiDefects({ locale: "en", texts: [item("Long", { overflow: "scrollWidth 120 > 100" })] }), [{ kind: "overflow", text: "Long", detail: "scrollWidth 120 > 100" }]);
  });

  it("an empty overflow string is not a defect", () => {
    assert.deepStrictEqual(detectUiDefects({ locale: "en", texts: [item("Fine", { overflow: "" })] }), []);
  });

  describe("kana-in-non-ja", () => {
    const kanaDefect = (text) => ({ kind: "kana-in-non-ja", text, detail: "仮名が含まれます（Localizer を通らない日本語文言の疑い）" });

    it("hiragana in a German UI is reported", () => {
      assert.deepStrictEqual(detectUiDefects({ locale: "de", texts: [item("Ein ひら Text")] }), [kanaDefect("Ein ひら Text")]);
    });

    it("katakana in an English UI is reported", () => {
      assert.deepStrictEqual(detectUiDefects({ locale: "en", texts: [item("カタカナ")] }), [kanaDefect("カタカナ")]);
    });

    it("kana in a Japanese UI is fine", () => {
      assert.deepStrictEqual(detectUiDefects({ locale: "ja", texts: [item("ひらがな")] }), []);
    });

    it("kanji alone in a Chinese UI is fine", () => {
      assert.deepStrictEqual(detectUiDefects({ locale: "zh_CN", texts: [item("设置")] }), []);
    });

    it("the long-vowel mark U+30FC alone is not treated as kana", () => {
      assert.deepStrictEqual(detectUiDefects({ locale: "en", texts: [item("ー")] }), []);
    });

    for (const [name, char, hit] of [["U+3040 (just before hiragana)", "぀", false], ["U+3041 (first hiragana)", "ぁ", true], ["U+3096 (last hiragana)", "ゖ", true], ["U+3097 (just after)", "゗", false], ["U+30A0 (just before katakana)", "゠", false], ["U+30A1 (first katakana)", "ァ", true], ["U+30FA (last katakana)", "ヺ", true], ["U+30FB (just after)", "・", false]]) {
      it(`${name} is ${hit ? "" : "not "}kana`, () => {
        assert.deepStrictEqual(detectUiDefects({ locale: "en", texts: [item(char)] }), hit ? [kanaDefect(char)] : []);
      });
    }
  });

  describe("same-as-en", () => {
    const sameDefect = (text) => ({ kind: "same-as-en", text, detail: "英語と同一の複数語文言（未翻訳の疑い）" });
    const run = (overrides) => detectUiDefects({ locale: "de", texts: [item("Open settings")], reference: [item("Open settings")], ...overrides });

    it("a multi-word text identical to the English one is reported", () => {
      assert.deepStrictEqual(run({}), [sameDefect("Open settings")]);
    });

    it("the English locale itself is not checked", () => {
      assert.deepStrictEqual(run({ locale: "en" }), []);
    });

    it("a text that differs from the English one is fine", () => {
      assert.deepStrictEqual(run({ texts: [item("Einstellungen öffnen")] }), []);
    });

    it("no reference gives no same-as-en defect", () => {
      assert.deepStrictEqual(run({ reference: [] }), []);
    });

    it("an exact ignore entry removes the defect", () => {
      assert.deepStrictEqual(run({ ignoreSameAsEn: ["Open settings"] }), []);
    });

    it("an ignore entry with extra spaces is normalised before matching", () => {
      assert.deepStrictEqual(run({ ignoreSameAsEn: ["  Open   settings "] }), []);
    });

    it("an ignore entry for another text does not hide it", () => {
      assert.deepStrictEqual(run({ ignoreSameAsEn: ["Close settings"] }), [sameDefect("Open settings")]);
    });

    it("a non-string ignore entry is turned into text and does not break", () => {
      assert.deepStrictEqual(run({ ignoreSameAsEn: [42] }), [sameDefect("Open settings")]);
    });

    it("a single word is fine", () => {
      assert.deepStrictEqual(run({ texts: [item("Settings")], reference: [item("Settings")] }), []);
    });

    it("a 2-letter first word is not enough", () => {
      assert.deepStrictEqual(run({ texts: [item("Go to")], reference: [item("Go to")] }), []);
    });

    it("a 3-letter word followed by a 2-letter word is reported", () => {
      assert.deepStrictEqual(run({ texts: [item("Add it")], reference: [item("Add it")] }), [sameDefect("Add it")]);
    });

    it("a 1-letter second word is not enough", () => {
      assert.deepStrictEqual(run({ texts: [item("Add a")], reference: [item("Add a")] }), []);
    });

    it("a Japanese UI is checked too: the same English text is reported", () => {
      assert.deepStrictEqual(run({ locale: "ja" }), [sameDefect("Open settings")]);
    });

    it("the ignore list is matched against the text as written (extra spaces in the text are not normalised)", () => {
      assert.deepStrictEqual(run({ texts: [item("Open  settings")], reference: [item("Open  settings")], ignoreSameAsEn: ["Open settings"] }), [sameDefect("Open  settings")]);
    });

    it("a text that differs from the English one only in case is fine", () => {
      assert.deepStrictEqual(run({ texts: [item("open settings")] }), []);
    });

    it("a number followed by a word is fine", () => {
      assert.deepStrictEqual(run({ texts: [item("123 abc")], reference: [item("123 abc")] }), []);
    });

    it("digits are not letters", () => {
      assert.deepStrictEqual(run({ texts: [item("123 456")], reference: [item("123 456")] }), []);
    });
  });

  describe("combinations", () => {
    it("one text can raise overflow, kana and same-as-en defects, in that order", () => {
      const defects = detectUiDefects({ locale: "de", texts: [item("Open settings ひら", { overflow: "wide" })], reference: [item("Open settings ひら")] });
      assert.deepStrictEqual(defects, [
        { kind: "overflow", text: "Open settings ひら", detail: "wide" },
        { kind: "kana-in-non-ja", text: "Open settings ひら", detail: "仮名が含まれます（Localizer を通らない日本語文言の疑い）" },
        { kind: "same-as-en", text: "Open settings ひら", detail: "英語と同一の複数語文言（未翻訳の疑い）" },
      ]);
    });

    it("defects from several texts are collected in text order", () => {
      const texts = [item("カナ"), item("Fine"), item("ひら", { overflow: "x" })];
      const kana = "仮名が含まれます（Localizer を通らない日本語文言の疑い）";
      assert.deepStrictEqual(detectUiDefects({ locale: "en", texts }), [
        { kind: "kana-in-non-ja", text: "カナ", detail: kana },
        { kind: "overflow", text: "ひら", detail: "x" },
        { kind: "kana-in-non-ja", text: "ひら", detail: kana },
      ]);
    });
  });
});

// 押し下げ判定: verifyImages / checkOne は fs（一時フォルダーの実ファイル）を読むのが対象そのもの。
// IHDR だけの数十バイトの画像を使うので 1 件 1 ms 未満で、より速い層（純粋関数）に置き直せない。
// → 残す。純粋部分（寸法・カラータイプの判定、命名規則）は src から取り出せば移せる（報告の「src 取り出し候補」）。
describe("verifyImages (checkOne through verifyImages)", () => {
  let dir;
  let n = 0;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vitrina-checks-test-"));
  });
  after(() => {
    fs.rmSync(dir, { recursive: true });
  });

  const small = { width: 440, height: 280 };
  const marquee = { width: 1400, height: 560 };
  const slide = { width: 1280, height: 800 };
  const rgb = (size, extra = {}) => headerOnlyPng({ ...size, colorType: 2, bitDepth: 8, ...extra });
  /** 寸法は同じで中身（ハッシュ）だけ違う PNG。IEND の後ろの余りは読み飛ばされる。 */
  const shot = (seed) => Buffer.concat([rgb(slide), Buffer.from(seed)]);
  const SMOKE_ERROR = ".smoke が存在します（smoke プロファイルの代替画像。release で作り直してください）";

  /** 画像ディレクトリを作って検査する。files は { 相対パス: Buffer }（末尾が / のキーは空のフォルダー）。 */
  function verify(files, { locales = [], format = "png24" } = {}) {
    const imagesDir = path.join(dir, `case-${n++}`);
    fs.mkdirSync(imagesDir);
    for (const [name, data] of Object.entries(files)) {
      const target = path.join(imagesDir, name);
      if (name.endsWith("/")) {
        fs.mkdirSync(target, { recursive: true });
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    }
    return verifyImages({ imagesDir, locales, format });
  }
  /** ロケールごとに screenshot-01..count を、ロケールと番号から作った別々の画像で置く。 */
  const shotsOf = (locale, ids = ["01", "02", "03"]) => Object.fromEntries(ids.map((id) => [`${locale}/screenshot-${id}.png`, shot(`${locale}-${id}`)]));
  const goodPng = () => ({ "tile-small.png": rgb(small), "tile-marquee.png": rgb(marquee) });
  const jpeg = (size, components = 3) => Buffer.concat([JPEG_SOI, jpegSof(0xc0, { ...size, components })]);

  it("two correct 24-bit tiles pass", () => {
    assert.deepStrictEqual(verify(goodPng()), { ok: true, errors: [], warnings: [], summary: { locales: {}, tiles: { "tile-small.png": true, "tile-marquee.png": true } } });
  });

  it("a small tile of the wrong width is reported with both sizes", () => {
    assert.deepStrictEqual(verify({ ...goodPng(), "tile-small.png": rgb({ width: 441, height: 280 }) }).errors, ["tile-small.png: 寸法 441x280（期待 440x280）"]);
  });

  it("a marquee tile of the wrong height is reported with both sizes", () => {
    assert.deepStrictEqual(verify({ ...goodPng(), "tile-marquee.png": rgb({ width: 1400, height: 561 }) }).errors, ["tile-marquee.png: 寸法 1400x561（期待 1400x560）"]);
  });

  it("an RGBA tile (colour type 6) is reported", () => {
    const errors = verify({ ...goodPng(), "tile-small.png": headerOnlyPng({ ...small, colorType: 6, bitDepth: 8 }) }).errors;
    assert.deepStrictEqual(errors, ["tile-small.png: カラータイプ 6/ビット深度 8（24bit RGB=2/8 が必要。アルファ有りは不可）"]);
  });

  it("a 16-bit RGB tile is reported", () => {
    const errors = verify({ ...goodPng(), "tile-marquee.png": rgb(marquee, { bitDepth: 16 }) }).errors;
    assert.deepStrictEqual(errors, ["tile-marquee.png: カラータイプ 2/ビット深度 16（24bit RGB=2/8 が必要。アルファ有りは不可）"]);
  });

  it("a tile with a tRNS chunk is reported", () => {
    assert.deepStrictEqual(verify({ ...goodPng(), "tile-small.png": rgb(small, { withTrns: true }) }).errors, ["tile-small.png: tRNS（透過）チャンクがあります"]);
  });

  it("a tile that is not a PNG is reported as unreadable, without a size check", () => {
    assert.deepStrictEqual(verify({ ...goodPng(), "tile-small.png": Buffer.alloc(64) }).errors, ["tile-small.png: 読み取り不可（PNG ではありません）"]);
  });

  it("a missing tile is reported", () => {
    assert.deepStrictEqual(verify({ "tile-marquee.png": rgb(marquee) }).errors, ["tile-small.png がありません"]);
  });

  it("a tile with several faults reports each of them", () => {
    const errors = verify({ ...goodPng(), "tile-small.png": headerOnlyPng({ width: 1, height: 1, colorType: 6, bitDepth: 8, withTrns: true }) }).errors;
    assert.deepStrictEqual(errors, ["tile-small.png: 寸法 1x1（期待 440x280）", "tile-small.png: カラータイプ 6/ビット深度 8（24bit RGB=2/8 が必要。アルファ有りは不可）", "tile-small.png: tRNS（透過）チャンクがあります"]);
  });

  it("correct JPEG tiles pass in jpeg format", () => {
    assert.deepStrictEqual(verify({ "tile-small.jpg": jpeg(small), "tile-marquee.jpg": jpeg(marquee) }, { format: "jpeg" }), { ok: true, errors: [], warnings: [], summary: { locales: {}, tiles: { "tile-small.jpg": true, "tile-marquee.jpg": true } } });
  });

  it("a JPEG tile of the wrong size is reported", () => {
    assert.deepStrictEqual(verify({ "tile-small.jpg": jpeg({ width: 440, height: 281 }), "tile-marquee.jpg": jpeg(marquee) }, { format: "jpeg" }).errors, ["tile-small.jpg: 寸法 440x281（期待 440x280）"]);
  });

  it("a JPEG tile skips the PNG colour checks", () => {
    assert.deepStrictEqual(verify({ "tile-small.jpg": jpeg(small, 1), "tile-marquee.jpg": jpeg(marquee) }, { format: "jpeg" }).errors, []);
  });

  it("a jpeg-format tile that is not a JPEG is reported as unreadable", () => {
    assert.deepStrictEqual(verify({ "tile-small.jpg": rgb(small), "tile-marquee.jpg": jpeg(marquee) }, { format: "jpeg" }).errors, ["tile-small.jpg: 読み取り不可（JPEG ではありません）"]);
  });

  it("a PNG tile is a missing tile in jpeg format, and a naming error", () => {
    const result = verify({ "tile-small.png": rgb(small), "tile-marquee.jpg": jpeg(marquee) }, { format: "jpeg" });
    assert.deepStrictEqual(result.errors, ["命名規約外のファイル: tile-small.png", "tile-small.jpg がありません"]);
  });

  it("a tile one pixel short on both axes is reported with both sizes", () => {
    const result = verify({ ...goodPng(), "tile-small.png": rgb({ width: 439, height: 279 }) });
    assert.deepStrictEqual(result.errors, ["tile-small.png: 寸法 439x279（期待 440x280）"]);
  });

  describe("image directory", () => {
    it("a missing directory is reported alone", () => {
      const imagesDir = path.join(dir, "no-such-dir");
      assert.deepStrictEqual(verifyImages({ imagesDir, locales: [] }), { ok: false, errors: [`画像ディレクトリが無い: ${imagesDir}`], warnings: [], summary: { locales: {}, tiles: {} } });
    });

    it("a .smoke marker is reported even when the tiles are fine", () => {
      assert.deepStrictEqual(verify({ ...goodPng(), ".smoke": Buffer.alloc(0) }).errors, [SMOKE_ERROR]);
    });

    it("a stray file at the top is reported by name", () => {
      assert.deepStrictEqual(verify({ ...goodPng(), "notes.txt": Buffer.alloc(0) }).errors, ["命名規約外のファイル: notes.txt"]);
    });

    it("a stray directory at the top is reported by name", () => {
      assert.deepStrictEqual(verify({ ...goodPng(), "extra/": null }).errors, ["命名規約外のディレクトリ: extra"]);
    });

    it("a directory of a supported locale outside the checked locales is not reported", () => {
      assert.deepStrictEqual(verify({ ...goodPng(), ...shotsOf("en"), "de/": null }, { locales: ["en"] }).errors, []);
    });

    it("a file named like a locale directory is reported as a stray file", () => {
      assert.deepStrictEqual(verify({ ...goodPng(), en: Buffer.alloc(0) }).errors, ["命名規約外のファイル: en"]);
    });

    it("without locales given, all nine are checked and each missing directory is reported in order", () => {
      const imagesDir = path.join(dir, `case-${n++}`);
      fs.mkdirSync(imagesDir);
      assert.deepStrictEqual(verifyImages({ imagesDir }).errors, [
        "tile-small.png がありません",
        "tile-marquee.png がありません",
        ...["en", "ja", "zh_CN", "zh_TW", "ko", "es", "fr", "de", "pt_BR"].map((l) => `ロケール ${l} のディレクトリがありません`),
      ]);
    });
  });

  describe("screenshots", () => {
    const ok = (counts) => ({ ok: true, errors: [], warnings: [], summary: { locales: counts, tiles: { "tile-small.png": true, "tile-marquee.png": true } } });

    it("three screenshots in each of two locales pass", () => {
      const result = verify({ ...goodPng(), ...shotsOf("en"), ...shotsOf("ja") }, { locales: ["en", "ja"] });
      assert.deepStrictEqual(result, ok({ en: 3, ja: 3 }));
    });

    it("five screenshots pass (the upper bound)", () => {
      const result = verify({ ...goodPng(), ...shotsOf("en", ["01", "02", "03", "04", "05"]) }, { locales: ["en"] });
      assert.deepStrictEqual(result, ok({ en: 5 }));
    });

    it("two screenshots are too few", () => {
      assert.deepStrictEqual(verify({ ...goodPng(), ...shotsOf("en", ["01", "02"]) }, { locales: ["en"] }).errors, ["en: スクリーンショットは 3〜5 枚（現在 2）"]);
    });

    it("an empty locale directory has zero screenshots", () => {
      assert.deepStrictEqual(verify({ ...goodPng(), "en/": null }, { locales: ["en"] }).errors, ["en: スクリーンショットは 3〜5 枚（現在 0）"]);
    });

    it("a missing locale directory is reported and not counted", () => {
      const result = verify({ ...goodPng(), ...shotsOf("en") }, { locales: ["en", "ja"] });
      assert.deepStrictEqual({ errors: result.errors, summary: result.summary.locales }, { errors: ["ロケール ja のディレクトリがありません"], summary: { en: 3 } });
    });

    it("a gap in the numbering names the first misplaced screenshot", () => {
      assert.deepStrictEqual(verify({ ...goodPng(), ...shotsOf("en", ["01", "02", "04"]) }, { locales: ["en"] }).errors, ["en: 連番が欠けています（04 が 3 番目）"]);
    });

    it("numbering that starts at 02 reports every screenshot", () => {
      assert.deepStrictEqual(verify({ ...goodPng(), ...shotsOf("en", ["02", "03", "04"]) }, { locales: ["en"] }).errors, ["en: 連番が欠けています（02 が 1 番目）", "en: 連番が欠けています（03 が 2 番目）", "en: 連番が欠けています（04 が 3 番目）"]);
    });

    it("a screenshot numbered 06 is outside the naming rule", () => {
      const files = { ...goodPng(), ...shotsOf("en"), "en/screenshot-06.png": shot("x") };
      assert.deepStrictEqual(verify(files, { locales: ["en"] }).errors, ["en/screenshot-06.png: 命名規約（screenshot-01..05.png）外"]);
    });

    it("a screenshot numbered 00 is outside the naming rule", () => {
      const files = { ...goodPng(), ...shotsOf("en"), "en/screenshot-00.png": shot("x") };
      assert.deepStrictEqual(verify(files, { locales: ["en"] }).errors, ["en/screenshot-00.png: 命名規約（screenshot-01..05.png）外"]);
    });

    it("a screenshot with the other extension is outside the naming rule", () => {
      const files = { ...goodPng(), ...shotsOf("en"), "en/screenshot-04.jpg": shot("x") };
      assert.deepStrictEqual(verify(files, { locales: ["en"] }).errors, ["en/screenshot-04.jpg: 命名規約（screenshot-01..05.png）外"]);
    });

    it("an unrelated file in a locale directory is outside the naming rule", () => {
      const files = { ...goodPng(), ...shotsOf("en"), "en/readme.txt": Buffer.alloc(0) };
      assert.deepStrictEqual(verify(files, { locales: ["en"] }).errors, ["en/readme.txt: 命名規約（screenshot-01..05.png）外"]);
    });

    it("a screenshot of the wrong size is reported with its locale path", () => {
      const files = { ...goodPng(), ...shotsOf("en"), "en/screenshot-02.png": rgb({ width: 1280, height: 801 }) };
      assert.deepStrictEqual(verify(files, { locales: ["en"] }).errors, ["en/screenshot-02.png: 寸法 1280x801（期待 1280x800）"]);
    });

    it("a screenshot that is not a PNG is reported as unreadable", () => {
      const files = { ...goodPng(), ...shotsOf("en"), "en/screenshot-02.png": Buffer.alloc(64) };
      assert.deepStrictEqual(verify(files, { locales: ["en"] }).errors, ["en/screenshot-02.png: 読み取り不可（PNG ではありません）"]);
    });

    it("an RGBA screenshot is reported", () => {
      const files = { ...goodPng(), ...shotsOf("en"), "en/screenshot-03.png": headerOnlyPng({ ...slide, colorType: 6, bitDepth: 8 }) };
      assert.deepStrictEqual(verify(files, { locales: ["en"] }).errors, ["en/screenshot-03.png: カラータイプ 6/ビット深度 8（24bit RGB=2/8 が必要。アルファ有りは不可）"]);
    });

    it("different counts between locales are reported with every count", () => {
      const result = verify({ ...goodPng(), ...shotsOf("en"), ...shotsOf("ja", ["01", "02", "03", "04"]) }, { locales: ["en", "ja"] });
      assert.deepStrictEqual(result.errors, ["言語間で枚数が違います: en=3, ja=4"]);
    });

    it("the same image for one slide in two locales is a duplicate", () => {
      const files = { ...goodPng(), ...shotsOf("en"), ...shotsOf("ja"), "ja/screenshot-02.png": shot("en-02") };
      assert.deepStrictEqual(verify(files, { locales: ["en", "ja"] }).errors, ["screenshot-02: en と ja が同一画像（未翻訳・英語フォールバックの疑い）"]);
    });

    it("the same image in three locales is reported once, listing all three", () => {
      const same = (locale) => ({ [`${locale}/screenshot-01.png`]: shot("same") });
      const files = { ...goodPng(), ...shotsOf("en", ["02", "03"]), ...shotsOf("ja", ["02", "03"]), ...shotsOf("ko", ["02", "03"]), ...same("en"), ...same("ja"), ...same("ko") };
      assert.deepStrictEqual(verify(files, { locales: ["en", "ja", "ko"] }).errors, ["screenshot-01: en と ja と ko が同一画像（未翻訳・英語フォールバックの疑い）"]);
    });

    it("the same image on two different slides of one locale is not a duplicate", () => {
      const files = { ...goodPng(), ...shotsOf("en"), "en/screenshot-02.png": shot("en-01") };
      assert.deepStrictEqual(verify(files, { locales: ["en"] }).errors, []);
    });

    it("jpeg screenshots are accepted in jpeg format", () => {
      const jpg = (seed) => Buffer.concat([JPEG_SOI, jpegSof(0xc0, { ...slide, components: 3 }), Buffer.from(seed)]);
      const files = { "tile-small.jpg": Buffer.concat([JPEG_SOI, jpegSof(0xc0, { ...small, components: 3 })]), "tile-marquee.jpg": Buffer.concat([JPEG_SOI, jpegSof(0xc0, { ...marquee, components: 3 })]) };
      for (const id of ["01", "02", "03"]) files[`en/screenshot-${id}.jpg`] = jpg(id);
      assert.deepStrictEqual(verify(files, { locales: ["en"], format: "jpeg" }), { ok: true, errors: [], warnings: [], summary: { locales: { en: 3 }, tiles: { "tile-small.jpg": true, "tile-marquee.jpg": true } } });
    });

    it("errors are listed in check order: .smoke, naming, tiles, locale counts", () => {
      const files = { ".smoke": Buffer.alloc(0), "notes.txt": Buffer.alloc(0), "tile-marquee.png": rgb(marquee), ...shotsOf("en", ["01", "02"]) };
      assert.deepStrictEqual(verify(files, { locales: ["en"] }).errors, [SMOKE_ERROR, "命名規約外のファイル: notes.txt", "tile-small.png がありません", "en: スクリーンショットは 3〜5 枚（現在 2）"]);
    });
  });
});
