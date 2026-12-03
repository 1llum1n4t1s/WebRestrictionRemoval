"use strict";
// search-fixer.js の登録チャンネル一覧の取り込み（ytInitialData / DOM / sessionStorage キャッシュ / アカウント識別）。
// cccc の cognitive が 5 を超えるか正規表現を持つ関数だけを、IIFE 内から seam 経由で直接呼ぶ。
//
// 押し下げ判定（全 describe 共通）: 残す。対象は search-fixer.js の IIFE 内関数。extractVarAssignmentJson・extractCleanText・
// parseSubsListFromYtInitialData は DOM 無しで動く純粋関数に近く、src の別ファイルへ取り出せば純粋関数のテストへ下ろせる
// （取り出し候補として報告）。今は seam 経由の直接呼び出しが最速の層。
// Cases 対応表: 各 describe の先頭コメントに分岐と it 名の対応を書く。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadSearchFixer, scriptsDocument } = require("./_search-fixer-harness");
const { createDocument, FakeElement } = require("./_fake-dom");

const uc = (n) => "UC" + String(n).padStart(22, "a");
const CACHE_KEY = "__cpa_subs_list_v4";
const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

const load = (options = {}) => loadSearchFixer({
  seam: "{ extractVarAssignmentJson, parseSubsListFromYtInitialData, parseSubsListFromDom, extractCleanText, getCurrentYouTubeAccountId, readSubsListCache }",
  ...options,
});

const channelRenderer = (handle, extra = {}) => ({
  channelRenderer: { navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: `/${handle}` } } }, title: { simpleText: handle.slice(1) }, ...extra },
});
const feedData = (items, shape = "expandedShelfContentsRenderer") => ({
  contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [
    { itemSectionRenderer: { contents: [{ shelfRenderer: { content: { [shape]: { items } } } }] } },
  ] } } } }] } },
});
const scriptOf = (data) => `var ytInitialData = ${JSON.stringify(data)};`;
const parseData = (data, forDisplayedPage) => load().fns.parseSubsListFromYtInitialData(scriptsDocument(scriptOf(data)), forDisplayedPage);

describe("extractVarAssignmentJson", () => {
  // Cases: 変数なし / = なし / 値が [ / 閉じていない / 空白・改行を挟む / 文字列中の波括弧とエスケープ引用符
  const extract = (text, name = "ytInitialData") => load().fns.extractVarAssignmentJson(text, name);

  it("変数が無ければ null", () => {
    assert.equal(extract("var other = {};"), null);
  });

  it("= が無ければ null", () => {
    assert.equal(extract("var ytInitialData"), null);
  });

  it("値が { で始まらなければ null", () => {
    assert.equal(extract("var ytInitialData = [1];"), null);
  });

  it("閉じていないオブジェクトは null", () => {
    assert.equal(extract('var v = {"a":{"b":1}', "v"), null);
  });

  it("空白・改行を挟んだ代入から、末尾の ; を除いたオブジェクトだけを返す", () => {
    assert.equal(extract('x; var ytInitialData =\n  {"a":{"b":1}}; var y = {};'), '{"a":{"b":1}}');
  });

  it("文字列中の波括弧とエスケープした引用符は深さに数えない", () => {
    assert.equal(extract('var v = {"a":"}{ \\" }","b":2};tail', "v"), '{"a":"}{ \\" }","b":2}');
  });
});

