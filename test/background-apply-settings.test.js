"use strict";
// background.js の APPLY_SETTINGS（popup の設定変更の保存と、active tab への即時通知）と、
// キーボードショートカット（commands.onCommand）の YouTube プレーヤー操作を検証する。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { G, loadBackground, senders, settle } = require("./_background-harness");

const K = G.StorageKeys;
const A = G.Actions;
const TOP_FRAME = { frameId: 0 };
const COMMON = [A.APPLY_VIDEO_GAMMA_CS, A.APPLY_VIDEO_FILL_CS, A.APPLY_VIDEO_CROP_CS, A.APPLY_VIDEO_TOOLS_CS, A.APPLY_LOUPE_CS];
const apply = (data, syncGeneration = null) => ({ action: A.APPLY_SETTINGS, data, syncGeneration });
/** 保存内容から、同期の内部状態（_settingsSyncState）を除いたもの。 */
const saved = (h) => Object.fromEntries(Object.entries(h.data).filter(([key]) => key !== K.SETTINGS_SYNC_STATE));
/** active tab として返すタブ。 */
const activeTab = (url, id = 11) => ({ tabs: { query: async () => [{ id, url }] } });
/** active tab へ送った APPLY_*_CS のアクション名（送った順）。 */
const sentActions = (h) => h.calls.tabsSend.map((call) => call.message.action);

