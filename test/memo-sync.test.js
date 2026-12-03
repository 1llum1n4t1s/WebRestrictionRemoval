"use strict";
// メモ帳の同期（src/background/memo-sync.js）: アップロードの単位・待機・再試行・受信の検証・巻き戻し無視・競合の退避・鍵の同期。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { K, createWorld, createHost, copy } = require("./_memo-host");

const PREFIX = "vuora.memo.v1.";
const HEAD = `${PREFIX}head`;
const KEY = `${PREFIX}key`;
const SEP_LOCAL = "\n\n===\n\n";
const status = (host) => host.data.local[K.MEMO_SYNC_STATUS];

const edit = async (host, text) => {
  const conn = host.connect();
  conn.send({ type: "edit", text });
  await conn.close();
  return conn;
};
const enable = async (host) => {
  await host.setLocal({ [K.SETTINGS_SYNC_ENABLED]: true });
  await host.runTimers();
};
const text = async (host) => {
  const res = await host.connect().request({ type: "status" });
  return res.unreadable ? null : res.text;
};
const conflictText = async (host) => {
  const c = host.data.local[K.MEMO_CONFLICT];
  const crypto = host.sandbox.MemoCrypto;
  return crypto.decrypt(await crypto.importKey(c.raw), c.keyId, c.rev, c);
};
// 2台が同じ本文 "base" を同期済みの状態にする。
const pair = async () => {
  const world = createWorld();
  const a = createHost(world, { device: "A" });
  const b = createHost(world, { device: "B" });
  await edit(a, "base");
  await enable(a);
  await enable(b);
  return { world, a, b };
};

describe("同期の有効・無効", () => {
  it("設定同期が OFF の間は何も送らない。ON にすると送り、OFF にしてもクラウドは消さない", async () => {
    const world = createWorld();
    const host = createHost(world);
    await host.settle();
    assert.equal(status(host), "off");
    await edit(host, "ひみつ");
    await host.runTimers();
    assert.equal(host.log.syncSets.length, 0);
    await enable(host);
    assert.equal(host.log.syncSets.length, 1);
    assert.equal(status(host), "ready");
    await host.setLocal({ [K.SETTINGS_SYNC_ENABLED]: false });
    await edit(host, "オフ後の編集");
    await host.runTimers();
    assert.equal(status(host), "off");
    assert.equal(host.log.syncSets.length, 1);
    assert.equal(host.log.syncRemoves.length, 0);
    assert.equal(HEAD in world.sync, true);
  });
});

