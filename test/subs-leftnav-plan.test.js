"use strict";
// 登録チャンネルの guide payload の正規化と、左ナビの並びの決定（どちらも純粋関数）を、入力と出力の例で確かめる。

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
require("./_load-actions.js");

const { normalizeGuideSubsPayload: normalize, planSubsLeftnav: plan } = globalThis.SearchFixer;

const uc = (n) => "UC" + String(n).padStart(22, "a");
const g = (n, extra = {}) => ({
  id: uc(n), url: `/channel/${uc(n)}`, name: `ch${n}`, avatar: "", live: false, fresh: false, ...extra,
});
const payload = (extra = {}) => ({ sectionIndex: 1, sort: "CHANNEL_ACTIVITY", entries: [], ...extra });
/** 正規化後の項目 1 件。 */
const normalized = (entry) => normalize(payload({ entries: [entry] })).entries;
/** normalize を通した後の guide 項目（plan の入力の形）。 */
const planned = (n, extra = {}) => ({ key: uc(n), handle: uc(n), name: `ch${n}`, href: `/channel/${uc(n)}`, avatarUrl: "", live: false, fresh: false, ...extra });
const feedItem = (extra = {}) => ({ shelf: 0, ...extra });
const keys = (list) => list.map((x) => x.key);

describe("normalizeGuideSubsPayload", () => {
  describe("payload 全体", () => {
    it("null は null", () => {
      assert.equal(normalize(null), null);
    });

    it("undefined は null", () => {
      assert.equal(normalize(undefined), null);
    });

    it("文字列は null", () => {
      assert.equal(normalize("CHANNEL_ACTIVITY"), null);
    });

    it("許可リスト外の sort は null", () => {
      assert.equal(normalize(payload({ sort: "X" })), null);
    });

    it("sort が無ければ null", () => {
      assert.equal(normalize(payload({ sort: undefined })), null);
    });

    it("CHANNEL_ACTIVITY を受理する", () => {
      assert.equal(normalize(payload({ sort: "CHANNEL_ACTIVITY" })).sort, "CHANNEL_ACTIVITY");
    });

    it("CHANNEL_RELEVANCE を受理する", () => {
      assert.equal(normalize(payload({ sort: "CHANNEL_RELEVANCE" })).sort, "CHANNEL_RELEVANCE");
    });

    it("CHANNEL_ALPHABETICAL を受理する", () => {
      assert.equal(normalize(payload({ sort: "CHANNEL_ALPHABETICAL" })).sort, "CHANNEL_ALPHABETICAL");
    });

    it("整数の sectionIndex はそのまま返す", () => {
      assert.equal(normalize(payload({ sectionIndex: 3 })).sectionIndex, 3);
    });

    it("0 の sectionIndex はそのまま返す", () => {
      assert.equal(normalize(payload({ sectionIndex: 0 })).sectionIndex, 0);
    });

    it("整数でない sectionIndex は -1", () => {
      assert.equal(normalize(payload({ sectionIndex: 1.5 })).sectionIndex, -1);
    });

    it("文字列の sectionIndex は -1", () => {
      assert.equal(normalize(payload({ sectionIndex: "1" })).sectionIndex, -1);
    });

    it("sectionIndex が無ければ -1", () => {
      assert.equal(normalize(payload({ sectionIndex: undefined })).sectionIndex, -1);
    });
  });

  describe("entries の形", () => {
    it("entries が null なら section 無しとして entries: null を返す", () => {
      assert.deepEqual(normalize(payload({ entries: null })), { sectionIndex: 1, sort: "CHANNEL_ACTIVITY", entries: null });
    });

    it("entries が空配列なら空配列を返す", () => {
      assert.deepEqual(normalize(payload({ entries: [] })), { sectionIndex: 1, sort: "CHANNEL_ACTIVITY", entries: [] });
    });

    it("entries が配列でなければ null", () => {
      assert.equal(normalize(payload({ entries: "x" })), null);
    });

    it("entries が undefined なら null", () => {
      assert.equal(normalize(payload({ entries: undefined })), null);
    });

    it("500 件ちょうどは受理する", () => {
      assert.equal(normalize(payload({ entries: new Array(500).fill(g(1)) })).entries.length, 500);
    });

    it("501 件は null", () => {
      assert.equal(normalize(payload({ entries: new Array(501).fill(g(1)) })), null);
    });
  });

  describe("項目の除外", () => {
    it("null の項目は捨てる", () => {
      assert.deepEqual(normalized(null), []);
    });

    it("オブジェクトでない項目は捨てる", () => {
      assert.deepEqual(normalized("UC"), []);
    });

    it("id が文字列でない項目は捨てる", () => {
      assert.deepEqual(normalized(g(1, { id: 5 })), []);
    });

    it("UC で始まらない id の項目は捨てる", () => {
      assert.deepEqual(normalized(g(1, { id: "XX" + "a".repeat(22) })), []);
    });

    it("短い id（UC + 21 文字）の項目は捨てる", () => {
      assert.deepEqual(normalized(g(1, { id: "UC" + "a".repeat(21) })), []);
    });

    it("長い id（UC + 23 文字）の項目は捨てる", () => {
      assert.deepEqual(normalized(g(1, { id: "UC" + "a".repeat(23) })), []);
    });

    it("id に使えない文字を含む項目は捨てる", () => {
      assert.deepEqual(normalized(g(1, { id: "UC" + "a".repeat(21) + "!" })), []);
    });

    it("id が配列（文字列へ変換すると形が合う）の項目は捨てる", () => {
      assert.deepEqual(normalized(g(1, { id: [uc(1)] })), []);
    });

    it("id の前に余計な文字がある項目は捨てる", () => {
      assert.deepEqual(normalized(g(1, { id: "x" + uc(1) })), []);
    });

    it("id に - と _ を含む項目は受理する", () => {
      const id = "UC" + "a-_".repeat(7) + "b";
      assert.equal(normalized(g(1, { id }))[0].id, id);
    });
  });

  describe("url の正規化", () => {
    it("YouTube のチャンネル path はそのまま残す", () => {
      assert.equal(normalized(g(1, { url: "/@keep" }))[0].url, "/@keep");
    });

    it("クエリ付きの path はクエリごと残す", () => {
      assert.equal(normalized(g(1, { url: "/@keep?x=1" }))[0].url, "/@keep?x=1");
    });

    it("別オリジンの URL は id から作る", () => {
      assert.equal(normalized(g(1, { url: "https://evil.example/@a" }))[0].url, `/channel/${uc(1)}`);
    });

    it("/c/ 形式は id から作る", () => {
      assert.equal(normalized(g(1, { url: "/c/legacy" }))[0].url, `/channel/${uc(1)}`);
    });

    it("ルート（/）は id から作る", () => {
      assert.equal(normalized(g(1, { url: "/" }))[0].url, `/channel/${uc(1)}`);
    });

    it("文字列でない url は id から作る", () => {
      assert.equal(normalized(g(1, { url: 5 }))[0].url, `/channel/${uc(1)}`);
    });

    it("空文字の url は id から作る", () => {
      assert.equal(normalized(g(1, { url: "" }))[0].url, `/channel/${uc(1)}`);
    });
  });

  describe("name の正規化", () => {
    it("前後の空白を削る", () => {
      assert.equal(normalized(g(1, { name: "  n  " }))[0].name, "n");
    });

    it("空白だけなら id で代替する", () => {
      assert.equal(normalized(g(5, { name: "   " }))[0].name, uc(5));
    });

    it("空文字なら id で代替する", () => {
      assert.equal(normalized(g(5, { name: "" }))[0].name, uc(5));
    });

    it("文字列でなければ id で代替する", () => {
      assert.equal(normalized(g(6, { name: 7 }))[0].name, uc(6));
    });

    it("100 文字ちょうどはそのまま残す", () => {
      assert.equal(normalized(g(1, { name: "x".repeat(100) }))[0].name, "x".repeat(100));
    });

    it("101 文字は 100 文字に切り詰める", () => {
      assert.equal(normalized(g(7, { name: "x".repeat(101) }))[0].name, "x".repeat(100));
    });

    it("ASCII 外の文字も数えて切り詰める", () => {
      assert.equal(normalized(g(1, { name: "あ".repeat(101) }))[0].name, "あ".repeat(100));
    });
  });

  describe("avatar の正規化", () => {
    it("https の URL はそのまま残す", () => {
      assert.equal(normalized(g(1, { avatar: "https://yt3.example/a" }))[0].avatar, "https://yt3.example/a");
    });

    it("http の URL はそのまま残す", () => {
      assert.equal(normalized(g(1, { avatar: "http://yt3.example/a" }))[0].avatar, "http://yt3.example/a");
    });

    it("// で始まる URL は https を補う", () => {
      assert.equal(normalized(g(1, { avatar: "//yt3.example/a" }))[0].avatar, "https://yt3.example/a");
    });

    it("javascript: は空文字にする", () => {
      assert.equal(normalized(g(2, { avatar: "javascript:x" }))[0].avatar, "");
    });

    it("相対パスは空文字にする", () => {
      assert.equal(normalized(g(1, { avatar: "/a.jpg" }))[0].avatar, "");
    });

    it("文字列でなければ空文字にする", () => {
      assert.equal(normalized(g(1, { avatar: 5 }))[0].avatar, "");
    });
  });

  describe("live と fresh", () => {
    it("true だけを true にする（live）", () => {
      assert.equal(normalized(g(1, { live: true }))[0].live, true);
    });

    it("true 以外の真値（1）は false にする（live）", () => {
      assert.equal(normalized(g(1, { live: 1 }))[0].live, false);
    });

    it("true だけを true にする（fresh）", () => {
      assert.equal(normalized(g(1, { fresh: true }))[0].fresh, true);
    });

    it("true 以外の真値（\"true\"）は false にする（fresh）", () => {
      assert.equal(normalized(g(1, { fresh: "true" }))[0].fresh, false);
    });
  });

  describe("項目全体", () => {
    it("全フィールドを埋めた項目を同じ形で返す", () => {
      const entry = g(1, { url: "/@a", name: "A", avatar: "https://yt3.example/a", live: true, fresh: true });
      assert.deepEqual(normalized(entry), [{ id: uc(1), url: "/@a", name: "A", avatar: "https://yt3.example/a", live: true, fresh: true }]);
    });

    it("不正な項目を除き、残りの順序を保つ", () => {
      const result = normalize(payload({ entries: [g(1), null, g(2, { id: "UCshort" }), g(3)] }));
      assert.deepEqual(result.entries.map((e) => e.id), [uc(1), uc(3)]);
    });
  });
});

