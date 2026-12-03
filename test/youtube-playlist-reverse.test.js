"use strict";
// 再生リスト逆順再生のページ側（MAIN world）アダプターの判定を、YouTube の移動イベントを模して検証する。
// 実機で確認した YouTube の挙動を前提にしている:
//   - 自動の次へ・次へ / 前へボタン・Shift+N/P は yt-playlist-manager が yt-navigate（watchEndpoint.index）を発火する
//   - 最後の動画の終了時は移動が起きず、最後の動画で次へを押すと ytd-watch-flexy がリスト外の動画へ移る
//   - playVideoAt で自分が起こした移動も yt-playlist-manager から届く
// アダプターは IIFE で何も公開しないため、純粋な判定（direction / reversedTarget）も
// yt-navigate / ended の入力と playVideoAt の結果を通して確かめる（公開面を広げて直接呼ばない）。
// 押し下げ判定: 全テストを「残す（直接呼べる純粋関数が無く押し下げ不可）」。direction（cccc 6）と
// reversedTarget（同 5）は IIFE 内の関数で、src から取り出せば純粋関数テストへ移せる（src 取り出し候補）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../src/content/youtube-playlist-reverse-main.js"), "utf8");
const CHANNEL = "__cpa_youtube_playlist_reverse_v1";
const ORIGIN = "https://www.youtube.com";
const LIST = "PLtest_list-01";
const SESSION = "11111111-2222-3333-4444-555555555555";
const OTHER_SESSION = "99999999-2222-3333-4444-555555555555";
const LOOP_ALL = "PLAYLIST_LOOP_STATE_ALL";
const LOOP_ONE = "PLAYLIST_LOOP_STATE_ONE";

/**
 * 時計駆動のハーネス。setTimeout / setInterval は仮想時間（clock.now）で予約し、advance(ms) で進めた分だけ発火する。
 * Date.now も同じ仮想時間を返す。
 */
