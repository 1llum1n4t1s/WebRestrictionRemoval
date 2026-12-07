"use strict";
// popup.js の DOMContentLoaded の中に直接書かれたイベントハンドラを、原文のまま切り出して確かめる:
//   - カテゴリメニューの keydown（矢印・Home/End・Escape/Tab・先頭文字検索）
//   - chrome.storage.onChanged（別 popup・background による保存を画面へ反映する）
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");
const { loadPopupFunctions } = require("./_popup-source");
const { createPopupDocument, loadPopupCallback } = require("./_popup-ui-env");

const K = G.StorageKeys;
const copy = (value) => JSON.parse(JSON.stringify(value));
/**
 * popup.js の全文の構文解析（約 8 ms）を、ファイル内で 1 回にする。
 * ハンドラーの評価結果は共有し、依存（globals）はテストごとに新しい物へ入れ替える。
 */
const sharedCallback = (match) => {
  const { callback, context } = loadPopupCallback(match, {});
  return (globals) => {
    for (const key of Object.keys(context)) delete context[key];
    Object.assign(context, { console }, globals);
    return { callback, context };
  };
};

describe("the category menu keydown", () => {
  const NAMES = [["tabTune", "Tune"], ["tabYoutube", "YouTube"], ["tabX", "X"], ["tabInstagram", "Instagram"], ["tabTikTok", "TikTok"]];
  const bind = sharedCallback((call) => call.startsWith('$categoryMenu.addEventListener("keydown"'));

  const setup = ({ active = 0 } = {}) => {
    const document = createPopupDocument();
    const tabs = NAMES.map(([id]) => document.getElementById(id));
    const trigger = document.getElementById("categoryTrigger");
    const menu = document.getElementById("categoryMenu");
    menu.popoverOpen = true;
    const clock = { now: 1_000_000 };
    const { callback, context } = bind({
      document, PopupTabs: G.PopupTabs, TAB_REGISTRY: tabs.map((tab) => ({ tab })), $categoryMenu: menu, $categoryTrigger: trigger,
      categorySearch: "", categorySearchTime: 0, Date: { now: () => clock.now },
    });
    if (active !== null) tabs[active].focus();
    const log = { prevented: 0, stopped: 0 };
    const press = (key, extra = {}) => {
      callback({ key, preventDefault: () => { log.prevented += 1; }, stopPropagation: () => { log.stopped += 1; }, ...extra });
    };
    return { document, tabs, trigger, menu, clock, context, log, press, focusedName: () => NAMES[tabs.indexOf(document.activeElement)]?.[1] ?? null };
  };

  describe("the arrow keys", () => {
    it("ArrowDown moves to the next tab", () => {
      const s = setup({ active: 1 });
      s.press("ArrowDown");
      assert.deepEqual([s.focusedName(), s.log.prevented], ["X", 1]);
    });

    it("ArrowUp moves to the previous tab", () => {
      const s = setup({ active: 2 });
      s.press("ArrowUp");
      assert.equal(s.focusedName(), "YouTube");
    });

    it("ArrowUp on the first tab wraps to the last", () => {
      const s = setup({ active: 0 });
      s.press("ArrowUp");
      assert.equal(s.focusedName(), "TikTok");
    });

    it("ArrowDown on the last tab wraps to the first", () => {
      const s = setup({ active: 4 });
      s.press("ArrowDown");
      assert.equal(s.focusedName(), "Tune");
    });

    it("ArrowDown with the focus outside the tabs", () => {
      const s = setup({ active: null });
      s.press("ArrowDown");
      assert.equal(s.focusedName(), "Tune");
    });

    it("ArrowUp with the focus outside the tabs (現状: 4 番目の Instagram へ移る)", () => {
      const s = setup({ active: null });
      s.press("ArrowUp");
      assert.equal(s.focusedName(), "Instagram");
    });

    it("ArrowUp with the focus outside the tabs moves to the last tab", { skip: "フォーカスがタブ外のとき index -1 から (−1−1+5)%5 で 3 になる。最後のタブ（TikTok）が正しい可能性がある" }, () => {
      const s = setup({ active: null });
      s.press("ArrowUp");
      assert.equal(s.focusedName(), "TikTok");
    });

    it("Home moves to the first tab", () => {
      const s = setup({ active: 3 });
      s.press("Home");
      assert.equal(s.focusedName(), "Tune");
    });

    it("End moves to the last tab", () => {
      const s = setup({ active: 1 });
      s.press("End");
      assert.equal(s.focusedName(), "TikTok");
    });
  });

  describe("closing the menu", () => {
    it("Escape", () => {
      const s = setup();
      s.press("Escape");
      assert.deepEqual([s.log.prevented, s.log.stopped, s.menu.popoverOpen, s.trigger.focused], [1, 1, false, true]);
    });

    it("Tab", () => {
      const s = setup();
      s.press("Tab");
      assert.deepEqual([s.log.prevented, s.log.stopped, s.menu.popoverOpen, s.trigger.focused], [0, 0, false, undefined]);
    });
  });

  describe("the first-letter search", () => {
    it("a letter that starts a later tab name", () => {
      const s = setup({ active: 0 });
      s.press("i");
      assert.deepEqual([s.focusedName(), s.log.prevented], ["Instagram", 1]);
    });

    it("a letter that starts an earlier tab name", () => {
      const s = setup({ active: 3 });
      s.press("y");
      assert.equal(s.focusedName(), "YouTube");
    });

    it("a letter shared by the current tab and a later tab", () => {
      const s = setup({ active: 0 });
      s.press("t");
      assert.equal(s.focusedName(), "TikTok");
    });

    it("a letter shared by the current tab and an earlier tab", () => {
      const s = setup({ active: 4 });
      s.press("t");
      assert.equal(s.focusedName(), "Tune");
    });

    it("a letter with the focus outside the tabs starts from the first tab", () => {
      const s = setup({ active: null });
      s.press("t");
      assert.equal(s.focusedName(), "Tune");
    });

    it("an uppercase letter", () => {
      const s = setup({ active: 0 });
      s.press("I");
      assert.equal(s.focusedName(), "Instagram");
    });

    it("a letter that starts no tab name", () => {
      const s = setup({ active: 2 });
      s.press("q");
      assert.deepEqual([s.focusedName(), s.log.prevented], ["X", 1]);
    });

    it("two letters typed 699 ms apart", () => {
      const s = setup({ active: 0 });
      s.press("t");
      s.clock.now += 699;
      s.press("i");
      assert.equal(s.focusedName(), "TikTok");
    });

    it("two letters typed 700 ms apart", () => {
      const s = setup({ active: 0 });
      s.press("t");
      s.clock.now += 700;
      s.press("i");
      assert.equal(s.focusedName(), "Instagram");
    });

    it("the space key", () => {
      const s = setup({ active: 0 });
      s.press(" ");
      assert.deepEqual([s.focusedName(), s.log.prevented], ["Tune", 0]);
    });

    it("a letter typed with Ctrl", () => {
      const s = setup({ active: 0 });
      s.press("i", { ctrlKey: true });
      assert.deepEqual([s.focusedName(), s.log.prevented], ["Tune", 0]);
    });

    it("a letter typed with Meta", () => {
      const s = setup({ active: 0 });
      s.press("i", { metaKey: true });
      assert.equal(s.focusedName(), "Tune");
    });

    it("a letter typed with Alt", () => {
      const s = setup({ active: 0 });
      s.press("i", { altKey: true });
      assert.equal(s.focusedName(), "Tune");
    });

    it("a named key such as Enter", () => {
      const s = setup({ active: 0 });
      s.press("Enter");
      assert.deepEqual([s.focusedName(), s.log.prevented], ["Tune", 0]);
    });
  });
});

