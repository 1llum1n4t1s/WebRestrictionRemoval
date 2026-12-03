"use strict";

// メモ帳の暗号化（AES-256-GCM）。鍵・平文はログやエラーメッセージに出さない。
(() => {
  if (globalThis.MemoCrypto) return;

  const FORMAT_VERSION = 1;
  const LIMIT_BYTES = 24576;
  const PAD_UNIT = 256;
  const IV_BYTES = 12;
  const KEY_ID_BYTES = 16;

  const toBase64 = (bytes) => {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  };

  const fromBase64 = (b64) => {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };

  const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

  const aad = (keyId, rev) => new TextEncoder().encode(`vuora-memo/${FORMAT_VERSION}/body/${keyId}/${rev}`);

  /** 平文 UTF-8 のバイト数（容量判定用）。 */
  const utf8Bytes = (text) => new TextEncoder().encode(String(text)).length;

  /** 暗号化前に実際に保存される本文のバイト数（JSON エスケープ後。前後の引用符は除く）。容量判定と使用量表示はこれで行う。 */
  const storedBytes = (text) => new TextEncoder().encode(JSON.stringify(String(text))).length - 2;

  /** 新しい 256bit 鍵と 16 バイトのランダム keyId を作る。 */
  async function generateKey() {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const keyId = toHex(crypto.getRandomValues(new Uint8Array(KEY_ID_BYTES)));
    return { keyId, raw: toBase64(raw) };
  }

  /** raw(base64) から extractable:false の AES-GCM 鍵を作る。 */
  async function importKey(rawBase64) {
    return crypto.subtle.importKey("raw", fromBase64(rawBase64), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  }

  /** {"t":text} を UTF-8 化して 256 バイト単位まで 0x00 で埋め、暗号化する。 */
  async function encrypt(cryptoKey, keyId, rev, text) {
    const body = new TextEncoder().encode(JSON.stringify({ t: String(text) }));
    const padded = new Uint8Array(Math.ceil(body.length / PAD_UNIT) * PAD_UNIT);
    padded.set(body);
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(keyId, rev) }, cryptoKey, padded);
    return { iv: toBase64(iv), ct: toBase64(new Uint8Array(ct)) };
  }

  /** 復号して本文を返す。鍵・AAD(keyId/rev)・暗号文の不一致は throw する（内容は含めない）。 */
  async function decrypt(cryptoKey, keyId, rev, { iv, ct }) {
    let plain;
    try {
      plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: fromBase64(iv), additionalData: aad(keyId, rev) }, cryptoKey, fromBase64(ct));
    } catch {
      throw new Error("memo-decrypt-failed");
    }
    const bytes = new Uint8Array(plain);
    let end = bytes.length;
    while (end > 0 && bytes[end - 1] === 0) end--;
    try {
      const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end)));
      if (typeof parsed?.t !== "string") throw new Error("shape");
      return parsed.t;
    } catch {
      throw new Error("memo-decrypt-failed");
    }
  }

  /** base64 を同期 1 項目の上限に収まる長さで分割する。 */
  function splitChunks(b64, size = 7000) {
    const out = [];
    for (let i = 0; i < b64.length; i += size) out.push(b64.slice(i, i + size));
    return out;
  }

  const joinChunks = (arr) => arr.join("");

  globalThis.MemoCrypto = Object.freeze({
    VERSION: FORMAT_VERSION, LIMIT_BYTES, generateKey, importKey, encrypt, decrypt, utf8Bytes, storedBytes, splitChunks, joinChunks,
  });
})();
