"use strict";

/**
 * vitrina-compose.test.js — webstore/vitrina/lib/compose.mjs（テンプレート差し込み・実UI枠・スライド本文・描画）のテスト。
 * 純粋関数（renderTemplate / rich / frameHtml）は入力を作って 1 回呼び、結果全体を比べる。
 * slideBody は同梱テンプレートと一時フォルダーに作ったアイコン PNG を読むだけで、ブラウザは使わない。
 * renderPage は外へ出る依存（puppeteer の page と CDP）だけを fake に差し替える。
 *
 * 押し下げ判定（純粋関数以外）:
 *  - slideBody: 残す。fs（同梱テンプレート・アイコン）の読み込みが対象の一部で、より速い層に置き直せない。
 *    分岐の多い文言の変換は rich（純粋関数、cccc 対象）と frameHtml（同）のテストが先に覆う。
 *  - renderPage: 残す。page / CDP だけを fake にした最速の形で、これより下の層に同じ振る舞い（呼び出し順・
 *    問題の集約・形式の切り替え）は無い。許可フォントの判定そのものは config.test の isAllowedFont 側。
 */

const { after, before, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { frameHtml, renderPage, renderTemplate, rich, slideBody } = require("../webstore/vitrina/lib/compose.mjs");
const { parseChunks, pixelPng } = require("./_vitrina-png.js");

const PNG_BYTES = Buffer.from("fake-png-bytes");
const DATA_URL = `data:image/png;base64,${PNG_BYTES.toString("base64")}`;

const captureOf = (cssWidth, cssHeight, extra = {}) => ({ png: PNG_BYTES, cssWidth, cssHeight, ...extra });

describe("renderTemplate", () => {
  it("{{name}} is replaced with the escaped value", () => {
    assert.equal(renderTemplate("<p>{{a}}</p>", { a: "x<y" }), "<p>x&lt;y</p>");
  });

  it("{{{name}}} is replaced with the raw value", () => {
    assert.equal(renderTemplate("<p>{{{a}}}</p>", { a: "<b>x</b>" }), "<p><b>x</b></p>");
  });

  it("the same key used twice is replaced both times", () => {
    assert.equal(renderTemplate("{{a}}-{{a}}", { a: "1" }), "1-1");
  });

  it("raw and escaped keys can be mixed", () => {
    assert.equal(renderTemplate("{{{r}}}|{{e}}", { r: "<i>", e: "<i>" }), "<i>|&lt;i&gt;");
  });

  it("a template without placeholders is returned unchanged", () => {
    assert.equal(renderTemplate("<p>plain</p>", {}), "<p>plain</p>");
  });

  it("a number value is turned into text", () => {
    assert.equal(renderTemplate("{{n}}/{{{n}}}", { n: 7 }), "7/7");
  });

  it("a key that exists with value undefined is written as 'undefined'", () => {
    assert.equal(renderTemplate("{{u}}", { u: undefined }), "undefined");
  });

  it("a placeholder with spaces inside is left alone", () => {
    assert.equal(renderTemplate("{{ a }}", { a: "x" }), "{{ a }}");
  });

  it("a placeholder with a non-word character is left alone", () => {
    assert.equal(renderTemplate("{{a-b}}", { "a-b": "x" }), "{{a-b}}");
  });

  it("an empty template gives an empty string", () => {
    assert.equal(renderTemplate("", { a: "x" }), "");
  });

  it("a value with a dollar replacement pattern is inserted literally", () => {
    assert.equal(renderTemplate("{{{a}}}|{{b}}", { a: "$&", b: "$1" }), "$&|$1");
  });

  it("an unused key in the data is ignored", () => {
    assert.equal(renderTemplate("{{a}}", { a: "x", b: "y" }), "x");
  });

  it("a missing escaped key is rejected", () => {
    assert.throws(() => renderTemplate("{{a}}", {}), { message: "テンプレートの値が未指定: a" });
  });

  it("a missing raw key is rejected", () => {
    assert.throws(() => renderTemplate("{{{a}}}", {}), { message: "テンプレートの値が未指定: a" });
  });

  it("a raw value that contains another placeholder is expanded again (current behaviour)", () => {
    assert.equal(renderTemplate("{{{r}}}", { r: "{{e}}", e: "<" }), "&lt;");
  });

  // 不具合の疑い: 差し込み済みの生 HTML（利用者の文言を含む）の中の {{key}} まで再展開される。
  // 直すなら、2 種の置換を 1 回の走査にまとめる。本体は変更しない方針のため、上の固定テストと対にして skip にしてある。
  it("a raw value that contains another placeholder stays as written (desired behaviour)", { skip: "不具合の疑い: 生 HTML の値の中の {{key}} が再展開される。src の修正は別作業（上の current behaviour テストが現状を固定）" }, () => {
    assert.equal(renderTemplate("{{{r}}}", { r: "{{e}}", e: "<" }), "{{e}}");
  });
});

describe("rich", () => {
  it("plain text is returned unchanged", () => {
    assert.equal(rich("Hello"), "Hello");
  });

  it("an empty string gives an empty string", () => {
    assert.equal(rich(""), "");
  });

  it("HTML characters are escaped", () => {
    assert.equal(rich(`<a href="x">&'`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
  });

  it("[[phrase]] becomes a no-wrap span", () => {
    assert.equal(rich("a [[b c]] d"), 'a <span class="nb">b c</span> d');
  });

  it("two phrases are wrapped separately (lazy match)", () => {
    assert.equal(rich("[[a]] and [[b]]"), '<span class="nb">a</span> and <span class="nb">b</span>');
  });

  it("the phrase is escaped before it is wrapped", () => {
    assert.equal(rich("[[<x>]]"), '<span class="nb">&lt;x&gt;</span>');
  });

  it("an empty [[]] is left as written", () => {
    assert.equal(rich("[[]]"), "[[]]");
  });

  it("an unclosed [[ is left as written", () => {
    assert.equal(rich("[[abc"), "[[abc");
  });

  it("a single bracket pair is left as written", () => {
    assert.equal(rich("[a]"), "[a]");
  });

  it("a newline becomes a line break", () => {
    assert.equal(rich("a\nb"), "a<br>b");
  });

  it("every newline becomes a line break", () => {
    assert.equal(rich("a\nb\nc"), "a<br>b<br>c");
  });

  it("a phrase cannot span a newline, but the newline still breaks", () => {
    assert.equal(rich("[[a\nb]]"), "[[a<br>b]]");
  });

  it("a CRLF keeps its carriage return before the line break (current behaviour)", () => {
    assert.equal(rich("a\r\nb"), "a\r<br>b");
  });

  it("a no-wrap phrase and a line break can sit side by side", () => {
    assert.equal(rich("[[a]]\n[[b]]"), '<span class="nb">a</span><br><span class="nb">b</span>');
  });
});

describe("frameHtml", () => {
  describe("smoke board", () => {
    it("a ui frame uses the capture's smoke size", () => {
      const html = frameHtml({ capture: captureOf(1, 1, { smokeWidth: 300, smokeHeight: 400 }), kind: "ui", smoke: true });
      assert.equal(html, '<div class="ui-frame smoke-board" style="width:300px;height:400px">SMOKE</div>');
    });

    it("a ui frame without smoke sizes falls back to 460x600", () => {
      const html = frameHtml({ capture: captureOf(1, 1), kind: "ui", smoke: true });
      assert.equal(html, '<div class="ui-frame smoke-board" style="width:460px;height:600px">SMOKE</div>');
    });

    it("a ui frame without any capture falls back to 460x600", () => {
      const html = frameHtml({ capture: undefined, kind: "ui", smoke: true });
      assert.equal(html, '<div class="ui-frame smoke-board" style="width:460px;height:600px">SMOKE</div>');
    });

    it("a ui frame with only a smoke width keeps the default height", () => {
      const html = frameHtml({ capture: captureOf(1, 1, { smokeWidth: 300 }), kind: "ui", smoke: true });
      assert.equal(html, '<div class="ui-frame smoke-board" style="width:300px;height:600px">SMOKE</div>');
    });

    it("a browser frame is 1120x560 whatever the capture says", () => {
      const html = frameHtml({ capture: captureOf(1, 1, { smokeWidth: 300, smokeHeight: 400 }), kind: "browser", smoke: true });
      assert.equal(html, '<div class="ui-frame smoke-board" style="width:1120px;height:560px">SMOKE</div>');
    });

    it("a smoke board adds no note", () => {
      const notes = [];
      frameHtml({ capture: captureOf(5000, 5000), kind: "ui", max: { width: 10, height: 10 }, smoke: true, notes });
      assert.deepStrictEqual(notes, []);
    });
  });

  describe("browser frame", () => {
    const browser = (width, height) => {
      const notes = [];
      const html = frameHtml({ capture: captureOf(width, height), kind: "browser", notes });
      return { html, notes };
    };
    const wrapped = `<div class="browser"><div class="bar"><i></i><i></i><i></i><b></b></div><img src="${DATA_URL}" alt=""></div>`;
    const note = (size) => `ブラウザ枠の撮影は 1120x524 が基準（実際 ${size}）。cover で収めています`;

    it("a 1120x524 capture is wrapped in the browser bar with no note", () => {
      assert.deepStrictEqual(browser(1120, 524), { html: wrapped, notes: [] });
    });

    it("a capture 1px wider than the reference gives no note", () => {
      assert.deepStrictEqual(browser(1121, 524), { html: wrapped, notes: [] });
    });

    it("a capture 2px wider than the reference gives a note", () => {
      assert.deepStrictEqual(browser(1122, 524), { html: wrapped, notes: [note("1122x524")] });
    });

    it("a capture 1px narrower than the reference gives no note", () => {
      assert.deepStrictEqual(browser(1119, 524), { html: wrapped, notes: [] });
    });

    it("a capture 2px narrower than the reference gives a note", () => {
      assert.deepStrictEqual(browser(1118, 524), { html: wrapped, notes: [note("1118x524")] });
    });

    it("a capture 1px taller than the reference gives no note", () => {
      assert.deepStrictEqual(browser(1120, 525), { html: wrapped, notes: [] });
    });

    it("a capture 2px taller than the reference gives a note", () => {
      assert.deepStrictEqual(browser(1120, 526), { html: wrapped, notes: [note("1120x526")] });
    });

    it("a capture 1px shorter than the reference gives no note", () => {
      assert.deepStrictEqual(browser(1120, 523), { html: wrapped, notes: [] });
    });

    it("a capture 2px shorter than the reference gives a note", () => {
      assert.deepStrictEqual(browser(1120, 522), { html: wrapped, notes: [note("1120x522")] });
    });
  });

  describe("ui frame", () => {
    const ui = (width, height, max) => {
      const notes = [];
      const html = frameHtml({ capture: captureOf(width, height), kind: "ui", max, notes });
      return { html, notes };
    };
    const frame = (w, h) => `<div class="ui-frame" style="width:${w}px;height:${h}px"><img src="${DATA_URL}" width="${w}" height="${h}" alt=""></div>`;
    const limit = { width: 552, height: 672 };
    const shrunk = (percent, size) => `実UIが枠に収まらないため ${percent}% に縮小しました（${size}）`;

    it("a capture that fits is placed at its own size with no note", () => {
      assert.deepStrictEqual(ui(400, 500, limit), { html: frame(400, 500), notes: [] });
    });

    it("a capture exactly as large as the limit is not shrunk", () => {
      assert.deepStrictEqual(ui(552, 672, limit), { html: frame(552, 672), notes: [] });
    });

    it("a capture 1px wider than the limit is shrunk, with a note rounded to 100%", () => {
      assert.deepStrictEqual(ui(553, 100, limit), { html: frame(552, 100), notes: [shrunk(100, "553x100")] });
    });

    it("a capture 1px taller than the limit is shrunk, with a note rounded to 100%", () => {
      assert.deepStrictEqual(ui(100, 673, limit), { html: frame(100, 672), notes: [shrunk(100, "100x673")] });
    });

    it("a capture too wide is shrunk to the width limit, with a note", () => {
      assert.deepStrictEqual(ui(1104, 400, limit), { html: frame(552, 200), notes: [shrunk(50, "1104x400")] });
    });

    it("a capture too tall is shrunk to the height limit, with a note", () => {
      assert.deepStrictEqual(ui(300, 1344, limit), { html: frame(150, 672), notes: [shrunk(50, "300x1344")] });
    });

    it("a width scaled to a half pixel rounds up", () => {
      assert.deepStrictEqual(ui(101, 1344, limit), { html: frame(51, 672), notes: [shrunk(50, "101x1344")] });
    });

    it("the tighter of the two limits wins when both are exceeded", () => {
      assert.deepStrictEqual(ui(2000, 1000, { width: 500, height: 480 }), { html: frame(500, 250), notes: [shrunk(25, "2000x1000")] });
    });

    it("the height limit wins when it is the tighter one", () => {
      assert.deepStrictEqual(ui(1000, 2000, { width: 500, height: 480 }), { html: frame(240, 480), notes: [shrunk(24, "1000x2000")] });
    });

    it("scaled sizes are rounded to whole pixels", () => {
      assert.deepStrictEqual(ui(1000, 101, { width: 500, height: 672 }), { html: frame(500, 51), notes: [shrunk(50, "1000x101")] });
    });

    it("the percentage in the note is rounded to a whole number", () => {
      assert.deepStrictEqual(ui(1000, 100, { width: 556, height: 672 }), { html: frame(556, 56), notes: [shrunk(56, "1000x100")] });
    });

    it("a capture of a different kind than browser is treated as a ui frame", () => {
      const notes = [];
      assert.equal(frameHtml({ capture: captureOf(400, 500), kind: "other", max: limit, notes }), frame(400, 500));
    });
  });
});

describe("slideBody", () => {
  // icons/icon-*.png は生成物（.gitignore 済み）で CI のチェックアウトに無いため、一時フォルダーに作った小さな PNG を使う。
  const cfg = { brand: "A&B", iconFile: "" };
  let iconDir;
  let ICON;
  before(() => {
    iconDir = fs.mkdtempSync(path.join(os.tmpdir(), "vitrina-compose-test-"));
    cfg.iconFile = path.join(iconDir, "icon-16.png");
    const bytes = pixelPng({ width: 1, height: 1, colorType: 2, pixels: Buffer.from([255, 0, 0]) });
    fs.writeFileSync(cfg.iconFile, bytes);
    ICON = `data:image/png;base64,${bytes.toString("base64")}`;
  });
  after(() => {
    fs.rmSync(iconDir, { recursive: true, force: true });
  });

  // テンプレートの改行コードは checkout 設定で変わりうるので LF にそろえて比べる。
  const lf = (text) => text.replace(/\r\n/g, "\n");
  const body = (slide, extra = {}) => lf(slideBody({ slide, locale: "en", cfg, messages: {}, capture: undefined, smoke: true, notes: [], ...extra }));

  const SMOKE_UI = '<div class="ui-frame smoke-board" style="width:460px;height:600px">SMOKE</div>';
  const SMOKE_BROWSER = '<div class="ui-frame smoke-board" style="width:1120px;height:560px">SMOKE</div>';
  const frameOf = (w, h) => `<div class="ui-frame" style="width:${w}px;height:${h}px"><img src="${DATA_URL}" width="${w}" height="${h}" alt=""></div>`;
  const LEAD6 = (text) => `<p class="lead" data-fit="lead" data-sizes="24,22,20" data-max-lines="6">${text}</p>`;
  const LEAD1 = (text) => `<p class="lead" data-fit="lead" data-sizes="24,22,20" data-max-lines="1">${text}</p>`;

  const heroHtml = ({ product = "A&amp;B", tagline, chips, ui = SMOKE_UI }) => `<div class="slide hero">
  <div class="col left" data-contain="left" data-safe="left">
    <img class="icon" src="${ICON}" alt="">
    <h1 class="name" data-fit="name" data-sizes="64,56,48" data-max-lines="1">${product}</h1>
    <p class="lead" data-fit="tagline" data-sizes="24,22,20" data-max-lines="3">${tagline}</p>
    <div class="chips">${chips}</div>
  </div>
  <div class="right">${ui}</div>
</div>
`;
  const featureHtml = ({ kicker = "", title, lead = "", bullets = "", ui = SMOKE_UI }) => `<div class="slide feature">
  <div class="col left" data-contain="left" data-safe="left">
    ${kicker}
    <h2 class="title" data-fit="title" data-sizes="56,52,48,44" data-max-lines="3">${title}</h2>
    ${lead}
    ${bullets}
  </div>
  <div class="right">${ui}</div>
</div>
`;
  const wideHtml = ({ title, lead = "", ui = SMOKE_BROWSER }) => `<div class="slide wide">
  <div class="head" data-contain="head" data-safe="head">
    <h2 class="title" data-fit="title" data-sizes="56,52,48,44" data-max-lines="1">${title}</h2>
    ${lead}
  </div>
  <div class="stage" data-safe="browser">${ui}</div>
</div>
`;
  const stepsHtml = ({ title, cards }) => `<div class="slide steps">
  <div class="head" data-safe="head">
    <h2 class="title" data-fit="title" data-sizes="56,52,48,44" data-max-lines="2">${title}</h2>
  </div>
  <div class="cards">${cards}</div>
</div>
`;
  const card = (n, title, text) => `<div class="card glass" data-contain="card"><div class="num">${n}</div><h3>${title}</h3><p>${text}</p></div>`;
  const chip = (text) => `<span class="chip">${text}</span>`;

  describe("hero", () => {
    const hero = { layout: "hero", tagline: "Fast\n[[and]] <free>", chips: ["One", "Two <2>"] };
    const heroExpected = { tagline: 'Fast<br><span class="nb">and</span> &lt;free&gt;', chips: chip("One") + chip("Two &lt;2&gt;") };

    it("the product name defaults to the brand, escaped; tagline and chips are marked up", () => {
      assert.equal(body(hero), heroHtml(heroExpected));
    });

    it("an explicit product name replaces the brand", () => {
      assert.equal(body({ ...hero, product: "Custom <1>" }), heroHtml({ ...heroExpected, product: "Custom &lt;1&gt;" }));
    });

    it("an empty product name is kept as empty (no fallback to the brand)", () => {
      assert.equal(body({ ...hero, product: "" }), heroHtml({ ...heroExpected, product: "" }));
    });

    it("a product name given as a message is resolved for the locale", () => {
      const messages = { ja: { name: { message: "ブオラ" } } };
      assert.equal(body({ ...hero, product: { msg: "name" }, tagline: { ja: "速い" }, chips: [{ ja: "一" }] }, { locale: "ja", messages }), heroHtml({ product: "ブオラ", tagline: "速い", chips: chip("一") }));
    });

    it("every newline in the tagline becomes a line break", () => {
      assert.equal(body({ ...hero, tagline: "a\nb\nc" }), heroHtml({ ...heroExpected, tagline: "a<br>b<br>c" }));
    });

    it("a single chip is rendered alone", () => {
      assert.equal(body({ ...hero, chips: ["Only"] }), heroHtml({ ...heroExpected, chips: chip("Only") }));
    });

    it("the ui frame is limited to 552x672, with a shrink note", () => {
      const notes = [];
      const html = body(hero, { smoke: false, capture: captureOf(1104, 1344), notes });
      assert.deepStrictEqual({ html, notes }, { html: heroHtml({ ...heroExpected, ui: frameOf(552, 672) }), notes: ["実UIが枠に収まらないため 50% に縮小しました（1104x1344）"] });
    });
  });

  describe("feature", () => {
    const feature = { layout: "feature", title: "Title <1>" };
    const titleHtml = "Title &lt;1&gt;";

    it("the title is escaped and the optional parts are left out", () => {
      assert.equal(body(feature), featureHtml({ title: titleHtml }));
    });

    it("a kicker becomes a kicker paragraph", () => {
      assert.equal(body({ ...feature, kicker: "New" }), featureHtml({ title: titleHtml, kicker: '<p class="kicker">New</p>' }));
    });

    it("an empty kicker is left out", () => {
      assert.equal(body({ ...feature, kicker: "" }), featureHtml({ title: titleHtml }));
    });

    it("a body becomes a lead paragraph limited to 6 lines", () => {
      assert.equal(body({ ...feature, body: "Lead" }), featureHtml({ title: titleHtml, lead: LEAD6("Lead") }));
    });

    it("an empty body is left out", () => {
      assert.equal(body({ ...feature, body: "" }), featureHtml({ title: titleHtml }));
    });

    it("bullets become list items", () => {
      assert.equal(body({ ...feature, bullets: ["a", "b <c>"] }), featureHtml({ title: titleHtml, bullets: '<ul class="bullets" data-fit="bullets" data-sizes="22,20,18,18"><li>a</li><li>b &lt;c&gt;</li></ul>' }));
    });

    it("an empty bullet list gives no list", () => {
      assert.equal(body({ ...feature, bullets: [] }), featureHtml({ title: titleHtml }));
    });

    it("kicker, body and bullets together keep the template order", () => {
      const html = body({ ...feature, kicker: "K", body: "B", bullets: ["x"] });
      assert.equal(html, featureHtml({ title: titleHtml, kicker: '<p class="kicker">K</p>', lead: LEAD6("B"), bullets: '<ul class="bullets" data-fit="bullets" data-sizes="22,20,18,18"><li>x</li></ul>' }));
    });

    it("the ui frame is limited to 618x672, with a shrink note", () => {
      const notes = [];
      const html = body(feature, { smoke: false, capture: captureOf(1236, 1344), notes });
      assert.deepStrictEqual({ html, notes }, { html: featureHtml({ title: titleHtml, ui: frameOf(618, 672) }), notes: ["実UIが枠に収まらないため 50% に縮小しました（1236x1344）"] });
    });
  });

  describe("wide", () => {
    const wide = { layout: "wide", title: "Wide" };

    it("without a body there is no lead", () => {
      assert.equal(body(wide), wideHtml({ title: "Wide" }));
    });

    it("a body becomes a lead paragraph limited to 1 line", () => {
      assert.equal(body({ ...wide, body: "Lead" }), wideHtml({ title: "Wide", lead: LEAD1("Lead") }));
    });

    it("an empty body is left out", () => {
      assert.equal(body({ ...wide, body: "" }), wideHtml({ title: "Wide" }));
    });

    it("the capture is shown in the browser frame", () => {
      const notes = [];
      const html = body(wide, { smoke: false, capture: captureOf(1120, 524), notes });
      const browserHtml = `<div class="browser"><div class="bar"><i></i><i></i><i></i><b></b></div><img src="${DATA_URL}" alt=""></div>`;
      assert.deepStrictEqual({ html, notes }, { html: wideHtml({ title: "Wide", ui: browserHtml }), notes: [] });
    });
  });

  describe("steps", () => {
    const steps = { layout: "steps", title: "Steps", steps: [{ title: "One", body: "First" }, { title: "Two <2>", body: "Second" }, { title: "Three", body: "Third" }] };
    const cardsOf = (second = card(2, "Two &lt;2&gt;", "Second")) => card(1, "One", "First") + second + card(3, "Three", "Third");

    it("each step becomes a numbered card, in order", () => {
      assert.equal(body(steps), stepsHtml({ title: "Steps", cards: cardsOf() }));
    });

    it("the title is escaped and given line breaks", () => {
      assert.equal(body({ ...steps, title: "A <b>\nB" }), stepsHtml({ title: "A &lt;b&gt;<br>B", cards: cardsOf() }));
    });

    it("a step body is escaped and given no-wrap spans", () => {
      const html = body({ ...steps, steps: [steps.steps[0], { title: "Two <2>", body: "x <i> [[y]]" }, steps.steps[2]] });
      assert.equal(html, stepsHtml({ title: "Steps", cards: cardsOf(card(2, "Two &lt;2&gt;", 'x &lt;i&gt; <span class="nb">y</span>')) }));
    });

    it("a steps slide ignores the capture and adds no note", () => {
      const notes = [];
      assert.equal(body(steps, { smoke: false, capture: captureOf(9999, 9999), notes }), stepsHtml({ title: "Steps", cards: cardsOf() }));
      assert.deepStrictEqual(notes, []);
    });
  });

  describe("errors", () => {
    it("an unknown layout is rejected", () => {
      assert.throws(() => body({ layout: "grid", title: "x" }), { message: "未対応のレイアウト: grid" });
    });

    it("a text missing for a non-English locale is rejected, not replaced by English", () => {
      assert.throws(() => body({ layout: "wide", title: { en: "Wide" } }, { locale: "ja" }), { message: 'ja の文言が無い（英語へ代替しません）: {"en":"Wide"}' });
    });

    it("a missing icon file is rejected", () => {
      assert.throws(() => body({ layout: "wide", title: "x" }, { cfg: { ...cfg, iconFile: path.join(iconDir, "absent.png") } }), { code: "ENOENT" });
    });
  });
});

describe("renderPage", () => {
  const TEMPLATES = path.join(__dirname, "..", "webstore", "vitrina", "templates");
  const cfgOf = { palette: { primary: "#ff0000", secondary: "#00ff00" } };
  const size = { width: 1280, height: 800 };
  const rgbPng = pixelPng({ width: 1, height: 1, colorType: 2, pixels: Buffer.from([1, 2, 3]) });
  const FIT = { ok: true, level: 0, sizes: { title: "56px" }, problems: [] };

  /**
   * puppeteer の page の fake（テストごとに新規）。calls に呼び出しを順に残す。
   * nodes: CDP が返す文字入りの要素 [{ text, fonts: [{ familyName, glyphCount }] }]（nodeId は 2 から順）。
   */
  function fakePage({ fit = FIT, shot = rgbPng, nodes = [] } = {}) {
    const calls = [];
    const evaluateResults = [undefined, fit];
    const fontsOf = new Map(nodes.map((n, i) => [i + 2, n.fonts]));
    const tree = {
      nodeType: 9,
      children: [{ nodeType: 1, nodeName: "HTML", nodeId: 1, children: nodes.map((n, i) => ({ nodeType: 1, nodeName: "P", nodeId: i + 2, children: [{ nodeType: 3, nodeValue: n.text }] })) }],
    };
    const page = {
      setViewport: async (v) => void calls.push(["setViewport", v]),
      setContent: async (html, options) => void calls.push(["setContent", html, options]),
      evaluate: async () => {
        calls.push(["evaluate"]);
        return evaluateResults.shift();
      },
      screenshot: async (options) => {
        calls.push(["screenshot", options]);
        return shot;
      },
      createCDPSession: async () => {
        calls.push(["createCDPSession"]);
        return {
          send: async (method, params) => {
            if (method === "DOM.getDocument") return { root: tree };
            if (method === "DOM.resolveNode") return { object: { objectId: `o${params.nodeId}` } };
            if (method === "Runtime.callFunctionOn") return { result: { value: { visible: true } } };
            if (method === "CSS.getPlatformFontsForNode") return { fonts: fontsOf.get(params.nodeId) };
            return {};
          },
          detach: async () => void calls.push(["detach"]),
        };
      },
    };
    return { page, calls };
  }

  const expectedHtml = (body, { locale = "en", font = '"Segoe UI Variable Display", "Segoe UI", "Segoe UI Symbol", "Segoe UI Emoji", sans-serif', bodyClass = "" } = {}) => {
    const tokens = fs.readFileSync(path.join(TEMPLATES, "tokens.css"), "utf8");
    const fit = fs.readFileSync(path.join(TEMPLATES, "fit.js"), "utf8");
    const css = `:root{--h:0;--primary:#ff0000;--secondary:#00ff00;--font:${font};--w:1280px;--h-px:800px}`;
    return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><style>${css}\n${tokens}</style></head><body class="${bodyClass}"><div class="orb p"></div><div class="orb s"></div><div class="noise"></div>${body}<script>${fit}</script></body></html>`;
  };

  it("an RGB png page is rendered in order and returned with an ok report", async () => {
    const { page, calls } = fakePage();
    const result = await renderPage(page, { body: "<b>x</b>", locale: "en", cfg: cfgOf, size, checkFonts: false });
    assert.deepStrictEqual({ result, calls }, {
      result: { png: rgbPng, report: { ok: true, problems: [], notes: [], sizes: { title: "56px" }, level: 0 } },
      calls: [["setViewport", { width: 1280, height: 800, deviceScaleFactor: 1 }], ["setContent", expectedHtml("<b>x</b>"), { waitUntil: "load" }], ["evaluate"], ["evaluate"], ["screenshot", { type: "png", omitBackground: false }]],
    });
  });

  it("the document gets the locale's language tag, font stack and body class", async () => {
    const { page, calls } = fakePage();
    await renderPage(page, { body: "", locale: "zh_CN", cfg: cfgOf, size, bodyClass: "tile", checkFonts: false });
    const font = '"Microsoft YaHei UI", "Segoe UI Symbol", "Segoe UI Emoji", sans-serif';
    assert.deepStrictEqual(calls[1], ["setContent", expectedHtml("", { locale: "zh-CN", font, bodyClass: "tile" }), { waitUntil: "load" }]);
  });

  it("an RGBA screenshot is converted to colour type 2", async () => {
    const rgba = pixelPng({ width: 1, height: 1, colorType: 6, pixels: Buffer.from([1, 2, 3, 255]) });
    const { page } = fakePage({ shot: rgba });
    const { png } = await renderPage(page, { body: "", locale: "en", cfg: cfgOf, size, checkFonts: false });
    assert.equal(parseChunks(png)[0].data[9], 2);
  });

  it("a transparent screenshot is rejected", async () => {
    const { page } = fakePage({ shot: pixelPng({ width: 1, height: 1, colorType: 6, pixels: Buffer.from([1, 2, 3, 0]) }) });
    await assert.rejects(renderPage(page, { body: "", locale: "en", cfg: cfgOf, size, checkFonts: false }), { message: "透過ピクセルがあるため RGB へ変換できません" });
  });

  it("the jpeg format takes a quality-92 screenshot and returns it as is", async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const { page, calls } = fakePage({ shot: jpeg });
    const { png } = await renderPage(page, { body: "", locale: "en", cfg: cfgOf, size, format: "jpeg", checkFonts: false });
    assert.deepStrictEqual({ png, shot: calls.at(-1) }, { png: jpeg, shot: ["screenshot", { type: "jpeg", quality: 92, omitBackground: false }] });
  });

  it("the notes array passed in is returned in the report", async () => {
    const { page } = fakePage();
    const notes = ["縮小しました"];
    const { report } = await renderPage(page, { body: "", locale: "en", cfg: cfgOf, size, notes, checkFonts: false });
    assert.deepStrictEqual(report, { ok: true, problems: [], notes: ["縮小しました"], sizes: { title: "56px" }, level: 0 });
  });

  it("layout problems from the fit script are tagged as layout and make the report not ok", async () => {
    const fit = { ...FIT, level: 3, problems: [{ kind: "overflow-x", name: "title", scrollWidth: 900, clientWidth: 800 }] };
    const { page } = fakePage({ fit });
    const { report } = await renderPage(page, { body: "", locale: "en", cfg: cfgOf, size, checkFonts: false });
    assert.deepStrictEqual(report, { ok: false, problems: [{ type: "layout", kind: "overflow-x", name: "title", scrollWidth: 900, clientWidth: 800 }], notes: [], sizes: { title: "56px" }, level: 3 });
  });

  it("with font checking off the CDP session is never opened", async () => {
    const { page, calls } = fakePage({ nodes: [{ text: "x", fonts: [{ familyName: "Arial", glyphCount: 1 }] }] });
    await renderPage(page, { body: "", locale: "en", cfg: cfgOf, size, checkFonts: false });
    assert.equal(calls.some(([name]) => name === "createCDPSession"), false);
  });

  it("allowed fonts (including a derived name) give no font problem", async () => {
    const nodes = [{ text: "Hello", fonts: [{ familyName: "Segoe UI Variable Display", glyphCount: 5 }, { familyName: "Segoe UI Black", glyphCount: 2 }, { familyName: "Segoe UI Symbol", glyphCount: 1 }] }];
    const { page, calls } = fakePage({ nodes });
    const { report } = await renderPage(page, { body: "", locale: "en", cfg: cfgOf, size });
    assert.deepStrictEqual({ report, detached: calls.some(([name]) => name === "detach") }, { report: { ok: true, problems: [], notes: [], sizes: { title: "56px" }, level: 0 }, detached: true });
  });

  it("a font outside the allowed list is a font problem with a text sample and glyph count", async () => {
    const nodes = [{ text: "Hello", fonts: [{ familyName: "Arial", glyphCount: 5 }] }];
    const { page } = fakePage({ nodes });
    const { report } = await renderPage(page, { body: "", locale: "en", cfg: cfgOf, size });
    assert.deepStrictEqual(report, { ok: false, problems: [{ type: "font", family: "Arial", sample: "Hello", glyphs: 5 }], notes: [], sizes: { title: "56px" }, level: 0 });
  });

  it("the same bad font on several elements is one problem with summed glyphs and the sample of the last element (current behaviour)", async () => {
    const nodes = [{ text: "First", fonts: [{ familyName: "Arial", glyphCount: 5 }] }, { text: "Second", fonts: [{ familyName: "Arial", glyphCount: 6 }] }];
    const { page } = fakePage({ nodes });
    const { report } = await renderPage(page, { body: "", locale: "en", cfg: cfgOf, size });
    assert.deepStrictEqual(report.problems, [{ type: "font", family: "Arial", sample: "Second", glyphs: 11 }]);
  });

  it("two different bad fonts give two problems after the layout problems", async () => {
    const fit = { ...FIT, problems: [{ kind: "too-many-lines", name: "tagline", lines: 4, max: 3 }] };
    const nodes = [{ text: "A", fonts: [{ familyName: "Arial", glyphCount: 1 }, { familyName: "Courier New", glyphCount: 2 }] }];
    const { page } = fakePage({ fit, nodes });
    const { report } = await renderPage(page, { body: "", locale: "en", cfg: cfgOf, size });
    assert.deepStrictEqual(report.problems, [{ type: "layout", kind: "too-many-lines", name: "tagline", lines: 4, max: 3 }, { type: "font", family: "Arial", sample: "A", glyphs: 1 }, { type: "font", family: "Courier New", sample: "A", glyphs: 2 }]);
  });

  it("the font sample is cut at 40 characters", async () => {
    const nodes = [{ text: "x".repeat(41), fonts: [{ familyName: "Arial", glyphCount: 1 }] }];
    const { page } = fakePage({ nodes });
    const { report } = await renderPage(page, { body: "", locale: "en", cfg: cfgOf, size });
    assert.equal(report.problems[0].sample, "x".repeat(40));
  });

  it("a Japanese page accepts its own font and rejects the English one", async () => {
    const nodes = [{ text: "日本", fonts: [{ familyName: "Noto Sans JP", glyphCount: 2 }, { familyName: "Segoe UI", glyphCount: 1 }] }];
    const { page } = fakePage({ nodes });
    const { report } = await renderPage(page, { body: "", locale: "ja", cfg: cfgOf, size });
    assert.deepStrictEqual(report.problems, [{ type: "font", family: "Segoe UI", sample: "日本", glyphs: 1 }]);
  });

  it("an unsupported locale is rejected before the page is touched", async () => {
    const { page, calls } = fakePage();
    await assert.rejects(renderPage(page, { body: "", locale: "xx", cfg: cfgOf, size }), { message: "未対応のロケール: xx" });
    assert.deepStrictEqual(calls, []);
  });

  it("a failure in setContent is passed on and no screenshot is taken", async () => {
    const { page, calls } = fakePage();
    page.setContent = async () => {
      throw new Error("navigation failed");
    };
    await assert.rejects(renderPage(page, { body: "", locale: "en", cfg: cfgOf, size, checkFonts: false }), { message: "navigation failed" });
    assert.equal(calls.some(([name]) => name === "screenshot"), false);
  });
});
