"use strict";
// search-fixer.js のチャンネル単位の除外（ブロックリストの登録ボタン・海外チャンネル除外・about 取得の待ち行列）。
// 一覧の storage 通知と500件上限は search-fixer-blocked-channels.test.js が持つ。ここは各関数の分岐を直接確かめる。
const test = require("node:test");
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

test("resolveChannelInfo: 表示されている ytd-channel-name のリンクから key・名前・挿入先を解決する", () => {
  const hiddenName = fakeNode({ offsetParent: null, find: [["a[href]", link("/@hidden", "H")]] });
  const visibleLink = link("/@Visible", " Visible Name ");
  const visibleName = fakeNode({ offsetParent: {}, find: [["a[href]", visibleLink]] });
  const card = fakeNode({ findAll: [["ytd-channel-name", [hiddenName, visibleName]]] });
  const info = setup([]).fns.resolveChannelInfo(card);
  assert.deepEqual([info.key, info.name, info.channelName === visibleName], ["@visible", "Visible Name", true]);
});

test("resolveChannelInfo: 表示中の名前が無ければ先頭へ、チャンネル名要素が無ければ #main-link を挿入先に代用する", () => {
  const hidden = fakeNode({ offsetParent: null, find: [["a[href]", link("/@first", "First")]] });
  const withHidden = fakeNode({ findAll: [["ytd-channel-name", [hidden]]] });
  const main = link("/@main", "Main");
  const withoutName = fakeNode({ findAll: [["ytd-channel-name", []]], find: [["#main-link[href]", main]] });
  const { fns } = setup([]);
  const first = fns.resolveChannelInfo(withHidden);
  const fallback = fns.resolveChannelInfo(withoutName);
  assert.deepEqual([first.key, first.channelName === hidden, fallback.key, fallback.channelName === main], ["@first", true, "@main", true]);
});

test("resolveChannelInfo: リンクの文字が空なら #text の名前、それも無ければ key を名前にし、key が取れなければ null", () => {
  const nameEl = fakeNode({ find: [["a[href]", link("/@blank", "  ")]], offsetParent: {} });
  const withText = fakeNode({ findAll: [["ytd-channel-name", [nameEl]]], find: [["#text.ytd-channel-name", fakeNode({ text: " Shown " })]] });
  const withoutText = fakeNode({ findAll: [["ytd-channel-name", [nameEl]]] });
  const noKey = fakeNode({ findAll: [["ytd-channel-name", [fakeNode({ offsetParent: {}, find: [["a[href]", link("/watch?v=1", "x")]] })]]] });
  const { fns } = setup([]);
  assert.deepEqual([fns.resolveChannelInfo(withText).name, fns.resolveChannelInfo(withoutText).name, fns.resolveChannelInfo(noKey)], ["Shown", "@blank", null]);
});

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

test("ensureBlockButton: ボタンを新規に作り、チャンネル名の直後へ置いて key と名前を dataset に持たせる", () => {
  const { doc, created } = buttonDocument();
  const env = setup([], { document: doc, chrome: { runtime: { id: "x" }, i18n: { getMessage: (key) => (key === "sfBlockChannelBtnTitle" ? "Hide it" : "") } } });
  const { channelName, inserted } = hostWith();
  env.fns.ensureBlockButton({ key: "@k", name: "Kay", channelName });
  const [button] = created;
  assert.deepEqual([
    button.type, button.className, button.textContent, button.title, button.getAttribute("aria-label"),
    button.dataset, inserted.map(([where, el]) => [where, el === button]), button.listeners.map(([type]) => type),
  ], ["button", BTN, "🚫", "Hide it", "Hide it", { cpaChannelKey: "@k", cpaChannelName: "Kay" }, [["afterend", true]], ["click"]]);
});

test("ensureBlockButton: 文言が無ければ英語の既定、既にボタンがあれば作り直さず dataset だけを更新する", () => {
  const { doc, created } = buttonDocument();
  const env = setup([], { document: doc, chrome: { runtime: { id: "x" }, i18n: { getMessage: () => "" } } });
  const first = hostWith();
  env.fns.ensureBlockButton({ key: "@a", name: "A", channelName: first.channelName });
  const title = created[0].title;
  const existing = fakeNode({ dataset: { cpaChannelKey: "@old" } });
  const second = hostWith(existing);
  env.fns.ensureBlockButton({ key: "@b", name: "B", channelName: second.channelName });
  assert.deepEqual([title, created.length, second.inserted.length, existing.dataset], ["Hide this channel from search results", 1, 0, { cpaChannelKey: "@b", cpaChannelName: "B" }]);
});

