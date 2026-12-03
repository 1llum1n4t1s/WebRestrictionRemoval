"use strict";
// メモ帳の背景保存（src/background/memo-service.js）: 接続元検証・デバウンス保存・切断時保存・初回鍵生成・上限拒否・競合の解決。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { K, createWorld, createHost } = require("./_memo-host");

const fresh = () => createHost(createWorld());
const LIMIT = 24576;

const savedText = async (host) => {
  const s = host.data.local;
  const crypto = host.sandbox.MemoCrypto;
  return crypto.decrypt(await crypto.importKey(s[K.MEMO_KEY].raw), s[K.MEMO_VAULT].keyId, s[K.MEMO_VAULT].rev, s[K.MEMO_VAULT]);
};

describe("接続元の検証", () => {
  it("popup の接続だけを受け付け、status に応答する", async () => {
    const host = fresh();
    const conn = host.connect();
    assert.equal(conn.port.disconnected, false);
    const res = await conn.request({ type: "status" });
    assert.equal(res.ok, true);
    assert.equal(res.text, "");
    assert.equal(res.limit, LIMIT);
    assert.equal(res.sync, "off");
    assert.equal(res.conflict, false);
  });

  it("popup 以外（タブ・別 URL・別 ID・sender なし）の接続は切断する", () => {
    const host = fresh();
    const popup = host.popupSender;
    const senders = [
      { ...popup, tab: { id: 1 } },
      { id: "ext", url: "chrome-extension://ext/src/offscreen/offscreen.html" },
      { ...popup, id: "other" },
      null,
    ];
    for (const sender of senders) assert.equal(host.connect(sender).port.disconnected, true);
  });

  it("別名の port には関与しない", () => {
    const host = fresh();
    assert.equal(host.connect(undefined, "other-port").port.disconnected, false);
  });
});

describe("デバウンス保存と初回の鍵生成", () => {
  it("1秒デバウンスで暗号化して保存し、鍵は初回保存時に作る。平文は storage に出ない", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "秘密のメモ" });
    conn.send({ type: "edit", text: "秘密のメモ その2" });
    await host.settle();
    assert.equal(K.MEMO_KEY in host.data.local, false);
    assert.equal(K.MEMO_VAULT in host.data.local, false);
    assert.equal(host.log.delays.at(-1), 1000);
    await host.runTimers();
    const vault = host.data.local[K.MEMO_VAULT];
    assert.equal(vault.v, 1);
    assert.equal(vault.rev, 1);
    assert.equal(vault.keyId, host.data.local[K.MEMO_KEY].keyId);
    assert.equal(await savedText(host), "秘密のメモ その2");
    assert.equal(JSON.stringify(host.data.local).includes("秘密のメモ"), false);
    assert.equal(conn.events("saved").length, 1);
  });

  it("2回目以降は同じ鍵で rev と stamp を進める", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "one" });
    await host.runTimers();
    const first = host.data.local[K.MEMO_VAULT];
    const key = host.data.local[K.MEMO_KEY];
    conn.send({ type: "edit", text: "two" });
    await host.runTimers();
    const second = host.data.local[K.MEMO_VAULT];
    assert.deepEqual(host.data.local[K.MEMO_KEY], key);
    assert.equal(second.rev, first.rev + 1);
    assert.equal(host.sandbox.MemoService.compareStamp(second.stamp, first.stamp), 1);
    assert.equal(await savedText(host), "two");
  });

  it("port の切断で未保存の編集を即時保存する", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "閉じる直前" });
    await conn.close();
    assert.equal(await savedText(host), "閉じる直前");
  });

  it("書込みに失敗したら io を通知し、編集は残して再試行できる。二重の flush で二重保存しない", async () => {
    const host = fresh();
    const conn = host.connect();
    host.fail.localSet = new Error("disk");
    conn.send({ type: "edit", text: "retry" });
    await host.runTimers();
    assert.deepEqual(conn.events("saveError").map((e) => e.reason), ["io"]);
    assert.equal(K.MEMO_VAULT in host.data.local, false);
    host.fail.localSet = null;
    await Promise.all([host.sandbox.MemoService.flush(), host.sandbox.MemoService.flush()]);
    assert.equal(host.data.local[K.MEMO_VAULT].rev, 1);
    assert.equal(await savedText(host), "retry");
  });

  it("端末ごとに保存後の状態を status で返す（再起動後も保管庫から復元）", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "復元" });
    await conn.close();
    const res = await host.connect().request({ type: "status" });
    assert.equal(res.text, "復元");
    assert.equal(res.bytes, Buffer.byteLength("復元"));
  });
});

