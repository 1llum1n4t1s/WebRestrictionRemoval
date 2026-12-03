"use strict";
// 再生リスト逆順再生の isolated world 側（youtube-playlist-reverse.js）を、本番ソースをそのまま実行して検証する。
// 設定の通知（CleanerCore.subscribeStored の onStored）・MutationObserver・yt-navigate-finish・ボタンのクリック・
// postMessage・タイマーを手で駆動し、DOM（切り替えボタン・「逆順で再生」・再生リスト欄のクラス）、
// sessionStorage、MAIN 側へ送るメッセージを結果として確かめる。
// MAIN world 側（youtube-playlist-reverse-main.js）は youtube-playlist-reverse.test.js が担当する。
// 実際のスクロール・レイアウトは確かめない（ブラウザのテストを持たないため）。スクロールは座標を差し替えた計算だけを確かめる。
// 押し下げ判定: 全テストを「残す」。対象は IIFE 内の関数で純粋関数として呼べず（lastItemLink・revealSelected の計算は
// src 取り出し候補）、DOM・sessionStorage・postMessage への効果は UI の層でしか確かめられない。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { SearchFixer, StorageKeys, Actions } = require("./_load-actions");
const { FakeElement, createDocument, createObserverClass } = require("./_fake-dom");

const SOURCE = fs.readFileSync(path.join(__dirname, "../src/content/youtube-playlist-reverse.js"), "utf8");
const CHANNEL = "__cpa_youtube_playlist_reverse_v1";
const SESSION_KEY = "__cpa_yt_playlist_reverse";
const ORIGIN = "https://www.youtube.com";
const LIST = "PLabcdef";

// 偽 DOM が解釈しないセレクタ（属性の部分一致・:not）だけを、ここで置き換えて解釈する。
const translate = (selector) => {
  if (selector === 'a[href*="/watch"]') return { base: "a", keep: (el) => (el.getAttribute("href") || "").includes("/watch") };
  if (selector === 'ytd-browse[page-subtype="playlist"]:not([hidden])') {
    return { base: 'ytd-browse[page-subtype="playlist"]', keep: (el) => !el.hasAttribute("hidden") };
  }
  return { base: selector, keep: () => true };
};
const queryAll = (root, selector) => {
  const { base, keep } = translate(selector);
  return FakeElement.prototype.querySelectorAll.call(root, base).filter(keep);
};

class Element extends FakeElement {
  constructor(tag) { super(tag); this.clicks = 0; this.scrollTop = 0; this.scrollHeight = 0; this.clientHeight = 0; }
  get href() { return this.getAttribute("href") ?? ""; }
  querySelectorAll(selector) { return queryAll(this, selector); }
  after(node) {
    const siblings = this.parentElement.children;
    this.parentElement.insertBefore(node, siblings[siblings.indexOf(this) + 1] ?? null);
  }
  click() { this.clicks++; }
}

const createHarness = ({ pathname = "/watch", search = `?v=vid1&list=${LIST}`, runtimeId = "test", top = true,
  alreadyRunning = false, stored = undefined, storageThrows = false, messages = {}, observeThrows = false } = {}) => {
  const doc = createDocument();
  const store = new Map(stored === undefined ? [] : [[SESSION_KEY, stored]]);
  const posted = [];
  const windowListeners = [];
  const docListeners = [];
  const observers = [];
  const intervals = new Map();
  const frames = [];
  const clock = { now: 1_000_000 };
  let nextId = 0;
  const h = { doc, store, posted, windowListeners, docListeners, observers, intervals, frames, clock, subscribed: 0 };

  doc.createElement = (tag) => new Element(tag);
  doc.createElementNS = (_ns, tag) => new Element(tag);
  doc.querySelectorAll = (selector) => queryAll(doc.documentElement, selector);
  doc.querySelector = (selector) => queryAll(doc.documentElement, selector)[0] ?? null;
  doc.addEventListener = (type, fn, capture) => { docListeners.push({ type, fn, capture }); };
  doc.removeEventListener = (type, fn) => {
    const i = docListeners.findIndex((l) => l.type === type && l.fn === fn);
    if (i >= 0) docListeners.splice(i, 1);
  };

  const window = {
    __cpaPlaylistReverseRunning: alreadyRunning,
    sessionStorage: {
      getItem: (key) => { if (storageThrows) throw new Error("denied"); return store.has(key) ? store.get(key) : null; },
      setItem: (key, value) => { if (storageThrows) throw new Error("denied"); store.set(key, value); },
    },
    postMessage: (data, origin) => { posted.push({ message: JSON.parse(data), origin }); },
    addEventListener: (type, fn) => { windowListeners.push({ type, fn }); },
    removeEventListener: (type, fn) => {
      const i = windowListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) windowListeners.splice(i, 1);
    },
  };
  window.top = top ? window : {};
  const location = { pathname, search, origin: ORIGIN };
  const chrome = { runtime: { id: runtimeId }, i18n: { getMessage: (key) => messages[key] ?? "" } };
  const context = vm.createContext({
    window, document: doc, location, chrome, URL, URLSearchParams,
    crypto: { randomUUID: () => "session-1" },
    Date: { now: () => clock.now },
    SearchFixer, StorageKeys, Actions,
    CleanerCore: { subscribeStored: (options) => { h.subscribed++; h.options = options; } },
    MutationObserver: class extends createObserverClass(observers) {
      observe(...args) {
        if (observeThrows) throw new Error("文書破棄中");
        super.observe(...args);
      }
    },
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
    setInterval: (fn, delay) => { intervals.set(++nextId, { fn, delay }); return nextId; },
    clearInterval: (id) => { intervals.delete(id); },
  });
  vm.runInContext(SOURCE, context);
  h.window = window;
  h.location = location;
  h.chrome = chrome;
  h.stored = () => (store.has(SESSION_KEY) ? JSON.parse(store.get(SESSION_KEY)) : null);
  h.setOn = (on, features = { playlistReverse: true }) => h.options.onStored({
    [StorageKeys.SEARCH_FIXER_ENABLED]: on, [StorageKeys.SEARCH_FIXER_FEATURES]: features });
  h.activate = () => h.setOn(true);
  h.messages = () => posted.map((p) => p.message);
  h.states = () => h.messages().filter((m) => m.type === "state").map((m) => m.listId);
  h.flushFrames = () => { while (frames.length) frames.shift()(); };
  h.mutate = () => { for (const o of observers.filter((x) => x.connected)) o.callback([]); };
  h.finishNavigate = () => { for (const l of docListeners.filter((x) => x.type === "yt-navigate-finish")) l.fn(); };
  h.heartbeat = () => { for (const t of [...intervals.values()]) t.fn(); };
  h.receive = (data, { source = window, origin = ORIGIN } = {}) => {
    for (const l of windowListeners.filter((x) => x.type === "message")) {
      l.fn({ source, origin, data: typeof data === "string" ? data : JSON.stringify(data) });
    }
  };
  h.pagehide = (persisted) => { for (const l of windowListeners.filter((x) => x.type === "pagehide")) l.fn({ persisted }); };
  return h;
};

