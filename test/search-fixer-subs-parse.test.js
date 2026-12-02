"use strict";
// search-fixer.js の登録チャンネル一覧の取り込み（ytInitialData / DOM / sessionStorage キャッシュ / アカウント識別）。
// cccc の cognitive が 5 を超えるか正規表現を持つ関数だけを、IIFE 内から seam 経由で直接呼ぶ。
const test = require("node:test");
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

test("extractVarAssignmentJson: 変数が無い・= が無い・値が { で始まらない文字列は null", () => {
  const { extractVarAssignmentJson } = load().fns;
  assert.equal(extractVarAssignmentJson("var other = {};", "ytInitialData"), null);
  assert.equal(extractVarAssignmentJson("var ytInitialData", "ytInitialData"), null);
  assert.equal(extractVarAssignmentJson("var ytInitialData = [1];", "ytInitialData"), null);
});

test("extractVarAssignmentJson: 空白・改行を挟んだ代入から、末尾の ; を除いたオブジェクトだけを返す", () => {
  const { extractVarAssignmentJson } = load().fns;
  assert.equal(extractVarAssignmentJson('x; var ytInitialData =\n  {"a":{"b":1}}; var y = {};', "ytInitialData"), '{"a":{"b":1}}');
});

test("extractVarAssignmentJson: 文字列中の波括弧とエスケープした引用符は深さに数えない", () => {
  const { extractVarAssignmentJson } = load().fns;
  const text = 'var v = {"a":"}{ \\" }","b":2};tail';
  assert.equal(extractVarAssignmentJson(text, "v"), '{"a":"}{ \\" }","b":2}');
});

test("extractVarAssignmentJson: 閉じていないオブジェクトは null", () => {
  const { extractVarAssignmentJson } = load().fns;
  assert.equal(extractVarAssignmentJson('var v = {"a":{"b":1}', "v"), null);
});

test("parseSubsListFromYtInitialData: 直接パスから handle・名前・href・棚番号を取り、同じ handle は先の1件だけ", () => {
  const { parseSubsListFromYtInitialData } = load().fns;
  const doc = scriptsDocument(scriptOf(feedData([
    channelRenderer("@alice"), channelRenderer("@alice", { title: { simpleText: "dup" } }), channelRenderer("@bob"),
  ])));
  assert.deepEqual(parseSubsListFromYtInitialData(doc), [
    { handle: "@alice", name: "alice", href: "/@alice", avatarUrl: "", channelId: "", shelf: 0 },
    { handle: "@bob", name: "bob", href: "/@bob", avatarUrl: "", channelId: "", shelf: 0 },
  ]);
});

test("parseSubsListFromYtInitialData: 名前は runs の連結でも取れ、名前も handle も無い項目は捨てる", () => {
  const { parseSubsListFromYtInitialData } = load().fns;
  const doc = scriptsDocument(scriptOf(feedData([
    channelRenderer("@runs", { title: { runs: [{ text: "He" }, null, { text: "llo" }] } }),
    channelRenderer("@noname", { title: {} }),
    { channelRenderer: { title: { simpleText: "no url" } } },
    { channelRenderer: null },
    {},
  ])));
  assert.deepEqual(parseSubsListFromYtInitialData(doc).map((c) => [c.handle, c.name]), [["@runs", "Hello"]]);
});

test("parseSubsListFromYtInitialData: アバターは最大幅の URL、幅が無ければ先頭の URL、無ければ空", () => {
  const { parseSubsListFromYtInitialData } = load().fns;
  const doc = scriptsDocument(scriptOf(feedData([
    channelRenderer("@wide", { thumbnail: { thumbnails: [{ url: "s", width: 48 }, { url: "l", width: 176 }, { url: "m", width: 88 }, null] } }),
    channelRenderer("@nowidth", { thumbnail: { thumbnails: [{ url: "first" }, { url: "second" }] } }),
    channelRenderer("@none", { thumbnail: { thumbnails: "bad" } }),
  ])));
  assert.deepEqual(parseSubsListFromYtInitialData(doc).map((c) => c.avatarUrl), ["l", "first", ""]);
});

