"use strict";
// search-fixer.js のチャンネル単位の除外（ブロックリストの登録ボタン・海外チャンネル除外・about 取得の待ち行列）。
// 一覧の storage 通知と500件上限は search-fixer-blocked-channels.test.js が持つ。ここは各関数の分岐を直接確かめる。
//
// 押し下げ判定（全 describe 共通）: 残す。対象は search-fixer.js の IIFE 内関数で、seam 経由の直接呼び出しが
// 最速の層（vm 全体を動かす層より下）。cccc 基準で low の ensureBlockButton・pump/abortForeignCountryFetch は
// 既存の分岐を残すだけにして、新規の網羅は足さない（max はそれぞれ 4・4・1）。
// Cases 対応表（非 low の関数ごとの it 名）は各 describe の先頭コメントに書く。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadSearchFixer, fakeNode, fakeDocument } = require("./_search-fixer-harness");
const { SearchFixer } = require("./_load-actions");

const SEAM = `{
  getForeignHomeInfo, readForeignCache, enqueueForeignCountryFetch, fetchChannelOrigin, pumpForeignCountryFetch, abortForeignCountryFetch,
  applyForeignChannelFilter, applyChannelBlocklist, resolveChannelInfo, ensureBlockButton, onBlockButtonClick, removeAllBlockButtons,
  get active() { return active; }, set active(v) { active = v; }, get features() { return features; }, set features(v) { features = v; },
  get blockedChannelKeys() { return blockedChannelKeys; },
  get foreignFetchBudgetUsed() { return foreignFetchBudgetUsed; }, set foreignFetchBudgetUsed(v) { foreignFetchBudgetUsed = v; },
  get foreignFetchQueue() { return foreignFetchQueue; }, get foreignFetchInFlight() { return foreignFetchInFlight; },
  get foreignOriginCache() { return foreignOriginCache; }
}`;
const BTN = "__cpa-sfx-block-btn";
const CACHE_PREFIX = SearchFixer.FOREIGN_CACHE_PREFIX;
const NOW = 1_700_000_000_000;
const WEEK = SearchFixer.FOREIGN_CACHE_TTL_MS;
const never = () => new Promise(() => {});

const setup = (flags, options = {}) => {
  // 起動時に呼ばれる API（onMessage・storage）を、指定された chrome にも足す。
  if (options.chrome) {
    const { runtime, i18n } = options.chrome;
    runtime.onMessage ??= { addListener() {} };
    options.chrome.i18n = i18n ?? { getMessage: (key) => key };
    options.chrome.storage ??= { local: { get: () => never(), set: () => Promise.resolve() }, onChanged: { addListener() {} } };
  }
  const env = loadSearchFixer({ seam: SEAM, pathname: "/results", ...options });
  env.fns.active = true;
  env.fns.features = Object.fromEntries(flags.map((flag) => [flag, true]));
  return env;
};

const link = (href, text = "") => fakeNode({ attrs: { href }, text });
const warnings = () => {
  const calls = [];
  const original = console.warn;
  console.warn = (...args) => calls.push(args);
  return { calls, restore: () => { console.warn = original; } };
};
/** 保留中の microtask（fetch の解決 → text() → finally）を実時間を待たずに流し切る。 */
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe("resolveChannelInfo", () => {
  // Cases: 表示中の名前 / 全て非表示なら先頭 / 名前要素なしは #main-link / 名前要素にリンクなしも #main-link /
  //        名前の取り方（リンクの文字・#text・key）/ key が取れない / リンクが無い
  const infoOf = (card) => setup([]).fns.resolveChannelInfo(card);

  it("非表示と表示中の名前があれば、表示中のリンクから key・名前・挿入先を解決する", () => {
    const hiddenName = fakeNode({ offsetParent: null, find: [["a[href]", link("/@hidden", "H")]] });
    const visibleName = fakeNode({ offsetParent: {}, find: [["a[href]", link("/@Visible", " Visible Name ")]] });
    const info = infoOf(fakeNode({ findAll: [["ytd-channel-name", [hiddenName, visibleName]]] }));
    assert.deepEqual({ key: info.key, name: info.name }, { key: "@visible", name: "Visible Name" });
    assert.equal(info.channelName, visibleName);
  });

  it("名前がすべて非表示なら先頭を使う", () => {
    const first = fakeNode({ offsetParent: null, find: [["a[href]", link("/@first", "First")]] });
    const second = fakeNode({ offsetParent: null, find: [["a[href]", link("/@second", "Second")]] });
    const info = infoOf(fakeNode({ findAll: [["ytd-channel-name", [first, second]]] }));
    assert.deepEqual({ key: info.key, name: info.name }, { key: "@first", name: "First" });
    assert.equal(info.channelName, first);
  });

  it("チャンネル名要素が無ければ #main-link を挿入先に代用する", () => {
    const main = link("/@main", "Main");
    const info = infoOf(fakeNode({ findAll: [["ytd-channel-name", []]], find: [["#main-link[href]", main]] }));
    assert.deepEqual({ key: info.key, name: info.name }, { key: "@main", name: "Main" });
    assert.equal(info.channelName, main);
  });

  it("チャンネル名要素に a[href] が無ければ #main-link から key を取り、挿入先は名前要素のまま", () => {
    const nameEl = fakeNode({ offsetParent: {} });
    const info = infoOf(fakeNode({ findAll: [["ytd-channel-name", [nameEl]]], find: [["#main-link[href]", link("/@main", "Main")]] }));
    assert.deepEqual({ key: info.key, name: info.name }, { key: "@main", name: "Main" });
    assert.equal(info.channelName, nameEl);
  });

  it("リンクの文字が空なら #text の名前を使う", () => {
    const nameEl = fakeNode({ find: [["a[href]", link("/@blank", "  ")]], offsetParent: {} });
    const card = fakeNode({ findAll: [["ytd-channel-name", [nameEl]]], find: [["#text.ytd-channel-name", fakeNode({ text: " Shown " })]] });
    assert.equal(infoOf(card).name, "Shown");
  });

  it("リンクの文字も #text も無ければ key を名前にする", () => {
    const nameEl = fakeNode({ find: [["a[href]", link("/@blank", "  ")]], offsetParent: {} });
    assert.equal(infoOf(fakeNode({ findAll: [["ytd-channel-name", [nameEl]]] })).name, "@blank");
  });

  it("リンクがチャンネルを指していなければ null", () => {
    const nameEl = fakeNode({ offsetParent: {}, find: [["a[href]", link("/watch?v=1", "x")]] });
    assert.equal(infoOf(fakeNode({ findAll: [["ytd-channel-name", [nameEl]]] })), null);
  });

  it("リンクが無ければ null", () => {
    assert.equal(infoOf(fakeNode({ findAll: [["ytd-channel-name", []]] })), null);
  });
});

