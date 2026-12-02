"use strict";
// wikipedia-reader.js の render（設定を html の印・スタイル・レイアウト・目次・各種 listener へ反映する）と後始末。
const test = require("node:test");
const assert = require("node:assert/strict");
const { WikipediaReader } = require("./_load-actions");
const { loadWikipediaReader, buildArticlePage, el } = require("./_wikipedia-harness");

const P = "__cpa-wiki-";
const WIDE = "(min-width: 1000px)";
const FLOATING = "(min-width: 1400px)";
const DARK = "(prefers-color-scheme: dark)";

const setup = ({ features = {}, appearance = {}, page = {}, media = {}, enabled = true } = {}) => {
  const env = loadWikipediaReader({ media });
  env.messages = { wikipediaSiteMenu: "Menu", wikipediaArticleInfo: "Info", wikipediaDisplaySettings: "Display", wikipediaContents: "Contents", wikipediaReference: "Reference", wikipediaImage: "Image" };
  const doc = env.doc;
  const h2 = el(doc, "h2", { id: "sec", text: "" });
  h2.append(el(doc, "span", { classes: ["mw-headline"], text: "Sec" }));
  const parts = buildArticlePage(doc, { headings: [h2], ...page });
  env.fns.enabled = enabled;
  env.fns.features = WikipediaReader.mergeFeatures(features);
  env.fns.appearance = WikipediaReader.normalizeAppearance(appearance);
  const root = doc.documentElement;
  const classes = () => ["active", "readable", "previews", "dark", "hide-appearance", "narrow", "modern", "contents"].filter((name) => root.classList.contains(P + name));
  return { env, doc, fns: env.fns, page: parts, root, classes };
};

test("render: マスターOFFや記事ではないページでは何も反映せず、記事ではなければ後始末する", () => {
  const off = setup({ enabled: false });
  off.fns.render();
  const notArticle = setup();
  notArticle.doc.body.className = "ns-1 action-view";
  notArticle.root.classList.add(`${P}active`);
  notArticle.fns.render();
  assert.deepEqual([off.classes(), off.doc.head.children.length, notArticle.classes()], [[], 0, []]);
});

test("render: 拡張機能が失効していたら無効化して runner を止め、後始末する", () => {
  const ctx = setup();
  ctx.fns.render();
  delete ctx.env.chrome.runtime.id;
  ctx.fns.render();
  assert.deepEqual([ctx.fns.enabled, ctx.env.runners[0].calls, ctx.classes()], [false, ["stop"], []]);
});

test("render: 既定の設定では active・readable・previews・modern・contents の印と、外観の属性を付ける", () => {
  const ctx = setup();
  ctx.fns.render();
  const attrs = ["theme", "font", "heading-font", "links", "article-style"].map((name) => ctx.root.getAttribute(`data-cpa-wiki-${name}`));
  assert.deepEqual([ctx.classes(), attrs], [["active", "readable", "previews", "modern", "contents"], ["original", "sans", "inherit", "color", "full"]]);
});

test("render: 個別機能の設定が、印とレイアウト・目次の有無へ反映される", () => {
  const ctx = setup({ features: { readableLayout: false, stickyContents: false, linkPreview: false, hideAppearance: true, narrowContent: true } });
  ctx.fns.render();
  assert.deepEqual([ctx.classes(), ctx.fns.modern, ctx.fns.contents], [["active", "hide-appearance", "narrow"], null, null]);
});

test("render: 設定を切り替えると、レイアウトも目次も元へ戻る", () => {
  const ctx = setup();
  ctx.fns.render();
  ctx.fns.features = WikipediaReader.mergeFeatures({ readableLayout: false, stickyContents: false });
  ctx.fns.render();
  assert.deepEqual([ctx.classes(), ctx.fns.modern, ctx.fns.contents, ctx.doc.body.children.some((c) => c.className === `${P}shell`)], [["active", "previews"], null, null, false]);
});

test("render: 暗いテーマと、自動テーマで OS が暗いときだけ dark の印を付ける", () => {
  const dark = (appearance, media = {}) => { const ctx = setup({ appearance, media }); ctx.fns.render(); return ctx.root.classList.contains(`${P}dark`); };
  assert.deepEqual([
    dark({ theme: "dracula" }), dark({ theme: "github-dark" }), dark({ theme: "one-light" }), dark({ theme: "original" }),
    dark({ theme: "auto" }, { [DARK]: true }), dark({ theme: "auto" }, { [DARK]: false }), dark({ theme: "light" }, { [DARK]: true }),
  ], [true, true, false, false, true, false, false]);
});

