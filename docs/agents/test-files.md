# テストファイルの担当範囲

コード変更後は `bun --bun run test`（構文 check + 純粋関数テスト + drift 検知）。Lint は `bun --bun run lint`。`test/syntax-check.test.js` は `src/**/*.js` を動的列挙するため、content_scripts を増減しても更新不要。

- `test/**/*.test.js` の担当範囲は領域別に分けている: [共通部品・設定・popup・background](test-core-files.md)、[YouTube](test-youtube-files.md)、[search-fixer](test-search-fixer-files.md)、[サイト別・メディア機能](test-site-files.md)。新しいテストは担当が近い行に追記する。
- 共有ヘルパー（`test/_*.js`）、依存・Chrome シードのスクリプトテスト、C# の検証、手動 E2E（`scripts/verify-*.js`）は [test-helpers.md](test-helpers.md)。C# と E2E は `bun --bun run test` の対象外。
- 言語を追加したら `test/locales.test.js` の EXPECTED を更新する。
- 設定キーや保存経路を変更したら、`test/settings-sync.test.js`、`test/settings-application.test.js`、`test/settings-backup.test.js` を含む `bun --bun run test` で検証する。
