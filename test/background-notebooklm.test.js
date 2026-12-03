"use strict";
// background.js の NotebookLM 連携（送信元の検証と、一覧・送信・アカウント列挙の 3 メソッド）を検証する。
// fetch だけを fake にし、トークン取得 → RPC → 応答の解釈の流れは本物を動かす。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { G, loadBackground, senders, fakeResponse, plain } = require("./_background-harness");

const A = G.Actions;
const N = G.NotebookLm;
const K = G.StorageKeys;
const NOTEBOOK_ID = "0f8e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f";
const VIDEO_A = "https://www.youtube.com/watch?v=AAAAAAAAAAA";
const VIDEO_B = "https://www.youtube.com/watch?v=BBBBBBBBBBB";
const VIDEO_C = "https://www.youtube.com/watch?v=CCCCCCCCCCC";
const HOME_HTML = '"cfb2h":"bl-1","SNlM0e":"at-1","oPEP7c":"first@example.com"';
const failed = (error, extra = {}) => ({ returned: true, responses: [{ ok: false, error, ...extra }] });
const answered = (response) => ({ returned: true, responses: [response] });
const notOk = fakeResponse("", { ok: false, status: 0, type: "opaqueredirect" });

/** batchexecute の応答の形（4 行目の JSON の [0][2] に内側の JSON 文字列が入る）。 */
const frame = (inner) => [")]}'", "", "100", JSON.stringify([["wrb.fr", "rpc", JSON.stringify(inner)]])].join("\n");

/**
 * NotebookLM の fake。home は トップページ、他は rpcId をキーに応答を差し替える。
 * 値は fakeResponse・Error（throw）・関数（url, init を受ける）。
 */
const notebookLmServer = (overrides = {}) => (url, init) => {
  const key = init?.method === "POST" ? new URL(url).searchParams.get("rpcids") : "home";
  const defaults = {
    home: fakeResponse(HOME_HTML),
    [N.RPC_LIST_NOTEBOOKS]: fakeResponse(frame([[]])),
    [N.RPC_CREATE_NOTEBOOK]: fakeResponse(`created ${NOTEBOOK_ID}`),
    [N.RPC_SOURCE_LIMIT]: fakeResponse("plan without the plus icon"),
    [N.RPC_ADD_SOURCES]: fakeResponse(frame([])),
  };
  const value = key in overrides ? overrides[key] : defaults[key];
  if (value instanceof Error) throw value;
  return typeof value === "function" ? value(url, init) : value;
};
const rpcCalls = (h) => h.calls.fetch.filter((call) => call.method === "POST").map((call) => {
  const url = new URL(call.url);
  const body = new URLSearchParams(call.body);
  const [[[rpcId, payload]]] = JSON.parse(body.get("f.req"));
  return { rpcId, payload: JSON.parse(payload), sourcePath: url.searchParams.get("source-path"), authuser: url.searchParams.get("authuser"),
    bl: url.searchParams.get("bl"), reqId: url.searchParams.get("_reqid"), at: body.get("at") };
});
const list = (h, data) => h.send({ action: A.NOTEBOOK_LM_LIST, data }, senders.content());
const sendTo = (h, data) => h.send({ action: A.NOTEBOOK_LM_SEND, data }, senders.content());
const accounts = (h) => h.send({ action: A.NOTEBOOK_LM_ACCOUNTS }, senders.content());

