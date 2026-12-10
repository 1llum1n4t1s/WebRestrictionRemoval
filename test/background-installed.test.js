"use strict";
// background.js の onInstalled が、旧設定の移行・既定値の補完・破損検知用 sentinel の書込みを
// 正しい順序で行うことを検証する。storage 読み取り・書込みの一部が失敗しても sentinel の書込みへ
// 必ず到達し、読めなかった領域を推測で上書きしないことが要点。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { G, loadBackground } = require("./_background-harness");

const K = G.StorageKeys;
const SHORTS_FEATURES = ["removeShortsShelf", "removeShortsChip", "removeShortsSidebar", "redirectShortsUrl", "shortsBtn"];
const pick = (object, keys) => Object.fromEntries(keys.map((key) => [key, object[key]]));
const ALL_ON = Object.fromEntries(SHORTS_FEATURES.map((key) => [key, true]));
const ALL_OFF = Object.fromEntries(SHORTS_FEATURES.map((key) => [key, false]));
const LEGACY_REMOVALS = ["copyPasteSettings", "enabled", "contextMenuAllowDomains", "ytShortsRemovalEnabled",
  "popupCleanerAccordionOpen", "popupIgCleanerAccordionOpen", "searchFixerScope"];
const REMOVED_FEATURE_REMOVALS = ["keepAliveOrigins", "keepAliveEnabled", "keepAliveIntervalMs",
  "keepAliveHttpPingEnabled", "rtxEnhancerEnabled", "volumeBoosterNormalizeEnabled"];
const MASTER_TOGGLES = [K.SEARCH_FIXER_ENABLED, K.AMAZON_DELIVERY_TOTAL_ENABLED, K.AMAZON_RANKING_JUMP_ENABLED,
  K.AMAZON_MERCHANT_INFO_ENABLED, K.INSTAGRAM_CLEANER_ENABLED, K.TIKTOK_CLEANER_ENABLED, K.WIKIPEDIA_ENABLED,
  K.X_CLEANER_ENABLED, K.VOLUME_BOOSTER_ENABLED, K.VIDEO_GAMMA_ENABLED, K.VIDEO_FILL_ENABLED, K.VIDEO_CROP_ENABLED, K.VIDEO_TOOLS_ENABLED, K.LOUPE_ENABLED];

/** 登録された onInstalled を全部発火し、保存キューの完了まで待つ。 */
const install = (h) => Promise.all(h.listeners.onInstalled.map((listener) => listener({ reason: "update" })));
const readsDefaults = (keys) => keys.includes(K.LOUPE_ENABLED);

