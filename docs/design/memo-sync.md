# メモ帳の同期

[memo.md](memo.md) から分割した、`src/background/memo-sync.js` の詳細です。

## 構成と参加

- 設定同期（`vuora.settings.v2.`）とは独立で、`vuora.memo.v1.` 接頭辞を使います。`head`（`{v, keyId, rev, stamp, n, iv, p?}`。`p` は元にした版 `{keyId, rev, stamp}`）、`key`（`{keyId, raw}`）、`c0..c{n-1}`（`{id, d}`。`id` は `head.iv`）の構成です。
- 設定同期のスイッチ（`StorageKeys.SETTINGS_SYNC_ENABLED`）の local 変更を購読して参加・離脱します。OFF でもクラウドのデータは消さず、以後は暗号文も鍵も送りません。
- **鍵も `storage.sync` へ載せるため、Google アカウント（Firefox では Mozilla アカウント）にアクセスできる人はメモを復号できます。** UI（`memoSyncKeyNote`）とプライバシーポリシーに明示します。

## 送信と受信

- 1 回のアップロードは key・head・全チャンクを 1 回の `storage.sync.set` で書き、余剰チャンクの `remove` はチャンク数が減ったときだけです。最後の local 保存から 5 秒待ち、最短間隔は 10 秒です。失敗・容量超過では local を保持し、15 秒間隔で 3 回再試行して `error` / `quota` にします。
- 受信は、全チャンクの `id` が `head.iv` と、`key.keyId` が head と一致するまで組み立てません（`incomplete`）。3 回連続で揃わず、参加済みで、head が手元の版か手元の更新印のほうが新しければ、手元の版で上書きして直します。
- 更新印 `[時刻, カウンター, 端末ID]` の辞書順で新しい場合だけ採用し、巻き戻しは無視します。未送信の編集がなければ採用して popup へ通知します。

## 競合

- 並行編集は `head.p` で判定します。新しい受信の `p` が手元版でなければ手元版を `local` として退避します。`p` のない head は並行とみなします。古い受信は、base・`baseParent`・退避済みのどれでもなければ `remote` として退避し、その受信を `p` にして送ります。base の送り直しは前回の `p`（`baseParent`）を使います。
- popup の編集は `{type:"edit", text, seq, baseId}` で送り、`saved` は保存した `seq` を返します。保存時に直前の版が `baseId` とも自分の書込みとも違えば先に退避します。
- 退避先 `memoConflict` は暗号文と復号用の生の鍵を含み、local にだけ置いて同期しません。退避が重なると出所付きの区切りで連結し、出所が混在すれば `origin` を `"mixed"` にします。`conflictOrigin`（`local` / `remote`）で popup の文言（`memoConflictLocal` / `memoConflict`）と「末尾に追加」時の区切り（`memoConflictSeparatorLocal` / `memoConflictSeparator`）を出し分けます。popup は「末尾に追加（区切り線付き）」と「破棄」を提示するため、全文が失われません。
- 同期先の鍵 ID が local と違えば同期先の鍵を採用します（未送信の編集は旧鍵で復号して退避）。初回 ON で双方に保管庫があれば同期先を優先し、この端末の分を退避します。
