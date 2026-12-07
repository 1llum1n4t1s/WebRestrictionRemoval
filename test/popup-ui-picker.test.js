"use strict";
// popup.js のカテゴリ切替とカラーピッカーの画面更新（setActiveTab・syncValueInputs・renderPalette・onPaletteKeydown・
// renderCurrentHistory）を、偽の要素と記録する依存で確かめる。純粋な変換（rgbToHsl・sanitizeHistory など）は popup-color.test.js が持つ。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");
const { loadPopupFunctions } = require("./_popup-source");
const { createPopupDocument } = require("./_popup-ui-env");

const K = G.StorageKeys;
const getMessage = (key, subs) => (subs === undefined ? key : `${key}(${[].concat(subs).join(",")})`);
/** 書き込みを記録する（同じ値の書き直しを数えるため）。 */
const watch = (element, property) => {
  const writes = [];
  let current = element[property];
  Object.defineProperty(element, property, { get: () => current, set: (value) => { writes.push(value); current = value; } });
  return writes;
};

describe("setActiveTab", () => {
  const IDS = [[G.PopupTabs.TUNE, "tabTune", "panelTune"], [G.PopupTabs.YOUTUBE, "tabYoutube", "panelYoutube"], [G.PopupTabs.PICKER, "tabPicker", "panelPicker"]];

  const setup = ({ ids = IDS, save = () => Promise.resolve() } = {}) => {
    const document = createPopupDocument();
    const registry = ids.map(([id, tab, panel]) => ({ id, tab: document.getElementById(tab), panel: document.getElementById(panel) }));
    const saved = [];
    const logged = [];
    const name = document.getElementById("categoryName");
    const icon = document.getElementById("categoryIcon");
    const trigger = document.getElementById("categoryTrigger");
    const context = loadPopupFunctions(["setActiveTab"], {
      PopupTabs: G.PopupTabs, StorageKeys: K, TAB_REGISTRY: registry,
      pendingClear: null, selectedCategory: () => null, commitPendingClear: () => Promise.resolve(true),
      $categoryName: name, $categoryIcon: icon, $categoryTrigger: trigger,
      savePopupStorage: (data) => { saved.push(JSON.parse(JSON.stringify(data))); return save(data); },
      logStorageError: (label) => (error) => logged.push([label, error.message]),
    });
    return { context, registry, saved, logged, name, icon, trigger };
  };

  it("the chosen tab becomes the active one", () => {
    const s = setup();
    s.context.setActiveTab(G.PopupTabs.YOUTUBE, { persist: false });
    assert.deepEqual(
      s.registry.map(({ tab, panel }) => [tab.classList.contains("is-active"), tab.getAttribute("aria-selected"), tab.hasAttribute("autofocus"), tab.tabIndex, panel.classList.contains("is-active"), panel.hidden]),
      [[false, "false", false, -1, false, true], [true, "true", true, -1, true, false], [false, "false", false, -1, false, true]],
    );
  });

  it("the header shows the name and icon of the chosen tab", () => {
    const s = setup();
    s.context.setActiveTab(G.PopupTabs.PICKER, { persist: false });
    assert.deepEqual([s.name.textContent, s.icon.getAttribute("href")], ["Picker", "#ic-Picker"]);
  });

  it("an unknown tab id falls back to the default tab", () => {
    const s = setup();
    s.context.setActiveTab("gone", { persist: false });
    assert.deepEqual(s.registry.map(({ panel }) => panel.hidden), [false, true, true]);
  });

  it("a tab that is not in the registry", () => {
    const s = setup({ ids: [IDS[0]] });
    s.name.textContent = "before";
    s.context.setActiveTab(G.PopupTabs.PICKER, { persist: false });
    assert.deepEqual([s.name.textContent, s.registry[0].panel.hidden], ["before", true]);
  });

  it("the focus is not moved by default", () => {
    const s = setup();
    s.context.setActiveTab(G.PopupTabs.YOUTUBE, { persist: false });
    assert.equal(s.trigger.focused, undefined);
  });

  it("asking to move the focus", () => {
    const s = setup();
    s.context.setActiveTab(G.PopupTabs.YOUTUBE, { persist: false, focus: true });
    assert.equal(s.trigger.focused, true);
  });

  it("the choice is saved by default", () => {
    const s = setup();
    s.context.setActiveTab(G.PopupTabs.PICKER);
    assert.deepEqual(s.saved, [{ [K.POPUP_LAST_TAB]: G.PopupTabs.PICKER }]);
  });

  it("saving can be turned off", () => {
    const s = setup();
    s.context.setActiveTab(G.PopupTabs.PICKER, { persist: false });
    assert.deepEqual(s.saved, []);
  });

  it("choosing the same tab twice saves twice and leaves the same state", () => {
    const s = setup();
    s.context.setActiveTab(G.PopupTabs.YOUTUBE);
    s.context.setActiveTab(G.PopupTabs.YOUTUBE);
    assert.deepEqual([s.saved, s.registry.map(({ panel }) => panel.hidden)], [[{ [K.POPUP_LAST_TAB]: G.PopupTabs.YOUTUBE }, { [K.POPUP_LAST_TAB]: G.PopupTabs.YOUTUBE }], [true, false, true]]);
  });

  it("a save that fails is logged with its label", async () => {
    const s = setup({ save: () => Promise.reject(new Error("storage-failed")) });
    s.context.setActiveTab(G.PopupTabs.PICKER);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(s.logged, [["popup-last-tab", "storage-failed"]]);
  });
});

