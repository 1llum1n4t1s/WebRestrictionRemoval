"use strict";

/**
 * src/lib/actions.js の YouTube 関連（SearchFixer / PLAYER_CONTROLS / BroadcastClock）の
 * cognitive complexity が高い純粋関数のテスト。
 *
 * 対象: PLAYER_CONTROLS.normalizeSettings / mergeSettings、SearchFixer.isFeedPath /
 * extractHandleFromHref / normalizeChannelHref / extractChannelKeyFromHref / normalizeBlockedChannels /
 * detectTextOrigin / resolveHomeRegion / parseChannelCountry / classifyCountryName、
 * BroadcastClock.extractVideoId / parseLiveBroadcastDetails / formatTimestamp。
 * （その他は cccc 基準以下のため書かない。登録欄の normalizeGuideSubsPayload / planSubsLeftnav は
 *  subs-leftnav-plan.test.js、ゲーム画面拡大の関数は youtube-game-crop.test.js が持つ。）
 *
 * 1 例 1 テスト。入力と期待値はテスト内のリテラル。
 *
 * 実行: `bun test ./test/actions-youtube.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");

const SF = G.SearchFixer;
const BC = G.BroadcastClock;

/** PLAYER_CONTROLS の既定設定（リテラル）。呼び出しごとに新しい値を返す。 */
const defaults = () => ({
  latency: {
    enabled: true, playbackRate: 1.1, showPlaybackRate: false, showLatency: false, showHealth: false,
    showEstimation: false, showCurrent: false, smooth: true, smoothThreshold: 3, smoothAuto: true,
    skip: false, skipThreshold: 300,
  },
  quality: {
    values: ["tiny", "small", "medium", "large", "hd720", "hd1080", "hd1440", "auto", "hd2160"],
    enabled: [true, false, false, true, false, true, false, false, false],
  },
  rate: {
    values: [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 1.75, 3, 4, 5, 6, 8, 10, 12, 16],
    enabled: [false, false, false, true, false, false, true, false, false, false, false, false, false, false, false, false],
  },
  volume: { values: [0, 25, 50, 75, 100], enabled: [false, true, true, true, true], hideSlider: false, hideVolumeIcon: false },
});

/** 既定設定の 1 グループだけを patch で差し替えた期待値を作る。 */
const settingsWith = (group, patch) => {
  const settings = defaults();
  Object.assign(settings[group], patch);
  return settings;
};

