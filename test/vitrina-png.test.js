"use strict";

/**
 * vitrina-png.test.js — webstore/vitrina/lib/png.mjs（PNG の RGB 変換・JPEG 寸法の読み取り）の純粋関数テスト。
 * crc32 / unfilter は非公開なので、toRgb24 の出力（チャンクの CRC・フィルタの復元結果）から直接確かめる。
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { toRgb24, inspectJpeg } = require("../webstore/vitrina/lib/png.mjs");
const { crc32Bitwise, headerOnlyPng, pixelPng, parseChunks, decodeSubRgb, jpegSegment, jpegSof, JPEG_SOI } = require("./_vitrina-png.js");

/** 4x4 の決定的な画素列（フィルタの各分岐が選ばれるよう値を散らす）。 */
const pixels = (bpp, { alpha = 255 } = {}) => {
  const out = [];
  for (let i = 0; i < 16; i++) {
    for (let c = 0; c < 3; c++) out.push((i * 37 + c * 91 + 11) % 256);
    if (bpp === 4) out.push(alpha);
  }
  return out;
};

const RGB_EXPECTED = pixels(3);

describe("crc32", () => {
  it("the empty IEND chunk carries the well-known CRC 0xAE426082", () => {
    const out = toRgb24(pixelPng({ width: 4, height: 4, colorType: 6, pixels: pixels(4) }));
    const iend = parseChunks(out).find((c) => c.type === "IEND");
    assert.equal(iend.crc, 0xae426082);
  });

  it("a chunk with data (IHDR) carries the bitwise CRC of its type and data", () => {
    const out = toRgb24(pixelPng({ width: 4, height: 4, colorType: 6, pixels: pixels(4) }));
    const ihdr = parseChunks(out).find((c) => c.type === "IHDR");
    assert.equal(ihdr.crc, crc32Bitwise(ihdr.typeAndData));
  });

  it("a compressed chunk (IDAT) carries the bitwise CRC too", () => {
    const out = toRgb24(pixelPng({ width: 4, height: 4, colorType: 6, pixels: pixels(4) }));
    const idat = parseChunks(out).find((c) => c.type === "IDAT");
    assert.equal(idat.crc, crc32Bitwise(idat.typeAndData));
  });

  it("the CRC stays correct on a second call (cached table)", () => {
    const input = pixelPng({ width: 4, height: 4, colorType: 6, pixels: pixels(4) });
    toRgb24(input);
    const second = parseChunks(toRgb24(input)).find((c) => c.type === "IHDR");
    assert.equal(second.crc, crc32Bitwise(second.typeAndData));
  });
});

describe("unfilter (through toRgb24)", () => {
  const cases = [
    ["None (0)", [0]],
    ["Sub (1)", [1]],
    ["Up (2)", [2]],
    ["Average (3)", [3]],
    ["Paeth (4)", [4]],
    ["a different filter on every row", [0, 1, 2, 4]],
  ];
  for (const [name, filters] of cases) {
    it(`RGBA rows filtered with ${name} come back as the original pixels`, () => {
      const out = toRgb24(pixelPng({ width: 4, height: 4, colorType: 6, pixels: pixels(4), filters }));
      assert.deepStrictEqual(decodeSubRgb(out, 4, 4), RGB_EXPECTED);
    });
  }

  it("Paeth keeps the tie-breaking order (left, then up, then up-left) on low-contrast pixels", () => {
    // 値の幅を 0〜3 に絞り、pa・pb・pc が同値になる場面を数多く作る。
    const width = 16;
    const height = 16;
    const lowContrast = Array.from({ length: width * height * 4 }, (_, i) => (i * 7 + (i >> 3) * 5 + (i >> 5)) % 4);
    for (let i = 3; i < lowContrast.length; i += 4) lowContrast[i] = 255;
    const out = toRgb24(pixelPng({ width, height, colorType: 6, pixels: lowContrast, filters: [4] }));
    const expected = lowContrast.filter((_, i) => i % 4 !== 3);
    assert.deepStrictEqual(decodeSubRgb(out, width, height), expected);
  });

  it("Paeth picks the up pixel when up and up-left are equally close (left 0, up 3, up-left 1)", () => {
    // 2x2 の RGBA。R だけに値を置き、2 行目の右の画素で p = 2, pa = 2, pb = 1, pc = 1 になる。
    const px = [1, 0, 0, 255, 3, 0, 0, 255, 0, 0, 0, 255, 7, 0, 0, 255];
    const out = toRgb24(pixelPng({ width: 2, height: 2, colorType: 6, pixels: px, filters: [0, 4] }));
    assert.deepStrictEqual(decodeSubRgb(out, 2, 2), [1, 0, 0, 3, 0, 0, 0, 0, 0, 7, 0, 0]);
  });

  it("RGB (tRNS) rows use 3 bytes per pixel when looking left", () => {
    const out = toRgb24(pixelPng({ width: 4, height: 4, colorType: 2, pixels: pixels(3), filters: [1, 4], withTrns: true }));
    assert.deepStrictEqual(decodeSubRgb(out, 4, 4), RGB_EXPECTED);
  });

  it("an unknown filter type 5 is rejected", () => {
    const input = pixelPng({ width: 4, height: 4, colorType: 6, pixels: pixels(4), filters: [5] });
    assert.throws(() => toRgb24(input), /未対応の PNG フィルタ 5/);
  });
});