describe("ensureBlockButton", () => {
  // 判定: low（max 4）。既存の分岐を全体比較で残す。
  const hostWith = (existing = null) => {
    const inserted = [];
    const host = fakeNode({ find: [[`:scope > .${BTN}`, existing]] });
    const channelName = fakeNode({ parentElement: host, insertAdjacentElement: (where, el) => inserted.push([where, el]) });
    return { host, channelName, inserted };
  };
  const buttonDocument = () => {
    const created = [];
    const doc = fakeDocument({
      createElement: (tag) => {
        const el = fakeNode({ tagName: tag, dataset: {}, addEventListener(type, fn) { (this.listeners ??= []).push([type, fn]); } });
        created.push(el);
        return el;
      },
    });
    return { doc, created };
  };
  const live = (getMessage) => ({ runtime: { id: "x" }, i18n: { getMessage } });

  it("ボタンを新規に作り、key と名前を dataset に持たせる", () => {
    const { doc, created } = buttonDocument();
    const env = setup([], { document: doc, chrome: live((key) => (key === "sfBlockChannelBtnTitle" ? "Hide it" : "")) });
    env.fns.ensureBlockButton({ key: "@k", name: "Kay", channelName: hostWith().channelName });
    const [button] = created;
    assert.deepEqual({
      type: button.type, className: button.className, textContent: button.textContent, title: button.title,
      ariaLabel: button.getAttribute("aria-label"), dataset: button.dataset, listeners: button.listeners.map(([type]) => type),
    }, { type: "button", className: BTN, textContent: "🚫", title: "Hide it", ariaLabel: "Hide it", dataset: { cpaChannelKey: "@k", cpaChannelName: "Kay" }, listeners: ["click"] });
  });

  it("新規ボタンはチャンネル名の直後へ置く", () => {
    const { doc, created } = buttonDocument();
    const env = setup([], { document: doc, chrome: live(() => "") });
    const { channelName, inserted } = hostWith();
    env.fns.ensureBlockButton({ key: "@k", name: "Kay", channelName });
    assert.deepEqual(inserted, [["afterend", created[0]]]);
  });

  it("文言が無ければ英語の既定を title にする", () => {
    const { doc, created } = buttonDocument();
    const env = setup([], { document: doc, chrome: live(() => "") });
    env.fns.ensureBlockButton({ key: "@a", name: "A", channelName: hostWith().channelName });
    assert.equal(created[0].title, "Hide this channel from search results");
  });

  it("既にボタンがあれば作り直さず、dataset だけを更新する", () => {
    const { doc, created } = buttonDocument();
    const env = setup([], { document: doc, chrome: live(() => "") });
    const existing = fakeNode({ dataset: { cpaChannelKey: "@old" } });
    const { channelName, inserted } = hostWith(existing);
    env.fns.ensureBlockButton({ key: "@b", name: "B", channelName });
    assert.deepEqual(existing.dataset, { cpaChannelKey: "@b", cpaChannelName: "B" });
    assert.deepEqual([created.length, inserted.length], [0, 0]);
  });

  it("挿入先の親が無ければ何も作らない", () => {
    const { doc, created } = buttonDocument();
    setup([], { document: doc }).fns.ensureBlockButton({ key: "@a", name: "A", channelName: fakeNode({ parentElement: null }) });
    assert.equal(created.length, 0);
  });

  it("拡張機能が失効していれば何も作らない", () => {
    const { doc, created } = buttonDocument();
    const env = setup([], { document: doc, chrome: { runtime: {}, i18n: { getMessage: () => "" } } });
    const { channelName, inserted } = hostWith();
    env.fns.ensureBlockButton({ key: "@a", name: "A", channelName });
    assert.deepEqual([created.length, inserted.length], [0, 0]);
  });
});

