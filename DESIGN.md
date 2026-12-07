# Vuora 設計

Vuora の設計の正本の要約です。利用方法は [README.md](README.md)、作業・検証規約は [AGENTS.md](AGENTS.md)、機能別の実装は [references/architecture.md](references/architecture.md)、詳細は `docs/design/` の各文書を参照してください。

共有定義は依存順に分割し、各エントリは共通→必要な定義を自前で読み込む。他エントリの実行順に依存しない。詳細は [共有定義の分割と読込順](docs/design/shared-definitions.md)。

## 目的と範囲

Manifest V3 の Chrome / Firefox 拡張機能です。YouTube・Amazon・Instagram・TikTok・X と汎用動画ページの閲覧支援、音量処理、ルーペ、カラーピッカーを1つのポップアップに統合します。カラーピッカーとメモ帳を加えた14機能のうち、12機能が独立マスタートグルを持ち、初期値はすべて OFF です（カラーピッカーとメモ帳は popup タブとして常時利用可）。

## 主要部品と責務

popup（設定 UI）、background（sender 検証・設定配布・権限処理）、content scripts（サイト DOM / CSS 適用）、offscreen（Chrome の音声処理）、共通 `src/lib/`（定義・DSP・走査）で責務を分けます。サイト DOM に触れるのは content script だけです。popup は 3 グループのカテゴリメニュー・稼働状態の表示・数字キー切り替え・下端の通知帯・Undo 帯・読み込み確認を持ちます。詳細は [主要コンポーネントと責務](docs/design/components.md)。popup の詳細は [画面構成](docs/design/popup-layout.md) と [デザイントークン](docs/design/popup-design-tokens.md)。

## データフロー

利用者 → popup → background の `APPLY_SETTINGS`（同期世代の検証・部分更新）→ `storage.local` → content script が購読して適用、の一方向です。設定名は `SettingsSchema` を正本とします。詳細は [設定のデータフロー](docs/design/settings-flow.md)。

### 任意のPC間同期

明示的に ON にした端末だけが、設定キーを `storage.sync` と項目単位の LWW で照合します。NG ワードはリスト全体で 1 項目です。削除は tombstone を残し、認証・履歴・表示位置は対象外です。詳細は [任意のPC間同期](docs/design/settings-sync.md)。

### メモ帳

popup の常時利用できるタブで、メモは 1 つです。本文は端末内で AES-256-GCM の暗号文だけを保存し、設定同期が ON のときは暗号文と鍵も別系統で `storage.sync` へ載せます。鍵も同期するため、Google アカウントにアクセスできる人には読めます。詳細は [メモ帳](docs/design/memo.md)、同期の詳細は [メモ帳の同期](docs/design/memo-sync.md)。

### 手動の設定バックアップ

許可リスト方式のJSON（NG ワードを含む）を書き出し、読み込み時は popup と background が同じ検証を行い、`import:` 世代で保存します。詳細は [手動の設定バックアップ](docs/design/settings-backup.md)。

### 音量ブースターと権限を伴う機能

Chrome は tabCapture と offscreen、Firefox は MediaElementSource を使い、DSP だけ共有します。詳細は [音量ブースター](docs/design/volume-booster.md)。ルーペ・Gemini Notebook 送信・問い合わせは background と同梱部品が担当します（[権限を伴う機能](docs/design/privileged-features.md)）。

## 重要な不変条件

マスタートグルは既定 OFF、両 manifest の content scripts は一致、message は `SenderCheck` で検証、context 失効時は注入物を撤去、文言は `chrome.i18n` 経由、実行コードは同梱のみ、メモ帳の平文は保存・同期しない、外部通信はプライバシーポリシーの6例外だけ、版は `v<version>` タグで公開します。詳細は [重要な不変条件](docs/design/invariants.md)。

## 採用した設計判断

- 定数と純粋ロジックは `actions-*.js` に集中し、公開名はテストで固定します。
- 権限処理は background、UI は popup、DOM 変更は content script に分けます。
- 音量処理はブラウザ別入口と共有 DSP にします。
- 問い合わせ部品は `@kagayoi/support-extension` から同梱します。
- Chrome / Firefox は manifest 差し替えで分け、版タグ `v<x.y.z>` の push で Chrome Web Store と AMO へ独立に提出します（[リリース成果物と配信](docs/design/release-pipeline.md)）。

### サイト内 DOM と操作 UI の所有境界

YouTube は単一のプレイヤー内オーバーレイ、Instagram / TikTok は機能別の content script が所有し、OFF・DOM 切断・context 失効時に所有物を撤去します。詳細は [サイト内 DOM と操作 UI の所有境界](docs/design/dom-ownership.md)。Wikipedia の記事表示は [専用文書](docs/design/wikipedia-reader.md)、製品ページの配信先は [製品ページの配信先](docs/design/lp-hosting.md) を参照してください。

## 検証と正本

正本は manifest・CI（`publish.yml` / `cws-submit.yml`）・コード・テストです。コマンドは [AGENTS.md](docs/agents/build-commands.md) を参照してください。
