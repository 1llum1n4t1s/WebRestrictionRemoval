"use strict";

/**
 * YouTube のホームで、登録していないチャンネルの動画カードを出さない。
 *
 * `searchFixerEnabled` (master) AND `hideUnsubscribedHome` が ON のときだけ動く。
 *   - 登録一覧は /feed/channels の同一オリジン GET で取り、sessionStorage に短時間だけ置く
 *   - ホームの grid 直下のカードだけをクラスで隠す（要素は削除しない）
 *   - 追加分が続けて全部隠れたら自動読み込みを止め、「さらに読み込む」ボタンに切り替える
 * 一覧を確定できないとき（初回の取得中・失敗・未ログイン・アカウント不一致など）は何も隠さない。
 * 同じアカウントの一覧の取り直し中だけは、直前の一覧で判定を続ける。
 */

(() => {
  if (window.__cpaYtUnsubscribedHomeRunning) return;
  window.__cpaYtUnsubscribedHomeRunning = true;
  if (window !== window.top || location.hostname === "m.youtube.com") return;

  const HIDDEN_CLASS = "__cpa-yt-unsub-hidden";
  const BLOCKED_CLASS = "__cpa-yt-unsub-blocked";
  const BUTTON_CLASS = "__cpa-yt-unsub-more";
  const SCAN_DEBOUNCE_MS = 150;
  // 続けてこの回数、追加分が全部隠れたら自動読み込みを止める
  const HIDDEN_BATCH_LIMIT = 2;

  const CONTENTS = 'ytd-browse[page-subtype="home"] ytd-rich-grid-renderer > #contents';
  const CARDS = `${CONTENTS} > ytd-rich-item-renderer`;
  const CONTINUATION = `${CONTENTS} > ytd-continuation-item-renderer`;
  const CHANNEL_LINKS = ".ytLockupMetadataViewModelMetadata a[href], ytd-channel-name a[href]";
  const AD = "ytd-ad-slot-renderer";
  const SUBSCRIBE_CONTROLS = "ytd-subscribe-button-renderer, yt-subscribe-button-view-model";

  let active = false;
  /** @type {MutationObserver|null} */
  let observer = null;
  let debounceTimer = 0;

  /** @type {{account: string, ts: number, keys: Set<string>}|null} */
  let list = null;
  /** @type {string|null} 表示中ページのアカウント識別子。null は未読。 */
  let account = null;
  /** @type {AbortController|null} 取得中の要求 */
  let pending = null;
  let failedAt = null;

  // 読込後に URL が変わるか登録状態を操作したら、document の ytInitialData は古いものとして使わない
  const loadedPage = location.pathname + location.search;
  let documentStale = false;
  let harvested = false;

  // 読み込み停止の状態
  let counted = new WeakSet();
  let lastContinuation = null;
  let hiddenBatches = 0;
  let released = false;
  /** @type {HTMLButtonElement|null} */
  let button = null;

  // ---------- 登録一覧 ----------

  const scriptsText = () => Array.from(document.scripts, (script) => script.textContent).join("\n");

  /** HTML 全文か script 本文の `var ytInitialData = {...};` を読む（JSON 内に `</script>` は現れない）。 */
  function parseInitialData(text) {
    const start = text.indexOf("var ytInitialData");
    if (start < 0) return null;
    const end = text.indexOf("</script>", start);
    const statement = text.slice(start, end < 0 ? text.length : end);
    try {
      return JSON.parse(statement.slice(statement.indexOf("{"), statement.lastIndexOf("}") + 1));
    } catch {
      return null;
    }
  }

  const isFresh = (ts) => Number.isFinite(ts) && Date.now() >= ts && Date.now() - ts < SearchFixer.SUBS_KEYS_TTL_MS;

  function storeList(owner, keys, ts) {
    list = { account: owner, ts, keys: new Set(keys) };
    try {
      sessionStorage.setItem(SearchFixer.SUBS_KEYS_CACHE_KEY, JSON.stringify({ account: owner, ts, keys }));
    } catch {
      // 保存できなくてもこのページの間はメモリの一覧を使う
    }
  }

  function readCache(owner) {
    try {
      const cache = JSON.parse(sessionStorage.getItem(SearchFixer.SUBS_KEYS_CACHE_KEY));
      if (cache?.account !== owner || !isFresh(cache.ts) || !Array.isArray(cache.keys) || !cache.keys.length) return null;
      return { account: owner, ts: cache.ts, keys: new Set(cache.keys) };
    } catch {
      return null;
    }
  }

  async function fetchKeys(owner, signal) {
    const response = await fetch("/feed/channels", {
      credentials: "same-origin",
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(SearchFixer.SUBS_FETCH_TIMEOUT_MS)]),
    });
    if (!response.ok) return null;
    if (Number(response.headers.get("content-length")) > SearchFixer.SUBS_KEYS_MAX_BODY_CHARS) return null;
    const html = await response.text();
    if (html.length > SearchFixer.SUBS_KEYS_MAX_BODY_CHARS) return null;
    if (SearchFixer.extractYouTubeAccountKey(html) !== owner) return null;
    const parsed = SearchFixer.parseSubscribedChannelKeys(parseInitialData(html));
    return parsed.complete ? parsed.keys : null;
  }

  function loadList(owner) {
    // 失敗の直後は取り直さない（取得を連発しない）
    if (pending || (failedAt !== null && Date.now() - failedAt < SearchFixer.SUBS_KEYS_TTL_MS)) return;
    const controller = new AbortController();
    pending = controller;
    fetchKeys(owner, controller.signal).catch(() => null).then((keys) => {
      // OFF や登録操作で中止した要求の結果は使わない
      if (pending !== controller) return;
      pending = null;
      if (keys) {
        failedAt = null;
        storeList(owner, keys, Date.now());
      } else {
        failedAt = Date.now();
        list = null;
        console.log("[Vuora] 登録チャンネルの一覧を確定できないため、ホームは隠さない");
      }
      scan();
    });
  }

  function abortLoad() {
    pending?.abort();
    pending = null;
  }

  const readAccount = () => (account ??= SearchFixer.extractYouTubeAccountKey(scriptsText()));

  /** 使える一覧を返す。無ければ取得を始め、取り直し中だけ同じアカウントの直前の一覧を返す。 */
  function ensureList() {
    const owner = readAccount();
    if (!owner) return null;
    if (list?.account === owner && isFresh(list.ts)) return list;
    const cached = readCache(owner);
    if (cached) {
      list = cached;
      return list;
    }
    loadList(owner);
    return pending && list?.account === owner ? list : null;
  }

  /** /feed/channels を直接開いた場合は、通信せずに document の内容で一覧を更新する。 */
  function harvestDocument() {
    if (harvested || documentStale || performance.now() >= SearchFixer.SUBS_KEYS_TTL_MS) return;
    const owner = readAccount();
    if (!owner) return;
    // 解析は重いので、成否にかかわらず 1 つの document につき 1 回だけ
    harvested = true;
    // document の内容は読込時点のもの
    const loadedAt = Date.now() - performance.now();
    const script = Array.from(document.scripts).find((node) => node.textContent.includes("var ytInitialData"));
    const parsed = SearchFixer.parseSubscribedChannelKeys(script ? parseInitialData(script.textContent) : null);
    if (parsed.complete) storeList(owner, parsed.keys, Math.ceil(loadedAt));
  }

  function onSubscribeClick(event) {
    if (!event.target?.closest?.(SUBSCRIBE_CONTROLS)) return;
    documentStale = true;
    // 直前の一覧は取り直し中の判定に残し、期限切れ扱いにする
    if (list) list.ts = -Infinity;
    failedAt = null;
    abortLoad();
    try {
      sessionStorage.removeItem(SearchFixer.SUBS_KEYS_CACHE_KEY);
    } catch {}
  }

  // ---------- 読み込みの停止 ----------

  function onLoadMore() {
    released = true;
    showStopper(null);
  }

  /** contents を渡すと自動読み込みを止めてボタンを出し、null なら解除する。 */
  function showStopper(contents) {
    document.documentElement.classList.toggle(BLOCKED_CLASS, contents !== null);
    if (!contents) {
      button?.remove();
      button = null;
      return;
    }
    if (button?.isConnected) return;
    button = document.createElement("button");
    button.type = "button";
    button.className = BUTTON_CLASS;
    button.textContent = chrome.i18n.getMessage("ytUnsubscribedHomeLoadMore");
    button.addEventListener("click", onLoadMore);
    contents.parentElement.append(button);
  }

  function resetStopper() {
    counted = new WeakSet();
    lastContinuation = null;
    hiddenBatches = 0;
    released = false;
    showStopper(null);
  }

  /**
   * 続きの要素が入れ替わったら 1 回分が追加されたとみなし、その分が全部隠れたかを数える。
   * 最初に見えている分は追加分に数えない。
   */
  function updateStopper(contents, cards) {
    const continuation = document.querySelector(CONTINUATION);
    if (continuation && continuation !== lastContinuation) {
      const added = cards.filter((card) => !counted.has(card));
      for (const card of added) counted.add(card);
      if (lastContinuation && added.length) {
        hiddenBatches = added.every((card) => card.classList.contains(HIDDEN_CLASS)) ? hiddenBatches + 1 : 0;
        released = false;
      }
      lastContinuation = continuation;
    }
    showStopper(continuation && hiddenBatches >= HIDDEN_BATCH_LIMIT && !released ? contents : null);
  }

  // ---------- 走査 ----------

  /** チャンネルのリンクが 1 つも無いカード（ミックス等）は残し、1 つでも登録済みなら表示する。 */
  function isUnsubscribed(card, keys) {
    if (card.querySelector(AD)) return false;
    const channels = Array.from(card.querySelectorAll(CHANNEL_LINKS),
      (link) => SearchFixer.extractChannelKeyFromHref(link.getAttribute("href"))).filter(Boolean);
    return channels.length > 0 && !channels.some((key) => keys.has(key));
  }

  function restore() {
    for (const node of document.querySelectorAll(`.${HIDDEN_CLASS}`)) node.classList.remove(HIDDEN_CLASS);
    resetStopper();
  }

  function scan() {
    clearTimeout(debounceTimer);
    debounceTimer = 0;
    if (!active) return;
    if (!chrome?.runtime?.id) {
      deactivate();
      return;
    }
    if (location.pathname === "/feed/channels") harvestDocument();
    const contents = location.pathname === "/" ? document.querySelector(CONTENTS) : null;
    const current = contents ? ensureList() : null;
    if (!current) {
      restore();
      return;
    }
    const cards = Array.from(document.querySelectorAll(CARDS));
    // 要素は使い回されるので、毎回リンクから判定し直す
    for (const card of cards) card.classList.toggle(HIDDEN_CLASS, isUnsubscribed(card, current.keys));
    updateStopper(contents, cards);
  }

  function onMutations(mutations) {
    // grid への追加は次の読み込みが始まる前に判定する。他の変化はまとめて見直す
    if (mutations.some((mutation) => mutation.target.parentElement?.tagName === "YTD-RICH-GRID-RENDERER")) {
      scan();
    } else if (!debounceTimer) {
      debounceTimer = setTimeout(scan, SCAN_DEBOUNCE_MS);
    }
  }

  function onNavigate() {
    account = null;
    resetStopper();
    scan();
  }

  // ---------- activate / deactivate ----------

  function activate() {
    if (active) return;
    active = true;
    observer = new MutationObserver(onMutations);
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ["href", "page-subtype"] });
    document.addEventListener("yt-navigate-finish", onNavigate);
    document.addEventListener("yt-page-data-updated", scan);
    scan();
  }

  function deactivate() {
    if (!active) return;
    active = false;
    observer?.disconnect();
    observer = null;
    document.removeEventListener("yt-navigate-finish", onNavigate);
    document.removeEventListener("yt-page-data-updated", scan);
    clearTimeout(debounceTimer);
    debounceTimer = 0;
    abortLoad();
    restore();
  }

  document.addEventListener("yt-navigate-finish", () => {
    if (location.pathname + location.search !== loadedPage) documentStale = true;
  });
  document.addEventListener("click", onSubscribeClick, true);

  CleanerCore.subscribeStored({
    keys: [StorageKeys.SEARCH_FIXER_ENABLED, StorageKeys.SEARCH_FIXER_FEATURES],
    applyAction: Actions.APPLY_SEARCH_FIXER_CS,
    onStored(stored) {
      const on = stored[StorageKeys.SEARCH_FIXER_ENABLED] === true
        && SearchFixer.mergeFeatures(stored[StorageKeys.SEARCH_FIXER_FEATURES]).hideUnsubscribedHome === true;
      if (on) activate();
      else deactivate();
    },
  });

  // bfcache 凍結は状態を残し、実際の破棄だけ解放する（youtube-playlist-reverse.js と同じ）。
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) deactivate();
  });
})();
