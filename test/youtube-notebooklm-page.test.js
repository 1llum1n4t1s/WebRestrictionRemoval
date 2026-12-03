"use strict";

/**
 * src/content/youtube-notebooklm.js のページ判定・URL 収集・ボタン配置のテスト。
 * detectPageKind / buildDefaultTitle / collectUrls / findAnchor / syncButton / runRescan が対象
 * （cccc 基準で低いその他の関数は書かない。NotebookLm の純粋関数は actions-notebooklm.test.js、
 * background 側は background-notebooklm.test.js が持つ）。
 *
 * 実行: `bun test ./test/youtube-notebooklm-page.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadNotebookLm, NotebookLm, Actions } = require("./_notebooklm-env");

const idOf = (n) => `v${String(n).padStart(10, "0")}`;
const urlOf = (id) => `https://www.youtube.com/watch?v=${id}`;

/** results ページにアンカーを置いた状態で有効化する。 */
const activeResults = () => {
  const env = loadNotebookLm();
  env.go("/results", "?search_query=cats");
  const anchor = env.mountAnchor("results");
  env.activate();
  return { env, anchor };
};

describe("detectPageKind", () => {
  const kindAt = (pathname) => {
    const env = loadNotebookLm({ pathname });
    return env.fns.detectPageKind();
  };

  it("the watch page", () => assert.equal(kindAt("/watch"), "watch"));
  it("the search results page", () => assert.equal(kindAt("/results"), "results"));
  it("the playlist page", () => assert.equal(kindAt("/playlist"), "playlist"));
  it("a handle channel videos tab", () => assert.equal(kindAt("/@someone/videos"), "channel"));
  it("a channel id streams tab", () => assert.equal(kindAt("/channel/UCabc_123-x/streams"), "channel"));
  it("a custom url channel videos tab", () => assert.equal(kindAt("/c/Name/videos"), "channel"));
  it("a legacy user channel streams tab", () => assert.equal(kindAt("/user/name/streams"), "channel"));
  it("a channel tab that is not videos or streams", () => assert.equal(kindAt("/@someone/shorts"), null));
  it("a channel videos path with a trailing segment", () => assert.equal(kindAt("/@someone/videos/extra"), null));
  it("a channel id that does not start with UC", () => assert.equal(kindAt("/channel/abc/videos"), null));
  it("the watch path with a trailing slash", () => assert.equal(kindAt("/watch/"), null));
  it("the home page", () => assert.equal(kindAt("/"), null));
});

describe("buildDefaultTitle", () => {
  const titleFor = (kind, { search = "", title = "" } = {}) => {
    const env = loadNotebookLm({ pathname: "/", search, title });
    return env.fns.buildDefaultTitle(kind);
  };

  it("a results page with a search query", () => {
    assert.equal(titleFor("results", { search: "?search_query=cute+cats", title: "cute cats - YouTube" }), "YouTube: cute cats");
  });

  it("a results page without a search query", () => {
    assert.equal(titleFor("results", { title: "Results - YouTube" }), "YouTube: Results");
  });

  it("a results page with an empty search query", () => {
    assert.equal(titleFor("results", { search: "?search_query=", title: "Results - YouTube" }), "YouTube: Results");
  });

  it("a watch page title with the YouTube suffix", () => {
    assert.equal(titleFor("watch", { title: "My video - YouTube" }), "YouTube: My video");
  });

  it("a watch page that ignores the search query", () => {
    assert.equal(titleFor("watch", { search: "?search_query=x", title: "My video" }), "YouTube: My video");
  });

  it("a title that is only the YouTube suffix", () => {
    assert.equal(titleFor("playlist", { title: " - YouTube" }), "YouTube");
  });

  it("an empty document title", () => {
    assert.equal(titleFor("channel", { title: "" }), "YouTube");
  });

  it("a suffix glued to the title without spaces", () => {
    assert.equal(titleFor("watch", { title: "Video-YouTube" }), "YouTube: Video");
  });

  it("a YouTube that is not at the end of the title stays", () => {
    assert.equal(titleFor("watch", { title: "YouTube tips" }), "YouTube: YouTube tips");
  });
});

