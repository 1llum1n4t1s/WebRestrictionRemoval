"use strict";

/**
 * src/lib/actions.js の NotebookLm の cognitive complexity が高い純粋関数のテスト。
 * buildRpcRequest / buildHomeUrl / buildNotebookUrl / parseBatchPayload / normalizeNotebookList /
 * extractToken / extractNotebookId / buildSourcePayload / normalizeWatchUrl が対象
 * （その他は cccc 基準以下のため書かない）。1 例 1 テスト。
 *
 * 実行: `bun test ./test/actions-notebooklm.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");

const N = G.NotebookLm;
const UUID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
const WATCH = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

/** batchexecute の応答を組み立てる。実データは 4 行目の JSON の [0][2] に文字列として入る。 */
const frame = (inner) => ")]}'\n\n123\n" + JSON.stringify([["wrb.fr", null, inner]]);

describe("NotebookLm.buildRpcRequest", () => {
  const input = () => ({
    rpcId: "izAoDd",
    payload: '[[[null]],"nb-1"]',
    sourcePath: "/notebook/nb-1",
    bl: "boq_labs_123",
    at: "AbCd:1234",
    reqId: 123456,
  });
  /** url を URL 全体（origin+path とクエリの全組）、body を全フィールドに分解する。 */
  const build = (req) => {
    const { url, body } = N.buildRpcRequest(req);
    const parsed = new URL(url);
    return { endpoint: parsed.origin + parsed.pathname, params: Object.fromEntries(parsed.searchParams), body: Object.fromEntries(new URLSearchParams(body)) };
  };
  const expected = (extraParams = {}) => ({
    endpoint: "https://notebooklm.google.com/_/LabsTailwindUi/data/batchexecute",
    params: { rpcids: "izAoDd", "source-path": "/notebook/nb-1", bl: "boq_labs_123", _reqid: "123456", rt: "c", ...extraParams },
    body: { "f.req": '[[["izAoDd","[[[null]],\\"nb-1\\"]",null,"generic"]]]', at: "AbCd:1234" },
  });

  it("アカウント指定なし", () => { assert.deepEqual(build(input()), expected()); });
  it("アカウント 2 は authuser を付ける", () => { assert.deepEqual(build({ ...input(), accountIndex: 2 }), expected({ authuser: "2" })); });
  it("アカウント 0 は authuser を付けない", () => { assert.deepEqual(build({ ...input(), accountIndex: 0 }), expected()); });
  it("範囲外のアカウントは authuser を付けない", () => { assert.deepEqual(build({ ...input(), accountIndex: 10 }), expected()); });
  it("入力が undefined なら空値で組み立てる", () => {
    assert.deepEqual(build(undefined), {
      endpoint: "https://notebooklm.google.com/_/LabsTailwindUi/data/batchexecute",
      params: { rpcids: "", "source-path": "/", bl: "", _reqid: "", rt: "c" },
      body: { "f.req": '[[["","",null,"generic"]]]', at: "" },
    });
  });
});

describe("NotebookLm.buildHomeUrl", () => {
  const home = (account) => N.buildHomeUrl(account);

  it("既定アカウント（0）", () => { assert.equal(home(0), "https://notebooklm.google.com/"); });
  it("引数なし", () => { assert.equal(home(undefined), "https://notebooklm.google.com/"); });
  it("アカウント 3", () => { assert.equal(home(3), "https://notebooklm.google.com/?authuser=3"); });
  it("文字列のアカウント番号", () => { assert.equal(home("2"), "https://notebooklm.google.com/?authuser=2"); });
  it("範囲外のアカウント", () => { assert.equal(home(10), "https://notebooklm.google.com/"); });
});

