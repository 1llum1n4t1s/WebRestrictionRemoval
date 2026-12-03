"use strict";
// offscreen.js のメッセージ入口（onMessage）と、タブ単位・全体の解放（RELEASE_TAB / RELEASE_ALL / pagehide）を検証する。
// 判定: 残す。送信元・target の振り分けと非同期応答、保留中の初期化との順序は offscreen.js を vm で動かす層でしか証明できない。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { G, loadOffscreen, senders, settle } = require("./_offscreen-harness");

const O = G.Offscreen;
const STOP_AND_CLOSE = ["track.stop", "ctx.close"];
const count = (log, entry) => log.filter((item) => item === entry).length;

describe("onMessage", () => {
  describe("messages that are ignored", () => {
    it("a sender that is not the background", async () => {
      const h = loadOffscreen();
      const result = await h.send({ target: O.TARGET, action: O.ACTION_VOLUME_QUERY_ACTIVE }, senders.popup());
      assert.deepStrictEqual(result, { returned: false, responses: [] });
    });

    it("a message for another target", async () => {
      const h = loadOffscreen();
      const result = await h.send({ target: "someone-else", action: O.ACTION_VOLUME_QUERY_ACTIVE });
      assert.deepStrictEqual(result, { returned: false, responses: [] });
    });

    it("a null message", async () => {
      const h = loadOffscreen();
      const result = await h.send(null);
      assert.deepStrictEqual(result, { returned: false, responses: [] });
    });

    it("an unknown action", async () => {
      const h = loadOffscreen();
      const result = await h.command("unknownAction");
      assert.deepStrictEqual(result, { returned: false, responses: [] });
    });
  });

  it("SET_GAIN answers asynchronously with the applied gain", async () => {
    const h = loadOffscreen();
    const result = await h.send({
      target: O.TARGET, action: O.ACTION_VOLUME_SET_GAIN, tabId: 5, streamId: "stream-id-for-test", gain: 150,
      antiClip: false, nightMode: false, bassCut: false, muted: false, eqEnabled: false, eqGains: [], eqPreamp: 0,
    });
    assert.deepStrictEqual(result, { returned: true, responses: [{ ok: true, gain: 150 }] });
  });

  describe("GET_GAIN", () => {
    it("a tab without a state", async () => {
      const h = loadOffscreen();
      const result = await h.command(O.ACTION_VOLUME_GET_GAIN, { tabId: 5 });
      assert.deepStrictEqual(result, { returned: false, responses: [{ gain: null }] });
    });

    it("a tab set to 150", async () => {
      const h = loadOffscreen();
      await h.setGain({ gain: 150 });
      const result = await h.command(O.ACTION_VOLUME_GET_GAIN, { tabId: 5 });
      assert.deepStrictEqual(result, { returned: false, responses: [{ gain: 150 }] });
    });

    it("a tab whose stream went inactive is disposed and reported", async () => {
      const h = loadOffscreen();
      await h.setGain();
      h.streams[0].stream.active = false;
      const result = await h.command(O.ACTION_VOLUME_GET_GAIN, { tabId: 5 });
      await settle();
      assert.deepStrictEqual(result, { returned: false, responses: [{ gain: null }] });
      assert.deepStrictEqual(h.log, STOP_AND_CLOSE);
      assert.deepStrictEqual(h.sentToBackground, [{ action: O.ACTION_VOLUME_STREAM_ENDED, tabId: 5 }]);
    });
  });

  describe("QUERY_ACTIVE", () => {
    it("no state", async () => {
      const h = loadOffscreen();
      const result = await h.command(O.ACTION_VOLUME_QUERY_ACTIVE);
      assert.deepStrictEqual(result, { returned: false, responses: [{ activeCount: 0 }] });
    });

    it("two tabs with a state", async () => {
      const h = loadOffscreen();
      await h.setGain({ tabId: 5 });
      await h.setGain({ tabId: 6 });
      const result = await h.command(O.ACTION_VOLUME_QUERY_ACTIVE);
      assert.deepStrictEqual(result, { returned: false, responses: [{ activeCount: 2 }] });
    });
  });

  it("RELEASE_TAB answers asynchronously", async () => {
    const h = loadOffscreen();
    const result = await h.command(O.ACTION_VOLUME_RELEASE_TAB, { tabId: 5 });
    assert.deepStrictEqual(result, { returned: true, responses: [{ ok: true }] });
  });

  it("RELEASE_ALL answers asynchronously", async () => {
    const h = loadOffscreen();
    const result = await h.command(O.ACTION_VOLUME_RELEASE_ALL);
    assert.deepStrictEqual(result, { returned: true, responses: [{ ok: true }] });
  });
});

