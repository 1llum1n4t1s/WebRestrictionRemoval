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
    assert.deepStrictEqual(run({ fonts }).map((d) => d.detail), ["Microsoft YaHei UI（zh_CN 向け・2 グリフ）", "Malgun Gothic（ko 向け・4 グリフ）"]);
  });

  it("the reported text is cut at 60 characters", () => {
    assert.equal(run({ text: "日".repeat(61) })[0].text, "日".repeat(60));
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
      assert.equal(run({ text: char }).length, hit ? 1 : 0);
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
        assert.equal(detectUiDefects({ locale: "en", texts: [item(char)] }).length, hit ? 1 : 0);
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
      assert.deepStrictEqual(defects.map((d) => d.kind), ["overflow", "kana-in-non-ja", "same-as-en"]);
    });

    it("defects from several texts are collected in text order", () => {
      const texts = [item("カナ"), item("Fine"), item("ひら", { overflow: "x" })];
      assert.deepStrictEqual(detectUiDefects({ locale: "en", texts }).map((d) => `${d.kind}:${d.text}`), ["kana-in-non-ja:カナ", "overflow:ひら", "kana-in-non-ja:ひら"]);
    });
  });
});

describe("tile checks (checkOne through verifyImages)", () => {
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
  const rgb = (size, extra = {}) => headerOnlyPng({ ...size, colorType: 2, bitDepth: 8, ...extra });

  /** 画像ディレクトリを作って tile だけを検査する（locales: []）。files は { 名前: Buffer }。 */
  function verify(files, format = "png24") {
    const imagesDir = path.join(dir, `case-${n++}`);
    fs.mkdirSync(imagesDir);
    for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(imagesDir, name), data);
    return verifyImages({ imagesDir, locales: [], format });
  }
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
    assert.deepStrictEqual(errors.map((e) => e.split("（")[0]), ["tile-small.png: 寸法 1x1", "tile-small.png: カラータイプ 6/ビット深度 8", "tile-small.png: tRNS"]);
  });

  it("correct JPEG tiles pass in jpeg format", () => {
    assert.equal(verify({ "tile-small.jpg": jpeg(small), "tile-marquee.jpg": jpeg(marquee) }, "jpeg").ok, true);
  });

  it("a JPEG tile of the wrong size is reported", () => {
    assert.deepStrictEqual(verify({ "tile-small.jpg": jpeg({ width: 440, height: 281 }), "tile-marquee.jpg": jpeg(marquee) }, "jpeg").errors, ["tile-small.jpg: 寸法 440x281（期待 440x280）"]);
  });

  it("a JPEG tile skips the PNG colour checks", () => {
    assert.deepStrictEqual(verify({ "tile-small.jpg": jpeg(small, 1), "tile-marquee.jpg": jpeg(marquee) }, "jpeg").errors, []);
  });

  it("a jpeg-format tile that is not a JPEG is reported as unreadable", () => {
    assert.deepStrictEqual(verify({ "tile-small.jpg": rgb(small), "tile-marquee.jpg": jpeg(marquee) }, "jpeg").errors, ["tile-small.jpg: 読み取り不可（JPEG ではありません）"]);
  });
});
