"use strict";
// video-gamma.js / video-fill.js（ガンマ補正・黒帯除去の content script）を vm で動かし、
// 動画の inline style・監視・通知経路を確かめる。補正式（VideoGamma / VideoFill の純粋関数）は actions-video.test.js が見る。
// 判定: 残す。inline style の退避と復元・observer・rAF・listener の後始末は、本番ソースを vm で動かす層でしか証明できない。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { StorageKeys, VideoGamma, VideoFill, Actions } = require("./_load-actions");

// vm.Script はファイル内で使い回し、テストごとの再コンパイルを避ける。
const scripts = {
  gamma: new vm.Script(fs.readFileSync(path.join(__dirname, "../src/content/video-gamma.js"), "utf8")),
  fill: new vm.Script(fs.readFileSync(path.join(__dirname, "../src/content/video-fill.js"), "utf8")),
};

const ORIGINAL = ["original", "important"];
const ORIGINAL_ORIGIN = ["left top", ""];
// 1920x1080 の動画に 21:9 を当てたときの補正（fill は scale(1.333)）。
const APPLIED = {
  gamma: ["url(#" + VideoGamma.FILTER_ID + ")", "important"],
  fill: ["scale(1.333)", "important"],
};

const fixture = (kind, { runtimeId = "extension", inline = true } = {}) => {
  const prefix = kind === "gamma" ? "VIDEO_GAMMA" : "VIDEO_FILL";
  const property = kind === "gamma" ? "filter" : "transform";
  const values = new Map(inline ? [[property, [...ORIGINAL]], ["transform-origin", [...ORIGINAL_ORIGIN]]] : []);
  const listeners = [];
  const video = { nodeType: 1, tagName: "VIDEO", isConnected: true, readyState: 1,
    videoWidth: 1920, videoHeight: 1080,
    style: { getPropertyValue: (k) => values.get(k)?.[0] || "",
      getPropertyPriority: (k) => values.get(k)?.[1] || "",
      setProperty: (k, v, p) => values.set(k, [v, p]), removeProperty: (k) => values.delete(k) },
    hasAttribute: () => false,
    addEventListener: (name, fn, options) => listeners.push({ name, fn, signal: options.signal }) };
  let resolveInitial, change, message, requests = 0, scans = 0, controllers = 0, parses = 0, observer, raf, host;
  const events = {};
  const chrome = { runtime: { id: runtimeId, onMessage: { addListener: (fn) => { message = fn; } } },
    storage: { local: { get: () => new Promise((resolve) => { requests++; resolveInitial = resolve; }) },
      onChanged: { addListener: (fn) => { change = fn; } } } };
  const document = { documentElement: {}, body: { appendChild: (el) => { host = el; } },
    getElementsByTagName: () => { scans++; return video.isConnected ? [video] : []; },
    getElementById: () => host,
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, replaceChildren() {}, remove() { host = null; } }),
    importNode: (node) => node };
  const context = vm.createContext({ window: { addEventListener: (name, fn) => { events[name] = fn; } },
    document, chrome, StorageKeys, VideoGamma, VideoFill, Actions,
    // 送信元の検証は actions-core 側の責務。ここでは background 由来かどうかだけを印で渡す。
    SenderCheck: { isFromBackground: (sender) => sender?.fromBackground === true },
    DOMParser: class { parseFromString() { parses++; return { documentElement: {} }; } },
    AbortController: class extends AbortController { constructor() { super(); controllers++; } },
    MutationObserver: class { constructor(fn) { observer = this; this.callback = fn; } observe() { this.connected = true; } disconnect() { this.connected = false; } },
    requestAnimationFrame: (fn) => { raf = fn; return 1; }, cancelAnimationFrame: () => { raf = null; } });
  scripts[kind].runInContext(context);
  return { video, values, chrome, property, events,
    /** 現在の補正対象プロパティ（[値, priority]）。無ければ undefined。 */
    get style() { return values.get(property); },
    get origin() { return values.get("transform-origin"); },
    initial: async (data = {}) => { resolveInitial(data); await Promise.resolve(); await Promise.resolve(); },
    patch(data, area = "local") { change(Object.fromEntries(Object.entries(data).map(([k, newValue]) => [k, { newValue }])), area); },
    settings(enabled) { return { [StorageKeys[`${prefix}_ENABLED`]]: enabled,
      ...(kind === "gamma" ? { [StorageKeys.VIDEO_GAMMA_VALUE]: 1.5 } : { [StorageKeys.VIDEO_FILL_TARGET]: "21:9" }) }; },
    mutate(removedNodes = []) { observer.callback([{ removedNodes }]); if (raf) { const fn = raf; raf = null; fn(); } },
    metadata() { for (const l of listeners) if (!l.signal.aborted) l.fn(); },
    send(data, action = Actions[`APPLY_VIDEO_${kind.toUpperCase()}_CS`], sender = { fromBackground: true }) { message({ action, data }, sender); },
    get listenerCount() { return listeners.filter((l) => !l.signal.aborted).length; },
    get raf() { return raf; },
    runRaf() { const fn = raf; raf = null; fn(); },
    fire(removedNodes = []) { observer.callback([{ removedNodes }]); },
    get requested() { return requests; },
    dropHost() { host = null; },
    get scans() { return scans; }, get controllers() { return controllers; }, get parses() { return parses; }, get host() { return host; },
    get observed() { return observer?.connected === true; } };
};

