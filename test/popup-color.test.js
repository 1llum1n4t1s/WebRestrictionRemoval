"use strict";
// popup.js のカラーピッカー部分: 色変換・履歴の整形・採取・コピーの分岐を、偽の DOM と API で確かめる。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");
const { loadPopupFunctions } = require("./_popup-source");
const copy = (value) => JSON.parse(JSON.stringify(value));

describe("rgbToHsl", () => {
  const { rgbToHsl } = loadPopupFunctions(["rgbToHsl"]);
  const hsl = (r, g, b) => copy(rgbToHsl({ r, g, b }));

  it("black", () => {
    assert.deepEqual(hsl(0, 0, 0), { h: 0, s: 0, l: 0 });
  });

  it("white", () => {
    assert.deepEqual(hsl(255, 255, 255), { h: 0, s: 0, l: 100 });
  });

  it("a mid gray has no hue or saturation", () => {
    assert.deepEqual(hsl(128, 128, 128), { h: 0, s: 0, l: 50 });
  });

  it("pure red", () => {
    assert.deepEqual(hsl(255, 0, 0), { h: 0, s: 100, l: 50 });
  });

  it("pure green", () => {
    assert.deepEqual(hsl(0, 255, 0), { h: 120, s: 100, l: 50 });
  });

  it("pure blue", () => {
    assert.deepEqual(hsl(0, 0, 255), { h: 240, s: 100, l: 50 });
  });

  it("red-dominant with blue above green wraps the hue past 300", () => {
    assert.deepEqual(hsl(255, 0, 128), { h: 330, s: 100, l: 50 });
  });

  it("yellow (red-dominant with green above blue) does not wrap the hue", () => {
    assert.deepEqual(hsl(255, 255, 0), { h: 60, s: 100, l: 50 });
  });

  it("cyan (green-dominant tie with blue)", () => {
    assert.deepEqual(hsl(0, 255, 255), { h: 180, s: 100, l: 50 });
  });

  it("a light color uses the lightness above one half for saturation", () => {
    assert.deepEqual(hsl(255, 200, 200), { h: 0, s: 100, l: 89 });
  });

  it("a dark color uses the lightness below one half for saturation", () => {
    assert.deepEqual(hsl(0, 0, 128), { h: 240, s: 100, l: 25 });
  });
});

describe("sanitizeHistory", () => {
  const { sanitizeHistory } = loadPopupFunctions(["sanitizeHistory", "normalizeHex"], { ColorPicker: G.ColorPicker });
  const clean = (raw) => copy(sanitizeHistory(raw));

  for (const [name, raw] of [["null", null], ["a string", "#ffffff"], ["an object", { hex: "#ffffff" }]]) {
    it(`${name} instead of a list`, () => {
      assert.deepEqual(clean(raw), []);
    });
  }

  it("an empty list", () => {
    assert.deepEqual(clean([]), []);
  });

  it("entries that are not objects", () => {
    assert.deepEqual(clean([null, 5, "#ffffff", { hex: "#112233", ts: 1 }]), [{ hex: "#112233", ts: 1 }]);
  });

  it("an entry with an invalid color", () => {
    assert.deepEqual(clean([{ hex: "oops", ts: 1 }, { hex: "#112233", ts: 2 }]), [{ hex: "#112233", ts: 2 }]);
  });

  it("a short or upper-case color is normalized", () => {
    assert.deepEqual(clean([{ hex: "#ABC", ts: 1 }]), [{ hex: "#aabbcc", ts: 1 }]);
  });

  it("a repeated color keeps the first entry", () => {
    assert.deepEqual(clean([{ hex: "#112233", ts: 5 }, { hex: "#112233", ts: 9 }]), [{ hex: "#112233", ts: 5 }]);
  });

  it("the same color in a different case counts as a repeat", () => {
    assert.deepEqual(clean([{ hex: "#aabbcc", ts: 1 }, { hex: "#AABBCC", ts: 2 }]), [{ hex: "#aabbcc", ts: 1 }]);
  });

  it("a missing timestamp becomes null", () => {
    assert.deepEqual(clean([{ hex: "#112233" }]), [{ hex: "#112233", ts: null }]);
  });

  it("a null timestamp becomes null", () => {
    assert.deepEqual(clean([{ hex: "#112233", ts: null }]), [{ hex: "#112233", ts: null }]);
  });

  it("a numeric string timestamp is converted", () => {
    assert.deepEqual(clean([{ hex: "#112233", ts: "1234" }]), [{ hex: "#112233", ts: 1234 }]);
  });

  it("a zero timestamp is kept", () => {
    assert.deepEqual(clean([{ hex: "#112233", ts: 0 }]), [{ hex: "#112233", ts: 0 }]);
  });

  it("a negative timestamp becomes null", () => {
    assert.deepEqual(clean([{ hex: "#112233", ts: -1 }]), [{ hex: "#112233", ts: null }]);
  });

  it("a non-numeric timestamp becomes null", () => {
    assert.deepEqual(clean([{ hex: "#112233", ts: "soon" }]), [{ hex: "#112233", ts: null }]);
  });

  it("exactly the history limit of entries are all kept", () => {
    const raw = Array.from({ length: 20 }, (_, i) => ({ hex: "#" + i.toString(16).padStart(6, "0"), ts: i }));

    assert.deepEqual(clean(raw), raw);
  });

  it("an entry without a color", () => {
    assert.deepEqual(clean([{ ts: 1 }, { hex: "#112233", ts: 2 }]), [{ hex: "#112233", ts: 2 }]);
  });

  it("more entries than the history limit are cut after the limit", () => {
    const raw = Array.from({ length: 25 }, (_, i) => ({ hex: "#" + i.toString(16).padStart(6, "0"), ts: i }));

    const result = clean(raw);

    assert.equal(result.length, 20);
    assert.deepEqual(result.at(-1), { hex: "#000013", ts: 19 });
  });
});

