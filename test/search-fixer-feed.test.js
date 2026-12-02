"use strict";
// search-fixer.js の動画フィルタ（フィード側 purgeFeedDistractions / 検索結果側 removeDistractions / サムネ枠）。
// 複合セレクターは解釈せず、セレクター表で答える偽ノード（_search-fixer-harness の fakeNode）で判定の分岐を確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadSearchFixer, fakeNode, fakeDocument } = require("./_search-fixer-harness");

const SEAM = "{ purgeFeedDistractions, removeDistractions, highlightThumbnails, get active() { return active; }, set active(v) { active = v; }, get features() { return features; }, set features(v) { features = v; }, get blockedChannelKeys() { return blockedChannelKeys; } }";
const METADATA_LINK = /ytLockupMetadataViewModelMetadata/;

const setup = (flags, { pathname = "/", document } = {}) => {
  const env = loadSearchFixer({ seam: SEAM, pathname, document: document ?? fakeDocument() });
  env.fns.active = true;
  env.fns.features = Object.fromEntries(flags.map((flag) => [flag, true]));
  return env;
};

/** yt-lockup-view-model の偽物。判定に使う部品を spec で指定する。 */
const lockup = ({ shorts, watched, channel, title, h3, badges = [], mixLink, playlistLink, parent = null } = {}) => {
  const link = (href, text = "") => fakeNode({ attrs: { href }, text });
  const node = fakeNode({
    find: [
      ['a[href*="/shorts/"]', shorts ? link("/shorts/x") : null],
      [".ytThumbnailOverlayProgressBarHostWatchedProgressBar", watched ? fakeNode() : null],
      [METADATA_LINK, channel ? link(channel.href, channel.name) : null],
      ['a[href*="/watch"][title]', title ? fakeNode({ attrs: { title } }) : null],
      ["h3", h3 !== undefined ? fakeNode({ text: h3 }) : null],
      ['a[href*="&list=RD"]', mixLink ? link("/watch?v=1&list=RDx") : null],
      ['a[href*="playlist?list"]', playlistLink ? link("/playlist?list=PL1") : null],
    ],
    findAll: [[".ytBadgeShapeHost", badges.map((text) => fakeNode({ text }))]],
    closest: [["ytd-rich-item-renderer", parent]],
  });
  return node;
};
const docWith = (lockups, extra = []) => fakeDocument({ findAll: [["yt-lockup-view-model", lockups], ...extra] });
const removedOf = (...nodes) => nodes.map((node) => node.removed);

test("purgeFeedDistractions: フィード以外のページ・機能がすべて OFF なら何も除去しない", () => {
  const shorts = lockup({ shorts: true });
  const search = setup(["shortsBtn"], { pathname: "/watch", document: docWith([shorts]) });
  search.fns.purgeFeedDistractions();
  const off = setup([], { document: docWith([shorts]) });
  off.fns.purgeFeedDistractions();
  const master = setup(["shortsBtn"], { document: docWith([shorts]) });
  master.fns.active = false;
  master.fns.purgeFeedDistractions();
  assert.deepEqual(removedOf(shorts), [false]);
});

test("purgeFeedDistractions: Shorts リンク・視聴済みのカードは、それぞれの機能が ON のときだけ除去する", () => {
  const shorts = lockup({ shorts: true });
  const watched = lockup({ watched: true });
  const plain = lockup({ title: "t" });
  setup(["shortsBtn"], { document: docWith([shorts, watched, plain]) }).fns.purgeFeedDistractions();
  const afterShortsOnly = removedOf(shorts, watched, plain);
  setup(["watched"], { document: docWith([lockup(), watched]) }).fns.purgeFeedDistractions();
  assert.deepEqual([afterShortsOnly, watched.removed], [[true, false, false], true]);
});

