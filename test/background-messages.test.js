"use strict";
// background.js の onMessage のうち、保存系の経路（popup / YouTube content script からの設定保存）を検証する。
// 送信元の検証、入力の検証、世代の照合、保存失敗の応答を、アクションごとに確かめる。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { G, loadBackground, senders } = require("./_background-harness");

const K = G.StorageKeys;
const A = G.Actions;
const REJECTED = { returned: false, responses: [{ ok: false, error: "sender-rejected" }] };
const failed = (error, returned = false) => ({ returned, responses: [{ ok: false, error }] });
const succeeded = (extra = {}) => ({ returned: true, responses: [{ ok: true, ...extra }] });
const failWhenWriting = (key, message = "write failed") => (record) => (key in record ? new Error(message) : undefined);

describe("onMessage", () => {
  it("an unknown action", async () => {
    const h = await loadBackground();
    assert.deepStrictEqual(await h.send({ action: "noSuchAction" }, senders.popup()), { returned: false, responses: [] });
  });

  describe("SAVE_POPUP_STORAGE", () => {
    const request = (data, extra = {}) => ({ action: "SAVE_POPUP_STORAGE", data, syncGeneration: null, ...extra });

    it("a sender that is not the popup", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request({ [K.LOUPE_ZOOM]: 4 }), senders.content()), REJECTED);
      assert.deepStrictEqual(h.writes, []);
    });

    it("an allowed key with a valid value", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request({ [K.LOUPE_ZOOM]: 4 }), senders.popup()), succeeded());
      assert.deepStrictEqual(h.writes, [{ [K.LOUPE_ZOOM]: 4 }]);
    });

    it("a stored sync generation that matches", async () => {
      const h = await loadBackground({ data: { [K.SETTINGS_SYNC_APPLIED]: "gen-1" } });
      const result = await h.send(request({ [K.LOUPE_ZOOM]: 4 }, { syncGeneration: "gen-1" }), senders.popup());
      assert.deepStrictEqual(result, succeeded());
    });

    it("a stored sync generation that differs", async () => {
      const h = await loadBackground({ data: { [K.SETTINGS_SYNC_APPLIED]: "gen-2" } });
      const result = await h.send(request({ [K.LOUPE_ZOOM]: 4 }, { syncGeneration: "gen-1" }), senders.popup());
      assert.deepStrictEqual(result, failed("stale-settings", true));
      assert.deepStrictEqual(h.writes, []);
    });

    it("no generation stored and none sent", async () => {
      const h = await loadBackground();
      const result = await h.send({ action: "SAVE_POPUP_STORAGE", data: { [K.LOUPE_ZOOM]: 4 } }, senders.popup());
      assert.deepStrictEqual(result, failed("stale-settings", true));
    });

    it("NG words are saved as an array", async () => {
      const h = await loadBackground();
      await h.send(request({ [K.SEARCH_FIXER_NG_WORDS]: ["apex", "/foo/"] }), senders.popup());
      assert.deepStrictEqual(h.data[K.SEARCH_FIXER_NG_WORDS], ["apex", "/foo/"]);
    });

    it("a key outside the allow list", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request({ [K.SEARCH_FIXER_ENABLED]: true }), senders.popup()), failed("invalid-setting"));
    });

    it("data that is null", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(null), senders.popup()), failed("invalid-setting"));
    });

    it("data that is an array", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request([K.LOUPE_ZOOM]), senders.popup()), failed("invalid-setting"));
    });

    it("data with no key", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request({}), senders.popup()), failed("invalid-setting"));
    });

    it("a value the backup rules reject", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request({ [K.COLOR_PICKER_DEFAULT_FORMAT]: "not-a-format" }), senders.popup()),
        failed("invalid-setting"));
    });

    it("a storage write that fails", async () => {
      const h = await loadBackground({ failSet: failWhenWriting(K.LOUPE_ZOOM) });
      assert.deepStrictEqual(await h.send(request({ [K.LOUPE_ZOOM]: 4 }), senders.popup()), failed("storage-failed", true));
    });
  });

  describe("UPDATE_BLOCKED_CHANNELS", () => {
    const request = (operation, key, extra = {}) => ({ action: "UPDATE_BLOCKED_CHANNELS", operation, key, name: "Channel", ...extra });
    const stored = (channels) => ({ data: { [K.SEARCH_FIXER_BLOCKED_CHANNELS]: channels } });

    it("an add from a YouTube top frame", async () => {
      const h = await loadBackground();
      const result = await h.send(request("add", "@Abc"), senders.content());
      assert.deepStrictEqual(result, succeeded({ channels: [{ key: "@abc", name: "Channel" }] }));
      assert.deepStrictEqual(h.data[K.SEARCH_FIXER_BLOCKED_CHANNELS], [{ key: "@abc", name: "Channel" }]);
    });

    it("an add without a name uses the key", async () => {
      const h = await loadBackground();
      const result = await h.send(request("add", "UCabcdefghijk", { name: undefined }), senders.content());
      assert.deepStrictEqual(result, succeeded({ channels: [{ key: "UCabcdefghijk", name: "UCabcdefghijk" }] }));
    });

    it("an add from the popup", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("add", "@abc"), senders.popup()), REJECTED);
    });

    it("an add from a sub frame", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("add", "@abc"), senders.content({ frameId: 2 })), REJECTED);
    });

    it("an add from a content script on another site", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("add", "@abc"), senders.content({ url: "https://example.com/" })), REJECTED);
    });

    it("a remove from the popup", async () => {
      const h = await loadBackground(stored([{ key: "@abc", name: "A" }, { key: "@def", name: "D" }]));
      const result = await h.send(request("remove", "@abc"), senders.popup());
      assert.deepStrictEqual(result, succeeded({ channels: [{ key: "@def", name: "D" }] }));
    });

    it("a remove for a channel that is not listed", async () => {
      const h = await loadBackground(stored([{ key: "@def", name: "D" }]));
      const result = await h.send(request("remove", "@abc"), senders.popup());
      assert.deepStrictEqual(result, succeeded({ channels: [{ key: "@def", name: "D" }] }));
    });

    it("a remove from a YouTube content script", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("remove", "@abc"), senders.content()), REJECTED);
    });

    it("an unknown operation", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("replace", "@abc"), senders.popup()), REJECTED);
    });

    it("a key that is not a string", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("add", 123), senders.content()), failed("invalid-channel"));
    });

    it("a 128-character key", async () => {
      const h = await loadBackground();
      const key = `@${"a".repeat(127)}`;
      const result = await h.send(request("add", key), senders.content());
      assert.deepStrictEqual(result, succeeded({ channels: [{ key, name: "Channel" }] }));
    });

    it("a 129-character key", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("add", `@${"a".repeat(128)}`), senders.content()), failed("invalid-channel"));
    });

    it("a key that is blank after trimming", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("add", "   "), senders.content()), failed("invalid-channel"));
    });

    it("a name that is not a string", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("add", "@abc", { name: 5 }), senders.content()), failed("invalid-channel"));
    });

    it("a channel that is already listed", async () => {
      const h = await loadBackground(stored([{ key: "@abc", name: "First" }]));
      const result = await h.send(request("add", "@abc", { name: "Second" }), senders.content());
      assert.deepStrictEqual(result, succeeded({ channels: [{ key: "@abc", name: "First" }] }));
    });

    it("a list that already holds 500 channels", async () => {
      const full = Array.from({ length: 500 }, (_, i) => ({ key: `@ch${i}`, name: `Ch ${i}` }));
      const h = await loadBackground(stored(full));
      const result = await h.send(request("add", "@extra"), senders.content());
      assert.deepStrictEqual(result, succeeded({ channels: full }));
      assert.deepStrictEqual(h.data[K.SEARCH_FIXER_BLOCKED_CHANNELS], full);
    });

    it("the same add sent twice lists the channel once", async () => {
      const h = await loadBackground();
      await h.send(request("add", "@abc"), senders.content());
      const second = await h.send(request("add", "@abc"), senders.content());
      assert.deepStrictEqual(second, succeeded({ channels: [{ key: "@abc", name: "Channel" }] }));
      assert.deepStrictEqual(h.data[K.SEARCH_FIXER_BLOCKED_CHANNELS], [{ key: "@abc", name: "Channel" }]);
    });

    it("a storage write that fails", async () => {
      const h = await loadBackground({ failSet: failWhenWriting(K.SEARCH_FIXER_BLOCKED_CHANNELS) });
      assert.deepStrictEqual(await h.send(request("add", "@abc"), senders.content()), failed("storage-failed", true));
    });
  });

  describe("SAVE_NOTEBOOK_ACCOUNT", () => {
    const request = (accountIndex) => ({ action: "SAVE_NOTEBOOK_ACCOUNT", accountIndex });

    it("account 2 from a YouTube top frame", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(2), senders.content()), succeeded());
      assert.deepStrictEqual(h.writes, [{ [K.NOTEBOOK_LM_ACCOUNT_INDEX]: 2 }]);
    });

    it("the largest account 9", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(9), senders.content()), succeeded());
    });

    it("account 10, one past the largest", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(10), senders.content()), failed("invalid-account"));
    });

    it("a negative account", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(-1), senders.content()), failed("invalid-account"));
    });

    it("a fractional account", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(1.5), senders.content()), failed("invalid-account"));
    });

    it("an account given as a string", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("1"), senders.content()), failed("invalid-account"));
    });

    it("a sender that is the popup", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(1), senders.popup()), REJECTED);
    });

    it("a storage write that fails", async () => {
      const h = await loadBackground({ failSet: failWhenWriting(K.NOTEBOOK_LM_ACCOUNT_INDEX) });
      assert.deepStrictEqual(await h.send(request(1), senders.content()), failed("storage-failed", true));
    });
  });

  describe("IMPORT_SETTINGS", () => {
    const backup = (settings) => JSON.stringify({ format: "vuora-settings", version: 1, settings });
    const request = (data) => ({ action: A.IMPORT_SETTINGS, data });

    it("a valid backup from the popup", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(backup({ [K.LOUPE_ZOOM]: 4 })), senders.popup()), succeeded());
      assert.deepStrictEqual(h.writes, [{ [K.LOUPE_ZOOM]: 4, [K.SETTINGS_SYNC_APPLIED]: "import:uuid-fixed" }]);
    });

    it("a sender that is not the popup", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(backup({ [K.LOUPE_ZOOM]: 4 })), senders.content()), REJECTED);
    });

    it("data that is not a backup", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("not json"), senders.popup()), failed("import-failed", true));
      assert.deepStrictEqual(h.writes, []);
    });

    it("a storage write that fails", async () => {
      const h = await loadBackground({ failSet: failWhenWriting(K.LOUPE_ZOOM) });
      assert.deepStrictEqual(await h.send(request(backup({ [K.LOUPE_ZOOM]: 4 })), senders.popup()), failed("import-failed", true));
    });
  });

  describe("UPDATE_COLOR_HISTORY", () => {
    const request = (operation, hex, ts) => ({ action: "UPDATE_COLOR_HISTORY", operation, hex, ts });
    const stored = (history) => ({ data: { [K.COLOR_PICKER_HISTORY]: history } });

    it("an add to an empty history", async () => {
      const h = await loadBackground();
      const result = await h.send(request("add", "#AABBCC", 100), senders.popup());
      assert.deepStrictEqual(result, succeeded({ history: [{ hex: "#aabbcc", ts: 100 }] }));
      assert.deepStrictEqual(h.data[K.COLOR_PICKER_HISTORY], [{ hex: "#aabbcc", ts: 100 }]);
    });

    it("an add with a short hex", async () => {
      const h = await loadBackground();
      const result = await h.send(request("add", "#abc", 100), senders.popup());
      assert.deepStrictEqual(result, succeeded({ history: [{ hex: "#aabbcc", ts: 100 }] }));
    });

    it("an add of a color already in the history moves it to the front", async () => {
      const h = await loadBackground(stored([{ hex: "#111111", ts: 1 }, { hex: "#222222", ts: 2 }]));
      const result = await h.send(request("add", "#222222", 9), senders.popup());
      assert.deepStrictEqual(result, succeeded({ history: [{ hex: "#222222", ts: 9 }, { hex: "#111111", ts: 1 }] }));
    });

    it("an add to a history that already holds 20 colors", async () => {
      const full = Array.from({ length: 20 }, (_, i) => ({ hex: `#0000${(i + 16).toString(16)}`, ts: i }));
      const h = await loadBackground(stored(full));
      const result = await h.send(request("add", "#ffffff", 99), senders.popup());
      assert.deepStrictEqual(result, succeeded({ history: [{ hex: "#ffffff", ts: 99 }, ...full.slice(0, 19)] }));
    });

    it("the same add sent twice keeps one entry with the later timestamp", async () => {
      const h = await loadBackground();
      await h.send(request("add", "#aabbcc", 100), senders.popup());
      const second = await h.send(request("add", "#aabbcc", 200), senders.popup());
      assert.deepStrictEqual(second, succeeded({ history: [{ hex: "#aabbcc", ts: 200 }] }));
      assert.deepStrictEqual(h.data[K.COLOR_PICKER_HISTORY], [{ hex: "#aabbcc", ts: 200 }]);
    });

    it("a stored history with an invalid entry, a duplicate and a bad timestamp", async () => {
      const h = await loadBackground(stored([
        { hex: "nope", ts: 1 }, { hex: "#111111", ts: "bad" }, { hex: "#111111", ts: 5 },
      ]));
      const result = await h.send(request("add", "#222222", 9), senders.popup());
      assert.deepStrictEqual(result, succeeded({ history: [{ hex: "#222222", ts: 9 }, { hex: "#111111", ts: h.clock.now }] }));
    });

    it("a clear", async () => {
      const h = await loadBackground(stored([{ hex: "#111111", ts: 1 }]));
      assert.deepStrictEqual(await h.send(request("clear"), senders.popup()), succeeded({ history: [] }));
    });

    it("an add with an invalid hex", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("add", "zzz", 100), senders.popup()), failed("invalid-history"));
    });

    it("an add without a timestamp", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("add", "#aabbcc"), senders.popup()), failed("invalid-history"));
    });

    it("an unknown operation", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("remove", "#aabbcc", 1), senders.popup()), failed("invalid-history"));
    });

    it("a sender that is not the popup", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("clear"), senders.content()), REJECTED);
    });

    it("a storage write that fails", async () => {
      const h = await loadBackground({ failSet: failWhenWriting(K.COLOR_PICKER_HISTORY) });
      assert.deepStrictEqual(await h.send(request("clear"), senders.popup()), failed("storage-failed", true));
    });
  });

  describe("SAVE_POPUP_SUBTAB", () => {
    const request = (groupKey, subId) => ({ action: "SAVE_POPUP_SUBTAB", groupKey, subId });

    it("a sub tab for a tab with none saved", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("tune", "video"), senders.popup()), succeeded());
      assert.deepStrictEqual(h.data[K.POPUP_LAST_SUBTAB], { tune: "video" });
    });

    it("a sub tab for another tab keeps the saved one", async () => {
      const h = await loadBackground({ data: { [K.POPUP_LAST_SUBTAB]: { youtube: "watch_page" } } });
      await h.send(request("tune", "video"), senders.popup());
      assert.deepStrictEqual(h.data[K.POPUP_LAST_SUBTAB], { youtube: "watch_page", tune: "video" });
    });

    it("a group key that is not a tab", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("bogus", "video"), senders.popup()), failed("invalid-subtab"));
    });

    it("an empty sub tab id", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("tune", ""), senders.popup()), failed("invalid-subtab"));
    });

    it("a sub tab id that is not a string", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("tune", 5), senders.popup()), failed("invalid-subtab"));
    });

    it("a sender that is not the popup", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request("tune", "video"), senders.content()), REJECTED);
    });

    it("a storage write that fails", async () => {
      const h = await loadBackground({ failSet: failWhenWriting(K.POPUP_LAST_SUBTAB) });
      assert.deepStrictEqual(await h.send(request("tune", "video"), senders.popup()), failed("storage-failed", true));
    });
  });

  describe("APPLY_YOUTUBE_WATCH_FEATURE", () => {
    const request = (key, value, extra = {}) => ({ action: "APPLY_YOUTUBE_WATCH_FEATURE", key, value, syncGeneration: null, ...extra });
    const enabled = { data: { [K.SEARCH_FIXER_ENABLED]: true } };

    it("a watch-page feature turned on while the master is ON", async () => {
      const h = await loadBackground(enabled);
      assert.deepStrictEqual(await h.send(request("hideComments", true), senders.content()), succeeded());
      assert.deepStrictEqual(h.data[K.SEARCH_FIXER_FEATURES], G.SearchFixer.mergeFeatures({ hideComments: true }));
    });

    it("the same request sent twice writes the same features twice", async () => {
      const h = await loadBackground(enabled);
      await h.send(request("hideComments", true), senders.content());
      const second = await h.send(request("hideComments", true), senders.content());
      assert.deepStrictEqual(second, succeeded());
      assert.deepStrictEqual(h.writes, Array(2).fill({ [K.SEARCH_FIXER_FEATURES]: G.SearchFixer.mergeFeatures({ hideComments: true }) }));
    });

    it("a storage write that fails", async () => {
      const h = await loadBackground({ data: enabled.data, failSet: failWhenWriting(K.SEARCH_FIXER_FEATURES) });
      assert.deepStrictEqual(await h.send(request("hideComments", true), senders.content()), failed("write failed", true));
      assert.deepStrictEqual(h.writes, []);
    });

    it("a request from a YouTube no-cookie embed frame", async () => {
      const h = await loadBackground(enabled);
      const sender = senders.content({ url: "https://www.youtube-nocookie.com/embed/abc", frameId: 3 });
      assert.deepStrictEqual(await h.send(request("hideComments", true), sender), succeeded());
    });

    it("a sender that is the popup", async () => {
      const h = await loadBackground(enabled);
      assert.deepStrictEqual(await h.send(request("hideComments", true), senders.popup()), REJECTED);
    });

    it("a feature that is not a watch-page feature", async () => {
      const h = await loadBackground(enabled);
      assert.deepStrictEqual(await h.send(request("removeShortsShelf", true), senders.content()), failed("invalid-feature"));
    });

    it("an unknown feature", async () => {
      const h = await loadBackground(enabled);
      assert.deepStrictEqual(await h.send(request("noSuchFeature", true), senders.content()), failed("invalid-feature"));
    });

    it("a value that is not a boolean", async () => {
      const h = await loadBackground(enabled);
      assert.deepStrictEqual(await h.send(request("hideComments", "true"), senders.content()), failed("invalid-feature"));
    });

    it("a master that is OFF", async () => {
      const h = await loadBackground({ data: { [K.SEARCH_FIXER_ENABLED]: false } });
      assert.deepStrictEqual(await h.send(request("hideComments", true), senders.content()), failed("feature-disabled", true));
      assert.deepStrictEqual(h.writes, []);
    });

    it("a stale sync generation", async () => {
      const h = await loadBackground({ data: { [K.SEARCH_FIXER_ENABLED]: true, [K.SETTINGS_SYNC_APPLIED]: "gen-2" } });
      const result = await h.send(request("hideComments", true, { syncGeneration: "gen-1" }), senders.content());
      assert.deepStrictEqual(result, failed("stale-settings", true));
    });
  });

  describe("APPLY_YOUTUBE_PLAYER_SETTINGS", () => {
    const request = (data, extra = {}) => ({ action: "APPLY_YOUTUBE_PLAYER_SETTINGS", data, syncGeneration: null, ...extra });
    const patch = { latency: { playbackRate: 1.2 } };

    it("a change from the popup while the master is OFF", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(patch), senders.popup()), succeeded());
      assert.deepStrictEqual(h.data[K.YOUTUBE_PLAYER_SETTINGS], G.SearchFixer.PLAYER_CONTROLS.mergeSettings(undefined, patch));
    });

    it("the same change sent twice writes the same settings twice", async () => {
      const h = await loadBackground();
      await h.send(request(patch), senders.popup());
      const second = await h.send(request(patch), senders.popup());
      assert.deepStrictEqual(second, succeeded());
      assert.deepStrictEqual(h.writes, Array(2).fill({ [K.YOUTUBE_PLAYER_SETTINGS]: G.SearchFixer.PLAYER_CONTROLS.mergeSettings(undefined, patch) }));
    });

    it("a storage write that fails", async () => {
      const h = await loadBackground({ failSet: failWhenWriting(K.YOUTUBE_PLAYER_SETTINGS) });
      assert.deepStrictEqual(await h.send(request(patch), senders.popup()), failed("write failed", true));
      assert.deepStrictEqual(h.writes, []);
    });

    it("a change from a YouTube content script while the master is ON", async () => {
      const h = await loadBackground({ data: { [K.SEARCH_FIXER_ENABLED]: true } });
      assert.deepStrictEqual(await h.send(request(patch), senders.content({ frameId: 3 })), succeeded());
    });

    it("a change from a YouTube content script while the master is OFF", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(patch), senders.content()), failed("feature-disabled", true));
    });

    it("a sender that is neither the popup nor YouTube", async () => {
      const h = await loadBackground();
      assert.deepStrictEqual(await h.send(request(patch), senders.content({ url: "https://example.com/" })), REJECTED);
    });

    it("a stale sync generation", async () => {
      const h = await loadBackground({ data: { [K.SETTINGS_SYNC_APPLIED]: "gen-2" } });
      assert.deepStrictEqual(await h.send(request(patch, { syncGeneration: "gen-1" }), senders.popup()), failed("stale-settings", true));
    });

    it("a change merges into the stored settings", async () => {
      const h = await loadBackground({ data: { [K.YOUTUBE_PLAYER_SETTINGS]: { latency: { smooth: false } } } });
      await h.send(request(patch), senders.popup());
      assert.deepStrictEqual(h.data[K.YOUTUBE_PLAYER_SETTINGS],
        G.SearchFixer.PLAYER_CONTROLS.mergeSettings({ latency: { smooth: false } }, patch));
    });
  });
});

