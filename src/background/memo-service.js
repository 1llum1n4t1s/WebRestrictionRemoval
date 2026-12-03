// メモ帳の背景保存。popup との port 通信、デバウンス保存、暗号化しての local 保存を担う。
// service worker は止まりうるため、状態は毎回 storage から読み、メモリに持つのは未保存の平文（最長1秒）だけにする。
(() => {
  "use strict";
  const K = StorageKeys;
  const PORT_NAME = "vuora-memo";
  const DEBOUNCE_MS = 1000;
  const ports = new Set();
  let pending = null; // 未保存の平文。storage・ログには出さない。
  let timer = null;
  let pendingBase = null; // 未保存の編集の元にした版（popup が送る baseId）。不明なら null。
  let pendingSeq = null; // 未保存の編集のうち最後の seq。
  let ownWrite = ""; //自分が書いた保管庫の識別。自分の保存を popup へ送り返さないため。
  // 保管庫・鍵・同期状態の読み書きを1本にそろえる（同期側も使う）。
  let chain = Promise.resolve();
  const enqueue = (operation) => {
    const run = chain.then(operation);
    chain = run.catch(() => {});
    return run;
  };

  const compareStamp = (a, b) => {
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
    }
    return 0;
  };
  const stampId = (vault) => `${vault.keyId}/${vault.rev}/${vault.stamp.join(",")}`;
  const nextStamp = (prev, device) => {
    const now = Date.now();
    if (Array.isArray(prev) && prev[0] >= now) return [prev[0], prev[1] + 1, device];
    return [now, 0, device];
  };
  // 退避の origin が "local"（この PC の以前の版）なら専用の区切り、それ以外は別 PC の版用の区切りを引く。
  const separator = (origin) => {
    let text = "";
    const key = origin === "local" ? "memoConflictSeparatorLocal" : "memoConflictSeparator";
    try { text = chrome.i18n?.getMessage?.(key) || ""; } catch { /* 既定の区切りを使う */ }
    return `\n\n${text || "----------"}\n\n`;
  };

  // 復号に失敗したら null。鍵・平文はエラーにも載せない。
  async function readText(vault, raw) {
    try {
      if (!vault || typeof raw !== "string") return null;
      return await MemoCrypto.decrypt(await MemoCrypto.importKey(raw), vault.keyId, vault.rev, vault);
    } catch { return null; }
  }

  // 既存の退避の出所と今回の出所から、退避全体の出所 merged と、本文の先頭へ区切りを付けるときの出所 headOrigin（不要なら null）を決める純粋関数。
  function mergeOrigin(existingOrigin, origin) {
    const prior = existingOrigin || "local";
    const merged = prior === origin ? origin : "mixed";
    return { merged, headOrigin: merged === "mixed" && prior !== "mixed" ? prior : null };
  }

  // 負けた側の暗号文を memoConflict の形へ。同じ平文なら不要、既存の退避があれば平文を連結して残す。origin は "local" | "remote"。
  async function buildConflict(loserVault, loserRaw, winnerVault, winnerRaw, existing, origin) {
    if (!loserVault || !loserRaw) return existing || null;
    const loserText = await readText(loserVault, loserRaw);
    if (loserText === "") return existing || null;
    if (loserText !== null && loserText === await readText(winnerVault, winnerRaw)) return existing || null;
    if (!existing) return { keyId: loserVault.keyId, raw: loserRaw, rev: loserVault.rev, iv: loserVault.iv, ct: loserVault.ct, origin };
    const old = await readText(existing, existing.raw);
    if (old === null || loserText === null) return existing;
    // 区切りは各部分の出所ごとに入れ、全体の origin は出所が混在すれば "mixed" にする。
    // 単独出所から混在に変わるときは、先頭の部分にも自分の出所の区切りを付けて保存する（mixed の本文は先頭が区切りで始まる）。
    const { merged, headOrigin } = mergeOrigin(existing.origin, origin);
    const head = headOrigin ? separator(headOrigin) : "";
    const enc = await MemoCrypto.encrypt(await MemoCrypto.importKey(winnerRaw), winnerVault.keyId, winnerVault.rev,
      head + old + separator(origin) + loserText);
    return { keyId: winnerVault.keyId, raw: winnerRaw, rev: winnerVault.rev, iv: enc.iv, ct: enc.ct, origin: merged };
  }

  async function buildState() {
    const s = await chrome.storage.local.get([K.MEMO_VAULT, K.MEMO_KEY, K.MEMO_CONFLICT, K.MEMO_SYNC_STATUS]);
    let text = pending;
    let unreadable = false;
    if (text === null) {
      text = "";
      const vault = s[K.MEMO_VAULT];
      if (vault) {
        const key = s[K.MEMO_KEY];
        const plain = key && key.keyId === vault.keyId ? await readText(vault, key.raw) : null;
        if (plain === null) unreadable = true;
        else text = plain;
      }
    }
    const conflict = s[K.MEMO_CONFLICT];
    // baseId はその本文の版の識別子。未保存の編集があるときは、その編集の元にした版を返す。
    const vaultId = s[K.MEMO_VAULT] ? stampId(s[K.MEMO_VAULT]) : "";
    const state = {
      text, bytes: MemoCrypto.storedBytes(text), limit: MemoCrypto.LIMIT_BYTES, baseId: pending !== null && pendingBase !== null ? pendingBase : vaultId,
      sync: s[K.MEMO_SYNC_STATUS] || "off", conflict: Boolean(conflict),
    };
    if (conflict) state.conflictOrigin = ["remote", "mixed"].includes(conflict.origin) ? conflict.origin : "local";
    if (unreadable) state.unreadable = true;
    return state;
  }

  function broadcast(message) {
    for (const port of ports) {
      try { port.postMessage(message); } catch { ports.delete(port); }
    }
  }
  async function broadcastState() {
    if (!ports.size) return;
    try { broadcast({ event: "state", ...(await buildState()) }); } catch { /* 次の操作で再送される */ }
  }

  // enqueue の内側で呼ぶ。初回は鍵を生成し、鍵・保管庫・端末IDを1回の書込にまとめる。
  // base は編集の元にした版の stampId。prev が base とも自分の書込みとも違えば、他PCの版を上書きするので先に退避する。
  async function persistLocked(text, base = null) {
    const s = await chrome.storage.local.get([K.MEMO_VAULT, K.MEMO_KEY, K.MEMO_SYNC_STATE, K.MEMO_CONFLICT]);
    const out = {};
    const oldKey = s[K.MEMO_KEY];
    let key = oldKey;
    if (!key || typeof key.raw !== "string" || typeof key.keyId !== "string") {
      key = await MemoCrypto.generateKey();
      out[K.MEMO_KEY] = { keyId: key.keyId, raw: key.raw };
    }
    const state = s[K.MEMO_SYNC_STATE] || {};
    const device = state.device || crypto.randomUUID();
    if (!state.device) out[K.MEMO_SYNC_STATE] = { ...state, device };
    const prev = s[K.MEMO_VAULT];
    const rev = (Number.isSafeInteger(prev?.rev) ? prev.rev : 0) + 1;
    const enc = await MemoCrypto.encrypt(await MemoCrypto.importKey(key.raw), key.keyId, rev, text);
    const vault = { v: 1, keyId: key.keyId, rev, stamp: nextStamp(prev?.stamp, device), iv: enc.iv, ct: enc.ct };
    out[K.MEMO_VAULT] = vault;
    if (base !== null && prev && stampId(prev) !== base && stampId(prev) !== ownWrite) {
      const prevRaw = oldKey && oldKey.keyId === prev.keyId ? oldKey.raw : null;
      const conflict = await buildConflict(prev, prevRaw, vault, key.raw, s[K.MEMO_CONFLICT] || null, "remote");
      if (conflict && conflict !== s[K.MEMO_CONFLICT]) out[K.MEMO_CONFLICT] = conflict;
    }
    ownWrite = stampId(vault); // onChanged が set の完了より先に来ても自分の書込みと判別できるよう、書込みの前に置く。
    await chrome.storage.local.set(out);
    return ownWrite;
  }
  function persist(text, base = null) {
    if (MemoCrypto.storedBytes(text) > MemoCrypto.LIMIT_BYTES) return Promise.resolve({ ok: false, reason: "tooLarge" });
    return enqueue(async () => {
      return { ok: true, baseId: await persistLocked(text, base) };
    });
  }

  // 未保存の編集を今すぐ保存する。失敗しても投げず、popup へ通知する。
  async function flush() {
    clearTimeout(timer);
    timer = null;
    if (pending === null) {
      await enqueue(async () => {});
      return;
    }
    const text = pending;
    const base = pendingBase;
    const seq = pendingSeq;
    pending = null;
    pendingBase = null;
    pendingSeq = null;
    try {
      const res = await persist(text, base);
      // seq は保存した編集のもの。popup は最後に送った seq と一致したときだけ「編集中」を解除する。
      if (res.ok) broadcast({ event: "saved", seq, baseId: res.baseId });
      else broadcast({ event: "saveError", reason: res.reason });
    } catch {
      // 書けなかった編集はメモリに残し、次の編集か切断で再試行する。
      if (pending === null) {
        pending = text;
        pendingBase = base;
        pendingSeq = seq;
      }
      broadcast({ event: "saveError", reason: "io" });
    }
  }

  function onEdit(text, seq, baseId) {
    if (MemoCrypto.storedBytes(text) > MemoCrypto.LIMIT_BYTES) {
      // 上限超過は切り捨てず通知だけにする。直前までの未保存の編集とタイマーは捨てない。
      broadcast({ event: "saveError", reason: "tooLarge" });
      return;
    }
    // 元にした版は最初の編集のものを保つ（途中の編集で更新しない）。
    if (pending === null) pendingBase = typeof baseId === "string" ? baseId : null;
    pendingSeq = Number.isSafeInteger(seq) ? seq : null;
    pending = text;
    clearTimeout(timer);
    timer = setTimeout(() => { flush(); }, DEBOUNCE_MS);
  }

  async function resolveConflict(action) {
    await flush();
    const res = await enqueue(async () => {
      const s = await chrome.storage.local.get([K.MEMO_VAULT, K.MEMO_KEY, K.MEMO_CONFLICT]);
      const conflict = s[K.MEMO_CONFLICT];
      if (!conflict) return { ok: false, reason: "none" };
      if (action === "discard") {
        await chrome.storage.local.remove(K.MEMO_CONFLICT);
        return { ok: true };
      }
      const loser = await readText(conflict, conflict.raw);
      if (loser === null) return { ok: false, reason: "io" };
      const vault = s[K.MEMO_VAULT];
      const key = s[K.MEMO_KEY];
      // 保管庫が復号できないときは、追加で上書きして本文を失わないよう失敗にする。
      const current = vault ? (key && key.keyId === vault.keyId ? await readText(vault, key.raw) : null) : "";
      if (current === null) return { ok: false, reason: "io" };
      // mixed の退避は先頭が区切りで始まるため、ここでは足さない（二重にしない）。
      const text = current ? current + (conflict.origin === "mixed" ? "" : separator(conflict.origin)) + loser : loser;
      if (MemoCrypto.storedBytes(text) > MemoCrypto.LIMIT_BYTES) return { ok: false, reason: "tooLarge" };
      await persistLocked(text);
      await chrome.storage.local.remove(K.MEMO_CONFLICT);
      return { ok: true };
    });
    return res;
  }

  async function onMessage(port, msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "edit") {
      if (typeof msg.text === "string") onEdit(msg.text, msg.seq, msg.baseId);
      return;
    }
    if (msg.id === undefined) return;
    let res;
    try {
      if (msg.type === "status") res = { ok: true, ...(await buildState()) };
      else if (msg.type === "resolveConflict" && (msg.action === "append" || msg.action === "discard")) {
        res = await resolveConflict(msg.action);
        if (res.ok) res = { ...res, ...(await buildState()) };
      } else res = { ok: false, reason: "badRequest" };
    } catch { res = { ok: false, reason: "io" }; }
    try { port.postMessage({ id: msg.id, ...res }); } catch { ports.delete(port); }
  }

  function onConnect(port) {
    if (port.name !== PORT_NAME) return;
    // popup 以外（content script など）からの接続は拒否する。
    if (!SenderCheck.isFromPopup(port.sender)) {
      port.disconnect();
      return;
    }
    ports.add(port);
    port.onMessage.addListener((msg) => { onMessage(port, msg); });
    // 閉じる前の編集を取りこぼさない。
    port.onDisconnect.addListener(() => {
      ports.delete(port);
      flush();
    });
  }

  chrome.runtime.onConnect.addListener(onConnect);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const vault = changes[K.MEMO_VAULT]?.newValue;
    const external = K.MEMO_VAULT in changes && !(vault && ownWrite === stampId(vault));
    if (external || K.MEMO_CONFLICT in changes || K.MEMO_SYNC_STATUS in changes) broadcastState();
  });

  globalThis.MemoService = { PORT_NAME, enqueue, flush, compareStamp, stampId, separator, readText, buildConflict, buildState, onConnect };
})();
