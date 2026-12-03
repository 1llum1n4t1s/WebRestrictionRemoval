"use strict";
// search-fixer.js の動画フィルタ（フィード側 purgeFeedDistractions / 検索結果側 removeDistractions / サムネ枠 highlightThumbnails）。
// 複合セレクターは解釈せず、セレクター表で答える偽ノード（_search-fixer-harness の fakeNode）で判定の分岐を確かめる。
//
// 押し下げ判定（全 describe 共通）: 残す。3 関数とも search-fixer.js の IIFE 内で DOM を直接走査して除去するため、
// seam 経由の直接呼び出しが最速の層（純粋関数へ下ろせるのは、バッジ文言・題名の判定だけで、src の取り出し候補として報告する）。
// Cases 対応表: 各 describe の先頭コメントに、分岐と it 名の対応を書く。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadSearchFixer, fakeNode, fakeDocument } = require("./_search-fixer-harness");

const SEAM = "{ purgeFeedDistractions, removeDistractions, highlightThumbnails, get active() { return active; }, set active(v) { active = v; }, get features() { return features; }, set features(v) { features = v; }, get blockedChannelKeys() { return blockedChannelKeys; } }";
const METADATA_LINK = /ytLockupMetadataViewModelMetadata/;
const THUMB_ITEMS = "ytd-video-renderer.style-scope.ytd-item-section-renderer";

const setup = (flags, { pathname = "/", document } = {}) => {
  const env = loadSearchFixer({ seam: SEAM, pathname, document: document ?? fakeDocument() });
  env.fns.active = true;
  env.fns.features = Object.fromEntries(flags.map((flag) => [flag, true]));
  return env;
};

