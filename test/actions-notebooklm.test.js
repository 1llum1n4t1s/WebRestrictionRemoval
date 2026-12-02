"use strict";

/**
 * src/lib/actions.js の NotebookLm の cognitive complexity が高い純粋関数のテスト。
 * buildRpcRequest / buildHomeUrl / buildNotebookUrl / parseBatchPayload / normalizeNotebookList /
 * extractToken / extractNotebookId / buildSourcePayload / normalizeWatchUrl が対象
 * （その他は cccc 基準以下のため書かない）。
 *
 * 実行: `bun test ./test/actions-notebooklm.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");

const N = G.NotebookLm;
const UUID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
const VIDEO = "dQw4w9WgXcQ";
const WATCH = `https://www.youtube.com/watch?v=${VIDEO}`;

/** batchexecute の応答を組み立てる。実データは 4 行目の JSON の [0][2] に文字列として入る。 */
const frame = (inner) => ")]}'\n\n123\n" + JSON.stringify([["wrb.fr", null, inner]]);

describe("NotebookLm.buildRpcRequest", () => {
  const full = {
    rpcId: "izAoDd",
    payload: '[[[null]],"nb-1"]',
    sourcePath: "/notebook/nb-1",
    bl: "boq_labs_123",
    at: "AbCd:1234",
    reqId: 123456,
  };

  it("リクエスト先 URL（アカウント指定なし）", () => {
    const { url } = N.buildRpcRequest(full);
    const parsed = new URL(url);
    assert.deepEqual(
      { path: parsed.origin + parsed.pathname, params: Object.fromEntries(parsed.searchParams) },
      {
        path: "https://notebooklm.google.com/_/LabsTailwindUi/data/batchexecute",
        params: { rpcids: "izAoDd", "source-path": "/notebook/nb-1", bl: "boq_labs_123", _reqid: "123456", rt: "c" },
      },
    );
  });

  it("本文（f.req は rpcId・payload・null・generic の 3 段ネスト）", () => {
    const { body } = N.buildRpcRequest(full);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(body)), {
      "f.req": JSON.stringify([[["izAoDd", '[[[null]],"nb-1"]', null, "generic"]]]),
      at: "AbCd:1234",
    });
  });

  it("アカウント 2 は authuser を付ける", () => {
    const { url } = N.buildRpcRequest({ ...full, accountIndex: 2 });
    assert.equal(new URL(url).searchParams.get("authuser"), "2");
  });

  it("アカウント 0 は authuser を付けない", () => {
    const { url } = N.buildRpcRequest({ ...full, accountIndex: 0 });
    assert.equal(new URL(url).searchParams.get("authuser"), null);
  });

  it("範囲外のアカウントは authuser を付けない", () => {
    const { url } = N.buildRpcRequest({ ...full, accountIndex: 10 });
    assert.equal(new URL(url).searchParams.get("authuser"), null);
  });

  it("入力が undefined なら空値で組み立てる", () => {
    const { url, body } = N.buildRpcRequest(undefined);
    assert.deepEqual(
      { params: Object.fromEntries(new URL(url).searchParams), body: Object.fromEntries(new URLSearchParams(body)) },
      {
        params: { rpcids: "", "source-path": "/", bl: "", _reqid: "", rt: "c" },
        body: { "f.req": JSON.stringify([[["", "", null, "generic"]]]), at: "" },
      },
    );
  });
});

describe("NotebookLm.buildHomeUrl", () => {
  const cases = [
    ["既定アカウント（0）", 0, "https://notebooklm.google.com/"],
    ["引数なし", undefined, "https://notebooklm.google.com/"],
    ["アカウント 3", 3, "https://notebooklm.google.com/?authuser=3"],
    ["文字列のアカウント番号", "2", "https://notebooklm.google.com/?authuser=2"],
    ["範囲外のアカウント", 10, "https://notebooklm.google.com/"],
  ];
  for (const [name, account, expected] of cases) {
    it(name, () => assert.equal(N.buildHomeUrl(account), expected));
  }
});

describe("NotebookLm.buildNotebookUrl", () => {
  const cases = [
    ["既定アカウント", ["nb-1", 0], "https://notebooklm.google.com/notebook/nb-1"],
    ["アカウント 1 は authuser を保つ", ["nb-1", 1], "https://notebooklm.google.com/notebook/nb-1?authuser=1"],
    ["ID の特殊文字はエンコードする", ["../x", 0], "https://notebooklm.google.com/notebook/..%2Fx"],
    ["ID が undefined", [undefined, 0], "https://notebooklm.google.com/notebook/"],
    ["範囲外のアカウント", ["nb-1", 10], "https://notebooklm.google.com/notebook/nb-1"],
  ];
  for (const [name, args, expected] of cases) {
    it(name, () => assert.equal(N.buildNotebookUrl(...args), expected));
  }
});

