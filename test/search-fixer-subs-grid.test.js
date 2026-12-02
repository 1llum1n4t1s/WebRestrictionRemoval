"use strict";
// search-fixer.js の /feed/channels グリッド（変更カードの即時更新・検索ツールバー・サムネ取得の待ち行列と取得本体・カード絞り込み）。
// cccc の cognitive が 5 を超える関数を、IIFE 内から seam 経由で直接呼ぶ。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadSearchFixer, trackingObserverClass } = require("./_search-fixer-harness");
const { createDocument, FakeElement } = require("./_fake-dom");

const SEAM = `{
  refreshChangedSubsGridCards, startSubsGridCardsObserver, get subsGridCardsObserver() { return subsGridCardsObserver; }, ensureSubsGridToolbar, scheduleSubsGridScan, applySubsGridCardFilter, drainSubsThumbnailFetchQueue, fetchAndInjectThumbnail,
  get active() { return active; }, set active(v) { active = v; }, get features() { return features; }, set features(v) { features = v; },
  get orphanCleanupRan() { return orphanCleanupRan; },
  get subsGridState() { return subsGridState; }, set subsGridState(v) { subsGridState = v; },
  get subsThumbFetchQueue() { return subsThumbFetchQueue; }, get subsThumbFetchingHandles() { return subsThumbFetchingHandles; },
  get subsThumbFetchActive() { return subsThumbFetchActive; },
  get subsThumbFetchAbort() { return subsThumbFetchAbort; }, set subsThumbFetchAbort(v) { subsThumbFetchAbort = v; }
}`;
const NODE = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
const TOOLBAR_ID = "__cpa-sfx-subs-toolbar";
const THUMB_CLASS = "__cpa-sfx-subs-thumb";
const CARD_MARKER = "data-cpa-subs-card";
const DAY = 24 * 60 * 60 * 1000;
const thumbKey = (handle) => `__cpa_subs_thumb_v6::${handle}`;
const vid = (n) => `v${String(n).padStart(10, "0")}`;
const UC = "UC" + "a".repeat(22);
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };

const chromeWith = (getMessage = (key) => key) => ({
  runtime: { id: "extension", onMessage: { addListener() {} } },
  i18n: { getMessage },
  storage: { local: { get: () => new Promise(() => {}), set: () => Promise.resolve() }, onChanged: { addListener() {} } },
});

/** 起動済みの search-fixer を、マスター ON・グリッド ON・/feed/channels の状態で作る。 */
const setup = ({ fetch, chrome, state = false } = {}) => {
  const document = createDocument();
  const observers = [];
  const env = loadSearchFixer({
    seam: SEAM, pathname: "/feed/channels", document, fetch, chrome,
    globals: { Node: NODE, Element: FakeElement, IntersectionObserver: trackingObserverClass(observers), MutationObserver: trackingObserverClass(observers) },
  });
  env.fns.active = true;
  env.fns.features = { subsChannelsGrid: true };
  env.fns.subsThumbFetchAbort = new AbortController();
  if (state) env.fns.subsGridState = { toolbar: null, search: { value: "" }, observer: null };
  return { ...env, document, observerList: observers };
};

/** FakeElement に無い appendChild を足した要素（本番コードが appendChild を呼ぶため）。 */
const element = (tag) => {
  const node = new FakeElement(tag);
  node.appendChild = (child) => { node.append(child); return child; };
  return node;
};

const el = (tag, id, text = "") => {
  const node = element(tag);
  if (id) node.id = id;
  node.textContent = text;
  return node;
};

/** ytd-channel-renderer を作る（親を渡せば接続される）。名前は #channel-title #text、ハンドルは #subscribers に置く。 */
const makeCard = ({ handle = "@alice", name = "Alice", subscribers = "", parent = null, styled = false } = {}) => {
  const card = element("ytd-channel-renderer");
  const main = el("a", "main-link");
  main.setAttribute("href", `/${handle}`);
  const title = el("div", "channel-title");
  title.append(el("span", "text", name));
  main.append(title);
  const info = el("div", "info-section");
  info.append(main, el("div", "subscribers", subscribers));
  card.append(info, el("div", "avatar-section"));
  if (styled) card.setAttribute("data-cpa-subs-styled", "");
  parent?.append(card);
  return card;
};

const writesOf = (card) => {
  const writes = [];
  for (const method of ["setAttribute", "removeAttribute"]) {
    const original = card[method].bind(card);
    card[method] = (...args) => { writes.push([method, ...args]); return original(...args); };
  }
  return writes;
};

const textRecord = (type, target) => ({ type, target });