test("render: 選んだ書体だけを同梱ファイルの @font-face と変数にし、同じ書体は重複して宣言しない", () => {
  const css = (appearance) => { const ctx = setup({ appearance }); ctx.fns.render(); return ctx.doc.head.children[0].textContent; };
  const none = css({});
  const both = css({ font: "noto-sans-jp", headingFont: "m-plus-2", fontSize: 20, contentWidth: 800, lineHeight: 1.5 });
  const same = css({ font: "murecho", headingFont: "murecho" });
  const headingOnly = css({ headingFont: "line-seed-jp" });
  const faces = (text) => (text.match(/@font-face/g) ?? []).length;
  assert.deepEqual([
    faces(none), none.includes("--cpa-wiki-font:"), none.includes("--cpa-wiki-heading-font:"),
    faces(both), both.includes(`font-family: "${P}noto-sans-jp"`), both.includes('url("chrome-extension://ext/src/fonts/wikipedia/NotoSansJP-Bold.woff2")'),
    both.includes(`--cpa-wiki-font: "${P}noto-sans-jp", system-ui, sans-serif;`), both.includes(`--cpa-wiki-heading-font: "${P}m-plus-2", system-ui, sans-serif;`),
    both.includes("--cpa-wiki-size: 20px; --cpa-wiki-width: 800px; --cpa-wiki-line-height: 1.5;"),
    faces(same), faces(headingOnly), headingOnly.includes("--cpa-wiki-font:"), headingOnly.includes("--cpa-wiki-heading-font:"),
  ], [0, false, false, 4, true, true, true, true, true, 2, 2, false, true]);
});

test("render: スタイル要素は1つだけ作って更新し、取り除かれていれば作り直す", () => {
  const ctx = setup();
  ctx.fns.render();
  ctx.fns.render();
  const styleCount = ctx.doc.head.children.length;
  ctx.fns.appearance = WikipediaReader.normalizeAppearance({ fontSize: 22 });
  ctx.fns.render();
  const updated = ctx.doc.head.children[0].textContent.includes("--cpa-wiki-size: 22px");
  ctx.doc.head.children[0].remove();
  ctx.fns.render();
  assert.deepEqual([styleCount, updated, ctx.doc.head.children.length], [1, true, 1]);
});

test("render: listener は最初の1回だけ登録し、後始末で外す", () => {
  const ctx = setup();
  ctx.fns.render();
  const first = [ctx.doc.listeners.map((l) => l.type), ctx.env.windowListeners.map((l) => l.type), ctx.env.mediaListeners.map((l) => [l.query, l.type])];
  ctx.fns.render();
  const second = [ctx.doc.listeners.length, ctx.env.windowListeners.length, ctx.env.mediaListeners.length];
  const signal = ctx.fns.listeners.signal;
  ctx.fns.cleanup();
  assert.deepEqual([first, second, signal.aborted, ctx.fns.listeners], [[
    ["click", "click", "pointerover", "focusin", "pointerout", "focusout", "keydown"],
    ["popstate", "pagehide", "scroll", "resize", "hashchange", "beforeprint", "afterprint"],
    [[WIDE, "change"], [FLOATING, "change"], [DARK, "change"]],
  ], [7, 7, 3], true, null]);
});

const listenerOf = (ctx, type) => ctx.env.windowListeners.find((l) => l.type === type).fn;

test("render の keydown: Escape で参照プレビューを閉じ、言語メニューの代替が開いていれば閉じてフォーカスする", () => {
  const ctx = setup();
  ctx.doc.body.classList.add("mw-interlanguage-selector-disabled");
  const checkbox = el(ctx.doc, "input", { id: "p-lang-btn-checkbox" });
  checkbox.checked = true;
  ctx.doc.body.append(checkbox);
  ctx.fns.render();
  const prevented = [];
  const event = (key) => ({ key, preventDefault: () => prevented.push(key) });
  ctx.doc.dispatch("keydown", event("a"));
  const afterOther = [prevented.length, checkbox.clicks];
  ctx.doc.dispatch("keydown", event("Escape"));
  assert.deepEqual([afterOther, prevented, checkbox.clicks, ctx.doc.activeElement === checkbox], [[0, undefined], ["Escape"], 1, true]);
});

