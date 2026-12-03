"use strict";
// offscreen.js の音量ブースター初期化（SET_GAIN → volumeSetGain → createAudioState）を検証する。
// 解放の順序契約は「track stop → ctx.close」。state 登録前の失敗では 30 秒のアイドル close まで
// AudioContext が生き続けるため、失敗経路でも同じ順序で解放する。
// 判定: 残す。解放順序・状態登録・失敗の巻き戻しは MediaStream・AudioContext の代役を介した vm 層でしか証明できない
// （入力検証の純粋な分岐は volumeSetGain の入口で、押し下げ先となる速い純粋関数テストは無い）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { G, loadOffscreen, settle, STREAM_ID } = require("./_offscreen-harness");

const ENDED = { action: G.Offscreen.ACTION_VOLUME_STREAM_ENDED, tabId: 5 };

describe("createAudioState", () => {
  it("a capture request in the mandatory format", async () => {
    const h = loadOffscreen();
    await h.setGain();
    assert.deepStrictEqual(h.constraints, [
      { audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: STREAM_ID } }, video: false },
    ]);
  });

  it("a mandatory format that is rejected falls back to the flat format", async () => {
    const h = loadOffscreen({ mandatoryFails: true });
    const result = await h.setGain();
    assert.deepStrictEqual(result, { ok: true, gain: 100 });
    assert.deepStrictEqual(h.constraints[1], { audio: { chromeMediaSourceId: STREAM_ID }, video: false });
    assert.deepStrictEqual(h.warnings, [
      "[WebViewingAssist] getUserMedia mandatory failed, falling back to flat: getUserMedia 1 failed",
    ]);
  });

  it("both capture formats rejected", async () => {
    const h = loadOffscreen({ streamFails: true });
    const result = await h.setGain();
    assert.deepStrictEqual(result, { ok: false, error: "getUserMedia 2 failed" });
    assert.deepStrictEqual(h.log, []);
    assert.equal(h.contexts.length, 0);
    assert.equal(h.activeCount(), 0);
  });

  it("a running context is used as it is", async () => {
    const h = loadOffscreen();
    const result = await h.setGain();
    assert.deepStrictEqual(result, { ok: true, gain: 100 });
    assert.deepStrictEqual(h.log, []);
    assert.equal(h.activeCount(), 1);
  });

  it("a suspended context is resumed", async () => {
    const h = loadOffscreen({ suspended: true });
    const result = await h.setGain();
    assert.deepStrictEqual(result, { ok: true, gain: 100 });
    assert.deepStrictEqual(h.log, ["ctx.resume"]);
  });

  it("a suspended context whose resume fails still registers the state", async () => {
    const h = loadOffscreen({ suspended: true, resumeFails: true });
    const result = await h.setGain();
    assert.deepStrictEqual(result, { ok: true, gain: 100 });
    assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] AudioContext.resume() failed: resume failed"]);
    assert.equal(h.activeCount(), 1);
  });

  for (const failOn of ["createMediaStreamSource", "createDynamicsCompressor"]) {
    it(`${failOn} failing after the context exists releases track stop then ctx.close`, async () => {
      const h = loadOffscreen({ failOn });
      const result = await h.setGain();
      assert.deepStrictEqual(result, { ok: false, error: `${failOn} failed` });
      assert.deepStrictEqual(h.log, ["track.stop", "ctx.close"]);
      assert.equal(h.activeCount(), 0);
    });
  }

  it("a failing ctx.close does not hide the original error", async () => {
    const h = loadOffscreen({ failOn: "createGain", closeFails: true });
    const result = await h.setGain();
    assert.deepStrictEqual(result, { ok: false, error: "createGain failed" });
    assert.deepStrictEqual(h.log, ["track.stop", "ctx.close"]);
  });

  // 失敗経路は throw 前の解放に加え、外側の catch でも track.stop を呼ぶ（stop は冪等）。
  // 契約は「ctx.close は 1 回だけ、その前に track.stop」なので、そこだけを確かめる。
  const closedOnceAfterStop = (log) => ({
    closes: log.filter((entry) => entry === "ctx.close").length,
    stoppedBeforeClose: log.indexOf("track.stop") < log.indexOf("ctx.close"),
  });

  it("a pagehide during init closes the context once", async () => {
    const h = loadOffscreen({ deferStream: true });
    const pending = h.setGainPending();
    h.pagehide();
    h.resolveStream();
    const result = await pending;
    assert.deepStrictEqual(result, { ok: false, error: "cleanup-during-init" });
    assert.deepStrictEqual(closedOnceAfterStop(h.log), { closes: 1, stoppedBeforeClose: true });
    assert.equal(h.activeCount(), 0);
  });

  it("a release-all during init closes the context once", async () => {
    const h = loadOffscreen({ deferStream: true });
    const pending = h.setGainPending();
    // RELEASE_ALL は初期化の完了を待つので、stream を渡してから両方の完了を待つ。
    const releasing = h.command(G.Offscreen.ACTION_VOLUME_RELEASE_ALL);
    h.resolveStream();
    const result = await pending;
    await releasing;
    assert.deepStrictEqual(result, { ok: false, error: "release-all-during-init" });
    assert.deepStrictEqual(closedOnceAfterStop(h.log), { closes: 1, stoppedBeforeClose: true });
    assert.equal(h.activeCount(), 0);
  });

  it("a capture stream that is already inactive is disposed and reported", async () => {
    const h = loadOffscreen({ streamInactive: true });
    const result = await h.setGain();
    assert.deepStrictEqual(result, { ok: false, error: "capture-stream-ended-during-init" });
    assert.deepStrictEqual(closedOnceAfterStop(h.log), { closes: 1, stoppedBeforeClose: true });
    assert.deepStrictEqual(h.sentToBackground, [ENDED]);
    assert.equal(h.activeCount(), 0);
  });

  it("an ended track after init disposes the state and reports to the background", async () => {
    const h = loadOffscreen();
    await h.setGain();
    h.streams[0].endTrack();
    await settle();
    assert.deepStrictEqual(h.log, ["track.stop", "ctx.close"]);
    assert.deepStrictEqual(h.sentToBackground, [ENDED]);
    assert.equal(h.activeCount(), 0);
  });

  it("an inactive stream after init disposes the state and reports to the background", async () => {
    const h = loadOffscreen();
    await h.setGain();
    h.streams[0].endStream();
    await settle();
    assert.deepStrictEqual(h.log, ["track.stop", "ctx.close"]);
    assert.deepStrictEqual(h.sentToBackground, [ENDED]);
    assert.equal(h.activeCount(), 0);
  });
});