describe("refreshChangedSubsGridCards", () => {
  const withCard = (options) => {
    const env = setup({ state: true });
    const card = makeCard({ parent: env.document.body, styled: true, ...options });
    return { ...env, card, main: card.querySelector("#main-link"), title: card.querySelector("#channel-title") };
  };

  it("no grid state", () => {
    const { fns, card, title } = withCard();
    fns.subsGridState = null;
    assert.equal(fns.refreshChangedSubsGridCards([textRecord("childList", title)]), false);
    assert.equal(card.querySelector("#main-link").getAttribute("data-cpa-clean-name"), null);
  });

  it("a name change inside the channel title of a styled card", () => {
    const { fns, card, main, title } = withCard();
    card.querySelector("#text").textContent = "Renamed";
    assert.equal(fns.refreshChangedSubsGridCards([textRecord("childList", title)]), true);
    assert.equal(main.getAttribute("data-cpa-clean-name"), "Renamed");
  });

  it("a character data change whose target is a text node", () => {
    const { fns, card, main } = withCard();
    card.querySelector("#text").textContent = "Typed";
    const textNode = { nodeType: 3, parentElement: card.querySelector("#text") };
    assert.equal(fns.refreshChangedSubsGridCards([textRecord("characterData", textNode)]), true);
    assert.equal(main.getAttribute("data-cpa-clean-name"), "Typed");
  });

  it("a text node without a parent element", () => {
    const { fns } = withCard();
    assert.equal(fns.refreshChangedSubsGridCards([textRecord("characterData", { nodeType: 3, parentElement: null })]), false);
  });

  it("an href attribute change on the main link", () => {
    const { fns, card, main } = withCard();
    main.setAttribute("data-cpa-clean-name", "Alice");
    card.setAttribute("data-cpa-card-href", "/@alice");
    card.setAttribute(CARD_MARKER, "");
    main.setAttribute("href", "/@bob");
    assert.equal(fns.refreshChangedSubsGridCards([textRecord("attributes", main)]), true);
    assert.equal(card.getAttribute("data-cpa-card-href"), "/@bob");
  });

  it("an attribute change on an element other than the main link", () => {
    const { fns, title } = withCard();
    assert.equal(fns.refreshChangedSubsGridCards([textRecord("attributes", title)]), false);
  });

  it("a child list change outside the name, subscribers, link and info areas", () => {
    const { fns, card } = withCard();
    assert.equal(fns.refreshChangedSubsGridCards([textRecord("childList", card.querySelector("#avatar-section"))]), false);
  });

  it("a change in a card that has not been styled yet", () => {
    const { fns, title, card } = withCard({ styled: false });
    assert.equal(fns.refreshChangedSubsGridCards([textRecord("childList", title)]), false);
    assert.equal(card.hasAttribute("data-cpa-subs-styled"), false);
  });

  it("a change in a card that is no longer connected", () => {
    const { fns, title, card } = withCard();
    card.remove();
    assert.equal(fns.refreshChangedSubsGridCards([textRecord("childList", title)]), false);
  });

  it("an empty list of records", () => {
    assert.equal(withCard().fns.refreshChangedSubsGridCards([]), false);
  });

  it("a renamed card that no longer matches the search text", () => {
    const { fns, card, title } = withCard({ name: "Alice" });
    fns.subsGridState.search = { value: "  BOB " };
    fns.refreshChangedSubsGridCards([textRecord("childList", title)]);
    assert.equal(card.hasAttribute("hidden"), true);
  });

  it("a hidden shelf whose only card now matches the search text", () => {
    const env = setup({ state: true });
    const shelf = new FakeElement("ytd-shelf-renderer");
    shelf.setAttribute("hidden", "");
    shelf.setAttribute("data-cpa-shelf-empty", "");
    env.document.body.append(shelf);
    const card = makeCard({ parent: shelf, styled: true });
    card.setAttribute("hidden", "");
    env.fns.subsGridState.search = { value: "alice" };
    env.fns.refreshChangedSubsGridCards([textRecord("childList", card.querySelector("#channel-title"))]);
    assert.deepEqual([shelf.hasAttribute("hidden"), shelf.hasAttribute("data-cpa-shelf-empty")], [false, false]);
  });
});

