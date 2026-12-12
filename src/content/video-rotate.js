"use strict";

/**
 * 動画の 90 度回転 content script。
 *
 * 全 http(s) ページの全フレームに注入され、popup の「左へ / 右へ / 元に戻す」ボタンの操作
 * （popup → background → このスクリプト）を受けて、再生中の `<video>` を 90 度ずつ回転する。
 * 回転は設定として保存しない一過性の操作で、ページを読み込み直すと元に戻る。
 *
 * 設計メモ:
 *   - 回転は CSS 個別プロパティ `rotate`、枠に収める縮尺は `scale` を inline `!important` で当てる。
 *     黒帯除去（video-fill）が使う `transform` とは別プロパティなので、互いの値を上書きしない。
 *     元の inline 値は退避し、元に戻すとき（自分が当てた値のままの場合だけ）復元する。
 *   - 対象は「そのフレームで再生中の見えている動画」。再生中が無いときは、すでに回転済みの動画、
 *     それも無ければ表示領域の 25% 以上を占める最大の動画を対象にする（小さな動画は触らない）。
 *   - 90 度 / 270 度のときは映像の縦横が入れ替わるため、動画要素の枠に映像を収める倍率を
 *     `VideoRotate.fitScale` で求めて当てる。枠の大きさ（フルスクリーン切替など）と動画の実寸
 *     （次の動画への切替）が変わったら、ResizeObserver と loadedmetadata で倍率を計算し直す。
 *   - ゲーム画面拡大（youtube-game-crop.js / video-crop.js）が同じ `scale` を使うため、拡大中・範囲の指定中は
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

  const PROPS = ["rotate", "scale", "transform"];
  // youtube-game-crop.js / video-crop.js と共有する目印と通知（PATTERN SYNC）。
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
      if (!video.isConnected) forget(video);
    }
  }

  function forget(video) {
    rotated.delete(video);
    resizeObserver?.unobserve(video);
    if (styleObserver && rotated.size === 0) {
      styleObserver.disconnect();
      styleObserver = null;
    }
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
    // 自分の書き込みも style 属性の変化として届くので、同じ値なら書かずに往復を止める。
    if (value !== null && record.heldValue === value && video.style.getPropertyValue("transform") === record.applied.transform) return;
    record.heldValue = value;
    if (value !== null) saveOriginals(video, record, ["transform"]);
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
    video.addEventListener("loadedmetadata", () => {
      const record = rotated.get(video);
      if (record) updateScale(video, record);
    });
    // 拡大が始まったら回転を外し、終わったら当て直す。
    video.addEventListener(HOLD_EVENT, () => {
      const record = rotated.get(video);
      if (!record) return;
      if (isHeld(video)) {
        writeProp(video, record, "rotate", null);
        writeProp(video, record, "scale", null);
        updateHeld(video, record);
      } else {
        writeProp(video, record, "transform", null);
        record.heldValue = null;
        saveOriginals(video, record);
        writeProp(video, record, "rotate", `${record.angle}deg`);
        updateScale(video, record);
      }
    });
  }

  function writeProp(video, record, prop, value) {
    if (value === null) {
      // 自分が当てた値のままのときだけ元へ戻す（別の機能が上書きしていたらそちらを尊重する）。
      if (record.applied[prop] !== undefined && video.style.getPropertyValue(prop) === record.applied[prop]) {
        const [saved, priority] = record.saved.get(prop);
        if (saved) video.style.setProperty(prop, saved, priority);
        else video.style.removeProperty(prop);
      }
      delete record.applied[prop];
      return;
    }
    video.style.setProperty(prop, value, "important");
    record.applied[prop] = video.style.getPropertyValue(prop);
  }

  /** 元の inline 値を、初めて書き込む直前にプロパティごとに退避する。拡大中は rotate / scale に拡大の値が
   *  入っているので、回転用の値は拡大していない間に、transform は拡大中に初めて書くときに退避する。 */
  function saveOriginals(video, record, props = ["rotate", "scale"]) {
    record.saved ??= new Map();
    for (const p of props) {
      if (!record.saved.has(p)) record.saved.set(p, [video.style.getPropertyValue(p), video.style.getPropertyPriority(p)]);
    }
  }

  /** 拡大（ゲーム画面拡大）が、この動画の rotate / scale を使っている間か。 */
  function isHeld(video) {
    return video.hasAttribute(HOLD_ATTR);
  }

  /** 90 度 / 270 度のときだけ、回転後の映像を枠に収める倍率を当てる。 */
  function updateScale(video, record) {
    if (isHeld(video)) {
      updateHeld(video, record);
      return;
    }
    if (record.angle % 180 === 0) {
      writeProp(video, record, "scale", null);
      return;
    }
    const s = VideoRotate.fitScale(video.offsetWidth, video.offsetHeight, video.videoWidth, video.videoHeight, record.angle);
    writeProp(video, record, "scale", String(s));
  }

  function applyAngle(video, angle) {
    let record = rotated.get(video);
    if (angle === 0) {
      if (!record) return;
      for (const prop of PROPS) writeProp(video, record, prop, null);
      forget(video);
      return;
    }
    if (!record) {
      record = {
        angle: 0,
        // 元の inline 値は、最初に書き込む直前に退避する（拡大中に作った記録が、拡大の値を元の値と取り違えない）。
        saved: null,
        applied: {},
      };
      rotated.set(video, record);
      ensureObserver();
      resizeObserver?.observe(video);
      attachMetadataListener(video);
      observeStyle(video);
    }
    record.angle = angle;
    if (isHeld(video)) {
      updateHeld(video, record);
      return;
    }
    saveOriginals(video, record);
    writeProp(video, record, "rotate", `${angle}deg`);
    updateScale(video, record);
  }

  function revertAll() {
    for (const video of Array.from(rotated.keys())) applyAngle(video, 0);
    resizeObserver?.disconnect();
    resizeObserver = null;
    styleObserver?.disconnect();
    styleObserver = null;
  }

  function handle(op) {
    prune();
    if (op === VideoRotate.OP_RESET) {
      for (const video of Array.from(rotated.keys())) applyAngle(video, 0);
      return;
    }
    for (const video of pickTargets()) {
      applyAngle(video, VideoRotate.nextAngle(rotated.get(video)?.angle ?? 0, op));
    }
  }

  // background からの操作だけを受け付ける。返信はしない（全フレームが同じ通知を受けるため）。
  chrome.runtime.onMessage.addListener((req, sender) => {
    if (!SenderCheck.isFromBackground(sender)) return;
    if (req?.action !== Actions.APPLY_VIDEO_ROTATE_CS) return;
    const op = VideoRotate.normalizeOp(req.data?.op);
    if (op) handle(op);
  });

  // 同じ isolated world の YouTube 用チップ（youtube-rotate-chip.js）が呼ぶ操作の入口。
  // ページ側の JS からは見えず、検証済みの操作名だけを受け付ける。
  window.__cpaVideoRotate = Object.freeze({
    rotate(op) {
      const normalized = VideoRotate.normalizeOp(op);
      if (normalized) handle(normalized);
    },
  });

  // 実際にドキュメントが破棄される遷移だけ後始末する（bfcache 凍結は復帰後もそのまま使えるので温存）。
  window.addEventListener("pagehide", (e) => {
    if (e.persisted) return;
    revertAll();
  });
})();