const load = ({
  index = 5, length = 10, loop = "PLAYLIST_LOOP_STATE_NONE", shuffle = false, ad = false,
  hasPlayer = true, playerListId = LIST, playlist, videoId, cleanupThrows = false, throwOn, top = true, times = 1,
} = {}) => {
  const listeners = new Map();
  const timers = [];
  const posted = [];
  const clock = { now: 1_000_000 };
  const removed = [];
  const unclassed = [];
  let sequence = 0;
  let intervalsCreated = 0;
  class HTMLVideoElement {}
  const video = new HTMLVideoElement();
  const otherVideo = new HTMLVideoElement();
  const ids = Array.from({ length }, (_, i) => `video${String(i).padStart(6, "0")}`);
  const player = {
    index,
    played: [],
    classList: { contains: (name) => name === ad },
    // 実際の Node#contains は Node 以外を受け取ると TypeError を投げる。
    contains: (node) => {
      if (!(node instanceof HTMLVideoElement)) throw new TypeError("Node ではない");
      return node === video;
    },
    getPlaylistId: () => playerListId,
    getPlaylistIndex() { return this.index; },
    getPlaylist: () => (playlist === undefined ? ids : playlist),
    getVideoData() { return videoId === undefined ? { video_id: ids[this.index] } : videoId; },
    getPlayerState: () => 1,
    playVideoAt(target) { this.played.push(target); },
  };
  if (throwOn) player[throwOn] = () => { throw new Error("player API 失敗"); };
  const manager = { playlistLoopStateEntity_: { state: loop } };
  const uiElement = { remove() { removed.push(this); } };
  const panel = { classList: { remove(name) { unclassed.push(name); } } };
  const document = {
    getElementById: (id) => (id === "movie_player" && hasPlayer ? player : null),
    querySelector: (selector) => {
      if (selector === "yt-playlist-manager") return manager;
      if (selector.includes('aria-pressed="true"')) return shuffle ? {} : null;
      return null;
    },
    querySelectorAll: (selector) => {
      if (cleanupThrows) throw new Error("文書破棄中");
      return selector.includes("__cpa-ypr-reversed") ? [panel] : [uiElement];
    },
  };
  const window = {
    document,
    location: { origin: ORIGIN },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    postMessage: (data) => posted.push(JSON.parse(data)),
    HTMLVideoElement,
    JSON,
    Array,
    Number,
    setTimeout: (fn, delay = 0) => { timers.push({ id: ++sequence, fn, at: clock.now + delay }); return sequence; },
    clearTimeout: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
    setInterval: (fn, every) => { intervalsCreated++; timers.push({ id: ++sequence, fn, at: clock.now + every, every }); return sequence; },
    clearInterval: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
    Date: { now: () => clock.now },
  };
  window.window = window;
  window.top = top ? window : {};
  const context = vm.createContext(window);
  for (let i = 0; i < times; i++) vm.runInContext(SOURCE, context);
  // vm 内の `window` はグローバルプロキシなので、postMessage の送信元にはそれを渡す。
  const self = vm.runInContext("window", context);

  const emit = (type, event) => { for (const fn of listeners.get(type) ?? []) fn(event); };
  const dispatchNavigate = (event) => { emit("yt-navigate", event); return event.stopped; };
  const h = {
    player, video, otherVideo, clock, removed, unclassed, posted, listeners,
    get intervalsCreated() { return intervalsCreated; },
    get activeIntervals() { return timers.filter((t) => t.every).length; },
    /** isolated world からの状態通知（heartbeat を兼ねる） */
    state(listId = LIST, extra = {}) {
      emit("message", { source: self, origin: ORIGIN, data: JSON.stringify({ channel: CHANNEL, session: SESSION, type: "state", listId, ...extra }) });
    },
    message(event) { emit("message", { source: self, origin: ORIGIN, ...event }); },
    stop(session = SESSION) {
      h.message({ data: JSON.stringify({ channel: CHANNEL, session, type: "stop" }) });
    },
    /** yt-navigate を発火し、止められたかを返す */
    navigate(tagName, watchEndpoint) {
      return dispatchNavigate({
        target: { tagName },
        detail: { endpoint: { watchEndpoint } },
        stopped: false,
        stopImmediatePropagation() { this.stopped = true; },
        preventDefault() {},
      });
    },
    navigateRaw(detail) {
      return dispatchNavigate({
        target: { tagName: "YT-PLAYLIST-MANAGER" },
        detail,
        stopped: false,
        stopImmediatePropagation() { this.stopped = true; },
        preventDefault() {},
      });
    },
    ended(target = video) { emit("ended", { target }); },
    click(target) { emit("click", { target }); },
    keydown(event) { emit("keydown", event); },
    /** 仮想時間を ms 進め、期限が来たタイマーを予約順に発火する。advance(0) は期限の来ている移動だけを実行する。 */
    advance(ms) {
      const end = clock.now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        clock.now = Math.max(clock.now, due.at);
        if (due.every) due.at += due.every;
        else timers.splice(timers.indexOf(due), 1);
        due.fn();
      }
      clock.now = end;
    },
    flush() { h.advance(0); },
  };
  return h;
};

const manager = (index) => ({ playlistId: LIST, index });
const nextButton = { closest: (selector) => (selector === ".ytp-next-button" ? {} : null) };
/** 逆順の通知を済ませたハーネス */
const reversed = (options) => {
  const h = load(options);
  h.state();
  return h;
};
/** yt-navigate の結果（止めたか）と、flush 後に playVideoAt へ渡った index を返す。 */
const navigated = (h, tag, endpoint) => {
  const stopped = h.navigate(tag, endpoint);
  h.flush();
  return { stopped, played: [...h.player.played] };
};

describe("読込", () => {
  it("top frame で available を 1 回送る", () => {
    assert.deepEqual(load().posted, [{ channel: CHANNEL, type: "available" }]);
  });

  it("top frame 以外では何もしない", () => {
    const h = load({ top: false });
    assert.deepEqual([h.posted.length, h.listeners.size], [0, 0]);
  });

  it("2 回読み込んでも listener を重ねない", () => {
    assert.equal(load({ times: 2 }).listeners.get("yt-navigate").length, 1);
  });
});