const wrapperOf = (video) => ({ nodeType: 1, tagName: "DIV", querySelectorAll: () => [video] });

for (const kind of ["gamma", "fill"]) {
  describe(`${kind}: 設定の反映（applyStoredSettings）`, () => {
    it("初回取得に設定が無ければ OFF のまま、動画に触れない", async () => {
      const f = fixture(kind);
      await f.initial({});
      assert.deepStrictEqual({ scans: f.scans, style: f.style, observed: f.observed }, { scans: 0, style: ORIGINAL, observed: false });
    });

    it("OFF の通知は動画を走査せず、AbortController も作らない", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(false));
      assert.deepStrictEqual({ scans: f.scans, controllers: f.controllers }, { scans: 0, controllers: 0 });
    });

    it("ON の通知で補正を当て、監視を始める", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      assert.deepStrictEqual({ style: f.style, observed: f.observed }, { style: APPLIED[kind], observed: true });
    });

    it("ON から OFF で、元の inline style へ戻して監視を止める", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.patch(f.settings(false));
      assert.deepStrictEqual({ style: f.style, origin: f.origin, observed: f.observed }, { style: ORIGINAL, origin: ORIGINAL_ORIGIN, observed: false });
    });

    it("元の inline style が無い動画は、OFF でプロパティごと取り除く", async () => {
      const f = fixture(kind, { inline: false });
      await f.initial();
      f.patch(f.settings(true));
      f.patch(f.settings(false));
      assert.deepStrictEqual({ style: f.style, origin: f.origin }, { style: undefined, origin: undefined });
    });

    it("OFF 後の再 ON で、もう一度補正を当てる", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.patch(f.settings(false));
      f.patch(f.settings(true));
      assert.deepStrictEqual({ style: f.style, observed: f.observed }, { style: APPLIED[kind], observed: true });
    });

    it("初回取得より新しい OFF 通知を、初回値の ON で戻さない", async () => {
      const f = fixture(kind);
      f.patch(f.settings(false));
      await f.initial(f.settings(true));
      assert.deepStrictEqual({ scans: f.scans, style: f.style }, { scans: 0, style: ORIGINAL });
    });

    it("OFF にすると、metadata 待ちの listener を解除して補正を当てない", async () => {
      const f = fixture(kind);
      f.video.readyState = 0;
      f.video.videoWidth = 0;
      await f.initial();
      f.patch(f.settings(true));
      // metadata が未確定の間は、ON にした直後でもまだ補正しない
      assert.deepStrictEqual(f.style, ORIGINAL);
      f.patch(f.settings(false));
      f.video.readyState = 1;
      f.video.videoWidth = 1920;
      f.metadata();
      assert.deepStrictEqual({ style: f.style, listeners: f.listenerCount }, { style: ORIGINAL, listeners: 0 });
    });

    it("拡張が失効した状態で起動したら、設定を読まずに何も補正しない", () => {
      const f = fixture(kind, { runtimeId: null });
      assert.deepStrictEqual({ requested: f.requested, scans: f.scans, style: f.style }, { requested: 0, scans: 0, style: ORIGINAL });
    });
  });

  describe(`${kind}: onMessage`, () => {
    it("background からの通知で ON にして補正する", async () => {
      const f = fixture(kind);
      await f.initial();
      f.send(kind === "gamma" ? { enabled: true, value: 1.5 } : { enabled: true, target: "21:9" });
      assert.deepStrictEqual(f.style, APPLIED[kind]);
    });

    it("background 以外の送信元は反映しない", async () => {
      const f = fixture(kind);
      await f.initial();
      f.send({ enabled: true }, undefined, { fromBackground: false });
      assert.deepStrictEqual({ scans: f.scans, style: f.style }, { scans: 0, style: ORIGINAL });
    });

    it("別の action は反映しない", async () => {
      const f = fixture(kind);
      await f.initial();
      f.send({ enabled: true }, "OTHER_ACTION");
      assert.deepStrictEqual({ scans: f.scans, style: f.style }, { scans: 0, style: ORIGINAL });
    });

    it("型の違う enabled（文字列）は反映しない", async () => {
      const f = fixture(kind);
      await f.initial();
      f.send({ enabled: "true" });
      assert.deepStrictEqual({ scans: f.scans, style: f.style }, { scans: 0, style: ORIGINAL });
    });

    it("型の違う項目だけの通知では、適用中の補正を変えない", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.send({ enabled: "false" });
      assert.deepStrictEqual(f.style, APPLIED[kind]);
    });
  });

  describe(`${kind}: storage.onChanged`, () => {
    it("local 以外の領域の変更は反映しない", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true), "sync");
      assert.deepStrictEqual({ scans: f.scans, style: f.style }, { scans: 0, style: ORIGINAL });
    });

    it("関係のないキーだけの変更は反映しない", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch({ unrelated: true });
      assert.deepStrictEqual({ scans: f.scans, style: f.style }, { scans: 0, style: ORIGINAL });
    });
  });

  describe(`${kind}: MutationObserver の通知`, () => {
    it("外れた動画を、再挿入される前に元へ戻す", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.video.isConnected = false;
      f.mutate([f.video]);
      assert.deepStrictEqual(f.style, ORIGINAL);
    });

    it("元へ戻した動画は、再び DOM に入った次の走査で補正し直す", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.video.isConnected = false;
      f.mutate([f.video]);
      f.video.isConnected = true;
      f.mutate();
      assert.deepStrictEqual(f.style, APPLIED[kind]);
    });

    it("外れた要素の中にある動画も、元へ戻す", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.video.isConnected = false;
      f.fire([wrapperOf(f.video)]);
      assert.deepStrictEqual(f.style, ORIGINAL);
    });

    it("同じバッチで挿入し直された動画は戻さない", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.fire([f.video, wrapperOf(f.video)]);
      assert.deepStrictEqual(f.style, APPLIED[kind]);
    });

    it("要素ではないノード・querySelectorAll を持たない要素は無視する", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.fire([{ nodeType: 3 }, { nodeType: 1, tagName: "SPAN" }]);
      assert.deepStrictEqual(f.style, APPLIED[kind]);
    });

    it("拡張が失効していたら、補正を戻して監視を止める", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.chrome.runtime.id = undefined;
      f.mutate();
      assert.deepStrictEqual({ style: f.style, observed: f.observed }, { style: ORIGINAL, observed: false });
    });
  });

  describe(`${kind}: 再走査の予約（scheduleScan）`, () => {
    it("1 フレームに 1 回だけ予約する", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.fire();
      const first = f.raf;
      f.fire();
      assert.strictEqual(f.raf, first);
    });

    it("OFF にすると予約を取り消す", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.fire();
      f.patch(f.settings(false));
      assert.strictEqual(f.raf, null);
    });

    it("予約した再走査の時点で拡張が失効していたら、補正を戻して監視を止める", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.fire();
      f.chrome.runtime.id = undefined;
      f.runRaf();
      assert.deepStrictEqual({ style: f.style, observed: f.observed }, { style: ORIGINAL, observed: false });
    });
  });

  describe(`${kind}: pagehide`, () => {
    it("bfcache 凍結（persisted: true）では補正も監視も温存する", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.events.pagehide({ persisted: true });
      assert.deepStrictEqual({ style: f.style, observed: f.observed }, { style: APPLIED[kind], observed: true });
    });

    it("文書の破棄（persisted: false）では補正を戻して監視を止める", async () => {
      const f = fixture(kind);
      await f.initial();
      f.patch(f.settings(true));
      f.events.pagehide({ persisted: false });
      assert.deepStrictEqual({ style: f.style, observed: f.observed }, { style: ORIGINAL, observed: false });
    });
  });
}

