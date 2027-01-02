"use strict";

/**
 * 動画の 90 度回転 content script。
 *
 * 全 http(s) ページの全フレームに注入され、動画上の「左へ / 右へ / 元に戻す」ボタン
 * （YouTube は youtube-video-adjust.js、それ以外は video-adjust-overlay.js）の操作を受けて、`<video>` を 90 度ずつ回転する。
 * 角度は保存しない一過性の状態で、ページを読み込み直すと元に戻る。
 * ボタンを出す設定（`videoRotateEnabled`、既定 OFF）が OFF の間は回さず、OFF にした時点で元に戻す
 * （ボタンが消えて戻せなくなるのを防ぐ）。
 *
 * 設計メモ:
 *   - 角度と枠に収める縮尺は video-place.js へ渡し、黒帯除去・範囲拡大・サイトの配置と合わせて当てる。
 *   - 対象は、操作で動画が指定されればその動画、なければ「そのフレームで再生中の見えている動画」。再生中が無いときは、すでに回転済みの動画、
 *     それも無ければ表示領域の 25% 以上を占める最大の動画を対象にする（小さな動画は触らない）。
 *   - 90 度 / 270 度のときは映像の縦横が入れ替わるため、動画の周りの枠に映像を収める倍率を
 *     `VideoRotate.fitScale` で求めて当てる。枠の大きさ（フルスクリーン切替など）と動画の実寸
 *     （次の動画への切替）が変わったら、ResizeObserver と loadedmetadata で倍率を計算し直す。
 *   - YouTube のゲーム画面拡大（youtube-game-crop.js）が同じ `scale` を使うため、拡大中・範囲の指定中は
 *     動画に付く目印（HOLD_ATTR）と通知（HOLD_EVENT）に従って rotate / scale を外し、代わりに拡大の値から求めた
 *     `transform`（VideoRotate.cropTransform）で拡大した範囲ごと回す。拡大中は黒帯除去も外れているので transform は空いている。
 *     拡大の値は枠の大きさに合わせて書き換わるため、style 属性の変化を監視して当て直す。範囲の指定中は回さない。
 *   - iframe 内の `<video>`（埋め込みプレーヤー等）も対象にするため manifest の all_frames は true。
 *
 * 二重実行防止: `window.__cpaVideoRotateRunning` フラグで同一フレーム内の重複起動を弾く。
 */