describe("onPick", () => {
  const setup = ({ dropper = async () => ({ sRGBHex: "#336699" }), history = async () => {}, clipboard = async () => {},
    disabled = false, defaultFormat = "hex", hexIncludeHash = true } = {}) => {
    const log = { history: [], colors: [], renders: 0, clipboard: [], statuses: [], classes: [], buttonStates: [] };
    const button = {
      get disabled() { return this._disabled; },
      set disabled(value) { this._disabled = value; log.buttonStates.push(value); },
      _disabled: disabled,
    };
    const note = {
      textContent: "",
      classList: { add: (name) => log.classes.push(["add", name]), remove: (name) => log.classes.push(["remove", name]) },
    };
    class EyeDropper { open() { return dropper(); } }
    const context = loadPopupFunctions(["onPick", "normalizeHex", "formatColor", "hexToRgb", "rgbToHsl"], {
      ColorPicker: G.ColorPicker, $pickBtn: button, $pickerNote: note, EyeDropper, defaultFormat, hexIncludeHash,
      Date: { now: () => 1234 },
      i18n: (key, ...subs) => [key, ...subs].join("|"),
      updateHistory: async (...args) => { log.history.push(copy(args)); return history(); },
      commitPendingClear: async () => true,
      setCurrentColor: (...args) => log.colors.push(copy(args)),
      renderHistory: () => { log.renders++; },
      navigator: { clipboard: { writeText: async (text) => { log.clipboard.push(text); return clipboard(); } } },
      showStatus: (...args) => log.statuses.push(args),
    });
    return { context, log, button, note };
  };

  it("a button that is already busy", async () => {
    const { context, log } = setup({ disabled: true });

    await context.onPick();

    assert.deepEqual(log.history, []);
    assert.deepEqual(log.buttonStates, []);
  });

  it("a picked color is saved, shown, and copied in the default format", async () => {
    const { context, log, note } = setup();

    await context.onPick();

    assert.deepEqual(log.history, [["add", { hex: "#336699", ts: 1234 }]]);
    assert.deepEqual(log.colors, [["#336699", { time: 1234 }]]);
    assert.equal(log.renders, 1);
    assert.deepEqual(log.clipboard, ["#336699".toUpperCase()]);
    assert.deepEqual(log.statuses, [["pickerCopyOk|HEX|#336699", "ok"]]);
    assert.equal(note.textContent, "pickerNoteRetake");
    assert.deepEqual(log.classes.at(-1), ["remove", "is-error"]);
  });

  it("the button is busy while picking and free afterwards", async () => {
    const { context, log, button } = setup();

    await context.onPick();

    assert.deepEqual(log.buttonStates, [true, false]);
    assert.equal(button.disabled, false);
  });

  it("the default format is RGB", async () => {
    const { context, log } = setup({ defaultFormat: "rgb" });

    await context.onPick();

    assert.deepEqual(log.clipboard, ["rgb(51, 102, 153)"]);
  });

  it("the HEX copy leaves out the hash when so configured", async () => {
    const { context, log } = setup({ hexIncludeHash: false });

    await context.onPick();

    assert.deepEqual(log.clipboard, ["336699"]);
  });

  it("the clipboard refuses the copy", async () => {
    const { context, log, note } = setup({ clipboard: async () => { throw new Error("denied"); } });

    await context.onPick();

    assert.deepEqual(log.statuses, [["pickerCopyFail|HEX|#336699", "warn"]]);
    assert.equal(note.textContent, "pickerNoteRetake");
  });

  it("the history cannot be saved", async () => {
    const { context, log, note, button } = setup({ history: async () => { throw new Error("storage-failed"); } });

    await context.onPick();

    assert.deepEqual(log.colors, [["#336699", { time: 1234 }]]);
    assert.equal(log.renders, 0);
    assert.deepEqual(log.clipboard, []);
    assert.equal(note.textContent, "pickerHistorySaveFailed");
    assert.deepEqual(log.classes.at(-1), ["add", "is-error"]);
    assert.equal(button.disabled, false);
  });

  it("the user cancels the picker", async () => {
    const { context, log, note } = setup({ dropper: async () => { throw Object.assign(new Error("cancel"), { name: "AbortError" }); } });

    await context.onPick();

    assert.equal(note.textContent, "pickerNoteCancelled");
    assert.deepEqual(log.classes.filter(([action]) => action === "add"), []);
    assert.deepEqual(log.history, []);
  });

  it("the picker fails for another reason", async () => {
    const { context, log, note } = setup({ dropper: async () => { throw new Error("boom"); } });

    await context.onPick();

    assert.equal(note.textContent, "pickerNoteFailed");
    assert.deepEqual(log.classes.at(-1), ["add", "is-error"]);
  });

  it("the picker returns an unreadable color", async () => {
    const { context, log, note } = setup({ dropper: async () => ({ sRGBHex: "nonsense" }) });

    await context.onPick();

    assert.equal(note.textContent, "pickerNoteFailed");
    assert.deepEqual(log.history, []);
  });

  it("the picker returns no result", async () => {
    const { context, note } = setup({ dropper: async () => undefined });

    await context.onPick();

    assert.equal(note.textContent, "pickerNoteFailed");
  });
});

