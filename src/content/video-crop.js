"use strict";

/**
 * YouTube 以外の動画のゲーム画面拡大（isolated world）。
 *
 * 動画の外側に枠・コメント欄・立ち絵を置き、ゲーム映像を一部にクロップしている配信で、利用者が
 * 指定した範囲だけをその動画の枠いっぱいへ拡大する。YouTube（youtube-game-crop.js）と同じ機能で、
 * 範囲の計算と範囲エディタ（確定前にハンドルで調整できる）は crop-core.js を共有する。
 *
 * 操作: 動画の上にポインターを置くと、動画の右上に「ゲーム画面」チップが出る（しばらく動かさないと消える）。
 *   - 「範囲を指定」「範囲を変更」: 動画全体を見せて範囲を囲み、ハンドルで調整して「確定」する
 *   - 「拡大: ON/OFF」: 指定した範囲を使うかどうかの切り替え（範囲は消さない）
 *   - 「削除」: 指定した範囲を消す
 *
 * 保存: しない。範囲はその動画要素の間だけメモリに持ち、ページを読み込み直すか別の動画へ切り替わると
 *   消える（任意のサイトへ保存先を作らないため。YouTube はチャンネルごとに保存する）。
 *
 * 表示: video 要素の個別プロパティ translate / scale / clip-path と transform-origin だけを書き、
 *   元の inline 値は退避して OFF・撤去時に復元する。拡大中と指定中は video に HOLD_ATTR を付けて
 *   HOLD_EVENT を送り、黒帯除去（video-fill.js の transform）と回転（video-rotate.js の rotate / scale）を
 *   一時的に外す（同じ動画で重ねると囲んだ範囲とずれるため）。
 *
 * チップと範囲エディタはシャドウ DOM の中に置く（サイトの CSS・スクリプトの影響を受けず、こちらもサイトへ
 * 影響しない）。全画面表示中は全画面の要素の中へ移して、全画面でも使えるようにする。
 *
 * 有効化: 独立したマスタートグル `videoCropEnabled`（既定 OFF）。YouTube 機能拡張の設定
 *   （`searchFixerFeatures.gameCrop`）とは別で、YouTube 本体のページは youtube-game-crop.js が担当し、
 *   ここでは扱わない（チップが二重に出ないようにする。YouTube の埋め込みプレーヤー（iframe）は対象）。
 *
 * 二重実行防止: `window.__cpaVideoCropRunning` フラグで同一フレーム内の重複起動を弾く。
 */

