"use strict";
// background.js の音量ブースター制御（popup からの SET_GAIN、offscreen document の生成・破棄、
// 自動再適用、全解放、タブ閉鎖）を検証する。offscreen 側は runtime.sendMessage の fake で代用する。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { G, loadBackground, senders, settle } = require("./_background-harness");

const A = G.Actions;
const K = G.StorageKeys;
const O = G.Offscreen;
const IDLE = O.IDLE_MS;
const REMOVED_MS = 5 * 60 * 1000;
const EXISTING_CONTEXT = [{ contextType: "OFFSCREEN_DOCUMENT" }];

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

/**
 * offscreen document の代用品。tabId ごとの gain を覚え、SET / GET / RELEASE / QUERY に答える。
 * overrides は action 名 → (message, gains) の関数で、応答（または throw / 未定義）を差し替える。
 */
const offscreenFake = (initial = {}, overrides = {}) => {
  const gains = { ...initial };
  const respond = (message) => {
    const custom = overrides[message.action];
    if (custom) return custom(message, gains);
    switch (message.action) {
      case O.ACTION_VOLUME_GET_GAIN: return { ok: true, gain: gains[message.tabId] ?? null };
      case O.ACTION_VOLUME_SET_GAIN: gains[message.tabId] = message.gain; return { ok: true, gain: message.gain };
      case O.ACTION_VOLUME_RELEASE_TAB: delete gains[message.tabId]; return { ok: true };
      case O.ACTION_VOLUME_RELEASE_ALL: for (const key of Object.keys(gains)) delete gains[key]; return { ok: true };
      case O.ACTION_VOLUME_QUERY_ACTIVE: return { ok: true, activeCount: Object.keys(gains).length };
      default: return undefined;
    }
  };
  return { gains, runtimeSend: respond };
};

const load = (options = {}) => loadBackground({ getContexts: () => EXISTING_CONTEXT, ...options });
const setGain = (h, data) => h.send({ action: A.VOLUME_BOOSTER_SET_GAIN, data }, senders.popup());
const sentOf = (h, action) => h.calls.runtimeSend.filter((message) => message.action === action);
const streamRequests = (h) => h.calls.mediaStreamRequests;
const active = (h) => h.run("isVolumeBoosterActive()");
const fireIdle = async (h) => {
  await h.fire(h.pendingTimers(IDLE)[0]);
  await settle();
};
const BOOST = { tabId: 7, gain: 150 };
const volumeSettings = (extra = {}) => ({
  [K.VOLUME_BOOSTER_ENABLED]: true, [K.VOLUME_BOOSTER_LAST_GAIN]: 150, ...extra,
});

