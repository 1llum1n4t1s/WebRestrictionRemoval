"use strict";

/**
 * manifest-drift.test.js — manifest.json と manifest.firefox.json の drift 検知（契約テスト）。
 *
 * 両 manifest は完全独立ファイルで、content_scripts 配列は Firefox 専用の
 * volume-booster-mes エントリ 1 つを除き完全に重複記述している。新サイト対応や content script 追加時に
 * 片方だけ更新すると、Chrome では動くが Firefox では該当機能が注入されない（またはその逆）drift が起きる。
 * 両 content_scripts を正規化（Firefox 専用 mes エントリを除外）して比べ、片側更新漏れを検知する。
 * 新たに Firefox 専用エントリを増やす場合は FIREFOX_ONLY_MARKERS にマーカー（js 配列に含まれる特徴的なファイル名）を足す。
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const G = require("./_load-actions.js");

const ROOT = path.join(__dirname, "..");
const FONT_DIR = path.join(ROOT, "src/fonts/wikipedia");
const MANIFESTS = ["manifest.json", "manifest.firefox.json"];

/** Firefox 専用 content_scripts エントリを識別するマーカー (js 配列に含まれるファイル名)。 */
const FIREFOX_ONLY_MARKERS = ["src/content/volume-booster-mes.js"];

const readManifest = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, name), "utf8"));

/** Firefox 専用エントリ (mes 等) を取り除いた content_scripts を返す。 */
const stripFirefoxOnly = (contentScripts) =>
  contentScripts.filter((entry) => !FIREFOX_ONLY_MARKERS.some((marker) => (entry.js || []).includes(marker)));

describe("content_scripts", () => {
  it("manifest.json and manifest.firefox.json match except for the Firefox-only entries", () => {
    const chromeCs = stripFirefoxOnly(readManifest("manifest.json").content_scripts || []);
    const firefoxCs = stripFirefoxOnly(readManifest("manifest.firefox.json").content_scripts || []);
    assert.deepStrictEqual(
      firefoxCs,
      chromeCs,
      "(Firefox 専用エントリ以外に) drift がある。片方だけ content script を追加・変更していないか確認すること。",
    );
  });
});

describe("Wikipedia bundled fonts", () => {
  const files = [...new Set(G.WikipediaReader.FONTS.flatMap((font) => [font.regular, font.bold]))];

  for (const name of MANIFESTS) {
    it(`${name} exposes the fonts to Wikipedia only`, () => {
      assert.deepStrictEqual(readManifest(name).web_accessible_resources, [
        { resources: ["src/fonts/wikipedia/*.woff2"], matches: ["*://*.wikipedia.org/*"] },
      ]);
    });
  }

  for (const file of files) {
    it(`${file} is a valid WOFF2`, () => {
      assert.equal(fs.readFileSync(path.join(FONT_DIR, file)).subarray(0, 4).toString("ascii"), "wOF2");
    });
  }

  for (const license of ["LICENSE", "MPLUSRounded1c-OFL.txt"]) {
    it(`${license} is the SIL Open Font License`, () => {
      assert.match(fs.readFileSync(path.join(FONT_DIR, license), "utf8"), /SIL OPEN FONT LICENSE/);
    });
  }
});