const make = (h, tag, attrs = {}, children = []) => {
  const node = h.doc.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
};

/** 動画ページの再生リスト欄。menu の中の #top-level-buttons-computed が優先される。 */
const buildPanel = (h, { computed = true, menu = true, selected = true } = {}) => {
  const buttons = make(h, "div", { id: "top-level-buttons-computed" });
  const menuEl = make(h, "div", { id: "playlist-action-menu" }, computed ? [buttons] : []);
  const selectedEl = make(h, "ytd-playlist-panel-video-renderer", selected ? { selected: "" } : {});
  const items = make(h, "div", { id: "items" }, [selectedEl]);
  const scroller = make(h, "div", {}, [items]);
  scroller.scrollHeight = 1000;
  scroller.clientHeight = 300;
  scroller.scrollTop = 500;
  const panel = make(h, "ytd-playlist-panel-renderer", {}, [...(menu ? [menuEl] : []), scroller]);
  h.doc.body.append(panel);
  return { panel, buttons, menuEl, selectedEl, scroller };
};
const toggleOf = (panel) => panel.querySelector(".__cpa-ypr-toggle");
const click = (button) => {
  const log = [];
  button.dispatch("click", { preventDefault: () => log.push("preventDefault"), stopPropagation: () => log.push("stopPropagation") });
  return log;
};

describe("読込", () => {
  it("設定の購読を、master と features のキーと適用アクションで登録する", () => {
    const h = createHarness();
    assert.deepEqual([h.subscribed, [...h.options.keys], h.options.applyAction],
      [1, [StorageKeys.SEARCH_FIXER_ENABLED, StorageKeys.SEARCH_FIXER_FEATURES], Actions.APPLY_SEARCH_FIXER_CS]);
  });

  it("二重に読み込まれたら何もしない", () => {
    assert.equal(createHarness({ alreadyRunning: true }).subscribed, 0);
  });

  it("文書の監視を始められなくても、有効化を最後まで進める", () => {
    const h = createHarness({ observeThrows: true });
    h.activate();
    assert.deepEqual([h.docListeners.length, h.intervals.size], [1, 1]);
  });

  it("再び ON にしたとき、保存済みの逆順リストを読み直す", () => {
    const h = createHarness({ stored: JSON.stringify([LIST]) });
    h.activate();
    h.setOn(false);
    h.store.set(SESSION_KEY, JSON.stringify([]));
    h.setOn(true);
    assert.deepEqual(h.states(), [LIST, null]);
  });

  it("top frame 以外では何もしない", () => {
    assert.equal(createHarness({ top: false }).subscribed, 0);
  });

  it("拡張 context が失効していたら何もしない", () => {
    assert.equal(createHarness({ runtimeId: null }).subscribed, 0);
  });

  it("pagehide（bfcache 凍結）では状態を残し、実際の破棄だけ解放する", () => {
    const h = createHarness();
    h.activate();
    h.pagehide(true);
    assert.equal(h.observers[0].connected, true);
    h.pagehide(false);
    assert.equal(h.observers[0].connected, false);
  });
});

describe("activate / deactivate（有効化の条件）", () => {
  it("master と playlistReverse が ON なら有効にする", () => {
    const h = createHarness();
    h.activate();
    assert.equal(h.observers.length, 1);
  });

  it("master が true 以外なら有効にしない", () => {
    const h = createHarness();
    h.setOn(1);
    assert.equal(h.observers.length, 0);
  });

  it("playlistReverse が OFF（既定）なら有効にしない", () => {
    const h = createHarness();
    h.setOn(true, {});
    assert.equal(h.observers.length, 0);
  });

  it("有効化済みの再通知で二重に監視しない", () => {
    const h = createHarness();
    h.activate();
    h.activate();
    assert.deepEqual([h.observers.length, h.windowListeners.filter((l) => l.type === "message").length, h.intervals.size], [1, 1, 1]);
  });

  it("文書全体の childList を監視する", () => {
    const h = createHarness();
    h.activate();
    assert.deepEqual([h.observers[0].targets[0].target === h.doc.documentElement, { ...h.observers[0].targets[0].options }],
      [true, { childList: true, subtree: true }]);
  });

  it("遷移完了（yt-navigate-finish）を捕捉段階で購読する", () => {
    const h = createHarness();
    h.activate();
    assert.deepEqual(h.docListeners.map((l) => [l.type, l.capture]), [["yt-navigate-finish", true]]);
  });

  it("message を購読し、2 秒間隔の heartbeat を登録する", () => {
    const h = createHarness();
    h.activate();
    assert.deepEqual([h.windowListeners.map((l) => l.type), [...h.intervals.values()].map((t) => t.delay)],
      [["pagehide", "message"], [2000]]);
  });

  it("有効化の直後に描画する", () => {
    const h = createHarness();
    const { panel, buttons } = buildPanel(h);
    h.activate();
    assert.equal(toggleOf(panel).parentElement, buttons);
  });

  it("OFF にすると監視・購読・heartbeat を止めて stop を通知する", () => {
    const h = createHarness();
    h.activate();
    h.setOn(false);
    assert.deepEqual([h.observers[0].connected, h.docListeners.length, h.windowListeners.some((l) => l.type === "message"), h.intervals.size,
      h.messages().at(-1)], [false, 0, false, 0, { channel: CHANNEL, session: "session-1", type: "stop" }]);
  });

  it("OFF にするとボタン・「逆順で再生」・欄のクラスを撤去する", () => {
    const h = createHarness();
    const { panel } = buildPanel(h);
    h.activate();
    click(toggleOf(panel));
    assert.equal(panel.classList.contains("__cpa-ypr-reversed"), true);
    h.setOn(false);
    assert.deepEqual([toggleOf(panel), panel.classList.contains("__cpa-ypr-reversed")], [null, false]);
  });

  it("有効でない状態の OFF 通知でもボタンを撤去し、stop は送らない", () => {
    const h = createHarness();
    const { panel } = buildPanel(h);
    panel.append(make(h, "button", { class: "__cpa-ypr-toggle" }));
    h.setOn(false);
    assert.deepEqual([toggleOf(panel), h.messages()], [null, []]);
  });

  it("再び ON にしたとき、前回の通知状態を覚えておらず状態を送り直す", () => {
    const h = createHarness();
    const { panel } = buildPanel(h);
    h.activate();
    click(toggleOf(panel));
    h.setOn(false);
    h.setOn(true);
    assert.deepEqual(h.states(), [null, LIST, LIST]);
  });
});