describe("applyChannelBlocklist", () => {
  // Cases: OFF（ボタンを全撤去）/ 登録済みを除去 / 未登録にボタン注入 / 切り離し済みを飛ばす /
  //        key が取れないカードを飛ばす / 判定の間に切り離されたカード / 走査の例外を握りつぶす
  const channelCard = (handle) => {
    const inserted = [];
    const nameEl = fakeNode({ offsetParent: {}, find: [["a[href]", link(`/${handle}`, handle)]], parentElement: null });
    nameEl.parentElement = fakeNode({ find: [[`:scope > .${BTN}`, null]] });
    nameEl.insertAdjacentElement = (where, el) => inserted.push([where, el]);
    const card = fakeNode({ findAll: [["ytd-channel-name", [nameEl]]] });
    card.inserted = inserted;
    return card;
  };
  const listingDoc = (cards, buttons = []) => fakeDocument({
    findAll: [[`.${BTN}`, buttons], [/#primary ytd-item-section-renderer ytd-video-renderer, /, cards]],
    createElement: () => fakeNode({ dataset: {}, addEventListener() {} }),
  });

  it("機能が OFF なら、注入済みのボタンをすべて外す", () => {
    const buttons = [fakeNode(), fakeNode()];
    setup([], { document: listingDoc([], buttons) }).fns.applyChannelBlocklist();
    assert.deepEqual(buttons.map((b) => b.removed), [true, true]);
  });

  it("登録済みチャンネルのカードを除去し、ボタンは付けない", () => {
    const blocked = channelCard("@blocked");
    const env = setup(["channelBlocklist"], { document: listingDoc([blocked]) });
    env.fns.blockedChannelKeys.add("@blocked");
    env.fns.applyChannelBlocklist();
    assert.deepEqual([blocked.removed, blocked.inserted.length], [true, 0]);
  });

  it("未登録チャンネルのカードは残し、登録ボタンを付ける", () => {
    const other = channelCard("@other");
    const env = setup(["channelBlocklist"], { document: listingDoc([other]) });
    env.fns.blockedChannelKeys.add("@blocked");
    env.fns.applyChannelBlocklist();
    assert.deepEqual([other.removed, other.inserted.map(([where]) => where)], [false, ["afterend"]]);
  });

  it("切り離し済みのカードは、登録済みでも触らない", () => {
    const gone = channelCard("@blocked");
    gone.isConnected = false;
    const env = setup(["channelBlocklist"], { document: listingDoc([gone]) });
    env.fns.blockedChannelKeys.add("@blocked");
    env.fns.applyChannelBlocklist();
    assert.deepEqual([gone.removed, gone.inserted.length], [false, 0]);
  });

  it("key が取れないカードは除去も注入もしない", () => {
    const noKey = fakeNode({ findAll: [["ytd-channel-name", []]] });
    setup(["channelBlocklist"], { document: listingDoc([noKey]) }).fns.applyChannelBlocklist();
    assert.equal(noKey.removed, false);
  });

  it("判定の間にカードが切り離されたら、除去も注入もしない", () => {
    const first = channelCard("@first");
    const second = channelCard("@blocked");
    const env = setup(["channelBlocklist"], { document: listingDoc([first, second]) });
    env.fns.blockedChannelKeys.add("@blocked");
    const original = first.querySelectorAll;
    first.querySelectorAll = (selector) => { second.isConnected = false; return original(selector); };
    env.fns.applyChannelBlocklist();
    assert.deepEqual([second.removed, second.inserted.length], [false, 0]);
  });

  it("走査が例外になっても握りつぶし、呼び出し元へ伝えない", () => {
    const doc = fakeDocument({ findAll: [[() => true, () => { throw new Error("dom"); }]] });
    const env = setup(["channelBlocklist"], { document: doc });
    assert.doesNotThrow(() => env.fns.applyChannelBlocklist());
  });
});

describe("onBlockButtonClick", () => {
  // Cases: 追記要求の送信 / 名前なしは key を名前に / key なし・currentTarget なし・失効は送らない /
  //        応答が ok でない（error あり・なし・応答なし）/ 送信の例外
  const clicking = (chrome, dataset) => {
    const calls = [];
    const event = { preventDefault: () => calls.push("prevent"), stopPropagation: () => calls.push("stop"), currentTarget: dataset === null ? null : { dataset } };
    return { calls, run: () => setup([], { chrome }).fns.onBlockButtonClick(event) };
  };
  const recorder = (reply = { ok: true }) => {
    const sent = [];
    return { sent, chrome: { runtime: { id: "x", sendMessage: async (message) => { sent.push(message); return reply; } } } };
  };
  const warned = async (reply) => {
    const log = warnings();
    try {
      await clicking({ runtime: { id: "x", sendMessage: reply } }, { cpaChannelKey: "@k" }).run();
      return log.calls;
    } finally {
      log.restore();
    }
  };

  it("既定動作とバブリングを止め、key と名前を追記要求として送る", async () => {
    const { sent, chrome } = recorder();
    const click = clicking(chrome, { cpaChannelKey: "@k", cpaChannelName: "Kay" });
    await click.run();
    assert.deepEqual(sent, [{ action: "UPDATE_BLOCKED_CHANNELS", operation: "add", key: "@k", name: "Kay" }]);
    assert.deepEqual(click.calls, ["prevent", "stop"]);
  });

  it("名前が無ければ key を名前にして送る", async () => {
    const { sent, chrome } = recorder();
    await clicking(chrome, { cpaChannelKey: "@only" }).run();
    assert.deepEqual(sent, [{ action: "UPDATE_BLOCKED_CHANNELS", operation: "add", key: "@only", name: "@only" }]);
  });

  it("key が無いボタンでは送らない", async () => {
    const { sent, chrome } = recorder();
    await clicking(chrome, { cpaChannelName: "x" }).run();
    assert.deepEqual(sent, []);
  });

  it("currentTarget が無ければ送らない", async () => {
    const { sent, chrome } = recorder();
    await clicking(chrome, null).run();
    assert.deepEqual(sent, []);
  });

  it("拡張機能が失効していれば送らず、既定動作だけ止める", async () => {
    const { sent, chrome } = recorder();
    chrome.runtime.id = undefined;
    const click = clicking(chrome, { cpaChannelKey: "@late" });
    await click.run();
    assert.deepEqual([sent, click.calls], [[], ["prevent", "stop"]]);
  });

  it("保存に失敗した応答は、理由を警告に残す", async () => {
    const calls = await warned(async () => ({ ok: false, error: "quota" }));
    assert.deepEqual(calls.map(([message, err]) => [message, err.message]), [["[WebViewingAssist] チャンネルブロックリストの保存に失敗:", "quota"]]);
  });

  it("理由の無い失敗応答は storage-failed を警告に残す", async () => {
    const calls = await warned(async () => ({ ok: false }));
    assert.deepEqual(calls.map(([, err]) => err.message), ["storage-failed"]);
  });

  it("応答が無ければ storage-failed を警告に残す", async () => {
    const calls = await warned(async () => undefined);
    assert.deepEqual(calls.map(([, err]) => err.message), ["storage-failed"]);
  });

  it("送信が例外でも、例外にせず理由を警告に残す", async () => {
    const calls = await warned(async () => { throw new Error("boom"); });
    assert.deepEqual(calls.map(([, err]) => err.message), ["boom"]);
  });

  it("成功した応答では警告を残さない", async () => {
    assert.deepEqual(await warned(async () => ({ ok: true })), []);
  });
});

describe("getForeignHomeInfo", () => {
  // Cases: languages あり / languages 空で language / 両方空 / 未知の言語 / 自国名と既知の国名の集合 /
  //        html の lang の追加 / 同じロケールは 1 回だけ引く / 引けないロケールは飛ばす / 初回の結果を使い回す
  const homeInfoOf = (options) => setup([], options).fns.getForeignHomeInfo();
  const aliasesOf = (info) => [...info.aliases].sort();
  const countingIntl = (constructed) => Object.create(Intl, {
    DisplayNames: { value: class extends Intl.DisplayNames { constructor(locales, options) { constructed.push(locales[0]); super(locales, options); } } },
  });

  it("ブラウザの言語から、自国の地域・言語・国名の表記ゆれを作る", () => {
    const info = homeInfoOf({ navigator: { languages: ["ja-JP", "en-US"] } });
    assert.deepEqual({ region: info.region, lang: info.lang, aliases: aliasesOf(info) }, { region: "JP", lang: "ja", aliases: ["japan", "jp", "日本"] });
  });

  it("既知の国名の集合は、各ロケールの国名を小文字で持つ", () => {
    const { knownCountries } = homeInfoOf({ navigator: { languages: ["ja-JP", "en-US"] } });
    const names = ["アメリカ合衆国", "united states", "japan", "日本"];
    assert.deepEqual(names.filter((name) => knownCountries.has(name)), names);
  });

  it("既知の国名の集合は、国名として変換できない文字列を持たない", () => {
    const { knownCountries } = homeInfoOf({ navigator: { languages: ["ja-JP"] } });
    assert.deepEqual(["atlantis", "zz", "ZZ"].filter((name) => knownCountries.has(name)), []);
  });

  it("YouTube の UI 言語（html の lang）の国名表記も自国の別名に加える", () => {
    const doc = fakeDocument();
    doc.documentElement.attrs.lang = "fr";
    const info = homeInfoOf({ navigator: { languages: ["ja-JP"] }, document: doc });
    assert.deepEqual(aliasesOf(info), ["japan", "japon", "jp", "日本"]);
  });

  it("UI 言語の国名も既知の国名の集合に加える", () => {
    const doc = fakeDocument();
    doc.documentElement.attrs.lang = "fr";
    const { knownCountries } = homeInfoOf({ navigator: { languages: ["ja-JP"] }, document: doc });
    assert.equal(knownCountries.has("états-unis"), true);
  });

  it("languages が空なら language を使う", () => {
    const info = homeInfoOf({ navigator: { languages: [], language: "en-GB" } });
    assert.deepEqual({ region: info.region, lang: info.lang }, { region: "GB", lang: "en" });
  });

  it("languages も language も空なら、自国を特定せず集合は空", () => {
    const info = homeInfoOf({ navigator: { languages: [], language: "" } });
    assert.deepEqual({ region: info.region, lang: info.lang, aliases: aliasesOf(info), known: info.knownCountries.size }, { region: null, lang: "", aliases: [], known: 0 });
  });

  it("languages が配列でなければ language を使う", () => {
    const info = homeInfoOf({ navigator: { languages: undefined, language: "ja" } });
    assert.deepEqual({ region: info.region, lang: info.lang }, { region: "JP", lang: "ja" });
  });

  it("地域を決められない言語なら、region は null で集合は空", () => {
    const info = homeInfoOf({ navigator: { languages: ["xx"] } });
    assert.deepEqual({ region: info.region, lang: info.lang, aliases: aliasesOf(info), known: info.knownCountries.size }, { region: null, lang: "xx", aliases: [], known: 0 });
  });

  it("同じロケールは 1 回だけ引く", () => {
    const constructed = [];
    const doc = fakeDocument();
    doc.documentElement.attrs.lang = "ja-JP";
    homeInfoOf({ navigator: { languages: ["ja-JP"] }, document: doc, globals: { Intl: countingIntl(constructed) } });
    assert.deepEqual(constructed, ["ja-JP", "en"]);
  });

  it("引けないロケールは飛ばし、他のロケールで別名を作る", () => {
    const info = homeInfoOf({ navigator: { languages: ["ja-JP", "!!"] } });
    assert.deepEqual({ region: info.region, aliases: aliasesOf(info) }, { region: "JP", aliases: ["japan", "jp", "日本"] });
  });

  it("初回に作った結果を使い回す", () => {
    const { fns } = setup([]);
    const first = fns.getForeignHomeInfo();
    assert.equal(fns.getForeignHomeInfo(), first);
  });
});

describe("readForeignCache", () => {
  // Cases: メモリ / sessionStorage（有効・unknown）/ 無い / 空文字 / 期限（内側すれすれ・ちょうど・外側すれすれ）/
  //        ts なし / 値の形（不正な origin・null・壊れた JSON）/ sessionStorage の例外
  const withEntry = (value) => {
    const env = setup([]);
    env.store.set(CACHE_PREFIX + "@k", typeof value === "string" ? value : JSON.stringify(value));
    return env;
  };

  it("メモリにあればそれを返す", () => {
    const env = setup([]);
    env.fns.foreignOriginCache.set("@mem", "home");
    assert.equal(env.fns.readForeignCache("@mem"), "home");
  });

  it("sessionStorage の有効な値を返し、メモリへ写す", () => {
    const env = withEntry({ origin: "foreign", ts: NOW });
    assert.equal(env.fns.readForeignCache("@k"), "foreign");
    assert.equal(env.fns.foreignOriginCache.get("@k"), "foreign");
  });

  it("unknown の保存値も有効として返す", () => {
    assert.equal(withEntry({ origin: "unknown", ts: NOW }).fns.readForeignCache("@k"), "unknown");
  });

  it("どこにも無ければ null", () => {
    assert.equal(setup([]).fns.readForeignCache("@missing"), null);
  });

  it("保存値が空文字なら null", () => {
    assert.equal(withEntry("").fns.readForeignCache("@k"), null);
  });

  it("7日の1 ms 手前は有効", () => {
    assert.equal(withEntry({ origin: "home", ts: NOW - WEEK + 1 }).fns.readForeignCache("@k"), "home");
  });

  it("7日ちょうどは有効", () => {
    assert.equal(withEntry({ origin: "home", ts: NOW - WEEK }).fns.readForeignCache("@k"), "home");
  });

  it("7日を 1 ms 超えたら null で、メモリへ写さない", () => {
    const env = withEntry({ origin: "home", ts: NOW - WEEK - 1 });
    assert.equal(env.fns.readForeignCache("@k"), null);
    assert.equal(env.fns.foreignOriginCache.has("@k"), false);
  });

  it("ts が無ければ期限切れとして null", () => {
    assert.equal(withEntry({ origin: "home" }).fns.readForeignCache("@k"), null);
  });

  it("origin が home・foreign・unknown のどれでもなければ null", () => {
    assert.equal(withEntry({ origin: "mars", ts: NOW }).fns.readForeignCache("@k"), null);
  });

  it("壊れた JSON なら null", () => {
    assert.equal(withEntry("{oops").fns.readForeignCache("@k"), null);
  });

  it("JSON が null なら null", () => {
    assert.equal(withEntry("null").fns.readForeignCache("@k"), null);
  });

  it("sessionStorage が例外を投げても null", () => {
    const env = setup([], { sessionStorage: { getItem: () => { throw new Error("denied"); } } });
    assert.equal(env.fns.readForeignCache("@x"), null);
  });
});

describe("海外チャンネルの about 取得", () => {
  const fetchRecorder = () => {
    const calls = [];
    const pending = [];
    const fetch = (url, options) => {
      calls.push({ url, options });
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    };
    return { calls, pending, fetch };
  };
  const aboutHtml = (country) => `<html>aboutChannelViewModel{"x":1,"country":"${country}"}</html>`;
  const okResponse = (html) => ({ ok: true, text: async () => html });
  const resolveFetch = async (rec, index, response) => { rec.pending[index].resolve(response); await flush(); };
  const urlsOf = (rec) => rec.calls.map((call) => call.url);
  const fetching = (rec, options = {}) => setup(["hideForeignChannels"], { fetch: rec.fetch, ...options });

  describe("enqueueForeignCountryFetch", () => {
    // Cases: 同一オリジンの about へ取りにいく / パスの取り出し（@handle・channel/UC・クエリ・fragment）/
    //        パスに直せない href / 取得中・待機中の重複 / 同時実行数 / 予算（残り 1・上限）/ 警告は 1 回
    it("取得の設定は同一オリジンで、リダイレクトを辿らない", () => {
      const rec = fetchRecorder();
      fetching(rec).fns.enqueueForeignCountryFetch("@h", "/@h");
      const { credentials, redirect, signal } = rec.calls[0].options;
      assert.deepEqual({ credentials, redirect, signal: signal instanceof AbortSignal }, { credentials: "same-origin", redirect: "manual", signal: true });
    });

    for (const [href, url] of [
      ["/@h/videos?x=1", "/@h/about"],
      ["/@h#top", "/@h/about"],
      ["/channel/UCabc123/featured", "/channel/UCabc123/about"],
      ["/channel/UC-_9", "/channel/UC-_9/about"],
    ]) {
      it(`${href} は ${url} を取りにいく`, () => {
        const rec = fetchRecorder();
        fetching(rec).fns.enqueueForeignCountryFetch("@h", href);
        assert.deepEqual(urlsOf(rec), [url]);
      });
    }

    it("取得を始めた分だけ予算を使う", () => {
      const rec = fetchRecorder();
      const env = fetching(rec);
      env.fns.enqueueForeignCountryFetch("@a", "/@a");
      env.fns.enqueueForeignCountryFetch("@b", "/@b");
      assert.equal(env.fns.foreignFetchBudgetUsed, 2);
    });

    for (const href of [null, undefined, "/watch?v=1", "https://example.com/@x", "/@", "/channel/xyz", "", 5]) {
      it(`パスに直せない href（${String(href)}）は積まず、予算も使わない`, () => {
        const rec = fetchRecorder();
        const env = fetching(rec);
        env.fns.enqueueForeignCountryFetch("@x", href);
        assert.deepEqual([rec.calls.length, env.fns.foreignFetchQueue.size, env.fns.foreignFetchBudgetUsed], [0, 0, 0]);
      });
    }

    it("同じチャンネルは取得中に重ねて積まない", () => {
      const rec = fetchRecorder();
      const env = fetching(rec);
      env.fns.enqueueForeignCountryFetch("@a", "/@a");
      env.fns.enqueueForeignCountryFetch("@a", "/@a");
      assert.deepEqual([urlsOf(rec), env.fns.foreignFetchBudgetUsed], [["/@a/about"], 1]);
    });

    it("同時実行数を超えた分は待ち行列に積み、同じチャンネルは待機中も重ねて積まない", () => {
      const rec = fetchRecorder();
      const env = fetching(rec);
      for (const key of ["@a", "@b", "@c", "@c"]) env.fns.enqueueForeignCountryFetch(key, `/${key}`);
      assert.deepEqual(
        { inFlight: [...env.fns.foreignFetchInFlight], queued: [...env.fns.foreignFetchQueue.keys()], budget: env.fns.foreignFetchBudgetUsed },
        { inFlight: ["@a", "@b"], queued: ["@c"], budget: 3 },
      );
    });

    it("上限の 1 件手前なら、最後の 1 件を積んで上限に達する", () => {
      const rec = fetchRecorder();
      const env = fetching(rec);
      env.fns.foreignFetchBudgetUsed = SearchFixer.FOREIGN_FETCH_SESSION_MAX - 1;
      env.fns.enqueueForeignCountryFetch("@last", "/@last");
      assert.deepEqual([urlsOf(rec), env.fns.foreignFetchBudgetUsed], [["/@last/about"], SearchFixer.FOREIGN_FETCH_SESSION_MAX]);
    });

    it("上限に達していたら積まない", () => {
      const log = warnings();
      try {
        const rec = fetchRecorder();
        const env = fetching(rec);
        env.fns.foreignFetchBudgetUsed = SearchFixer.FOREIGN_FETCH_SESSION_MAX;
        env.fns.enqueueForeignCountryFetch("@over", "/@over");
        assert.deepEqual([rec.calls.length, env.fns.foreignFetchBudgetUsed], [0, SearchFixer.FOREIGN_FETCH_SESSION_MAX]);
      } finally {
        log.restore();
      }
    });

    it("上限に達した警告は 1 回だけ出す", () => {
      const log = warnings();
      try {
        const env = fetching(fetchRecorder());
        env.fns.foreignFetchBudgetUsed = SearchFixer.FOREIGN_FETCH_SESSION_MAX;
        env.fns.enqueueForeignCountryFetch("@over1", "/@over1");
        env.fns.enqueueForeignCountryFetch("@over2", "/@over2");
        assert.equal(log.calls.length, 1);
      } finally {
        log.restore();
      }
    });
  });

  describe("pumpForeignCountryFetch", () => {
    // 判定: low（max 4）。OFF の 3 経路（機能・マスター・失効）を 1 例ずつ残す。
    const queued = (rec, options) => {
      const env = fetching(rec, options);
      for (const key of ["@a", "@b", "@c"]) env.fns.enqueueForeignCountryFetch(key, `/${key}`);
      return env;
    };

    it("機能が OFF なら発射せず、待ち行列を捨てて予算を返す", () => {
      const rec = fetchRecorder();
      const env = queued(rec);
      env.fns.features = {};
      env.fns.pumpForeignCountryFetch();
      assert.deepEqual([env.fns.foreignFetchQueue.size, env.fns.foreignFetchBudgetUsed, rec.calls.length], [0, 2, 2]);
    });

    it("マスターが OFF でも待ち行列を捨てる", () => {
      const env = queued(fetchRecorder());
      env.fns.active = false;
      env.fns.pumpForeignCountryFetch();
      assert.equal(env.fns.foreignFetchQueue.size, 0);
    });

    it("拡張機能が失効していても待ち行列を捨てる", () => {
      const chrome = { runtime: { id: "x" } };
      const env = queued(fetchRecorder(), { chrome });
      delete chrome.runtime.id;
      env.fns.pumpForeignCountryFetch();
      assert.equal(env.fns.foreignFetchQueue.size, 0);
    });
  });

  describe("abortForeignCountryFetch", () => {
    // 判定: low（max 1）。既存の 1 例に、予算が 0 を下回らない境界だけ足す。
    it("待機中の分の予算だけを返し、進行中の取得を中断する", () => {
      const rec = fetchRecorder();
      const env = fetching(rec);
      for (const key of ["@a", "@b", "@c", "@d"]) env.fns.enqueueForeignCountryFetch(key, `/${key}`);
      env.fns.abortForeignCountryFetch();
      assert.deepEqual(
        { budget: env.fns.foreignFetchBudgetUsed, queue: env.fns.foreignFetchQueue.size, aborted: rec.calls[0].options.signal.aborted },
        { budget: 2, queue: 0, aborted: true },
      );
    });

    it("返す分が使用済みの予算を超えても、予算は 0 より下がらない", () => {
      const env = fetching(fetchRecorder());
      for (const key of ["@a", "@b", "@c"]) env.fns.enqueueForeignCountryFetch(key, `/${key}`);
      env.fns.foreignFetchBudgetUsed = 0;
      env.fns.abortForeignCountryFetch();
      assert.equal(env.fns.foreignFetchBudgetUsed, 0);
    });

    it("取得を始めていなくても例外にしない", () => {
      assert.doesNotThrow(() => fetching(fetchRecorder()).fns.abortForeignCountryFetch());
    });
  });

  describe("fetchChannelOrigin", () => {
    // Cases: 他国→foreign（保存・再スキャン予約）/ 自国→home / 国の記載なし→unknown / 解決できない表記→unknown /
    //        非 OK・通信失敗（保存せず予算を返さない）/ 明示的な中断（予算を返す）/ 失効 / 次の発射 / 取得中の印を外す
    const started = (key = "@us") => {
      const rec = fetchRecorder();
      const env = fetching(rec);
      env.fns.enqueueForeignCountryFetch(key, `/${key}`);
      return { rec, env };
    };

    it("他国の国名なら foreign をメモリと sessionStorage に保存する", async () => {
      const { rec, env } = started();
      await resolveFetch(rec, 0, okResponse(aboutHtml("アメリカ合衆国")));
      assert.equal(env.fns.foreignOriginCache.get("@us"), "foreign");
      assert.deepEqual(JSON.parse(env.store.get(CACHE_PREFIX + "@us")), { origin: "foreign", ts: NOW });
    });

    it("foreign を確定したら、次フレームの再スキャンを 1 つ予約する", async () => {
      const { rec, env } = started();
      const before = env.timers.length;
      await resolveFetch(rec, 0, okResponse(aboutHtml("アメリカ合衆国")));
      assert.deepEqual(env.timers.slice(before).map((timer) => timer.kind), ["raf"]);
    });

    it("取得が終われば取得中の印を外す", async () => {
      const { rec, env } = started();
      await resolveFetch(rec, 0, okResponse(aboutHtml("アメリカ合衆国")));
      assert.equal(env.fns.foreignFetchInFlight.size, 0);
    });

    it("自国は home を保存し、再スキャンしない", async () => {
      const { rec, env } = started("@jp");
      const before = env.timers.length;
      await resolveFetch(rec, 0, okResponse(aboutHtml("日本")));
      assert.equal(env.fns.foreignOriginCache.get("@jp"), "home");
      assert.equal(env.timers.length - before, 0);
    });

    it("国の記載が無ければ unknown を確定値として保存し、再スキャンしない", async () => {
      const { rec, env } = started("@none");
      const before = env.timers.length;
      await resolveFetch(rec, 0, okResponse("<html>aboutChannelViewModel</html>"));
      assert.equal(env.fns.foreignOriginCache.get("@none"), "unknown");
      assert.equal(env.timers.length - before, 0);
    });

    it("既知の国名として解決できない表記は unknown（自国の別表記かもしれないので除去しない）", async () => {
      const { rec, env } = started("@odd");
      await resolveFetch(rec, 0, okResponse(aboutHtml("Atlantis")));
      assert.equal(env.fns.foreignOriginCache.get("@odd"), "unknown");
    });

    it("非 OK 応答は未確定のまま保存せず、予算も返さない", async () => {
      const { rec, env } = started("@bad");
      await resolveFetch(rec, 0, { ok: false, text: async () => "" });
      assert.deepEqual([env.fns.foreignOriginCache.size, [...env.store.keys()], env.fns.foreignFetchBudgetUsed], [0, [], 1]);
    });

    it("通信失敗は未確定のまま保存せず、予算も返さない", async () => {
      const { rec, env } = started("@down");
      rec.pending[0].reject(new Error("offline"));
      await flush();
      assert.deepEqual([env.fns.foreignOriginCache.size, [...env.store.keys()], env.fns.foreignFetchBudgetUsed], [0, [], 1]);
    });

    it("明示的に中断された取得は予算を 1 件返し、保存しない", async () => {
      const { rec, env } = started("@a");
      env.fns.abortForeignCountryFetch();
      rec.pending[0].reject(new Error("aborted"));
      await flush();
      assert.deepEqual([env.fns.foreignFetchBudgetUsed, env.fns.foreignOriginCache.size], [0, 0]);
    });

    it("拡張機能が失効していれば取得せずに終わり、取得中の印は外す", async () => {
      const rec = fetchRecorder();
      const chrome = { runtime: { id: "x" } };
      const env = fetching(rec, { chrome });
      delete chrome.runtime.id;
      env.fns.foreignFetchInFlight.add("@a");
      await env.fns.fetchChannelOrigin("@a", "/@a");
      assert.deepEqual([rec.calls.length, env.fns.foreignFetchInFlight.size], [0, 0]);
    });

    it("取得が終わるたびに、待ち行列の次を発射する", async () => {
      const rec = fetchRecorder();
      const env = fetching(rec);
      for (const key of ["@a", "@b", "@c"]) env.fns.enqueueForeignCountryFetch(key, `/${key}`);
      await resolveFetch(rec, 0, okResponse(aboutHtml("日本")));
      assert.deepEqual(urlsOf(rec), ["/@a/about", "/@b/about", "/@c/about"]);
    });
  });
});

describe("applyForeignChannelFilter", () => {
  // Cases: OFF / 他国の文字種を除去 / 自国・判定できない（ラテン文字）を残す / リンクが無くても文面で判定 /
  //        切り離し済み / 判定できないカードは about 取得を予約するだけ / 保存済みの判定（foreign・home）/
  //        key が無く判定できない / 自国が特定できない環境 / 走査の例外（警告は 1 回）
  const RESULT_CARDS = /#primary ytd-item-section-renderer ytd-video-renderer, /;
  const searchCard = ({ href, title = "", name = "" }) => fakeNode({
    find: [
      ['a[href^="/@"], a[href^="/channel/"]', href ? link(href, name) : null],
      ["#video-title", fakeNode({ text: title })],
    ],
  });
  const filterWith = (cards, options = {}) => {
    const calls = [];
    const env = setup(options.flags ?? ["hideForeignChannels"], {
      fetch: (url) => { calls.push(url); return never(); },
      document: fakeDocument({ findAll: [[RESULT_CARDS, cards]] }),
      ...options.env,
    });
    env.fns.applyForeignChannelFilter();
    return { env, calls };
  };

  it("機能が OFF なら何も除去しない", () => {
    const card = searchCard({ href: "/@kr", title: "한국어", name: "채널" });
    filterWith([card], { flags: [] });
    assert.equal(card.removed, false);
  });

  it("他国の文字種のカードを除去する", () => {
    const foreign = searchCard({ href: "/@kr", title: "한국어 영상", name: "채널" });
    filterWith([foreign]);
    assert.equal(foreign.removed, true);
  });

  it("リンクが無くても、文面が他国の文字種なら除去する", () => {
    const noLink = searchCard({ title: "한국어" });
    filterWith([noLink]);
    assert.equal(noLink.removed, true);
  });

  it("自国の文字種のカードは残す", () => {
    const home = searchCard({ href: "/@jp", title: "日本語", name: "チャンネル" });
    filterWith([home]);
    assert.equal(home.removed, false);
  });

  it("切り離し済みのカードは、他国の文字種でも触らない", () => {
    const gone = searchCard({ href: "/@kr2", title: "한국어", name: "채널" });
    gone.isConnected = false;
    filterWith([gone]);
    assert.equal(gone.removed, false);
  });

  it("文字種で決まらないカードは、除去せず about の取得だけ予約する", () => {
    const latin = searchCard({ href: "/@en", title: "Plain", name: "Channel" });
    const { calls } = filterWith([latin]);
    assert.deepEqual([latin.removed, calls], [false, ["/@en/about"]]);
  });

  it("リンクが無く文字種でも決まらないカードは、残して取得もしない", () => {
    const bare = searchCard({ title: "Plain" });
    const { calls } = filterWith([bare]);
    assert.deepEqual([bare.removed, calls], [false, []]);
  });

  it("保存済みの判定が foreign なら、取得せず除去する", () => {
    const latin = searchCard({ href: "/@en", title: "Plain", name: "Channel" });
    const env = setup(["hideForeignChannels"], { document: fakeDocument({ findAll: [[RESULT_CARDS, [latin]]] }) });
    env.store.set(CACHE_PREFIX + "@en", JSON.stringify({ origin: "foreign", ts: NOW }));
    env.fns.applyForeignChannelFilter();
    assert.equal(latin.removed, true);
  });

  it("保存済みの判定が home なら、取得せず残す", () => {
    const calls = [];
    const latin = searchCard({ href: "/@en", title: "Plain", name: "Channel" });
    const env = setup(["hideForeignChannels"], { fetch: (url) => { calls.push(url); return never(); }, document: fakeDocument({ findAll: [[RESULT_CARDS, [latin]]] }) });
    env.store.set(CACHE_PREFIX + "@en", JSON.stringify({ origin: "home", ts: NOW }));
    env.fns.applyForeignChannelFilter();
    assert.deepEqual([latin.removed, calls], [false, []]);
  });

  it("自国が特定できない環境では、何も除去せず取得もしない", () => {
    const card = searchCard({ href: "/@kr", title: "한국어", name: "채널" });
    const { calls } = filterWith([card], { env: { navigator: { languages: ["xx"] } } });
    assert.deepEqual([card.removed, calls], [false, []]);
  });

  it("走査が例外になっても握りつぶさず、警告を 1 回だけ残す", () => {
    const log = warnings();
    try {
      const doc = fakeDocument({ findAll: [[RESULT_CARDS, () => { throw new Error("dom"); }]] });
      const env = setup(["hideForeignChannels"], { document: doc });
      env.fns.applyForeignChannelFilter();
      env.fns.applyForeignChannelFilter();
      assert.deepEqual(log.calls.map(([message, err]) => [message, err.message]), [["[WebViewingAssist] 海外チャンネル除外の適用に失敗:", "dom"]]);
    } finally {
      log.restore();
    }
  });
});
