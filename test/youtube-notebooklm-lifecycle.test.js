"use strict";

/**
 * src/content/youtube-notebooklm.js の保存値の反映 onStored と、モジュール起動部（二重実行・top frame・購読・pagehide）のテスト。
 *
 * 実行: `bun test ./test/youtube-notebooklm-lifecycle.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadNotebookLm, StorageKeys, Actions } = require("./_notebooklm-env");

const ENABLED = StorageKeys.SEARCH_FIXER_ENABLED;
const FEATURES = StorageKeys.SEARCH_FIXER_FEATURES;
const ACCOUNT = StorageKeys.NOTEBOOK_LM_ACCOUNT_INDEX;
const LIST = Actions.NOTEBOOK_LM_LIST;
const NB = { id: "n1", name: "n", sources: 1, emoji: "📓" };

const on = (extra = {}) => ({ [ENABLED]: true, [FEATURES]: { notebookLmSend: true }, ...extra });

describe("onStored", () => {
  it("master and sub-feature both on activates the button", () => {
    const env = loadNotebookLm();
    env.onStored(on());
    assert.deepEqual([env.fns.active, env.fns.rootEl !== null, env.observers.length], [true, true, 1]);
  });

  it("master off deactivates and removes the button", () => {
    const env = loadNotebookLm();
    env.onStored(on());
    env.onStored({ [ENABLED]: false, [FEATURES]: { notebookLmSend: true } });
    assert.deepEqual([env.fns.active, env.fns.rootEl, env.observers[0].connected], [false, null, false]);
  });

  it("a master value that is not exactly true stays inactive", () => {
    const env = loadNotebookLm();
    env.onStored({ [ENABLED]: "true", [FEATURES]: { notebookLmSend: true } });
    assert.equal(env.fns.active, false);
  });

  it("sub-feature off stays inactive", () => {
    const env = loadNotebookLm();
    env.onStored({ [ENABLED]: true, [FEATURES]: { notebookLmSend: false } });
    assert.equal(env.fns.active, false);
  });

  it("missing features fall back to the default of off", () => {
    const env = loadNotebookLm();
    env.onStored({ [ENABLED]: true });
    assert.equal(env.fns.active, false);
  });

  it("turning the sub-feature off after activation deactivates", () => {
    const env = loadNotebookLm();
    env.onStored(on());
    env.onStored({ [ENABLED]: true, [FEATURES]: { notebookLmSend: false } });
    assert.deepEqual([env.fns.active, env.fns.rootEl], [false, null]);
  });

  it("turning the feature off drops the cached notebooks and accounts", () => {
    const env = loadNotebookLm();
    env.onStored(on());
    env.fns.notebooks = [NB];
    env.fns.accounts = [{ index: 0, email: "a@example.com" }];
    env.onStored({});
    assert.deepEqual([env.fns.notebooks, env.fns.accounts], [null, null]);
  });

  it("an account change while the feature is off is adopted without any request", async () => {
    const env = loadNotebookLm();
    env.onStored({ [ACCOUNT]: 2 });
    await env.settle();
    assert.deepEqual([env.fns.accountIndex, env.messages], [2, []]);
  });

  it("repeated activation observes the page once", () => {
    const env = loadNotebookLm();
    env.onStored(on());
    env.onStored(on());
    assert.equal(env.observers.length, 1);
  });

  it("a changed account index is adopted and the cached notebooks are dropped", () => {
    const env = loadNotebookLm();
    env.fns.notebooks = [NB];
    env.onStored(on({ [ACCOUNT]: 2 }));
    assert.deepEqual([env.fns.accountIndex, env.fns.notebooks], [2, null]);
  });

  it("an invalid account index falls back to the default account", () => {
    const env = loadNotebookLm();
    env.fns.accountIndex = 3;
    env.onStored(on({ [ACCOUNT]: 99 }));
    assert.equal(env.fns.accountIndex, 0);
  });

  it("an unchanged account index keeps the cached notebooks", () => {
    const env = loadNotebookLm();
    env.fns.notebooks = [NB];
    env.onStored(on({ [ACCOUNT]: 0 }));
    assert.deepEqual(env.fns.notebooks, [NB]);
  });

  it("the first activation with a changed account requests notebooks only once", async () => {
    const env = loadNotebookLm();
    env.go("/watch", "?v=aaaaaaaaaaa");
    env.mountAnchor("watch");
    env.onStored(on({ [ACCOUNT]: 2 }));
    await env.settle();
    // 世代は「アカウント変更の無効化」と「先読みの取得」の 2 回だけ進む（追加の再取得は無い）。
    assert.deepEqual([env.sent(LIST).map((m) => m.data.accountIndex), env.fns.notebooksRequestId], [[2], 2]);
  });

  it("a later account change with an open panel shows loading and reloads", async () => {
    const env = loadNotebookLm();
    env.onStored(on());
    env.fns.openPanel();
    await env.settle();
    const before = env.sent(LIST).length;
    env.handlers[LIST] = () => new Promise(() => {});
    env.onStored(on({ [ACCOUNT]: 2 }));
    await env.settle();
    assert.deepEqual([env.fns.panelState, env.sent(LIST).length - before], ["loading", 1]);
  });

  it("a later account change after prefetch reloads without a panel", async () => {
    const env = loadNotebookLm();
    env.go("/watch", "?v=aaaaaaaaaaa");
    env.mountAnchor("watch");
    env.onStored(on());
    await env.settle();
    const before = env.sent(LIST).length;
    env.onStored(on({ [ACCOUNT]: 2 }));
    await env.settle();
    assert.equal(env.sent(LIST).length - before, 1);
  });

  it("a later account change with no panel and no prefetch does not reload", async () => {
    const env = loadNotebookLm();
    env.onStored(on());
    env.onStored(on({ [ACCOUNT]: 2 }));
    await env.settle();
    assert.equal(env.sent(LIST).length, 0);
  });
});

describe("module start-up", () => {
  it("a second copy in the same window does nothing", () => {
    const env = loadNotebookLm({ running: true });
    assert.equal(env.subscription, null);
  });

  it("a frame that is not the top frame does nothing", () => {
    const env = loadNotebookLm({ top: false });
    assert.equal(env.subscription, null);
  });

  it("an orphaned context does nothing", () => {
    const env = loadNotebookLm({ runtimeId: null });
    assert.equal(env.subscription, null);
  });

  it("a normal top frame subscribes with its settings and handler", () => {
    const env = loadNotebookLm();
    assert.deepEqual(Object.keys(env.subscription), ["keys", "changeKeys", "applyAction", "onStored"]);
  });

  it("it subscribes to the master, sub-feature and account keys", () => {
    const env = loadNotebookLm();
    const { keys, changeKeys, applyAction } = env.subscription;
    assert.deepEqual([keys, changeKeys, applyAction], [
      [ENABLED, FEATURES, ACCOUNT],
      [ENABLED, FEATURES, ACCOUNT],
      Actions.APPLY_SEARCH_FIXER_CS,
    ]);
  });

  it("pagehide of a frozen page is kept for back navigation", () => {
    const env = loadNotebookLm();
    env.onStored(on());
    env.windowListeners.get("pagehide")[0]({ persisted: true });
    assert.equal(env.fns.active, true);
  });

  it("pagehide of a destroyed page releases the button", () => {
    const env = loadNotebookLm();
    env.onStored(on());
    env.windowListeners.get("pagehide")[0]({ persisted: false });
    assert.deepEqual([env.fns.active, env.fns.rootEl], [false, null]);
  });
});
