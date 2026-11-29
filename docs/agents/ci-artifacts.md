# CI 中間成果物

job 間の検証済み成果物は private R2 へ SigV4 で保存し、repository・commit・run・producer attempt の identity と各ファイルの SHA-256 / サイズを検証して復元する。設定は `vars.CLOUDFLARE_ACCOUNT_ID` / `vars.R2_ARTIFACT_BUCKET` と当該 bucket 限定の `secrets.R2_ARTIFACT_*`（access key id / secret）。`ci-artifacts/` は 30 日で削除され、恒久配布とは区別する。

公開 PUBLIC リポジトリの CI は GitHub 提供ランナーで行う。Dependabot の自動マージは `.github/workflows/dependabot-auto-merge.yml`（共通テンプレートの同期物）、依存検証は `dependency-validation.yml`。
