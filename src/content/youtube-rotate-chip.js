// YouTube のプレーヤー操作オーバーレイに「動画の回転」チップを出す。
// 回転そのものは video-rotate.js（全サイト共通）が行い、ここは操作の入口だけを持つ。
// 設定を持たないので、オーバーレイが他の機能（プレーヤー操作・ゲーム画面拡大・配信時刻）で
// すでに表示されているときだけ同じ枠へ相乗りし、単独でオーバーレイを出さない（既定 OFF を保つ）。
(() => {
  "use strict";
  if (window.__cpaYouTubeRotateChip) return;
  window.__cpaYouTubeRotateChip = true;

  // youtube-player-overlay.js が登録の増減ごとに document へ送る通知。
  const SECTIONS_EVENT = "__cpa-overlay-sections";
  const HOSTS = ["player", "crop", "broadcast"];
  let section = null;

  const message = (key) => chrome.i18n.getMessage(key);

  function makeButton(className, key, op) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `__cpa-rot-button ${className}`;
    button.textContent = message(key);
    button.title = message(key);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      // video-rotate.js は別の注入エントリなので、押された時点で公開口を引く。
      window.__cpaVideoRotate?.rotate(op);
    });
    return button;
  }

  function buildSection() {
    const el = document.createElement("div");
    el.className = "__cpa-ypc-group __cpa-rot-section";
    const label = document.createElement("span");
    label.className = "__cpa-ypc-label";
    label.textContent = message("videoRotateName");
    el.append(label,
      makeButton("__cpa-rot-left", "videoRotateLeft", "left"),
      makeButton("__cpa-rot-right", "videoRotateRight", "right"),
      makeButton("__cpa-rot-reset", "videoRotateReset", "reset"));
    // チップ上の操作が動画の再生切り替えやショートカットへ届かないようにする。
    for (const type of ["dblclick", "keydown", "keyup", "pointerdown"]) el.addEventListener(type, (event) => event.stopPropagation());
    return el;
  }

  function sync() {
    const overlay = window.__cpaYouTubeOverlay;
    if (!overlay) return;
    try {
      if (!chrome.runtime.id) return;
    } catch {
      return;
    }
    const wanted = HOSTS.some((name) => overlay.has(name));
    // mount / remove もこの通知を起こすので、状態が変わるときだけ呼んで往復しないようにする。
    if (wanted && !overlay.has("rotate")) {
      section ??= buildSection();
      overlay.mount("rotate", section);
    } else if (!wanted && overlay.has("rotate")) {
      overlay.remove("rotate");
    }
  }

  document.addEventListener(SECTIONS_EVENT, sync);
  // このスクリプトより先にオーバーレイが表示されていた場合の取りこぼしを拾う。
  sync();
})();