describe("parseSubsListFromYtInitialData", () => {
  // Cases: 直接パスの項目 / 重複 handle / 名前（simpleText・runs・なし）/ handle なし・null・空 / アバター（最大幅・幅なし先頭・不正）/
  //        channelId（直接・browseId・短い・数値）/ URL（commandMetadata・canonicalBaseUrl）/ 棚番号（3 形式）/
  //        walk（深さ 0・12・13、直接パスがあれば足さない）/ 壊れた script・読める script なし / 表示中ページ用の FEchannels 判定
  describe("直接パス", () => {
    it("handle・名前・href・棚番号を取る", () => {
      assert.deepEqual(parseData(feedData([channelRenderer("@alice")])), [
        { handle: "@alice", name: "alice", href: "/@alice", avatarUrl: "", channelId: "", shelf: 0 },
      ]);
    });

    it("同じ handle は先の 1 件だけ残す", () => {
      const list = parseData(feedData([channelRenderer("@alice"), channelRenderer("@alice", { title: { simpleText: "dup" } })]));
      assert.deepEqual(list.map((c) => [c.handle, c.name]), [["@alice", "alice"]]);
    });

    it("名前は runs の連結でも取り、null の要素は飛ばす", () => {
      const list = parseData(feedData([channelRenderer("@runs", { title: { runs: [{ text: "He" }, null, { text: "llo" }] } })]));
      assert.deepEqual(list.map((c) => c.name), ["Hello"]);
    });

    it("名前が空の項目は捨てる", () => {
      assert.deepEqual(parseData(feedData([channelRenderer("@noname", { title: {} })])), []);
    });

    it("URL の無い項目は捨てる", () => {
      assert.deepEqual(parseData(feedData([{ channelRenderer: { title: { simpleText: "no url" } } }])), []);
    });

    it("channelRenderer が null の項目は捨てる", () => {
      assert.deepEqual(parseData(feedData([{ channelRenderer: null }])), []);
    });

    it("channelRenderer の無い項目は捨てる", () => {
      assert.deepEqual(parseData(feedData([{}])), []);
    });

    it("URL は commandMetadata が無ければ canonicalBaseUrl を使う", () => {
      const item = { channelRenderer: { navigationEndpoint: { browseEndpoint: { canonicalBaseUrl: "/@canon" } }, title: { simpleText: "Canon" } } };
      assert.deepEqual(parseData(feedData([item])).map((c) => c.href), ["/@canon"]);
    });
  });

  describe("アバター", () => {
    const avatarOf = (thumbnail) => parseData(feedData([channelRenderer("@x", { thumbnail })]))[0].avatarUrl;

    it("最大幅の URL を使う", () => {
      assert.equal(avatarOf({ thumbnails: [{ url: "s", width: 48 }, { url: "l", width: 176 }, { url: "m", width: 88 }, null] }), "l");
    });

    it("幅が無ければ先頭の URL を使う", () => {
      assert.equal(avatarOf({ thumbnails: [{ url: "first" }, { url: "second" }] }), "first");
    });

    it("thumbnails が配列でなければ空", () => {
      assert.equal(avatarOf({ thumbnails: "bad" }), "");
    });

    it("thumbnail が無ければ空", () => {
      assert.equal(avatarOf(undefined), "");
    });
  });

  describe("channelId", () => {
    const idOf = (extra) => parseData(feedData([channelRenderer("@x", extra)]))[0].channelId;

    it("channelRenderer の channelId の正しい形を採る", () => {
      assert.equal(idOf({ channelId: uc(1) }), uc(1));
    });

    it("channelId が無ければ browseId の正しい形を採る", () => {
      assert.equal(idOf({ navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: "/@x" } }, browseEndpoint: { browseId: uc(2) } } }), uc(2));
    });

    it("短すぎる channelId は空にする", () => {
      assert.equal(idOf({ channelId: "UCshort" }), "");
    });

    it("数値の channelId は空にする", () => {
      assert.equal(idOf({ channelId: 5 }), "");
    });
  });

  describe("棚番号", () => {
    const shelvesOf = (shelves) => {
      const data = { contents: { twoColumnBrowseResultsRenderer: { tabs: [
        { tabRenderer: { content: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: shelves } }] } } } },
        {},
      ] } } };
      return parseData(data).map((c) => [c.handle, c.shelf]);
    };

    it("expandedShelfContentsRenderer・horizontalListRenderer・gridRenderer の棚を、棚ごとに進めた番号で読む", () => {
      assert.deepEqual(shelvesOf([
        { shelfRenderer: { content: { expandedShelfContentsRenderer: { items: [channelRenderer("@a")] } } } },
        { shelfRenderer: { content: { horizontalListRenderer: { items: [channelRenderer("@b")] } } } },
        { gridRenderer: { items: [channelRenderer("@c")] } },
      ]), [["@a", 0], ["@b", 1], ["@c", 2]]);
    });
  });

  describe("直接パスで 0 件のときの再帰 walk", () => {
    // channelRenderer を持つオブジェクトが、根から `depth` 段目に来る入れ子。
    const nest = (depth, leaf) => (depth === 0 ? leaf : { k: nest(depth - 1, leaf) });
    const foundAt = (depth) => parseData(nest(depth, channelRenderer(`@d${depth}`))).map((c) => [c.handle, c.shelf]);

    it("根に近い深さ 0 の項目を拾う", () => {
      assert.deepEqual(foundAt(0), [["@d0", 0]]);
    });

    it("深さ 12 の項目まで拾う", () => {
      assert.deepEqual(foundAt(12), [["@d12", 0]]);
    });

    it("深さ 13 の項目は拾わない", () => {
      assert.deepEqual(foundAt(13), []);
    });

    it("直接パスで 1 件でも取れれば、walk の結果は足さない", () => {
      const data = { ...feedData([channelRenderer("@direct")]), extra: { channelRenderer: channelRenderer("@other").channelRenderer } };
      assert.deepEqual(parseData(data).map((c) => c.handle), ["@direct"]);
    });
  });

  describe("script の読み取り", () => {
    it("壊れた JSON や ytInitialData の無い script は飛ばして、次の script を読む", () => {
      const doc = scriptsDocument("", "console.log(1)", "var ytInitialData = nothing;", "var ytInitialData = {broken};", scriptOf(feedData([channelRenderer("@ok")])));
      assert.deepEqual(load().fns.parseSubsListFromYtInitialData(doc).map((c) => c.handle), ["@ok"]);
    });

    it("読める script が無ければ空", () => {
      assert.deepEqual(load().fns.parseSubsListFromYtInitialData(scriptsDocument("var ytInitialData = {broken};")), []);
    });
  });

  describe("表示中ページ用の判定", () => {
    const base = feedData([channelRenderer("@a")]);
    const tabOf = (tabRenderer) => ({ ...base, contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { ...base.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer, ...tabRenderer } }] } } });
    const handlesOf = (data) => parseData(data, true).map((c) => c.handle);

    it("FEchannels の印が無ければ読まない", () => {
      assert.deepEqual(handlesOf(base), []);
    });

    it("tabIdentifier が FEchannels なら読む", () => {
      assert.deepEqual(handlesOf(tabOf({ tabIdentifier: "FEchannels" })), ["@a"]);
    });

    it("tab の browseId が FEchannels なら読む", () => {
      assert.deepEqual(handlesOf(tabOf({ endpoint: { browseEndpoint: { browseId: "FEchannels" } } })), ["@a"]);
    });

    it("serviceTrackingParams の browse_id が FEchannels なら読む", () => {
      assert.deepEqual(handlesOf({ ...base, responseContext: { serviceTrackingParams: [{ params: [{ key: "browse_id", value: "FEchannels" }] }] } }), ["@a"]);
    });

    it("serviceTrackingParams の browse_id が別のページなら読まない", () => {
      assert.deepEqual(handlesOf({ ...base, responseContext: { serviceTrackingParams: [{ params: [{ key: "browse_id", value: "FEhistory" }] }, { service: "x" }] } }), []);
    });
  });
});