describe("NotebookLm.buildNotebookUrl", () => {
  const url = (id, account) => N.buildNotebookUrl(id, account);

  it("既定アカウント", () => { assert.equal(url("nb-1", 0), "https://notebooklm.google.com/notebook/nb-1"); });
  it("アカウント 1 は authuser を保つ", () => { assert.equal(url("nb-1", 1), "https://notebooklm.google.com/notebook/nb-1?authuser=1"); });
  it("ID の特殊文字はエンコードする", () => { assert.equal(url("../x", 0), "https://notebooklm.google.com/notebook/..%2Fx"); });
  it("ID が undefined", () => { assert.equal(url(undefined, 0), "https://notebooklm.google.com/notebook/"); });
  it("範囲外のアカウント", () => { assert.equal(url("nb-1", 10), "https://notebooklm.google.com/notebook/nb-1"); });
  it("ID が null", () => { assert.equal(url(null, 0), "https://notebooklm.google.com/notebook/"); });
  it("ID が数値なら文字列にする", () => { assert.equal(url(12, 0), "https://notebooklm.google.com/notebook/12"); });
  it("ID の ? と # はエンコードする", () => { assert.equal(url("a?b#c", 0), "https://notebooklm.google.com/notebook/a%3Fb%23c"); });
  it("ID の日本語はエンコードする", () => { assert.equal(url("あ", 0), "https://notebooklm.google.com/notebook/%E3%81%82"); });
  it("ID が undefined でもアカウント 2 の authuser を付ける", () => { assert.equal(url(undefined, 2), "https://notebooklm.google.com/notebook/?authuser=2"); });
});

describe("NotebookLm.parseBatchPayload", () => {
  const parse = (text) => N.parseBatchPayload(text);

  it("内側の JSON 配列を取り出す", () => { assert.deepEqual(parse(frame('[["a"]]')), [["a"]]); });

  describe("null を返す", () => {
    it("null", () => { assert.equal(parse(null), null); });
    it("undefined", () => { assert.equal(parse(undefined), null); });
    it("空文字", () => { assert.equal(parse(""), null); });
    it("文字列でない値", () => { assert.equal(parse(5), null); });
    it("4 行目が無い", () => { assert.equal(parse(")]}'\n\n123"), null); });
    it("4 行目が空", () => { assert.equal(parse(")]}'\n\n123\n"), null); });
    it("4 行目が JSON でない", () => { assert.equal(parse(")]}'\n\n123\nnot json"), null); });
    it("内側が文字列でない", () => { assert.equal(parse(")]}'\n\n123\n" + JSON.stringify([["wrb.fr", null, 5]])), null); });
    it("外側に [0][2] が無い", () => { assert.equal(parse(")]}'\n\n123\n" + JSON.stringify([])), null); });
    it("内側が JSON でない", () => { assert.equal(parse(frame("not json")), null); });
    it("内側が配列でない", () => { assert.equal(parse(frame('{"a":1}')), null); });
  });
});