describe("APPLY_SETTINGS", () => {
  it("a sender that is not the popup", async () => {
    const h = await loadBackground();
    const result = await h.send(apply({ loupeEnabled: true }), senders.content());
    assert.deepStrictEqual(result, { returned: false, responses: [{ ok: false, error: "sender-rejected" }] });
    assert.deepStrictEqual(h.writes, []);
  });

  it("a partial change writes only the changed key", async () => {
    const h = await loadBackground({ data: { [K.VIDEO_GAMMA_ENABLED]: true } });
    const result = await h.send(apply({ loupeEnabled: true }), senders.popup());
    assert.deepStrictEqual(result, { returned: true, responses: [{ ok: true }] });
    assert.deepStrictEqual(h.writes, [{ [K.LOUPE_ENABLED]: true }]);
    assert.deepStrictEqual(saved(h), { [K.VIDEO_GAMMA_ENABLED]: true, [K.LOUPE_ENABLED]: true });
  });

  it("a feature object merges into the stored one", async () => {
    const h = await loadBackground({ data: { [K.SEARCH_FIXER_FEATURES]: { hideComments: true } } });
    await h.send(apply({ searchFixerFeatures: { hideLiveChat: true } }), senders.popup());
    assert.deepStrictEqual(h.writes, [{ [K.SEARCH_FIXER_FEATURES]: { ...G.SearchFixer.mergeFeatures({ hideComments: true, hideLiveChat: true }) } }]);
  });

  it("the same change sent twice writes the same value twice", async () => {
    const h = await loadBackground();
    await h.send(apply({ loupeEnabled: true }), senders.popup());
    const second = await h.send(apply({ loupeEnabled: true }), senders.popup());
    assert.deepStrictEqual(second, { returned: true, responses: [{ ok: true }] });
    assert.deepStrictEqual(h.writes, [{ [K.LOUPE_ENABLED]: true }, { [K.LOUPE_ENABLED]: true }]);
  });

  it("a change after a failed write is saved", async () => {
    let failing = true;
    const h = await loadBackground({ failSet: () => (failing ? new Error("quota exceeded") : undefined) });
    await h.send(apply({ loupeEnabled: true }), senders.popup());
    failing = false;
    const result = await h.send(apply({ loupeEnabled: true }), senders.popup());
    assert.deepStrictEqual(result, { returned: true, responses: [{ ok: true }] });
    assert.deepStrictEqual(saved(h), { [K.LOUPE_ENABLED]: true });
  });

  it("a value that is not exactly true stays OFF", async () => {
    const h = await loadBackground();
    await h.send(apply({ loupeEnabled: "true" }), senders.popup());
    assert.deepStrictEqual(h.writes, [{ [K.LOUPE_ENABLED]: false }]);
  });

  it("a stale sync generation", async () => {
    const h = await loadBackground({ data: { [K.SETTINGS_SYNC_APPLIED]: "gen-2" } });
    const result = await h.send(apply({ loupeEnabled: true }, "gen-1"), senders.popup());
    assert.deepStrictEqual(result, { returned: true, responses: [{ ok: false, error: "stale-settings" }] });
    assert.deepStrictEqual(h.writes, []);
    assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] handleApplySettings failed: stale-settings"]);
  });

  it("a storage write that fails", async () => {
    const h = await loadBackground({ failSet: () => new Error("quota exceeded") });
    const result = await h.send(apply({ loupeEnabled: true }), senders.popup());
    assert.deepStrictEqual(result, { returned: true, responses: [{ ok: false, error: "quota exceeded" }] });
    assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] handleApplySettings failed: quota exceeded"]);
  });

  describe("notification of the active tab", () => {
    const notified = async (url, settings = { loupeEnabled: true }) => {
      const h = await loadBackground(activeTab(url));
      await h.send(apply(settings), senders.popup());
      return h;
    };

    it("a tab with a message for every common content script", async () => {
      const h = await notified("https://example.com/", {
        videoGammaEnabled: true, videoGammaValue: G.VideoGamma.DEFAULT, loupeEnabled: true,
      });
      assert.deepStrictEqual(h.calls.tabsSend, [
        { tabId: 11, message: { action: A.APPLY_VIDEO_GAMMA_CS, data: { enabled: true, value: G.VideoGamma.DEFAULT } } },
        { tabId: 11, message: { action: A.APPLY_VIDEO_FILL_CS, data: { enabled: false, mode: G.VideoFill.DEFAULT_MODE, target: G.VideoFill.DEFAULT_TARGET } } },
        { tabId: 11, message: { action: A.APPLY_VIDEO_CROP_CS, data: { enabled: false } } },
        { tabId: 11, message: { action: A.APPLY_VIDEO_TOOLS_CS, data: { enabled: false } } },
        { tabId: 11, message: { action: A.APPLY_LOUPE_CS, data: { enabled: true } }, options: TOP_FRAME },
      ]);
    });

    it("a YouTube tab", async () => {
      const h = await notified("https://www.youtube.com/watch?v=abc");
      assert.deepStrictEqual(sentActions(h), [...COMMON, A.APPLY_SEARCH_FIXER_CS]);
    });

    it("an Amazon auto-deliveries tab", async () => {
      const h = await notified("https://www.amazon.co.jp/auto-deliveries/x");
      assert.deepStrictEqual(sentActions(h), [...COMMON, A.APPLY_AMAZON_DELIVERY_TOTAL_CS, A.APPLY_AMAZON_RANKING_JUMP_CS, A.APPLY_AMAZON_MERCHANT_INFO_CS]);
    });

    it("another Amazon tab", async () => {
      const h = await notified("https://www.amazon.co.jp/dp/B000");
      assert.deepStrictEqual(sentActions(h), [...COMMON, A.APPLY_AMAZON_RANKING_JUMP_CS, A.APPLY_AMAZON_MERCHANT_INFO_CS]);
    });

    it("an Instagram tab", async () => {
      const h = await notified("https://www.instagram.com/p/abc/");
      assert.deepStrictEqual(sentActions(h), [...COMMON, A.APPLY_INSTAGRAM_CLEANER_CS]);
    });

    it("a TikTok tab", async () => {
      const h = await notified("https://www.tiktok.com/@user");
      assert.deepStrictEqual(sentActions(h), [...COMMON, A.APPLY_TIKTOK_CLEANER_CS]);
    });

    it("a Wikipedia tab", async () => {
      const h = await notified("https://ja.wikipedia.org/wiki/Test");
      assert.deepStrictEqual(sentActions(h), [...COMMON, A.APPLY_WIKIPEDIA_CS]);
    });

    it("a Wikipedia tab on an explicit port", async () => {
      const h = await notified("https://ja.wikipedia.org:8443/wiki/Test");
      assert.deepStrictEqual(sentActions(h), [...COMMON, A.APPLY_WIKIPEDIA_CS]);
    });

    it("a host that only ends with wikipedia.org", async () => {
      const h = await notified("https://evilwikipedia.org/");
      assert.deepStrictEqual(sentActions(h), COMMON);
    });

    it("a host that only starts with wikipedia.org", async () => {
      const h = await notified("https://wikipedia.org.evil.example/");
      assert.deepStrictEqual(sentActions(h), COMMON);
    });

    it("an x.com tab", async () => {
      const h = await notified("https://x.com/home");
      assert.deepStrictEqual(sentActions(h), [...COMMON, A.APPLY_X_CLEANER_CS]);
    });

    it("a twitter.com tab", async () => {
      const h = await notified("https://twitter.com/home");
      assert.deepStrictEqual(sentActions(h), [...COMMON, A.APPLY_X_CLEANER_CS]);
    });

    it("a chrome:// tab", async () => {
      const h = await notified("chrome://extensions/");
      assert.deepStrictEqual(sentActions(h), []);
    });

    it("a tab without a url", async () => {
      const h = await loadBackground({ tabs: { query: async () => [{ id: 11 }] } });
      await h.send(apply({ loupeEnabled: true }), senders.popup());
      assert.deepStrictEqual(sentActions(h), []);
    });

    it("no active tab", async () => {
      const h = await loadBackground();
      const result = await h.send(apply({ loupeEnabled: true }), senders.popup());
      assert.deepStrictEqual(result.responses, [{ ok: true }]);
      assert.deepStrictEqual(sentActions(h), []);
    });

    it("an active tab query that fails", async () => {
      const h = await loadBackground({ tabs: { query: async () => { throw new Error("no window"); } } });
      const result = await h.send(apply({ loupeEnabled: true }), senders.popup());
      assert.deepStrictEqual(result.responses, [{ ok: true }]);
      assert.deepStrictEqual(sentActions(h), []);
    });

    it("a tab with no receiving content script", async () => {
      const h = await loadBackground({
        tabs: { query: async () => [{ id: 11, url: "https://example.com/" }], sendMessage: async () => { throw new Error("no receiver"); } },
      });
      const result = await h.send(apply({ loupeEnabled: true }), senders.popup());
      assert.deepStrictEqual(result.responses, [{ ok: true }]);
    });
  });
});

