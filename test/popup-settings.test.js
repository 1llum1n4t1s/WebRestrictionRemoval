"use strict";
// popup.js の設定保存（apply）・失敗時の復元・UI の巻き戻し・i18n ラッパーを、偽の chrome と要素で確かめる。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");
const { loadPopupFunctions } = require("./_popup-source");
const K = G.StorageKeys;
const copy = (value) => JSON.parse(JSON.stringify(value));
const deferred = () => {
  const d = {};
  d.promise = new Promise((resolve, reject) => { d.resolve = resolve; d.reject = reject; });
  return d;
};

describe("i18n", () => {
  const load = (chrome) => loadPopupFunctions(["i18n"], chrome === undefined ? {} : { chrome });

  it("an empty key", () => {
    const context = load({ i18n: { getMessage: () => "never" } });
    assert.equal(context.i18n(""), "");
  });

  it("no chrome global", () => {
    assert.equal(load().i18n("appName"), "");
  });

  it("chrome without i18n", () => {
    assert.equal(load({}).i18n("appName"), "");
  });

  it("chrome.i18n without getMessage", () => {
    assert.equal(load({ i18n: {} }).i18n("appName"), "");
  });

  it("a key without substitutions", () => {
    const calls = [];
    const context = load({ i18n: { getMessage: (...args) => { calls.push(args); return "Vuora"; } } });
    assert.equal(context.i18n("appName"), "Vuora");
    assert.deepEqual(calls, [["appName"]]);
  });

  it("a key with substitutions", () => {
    const calls = [];
    const context = load({ i18n: { getMessage: (...args) => { calls.push(args); return "HEX #fff"; } } });
    assert.equal(context.i18n("pickerCopyOk", "HEX", "#fff"), "HEX #fff");
    assert.deepEqual(copy(calls), [["pickerCopyOk", ["HEX", "#fff"]]]);
  });

  it("a key missing from messages.json", () => {
    const context = load({ i18n: { getMessage: () => "" } });
    assert.equal(context.i18n("missing"), "");
  });

  it("a key whose lookup returns undefined", () => {
    const context = load({ i18n: { getMessage: () => undefined } });
    assert.equal(context.i18n("missing", "x"), "");
  });
});

