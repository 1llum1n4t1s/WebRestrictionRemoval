"use strict";
// wikipedia-reader.js の新レイアウト（buildModernLayout / restoreModernLayout / revealHashTarget）。
// 実ノードを組み込み先へ移し、解除時に元の位置へ戻す契約を、偽の記事ページで確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadWikipediaReader, buildArticlePage, el } = require("./_wikipedia-harness");

const WIDE = "(min-width: 1000px)";

const setup = (pageOptions = {}, loadOptions = {}) => {
  const env = loadWikipediaReader(loadOptions);
  env.messages = { wikipediaSiteMenu: "Menu", wikipediaArticleInfo: "Info", wikipediaDisplaySettings: "Display" };
  const page = buildArticlePage(env.doc, pageOptions);
  return { env, page, fns: env.fns, doc: env.doc };
};
const orderOf = (parent) => parent.children.map((child) => child.className || child.id || child.tagName);

test("buildModernLayout: 必須の部品が欠けたページ（別スキン・題名なし）は何も組み込まない", () => {
  const skin = setup({ skin: false });
  skin.fns.buildModernLayout();
  const titleless = setup();
  titleless.page.titlebar.children[0].remove();
  titleless.fns.buildModernLayout();
  assert.deepEqual([skin.fns.modern, titleless.fns.modern, skin.doc.documentElement.classList.contains("__cpa-wiki-modern")], [null, null, false]);
});

test("buildModernLayout: 殻を作り、ヘッダー・お知らせ・メニュー・本文・フッターの実ノードを移して印を付ける", () => {
  const { page, fns, doc } = setup({ description: "A thing" });
  fns.buildModernLayout();
  const shell = page.inner.children.at(-1);
  const [topbar, notices, grid, footer] = shell.children;
  const menu = grid.children[0].children[0];
  assert.deepEqual({
    shell: shell.className, parts: shell.children.map((c) => c.className),
    topbar: topbar.children, notices: notices.children, footer: footer.children, grid: grid.children.map((c) => c.className || c.id),
    menu: [menu.className, menu.children[0].textContent, menu.children[1]],
    html: doc.documentElement.classList.contains("__cpa-wiki-modern"),
  }, {
    shell: "__cpa-wiki-shell", parts: ["__cpa-wiki-topbar", "__cpa-wiki-notices", "__cpa-wiki-reading-grid", "__cpa-wiki-footer"],
    topbar: [page.header], notices: [page.siteNotice], footer: [page.footer], grid: ["__cpa-wiki-rail", "content"],
    menu: ["__cpa-wiki-site-menu", "Menu", page.nativeMenu], html: true,
  });
});

test("buildModernLayout: 元の位置にはコメントの目印を残し、2回目の呼び出しは何も変えない", () => {
  const { page, fns } = setup();
  fns.buildModernLayout();
  const state = fns.modern;
  const movedCount = state.moves.length;
  const shellCount = page.inner.children.length;
  fns.buildModernLayout();
  assert.deepEqual([fns.modern === state, state.moves.length, page.inner.children.length, page.container.children[0] === page.inner], [true, movedCount, shellCount, true]);
  assert.equal(state.moves.every(({ anchor }) => anchor.nodeType === 8 && anchor.textContent === "vuora-article-position"), true);
});

test("buildModernLayout: 説明文は題名バーの直後に独自ノードとして置き、題名バーが無ければ先頭に置く", () => {
  const withBar = setup({ description: " Short text " });
  withBar.fns.buildModernLayout();
  const bar = withBar.page.titlebar;
  const afterBar = bar.parentElement.children[bar.parentElement.children.indexOf(bar) + 1];
  const noBar = setup({ description: "Lead" });
  noBar.page.titlebar.className = "renamed";
  noBar.fns.buildModernLayout();
  assert.deepEqual([
    afterBar.className, afterBar.children[0].className, afterBar.children[0].textContent,
    orderOf(noBar.page.content)[0],
  ], ["__cpa-wiki-article-header", "__cpa-wiki-description", " Short text ".trim(), "renamed"]);
});

test("buildModernLayout: 説明文が無ければ見出しノードを作らない", () => {
  const { fns } = setup();
  fns.buildModernLayout();
  assert.equal(fns.modern.header, undefined);
});

test("buildModernLayout: 基本情報は導入部の元の位置の折りたたみへ入れ、開閉は画面幅の既定に従う", () => {
  const wide = setup({ infobox: true }, { media: { [WIDE]: true } });
  wide.fns.buildModernLayout();
  const narrow = setup({ infobox: true });
  narrow.fns.buildModernLayout();
  const facts = wide.page.article.children[0];
  assert.deepEqual([
    facts.className.includes("__cpa-wiki-facts"), facts.children[0].textContent, facts.children[1] === wide.page.infobox,
    wide.fns.modern.facts.open, narrow.fns.modern.facts.open,
  ], [true, "Info", true, true, false]);
});