test("purgeFeedDistractions: 除去は親の ytd-rich-item-renderer ごと。親が無い・切れていればカード自身を除去する", () => {
  const parent = fakeNode();
  const detachedParent = fakeNode();
  detachedParent.isConnected = false;
  const withParent = lockup({ shorts: true, parent });
  const withDetached = lockup({ shorts: true, parent: detachedParent });
  const bare = lockup({ shorts: true });
  setup(["shortsBtn"], { document: docWith([withParent, withDetached, bare]) }).fns.purgeFeedDistractions();
  assert.deepEqual([removedOf(parent, detachedParent), removedOf(withParent, withDetached, bare)], [[true, false], [false, true, true]]);
});

test("purgeFeedDistractions: 切り離し済みのカードは判定しない", () => {
  const gone = lockup({ shorts: true });
  gone.isConnected = false;
  setup(["shortsBtn"], { document: docWith([gone]) }).fns.purgeFeedDistractions();
  assert.equal(gone.removed, false);
});

test("purgeFeedDistractions: ブロックリストは登録が1件以上あるときだけ照合し、照合キーが一致したカードを除去する", () => {
  const blocked = lockup({ channel: { href: "/@Blocked", name: "b" } });
  const other = lockup({ channel: { href: "/@other", name: "o" } });
  const empty = setup(["channelBlocklist"], { document: docWith([blocked]) });
  empty.fns.purgeFeedDistractions();
  const ctx = setup(["channelBlocklist"], { document: docWith([blocked, other]) });
  ctx.fns.blockedChannelKeys.add("@blocked");
  ctx.fns.purgeFeedDistractions();
  assert.deepEqual(removedOf(blocked, other), [true, false]);
  assert.equal(empty.fns.blockedChannelKeys.size, 0);
});

test("purgeFeedDistractions: ブロックリストの機能が OFF なら、登録があっても除去しない", () => {
  const blocked = lockup({ channel: { href: "/@blocked", name: "b" } });
  const ctx = setup(["shortsBtn"], { document: docWith([blocked]) });
  ctx.fns.blockedChannelKeys.add("@blocked");
  ctx.fns.purgeFeedDistractions();
  assert.equal(blocked.removed, false);
});

test("purgeFeedDistractions: 海外チャンネル除外は、自国の文字種ではない題名・名前のカードだけを除去する", () => {
  const foreign = lockup({ title: "한국어 영상", channel: { href: "/@kr", name: "채널" } });
  const home = lockup({ title: "日本語のタイトル", channel: { href: "/@jp", name: "チャンネル" } });
  const latin = lockup({ title: "Plain title", channel: { href: "/@en", name: "Channel" } });
  setup(["hideForeignChannels"], { document: docWith([foreign, home, latin]) }).fns.purgeFeedDistractions();
  assert.deepEqual(removedOf(foreign, home, latin), [true, false, false]);
});

test("purgeFeedDistractions: 題名は title 属性、無ければ h3 から取る（相対日付などカード全体の文字は使わない）", () => {
  const byH3 = lockup({ h3: "한국어 영상" });
  const byTitle = lockup({ title: "日本語", h3: "한국어 영상" });
  setup(["hideForeignChannels"], { document: docWith([byH3, byTitle]) }).fns.purgeFeedDistractions();
  assert.deepEqual(removedOf(byH3, byTitle), [true, false]);
});

test("purgeFeedDistractions: バッジの文言でミックス・プレイリスト・ライブ・メンバー限定を判定する", () => {
  const cards = {
    mixJa: lockup({ badges: ["ミックスリスト"] }), mixEn: lockup({ badges: ["Mix"] }),
    playlistJa: lockup({ badges: ["12 本の動画"] }), playlistEn: lockup({ badges: ["1 video"] }),
    liveEn: lockup({ badges: ["LIVE"] }), liveJa: lockup({ badges: ["ライブ"] }), station: lockup({ badges: ["ステーション"] }),
    members: lockup({ badges: ["メンバー限定"] }), membersEn: lockup({ badges: ["Members only"] }), plain: lockup({ badges: ["12:34"] }),
  };
  setup(["mix", "playlist", "live", "membersOnly"], { document: docWith(Object.values(cards)) }).fns.purgeFeedDistractions();
  assert.deepEqual(Object.fromEntries(Object.entries(cards).map(([name, card]) => [name, card.removed])), {
    mixJa: true, mixEn: true, playlistJa: true, playlistEn: true, liveEn: true, liveJa: true, station: true, members: true, membersEn: true, plain: false,
  });
});

