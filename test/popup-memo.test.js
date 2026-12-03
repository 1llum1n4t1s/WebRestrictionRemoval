"use strict";
// popup のメモ帳欄（src/popup/memo.js）が background の port とどう対話するかを、偽の DOM と chrome で確かめる。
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

describe("the memo section", () => {
  it("connects to the memo port and asks for the current state", async () => {
    const { log } = await setup();

    assert.deepEqual(log.connects, ["vuora-memo"]);
    assert.equal(log.posted[0].type, "status");
  });

  it("applies a state event to the text, usage, sync status and conflict band", async () => {
    const { el, send } = await setup();

    await send({ event: "state", text: "hello", bytes: 5, limit: 24576, sync: "ready", conflict: true });

    assert.equal(el.memoText.value, "hello");
    assert.equal(el.memoUsage.textContent, "memoUsage:5/24576");
    assert.equal(el.memoSaveState.textContent, "memoSaved");
    assert.equal(el.memoSyncState.textContent, "memoSyncReady");
    assert.equal(el.memoConflict.hidden, false);
  });

  it("words the conflict band by where the kept-aside version came from", async () => {
    const { el, send } = await setup();
    const note = makeElement();
    el.memoConflict.querySelector = (selector) => (selector === ".memo-note" ? note : null);

    await send({ event: "state", text: "a", bytes: 1, limit: 24576, sync: "ready", conflict: true, conflictOrigin: "local" });
    assert.equal(note.textContent, "memoConflictLocal");

    await send({ event: "state", text: "a", bytes: 1, limit: 24576, sync: "ready", conflict: true, conflictOrigin: "remote" });
    assert.equal(note.textContent, "memoConflict");

    await send({ event: "state", text: "a", bytes: 1, limit: 24576, sync: "ready", conflict: true, conflictOrigin: "local" });
    await send({ event: "state", text: "a", bytes: 1, limit: 24576, sync: "ready", conflict: true, conflictOrigin: "mixed" });
    assert.equal(note.textContent, "memoConflict");

    await send({ event: "state", text: "a", bytes: 1, limit: 24576, sync: "ready", conflict: true });
    assert.equal(note.textContent, "memoConflict");
  });

  it("treats an unknown sync status as off and hides the conflict band", async () => {
    const { el, send } = await setup();

    await send({ event: "state", text: "", bytes: 0, limit: 24576, sync: "weird", conflict: false });

    assert.equal(el.memoSyncState.textContent, "memoSyncOff");
    assert.equal(el.memoConflict.hidden, true);
  });

  it("sends an edit and measures the usage in UTF-8 bytes", async () => {
    const { el, log } = await setup();
    el.memoText.value = "あい";

    el.memoText.fire("input");

    assert.equal(log.posted.at(-1).type, "edit");
    assert.equal(log.posted.at(-1).text, "あい");
    assert.equal(el.memoSaveState.textContent, "memoSaving");
    assert.equal(el.memoUsage.textContent, "memoUsage:6/24576");
  });

  it("does not overwrite an unsaved edit with a different incoming text", async () => {
    const { el, send } = await setup();
    el.memoText.value = "typing";
    el.memoText.fire("input");

    await send({ event: "state", text: "old", bytes: 3, limit: 24576, sync: "off", conflict: false });
    assert.equal(el.memoText.value, "typing");

    await send({ event: "state", text: "typing", bytes: 6, limit: 24576, sync: "off", conflict: false });
    assert.equal(el.memoSaveState.textContent, "memoSaved");
  });

  it("a saved event marks the text saved, clears edited and lets later states through", async () => {
    const { el, send } = await setup();
    el.memoText.value = "typing";
    el.memoText.fire("input");
    assert.equal(el.memoSaveState.textContent, "memoSaving");
    await send({ event: "state", text: "other", bytes: 5, limit: 24576, sync: "off", conflict: false });
    assert.equal(el.memoText.value, "typing");

    await send({ event: "saved", seq: 1 });
    assert.equal(el.memoSaveState.textContent, "memoSaved");
    await send({ event: "state", text: "from another device", bytes: 19, limit: 24576, sync: "off", conflict: false });

    assert.equal(el.memoText.value, "from another device");
    assert.equal(el.memoUsage.textContent, "memoUsage:19/24576");
  });

  it("sends an increasing seq with each edit", async () => {
    const { el, log } = await setup();
    el.memoText.value = "a";
    el.memoText.fire("input");
    el.memoText.value = "ab";
    el.memoText.fire("input");

    const edits = log.posted.filter((m) => m.type === "edit");
    assert.deepEqual(edits.map((m) => m.seq), [1, 2]);
  });

  it("ignores a saved event for an older seq and keeps the unsaved edit protected", async () => {
    const { el, send } = await setup();
    el.memoText.value = "a";
    el.memoText.fire("input");
    el.memoText.value = "ab";
    el.memoText.fire("input");

    await send({ event: "saved", seq: 1 });
    assert.equal(el.memoSaveState.textContent, "memoSaving");
    await send({ event: "state", text: "other", bytes: 5, limit: 24576, sync: "off", conflict: false });
    assert.equal(el.memoText.value, "ab");

    await send({ event: "saved", seq: 2 });
    assert.equal(el.memoSaveState.textContent, "memoSaved");
  });

  it("sends the baseId of the last adopted state, not of a state it did not adopt", async () => {
    const { el, log, send } = await setup();
    await send({ event: "state", text: "one", bytes: 3, limit: 24576, sync: "off", conflict: false, baseId: "b1" });
    el.memoText.value = "typing";
    el.memoText.fire("input");
    assert.equal(log.posted.at(-1).baseId, "b1");

    await send({ event: "state", text: "other", bytes: 5, limit: 24576, sync: "off", conflict: false, baseId: "b2" });
    el.memoText.value = "typing more";
    el.memoText.fire("input");
    assert.equal(log.posted.at(-1).baseId, "b1");

    await send({ event: "saved", seq: 2 });
    await send({ event: "state", text: "adopted", bytes: 7, limit: 24576, sync: "off", conflict: false, baseId: "b3" });
    el.memoText.value = "adopted!";
    el.memoText.fire("input");
    assert.equal(log.posted.at(-1).baseId, "b3");
  });

  it("takes the baseId from a matching saved event and ignores that of a stale one", async () => {
    const { el, log, send } = await setup();
    await send({ event: "state", text: "one", bytes: 3, limit: 24576, sync: "off", conflict: false, baseId: "b1" });
    el.memoText.value = "a";
    el.memoText.fire("input");
    el.memoText.value = "ab";
    el.memoText.fire("input");

    await send({ event: "saved", seq: 1, baseId: "stale" });
    el.memoText.value = "abc";
    el.memoText.fire("input");
    assert.equal(log.posted.at(-1).baseId, "b1");

    await send({ event: "saved", seq: 3, baseId: "mine" });
    el.memoText.value = "abcd";
    el.memoText.fire("input");
    assert.equal(log.posted.at(-1).baseId, "mine");
  });

  it("measures the usage like the background: JSON.stringify length minus the quotes, flagging overflow", async () => {
    const { el, send } = await setup();
    const toggles = [];
    el.memoUsage.classList.toggle = (name, on) => toggles.push([name, on]);
    await send({ event: "state", text: "", bytes: 0, limit: 5, sync: "off", conflict: false });
    el.memoText.value = 'a\n"b';

    el.memoText.fire("input");

    // 改行と引用符は JSON で 2 バイトになるため 4 文字でも 6 バイト。
    assert.equal(el.memoUsage.textContent, "memoUsage:6/5");
    assert.deepEqual(toggles.at(-1), ["is-over", true]);
  });

  it("an unreadable state event empties the text, makes it read-only and sends no edit", async () => {
    const { el, log, send } = await setup();

    await send({ event: "state", text: "secret", unreadable: true, sync: "ready", conflict: false });

    assert.equal(el.memoText.value, "");
    assert.equal(el.memoText.readOnly, true);
    assert.equal(el.memoSaveState.textContent, "memoUnreadable");
    assert.equal(el.memoSyncState.textContent, "memoSyncReady");
    assert.equal(log.posted.some((m) => m.type === "edit"), false);

    await send({ event: "saved" });
    assert.equal(el.memoSaveState.textContent, "memoUnreadable");
  });

  it("an unreadable status response also leaves the text empty and read-only", async () => {
    const { el, log } = await setup({ statusReply: { ok: true, text: "secret", unreadable: true, sync: "off" } });

    assert.equal(el.memoText.value, "");
    assert.equal(el.memoText.readOnly, true);
    assert.equal(el.memoSaveState.textContent, "memoUnreadable");
    assert.equal(log.posted.some((m) => m.type === "edit"), false);
  });

  it("shows the save error reason", async () => {
    const { el, send } = await setup();

    await send({ event: "saveError", reason: "tooLarge" });
    assert.equal(el.memoSaveState.textContent, "memoTooLarge");

    await send({ event: "saveError", reason: "io" });
    assert.equal(el.memoSaveState.textContent, "memoSaveError");
  });

  it("restores only the cursor position, clamped to the text length", async () => {
    const { el, send } = await setup({ cursor: [3, 99] });

    await send({ event: "state", text: "abcde", bytes: 5, limit: 24576, sync: "off", conflict: false });

    assert.equal(el.memoText.selectionStart, 3);
    assert.equal(el.memoText.selectionEnd, 5);
  });

  it("stores the cursor position in sessionStorage and never the text", async () => {
    const { el, log } = await setup();
    el.memoText.value = "secret";
    el.memoText.selectionStart = 2;
    el.memoText.selectionEnd = 4;

    el.memoText.fire("keyup");

    assert.equal(log.session.vuoraMemoCursor, "[2,4]");
    assert.equal(JSON.stringify(log.session).includes("secret"), false);
  });

  it("shows a save error when the port cannot be used", async () => {
    const { el } = await setup({ connectFails: true });
    el.memoText.value = "x";

    el.memoText.fire("input");

    assert.equal(el.memoSaveState.textContent, "memoSaveError");
  });
});