describe("syncValueInputs", () => {
  const setup = () => {
    const document = createPopupDocument();
    const inputs = ["hex", "rgb", "hsl"].map((format) => {
      const input = document.createElement("input");
      input.setAttribute("data-fmt-input", format);
      input.value = `old-${format}`;
      input.classList.add("is-invalid");
      return input;
    });
    const context = loadPopupFunctions(["syncValueInputs", "normalizeHex", "hexToRgb", "rgbToHsl"], { ColorPicker: G.ColorPicker, $valueInputs: inputs });
    return { context, inputs };
  };
  const invalid = (inputs) => inputs.map((input) => input.classList.contains("is-invalid"));

  it("an orange color fills every field", () => {
    const s = setup();
    s.context.syncValueInputs("#ff8000");
    assert.deepEqual([s.inputs.map((input) => input.value), invalid(s.inputs)], [["#FF8000", "255, 128, 0", "30°, 100%, 50%"], [false, false, false]]);
  });

  it("an uppercase color without a hash", () => {
    const s = setup();
    s.context.syncValueInputs("0000FF");
    assert.deepEqual(s.inputs.map((input) => input.value), ["#0000FF", "0, 0, 255", "240°, 100%, 50%"]);
  });

  it("the field being typed in is left alone", () => {
    const s = setup();
    s.context.syncValueInputs("#ff8000", { source: s.inputs[1] });
    assert.deepEqual([s.inputs.map((input) => input.value), invalid(s.inputs)], [["#FF8000", "old-rgb", "30°, 100%, 50%"], [false, false, false]]);
  });

  it("no color clears every field", () => {
    const s = setup();
    s.context.syncValueInputs(null);
    assert.deepEqual([s.inputs.map((input) => input.value), invalid(s.inputs)], [["", "", ""], [false, false, false]]);
  });

  it("text that is not a color clears every field", () => {
    const s = setup();
    s.context.syncValueInputs("not a color");
    assert.deepEqual(s.inputs.map((input) => input.value), ["", "", ""]);
  });

  it("a field for an unknown format is emptied", () => {
    const s = setup();
    s.inputs[2].setAttribute("data-fmt-input", "cmyk");
    const writes = watch(s.inputs[2], "value");
    s.context.syncValueInputs("#ff8000");
    assert.deepEqual(writes, [""]);
  });
});