/** yt-lockup-view-model の偽物。判定に使う部品を spec で指定する。 */
const lockup = ({ shorts, watched, channel, title, h3, badges = [], mixLink, playlistLink, parent = null } = {}) => {
  const link = (href, text = "") => fakeNode({ attrs: { href }, text });
  return fakeNode({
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
};
const docWith = (lockups, extra = []) => fakeDocument({ findAll: [["yt-lockup-view-model", lockups], ...extra] });
const purge = (flags, cards, options = {}) => setup(flags, { document: docWith(cards), ...options }).fns.purgeFeedDistractions();

describe("purgeFeedDistractions", () => {
  describe("実行条件とカードの除去先", () => {
    // Cases: フィード以外のページ / 機能が全 OFF / マスター OFF / 切り離し済み / 除去先（親あり・親が切れている・親なし）/ 1 枚は 1 回
    it("フィード以外のページでは除去しない", () => {
      const shorts = lockup({ shorts: true });
      purge(["shortsBtn"], [shorts], { pathname: "/watch" });
      assert.equal(shorts.removed, false);
    });

    it("機能がすべて OFF なら除去しない", () => {
      const shorts = lockup({ shorts: true });
      purge([], [shorts]);
      assert.equal(shorts.removed, false);
    });

    it("マスターが OFF なら除去しない", () => {
      const shorts = lockup({ shorts: true });
      const env = setup(["shortsBtn"], { document: docWith([shorts]) });
      env.fns.active = false;
      env.fns.purgeFeedDistractions();
      assert.equal(shorts.removed, false);
    });

    it("切り離し済みのカードは判定しない", () => {
      const gone = lockup({ shorts: true });
      gone.isConnected = false;
      purge(["shortsBtn"], [gone]);
      assert.equal(gone.removed, false);
    });

    it("親の ytd-rich-item-renderer があれば、親ごと除去する", () => {
      const parent = fakeNode();
      const card = lockup({ shorts: true, parent });
      purge(["shortsBtn"], [card]);
      assert.deepEqual([parent.removed, card.removed], [true, false]);
    });

    it("親が切り離されていれば、カード自身を除去する", () => {
      const parent = fakeNode();
      parent.isConnected = false;
      const card = lockup({ shorts: true, parent });
      purge(["shortsBtn"], [card]);
      assert.deepEqual([parent.removed, card.removed], [false, true]);
    });

    it("親が無ければ、カード自身を除去する", () => {
      const card = lockup({ shorts: true });
      purge(["shortsBtn"], [card]);
      assert.equal(card.removed, true);
    });

    it("複数の条件に当たるカードも、除去は 1 回だけ", () => {
      const parent = fakeNode();
      let removals = 0;
      const original = parent.remove;
      parent.remove = () => { removals++; original(); };
      purge(["shortsBtn", "watched", "live", "mix"], [lockup({ shorts: true, watched: true, badges: ["LIVE"], parent })]);
      assert.equal(removals, 1);
    });
  });

  describe("Shorts・視聴済み", () => {
    // Cases: Shorts リンク（機能 ON・OFF）/ 視聴済み（機能 ON・OFF）/ どちらでもない
    it("Shorts リンクのカードは shortsBtn が ON なら除去する", () => {
      const shorts = lockup({ shorts: true });
      purge(["shortsBtn"], [shorts]);
      assert.equal(shorts.removed, true);
    });

    it("Shorts リンクのカードは shortsBtn が OFF なら残す", () => {
      const shorts = lockup({ shorts: true });
      purge(["watched"], [shorts]);
      assert.equal(shorts.removed, false);
    });

    it("視聴済みのカードは watched が ON なら除去する", () => {
      const watched = lockup({ watched: true });
      purge(["watched"], [watched]);
      assert.equal(watched.removed, true);
    });

    it("視聴済みのカードは watched が OFF なら残す", () => {
      const watched = lockup({ watched: true });
      purge(["shortsBtn"], [watched]);
      assert.equal(watched.removed, false);
    });

    it("どちらでもないカードは残す", () => {
      const plain = lockup({ title: "t" });
      purge(["shortsBtn", "watched"], [plain]);
      assert.equal(plain.removed, false);
    });
  });

  describe("ブロックリスト", () => {
    // Cases: 登録なし（照合しない）/ 一致（大文字小文字違い）/ 不一致 / 機能 OFF
    it("登録が 1 件も無ければ、カードを除去しない", () => {
      const card = lockup({ channel: { href: "/@Blocked", name: "b" } });
      purge(["channelBlocklist"], [card]);
      assert.equal(card.removed, false);
    });

    it("照合キーが一致するカードを除去する（大文字小文字は区別しない）", () => {
      const blocked = lockup({ channel: { href: "/@Blocked", name: "b" } });
      const env = setup(["channelBlocklist"], { document: docWith([blocked]) });
      env.fns.blockedChannelKeys.add("@blocked");
      env.fns.purgeFeedDistractions();
      assert.equal(blocked.removed, true);
    });

    it("登録があっても、別チャンネルのカードは残す", () => {
      const other = lockup({ channel: { href: "/@other", name: "o" } });
      const env = setup(["channelBlocklist"], { document: docWith([other]) });
      env.fns.blockedChannelKeys.add("@blocked");
      env.fns.purgeFeedDistractions();
      assert.equal(other.removed, false);
    });

    it("機能が OFF なら、登録があっても除去しない", () => {
      const blocked = lockup({ channel: { href: "/@blocked", name: "b" } });
      const env = setup(["shortsBtn"], { document: docWith([blocked]) });
      env.fns.blockedChannelKeys.add("@blocked");
      env.fns.purgeFeedDistractions();
      assert.equal(blocked.removed, false);
    });
  });

  describe("海外チャンネル除外", () => {
    // Cases: 他国の文字種 / 自国の文字種 / 判定できない（ラテン文字）/ 題名は title 属性を優先 / 無ければ h3
    it("題名・名前が他国の文字種のカードを除去する", () => {
      const foreign = lockup({ title: "한국어 영상", channel: { href: "/@kr", name: "채널" } });
      purge(["hideForeignChannels"], [foreign]);
      assert.equal(foreign.removed, true);
    });

    it("自国の文字種のカードは残す", () => {
      const home = lockup({ title: "日本語のタイトル", channel: { href: "/@jp", name: "チャンネル" } });
      purge(["hideForeignChannels"], [home]);
      assert.equal(home.removed, false);
    });

    it("文字種で決まらない（ラテン文字）カードは残す", () => {
      const latin = lockup({ title: "Plain title", channel: { href: "/@en", name: "Channel" } });
      purge(["hideForeignChannels"], [latin]);
      assert.equal(latin.removed, false);
    });

    it("題名は title 属性が無ければ h3 から取る", () => {
      const byH3 = lockup({ h3: "한국어 영상" });
      purge(["hideForeignChannels"], [byH3]);
      assert.equal(byH3.removed, true);
    });

    it("題名は title 属性を優先し、h3 の文字は使わない", () => {
      const byTitle = lockup({ title: "日本語", h3: "한국어 영상" });
      purge(["hideForeignChannels"], [byTitle]);
      assert.equal(byTitle.removed, false);
    });
  });

  describe("バッジ・リンクによる種類の判定", () => {
    // Cases: ミックス（ja・en）/ プレイリスト（ja・en）/ ライブ（en・ja・ステーション）/ メンバー限定（ja・en）/
    //        無関係のバッジ / ON にした種類だけ / リンクでミックス・プレイリスト / ミックス優先
    const flagsOf = { mix: ["mix"], playlist: ["playlist"], live: ["live"], members: ["membersOnly"] };
    for (const [kind, badge] of [
      ["mix", "ミックスリスト"], ["mix", "Mix"],
      ["playlist", "12 本の動画"], ["playlist", "1 video"],
      ["live", "LIVE"], ["live", "ライブ"], ["live", "ステーション"],
      ["members", "メンバー限定"], ["members", "Members only"],
    ]) {
      it(`バッジ「${badge}」のカードは ${kind} が ON なら除去する`, () => {
        const card = lockup({ badges: [badge] });
        purge(flagsOf[kind], [card]);
        assert.equal(card.removed, true);
      });
    }

    it("無関係なバッジ（再生時間）のカードは残す", () => {
      const plain = lockup({ badges: ["12:34"] });
      purge(["mix", "playlist", "live", "membersOnly"], [plain]);
      assert.equal(plain.removed, false);
    });

    for (const [kind, badge] of [["mix", "Mix"], ["playlist", "3 videos"], ["members", "Members only"]]) {
      it(`live だけ ON なら、${kind} のバッジのカードは残す`, () => {
        const card = lockup({ badges: [badge] });
        purge(["live"], [card]);
        assert.equal(card.removed, false);
      });
    }

    it("live だけ ON なら、ライブのバッジのカードは除去する", () => {
      const live = lockup({ badges: ["LIVE"] });
      purge(["live"], [live]);
      assert.equal(live.removed, true);
    });

    it("バッジが無くても、&list=RD のリンクはミックスとして除去する", () => {
      const mix = lockup({ mixLink: true });
      purge(["mix"], [mix]);
      assert.equal(mix.removed, true);
    });

    it("バッジが無くても、playlist?list のリンクはプレイリストとして除去する", () => {
      const playlist = lockup({ playlistLink: true });
      purge(["playlist"], [playlist]);
      assert.equal(playlist.removed, true);
    });

    it("バッジもリンクも無いカードは残す", () => {
      const none = lockup();
      purge(["mix", "playlist"], [none]);
      assert.equal(none.removed, false);
    });

    it("ミックスとプレイリストの両方に当たるカードは、playlist だけ ON でも除去する", () => {
      const both = lockup({ badges: ["Mix"], playlistLink: true });
      purge(["playlist"], [both]);
      assert.equal(both.removed, true);
    });

    it("ミックスとプレイリストの両方に当たるカードは、mix だけ ON でも除去する", () => {
      const both = lockup({ badges: ["Mix"], playlistLink: true });
      purge(["mix"], [both]);
      assert.equal(both.removed, true);
    });
  });

  describe("おすすめセクション", () => {
    // Cases: チップ付き「その他のトピック」「Topics for you」/ チップ付きでも別の棚は残す / 見出し要素の文言（ニュース速報・Breaking news・ゲームルーム・Game Room）/
    //        本文だけの語・見出し要素なしは残す / :has が使えない環境 / removeFeedSections が OFF / 切り離し済み
    const section = ({ text = "", title, hasChips = false } = {}) => fakeNode({
      text,
      find: [
        ["ytd-chips-shelf-with-video-shelf-renderer", hasChips ? fakeNode() : null],
        ["#title, yt-formatted-string", title === undefined ? null : fakeNode({ text: title })],
        ["ytd-rich-shelf-renderer #rich-shelf-header h2", null],
      ],
    });
    const sectionDoc = (sections, { chipsSections = [], hasThrows = false } = {}) => fakeDocument({
      findAll: [
        [(selector) => selector.includes(":has("), hasThrows ? () => { throw new SyntaxError(":has"); } : chipsSections],
        ["ytd-rich-section-renderer", sections],
      ],
    });
    const purgeSections = (sections, options, flags = ["removeFeedSections"]) => setup(flags, { document: sectionDoc(sections, options) }).fns.purgeFeedDistractions();

    for (const text of ["その他のトピック", "Topics for you"]) {
      it(`チップ付きの「${text}」は除去する`, () => {
        const topics = section({ text, hasChips: true });
        purgeSections([topics], { chipsSections: [topics] });
        assert.equal(topics.removed, true);
      });
    }

    it("チップ付きでも、別の文言の棚は残す", () => {
      const other = section({ text: "別の棚", hasChips: true });
      purgeSections([other], { chipsSections: [other] });
      assert.equal(other.removed, false);
    });

    for (const title of ["ニュース速報", "Breaking news", "ゲームルーム", "Game Room"]) {
      it(`見出し要素が「${title}」のセクションは除去する`, () => {
        const target = section({ title });
        purgeSections([target]);
        assert.equal(target.removed, true);
      });
    }

    it("本文にだけ「ニュース速報」があり、見出しが別なら残す", () => {
      const bodyOnly = section({ text: "ニュース速報", title: "おすすめ" });
      purgeSections([bodyOnly]);
      assert.equal(bodyOnly.removed, false);
    });

    it("見出し要素が無く、本文にだけ「ゲームルーム」があるなら残す", () => {
      const noTitle = section({ text: "ゲームルーム" });
      purgeSections([noTitle]);
      assert.equal(noTitle.removed, false);
    });

    it(":has が使えない環境では、チップ付きのセクションを走査し直して除去する", () => {
      const withChips = section({ text: "その他のトピック", hasChips: true });
      purgeSections([withChips], { hasThrows: true });
      assert.equal(withChips.removed, true);
    });

    it(":has が使えない環境でも、チップの無いセクションは残す", () => {
      const withoutChips = section({ text: "その他のトピック", hasChips: false });
      purgeSections([withoutChips], { hasThrows: true });
      assert.equal(withoutChips.removed, false);
    });

    it("removeFeedSections が OFF ならチップ付きのセクションを除去しない", () => {
      const topics = section({ text: "その他のトピック", hasChips: true });
      purgeSections([topics], { chipsSections: [topics] }, ["shortsBtn"]);
      assert.equal(topics.removed, false);
    });

    it("removeFeedSections が OFF なら見出し一致のセクションも除去しない", () => {
      const news = section({ title: "ニュース速報" });
      purgeSections([news], {}, ["shortsBtn"]);
      assert.equal(news.removed, false);
    });

    it("切り離し済みのチップ付きセクションは触らない", () => {
      const topics = section({ text: "その他のトピック", hasChips: true });
      topics.isConnected = false;
      purgeSections([topics], { chipsSections: [topics] });
      assert.equal(topics.removed, false);
    });

    it("切り離し済みの見出し一致セクションは触らない", () => {
      const news = section({ title: "ニュース速報" });
      news.isConnected = false;
      purgeSections([news]);
      assert.equal(news.removed, false);
    });
  });
});

describe("removeDistractions", () => {
  const resultsDoc = (tables) => fakeDocument({ findAll: tables });
  const ALL_TAG_FLAGS = ["shelf", "cardList", "channel", "reel", "course", "secondary"];
  const IS_PARTS = {
    shelf: "ytd-shelf-renderer", cardList: "ytd-horizontal-card-list-renderer", channel: "ytd-channel-renderer",
    reel: "grid-shelf-view-model", course: ".yt-lockup-view-model--wrapper", secondary: "ytd-secondary-search-container-renderer",
  };
  const isQueryOf = (flags) => {
    const queries = [];
    setup(flags, { pathname: "/results", document: resultsDoc([[(selector) => { queries.push(selector); return false; }, []]]) }).fns.removeDistractions();
    return queries.find((query) => query.startsWith(":is("));
  };
  const removeBy = (flags, tables) => setup(flags, { pathname: "/results", document: resultsDoc(tables) }).fns.removeDistractions();

  describe("個別 renderer 系", () => {
    // Cases: 検索結果以外 / 全機能 ON の :is() 1 回 / 機能ごとの部品（6 種）/ 切り離し済み / :is() 不可の個別セレクター切替・失敗した 1 つは飛ばす
    it("検索結果以外のページでは除去しない", () => {
      const el = fakeNode();
      setup(ALL_TAG_FLAGS, { pathname: "/", document: resultsDoc([[(selector) => selector.startsWith(":is("), [el]]]) }).fns.removeDistractions();
      assert.equal(el.removed, false);
    });

    it(":is() の走査で見つかった要素を除去する", () => {
      const el = fakeNode();
      removeBy(ALL_TAG_FLAGS, [[(selector) => selector.startsWith(":is("), [el]]]);
      assert.equal(el.removed, true);
    });

    it("切り離し済みの要素は除去しない", () => {
      const stale = fakeNode();
      stale.isConnected = false;
      removeBy(ALL_TAG_FLAGS, [[(selector) => selector.startsWith(":is("), [stale]]]);
      assert.equal(stale.removed, false);
    });

    for (const [flag, part] of Object.entries(IS_PARTS)) {
      it(`${flag} だけ ON なら、:is() に ${part} だけを含める`, () => {
        const isQuery = isQueryOf([flag]);
        assert.deepEqual(Object.values(IS_PARTS).filter((other) => isQuery.includes(other)), [part]);
      });
    }

    it("全機能 ON なら、すべての部品を 1 回の :is() にまとめる", () => {
      const isQuery = isQueryOf(ALL_TAG_FLAGS);
      assert.deepEqual(Object.values(IS_PARTS).filter((part) => isQuery.includes(part)), Object.values(IS_PARTS));
    });

    it(":is() が使えない環境では、個別のセレクターへ切り替える", () => {
      const shelf = fakeNode();
      removeBy(["shelf"], [
        [(selector) => selector.startsWith(":is("), () => { throw new SyntaxError("is"); }],
        [(selector) => selector.includes("ytd-shelf-renderer"), [shelf]],
      ]);
      assert.equal(shelf.removed, true);
    });

    it(":is() が使えない環境で個別セレクターが 1 つ失敗しても、次のセレクターを続ける", () => {
      const channel = fakeNode();
      removeBy(["shelf", "channel"], [
        [(selector) => selector.startsWith(":is("), () => { throw new SyntaxError("is"); }],
        [(selector) => selector.includes("ytd-shelf-renderer"), () => { throw new SyntaxError("shelf"); }],
        [(selector) => selector.includes("ytd-two-column-search-results-renderer ytd-channel-renderer") && !selector.includes("ytd-item-section"), [channel]],
      ]);
      assert.equal(channel.removed, true);
    });
  });

  describe("動画カード", () => {
    // Cases: Shorts・LIVE・PREMIERE（前後に別バッジ）・認証済み・公式アーティスト・視聴済み・チャプター / 無関係のバッジ / ON の条件だけ / 切り離し済み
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
    const removeCard = (flags, card) => removeBy(flags, [[VIDEO_RENDERERS, [card]]]);

    for (const [name, flag, spec] of [
      ["Shorts リンク", "shortsBtn", { shortsLink: true }],
      ["LIVE バッジ（前後の空白あり）", "live", { badges: [" LIVE "] }],
      ["PREMIERE バッジ（別のバッジと並ぶ）", "live", { badges: ["x", "PREMIERE"] }],
      ["認証済みバッジ", "verified", { verified: true }],
      ["公式アーティストバッジ", "artist", { artist: true }],
      ["再生途中のオーバーレイ", "watched", { resume: true }],
      ["チャプター", "chapter", { chapter: true }],
    ]) {
      it(`${name} のカードは ${flag} が ON なら除去する`, () => {
        const card = renderer(spec);
        removeCard([flag], card);
        assert.equal(card.removed, true);
      });
    }

    it("無関係なバッジのカードは残す", () => {
      const plain = renderer({ badges: ["4K"] });
      removeCard(["shortsBtn", "live", "verified", "artist", "watched", "chapter"], plain);
      assert.equal(plain.removed, false);
    });

    it("ON にしていない条件のカードは残す", () => {
      const live = renderer({ badges: ["LIVE"] });
      removeCard(["verified"], live);
      assert.equal(live.removed, false);
    });

    it("切り離し済みのカードは、条件に当たっても飛ばす", () => {
      const gone = renderer({ verified: true });
      gone.isConnected = false;
      removeCard(["verified"], gone);
      assert.equal(gone.removed, false);
    });
  });

  describe("プレイリスト・ミックス（yt-lockup-view-model）", () => {
    // Cases: バッジ（ミックス・プレイリスト）/ バッジが無ければ list= のリンク（RD・start_radio・playlist パス・list=PL）/ 無関係のリンク・なし / 片方だけ ON
    const lockupItem = ({ badges = [], href } = {}) => fakeNode({
      findAll: [[".ytBadgeShapeHost, .yt-badge-shape__text", badges.map((text) => fakeNode({ text }))]],
      find: [['a[href*="list="]', href ? fakeNode({ attrs: { href } }) : null]],
    });
    const removeItem = (flags, item) => removeBy(flags, [["yt-lockup-view-model", [item]]]);

    for (const [name, flags, spec] of [
      ["ミックスのバッジ", ["mix"], { badges: ["ミックスリスト"] }],
      ["プレイリストのバッジ", ["playlist"], { badges: ["5 videos"] }],
      ["&list=RD のリンク", ["mix"], { href: "/watch?v=1&list=RDabc" }],
      ["start_radio のリンク", ["mix"], { href: "/watch?v=1&start_radio=1&list=XX" }],
      ["playlist?list のリンク", ["playlist"], { href: "/playlist?list=PL1" }],
      ["watch の &list=PL のリンク", ["playlist"], { href: "/watch?v=1&list=PL2" }],
    ]) {
      it(`${name} は、対応する機能が ON なら除去する`, () => {
        const item = lockupItem(spec);
        removeItem(flags, item);
        assert.equal(item.removed, true);
      });
    }

    it("list= の無いリンクは残す", () => {
      const plain = lockupItem({ href: "/watch?v=1" });
      removeItem(["playlist", "mix"], plain);
      assert.equal(plain.removed, false);
    });

    it("バッジもリンクも無ければ残す", () => {
      const none = lockupItem();
      removeItem(["playlist", "mix"], none);
      assert.equal(none.removed, false);
    });

    it("playlist だけ ON なら、ミックスは残す", () => {
      const mix = lockupItem({ badges: ["Mix"] });
      removeItem(["playlist"], mix);
      assert.equal(mix.removed, false);
    });

    it("playlist だけ ON なら、プレイリストは除去する", () => {
      const playlist = lockupItem({ badges: ["2 videos"] });
      removeItem(["playlist"], playlist);
      assert.equal(playlist.removed, true);
    });

    it("mix だけ ON なら、プレイリストは残す", () => {
      const playlist = lockupItem({ badges: ["2 videos"] });
      removeItem(["mix"], playlist);
      assert.equal(playlist.removed, false);
    });

    it("mix だけ ON なら、ミックスは除去する", () => {
      const mix = lockupItem({ badges: ["Mix"] });
      removeItem(["mix"], mix);
      assert.equal(mix.removed, true);
    });
  });
});

describe("highlightThumbnails", () => {
  // Cases: 検索結果以外 / OFF で未装飾 / ダーク・ライトの枠クラス / 反対のクラスだけを外す / 装飾済みの印 / 結果 0 件は印を付けない / OFF で全クラスと印を外す
  const thumbDoc = (items, { dark = false } = {}) => {
    const doc = fakeDocument({ findAll: [[THUMB_ITEMS, items]] });
    if (dark) doc.documentElement.attrs.dark = "";
    return doc;
  };
  const highlight = (flags, doc, pathname = "/results") => setup(flags, { pathname, document: doc }).fns.highlightThumbnails();

  it("検索結果以外のページでは走査しない", () => {
    let scans = 0;
    highlight(["highlightThumb"], fakeDocument({ findAll: [[() => true, () => { scans++; return []; }]] }), "/");
    assert.equal(scans, 0);
  });

  it("OFF で未装飾なら走査しない", () => {
    let scans = 0;
    highlight([], fakeDocument({ findAll: [[() => true, () => { scans++; return []; }]] }));
    assert.equal(scans, 0);
  });

  it("ダークテーマでは、ダーク枠のクラスを付ける", () => {
    const item = fakeNode();
    highlight(["highlightThumb"], thumbDoc([item], { dark: true }));
    assert.deepEqual(item.classList.list(), ["__cpa-sfx-thumb-dark"]);
  });

  it("ダークテーマでは、反対のライト枠のクラスだけを外す", () => {
    const item = fakeNode({ classes: ["__cpa-sfx-thumb-light"] });
    highlight(["highlightThumb"], thumbDoc([item], { dark: true }));
    assert.deepEqual(item.classList.list(), ["__cpa-sfx-thumb-dark"]);
  });

  it("ダークテーマで既にダーク枠なら、そのまま 1 つだけ持つ", () => {
    const item = fakeNode({ classes: ["__cpa-sfx-thumb-dark"] });
    highlight(["highlightThumb"], thumbDoc([item], { dark: true }));
    assert.deepEqual(item.classList.list(), ["__cpa-sfx-thumb-dark"]);
  });

  it("ライトテーマでは、ライト枠のクラスを付ける", () => {
    const item = fakeNode();
    highlight(["highlightThumb"], thumbDoc([item]));
    assert.deepEqual(item.classList.list(), ["__cpa-sfx-thumb-light"]);
  });

  it("ライトテーマでは、反対のダーク枠のクラスだけを外す", () => {
    const item = fakeNode({ classes: ["__cpa-sfx-thumb-dark"] });
    highlight(["highlightThumb"], thumbDoc([item]));
    assert.deepEqual(item.classList.list(), ["__cpa-sfx-thumb-light"]);
  });

  it("結果があれば、装飾済みの印を付ける", () => {
    const doc = thumbDoc([fakeNode()]);
    highlight(["highlightThumb"], doc);
    assert.equal(doc.documentElement.classList.contains("__cpa-sfx-thumb-applied"), true);
  });

  it("結果が 0 件なら、装飾済みの印を付けない", () => {
    const doc = thumbDoc([]);
    highlight(["highlightThumb"], doc);
    assert.equal(doc.documentElement.classList.contains("__cpa-sfx-thumb-applied"), false);
  });

  it("OFF にしたら、装飾済みの枠クラスをすべて外す", () => {
    const item = fakeNode({ classes: ["__cpa-sfx-thumb-dark", "__cpa-sfx-thumb-light"] });
    const doc = thumbDoc([item]);
    doc.documentElement.classList.add("__cpa-sfx-thumb-applied");
    highlight([], doc);
    assert.deepEqual(item.classList.list(), []);
  });

  it("OFF にしたら、装飾済みの印も消す", () => {
    const doc = thumbDoc([fakeNode()]);
    doc.documentElement.classList.add("__cpa-sfx-thumb-applied");
    highlight([], doc);
    assert.equal(doc.documentElement.classList.contains("__cpa-sfx-thumb-applied"), false);
  });
});