describe("NotebookLm.parseBatchPayload", () => {
  it("内側の JSON 配列を取り出す", () => {
    assert.deepEqual(N.parseBatchPayload(frame('[["a"]]')), [["a"]]);
  });

  const nulls = [
    ["null", null],
    ["undefined", undefined],
    ["空文字", ""],
    ["文字列でない値", 5],
    ["4 行目が無い", ")]}'\n\n123"],
    ["4 行目が空", ")]}'\n\n123\n"],
    ["4 行目が JSON でない", ")]}'\n\n123\nnot json"],
    ["内側が文字列でない", ")]}'\n\n123\n" + JSON.stringify([["wrb.fr", null, 5]])],
    ["外側に [0][2] が無い", ")]}'\n\n123\n" + JSON.stringify([])],
    ["内側が JSON でない", frame("not json")],
    ["内側が配列でない", frame('{"a":1}')],
  ];
  for (const [name, text] of nulls) {
    it(`${name}は null`, () => assert.equal(N.parseBatchPayload(text), null));
  }
});

describe("NotebookLm.normalizeNotebookList", () => {
  const row = (overrides = {}) => {
    const r = ["My notes", [1, 2, 3], "id-1", "📗", null, [1]];
    for (const [index, value] of Object.entries(overrides)) r[index] = value;
    return r;
  };
  const normalize = (rows) => N.normalizeNotebookList([rows]);

  it("名前・ソース数・絵文字・id を取り出す", () => {
    assert.deepEqual(normalize([row()]), [{ id: "id-1", name: "My notes", sources: 3, emoji: "📗" }]);
  });

  it("名前の前後の空白を除く", () => {
    assert.equal(normalize([row({ 0: "  My notes  " })])[0].name, "My notes");
  });

  it("名前が空白だけなら Untitled notebook", () => {
    assert.equal(normalize([row({ 0: "   " })])[0].name, "Untitled notebook");
  });

  it("名前が文字列でなければ Untitled notebook", () => {
    assert.equal(normalize([row({ 0: null })])[0].name, "Untitled notebook");
  });

  it("ソースが配列でなければ 0 件", () => {
    assert.equal(normalize([row({ 1: null })])[0].sources, 0);
  });

  it("絵文字が空文字なら既定の 📔", () => {
    assert.equal(normalize([row({ 3: "" })])[0].emoji, "📔");
  });

  it("絵文字が文字列でなければ既定の 📔", () => {
    assert.equal(normalize([row({ 3: null })])[0].emoji, "📔");
  });

  it("種別が空配列の行は残す", () => {
    assert.equal(normalize([row({ 5: [] })]).length, 1);
  });

  it("種別が配列でない行は残す", () => {
    assert.equal(normalize([row({ 5: null })]).length, 1);
  });

  it("種別が [3]（共有・お手本）の行は除く", () => {
    assert.deepEqual(normalize([row({ 5: [3] })]), []);
  });

  it("id が文字列でない行は除く", () => {
    assert.deepEqual(normalize([row({ 2: 123 })]), []);
  });

  it("id が空文字の行は除く", () => {
    assert.deepEqual(normalize([row({ 2: "" })]), []);
  });

  it("6 要素未満の行は除く", () => {
    assert.deepEqual(normalize([["TooShort", [1], "id-5"]]), []);
  });

  it("配列でない行は除く", () => {
    assert.deepEqual(normalize(["garbage", null]), []);
  });

  it("上限（50 件）で打ち切る", () => {
    const rows = Array.from({ length: 60 }, (_, i) => row({ 2: `id-${i}` }));
    const list = normalize(rows);
    assert.deepEqual({ length: list.length, last: list.at(-1).id }, { length: 50, last: "id-49" });
  });

  const empties = [
    ["payload が null", null],
    ["payload が空配列", []],
    ["先頭が配列でない", ["x"]],
  ];
  for (const [name, payload] of empties) {
    it(`${name}なら空`, () => assert.deepEqual(N.normalizeNotebookList(payload), []));
  }
});

describe("NotebookLm.extractToken", () => {
  const cases = [
    ["WIZ 内のビルドラベル", ['window.WIZ={"cfb2h":"boq_labs_123","SNlM0e":"AbCd:1234"}', "cfb2h"], "boq_labs_123"],
    ["XSRF トークン", ['{"SNlM0e":"AbCd:1234"}', "SNlM0e"], "AbCd:1234"],
    ["先頭の一致を採る", ['{"k":"first","k":"second"}', "k"], "first"],
    ["キーが無い", ['{"other":"x"}', "cfb2h"], null],
    ["値が空文字", ['{"cfb2h":""}', "cfb2h"], null],
    ["html が null", [null, "cfb2h"], null],
    ["html が文字列でない", [5, "cfb2h"], null],
    ["キーが空文字", ["{}", ""], null],
    ["キーが文字列でない", ["{}", 5], null],
  ];
  for (const [name, args, expected] of cases) {
    it(name, () => assert.equal(N.extractToken(...args), expected));
  }
});

