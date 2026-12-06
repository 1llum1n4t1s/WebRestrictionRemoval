# 主要コンポーネントと責務

[DESIGN.md](../../DESIGN.md) から分割した詳細です。

| コンポーネント | 責務 | 境界 |
|---|---|---|
| `src/popup/` | 10タブの設定 UI、設定の復元・保存、即時適用、カラーピッカー、メモ帳、問い合わせ導線 | サイト DOM は直接操作せず、設定と操作要求を storage または background へ渡す |
| `src/lib/actions-core.js` / `actions-video.js` / `actions-loupe.js` / `actions-volume.js` / `actions.js` | 共通の Actions・StorageKeys、用途別の機能定義・純粋関数、SettingsSchema の単一情報源 | DOM・ブラウザ固有ライフサイクルを持たない |
| `src/background/background.js` | popup / content script の sender 検証、設定配布、ルーペ撮影、Chrome 音量処理の調停、Gemini Notebook RPC、設定移行 | UI とサイト DOM を持たず、権限が必要な処理を集約する |
| `src/content/` | サイト別 DOM / CSS 適用、動画要素処理、HUD、画像ダウンロード | 対象 URL とフレームを manifest で限定し、機能 OFF または context 失効時に状態を戻す |
| `src/lib/memo-crypto.js` / `src/background/memo-service.js` / `src/background/memo-sync.js` | メモ帳の暗号（`MemoCrypto`）、popup との port `vuora-memo` 経由の暗号化保存、`storage.sync` との同期 | 平文は popup と service worker のメモリ内だけに置く。port は `SenderCheck.isFromPopup` で検証（[メモ帳](memo.md)） |
| `src/offscreen/` | Chrome の tabCapture 音声ストリームと AudioContext / DSP graph の維持 | Chrome 専用。Firefox manifest からは offscreen / tabCapture を除外する |
| `src/lib/audio-pipeline.js` | Chrome / Firefox で共有する DSP graph 構築と設定適用 | キャプチャ方法とメディア要素検出は呼び出し側が担当する |
| `src/lib/scan-runner.js` / `src/lib/cleaner-core.js` / `src/content/early-framework.js` | DOM 監視、設定購読、document_start の先制非表示に共通するライフサイクル | サイト固有セレクタと表示内容は各 content script に残す |
| `src/shared/kagayoi-support-*` | 問い合わせフォームと評価導線 | `@kagayoi/support-extension` の exact 固定版から同梱するコピー。製品固有の配置・配色だけを popup 側で与える |
| `_locales/<9 言語>/` | popup と注入 UI の利用者向け文言 | `chrome.i18n` を経由し、未対応言語は英語へフォールバックする。popup のヘッダーで選んだ言語は `Localizer`（共通モジュール `src/shared/ui-localizer.js`）が `chrome.i18n` を差し替えて優先し、選択（`uiLanguage`）・辞書（`uiMessages`）・作成時の版（`uiMessagesVersion`）は端末内にだけ置く（同期・バックアップ対象外）。更新後は辞書を作り直す |
| `test/` | 純粋関数、公開定数、機能件数、構文、manifest 差分、DSP、問い合わせ契約の drift 検知 | 実サイト DOM の時点依存挙動は手動・実ブラウザ確認で補う |
| `../vps-web/lp/privacy/` | `https://privacy.kagayoi.com/vuora`（LP は撤去済み。プライバシーページのみ集約） | Cloudflare Workers Static Assets の `vps-web-lp` が配信し、拡張の API backend にはならない（[製品ページの配信先](lp-hosting.md)） |

## popup の画面構成

460px 幅・最大 600px 高の popup は、実装（`src/popup/popup.html` / `popup.css` / `popup.js`、純粋関数は `PopupTabs`）で次を満たします。件数は `PopupTabs.ALL`（10 項目）を正とします。

