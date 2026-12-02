"use strict";

/**
 * vitrina-compose.test.js — webstore/vitrina/lib/compose.mjs（テンプレート差し込み・実UI枠・スライド本文）の純粋関数テスト。
 * slideBody は同梱テンプレートと一時フォルダーに作ったアイコン PNG を読むだけで、ブラウザは使わない。
 */

const { after, before, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { frameHtml, renderTemplate, slideBody } = require("../webstore/vitrina/lib/compose.mjs");
const { pixelPng } = require("./_vitrina-png.js");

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

  it("a missing escaped key is rejected", () => {
    assert.throws(() => renderTemplate("{{a}}", {}), /テンプレートの値が未指定: a/);
  });

  it("a missing raw key is rejected", () => {
    assert.throws(() => renderTemplate("{{{a}}}", {}), /テンプレートの値が未指定: a/);
  });

  it("a raw value that contains another placeholder is expanded again (current behaviour)", () => {
    assert.equal(renderTemplate("{{{r}}}", { r: "{{e}}", e: "<" }), "&lt;");
  });

  // 不具合の疑い: 差し込み済みの生 HTML（利用者の文言を含む）の中の {{key}} まで再展開される。
  // 直すなら、2 種の置換を 1 回の走査にまとめる。本体は変更しない方針のため固定テストと対で skip にしてある。
  it.skip("a raw value that contains another placeholder stays as written (desired behaviour)", () => {
    assert.equal(renderTemplate("{{{r}}}", { r: "{{e}}", e: "<" }), "{{e}}");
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

    it("a browser frame is 1120x560 whatever the capture says", () => {
      const html = frameHtml({ capture: captureOf(1, 1, { smokeWidth: 300, smokeHeight: 400 }), kind: "browser", smoke: true });
      assert.equal(html, '<div class="ui-frame smoke-board" style="width:1120px;height:560px">SMOKE</div>');
    });
  });

  describe("browser frame", () => {
    const browser = (width, height) => {
      const notes = [];
      const html = frameHtml({ capture: captureOf(width, height), kind: "browser", notes });
      return { html, notes };
    };

    it("a 1120x524 capture is wrapped in the browser bar with no note", () => {
      assert.deepStrictEqual(browser(1120, 524), { html: `<div class="browser"><div class="bar"><i></i><i></i><i></i><b></b></div><img src="${DATA_URL}" alt=""></div>`, notes: [] });
    });

    it("a capture 1px wider than the reference gives no note", () => {
      assert.deepStrictEqual(browser(1121, 524).notes, []);
    });

    it("a capture 2px wider than the reference gives a note", () => {
      assert.deepStrictEqual(browser(1122, 524).notes, ["ブラウザ枠の撮影は 1120x524 が基準（実際 1122x524）。cover で収めています"]);
    });

    it("a capture 1px shorter than the reference gives no note", () => {
      assert.deepStrictEqual(browser(1120, 523).notes, []);
    });

    it("a capture 2px shorter than the reference gives a note", () => {
      assert.deepStrictEqual(browser(1120, 522).notes, ["ブラウザ枠の撮影は 1120x524 が基準（実際 1120x522）。cover で収めています"]);
    });

    it("a capture 2px narrower than the reference gives a note", () => {
      assert.deepStrictEqual(browser(1118, 524).notes, ["ブラウザ枠の撮影は 1120x524 が基準（実際 1118x524）。cover で収めています"]);
    });
  });

  describe("ui frame", () => {
    const ui = (width, height, max) => {
      const notes = [];
      const html = frameHtml({ capture: captureOf(width, height), kind: "ui", max, notes });
      return { html, notes };
    };
    const frame = (w, h) => `<div class="ui-frame" style="width:${w}px;height:${h}px"><img src="${DATA_URL}" width="${w}" height="${h}" alt=""></div>`;

    it("a capture that fits is placed at its own size with no note", () => {
      assert.deepStrictEqual(ui(400, 500, { width: 552, height: 672 }), { html: frame(400, 500), notes: [] });
    });

    it("a capture exactly as large as the limit is not shrunk", () => {
      assert.deepStrictEqual(ui(552, 672, { width: 552, height: 672 }), { html: frame(552, 672), notes: [] });
    });

    it("a capture too wide is shrunk to the width limit, with a note", () => {
      assert.deepStrictEqual(ui(1104, 400, { width: 552, height: 672 }), { html: frame(552, 200), notes: ["実UIが枠に収まらないため 50% に縮小しました（1104x400）"] });
    });

    it("a capture too tall is shrunk to the height limit, with a note", () => {
      assert.deepStrictEqual(ui(300, 1344, { width: 552, height: 672 }), { html: frame(150, 672), notes: ["実UIが枠に収まらないため 50% に縮小しました（300x1344）"] });
    });

    it("a width scaled to a half pixel rounds up", () => {
      assert.deepStrictEqual(ui(101, 1344, { width: 552, height: 672 }).html, frame(51, 672));
    });

    it("the tighter of the two limits wins when both are exceeded", () => {
      assert.deepStrictEqual(ui(2000, 1000, { width: 500, height: 480 }), { html: frame(500, 250), notes: ["実UIが枠に収まらないため 25% に縮小しました（2000x1000）"] });
    });

    it("scaled sizes are rounded to whole pixels", () => {
      assert.deepStrictEqual(ui(1000, 101, { width: 500, height: 672 }).html, frame(500, 51));
    });

    it("the percentage in the note is rounded to a whole number", () => {
      assert.deepStrictEqual(ui(1000, 100, { width: 556, height: 672 }).notes, ["実UIが枠に収まらないため 56% に縮小しました（1000x100）"]);
    });
  });
});