describe("renderPalette", () => {
  const setup = ({ hsv = { h: 120, s: 50, v: 75 }, currentHex = "#40bf40", baseHex = null, messages = getMessage } = {}) => {
    const document = createPopupDocument();
    const el = (id) => document.getElementById(id);
    const elements = {
      $paletteArea: el("paletteArea"), $paletteThumb: el("paletteThumb"), $paletteHue: el("paletteHue"),
      $paletteSaturation: el("paletteSaturation"), $paletteBrightness: el("paletteBrightness"), $palettePill: el("palettePill"),
      $paletteSaturationValue: el("paletteSaturationValue"), $paletteBrightnessValue: el("paletteBrightnessValue"),
      $paletteHueValue: el("paletteHueValue"),
      $paletteAddBtn: el("paletteAddBtn"), $paletteResetBtn: el("paletteResetBtn"),
    };
    const context = loadPopupFunctions(["renderPalette", "i18n"], {
      ColorPicker: G.ColorPicker, paletteHsv: hsv, currentHex, paletteBaseHex: baseHex,
      chrome: { i18n: { getMessage: messages } }, ...elements,
    });
    return { context, ...elements };
  };

  it("the pure hue behind the area", () => {
    const s = setup();
    s.context.renderPalette();
    assert.equal(s.$paletteArea.style.getPropertyValue("--palette-hue"), "#00ff00");
  });

  it("the thumb position follows saturation and brightness", () => {
    const s = setup();
    s.context.renderPalette();
    assert.deepEqual([s.$paletteThumb.style.left, s.$paletteThumb.style.top], ["50%", "25%"]);
  });

  it("the hue slider moves to a new hue", () => {
    const s = setup({ hsv: { h: 200, s: 50, v: 75 } });
    s.$paletteHue.value = "120";
    const writes = watch(s.$paletteHue, "value");
    s.context.renderPalette();
    assert.deepEqual(writes, ["200"]);
  });

  it("the hue slider already at the hue is not rewritten", () => {
    const s = setup();
    s.$paletteHue.value = "120";
    const writes = watch(s.$paletteHue, "value");
    s.context.renderPalette();
    assert.deepEqual(writes, []);
  });

  it("the saturation and brightness sliders with their value text", () => {
    const s = setup();
    s.context.renderPalette();
    assert.deepEqual(
      [s.$paletteSaturation.value, s.$paletteSaturation.getAttribute("aria-valuetext"), s.$paletteBrightness.value, s.$paletteBrightness.getAttribute("aria-valuetext")],
      ["50", "palettePercentValue(50)", "75", "palettePercentValue(75)"],
    );
  });

  it("the value readouts beside the three sliders", () => {
    const s = setup();
    s.context.renderPalette();
    assert.deepEqual(
      [s.$paletteSaturationValue.textContent, s.$paletteBrightnessValue.textContent, s.$paletteHueValue.textContent, s.$paletteHue.getAttribute("aria-valuetext")],
      ["palettePercentValue(50)", "palettePercentValue(75)", "120°", "120°"],
    );
  });

  it("the pill with a color", () => {
    const s = setup();
    s.context.renderPalette();
    assert.equal(s.$palettePill.textContent, "palettePillValue(120,50,75)");
  });

  it("the pill falls back when the message is missing", () => {
    const s = setup({ messages: () => "" });
    s.context.renderPalette();
    assert.equal(s.$palettePill.textContent, "120° / 50% / 75%");
  });

  it("the pill without a color", () => {
    const s = setup({ currentHex: null });
    s.context.renderPalette();
    assert.equal(s.$palettePill.textContent, "— — —");
  });

  it("a pill that already shows the text is not rewritten", () => {
    const s = setup();
    s.$palettePill.textContent = "palettePillValue(120,50,75)";
    const writes = watch(s.$palettePill, "textContent");
    s.context.renderPalette();
    assert.deepEqual(writes, []);
  });

  it("the add button with a color", () => {
    const s = setup();
    s.context.renderPalette();
    assert.equal(s.$paletteAddBtn.disabled, false);
  });

  it("the add button without a color", () => {
    const s = setup({ currentHex: null });
    s.context.renderPalette();
    assert.equal(s.$paletteAddBtn.disabled, true);
  });

  it("the reset button without a base color", () => {
    const s = setup();
    s.context.renderPalette();
    assert.equal(s.$paletteResetBtn.disabled, true);
  });

  it("the reset button while the color equals the base", () => {
    const s = setup({ baseHex: "#40bf40" });
    s.context.renderPalette();
    assert.equal(s.$paletteResetBtn.disabled, true);
  });

  it("the reset button after the color moved from the base", () => {
    const s = setup({ baseHex: "#ff0000" });
    s.context.renderPalette();
    assert.equal(s.$paletteResetBtn.disabled, false);
  });
});