describe("ensureSubsGridToolbar", () => {
  const sectionList = (document, withContents = true) => {
    const section = new FakeElement("ytd-section-list-renderer");
    const contents = el("div", "contents");
    if (withContents) section.append(contents);
    document.body.append(section);
    return { section, contents };
  };

  it("an existing toolbar and no state", () => {
    const { fns, document } = setup();
    const toolbar = el("div", TOOLBAR_ID);
    const input = new FakeElement("input");
    toolbar.append(input);
    document.body.append(toolbar);
    fns.ensureSubsGridToolbar();
    assert.deepEqual(fns.subsGridState, { toolbar, search: input, observer: null });
  });

  it("an existing toolbar and an existing state", () => {
    const { fns, document } = setup();
    document.body.append(el("div", TOOLBAR_ID));
    const state = { toolbar: null, search: null, observer: "kept" };
    fns.subsGridState = state;
    fns.ensureSubsGridToolbar();
    assert.equal(fns.subsGridState, state);
  });

  it("no toolbar yet, with a section list", () => {
    const { fns, document } = setup();
    const { section, contents } = sectionList(document);
    fns.ensureSubsGridToolbar();
    assert.deepEqual(section.children, [fns.subsGridState.toolbar, contents]);
  });

  it("no toolbar yet, with a section list that has no contents", () => {
    const { fns, document } = setup();
    const { section } = sectionList(document, false);
    fns.ensureSubsGridToolbar();
    assert.deepEqual(section.children, [fns.subsGridState.toolbar]);
  });

  it("no toolbar yet, without a section list", () => {
    const { fns } = setup();
    fns.ensureSubsGridToolbar();
    assert.equal(fns.subsGridState.toolbar.parentElement, null);
  });

  it("the toolbar content", () => {
    const { fns } = setup();
    fns.ensureSubsGridToolbar();
    const { toolbar, search } = fns.subsGridState;
    assert.deepEqual([toolbar.id, toolbar.children, search.type, search.autocomplete, search.spellcheck], [TOOLBAR_ID, [search], "search", "off", false]);
  });

  it("a placeholder from the locale", () => {
    const { fns } = setup({ chrome: chromeWith((key) => (key === "subsSearchPlaceholder" ? "Search" : "")) });
    fns.ensureSubsGridToolbar();
    assert.equal(fns.subsGridState.search.placeholder, "Search");
  });

  it("a locale without the placeholder message", () => {
    const { fns } = setup({ chrome: chromeWith(() => "") });
    fns.ensureSubsGridToolbar();
    assert.equal(fns.subsGridState.search.placeholder, "Filter by channel name or handle");
  });

  it("a state whose old observer is still watching", () => {
    const { fns } = setup();
    const old = { disconnects: 0, disconnect() { this.disconnects += 1; } };
    fns.subsGridState = { toolbar: null, search: null, observer: old };
    fns.ensureSubsGridToolbar();
    assert.deepEqual([old.disconnects, fns.subsGridState.observer], [1, null]);
  });

  it("a state whose old observer throws on disconnect", () => {
    const { fns } = setup();
    fns.subsGridState = { toolbar: null, search: null, observer: { disconnect() { throw new Error("gone"); } } };
    fns.ensureSubsGridToolbar();
    assert.notEqual(fns.subsGridState.toolbar, null);
  });

  it("typing twice before the debounce ends", () => {
    const env = setup();
    env.fns.ensureSubsGridToolbar();
    const { search } = env.fns.subsGridState;
    search.dispatch("input");
    search.dispatch("input");
    assert.deepEqual(env.timers.filter((timer) => !timer.cancelled).map((timer) => timer.ms), [80]);
  });

  it("the debounce ending with a search text that matches no card", () => {
    const env = setup();
    const card = makeCard({ parent: env.document.body });
    env.fns.ensureSubsGridToolbar();
    env.fns.subsGridState.search.value = "zzz";
    env.fns.subsGridState.search.dispatch("input");
    env.flushTimers();
    assert.equal(card.hasAttribute("hidden"), true);
  });
});

describe("scheduleSubsGridScan", () => {
  const intersection = (observers) => observers.find((observer) => observer.options?.rootMargin);

  it("no grid state", () => {
    const { fns, document, observerList } = setup();
    makeCard({ parent: document.body });
    fns.scheduleSubsGridScan();
    assert.equal(observerList.length, 0);
  });

  it("the first scan creates one observer with a 300px margin", () => {
    const { fns, observerList } = setup({ state: true });
    fns.scheduleSubsGridScan();
    assert.deepEqual([observerList.length, observerList[0].options, fns.subsGridState.observer === observerList[0]], [1, { rootMargin: "300px 0px" }, true]);
  });

  it("a second scan reuses the observer", () => {
    const { fns, observerList } = setup({ state: true });
    fns.scheduleSubsGridScan();
    fns.scheduleSubsGridScan();
    assert.equal(observerList.length, 1);
  });

  it("a new card is marked and observed", () => {
    const { fns, document, observerList } = setup({ state: true });
    const card = makeCard({ parent: document.body });
    fns.scheduleSubsGridScan();
    assert.deepEqual([card.hasAttribute(CARD_MARKER), observerList[0].observed.map((entry) => entry.target)], [true, [card]]);
  });

  it("a card that already has the marker", () => {
    const { fns, document, observerList } = setup({ state: true });
    const card = makeCard({ parent: document.body });
    card.setAttribute(CARD_MARKER, "");
    fns.scheduleSubsGridScan();
    assert.deepEqual(observerList[0].observed, []);
  });

  it("a card is styled on every scan", () => {
    const { fns, document } = setup({ state: true });
    const card = makeCard({ parent: document.body });
    fns.scheduleSubsGridScan();
    assert.equal(card.hasAttribute("data-cpa-subs-styled"), true);
  });

  it("an intersecting card starts its thumbnail fetch and stops being observed", () => {
    const calls = [];
    const { fns, document, observerList } = setup({ state: true, fetch: (url) => { calls.push(url); return new Promise(() => {}); } });
    const card = makeCard({ parent: document.body });
    fns.scheduleSubsGridScan();
    intersection(observerList).callback([{ isIntersecting: true, target: card }]);
    assert.deepEqual([intersection(observerList).unobserved, calls], [[card], ["/@alice/videos"]]);
  });

  it("a card that is not intersecting", () => {
    const calls = [];
    const { fns, document, observerList } = setup({ state: true, fetch: (url) => { calls.push(url); return new Promise(() => {}); } });
    const card = makeCard({ parent: document.body });
    fns.scheduleSubsGridScan();
    intersection(observerList).callback([{ isIntersecting: false, target: card }]);
    assert.deepEqual([intersection(observerList).unobserved, calls], [[], []]);
  });

  it("a notification from an observer that was replaced", () => {
    const calls = [];
    const { fns, document, observerList } = setup({ state: true, fetch: (url) => { calls.push(url); return new Promise(() => {}); } });
    const card = makeCard({ parent: document.body });
    fns.scheduleSubsGridScan();
    fns.subsGridState.observer = { replaced: true };
    intersection(observerList).callback([{ isIntersecting: true, target: card }]);
    assert.deepEqual([intersection(observerList).unobserved, calls], [[], []]);
  });

  it("a notification after the grid state was cleared", () => {
    const { fns, document, observerList } = setup({ state: true });
    const card = makeCard({ parent: document.body });
    fns.scheduleSubsGridScan();
    fns.subsGridState = null;
    intersection(observerList).callback([{ isIntersecting: true, target: card }]);
    assert.deepEqual(intersection(observerList).unobserved, []);
  });

  it("a notification after the extension context was lost", () => {
    const env = setup({ state: true });
    const card = makeCard({ parent: env.document.body });
    env.fns.scheduleSubsGridScan();
    env.chrome.runtime.id = undefined;
    intersection(env.observerList).callback([{ isIntersecting: true, target: card }]);
    assert.deepEqual([env.fns.orphanCleanupRan, intersection(env.observerList).unobserved], [true, []]);
  });
});

