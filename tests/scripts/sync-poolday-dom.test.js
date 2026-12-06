import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const tracked = 'export const value = 1;\n';
const dirty = 'export const value = 2;\n';
const declared = 'export declare const value: number;\n';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'poolday-dom-sync-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const upstream = join(root, 'vanilla-web-starter');
  const source = join(upstream, 'packages/dom/src');
  const types = join(upstream, 'types/dom');
  const checkout = join(root, 'reploid');
  const mirror = join(checkout, 'packages/poolday-dom');
  const script = join(checkout, 'scripts/sync-poolday-dom.mjs');
  mkdirSync(source, { recursive: true });
  mkdirSync(types, { recursive: true });
  mkdirSync(join(checkout, 'scripts'), { recursive: true });
  copyFileSync(new URL('../../scripts/sync-poolday-dom.mjs', import.meta.url), script);
  const git = (...args) => execFileSync('git', ['-C', upstream, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'DOM source');
    return git('rev-parse', 'HEAD');
  };
  const sync = (mode) => execFileSync(process.execPath, [script, mode], { stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q');
  writeFileSync(join(source, 'index.mjs'), tracked);
  writeFileSync(join(types, 'index.d.mts'), declared);
  return { source, types, mirror, sync, commit };
}

test('copies and checks the committed modules and declarations while the upstream worktree has edits', (t) => {
  const { source, types, mirror, sync, commit } = fixture(t);
  writeFileSync(join(source, 'extra.mjs'), tracked);
  writeFileSync(join(types, 'extra.d.mts'), declared);
  writeFileSync(join(source, 'notes.md'), 'not a module\n');
  const pin = commit();
  writeFileSync(join(source, 'index.mjs'), dirty);
  writeFileSync(join(source, 'untracked.mjs'), dirty);
  rmSync(join(source, 'extra.mjs'));

  sync('--write');
  const manifest = JSON.parse(readFileSync(join(mirror, 'UPSTREAM.json'), 'utf8'));
  assert.equal(manifest.commit, pin);
  assert.deepEqual(readdirSync(join(mirror, 'src')).sort(), ['extra.d.mts', 'extra.mjs', 'index.d.mts', 'index.mjs']);
  assert.deepEqual(Object.keys(manifest.files).sort(), ['extra.d.mts', 'extra.mjs', 'index.d.mts', 'index.mjs']);
  assert.equal(readFileSync(join(mirror, 'src/index.mjs'), 'utf8'), tracked);
  assert.equal(readFileSync(join(mirror, 'src/index.d.mts'), 'utf8'), declared);
  sync('--check');
});

test('checks the pinned DOM commit after the upstream checkout advances', (t) => {
  const { source, mirror, sync, commit } = fixture(t);
  commit();
  sync('--write');
  writeFileSync(join(source, 'index.mjs'), dirty);
  commit();
  sync('--check');

  // A matching local digest cannot establish that the bytes came from the pinned commit.
  const manifestPath = join(mirror, 'UPSTREAM.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.files['index.mjs'] = `sha256:${createHash('sha256').update(dirty).digest('hex')}`;
  writeFileSync(manifestPath, JSON.stringify(manifest));
  writeFileSync(join(mirror, 'src/index.mjs'), dirty);
  assert.throws(() => sync('--check'), /out of sync \(upstream: index\.mjs\)/);
});

test('removes a leftover TypeScript copy on sync and rejects one on check', (t) => {
  const { mirror, sync, commit } = fixture(t);
  commit();
  mkdirSync(join(mirror, 'src'), { recursive: true });
  writeFileSync(join(mirror, 'src/index.ts'), tracked);
  sync('--write');
  assert.deepEqual(readdirSync(join(mirror, 'src')).sort(), ['index.d.mts', 'index.mjs']);

  writeFileSync(join(mirror, 'src/index.ts'), tracked);
  assert.throws(() => sync('--check'), /holds TypeScript source \(index\.ts\)/);
});

test('refuses to sync when upstream has no modules or a module has no declaration, and rejects empty manifests', (t) => {
  const { source, types, mirror, sync, commit } = fixture(t);
  commit();
  sync('--write');
  const before = readdirSync(join(mirror, 'src')).sort();

  writeFileSync(join(source, 'added.mjs'), tracked);
  commit();
  assert.throws(() => sync('--write'), /do not match the modules .*no declaration: added\.mjs/);
  assert.deepEqual(readdirSync(join(mirror, 'src')).sort(), before);

  rmSync(join(source, 'added.mjs'));
  rmSync(join(types, 'index.d.mts'));
  writeFileSync(join(types, 'gone.d.mts'), declared);
  commit();
  assert.throws(() => sync('--write'), /no declaration: index\.mjs; no module: gone\.mjs/);

  rmSync(join(source, 'index.mjs'));
  writeFileSync(join(source, 'index.ts'), tracked);
  commit();
  assert.throws(() => sync('--write'), /No JavaScript modules \(\.mjs\) found/);
  assert.deepEqual(readdirSync(join(mirror, 'src')).sort(), before);
  assert.equal(readFileSync(join(mirror, 'src/index.mjs'), 'utf8'), tracked);

  for (const name of before) rmSync(join(mirror, 'src', name));
  writeFileSync(join(mirror, 'UPSTREAM.json'), JSON.stringify({ upstream: 'vanilla-web-starter', files: {} }));
  assert.throws(() => sync('--check'), /cannot be empty/);
});
