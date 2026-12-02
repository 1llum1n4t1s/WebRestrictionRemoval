"use strict";
// wikipedia-reader.js の部品（目次・目次の現在位置・画像の表示用 canvas・参照のプレビュー・言語メニューの代替）。
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadWikipediaReader, buildArticlePage, el, FakeText } = require("./_wikipedia-harness");

const P = "__cpa-wiki-";
const FLOATING = "(min-width: 1400px)";

const heading = (doc, tag, { id, headline, text, editsection, childId } = {}) => {
  const node = el(doc, tag, { id });
  if (headline !== undefined) node.append(el(doc, "span", { classes: ["mw-headline"], text: headline }));
  if (text !== undefined) node.append(new FakeText(text));
  if (editsection) node.append(el(doc, "span", { classes: ["mw-editsection"], text: editsection }));
  if (childId) node.append(el(doc, "span", { id: childId }));
  return node;
};

const setupContents = (headings, loadOptions = {}) => {
  const env = loadWikipediaReader(loadOptions);
  env.messages = { wikipediaContents: "Contents", wikipediaReference: "Reference", wikipediaImage: "Image" };
  const list = headings(env.doc);
  const page = buildArticlePage(env.doc, { headings: list });
  env.fns.listeners = new AbortController();
  return { env, doc: env.doc, page, fns: env.fns, list };
};
const tocShape = (fns) => fns.contents.children[1].children[0].children.map((li) => ({
  sub: li.classList.contains(`${P}toc-sub`), href: li.children[0].href, text: li.children[0].textContent,
}));

test("buildContents: 見出しから目次の折りたたみを作り、h3 は下位の印、リンクは id を符号化し、見出しに無い id は採番する", () => {
  const { fns, doc, list } = setupContents((d) => [
    heading(d, "h2", { id: "first", headline: "First" }),
    heading(d, "h3", { text: " Second ", editsection: "[edit]" }),
    heading(d, "h2", { childId: "inner id" }),
  ]);
  fns.buildContents();
  const [summary, nav] = fns.contents.children;
  assert.deepEqual({
    cls: fns.contents.className, summary: summary.textContent, label: nav.getAttribute("aria-label"), items: tocShape(fns),
    ids: list.map((h) => h.id), parent: fns.contents.parentElement === doc.body, html: doc.documentElement.classList.contains(`${P}contents`),
  }, {
    cls: `${P}toc`, summary: "Contents", label: "Contents",
    items: [
      { sub: false, href: "#first", text: "First" },
      { sub: true, href: `#${P}section-1`, text: "Second" },
      { sub: false, href: "#inner%20id", text: "" },
    ],
    ids: ["first", `${P}section-1`, ""], parent: true, html: true,
  });
});

test("buildContents: 採番する id が既存の id と重なれば、末尾に - を足して避ける", () => {
  const { fns, doc, list } = setupContents((d) => [heading(d, "h2", { headline: "A" })]);
  doc.body.append(el(doc, "div", { id: `${P}section-0` }));
  fns.buildContents();
  assert.equal(list[0].id, `${P}section-0-`);
});

test("buildContents: 表・ナビボックス・メタデータの中の見出しは目次に入れない", () => {
  const { fns, doc, page } = setupContents((d) => [heading(d, "h2", { id: "keep", headline: "Keep" })]);
  for (const cls of ["navbox", "metadata"]) {
    const box = el(doc, "div", { classes: [cls] });
    box.append(heading(doc, "h2", { id: cls, headline: cls }));
    page.article.append(box);
  }
  const table = el(doc, "table");
  table.append(heading(doc, "h3", { id: "intable", headline: "t" }));
  page.article.append(table);
  fns.buildContents();
  assert.deepEqual(tocShape(fns).map((item) => item.text), ["Keep"]);
});

test("buildContents: 見出しが無ければ目次を作らず、以前の目次と印を取り除く", () => {
  const { fns, doc, list } = setupContents((d) => [heading(d, "h2", { id: "a", headline: "A" })]);
  fns.buildContents();
  const old = fns.contents;
  list[0].remove();
  fns.buildContents();
  assert.deepEqual([fns.contents, old.isConnected, doc.documentElement.classList.contains(`${P}contents`)], [null, false, false]);
});