test("render の keydown: 言語メニューが閉じている・代替が無効なページでは Escape を奪わない", () => {
  const closed = setup();
  closed.doc.body.classList.add("mw-interlanguage-selector-disabled");
  const checkbox = el(closed.doc, "input", { id: "p-lang-btn-checkbox" });
  closed.doc.body.append(checkbox);
  closed.fns.render();
  const prevented = [];
  closed.doc.dispatch("keydown", { key: "Escape", preventDefault: () => prevented.push(1) });
  const plain = setup();
  const box = el(plain.doc, "input", { id: "p-lang-btn-checkbox" });
  box.checked = true;
  plain.doc.body.append(box);
  plain.fns.render();
  plain.doc.dispatch("keydown", { key: "Escape", preventDefault() { throw new Error("奪わない"); } });
  assert.deepEqual([prevented, box.clicks], [[], undefined]);
});

test("render の window listener: scroll は参照を閉じて位置を再計算し、resize は位置・目次・基本情報を再計算する", () => {
  const ctx = setup({ page: { infobox: true } });
  ctx.fns.render();
  ctx.env.flushFrames();
  listenerOf(ctx, "scroll")();
  const afterScroll = ctx.env.frames.length;
  ctx.env.flushFrames();
  listenerOf(ctx, "resize")();
  assert.deepEqual([afterScroll, ctx.env.frames.length], [1, 2]);
});

test("render の hashchange: 開閉済みの祖先を辿って目標を開く", () => {
  const ctx = setup({ page: { infobox: true } });
  ctx.fns.render();
  const target = el(ctx.doc, "span", { id: "t" });
  ctx.page.infobox.append(target);
  ctx.fns.modern.facts.open = false;
  ctx.env.location.hash = "#t";
  listenerOf(ctx, "hashchange")();
  assert.equal(ctx.fns.modern.facts.open, true);
});

test("render の印刷: 印刷の間だけ基本情報を開き、印刷後に元の開閉へ戻す。基本情報が無ければ何もしない", () => {
  const ctx = setup({ page: { infobox: true } });
  ctx.fns.render();
  ctx.fns.modern.facts.open = false;
  listenerOf(ctx, "beforeprint")();
  const during = ctx.fns.modern.facts.open;
  listenerOf(ctx, "afterprint")();
  const bare = setup();
  bare.fns.render();
  listenerOf(bare, "beforeprint")();
  listenerOf(bare, "afterprint")();
  assert.deepEqual([during, ctx.fns.modern.facts.open, bare.fns.modern.facts], [true, false, undefined]);
});

const mediaListener = (ctx, query) => ctx.env.mediaListeners.find((l) => l.query === query).fn;

test("render の画面幅の変化: 新レイアウトの境界では目次と未操作の基本情報を既定の開閉へ合わせる", () => {
  const ctx = setup({ page: { infobox: true } });
  ctx.fns.render();
  ctx.fns.contents.open = false;
  ctx.fns.modern.facts.open = false;
  ctx.env.media[WIDE] = true;
  mediaListener(ctx, WIDE)();
  assert.deepEqual([ctx.fns.contents.open, ctx.fns.modern.facts.open], [true, true]);
});

test("render の画面幅の変化: 利用者が基本情報を操作済みなら動かさず、もう一方の境界では目次の開閉を保つ", () => {
  const ctx = setup({ page: { infobox: true } });
  ctx.fns.render();
  ctx.fns.contents.open = false;
  ctx.fns.modern.facts.open = false;
  ctx.fns.modern.factsTouched = true;
  ctx.env.media[WIDE] = true;
  ctx.env.media[FLOATING] = true;
  mediaListener(ctx, FLOATING)();
  mediaListener(ctx, WIDE)();
  assert.deepEqual([ctx.fns.contents.open, ctx.fns.modern.facts.open], [true, false]);
});