(() => {
  if (window.__cpaVideoRotateRunning === true) return;
  window.__cpaVideoRotateRunning = true;

  const HOLD_ATTR = "data-cpa-game-crop";
  const HOLD_EVENT = "__cpa-game-crop-hold";
  /** 表示領域に占める割合がこれ未満の動画は、再生中でなければ回転の対象にしない。 */
  const MIN_AREA_RATIO = 0.25;

  /** 回転中の video → { angle, saved（元の inline 値）, applied（自分が当てた値） }。
   *  detach された video は操作のたびに間引き、参照を持ち続けない。 */
  const rotated = new Map();
  /** loadedmetadata listener を取り付け済みの video（二重登録防止）。 */
  const metaAttached = new WeakSet();
  let resizeObserver = null;
  /** 拡大中の動画の style 属性（拡大の値）の変化を見る。 */
  let styleObserver = null;
  let enabled = false;
  /** 変更通知を受け取った後は、遅れて返った初回の保存値を使わない。 */
  let settingReceived = false;

  function isVisible(video) {
    if (!video.isConnected) return false;
    const rect = video.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth;
  }

  function isPlaying(video) {
    return !video.paused && !video.ended && video.readyState >= 2;
  }

  function area(video) {
    return video.offsetWidth * video.offsetHeight;
  }

  /** 今回の操作で回す動画を選ぶ。 */
  function pickTargets() {
    const visible = Array.from(document.getElementsByTagName("video")).filter(isVisible);
    const playing = visible.filter(isPlaying);
    if (playing.length) return playing;
    const already = visible.filter((v) => rotated.has(v));
    if (already.length) return already;
    const viewport = window.innerWidth * window.innerHeight;
    let best = null;
    for (const v of visible) if (!best || area(v) > area(best)) best = v;
    return best && area(best) >= viewport * MIN_AREA_RATIO ? [best] : [];
  }

  function prune() {
    for (const video of Array.from(rotated.keys())) {
      if (!video.isConnected) applyAngle(video, 0);
    }
  }

  function forget(video) {
    rotated.delete(video);
    if (rotated.size === 0) unwatchOrphan();
    resizeObserver?.unobserve(video);
    if (styleObserver && rotated.size === 0) {
      styleObserver.disconnect();
      styleObserver = null;
    }
  }

  /** 拡張の更新・無効化の後は変更通知が届かず、戻すボタンも効かなくなるため、回転中の動画がある間だけ
   *  利用者の操作とタブの切り替えで context 失効を確かめる（video-gamma.js / video-fill.js と PATTERN SYNC）。 */
  const ORPHAN_PROBES = ["pointermove", "visibilitychange"];
  function probeOrphan() {
    if (chrome.runtime?.id) {
      prune();
      return;
    }
    enabled = false;
    revertAll();
  }

  function watchOrphan() {
    for (const type of ORPHAN_PROBES) document.addEventListener(type, probeOrphan, { capture: true, passive: true });
  }

  function unwatchOrphan() {
    for (const type of ORPHAN_PROBES) document.removeEventListener(type, probeOrphan, true);
  }

  function observeStyle(video) {
    if (typeof MutationObserver !== "function") return;
    styleObserver ??= new MutationObserver((records) => {
      for (const target of new Set(records.map((r) => r.target))) {
        const record = rotated.get(target);
        if (record && isHeld(target)) updateHeld(target, record);
      }
    });
    styleObserver.observe(video, { attributes: true, attributeFilter: ["style"] });
  }

  /** 拡大中の動画を、拡大した範囲ごと回す（拡大の値が読めなければ回さない）。 */
  function updateHeld(video, record) {
    const frame = typeof video.closest === "function" ? video.closest(".html5-video-player") : null;
    const value = VideoRotate.cropTransform({
      boxW: video.offsetWidth, boxH: video.offsetHeight,
      cropScale: video.style.getPropertyValue("scale"), clipPath: video.style.getPropertyValue("clip-path"),
      frameW: frame?.clientWidth || video.offsetWidth, frameH: frame?.clientHeight || video.offsetHeight,
      angle: record.angle,
    });
    if (value !== null && record.heldValue === value && globalThis.__cpaCrop.isOwnInline(video, record, "transform")) return;
    record.heldValue = value;
    writeProp(video, record, "transform", value);
  }

  function ensureObserver() {
    if (resizeObserver || typeof ResizeObserver !== "function") return;
    resizeObserver = new ResizeObserver((entries) => {
      if (!chrome.runtime?.id) {
        revertAll();
        return;
      }
      for (const entry of entries) {
        const record = rotated.get(entry.target);
        if (record) updateScale(entry.target, record);
      }
    });
  }

  function attachMetadataListener(video) {
    if (metaAttached.has(video)) return;
    metaAttached.add(video);
    const rescale = () => {
      const record = rotated.get(video);
      if (record) updateScale(video, record);
    };
    video.addEventListener("loadedmetadata", rescale);
    video.addEventListener("resize", rescale);
    video.addEventListener(HOLD_EVENT, () => {
      const record = rotated.get(video);
      if (!record || isHeld(video)) return;
      writeProp(video, record, "transform", null);
      record.heldValue = null;
    }, { capture: true });
    video.addEventListener(HOLD_EVENT, () => {
      const record = rotated.get(video);
      if (!record) return;
      if (isHeld(video)) {
        globalThis.__cpaVideoPlace.set(video, "rotate", null);
        updateHeld(video, record);
      } else {
        updateScale(video, record);
      }
    });
  }

  /** value が null なら、自分の値のままのときだけ元へ戻す（別の機能が上書きしていたらそちらを尊重する）。 */
  function writeProp(video, record, prop, value) {
    const Core = globalThis.__cpaCrop;
    if (value === null) Core.revertInline(video, record, prop);
    else Core.writeInline(video, record, prop, value);
    Core.persistInline(video, "rotate", record);
  }

  /** 拡大（ゲーム画面拡大）が、この動画の rotate / scale を使っている間か。 */
  function isHeld(video) {
    return video.hasAttribute(HOLD_ATTR);
  }

  /** 角度と、回転後の映像を枠に収める倍率を当てる。 */
  function updateScale(video, record) {
    if (isHeld(video)) {
      updateHeld(video, record);
      return;
    }
    const fit = (frame) => VideoRotate.fitScale(video.offsetWidth, video.offsetHeight, video.videoWidth, video.videoHeight, record.angle, frame);
    const frame = record.angle % 180 ? globalThis.__cpaCrop.frameSize(video) : null;
    const frameScale = frame ? fit(frame) : 1;
    globalThis.__cpaVideoPlace.set(video, "rotate", { angle: record.angle, scale: fit(), frameScale, frame });
  }

  function applyAngle(video, angle) {
    let record = rotated.get(video);
    if (angle === 0) {
      globalThis.__cpaVideoPlace.set(video, "rotate", null);
      if (!record) return;
      writeProp(video, record, "transform", null);
      forget(video);
      return;
    }
    if (!record) {
      record = {
        angle: 0,
        saved: {},
        applied: {},
      };
      rotated.set(video, record);
      watchOrphan();
      ensureObserver();
      resizeObserver?.observe(video);
      attachMetadataListener(video);
      observeStyle(video);
    }
    record.angle = angle;
    updateScale(video, record);
  }

  function revertAll() {
    for (const video of Array.from(rotated.keys())) applyAngle(video, 0);
    resizeObserver?.disconnect();
    resizeObserver = null;
    styleObserver?.disconnect();
    styleObserver = null;
  }

  function handle(op, target) {
    prune();
    if (op === VideoRotate.OP_RESET) {
      for (const video of target ? [target] : Array.from(rotated.keys())) applyAngle(video, 0);
      return;
    }
    for (const video of target ? [target] : pickTargets()) {
      applyAngle(video, VideoRotate.nextAngle(rotated.get(video)?.angle ?? 0, op));
    }
  }

  function setEnabled(value) {
    enabled = value === true;
    if (!enabled) revertAll();
  }

  chrome.runtime.onMessage.addListener((req, sender) => {
    if (!SenderCheck.isFromBackground(sender)) return;
    if (req?.action !== Actions.APPLY_VIDEO_ROTATE_CS) return;
    if (typeof req.data?.enabled !== "boolean") return;
    settingReceived = true;
    setEnabled(req.data.enabled);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(StorageKeys.VIDEO_ROTATE_ENABLED in changes)) return;
    settingReceived = true;
    setEnabled(changes[StorageKeys.VIDEO_ROTATE_ENABLED].newValue);
  });
  function readSetting() {
    chrome.storage.local.get(StorageKeys.VIDEO_ROTATE_ENABLED)
      .then((stored) => { if (!settingReceived) setEnabled(stored[StorageKeys.VIDEO_ROTATE_ENABLED]); })
      .catch(() => { });
  }
  readSetting();

  window.addEventListener("resize", () => {
    for (const [video, record] of rotated) updateScale(video, record);
  });

  window.addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    if (!chrome.runtime?.id) {
      probeOrphan();
      return;
    }
    settingReceived = false;
    readSetting();
  });

  window.__cpaVideoRotate = Object.freeze({
    rotate(op, video = null) {
      const normalized = VideoRotate.normalizeOp(op);
      if (enabled && normalized) handle(normalized, video);
    },
    /** 動画の現在の角度（回していなければ 0）。 */
    angle: (video) => rotated.get(video)?.angle ?? 0,
  });

  window.addEventListener("pagehide", (e) => {
    if (e.persisted) return;
    revertAll();
  });
})();