describe("the conflict band", () => {
  it("sends the chosen action with a request id and hides on success", async () => {
    const { el, log, reply } = await setup();
    el.memoConflict.hidden = false;

    el.memoConflictAppend.fire("click");
    const request = log.posted.at(-1);
    assert.equal(request.type, "resolveConflict");
    assert.equal(request.action, "append");
    assert.equal(el.memoConflictAppend.disabled, true);
    reply({ id: request.id, ok: true });
    await settle();

    assert.equal(el.memoConflict.hidden, true);
    assert.equal(el.memoConflictAppend.disabled, false);
  });

  it("sends discard, and a failed response keeps the band and shows the error", async () => {
    const { el, log, reply } = await setup();
    el.memoConflict.hidden = false;

    el.memoConflictDiscard.fire("click");
    const request = log.posted.at(-1);
    assert.equal(request.action, "discard");
    reply({ id: request.id, ok: false });
    await settle();

    assert.equal(el.memoConflict.hidden, false);
    assert.equal(el.memoSaveState.textContent, "memoSaveError");
  });

  it("a disconnect fails the pending request and the next action reconnects", async () => {
    const { el, log, disconnect } = await setup();
    el.memoConflict.hidden = false;

    el.memoConflictAppend.fire("click");
    disconnect();
    await settle();
    assert.equal(el.memoConflict.hidden, false);

    el.memoConflictAppend.fire("click");
    assert.equal(log.connects.length, 2);
  });
});