test("purgeFeedDistractions: バッジ系は ON にした機能の種類だけを除去する", () => {
  const mix = lockup({ badges: ["Mix"] });
  const playlist = lockup({ badges: ["3 videos"] });
  const live = lockup({ badges: ["LIVE"] });
  const members = lockup({ badges: ["Members only"] });
  setup(["live"], { document: docWith([mix, playlist, live, members]) }).fns.purgeFeedDistractions();
  assert.deepEqual(removedOf(mix, playlist, live, members), [false, false, true, false]);
});

test("purgeFeedDistractions: バッジが無くてもリンクでミックス（&list=RD）とプレイリスト（playlist?list）を判定する", () => {
  const mix = lockup({ mixLink: true });
  const playlist = lockup({ playlistLink: true });
  const none = lockup();
  setup(["mix", "playlist"], { document: docWith([mix, playlist, none]) }).fns.purgeFeedDistractions();
  assert.deepEqual(removedOf(mix, playlist, none), [true, true, false]);
});

test("purgeFeedDistractions: 判定の優先順は Shorts・視聴済み・ブロック・海外・バッジ。1枚のカードは1回だけ除去する", () => {
  const parent = fakeNode();
  let removals = 0;
  const card = lockup({ shorts: true, watched: true, badges: ["LIVE"], parent });
  const original = parent.remove;
  parent.remove = () => { removals++; original(); };
  setup(["shortsBtn", "watched", "live", "mix"], { document: docWith([card]) }).fns.purgeFeedDistractions();
  assert.deepEqual([removals, parent.removed], [1, true]);
});

test("purgeFeedDistractions: ミックス判定はプレイリストより優先し、どちらの機能が OFF でも他方は残す", () => {
  const both = lockup({ badges: ["Mix"], playlistLink: true });
  setup(["playlist"], { document: docWith([both]) }).fns.purgeFeedDistractions();
  const afterPlaylistOnly = both.removed;
  setup(["mix", "playlist"], { document: docWith([both]) }).fns.purgeFeedDistractions();
  assert.deepEqual([afterPlaylistOnly, both.removed], [true, true]);
});

const section = ({ text = "", title, hasChips = false } = {}) => fakeNode({
  text,
  find: [
    ["ytd-chips-shelf-with-video-shelf-renderer", hasChips ? fakeNode() : null],
    ["#title, yt-formatted-string", title === undefined ? null : fakeNode({ text: title })],
    ["ytd-rich-shelf-renderer #rich-shelf-header h2", null],
  ],
});
const sectionDoc = (sections, { chipsSections = sections.filter((s) => s.hasChipsFlag), hasThrows = false } = {}) => fakeDocument({
  findAll: [
    [(selector) => selector.includes(":has("), hasThrows ? () => { throw new SyntaxError(":has"); } : chipsSections],
    ["ytd-rich-section-renderer", sections],
  ],
});

test("purgeFeedDistractions: おすすめセクションは、チップ付きの「その他のトピック」「Topics for you」だけを除去する", () => {
  const topics = section({ text: "その他のトピック", hasChips: true });
  const topicsEn = section({ text: "Topics for you", hasChips: true });
  const otherChips = section({ text: "別の棚", hasChips: true });
  const doc = sectionDoc([topics, topicsEn, otherChips], { chipsSections: [topics, topicsEn, otherChips] });
  setup(["removeFeedSections"], { document: doc }).fns.purgeFeedDistractions();
  assert.deepEqual(removedOf(topics, topicsEn, otherChips), [true, true, false]);
});

test("purgeFeedDistractions: ニュース速報・ゲームルームは見出し要素の文言だけで判定し、本文の語では消さない", () => {
  const news = section({ title: "ニュース速報" });
  const breaking = section({ title: "Breaking news" });
  const game = section({ title: "ゲームルーム" });
  const gameEn = section({ title: "Game Room" });
  const bodyOnly = section({ text: "ニュース速報", title: "おすすめ" });
  const noTitle = section({ text: "ゲームルーム" });
  const doc = sectionDoc([news, breaking, game, gameEn, bodyOnly, noTitle], { chipsSections: [] });
  setup(["removeFeedSections"], { document: doc }).fns.purgeFeedDistractions();
  assert.deepEqual(removedOf(news, breaking, game, gameEn, bodyOnly, noTitle), [true, true, true, true, false, false]);
});

