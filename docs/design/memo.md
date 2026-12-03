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

設定同期が ON のとき、鍵と暗号文を `vuora.memo.v1.` 接頭辞で `storage.sync` に載せます（Google / Mozilla アカウントにアクセスできる人は復号可能）。競合時は負けた版を端末内の `memoConflict` に退避し、全文を失いません。詳細は [memo-sync.md](memo-sync.md) を参照してください。

## 状態キー

`memoVault`・`memoKey`・`_memoSyncState`・`memoSyncStatus`（`off` / `working` / `ready` / `error` / `quota`）・`memoConflict` は `StorageKeys`（`src/lib/actions-core.js`）の定義です。

## 検証

`test/memo-crypto.test.js`（AAD・改訂番号の改ざん、別鍵での復号失敗）、`test/memo-service.test.js`（平文が storage に現れない、popup 以外の接続拒否）、`test/memo-sync.test.js`（1 アップロード = `set` 1 回、古い更新印の無視、競合で全文が残る）、`test/popup-memo.test.js`（popup 側）。
