"use strict";
// popup.js の DOMContentLoaded の処理（起動の組み立て）を、偽の DOM・chrome・Localizer で最後まで動かして確かめる。
// 画面の部品（actions-*.js）は本物、外へ出る依存は記録する偽物（_popup-ui-env.js）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");
const { runPopup } = require("./_popup-ui-env");

const K = G.StorageKeys;
/** 起動の後に続く非同期の処理（active tab の問い合わせ → 送信）を流し切る。 */
const flush = () => new Promise((resolve) => setImmediate(resolve));
const byId = (popup, id) => popup.document.getElementById(id);

describe("the Firefox note on the audio section", () => {
  it("a Firefox build shows the note", async () => {
    const popup = await runPopup({ gecko: true, prepare: (doc) => { doc.getElementById("volumeMesNote").hidden = true; } });
    assert.equal(byId(popup, "volumeMesNote").hidden, false);
  });

  it("a Chrome build keeps the note hidden", async () => {
    const popup = await runPopup({ prepare: (doc) => { doc.getElementById("volumeMesNote").hidden = true; } });
    assert.equal(byId(popup, "volumeMesNote").hidden, true);
  });

  it("a Firefox build without the note element", async () => {
    const popup = await runPopup({ gecko: true, missingIds: ["volumeMesNote"] });
    assert.equal(byId(popup, "volumeSlider").min, String(G.VolumeBooster.SLIDER_MIN));
  });
});

describe("the language setup", () => {
  it("the language list is ready", async () => {
    const popup = await runPopup();
    assert.deepEqual(popup.localizerCalls, ["applyDocumentLang", "ensureFresh", "localizeDocument", "mountLanguageSelect"]);
  });

  it("the language list fails to load", async () => {
    const popup = await runPopup({ localizerReady: Promise.reject(new Error("no dictionary")) });
    assert.deepEqual(popup.localizerCalls, ["applyDocumentLang", "ensureFresh", "localizeDocument", "mountLanguageSelect"]);
  });
});

describe("the version label", () => {
  it("a manifest with a version", async () => {
    const popup = await runPopup({ manifest: { version: "1.2.3" } });
    assert.equal(byId(popup, "extVersion").textContent, "v1.2.3");
  });

  it("a manifest that cannot be read", async () => {
    const popup = await runPopup({ manifest: new Error("invalidated") });
    assert.deepEqual([byId(popup, "extVersion").textContent, byId(popup, "volumeSlider").min], ["", String(G.VolumeBooster.SLIDER_MIN)]);
  });

  it("a page without the version label", async () => {
    const popup = await runPopup({ missingIds: ["extVersion"] });
    assert.equal(byId(popup, "volumeSlider").min, String(G.VolumeBooster.SLIDER_MIN));
  });
});

describe("the storage sentinel", () => {
  it("a storage without the sentinel", async () => {
    const popup = await runPopup({ stored: {} });
    assert.deepEqual([popup.log.warnings.length, popup.log.storageSets], [1, [{ [K.INSTALL_SENTINEL]: 1 }]]);
  });

  it("a storage with the sentinel", async () => {
    const popup = await runPopup({ stored: { [K.INSTALL_SENTINEL]: 1 } });
    assert.deepEqual([popup.log.warnings, popup.log.storageSets], [[], []]);
  });
});

describe("the saved volume", () => {
  it("a saved gain", async () => {
    const popup = await runPopup({ stored: { [K.VOLUME_BOOSTER_LAST_GAIN]: 250 } });
    assert.equal(byId(popup, "volumeSlider").value, String(G.VolumeBooster.percentToSliderPosition(250)));
  });

  it("no saved gain", async () => {
    const popup = await runPopup();
    assert.equal(byId(popup, "volumeSlider").value, String(G.VolumeBooster.percentToSliderPosition(G.VolumeBooster.DEFAULT)));
  });
});