test("purgeFeedDistractions: :has が使えない環境では、チップ付きのセクションを走査し直して同じ文言で除去する", () => {
  const withChips = section({ text: "その他のトピック", hasChips: true });
  const withoutChips = section({ text: "その他のトピック", hasChips: false });
  const doc = sectionDoc([withChips, withoutChips], { hasThrows: true });
  setup(["removeFeedSections"], { document: doc }).fns.purgeFeedDistractions();
  assert.deepEqual(removedOf(withChips, withoutChips), [true, false]);
});

test("purgeFeedDistractions: おすすめセクションの除去は removeFeedSections が ON のときだけ", () => {
  const topics = section({ text: "その他のトピック", hasChips: true });
  const news = section({ title: "ニュース速報" });
  setup(["shortsBtn"], { document: sectionDoc([topics, news], { chipsSections: [topics] }) }).fns.purgeFeedDistractions();
  assert.deepEqual(removedOf(topics, news), [false, false]);
});

test("purgeFeedDistractions: 切り離し済みのセクションは触らない", () => {
  const topics = section({ text: "その他のトピック", hasChips: true });
  const news = section({ title: "ニュース速報" });
  topics.isConnected = false;
  news.isConnected = false;
  setup(["removeFeedSections"], { document: sectionDoc([topics, news], { chipsSections: [topics] }) }).fns.purgeFeedDistractions();
  assert.deepEqual(removedOf(topics, news), [false, false]);
});

const resultsDoc = (tables) => fakeDocument({ findAll: tables });
const ALL_TAG_FLAGS = ["shelf", "cardList", "channel", "reel", "course", "secondary"];

test("removeDistractions: 検索結果以外のページでは何も除去しない", () => {
  const el = fakeNode();
  const doc = resultsDoc([[(selector) => selector.startsWith(":is("), [el]]]);
  setup(ALL_TAG_FLAGS, { pathname: "/", document: doc }).fns.removeDistractions();
  assert.equal(el.removed, false);
});

test("removeDistractions: 個別 renderer 系は ON の機能の分だけを :is() 1回の走査にまとめて除去する", () => {
  const queries = [];
  const el = fakeNode();
  const stale = fakeNode();
  stale.isConnected = false;
  const doc = resultsDoc([[(selector) => { queries.push(selector); return selector.startsWith(":is("); }, [el, stale]]]);
  setup(ALL_TAG_FLAGS, { pathname: "/results", document: doc }).fns.removeDistractions();
  const isQuery = queries.find((q) => q.startsWith(":is("));
  const flags = [["shelf", "ytd-shelf-renderer"], ["cardList", "ytd-horizontal-card-list-renderer"], ["channel", "ytd-channel-renderer"], ["reel", "grid-shelf-view-model"], ["course", ".yt-lockup-view-model--wrapper"], ["secondary", "ytd-secondary-search-container-renderer"]];
  assert.deepEqual([removedOf(el, stale), flags.every(([, part]) => isQuery.includes(part))], [[true, false], true]);
  const only = [];
  setup(["shelf"], { pathname: "/results", document: resultsDoc([[(selector) => { only.push(selector); return false; }, []]]) }).fns.removeDistractions();
  const onlyIs = only.find((q) => q.startsWith(":is("));
  assert.deepEqual([onlyIs.includes("ytd-shelf-renderer"), onlyIs.includes("ytd-channel-renderer"), onlyIs.includes("grid-shelf-view-model")], [true, false, false]);
});