describe("VOLUME_BOOSTER_SET_GAIN", () => {
  it("a sender that is not the popup", async () => {
    const h = await load();
    const result = await h.send({ action: A.VOLUME_BOOSTER_SET_GAIN, data: BOOST }, senders.content());
    assert.deepStrictEqual(result, { returned: false, responses: [{ ok: false, error: "sender-rejected" }] });
    assert.deepStrictEqual(h.calls.runtimeSend, []);
  });

  it("a browser without offscreen and tabCapture", async () => {
    const h = await load({ firefox: true });
    const result = await setGain(h, BOOST);
    assert.deepStrictEqual(result, { returned: true, responses: [{ ok: false, error: "volume-booster-unavailable" }] });
  });

  for (const [name, tabId] of [["zero", 0], ["negative", -1], ["fractional", 1.5], ["a string", "7"], ["missing", undefined]]) {
    it(`a tab id that is ${name}`, async () => {
      const h = await load({ runtimeSend: offscreenFake().runtimeSend });
      const result = await setGain(h, { tabId, gain: 150 });
      assert.deepStrictEqual(result.responses, [{ ok: false, error: "invalid-tab-id" }]);
      assert.deepStrictEqual(h.calls.runtimeSend, []);
    });
  }

  it("a request without data", async () => {
    const h = await load();
    const result = await h.send({ action: A.VOLUME_BOOSTER_SET_GAIN }, senders.popup());
    assert.deepStrictEqual(result.responses, [{ ok: false, error: "invalid-tab-id" }]);
  });

  describe("release at the unity position", () => {
    it("100% with every sub toggle off releases the tab", async () => {
      const fake = offscreenFake({ 7: 150 });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const result = await setGain(h, { tabId: 7, gain: 100 });
      assert.deepStrictEqual(result.responses, [{ ok: true, gain: 100 }]);
      assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_RELEASE_TAB), [{ target: O.TARGET, action: O.ACTION_VOLUME_RELEASE_TAB, tabId: 7 }]);
      assert.deepStrictEqual(streamRequests(h), []);
    });

    it("a gain that clamps to 100 releases the tab", async () => {
      const h = await load({ runtimeSend: offscreenFake().runtimeSend });
      const result = await setGain(h, { tabId: 7, gain: "not a number" });
      assert.deepStrictEqual(result.responses, [{ ok: true, gain: 100 }]);
    });

    it("no offscreen document means nothing to release", async () => {
      const h = await loadBackground({ runtimeSend: offscreenFake().runtimeSend });
      const result = await setGain(h, { tabId: 7, gain: 100 });
      assert.deepStrictEqual(result.responses, [{ ok: true, gain: 100 }]);
      assert.deepStrictEqual(h.calls.runtimeSend, []);
      assert.equal(h.calls.createDocument, 0);
    });

    it("a release message that fails is ignored", async () => {
      const h = await load({ runtimeSend: () => { throw new Error("gone"); } });
      const result = await setGain(h, { tabId: 7, gain: 100 });
      assert.deepStrictEqual(result.responses, [{ ok: true, gain: 100 }]);
    });

    for (const flag of ["antiClip", "nightMode", "bassCut", "muted", "eqEnabled"]) {
      it(`100% with ${flag} on keeps the processing`, async () => {
        const fake = offscreenFake();
        const h = await load({ runtimeSend: fake.runtimeSend });
        const result = await setGain(h, { tabId: 7, gain: 100, [flag]: true });
        assert.deepStrictEqual(result.responses, [{ ok: true, gain: 100 }]);
        assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_SET_GAIN).map((message) => message.gain), [100]);
      });
    }

    it("100% with a flag that is not exactly true releases the tab", async () => {
      const h = await load({ runtimeSend: offscreenFake().runtimeSend });
      const result = await setGain(h, { tabId: 7, gain: 100, antiClip: "true" });
      assert.deepStrictEqual(result.responses, [{ ok: true, gain: 100 }]);
    });
  });

  describe("a new capture", () => {
    it("asks tabCapture for the tab and sends the stream id with the settings", async () => {
      const h = await load({ runtimeSend: offscreenFake().runtimeSend, mediaStreamId: () => ({ id: "stream-7" }) });
      const result = await setGain(h, {
        tabId: 7, gain: 150, antiClip: true, nightMode: true, bassCut: true, muted: true, eqEnabled: true, eqGains: [1, 2], eqPreamp: 3,
      });
      assert.deepStrictEqual(result.responses, [{ ok: true, gain: 150 }]);
      assert.deepStrictEqual(streamRequests(h), [{ targetTabId: 7 }]);
      assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_SET_GAIN), [{
        target: O.TARGET, action: O.ACTION_VOLUME_SET_GAIN, tabId: 7, streamId: "stream-7", gain: 150, antiClip: true, nightMode: true,
        bassCut: true, muted: true, eqEnabled: true, eqGains: [1, 2], eqPreamp: 3,
      }]);
    });

    it("flags that are not exactly true are sent as false", async () => {
      const h = await load({ runtimeSend: offscreenFake().runtimeSend });
      await setGain(h, { tabId: 7, gain: 150, antiClip: 1, nightMode: "true", bassCut: null, muted: undefined, eqEnabled: "yes" });
      const sent = sentOf(h, O.ACTION_VOLUME_SET_GAIN)[0];
      assert.deepStrictEqual([sent.antiClip, sent.nightMode, sent.bassCut, sent.muted, sent.eqEnabled], [false, false, false, false, false]);
    });

    it("a gain above the maximum is clamped to 300", async () => {
      const h = await load({ runtimeSend: offscreenFake().runtimeSend });
      await setGain(h, { tabId: 7, gain: 9999 });
      assert.equal(sentOf(h, O.ACTION_VOLUME_SET_GAIN)[0].gain, 300);
    });

    it("a gain below zero is clamped to 0", async () => {
      const h = await load({ runtimeSend: offscreenFake().runtimeSend });
      await setGain(h, { tabId: 7, gain: -5 });
      assert.equal(sentOf(h, O.ACTION_VOLUME_SET_GAIN)[0].gain, 0);
    });

    it("creates the offscreen document when none exists", async () => {
      const h = await loadBackground({ runtimeSend: offscreenFake().runtimeSend });
      await setGain(h, BOOST);
      assert.equal(h.calls.createDocument, 1);
    });

    it("an offscreen document that cannot be created", async () => {
      const h = await loadBackground({ runtimeSend: offscreenFake().runtimeSend, createDocument: () => { throw new Error("denied"); } });
      const result = await setGain(h, BOOST);
      assert.deepStrictEqual(result.responses, [{ ok: false, error: "offscreen-unavailable" }]);
      assert.deepStrictEqual(streamRequests(h), []);
      assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] createDocument failed: denied"]);
    });

    it("an offscreen document that already exists is not an error", async () => {
      const h = await loadBackground({
        runtimeSend: offscreenFake().runtimeSend,
        createDocument: () => { throw new Error("Only one offscreen document may be created."); },
      });
      const result = await setGain(h, BOOST);
      assert.deepStrictEqual(result.responses, [{ ok: true, gain: 150 }]);
      assert.deepStrictEqual(h.warnings, []);
    });

    it("a stream id that tabCapture refuses", async () => {
      const h = await load({ runtimeSend: offscreenFake().runtimeSend, mediaStreamId: () => ({ error: "Cannot capture a chrome:// page" }) });
      const result = await setGain(h, BOOST);
      assert.deepStrictEqual(result.responses, [{ ok: false, error: "Cannot capture a chrome:// page" }]);
      assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_SET_GAIN), []);
    });

    it("an offscreen document that does not answer", async () => {
      const h = await load({ runtimeSend: offscreenFake({}, { [O.ACTION_VOLUME_SET_GAIN]: () => undefined }).runtimeSend });
      const result = await setGain(h, BOOST);
      assert.deepStrictEqual(result.responses, [{ ok: false, error: "no-response" }]);
    });

    it("an offscreen document that fails the message", async () => {
      const h = await load({ runtimeSend: offscreenFake({}, { [O.ACTION_VOLUME_SET_GAIN]: () => { throw new Error("port closed"); } }).runtimeSend });
      const result = await setGain(h, BOOST);
      assert.deepStrictEqual(result.responses, [{ ok: false, error: "port closed" }]);
    });

    it("an offscreen error is passed back and the tab is not remembered as boosted", async () => {
      const fake = offscreenFake({}, { [O.ACTION_VOLUME_SET_GAIN]: () => ({ ok: false, error: "capture-failed" }) });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const result = await setGain(h, BOOST);
      assert.deepStrictEqual(result.responses, [{ ok: false, error: "capture-failed" }]);
      assert.equal(await active(h), false);
    });
  });

  describe("a tab that already has a stream", () => {
    it("reuses the stream without asking tabCapture", async () => {
      const fake = offscreenFake({ 7: 120 });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const result = await setGain(h, BOOST);
      assert.deepStrictEqual(result.responses, [{ ok: true, gain: 150 }]);
      assert.deepStrictEqual(streamRequests(h), []);
      assert.equal(sentOf(h, O.ACTION_VOLUME_SET_GAIN)[0].streamId, null);
    });

    it("a second change after the first capture reuses the stream", async () => {
      const h = await load({ runtimeSend: offscreenFake().runtimeSend });
      await setGain(h, BOOST);
      await setGain(h, { tabId: 7, gain: 200 });
      assert.equal(streamRequests(h).length, 1);
      assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_SET_GAIN).map((message) => message.gain), [150, 200]);
    });

    it("an offscreen error other than invalid-stream-id is passed back", async () => {
      const fake = offscreenFake({ 7: 120 }, { [O.ACTION_VOLUME_SET_GAIN]: () => ({ ok: false, error: "audio-failed" }) });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const result = await setGain(h, BOOST);
      assert.deepStrictEqual(result.responses, [{ ok: false, error: "audio-failed" }]);
      assert.deepStrictEqual(streamRequests(h), []);
    });

    it("an invalid-stream-id falls through to a new capture", async () => {
      let first = true;
      const fake = offscreenFake({ 7: 120 }, {
        [O.ACTION_VOLUME_SET_GAIN]: (message, gains) => {
          if (first) { first = false; return { ok: false, error: "invalid-stream-id" }; }
          gains[message.tabId] = message.gain;
          return { ok: true, gain: message.gain };
        },
      });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const result = await setGain(h, BOOST);
      assert.deepStrictEqual(result.responses, [{ ok: true, gain: 150 }]);
      assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_SET_GAIN).map((message) => message.streamId), [null, "stream-default-id"]);
    });

    it("a message that throws falls through to a new capture and logs it", async () => {
      let first = true;
      const fake = offscreenFake({ 7: 120 }, {
        [O.ACTION_VOLUME_SET_GAIN]: (message, gains) => {
          if (first) { first = false; throw new Error("restarting"); }
          gains[message.tabId] = message.gain;
          return { ok: true, gain: message.gain };
        },
      });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const result = await setGain(h, BOOST);
      assert.deepStrictEqual(result.responses, [{ ok: true, gain: 150 }]);
      assert.deepStrictEqual(streamRequests(h), [{ targetTabId: 7 }]);
      assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] existing-path sendMessage failed, falling through: restarting"]);
    });

    it("a gain query that fails is treated as no stream", async () => {
      const fake = offscreenFake({}, { [O.ACTION_VOLUME_GET_GAIN]: () => { throw new Error("gone"); } });
      const h = await load({ runtimeSend: fake.runtimeSend });
      await setGain(h, BOOST);
      assert.equal(streamRequests(h).length, 1);
    });
  });

  describe("a release of every tab during the change", () => {
    const masterOff = (h) => h.changed({ [K.VOLUME_BOOSTER_ENABLED]: { oldValue: true, newValue: false } });

    it("during the creation of the offscreen document", async () => {
      const gate = deferred();
      const h = await loadBackground({ runtimeSend: offscreenFake().runtimeSend, createDocument: () => gate.promise });
      const pending = setGain(h, BOOST);
      await settle();
      masterOff(h);
      gate.resolve();
      assert.deepStrictEqual((await pending).responses, [{ ok: false, error: "release-all-during-set" }]);
      assert.deepStrictEqual(streamRequests(h), []);
    });

    it("during the gain query", async () => {
      const gate = deferred();
      const fake = offscreenFake({}, { [O.ACTION_VOLUME_GET_GAIN]: () => gate.promise });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const pending = setGain(h, BOOST);
      await settle();
      masterOff(h);
      gate.resolve({ ok: true, gain: null });
      assert.deepStrictEqual((await pending).responses, [{ ok: false, error: "release-all-during-set" }]);
      assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_SET_GAIN), []);
    });

    it("during the first message on an existing stream", async () => {
      const gate = deferred();
      const fake = offscreenFake({ 7: 120 }, { [O.ACTION_VOLUME_SET_GAIN]: () => gate.promise });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const pending = setGain(h, BOOST);
      await settle();
      masterOff(h);
      gate.resolve({ ok: true, gain: 150 });
      assert.deepStrictEqual((await pending).responses, [{ ok: false, error: "release-all-during-set" }]);
      assert.equal(sentOf(h, O.ACTION_VOLUME_RELEASE_TAB).length, 1);
    });

    it("during the first message on an existing stream that failed", async () => {
      const gate = deferred();
      const fake = offscreenFake({ 7: 120 }, { [O.ACTION_VOLUME_SET_GAIN]: () => gate.promise });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const pending = setGain(h, BOOST);
      await settle();
      masterOff(h);
      gate.resolve({ ok: false, error: "audio-failed" });
      assert.deepStrictEqual((await pending).responses, [{ ok: false, error: "release-all-during-set" }]);
      assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_RELEASE_TAB), []);
    });

    it("during the stream id request", async () => {
      const h = await load({ runtimeSend: offscreenFake().runtimeSend, mediaStreamId: () => { masterOff(h); return { id: "s" }; } });
      const result = await setGain(h, BOOST);
      assert.deepStrictEqual(result.responses, [{ ok: false, error: "release-all-during-set" }]);
      assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_SET_GAIN), []);
    });

    it("during the message that sends the new stream", async () => {
      const gate = deferred();
      const fake = offscreenFake({}, { [O.ACTION_VOLUME_SET_GAIN]: () => gate.promise });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const pending = setGain(h, BOOST);
      await settle();
      masterOff(h);
      gate.resolve({ ok: true, gain: 150 });
      assert.deepStrictEqual((await pending).responses, [{ ok: false, error: "release-all-during-set" }]);
      assert.equal(sentOf(h, O.ACTION_VOLUME_RELEASE_TAB).length, 1);
    });

    it("a change started while the release is running waits for it", async () => {
      const gate = deferred();
      const fake = offscreenFake({}, { [O.ACTION_VOLUME_RELEASE_ALL]: () => gate.promise });
      const h = await load({ runtimeSend: fake.runtimeSend });
      masterOff(h);
      await settle();
      const pending = setGain(h, BOOST);
      await settle();
      assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_SET_GAIN), []);
      gate.resolve({ ok: true });
      assert.deepStrictEqual((await pending).responses, [{ ok: true, gain: 150 }]);
      assert.deepStrictEqual(h.calls.runtimeSend.map((message) => message.action).filter((action) => action === O.ACTION_VOLUME_RELEASE_ALL || action === O.ACTION_VOLUME_SET_GAIN),
        [O.ACTION_VOLUME_RELEASE_ALL, O.ACTION_VOLUME_SET_GAIN]);
    });
  });

  describe("a tab closed during the change", () => {
    it("is released and reported as closed", async () => {
      const gate = deferred();
      const fake = offscreenFake({}, { [O.ACTION_VOLUME_SET_GAIN]: () => gate.promise });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const pending = setGain(h, BOOST);
      await settle();
      h.listeners.tabsOnRemoved[0](7);
      gate.resolve({ ok: true, gain: 150 });
      assert.deepStrictEqual((await pending).responses, [{ ok: false, error: "tab-closed-during-init" }]);
      // 意図どおりの二重解放: onRemoved のキュー済み解放（src/background/background.js:915）と、
      // SET 完了後に閉じられたタブを検出した markVolumeBoosterTabActive の解放（同:1393-1396）の2通。offscreen 側は冪等。
      assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_RELEASE_TAB).map((message) => message.tabId), [7, 7]);
    });

    it("is released but an existing stream still reports success", async () => {
      const gate = deferred();
      const fake = offscreenFake({ 7: 120 }, { [O.ACTION_VOLUME_SET_GAIN]: () => gate.promise });
      const h = await load({ runtimeSend: fake.runtimeSend });
      const pending = setGain(h, BOOST);
      await settle();
      h.listeners.tabsOnRemoved[0](7);
      gate.resolve({ ok: true, gain: 150 });
      const result = await pending;
      assert.deepStrictEqual(result.responses, [{ ok: true, gain: 150 }]);
      // 意図どおりの二重解放（根拠は上のテストと同じ: background.js:915 と :1393-1396）。
      assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_RELEASE_TAB).map((message) => message.tabId), [7, 7]);
    });
  });
});

