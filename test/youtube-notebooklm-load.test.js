"use strict";

/**
 * src/content/youtube-notebooklm.js の送信先候補の取得 loadAccounts / loadNotebooks のテスト。
 * chrome.runtime.sendMessage は env.handlers の偽物（応答を保留したいテストは defer を返す）。
 *
 * 実行: `bun test ./test/youtube-notebooklm-load.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadNotebookLm, defer, NotebookLm, Actions } = require("./_notebooklm-env");

const ACCOUNTS = Actions.NOTEBOOK_LM_ACCOUNTS;
const LIST = Actions.NOTEBOOK_LM_LIST;
const TTL = NotebookLm.ACCOUNTS_CACHE_TTL_MS;
const NB = (id, sources = 1) => ({ id, name: `name-${id}`, sources, emoji: "📓" });
const PEOPLE = [{ index: 0, email: "a@example.com" }, { index: 1, email: "b@example.com" }];

const active = () => {
  const env = loadNotebookLm();
  env.activate();
  return env;
};

/** 有効なアカウント応答（取得時刻は now の少し前）。 */
const goodAccounts = (env, overrides = {}) => ({ ok: true, accounts: PEOPLE, at: env.now - 1000, ...overrides });

/** 取得済みのアカウント候補を直接差し込む（キャッシュが新しい状態）。 */
const seedAccounts = (env) => { env.fns.accounts = PEOPLE; env.fns.accountsAt = env.now; };

const selectLabels = (env) => env.fns.panelEl.find((el) => el.tagName === "SELECT").children.map((o) => o.textContent);