test("removeDistractions: :is() が使えない環境では個別のセレクターへ切り替え、失敗した1つは飛ばして続ける", () => {
  const shelf = fakeNode();
  const channel = fakeNode();
  const doc = resultsDoc([
    [(selector) => selector.startsWith(":is("), () => { throw new SyntaxError("is"); }],
    [(selector) => selector.includes("ytd-shelf-renderer"), [shelf]],
    [(selector) => selector.includes("ytd-two-column-search-results-renderer ytd-channel-renderer") && !selector.includes("ytd-item-section"), [channel]],
  ]);
  setup(["shelf", "cardList", "channel"], { pathname: "/results", document: doc }).fns.removeDistractions();
  assert.deepEqual(removedOf(shelf, channel), [true, true]);
});

const VIDEO_RENDERERS = "#primary ytd-item-section-renderer ytd-video-renderer";
const renderer = ({ shortsLink, badges = [], verified, artist, resume, chapter } = {}) => fakeNode({
  find: [
    ["ytd-thumbnail a#thumbnail[href*='/shorts/']", shortsLink ? fakeNode() : null],
    ['badge-shape[aria-label="Verified"]', verified ? fakeNode() : null],
    ['badge-shape[aria-label="Official Artist Channel"]', artist ? fakeNode() : null],
    ["ytd-thumbnail-overlay-resume-playback-renderer", resume ? fakeNode() : null],
    ["ytd-expandable-metadata-renderer", chapter ? fakeNode() : null],
  ],
  findAll: [["#badges .yt-badge-shape__text, #badges > div > p", badges.map((text) => fakeNode({ text }))]],
});

test("removeDistractions: 動画カードは属性ごとの機能が ON のときだけ、該当する条件で除去する", () => {
  const cards = {
    shorts: renderer({ shortsLink: true }), live: renderer({ badges: [" LIVE "] }), premiere: renderer({ badges: ["x", "PREMIERE"] }),
    verified: renderer({ verified: true }), artist: renderer({ artist: true }), watched: renderer({ resume: true }), chapter: renderer({ chapter: true }),
    plain: renderer({ badges: ["4K"] }),
  };
  const doc = resultsDoc([[VIDEO_RENDERERS, Object.values(cards)]]);
  setup(["shortsBtn", "live", "verified", "artist", "watched", "chapter"], { pathname: "/results", document: doc }).fns.removeDistractions();
  assert.deepEqual(Object.fromEntries(Object.entries(cards).map(([k, c]) => [k, c.removed])), {
    shorts: true, live: true, premiere: true, verified: true, artist: true, watched: true, chapter: true, plain: false,
  });
});

test("removeDistractions: 動画カードの判定は ON にした条件だけを使い、切り離し済みは飛ばす", () => {
  const live = renderer({ badges: ["LIVE"] });
  const verified = renderer({ verified: true });
  const gone = renderer({ verified: true });
  gone.isConnected = false;
  setup(["verified"], { pathname: "/results", document: resultsDoc([[VIDEO_RENDERERS, [live, verified, gone]]]) }).fns.removeDistractions();
  assert.deepEqual(removedOf(live, verified, gone), [false, true, false]);
});

const lockupItem = ({ badges = [], href } = {}) => fakeNode({
  findAll: [[".ytBadgeShapeHost, .yt-badge-shape__text", badges.map((text) => fakeNode({ text }))]],
  find: [['a[href*="list="]', href ? fakeNode({ attrs: { href } }) : null]],
});

test("removeDistractions: プレイリストとミックスはバッジを先に、無ければ list= のリンクで判定する", () => {
  const items = {
    mixBadge: lockupItem({ badges: ["ミックスリスト"] }), playlistBadge: lockupItem({ badges: ["5 videos"] }),
    mixRd: lockupItem({ href: "/watch?v=1&list=RDabc" }), mixRadio: lockupItem({ href: "/watch?v=1&start_radio=1&list=XX" }),
    playlistPath: lockupItem({ href: "/playlist?list=PL1" }), playlistAmp: lockupItem({ href: "/watch?v=1&list=PL2" }),
    plainLink: lockupItem({ href: "/watch?v=1" }), none: lockupItem(),
  };
  const doc = resultsDoc([["yt-lockup-view-model", Object.values(items)]]);
  setup(["playlist", "mix"], { pathname: "/results", document: doc }).fns.removeDistractions();
  assert.deepEqual(Object.fromEntries(Object.entries(items).map(([k, c]) => [k, c.removed])), {
    mixBadge: true, playlistBadge: true, mixRd: true, mixRadio: true, playlistPath: true, playlistAmp: true, plainLink: false, none: false,
  });
});