describe("slideBody", () => {
  // icons/icon-*.png は生成物（.gitignore 済み）で CI のチェックアウトに無いため、一時フォルダーに作った小さな PNG を使う。
  const cfg = { brand: "A&B", iconFile: "" };
  let iconDir;
  before(() => {
    iconDir = fs.mkdtempSync(path.join(os.tmpdir(), "vitrina-compose-test-"));
    cfg.iconFile = path.join(iconDir, "icon-16.png");
    fs.writeFileSync(cfg.iconFile, pixelPng({ width: 1, height: 1, colorType: 2, pixels: Buffer.from([255, 0, 0]) }));
  });
  after(() => {
    fs.rmSync(iconDir, { recursive: true, force: true });
  });

  const body = (slide, extra = {}) => slideBody({ slide, locale: "en", cfg, messages: {}, capture: undefined, smoke: true, notes: [], ...extra });

  describe("hero", () => {
    const hero = { layout: "hero", tagline: "Fast\n[[and]] <free>", chips: ["One", "Two <2>"] };

    it("the product name defaults to the brand, escaped", () => {
      assert.ok(body(hero).includes("A&amp;B"));
    });

    it("an explicit product name replaces the brand", () => {
      const html = body({ ...hero, product: "Custom" });
      assert.deepStrictEqual({ custom: html.includes("Custom"), brand: html.includes("A&amp;B") }, { custom: true, brand: false });
    });

    it("the tagline is escaped, then gets line breaks and no-wrap spans", () => {
      assert.ok(body(hero).includes('Fast<br><span class="nb">and</span> &lt;free&gt;'));
    });

    it("every newline in the tagline becomes a line break", () => {
      assert.ok(body({ ...hero, tagline: "a\nb\nc" }).includes("a<br>b<br>c"));
    });

    it("each chip is its own span, joined without separators", () => {
      assert.ok(body(hero).includes('<span class="chip">One</span><span class="chip">Two &lt;2&gt;</span>'));
    });

    it("the ui frame is limited to 552x672", () => {
      const html = body(hero, { smoke: false, capture: captureOf(1104, 1344) });
      assert.ok(html.includes('<div class="ui-frame" style="width:552px;height:672px">'));
    });

    it("the icon is embedded as a data URI", () => {
      assert.ok(body(hero).includes(`data:image/png;base64,${fs.readFileSync(cfg.iconFile).toString("base64")}`));
    });
  });

  describe("feature", () => {
    const feature = { layout: "feature", title: "Title <1>" };

    it("the title is escaped and the optional parts are left out", () => {
      const html = body(feature);
      assert.deepStrictEqual({ title: html.includes("Title &lt;1&gt;"), kicker: html.includes('class="kicker"'), lead: html.includes('class="lead"'), bullets: html.includes('class="bullets"') }, { title: true, kicker: false, lead: false, bullets: false });
    });

    it("a kicker becomes a kicker paragraph", () => {
      assert.ok(body({ ...feature, kicker: "New" }).includes('<p class="kicker">New</p>'));
    });

    it("a body becomes a lead paragraph limited to 6 lines", () => {
      assert.ok(body({ ...feature, body: "Lead" }).includes('<p class="lead" data-fit="lead" data-sizes="24,22,20" data-max-lines="6">Lead</p>'));
    });

    it("bullets become list items", () => {
      assert.ok(body({ ...feature, bullets: ["a", "b <c>"] }).includes('<ul class="bullets" data-fit="bullets" data-sizes="22,20,18,18"><li>a</li><li>b &lt;c&gt;</li></ul>'));
    });

    it("an empty bullet list gives no list", () => {
      assert.equal(body({ ...feature, bullets: [] }).includes('class="bullets"'), false);
    });

    it("the ui frame is limited to 618x672", () => {
      const html = body(feature, { smoke: false, capture: captureOf(1236, 1344) });
      assert.ok(html.includes('<div class="ui-frame" style="width:618px;height:672px">'));
    });
  });

  describe("wide", () => {
    const wide = { layout: "wide", title: "Wide" };

    it("without a body there is no lead", () => {
      assert.equal(body(wide).includes('class="lead"'), false);
    });

    it("a body becomes a lead paragraph limited to 1 line", () => {
      assert.ok(body({ ...wide, body: "Lead" }).includes('<p class="lead" data-fit="lead" data-sizes="24,22,20" data-max-lines="1">Lead</p>'));
    });

    it("the capture is shown in the browser frame", () => {
      const html = body(wide, { smoke: false, capture: captureOf(1120, 524) });
      assert.ok(html.includes('<div class="browser">'));
    });
  });

  describe("steps", () => {
    const steps = { layout: "steps", title: "Steps", steps: [{ title: "One", body: "First" }, { title: "Two <2>", body: "Second" }, { title: "Three", body: "Third" }] };

    it("each step becomes a numbered card, in order", () => {
      const html = body(steps);
      const cards = [...html.matchAll(/<div class="num">(\d)<\/div><h3>([^<]*(?:&lt;[^<]*)?)<\/h3><p>([^<]*)<\/p>/g)].map((m) => [m[1], m[2], m[3]]);
      assert.deepStrictEqual(cards, [["1", "One", "First"], ["2", "Two &lt;2&gt;", "Second"], ["3", "Three", "Third"]]);
    });

    it("the title is escaped and given line breaks", () => {
      assert.ok(body({ ...steps, title: "A <b>\nB" }).includes("A &lt;b&gt;<br>B"));
    });

    it("a step body is escaped and given no-wrap spans", () => {
      assert.ok(body({ ...steps, steps: [{ title: "t", body: "x <i> [[y]]" }, steps.steps[1], steps.steps[2]] }).includes('<p>x &lt;i&gt; <span class="nb">y</span></p>'));
    });
  });

  describe("errors", () => {
    it("an unknown layout is rejected", () => {
      assert.throws(() => body({ layout: "grid", title: "x" }), /未対応のレイアウト: grid/);
    });

    it("a text missing for a non-English locale is rejected, not replaced by English", () => {
      assert.throws(() => body({ layout: "wide", title: { en: "Wide" } }, { locale: "ja" }), /ja の文言が無い/);
    });
  });
});
