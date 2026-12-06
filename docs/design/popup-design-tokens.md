# popup のデザイントークン（形・動き）

[主要コンポーネントと責務](components.md) から分割した詳細です。

色以外の共通値は `popup.css` の `:root` に置きます。値は直書きと同じで、見た目は変えません。

| トークン | 値 | 用途 |
|---|---|---|
| `--dur-fast` / `--dur-base` / `--dur-slow` | 120ms / 140ms / 160ms | `transition` の長さ。用途ごとの 3 段で、1 つに統合しない |
| `--radius-sm` | 4px | ボタン・入力欄・小さな面の角丸 |
| `--radius-md` | 8px | カード・リスト枠の角丸（kagayoi サポート欄の `--kgs-radius` も同じ値） |
| `--radius-pill` | 999px | スイッチの溝・ピルの角丸。円は `50%` のまま直書き |
| `--focus-outline` / `--focus-offset` | 1.5px solid var(--accent) / 1px | `outline` ショートハンド用のフォーカス枠。2px 系・box-shadow 系（`--focus-ring`）は別の見た目なので統合しない |
| `--rule-disabled` | ライト #857873 / ダーク #8f7d86 | 無効表現の破線枠専用。背景（`--bg-elev` / `--bg-card`）に対し 3:1 以上を保つ。無効は文字が読めるよう透かさず、破線枠と `--ink-soft` の文字色で示す |
| `--switch-knob` | #fffaf7 | スイッチのつまみ。ライト・ダークとも同じ色（`--on-accent` はダークで色が変わるため使わない） |