describe("apply", () => {
  const setup = ({ send = async () => ({ ok: true }), get = async () => ({}), stored = {} } = {}) => {
    const log = { messages: [], statuses: [], restored: [], reads: [] };
    const context = loadPopupFunctions(["apply", "restoreFailedSettings", "i18n"], {
      StorageKeys: K, Actions: G.Actions, stored, applySeq: 0, applyErrorSeq: 0,
      settingOperations: new Map(), settingNotifications: new Map(), pendingSettingsOperations: new Set(),
      chrome: {
        i18n: { getMessage: (key) => key },
        runtime: { sendMessage: async (message) => { log.messages.push(copy(message)); return send(message, log.messages.length); } },
        storage: { local: { get: async (keys) => { log.reads.push(keys); return get(keys, log.reads.length); } } },
      },
      restoreSettingUi: (...args) => log.restored.push(args),
      buildOkMessage: () => "ok-message",
      showStatus: (...args) => log.statuses.push(args),
    });
    return { context, log };
  };

  describe("a successful save", () => {
    it("a single setting with the generation read at open time", async () => {
      const { context, log } = setup({ stored: { [K.SETTINGS_SYNC_APPLIED]: "opened-at" } });

      const result = await context.apply({ videoGammaEnabled: true });

      assert.equal(result, true);
      assert.deepEqual(log.messages, [{ action: G.Actions.APPLY_SETTINGS, data: { videoGammaEnabled: true }, syncGeneration: "opened-at" }]);
      assert.deepEqual(log.statuses, [["ok-message", "ok"]]);
      assert.equal(context.pendingSettingsOperations.size, 0);
    });

    it("storage without a sync generation", async () => {
      const { context, log } = setup();

      await context.apply({ videoGammaEnabled: true });

      assert.equal(log.messages[0].syncGeneration, null);
    });

    it("a nested patch tracks each child field", async () => {
      const { context } = setup();

      await context.apply({ searchFixerFeatures: { hideComments: true, homeGrid: false }, videoGammaValue: 1.2 });

      assert.deepEqual([...context.settingOperations.keys()],
        ['["searchFixerFeatures","hideComments"]', '["searchFixerFeatures","homeGrid"]', '["videoGammaValue",null]']);
    });

    it("an array value is a single field", async () => {
      const { context } = setup();

      await context.apply({ searchFixerBlockedChannels: [{ key: "@a", name: "A" }] });

      assert.deepEqual([...context.settingOperations.keys()], ['["searchFixerBlockedChannels",null]']);
    });
  });

  describe("overlapping saves", () => {
    it("a newer save of the same field makes the older one report not current", async () => {
      const first = deferred();
      const { context, log } = setup({ send: (message, n) => (n === 1 ? first.promise : { ok: true }) });
      const older = context.apply({ videoGammaEnabled: true });
      const newer = context.apply({ videoGammaEnabled: false });

      assert.equal(await newer, true);
      first.resolve({ ok: true });

      assert.equal(await older, false);
      assert.deepEqual(log.statuses, [["ok-message", "ok"]]);
    });

    it("an older save of a different field stays current but shows no status", async () => {
      const first = deferred();
      const { context, log } = setup({ send: (message, n) => (n === 1 ? first.promise : { ok: true }) });
      const older = context.apply({ videoGammaEnabled: true });
      await context.apply({ loupeEnabled: true });
      log.statuses.length = 0;
      first.resolve({ ok: true });

      assert.equal(await older, true);
      assert.deepEqual(log.statuses, []);
    });

    it("an earlier failure keeps the error and suppresses the later success message", async () => {
      const first = deferred();
      const second = deferred();
      const { context, log } = setup({
        send: (message, n) => (n === 1 ? first.promise : second.promise),
        get: async () => ({ videoGammaEnabled: false }),
      });
      const failing = context.apply({ videoGammaEnabled: true });
      const succeeding = context.apply({ loupeEnabled: true });
      first.resolve({ ok: false });
      await failing;

      second.resolve({ ok: true });
      await succeeding;

      assert.deepEqual(log.statuses, [["applyError", "error"]]);
      assert.equal(context.applyErrorSeq, 2);
    });
  });

  describe("a failed save", () => {
    it("background answers not ok", async () => {
      const { context, log } = setup({ send: async () => ({ ok: false }), get: async () => ({ loupeEnabled: false }) });

      const result = await context.apply({ loupeEnabled: true });

      assert.equal(result, false);
      assert.deepEqual(log.restored, [["loupeEnabled", false, null]]);
      assert.deepEqual(log.statuses, [["applyError", "error"]]);
      assert.equal(context.applyErrorSeq, 1);
      assert.equal(context.pendingSettingsOperations.size, 0);
    });

    it("the message cannot be delivered", async () => {
      const { context, log } = setup({ send: async () => { throw new Error("no receiver"); }, get: async () => ({ loupeEnabled: false }) });

      const result = await context.apply({ loupeEnabled: true });

      assert.equal(result, false);
      assert.deepEqual(log.restored, [["loupeEnabled", false, null]]);
      assert.deepEqual(log.statuses, [["applyError", "error"]]);
    });

    it("background gives no answer at all", async () => {
      const { context, log } = setup({ send: async () => undefined, get: async () => ({ loupeEnabled: false }) });

      const result = await context.apply({ loupeEnabled: true });

      assert.equal(result, false);
      assert.deepEqual(log.restored, [["loupeEnabled", false, null]]);
      assert.deepEqual(log.statuses, [["applyError", "error"]]);
    });

    it("a not-ok answer for an operation replaced by a newer one is silent", async () => {
      const first = deferred();
      const { context, log } = setup({ send: (message, n) => (n === 1 ? first.promise : { ok: true }) });
      const older = context.apply({ loupeEnabled: true });
      await context.apply({ loupeEnabled: false });
      log.statuses.length = 0;
      first.resolve({ ok: false });

      assert.equal(await older, false);
      assert.deepEqual(log.restored, []);
      assert.deepEqual(log.statuses, []);
      assert.equal(context.applyErrorSeq, 0);
    });

    it("a failure of an operation replaced by a newer one is silent", async () => {
      const first = deferred();
      const { context, log } = setup({ send: (message, n) => (n === 1 ? first.promise : { ok: true }) });
      const older = context.apply({ loupeEnabled: true });
      await context.apply({ loupeEnabled: false });
      log.statuses.length = 0;
      first.reject(new Error("old transport failure"));

      assert.equal(await older, false);
      assert.deepEqual(log.restored, []);
      assert.deepEqual(log.statuses, []);
    });
  });
});