test("removeDistractions: プレイリストだけ・ミックスだけ ON のときは、もう一方の種類を残す", () => {
  const mix = lockupItem({ badges: ["Mix"] });
  const playlist = lockupItem({ badges: ["2 videos"] });
  setup(["playlist"], { pathname: "/results", document: resultsDoc([["yt-lockup-view-model", [mix, playlist]]]) }).fns.removeDistractions();
  const playlistOnly = removedOf(mix, playlist);
  const mix2 = lockupItem({ badges: ["Mix"] });
  const playlist2 = lockupItem({ badges: ["2 videos"] });
  setup(["mix"], { pathname: "/results", document: resultsDoc([["yt-lockup-view-model", [mix2, playlist2]]]) }).fns.removeDistractions();
  assert.deepEqual([playlistOnly, removedOf(mix2, playlist2)], [[false, true], [true, false]]);
});

test("highlightThumbnails: 検索結果以外・OFF で未装飾なら走査しない", () => {
  let scans = 0;
  const doc = fakeDocument({ findAll: [[() => true, () => { scans++; return []; }]] });
  setup([], { pathname: "/results", document: doc }).fns.highlightThumbnails();
  setup(["highlightThumb"], { pathname: "/", document: doc }).fns.highlightThumbnails();
  assert.equal(scans, 0);
});

test("highlightThumbnails: ON ならダーク/ライトの枠クラスを付け、反対のクラスだけを外し、装飾済みの印を付ける", () => {
  const dark = fakeNode({ classes: ["__cpa-sfx-thumb-light"] });
  const light = fakeNode({ classes: ["__cpa-sfx-thumb-dark"] });
  const doc = fakeDocument({ findAll: [["ytd-video-renderer.style-scope.ytd-item-section-renderer", [dark, light]]] });
  doc.documentElement.attrs.dark = "";
  const ctx = setup(["highlightThumb"], { pathname: "/results", document: doc });
  ctx.fns.highlightThumbnails();
  const root = doc.documentElement;
  assert.deepEqual([dark.classList.list(), light.classList.list(), root.classList.contains("__cpa-sfx-thumb-applied")], [["__cpa-sfx-thumb-dark"], ["__cpa-sfx-thumb-dark"], true]);
});

test("highlightThumbnails: ライトテーマではライト枠を付け、結果が0件なら装飾済みの印を付けない", () => {
  const item = fakeNode();
  const lightDoc = fakeDocument({ findAll: [["ytd-video-renderer.style-scope.ytd-item-section-renderer", [item]]] });
  setup(["highlightThumb"], { pathname: "/results", document: lightDoc }).fns.highlightThumbnails();
  const emptyDoc = fakeDocument({ findAll: [["ytd-video-renderer.style-scope.ytd-item-section-renderer", []]] });
  setup(["highlightThumb"], { pathname: "/results", document: emptyDoc }).fns.highlightThumbnails();
  assert.deepEqual([item.classList.list(), emptyDoc.documentElement.classList.contains("__cpa-sfx-thumb-applied")], [["__cpa-sfx-thumb-light"], false]);
});

test("highlightThumbnails: OFF にしたら装飾済みの枠クラスをすべて外し、印も消す", () => {
  const item = fakeNode({ classes: ["__cpa-sfx-thumb-dark", "__cpa-sfx-thumb-light"] });
  const doc = fakeDocument({ findAll: [["ytd-video-renderer.style-scope.ytd-item-section-renderer", [item]]] });
  doc.documentElement.classList.add("__cpa-sfx-thumb-applied");
  setup([], { pathname: "/results", document: doc }).fns.highlightThumbnails();
  assert.deepEqual([item.classList.list(), doc.documentElement.classList.contains("__cpa-sfx-thumb-applied")], [[], false]);
});