describe("アップロード", () => {
  it("1回のアップロードは key・head・全チャンクを1回の set にまとめ、平文を載せない", async () => {
    const world = createWorld();
    const host = createHost(world);
    await edit(host, "秘密 ".repeat(3000));
    await enable(host);
    assert.equal(host.log.syncSets.length, 1);
    const head = world.sync[HEAD];
    assert.ok(head.n > 1);
    assert.deepEqual(host.log.syncSets[0].sort(), [HEAD, KEY, ...Array.from({ length: head.n }, (_, i) => `${PREFIX}c${i}`)].sort());
    const vault = host.data.local[K.MEMO_VAULT];
    assert.deepEqual([head.keyId, head.rev, head.stamp, head.iv], [vault.keyId, vault.rev, vault.stamp, vault.iv]);
    assert.deepEqual(world.sync[KEY], host.data.local[K.MEMO_KEY]);
    assert.equal(JSON.stringify(world.sync).includes("秘密"), false);
  });

  it("変更が無ければ再送しない（二重の同期は冪等）", async () => {
    const world = createWorld();
    const host = createHost(world);
    await edit(host, "once");
    await enable(host);
    await host.runTimers();
    await host.runTimers();
    assert.equal(host.log.syncSets.length, 1);
  });

  it("余剰チャンクの削除はチャンク数が減ったときだけ行う", async () => {
    const world = createWorld();
    const host = createHost(world);
    await edit(host, "x".repeat(20000));
    await enable(host);
    const before = world.sync[HEAD].n;
    assert.ok(before >= 3);
    await edit(host, "y".repeat(20000));
    await host.runTimers();
    assert.equal(host.log.syncSets.length, 2);
    assert.equal(host.log.syncRemoves.length, 0);
    await edit(host, "z");
    await host.runTimers();
    assert.equal(world.sync[HEAD].n, 1);
    assert.deepEqual(host.log.syncRemoves, [Array.from({ length: before - 1 }, (_, i) => `${PREFIX}c${i + 1}`)]);
    assert.equal(Object.keys(world.sync).some((k) => k === `${PREFIX}c1`), false);
  });

  it("最後の保存から5秒待ち、アップロードの間隔は最短10秒にする", async () => {
    const world = createWorld();
    const host = createHost(world);
    await edit(host, "a");
    await enable(host);
    host.log.delays.length = 0;
    await edit(host, "b");
    assert.equal(host.log.delays.at(-1), 10000);
    world.now += 20000;
    await edit(host, "c");
    assert.equal(host.log.delays.at(-1), 5000);
  });

  it("容量超過は local を保ったまま quota にし、15秒間隔で3回だけ再試行する", async () => {
    const world = createWorld();
    const host = createHost(world);
    await edit(host, "残す");
    host.fail.syncSet = new Error("QUOTA_BYTES quota exceeded");
    await host.setLocal({ [K.SETTINGS_SYNC_ENABLED]: true });
    for (let i = 0; i < 6; i++) await host.runTimers();
    assert.equal(status(host), "quota");
    assert.equal(host.log.syncSets.length, 4);
    assert.equal(host.log.delays.filter((d) => d === 15000).length, 3);
    assert.equal(host.pendingTimers(), 0);
    assert.equal(await text(host), "残す");
  });

  it("通信失敗は error にし、回復後の再試行で送る", async () => {
    const world = createWorld();
    const host = createHost(world);
    await edit(host, "later");
    host.fail.syncSet = new Error("network");
    await enable(host);
    assert.equal(status(host), "error");
    host.fail.syncSet = null;
    await host.runTimers();
    assert.equal(status(host), "ready");
    assert.equal(HEAD in world.sync, true);
  });
});