describe("the push when the popup opens", () => {
  const audibleTab = { id: 5, url: "https://example.com/watch", audible: true };
  const boosted = { [K.VOLUME_BOOSTER_ENABLED]: true, [K.VOLUME_BOOSTER_ANTI_CLIP_ENABLED]: true };
  const gainMessages = (popup) => popup.log.messages.filter((m) => m.action === G.Actions.VOLUME_BOOSTER_SET_GAIN);

  it("the booster on with a changed setting and an audible tab", async () => {
    const popup = await runPopup({ stored: boosted, tabs: [audibleTab] });
    await flush();
    assert.deepEqual(gainMessages(popup).map((m) => [m.data.tabId, m.data.antiClip]), [[5, true]]);
  });

  // 開いているタブの問い合わせは、最初のカテゴリ（開いているサイトに合わせる）のために常に 1 回行う。
  // 音量の送信はそれとは別で、ブースターが OFF・設定が中立のときは何も送らない。
  it("the booster off", async () => {
    const popup = await runPopup({ stored: { [K.VOLUME_BOOSTER_ANTI_CLIP_ENABLED]: true }, tabs: [audibleTab] });
    await flush();
    assert.deepEqual([popup.log.tabQueries, gainMessages(popup)], [1, []]);
  });

  it("the booster on with a neutral setting", async () => {
    const popup = await runPopup({ stored: { [K.VOLUME_BOOSTER_ENABLED]: true }, tabs: [audibleTab] });
    await flush();
    assert.deepEqual([popup.log.tabQueries, gainMessages(popup)], [1, []]);
  });

  it("a tab that is not playing sound", async () => {
    const popup = await runPopup({ stored: boosted, tabs: [{ ...audibleTab, audible: false }] });
    await flush();
    assert.deepEqual([popup.log.tabQueries, gainMessages(popup)], [1, []]);
  });

  it("no active tab", async () => {
    const popup = await runPopup({ stored: boosted, tabs: [] });
    await flush();
    assert.deepEqual([popup.log.tabQueries, gainMessages(popup)], [1, []]);
  });

  it("a Firefox build", async () => {
    const popup = await runPopup({ gecko: true, stored: boosted, tabs: [audibleTab] });
    await flush();
    assert.deepEqual([popup.log.tabQueries, gainMessages(popup)], [1, []]);
  });
});

describe("the saved blocked channels", () => {
  it("two saved channels", async () => {
    const popup = await runPopup({ stored: { [K.SEARCH_FIXER_BLOCKED_CHANNELS]: [{ key: "@a", name: "A" }, { key: "@b", name: "B" }] } });
    assert.deepEqual(
      [byId(popup, "blockedChannelsCount").textContent, byId(popup, "blockedChannelsList").querySelectorAll(".blocked-row").length],
      ["2", 2],
    );
  });
});

describe("the color history on open", () => {
  it("a saved history", async () => {
    const popup = await runPopup({ stored: { [K.COLOR_PICKER_HISTORY]: [{ hex: "#ff8000", ts: 1_700_000_000_000 }] } });
    assert.deepEqual(
      [byId(popup, "specimenPill").textContent, byId(popup, "specimenCard").classList.contains("is-empty")],
      ["#FF8000", false],
    );
  });

  it("no saved history", async () => {
    const popup = await runPopup();
    assert.deepEqual(
      [byId(popup, "specimenPill").textContent, byId(popup, "specimenCard").classList.contains("is-empty")],
      ["specimenPillEmpty", true],
    );
  });
});

describe("the eyedropper support", () => {
  it("a browser with the eyedropper", async () => {
    const popup = await runPopup();
    assert.deepEqual([byId(popup, "pickBtn").disabled, byId(popup, "pickerNote").textContent], [undefined, ""]);
  });

  it("a browser without the eyedropper", async () => {
    const popup = await runPopup({ eyeDropper: false });
    assert.deepEqual(
      [byId(popup, "pickBtn").disabled, byId(popup, "pickerNote").classList.contains("is-error"), byId(popup, "pickerNote").textContent],
      [true, true, "eyedropperUnsupported"],
    );
  });
});

