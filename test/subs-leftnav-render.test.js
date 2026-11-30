"use strict";
// 登録チャンネル拡張の leftnav 描画（guide 応答 → 自前コンテナ）。本番の search-fixer.js 全体を最小の偽 DOM で動かす。
// cccc の cognitive が 5 以下で正規表現も持たない関数（applySubsLeftnavInjection / requestSubsGuide /
// renderSubsLeftnav / paintSubsLeftnav / syncSubsEntryState など）は個別のテストを書かず、下の流れの中で通る。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { SearchFixer, StorageKeys, Actions, SenderCheck } = require("./_load-actions");

const ORIGIN = "https://www.youtube.com";
const CHANNEL = "__cpa_youtube_guide_subs_v1";
const CACHE_KEY = "__cpa_subs_list_v4";
const uc = (n) => "UC" + String(n).padStart(22, "a");
const guideEntry = (n, extra = {}) => ({
  id: uc(n), url: `/channel/${uc(n)}`, name: `ch${n}`, avatar: "https://yt3.example/a.jpg", live: false, fresh: false, ...extra,
});

let totalWrites = 0;
class FakeNode {
  constructor(tag) {
    this.localName = tag;
    this.attrs = new Map();
    this.children = [];
    this.parentNode = null;
    this.observers = new Set();
    this.writes = 0;
    this.textContent = "";
    const self = this;
    this.classList = {
      contains: (c) => self.tokens().includes(c),
      toggle(c, force) {
        const has = self.tokens().includes(c);
        const want = force === undefined ? !has : force;
        if (want && !has) self.setAttribute("class", [...self.tokens(), c].join(" "));
        else if (!want && has) self.setAttribute("class", self.tokens().filter((t) => t !== c).join(" "));
        return want;
      },
      add: (c) => self.classList.toggle(c, true),
      remove: (c) => self.classList.toggle(c, false),
    };
  }
  tokens() { return (this.attrs.get("class") || "").split(/\s+/).filter(Boolean); }
  touch() { this.writes++; totalWrites++; }
  set className(v) { this.setAttribute("class", v); }
  set title(v) { this.setAttribute("title", v); }
  set href(v) { this.setAttribute("href", v); }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  hasAttribute(n) { return this.attrs.has(n); }
  setAttribute(n, v) { this.attrs.set(n, String(v)); this.touch(); }
  removeAttribute(n) { this.attrs.delete(n); this.touch(); }
  notify() { for (const o of this.observers) o.pending++; }
  insertBefore(el, ref) {
    if (el.parentNode) el.remove();
    const i = ref ? this.children.indexOf(ref) : this.children.length;
    this.children.splice(i, 0, el);
    el.parentNode = this;
    this.touch(); el.touch(); this.notify();
    return el;
  }
  appendChild(el) { return this.insertBefore(el, null); }
  remove() {
    const p = this.parentNode;
    if (!p) return;
    p.children.splice(p.children.indexOf(this), 1);
    this.parentNode = null;
    p.touch(); p.notify();
  }
  get nextElementSibling() {
    const p = this.parentNode;
    return p ? p.children[p.children.indexOf(this) + 1] || null : null;
  }
  get firstElementChild() { return this.children[0] || null; }
  matches(selector) {
    return selector.split(",").some((part) => {
      const m = /^\s*([a-z][\w-]*)?(?:#([\w-]+))?((?:\.[\w-]+)*)\s*$/.exec(part);
      // 他機能が使う複合セレクター（属性・子孫など）は何にも一致しない扱い。登録欄の描画が使うのは単純形だけ。
      if (!m) return false;
      return (!m[1] || m[1] === this.localName) && (!m[2] || this.attrs.get("id") === m[2])
        && m[3].split(".").filter(Boolean).every((c) => this.tokens().includes(c));
    });
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (n) => { for (const c of n.children) { if (c.matches(selector)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) {
    for (let n = this; n; n = n.parentNode) if (n.matches(selector)) return n;
    return null;
  }
}
const el = (tag, attrs = {}, kids = []) => {
  const n = new FakeNode(tag);
  for (const [k, v] of Object.entries(attrs)) n.attrs.set(k, v);
  for (const k of kids) { n.children.push(k); k.parentNode = n; }
  return n;
};

const createEnv = ({ pathname = "/", cache = null, fetchOk = false, legacy = {} } = {}) => {
  const listeners = new Map();
  const docListeners = new Map();
  const posted = [];
  const timers = new Map();
  const store = new Map([...(cache ? [[CACHE_KEY, JSON.stringify(cache)]] : []), ...Object.entries(legacy)]);
  let timerId = 0;
  let fetchCalls = 0;
  let changed;
  // 登録欄の印は、直下のネイティブ項目のリンクが /@ か /channel/UC であること（実 DOM でも同じ）。
  const natives = [
    el("ytd-guide-entry-renderer", { id: "n1" }, [el("a", { href: "/@n1" })]),
    el("ytd-guide-entry-renderer", { id: "n2" }, [el("a", { href: "/@n2" })]),
  ];
  const expander = el("ytd-guide-collapsible-entry-renderer");
  const header = el("ytd-guide-collapsible-section-entry-renderer");
  const items = el("div", { id: "items" }, [header, ...natives, expander]);
  const subsSection = el("ytd-guide-section-renderer", {}, [items]);
  // 先頭の欄（ホーム等）。登録チャンネルへのリンクは無く、/feed/subscriptions だけを持つ。
  const homeItems = el("div", { id: "items" }, [el("ytd-guide-entry-renderer", {}, [el("a", { href: "/feed/subscriptions" })])]);
  const body = el("body", {}, [el("ytd-guide-section-renderer", {}, [homeItems]), subsSection]);
  const scripts = [];
  const document = {
    readyState: "complete", hidden: false, body, head: el("head"), documentElement: el("html"),
    addEventListener: (n, fn) => { docListeners.set(n, [...(docListeners.get(n) || []), fn]); },
    removeEventListener: (n, fn) => { docListeners.set(n, (docListeners.get(n) || []).filter((x) => x !== fn)); },
    createElement: (tag) => new FakeNode(tag),
    getElementById: () => null,
    querySelector: (s) => (s === "script" ? scripts[0] || null : body.querySelector(s)),
    querySelectorAll: (s) => (s === "script" ? scripts : body.querySelectorAll(s)),
  };
  const window = {
    addEventListener: (n, fn) => { listeners.set(n, [...(listeners.get(n) || []), fn]); },
    removeEventListener: (n, fn) => { listeners.set(n, (listeners.get(n) || []).filter((x) => x !== fn)); },
    postMessage: (data) => { posted.push(data); },
  };
  window.top = window;
  const context = vm.createContext({
    window, document, SearchFixer, StorageKeys, Actions, SenderCheck, URL, URLSearchParams, AbortController, AbortSignal, console,
    location: { pathname, search: "", origin: ORIGIN, href: ORIGIN + pathname },
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++timerId).padStart(12, "0")}` },
    sessionStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v),
      removeItem: (k) => { store.delete(k); } },
    fetch: async () => { fetchCalls++; return { ok: fetchOk, text: async () => "" }; },
    setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout: (id) => { timers.delete(id); },
    chrome: { runtime: { id: "extension", onMessage: { addListener() {} } },
      i18n: { getMessage: (k) => (k === "subsLeftnavLiveLabel" ? "Live now" : "") },
      storage: { local: { get: () => new Promise(() => {}) },
        onChanged: { addListener: (fn) => { changed = fn; } } } },
    MutationObserver: class {
      constructor() { this.pending = 0; this.nodes = new Set(); }
      observe(n) { this.nodes.add(n); n.observers?.add(this); }
      disconnect() { for (const n of this.nodes) n.observers?.delete(this); this.nodes.clear(); }
      takeRecords() { this.pending = 0; return []; }
    },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, clearInterval() {}, setInterval: () => 1,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/content/search-fixer.js"), "utf8"), context);
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
  const env = {
    context, items, homeItems, natives, expander, header, subsSection, posted, timers, store, scripts, listeners,
    flush,
    get fetchCalls() { return fetchCalls; },
    requests: () => posted.map((p) => JSON.parse(p)).filter((m) => m.type === "request"),
    box: () => items.children.find((c) => c.localName === "div" && c.tokens().includes("__cpa-sfx-subs-list")) || null,
    keys: () => (env.box()?.children || []).map((a) => a.getAttribute("data-cpa-key")),
    async boot(features = { subsLeftnavInjectAll: true }) {
      // 初期取得の経路は例外を握りつぶすため、失敗を見えるようにストレージ変更通知で設定を入れる。
      await env.settings({ [StorageKeys.SEARCH_FIXER_ENABLED]: { newValue: true },
        [StorageKeys.SEARCH_FIXER_FEATURES]: { newValue: features } });
    },
    async settings(change) { changed(change, "local"); await flush(); },
    send(message, { source = window, origin = ORIGIN, raw } = {}) {
      for (const fn of listeners.get("message") || []) fn({ source, origin, data: raw ?? JSON.stringify(message) });
    },
    // MAIN の available（再要求のきっかけ）を流してから、その要求 id へ応答する。
    async respond(entries, extra = {}) {
      env.send({ channel: CHANNEL, type: "available" });
      const id = env.requests().at(-1).id;
      env.send({ channel: CHANNEL, type: "guide-subs", id, sectionIndex: 1, sort: "CHANNEL_ACTIVITY", entries, ...extra });
      await flush();
    },
    emitDocument: (name) => { for (const fn of docListeners.get(name) || []) fn({}); },
    observer: () => [...items.observers][0],
  };
  return env;
};

test("描画: 配信中を先頭に guide 順で並べ、ネイティブには書かず、2回目の適用は DOM を一切変えない", async () => {
  const env = createEnv({ cache: { list: [{ channelId: uc(9), handle: "@extra", name: "extra", href: "/@extra", avatarUrl: "", shelf: 0 }],
    ts: Date.now(), sort: "CHANNEL_ACTIVITY" } });
  await env.boot();
  assert.equal(env.requests().length >= 1, true, "初回で guide へ要求");
  const entries = [guideEntry(1), guideEntry(2, { live: true }), guideEntry(3, { fresh: true })];
  await env.respond(entries);
  assert.deepEqual(env.keys(), [uc(2), uc(1), uc(3), uc(9)]);
  const box = env.box();
  assert.equal(box.nextElementSibling, env.expander, "もっと見るの直前");
  assert.equal(box.children[0].getAttribute("title"), "ch2 (Live now)");
  assert.ok(box.children[0].tokens().includes("__cpa-sfx-subs-live"));
  assert.ok(box.children[2].tokens().includes("__cpa-sfx-subs-fresh"));
  assert.equal(env.observer().pending, 0, "自前の書き込みで #items 監視を再発火させない");
  assert.deepEqual(env.natives.map((n) => n.writes), [0, 0], "ネイティブ要素へ書かない");

  const before = totalWrites;
  const nodes = [...box.children];
  await env.respond(entries);
  assert.equal(totalWrites, before, "2回目の適用で DOM が変化しない");
  assert.deepEqual([...env.box().children], nodes);
  assert.equal(env.observer().pending, 0);
});

test("描画: 配信状態の変化で自前項目だけが並び替わり、要素は再利用される", async () => {
  const env = createEnv();
  await env.boot();
  await env.respond([guideEntry(1), guideEntry(2), guideEntry(3)]);
  const [first, second, third] = env.box().children;
  await env.respond([guideEntry(1), guideEntry(2), guideEntry(3, { live: true })]);
  assert.deepEqual(env.keys(), [uc(3), uc(1), uc(2)]);
  assert.deepEqual([...env.box().children], [third, first, second]);
  assert.ok(third.tokens().includes("__cpa-sfx-subs-live"));
  await env.respond([guideEntry(1), guideEntry(2)]);
  assert.deepEqual(env.keys(), [uc(1), uc(2)], "消えた項目は撤去");
  assert.deepEqual(env.natives.map((n) => n.writes), [0, 0]);
});

test("OFF・マスターOFF: コンテナと旧形式の要素を撤去し、listener と要求を止める", async () => {
  const env = createEnv();
  const legacy = el("a", { class: "__cpa-sfx-subs-injected" });
  env.items.insertBefore(legacy, env.expander);
  await env.boot();
  await env.respond([guideEntry(1)]);
  assert.equal(legacy.parentNode, null, "旧形式は掃除");
  assert.deepEqual(env.keys(), [uc(1)]);
  await env.settings({ [StorageKeys.SEARCH_FIXER_FEATURES]: { newValue: { subsLeftnavInjectAll: false } } });
  assert.equal(env.box(), null);
  assert.equal((env.listeners.get("message") || []).length, 0);
  assert.deepEqual(env.natives.map((n) => n.writes), [0, 0]);
  await env.settings({ [StorageKeys.SEARCH_FIXER_FEATURES]: { newValue: { subsLeftnavInjectAll: true } } });
  await env.respond([guideEntry(1)]);
  assert.equal(env.keys().length, 1);
  await env.settings({ [StorageKeys.SEARCH_FIXER_ENABLED]: { newValue: false } });
  assert.equal(env.box(), null, "マスターOFFでも撤去");
});

test("不正・無関係なメッセージは無視し、応答なし・section なしでは何も描画しない", async () => {
  const env = createEnv();
  await env.boot();
  const id = env.requests().at(-1).id;
  const good = { channel: CHANNEL, type: "guide-subs", id, sectionIndex: 1, sort: "CHANNEL_ACTIVITY", entries: [guideEntry(1)] };
  const bad = [
    [{ ...good, id: "00000000-0000-4000-8000-ffffffffffff" }, {}],
    [{ ...good, channel: "other" }, {}],
    [good, { origin: "https://evil.example" }],
    [good, { source: {} }],
    [good, { raw: "{not json" }],
    [good, { raw: JSON.stringify({ ...good, pad: "x".repeat(256 * 1024) }) }],
    [{ ...good, sort: "UNKNOWN" }, {}],
  ];
  for (const [message, options] of bad) env.send(message, options);
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
  assert.equal(env.box(), null, "無効なメッセージでは描画しない");
  await env.respond([guideEntry(1)], { sort: "UNKNOWN" });
  assert.equal(env.box(), null);
  await env.respond(null, { sort: null, sectionIndex: null });
  assert.equal(env.box(), null, "section 無しはネイティブのまま");
  await env.respond([guideEntry(1)]);
  assert.equal(env.keys().length, 1, "正しい応答は受理");
  const stale = env.requests().at(-1).id;
  env.send({ ...good, id: stale, entries: [guideEntry(1), guideEntry(2)] });
  env.send({ ...good, id: stale, entries: [guideEntry(1), guideEntry(2), guideEntry(3)] });
  await new Promise((r) => setImmediate(r));
  assert.equal(env.keys().length, 1, "応答済みの id は再利用できない");
});

test("1.5秒応答がなければ描画前はネイティブのまま。描画済みなら一覧を残し、遅れた応答は世代が現役なら受理する", async () => {
  const env = createEnv();
  await env.boot();
  const timeout = [...env.timers.values()].find((t) => t.ms === 1500);
  assert.ok(timeout, "応答待ちは 1.5 秒");
  const firstId = env.requests().at(-1).id;
  for (const t of [...env.timers.values()]) t.fn();
  assert.equal(env.box(), null);
  env.send({ channel: CHANNEL, type: "guide-subs", id: firstId, sectionIndex: 1, sort: "CHANNEL_ACTIVITY", entries: [guideEntry(1)] });
  await env.flush();
  assert.deepEqual(env.keys(), [uc(1)], "タイムアウト後に遅れて届いた応答も受理");
  const before = env.requests().length;
  env.send({ channel: CHANNEL, type: "available" });
  assert.equal(env.requests().length, before + 1);
  const retryId = env.requests().at(-1).id;
  for (const t of [...env.timers.values()]) t.fn();
  assert.deepEqual(env.keys(), [uc(1)], "描画済みで再要求が無応答なら現在の一覧を残す");
  env.send({ channel: CHANNEL, type: "guide-subs", id: retryId, sectionIndex: 1, sort: "CHANNEL_ACTIVITY", entries: [guideEntry(1), guideEntry(2)] });
  await env.flush();
  assert.deepEqual(env.keys(), [uc(1), uc(2)], "遅れた応答で更新");
  env.send({ channel: CHANNEL, type: "available" });
  const lateId = env.requests().at(-1).id;
  env.emitDocument("yt-navigate-start");
  env.send({ channel: CHANNEL, type: "guide-subs", id: lateId, sectionIndex: 1, sort: "CHANNEL_ACTIVITY", entries: [guideEntry(7)] });
  await env.flush();
  assert.deepEqual(env.keys(), [uc(1), uc(2)], "遷移開始で世代が変わった応答は捨てる");
});

test("遷移開始で待機中の要求を捨て、遷移前の応答では描画しない", async () => {
  const env = createEnv();
  await env.boot();
  const id = env.requests().at(-1).id;
  env.emitDocument("yt-navigate-start");
  env.send({ channel: CHANNEL, type: "guide-subs", id, sectionIndex: 1, sort: "CHANNEL_ACTIVITY", entries: [guideEntry(1)] });
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
  assert.equal(env.box(), null);
  env.emitDocument("visibilitychange");
  assert.notEqual(env.requests().at(-1).id, id, "可視化で再要求");
});

test("拡張 context 失効で停止し、コンテナを撤去して listener を外す", async () => {
  const env = createEnv();
  await env.boot();
  await env.respond([guideEntry(1)]);
  assert.equal(env.keys().length, 1);
  vm.runInContext("chrome.runtime.id = undefined", env.context);
  env.send({ channel: CHANNEL, type: "available" });
  assert.equal(env.box(), null, "失効を検知してコンテナを撤去");
  assert.equal((env.listeners.get("message") || []).length, 0, "listener を解除");
  assert.deepEqual(env.natives.map((n) => n.writes), [0, 0]);
});

test("キャッシュ: sort が違うと無効で再取得し、同じ sort なら再利用する", async () => {
  const cache = { list: [{ channelId: uc(9), handle: "@extra", name: "extra", href: "/@extra", avatarUrl: "", shelf: 0 }],
    ts: Date.now(), sort: "CHANNEL_ACTIVITY" };
  const hit = createEnv({ cache });
  await hit.boot();
  await hit.respond([guideEntry(1)]);
  assert.equal(hit.fetchCalls, 0);
  assert.deepEqual(hit.keys(), [uc(1), uc(9)]);

  const miss = createEnv({ cache });
  await miss.boot();
  await miss.respond([guideEntry(1)], { sort: "CHANNEL_ALPHABETICAL" });
  assert.equal(miss.fetchCalls, 1, "sort 不一致なら /feed/channels を取り直す");
  assert.deepEqual(miss.keys(), [uc(1)]);
});

test("sectionIndex は登録欄の印（チャンネルへのリンク）を確かめてから使い、他の欄には描画しない", async () => {
  const env = createEnv();
  await env.boot();
  assert.equal(env.box(), null);
  await env.respond([guideEntry(1)], { sectionIndex: 0 });
  assert.equal(env.box(), null, "添字 0 はホーム等の欄で、登録欄ではない");
  assert.equal(env.homeItems.children.length, 1, "他の欄の #items へ書かない");
  assert.equal(env.homeItems.writes, 0);
  await env.respond([guideEntry(1)], { sectionIndex: 99 });
  assert.equal(env.box(), null, "範囲外の添字でも他の欄へ描画しない");
  await env.respond([guideEntry(1)], { sectionIndex: 1 });
  assert.deepEqual(env.keys(), [uc(1)], "登録欄の添字なら描画する");
});

test("起動時に旧版（v3）の一覧キャッシュを破棄する", async () => {
  const env = createEnv({ legacy: { __cpa_subs_list_v3: "{}", other: "keep" } });
  assert.equal(env.store.has("__cpa_subs_list_v3"), false);
  assert.equal(env.store.get("other"), "keep", "無関係なキーには触れない");
});

test("キャッシュに文字列でない項目が混じっても描画を壊さず、その項目だけ捨てる", async () => {
  const cache = { list: [
    { channelId: uc(8), handle: "@ok", name: "ok", href: "/@ok", avatarUrl: "", shelf: 0 },
    { channelId: uc(9), handle: "@bad", name: { x: 1 }, href: "/@bad", avatarUrl: "", shelf: 0 },
    { channelId: uc(7), handle: "@bad2", name: "bad2", href: ["/@bad2"], avatarUrl: "", shelf: 0 },
  ], ts: Date.now(), sort: "CHANNEL_ACTIVITY" };
  const env = createEnv({ cache });
  await env.boot();
  await env.respond([guideEntry(1)]);
  assert.deepEqual(env.keys(), [uc(1), uc(8)]);
});

const shelf = (...ids) => ({ itemSectionRenderer: { contents: [{ shelfRenderer: { content: { expandedShelfContentsRenderer: {
  items: ids.map((n) => ({ channelRenderer: { channelId: uc(n), title: { simpleText: `e${n}` },
    navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: `/@e${n}` } } },
    thumbnail: { thumbnails: [{ url: "https://yt3.example/t.jpg", width: 88 }] } } })) } } } }] } });
// 実データの形: 最上位に endpoint は無く（responseContext, contents, header, ...）、印は tab と responseContext にある。
const data = ({ tabEndpoint, browseId } = {}, ...shelves) => ({
  responseContext: { serviceTrackingParams: [{ service: "GFEEDBACK", params: browseId ? [{ key: "browse_id", value: browseId }] : [] }] },
  contents: { twoColumnBrowseResultsRenderer: { tabs: [
    { tabRenderer: { endpoint: tabEndpoint, content: { sectionListRenderer: { contents: shelves } } } }] } },
  header: {}, trackingParams: "x",
});
const channelsTab = { browseEndpoint: { browseId: "FEchannels" } };
const script = (json) => ({ textContent: `var ytInitialData = ${JSON.stringify(json)};` });

test("/feed/channels の ytInitialData: 棚順と channelId を取り込み、前ページの ytInitialData は使わない", async () => {
  const ok = createEnv({ pathname: "/feed/channels" });
  ok.scripts.push(script(data({ tabEndpoint: channelsTab }, shelf(11), shelf(12, 13))));
  await ok.boot();
  await ok.respond([guideEntry(1)]);
  assert.deepEqual(ok.keys(), [uc(1), uc(12), uc(13), uc(11)], "最後の棚の追加分が先");
  assert.equal(ok.fetchCalls, 0);
  assert.ok(ok.store.get(CACHE_KEY).includes("CHANNEL_ACTIVITY"), "sort を保存");

  const viaContext = createEnv({ pathname: "/feed/channels" });
  viaContext.scripts.push(script(data({ browseId: "FEchannels" }, shelf(11))));
  await viaContext.boot();
  await viaContext.respond([guideEntry(1)]);
  assert.deepEqual(viaContext.keys(), [uc(1), uc(11)], "responseContext の browse_id でも確定できる");
  assert.equal(viaContext.fetchCalls, 0);

  for (const unconfirmed of [data({}, shelf(11)), data({ tabEndpoint: { browseEndpoint: { browseId: "FEsearch" } }, browseId: "FEsearch" }, shelf(11))]) {
    const stale = createEnv({ pathname: "/feed/channels" });
    stale.scripts.push(script(unconfirmed));
    await stale.boot();
    await stale.respond([guideEntry(1)]);
    assert.deepEqual(stale.keys(), [uc(1)], "FEchannels と確定できなければ使わない");
    assert.equal(stale.fetchCalls, 1, "DOM も空なので fetch へ進む");
  }
});

test("読込後に SPA 遷移があれば、document の ytInitialData（古い）は使わない", async () => {
  const env = createEnv({ pathname: "/feed/channels" });
  env.scripts.push(script(data({ tabEndpoint: channelsTab }, shelf(11))));
  await env.boot();
  env.emitDocument("yt-navigate-finish");
  await env.flush();
  vm.runInContext("location.pathname = '/results'", env.context);
  env.emitDocument("yt-navigate-finish");
  vm.runInContext("location.pathname = '/feed/channels'", env.context);
  env.emitDocument("yt-navigate-finish");
  await env.flush();
  await env.respond([guideEntry(1)]);
  assert.deepEqual(env.keys(), [uc(1)], "遷移後は読込時のデータを使わない");
  assert.equal(env.fetchCalls, 1, "DOM が空なので fetch へ進む");
});