describe("受信", () => {
  it("別端末の保管庫と鍵を採用し、開いている popup へ通知する", async () => {
    const world = createWorld();
    const a = createHost(world, { device: "A" });
    const b = createHost(world, { device: "B" });
    await edit(a, "from A");
    await enable(a);
    const conn = b.connect();
    await enable(b);
    assert.equal(await text(b), "from A");
    assert.deepEqual(b.data.local[K.MEMO_KEY], a.data.local[K.MEMO_KEY]);
    assert.equal(K.MEMO_CONFLICT in b.data.local, false);
    assert.equal(conn.events("state").at(-1).text, "from A");
  });

  it("全チャンクの rev が head と一致するまで組み立てない", async () => {
    const world = createWorld();
    const a = createHost(world, { device: "A" });
    const b = createHost(world, { device: "B" });
    await edit(a, "x".repeat(20000));
    await enable(a);
    world.sync[`${PREFIX}c1`] = { ...world.sync[`${PREFIX}c1`], id: "別の暗号化のチャンク" };
    await enable(b);
    assert.equal(status(b), "error");
    assert.equal(K.MEMO_VAULT in b.data.local, false);
  });

  it("同じ rev でも別の暗号化のチャンクが混ざる head は組み立てず、鍵の keyId が head と違うときも組み立てない", async () => {
    const world = createWorld();
    const a = createHost(world, { device: "A" });
    const b = createHost(world, { device: "B" });
    await edit(a, "x".repeat(20000));
    await enable(a);
    const keep = copy(world.sync);
    world.sync[`${PREFIX}c1`] = { ...world.sync[`${PREFIX}c1`], id: "AAAA" };
    await enable(b);
    assert.equal(status(b), "error");
    world.sync = keep;
    world.sync = copy(keep);
    world.sync[KEY] = { ...world.sync[KEY], keyId: "0".repeat(32) };
    await b.runTimers();
    assert.equal(status(b), "error");
    assert.equal(K.MEMO_VAULT in b.data.local, false);
    world.sync = copy(keep);
    await b.runTimers();
    assert.equal(status(b), "ready");
    assert.equal(await text(b), "x".repeat(20000));
  });

  it("復号できない受信データは採用せず、local を守る", async () => {
    const { world, a, b } = await pair();
    await edit(a, "A2");
    await a.runTimers();
    const c0 = world.sync[`${PREFIX}c0`];
    world.sync[`${PREFIX}c0`] = { ...c0, d: c0.d.replace(/^./, c0.d[0] === "A" ? "B" : "A") };
    b.emitSync({ [HEAD]: {} });
    await b.runTimers();
    assert.equal(status(b), "error");
    assert.equal(await text(b), "base");
  });

  it("古い stamp の受信は巻き戻しとして無視し、新しい local を送り直す", async () => {
    const world = createWorld();
    const host = createHost(world);
    await edit(host, "v1");
    await enable(host);
    const old = copy(world.sync);
    world.now += 60000;
    await edit(host, "v2");
    await host.runTimers();
    assert.equal(world.sync[HEAD].rev, 2);
    world.sync = old;
    host.emitSync({ [HEAD]: {} });
    await host.runTimers();
    assert.equal(await text(host), "v2");
    assert.equal(world.sync[HEAD].rev, 2);
    // 送り直しの p は前回送ったときの p（rev 1）で、自分自身（rev 2）を指さない。
    assert.equal(world.sync[HEAD].p.rev, 1);
    assert.equal(K.MEMO_CONFLICT in host.data.local, false);
  });

  it("未送信の編集が無ければ新しい受信をそのまま採用する", async () => {
    const { world, a, b } = await pair();
    world.now += 30000;
    await edit(a, "A newer");
    await a.runTimers();
    await b.runTimers();
    assert.equal(await text(b), "A newer");
    assert.equal(K.MEMO_CONFLICT in b.data.local, false);
  });
});

describe("チャンクの欠けが続いたときの修復", () => {
  it("head が手元の版そのものなら、手元の版で上書きして直す", async () => {
    const world = createWorld();
    const host = createHost(world);
    await edit(host, "x".repeat(20000));
    await enable(host);
    world.sync[`${PREFIX}c1`] = { ...world.sync[`${PREFIX}c1`], id: "壊れたチャンク" };
    host.emitSync({ [HEAD]: {} });
    // 欠けが 3 回連続するまでは直さない（他端末の書込み途中かもしれない）。
    await host.runTimers();
    await host.runTimers();
    assert.equal(status(host), "error");
    assert.equal(host.log.syncSets.length, 1);
    await host.runTimers();
    assert.equal(status(host), "ready");
    assert.equal(world.sync[`${PREFIX}c1`].id, world.sync[HEAD].iv);
    assert.equal(host.log.syncSets.length, 2);
    // 直った後に再度同期しても、これ以上は送らない（二重の同期は冪等）。
    await host.runTimers();
    assert.equal(host.log.syncSets.length, 2);
  });

  it("手元のほうが新しければ上書きして直し、手元が古ければ直さずエラーのままにする", async () => {
    const { world, a, b } = await pair();
    world.now += 30000;
    await edit(a, "A2");
    await a.runTimers();
    world.sync[`${PREFIX}c0`] = { ...world.sync[`${PREFIX}c0`], id: "壊れた" };
    const sets = b.log.syncSets.length;
    for (let i = 0; i < 3; i++) await b.runTimers();
    assert.equal(status(b), "error");
    assert.equal(b.log.syncSets.length, sets);
    assert.equal(await text(b), "base");
    world.now += 30000;
    await edit(b, "B3");
    await b.runTimers();
    assert.equal(status(b), "ready");
    assert.equal(world.sync[`${PREFIX}c0`].id, world.sync[HEAD].iv);
    assert.equal(await text(b), "B3");
  });
});