test("ensureBlockButton: 挿入先の親が無い・拡張機能が失効している場合は何も作らない", () => {
  const { doc, created } = buttonDocument();
  const env = setup([], { document: doc });
  env.fns.ensureBlockButton({ key: "@a", name: "A", channelName: fakeNode({ parentElement: null }) });
  const orphan = setup([], { document: buttonDocument().doc, chrome: { runtime: {}, i18n: { getMessage: () => "" } } });
  const { channelName } = hostWith();
  orphan.fns.ensureBlockButton({ key: "@a", name: "A", channelName });
  assert.deepEqual([created.length, hostWith().inserted.length], [0, 0]);
});

const channelCard = (handle, { visible = true } = {}) => {
  const nameEl = fakeNode({ offsetParent: visible ? {} : null, find: [["a[href]", link(`/${handle}`, handle)]], parentElement: null });
  const host = fakeNode({ find: [[`:scope > .${BTN}`, null]] });
  nameEl.parentElement = host;
  nameEl.insertAdjacentElement = () => {};
  return fakeNode({ findAll: [["ytd-channel-name", [nameEl]]] });
};
const listingDoc = (cards, buttons = []) => fakeDocument({
  findAll: [[`.${BTN}`, buttons], [/#primary ytd-item-section-renderer ytd-video-renderer, /, cards]],
  createElement: () => fakeNode({ dataset: {}, addEventListener() {} }),
});

test("applyChannelBlocklist: 機能が OFF なら注入済みのボタンをすべて外す", () => {
  const buttons = [fakeNode(), fakeNode()];
  const env = setup([], { document: listingDoc([], buttons) });
  env.fns.applyChannelBlocklist();
  assert.deepEqual(buttons.map((b) => b.removed), [true, true]);
});

test("applyChannelBlocklist: 登録済みチャンネルのカードを除去し、他のカードには登録ボタンを付ける。切り離し済みは飛ばす", () => {
  const blocked = channelCard("@blocked");
  const other = channelCard("@other");
  const gone = channelCard("@blocked");
  gone.isConnected = false;
  const noKey = fakeNode({ findAll: [["ytd-channel-name", []]] });
  const env = setup(["channelBlocklist"], { document: listingDoc([blocked, other, gone, noKey]) });
  env.fns.blockedChannelKeys.add("@blocked");
  env.fns.applyChannelBlocklist();
  assert.deepEqual([blocked.removed, other.removed, gone.removed, noKey.removed], [true, false, false, false]);
});

test("applyChannelBlocklist: 判定の間にカードが切り離されたら、除去も注入もしない", () => {
  const first = channelCard("@first");
  const second = channelCard("@blocked");
  const env = setup(["channelBlocklist"], { document: listingDoc([first, second]) });
  env.fns.blockedChannelKeys.add("@blocked");
  const original = first.querySelectorAll;
  first.querySelectorAll = (selector) => { second.isConnected = false; return original(selector); };
  env.fns.applyChannelBlocklist();
  assert.equal(second.removed, false);
});

test("onBlockButtonClick: 既定動作とバブリングを止め、key と名前を background へ追記要求として送る", async () => {
  const sent = [];
  const env = setup([], { chrome: { runtime: { id: "x", sendMessage: async (message) => { sent.push(message); return { ok: true }; } } } });
  const calls = [];
  const event = { preventDefault: () => calls.push("prevent"), stopPropagation: () => calls.push("stop"), currentTarget: { dataset: { cpaChannelKey: "@k", cpaChannelName: "Kay" } } };
  await env.fns.onBlockButtonClick(event);
  assert.deepEqual([calls, sent], [["prevent", "stop"], [{ action: "UPDATE_BLOCKED_CHANNELS", operation: "add", key: "@k", name: "Kay" }]]);
});

test("onBlockButtonClick: 名前が無ければ key を名前にし、key が無いボタン・失効した拡張機能では送らない", async () => {
  const sent = [];
  const chrome = { runtime: { id: "x", sendMessage: async (message) => { sent.push(message); return { ok: true }; } } };
  const env = setup([], { chrome });
  const click = (dataset) => env.fns.onBlockButtonClick({ preventDefault() {}, stopPropagation() {}, currentTarget: { dataset } });
  await click({ cpaChannelKey: "@only" });
  await click({ cpaChannelName: "x" });
  await env.fns.onBlockButtonClick({ preventDefault() {}, stopPropagation() {}, currentTarget: null });
  delete chrome.runtime.id;
  await click({ cpaChannelKey: "@late" });
  assert.deepEqual(sent, [{ action: "UPDATE_BLOCKED_CHANNELS", operation: "add", key: "@only", name: "@only" }]);
});

test("onBlockButtonClick: 保存に失敗しても例外にせず、理由を警告に残す", async () => {
  const log = warnings();
  try {
    const failing = setup([], { chrome: { runtime: { id: "x", sendMessage: async () => ({ ok: false, error: "quota" }) } } });
    const rejecting = setup([], { chrome: { runtime: { id: "x", sendMessage: async () => { throw new Error("boom"); } } } });
    const event = () => ({ preventDefault() {}, stopPropagation() {}, currentTarget: { dataset: { cpaChannelKey: "@k" } } });
    await failing.fns.onBlockButtonClick(event());
    await rejecting.fns.onBlockButtonClick(event());
    assert.deepEqual(log.calls.map(([, err]) => err.message), ["quota", "boom"]);
  } finally {
    log.restore();
  }
});

const homeInfoOf = (options) => setup([], options).fns.getForeignHomeInfo();

test("getForeignHomeInfo: ブラウザの言語から自国の地域・言語と、国名の表記ゆれ・既知の国名の集合を作る", () => {
  const info = homeInfoOf({ navigator: { languages: ["ja-JP", "en-US"] } });
  assert.deepEqual([
    info.region, info.lang, info.aliases.has("jp"), info.aliases.has("日本"), info.aliases.has("japan"),
    info.knownCountries.has("アメリカ合衆国"), info.knownCountries.has("united states"), info.knownCountries.has("japan"),
  ], ["JP", "ja", true, true, true, true, true, true]);
});

test("getForeignHomeInfo: YouTube の UI 言語（html の lang）の国名表記も自国の別名に加える", () => {
  const doc = fakeDocument();
  doc.documentElement.attrs.lang = "fr";
  const info = homeInfoOf({ navigator: { languages: ["ja-JP"] }, document: doc });
  assert.deepEqual([info.aliases.has("japon"), info.knownCountries.has("états-unis")], [true, true]);
});

test("getForeignHomeInfo: languages が空なら language を使い、自国を特定できなければ集合は空のまま", () => {
  const single = homeInfoOf({ navigator: { languages: [], language: "en-GB" } });
  const none = homeInfoOf({ navigator: { languages: [], language: "" } });
  const unknown = homeInfoOf({ navigator: { languages: ["xx"] } });
  assert.deepEqual([
    single.region, single.lang, none.region, none.lang, none.aliases.size, none.knownCountries.size, unknown.region, unknown.aliases.size,
  ], ["GB", "en", null, "", 0, 0, null, 0]);
});

test("getForeignHomeInfo: 初回に作った結果を使い回す", () => {
  const { fns } = setup([]);
  assert.equal(fns.getForeignHomeInfo(), fns.getForeignHomeInfo());
});

const cacheEntry = (value) => JSON.stringify(value);

test("readForeignCache: メモリ・sessionStorage の順に引き、保存値は有効期限と値の形を確かめてメモリへ写す", () => {
  const env = setup([]);
  env.fns.foreignOriginCache.set("@mem", "home");
  env.store.set(CACHE_PREFIX + "@disk", cacheEntry({ origin: "foreign", ts: NOW }));
  env.store.set(CACHE_PREFIX + "@unknown", cacheEntry({ origin: "unknown", ts: NOW }));
  assert.deepEqual([
    env.fns.readForeignCache("@mem"), env.fns.readForeignCache("@disk"), env.fns.foreignOriginCache.get("@disk"),
    env.fns.readForeignCache("@unknown"), env.fns.readForeignCache("@missing"),
  ], ["home", "foreign", "foreign", "unknown", null]);
});

test("readForeignCache: 7日ちょうどは有効、超えたもの・不正な値・壊れた JSON・null は読まない", () => {
  const env = setup([]);
  const week = SearchFixer.FOREIGN_CACHE_TTL_MS;
  env.store.set(CACHE_PREFIX + "@edge", cacheEntry({ origin: "home", ts: NOW - week }));
  env.store.set(CACHE_PREFIX + "@old", cacheEntry({ origin: "home", ts: NOW - week - 1 }));
  env.store.set(CACHE_PREFIX + "@badorigin", cacheEntry({ origin: "mars", ts: NOW }));
  env.store.set(CACHE_PREFIX + "@broken", "{oops");
  env.store.set(CACHE_PREFIX + "@null", "null");
  env.store.set(CACHE_PREFIX + "@nots", cacheEntry({ origin: "home" }));
  assert.deepEqual(["@edge", "@old", "@badorigin", "@broken", "@null", "@nots"].map((key) => env.fns.readForeignCache(key)), ["home", null, null, null, null, null]);
});

test("readForeignCache: sessionStorage が使えなくても null", () => {
  const env = setup([], { sessionStorage: { getItem: () => { throw new Error("denied"); } } });
  assert.equal(env.fns.readForeignCache("@x"), null);
});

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
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("enqueueForeignCountryFetch: チャンネルのパス部分だけで about を同一オリジンへ取りにいく", async () => {
  const rec = fetchRecorder();
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
  env.fns.enqueueForeignCountryFetch("@h", "/@h/videos?x=1");
  env.fns.enqueueForeignCountryFetch("UCabc", "/channel/UCabc123/featured");
  await settle();
  assert.deepEqual([
    rec.calls.map((c) => c.url), rec.calls[0].options.credentials, rec.calls[0].options.redirect, rec.calls[0].options.signal instanceof AbortSignal,
    env.fns.foreignFetchBudgetUsed,
  ], [["/@h/about", "/channel/UCabc123/about"], "same-origin", "manual", true, 2]);
});

test("enqueueForeignCountryFetch: 同じチャンネルは取得中・待機中のどちらでも重ねて積まない", async () => {
  const rec = fetchRecorder();
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
  env.fns.enqueueForeignCountryFetch("@a", "/@a");
  env.fns.enqueueForeignCountryFetch("@a", "/@a");
  env.fns.enqueueForeignCountryFetch("@b", "/@b");
  env.fns.enqueueForeignCountryFetch("@c", "/@c");
  env.fns.enqueueForeignCountryFetch("@c", "/@c");
  assert.deepEqual([rec.calls.length, [...env.fns.foreignFetchInFlight], [...env.fns.foreignFetchQueue.keys()], env.fns.foreignFetchBudgetUsed], [2, ["@a", "@b"], ["@c"], 3]);
});

test("enqueueForeignCountryFetch: パスに直せない href は積まず、予算も使わない", () => {
  const rec = fetchRecorder();
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
  for (const href of [null, undefined, "/watch?v=1", "https://example.com/@x", "/@", "", 5]) env.fns.enqueueForeignCountryFetch("@x", href);
  assert.deepEqual([rec.calls.length, env.fns.foreignFetchBudgetUsed], [0, 0]);
});

test("enqueueForeignCountryFetch: セッションの取得上限に達したら積まず、警告は1回だけ出す", () => {
  const log = warnings();
  try {
    const rec = fetchRecorder();
    const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
    env.fns.foreignFetchBudgetUsed = SearchFixer.FOREIGN_FETCH_SESSION_MAX - 1;
    env.fns.enqueueForeignCountryFetch("@last", "/@last");
    env.fns.enqueueForeignCountryFetch("@over1", "/@over1");
    env.fns.enqueueForeignCountryFetch("@over2", "/@over2");
    assert.deepEqual([rec.calls.length, env.fns.foreignFetchBudgetUsed, log.calls.length], [1, SearchFixer.FOREIGN_FETCH_SESSION_MAX, 1]);
  } finally {
    log.restore();
  }
});

test("pumpForeignCountryFetch: 機能 OFF・マスター OFF・失効のときは発射せず、待ち行列を捨てて予算を返す", () => {
  const rec = fetchRecorder();
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
  env.fns.enqueueForeignCountryFetch("@a", "/@a");
  env.fns.enqueueForeignCountryFetch("@b", "/@b");
  env.fns.enqueueForeignCountryFetch("@c", "/@c");
  env.fns.features = {};
  env.fns.pumpForeignCountryFetch();
  assert.deepEqual([env.fns.foreignFetchQueue.size, env.fns.foreignFetchBudgetUsed, rec.calls.length], [0, 2, 2]);
});

test("pumpForeignCountryFetch: マスター OFF・拡張機能の失効でも待ち行列を捨てる", () => {
  const rec = fetchRecorder();
  const master = setup(["hideForeignChannels"], { fetch: rec.fetch });
  for (const key of ["@a", "@b", "@c"]) master.fns.enqueueForeignCountryFetch(key, `/${key}`);
  master.fns.active = false;
  master.fns.pumpForeignCountryFetch();
  const chrome = { runtime: { id: "x" } };
  const orphan = setup(["hideForeignChannels"], { fetch: fetchRecorder().fetch, chrome });
  for (const key of ["@a", "@b", "@c"]) orphan.fns.enqueueForeignCountryFetch(key, `/${key}`);
  delete chrome.runtime.id;
  orphan.fns.pumpForeignCountryFetch();
  assert.deepEqual([master.fns.foreignFetchQueue.size, orphan.fns.foreignFetchQueue.size], [0, 0]);
});

test("abortForeignCountryFetch: 待機中の分の予算だけを返し、進行中の取得を中断する", async () => {
  const rec = fetchRecorder();
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
  for (const key of ["@a", "@b", "@c", "@d"]) env.fns.enqueueForeignCountryFetch(key, `/${key}`);
  const signal = rec.calls[0].options.signal;
  env.fns.abortForeignCountryFetch();
  assert.deepEqual([env.fns.foreignFetchBudgetUsed, env.fns.foreignFetchQueue.size, signal.aborted], [2, 0, true]);
});

const resolveFetch = async (rec, index, response) => { rec.pending[index].resolve(response); await settle(); };

test("fetchChannelOrigin: 他国の国名なら foreign を保存し、次フレームの再スキャンを予約する", async () => {
  const rec = fetchRecorder();
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
  env.fns.enqueueForeignCountryFetch("@us", "/@us");
  const before = env.timers.length;
  await resolveFetch(rec, 0, okResponse(aboutHtml("アメリカ合衆国")));
  assert.deepEqual([
    env.fns.foreignOriginCache.get("@us"), JSON.parse(env.store.get(CACHE_PREFIX + "@us")), env.fns.foreignFetchInFlight.size,
    env.timers.length - before, env.timers.at(-1).kind,
  ], ["foreign", { origin: "foreign", ts: NOW }, 0, 1, "raf"]);
});

test("fetchChannelOrigin: 自国は home、国の記載が無ければ unknown を確定値として保存し、どちらも再スキャンしない", async () => {
  const rec = fetchRecorder();
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
  env.fns.enqueueForeignCountryFetch("@jp", "/@jp");
  env.fns.enqueueForeignCountryFetch("@none", "/@none");
  const before = env.timers.length;
  await resolveFetch(rec, 0, okResponse(aboutHtml("日本")));
  await resolveFetch(rec, 1, okResponse("<html>aboutChannelViewModel</html>"));
  assert.deepEqual([env.fns.foreignOriginCache.get("@jp"), env.fns.foreignOriginCache.get("@none"), env.timers.length - before], ["home", "unknown", 0]);
});

test("fetchChannelOrigin: 既知の国名として解決できない表記は unknown（自国の別表記かもしれないので除去しない）", async () => {
  const rec = fetchRecorder();
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
  env.fns.enqueueForeignCountryFetch("@odd", "/@odd");
  await resolveFetch(rec, 0, okResponse(aboutHtml("Atlantis")));
  assert.equal(env.fns.foreignOriginCache.get("@odd"), "unknown");
});

test("fetchChannelOrigin: 非 OK 応答・通信失敗は未確定のまま保存せず、予算も返さない", async () => {
  const rec = fetchRecorder();
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
  env.fns.enqueueForeignCountryFetch("@bad", "/@bad");
  env.fns.enqueueForeignCountryFetch("@down", "/@down");
  await resolveFetch(rec, 0, { ok: false, text: async () => "" });
  rec.pending[1].reject(new Error("offline"));
  await settle();
  assert.deepEqual([env.fns.foreignOriginCache.size, [...env.store.keys()], env.fns.foreignFetchBudgetUsed, env.fns.foreignFetchInFlight.size], [0, [], 2, 0]);
});

test("fetchChannelOrigin: 明示的に中断された取得は予算を1件返し、保存しない", async () => {
  const rec = fetchRecorder();
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
  env.fns.enqueueForeignCountryFetch("@a", "/@a");
  env.fns.abortForeignCountryFetch();
  rec.pending[0].reject(new Error("aborted"));
  await settle();
  assert.deepEqual([env.fns.foreignFetchBudgetUsed, env.fns.foreignOriginCache.size], [0, 0]);
});

test("fetchChannelOrigin: 拡張機能が失効していれば取得せずに終わり、取得中の印は外す", async () => {
  const rec = fetchRecorder();
  const chrome = { runtime: { id: "x" } };
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch, chrome });
  delete chrome.runtime.id;
  env.fns.foreignFetchInFlight.add("@a");
  await env.fns.fetchChannelOrigin("@a", "/@a");
  assert.deepEqual([rec.calls.length, env.fns.foreignFetchInFlight.size], [0, 0]);
});