describe("gamma: 固有の挙動", () => {
  describe("applyStoredSettings", () => {
    it("等倍（値 1）は ON でも補正せず、SVG filter も作らない", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.patch({ [StorageKeys.VIDEO_GAMMA_ENABLED]: true, [StorageKeys.VIDEO_GAMMA_VALUE]: 1 });
      assert.deepStrictEqual({ style: f.style, parses: f.parses, host: f.host }, { style: ORIGINAL, parses: 0, host: undefined });
    });

    it("ON から OFF で SVG ホストを撤去する", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.patch(f.settings(true));
      f.patch(f.settings(false));
      assert.strictEqual(f.host, null);
    });

    it("拡張が失効した後の通知で、SVG ホストも撤去する", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.patch(f.settings(true));
      f.chrome.runtime.id = undefined;
      f.mutate();
      assert.strictEqual(f.host, null);
    });

    it("ON の通知で filter を 1 回だけ構築する", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.patch(f.settings(true));
      assert.strictEqual(f.parses, 1);
    });

    // 他機能の設定変更でも background が全設定を配信するため、同じ値の通知が繰り返し届く。
    it("同じ値の通知では filter を作り直さない", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.patch(f.settings(true));
      f.patch(f.settings(true));
      f.patch({ [StorageKeys.VIDEO_GAMMA_VALUE]: 1.5 });
      assert.strictEqual(f.parses, 1);
    });

    it("値が変わったら filter を作り直す", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.patch(f.settings(true));
      f.patch({ [StorageKeys.VIDEO_GAMMA_VALUE]: 1.3 });
      assert.strictEqual(f.parses, 2);
    });
  });

  describe("metadata の待機", () => {
    it("metadata が未取得の動画は loadedmetadata を待ってから補正する", async () => {
      const f = fixture("gamma");
      f.video.readyState = 0;
      await f.initial();
      f.patch(f.settings(true));
      const before = f.style;
      f.metadata();
      assert.deepStrictEqual({ before, after: f.style, listeners: f.listenerCount }, { before: ORIGINAL, after: APPLIED.gamma, listeners: 1 });
    });

    it("metadata 取得済みの動画は listener を待たずに補正する", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.patch(f.settings(true));
      assert.deepStrictEqual({ style: f.style, listeners: f.listenerCount }, { style: APPLIED.gamma, listeners: 0 });
    });
  });

  describe("onMessage の value", () => {
    it("文字列の値は捨てるので、既定の等倍のまま補正しない", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.send({ enabled: true, value: "1.5" });
      assert.strictEqual(f.parses, 0);
    });

    it("有限の数値は受け取って filter を構築する", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.send({ enabled: true, value: 1.3 });
      assert.strictEqual(f.parses, 1);
    });

    it("NaN は捨てて、直前の値のまま作り直さない", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.send({ enabled: true, value: 1.3 });
      f.send({ value: Number.NaN });
      assert.strictEqual(f.parses, 1);
    });
  });

  describe("ホストの再注入", () => {
    it("ページが SVG ホストを消したら、observer 起点の次の走査で再注入する", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.patch(f.settings(true));
      f.dropHost();
      f.mutate();
      assert.deepStrictEqual({ hasHost: f.host !== null && f.host !== undefined, parses: f.parses }, { hasHost: true, parses: 2 });
    });

    it("予約した再走査が走ると、消されたホストを再注入する", async () => {
      const f = fixture("gamma");
      await f.initial();
      f.patch(f.settings(true));
      f.dropHost();
      f.fire();
      f.runRaf();
      assert.strictEqual(f.parses, 2);
    });
  });
});