describe("sender check for YouTube content scripts", () => {
  /** NOTEBOOK_LM_SEND は urls が無ければ fetch せず no-urls を返すので、受理か拒否かだけが分かる。 */
  const probe = async (sender) => (await (async () => {
    const h = await loadBackground();
    return h.send({ action: A.NOTEBOOK_LM_SEND, data: {} }, sender);
  })()).responses[0].error;

  it("a YouTube top frame", async () => {
    assert.equal(await probe(senders.content()), "no-urls");
  });

  it("a YouTube subdomain", async () => {
    assert.equal(await probe(senders.content({ url: "https://music.youtube.com/watch" })), "no-urls");
  });

  it("a sender url missing but the tab url on YouTube", async () => {
    const sender = { id: "test-extension", tab: { id: 7, url: "https://www.youtube.com/" }, frameId: 0 };
    assert.equal(await probe(sender), "no-urls");
  });

  it("a host that only ends with youtube.com", async () => {
    assert.equal(await probe(senders.content({ url: "https://evilyoutube.com/" })), "sender-rejected");
  });

  it("a host that only starts with youtube.com", async () => {
    assert.equal(await probe(senders.content({ url: "https://youtube.com.evil.example/" })), "sender-rejected");
  });

  it("a YouTube sub frame", async () => {
    assert.equal(await probe(senders.content({ frameId: 1 })), "sender-rejected");
  });

  it("a youtube-nocookie embed for a top-frame-only action", async () => {
    assert.equal(await probe(senders.content({ url: "https://www.youtube-nocookie.com/embed/abc" })), "sender-rejected");
  });

  it("a sender url that is not a url", async () => {
    assert.equal(await probe(senders.content({ url: "not a url" })), "sender-rejected");
  });

  it("a sender from another extension", async () => {
    assert.equal(await probe(senders.foreign()), "sender-rejected");
  });

  it("the popup", async () => {
    assert.equal(await probe(senders.popup()), "sender-rejected");
  });

  describe("youtube-nocookie for the watch-feature action", () => {
    const probeWatch = async (url) => {
      const h = await loadBackground({ data: { [K.SEARCH_FIXER_ENABLED]: true } });
      const request = { action: "APPLY_YOUTUBE_WATCH_FEATURE", key: "hideComments", value: true, syncGeneration: null };
      return (await h.send(request, senders.content({ url, frameId: 2 }))).responses[0];
    };

    it("the bare youtube-nocookie.com host", async () => {
      assert.deepStrictEqual(await probeWatch("https://youtube-nocookie.com/embed/abc"), { ok: true });
    });

    it("a youtube-nocookie.com subdomain over http", async () => {
      assert.deepStrictEqual(await probeWatch("http://www.youtube-nocookie.com/embed/abc"), { ok: true });
    });

    it("a host that only ends with youtube-nocookie.com", async () => {
      assert.deepStrictEqual(await probeWatch("https://evilyoutube-nocookie.com/"), { ok: false, error: "sender-rejected" });
    });

    it("a youtube-nocookie.com url that is not http", async () => {
      assert.deepStrictEqual(await probeWatch("ftp://www.youtube-nocookie.com/"), { ok: false, error: "sender-rejected" });
    });
  });
});