describe("onPaletteKeydown", () => {
  const setup = () => {
    const applied = [];
    const context = loadPopupFunctions(["onPaletteKeydown"], {
      paletteHsv: { h: 200, s: 50, v: 60 },
      applyPaletteHsv: (hsv) => applied.push({ ...hsv }),
    });
    const press = (key, shiftKey = false) => {
      let prevented = 0;
      context.onPaletteKeydown({ key, shiftKey, preventDefault: () => { prevented += 1; } });
      return prevented;
    };
    return { applied, press };
  };

  it("ArrowLeft lowers the saturation by one", () => {
    const s = setup();
    assert.deepEqual([s.press("ArrowLeft"), s.applied], [1, [{ h: 200, s: 49, v: 60 }]]);
  });

  it("ArrowRight raises the saturation by one", () => {
    const s = setup();
    s.press("ArrowRight");
    assert.deepEqual(s.applied, [{ h: 200, s: 51, v: 60 }]);
  });

  it("ArrowUp raises the brightness by one", () => {
    const s = setup();
    s.press("ArrowUp");
    assert.deepEqual(s.applied, [{ h: 200, s: 50, v: 61 }]);
  });

  it("ArrowDown lowers the brightness by one", () => {
    const s = setup();
    s.press("ArrowDown");
    assert.deepEqual(s.applied, [{ h: 200, s: 50, v: 59 }]);
  });

  it("Shift makes the step ten", () => {
    const s = setup();
    s.press("ArrowRight", true);
    assert.deepEqual(s.applied, [{ h: 200, s: 60, v: 60 }]);
  });

  it("Shift with ArrowUp raises the brightness by ten", () => {
    const s = setup();
    s.press("ArrowUp", true);
    assert.deepEqual(s.applied, [{ h: 200, s: 50, v: 70 }]);
  });

  it("Shift with ArrowLeft lowers the saturation by ten", () => {
    const s = setup();
    s.press("ArrowLeft", true);
    assert.deepEqual(s.applied, [{ h: 200, s: 40, v: 60 }]);
  });

  it("Shift with ArrowDown lowers the brightness by ten", () => {
    const s = setup();
    s.press("ArrowDown", true);
    assert.deepEqual(s.applied, [{ h: 200, s: 50, v: 50 }]);
  });

  it("another key does nothing", () => {
    const s = setup();
    assert.deepEqual([s.press("a"), s.applied], [0, []]);
  });
});

