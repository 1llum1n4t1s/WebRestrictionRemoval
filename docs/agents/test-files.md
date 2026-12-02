# テストファイルの担当範囲

コード変更後は `bun --bun run test`（構文 check + 純粋関数テスト + drift 検知）。Lint は `bun --bun run lint`。`test/syntax-check.test.js` は `src/**/*.js` を動的列挙するため、content_scripts を増減しても更新不要。

| ファイル | 担当 |
|---|---|
| `test/actions.test.js` | 純粋関数の境界値 + FEATURES 件数 + `globalThis` 公開名 + SettingsSchema 整合 + EQ 定数とコミュニティ 4 プリセットの値固定 |
| `test/syntax-check.test.js` | `src/**/*.js` の構文 check（classic script は `vm.Script`、HTML の module は `SourceTextModule()`） |
| `test/manifest-drift.test.js` | `manifest.json` と `manifest.firefox.json` の content_scripts 一致 |
| `test/audio-pipeline.test.js` | `src/lib/audio-pipeline.js` の DSP ヘルパー |
| `test/kagayoi-support.test.js` | 同梱した問い合わせ部品と popup / manifest / プライバシーポリシーの契約・正本一致 |
| `test/settings-backup.test.js` | 設定 JSON の往復・許可リスト・型と容量 |
| `test/settings-sync.test.js` | 設定同期のオプトイン・競合解決・削除伝播・再起動回復・容量超過時の保持 |
| `test/settings-application.test.js` | popup の部分更新・同期世代と保存キュー・音量設定の全ブーストタブ反映 |
| `test/subscriptions-relevant.test.js` | 登録フィード「関連が強い」欄の非表示と復元 |
| `test/youtube-guide-subs-main.test.js` | 左ナビ登録欄の MAIN world 読み取り（guide の sectionIndex・sort・配信中・NEW の抽出と postMessage 契約） |
| `test/subs-leftnav-plan.test.js` | 登録チャンネルの guide payload の正規化と、左ナビの並び（配信中先頭・feed の追加分・不正項目の除去） |
| `test/subs-leftnav-render.test.js` | 左ナビの自前コンテナの描画・冪等性・OFF 復元・応答待ちと遷移・登録欄の特定・ytInitialData の採否 |
| `test/instagram-cleaner.test.js` / `instagram-video-controls.test.js` | Instagram のコメントと本文の分離・動画再生抑止・Space/repeat 操作、OFF・context 失効時の復元 |
| `test/image-downloader.test.js` | TikTok の挿入先、共有コンテナ内の画像別ボタンの所有・URL・位置・撤去 |
| `test/actions-loading.test.js` | 分割定義の読み込み順・依存閉包・再評価時の参照同一性 |
| `test/youtube-playlist-reverse.test.js` | 再生リスト逆順再生の MAIN 側判定と heartbeat 途絶時の撤去 |
| `test/localizer.test.js` | `Localizer` の文言差し込み・`chrome.i18n` 差し替えとフォールバック・storage 変更の反映 |
| `test/locales.test.js` | 全ロケールのキー・順序・placeholders、空文言なし、appName 45 / appDescription 132 文字以内、popup.html の data-i18n。言語追加時は EXPECTED を更新 |
| `test/youtube-game-crop.test.js` / `youtube-game-crop-render.test.js` | ゲーム画面拡大の純粋な計算（GAME_CROP）/ 本番ソースを vm で動かした描画（render / applyToVideo）と範囲指定の流れ |
| `test/live-chat-collapse` / `video-adjustments` / `loupe-bodyless` / `loupe`（`.test.js`） | ライブチャット折りたたみ、ガンマ補正・黒帯除去の OFF 時非接触と復元、body 無し文書でのルーペ起動、ルーペのライフサイクル・キャプチャ・Blob URL 管理 |
| `test/youtube-broadcast-clock` / `youtube-player-overlay` / `youtube-player-controls` / `youtube-player-controls-main`（`.test.js`） | 配信時刻オーバーレイの描画追従と撤去、プレイヤー操作・ゲーム画面拡大・配信時刻が共有する表示先、isolated world の橋渡しと設定パネル、MAIN world のプレーヤー操作エンジン |
| `test/youtube-playlist-reverse-ui` / `youtube-shorts` / `youtube-early`（`.test.js`） | 再生リスト逆順の isolated world 側、Shorts 関連 content script、ライブチャット枠の先制非表示 |
| `test/youtube-notebooklm-{lifecycle,load,page,panel,send}.test.js` / `actions-notebooklm.test.js` / `background-notebooklm.test.js` | NotebookLM 連携（YouTube 側の寿命・読み込み・ページ判定・パネル・送信、設定の正規化、background の一覧・送信・アカウント列挙と送信元検証） |
| `test/search-fixer-blocked-channels` / `search-fixer-channels` / `search-fixer-feed` / `search-fixer-grid` / `search-fixer-leftnav` / `search-fixer-livechat` / `search-fixer-subs` / `search-fixer-subs-grid` / `search-fixer-subs-parse` / `search-fixer-subs-repair`（`.test.js`） | search-fixer.js の分割検証: 除外リストの storage 通知・500 件上限、チャンネル除外、動画フィルタ、グリッド表示、左ナビ関連、ライブチャット折りたたみの残分岐、登録チャンネル一覧の取得・グリッド・取り込み、並べ替えメニュー見出しの補修の内側の分岐 |
| `test/popup-ui-builders` / `popup-ui-handlers` / `popup-ui-init` / `popup-ui-picker`（`.test.js`） | popup.js の画面部品を偽の DOM で確認: チャンネルブロック一覧・YouTube 詳細設定・Wikipedia 設定の組み立て、操作ハンドラー、初期化、カテゴリ切替とカラーピッカーの画面更新 |
| `test/vitrina-checks` / `vitrina-compose` / `vitrina-config` / `vitrina-png`（`.test.js`） | `webstore/vitrina/lib/` の純粋関数: 画像の検査（フォント不一致・UI 欠け・寸法）、テンプレート差し込みとスライド本文、設定の検証と文言解決、PNG の RGB 変換と JPEG 寸法（差し込み値に別のプレースホルダーが含まれる場合の希望挙動は `it.skip` で記録） |
| `tests/R2Transfer/Run.ps1`（`TransferTests.cs` / `PureFunctionTests.cs`）/ `tests/Publishers/Run.ps1`（`PublisherPureTests.cs`）/ `tests/Common/CaseRunner.cs` | C# の検証（`bun --bun run test` の対象外）。R2 の転送・安全確認と純粋関数、CwsPublisher / Publish-Amo の通信なし純粋関数。`pwsh -NoProfile -File tests/R2Transfer/Run.ps1 -WorkRoot <未使用の絶対パス>` と `pwsh -NoProfile -File tests/Publishers/Run.ps1`。共通の実行器 CaseRunner を各自 Add-Type するため、2 つを同じ pwsh で続けて実行しない（型が重複する）。既知の不具合は SKIP で記録 |
| `test/wikipedia-reader-layout` / `wikipedia-reader-parts` / `wikipedia-reader-render`（`.test.js`） | wikipedia-reader.js の新レイアウトの移設と復元、目次・参照プレビューなどの部品、render と後始末 |
| `test/amazon-delivery-total` / `amazon-product-badges` / `x-tiktok-cleaner` / `x-tiktok-early` / `instagram-early` / `volume-booster-mes`（`.test.js`） | 定期おトク便の配送合計、ランキング移動と販売元バッジ、X・TikTok のクラス付与と pre クラス、Instagram の先制リダイレクトと非表示、Firefox 専用 MediaElementSource 方式の音量ブースター |
| `test/image-downloader-source` / `image-downloader-host` / `image-downloader-download`（`.test.js`） | 対象にできる画像の判定（srcset の既知不具合は `it.skip` で記録）、画像とボタン挿入先の判定、ダウンロード処理 |
| `test/actions-color-picker` / `actions-image-downloader` / `actions-loupe-volume` / `actions-normalizers` / `actions-video` / `actions-youtube`（`.test.js`） | actions の機能別の正規化・既定値・マージの境界値（`actions.test.js` の分割分） |
| `test/background-apply-settings` / `background-loupe-capture` / `background-messages` / `background-volume`（`.test.js`） | APPLY_SETTINGS とショートカット、ルーペの captureVisibleTab 中継、保存系メッセージの送信元・入力・世代検証、音量ブースター制御 |
| `test/offscreen-messages.test.js` / `popup-color` / `popup-settings` / `popup-settings-sync` / `popup-volume`（`.test.js`） | offscreen のメッセージ入口と解放、popup のカラーピッカー・設定保存と復元・設定同期欄・音量送信とミュート表示 |
| `test/cleaner-core` / `scan-runner` / `early-framework` / `localizer-document` / `kagayoi-support-footer`（`.test.js`） | CleanerCore と走査の共通部品、early の setup と context 失効時の撤去、ui-localizer の文書反映、同梱フッターの描画 |
| `test/background-installed` / `offscreen-audio-init` / `early-orphan`（`.test.js`） | onInstalled 読み取り失敗時に既存設定を上書きしない、音量ブースター初期化失敗時の解放順、early の context 失効後の pre クラス撤去 |
| `scripts/Install-Dependencies.test.mjs` / `scripts/dependency-security.test.cjs` | `bun run deps` が版不一致・lock 欠落・不正を拒否すること、依存パッチの維持（後者は `bun run test:dependencies` でも単独実行） |
| `scripts/chrome-profile-seed.test.mjs` | `seedChromeProfile` の Local State / Preferences 書き込み・既存キー保持・壊れた JSON の置換（一時フォルダーのみ、Chrome は起動しない） |
| `test/_load-actions.js` | 分割定義ロード用の共有ヘルパー |
| `test/_content-harness.js` / `_fake-dom.js` / `_instagram-dom.js` | content script を vm で動かす共通の組み立てと偽 DOM、Instagram 用の DOM |
| `test/_background-harness.js` / `_offscreen-harness.js` / `_popup-source.js` | background.js・offscreen.js を vm で評価する部品、popup.js の関数宣言を acorn で原文のまま切り出す部品（acorn は eslint の推移依存） |
| `test/_image-downloader-env.js` / `_search-fixer-harness.js` / `_wikipedia-harness.js` / `_notebooklm-env.js` / `_popup-ui-env.js` / `_vitrina-png.js` | image-downloader・search-fixer・wikipedia-reader・NotebookLM・popup 画面部品用の専用環境、vitrina テスト用の PNG 生成 |
| `scripts/verify-*.js` | 実ブラウザ（Puppeteer）の手動 E2E。`bun --bun run test` の対象外。未使用の絶対パスを `VUORA_BROWSER_TEST_DIR` に渡して `bun test ./scripts/verify-popup-settings.js` のように個別実行する |

設定キーや保存経路を変更したら、`test/settings-sync.test.js`、`test/settings-application.test.js`、`test/settings-backup.test.js` を含む `bun --bun run test` で検証する。
