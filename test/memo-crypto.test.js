"use strict";

/**
 * memo-crypto.js（メモ帳の AES-256-GCM 暗号）のテスト。
 * 実行: `bun --bun run test test/memo-crypto.test.js`
 */

const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
require("../src/lib/memo-crypto");

const M = globalThis.MemoCrypto;
const b64Bytes = (b64) => Buffer.from(b64, "base64");

describe("MemoCrypto", () => {
  let keyId;
  let key;
  let otherKey;
  before(async () => {
    const generated = await M.generateKey();
    keyId = generated.keyId;
    key = await M.importKey(generated.raw);
    otherKey = await M.importKey((await M.generateKey()).raw);
  });

  it("generateKey returns a 256bit key and a 16 byte hex keyId", async () => {
    const g = await M.generateKey();
    assert.equal(b64Bytes(g.raw).length, 32);
    assert.match(g.keyId, /^[0-9a-f]{32}$/);
  });

  it("importKey makes a non-extractable key", () => {
    assert.equal(key.extractable, false);
  });

  it("round-trips multibyte text and an empty string", async () => {
    for (const text of ["", "メモ📝 line1\nline2 \u0000 end"]) {
      assert.equal(await M.decrypt(key, keyId, 1, await M.encrypt(key, keyId, 1, text)), text);
    }
  });

  it("pads the ciphertext to 256 byte units plus the 16 byte tag", async () => {
    const short = await M.encrypt(key, keyId, 1, "a");
    const long = await M.encrypt(key, keyId, 1, "a".repeat(300));
    assert.equal(b64Bytes(short.ct).length, 256 + 16);
    assert.equal(b64Bytes(long.ct).length, 512 + 16);
  });

  it("uses a fresh 96bit IV every time", async () => {
    const a = await M.encrypt(key, keyId, 1, "same");
    const b = await M.encrypt(key, keyId, 1, "same");
    assert.equal(b64Bytes(a.iv).length, 12);
    assert.notEqual(a.iv, b.iv);
    assert.notEqual(a.ct, b.ct);
  });

  it("does not contain the plaintext in the ciphertext", async () => {
    const { ct } = await M.encrypt(key, keyId, 1, "secret-memo-text");
    assert.equal(b64Bytes(ct).includes("secret-memo-text"), false);
  });

  it("fails to decrypt with a different rev (AAD)", async () => {
    const enc = await M.encrypt(key, keyId, 1, "x");
    await assert.rejects(M.decrypt(key, keyId, 2, enc), /memo-decrypt-failed/);
  });

  it("fails to decrypt with a different keyId (AAD)", async () => {
    const enc = await M.encrypt(key, keyId, 1, "x");
    await assert.rejects(M.decrypt(key, "0".repeat(32), 1, enc), /memo-decrypt-failed/);
  });

  it("fails to decrypt with a different key", async () => {
    const enc = await M.encrypt(key, keyId, 1, "x");
    await assert.rejects(M.decrypt(otherKey, keyId, 1, enc), /memo-decrypt-failed/);
  });

  it("fails to decrypt tampered ciphertext without leaking the text in the error", async () => {
    const enc = await M.encrypt(key, keyId, 1, "private-text");
    const bytes = b64Bytes(enc.ct);
    bytes[0] ^= 1;
    const err = await M.decrypt(key, keyId, 1, { iv: enc.iv, ct: bytes.toString("base64") }).catch((e) => e);
    assert.equal(err.message, "memo-decrypt-failed");
  });

  it("utf8Bytes counts bytes and LIMIT_BYTES is 24576", () => {
    assert.equal(M.utf8Bytes("aあ😀"), 1 + 3 + 4);
    assert.equal(M.LIMIT_BYTES, 24576);
  });

  it("storedBytes counts the JSON-escaped body without the envelope", () => {
    assert.equal(M.storedBytes(""), 0);
    assert.equal(M.storedBytes("aあ😀"), 1 + 3 + 4);
    assert.equal(M.storedBytes('"\\\n'), 6);
    assert.equal(M.storedBytes("\u0001"), 6);
  });

  it("splitChunks and joinChunks round-trip with the default and a custom size", () => {
    const b64 = "A".repeat(15001);
    const chunks = M.splitChunks(b64);
    assert.deepEqual(chunks.map((c) => c.length), [7000, 7000, 1001]);
    assert.equal(M.joinChunks(chunks), b64);
    assert.deepEqual(M.splitChunks("abcde", 2), ["ab", "cd", "e"]);
    assert.deepEqual(M.splitChunks(""), []);
  });
});