describe("collectUrls", () => {
  it("the watch page returns its own normalized url", () => {
    const env = loadNotebookLm();
    env.go("/watch", `?v=${idOf(1)}&list=PLx`);
    assert.deepEqual(env.fns.collectUrls("watch"), [urlOf(idOf(1))]);
  });

  it("a watch page without a valid video id", () => {
    const env = loadNotebookLm();
    env.go("/watch", "?v=short");
    assert.deepEqual(env.fns.collectUrls("watch"), []);
  });

  it("a listing page with no rendered cards", () => {
    const env = loadNotebookLm();
    assert.deepEqual(env.fns.collectUrls("results"), []);
  });

  it("a listing page keeps card order and normalizes each href", () => {
    const env = loadNotebookLm();
    env.setCards(idOf(2), idOf(1));
    assert.deepEqual(env.fns.collectUrls("results"), [urlOf(idOf(2)), urlOf(idOf(1))]);
  });

  it("a listing page drops duplicate cards", () => {
    const env = loadNotebookLm();
    env.setCards(idOf(1), idOf(1), idOf(2));
    assert.deepEqual(env.fns.collectUrls("playlist"), [urlOf(idOf(1)), urlOf(idOf(2))]);
  });

  it("a listing page skips cards whose href is not a watch url", () => {
    const env = loadNotebookLm();
    env.cards = [
      { getAttribute: () => "https://example.com/watch?v=aaaaaaaaaaa" },
      { getAttribute: () => null },
      { getAttribute: () => `/watch?v=${idOf(3)}` },
    ];
    assert.deepEqual(env.fns.collectUrls("channel"), [urlOf(idOf(3))]);
  });

  it("a listing page one card over the collection limit drops the last card", () => {
    const env = loadNotebookLm();
    env.setCards(...Array.from({ length: NotebookLm.MAX_COLLECT + 1 }, (_, i) => idOf(i)));
    assert.deepEqual(
      env.fns.collectUrls("results"),
      Array.from({ length: NotebookLm.MAX_COLLECT }, (_, i) => urlOf(idOf(i))),
    );
  });

  it("a listing page exactly at the collection limit keeps every card", () => {
    const env = loadNotebookLm();
    env.setCards(...Array.from({ length: NotebookLm.MAX_COLLECT }, (_, i) => idOf(i)));
    assert.deepEqual(
      env.fns.collectUrls("results"),
      Array.from({ length: NotebookLm.MAX_COLLECT }, (_, i) => urlOf(idOf(i))),
    );
  });

  it("a listing page just under the collection limit keeps every card", () => {
    const env = loadNotebookLm();
    env.setCards(...Array.from({ length: NotebookLm.MAX_COLLECT - 1 }, (_, i) => idOf(i)));
    assert.deepEqual(
      env.fns.collectUrls("results"),
      Array.from({ length: NotebookLm.MAX_COLLECT - 1 }, (_, i) => urlOf(idOf(i))),
    );
  });

  it("a listing page only looks inside the search, browse and playlist columns", () => {
    const env = loadNotebookLm();
    env.fns.collectUrls("results");
    assert.deepEqual(env.queries, [
      'ytd-search #contents a[href*="/watch?v="], '
      + 'ytd-browse #contents a[href*="/watch?v="], '
      + 'ytd-playlist-video-list-renderer a[href*="/watch?v="]',
    ]);
  });
});

