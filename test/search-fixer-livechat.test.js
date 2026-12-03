"use strict";
// search-fixer.js のライブチャット折りたたみのうち、live-chat-collapse.test.js が持たない分岐
// （close button 探索の欠けた経路・折りたたみ判定のガードと observer の付け替え・click 後の先制非表示の解除待ち・検索結果の observer）。
// 再試行の間隔・engagement panel・ボタンの押し方・mutation の契機は live-chat-collapse.test.js が持つので、ここでは重ねない。
// 押し下げ判定（全 describe 共通）: 残す。対象は search-fixer.js の IIFE 内関数で、タイマー・observer・フレームの状態遷移を
// 直接確かめる層が seam 経由の呼び出し（これより速い層はない）。重複の削除は無し（live-chat-collapse.test.js とは分岐が重ならない）。
// Cases 対応表: findLiveChatPanelCloseButton（frame なし・iframe なし・contentDocument null・textContent null・候補なし）、
// collapseLiveChatIfNeeded（処理済み・ページデータ待ち・OFF・watch 以外・結果待ち・押す・先制解除・observer 順序・例外）、
// handleLiveChatMutations（失効・空）、reAttachLiveChatObserver（なし・frame・document）、
// schedulePreHideRelease（予約・二重・OFF・watch 以外・frame 消失・collapsed・未完・29/30 フレーム・3 回目）、
// attachResultsObserver（監視・二重・失効・OFF・追加・空・属性・後ろの追加）。上記はすべて下の it 名と 1 対 1。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadSearchFixer, fakeNode, fakeDocument } = require("./_search-fixer-harness");

const SEAM = `{
  findLiveChatPanelCloseButton, collapseLiveChatIfNeeded, handleLiveChatMutations, reAttachLiveChatObserver,
  schedulePreHideRelease, attachResultsObserver,
  get active() { return active; }, set active(v) { active = v; },
  get features() { return features; }, set features(v) { features = v; },
  get orphanCleanupRan() { return orphanCleanupRan; },
  get liveChatObserver() { return liveChatObserver; }, set liveChatObserver(v) { liveChatObserver = v; },
  get liveChatObserverTarget() { return liveChatObserverTarget; },
  get liveChatCollapseHandled() { return liveChatCollapseHandled; }, set liveChatCollapseHandled(v) { liveChatCollapseHandled = v; },
  get liveChatNavigationPending() { return liveChatNavigationPending; }, set liveChatNavigationPending(v) { liveChatNavigationPending = v; },
  get liveChatCollapseInProgress() { return liveChatCollapseInProgress; }, set liveChatCollapseInProgress(v) { liveChatCollapseInProgress = v; },
  get liveChatClickAttempts() { return liveChatClickAttempts; }, set liveChatClickAttempts(v) { liveChatClickAttempts = v; },
  get liveChatCollapseRetryAttempt() { return liveChatCollapseRetryAttempt; }, set liveChatCollapseRetryAttempt(v) { liveChatCollapseRetryAttempt = v; },
  get liveChatCollapseRaf() { return liveChatCollapseRaf; },
  get preHideReleaseRaf() { return preHideReleaseRaf; },
  get observerAttached() { return observerAttached; },
  get scanScheduled() { return scanScheduled; }
}`;
const PRE_HIDE_CLASS = "__cpa-sfx-hide-live-chat-pre";

/** hideLiveChat を ON にした状態で読み込む。 */
const setup = ({ pathname = "/watch", document = fakeDocument() } = {}) => {
  const env = loadSearchFixer({ seam: SEAM, pathname, search: "?v=a", document });
  env.fns.active = true;
  env.fns.features = { hideLiveChat: true };
  return env;
};

/** 動画下に置く「パネルを閉じる」ボタン（押した回数を数える）。 */
const panelButton = (props = {}) => {
  const button = fakeNode({ text: "Close panel", disabled: false, ...props });
  button.clicks = 0;
  button.click = () => { button.clicks++; };
  return button;
};
const withButtons = (buttons, extra = {}) => fakeDocument({ findAll: [["button", buttons]], ...extra });
/** 実行待ちのタイマーのうち、取り消されていないもの。 */
const pending = (env, kind) => env.timers.filter((timer) => !timer.cancelled && (!kind || timer.kind === kind));