test("fetchChannelOrigin: 取得が終わるたびに待ち行列の次を発射する", async () => {
  const rec = fetchRecorder();
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch });
  for (const key of ["@a", "@b", "@c"]) env.fns.enqueueForeignCountryFetch(key, `/${key}`);
  const started = rec.calls.length;
  await resolveFetch(rec, 0, okResponse(aboutHtml("日本")));
  assert.deepEqual([started, rec.calls.map((c) => c.url)], [2, ["/@a/about", "/@b/about", "/@c/about"]]);
});

const searchCard = ({ href, title = "", name = "" }) => fakeNode({
  find: [
    ['a[href^="/@"], a[href^="/channel/"]', href ? link(href, name) : null],
    ["#video-title", fakeNode({ text: title })],
  ],
});
const RESULT_CARDS = /#primary ytd-item-section-renderer ytd-video-renderer, /;

test("applyForeignChannelFilter: 機能が OFF なら何も除去しない", () => {
  const card = searchCard({ href: "/@kr", title: "한국어", name: "채널" });
  setup([], { document: fakeDocument({ findAll: [[RESULT_CARDS, [card]]] }) }).fns.applyForeignChannelFilter();
  assert.equal(card.removed, false);
});

test("applyForeignChannelFilter: 他国の文字種のカードを除去し（リンクが無くても文面で判定）、自国・判定できないカード・切り離し済みは残す", () => {
  const foreign = searchCard({ href: "/@kr", title: "한국어 영상", name: "채널" });
  const home = searchCard({ href: "/@jp", title: "日本語", name: "チャンネル" });
  const latin = searchCard({ href: "/@en", title: "Plain", name: "Channel" });
  const gone = searchCard({ href: "/@kr2", title: "한국어", name: "채널" });
  gone.isConnected = false;
  const noLink = searchCard({ title: "한국어" });
  setup(["hideForeignChannels"], { document: fakeDocument({ findAll: [[RESULT_CARDS, [foreign, home, latin, gone, noLink]]] }) }).fns.applyForeignChannelFilter();
  assert.deepEqual([foreign, home, latin, gone, noLink].map((c) => c.removed), [true, false, false, false, true]);
});