test("buildContents: 見出しが前回と同じなら目次を作り直さず、項目の見出し参照だけを新しい要素へ付け替える", () => {
  const { fns, page, list } = setupContents((d) => [heading(d, "h2", { id: "a", headline: "A" })]);
  fns.buildContents();
  const toc = fns.contents;
  const replacement = heading(page.article.ownerDocument, "h2", { id: "a", headline: "A" });
  list[0].remove();
  page.article.append(replacement);
  fns.buildContents();
  assert.deepEqual([fns.contents === toc, fns.contentsEntries[0].heading === replacement], [true, true]);
});

test("buildContents: 見出しが変わると作り直すが、利用者が閉じた状態は引き継ぐ（初期状態は画面幅の既定）", () => {
  const first = setupContents((d) => [heading(d, "h2", { id: "a", headline: "A" })], { media: { [FLOATING]: true } });
  first.fns.buildContents();
  const initial = first.fns.contents.open;
  first.fns.contents.open = false;
  first.page.article.append(heading(first.doc, "h2", { id: "b", headline: "B" }));
  first.fns.buildContents();
  const narrow = setupContents((d) => [heading(d, "h2", { id: "a", headline: "A" })]);
  narrow.fns.buildContents();
  assert.deepEqual([initial, first.fns.contents.open, tocShape(first.fns).length, narrow.fns.contents.open], [true, false, 2, false]);
});

test("buildContents: 記事から消えた見出しに自分が付けた id は外し、採番の記録も捨てる", () => {
  const { fns, list } = setupContents((d) => [heading(d, "h2", { headline: "A" }), heading(d, "h2", { id: "own", headline: "B" })]);
  fns.buildContents();
  const assigned = list[0];
  assigned.remove();
  fns.buildContents();
  assert.deepEqual([assigned.id, [...fns.assignedIds.keys()].includes(assigned), list[1].id], ["", false, "own"]);
});

test("buildContents: 項目を選ぶと、常設できない幅では目次を閉じ、常設できる幅では開いたままにする", () => {
  const closed = setupContents((d) => [heading(d, "h2", { id: "a", headline: "A" })]);
  closed.fns.buildContents();
  closed.fns.contents.open = true;
  closed.fns.contents.children[1].children[0].children[0].children[0].dispatch("click");
  const kept = setupContents((d) => [heading(d, "h2", { id: "a", headline: "A" })], { media: { [FLOATING]: true } });
  kept.fns.buildContents();
  kept.fns.contents.children[1].children[0].children[0].children[0].dispatch("click");
  assert.deepEqual([closed.fns.contents.open, kept.fns.contents.open], [false, true]);
});

test("buildContents: 目次の開閉（toggle）で現在位置の再計算を予約する", () => {
  const { env, fns } = setupContents((d) => [heading(d, "h2", { id: "a", headline: "A" })]);
  fns.buildContents();
  env.frames.length = 0;
  fns.contents.dispatch("toggle");
  assert.equal(env.frames.length, 1);
});

const positioned = (tops, options = {}) => {
  const ctx = setupContents((d) => tops.map((top, i) => {
    const h = heading(d, "h2", { id: `h${i}`, headline: `H${i}` });
    h.rect = { top, bottom: top + 20, left: 0, right: 0, width: 0, height: 20 };
    return h;
  }), options);
  ctx.fns.buildContents();
  ctx.links = ctx.fns.contentsEntries.map((entry) => entry.link);
  ctx.current = () => ctx.links.map((link) => link.getAttribute("aria-current"));
  ctx.env.frames.length = 0;
  return ctx;
};

test("scheduleContentsPosition: 画面上端の基準線（高さの2割・最大160px）以上にある最後の見出しの項目へ aria-current を付ける", () => {
  const ctx = positioned([-500, 100, 400]);
  ctx.fns.scheduleContentsPosition();
  ctx.env.flushFrames();
  assert.deepEqual(ctx.current(), [null, "location", null]);
});

test("scheduleContentsPosition: 基準線ちょうどの見出しは選ぶ。どれも届かなければ何も選ばない", () => {
  const edge = positioned([160, 161]);
  edge.fns.scheduleContentsPosition();
  edge.env.flushFrames();
  const none = positioned([161, 400]);
  none.fns.scheduleContentsPosition();
  none.env.flushFrames();
  assert.deepEqual([edge.current(), none.current()], [["location", null], [null, null]]);
});

