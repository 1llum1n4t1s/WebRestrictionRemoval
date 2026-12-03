// メモ帳の同期。設定同期（vuora.settings.v2.）とは独立した接頭辞で、暗号文と鍵だけを chrome.storage.sync へ載せる。
// service worker は止まりうるため、判断材料は毎回 storage から読み、メモリには待機タイマーと回数だけを持つ。
(() => {
  "use strict";
  const K = StorageKeys;
  const MS = globalThis.MemoService;
  const PREFIX = "vuora.memo.v1.";
  const HEAD = `${PREFIX}head`;
  const KEY = `${PREFIX}key`;
  const chunkKey = (i) => `${PREFIX}c${i}`;
  const UPLOAD_WAIT = 5000;
  const MIN_INTERVAL = 10000;
  const RETRY_DELAY = 15000;
  const MAX_RETRY = 3;
  const REPAIR_AFTER = 3; // incomplete がこの回数連続したときだけ修復する。
  let incompleteStreak = 0;
  let enabled = false;
  let generation = 0;
  let timer = null;
  let attempts = 0;
  let lastUpload = 0;
  let networkQueue = Promise.resolve();

  const ident = (vault) => ({ keyId: vault.keyId, rev: vault.rev, stamp: vault.stamp.slice() });
  const sameVault = (a, b) => Boolean(a && b) && a.keyId === b.keyId && a.rev === b.rev && MS.compareStamp(a.stamp, b.stamp) === 0;
  const validStamp = (s) => Array.isArray(s) && s.length === 3 && Number.isSafeInteger(s[0]) && s[0] >= 0 &&
    Number.isSafeInteger(s[1]) && s[1] >= 0 && typeof s[2] === "string" && /^[\w-]{1,64}$/.test(s[2]);
  const validIdent = (p) => Boolean(p) && typeof p.keyId === "string" && Number.isSafeInteger(p.rev) && validStamp(p.stamp);
  const validHead =(h) => Boolean(h) && h.v === 1 && typeof h.keyId === "string" && /^[\w-]{1,64}$/.test(h.keyId) &&
    Number.isSafeInteger(h.rev) && h.rev >= 0 && validStamp(h.stamp) && Number.isInteger(h.n) && h.n >= 1 && h.n <= 16 &&
    typeof h.iv === "string";
  const validVault = (v) => Boolean(v) && typeof v.keyId === "string" && Number.isSafeInteger(v.rev) && validStamp(v.stamp) &&
    typeof v.iv === "string" && typeof v.ct === "string";

  const setStatus = (status) => chrome.storage.local.set({ [K.MEMO_SYNC_STATUS]: status });

  // head `{v,keyId,rev,stamp,n,iv,p?}` と、チャンク `{id(=head.iv),d}` の全部が揃い、key の keyId が head と一致するまで組み立てない。
  // 揃わない間は incomplete（head を添える）を返し、repair が手元の版で上書きして直せるか判定する。
  async function readRemote() {
    const base = await chrome.storage.sync.get([HEAD, KEY]);
    const head = base[HEAD];
    if (!validHead(head)) return { state: "none" };
    const names = Array.from({ length: head.n }, (_, i) => chunkKey(i));
    const got = await chrome.storage.sync.get(names);
    const parts = [];
    for (const name of names) {
      const c = got[name];
      // 暗号化ごとに一意な iv を世代の識別に使う（rev は別PCの同じ rev と衝突しうる）。
      if (!c || c.id !== head.iv || typeof c.d !== "string") return { state: "incomplete", head };
      parts.push(c.d);
    }
    const rec = base[KEY];
    // 鍵が head の世代と違う間は、別の世代へ書き換え中とみなして組み立てない。
    if (rec && rec.keyId !== head.keyId) return { state: "incomplete", head };
    const key = rec && typeof rec.raw === "string" ? { keyId: rec.keyId, raw: rec.raw } : null;
    const vault = { v: 1, keyId: head.keyId, rev: head.rev, stamp: head.stamp.slice(), iv: head.iv, ct: MemoCrypto.joinChunks(parts) };
    if (validIdent(head.p)) vault.p = { keyId: head.p.keyId, rev: head.p.rev, stamp: head.p.stamp.slice() };
    return { state: "ok", n: head.n, key, vault };
  }

  // 手元の保管庫 vault と同期先の保管庫 rv（無ければ null）、同期状態 st から、採用・送信・退避の向きだけを決める純粋関数。
  // loser は退避する側で "local" | "remote" | null。
  function decideReconcile(vault, rv, st) {
    const dirty = Boolean(vault) && !sameVault(st.base, vault);
    let adopt = false;
    let upload = false;
    let loser = null;
    if (!rv) upload = Boolean(vault);
    else if (!vault) adopt = true;
    else if (!sameVault(rv, vault)) {
      if (st.joined !== true) {
        // 初回 ON は同期先を優先し、この端末分を退避する。
        adopt = true;
        loser = "local";
      } else if (MS.compareStamp(rv.stamp, vault.stamp) > 0) {
        adopt = true;
        // 受信の元にした版 p が手元版なら、手元版は受信側に取り込み済み。違えば手元版は受信側を知らない並行の版。
        // p が無い受信は元の版が分からないので並行とみなす（同じ本文なら退避されない）。
        const derived = Boolean(rv.p) && sameVault(rv.p, vault);
        const parallel = rv.p ? MS.compareStamp(rv.p.stamp, vault.stamp) < 0 : true;
        if (!derived && (dirty || parallel)) loser = "local";
      } else {
        // 古い stamp の受信は巻き戻しとして無視し、新しい local を送る。
        // ただし、見たことのない版（base・その元にした版・退避済みの版のどれでもない）は並行の版なので、dirty に関係なく退避する。
        upload = true;
        const seenBefore = sameVault(st.base, rv) || sameVault(st.lastLoser, rv) || sameVault(st.baseParent, rv);
        if (!seenBefore) loser = "remote";
      }
    }
    return { adopt, upload, loser };
  }

  // reconcile 後に保存する同期状態を組み立てる純粋関数。
  function nextSyncState(st, vault, rv, adopt, upload, lastLoser) {
    const base = adopt ? ident(rv) : (rv && !upload && sameVault(rv, vault) ? ident(vault) : st.base);
    const next = { ...st, joined: true, ...(base ? { base } : {}), ...(lastLoser ? { lastLoser } : {}) };
    if (adopt) {
      // 採用した版の元にした版も「見た版」に数える。
      if (rv.p) next.baseParent = rv.p;
      else delete next.baseParent;
    }
    return next;
  }

  globalThis.MemoSync = { decideReconcile, nextSyncState };

  // 保管庫の入れ替えは MemoService の保存と同じキューで直列化する。
  async function reconcile(remote, gen) {
    const s = await chrome.storage.local.get([K.MEMO_VAULT, K.MEMO_KEY, K.MEMO_SYNC_STATE, K.MEMO_CONFLICT]);
    if (!enabled || gen !== generation) return { upload: null };
    const vault = validVault(s[K.MEMO_VAULT]) ? s[K.MEMO_VAULT] : null;
    const keyRec = s[K.MEMO_KEY];
    const localRaw = vault && keyRec && keyRec.keyId === vault.keyId ? keyRec.raw : null;
    const st = s[K.MEMO_SYNC_STATE] || {};
    const rv = remote.state === "ok" ? remote.vault : null;
    const remoteRaw = rv ? (remote.key ? remote.key.raw : (keyRec && keyRec.keyId === rv.keyId ? keyRec.raw : null)) : null;
    const { adopt, upload, loser } = decideReconcile(vault, rv, st);
    const out = {};
    if (adopt) {
      if (!remoteRaw || await MS.readText(rv, remoteRaw) === null) throw new Error("memo sync: remote vault unreadable");
    }
    let conflict = s[K.MEMO_CONFLICT] || null;
    let lastLoser = st.lastLoser;
    if (loser === "local") conflict = await MS.buildConflict(vault, localRaw, rv, remoteRaw, conflict, "local");
    if (loser === "remote") {
      conflict = await MS.buildConflict(rv, remoteRaw, vault, localRaw, conflict, "remote");
      lastLoser = ident(rv);
    }
    if (conflict && conflict !== s[K.MEMO_CONFLICT]) out[K.MEMO_CONFLICT] = conflict;
    if (adopt) {
      const { p: _p, ...adopted } = rv; // p は同期用の付帯情報で、local の保管庫には持ち込まない。
      out[K.MEMO_VAULT] = adopted;
      if (!keyRec || keyRec.keyId !== rv.keyId) out[K.MEMO_KEY] = { keyId: rv.keyId, raw: remoteRaw };
    }
    out[K.MEMO_SYNC_STATE] = nextSyncState(st, vault, rv, adopt, upload, lastLoser);
    await chrome.storage.local.set(out);
    if (!upload || !localRaw) return { upload: null };
    // 送り直し（base と同じ版）は、前回送ったときの p をそのまま使う。自分自身を p にしない。
    const parent = loser === "remote" ? ident(rv) : (sameVault(st.base, vault) ? st.baseParent : st.base);
    return { upload: { vault, key: { keyId: keyRec.keyId, raw: localRaw }, remoteN: remote.n || 0, base: parent || null } };
  }

  // チャンクの欠けが続いて組み立てられないとき、head が手元の版そのもの、または手元のほうが新しければ、手元の版で上書きして直す。
  async function repair(head, gen) {
    const s = await chrome.storage.local.get([K.MEMO_VAULT, K.MEMO_KEY, K.MEMO_SYNC_STATE]);
    if (!enabled || gen !== generation) return null;
    // 初回 ON は同期先を優先するので、同期先を手元で上書きして直すことはしない。
    if ((s[K.MEMO_SYNC_STATE] || {}).joined !== true) return null;
    const vault = validVault(s[K.MEMO_VAULT]) ? s[K.MEMO_VAULT] : null;
    const keyRec = s[K.MEMO_KEY];
    if (!vault || !keyRec || keyRec.keyId !== vault.keyId || typeof keyRec.raw !== "string") return null;
    const same = head.keyId === vault.keyId && head.rev === vault.rev && MS.compareStamp(head.stamp, vault.stamp) === 0;
    if (!same && MS.compareStamp(vault.stamp, head.stamp) <= 0) return null;
    const st = s[K.MEMO_SYNC_STATE] || {};
    const parent = sameVault(st.base, vault) ? st.baseParent : st.base;
    return { vault, key: { keyId: keyRec.keyId, raw: keyRec.raw }, remoteN: head.n, base: parent || null };
  }

  // 1回のアップロードは key / head / 全チャンクを1回の set にまとめる。余剰チャンクはチャンク数が減ったときだけ消す。
  async function uploadVault({ vault, key, remoteN, base }) {
    const chunks = MemoCrypto.splitChunks(vault.ct);
    const head = { v: 1, keyId: vault.keyId, rev: vault.rev, stamp: vault.stamp, n: chunks.length, iv: vault.iv };
    if (base) head.p = { keyId: base.keyId, rev: base.rev, stamp: base.stamp };
    const data = { [HEAD]: head, [KEY]: { keyId: key.keyId, raw: key.raw } };
    chunks.forEach((d, i) => { data[chunkKey(i)] = { id: vault.iv, d }; });
    await chrome.storage.sync.set(data);
    lastUpload = Date.now();
    if (remoteN > chunks.length) {
      await chrome.storage.sync.remove(Array.from({ length: remoteN - chunks.length }, (_, i) => chunkKey(chunks.length + i)));
    }
    await MS.enqueue(async () => {
      const cur = (await chrome.storage.local.get(K.MEMO_SYNC_STATE))[K.MEMO_SYNC_STATE] || {};
      const next = { ...cur, joined: true, base: ident(vault) };
      if (base) next.baseParent = base;
      else delete next.baseParent;
      await chrome.storage.local.set({ [K.MEMO_SYNC_STATE]: next });
    });
  }

  async function synchronize(gen) {
    if (!enabled || gen !== generation) return;
    await MS.flush();
    await setStatus("working");
    const remote = await readRemote();
    let result;
    if (remote.state === "incomplete") {
      // 他端末の書込み途中かもしれないので、連続して欠けているときだけ修復する。
      const fix = ++incompleteStreak >= REPAIR_AFTER ? await MS.enqueue(() => repair(remote.head, gen)) : null;
      if (!fix) throw new Error("memo sync: remote chunks incomplete");
      result = { upload: fix };
    } else {
      incompleteStreak = 0;
      result = await MS.enqueue(() => reconcile(remote, gen));
    }
    if (!enabled || gen !== generation) return;
    if (result.upload) await uploadVault(result.upload);
    attempts = 0;
    await setStatus("ready");
  }

  function failed(err) {
    // 原因の切り分けのため種別だけ残す。鍵・平文は出さない。
    const quota = /quota|MAX_ITEMS|MAX_WRITE|QUOTA_BYTES/i.test(String(err?.message));
    console.warn("[Vuora] memo sync failed:", quota ? "quota" : String(err?.message));
    setStatus(quota ? "quota" : "error").catch(() => {});
    if (enabled && ++attempts <= MAX_RETRY) schedule(RETRY_DELAY, true);
  }

  // 最後の変更から 5 秒待ち、アップロードの間隔は最短 10 秒にする。
  function schedule(delay, fixed = false) {
    clearTimeout(timer);
    const wait = fixed ? delay : Math.max(delay, lastUpload + MIN_INTERVAL - Date.now());
    const gen = generation;
    timer = setTimeout(() => {
      networkQueue = networkQueue.then(() => synchronize(gen)).catch(failed);
    }, wait);
  }

  function setEnabled(on) {
    if (on === enabled) return;
    enabled = on;
    generation++;
    attempts = 0;
    incompleteStreak = 0;
    clearTimeout(timer);
    // OFF にしてもクラウドのデータは消さない。
    if (on) schedule(500, true);
    else setStatus("off").catch(() => {});
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync") {
      if (enabled && Object.keys(changes).some((key) => key.startsWith(PREFIX))) schedule(UPLOAD_WAIT);
      return;
    }
    if (area !== "local") return;
    if (K.SETTINGS_SYNC_ENABLED in changes) setEnabled(changes[K.SETTINGS_SYNC_ENABLED].newValue === true);
    else if (enabled && K.MEMO_VAULT in changes) schedule(UPLOAD_WAIT);
  });

  // service worker の再起動後に、待機中だった送受信を取り戻す。
  chrome.storage.local.get(K.SETTINGS_SYNC_ENABLED).then((r) => {
    if (r[K.SETTINGS_SYNC_ENABLED] === true) setEnabled(true);
    else setStatus("off").catch(() => {});
  }).catch(() => {});
})();
