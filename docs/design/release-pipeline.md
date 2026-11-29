# リリース成果物と配信

[DESIGN.md](../../DESIGN.md) から分割した詳細です。正本は manifest・`.github/workflows/publish.yml`・`.github/workflows/cws-submit.yml` です。

Chrome は `manifest.json`、Firefox は `manifest.firefox.json` を `manifest.json` として梱包し、Firefox 成果物から未対応の offscreen / tabCapture 呼び出しを strip します。単一ソースを共有できる一方、variant drift の危険があるため、両 manifest の content scripts と生成成果物をテストします。

配信は release branch ではなく、`main` のコミットに付けた軽量タグ `v<x.y.z>` の push で `publish.yml` が起動します。Chrome Web Store と Firefox AMO を独立に提出し、一方の失敗で他方を連鎖停止させません。CWS へは下書きのアップロードまでで、審査申請は別 workflow `cws-submit.yml`（手動実行）で行います。

## 検証

公開名・機能件数・設定 schema・manifest の整合性は自動テストで検証し、共通問い合わせ部品は配布元との一致チェックと契約テストで同梱内容を検証します。設定同期・インポート・設定適用のテストは、競合解決や古い画面からの書き込み防止を含むデータフローの契約を担います。必須コマンドとテストの担当範囲は [AGENTS.md の Build Commands](../agents/build-commands.md) を参照してください。
