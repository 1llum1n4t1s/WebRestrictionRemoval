# 操作チップの共有部品

[主要コンポーネントと責務](components.md) から分割した詳細です。

サイトの動画・画像の上に出す操作チップは、`src/content/overlay-chip.js`（`globalThis.__cpaOverlayChip`）で作ります。使うのは、再生速度・PiP（`video-tools.js`）、ゲーム画面拡大（`video-crop.js`）、動画のガンマ補正・回転（`video-adjust-overlay.js`）、画像のガンマ補正・回転（`image-adjust.js`）です。中身・位置・出す条件は各機能が決めます。

## 値

| 名前 | 値 | 用途 |
|---|---|---|
| `SURFACE` | rgba(18, 18, 18, 0.88)・角丸 18px・余白 4px・間隔 2px | 操作を横に並べる暗い面 |
| `TEXT` / `TEXT_MUTED` | #ffffff / 白の 70% | 操作の文字 / 項目名と控えめな操作 |
| `NARROW_WIDTH` | 420px | これより狭い動画・画像で項目名を省く、段を下げる |
| `HIDE_DELAY_MS` | 2500 | ポインターが動画・画像の上で止まってから消すまで。ポインターが動画・画像とチップの外へ出たら待たずに消す |

## 部品

| 関数 | 役割 |
|---|---|
| `createChip(styles, { onEnter, onLeave })` | 閉じたシャドウ DOM のホストとチップを作り、チップ上の操作をページへ届かせない |
| `watchPointer(onPointer)` | ポインターの位置を知らせる。ページの外へ出たら `null`。戻り値は監視をやめる関数 |
| `mountHost(host)` | ページへ置く。全画面表示中は全画面の要素の中へ移す |
| `createButton(onClick, styles)` / `styleButton(button, styles)` | 高さ 28px のボタンを作る / 既にあるボタンを同じ見た目にする。クリックでフォーカスを奪わない |
| `createLabel(text, styles)` | 項目名 |
| `videoAt(x, y, videoBox)` | その位置に見えている、長い辺 400 px・短い辺 225 px 以上の動画（画像のチップも `isLargeEnough` で同じ基準）。サムネイルほどの大きさと、YouTube のサムネイルの枠・プレビューは対象にしない（画像のダウンロードボタンは別の基準で出す）。祖先の `overflow` で切り取られた部分（カルーセルの枠の外など）、非表示の動画、ダイアログの背後の動画は対象にしない |
| `placementBox(video, videoBox)` | チップを置く基準の枠。一部だけ見えている動画では、見えている部分 |

チップが 1 つの面なら `SURFACE` をチップに、複数の面を並べるなら各グループに当てます。

```js
const { host, chip } = Chip.createChip(Chip.SURFACE, { onEnter, onLeave });
chip.append(Chip.createLabel("名前"), Chip.createButton(onClick));
Chip.mountHost(host);
chip.style.setProperty("display", "flex");
```

## 共通化しないもの

- YouTube の共通オーバーレイ内のチップは、プレーヤーに合わせた別の見た目（`youtube-player-controls.css`）です。
- 範囲エディタ（`crop-core.js`）の案内とボタンは、YouTube のエントリでも使う別の部品です。面の色だけは同じ値なので、`SURFACE` の色を変えるときは合わせます。