test("scheduleContentsPosition: 選択が移ると前の項目から印を外す", () => {
  const ctx = positioned([-500, 100]);
  ctx.fns.scheduleContentsPosition();
  ctx.env.flushFrames();
  ctx.fns.contentsEntries[1].heading.rect = { top: 900, bottom: 920 };
  ctx.fns.scheduleContentsPosition();
  ctx.env.flushFrames();
  assert.deepEqual(ctx.current(), ["location", null]);
});

test("scheduleContentsPosition: 文書の最下部まで来たら、基準線に届いていなくても最後の項目を選ぶ", () => {
  const ctx = positioned([300, 500]);
  ctx.env.window.scrollY = 100;
  ctx.env.doc.documentElement.scrollHeight = 902;
  ctx.fns.scheduleContentsPosition();
  ctx.env.flushFrames();
  assert.deepEqual(ctx.current(), [null, "location"]);
});

test("scheduleContentsPosition: 最下部の判定は 2px の余裕まで。先頭（scrollY 0）では働かない", () => {
  const near = positioned([300, 500]);
  near.env.window.scrollY = 100;
  near.env.doc.documentElement.scrollHeight = 903;
  near.fns.scheduleContentsPosition();
  near.env.flushFrames();
  const top = positioned([300, 500]);
  top.env.doc.documentElement.scrollHeight = 0;
  top.fns.scheduleContentsPosition();
  top.env.flushFrames();
  assert.deepEqual([near.current(), top.current()], [[null, null], [null, null]]);
});

test("scheduleContentsPosition: 目次が無ければ予約せず、予約済みなら二重に予約しない", () => {
  const none = loadWikipediaReader();
  none.fns.scheduleContentsPosition();
  const ctx = positioned([0]);
  ctx.fns.scheduleContentsPosition();
  ctx.fns.scheduleContentsPosition();
  assert.deepEqual([none.frames.length, ctx.env.frames.length], [0, 1]);
});

test("scheduleContentsPosition: 実行時に目次が外れていれば何もしない", () => {
  const ctx = positioned([0]);
  ctx.fns.scheduleContentsPosition();
  ctx.fns.contents.remove();
  ctx.env.flushFrames();
  assert.deepEqual(ctx.current(), [null]);
});

const scrollable = (ctx, { navTop = 0, navBottom = 100, itemTop, itemBottom, overflowY = "auto", scrollHeight = 500, clientHeight = 100 }) => {
  const nav = ctx.fns.contents.children[1];
  nav.rect = { top: navTop, bottom: navBottom };
  nav.scrollHeight = scrollHeight;
  nav.clientHeight = clientHeight;
  nav.scrollTop = 0;
  ctx.env.styles.set(nav, { overflowY });
  ctx.links[0].rect = { top: itemTop, bottom: itemBottom };
  return nav;
};

test("scheduleContentsPosition: 開いた目次内で、選んだ項目が下にはみ出せば下へ、上にはみ出せば上へ目次内だけをスクロールする", () => {
  const down = positioned([0]);
  down.fns.contents.open = true;
  const navDown = scrollable(down, { itemTop: 300, itemBottom: 320 });
  down.fns.scheduleContentsPosition();
  down.env.flushFrames();
  const up = positioned([0]);
  up.fns.contents.open = true;
  const navUp = scrollable(up, { itemTop: -50, itemBottom: -30 });
  up.fns.scheduleContentsPosition();
  up.env.flushFrames();
  const inside = positioned([0]);
  inside.fns.contents.open = true;
  const navInside = scrollable(inside, { itemTop: 10, itemBottom: 90 });
  inside.fns.scheduleContentsPosition();
  inside.env.flushFrames();
  assert.deepEqual([navDown.scrollTop, navUp.scrollTop, navInside.scrollTop], [228, -58, 0]);
});

test("scheduleContentsPosition: 余白 8px の内側ちょうどの項目はスクロールしない", () => {
  const ctx = positioned([0]);
  ctx.fns.contents.open = true;
  const nav = scrollable(ctx, { itemTop: 8, itemBottom: 92 });
  ctx.fns.scheduleContentsPosition();
  ctx.env.flushFrames();
  assert.equal(nav.scrollTop, 0);
});