describe("planSubsLeftnav", () => {
  describe("guide の入力", () => {
    it("guide が空配列なら feed があっても空配列", () => {
      assert.deepEqual(plan([], [feedItem({ channelId: uc(9), handle: "@a" })]), []);
    });

    it("guide が null なら空配列", () => {
      assert.deepEqual(plan(null, null), []);
    });

    it("guide が配列でなければ空配列", () => {
      assert.deepEqual(plan("x", []), []);
    });

    it("null の guide 項目は捨てる", () => {
      assert.deepEqual(keys(plan([null, g(1)], [])), [uc(1)]);
    });

    it("id が文字列でない guide 項目は捨てる", () => {
      assert.deepEqual(keys(plan([g(1, { id: 5 }), g(2)], [])), [uc(2)]);
    });

    it("同じ id の guide 項目は最初の 1 件だけ残す", () => {
      assert.deepEqual(plan([g(1, { name: "first" }), g(1, { name: "second" })], []).map((x) => x.name), ["first"]);
    });
  });

  describe("guide の並び", () => {
    it("配信中を先頭に、それぞれ guide 順を保つ", () => {
      assert.deepEqual(keys(plan([g(1), g(2, { live: true }), g(3), g(4, { live: true })], [])), [uc(2), uc(4), uc(1), uc(3)]);
    });

    it("配信中がなければ guide 順のまま", () => {
      assert.deepEqual(keys(plan([g(3), g(1), g(2)], [])), [uc(3), uc(1), uc(2)]);
    });

    it("live が true 以外（1）なら配信中として扱わない", () => {
      assert.deepEqual(keys(plan([g(1), g(2, { live: 1 })], [])), [uc(1), uc(2)]);
    });

    it("guide 項目は key・handle・name・href・avatarUrl・live・fresh を持つ", () => {
      const guide = [g(1, { url: "/@Foo", name: "Foo", avatar: "https://yt3.example/a", live: true, fresh: true })];
      assert.deepEqual(plan(guide, []), [{ key: uc(1), handle: "@Foo", name: "Foo", href: "/@Foo", avatarUrl: "https://yt3.example/a", live: true, fresh: true }]);
    });

    it("url に handle が無ければ handle は id で代替する", () => {
      assert.deepEqual(plan([g(1)], []), [planned(1)]);
    });

    it("avatar が空なら avatarUrl は空文字", () => {
      assert.equal(plan([g(1, { avatar: undefined })], [])[0].avatarUrl, "");
    });

    it("fresh が true 以外（1）なら false", () => {
      assert.equal(plan([g(1, { fresh: 1 })], [])[0].fresh, false);
    });
  });

  describe("feed の入力", () => {
    it("feed が null でも guide だけを返す", () => {
      assert.deepEqual(keys(plan([g(1)], null)), [uc(1)]);
    });

    it("feed が配列でなければ guide だけを返す", () => {
      assert.deepEqual(keys(plan([g(1)], "x")), [uc(1)]);
    });

    it("null の feed 項目は捨てる", () => {
      assert.deepEqual(keys(plan([g(1)], [null, feedItem({ handle: "@ok" })])), [uc(1), "@ok"]);
    });

    it("name が文字列でない feed 項目は捨てる", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ handle: "@b1", name: { x: 1 } })])), [uc(1)]);
    });

    it("handle が文字列でない feed 項目は捨てる", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ handle: ["@b2"], name: "b2" })])), [uc(1)]);
    });

    it("href が文字列でない feed 項目は捨てる", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ handle: "@b3", name: "b3", href: 3 })])), [uc(1)]);
    });

    it("avatarUrl が文字列でない feed 項目は捨てる", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ handle: "@b4", name: "b4", avatarUrl: {} })])), [uc(1)]);
    });

    it("channelId があっても handle が文字列でなければ捨てる", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ channelId: uc(2), handle: ["@b"] })])), [uc(1)]);
    });

    it("channelId が文字列でない feed 項目は捨てる", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ channelId: 5, handle: "@b5", name: "b5" })])), [uc(1)]);
    });

    it("name が null の feed 項目は捨てる", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ handle: "@b6", name: null })])), [uc(1)]);
    });

    it("href・avatarUrl・name が欠落した feed 項目は受理する", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ handle: "@ok1" })])), [uc(1), "@ok1"]);
    });
  });

  describe("guide と feed の照合", () => {
    it("channelId が guide に有れば feed 項目を除く", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ channelId: uc(1), handle: "@a" })])), [uc(1)]);
    });

    it("handle が guide の url と大文字小文字違いで一致すれば feed 項目を除く", () => {
      assert.deepEqual(keys(plan([g(1, { url: "/@Foo" })], [feedItem({ handle: "@foo", name: "dup" })])), [uc(1)]);
    });

    it("@ の無い handle でも guide と照合する", () => {
      assert.deepEqual(keys(plan([g(1, { url: "/@foo" })], [feedItem({ handle: "foo" })])), [uc(1)]);
    });

    it("guide の handle は url から取る", () => {
      assert.equal(plan([g(1, { url: "/@Foo" })], [])[0].handle, "@Foo");
    });

    it("guide に無い channelId・handle の feed 項目を末尾に足す", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ channelId: uc(2), handle: "@b" })])), [uc(1), uc(2)]);
    });
  });

  describe("feed 項目の key と重複除去", () => {
    it("channelId があれば key は channelId", () => {
      assert.equal(plan([g(1)], [feedItem({ channelId: uc(2), handle: "@b" })])[1].key, uc(2));
    });

    it("channelId が無ければ key は小文字の handle", () => {
      assert.equal(plan([g(1)], [feedItem({ handle: "@BaR" })])[1].key, "@bar");
    });

    it("@ の無い handle は @ を補って key にする", () => {
      assert.equal(plan([g(1)], [feedItem({ handle: "bar" })])[1].key, "@bar");
    });

    it("channelId も handle も無い feed 項目は捨てる", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ name: "nokey" })])), [uc(1)]);
    });

    it("空文字の handle だけの feed 項目は捨てる", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ handle: "" })])), [uc(1)]);
    });

    it("同じ channelId の feed 項目は最初の 1 件だけ残す", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ channelId: uc(3), name: "first" }), feedItem({ channelId: uc(3), name: "second" })])), [uc(1), uc(3)]);
    });

    it("同じ handle の feed 項目は最初の 1 件だけ残す", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ handle: "@c" }), feedItem({ handle: "@C" })])), [uc(1), "@c"]);
    });

    it("channelId で追加済みの項目と同じ handle の項目は除く", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ channelId: uc(2), handle: "@b" }), feedItem({ handle: "@b" })])), [uc(1), uc(2)]);
    });

    it("handle で追加済みの項目と同じ channelId を持つ項目は除く", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ handle: "@b" }), feedItem({ channelId: uc(2), handle: "@b" })])), [uc(1), "@b"]);
    });

    it("channelId だけで追加済みの項目と同じ channelId・別 handle の項目は除く", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ channelId: uc(2) }), feedItem({ channelId: uc(2), handle: "@other" })])), [uc(1), uc(2)]);
    });

    it("channelId・handle の両方を持つ項目は、その handle だけの項目も重複として除く", () => {
      assert.deepEqual(keys(plan([g(1)], [feedItem({ channelId: uc(2), handle: "@b" }), feedItem({ handle: "@B" })])), [uc(1), uc(2)]);
    });
  });

  describe("feed 項目の形と並び", () => {
    it("feed 項目は key・handle・name・href・avatarUrl を持ち、live・fresh は false", () => {
      const feed = [feedItem({ channelId: uc(2), handle: "@b", name: "b", href: "/@b", avatarUrl: "u" })];
      assert.deepEqual(plan([g(1)], feed)[1], { key: uc(2), handle: "@b", name: "b", href: "/@b", avatarUrl: "u", live: false, fresh: false });
    });

    it("name・href・avatarUrl が欠落していれば空文字にする", () => {
      assert.deepEqual(plan([g(1)], [feedItem({ handle: "@b" })])[1], { key: "@b", handle: "@b", name: "", href: "", avatarUrl: "", live: false, fresh: false });
    });

    it("handle が無ければ handle は channelId で代替する", () => {
      assert.equal(plan([g(1)], [feedItem({ channelId: uc(2) })])[1].handle, uc(2));
    });

    it("最後の棚の項目を、他の棚より先に並べる", () => {
      const feed = [feedItem({ channelId: uc(2), shelf: 0 }), feedItem({ channelId: uc(3), shelf: 1 }), feedItem({ channelId: uc(4), shelf: 0 })];
      assert.deepEqual(keys(plan([g(1)], feed)), [uc(1), uc(3), uc(2), uc(4)]);
    });

    it("同じ棚の中では feed 順を保つ", () => {
      const feed = [feedItem({ channelId: uc(2), shelf: 1 }), feedItem({ channelId: uc(3), shelf: 1 })];
      assert.deepEqual(keys(plan([g(1)], feed)), [uc(1), uc(2), uc(3)]);
    });

    it("棚が数値でない項目は最後の棚として扱わない", () => {
      const feed = [feedItem({ channelId: uc(2), shelf: 0 }), feedItem({ channelId: uc(3), shelf: "9" }), feedItem({ channelId: uc(4), shelf: 0 })];
      assert.deepEqual(keys(plan([g(1)], feed)), [uc(1), uc(2), uc(4), uc(3)]);
    });

    it("棚の情報が全く無ければ feed 順のまま", () => {
      const feed = [{ channelId: uc(2) }, { channelId: uc(3) }];
      assert.deepEqual(keys(plan([g(1)], feed)), [uc(1), uc(2), uc(3)]);
    });

    it("guide の項目は feed の追加分より先に並べる", () => {
      assert.deepEqual(keys(plan([g(1, { live: false }), g(2, { live: true })], [feedItem({ channelId: uc(3) })])), [uc(2), uc(1), uc(3)]);
    });

    it("出力に内部用の last を残さない", () => {
      assert.equal("last" in plan([g(1)], [feedItem({ channelId: uc(2) })])[1], false);
    });
  });
});

