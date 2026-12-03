"use strict";

/**
 * MemoCrypto（src/lib/memo-crypto.js、メモ帳の AES-256-GCM 暗号）のテスト。
 * 実行: `bun --bun run test test/memo-crypto.test.js`
 * 押し下げ判定: 全テストが WebCrypto を呼ぶ関数または純粋関数の直接テストで、これ以上速い層は無い（「残す」）。
 * 省いた low 関数: toBase64 1・fromBase64 1・toHex 0・importKey 1（直接の呼び出しは下のテストが通る）。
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

  describe("generateKey", () => {
    it("256bit の鍵を返す", async () => {
      assert.equal(b64Bytes((await M.generateKey()).raw).length, 32);
    });

    it("16 バイトの 16 進 keyId を返す", async () => {
      assert.match((await M.generateKey()).keyId, /^[0-9a-f]{32}$/);
    });
  });

  describe("importKey", () => {
    it("取り出せない鍵を作る", () => {
      assert.equal(key.extractable, false);
    });
  });

  describe("encrypt と decrypt", () => {
    it("空文字列を往復できる", async () => {
      assert.equal(await M.decrypt(key, keyId, 1, await M.encrypt(key, keyId, 1, "")), "");
    });

    it("マルチバイトと制御文字を往復できる", async () => {
      const text = "メモ📝 line1\nline2 \u0000 end";
      assert.equal(await M.decrypt(key, keyId, 1, await M.encrypt(key, keyId, 1, text)), text);
    });

    it("暗号文を 256 バイト単位に詰め、16 バイトのタグを足す（短い本文）", async () => {
      assert.equal(b64Bytes((await M.encrypt(key, keyId, 1, "a")).ct).length, 256 + 16);
    });

    it("暗号文を 256 バイト単位に詰め、16 バイトのタグを足す（300 文字）", async () => {
      assert.equal(b64Bytes((await M.encrypt(key, keyId, 1, "a".repeat(300))).ct).length, 512 + 16);
    });

    it("毎回 96bit の新しい IV を使う", async () => {
      const a = await M.encrypt(key, keyId, 1, "same");
      const b = await M.encrypt(key, keyId, 1, "same");
      assert.deepEqual([b64Bytes(a.iv).length, a.iv !== b.iv, a.ct !== b.ct], [12, true, true]);
    });

    it("暗号文に平文を含めない", async () => {
      const { ct } = await M.encrypt(key, keyId, 1, "secret-memo-text");
      assert.equal(b64Bytes(ct).includes("secret-memo-text"), false);
    });

    it("別の rev（AAD）では復号に失敗する", async () => {
      const enc = await M.encrypt(key, keyId, 1, "x");
      await assert.rejects(M.decrypt(key, keyId, 2, enc), /memo-decrypt-failed/);
    });

    it("別の keyId（AAD）では復号に失敗する", async () => {
      const enc = await M.encrypt(key, keyId, 1, "x");
      await assert.rejects(M.decrypt(key, "0".repeat(32), 1, enc), /memo-decrypt-failed/);
    });

    it("別の鍵では復号に失敗する", async () => {
      const enc = await M.encrypt(key, keyId, 1, "x");
      await assert.rejects(M.decrypt(otherKey, keyId, 1, enc), /memo-decrypt-failed/);
    });

    it("改ざんした暗号文は、エラーに本文を載せずに復号に失敗する", async () => {
      const enc = await M.encrypt(key, keyId, 1, "private-text");
      const bytes = b64Bytes(enc.ct);
      bytes[0] ^= 1;
      const err = await M.decrypt(key, keyId, 1, { iv: enc.iv, ct: bytes.toString("base64") }).catch((e) => e);
      assert.equal(err.message, "memo-decrypt-failed");
    });
  });

  describe("utf8Bytes", () => {
    it("UTF-8 のバイト数を数える", () => {
      assert.equal(M.utf8Bytes("aあ😀"), 1 + 3 + 4);
    });
  });

  describe("LIMIT_BYTES", () => {
    it("24576 バイト", () => {
      assert.equal(M.LIMIT_BYTES, 24576);
    });
  });

  describe("storedBytes", () => {
    it("空文字列は 0", () => {
      assert.equal(M.storedBytes(""), 0);
    });

    it("エスケープの要らない文字は UTF-8 のバイト数", () => {
      assert.equal(M.storedBytes("aあ😀"), 1 + 3 + 4);
    });

    it("引用符・バックスラッシュ・改行は JSON のエスケープ後の長さで数える", () => {
      assert.equal(M.storedBytes('"\\\n'), 6);
    });

    it("制御文字は \\u エスケープの 6 バイト", () => {
      assert.equal(M.storedBytes("\u0001"), 6);
    });
  });

  describe("splitChunks と joinChunks", () => {
    it("既定の大きさ 7000 文字で分割する", () => {
      assert.deepEqual(M.splitChunks("A".repeat(15001)).map((c) => c.length), [7000, 7000, 1001]);
    });

    it("指定した大きさで分割する", () => {
      assert.deepEqual(M.splitChunks("abcde", 2), ["ab", "cd", "e"]);
    });

    it("空文字列は空の配列にする", () => {
      assert.deepEqual(M.splitChunks(""), []);
    });

    it("分割したものを結合すると元に戻る", () => {
      const b64 = "A".repeat(15001);
      assert.equal(M.joinChunks(M.splitChunks(b64)), b64);
    });
  });
});