describe("parseSubsListFromDom", () => {
  // Cases: 取り出す項目（handle・名前の最初の非空行・href・アバター・棚番号）/ 棚の外 / handle なし・href なし・名前が空・空のカード / 重複 / channelId の有無・短い
  const channelEl = (doc, { href, text, src, parent }) => {
    const card = new FakeElement("ytd-channel-renderer");
    const link = new FakeElement("a");
    link.id = "main-link";
    if (href !== undefined) link.setAttribute("href", href);
    link.textContent = text;
    card.append(link);
    if (src !== undefined) {
      const avatar = new FakeElement("div");
      avatar.id = "avatar";
      const img = new FakeElement("img");
      img.setAttribute("src", src);
      avatar.append(img);
      card.append(avatar);
    }
    (parent ?? doc.body).append(card);
    return card;
  };
  const parseCards = (cards) => {
    const doc = createDocument();
    for (const card of cards) channelEl(doc, card);
    return load().fns.parseSubsListFromDom(doc);
  };

  it("カードから handle・名前（最初の非空行）・href・アバター・棚番号を取る", () => {
    const doc = createDocument();
    const shelf = new FakeElement("ytd-shelf-renderer");
    doc.body.append(shelf);
    channelEl(doc, { href: "/@alice", text: "\n  Alice\n  \n  Alice", src: "https://img/a.jpg", parent: shelf });
    assert.deepEqual(load().fns.parseSubsListFromDom(doc), [
      { handle: "@alice", name: "Alice", href: "/@alice", avatarUrl: "https://img/a.jpg", channelId: "", shelf: 0 },
    ]);
  });

  it("棚の番号は、親の ytd-shelf-renderer の並び順で決まる", () => {
    const doc = createDocument();
    const shelf0 = new FakeElement("ytd-shelf-renderer");
    const shelf1 = new FakeElement("ytd-shelf-renderer");
    doc.body.append(shelf0, shelf1);
    channelEl(doc, { href: "/@a", text: "A", parent: shelf0 });
    channelEl(doc, { href: "/@b", text: "B", parent: shelf1 });
    assert.deepEqual(load().fns.parseSubsListFromDom(doc).map((c) => [c.handle, c.shelf]), [["@a", 0], ["@b", 1]]);
  });

  it("棚の外のカードは棚番号 0", () => {
    assert.deepEqual(parseCards([{ href: "/@loose", text: "Loose" }]).map((c) => c.shelf), [0]);
  });

  it("アバターが無いカードは avatarUrl が空", () => {
    assert.deepEqual(parseCards([{ href: "/@bob", text: "Bob" }]).map((c) => c.avatarUrl), [""]);
  });

  it("handle の取れない href のカードは捨てる", () => {
    assert.deepEqual(parseCards([{ href: "/channel/xyz", text: "No handle" }]), []);
  });

  it("href の無いカードは捨てる", () => {
    assert.deepEqual(parseCards([{ text: "No href" }]), []);
  });

  it("名前が空白だけのカードは捨てる", () => {
    assert.deepEqual(parseCards([{ href: "/@blank", text: " \n " }]), []);
  });

  it("リンクの無い空のカードは捨てる", () => {
    const doc = createDocument();
    doc.body.append(new FakeElement("ytd-channel-renderer"));
    assert.deepEqual(load().fns.parseSubsListFromDom(doc), []);
  });

  it("同じ handle は先の 1 件だけ残す", () => {
    const list = parseCards([{ href: "/@same", text: "First" }, { href: "/@same", text: "Second" }]);
    assert.deepEqual(list.map((c) => [c.handle, c.name]), [["@same", "First"]]);
  });

  it("href に /channel/UC... が含まれれば channelId を取る", () => {
    assert.deepEqual(parseCards([{ href: `/@id/channel/${uc(3)}?x=1`, text: "Id" }]).map((c) => c.channelId), [uc(3)]);
  });

  it("href の /channel/UC... が短すぎれば channelId は空", () => {
    assert.deepEqual(parseCards([{ href: "/@short/channel/UCtooshort", text: "Short" }]).map((c) => c.channelId), [""]);
  });
});