(() => {
  if (window.__cpaVideoCropRunning === true) return;
  window.__cpaVideoCropRunning = true;
  const Core = globalThis.__cpaCrop;
  if (!Core || !chrome?.runtime?.id) return;
  // YouTube 本体は専用の content script が担当する。
  if (window === window.top && /(^|\.)youtube\.com$/.test(location.hostname)) return;

  const PROPS = ["translate", "scale", "clip-path", "transform-origin"];
  // video-fill.js / video-rotate.js / youtube-game-crop.js と共有する目印と通知（PATTERN SYNC）。
  const HOLD_ATTR = "data-cpa-game-crop";
  const HOLD_EVENT = "__cpa-game-crop-hold";
  /** これより小さい動画（広告のサムネイル・アイコン等）にはチップを出さない。 */
  const MIN_WIDTH = 240;
  const MIN_HEIGHT = 135;
  /** ポインターが動画の上で止まってから、チップを消すまでの時間（ミリ秒）。 */
  const HIDE_DELAY_MS = 2500;
  const FONT = '500 13px / 1 Roboto, system-ui, sans-serif';
  const STORAGE_KEY = StorageKeys.VIDEO_CROP_ENABLED;

  let enabled = false;
  /** video → { x, y, w, h, on }（メモリだけ） */
  const regions = new WeakMap();
  /** video → 退避した元の inline 値 */
  const originals = new WeakMap();
  /** video → 直近に当てた値の識別子（同じ値を書き直さない） */
  const signatures = new WeakMap();
  /** 拡大を当てている video（無効化・撤去時に戻す）。detach したものは間引く。 */
  const cropped = new Set();
  /** 監視用の listener を取り付け済みの video */
  const watched = new WeakSet();
  let resizeObserver = null;
  let host = null;
  let shadow = null;
  let chip = null;
  let parts = null;
  let chipVideo = null;
  let hideTimer = 0;
  let pruneTimer = 0;
  let pointer = null;
  let checkScheduled = false;
  /** 範囲の指定中: { video, editor, frame, raf } */
  let editing = null;

  function i18n(key, fallback) {
    try {
      const message = chrome?.i18n?.getMessage?.(key);
      if (message) return message;
    } catch { /* context 失効時は既定文言 */ }
    return fallback;
  }

  // ---------- 映像への適用 ----------

  /** 要素内の映像部分（object-fit: contain 相当。fill は要素全体）。映像サイズが未確定なら要素全体。 */
  function contentRect(box, video) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!(vw > 0) || !(vh > 0) || getComputedStyle(video).objectFit === "fill") {
      return { left: box.left, top: box.top, width: box.width, height: box.height };
    }
    const scale = Math.min(box.width / vw, box.height / vh);
    const width = vw * scale;
    const height = vh * scale;
    return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
  }

  /** 黒帯除去・回転を外す（on）／戻す。通知は同期で届くので、直後の寸法・inline 値は切り替え後のもの。 */
  function holdVideo(video, on) {
    if (video.hasAttribute(HOLD_ATTR) === on) return;
    if (on) video.setAttribute(HOLD_ATTR, "");
    else video.removeAttribute(HOLD_ATTR);
    video.dispatchEvent(new Event(HOLD_EVENT));
  }

  function restoreVideo(video) {
    const saved = originals.get(video);
    if (saved) {
      for (const prop of PROPS) {
        if (saved[prop].value) video.style.setProperty(prop, saved[prop].value, saved[prop].priority);
        else video.style.removeProperty(prop);
      }
      originals.delete(video);
      signatures.delete(video);
    }
    cropped.delete(video);
    // 自分の値を戻した後に外す（黒帯除去・回転が書き直す値を上書きしない）。範囲の指定中は保つ。
    holdVideo(video, editing?.video === video);
  }

  /** 動画の枠いっぱいに範囲を拡大する。描画できない寸法なら元に戻す。 */
  function applyToVideo(video, region) {
    const box = { left: 0, top: 0, width: video.offsetWidth, height: video.offsetHeight };
    const view = Core.computeView(region, contentRect(box, video), { width: box.width, height: box.height }, box);
    if (!view) {
      restoreVideo(video);
      return;
    }
    // 元の inline 値を退避する前に外し、黒帯除去・回転の値を退避しない。
    holdVideo(video, true);
    const signature = `${view.scale}|${view.translateX}|${view.translateY}|${view.clip}`;
    if (originals.has(video) && signature === signatures.get(video)) return;
    if (!originals.has(video)) {
      const saved = {};
      for (const prop of PROPS) saved[prop] = { value: video.style.getPropertyValue(prop), priority: video.style.getPropertyPriority(prop) };
      originals.set(video, saved);
    }
    signatures.set(video, signature);
    cropped.add(video);
    watch(video);
    video.style.setProperty("transform-origin", "0 0", "important");
    video.style.setProperty("scale", String(view.scale), "important");
    video.style.setProperty("translate", `${view.translateX}px ${view.translateY}px`, "important");
    video.style.setProperty("clip-path", view.clip, "important");
  }

  /** 保存している範囲に合わせて、映像へ当てる／戻す。 */
  function refresh(video) {
    if (!video.isConnected) {
      restoreVideo(video);
      return;
    }
    if (editing?.video === video) return;
    const region = regions.get(video);
    if (enabled && region?.on) applyToVideo(video, region);
    else restoreVideo(video);
  }

  /** 枠の大きさ・映像の実寸が変わったら当て直す。 */
  function watch(video) {
    if (!watched.has(video)) {
      watched.add(video);
      const again = () => { if (enabled) refresh(video); };
      video.addEventListener("loadedmetadata", again);
      video.addEventListener("resize", again);
    }
    // 無効化で ResizeObserver を捨てるため、再有効化後も監視し直せるよう毎回 observe する（同じ対象への重複は無害）。
    if (typeof ResizeObserver === "function") {
      resizeObserver ??= new ResizeObserver((entries) => { for (const entry of entries) if (enabled) refresh(entry.target); });
    }
    resizeObserver?.observe(video);
  }

  function pruneDetached() {
    for (const video of Array.from(cropped)) {
      if (!video.isConnected) restoreVideo(video);
    }
  }

  // ---------- 範囲の指定 ----------

  function stopEditing() {
    if (!editing) return;
    const current = editing;
    editing = null;
    cancelAnimationFrame(current.raf);
    current.editor.destroy();
    current.frame.remove();
  }

  /** 範囲の指定を終えた動画へ、結果を反映する。 */
  function finishEditing(video) {
    stopEditing();
    refresh(video);
  }

  function startEditing(video) {
    stopEditing();
    hideChip();
    mountHost();
    // 全体を見ながら囲めるよう、拡大・黒帯除去・回転を一時的に外す。
    restoreVideo(video);
    holdVideo(video, true);
    const frame = document.createElement("div");
    frame.style.setProperty("position", "fixed");
    frame.style.setProperty("pointer-events", "auto");
    shadow.append(frame);
    const placeFrame = () => {
      const rect = video.getBoundingClientRect();
      frame.style.setProperty("left", `${rect.left}px`);
      frame.style.setProperty("top", `${rect.top}px`);
      frame.style.setProperty("width", `${rect.width}px`);
      frame.style.setProperty("height", `${rect.height}px`);
    };
    placeFrame();
    const editor = Core.createEditor({
      container: frame,
      getContentBox: () => contentRect(video.getBoundingClientRect(), video),
      initial: regions.get(video) ?? null,
      labels: {
        hint: i18n("gcHint", "Drag to select the game screen (Esc to cancel)"),
        hintAdjust: i18n("gcHintAdjust", "Drag the handles to adjust, then confirm (Esc to cancel)"),
        confirm: i18n("gcConfirm", "Confirm"),
        cancel: i18n("gcCancel", "Cancel"),
      },
      onConfirm(region) {
        regions.set(video, { ...region, on: true });
        finishEditing(video);
      },
      onCancel: () => finishEditing(video),
    });
    editing = { video, editor, frame, raf: 0 };
    // スクロール・リサイズ・全画面切替で動画の位置が動くので、毎フレーム追従する。
    let last = "";
    const follow = () => {
      if (!editing || editing.video !== video) return;
      if (!video.isConnected || !enabled) {
        finishEditing(video);
        return;
      }
      mountHost();
      const rect = video.getBoundingClientRect();
      const now = `${rect.left}|${rect.top}|${rect.width}|${rect.height}`;
      if (now !== last) {
        last = now;
        placeFrame();
        editor.refresh();
      }
      editing.raf = requestAnimationFrame(follow);
    };
    editing.raf = requestAnimationFrame(follow);
  }

  // ---------- チップ ----------

  function setStyle(element, styles) {
    for (const [name, value] of Object.entries(styles)) element.style.setProperty(name, value);
    return element;
  }

  function makeButton(onClick) {
    const button = setStyle(document.createElement("button"), {
      flex: "none", height: "28px", padding: "0 10px", border: "0", "border-radius": "14px", background: "transparent",
      color: "#ffffff", font: FONT, "white-space": "nowrap", cursor: "pointer",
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
      position: "fixed", display: "none", "align-items": "center", gap: "4px", padding: "4px", "border-radius": "18px",
      background: "rgba(18, 18, 18, 0.88)", "pointer-events": "auto", "user-select": "none",
    });
    const label = setStyle(document.createElement("span"), { padding: "0 6px 0 8px", color: "#ffffff", font: FONT, "white-space": "nowrap" });
    label.textContent = i18n("gcLabel", "Game screen");
    parts = {
      toggle: makeButton(() => {
        const region = chipVideo && regions.get(chipVideo);
        if (!region) return;
        regions.set(chipVideo, { ...region, on: !region.on });
        refresh(chipVideo);
        updateChip();
      }),
      select: makeButton(() => { if (chipVideo) startEditing(chipVideo); }),
      remove: makeButton(() => {
        if (!chipVideo) return;
        regions.delete(chipVideo);
        refresh(chipVideo);
        updateChip();
      }),
    };
    chip.append(label, parts.toggle, parts.select, parts.remove);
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
    const region = regions.get(chipVideo);
    const on = region?.on === true;
    const set = (el, text, title) => {
      if (el.textContent !== text) el.textContent = text;
      el.title = title;
      el.setAttribute("aria-label", title);
    };
    set(parts.toggle,
      on ? i18n("gcToggleOn", "Zoom: ON") : i18n("gcToggleOff", "Zoom: OFF"),
      on ? i18n("gcToggleOnTitle", "Zoomed to the game screen. Click to show the whole video") : i18n("gcToggleOffTitle", "Showing the whole video. Click to zoom to the saved game screen"));
    parts.toggle.setAttribute("aria-pressed", String(on));
    parts.toggle.style.setProperty("background", on ? "#ffffff" : "transparent");
    parts.toggle.style.setProperty("color", on ? "#0f0f0f" : "#ffffff");
    parts.toggle.style.setProperty("display", region ? "" : "none");
    set(parts.select, region ? i18n("gcReselect", "Change area") : i18n("gcSelect", "Select area"), i18n("gcSelectTitle", "Drag on the video to select the game screen"));
    set(parts.remove, i18n("gcRemove", "Delete"), i18n("gcRemoveTitleVideo", "Delete the game screen area selected for this video"));
    parts.remove.style.setProperty("display", region ? "" : "none");
    parts.remove.style.setProperty("color", "rgba(255, 255, 255, 0.7)");
  }

  function placeChip() {
    if (!chip || !chipVideo) return;
    const rect = chipVideo.getBoundingClientRect();
    const right = Math.min(rect.right, window.innerWidth);
    chip.style.setProperty("top", `${Math.max(8, Math.min(rect.top + 8, window.innerHeight - 44))}px`);
    chip.style.setProperty("right", `${Math.max(8, window.innerWidth - right + 8)}px`);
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
    if (!enabled || editing) return;
    const video = videoUnderPointer();
    if (video) showChip(video);
  }

  function onPointerMove(event) {
    if (!chrome?.runtime?.id) {
      disable();
      return;
    }
    pointer = { x: event.clientX, y: event.clientY };
    if (checkScheduled || editing) return;
    checkScheduled = true;
    requestAnimationFrame(check);
  }

  function onFullscreenChange() {
    if (!host) return;
    mountHost();
    placeChip();
  }

  // ---------- 有効化 / 無効化 ----------

  function enable() {
    if (enabled) return;
    enabled = true;
    document.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
    document.addEventListener("fullscreenchange", onFullscreenChange, true);
    window.addEventListener("scroll", hideChip, { capture: true, passive: true });
    pruneTimer = setInterval(pruneDetached, 30000);
    // OFF の間も保持している範囲を、ON に戻したときに当て直す（監視も張り直す）。
    for (const video of document.getElementsByTagName("video")) {
      if (!regions.has(video)) continue;
      watch(video);
      refresh(video);
    }
  }

  function disable() {
    const wasEnabled = enabled;
    enabled = false;
    if (wasEnabled) {
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("fullscreenchange", onFullscreenChange, true);
      window.removeEventListener("scroll", hideChip, true);
    }
    clearInterval(pruneTimer);
    pruneTimer = 0;
    const video = editing?.video;
    stopEditing();
    if (video) restoreVideo(video);
    hideChip();
    for (const cropVideo of Array.from(cropped)) restoreVideo(cropVideo);
    resizeObserver?.disconnect();
    resizeObserver = null;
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
    } catch { /* 拡張の context 失効など。次の変更通知で再評価する */ }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(STORAGE_KEY in changes)) return;
    void load();
  });
  // background からの即時通知（操作したタブへ storage の変更通知より先に届く）。
  chrome.runtime.onMessage.addListener((req, sender) => {
    if (!SenderCheck.isFromBackground(sender)) return;
    if (req?.action !== Actions.APPLY_VIDEO_CROP_CS || typeof req.data?.enabled !== "boolean") return;
    if (req.data.enabled) enable();
    else disable();
  });
  void load();

  // 実際にドキュメントが破棄される遷移だけ後始末する（bfcache 凍結は復帰後もそのまま使えるので温存）。
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) disable();
  });
})();
