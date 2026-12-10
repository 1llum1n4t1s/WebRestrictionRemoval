"use strict";

/**
 * クロップ範囲の共有部品（isolated world）。
 *
 * 動画の一部だけをプレーヤー（枠）全体へ拡大する機能が、YouTube（youtube-game-crop.js）と
 * YouTube 以外の全サイト（video-crop.js）で同じ計算と同じ範囲エディタを使うための単一情報源。
 * `globalThis.__cpaCrop` に公開する（`actions-*.js` の名前空間は増やさない。YouTube 用と全サイト用の
 * 注入エントリは別なので、サイト用定義の actions.js は全サイトへ載せられないため）。
 *
 *   - 純粋な計算: normalizeRegion / regionFromPoints / normalizeStore / computeView /
 *     resizeRegion / moveRegion / snapValue / hitTest
 *   - 範囲エディタ: createEditor（確定前に、端や角のハンドルで引っ張って調整できる）
 *
 * 範囲は「映像部分」に対する割合 {x, y, w, h, on}（0〜1）。解像度・画質の切り替え・枠の大きさの変化で
 * 範囲がずれないようにするため。
 *
 * エディタの見た目は CSS ファイルではなく CSSOM（element.style）で付ける。全サイトのページでは
 * CSS ファイルを注入せず、ページの CSP（style-src）の影響も受けないようにするため。
 */