test("parseSubsListFromYtInitialData: channelId は channelRenderer か browseId の正しい形だけ採り、不正な値は空にする", () => {
  const { parseSubsListFromYtInitialData } = load().fns;
  const doc = scriptsDocument(scriptOf(feedData([
    channelRenderer("@direct", { channelId: uc(1) }),
    channelRenderer("@browse", { navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: "/@browse" } }, browseEndpoint: { browseId: uc(2) } } }),
    channelRenderer("@bad", { channelId: "UCshort" }),
    channelRenderer("@num", { channelId: 5 }),
  ])));
  assert.deepEqual(parseSubsListFromYtInitialData(doc).map((c) => c.channelId), [uc(1), uc(2), "", ""]);
});

test("parseSubsListFromYtInitialData: URL は commandMetadata が無ければ canonicalBaseUrl を使う", () => {
  const { parseSubsListFromYtInitialData } = load().fns;
  const doc = scriptsDocument(scriptOf(feedData([
    { channelRenderer: { navigationEndpoint: { browseEndpoint: { canonicalBaseUrl: "/@canon" } }, title: { simpleText: "Canon" } } },
  ])));
  assert.deepEqual(parseSubsListFromYtInitialData(doc).map((c) => c.href), ["/@canon"]);
});

test("parseSubsListFromYtInitialData: 棚番号は棚ごとに進み、horizontalListRenderer と gridRenderer の棚も読む", () => {
  const { parseSubsListFromYtInitialData } = load().fns;
  const tab = (items) => ({ itemSectionRenderer: { contents: items } });
  const data = { contents: { twoColumnBrowseResultsRenderer: { tabs: [
    { tabRenderer: { content: { sectionListRenderer: { contents: [
      tab([
        { shelfRenderer: { content: { expandedShelfContentsRenderer: { items: [channelRenderer("@a")] } } } },
        { shelfRenderer: { content: { horizontalListRenderer: { items: [channelRenderer("@b")] } } } },
        { gridRenderer: { items: [channelRenderer("@c")] } },
      ]),
    ] } } } },
    {},
  ] } } };
  assert.deepEqual(parseSubsListFromYtInitialData(scriptsDocument(scriptOf(data))).map((c) => [c.handle, c.shelf]), [["@a", 0], ["@b", 1], ["@c", 2]]);
});

test("parseSubsListFromYtInitialData: 直接パスで0件のときだけ深さ12までの再帰 walk で拾い、それより深い項目は拾わない", () => {
  const { parseSubsListFromYtInitialData } = load().fns;
  // channelRenderer を持つオブジェクトが、根から `depth` 段目に来る入れ子。
  const nest = (depth, leaf) => (depth === 0 ? leaf : { k: nest(depth - 1, leaf) });
  const found = (depth) => parseSubsListFromYtInitialData(scriptsDocument(scriptOf(nest(depth, channelRenderer(`@d${depth}`))))).map((c) => [c.handle, c.shelf]);
  assert.deepEqual([found(0), found(12), found(13)], [[["@d0", 0]], [["@d12", 0]], []]);
});

test("parseSubsListFromYtInitialData: 直接パスで1件でも取れれば walk の結果は足さない", () => {
  const { parseSubsListFromYtInitialData } = load().fns;
  const data = { ...feedData([channelRenderer("@direct")]), extra: { channelRenderer: channelRenderer("@other").channelRenderer } };
  assert.deepEqual(parseSubsListFromYtInitialData(scriptsDocument(scriptOf(data))).map((c) => c.handle), ["@direct"]);
});

test("parseSubsListFromYtInitialData: 壊れた JSON や ytInitialData の無い script は飛ばして次の script を読む", () => {
  const { parseSubsListFromYtInitialData } = load().fns;
  const doc = scriptsDocument("", "console.log(1)", "var ytInitialData = nothing;", "var ytInitialData = {broken};", scriptOf(feedData([channelRenderer("@ok")])));
  assert.deepEqual(parseSubsListFromYtInitialData(doc).map((c) => c.handle), ["@ok"]);
});

test("parseSubsListFromYtInitialData: 読める script が無ければ空", () => {
  const { parseSubsListFromYtInitialData } = load().fns;
  assert.deepEqual(parseSubsListFromYtInitialData(scriptsDocument("var ytInitialData = {broken};")), []);
});

