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
    const cx = content.left + r.x * content.width + rw / 2;
    const cy = content.top + r.y * content.height + rh / 2;
    const top = content.top - box.top + r.y * content.height;
    const left = content.left - box.left + r.x * content.width;
    return {
      scale: round(scale),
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

  /**
   * 値（0〜1）が端（既定は映像の端 0 / 1。object-fit: cover などで一部しか見えないときは見えている範囲 lo / hi）から
   * SNAP_PX 以内なら端へ吸着させる。sizePx はその軸の映像の長さ。
   */
  function snapValue(value, sizePx, lo = 0, hi = 1) {
    if (!(sizePx > 0)) return value;
    if ((value - lo) * sizePx <= SNAP_PX) return lo;
    if ((hi - value) * sizePx <= SNAP_PX) return hi;
    return value;
  }

  const FULL = Object.freeze({ left: 0, top: 0, right: 1, bottom: 1 });

  /** 移動中の範囲の端を、映像（見えている範囲 bounds）の端へ吸着させる（大きさは変えない）。 */
  function snapMoved(region, box, bounds = FULL) {
    const axis = (start, size, px, lo, hi) => {
      if ((start - lo) * px <= SNAP_PX && size <= hi - lo) return lo;
      if ((hi - start - size) * px <= SNAP_PX && size <= hi - lo) return hi - size;
      return start;
    };
    return {
      ...region,
      x: axis(region.x, region.w, box.width, bounds.left, bounds.right),
      y: axis(region.y, region.h, box.height, bounds.top, bounds.bottom),
    };
  }

  const readInline = (element, prop) => [element.style.getPropertyValue(prop), element.style.getPropertyPriority(prop)];

  function isOwnInline(element, record, prop) {
    const applied = record.applied[prop];
    return applied !== undefined && readInline(element, prop).every((x, i) => x === applied[i]);
  }

  /** 値を inline !important で当てる。今の値が自分の値でなければ、それを新しい元の値にする。 */
  function writeInline(element, record, prop, value) {
    if (!isOwnInline(element, record, prop)) record.saved[prop] = readInline(element, prop);
    element.style.setProperty(prop, value, "important");
    record.applied[prop] = readInline(element, prop);
  }

  /** 自分の値のままなら元の値へ戻す。サイトや別の機能が書き換えた値は残す。 */
  function revertInline(element, record, prop) {
    if (isOwnInline(element, record, prop)) {
      const [value, priority] = record.saved[prop];
      if (value) element.style.setProperty(prop, value, priority);
      else element.style.removeProperty(prop);
    }
    delete record.applied[prop];
    delete record.saved[prop];
  }

  const KINDS = ["rotate", "crop", "image"];
  const LEFTOVER_PROPS = ["rotate", "scale", "transform", "transform-origin", "translate", "clip-path"];
  const leftoverAttr = (kind) => `data-cpa-style-${kind}`;

  function persistInline(element, kind, record) {
    const name = leftoverAttr(kind);
    const entries = Object.keys(record.applied).map((prop) => [prop, [...record.saved[prop], ...record.applied[prop]]]);
    if (!entries.length) {
      element.removeAttribute?.(name);
      return;
    }
    const text = JSON.stringify(Object.fromEntries(entries));
    if (element.getAttribute?.(name) !== text) element.setAttribute?.(name, text);
  }

  /** 要素の属性に残った書き込みを戻して属性を消す。 */
  function restoreElement(element, kind) {
    const name = leftoverAttr(kind);
    const text = element.getAttribute?.(name);
    if (text === null || text === undefined) return;
    try {
      const entries = JSON.parse(text);
      for (const prop of LEFTOVER_PROPS) {
        const entry = entries?.[prop];
        if (!Array.isArray(entry) || entry.length !== 4 || !entry.every((x) => typeof x === "string")) continue;
        revertInline(element, { saved: { [prop]: entry.slice(0, 2) }, applied: { [prop]: entry.slice(2) } }, prop);
      }
    } catch { }
    element.removeAttribute(name);
  }

  /**
   * 入れ直し前の書き込みを戻し、残った拡大の目印を外す。
   */
  function restoreLeftovers(root) {
    if (!root?.querySelectorAll) return;
    for (const kind of KINDS) {
      for (const element of root.querySelectorAll(`[${leftoverAttr(kind)}]`)) restoreElement(element, kind);
    }
    for (const element of root.querySelectorAll("[data-cpa-game-crop]")) {
      element.removeAttribute("data-cpa-game-crop");
      element.dispatchEvent(new Event("__cpa-game-crop-hold"));
    }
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
   *   - getVisibleBox: 映像部分のうち見えている矩形（画面座標）を返す関数。省略時は映像部分の全体
   *   - initial: 調整を始める範囲（無ければ新しく囲む）
   *   - labels: { hint, hintAdjust, confirm, cancel }
   *   - onConfirm(region) / onCancel(): 確定・取消のとき（レイヤーを片付けた後）に呼ぶ
   * 戻り値: { layer, refresh(), destroy() }。destroy は何度呼んでもよい。
   */
  function createEditor({ container, getContentBox, getVisibleBox, initial = null, labels, onConfirm, onCancel }) {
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
      "box-shadow": "0 0 0 100vmax rgba(0, 0, 0, 0.45)", "pointer-events": "none", display: "none",
    });
    rect.className = "__cpa-gc-rect";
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
    /** 見えている範囲（映像部分に対する割合）。 */
    function boundsOf(box) {
      const visible = getVisibleBox?.();
      if (!visible || !(box.width > 0) || !(box.height > 0)) return FULL;
      return {
        left: clamp01((visible.left - box.left) / box.width), top: clamp01((visible.top - box.top) / box.height),
        right: clamp01((visible.left + visible.width - box.left) / box.width), bottom: clamp01((visible.top + visible.height - box.top) / box.height),
      };
    }
    const clampSnap = (p, box) => {
      const b = boundsOf(box);
      const clip = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
      return {
        x: snapValue(clip(p.x, b.left, b.right), box.width, b.left, b.right),
        y: snapValue(clip(p.y, b.top, b.bottom), box.height, b.top, b.bottom),
      };
    };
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
        region = normalizeRegion(draft) ?? drag.before;
        draft = null;
      }
      drag = null;
      try { layer.releasePointerCapture?.(event.pointerId); } catch { }
      render();
    }

    layer.addEventListener("pointerdown", (event) => {
      stop(event);
      if (event.button !== 0) return;
      try { layer.setPointerCapture?.(event.pointerId); } catch { }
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
      else if (drag.mode === "move") {
        const bounds = boundsOf(box);
        const moved = moveRegion(drag.base, p.x - drag.origin.x, p.y - drag.origin.y);
        const keep = (v, size, lo, hi) => (size <= hi - lo ? Math.min(Math.max(v, lo), hi - size) : v);
        region = snapMoved({ ...moved, x: keep(moved.x, moved.w, bounds.left, bounds.right), y: keep(moved.y, moved.h, bounds.top, bounds.bottom) }, box, bounds);
      }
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
      } else if (event.key === "Enter" && region && !bar.contains(layer.getRootNode?.().activeElement ?? null)) {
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

  /**
   * 操作チップの位置・大きさの判定に使う動画の枠。回転（video-rotate.js）・ゲーム画面拡大の間は見かけの矩形が
   * 枠と食い違うため、変形前の配置から求める（90 度回した動画が「小さい動画」と扱われて、元に戻すボタンを
   * 出せなくなるのを防ぐ）。video-crop.js / video-tools.js / video-adjust-overlay.js が共有する。
   */
  function videoBox(video) {
    const rect = video.getBoundingClientRect();
    const parent = video.offsetParent;
    const place = globalThis.__cpaVideoPlace;
    const cropped = video.hasAttribute("data-cpa-game-crop") || Boolean(place?.has(video, "crop"));
    const rotated = Boolean(window.__cpaVideoRotate?.angle(video));
    if (!cropped && !rotated) return rect;
    if (!parent) {
      const { offsetWidth: width, offsetHeight: height } = video;
      if (cropped || !width || !height || getComputedStyle(video).position !== "fixed") return rect;
      const left = rect.left + (rect.width - width) / 2;
      const top = rect.top + (rect.height - height) / 2;
      return { left, top, width, height, right: left + width, bottom: top + height };
    }
    const root = parent === document.body && getComputedStyle(parent).position === "static";
    const base = root ? { left: -window.scrollX, top: -window.scrollY } : parent.getBoundingClientRect();
    const left = base.left + (root ? 0 : parent.clientLeft - parent.scrollLeft) + video.offsetLeft;
    const top = base.top + (root ? 0 : parent.clientTop - parent.scrollTop) + video.offsetTop;
    const site = place?.siteBox(video) ?? { left: 0, top: 0, width: video.offsetWidth, height: video.offsetHeight };
    const { width, height } = site;
    const x = left + site.left;
    const y = top + site.top;
    return { left: x, top: y, width, height, right: x + width, bottom: y + height };
  }

  /** 回転した映像を広げられる枠の大きさ。動画の中央に重なり、幅か高さが動画と同じ祖先（左右・上下の余白を持つ
   *  プレーヤー）まで広げる。切り抜く祖先より外へは広げない。 */
  function frameSize(video) {
    const width = video.offsetWidth;
    const height = video.offsetHeight;
    const frame = { width, height };
    const center = (rect) => [rect.left + rect.width / 2, rect.top + rect.height / 2];
    let origin = null;
    for (let node = video.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const clips = [style.overflowX, style.overflowY].some((value) => value && value !== "visible");
      if (node.clientWidth > 0 && node.clientHeight > 0) {
        origin ??= center(video.getBoundingClientRect());
        const [x, y] = center(node.getBoundingClientRect());
        const sameWidth = Math.abs(node.clientWidth - width) <= 2;
        const sameHeight = Math.abs(node.clientHeight - height) <= 2;
        if (Math.abs(x - origin[0]) > 2 || Math.abs(y - origin[1]) > 2 || !(sameWidth || sameHeight)) break;
        frame.width = Math.max(frame.width, node.clientWidth);
        frame.height = Math.max(frame.height, node.clientHeight);
      }
      if (clips) break;
    }
    return frame;
  }

  globalThis.__cpaCrop = Object.freeze({
    MIN_SIZE, MAX_ENTRIES, SNAP_PX, HANDLE_HIT_PX, videoBox, frameSize,
    normalizeRegion, regionFromPoints, normalizeStore, computeView,
    resizeRegion, moveRegion, snapValue, snapMoved, hitTest, createEditor,
    isOwnInline, writeInline, revertInline, persistInline,
  });

  restoreLeftovers(globalThis.document);
})();
