"use strict";
// 手動バックアップ（src/lib/settings-backup.js）の parse / stringify を、公開 API だけで確かめる。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");
require("../src/lib/settings-backup");
const B = globalThis.SettingsBackup;
const file = (settings) => JSON.stringify({ format: "vuora-settings", version: 1, settings });
const rejected = { message: "invalid-settings-file" };

describe("SettingsBackup.parse", () => {
  describe("the text itself", () => {
    for (const [name, input] of [["null", null], ["a number", 5], ["undefined", undefined], ["an object", {}]]) {
      it(`${name} instead of text`, () => {
        assert.throws(() => B.parse(input), rejected);
      });
    }

    it("text exactly at the size limit", () => {
      const body = file({ searchFixerEnabled: true });
      const padded = body + " ".repeat(B.MAX_BYTES - Buffer.byteLength(body));

      assert.deepEqual(B.parse(padded), { searchFixerEnabled: true });
    });

    it("text one byte over the size limit", () => {
      const body = file({ searchFixerEnabled: true });
      const padded = body + " ".repeat(B.MAX_BYTES - Buffer.byteLength(body) + 1);

      assert.throws(() => B.parse(padded), rejected);
    });

    it("multi-byte text under the character limit but over the byte limit", () => {
      const text = "あ".repeat(Math.floor(B.MAX_BYTES / 3) + 1);

      assert.throws(() => B.parse(text), rejected);
    });

    it("broken JSON", () => {
      assert.throws(() => B.parse("{"), SyntaxError);
    });
  });

  describe("the file envelope", () => {
    for (const [name, text] of [
      ["JSON null", "null"], ["a JSON array", "[]"], ["a JSON number", "5"],
      ["another product's format", file({ searchFixerEnabled: true }).replace("vuora-settings", "other")],
      ["an unknown version", file({ searchFixerEnabled: true }).replace('"version":1', '"version":2')],
      ["a missing format", JSON.stringify({ version: 1, settings: { searchFixerEnabled: true } })],
      ["a missing version", JSON.stringify({ format: "vuora-settings", settings: { searchFixerEnabled: true } })],
      ["a missing settings object", JSON.stringify({ format: "vuora-settings", version: 1 })],
      ["a settings array", JSON.stringify({ format: "vuora-settings", version: 1, settings: [] })],
      ["an empty settings object", file({})],
      ["a null settings object", JSON.stringify({ format: "vuora-settings", version: 1, settings: null })],
      ["a version written as a string", file({ searchFixerEnabled: true }).replace('"version":1', '"version":"1"')],
    ]) {
      it(name, () => {
        assert.throws(() => B.parse(text), rejected);
      });
    }
  });

  describe("the setting keys", () => {
    for (const key of ["settingsSyncEnabled", "_settingsSyncState", "notebookLmAccountIndex", "notebookLmAccountsCache", "unknownKey"]) {
      it(`${key} is not part of the backup`, () => {
        assert.throws(() => B.parse(file({ [key]: true })), rejected);
      });
    }

    it("a prototype key", () => {
      const text = '{"format":"vuora-settings","version":1,"settings":{"__proto__":{"polluted":true}}}';

      assert.throws(() => B.parse(text), rejected);
      assert.equal({}.polluted, undefined);
    });

    it("one bad key among good ones", () => {
      assert.throws(() => B.parse(file({ searchFixerEnabled: true, unknownKey: 1 })), rejected);
    });
  });

  describe("an on/off setting", () => {
    it("true", () => {
      assert.deepEqual(B.parse(file({ searchFixerEnabled: true })), { searchFixerEnabled: true });
    });

    it("false", () => {
      assert.deepEqual(B.parse(file({ volumeBoosterEnabled: false })), { volumeBoosterEnabled: false });
    });

    for (const [name, value] of [["a string", "true"], ["a number", 1], ["null", null]]) {
      it(`${name} instead of a boolean`, () => {
        assert.throws(() => B.parse(file({ searchFixerEnabled: value })), rejected);
      });
    }

    it("the picker hash flag", () => {
      assert.deepEqual(B.parse(file({ colorPickerHexHash: false })), { colorPickerHexHash: false });
    });

    it("the picker hash flag as a string", () => {
      assert.throws(() => B.parse(file({ colorPickerHexHash: "false" })), rejected);
    });
  });

  describe("a feature group", () => {
    it("a partial group is completed with the defaults", () => {
      const result = B.parse(file({ xCleanerFeatures: { imageDownload: true } }));

      assert.deepEqual(result.xCleanerFeatures, G.XCleaner.mergeFeatures({ imageDownload: true }));
    });

    it("a non-boolean flag", () => {
      assert.throws(() => B.parse(file({ searchFixerFeatures: { hideComments: "false" } })), rejected);
    });

    it("an unknown feature name", () => {
      assert.throws(() => B.parse(file({ searchFixerFeatures: { unknown: true } })), rejected);
    });

    it("an array instead of an object", () => {
      assert.throws(() => B.parse(file({ tiktokCleanerFeatures: [] })), rejected);
    });

    it("null instead of an object", () => {
      assert.throws(() => B.parse(file({ instagramCleanerFeatures: null })), rejected);
    });

    it("the retired connection monitor is dropped and the rest is kept", () => {
      const result = B.parse(file({ searchFixerFeatures: { connectionMonitor: true, hideComments: true, broadcastClock: true } }));

      assert.deepEqual(result.searchFixerFeatures,
        { ...G.SearchFixer.DEFAULT_FEATURES, hideComments: true, broadcastClock: true });
    });

    it("the retired connection monitor with a non-boolean value", () => {
      assert.throws(() => B.parse(file({ searchFixerFeatures: { connectionMonitor: "true" } })), rejected);
    });

    it("the retired connection monitor in another group", () => {
      assert.throws(() => B.parse(file({ xCleanerFeatures: { connectionMonitor: true } })), rejected);
    });

    it("Wikipedia's panel and width features are independent", () => {
      const result = B.parse(file({ wikipediaFeatures: { hideAppearance: true, narrowContent: true } }));

      assert.deepEqual(result.wikipediaFeatures,
        { ...G.WikipediaReader.DEFAULT_FEATURES, hideAppearance: true, narrowContent: true });
      assert.equal(result.wikipediaFeatures.readableLayout, true);
    });
  });

  describe("a numeric setting", () => {
    for (const value of [0, 4, 5, 6]) {
      it(`grid items ${value}`, () => {
        assert.deepEqual(B.parse(file({ searchFixerGridItems: value })), { searchFixerGridItems: value });
      });
    }

    it("grid items that are not an allowed count", () => {
      assert.throws(() => B.parse(file({ searchFixerGridItems: 8 })), rejected);
    });

    it("gamma at the lower bound", () => {
      assert.deepEqual(B.parse(file({ videoGammaValue: 0.3 })), { videoGammaValue: 0.3 });
    });

    it("gamma at the upper bound", () => {
      assert.deepEqual(B.parse(file({ videoGammaValue: 3 })), { videoGammaValue: 3 });
    });

    it("gamma above the upper bound", () => {
      assert.throws(() => B.parse(file({ videoGammaValue: 999 })), rejected);
    });

    it("gamma below the lower bound", () => {
      assert.throws(() => B.parse(file({ videoGammaValue: 0.2 })), rejected);
    });

    it("a gain at the maximum", () => {
      assert.deepEqual(B.parse(file({ volumeBoosterLastGain: 300 })), { volumeBoosterLastGain: 300 });
    });

    it("a gain over the maximum", () => {
      assert.throws(() => B.parse(file({ volumeBoosterLastGain: 301 })), rejected);
    });

    it("a gain at the minimum", () => {
      assert.deepEqual(B.parse(file({ volumeBoosterLastGain: 0 })), { volumeBoosterLastGain: 0 });
    });

    it("a gain under the minimum", () => {
      assert.throws(() => B.parse(file({ volumeBoosterLastGain: -1 })), rejected);
    });

    it("a loupe size at the minimum", () => {
      assert.deepEqual(B.parse(file({ loupeSize: 150 })), { loupeSize: 150 });
    });

    it("a loupe size at the maximum", () => {
      assert.deepEqual(B.parse(file({ loupeSize: 1000 })), { loupeSize: 1000 });
    });

    it("a loupe size over the maximum", () => {
      assert.throws(() => B.parse(file({ loupeSize: 1001 })), rejected);
    });

    it("a loupe size that is not a step", () => {
      assert.throws(() => B.parse(file({ loupeSize: 151 })), rejected);
    });

    it("a number that is not finite", () => {
      assert.throws(() => B.parse('{"format":"vuora-settings","version":1,"settings":{"loupeSize":1e999}}'), rejected);
    });

    it("a loupe size under the minimum", () => {
      assert.throws(() => B.parse(file({ loupeSize: 50 })), rejected);
    });

    it("a loupe zoom outside the range", () => {
      assert.throws(() => B.parse(file({ loupeZoom: 99 })), rejected);
    });

    it("a number as a string", () => {
      assert.throws(() => B.parse(file({ loupeSize: "220" })), rejected);
    });

    it("null instead of a number", () => {
      assert.throws(() => B.parse(file({ volumeBoosterEqPreamp: null })), rejected);
    });
  });

  describe("a choice setting", () => {
    it("a known fill mode", () => {
      assert.deepEqual(B.parse(file({ videoFillMode: "stretch" })), { videoFillMode: "stretch" });
    });

    it("an unknown fill mode", () => {
      assert.throws(() => B.parse(file({ videoFillMode: "bogus" })), rejected);
    });

    it("an unknown fill target", () => {
      assert.throws(() => B.parse(file({ videoFillTarget: "bogus" })), rejected);
    });

    it("an unknown equalizer preset", () => {
      assert.throws(() => B.parse(file({ volumeBoosterEqPreset: "bogus" })), rejected);
    });

    it("an unknown picker format", () => {
      assert.throws(() => B.parse(file({ colorPickerDefaultFormat: "cmyk" })), rejected);
    });

    it("an unknown popup tab", () => {
      assert.throws(() => B.parse(file({ popupLastTab: "bogus" })), rejected);
    });

    it("a choice that is not a string", () => {
      assert.throws(() => B.parse(file({ videoFillMode: 1 })), rejected);
    });
  });

  describe("the equalizer gains", () => {
    it("ten gains within range", () => {
      const gains = [1, 2, 3, 4, 5, -1, -2, -3, -4, -5];

      assert.deepEqual(B.parse(file({ volumeBoosterEqGains: gains })).volumeBoosterEqGains, gains);
    });

    it("too few bands", () => {
      assert.throws(() => B.parse(file({ volumeBoosterEqGains: [1] })), rejected);
    });

    it("a gain outside the range", () => {
      assert.throws(() => B.parse(file({ volumeBoosterEqGains: [99, 0, 0, 0, 0, 0, 0, 0, 0, 0] })), rejected);
    });

    it("a gain that is not a number", () => {
      assert.throws(() => B.parse(file({ volumeBoosterEqGains: ["1", 0, 0, 0, 0, 0, 0, 0, 0, 0] })), rejected);
    });
  });

  describe("the excluded channel list", () => {
    it("a list of valid entries", () => {
      const list = [{ key: "@example", name: "Example" }];

      assert.deepEqual(B.parse(file({ searchFixerBlockedChannels: list })).searchFixerBlockedChannels, list);
    });

    it("an empty list", () => {
      assert.deepEqual(B.parse(file({ searchFixerBlockedChannels: [] })), { searchFixerBlockedChannels: [] });
    });

    it("an entry without a name", () => {
      assert.throws(() => B.parse(file({ searchFixerBlockedChannels: [{ key: "@example" }] })), rejected);
    });

    it("an entry that is not an object", () => {
      assert.throws(() => B.parse(file({ searchFixerBlockedChannels: ["@example"] })), rejected);
    });

    it("an entry whose key is not a channel", () => {
      assert.throws(() => B.parse(file({ searchFixerBlockedChannels: [{ key: "", name: "Empty" }] })), rejected);
    });
  });

  describe("the color history", () => {
    it("entries are normalized to lower-case six-digit colors", () => {
      const result = B.parse(file({ colorPickerHistory: [{ hex: "#ABC", ts: 5 }] }));

      assert.deepEqual(result.colorPickerHistory, [{ hex: "#aabbcc", ts: 5 }]);
    });

    for (const ts of [0, 1234, 8640000000000000, 8640000000000001, Number.MAX_VALUE]) {
      it(`a legacy timestamp ${ts} is kept`, () => {
        assert.deepEqual(B.parse(file({ colorPickerHistory: [{ hex: "#123456", ts }] })).colorPickerHistory, [{ hex: "#123456", ts }]);
      });
    }

    for (const [name, ts] of [["a negative number", -1], ["null", null], ["a string", "1234"], ["a missing value", undefined]]) {
      it(`a timestamp that is ${name}`, () => {
        assert.throws(() => B.parse(file({ colorPickerHistory: [{ hex: "#123456", ts }] })), rejected);
      });
    }

    it("an invalid color", () => {
      assert.throws(() => B.parse(file({ colorPickerHistory: [{ hex: "oops", ts: 1 }] })), rejected);
    });

    it("a color that is not a string", () => {
      assert.throws(() => B.parse(file({ colorPickerHistory: [{ hex: 123456, ts: 1 }] })), rejected);
    });

    it("exactly the history limit", () => {
      const list = Array.from({ length: G.ColorPicker.HISTORY_LIMIT }, (_, i) => ({ hex: "#" + i.toString(16).padStart(6, "0"), ts: i }));

      assert.equal(B.parse(file({ colorPickerHistory: list })).colorPickerHistory.length, G.ColorPicker.HISTORY_LIMIT);
    });

    it("one more than the history limit", () => {
      const list = Array.from({ length: G.ColorPicker.HISTORY_LIMIT + 1 }, (_, i) => ({ hex: "#" + i.toString(16).padStart(6, "0"), ts: i }));

      assert.throws(() => B.parse(file({ colorPickerHistory: list })), rejected);
    });
  });

  describe("the remembered sub-tabs", () => {
    it("a known tab with a sub-tab id", () => {
      assert.deepEqual(B.parse(file({ popupLastSubTab: { tune: "video" } })), { popupLastSubTab: { tune: "video" } });
    });

    it("an unknown tab name", () => {
      assert.throws(() => B.parse(file({ popupLastSubTab: { __bad: "video" } })), rejected);
    });

    it("an empty sub-tab id", () => {
      assert.throws(() => B.parse(file({ popupLastSubTab: { tune: "" } })), rejected);
    });

    it("a sub-tab id of exactly 100 characters", () => {
      const id = "a".repeat(100);

      assert.deepEqual(B.parse(file({ popupLastSubTab: { tune: id } })), { popupLastSubTab: { tune: id } });
    });

    it("a sub-tab id of 101 characters", () => {
      assert.throws(() => B.parse(file({ popupLastSubTab: { tune: "a".repeat(101) } })), rejected);
    });

    it("a sub-tab id that is not a string", () => {
      assert.throws(() => B.parse(file({ popupLastSubTab: { tune: 1 } })), rejected);
    });
  });

  describe("the YouTube player settings", () => {
    const defaults = () => JSON.parse(JSON.stringify(G.SearchFixer.PLAYER_CONTROLS.DEFAULT_SETTINGS));

    it("the default settings", () => {
      assert.deepEqual(B.parse(file({ youtubePlayerSettings: defaults() })).youtubePlayerSettings, defaults());
    });

    it("a partial object that normalization would complete", () => {
      assert.throws(() => B.parse(file({ youtubePlayerSettings: { latency: { enabled: true } } })), rejected);
    });

    it("a value that normalization would change", () => {
      const settings = defaults();
      settings.latency.enabled = "yes";

      assert.throws(() => B.parse(file({ youtubePlayerSettings: settings })), rejected);
    });

    it("an array instead of an object", () => {
      assert.throws(() => B.parse(file({ youtubePlayerSettings: [] })), rejected);
    });
  });

  describe("the Wikipedia appearance", () => {
    const appearance = { theme: "sepia", font: "line-seed-jp", fontSize: 22, contentWidth: 800 };

    it("a partial appearance is completed with the defaults", () => {
      const result = B.parse(file({ wikipediaAppearance: appearance }));

      assert.deepEqual(result.wikipediaAppearance, { ...G.WikipediaReader.DEFAULT_APPEARANCE, ...appearance });
    });

    it("the line height and editor theme", () => {
      const result = B.parse(file({ wikipediaAppearance: { ...G.WikipediaReader.DEFAULT_APPEARANCE, theme: "one-dark", lineHeight: 1.55 } }));

      assert.equal(result.wikipediaAppearance.theme, "one-dark");
      assert.equal(result.wikipediaAppearance.lineHeight, 1.55);
    });

    for (const patch of [{ theme: "unknown" }, { font: "unknown" }, { fontSize: 13 }, { contentWidth: 1201 }, { tracking: true },
      { headingFont: "unknown" }, { linkStyle: "unknown" }, { coverImage: "unknown" }, { borderRadius: "unknown" }, { articleStyle: "unknown" }]) {
      it(`an invalid appearance ${JSON.stringify(patch)}`, () => {
        assert.throws(() => B.parse(file({ wikipediaAppearance: { ...appearance, ...patch } })), rejected);
      });
    }
  });

  describe("a partial file", () => {
    it("returns only the given keys", () => {
      assert.deepEqual(B.parse(file({ searchFixerEnabled: false })), { searchFixerEnabled: false });
    });
  });
});