describe("findLiveChatPanelCloseButton", () => {
  it("ytd-live-chat-frame が無ければ動画下のボタンを返す", () => {
    const button = panelButton();
    assert.equal(setup({ document: withButtons([button]) }).fns.findLiveChatPanelCloseButton(), button);
  });

  it("frame に iframe が無ければ動画下のボタンへ進む", () => {
    const button = panelButton();
    const frame = fakeNode({ find: [["iframe.ytd-live-chat-frame", null]] });
    const document = withButtons([button], { find: [["ytd-live-chat-frame", frame]] });
    assert.equal(setup({ document }).fns.findLiveChatPanelCloseButton(), button);
  });

  it("iframe の contentDocument が null なら動画下のボタンへ進む", () => {
    const button = panelButton();
    const iframe = fakeNode({ contentDocument: null });
    const frame = fakeNode({ find: [["iframe.ytd-live-chat-frame", iframe]] });
    const document = withButtons([button], { find: [["ytd-live-chat-frame", frame]] });
    assert.equal(setup({ document }).fns.findLiveChatPanelCloseButton(), button);
  });

  it("textContent が null のボタンは文言なしとして飛ばす", () => {
    const blank = panelButton({ textContent: null });
    assert.equal(setup({ document: withButtons([blank]) }).fns.findLiveChatPanelCloseButton(), null);
  });

  it("どの経路にも候補が無ければ null を返す", () => {
    assert.equal(setup().fns.findLiveChatPanelCloseButton(), null);
  });
});

describe("collapseLiveChatIfNeeded", () => {
  /** 折りたたまれていない frame と、押せる「Close panel」ボタンを持つ文書。 */
  const chatPage = () => {
    const button = panelButton();
    const frame = fakeNode();
    const document = withButtons([button], { find: [["ytd-live-chat-frame", frame]] });
    return { button, frame, document };
  };

  describe("着手しない条件", () => {
    const guards = [
      ["今の動画で処理済み", (fns) => { fns.liveChatCollapseHandled = true; }],
      ["遷移後のページデータ待ち", (fns) => { fns.liveChatNavigationPending = true; }],
      ["機能が OFF", (fns) => { fns.features = { hideLiveChat: false }; }],
    ];
    for (const [name, arrange] of guards) {
      it(`${name}なら押さず、再試行の回数を 0 に戻す`, () => {
        const { button, document } = chatPage();
        const { fns } = setup({ document });
        fns.liveChatCollapseRetryAttempt = 2;
        arrange(fns);
        fns.collapseLiveChatIfNeeded();
        assert.deepEqual([button.clicks, fns.liveChatCollapseRetryAttempt], [0, 0]);
      });
    }

    it("watch ページ以外なら押さず、再試行の回数を 0 に戻す", () => {
      const { button, document } = chatPage();
      const { fns } = setup({ pathname: "/results", document });
      fns.liveChatCollapseRetryAttempt = 2;
      fns.collapseLiveChatIfNeeded();
      assert.deepEqual([button.clicks, fns.liveChatCollapseRetryAttempt], [0, 0]);
    });

    it("前回の click の結果待ちなら何も触らず、再試行の回数も保つ", () => {
      const { button, document } = chatPage();
      const { fns } = setup({ document });
      fns.liveChatCollapseInProgress = true;
      fns.liveChatCollapseRetryAttempt = 2;
      fns.collapseLiveChatIfNeeded();
      assert.deepEqual([button.clicks, fns.liveChatCollapseRetryAttempt], [0, 2]);
    });
  });

  describe("close button を押す", () => {
    it("observer が無ければそのまま押し、押した回数と結果待ちを記録して再試行を止める", () => {
      const { button, document } = chatPage();
      const { fns } = setup({ document });
      fns.liveChatCollapseRetryAttempt = 2;
      fns.collapseLiveChatIfNeeded();
      assert.deepEqual(
        [button.clicks, fns.liveChatClickAttempts, fns.liveChatCollapseInProgress, fns.liveChatCollapseRetryAttempt],
        [1, 1, true, 0],
      );
    });

    it("押した直後に、frame の collapsed を待つ先制非表示の解除を始める", () => {
      const { document } = chatPage();
      const env = setup({ document });
      env.fns.collapseLiveChatIfNeeded();
      const [release] = pending(env, "raf");
      assert.equal(env.fns.preHideReleaseRaf, env.timers.indexOf(release) + 1);
    });

    it("observer があれば、切り離し・click・取りこぼしの破棄・張り直し（切り離しと frame の再監視）の順で処理する", () => {
      const { button, frame, document } = chatPage();
      const { fns } = setup({ document });
      const log = [];
      button.click = () => log.push("click");
      fns.liveChatObserver = {
        disconnect: () => log.push("disconnect"),
        takeRecords: () => log.push("takeRecords"),
        observe: (target) => log.push(target === frame ? "observe:frame" : "observe:other"),
      };
      fns.collapseLiveChatIfNeeded();
      assert.deepEqual(log, ["disconnect", "click", "takeRecords", "disconnect", "observe:frame"]);
    });

    it("click が例外を投げても observer は張り直し、例外はそのまま伝える", () => {
      const { button, document } = chatPage();
      const { fns } = setup({ document });
      Object.defineProperty(button, "ownerDocument", { get() { throw new Error("detached"); } });
      const log = [];
      fns.liveChatObserver = { disconnect() {}, takeRecords: () => log.push("takeRecords"), observe: () => log.push("observe") };
      assert.throws(() => fns.collapseLiveChatIfNeeded(), /detached/);
      assert.deepEqual(log, ["takeRecords", "observe"]);
    });
  });
});