describe("PLAYER_CONTROLS.normalizeSettings", () => {
  const norm = (raw) => SF.PLAYER_CONTROLS.normalizeSettings(raw);

  describe("入力が壊れている", () => {
    it("undefined は既定の設定", () => { assert.deepEqual(norm(undefined), defaults()); });
    it("null は既定の設定", () => { assert.deepEqual(norm(null), defaults()); });
    it("空オブジェクトは既定の設定", () => { assert.deepEqual(norm({}), defaults()); });
    it("文字列は既定の設定", () => { assert.deepEqual(norm("x"), defaults()); });
  });

  describe("数値（latency）", () => {
    it("playbackRate: 刻み 0.05 に丸める", () => { assert.deepEqual(norm({ latency: { playbackRate: 1.32 } }), settingsWith("latency", { playbackRate: 1.3 })); });
    it("playbackRate: 刻みに合う値はそのまま", () => { assert.deepEqual(norm({ latency: { playbackRate: 1.35 } }), settingsWith("latency", { playbackRate: 1.35 })); });
    it("playbackRate: 下限 1.05 ちょうど", () => { assert.deepEqual(norm({ latency: { playbackRate: 1.05 } }), settingsWith("latency", { playbackRate: 1.05 })); });
    it("playbackRate: 下限 1.05 を下回ると 1.05", () => { assert.deepEqual(norm({ latency: { playbackRate: 0.5 } }), settingsWith("latency", { playbackRate: 1.05 })); });
    it("playbackRate: 上限 16 ちょうど", () => { assert.deepEqual(norm({ latency: { playbackRate: 16 } }), settingsWith("latency", { playbackRate: 16 })); });
    it("playbackRate: 上限 16 を超えると 16", () => { assert.deepEqual(norm({ latency: { playbackRate: 20 } }), settingsWith("latency", { playbackRate: 16 })); });
    it("playbackRate: 数値でない文字列は既定", () => { assert.deepEqual(norm({ latency: { playbackRate: "x" } }), defaults()); });
    it("playbackRate: 数値の文字列は既定", () => { assert.deepEqual(norm({ latency: { playbackRate: "1.5" } }), defaults()); });
    it("playbackRate: NaN は既定", () => { assert.deepEqual(norm({ latency: { playbackRate: NaN } }), defaults()); });
    it("playbackRate: Infinity は既定", () => { assert.deepEqual(norm({ latency: { playbackRate: Infinity } }), defaults()); });
    it("smoothThreshold: 0.75 はそのまま", () => { assert.deepEqual(norm({ latency: { smoothThreshold: 0.75 } }), settingsWith("latency", { smoothThreshold: 0.75 })); });
    it("smoothThreshold: 下限 0 ちょうど", () => { assert.deepEqual(norm({ latency: { smoothThreshold: 0 } }), settingsWith("latency", { smoothThreshold: 0 })); });
    it("smoothThreshold: 負値は下限 0", () => { assert.deepEqual(norm({ latency: { smoothThreshold: -1 } }), settingsWith("latency", { smoothThreshold: 0 })); });
    it("smoothThreshold: 上限 120 ちょうど", () => { assert.deepEqual(norm({ latency: { smoothThreshold: 120 } }), settingsWith("latency", { smoothThreshold: 120 })); });
    it("smoothThreshold: 上限 120 を超えると 120", () => { assert.deepEqual(norm({ latency: { smoothThreshold: 200 } }), settingsWith("latency", { smoothThreshold: 120 })); });
    it("skipThreshold: 整数に丸める", () => { assert.deepEqual(norm({ latency: { skipThreshold: 42.4 } }), settingsWith("latency", { skipThreshold: 42 })); });
    it("skipThreshold: 下限 1 ちょうど", () => { assert.deepEqual(norm({ latency: { skipThreshold: 1 } }), settingsWith("latency", { skipThreshold: 1 })); });
    it("skipThreshold: 下限 1 を下回ると 1", () => { assert.deepEqual(norm({ latency: { skipThreshold: 0 } }), settingsWith("latency", { skipThreshold: 1 })); });
    it("skipThreshold: 上限 999999 ちょうど", () => { assert.deepEqual(norm({ latency: { skipThreshold: 999999 } }), settingsWith("latency", { skipThreshold: 999999 })); });
    it("skipThreshold: 上限 999999 を超えると 999999", () => { assert.deepEqual(norm({ latency: { skipThreshold: 10000000 } }), settingsWith("latency", { skipThreshold: 999999 })); });
  });

  describe("真偽値", () => {
    it("latency.enabled: false を保つ", () => { assert.deepEqual(norm({ latency: { enabled: false } }), settingsWith("latency", { enabled: false })); });
    it("latency.enabled: 真偽値でなければ既定", () => { assert.deepEqual(norm({ latency: { enabled: "no" } }), defaults()); });
    it("volume.hideSlider: true を保つ", () => { assert.deepEqual(norm({ volume: { hideSlider: true } }), settingsWith("volume", { hideSlider: true })); });
  });

  describe("配列（enabled / values）", () => {
    it("enabled: 真偽値の要素だけ採り、他は既定", () => {
      assert.deepEqual(norm({ rate: { enabled: [true, "x"] } }), settingsWith("rate", {
        enabled: [true, false, false, true, false, false, true, false, false, false, false, false, false, false, false, false],
      }));
    });
    it("enabled: 配列でなければ既定", () => { assert.deepEqual(norm({ rate: { enabled: 5 } }), defaults()); });
    it("quality.values: 既知の値だけ採り、他は既定", () => {
      assert.deepEqual(norm({ quality: { values: ["hd720", "bogus"] } }), settingsWith("quality", {
        values: ["hd720", "small", "medium", "large", "hd720", "hd1080", "hd1440", "auto", "hd2160"],
      }));
    });
    it("rate.values: 刻み 0.05 に丸める", () => {
      assert.deepEqual(norm({ rate: { values: [1.32] } }), settingsWith("rate", {
        values: [1.3, 0.5, 0.75, 1, 1.25, 1.5, 2, 1.75, 3, 4, 5, 6, 8, 10, 12, 16],
      }));
    });
    it("rate.values: 下限 0.1 に揃える", () => {
      assert.deepEqual(norm({ rate: { values: [0.01] } }), settingsWith("rate", {
        values: [0.1, 0.5, 0.75, 1, 1.25, 1.5, 2, 1.75, 3, 4, 5, 6, 8, 10, 12, 16],
      }));
    });
    it("rate.values: 上限 16 に揃える", () => {
      assert.deepEqual(norm({ rate: { values: [17] } }), settingsWith("rate", {
        values: [16, 0.5, 0.75, 1, 1.25, 1.5, 2, 1.75, 3, 4, 5, 6, 8, 10, 12, 16],
      }));
    });
    it("volume.values: 整数に丸める", () => { assert.deepEqual(norm({ volume: { values: [42.6] } }), settingsWith("volume", { values: [43, 25, 50, 75, 100] })); });
    it("volume.values: 上限 100 に揃える", () => { assert.deepEqual(norm({ volume: { values: [150] } }), settingsWith("volume", { values: [100, 25, 50, 75, 100] })); });
    it("volume.values: 負値は下限 0", () => { assert.deepEqual(norm({ volume: { values: [-5] } }), settingsWith("volume", { values: [0, 25, 50, 75, 100] })); });
    it("volume.values: 不足した要素は既定で補う", () => { assert.deepEqual(norm({ volume: { values: [42] } }), settingsWith("volume", { values: [42, 25, 50, 75, 100] })); });
  });
});

describe("PLAYER_CONTROLS.mergeSettings", () => {
  const merge = (current, patch) => SF.PLAYER_CONTROLS.mergeSettings(current, patch);

  it("スカラーの変更を重ねる", () => { assert.deepEqual(merge({}, { latency: { playbackRate: 1.5 } }), settingsWith("latency", { playbackRate: 1.5 })); });
  it("現在値のうち patch が触れないキーを保つ", () => {
    assert.deepEqual(merge({ latency: { skip: true } }, { latency: { smooth: false } }), settingsWith("latency", { skip: true, smooth: false }));
  });
  it("配列は添字ごとに重ねる", () => {
    assert.deepEqual(merge({}, { rate: { enabled: { 0: true } } }), settingsWith("rate", {
      enabled: [true, false, false, true, false, false, true, false, false, false, false, false, false, false, false, false],
    }));
  });
  it("配列の範囲外の添字は無視する", () => { assert.deepEqual(merge({}, { rate: { enabled: { 99: true } } }), defaults()); });
  it("配列の添字でないキーは無視する", () => { assert.deepEqual(merge({}, { rate: { enabled: { abc: true } } }), defaults()); });
  it("配列キーに null を渡しても変えない", () => { assert.deepEqual(merge({}, { rate: { enabled: null } }), defaults()); });
  it("未知のキーは無視する", () => { assert.deepEqual(merge({}, { latency: { bogus: 1 } }), defaults()); });
  it("未知のグループは無視する", () => { assert.deepEqual(merge({}, { bogus: { a: 1 } }), defaults()); });
  it("重ねた値も正規化する", () => { assert.deepEqual(merge({}, { latency: { playbackRate: "x" } }), defaults()); });
  it("patch が null なら現在値の正規化だけ", () => { assert.deepEqual(merge({ latency: { skip: true } }, null), settingsWith("latency", { skip: true })); });
  it("入力を変更しない", () => {
    const current = { latency: { skip: true } };
    merge(current, { latency: { skip: false } });
    assert.deepEqual(current, { latency: { skip: true } });
  });
});