test("parseSubsListFromYtInitialData: 表示中ページ用の判定は FEchannels の印（tabIdentifier・browseId・browse_id）が要る", () => {
  const { parseSubsListFromYtInitialData } = load().fns;
  const parse = (data) => parseSubsListFromYtInitialData(scriptsDocument(scriptOf(data)), true).map((c) => c.handle);
  const base = feedData([channelRenderer("@a")]);
  const withTab = (tabRenderer) => ({ ...base, contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { ...base.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer, ...tabRenderer } }] } } });
  const results = [
    parse(base),
    parse(withTab({ tabIdentifier: "FEchannels" })),
    parse(withTab({ endpoint: { browseEndpoint: { browseId: "FEchannels" } } })),
    parse({ ...base, responseContext: { serviceTrackingParams: [{ params: [{ key: "browse_id", value: "FEchannels" }] }] } }),
    parse({ ...base, responseContext: { serviceTrackingParams: [{ params: [{ key: "browse_id", value: "FEhistory" }] }, { service: "x" }] } }),
  ];
  assert.deepEqual(results, [[], ["@a"], ["@a"], ["@a"], []]);
});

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

test("parseSubsListFromDom: カードから handle・名前（最初の非空行）・href・アバター・棚番号を取る", () => {
  const { parseSubsListFromDom } = load().fns;
  const doc = createDocument();
  const shelf0 = new FakeElement("ytd-shelf-renderer");
  const shelf1 = new FakeElement("ytd-shelf-renderer");
  doc.body.append(shelf0, shelf1);
  channelEl(doc, { href: "/@alice", text: "\n  Alice\n  \n  Alice", src: "https://img/a.jpg", parent: shelf0 });
  channelEl(doc, { href: "/@bob", text: "Bob", parent: shelf1 });
  channelEl(doc, { href: "/@loose", text: "Loose" });
  assert.deepEqual(parseSubsListFromDom(doc), [
    { handle: "@alice", name: "Alice", href: "/@alice", avatarUrl: "https://img/a.jpg", channelId: "", shelf: 0 },
    { handle: "@bob", name: "Bob", href: "/@bob", avatarUrl: "", channelId: "", shelf: 1 },
    { handle: "@loose", name: "Loose", href: "/@loose", avatarUrl: "", channelId: "", shelf: 0 },
  ]);
});

test("parseSubsListFromDom: handle・名前が取れないカードと重複 handle は捨てる", () => {
  const { parseSubsListFromDom } = load().fns;
  const doc = createDocument();
  channelEl(doc, { href: "/channel/xyz", text: "No handle" });
  channelEl(doc, { text: "No href" });
  channelEl(doc, { href: "/@blank", text: " \n " });
  channelEl(doc, { href: "/@same", text: "First" });
  channelEl(doc, { href: "/@same", text: "Second" });
  doc.body.append(new FakeElement("ytd-channel-renderer"));
  assert.deepEqual(parseSubsListFromDom(doc).map((c) => [c.handle, c.name]), [["@same", "First"]]);
});

test("parseSubsListFromDom: href に /channel/UC... が含まれれば channelId を取る", () => {
  const { parseSubsListFromDom } = load().fns;
  const doc = createDocument();
  channelEl(doc, { href: `/@id/channel/${uc(3)}?x=1`, text: "Id" });
  channelEl(doc, { href: `/@short/channel/UCtooshort`, text: "Short" });
  assert.deepEqual(parseSubsListFromDom(doc).map((c) => c.channelId), [uc(3), ""]);
});

test("extractCleanText: 要素なし・空・空白だけは空文字、複数行は最初の非空行を trim して返す", () => {
  const { extractCleanText } = load().fns;
  assert.deepEqual([
    extractCleanText(null),
    extractCleanText({ textContent: "" }),
    extractCleanText({ textContent: "  \n \n" }),
    extractCleanText({ textContent: "\n\n  First \n Second" }),
    extractCleanText({}),
  ], ["", "", "", "First", ""]);
});

test("getCurrentYouTubeAccountId: DELEGATED_SESSION_ID を SESSION_INDEX より優先して ds: で返す", () => {
  const document = scriptsDocument('ytcfg.set({"SESSION_INDEX": "1", "DELEGATED_SESSION_ID": "abc123"})');
  const { getCurrentYouTubeAccountId } = load({ document }).fns;
  assert.equal(getCurrentYouTubeAccountId(), "ds:abc123");
});

