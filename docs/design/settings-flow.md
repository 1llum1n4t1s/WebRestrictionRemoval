# 設定と DOM 機能のデータフロー

[DESIGN.md](../../DESIGN.md) から分割した詳細です。

```text
利用者
  → Popup
  → Background の APPLY_SETTINGS（同期世代の検証・部分更新）
  → chrome.storage.local
  → APPLY_*_CS 通知 / Content Script の storage.onChanged
  → DOM / CSS / video 要素へ適用
```

音量の詳細設定やルーペの倍率・サイズなどは popup が `SAVE_POPUP_STORAGE` で background へ渡し、保存キューを通して `storage.local` へ保存し、各設定の購読先へ反映します。

設定名・既定値・storage 変換は `SettingsSchema`、メッセージ名は `Actions`、機能一覧は各 `FEATURES` 配列を正本にします。background は既存 storage と partial payload をマージして正規化し、content script は初期取得・メッセージ・`storage.onChanged` のいずれから更新されても同じ状態へ収束します。