describe("direction（移動の向きの判定）", () => {
  it("index +1 は順方向として止め、1 つ前へ移す", () => {
    assert.deepEqual(navigated(reversed({ index: 5 }), "YT-PLAYLIST-MANAGER", manager(6)), { stopped: true, played: [4] });
  });

  it("index -1 は逆方向として止め、1 つ後ろへ移す", () => {
    assert.deepEqual(navigated(reversed({ index: 5 }), "YT-PLAYLIST-MANAGER", manager(4)), { stopped: true, played: [6] });
  });

  it("最後 → 先頭の折り返しは順方向として止める", () => {
    assert.deepEqual(navigated(reversed({ index: 9, length: 10 }), "YT-PLAYLIST-MANAGER", manager(0)), { stopped: true, played: [8] });
  });

  it("先頭 → 最後の折り返しは逆方向として止める", () => {
    assert.deepEqual(navigated(reversed({ index: 0, length: 10 }), "YT-PLAYLIST-MANAGER", manager(9)), { stopped: true, played: [1] });
  });

  it("隣でない index（+2）は判定不能として通す", () => {
    assert.deepEqual(navigated(reversed({ index: 5 }), "YT-PLAYLIST-MANAGER", manager(7)), { stopped: false, played: [] });
  });

  it("現在と同じ index は判定不能として通す", () => {
    assert.deepEqual(navigated(reversed({ index: 5 }), "YT-PLAYLIST-MANAGER", manager(5)), { stopped: false, played: [] });
  });

  it("先頭から index 2 への移動は折り返しではないので通す", () => {
    assert.deepEqual(navigated(reversed({ index: 0 }), "YT-PLAYLIST-MANAGER", manager(2)), { stopped: false, played: [] });
  });
});

describe("reversedTarget（逆順での移動先）", () => {
  it("先頭で次へ（順方向）は止めるだけで移さない", () => {
    assert.deepEqual(navigated(reversed({ index: 0 }), "YT-PLAYLIST-MANAGER", manager(1)), { stopped: true, played: [] });
  });

  it("ループ ON の先頭で次へは最後へ折り返す", () => {
    assert.deepEqual(navigated(reversed({ index: 0, loop: LOOP_ALL }), "YT-PLAYLIST-MANAGER", manager(1)), { stopped: true, played: [9] });
  });

  it("最後で前へ（逆方向）は止めるだけで移さない", () => {
    assert.deepEqual(navigated(reversed({ index: 9 }), "YT-PLAYLIST-MANAGER", manager(8)), { stopped: true, played: [] });
  });

  it("ループ ON の最後で前へは先頭へ折り返す", () => {
    assert.deepEqual(navigated(reversed({ index: 9, loop: LOOP_ALL }), "YT-PLAYLIST-MANAGER", manager(8)), { stopped: true, played: [0] });
  });

  it("ループ ON の最後 → 先頭の折り返しは 1 つ前へ移す", () => {
    assert.deepEqual(navigated(reversed({ index: 9, loop: LOOP_ALL }), "YT-PLAYLIST-MANAGER", manager(0)), { stopped: true, played: [8] });
  });
});

describe("snapshot（現在位置の取得）", () => {
  const passesThrough = (options) => navigated(reversed(options), "YT-PLAYLIST-MANAGER", manager(6));

  it("プレーヤーが無ければ通す", () => {
    assert.deepEqual(passesThrough({ hasPlayer: false }), { stopped: false, played: [] });
  });

  it("プレーヤーが別の再生リストを再生中なら通す", () => {
    assert.deepEqual(passesThrough({ playerListId: "PLother" }), { stopped: false, played: [] });
  });

  it("現在位置が範囲外（長さと同じ）なら通す", () => {
    assert.deepEqual(navigated(reversed({ index: 10, length: 10 }), "YT-PLAYLIST-MANAGER", manager(9)), { stopped: false, played: [] });
  });

  it("現在位置が負なら通す", () => {
    assert.deepEqual(navigated(reversed({ index: -1 }), "YT-PLAYLIST-MANAGER", manager(0)), { stopped: false, played: [] });
  });

  it("現在位置が整数でなければ終了でも移さない", () => {
    const h = reversed({ index: 5.5, videoId: { video_id: "abc" } });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, []);
  });

  it("再生リストが配列でなければ通す", () => {
    assert.deepEqual(passesThrough({ playlist: null }), { stopped: false, played: [] });
  });

  it("player API が例外でも通す", () => {
    assert.deepEqual(passesThrough({ throwOn: "getPlaylistIndex" }), { stopped: false, played: [] });
  });

  it("現在位置が最後（長さ - 1）なら取得できて止める", () => {
    assert.deepEqual(navigated(reversed({ index: 9, length: 10 }), "YT-PLAYLIST-MANAGER", manager(8)), { stopped: true, played: [] });
  });
});