describe("SearchFixer.isFeedPath", () => {
  const isFeed = (path) => SF.isFeedPath(path);

  describe("feed", () => {
    it("ホーム", () => { assert.equal(isFeed("/"), true); });
    it("空文字", () => { assert.equal(isFeed(""), true); });
    it("登録チャンネル", () => { assert.equal(isFeed("/feed/subscriptions"), true); });
    it("急上昇", () => { assert.equal(isFeed("/feed/trending"), true); });
    it("探索", () => { assert.equal(isFeed("/feed/explore"), true); });
    it("履歴", () => { assert.equal(isFeed("/feed/history"), true); });
    it("ライブラリ", () => { assert.equal(isFeed("/feed/library"), true); });
    it("クエリ付き（前方一致）", () => { assert.equal(isFeed("/feed/subscriptions?u=1"), true); });
  });

  describe("feed でない", () => {
    it("検索結果", () => { assert.equal(isFeed("/results"), false); });
    it("視聴ページ", () => { assert.equal(isFeed("/watch"), false); });
    it("Shorts", () => { assert.equal(isFeed("/shorts/abc"), false); });
    it("チャンネル", () => { assert.equal(isFeed("/@channel"), false); });
    it("未知の feed", () => { assert.equal(isFeed("/feed/channels"), false); });
    it("undefined", () => { assert.equal(isFeed(undefined), false); });
    it("null", () => { assert.equal(isFeed(null), false); });
    it("数値", () => { assert.equal(isFeed(123), false); });
  });
});

describe("SearchFixer.extractHandleFromHref", () => {
  const extract = (href) => SF.extractHandleFromHref(href);

  describe("ハンドルを取り出す", () => {
    it("ASCII", () => { assert.equal(extract("/@shachikuolrisa"), "@shachikuolrisa"); });
    it("サブパス付き", () => { assert.equal(extract("/@nagumorui/featured"), "@nagumorui"); });
    it("クエリ付き", () => { assert.equal(extract("/@Im10cm?si=xxx"), "@Im10cm"); });
    it("アンカー付き", () => { assert.equal(extract("/@HoriKChannel#anchor"), "@HoriKChannel"); });
    it("日本語（生の Unicode）", () => { assert.equal(extract("/@むめいの有名になりたい"), "@むめいの有名になりたい"); });
    it("日本語（URL エンコード）", () => { assert.equal(extract("/@%E3%81%82%E3%82%86%E3%82%80%E3%81%95%E3%82%93%E3%81%BD"), "@あゆむさんぽ"); });
    it("ASCII と日本語の混在（URL エンコード）", () => { assert.equal(extract("/@Ailas%E8%B6%B3%E8%84%9A%E3%81%AE%E4%B8%96%E7%95%8C"), "@Ailas足脚の世界"); });
    it("韓国語", () => { assert.equal(extract("/@한국어"), "@한국어"); });
    it("中国語", () => { assert.equal(extract("/@中文ch"), "@中文ch"); });
    it("ドットとハイフンとアンダースコア", () => { assert.equal(extract("/@a.b-c_d"), "@a.b-c_d"); });
    it("60 文字のハンドル", () => { assert.equal(extract(`/@${"a".repeat(60)}`), `@${"a".repeat(60)}`); });
  });

  describe("null を返す", () => {
    it("null", () => { assert.equal(extract(null), null); });
    it("undefined", () => { assert.equal(extract(undefined), null); });
    it("空文字", () => { assert.equal(extract(""), null); });
    it("チャンネル ID の URL", () => { assert.equal(extract("/channel/UCxxxxx"), null); });
    it("動画の URL", () => { assert.equal(extract("/watch?v=abc"), null); });
    it("61 文字のハンドル", () => { assert.equal(extract(`/@${"a".repeat(61)}`), null); });
    it("不正な % シーケンス（素の href で再試行しても終端に合わない）", () => { assert.equal(extract("/@bad%ZZ%fail"), null); });
    it("@ だけでハンドルが空", () => { assert.equal(extract("/@"), null); });
    it("ハンドルに使えない文字（!）を含む", () => { assert.equal(extract("/@a!b"), null); });
    it("デコードすると空白を含む", () => { assert.equal(extract("/@a%20b"), null); });
    it("文字列でない値", () => { assert.equal(extract(5), null); });
    it("@ を含まない文字列", () => { assert.equal(extract("example"), null); });
  });

  describe("境界と形の追加", () => {
    it("1 文字のハンドル", () => { assert.equal(extract("/@a"), "@a"); });
    it("絶対 URL", () => { assert.equal(extract("https://www.youtube.com/@Foo/videos"), "@Foo"); });
    it("不正な % シーケンスでも後ろの区切りで終端できれば素の href から取る", () => { assert.equal(extract("/@abc/%ZZ"), "@abc"); });
    it("%40 でエンコードされた @", () => { assert.equal(extract("/%40abc"), "@abc"); });
  });
});