describe("NOTEBOOK_LM_LIST", () => {
  const row = (name, id, sources = 2) => [name, Array.from({ length: sources }, () => []), id, "📗", null, [1]];

  it("a sender that is not a YouTube content script", async () => {
    const h = await loadBackground({ fetch: notebookLmServer() });
    const result = await h.send({ action: A.NOTEBOOK_LM_LIST }, senders.popup());
    assert.deepStrictEqual(result, { returned: false, responses: [{ ok: false, error: "sender-rejected" }] });
    assert.deepStrictEqual(h.calls.fetch, []);
  });

  it("a notebook list", async () => {
    const h = await loadBackground({ fetch: notebookLmServer({ [N.RPC_LIST_NOTEBOOKS]: fakeResponse(frame([[row(" Study ", "id-1", 3)]])) }) });
    assert.deepStrictEqual(await list(h), answered({ ok: true, notebooks: [{ id: "id-1", name: "Study", sources: 3, emoji: "📗" }] }));
  });

  it("an account index 2 is used for the token page and the list rpc", async () => {
    const h = await loadBackground({ fetch: notebookLmServer() });
    await list(h, { accountIndex: 2 });
    assert.deepStrictEqual(h.calls.fetch[0], {
      url: "https://notebooklm.google.com/?authuser=2", method: undefined, body: undefined, headers: undefined,
      credentials: "include", redirect: "manual", signal: { kind: "timeout", ms: N.FETCH_TIMEOUT_MS },
    });
    assert.deepStrictEqual(rpcCalls(h), [{
      rpcId: N.RPC_LIST_NOTEBOOKS, payload: [null, 1, null, [2]], sourcePath: "/", authuser: "2", bl: "bl-1", reqId: "100000", at: "at-1",
    }]);
  });

  it("the list rpc is a credentialed manual-redirect form post with a timeout", async () => {
    const h = await loadBackground({ fetch: notebookLmServer() });
    await list(h);
    const { method, credentials, redirect, headers, signal } = h.calls.fetch[1];
    assert.deepStrictEqual(plain({ method, credentials, redirect, headers, signal }), {
      method: "POST", credentials: "include", redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: { kind: "timeout", ms: N.FETCH_TIMEOUT_MS },
    });
  });

  it("an empty notebook list", async () => {
    const h = await loadBackground({ fetch: notebookLmServer() });
    assert.deepStrictEqual(await list(h), answered({ ok: true, notebooks: [] }));
  });

  it("a token page that cannot be fetched", async () => {
    const h = await loadBackground({ fetch: notebookLmServer({ home: new Error("offline") }) });
    assert.deepStrictEqual(await list(h), failed("network-failed"));
    assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] NotebookLM: token fetch failed offline"]);
  });

  it("a token page that redirects to the login", async () => {
    const h = await loadBackground({ fetch: notebookLmServer({ home: notOk }) });
    assert.deepStrictEqual(await list(h), failed("not-authorized"));
    assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] NotebookLM: token fetch not ok: status=0 type=opaqueredirect"]);
  });

  it("a token page without the tokens", async () => {
    const h = await loadBackground({ fetch: notebookLmServer({ home: fakeResponse("<html></html>") }) });
    assert.deepStrictEqual(await list(h), failed("protocol-changed"));
    assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] NotebookLM: token extraction failed (cfb2h=false SNlM0e=false) — NotebookLM 側の仕様変更の可能性"]);
  });

  it("a token page missing only the XSRF token", async () => {
    const h = await loadBackground({ fetch: notebookLmServer({ home: fakeResponse('"cfb2h":"bl-1"') }) });
    assert.deepStrictEqual(await list(h), failed("protocol-changed"));
  });

  it("a token page whose body cannot be read", async () => {
    const unreadable = { ok: true, status: 200, type: "basic", text: async () => { throw new Error("body stream broke"); } };
    const h = await loadBackground({ fetch: notebookLmServer({ home: unreadable }) });
    assert.deepStrictEqual(await list(h), failed("body stream broke"));
  });

  it("a list rpc that cannot be fetched", async () => {
    const h = await loadBackground({ fetch: notebookLmServer({ [N.RPC_LIST_NOTEBOOKS]: new Error("offline") }) });
    assert.deepStrictEqual(await list(h), failed("rpc-failed"));
  });

  it("a list rpc that answers with an error status", async () => {
    const h = await loadBackground({ fetch: notebookLmServer({ [N.RPC_LIST_NOTEBOOKS]: fakeResponse("", { ok: false, status: 500 }) }) });
    assert.deepStrictEqual(await list(h), failed("rpc-failed"));
    assert.deepStrictEqual(h.warnings, [`[WebViewingAssist] NotebookLM: rpc ${N.RPC_LIST_NOTEBOOKS} not ok: status=500 type=basic`]);
  });

  it("a list rpc whose payload cannot be parsed", async () => {
    const h = await loadBackground({ fetch: notebookLmServer({ [N.RPC_LIST_NOTEBOOKS]: fakeResponse("garbage") }) });
    assert.deepStrictEqual(await list(h), failed("protocol-changed"));
  });
});

