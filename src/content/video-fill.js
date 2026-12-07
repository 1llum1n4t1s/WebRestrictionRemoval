"use strict";

/**
 * 動画黒帯除去（ワイド表示）content script。
 *
 * 全 http(s) ページの全フレームに注入され、`<video>` 要素に CSS `transform` を当てて
 * ウルトラワイド画面のレターボックス黒帯を除去する。
 *
 * **方式: モニターの縦横比だけ設定で受け取り、動画側の縦横比は要素ごとに自動検出**
 *   - 設定 (`videoFillTarget`) = ユーザーが選んだモニターのプリセット id（→ 目標縦横比）。
 *   - 各 `<video>` の intrinsic 縦横比 (videoWidth/videoHeight) を読み、
 *     `VideoFill.computeTransform` で「その動画を目標縦横比いっぱいに収める transform」を
 *     動画ごとに算出して inline style に `!important` で当てる。
 *   - 16:9 でも 21:9 シネマでも 4:3 でも、動画ごとに正しい倍率を出すので破綻しない。
 *   - 焼き込み黒帯（動画フレーム内に最初から入っている上下帯）は videoWidth/videoHeight に
 *     現れないため検出不能（どのツールでも同じ原理的限界）。
 *
 * 設計メモ:
 *   - inline `style.setProperty(..., "important")` はサイト stylesheet の !important にも勝つ
 *     （cascade 上、author origin で inline !important が最優先）。元の inline transform は
 *     WeakMap に退避し、撤去時に復元する。
 *   - `loadedmetadata` で intrinsic サイズ確定を待つ（videoWidth=0 の段階では計算不能）。
 *   - MutationObserver(subtree) で SPA / 遅延追加された video を追従。
 *   - iframe 内 `<video>`（YouTube 埋め込み等）も対象にするため manifest の all_frames は true。
 *   - 拡張リロード後の orphan 化を `chrome.runtime?.id` で検知し、observer 切断 + 復元する。
 *
 * 二重実行防止: `window.__cpaVideoFillRunning` フラグで同一フレーム内の重複起動を弾く。
 */