(() => {
  if (globalThis.__cpaCrop) return;

  // 小さすぎる範囲は誤操作（クリックだけ）とみなして採用しない。
  const MIN_SIZE = 0.1;
  const MAX_ENTRIES = 100;
  /** 映像の端からこの距離（px）以内なら、端そのものへ吸着させる（端を狙いやすくする）。 */
  const SNAP_PX = 10;
  /** ハンドルの当たり判定の半径（px）。見た目の点より大きく取り、掴みやすくする。 */
  const HANDLE_HIT_PX = 14;
  /** 当たり判定の優先順（角を辺より先に判定する）。 */
  const HANDLES = Object.freeze(["nw", "ne", "sw", "se", "n", "s", "w", "e"]);
  const CURSORS = Object.freeze({
    nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize",
    n: "ns-resize", s: "ns-resize", w: "ew-resize", e: "ew-resize", move: "move",
  });
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const round = (v) => Math.round(v * 10000) / 10000;

  /** 保存・入力値を {x,y,w,h,on} に正規化する（不正は null）。範囲は 0〜1 に収め、最小サイズを満たすものだけ採用する。 */
  function normalizeRegion(raw) {
    if (!raw || typeof raw !== "object") return null;
    const { x, y, w, h } = raw;
    if (![x, y, w, h].every((v) => typeof v === "number" && Number.isFinite(v))) return null;
    const left = clamp01(x);
    const top = clamp01(y);
    // 丸めてから最小サイズと比べる（ハンドルで最小まで縮めた範囲が浮動小数の誤差で落ちないようにする）。
    const width = round(Math.min(clamp01(w), 1 - left));
    const height = round(Math.min(clamp01(h), 1 - top));
    if (width < MIN_SIZE || height < MIN_SIZE) return null;
    return { x: round(left), y: round(top), w: width, h: height, on: raw.on !== false };
  }

  /** 2 点（映像部分内の割合）から範囲を作る。ドラッグの向きは問わない。 */
  function regionFromPoints(a, b) {
    return normalizeRegion({
      x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
      w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y),
    });
  }

  /** 保存データ全体（キー → 範囲）を正規化する。件数は MAX_ENTRIES まで（新しいものを残す）。 */
  function normalizeStore(raw) {
    const out = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    for (const [key, value] of Object.entries(raw)) {
      if (typeof key !== "string" || key.length === 0 || key.length > 120) continue;
      const region = normalizeRegion(value);
      if (region) out[key] = region;
    }
    const keys = Object.keys(out);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete out[key];
    return out;
  }

  /**
   * 範囲をプレーヤー全体へ拡大する変換を計算する（video 要素へ当てる translate / scale / clip-path）。
   *   - content: 動画の映像部分の矩形（プレーヤー内の left/top と幅・高さ。変換前、CSS px）
   *   - player: プレーヤーの幅・高さ
   *   - box: video 要素自身の矩形（同じ座標系）。映像が要素より小さい（レターボックス）場合の clip 用。省略時は content と同じ
   * 範囲の縦横比を保ったままプレーヤーに収まる最大の倍率を使い、範囲の中心をプレーヤーの中心に置く。
   * 範囲の外側は clip-path で隠す（倍率が小さい軸では、枠の外の映像が見えないようにするため）。
   * 呼び出し側は transform-origin を左上（0 0）にする前提。clip-path は変換前の要素座標（CSS px）。
   */
  function computeView(region, content, player, box = content) {
    const r = normalizeRegion(region);
    if (!r || !(content?.width > 0) || !(content?.height > 0) || !(player?.width > 0) || !(player?.height > 0)) return null;
    const rw = r.w * content.width;
    const rh = r.h * content.height;
    const scale = Math.min(player.width / rw, player.height / rh);
    // 範囲の中心（プレーヤー座標）
    const cx = content.left + r.x * content.width + rw / 2;
    const cy = content.top + r.y * content.height + rh / 2;
    // 要素座標での範囲の端（clip-path inset 用）
    const top = content.top - box.top + r.y * content.height;
    const left = content.left - box.left + r.x * content.width;
    return {
      scale: round(scale),
      // transform-origin が要素の左上なので、要素の左上が (box.left, box.top) にあるものとして平行移動量を出す
      translateX: round(player.width / 2 - box.left - scale * (cx - box.left)),
      translateY: round(player.height / 2 - box.top - scale * (cy - box.top)),
      clip: `inset(${round(top)}px ${round(box.width - left - rw)}px ${round(box.height - top - rh)}px ${round(left)}px)`,
    };
  }

  /**
   * ハンドルを引っ張った範囲を返す。handle は "nw" "n" "ne" "e" "se" "s" "sw" "w"。
   * 掴んだ辺（角なら 2 辺）だけが動き、反対側の辺は動かない。最小サイズより小さくならず、辺が反対側を越えて反転もしない。
   * point は映像部分に対する割合（0〜1 の外は端へ収める）。
   */
  function resizeRegion(region, handle, point) {
    const px = clamp01(point.x);
    const py = clamp01(point.y);
    let left = region.x;
    let top = region.y;
    let right = region.x + region.w;
    let bottom = region.y + region.h;
    if (handle.includes("w")) left = Math.min(px, right - MIN_SIZE);
    if (handle.includes("e")) right = Math.max(px, left + MIN_SIZE);
    if (handle.includes("n")) top = Math.min(py, bottom - MIN_SIZE);
    if (handle.includes("s")) bottom = Math.max(py, top + MIN_SIZE);
    return { ...region, x: left, y: top, w: right - left, h: bottom - top };
  }

  /** 大きさを保ったまま dx / dy（割合）だけ動かす。映像の外へは出さない。 */
  function moveRegion(region, dx, dy) {
    return {
      ...region,
      x: Math.min(Math.max(region.x + dx, 0), 1 - region.w),
      y: Math.min(Math.max(region.y + dy, 0), 1 - region.h),
    };
  }

  /** 値（0〜1）が映像の端から SNAP_PX 以内なら 0 / 1 へ吸着させる。sizePx はその軸の映像の長さ。 */
  function snapValue(value, sizePx) {
    if (!(sizePx > 0)) return value;
    if (value * sizePx <= SNAP_PX) return 0;
    if ((1 - value) * sizePx <= SNAP_PX) return 1;
    return value;
  }

  /** 移動中の範囲の端を、映像の端へ吸着させる（大きさは変えない）。 */
  function snapMoved(region, box) {
    let { x, y } = region;
    if (x * box.width <= SNAP_PX) x = 0;
    else if ((1 - x - region.w) * box.width <= SNAP_PX) x = 1 - region.w;
    if (y * box.height <= SNAP_PX) y = 0;
    else if ((1 - y - region.h) * box.height <= SNAP_PX) y = 1 - region.h;
    return { ...region, x, y };
  }

  /**
   * 画面上の点が範囲のどこに当たるか。ハンドル名 / "move"（範囲の内側）/ null（外側）。
   * rect は画面座標の { left, top, right, bottom }。
   */
  function hitTest(rect, x, y) {
    const cx = (rect.left + rect.right) / 2;
    const cy = (rect.top + rect.bottom) / 2;
    const anchors = {
      nw: [rect.left, rect.top], ne: [rect.right, rect.top], sw: [rect.left, rect.bottom], se: [rect.right, rect.bottom],
      n: [cx, rect.top], s: [cx, rect.bottom], w: [rect.left, cy], e: [rect.right, cy],
    };
    for (const handle of HANDLES) {
      const [ax, ay] = anchors[handle];
      if (Math.abs(x - ax) <= HANDLE_HIT_PX && Math.abs(y - ay) <= HANDLE_HIT_PX) return handle;
    }
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom ? "move" : null;
  }

  // ---------- 範囲エディタ ----------

  function setStyle(element, styles) {
    for (const [name, value] of Object.entries(styles)) element.style.setProperty(name, value);
    return element;
  }

  const FONT = '500 14px / 1.4 Roboto, "YouTube Sans", system-ui, sans-serif';

  /**
   * container の中に、範囲を指定・調整するレイヤーを出す。
   *   - 何も無いところをドラッグ: 新しく囲む
   *   - 角・辺のハンドルをドラッグ: その辺を動かして大きさを調整する
   *   - 範囲の内側をドラッグ: 範囲ごと動かす
   *   - 「確定」ボタン / Enter で確定、「キャンセル」ボタン / Esc で取り消す（確定するまで保存しない）
   * options:
   *   - container: レイヤーを入れる要素（position: relative 相当で、囲む対象の映像と同じ範囲を覆うこと）
   *   - getContentBox: 映像部分の矩形（画面座標: left / top / width / height）を返す関数
   *   - initial: 調整を始める範囲（無ければ新しく囲む）
   *   - labels: { hint, hintAdjust, confirm, cancel }
   *   - onConfirm(region) / onCancel(): 確定・取消のとき（レイヤーを片付けた後）に呼ぶ
   * 戻り値: { layer, refresh(), destroy() }。destroy は何度呼んでもよい。
   */
  function createEditor({ container, getContentBox, initial = null, labels, onConfirm, onCancel }) {
    const doc = container.ownerDocument ?? document;
    const make = (tag, styles) => setStyle(doc.createElement(tag), styles);
    const layer = make("div", {
      position: "absolute", inset: "0", "z-index": "60", overflow: "hidden", cursor: "crosshair",
      background: "rgba(0, 0, 0, 0.35)", "touch-action": "none", "user-select": "none",
    });
    layer.className = "__cpa-gc-layer";
    const hint = make("div", {
      position: "absolute", top: "12px", left: "50%", transform: "translateX(-50%)", "max-width": "calc(100% - 24px)",
      padding: "8px 14px", "border-radius": "18px", background: "rgba(18, 18, 18, 0.88)", color: "#ffffff",
      font: FONT, "text-align": "center", "pointer-events": "none",
    });
    hint.className = "__cpa-gc-hint";
    const rect = make("div", {
      position: "absolute", "box-sizing": "border-box", border: "2px solid #3ea6ff", background: "rgba(62, 166, 255, 0.12)",
      // 範囲の外側を暗くする（レイヤーの背景と合わせて、囲んだ範囲が浮き上がって見える）。
      "box-shadow": "0 0 0 100vmax rgba(0, 0, 0, 0.45)", "pointer-events": "none", display: "none",
    });
    rect.className = "__cpa-gc-rect";
    // ハンドルは見た目だけ（当たり判定は hitTest が座標で行う）。辺 → 角の順に並べ、角を手前に描く。
    for (const handle of [...HANDLES].reverse()) {
      const dot = make("div", {
        position: "absolute", width: "12px", height: "12px", "box-sizing": "border-box", "border-radius": "50%",
        background: "#ffffff", border: "2px solid #3ea6ff", transform: "translate(-50%, -50%)", "pointer-events": "none",
        left: handle.includes("w") ? "0" : handle.includes("e") ? "100%" : "50%",
        top: handle.includes("n") ? "0" : handle.includes("s") ? "100%" : "50%",
      });
      dot.setAttribute("data-handle", handle);
      rect.append(dot);
    }
    const buttonStyle = {
      height: "32px", padding: "0 16px", border: "0", "border-radius": "16px", font: FONT, "white-space": "nowrap", cursor: "pointer",
    };
    const confirmButton = make("button", { ...buttonStyle, background: "#3ea6ff", color: "#0f0f0f" });
    confirmButton.type = "button";
    confirmButton.className = "__cpa-gc-confirm";
    confirmButton.textContent = labels.confirm;
    const cancelButton = make("button", { ...buttonStyle, background: "rgba(18, 18, 18, 0.88)", color: "#ffffff" });
    cancelButton.type = "button";
    cancelButton.className = "__cpa-gc-cancel";
    cancelButton.textContent = labels.cancel;
    const bar = make("div", { position: "absolute", display: "flex", gap: "8px", "z-index": "2" });
    bar.className = "__cpa-gc-bar";
    bar.append(cancelButton, confirmButton);
    layer.append(hint, rect, bar);
    container.append(layer);

    let region = normalizeRegion(initial);
    /** 新しく囲んでいる最中の範囲（大きさの下限を満たす前のものも含む）。 */
    let draft = null;
    let drag = null;
    let destroyed = false;

    const toFraction = (event, box) => ({ x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height });
    const clampSnap = (p, box) => ({ x: snapValue(clamp01(p.x), box.width), y: snapValue(clamp01(p.y), box.height) });
    const toScreen = (r, box) => ({
      left: box.left + r.x * box.width, top: box.top + r.y * box.height,
      right: box.left + (r.x + r.w) * box.width, bottom: box.top + (r.y + r.h) * box.height,
    });

    function render() {
      if (destroyed) return;
      const shown = draft ?? region;
      hint.textContent = region || draft ? labels.hintAdjust : labels.hint;
      confirmButton.hidden = !region;
      confirmButton.style.setProperty("display", region ? "" : "none");
      if (!shown) {
        rect.style.setProperty("display", "none");
      } else {
        const box = getContentBox();
        const layerBox = layer.getBoundingClientRect();
        const screen = toScreen(shown, box);
        rect.style.setProperty("display", "block");
        rect.style.setProperty("left", `${screen.left - layerBox.left}px`);
        rect.style.setProperty("top", `${screen.top - layerBox.top}px`);
        rect.style.setProperty("width", `${screen.right - screen.left}px`);
        rect.style.setProperty("height", `${screen.bottom - screen.top}px`);
      }
      placeBar(shown);
    }

    /** ボタンは範囲の下、下に入らなければ上、どちらも入らなければ範囲の内側の下端に置く（ハンドルを隠さない）。 */
    function placeBar(shown) {
      const layerBox = layer.getBoundingClientRect();
      const barWidth = bar.offsetWidth || 180;
      const barHeight = bar.offsetHeight || 32;
      const gap = 14;
      let left = (layerBox.width - barWidth) / 2;
      let top = layerBox.height - barHeight - 12;
      if (shown) {
        const screen = toScreen(shown, getContentBox());
        const rl = screen.left - layerBox.left;
        const rt = screen.top - layerBox.top;
        const rr = screen.right - layerBox.left;
        const rb = screen.bottom - layerBox.top;
        left = (rl + rr) / 2 - barWidth / 2;
        if (rb + gap + barHeight <= layerBox.height) top = rb + gap;
        else if (rt - gap - barHeight >= 0) top = rt - gap - barHeight;
        else top = rb - barHeight - gap;
      }
      bar.style.setProperty("left", `${Math.min(Math.max(left, 8), Math.max(8, layerBox.width - barWidth - 8))}px`);
      bar.style.setProperty("top", `${Math.max(top, 8)}px`);
    }

    const stop = (event) => { event.preventDefault?.(); event.stopPropagation?.(); };

    function finishDrag(event) {
      if (!drag) return;
      const mode = drag.mode;
      if (mode === "new") {
        // 小さすぎる範囲（クリックだけなど）は採用せず、元の範囲を残す。
        region = normalizeRegion(draft) ?? drag.before;
        draft = null;
      }
      drag = null;
      try { layer.releasePointerCapture?.(event.pointerId); } catch { /* 捕捉していない */ }
      render();
    }

    layer.addEventListener("pointerdown", (event) => {
      stop(event);
      if (event.button !== 0) return;
      try { layer.setPointerCapture?.(event.pointerId); } catch { /* 捕捉できなくても続ける */ }
      const box = getContentBox();
      const p = toFraction(event, box);
      const hit = region ? hitTest(toScreen(region, box), event.clientX, event.clientY) : null;
      if (hit && hit !== "move") drag = { mode: "resize", handle: hit, base: region };
      else if (hit === "move") drag = { mode: "move", base: region, origin: p };
      else {
        drag = { mode: "new", origin: clampSnap(p, box), before: region };
        draft = null;
      }
    });
    layer.addEventListener("pointermove", (event) => {
      stop(event);
      const box = getContentBox();
      if (!drag) {
        const hit = region ? hitTest(toScreen(region, box), event.clientX, event.clientY) : null;
        layer.style.setProperty("cursor", hit ? CURSORS[hit] : "crosshair");
        return;
      }
      const p = toFraction(event, box);
      if (drag.mode === "resize") region = resizeRegion(drag.base, drag.handle, clampSnap(p, box));
      else if (drag.mode === "move") region = snapMoved(moveRegion(drag.base, p.x - drag.origin.x, p.y - drag.origin.y), box);
      else {
        const cur = clampSnap(p, box);
        draft = {
          x: Math.min(drag.origin.x, cur.x), y: Math.min(drag.origin.y, cur.y),
          w: Math.abs(drag.origin.x - cur.x), h: Math.abs(drag.origin.y - cur.y),
        };
      }
      render();
    });
    layer.addEventListener("pointerup", (event) => { stop(event); finishDrag(event); });
    layer.addEventListener("pointercancel", (event) => { stop(event); finishDrag(event); });
    for (const type of ["click", "dblclick", "contextmenu", "wheel"]) layer.addEventListener(type, stop);
    // ボタン上の操作は、範囲のドラッグとして扱わない。
    for (const type of ["pointerdown", "pointermove", "pointerup"]) bar.addEventListener(type, (event) => event.stopPropagation());

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      layer.remove();
      doc.removeEventListener("keydown", onKey, true);
    }
    function confirm() {
      const result = normalizeRegion(region);
      if (!result) return;
      destroy();
      onConfirm(result);
    }
    function cancel() {
      destroy();
      onCancel();
    }
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault?.();
        event.stopPropagation?.();
        cancel();
      } else if (event.key === "Enter" && region && event.target?.tagName !== "BUTTON") {
        // ボタンにフォーカスがあるときは、そのボタンの操作（click）に任せる。
        event.preventDefault?.();
        event.stopPropagation?.();
        confirm();
      }
    };
    const press = (action) => (event) => { event.preventDefault?.(); event.stopPropagation?.(); action(); };
    confirmButton.addEventListener("click", press(confirm));
    cancelButton.addEventListener("click", press(cancel));
    doc.addEventListener("keydown", onKey, true);
    render();
    return { layer, refresh: render, destroy };
  }

  globalThis.__cpaCrop = Object.freeze({
    MIN_SIZE, MAX_ENTRIES, SNAP_PX, HANDLE_HIT_PX,
    normalizeRegion, regionFromPoints, normalizeStore, computeView,
    resizeRegion, moveRegion, snapValue, snapMoved, hitTest, createEditor,
  });
})();
