"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { StorageKeys, VideoGamma, VideoFill, Actions } = require("./_load-actions");

const fixture = (kind, { runtimeId = "extension" } = {}) => {
  const prefix = kind === "gamma" ? "VIDEO_GAMMA" : "VIDEO_FILL";
  const property = kind === "gamma" ? "filter" : "transform";
  const values = new Map([[property, ["original", "important"]], ["transform-origin", ["left top", ""]]]);
  const listeners = [];
  const video = { nodeType: 1, tagName: "VIDEO", isConnected: true, readyState: 1,
    videoWidth: 1920, videoHeight: 1080,
    style: { getPropertyValue: (k) => values.get(k)?.[0] || "",
      getPropertyPriority: (k) => values.get(k)?.[1] || "",
      setProperty: (k, v, p) => values.set(k, [v, p]), removeProperty: (k) => values.delete(k) },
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
  vm.runInContext(fs.readFileSync(path.join(__dirname, `../src/content/video-${kind}.js`), "utf8"), context);
  return { video, values, chrome, property, events,
    initial: async (data = {}) => { resolveInitial(data); await Promise.resolve(); await Promise.resolve(); },
    patch(data) { change(Object.fromEntries(Object.entries(data).map(([k, newValue]) => [k, { newValue }])), "local"); },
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

for (const kind of ["gamma", "fill"]) {
  test(`${kind}: OFF は動画に触れず、ON/OFF・再ONで元のinlineを保つ`, async () => {
    const f = fixture(kind);
    await f.initial();
    f.patch(f.settings(false));
    assert.equal(f.scans, 0);
    assert.equal(f.controllers, 0);
    f.patch(f.settings(true));
    assert.notEqual(f.values.get(f.property)[0], "original");
    assert.ok(f.observed);
    f.patch(f.settings(false));
    assert.deepEqual(f.values.get(f.property), ["original", "important"]);
    assert.deepEqual(f.values.get("transform-origin"), ["left top", ""]);
    assert.equal(f.observed, false);
    if (kind === "gamma") assert.equal(f.host, null);
    f.patch(f.settings(true));
    assert.notEqual(f.values.get(f.property)[0], "original");
    f.video.isConnected = false;
    f.mutate([f.video]);
    assert.equal(f.values.get(f.property)[0], "original");
    f.video.isConnected = true;
    f.mutate();
    assert.notEqual(f.values.get(f.property)[0], "original");
    f.events.pagehide({ persisted: true });
    assert.ok(f.observed);
    f.events.pagehide({ persisted: false });
    assert.equal(f.values.get(f.property)[0], "original");
    assert.equal(f.observed, false);
  });

  test(`${kind}: 新しいOFF通知を初期取得で戻さず、metadata待機を解除する`, async () => {
    const f = fixture(kind);
    f.patch(f.settings(false));
    await f.initial(f.settings(true));
    assert.equal(f.scans, 0);
    f.video.readyState = 0;
    f.video.videoWidth = 0;
    f.patch(f.settings(true));
    assert.equal(f.values.get(f.property)[0], "original");
    f.patch(f.settings(false));
    f.video.readyState = 1;
    f.video.videoWidth = 1920;
    f.metadata();
    assert.equal(f.values.get(f.property)[0], "original");
    f.patch(f.settings(true));
    assert.notEqual(f.values.get(f.property)[0], "original");
    f.chrome.runtime.id = undefined;
    f.mutate();
    assert.equal(f.values.get(f.property)[0], "original");
    assert.equal(f.observed, false);
    if (kind === "gamma") assert.equal(f.host, null);
  });
}

test("gamma: 同じ値の通知では filter を作り直さず、ページが SVG ホストを消したら次の走査で再注入する", async () => {
  const f = fixture("gamma");
  await f.initial();
  f.patch(f.settings(true));
  assert.equal(f.parses, 1, "ON で filter を1回だけ構築する");
  // 他機能の設定変更でも background が全設定を配信するため、同じ値の通知が繰り返し届く。
  f.patch(f.settings(true));
  f.patch({ [StorageKeys.VIDEO_GAMMA_VALUE]: 1.5 });
  assert.equal(f.parses, 1, "値が同じなら作り直さない（参照する video の再描画を起こさない）");
  f.patch({ [StorageKeys.VIDEO_GAMMA_VALUE]: 1.3 });
  assert.equal(f.parses, 2, "値が変わったら作り直す");
  // body の差し替え等でホストが失われても、observer 起点の再走査で補正が戻る。
  f.dropHost();
  assert.equal(f.host, null);
  f.mutate();
  assert.ok(f.host, "ホストを再注入する");
  assert.equal(f.parses, 3);
});

// ---- 通知経路・DOM 変化・設定の優先順位（gamma / fill 共通） ----

const wrapperOf = (video) => ({ nodeType: 1, tagName: "DIV", querySelectorAll: () => [video] });

for (const kind of ["gamma", "fill"]) {
  test(`${kind}: background からの通知で ON にして補正する`, async () => {
    const f = fixture(kind);
    await f.initial();
    f.send(kind === "gamma" ? { enabled: true, value: 1.5 } : { enabled: true, target: "21:9" });
    assert.notEqual(f.values.get(f.property)[0], "original");
  });

  test(`${kind}: background 以外の送信元・別の action・型の違う項目は反映しない`, async () => {
    const f = fixture(kind);
    await f.initial();
    f.send({ enabled: true }, undefined, { fromBackground: false });
    f.send({ enabled: true }, "OTHER_ACTION");
    f.send({ enabled: "true" });
    assert.equal(f.scans, 0);
  });

  test(`${kind}: 型の違う項目だけの通知では、適用中の補正を変えない`, async () => {
    const f = fixture(kind);
    await f.initial();
    f.patch(f.settings(true));
    f.send({ enabled: "false" });
    assert.notEqual(f.values.get(f.property)[0], "original");
  });

  test(`${kind}: 外れた要素の中にある動画も、再挿入される前に元へ戻す`, async () => {
    const f = fixture(kind);
    await f.initial();
    f.patch(f.settings(true));
    f.video.isConnected = false;
    f.fire([wrapperOf(f.video)]);
    assert.equal(f.values.get(f.property)[0], "original");
  });

  test(`${kind}: 同じバッチで挿入し直された動画は戻さない`, async () => {
    const f = fixture(kind);
    await f.initial();
    f.patch(f.settings(true));
    f.fire([f.video, wrapperOf(f.video)]);
    assert.notEqual(f.values.get(f.property)[0], "original");
  });

  test(`${kind}: 要素ではないノード・querySelectorAll を持たない要素は無視する`, async () => {
    const f = fixture(kind);
    await f.initial();
    f.patch(f.settings(true));
    f.fire([{ nodeType: 3 }, { nodeType: 1, tagName: "SPAN" }]);
    assert.notEqual(f.values.get(f.property)[0], "original");
  });

  test(`${kind}: 再走査は 1 フレームに 1 回だけ予約し、OFF にすると予約を取り消す`, async () => {
    const f = fixture(kind);
    await f.initial();
    f.patch(f.settings(true));
    f.fire();
    const first = f.raf;
    f.fire();
    assert.equal(f.raf, first);
    f.patch(f.settings(false));
    assert.equal(f.raf, null);
  });

  test(`${kind}: 予約した再走査の時点で拡張が失効していたら、補正を戻して監視を止める`, async () => {
    const f = fixture(kind);
    await f.initial();
    f.patch(f.settings(true));
    f.fire();
    f.chrome.runtime.id = undefined;
    f.runRaf();
    assert.deepEqual([f.values.get(f.property)[0], f.observed], ["original", false]);
  });

  test(`${kind}: 拡張が失効した状態で起動したら、設定を読まずに何も補正しない`, () => {
    const f = fixture(kind, { runtimeId: null });
    assert.deepEqual([f.requested, f.scans, f.values.get(f.property)[0]], [0, 0, "original"]);
  });

  test(`${kind}: 初回取得に設定が無ければ OFF のまま補正しない`, async () => {
    const f = fixture(kind);
    await f.initial({});
    assert.deepEqual([f.scans, f.values.get(f.property)[0]], [0, "original"]);
  });
}

test("fill: mode と target の通知で補正式が変わり、縦横比が一致したら元へ戻す", async () => {
  const f = fixture("fill");
  await f.initial();
  f.patch({ [StorageKeys.VIDEO_FILL_ENABLED]: true, [StorageKeys.VIDEO_FILL_TARGET]: "21:9" });
  assert.deepEqual(f.values.get("transform"), ["scale(1.333)", "important"]);
  f.patch({ [StorageKeys.VIDEO_FILL_MODE]: "stretch" });
  assert.deepEqual(f.values.get("transform"), ["scaleX(1.333)", "important"]);
  f.patch({ [StorageKeys.VIDEO_FILL_TARGET]: "16:9" });
  assert.deepEqual(f.values.get("transform"), ["original", "important"]);
});

test("fill: background の通知は mode と target も反映し、未知の値は既定へ丸める", async () => {
  const f = fixture("fill");
  await f.initial();
  f.send({ enabled: true, mode: "stretch", target: "21:9" });
  assert.deepEqual(f.values.get("transform"), ["scaleX(1.333)", "important"]);
  f.send({ mode: "unknown", target: "unknown" });
  assert.deepEqual(f.values.get("transform"), ["scale(1.333)", "important"]);
});

test("fill: 初回取得より新しい通知があるキーは初回値で上書きせず、他のキーは初回値を使う", async () => {
  const f = fixture("fill");
  f.patch({ [StorageKeys.VIDEO_FILL_MODE]: "stretch" });
  await f.initial({
    [StorageKeys.VIDEO_FILL_ENABLED]: true,
    [StorageKeys.VIDEO_FILL_MODE]: "zoom",
    [StorageKeys.VIDEO_FILL_TARGET]: "21:9",
  });
  assert.deepEqual(f.values.get("transform"), ["scaleX(1.333)", "important"]);
});

test("fill: 初回取得で消えていたキーは既定値へ戻す", async () => {
  const f = fixture("fill");
  await f.initial({ [StorageKeys.VIDEO_FILL_ENABLED]: true });
  assert.deepEqual(f.values.get("transform"), ["scale(1.333)", "important"]);
});

test("gamma: 等倍（値 1）は ON でも補正せず、SVG filter も作らない", async () => {
  const f = fixture("gamma");
  await f.initial();
  f.patch({ [StorageKeys.VIDEO_GAMMA_ENABLED]: true, [StorageKeys.VIDEO_GAMMA_VALUE]: 1 });
  assert.deepEqual([f.values.get("filter")[0], f.parses, f.host], ["original", 0, undefined]);
});

test("gamma: metadata が未取得の動画は loadedmetadata を待ってから補正する", async () => {
  const f = fixture("gamma");
  f.video.readyState = 0;
  await f.initial();
  f.patch(f.settings(true));
  const before = f.values.get("filter")[0];
  f.metadata();
  assert.deepEqual([before, f.values.get("filter")[0], f.listenerCount], ["original", "url(#" + VideoGamma.FILTER_ID + ")", 1]);
});

test("gamma: metadata 取得済みの動画は listener を待たずに補正する", async () => {
  const f = fixture("gamma");
  await f.initial();
  f.patch(f.settings(true));
  assert.deepEqual([f.values.get("filter")[0], f.listenerCount], ["url(#" + VideoGamma.FILTER_ID + ")", 0]);
});

test("gamma: background の通知は有限の数値だけを値として受け取る", async () => {
  const f = fixture("gamma");
  await f.initial();
  f.send({ enabled: true, value: "1.5" });
  assert.equal(f.parses, 0, "文字列の値は捨てるので、既定の等倍のまま補正しない");
  f.send({ value: 1.3 });
  assert.equal(f.parses, 1);
  f.send({ value: Number.NaN });
  assert.equal(f.parses, 1);
});

test("gamma: 予約した再走査が走ると、消されたホストを再注入する", async () => {
  const f = fixture("gamma");
  await f.initial();
  f.patch(f.settings(true));
  f.dropHost();
  f.fire();
  f.runRaf();
  assert.ok(f.host);
});