describe("handleLiveChatMutations", () => {
  it("拡張 context が失効していたら、全体の後始末を 1 回実行する", () => {
    const env = setup();
    env.chrome.runtime.id = undefined;
    env.fns.handleLiveChatMutations([{ type: "childList", addedNodes: [{}] }]);
    assert.equal(env.fns.orphanCleanupRan, true);
  });

  it("mutation が空なら予約しない", () => {
    const env = setup();
    env.fns.handleLiveChatMutations([]);
    assert.equal(env.fns.liveChatCollapseRaf, 0);
  });
});

describe("reAttachLiveChatObserver", () => {
  /** observe・disconnect の順序を記録する observer。 */
  const recorder = (log, frame) => ({
    disconnect: () => log.push("disconnect"),
    observe: (target) => log.push(target === frame ? "observe:frame" : "observe:document"),
  });

  it("observer が無ければ何もしない", () => {
    const { fns } = setup();
    fns.reAttachLiveChatObserver(true);
    assert.equal(fns.liveChatObserverTarget, null);
  });

  it("frame が現れたら、前の観察を切ってから frame を観察し、対象を記録する", () => {
    const frame = fakeNode();
    let current = null;
    const document = fakeDocument({ find: [["ytd-live-chat-frame", () => current]] });
    const { fns } = setup({ document });
    const log = [];
    fns.liveChatObserver = recorder(log, frame);
    fns.reAttachLiveChatObserver();
    current = frame;
    fns.reAttachLiveChatObserver();
    assert.deepEqual([log, fns.liveChatObserverTarget === frame], [["disconnect", "observe:document", "disconnect", "observe:frame"], true]);
  });

  it("frame が無ければ document を観察し、対象に記録する", () => {
    const document = fakeDocument();
    const { fns } = setup({ document });
    fns.liveChatObserver = recorder([], null);
    fns.reAttachLiveChatObserver();
    assert.equal(fns.liveChatObserverTarget, document);
  });
});

describe("schedulePreHideRelease", () => {
  /** 先制非表示クラスを付けた文書。frame は `state.frame` で差し替える。 */
  const preHiddenPage = (options = {}) => {
    const state = { frame: fakeNode() };
    const document = fakeDocument({ find: [["ytd-live-chat-frame", () => state.frame]] });
    document.documentElement.classList.add(PRE_HIDE_CLASS);
    const env = setup({ document, ...options });
    env.fns.liveChatCollapseInProgress = true;
    return { env, state, document };
  };
  const hidden = (document) => document.documentElement.classList.contains(PRE_HIDE_CLASS);

  describe("予約", () => {
    it("次のフレームで確認するよう 1 回だけ予約する", () => {
      const { env } = preHiddenPage();
      env.fns.schedulePreHideRelease();
      assert.deepEqual([pending(env, "raf").length, env.fns.preHideReleaseRaf !== 0], [1, true]);
    });

    it("二重に呼んでも、前の予約を取り消して 1 つだけ残す", () => {
      const { env } = preHiddenPage();
      env.fns.schedulePreHideRelease();
      env.fns.schedulePreHideRelease();
      assert.deepEqual([env.timers[0].cancelled, pending(env, "raf").length], [true, 1]);
    });
  });

  describe("確認のフレーム", () => {
    it("機能が OFF なら何も変えず、次のフレームも予約しない", () => {
      const { env, document } = preHiddenPage();
      env.fns.schedulePreHideRelease();
      env.fns.active = false;
      env.flushTimers();
      assert.deepEqual([env.fns.liveChatCollapseInProgress, hidden(document), pending(env).length], [true, true, 0]);
    });

    it("watch ページでなければ何も変えず、次のフレームも予約しない", () => {
      const { env, document } = preHiddenPage({ pathname: "/results" });
      env.fns.schedulePreHideRelease();
      env.flushTimers();
      assert.deepEqual([env.fns.liveChatCollapseInProgress, hidden(document), pending(env).length], [true, true, 0]);
    });

    it("frame が消えていたら、結果待ちを終えて先制非表示を剥がす", () => {
      const { env, state, document } = preHiddenPage();
      state.frame = null;
      env.fns.schedulePreHideRelease();
      env.flushTimers();
      assert.deepEqual([env.fns.liveChatCollapseInProgress, hidden(document), env.fns.liveChatCollapseHandled], [false, false, false]);
    });

    it("frame に collapsed が付いたら、完了にして先制非表示を剥がす", () => {
      const { env, state, document } = preHiddenPage();
      state.frame = fakeNode({ attrs: { collapsed: "" } });
      env.fns.schedulePreHideRelease();
      env.flushTimers();
      assert.deepEqual(
        [env.fns.liveChatCollapseInProgress, env.fns.liveChatCollapseHandled, env.window.__cpaLiveChatCollapseHandled, hidden(document)],
        [false, true, true, false],
      );
    });

    it("collapsed がまだなら、先制非表示を保ったまま次のフレームを予約する", () => {
      const { env, document } = preHiddenPage();
      env.fns.schedulePreHideRelease();
      env.flushTimers();
      assert.deepEqual([env.fns.liveChatCollapseInProgress, hidden(document), pending(env, "raf").length], [true, true, 1]);
    });
  });

  describe("待ちの打ち切り", () => {
    /** collapsed が付かないまま `frames` 回のフレームを進める。 */
    const waitFrames = (env, frames) => {
      env.fns.schedulePreHideRelease();
      for (let frame = 0; frame < frames; frame++) env.flushTimers();
    };

    it("29 フレーム目までは待ち続ける", () => {
      const { env, document } = preHiddenPage();
      waitFrames(env, 29);
      assert.deepEqual([env.fns.liveChatCollapseInProgress, hidden(document), pending(env, "raf").length], [true, true, 1]);
    });

    it("30 フレーム目で打ち切り、先制非表示を剥がして 50 ms 後の再試行を予約する", () => {
      const { env, document } = preHiddenPage();
      env.fns.liveChatClickAttempts = 2;
      waitFrames(env, 30);
      assert.deepEqual(
        [env.fns.liveChatCollapseInProgress, hidden(document), env.fns.liveChatCollapseHandled, pending(env).map((timer) => [timer.kind, timer.ms])],
        [false, false, false, [["timeout", 50]]],
      );
    });

    it("click が 3 回目に達していたら再試行せず、手動操作に委ねて完了にする", () => {
      const { env, document } = preHiddenPage();
      env.fns.liveChatClickAttempts = 3;
      waitFrames(env, 30);
      assert.deepEqual(
        [env.fns.liveChatCollapseHandled, env.window.__cpaLiveChatCollapseHandled, hidden(document), pending(env).length],
        [true, true, false, 0],
      );
    });
  });
});

