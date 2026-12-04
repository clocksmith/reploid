#!/usr/bin/env node
// Syncs @reploid/poolday-dom with its canonical upstream in ../vanilla-web-starter/packages/dom.
// --write copies upstream sources and records per-file sha256 digests in UPSTREAM.json.
// --check verifies local digests against UPSTREAM.json and, when present, the sibling checkout.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const localDir = join(root, 'packages', 'poolday-dom', 'src');
const manifestPath = join(root, 'packages', 'poolday-dom', 'UPSTREAM.json');
const upstreamRoot = resolve(root, '..', 'vanilla-web-starter');
const upstreamDir = join(upstreamRoot, 'packages', 'dom', 'src');

function readUpstreamCommit() {
  try {
    return execFileSync('git', ['-C', upstreamRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    /* Standalone checkout or uninitialized git repo has no commit SHA to record. */
    return null;
  }
}

function hashDir(dir) {
  const files = {};
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.ts')).sort()) {
    const buf = readFileSync(join(dir, name));
    files[name] = 'sha256:' + createHash('sha256').update(buf).digest('hex');
  }
  return files;
}

function writeSync() {
  if (!existsSync(upstreamDir)) {
    throw new Error(`Missing canonical upstream directory: ${upstreamDir}`);
  }
  mkdirSync(localDir, { recursive: true });
  const upstreamFiles = hashDir(upstreamDir);
  for (const existing of readdirSync(localDir).filter((f) => f.endsWith('.ts'))) {
    if (!(existing in upstreamFiles)) rmSync(join(localDir, existing));
  }
  for (const name of Object.keys(upstreamFiles)) {
    writeFileSync(join(localDir, name), readFileSync(join(upstreamDir, name)));
  }
  const commit = readUpstreamCommit();
  const manifest = {
    upstream: 'vanilla-web-starter/packages/dom',
    ...(commit ? { commit } : {}),
    files: upstreamFiles,
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`[sync-poolday-dom] synced ${Object.keys(upstreamFiles).length} files from vanilla-web-starter.`);
}

function diffMaps(label, expected, actual) {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  const diffs = [];
  for (const key of [...keys].sort()) {
    if (expected[key] !== actual[key]) diffs.push(`${label}: ${key}`);
  }
  return diffs;
}

function checkSync() {
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing ${manifestPath}. Run "npm run sync:poolday-dom" first.`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const localFiles = hashDir(localDir);
  const errors = diffMaps('manifest', manifest.files ?? {}, localFiles);
  const upstreamHead = existsSync(upstreamDir) ? readUpstreamCommit() : null;
  const sameUpstream = Boolean(manifest.commit && upstreamHead === manifest.commit);
  if (sameUpstream) {
    errors.push(...diffMaps('upstream', hashDir(upstreamDir), localFiles));
  }
  if (errors.length > 0) {
    throw new Error(`poolday-dom out of sync (${errors.join(', ')}). Run "npm run sync:poolday-dom".`);
  }
  const note = upstreamHead && !sameUpstream
    ? ` (pinned at ${String(manifest.commit ?? 'unknown').slice(0, 7)}; sibling upstream at ${upstreamHead.slice(0, 7)})`
    : '';
  console.log(`[verify:poolday-dom] ${Object.keys(localFiles).length} files match UPSTREAM.json${note}.`);
}

if (process.argv.includes('--write')) writeSync();
else checkSync();