describe("loadLists / setReversed（逆順にした再生リストの保存）", () => {
  it("有効化のたびに sessionStorage から読み直す", () => {
    const h = createHarness({ stored: JSON.stringify([LIST]) });
    h.activate();
    assert.deepEqual(h.states(), [LIST]);
  });

  it("文字列でない・形式に合わない ID は読み捨てる", () => {
    const h = createHarness({ stored: JSON.stringify([LIST, 5, null, "a", "x".repeat(65), "bad id", "ok_ID-1"]) });
    const { panel } = buildPanel(h);
    h.activate();
    click(toggleOf(panel));
    assert.deepEqual(h.stored(), ["ok_ID-1"]);
  });

  it("配列でない保存値は空として扱う", () => {
    const h = createHarness({ stored: JSON.stringify({ a: 1 }) });
    h.activate();
    assert.deepEqual(h.states(), [null]);
  });

  it("壊れた JSON は空として扱う", () => {
    const h = createHarness({ stored: "{not json" });
    h.activate();
    assert.deepEqual(h.states(), [null]);
  });

  it("sessionStorage が使えなくても、このページの中では保持して動く", () => {
    const h = createHarness({ storageThrows: true });
    const { panel } = buildPanel(h);
    h.activate();
    click(toggleOf(panel));
    assert.equal(panel.classList.contains("__cpa-ypr-reversed"), true);
  });

  it("保存は 50 件までで、古いものから捨てる", () => {
    const ids = Array.from({ length: 50 }, (_, i) => `PL${String(i).padStart(4, "0")}`);
    const h = createHarness({ stored: JSON.stringify(ids), search: "?v=vid1&list=PLnew001" });
    const { panel } = buildPanel(h);
    h.activate();
    click(toggleOf(panel));
    const saved = h.stored();
    assert.deepEqual([saved.length, saved[0], saved.at(-1)], [50, "PL0001", "PLnew001"]);
  });

  it("読み込み時にも 50 件までに切り詰め、新しい側を残す", () => {
    const ids = Array.from({ length: 60 }, (_, i) => `PL${String(i).padStart(4, "0")}`);
    const kept = createHarness({ stored: JSON.stringify(ids), search: "?v=vid1&list=PL0010" });
    const dropped = createHarness({ stored: JSON.stringify(ids), search: "?v=vid1&list=PL0009" });
    kept.activate();
    dropped.activate();
    assert.deepEqual([kept.states(), dropped.states()], [["PL0010"], [null]]);
  });

  it("同じ ID を逆順にし直しても重複せず、末尾（最新）へ移す", () => {
    const h = createHarness({ stored: JSON.stringify([LIST, "PLother1"]) });
    const { panel } = buildPanel(h);
    h.activate();
    click(toggleOf(panel));
    click(toggleOf(panel));
    assert.deepEqual(h.stored(), ["PLother1", LIST]);
  });
});

