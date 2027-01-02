"use strict";

/**
 * YouTube 以外の動画に出す「動画ガンマ補正」「動画の回転」の操作チップ（isolated world）。
 *
 * 動画の上にポインターを置くと、動画の左上にチップが出る（動画から離れるとすぐ、動画の上でもしばらく動かさないと消える）。
 *   - ガンマ値のスライダーと、現在値の表示（押すと 1.0 に戻す）。値は全タブ共通で保存する。
 *   - 左へ 90°・右へ 90°・元に戻す。ポインターを置いた動画だけを回し、保存しない。
 *
 * 再生速度・PiP（video-tools.js）とゲーム画面拡大（video-crop.js）のチップが出る設定のときは、その下の段に置く。
 * チップはシャドウ DOM（closed）の中に置く（サイトの CSS・スクリプトの影響を受けず、こちらもサイトへ影響しない）。
 * 全画面表示中は全画面の要素の中へ移して、全画面でも使えるようにする。
 *
 * 有効化: ポップアップの設定（videoGammaEnabled / videoRotateEnabled、どちらも既定 OFF）が ON の項目だけを出す。
 *   YouTube の動画ページは youtube-video-adjust.js が共通オーバーレイに出すため、ここでは扱わない
 *   （そのオーバーレイが出ないショート・ミニプレーヤー・チャンネルページなどと、埋め込みプレーヤー（iframe）は対象）。
 *
 * 二重実行防止: `window.__cpaVideoAdjustOverlayRunning` フラグで同一フレーム内の重複起動を弾く。
 */

(() => {
  if (window.__cpaVideoAdjustOverlayRunning === true) return;
  window.__cpaVideoAdjustOverlayRunning = true;
  if (!chrome?.runtime?.id) return;

  const Adjust = globalThis.__cpaVideoAdjust;
  const Chip = globalThis.__cpaOverlayChip;
  const { videoBox } = globalThis.__cpaCrop;
  const youtubeTop = window === window.top && /(^|\.)youtube\.com$/.test(location.hostname);
  /** 上端からの位置（1 段目・2 段目・3 段目）。 */
  const ROWS = [8, 48, 84];
  /** YouTube（ショート・ミニプレーヤーなど）は自身のボタンが上端にあるので、その下に置く。 */
  const YOUTUBE_TOP = 72;

  let state = null;
  let enabled = false;
  let host = null;
  let chip = null;
  let gamma = null;
  let groups = null;
  let labels = [];
  let chipVideo = null;
  let hovering = false;
  let hideTimer = 0;
  let pointer = null;
  let stopPointer = null;
  let checkScheduled = false;

  function makeGroup(text, controls) {
    const label = Chip.createLabel(text);
    labels.push(label);
    const group = Chip.setStyle(document.createElement("div"), Chip.SURFACE);
    group.append(label, ...controls);
    return group;
  }

  function ensureHost() {
    if (host) return;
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
    gamma = Adjust.createGammaControl();
    gamma.slider.tabIndex = -1;
    Chip.setStyle(gamma.slider, { flex: "none", width: "100px", margin: "0 4px", "accent-color": Chip.TEXT, cursor: "pointer" });
    Chip.styleButton(gamma.reset, { "min-width": "46px", "font-variant-numeric": "tabular-nums" });
    groups = {
      gamma: makeGroup(Adjust.i18n("videoGammaSubLabel", "Gamma value"), [gamma.slider, gamma.reset]),
      rotate: makeGroup(Adjust.i18n("videoRotateName", "Rotate video"), Adjust.createRotateButtons(() => chipVideo).map((button) => Chip.styleButton(button))),
    };
    chip.append(groups.gamma, groups.rotate);
  }

  function mountHost() {
    ensureHost();
    Chip.mountHost(host);
  }

  function updateChip() {
    if (!chip || !state) return;
    gamma.setValue(state.gammaValue);
    groups.gamma.style.setProperty("display", state.gamma ? "flex" : "none");
    groups.rotate.style.setProperty("display", state.rotate ? "flex" : "none");
  }

  function topOffset(width) {
    if (youtubeTop) return YOUTUBE_TOP;
    if (state.tools) return width < Chip.NARROW_WIDTH ? ROWS[2] : ROWS[1];
    return state.crop ? ROWS[1] : ROWS[0];
  }

  function placeChip() {
    if (!chip || !chipVideo) return;
    const box = Chip.placementBox(chipVideo, videoBox);
    const left = Math.max(8, Math.min(Math.max(box.left, 0) + 8, window.innerWidth - 120));
    const right = Math.min(box.left + box.width, window.innerWidth) - 8;
    for (const label of labels) label.style.setProperty("display", box.width < Chip.NARROW_WIDTH ? "none" : "");
    chip.style.setProperty("top", `${Math.max(8, Math.min(box.top + topOffset(box.width), window.innerHeight - 44))}px`);
    chip.style.setProperty("left", `${left}px`);
    chip.style.setProperty("max-width", `${Math.max(112, right - left)}px`);
  }

  function showChip(video) {
    mountHost();
    chipVideo = video;
    updateChip();
    placeChip();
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
    hideTimer = 0;
    hovering = false;
    chip?.style.setProperty("display", "none");
    chipVideo = null;
  }

  /** YouTube で、共通オーバーレイが操作を出している動画。 */
  function isHandledByYouTube(video) {
    return Boolean(video.closest(".html5-video-player")?.querySelector(".__cpa-ypc-overlay"));
  }

  function check() {
    checkScheduled = false;
    if (!enabled || hovering || gamma?.isDragging()) return;
    const video = pointer && Chip.videoAt(pointer.x, pointer.y, videoBox);
    if (video && !(youtubeTop && isHandledByYouTube(video))) showChip(video);
    else if (chipVideo) hideChip();
  }

  function onPointer(position) {
    if (!chrome?.runtime?.id) {
      disable();
      return;
    }
    pointer = position;
    if (checkScheduled) return;
    checkScheduled = true;
    requestAnimationFrame(check);
  }

  /** チャット欄などの自動スクロールも届くので、スライダーを動かしている間は隠さない（隠すと操作が途切れる）。 */
  function onScroll() {
    if (!gamma?.isDragging()) hideChip();
  }

  function onFullscreenChange() {
    if (!host) return;
    const parent = host.parentNode;
    const dragging = gamma.isDragging();
    mountHost();
    placeChip();
    if (host.parentNode !== parent && dragging) {
      discardChip();
      window.__cpaVideoGamma?.preview(state.gammaValue);
      return;
    }
    if (host.parentNode === parent || !chipVideo) return;
    hovering = false;
    scheduleHide();
  }

  function enable() {
    if (enabled) return;
    enabled = true;
    stopPointer = Chip.watchPointer(onPointer);
    document.addEventListener("fullscreenchange", onFullscreenChange, true);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  }

  function disable() {
    if (!enabled) return;
    enabled = false;
    stopPointer();
    document.removeEventListener("fullscreenchange", onFullscreenChange, true);
    window.removeEventListener("scroll", onScroll, true);
    discardChip();
  }

  function discardChip() {
    hideChip();
    host?.remove();
    host = null;
    chip = null;
    gamma = null;
    groups = null;
    labels = [];
  }

  Adjust.watchSettings((next) => {
    state = next;
    if (state.gamma || state.rotate) enable();
    else disable();
    updateChip();
  });
})();
