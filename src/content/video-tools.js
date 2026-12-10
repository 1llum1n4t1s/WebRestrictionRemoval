"use strict";

/**
 * 動画の再生速度とピクチャー・イン・ピクチャー（isolated world）。
 *
 * YouTube 以外のサイトの動画にポインターを置くと、動画の左上にチップが出る（しばらく動かさないと消える）。
 *   - 「−」「＋」: 再生速度を 1 段階ずつ下げる・上げる（0.25〜4 倍）
 *   - 速度の表示: 押すと 1 倍に戻す
 *   - 「PiP」: ピクチャー・イン・ピクチャーに切り替える（対応していない・禁止されている動画では出さない）
 *
 * 保存: しない。再生速度は `video.playbackRate` に直接書くだけで、拡張側では記録しない（サイトが動画を
 *   差し替えたときなどに 1 倍へ戻すことがある）。外部通信もしない。
 *
 * チップはシャドウ DOM（closed）の中に置く（サイトの CSS・スクリプトの影響を受けず、こちらもサイトへ
 * 影響しない）。全画面表示中は全画面の要素の中へ移して、全画面でも使えるようにする。
 *
 * 有効化: 独立したマスタートグル `videoToolsEnabled`（既定 OFF）。YouTube 本体のページは YouTube 自身の
 *   再生速度・画質の操作があるため扱わない（YouTube の埋め込みプレーヤー（iframe）は対象）。
 *
 * 二重実行防止: `window.__cpaVideoToolsRunning` フラグで同一フレーム内の重複起動を弾く。
 */

