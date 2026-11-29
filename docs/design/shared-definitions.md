# 共有定義の分割と読込順

[DESIGN.md](../../DESIGN.md) から分割した詳細です。

共有定義は依存順に分割する。`actions-core.js` が Actions / ExtensionPaths / SenderCheck / StorageKeys、`actions-video.js` が VideoGamma / VideoFill、`actions-loupe.js` が Loupe、`actions-volume.js` が VolumeBooster、`actions.js` がサイト別定義・Offscreen・SettingsSchema 等の正本。各ファイルは独立した再評価ガードと `globalThis` 公開を持ち、同じフレームでは参照を維持する。共有定義に依存する各 content_scripts エントリは共通→必要な定義を自前で読み込み、他エントリの実行順に依存しない。全サイトの映像・ルーペ・Firefox 音量はサイト用 `actions.js` を読み込まない。Firefox 音量は共通→音量→audio-pipeline の順。popup と background は共通→映像→ルーペ→音量→サイト、offscreen は共通→音量→サイトの順に読み込む。

## 定数と純粋ロジックを集中する

機能定義・境界計算を用途別の `actions-video.js` / `actions-loupe.js` / `actions-volume.js` / `actions.js`、設定 schema を `actions.js`、メッセージ ID と保存キーを `actions-core.js` に置き、popup・background・content scripts 間の重複を避けています。IIFE と `globalThis` 公開は bundler なしで manifest の読み込み順を利用できる一方、公開名の drift が起きやすいため `test/actions.test.js` で名前と件数を固定します。
