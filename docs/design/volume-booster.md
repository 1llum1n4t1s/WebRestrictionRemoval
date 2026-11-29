# 音量ブースター

[DESIGN.md](../../DESIGN.md) から分割した詳細です。

Chrome では popup の user gesture を起点に background が `chrome.tabCapture.getMediaStreamId` を取得し、offscreen document が `AudioContext` と共有 DSP pipeline を維持します。タブを閉じたとき、マスターを OFF にしたとき、または中立設定へ戻したときは stream と graph を解放します。

Chrome の音量設定変更はブースト中の全タブへ即時反映します。自動反映中に stream が終了しても新規キャプチャへ進みません。

Firefox では `manifest.firefox.json` だけが `volume-booster-mes.js` を読み込み、各 `<video>` / `<audio>` を `MediaElementSource` と共有 DSP pipeline へ接続します。Firefox では graph を閉じても直接出力へ戻せないため、OFF 時は dry bypass を維持します。EME / DRM サイトでは attach せず、通常再生を優先します。

両経路は保存済み音量設定の正規化と既存 DSP ノードへの設定適用を共有します。取得・解放や Firefox の dry / wet 切替は各経路で管理します。

Firefox では attach を開始する前に、メタデータ取得済み・ページ内のユーザー操作済み・再生中という条件を確認します。これにより、自動再生中の音声が suspended な AudioContext に接続されて無音になることや、未再生のプレビューへの不要な graph 作成を避けます。ソースの安全性は `VolumeBooster.classifyMesSource` で判定します。CORS 検証付きのソースや blob / data URL は接続可能とし、それ以外の同一オリジン HTTP(S) ソースは最小 Range GET と `redirect: "manual"` でリダイレクトも確認します。安全性を確認できない場合は接続せず、元の音声出力を保ちます。

## 設計判断: ブラウザ別入口と共有 DSP

Chrome は tabCapture により EME を含むタブ出力を処理できますが user gesture と共有表示が必要です。Firefox は MediaElementSource で自動適用できますが DRM と graph 解放に制約があります。この差を入口で分け、EQ・圧縮・低音カット等の DSP 定義だけを `audio-pipeline.js` で共有します。
