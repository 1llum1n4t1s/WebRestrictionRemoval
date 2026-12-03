# 重要な不変条件

[DESIGN.md](../../DESIGN.md) から分割した詳細です。

1. 12個のマスタートグルは未設定時を含めて OFF とし、カラーピッカー・メモ帳（popup タブとして常時利用可）以外のサイト変更を自動有効化しません。
2. `manifest.json` と `manifest.firefox.json` の共通 content scripts は drift テストで一致させ、ブラウザ差は音量処理・Firefox 固有権限・background 定義に限定します。
3. background の message handler は `SenderCheck` で popup または content script の由来を検証します。
4. DOM 監視は rAF coalesce と observer の再入防止を行い、extension context 失効時は observer、timer、listener、注入 DOM、inline style、Blob URL を片付けます。
5. popup と content script の利用者向け文言は `_locales/<9 言語>/messages.json` と `chrome.i18n` を経由します。利用者が選んだ表示言語は `Localizer` が `chrome.i18n.getMessage` / `getUILanguage` を差し替えて優先し、差し替えが効かない環境では選択を名乗らずブラウザの言語のまま動かします。
6. Manifest V3 の CSP に従い、実行 JavaScript はすべて拡張へ同梱します。問い合わせ共通部品もリモート実行せず、npm package から同期したファイルを配布物へ含めます。
7. 外部通信はプライバシーポリシーの6例外だけです。X の画像保存はマスターと `imageDownload` が ON の場合だけ表示し、クリック時のみ HTTPS の `pbs.twimg.com/media/` へ `name=orig` を指定して取得します。画像パス・画質指定・IP アドレスが CDN へ伝わり、Cookie・リファラは送らず、リダイレクトは拒否します。画像取得、Gemini Notebook、問い合わせ、設定同期、登録チャンネルのサムネイル取得、Amazon 定期おトク便の金額取得で扱うデータと発火条件を、実装・manifest・ストア掲載・プライバシーポリシー間で一致させます。Amazon の取得はマスター ON 時のみ、同一の `https://www.amazon.co.jp` に認証 Cookie 付きの読み取り GET を行います。配送価格を優先し、現在価格も取得できない個別商品だけ前回配送の実単価で補います。現在価格で補う場合は「参考合計（現在価格）」、前回単価を使う場合は「参考合計（前回価格を含む）」とし、請求額の変動を注記します。履歴・注文詳細は読み取り専用で、当該商品の単価だけを将来明細の数量に適用し、注文全体や他商品の金額は使いません。全明細が揃わなければ部分合計や代わりの0円を表示せず、取得結果はページ内メモリだけに保持して OFF・遷移時に中止・破棄します。
8. メモ帳の平文は `storage.local`・`storage.sync`・`sessionStorage`・ログ・設定バックアップに保存・出力しません。保存と同期は AES-256-GCM の暗号文だけで、鍵・平文をエラーメッセージにも出しません。設定同期が ON のときは鍵も同期するため、Google アカウントにアクセスできる人には読めます（プライバシーポリシー例外 4）。詳細は [メモ帳](memo.md)。
9. バージョンは Chrome / Firefox manifest と `package.json` の間で同期し、`main` のコミットに付けた軽量タグ `v<manifest version>` から生成した成果物を同一バージョンとして公開します。`bun.lock` は依存解決の正本として frozen install で検証しますが、製品バージョンの正本にはしません。