describe("applySubsGridCardFilter", () => {
  const filtered = (cardOptions, q, hidden = false) => {
    const { fns } = setup();
    const card = makeCard(cardOptions);
    if (hidden) card.setAttribute("hidden", "");
    const writes = writesOf(card);
    fns.applySubsGridCardFilter(card, q);
    return { card, writes };
  };

  it("an empty query on a hidden card", () => {
    const { card } = filtered({}, "", true);
    assert.equal(card.hasAttribute("hidden"), false);
  });

  it("an empty query on a visible card", () => {
    assert.deepEqual(filtered({}, "").writes, []);
  });

  it("a name that contains the query, case-insensitively", () => {
    const { card, writes } = filtered({ name: "ALICE Channel" }, "alice");
    assert.deepEqual([card.hasAttribute("hidden"), writes], [false, []]);
  });

  it("a handle that contains the query", () => {
    const { card, writes } = filtered({ name: "Alice", subscribers: "@Wonder" }, "wonder");
    assert.deepEqual([card.hasAttribute("hidden"), writes], [false, []]);
  });

  it("a visible card that matches neither name nor handle", () => {
    const { card } = filtered({ name: "Alice", subscribers: "@wonder" }, "zzz");
    assert.equal(card.getAttribute("hidden"), "");
  });

  it("a hidden card that matches the query", () => {
    const { card } = filtered({ name: "Alice" }, "ali", true);
    assert.equal(card.hasAttribute("hidden"), false);
  });

  it("a hidden card that does not match the query", () => {
    const { writes } = filtered({ name: "Alice" }, "zzz", true);
    assert.deepEqual(writes, []);
  });
});

describe("drainSubsThumbnailFetchQueue", () => {
  const queued = (env, count) => {
    for (let i = 0; i < count; i++) {
      const card = makeCard({ handle: `@ch${i}`, parent: env.document.body });
      env.fns.subsThumbFetchQueue.push({ card, handle: `@ch${i}` });
      env.fns.subsThumbFetchingHandles.add(`@ch${i}`);
    }
  };
  const recordingFetch = (calls, response = () => new Promise(() => {})) => (url) => { calls.push(url); return response(url); };

  it("the extension context was lost", () => {
    const calls = [];
    const env = setup({ state: true, fetch: recordingFetch(calls) });
    queued(env, 1);
    env.chrome.runtime.id = undefined;
    env.fns.drainSubsThumbnailFetchQueue();
    assert.deepEqual([env.fns.orphanCleanupRan, calls], [true, []]);
  });

  it("no grid state", () => {
    const calls = [];
    const env = setup({ fetch: recordingFetch(calls) });
    queued(env, 1);
    env.fns.drainSubsThumbnailFetchQueue();
    assert.deepEqual([calls, env.fns.subsThumbFetchQueue.length], [[], 1]);
  });

  it("no grid state creates no abort controller", () => {
    const env = setup({ fetch: recordingFetch([]) });
    queued(env, 1);
    env.fns.subsThumbFetchAbort = null;
    env.fns.drainSubsThumbnailFetchQueue();
    assert.equal(env.fns.subsThumbFetchAbort, null);
  });

  it("an empty queue", () => {
    const env = setup({ state: true });
    env.fns.subsThumbFetchAbort = null;
    env.fns.drainSubsThumbnailFetchQueue();
    assert.equal(env.fns.subsThumbFetchAbort, null);
  });

  it("a queue with no abort controller yet", () => {
    const env = setup({ state: true, fetch: recordingFetch([]) });
    queued(env, 1);
    env.fns.subsThumbFetchAbort = null;
    env.fns.drainSubsThumbnailFetchQueue();
    assert.equal(env.fns.subsThumbFetchAbort instanceof AbortController, true);
  });

  it("three queued cards while fetches stay pending", () => {
    const calls = [];
    const env = setup({ state: true, fetch: recordingFetch(calls) });
    queued(env, 3);
    env.fns.drainSubsThumbnailFetchQueue();
    assert.deepEqual([calls, env.fns.subsThumbFetchActive, env.fns.subsThumbFetchQueue.length], [["/@ch0/videos", "/@ch1/videos"], 2, 1]);
  });

  it("three queued cards whose fetches finish", async () => {
    const calls = [];
    const env = setup({ state: true, fetch: recordingFetch(calls, () => Promise.resolve({ ok: false })) });
    queued(env, 3);
    env.fns.drainSubsThumbnailFetchQueue();
    await settle();
    assert.deepEqual([calls.filter((url) => url.endsWith("/videos")), env.fns.subsThumbFetchActive, env.fns.subsThumbFetchQueue.length], [["/@ch0/videos", "/@ch1/videos", "/@ch2/videos"], 0, 0]);
  });

  it("the handles of finished cards", async () => {
    const env = setup({ state: true, fetch: recordingFetch([], () => Promise.resolve({ ok: false })) });
    queued(env, 3);
    env.fns.drainSubsThumbnailFetchQueue();
    await settle();
    assert.deepEqual([...env.fns.subsThumbFetchingHandles], []);
  });
});