test("render の画面幅の変化: 従来の浮動目次（新レイアウトOFF）では 1400px の境界で目次を合わせる", () => {
  const ctx = setup({ features: { readableLayout: false } });
  ctx.fns.render();
  ctx.fns.contents.open = false;
  ctx.env.media[FLOATING] = true;
  mediaListener(ctx, WIDE)();
  const untouched = ctx.fns.contents.open;
  mediaListener(ctx, FLOATING)();
  assert.deepEqual([untouched, ctx.fns.contents.open], [false, true]);
});

test("render の配色の変化: 自動テーマのときだけ再描画を予約する", () => {
  const auto = setup({ appearance: { theme: "auto" } });
  auto.fns.render();
  mediaListener(auto, DARK)();
  const fixed = setup({ appearance: { theme: "light" } });
  fixed.fns.render();
  mediaListener(fixed, DARK)();
  assert.deepEqual([auto.env.runners[0].calls, fixed.env.runners[0].calls], [["render"], []]);
});

test("render: 目次は新レイアウトの左レールへ入れ、サイトメニューは目次があり未固定なら閉じ、固定済みか目次が無ければ開く", () => {
  const withToc = setup();
  withToc.fns.render();
  const noToc = setup({ features: { stickyContents: false } });
  noToc.fns.render();
  const pinned = setup();
  pinned.page.nativeMenu.append(el(pinned.doc, "div", { id: "vector-main-menu-pinned-container", children: [el(pinned.doc, "div")] }));
  pinned.fns.render();
  const rail = withToc.fns.modern.rail;
  assert.deepEqual([
    withToc.fns.contents.parentElement === rail, withToc.fns.modern.siteMenu.open, noToc.fns.modern.siteMenu.open, pinned.fns.modern.siteMenu.open,
    withToc.fns.modern.hasContents, noToc.fns.modern.hasContents, pinned.fns.modern.menuPinned,
  ], [true, false, true, true, true, false, true]);
});

test("render: メニューの開閉は固定・目次の有無が変わったときだけ更新し、利用者の操作を上書きしない", () => {
  const ctx = setup();
  ctx.fns.render();
  ctx.fns.modern.siteMenu.open = true;
  ctx.fns.render();
  const kept = ctx.fns.modern.siteMenu.open;
  ctx.fns.features = WikipediaReader.mergeFeatures({ stickyContents: false });
  ctx.fns.render();
  assert.deepEqual([kept, ctx.fns.modern.siteMenu.open], [true, true]);
});

test("render: 基本情報の高さの測定を予約し、はみ出しが無ければ 0px を設定する", () => {
  const ctx = setup({ page: { infobox: true } });
  ctx.fns.render();
  assert.deepEqual([ctx.fns.modern.grid.style.values.get("--cpa-wiki-facts-overflow")[0], ctx.env.frames.length > 0], ["0px", true]);
});

test("syncFactsOverflow: 右列へ張り出す配置のときだけ、本文からはみ出す高さを切り上げて余白に設定する", () => {
  const ctx = setup({ page: { infobox: true } });
  ctx.fns.render();
  const { facts, content, grid } = ctx.fns.modern;
  facts.rect = { bottom: 1000.2 };
  content.rect = { bottom: 900 };
  ctx.env.styles.set(facts, { position: "absolute", marginBottom: "10px" });
  ctx.fns.syncFactsOverflow();
  const absolute = grid.style.values.get("--cpa-wiki-facts-overflow")[0];
  ctx.env.styles.set(facts, { position: "static", marginBottom: "10px" });
  ctx.fns.syncFactsOverflow();
  const flowing = grid.style.values.get("--cpa-wiki-facts-overflow")[0];
  ctx.env.styles.set(facts, { position: "absolute" });
  content.rect = { bottom: 5000 };
  ctx.fns.syncFactsOverflow();
  assert.deepEqual([absolute, flowing, grid.style.values.get("--cpa-wiki-facts-overflow")[0]], ["111px", "0px", "0px"]);
});

