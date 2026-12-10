# 機能カウント早見表（単一情報源）

本文の「N 機能」「N サブ機能」「N マスタートグル」の数字は、すべて以下を参照する。SearchFixer / Instagram / TikTok / X の FEATURES 件数、popup タブ数、YouTube 機能拡張のカテゴリ数、`globalThis` 公開定数は `test/actions.test.js` が固定アサートするので CI で drift 検知される。それ以外（マスタートグル数・機能カテゴリ数 14・メモ上限・履歴上限・テストが列挙しない公開定数名など）は CI で検知されないため、変更時に実装・`rg` で数え直して本表と照合する。

| カウント名 | 値 | 単一情報源（drift 検知元） |
|---|---|---|
| 機能カテゴリ | 14 | `SettingsSchema` + `test/actions.test.js` |
| マスタートグル | 14 | popup.html の独立 toggle-row 数（`toggle-row` クラスの要素数 − `toggle-row--sub` の要素数。`rg -c` で数え直す）。カラーピッカー・メモ帳を除く 12 機能に 14 個の独立マスタートグル（動画のゲーム画面拡大 `videoCropEnabled` と動画の再生速度・PiP `videoToolsEnabled` が追加の 2 個）（独自 storage key + 独立 checkbox + SettingsSchema 独立エントリ）。Shorts のみ YouTube 機能拡張配下のサブ機能で独立トグルを持たない |
| YouTube 機能拡張 サブ機能 | 42 | `SearchFixer.FEATURES`（検索ノイズ除去 + Shorts 5 + 動画ページ整形 + 登録チャンネル拡張 3 + 配信時刻オーバーレイ 1 + 海外チャンネル除外 1 + ホームの未登録チャンネル非表示 1 + 再生リスト逆順再生 1 + ゲーム画面拡大 1 + NG ワード 1 等） |
| Instagram クリーナー サブ機能 | 12 | `InstagramCleaner.FEATURES` |
| TikTok クリーナー サブ機能 | 3 | `TikTokCleaner.FEATURES` |
| X クリーナー サブ機能 | 10 | `XCleaner.FEATURES`（レイアウト 4 + ノイズ除去 4 + タイムライン 1 + 追加機能 1） |
| Firefox 提供機能 | 14 | 全 14 機能（音量ブースターは Firefox 専用 MES 経路 `volume-booster-mes.js`。EME_HOSTS の DRM サイトでは無効） |
| `globalThis` 公開定数 | 31 | `test/actions.test.js` の `required` 配列の 26 名前空間（`actions-*.js` 5 本と `Localizer`＝`src/shared/ui-localizer.js`）+ ScanRunner + AudioPipeline + CleanerCore + SettingsBackup + MemoCrypto（`src/lib/memo-crypto.js`）。`rg "globalThis\.\w+ = "` は二重ロード防止フラグ（`__cpa*Loaded`）も拾うため件数は一致しない |
| カラーピッカー履歴上限 | 20 件 | `ColorPicker.HISTORY_LIMIT` |
| メモ上限 | 24,576 バイト | `MemoCrypto.LIMIT_BYTES`（平文の UTF-8 バイト数。同期の有無に関係なく同じ。CI の drift 検知外なので変更時は `test/memo-crypto.test.js` と docs/design/memo.md を照合） |
| popup タブ数 | 10 | `PopupTabs.ALL`（YouTube / X / Instagram / TikTok / Wikipedia / Amazon / 調整 / カラーピッカー / メモ帳 / 設定） |
| YouTube 機能拡張 カテゴリ数 | 5 | `SearchFixer.CATEGORIES`（menu_ui / video_filter / watch_page / search_only / integration） |

カラーピッカーの UI を変更するときは、文言を比喩ではなく機能名で書く。旧「標本 / 標本箱 / 調色台」とアイコンのみの「写」ボタンは復活させない。
