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
    assert.deepEqual(
      env.fns.panelEl.children.map((c) => c.className),
      ["__cpa-nlm-head", "__cpa-nlm-account", "__cpa-nlm-item __cpa-nlm-item--new"],
    );
  });

  it("the create button sends to a new notebook", async () => {
    const env = await openedPanel();
    keyed(env, "new").click();
    await env.settle();
    assert.deepEqual(env.sent(Actions.NOTEBOOK_LM_SEND), [{
      action: Actions.NOTEBOOK_LM_SEND,
      data: { urls: ["https://www.youtube.com/watch?v=aaaaaaaaaaa"], notebookId: null, existingSources: 0, accountIndex: 0, title: "YouTube" },
    }]);
  });

  it("focus on a notebook that is still there returns to its new item", async () => {
    const env = await openedPanel();
    const make = () => {
      const item = env.document.createElement("button");
      item.dataset.nlmFocusKey = "notebook:n1";
      return item;
    };
    const before = make();
    env.fns.renderPanelShell(() => [before]);
    before.focus();
    const after = make();
    env.fns.renderPanelShell(() => [after]);
    assert.deepEqual([env.document.activeElement === after, after.focusCalls], [true, [{ preventScroll: true }]]);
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

describe("renderAccountRow", () => {
  const SAVE = "SAVE_NOTEBOOK_ACCOUNT";
  const labels = (env) => keyed(env, "account").children.map((o) => [o.value, o.textContent]);
  const change = (env, value) => {
    const select = keyed(env, "account");
    select.value = value;
    select.listeners.find((l) => l.type === "change").fn();
  };

  it("without accounts every index is listed by number", async () => {
    const env = await openedPanel();
    assert.deepEqual(labels(env), [
      ["0", "Default (0)"], ["1", "Account 1"], ["2", "Account 2"], ["3", "Account 3"], ["4", "Account 4"],
      ["5", "Account 5"], ["6", "Account 6"], ["7", "Account 7"], ["8", "Account 8"], ["9", "Account 9"],
    ]);
  });

  it("a saved index missing from the account list is added in order", async () => {
    const env = await openedPanel();
    env.fns.accounts = [{ index: 0, email: "a@example.com" }, { index: 7, email: "b@example.com" }];
    env.fns.accountIndex = 3;
    env.fns.renderPanelShell(() => []);
    assert.deepEqual(labels(env), [["0", "a@example.com"], ["3", "Account 3"], ["7", "b@example.com"]]);
  });

  it("choosing an account saves it, drops the cache and reloads the list for it", async () => {
    const env = await openedPanel();
    env.fns.notebooks = [{ id: "n1", name: "n", sources: 1, emoji: "📓" }];
    env.messages.length = 0;
    change(env, "2");
    await env.settle();
    assert.deepEqual(
      [env.messages, env.fns.accountIndex, env.fns.notebooks],
      [
        [{ action: SAVE, accountIndex: 2 }, { action: Actions.NOTEBOOK_LM_ACCOUNTS }, { action: Actions.NOTEBOOK_LM_LIST, data: { accountIndex: 2 } }],
        2,
        [],
      ],
    );
  });

  it("choosing an invalid value falls back to the default account", async () => {
    const env = await openedPanel();
    env.fns.accountIndex = 3;
    env.messages.length = 0;
    change(env, "99");
    assert.deepEqual([env.fns.accountIndex, env.messages[0]], [0, { action: SAVE, accountIndex: 0 }]);
  });

  it("choosing twice saves each choice in order", async () => {
    const env = await openedPanel();
    env.messages.length = 0;
    change(env, "2");
    change(env, "4");
    assert.deepEqual(env.sent(SAVE).map((m) => m.accountIndex), [2, 4]);
  });

  it("a save request that rejects does not stop the reload", async () => {
    const env = await openedPanel();
    env.handlers[SAVE] = () => { throw new Error("down"); };
    env.messages.length = 0;
    change(env, "2");
    await env.settle();
    assert.deepEqual([env.fns.accountIndex, env.sent(Actions.NOTEBOOK_LM_LIST).length], [2, 1]);
  });

  it("a save request that throws synchronously does not stop the reload", async () => {
    const env = await openedPanel();
    env.chrome.runtime.sendMessage = (message) => {
      env.messages.push(message);
      if (message.action === SAVE) throw new Error("gone");
      return Promise.resolve(undefined);
    };
    env.messages.length = 0;
    change(env, "2");
    await env.settle();
    assert.deepEqual([env.fns.accountIndex, env.sent(Actions.NOTEBOOK_LM_LIST).length], [2, 1]);
  });

  it("choosing after the extension context is gone saves nothing", async () => {
    const env = await openedPanel();
    env.chrome.runtime.id = undefined;
    env.messages.length = 0;
    change(env, "2");
    await env.settle();
    assert.deepEqual([env.messages, env.fns.accountIndex], [[], 2]);
  });
});