describe("extractCleanText", () => {
  // Cases: 要素なし / 空 / 空白だけ / 複数行（最初の非空行を trim）/ textContent なし
  const clean = (el) => load().fns.extractCleanText(el);

  it("要素が無ければ空文字", () => {
    assert.equal(clean(null), "");
  });

  it("textContent が空なら空文字", () => {
    assert.equal(clean({ textContent: "" }), "");
  });

  it("空白と改行だけなら空文字", () => {
    assert.equal(clean({ textContent: "  \n \n" }), "");
  });

  it("複数行なら最初の非空行を trim して返す", () => {
    assert.equal(clean({ textContent: "\n\n  First \n Second" }), "First");
  });

  it("textContent が無い要素は空文字", () => {
    assert.equal(clean({}), "");
  });
});

describe("getCurrentYouTubeAccountId", () => {
  // Cases: DELEGATED 優先 / SESSION_INDEX（無関係な script は読み飛ばす）/ 値が読めない / メモ化（null も）/ querySelectorAll の例外
  it("DELEGATED_SESSION_ID を SESSION_INDEX より優先して ds: で返す", () => {
    const document = scriptsDocument('ytcfg.set({"SESSION_INDEX": "1", "DELEGATED_SESSION_ID": "abc123"})');
    assert.equal(load({ document }).fns.getCurrentYouTubeAccountId(), "ds:abc123");
  });

  it("DELEGATED が無ければ SESSION_INDEX を si: で返し、無関係な script は読み飛ばす", () => {
    const document = scriptsDocument("var other = 1;", 'ytcfg.set({"SESSION_INDEX":"2"})');
    assert.equal(load({ document }).fns.getCurrentYouTubeAccountId(), "si:2");
  });

  it("キーの値が読めない script だけなら null", () => {
    const document = scriptsDocument('"SESSION_INDEX": 5', "other");
    assert.equal(load({ document }).fns.getCurrentYouTubeAccountId(), null);
  });

  it("初回が null でも結果をメモ化し、後から script が増えても変えない", () => {
    const texts = [];
    const document = { querySelectorAll: () => texts.map((textContent) => ({ textContent })) };
    const { getCurrentYouTubeAccountId } = load({ document }).fns;
    getCurrentYouTubeAccountId();
    texts.push('"DELEGATED_SESSION_ID":"late"');
    assert.equal(getCurrentYouTubeAccountId(), null);
  });

  it("初回に取れた結果も、2 回目以降は同じ値を返す", () => {
    const texts = ['"DELEGATED_SESSION_ID":"first"'];
    const document = { querySelectorAll: () => texts.map((textContent) => ({ textContent })) };
    const { getCurrentYouTubeAccountId } = load({ document }).fns;
    getCurrentYouTubeAccountId();
    texts[0] = '"DELEGATED_SESSION_ID":"second"';
    assert.equal(getCurrentYouTubeAccountId(), "ds:first");
  });

  it("querySelectorAll が失敗しても null を返す", () => {
    const document = { querySelectorAll: () => { throw new Error("boom"); } };
    assert.equal(load({ document }).fns.getCurrentYouTubeAccountId(), null);
  });
});