describe("volumeReleaseTab", () => {
  it("a tab without a state", async () => {
    const h = loadOffscreen();
    const result = await h.command(O.ACTION_VOLUME_RELEASE_TAB, { tabId: 5 });
    assert.deepStrictEqual(result.responses, [{ ok: true }]);
    assert.deepStrictEqual(h.log, []);
  });

  it("a tab with a state releases track stop then ctx.close without telling the background", async () => {
    const h = loadOffscreen();
    await h.setGain();
    const result = await h.command(O.ACTION_VOLUME_RELEASE_TAB, { tabId: 5 });
    assert.deepStrictEqual(result.responses, [{ ok: true }]);
    assert.deepStrictEqual(h.log, STOP_AND_CLOSE);
    assert.deepStrictEqual(h.sentToBackground, []);
    assert.equal(h.activeCount(), 0);
  });

  it("a release leaves other tabs alone", async () => {
    const h = loadOffscreen();
    await h.setGain({ tabId: 5 });
    await h.setGain({ tabId: 6 });
    await h.command(O.ACTION_VOLUME_RELEASE_TAB, { tabId: 5 });
    assert.equal(h.activeCount(), 1);
    assert.equal(count(h.log, "ctx.close"), 1);
  });

  it("a tab whose init is pending is released after the init finishes", async () => {
    const h = loadOffscreen({ deferStream: true });
    const pending = h.setGainPending();
    const releasing = h.command(O.ACTION_VOLUME_RELEASE_TAB, { tabId: 5 });
    h.resolveStream();
    const released = await releasing;
    assert.deepStrictEqual(await pending, { ok: true, gain: 100 });
    assert.deepStrictEqual(released.responses, [{ ok: true }]);
    assert.deepStrictEqual(h.log, STOP_AND_CLOSE);
    assert.equal(h.activeCount(), 0);
  });

  it("a tab whose pending init fails", async () => {
    const h = loadOffscreen({ streamFails: true });
    const pending = h.setGainPending();
    const released = await h.command(O.ACTION_VOLUME_RELEASE_TAB, { tabId: 5 });
    assert.deepStrictEqual(await pending, { ok: false, error: "getUserMedia 2 failed" });
    assert.deepStrictEqual(released.responses, [{ ok: true }]);
    assert.equal(h.activeCount(), 0);
  });
});

describe("volumeReleaseAll", () => {
  it("two tabs with a state", async () => {
    const h = loadOffscreen();
    await h.setGain({ tabId: 5 });
    await h.setGain({ tabId: 6 });
    const result = await h.command(O.ACTION_VOLUME_RELEASE_ALL);
    assert.deepStrictEqual(result.responses, [{ ok: true }]);
    assert.equal(count(h.log, "ctx.close"), 2);
    assert.equal(h.activeCount(), 0);
  });

  it("a set-gain after the release-all has finished", async () => {
    const h = loadOffscreen();
    await h.command(O.ACTION_VOLUME_RELEASE_ALL);
    assert.deepStrictEqual(await h.setGain(), { ok: true, gain: 100 });
  });
});

describe("pagehide cleanup", () => {
  it("two tabs with a state are stopped and closed", async () => {
    const h = loadOffscreen();
    await h.setGain({ tabId: 5 });
    await h.setGain({ tabId: 6 });
    h.pagehide();
    assert.equal(count(h.log, "track.stop"), 2);
    assert.equal(count(h.log, "ctx.close"), 2);
    assert.equal(h.activeCount(), 0);
  });

  it("a set-gain after the cleanup is not registered", async () => {
    const h = loadOffscreen();
    h.pagehide();
    const result = await h.setGain();
    assert.deepStrictEqual(result, { ok: false, error: "cleanup-during-init" });
    assert.equal(h.activeCount(), 0);
  });
});
