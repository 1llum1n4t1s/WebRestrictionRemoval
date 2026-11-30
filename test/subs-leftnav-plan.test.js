"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
require("./_load-actions.js");

const { normalizeGuideSubsPayload: normalize, planSubsLeftnav: plan } = globalThis.SearchFixer;

const uc = (n) => "UC" + String(n).padStart(22, "a");
const g = (n, extra = {}) => ({
  id: uc(n), url: `/channel/${uc(n)}`, name: `ch${n}`, avatar: "", live: false, fresh: false, ...extra,
});
const payload = (extra = {}) => ({ sectionIndex: 1, sort: "CHANNEL_ACTIVITY", entries: [], ...extra });

test("normalizeGuideSubsPayload: sort 許可リスト外・entries 形不正は null", () => {
  assert.equal(normalize(null), null);
  assert.equal(normalize(payload({ sort: "X" })), null);
  assert.equal(normalize(payload({ entries: "x" })), null);
  assert.equal(normalize(payload({ entries: new Array(501).fill(g(1)) })), null);
  assert.equal(normalize(payload({ entries: new Array(500).fill(g(1)) })).entries.length, 500);
});

test("normalizeGuideSubsPayload: entries null は section 無し", () => {
  assert.deepEqual(normalize(payload({ entries: null })), { sectionIndex: 1, sort: "CHANNEL_ACTIVITY", entries: null });
});

test("normalizeGuideSubsPayload: 不正項目の除去と正規化", () => {
  const r = normalize(payload({
    entries: [
      g(1, { avatar: "//yt3.example/a", live: 1, fresh: true, name: "  n  " }),
      g(2, { avatar: "javascript:x" }),
      { ...g(3), id: "UCshort" },
      null,
    ],
  }));
  assert.equal(r.entries.length, 2);
  assert.deepEqual(r.entries[0], { id: uc(1), url: `/channel/${uc(1)}`, name: "n", avatar: "https://yt3.example/a", live: false, fresh: true });
  assert.equal(r.entries[1].avatar, "");
});

test("normalizeGuideSubsPayload: url・name が使えない項目は捨てず、id と切り詰めで代替する", () => {
  const r = normalize(payload({
    entries: [
      g(1, { url: "https://evil.example/@a" }),
      g(2, { url: "/c/legacy" }),
      g(3, { url: "/" }),
      g(4, { url: 5 }),
      g(5, { name: "   " }),
      g(6, { name: 7 }),
      g(7, { name: "x".repeat(101) }),
      g(8, { url: "/@keep" }),
    ],
  }));
  assert.equal(r.entries.length, 8);
  for (const n of [1, 2, 3, 4]) assert.equal(r.entries[n - 1].url, `/channel/${uc(n)}`);
  assert.equal(r.entries[7].url, "/@keep");
  assert.equal(r.entries[4].name, uc(5));
  assert.equal(r.entries[5].name, uc(6));
  assert.equal(r.entries[6].name, "x".repeat(100));
});

test("planSubsLeftnav: guide 空なら空配列", () => {
  assert.deepEqual(plan([], [{ channelId: uc(9), handle: "@a", shelf: 0 }]), []);
  assert.deepEqual(plan(null, null), []);
});

test("planSubsLeftnav: 配信中を先頭に guide 順を保つ", () => {
  const r = plan([g(1), g(2, { live: true }), g(3), g(4, { live: true })], []);
  assert.deepEqual(r.map((x) => x.key), [uc(2), uc(4), uc(1), uc(3)]);
  assert.equal(r[0].live, true);
});

test("planSubsLeftnav: guide の handle は url から取り、照合は大文字小文字無視", () => {
  const guide = [g(1, { url: "/@Foo" })];
  const feed = [
    { handle: "@foo", name: "dup", href: "/@foo", shelf: 0 },
    { handle: "bar", name: "bar", href: "/@bar", shelf: 0 },
  ];
  const r = plan(guide, feed);
  assert.deepEqual(r.map((x) => x.key), [uc(1), "@bar"]);
  assert.equal(r[0].handle, "@Foo");
});

test("planSubsLeftnav: feed の項目が文字列でなければ捨て、欠落は許可する", () => {
  const feed = [
    { handle: "@ok1", name: "ok1", shelf: 0 },
    { handle: "@b1", name: { x: 1 }, href: "/@b1", shelf: 0 },
    { handle: ["@b2"], name: "b2", shelf: 0 },
    { handle: "@b3", name: "b3", href: 3, shelf: 0 },
    { handle: "@b4", name: "b4", avatarUrl: {}, shelf: 0 },
    { channelId: 5, handle: "@b5", name: "b5", shelf: 0 },
    { handle: "@b6", name: null, shelf: 0 },
  ];
  assert.deepEqual(plan([g(1)], feed).map((x) => x.key), [uc(1), "@ok1"]);
});

test("planSubsLeftnav: UC 照合・重複除去・棚順（最後の棚が先）", () => {
  const guide = [g(1)];
  const feed = [
    { channelId: uc(2), handle: "@b", name: "b", href: "/@b", avatarUrl: "u", shelf: 0 },
    { channelId: uc(1), handle: "@a", name: "a", href: "/@a", shelf: 1 },
    { channelId: uc(3), handle: "@c", name: "c", href: "/@c", shelf: 1 },
    { channelId: uc(3), handle: "@c", name: "c", href: "/@c", shelf: 1 },
    { handle: "@b", name: "b2", href: "/@b", shelf: 1 },
    { name: "nokey", shelf: 1 },
  ];
  const r = plan(guide, feed);
  assert.deepEqual(r.map((x) => x.key), [uc(1), uc(3), uc(2)]);
  assert.equal(r[2].avatarUrl, "u");
  assert.equal(r[2].live, false);
});
