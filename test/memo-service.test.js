"use strict";
// MemoService（src/background/memo-service.js）。外へ出る依存（chrome.storage・時計・タイマー）だけ偽物で、暗号と保存の流れは本物。
// 押し下げ判定: 全テストが背景の port 経由のサービス結合で、各公開関数が cccc 非 low（onMessage 15・persistLocked 15・resolveConflict 12・buildConflict 15・buildState 19）のため「残す（cccc基準で押し下げ不可）」。
// 件数×準備: 各テスト約 5 ms（偽 chrome の host 1 台）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { K, createWorld, createHost } = require("./_memo-host");

const LIMIT = 24576;
const fresh = () => createHost(createWorld());
const cleartext = async (host, vault = host.data.local[K.MEMO_VAULT], keyRecord = host.data.local[K.MEMO_KEY]) => {
  const crypto = host.sandbox.MemoCrypto;
  return crypto.decrypt(await crypto.importKey(keyRecord.raw), vault.keyId, vault.rev, vault);
};
const savedText = (host) => cleartext(host);
const conflictText = (host) => {
  const conflict = host.data.local[K.MEMO_CONFLICT];
  return cleartext(host, conflict, conflict);
};
const withoutCipher = (vault) => ({ v: vault.v, keyId: vault.keyId, rev: vault.rev, stamp: vault.stamp });
const reasons = (conn) => conn.events("saveError").map((e) => e.reason);
// 本文 text を保存済みにして、接続と host を返す。
const stored = async (text) => {
  const host = fresh();
  const conn = host.connect();
  conn.send({ type: "edit", text });
  await host.runTimers();
  return { host, conn };
};
const plant = async (host, text, origin) => {
  const crypto = host.sandbox.MemoCrypto;
  const key = await crypto.generateKey();
  const enc = await crypto.encrypt(await crypto.importKey(key.raw), key.keyId, 1, text);
  host.data.local[K.MEMO_CONFLICT] = { keyId: key.keyId, raw: key.raw, rev: 1, ...enc, ...(origin ? { origin } : {}) };
};
// 別の端末が書いた版を、同じ鍵で local の保管庫へ直接置く（同期の採用と同じ状態）。
const adoptExternal = async (host, text) => {
  const crypto = host.sandbox.MemoCrypto;
  const prev = host.data.local[K.MEMO_VAULT];
  const key = host.data.local[K.MEMO_KEY];
  const rev = prev.rev + 1;
  const enc = await crypto.encrypt(await crypto.importKey(key.raw), key.keyId, rev, text);
  await host.setLocal({ [K.MEMO_VAULT]: { v: 1, keyId: key.keyId, rev, stamp: [prev.stamp[0] + 100000, 0, "other"], iv: enc.iv, ct: enc.ct } });
};
const tamperRev = (host) => {
  const vault = host.data.local[K.MEMO_VAULT];
  host.data.local[K.MEMO_VAULT] = { ...vault, rev: vault.rev + 1 };
};