describe("SearchFixer.normalizeChannelHref", () => {
  const normalize = (href) => SF.normalizeChannelHref(href);

  describe("チャンネルの相対パスにそろえる", () => {
    it("ハンドルの相対パス", () => { assert.equal(normalize("/@example"), "/@example"); });
    it("ハンドルの絶対 URL（クエリ付き）", () => { assert.equal(normalize("https://www.youtube.com/@example/videos?view=0"), "/@example/videos?view=0"); });
    it("fragment も残す", () => { assert.equal(normalize("/@example?a=1#b"), "/@example?a=1#b"); });
    it("チャンネル ID", () => { assert.equal(normalize("/channel/UCabcdefghijk"), "/channel/UCabcdefghijk"); });
    it("チャンネル ID のサブパス", () => { assert.equal(normalize("/channel/UCabcdefghijk/videos"), "/channel/UCabcdefghijk/videos"); });
  });

  describe("/ に落とす", () => {
    it("別オリジンの絶対 URL", () => { assert.equal(normalize("https://evil.example/@example"), "/"); });
    it("プロトコル相対の別オリジン", () => { assert.equal(normalize("//evil.example/@example"), "/"); });
    it("YouTube の別ホスト", () => { assert.equal(normalize("https://m.youtube.com/@example"), "/"); });
    it("javascript: URL", () => { assert.equal(normalize("javascript:alert(1)"), "/"); });
    it("動画の URL", () => { assert.equal(normalize("/watch?v=dQw4w9WgXcQ"), "/"); });
    it("ハンドルが空", () => { assert.equal(normalize("/@"), "/"); });
    it("チャンネル ID が短い", () => { assert.equal(normalize("/channel/UCshort"), "/"); });
    it("空文字", () => { assert.equal(normalize(""), "/"); });
    it("null", () => { assert.equal(normalize(null), "/"); });
    it("文字列でない値", () => { assert.equal(normalize(5), "/"); });
  });
});

describe("SearchFixer.extractChannelKeyFromHref", () => {
  const extract = (href) => SF.extractChannelKeyFromHref(href);

  describe("キーを取り出す", () => {
    it("ハンドルは小文字にする", () => { assert.equal(extract("/@SomeChannel"), "@somechannel"); });
    it("ハンドルのサブパス", () => { assert.equal(extract("/@ABC/videos"), "@abc"); });
    it("Unicode ハンドル（%40 エンコード）", () => { assert.equal(extract("/%40%E3%82%80%E3%82%81%E3%81%84"), "@むめい"); });
    it("チャンネル ID は大文字小文字を保つ", () => { assert.equal(extract("/channel/UCAbCdEfGhIjKlMnOpQrStUv"), "UCAbCdEfGhIjKlMnOpQrStUv"); });
    it("チャンネル ID のサブパス", () => { assert.equal(extract("/channel/UCAbCdEfGhIjKlMnOpQrStUv/videos?x=1"), "UCAbCdEfGhIjKlMnOpQrStUv"); });
    it("チャンネル ID の最短（UC + 10 文字）", () => { assert.equal(extract("/channel/UC0123456789"), "UC0123456789"); });
    it("チャンネル ID の最長（UC + 64 文字）", () => { assert.equal(extract(`/channel/UC${"a".repeat(64)}`), `UC${"a".repeat(64)}`); });
    it("ハンドルがチャンネル ID より優先", () => { assert.equal(extract("/@A/channel/UC0123456789"), "@a"); });
    it("チャンネル ID の後ろが fragment", () => { assert.equal(extract("/channel/UC0123456789#x"), "UC0123456789"); });
    it("チャンネル ID に - と _ を含む", () => { assert.equal(extract("/channel/UC-_abcdefghij"), "UC-_abcdefghij"); });
    it("チャンネル ID の絶対 URL", () => { assert.equal(extract("https://www.youtube.com/channel/UC0123456789/videos"), "UC0123456789"); });
  });

  describe("null を返す", () => {
    it("動画の URL", () => { assert.equal(extract("/watch?v=abc"), null); });
    it("チャンネル ID が短い（UC + 9 文字）", () => { assert.equal(extract("/channel/UC012345678"), null); });
    it("チャンネル ID が長すぎる（UC + 65 文字）", () => { assert.equal(extract(`/channel/UC${"a".repeat(65)}`), null); });
    it("チャンネル ID の後ろに区切り以外の文字が続く", () => { assert.equal(extract("/channel/UC0123456789!"), null); });
    it("小文字の uc で始まる ID", () => { assert.equal(extract("/channel/uc0123456789"), null); });
    it("/channel/ だけ", () => { assert.equal(extract("/channel/"), null); });
    it("文字列でない値", () => { assert.equal(extract(5), null); });
    it("/user/ のパス", () => { assert.equal(extract("/user/foo"), null); });
    it("UC で始まらない ID", () => { assert.equal(extract("/channel/XX1234567890"), null); });
    it("null", () => { assert.equal(extract(null), null); });
    it("空文字", () => { assert.equal(extract(""), null); });
  });
});