describe("renderPanels（再生リスト欄の切り替えボタン）", () => {
  it("#top-level-buttons-computed があればその中に置く", () => {
    const h = createHarness();
    const { panel, buttons } = buildPanel(h);
    h.activate();
    assert.equal(toggleOf(panel).parentElement, buttons);
  });

  it("無ければ #playlist-action-menu の中に置く", () => {
    const h = createHarness();
    const { panel, menuEl } = buildPanel(h, { computed: false });
    h.activate();
    assert.equal(toggleOf(panel).parentElement, menuEl);
  });

  it("置き場所の外にある古いボタンは取り除き、置き場所に 1 つだけ置く", () => {
    const h = createHarness();
    const { panel, buttons } = buildPanel(h);
    panel.append(make(h, "button", { class: "__cpa-ypr-toggle" }));
    h.activate();
    assert.deepEqual([panel.querySelectorAll(".__cpa-ypr-toggle").length, toggleOf(panel).parentElement === buttons], [1, true]);
  });

  it("アイコンは矢印の形で、支援技術から隠し、フォーカスを受けない", () => {
    const h = createHarness();
    const { panel } = buildPanel(h);
    h.activate();
    const svg = toggleOf(panel).children[0];
    assert.deepEqual([svg.getAttribute("viewBox"), svg.getAttribute("aria-hidden"), svg.getAttribute("focusable"), svg.children[0].getAttribute("d")],
      ["0 0 24 24", "true", "false", "M7 3 3 7h3v10h2V7h3L7 3Zm10 18 4-4h-3V7h-2v10h-3l4 4Z"]);
  });

  it("置き場所が無い欄には置かない", () => {
    const h = createHarness();
    const { panel } = buildPanel(h, { menu: false });
    h.activate();
    assert.equal(toggleOf(panel), null);
  });

  it("再生リストを含まない URL では置かない", () => {
    const h = createHarness({ search: "?v=vid1" });
    const { panel } = buildPanel(h);
    h.activate();
    assert.equal(toggleOf(panel), null);
  });

  it("ミックス（RD〜）には置かない", () => {
    const h = createHarness({ search: "?v=vid1&list=RDabc123" });
    const { panel } = buildPanel(h);
    h.activate();
    assert.equal(toggleOf(panel), null);
  });

  it("形式に合わない list には置かない", () => {
    const h = createHarness({ search: "?v=vid1&list=a" });
    const { panel } = buildPanel(h);
    h.activate();
    assert.equal(toggleOf(panel), null);
  });

  it("watch 以外のページでは置かない", () => {
    const h = createHarness({ pathname: "/playlist" });
    const { panel } = buildPanel(h);
    h.activate();
    assert.equal(toggleOf(panel), null);
  });

  it("欄ごとに 1 つずつ置く", () => {
    const h = createHarness();
    const [a, b] = [buildPanel(h), buildPanel(h)];
    h.activate();
    assert.deepEqual([toggleOf(a.panel) !== null, toggleOf(b.panel) !== null, h.doc.querySelectorAll(".__cpa-ypr-toggle").length], [true, true, 2]);
  });

  it("描画を繰り返してもボタンを増やさない", () => {
    const h = createHarness();
    const { panel } = buildPanel(h);
    h.activate();
    h.mutate();
    h.flushFrames();
    h.finishNavigate();
    h.flushFrames();
    assert.equal(panel.querySelectorAll(".__cpa-ypr-toggle").length, 1);
  });

  it("別の場所へ移っていたボタンは置き場所へ戻す", () => {
    const h = createHarness();
    const { panel, buttons } = buildPanel(h);
    h.activate();
    const old = toggleOf(panel);
    panel.append(old);
    h.mutate();
    h.flushFrames();
    assert.deepEqual([toggleOf(panel) !== old, toggleOf(panel).parentElement === buttons], [true, true]);
  });

  it("再生リストの URL でなくなったらボタンと欄のクラスを外す", () => {
    const h = createHarness();
    const { panel } = buildPanel(h);
    h.activate();
    click(toggleOf(panel));
    h.location.search = "?v=vid2";
    h.finishNavigate();
    h.flushFrames();
    assert.deepEqual([toggleOf(panel), panel.classList.contains("__cpa-ypr-reversed")], [null, false]);
  });

  it("ボタンは button 型で、アイコンと状態表示の span を持つ", () => {
    const h = createHarness();
    const { panel } = buildPanel(h);
    h.activate();
    const button = toggleOf(panel);
    assert.deepEqual([button.type, button.children.map((c) => c.tagName), button.children[0].getAttribute("aria-hidden"),
      button.children[0].getAttribute("viewBox")], ["button", ["SVG", "SPAN"], "true", "0 0 24 24"]);
  });

  describe("updateToggle（OFF の表示）", () => {
    it("aria-pressed=false・既定の title・「Reverse: OFF」を表示する", () => {
      const h = createHarness();
      const { panel } = buildPanel(h);
      h.activate();
      const button = toggleOf(panel);
      assert.deepEqual([button.getAttribute("aria-pressed"), button.title, button.children[1].textContent],
        ["false", "Play this playlist in reverse order", "Reverse: OFF"]);
    });

    it("OFF の欄には逆順クラスを付けない", () => {
      const h = createHarness();
      const { panel } = buildPanel(h);
      h.activate();
      assert.equal(panel.classList.contains("__cpa-ypr-reversed"), false);
    });

    it("翻訳があれば翻訳を使う", () => {
      const h = createHarness({ messages: { ytPlaylistReverseOffTitle: "逆順で再生", ytPlaylistReverseStateOff: "逆順: OFF" } });
      const { panel } = buildPanel(h);
      h.activate();
      const button = toggleOf(panel);
      assert.deepEqual([button.title, button.children[1].textContent], ["逆順で再生", "逆順: OFF"]);
    });
  });

  describe("updateToggle（ON の表示）", () => {
    const reversedPanel = () => {
      const h = createHarness({ stored: JSON.stringify([LIST]) });
      const built = buildPanel(h);
      h.activate();
      return { h, ...built };
    };

    it("aria-pressed=true・元に戻す title・「Reverse: ON」を表示する", () => {
      const { panel } = reversedPanel();
      const button = toggleOf(panel);
      assert.deepEqual([button.getAttribute("aria-pressed"), button.title, button.children[1].textContent],
        ["true", "Playing in reverse order (click to restore the original order)", "Reverse: ON"]);
    });

    it("欄に逆順クラスを付ける", () => {
      const { panel } = reversedPanel();
      assert.equal(panel.classList.contains("__cpa-ypr-reversed"), true);
    });

    it("翻訳があれば翻訳を使う", () => {
      const h = createHarness({ stored: JSON.stringify([LIST]), messages: { ytPlaylistReverseOnTitle: "元に戻す", ytPlaylistReverseStateOn: "逆順: ON" } });
      const { panel } = buildPanel(h);
      h.activate();
      const button = toggleOf(panel);
      assert.deepEqual([button.title, button.children[1].textContent], ["元に戻す", "逆順: ON"]);
    });

    it("翻訳の取得が例外でも既定の文言で表示する", () => {
      const h = createHarness({ stored: JSON.stringify([LIST]) });
      h.chrome.i18n.getMessage = () => { throw new Error("Extension context invalidated."); };
      const { panel } = buildPanel(h);
      h.activate();
      assert.equal(toggleOf(panel).children[1].textContent, "Reverse: ON");
    });
  });

  describe("createToggle（クリック）", () => {
    it("伝播とデフォルト動作を止める（見出しの折りたたみを起こさない）", () => {
      const h = createHarness();
      const { panel } = buildPanel(h);
      h.activate();
      assert.deepEqual(click(toggleOf(panel)), ["preventDefault", "stopPropagation"]);
    });

    it("OFF から ON にし、保存して欄を逆順にする", () => {
      const h = createHarness();
      const { panel } = buildPanel(h);
      h.activate();
      click(toggleOf(panel));
      assert.deepEqual([h.stored(), panel.classList.contains("__cpa-ypr-reversed"), toggleOf(panel).getAttribute("aria-pressed")],
        [[LIST], true, "true"]);
    });

    it("ON から OFF に戻し、保存から外す", () => {
      const h = createHarness({ stored: JSON.stringify([LIST, "PLother1"]) });
      const { panel } = buildPanel(h);
      h.activate();
      click(toggleOf(panel));
      assert.deepEqual([h.stored(), panel.classList.contains("__cpa-ypr-reversed")], [["PLother1"], false]);
    });

    it("ON にした直後に MAIN 側へ逆順の再生リスト ID を通知する", () => {
      const h = createHarness();
      const { panel } = buildPanel(h);
      h.activate();
      click(toggleOf(panel));
      assert.deepEqual(h.states(), [null, LIST]);
    });

    it("クリック時に URL が再生リストでなくなっていれば何もしない", () => {
      const h = createHarness();
      const { panel } = buildPanel(h);
      h.activate();
      const button = toggleOf(panel);
      h.location.search = "?v=vid1";
      click(button);
      assert.equal(h.stored(), null);
    });
  });
});