describe("参加前の修復の禁止", () => {
  it("初回 ON（joined 未設定）の端末は、欠けが続いても手元で同期先を上書きしない", async () => {
    const world = createWorld();
    const a = createHost(world, { device: "A" });
    const b = createHost(world, { device: "B" });
    await edit(a, "x".repeat(20000));
    await enable(a);
    world.sync[`${PREFIX}c1`] = { ...world.sync[`${PREFIX}c1`], id: "壊れた" };
    world.now += 60000;
    await edit(b, "新しい local");
    const head = copy(world.sync[HEAD]);
    await b.setLocal({ [K.SETTINGS_SYNC_ENABLED]: true });
    for (let i = 0; i < 4; i++) await b.runTimers();
    assert.equal(status(b), "error");
    assert.equal(b.log.syncSets.length, 0);
    assert.deepEqual(world.sync[HEAD], head);
  });
});

describe("初回 ON の同期先優先", () => {
  it("双方に保管庫があれば同期先を採用し、この端末分を退避して末尾追加できる", async () => {
    const world = createWorld();
    const a = createHost(world, { device: "A" });
    const b = createHost(world, { device: "B" });
    await edit(a, "from A");
    await enable(a);
    await edit(b, "from B");
    const oldKey = b.data.local[K.MEMO_KEY].keyId;
    await enable(b);
    assert.equal(await text(b), "from A");
    assert.notEqual(oldKey, b.data.local[K.MEMO_KEY].keyId);
    assert.equal(await conflictText(b), "from B");
    assert.equal(JSON.stringify(b.data.local[K.MEMO_CONFLICT]).includes("from B"), false);
    const res = await b.connect().request({ type: "resolveConflict", action: "append" });
    assert.equal(res.ok, true);
    assert.equal(await text(b), `from A${SEP_LOCAL}from B`);
  });
});