describe("SearchFixer.normalizeBlockedChannels", () => {
  const norm = (value) => SF.normalizeBlockedChannels(value);

  describe("配列でない値は空", () => {
    it("null", () => { assert.deepEqual(norm(null), []); });
    it("文字列", () => { assert.deepEqual(norm("x"), []); });
    it("オブジェクト", () => { assert.deepEqual(norm({ key: "@a" }), []); });
    it("undefined", () => { assert.deepEqual(norm(undefined), []); });
  });

  describe("項目の整形", () => {
    it("ハンドルは小文字にし、名前を保つ", () => { assert.deepEqual(norm([{ key: "@Abc", name: "Abc Channel" }]), [{ key: "@abc", name: "Abc Channel" }]); });
    it("チャンネル ID は大文字小文字を保つ", () => { assert.deepEqual(norm([{ key: "UCAbCdEfGhIjKl", name: "n" }]), [{ key: "UCAbCdEfGhIjKl", name: "n" }]); });
    it("key の前後の空白を除く", () => { assert.deepEqual(norm([{ key: " @Abc ", name: "n" }]), [{ key: "@abc", name: "n" }]); });
    it("名前が空文字なら key で代用", () => { assert.deepEqual(norm([{ key: "UCAbCdEfGhIjKl", name: "" }]), [{ key: "UCAbCdEfGhIjKl", name: "UCAbCdEfGhIjKl" }]); });
    it("名前が空白だけなら key で代用", () => { assert.deepEqual(norm([{ key: "@a", name: "   " }]), [{ key: "@a", name: "@a" }]); });
    it("名前が文字列でなければ key で代用", () => { assert.deepEqual(norm([{ key: "@a", name: 5 }]), [{ key: "@a", name: "@a" }]); });
    it("名前の前後の空白を除く", () => { assert.deepEqual(norm([{ key: "@a", name: "  n  " }]), [{ key: "@a", name: "n" }]); });
  });

  describe("長さの境界", () => {
    it("名前は 99 文字までそのまま", () => { assert.deepEqual(norm([{ key: "@a", name: "n".repeat(99) }]), [{ key: "@a", name: "n".repeat(99) }]); });
    it("名前は 100 文字までそのまま", () => { assert.deepEqual(norm([{ key: "@a", name: "n".repeat(100) }]), [{ key: "@a", name: "n".repeat(100) }]); });
    it("名前は 101 文字なら 100 文字に切り詰める", () => { assert.deepEqual(norm([{ key: "@a", name: "n".repeat(101) }]), [{ key: "@a", name: "n".repeat(100) }]); });
    it("名前は 200 文字なら 100 文字に切り詰める", () => { assert.deepEqual(norm([{ key: "@a", name: "n".repeat(200) }]), [{ key: "@a", name: "n".repeat(100) }]); });
    it("key は 128 文字までそのまま", () => {
      assert.deepEqual(norm([{ key: "@" + "k".repeat(127), name: "n" }]), [{ key: "@" + "k".repeat(127), name: "n" }]);
    });
    it("key が 129 文字なら捨てる", () => { assert.deepEqual(norm([{ key: "@" + "k".repeat(128), name: "n" }]), []); });
  });

  describe("重複", () => {
    it("ハンドルの重複（大文字小文字違い）は先勝ち", () => {
      assert.deepEqual(norm([{ key: "@abc", name: "first" }, { key: "@ABC", name: "second" }]), [{ key: "@abc", name: "first" }]);
    });
    it("チャンネル ID は大文字小文字違いを別物として残す", () => {
      assert.deepEqual(norm([{ key: "UCaaaaaaaaaa", name: "a" }, { key: "UCAAAAAAAAAA", name: "b" }]), [{ key: "UCaaaaaaaaaa", name: "a" }, { key: "UCAAAAAAAAAA", name: "b" }]);
    });
  });

  describe("壊れた項目は捨てる", () => {
    it("key が空文字", () => { assert.deepEqual(norm([{ key: "", name: "empty" }]), []); });
    it("key が空白だけ", () => { assert.deepEqual(norm([{ key: "  ", name: "blank" }]), []); });
    it("key が文字列でない", () => { assert.deepEqual(norm([{ key: 123, name: "not string" }]), []); });
    it("key が無い", () => { assert.deepEqual(norm([{ name: "no key" }]), []); });
    it("null", () => { assert.deepEqual(norm([null]), []); });
    it("文字列", () => { assert.deepEqual(norm(["garbage"]), []); });
  });

  describe("件数の上限", () => {
    const entries = (count) => Array.from({ length: count }, (_, i) => ({ key: `@ch${i}`, name: `ch${i}` }));
    it("499 件はそのまま", () => { assert.deepEqual(norm(entries(499)), entries(499)); });
    it("500 件はそのまま", () => { assert.deepEqual(norm(entries(500)), entries(500)); });
    it("501 件は 500 件で打ち切る", () => { assert.deepEqual(norm(entries(501)), entries(500)); });
    it("空配列は空", () => { assert.deepEqual(norm([]), []); });
  });
});