describe("toRgb24", () => {
  it("an RGB PNG without tRNS is returned as the same buffer", () => {
    const input = pixelPng({ width: 4, height: 4, colorType: 2, pixels: pixels(3) });
    assert.equal(toRgb24(input), input);
  });

  it("an RGB PNG with tRNS is rewritten without the tRNS chunk", () => {
    const out = toRgb24(pixelPng({ width: 4, height: 4, colorType: 2, pixels: pixels(3), withTrns: true }));
    assert.deepStrictEqual(parseChunks(out).map((c) => c.type), ["IHDR", "IDAT", "IEND"]);
  });

  it("an opaque RGBA PNG becomes colour type 2 with 8-bit depth", () => {
    const out = toRgb24(pixelPng({ width: 4, height: 4, colorType: 6, pixels: pixels(4) }));
    const ihdr = parseChunks(out)[0].data;
    assert.deepStrictEqual({ width: ihdr.readUInt32BE(0), height: ihdr.readUInt32BE(4), bitDepth: ihdr[8], colorType: ihdr[9], interlace: ihdr[12] }, { width: 4, height: 4, bitDepth: 8, colorType: 2, interlace: 0 });
  });

  it("an opaque RGBA PNG keeps the colour channels", () => {
    const out = toRgb24(pixelPng({ width: 4, height: 4, colorType: 6, pixels: pixels(4) }));
    assert.deepStrictEqual(decodeSubRgb(out, 4, 4), RGB_EXPECTED);
  });

  it("an RGBA PNG with one pixel at alpha 254 is rejected", () => {
    const px = pixels(4);
    px[4 * 5 + 3] = 254;
    const input = pixelPng({ width: 4, height: 4, colorType: 6, pixels: px });
    assert.throws(() => toRgb24(input), /透過ピクセルがあるため RGB へ変換できません/);
  });

  it("an RGBA PNG with alpha 0 is rejected", () => {
    const input = pixelPng({ width: 4, height: 4, colorType: 6, pixels: pixels(4, { alpha: 0 }) });
    assert.throws(() => toRgb24(input), /透過ピクセルがあるため/);
  });

  it("a 16-bit PNG is rejected", () => {
    const input = headerOnlyPng({ width: 4, height: 4, bitDepth: 16, colorType: 6 });
    assert.throws(() => toRgb24(input), /8bit・非インターレース以外/);
  });

  it("an interlaced PNG is rejected", () => {
    const input = headerOnlyPng({ width: 4, height: 4, colorType: 6, interlace: 1 });
    assert.throws(() => toRgb24(input), /8bit・非インターレース以外/);
  });

  it("a greyscale PNG (colour type 0) is rejected", () => {
    const input = headerOnlyPng({ width: 4, height: 4, colorType: 0 });
    assert.throws(() => toRgb24(input), /未対応のカラータイプ 0/);
  });

  it("a palette PNG (colour type 3) is rejected", () => {
    const input = headerOnlyPng({ width: 4, height: 4, colorType: 3 });
    assert.throws(() => toRgb24(input), /未対応のカラータイプ 3/);
  });

  it("bytes that are not a PNG are rejected", () => {
    assert.throws(() => toRgb24(Buffer.alloc(64)), /PNG ではありません/);
  });

  it("a PNG with several IDAT chunks is joined before inflating", () => {
    const single = pixelPng({ width: 4, height: 4, colorType: 6, pixels: pixels(4) });
    const [ihdr, idat, iend] = parseChunks(single);
    const half = Math.floor(idat.data.length / 2);
    const piece = (data) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length);
      const crc = Buffer.alloc(4);
      const typeAndData = Buffer.concat([Buffer.from("IDAT"), data]);
      crc.writeUInt32BE(crc32Bitwise(typeAndData));
      return Buffer.concat([length, typeAndData, crc]);
    };
    const whole = (c) => single.subarray(single.indexOf(c.typeAndData) - 4, single.indexOf(c.typeAndData) + c.typeAndData.length + 4);
    const split = Buffer.concat([single.subarray(0, 8), whole(ihdr), piece(idat.data.subarray(0, half)), piece(idat.data.subarray(half)), whole(iend)]);
    assert.deepStrictEqual(decodeSubRgb(toRgb24(split), 4, 4), RGB_EXPECTED);
  });
});

