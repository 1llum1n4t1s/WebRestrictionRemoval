"use strict";
// 設定同期（src/background/settings-sync.js）を、偽の chrome.storage（local / sync）と偽の時計・タイマーで確かめる。
// 実装は即時関数でクロージャに閉じているため、公開境界（storage の変更通知・storage の内容・enqueueSettingsWrite）だけを見る。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const G = require("./_load-actions");
const K = G.StorageKeys;
const PREFIX = "vuora.settings.v2.";
// 毎テストの再コンパイルを避けるため、ファイル単位でコンパイル済みの Script を使い回す（評価は新しい context で行う）。
const script = new vm.Script(fs.readFileSync(path.join(__dirname, "../src/background/settings-sync.js"), "utf8"));
const copy = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };

const host = (local = {}, remote = {}, options = {}) => {
  const state = { local: copy(local), sync: copy(remote) };
  const listeners = [];
  const timers = new Map();
  const delays = [];
  const warnings = [];
  let id = 0;
  let uuid = 0;
  let now = options.now || 1000;
  let reads = 0;
  let writes = 0;
  let fail = false;
  let beforeUpload;
  let afterRemove;
  let beforeRead;
  let beforeLocalSet;
  const emit = (changes, area) => {
    // Chrome/Firefox とも、set の完了後に onChanged が届くケースを扱う。
    setImmediate(() => listeners.forEach((fn) => fn(copy(changes), area)));
  };
  const set = (name, values) => {
    const changes = {};
    for (const [key, value] of Object.entries(values)) {
      if (JSON.stringify(state[name][key]) === JSON.stringify(value)) continue;
      changes[key] = { oldValue: copy(state[name][key]), newValue: copy(value) };
      state[name][key] = copy(value);
    }
    if (Object.keys(changes).length) emit(changes, name);
  };
  const area = (name) => ({
    async get(keys) {
      if (name === "local" && beforeRead) await beforeRead(keys);
      if (name === "sync") reads++;
      return Object.fromEntries((keys == null ? Object.keys(state[name]) : Array.isArray(keys) ? keys : [keys])
        .filter((key) => key in state[name]).map((key) => [key, copy(state[name][key])]));
    },
    async set(values) {
      const data = copy(values);
      if (name === "local" && beforeLocalSet) await beforeLocalSet(data);
      if (name === "sync") {
        writes++;
        if (beforeUpload) await beforeUpload();
        if (fail) throw new Error("quota");
        const all = { ...state.sync, ...data };
        const sizes = Object.entries(all).map(([key, value]) => Buffer.byteLength(key + JSON.stringify(value)));
        if (sizes.length > 512 || sizes.some((n) => n > 8192) || sizes.reduce((a, b) => a + b, 0) > 102400) {
          throw new Error("quota");
        }
      }
      set(name, data);
    },
    async remove(keys) {
      const changes = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        if (!(key in state[name])) continue;
        changes[key] = { oldValue: state[name][key] };
        delete state[name][key];
      }
      if (Object.keys(changes).length) emit(changes, name);
      if (name === "local" && afterRemove) await afterRemove(keys);
    },
  });
  const storage = { local: area("local"), sync: area("sync"), onChanged: { addListener: (fn) => listeners.push(fn) } };
  const sandbox = {
    chrome: { storage }, StorageKeys: K, SettingsSchema: G.SettingsSchema,
    SearchFixer: G.SearchFixer, InstagramCleaner: G.InstagramCleaner,
    TikTokCleaner: G.TikTokCleaner, XCleaner: G.XCleaner, WikipediaReader: G.WikipediaReader, VolumeBooster: G.VolumeBooster,
    VideoGamma: G.VideoGamma, VideoFill: G.VideoFill, Loupe: G.Loupe, ColorPicker: G.ColorPicker,
    Date: { now: () => now }, crypto: { randomUUID: () => `${options.device || "A"}-${++uuid}` },
    console: { warn: (...args) => warnings.push(args) },
    setTimeout: (fn, delay) => { delays.push(delay); timers.set(++id, fn); return id; },
    clearTimeout: (key) => timers.delete(key),
  };
  script.runInNewContext(sandbox);
  const tick = async () => {
    await settle();
    const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach((fn) => fn());
    await settle();
  };
  return { state, storage, tick, delays, warnings, reads: () => reads, writes: () => writes,
    enqueueWrite: (operation) => sandbox.enqueueSettingsWrite(operation), pendingTimers: () => timers.size,
    now: (value) => { now = value; }, receive: async (values) => { set("sync", values); await settle(); },
    edit: async (values) => { await storage.local.set(values); await settle(); },
    fail: (value) => { fail = value; }, beforeUpload: (fn) => { beforeUpload = fn; },
    afterRemove: (fn) => { afterRemove = fn; },
    beforeRead: (fn) => { beforeRead = fn; },
    beforeLocalSet: (fn) => { beforeLocalSet = fn; } };
};
const records = (h) => h.state.local[K.SETTINGS_SYNC_STATE].records;
const entry = (id, value, stamp) => ({ [PREFIX + id]: { version: 2, items: { [id]: { value, stamp } } } });
const entryIn = (bucket, id, record) => ({ [PREFIX + bucket]: { version: 2, items: { [id]: record } } });
const peers = async (values = {}) => {
  const a = host({ settingsSyncEnabled: true, ...values }, {}, { device: "A" });
  await a.tick();
  const b = host({ settingsSyncEnabled: true, ...values }, a.state.sync, { device: "B" });
  await b.tick();
  return [a, b];
};
const exchange = async (a, b) => {
  for (let i = 0; i < 3; i++) {
    const av = copy(a.state.sync), bv = copy(b.state.sync);
    await a.receive(bv); await b.receive(av);
    await a.tick(); await b.tick();
  }
};
const FEATURE_GROUPS = [[K.SEARCH_FIXER_FEATURES, G.SearchFixer], [K.INSTAGRAM_CLEANER_FEATURES, G.InstagramCleaner],
  [K.TIKTOK_CLEANER_FEATURES, G.TikTokCleaner], [K.X_CLEANER_FEATURES, G.XCleaner], [K.WIKIPEDIA_FEATURES, G.WikipediaReader]];

