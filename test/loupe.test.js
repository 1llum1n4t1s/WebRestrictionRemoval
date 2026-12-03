"use strict";
// loupe.js のライフサイクル（設定の読み取りと反映・起動・撤去）、キャプチャの取得と Blob URL 管理、入力と環境変化への追従。
// body の無い文書は loupe-bodyless.test.js が見る。倍率・サイズ・位置の計算（Loupe の純粋関数）は actions.test.js が見る。
// 実ブラウザの描画（背景画像の見た目）は対象外で、ここでは背景に設定した値と要素の有無を確かめる。
// 判定: 残す。倍率・位置の計算は actions 側の純粋関数テストが覆い済みで、ここは設定通知・capture の世代管理・
// Blob URL の解放・リスナーの後始末など、vm 上の content script でしか証明できない層だけを持つ。
// dataUrlToBlobURL の MIME 判定・復号は Loupe.decodeDataUrl（src/lib/actions-loupe.js）へ取り出し済みで、その純粋関数テストは actions-loupe-volume.test.js が持つ。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const G = require("./_load-actions");

const K = G.StorageKeys;
const LENS_ID = G.Loupe.LENS_ID;
const source = fs.readFileSync(path.join(__dirname, "../src/content/loupe.js"), "utf8");
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };

// 画像として意味のない 3 バイト（"abc"）。MIME の判定と復号結果だけを確かめる。
const BASE64_ABC = "YWJj";