describe("NotebookLm.normalizeNotebookList", () => {
  const normalize = (rows) => N.normalizeNotebookList([rows]);

  it("名前・ソース数・絵文字・id を取り出す", () => {
    assert.deepEqual(normalize([["My notes", [1, 2, 3], "id-1", "📗", null, [1]]]), [{ id: "id-1", name: "My notes", sources: 3, emoji: "📗" }]);
  });
  it("名前の前後の空白を除く", () => {
    assert.deepEqual(normalize([["  My notes  ", [1, 2, 3], "id-1", "📗", null, [1]]]), [{ id: "id-1", name: "My notes", sources: 3, emoji: "📗" }]);
  });
  it("名前が空白だけなら Untitled notebook", () => {
    assert.deepEqual(normalize([["   ", [1, 2, 3], "id-1", "📗", null, [1]]]), [{ id: "id-1", name: "Untitled notebook", sources: 3, emoji: "📗" }]);
  });
  it("名前が文字列でなければ Untitled notebook", () => {
    assert.deepEqual(normalize([[null, [1, 2, 3], "id-1", "📗", null, [1]]]), [{ id: "id-1", name: "Untitled notebook", sources: 3, emoji: "📗" }]);
  });
  it("ソースが配列でなければ 0 件", () => {
    assert.deepEqual(normalize([["My notes", null, "id-1", "📗", null, [1]]]), [{ id: "id-1", name: "My notes", sources: 0, emoji: "📗" }]);
  });
  it("絵文字が空文字なら既定の 📔", () => {
    assert.deepEqual(normalize([["My notes", [1, 2, 3], "id-1", "", null, [1]]]), [{ id: "id-1", name: "My notes", sources: 3, emoji: "📔" }]);
  });
  it("絵文字が文字列でなければ既定の 📔", () => {
    assert.deepEqual(normalize([["My notes", [1, 2, 3], "id-1", null, null, [1]]]), [{ id: "id-1", name: "My notes", sources: 3, emoji: "📔" }]);
  });
  it("種別が空配列の行は残す", () => {
    assert.deepEqual(normalize([["My notes", [1, 2, 3], "id-1", "📗", null, []]]), [{ id: "id-1", name: "My notes", sources: 3, emoji: "📗" }]);
  });
  it("種別が配列でない行は残す", () => {
    assert.deepEqual(normalize([["My notes", [1, 2, 3], "id-1", "📗", null, null]]), [{ id: "id-1", name: "My notes", sources: 3, emoji: "📗" }]);
  });
  it("種別が [3]（共有・お手本）の行は除く", () => { assert.deepEqual(normalize([["My notes", [1, 2, 3], "id-1", "📗", null, [3]]]), []); });
  it("id が文字列でない行は除く", () => { assert.deepEqual(normalize([["My notes", [1, 2, 3], 123, "📗", null, [1]]]), []); });
  it("id が空文字の行は除く", () => { assert.deepEqual(normalize([["My notes", [1, 2, 3], "", "📗", null, [1]]]), []); });
  it("6 要素未満の行は除く", () => { assert.deepEqual(normalize([["TooShort", [1], "id-5"]]), []); });
  it("配列でない行は除く", () => { assert.deepEqual(normalize(["garbage", null]), []); });

  describe("件数の上限", () => {
    const rows = (count) => Array.from({ length: count }, (_, i) => ["My notes", [1, 2, 3], `id-${i}`, "📗", null, [1]]);
    const notebooks = (count) => Array.from({ length: count }, (_, i) => ({ id: `id-${i}`, name: "My notes", sources: 3, emoji: "📗" }));
    it("49 件はそのまま", () => { assert.deepEqual(normalize(rows(49)), notebooks(49)); });
    it("50 件はそのまま", () => { assert.deepEqual(normalize(rows(50)), notebooks(50)); });
    it("51 件は 50 件で打ち切る", () => { assert.deepEqual(normalize(rows(51)), notebooks(50)); });
  });

  describe("payload の形", () => {
    it("payload が null なら空", () => { assert.deepEqual(N.normalizeNotebookList(null), []); });
    it("payload が空配列なら空", () => { assert.deepEqual(N.normalizeNotebookList([]), []); });
    it("先頭が配列でなければ空", () => { assert.deepEqual(N.normalizeNotebookList(["x"]), []); });
  });
});

describe("NotebookLm.extractToken", () => {
  const extract = (html, key) => N.extractToken(html, key);

  it("WIZ 内のビルドラベル", () => { assert.equal(extract('window.WIZ={"cfb2h":"boq_labs_123","SNlM0e":"AbCd:1234"}', "cfb2h"), "boq_labs_123"); });
  it("XSRF トークン", () => { assert.equal(extract('{"SNlM0e":"AbCd:1234"}', "SNlM0e"), "AbCd:1234"); });
  it("先頭の一致を採る", () => { assert.equal(extract('{"k":"first","k":"second"}', "k"), "first"); });
  it("キーが無い", () => { assert.equal(extract('{"other":"x"}', "cfb2h"), null); });
  it("値が空文字", () => { assert.equal(extract('{"cfb2h":""}', "cfb2h"), null); });
  it("html が null", () => { assert.equal(extract(null, "cfb2h"), null); });
  it("html が文字列でない", () => { assert.equal(extract(5, "cfb2h"), null); });
  it("キーが空文字", () => { assert.equal(extract("{}", ""), null); });
  it("キーが文字列でない", () => { assert.equal(extract("{}", 5), null); });
  it("html が空文字", () => { assert.equal(extract("", "cfb2h"), null); });
  it("キーが別キーの末尾と一致するだけなら拾わない", () => { assert.equal(extract('{"xcfb2h":"v"}', "cfb2h"), null); });
  it("値が閉じていない", () => { assert.equal(extract('{"cfb2h":"v', "cfb2h"), null); });
  it("値が文字列でない（数値）", () => { assert.equal(extract('{"cfb2h":5}', "cfb2h"), null); });
  it("値に空白と記号を含む", () => { assert.equal(extract('{"k":"a b/c=d"}', "k"), "a b/c=d"); });
});

