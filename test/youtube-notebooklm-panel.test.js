"use strict";

/**
 * src/content/youtube-notebooklm.js のパネル外枠 renderPanelShell のテスト。
 *
 * 実行: `bun test ./test/youtube-notebooklm-panel.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadNotebookLm, Actions } = require("./_notebooklm-env");

/** watch ページで有効化してパネルを開き、開いた直後の取得を流した状態にする。 */
const openedPanel = async () => {
  const env = loadNotebookLm();
  env.activate();
  env.go("/watch", "?v=aaaaaaaaaaa");
  env.mountAnchor("watch");
  env.fns.syncButton();
  env.fns.openPanel();
  await env.settle();
  return env;
};

const keyed = (env, key) => env.fns.panelEl.find((el) => el.dataset.nlmFocusKey === key);

describe("renderPanelShell", () => {
  it("no open panel", () => {
    const env = loadNotebookLm();
    env.activate();
    let called = false;
    env.fns.renderPanelShell(() => { called = true; return []; });
    assert.equal(called, false);
  });

  it("the heading, account row, create button and body in order", async () => {
    const env = await openedPanel();
    const body = env.document.createElement("div");
    body.className = "body";
    env.fns.renderPanelShell(() => [body]);
    assert.deepEqual(
      env.fns.panelEl.children.map((c) => [c.className, c.textContent === "" ? "" : c.children.length === 0 ? c.textContent : "<row>"]),
      [
        ["__cpa-nlm-head", "Destination notebook"],
        ["__cpa-nlm-account", "<row>"],
        ["__cpa-nlm-item __cpa-nlm-item--new", "+ Create a new notebook"],
        ["body", ""],
      ],
    );
  });

  it("a second render replaces the previous content", async () => {
    const env = await openedPanel();
    env.fns.renderPanelShell(() => []);
    env.fns.renderPanelShell(() => []);
    assert.equal(env.fns.panelEl.children.length, 3);
  });

  it("the create button sends to a new notebook", async () => {
    const env = await openedPanel();
    keyed(env, "new").click();
    await env.settle();
    const [message] = env.sent(Actions.NOTEBOOK_LM_SEND);
    assert.deepEqual(
      [message.data.notebookId, message.data.existingSources, message.data.urls],
      [null, 0, ["https://www.youtube.com/watch?v=aaaaaaaaaaa"]],
    );
  });

  it("focus on the account select returns to the new select", async () => {
    const env = await openedPanel();
    const before = keyed(env, "account");
    before.focus();
    env.fns.renderPanelShell(() => []);
    const after = keyed(env, "account");
    assert.deepEqual([env.document.activeElement === after, after === before, after.focusCalls], [true, false, [{ preventScroll: true }]]);
  });

  it("focus on the create button returns to the new create button", async () => {
    const env = await openedPanel();
    keyed(env, "new").focus();
    env.fns.renderPanelShell(() => []);
    assert.equal(env.document.activeElement, keyed(env, "new"));
  });

  it("focus on a notebook that is gone falls back to the create button", async () => {
    const env = await openedPanel();
    const item = env.document.createElement("button");
    item.dataset.nlmFocusKey = "notebook:gone";
    env.fns.renderPanelShell(() => [item]);
    item.focus();
    env.fns.renderPanelShell(() => []);
    assert.equal(env.document.activeElement, keyed(env, "new"));
  });

  it("focus outside the panel is left alone", async () => {
    const env = await openedPanel();
    const outside = env.document.createElement("button");
    env.body.appendChild(outside);
    outside.focus();
    env.fns.renderPanelShell(() => []);
    assert.deepEqual([env.document.activeElement, keyed(env, "new").focusCalls], [outside, []]);
  });
});