describe("SettingsBackup.stringify", () => {
  const exported = (stored = {}, version = "1.2.3") => JSON.parse(B.stringify(stored, version));

  describe("the envelope", () => {
    it("format, version, and extension version", () => {
      const data = exported({}, "9.8.7");

      assert.equal(data.format, "vuora-settings");
      assert.equal(data.version, 1);
      assert.equal(data.extensionVersion, "9.8.7");
    });

    it("an ISO export time", () => {
      const data = exported();

      assert.equal(new Date(data.exportedAt).toISOString(), data.exportedAt);
    });

    it("indented with two spaces", () => {
      assert.match(B.stringify({}, "1"), /^\{\n {2}"format": "vuora-settings"/);
    });
  });

  describe("the settings it includes", () => {
    it("every backup key even when nothing is stored", () => {
      assert.deepEqual(Object.keys(exported().settings), [...B.keys]);
    });

    it("every settings schema entry", () => {
      const keys = Object.keys(exported().settings);

      assert.deepEqual(G.SettingsSchema.map((s) => s.storageKey).filter((key) => !keys.includes(key)), []);
    });

    for (const key of ["settingsSyncEnabled", "_settingsSyncState", "notebookLmAccountIndex", "notebookLmAccountsCache"]) {
      it(`${key} stays out`, () => {
        const data = exported({ [key]: { secret: true } });

        assert.equal(Object.hasOwn(data.settings, key), false);
        assert.equal(JSON.stringify(data).includes("secret"), false);
      });
    }

    it("a stored value wins over the fallback", () => {
      assert.equal(exported({ searchFixerEnabled: true }).settings.searchFixerEnabled, true);
    });

    it("a missing master toggle falls back to off", () => {
      assert.equal(exported().settings.xCleanerEnabled, false);
    });

    it("a missing picker hash flag falls back to on", () => {
      assert.equal(exported().settings.colorPickerHexHash, true);
    });

    it("a missing feature group falls back to its defaults", () => {
      assert.deepEqual(exported().settings.searchFixerFeatures, G.SearchFixer.DEFAULT_FEATURES);
    });

    it("a missing gain falls back to the default gain", () => {
      assert.equal(exported().settings.volumeBoosterLastGain, G.VolumeBooster.DEFAULT);
    });

    it("a missing equalizer falls back to ten flat bands", () => {
      assert.deepEqual(exported().settings.volumeBoosterEqGains, Array(10).fill(0));
    });
  });

  describe("normalization on export", () => {
    it("a partial feature group is completed", () => {
      const data = exported({ xCleanerFeatures: { imageDownload: true } });

      assert.deepEqual(data.settings.xCleanerFeatures, G.XCleaner.mergeFeatures({ imageDownload: true }));
    });

    it("the retired connection monitor is dropped", () => {
      const data = exported({ searchFixerFeatures: { connectionMonitor: true, hideComments: true } });

      assert.deepEqual(data.settings.searchFixerFeatures, { ...G.SearchFixer.DEFAULT_FEATURES, hideComments: true });
    });

    it("a legacy timestamp outside the Date range survives", () => {
      const history = [{ hex: "#123456", ts: 8640000000000001 }];

      assert.deepEqual(exported({ colorPickerHistory: history }).settings.colorPickerHistory, history);
    });

    it("a partial Wikipedia appearance is completed", () => {
      const data = exported({ wikipediaAppearance: { theme: "sepia", font: "line-seed-jp", fontSize: 22, contentWidth: 800 } });

      assert.deepEqual(data.settings.wikipediaAppearance,
        { ...G.WikipediaReader.DEFAULT_APPEARANCE, theme: "sepia", font: "line-seed-jp", fontSize: 22, contentWidth: 800 });
    });
  });

  describe("a stored value that must be refused", () => {
    for (const [name, stored] of [
      ["a string for a toggle", { searchFixerEnabled: "true" }],
      ["a gamma out of range", { videoGammaValue: 999 }],
      ["a feature flag that is not a boolean", { searchFixerFeatures: { hideComments: "false" } }],
      ["too few equalizer bands", { volumeBoosterEqGains: [1] }],
      ["a history color that is not a color", { colorPickerHistory: [{ hex: "oops", ts: 1 }] }],
      ["a negative history timestamp", { colorPickerHistory: [{ hex: "#123456", ts: -1 }] }],
      ["a sub-tab entry for an unknown tab", { popupLastSubTab: { __bad: "video" } }],
      ["an invalid appearance value", { wikipediaAppearance: { theme: "unknown" } }],
      ["null for a toggle", { searchFixerEnabled: null }],
      ["an explicitly undefined toggle", { searchFixerEnabled: undefined }],
    ]) {
      it(name, () => {
        assert.throws(() => B.stringify(stored, "1.2.3"), rejected);
      });
    }
  });

  describe("the round trip", () => {
    const stored = {
      searchFixerEnabled: true, searchFixerFeatures: { hideComments: true }, xCleanerFeatures: { imageDownload: true },
      volumeBoosterEqGains: [1, 2, 3, 4, 5, -1, -2, -3, -4, -5],
      searchFixerBlockedChannels: [{ key: "@example", name: "Example" }],
      colorPickerHistory: [{ hex: "#123456", ts: 1234 }], popupLastTab: "settings",
      wikipediaEnabled: true, wikipediaFeatures: { imageViewer: false },
      wikipediaAppearance: { theme: "sepia", font: "line-seed-jp", fontSize: 22, contentWidth: 800 },
    };

    it("what was stored comes back", () => {
      const result = B.parse(B.stringify(stored, "1.2.3"));

      assert.deepEqual(result, {
        ...B.parse(B.stringify({}, "1.2.3")),
        searchFixerEnabled: true,
        searchFixerFeatures: { ...G.SearchFixer.DEFAULT_FEATURES, hideComments: true },
        xCleanerFeatures: { ...G.XCleaner.DEFAULT_FEATURES, imageDownload: true },
        volumeBoosterEqGains: [1, 2, 3, 4, 5, -1, -2, -3, -4, -5],
        searchFixerBlockedChannels: [{ key: "@example", name: "Example" }],
        colorPickerHistory: [{ hex: "#123456", ts: 1234 }], popupLastTab: "settings",
        wikipediaEnabled: true, wikipediaFeatures: { ...G.WikipediaReader.DEFAULT_FEATURES, imageViewer: false },
        wikipediaAppearance: { ...G.WikipediaReader.DEFAULT_APPEARANCE, theme: "sepia", font: "line-seed-jp", fontSize: 22, contentWidth: 800 },
      });
    });

    it("everything missing returns as its default", () => {
      const result = B.parse(B.stringify({}, "1.2.3"));

      assert.equal(result.xCleanerEnabled, false);
      assert.equal(result.volumeBoosterEnabled, false);
    });

    it("exporting the parsed result again changes nothing", () => {
      const result = B.parse(B.stringify(stored, "1.2.3"));

      assert.deepEqual(B.parse(B.stringify(result, "1.2.3")), result);
    });
  });
});

describe("SettingsBackup NG words", () => {
  const key = G.StorageKeys.SEARCH_FIXER_NG_WORDS;

  it("round-trips the array and reports its count", () => {
    const record = B.parse(B.stringify({ [key]: ["apex", "/foo/i"] }, "1.0.0"));
    assert.deepEqual(record[key], ["apex", "/foo/i"]);
    assert.deepEqual(B.summarize({ [key]: record[key] }), [{ id: "ngWords", count: 2 }]);
  });

  it("rejects values that normalization would change", () => {
    const tooMany = Array.from({ length: G.SearchFixer.NG_WORDS_MAX_LINES + 1 }, (_, i) => `${i}`);
    for (const value of ["apex", [1], [""], [" a "], ["a", "a"], tooMany]) {
      assert.throws(() => B.parse(file({ [key]: value })), rejected);
    }
  });
});

describe("SettingsBackup.diagnose", () => {
  it("splits the failure kinds", () => {
    assert.deepEqual(
      ["{", "[]", JSON.stringify({ format: "other", version: 1 }), JSON.stringify({ format: "vuora-settings", version: 2 }), file({})].map(B.diagnose),
      ["json", "invalid", "invalid", "version", "invalid"],
    );
  });
});

describe("SettingsBackup.summarize", () => {
  it("counts enabled feature flags and omits absent items", () => {
    const items = B.summarize({ [G.StorageKeys.SEARCH_FIXER_FEATURES]: { a: true, b: false, c: true } });
    assert.deepEqual(items, [{ id: "youtube", on: 2, total: 3 }]);
  });

  it("reports tune, equalizer, blocked channels, history and Amazon; an empty record gives nothing", () => {
    const S = G.StorageKeys;
    const items = B.summarize({
      [S.VOLUME_BOOSTER_LAST_GAIN]: 2,
      [S.VOLUME_BOOSTER_EQ_PRESET]: "flat",
      [S.SEARCH_FIXER_BLOCKED_CHANNELS]: ["a", "b"],
      [S.COLOR_PICKER_HISTORY]: [{ hex: "#ff8000", ts: 1 }],
      [S.AMAZON_DELIVERY_TOTAL_ENABLED]: true,
      [S.AMAZON_RANKING_JUMP_ENABLED]: false,
      [S.AMAZON_MERCHANT_INFO_ENABLED]: true,
    });
    assert.deepEqual(items, [
      { id: "amazon", on: 2, total: 3 }, { id: "tune" }, { id: "eq" },
      { id: "blocked", count: 2 }, { id: "history", count: 1 },
    ]);
    assert.deepEqual(B.summarize({}), []);
  });
});