describe("attachResultsObserver", () => {
  const added = { type: "childList", addedNodes: [{}] };
  /** observer を付けて、その callback を返す。 */
  const attached = (env) => {
    env.fns.attachResultsObserver();
    return env.observers.at(-1);
  };

  it("document の childList を subtree ごと監視し、付いた状態を記録する", () => {
    const document = fakeDocument();
    const env = setup({ pathname: "/results", document });
    const observer = attached(env);
    assert.deepEqual(
      [observer.targets, env.fns.observerAttached],
      [[{ target: document, options: { childList: true, subtree: true } }], true],
    );
  });

  it("付いている間に呼んでも observer を増やさない", () => {
    const env = setup({ pathname: "/results" });
    attached(env);
    const count = env.observers.length;
    env.fns.attachResultsObserver();
    assert.equal(env.observers.length, count);
  });

  describe("mutation の通知", () => {
    it("拡張 context が失効していたら、全体の後始末を実行して再走査は予約しない", () => {
      const env = setup({ pathname: "/results" });
      const observer = attached(env);
      env.chrome.runtime.id = undefined;
      observer.callback([added]);
      assert.deepEqual([env.fns.orphanCleanupRan, env.fns.scanScheduled], [true, false]);
    });

    it("マスターが OFF なら再走査を予約しない", () => {
      const env = setup({ pathname: "/results" });
      const observer = attached(env);
      env.fns.active = false;
      observer.callback([added]);
      assert.equal(env.fns.scanScheduled, false);
    });

    it("子要素の追加があれば再走査を予約する", () => {
      const env = setup({ pathname: "/results" });
      attached(env).callback([added]);
      assert.equal(env.fns.scanScheduled, true);
    });

    it("追加された要素が無い childList では予約しない", () => {
      const env = setup({ pathname: "/results" });
      attached(env).callback([{ type: "childList", addedNodes: [] }]);
      assert.equal(env.fns.scanScheduled, false);
    });

    it("属性の変化だけでは予約しない", () => {
      const env = setup({ pathname: "/results" });
      attached(env).callback([{ type: "attributes", addedNodes: [{}] }]);
      assert.equal(env.fns.scanScheduled, false);
    });

    it("関係のない mutation の後ろに追加があれば予約する", () => {
      const env = setup({ pathname: "/results" });
      attached(env).callback([{ type: "attributes", addedNodes: [] }, added]);
      assert.equal(env.fns.scanScheduled, true);
    });
  });
});