describe("onNavigate（yt-navigate の判定）", () => {
  it("逆順の通知が無ければ通す", () => {
    assert.equal(load().navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("detail の無いイベントは通す", () => {
    assert.equal(reversed().navigateRaw(undefined), false);
  });

  it("watchEndpoint が無いイベントは通す", () => {
    assert.equal(reversed().navigateRaw({ endpoint: {} }), false);
  });

  it("watchEndpoint が文字列のイベントは通す", () => {
    assert.equal(reversed().navigateRaw({ endpoint: { watchEndpoint: "x" } }), false);
  });

  it("別の再生リストへの移動は通す", () => {
    assert.equal(reversed().navigate("YT-PLAYLIST-MANAGER", { playlistId: "PLother", index: 6 }), false);
  });

  it("index が整数でない移動は通す", () => {
    assert.equal(reversed().navigate("YT-PLAYLIST-MANAGER", { playlistId: LIST, index: "6" }), false);
  });

  it("知らない要素からの移動は通す", () => {
    assert.equal(reversed().navigate("DIV", manager(6)), false);
  });

  it("再生リスト付きの ytd-watch-flexy の移動は通す", () => {
    const h = reversed({ index: 9 });
    h.click(nextButton);
    assert.equal(h.navigate("YTD-WATCH-FLEXY", { videoId: "x", playlistId: LIST }), false);
  });

  it("シャッフル中は横取りしない", () => {
    assert.deepEqual(navigated(reversed({ shuffle: true }), "YT-PLAYLIST-MANAGER", manager(6)), { stopped: false, played: [] });
  });

  it("1 曲ループ中は横取りしない", () => {
    assert.deepEqual(navigated(reversed({ loop: LOOP_ONE }), "YT-PLAYLIST-MANAGER", manager(6)), { stopped: false, played: [] });
  });

  it("一覧のクリックはそのまま通す", () => {
    assert.deepEqual(navigated(reversed(), "YTD-PLAYLIST-PANEL-VIDEO-RENDERER", manager(6)), { stopped: false, played: [] });
  });

  it("一覧で隣（+1）を選んだとき、続く再生リスト管理の同じ移動も通す", () => {
    const h = reversed({ index: 5 });
    h.navigate("YTD-PLAYLIST-PANEL-VIDEO-RENDERER", manager(6));
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("一覧で隣（-1）を選んだとき、続く再生リスト管理の同じ移動も通す", () => {
    const h = reversed({ index: 5 });
    h.navigate("YTD-PLAYLIST-PANEL-VIDEO-RENDERER", manager(4));
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(4)), false);
  });

  it("一覧で選んだ後の通過は 1 回だけ", () => {
    const h = reversed({ index: 5 });
    h.navigate("YTD-PLAYLIST-PANEL-VIDEO-RENDERER", manager(6));
    h.navigate("YT-PLAYLIST-MANAGER", manager(6));
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), true);
  });

  it("別の再生リストの一覧クリックは通過許可を作らない", () => {
    const h = reversed({ index: 5 });
    h.navigate("YTD-PLAYLIST-PANEL-VIDEO-RENDERER", { playlistId: "PLother", index: 6 });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), true);
  });

  it("index が整数でない一覧クリックは通過許可を作らない", () => {
    const h = reversed({ index: 5 });
    h.navigate("YTD-PLAYLIST-PANEL-VIDEO-RENDERER", { playlistId: LIST, index: "6" });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), true);
  });
});