describe("postState / onMessage（MAIN 側への通知）", () => {
  it("通知はチャンネル・セッション・種別を持ち、送信先 origin を限定する", () => {
    const h = createHarness();
    h.activate();
    assert.deepEqual([h.posted[0].message, h.posted[0].origin], [{ channel: CHANNEL, session: "session-1", type: "state", listId: null }, ORIGIN]);
  });

  it("逆順にした再生リストの動画ページでは、その再生リスト ID を通知する", () => {
    const h = createHarness({ stored: JSON.stringify([LIST]) });
    h.activate();
    assert.deepEqual(h.states(), [LIST]);
  });

  it("逆順にしていない再生リストでは null を通知する", () => {
    const h = createHarness({ stored: JSON.stringify(["PLother1"]) });
    h.activate();
    assert.deepEqual(h.states(), [null]);
  });

  it("動画ページ以外では逆順にした再生リストでも null を通知する", () => {
    const h = createHarness({ pathname: "/playlist", stored: JSON.stringify([LIST]) });
    h.activate();
    assert.deepEqual(h.states(), [null]);
  });

  it("ミックスの URL では null を通知する", () => {
    const h = createHarness({ search: "?v=vid1&list=RDabc123", stored: JSON.stringify(["RDabc123"]) });
    h.activate();
    assert.deepEqual(h.states(), [null]);
  });

  it("状態が変わらない描画では重ねて通知しない", () => {
    const h = createHarness();
    h.activate();
    h.mutate();
    h.flushFrames();
    h.finishNavigate();
    h.flushFrames();
    assert.equal(h.states().length, 1);
  });

  it("状態が変わったら通知する", () => {
    const h = createHarness({ stored: JSON.stringify([LIST]) });
    h.activate();
    h.location.search = "?v=vid2";
    h.finishNavigate();
    h.flushFrames();
    assert.deepEqual(h.states(), [LIST, null]);
  });

  it("heartbeat は 2 秒ごとに、状態が同じでも送り直す", () => {
    const h = createHarness();
    h.activate();
    h.heartbeat();
    h.heartbeat();
    assert.equal(h.states().length, 3);
  });

  it("heartbeat のとき拡張 context が失効していたら、停止して stop を通知する", () => {
    const h = createHarness();
    h.activate();
    h.chrome.runtime.id = undefined;
    h.heartbeat();
    assert.deepEqual([h.messages().at(-1).type, h.intervals.size, h.observers[0].connected], ["stop", 0, false]);
  });

  it("描画のとき拡張 context が失効していたら、停止して stop を通知する", () => {
    const h = createHarness();
    h.activate();
    h.chrome.runtime.id = undefined;
    h.finishNavigate();
    h.flushFrames();
    assert.deepEqual([h.messages().at(-1).type, h.intervals.size], ["stop", 0]);
  });

  it("MAIN 側からの available には、現在の状態を送り直して応える", () => {
    const h = createHarness({ stored: JSON.stringify([LIST]) });
    h.activate();
    h.receive({ channel: CHANNEL, type: "available" });
    assert.deepEqual(h.states(), [LIST, LIST]);
  });

  describe("受信メッセージの検証", () => {
    const cases = [
      ["別の送信元 window", { channel: CHANNEL, type: "available" }, { source: {} }],
      ["別の origin", { channel: CHANNEL, type: "available" }, { origin: "https://evil.example" }],
      ["別の channel", { channel: "other", type: "available" }, {}],
      ["別の type", { channel: CHANNEL, type: "state" }, {}],
      ["256 文字を超える本文", { channel: CHANNEL, type: "available", pad: "x".repeat(300) }, {}],
      ["JSON でない本文", "{not json", {}],
      ["JSON の null", "null", {}],
    ];
    for (const [name, data, options] of cases) {
      it(`${name}では応答しない`, () => {
        const h = createHarness();
        h.activate();
        h.receive(data, options);
        assert.equal(h.states().length, 1);
      });
    }

    it("文字列でない data では応答しない", () => {
      const h = createHarness();
      h.activate();
      for (const l of h.windowListeners.filter((x) => x.type === "message")) l.fn({ source: h.window, origin: ORIGIN, data: { channel: CHANNEL, type: "available" } });
      assert.equal(h.states().length, 1);
    });

    it("257 文字の本文は受け付けない", () => {
      const h = createHarness();
      h.activate();
      const base = JSON.stringify({ channel: CHANNEL, type: "available", pad: "" });
      h.receive(JSON.stringify({ channel: CHANNEL, type: "available", pad: "x".repeat(257 - base.length) }));
      assert.equal(h.states().length, 1);
    });

    it("無効にした後は応答しない", () => {
      const h = createHarness();
      h.activate();
      h.setOn(false);
      h.receive({ channel: CHANNEL, type: "available" });
      assert.equal(h.states().length, 1);
    });

    it("256 文字ちょうどの本文は受け付ける", () => {
      const h = createHarness();
      h.activate();
      const base = JSON.stringify({ channel: CHANNEL, type: "available", pad: "" });
      const padded = JSON.stringify({ channel: CHANNEL, type: "available", pad: "x".repeat(256 - base.length) });
      assert.equal(padded.length, 256);
      h.receive(padded);
      assert.equal(h.states().length, 2);
    });
  });
});

describe("scheduleRender（描画の予約）", () => {
  it("DOM の変化を 1 フレームにまとめて描画する", () => {
    const h = createHarness();
    h.activate();
    h.mutate();
    h.mutate();
    h.finishNavigate();
    assert.equal(h.frames.length, 1);
  });

  it("描画後は次の変化で再び予約する", () => {
    const h = createHarness();
    h.activate();
    h.mutate();
    h.flushFrames();
    h.mutate();
    assert.equal(h.frames.length, 1);
  });

  it("遅れて現れた欄にもボタンを置く", () => {
    const h = createHarness();
    h.activate();
    const { panel, buttons } = buildPanel(h);
    h.mutate();
    h.flushFrames();
    assert.equal(toggleOf(panel).parentElement, buttons);
  });

  it("無効になった後に残っていた予約では描画しない", () => {
    const h = createHarness();
    h.activate();
    h.mutate();
    h.setOn(false);
    const { panel } = buildPanel(h);
    h.flushFrames();
    assert.equal(toggleOf(panel), null);
  });
});