describe("keyboard shortcut commands", () => {
  const command = async (name, tabs = { query: async () => [{ id: 11 }] }) => {
    const h = await loadBackground({ tabs });
    await h.listeners.onCommand[0](name);
    await settle();
    return h;
  };
  const playerCommand = (kind, index) => [{ tabId: 11, message: { action: "YOUTUBE_PLAYER_COMMAND", kind, index } }];

  it("the first quality command", async () => {
    const h = await command("youtube-quality-1");
    assert.deepStrictEqual(h.calls.tabsSend, playerCommand("quality", 0));
  });

  it("the ninth quality command", async () => {
    const h = await command("youtube-quality-9");
    assert.deepStrictEqual(h.calls.tabsSend, playerCommand("quality", 8));
  });

  it("the tenth quality command", async () => {
    const h = await command("youtube-quality-10");
    assert.deepStrictEqual(h.calls.tabsSend, []);
  });

  it("the eighth rate command", async () => {
    const h = await command("youtube-rate-8");
    assert.deepStrictEqual(h.calls.tabsSend, playerCommand("rate", 7));
  });

  it("the ninth rate command", async () => {
    const h = await command("youtube-rate-9");
    assert.deepStrictEqual(h.calls.tabsSend, []);
  });

  it("the fifth volume command", async () => {
    const h = await command("youtube-volume-5");
    assert.deepStrictEqual(h.calls.tabsSend, playerCommand("volume", 4));
  });

  it("the sixth volume command", async () => {
    const h = await command("youtube-volume-6");
    assert.deepStrictEqual(h.calls.tabsSend, []);
  });

  it("the zeroth volume command", async () => {
    const h = await command("youtube-volume-0");
    assert.deepStrictEqual(h.calls.tabsSend, []);
  });

  it("a command of another kind", async () => {
    const h = await command("youtube-zoom-1");
    assert.deepStrictEqual(h.calls.tabsSend, []);
  });

  it("a command that is not a YouTube command", async () => {
    const h = await command("toggle-feature");
    assert.deepStrictEqual(h.calls.tabsSend, []);
  });

  it("no active tab", async () => {
    const h = await command("youtube-quality-1", { query: async () => [] });
    assert.deepStrictEqual(h.calls.tabsSend, []);
  });

  it("a tab with no receiving content script", async () => {
    const h = await command("youtube-quality-1", {
      query: async () => [{ id: 11 }], sendMessage: async () => { throw new Error("no receiver"); },
    });
    assert.deepStrictEqual(h.calls.tabsSend, playerCommand("quality", 0));
  });
});