describe("SearchFixer.detectTextOrigin", () => {
  const origin = (text, lang) => SF.detectTextOrigin(text, lang);

  describe("home", () => {
    it("ja: 平仮名を含む", () => { assert.equal(origin("ゆっくり実況プレイ", "ja"), "home"); });
    it("ja: 片仮名を含む", () => { assert.equal(origin("カタカナタイトル", "ja"), "home"); });
    it("ja: 地域付きの言語タグ", () => { assert.equal(origin("週刊ニュース 第3回", "ja-JP"), "home"); });
    it("ja: 大文字の言語タグ", () => { assert.equal(origin("ゆっくり実況", "JA"), "home"); });
    it("ja: 平仮名とハングルが混在（自国固有があれば home）", () => { assert.equal(origin("ゆっくり 한국어", "ja"), "home"); });
    it("ko: ハングル", () => { assert.equal(origin("한국어 방송", "ko"), "home"); });
    it("ko: 仮名とハングルが混在（自国固有があれば home）", () => { assert.equal(origin("ゆっくり 한국어", "ko"), "home"); });
    it("th: タイ文字", () => { assert.equal(origin("สวัสดี", "th"), "home"); });
    it("ru: キリル文字", () => { assert.equal(origin("Привет мир", "ru"), "home"); });
    it("uk: キリル文字", () => { assert.equal(origin("Привіт", "uk"), "home"); });
    it("ar: アラビア文字", () => { assert.equal(origin("العربية", "ar"), "home"); });
    it("he: ヘブライ文字", () => { assert.equal(origin("שלום", "he"), "home"); });
    it("hi: デーヴァナーガリー", () => { assert.equal(origin("नमस्ते", "hi"), "home"); });
    it("el: ギリシャ文字", () => { assert.equal(origin("Γειά σου", "el"), "home"); });
  });

  describe("foreign", () => {
    it("ja: ハングル", () => { assert.equal(origin("한국어 방송", "ja"), "foreign"); });
    it("ja: キリル文字", () => { assert.equal(origin("Привет мир", "ja"), "foreign"); });
    it("ja: アラビア文字", () => { assert.equal(origin("العربية", "ja"), "foreign"); });
    it("ja: タイ文字", () => { assert.equal(origin("สวัสดี", "ja"), "foreign"); });
    it("ja: ヘブライ文字", () => { assert.equal(origin("שלום", "ja"), "foreign"); });
    it("ja: デーヴァナーガリー", () => { assert.equal(origin("नमस्ते", "ja"), "foreign"); });
    it("ja: ギリシャ文字", () => { assert.equal(origin("Γειά σου", "ja"), "foreign"); });
    it("ko: 仮名", () => { assert.equal(origin("ゆっくり実況", "ko"), "foreign"); });
    it("en: 非ラテン文字（固有スクリプトが無い言語圏）", () => { assert.equal(origin("ゆっくり実況", "en"), "foreign"); });
    it("未知の言語タグでも非ラテン文字は foreign", () => { assert.equal(origin("한국어", "xx"), "foreign"); });
  });

  describe("unknown", () => {
    it("ja: ラテン文字だけ", () => { assert.equal(origin("Lofi hip hop radio", "ja"), "unknown"); });
    it("ja: 漢字だけ", () => { assert.equal(origin("最新科学解説", "ja"), "unknown"); });
    it("ja: 数字と記号だけ", () => { assert.equal(origin("2026 / 07 - 26", "ja"), "unknown"); });
    it("en: ラテン文字だけ", () => { assert.equal(origin("Breaking news tonight", "en"), "unknown"); });
    it("空文字", () => { assert.equal(origin("", "ja"), "unknown"); });
    it("空白だけ", () => { assert.equal(origin("   ", "ja"), "unknown"); });
    it("null の本文", () => { assert.equal(origin(null, "ja"), "unknown"); });
    it("null の言語", () => { assert.equal(origin("あいうえお", null), "unknown"); });
    it("undefined の言語", () => { assert.equal(origin("あいうえお", undefined), "unknown"); });
    it("空文字の言語", () => { assert.equal(origin("あいうえお", ""), "unknown"); });
  });
});

describe("SearchFixer.resolveHomeRegion", () => {
  const region = (languages) => SF.resolveHomeRegion(languages);

  it("地域付きの言語タグが先頭", () => { assert.equal(region(["ja-JP", "ja", "en-US"]), "JP"); });
  it("地域付きの言語タグは後ろにあっても優先", () => { assert.equal(region(["ja", "en-US"]), "US"); });
  it("script サブタグ入りの地域", () => { assert.equal(region(["zh-Hant-TW"]), "TW"); });
  it("小文字の地域は大文字にする", () => { assert.equal(region(["en-gb"]), "GB"); });
  it("地域が無ければ言語から推定（ja）", () => { assert.equal(region(["ja"]), "JP"); });
  it("地域が無ければ言語から推定（en）", () => { assert.equal(region(["en"]), "US"); });
  it("地域が無ければ言語から推定（pt）", () => { assert.equal(region(["pt"]), "BR"); });
  it("形式に合わない拡張付きのタグは言語から推定", () => { assert.equal(region(["ja-JP-x"]), "JP"); });
  it("未知の言語の後ろに既知の言語", () => { assert.equal(region(["xx", "de"]), "DE"); });
  it("空文字と文字列でない要素は読み飛ばす", () => { assert.equal(region(["", 5, "ja"]), "JP"); });
  it("未知の言語だけ", () => { assert.equal(region(["xx"]), null); });
  it("空配列", () => { assert.equal(region([]), null); });
  it("null", () => { assert.equal(region(null), null); });
  it("配列でない文字列", () => { assert.equal(region("ja-JP"), null); });
});

