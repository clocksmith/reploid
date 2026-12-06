#!/usr/bin/env node
// Syncs @reploid/poolday-dom with its canonical upstream in ../vanilla-web-starter.
// Upstream is plain JavaScript: the modules are packages/dom/src/*.mjs and their optional
// declarations are types/dom/*.d.mts. Both are copied side by side so TypeScript finds each
// module's types from an ordinary import.
// --write copies committed upstream files and records per-file sha256 digests in UPSTREAM.json.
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
/** Each upstream directory and the one kind of file taken from it. */
const upstreamSources = [
  { dir: 'packages/dom/src', suffix: '.mjs' },
  { dir: 'types/dom', suffix: '.d.mts' },
];
const isSyncedName = (name) => upstreamSources.some(({ suffix }) => name.endsWith(suffix)) || name.endsWith('.ts');
const upstreamDir = join(upstreamRoot, upstreamSources[0].dir);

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

// Local names include any leftover .ts so a stale TypeScript copy is removed, and reported by --check.
const sourceNames = (dir) => readdirSync(dir).filter(isSyncedName).sort();
const readDirectory = (dir) => new Map(sourceNames(dir).map((name) => [name, readFileSync(join(dir, name))]));
const readWorktreeFiles = () => new Map(upstreamSources.flatMap(({ dir, suffix }) => {
  const full = join(upstreamRoot, dir);
  if (!existsSync(full)) return [];
  return readdirSync(full).filter((name) => name.endsWith(suffix)).sort().map((name) => [name, readFileSync(join(full, name))]);
}));
const hashFiles = (files) => Object.fromEntries([...files].map(([name, bytes]) => [
  name, 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
]));

function readCommitFiles(commit) {
  const files = new Map();
  for (const { dir, suffix } of upstreamSources) {
    let listing;
    try {
      listing = git(['ls-tree', '-z', `${commit}:${dir}`]).toString();
    } catch {
      /* The directory does not exist at this commit; assertComplete reports what is missing. */
      continue;
    }
    for (const entry of listing.split('\0').filter(Boolean)) {
      const separator = entry.indexOf('\t');
      const name = entry.slice(separator + 1);
      if (!name.endsWith(suffix)) continue;
      const [mode, , object] = entry.slice(0, separator).split(' ');
      if (mode !== '100644' && mode !== '100755') throw new Error(`Upstream source is not a regular file: ${dir}/${name}`);
      files.set(name, git(['cat-file', 'blob', object]));
    }
  }
  return files;
}

/** Throws unless the set has modules and exactly one declaration file for each. */
function assertComplete(files, where) {
  const names = [...files.keys()];
  const modules = names.filter((name) => name.endsWith('.mjs'));
  if (modules.length === 0) {
    throw new Error(`No JavaScript modules (.mjs) found in ${upstreamSources[0].dir} at ${where}; refusing to clear packages/poolday-dom/src.`);
  }
  const declared = new Set(names.filter((name) => name.endsWith('.d.mts')).map((name) => name.replace(/\.d\.mts$/, '.mjs')));
  const undeclared = modules.filter((name) => !declared.has(name));
  const orphans = [...declared].filter((name) => !modules.includes(name));
  if (undeclared.length > 0 || orphans.length > 0) {
    throw new Error(`Upstream declarations in ${upstreamSources[1].dir} do not match the modules at ${where} (no declaration: ${undeclared.join(', ') || 'none'}; no module: ${orphans.join(', ') || 'none'}); refusing to sync.`);
  }
}

function writeSync() {
  const commit = readUpstreamCommit();
  if (!commit && !existsSync(upstreamDir)) {
    throw new Error(`Missing canonical upstream directory: ${upstreamDir}`);
  }
  const upstreamFiles = commit ? readCommitFiles(commit) : readWorktreeFiles();
  assertComplete(upstreamFiles, commit || upstreamRoot);
  mkdirSync(localDir, { recursive: true });
  for (const existing of sourceNames(localDir)) {
    if (!upstreamFiles.has(existing)) rmSync(join(localDir, existing));
  }
  for (const [name, bytes] of upstreamFiles) {
    writeFileSync(join(localDir, name), bytes);
  }
  const manifest = {
    upstream: 'vanilla-web-starter',
    sources: upstreamSources.map(({ dir, suffix }) => `${dir}/*${suffix}`),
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
  assertComplete(upstreamFiles, pin);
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
  const stale = Object.keys(localFiles).filter((name) => name.endsWith('.ts'));
  if (stale.length > 0) {
    throw new Error(`poolday-dom holds TypeScript source (${stale.join(', ')}); upstream is plain JavaScript. Run "npm run sync:poolday-dom".`);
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