describe("fetchAndInjectThumbnail", () => {
  const HANDLE = "@alice";
  const page = (html) => ({ ok: true, status: 200, text: async () => html });
  const head = (status, length = null) => ({ ok: status < 400, status, headers: { get: () => (length === null ? null : String(length)) } });
  /** 動画 ID の並びと LIVE / 配信予定のバッジを含む HTML。 */
  const html = (ids, { live = [], upcoming = [], externalId = "" } = {}) => [
    ...ids.map((id) => `{"videoId":"${id}"}`),
    ...live.map((id) => `"badgeStyle":"THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE","animationActivationTargetId":"${id}"`),
    ...upcoming.map((id) => `"text":"配信予定","animationActivationTargetId":"${id}"`),
    externalId ? `"externalId":"${externalId}"` : "",
  ].join("");
  const maxres = (id) => `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;
  const hq = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

  /** routes: URL → 応答 | 関数 | Error。無い URL は拒否する。 */
  const run = async (routes, { cardOptions, state = true, prepare, enabled = true } = {}) => {
    const calls = [];
    const fetch = async (url, options) => {
      calls.push({ url, options });
      const route = routes[url];
      const result = typeof route === "function" ? await route(url, options, env) : route;
      if (!result || result instanceof Error) throw result ?? new Error(`no route: ${url}`);
      return result;
    };
    const env = setup({ fetch, state });
    if (!enabled) env.fns.features = {};
    const card = makeCard({ handle: HANDLE, parent: env.document.body, ...cardOptions });
    prepare?.(env, card);
    await env.fns.fetchAndInjectThumbnail(card);
    const img = card.querySelector(`.${THUMB_CLASS}`);
    const cache = env.store.get(thumbKey(HANDLE));
    return { env, card, img, calls, urls: calls.map((call) => call.url), cache: cache ? JSON.parse(cache) : null };
  };
  const okVideos = { [`/${HANDLE}/videos`]: page(html([vid(1)], { externalId: UC })), [maxres(vid(1))]: head(200) };

  it("a channel whose first video has a maxres thumbnail", async () => {
    const { img } = await run(okVideos);
    assert.deepEqual([img.src, img.referrerPolicy, img.loading, img.alt, img.className], [maxres(vid(1)), "no-referrer", "lazy", "", THUMB_CLASS]);
  });

  it("the image is placed in the avatar section", async () => {
    const { img, card } = await run(okVideos);
    assert.equal(img.parentElement, card.querySelector("#avatar-section"));
  });

  it("a card without an avatar section", async () => {
    const { img, card } = await run(okVideos, { prepare: (_env, target) => target.querySelector("#avatar-section").remove() });
    assert.equal(img.parentElement, card);
  });

  it("the adopted thumbnail is cached with the channel id and the current time", async () => {
    const { cache, env } = await run(okVideos);
    assert.deepEqual(cache, { thumbUrl: maxres(vid(1)), channelId: UC, ts: env.now });
  });

  it("the requests use same-origin credentials, manual redirects and the abort signal", async () => {
    const { calls } = await run(okVideos);
    const shape = ({ options }) => [options.credentials, options.redirect, options.signal instanceof AbortSignal, options.method];
    assert.deepEqual([calls[0], calls.at(-1)].map(shape), [["same-origin", "manual", true, undefined], ["omit", "manual", true, "HEAD"]]);
  });

  it("the thumbnail check sends no referrer", async () => {
    const { calls } = await run(okVideos);
    assert.equal(calls.at(-1).options.referrerPolicy, "no-referrer");
  });

  it("the grid feature is off", async () => {
    const { calls } = await run(okVideos, { enabled: false });
    assert.deepEqual(calls, []);
  });

  it("a main link that is not a channel handle", async () => {
    const { calls } = await run(okVideos, { prepare: (_env, card) => card.querySelector("#main-link").setAttribute("href", "/watch?v=1") });
    assert.deepEqual(calls, []);
  });

  it("a card without a main link", async () => {
    const { calls } = await run(okVideos, { prepare: (_env, card) => card.querySelector("#main-link").remove() });
    assert.deepEqual(calls, []);
  });

  describe("the cache", () => {
    const cached = (data) => (env) => env.store.set(thumbKey(HANDLE), JSON.stringify(data));

    it("a fresh cache entry with a thumbnail", async () => {
      const { img, calls } = await run({}, { prepare: (env, card) => cached({ thumbUrl: maxres(vid(9)), channelId: UC, ts: env.now })(env, card) });
      assert.deepEqual([img.src, calls], [maxres(vid(9)), []]);
    });

    it("a fresh cache entry that records a missing thumbnail", async () => {
      const { img, calls } = await run({}, { prepare: (env) => cached({ thumbUrl: null, channelId: UC, ts: env.now })(env) });
      assert.deepEqual([img, calls], [null, []]);
    });

    it("a cache entry older than a day", async () => {
      const { urls } = await run(okVideos, { prepare: (env) => cached({ thumbUrl: maxres(vid(9)), channelId: UC, ts: env.now - DAY - 1 })(env) });
      assert.equal(urls[0], `/${HANDLE}/videos`);
    });

    it("a broken cache entry", async () => {
      const { urls } = await run(okVideos, { prepare: (env) => env.store.set(thumbKey(HANDLE), "{broken") });
      assert.equal(urls[0], `/${HANDLE}/videos`);
    });
  });

  describe("the channel pages", () => {
    it("a videos page with a live badge", async () => {
      const { urls } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)], { live: [vid(1)] })), [maxres(vid(1))]: head(200) });
      assert.deepEqual(urls, [`/${HANDLE}/videos`, maxres(vid(1))]);
    });

    it("a videos page without a live badge", async () => {
      const { urls } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)])), [`/${HANDLE}/streams`]: page(html([vid(2)])), [maxres(vid(1))]: head(200), [maxres(vid(2))]: head(200) });
      assert.deepEqual(urls.slice(0, 2), [`/${HANDLE}/videos`, `/${HANDLE}/streams`]);
    });

    it("videos and streams candidates in page order", async () => {
      const { urls } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)])), [`/${HANDLE}/streams`]: page(html([vid(2)])), [maxres(vid(1))]: head(404), [maxres(vid(2))]: head(404) });
      assert.deepEqual(urls.slice(2, 4), [maxres(vid(1)), maxres(vid(2))]);
    });

    it("a videos page that is not ok", async () => {
      const { urls } = await run({ [`/${HANDLE}/videos`]: { ok: false }, [`/${HANDLE}/streams`]: page(html([vid(2)])), [maxres(vid(2))]: head(200) });
      assert.deepEqual(urls, [`/${HANDLE}/videos`, `/${HANDLE}/streams`, maxres(vid(2))]);
    });

    it("a videos request that fails", async () => {
      const { img } = await run({ [`/${HANDLE}/streams`]: page(html([vid(2)])), [maxres(vid(2))]: head(200) });
      assert.equal(img.src, maxres(vid(2)));
    });

    it("both pages empty", async () => {
      const { urls, cache } = await run({ [`/${HANDLE}/videos`]: page(""), [`/${HANDLE}/streams`]: { ok: false } });
      assert.deepEqual([urls, cache], [[`/${HANDLE}/videos`, `/${HANDLE}/streams`], null]);
    });

    it("a page without a channel id", async () => {
      const { cache } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)])), [maxres(vid(1))]: head(200) }, {});
      assert.equal(cache.channelId, null);
    });

    it("a channel id that is too short", async () => {
      const { cache } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)], { externalId: "UCshort" })), [maxres(vid(1))]: head(200) });
      assert.equal(cache.channelId, null);
    });
  });

  describe("the candidates", () => {
    it("a live video listed after normal videos", async () => {
      const { urls } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1), vid(2)], { live: [vid(2)] })), [maxres(vid(2))]: head(200), [maxres(vid(1))]: head(200) });
      assert.deepEqual(urls.slice(1, 3), [maxres(vid(2)), maxres(vid(1))]);
    });

    it("an upcoming video among normal videos", async () => {
      const { urls } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1), vid(2)], { upcoming: [vid(1)] })), [`/${HANDLE}/streams`]: page(""), [maxres(vid(2))]: head(200) });
      assert.deepEqual(urls.filter((url) => url.includes("maxres")), [maxres(vid(2))]);
    });

    it("a video that appears twice", async () => {
      const { urls } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1), vid(1)])), [`/${HANDLE}/streams`]: page(""), [maxres(vid(1))]: head(404), [hq(vid(1))]: head(404) });
      assert.deepEqual(urls.filter((url) => url.includes("maxres")), [maxres(vid(1))]);
    });

    it("twelve distinct videos", async () => {
      const ids = Array.from({ length: 12 }, (_, index) => vid(index));
      const routes = { [`/${HANDLE}/videos`]: page(html(ids)), [`/${HANDLE}/streams`]: page("") };
      for (const id of ids) routes[maxres(id)] = head(404);
      const { urls } = await run(routes);
      assert.deepEqual(urls.filter((url) => url.includes("maxres")), ids.slice(0, 10).map(maxres));
    });
  });

  describe("the maxres check", () => {
    it("the first candidate missing and the second present", async () => {
      const { img } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1), vid(2)])), [`/${HANDLE}/streams`]: page(""), [maxres(vid(1))]: head(404), [maxres(vid(2))]: head(200) });
      assert.equal(img.src, maxres(vid(2)));
    });

    it("a redirect status", async () => {
      const { urls } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)])), [`/${HANDLE}/streams`]: page(""), [maxres(vid(1))]: head(302), [hq(vid(1))]: head(404) });
      assert.equal(urls.includes(hq(vid(1))), true);
    });
  });

  describe("the hqdefault check", () => {
    const withHq = (status, length) => ({
      [`/${HANDLE}/videos`]: page(html([vid(1)], { externalId: UC })), [`/${HANDLE}/streams`]: page(""),
      [maxres(vid(1))]: head(404), [hq(vid(1))]: head(status, length),
    });

    it("a length just above 30000 bytes", async () => {
      const { img } = await run(withHq(200, 30001));
      assert.equal(img.src, hq(vid(1)));
    });

    it("a length of exactly 30000 bytes", async () => {
      const { img } = await run(withHq(200, 30000));
      assert.equal(img, null);
    });

    it("a length of exactly 30000 bytes is recorded as a missing thumbnail", async () => {
      const { cache, env } = await run(withHq(200, 30000));
      assert.deepEqual(cache, { thumbUrl: null, channelId: UC, ts: env.now });
    });

    it("a length header that is not a number", async () => {
      const { img } = await run(withHq(200, "12abc"));
      assert.equal(img, null);
    });

    it("a length header that is not a number is not recorded", async () => {
      const { cache } = await run(withHq(200, "12abc"));
      assert.equal(cache, null);
    });

    it("no length header", async () => {
      const { cache } = await run(withHq(200, null));
      assert.equal(cache, null);
    });

    it("a length that is not a safe integer", async () => {
      const { img } = await run(withHq(200, "99999999999999999999"));
      assert.equal(img, null);
    });

    it("a hqdefault status other than 200 and 404", async () => {
      const { cache } = await run(withHq(500, 50000));
      assert.equal(cache, null);
    });

    it("a hqdefault status of 404", async () => {
      const { cache } = await run(withHq(404));
      assert.deepEqual(cache.thumbUrl, null);
    });

    it("a hqdefault request that fails", async () => {
      const routes = withHq(404);
      routes[hq(vid(1))] = new Error("network");
      const { cache } = await run(routes);
      assert.equal(cache, null);
    });

    it("a maxres request that fails", async () => {
      const routes = withHq(404);
      routes[maxres(vid(1))] = new Error("network");
      const { cache } = await run(routes);
      assert.equal(cache, null);
    });
  });

  describe("a missing thumbnail", () => {
    it("every candidate missing on both checks", async () => {
      const { cache, img, env } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)], { externalId: UC })), [`/${HANDLE}/streams`]: page(""), [maxres(vid(1))]: head(404), [hq(vid(1))]: head(404) });
      assert.deepEqual([cache, img], [{ thumbUrl: null, channelId: UC, ts: env.now }, null]);
    });

    it("a streams page that could not be fetched", async () => {
      const { cache } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)])), [`/${HANDLE}/streams`]: { ok: false }, [maxres(vid(1))]: head(404), [hq(vid(1))]: head(404) });
      assert.equal(cache, null);
    });

    it("a videos page that could not be fetched", async () => {
      const { cache } = await run({ [`/${HANDLE}/videos`]: { ok: false }, [`/${HANDLE}/streams`]: page(html([vid(1)])), [maxres(vid(1))]: head(404), [hq(vid(1))]: head(404) });
      assert.equal(cache, null);
    });

    it("a live channel whose streams page was never requested", async () => {
      const { cache } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)], { live: [vid(1)] })), [maxres(vid(1))]: head(404), [hq(vid(1))]: head(404) });
      assert.deepEqual(cache.thumbUrl, null);
    });

    it("pages without any video id", async () => {
      const { cache, urls } = await run({ [`/${HANDLE}/videos`]: page("x"), [`/${HANDLE}/streams`]: page("y") });
      assert.deepEqual([cache, urls.length], [null, 2]);
    });
  });

  describe("an aborted fetch", () => {
    it("aborted while the videos page loads", async () => {
      const { urls } = await run({ [`/${HANDLE}/videos`]: (_url, _options, env) => { env.fns.subsThumbFetchAbort.abort(); return page(html([vid(1)])); } });
      assert.deepEqual(urls, [`/${HANDLE}/videos`]);
    });

    it("aborted while the streams page loads", async () => {
      const { urls } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)])), [`/${HANDLE}/streams`]: (_url, _options, env) => { env.fns.subsThumbFetchAbort.abort(); return page(html([vid(2)])); } });
      assert.deepEqual(urls, [`/${HANDLE}/videos`, `/${HANDLE}/streams`]);
    });

    it("aborted during the maxres checks", async () => {
      const { urls, cache } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)], { live: [vid(1)] })), [maxres(vid(1))]: (_url, _options, env) => { env.fns.subsThumbFetchAbort.abort(); return head(404); } });
      assert.deepEqual([urls.some((url) => url.includes("hqdefault")), cache], [false, null]);
    });

    it("aborted during the hqdefault checks", async () => {
      const { cache, img } = await run({ [`/${HANDLE}/videos`]: page(html([vid(1)], { live: [vid(1)] })), [maxres(vid(1))]: head(404), [hq(vid(1))]: (_url, _options, env) => { env.fns.subsThumbFetchAbort.abort(); return head(200, 50000); } });
      assert.deepEqual([cache, img], [null, null]);
    });
  });

  describe("after the fetch", () => {
    it("the extension context was lost", async () => {
      const { env, img } = await run({ ...okVideos, [maxres(vid(1))]: (_url, _options, e) => { e.chrome.runtime.id = undefined; return head(200); } });
      assert.deepEqual([env.fns.orphanCleanupRan, img], [true, null]);
    });

    it("the grid was turned off", async () => {
      const { img } = await run({ ...okVideos, [maxres(vid(1))]: (_url, _options, e) => { e.fns.subsGridState = null; return head(200); } });
      assert.equal(img, null);
    });

    it("the card was removed", async () => {
      const { img } = await run({ ...okVideos, [maxres(vid(1))]: (_url, _options, e) => { e.document.body.children[0].remove(); return head(200); } });
      assert.equal(img, null);
    });

    it("the card was reused for another channel", async () => {
      const { img } = await run({ ...okVideos, [maxres(vid(1))]: (_url, _options, e) => { e.document.body.children[0].querySelector("#main-link").setAttribute("href", "/@bob"); return head(200); } });
      assert.equal(img, null);
    });

    it("the card already has a thumbnail", async () => {
      const existing = new FakeElement("img");
      existing.className = THUMB_CLASS;
      const { card } = await run(okVideos, { prepare: (_env, target) => target.querySelector("#avatar-section").append(existing) });
      assert.deepEqual(card.querySelectorAll(`.${THUMB_CLASS}`), [existing]);
    });

    it("the thumbnail of a cached missing result is not drawn", async () => {
      const { img } = await run({}, { prepare: (env) => env.store.set(thumbKey(HANDLE), JSON.stringify({ thumbUrl: null, ts: env.now })) });
      assert.equal(img, null);
    });
  });

  describe("the image error fallback", () => {
    const failed = async (src) => {
      const { img } = await run(okVideos);
      img.src = src;
      img.onerror();
      return img;
    };

    it("a maxres image that fails to load", async () => {
      const img = await failed("https://i.ytimg.com/vi/x/maxresdefault.jpg");
      assert.equal(img.src, "https://i.ytimg.com/vi/x/mqdefault.jpg");
    });

    it("a hqdefault image that fails to load, with a query", async () => {
      const img = await failed("https://i.ytimg.com/vi/x/hqdefault.jpg?v=1");
      assert.equal(img.src, "https://i.ytimg.com/vi/x/mqdefault.jpg?v=1");
    });

    it("an image of another kind that fails to load", async () => {
      const img = await failed("https://i.ytimg.com/vi/x/sddefault.jpg");
      assert.equal(img.src, "https://i.ytimg.com/vi/x/sddefault.jpg");
    });

    it("the error handler runs only once", async () => {
      const img = await failed("https://i.ytimg.com/vi/x/maxresdefault.jpg");
      assert.equal(img.onerror, null);
    });
  });
});

describe("startSubsGridCardsObserver", () => {
  it("watching the whole body for child, text and href changes", () => {
    const env = setup();
    env.fns.startSubsGridCardsObserver();
    assert.deepEqual(env.fns.subsGridCardsObserver.observed, [{
      target: env.document.body,
      options: { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["href"] },
    }]);
  });

  it("a second start keeps the first observer", () => {
    const env = setup();
    env.fns.startSubsGridCardsObserver();
    const first = env.fns.subsGridCardsObserver;
    env.fns.startSubsGridCardsObserver();
    assert.equal(env.fns.subsGridCardsObserver, first);
  });

  it("a notification after the extension was reloaded cleans up", () => {
    const chrome = chromeWith();
    const env = setup({ chrome });
    env.fns.startSubsGridCardsObserver();
    chrome.runtime.id = undefined;
    env.fns.subsGridCardsObserver.callback([]);
    assert.equal(env.fns.orphanCleanupRan, true);
  });
});