describe("tabs.onRemoved", () => {
  it("releases the tab in the offscreen document", async () => {
    const fake = offscreenFake({ 7: 150 });
    const h = await load({ runtimeSend: fake.runtimeSend });
    h.listeners.tabsOnRemoved[0](7);
    await settle();
    assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_RELEASE_TAB), [{ target: O.TARGET, action: O.ACTION_VOLUME_RELEASE_TAB, tabId: 7 }]);
  });

  it("forgets the tab as boosted at once", async () => {
    const fake = offscreenFake();
    const h = await load({ runtimeSend: fake.runtimeSend });
    await setGain(h, BOOST);
    assert.equal(await active(h), true);
    h.listeners.tabsOnRemoved[0](7);
    await settle();
    assert.equal(await active(h), false);
  });

  it("a browser without a volume booster ignores it", async () => {
    const h = await load({ firefox: true });
    h.listeners.tabsOnRemoved[0](7);
    await settle();
    assert.deepStrictEqual(h.calls.runtimeSend, []);
    assert.deepStrictEqual(h.pendingTimers(REMOVED_MS), []);
  });

  it("an invalid tab id is ignored", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    h.listeners.tabsOnRemoved[0](0);
    await settle();
    assert.deepStrictEqual(h.calls.runtimeSend, []);
    assert.deepStrictEqual(h.pendingTimers(REMOVED_MS), []);
  });

  it("a closed tab id is remembered for five minutes", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    h.listeners.tabsOnRemoved[0](7);
    await settle();
    assert.equal(h.pendingTimers(REMOVED_MS).length, 1);
  });

  it("a tab id forgotten after five minutes can be boosted again", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    h.listeners.tabsOnRemoved[0](7);
    await settle();
    await h.fire(h.pendingTimers(REMOVED_MS)[0]);
    const result = await setGain(h, BOOST);
    assert.deepStrictEqual(result.responses, [{ ok: true, gain: 150 }]);
  });

  it("a tab id that was just closed cannot be boosted again", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    h.listeners.tabsOnRemoved[0](7);
    await settle();
    const result = await setGain(h, BOOST);
    assert.deepStrictEqual(result.responses, [{ ok: false, error: "tab-closed-during-init" }]);
  });
});

