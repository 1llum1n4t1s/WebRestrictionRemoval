"use strict";

/**
 * _vitrina-png.js — vitrina のテスト用に PNG / JPEG の最小バイト列を組み立てる補助。
 * 本体（webstore/vitrina/lib/png.mjs）の関数は使わず、PNG 仕様どおりにテスト側で独立に作る。
 */

const zlib = require("node:zlib");

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// 仕様の CRC32（多項式 0xEDB88320）。本体の実装とは別に、ビット単位で計算する。
const crc32Bitwise = (buffer) => {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const chunk = (type, data) => {
  const typeAndData = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32Bitwise(typeAndData));
  return Buffer.concat([length, typeAndData, crc]);
};

const ihdrData = ({ width, height, bitDepth = 8, colorType = 2, interlace = 0 }) => {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = bitDepth;
  data[9] = colorType;
  data[12] = interlace;
  return data;
};

/** IHDR と IEND だけの PNG（寸法・カラータイプの検査用。画素は持たない）。tRNS を足せる。 */
const headerOnlyPng = ({ width, height, bitDepth, colorType, interlace, withTrns = false }) => {
  const parts = [SIGNATURE, chunk("IHDR", ihdrData({ width, height, bitDepth, colorType, interlace }))];
  if (withTrns) parts.push(chunk("tRNS", Buffer.from([0, 0])));
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
};

const paeth = (left, up, upLeft) => {
  const p = left + up - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - up);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  return pb <= pc ? up : upLeft;
};

/** 生の画素行（フィルタ前）に、行ごとのフィルタ種別（0〜4、それ以外はそのまま書く）を適用して PNG の生データにする。 */
const filterRows = (pixels, width, height, bpp, filters) => {
  const stride = width * bpp;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const filter = filters[y % filters.length];
    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const here = pixels[y * stride + x];
      const left = x >= bpp ? pixels[y * stride + x - bpp] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? pixels[(y - 1) * stride + x - bpp] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) predicted = paeth(left, up, upLeft);
      raw[y * (stride + 1) + 1 + x] = (here - predicted) & 0xff;
    }
  }
  return raw;
};

/** 画素つきの PNG。pixels は行優先の 1 バイト列（bpp = 3: RGB / 4: RGBA）。 */
const pixelPng = ({ width, height, colorType, pixels, filters = [0], withTrns = false, bitDepth = 8, interlace = 0 }) => {
  const bpp = colorType === 6 ? 4 : 3;
  const raw = filterRows(pixels, width, height, bpp, filters);
  const parts = [SIGNATURE, chunk("IHDR", ihdrData({ width, height, bitDepth, colorType, interlace }))];
  if (withTrns) parts.push(chunk("tRNS", Buffer.from([0, 0])));
  parts.push(chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
};

/** チャンクを列挙する（署名の直後から）。CRC も返す。 */
const parseChunks = (buffer) => {
  const chunks = [];
  let offset = 8;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    const crc = buffer.readUInt32BE(offset + 8 + length);
    chunks.push({ type, data, crc, typeAndData: buffer.subarray(offset + 4, offset + 8 + length) });
    offset += 12 + length;
  }
  return chunks;
};

/** toRgb24 の出力（常に Sub フィルタの RGB）を、素の RGB 画素列へ戻す。 */
const decodeSubRgb = (buffer, width, height) => {
  const idat = Buffer.concat(parseChunks(buffer).filter((c) => c.type === "IDAT").map((c) => c.data));
  const raw = zlib.inflateSync(idat);
  const stride = width * 3;
  const out = [];
  for (let y = 0; y < height; y++) {
    if (raw[y * (stride + 1)] !== 1) throw new Error("Sub フィルタではありません");
    for (let x = 0; x < stride; x++) {
      const left = x >= 3 ? out[y * stride + x - 3] : 0;
      out.push((raw[y * (stride + 1) + 1 + x] + left) & 0xff);
    }
  }
  return out;
};

/** JPEG のセグメント（マーカー + 長さ + 本体）。 */
const jpegSegment = (marker, payload) => {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), length, Buffer.from(payload)]);
};

/** SOF セグメント（精度 8、寸法、成分数。成分記述は成分数ぶんの 3 バイト）。 */
const jpegSof = (marker, { width, height, components }) => {
  const body = Buffer.alloc(6 + components * 3);
  body[0] = 8;
  body.writeUInt16BE(height, 1);
  body.writeUInt16BE(width, 3);
  body[5] = components;
  return jpegSegment(marker, body);
};

const JPEG_SOI = Buffer.from([0xff, 0xd8]);

module.exports = { crc32Bitwise, headerOnlyPng, pixelPng, parseChunks, decodeSubRgb, jpegSegment, jpegSof, JPEG_SOI, SIGNATURE };