test("getCurrentYouTubeAccountId: DELEGATED が無ければ SESSION_INDEX を si: で返し、無関係な script は読み飛ばす", () => {
  const document = scriptsDocument("var other = 1;", 'ytcfg.set({"SESSION_INDEX":"2"})');
  const { getCurrentYouTubeAccountId } = load({ document }).fns;
  assert.equal(getCurrentYouTubeAccountId(), "si:2");
});

test("getCurrentYouTubeAccountId: キーの値が読めない script だけなら null", () => {
  const document = scriptsDocument('"SESSION_INDEX": 5', "other");
  const { getCurrentYouTubeAccountId } = load({ document }).fns;
  assert.equal(getCurrentYouTubeAccountId(), null);
});

test("getCurrentYouTubeAccountId: 初回の結果（null も）をメモ化し、後から script が増えても変えない", () => {
  const texts = [];
  const document = { querySelectorAll: () => texts.map((textContent) => ({ textContent })) };
  const { getCurrentYouTubeAccountId } = load({ document }).fns;
  const first = getCurrentYouTubeAccountId();
  texts.push('"DELEGATED_SESSION_ID":"late"');
  assert.deepEqual([first, getCurrentYouTubeAccountId()], [null, null]);
});

test("getCurrentYouTubeAccountId: querySelectorAll が失敗しても null を返す", () => {
  const document = { querySelectorAll: () => { throw new Error("boom"); } };
  const { getCurrentYouTubeAccountId } = load({ document }).fns;
  assert.equal(getCurrentYouTubeAccountId(), null);
});

const withCache = (data, document = scriptsDocument('"DELEGATED_SESSION_ID":"me"')) => {
  const env = load({ document });
  env.store.set(CACHE_KEY, typeof data === "string" ? data : JSON.stringify(data));
  return env;
};
const list = [{ handle: "@a", name: "A" }];

test("readSubsListCache: 同じ sort・同じアカウントの新しいキャッシュは一覧を返す", () => {
  const env = withCache({ list, sort: "alpha", ts: NOW - 1000, accountId: "ds:me" });
  assert.deepEqual(env.fns.readSubsListCache("alpha"), list);
});

test("readSubsListCache: キャッシュなし・壊れた JSON・list が配列でない・sort が空は null", () => {
  const empty = load();
  assert.equal(empty.fns.readSubsListCache("alpha"), null);
  assert.equal(withCache("{broken").fns.readSubsListCache("alpha"), null);
  assert.equal(withCache({ list: "x", sort: "alpha", ts: NOW }).fns.readSubsListCache("alpha"), null);
  assert.equal(withCache("null").fns.readSubsListCache("alpha"), null);
  assert.equal(withCache({ list, sort: "alpha", ts: NOW }).fns.readSubsListCache(""), null);
});

test("readSubsListCache: 24時間ちょうどは有効、1ms 超えると null", () => {
  const edge = withCache({ list, sort: "alpha", ts: NOW - DAY });
  const over = withCache({ list, sort: "alpha", ts: NOW - DAY - 1 });
  assert.deepEqual([edge.fns.readSubsListCache("alpha"), over.fns.readSubsListCache("alpha")], [list, null]);
});

test("readSubsListCache: ts が無いキャッシュは期限切れ扱い", () => {
  assert.equal(withCache({ list, sort: "alpha" }).fns.readSubsListCache("alpha"), null);
});

test("readSubsListCache: アカウントが食い違えば null、現在の ID が取れなければ信用し、キャッシュに ID が無ければ照合しない", () => {
  const stored = { list, sort: "alpha", ts: NOW };
  const other = withCache({ ...stored, accountId: "ds:someone-else" });
  const unknown = withCache({ ...stored, accountId: "ds:me" }, scriptsDocument("nothing"));
  const noId = withCache(stored);
  assert.deepEqual([other.fns.readSubsListCache("alpha"), unknown.fns.readSubsListCache("alpha"), noId.fns.readSubsListCache("alpha")], [null, list, list]);
});

test("readSubsListCache: sessionStorage が例外を投げても null", () => {
  const sessionStorage = { getItem: () => { throw new Error("denied"); } };
  assert.equal(load({ sessionStorage }).fns.readSubsListCache("alpha"), null);
});