- **カテゴリメニュー**: ドロップダウン型の一覧（`#categoryMenu`、`popover`）に 10 項目を 3 グループ（サイト別 6 項目・ツール 3 項目・設定 1 項目）の見出し付きで並べます。各行は高さ 30px、行間 0 で、600px 高の popup でもスクロール無しで全項目が収まります（en・ja・de で一覧の `scrollHeight` と `clientHeight` が一致することを確認済み）。足りない高さでは `positionCategoryMenu` が最大高さを決め、一覧内をスクロールさせます。
- **数字キー**: 1〜9 で 1〜9 番目、0 で 10 番目のカテゴリへ切り替えます（`PopupTabs.shortcutIndex`）。修飾キー付き・変換中・押しっぱなし、およびテキスト・range・select 等の入力部品にフォーカスがあるとき（`PopupTabs.isTypingTarget`）は反応しません。メニューの各行に番号を小さく出し、`aria-keyshortcuts` を付けます。
- **開いているサイトへの追従**: 起動時のアクティブタブの URL が YouTube・X・Instagram・TikTok・Wikipedia・Amazon のどれかなら、そのカテゴリを開き、先頭に 1 行の案内（`.site-context`）を出します（`PopupTabs.forUrl`）。この表示は最後に開いたカテゴリの記録を上書きしません。設定の読み込み直後は設定カテゴリを開きます。
- **稼働状態の表示**: 各メニュー項目の右と、開いているカテゴリのトリガーに、稼働状況を文字で出します（`categoryStatusText`）。マスター ON かつ ON の機能が 1 件以上のときだけ `ON 数/全数` を、Tune は音量ブースターの現在値と映像機能の ON 数を示し、それ以外は空にします。
- **サブ機能の並べ方**: 見出し付きの縦の群に統一し、群が 1 つだけなら見出しを出しません。YouTube だけは群の見出しが開閉ボタン（アコーディオン）で、先頭の群だけ開いて始まり、開閉は保存しません。見出しに群内の ON 数を出し、閉じた群の中の稼働が見えます。Tune はオーディオ / 映像のサブタブで切り替え、同じ語になる各セクションの見出しは読み上げ用にだけ残して画面には出しません。Wikipedia の表示形式・リンク形式は radio（`radiogroup`）のまま、選択状態の見た目は他タブのセグメントボタン（`.seg-btn.is-active`）と同じにそろえます。
- **0 件の警告・依存設定**: マスターが ON なのにサブ機能が 0 件のカテゴリは、ピルを警告表示にし（`updateCleanerPill`）、機能一覧へ 1 度だけ画面を寄せます（既定値は変えません）。X の一部の機能は、含む側の機能が ON のとき `disabled` になり、理由の注記を出します。
- **通知と Undo**: 結果の通知（`#statusMsg`）は下端に貼り付く（`position: sticky`）帯で、スクロール位置に関わらず見えます。カラーピッカーの履歴の全削除は、画面だけ先に空にして 5 秒（`UNDO_WINDOW_MS`）の Undo 帯（`#undoToast`）を出し、猶予が過ぎるか別カテゴリへ移るかで background へ削除を確定します。
- **設定の読み込み**: ファイルを解析してから、上書きされる内容の要約（`settingsImportConfirm`）と確認・キャンセルのボタンを出し、確認後にだけ `IMPORT_SETTINGS` を送ります。失敗はサイズ・JSON・版の違いで文言を分けます（`src/popup/settings-backup.js`）。
- **値の表示と操作領域・文字サイズ**: 音量は現在値の隣に上限（`/ 300%`、`VolumeBooster.MAX`）を出し、イコライザーとカラーパレットのスライダーは値を数値で表示します。操作部品のヒット領域は 24px 以上（range のつまみは見た目 16px に透明の縁を足して 24px）で、`popup.css` に 12px 未満の文字サイズは残していません。色値の入力欄の placeholder（`#RRGGBB` など）は、実値と区別できるよう細字・斜体・薄い色で出します。

## popup のデザイントークン（形・動き）

色以外の共通値は `popup.css` の `:root` に置きます。値は直書きと同じで、見た目は変えません。

| トークン | 値 | 用途 |
|---|---|---|
| `--dur-fast` / `--dur-base` / `--dur-slow` | 120ms / 140ms / 160ms | `transition` の長さ。用途ごとの 3 段で、1 つに統合しない |
| `--radius-sm` | 4px | ボタン・入力欄・小さな面の角丸 |
| `--radius-md` | 8px | カード・リスト枠の角丸（kagayoi サポート欄の `--kgs-radius` も同じ値） |
| `--radius-pill` | 999px | スイッチの溝・ピルの角丸。円は `50%` のまま直書き |
| `--focus-outline` / `--focus-offset` | 1.5px solid var(--accent) / 1px | `outline` ショートハンド用のフォーカス枠。2px 系・box-shadow 系（`--focus-ring`）は別の見た目なので統合しない |
| `--switch-knob` | #fffaf7 | スイッチのつまみ。ライト・ダークとも同じ色（`--on-accent` はダークで色が変わるため使わない） |