describe("SearchFixer.parseChannelCountry", () => {
  const parse = (html) => SF.parseChannelCountry(html);
  const about = (body) => `{"aboutChannelViewModel":{${body}}}`;

  describe("国名を取り出す", () => {
    it("国名を取り出す", () => { assert.equal(parse(about('"descriptionLabel":{},"country":"アメリカ合衆国"')), "アメリカ合衆国"); });
    it("国名のみ", () => { assert.equal(parse(about('"country":"ドイツ"')), "ドイツ"); });
    it("JSON のエスケープを解く", () => { assert.equal(parse(about('"country":"C\\u00f4te d\\u2019Ivoire"')), "Côte d’Ivoire"); });
    it("エスケープされた引用符", () => { assert.equal(parse(about('"country":"A\\"B"')), 'A"B'); });
    it("前後の空白を除く", () => { assert.equal(parse(about('"country":" ドイツ "')), "ドイツ"); });
    it("壊れたエスケープは素の文字列", () => { assert.equal(parse(about('"country":"bad\\q"')), "bad\\q"); });
    it("about より前にある視聴者側の country は無視", () => {
      assert.equal(parse(`{"ytcfg":{"country":"JP"}}${about('"country":"アメリカ合衆国"')}`), "アメリカ合衆国");
    });
    it("国名が 119 文字", () => { assert.equal(parse(about(`"country":"${"a".repeat(119)}"`)), "a".repeat(119)); });
    it("国名が 120 文字ちょうど", () => { assert.equal(parse(about(`"country":"${"a".repeat(120)}"`)), "a".repeat(120)); });
  });

  describe("null を返す", () => {
    it("国名が空文字", () => { assert.equal(parse(about('"country":""')), null); });
    it("国名が空白だけ", () => { assert.equal(parse(about('"country":"  "')), null); });
    it("国名が 121 文字", () => { assert.equal(parse(about(`"country":"${"a".repeat(121)}"`)), null); });
    it("別キー countryCode", () => { assert.equal(parse(about('"countryCode":"JP"')), null); });
    it("aboutChannelViewModel が無い", () => { assert.equal(parse('"country":"アメリカ合衆国"'), null); });
    it("country が無い HTML", () => { assert.equal(parse("国を公開していないチャンネルの HTML"), null); });
    it("空文字", () => { assert.equal(parse(""), null); });
    it("null", () => { assert.equal(parse(null), null); });
    it("文字列でない値", () => { assert.equal(parse(5), null); });
  });
});

describe("SearchFixer.classifyCountryName", () => {
  const classify = (name, home, known) => SF.classifyCountryName(name, home, known);
  const homeSet = () => new Set(["jp", "日本", "japan"]);
  const knownSet = () => new Set(["日本", "japan", "アメリカ合衆国", "united states", "ドイツ", "germany"]);

  it("自国名", () => { assert.equal(classify("日本", homeSet(), knownSet()), "home"); });
  it("大文字小文字を無視", () => { assert.equal(classify("Japan", homeSet(), knownSet()), "home"); });
  it("前後の空白を無視", () => { assert.equal(classify(" 日本 ", homeSet(), knownSet()), "home"); });
  it("既知の外国名", () => { assert.equal(classify("アメリカ合衆国", homeSet(), knownSet()), "foreign"); });
  it("既知の外国名（英語）", () => { assert.equal(classify("Germany", homeSet(), knownSet()), "foreign"); });
  it("既知集合に無い国名は unknown", () => {
    assert.equal(classify("アメリカ合衆国", new Set(["us"]), new Set(["united states", "japan"])), "unknown");
  });
  it("第三言語の表記は unknown", () => { assert.equal(classify("Estados Unidos", homeSet(), knownSet()), "unknown"); });
  it("自国集合が Set でなくても既知なら foreign", () => { assert.equal(classify("ドイツ", null, knownSet()), "foreign"); });
  it("既知集合が Set でなければ unknown", () => { assert.equal(classify("ドイツ", homeSet(), null), "unknown"); });
  it("自国集合にあれば既知集合が無くても home", () => { assert.equal(classify("日本", homeSet(), null), "home"); });
  it("空文字", () => { assert.equal(classify("", homeSet(), knownSet()), "unknown"); });
  it("空白だけ", () => { assert.equal(classify("   ", homeSet(), knownSet()), "unknown"); });
  it("null", () => { assert.equal(classify(null, homeSet(), knownSet()), "unknown"); });
  it("文字列でない値", () => { assert.equal(classify(5, homeSet(), knownSet()), "unknown"); });
});