describe("readSubsListCache", () => {
  // Cases: 有効 / なし / 壊れた JSON / list が配列でない / JSON null / sort が空 / sort 不一致 / 24 時間の内側すれすれ・ちょうど・外側すれすれ / ts なし /
  //        アカウント不一致・現在の ID が取れない・キャッシュに ID なし / sessionStorage の例外
  const withCache = (data, document = scriptsDocument('"DELEGATED_SESSION_ID":"me"')) => {
    const env = load({ document });
    env.store.set(CACHE_KEY, typeof data === "string" ? data : JSON.stringify(data));
    return env;
  };
  const list = [{ handle: "@a", name: "A" }];
  const stored = { list, sort: "alpha", ts: NOW };

  it("同じ sort・同じアカウントの新しいキャッシュは一覧を返す", () => {
    assert.deepEqual(withCache({ ...stored, ts: NOW - 1000, accountId: "ds:me" }).fns.readSubsListCache("alpha"), list);
  });

  it("キャッシュが無ければ null", () => {
    assert.equal(load().fns.readSubsListCache("alpha"), null);
  });

  it("壊れた JSON なら null", () => {
    assert.equal(withCache("{broken").fns.readSubsListCache("alpha"), null);
  });

  it("JSON が null なら null", () => {
    assert.equal(withCache("null").fns.readSubsListCache("alpha"), null);
  });

  it("list が配列でなければ null", () => {
    assert.equal(withCache({ ...stored, list: "x" }).fns.readSubsListCache("alpha"), null);
  });

  it("sort が空なら null", () => {
    assert.equal(withCache(stored).fns.readSubsListCache(""), null);
  });

  it("sort が別なら null", () => {
    assert.equal(withCache(stored).fns.readSubsListCache("recent"), null);
  });

  it("24 時間の 1 ms 手前は有効", () => {
    assert.deepEqual(withCache({ ...stored, ts: NOW - DAY + 1 }).fns.readSubsListCache("alpha"), list);
  });

  it("24 時間ちょうどは有効", () => {
    assert.deepEqual(withCache({ ...stored, ts: NOW - DAY }).fns.readSubsListCache("alpha"), list);
  });

  it("24 時間を 1 ms 超えたら null", () => {
    assert.equal(withCache({ ...stored, ts: NOW - DAY - 1 }).fns.readSubsListCache("alpha"), null);
  });

  it("ts が無いキャッシュは期限切れ扱いで null", () => {
    assert.equal(withCache({ list, sort: "alpha" }).fns.readSubsListCache("alpha"), null);
  });

  it("アカウントが食い違えば null", () => {
    assert.equal(withCache({ ...stored, accountId: "ds:someone-else" }).fns.readSubsListCache("alpha"), null);
  });

  it("現在のアカウント ID が取れなければ、キャッシュを信用する", () => {
    assert.deepEqual(withCache({ ...stored, accountId: "ds:me" }, scriptsDocument("nothing")).fns.readSubsListCache("alpha"), list);
  });

  it("キャッシュにアカウント ID が無ければ、照合しない", () => {
    assert.deepEqual(withCache(stored).fns.readSubsListCache("alpha"), list);
  });

  it("sessionStorage が例外を投げても null", () => {
    const sessionStorage = { getItem: () => { throw new Error("denied"); } };
    assert.equal(load({ sessionStorage }).fns.readSubsListCache("alpha"), null);
  });
});
