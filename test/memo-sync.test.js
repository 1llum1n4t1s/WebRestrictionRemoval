"use strict";
// MemoSync（src/background/memo-sync.js）。外へ出る依存（chrome.storage.local/sync・時計・タイマー）だけ偽物で、同期・暗号・保存の流れは本物。
// 押し下げ判定: 全テストが複数端末のサービス結合で、reconcile 65・synchronize 11・repair 13・readRemote 10 が cccc 非 low のため「残す（cccc基準で押し下げ不可）」。
// 省いた low 関数: chunkKey 0・ident 0・sameVault 2・validIdent 1・validVault 1・setStatus 0・schedule 1・setEnabled 3（直接のテストは書かず、上の結合テストが通る）。
// 書込み系 uploadVault（max 3, low）は「依存の失敗（quota・通信失敗）」と「繰り返し（変更なしなら再送しない）」を 1 つずつ確保している。
// 件数×準備: 各テスト 2 端末で約 5〜10 ms（実時間の待ちはなし）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { K, createWorld, createHost, copy } = require("./_memo-host");

const PREFIX = "vuora.memo.v1.";
const HEAD = `${PREFIX}head`;
const KEY = `${PREFIX}key`;
const SEP_LOCAL = "\n\n===\n\n";
const status = (host) => host.data.local[K.MEMO_SYNC_STATUS];
const chunkKeys = (n, from = 0) => Array.from({ length: n }, (_, i) => `${PREFIX}c${from + i}`);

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
const append = (host) => host.connect().request({ type: "resolveConflict", action: "append" });
// 端末 A が本文を送信済みの状態。
const uploaded = async (body) => {
  const world = createWorld();
  const host = createHost(world);
  await edit(host, body);
  await enable(host);
  return { world, host };
};
// A が本文 body を送信済みで、B はまだ同期を ON にしていない。
const aThenB = async (body) => {
  const world = createWorld();
  const a = createHost(world, { device: "A" });
  const b = createHost(world, { device: "B" });
  await edit(a, body);
  await enable(a);
  return { world, a, b };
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
// 双方が同じ base から編集し、a→b の順に新しい版を作って同期する（受信側 b が先に編集）。
const bothEdited = async ({ first, second }) => {
  const ctx = await pair();
  ctx.world.now += 10000;
  await edit(ctx[first.host], first.text);
  ctx.world.now += 10000;
  await edit(ctx[second.host], second.text);
  await ctx.a.runTimers();
  await ctx.b.runTimers();
  return ctx;
};
const breakChunk = (world, n, id) => { world.sync[`${PREFIX}c${n}`] = { ...world.sync[`${PREFIX}c${n}`], id }; };

// reconcile の判断部分（src から取り出した純粋関数）。保管庫は stamp [時刻, 連番, 端末] と keyId / rev だけが判断材料。
describe("MemoSync.decideReconcile / nextSyncState", () => {
  const { MemoSync } = createHost(createWorld()).sandbox;
  const v = (time, over = {}) => ({ keyId: "k", rev: time, stamp: [time, 0, "d"], ...over });
  const id = (vault) => ({ keyId: vault.keyId, rev: vault.rev, stamp: vault.stamp.slice() });
  const decide = (vault, rv, st) => {
    const r = MemoSync.decideReconcile(vault, rv, st);
    return { adopt: r.adopt, upload: r.upload, loser: r.loser };
  };
  const none = { adopt: false, upload: false, loser: null };

  describe("decideReconcile", () => {
    it("同期先が空で手元に保管庫があれば送る", () => {
      assert.deepStrictEqual(decide(v(1), null, {}), { ...none, upload: true });
    });

    it("同期先も手元も空なら何もしない", () => {
      assert.deepStrictEqual(decide(null, null, {}), none);
    });

    it("手元が空で同期先にあれば採用する（退避なし）", () => {
      assert.deepStrictEqual(decide(null, v(1), {}), { ...none, adopt: true });
    });

    it("同じ版なら何もしない", () => {
      assert.deepStrictEqual(decide(v(1), v(1), { joined: true }), none);
    });

    it("初回 ON は同期先を採用し、手元を退避する", () => {
      assert.deepStrictEqual(decide(v(5), v(1), {}), { adopt: true, upload: false, loser: "local" });
    });

    describe("新しい受信（joined）", () => {
      const joined = (base) => ({ joined: true, base });
      it("手元が base のままで、受信が手元版から派生していれば退避せず採用する", () => {
        const local = v(1);
        assert.deepStrictEqual(decide(local, { ...v(2), p: id(local) }, joined(id(local))), { ...none, adopt: true });
      });

      it("手元が未送信（dirty）で p が手元版でなければ手元を退避する", () => {
        const local = v(2);
        assert.deepStrictEqual(decide(local, { ...v(3), p: id(v(1)) }, joined(id(v(1)))), { adopt: true, upload: false, loser: "local" });
      });

      it("手元が base のままで p が手元より古い stamp なら並行とみなして退避する", () => {
        const local = v(2);
        assert.deepStrictEqual(decide(local, { ...v(3), p: id(v(1)) }, joined(id(local))), { adopt: true, upload: false, loser: "local" });
      });

      it("手元が base のままで p が手元より新しい stamp なら退避しない", () => {
        const local = v(2);
        assert.deepStrictEqual(decide(local, { ...v(4), p: id(v(3)) }, joined(id(local))), { ...none, adopt: true });
      });

      it("p が無い受信は元が分からないので並行とみなして退避する", () => {
        const local = v(2);
        assert.deepStrictEqual(decide(local, v(3), joined(id(local))), { adopt: true, upload: false, loser: "local" });
      });
    });

    describe("古い受信（joined）", () => {
      const local = v(5);
      const old = v(2);
      it("base と同じ版なら巻き戻しとして無視し、手元を送る", () => {
        assert.deepStrictEqual(decide(local, old, { joined: true, base: id(old) }), { ...none, upload: true });
      });

      it("退避済みの版（lastLoser）なら退避せず送る", () => {
        assert.deepStrictEqual(decide(local, old, { joined: true, base: id(local), lastLoser: id(old) }), { ...none, upload: true });
      });

      it("base の元にした版（baseParent）なら退避せず送る", () => {
        assert.deepStrictEqual(decide(local, old, { joined: true, base: id(local), baseParent: id(old) }), { ...none, upload: true });
      });

      it("見たことのない版は並行の版なので受信側を退避して送る", () => {
        assert.deepStrictEqual(decide(local, old, { joined: true, base: id(local) }), { adopt: false, upload: true, loser: "remote" });
      });
    });
  });

  describe("nextSyncState", () => {
    // vm の別 realm で作られたオブジェクトなので、JSON を通して同じ realm に揃えてから比べる。
    const next = (st, vault, rv, adopt, upload, lastLoser) => JSON.parse(JSON.stringify(MemoSync.nextSyncState(st, vault, rv, adopt, upload, lastLoser)));

    it("採用すると base は受信の版になり、p があれば baseParent に入る", () => {
      const rv = { ...v(2), p: id(v(1)) };
      assert.deepStrictEqual(next({ device: "x" }, v(1), rv, true, false, undefined), { device: "x", joined: true, base: id(rv), baseParent: id(v(1)) });
    });

    it("p の無い版を採用すると、前の baseParent を消す", () => {
      const st = { joined: true, base: id(v(1)), baseParent: id(v(0)) };
      const result = next(st, v(1), v(2), true, false, undefined);
      assert.deepStrictEqual({ base: result.base, hasParent: "baseParent" in result }, { base: id(v(2)), hasParent: false });
    });

    it("採用しないとき、同じ版を受信して送らないなら base を手元の版にする", () => {
      assert.deepStrictEqual(next({}, v(1), v(1), false, false, undefined), { joined: true, base: id(v(1)) });
    });

    it("送るときは base を動かさない", () => {
      assert.deepStrictEqual(next({ base: id(v(1)) }, v(1), v(1), false, true, undefined), { joined: true, base: id(v(1)) });
    });

    it("base も受信も無ければ base を持たない", () => {
      assert.deepStrictEqual(next({}, v(1), null, false, true, undefined), { joined: true });
    });

    it("lastLoser があれば状態に残す", () => {
      assert.deepStrictEqual(next({}, v(1), null, false, true, id(v(9))), { joined: true, lastLoser: id(v(9)) });
    });
  });
});

describe("MemoSync", () => {
  describe("setEnabled（同期の有効・無効）", () => {
    it("設定同期が OFF の間は status が off", async () => {
      const host = createHost(createWorld());
      await host.settle();
      assert.equal(status(host), "off");
    });

    it("OFF の間は編集しても何も送らない", async () => {
      const host = createHost(createWorld());
      await edit(host, "ひみつ");
      await host.runTimers();
      assert.equal(host.log.syncSets.length, 0);
    });

    it("ON にすると 1 回送り、status が ready になる", async () => {
      const { host } = await uploaded("ひみつ");
      assert.deepEqual([host.log.syncSets.length, status(host)], [1, "ready"]);
    });

    it("ON の後に OFF にすると status が off に戻る", async () => {
      const { host } = await uploaded("ひみつ");
      await host.setLocal({ [K.SETTINGS_SYNC_ENABLED]: false });
      await edit(host, "オフ後の編集");
      await host.runTimers();
      assert.equal(status(host), "off");
    });

    it("OFF にした後の編集は送らない", async () => {
      const { host } = await uploaded("ひみつ");
      await host.setLocal({ [K.SETTINGS_SYNC_ENABLED]: false });
      await edit(host, "オフ後の編集");
      await host.runTimers();
      assert.equal(host.log.syncSets.length, 1);
    });

    it("OFF にしてもクラウドは消さない", async () => {
      const { world, host } = await uploaded("ひみつ");
      await host.setLocal({ [K.SETTINGS_SYNC_ENABLED]: false });
      assert.deepEqual([host.log.syncRemoves.length, HEAD in world.sync], [0, true]);
    });
  });

  describe("uploadVault", () => {
    it("1 回のアップロードは 1 回の set にまとめる", async () => {
      const { host } = await uploaded("秘密 ".repeat(3000));
      assert.equal(host.log.syncSets.length, 1);
    });

    it("1 回の set に key・head・全チャンクを載せる", async () => {
      const { world, host } = await uploaded("秘密 ".repeat(3000));
      const n = world.sync[HEAD].n;
      assert.deepEqual([n > 1, host.log.syncSets[0].sort()], [true, [HEAD, KEY, ...chunkKeys(n)].sort()]);
    });

    it("head は local の保管庫と keyId・rev・stamp・iv が一致する", async () => {
      const { world, host } = await uploaded("秘密 ".repeat(3000));
      const { keyId, rev, stamp, iv } = world.sync[HEAD];
      assert.deepEqual({ keyId, rev, stamp, iv }, copy({
        keyId: host.data.local[K.MEMO_VAULT].keyId, rev: host.data.local[K.MEMO_VAULT].rev,
        stamp: host.data.local[K.MEMO_VAULT].stamp, iv: host.data.local[K.MEMO_VAULT].iv,
      }));
    });

    it("key は local の鍵と同じ", async () => {
      const { world, host } = await uploaded("秘密 ".repeat(3000));
      assert.deepEqual(world.sync[KEY], host.data.local[K.MEMO_KEY]);
    });

    it("同期先に平文を載せない", async () => {
      const { world } = await uploaded("秘密 ".repeat(3000));
      assert.equal(JSON.stringify(world.sync).includes("秘密"), false);
    });

    it("変更が無ければ、同期を繰り返しても再送しない（繰り返し）", async () => {
      const { host } = await uploaded("once");
      await host.runTimers();
      await host.runTimers();
      assert.equal(host.log.syncSets.length, 1);
    });

    it("チャンク数が変わらない更新では余剰チャンクを削除しない", async () => {
      const { host } = await uploaded("x".repeat(20000));
      await edit(host, "y".repeat(20000));
      await host.runTimers();
      assert.deepEqual([host.log.syncSets.length, host.log.syncRemoves.length], [2, 0]);
    });

    it("チャンク数が減ったら、余剰チャンクだけを 1 回で削除する", async () => {
      const { world, host } = await uploaded("x".repeat(20000));
      const before = world.sync[HEAD].n;
      await edit(host, "z");
      await host.runTimers();
      assert.deepEqual([before >= 3, host.log.syncRemoves], [true, [chunkKeys(before - 1, 1)]]);
    });

    it("チャンク数が減った後は、余剰チャンクが同期先に残らない", async () => {
      const { world, host } = await uploaded("x".repeat(20000));
      await edit(host, "z");
      await host.runTimers();
      assert.deepEqual([world.sync[HEAD].n, `${PREFIX}c1` in world.sync], [1, false]);
    });

    it("直後の編集は、最短 10 秒の間隔でアップロードを予約する", async () => {
      const { host } = await uploaded("a");
      host.log.delays.length = 0;
      await edit(host, "b");
      assert.equal(host.log.delays.at(-1), 10000);
    });

    it("前回から 20 秒たった編集は、最後の保存から 5 秒待つ", async () => {
      const { world, host } = await uploaded("a");
      world.now += 20000;
      host.log.delays.length = 0;
      await edit(host, "c");
      assert.equal(host.log.delays.at(-1), 5000);
    });

    describe("容量超過（依存の失敗）", () => {
      const overQuota = async () => {
        const host = createHost(createWorld());
        await edit(host, "残す");
        host.fail.syncSet = new Error("QUOTA_BYTES quota exceeded");
        await host.setLocal({ [K.SETTINGS_SYNC_ENABLED]: true });
        for (let i = 0; i < 6; i++) await host.runTimers();
        return host;
      };

      it("status が quota になる", async () => {
        assert.equal(status(await overQuota()), "quota");
      });

      it("最初の 1 回と 15 秒間隔の再試行 3 回で、合計 4 回だけ set する", async () => {
        const host = await overQuota();
        assert.deepEqual([host.log.syncSets.length, host.log.delays.filter((d) => d === 15000).length], [4, 3]);
      });

      it("再試行を使い切ったらタイマーを残さない", async () => {
        assert.equal((await overQuota()).pendingTimers(), 0);
      });

      it("local の本文を保つ", async () => {
        assert.equal(await text(await overQuota()), "残す");
      });
    });

    describe("通信失敗（依存の失敗）", () => {
      const offline = async () => {
        const world = createWorld();
        const host = createHost(world);
        await edit(host, "later");
        host.fail.syncSet = new Error("network");
        await enable(host);
        return { world, host };
      };

      it("status が error になる", async () => {
        assert.equal(status((await offline()).host), "error");
      });

      it("回復後の再試行で送り、status が ready に戻る", async () => {
        const { world, host } = await offline();
        host.fail.syncSet = null;
        await host.runTimers();
        assert.deepEqual([status(host), HEAD in world.sync], ["ready", true]);
      });
    });
  });

  describe("reconcile（受信）", () => {
    it("別端末の保管庫を採用し、本文が一致する", async () => {
      const { b } = await aThenB("from A");
      await enable(b);
      assert.equal(await text(b), "from A");
    });

    it("別端末の鍵を採用する", async () => {
      const { a, b } = await aThenB("from A");
      await enable(b);
      assert.deepEqual(b.data.local[K.MEMO_KEY], a.data.local[K.MEMO_KEY]);
    });

    it("採用しても退避は作らない", async () => {
      const { b } = await aThenB("from A");
      await enable(b);
      assert.equal(K.MEMO_CONFLICT in b.data.local, false);
    });

    it("開いている popup へ新しい本文を state で通知する", async () => {
      const { b } = await aThenB("from A");
      const conn = b.connect();
      await enable(b);
      assert.equal(conn.events("state").at(-1).text, "from A");
    });

    it("全チャンクの rev が head と一致するまで組み立てず、status を error にする", async () => {
      const { world, b } = await aThenB("x".repeat(20000));
      breakChunk(world, 1, "別の暗号化のチャンク");
      await enable(b);
      assert.equal(status(b), "error");
    });

    it("全チャンクの rev が head と一致しなければ、保管庫を採用しない", async () => {
      const { world, b } = await aThenB("x".repeat(20000));
      breakChunk(world, 1, "別の暗号化のチャンク");
      await enable(b);
      assert.equal(K.MEMO_VAULT in b.data.local, false);
    });

    it("鍵の keyId が head と違うときは組み立てず、status を error にする", async () => {
      const { world, b } = await aThenB("x".repeat(20000));
      world.sync[KEY] = { ...world.sync[KEY], keyId: "0".repeat(32) };
      await enable(b);
      assert.deepEqual([status(b), K.MEMO_VAULT in b.data.local], ["error", false]);
    });

    it("欠けが直れば（鍵 ID が戻れば）採用して ready になる", async () => {
      const { world, a, b } = await aThenB("x".repeat(20000));
      const keep = copy(world.sync);
      world.sync[KEY] = { ...world.sync[KEY], keyId: "0".repeat(32) };
      await enable(b);
      world.sync = copy(keep);
      await b.runTimers();
      assert.deepEqual([status(b), await text(b), a.data.local[K.MEMO_KEY].keyId === b.data.local[K.MEMO_KEY].keyId], ["ready", "x".repeat(20000), true]);
    });

    describe("復号できない受信データ", () => {
      const corrupt = async () => {
        const { world, a, b } = await pair();
        await edit(a, "A2");
        await a.runTimers();
        const c0 = world.sync[`${PREFIX}c0`];
        world.sync[`${PREFIX}c0`] = { ...c0, d: c0.d.replace(/^./, c0.d[0] === "A" ? "B" : "A") };
        b.emitSync({ [HEAD]: {} });
        await b.runTimers();
        return b;
      };

      it("status を error にする", async () => {
        assert.equal(status(await corrupt()), "error");
      });

      it("採用せず、local の本文を守る", async () => {
        assert.equal(await text(await corrupt()), "base");
      });
    });

    describe("古い stamp の受信（巻き戻し）", () => {
      const rolledBack = async () => {
        const { world, host } = await uploaded("v1");
        const old = copy(world.sync);
        world.now += 60000;
        await edit(host, "v2");
        await host.runTimers();
        world.sync = old;
        host.emitSync({ [HEAD]: {} });
        await host.runTimers();
        return { world, host };
      };

      it("無視して local の本文を保つ", async () => {
        assert.equal(await text((await rolledBack()).host), "v2");
      });

      it("新しい local を送り直す", async () => {
        assert.equal((await rolledBack()).world.sync[HEAD].rev, 2);
      });

      it("送り直しの p は前回送った版（rev 1）を指し、自分自身を指さない", async () => {
        assert.equal((await rolledBack()).world.sync[HEAD].p.rev, 1);
      });

      it("退避は作らない", async () => {
        assert.equal(K.MEMO_CONFLICT in (await rolledBack()).host.data.local, false);
      });
    });

    describe("未送信の編集が無いとき", () => {
      const newerFromA = async () => {
        const { world, a, b } = await pair();
        world.now += 30000;
        await edit(a, "A newer");
        await a.runTimers();
        await b.runTimers();
        return b;
      };

      it("新しい受信をそのまま採用する", async () => {
        assert.equal(await text(await newerFromA()), "A newer");
      });

      it("退避は作らない", async () => {
        assert.equal(K.MEMO_CONFLICT in (await newerFromA()).data.local, false);
      });
    });
  });

  describe("repair（チャンクの欠けが続いたときの修復）", () => {
    const damaged = async () => {
      const { world, host } = await uploaded("x".repeat(20000));
      breakChunk(world, 1, "壊れたチャンク");
      host.emitSync({ [HEAD]: {} });
      return { world, host };
    };

    it("欠けが 2 回続いても、他端末の書込み途中かもしれないので直さない", async () => {
      const { host } = await damaged();
      await host.runTimers();
      await host.runTimers();
      assert.deepEqual([status(host), host.log.syncSets.length], ["error", 1]);
    });

    it("head が手元の版そのものなら、3 回目で手元の版で上書きして ready に戻す", async () => {
      const { world, host } = await damaged();
      for (let i = 0; i < 3; i++) await host.runTimers();
      assert.deepEqual([status(host), world.sync[`${PREFIX}c1`].id === world.sync[HEAD].iv, host.log.syncSets.length], ["ready", true, 2]);
    });

    it("直った後に再度同期しても、これ以上は送らない（繰り返し）", async () => {
      const { host } = await damaged();
      for (let i = 0; i < 4; i++) await host.runTimers();
      assert.equal(host.log.syncSets.length, 2);
    });

    describe("手元と同期先で版が違うとき", () => {
      const brokenAhead = async () => {
        const { world, a, b } = await pair();
        world.now += 30000;
        await edit(a, "A2");
        await a.runTimers();
        breakChunk(world, 0, "壊れた");
        return { world, b };
      };

      it("手元が古ければ直さず、status は error のまま", async () => {
        const { b } = await brokenAhead();
        const sets = b.log.syncSets.length;
        for (let i = 0; i < 3; i++) await b.runTimers();
        assert.deepEqual([status(b), b.log.syncSets.length, await text(b)], ["error", sets, "base"]);
      });

      it("手元のほうが新しくなれば、手元の版で上書きして直す", async () => {
        const { world, b } = await brokenAhead();
        for (let i = 0; i < 3; i++) await b.runTimers();
        world.now += 30000;
        await edit(b, "B3");
        await b.runTimers();
        assert.deepEqual([status(b), world.sync[`${PREFIX}c0`].id === world.sync[HEAD].iv, await text(b)], ["ready", true, "B3"]);
      });
    });

    describe("参加前（joined 未設定）の端末", () => {
      const joining = async () => {
        const { world, a, b } = await aThenB("x".repeat(20000));
        breakChunk(world, 1, "壊れた");
        world.now += 60000;
        await edit(b, "新しい local");
        const head = copy(world.sync[HEAD]);
        await b.setLocal({ [K.SETTINGS_SYNC_ENABLED]: true });
        for (let i = 0; i < 4; i++) await b.runTimers();
        return { world, a, b, head };
      };

      it("欠けが続いても status は error のまま", async () => {
        assert.equal(status((await joining()).b), "error");
      });

      it("手元で同期先を上書きしない", async () => {
        const { world, b, head } = await joining();
        assert.deepEqual([b.log.syncSets.length, world.sync[HEAD]], [0, head]);
      });
    });
  });

  describe("reconcile（初回 ON の同期先優先）", () => {
    const bothHaveVaults = async () => {
      const { a, b } = await aThenB("from A");
      await edit(b, "from B");
      const oldKey = b.data.local[K.MEMO_KEY].keyId;
      await enable(b);
      return { a, b, oldKey };
    };

    it("同期先の本文を採用する", async () => {
      const { b } = await bothHaveVaults();
      assert.equal(await text(b), "from A");
    });

    it("同期先の鍵に切り替える", async () => {
      const { a, b, oldKey } = await bothHaveVaults();
      assert.deepEqual([b.data.local[K.MEMO_KEY].keyId !== oldKey, b.data.local[K.MEMO_KEY].keyId === a.data.local[K.MEMO_KEY].keyId], [true, true]);
    });

    it("この端末の本文を退避し、平文は storage に残さない", async () => {
      const { b } = await bothHaveVaults();
      assert.deepEqual([await conflictText(b), JSON.stringify(b.data.local[K.MEMO_CONFLICT]).includes("from B")], ["from B", false]);
    });

    it("退避を末尾へ追加できる", async () => {
      const { b } = await bothHaveVaults();
      const res = await append(b);
      assert.deepEqual([res.ok, await text(b)], [true, `from A${SEP_LOCAL}from B`]);
    });
  });

  describe("reconcile（双方が編集した競合）", () => {
    describe("local のほうが新しいとき", () => {
      const localNewer = () => bothEdited({ first: { host: "a", text: "A版" }, second: { host: "b", text: "B版" } });

      it("local の本文を残す", async () => {
        const { b } = await localNewer();
        assert.equal(await text(b), "B版");
      });

      it("受信側の全文を退避する", async () => {
        const { b } = await localNewer();
        assert.equal(await conflictText(b), "A版");
      });

      it("local の版を同期先へ送る", async () => {
        const { world, b } = await localNewer();
        assert.equal(world.sync[HEAD].stamp[2], b.data.local[K.MEMO_VAULT].stamp[2]);
      });

      it("勝った版を受け取った側は、本文を採用して退避を作らない", async () => {
        const { a } = await localNewer();
        await a.runTimers();
        assert.deepEqual([await text(a), K.MEMO_CONFLICT in a.data.local], ["B版", false]);
      });
    });

    describe("受信のほうが新しいとき", () => {
      const remoteNewer = () => bothEdited({ first: { host: "b", text: "B版" }, second: { host: "a", text: "A版" } });

      it("受信を採用する", async () => {
        const { b } = await remoteNewer();
        assert.equal(await text(b), "A版");
      });

      it("local の未送信の全文を退避する", async () => {
        const { b } = await remoteNewer();
        assert.equal(await conflictText(b), "B版");
      });

      it("退避を末尾へ追加すると、退避が消える", async () => {
        const { b } = await remoteNewer();
        const res = await append(b);
        assert.deepEqual([await text(b), res.conflict], [`A版${SEP_LOCAL}B版`, false]);
      });
    });

    describe("先に送った側が未編集でも、元にした版が違う受信で上書きされるとき", () => {
      const overwritten = async () => {
        const { world, a, b } = await pair();
        const before = copy(world.sync);
        const beforeRev = before[HEAD].rev;
        world.now += 10000;
        await edit(a, "A版");
        await a.runTimers();
        const afterA = copy(world.sync[HEAD]);
        world.sync = before;
        world.now += 10000;
        await edit(b, "B版");
        await b.runTimers();
        const afterB = copy(world.sync[HEAD]);
        await a.runTimers();
        return { a, beforeRev, afterA, afterB };
      };

      it("B の版は、A の送信を知らない元の版を p に持つ", async () => {
        const { beforeRev, afterA, afterB } = await overwritten();
        assert.deepEqual([afterB.p.rev, afterA.iv !== afterB.iv], [beforeRev, true]);
      });

      it("A は B の版を採用する", async () => {
        assert.equal(await text((await overwritten()).a), "B版");
      });

      it("A は自分の版を origin local で退避する", async () => {
        const { a } = await overwritten();
        assert.deepEqual([await conflictText(a), a.data.local[K.MEMO_CONFLICT].origin], ["A版", "local"]);
      });

      it("status に conflict と conflictOrigin local を載せる", async () => {
        const { a } = await overwritten();
        const state = await a.connect().request({ type: "status" });
        assert.deepEqual([state.conflict, state.conflictOrigin], [true, "local"]);
      });
    });

    it("途中の版を飛ばして受信しても、元にした版が自分の版より新しければ退避しない", async () => {
      const { world, a, b } = await pair();
      world.now += 20000;
      await edit(a, "v1");
      await a.runTimers();
      world.now += 20000;
      await edit(a, "v2");
      await a.runTimers();
      await b.runTimers();
      assert.deepEqual([await text(b), K.MEMO_CONFLICT in b.data.local, "p" in b.data.local[K.MEMO_VAULT]], ["v2", false, false]);
    });

    describe("古い受信を退避して送るとき（origin は remote）", () => {
      const staleThenSend = async () => {
        const { world, a, b } = await pair();
        world.now += 10000;
        await edit(a, "A版");
        await a.runTimers();
        const sentA = copy(world.sync[HEAD]);
        world.now += 10000;
        await edit(b, "B版");
        await b.runTimers();
        return { world, b, sentA };
      };

      it("local の本文を残し、受信を退避する", async () => {
        const { b } = await staleThenSend();
        assert.deepEqual([await text(b), await conflictText(b)], ["B版", "A版"]);
      });

      it("退避の origin は remote", async () => {
        const { b } = await staleThenSend();
        assert.equal(b.data.local[K.MEMO_CONFLICT].origin, "remote");
      });

      it("その受信を元にした版（p）として送る", async () => {
        const { world, sentA } = await staleThenSend();
        assert.deepEqual(world.sync[HEAD].p, { keyId: sentA.keyId, rev: sentA.rev, stamp: sentA.stamp });
      });
    });

    describe("後から古い並行版がサーバーへ書かれたとき", () => {
      const lateWrite = async () => {
        const { world, a: d, b } = await pair();
        const snap = copy(world.sync);
        world.now += 10000;
        await edit(d, "D版");
        world.now += 10000;
        await edit(b, "B版");
        await b.runTimers();
        const vd = copy(d.data.local[K.MEMO_VAULT]);
        world.sync = snap;
        await d.runTimers();
        const headAfterD = copy(world.sync[HEAD]);
        await b.runTimers();
        return { world, d, b, vd, headAfterD };
      };

      it("D の版がサーバーの head になる", async () => {
        const { vd, headAfterD } = await lateWrite();
        assert.equal(headAfterD.stamp[2], vd.stamp[2]);
      });

      it("B は送り直しで消さずに、D の全文を origin remote で退避する", async () => {
        const { b } = await lateWrite();
        assert.deepEqual([await text(b), await conflictText(b), b.data.local[K.MEMO_CONFLICT].origin], ["B版", "D版", "remote"]);
      });

      it("D の版を元にした版（p）として送る", async () => {
        const { world, vd } = await lateWrite();
        assert.deepEqual(world.sync[HEAD].p, { keyId: vd.keyId, rev: vd.rev, stamp: vd.stamp });
      });

      it("D は B の版を採用し、退避を作らない", async () => {
        const { d } = await lateWrite();
        await d.runTimers();
        assert.deepEqual([await text(d), K.MEMO_CONFLICT in d.data.local], ["B版", false]);
      });
    });

    describe("p のない新しい受信", () => {
      const noParent = async () => {
        const { world, a, b } = await pair();
        world.now += 30000;
        await edit(a, "A newer");
        await a.runTimers();
        delete world.sync[HEAD].p;
        await b.runTimers();
        return b;
      };

      it("元の版が分からないので受信を採用する", async () => {
        assert.equal(await text(await noParent()), "A newer");
      });

      it("並行とみなし、dirty でなくても手元版を origin local で退避する", async () => {
        const b = await noParent();
        assert.deepEqual([await conflictText(b), b.data.local[K.MEMO_CONFLICT].origin], ["base", "local"]);
      });
    });

    it("同じ本文どうしなら退避しない", async () => {
      const { b } = await bothEdited({ first: { host: "a", text: "same" }, second: { host: "b", text: "same" } });
      assert.equal(K.MEMO_CONFLICT in b.data.local, false);
    });

    describe("退避が残っているときに新しい競合が起きたとき", () => {
      const secondConflict = async () => {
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
        return b;
      };

      it("既存の退避の全文を残す", async () => {
        assert.equal((await conflictText(await secondConflict())).includes("B1"), true);
      });

      it("新しく負けた側の全文も残す", async () => {
        assert.equal((await conflictText(await secondConflict())).includes("A2"), true);
      });
    });
  });
});