describe("inspectJpeg", () => {
  it("a baseline JPEG (SOF0) gives its size and component count", () => {
    const jpeg = Buffer.concat([JPEG_SOI, jpegSof(0xc0, { width: 1280, height: 800, components: 3 })]);
    assert.deepStrictEqual(inspectJpeg(jpeg), { height: 800, width: 1280, components: 3 });
  });

  it("a progressive JPEG (SOF2) is read the same way", () => {
    const jpeg = Buffer.concat([JPEG_SOI, jpegSof(0xc2, { width: 440, height: 280, components: 1 })]);
    assert.deepStrictEqual(inspectJpeg(jpeg), { height: 280, width: 440, components: 1 });
  });

  it("segments before the SOF (APP0) are skipped by length", () => {
    const jpeg = Buffer.concat([JPEG_SOI, jpegSegment(0xe0, Buffer.alloc(14, 1)), jpegSof(0xc0, { width: 1400, height: 560, components: 3 })]);
    assert.deepStrictEqual(inspectJpeg(jpeg), { height: 560, width: 1400, components: 3 });
  });

  for (const [name, marker] of [["DHT (0xC4)", 0xc4], ["JPG (0xC8)", 0xc8], ["DAC (0xCC)", 0xcc]]) {
    it(`the ${name} marker is not mistaken for a SOF`, () => {
      const jpeg = Buffer.concat([JPEG_SOI, jpegSegment(marker, Buffer.alloc(12, 2)), jpegSof(0xc0, { width: 100, height: 50, components: 3 })]);
      assert.deepStrictEqual(inspectJpeg(jpeg), { height: 50, width: 100, components: 3 });
    });
  }

  it("the highest SOF marker 0xCF is accepted", () => {
    const jpeg = Buffer.concat([JPEG_SOI, jpegSof(0xcf, { width: 64, height: 32, components: 3 })]);
    assert.deepStrictEqual(inspectJpeg(jpeg), { height: 32, width: 64, components: 3 });
  });

  it("a marker just above the SOF range (0xD0) is skipped, not read as a SOF", () => {
    const jpeg = Buffer.concat([JPEG_SOI, jpegSegment(0xd0, Buffer.alloc(12, 3)), jpegSof(0xc0, { width: 20, height: 10, components: 3 })]);
    assert.deepStrictEqual(inspectJpeg(jpeg), { height: 10, width: 20, components: 3 });
  });

  it("a SOF that ends exactly at the end of the buffer is found", () => {
    const full = Buffer.concat([JPEG_SOI, jpegSof(0xc0, { width: 8, height: 6, components: 3 })]);
    assert.deepStrictEqual(inspectJpeg(full.subarray(0, 12)), { height: 6, width: 8, components: 3 });
  });

  it("a SOF cut one byte short is not found", () => {
    const full = Buffer.concat([JPEG_SOI, jpegSof(0xc0, { width: 8, height: 6, components: 3 })]);
    assert.throws(() => inspectJpeg(full.subarray(0, 11)), /JPEG の SOF が見つかりません/);
  });

  it("a JPEG with no SOF is rejected", () => {
    const jpeg = Buffer.concat([JPEG_SOI, jpegSegment(0xe0, Buffer.alloc(14, 1)), jpegSegment(0xe1, Buffer.alloc(14, 1))]);
    assert.throws(() => inspectJpeg(jpeg), /JPEG の SOF が見つかりません/);
  });

  it("bytes without the SOI header are rejected", () => {
    assert.throws(() => inspectJpeg(Buffer.from([0x89, 0x50, 0x4e, 0x47])), /JPEG ではありません/);
  });

  it("a first byte that is not 0xFF is rejected even when the second is 0xD8", () => {
    assert.throws(() => inspectJpeg(Buffer.from([0x00, 0xd8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), /JPEG ではありません/);
  });

  it("the marker just below the SOF range (0xBF) is skipped, not read as a SOF", () => {
    const jpeg = Buffer.concat([JPEG_SOI, jpegSegment(0xbf, Buffer.alloc(12, 3)), jpegSof(0xc0, { width: 20, height: 10, components: 3 })]);
    assert.deepStrictEqual(inspectJpeg(jpeg), { height: 10, width: 20, components: 3 });
  });

  it("a second byte that is not 0xD8 is rejected", () => {
    assert.throws(() => inspectJpeg(Buffer.from([0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), /JPEG ではありません/);
  });

  it("a segment that does not start with 0xFF is rejected", () => {
    const jpeg = Buffer.concat([JPEG_SOI, Buffer.from([0x00, 0xc0, 0, 17, 8, 0, 6, 0, 8, 3, 1, 2, 3])]);
    assert.throws(() => inspectJpeg(jpeg), /JPEG のマーカーが不正です/);
  });
});