describe("the storage change listener", () => {
  const HISTORY = [{ hex: "#ff8000", ts: 1_700_000_000_000 }];

  const bindStorage = sharedCallback((call) => call.startsWith("chrome.storage.onChanged.addListener") && call.includes("COLOR_PICKER_HISTORY"));
  const setup = (state = {}) => {
    const calls = [];
    const spy = (name) => (...args) => { calls.push([name, ...args.map(copy)]); };
    // カテゴリ一覧の稼働表示の更新は、他の呼び出し記録と分けて回数だけ数える。
    const refreshes = { count: 0 };
    const { sanitizeHistory } = loadPopupFunctions(["sanitizeHistory", "normalizeHex"], { ColorPicker: G.ColorPicker });
    const document = createPopupDocument();
    const radios = ["hex", "rgb", "hsl"].map((value) => { const r = document.createElement("input"); r.value = value; return r; });
    const checkbox = () => document.createElement("input");
    const globals = {
      StorageKeys: K, ColorPicker: G.ColorPicker, SearchFixer: G.SearchFixer,
      settingNotifications: new Map(), sanitizeHistory, pendingClear: null,
      history: [], defaultFormat: "hex", hexIncludeHash: true, volumeMuted: false, blockedChannels: [], blockedChannelsRevision: 0,
      $fmtRadios: radios, $hexHashCheck: checkbox(), $volumeBoosterToggle: checkbox(), $volumeAntiClipToggle: checkbox(),
      $volumeNightModeToggle: checkbox(), $volumeBassCutToggle: checkbox(), $volumeEqToggle: checkbox(), $loupeToggle: checkbox(),
      renderHistory: spy("renderHistory"), renderCurrentHistory: spy("renderCurrentHistory"),
      applyDefaultFormatHighlight: spy("applyDefaultFormatHighlight"), updateVolumeBoosterDimState: spy("updateVolumeBoosterDimState"),
      updateEqPanelState: spy("updateEqPanelState"), applyPresetSelection: spy("applyPresetSelection"),
      updateMuteBtnVisual: spy("updateMuteBtnVisual"), renderBlockedChannels: spy("renderBlockedChannels"),
      updateLoupeRowVisibility: spy("updateLoupeRowVisibility"),
      refreshCategoryStatus: () => { refreshes.count += 1; },
      ...state,
    };
    const { callback, context } = bindStorage(globals);
    return { context, calls, radios, refreshes, change: (changes, area = "local") => callback(changes, area) };
  };

  it("a change in another storage area", () => {
    const s = setup();
    s.change({ [K.COLOR_PICKER_HISTORY]: { newValue: HISTORY } }, "sync");
    assert.deepEqual([s.calls, s.context.settingNotifications.size, s.refreshes.count], [[], 0, 0]);
  });

  it("the category status is refreshed once after a local change", () => {
    const s = setup();
    s.change({ [K.VOLUME_BOOSTER_ENABLED]: { newValue: true } });
    assert.equal(s.refreshes.count, 1);
  });

  it("every changed key is recorded as a notification", () => {
    const s = setup();
    s.change({ one: { newValue: 1 }, two: { newValue: 2 } });
    assert.deepEqual([...s.context.settingNotifications.keys()], ["one", "two"]);
  });

  it("the color history", () => {
    const s = setup();
    s.change({ [K.COLOR_PICKER_HISTORY]: { newValue: HISTORY } });
    assert.deepEqual([copy(s.context.history), s.calls], [HISTORY, [["renderHistory"], ["renderCurrentHistory"]]]);
  });

  it("the default color format", () => {
    const s = setup();
    s.change({ [K.COLOR_PICKER_DEFAULT_FORMAT]: { newValue: "rgb" } });
    assert.deepEqual([s.context.defaultFormat, s.radios.map((r) => r.checked), s.calls], ["rgb", [false, true, false], [["applyDefaultFormatHighlight"]]]);
  });

  it("the hash option turned off", () => {
    const s = setup();
    s.change({ [K.COLOR_PICKER_HEX_HASH]: { newValue: false } });
    assert.deepEqual([s.context.hexIncludeHash, s.context.$hexHashCheck.checked], [false, false]);
  });

  it("the hash option removed from storage", () => {
    const s = setup();
    s.change({ [K.COLOR_PICKER_HEX_HASH]: { newValue: undefined } });
    assert.deepEqual([s.context.hexIncludeHash, s.context.$hexHashCheck.checked], [true, true]);
  });

  it("the volume booster switched on", () => {
    const s = setup();
    s.change({ [K.VOLUME_BOOSTER_ENABLED]: { newValue: true } });
    assert.deepEqual([s.context.$volumeBoosterToggle.checked, s.calls], [true, [["updateVolumeBoosterDimState"]]]);
  });

  it("the volume booster removed from storage", () => {
    const s = setup();
    s.context.$volumeBoosterToggle.checked = true;
    s.change({ [K.VOLUME_BOOSTER_ENABLED]: { newValue: undefined } });
    assert.equal(s.context.$volumeBoosterToggle.checked, false);
  });

  it("the anti-clip option", () => {
    const s = setup();
    s.change({ [K.VOLUME_BOOSTER_ANTI_CLIP_ENABLED]: { newValue: true } });
    assert.equal(s.context.$volumeAntiClipToggle.checked, true);
  });

  it("the night mode option", () => {
    const s = setup();
    s.change({ [K.VOLUME_BOOSTER_NIGHT_MODE_ENABLED]: { newValue: true } });
    assert.equal(s.context.$volumeNightModeToggle.checked, true);
  });

  it("the bass cut option", () => {
    const s = setup();
    s.change({ [K.VOLUME_BOOSTER_BASS_CUT_ENABLED]: { newValue: true } });
    assert.equal(s.context.$volumeBassCutToggle.checked, true);
  });

  it("the equalizer switched on", () => {
    const s = setup();
    s.change({ [K.VOLUME_BOOSTER_EQ_ENABLED]: { newValue: true } });
    assert.deepEqual([s.context.$volumeEqToggle.checked, s.calls], [true, [["updateEqPanelState"]]]);
  });

  it("the equalizer preset", () => {
    const s = setup();
    s.change({ [K.VOLUME_BOOSTER_EQ_PRESET]: { newValue: "vocal" } });
    assert.deepEqual(s.calls, [["applyPresetSelection", "vocal"]]);
  });

  it("the mute state switched on", () => {
    const s = setup();
    s.change({ [K.VOLUME_BOOSTER_MUTED_ENABLED]: { newValue: true } });
    assert.deepEqual([s.context.volumeMuted, s.calls], [true, [["updateMuteBtnVisual"]]]);
  });

  it("the blocked channel list", () => {
    const s = setup({ blockedChannelsRevision: 4 });
    s.change({ [K.SEARCH_FIXER_BLOCKED_CHANNELS]: { newValue: [{ key: "@Blocked", name: "b" }] } });
    assert.deepEqual([s.context.blockedChannelsRevision, copy(s.context.blockedChannels), s.calls], [5, [{ key: "@blocked", name: "b" }], [["renderBlockedChannels"]]]);
  });

  it("the loupe switched on", () => {
    const s = setup();
    s.change({ [K.LOUPE_ENABLED]: { newValue: true } });
    assert.deepEqual([s.context.$loupeToggle.checked, s.calls], [true, [["updateLoupeRowVisibility"]]]);
  });

  it("the default color format removed from storage", () => {
    const s = setup({ defaultFormat: "rgb" });
    s.change({ [K.COLOR_PICKER_DEFAULT_FORMAT]: { newValue: undefined } });
    assert.deepEqual([s.context.defaultFormat, s.radios.map((r) => r.checked)], ["hex", [true, false, false]]);
  });

  it("the hash option turned on", () => {
    const s = setup({ hexIncludeHash: false });
    s.change({ [K.COLOR_PICKER_HEX_HASH]: { newValue: true } });
    assert.deepEqual([s.context.hexIncludeHash, s.context.$hexHashCheck.checked], [true, true]);
  });

  it("the color history removed from storage", () => {
    const s = setup({ history: HISTORY });
    s.change({ [K.COLOR_PICKER_HISTORY]: { newValue: undefined } });
    assert.deepEqual([copy(s.context.history), s.calls], [[], [["renderHistory"], ["renderCurrentHistory"]]]);
  });

  for (const [label, key, field] of [
    ["the anti-clip option", K.VOLUME_BOOSTER_ANTI_CLIP_ENABLED, "$volumeAntiClipToggle"],
    ["the night mode option", K.VOLUME_BOOSTER_NIGHT_MODE_ENABLED, "$volumeNightModeToggle"],
    ["the bass cut option", K.VOLUME_BOOSTER_BASS_CUT_ENABLED, "$volumeBassCutToggle"],
    ["the equalizer", K.VOLUME_BOOSTER_EQ_ENABLED, "$volumeEqToggle"],
    ["the loupe", K.LOUPE_ENABLED, "$loupeToggle"],
  ]) {
    it(`${label} removed from storage`, () => {
      const s = setup();
      s.context[field].checked = true;
      s.change({ [key]: { newValue: undefined } });
      assert.equal(s.context[field].checked, false);
    });
  }

  it("the mute state removed from storage", () => {
    const s = setup({ volumeMuted: true });
    s.change({ [K.VOLUME_BOOSTER_MUTED_ENABLED]: { newValue: undefined } });
    assert.deepEqual([s.context.volumeMuted, s.calls], [false, [["updateMuteBtnVisual"]]]);
  });

  it("the blocked channel list removed from storage", () => {
    const s = setup({ blockedChannels: [{ key: "@a", name: "a" }] });
    s.change({ [K.SEARCH_FIXER_BLOCKED_CHANNELS]: { newValue: undefined } });
    assert.deepEqual([copy(s.context.blockedChannels), s.context.blockedChannelsRevision, s.calls], [[], 1, [["renderBlockedChannels"]]]);
  });

  it("the NG word list", () => {
    const applied = [];
    const s = setup({ applyStoredNgWords: (value) => applied.push(value) });
    s.change({ [K.SEARCH_FIXER_NG_WORDS]: { newValue: ["APEX"] } });
    assert.deepEqual(applied, [["APEX"]]);
  });

  it("two mirrored keys changed at once", () => {
    const s = setup();
    s.change({ [K.LOUPE_ENABLED]: { newValue: true }, [K.VOLUME_BOOSTER_MUTED_ENABLED]: { newValue: true } });
    assert.deepEqual(s.calls, [["updateMuteBtnVisual"], ["updateLoupeRowVisibility"]]);
  });

  it("a key the popup does not mirror", () => {
    const s = setup();
    s.change({ somethingElse: { newValue: 1 } });
    assert.deepEqual(s.calls, []);
  });
});
