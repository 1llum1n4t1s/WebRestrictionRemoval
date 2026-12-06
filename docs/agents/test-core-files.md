# 共通部品・設定・popup・background のテストファイル

概要は [test-files.md](test-files.md)。

| ファイル | 担当 |
|---|---|
| `test/actions.test.js` | 純粋関数の境界値 + FEATURES 件数 + `globalThis` 公開名 + SettingsSchema 整合 + EQ 定数とコミュニティ 4 プリセットの値固定 |
| `test/syntax-check.test.js` | `src/**/*.js` の構文 check（classic script は `vm.Script`、HTML の module は `SourceTextModule()`） |
| `test/manifest-drift.test.js` | `manifest.json` と `manifest.firefox.json` の content_scripts 一致 |
| `test/audio-pipeline.test.js` | `src/lib/audio-pipeline.js` の DSP ヘルパー |
| `test/kagayoi-support.test.js` | 同梱した問い合わせ部品と popup / manifest / プライバシーポリシーの契約・正本一致 |
| `test/settings-backup.test.js` | 設定 JSON の往復・許可リスト・型と容量 |
| `test/settings-sync.test.js` | 設定同期のオプトイン・競合解決・削除伝播・再起動回復・容量超過時の保持 |
| `test/memo-crypto.test.js` | `MemoCrypto` の往復、AAD・改訂番号の改ざんと別鍵での復号失敗、容量上限、チャンク分割・結合 |
| `test/memo-service.test.js` | メモの暗号化保存: 平文が storage に現れない、popup 以外の接続拒否、デバウンス保存・容量超過の拒否、他 PC 版の退避（origin が local / remote）と `resolveConflict` の追記・破棄 |
| `test/memo-sync.test.js` | メモ同期の純粋関数（`MemoSync.decideReconcile` の採用・退避・送信の判定と `MemoSync.nextSyncState` の base・baseParent・lastLoser の更新）と、同期の流れ: 1 アップロード = `storage.sync.set` 1 回、古い更新印の無視、競合で全文が残る、鍵 ID 不一致、失敗時の再試行と local 保持 |
| `test/popup-memo.test.js` | popup のメモ帳タブ: 表示・使用量・保存状態・競合帯の操作 |
| `test/settings-application.test.js` | popup の部分更新・同期世代と保存キュー・音量設定の全ブーストタブ反映 |
| `test/actions-loading.test.js` | 分割定義の読み込み順・依存閉包・再評価時の参照同一性 |
| `test/localizer.test.js` | `Localizer` の文言差し込み・`chrome.i18n` 差し替えとフォールバック・storage 変更の反映 |
| `test/locales.test.js` | 全ロケールのキー・順序・placeholders、空文言なし、appName 45 / appDescription 132 文字以内、popup.html の data-i18n。言語追加時は EXPECTED を更新 |
| `test/popup-ui-builders` / `popup-ui-handlers` / `popup-ui-init` / `popup-ui-picker`（`.test.js`） | popup.js の画面部品を偽の DOM で確認: チャンネルブロック一覧・YouTube 詳細設定・Wikipedia 設定の組み立て、操作ハンドラー、初期化、カテゴリ切替とカラーピッカーの画面更新 |
| `test/offscreen-messages.test.js` / `popup-color` / `popup-settings` / `popup-settings-import` / `popup-settings-sync` / `popup-volume`（`.test.js`） | offscreen のメッセージ入口と解放、popup のカラーピッカー・設定保存と復元・設定の取り込み確認・設定同期欄・音量送信とミュート表示 |
| `test/cleaner-core` / `scan-runner` / `early-framework` / `localizer-document` / `kagayoi-support-footer`（`.test.js`） | CleanerCore と走査の共通部品、early の setup と context 失効時の撤去、ui-localizer の文書反映、同梱フッターの描画 |
| `test/background-installed` / `offscreen-audio-init` / `early-orphan`（`.test.js`） | onInstalled 読み取り失敗時に既存設定を上書きしない、音量ブースター初期化失敗時の解放順、early の context 失効後の pre クラス撤去 |