describe("findAnchor", () => {
  it("an unknown page kind", () => {
    const env = loadNotebookLm();
    assert.equal(env.fns.findAnchor("shorts"), null);
  });

  it("a page whose anchors are not rendered", () => {
    const env = loadNotebookLm();
    assert.equal(env.fns.findAnchor("watch"), null);
  });

  it("a visible anchor defaults to insert before and not row", () => {
    const env = loadNotebookLm();
    const el = env.mountAnchor("watch");
    assert.deepEqual(env.fns.findAnchor("watch"), { el, insert: "before", row: false });
  });

  it("only a lower-priority selector matches", () => {
    const env = loadNotebookLm();
    const el = env.mountAnchor("watch", { index: 2 });
    assert.equal(env.fns.findAnchor("watch").el, el);
  });

  it("two selectors match and the higher-priority one wins", () => {
    const env = loadNotebookLm();
    env.mountAnchor("watch", { index: 1 });
    const first = env.mountAnchor("watch", { index: 0 });
    assert.equal(env.fns.findAnchor("watch").el, first);
  });

  it("a hidden element before a visible one in the same selector", () => {
    const env = loadNotebookLm();
    env.mountAnchor("results", { visible: false });
    const visible = env.mountAnchor("results");
    assert.equal(env.fns.findAnchor("results").el, visible);
  });

  it("a hidden anchor falls through to the next selector", () => {
    const env = loadNotebookLm();
    env.mountAnchor("results", { index: 0, visible: false });
    const next = env.mountAnchor("results", { index: 1 });
    assert.equal(env.fns.findAnchor("results").el, next);
  });

  it("an anchor that was detached from the document", () => {
    const env = loadNotebookLm();
    env.mountAnchor("results").remove();
    assert.equal(env.fns.findAnchor("results"), null);
  });

  it("every anchor hidden", () => {
    const env = loadNotebookLm();
    env.mountAnchor("playlist", { index: 0, visible: false });
    env.mountAnchor("playlist", { index: 1, visible: false });
    assert.equal(env.fns.findAnchor("playlist"), null);
  });

  it("the playlist actions row inserts after and takes a whole row", () => {
    const env = loadNotebookLm();
    const el = env.mountAnchor("playlist", { index: 0 });
    assert.deepEqual(env.fns.findAnchor("playlist"), { el, insert: "after", row: true });
  });

  it("the playlist heading fallback inserts before and is not a row", () => {
    const env = loadNotebookLm();
    const el = env.mountAnchor("playlist", { index: 1 });
    assert.deepEqual(env.fns.findAnchor("playlist"), { el, insert: "before", row: false });
  });

  it("the channel subscribe button inserts after and is not a row", () => {
    const env = loadNotebookLm();
    const el = env.mountAnchor("channel", { index: 0 });
    assert.deepEqual(env.fns.findAnchor("channel"), { el, insert: "after", row: false });
  });

  it("the channel actions row fallback inserts after and is not a row", () => {
    const env = loadNotebookLm();
    const el = env.mountAnchor("channel", { index: 1 });
    assert.deepEqual(env.fns.findAnchor("channel"), { el, insert: "after", row: false });
  });

  it("the channel heading fallback inserts before and is not a row", () => {
    const env = loadNotebookLm();
    const el = env.mountAnchor("channel", { index: 2 });
    assert.deepEqual(env.fns.findAnchor("channel"), { el, insert: "before", row: false });
  });

  it("the last playlist heading fallback inserts before and is not a row", () => {
    const env = loadNotebookLm();
    const el = env.mountAnchor("playlist", { index: 3 });
    assert.deepEqual(env.fns.findAnchor("playlist"), { el, insert: "before", row: false });
  });
});