describe("revealSelected（再生中の動画を見える位置へ寄せる）", () => {
  // 一覧の表示範囲は 100〜400（高さ 300）。中央へ寄せる量は box.top - view.top - (view.height - box.height) / 2。
  const reversedPage = (options) => {
    const h = createHarness({ stored: JSON.stringify([LIST]), ...options });
    const built = buildPanel(h);
    built.scroller.rect = { top: 100, bottom: 400, height: 300 };
    return { h, ...built };
  };
  const place = (selectedEl, top, height = 50) => { selectedEl.rect = { top, bottom: top + height, height }; };

  it("一覧の上にはみ出していたら、一覧の中だけを上へスクロールして中央へ寄せる", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 50);
    h.activate();
    assert.equal(scroller.scrollTop, 500 + (50 - 100 - (300 - 50) / 2));
  });

  it("一覧の下にはみ出していたら、下へスクロールして中央へ寄せる", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 450);
    h.activate();
    assert.equal(scroller.scrollTop, 500 + (450 - 100 - (300 - 50) / 2));
  });

  it("表示範囲に収まっていたら動かさない", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 200);
    h.activate();
    assert.equal(scroller.scrollTop, 500);
  });

  it("下端がはみ出すだけでも寄せる", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 380);
    h.activate();
    assert.equal(scroller.scrollTop, 500 + (380 - 100 - (300 - 50) / 2));
  });

  it("上端が一覧の上端ちょうどなら動かさない", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 100);
    h.activate();
    assert.equal(scroller.scrollTop, 500);
  });

  it("下端が一覧の下端ちょうどなら動かさない", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 350);
    h.activate();
    assert.equal(scroller.scrollTop, 500);
  });

  it("上端が一覧の上端より 1px はみ出したら寄せる", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 99);
    h.activate();
    assert.equal(scroller.scrollTop, 500 + (99 - 100 - (300 - 50) / 2));
  });

  it("下端が一覧の下端より 1px はみ出したら寄せる", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 351);
    h.activate();
    assert.equal(scroller.scrollTop, 500 + (351 - 100 - (300 - 50) / 2));
  });

  it("再生中の動画の高さが 0（未描画）なら動かさない", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 50, 0);
    h.activate();
    assert.equal(scroller.scrollTop, 500);
  });

  it("一覧の高さが 0 なら動かさない", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 50);
    scroller.rect = { top: 100, bottom: 100, height: 0 };
    h.activate();
    assert.equal(scroller.scrollTop, 500);
  });

  it("再生中の動画が無ければ動かさない", () => {
    const { h, scroller } = reversedPage();
    h.doc.querySelectorAll("ytd-playlist-panel-video-renderer").forEach((n) => n.remove());
    h.activate();
    assert.equal(scroller.scrollTop, 500);
  });

  it("スクロールできる親が無ければ動かさない", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 50);
    scroller.scrollHeight = 300;
    h.activate();
    assert.equal(scroller.scrollTop, 500);
  });

  it("逆順でない欄では動かさない", () => {
    const h = createHarness({ stored: JSON.stringify(["PLother1"]) });
    const { selectedEl, scroller } = buildPanel(h);
    scroller.rect = { top: 100, bottom: 400, height: 300 };
    place(selectedEl, 50);
    h.activate();
    assert.equal(scroller.scrollTop, 500);
  });

  it("期限（2.5 秒）内の再描画では引き続き寄せる", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 50);
    h.activate();
    scroller.scrollTop = 500;
    h.clock.now += 2500;
    h.mutate();
    h.flushFrames();
    assert.equal(scroller.scrollTop, 500 + (50 - 100 - (300 - 50) / 2));
  });

  it("期限を過ぎたら引き戻さない（利用者のスクロールを尊重する）", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 50);
    h.activate();
    scroller.scrollTop = 500;
    h.clock.now += 2501;
    h.mutate();
    h.flushFrames();
    assert.equal(scroller.scrollTop, 500);
  });

  it("期限を過ぎた後は、同じ動画では再び寄せない", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 50);
    h.activate();
    h.clock.now += 2501;
    h.mutate();
    h.flushFrames();
    scroller.scrollTop = 500;
    h.clock.now += 10;
    h.mutate();
    h.flushFrames();
    assert.equal(scroller.scrollTop, 500);
  });

  it("動画が切り替わったら、また寄せる", () => {
    const { h, selectedEl, scroller } = reversedPage();
    place(selectedEl, 50);
    h.activate();
    h.clock.now += 2501;
    h.mutate();
    h.flushFrames();
    scroller.scrollTop = 500;
    h.location.search = `?v=vid2&list=${LIST}`;
    h.finishNavigate();
    h.flushFrames();
    assert.equal(scroller.scrollTop, 500 + (50 - 100 - (300 - 50) / 2));
  });

  it("寄せる動画は、再生中（selected）のものを選ぶ", () => {
    const { h, selectedEl, scroller } = reversedPage();
    const other = make(h, "ytd-playlist-panel-video-renderer");
    other.rect = { top: 200, bottom: 250, height: 50 };
    scroller.children[0].insertBefore(other, selectedEl);
    place(selectedEl, 50);
    h.activate();
    assert.equal(scroller.scrollTop, 500 + (50 - 100 - (300 - 50) / 2));
  });

  it("#items 自身ではなく、スクロールできる親を動かす", () => {
    const { h, selectedEl, scroller } = reversedPage();
    const items = scroller.children[0];
    items.scrollHeight = 1000;
    items.clientHeight = 300;
    place(selectedEl, 50);
    h.activate();
    assert.deepEqual([items.scrollTop, scroller.scrollTop], [0, 500 + (50 - 100 - (300 - 50) / 2)]);
  });

  it("欄の外の親がスクロールできても、欄より外は動かさない", () => {
    const { h, panel, selectedEl, scroller } = reversedPage();
    const wrapper = make(h, "div");
    wrapper.scrollHeight = 1000;
    wrapper.clientHeight = 300;
    wrapper.rect = { top: 100, bottom: 400, height: 300 };
    scroller.scrollHeight = 300;
    panel.remove();
    wrapper.append(panel);
    h.doc.body.append(wrapper);
    place(selectedEl, 50);
    h.activate();
    assert.equal(wrapper.scrollTop, 0);
  });

  it("欄自身しかスクロールできないときは動かさない", () => {
    const { h, panel, selectedEl, scroller } = reversedPage();
    scroller.scrollHeight = 300;
    panel.scrollHeight = 1000;
    panel.clientHeight = 300;
    panel.rect = { top: 100, bottom: 400, height: 300 };
    place(selectedEl, 50);
    h.activate();
    assert.equal(panel.scrollTop, 0);
  });

  it("入れ直しで寄せる期限も数え直す", () => {
    const { h, panel, selectedEl, scroller } = reversedPage();
    place(selectedEl, 50);
    h.activate();
    h.clock.now += 2000;
    click(toggleOf(panel));
    click(toggleOf(panel));
    scroller.scrollTop = 500;
    h.clock.now += 1000;
    h.mutate();
    h.flushFrames();
    assert.equal(scroller.scrollTop, 500 + (50 - 100 - (300 - 50) / 2));
  });

  it("ボタンで逆順を入れ直したら、同じ動画でも再び寄せる", () => {
    const { h, panel, selectedEl, scroller } = reversedPage();
    place(selectedEl, 50);
    h.activate();
    h.clock.now += 2501;
    h.mutate();
    h.flushFrames();
    scroller.scrollTop = 500;
    click(toggleOf(panel));
    click(toggleOf(panel));
    assert.equal(scroller.scrollTop, 500 + (50 - 100 - (300 - 50) / 2));
  });
});

