"use strict";

/**
 * src/content/youtube-notebooklm.js の送信 send のテスト。
 * 送信は chrome.runtime.sendMessage の偽物（env.handlers）に向かい、ボタン・パネル・window.open の状態を確かめる。
 *
 * 実行: `bun test ./test/youtube-notebooklm-send.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadNotebookLm, defer, NotebookLm, Actions } = require("./_notebooklm-env");

const SEND = Actions.NOTEBOOK_LM_SEND;
const TTL = NotebookLm.ACCOUNTS_CACHE_TTL_MS;
const WATCH_URL = "https://www.youtube.com/watch?v=aaaaaaaaaaa";

/** watch ページにボタンを置いて有効化し、先読みの応答まで流した状態にする。 */
const readyWatch = async () => {
  const env = loadNotebookLm({ title: "My video - YouTube" });
  env.go("/watch", "?v=aaaaaaaaaaa");
  env.mountAnchor("watch");
  env.activate();
  await env.settle();
  return env;
};

describe("send", () => {
  it("before the feature is active", async () => {
    const env = loadNotebookLm();
    env.go("/watch", "?v=aaaaaaaaaaa");
    await env.fns.send(null);
    assert.deepEqual(env.messages, []);
  });

  it("after the extension context is gone", async () => {
    const env = await readyWatch();
    env.chrome.runtime.id = undefined;
    await env.fns.send(null);
    assert.equal(env.sent(SEND).length, 0);
  });

  it("a second send while one is running", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => new Promise(() => {});
    void env.fns.send(null);
    await env.fns.send("nb-1");
    assert.equal(env.sent(SEND).length, 1);
  });

  it("an expired account cache reloads candidates instead of sending", async () => {
    const env = await readyWatch();
    env.fns.accounts = [{ index: 0, email: "a@example.com" }];
    env.fns.accountsAt = env.now - TTL;
    await env.fns.send(null);
    await env.settle();
    assert.deepEqual(
      [env.sent(SEND).length, env.sent(Actions.NOTEBOOK_LM_LIST).length > 0],
      [0, true],
    );
  });

  it("accounts still loading reloads candidates instead of sending", async () => {
    const env = await readyWatch();
    env.handlers[Actions.NOTEBOOK_LM_ACCOUNTS] = () => new Promise(() => {});
    void env.fns.loadAccounts();
    await env.fns.send(null);
    assert.equal(env.sent(SEND).length, 0);
  });

  it("a page that is not a target", async () => {
    const env = await readyWatch();
    env.go("/");
    await env.fns.send(null);
    assert.equal(env.sent(SEND).length, 0);
  });

  it("no videos with an open panel shows an error and sends nothing", async () => {
    const env = await readyWatch();
    env.go("/results", "?search_query=a");
    env.fns.openPanel();
    await env.settle();
    await env.fns.send(null);
    assert.deepEqual(
      [env.sent(SEND).length, env.fns.panelState, env.fns.panelEl.children[0].textContent],
      [0, "error", "No videos found to send"],
    );
  });

  it("no videos without a panel sends nothing and shows nothing", async () => {
    const env = await readyWatch();
    env.go("/results", "?search_query=a");
    await env.fns.send(null);
    assert.deepEqual([env.sent(SEND).length, env.fns.panelEl], [0, null]);
  });

  it("an existing notebook receives urls, source count, account and title", async () => {
    const env = await readyWatch();
    env.fns.accountIndex = 2;
    await env.fns.send("nb-1", 5);
    assert.deepEqual(env.sent(SEND), [{
      action: SEND,
      data: { urls: [WATCH_URL], notebookId: "nb-1", existingSources: 5, accountIndex: 2, title: "YouTube: My video" },
    }]);
  });

  it("a new notebook sends no id and zero existing sources", async () => {
    const env = await readyWatch();
    await env.fns.send(null);
    const { notebookId, existingSources } = env.sent(SEND)[0].data;
    assert.deepEqual([notebookId, existingSources], [null, 0]);
  });

  it("the panel closes and the button shows the sending label", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => new Promise(() => {});
    env.fns.openPanel();
    await env.settle();
    void env.fns.send(null);
    assert.deepEqual(
      [env.fns.panelEl, env.fns.sending, env.fns.btnEl.textContent],
      [null, true, "📓 Sending…"],
    );
  });

  it("success keeps the sending label when nothing was skipped", async () => {
    const env = await readyWatch();
    await env.fns.send(null);
    assert.equal(env.fns.btnEl.textContent, "📓 Sending…");
  });

  it("success with skipped items reports how many", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => ({ ok: true, opened: true, skipped: 3 });
    await env.fns.send(null);
    assert.equal(env.fns.btnEl.textContent, "📓 3 item(s) skipped (source limit)");
  });

  it("success that the background opened does not open it again", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => ({ ok: true, opened: true, url: "https://notebooklm.google.com/notebook/n1" });
    await env.fns.send(null);
    assert.deepEqual(env.openCalls, []);
  });

  it("success that was not opened opens the notebook in a new tab", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => ({ ok: true, opened: false, url: "https://notebooklm.google.com/notebook/n1" });
    await env.fns.send(null);
    assert.deepEqual(env.openCalls, [["https://notebooklm.google.com/notebook/n1", "_blank", "noopener"]]);
  });

  it("a blocked new tab falls back to a link", async () => {
    const env = await readyWatch();
    env.openResult = null;
    env.handlers[SEND] = () => ({ ok: true, opened: false, url: "https://notebooklm.google.com/notebook/n1" });
    await env.fns.send(null);
    const link = env.fns.panelEl.children[0];
    assert.deepEqual([link.tagName, link.href], ["A", "https://notebooklm.google.com/notebook/n1"]);
  });

  it("success discards the cached notebook list and invalidates in-flight requests", async () => {
    const env = await readyWatch();
    env.fns.notebooks = [{ id: "n1", name: "n", sources: 1, emoji: "📓" }];
    const before = env.fns.notebooksRequestId;
    await env.fns.send(null);
    assert.deepEqual([env.fns.notebooks, env.fns.notebooksRequestId], [null, before + 1]);
  });

  it("a window.open that throws falls back to a link", async () => {
    const env = await readyWatch();
    env.window.open = () => { throw new Error("blocked"); };
    env.handlers[SEND] = () => ({ ok: true, opened: false, url: "https://notebooklm.google.com/notebook/n1" });
    await env.fns.send(null);
    const link = env.fns.panelEl.children[0];
    assert.deepEqual([link.tagName, link.href], ["A", "https://notebooklm.google.com/notebook/n1"]);
  });

  it("success that was not opened and has no url opens nothing", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => ({ ok: true, opened: false });
    await env.fns.send(null);
    assert.deepEqual([env.openCalls, env.fns.panelEl], [[], null]);
  });

  it("a second send after the first finished sends again", async () => {
    const env = await readyWatch();
    await env.fns.send(null);
    await env.fns.send("nb-1", 2);
    assert.deepEqual(
      env.sent(SEND).map((m) => [m.data.notebookId, m.data.existingSources]),
      [[null, 0], ["nb-1", 2]],
    );
  });

  it("a failed response keeps the cached notebook list", async () => {
    const env = await readyWatch();
    const cached = [{ id: "n1", name: "n", sources: 1, emoji: "📓" }];
    env.fns.notebooks = cached;
    env.handlers[SEND] = () => ({ ok: false, error: "network-failed" });
    await env.fns.send(null);
    assert.deepEqual(env.fns.notebooks, cached);
  });

  it("a request error keeps the cached notebook list", async () => {
    const env = await readyWatch();
    const cached = [{ id: "n1", name: "n", sources: 1, emoji: "📓" }];
    env.fns.notebooks = cached;
    env.handlers[SEND] = () => { throw new Error("down"); };
    await env.fns.send(null);
    assert.deepEqual(env.fns.notebooks, cached);
  });

  it("an account cache just inside its lifetime sends", async () => {
    const env = await readyWatch();
    env.fns.accounts = [{ index: 0, email: "a@example.com" }];
    env.fns.accountsAt = env.now - TTL + 1;
    await env.fns.send(null);
    assert.equal(env.sent(SEND).length, 1);
  });

  it("an account cache stamped in the future reloads candidates instead of sending", async () => {
    const env = await readyWatch();
    env.fns.accounts = [{ index: 0, email: "a@example.com" }];
    env.fns.accountsAt = env.now + 1;
    await env.fns.send(null);
    assert.equal(env.sent(SEND).length, 0);
  });

  it("a failed response shows the translated error on the button", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => ({ ok: false, error: "network-failed" });
    await env.fns.send(null);
    assert.equal(env.fns.btnEl.textContent, "⚠ Could not reach Gemini Notebook");
  });

  it("a failed response with a created notebook offers a link to it", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => ({ ok: false, error: "add-failed", url: "https://notebooklm.google.com/notebook/n1" });
    await env.fns.send(null);
    assert.equal(env.fns.panelEl.children[0].href, "https://notebooklm.google.com/notebook/n1");
  });

  it("a failed response without a created notebook offers no link", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => ({ ok: false, error: "add-failed" });
    await env.fns.send(null);
    assert.equal(env.fns.panelEl, null);
  });

  it("an empty response is treated as an unknown failure", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => undefined;
    await env.fns.send(null);
    assert.equal(env.fns.btnEl.textContent, "⚠ Failed to send to Gemini Notebook");
  });

  it("a request error shows the generic failure on the button", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => { throw new Error("down"); };
    await env.fns.send(null);
    assert.equal(env.fns.btnEl.textContent, "⚠ Failed to send to Gemini Notebook");
  });

  it("a response after the extension context is gone leaves the button alone", async () => {
    const env = await readyWatch();
    const pending = defer();
    env.handlers[SEND] = () => pending.promise;
    const sending = env.fns.send(null);
    env.chrome.runtime.id = undefined;
    pending.resolve({ ok: false, error: "network-failed" });
    await sending;
    assert.equal(env.fns.btnEl.textContent, "📓 Sending…");
  });

  it("finishing clears the sending flag and restores the label after four seconds", async () => {
    const env = await readyWatch();
    env.handlers[SEND] = () => ({ ok: false, error: "network-failed" });
    await env.fns.send(null);
    const afterSend = [env.fns.sending, env.fns.btnEl.textContent];
    env.runTimer(env.timers.findIndex((t) => t.ms === 4000));
    assert.deepEqual(
      [afterSend, env.fns.btnEl.textContent],
      [[false, "⚠ Could not reach Gemini Notebook"], "📓 Gemini Notebook"],
    );
  });
});