describe("onCopyClick", () => {
  const setup = ({ currentHex = "#336699", hexIncludeHash = true, clipboard = async () => {}, messages } = {}) => {
    const log = { clipboard: [], statuses: [], timers: [], classes: [] };
    const glyph = { textContent: "✓?" };
    const makeButton = (props = {}) => ({
      disabled: false, dataset: { copy: "rgb" }, ...props,
      classList: { add: (name) => log.classes.push(["add", name]), remove: (name) => log.classes.push(["remove", name]) },
      querySelector: () => (props.noGlyph ? null : glyph),
    });
    const context = loadPopupFunctions(["onCopyClick", "formatColor", "normalizeHex", "hexToRgb", "rgbToHsl"], {
      ColorPicker: G.ColorPicker, currentHex, hexIncludeHash,
      i18n: messages ?? ((key, ...subs) => [key, ...subs].join("|")),
      navigator: { clipboard: { writeText: async (text) => { log.clipboard.push(text); return clipboard(); } } },
      showStatus: (...args) => log.statuses.push(args),
      setTimeout: (fn, delay) => log.timers.push([fn, delay]),
    });
    return { context, log, glyph, makeButton };
  };

  it("a disabled button", async () => {
    const { context, log, makeButton } = setup();

    await context.onCopyClick({ currentTarget: makeButton({ disabled: true }) });

    assert.deepEqual(log.clipboard, []);
  });

  it("no color picked yet", async () => {
    const { context, log, makeButton } = setup({ currentHex: null });

    await context.onCopyClick({ currentTarget: makeButton() });

    assert.deepEqual(log.clipboard, []);
  });

  it("an unknown format on the button", async () => {
    const { context, log, makeButton } = setup();

    await context.onCopyClick({ currentTarget: makeButton({ dataset: { copy: "cmyk" } }) });

    assert.deepEqual(log.clipboard, []);
  });

  it("a copied color shows the done label and a status", async () => {
    const { context, log, glyph, makeButton } = setup();

    await context.onCopyClick({ currentTarget: makeButton() });

    assert.deepEqual(log.clipboard, ["rgb(51, 102, 153)"]);
    assert.deepEqual(log.classes, [["add", "is-copied"]]);
    assert.equal(glyph.textContent, "copyBtnDone");
    assert.deepEqual(log.statuses, [["copyOkToast|RGB|rgb(51, 102, 153)", "ok"]]);
    assert.deepEqual(log.timers.map(([, delay]) => delay), [1100]);
  });

  it("the done label returns to the normal label after the delay", async () => {
    const { context, log, glyph, makeButton } = setup();
    await context.onCopyClick({ currentTarget: makeButton() });

    log.timers[0][0]();

    assert.equal(glyph.textContent, "copyBtnLabel");
    assert.deepEqual(log.classes.at(-1), ["remove", "is-copied"]);
  });

  it("a locale without the done label keeps the current glyph", async () => {
    const { context, glyph, makeButton } = setup({ messages: (key) => (key.startsWith("copyBtn") ? "" : key) });

    await context.onCopyClick({ currentTarget: makeButton() });

    assert.equal(glyph.textContent, "✓?");
  });

  it("a button without a glyph still reports the copy", async () => {
    const { context, log, makeButton } = setup();

    await context.onCopyClick({ currentTarget: makeButton({ noGlyph: true }) });

    assert.deepEqual(log.classes, []);
    assert.deepEqual(log.timers, []);
    assert.deepEqual(log.statuses, [["copyOkToast|RGB|rgb(51, 102, 153)", "ok"]]);
  });

  it("the HEX copy follows the hash setting", async () => {
    const { context, log, makeButton } = setup({ hexIncludeHash: false });

    await context.onCopyClick({ currentTarget: makeButton({ dataset: { copy: "hex" } }) });

    assert.deepEqual(log.clipboard, ["336699"]);
  });

  it("the clipboard refuses the copy", async () => {
    const { context, log, makeButton } = setup({ clipboard: async () => { throw new Error("denied"); } });

    await context.onCopyClick({ currentTarget: makeButton() });

    assert.deepEqual(log.statuses, [["copyFailToast", "warn"]]);
    assert.deepEqual(log.classes, []);
  });
});
