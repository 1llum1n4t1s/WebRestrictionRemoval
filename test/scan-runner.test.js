"use strict";

/**
 * src/lib/scan-runner.js の ScanRunner.create / safeMsg のテスト。
 * MutationObserver・requestAnimationFrame・chrome は偽物（fake）に差し替え、実タイマーは使わない。
 * rAF は手動キューで、テストが flushFrame() で 1 フレーム進める。
 *
 * 実行: `bun test ./test/scan-runner.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "src", "lib", "scan-runner.js"), "utf8");

/** 新しいコンテキストで scan-runner.js を評価し、fake 環境を返す。 */
const setup = ({ i18n } = {}) => {
  /** observer と rAF の呼び出し順を残す。render の前後関係の検証に使う。 */
  const log = [];
  const frames = new Map();
  let nextFrame = 1;
  const observers = [];

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe(target, options) {
      log.push(["observe", target, options]);
    }
    disconnect() {
      log.push(["disconnect"]);
    }
    takeRecords() {
      log.push(["takeRecords"]);
      return [];
    }
  }

  const body = { name: "body" };
  const documentElement = { name: "html" };
  const document = { body, documentElement };
  const chrome = { runtime: { id: "extension-id" }, i18n };
  const sandbox = {
    window: {},
    document,
    chrome,
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame: (callback) => {
      const id = nextFrame++;
      frames.set(id, callback);
      log.push(["raf", id]);
      return id;
    },
    cancelAnimationFrame: (id) => {
      frames.delete(id);
      log.push(["cancelRaf", id]);
    },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(SOURCE, context);

  return {
    ScanRunner: context.ScanRunner,
    chrome,
    document,
    body,
    documentElement,
    log,
    observers,
    /** 1 フレーム分、保留中の rAF コールバックを実行する。 */
    flushFrame() {
      const pending = [...frames.entries()];
      frames.clear();
      for (const [, callback] of pending) callback();
    },
    pendingFrames: () => frames.size,
    /** log から種別だけを取り出す。 */
    kinds: () => log.map((entry) => entry[0]),
  };
};