describe("planSubsLeftnav の feed 配信中情報（第 3 引数）", () => {
  const feed = [feedItem({ channelId: uc(5) }), feedItem({ channelId: uc(6), handle: "@Six" }), feedItem({ channelId: uc(7) })];
  const guide = [g(1), g(2, { live: true })];

  it("第 3 引数がなければ従来と同じ並びで追加分は非配信", () => {
    const out = plan(guide, feed);
    assert.deepEqual(keys(out), [uc(2), uc(1), uc(5), uc(6), uc(7)]);
    assert.deepEqual(out.map((x) => x.live), [true, false, false, false, false]);
    assert.deepEqual(plan(guide, feed, null), out);
    assert.deepEqual(plan(guide, feed, {}), out);
  });

  it("配信中の guide → 配信中の追加分 → guide の残り → 追加分の残り", () => {
    const out = plan(guide, feed, { ids: new Set([uc(7)]), handles: new Set() });
    assert.deepEqual(keys(out), [uc(2), uc(7), uc(1), uc(5), uc(6)]);
    assert.equal(out[1].live, true);
    assert.equal(out[3].live, false);
  });

  it("handle だけの一致（大文字小文字違い）でも配信中にし、配列も受け付ける", () => {
    const out = plan(guide, feed, { ids: [], handles: ["@six"] });
    assert.deepEqual(keys(out), [uc(2), uc(6), uc(1), uc(5), uc(7)]);
    assert.equal(out[1].live, true);
  });

  it("guide にある項目は第 3 引数で配信中にならない", () => {
    assert.deepEqual(keys(plan([g(1), g(2)], [], { ids: new Set([uc(2)]) })), [uc(1), uc(2)]);
  });

  it("配信中の追加分の中では最後の棚を先にする", () => {
    const f = [feedItem({ channelId: uc(5), shelf: 1 }), feedItem({ channelId: uc(6), shelf: 2 })];
    assert.deepEqual(keys(plan([g(1)], f, { ids: new Set([uc(5), uc(6)]) })), [uc(6), uc(5), uc(1)]);
  });
});