describe("the tab shown on open", () => {
  const activePanels = (popup) => ["panelTune", "panelPicker", "panelSettings"].filter((id) => !byId(popup, id).hidden);

  it("the last tab saved in storage", async () => {
    const popup = await runPopup({ stored: { [K.POPUP_LAST_TAB]: G.PopupTabs.PICKER } });
    assert.deepEqual([activePanels(popup), popup.log.sessionRemoved], [["panelPicker"], ["settingsImportSuccess"]]);
  });

  it("no saved tab", async () => {
    const popup = await runPopup();
    assert.deepEqual(activePanels(popup), ["panelTune"]);
  });

  it("right after a settings import", async () => {
    const popup = await runPopup({ stored: { [K.POPUP_LAST_TAB]: G.PopupTabs.PICKER }, session: { settingsImportSuccess: "1" } });
    assert.deepEqual([activePanels(popup), popup.log.sessionRemoved], [["panelSettings"], ["settingsImportSuccess"]]);
  });

  it("the tab is not saved again while opening", async () => {
    const popup = await runPopup({ stored: { [K.POPUP_LAST_TAB]: G.PopupTabs.PICKER } });
    assert.deepEqual(popup.log.messages.filter((m) => m.action === "SAVE_POPUP_STORAGE"), []);
  });

  describe("the tab that matches the open site", () => {
    const withSite = (url, extra = {}) => runPopup({ stored: { [K.POPUP_LAST_TAB]: G.PopupTabs.PICKER }, tabs: [{ id: 3, url }], ...extra });
    const panels = (popup) => ["panelYoutube", "panelAmazon", "panelPicker", "panelSettings"].filter((id) => !byId(popup, id).hidden);

    it("a site with its own category", async () => {
      const popup = await withSite("https://www.youtube.com/watch?v=1");
      assert.deepEqual([panels(popup), byId(popup, "tabYoutube").classList.contains("is-active")], [["panelYoutube"], true]);
    });

    it("the site line names the host above the content", async () => {
      const popup = await withSite("https://www.amazon.co.jp/dp/B0");
      const line = byId(popup, "panelAmazon").children[0];
      assert.deepEqual([line.className, line.textContent, panels(popup)], ["site-context", "siteContextNote", ["panelAmazon"]]);
    });

    it("the site is not saved as the last tab", async () => {
      const popup = await withSite("https://www.youtube.com/");
      assert.deepEqual(popup.log.messages.filter((m) => m.action === "SAVE_POPUP_STORAGE"), []);
    });

    it("a site without a category keeps the last tab", async () => {
      const popup = await withSite("https://example.com/");
      assert.deepEqual([panels(popup), byId(popup, "panelPicker").children.some((c) => c.className === "site-context")], [["panelPicker"], false]);
    });

    it("no active tab keeps the last tab", async () => {
      const popup = await runPopup({ stored: { [K.POPUP_LAST_TAB]: G.PopupTabs.PICKER }, tabs: [] });
      assert.deepEqual(panels(popup), ["panelPicker"]);
    });

    it("right after a settings import the settings tab wins", async () => {
      const popup = await withSite("https://www.youtube.com/", { session: { settingsImportSuccess: "1" } });
      assert.deepEqual(panels(popup), ["panelSettings"]);
    });
  });
});

