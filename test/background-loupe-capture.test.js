"use strict";
// background.js の LOUPE_REQUEST_CAPTURE（ルーペ用の captureVisibleTab 中継）を検証する。
// 別タブのピクセルを返さないこと、どの完了経路でも応答がちょうど 1 回であることが要点。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { G, loadBackground, senders } = require("./_background-harness");

const REQUEST = { action: G.Actions.LOUPE_REQUEST_CAPTURE };
const TAB = { tab: { id: 7, windowId: 3 } };
const DATA_URL = "data:image/jpeg;base64,AAAA";
const answer = (response) => ({ returned: true, responses: [response] });
const failed = (error) => answer({ ok: false, error });

/** query が呼ばれた順に答える。1 回目は capture 前の確認、2 回目は capture 後の確認。 */
const queries = (...answers) => {
  const pending = [...answers];
  return async () => {
    const next = pending.length > 1 ? pending.shift() : pending[0];
    if (next instanceof Error) throw next;
    return next;
  };
};
const active = (id) => [{ id }];

describe("LOUPE_REQUEST_CAPTURE", () => {
  it("a sender that is not a content script", async () => {
    const h = await loadBackground();
    const result = await h.send(REQUEST, senders.popup());
    assert.deepStrictEqual(result, { returned: false, responses: [{ ok: false, error: "sender-rejected" }] });
  });

  it("a content script whose tab has no window id", async () => {
    const h = await loadBackground();
    assert.deepStrictEqual(await h.send(REQUEST, senders.content({ tab: { id: 7 } })), failed("invalid-tab-id"));
  });

  it("a content script whose tab id is not an integer", async () => {
    const h = await loadBackground();
    assert.deepStrictEqual(await h.send(REQUEST, senders.content({ tab: { id: 7.5, windowId: 3 } })), failed("invalid-tab-id"));
  });

  it("the sender tab is the active tab of its window", async () => {
    const h = await loadBackground({ tabs: { query: queries(active(7)), captureVisibleTab: async () => DATA_URL } });
    assert.deepStrictEqual(await h.send(REQUEST, senders.content(TAB)), answer({ ok: true, dataUrl: DATA_URL }));
  });

  it("the capture asks for a JPEG of the sender window", async () => {
    const requests = [];
    const h = await loadBackground({
      tabs: { query: queries(active(7)), captureVisibleTab: async (windowId, options) => { requests.push({ windowId, options }); return DATA_URL; } },
    });
    await h.send(REQUEST, senders.content(TAB));
    assert.deepStrictEqual(requests, [{ windowId: 3, options: { format: "jpeg", quality: G.Loupe.CAPTURE_QUALITY } }]);
  });

  it("the sender tab is not the active tab", async () => {
    let captured = false;
    const h = await loadBackground({
      tabs: { query: queries(active(8)), captureVisibleTab: async () => { captured = true; return DATA_URL; } },
    });
    assert.deepStrictEqual(await h.send(REQUEST, senders.content(TAB)), failed("tab-not-active"));
    assert.equal(captured, false);
  });

  it("a window with no active tab", async () => {
    const h = await loadBackground({ tabs: { query: queries([]), captureVisibleTab: async () => DATA_URL } });
    assert.deepStrictEqual(await h.send(REQUEST, senders.content(TAB)), failed("tab-not-active"));
  });

  it("a capture that resolves to null", async () => {
    const h = await loadBackground({ tabs: { query: queries(active(7)), captureVisibleTab: async () => null } });
    assert.deepStrictEqual(await h.send(REQUEST, senders.content(TAB)), failed("no-capture"));
  });

  it("a capture that resolves to undefined", async () => {
    const h = await loadBackground({ tabs: { query: queries(active(7)), captureVisibleTab: async () => undefined } });
    assert.deepStrictEqual(await h.send(REQUEST, senders.content(TAB)), failed("no-capture"));
  });

  it("another tab became active after the capture", async () => {
    const h = await loadBackground({ tabs: { query: queries(active(7), active(8)), captureVisibleTab: async () => DATA_URL } });
    assert.deepStrictEqual(await h.send(REQUEST, senders.content(TAB)), failed("tab-changed"));
  });

  it("a tab activation in the same window during the capture", async () => {
    let h;
    h = await loadBackground({
      tabs: {
        query: queries(active(7)),
        captureVisibleTab: async () => { h.listeners.tabsOnActivated.forEach((listener) => listener({ windowId: 3, tabId: 7 })); return DATA_URL; },
      },
    });
    assert.deepStrictEqual(await h.send(REQUEST, senders.content(TAB)), failed("tab-changed"));
  });

  it("a tab activation in another window during the capture", async () => {
    let h;
    h = await loadBackground({
      tabs: {
        query: queries(active(7)),
        captureVisibleTab: async () => { h.listeners.tabsOnActivated.forEach((listener) => listener({ windowId: 4, tabId: 9 })); return DATA_URL; },
      },
    });
    assert.deepStrictEqual(await h.send(REQUEST, senders.content(TAB)), answer({ ok: true, dataUrl: DATA_URL }));
  });

  it("a query that fails", async () => {
    const h = await loadBackground({ tabs: { query: queries(new Error("no window")), captureVisibleTab: async () => DATA_URL } });
    assert.deepStrictEqual(await h.send(REQUEST, senders.content(TAB)), failed("no window"));
  });

  it("a capture that fails", async () => {
    const h = await loadBackground({
      tabs: { query: queries(active(7)), captureVisibleTab: async () => { throw new Error("quota exceeded"); } },
    });
    assert.deepStrictEqual(await h.send(REQUEST, senders.content(TAB)), failed("quota exceeded"));
  });
});