describe("VOLUME_STREAM_ENDED", () => {
  const ended = (h, tabId, sender = senders.offscreen()) => h.send({ action: O.ACTION_VOLUME_STREAM_ENDED, tabId }, sender);

  it("a sender that is not the offscreen document", async () => {
    const h = await load();
    const result = await ended(h, 7, senders.popup());
    assert.deepStrictEqual(result, { returned: false, responses: [{ ok: false, error: "sender-rejected" }] });
  });

  for (const [name, tabId] of [["zero", 0], ["fractional", 1.5], ["missing", undefined]]) {
    it(`a tab id that is ${name}`, async () => {
      const h = await load();
      assert.deepStrictEqual((await ended(h, tabId)).responses, [{ ok: false, error: "invalid-tab-id" }]);
    });
  }

  it("a stream that really ended stops counting the tab as boosted", async () => {
    const fake = offscreenFake();
    const h = await load({ runtimeSend: fake.runtimeSend });
    await setGain(h, BOOST);
    delete fake.gains[7];
    assert.deepStrictEqual((await ended(h, 7)).responses, [{ ok: true }]);
    assert.equal(await active(h), false);
  });

  it("a stream that was already replaced keeps the tab boosted", async () => {
    const fake = offscreenFake();
    const h = await load({ runtimeSend: fake.runtimeSend });
    await setGain(h, BOOST);
    assert.deepStrictEqual((await ended(h, 7)).responses, [{ ok: true }]);
    assert.equal(await active(h), true);
  });

  it("an ended stream schedules the close of the offscreen document", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    await ended(h, 7);
    assert.equal(h.pendingTimers(IDLE).length, 1);
  });
});

