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
 * 実行: `bun test ./test/actions-youtube.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");

const SF = G.SearchFixer;
const BC = G.BroadcastClock;
const VIDEO = "dQw4w9WgXcQ";

describe("PLAYER_CONTROLS.normalizeSettings", () => {
  const spec = SF.PLAYER_CONTROLS;
  const norm = (raw) => spec.normalizeSettings(raw);

  for (const [name, raw] of [["undefined", undefined], ["null", null], ["空オブジェクト", {}], ["文字列", "x"]]) {
    it(`${name}は既定の設定`, () => {
      assert.deepEqual(norm(raw), spec.DEFAULT_SETTINGS);
    });
  }

  describe("数値（latency）", () => {
    const cases = [
      ["playbackRate: 刻み 0.05 に丸める", { latency: { playbackRate: 1.32 } }, "latency", "playbackRate", 1.3],
      ["playbackRate: 刻みに合う値はそのまま", { latency: { playbackRate: 1.35 } }, "latency", "playbackRate", 1.35],
      ["playbackRate: 下限 1.05 に揃える", { latency: { playbackRate: 0.5 } }, "latency", "playbackRate", 1.05],
      ["playbackRate: 上限 16 に揃える", { latency: { playbackRate: 20 } }, "latency", "playbackRate", 16],
      ["playbackRate: 数値でない文字列は既定", { latency: { playbackRate: "x" } }, "latency", "playbackRate", 1.1],
      ["playbackRate: 数値の文字列は既定", { latency: { playbackRate: "1.5" } }, "latency", "playbackRate", 1.1],
      ["playbackRate: NaN は既定", { latency: { playbackRate: NaN } }, "latency", "playbackRate", 1.1],
      ["playbackRate: Infinity は既定", { latency: { playbackRate: Infinity } }, "latency", "playbackRate", 1.1],
      ["smoothThreshold: 0.75 はそのまま", { latency: { smoothThreshold: 0.75 } }, "latency", "smoothThreshold", 0.75],
      ["smoothThreshold: 負値は下限 0", { latency: { smoothThreshold: -1 } }, "latency", "smoothThreshold", 0],
      ["smoothThreshold: 上限 120 に揃える", { latency: { smoothThreshold: 200 } }, "latency", "smoothThreshold", 120],
      ["skipThreshold: 整数に丸める", { latency: { skipThreshold: 42.4 } }, "latency", "skipThreshold", 42],
      ["skipThreshold: 下限 1 に揃える", { latency: { skipThreshold: 0 } }, "latency", "skipThreshold", 1],
      ["skipThreshold: 上限 999999 に揃える", { latency: { skipThreshold: 10000000 } }, "latency", "skipThreshold", 999999],
    ];
    for (const [name, raw, group, key, expected] of cases) {
      it(name, () => assert.equal(norm(raw)[group][key], expected));
    }
  });

  describe("真偽値", () => {
    it("latency.enabled: false を保つ", () => {
      assert.equal(norm({ latency: { enabled: false } }).latency.enabled, false);
    });

    it("latency.enabled: 真偽値でなければ既定", () => {
      assert.equal(norm({ latency: { enabled: "no" } }).latency.enabled, true);
    });

    it("volume.hideSlider: true を保つ", () => {
      assert.equal(norm({ volume: { hideSlider: true } }).volume.hideSlider, true);
    });
  });

  describe("配列（enabled / values）", () => {
    it("enabled: 真偽値の要素だけ採り、他は既定", () => {
      assert.deepEqual(norm({ rate: { enabled: [true, "x"] } }).rate.enabled.slice(0, 4), [true, false, false, true]);
    });

    it("enabled: 配列でなければ既定", () => {
      assert.deepEqual(norm({ rate: { enabled: 5 } }).rate.enabled, spec.DEFAULT_SETTINGS.rate.enabled);
    });

    it("quality.values: 既知の値だけ採り、他は既定", () => {
      assert.deepEqual(norm({ quality: { values: ["hd720", "bogus"] } }).quality.values.slice(0, 3), ["hd720", "small", "medium"]);
    });

    it("rate.values: 刻み 0.05 に丸める", () => {
      assert.equal(norm({ rate: { values: [1.32] } }).rate.values[0], 1.3);
    });

    it("rate.values: 下限 0.1 に揃える", () => {
      assert.equal(norm({ rate: { values: [0.01] } }).rate.values[0], 0.1);
    });

    it("rate.values: 上限 16 に揃える", () => {
      assert.equal(norm({ rate: { values: [17] } }).rate.values[0], 16);
    });

    it("volume.values: 整数に丸める", () => {
      assert.equal(norm({ volume: { values: [42.6] } }).volume.values[0], 43);
    });

    it("volume.values: 上限 100 に揃える", () => {
      assert.equal(norm({ volume: { values: [150] } }).volume.values[0], 100);
    });

    it("volume.values: 負値は下限 0", () => {
      assert.equal(norm({ volume: { values: [-5] } }).volume.values[0], 0);
    });

    it("volume.values: 不足した要素は既定で補う", () => {
      assert.deepEqual(norm({ volume: { values: [42] } }).volume.values, [42, 25, 50, 75, 100]);
    });
  });
});

describe("PLAYER_CONTROLS.mergeSettings", () => {
  const spec = SF.PLAYER_CONTROLS;

  it("スカラーの変更を重ねる", () => {
    assert.equal(spec.mergeSettings({}, { latency: { playbackRate: 1.5 } }).latency.playbackRate, 1.5);
  });

  it("現在値のうち patch が触れないキーを保つ", () => {
    assert.equal(spec.mergeSettings({ latency: { skip: true } }, { latency: { smooth: false } }).latency.skip, true);
  });

  it("配列は添字ごとに重ねる", () => {
    assert.deepEqual(spec.mergeSettings({}, { rate: { enabled: { 0: true } } }).rate.enabled.slice(0, 4), [true, false, false, true]);
  });

  it("配列の範囲外の添字は無視する", () => {
    assert.deepEqual(spec.mergeSettings({}, { rate: { enabled: { 99: true } } }).rate.enabled, spec.DEFAULT_SETTINGS.rate.enabled);
  });

  it("配列の添字でないキーは無視する", () => {
    assert.deepEqual(spec.mergeSettings({}, { rate: { enabled: { abc: true } } }).rate.enabled, spec.DEFAULT_SETTINGS.rate.enabled);
  });

  it("配列キーに null を渡しても変えない", () => {
    assert.deepEqual(spec.mergeSettings({}, { rate: { enabled: null } }).rate.enabled, spec.DEFAULT_SETTINGS.rate.enabled);
  });

  it("未知のキーは無視する", () => {
    assert.deepEqual(spec.mergeSettings({}, { latency: { bogus: 1 } }), spec.DEFAULT_SETTINGS);
  });

  it("未知のグループは無視する", () => {
    assert.deepEqual(spec.mergeSettings({}, { bogus: { a: 1 } }), spec.DEFAULT_SETTINGS);
  });

  it("重ねた値も正規化する", () => {
    assert.equal(spec.mergeSettings({}, { latency: { playbackRate: "x" } }).latency.playbackRate, 1.1);
  });

  it("patch が null なら現在値の正規化だけ", () => {
    assert.deepEqual(spec.mergeSettings({ latency: { skip: true } }, null).latency.skip, true);
  });

  it("入力を変更しない", () => {
    const current = { latency: { skip: true } };
    spec.mergeSettings(current, { latency: { skip: false } });
    assert.deepEqual(current, { latency: { skip: true } });
  });
});

describe("SearchFixer.isFeedPath", () => {
  const feed = [
    ["ホーム", "/"],
    ["空文字", ""],
    ["登録チャンネル", "/feed/subscriptions"],
    ["急上昇", "/feed/trending"],
    ["探索", "/feed/explore"],
    ["履歴", "/feed/history"],
    ["ライブラリ", "/feed/library"],
    ["クエリ付き（前方一致）", "/feed/subscriptions?u=1"],
  ];
  for (const [name, path] of feed) {
    it(`${name}は true`, () => assert.equal(SF.isFeedPath(path), true));
  }

  const notFeed = [
    ["検索結果", "/results"],
    ["視聴ページ", "/watch"],
    ["Shorts", "/shorts/abc"],
    ["チャンネル", "/@channel"],
    ["未知の feed", "/feed/channels"],
    ["undefined", undefined],
    ["null", null],
    ["数値", 123],
  ];
  for (const [name, path] of notFeed) {
    it(`${name}は false`, () => assert.equal(SF.isFeedPath(path), false));
  }
});

describe("SearchFixer.extractHandleFromHref", () => {
  const handles = [
    ["ASCII", "/@shachikuolrisa", "@shachikuolrisa"],
    ["サブパス付き", "/@nagumorui/featured", "@nagumorui"],
    ["クエリ付き", "/@Im10cm?si=xxx", "@Im10cm"],
    ["アンカー付き", "/@HoriKChannel#anchor", "@HoriKChannel"],
    ["日本語（生の Unicode）", "/@むめいの有名になりたい", "@むめいの有名になりたい"],
    ["日本語（URL エンコード）", "/@%E3%81%82%E3%82%86%E3%82%80%E3%81%95%E3%82%93%E3%81%BD", "@あゆむさんぽ"],
    ["ASCII と日本語の混在（URL エンコード）", "/@Ailas%E8%B6%B3%E8%84%9A%E3%81%AE%E4%B8%96%E7%95%8C", "@Ailas足脚の世界"],
    ["韓国語", "/@한국어", "@한국어"],
    ["中国語", "/@中文ch", "@中文ch"],
    ["ドットとハイフンとアンダースコア", "/@a.b-c_d", "@a.b-c_d"],
    ["60 文字のハンドル", `/@${"a".repeat(60)}`, `@${"a".repeat(60)}`],
  ];
  for (const [name, href, expected] of handles) {
    it(name, () => assert.equal(SF.extractHandleFromHref(href), expected));
  }

  const nulls = [
    ["null", null],
    ["undefined", undefined],
    ["空文字", ""],
    ["チャンネル ID の URL", "/channel/UCxxxxx"],
    ["動画の URL", "/watch?v=abc"],
    ["61 文字のハンドル", `/@${"a".repeat(61)}`],
    ["不正な % シーケンス（素の href で再試行しても終端に合わない）", "/@bad%ZZ%fail"],
  ];
  for (const [name, href] of nulls) {
    it(`${name}は null`, () => assert.equal(SF.extractHandleFromHref(href), null));
  }
});

describe("SearchFixer.normalizeChannelHref", () => {
  const kept = [
    ["ハンドルの相対パス", "/@example", "/@example"],
    ["ハンドルの絶対 URL（クエリ付き）", "https://www.youtube.com/@example/videos?view=0", "/@example/videos?view=0"],
    ["fragment も残す", "/@example?a=1#b", "/@example?a=1#b"],
    ["チャンネル ID", "/channel/UCabcdefghijk", "/channel/UCabcdefghijk"],
    ["チャンネル ID のサブパス", "/channel/UCabcdefghijk/videos", "/channel/UCabcdefghijk/videos"],
  ];
  for (const [name, href, expected] of kept) {
    it(name, () => assert.equal(SF.normalizeChannelHref(href), expected));
  }

  const toRoot = [
    ["別オリジンの絶対 URL", "https://evil.example/@example"],
    ["プロトコル相対の別オリジン", "//evil.example/@example"],
    ["YouTube の別ホスト", "https://m.youtube.com/@example"],
    ["javascript: URL", "javascript:alert(1)"],
    ["動画の URL", "/watch?v=dQw4w9WgXcQ"],
    ["ハンドルが空", "/@"],
    ["チャンネル ID が短い", "/channel/UCshort"],
    ["空文字", ""],
    ["null", null],
    ["文字列でない値", 5],
  ];
  for (const [name, href] of toRoot) {
    it(`${name}は /`, () => assert.equal(SF.normalizeChannelHref(href), "/"));
  }
});

describe("SearchFixer.extractChannelKeyFromHref", () => {
  const keys = [
    ["ハンドルは小文字にする", "/@SomeChannel", "@somechannel"],
    ["ハンドルのサブパス", "/@ABC/videos", "@abc"],
    ["Unicode ハンドル（%40 エンコード）", "/%40%E3%82%80%E3%82%81%E3%81%84", "@むめい"],
    ["チャンネル ID は大文字小文字を保つ", "/channel/UCAbCdEfGhIjKlMnOpQrStUv", "UCAbCdEfGhIjKlMnOpQrStUv"],
    ["チャンネル ID のサブパス", "/channel/UCAbCdEfGhIjKlMnOpQrStUv/videos?x=1", "UCAbCdEfGhIjKlMnOpQrStUv"],
    ["チャンネル ID の最短（UC + 10 文字）", "/channel/UC0123456789", "UC0123456789"],
    ["チャンネル ID の最長（UC + 64 文字）", `/channel/UC${"a".repeat(64)}`, `UC${"a".repeat(64)}`],
    ["ハンドルがチャンネル ID より優先", "/@A/channel/UC0123456789", "@a"],
  ];
  for (const [name, href, expected] of keys) {
    it(name, () => assert.equal(SF.extractChannelKeyFromHref(href), expected));
  }

  const nulls = [
    ["動画の URL", "/watch?v=abc"],
    ["チャンネル ID が短い（UC + 9 文字）", "/channel/UC012345678"],
    ["チャンネル ID が長すぎる（UC + 65 文字）", `/channel/UC${"a".repeat(65)}`],
    ["UC で始まらない ID", "/channel/XX1234567890"],
    ["null", null],
    ["空文字", ""],
  ];
  for (const [name, href] of nulls) {
    it(`${name}は null`, () => assert.equal(SF.extractChannelKeyFromHref(href), null));
  }
});

describe("SearchFixer.normalizeBlockedChannels", () => {
  const norm = (value) => SF.normalizeBlockedChannels(value);

  for (const [name, value] of [["null", null], ["文字列", "x"], ["オブジェクト", { key: "@a" }], ["undefined", undefined]]) {
    it(`配列でない値（${name}）は空`, () => assert.deepEqual(norm(value), []));
  }

  it("ハンドルは小文字にし、名前を保つ", () => {
    assert.deepEqual(norm([{ key: "@Abc", name: "Abc Channel" }]), [{ key: "@abc", name: "Abc Channel" }]);
  });

  it("チャンネル ID は大文字小文字を保つ", () => {
    assert.deepEqual(norm([{ key: "UCAbCdEfGhIjKl", name: "n" }]), [{ key: "UCAbCdEfGhIjKl", name: "n" }]);
  });

  it("key の前後の空白を除く", () => {
    assert.deepEqual(norm([{ key: " @Abc ", name: "n" }]), [{ key: "@abc", name: "n" }]);
  });

  it("名前が空文字なら key で代用", () => {
    assert.deepEqual(norm([{ key: "UCAbCdEfGhIjKl", name: "" }]), [{ key: "UCAbCdEfGhIjKl", name: "UCAbCdEfGhIjKl" }]);
  });

  it("名前が空白だけなら key で代用", () => {
    assert.deepEqual(norm([{ key: "@a", name: "   " }]), [{ key: "@a", name: "@a" }]);
  });

  it("名前が文字列でなければ key で代用", () => {
    assert.deepEqual(norm([{ key: "@a", name: 5 }]), [{ key: "@a", name: "@a" }]);
  });

  it("名前の前後の空白を除く", () => {
    assert.deepEqual(norm([{ key: "@a", name: "  n  " }]), [{ key: "@a", name: "n" }]);
  });

  it("名前は 100 文字までそのまま", () => {
    assert.equal(norm([{ key: "@a", name: "n".repeat(100) }])[0].name.length, 100);
  });

  it("名前は 100 文字で切り詰める", () => {
    assert.equal(norm([{ key: "@a", name: "n".repeat(200) }])[0].name.length, 100);
  });

  it("key は 128 文字までそのまま", () => {
    assert.equal(norm([{ key: "@" + "k".repeat(127), name: "n" }]).length, 1);
  });

  it("key が 129 文字なら捨てる", () => {
    assert.deepEqual(norm([{ key: "@" + "k".repeat(128), name: "n" }]), []);
  });

  it("ハンドルの重複（大文字小文字違い）は先勝ち", () => {
    assert.deepEqual(norm([{ key: "@abc", name: "first" }, { key: "@ABC", name: "second" }]), [{ key: "@abc", name: "first" }]);
  });

  it("チャンネル ID は大文字小文字違いを別物として残す", () => {
    assert.equal(norm([{ key: "UCaaaaaaaaaa", name: "a" }, { key: "UCAAAAAAAAAA", name: "b" }]).length, 2);
  });

  const broken = [
    ["key が空文字", { key: "", name: "empty" }],
    ["key が空白だけ", { key: "  ", name: "blank" }],
    ["key が文字列でない", { key: 123, name: "not string" }],
    ["key が無い", { name: "no key" }],
    ["null", null],
    ["文字列", "garbage"],
  ];
  for (const [name, entry] of broken) {
    it(`壊れた項目（${name}）は捨てる`, () => assert.deepEqual(norm([entry]), []));
  }

  it("上限（500 件）で打ち切る", () => {
    const many = Array.from({ length: 550 }, (_, i) => ({ key: `@ch${i}`, name: `ch${i}` }));
    const list = norm(many);
    assert.deepEqual({ length: list.length, last: list.at(-1).key }, { length: 500, last: "@ch499" });
  });
});

describe("SearchFixer.detectTextOrigin", () => {
  const origin = SF.detectTextOrigin;
  const cases = [
    ["ja: 平仮名を含む", ["ゆっくり実況プレイ", "ja"], "home"],
    ["ja: 片仮名を含む", ["カタカナタイトル", "ja"], "home"],
    ["ja: 地域付きの言語タグ", ["週刊ニュース 第3回", "ja-JP"], "home"],
    ["ja: 大文字の言語タグ", ["ゆっくり実況", "JA"], "home"],
    ["ja: 平仮名とハングルが混在（自国固有があれば home）", ["ゆっくり 한국어", "ja"], "home"],
    ["ko: ハングル", ["한국어 방송", "ko"], "home"],
    ["ko: 仮名とハングルが混在（自国固有があれば home）", ["ゆっくり 한국어", "ko"], "home"],
    ["th: タイ文字", ["สวัสดี", "th"], "home"],
    ["ru: キリル文字", ["Привет мир", "ru"], "home"],
    ["uk: キリル文字", ["Привіт", "uk"], "home"],
    ["ar: アラビア文字", ["العربية", "ar"], "home"],
    ["he: ヘブライ文字", ["שלום", "he"], "home"],
    ["hi: デーヴァナーガリー", ["नमस्ते", "hi"], "home"],
    ["el: ギリシャ文字", ["Γειά σου", "el"], "home"],
    ["ja: ハングル", ["한국어 방송", "ja"], "foreign"],
    ["ja: キリル文字", ["Привет мир", "ja"], "foreign"],
    ["ja: アラビア文字", ["العربية", "ja"], "foreign"],
    ["ja: タイ文字", ["สวัสดี", "ja"], "foreign"],
    ["ja: ヘブライ文字", ["שלום", "ja"], "foreign"],
    ["ja: デーヴァナーガリー", ["नमस्ते", "ja"], "foreign"],
    ["ja: ギリシャ文字", ["Γειά σου", "ja"], "foreign"],
    ["ko: 仮名", ["ゆっくり実況", "ko"], "foreign"],
    ["en: 非ラテン文字（固有スクリプトが無い言語圏）", ["ゆっくり実況", "en"], "foreign"],
    ["未知の言語タグでも非ラテン文字は foreign", ["한국어", "xx"], "foreign"],
    ["ja: ラテン文字だけ", ["Lofi hip hop radio", "ja"], "unknown"],
    ["ja: 漢字だけ", ["最新科学解説", "ja"], "unknown"],
    ["ja: 数字と記号だけ", ["2026 / 07 - 26", "ja"], "unknown"],
    ["en: ラテン文字だけ", ["Breaking news tonight", "en"], "unknown"],
    ["空文字", ["", "ja"], "unknown"],
    ["空白だけ", ["   ", "ja"], "unknown"],
    ["null の本文", [null, "ja"], "unknown"],
    ["null の言語", ["あいうえお", null], "unknown"],
    ["undefined の言語", ["あいうえお", undefined], "unknown"],
    ["空文字の言語", ["あいうえお", ""], "unknown"],
  ];
  for (const [name, args, expected] of cases) {
    it(name, () => assert.equal(origin(...args), expected));
  }
});

describe("SearchFixer.resolveHomeRegion", () => {
  const region = SF.resolveHomeRegion;
  const cases = [
    ["地域付きの言語タグが先頭", [["ja-JP", "ja", "en-US"]], "JP"],
    ["地域付きの言語タグは後ろにあっても優先", [["ja", "en-US"]], "US"],
    ["script サブタグ入りの地域", [["zh-Hant-TW"]], "TW"],
    ["小文字の地域は大文字にする", [["en-gb"]], "GB"],
    ["地域が無ければ言語から推定（ja）", [["ja"]], "JP"],
    ["地域が無ければ言語から推定（en）", [["en"]], "US"],
    ["地域が無ければ言語から推定（pt）", [["pt"]], "BR"],
    ["形式に合わない拡張付きのタグは言語から推定", [["ja-JP-x"]], "JP"],
    ["未知の言語の後ろに既知の言語", [["xx", "de"]], "DE"],
    ["空文字と文字列でない要素は読み飛ばす", [["", 5, "ja"]], "JP"],
    ["未知の言語だけ", [["xx"]], null],
    ["空配列", [[]], null],
    ["null", [null], null],
    ["配列でない文字列", ["ja-JP"], null],
  ];
  for (const [name, args, expected] of cases) {
    it(name, () => assert.equal(region(...args), expected));
  }
});

describe("SearchFixer.parseChannelCountry", () => {
  const parse = SF.parseChannelCountry;
  const about = (body) => `{"aboutChannelViewModel":{${body}}}`;

  const names = [
    ["国名を取り出す", about('"descriptionLabel":{},"country":"アメリカ合衆国"'), "アメリカ合衆国"],
    ["国名のみ", about('"country":"ドイツ"'), "ドイツ"],
    ["JSON のエスケープを解く", about('"country":"C\\u00f4te d\\u2019Ivoire"'), "Côte d’Ivoire"],
    ["エスケープされた引用符", about('"country":"A\\"B"'), 'A"B'],
    ["前後の空白を除く", about('"country":" ドイツ "'), "ドイツ"],
    ["壊れたエスケープは素の文字列", about('"country":"bad\\q"'), "bad\\q"],
    ["about より前にある視聴者側の country は無視", `{"ytcfg":{"country":"JP"}}${about('"country":"アメリカ合衆国"')}`, "アメリカ合衆国"],
  ];
  for (const [name, html, expected] of names) {
    it(name, () => assert.equal(parse(html), expected));
  }

  const nulls = [
    ["国名が空文字", about('"country":""')],
    ["国名が空白だけ", about('"country":"  "')],
    ["国名が 120 文字を超える", about(`"country":"${"a".repeat(121)}"`)],
    ["別キー countryCode", about('"countryCode":"JP"')],
    ["aboutChannelViewModel が無い", '"country":"アメリカ合衆国"'],
    ["country が無い HTML", "国を公開していないチャンネルの HTML"],
    ["空文字", ""],
    ["null", null],
    ["文字列でない値", 5],
  ];
  for (const [name, html] of nulls) {
    it(`${name}は null`, () => assert.equal(parse(html), null));
  }

  it("国名が 120 文字ちょうど", () => {
    assert.equal(parse(about(`"country":"${"a".repeat(120)}"`)), "a".repeat(120));
  });
});

describe("SearchFixer.classifyCountryName", () => {
  const classify = SF.classifyCountryName;
  const home = new Set(["jp", "日本", "japan"]);
  const known = new Set(["日本", "japan", "アメリカ合衆国", "united states", "ドイツ", "germany"]);

  const cases = [
    ["自国名", ["日本", home, known], "home"],
    ["大文字小文字を無視", ["Japan", home, known], "home"],
    ["前後の空白を無視", [" 日本 ", home, known], "home"],
    ["既知の外国名", ["アメリカ合衆国", home, known], "foreign"],
    ["既知の外国名（英語）", ["Germany", home, known], "foreign"],
    ["既知集合に無い国名は unknown", ["アメリカ合衆国", new Set(["us"]), new Set(["united states", "japan"])], "unknown"],
    ["第三言語の表記は unknown", ["Estados Unidos", home, known], "unknown"],
    ["自国集合が Set でなくても既知なら foreign", ["ドイツ", null, known], "foreign"],
    ["既知集合が Set でなければ unknown", ["ドイツ", home, null], "unknown"],
    ["自国集合にあれば既知集合が無くても home", ["日本", home, null], "home"],
    ["空文字", ["", home, known], "unknown"],
    ["空白だけ", ["   ", home, known], "unknown"],
    ["null", [null, home, known], "unknown"],
    ["文字列でない値", [5, home, known], "unknown"],
  ];
  for (const [name, args, expected] of cases) {
    it(name, () => assert.equal(classify(...args), expected));
  }
});

describe("BroadcastClock.extractVideoId", () => {
  const extract = BC.extractVideoId;
  const cases = [
    ["?v= だけ", "?v=dQw4w9WgXcQ", VIDEO],
    ["後続パラメータ付き", "?v=dQw4w9WgXcQ&t=10s", VIDEO],
    ["v が先頭でない", "/watch?list=PLxx&v=dQw4w9WgXcQ", VIDEO],
    ["fragment 付き", "?v=dQw4w9WgXcQ#t", VIDEO],
    ["/live/ の直アクセス", "/live/dQw4w9WgXcQ", VIDEO],
    ["/live/ にクエリ付き", "/live/dQw4w9WgXcQ?feature=share", VIDEO],
    ["/live/ に fragment 付き", "/live/dQw4w9WgXcQ#x", VIDEO],
    ["完全 URL", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", VIDEO],
    ["動画 ID が無い", "/results?search_query=foo", null],
    ["11 文字未満", "?v=short", null],
    ["12 文字以上（?v=）", "?v=dQw4w9WgXcQx", null],
    ["12 文字以上（/live/）", "/live/dQw4w9WgXcQx", null],
    ["空文字", "", null],
    ["null", null, null],
    ["undefined", undefined, null],
    ["文字列でない値", 5, null],
  ];
  for (const [name, input, expected] of cases) {
    it(name, () => assert.equal(extract(input), expected));
  }
});

describe("BroadcastClock.parseLiveBroadcastDetails", () => {
  const parse = BC.parseLiveBroadcastDetails;
  const START = "2024-01-05T09:00:00+09:00";
  const END = "2024-01-05T11:00:00+09:00";

  it("アーカイブ（配信終了済み）", () => {
    const html = `x{"liveBroadcastDetails":{"isLiveNow":false,"startTimestamp":"${START}","endTimestamp":"${END}"}}y`;
    assert.deepEqual(parse(html), { startMs: Date.parse(START), endMs: Date.parse(END), isLiveNow: false });
  });

  it("配信中（endTimestamp なし）", () => {
    const html = `{"liveBroadcastDetails":{"isLiveNow":true,"startTimestamp":"${START}"}}`;
    assert.deepEqual(parse(html), { startMs: Date.parse(START), endMs: null, isLiveNow: true });
  });

  it("キーと値の間に空白があっても読む", () => {
    const html = `{"liveBroadcastDetails" : {"isLiveNow" : true, "startTimestamp" : "${START}"}}`;
    assert.deepEqual(parse(html), { startMs: Date.parse(START), endMs: null, isLiveNow: true });
  });

  it("endTimestamp が日時として読めなければ endMs は null", () => {
    const html = `{"liveBroadcastDetails":{"startTimestamp":"${START}","endTimestamp":"garbage"}}`;
    assert.equal(parse(html).endMs, null);
  });

  const nulls = [
    ["liveBroadcastDetails が無い通常動画", '{"videoDetails":{"videoId":"abc"}}'],
    ["startTimestamp が無い", '{"liveBroadcastDetails":{"isLiveNow":false}}'],
    ["startTimestamp が日時として読めない", '{"liveBroadcastDetails":{"startTimestamp":"garbage"}}'],
    ["空文字", ""],
    ["null", null],
    ["undefined", undefined],
    ["文字列でない値", 5],
  ];
  for (const [name, html] of nulls) {
    it(`${name}は null`, () => assert.equal(parse(html), null));
  }
});

describe("BroadcastClock.formatTimestamp", () => {
  // Date はローカル時刻で組み、タイムゾーンに依存しないようにする。
  const format = (...parts) => BC.formatTimestamp(new Date(...parts).getTime());

  const cases = [
    ["1 桁の月日時分秒はゼロ埋め", [2024, 0, 5, 9, 3, 7], "2024/01/05　09:03:07"],
    ["23 時台は 24 時間制", [2024, 11, 31, 23, 59, 59], "2024/12/31　23:59:59"],
    ["真夜中", [2025, 5, 27, 0, 0, 0], "2025/06/27　00:00:00"],
    ["正午", [2025, 5, 27, 12, 0, 0], "2025/06/27　12:00:00"],
  ];
  for (const [name, parts, expected] of cases) {
    it(name, () => assert.equal(format(...parts), expected));
  }

  for (const [name, value] of [["NaN", NaN], ["Infinity", Infinity], ["文字列", "x"], ["undefined", undefined], ["Date の範囲外", 8.64e15 + 1]]) {
    it(`${name}は空文字`, () => assert.equal(BC.formatTimestamp(value), ""));
  }
});