describe("renderCurrentHistory", () => {
  const SAVED = [{ hex: "#ff8000", ts: 1000 }, { hex: "#00ff00", ts: 2000 }];

  const setup = ({ currentHex = "#00ff00", history = SAVED, messages = getMessage } = {}) => {
    const document = createPopupDocument();
    const no = document.getElementById("specimenNo");
    const time = document.getElementById("specimenTime");
    no.textContent = "keep";
    time.textContent = "keep";
    const context = loadPopupFunctions(["renderCurrentHistory", "findHistoryIndex", "normalizeHex", "i18n"], {
      ColorPicker: G.ColorPicker, currentHex, history, formatTime: (ts) => `T${ts}`,
      chrome: { i18n: { getMessage: messages } }, $specimenNo: no, $specimenTime: time,
    });
    return { context, no, time };
  };

  it("no current color", () => {
    const s = setup({ currentHex: null });
    s.context.renderCurrentHistory(1000);
    assert.deepEqual([s.no.textContent, s.time.textContent], ["keep", "keep"]);
  });

  it("a color saved first in the history", () => {
    const s = setup({ currentHex: "#ff8000" });
    s.context.renderCurrentHistory(1000);
    assert.equal(s.no.textContent, "specimenNoSaved(01)");
  });

  it("a color saved second in the history", () => {
    const s = setup();
    s.context.renderCurrentHistory(1000);
    assert.equal(s.no.textContent, "specimenNoSaved(02)");
  });

  it("a saved color when the message is missing", () => {
    const s = setup({ messages: () => "" });
    s.context.renderCurrentHistory(1000);
    assert.equal(s.no.textContent, "No. 02");
  });

  it("a color that is not saved", () => {
    const s = setup({ currentHex: "#123456" });
    s.context.renderCurrentHistory(1000);
    assert.equal(s.no.textContent, "specimenNoEmpty");
  });

  it("a color that is not saved when the message is missing", () => {
    const s = setup({ currentHex: "#123456", messages: () => "" });
    s.context.renderCurrentHistory(1000);
    assert.equal(s.no.textContent, "—");
  });

  it("a valid time", () => {
    const s = setup();
    s.context.renderCurrentHistory(1234);
    assert.equal(s.time.textContent, "specimenTimeSaved(T1234)");
  });

  it("a valid time when the message is missing", () => {
    const s = setup({ messages: () => "" });
    s.context.renderCurrentHistory(1234);
    assert.equal(s.time.textContent, "T1234");
  });

  it("time zero", () => {
    const s = setup();
    s.context.renderCurrentHistory(0);
    assert.equal(s.time.textContent, "specimenTimeSaved(T0)");
  });

  it("a negative time", () => {
    const s = setup();
    s.context.renderCurrentHistory(-1);
    assert.equal(s.time.textContent, "specimenTimeEmpty");
  });

  it("no time", () => {
    const s = setup();
    s.context.renderCurrentHistory(null);
    assert.equal(s.time.textContent, "specimenTimeEmpty");
  });

  it("a time that is not a number", () => {
    const s = setup();
    s.context.renderCurrentHistory(Number.NaN);
    assert.equal(s.time.textContent, "specimenTimeEmpty");
  });

  it("the last time inside the date range", () => {
    const s = setup();
    s.context.renderCurrentHistory(8.64e15);
    assert.equal(s.time.textContent, "specimenTimeSaved(T8640000000000000)");
  });

  it("an infinite time", () => {
    const s = setup();
    s.context.renderCurrentHistory(Number.POSITIVE_INFINITY);
    assert.equal(s.time.textContent, "specimenTimeEmpty");
  });

  it("a time beyond the date range", () => {
    const s = setup();
    s.context.renderCurrentHistory(8.64e15 + 1);
    assert.equal(s.time.textContent, "specimenTimeEmpty");
  });

  it("an empty time when the message is missing", () => {
    const s = setup({ messages: () => "" });
    s.context.renderCurrentHistory(null);
    assert.equal(s.time.textContent, "—");
  });

  it("no time given for a saved color uses its saved time", () => {
    const s = setup({ currentHex: "#ff8000" });
    s.context.renderCurrentHistory();
    assert.equal(s.time.textContent, "specimenTimeSaved(T1000)");
  });

  it("no time given for a color that is not saved", () => {
    const s = setup({ currentHex: "#123456" });
    s.context.renderCurrentHistory();
    assert.equal(s.time.textContent, "specimenTimeEmpty");
  });

  it("text that is already shown is not rewritten", () => {
    const s = setup();
    s.no.textContent = "specimenNoSaved(02)";
    const writes = watch(s.no, "textContent");
    s.context.renderCurrentHistory(1000);
    assert.deepEqual(writes, []);
  });
});