describe("closing the idle offscreen document", () => {
  const closing = (extra = {}) => {
    let h;
    const options = { getContexts: () => (h && h.calls.closeDocument > 0 ? [] : EXISTING_CONTEXT), ...extra };
    return loadBackground(options).then((loaded) => { h = loaded; return loaded; });
  };

  it("an offscreen document that was left open before the restart is scheduled to close", async () => {
    const h = await load();
    assert.equal(h.pendingTimers(IDLE).length, 1);
  });

  it("no offscreen document at the start schedules nothing", async () => {
    const h = await loadBackground();
    assert.deepStrictEqual(h.pendingTimers(IDLE), []);
  });

  it("a context list that fails at the start schedules nothing", async () => {
    const h = await loadBackground({ getContexts: () => { throw new Error("not ready"); } });
    assert.deepStrictEqual(h.pendingTimers(IDLE), []);
  });

  it("closes the document when nothing is boosted", async () => {
    const h = await closing({ runtimeSend: offscreenFake().runtimeSend });
    await fireIdle(h);
    assert.equal(h.calls.closeDocument, 1);
  });

  it("keeps the document while a tab is boosted and checks again later", async () => {
    const h = await closing({ runtimeSend: offscreenFake().runtimeSend });
    await setGain(h, BOOST);
    await fireIdle(h);
    assert.equal(h.calls.closeDocument, 0);
    assert.equal(h.pendingTimers(IDLE).length, 1);
  });

  it("keeps the document while the offscreen side reports an active stream", async () => {
    const h = await closing({ runtimeSend: offscreenFake({ 9: 150 }).runtimeSend });
    await fireIdle(h);
    assert.equal(h.calls.closeDocument, 0);
    assert.equal(h.pendingTimers(IDLE).length, 1);
  });

  it("keeps the document while a change is still running", async () => {
    const gate = deferred();
    const fake = offscreenFake({}, { [O.ACTION_VOLUME_SET_GAIN]: () => gate.promise });
    const h = await closing({ runtimeSend: fake.runtimeSend });
    const pending = setGain(h, BOOST);
    await settle();
    const [timer] = h.timers.filter((candidate) => candidate.ms === IDLE && !candidate.fired);
    await h.fire(timer);
    await settle();
    assert.equal(h.calls.closeDocument, 0);
    gate.resolve({ ok: true, gain: 150 });
    await pending;
  });

  it("a timer that was replaced by a newer one does nothing", async () => {
    const h = await closing({ runtimeSend: offscreenFake().runtimeSend });
    const stale = h.pendingTimers(IDLE)[0];
    await ended(h, 7);
    await h.fire(stale);
    await settle();
    assert.equal(h.calls.closeDocument, 0);
  });

  it("a browser without offscreen does nothing", async () => {
    const h = await load({ firefox: true });
    h.run("scheduleOffscreenClose()");
    await fireIdle(h);
    assert.deepStrictEqual(h.calls.runtimeSend, []);
  });

  it("a close that fails still lets the next change create a new document", async () => {
    const h = await closing({ runtimeSend: offscreenFake().runtimeSend, closeDocument: () => { throw new Error("already closed"); } });
    await fireIdle(h);
    await setGain(h, BOOST);
    assert.equal(h.calls.createDocument, 1);
  });

  it("the next change after a close creates a new document", async () => {
    const h = await closing({ runtimeSend: offscreenFake().runtimeSend });
    await fireIdle(h);
    await setGain(h, BOOST);
    assert.equal(h.calls.createDocument, 1);
  });

  const ended = (h, tabId) => h.send({ action: O.ACTION_VOLUME_STREAM_ENDED, tabId }, senders.offscreen());
});