test("render: リンクプレビューOFFなら表示中の参照を閉じ、画像ビューアOFF・本文だけの表示なら開いた画像を閉じる", () => {
  const ctx = setup();
  ctx.fns.render();
  const note = el(ctx.doc, "li", { id: "cite_note-1", children: [el(ctx.doc, "span", { classes: ["reference-text"], text: "Ref" })] });
  const anchor = el(ctx.doc, "a");
  anchor.href = "https://ja.wikipedia.org/wiki/Test#cite_note-1";
  ctx.doc.body.append(note, anchor);
  const open = () => {
    ctx.fns.showReference(anchor);
    ctx.doc.canvasContext = { drawImage() {} };
    ctx.fns.openImage({ closest: () => null, complete: true, naturalWidth: 200, naturalHeight: 100, src: "https://upload.wikimedia.org/a.png", alt: "" }, anchor);
  };
  open();
  ctx.fns.render();
  const keptBoth = [ctx.fns.reference !== null, ctx.fns.imageDialog !== null];
  ctx.fns.features = WikipediaReader.mergeFeatures({ linkPreview: false });
  ctx.fns.render();
  const noPreview = [ctx.fns.reference, ctx.fns.imageDialog !== null];
  ctx.fns.features = WikipediaReader.mergeFeatures({ imageViewer: false });
  ctx.fns.render();
  const noViewer = ctx.fns.imageDialog;
  ctx.fns.features = WikipediaReader.mergeFeatures({});
  open();
  ctx.fns.appearance = WikipediaReader.normalizeAppearance({ articleStyle: "text" });
  ctx.fns.render();
  assert.deepEqual([keptBoth, noPreview, noViewer, ctx.fns.imageDialog], [[true, true], [null, true], null, null]);
});

test("cleanup: 付けた印と属性・スタイル・目次・レイアウトをすべて外す", () => {
  const ctx = setup({ features: { hideAppearance: true, narrowContent: true } });
  ctx.fns.render();
  ctx.fns.cleanup();
  const attrs = ["theme", "font", "heading-font", "links", "article-style"].map((name) => ctx.root.getAttribute(`data-cpa-wiki-${name}`));
  assert.deepEqual([ctx.classes(), attrs, ctx.doc.head.children.length, ctx.fns.contents, ctx.fns.modern, ctx.page.content.parentElement === ctx.page.inner], [[], [null, null, null, null, null], 0, null, null, true]);
});

const { StorageKeys, Actions } = require("./_load-actions");

test("起動: 保存値の購読と runner を登録し、保存値に従って開始・停止する", () => {
  const ctx = setup({ enabled: false });
  const [subscription] = ctx.env.subscriptions;
  subscription.onStored({ [StorageKeys.WIKIPEDIA_ENABLED]: true, [StorageKeys.WIKIPEDIA_FEATURES]: { linkPreview: false }, [StorageKeys.WIKIPEDIA_APPEARANCE]: { theme: "nord" } });
  const started = [ctx.fns.enabled, ctx.fns.features.linkPreview, ctx.fns.appearance.theme, [...ctx.env.runners[0].calls]];
  ctx.fns.render();
  subscription.onStored({ [StorageKeys.WIKIPEDIA_ENABLED]: false });
  assert.deepEqual([
    subscription.keys, subscription.applyAction === Actions.APPLY_WIKIPEDIA_CS, started,
    ctx.fns.enabled, ctx.env.runners[0].calls.slice(2), ctx.classes(),
  ], [
    [StorageKeys.WIKIPEDIA_ENABLED, StorageKeys.WIKIPEDIA_FEATURES, StorageKeys.WIKIPEDIA_APPEARANCE], true,
    [true, false, "nord", ["start", "render"]], false, ["stop"], [],
  ]);
});

test("起動: 保存値が true 以外なら有効にならない", () => {
  const ctx = setup({ enabled: false });
  ctx.env.subscriptions[0].onStored({ [StorageKeys.WIKIPEDIA_ENABLED]: "yes" });
  assert.deepEqual([ctx.fns.enabled, ctx.env.runners[0].calls], [false, ["stop"]]);
});

test("起動: popstate は有効なときだけ再描画を予約し、pagehide は bfcache 以外で runner を止める", () => {
  const ctx = setup({ enabled: false });
  const fire = (type, event) => ctx.env.windowListeners.find((l) => l.type === type).fn(event);
  fire("popstate");
  const disabled = [...ctx.env.runners[0].calls];
  ctx.fns.enabled = true;
  fire("popstate");
  fire("pagehide", { persisted: true });
  const persisted = [...ctx.env.runners[0].calls];
  fire("pagehide", { persisted: false });
  assert.deepEqual([disabled, persisted, ctx.env.runners[0].calls], [[], ["render"], ["render", "stop"]]);
});