describe("VIDEO_ROTATE", () => {
  const request = (data) => ({ action: A.VIDEO_ROTATE, data });

  it("a sender that is not the popup", async () => {
    const h = await loadBackground();
    assert.deepStrictEqual(await h.send(request({ tabId: 7, op: "right" }), senders.content()), REJECTED);
    assert.deepStrictEqual(h.calls.tabsSend, []);
  });

  it("relays a valid operation to every frame of the tab", async () => {
    const h = await loadBackground();
    assert.deepStrictEqual(await h.send(request({ tabId: 7, op: "right" }), senders.popup()), succeeded());
    assert.deepStrictEqual(h.calls.tabsSend, [{ tabId: 7, message: { action: A.APPLY_VIDEO_ROTATE_CS, data: { op: "right" } } }]);
  });

  it("an unknown operation or a tab id that is not an integer", async () => {
    const h = await loadBackground();
    assert.deepStrictEqual(await h.send(request({ tabId: 7, op: "up" }), senders.popup()), failed("invalid-request", true));
    assert.deepStrictEqual(await h.send(request({ tabId: "7", op: "left" }), senders.popup()), failed("invalid-request", true));
    assert.deepStrictEqual(h.calls.tabsSend, []);
  });

  it("a tab without the content script", async () => {
    const h = await loadBackground({ tabs: { sendMessage: async () => { throw new Error("Receiving end does not exist."); } } });
    assert.deepStrictEqual(await h.send(request({ tabId: 7, op: "reset" }), senders.popup()), failed("Receiving end does not exist.", true));
  });
});