test("buildModernLayout: 項目/値だけの基本情報はコンパクト、結合セルや別の形は元の表のまま", () => {
  const rowsOf = (...rows) => [{ rows: rows.map((cells) => ({ cells })) }];
  const th = { tagName: "TH", rowSpan: 1, colSpan: 1 };
  const td = { tagName: "TD", rowSpan: 1, colSpan: 1 };
  const compactOf = (tBodies) => {
    const { page, fns } = setup({ infobox: true });
    page.infobox.tBodies = tBodies;
    fns.buildModernLayout();
    return fns.modern.facts.classList.contains("__cpa-wiki-facts-compact");
  };
  assert.deepEqual([
    compactOf(rowsOf([th, td])),
    compactOf(rowsOf([th, td], [{ ...th, colSpan: 1 }])),
    compactOf(rowsOf([th, { ...td, colSpan: 2 }])),
    compactOf(rowsOf([th, { ...td, rowSpan: 2 }])),
    compactOf(rowsOf([td, td])),
    compactOf(rowsOf([th, td, td])),
    compactOf([]),
  ], [true, true, false, false, false, false, false]);
});

test("buildModernLayout: ナビボックス内の表は基本情報として扱わない", () => {
  const { page, fns } = setup({ infobox: true });
  const navbox = el(page.article.ownerDocument, "div", { classes: ["navbox"] });
  page.article.append(navbox);
  navbox.append(page.infobox);
  fns.buildModernLayout();
  assert.equal(fns.modern.facts, undefined);
});

test("buildModernLayout: 基本情報の見出しを押すと利用者が操作したと記録する", () => {
  const { fns } = setup({ infobox: true });
  fns.buildModernLayout();
  const summary = fns.modern.facts.children[0];
  summary.dispatch("click");
  assert.equal(fns.modern.factsTouched, true);
});

test("buildModernLayout: 右の表示パネルは閉じた折りたたみへ移し、基本情報があれば本文と目の大きさを監視する", () => {
  const withBoth = setup({ infobox: true });
  withBoth.fns.buildModernLayout();
  const bare = setup({ appearance: false });
  bare.fns.buildModernLayout();
  const display = withBoth.fns.modern.display;
  assert.deepEqual([
    display.className, display.children[0].textContent, display.children[1] === withBoth.page.appearanceNav,
    withBoth.env.observers.length, withBoth.env.observers[0].targets.map((t) => t.target) .length,
    bare.fns.modern.display, bare.env.observers.length,
  ], ["__cpa-wiki-display", "Display", true, 1, 2, undefined, 0]);
});

test("buildModernLayout: 左メニューが無いページではサイトメニューを作らない", () => {
  const { page, fns } = setup({ menu: false });
  fns.buildModernLayout();
  assert.deepEqual([fns.modern.siteMenu, fns.modern.rail.children.length, page.footer.parentElement.className], [undefined, 0, "__cpa-wiki-footer"]);
});

test("buildModernLayout: 記事が差し替わったら古い殻を戻して作り直し、別スキンに変わったら戻すだけで作らない", () => {
  const replaced = setup();
  replaced.fns.buildModernLayout();
  const first = replaced.fns.modern;
  const nextArticle = el(replaced.doc, "div", { classes: ["mw-parser-output"] });
  replaced.page.article.parentElement.replaceChildren(nextArticle);
  replaced.fns.buildModernLayout();
  const reskinned = setup();
  reskinned.fns.buildModernLayout();
  reskinned.doc.body.className = "ns-0 action-view";
  reskinned.fns.buildModernLayout();
  assert.deepEqual([
    replaced.fns.modern !== first && replaced.fns.modern.article === nextArticle, first.shell.isConnected,
    reskinned.fns.modern, reskinned.doc.documentElement.classList.contains("__cpa-wiki-modern"),
  ], [true, false, null, false]);
});

test("buildModernLayout: 組み込む前にフォーカスしていた要素へ、組み込み後もフォーカスを戻す", () => {
  const { page, fns, doc } = setup();
  const link = el(doc, "a");
  page.article.append(link);
  link.focus();
  doc.activeElement = link;
  fns.buildModernLayout();
  assert.equal(doc.activeElement, link);
});

test("restoreModernLayout: 組み込んでいなければ何もしない", () => {
  const { fns, doc } = setup();
  fns.restoreModernLayout();
  assert.equal(doc.documentElement.classList.contains("__cpa-wiki-modern"), false);
});

