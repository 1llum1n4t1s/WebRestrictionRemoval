# ビルド・開発コマンド

```bash
bun run deps                     # 初回 / 開発 / CI 共通（Bun 版・lock 検証付き固定復元）
bun --bun run ci:install           # 同じ固定復元入口の互換名
bun --bun run build                # アイコン + スクリーンショット一括生成
bun --bun run generate-icons       # icons/icon.svg → icons/icon-{16,48,128}.png (sharp)
bun --bun run generate-screenshots # webstore/store-assets.json → webstore/images/<locale>/ (vitrina。Windows は release=実拡張で 9 言語、それ以外は smoke)
bun --bun run lint                 # ESLint v10 flat config + no-implicit-globals (warn) + globalThis 定数列挙
bun --bun run test                 # node:test 互換テスト（件数は出力サマリ `tests N` を正とする）
bun test ./test/actions.test.js    # 単一ファイル（--test-name-pattern で絞り込み可）
pwsh -NoProfile -File zip.ps1      # ストア申請用 ZIP (Windows、Unix は ./zip.sh)
```

Firefox 用 background の Chrome 専用ブロック除去は `scripts/strip-firefox-background.js` が正本で、`zip.ps1` / `zip.sh` / 配布 CI が共用する。

## 動作確認

- Chrome: `chrome://extensions` でデベロッパーモード ON →「パッケージ化されていない拡張機能を読み込む」でプロジェクトルートを選ぶ。コード変更後は拡張機能カードのリロード、content script 変更時は対象タブの再読込、background SW 変更時は SW 再起動が必要。
- デバッグ: popup は右クリック →「検証」。background SW は `chrome://extensions` の「Service Worker」。offscreen は `chrome://inspect/#other` で `chrome-extension://<id>/src/offscreen/offscreen.html`。content script は対象タブの DevTools Console（ログ prefix `[WebViewingAssist]`）。

## Chrome を起動するスクリプトのシード（必須）

puppeteer.launch・chrome-launcher・Chrome の直接起動は、起動前に user-data-dir の `Local State` へ `{"password_manager":{"os_password_blank":false,"os_password_last_changed":"9223372036854775000"}}` を書く。Windows の Chromium は新規プロファイルごとに空パスワードで LogonUser を呼び、ログオン失敗（Security 4625）として数えられて Windows アカウントがロックされるため。`scripts/chrome-profile-seed.mjs` の `createSeededProfile()` / `seedChromeProfile()` を使い、userDataDir 未指定の起動は作らない（`webstore/vitrina/` は対策済み）。