describe("renderPlaylistPage（再生リストページの「逆順で再生」）", () => {
  const playlistPage = (h, { listInHref = LIST, hidden = false, extra = [] } = {}) => {
    const playAll = make(h, "a", { href: `/watch?v=first1&list=${listInHref}&index=1` });
    const action = make(h, "div", { class: "ytFlexibleActionsViewModelAction" }, [playAll]);
    const actions = make(h, "yt-flexible-actions-view-model", {}, [action, ...extra]);
    const browse = make(h, "ytd-browse", { "page-subtype": "playlist", ...(hidden ? { hidden: "" } : {}) }, [actions]);
    h.doc.body.append(browse);
    return { browse, actions, action, playAll };
  };
  const playWrap = (root) => root.querySelector(".__cpa-ypr-play-wrap");
  const playlistHarness = (options) => createHarness({ pathname: "/playlist", search: `?list=${LIST}`, ...options });

  it("「すべて再生」の隣に置く", () => {
    const h = playlistHarness();
    const { actions, action } = playlistPage(h);
    h.activate();
    assert.deepEqual([actions.children.indexOf(playWrap(actions)), actions.children.indexOf(action)], [1, 0]);
  });

  it("ボタンは button 型で、アイコンと翻訳済みのラベル・title を持つ", () => {
    const h = playlistHarness({ messages: { ytPlaylistReversePlay: "逆順で再生", ytPlaylistReversePlayTitle: "最後の動画から再生" } });
    const { actions } = playlistPage(h);
    h.activate();
    const button = playWrap(actions).children[0];
    assert.deepEqual([button.type, button.className, button.title, button.children.map((c) => c.tagName), button.children[1].textContent],
      ["button", "__cpa-ypr-play", "最後の動画から再生", ["SVG", "SPAN"], "逆順で再生"]);
  });

  it("翻訳が無ければ既定の英語の文言を使う", () => {
    const h = playlistHarness();
    const { actions } = playlistPage(h);
    h.activate();
    const button = playWrap(actions).children[0];
    assert.deepEqual([button.title, button.children[1].textContent],
      ["Start from the last video and play toward the first", "Play in reverse"]);
  });

  it("「すべて再生」の外枠のクラスが無ければ、リンクの親の後ろに置く", () => {
    const h = playlistHarness();
    const playAll = make(h, "a", { href: `/watch?v=first1&list=${LIST}` });
    const holder = make(h, "div", {}, [playAll]);
    const actions = make(h, "yt-flexible-actions-view-model", {}, [holder]);
    h.doc.body.append(make(h, "ytd-browse", { "page-subtype": "playlist" }, [actions]));
    h.activate();
    assert.equal(holder.parentElement.children.indexOf(playWrap(actions)), 1);
  });

  it("描画を繰り返しても増やさない", () => {
    const h = playlistHarness();
    const { actions } = playlistPage(h);
    h.activate();
    h.mutate();
    h.flushFrames();
    assert.equal(actions.querySelectorAll(".__cpa-ypr-play-wrap").length, 1);
  });

  it("同じ再生リストへのリンクを持たない操作列には置かない", () => {
    const h = playlistHarness();
    const { actions } = playlistPage(h, { listInHref: "PLother1" });
    h.activate();
    assert.equal(playWrap(actions), null);
  });

  it("壊れた URL のリンクは「すべて再生」とみなさない", () => {
    const h = playlistHarness();
    const { actions, playAll } = playlistPage(h);
    playAll.setAttribute("href", "http://[bad/watch");
    h.activate();
    assert.equal(playWrap(actions), null);
  });

  it("非表示の ytd-browse には置かない", () => {
    const h = playlistHarness();
    const { actions } = playlistPage(h, { hidden: true });
    h.activate();
    assert.equal(playWrap(actions), null);
  });

  it("再生リストページ以外では置かない", () => {
    const h = createHarness({ pathname: "/watch" });
    const { actions } = playlistPage(h);
    h.activate();
    assert.equal(playWrap(actions), null);
  });

  it("ミックスのページには置かない", () => {
    const h = playlistHarness({ search: "?list=RDabc123" });
    const { actions } = playlistPage(h, { listInHref: "RDabc123" });
    h.activate();
    assert.equal(playWrap(actions), null);
  });

  it("対象でなくなったら取り除く", () => {
    const h = playlistHarness();
    const { actions } = playlistPage(h);
    h.activate();
    h.location.pathname = "/watch";
    h.finishNavigate();
    h.flushFrames();
    assert.equal(playWrap(actions), null);
  });

  it("再生リストの URL でなければ、リンクが list を持たなくても置かない", () => {
    const h = playlistHarness({ search: "" });
    const playAll = make(h, "a", { href: "/watch?v=first1&index=1" });
    const action = make(h, "div", { class: "ytFlexibleActionsViewModelAction" }, [playAll]);
    const actions = make(h, "yt-flexible-actions-view-model", {}, [action]);
    h.doc.body.append(make(h, "ytd-browse", { "page-subtype": "playlist" }, [actions]));
    h.activate();
    assert.equal(playWrap(actions), null);
  });

  it("/watch でないリンクは「すべて再生」とみなさない", () => {
    const h = playlistHarness();
    const other = make(h, "a", { href: `/playlist?list=${LIST}` });
    const action = make(h, "div", { class: "ytFlexibleActionsViewModelAction" }, [other]);
    const actions = make(h, "yt-flexible-actions-view-model", {}, [action]);
    h.doc.body.append(make(h, "ytd-browse", { "page-subtype": "playlist" }, [actions]));
    h.activate();
    assert.equal(playWrap(actions), null);
  });

  it("リンクが外枠の中で入れ子でも、外枠の後ろに置く", () => {
    const h = playlistHarness();
    const playAll = make(h, "a", { href: `/watch?v=first1&list=${LIST}&index=1` });
    const action = make(h, "div", { class: "ytFlexibleActionsViewModelAction" }, [make(h, "span", {}, [playAll])]);
    const actions = make(h, "yt-flexible-actions-view-model", {}, [action]);
    h.doc.body.append(make(h, "ytd-browse", { "page-subtype": "playlist" }, [actions]));
    h.activate();
    assert.deepEqual([actions.children.indexOf(action), actions.children.indexOf(playWrap(actions))], [0, 1]);
  });

  it("描画を繰り返しても同じボタンを使い続ける", () => {
    const h = playlistHarness();
    const { actions } = playlistPage(h);
    h.activate();
    const first = playWrap(actions);
    h.mutate();
    h.flushFrames();
    assert.equal(playWrap(actions), first);
  });

  it("OFF にすると取り除く", () => {
    const h = playlistHarness();
    const { actions } = playlistPage(h);
    h.activate();
    h.setOn(false);
    assert.equal(playWrap(actions), null);
  });

  it("置いた覚えのない操作列に残った「逆順で再生」も取り除く", () => {
    const h = playlistHarness();
    const { actions } = playlistPage(h, { extra: [] });
    const orphan = make(h, "div", { class: "__cpa-ypr-play-wrap" });
    h.doc.body.append(orphan);
    h.activate();
    assert.deepEqual([orphan.parentElement, playWrap(actions) !== null], [null, true]);
  });

  describe("createPlayButton / lastItemLink（クリック）", () => {
    const clickPlay = (h, actions) => click(playWrap(actions).children[0]);
    const link = (h, browse, index, { list = LIST, origin = "", watch = "/watch" } = {}) => {
      const anchor = make(h, "a", { href: `${origin}${watch}?v=v${index}&list=${list}&index=${index}` });
      browse.append(anchor);
      return anchor;
    };

    it("伝播とデフォルト動作を止める", () => {
      const h = playlistHarness();
      const { browse, actions } = playlistPage(h);
      link(h, browse, 3);
      h.activate();
      assert.deepEqual(clickPlay(h, actions), ["preventDefault", "stopPropagation"]);
    });

    it("読み込み済みで index が最大の動画のリンクを押す", () => {
      const h = playlistHarness();
      const { browse, actions } = playlistPage(h);
      const [first, last, middle] = [link(h, browse, 1), link(h, browse, 12), link(h, browse, 7)];
      h.activate();
      clickPlay(h, actions);
      assert.deepEqual([first.clicks, last.clicks, middle.clicks], [0, 1, 0]);
    });

    it("押す前にその再生リストを逆順として保存する", () => {
      const h = playlistHarness();
      const { browse, actions } = playlistPage(h);
      link(h, browse, 3);
      h.activate();
      clickPlay(h, actions);
      assert.deepEqual(h.stored(), [LIST]);
    });

    it("index が 0 以下・小数・数でないリンクは候補にしない", () => {
      const h = playlistHarness();
      const { browse, actions } = playlistPage(h);
      const good = link(h, browse, 2);
      const bad = [link(h, browse, 0), link(h, browse, -4), link(h, browse, 9.5), link(h, browse, "x")];
      h.activate();
      clickPlay(h, actions);
      assert.deepEqual([good.clicks, bad.map((a) => a.clicks)], [1, [0, 0, 0, 0]]);
    });

    it("別の再生リストのリンクは候補にしない", () => {
      const h = playlistHarness();
      const { browse, actions } = playlistPage(h);
      const good = link(h, browse, 2);
      const other = link(h, browse, 20, { list: "PLother1" });
      h.activate();
      clickPlay(h, actions);
      assert.deepEqual([good.clicks, other.clicks], [1, 0]);
    });

    it("別の origin のリンクは候補にしない", () => {
      const h = playlistHarness();
      const { browse, actions } = playlistPage(h);
      const good = link(h, browse, 2);
      const foreign = link(h, browse, 20, { origin: "https://evil.example" });
      h.activate();
      clickPlay(h, actions);
      assert.deepEqual([good.clicks, foreign.clicks], [1, 0]);
    });

    it("同じ origin の絶対 URL のリンクは候補にする", () => {
      const h = playlistHarness();
      const { browse, actions } = playlistPage(h);
      const absolute = link(h, browse, 9, { origin: ORIGIN });
      h.activate();
      clickPlay(h, actions);
      assert.equal(absolute.clicks, 1);
    });

    it("/watch でないリンクは候補にしない", () => {
      const h = playlistHarness();
      const { browse, actions } = playlistPage(h);
      const good = link(h, browse, 2);
      const other = link(h, browse, 20, { watch: "/shorts" });
      h.activate();
      clickPlay(h, actions);
      assert.deepEqual([good.clicks, other.clicks], [1, 0]);
    });

    it("壊れた URL のリンクは飛ばして次の候補を使う", () => {
      const h = playlistHarness();
      const { browse, actions } = playlistPage(h);
      const broken = make(h, "a", { href: "http://[bad/watch" });
      browse.append(broken);
      const good = link(h, browse, 2);
      h.activate();
      clickPlay(h, actions);
      assert.deepEqual([broken.clicks, good.clicks], [0, 1]);
    });

    it("読み込み済みが「すべて再生」のリンクだけなら、それを押して逆順として保存する", () => {
      const h = playlistHarness();
      const { actions, playAll } = playlistPage(h);
      h.activate();
      clickPlay(h, actions);
      assert.deepEqual([h.stored(), playAll.clicks], [[LIST], 1]);
    });

    it("クリック時に URL が再生リストでなくなっていれば、list を持たないリンクも押さない", () => {
      const h = playlistHarness();
      const { browse, actions } = playlistPage(h);
      const noList = make(h, "a", { href: "/watch?v=z&index=5" });
      browse.append(noList);
      h.activate();
      const button = playWrap(actions).children[0];
      h.location.search = "";
      click(button);
      assert.deepEqual([h.stored(), noList.clicks], [null, 0]);
    });

    it("クリック時に URL が再生リストでなくなっていれば何もしない", () => {
      const h = playlistHarness();
      const { browse, actions } = playlistPage(h);
      const anchor = link(h, browse, 3);
      h.activate();
      const button = playWrap(actions).children[0];
      h.location.search = "";
      click(button);
      assert.deepEqual([h.stored(), anchor.clicks], [null, 0]);
    });
  });
});