describe("NotebookLm.extractNotebookId", () => {
  const extract = (text) => N.extractNotebookId(text);

  it("エスケープされた JSON 内の UUID", () => { assert.equal(extract(`[["wrb.fr",null,"[\\"${UUID}\\"]"]]`), "3f2504e0-4f89-11d3-9a0c-0305e82c3301"); });
  it("大文字の UUID", () => { assert.equal(extract("3F2504E0-4F89-11D3-9A0C-0305E82C3301"), "3F2504E0-4F89-11D3-9A0C-0305E82C3301"); });
  it("UUID が無い", () => { assert.equal(extract("no uuid here"), null); });
  it("null", () => { assert.equal(extract(null), null); });
  it("文字列でない値", () => { assert.equal(extract(5), null); });
  it("空文字", () => { assert.equal(extract(""), null); });
  it("複数あれば先頭の UUID", () => {
    assert.equal(extract("3f2504e0-4f89-11d3-9a0c-0305e82c3301 aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"), "3f2504e0-4f89-11d3-9a0c-0305e82c3301");
  });
  it("末尾に英数字が続く（語境界がない）", () => { assert.equal(extract("3f2504e0-4f89-11d3-9a0c-0305e82c3301a"), null); });
  it("先頭に英数字が続く（語境界がない）", () => { assert.equal(extract("a3f2504e0-4f89-11d3-9a0c-0305e82c3301"), null); });
  it("最後の区間が 1 文字足りない", () => { assert.equal(extract("3f2504e0-4f89-11d3-9a0c-0305e82c330"), null); });
  it("16 進数でない文字を含む", () => { assert.equal(extract("3f2504g0-4f89-11d3-9a0c-0305e82c3301"), null); });
  it("ハイフンがない", () => { assert.equal(extract("3f2504e04f8911d39a0c0305e82c3301"), null); });
});

describe("NotebookLm.buildSourcePayload", () => {
  /** 11 スロットの source 指定。slot 番目に [url]、末尾（10）に 1。 */
  const spec = (slot, url) => {
    const s = new Array(11).fill(null);
    s[slot] = [url];
    s[10] = 1;
    return s;
  };
  const build = (urls) => N.buildSourcePayload(urls);

  it("YouTube は 8 番目のスロット", () => { assert.deepEqual(build([WATCH]), [spec(7, WATCH)]); });
  it("youtu.be も YouTube として 8 番目のスロット", () => {
    assert.deepEqual(build(["https://youtu.be/dQw4w9WgXcQ"]), [spec(7, "https://youtu.be/dQw4w9WgXcQ")]);
  });
  it("Web サイトは 3 番目のスロット", () => { assert.deepEqual(build(["https://example.com/article"]), [spec(2, "https://example.com/article")]); });
  it("YouTube と Web が混じる（入力順を保つ）", () => {
    assert.deepEqual(build(["https://example.com/a", WATCH]), [spec(2, "https://example.com/a"), spec(7, WATCH)]);
  });
  it("重複 URL は 1 件に畳む", () => { assert.deepEqual(build(["https://a.test/x", "https://a.test/x"]), [spec(2, "https://a.test/x")]); });
  it("空文字と文字列でない値は捨てる", () => { assert.deepEqual(build(["", 5, null, "https://a.test/x"]), [spec(2, "https://a.test/x")]); });

  describe("空を返す", () => {
    it("空配列", () => { assert.deepEqual(build([]), []); });
    it("null", () => { assert.deepEqual(build(null), []); });
    it("配列でない値", () => { assert.deepEqual(build("https://a.test/x"), []); });
    it("空文字だけの配列", () => { assert.deepEqual(build([""]), []); });
  });
});