describe("isVolumeBoosterActive", () => {
  it("a closed offscreen document has no boosted tab", async () => {
    const h = await loadBackground({ runtimeSend: offscreenFake({ 7: 150 }).runtimeSend });
    assert.equal(await active(h), false);
    assert.deepStrictEqual(h.calls.runtimeSend, []);
  });

  it("a tab known as boosted answers without a message", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    await setGain(h, BOOST);
    h.calls.runtimeSend.length = 0;
    assert.equal(await active(h), true);
    assert.deepStrictEqual(h.calls.runtimeSend, []);
  });

  it("an open document with active streams after a restart", async () => {
    const h = await load({ runtimeSend: offscreenFake({ 7: 150 }).runtimeSend });
    assert.equal(await active(h), true);
    assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_QUERY_ACTIVE), [{ target: O.TARGET, action: O.ACTION_VOLUME_QUERY_ACTIVE }]);
  });

  it("an open document with no active stream", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    assert.equal(await active(h), false);
  });

  it("an open document that answers without a count", async () => {
    const h = await load({ runtimeSend: () => ({ ok: true }) });
    assert.equal(await active(h), false);
  });

  it("an open document that does not answer is treated as active", async () => {
    const h = await load({ runtimeSend: () => { throw new Error("no receiver"); } });
    assert.equal(await active(h), true);
  });

  it("a document that is being created but does not exist yet", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    h.run('offscreenState = "CREATING"');
    h.context.chrome.runtime.getContexts = async () => [];
    assert.equal(await active(h), false);
  });

  it("a document that is being created and exists", async () => {
    const h = await load({ runtimeSend: offscreenFake({ 7: 150 }).runtimeSend });
    h.run('offscreenState = "CREATING"');
    assert.equal(await active(h), true);
  });

  it("a context list that fails while the state is unclear is treated as active", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    h.run('offscreenState = "CLOSING"');
    h.context.chrome.runtime.getContexts = async () => { throw new Error("busy"); };
    assert.equal(await active(h), true);
  });
});