test("scheduleContentsPosition: 目次が閉じているか、スクロール領域が無ければスクロールしない", () => {
  const closed = positioned([0]);
  closed.fns.contents.open = false;
  const navClosed = scrollable(closed, { itemTop: 300, itemBottom: 320 });
  closed.fns.scheduleContentsPosition();
  closed.env.flushFrames();
  const hidden = positioned([0]);
  hidden.fns.contents.open = true;
  const navHidden = scrollable(hidden, { itemTop: 300, itemBottom: 320, overflowY: "visible" });
  hidden.fns.scheduleContentsPosition();
  hidden.env.flushFrames();
  const short = positioned([0]);
  short.fns.contents.open = true;
  const navShort = scrollable(short, { itemTop: 300, itemBottom: 320, scrollHeight: 100 });
  short.fns.scheduleContentsPosition();
  short.env.flushFrames();
  assert.deepEqual([navClosed.scrollTop, navHidden.scrollTop, navShort.scrollTop], [0, 0, 0]);
});

test("scheduleContentsPosition: 同じ項目のままなら再スクロールせず、reveal 指定があれば同じ項目でも追従する", () => {
  const ctx = positioned([0]);
  ctx.fns.contents.open = true;
  const nav = scrollable(ctx, { itemTop: 300, itemBottom: 320 });
  ctx.fns.scheduleContentsPosition();
  ctx.env.flushFrames();
  nav.scrollTop = 0;
  ctx.fns.scheduleContentsPosition();
  ctx.env.flushFrames();
  const unchanged = nav.scrollTop;
  ctx.fns.scheduleContentsPosition(true);
  ctx.env.flushFrames();
  assert.deepEqual([unchanged, nav.scrollTop], [0, 228]);
});

const imageSource = (extra = {}) => ({
  complete: true, naturalWidth: 800, naturalHeight: 400, currentSrc: "", src: "https://upload.wikimedia.org/a.png", alt: "Alt", ...extra,
});
const drawable = (env) => { const draws = []; env.doc.canvasContext = { drawImage: (...args) => draws.push(args) }; return draws; };

test("makeImageCanvas: 読み込み前・寸法 0・許可外の取得元の画像は作らない", () => {
  const env = loadWikipediaReader();
  drawable(env);
  const { makeImageCanvas } = env.fns;
  assert.deepEqual([
    makeImageCanvas(imageSource({ complete: false }), 100),
    makeImageCanvas(imageSource({ naturalWidth: 0 }), 100),
    makeImageCanvas(imageSource({ naturalHeight: 0 }), 100),
    makeImageCanvas(imageSource({ src: "http://upload.wikimedia.org/a.png" }), 100),
    makeImageCanvas(imageSource({ src: "https://example.com/a.png" }), 100),
    makeImageCanvas(imageSource({ src: "https://evilwikipedia.org/a.png" }), 100),
    makeImageCanvas(imageSource({ src: "not a url" }), 100),
  ], [null, null, null, null, null, null, null]);
});

test("makeImageCanvas: upload・thumb・各言語版 wikipedia.org の https 画像は許可し、currentSrc を src より優先する", () => {
  const env = loadWikipediaReader();
  drawable(env);
  const { makeImageCanvas } = env.fns;
  const sources = [
    imageSource({ src: "https://thumb.wikimedia.org/a.png" }),
    imageSource({ src: "https://ja.wikipedia.org/a.png" }),
    imageSource({ src: "https://example.com/a.png", currentSrc: "https://upload.wikimedia.org/b.png" }),
    imageSource({ src: "https://upload.wikimedia.org/a.png", currentSrc: "https://example.com/b.png" }),
  ];
  assert.deepEqual(sources.map((s) => makeImageCanvas(s, 100) !== null), [true, true, true, false]);
});

test("makeImageCanvas: 長辺を上限へ縮めた寸法で描き、元より大きくはしない", () => {
  const env = loadWikipediaReader();
  const draws = drawable(env);
  const big = env.fns.makeImageCanvas(imageSource(), 400);
  const small = env.fns.makeImageCanvas(imageSource({ naturalWidth: 50, naturalHeight: 30 }), 400);
  assert.deepEqual([[big.width, big.height], [small.width, small.height], draws.map((d) => d.slice(1))], [[400, 200], [50, 30], [[0, 0, 400, 200], [0, 0, 50, 30]]]);
});

test("makeImageCanvas: role と aria-label（alt、無ければ既定の文言）を付ける", () => {
  const env = loadWikipediaReader();
  env.messages = { wikipediaImage: "Image" };
  drawable(env);
  const withAlt = env.fns.makeImageCanvas(imageSource(), 100);
  const noAlt = env.fns.makeImageCanvas(imageSource({ alt: "" }), 100);
  assert.deepEqual([withAlt.getAttribute("role"), withAlt.getAttribute("aria-label"), noAlt.getAttribute("aria-label")], ["img", "Alt", "Image"]);
});

