"use strict";
// popup の設定同期欄（src/popup/settings-sync.js）が storage 変更通知をどう扱うかを、偽の DOM と chrome で確かめる。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const G = require("./_load-actions");
const K = G.StorageKeys;
const source = fs.readFileSync(path.join(__dirname, "../src/popup/settings-sync.js"), "utf8");
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(setImmediate); };

const setup = async ({ stored = {}, importing = false } = {}) => {
  let failing = false;
  const log = { reloads: 0, reads: 0 };
  let listener;
  const elements = {
    settingsSyncToggle: { checked: false, disabled: false, addEventListener() {} },
    settingsSyncStatus: { textContent: "" },
    settingsSyncRetry: { hidden: true, addEventListener() {} },
  };
  const context = vm.createContext({
    StorageKeys: K, settingsImportInProgress: importing,
    document: { getElementById: (id) => elements[id] },
    location: { reload: () => { log.reloads++; } },
    chrome: {
      i18n: { getMessage: (key) => key },
      storage: {
        local: {
          get: async () => { log.reads++; if (failing) throw new Error("storage down"); return { ...stored }; },
          set: async () => {},
        },
        onChanged: { addListener: (fn) => { listener = fn; } },
      },
    },
  });
  vm.runInContext(source, context);
  await settle();
  log.reads = 0;
  return { log, elements, stored, context, failReads: () => { failing = true; }, emit: async (changes, area = "local") => { listener(changes, area); await settle(); } };
};

describe("the settings sync section on startup", () => {
  it("sync is off", async () => {
    const { elements } = await setup();

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncOff");
    assert.equal(elements.settingsSyncToggle.checked, false);
    assert.equal(elements.settingsSyncRetry.hidden, true);
  });

  it("sync is on and ready", async () => {
    const { elements } = await setup({ stored: { [K.SETTINGS_SYNC_ENABLED]: true, [K.SETTINGS_SYNC_STATUS]: "ready" } });

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncReady");
    assert.equal(elements.settingsSyncToggle.checked, true);
    assert.equal(elements.settingsSyncRetry.hidden, false);
  });

  it("sync is on but the status still says off", async () => {
    const { elements } = await setup({ stored: { [K.SETTINGS_SYNC_ENABLED]: true, [K.SETTINGS_SYNC_STATUS]: "off" } });

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncWorking");
  });

  it("sync is on and the last run failed", async () => {
    const { elements } = await setup({ stored: { [K.SETTINGS_SYNC_ENABLED]: true, [K.SETTINGS_SYNC_STATUS]: "error" } });

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncError");
  });
});

describe("a storage change notification", () => {
  it("from the sync area", async () => {
    const { log, emit } = await setup();

    await emit({ [K.SETTINGS_SYNC_APPLIED]: { newValue: "x" }, [K.SETTINGS_SYNC_ENABLED]: { newValue: true } }, "sync");

    assert.equal(log.reloads, 0);
    assert.equal(log.reads, 0);
  });

  it("an applied remote or imported generation reloads the popup", async () => {
    const { log, emit } = await setup();

    await emit({ [K.SETTINGS_SYNC_APPLIED]: { newValue: "remote" } });

    assert.equal(log.reloads, 1);
    assert.equal(log.reads, 0);
  });

  it("an applied generation during this popup's own import", async () => {
    const { log, emit } = await setup({ importing: true });

    await emit({ [K.SETTINGS_SYNC_APPLIED]: { newValue: "import:1" } });

    assert.equal(log.reloads, 0);
    assert.equal(log.reads, 0);
  });

  it("an applied generation together with the enabled flag reloads without a separate refresh", async () => {
    const { log, emit } = await setup();

    await emit({ [K.SETTINGS_SYNC_APPLIED]: { newValue: "remote" }, [K.SETTINGS_SYNC_ENABLED]: { newValue: true } });

    assert.equal(log.reloads, 1);
    assert.equal(log.reads, 0);
  });

  it("the enabled flag changes", async () => {
    const { log, elements, stored, emit } = await setup();
    stored[K.SETTINGS_SYNC_ENABLED] = true;
    stored[K.SETTINGS_SYNC_STATUS] = "ready";

    await emit({ [K.SETTINGS_SYNC_ENABLED]: { newValue: true } });

    assert.equal(log.reads, 1);
    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncReady");
    assert.equal(log.reloads, 0);
  });

  it("the status changes", async () => {
    const { log, elements, stored, emit } = await setup({ stored: { [K.SETTINGS_SYNC_ENABLED]: true } });
    stored[K.SETTINGS_SYNC_STATUS] = "error";

    await emit({ [K.SETTINGS_SYNC_STATUS]: { newValue: "error" } });

    assert.equal(log.reads, 1);
    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncError");
  });

  it("an unrelated key", async () => {
    const { log, emit } = await setup();

    await emit({ loupeSize: { newValue: 300 } });

    assert.equal(log.reads, 0);
    assert.equal(log.reloads, 0);
  });

  it("a refresh that cannot read storage shows the error text", async () => {
    const { elements, emit, failReads } = await setup({ stored: { [K.SETTINGS_SYNC_ENABLED]: true, [K.SETTINGS_SYNC_STATUS]: "ready" } });
    failReads();

    await emit({ [K.SETTINGS_SYNC_STATUS]: { newValue: "ready" } });

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncError");
  });
});