describe("ensureOffscreenDocument", () => {
  const ensure = (h) => h.run("ensureOffscreenDocument()");

  it("a browser without offscreen", async () => {
    const h = await load({ firefox: true });
    assert.equal(await ensure(h), false);
  });

  it("an existing document is reused", async () => {
    const h = await load();
    assert.equal(await ensure(h), true);
    assert.equal(h.calls.createDocument, 0);
  });

  it("a new document is created with the offscreen path, reasons and justification", async () => {
    const h = await loadBackground();
    const created = [];
    const original = h.context.chrome.offscreen.createDocument;
    h.context.chrome.offscreen.createDocument = (params) => { created.push(params); return original(params); };
    await ensure(h);
    assert.equal(h.calls.createDocument, 1);
    assert.deepStrictEqual(created.map((params) => ({ ...params, reasons: [...params.reasons] })), [{
      url: O.PATH,
      reasons: [...O.REASONS],
      justification: "音量ブースター機能の AudioContext 維持と tabCapture ストリーム保持のため",
    }]);
  });

  it("two callers at the same time create one document", async () => {
    const gate = deferred();
    const h = await loadBackground({ createDocument: () => gate.promise });
    const first = ensure(h);
    const second = ensure(h);
    await settle();
    gate.resolve();
    assert.deepStrictEqual([await first, await second], [true, true]);
    assert.equal(h.calls.createDocument, 1);
  });

  it("a created document is reused by the next caller", async () => {
    const h = await loadBackground();
    await ensure(h);
    await ensure(h);
    assert.equal(h.calls.createDocument, 1);
  });

  it("a failed creation lets the next caller try again", async () => {
    let attempts = 0;
    const h = await loadBackground({ createDocument: () => { attempts += 1; if (attempts === 1) throw new Error("denied"); } });
    assert.equal(await ensure(h), false);
    assert.equal(await ensure(h), true);
    assert.equal(h.calls.createDocument, 2);
  });

  it("a context list that fails still creates the document and logs it", async () => {
    const h = await loadBackground({ getContexts: () => { throw new Error("busy"); } });
    assert.equal(await ensure(h), true);
    assert.equal(h.calls.createDocument, 1);
    assert.deepStrictEqual(h.warnings, ["[WebViewingAssist] getContexts failed: busy"]);
  });

  it("a context list that fails once the document is known to be open does not create another", async () => {
    const h = await load();
    h.context.chrome.runtime.getContexts = async () => { throw new Error("busy"); };
    assert.equal(await ensure(h), true);
    assert.equal(h.calls.createDocument, 0);
  });

  it("waits for a close in progress", async () => {
    const gate = deferred();
    let h;
    h = await loadBackground({
      getContexts: () => (h && h.calls.closeDocument > 0 ? [] : EXISTING_CONTEXT),
      closeDocument: () => gate.promise,
    });
    await fireIdle(h);
    assert.equal(h.calls.closeDocument, 1);
    const pending = ensure(h);
    await settle();
    assert.equal(h.calls.createDocument, 0);
    gate.resolve();
    assert.equal(await pending, true);
    assert.equal(h.calls.createDocument, 1);
  });
});

describe("automatic reapplication on tab activation", () => {
  // tabs.onActivated にはルーペ用のリスナーも登録されているため、全部へ流す。
  const activateNow = (h, tabId = 7) => h.listeners.tabsOnActivated.forEach((listener) => listener({ tabId, windowId: 3 }));
  const activate = async (h, tabId = 7) => {
    activateNow(h, tabId);
    await settle();
  };
  const boosted = async (data, options = {}) => {
    const fake = offscreenFake();
    const h = await load({ data, runtimeSend: fake.runtimeSend, ...options });
    await setGain(h, BOOST);
    h.calls.runtimeSend.length = 0;
    h.calls.mediaStreamRequests.length = 0;
    h.fake = fake;
    return h;
  };
  const gainsSent = (h) => sentOf(h, O.ACTION_VOLUME_SET_GAIN).map((message) => message.gain);

  it("a tab that is not boosted is left alone", async () => {
    const h = await load({ data: volumeSettings(), runtimeSend: offscreenFake().runtimeSend });
    await activate(h);
    assert.deepStrictEqual(h.calls.runtimeSend, []);
  });

  it("a boosted tab gets the stored settings", async () => {
    const h = await boosted(volumeSettings({ [K.VOLUME_BOOSTER_LAST_GAIN]: 220, [K.VOLUME_BOOSTER_ANTI_CLIP_ENABLED]: true }));
    await activate(h);
    const sent = sentOf(h, O.ACTION_VOLUME_SET_GAIN)[0];
    assert.deepStrictEqual([sent.gain, sent.antiClip, sent.streamId], [220, true, null]);
  });

  it("a master switch that is off applies nothing", async () => {
    const h = await boosted(volumeSettings({ [K.VOLUME_BOOSTER_ENABLED]: false }));
    await activate(h);
    assert.deepStrictEqual(gainsSent(h), []);
  });

  it("a master switch that is missing applies nothing", async () => {
    const h = await boosted({});
    await activate(h);
    assert.deepStrictEqual(gainsSent(h), []);
  });

  it("a stream that disappeared is not captured again", async () => {
    const h = await boosted(volumeSettings());
    delete h.fake.gains[7];
    await activate(h);
    assert.deepStrictEqual(gainsSent(h), []);
    assert.deepStrictEqual(streamRequests(h), []);
  });

  it("the stored settings are read once until a volume key changes", async () => {
    const h = await boosted(volumeSettings());
    await activate(h);
    h.data[K.VOLUME_BOOSTER_LAST_GAIN] = 250;
    await activate(h);
    assert.deepStrictEqual(gainsSent(h), [150, 150]);
  });

  it("a changed volume key makes the next activation read the settings again", async () => {
    const h = await boosted(volumeSettings());
    await activate(h);
    h.data[K.VOLUME_BOOSTER_LAST_GAIN] = 250;
    h.calls.runtimeSend.length = 0;
    h.changed({ [K.VOLUME_BOOSTER_LAST_GAIN]: { oldValue: 150, newValue: 250 } });
    await settle();
    await activate(h);
    // 意図どおりの二重送信: 設定変更で onChanged が boost 中の全タブへ再適用（src/background/background.js:986-988）し、
    // その後のタブ切替でも autoApplyVolumeBooster が再適用する（同:937-940）。どちらも 250 で冪等。
    assert.deepStrictEqual(gainsSent(h), [250, 250]);
  });

  it("a change that lands while the settings are being read is not overwritten by the old read", async () => {
    const h = await boosted(volumeSettings());
    activateNow(h);
    h.data[K.VOLUME_BOOSTER_LAST_GAIN] = 250;
    h.changed({ [K.VOLUME_BOOSTER_LAST_GAIN]: { oldValue: 150, newValue: 250 } });
    await settle();
    // 意図どおりの二重送信: 古い読み取りは破棄されて再取得し（src/background/background.js:964-966）、
    // onChanged 側の再適用（同:986-988）も走るため 250 が2通。どちらも最新値で冪等。
    assert.deepStrictEqual(gainsSent(h), [250, 250]);
  });

  it("two activations at the same time read the settings once", async () => {
    let reads = 0;
    const h = await boosted(volumeSettings(), { failGet: () => { reads += 1; return false; } });
    reads = 0;
    activateNow(h);
    activateNow(h);
    await settle();
    assert.equal(reads, 1);
  });

  it("a browser without a volume booster ignores the activation", async () => {
    const h = await load({ firefox: true, data: volumeSettings() });
    await activate(h);
    assert.deepStrictEqual(h.calls.runtimeSend, []);
  });
});