describe("syncButton", () => {
  /** watch ページにアンカーを置いて有効化し、先読みの応答まで流す。 */
  const activeWatch = async () => {
    const env = loadNotebookLm();
    env.activate();
    env.go("/watch", `?v=${idOf(1)}`);
    const anchor = env.mountAnchor("watch");
    return { env, anchor };
  };

  it("before the feature is active", () => {
    const env = loadNotebookLm();
    env.go("/watch", `?v=${idOf(1)}`);
    const anchor = env.mountAnchor("watch");
    env.fns.syncButton();
    assert.deepEqual([anchor.previousElementSibling, env.messages], [null, []]);
  });

  it("a page that is not a target detaches the button", async () => {
    const { env, anchor } = await activeWatch();
    env.fns.syncButton();
    env.go("/");
    env.fns.syncButton();
    assert.deepEqual([env.fns.rootEl.isConnected, anchor.previousElementSibling], [false, null]);
  });

  it("detaching also closes an open panel", async () => {
    const { env } = await activeWatch();
    env.fns.syncButton();
    env.fns.openPanel();
    env.go("/");
    env.fns.syncButton();
    assert.equal(env.fns.panelEl, null);
  });

  it("an anchor that is not rendered yet detaches the button", async () => {
    const { env, anchor } = await activeWatch();
    env.fns.syncButton();
    anchor.remove();
    env.fns.syncButton();
    assert.equal(env.fns.rootEl.isConnected, false);
  });

  it("the watch page places the button before the anchor with a fixed label", async () => {
    const { env, anchor } = await activeWatch();
    env.fns.syncButton();
    assert.deepEqual(
      [anchor.previousElementSibling, env.fns.btnEl.textContent, env.fns.rootEl.style.float],
      [env.fns.rootEl, "📓 Gemini Notebook", "right"],
    );
  });

  it("a localized label replaces the fallback", async () => {
    const { env } = await activeWatch();
    env.i18n.nlmSendLabel = "送信";
    env.fns.syncButton();
    assert.equal(env.fns.btnEl.textContent, "📓 送信");
  });

  it("the results page shows the rendered card count and floats left", () => {
    const { env } = activeResults();
    env.setCards(idOf(1), idOf(2));
    env.fns.syncButton();
    assert.deepEqual([env.fns.btnEl.textContent, env.fns.rootEl.style.float], ["📓 Gemini Notebook (2)", "left"]);
  });

  it("a results page with zero cards still shows the button", () => {
    const { env, anchor } = activeResults();
    assert.deepEqual([anchor.previousElementSibling, env.fns.btnEl.textContent], [env.fns.rootEl, "📓 Gemini Notebook (0)"]);
  });

  it("the playlist row places the button after the anchor as its own row", () => {
    const env = loadNotebookLm();
    env.go("/playlist", "?list=PLx");
    const anchor = env.mountAnchor("playlist", { index: 0 });
    env.activate();
    assert.deepEqual(
      [anchor.nextElementSibling, env.fns.rootEl.classList.contains("__cpa-nlm-root--row"), env.fns.rootEl.style.float],
      [env.fns.rootEl, true, "none"],
    );
  });

  it("moving to a non-row anchor drops the row layout", () => {
    const env = loadNotebookLm();
    env.go("/playlist", "?list=PLx");
    env.mountAnchor("playlist", { index: 0 });
    env.activate();
    env.go("/results", "?search_query=a");
    env.mountAnchor("results");
    env.fns.syncButton();
    assert.deepEqual(
      [env.fns.rootEl.classList.contains("__cpa-nlm-root--row"), env.fns.rootEl.style.float],
      [false, "left"],
    );
  });

  it("the channel page places the button after the subscribe anchor without float", () => {
    const env = loadNotebookLm();
    env.go("/@someone/videos");
    const anchor = env.mountAnchor("channel", { index: 0 });
    env.activate();
    assert.deepEqual([anchor.nextElementSibling, env.fns.rootEl.style.float], [env.fns.rootEl, "none"]);
  });

  it("a button already in place is not moved again", async () => {
    const { env, anchor } = await activeWatch();
    env.fns.syncButton();
    env.fns.syncButton();
    assert.equal(anchor.insertCalls, 1);
  });

  it("an anchor that fails to accept the button leaves the label unset", async () => {
    const { env, anchor } = await activeWatch();
    anchor.failInsert = true;
    env.fns.syncButton();
    assert.deepEqual([env.fns.btnEl.textContent, env.messages], ["", []]);
  });

  it("a send in progress keeps its own label", async () => {
    const { env } = await activeWatch();
    env.fns.syncButton();
    await env.settle();
    env.handlers[Actions.NOTEBOOK_LM_SEND] = () => new Promise(() => {});
    void env.fns.send(null);
    env.fns.syncButton();
    assert.equal(env.fns.btnEl.textContent, "📓 Sending…");
  });

  it("the first placement prefetches accounts and notebooks once", async () => {
    const { env } = await activeWatch();
    env.fns.syncButton();
    env.fns.syncButton();
    await env.settle();
    assert.deepEqual(
      env.messages.map((m) => m.action),
      [Actions.NOTEBOOK_LM_ACCOUNTS, Actions.NOTEBOOK_LM_LIST],
    );
  });

  it("a page without an anchor does not prefetch", async () => {
    const env = loadNotebookLm();
    env.activate();
    env.go("/watch", `?v=${idOf(1)}`);
    env.fns.syncButton();
    await env.settle();
    assert.deepEqual(env.messages, []);
  });
});