describe("onInstalled", () => {
  describe("YouTube Shorts migration", () => {
    it("no legacy keys", async () => {
      const h = await loadBackground();
      await install(h);
      assert.deepStrictEqual(pick(h.data[K.SEARCH_FIXER_FEATURES], SHORTS_FEATURES), ALL_OFF);
      assert.equal(h.data[K.SEARCH_FIXER_ENABLED], false);
    });

    it("the single ytShortsRemovalEnabled toggle ON", async () => {
      const h = await loadBackground({ data: { ytShortsRemovalEnabled: true } });
      await install(h);
      assert.deepStrictEqual(pick(h.data[K.SEARCH_FIXER_FEATURES], SHORTS_FEATURES), ALL_ON);
      assert.equal(h.data[K.SEARCH_FIXER_ENABLED], true);
      assert.equal("ytShortsRemovalEnabled" in h.data, false);
    });

    it("the intermediate searchFixerFeatures.removeShorts ON", async () => {
      const h = await loadBackground({ data: { [K.SEARCH_FIXER_FEATURES]: { removeShorts: true } } });
      await install(h);
      assert.deepStrictEqual(pick(h.data[K.SEARCH_FIXER_FEATURES], SHORTS_FEATURES), ALL_ON);
      assert.equal(h.data[K.SEARCH_FIXER_ENABLED], false);
    });

    it("a split key the user already turned OFF stays OFF", async () => {
      const h = await loadBackground({
        data: { ytShortsRemovalEnabled: true, [K.SEARCH_FIXER_FEATURES]: { removeShortsShelf: false } },
      });
      await install(h);
      assert.deepStrictEqual(pick(h.data[K.SEARCH_FIXER_FEATURES], SHORTS_FEATURES), { ...ALL_ON, removeShortsShelf: false });
    });

    it("a master toggle the user already turned OFF stays OFF", async () => {
      const h = await loadBackground({ data: { ytShortsRemovalEnabled: true, [K.SEARCH_FIXER_ENABLED]: false } });
      await install(h);
      assert.equal(h.data[K.SEARCH_FIXER_ENABLED], false);
    });

    it("a legacy Topics section ON moves to removeFeedSections", async () => {
      const h = await loadBackground({ data: { [K.SEARCH_FIXER_FEATURES]: { removeTopicsSection: true } } });
      await install(h);
      assert.deepStrictEqual(h.data[K.SEARCH_FIXER_FEATURES], G.SearchFixer.mergeFeatures({ removeFeedSections: true }));
    });

    it("a legacy Breaking-news section ON moves to removeFeedSections", async () => {
      const h = await loadBackground({ data: { [K.SEARCH_FIXER_FEATURES]: { removeBreakingNewsSection: true } } });
      await install(h);
      assert.deepStrictEqual(h.data[K.SEARCH_FIXER_FEATURES], G.SearchFixer.mergeFeatures({ removeFeedSections: true }));
    });

    it("a legacy section ON with removeFeedSections already OFF", async () => {
      const h = await loadBackground({
        data: { [K.SEARCH_FIXER_FEATURES]: { removeTopicsSection: true, removeFeedSections: false } },
      });
      await install(h);
      assert.deepStrictEqual(h.data[K.SEARCH_FIXER_FEATURES], G.SearchFixer.mergeFeatures({ removeFeedSections: false }));
    });

    it("legacy section keys that are OFF are dropped without turning anything ON", async () => {
      const h = await loadBackground({ data: { [K.SEARCH_FIXER_FEATURES]: { removeTopicsSection: false } } });
      await install(h);
      assert.deepStrictEqual(h.data[K.SEARCH_FIXER_FEATURES], G.SearchFixer.mergeFeatures({}));
    });

    it("a failed legacy read keeps the legacy toggle and seeds no YouTube default", async () => {
      const h = await loadBackground({
        data: { ytShortsRemovalEnabled: true },
        failGet: (keys) => keys.includes("ytShortsRemovalEnabled"),
      });
      await install(h);
      assert.equal(h.data.ytShortsRemovalEnabled, true);
      assert.equal(K.SEARCH_FIXER_ENABLED in h.data, false);
      assert.equal(K.SEARCH_FIXER_FEATURES in h.data, false);
      assert.equal(h.data[K.LOUPE_ENABLED], false);
      assert.equal(h.data[K.INSTALL_SENTINEL], 1);
      assert.deepStrictEqual(h.warnings, [
        "[WebViewingAssist] onInstalled YouTube migration failed: storage read failed",
      ]);
    });

    it("a failed migration write keeps the legacy toggle and seeds no YouTube default", async () => {
      const h = await loadBackground({
        data: { ytShortsRemovalEnabled: true },
        failSet: (record) => (K.SEARCH_FIXER_FEATURES in record ? new Error("quota exceeded") : undefined),
      });
      await install(h);
      assert.equal(h.data.ytShortsRemovalEnabled, true);
      assert.equal(K.SEARCH_FIXER_FEATURES in h.data, false);
      assert.equal(h.data[K.INSTALL_SENTINEL], 1);
      assert.deepStrictEqual(h.warnings, [
        "[WebViewingAssist] onInstalled YouTube migration failed: quota exceeded",
      ]);
    });
  });

  describe("retired keys", () => {
    it("a completed migration removes every retired key", async () => {
      const h = await loadBackground();
      await install(h);
      assert.deepStrictEqual(h.removals, [LEGACY_REMOVALS, REMOVED_FEATURE_REMOVALS]);
    });

    it("an incomplete migration keeps ytShortsRemovalEnabled", async () => {
      const h = await loadBackground({ failGet: (keys) => keys.includes("ytShortsRemovalEnabled") });
      await install(h);
      assert.deepStrictEqual(h.removals[0], LEGACY_REMOVALS.filter((key) => key !== "ytShortsRemovalEnabled"));
    });

    it("a failing remove still reaches the sentinel", async () => {
      const h = await loadBackground({ failRemove: () => true });
      await install(h);
      assert.equal(h.data[K.INSTALL_SENTINEL], 1);
    });
  });

  describe("popup last tab", () => {
    it("the old assist tab id", async () => {
      const h = await loadBackground({ data: { [K.POPUP_LAST_TAB]: "assist" } });
      await install(h);
      assert.equal(h.data[K.POPUP_LAST_TAB], G.PopupTabs.TUNE);
    });

    it("a current tab id is kept", async () => {
      const h = await loadBackground({ data: { [K.POPUP_LAST_TAB]: "youtube" } });
      await install(h);
      assert.equal(h.data[K.POPUP_LAST_TAB], "youtube");
    });

    it("a failed read still seeds the defaults and the sentinel", async () => {
      const h = await loadBackground({ failGet: (keys) => keys.length === 1 && keys[0] === K.POPUP_LAST_TAB });
      await install(h);
      assert.equal(h.data[K.INSTALL_SENTINEL], 1);
      assert.equal(h.data[K.SEARCH_FIXER_ENABLED], false);
    });

    it("a failed write keeps the old id and still reaches the sentinel", async () => {
      const h = await loadBackground({
        data: { [K.POPUP_LAST_TAB]: "assist" },
        failSet: (record) => (K.POPUP_LAST_TAB in record ? new Error("write failed") : undefined),
      });
      await install(h);
      assert.equal(h.data[K.POPUP_LAST_TAB], "assist");
      assert.equal(h.data[K.INSTALL_SENTINEL], 1);
    });
  });

  describe("defaults", () => {
    it("a fresh install turns every master toggle OFF", async () => {
      const h = await loadBackground();
      await install(h);
      assert.deepStrictEqual(pick(h.data, MASTER_TOGGLES), Object.fromEntries(MASTER_TOGGLES.map((key) => [key, false])));
    });

    it("a fresh install seeds the non-boolean defaults", async () => {
      const h = await loadBackground();
      await install(h);
      assert.deepStrictEqual(pick(h.data, [K.VOLUME_BOOSTER_LAST_GAIN, K.POPUP_LAST_TAB, K.COLOR_PICKER_HEX_HASH,
        K.COLOR_PICKER_HISTORY, K.SEARCH_FIXER_BLOCKED_CHANNELS, K.POPUP_LAST_SUBTAB, K.NOTEBOOK_LM_ACCOUNT_INDEX]), {
        [K.VOLUME_BOOSTER_LAST_GAIN]: G.VolumeBooster.DEFAULT,
        [K.POPUP_LAST_TAB]: G.PopupTabs.TUNE,
        [K.COLOR_PICKER_HEX_HASH]: true,
        [K.COLOR_PICKER_HISTORY]: [],
        [K.SEARCH_FIXER_BLOCKED_CHANNELS]: [],
        [K.POPUP_LAST_SUBTAB]: {},
        [K.NOTEBOOK_LM_ACCOUNT_INDEX]: 0,
      });
    });

    // 同期ではリスト全体が 1 レコードなので、空の既定値を書くと他端末の登録を消す。
    it("an update writes nothing to an unset NG word list", async () => {
      const h = await loadBackground();
      await install(h);
      assert.equal(K.SEARCH_FIXER_NG_WORDS in h.data, false);
    });

    it("existing values are kept whatever their type", async () => {
      const h = await loadBackground({ data: { [K.LOUPE_ENABLED]: true, [K.SEARCH_FIXER_GRID_ITEMS]: 5, [K.VIDEO_GAMMA_ENABLED]: "yes" } });
      await install(h);
      assert.deepStrictEqual(pick(h.data, [K.LOUPE_ENABLED, K.SEARCH_FIXER_GRID_ITEMS, K.VIDEO_GAMMA_ENABLED]),
        { [K.LOUPE_ENABLED]: true, [K.SEARCH_FIXER_GRID_ITEMS]: 5, [K.VIDEO_GAMMA_ENABLED]: "yes" });
    });

    it("a failed defaults read writes only the sentinel and keeps stored settings", async () => {
      const h = await loadBackground({ data: { [K.SEARCH_FIXER_ENABLED]: true }, failGet: readsDefaults });
      await assert.doesNotReject(install(h));
      assert.deepStrictEqual(h.writes, [{ [K.INSTALL_SENTINEL]: 1 }]);
      assert.equal(h.data[K.SEARCH_FIXER_ENABLED], true);
      assert.equal(K.AMAZON_DELIVERY_TOTAL_ENABLED in h.data, false);
    });

    it("a failed defaults write still reaches the sentinel", async () => {
      const h = await loadBackground({
        failSet: (record) => (K.LOUPE_ENABLED in record ? new Error("defaults write failed") : undefined),
      });
      await install(h);
      assert.equal(h.data[K.INSTALL_SENTINEL], 1);
      assert.equal(K.LOUPE_ENABLED in h.data, false);
      assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] onInstalled defaults write failed: defaults write failed"]);
    });

    it("a failed sentinel write does not reject the event", async () => {
      const h = await loadBackground({
        failSet: (record) => (K.INSTALL_SENTINEL in record ? new Error("sentinel write failed") : undefined),
      });
      await assert.doesNotReject(install(h));
      assert.equal(h.data[K.LOUPE_ENABLED], false);
    });

    it("a second event on a complete store writes only the sentinel", async () => {
      const h = await loadBackground();
      await install(h);
      h.writes.length = 0;
      await install(h);
      assert.deepStrictEqual(h.writes, [{ [K.INSTALL_SENTINEL]: 1 }]);
    });
  });

  it("it waits behind a queued settings write", async () => {
    const h = await loadBackground();
    let open;
    const gate = new Promise((resolve) => { open = resolve; });
    h.run("globalThis.enqueueSettingsWrite")(() => gate);
    const installing = install(h);
    await new Promise(setImmediate);
    assert.equal(K.INSTALL_SENTINEL in h.data, false);
    open();
    await installing;
    assert.equal(h.data[K.INSTALL_SENTINEL], 1);
  });
});
