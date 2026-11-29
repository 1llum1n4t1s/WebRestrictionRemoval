# 依存パッケージの運用

- `package.json` の overrides / trustedDependencies が依存制約とビルド許可の正本。公開後 24 時間の待機と検証済み版の例外は `bunfig.toml`（`minimumReleaseAge = 86400`。検証済みの正確な版だけ `minimumReleaseAgeExcludes` に追加）。
- 依存の固定復元は `bun run deps`。lock 欠落・破損を拒否し、`[run] bun=true` 経由で postinstall も Bun で実行する。通常の `bun install` を直接使う経路へ戻さない。
- `web-ext` 配下の推移依存の修正は overrides で維持する。新規 advisory は `bun why <package>` で経路と修正版を確認する。ローカルの `bun audit` で lock 全体を監査できる。bun audit の警告は除外・成功扱いにしない。
- `@kagayoi/support-extension` は exact 固定。`bun --bun run sync:support` で `src/shared/kagayoi-support-*` を同期し、同梱コピーへ製品固有の変更を加えない。正本一致は `bun --bun run kagayoi-support-sync --check`。
- GitHub Actions は SHA ピン + タグコメント運用。Dependabot は SHA だけ更新しコメントの version 表記を直さないので、bump PR 取り込み後に `gh api repos/<owner>/<repo>/git/matching-refs/tags` で SHA → タグを引き直してコメントを合わせる。
- 依存更新の正規ルートは `/deps` スキル（バージョン番号には触れない）。自動修正・自動マージは行わず、Dependabot PR は Dependency validation で検証する。
- `scripts/fetch-bold-woff2.mjs`（popup の Bold フォント生成）は必要時のみ `fontkit`、`subset-font`、`@ibm/plex-sans-jp@3.0.0` を導入して実行し、完了後は `bun run deps` で復元して追加した依存を manifest と lockfile に残さない。

## 暫定セキュリティ修正

- minimatch は 11.0.4 以降、multimatch は named import 対応の 8 系へ override。
- node-forge は bun.lock の adbkit 依存記録が 1.4.2 のままで `bun audit fix` でも上がらないため、1.4.3 を下限として override（override なしで lock が 1.4.3 以上に解決されたら撤去）。
- ESLint 設定の ESM 経路は @eslint/eslintrc@3.3.7 と @eslint/config-array@0.21.2 の最小 import patch で互換性を保つ。
- web-ext@10.8.0 の FileFilter は Windows で windowsPathsNoEscape を明示し、開発用ファイルやアーカイブの除外を維持する。
- CVE-2026-93753（GHSA-gcqx-w48m-w2h4）の deepmerge 4.3.1 は公式修正版が未公開のため、`patches/deepmerge@4.3.1.patch`（patchedDependencies）で戻り値への書込みを own データ属性にし `__proto__` 経由の prototype 汚染を防ぐ。`bun run test:dependencies` で検証し、公式修正版の採用時に要否を再確認する。