describe("SettingsSync", () => {
  describe("while sync is off", () => {
    it("nothing is read or written and a remote change is not applied", async () => {
      const h = host({ searchFixerEnabled: false }); await h.tick();
      await h.receive(entry("searchFixerEnabled", true, [2000, 0, "B"])); await h.tick();

      assert.equal(h.reads(), 0);
      assert.equal(h.writes(), 0);
      assert.equal(h.state.local.searchFixerEnabled, false);
    });

    it("the status is recorded as off after turning sync off", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();

      await h.edit({ settingsSyncEnabled: false }); await h.tick();

      assert.equal(h.state.local[K.SETTINGS_SYNC_STATUS], "off");
    });
  });

  describe("NG words", () => {
    const key = K.SEARCH_FIXER_NG_WORDS;

    it("an edited list reaches the other device and is not written back again", async () => {
      const [a, b] = await peers({ [key]: [] });
      a.now(5000); await a.edit({ [key]: ["apex", "/foo/"] }); await a.tick();
      await exchange(a, b);
      assert.deepEqual(b.state.local[key], ["apex", "/foo/"]);
      const saved = copy([records(a), records(b)]); const writes = [a.writes(), b.writes()];

      await exchange(a, b);

      assert.deepEqual([records(a), records(b)], saved);
      assert.deepEqual([a.writes(), b.writes()], writes);
    });

    it("a device that updates later, with no list yet, does not overwrite the other device with an empty one", async () => {
      const [a, b] = await peers();
      a.now(5000); await a.edit({ [key]: ["apex"] }); await a.tick();
      b.now(9000); await b.tick();

      await exchange(a, b);

      assert.deepEqual([a.state.local[key], b.state.local[key]], [["apex"], ["apex"]]);
    });

    it("a malformed remote value is ignored", async () => {
      const h = host({ settingsSyncEnabled: true, [key]: ["keep"] }); await h.tick();

      await h.receive(entry(key, ["a", "a"], [2000, 0, "B"])); await h.tick();

      assert.deepEqual(h.state.local[key], ["keep"]);
    });
  });

  describe("joining", () => {
    const joining = () => host({ settingsSyncEnabled: true, searchFixerEnabled: false,
      notebookLmAccountIndex: 2, notebookLmAccountsCache: { secret: true }, colorPickerHistory: [1] },
    { ...entry("searchFixerEnabled", true, [2000, 0, "B"]), ...entry("notebookLmAccountIndex", 9, [3000, 0, "B"]) });

    it("the cloud value wins over the existing local value", async () => {
      const h = joining(); await h.tick();

      assert.equal(h.state.local.searchFixerEnabled, true);
    });

    it("a device-only key is neither replaced nor recorded", async () => {
      const h = joining(); await h.tick();

      assert.equal(h.state.local.notebookLmAccountIndex, 2);
      const text = JSON.stringify(records(h));
      const recorded = [K.NOTEBOOK_LM_ACCOUNTS_CACHE, K.NOTEBOOK_LM_ACCOUNT_INDEX, K.COLOR_PICKER_HISTORY, K.SETTINGS_SYNC_ENABLED]
        .filter((key) => text.includes(key));
      assert.deepEqual(recorded, []);
    });

    it("a late change notification does not stamp the records again", async () => {
      const h = joining(); await h.tick();
      const saved = copy(records(h)); const writes = h.writes();

      await h.tick(); await h.tick();

      assert.deepEqual(records(h), saved);
      assert.equal(h.writes(), writes);
    });

    it("the first status after a successful run is ready", async () => {
      const h = joining(); await h.tick();

      assert.equal(h.state.local[K.SETTINGS_SYNC_STATUS], "ready");
    });

    it("a legacy prototype value is migrated once", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }, { "vuora.settings.v1.loupeSize": { value: 400 } });
      await h.tick();

      assert.equal(h.state.local.loupeSize, 400);
      assert.equal(h.state.sync[PREFIX + "loupeSize"].items.loupeSize.value, 400);
    });

    it("the legacy key is removed from the cloud", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }, { "vuora.settings.v1.loupeSize": { value: 400 } });
      await h.tick();

      assert.equal(h.state.sync["vuora.settings.v1.loupeSize"], undefined);
    });

    it("a legacy removed marker drops the local value", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }, { "vuora.settings.v1.loupeSize": { removed: true } });
      await h.tick();

      assert.equal(h.state.local.loupeSize, undefined);
    });
  });

  describe("last writer wins", () => {
    it("the later edit wins on both devices", async () => {
      const [a, b] = await peers({ loupeSize: 220 });
      a.now(2000); await a.edit({ loupeSize: 400 });
      b.now(3000); await b.edit({ loupeSize: 600 });
      await b.tick(); await a.tick();

      await exchange(a, b);

      assert.equal(a.state.local.loupeSize, 600);
      assert.equal(b.state.local.loupeSize, 600);
    });

    it("the loser's record is replaced by the winner's record", async () => {
      const [a, b] = await peers({ loupeSize: 220 });
      a.now(2000); await a.edit({ loupeSize: 400 });
      b.now(3000); await b.edit({ loupeSize: 600 });
      await b.tick(); await a.tick();
      const winner = copy(records(b).loupeSize);

      await exchange(a, b);

      assert.deepEqual(records(a).loupeSize, winner);
      assert.deepEqual(records(b).loupeSize, winner);
    });

    it("the same time and counter fall back to the device id", async () => {
      const [a, b] = await peers({ loupeSize: 220 });
      await a.edit({ loupeSize: 400 }); await b.edit({ loupeSize: 600 });
      await a.tick(); await b.tick();

      await exchange(a, b);

      assert.equal(a.state.local.loupeSize, 600);
      assert.equal(b.state.local.loupeSize, 600);
    });

    it("an older value that arrives late does not win", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      await h.receive(entry("loupeSize", 300, [5000, 0, "B"])); await h.tick();

      await h.receive(entry("loupeSize", 700, [4000, 0, "B"])); await h.tick();

      assert.equal(h.state.local.loupeSize, 300);
    });

    it("the same stamp with a different payload picks the larger payload (received second)", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      await h.receive(entry("loupeSize", 300, [5000, 0, "B"])); await h.tick();

      await h.receive(entry("loupeSize", 700, [5000, 0, "B"])); await h.tick();

      assert.equal(h.state.local.loupeSize, 700);
    });

    it("the same stamp with a different payload picks the larger payload (received first)", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      await h.receive(entry("loupeSize", 700, [5000, 0, "B"])); await h.tick();

      await h.receive(entry("loupeSize", 300, [5000, 0, "B"])); await h.tick();

      assert.equal(h.state.local.loupeSize, 700);
    });

    describe("the logical clock", () => {
      const clocked = async () => {
        const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
        await h.receive(entry("loupeSize", 300, [5000, 7, "B"])); await h.tick();
        return h;
      };

      it("the first edit after a received record continues its counter", async () => {
        const h = await clocked();

        h.now(100); await h.edit({ loupeSize: 400 });

        assert.deepEqual(records(h).loupeSize.stamp.slice(0, 2), [5000, 8]);
      });

      it("a second edit with the wall clock still behind keeps counting", async () => {
        const h = await clocked();
        h.now(100); await h.edit({ loupeSize: 400 });

        h.now(50); await h.edit({ loupeSize: 500 });

        assert.deepEqual(records(h).loupeSize.stamp.slice(0, 2), [5000, 9]);
      });

      it("a wall clock ahead of the logical clock restarts the counter", async () => {
        const h = await clocked();

        h.now(9000); await h.edit({ loupeSize: 400 });

        assert.deepEqual(records(h).loupeSize.stamp.slice(0, 2), [9000, 0]);
      });

      it("the clock survives turning sync off and restarting", async () => {
        const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
        await h.receive(entry("loupeSize", 400, [5000, 2, "B"])); await h.tick();
        await h.edit({ settingsSyncEnabled: false });
        const restarted = host(h.state.local, {}, { now: 10 }); await restarted.tick();
        await restarted.edit({ settingsSyncEnabled: true }); await restarted.tick();

        await restarted.edit({ loupeSize: 600 });

        assert.deepEqual(records(restarted).loupeSize.stamp.slice(0, 2), [5000, 3]);
      });
    });

    it("three devices with duplicate and reordered deliveries converge", async () => {
      const [a, b] = await peers({ loupeSize: 220, videoGammaValue: 1 });
      const c = host({ settingsSyncEnabled: true }, a.state.sync, { device: "C" }); await c.tick();
      const hs = [a, b, c];
      for (let i = 0; i < 12; i++) {
        const h = hs[i % 3]; h.now(2000 + i);
        await h.edit(i % 2 ? { loupeSize: 300 + i * 10 } : { videoGammaValue: 1 + i / 10 });
        await h.tick();
      }
      const snapshots = hs.map((h) => copy(h.state.sync));
      for (const h of hs) {
        for (const data of [...snapshots].reverse()) await h.receive(data);
        await h.receive(snapshots[0]); await h.tick();
      }

      await exchange(a, b); await exchange(b, c); await exchange(a, c);

      for (const h of hs) {
        assert.equal(h.state.local.loupeSize, 410);
        assert.equal(h.state.local.videoGammaValue, 2);
        assert.deepEqual(records(h), records(a));
      }
    });
  });

  describe("feature groups", () => {
    for (const [key, spec] of FEATURE_GROUPS) {
      it(`${key}: edits to different sub-features on two devices are both kept`, async () => {
        const [one, two] = Object.keys(spec.DEFAULT_FEATURES);
        const initial = { ...spec.DEFAULT_FEATURES, [one]: false, [two]: false };
        const [a, b] = await peers({ [key]: initial });
        await a.edit({ [key]: { ...initial, [one]: true } });
        await b.edit({ [key]: { ...initial, [two]: true } });
        await a.tick(); await b.tick();

        await exchange(a, b);

        for (const h of [a, b]) {
          assert.equal(h.state.local[key][one], true);
          assert.equal(h.state.local[key][two], true);
        }
      });
    }

    it("a Wikipedia feature added later starts off on a device that never had it", async () => {
      const [a, b] = await peers({ wikipediaFeatures: { imageViewer: false } });

      assert.equal(b.state.local.wikipediaFeatures.hideAppearance, false);
      assert.equal(a.state.local.wikipediaFeatures.narrowContent, false);
    });

    it("the panel and width features sync independently", async () => {
      const [a, b] = await peers({ wikipediaFeatures: { imageViewer: false } });
      await a.edit({ wikipediaFeatures: { ...a.state.local.wikipediaFeatures, hideAppearance: true, narrowContent: true } });

      await a.tick(); await exchange(a, b);

      assert.equal(b.state.local.wikipediaFeatures.hideAppearance, true);
      assert.equal(b.state.local.wikipediaFeatures.narrowContent, true);
      assert.equal(b.state.local.wikipediaFeatures.imageViewer, false);
    });
  });

  describe("the excluded channel list", () => {
    const old = { key: "@old", name: "Old" };

    it("an add and a delete from different devices are both kept", async () => {
      const [a, b] = await peers({ searchFixerBlockedChannels: [old] });
      a.now(2000); await a.edit({ searchFixerBlockedChannels: [] });
      b.now(1500); await b.edit({ searchFixerBlockedChannels: [old, { key: "@new", name: "New" }] });
      await a.tick(); await b.tick();

      await exchange(a, b);

      for (const h of [a, b]) assert.deepEqual(h.state.local.searchFixerBlockedChannels.map((e) => e.key), ["@new"]);
    });

    it("an old upload does not resurrect a deleted channel", async () => {
      const [a, b] = await peers({ searchFixerBlockedChannels: [old] });
      const stale = copy(a.state.sync);
      a.now(2000); await a.edit({ searchFixerBlockedChannels: [] });
      b.now(1500); await b.edit({ searchFixerBlockedChannels: [old, { key: "@new", name: "New" }] });
      await a.tick(); await b.tick(); await exchange(a, b);

      await a.receive(stale); await a.tick();

      assert.deepEqual(a.state.local.searchFixerBlockedChannels.map((e) => e.key), ["@new"]);
    });

    it("adding a deleted channel again after the delete brings it back", async () => {
      const [a, b] = await peers({ searchFixerBlockedChannels: [old] });
      a.now(2000); await a.edit({ searchFixerBlockedChannels: [] });
      await a.tick(); await exchange(a, b);

      a.now(3000); await a.edit({ searchFixerBlockedChannels: [{ key: "@new", name: "New" }, old] });
      await a.tick(); await exchange(a, b);

      assert.deepEqual(b.state.local.searchFixerBlockedChannels.map((e) => e.key).sort(), ["@new", "@old"]);
    });

    it("a long list spreads over at most 32 cloud buckets", async () => {
      const h = host({ settingsSyncEnabled: true }); await h.tick();
      const list = Array.from({ length: 60 }, (_, i) => ({ key: "@channel" + i, name: "Channel " + i }));

      await h.edit({ searchFixerBlockedChannels: list }); await h.tick();

      const buckets = Object.keys(h.state.sync).filter((key) => key.startsWith(PREFIX + "channels."));
      assert.equal(buckets.length, 26);
    });

    it("a reordered list does not create new records", async () => {
      const a = { key: "@a", name: "A" }, b = { key: "@b", name: "B" };
      const h = host({ settingsSyncEnabled: true, searchFixerBlockedChannels: [a, b] }); await h.tick();
      const before = copy(records(h));

      await h.edit({ searchFixerBlockedChannels: [b, a] }); await h.tick();

      assert.deepEqual(records(h), before);
    });
  });

  describe("the equalizer", () => {
    it("the preset, bands, preamp, and enabled flag win together", async () => {
      const [a, b] = await peers();
      const preset = { volumeBoosterEqEnabled: true, volumeBoosterEqGains: Array(10).fill(3),
        volumeBoosterEqPreamp: -3, volumeBoosterEqPreset: "custom" };
      const later = { volumeBoosterEqEnabled: false, volumeBoosterEqGains: Array(10).fill(0),
        volumeBoosterEqPreamp: 0, volumeBoosterEqPreset: "flat" };
      a.now(2000); await a.edit(preset);
      b.now(3000); await b.edit({ ...later, volumeBoosterEqPreamp: 2 });
      await a.tick(); await b.tick();

      await exchange(a, b);

      for (const h of [a, b]) assert.deepEqual(records(h).equalizer.value, { ...later, volumeBoosterEqPreamp: 2 });
    });
  });

  describe("YouTube player settings", () => {
    const withPlaybackRate = (rate) => {
      const settings = copy(G.SearchFixer.PLAYER_CONTROLS.DEFAULT_SETTINGS);
      settings.latency.playbackRate = rate;
      return settings;
    };

    it("one control group syncs without touching the others", async () => {
      const [a, b] = await peers({ youtubePlayerSettings: withPlaybackRate(1.1) });

      await a.edit({ youtubePlayerSettings: withPlaybackRate(1.25) });
      await a.tick(); await exchange(a, b);

      assert.equal(b.state.local.youtubePlayerSettings.latency.playbackRate, 1.25);
      assert.deepEqual(b.state.local.youtubePlayerSettings.quality, G.SearchFixer.PLAYER_CONTROLS.DEFAULT_SETTINGS.quality);
    });

    it("a received group value that normalization would change is ignored", async () => {
      const h = host({ settingsSyncEnabled: true }); await h.tick();
      const bad = { ...copy(G.SearchFixer.PLAYER_CONTROLS.DEFAULT_SETTINGS.latency), playbackRate: 99 };

      await h.receive(entryIn(K.YOUTUBE_PLAYER_SETTINGS + "/latency", K.YOUTUBE_PLAYER_SETTINGS + "/latency", { value: bad, stamp: [9000, 0, "B"] }));
      await h.tick();

      assert.equal(records(h)[K.YOUTUBE_PLAYER_SETTINGS + "/latency"].stamp[2] === "B", false);
    });
  });

  describe("Wikipedia appearance", () => {
    const appearance = { theme: "sepia", font: "m-plus-2", fontSize: 22, contentWidth: 800 };
    const base = G.WikipediaReader.DEFAULT_APPEARANCE;

    it("an appearance edit reaches the other device completed with defaults", async () => {
      const [a, b] = await peers({ wikipediaEnabled: false, wikipediaAppearance: base });

      await a.edit({ wikipediaEnabled: true, wikipediaAppearance: appearance });
      await a.tick(); await exchange(a, b);

      assert.equal(b.state.local.wikipediaEnabled, true);
      assert.deepEqual(b.state.local.wikipediaAppearance, { ...base, ...appearance });
    });

    it("a received appearance with an unknown theme is ignored", async () => {
      const [a, b] = await peers({ wikipediaAppearance: base });
      await a.edit({ wikipediaAppearance: appearance }); await a.tick(); await exchange(a, b);

      await b.receive(entry(K.WIKIPEDIA_APPEARANCE, { ...appearance, theme: "unknown" }, [9000, 0, "X"]));
      await b.tick();

      assert.deepEqual(b.state.local.wikipediaAppearance, { ...base, ...appearance });
    });

    it("a legacy appearance missing the newer fields is completed on receipt", async () => {
      const legacy = { theme: "sepia", font: "serif", fontSize: 19, contentWidth: 973 };
      const h = host({ settingsSyncEnabled: true }, entry(K.WIKIPEDIA_APPEARANCE, legacy, [2000, 0, "B"]));

      await h.tick();

      assert.deepEqual(h.state.local.wikipediaAppearance, { ...base, ...legacy });
    });

    it("the newer appearance fields and line height sync", async () => {
      const legacy = { theme: "sepia", font: "serif", fontSize: 19, contentWidth: 973 };
      const full = { ...base, ...legacy, headingFont: "line-seed-jp", linkStyle: "underline", coverImage: "show",
        borderRadius: "square", articleStyle: "text", lineHeight: 1.55 };
      const [a, b] = await peers({ wikipediaAppearance: legacy });

      await a.edit({ wikipediaAppearance: full }); await a.tick(); await exchange(a, b);

      assert.deepEqual(b.state.local.wikipediaAppearance, full);
    });

    for (const key of ["headingFont", "linkStyle", "coverImage", "borderRadius", "articleStyle", "lineHeight"]) {
      it(`a received ${key} with an unknown value is ignored`, async () => {
        const full = { ...base, theme: "sepia", headingFont: "line-seed-jp", linkStyle: "underline", coverImage: "show",
          borderRadius: "square", articleStyle: "text", lineHeight: 1.55 };
        const [a, b] = await peers({ wikipediaAppearance: base });
        await a.edit({ wikipediaAppearance: full }); await a.tick(); await exchange(a, b);

        await b.receive(entry(K.WIKIPEDIA_APPEARANCE, { ...full, [key]: "unknown" }, [9000, 0, "X"]));
        await b.tick();

        assert.deepEqual(b.state.local.wikipediaAppearance, full);
      });
    }
  });

  describe("persistence before upload", () => {
    it("the record is stored before the five-second upload delay", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();

      h.now(2500); await h.edit({ loupeSize: 500 });

      assert.equal(records(h).loupeSize.stamp[0], 2500);
      assert.equal(h.state.sync[PREFIX + "loupeSize"].items.loupeSize.value, 220);
    });

    it("a failed upload sets the error status", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      h.now(2500); await h.edit({ loupeSize: 500 });

      h.fail(true); await h.tick();

      assert.equal(h.state.local[K.SETTINGS_SYNC_STATUS], "error");
    });

    it("a restart after the failed upload re-sends the same stamp", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      h.now(2500); await h.edit({ loupeSize: 500 });
      const recorded = copy(records(h).loupeSize);
      h.fail(true); await h.tick();

      const restarted = host(h.state.local, h.state.sync, { now: 99000, device: "restarted" }); await restarted.tick();

      assert.deepEqual(records(restarted).loupeSize, recorded);
      assert.deepEqual(restarted.state.sync[PREFIX + "loupeSize"].items.loupeSize, recorded);
    });

    it("an edit made while an upload is in flight is kept and sent next", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      await h.edit({ loupeSize: 400 });
      h.beforeUpload(async () => { h.beforeUpload(undefined); h.now(3000); await h.edit({ loupeSize: 600 }); });

      await h.tick();
      assert.equal(h.state.local.loupeSize, 600);
      await h.tick();

      assert.equal(h.state.sync[PREFIX + "loupeSize"].items.loupeSize.value, 600);
    });

    it("exceeding the cloud capacity keeps the local list and its records", async () => {
      const h = host({ settingsSyncEnabled: true }); await h.tick();
      const list = Array.from({ length: 500 }, (_, i) => ({ key: "@channel" + i, name: "長".repeat(100) }));
      await h.edit({ searchFixerBlockedChannels: list });
      const before = copy(records(h));

      await h.tick();

      assert.equal(h.state.local[K.SETTINGS_SYNC_STATUS], "error");
      assert.equal(h.state.local.searchFixerBlockedChannels.length, 500);
      assert.deepEqual(records(h), before);
    });
  });

  describe("retrying after a failure", () => {
    const failing = async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 });
      h.fail(true);
      await h.tick();
      return h;
    };

    it("the failure is logged with its cause", async () => {
      const h = await failing();

      assert.equal(h.warnings.length, 1);
      assert.equal(h.warnings[0][1].message, "quota");
    });

    it("a retry is scheduled after fifteen seconds", async () => {
      const h = await failing();

      assert.equal(h.delays.at(-1), 15000);
      assert.equal(h.pendingTimers(), 1);
    });

    it("the first three retries run and the fourth failure stops scheduling", async () => {
      const h = await failing();

      for (let i = 0; i < 6; i++) await h.tick();

      assert.equal(h.writes(), 4);
      assert.equal(h.pendingTimers(), 0);
    });

    it("a success after a failure reports ready and resets the attempts", async () => {
      const h = await failing();
      h.fail(false);

      await h.tick();

      assert.equal(h.state.local[K.SETTINGS_SYNC_STATUS], "ready");
      assert.equal(h.state.sync[PREFIX + "loupeSize"].items.loupeSize.value, 220);
    });

    it("the retry flag restarts a stopped sync", async () => {
      const h = await failing();
      for (let i = 0; i < 6; i++) await h.tick();
      h.fail(false);

      await h.edit({ [K.SETTINGS_SYNC_RETRY]: 1 }); await h.tick();

      assert.equal(h.state.local[K.SETTINGS_SYNC_STATUS], "ready");
    });
  });

  describe("a failed save of the sync state", () => {
    const failingSave = async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      h.beforeLocalSet(async (data) => { if (K.SETTINGS_SYNC_STATE in data) throw new Error("disk full"); });
      h.now(2500); await h.edit({ loupeSize: 500 }); await h.tick();
      return h;
    };

    it("the failure is logged and the status is error", async () => {
      const h = await failingSave();

      assert.equal(h.warnings[0][1].message, "disk full");
      assert.equal(h.state.local[K.SETTINGS_SYNC_STATUS], "error");
    });

    it("the edit is kept in the settings and not uploaded", async () => {
      const h = await failingSave();

      assert.equal(h.state.local.loupeSize, 500);
      assert.equal(h.state.sync[PREFIX + "loupeSize"].items.loupeSize.value, 220);
    });

    it("the same failure repeats three retries and then stops scheduling", async () => {
      const h = await failingSave();

      for (let i = 0; i < 6; i++) await h.tick();

      assert.equal(h.warnings.length, 4);
      assert.equal(h.pendingTimers(), 0);
    });

    it("a save that works again uploads the edit", async () => {
      const h = await failingSave();
      h.beforeLocalSet(undefined);

      await h.tick(); await h.tick();

      assert.equal(h.state.sync[PREFIX + "loupeSize"].items.loupeSize.value, 500);
      assert.equal(h.state.local[K.SETTINGS_SYNC_STATUS], "ready");
    });
  });

  describe("turning sync on and off", () => {
    const turnedOn = async () => {
      const h = host({ settingsSyncEnabled: false, loupeSize: 220 }, entry("loupeSize", 300, [1500, 0, "B"]));
      await h.tick();
      h.now(2000);
      await h.edit({ settingsSyncEnabled: true, loupeSize: 450 });
      return h;
    };

    it("an edit in the same notification as turning on is recorded", async () => {
      const h = await turnedOn();

      assert.equal(records(h).loupeSize.value, 450);
      assert.equal(records(h).loupeSize.stamp[0], 2000);
    });

    it("the edit made while turning on survives the first sync", async () => {
      const h = await turnedOn();

      await h.tick();

      assert.equal(h.state.local.loupeSize, 450);
    });

    it("an edit in the same notification as turning off stays on this device", async () => {
      const h = await turnedOn(); await h.tick();
      const reads = h.reads(), writes = h.writes();

      await h.edit({ settingsSyncEnabled: false, loupeSize: 600 }); await h.tick();

      assert.equal(h.state.local.loupeSize, 600);
      assert.deepEqual(records(h), {});
      assert.equal(h.reads(), reads);
      assert.equal(h.writes(), writes);
    });

    it("turning on again takes the cloud value over the edit made while off", async () => {
      const h = await turnedOn(); await h.tick();
      await h.edit({ settingsSyncEnabled: false, loupeSize: 600 }); await h.tick();

      await h.edit({ settingsSyncEnabled: true }); await h.tick();

      assert.equal(h.state.local.loupeSize, 450);
    });

    it("turning off keeps the data and ignores later edits and receipts", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      await h.edit({ settingsSyncEnabled: false }); await h.tick();
      const reads = h.reads(), writes = h.writes();

      await h.edit({ loupeSize: 450 });
      await h.receive(entry("loupeSize", 600, [9000, 0, "B"])); await h.tick();

      assert.equal(h.state.local.loupeSize, 450);
      assert.equal(h.reads(), reads);
      assert.equal(h.writes(), writes);
    });

    it("turning on again after being off takes the cloud value", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      await h.edit({ settingsSyncEnabled: false }); await h.tick();
      await h.edit({ loupeSize: 450 });
      await h.receive(entry("loupeSize", 600, [9000, 0, "B"])); await h.tick();

      await h.edit({ settingsSyncEnabled: true }); await h.tick();

      assert.equal(h.state.local.loupeSize, 600);
    });

    for (const phase of ["before reading settings", "while saving the removal record", "after the removal finished"]) {
      it(`a late off notification ${phase} does not delete or overwrite settings`, async () => {
        const h = host({ settingsSyncEnabled: true, loupeSize: 450, searchFixerEnabled: true });
        await h.tick();
        await h.receive({
          [PREFIX + "loupeSize"]: { version: 2, items: { loupeSize: { deleted: true, stamp: [9000, 0, "B"] } } },
          ...entry("searchFixerEnabled", false, [9000, 0, "B"]),
        });
        const disable = async () => {
          h.beforeRead(undefined);
          h.beforeLocalSet(undefined);
          // OFFの保存は完了し、onChangedだけがイベントキューに残っている状態。
          await h.storage.local.set({ settingsSyncEnabled: false });
        };
        if (phase === "before reading settings") {
          h.beforeRead(async (keys) => { if (keys.includes("loupeSize")) await disable(); });
        } else if (phase === "while saving the removal record") {
          h.beforeLocalSet(async (values) => {
            if (values[K.SETTINGS_SYNC_STATE]?.pendingRemovals?.length) await disable();
          });
        } else {
          h.afterRemove(async () => { h.afterRemove(undefined); await disable(); });
        }

        await h.tick();

        // OFFより前に完了した削除は維持し、OFF後の後続設定だけを保護する。
        const size = phase === "after the removal finished" ? undefined : 450;
        assert.equal(h.state.local.settingsSyncEnabled, false);
        assert.equal(h.state.local.loupeSize, size);
        assert.equal(h.state.local.searchFixerEnabled, true);
        const restarted = host(h.state.local, h.state.sync);
        await restarted.tick();
        assert.equal(restarted.state.local.loupeSize, size);
        assert.equal(restarted.state.local.searchFixerEnabled, true);
        assert.equal(restarted.reads(), 0);
      });
    }
  });

  describe("deletions", () => {
    it("a removed setting is removed on the other device with the same record", async () => {
      const [a, b] = await peers({ loupeSize: 220 });
      await a.storage.local.remove("loupeSize"); await settle();
      const removed = copy(records(a).loupeSize);
      await a.tick();

      await exchange(a, b);

      assert.equal(b.state.local.loupeSize, undefined);
      assert.equal(removed.deleted, true);
      assert.deepEqual(records(b).loupeSize, removed);
    });

    it("a late self notification does not stamp the removal again", async () => {
      const [a, b] = await peers({ loupeSize: 220 });
      await a.storage.local.remove("loupeSize"); await settle();
      const removed = copy(records(a).loupeSize);
      await a.tick(); await exchange(a, b);

      await a.tick(); await a.tick();

      assert.deepEqual(records(a).loupeSize, removed);
    });

    it("editing another setting while a received removal is applied keeps syncing", async () => {
      const [a, b] = await peers({ loupeSize: 220, videoGammaValue: 1 });
      await a.storage.local.remove("loupeSize"); await a.tick();
      b.afterRemove(async () => { b.afterRemove(undefined); await b.edit({ videoGammaValue: 2 }); });

      await b.receive(a.state.sync); await b.tick(); await b.tick();

      assert.equal(b.state.local.loupeSize, undefined);
      assert.equal(b.state.local.videoGammaValue, 2);
    });

    it("the next received change is still applied after that", async () => {
      const [a, b] = await peers({ loupeSize: 220, videoGammaValue: 1 });
      await a.storage.local.remove("loupeSize"); await a.tick();
      b.afterRemove(async () => { b.afterRemove(undefined); await b.edit({ videoGammaValue: 2 }); });
      await b.receive(a.state.sync); await b.tick(); await b.tick();

      await b.receive(entry("loupeZoom", 4, [9000, 0, "C"])); await b.tick();

      assert.equal(b.state.local.loupeZoom, 4);
    });
  });

  describe("an edit with no real change", () => {
    it("writing the same value creates no record", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      const before = copy(records(h));

      await h.edit({ loupeSize: 220 }); await h.tick();

      assert.deepEqual(records(h), before);
    });
  });

  describe("an import generation", () => {
    it("a bulk edit carrying an import generation reaches the other device", async () => {
      const [a, b] = await peers({ searchFixerEnabled: false });
      a.now(2000);

      await a.edit({ searchFixerEnabled: true, [K.SETTINGS_SYNC_APPLIED]: "import:test" });
      await a.tick(); await exchange(a, b);

      assert.equal(b.state.local.searchFixerEnabled, true);
    });

    it("the same edit stays on this device while sync is off", async () => {
      const off = host({ settingsSyncEnabled: false }); await off.tick();

      await off.edit({ searchFixerEnabled: true, [K.SETTINGS_SYNC_APPLIED]: "import:offline" }); await off.tick();

      assert.equal(off.state.local.searchFixerEnabled, true);
      assert.equal(off.writes(), 0);
    });

    it("a generation written by a received change is not treated as a new edit", async () => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      await h.receive(entry("loupeSize", 300, [5000, 0, "B"])); await h.tick();

      assert.deepEqual(records(h).loupeSize.stamp, [5000, 0, "B"]);
    });
  });

  describe("received records that must be refused", () => {
    const refused = async (remote, id) => {
      const h = host({ settingsSyncEnabled: true, loupeSize: 220 }); await h.tick();
      await h.receive(remote); await h.tick();
      return { h, id };
    };
    const STAMP_OK = [9000, 0, "B"];

    for (const [name, stamp] of [
      ["a negative time", [-1, 0, "B"]], ["a two-part stamp", [9000, 0]], ["a fractional time", [9000.5, 0, "B"]],
      ["a time past the Date range", [8640000000000001, 0, "B"]], ["a negative counter", [9000, -1, "B"]],
      ["a counter at the safe limit", [9000, Number.MAX_SAFE_INTEGER, "B"]], ["an empty device id", [9000, 0, ""]],
      ["a device id with a space", [9000, 0, "bad id"]], ["a device id over 64 characters", [9000, 0, "x".repeat(65)]],
      ["a numeric device id", [9000, 0, 5]],
    ]) {
      it(`a stamp with ${name}`, async () => {
        const { h } = await refused(entry("loupeSize", 900, stamp));

        assert.equal(h.state.local.loupeSize, 220);
        assert.equal(records(h).loupeSize.stamp[0] === 9000, false);
      });
    }

    it("a stamp at the time and counter limits", async () => {
      const { h } = await refused(entry("loupeSize", 900, [8640000000000000, Number.MAX_SAFE_INTEGER - 1, "x".repeat(64)]));

      assert.equal(h.state.local.loupeSize, 900);
    });

    it("a record without a value or deletion mark", async () => {
      const { h } = await refused(entryIn("loupeSize", "loupeSize", { stamp: STAMP_OK }));

      assert.equal(h.state.local.loupeSize, 220);
    });

    it("an unknown setting id", async () => {
      const { h } = await refused(entry("notebookLmAccountIndex", 5, STAMP_OK));

      assert.equal(h.state.local.notebookLmAccountIndex, undefined);
    });

    it("a record filed under the wrong cloud bucket", async () => {
      const { h } = await refused(entryIn("videoGammaValue", "loupeSize", { value: 900, stamp: STAMP_OK }));

      assert.equal(h.state.local.loupeSize, 220);
    });

    it("a bucket of another version", async () => {
      const { h } = await refused({ [PREFIX + "loupeSize"]: { version: 1, items: { loupeSize: { value: 900, stamp: STAMP_OK } } } });

      assert.equal(h.state.local.loupeSize, 220);
    });

    it("a bucket without items", async () => {
      const { h } = await refused({ [PREFIX + "loupeSize"]: { version: 2 } });

      assert.equal(h.state.local.loupeSize, 220);
    });

    it("a key outside the sync prefix", async () => {
      const { h } = await refused({ "other.loupeSize": { version: 2, items: { loupeSize: { value: 900, stamp: STAMP_OK } } } });

      assert.equal(h.state.local.loupeSize, 220);
    });

    for (const [name, id, value] of [
      ["a loupe size below the minimum", "loupeSize", 50], ["a gamma above the maximum", "videoGammaValue", 99],
      ["a string for a numeric setting", "loupeSize", "300"], ["a string for a toggle", "searchFixerEnabled", "yes"],
      ["a fill mode that does not exist", "videoFillMode", "bogus"],
    ]) {
      it(name, async () => {
        const { h } = await refused(entry(id, value, STAMP_OK));

        assert.equal(h.state.local[id], id === "loupeSize" ? 220 : undefined);
      });
    }

    it("a feature flag that is not a boolean", async () => {
      const { h } = await refused(entryIn(K.SEARCH_FIXER_FEATURES, K.SEARCH_FIXER_FEATURES + "/hideComments", { value: "yes", stamp: STAMP_OK }));

      assert.deepEqual(h.state.local.searchFixerFeatures, G.SearchFixer.DEFAULT_FEATURES);
    });

    it("a deletion of a feature flag", async () => {
      const [a, b] = await peers({ searchFixerFeatures: { hideComments: true } });
      await b.receive(entryIn(K.SEARCH_FIXER_FEATURES, K.SEARCH_FIXER_FEATURES + "/hideComments", { deleted: true, stamp: [9000, 0, "X"] }));
      await b.tick();

      assert.equal(a.state.local.searchFixerFeatures.hideComments, true);
      assert.equal(b.state.local.searchFixerFeatures.hideComments, true);
    });

    it("an unknown feature name", async () => {
      const { h } = await refused(entryIn(K.SEARCH_FIXER_FEATURES, K.SEARCH_FIXER_FEATURES + "/nope", { value: true, stamp: STAMP_OK }));

      assert.equal(records(h)[K.SEARCH_FIXER_FEATURES + "/nope"], undefined);
    });

    it("an equalizer record missing some of its four values", async () => {
      const { h } = await refused(entryIn("equalizer", "equalizer", { value: { volumeBoosterEqEnabled: true }, stamp: STAMP_OK }));

      assert.equal(records(h).equalizer.stamp[2], "A-1");
    });

    it("a deletion of the equalizer", async () => {
      const { h } = await refused(entryIn("equalizer", "equalizer", { deleted: true, stamp: STAMP_OK }));

      assert.equal(records(h).equalizer.deleted, undefined);
    });

    it("a channel record whose key does not match its id", async () => {
      const id = K.SEARCH_FIXER_BLOCKED_CHANNELS + "/" + encodeURIComponent("@a");
      const bucket = "channels.0";
      const { h } = await refused(entryIn(bucket, id, { value: { key: "@b", name: "B" }, stamp: STAMP_OK }));

      assert.deepEqual(h.state.local.searchFixerBlockedChannels ?? [], []);
    });

    it("a channel id that is not valid percent-encoding", async () => {
      const id = K.SEARCH_FIXER_BLOCKED_CHANNELS + "/%E0%A4%A";
      const { h } = await refused(entryIn("channels.0", id, { value: { key: "@a", name: "A" }, stamp: STAMP_OK }));

      assert.deepEqual(h.state.local.searchFixerBlockedChannels ?? [], []);
    });
  });

  describe("restoring saved state at startup", () => {
    const saved = (state) => ({ settingsSyncEnabled: true, loupeSize: 220, [K.SETTINGS_SYNC_STATE]: state });
    const baseState = { device: "PC-1", clock: [0, 0], records: {}, view: { loupeSize: 220 }, joined: true };

    it("a valid saved device id is kept", async () => {
      const h = host(saved(baseState)); await h.tick();

      await h.edit({ loupeSize: 400 });

      assert.equal(records(h).loupeSize.stamp[2], "PC-1");
    });

    it("an invalid saved device id is replaced", async () => {
      const h = host(saved({ ...baseState, device: "bad id!" })); await h.tick();

      await h.edit({ loupeSize: 400 });

      assert.equal(records(h).loupeSize.stamp[2], "A-1");
    });

    it("a saved clock is continued", async () => {
      const h = host(saved({ ...baseState, clock: [5000, 3] })); await h.tick();

      h.now(100); await h.edit({ loupeSize: 400 });

      assert.deepEqual(records(h).loupeSize.stamp.slice(0, 2), [5000, 4]);
    });

    for (const [name, clock] of [["a fractional time", [5000.5, 3]], ["a negative counter", [5000, -1]], ["three parts", [5000, 3, 1]]]) {
      it(`a saved clock with ${name} is ignored`, async () => {
        const h = host(saved({ ...baseState, clock })); await h.tick();

        await h.edit({ loupeSize: 400 });

        assert.deepEqual(records(h).loupeSize.stamp.slice(0, 2), [1000, 0]);
      });
    }

    it("a saved record that is invalid is dropped", async () => {
      const h = host(saved({ ...baseState, records: { loupeSize: { value: 900, stamp: [-1, 0, "B"] } } })); await h.tick();

      assert.equal(Object.hasOwn(records(h), "loupeSize"), false);
    });

    it("a saved valid record is kept and its stamp advances the clock", async () => {
      const h = host(saved({ ...baseState, records: { loupeSize: { value: 220, stamp: [7000, 4, "B"] } } })); await h.tick();

      h.now(10); await h.edit({ loupeSize: 400 });

      assert.deepEqual(records(h).loupeSize.stamp, [7000, 5, "PC-1"]);
    });

    it("an edit made while the worker was not running is stamped with the restart time", async () => {
      const h = host(saved({ ...baseState, view: { loupeSize: 100 } }), {}, { now: 99000 }); await h.tick();

      assert.deepEqual(records(h).loupeSize, { value: 220, stamp: [99000, 0, "PC-1"] });
    });

    it("sync that was off when the worker stopped does not record offline edits", async () => {
      const h = host({ settingsSyncEnabled: false, loupeSize: 220, [K.SETTINGS_SYNC_STATE]: { ...baseState, view: { loupeSize: 100 } } }, {}, { now: 99000 });
      await h.tick();

      assert.deepEqual(records(h), {});
    });

    it("a removal that finished just before the worker stopped is not recorded as an edit", async () => {
      const stamp = [10, 0, "B"];
      const h = host({ settingsSyncEnabled: true, [K.SETTINGS_SYNC_STATE]: {
        ...baseState, records: { loupeSize: { value: 220, stamp } }, pendingRemovals: ["loupeSize"] } });
      await h.tick();

      assert.deepEqual(records(h).loupeSize, { value: 220, stamp });
    });

    it("a leftover baseline key from an older version is removed", async () => {
      const h = host({ settingsSyncEnabled: true, _settingsSyncBaseline: { stale: true } }); await h.tick();

      assert.equal(h.state.local._settingsSyncBaseline, undefined);
    });
  });

  describe("enqueueSettingsWrite", () => {
    it("operations run one after another in order", async () => {
      const h = host();
      const order = [];
      const slow = h.enqueueWrite(async () => { order.push("slow start"); await new Promise(setImmediate); order.push("slow end"); });

      const fast = h.enqueueWrite(async () => { order.push("fast"); });
      await Promise.all([slow, fast]);

      assert.deepEqual(order, ["slow start", "slow end", "fast"]);
    });

    it("the result of the operation is returned", async () => {
      const h = host();

      assert.equal(await h.enqueueWrite(async () => 42), 42);
    });

    it("a failed operation rejects its caller and does not block the next", async () => {
      const h = host();
      const failing = h.enqueueWrite(async () => { throw new Error("boom"); });

      await assert.rejects(failing, { message: "boom" });
      assert.equal(await h.enqueueWrite(async () => "next"), "next");
    });
  });
});