describe("loadAccounts", () => {
  it("before the feature is active", async () => {
    const env = loadNotebookLm();
    await env.fns.loadAccounts();
    assert.deepEqual(env.messages, []);
  });

  it("after the extension context is gone", async () => {
    const env = active();
    env.chrome.runtime.id = undefined;
    await env.fns.loadAccounts();
    assert.deepEqual(env.messages, []);
  });

  it("a valid response is stored with its fetch time", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => goodAccounts(env);
    await env.fns.loadAccounts();
    assert.deepEqual([env.fns.accounts, env.fns.accountsAt], [PEOPLE, env.now - 1000]);
  });

  it("a fresh cache is not fetched again", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => goodAccounts(env);
    await env.fns.loadAccounts();
    await env.fns.loadAccounts();
    assert.equal(env.sent(ACCOUNTS).length, 1);
  });

  it("a stale cache is fetched again", async () => {
    const env = active();
    env.fns.accounts = PEOPLE;
    env.fns.accountsAt = env.now - TTL;
    await env.fns.loadAccounts();
    assert.equal(env.sent(ACCOUNTS).length, 1);
  });

  it("concurrent calls share one request", async () => {
    const env = active();
    const pending = defer();
    env.handlers[ACCOUNTS] = () => pending.promise;
    const first = env.fns.loadAccounts();
    const second = env.fns.loadAccounts();
    pending.resolve(goodAccounts(env));
    await Promise.all([first, second]);
    assert.equal(env.sent(ACCOUNTS).length, 1);
  });

  it("a stored response schedules expiry at the end of the cache lifetime", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => goodAccounts(env);
    await env.fns.loadAccounts();
    assert.deepEqual(env.pendingTimers().map((t) => t.ms), [TTL - 1000]);
  });

  it("a response that is not ok", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => ({ ok: false });
    await env.fns.loadAccounts();
    assert.equal(env.fns.accounts, null);
  });

  it("a response with an empty account list", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => goodAccounts(env, { accounts: [] });
    await env.fns.loadAccounts();
    assert.equal(env.fns.accounts, null);
  });

  it("a response whose accounts are not a list", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => goodAccounts(env, { accounts: "a@example.com" });
    await env.fns.loadAccounts();
    assert.equal(env.fns.accounts, null);
  });

  it("a response without a numeric fetch time", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => goodAccounts(env, { at: "now" });
    await env.fns.loadAccounts();
    assert.equal(env.fns.accounts, null);
  });

  it("a response stamped in the future", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => goodAccounts(env, { at: env.now + 1 });
    await env.fns.loadAccounts();
    assert.equal(env.fns.accounts, null);
  });

  it("a response that is exactly as old as the cache lifetime", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => goodAccounts(env, { at: env.now - TTL });
    await env.fns.loadAccounts();
    assert.equal(env.fns.accounts, null);
  });

  it("a response just inside the cache lifetime", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => goodAccounts(env, { at: env.now - TTL + 1 });
    await env.fns.loadAccounts();
    assert.equal(env.fns.accounts, PEOPLE);
  });

  it("a response stamped exactly now is stored", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => goodAccounts(env, { at: env.now });
    await env.fns.loadAccounts();
    assert.deepEqual([env.fns.accounts, env.fns.accountsAt], [PEOPLE, env.now]);
  });

  it("a response that arrives after the feature was turned off", async () => {
    const env = active();
    const pending = defer();
    env.handlers[ACCOUNTS] = () => pending.promise;
    const loading = env.fns.loadAccounts();
    env.deactivate();
    pending.resolve(goodAccounts(env));
    await loading;
    assert.equal(env.fns.accounts, null);
  });

  it("a response superseded by a request made after a restart", async () => {
    const env = active();
    const old = defer();
    const fresh = defer();
    const queue = [old, fresh];
    env.handlers[ACCOUNTS] = () => queue.shift().promise;
    const first = env.fns.loadAccounts();
    env.deactivate();
    env.activate();
    const second = env.fns.loadAccounts();
    fresh.resolve(goodAccounts(env));
    await env.settle();
    old.resolve(goodAccounts(env, { accounts: [{ index: 5, email: "old@example.com" }] }));
    await Promise.all([first, second]);
    assert.equal(env.fns.accounts, PEOPLE);
  });

  it("a rejected request leaves no cache and allows a retry", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => { throw new Error("down"); };
    await env.fns.loadAccounts();
    env.handlers[ACCOUNTS] = () => goodAccounts(env);
    await env.fns.loadAccounts();
    assert.deepEqual([env.fns.accounts, env.sent(ACCOUNTS).length], [PEOPLE, 2]);
  });

  it("the open loading panel switches the selector to email addresses", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => goodAccounts(env);
    env.handlers[LIST] = () => new Promise(() => {});
    env.fns.openPanel();
    await env.settle();
    assert.deepEqual([env.fns.panelState, selectLabels(env)], ["loading", ["a@example.com", "b@example.com"]]);
  });

  it("the open list panel switches the selector to email addresses", async () => {
    const env = active();
    const pending = defer();
    env.handlers[ACCOUNTS] = () => pending.promise;
    env.handlers[LIST] = () => new Promise(() => {});
    env.fns.openPanel();
    env.fns.notebooks = [NB("n1")];
    env.fns.renderPanelList();
    pending.resolve(goodAccounts(env));
    await env.settle();
    assert.deepEqual([env.fns.panelState, selectLabels(env)], ["list", ["a@example.com", "b@example.com"]]);
  });

  it("the open error panel is not overwritten", async () => {
    const env = active();
    const pending = defer();
    env.handlers[ACCOUNTS] = () => pending.promise;
    env.handlers[LIST] = () => new Promise(() => {});
    env.fns.openPanel();
    env.fns.renderPanelError("boom");
    pending.resolve(goodAccounts(env));
    await env.settle();
    assert.deepEqual(env.fns.panelEl.children.map((c) => c.textContent), ["boom", "Open Gemini Notebook"]);
  });

  it("the expiry timer drops the cache and reloads notebooks while the button is on the page", async () => {
    const env = loadNotebookLm();
    env.go("/watch", "?v=aaaaaaaaaaa");
    env.mountAnchor("watch");
    env.handlers[ACCOUNTS] = () => goodAccounts(env);
    env.activate();
    await env.settle();
    const expiry = env.timers.findIndex((t) => t.ms === TTL - 1000 && !t.cancelled);
    env.now += TTL;
    const before = [env.sent(ACCOUNTS).length, env.sent(LIST).length];
    env.runTimer(expiry);
    await env.settle();
    assert.deepEqual([env.sent(ACCOUNTS).length - before[0], env.sent(LIST).length - before[1]], [1, 1]);
  });
});

