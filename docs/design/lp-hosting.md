# 製品ページの配信先

[DESIGN.md](../../DESIGN.md) から分割した詳細です。

製品ページの配信HTMLは `../vps-web/lp/vuora/`（編集元は `../vps-web/tools/lp/templates/`）で、公開実体は Cloudflare Workers Static Assets の `vps-web-lp`。対象ホストと配信ファイルは `../vps-web/deploy/lp-sites.json`、Worker の設定は `../vps-web/deploy/cloudflare/sites.json` を正本とします。
公開URLを維持し、静的ファイルの配信は `vps-web/deploy/deploy-lp.ps1 -Product vuora` へ統一します。限定配信には現在の本番バージョンと一致する配信台帳が必要です。旧 Caddy 設定は、既存の証明書とフォールバックのため保持します。
