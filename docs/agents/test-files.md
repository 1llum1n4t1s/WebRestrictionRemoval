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
| `test/youtube-game-crop.test.js` | ゲーム画面拡大の純粋な計算。DOM 描画は実ブラウザで確認 |
| `test/broadcast-clock-render` / `live-chat-collapse` / `video-adjustments` / `loupe-bodyless`（`.test.js`） | 配信時刻の描画追従と撤去、ライブチャット折りたたみ、ガンマ補正・黒帯除去の OFF 時非接触と復元、body 無し文書でのルーペ起動 |
| `test/search-fixer-blocked-channels.test.js` | チャンネル除外リストの storage 通知反映・500 件上限・通知の優先 |
| `test/background-installed` / `offscreen-audio-init` / `early-orphan`（`.test.js`） | onInstalled 読み取り失敗時に既存設定を上書きしない、音量ブースター初期化失敗時の解放順、early の context 失効後の pre クラス撤去 |
| `scripts/Install-Dependencies.test.mjs` / `scripts/dependency-security.test.cjs` | `bun run deps` が版不一致・lock 欠落・不正を拒否すること、依存パッチの維持（後者は `bun run test:dependencies` でも単独実行） |
| `test/_load-actions.js` | 分割定義ロード用の共有ヘルパー |
| `scripts/verify-*.js` | 実ブラウザ（Puppeteer）の手動 E2E。`bun --bun run test` の対象外。未使用の絶対パスを `VUORA_BROWSER_TEST_DIR` に渡して `bun test ./scripts/verify-popup-settings.js` のように個別実行する |

設定キーや保存経路を変更したら、`test/settings-sync.test.js`、`test/settings-application.test.js`、`test/settings-backup.test.js` を含む `bun --bun run test` で検証する。