describe("容量上限", () => {
  it("上限ちょうどは保存し、超過は切り捨てず拒否する", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "a".repeat(LIMIT) });
    await host.runTimers();
    assert.equal((await savedText(host)).length, LIMIT);
    conn.send({ type: "edit", text: "a".repeat(LIMIT + 1) });
    await host.runTimers();
    assert.deepEqual(conn.events("saveError").map((e) => e.reason), ["tooLarge"]);
    assert.equal(host.data.local[K.MEMO_VAULT].rev, 1);
  });

  it("暗号化前の実バイト長（JSON エスケープ後）で数え、使用量表示も同じ基準にする", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: '"'.repeat(LIMIT / 2) });
    await host.runTimers();
    assert.equal((await savedText(host)).length, LIMIT / 2);
    const res = await conn.request({ type: "status" });
    assert.equal(res.bytes, LIMIT);
    conn.send({ type: "edit", text: '"'.repeat(LIMIT / 2 + 1) });
    await host.runTimers();
    assert.deepEqual(conn.events("saveError").map((e) => e.reason), ["tooLarge"]);
    assert.equal(host.data.local[K.MEMO_VAULT].rev, 1);
  });

  it("上限超過の編集は通知だけにし、直前までの未保存の編集とタイマーを捨てない", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "残す" });
    conn.send({ type: "edit", text: "a".repeat(LIMIT + 1) });
    assert.deepEqual(conn.events("saveError").map((e) => e.reason), ["tooLarge"]);
    assert.equal(host.pendingTimers(), 1);
    await host.runTimers();
    assert.equal(await savedText(host), "残す");
  });

  it("UTF-8 のバイト数で数える（日本語は1文字3バイト）", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "あ".repeat(LIMIT / 3 + 1) });
    await host.runTimers();
    assert.equal(K.MEMO_VAULT in host.data.local, false);
    assert.equal(conn.events("saveError")[0].reason, "tooLarge");
  });
});

describe("改ざん検知", () => {
  it("rev・keyId の改ざんや別鍵では復号できず、unreadable として返す", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "守る" });
    await conn.close();
    const vault = host.data.local[K.MEMO_VAULT];
    const key = host.data.local[K.MEMO_KEY];
    const status = async () => host.connect().request({ type: "status" });
    host.data.local[K.MEMO_VAULT] = { ...vault, rev: vault.rev + 1 };
    assert.equal((await status()).unreadable, true);
    host.data.local[K.MEMO_VAULT] = { ...vault, keyId: "0".repeat(32) };
    host.data.local[K.MEMO_KEY] = { ...key, keyId: "0".repeat(32) };
    assert.equal((await status()).unreadable, true);
    const other = await host.sandbox.MemoCrypto.generateKey();
    host.data.local[K.MEMO_VAULT] = vault;
    host.data.local[K.MEMO_KEY] = { keyId: vault.keyId, raw: other.raw };
    assert.equal((await status()).unreadable, true);
  });
});

