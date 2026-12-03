(() => {
  "use strict";
  // メモ帳タブ。保存・暗号化・同期はすべて background（port "vuora-memo"）が担い、ここは表示と入力の橋渡しだけをする。
  // 平文は storage・sessionStorage・ログに出さない（sessionStorage に置くのはカーソル位置だけ）。
  const PORT_NAME = "vuora-memo";
  const CURSOR_KEY = "vuoraMemoCursor";
  const SYNC_LABELS = {
    off: "memoSyncOff", working: "memoSyncWorking", ready: "memoSyncReady",
    error: "memoSyncError", quota: "memoSyncQuota",
  };
  const $ = (id) => document.getElementById(id);
  const text = $("memoText");
  const usage = $("memoUsage");
  const saveState = $("memoSaveState");
  const syncState = $("memoSyncState");
  const conflict = $("memoConflict");
  const conflictAppend = $("memoConflictAppend");
  const conflictDiscard = $("memoConflictDiscard");
  if (!text) return;
  const t = (key, subs) => chrome.i18n.getMessage(key, subs);

  let port = null;
  let nextId = 1;
  const pending = new Map();
  let limit = 24576;
  let restored = false;
  // 入力があり background の state がまだ追いついていない間は、受信した本文で上書きしない。
  let edited = false;
  // edit の送信ごとに増やす連番と、最後に採用した state の baseId（background が古い版への上書きを見分ける）。
  let seq = 0;
  let baseId;

  function showUsage(bytes) {
    usage.textContent = t("memoUsage", [String(bytes), String(limit)]);
    usage.classList.toggle("is-over", bytes > limit);
  }
  // background と同じ基準（JSON.stringify した UTF-8 バイト長から前後の引用符 2 バイトを引く。改行・引用符のエスケープ分を含む）。
  const byteLength = (value) => new TextEncoder().encode(JSON.stringify(value)).length - 2;

  function saveCursor() {
    try {
      sessionStorage.setItem(CURSOR_KEY, JSON.stringify([text.selectionStart, text.selectionEnd]));
    } catch { /* sessionStorage が使えなくてもメモの編集は続ける */ }
  }
  function restoreCursor() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(CURSOR_KEY) || "null");
      if (!Array.isArray(saved)) return;
      const end = text.value.length;
      text.setSelectionRange(Math.min(saved[0] | 0, end), Math.min(saved[1] | 0, end));
    } catch { /* 壊れた値は無視する */ }
  }

  function handleMessage(message) {
    if (message?.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
      return;
    }
    if (message?.event === "state") applyState(message);
    else if (message?.event === "saved") {
      // background が保存し終えた通知。以降は他端末の更新も受け取れるようにする。
      // 最後に送った edit への通知だけを保存済みとする（古い seq の通知で、後続の未保存の入力を済み扱いにしない）。
      if (text.readOnly || message.seq !== seq) return;
      // 自分が書いた版の識別子を取り込む（SW 再起動後に前回の書込みを他 PC の版と取り違えさせない）。
      if (message.baseId !== undefined) baseId = message.baseId;
      edited = false;
      saveState.textContent = t("memoSaved");
      saveState.classList.remove("is-error");
    } else if (message?.event === "saveError") {
      saveState.textContent = t(message.reason === "tooLarge" ? "memoTooLarge" : "memoSaveError");
      saveState.classList.add("is-error");
    }
  }

  // 競合帯の表示。background の conflictOrigin が "local" ならこの PC の以前の版を退避した旨を、それ以外（"remote"・"mixed"・未指定）は別 PC の版を退避した旨を出す。
  function showConflict(state) {
    conflict.hidden = state.conflict !== true;
    if (conflict.hidden) return;
    const note = conflict.querySelector?.(".memo-note");
    if (note) note.textContent = t(state.conflictOrigin === "local" ? "memoConflictLocal" : "memoConflict");
  }

  function applyState(state) {
    if (Number.isFinite(state.limit)) limit = state.limit;
    const incoming = typeof state.text === "string" ? state.text : "";
    if (state.unreadable === true) {
      // 復号できない保管庫は空として扱わず、編集を止める（上書きで失われるのを防ぐ）。
      text.value = "";
      text.readOnly = true;
      edited = false;
      showUsage(0);
      saveState.textContent = t("memoUnreadable");
      saveState.classList.add("is-error");
      syncState.textContent = t(SYNC_LABELS[state.sync] || SYNC_LABELS.off);
      showConflict(state);
      restored = true;
      return;
    }
    text.readOnly = false;
    if (!edited || incoming === text.value) {
      if (incoming !== text.value) text.value = incoming;
      // 本文を採用したときだけ baseId を進める（採用しなかった state の baseId を持つと、他端末の更新を上書きしてしまう）。
      if (state.baseId !== undefined) baseId = state.baseId;
      edited = false;
      saveState.textContent = t("memoSaved");
      saveState.classList.remove("is-error");
    }
    if (!restored) {
      restored = true;
      restoreCursor();
    }
    showUsage(Number.isFinite(state.bytes) && !edited ? state.bytes : byteLength(text.value));
    syncState.textContent = t(SYNC_LABELS[state.sync] || SYNC_LABELS.off);
    showConflict(state);
  }

  function connect() {
    if (port) return port;
    port = chrome.runtime.connect({ name: PORT_NAME });
    port.onMessage.addListener(handleMessage);
    port.onDisconnect.addListener(() => {
      port = null;
      // 待っていた応答は失敗として返す。次の操作で接続し直す。
      for (const resolve of pending.values()) resolve({ ok: false });
      pending.clear();
    });
    return port;
  }
  function send(message) {
    try {
      connect().postMessage(message);
      return true;
    } catch {
      port = null;
      return false;
    }
  }
  function request(message) {
    return new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      if (!send({ id, ...message })) {
        pending.delete(id);
        resolve({ ok: false });
      }
    });
  }

  text.addEventListener("input", () => {
    edited = true;
    saveState.textContent = t("memoSaving");
    saveState.classList.remove("is-error");
    showUsage(byteLength(text.value));
    seq += 1;
    if (!send({ type: "edit", text: text.value, seq, baseId })) {
      saveState.textContent = t("memoSaveError");
      saveState.classList.add("is-error");
    }
  });
  for (const type of ["select", "keyup", "click", "blur"]) text.addEventListener(type, saveCursor);
  window.addEventListener("pagehide", saveCursor);

  async function resolveConflict(action) {
    conflictAppend.disabled = true;
    conflictDiscard.disabled = true;
    const response = await request({ type: "resolveConflict", action });
    conflictAppend.disabled = false;
    conflictDiscard.disabled = false;
    if (response?.ok) conflict.hidden = true;
    else {
      saveState.textContent = t("memoSaveError");
      saveState.classList.add("is-error");
    }
  }
  conflictAppend.addEventListener("click", () => { resolveConflict("append"); });
  conflictDiscard.addEventListener("click", () => { resolveConflict("discard"); });

  // popup.js が先に言語の読み込みを済ませるが、単独で読み込まれても同じ言語で出るよう待つ。
  Promise.resolve(globalThis.Localizer?.ready).catch(() => {}).then(() => {
    showUsage(0);
    request({ type: "status" }).then((response) => {
      if (response?.ok && response.event === undefined && typeof response.text === "string") applyState(response);
    });
  });
})();
