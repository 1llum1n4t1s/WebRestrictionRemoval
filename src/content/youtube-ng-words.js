"use strict";

/**
 * YouTube の NG ワード: タイトルかチャンネル名が一致する動画を出さない。
 *
 * `searchFixerEnabled` (master) AND `ngWords` が ON で、有効な語が 1 つ以上あるときだけ動く。
 *   - 一覧のカードと終了画面はクラスで隠す（要素は削除しない）
 *   - 自動再生の「次の動画」が一致したら YouTube のキャンセルボタンを押す
 *   - Shorts の再生画面は一致した動画の音を消して次（戻ってきた場合は前）へ送る
 *
 * 対象外: URL を直接開いた視聴ページ、通知、検索候補、m.youtube.com、埋め込み。
 */

(() => {
  if (window.__cpaYtNgWordsRunning) return;
  window.__cpaYtNgWordsRunning = true;
  if (window !== window.top || location.hostname === "m.youtube.com") return;

  const HIDDEN_CLASS = "__cpa-yt-ngw-hidden";
  const SCAN_DEBOUNCE_MS = 150;
  // Shorts で URL が変わってから、前の動画と同じ表示を新しい動画の値とみなすまでの時間
  const SHORTS_SETTLE_MS = 1500;
  const SHORTS_SKIP_LIMIT = 20;
  // 送ってから、動画が変わらなければ失敗とみなすまでの時間
  const SHORTS_RETRY_MS = 2000;
  // 再生終了後は表示切替が属性変化だけのことがあるため、回数を決めて見直す
  const ENDED_RESCAN_MS = [0, 300, 1000];

  const LOCKUP_ROW = "yt-content-metadata-view-model .ytContentMetadataViewModelMetadataRow";
  const LOCKUP_CHANNEL_LINK = 'a[href^="/@"], a[href^="/channel/"]';

  /** 共通 lockup のチャンネル名。1 行目のリンク、無ければ 1 行目の文字列（コラボや関連動画）。 */
  function readLockupChannel(card) {
    const row = card.querySelector(LOCKUP_ROW);
    if (!row) return "";
    return (row.querySelector(LOCKUP_CHANNEL_LINK) ?? row).textContent.trim();
  }

  /*
   * 面ごとの定義。title / channel は [セレクタ, 属性名] の候補順（属性名なしは textContent）。
   * unit は隠す単位（祖先に無ければカード自身）、keep に当たるカードは隠さない。
   */
  const SURFACES = [
    { card: "yt-lockup-view-model", unit: "ytd-rich-item-renderer",
      title: [["h3.ytLockupMetadataViewModelHeadingReset", "title"], ["a.ytLockupMetadataViewModelTitle"]],
      channel: readLockupChannel },
    { card: "ytd-video-renderer",
      title: [["a#video-title", "title"], ["a#video-title"]],
      channel: [["#channel-info ytd-channel-name#channel-name yt-formatted-string#text"]] },
    { card: "ytm-shorts-lockup-view-model-v2", unit: "div.ytGridShelfViewModelGridShelfItem, ytd-rich-item-renderer",
      title: [["h3.shortsLockupViewModelHostMetadataTitle a[title]", "title"]],
      channel: [] },
    { card: "ytd-playlist-panel-video-renderer", keep: "[selected]",
      title: [["span#video-title", "title"], ["span#video-title"]],
      channel: [["span#byline"]] },
    { card: "ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-playlist-video-renderer, ytd-reel-item-renderer",
      unit: "ytd-rich-item-renderer",
      title: [["#video-title", "title"], ["#video-title"]],
      channel: [["ytd-channel-name #text"]] },
    { card: "a.ytp-videowall-still",
      title: [[".ytp-videowall-still-info-title"]],
      channel: [[".ytp-videowall-still-info-author"]] },
    { card: "a.ytp-modern-videowall-still",
      title: [[".ytp-modern-videowall-still-info-title"]],
      channel: [[".ytp-modern-videowall-still-info-author"]] },
    { card: "div.ytp-ce-element.ytp-ce-video",
      title: [[".ytp-ce-video-title"]],
      channel: [] },
    // 検索結果の右側の公式パネル。見出し（ゲーム名・アーティスト名）が一致したら丸ごと隠す
    { card: "ytd-universal-watch-card-renderer",
      title: [["ytd-watch-card-rich-header-renderer ytd-channel-name yt-formatted-string#text"]],
      channel: [] },
    { card: "ytd-watch-card-hero-video-renderer",
      title: [["a#watch-card-title"]],
      channel: [] },
    { card: "ytd-watch-card-compact-video-renderer",
      title: [["yt-formatted-string.title"]],
      channel: [["yt-formatted-string.byline"]] },
  ];

  const AUTONAV = {
    // overlay とボタンは同じプレーヤー内から取る（別のプレーヤーの組み合わせで取り消さない）
    player: "#movie_player",
    overlay: ".ytp-autonav-endscreen-countdown-overlay",
    title: [[".ytp-autonav-endscreen-upnext-title"]],
    channel: [[".ytp-autonav-endscreen-upnext-author"]],
    cancel: "button.ytp-autonav-endscreen-upnext-cancel-button",
    cancelledClass: "ytp-autonav-endscreen-cancelled-state",
  };

  const SHORTS = {
    // 枠は先の分まで並ぶので、再生中の描画部品を持つ枠だけを選ぶ（id が何本目かを表す）
    sequence: "ytd-shorts div.reel-video-in-sequence-new:has(ytd-reel-video-renderer)",
    title: [["yt-shorts-video-title-view-model h1.ytShortsVideoTitleViewModelShortsVideoTitle"]],
    channel: [["span.ytReelChannelBarViewModelChannelName > a"]],
    video: "ytd-shorts video",
    up: "#navigation-button-up button",
    down: "#navigation-button-down button",
  };

  const PLAYER = ".html5-video-player";
  const PLAYER_SURFACES = ".ytp-videowall-still, .ytp-modern-videowall-still, .ytp-ce-element, "
    + AUTONAV.overlay;

  let active = false;
  let compiled = null;
  /** @type {MutationObserver|null} */
  let observer = null;
  /** カードごとの前回の判定。要素が使い回されたら署名が変わって判定し直す。 */
  let judged = new WeakMap();
  let debounceTimer = 0;
  const rescanTimers = new Set();
  let cancelledKey = "";

  // Shorts の状態
  let lastShort = null; // 直近に判定した動画 { id, index, title, channel, up }
  let pendingShort = null; // URL は変わったが表示の確定待ち { id, since }
  let sentId = ""; // 送った動画（同じ動画で連打しない）
  let sentAt = 0;
  let sentUp = false; // 上へ送り、下への送り直しがまだ
  let skipStreak = 0;
  let mutedVideo = null; // 自分で消音した video
  let wordsKey = "";

  function readText(root, candidates) {
    for (const [selector, attribute] of candidates) {
      const node = root.querySelector(selector);
      const value = (attribute ? node?.getAttribute(attribute) : node?.textContent)?.trim();
      if (value) return value;
    }
    return "";
  }

  const matches = (text) => text !== "" && SearchFixer.matchesNgWords(compiled, text);

  // ---------- カード ----------

  function scanCards() {
    const hide = new Set();
    for (const surface of SURFACES) {
      for (const card of document.querySelectorAll(surface.card)) {
        if (surface.keep && card.matches(surface.keep)) continue;
        const title = readText(card, surface.title);
        const channel = typeof surface.channel === "function"
          ? surface.channel(card)
          : readText(card, surface.channel);
        const signature = `${title}\n${channel}`;
        let entry = judged.get(card);
        if (entry?.signature !== signature) {
          entry = { signature, hit: matches(title) || matches(channel) };
          judged.set(card, entry);
        }
        if (entry.hit) hide.add((surface.unit && card.closest(surface.unit)) || card);
      }
    }
    // 差し替わった枠にクラスが残らないよう、今回の対象以外からは外す
    for (const node of document.querySelectorAll(`.${HIDDEN_CLASS}`)) {
      if (!hide.has(node)) node.classList.remove(HIDDEN_CLASS);
    }
    for (const node of hide) node.classList.add(HIDDEN_CLASS);
  }

  // ---------- 自動再生 ----------

  function checkAutonav() {
    const player = document.querySelector(AUTONAV.player);
    const overlay = player?.querySelector(AUTONAV.overlay);
    const button = player?.querySelector(AUTONAV.cancel);
    // 非表示の間は前の動画の文言が残るので、画面に出ているときだけ扱う
    if (!overlay || !button || button.getClientRects().length === 0 || button.closest(`.${AUTONAV.cancelledClass}`)) {
      cancelledKey = "";
      return;
    }
    const title = readText(overlay, AUTONAV.title);
    const channel = readText(overlay, AUTONAV.channel);
    if (!matches(title) && !matches(channel)) return;
    const key = `${location.href}\n${title}`;
    if (key === cancelledKey) return;
    cancelledKey = key;
    button.click();
  }

  // ---------- Shorts の再生画面 ----------

  function muteShort() {
    const video = document.querySelector(SHORTS.video);
    // 利用者が消音している video には触れない（戻すときに勝手に解除しないため）
    if (!video || video.muted) return;
    video.muted = true;
    mutedVideo = video;
  }

  function unmuteShort() {
    if (mutedVideo) mutedVideo.muted = false;
    mutedVideo = null;
  }

  function resetShorts() {
    unmuteShort();
    lastShort = null;
    pendingShort = null;
    sentId = "";
    skipStreak = 0;
  }

  function pickShortsButton(up) {
    if (up) {
      const previous = document.querySelector(SHORTS.up);
      if (previous && !previous.disabled && previous.getClientRects().length > 0) return previous;
    }
    const next = document.querySelector(SHORTS.down);
    return next && !next.disabled ? next : null;
  }

  /**
   * 表示中の Shorts を判定して記録する。URL だけ先に変わって前の動画の表示が残る間は null。
   * @returns {boolean|null} 一致したか
   */
  function judgeShort(id, index, title, channel) {
    if (lastShort?.id === id) {
      // 表示だけ先に次の動画へ変わった場合は URL の更新を待つ
      if (index !== lastShort.index) return null;
      lastShort.title = title;
      lastShort.channel = channel;
      return matches(title) || matches(channel);
    }
    if (pendingShort?.id !== id) {
      pendingShort = { id, since: Date.now() };
      rescanLater(SHORTS_SETTLE_MS);
    }
    const settled = !lastShort || Date.now() - pendingShort.since >= SHORTS_SETTLE_MS;
    const fresh = (key, value) => settled || (index !== lastShort.index && value !== lastShort[key]);
    const titleHit = matches(title);
    const channelHit = matches(channel);
    const hit = titleHit || channelHit;
    if (hit && !((titleHit && fresh("title", title)) || (channelHit && fresh("channel", channel)))) {
      muteShort(); // 一致の疑いがある間は音だけ止めて確定を待つ
      return null;
    }
    if (!hit && !fresh("title", title)) return null;
    lastShort = { id, index, title, channel, up: lastShort !== null && index < lastShort.index };
    pendingShort = null;
    sentId = "";
    return hit;
  }

  function checkShorts() {
    const id = location.pathname.match(YouTubeShorts.SHORTS_PATH_RE)?.[1];
    if (!id) {
      resetShorts();
      return;
    }
    const sequence = document.querySelector(SHORTS.sequence);
    if (!sequence) return;
    const title = readText(document, SHORTS.title);
    const channel = readText(document, SHORTS.channel);
    if (!title && !channel) return;
    const hit = judgeShort(id, Number(sequence.id), title, channel);
    if (hit === null) return;
    if (!hit) {
      skipStreak = 0;
      unmuteShort();
      return;
    }
    skipShort(id);
  }

  /** 一致した Shorts を送る。消音は送っている間だけで、送るのをやめたら音を戻す。 */
  function skipShort(id) {
    let button = null;
    if (sentId === id) {
      if (Date.now() - sentAt < SHORTS_RETRY_MS) {
        muteShort();
        return;
      }
      // 上へ抜けられなかった場合だけ、下へ 1 回送り直す
      if (sentUp) button = pickShortsButton(false);
    } else if (skipStreak < SHORTS_SKIP_LIMIT) {
      button = pickShortsButton(lastShort.up);
      if (button) skipStreak += 1;
    }
    if (!button) {
      unmuteShort();
      return;
    }
    muteShort();
    sentId = id;
    sentAt = Date.now();
    sentUp = button !== document.querySelector(SHORTS.down);
    rescanLater(SHORTS_RETRY_MS);
    button.click();
  }

  // ---------- 走査の予約 ----------

  function scan() {
    clearTimeout(debounceTimer);
    debounceTimer = 0;
    if (!active) return;
    if (!chrome?.runtime?.id) {
      deactivate();
      return;
    }
    scanCards();
    checkAutonav();
    checkShorts();
  }

  function scheduleScan() {
    if (!chrome?.runtime?.id) {
      deactivate();
      return;
    }
    if (!debounceTimer) debounceTimer = setTimeout(scan, SCAN_DEBOUNCE_MS);
  }

  function rescanLater(delay) {
    const timer = setTimeout(() => {
      rescanTimers.delete(timer);
      scan();
    }, delay);
    rescanTimers.add(timer);
  }

  function onEnded() {
    for (const delay of ENDED_RESCAN_MS) rescanLater(delay);
  }

  /** プレーヤー内は再生中に変化し続けるため、終了画面と自動再生に関わる変化だけ拾う。 */
  function isRelevantMutation(mutation) {
    const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
    if (!target?.closest(PLAYER) || target.closest(PLAYER_SURFACES)) return true;
    return [...mutation.addedNodes].some((node) =>
      node.nodeType === 1 && (node.matches(PLAYER_SURFACES) || node.querySelector(PLAYER_SURFACES) !== null));
  }

  function onMutations(mutations) {
    if (mutations.some(isRelevantMutation)) scheduleScan();
  }

  // ---------- activate / deactivate ----------

  function activate() {
    if (active) return;
    active = true;
    observer = new MutationObserver(onMutations);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["href", "title", "selected"],
    });
    document.addEventListener("yt-navigate-finish", scan);
    document.addEventListener("yt-page-data-updated", scan);
    document.addEventListener("ended", onEnded, true);
    document.addEventListener("playing", scheduleScan, true);
  }

  function deactivate() {
    if (!active) return;
    active = false;
    observer?.disconnect();
    observer = null;
    document.removeEventListener("yt-navigate-finish", scan);
    document.removeEventListener("yt-page-data-updated", scan);
    document.removeEventListener("ended", onEnded, true);
    document.removeEventListener("playing", scheduleScan, true);
    clearTimeout(debounceTimer);
    debounceTimer = 0;
    for (const timer of rescanTimers) clearTimeout(timer);
    rescanTimers.clear();
    resetShorts();
    cancelledKey = "";
    for (const node of document.querySelectorAll(`.${HIDDEN_CLASS}`)) node.classList.remove(HIDDEN_CLASS);
  }

  CleanerCore.subscribeStored({
    keys: [StorageKeys.SEARCH_FIXER_ENABLED, StorageKeys.SEARCH_FIXER_FEATURES, StorageKeys.SEARCH_FIXER_NG_WORDS],
    applyAction: Actions.APPLY_SEARCH_FIXER_CS,
    onStored(stored) {
      const words = SearchFixer.compileNgWords(stored[StorageKeys.SEARCH_FIXER_NG_WORDS]);
      const on = stored[StorageKeys.SEARCH_FIXER_ENABLED] === true
        && SearchFixer.mergeFeatures(stored[StorageKeys.SEARCH_FIXER_FEATURES]).ngWords === true
        && words.plain.length + words.regex.length > 0;
      if (!on) {
        deactivate();
        return;
      }
      // 他の設定の保存でも呼ばれるため、語が同じなら Shorts の送り状態を保つ
      const key = JSON.stringify([words.plain, words.regex.map(String)]);
      if (active && key === wordsKey) return;
      wordsKey = key;
      compiled = words;
      judged = new WeakMap();
      resetShorts();
      activate();
      scan();
    },
  });

  // bfcache 凍結は状態を残し、実際の破棄だけ解放する（youtube-playlist-reverse.js と同じ）。
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) deactivate();
  });
})();