describe("競合の解決", () => {
  const plant = async (host, text) => {
    const crypto = host.sandbox.MemoCrypto;
    const key = await crypto.generateKey();
    const enc = await crypto.encrypt(await crypto.importKey(key.raw), key.keyId, 1, text);
    host.data.local[K.MEMO_CONFLICT] = { keyId: key.keyId, raw: key.raw, rev: 1, ...enc };
  };

  it("append は現在の本文の末尾に区切り線付きで退避分を足し、退避を消す", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "現在" });
    await host.runTimers();
    await plant(host, "負けた側");
    const res = await conn.request({ type: "resolveConflict", action: "append" });
    assert.equal(res.ok, true);
    assert.equal(res.conflict, false);
    assert.equal(await savedText(host), "現在\n\n---\n\n負けた側");
    assert.equal(K.MEMO_CONFLICT in host.data.local, false);
    assert.equal(JSON.stringify(host.data.local).includes("負けた側"), false);
  });

  it("discard は本文を変えずに退避を消す", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "現在" });
    await host.runTimers();
    await plant(host, "捨てる");
    assert.equal((await conn.request({ type: "resolveConflict", action: "discard" })).ok, true);
    assert.equal(await savedText(host), "現在");
    assert.equal(K.MEMO_CONFLICT in host.data.local, false);
  });

  it("退避の origin が local なら専用の区切り、remote なら既存の区切りで足す。state に conflictOrigin を載せる", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "現在" });
    await host.runTimers();
    await plant(host, "この PC の版");
    host.data.local[K.MEMO_CONFLICT].origin = "local";
    assert.equal((await conn.request({ type: "status" })).conflictOrigin, "local");
    await conn.request({ type: "resolveConflict", action: "append" });
    assert.equal(await savedText(host), "現在\n\n===\n\nこの PC の版");
    await plant(host, "別 PC の版");
    host.data.local[K.MEMO_CONFLICT].origin = "remote";
    assert.equal((await conn.request({ type: "status" })).conflictOrigin, "remote");
    await conn.request({ type: "resolveConflict", action: "append" });
    assert.equal((await savedText(host)).endsWith("\n\n---\n\n別 PC の版"), true);
    assert.equal("conflictOrigin" in (await conn.request({ type: "status" })), false);
  });

  it("保管庫が復号できない・鍵 ID が違うときの append は io で失敗し、本文も退避も変えない。二重に呼んでも同じ", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "守る" });
    await host.runTimers();
    await plant(host, "退避");
    const vault = host.data.local[K.MEMO_VAULT];
    const key = host.data.local[K.MEMO_KEY];
    const conflict = host.data.local[K.MEMO_CONFLICT];
    for (const broken of [{ vault: { ...vault, rev: vault.rev + 1 }, key }, { vault, key: { ...key, keyId: "0".repeat(32) } }]) {
      host.data.local[K.MEMO_VAULT] = broken.vault;
      host.data.local[K.MEMO_KEY] = broken.key;
      for (let i = 0; i < 2; i++) {
        const res = await conn.request({ type: "resolveConflict", action: "append" });
        assert.deepEqual([res.ok, res.reason], [false, "io"]);
      }
      assert.deepEqual(host.data.local[K.MEMO_VAULT], broken.vault);
      assert.deepEqual(host.data.local[K.MEMO_CONFLICT], conflict);
    }
    host.data.local[K.MEMO_VAULT] = vault;
    host.data.local[K.MEMO_KEY] = key;
    assert.equal((await conn.request({ type: "resolveConflict", action: "append" })).ok, true);
    assert.equal((await conn.request({ type: "resolveConflict", action: "append" })).reason, "none");
  });

  it("結合結果が上限を超えるなら追加せず退避を残す。退避が無い・不正な要求は失敗を返す", async () => {
    const host = fresh();
    const conn = host.connect();
    assert.equal((await conn.request({ type: "resolveConflict", action: "append" })).reason, "none");
    assert.equal((await conn.request({ type: "resolveConflict", action: "explode" })).reason, "badRequest");
    conn.send({ type: "edit", text: "x".repeat(LIMIT - 10) });
    await host.runTimers();
    await plant(host, "y".repeat(100));
    const res = await conn.request({ type: "resolveConflict", action: "append" });
    assert.deepEqual([res.ok, res.reason], [false, "tooLarge"]);
    assert.equal(K.MEMO_CONFLICT in host.data.local, true);
  });
});