test("makeImageCanvas: 2D コンテキストが得られない・描画が失敗するときは null", () => {
  const none = loadWikipediaReader();
  const failing = loadWikipediaReader();
  failing.doc.canvasContext = { drawImage: () => { throw new Error("tainted"); } };
  assert.deepEqual([none.fns.makeImageCanvas(imageSource(), 100), failing.fns.makeImageCanvas(imageSource(), 100)], [null, null]);
});

const referencePage = (options = {}) => {
  const env = loadWikipediaReader(options);
  env.messages = { wikipediaReference: "Reference" };
  const { doc } = env;
  const note = el(doc, "li", { id: "cite_note-1", children: [el(doc, "span", { classes: ["reference-text"], text: "  Source text  " })] });
  doc.body.append(note);
  const anchor = el(doc, "a");
  anchor.href = `${env.location.origin}${env.location.pathname}#cite_note-1`;
  anchor.rect = { left: 40, bottom: 100, top: 80 };
  doc.body.append(anchor);
  const asides = () => doc.body.children.filter((child) => child.tagName === "ASIDE");
  return { env, doc, fns: env.fns, anchor, note, asides };
};

test("showReference: 同じページの脚注リンクなら、本文だけを role=note の aside に出し、リンクの下へ置く", () => {
  const { fns, anchor, asides } = referencePage();
  fns.showReference(anchor);
  const [aside] = asides();
  assert.deepEqual([aside.className, aside.getAttribute("role"), aside.getAttribute("aria-label"), aside.textContent, aside.style.left, aside.style.top, fns.referenceAnchor === anchor], [`${P}reference`, "note", "Reference", "Source text", "40px", "108px", true]);
});

test("showReference: 表示位置は画面の端から 8px 内側へ収め、本文は 1800 文字までに切る", () => {
  const { fns, anchor, note, asides } = referencePage();
  anchor.rect = { left: -50, bottom: 5000, top: 0 };
  note.children[0].textContent = "x".repeat(2000);
  fns.showReference(anchor);
  const [aside] = asides();
  assert.deepEqual([aside.style.left, aside.style.top, aside.textContent.length], ["8px", "792px", 1800]);
});

test("showReference: 同じリンクを続けて指しても作り直さず、隠す予約だけを取り消す", () => {
  const { env, fns, anchor, asides } = referencePage();
  fns.showReference(anchor);
  const [first] = asides();
  fns.showReference(anchor);
  assert.deepEqual([asides().length, asides()[0] === first, env.timeouts.length], [1, true, 0]);
});

test("showReference: 別のリンクへ移ると前のプレビューを閉じて差し替える", () => {
  const { doc, env, fns, anchor, asides } = referencePage();
  fns.showReference(anchor);
  const other = el(doc, "a");
  other.href = anchor.href;
  other.rect = { left: 10, bottom: 10, top: 0 };
  doc.body.append(other);
  fns.showReference(other);
  assert.deepEqual([asides().length, fns.referenceAnchor === other, env.timeouts.length], [1, true, 0]);
});

test("showReference: 別ページ・別オリジン・別クエリ・ハッシュ無し・壊れた URL・壊れた符号化はプレビューしない", () => {
  const { fns, doc, asides } = referencePage();
  const make = (href) => { const a = el(doc, "a"); a.href = href; doc.body.append(a); return a; };
  const base = "https://ja.wikipedia.org/wiki/Test";
  for (const href of ["https://ja.wikipedia.org/wiki/Other#cite_note-1", "https://en.wikipedia.org/wiki/Test#cite_note-1", `${base}?x=1#cite_note-1`, base, "::bad", `${base}#%E0%A4%A`]) {
    fns.showReference(make(href));
  }
  assert.equal(asides().length, 0);
});

test("showReference: 脚注・参照文でない要素、存在しない id、本文が空の脚注はプレビューしない", () => {
  const { fns, doc, asides } = referencePage();
  doc.body.append(el(doc, "div", { id: "plain", text: "text" }));
  doc.body.append(el(doc, "li", { id: "cite_note-empty", children: [el(doc, "span", { classes: ["reference-text"], text: "  " })] }));
  const make = (hash) => { const a = el(doc, "a"); a.href = `https://ja.wikipedia.org/wiki/Test#${hash}`; doc.body.append(a); return a; };
  for (const hash of ["plain", "missing", "cite_note-empty"]) fns.showReference(make(hash));
  assert.equal(asides().length, 0);
});