(() => {
  if (window.__cpaVideoToolsRunning === true) return;
  window.__cpaVideoToolsRunning = true;
  if (!chrome?.runtime?.id) return;
  // YouTube 本体は YouTube 自身の操作があるので扱わない。
  if (window === window.top && /(^|\.)youtube\.com$/.test(location.hostname)) return;

  /** これより小さい動画（広告のサムネイル・アイコン等）にはチップを出さない。 */
  const MIN_WIDTH = 240;
  const MIN_HEIGHT = 135;
  /** これより狭い動画では、チップを 1 段下げて、右上のゲーム画面拡大のチップと重ならないようにする。 */
  const NARROW_WIDTH = 420;
  /** ポインターが動画の上で止まってから、チップを消すまでの時間（ミリ秒）。 */
  const HIDE_DELAY_MS = 2500;
  const FONT = '500 13px / 1 Roboto, system-ui, sans-serif';
  /** 再生速度の段階（小さい順）。 */
  const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
  const STORAGE_KEY = StorageKeys.VIDEO_TOOLS_ENABLED;

  let enabled = false;
  let host = null;
  let shadow = null;
  let chip = null;
  let parts = null;
  let chipVideo = null;
  let hideTimer = 0;
  let pointer = null;
  let checkScheduled = false;

  function i18n(key, fallback) {
    try {
      const message = chrome?.i18n?.getMessage?.(key);
      if (message) return message;
    } catch { /* context 失効時は既定文言 */ }
    return fallback;
  }

  // ---------- 再生速度 ----------

  /** 現在の速度から 1 段階上（direction=1）／下（-1）の速度。端ではそのまま。段階の間にいるときは近いほうへ寄せる。 */
  function stepRate(current, direction) {
    const rate = Number.isFinite(current) && current > 0 ? current : 1;
    // 段階の外（サイトや他の拡張が設定した値）からは、逆向きに動かさず現在の値のまま。
    if (direction > 0) return RATES.find((value) => value > rate + 1e-6) ?? Math.max(rate, RATES[RATES.length - 1]);
    for (let i = RATES.length - 1; i >= 0; i--) if (RATES[i] < rate - 1e-6) return RATES[i];
    return Math.min(rate, RATES[0]);
  }

  function formatRate(rate) {
    const value = Math.round(rate * 100) / 100;
    return `${value}x`;
  }

  function setRate(video, rate) {
    try {
      video.playbackRate = rate;
    } catch { /* 範囲外・サイト側の制限は無視する */ }
  }

  // ---------- PiP ----------

  function pipSupported(video) {
    return typeof video.requestPictureInPicture === "function"
      && document.pictureInPictureEnabled !== false
      && video.disablePictureInPicture !== true;
  }

  async function togglePip(video) {
    try {
      if (document.pictureInPictureElement === video) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch { /* ユーザー操作外・サイトの禁止・DRM 等で拒否されたときは何もしない */ }
    updateChip();
  }

  // ---------- チップ ----------

  function setStyle(element, styles) {
    for (const [name, value] of Object.entries(styles)) element.style.setProperty(name, value);
    return element;
  }

  function makeButton(onClick) {
    const button = setStyle(document.createElement("button"), {
      flex: "none", height: "28px", "min-width": "28px", padding: "0 8px", border: "0", "border-radius": "14px",
      background: "transparent", color: "#ffffff", font: FONT, "white-space": "nowrap", cursor: "pointer",
    });
    button.type = "button";
    // クリックでフォーカスを奪わない（奪うとスペース・矢印などのサイトのキー操作がこのボタンへ向かう）。
    button.tabIndex = -1;
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  function ensureHost() {
    if (host) return;
    host = setStyle(document.createElement("div"), {
      position: "fixed", left: "0", top: "0", width: "0", height: "0", "z-index": "2147483647", "pointer-events": "none",
    });
    shadow = host.attachShadow({ mode: "closed" });
    chip = setStyle(document.createElement("div"), {
      position: "fixed", display: "none", "align-items": "center", gap: "2px", padding: "4px", "border-radius": "18px",
      background: "rgba(18, 18, 18, 0.88)", "pointer-events": "auto", "user-select": "none",
    });
    parts = {
      down: makeButton(() => { if (chipVideo) { setRate(chipVideo, stepRate(chipVideo.playbackRate, -1)); updateChip(); } }),
      rate: makeButton(() => { if (chipVideo) { setRate(chipVideo, 1); updateChip(); } }),
      up: makeButton(() => { if (chipVideo) { setRate(chipVideo, stepRate(chipVideo.playbackRate, 1)); updateChip(); } }),
      pip: makeButton(() => { if (chipVideo) void togglePip(chipVideo); }),
    };
    parts.down.textContent = "−";
    parts.up.textContent = "+";
    parts.rate.style.setProperty("min-width", "48px");
    parts.rate.style.setProperty("font-variant-numeric", "tabular-nums");
    chip.append(parts.down, parts.rate, parts.up, parts.pip);
    // チップ上の操作が、動画のプレーヤーの再生切り替えやショートカットへ届かないようにする。
    for (const type of ["pointerdown", "pointerup", "click", "dblclick", "keydown", "keyup", "contextmenu"]) {
      chip.addEventListener(type, (event) => event.stopPropagation());
    }
    // チップの上にポインターがある間は消さない。
    chip.addEventListener("pointerenter", () => clearTimeout(hideTimer));
    chip.addEventListener("pointerleave", () => {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hideChip, HIDE_DELAY_MS);
    });
    shadow.append(chip);
  }

  /** 全画面表示中は全画面の要素の中へ移す（外に置いたままだと全画面では見えない）。 */
  function mountHost() {
    ensureHost();
    const full = document.fullscreenElement;
    const parent = full && full.tagName !== "VIDEO" ? full : document.documentElement;
    if (host.parentNode !== parent) parent.append(host);
  }

  function updateChip() {
    if (!parts || !chipVideo) return;
    const rate = chipVideo.playbackRate;
    const set = (el, text, title) => {
      if (text !== null && el.textContent !== text) el.textContent = text;
      el.title = title;
      el.setAttribute("aria-label", title);
    };
    set(parts.down, null, i18n("vtSlower", "Slower"));
    set(parts.up, null, i18n("vtFaster", "Faster"));
    set(parts.rate, formatRate(rate), i18n("vtResetTitle", "Playback speed. Click to return to 1x"));
    parts.rate.style.setProperty("font-weight", Math.abs(rate - 1) < 1e-6 ? "500" : "700");
    const inPip = document.pictureInPictureElement === chipVideo;
    set(parts.pip, i18n("vtPip", "PiP"), inPip ? i18n("vtPipExitTitle", "Leave picture-in-picture") : i18n("vtPipTitle", "Show this video in a floating window (picture-in-picture)"));
    parts.pip.setAttribute("aria-pressed", String(inPip));
    parts.pip.style.setProperty("background", inPip ? "#ffffff" : "transparent");
    parts.pip.style.setProperty("color", inPip ? "#0f0f0f" : "#ffffff");
    parts.pip.style.setProperty("display", pipSupported(chipVideo) ? "" : "none");
  }

  function placeChip() {
    if (!chip || !chipVideo) return;
    const rect = chipVideo.getBoundingClientRect();
    const left = Math.max(rect.left, 0);
    // 幅の狭い動画では、右上のゲーム画面拡大のチップ（video-crop.js）と重なるので、1 段下げる。
    const offset = rect.width < NARROW_WIDTH ? 44 : 8;
    chip.style.setProperty("top", `${Math.max(8, Math.min(rect.top + offset, window.innerHeight - 44))}px`);
    chip.style.setProperty("left", `${Math.max(8, Math.min(left + 8, window.innerWidth - 120))}px`);
  }

  function showChip(video) {
    mountHost();
    chipVideo = video;
    updateChip();
    placeChip();
    chip.style.setProperty("display", "flex");
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideChip, HIDE_DELAY_MS);
  }

  function hideChip() {
    clearTimeout(hideTimer);
    hideTimer = 0;
    chip?.style.setProperty("display", "none");
    chipVideo = null;
  }

  // ---------- ポインターの追従 ----------

  /** ポインターが乗っている、十分な大きさの動画（重なるときは小さいほう）。 */
  function videoUnderPointer() {
    if (!pointer) return null;
    let best = null;
    for (const video of document.getElementsByTagName("video")) {
      const rect = video.getBoundingClientRect();
      if (rect.width < MIN_WIDTH || rect.height < MIN_HEIGHT) continue;
      if (pointer.x < rect.left || pointer.x > rect.right || pointer.y < rect.top || pointer.y > rect.bottom) continue;
      if (!best || rect.width * rect.height < best.area) best = { video, area: rect.width * rect.height };
    }
    return best?.video ?? null;
  }

  function check() {
    checkScheduled = false;
    if (!enabled) return;
    const video = videoUnderPointer();
    if (video) showChip(video);
  }

  function onPointerMove(event) {
    if (!chrome?.runtime?.id) {
      disable();
      return;
    }
    pointer = { x: event.clientX, y: event.clientY };
    if (checkScheduled) return;
    checkScheduled = true;
    requestAnimationFrame(check);
  }

  function onFullscreenChange() {
    if (!host) return;
    mountHost();
    placeChip();
  }

  /** 速度の変更（サイト側の操作・ショートカットを含む）をチップの表示へ反映する。 */
  function onRateChange(event) {
    if (chipVideo && event.target === chipVideo) updateChip();
  }

  /** PiP の出入りをチップの表示へ反映する。 */
  function onPipChange() {
    updateChip();
  }

  // ---------- 有効化 / 無効化 ----------

  function enable() {
    if (enabled) return;
    enabled = true;
    document.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
    document.addEventListener("fullscreenchange", onFullscreenChange, true);
    document.addEventListener("ratechange", onRateChange, true);
    document.addEventListener("enterpictureinpicture", onPipChange, true);
    document.addEventListener("leavepictureinpicture", onPipChange, true);
    window.addEventListener("scroll", hideChip, { capture: true, passive: true });
  }

  function disable() {
    const wasEnabled = enabled;
    enabled = false;
    if (wasEnabled) {
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("fullscreenchange", onFullscreenChange, true);
      document.removeEventListener("ratechange", onRateChange, true);
      document.removeEventListener("enterpictureinpicture", onPipChange, true);
      document.removeEventListener("leavepictureinpicture", onPipChange, true);
      window.removeEventListener("scroll", hideChip, true);
    }
    hideChip();
    host?.remove();
    host = null;
    shadow = null;
    chip = null;
    parts = null;
  }

  async function load() {
    if (!chrome.runtime?.id) {
      disable();
      return;
    }
    try {
      const stored = await chrome.storage.local.get(STORAGE_KEY);
      if (stored[STORAGE_KEY] === true) enable();
      else disable();
    } catch {
      disable();
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(STORAGE_KEY in changes)) return;
    void load();
  });
  // background からの即時通知（操作したタブへ storage の変更通知より先に届く）。
  chrome.runtime.onMessage.addListener((req, sender) => {
    if (!SenderCheck.isFromBackground(sender)) return;
    if (req?.action !== Actions.APPLY_VIDEO_TOOLS_CS || typeof req.data?.enabled !== "boolean") return;
    if (req.data.enabled) enable();
    else disable();
  });
  void load();
})();