describe("他PC版の上書き防止", () => {
  // 別の端末が書いた版を、同じ鍵で local の保管庫へ直接置く（同期の採用と同じ状態）。
  const adoptExternal = async (host, text) => {
    const crypto = host.sandbox.MemoCrypto;
    const prev = host.data.local[K.MEMO_VAULT];
    const key = host.data.local[K.MEMO_KEY];
    const rev = prev.rev + 1;
    const enc = await crypto.encrypt(await crypto.importKey(key.raw), key.keyId, rev, text);
    const vault = { v: 1, keyId: key.keyId, rev, stamp: [prev.stamp[0] + 100000, 0, "other"], iv: enc.iv, ct: enc.ct };
    await host.setLocal({ [K.MEMO_VAULT]: vault });
  };
  const conflictOf = async (host) => {
    const c = host.data.local[K.MEMO_CONFLICT];
    const crypto = host.sandbox.MemoCrypto;
    return crypto.decrypt(await crypto.importKey(c.raw), c.keyId, c.rev, c);
  };

  it("編集の元にした版（baseId）と違う他PC版が入った後の保存は、他PC版を remote として退避してから書く。saved は保存した seq を返す", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "元" });
    await host.runTimers();
    const { baseId } = await conn.request({ type: "status" });
    conn.send({ type: "edit", text: "自分の編集", seq: 7, baseId });
    await adoptExternal(host, "他PCの版");
    await host.runTimers();
    assert.equal(await savedText(host), "自分の編集");
    assert.equal(await conflictOf(host), "他PCの版");
    assert.equal(host.data.local[K.MEMO_CONFLICT].origin, "remote");
    assert.equal(JSON.stringify(host.data.local).includes("他PCの版"), false);
    const saved = conn.events("saved").at(-1);
    assert.equal(saved.seq, 7);
    assert.equal(typeof saved.baseId, "string");
  });

  it("自分の書込みの連続や、popup が他PC版を見た後の編集では退避しない", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "1" });
    await host.runTimers();
    const first = (await conn.request({ type: "status" })).baseId;
    conn.send({ type: "edit", text: "2", seq: 1, baseId: first });
    await host.runTimers();
    conn.send({ type: "edit", text: "3", seq: 2, baseId: first });
    await host.runTimers();
    assert.equal(K.MEMO_CONFLICT in host.data.local, false);
    await adoptExternal(host, "他PCの版");
    await host.settle();
    const seen = conn.events("state").at(-1).baseId;
    conn.send({ type: "edit", text: "他PCの版を見て編集", seq: 3, baseId: seen });
    await host.runTimers();
    assert.equal(K.MEMO_CONFLICT in host.data.local, false);
    assert.equal(await savedText(host), "他PCの版を見て編集");
  });

  it("未保存の編集がある間の state と status は、その編集の元にした版の baseId を返す", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "元" });
    await host.runTimers();
    const { baseId } = await conn.request({ type: "status" });
    conn.send({ type: "edit", text: "未保存", seq: 1, baseId });
    await adoptExternal(host, "他PC");
    assert.equal((await conn.request({ type: "status" })).baseId, baseId);
    assert.equal((await conn.request({ type: "status" })).text, "未保存");
  });

  it("上限超過で捨てられなかった pending の保存では、その seq を saved で返す", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "残す", seq: 1 });
    conn.send({ type: "edit", text: "a".repeat(LIMIT + 1), seq: 2 });
    await host.runTimers();
    assert.equal(conn.events("saved").at(-1).seq, 1);
    assert.equal(await savedText(host), "残す");
  });

  it("退避つきの保存で書込みが失敗したら io を通知し、編集は残して再試行できる（二重の flush でも退避は1つ）", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "元" });
    await host.runTimers();
    const { baseId } = await conn.request({ type: "status" });
    conn.send({ type: "edit", text: "自分", seq: 4, baseId });
    await adoptExternal(host, "他PC");
    host.fail.localSet = new Error("disk");
    await host.runTimers();
    assert.deepEqual(conn.events("saveError").map((e) => e.reason), ["io"]);
    assert.equal(K.MEMO_CONFLICT in host.data.local, false);
    host.fail.localSet = null;
    await Promise.all([host.sandbox.MemoService.flush(), host.sandbox.MemoService.flush()]);
    assert.equal(await savedText(host), "自分");
    assert.equal(await conflictOf(host), "他PC");
    assert.deepEqual(conn.events("saved").map((e) => e.seq), [null, 4]); // 最初の "元" は seq なしの編集
  });

  it("出所の違う退避が連なると origin は mixed になり、区切りは追加した部分の出所ごとに入る", async () => {
    const host = fresh();
    const conn = host.connect();
    conn.send({ type: "edit", text: "元" });
    await host.runTimers();
    const { baseId } = await conn.request({ type: "status" });
    conn.send({ type: "edit", text: "自分の編集", seq: 1, baseId });
    await adoptExternal(host, "他PC版");
    await host.runTimers();
    assert.equal(host.data.local[K.MEMO_CONFLICT].origin, "remote");
    const MS = host.sandbox.MemoService;
    const vault = host.data.local[K.MEMO_VAULT];
    const key = host.data.local[K.MEMO_KEY];
    const crypto = host.sandbox.MemoCrypto;
    const enc = await crypto.encrypt(await crypto.importKey(key.raw), key.keyId, 1, "この PC の版");
    const lost = { v: 1, keyId: key.keyId, rev: 1, stamp: [1, 0, "x"], iv: enc.iv, ct: enc.ct };
    const merged = await MS.buildConflict(lost, key.raw, vault, key.raw, host.data.local[K.MEMO_CONFLICT], "local");
    assert.equal(merged.origin, "mixed");
    assert.equal(await crypto.decrypt(await crypto.importKey(merged.raw), merged.keyId, merged.rev, merged), "\n\n---\n\n他PC版\n\n===\n\nこの PC の版");
    host.data.local[K.MEMO_CONFLICT] = merged;
    assert.equal((await conn.request({ type: "status" })).conflictOrigin, "mixed");
    // mixed は先頭が区切りで始まるので、末尾へ追加するときに区切りを二重に足さない。
    const res = await conn.request({ type: "resolveConflict", action: "append" });
    assert.equal(res.ok, true);
    const after = host.data.local[K.MEMO_VAULT];
    assert.equal(await crypto.decrypt(await crypto.importKey(key.raw), key.keyId, after.rev, after), "自分の編集\n\n---\n\n他PC版\n\n===\n\nこの PC の版");
  });
});