describe("NOTEBOOK_LM_SEND", () => {
  const NEW_NOTEBOOK_URL = `https://notebooklm.google.com/notebook/${NOTEBOOK_ID}`;
  const server = (overrides) => ({ fetch: notebookLmServer(overrides) });

  it("a sender that is not a YouTube content script", async () => {
    const h = await loadBackground(server());
    const result = await h.send({ action: A.NOTEBOOK_LM_SEND, data: { urls: [VIDEO_A] } }, senders.popup());
    assert.deepStrictEqual(result, { returned: false, responses: [{ ok: false, error: "sender-rejected" }] });
  });

  describe("input", () => {
    it("data without urls", async () => {
      const h = await loadBackground(server());
      assert.deepStrictEqual(await sendTo(h, {}), failed("no-urls"));
    });

    it("an empty url list", async () => {
      const h = await loadBackground(server());
      assert.deepStrictEqual(await sendTo(h, { urls: [] }), failed("no-urls"));
    });

    it("urls that are not YouTube videos", async () => {
      const h = await loadBackground(server());
      assert.deepStrictEqual(await sendTo(h, { urls: ["https://example.com/a"] }), failed("no-urls"));
      assert.deepStrictEqual(h.calls.fetch, []);
    });

    it("a notebook id that is not a UUID", async () => {
      const h = await loadBackground(server());
      assert.deepStrictEqual(await sendTo(h, { urls: [VIDEO_A], notebookId: "abc" }), failed("invalid-notebook-id"));
      assert.deepStrictEqual(h.calls.fetch, []);
    });

    it("a blank notebook id creates a notebook", async () => {
      const h = await loadBackground(server());
      await sendTo(h, { urls: [VIDEO_A], notebookId: "   " });
      assert.deepStrictEqual(rpcCalls(h).map((call) => call.rpcId), [N.RPC_CREATE_NOTEBOOK, N.RPC_SOURCE_LIMIT, N.RPC_ADD_SOURCES]);
    });

    it("a token page that redirects to the login", async () => {
      const h = await loadBackground(server({ home: notOk }));
      assert.deepStrictEqual(await sendTo(h, { urls: [VIDEO_A] }), failed("not-authorized"));
    });
  });

  describe("a new notebook", () => {
    it("a single video", async () => {
      const h = await loadBackground(server());
      const result = await sendTo(h, { urls: [VIDEO_A], title: "My list" });
      assert.deepStrictEqual(result, answered({ ok: true, url: NEW_NOTEBOOK_URL, opened: true, added: 1, skipped: 0 }));
      assert.deepStrictEqual(h.calls.tabsCreate, [{ url: NEW_NOTEBOOK_URL }]);
    });

    it("the create rpc carries the trimmed title", async () => {
      const h = await loadBackground(server());
      await sendTo(h, { urls: [VIDEO_A], title: "  My list  " });
      assert.deepStrictEqual(rpcCalls(h)[0].payload, ["My list", null, null, G.NotebookLm.buildRequestOptions()]);
    });

    it("the create rpc carries a 120-character title whole", async () => {
      const h = await loadBackground(server());
      await sendTo(h, { urls: [VIDEO_A], title: "t".repeat(120) });
      assert.deepStrictEqual(rpcCalls(h)[0].payload, ["t".repeat(120), null, null, G.NotebookLm.buildRequestOptions()]);
    });

    it("the create rpc cuts a 121-character title", async () => {
      const h = await loadBackground(server());
      await sendTo(h, { urls: [VIDEO_A], title: "t".repeat(121) });
      assert.deepStrictEqual(rpcCalls(h)[0].payload, ["t".repeat(120), null, null, G.NotebookLm.buildRequestOptions()]);
    });

    it("no title", async () => {
      const h = await loadBackground(server());
      await sendTo(h, { urls: [VIDEO_A] });
      assert.deepStrictEqual(rpcCalls(h)[0].payload, ["YouTube", null, null, G.NotebookLm.buildRequestOptions()]);
    });

    it("a blank title", async () => {
      const h = await loadBackground(server());
      await sendTo(h, { urls: [VIDEO_A], title: "   " });
      assert.deepStrictEqual(rpcCalls(h)[0].payload, ["YouTube", null, null, G.NotebookLm.buildRequestOptions()]);
    });

    it("a create rpc that cannot be fetched", async () => {
      const h = await loadBackground(server({ [N.RPC_CREATE_NOTEBOOK]: new Error("offline") }));
      assert.deepStrictEqual(await sendTo(h, { urls: [VIDEO_A] }), failed("create-failed"));
      assert.deepStrictEqual(rpcCalls(h).map((call) => call.rpcId), [N.RPC_CREATE_NOTEBOOK]);
    });

    it("a create rpc whose answer has no notebook id", async () => {
      const h = await loadBackground(server({ [N.RPC_CREATE_NOTEBOOK]: fakeResponse("no id here") }));
      assert.deepStrictEqual(await sendTo(h, { urls: [VIDEO_A] }), failed("create-failed"));
    });
  });

  describe("an existing notebook", () => {
    it("a single video", async () => {
      const h = await loadBackground(server());
      const result = await sendTo(h, { urls: [VIDEO_A], notebookId: NOTEBOOK_ID });
      assert.deepStrictEqual(result, answered({ ok: true, url: NEW_NOTEBOOK_URL, opened: true, added: 1, skipped: 0 }));
      assert.deepStrictEqual(rpcCalls(h).map((call) => call.rpcId), [N.RPC_SOURCE_LIMIT, N.RPC_ADD_SOURCES]);
    });

    it("the add rpc carries the YouTube source spec and the notebook path", async () => {
      const h = await loadBackground(server());
      await sendTo(h, { urls: [VIDEO_A], notebookId: NOTEBOOK_ID });
      const add = rpcCalls(h)[1];
      assert.deepStrictEqual([add.sourcePath, add.payload[1], add.payload[2]],
        [`/notebook/${NOTEBOOK_ID}`, NOTEBOOK_ID, G.NotebookLm.buildRequestOptions()]);
      assert.deepStrictEqual(add.payload[0], [[null, null, null, null, null, null, null, [VIDEO_A], null, null, 1]]);
    });

    it("two urls for the same video count once", async () => {
      const h = await loadBackground(server());
      const result = await sendTo(h, { urls: [`${VIDEO_A}&list=PLx`, "https://youtu.be/AAAAAAAAAAA"], notebookId: NOTEBOOK_ID });
      assert.deepStrictEqual(result.responses[0], { ok: true, url: NEW_NOTEBOOK_URL, opened: true, added: 1, skipped: 0 });
    });

    it("an account index 2 is kept in the opened url", async () => {
      const h = await loadBackground(server());
      const result = await sendTo(h, { urls: [VIDEO_A], notebookId: NOTEBOOK_ID, accountIndex: 2 });
      assert.deepStrictEqual(result, answered({ ok: true, url: `${NEW_NOTEBOOK_URL}?authuser=2`, opened: true, added: 1, skipped: 0 }));
      assert.deepStrictEqual(h.calls.tabsCreate, [{ url: `${NEW_NOTEBOOK_URL}?authuser=2` }]);
    });

    it("an open-tab call that fails", async () => {
      const h = await loadBackground({ ...server(), tabs: { create: async () => { throw new Error("no window"); } } });
      const result = await sendTo(h, { urls: [VIDEO_A], notebookId: NOTEBOOK_ID });
      assert.deepStrictEqual(result, answered({ ok: true, url: NEW_NOTEBOOK_URL, opened: false, added: 1, skipped: 0 }));
      assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] NotebookLM: 送信先タブを開けませんでした（content script のリンクに退避） no window"]);
    });
  });

  describe("the source limit", () => {
    const existing = (existingSources, urls = [VIDEO_A, VIDEO_B, VIDEO_C]) => ({ urls, notebookId: NOTEBOOK_ID, existingSources });

    it("an account that shows the plus icon allows 50 sources", async () => {
      const h = await loadBackground(server({ [N.RPC_SOURCE_LIMIT]: fakeResponse("notebooklm_plus_icon") }));
      const result = await sendTo(h, existing(49));
      assert.deepStrictEqual(result.responses[0], { ok: true, url: NEW_NOTEBOOK_URL, opened: true, added: 1, skipped: 2 });
    });

    it("an account without the plus icon allows 300 sources", async () => {
      const h = await loadBackground(server());
      const result = await sendTo(h, existing(299, [VIDEO_A, VIDEO_B]));
      assert.deepStrictEqual(result.responses[0], { ok: true, url: NEW_NOTEBOOK_URL, opened: true, added: 1, skipped: 1 });
    });

    it("a limit rpc that fails falls back to 50", async () => {
      const h = await loadBackground(server({ [N.RPC_SOURCE_LIMIT]: new Error("offline") }));
      const result = await sendTo(h, existing(49));
      assert.deepStrictEqual(result.responses[0], { ok: true, url: NEW_NOTEBOOK_URL, opened: true, added: 1, skipped: 2 });
    });

    it("a notebook that is exactly full", async () => {
      const h = await loadBackground(server({ [N.RPC_SOURCE_LIMIT]: fakeResponse("notebooklm_plus_icon") }));
      const result = await sendTo(h, existing(50));
      assert.deepStrictEqual(result, failed("notebook-full", { notebookId: NOTEBOOK_ID, url: NEW_NOTEBOOK_URL }));
      assert.deepStrictEqual(h.calls.tabsCreate, []);
    });

    it("an existing source count of 0", async () => {
      const h = await loadBackground(server({ [N.RPC_SOURCE_LIMIT]: fakeResponse("notebooklm_plus_icon") }));
      const result = await sendTo(h, existing(0, [VIDEO_A]));
      assert.deepStrictEqual(result, answered({ ok: true, url: NEW_NOTEBOOK_URL, opened: true, added: 1, skipped: 0 }));
    });

    for (const [name, value] of [["a negative count", -5], ["a fractional count", 1.5], ["a count given as a string", "49"]]) {
      it(`${name} is ignored`, async () => {
        const h = await loadBackground(server({ [N.RPC_SOURCE_LIMIT]: fakeResponse("notebooklm_plus_icon") }));
        const result = await sendTo(h, existing(value));
        assert.deepStrictEqual(result, answered({ ok: true, url: NEW_NOTEBOOK_URL, opened: true, added: 3, skipped: 0 }));
      });
    }
  });

  describe("the add rpc", () => {
    it("an add rpc that cannot be fetched", async () => {
      const h = await loadBackground(server({ [N.RPC_ADD_SOURCES]: new Error("offline") }));
      const result = await sendTo(h, { urls: [VIDEO_A], notebookId: NOTEBOOK_ID });
      assert.deepStrictEqual(result, failed("add-failed", { notebookId: NOTEBOOK_ID, createdHere: false, url: NEW_NOTEBOOK_URL }));
      assert.deepStrictEqual(h.calls.tabsCreate, []);
    });

    it("an add rpc whose payload cannot be parsed on a notebook created here", async () => {
      const h = await loadBackground(server({ [N.RPC_ADD_SOURCES]: fakeResponse("garbage") }));
      const result = await sendTo(h, { urls: [VIDEO_A] });
      assert.deepStrictEqual(result, failed("add-failed", { notebookId: NOTEBOOK_ID, createdHere: true, url: NEW_NOTEBOOK_URL }));
      assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] NotebookLM: add: 200 応答だが payload を解釈できません — 仕様変更の可能性"]);
    });
  });
});