describe("ScanRunner.create", () => {
  describe("引数の検証", () => {
    for (const [name, config] of [
      ["undefined", undefined],
      ["null", null],
      ["render が無い", {}],
      ["render が関数でない", { render: "x" }],
    ]) {
      it(`${name}は例外`, () => {
        const t = setup();
        assert.throws(() => t.ScanRunner.create(config), /render function is required/);
      });
    }

    it("返すオブジェクトは凍結されている", () => {
      const t = setup();
      assert.equal(Object.isFrozen(t.ScanRunner.create({ render() {} })), true);
    });
  });

  describe("start", () => {
    it("observer を起動し、次のフレームで render する", () => {
      const t = setup();
      let renders = 0;
      const runner = t.ScanRunner.create({ render: () => { renders++; } });
      runner.start();
      const beforeFrame = renders;
      t.flushFrame();
      assert.deepEqual({ beforeFrame, afterFrame: renders, observes: t.kinds().filter((k) => k === "observe").length }, { beforeFrame: 0, afterFrame: 1, observes: 2 });
    });

    it("observe の既定は document.body と { childList, subtree }", () => {
      const t = setup();
      t.ScanRunner.create({ render() {} }).start();
      const [, target, options] = t.log.find((e) => e[0] === "observe");
      // options は vm 内で作られるため、realm をまたぐ deepEqual を避けて JSON で比べる
      assert.deepEqual({ target, options: JSON.parse(JSON.stringify(options)) }, { target: t.body, options: { childList: true, subtree: true } });
    });

    it("body が無ければ documentElement を observe する", () => {
      const t = setup();
      t.document.body = null;
      t.ScanRunner.create({ render() {} }).start();
      const [kind, target, options] = t.log.find((e) => e[0] === "observe");
      assert.deepEqual({ kind, target, options: JSON.parse(JSON.stringify(options)) }, { kind: "observe", target: t.documentElement, options: { childList: true, subtree: true } });
    });

    it("observeTarget と observeOptions を指定できる", () => {
      const t = setup();
      const target = { name: "custom" };
      const options = { attributes: true };
      t.ScanRunner.create({ render() {}, observeTarget: () => target, observeOptions: options }).start();
      assert.deepEqual(t.log.find((e) => e[0] === "observe").slice(1), [target, options]);
    });

    it("observeTarget が null なら observe せず、render は行う", () => {
      const t = setup();
      let renders = 0;
      t.ScanRunner.create({ render: () => { renders++; }, observeTarget: () => null }).start();
      t.flushFrame();
      assert.deepEqual({ observes: t.kinds().filter((k) => k === "observe").length, renders }, { observes: 0, renders: 1 });
    });

    it("2 回呼んでも observer は 1 つで、フレームも 1 つ", () => {
      const t = setup();
      const runner = t.ScanRunner.create({ render() {} });
      runner.start();
      runner.start();
      assert.deepEqual({ observers: t.observers.length, frames: t.pendingFrames() }, { observers: 1, frames: 1 });
    });

    it("orphan 化していたら起動せず、cleanup を呼ぶ", () => {
      const t = setup();
      t.chrome.runtime.id = undefined;
      let cleanups = 0;
      const runner = t.ScanRunner.create({ render() {}, cleanup: () => { cleanups++; } });
      runner.start();
      assert.deepEqual({ observers: t.observers.length, cleanups, orphan: runner.isOrphan() }, { observers: 0, cleanups: 1, orphan: true });
    });
  });

  describe("render の実行", () => {
    it("observer を止めて render し、takeRecords のあとに再 observe する", () => {
      const t = setup();
      const runner = t.ScanRunner.create({ render: () => t.log.push(["render"]) });
      runner.start();
      t.log.length = 0;
      t.flushFrame();
      assert.deepEqual(t.kinds(), ["disconnect", "render", "takeRecords", "observe"]);
    });

    it("render が例外を投げても再 observe する", () => {
      const t = setup();
      const runner = t.ScanRunner.create({ render: () => { throw new Error("render failed"); } });
      runner.start();
      t.log.length = 0;
      assert.throws(() => t.flushFrame(), /render failed/);
      assert.deepEqual(t.kinds(), ["disconnect", "takeRecords", "observe"]);
    });

    it("同じフレーム内の複数の要求は 1 回の render にまとめる", () => {
      const t = setup();
      let renders = 0;
      const runner = t.ScanRunner.create({ render: () => { renders++; } });
      runner.start();
      runner.scheduleRender();
      t.observers[0].callback();
      t.flushFrame();
      assert.equal(renders, 1);
    });

    it("render のあとの要求は次のフレームで再び render する", () => {
      const t = setup();
      let renders = 0;
      const runner = t.ScanRunner.create({ render: () => { renders++; } });
      runner.start();
      t.flushFrame();
      runner.scheduleRender();
      t.flushFrame();
      assert.equal(renders, 2);
    });

    it("observer の通知からも render を要求できる", () => {
      const t = setup();
      let renders = 0;
      const runner = t.ScanRunner.create({ render: () => { renders++; } });
      runner.start();
      t.flushFrame();
      t.observers[0].callback();
      t.flushFrame();
      assert.equal(renders, 2);
    });

    it("start していなければ、フレームが来ても render しない", () => {
      const t = setup();
      let renders = 0;
      const runner = t.ScanRunner.create({ render: () => { renders++; } });
      runner.scheduleRender();
      t.flushFrame();
      assert.equal(renders, 0);
    });

    it("フレームの前に orphan 化したら render せず、cleanup を呼ぶ", () => {
      const t = setup();
      let renders = 0;
      let cleanups = 0;
      const runner = t.ScanRunner.create({ render: () => { renders++; }, cleanup: () => { cleanups++; } });
      runner.start();
      t.chrome.runtime.id = undefined;
      t.flushFrame();
      assert.deepEqual({ renders, cleanups, orphan: runner.isOrphan() }, { renders: 0, cleanups: 1, orphan: true });
    });
  });

  describe("stop", () => {
    it("observer と保留中のフレームを止め、cleanup を呼ぶ", () => {
      const t = setup();
      let renders = 0;
      let cleanups = 0;
      const runner = t.ScanRunner.create({ render: () => { renders++; }, cleanup: () => { cleanups++; } });
      runner.start();
      runner.stop();
      t.flushFrame();
      assert.deepEqual({ renders, cleanups, frames: t.pendingFrames(), disconnects: t.kinds().filter((k) => k === "disconnect").length }, { renders: 0, cleanups: 1, frames: 0, disconnects: 1 });
    });

    it("start していなければ何もしない", () => {
      const t = setup();
      let cleanups = 0;
      t.ScanRunner.create({ render() {}, cleanup: () => { cleanups++; } }).stop();
      assert.equal(cleanups, 0);
    });

    it("2 回呼んでも cleanup は 1 回", () => {
      const t = setup();
      let cleanups = 0;
      const runner = t.ScanRunner.create({ render() {}, cleanup: () => { cleanups++; } });
      runner.start();
      runner.stop();
      runner.stop();
      assert.equal(cleanups, 1);
    });

    it("cleanup が無くても止められる", () => {
      const t = setup();
      const runner = t.ScanRunner.create({ render() {} });
      runner.start();
      assert.doesNotThrow(() => runner.stop());
    });

    it("cleanup が例外を投げても握りつぶす", () => {
      const t = setup();
      const runner = t.ScanRunner.create({ render() {}, cleanup: () => { throw new Error("cleanup failed"); } });
      runner.start();
      assert.doesNotThrow(() => runner.stop());
    });

    it("stop のあとに start すると、新しい observer で再開する", () => {
      const t = setup();
      let renders = 0;
      const runner = t.ScanRunner.create({ render: () => { renders++; } });
      runner.start();
      runner.stop();
      runner.start();
      t.flushFrame();
      assert.deepEqual({ observers: t.observers.length, renders }, { observers: 2, renders: 1 });
    });
  });

  describe("orphan 検知", () => {
    it("chrome.runtime が無ければ orphan", () => {
      const t = setup();
      t.chrome.runtime = undefined;
      const runner = t.ScanRunner.create({ render() {} });
      runner.scheduleRender();
      assert.equal(runner.isOrphan(), true);
    });

    it("chrome.runtime.id を読むと例外になる状態も orphan", () => {
      const t = setup();
      Object.defineProperty(t.chrome.runtime, "id", { get() { throw new Error("Extension context invalidated"); } });
      const runner = t.ScanRunner.create({ render() {} });
      runner.scheduleRender();
      assert.equal(runner.isOrphan(), true);
    });

    it("正常なら orphan ではない", () => {
      const t = setup();
      const runner = t.ScanRunner.create({ render() {} });
      runner.start();
      assert.equal(runner.isOrphan(), false);
    });

    it("orphan 検知は取り消せず、cleanup も 1 回だけ", () => {
      const t = setup();
      let cleanups = 0;
      const runner = t.ScanRunner.create({ render() {}, cleanup: () => { cleanups++; } });
      t.chrome.runtime.id = undefined;
      runner.scheduleRender();
      t.chrome.runtime.id = "extension-id";
      runner.scheduleRender();
      assert.deepEqual({ orphan: runner.isOrphan(), cleanups, frames: t.pendingFrames() }, { orphan: true, cleanups: 1, frames: 0 });
    });

    it("orphan 検知で observer と保留中のフレームを止める", () => {
      const t = setup();
      const runner = t.ScanRunner.create({ render() {} });
      runner.start();
      t.chrome.runtime.id = undefined;
      t.flushFrame();
      assert.deepEqual({ disconnects: t.kinds().filter((k) => k === "disconnect").length, frames: t.pendingFrames() }, { disconnects: 1, frames: 0 });
    });

    it("cleanup が例外を投げても orphan 検知は完了する", () => {
      const t = setup();
      const runner = t.ScanRunner.create({ render() {}, cleanup: () => { throw new Error("cleanup failed"); } });
      t.chrome.runtime.id = undefined;
      assert.doesNotThrow(() => runner.scheduleRender());
    });
  });
});

describe("ScanRunner.safeMsg", () => {
  it("翻訳があればそれを返す", () => {
    const t = setup({ i18n: { getMessage: (key) => `msg:${key}` } });
    assert.equal(t.ScanRunner.safeMsg("hello", "fallback"), "msg:hello");
  });

  it("翻訳が空文字なら fallback", () => {
    const t = setup({ i18n: { getMessage: () => "" } });
    assert.equal(t.ScanRunner.safeMsg("hello", "fallback"), "fallback");
  });

  it("getMessage が例外を投げたら fallback", () => {
    const t = setup({ i18n: { getMessage: () => { throw new Error("Extension context invalidated"); } } });
    assert.equal(t.ScanRunner.safeMsg("hello", "fallback"), "fallback");
  });

  it("chrome.i18n が無くても fallback", () => {
    const t = setup();
    assert.equal(t.ScanRunner.safeMsg("hello", "fallback"), "fallback");
  });
});
