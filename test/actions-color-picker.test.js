"use strict";

/**
 * src/lib/actions.js の ColorPicker の cognitive complexity が高い純粋関数のテスト。
 * hslToRgb / rgbToHsv / hsvToRgb / parseColorInput が対象（その他は cccc 基準以下のため書かない）。
 *
 * 実行: `bun test ./test/actions-color-picker.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");

const CP = G.ColorPicker;

describe("ColorPicker.hslToRgb", () => {
  const cases = [
    ["黒（l=0）", [0, 0, 0], { r: 0, g: 0, b: 0 }],
    ["白（l=100）", [0, 0, 100], { r: 255, g: 255, b: 255 }],
    ["灰色（s=0, l=50）", [0, 0, 50], { r: 128, g: 128, b: 128 }],
    ["赤（0°）", [0, 100, 50], { r: 255, g: 0, b: 0 }],
    ["橙（30°。0〜60° の区間）", [30, 100, 50], { r: 255, g: 128, b: 0 }],
    ["黄緑（90°。60〜120° の区間）", [90, 100, 50], { r: 128, g: 255, b: 0 }],
    ["緑（120°）", [120, 100, 50], { r: 0, g: 255, b: 0 }],
    ["青緑（150°。120〜180° の区間）", [150, 100, 50], { r: 0, g: 255, b: 128 }],
    ["空色（210°。180〜240° の区間）", [210, 100, 50], { r: 0, g: 128, b: 255 }],
    ["青（240°）", [240, 100, 50], { r: 0, g: 0, b: 255 }],
    ["紫（270°。240〜300° の区間）", [270, 100, 50], { r: 128, g: 0, b: 255 }],
    ["桃（330°。300〜360° の区間）", [330, 100, 50], { r: 255, g: 0, b: 128 }],
    ["色相 360° は 0° に巻き戻す", [360, 100, 50], { r: 255, g: 0, b: 0 }],
    ["負の色相は 360 を足して巻き戻す", [-120, 100, 50], { r: 0, g: 0, b: 255 }],
    ["s と l が 100 超はクランプ", [0, 999, 999], { r: 255, g: 255, b: 255 }],
    ["s が負は 0 にクランプ", [0, -50, 50], { r: 128, g: 128, b: 128 }],
    ["色相が NaN は黒", [NaN, 50, 50], { r: 0, g: 0, b: 0 }],
    ["彩度が NaN は黒", [0, NaN, 50], { r: 0, g: 0, b: 0 }],
    ["明度が NaN は黒", [0, 50, NaN], { r: 0, g: 0, b: 0 }],
  ];
  for (const [name, [h, s, l], expected] of cases) {
    it(name, () => {
      assert.deepEqual(CP.hslToRgb(h, s, l), expected);
    });
  }
});

describe("ColorPicker.rgbToHsv", () => {
  const cases = [
    ["赤", { r: 255, g: 0, b: 0 }, { h: 0, s: 100, v: 100 }],
    ["緑", { r: 0, g: 255, b: 0 }, { h: 120, s: 100, v: 100 }],
    ["青", { r: 0, g: 0, b: 255 }, { h: 240, s: 100, v: 100 }],
    ["黄（赤と緑が同値の最大）", { r: 255, g: 255, b: 0 }, { h: 60, s: 100, v: 100 }],
    ["シアン（緑と青が同値の最大）", { r: 0, g: 255, b: 255 }, { h: 180, s: 100, v: 100 }],
    ["マゼンタ（赤が最大で緑 < 青）", { r: 255, g: 0, b: 255 }, { h: 300, s: 100, v: 100 }],
    ["赤が最大で緑 < 青のバラ色", { r: 255, g: 0, b: 128 }, { h: 330, s: 100, v: 100 }],
    ["色相が 360 に丸まるときは 0", { r: 255, g: 0, b: 1 }, { h: 0, s: 100, v: 100 }],
    ["黒", { r: 0, g: 0, b: 0 }, { h: 0, s: 0, v: 0 }],
    ["白", { r: 255, g: 255, b: 255 }, { h: 0, s: 0, v: 100 }],
    ["灰色", { r: 128, g: 128, b: 128 }, { h: 0, s: 0, v: 50 }],
    ["範囲外の成分はクランプ", { r: 300, g: -20, b: 0 }, { h: 0, s: 100, v: 100 }],
    ["null は黒", null, { h: 0, s: 0, v: 0 }],
    ["数値でない成分は 0", { r: "x", g: 255, b: 0 }, { h: 120, s: 100, v: 100 }],
  ];
  for (const [name, rgb, expected] of cases) {
    it(name, () => {
      assert.deepEqual(CP.rgbToHsv(rgb), expected);
    });
  }
});

describe("ColorPicker.hsvToRgb", () => {
  const cases = [
    ["赤（0°）", [0, 100, 100], { r: 255, g: 0, b: 0 }],
    ["橙（30°）", [30, 100, 100], { r: 255, g: 128, b: 0 }],
    ["黄緑（90°）", [90, 100, 100], { r: 128, g: 255, b: 0 }],
    ["緑（120°）", [120, 100, 100], { r: 0, g: 255, b: 0 }],
    ["青緑（150°）", [150, 100, 100], { r: 0, g: 255, b: 128 }],
    ["空色（210°）", [210, 100, 100], { r: 0, g: 128, b: 255 }],
    ["紫（270°）", [270, 100, 100], { r: 128, g: 0, b: 255 }],
    ["桃（330°）", [330, 100, 100], { r: 255, g: 0, b: 128 }],
    ["白（s=0, v=100）", [0, 0, 100], { r: 255, g: 255, b: 255 }],
    ["灰色（s=0, v=50）", [0, 0, 50], { r: 128, g: 128, b: 128 }],
    ["明度 0 は色相によらず黒", [120, 100, 0], { r: 0, g: 0, b: 0 }],
    ["色相 360° は 0° に巻き戻す", [360, 100, 100], { r: 255, g: 0, b: 0 }],
    ["負の色相は巻き戻す", [-120, 100, 100], { r: 0, g: 0, b: 255 }],
    ["s と v が 100 超はクランプ", [0, 999, 999], { r: 255, g: 0, b: 0 }],
    ["s が負は 0 にクランプ", [0, -10, 100], { r: 255, g: 255, b: 255 }],
    ["色相が NaN は黒", [NaN, 50, 50], { r: 0, g: 0, b: 0 }],
    ["彩度が NaN は黒", [0, NaN, 50], { r: 0, g: 0, b: 0 }],
    ["明度が NaN は黒", [0, 50, NaN], { r: 0, g: 0, b: 0 }],
  ];
  for (const [name, [h, s, v], expected] of cases) {
    it(name, () => {
      assert.deepEqual(CP.hsvToRgb(h, s, v), expected);
    });
  }

  describe("HEX → HSV → HEX の往復（丸め誤差で色が変わらない）", () => {
    for (const hex of ["#c0605a", "#2f6f4f", "#123456", "#ffffff", "#000000"]) {
      it(hex, () => {
        const rgb = {
          r: parseInt(hex.slice(1, 3), 16),
          g: parseInt(hex.slice(3, 5), 16),
          b: parseInt(hex.slice(5, 7), 16),
        };
        const hsv = CP.rgbToHsv(rgb);
        const back = CP.hsvToRgb(hsv.h, hsv.s, hsv.v);
        const maxDiff = Math.max(Math.abs(back.r - rgb.r), Math.abs(back.g - rgb.g), Math.abs(back.b - rgb.b));
        assert.equal(maxDiff <= 2, true, `${hex} の往復誤差 ${maxDiff}`);
      });
    }
  });
});

describe("ColorPicker.parseColorInput", () => {
  const parse = CP.parseColorInput;

  describe("HEX", () => {
    const cases = [
      ["# 付きの大文字", "#C0605A", "#c0605a"],
      ["# なし", "c0605a", "#c0605a"],
      ["3 桁短縮と前後の余白", " #abc ", "#aabbcc"],
    ];
    for (const [name, input, expected] of cases) {
      it(name, () => assert.equal(parse(input), expected));
    }
  });

  describe("RGB", () => {
    const cases = [
      ["関数表記", "rgb(192, 96, 90)", "#c0605a"],
      ["関数名が大文字", "RGB(192,96,90)", "#c0605a"],
      ["素の 3 数値（カンマ区切り。UI の RGB 欄の表記）", "192, 96, 90", "#c0605a"],
      ["素の 3 数値（空白区切り）", "192 96 90", "#c0605a"],
      ["alpha（スラッシュ区切り）は無視", "rgba(192 96 90 / 0.5)", "#c0605a"],
      ["alpha（4 つ目の値）は無視", "rgba(192, 96, 90, 0.5)", "#c0605a"],
      ["パーセント指定", "rgb(100%, 0%, 0%)", "#ff0000"],
      ["素の数値で 1 番目だけ % は RGB", "100%, 0, 0", "#ff0000"],
      ["小数の成分は丸める", "191.6, 96.4, 90", "#c0605a"],
      ["範囲外の成分はクランプ", "rgb(300, -20, 255)", "#ff00ff"],
    ];
    for (const [name, input, expected] of cases) {
      it(name, () => assert.equal(parse(input), expected));
    }
  });

  describe("HSL", () => {
    const cases = [
      ["関数表記", "hsl(0, 100%, 50%)", "#ff0000"],
      ["deg 単位", "hsl(120deg 100% 50%)", "#00ff00"],
      ["hsla の alpha は無視", "hsla(240, 100%, 50%, 0.3)", "#0000ff"],
      ["素の 3 数値（° 付き。UI の HSL 欄の表記）", "240°, 100%, 50%", "#0000ff"],
      ["素の 3 数値（2 番目に % があれば HSL）", "0, 100%, 50%", "#ff0000"],
      ["素の 3 数値（3 番目だけ % でも HSL）", "0 100 50%", "#ff0000"],
      ["素の 3 数値（1 番目が deg なら HSL）", "120deg 100 50", "#00ff00"],
    ];
    for (const [name, input, expected] of cases) {
      it(name, () => assert.equal(parse(input), expected));
    }
  });

  describe("読み取れない入力は null", () => {
    const cases = [
      ["空文字", ""],
      ["空白だけ", "   "],
      ["# 始まりで HEX として読めない値は数値列にしない", "#12345"],
      ["成分が足りない素の値", "192, 96"],
      ["成分が足りない関数表記", "rgb(192, 96)"],
      ["RGB に数値でない成分", "rgb(a, b, c)"],
      ["3 番目だけ数値でない", "rgb(1, 2, x)"],
      ["HSL に数値でない成分", "hsl(a, b, c)"],
      ["未対応の関数表記", "hoge(1, 2, 3)"],
      ["CSS の名前付き色", "tomato"],
      ["null", null],
      ["undefined", undefined],
      ["文字列でない値", 123456],
    ];
    for (const [name, input] of cases) {
      it(name, () => assert.equal(parse(input), null));
    }
  });
});
