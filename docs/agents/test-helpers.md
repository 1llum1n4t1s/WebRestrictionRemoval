# テスト補助・対象外の検証

共有ヘルパーと、`bun --bun run test` の外で動かす検証。概要は [test-files.md](test-files.md)。

| ファイル | 担当 |
|---|---|
| `scripts/Install-Dependencies.test.mjs` / `scripts/dependency-security.test.cjs` | `bun run deps` が版不一致・lock 欠落・不正を拒否すること、依存パッチの維持（後者は `bun run test:dependencies` でも単独実行） |
| `scripts/chrome-profile-seed.test.mjs` | `seedChromeProfile` の Local State / Preferences 書き込み・既存キー保持・壊れた JSON の置換（一時フォルダーのみ、Chrome は起動しない） |
| `test/_load-actions.js` | 分割定義ロード用の共有ヘルパー |
| `test/_content-harness.js` / `_fake-dom.js` / `_instagram-dom.js` | content script を vm で動かす共通の組み立てと偽 DOM、Instagram 用の DOM |
| `test/_background-harness.js` / `_offscreen-harness.js` / `_popup-source.js` | background.js・offscreen.js を vm で評価する部品、popup.js の関数宣言を acorn で原文のまま切り出す部品（acorn は devDependencies の直接依存） |
| `test/_memo-host.js` | メモ帳の背景処理（memo-service / memo-sync / memo-crypto）を偽 chrome で動かす共通部品。複数端末（host）が同じクラウドを共有できる。`settle` は実時間を待たず、未完了の WebCrypto（`crypto.subtle` を Proxy で追う）と storage 変更通知の Promise が尽きるまで待つ |
| `test/_image-downloader-env.js` / `_search-fixer-harness.js` / `_wikipedia-harness.js` / `_notebooklm-env.js` / `_popup-ui-env.js` / `_vitrina-png.js` | image-downloader・search-fixer・wikipedia-reader・NotebookLM・popup 画面部品用の専用環境、vitrina テスト用の PNG 生成 |
| `test/_popup-ui-env.js`（補足） | 偽 document の `getElementById` は id ごとに要素を 1 回だけ作って Map に保持し（木の再走査をしない）、`loadPopupCallback` は popup.js の構文解析結果を 1 回だけ作って使い回す |
| `scripts/verify-*.js` | 実ブラウザ（Puppeteer）の手動 E2E。`bun --bun run test` の対象外。未使用の絶対パスを `VUORA_BROWSER_TEST_DIR` に渡して `bun test ./scripts/verify-popup-settings.js` のように個別実行する |

## C# の検証（対象外）

`tests/R2Transfer/Run.ps1`（`TransferTests.cs` / `PureFunctionTests.cs`）/ `tests/Publishers/Run.ps1`（`PublisherPureTests.cs`）/ `tests/Common/CaseRunner.cs`: C# の検証（`bun --bun run test` の対象外）。R2 の転送・安全確認と純粋関数、CwsPublisher / Publish-Amo の通信なし純粋関数。`pwsh -NoProfile -File tests/R2Transfer/Run.ps1 -WorkRoot <未使用の絶対パス>` と `pwsh -NoProfile -File tests/Publishers/Run.ps1`。共通の実行器 CaseRunner を各自 Add-Type するため、2 つを同じ pwsh で続けて実行しない（型が重複する）。CI では `dependency-validation.yml` が別々のステップで両方を実行する。既知の不具合は SKIP で記録