test("showReference: .reference-text を持たない脚注は、その要素自身の文字列を出す", () => {
  const { fns, doc, asides } = referencePage();
  doc.body.append(el(doc, "li", { id: "cite_note-2", text: " Plain note " }));
  const a = el(doc, "a");
  a.href = "https://ja.wikipedia.org/wiki/Test#cite_note-2";
  doc.body.append(a);
  fns.showReference(a);
  assert.equal(asides()[0].textContent, "Plain note");
});

test("showReference: プレビューにポインターが載っている間は閉じず、外れたら閉じる", () => {
  const { env, fns, anchor, asides } = referencePage();
  fns.showReference(anchor);
  const [aside] = asides();
  fns.onReferenceLeave({ target: anchor });
  aside.dispatch("pointerenter");
  const cancelled = env.timeouts[0].cancelled;
  const stillShown = asides().length;
  aside.dispatch("pointerleave");
  assert.deepEqual([env.timeouts[0].ms, cancelled, stillShown, asides().length, fns.reference], [180, true, 1, 0, null]);
});

test("showReference: リンクが外れていれば表示位置の計算でプレビューを閉じる", () => {
  const { fns, anchor, asides } = referencePage();
  fns.showReference(anchor);
  anchor.remove();
  fns.positionReference();
  assert.deepEqual([asides().length, fns.reference], [0, null]);
});

const languagePage = (checked = false) => {
  const env = loadWikipediaReader();
  const { doc } = env;
  doc.body.classList.add("mw-interlanguage-selector-disabled");
  const sticky = el(doc, "button", { id: "p-lang-btn-sticky-header" });
  const checkbox = el(doc, "input", { id: "p-lang-btn-checkbox" });
  checkbox.checked = checked;
  const menu = el(doc, "div", { id: "p-lang-btn", children: [checkbox] });
  menu.rect = { top: 300 };
  const stickyHeader = el(doc, "div", { id: "vector-sticky-header" });
  stickyHeader.rect = { height: 50 };
  doc.body.append(sticky, menu, stickyHeader);
  env.window.scrollY = 1000;
  const event = { target: sticky, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
  return { env, doc, fns: env.fns, sticky, checkbox, event };
};

test("onLanguageFallback: 固定ヘッダーの言語ボタンを押すと標準メニューへスクロールして開き、イベントは止める", () => {
  const { env, fns, checkbox, event } = languagePage();
  fns.onLanguageFallback(event);
  assert.deepEqual([event.prevented, event.stopped, env.scrolls, checkbox.ownerDocument.activeElement === checkbox, checkbox.clicks], [true, true, [{ top: 1234, behavior: "instant" }], true, 1]);
});

test("onLanguageFallback: 標準メニューが既に開いていれば、クリックし直さない", () => {
  const { fns, checkbox, event } = languagePage(true);
  fns.onLanguageFallback(event);
  assert.equal(checkbox.clicks, undefined);
});

test("onLanguageFallback: 固定ヘッダーが無ければ余白だけを引いてスクロールする", () => {
  const { env, fns, doc, event } = languagePage();
  doc.getElementById("vector-sticky-header").remove();
  fns.onLanguageFallback(event);
  assert.deepEqual(env.scrolls, [{ top: 1284, behavior: "instant" }]);
});

test("onLanguageFallback: 言語セレクターが有効なページ・別の場所のクリック・チェックボックス無し/無効では何もしない", () => {
  const enabledSelector = languagePage();
  enabledSelector.doc.body.classList.remove("mw-interlanguage-selector-disabled");
  enabledSelector.fns.onLanguageFallback(enabledSelector.event);
  const elsewhere = languagePage();
  elsewhere.event.target = elsewhere.checkbox;
  elsewhere.fns.onLanguageFallback(elsewhere.event);
  const missing = languagePage();
  missing.checkbox.remove();
  missing.fns.onLanguageFallback(missing.event);
  const disabled = languagePage();
  disabled.checkbox.disabled = true;
  disabled.fns.onLanguageFallback(disabled.event);
  const all = [enabledSelector, elsewhere, missing, disabled];
  assert.deepEqual(all.map((c) => [c.event.prevented, c.env.scrolls.length]), [[false, 0], [false, 0], [false, 0], [false, 0]]);
});
