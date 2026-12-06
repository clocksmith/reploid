#!/usr/bin/env node
// Syncs @reploid/poolday-dom with its canonical upstream in ../vanilla-web-starter/packages/dom.
// --write copies committed upstream sources and records per-file sha256 digests in UPSTREAM.json.
// --check verifies local digests against UPSTREAM.json and the pinned commit when available.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const localDir = join(root, 'packages', 'poolday-dom', 'src');
const manifestPath = join(root, 'packages', 'poolday-dom', 'UPSTREAM.json');
const upstreamRoot = resolve(root, '..', 'vanilla-web-starter');
const upstreamSource = 'packages/dom/src';
const upstreamDir = join(upstreamRoot, upstreamSource);

const git = (args) => execFileSync('git', ['-C', upstreamRoot, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

function readUpstreamCommit() {
  try {
    const [prefix, commit] = git(['rev-parse', '--show-prefix', 'HEAD']).toString().split('\n');
    return prefix === '' ? commit : null;
  } catch {
    /* Standalone checkout or uninitialized git repo has no commit SHA to record. */
    return null;
  }
}

function hasUpstreamCommit(commit) {
  try {
    git(['cat-file', '-e', `${commit}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

const sourceNames = (dir) => readdirSync(dir).filter((name) => name.endsWith('.ts')).sort();
const readDirectory = (dir) => new Map(sourceNames(dir).map((name) => [name, readFileSync(join(dir, name))]));
const hashFiles = (files) => Object.fromEntries([...files].map(([name, bytes]) => [
  name, 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
]));

function readCommitFiles(commit) {
  const files = new Map();
  const entries = git(['ls-tree', '-z', `${commit}:${upstreamSource}`]).toString().split('\0');
  for (const entry of entries.filter(Boolean)) {
    const separator = entry.indexOf('\t');
    const name = entry.slice(separator + 1);
    if (!name.endsWith('.ts')) continue;
    const [mode, , object] = entry.slice(0, separator).split(' ');
    if (mode !== '100644' && mode !== '100755') throw new Error(`Upstream source is not a regular file: ${name}`);
    files.set(name, git(['cat-file', 'blob', object]));
  }
  return files;
}

function writeSync() {
  const commit = readUpstreamCommit();
  if (!commit && !existsSync(upstreamDir)) {
    throw new Error(`Missing canonical upstream directory: ${upstreamDir}`);
  }
  const upstreamFiles = commit ? readCommitFiles(commit) : readDirectory(upstreamDir);
  if (upstreamFiles.size === 0) {
    throw new Error(`No TypeScript sources found in ${upstreamSource} at ${commit || upstreamDir}; refusing to clear packages/poolday-dom/src.`);
  }
  mkdirSync(localDir, { recursive: true });
  for (const existing of sourceNames(localDir)) {
    if (!upstreamFiles.has(existing)) rmSync(join(localDir, existing));
  }
  for (const [name, bytes] of upstreamFiles) {
    writeFileSync(join(localDir, name), bytes);
  }
  const manifest = {
    upstream: 'vanilla-web-starter/packages/dom',
    ...(commit ? { commit } : {}),
    files: hashFiles(upstreamFiles),
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`[sync-poolday-dom] synced ${upstreamFiles.size} files from vanilla-web-starter.`);
}

function diffMaps(label, expected, actual) {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  const diffs = [];
  for (const key of [...keys].sort()) {
    if (expected[key] !== actual[key]) diffs.push(`${label}: ${key}`);
  }
  return diffs;
}

function checkUpstreamPin(pin, localFiles) {
  if (pin !== undefined && (typeof pin !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(pin))) {
    throw new Error(`Invalid upstream commit in ${manifestPath}. Run "npm run sync:poolday-dom".`);
  }
  const upstreamHead = readUpstreamCommit();
  if (!upstreamHead || !pin || !hasUpstreamCommit(pin)) return { upstreamHead, errors: [] };
  const upstreamFiles = readCommitFiles(pin);
  if (upstreamFiles.size === 0) {
    throw new Error(`Upstream commit ${pin} contains no TypeScript sources in ${upstreamSource}.`);
  }
  return { upstreamHead, errors: diffMaps('upstream', hashFiles(upstreamFiles), localFiles) };
}

function checkSync() {
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing ${manifestPath}. Run "npm run sync:poolday-dom" first.`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const manifestFiles = manifest.files ?? {};
  const localFiles = hashFiles(readDirectory(localDir));
  if (Object.keys(manifestFiles).length === 0 || Object.keys(localFiles).length === 0) {
    throw new Error(`poolday-dom source set cannot be empty in ${manifestPath} or ${localDir}.`);
  }
  const pin = manifest.commit;
  const { upstreamHead, errors: upstreamErrors } = checkUpstreamPin(pin, localFiles);
  const errors = [...diffMaps('manifest', manifestFiles, localFiles), ...upstreamErrors];
  if (errors.length > 0) {
    throw new Error(`poolday-dom out of sync (${errors.join(', ')}). Run "npm run sync:poolday-dom".`);
  }
  const note = upstreamHead && upstreamHead !== pin
    ? ` (pinned at ${String(pin ?? 'unknown').slice(0, 7)}; sibling upstream at ${upstreamHead.slice(0, 7)})`
    : '';
  console.log(`[verify:poolday-dom] ${Object.keys(localFiles).length} files match UPSTREAM.json${note}.`);
}

if (process.argv.includes('--write')) writeSync();
else checkSync();