describe("双方が編集した競合", () => {
  it("local のほうが新しければ送り、受信側の全文を退避する", async () => {
    const { world, a, b } = await pair();
    world.now += 10000;
    await edit(a, "A版");
    world.now += 10000;
    await edit(b, "B版");
    await a.runTimers();
    await b.runTimers();
    assert.equal(await text(b), "B版");
    assert.equal(await conflictText(b), "A版");
    assert.equal(world.sync[HEAD].stamp[2], b.data.local[K.MEMO_VAULT].stamp[2]);
    await a.runTimers();
    assert.equal(await text(a), "B版");
    assert.equal(K.MEMO_CONFLICT in a.data.local, false);
  });

  it("受信のほうが新しければ採用し、local の未送信の全文を退避する", async () => {
    const { world, a, b } = await pair();
    world.now += 10000;
    await edit(b, "B版");
    world.now += 10000;
    await edit(a, "A版");
    await a.runTimers();
    await b.runTimers();
    assert.equal(await text(b), "A版");
    assert.equal(await conflictText(b), "B版");
    const res = await b.connect().request({ type: "resolveConflict", action: "append" });
    assert.equal(await text(b), `A版${SEP_LOCAL}B版`);
    assert.equal(res.conflict, false);
  });

  it("先に送った側が未編集でも、元にした版が違う受信で上書きされるなら自分の版を退避する（origin は local）", async () => {
    const { world, a, b } = await pair();
    const before = copy(world.sync);
    world.now += 10000;
    await edit(a, "A版");
    await a.runTimers();
    const afterA = world.sync;
    // B は A の送信を知らないまま、同じ base から編集して送る。
    const beforeRev = before[HEAD].rev;
    world.sync = before;
    world.now += 10000;
    await edit(b, "B版");
    await b.runTimers();
    assert.equal(world.sync[HEAD].p.rev, beforeRev);
    assert.notEqual(afterA[HEAD].iv, world.sync[HEAD].iv);
    await a.runTimers();
    assert.equal(await text(a), "B版");
    assert.equal(await conflictText(a), "A版");
    assert.equal(a.data.local[K.MEMO_CONFLICT].origin, "local");
    const state = await a.connect().request({ type: "status" });
    assert.deepEqual([state.conflict, state.conflictOrigin], [true, "local"]);
  });

  it("途中の版を飛ばして受信しても、元にした版が自分の版より新しければ退避しない", async () => {
    const { world, a, b } = await pair();
    world.now += 20000;
    await edit(a, "v1");
    await a.runTimers();
    world.now += 20000;
    await edit(a, "v2");
    await a.runTimers();
    assert.equal(world.sync[HEAD].p.rev, a.data.local[K.MEMO_VAULT].rev - 1);
    await b.runTimers();
    assert.equal(await text(b), "v2");
    assert.equal(K.MEMO_CONFLICT in b.data.local, false);
    assert.equal("p" in b.data.local[K.MEMO_VAULT], false);
  });

  it("古い受信を退避して送るときは、その受信を元にした版として送る（origin は remote）", async () => {
    const { world, a, b } = await pair();
    world.now += 10000;
    await edit(a, "A版");
    await a.runTimers();
    const sentA = copy(world.sync[HEAD]);
    world.now += 10000;
    await edit(b, "B版");
    await b.runTimers();
    assert.equal(await text(b), "B版");
    assert.equal(await conflictText(b), "A版");
    assert.equal(b.data.local[K.MEMO_CONFLICT].origin, "remote");
    assert.deepEqual(world.sync[HEAD].p, { keyId: sentA.keyId, rev: sentA.rev, stamp: sentA.stamp });
  });

  it("後から古い並行版がサーバーへ書かれても、送り直しで消さずに退避し、元にした版として送る", async () => {
    const { world, a: d, b } = await pair();
    const snap = copy(world.sync);
    world.now += 10000;
    await edit(d, "D版");
    world.now += 10000;
    await edit(b, "B版");
    await b.runTimers();
    // D は B の送信を知らないまま、同じ base から送る（サーバーの Vb は D の版で上書きされる）。
    const vd = d.data.local[K.MEMO_VAULT];
    world.sync = snap;
    await d.runTimers();
    assert.equal(world.sync[HEAD].stamp[2], vd.stamp[2]);
    await b.runTimers();
    assert.equal(await text(b), "B版");
    assert.equal(await conflictText(b), "D版");
    assert.equal(b.data.local[K.MEMO_CONFLICT].origin, "remote");
    assert.deepEqual(world.sync[HEAD].p, { keyId: vd.keyId, rev: vd.rev, stamp: vd.stamp });
    await d.runTimers();
    assert.equal(await text(d), "B版");
    assert.equal(K.MEMO_CONFLICT in d.data.local, false);
  });

  it("p のない新しい受信は元の版が分からないので並行とみなし、dirty でなくても手元版を退避する", async () => {
    const { world, a, b } = await pair();
    world.now += 30000;
    await edit(a, "A newer");
    await a.runTimers();
    delete world.sync[HEAD].p;
    await b.runTimers();
    assert.equal(await text(b), "A newer");
    assert.equal(await conflictText(b), "base");
    assert.equal(b.data.local[K.MEMO_CONFLICT].origin, "local");
  });

  it("同じ本文どうしなら退避しない", async () => {
    const { world, a, b } = await pair();
    world.now += 10000;
    await edit(a, "same");
    world.now += 10000;
    await edit(b, "same");
    await a.runTimers();
    await b.runTimers();
    assert.equal(K.MEMO_CONFLICT in b.data.local, false);
  });

  it("退避が残っているときに新しい競合が起きても、両方の全文を残す", async () => {
    const { world, a, b } = await pair();
    world.now += 10000;
    await edit(b, "B1");
    world.now += 10000;
    await edit(a, "A1");
    await a.runTimers();
    await b.runTimers();
    world.now += 10000;
    await edit(a, "A2");
    world.now += 10000;
    await edit(b, "B2");
    await a.runTimers();
    await b.runTimers();
    const kept = await conflictText(b);
    assert.ok(kept.includes("B1") && kept.includes("A2"), kept);
  });
});