describe("restoreFailedSettings", () => {
  const setup = ({ get = async () => ({}) } = {}) => {
    const restored = [];
    const reads = [];
    const context = loadPopupFunctions(["restoreFailedSettings"], {
      settingOperations: new Map(), settingNotifications: new Map(),
      chrome: { storage: { local: { get: async (keys) => { reads.push(copy(keys)); return get(keys); } } } },
      restoreSettingUi: (...args) => restored.push(args),
    });
    return { context, restored, reads };
  };
  const mark = (context, field, seq) => context.settingOperations.set(JSON.stringify(field), seq);

  it("no field belongs to this operation any more", async () => {
    const { context, restored, reads } = setup();
    mark(context, ["loupeEnabled", null], 2);

    assert.equal(await context.restoreFailedSettings([["loupeEnabled", null]], 1), false);
    assert.deepEqual(reads, []);
    assert.deepEqual(restored, []);
  });

  it("a stored value for a current field", async () => {
    const { context, restored } = setup({ get: async () => ({ loupeEnabled: false }) });
    mark(context, ["loupeEnabled", null], 1);

    assert.equal(await context.restoreFailedSettings([["loupeEnabled", null]], 1), true);
    assert.deepEqual(restored, [["loupeEnabled", false, null]]);
  });

  it("a key that was never stored", async () => {
    const { context, restored } = setup({ get: async () => ({}) });
    mark(context, ["loupeEnabled", null], 1);

    await context.restoreFailedSettings([["loupeEnabled", null]], 1);

    assert.deepEqual(restored, [["loupeEnabled", undefined, null]]);
  });

  it("two children of one key read the key once", async () => {
    const { context, restored, reads } = setup({ get: async () => ({ searchFixerFeatures: { hideComments: false, homeGrid: true } }) });
    mark(context, ["searchFixerFeatures", "hideComments"], 1);
    mark(context, ["searchFixerFeatures", "homeGrid"], 1);

    await context.restoreFailedSettings([["searchFixerFeatures", "hideComments"], ["searchFixerFeatures", "homeGrid"]], 1);

    assert.deepEqual(reads, [["searchFixerFeatures"]]);
    assert.equal(restored.length, 2);
  });

  it("a field replaced by a newer operation while reading is not restored", async () => {
    const { context, restored } = setup({
      get: async () => ({ loupeEnabled: false, videoGammaEnabled: false }),
    });
    mark(context, ["loupeEnabled", null], 1);
    mark(context, ["videoGammaEnabled", null], 1);
    const pending = context.restoreFailedSettings([["loupeEnabled", null], ["videoGammaEnabled", null]], 1);
    mark(context, ["videoGammaEnabled", null], 2);

    assert.equal(await pending, true);
    assert.deepEqual(restored, [["loupeEnabled", false, null]]);
  });

  it("a notification that arrived during the read wins over the read value", async () => {
    const { context, restored } = setup({
      get: async () => {
        context.settingNotifications.set("loupeEnabled", { newValue: true });
        return { loupeEnabled: false };
      },
    });
    mark(context, ["loupeEnabled", null], 1);

    await context.restoreFailedSettings([["loupeEnabled", null]], 1);

    assert.deepEqual(restored, [["loupeEnabled", true, null]]);
  });

  it("a notification from before the read does not override the read value", async () => {
    const { context, restored } = setup({ get: async () => ({ loupeEnabled: false }) });
    context.settingNotifications.set("loupeEnabled", { newValue: true });
    mark(context, ["loupeEnabled", null], 1);

    await context.restoreFailedSettings([["loupeEnabled", null]], 1);

    assert.deepEqual(restored, [["loupeEnabled", false, null]]);
  });

  it("the read fails while the operation is current", async () => {
    const { context, restored } = setup({ get: async () => { throw new Error("storage down"); } });
    mark(context, ["loupeEnabled", null], 1);

    assert.equal(await context.restoreFailedSettings([["loupeEnabled", null]], 1), true);
    assert.deepEqual(restored, []);
  });

  it("the read fails after a newer operation took over", async () => {
    const { context } = setup({
      get: async () => { mark(context, ["loupeEnabled", null], 2); throw new Error("storage down"); },
    });
    mark(context, ["loupeEnabled", null], 1);

    assert.equal(await context.restoreFailedSettings([["loupeEnabled", null]], 1), false);
  });
});

