"use strict";

/**
 * 画像ガンマ補正・画像の回転（isolated world、全 http(s) ページの全フレーム）。
 *
 * 画像の上にポインターを置くと、画像の左下に操作チップが出る（画像から離れるとすぐ、画像の上でもしばらく動かさないと消える）。
 *   - ガンマ: 値は全タブ共通で保存し、動画のガンマ値とは別に持つ。1.0 以外のときだけ、一定以上の大きさの画像へ印を付け、
 *     image-adjust.css が SVG filter を当てる（印だけなので、サイトの inline style には触らない）。サイト自身の filter がある画像は
 *     CSS が負けるので、その filter の後ろへ補正を足した値を Web Animations で当てる。
 *   - 回転: ポインターを置いた画像だけを 90 度ずつ回し、画像の枠に収める。保存せず、別の画像へ差し替わったら戻す。
 *
 * X のように、透明な img の直前の要素へ背景として画像を描くサイトのため、その要素（背景の相方）も一緒に扱う。
 * 有効化: imageGammaEnabled / imageRotateEnabled（どちらも既定 OFF）。両方 OFF の間はページに何も加えない。
 * チップの見た目は overlay-chip.js、操作部品は video-adjust-core.js、filter の組み立ては video-gamma.js と共有する。
 */

(() => {
  if (window.__cpaImageAdjustRunning === true) return;
  window.__cpaImageAdjustRunning = true;
  if (!chrome?.runtime?.id) return;

  const Adjust = globalThis.__cpaVideoAdjust;
  const Chip = globalThis.__cpaOverlayChip;
  const MARK = "data-cpa-image-gamma";
  const FILTER_ID = "__cpa-image-gamma";
  const HOST_ID = "__cpa-image-gamma-svg";
  /** 補正する画像の最小の辺。アイコンやロゴの色は変えない。 */
  const MIN_SIDE = 100;
  const SETTINGS = Object.freeze({
    gamma: StorageKeys.IMAGE_GAMMA_ENABLED,
    gammaValue: StorageKeys.IMAGE_GAMMA_VALUE,
    rotate: StorageKeys.IMAGE_ROTATE_ENABLED,
  });

  for (const animation of document.getAnimations?.() ?? []) if (animation.id === FILTER_ID) animation.cancel();
  for (const element of document.querySelectorAll?.(`[${MARK}]`) ?? []) element.removeAttribute(MARK);
  document.getElementById(HOST_ID)?.remove();

  /** gammaValue は表示中の値（スライダーで試している値を含む）、savedGamma は保存済みの値。 */
  const state = { gamma: false, gammaValue: VideoGamma.DEFAULT, rotate: false };
  let savedGamma = VideoGamma.DEFAULT;

  function backdropOf(img) {
    const previous = img.previousElementSibling;
    if (!previous?.style?.backgroundImage?.includes("url(") || previous.tagName === "IMG") return null;
    const near = (prop) => Math.abs(previous[prop] - img[prop]) <= 2;
    return previous.offsetParent === img.offsetParent && ["offsetLeft", "offsetTop", "offsetWidth", "offsetHeight"].every(near) ? previous : null;
  }

  function partsOf(img) {
    const backdrop = backdropOf(img);
    return backdrop ? [img, backdrop] : [img];
  }

  /** 印を付けた画像 → 印を付けた要素。DOM から外れた画像は大きさ 0 の通知で外れる。 */
  const marked = new Map();
  /** サイト自身の filter がある要素 → それに補正を足したアニメーション。 */
  const layered = new Map();
  /** アニメーション → 当てている値（同じ値の setKeyframes を避ける）。 */
  const layeredValues = new WeakMap();
  /** サイトの filter が後から変わる（ホバーで明るさを変えるなど）ので、読み直す間隔（ミリ秒）。 */
  const REFRESH_MS = 1000;
  let refreshTimer = 0;
  let sizeObserver = null;
  let watched = null;
  let treeObserver = null;
  let scanFrame = 0;
  let filterValue = null;

  function unmark(img) {
    for (const part of marked.get(img) ?? []) {
      part.removeAttribute(MARK);
      layered.get(part)?.cancel();
      layered.delete(part);
    }
    marked.delete(img);
  }

  /** サイト自身の filter に CSS が負けている要素へ、その filter を残したまま補正を足す。サイトの !important には勝てない。 */
  function layer(parts) {
    for (const part of parts) layered.get(part)?.cancel();
    const filters = parts.map((part) => getComputedStyle(part).filter);
    parts.forEach((part, i) => {
      const site = filters[i];
      if (!site || site.includes(FILTER_ID)) {
        layered.delete(part);
        return;
      }
      const value = `${site === "none" ? "" : `${site} `}url("#${FILTER_ID}")`;
      let animation = layered.get(part);
      if (!animation) {
        animation = part.animate({ filter: [value, value] }, { id: FILTER_ID, duration: 1, fill: "both" });
        layered.set(part, animation);
      } else if (layeredValues.get(animation) !== value) animation.effect.setKeyframes({ filter: [value, value] });
      layeredValues.set(animation, value);
      animation.finish();
    });
  }

  function refresh() {
    if (!chrome.runtime?.id) stop();
    else if (!document.hidden) layer([...marked.values()].flat());
  }

  function mark(img) {
    if (img.isContentEditable) {
      unmark(img);
      return;
    }
    const parts = partsOf(img);
    const before = marked.get(img);
    if (before?.length === parts.length && before.every((part, i) => part === parts[i])) return;
    unmark(img);
    for (const part of parts) part.setAttribute(MARK, "");
    marked.set(img, parts);
    layer(parts);
  }

  function ensureFilter() {
    let host = document.getElementById(HOST_ID);
    if (host && filterValue === state.gammaValue) return;
    if (!host) {
      host = document.createElement("div");
      host.id = HOST_ID;
      host.setAttribute("aria-hidden", "true");
      host.style.cssText = "position:absolute!important;left:-9999px!important;top:-9999px!important;width:0!important;height:0!important;overflow:hidden!important;pointer-events:none!important;";
      (document.body && !document.body.isContentEditable ? document.body : document.documentElement).append(host);
    }
    host.replaceChildren(window.__cpaVideoGamma.buildFilter(state.gammaValue, FILTER_ID));
    filterValue = state.gammaValue;
  }

  function scan() {
    ensureFilter();
    for (const img of document.getElementsByTagName("img")) {
      if (!watched.has(img)) {
        watched.add(img);
        sizeObserver.observe(img);
      } else if (marked.has(img)) mark(img);
    }
  }

  function scheduleScan() {
    if (!chrome.runtime?.id) stop();
    else if (treeObserver && !scanFrame) {
      scanFrame = requestAnimationFrame(() => {
        scanFrame = 0;
        scan();
      });
    }
  }

  function updateGamma() {
    if (!state.gamma || VideoGamma.isUnity(state.gammaValue)) {
      stopGamma();
      return;
    }
    if (!treeObserver) {
      watched = new WeakSet();
      sizeObserver = new ResizeObserver((entries) => {
        for (const { target } of entries) {
          if (Math.min(target.offsetWidth, target.offsetHeight) >= MIN_SIDE) mark(target);
          else unmark(target);
        }
      });
      treeObserver = new MutationObserver(scheduleScan);
      treeObserver.observe(document.documentElement, { childList: true, subtree: true });
      refreshTimer = setInterval(refresh, REFRESH_MS);
    }
    scan();
  }

  function stopGamma() {
    treeObserver?.disconnect();
    sizeObserver?.disconnect();
    treeObserver = sizeObserver = watched = null;
    clearInterval(refreshTimer);
    if (scanFrame) cancelAnimationFrame(scanFrame);
    scanFrame = 0;
    for (const img of [...marked.keys()]) unmark(img);
    document.getElementById(HOST_ID)?.remove();
    filterValue = null;
  }

  /** 回した画像 → { angle, source, parts: 要素 → 元の inline 値と自分が当てた値（crop-core.js の record） }。 */
  const rotated = new Map();
  let fitObserver = null;

  /** 大きさ・画質・形式だけを表すクエリ。name は X の画像（name=small など）のように、大きさを表す値のときだけ。 */
  const VARIANT_QUERY = /^(?:(?:w|h|width|height|size|sz|format|fm|q|quality|dpr)=.*|name=(?:\d+x\d+|thumb|tiny|small|medium|large|orig))$/i;

  /** 画像の出どころ。サイズ違いへの差し替えでは変わらない。 */
  function sourceOf(img) {
    const [path, query = ""] = (img.currentSrc || img.src).split("#")[0].split(/\?(.*)/s);
    return path + "?" + query.split("&").filter((part) => !VARIANT_QUERY.test(part)).join("&");
  }

  /** サイトがあとから書き換えた値は残す。 */
  function restorePart(element, record) {
    for (const prop of Object.keys(record.applied)) globalThis.__cpaCrop.revertInline(element, record, prop);
    globalThis.__cpaCrop.persistInline(element, "image", record);
  }

  function restore(img) {
    const record = rotated.get(img);
    if (!record) return;
    for (const [element, saved] of record.parts) restorePart(element, saved);
    rotated.delete(img);
    fitObserver?.unobserve(img);
  }

  function fit(img, record) {
    const parts = partsOf(img);
    for (const [element, saved] of record.parts) {
      if (parts.includes(element)) continue;
      restorePart(element, saved);
      record.parts.delete(element);
    }
    const contained = /^(contain|scale-down)$/.test(getComputedStyle(img).objectFit);
    const scale = VideoRotate.fitScale(img.offsetWidth, img.offsetHeight,
      contained ? img.naturalWidth : NaN, contained ? img.naturalHeight : NaN, record.angle, globalThis.__cpaCrop.frameSize(img));
    for (const element of parts) {
      if (!record.parts.has(element)) record.parts.set(element, { saved: {}, applied: {} });
      const saved = record.parts.get(element);
      globalThis.__cpaCrop.writeInline(element, saved, "rotate", record.angle + "deg");
      globalThis.__cpaCrop.writeInline(element, saved, "scale", String(scale));
      globalThis.__cpaCrop.persistInline(element, "image", saved);
    }
  }

  function rotate(op) {
    const img = chipImage;
    if (!img?.isConnected || !state.rotate) return;
    for (const other of [...rotated.keys()]) if (!other.isConnected) restore(other);
    const angle = VideoRotate.nextAngle(rotated.get(img)?.angle ?? 0, op);
    if (angle === 0) {
      restore(img);
      return;
    }
    let record = rotated.get(img);
    if (!record) {
      record = { angle, source: sourceOf(img), parts: new Map() };
      rotated.set(img, record);
      fitObserver ??= new ResizeObserver((entries) => {
        for (const { target } of entries) if (rotated.has(target)) fit(target, rotated.get(target));
      });
      fitObserver.observe(img);
    }
    record.angle = angle;
    fit(img, record);
  }

  function stopRotate() {
    for (const img of [...rotated.keys()]) restore(img);
    fitObserver?.disconnect();
    fitObserver = null;
  }

  let listening = false;
  let host = null;
  let chip = null;
  let gamma = null;
  let groups = null;
  let labels = [];
  let chipImage = null;
  let hovering = false;
  let stopPointer = null;
  let checkScheduled = false;
  let hideTimer = 0;
  let pointer = null;

  function makeGroup(text, controls) {
    const label = Chip.createLabel(text);
    labels.push(label);
    const group = Chip.setStyle(document.createElement("div"), Chip.SURFACE);
    group.append(label, ...controls);
    return group;
  }

  function buildChip() {
    ({ host, chip } = Chip.createChip({ "flex-wrap": "wrap", gap: "6px", width: "max-content" }, {
      onEnter() {
        hovering = true;
        clearTimeout(hideTimer);
      },
      onLeave() {
        hovering = false;
        scheduleHide();
      },
    }));
    Chip.setStyle(host, { margin: "0", padding: "0", border: "0", background: "none", overflow: "visible" });
    gamma = Adjust.createGammaControl({
      action: Actions.IMAGE_GAMMA_SET_VALUE,
      preview: (value) => {
        if (!listening) return;
        state.gammaValue = VideoGamma.clampValue(value);
        if (treeObserver && !VideoGamma.isUnity(state.gammaValue)) ensureFilter();
        else updateGamma();
      },
    });
    gamma.slider.tabIndex = -1;
    Chip.setStyle(gamma.slider, { flex: "none", width: "100px", margin: "0 4px", "accent-color": Chip.TEXT, cursor: "pointer" });
    Chip.styleButton(gamma.reset, { "min-width": "46px", "font-variant-numeric": "tabular-nums" });
    const name = Adjust.i18n("imageRotateName", "Rotate image");
    groups = {
      gamma: makeGroup(Adjust.i18n("videoGammaSubLabel", "Gamma value"), [gamma.slider, gamma.reset]),
      rotate: makeGroup(name, Adjust.createRotateButtons(undefined, { rotate, name }).map((button) => Chip.styleButton(button))),
    };
    chip.append(groups.gamma, groups.rotate);
  }

  /** 画像の枠。回した画像は見かけの矩形が縮むので、同じ中心で回す前の大きさに直す。 */
  function frameOf(img) {
    const rect = img.getBoundingClientRect();
    if (!rotated.has(img)) return rect;
    const width = img.offsetWidth;
    const height = img.offsetHeight;
    return { left: rect.left + (rect.width - width) / 2, top: rect.top + (rect.height - height) / 2, width, height };
  }

  function updateChip() {
    if (!chip) return;
    gamma.setValue(savedGamma);
    groups.gamma.style.setProperty("display", state.gamma ? "flex" : "none");
    groups.rotate.style.setProperty("display", state.rotate ? "flex" : "none");
  }

  /** チップを、画像と同じ最前面の層へ置く。 */
  function placeHost(img) {
    const full = document.fullscreenElement;
    const layer = img.closest("dialog:modal, [popover]:popover-open");
    const inLayer = layer !== null && !(full && layer.contains(full));
    if (!inLayer) {
      Chip.mountHost(host);
      host.removeAttribute("popover");
      return;
    }
    if (host.parentNode !== layer) layer.append(host);
    host.setAttribute("popover", "manual");
    if (!host.matches(":popover-open")) host.showPopover();
  }

  function showChip(img) {
    if (!host) buildChip();
    placeHost(img);
    if (chipImage !== img) updateChip();
    chipImage = img;
    const box = frameOf(img);
    const left = Math.max(8, Math.min(Math.max(box.left, 0) + 8, window.innerWidth - 240));
    const right = Math.min(box.left + box.width, window.innerWidth) - 8;
    for (const label of labels) label.style.setProperty("display", box.width < Chip.NARROW_WIDTH ? "none" : "");
    const bottom = window.innerHeight - (box.top + box.height) + 8;
    chip.style.setProperty("bottom", Math.max(8, Math.min(bottom, window.innerHeight - 44)) + "px");
    chip.style.setProperty("left", left + "px");
    chip.style.setProperty("max-width", Math.max(160, right - left) + "px");
    chip.style.setProperty("display", "flex");
    scheduleHide();
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (gamma?.isDragging()) scheduleHide();
      else hideChip();
    }, Chip.HIDE_DELAY_MS);
  }

  function hideChip() {
    clearTimeout(hideTimer);
    hovering = false;
    chipImage = null;
    chip?.style.setProperty("display", "none");
    if (host?.hasAttribute("popover")) host.remove();
  }

  /** チップを捨て、確定していないガンマ値を保存済みの値へ戻す。 */
  function discardChip() {
    hideChip();
    host?.remove();
    host = chip = gamma = groups = null;
    labels = [];
    state.gammaValue = savedGamma;
  }

  /** 不透明な背景で、下の画像を隠している要素。透明な間のホバー用の覆いは数えない。 */
  function hides(element) {
    if (!element.checkVisibility({ opacityProperty: true })) return false;
    const { backgroundColor: color, opacity } = getComputedStyle(element);
    return Number(opacity) === 1 && color !== "transparent" && !color.startsWith("rgba(") && !color.includes("/");
  }

  /**
   * X の新しい画面のように、画像を inert の枠に入れ、隣のリンクで覆うサイトの画像。inert の中は elementsFromPoint に出ない。
   * モーダルの後ろで inert になったページ全体の画像を拾わないよう、親の枠をほぼ埋める画像だけにする。
   */
  function inertImageIn(parent) {
    if (parent === document.body || parent === document.documentElement) return null;
    const img = parent.querySelector(":scope > [inert] img");
    if (!img || img.closest("[inert]").querySelector("video")) return null;
    const box = frameOf(img);
    const outer = parent.getBoundingClientRect();
    const inside = pointer.x >= box.left && pointer.x <= box.left + box.width && pointer.y >= box.top && pointer.y <= box.top + box.height;
    return inside && Chip.isLargeEnough(img, box) && box.width >= outer.width * 0.9 && box.height >= outer.height * 0.9 ? img : null;
  }

  /** ポインターの下の、十分な大きさの画像。動画の下にある画像（ポスターなど）には出さない。 */
  function imageUnderPointer() {
    for (const element of document.elementsFromPoint(pointer.x, pointer.y)) {
      if (element.tagName === "VIDEO") return null;
      if (element.tagName !== "IMG") {
        const inner = inertImageIn(element);
        if (inner) return inner;
        if (hides(element)) return null;
        continue;
      }
      if (element.isContentEditable) return null;
      if (Chip.isLargeEnough(element, frameOf(element))) return element;
    }
    return null;
  }

  function check() {
    checkScheduled = false;
    if (!listening || hovering || gamma?.isDragging()) return;
    const img = pointer && imageUnderPointer();
    if (img) showChip(img);
    else if (chipImage) hideChip();
  }

  function onPointer(position) {
    if (!chrome.runtime?.id) {
      stop();
      return;
    }
    pointer = position;
    if (checkScheduled) return;
    checkScheduled = true;
    requestAnimationFrame(check);
  }

  function onScroll() {
    if (!gamma?.isDragging()) hideChip();
  }

  /** 全画面の切り替えではスライダーのドラッグが途切れるため、チップごと作り直す。 */
  function onFullscreenChange() {
    discardChip();
    updateGamma();
  }

  function onVisibilityChange() {
    if (!chrome.runtime?.id) stop();
  }

  function onLoad({ target }) {
    if (target?.tagName !== "IMG") return;
    const record = rotated.get(target);
    if (record) {
      if (record.source === sourceOf(target)) fit(target, record);
      else restore(target);
    }
    if (treeObserver) scheduleScan();
  }

  const LISTENERS = [["scroll", onScroll], ["fullscreenchange", onFullscreenChange], ["visibilitychange", onVisibilityChange], ["load", onLoad]];

  function stop() {
    if (listening) {
      listening = false;
      stopPointer();
      for (const [type, listener] of LISTENERS) document.removeEventListener(type, listener, true);
    }
    discardChip();
    stopGamma();
    stopRotate();
  }

  function apply() {
    if (!state.gamma && !state.rotate) {
      stop();
      return;
    }
    if (!listening) {
      listening = true;
      stopPointer = Chip.watchPointer(onPointer);
      for (const [type, listener] of LISTENERS) document.addEventListener(type, listener, { capture: true, passive: true });
    }
    if (!state.rotate) stopRotate();
    updateGamma();
    updateChip();
  }

  /** 初回取得より先に届いた変更通知を、古い初回値で上書きしない。 */
  const updated = new Set();

  function assign(name, value) {
    if (name !== "gammaValue") {
      state[name] = value === true;
      if (name === "gamma" && !state.gamma) discardChip();
      return;
    }
    savedGamma = VideoGamma.clampValue(value ?? VideoGamma.DEFAULT);
    if (!gamma?.isDragging()) state.gammaValue = savedGamma;
  }

  function receive(patch) {
    if (Object.keys(patch).length === 0) return;
    for (const [name, value] of Object.entries(patch)) {
      updated.add(name);
      assign(name, value);
    }
    apply();
  }

  function readSettings() {
    chrome.storage.local.get(Object.values(SETTINGS)).then((stored) => {
      for (const [name, key] of Object.entries(SETTINGS)) if (!updated.has(name)) assign(name, stored[key]);
      apply();
    }).catch(() => { });
  }

  chrome.runtime.onMessage.addListener((request, sender) => {
    if (!SenderCheck.isFromBackground(sender) || request?.action !== Actions.APPLY_IMAGE_ADJUST_CS) return;
    const { gamma: on, gammaValue, rotate: rotating } = request.data ?? {};
    const patch = {};
    if (typeof on === "boolean") patch.gamma = on;
    if (Number.isFinite(gammaValue)) patch.gammaValue = gammaValue;
    if (typeof rotating === "boolean") patch.rotate = rotating;
    receive(patch);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    receive(Object.fromEntries(Object.entries(SETTINGS).filter(([, key]) => key in changes).map(([name, key]) => [name, changes[key].newValue])));
  });
  window.addEventListener("pagehide", (event) => { if (!event.persisted) stop(); });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    if (!chrome.runtime?.id) {
      stop();
      return;
    }
    updated.clear();
    readSettings();
  });

  readSettings();
})();