describe("fill: 固有の挙動", () => {
  describe("applyStoredSettings", () => {
    it("mode と target の通知で補正式が変わる", async () => {
      const f = fixture("fill");
      await f.initial();
      f.patch({ [StorageKeys.VIDEO_FILL_ENABLED]: true, [StorageKeys.VIDEO_FILL_TARGET]: "21:9" });
      f.patch({ [StorageKeys.VIDEO_FILL_MODE]: "stretch" });
      assert.deepStrictEqual(f.style, ["scaleX(1.333)", "important"]);
    });

    it("縦横比が一致したら、補正を元へ戻す", async () => {
      const f = fixture("fill");
      await f.initial();
      f.patch({ [StorageKeys.VIDEO_FILL_ENABLED]: true, [StorageKeys.VIDEO_FILL_TARGET]: "21:9" });
      f.patch({ [StorageKeys.VIDEO_FILL_TARGET]: "16:9" });
      assert.deepStrictEqual(f.style, ORIGINAL);
    });

    it("初回取得より新しい通知があるキーは初回値で上書きせず、他のキーは初回値を使う", async () => {
      const f = fixture("fill");
      f.patch({ [StorageKeys.VIDEO_FILL_MODE]: "stretch" });
      await f.initial({
        [StorageKeys.VIDEO_FILL_ENABLED]: true,
        [StorageKeys.VIDEO_FILL_MODE]: "zoom",
        [StorageKeys.VIDEO_FILL_TARGET]: "21:9",
      });
      assert.deepStrictEqual(f.style, ["scaleX(1.333)", "important"]);
    });

    it("初回取得で消えていたキーは既定値へ戻す", async () => {
      const f = fixture("fill");
      await f.initial({ [StorageKeys.VIDEO_FILL_ENABLED]: true });
      assert.deepStrictEqual(f.style, ["scale(1.333)", "important"]);
    });
  });

  describe("onMessage の mode と target", () => {
    it("mode と target も反映する", async () => {
      const f = fixture("fill");
      await f.initial();
      f.send({ enabled: true, mode: "stretch", target: "21:9" });
      assert.deepStrictEqual(f.style, ["scaleX(1.333)", "important"]);
    });

    it("未知の値は既定へ丸める", async () => {
      const f = fixture("fill");
      await f.initial();
      f.send({ enabled: true, mode: "stretch", target: "21:9" });
      f.send({ mode: "unknown", target: "unknown" });
      assert.deepStrictEqual(f.style, ["scale(1.333)", "important"]);
    });
  });
});