describe("NotebookLm.normalizeWatchUrl", () => {
  const normalize = (href) => N.normalizeWatchUrl(href);

  describe("watch URL に揃える", () => {
    it("相対 /watch?v=", () => { assert.equal(normalize("/watch?v=dQw4w9WgXcQ"), WATCH); });
    it("list と index を落とす", () => { assert.equal(normalize("/watch?v=dQw4w9WgXcQ&list=PLabc&index=3"), WATCH); });
    it("絶対 URL の watch", () => { assert.equal(normalize("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s"), WATCH); });
    it("m.youtube.com", () => { assert.equal(normalize("https://m.youtube.com/watch?v=dQw4w9WgXcQ"), WATCH); });
    it("music.youtube.com", () => { assert.equal(normalize("https://music.youtube.com/watch?v=dQw4w9WgXcQ"), WATCH); });
    it("大文字のホスト", () => { assert.equal(normalize("https://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ"), WATCH); });
    it("youtube.com（www なし）", () => { assert.equal(normalize("https://youtube.com/watch?v=dQw4w9WgXcQ"), WATCH); });
    it("youtu.be の短縮 URL", () => { assert.equal(normalize("https://youtu.be/dQw4w9WgXcQ?t=42"), WATCH); });
    it("youtu.be の末尾スラッシュ", () => { assert.equal(normalize("https://youtu.be/dQw4w9WgXcQ/"), WATCH); });
    it("shorts", () => { assert.equal(normalize("/shorts/dQw4w9WgXcQ"), WATCH); });
    it("live", () => { assert.equal(normalize("/live/dQw4w9WgXcQ"), WATCH); });
    it("embed", () => { assert.equal(normalize("/embed/dQw4w9WgXcQ"), WATCH); });
  });

  describe("null を返す", () => {
    it("任意ホストの v パラメータ", () => { assert.equal(normalize("https://evil.test/?v=dQw4w9WgXcQ"), null); });
    it("YouTube を名前の末尾に持つ別ドメイン", () => { assert.equal(normalize("https://notyoutube.com/watch?v=dQw4w9WgXcQ"), null); });
    it("YouTube を前置きに持つ別ドメイン", () => { assert.equal(normalize("https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ"), null); });
    it("watch 以外のパスの v パラメータ", () => { assert.equal(normalize("https://www.youtube.com/results?v=dQw4w9WgXcQ"), null); });
    it("動画 ID を含まない playlist", () => { assert.equal(normalize("/playlist?list=PLabc"), null); });
    it("v が無い watch", () => { assert.equal(normalize("/watch"), null); });
    it("v が 11 文字でない", () => { assert.equal(normalize("/watch?v=short"), null); });
    it("shorts の ID が 11 文字でない", () => { assert.equal(normalize("/shorts/short"), null); });
    it("youtu.be の ID が 11 文字でない", () => { assert.equal(normalize("https://youtu.be/short"), null); });
    it("youtu.be のルート", () => { assert.equal(normalize("https://youtu.be/"), null); });
    it("watch のサブパス", () => { assert.equal(normalize("/watch/dQw4w9WgXcQ"), null); });
    it("解釈できない URL", () => { assert.equal(normalize("http://["), null); });
    it("javascript: URL", () => { assert.equal(normalize("javascript:alert(1)"), null); });
    it("空文字", () => { assert.equal(normalize(""), null); });
    it("null", () => { assert.equal(normalize(null), null); });
    it("文字列でない値", () => { assert.equal(normalize(5), null); });
  });
});