describe("commitPendingClear", () => {
  const setup = ({ pending = true, update = () => Promise.resolve() } = {}) => {
    const document = createPopupDocument();
    const updates = [];
    const shown = [];
    const restored = [];
    const context = loadPopupFunctions(["commitPendingClear"], {
      pendingClear: pending ? { timer: 0, snapshot: [{ hex: "#ff8000", ts: 1 }], external: null, hex: null } : null,
      clearTimeout, hideUndoToast: () => {}, i18n: (key) => key,
      updateHistory: (op) => { updates.push(op); return update(op); },
      restoreClearedView: (p) => restored.push(p.snapshot.length),
      showStatus: (text, kind) => shown.push([text, kind]),
      document, clearUnsent: false,
      $undoToastBtn: document.getElementById("undoToastBtn"),
      $clearHistoryBtn: document.getElementById("clearHistoryBtn"),
    });
    return { context, updates, shown, restored, document };
  };

  it("a history changed elsewhere is shown instead of being deleted", async () => {
    const s = setup();
    s.context.pendingClear.external = [{ hex: "#112233", ts: 2 }, { hex: "#ff8000", ts: 1 }];
    const result = await s.context.commitPendingClear();
    assert.deepEqual([result, s.updates, s.restored, s.shown], [true, [], [1], [["pickerHistoryChangedElsewhere", "warn"]]]);
  });

  it("the unsent flag is up while the deletion waits and down afterwards", async () => {
    let release;
    const s = setup({ update: () => new Promise((resolve) => { release = resolve; }) });
    const done = s.context.commitPendingClear();
    const during = s.context.clearUnsent;
    release();
    await done;
    assert.deepEqual([during, s.context.clearUnsent], [true, false]);
  });

  it("a repeated call sends the deletion once", async () => {
    const s = setup();
    const results = [await s.context.commitPendingClear(), await s.context.commitPendingClear()];
    assert.deepEqual([results, s.updates], [[true, true], ["clear"]]);
  });

  it("a failed deletion restores the screen and reports the error", async () => {
    const s = setup({ update: () => Promise.reject(new Error("down")) });
    const result = await s.context.commitPendingClear();
    assert.deepEqual([result, s.restored, s.shown], [false, [1], [["pickerHistorySaveFailed", "error"]]]);
  });
});

describe("flushPendingClearOnClose", () => {
  const setup = (state) => {
    const sent = [];
    const context = loadPopupFunctions(["flushPendingClearOnClose"], {
      pendingClear: null, clearUnsent: false, clearTimeout, ...state,
      chrome: { runtime: { sendMessage: (message) => { sent.push(message.operation); return Promise.resolve({ ok: true }); } } },
    });
    return { context, sent };
  };

  it("a confirmed but unsent deletion is sent directly on close", () => {
    const s = setup({ clearUnsent: true });
    s.context.flushPendingClearOnClose();
    assert.deepEqual(s.sent, ["clear"]);
  });

  it("nothing is sent when no deletion is waiting", () => {
    const s = setup({});
    s.context.flushPendingClearOnClose();
    assert.deepEqual(s.sent, []);
  });
});

describe("commitInputColor", () => {
  it("a failed deletion does not add the color", async () => {
    const updates = [];
    const context = loadPopupFunctions(["commitInputColor"], {
      normalizeHex: (hex) => hex,
      commitPendingClear: () => Promise.resolve(false),
      updateHistory: (op) => { updates.push(op); return Promise.resolve(); },
      showStatus: () => {}, i18n: (key) => key, setCurrentColor: () => {}, renderHistory: () => {},
    });
    await context.commitInputColor("#ff8000");
    assert.deepEqual(updates, []);
  });
});
