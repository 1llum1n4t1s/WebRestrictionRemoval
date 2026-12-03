"use strict";
// popup のメモ帳欄（src/popup/memo.js）が background の port とどう対話するかを、偽の DOM と chrome で確かめる。
// 押し下げ判定: memo.js は IIFE（直下 max 14）の中の関数群を DOM と port 越しにしか呼べないため、全テスト「残す（cccc基準で押し下げ不可）」。
// 省いた low 関数: showUsage 0・connect/send/request の分岐は結合テストが通る（書込み系ではない）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../src/popup/memo.js"), "utf8");
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(setImmediate); };

const makeElement = (extra = {}) => {
  const handlers = {};
  return {
    textContent: "", value: "", hidden: false, disabled: false, selectionStart: 0, selectionEnd: 0,
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
    fire: (type) => handlers[type]?.(),
    ...extra,
  };
};

const setup = async ({ cursor = null, connectFails = false, statusReply = { ok: false } } = {}) => {
  const ids = ["memoText", "memoUsage", "memoSaveState", "memoSyncState", "memoConflict", "memoConflictAppend", "memoConflictDiscard"];
  const el = Object.fromEntries(ids.map((id) => [id, makeElement()]));
  const log = { posted: [], connects: [], session: {} };
  if (cursor) log.session.vuoraMemoCursor = JSON.stringify(cursor);
  let onMessage;
  let onDisconnect;
  const makePort = () => ({
    onMessage: { addListener: (fn) => { onMessage = fn; } },
    onDisconnect: { addListener: (fn) => { onDisconnect = fn; } },
    postMessage: (message) => {
      if (connectFails) throw new Error("port closed");
      log.posted.push(message);
      if (message.type === "status") queueMicrotask(() => onMessage({ id: message.id, ...statusReply }));
    },
  });
  const context = vm.createContext({
    document: { getElementById: (id) => el[id] },
    window: { addEventListener() {} },
    sessionStorage: {
      getItem: (key) => log.session[key] ?? null,
      setItem: (key, value) => { log.session[key] = value; },
    },
    TextEncoder,
    chrome: {
      i18n: { getMessage: (key, subs) => (subs ? `${key}:${subs.join("/")}` : key) },
      runtime: { connect: (info) => { log.connects.push(info.name); return makePort(); } },
    },
  });
  vm.runInContext(source, context);
  await settle();
  const send = async (message) => { onMessage(message); await settle(); };
  return { el, log, send, disconnect: () => onDisconnect(), reply: (message) => onMessage(message) };
};

const state = (extra = {}) => ({ event: "state", text: "", bytes: 0, limit: 24576, sync: "off", conflict: false, ...extra });
const type = (el, value) => {
  el.memoText.value = value;
  el.memoText.fire("input");
};
const edits = (log) => log.posted.filter((m) => m.type === "edit");

