// scripts/Install-Dependencies.mjs（bun run deps / ci:install）の入口の検証。
// 判定: 残す。実際に bun をサブプロセスで動かして終了コードと lock の扱いを見る層でしか証明できない（純粋関数へ取り出せる判断はない）。
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const repository = new URL('../', import.meta.url);
const source = new URL('scripts/Install-Dependencies.mjs', repository);
const manifest = JSON.parse(readFileSync(new URL('package.json', repository), 'utf8'));
const diagnostic = (result) => JSON.stringify({ status: result.status, signal: result.signal,
  error: result.error?.message, stdout: result.stdout, stderr: result.stderr });

describe('Install-Dependencies entry', { timeout: 30000 }, () => {
  const runs = {};
  let root;

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'vuora-deps-entry-'));
    for (const kind of ['wrong-version', 'missing-lock', 'invalid-lock', 'valid']) {
      const directory = join(root, kind);
      mkdirSync(join(directory, 'scripts'), { recursive: true });
      copyFileSync(source, join(directory, 'scripts/Install-Dependencies.mjs'));
      writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'deps-entry-fixture',
        packageManager: kind === 'wrong-version' ? 'bun@0.0.0' : `bun@${Bun.version}`,
        scripts: { deps: manifest.scripts.deps, 'ci:install': manifest.scripts['ci:install'] },
        ...(kind === 'valid' ? { dependencies: { 'fixture-local': 'file:./fixture-local' } } : {}),
      }));
      if (kind === 'invalid-lock') writeFileSync(join(directory, 'bun.lock'), '{"lockfileVersion":1,"workspaces":{},"packages":[]}');
      if (kind === 'valid') {
        mkdirSync(join(directory, 'fixture-local'));
        writeFileSync(join(directory, 'fixture-local/package.json'), JSON.stringify({ name: 'fixture-local', version: '1.0.0' }));
        const seed = spawnSync(process.execPath, ['install', '--offline', '--lockfile-only', '--ignore-scripts'],
          { cwd: directory, encoding: 'utf8' });
        assert.equal(seed.status, 0, diagnostic(seed));
      }
      const lockBefore = kind === 'valid' ? readFileSync(join(directory, 'bun.lock')) : null;
      const result = spawnSync(process.execPath, ['run', 'ci:install', '--offline'], { cwd: directory, encoding: 'utf8' });
      runs[kind] = { result, directory, lockBefore };
    }
  });
  after(() => {
    if (process.env.VUORA_TEST_KEEP_FIXTURES !== '1') rmSync(root, { recursive: true });
  });

  it('ci:install is the same command as deps', () => {
    assert.equal(manifest.scripts['ci:install'], manifest.scripts.deps);
  });

  for (const [kind, message] of [
    ['wrong-version', /packageManagerに固定したBun/],
    ['missing-lock', /bun.lock がありません/],
    ['invalid-lock', /bun.lock が不正/],
  ]) {
    it(`${kind} fails`, () => {
      assert.notEqual(runs[kind].result.status, 0, kind);
    });

    it(`${kind} explains why`, () => {
      assert.match(runs[kind].result.stderr, message);
    });
  }

  it('a valid lock restores', () => {
    assert.equal(runs.valid.result.status, 0, diagnostic(runs.valid.result));
  });

  it('a valid lock is left unchanged by the pinned restore', () => {
    assert.deepStrictEqual(readFileSync(join(runs.valid.directory, 'bun.lock')), runs.valid.lockBefore);
  });

  it('a valid lock installs the local package', () => {
    assert.equal(existsSync(join(runs.valid.directory, 'node_modules/fixture-local/package.json')), true);
  });
});