describe("onNavigate（最後の動画で次へ → リスト外への移動）", () => {
  const outside = { videoId: "outside0000" };

  it("次へボタンを押した直後は 1 つ前への移動に置き換える", () => {
    const h = reversed({ index: 9, length: 10 });
    h.click(nextButton);
    assert.deepEqual(navigated(h, "YTD-WATCH-FLEXY", outside), { stopped: true, played: [8] });
  });

  it("Shift+N の直後（code KeyN）も置き換える", () => {
    const h = reversed({ index: 9 });
    h.keydown({ shiftKey: true, code: "KeyN", key: "x" });
    assert.equal(h.navigate("YTD-WATCH-FLEXY", outside), true);
  });

  it("Shift+N の直後（key N）も置き換える", () => {
    const h = reversed({ index: 9 });
    h.keydown({ shiftKey: true, code: "", key: "N" });
    assert.equal(h.navigate("YTD-WATCH-FLEXY", outside), true);
  });

  it("Shift+N の直後（key n）も置き換える", () => {
    const h = reversed({ index: 9 });
    h.keydown({ shiftKey: true, code: "", key: "n" });
    assert.equal(h.navigate("YTD-WATCH-FLEXY", outside), true);
  });

  it("Shift なしの N は次へと見なさない", () => {
    const h = reversed({ index: 9 });
    h.keydown({ shiftKey: false, code: "KeyN", key: "n" });
    assert.equal(h.navigate("YTD-WATCH-FLEXY", outside), false);
  });

  it("Shift+P は次へと見なさない", () => {
    const h = reversed({ index: 9 });
    h.keydown({ shiftKey: true, code: "KeyP", key: "P" });
    assert.equal(h.navigate("YTD-WATCH-FLEXY", outside), false);
  });

  it("次へボタン以外のクリックは次へと見なさない", () => {
    const h = reversed({ index: 9 });
    h.click({ closest: () => null });
    assert.equal(h.navigate("YTD-WATCH-FLEXY", outside), false);
  });

  it("target に closest が無いクリックは無視する", () => {
    const h = reversed({ index: 9 });
    h.click({});
    assert.equal(h.navigate("YTD-WATCH-FLEXY", outside), false);
  });

  it("次へを押して 1499 ms 後なら置き換える", () => {
    const h = reversed({ index: 9 });
    h.click(nextButton);
    h.advance(1499);
    h.state();
    assert.equal(h.navigate("YTD-WATCH-FLEXY", outside), true);
  });

  it("次へを押して 1500 ms 後は次へと見なさない", () => {
    const h = reversed({ index: 9 });
    h.click(nextButton);
    h.advance(1500);
    h.state();
    assert.equal(h.navigate("YTD-WATCH-FLEXY", outside), false);
  });

  it("次へを押していなくても、プレーヤーが終了状態（0）なら置き換える", () => {
    const h = reversed({ index: 9 });
    h.player.getPlayerState = () => 0;
    assert.equal(h.navigate("YTD-WATCH-FLEXY", outside), true);
  });

  it("次へを押していない最後の動画からの移動は通す", () => {
    assert.equal(reversed({ index: 9 }).navigate("YTD-WATCH-FLEXY", outside), false);
  });

  it("最後以外の位置からの移動は、次へを押していても通す", () => {
    const h = reversed({ index: 5 });
    h.click(nextButton);
    assert.equal(h.navigate("YTD-WATCH-FLEXY", outside), false);
  });
});