describe("popup のメモ帳欄 (memo.js)", () => {
  describe("起動", () => {
    it("memo の port へ接続する", async () => {
      const { log } = await setup();
      assert.deepEqual(log.connects, ["vuora-memo"]);
    });

    it("接続したら現在の状態を status で尋ねる", async () => {
      const { log } = await setup();
      assert.equal(log.posted[0].type, "status");
    });

    it("status の応答が unreadable なら本文を空にして読み取り専用にする", async () => {
      const { el } = await setup({ statusReply: { ok: true, text: "secret", unreadable: true, sync: "off" } });
      assert.deepEqual([el.memoText.value, el.memoText.readOnly, el.memoSaveState.textContent], ["", true, "memoUnreadable"]);
    });

    it("status の応答が unreadable なら edit を送らない", async () => {
      const { log } = await setup({ statusReply: { ok: true, text: "secret", unreadable: true, sync: "off" } });
      assert.equal(edits(log).length, 0);
    });
  });

  describe("applyState（state イベント）", () => {
    it("本文を反映する", async () => {
      const { el, send } = await setup();
      await send(state({ text: "hello", bytes: 5 }));
      assert.equal(el.memoText.value, "hello");
    });

    it("使用量を bytes/limit で表示する", async () => {
      const { el, send } = await setup();
      await send(state({ text: "hello", bytes: 5 }));
      assert.equal(el.memoUsage.textContent, "memoUsage:5/24576");
    });

    it("保存状態を「保存済み」にする", async () => {
      const { el, send } = await setup();
      await send(state({ text: "hello", bytes: 5 }));
      assert.equal(el.memoSaveState.textContent, "memoSaved");
    });

    it("同期状態 ready を表示する", async () => {
      const { el, send } = await setup();
      await send(state({ sync: "ready" }));
      assert.equal(el.memoSyncState.textContent, "memoSyncReady");
    });

    it("未知の同期状態は off として表示する", async () => {
      const { el, send } = await setup();
      await send(state({ sync: "weird" }));
      assert.equal(el.memoSyncState.textContent, "memoSyncOff");
    });

    it("conflict が true なら競合帯を表示する", async () => {
      const { el, send } = await setup();
      await send(state({ conflict: true }));
      assert.equal(el.memoConflict.hidden, false);
    });

    it("conflict が false なら競合帯を隠す", async () => {
      const { el, send } = await setup();
      await send(state());
      assert.equal(el.memoConflict.hidden, true);
    });

    it("入力中の未保存の編集は、違う本文の state で上書きしない", async () => {
      const { el, send } = await setup();
      type(el, "typing");
      await send(state({ text: "old", bytes: 3 }));
      assert.equal(el.memoText.value, "typing");
    });

    it("入力中の本文と同じ本文の state が来たら、保存済みにする", async () => {
      const { el, send } = await setup();
      type(el, "typing");
      await send(state({ text: "typing", bytes: 6 }));
      assert.equal(el.memoSaveState.textContent, "memoSaved");
    });

    it("unreadable の state は本文を空にし、読み取り専用にする", async () => {
      const { el, send } = await setup();
      await send({ event: "state", text: "secret", unreadable: true, sync: "ready", conflict: false });
      assert.deepEqual([el.memoText.value, el.memoText.readOnly, el.memoSaveState.textContent, el.memoSyncState.textContent], ["", true, "memoUnreadable", "memoSyncReady"]);
    });

    it("unreadable の間は edit を送らない", async () => {
      const { log, send } = await setup();
      await send({ event: "state", text: "secret", unreadable: true, sync: "ready", conflict: false });
      assert.equal(edits(log).length, 0);
    });

    it("unreadable の間は saved が来ても表示を変えない", async () => {
      const { el, send } = await setup();
      await send({ event: "state", text: "secret", unreadable: true, sync: "ready", conflict: false });
      await send({ event: "saved" });
      assert.equal(el.memoSaveState.textContent, "memoUnreadable");
    });

    it("カーソル位置だけを復元し、本文の長さで切り詰める", async () => {
      const { el, send } = await setup({ cursor: [3, 99] });
      await send(state({ text: "abcde", bytes: 5 }));
      assert.deepEqual([el.memoText.selectionStart, el.memoText.selectionEnd], [3, 5]);
    });
  });

  describe("showConflict（競合帯の文言）", () => {
    const noteOf = (el) => {
      const note = makeElement();
      el.memoConflict.querySelector = (selector) => (selector === ".memo-note" ? note : null);
      return note;
    };

    it("origin が local ならこの PC の版を退避した文言", async () => {
      const { el, send } = await setup();
      const note = noteOf(el);
      await send(state({ conflict: true, conflictOrigin: "local" }));
      assert.equal(note.textContent, "memoConflictLocal");
    });

    it("origin が remote なら別 PC の版を退避した文言", async () => {
      const { el, send } = await setup();
      const note = noteOf(el);
      await send(state({ conflict: true, conflictOrigin: "remote" }));
      assert.equal(note.textContent, "memoConflict");
    });

    it("origin が mixed なら別 PC の版を退避した文言", async () => {
      const { el, send } = await setup();
      const note = noteOf(el);
      await send(state({ conflict: true, conflictOrigin: "mixed" }));
      assert.equal(note.textContent, "memoConflict");
    });

    it("origin が無ければ別 PC の版を退避した文言", async () => {
      const { el, send } = await setup();
      const note = noteOf(el);
      await send(state({ conflict: true }));
      assert.equal(note.textContent, "memoConflict");
    });
  });

  describe("入力（input）", () => {
    it("edit に本文を載せて送る", async () => {
      const { el, log } = await setup();
      type(el, "あい");
      assert.equal(edits(log).at(-1).text, "あい");
    });

    it("保存状態を「保存中」にする", async () => {
      const { el } = await setup();
      type(el, "あい");
      assert.equal(el.memoSaveState.textContent, "memoSaving");
    });

    it("使用量を UTF-8 のバイト数で表示する", async () => {
      const { el } = await setup();
      type(el, "あい");
      assert.equal(el.memoUsage.textContent, "memoUsage:6/24576");
    });

    it("改行と引用符は JSON のエスケープ分まで数える（4 文字で 6 バイト）", async () => {
      const { el, send } = await setup();
      await send(state({ limit: 5 }));
      type(el, 'a\n"b');
      assert.equal(el.memoUsage.textContent, "memoUsage:6/5");
    });

    it("上限を超えたら is-over を付ける", async () => {
      const { el, send } = await setup();
      const toggles = [];
      el.memoUsage.classList.toggle = (name, on) => toggles.push([name, on]);
      await send(state({ limit: 5 }));
      type(el, 'a\n"b');
      assert.deepEqual(toggles.at(-1), ["is-over", true]);
    });

    it("seq を編集ごとに 1 ずつ増やして送る", async () => {
      const { el, log } = await setup();
      type(el, "a");
      type(el, "ab");
      assert.deepEqual(edits(log).map((m) => m.seq), [1, 2]);
    });

    it("port に送れないときは保存エラーを表示する（依存の失敗）", async () => {
      const { el } = await setup({ connectFails: true });
      type(el, "x");
      assert.equal(el.memoSaveState.textContent, "memoSaveError");
    });

    it("keyup でカーソル位置だけを sessionStorage に保存する", async () => {
      const { el, log } = await setup();
      el.memoText.value = "secret";
      el.memoText.selectionStart = 2;
      el.memoText.selectionEnd = 4;
      el.memoText.fire("keyup");
      assert.equal(log.session.vuoraMemoCursor, "[2,4]");
    });

    it("sessionStorage に本文を保存しない", async () => {
      const { el, log } = await setup();
      el.memoText.value = "secret";
      el.memoText.fire("keyup");
      assert.equal(JSON.stringify(log.session).includes("secret"), false);
    });
  });

  describe("saved イベント", () => {
    it("最後に送った seq の通知で保存済みにする", async () => {
      const { el, send } = await setup();
      type(el, "typing");
      await send({ event: "saved", seq: 1 });
      assert.equal(el.memoSaveState.textContent, "memoSaved");
    });

    it("最後の seq の通知を受けると、以降の他端末の本文を受け入れる", async () => {
      const { el, send } = await setup();
      type(el, "typing");
      await send({ event: "saved", seq: 1 });
      await send(state({ text: "from another device", bytes: 19 }));
      assert.equal(el.memoText.value, "from another device");
    });

    it("通知を受ける前は、他端末の本文で入力中の本文を上書きしない", async () => {
      const { el, send } = await setup();
      type(el, "typing");
      await send(state({ text: "other", bytes: 5 }));
      assert.equal(el.memoText.value, "typing");
    });

    it("古い seq の通知では保存中のままにする", async () => {
      const { el, send } = await setup();
      type(el, "a");
      type(el, "ab");
      await send({ event: "saved", seq: 1 });
      assert.equal(el.memoSaveState.textContent, "memoSaving");
    });

    it("古い seq の通知の後も、未保存の編集を他端末の本文から守る", async () => {
      const { el, send } = await setup();
      type(el, "a");
      type(el, "ab");
      await send({ event: "saved", seq: 1 });
      await send(state({ text: "other", bytes: 5 }));
      assert.equal(el.memoText.value, "ab");
    });

    it("最後の seq の通知で保存済みに戻る（古い通知の後）", async () => {
      const { el, send } = await setup();
      type(el, "a");
      type(el, "ab");
      await send({ event: "saved", seq: 1 });
      await send({ event: "saved", seq: 2 });
      assert.equal(el.memoSaveState.textContent, "memoSaved");
    });
  });

  describe("saveError イベント", () => {
    it("tooLarge は容量超過の文言を表示する", async () => {
      const { el, send } = await setup();
      await send({ event: "saveError", reason: "tooLarge" });
      assert.equal(el.memoSaveState.textContent, "memoTooLarge");
    });

    it("io は保存エラーの文言を表示する", async () => {
      const { el, send } = await setup();
      await send({ event: "saveError", reason: "io" });
      assert.equal(el.memoSaveState.textContent, "memoSaveError");
    });
  });

  describe("baseId の引き継ぎ", () => {
    it("最後に採用した state の baseId を edit に載せる", async () => {
      const { el, log, send } = await setup();
      await send(state({ text: "one", bytes: 3, baseId: "b1" }));
      type(el, "typing");
      assert.equal(edits(log).at(-1).baseId, "b1");
    });

    it("採用しなかった state の baseId は edit に載せない", async () => {
      const { el, log, send } = await setup();
      await send(state({ text: "one", bytes: 3, baseId: "b1" }));
      type(el, "typing");
      await send(state({ text: "other", bytes: 5, baseId: "b2" }));
      type(el, "typing more");
      assert.equal(edits(log).at(-1).baseId, "b1");
    });

    it("本文を採用した state の baseId は次の edit に載せる", async () => {
      const { el, log, send } = await setup();
      type(el, "typing");
      await send({ event: "saved", seq: 1 });
      await send(state({ text: "adopted", bytes: 7, baseId: "b3" }));
      type(el, "adopted!");
      assert.equal(edits(log).at(-1).baseId, "b3");
    });

    it("最後の seq に一致する saved の baseId を取り込む", async () => {
      const { el, log, send } = await setup();
      await send(state({ text: "one", bytes: 3, baseId: "b1" }));
      type(el, "a");
      await send({ event: "saved", seq: 1, baseId: "mine" });
      type(el, "ab");
      assert.equal(edits(log).at(-1).baseId, "mine");
    });

    it("古い seq の saved の baseId は取り込まない", async () => {
      const { el, log, send } = await setup();
      await send(state({ text: "one", bytes: 3, baseId: "b1" }));
      type(el, "a");
      type(el, "ab");
      await send({ event: "saved", seq: 1, baseId: "stale" });
      type(el, "abc");
      assert.equal(edits(log).at(-1).baseId, "b1");
    });
  });

  describe("resolveConflict（競合帯のボタン）", () => {
    it("append を要求 ID つきで送る", async () => {
      const { el, log } = await setup();
      el.memoConflictAppend.fire("click");
      const { type: kind, action } = log.posted.at(-1);
      assert.deepEqual([kind, action], ["resolveConflict", "append"]);
    });

    it("応答を待つ間はボタンを無効にする", async () => {
      const { el } = await setup();
      el.memoConflictAppend.fire("click");
      assert.equal(el.memoConflictAppend.disabled, true);
    });

    it("成功したら競合帯を隠してボタンを戻す", async () => {
      const { el, log, reply } = await setup();
      el.memoConflict.hidden = false;
      el.memoConflictAppend.fire("click");
      reply({ id: log.posted.at(-1).id, ok: true });
      await settle();
      assert.deepEqual([el.memoConflict.hidden, el.memoConflictAppend.disabled], [true, false]);
    });

    it("discard を送る", async () => {
      const { el, log } = await setup();
      el.memoConflictDiscard.fire("click");
      assert.equal(log.posted.at(-1).action, "discard");
    });

    it("失敗の応答では競合帯を残し、保存エラーを表示する（依存の失敗）", async () => {
      const { el, log, reply } = await setup();
      el.memoConflict.hidden = false;
      el.memoConflictDiscard.fire("click");
      reply({ id: log.posted.at(-1).id, ok: false });
      await settle();
      assert.deepEqual([el.memoConflict.hidden, el.memoSaveState.textContent], [false, "memoSaveError"]);
    });

    it("切断で待っていた要求は失敗し、競合帯を残す", async () => {
      const { el, disconnect } = await setup();
      el.memoConflict.hidden = false;
      el.memoConflictAppend.fire("click");
      disconnect();
      await settle();
      assert.equal(el.memoConflict.hidden, false);
    });

    it("切断後の次の操作で接続し直す（繰り返し）", async () => {
      const { el, log, disconnect } = await setup();
      el.memoConflictAppend.fire("click");
      disconnect();
      await settle();
      el.memoConflictAppend.fire("click");
      assert.equal(log.connects.length, 2);
    });
  });
});