describe("MemoService", () => {
  describe("onConnect", () => {
    it("popup の接続は切断しない", () => {
      assert.equal(fresh().connect().port.disconnected, false);
    });

    it("タブ付きの sender は切断する", () => {
      const host = fresh();
      assert.equal(host.connect({ ...host.popupSender, tab: { id: 1 } }).port.disconnected, true);
    });

    it("popup 以外の URL の sender は切断する", () => {
      const host = fresh();
      assert.equal(host.connect({ id: "ext", url: "chrome-extension://ext/src/offscreen/offscreen.html" }).port.disconnected, true);
    });

    it("別 ID の sender は切断する", () => {
      const host = fresh();
      assert.equal(host.connect({ ...host.popupSender, id: "other" }).port.disconnected, true);
    });

    it("sender なしは切断する", () => {
      assert.equal(fresh().connect(null).port.disconnected, true);
    });

    it("別名の port には関与しない", () => {
      assert.equal(fresh().connect(undefined, "other-port").port.disconnected, false);
    });

    it("切断で未保存の編集を即時保存する", async () => {
      const host = fresh();
      const conn = host.connect();
      conn.send({ type: "edit", text: "閉じる直前" });
      await conn.close();
      assert.equal(await savedText(host), "閉じる直前");
    });
  });

  describe("onMessage の status", () => {
    it("初期状態を全項目で返す", async () => {
      const res = await fresh().connect().request({ type: "status" });
      assert.deepEqual(res, { id: 1, ok: true, text: "", bytes: 0, limit: LIMIT, baseId: "", sync: "off", conflict: false });
    });

    it("保存後は再接続しても保管庫から本文と使用量を復元する", async () => {
      const { host } = await stored("復元");
      const res = await host.connect().request({ type: "status" });
      assert.deepEqual([res.text, res.bytes], ["復元", Buffer.byteLength("復元")]);
    });

    it("使用量は JSON エスケープ後の実バイト長で数える", async () => {
      const { host, conn } = await stored('"'.repeat(LIMIT / 2));
      assert.equal((await conn.request({ type: "status" })).bytes, LIMIT);
      assert.equal((await savedText(host)).length, LIMIT / 2);
    });

    it("未保存の編集があれば、その編集の元にした版の baseId と本文を返す", async () => {
      const { host, conn } = await stored("元");
      const { baseId } = await conn.request({ type: "status" });
      conn.send({ type: "edit", text: "未保存", seq: 1, baseId });
      await adoptExternal(host, "他PC");
      const res = await conn.request({ type: "status" });
      assert.deepEqual([res.text, res.baseId], ["未保存", baseId]);
    });

    it("rev を改ざんした保管庫は unreadable で返す", async () => {
      const { host } = await stored("守る");
      tamperRev(host);
      const res = await host.connect().request({ type: "status" });
      assert.deepEqual([res.unreadable, res.text], [true, ""]);
    });

    it("keyId を改ざんした保管庫は unreadable で返す", async () => {
      const { host } = await stored("守る");
      host.data.local[K.MEMO_VAULT] = { ...host.data.local[K.MEMO_VAULT], keyId: "0".repeat(32) };
      host.data.local[K.MEMO_KEY] = { ...host.data.local[K.MEMO_KEY], keyId: "0".repeat(32) };
      assert.equal((await host.connect().request({ type: "status" })).unreadable, true);
    });

    it("別鍵では復号できず unreadable で返す", async () => {
      const { host } = await stored("守る");
      const other = await host.sandbox.MemoCrypto.generateKey();
      host.data.local[K.MEMO_KEY] = { keyId: host.data.local[K.MEMO_VAULT].keyId, raw: other.raw };
      assert.equal((await host.connect().request({ type: "status" })).unreadable, true);
    });

    it("退避が local 由来なら conflictOrigin は local", async () => {
      const { host, conn } = await stored("現在");
      await plant(host, "この PC の版", "local");
      assert.equal((await conn.request({ type: "status" })).conflictOrigin, "local");
    });

    it("退避が remote 由来なら conflictOrigin は remote", async () => {
      const { host, conn } = await stored("現在");
      await plant(host, "別 PC の版", "remote");
      assert.equal((await conn.request({ type: "status" })).conflictOrigin, "remote");
    });

    it("退避が無ければ conflictOrigin を載せない", async () => {
      const { conn } = await stored("現在");
      assert.equal("conflictOrigin" in (await conn.request({ type: "status" })), false);
    });
  });

  describe("onEdit", () => {
    it("1 秒のデバウンスタイマーを張り、タイマーが走るまで何も保存しない", async () => {
      const host = fresh();
      const conn = host.connect();
      conn.send({ type: "edit", text: "秘密のメモ" });
      conn.send({ type: "edit", text: "秘密のメモ その2" });
      await host.settle();
      assert.deepEqual([host.log.delays.at(-1), K.MEMO_VAULT in host.data.local, K.MEMO_KEY in host.data.local], [1000, false, false]);
    });

    it("連続した編集は最後の本文だけを保存する", async () => {
      const host = fresh();
      const conn = host.connect();
      conn.send({ type: "edit", text: "秘密のメモ" });
      conn.send({ type: "edit", text: "秘密のメモ その2" });
      await host.runTimers();
      assert.equal(await savedText(host), "秘密のメモ その2");
      // 2 回の編集でも saved の通知は 1 回にまとまる
      assert.equal(conn.events("saved").length, 1);
    });

    it("上限ちょうどの本文は保存する", async () => {
      const { host } = await stored("a".repeat(LIMIT));
      assert.equal((await savedText(host)).length, LIMIT);
    });

    it("上限を 1 バイト超える本文は saveError の tooLarge で通知し、保存しない", async () => {
      const { host, conn } = await stored("a".repeat(LIMIT));
      conn.send({ type: "edit", text: "a".repeat(LIMIT + 1) });
      await host.runTimers();
      assert.deepEqual([reasons(conn), host.data.local[K.MEMO_VAULT].rev], [["tooLarge"], 1]);
    });

    it("JSON エスケープ後に上限を超える本文は tooLarge で拒否する", async () => {
      const { host, conn } = await stored('"'.repeat(LIMIT / 2));
      conn.send({ type: "edit", text: '"'.repeat(LIMIT / 2 + 1) });
      await host.runTimers();
      assert.deepEqual([reasons(conn), host.data.local[K.MEMO_VAULT].rev], [["tooLarge"], 1]);
    });

    it("日本語は UTF-8 の 3 バイトで数え、上限を超えれば保存しない", async () => {
      const host = fresh();
      const conn = host.connect();
      conn.send({ type: "edit", text: "あ".repeat(LIMIT / 3 + 1) });
      await host.runTimers();
      assert.deepEqual([reasons(conn), K.MEMO_VAULT in host.data.local], [["tooLarge"], false]);
    });

    it("上限超過の編集は、直前までの未保存の編集とタイマーを捨てない", async () => {
      const host = fresh();
      const conn = host.connect();
      conn.send({ type: "edit", text: "残す" });
      conn.send({ type: "edit", text: "a".repeat(LIMIT + 1) });
      // 未保存の編集があっても tooLarge はタイマーを待たずすぐに通知する
      assert.deepEqual(reasons(conn), ["tooLarge"]);
      assert.equal(host.pendingTimers(), 1);
      await host.runTimers();
      assert.equal(await savedText(host), "残す");
    });

    it("上限超過で捨てられなかった編集の保存は、その seq を saved で返す", async () => {
      const host = fresh();
      const conn = host.connect();
      conn.send({ type: "edit", text: "残す", seq: 1 });
      conn.send({ type: "edit", text: "a".repeat(LIMIT + 1), seq: 2 });
      await host.runTimers();
      assert.equal(conn.events("saved").at(-1).seq, 1);
    });
  });

  describe("persist（初回の鍵生成と保管庫）", () => {
    it("初回の保存で鍵・保管庫・端末 ID を作る。保管庫は v1・rev 1", async () => {
      const { host } = await stored("初回");
      const key = host.data.local[K.MEMO_KEY];
      assert.deepEqual(withoutCipher(host.data.local[K.MEMO_VAULT]), { v: 1, keyId: key.keyId, rev: 1, stamp: [1_000_000, 0, "A-1"] });
    });

    it("storage に平文を残さない", async () => {
      const { host } = await stored("秘密のメモ");
      assert.equal(JSON.stringify(host.data.local).includes("秘密のメモ"), false);
    });

    it("保存の完了を saved で 1 回だけ通知する", async () => {
      const host = fresh();
      const conn = host.connect();
      conn.send({ type: "edit", text: "通知", seq: 3 });
      await host.runTimers();
      assert.deepEqual(conn.events("saved").map((e) => e.seq), [3]);
    });

    it("2 回目の保存は同じ鍵のまま rev を 1 進める", async () => {
      const { host, conn } = await stored("one");
      const key = host.data.local[K.MEMO_KEY];
      conn.send({ type: "edit", text: "two" });
      await host.runTimers();
      assert.deepEqual([host.data.local[K.MEMO_KEY], host.data.local[K.MEMO_VAULT].rev], [key, 2]);
    });

    it("2 回目の保存は stamp を進める", async () => {
      const { host, conn } = await stored("one");
      const first = host.data.local[K.MEMO_VAULT].stamp;
      conn.send({ type: "edit", text: "two" });
      await host.runTimers();
      assert.equal(host.sandbox.MemoService.compareStamp(host.data.local[K.MEMO_VAULT].stamp, first), 1);
    });

    it("書込みに失敗したら io を通知し、保管庫を作らない（依存の失敗）", async () => {
      const host = fresh();
      const conn = host.connect();
      host.fail.localSet = new Error("disk");
      conn.send({ type: "edit", text: "retry" });
      await host.runTimers();
      assert.deepEqual([reasons(conn), K.MEMO_VAULT in host.data.local], [["io"], false]);
    });

    it("失敗した編集は残り、回復後に再試行すると保存される（依存の失敗の後）", async () => {
      const host = fresh();
      const conn = host.connect();
      host.fail.localSet = new Error("disk");
      conn.send({ type: "edit", text: "retry" });
      await host.runTimers();
      host.fail.localSet = null;
      await host.sandbox.MemoService.flush();
      assert.equal(await savedText(host), "retry");
    });

    it("flush を二重に呼んでも二重保存しない（繰り返し）", async () => {
      const host = fresh();
      const conn = host.connect();
      host.fail.localSet = new Error("disk");
      conn.send({ type: "edit", text: "retry" });
      await host.runTimers();
      host.fail.localSet = null;
      await Promise.all([host.sandbox.MemoService.flush(), host.sandbox.MemoService.flush()]);
      assert.equal(host.data.local[K.MEMO_VAULT].rev, 1);
    });

    it("元にした版と違う他PC版が入った後の保存は、他PC版を退避してから書く", async () => {
      const { host, conn } = await stored("元");
      const { baseId } = await conn.request({ type: "status" });
      conn.send({ type: "edit", text: "自分の編集", seq: 7, baseId });
      await adoptExternal(host, "他PCの版");
      await host.runTimers();
      assert.deepEqual([await savedText(host), await conflictText(host)], ["自分の編集", "他PCの版"]);
    });

    it("他PC版の退避は origin が remote で、平文を storage に残さない", async () => {
      const { host, conn } = await stored("元");
      const { baseId } = await conn.request({ type: "status" });
      conn.send({ type: "edit", text: "自分の編集", seq: 7, baseId });
      await adoptExternal(host, "他PCの版");
      await host.runTimers();
      assert.deepEqual([host.data.local[K.MEMO_CONFLICT].origin, JSON.stringify(host.data.local).includes("他PCの版")], ["remote", false]);
    });

    it("退避つきの保存は、保存した seq を saved で返す", async () => {
      const { host, conn } = await stored("元");
      const { baseId } = await conn.request({ type: "status" });
      conn.send({ type: "edit", text: "自分の編集", seq: 7, baseId });
      await adoptExternal(host, "他PCの版");
      await host.runTimers();
      const saved = conn.events("saved").at(-1);
      assert.equal(saved.seq, 7);
      // 保存後の baseId を通知する（次の編集の元版として popup が使う）
      assert.equal(typeof saved.baseId, "string");
    });

    it("自分の書込みが続いても退避しない", async () => {
      const { host, conn } = await stored("1");
      const first = (await conn.request({ type: "status" })).baseId;
      conn.send({ type: "edit", text: "2", seq: 1, baseId: first });
      await host.runTimers();
      conn.send({ type: "edit", text: "3", seq: 2, baseId: first });
      await host.runTimers();
      assert.equal(K.MEMO_CONFLICT in host.data.local, false);
    });

    it("popup が他PC版を見た後の編集は退避しない", async () => {
      const { host, conn } = await stored("1");
      await adoptExternal(host, "他PCの版");
      await host.settle();
      conn.send({ type: "edit", text: "他PCの版を見て編集", seq: 3, baseId: conn.events("state").at(-1).baseId });
      await host.runTimers();
      assert.deepEqual([K.MEMO_CONFLICT in host.data.local, await savedText(host)], [false, "他PCの版を見て編集"]);
    });

    it("退避つきの保存で書込みに失敗したら io を通知し、退避を作らない（依存の失敗）", async () => {
      const { host, conn } = await stored("元");
      const { baseId } = await conn.request({ type: "status" });
      conn.send({ type: "edit", text: "自分", seq: 4, baseId });
      await adoptExternal(host, "他PC");
      host.fail.localSet = new Error("disk");
      await host.runTimers();
      assert.deepEqual([reasons(conn), K.MEMO_CONFLICT in host.data.local], [["io"], false]);
    });

    it("退避つきの保存を二重の flush で再試行しても、退避は 1 つで本文は自分の編集（繰り返し）", async () => {
      const { host, conn } = await stored("元");
      const { baseId } = await conn.request({ type: "status" });
      conn.send({ type: "edit", text: "自分", seq: 4, baseId });
      await adoptExternal(host, "他PC");
      host.fail.localSet = new Error("disk");
      await host.runTimers();
      host.fail.localSet = null;
      await Promise.all([host.sandbox.MemoService.flush(), host.sandbox.MemoService.flush()]);
      assert.deepEqual([await savedText(host), await conflictText(host)], ["自分", "他PC"]);
    });

    it("再試行の保存は元の seq を saved で返す", async () => {
      const { host, conn } = await stored("元");
      const { baseId } = await conn.request({ type: "status" });
      conn.send({ type: "edit", text: "自分", seq: 4, baseId });
      await adoptExternal(host, "他PC");
      host.fail.localSet = new Error("disk");
      await host.runTimers();
      host.fail.localSet = null;
      await host.sandbox.MemoService.flush();
      assert.deepEqual(conn.events("saved").map((e) => e.seq), [null, 4]);
    });
  });

  describe("resolveConflict", () => {
    it("append は区切り線付きで退避分を現在の本文の末尾へ足す", async () => {
      const { host, conn } = await stored("現在");
      await plant(host, "負けた側");
      await conn.request({ type: "resolveConflict", action: "append" });
      assert.equal(await savedText(host), "現在\n\n---\n\n負けた側");
    });

    it("append は退避を消し、平文を storage に残さない", async () => {
      const { host, conn } = await stored("現在");
      await plant(host, "負けた側");
      await conn.request({ type: "resolveConflict", action: "append" });
      assert.deepEqual([K.MEMO_CONFLICT in host.data.local, JSON.stringify(host.data.local).includes("負けた側")], [false, false]);
    });

    it("append の応答は ok と、退避が無い state を返す", async () => {
      const { host, conn } = await stored("現在");
      await plant(host, "負けた側");
      const res = await conn.request({ type: "resolveConflict", action: "append" });
      assert.deepEqual([res.ok, res.conflict, res.text], [true, false, "現在\n\n---\n\n負けた側"]);
    });

    it("discard は本文を変えない", async () => {
      const { host, conn } = await stored("現在");
      await plant(host, "捨てる");
      await conn.request({ type: "resolveConflict", action: "discard" });
      assert.equal(await savedText(host), "現在");
    });

    it("discard は退避を消して ok を返す", async () => {
      const { host, conn } = await stored("現在");
      await plant(host, "捨てる");
      const res = await conn.request({ type: "resolveConflict", action: "discard" });
      assert.deepEqual([res.ok, K.MEMO_CONFLICT in host.data.local], [true, false]);
    });

    it("origin が local の退避は専用の区切りで足す", async () => {
      const { host, conn } = await stored("現在");
      await plant(host, "この PC の版", "local");
      await conn.request({ type: "resolveConflict", action: "append" });
      assert.equal(await savedText(host), "現在\n\n===\n\nこの PC の版");
    });

    it("origin が remote の退避は既存の区切りで足す", async () => {
      const { host, conn } = await stored("現在");
      await plant(host, "別 PC の版", "remote");
      await conn.request({ type: "resolveConflict", action: "append" });
      assert.equal(await savedText(host), "現在\n\n---\n\n別 PC の版");
    });

    it("保管庫が復号できないときの append は io で失敗する", async () => {
      const { host, conn } = await stored("守る");
      await plant(host, "退避");
      tamperRev(host);
      const res = await conn.request({ type: "resolveConflict", action: "append" });
      assert.deepEqual([res.ok, res.reason], [false, "io"]);
    });

    it("保管庫が復号できないときの append は、保管庫も退避も変えない", async () => {
      const { host, conn } = await stored("守る");
      await plant(host, "退避");
      tamperRev(host);
      const before = { vault: host.data.local[K.MEMO_VAULT], conflict: host.data.local[K.MEMO_CONFLICT] };
      await conn.request({ type: "resolveConflict", action: "append" });
      assert.deepEqual({ vault: host.data.local[K.MEMO_VAULT], conflict: host.data.local[K.MEMO_CONFLICT] }, before);
    });

    it("復号できないまま append を 2 回呼んでも、2 回とも io で同じ状態（繰り返し）", async () => {
      const { host, conn } = await stored("守る");
      await plant(host, "退避");
      tamperRev(host);
      const first = await conn.request({ type: "resolveConflict", action: "append" });
      const second = await conn.request({ type: "resolveConflict", action: "append" });
      assert.deepEqual([first.reason, second.reason], ["io", "io"]);
    });

    it("鍵 ID が違うときの append は io で失敗する", async () => {
      const { host, conn } = await stored("守る");
      await plant(host, "退避");
      host.data.local[K.MEMO_KEY] = { ...host.data.local[K.MEMO_KEY], keyId: "0".repeat(32) };
      const before = { vault: host.data.local[K.MEMO_VAULT], conflict: host.data.local[K.MEMO_CONFLICT] };
      const res = await conn.request({ type: "resolveConflict", action: "append" });
      const res2 = await conn.request({ type: "resolveConflict", action: "append" });
      assert.deepEqual([res.ok, res.reason, res2.ok, res2.reason], [false, "io", false, "io"]);
      // 失敗しても保管庫と退避は変わらない（2 回呼んでも同じ）
      assert.deepEqual({ vault: host.data.local[K.MEMO_VAULT], conflict: host.data.local[K.MEMO_CONFLICT] }, before);
    });

    it("復号できる状態に戻せば append は成功し、2 回目は none を返す", async () => {
      const { host, conn } = await stored("守る");
      await plant(host, "退避");
      const first = await conn.request({ type: "resolveConflict", action: "append" });
      const second = await conn.request({ type: "resolveConflict", action: "append" });
      assert.deepEqual([first.ok, second.reason, await savedText(host)], [true, "none", "守る\n\n---\n\n退避"]);
    });

    it("結合結果が上限を超えるなら tooLarge で失敗する", async () => {
      const { host, conn } = await stored("x".repeat(LIMIT - 10));
      await plant(host, "y".repeat(100));
      const res = await conn.request({ type: "resolveConflict", action: "append" });
      assert.deepEqual([res.ok, res.reason], [false, "tooLarge"]);
    });

    it("結合結果が上限を超えるなら退避を残す", async () => {
      const { host, conn } = await stored("x".repeat(LIMIT - 10));
      await plant(host, "y".repeat(100));
      await conn.request({ type: "resolveConflict", action: "append" });
      assert.equal(K.MEMO_CONFLICT in host.data.local, true);
    });

    it("退避が無ければ none を返す", async () => {
      const res = await fresh().connect().request({ type: "resolveConflict", action: "append" });
      assert.deepEqual([res.ok, res.reason], [false, "none"]);
    });

    it("不正な action は badRequest を返す", async () => {
      const res = await fresh().connect().request({ type: "resolveConflict", action: "explode" });
      assert.deepEqual([res.ok, res.reason], [false, "badRequest"]);
    });
  });

  describe("buildConflict", () => {
    const merge = async (host, existing) => {
      const MS = host.sandbox.MemoService;
      const crypto = host.sandbox.MemoCrypto;
      const vault = host.data.local[K.MEMO_VAULT];
      const key = host.data.local[K.MEMO_KEY];
      const enc = await crypto.encrypt(await crypto.importKey(key.raw), key.keyId, 1, "この PC の版");
      const lost = { v: 1, keyId: key.keyId, rev: 1, stamp: [1, 0, "x"], iv: enc.iv, ct: enc.ct };
      const merged = await MS.buildConflict(lost, key.raw, vault, key.raw, existing, "local");
      return { merged, key, vault };
    };
    const remoteConflict = async () => {
      const { host, conn } = await stored("元");
      const { baseId } = await conn.request({ type: "status" });
      conn.send({ type: "edit", text: "自分の編集", seq: 1, baseId });
      await adoptExternal(host, "他PC版");
      await host.runTimers();
      return { host, conn };
    };

    it("出所の違う退避が連なると origin は mixed になる", async () => {
      const { host } = await remoteConflict();
      const { merged } = await merge(host, host.data.local[K.MEMO_CONFLICT]);
      assert.equal(merged.origin, "mixed");
    });

    it("mixed の本文は、追加した部分の出所ごとの区切りで連なる", async () => {
      const { host } = await remoteConflict();
      const { merged } = await merge(host, host.data.local[K.MEMO_CONFLICT]);
      assert.equal(await cleartext(host, merged, merged), "\n\n---\n\n他PC版\n\n===\n\nこの PC の版");
    });

    it("mixed の退避を append するとき、区切りを二重に足さない", async () => {
      const { host, conn } = await remoteConflict();
      const { merged } = await merge(host, host.data.local[K.MEMO_CONFLICT]);
      host.data.local[K.MEMO_CONFLICT] = merged;
      await conn.request({ type: "resolveConflict", action: "append" });
      assert.equal(await savedText(host), "自分の編集\n\n---\n\n他PC版\n\n===\n\nこの PC の版");
    });

    it("mixed の退避は status の conflictOrigin が mixed", async () => {
      const { host, conn } = await remoteConflict();
      host.data.local[K.MEMO_CONFLICT] = (await merge(host, host.data.local[K.MEMO_CONFLICT])).merged;
      assert.equal((await conn.request({ type: "status" })).conflictOrigin, "mixed");
    });
  });
});