describe("restoreSettingUi", () => {
  const MASTERS = [
    ["searchFixerEnabled", "$searchFixerToggle"], ["amazonDeliveryTotalEnabled", "$amazonDeliveryToggle"],
    ["amazonRankingJumpEnabled", "$amazonRankingJumpToggle"], ["amazonMerchantInfoEnabled", "$amazonMerchantInfoToggle"],
    ["instagramCleanerEnabled", "$instagramCleanerToggle"], ["tiktokCleanerEnabled", "$tiktokCleanerToggle"],
    ["xCleanerEnabled", "$xCleanerToggle"], ["videoGammaEnabled", "$videoGammaToggle"],
    ["videoFillEnabled", "$videoFillToggle"], ["videoCropEnabled", "$videoCropToggle"], ["videoToolsEnabled", "$videoToolsToggle"], ["loupeEnabled", "$loupeToggle"],
  ];
  const FEATURE_KEYS = [
    ["searchFixerFeatures", "featureInputs", G.SearchFixer], ["instagramCleanerFeatures", "igFeatureInputs", G.InstagramCleaner],
    ["tiktokCleanerFeatures", "ttFeatureInputs", G.TikTokCleaner], ["xCleanerFeatures", "xFeatureInputs", G.XCleaner],
  ];
  const REFRESHES = ["updateCleanerCountBadge", "updateCleanerDimState", "updateIgCleanerCountBadge",
    "updateIgCleanerDimState", "updateTtCleanerCountBadge", "updateTtCleanerDimState", "updateXCleanerCountBadge",
    "updateXCleanerDimState", "updateVideoGammaRowVisibility", "updateVideoFillRowVisibility", "updateLoupeRowVisibility",
    "refreshCategoryStatus"];

  const setup = () => {
    const calls = [];
    const elements = new Map();
    const element = (id, props = {}) => { const el = { checked: false, value: "", disabled: false, ...props }; elements.set(id, el); return el; };
    const globals = {
      WikipediaReader: G.WikipediaReader, VideoGamma: G.VideoGamma, VideoFill: G.VideoFill, SearchFixer: G.SearchFixer,
      InstagramCleaner: G.InstagramCleaner, TikTokCleaner: G.TikTokCleaner, XCleaner: G.XCleaner,
      document: { getElementById: (id) => elements.get(id) ?? null },
      wikipediaAppearanceSetters: new Map(), videoFillMode: "zoom",
      updateVideoGammaLabel: (value) => calls.push(["updateVideoGammaLabel", value]),
      updateVideoFillModeSegment: (value) => calls.push(["updateVideoFillModeSegment", value]),
      $gridItemsSelect: { value: "" }, $videoGammaSlider: { value: "" }, $videoFillTargetSelect: { value: "" },
    };
    for (const [, name] of MASTERS) globals[name] = { checked: true };
    for (const [, name] of FEATURE_KEYS) globals[name] = new Map();
    for (const name of REFRESHES) globals[name] = () => calls.push([name]);
    element("wikipediaToggle", { checked: true });
    element("wikipediaOptions", { disabled: true });
    const context = loadPopupFunctions(["restoreSettingUi"], globals);
    return { context, calls, elements, element };
  };

  describe("a master toggle", () => {
    for (const [key, variable] of MASTERS) {
      it(`${key} stored as true`, () => {
        const { context } = setup();
        context[variable].checked = false;

        context.restoreSettingUi(key, true, null);

        assert.equal(context[variable].checked, true);
      });
    }

    it("searchFixerEnabled stored as false", () => {
      const { context } = setup();

      context.restoreSettingUi("searchFixerEnabled", false, null);

      assert.equal(context.$searchFixerToggle.checked, false);
    });

    it("a master stored as a non-boolean value", () => {
      const { context } = setup();

      context.restoreSettingUi("loupeEnabled", "true", null);

      assert.equal(context.$loupeToggle.checked, false);
    });

    it("wikipediaEnabled stored as true", () => {
      const { context, elements } = setup();
      elements.get("wikipediaToggle").checked = false;

      context.restoreSettingUi("wikipediaEnabled", true, null);

      assert.equal(elements.get("wikipediaToggle").checked, true);
    });
  });

  describe("a feature group", () => {
    for (const [key, variable, spec] of FEATURE_KEYS) {
      const child = Object.keys(spec.DEFAULT_FEATURES)[0];

      it(`${key} child stored as true`, () => {
        const { context } = setup();
        context[variable].set(child, { checked: false });

        context.restoreSettingUi(key, { [child]: true }, child);

        assert.equal(context[variable].get(child).checked, true);
      });

      it(`${key} child stored as false`, () => {
        const { context } = setup();
        context[variable].set(child, { checked: true });

        context.restoreSettingUi(key, { [child]: false }, child);

        assert.equal(context[variable].get(child).checked, false);
      });
    }

    it("a stored value missing the child falls back to the default", () => {
      const { context } = setup();
      const child = Object.keys(G.SearchFixer.DEFAULT_FEATURES)[0];
      context.featureInputs.set(child, { checked: true });

      context.restoreSettingUi("searchFixerFeatures", undefined, child);

      assert.equal(context.featureInputs.get(child).checked, G.SearchFixer.DEFAULT_FEATURES[child]);
    });

    it("a child without an input", () => {
      const { context } = setup();

      assert.doesNotThrow(() => context.restoreSettingUi("searchFixerFeatures", { unknown: true }, "unknown"));
    });
  });

  describe("Wikipedia", () => {
    it("a feature checkbox stored as true", () => {
      const { context, element } = setup();
      const box = element("wikipedia-feature-imageViewer", { checked: false });

      context.restoreSettingUi("wikipediaFeatures", { imageViewer: true }, "imageViewer");

      assert.equal(box.checked, true);
    });

    it("a feature checkbox stored as false", () => {
      const { context, element } = setup();
      const box = element("wikipedia-feature-imageViewer", { checked: true });

      context.restoreSettingUi("wikipediaFeatures", { imageViewer: false }, "imageViewer");

      assert.equal(box.checked, false);
    });

    it("a feature without a checkbox", () => {
      const { context } = setup();

      assert.doesNotThrow(() => context.restoreSettingUi("wikipediaFeatures", { imageViewer: true }, "missing"));
    });

    it("an appearance child calls its setter with the normalized value", () => {
      const { context } = setup();
      const seen = [];
      context.wikipediaAppearanceSetters.set("fontSize", (value) => seen.push(value));

      context.restoreSettingUi("wikipediaAppearance", { fontSize: 22 }, "fontSize");

      assert.deepEqual(seen, [22]);
    });

    it("an appearance child out of range is normalized before the setter", () => {
      const { context } = setup();
      const seen = [];
      context.wikipediaAppearanceSetters.set("fontSize", (value) => seen.push(value));

      context.restoreSettingUi("wikipediaAppearance", { fontSize: 13 }, "fontSize");

      assert.deepEqual(seen, [14]);
    });

    it("an appearance child without a setter", () => {
      const { context } = setup();

      assert.doesNotThrow(() => context.restoreSettingUi("wikipediaAppearance", {}, "unknown"));
    });
  });

  describe("a value control", () => {
    it("searchFixerGridItems is clamped", () => {
      const { context } = setup();

      context.restoreSettingUi("searchFixerGridItems", 99, null);

      assert.equal(context.$gridItemsSelect.value, "0");
    });

    it("videoGammaValue moves the slider and label", () => {
      const { context, calls } = setup();

      context.restoreSettingUi("videoGammaValue", 1, null);

      assert.equal(context.$videoGammaSlider.value, "100");
      assert.deepEqual(calls.filter(([name]) => name === "updateVideoGammaLabel"), [["updateVideoGammaLabel", 1]]);
    });

    it("videoGammaValue out of range is clamped", () => {
      const { context, calls } = setup();

      context.restoreSettingUi("videoGammaValue", 999, null);

      assert.deepEqual(calls.filter(([name]) => name === "updateVideoGammaLabel"), [["updateVideoGammaLabel", 3]]);
    });

    it("videoFillMode is stored and the segment follows", () => {
      const { context, calls } = setup();

      context.restoreSettingUi("videoFillMode", "stretch", null);

      assert.equal(context.videoFillMode, "stretch");
      assert.deepEqual(calls.filter(([name]) => name === "updateVideoFillModeSegment"), [["updateVideoFillModeSegment", "stretch"]]);
    });

    it("videoFillMode with an unknown value", () => {
      const { context } = setup();

      context.restoreSettingUi("videoFillMode", "bogus", null);

      assert.equal(context.videoFillMode, "zoom");
    });

    it("videoFillTarget", () => {
      const { context } = setup();

      context.restoreSettingUi("videoFillTarget", "16:9", null);

      assert.equal(context.$videoFillTargetSelect.value, "16:9");
    });

    it("videoFillTarget with an unknown value", () => {
      const { context } = setup();

      context.restoreSettingUi("videoFillTarget", "bogus", null);

      assert.equal(context.$videoFillTargetSelect.value, "21:9");
    });
  });

  describe("the refresh after any key", () => {
    it("an unknown key changes no control but still refreshes", () => {
      const { context, calls } = setup();

      context.restoreSettingUi("somethingElse", true, null);

      assert.deepEqual(calls.map(([name]) => name), REFRESHES);
      assert.equal(context.$loupeToggle.checked, true);
    });

    it("the Wikipedia options are disabled while its master is off", () => {
      const { context, elements } = setup();
      elements.get("wikipediaToggle").checked = false;
      elements.get("wikipediaOptions").disabled = false;

      context.restoreSettingUi("somethingElse", true, null);

      assert.equal(elements.get("wikipediaOptions").disabled, true);
    });

    it("the Wikipedia options are enabled while its master is on", () => {
      const { context, elements } = setup();

      context.restoreSettingUi("somethingElse", true, null);

      assert.equal(elements.get("wikipediaOptions").disabled, false);
    });
  });
});