test("restoreModernLayout: 移した実ノードを元の親・元の順序へ戻し、殻と独自ノードと印を消す", () => {
  const { page, fns, doc } = setup({ description: "d", infobox: true });
  const before = {
    body: orderOf(doc.body), inner: orderOf(page.inner), content: orderOf(page.content), article: orderOf(page.article),
  };
  fns.buildModernLayout();
  fns.restoreModernLayout();
  assert.deepEqual({
    body: orderOf(doc.body), inner: orderOf(page.inner), content: orderOf(page.content), article: orderOf(page.article),
    modern: fns.modern, html: doc.documentElement.classList.contains("__cpa-wiki-modern"),
  }, { ...before, modern: null, html: false });
});

test("restoreModernLayout: 基本情報の監視を止め、予約済みの測定を取り消す", () => {
  const { env, fns } = setup({ infobox: true });
  fns.buildModernLayout();
  const state = fns.modern;
  state.factsFrame = 7;
  env.frames[6] = { fn() {} };
  fns.restoreModernLayout();
  assert.deepEqual([env.observers[0].connected, env.frames[6].cancelled, state.shell.isConnected], [false, true, false]);
});

test("restoreModernLayout: 移動先にサイトが後から足したノードも元の位置へ戻す", () => {
  const { fns, doc } = setup();
  fns.buildModernLayout();
  const lateNotice = el(doc, "div", { id: "late" });
  fns.modern.shell.children[1].append(lateNotice);
  fns.restoreModernLayout();
  assert.deepEqual(orderOf(doc.body), ["vector-header-container", "vector-sitenotice-container", "late", "mw-page-container", "footer"]);
});

test("restoreModernLayout: 元の位置の目印をサイトが消していれば、実ノードを元の親の末尾へ戻す", () => {
  const { page, fns } = setup();
  fns.buildModernLayout();
  fns.modern.moves.find((move) => move.node === page.content).anchor.remove();
  fns.restoreModernLayout();
  assert.deepEqual([page.content.parentElement === page.inner, page.content.isConnected], [true, true]);
});

test("restoreModernLayout: サイトがページ全体を作り直していたら、殻の中の古いノードは戻さず捨てる", () => {
  const { page, fns, doc } = setup();
  fns.buildModernLayout();
  page.container.remove();
  doc.body.append(el(doc, "div", { classes: ["mw-page-container"] }));
  fns.restoreModernLayout();
  assert.deepEqual([page.header.isConnected, page.footer.isConnected], [false, false]);
});

test("restoreModernLayout: 同じ id のノードをサイトが別に作っていれば、古い実ノードは戻さない", () => {
  const { page, fns, doc } = setup();
  fns.buildModernLayout();
  const replacement = el(doc, "footer", { id: "footer" });
  doc.body.append(replacement);
  page.inner.remove();
  fns.restoreModernLayout();
  assert.equal(page.footer.isConnected, false);
});

test("restoreModernLayout: 解除前にフォーカスしていた要素にフォーカスを戻す", () => {
  const { page, fns, doc } = setup();
  fns.buildModernLayout();
  const link = el(doc, "a");
  page.article.append(link);
  doc.activeElement = link;
  link.focus = () => { link.refocused = true; };
  fns.restoreModernLayout();
  assert.equal(link.refocused, true);
});

test("revealHashTarget: ハッシュが無い・壊れた符号化・存在しない id・殻の外の要素では何も開かない", () => {
  const cases = ["", "#%E0%A4%A", "#missing", "#outside"];
  const results = cases.map((hash) => {
    const { fns, doc } = setup({}, { url: `https://ja.wikipedia.org/wiki/Test${hash}` });
    const outside = el(doc, "details", { children: [el(doc, "p", { id: "outside" })] });
    doc.body.append(outside);
    fns.buildModernLayout();
    fns.revealHashTarget();
    return outside.open;
  });
  assert.deepEqual(results, [false, false, false, false]);
});

test("revealHashTarget: 組み込んでいなければ開かない", () => {
  const { fns } = setup({}, { url: "https://ja.wikipedia.org/wiki/Test#x" });
  assert.doesNotThrow(() => fns.revealHashTarget());
});

test("revealHashTarget: 目標が閉じた折りたたみの中なら、祖先をすべて開いて目標までスクロールする", () => {
  const { fns, doc, page } = setup({ infobox: true }, { url: "https://ja.wikipedia.org/wiki/Test#%41bc" });
  fns.buildModernLayout();
  const target = el(doc, "span", { id: "Abc" });
  page.infobox.append(target);
  fns.modern.facts.open = false;
  fns.revealHashTarget();
  assert.deepEqual([fns.modern.facts.open, target.scrolled], [true, [{ block: "start" }]]);
});

test("revealHashTarget: 祖先がすべて開いていればスクロールしない", () => {
  const { fns, doc, page } = setup({ infobox: true }, { url: "https://ja.wikipedia.org/wiki/Test#t" });
  fns.buildModernLayout();
  const target = el(doc, "span", { id: "t" });
  page.infobox.append(target);
  fns.modern.facts.open = true;
  fns.revealHashTarget();
  assert.equal(target.scrolled, undefined);
});