describe("NOTEBOOK_LM_ACCOUNTS", () => {
  /** authuser ごとのメールを返す。存在しない authuser は Google と同じく既定アカウントの HTML を返す。 */
  const accountPages = (emails, overrides = {}) => (url) => {
    const index = Number(new URL(url).searchParams.get("authuser") ?? 0);
    if (index in overrides) {
      const value = overrides[index];
      if (value instanceof Error) throw value;
      return value;
    }
    return fakeResponse(`"cfb2h":"bl","SNlM0e":"at","oPEP7c":"${emails[index] ?? emails[0]}"`);
  };
  const PAGES = 10;
  const TWO = ["a@example.com", "b@example.com"];

  it("a sender that is not a YouTube content script", async () => {
    const h = await loadBackground({ fetch: accountPages(TWO) });
    const result = await h.send({ action: A.NOTEBOOK_LM_ACCOUNTS }, senders.popup());
    assert.deepStrictEqual(result, { returned: false, responses: [{ ok: false, error: "sender-rejected" }] });
  });

  it("two accounts, then a repeat of the default account", async () => {
    const h = await loadBackground({ fetch: accountPages(TWO) });
    const result = await accounts(h);
    assert.deepStrictEqual(result, answered({
      ok: true, at: h.clock.now, accounts: [{ index: 0, email: "a@example.com" }, { index: 1, email: "b@example.com" }],
    }));
    assert.equal(h.calls.fetch.length, PAGES);
  });

  it("the probe urls use no authuser for 0 and authuser for the rest", async () => {
    const h = await loadBackground({ fetch: accountPages(TWO) });
    await accounts(h);
    assert.deepStrictEqual([h.calls.fetch[0].url, h.calls.fetch[9].url],
      ["https://notebooklm.google.com/", "https://notebooklm.google.com/?authuser=9"]);
  });

  it("a probe that fails in the middle ends the list", async () => {
    const h = await loadBackground({ fetch: accountPages(["a@example.com", "b@example.com", "c@example.com"], { 2: notOk }) });
    const result = await accounts(h);
    assert.deepStrictEqual(result.responses[0].accounts.map((account) => account.index), [0, 1]);
  });

  it("the default account that redirects to the login", async () => {
    const h = await loadBackground({ fetch: accountPages(TWO, { 0: notOk }) });
    assert.deepStrictEqual(await accounts(h), failed("not-authorized"));
    assert.deepStrictEqual(h.writes, []);
  });

  it("a default account probe that cannot be fetched", async () => {
    const h = await loadBackground({ fetch: accountPages(TWO, { 0: new Error("offline") }) });
    assert.deepStrictEqual(await accounts(h), failed("protocol-changed"));
    assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] NotebookLM: account probe 0 fetch failed offline"]);
  });

  it("a page without a stream and without an email", async () => {
    const h = await loadBackground({ fetch: accountPages(TWO, { 0: fakeResponse("<html></html>") }) });
    assert.deepStrictEqual(await accounts(h), failed("protocol-changed"));
  });

  it("a page without a stream and with an email", async () => {
    const h = await loadBackground({ fetch: accountPages(TWO, { 0: fakeResponse('"oPEP7c":"plain@example.com"') }) });
    const result = await accounts(h);
    assert.deepStrictEqual(result, answered({ ok: true, at: h.clock.now, accounts: [
      { index: 0, email: "plain@example.com" }, { index: 1, email: "b@example.com" }, { index: 2, email: "a@example.com" },
    ] }));
  });

  it("a stream that ends without an email", async () => {
    const h = await loadBackground({ fetch: accountPages(TWO, { 0: fakeResponse("", { chunks: ["<html>", "</html>"] }) }) });
    assert.deepStrictEqual(await accounts(h), failed("protocol-changed"));
    assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] NotebookLM: account probe 0: メールアドレスを取得できません — 仕様変更の可能性"]);
  });

  it("an email split across two chunks", async () => {
    const h = await loadBackground({ fetch: accountPages(TWO, { 0: fakeResponse("", { chunks: ['"oPEP7c":"split@exa', 'mple.com"'] }) }) });
    const result = await accounts(h);
    assert.deepStrictEqual(result, answered({ ok: true, at: h.clock.now, accounts: [
      { index: 0, email: "split@example.com" }, { index: 1, email: "b@example.com" }, { index: 2, email: "a@example.com" },
    ] }));
  });

  it("a stream that stops being read once the email is found", async () => {
    let reads = 0;
    const early = { ok: true, status: 200, type: "basic", body: { getReader: () => ({ read: async () => {
      reads += 1;
      return { done: false, value: new TextEncoder().encode('"oPEP7c":"early@example.com"') };
    } }) } };
    const h = await loadBackground({ fetch: accountPages(TWO, { 0: early }) });
    await accounts(h);
    assert.equal(reads, 1);
    assert.equal(h.calls.fetch[0].signal.signals[0].aborted, true);
  });

  it("an email that only appears after the scan limit", async () => {
    const filler = "x".repeat(N.ACCOUNT_SCAN_MAX_CHARS);
    const h = await loadBackground({ fetch: accountPages(TWO, { 0: fakeResponse("", { chunks: [filler, '"oPEP7c":"late@example.com"'] }) }) });
    assert.deepStrictEqual(await accounts(h), failed("protocol-changed"));
  });

  it("a stream whose read fails", async () => {
    const broken = { ok: true, status: 200, type: "basic", body: { getReader: () => ({ read: async () => { throw new Error("reset"); } }) } };
    const h = await loadBackground({ fetch: accountPages(TWO, { 0: broken }) });
    assert.deepStrictEqual(await accounts(h), failed("protocol-changed"));
    assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] NotebookLM: account probe 0 read failed reset"]);
    assert.equal(h.calls.fetch[0].signal.signals[0].aborted, true);
  });

  describe("the cache", () => {
    const CACHED = [{ index: 0, email: "cached@example.com" }];

    it("the result is written to storage", async () => {
      const h = await loadBackground({ fetch: accountPages(TWO) });
      await accounts(h);
      assert.deepStrictEqual(h.writes, [{
        [K.NOTEBOOK_LM_ACCOUNTS_CACHE]: { at: h.clock.now, accounts: [{ index: 0, email: "a@example.com" }, { index: 1, email: "b@example.com" }] },
      }]);
    });

    it("a storage write that fails does not fail the list", async () => {
      const h = await loadBackground({ fetch: accountPages(TWO), failSet: (record) => (K.NOTEBOOK_LM_ACCOUNTS_CACHE in record ? new Error("quota") : undefined) });
      assert.deepStrictEqual(await accounts(h), answered({
        ok: true, at: h.clock.now, accounts: [{ index: 0, email: "a@example.com" }, { index: 1, email: "b@example.com" }],
      }));
      assert.deepStrictEqual(h.writes, []);
    });

    it("a second call within the lifetime", async () => {
      const h = await loadBackground({ fetch: accountPages(TWO) });
      const first = await accounts(h);
      const second = await accounts(h);
      assert.deepStrictEqual(second, first);
      assert.equal(h.calls.fetch.length, PAGES);
    });

    it("a second call one millisecond before the lifetime ends", async () => {
      const h = await loadBackground({ fetch: accountPages(TWO) });
      await accounts(h);
      h.clock.now += N.ACCOUNTS_CACHE_TTL_MS - 1;
      await accounts(h);
      assert.equal(h.calls.fetch.length, PAGES);
    });

    it("a second call exactly when the lifetime ends", async () => {
      const h = await loadBackground({ fetch: accountPages(TWO) });
      await accounts(h);
      h.clock.now += N.ACCOUNTS_CACHE_TTL_MS;
      await accounts(h);
      assert.equal(h.calls.fetch.length, PAGES * 2);
    });

    it("a fresh cache in storage after a restart", async () => {
      const h = await loadBackground({ fetch: accountPages(TWO), data: { [K.NOTEBOOK_LM_ACCOUNTS_CACHE]: { at: 1_700_000_000_000 - 1000, accounts: CACHED } } });
      assert.deepStrictEqual(await accounts(h), answered({ ok: true, at: 1_700_000_000_000 - 1000, accounts: CACHED }));
      assert.deepStrictEqual(h.calls.fetch, []);
    });

    it("a stored cache that is expired", async () => {
      const at = 1_700_000_000_000 - N.ACCOUNTS_CACHE_TTL_MS;
      const h = await loadBackground({ fetch: accountPages(TWO), data: { [K.NOTEBOOK_LM_ACCOUNTS_CACHE]: { at, accounts: CACHED } } });
      await accounts(h);
      assert.equal(h.calls.fetch.length, PAGES);
    });

    it("a stored cache dated in the future", async () => {
      const h = await loadBackground({ fetch: accountPages(TWO), data: { [K.NOTEBOOK_LM_ACCOUNTS_CACHE]: { at: 1_700_000_000_000 + 1, accounts: CACHED } } });
      await accounts(h);
      assert.equal(h.calls.fetch.length, PAGES);
    });

    it("a stored cache with no accounts", async () => {
      const h = await loadBackground({ fetch: accountPages(TWO), data: { [K.NOTEBOOK_LM_ACCOUNTS_CACHE]: { at: 1_700_000_000_000, accounts: [] } } });
      await accounts(h);
      assert.equal(h.calls.fetch.length, PAGES);
    });

    it("a storage read that fails", async () => {
      const h = await loadBackground({ fetch: accountPages(TWO), failGet: (keys) => keys.includes(K.NOTEBOOK_LM_ACCOUNTS_CACHE) });
      assert.deepStrictEqual(await accounts(h), answered({
        ok: true, at: h.clock.now, accounts: [{ index: 0, email: "a@example.com" }, { index: 1, email: "b@example.com" }],
      }));
      assert.equal(h.calls.fetch.length, PAGES);
    });
  });

  it("two calls at the same time probe once", async () => {
    const h = await loadBackground({ fetch: accountPages(TWO) });
    const [first, second] = await Promise.all([accounts(h), accounts(h)]);
    assert.deepStrictEqual(second, first);
    assert.equal(h.calls.fetch.length, PAGES);
  });

  it("a call after a failure probes again", async () => {
    const h = await loadBackground({ fetch: accountPages(TWO, { 0: notOk }) });
    await accounts(h);
    await accounts(h);
    assert.equal(h.calls.fetch.length, PAGES * 2);
  });
});