describe("onEnded（動画の終了）", () => {
  it("途中の動画の終了で 1 つ前へ移す", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, [4]);
  });

  it("終了の後に YouTube が起こす順方向の移動は止める", () => {
    const h = reversed({ index: 5 });
    h.ended();
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), true);
  });

  it("自分で起こした移動は 1 回だけ通す", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.flush();
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(4)), false);
  });

  it("自分で起こした移動の通過は 1 回だけ", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.flush();
    h.navigate("YT-PLAYLIST-MANAGER", manager(4));
    h.player.index = 4;
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(3)), true);
  });

  it("ended が重なっても移動は 1 回だけ", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.ended();
    h.flush();
    h.flush();
    assert.deepEqual(h.player.played, [4]);
  });

  it("最後の動画（逆順の開始位置）の終了で 1 つ前へ移す", () => {
    const h = reversed({ index: 9, length: 10 });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, [8]);
  });

  it("先頭（逆順の終わり）では移さない", () => {
    const h = reversed({ index: 0 });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, []);
  });

  it("先頭の終了で、残っていた通過許可を捨てる", () => {
    const h = reversed({ index: 0 });
    h.navigate("YTD-PLAYLIST-PANEL-VIDEO-RENDERER", manager(1));
    h.ended();
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(1)), true);
  });

  it("先頭の終了の後に YouTube が起こす順方向の移動は止める", () => {
    const h = reversed({ index: 0 });
    h.ended();
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(1)), true);
  });

  it("ループ ON の先頭の終了で最後へ折り返す", () => {
    const h = reversed({ index: 0, length: 10, loop: LOOP_ALL });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, [9]);
  });

  it("先頭の終了で止めた順方向の移動の抑止は 3000 ms で解く", () => {
    const h = reversed({ index: 0 });
    h.ended();
    assert.equal(h.navigate("YTD-WATCH-FLEXY", { videoId: "x" }), true);
    h.advance(3000);
    assert.equal(h.navigate("YTD-WATCH-FLEXY", { videoId: "x" }), false);
  });

  it("先頭の終了で止めた順方向の移動の抑止は 2999 ms では解けない", () => {
    const h = reversed({ index: 0 });
    h.ended();
    h.advance(2999);
    assert.equal(h.navigate("YTD-WATCH-FLEXY", { videoId: "x" }), true);
  });

  it("<video> 以外の ended は無視する", () => {
    const h = reversed({ index: 5 });
    h.ended({});
    h.flush();
    assert.deepEqual(h.player.played, []);
  });

  it("逆順の通知が無ければ無視する", () => {
    const h = load({ index: 5 });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, []);
  });

  it("プレーヤーの外の <video> の終了は無視する", () => {
    const h = reversed({ index: 5 });
    h.ended(h.otherVideo);
    h.flush();
    assert.deepEqual(h.player.played, []);
  });

  it("シャッフル中の終了は無視する", () => {
    const h = reversed({ index: 5, shuffle: true });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, []);
  });

  it("1 曲ループ中の終了は無視する", () => {
    const h = reversed({ index: 5, loop: LOOP_ONE });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, []);
  });

  it("広告（ad-showing）中の終了は無視する", () => {
    const h = reversed({ index: 5, ad: "ad-showing" });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, []);
  });

  it("広告（ad-interrupting）中の終了は無視する", () => {
    const h = reversed({ index: 5, ad: "ad-interrupting" });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, []);
  });

  it("動画 ID が取れなければ無視する", () => {
    const h = reversed({ index: 5, videoId: {} });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, []);
  });

  it("別の再生リストを再生中なら無視する", () => {
    const h = reversed({ index: 5, playerListId: "PLother" });
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, []);
  });
});

describe("go（移動の実行とラッチ）", () => {
  it("移動はイベント処理の後（遅延 0）に実行する", () => {
    const h = reversed({ index: 5 });
    h.ended();
    assert.deepEqual(h.player.played, []);
  });

  it("移動が起きなかったとき、3000 ms 後にラッチを解いて再度移せる", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.flush();
    h.advance(3000);
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, [4, 4]);
  });

  it("移動が起きなかったとき、3000 ms 後に通過許可も解く", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.flush();
    h.advance(3000);
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(4)), true);
  });

  it("移動が起きなかったとき、2999 ms ではラッチを解かない", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.flush();
    h.advance(2999);
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, [4]);
  });

  it("移動が起きたなら 3000 ms 後も通過許可を残す", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.flush();
    h.player.index = 4;
    h.advance(3000);
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(4)), false);
  });

  it("予約の後に通過許可が別の index へ変わっていたら移さない", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.navigate("YTD-PLAYLIST-PANEL-VIDEO-RENDERER", manager(8));
    h.flush();
    assert.deepEqual(h.player.played, []);
  });

  it("移動が起きた後は、3000 ms 経っても通過許可を消さない", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.flush();
    h.player.index = 4;
    h.advance(3000);
    h.player.index = 5;
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(4)), false);
  });

  it("一覧のクリックは終了で付けたラッチを解く", () => {
    const h = reversed({ index: 9 });
    h.ended();
    h.flush();
    h.navigate("YTD-PLAYLIST-PANEL-VIDEO-RENDERER", manager(3));
    assert.equal(h.navigate("YTD-WATCH-FLEXY", { videoId: "x" }), false);
  });

  it("別の動画へ移ったら古いラッチを解き、戻って終了すると再び移す", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.flush();
    h.player.index = 4;
    h.navigate("YT-PLAYLIST-MANAGER", manager(4));
    h.player.index = 5;
    h.ended();
    h.flush();
    assert.deepEqual(h.player.played, [4, 4]);
  });

  it("別の動画へ移った後は次へも入れ替える", () => {
    const h = reversed({ index: 5 });
    h.ended();
    h.flush();
    h.player.index = 4;
    h.navigate("YT-PLAYLIST-MANAGER", manager(4));
    h.player.index = 5;
    h.ended();
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), true);
  });
});