describe("parseSubsFeedLive", () => {
  const { parseSubsFeedLive: parse } = globalThis.SearchFixer;
  const badge = (style) => ({ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { badgeStyle: style, text: "LIVE" } }] } });
  const lockup = (id, { style = "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE", base } = {}) => ({
    lockupViewModel: {
      contentImage: { thumbnailViewModel: { overlays: [badge(style)] } },
      metadata: { lockupMetadataViewModel: { image: { decoratedAvatarViewModel: { rendererContext: { commandContext: { onTap: { innertubeCommand: {
        browseEndpoint: { browseId: id, ...(base ? { canonicalBaseUrl: base } : {}) },
      } } } } } } } },
    },
  });
  const item = (l) => ({ richItemRenderer: { content: l } });

  it("グリッド直下と棚の中の配信中だけを拾い、handle も取る", () => {
    const data = { contents: { richGridRenderer: { contents: [
      item(lockup(uc(1), { base: "/@Alpha" })),
      item(lockup(uc(2), { style: "THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT" })),
      { richSectionRenderer: { content: { richShelfRenderer: { contents: [item(lockup(uc(3)))] } } } },
      item({ shortsLockupViewModel: {} }),
    ] } } };
    const r = parse(data);
    assert.deepEqual([...r.ids], [uc(1), uc(3)]);
    assert.deepEqual([...r.handles], ["@alpha"]);
  });

  it("不正な ID は採用せず、予備経路の browseId を使う", () => {
    const bad = lockup("UCshort");
    const fallback = lockup(uc(4));
    fallback.lockupViewModel.metadata = { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { commandRuns: [{ onTap: { innertubeCommand: { browseEndpoint: { browseId: uc(4) } } } }] } }] }] } };
    assert.deepEqual([...parse([bad, fallback]).ids], [uc(4)]);
  });

  it("null・文字列は空の結果", () => {
    assert.deepEqual([...parse(null).ids], []);
    assert.deepEqual([...parse("x").handles], []);
  });

  it("配信中は最大 500 件", () => {
    const many = Array.from({ length: 600 }, (_, i) => lockup(uc(i)));
    assert.equal(parse(many).ids.size, 500);
  });

  it("深すぎる入れ子は走査しない", () => {
    let deep = lockup(uc(1));
    for (let i = 0; i < 60; i++) deep = { a: deep };
    assert.equal(parse(deep).ids.size, 0);
  });
});
