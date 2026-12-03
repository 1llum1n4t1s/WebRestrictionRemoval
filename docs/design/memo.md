# メモ帳

[DESIGN.md](../../DESIGN.md) から分割した詳細です。

popup の 9 番目のタブ `memo`（`picker` と `settings` の間）は、1 つだけのメモを編集します。マスタートグルはなく常時利用できます。パスフレーズやロックはなく、常に開いたまま編集します。外部通信の例外番号は増やさず、同期はプライバシーポリシーの例外 4（設定同期）に含めます。

## 暗号（`src/lib/memo-crypto.js`、`globalThis.MemoCrypto`）

- 鍵は初回保存時に WebCrypto で生成するランダム 256bit の AES-GCM 鍵（DEK）です。鍵 ID は生成時のランダム 16 バイトの hex です。
- 暗号は AES-256-GCM、IV は毎回 96bit の乱数です。AAD は `vuora-memo/1/body/<keyId>/<rev>` で、鍵 ID と改訂番号を暗号文へ結び付け、差し替え・巻き戻しを復号失敗にします。
- 平文は `{"t":text}` を UTF-8 化し、256 バイト単位まで 0x00 で埋めてから暗号化します（長さの秘匿）。保存形式は `v:1` を持ちます。
- 取り込んだ鍵は `extractable:false` の `CryptoKey` として使います。鍵・平文はログ・エラーメッセージへ出しません。
- 平文の上限は UTF-8 で 24,576 バイト（`LIMIT_BYTES`）で、同期の有無に関係なく同じです。超過は切り捨てず保存を拒否し、使用量とエラーを表示します。
- 公開 API は `generateKey` / `importKey` / `encrypt` / `decrypt` / `utf8Bytes` / `LIMIT_BYTES` / `splitChunks`（既定 7000 文字）/ `joinChunks` です。

## 端末内の保存（`src/background/memo-service.js`）

- local に `memoVault`（`{v, keyId, rev, stamp, iv, ct}`）と `memoKey`（`{keyId, raw}`）を保存します。鍵は暗号文と同じ端末内にあるため、この暗号化は保存データを平文で直接読めなくするためのもので、端末を操作できる人に対する保護ではありません。
- popup とは port `vuora-memo` で接続し、`SenderCheck.isFromPopup(port.sender)` で検証して、それ以外は切断します。popup から service worker へは `status`・`resolveConflict`（応答あり）と `edit`（応答なし）、service worker から popup へは `state` と `saveError`（`tooLarge` / `io`）を送ります。
- `edit` は 1 秒のデバウンスで暗号化して保存し（改訂番号と更新印を進める）、port 切断時は即保存します。平文は `storage`・`sessionStorage`・ログに出しません。設定同期による popup 再読込後は、カーソル位置だけ `sessionStorage` から戻します。
- メモは設定バックアップ JSON に含めません（バックアップは許可リスト方式で、メモのキーを許可しません）。

## 同期（`src/background/memo-sync.js`）

- 設定同期（`vuora.settings.v2.`、`settings-sync.js`）とは独立で、`vuora.memo.v1.` 接頭辞を使います。`head`（`{v, keyId, rev, stamp, n, iv, p?}`。`p` は元にした版 `{keyId, rev, stamp}`）、`key`（`{keyId, raw}`）、`c0..c{n-1}`（`{id, d}`、暗号文の分割。`id` は `head.iv` で、暗号化ごとに一意）の構成です。
- 設定同期のスイッチ（`StorageKeys.SETTINGS_SYNC_ENABLED`）の local 変更を購読して参加・離脱します。OFF にしてもクラウドのデータは消しません。
- **鍵も `storage.sync` へ載せます。鍵と暗号文が同じ同期先にあるため、Google アカウントにアクセスできる人（Firefox では Mozilla アカウント）にはメモを復号して読めます。** この点は UI（`memoSyncKeyNote`）とプライバシーポリシーに明示します。設定同期が OFF のときは暗号文も鍵も送りません。
- 1 回のアップロードは key・head・全チャンクを 1 回の `storage.sync.set` で書きます。余剰チャンクの `remove` はチャンク数が減ったときだけです。最後の local 保存から 5 秒待ち、最短間隔は 10 秒です。失敗・容量超過では local を保持し、15 秒間隔で 3 回再試行して状態を `error` / `quota` にします。
- 受信は、全チャンクの `id` が `head.iv` と一致し、`key` の `keyId` が head と一致するまで組み立てません（揃わない間は `incomplete`）。揃わない状態が 3 回連続したときだけ（他端末の書込み途中を避けるため）、参加済み（初回 ON の同期先優先を終えた端末）で、head が手元の版そのもの、または手元の更新印のほうが新しければ、手元の版で上書きして直します。`p` のない head は元の版が分からないので並行とみなし、手元版が受信側の版でなければ退避します。更新印 `[時刻, カウンター, 端末ID]` の辞書順で新しい場合だけ採用し、巻き戻しは無視します。local に未送信の編集がなければ採用して popup へ通知します。
- 並行編集は `head.p` による因果で判定します。新しい受信を採用するとき、`p` が手元版でなければ手元版を `local` として退避します。古い受信は、base・その元にした版（`baseParent`）・退避済みの版のどれでもなければ、dirty に関係なく `remote` として退避し、その受信を `p` にして送ります。base と同じ版の送り直しは、前回送ったときの `p`（`baseParent`）を使い、自分自身を指しません。
- 双方が変更されている場合は新しい方を採用し、負けた方の暗号文を `memoConflict` に退避します。退避が重なると部分ごとに出所付きの区切りで連結し、全体の `origin` は出所が混在すれば `"mixed"` にします（popup は remote の文言で表示）。popup の編集は `{type:"edit", text, seq, baseId}` で送り、保存後の `saved` は保存した編集の `seq` を返します。保存時に直前の版が `baseId` とも自分の書込みとも違えば、他 PC の版を上書きしないよう先に退避します。`memoConflict` は暗号文と、それを復号する生の鍵（`raw`・鍵 ID）を含み、端末内の `chrome.storage.local` にだけ置いて同期しません。state の `conflictOrigin`（`"local"` = この PC の以前の版を退避、`"remote"` = 別 PC の版を退避）で、popup は競合帯の文言（`memoConflictLocal` / `memoConflict`）を、background は「末尾に追加」時の区切り（`memoConflictSeparatorLocal` / `memoConflictSeparator`）を出し分けます。popup は「末尾に追加（区切り線付き）」と「破棄」を提示するため、全文が失われません。
- 同期先の鍵 ID が local と違う場合は同期先の鍵を採用します（local に未送信の編集があれば旧鍵で復号して退避します）。初回 ON で双方に保管庫がある場合は同期先を優先し、この端末の分を退避します。

## 状態キー

`memoVault`・`memoKey`・`_memoSyncState`・`memoSyncStatus`（`off` / `working` / `ready` / `error` / `quota`）・`memoConflict` は `StorageKeys`（`src/lib/actions-core.js`）の定義です。

## 検証

`test/memo-crypto.test.js`（AAD・改訂番号の改ざん、別鍵での復号失敗）、`test/memo-service.test.js`（平文が storage に現れない、popup 以外の接続拒否）、`test/memo-sync.test.js`（1 アップロード = `set` 1 回、古い更新印の無視、競合で全文が残る）、`test/popup-memo.test.js`（popup 側）。