describe("loadNotebooks", () => {
  it("before the feature is active", async () => {
    const env = loadNotebookLm();
    await env.fns.loadNotebooks();
    assert.deepEqual(env.messages, []);
  });

  it("after the extension context is gone", async () => {
    const env = active();
    env.chrome.runtime.id = undefined;
    await env.fns.loadNotebooks();
    assert.deepEqual(env.messages, []);
  });

  it("accounts are requested before the list, which carries the chosen account", async () => {
    const env = active();
    env.fns.accountIndex = 2;
    await env.fns.loadNotebooks();
    assert.deepEqual(
      env.messages,
      [{ action: ACCOUNTS }, { action: LIST, data: { accountIndex: 2 } }],
    );
  });

  it("a successful list is kept without a panel", async () => {
    const env = active();
    env.handlers[LIST] = () => ({ ok: true, notebooks: [NB("n1")] });
    await env.fns.loadNotebooks();
    assert.deepEqual([env.fns.notebooks, env.fns.panelEl], [[NB("n1")], null]);
  });

  it("a successful list is drawn when the panel is open", async () => {
    const env = active();
    env.fns.openPanel();
    await env.settle();
    env.handlers[LIST] = () => ({ ok: true, notebooks: [NB("n1"), NB("n2")] });
    await env.fns.loadNotebooks();
    const items = env.fns.panelEl.find((el) => el.className === "__cpa-nlm-list").children;
    assert.deepEqual([env.fns.panelState, items.map((i) => i.textContent)], ["list", ["📓 name-n11", "📓 name-n21"]]);
  });

  it("a successful response without a notebooks field", async () => {
    const env = active();
    env.handlers[LIST] = () => ({ ok: true });
    await env.fns.loadNotebooks();
    assert.deepEqual(env.fns.notebooks, []);
  });

  it("a failed response with an open panel and no cache shows the error", async () => {
    const env = active();
    env.handlers[LIST] = () => ({ ok: false, error: "not-authorized" });
    env.fns.openPanel();
    await env.settle();
    assert.deepEqual(
      [env.fns.panelState, env.fns.panelEl.children[0].textContent],
      ["error", "Please sign in to Gemini Notebook"],
    );
  });

  it("a failed response keeps the cached list on screen", async () => {
    const env = active();
    seedAccounts(env);
    env.fns.notebooks = [NB("n1")];
    env.fns.openPanel();
    env.handlers[LIST] = () => ({ ok: false, error: "network-failed" });
    await env.fns.loadNotebooks();
    assert.deepEqual([env.fns.panelState, env.fns.notebooks], ["list", [NB("n1")]]);
  });

  it("a failed response without a panel stays silent", async () => {
    const env = active();
    env.handlers[LIST] = () => ({ ok: false, error: "network-failed" });
    await env.fns.loadNotebooks();
    assert.deepEqual([env.fns.panelEl, env.fns.notebooks], [null, null]);
  });

  it("a request error with an open panel and no cache shows the error", async () => {
    const env = active();
    env.handlers[LIST] = () => { throw new Error("down"); };
    env.fns.openPanel();
    await env.settle();
    assert.deepEqual(
      [env.fns.panelState, env.fns.panelEl.children[0].textContent],
      ["error", "Failed to send to Gemini Notebook"],
    );
  });

  it("a request error keeps the cached list on screen", async () => {
    const env = active();
    seedAccounts(env);
    env.fns.notebooks = [NB("n1")];
    env.fns.openPanel();
    env.handlers[LIST] = () => { throw new Error("down"); };
    await env.fns.loadNotebooks();
    assert.deepEqual([env.fns.panelState, env.fns.notebooks], ["list", [NB("n1")]]);
  });

  it("a request error without a panel stays silent", async () => {
    const env = active();
    env.handlers[LIST] = () => { throw new Error("down"); };
    await env.fns.loadNotebooks();
    assert.equal(env.fns.panelEl, null);
  });

  it("a response after the chosen account changed is discarded", async () => {
    const env = active();
    const pending = defer();
    env.handlers[LIST] = () => pending.promise;
    const loading = env.fns.loadNotebooks();
    await env.settle();
    env.fns.accountIndex = 3;
    pending.resolve({ ok: true, notebooks: [NB("n1")] });
    await loading;
    assert.equal(env.fns.notebooks, null);
  });

  it("a response after the feature was turned off is discarded", async () => {
    const env = active();
    const pending = defer();
    env.handlers[LIST] = () => pending.promise;
    const loading = env.fns.loadNotebooks();
    await env.settle();
    env.deactivate();
    pending.resolve({ ok: true, notebooks: [NB("n1")] });
    await loading;
    assert.equal(env.fns.notebooks, null);
  });

  it("an older response that arrives after a newer request is discarded", async () => {
    const env = active();
    const older = defer();
    const newer = defer();
    const queue = [older, newer];
    env.handlers[LIST] = () => queue.shift().promise;
    const first = env.fns.loadNotebooks();
    await env.settle();
    const second = env.fns.loadNotebooks();
    await env.settle();
    newer.resolve({ ok: true, notebooks: [NB("new")] });
    older.resolve({ ok: true, notebooks: [NB("old")] });
    await Promise.all([first, second]);
    assert.deepEqual(env.fns.notebooks, [NB("new")]);
  });

  it("an account change while the accounts load skips the list request", async () => {
    const env = active();
    const pending = defer();
    env.handlers[ACCOUNTS] = () => pending.promise;
    const loading = env.fns.loadNotebooks();
    env.fns.accountIndex = 1;
    pending.resolve({ ok: false });
    await loading;
    assert.equal(env.sent(LIST).length, 0);
  });

  it("an account cache that expires during the request triggers a reload", async () => {
    const env = active();
    seedAccounts(env);
    const answers = [
      () => { env.now += TTL; return { ok: true, notebooks: [NB("stale")] }; },
      () => ({ ok: true, notebooks: [NB("fresh")] }),
    ];
    env.handlers[LIST] = () => answers.shift()();
    await env.fns.loadNotebooks();
    await env.settle();
    assert.deepEqual([env.sent(LIST).length, env.fns.notebooks], [2, [NB("fresh")]]);
  });

  it("without accounts and without a panel the cached list is cleared", async () => {
    const env = active();
    env.fns.notebooks = [NB("n1")];
    env.handlers[ACCOUNTS] = () => new Promise(() => {});
    void env.fns.loadNotebooks();
    assert.equal(env.fns.notebooks, null);
  });

  it("without accounts and with a panel the loading view is shown", async () => {
    const env = active();
    env.handlers[ACCOUNTS] = () => new Promise(() => {});
    env.fns.notebooks = [NB("n1")];
    env.fns.openPanel();
    void env.fns.loadNotebooks();
    assert.deepEqual([env.fns.panelState, env.fns.notebooks], ["loading", null]);
  });

  it("with fresh accounts the cached list is kept while the request runs", async () => {
    const env = active();
    seedAccounts(env);
    env.fns.notebooks = [NB("n1")];
    env.handlers[LIST] = () => new Promise(() => {});
    void env.fns.loadNotebooks();
    assert.deepEqual(env.fns.notebooks, [NB("n1")]);
  });
});