describe("onMessage（isolated world からの通知）", () => {
  const stateMessage = (h, fields) => h.message({ data: JSON.stringify({ channel: CHANNEL, session: SESSION, type: "state", ...fields }) });

  it("listId が null の通知は横取りを解除する", () => {
    const h = reversed();
    h.state(null);
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("不正な形の listId の通知は解除として扱う", () => {
    const h = reversed();
    h.state("bad id with spaces");
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("1 文字の listId は不正として扱う", () => {
    const h = load({ playerListId: "a" });
    h.state("a");
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", { playlistId: "a", index: 6 }), false);
  });

  it("2 文字の listId は受理する", () => {
    const h = load({ playerListId: "ab" });
    h.state("ab");
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", { playlistId: "ab", index: 6 }), true);
  });

  it("64 文字の listId は受理する", () => {
    const id = "a".repeat(64);
    const h = load({ playerListId: id });
    h.state(id);
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", { playlistId: id, index: 6 }), true);
  });

  it("65 文字の listId は不正として扱う", () => {
    const id = "a".repeat(65);
    const h = load({ playerListId: id });
    h.state(id);
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", { playlistId: id, index: 6 }), false);
  });

  it("文字列でない listId は解除として扱う", () => {
    const h = reversed();
    stateMessage(h, { listId: 5 });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("停止通知で横取りを止める", () => {
    const h = reversed();
    h.stop();
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("停止通知で残ったボタンを撤去する", () => {
    const h = reversed();
    h.stop();
    assert.equal(h.removed.length, 1);
  });

  it("停止通知で再生リスト欄のクラスを外す", () => {
    const h = reversed();
    h.stop();
    assert.deepEqual(h.unclassed, ["__cpa-ypr-reversed"]);
  });

  it("別セッションの停止通知は無視する", () => {
    const h = reversed();
    h.stop(OTHER_SESSION);
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), true);
  });

  it("状態を受け取る前の停止通知は何も撤去しない", () => {
    const h = load();
    h.stop();
    assert.equal(h.removed.length, 0);
  });

  it("別オリジンの通知は無視する", () => {
    const h = load();
    h.message({ origin: "https://evil.example", data: JSON.stringify({ channel: CHANNEL, session: SESSION, type: "state", listId: LIST }) });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("別チャンネルの通知は無視する", () => {
    const h = load();
    h.message({ data: JSON.stringify({ channel: "other", session: SESSION, type: "state", listId: LIST }) });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("不正なセッション ID の通知は無視する", () => {
    const h = load();
    h.message({ data: JSON.stringify({ channel: CHANNEL, session: "bad", type: "state", listId: LIST }) });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("35 文字のセッション ID の通知は無視する", () => {
    const h = load();
    h.message({ data: JSON.stringify({ channel: CHANNEL, session: SESSION.slice(1), type: "state", listId: LIST }) });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("37 文字のセッション ID の通知は無視する", () => {
    const h = load();
    h.message({ data: JSON.stringify({ channel: CHANNEL, session: `${SESSION}1`, type: "state", listId: LIST }) });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("文字列でないセッションの通知は無視する", () => {
    const h = load();
    h.message({ data: JSON.stringify({ channel: CHANNEL, session: 5, type: "state", listId: LIST }) });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("未知の type の通知は無視する", () => {
    const h = load();
    h.message({ data: JSON.stringify({ channel: CHANNEL, session: SESSION, type: "other", listId: LIST }) });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("JSON でない通知は無視する", () => {
    const h = load();
    h.message({ data: "not json" });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  const sizedState = (length) => {
    const base = JSON.stringify({ channel: CHANNEL, session: SESSION, type: "state", listId: LIST, pad: "" });
    const data = JSON.stringify({ channel: CHANNEL, session: SESSION, type: "state", listId: LIST, pad: "x".repeat(length - base.length) });
    assert.equal(data.length, length);
    return data;
  };

  it("512 文字ちょうどの通知は受理する", () => {
    const h = load();
    h.message({ data: sizedState(512) });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), true);
  });

  it("513 文字の通知は無視する", () => {
    const h = load();
    h.message({ data: sizedState(513) });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("文字列でない data の通知は無視する", () => {
    const h = load();
    h.message({ data: { channel: CHANNEL, session: SESSION, type: "state", listId: LIST } });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("送信元が window でない通知は無視する", () => {
    const h = load();
    h.message({ source: {}, data: JSON.stringify({ channel: CHANNEL, session: SESSION, type: "state", listId: LIST }) });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("同じセッション・同じ再生リストの heartbeat はラッチを保つ", () => {
    const h = reversed({ index: 9 });
    h.ended();
    h.state();
    assert.equal(h.navigate("YTD-WATCH-FLEXY", { videoId: "x" }), true);
  });

  it("セッションが変わるとラッチを解く", () => {
    const h = reversed({ index: 9 });
    h.ended();
    h.message({ data: JSON.stringify({ channel: CHANNEL, session: OTHER_SESSION, type: "state", listId: LIST }) });
    assert.equal(h.navigate("YTD-WATCH-FLEXY", { videoId: "x" }), false);
  });

  it("再生リストが変わるとラッチを解く", () => {
    const h = reversed({ index: 9 });
    h.ended();
    h.state(null);
    h.state();
    assert.equal(h.navigate("YTD-WATCH-FLEXY", { videoId: "x" }), false);
  });

  it("セッションが変わると通過許可も解く", () => {
    const h = reversed({ index: 5 });
    h.navigate("YTD-PLAYLIST-PANEL-VIDEO-RENDERER", manager(6));
    h.message({ data: JSON.stringify({ channel: CHANNEL, session: OTHER_SESSION, type: "state", listId: LIST }) });
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), true);
  });

  it("通知を何度受けても期限監視の interval は 1 つだけ", () => {
    const h = load();
    h.state();
    h.state();
    h.state();
    assert.equal(h.intervalsCreated, 1);
  });
});

describe("reversedListId（heartbeat の期限）", () => {
  it("通知から 7000 ms までは横取りする", () => {
    const h = reversed();
    h.clock.now += 7000;
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), true);
  });

  it("通知から 7001 ms で横取りを止める", () => {
    const h = reversed();
    h.clock.now += 7001;
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });

  it("途絶えたらボタンを撤去する", () => {
    const h = reversed();
    h.clock.now += 7001;
    h.navigate("YT-PLAYLIST-MANAGER", manager(6));
    assert.equal(h.removed.length, 1);
  });

  it("途絶えたら再生リスト欄のクラスを外す", () => {
    const h = reversed();
    h.clock.now += 7001;
    h.navigate("YT-PLAYLIST-MANAGER", manager(6));
    assert.deepEqual(h.unclassed, ["__cpa-ypr-reversed"]);
  });

  it("イベントが無くても 2 秒ごとの監視で途絶えを検知して撤去する", () => {
    const h = reversed();
    h.advance(8000);
    assert.equal(h.removed.length, 1);
  });

  it("監視は 6000 ms 時点ではまだ撤去しない", () => {
    const h = reversed();
    h.advance(6000);
    assert.equal(h.removed.length, 0);
  });

  it("途絶えた後は監視を止めて、これ以上撤去しない", () => {
    const h = reversed();
    h.advance(8000);
    h.advance(20000);
    assert.equal(h.removed.length, 1);
  });

  it("heartbeat を受け取り続けている間は撤去しない", () => {
    const h = reversed();
    for (let i = 0; i < 5; i++) {
      h.advance(2000);
      h.state();
    }
    assert.equal(h.removed.length, 0);
  });

  it("期限切れで期限監視の interval を止める", () => {
    const h = reversed();
    h.advance(8000);
    assert.equal(h.activeIntervals, 0);
  });

  it("期限切れの後に新しい通知を受ければ監視の interval を作り直す", () => {
    const h = reversed();
    h.advance(8000);
    h.state();
    assert.equal(h.activeIntervals, 1);
  });

  it("期限切れの後に新しい通知を受ければ再び横取りする", () => {
    const h = reversed();
    h.advance(8000);
    h.state();
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), true);
  });

  it("期限切れで撤去するとき、文書が壊れていても例外にしない", () => {
    const h = reversed({ cleanupThrows: true });
    h.clock.now += 7001;
    assert.equal(h.navigate("YT-PLAYLIST-MANAGER", manager(6)), false);
  });
});
