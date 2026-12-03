"use strict";
// popup の設定同期欄（src/popup/settings-sync.js）が storage 変更通知をどう扱うかを、偽の DOM と chrome で確かめる。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const G = require("./_load-actions");
const K = G.StorageKeys;
const script = new vm.Script(fs.readFileSync(path.join(__dirname, "../src/popup/settings-sync.js"), "utf8"));
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(setImmediate); };

const setup = async ({ stored = {}, importing = false, readFails = false, localizer } = {}) => {
  let failing = readFails;
  let writeFailing = false;
  const log = { reloads: 0, reads: 0, writes: [] };
  const handlers = {};
  let listener;
  const on = (name) => (type, fn) => { handlers[`${name}:${type}`] = fn; };
  const elements = {
    settingsSyncToggle: { checked: false, disabled: false, addEventListener: on("toggle") },
    settingsSyncStatus: { textContent: "" },
    settingsSyncRetry: { hidden: true, addEventListener: on("retry") },
  };
  const context = vm.createContext({
    StorageKeys: K, settingsImportInProgress: importing,
    ...(localizer ? { Localizer: localizer } : {}),
    document: { getElementById: (id) => elements[id] },
    location: { reload: () => { log.reloads++; } },
    chrome: {
      i18n: { getMessage: (key) => key },
      storage: {
        local: {
          get: async () => { log.reads++; if (failing) throw new Error("storage down"); return { ...stored }; },
          set: async (record) => {
            log.writes.push(JSON.parse(JSON.stringify(record)));
            if (writeFailing) throw new Error("storage write down");
            Object.assign(stored, record);
          },
        },
        onChanged: { addListener: (fn) => { listener = fn; } },
      },
    },
  });
  script.runInContext(context);
  await settle();
  log.reads = 0;
  return { log, elements, stored, context, handlers, failReads: () => { failing = true; }, failWrites: () => { writeFailing = true; }, emit: async (changes, area = "local") => { listener(changes, area); await settle(); } };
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

describe("the status label on startup (more states)", () => {
  it("sync is on and still working", async () => {
    const { elements } = await setup({ stored: { [K.SETTINGS_SYNC_ENABLED]: true, [K.SETTINGS_SYNC_STATUS]: "working" } });

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncWorking");
  });

  it("sync is off but a status is stored", async () => {
    const { elements } = await setup({ stored: { [K.SETTINGS_SYNC_STATUS]: "ready" } });

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncOff");
    assert.equal(elements.settingsSyncRetry.hidden, true);
  });

  it("sync is on with a status this popup does not know", async () => {
    const { elements } = await setup({ stored: { [K.SETTINGS_SYNC_ENABLED]: true, [K.SETTINGS_SYNC_STATUS]: "paused" } });

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncWorking");
  });

  it("sync is on without any stored status", async () => {
    const { elements } = await setup({ stored: { [K.SETTINGS_SYNC_ENABLED]: true } });

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncWorking");
  });

  it("the first read fails", async () => {
    const { elements } = await setup({ readFails: true });

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncError");
  });
});

describe("waiting for the language on startup", () => {
  it("nothing is read before the language is ready", async () => {
    let ready;
    const { elements } = await setup({ localizer: { ready: new Promise((resolve) => { ready = resolve; }) }, stored: { [K.SETTINGS_SYNC_ENABLED]: true, [K.SETTINGS_SYNC_STATUS]: "ready" } });

    assert.equal(elements.settingsSyncStatus.textContent, "");
    ready();
    await settle();
    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncReady");
  });

  it("a language that fails to load still shows the status", async () => {
    const { elements } = await setup({ localizer: { ready: Promise.reject(new Error("no language")) }, stored: { [K.SETTINGS_SYNC_ENABLED]: true, [K.SETTINGS_SYNC_STATUS]: "ready" } });

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncReady");
  });
});

describe("the sync toggle", () => {
  it("turning it on stores the flag and shows the new status", async () => {
    const { log, elements, stored, handlers } = await setup();
    stored[K.SETTINGS_SYNC_STATUS] = "ready";
    elements.settingsSyncToggle.checked = true;

    await handlers["toggle:change"]();

    assert.deepEqual(log.writes, [{ [K.SETTINGS_SYNC_ENABLED]: true }]);
    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncReady");
    assert.equal(elements.settingsSyncToggle.checked, true);
    assert.equal(elements.settingsSyncToggle.disabled, false);
  });

  it("the write fails", async () => {
    const { log, elements, handlers, failWrites } = await setup();
    failWrites();
    elements.settingsSyncToggle.checked = true;

    await handlers["toggle:change"]();

    assert.equal(log.reads, 0);
    assert.equal(elements.settingsSyncToggle.checked, false);
    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncError");
    assert.equal(elements.settingsSyncToggle.disabled, false);
  });

  it("the write succeeds but the refresh cannot read storage", async () => {
    const { log, elements, handlers, failReads } = await setup();
    failReads();
    elements.settingsSyncToggle.checked = true;

    await handlers["toggle:change"]();

    assert.equal(log.writes.length, 1);
    assert.equal(elements.settingsSyncToggle.checked, false);
    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncError");
    assert.equal(elements.settingsSyncToggle.disabled, false);
  });

  it("turning it on and off in a row writes each value in order", async () => {
    const { log, elements, stored, handlers } = await setup();
    elements.settingsSyncToggle.checked = true;
    await handlers["toggle:change"]();
    elements.settingsSyncToggle.checked = false;

    await handlers["toggle:change"]();

    assert.deepEqual(log.writes, [{ [K.SETTINGS_SYNC_ENABLED]: true }, { [K.SETTINGS_SYNC_ENABLED]: false }]);
    assert.equal(stored[K.SETTINGS_SYNC_ENABLED], false);
    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncOff");
  });
});

describe("the retry button", () => {
  it("a click stores a retry request", async () => {
    const { log, handlers } = await setup();

    handlers["retry:click"]();
    await settle();

    assert.equal(log.writes.length, 1);
    assert.deepEqual(Object.keys(log.writes[0]), [K.SETTINGS_SYNC_RETRY]);
    assert.equal(Number.isFinite(log.writes[0][K.SETTINGS_SYNC_RETRY]), true);
  });

  it("the write fails", async () => {
    const { elements, handlers, failWrites } = await setup();
    failWrites();

    handlers["retry:click"]();
    await settle();

    assert.equal(elements.settingsSyncStatus.textContent, "settingsSyncError");
  });

  it("two clicks store two requests", async () => {
    const { log, handlers } = await setup();

    handlers["retry:click"]();
    handlers["retry:click"]();
    await settle();

    assert.equal(log.writes.length, 2);
  });
});