describe("runRescan", () => {
  it("nothing scheduled", () => {
    const { env } = activeResults();
    env.setCards(idOf(1));
    env.fns.runRescan();
    assert.equal(env.fns.btnEl.textContent, "📓 Gemini Notebook (0)");
  });

  it("outside the throttle window the rescan syncs immediately", () => {
    const { env } = activeResults();
    env.setCards(idOf(1), idOf(2));
    env.fns.scheduleRescan();
    env.rafs[0]();
    assert.equal(env.fns.btnEl.textContent, "📓 Gemini Notebook (2)");
  });

  it("a rescan cancels the fallback timer", () => {
    const { env } = activeResults();
    env.fns.scheduleRescan();
    assert.equal(env.pendingTimers(250).length, 1);
    env.rafs[0]();
    assert.equal(env.pendingTimers(250).length, 0);
  });

  it("inside the throttle window the sync is deferred to one trailing timer", () => {
    const { env } = activeResults();
    env.fns.scheduleRescan();
    env.rafs[0]();
    env.setCards(idOf(1));
    env.fns.scheduleRescan();
    env.rafs[1]();
    assert.deepEqual(
      [env.fns.btnEl.textContent, env.pendingTimers(800).length],
      ["📓 Gemini Notebook (0)", 1],
    );
  });

  it("a second rescan inside the window does not add another trailing timer", () => {
    const { env } = activeResults();
    env.fns.scheduleRescan();
    env.rafs[0]();
    env.fns.scheduleRescan();
    env.rafs[1]();
    env.fns.scheduleRescan();
    env.rafs[2]();
    assert.equal(env.pendingTimers(800).length, 1);
  });

  it("exactly at the end of the throttle window the sync runs immediately", () => {
    const { env } = activeResults();
    env.fns.scheduleRescan();
    env.rafs[0]();
    env.setCards(idOf(1));
    env.now += 800;
    env.fns.scheduleRescan();
    env.rafs[1]();
    assert.deepEqual(
      [env.fns.btnEl.textContent, env.pendingTimers(800).length],
      ["📓 Gemini Notebook (1)", 0],
    );
  });

  it("one millisecond before the end of the window the sync is deferred by one millisecond", () => {
    const { env } = activeResults();
    env.fns.scheduleRescan();
    env.rafs[0]();
    env.setCards(idOf(1));
    env.now += 799;
    env.fns.scheduleRescan();
    env.rafs[1]();
    assert.deepEqual(
      [env.fns.btnEl.textContent, env.pendingTimers(1).length],
      ["📓 Gemini Notebook (0)", 1],
    );
  });

  it("the trailing timer applies the latest count", () => {
    const { env } = activeResults();
    env.fns.scheduleRescan();
    env.rafs[0]();
    env.setCards(idOf(1), idOf(2), idOf(3));
    env.fns.scheduleRescan();
    env.rafs[1]();
    env.runTimer(env.timers.findIndex((t) => t.ms === 800));
    assert.equal(env.fns.btnEl.textContent, "📓 Gemini Notebook (3)");
  });
});