describe("the status shown for each category", () => {
  const option = (popup, id) => byId(popup, id).querySelector(".category-rail-status").textContent;
  const checked = (popup, ids) => ids.forEach((id) => { byId(popup, id).checked = true; });

  it("every master off shows nothing on the rail", async () => {
    const popup = await runPopup();
    const ids = ["tabYoutube", "tabX", "tabInstagram", "tabTikTok", "tabWikipedia", "tabAmazon", "tabTune", "tabPicker", "tabMemo", "tabSettings"];
    assert.deepEqual(ids.map((id) => option(popup, id)).filter(Boolean), []);
  });

  it("the amazon toggles show how many are on", async () => {
    const popup = await runPopup({ stored: { [K.AMAZON_DELIVERY_TOTAL_ENABLED]: true, [K.AMAZON_MERCHANT_INFO_ENABLED]: true } });
    assert.equal(option(popup, "tabAmazon"), "pillTemplate");
  });

  it("the volume value shows only while the booster is on", async () => {
    const popup = await runPopup({ stored: { [K.VOLUME_BOOSTER_ENABLED]: true } });
    assert.deepEqual([option(popup, "tabTune"), byId(popup, "tabTune").classList.contains("has-status"), byId(popup, "tabTune").title], ["categoryStatusVolume", true, "Tune · categoryStatusVolume"]);
  });

  it("the video features are counted and joined to the volume", async () => {
    const popup = await runPopup({ stored: { [K.VOLUME_BOOSTER_ENABLED]: true, [K.LOUPE_ENABLED]: true } });
    assert.equal(option(popup, "tabTune"), "categoryStatusVolume · categoryStatusVideo");
  });

  it("a change event on a toggle refreshes the status", async () => {
    const popup = await runPopup();
    checked(popup, ["amazonRankingJumpToggle"]);
    popup.document.dispatch("change");
    assert.equal(option(popup, "tabAmazon"), "pillTemplate");
  });

  it("a category with nothing on has no dot and a plain tooltip", async () => {
    const popup = await runPopup();
    assert.deepEqual([byId(popup, "tabAmazon").classList.contains("has-status"), byId(popup, "tabAmazon").title, byId(popup, "tabAmazon").getAttribute("aria-label")], [false, "Amazon", "Amazon"]);
  });

  it("the open category is the only one that can take the focus", async () => {
    const popup = await runPopup({ stored: { [K.POPUP_LAST_TAB]: G.PopupTabs.AMAZON } });
    const ids = ["tabYoutube", "tabAmazon", "tabTune", "tabSettings"];
    assert.deepEqual(ids.map((id) => [byId(popup, id).tabIndex, byId(popup, id).getAttribute("aria-current")]), [[-1, null], [0, "true"], [-1, null], [-1, null]]);
  });
});

describe("the volume section while the booster is off", () => {
  it("the detail rows are folded and the note is shown", async () => {
    const popup = await runPopup();
    assert.deepEqual(
      [byId(popup, "volumeRow").classList.contains("hidden"), byId(popup, "volumeOffNote").hidden],
      [true, false],
    );
  });

  it("the detail rows are shown and the note is hidden while it is on", async () => {
    const popup = await runPopup({ stored: { [K.VOLUME_BOOSTER_ENABLED]: true } });
    assert.deepEqual(
      [byId(popup, "volumeRow").classList.contains("hidden"), byId(popup, "volumeOffNote").hidden],
      [false, true],
    );
  });
});

describe("the sub tab shown on open", () => {
  const hiddenSections = (popup) => ["audioGroupSection", "videoGroupSection"]
    .filter((id) => byId(popup, id).classList.contains("tune-section-hidden"));

  it("a saved sub tab of the tune tab", async () => {
    const popup = await runPopup({ stored: { [K.POPUP_LAST_SUBTAB]: { [G.PopupTabs.TUNE]: "video" } } });
    assert.deepEqual(hiddenSections(popup), ["audioGroupSection"]);
  });

  it("no saved sub tab", async () => {
    const popup = await runPopup();
    assert.deepEqual(hiddenSections(popup), ["videoGroupSection"]);
  });

  it("a saved sub tab that no longer exists", async () => {
    const popup = await runPopup({ stored: { [K.POPUP_LAST_SUBTAB]: { [G.PopupTabs.TUNE]: "gone" } } });
    assert.deepEqual(hiddenSections(popup), ["videoGroupSection"]);
  });

  it("the former amazon sub tab of the tune tab goes back to the first one", async () => {
    const popup = await runPopup({ stored: { [K.POPUP_LAST_SUBTAB]: { [G.PopupTabs.TUNE]: "amazon" } } });
    assert.deepEqual(hiddenSections(popup), ["videoGroupSection"]);
  });
});

describe("the slider names in popup.html", () => {
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "../src/popup/popup.html"), "utf8");

  it("every named range points at an existing translated heading", () => {
    for (const id of ["volumeSlider", "videoGammaSlider", "loupeSizeSlider"]) {
      assert.match(html, new RegExp(`id="${id}"[^>]*aria-labelledby="${id}Label"`));
      assert.match(html, new RegExp(`id="${id}Label" data-i18n="`));
    }
  });
});