(() => {
  if (window.__cpaVideoFillRunning === true) return;
  window.__cpaVideoFillRunning = true;

  let enabled = false;
  let mode = VideoFill.DEFAULT_MODE;
  let targetAspect = VideoFill.targetAspect(VideoFill.DEFAULT_TARGET);

  /** el → 退避した元の inline transform / transform-origin（撤去時に復元）。
   *  /rere C2-Critical1 + CodeRabbit/Codex 4 巡目修正: 旧実装は別途 `modified` を Set で持って
   *  revertAll で iterate していたが、(1) detach された video の strong ref が残って GC を妨げる
   *  リーク、(2) WeakSet 化すると iterate 不可になり detach 済み video を revert できない退行、の
   *  二律背反があった。解決策として「detach を MutationObserver の removedNodes で検知して即
   *  revertVideo する」方式に変更し、tracker は original (WeakMap) 1 本に集約。detach 検知時に
   *  original から外れるので strong ref を持たず、revertAll() は DOM 上の video だけ走査すれば十分。 */
  const original = new WeakMap();
  let observer = null;
  /** observer コールバックの全 video 再走査を rAF で coalesce するためのハンドル (0 = 未予約)。
   *  CodeRabbit 4 巡目: all_frames:true + YouTube 等の高頻度 DOM 変更で mutation バッチごとに
   *  scanAndApply() を同期実行すると冗長なフル走査が積み重なる。detach の即時 revert は同期のまま、
   *  再適用だけ 1 フレームに 1 回へ間引く。observer は childList のみ監視で自前の style 書き込みは
   *  observe 対象外なので、disconnect→render→takeRecords→observe ガードは不要 (無限ループしない)。 */
  let scanRaf = 0;
  let orphaned = false;
  /** /rere C2-Critical1 修正: loadedmetadata listener の一括 abort 用 AbortController。
   *  活性化時だけ生成し、revertAll() 時に abort して全 listener を解除する。 */
  let metaListenerCtrl = null;
  /** loadedmetadata listener を attach 済みの video 集合 (二重登録防止)。
   *  Codex 4 巡目 P2 修正: 旧実装は DOM プロパティ `__cpaVfMetaAttached` で追跡していたが、
   *  revertAll() の abort で listener を全解除しても、detach 済み video のマーカーは
   *  `document.getElementsByTagName("video")` の走査外で取り残された。すると SPA がその video を
   *  reinsert + ユーザーが再 ON したとき、stale マーカーで ensureMetaListener が早期 return し、
   *  metadata 未ロードなら transform が永久に当たらなかった。WeakSet にして abort 時に
   *  破棄して次の活性化時に `new WeakSet()` を作れば、detach 済みも含めた全 video の追跡を O(1) で一括リセットでき、
   *  iterate 不可ゆえの取り残しが構造的に起きない (DOM プロパティ汚染も解消)。 */
  let metaAttached = null;

  function isActive() {
    return enabled === true;
  }

  function applyToVideo(v) {
    // metadata 待ちの間に detach された動画には、DOM 外で補正を残さない。
    if (!v.isConnected) return;
    // ゲーム画面拡大が範囲の指定中・拡大中の動画には重ねない（youtube-game-crop.js と PATTERN SYNC）。
    if (v.hasAttribute("data-cpa-game-crop")) {
      revertVideo(v);
      return;
    }
    const t = VideoFill.computeTransform(targetAspect, v.videoWidth, v.videoHeight, mode);
    if (!t) {
      // 補正不要（縦横比一致 or metadata 未確定）。既に当てていたら戻す。
      revertVideo(v);
      return;
    }
    if (!original.has(v)) {
      original.set(v, {
        transform: v.style.getPropertyValue("transform"),
        transformPriority: v.style.getPropertyPriority("transform"),
        origin: v.style.getPropertyValue("transform-origin"),
        originPriority: v.style.getPropertyPriority("transform-origin"),
      });
    }
    v.style.setProperty("transform", t, "important");
    v.style.setProperty("transform-origin", "center center", "important");
  }

  function revertVideo(v) {
    if (!original.has(v)) return;
    const o = original.get(v);
    if (o.transform) v.style.setProperty("transform", o.transform, o.transformPriority);
    else v.style.removeProperty("transform");
    if (o.origin) v.style.setProperty("transform-origin", o.origin, o.originPriority);
    else v.style.removeProperty("transform-origin");
    original.delete(v);
  }

  function revertAll() {
    if (!metaListenerCtrl) return;
    // DOM 上の video を走査して revert する。detach 済み video は observer の removedNodes 検知時に
    // 既に revertVideo 済みなので、ここで取りこぼしても OFF 後に transform が残ることはない。
    const vids = document.getElementsByTagName("video");
    for (let i = 0; i < vids.length; i++) revertVideo(vids[i]);
    // loadedmetadata listener を一括 abort し、attach 追跡 WeakSet も破棄して
    // 全 video 分 (detach 済み含む) を O(1) でリセットする。これで reinsert + 再 ON 時に
    // ensureMetaListener が確実に listener を貼り直せる (Codex 4 巡目 P2)。
    metaListenerCtrl.abort();
    metaListenerCtrl = null;
    metaAttached = null;
  }

  // intrinsic サイズが確定する loadedmetadata で再適用（videoWidth=0 の段階を取りこぼさない）。
  // /rere C2-Critical1 修正: AbortSignal を渡して revertAll 時の一括解除を可能にする。
  // 旧実装は listener を永久 attach + DOM マーカーで再 attach も防いでいたため、
  // master OFF 後も video element に listener が残り続け、closure 経由で module scope の
  // enabled/mode/targetAspect を chain capture して GC を妨げる潜在的リークがあった。
  function ensureMetaListener(v) {
    if (metaAttached.has(v)) return;
    metaAttached.add(v);
    const reapply = () => {
      if (isActive()) applyToVideo(v);
    };
    v.addEventListener("loadedmetadata", reapply, { signal: metaListenerCtrl.signal });
    v.addEventListener("__cpa-game-crop-hold", reapply, { signal: metaListenerCtrl.signal });
  }

  function scanAndApply() {
    const vids = document.getElementsByTagName("video");
    for (let i = 0; i < vids.length; i++) {
      ensureMetaListener(vids[i]);
      applyToVideo(vids[i]);
    }
  }

  // observer からの再走査を rAF で 1 フレーム 1 回に間引く (detach の即時 revert は呼び出し側で
  // 同期実行されるので、ここでは再適用だけを遅延させる)。orphan / OFF は rAF 内で再チェックする。
  function scheduleScan() {
    if (scanRaf !== 0) return;
    scanRaf = requestAnimationFrame(() => {
      scanRaf = 0;
      if (!chrome.runtime?.id) { teardownOrphan(); return; }
      if (isActive()) scanAndApply();
    });
  }

  function ensureObserver() {
    if (observer) return;
    observer = new MutationObserver((records) => {
      if (!chrome.runtime?.id) {
        teardownOrphan();
        return;
      }
      if (!isActive()) return;
      // Codex 4 巡目 P2 + リーク対策: DOM から外れた transform 済み video を即 revert する。
      // SPA が video を detach → ユーザーが機能 OFF → 同 video を再挿入、の順だと revertAll() は
      // DOM 上の video しか戻せず、detach 済み video に ON 時代の transform が残る (OFF なのに拡大表示
      // のまま再表示)。検出時点で revertVideo すれば再挿入時も素の状態に戻り、original WeakMap からも
      // 外れて element の GC を妨げない (旧 Set 方式の strong-ref リーク再発も防ぐ)。reparent (同一
      // バッチで再挿入された video) は isConnected===true で除外し、後続の scanAndApply で再適用する。
      for (const rec of records) {
        for (const node of rec.removedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === "VIDEO") {
            if (!node.isConnected) revertVideo(node);
          } else if (typeof node.querySelectorAll === "function") {
            const inner = node.querySelectorAll("video");
            for (let i = 0; i < inner.length; i++) {
              if (!inner[i].isConnected) revertVideo(inner[i]);
            }
          }
        }
      }
      scheduleScan();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function disconnectObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    // 予約済みの再走査 rAF も取り消す (disconnect 後に scanAndApply が走らないように)。
    if (scanRaf !== 0) {
      cancelAnimationFrame(scanRaf);
      scanRaf = 0;
    }
  }

  // 拡張リロード後の orphan content script: observer を止め、当てた transform を全て戻す。
  function teardownOrphan() {
    if (orphaned) return;
    orphaned = true;
    disconnectObserver();
    revertAll();
  }

  function applyState() {
    if (isActive()) {
      if (!metaListenerCtrl) {
        metaListenerCtrl = new AbortController();
        metaAttached = new WeakSet();
      }
      scanAndApply();
      ensureObserver();
    } else {
      disconnectObserver();
      revertAll();
    }
  }

  // 初回取得より新しい通知をキー単位で優先し、未変更キーは初回値で補完する。
  const updatedSettings = new Set();

  function applyStoredSettings(s, initial = false) {
    if (StorageKeys.VIDEO_FILL_ENABLED in s && (!initial || !updatedSettings.has(StorageKeys.VIDEO_FILL_ENABLED))) {
      if (!initial) updatedSettings.add(StorageKeys.VIDEO_FILL_ENABLED);
      enabled = s[StorageKeys.VIDEO_FILL_ENABLED] === true;
    }
    if (StorageKeys.VIDEO_FILL_MODE in s && (!initial || !updatedSettings.has(StorageKeys.VIDEO_FILL_MODE))) {
      if (!initial) updatedSettings.add(StorageKeys.VIDEO_FILL_MODE);
      mode = VideoFill.normalizeMode(s[StorageKeys.VIDEO_FILL_MODE]);
    }
    if (StorageKeys.VIDEO_FILL_TARGET in s && (!initial || !updatedSettings.has(StorageKeys.VIDEO_FILL_TARGET))) {
      if (!initial) updatedSettings.add(StorageKeys.VIDEO_FILL_TARGET);
      targetAspect = VideoFill.targetAspect(VideoFill.normalizeTarget(s[StorageKeys.VIDEO_FILL_TARGET]));
    }
    applyState();
  }

  function readSettingsAndApply() {
    if (!chrome.runtime?.id) {
      teardownOrphan();
      return;
    }
    chrome.storage.local
      .get([StorageKeys.VIDEO_FILL_ENABLED, StorageKeys.VIDEO_FILL_MODE, StorageKeys.VIDEO_FILL_TARGET])
      .then((s) => {
        // 削除済みキーも既定値へ戻すため、初回結果に全キーを含める。
        applyStoredSettings({
          [StorageKeys.VIDEO_FILL_ENABLED]: s[StorageKeys.VIDEO_FILL_ENABLED],
          [StorageKeys.VIDEO_FILL_MODE]: s[StorageKeys.VIDEO_FILL_MODE],
          [StorageKeys.VIDEO_FILL_TARGET]: s[StorageKeys.VIDEO_FILL_TARGET],
        }, true);
      })
      .catch(() => {});
  }

  // background からの部分通知は、有効なキーだけ更新する。
  chrome.runtime.onMessage.addListener((req, sender) => {
    if (!SenderCheck.isFromBackground(sender)) return;
    if (req?.action !== Actions.APPLY_VIDEO_FILL_CS) return;
    const d = req.data ?? {};
    const patch = {};
    if (typeof d.enabled === "boolean") patch[StorageKeys.VIDEO_FILL_ENABLED] = d.enabled;
    if (typeof d.mode === "string") patch[StorageKeys.VIDEO_FILL_MODE] = d.mode;
    if (typeof d.target === "string") patch[StorageKeys.VIDEO_FILL_TARGET] = d.target;
    applyStoredSettings(patch);
  });

  // 通知値を直接反映し、再取得の逆順完了による巻き戻りを防ぐ。
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const patch = {};
    for (const key of [StorageKeys.VIDEO_FILL_ENABLED, StorageKeys.VIDEO_FILL_MODE, StorageKeys.VIDEO_FILL_TARGET]) {
      if (key in changes) patch[key] = changes[key].newValue;
    }
    if (Object.keys(patch).length) applyStoredSettings(patch);
  });

  // CodeRabbit 4 巡目 (Major): ページ遷移時のリソース解放。orphan 検知 (chrome.runtime?.id) は
  // 拡張アンロードにしか反応しないため、ページライフサイクル側の後始末を補う。
  // bfcache 凍結 (persisted=true) では observer も一緒に凍結されて CPU を消費しない上、復帰時に
  // そのまま動き続けられるので温存し、実際にドキュメントが破棄される遷移 (persisted=false) でだけ
  // disconnectObserver() + revertAll() で teardownOrphan と同じ後始末をする。revertAll() は内部で
  // transform 復元 (WeakMap original) + metaListenerCtrl.abort() の両方を行う (CodeRabbit 後続指摘:
  // listener abort だけだと inline transform が復元されない。破棄遷移では見た目に影響しないが、
  // teardownOrphan とパターンを揃えて「pagehide = 完全な後始末」の不変条件を保つ)。
  window.addEventListener("pagehide", (e) => {
    if (e.persisted) return;
    disconnectObserver();
    revertAll();
  });

  readSettingsAndApply();
})();
