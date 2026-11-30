"use strict";
// 登録チャンネル一覧リーダー（MAIN world）を、guide データを模した fake の document で検証する。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../src/content/youtube-guide-subs-main.js"), "utf8");
const CHANNEL = "__cpa_youtube_guide_subs_v1";
const ORIGIN = "https://www.youtube.com";
const ID = "123e4567-e89b-42d3-a456-426614174000";

const channel = (id, extra = {}) => ({
  guideEntryRenderer: {
    navigationEndpoint: { browseEndpoint: { browseId: id, canonicalBaseUrl: `/@${id}` } },
    formattedTitle: { simpleText: `name-${id}` },
    thumbnail: { thumbnails: [{ url: "small", width: 24 }, { url: "large", width: 88 }] },
    ...extra,
  },
});
const feChannels = { guideEntryRenderer: { navigationEndpoint: { browseEndpoint: { browseId: "FEchannels" } } } };

const load = ({ sections = [], top = true } = {}) => {
  const listeners = [];
  const posted = [];
  let writes = 0;
  const guard = (value) => new Proxy(value, { set() { writes++; return true; } });
  const document = { querySelectorAll: (selector) => (selector === "ytd-guide-section-renderer" ? sections.map(guard) : []) };
  const window = {
    document,
    location: { origin: ORIGIN },
    addEventListener: (type, fn) => { if (type === "message") listeners.push(fn); },
    postMessage: (data) => posted.push(JSON.parse(data)),
    JSON, Array, Number, Set, Object, Proxy,
  };
  window.window = window;
  window.top = top ? window : {};
  const context = vm.createContext(window);
  vm.runInContext(SOURCE, context);
  const self = vm.runInContext("window", context);
  const send = (data, event = {}) => {
    for (const fn of listeners) fn({ source: self, origin: ORIGIN, data: typeof data === "string" ? data : JSON.stringify(data), ...event });
  };
  return { posted, send, writes: () => writes, listeners };
};

const request = (extra = {}) => ({ channel: CHANNEL, type: "request", id: ID, ...extra });

test("読込時に available を1回だけ送る", () => {
  const { posted } = load();
  assert.deepEqual(posted, [{ channel: CHANNEL, type: "available" }]);
});

test("top frame 以外では何もしない", () => {
  const { posted, listeners } = load({ top: false });
  assert.equal(posted.length, 0);
  assert.equal(listeners.length, 0);
});

test("通常項目と折りたたみ内項目を順に返し、FEchannels と重複を除く", () => {
  const section = {
    data: {
      sort: "CHANNEL_ACTIVITY",
      items: [
        { guideSubscriptionsSectionHeading: {} },
        channel("UCaaa", { badges: { liveBroadcasting: true } }),
        channel("UCbbb", { presentationStyle: "GUIDE_ENTRY_PRESENTATION_STYLE_NEW_CONTENT" }),
        {
          guideCollapsibleEntryRenderer: {
            expanderItem: feChannels,
            expandableItems: [channel("UCccc"), channel("UCaaa"), feChannels],
            collapserItem: feChannels,
          },
        },
      ],
    },
  };
  const { posted, send } = load({ sections: [{ data: { sort: "OTHER" } }, section] });
  posted.length = 0;
  send(request());
  assert.equal(posted.length, 1);
  const reply = posted[0];
  assert.equal(reply.type, "guide-subs");
  assert.equal(reply.id, ID);
  assert.equal(reply.sectionIndex, 1);
  assert.equal(reply.sort, "CHANNEL_ACTIVITY");
  assert.deepEqual(reply.entries.map((e) => e.id), ["UCaaa", "UCbbb", "UCccc"]);
  assert.deepEqual(reply.entries.map((e) => [e.live, e.fresh]), [[true, false], [false, true], [false, false]]);
  assert.deepEqual(reply.entries[0], { id: "UCaaa", url: "/@UCaaa", name: "name-UCaaa", avatar: "large", live: true, fresh: false });
});

test("名前は runs 連結・title に、url は commandMetadata にフォールバックする", () => {
  const section = {
    data: {
      sort: "CHANNEL_RELEVANCE",
      items: [
        { guideEntryRenderer: { navigationEndpoint: { browseEndpoint: { browseId: "UCrun" }, commandMetadata: { webCommandMetadata: { url: "/channel/UCrun" } } }, formattedTitle: { runs: [{ text: "a" }, { text: "b" }] } } },
        { guideEntryRenderer: { navigationEndpoint: { browseEndpoint: { browseId: "UCtit" } }, title: "plain" } },
      ],
    },
  };
  const { posted, send } = load({ sections: [section] });
  posted.length = 0;
  send(request());
  assert.equal(posted[0].sectionIndex, 0);
  assert.deepEqual(posted[0].entries.map((e) => [e.url, e.name, e.avatar]), [["/channel/UCrun", "ab", ""], ["", "plain", ""]]);
});

test("500 件を上限にする", () => {
  const items = Array.from({ length: 600 }, (_, i) => channel(`UC${i}`));
  const { posted, send } = load({ sections: [{ data: { sort: "CHANNEL_ALPHABETICAL", items } }] });
  posted.length = 0;
  send(request());
  assert.equal(posted[0].entries.length, 500);
});

test("該当 section が無いときは entries が null", () => {
  const { posted, send } = load({ sections: [{ data: { sort: "OTHER" } }, { data: {} }] });
  posted.length = 0;
  send(request());
  assert.deepEqual(posted[0], { channel: CHANNEL, type: "guide-subs", id: ID, sectionIndex: null, sort: null, entries: null });
});

test("不正な要求は無視する", () => {
  const { posted, send } = load({ sections: [{ data: { sort: "CHANNEL_ACTIVITY", items: [] } }] });
  posted.length = 0;
  send("not json");
  send(request({ channel: "other" }));
  send(request({ id: "not-a-uuid" }));
  send(request({ id: undefined }));
  send(request({ type: "guide-subs" }));
  send(JSON.stringify(request({ pad: "x".repeat(600) })));
  send(request(), { source: {} });
  send(request(), { origin: "https://evil.example" });
  send({ channel: CHANNEL, type: "request", id: 5 });
  assert.equal(posted.length, 0);
});

test("DOM・データを書き換えない", () => {
  const { send, writes } = load({ sections: [{ data: { sort: "CHANNEL_ACTIVITY", items: [channel("UCaaa")] } }] });
  send(request());
  assert.equal(writes(), 0);
});
