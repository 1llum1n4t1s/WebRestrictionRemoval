"use strict";
// popup/settings-backup.js の取り込み確認（ファイル選択 → 要約の確認 → 取り込み / 取消）を、偽の要素と記録する依存で確かめる。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const G = require("./_load-actions");
require("../src/lib/settings-backup");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "src", "popup", "settings-backup.js"), "utf8");
const file = (settings) => JSON.stringify({ format: "vuora-settings", version: 1, settings });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const setup = ({ send = () => Promise.resolve({ ok: true }), getMessage = (key) => key } = {}) => {
  const handlers = {};
  const element = (id) => ({
    id, hidden: true, disabled: false, textContent: "", value: "", files: [], focused: 0,
    addEventListener: (type, fn) => { handlers[`${id}:${type}`] = fn; },
    focus() { this.focused += 1; }, click() {},
  });
  const els = Object.fromEntries(["settingsExport", "settingsImport", "settingsImportFile", "settingsBackupStatus",
    "settingsImportConfirm", "settingsImportConfirmText", "settingsImportConfirmBtn", "settingsImportCancel"].map((id) => [id, element(id)]));
  const sent = [];
  const stored = {};
  let reloads = 0;
  const context = vm.createContext({
    document: { getElementById: (id) => els[id] },
    sessionStorage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } },
    chrome: { i18n: { getMessage }, runtime: { sendMessage: (message) => { sent.push(message); return send(message); } } },
    location: { reload: () => { reloads += 1; } },
    Actions: G.Actions, SettingsBackup: globalThis.SettingsBackup,
  });
  vm.runInContext(SOURCE, context);
  const choose = async (body, size = body.length) => {
    els.settingsImportFile.files = [{ size, text: () => Promise.resolve(body) }];
    await handlers["settingsImportFile:change"]();
  };
  return { els, sent, choose, handlers, reloads: () => reloads, stored };
};

describe("the settings import confirmation", () => {
  const valid = file({ [G.StorageKeys.SEARCH_FIXER_FEATURES]: { connectionMonitor: true } });

  it("choosing a file only asks for confirmation", async () => {
    const s = setup();
    await s.choose(valid);
    assert.deepEqual([s.els.settingsImportConfirm.hidden, s.sent.length, s.els.settingsImportConfirmText.textContent.length > 0], [false, 0, true]);
  });

  it("the NG word count is shown with its own label", async () => {
    const s = setup({ getMessage: (key, subs) => (subs?.length ? `${key}(${[].concat(subs).join("|")})` : key) });
    await s.choose(file({ [G.StorageKeys.SEARCH_FIXER_NG_WORDS]: ["APEX", "VALORANT"] }));
    assert.equal(s.els.settingsImportConfirmText.textContent, "settingsImportConfirm(1|settingsBackupNgWords 2)");
  });

  it("cancel changes nothing", async () => {
    const s = setup();
    await s.choose(valid);
    s.handlers["settingsImportCancel:click"]();
    await s.handlers["settingsImportConfirmBtn:click"]();
    assert.deepEqual([s.els.settingsImportConfirm.hidden, s.sent.length, s.reloads()], [true, 0, 0]);
  });

  it("a double click on Import sends the message once", async () => {
    const s = setup();
    await s.choose(valid);
    const a = s.handlers["settingsImportConfirmBtn:click"]();
    const b = s.handlers["settingsImportConfirmBtn:click"]();
    await Promise.all([a, b]);
    assert.deepEqual([s.sent.length, s.sent[0].action, s.reloads()], [1, G.Actions.IMPORT_SETTINGS, 1]);
  });

  it("a failed import closes the confirmation and reports the error", async () => {
    const s = setup({ send: () => Promise.reject(new Error("down")) });
    await s.choose(valid);
    await s.handlers["settingsImportConfirmBtn:click"]();
    await flush();
    assert.deepEqual([s.els.settingsImportConfirm.hidden, s.els.settingsBackupStatus.textContent, s.reloads(), s.els.settingsImportConfirmBtn.disabled],
      [true, "settingsImportError", 0, false]);
  });

  it("each failure kind has its own message", async () => {
    const s = setup();
    const out = [];
    for (const [body, size] of [[valid, 6 * 1024 * 1024], ["{", undefined], [JSON.stringify({ format: "vuora-settings", version: 2, settings: {} }), undefined], ["[]", undefined]]) {
      await s.choose(body, size ?? body.length);
      out.push(s.els.settingsBackupStatus.textContent);
    }
    assert.deepEqual(out, ["settingsImportErrorSize", "settingsImportErrorJson", "settingsImportErrorVersion", "settingsImportError"]);
  });
});
