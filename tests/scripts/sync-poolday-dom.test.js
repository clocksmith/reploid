import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const tracked = 'export const value = 1;\n';
const dirty = 'export const value = 2;\n';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'poolday-dom-sync-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const upstream = join(root, 'vanilla-web-starter');
  const source = join(upstream, 'packages/dom/src');
  const checkout = join(root, 'reploid');
  const mirror = join(checkout, 'packages/poolday-dom');
  const script = join(checkout, 'scripts/sync-poolday-dom.mjs');
  mkdirSync(source, { recursive: true });
  mkdirSync(join(checkout, 'scripts'), { recursive: true });
  copyFileSync(new URL('../../scripts/sync-poolday-dom.mjs', import.meta.url), script);
  const git = (...args) => execFileSync('git', ['-C', upstream, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const commit = () => {
    git('add', 'packages/dom/src');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'DOM source');
    return git('rev-parse', 'HEAD');
  };
  const sync = (mode) => execFileSync(process.execPath, [script, mode], { stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q');
  writeFileSync(join(source, 'index.ts'), tracked);
  return { source, mirror, sync, commit };
}

test('copies and checks the committed DOM files while the upstream worktree has edits', (t) => {
  const { source, mirror, sync, commit } = fixture(t);
  writeFileSync(join(source, 'extra.ts'), tracked);
  const pin = commit();
  writeFileSync(join(source, 'index.ts'), dirty);
  writeFileSync(join(source, 'untracked.ts'), dirty);
  rmSync(join(source, 'extra.ts'));

  sync('--write');
  const manifest = JSON.parse(readFileSync(join(mirror, 'UPSTREAM.json'), 'utf8'));
  assert.equal(manifest.commit, pin);
  assert.deepEqual(readdirSync(join(mirror, 'src')).sort(), ['extra.ts', 'index.ts']);
  assert.equal(readFileSync(join(mirror, 'src/index.ts'), 'utf8'), tracked);
  sync('--check');
});

test('checks the pinned DOM commit after the upstream checkout advances', (t) => {
  const { source, mirror, sync, commit } = fixture(t);
  commit();
  sync('--write');
  writeFileSync(join(source, 'index.ts'), dirty);
  commit();
  sync('--check');

  // A matching local digest cannot establish that the bytes came from the pinned commit.
  const manifestPath = join(mirror, 'UPSTREAM.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.files['index.ts'] = `sha256:${createHash('sha256').update(dirty).digest('hex')}`;
  writeFileSync(manifestPath, JSON.stringify(manifest));
  writeFileSync(join(mirror, 'src/index.ts'), dirty);
  assert.throws(() => sync('--check'), /out of sync \(upstream: index\.ts\)/);
});

test('refuses to wipe local files when upstream replaces .ts sources with .mjs, and rejects empty manifests', (t) => {
  const { source, mirror, sync, commit } = fixture(t);
  commit();
  sync('--write');

  // Switch upstream from TypeScript to JavaScript so zero .ts files remain.
  rmSync(join(source, 'index.ts'));
  writeFileSync(join(source, 'index.mjs'), 'export const value = 1;\n');
  const emptyTsPin = execFileSync('git', ['-C', join(source, '../../..'), 'add', '-A'], { stdio: ['ignore', 'pipe', 'pipe'] });
  void emptyTsPin;
  execFileSync(
    'git',
    ['-C', join(source, '../../..'), '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'Drop ts'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  assert.throws(() => sync('--write'), /No TypeScript sources found/);
  assert.deepEqual(readdirSync(join(mirror, 'src')).sort(), ['index.ts']);
  assert.equal(readFileSync(join(mirror, 'src/index.ts'), 'utf8'), tracked);

  rmSync(join(mirror, 'src/index.ts'));
  writeFileSync(join(mirror, 'UPSTREAM.json'), JSON.stringify({ upstream: 'vanilla-web-starter/packages/dom', files: {} }));
  assert.throws(() => sync('--check'), /cannot be empty/);
});