class FakeElement {
  constructor() { this.style = {}; this.children = []; this.id = ""; this.className = ""; this.attributes = {}; this.textContent = ""; this.parent = null; this.shadow = null; }
  attachShadow() { this.shadow = new FakeElement(); return this.shadow; }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  setAttribute(name, value) { this.attributes[name] = value; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
}

/**
 * ブラウザの代わりに、sendMessage（保留して手動で応答）・タイマー・rAF・リスナー表を持つ環境を組み立てる。
 * 起動時の初期評価（readSettingsAndApply）まで済ませて返す。
 */
const loadLoupe = async ({ stored = { [K.LOUPE_ENABLED]: true }, hidden = false, orphan = false, storageFails = false } = {}) => {
  const storage = { ...stored };
  const writes = [];
  const body = new FakeElement();
  const documentListeners = new Map();
  const windowListeners = new Map();
  const observers = [];
  const captures = [];
  const timers = new Map();
  const frames = new Map();
  const blobs = [];
  const revoked = [];
  const warnings = [];
  const fetched = [];
  const hooks = {};
  let timerId = 0;
  let reads = 0;
  let onChanged;
  const messageListeners = [];
  const document = {
    hidden, body, documentElement: new FakeElement(),
    createElement: () => new FakeElement(),
    addEventListener(type, fn) { documentListeners.set(type, fn); },
    removeEventListener(type) { documentListeners.delete(type); },
  };
  const window = {
    innerWidth: 1000, innerHeight: 800,
    addEventListener(type, fn) { windowListeners.set(type, fn); },
    removeEventListener(type) { windowListeners.delete(type); },
  };
  window.top = window;
  const runtime = {
    id: orphan ? undefined : "test-extension",
    onMessage: { addListener: (fn) => messageListeners.push(fn) },
    sendMessage: () => new Promise((resolve, reject) => { captures.push({ resolve, reject }); }),
  };
  const context = vm.createContext({
    window, document, console: { ...console, warn: (...args) => warnings.push(args) },
    Loupe: G.Loupe, StorageKeys: K, Actions: G.Actions,
    SenderCheck: { isFromBackground: (sender) => sender?.fromBackground === true },
    MutationObserver: class { constructor(fn) { this.fn = fn; observers.push(this); this.connected = false; } observe() { this.connected = true; } disconnect() { this.connected = false; } },
    requestAnimationFrame: (fn) => { const id = ++timerId; frames.set(id, fn); return id; },
    cancelAnimationFrame: (id) => { frames.delete(id); },
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    URL: {
      createObjectURL: (blob) => { blobs.push(blob); hooks.afterBlob?.(); return `blob:${blobs.length}`; },
      revokeObjectURL: (url) => { revoked.push(url); },
    },
    Blob, TextEncoder, atob, Uint8Array, decodeURIComponent,
    fetch: async (url) => { fetched.push(url); return { blob: async () => new Blob(["fetched"], { type: "image/png" }) }; },
    chrome: {
      runtime,
      storage: {
        local: {
          get: async (keys) => {
            reads++;
            if (storageFails) throw new Error("storage down");
            return Object.fromEntries(keys.filter((key) => key in storage).map((key) => [key, storage[key]]));
          },
          set: async (patch) => { writes.push({ ...patch }); Object.assign(storage, patch); },
        },
        onChanged: { addListener: (fn) => { onChanged = fn; } },
      },
    },
  });
  vm.runInContext(source, context);
  await settle();
  const h = {
    document, window, runtime, storage, writes, body, captures, blobs, revoked, warnings, fetched, observers, hooks,
    documentListeners, windowListeners, timers, frames,
    reads: () => reads,
    lens: () => body.children[0] ?? null,
    surface: () => body.children[0]?.shadow.children[1],
    badge: () => body.children[0]?.shadow.children[1].children[1],
    /** 保留中の最初の capture に応答する。 */
    respond: (index, response) => captures[index].resolve(response),
    runTimers: async () => { const due = [...timers.entries()]; timers.clear(); for (const [, timer] of due) timer.fn(); await settle(); },
    runFrames: () => { const due = [...frames.entries()]; frames.clear(); for (const [, fn] of due) fn(); },
    change: async (changes, area = "local") => { onChanged(changes, area); await settle(); },
    message: async (req, sender) => { for (const fn of messageListeners) fn(req, sender); await settle(); },
    // 保存値を書き換えて同じ通知を起こす。
    set: async (patch) => { Object.assign(storage, patch); await h.change(Object.fromEntries(Object.keys(patch).map((k) => [k, {}]))); },
  };
  return h;
};

const okCapture = (dataUrl = `data:image/jpeg;base64,${BASE64_ABC}`) => ({ ok: true, dataUrl });

describe("readSettingsAndApply", () => {
  describe("起動時の判定", () => {
    it("a disabled loupe builds no lens", async () => {
      const h = await loadLoupe({ stored: { [K.LOUPE_ENABLED]: false } });
      assert.deepStrictEqual({ lens: h.lens(), captures: h.captures.length }, { lens: null, captures: 0 });
    });

    it("an enabled loupe builds a lens with the default size and zoom", async () => {
      const h = await loadLoupe();
      assert.deepStrictEqual(
        { id: h.lens().id, width: h.lens().style.width, height: h.lens().style.height, badge: h.badge().textContent, captures: h.captures.length },
        { id: LENS_ID, width: "220px", height: "220px", badge: "2.5×", captures: 1 },
      );
    });

    it("a stored zoom and size are applied", async () => {
      const h = await loadLoupe({ stored: { [K.LOUPE_ENABLED]: true, [K.LOUPE_ZOOM]: 4, [K.LOUPE_SIZE]: 300 } });
      assert.deepStrictEqual({ width: h.lens().style.width, badge: h.badge().textContent }, { width: "300px", badge: "4×" });
    });

    it("an invalid zoom and an oversized lens fall back to the allowed values", async () => {
      const h = await loadLoupe({ stored: { [K.LOUPE_ENABLED]: true, [K.LOUPE_ZOOM]: 7, [K.LOUPE_SIZE]: 5000 } });
      assert.deepStrictEqual({ width: h.lens().style.width, badge: h.badge().textContent }, { width: "1000px", badge: "2.5×" });
    });

    it("a hidden document builds no lens", async () => {
      const h = await loadLoupe({ hidden: true });
      assert.equal(h.lens(), null);
    });

    it("an orphaned content script builds no lens", async () => {
      const h = await loadLoupe({ orphan: true });
      assert.equal(h.lens(), null);
    });

    it("a storage failure leaves the loupe off without throwing", async () => {
      const h = await loadLoupe({ storageFails: true });
      assert.equal(h.lens(), null);
    });

    it("the lens shows a loading tint until the first capture arrives", async () => {
      const h = await loadLoupe();
      assert.deepStrictEqual(
        { image: h.surface().style.backgroundImage, color: h.surface().style.backgroundColor },
        { image: "none", color: "rgba(0,0,0,0.2)" },
      );
    });
  });

  describe("通知による再評価", () => {
    it("a storage change in another area is ignored", async () => {
      const h = await loadLoupe();
      h.storage[K.LOUPE_ENABLED] = false;
      await h.change({ [K.LOUPE_ENABLED]: {} }, "sync");
      assert.notEqual(h.lens(), null);
    });

    it("a change to an unrelated key is ignored", async () => {
      const h = await loadLoupe();
      h.storage[K.LOUPE_ENABLED] = false;
      await h.change({ unrelated: {} });
      assert.notEqual(h.lens(), null);
    });

    it("turning the loupe off removes the lens, the listeners and the observer", async () => {
      const h = await loadLoupe();
      // 最初のキャプチャが保留の間は、設定の再読み込みは完了待ちになる（applyInFlight）。
      h.respond(0, okCapture());
      await settle();
      await h.set({ [K.LOUPE_ENABLED]: false });
      assert.deepStrictEqual(
        { lens: h.lens(), mousemove: h.documentListeners.has("mousemove"), click: h.documentListeners.has("click"),
          scroll: h.windowListeners.has("scroll"), resize: h.windowListeners.has("resize"), observing: h.observers[0].connected },
        { lens: null, mousemove: false, click: false, scroll: false, resize: false, observing: false },
      );
    });

    it("a message from the background re-reads the settings", async () => {
      const h = await loadLoupe({ stored: { [K.LOUPE_ENABLED]: false } });
      h.storage[K.LOUPE_ENABLED] = true;
      await h.message({ action: G.Actions.APPLY_LOUPE_CS }, { fromBackground: true });
      assert.notEqual(h.lens(), null);
    });

    it("a message from anywhere else is ignored", async () => {
      const h = await loadLoupe({ stored: { [K.LOUPE_ENABLED]: false } });
      h.storage[K.LOUPE_ENABLED] = true;
      await h.message({ action: G.Actions.APPLY_LOUPE_CS }, { fromBackground: false });
      assert.equal(h.lens(), null);
    });

    it("a message with another action is ignored", async () => {
      const h = await loadLoupe({ stored: { [K.LOUPE_ENABLED]: false } });
      h.storage[K.LOUPE_ENABLED] = true;
      await h.message({ action: "SOMETHING_ELSE" }, { fromBackground: true });
      assert.equal(h.lens(), null);
    });

    it("a zoom change on an active lens updates the badge and the image size without a second lens", async () => {
      const h = await loadLoupe();
      h.respond(0, okCapture());
      await settle();
      await h.set({ [K.LOUPE_ZOOM]: 4 });
      assert.deepStrictEqual(
        { lenses: h.body.children.length, badge: h.badge().textContent, size: h.surface().style.backgroundSize },
        { lenses: 1, badge: "4×", size: "4000px 3200px" },
      );
    });

    it("a size change on an active lens resizes it without a second lens", async () => {
      const h = await loadLoupe();
      h.respond(0, okCapture());
      await settle();
      await h.set({ [K.LOUPE_SIZE]: 400 });
      assert.deepStrictEqual({ lenses: h.body.children.length, width: h.lens().style.width }, { lenses: 1, width: "400px" });
    });
  });

  describe("設定読み取りの重なり", () => {
    it("notifications that arrive during a read are collapsed into one follow-up read", async () => {
      const h = await loadLoupe({ stored: { [K.LOUPE_ENABLED]: false } });
      const before = h.reads();
      // 3 通知を連続で受ける。1 回目が読み取り中の間の残り 2 回は、後追い 1 回にまとまる。
      h.change({ [K.LOUPE_ENABLED]: {} });
      h.change({ [K.LOUPE_ENABLED]: {} });
      h.change({ [K.LOUPE_ENABLED]: {} });
      await settle();
      await h.runTimers();
      assert.equal(h.reads() - before, 2);
    });
  });
});

describe("requestCaptureAndUpdate", () => {
  it("a successful capture becomes the lens background", async () => {
    const h = await loadLoupe();
    h.respond(0, okCapture());
    await settle();
    assert.deepStrictEqual(
      { image: h.surface().style.backgroundImage, size: h.surface().style.backgroundSize },
      { image: 'url("blob:1")', size: "2500px 2000px" },
    );
  });

  it("a failed response keeps the loading tint and logs the reason", async () => {
    const h = await loadLoupe();
    h.respond(0, { ok: false, error: "quota" });
    await settle();
    assert.deepStrictEqual(
      { image: h.surface().style.backgroundImage, warnings: h.warnings },
      { image: "none", warnings: [["[WebViewingAssist] loupe capture failed:", "quota"]] },
    );
  });

  it("a rejected request keeps the lens and logs the exception", async () => {
    const h = await loadLoupe();
    const error = new Error("Extension context invalidated");
    h.captures[0].reject(error);
    await settle();
    assert.deepStrictEqual(
      { lens: h.lens() !== null, warnings: h.warnings },
      { lens: true, warnings: [["[WebViewingAssist] loupe capture exception:", error]] },
    );
  });

  it("a result that arrives after the loupe was turned off is dropped", async () => {
    const h = await loadLoupe();
    h.respond(0, okCapture());
    await settle();
    h.windowListeners.get("scroll")();
    await h.runTimers();
    await h.set({ [K.LOUPE_ENABLED]: false });
    h.respond(1, okCapture());
    await settle();
    assert.deepStrictEqual({ blobs: h.blobs.length, lens: h.lens() }, { blobs: 1, lens: null });
  });

  it("a loupe turned off while the image is being converted revokes the new blob URL", async () => {
    const h = await loadLoupe();
    h.hooks.afterBlob = () => {
      h.document.hidden = true;
      h.documentListeners.get("visibilitychange")();
    };
    h.respond(0, okCapture());
    await settle();
    assert.deepStrictEqual({ revoked: h.revoked, lens: h.lens() }, { revoked: ["blob:1"], lens: null });
  });

  it("a result from a previous session does not reach the new lens", async () => {
    const h = await loadLoupe();
    h.respond(0, okCapture());
    await settle();
    h.windowListeners.get("scroll")();
    await h.runTimers();
    await h.set({ [K.LOUPE_ENABLED]: false });
    await h.set({ [K.LOUPE_ENABLED]: true });
    h.respond(1, okCapture());
    await settle();
    assert.deepStrictEqual({ blobs: h.blobs.length, image: h.surface().style.backgroundImage }, { blobs: 1, image: "none" });
  });

  it("the next capture revokes the previous blob URL", async () => {
    const h = await loadLoupe();
    h.respond(0, okCapture());
    await settle();
    h.windowListeners.get("scroll")();
    await h.runTimers();
    h.respond(1, okCapture());
    await settle();
    assert.deepStrictEqual({ revoked: h.revoked, image: h.surface().style.backgroundImage }, { revoked: ["blob:1"], image: 'url("blob:2")' });
  });

  it("turning the loupe off revokes the current blob URL", async () => {
    const h = await loadLoupe();
    h.respond(0, okCapture());
    await settle();
    await h.set({ [K.LOUPE_ENABLED]: false });
    assert.deepStrictEqual(h.revoked, ["blob:1"]);
  });

  it("a recapture requested during a capture runs once after it finishes", async () => {
    const h = await loadLoupe();
    h.windowListeners.get("scroll")();
    await h.runTimers();
    assert.equal(h.captures.length, 1, "進行中は新しい要求を送らない");
    h.respond(0, okCapture());
    await settle();
    await h.runTimers();
    assert.equal(h.captures.length, 2);
  });

  it("an orphaned content script removes the lens instead of capturing", async () => {
    const h = await loadLoupe();
    h.respond(0, okCapture());
    await settle();
    h.runtime.id = undefined;
    h.windowListeners.get("scroll")();
    await h.runTimers();
    assert.deepStrictEqual({ lens: h.lens(), captures: h.captures.length, mousemove: h.documentListeners.has("mousemove") }, { lens: null, captures: 1, mousemove: false });
  });
});

describe("dataUrlToBlobURL", () => {
  const capturedBlob = async (dataUrl) => {
    const h = await loadLoupe();
    h.respond(0, okCapture(dataUrl));
    await settle();
    return h;
  };

  it("a base64 jpeg", async () => {
    const h = await capturedBlob(`data:image/jpeg;base64,${BASE64_ABC}`);
    assert.deepStrictEqual({ type: h.blobs[0].type, text: await h.blobs[0].text() }, { type: "image/jpeg", text: "abc" });
  });

  it("a mime outside the image whitelist is downgraded to octet-stream", async () => {
    const h = await capturedBlob(`data:text/html;base64,${BASE64_ABC}`);
    assert.equal(h.blobs[0].type, "application/octet-stream");
  });

  it("an image mime that is not allowed (svg) is downgraded to octet-stream", async () => {
    const h = await capturedBlob(`data:image/svg+xml;base64,${BASE64_ABC}`);
    assert.equal(h.blobs[0].type, "application/octet-stream");
  });

  it("a percent-encoded payload without base64", async () => {
    const h = await capturedBlob("data:image/png,a%20b");
    assert.deepStrictEqual({ type: h.blobs[0].type, text: await h.blobs[0].text() }, { type: "image/png", text: "a b" });
  });

  it("a payload that atob rejects falls back to fetch", async () => {
    const h = await capturedBlob("data:image/jpeg;base64,***");
    assert.deepStrictEqual({ fetched: h.fetched, type: h.blobs[0].type }, { fetched: ["data:image/jpeg;base64,***"], type: "image/png" });
  });

  it("a string that is not a data URL falls back to fetch", async () => {
    const h = await capturedBlob("not-a-data-url");
    assert.deepStrictEqual({ fetched: h.fetched, type: h.blobs[0].type }, { fetched: ["not-a-data-url"], type: "image/png" });
  });
});

describe("入力と環境変化", () => {
  it("mouse moves in one frame schedule a single position update", async () => {
    const h = await loadLoupe();
    h.documentListeners.get("mousemove")({ clientX: 500, clientY: 400 });
    h.documentListeners.get("mousemove")({ clientX: 510, clientY: 410 });
    assert.equal(h.frames.size, 1);
  });

  it("the frame places the lens and its image at the last mouse position", async () => {
    const h = await loadLoupe();
    h.documentListeners.get("mousemove")({ clientX: 500, clientY: 400 });
    h.runFrames();
    const position = G.Loupe.computeLensPosition(500, 400, 220);
    const background = G.Loupe.computeBackgroundPosition(500, 400, 2.5, 110);
    assert.deepStrictEqual(
      { left: h.lens().style.left, top: h.lens().style.top, position: h.surface().style.backgroundPosition },
      { left: `${position.left}px`, top: `${position.top}px`, position: `${background.bgX}px ${background.bgY}px` },
    );
  });

  it("a left click turns the loupe off, stops the click and writes the setting back", async () => {
    const h = await loadLoupe();
    const event = { button: 0, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
    h.documentListeners.get("click")(event);
    await settle();
    assert.deepStrictEqual(
      { lens: h.lens(), prevented: event.prevented, stopped: event.stopped, writes: h.writes },
      { lens: null, prevented: true, stopped: true, writes: [{ [K.LOUPE_ENABLED]: false }] },
    );
  });

  it("a right click is left to the page", async () => {
    const h = await loadLoupe();
    const event = { button: 2, preventDefault() { throw new Error("must not prevent"); }, stopPropagation() { throw new Error("must not stop"); } };
    h.documentListeners.get("click")(event);
    assert.deepStrictEqual({ lens: h.lens() !== null, writes: h.writes }, { lens: true, writes: [] });
  });

  it("scrolls in a burst collapse into one debounced recapture", async () => {
    const h = await loadLoupe();
    h.respond(0, okCapture());
    await settle();
    h.windowListeners.get("scroll")();
    h.windowListeners.get("scroll")();
    assert.deepStrictEqual([...h.timers.values()].map((t) => t.ms), [G.Loupe.RECAPTURE_DEBOUNCE_MS]);
  });

  it("a resize recaptures and recomputes the image size", async () => {
    const h = await loadLoupe();
    h.respond(0, okCapture());
    await settle();
    h.window.innerWidth = 2000;
    h.windowListeners.get("resize")();
    assert.deepStrictEqual({ size: h.surface().style.backgroundSize, timers: h.timers.size }, { size: "5000px 2000px", timers: 1 });
  });

  it("a change among the body children schedules a recapture", async () => {
    const h = await loadLoupe();
    h.observers[0].fn();
    assert.equal(h.timers.size, 1);
  });

  it("hiding the tab removes the lens but keeps the stored setting", async () => {
    const h = await loadLoupe();
    h.document.hidden = true;
    await h.documentListeners.get("visibilitychange")();
    assert.deepStrictEqual({ lens: h.lens(), writes: h.writes }, { lens: null, writes: [] });
  });

  it("coming back to the tab restores the lens while the setting is on", async () => {
    const h = await loadLoupe();
    h.respond(0, okCapture());
    await settle();
    h.document.hidden = true;
    await h.documentListeners.get("visibilitychange")();
    h.document.hidden = false;
    await h.documentListeners.get("visibilitychange")();
    await settle();
    assert.notEqual(h.lens(), null);
  });

  it("a page hide that is not a bfcache freeze removes the lens and the visibility listener", async () => {
    const h = await loadLoupe();
    h.windowListeners.get("pagehide")({ persisted: false });
    assert.deepStrictEqual({ lens: h.lens(), visibility: h.documentListeners.has("visibilitychange") }, { lens: null, visibility: false });
  });

  it("a page hide into the bfcache keeps the lens", async () => {
    const h = await loadLoupe();
    h.windowListeners.get("pagehide")({ persisted: true });
    assert.deepStrictEqual({ lens: h.lens() !== null, visibility: h.documentListeners.has("visibilitychange") }, { lens: true, visibility: true });
  });
});