describe("volumeSetGain", () => {
  const rejected = (error) => ({ ok: false, error });

  describe("tab id", () => {
    it("tab id 0", async () => {
      const h = loadOffscreen();
      assert.deepStrictEqual(await h.setGain({ tabId: 0 }), rejected("invalid-tab-id"));
    });

    it("a fractional tab id", async () => {
      const h = loadOffscreen();
      assert.deepStrictEqual(await h.setGain({ tabId: 1.5 }), rejected("invalid-tab-id"));
    });

    it("tab id 1, the smallest valid id", async () => {
      const h = loadOffscreen();
      assert.deepStrictEqual(await h.setGain({ tabId: 1 }), { ok: true, gain: 100 });
    });
  });

  describe("stream id for a new capture", () => {
    it("a missing stream id", async () => {
      const h = loadOffscreen();
      assert.deepStrictEqual(await h.setGain({ streamId: undefined }), rejected("invalid-stream-id"));
      assert.deepStrictEqual(h.constraints, []);
    });

    it("a stream id that is not a string", async () => {
      const h = loadOffscreen();
      assert.deepStrictEqual(await h.setGain({ streamId: 12345 }), rejected("invalid-stream-id"));
    });

    it("a 3-character stream id", async () => {
      const h = loadOffscreen();
      assert.deepStrictEqual(await h.setGain({ streamId: "abc" }), rejected("invalid-stream-id"));
    });

    it("a 4-character stream id", async () => {
      const h = loadOffscreen();
      assert.deepStrictEqual(await h.setGain({ streamId: "abcd" }), { ok: true, gain: 100 });
    });

    it("a 1024-character stream id", async () => {
      const h = loadOffscreen();
      assert.deepStrictEqual(await h.setGain({ streamId: "a".repeat(1024) }), { ok: true, gain: 100 });
    });

    it("a 1025-character stream id", async () => {
      const h = loadOffscreen();
      assert.deepStrictEqual(await h.setGain({ streamId: "a".repeat(1025) }), rejected("invalid-stream-id"));
    });

    it("a stream id with a space", async () => {
      const h = loadOffscreen();
      assert.deepStrictEqual(await h.setGain({ streamId: "abcd efgh" }), rejected("invalid-stream-id"));
    });

    it("a stream id with a non-ASCII character", async () => {
      const h = loadOffscreen();
      assert.deepStrictEqual(await h.setGain({ streamId: "stream-あい" }), rejected("invalid-stream-id"));
    });
  });

  it("a release-all that is still running", async () => {
    const h = loadOffscreen();
    const releasing = h.command(G.Offscreen.ACTION_VOLUME_RELEASE_ALL);
    assert.deepStrictEqual(await h.setGain(), rejected("release-all-in-progress"));
    await releasing;
    assert.deepStrictEqual(h.constraints, []);
  });

  it("a second request for a tab that already has a state needs no stream id", async () => {
    const h = loadOffscreen();
    await h.setGain({ gain: 100 });
    const second = await h.setGain({ streamId: undefined, gain: 200 });
    assert.deepStrictEqual(second, { ok: true, gain: 200 });
    assert.equal(h.constraints.length, 1);
  });

  it("a request that arrives while the first init is pending shares it", async () => {
    const h = loadOffscreen({ deferStream: true });
    const first = h.setGainPending({ gain: 100 });
    const second = h.setGainPending({ streamId: undefined, gain: 150 });
    h.resolveStream();
    assert.deepStrictEqual(await first, { ok: true, gain: 100 });
    assert.deepStrictEqual(await second, { ok: true, gain: 150 });
    assert.equal(h.constraints.length, 1);
  });

  it("a request that arrives while the first init fails has no state to reuse", async () => {
    const h = loadOffscreen({ streamFails: true });
    const first = h.setGainPending();
    const second = h.setGainPending({ streamId: undefined });
    assert.deepStrictEqual(await first, { ok: false, error: "getUserMedia 2 failed" });
    assert.deepStrictEqual(await second, rejected("invalid-stream-id"));
  });

  it("a request waiting for a pending init is rejected when a release-all starts meanwhile", async () => {
    const h = loadOffscreen({ deferStream: true });
    const first = h.setGainPending();
    const second = h.setGainPending({ streamId: undefined });
    const releasing = h.command(G.Offscreen.ACTION_VOLUME_RELEASE_ALL);
    h.resolveStream();
    assert.deepStrictEqual(await first, rejected("release-all-during-init"));
    assert.deepStrictEqual(await second, rejected("release-all-in-progress"));
    await releasing;
    assert.deepStrictEqual(h.constraints.length, 1);
  });

  it("a state whose stream went inactive without an event is replaced by a new capture", async () => {
    const h = loadOffscreen();
    await h.setGain();
    h.streams[0].stream.active = false;
    const result = await h.setGain({ streamId: "second-stream-id" });
    assert.deepStrictEqual(result, { ok: true, gain: 100 });
    assert.deepStrictEqual(h.sentToBackground, [ENDED]);
    assert.deepStrictEqual(h.log, ["track.stop", "ctx.close"]);
    assert.equal(h.contexts.length, 2);
    assert.equal(h.activeCount(), 1);
  });

  it("a state whose stream went inactive without an event and no new stream id", async () => {
    const h = loadOffscreen();
    await h.setGain();
    h.streams[0].stream.active = false;
    assert.deepStrictEqual(await h.setGain({ streamId: undefined }), rejected("invalid-stream-id"));
    assert.equal(h.activeCount(), 0);
  });

  it("a gain above the maximum is clamped", async () => {
    const h = loadOffscreen();
    assert.deepStrictEqual(await h.setGain({ gain: 9999 }), { ok: true, gain: 300 });
  });
});