test("applyForeignChannelFilter: 文字種で決まらないカードは about 取得を予約するだけで、取得が終わるまで除去しない", () => {
  const rec = fetchRecorder();
  const latin = searchCard({ href: "/@en", title: "Plain", name: "Channel" });
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch, document: fakeDocument({ findAll: [[RESULT_CARDS, [latin]]] }) });
  env.fns.applyForeignChannelFilter();
  assert.deepEqual([latin.removed, rec.calls.map((c) => c.url)], [false, ["/@en/about"]]);
});

test("applyForeignChannelFilter: 自国が特定できない環境では何も除去せず、取得もしない", () => {
  const rec = fetchRecorder();
  const card = searchCard({ href: "/@kr", title: "한국어", name: "채널" });
  const env = setup(["hideForeignChannels"], { fetch: rec.fetch, navigator: { languages: ["xx"] }, document: fakeDocument({ findAll: [[RESULT_CARDS, [card]]] }) });
  env.fns.applyForeignChannelFilter();
  assert.deepEqual([card.removed, rec.calls.length], [false, 0]);
});

test("applyForeignChannelFilter: 走査が例外になっても握りつぶさず、警告を1回だけ残す", () => {
  const log = warnings();
  try {
    const doc = fakeDocument({ findAll: [[RESULT_CARDS, () => { throw new Error("dom"); }]] });
    const env = setup(["hideForeignChannels"], { document: doc });
    env.fns.applyForeignChannelFilter();
    env.fns.applyForeignChannelFilter();
    assert.deepEqual([log.calls.length, log.calls[0][1].message], [1, "dom"]);
  } finally {
    log.restore();
  }
});