describe("NotebookLm.extractNotebookId", () => {
  const cases = [
    ["エスケープされた JSON 内の UUID", [`[["wrb.fr",null,"[\\"${UUID}\\"]"]]`], UUID],
    ["大文字の UUID", [UUID.toUpperCase()], UUID.toUpperCase()],
    ["UUID が無い", ["no uuid here"], null],
    ["null", [null], null],
    ["文字列でない値", [5], null],
  ];
  for (const [name, args, expected] of cases) {
    it(name, () => assert.equal(N.extractNotebookId(...args), expected));
  }
});

describe("NotebookLm.buildSourcePayload", () => {
  const spec = (slot, url) => {
    const s = new Array(11).fill(null);
    s[slot] = [url];
    s[10] = 1;
    return s;
  };

  it("YouTube は 8 番目のスロット", () => {
    assert.deepEqual(N.buildSourcePayload([WATCH]), [spec(7, WATCH)]);
  });

  it("youtu.be も YouTube として 8 番目のスロット", () => {
    assert.deepEqual(N.buildSourcePayload([`https://youtu.be/${VIDEO}`]), [spec(7, `https://youtu.be/${VIDEO}`)]);
  });

  it("Web サイトは 3 番目のスロット", () => {
    assert.deepEqual(N.buildSourcePayload(["https://example.com/article"]), [spec(2, "https://example.com/article")]);
  });

  it("YouTube と Web が混じる（入力順を保つ）", () => {
    assert.deepEqual(N.buildSourcePayload(["https://example.com/a", WATCH]), [spec(2, "https://example.com/a"), spec(7, WATCH)]);
  });

  it("重複 URL は 1 件に畳む", () => {
    assert.deepEqual(N.buildSourcePayload(["https://a.test/x", "https://a.test/x"]), [spec(2, "https://a.test/x")]);
  });

  it("空文字と文字列でない値は捨てる", () => {
    assert.deepEqual(N.buildSourcePayload(["", 5, null, "https://a.test/x"]), [spec(2, "https://a.test/x")]);
  });

  const empties = [
    ["空配列", []],
    ["null", null],
    ["配列でない値", "https://a.test/x"],
    ["空文字だけの配列", [""]],
  ];
  for (const [name, urls] of empties) {
    it(`${name}は空`, () => assert.deepEqual(N.buildSourcePayload(urls), []));
  }
});

describe("NotebookLm.normalizeWatchUrl", () => {
  const normalized = [
    ["相対 /watch?v=", `/watch?v=${VIDEO}`],
    ["list と index を落とす", `/watch?v=${VIDEO}&list=PLabc&index=3`],
    ["絶対 URL の watch", `https://www.youtube.com/watch?v=${VIDEO}&t=42s`],
    ["m.youtube.com", `https://m.youtube.com/watch?v=${VIDEO}`],
    ["music.youtube.com", `https://music.youtube.com/watch?v=${VIDEO}`],
    ["大文字のホスト", `https://WWW.YOUTUBE.COM/watch?v=${VIDEO}`],
    ["youtube.com（www なし）", `https://youtube.com/watch?v=${VIDEO}`],
    ["youtu.be の短縮 URL", `https://youtu.be/${VIDEO}?t=42`],
    ["youtu.be の末尾スラッシュ", `https://youtu.be/${VIDEO}/`],
    ["shorts", `/shorts/${VIDEO}`],
    ["live", `/live/${VIDEO}`],
    ["embed", `/embed/${VIDEO}`],
  ];
  for (const [name, href] of normalized) {
    it(name, () => assert.equal(N.normalizeWatchUrl(href), WATCH));
  }

  const rejected = [
    ["任意ホストの v パラメータ", `https://evil.test/?v=${VIDEO}`],
    ["YouTube を名前の末尾に持つ別ドメイン", `https://notyoutube.com/watch?v=${VIDEO}`],
    ["YouTube を前置きに持つ別ドメイン", `https://youtube.com.evil.test/watch?v=${VIDEO}`],
    ["watch 以外のパスの v パラメータ", `https://www.youtube.com/results?v=${VIDEO}`],
    ["動画 ID を含まない playlist", "/playlist?list=PLabc"],
    ["v が無い watch", "/watch"],
    ["v が 11 文字でない", "/watch?v=short"],
    ["shorts の ID が 11 文字でない", "/shorts/short"],
    ["youtu.be の ID が 11 文字でない", "https://youtu.be/short"],
    ["youtu.be のルート", "https://youtu.be/"],
    ["watch のサブパス", `/watch/${VIDEO}`],
    ["解釈できない URL", "http://["],
    ["javascript: URL", "javascript:alert(1)"],
    ["空文字", ""],
    ["null", null],
    ["文字列でない値", 5],
  ];
  for (const [name, href] of rejected) {
    it(`${name}は null`, () => assert.equal(N.normalizeWatchUrl(href), null));
  }
});