describe("storage.onChanged for the volume booster", () => {
  it("a change in another storage area is ignored", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    h.changed({ [K.VOLUME_BOOSTER_ENABLED]: { oldValue: true, newValue: false } }, "sync");
    await settle();
    assert.deepStrictEqual(h.calls.runtimeSend, []);
  });

  it("a change to an unrelated key is ignored", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    h.changed({ [K.LOUPE_ENABLED]: { oldValue: false, newValue: true } });
    await settle();
    assert.deepStrictEqual(h.calls.runtimeSend, []);
  });

  it("turning the master switch off releases every tab", async () => {
    const fake = offscreenFake();
    const h = await load({ runtimeSend: fake.runtimeSend });
    await setGain(h, BOOST);
    await setGain(h, { tabId: 8, gain: 150 });
    h.changed({ [K.VOLUME_BOOSTER_ENABLED]: { oldValue: true, newValue: false } });
    await settle();
    assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_RELEASE_ALL), [{ target: O.TARGET, action: O.ACTION_VOLUME_RELEASE_ALL }]);
    assert.deepStrictEqual(fake.gains, {});
    assert.equal(await active(h), false);
  });

  it("turning the master switch on does not release", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    h.changed({ [K.VOLUME_BOOSTER_ENABLED]: { oldValue: false, newValue: true } });
    await settle();
    assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_RELEASE_ALL), []);
  });

  it("a master switch that was removed does not release", async () => {
    const h = await load({ runtimeSend: offscreenFake().runtimeSend });
    h.changed({ [K.VOLUME_BOOSTER_ENABLED]: { oldValue: true } });
    await settle();
    assert.deepStrictEqual(sentOf(h, O.ACTION_VOLUME_RELEASE_ALL), []);
  });

  it("a changed setting is applied to a boosted tab at once", async () => {
    const h = await load({ data: volumeSettings(), runtimeSend: offscreenFake().runtimeSend });
    await setGain(h, BOOST);
    h.data[K.VOLUME_BOOSTER_LAST_GAIN] = 250;
    h.changed({ [K.VOLUME_BOOSTER_LAST_GAIN]: { oldValue: 150, newValue: 250 } });
    await settle();
    assert.equal(sentOf(h, O.ACTION_VOLUME_SET_GAIN).at(-1).gain, 250);
  });

  it("a changed setting with no boosted tab sends nothing", async () => {
    const h = await load({ data: volumeSettings(), runtimeSend: offscreenFake().runtimeSend });
    h.changed({ [K.VOLUME_BOOSTER_LAST_GAIN]: { oldValue: 150, newValue: 250 } });
    await settle();
    assert.deepStrictEqual(h.calls.runtimeSend, []);
  });

  it("a release after a restart still reaches an open offscreen document", async () => {
    const h = await load({ runtimeSend: offscreenFake({ 7: 150 }).runtimeSend });
    h.changed({ [K.VOLUME_BOOSTER_ENABLED]: { oldValue: true, newValue: false } });
    await settle();
    assert.equal(sentOf(h, O.ACTION_VOLUME_RELEASE_ALL).length, 1);
  });

  it("a release that cannot reach the offscreen document is ignored", async () => {
    const h = await loadBackground({ runtimeSend: () => { throw new Error("no receiver"); } });
    h.changed({ [K.VOLUME_BOOSTER_ENABLED]: { oldValue: true, newValue: false } });
    await settle();
    assert.deepStrictEqual(h.pendingTimers(IDLE), []);
  });

  it("a release answered by a document believed closed marks it open again and schedules the close", async () => {
    const h = await loadBackground({ getContexts: () => { throw new Error("busy"); }, runtimeSend: offscreenFake().runtimeSend });
    h.changed({ [K.VOLUME_BOOSTER_ENABLED]: { oldValue: true, newValue: false } });
    await settle();
    assert.equal(h.pendingTimers(IDLE).length, 1);
  });

  it("a browser without a volume booster ignores the change", async () => {
    const h = await load({ firefox: true });
    h.changed({ [K.VOLUME_BOOSTER_ENABLED]: { oldValue: true, newValue: false } });
    await settle();
    assert.deepStrictEqual(h.calls.runtimeSend, []);
  });
});