describe("BroadcastClock.extractVideoId", () => {
  const extract = (input) => BC.extractVideoId(input);

  describe("動画 ID を取り出す", () => {
    it("?v= だけ", () => { assert.equal(extract("?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ"); });
    it("後続パラメータ付き", () => { assert.equal(extract("?v=dQw4w9WgXcQ&t=10s"), "dQw4w9WgXcQ"); });
    it("v が先頭でない", () => { assert.equal(extract("/watch?list=PLxx&v=dQw4w9WgXcQ"), "dQw4w9WgXcQ"); });
    it("fragment 付き", () => { assert.equal(extract("?v=dQw4w9WgXcQ#t"), "dQw4w9WgXcQ"); });
    it("/live/ の直アクセス", () => { assert.equal(extract("/live/dQw4w9WgXcQ"), "dQw4w9WgXcQ"); });
    it("/live/ にクエリ付き", () => { assert.equal(extract("/live/dQw4w9WgXcQ?feature=share"), "dQw4w9WgXcQ"); });
    it("/live/ に fragment 付き", () => { assert.equal(extract("/live/dQw4w9WgXcQ#x"), "dQw4w9WgXcQ"); });
    it("完全 URL", () => { assert.equal(extract("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ"); });
    it("/live/ の後ろが /", () => { assert.equal(extract("/live/dQw4w9WgXcQ/chat"), "dQw4w9WgXcQ"); });
    it("/live/ の後ろが &", () => { assert.equal(extract("/live/dQw4w9WgXcQ&x=1"), "dQw4w9WgXcQ"); });
    it("/live/ の完全 URL", () => { assert.equal(extract("https://www.youtube.com/live/dQw4w9WgXcQ"), "dQw4w9WgXcQ"); });
    it("& の直後の v=", () => { assert.equal(extract("?a=1&v=dQw4w9WgXcQ"), "dQw4w9WgXcQ"); });
    it("ID に - と _ を含む", () => { assert.equal(extract("?v=a-b_c-d_e-f"), "a-b_c-d_e-f"); });
    it("/live/ と v= が両方あれば /live/ を優先", () => { assert.equal(extract("/live/aaaaaaaaaaa?v=bbbbbbbbbbb"), "aaaaaaaaaaa"); });
  });

  describe("null を返す", () => {
    it("動画 ID が無い", () => { assert.equal(extract("/results?search_query=foo"), null); });
    it("11 文字未満", () => { assert.equal(extract("?v=short"), null); });
    it("12 文字以上（?v=）", () => { assert.equal(extract("?v=dQw4w9WgXcQx"), null); });
    it("12 文字以上（/live/）", () => { assert.equal(extract("/live/dQw4w9WgXcQx"), null); });
    it("v= の前が ? か & でない", () => { assert.equal(extract("?xv=dQw4w9WgXcQ"), null); });
    it("?v= の ID の後ろが / だと終端にならない", () => { assert.equal(extract("?v=dQw4w9WgXcQ/x"), null); });
    it("/live/ の ID が 10 文字", () => { assert.equal(extract("/live/dQw4w9WgXc"), null); });
    it("空文字", () => { assert.equal(extract(""), null); });
    it("null", () => { assert.equal(extract(null), null); });
    it("undefined", () => { assert.equal(extract(undefined), null); });
    it("文字列でない値", () => { assert.equal(extract(5), null); });
  });
});

describe("BroadcastClock.parseLiveBroadcastDetails", () => {
  const parse = (html) => BC.parseLiveBroadcastDetails(html);
  // 2024-01-05T09:00:00+09:00 = 2024-01-05T00:00:00Z、2024-01-05T11:00:00+09:00 = 2024-01-05T02:00:00Z
  const START_MS = 1704412800000;
  const END_MS = 1704420000000;

  it("アーカイブ（配信終了済み）", () => {
    const html = 'x{"liveBroadcastDetails":{"isLiveNow":false,"startTimestamp":"2024-01-05T09:00:00+09:00","endTimestamp":"2024-01-05T11:00:00+09:00"}}y';
    assert.deepEqual(parse(html), { startMs: START_MS, endMs: END_MS, isLiveNow: false });
  });

  it("配信中（endTimestamp なし）", () => {
    const html = '{"liveBroadcastDetails":{"isLiveNow":true,"startTimestamp":"2024-01-05T09:00:00+09:00"}}';
    assert.deepEqual(parse(html), { startMs: START_MS, endMs: null, isLiveNow: true });
  });

  it("キーと値の間に空白があっても読む", () => {
    const html = '{"liveBroadcastDetails" : {"isLiveNow" : true, "startTimestamp" : "2024-01-05T09:00:00+09:00"}}';
    assert.deepEqual(parse(html), { startMs: START_MS, endMs: null, isLiveNow: true });
  });

  it("endTimestamp が日時として読めなければ endMs は null", () => {
    const html = '{"liveBroadcastDetails":{"startTimestamp":"2024-01-05T09:00:00+09:00","endTimestamp":"garbage"}}';
    assert.deepEqual(parse(html), { startMs: START_MS, endMs: null, isLiveNow: false });
  });

  describe("null を返す", () => {
    it("liveBroadcastDetails が無い通常動画", () => { assert.equal(parse('{"videoDetails":{"videoId":"abc"}}'), null); });
    it("startTimestamp が無い", () => { assert.equal(parse('{"liveBroadcastDetails":{"isLiveNow":false}}'), null); });
    it("startTimestamp が日時として読めない", () => { assert.equal(parse('{"liveBroadcastDetails":{"startTimestamp":"garbage"}}'), null); });
    it("空文字", () => { assert.equal(parse(""), null); });
    it("null", () => { assert.equal(parse(null), null); });
    it("undefined", () => { assert.equal(parse(undefined), null); });
    it("文字列でない値", () => { assert.equal(parse(5), null); });
  });
});

describe("BroadcastClock.formatTimestamp", () => {
  // Date はローカル時刻で組み、タイムゾーンに依存しないようにする。
  const format = (...parts) => BC.formatTimestamp(new Date(...parts).getTime());

  it("1 桁の月日時分秒はゼロ埋め", () => { assert.equal(format(2024, 0, 5, 9, 3, 7), "2024/01/05　09:03:07"); });
  it("23 時台は 24 時間制", () => { assert.equal(format(2024, 11, 31, 23, 59, 59), "2024/12/31　23:59:59"); });
  it("真夜中", () => { assert.equal(format(2025, 5, 27, 0, 0, 0), "2025/06/27　00:00:00"); });
  it("正午", () => { assert.equal(format(2025, 5, 27, 12, 0, 0), "2025/06/27　12:00:00"); });

  describe("空文字を返す", () => {
    it("NaN", () => { assert.equal(BC.formatTimestamp(NaN), ""); });
    it("Infinity", () => { assert.equal(BC.formatTimestamp(Infinity), ""); });
    it("文字列", () => { assert.equal(BC.formatTimestamp("x"), ""); });
    it("undefined", () => { assert.equal(BC.formatTimestamp(undefined), ""); });
    it("Date の範囲外", () => { assert.equal(BC.formatTimestamp(8.64e15 + 1), ""); });
  });
});
