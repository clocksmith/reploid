#!/usr/bin/env node
// Copies this starter's DOM runtime into an app and pins it, so the app takes updates by
// re-running one command instead of editing a frozen copy.
//
// Run from the app's root:
//
//   node ../vanilla-web-starter/tool/vendor_dom.mjs --write --into <dir> [--manifest <file>] [--script <file>]
//   node <script> --check --into <dir> [--manifest <file>]
//
// --write copies the starter's committed packages/dom/src/*.mjs and types/dom/*.d.mts at its
// HEAD into <dir>, records the commit and a SHA-256 for every file in the manifest (default
// <dir>/UPSTREAM.json), and, with --script, also writes a copy of this script there. The app's
// CI runs that copy with --check, so it needs no starter checkout. --check fails when a file in
// <dir> differs from the manifest, is missing, or is not listed (a stale .ts copy, an edit),
// and when the script copy itself was changed. When the starter checkout is next to the app
// (or given with --from) and holds the pinned commit, --check also compares the copy with that
// commit.
//
// Never edit the copied files in the app. Change the starter, commit, then run --write.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCES = [
  { dir: 'packages/dom/src', suffix: '.mjs' },
  { dir: 'types/dom', suffix: '.d.mts' },
];
const SELF = 'tool/vendor_dom.mjs';
const NAME = '[vendor-dom]';

const digest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

function parseArgs(argv) {
  const options = { mode: null, into: null, manifest: null, script: null, from: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--write' || arg === '--check') options.mode = arg.slice(2);
    else if (['--into', '--manifest', '--script', '--from'].includes(arg)) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error(`${arg} needs a path`);
      options[arg.slice(2)] = value;
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!options.mode || !options.into) {
    throw new Error('Usage: vendor_dom.mjs --write|--check --into <dir> [--manifest <file>] [--script <file>] [--from <starter>]');
  }
  const cwd = process.cwd();
  const into = resolve(cwd, options.into);
  return {
    mode: options.mode,
    into,
    manifest: resolve(cwd, options.manifest ?? join(options.into, 'UPSTREAM.json')),
    script: options.script ? resolve(cwd, options.script) : null,
    from: options.from ? resolve(cwd, options.from) : defaultStarter(cwd),
    cwd,
  };
}

/** The starter that holds this script, or else a `vanilla-web-starter` checkout next to the app. */
function defaultStarter(cwd) {
  const own = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  if (existsSync(join(own, SOURCES[0].dir))) return own;
  return resolve(cwd, '..', 'vanilla-web-starter');
}

const gitIn = (root) => (...args) => execFileSync('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

function starterHead(root) {
  if (!existsSync(join(root, SOURCES[0].dir))) return null;
  try {
    const [prefix, commit] = gitIn(root)('rev-parse', '--show-prefix', 'HEAD').toString().split('\n');
    return prefix === '' ? commit.trim() : null;
  } catch {
    return null;
  }
}

function hasCommit(root, commit) {
  try {
    gitIn(root)('cat-file', '-e', `${commit}^{commit}`);
    return true;
  } catch {
    return false;
  }
}

/** The runtime files at `commit`; refuses a set with no modules or a module without declarations. */
function committedFiles(root, commit) {
  const git = gitIn(root);
  const files = new Map();
  for (const { dir, suffix } of SOURCES) {
    let listing = '';
    try {
      listing = git('ls-tree', '-z', `${commit}:${dir}`).toString();
    } catch {
      continue;
    }
    for (const entry of listing.split('\0').filter(Boolean)) {
      const tab = entry.indexOf('\t');
      const name = entry.slice(tab + 1);
      if (!name.endsWith(suffix)) continue;
      const [mode, , object] = entry.slice(0, tab).split(' ');
      if (mode !== '100644' && mode !== '100755') throw new Error(`${dir}/${name} at ${commit} is not a regular file`);
      files.set(name, git('cat-file', 'blob', object));
    }
  }
  const modules = [...files.keys()].filter((name) => name.endsWith('.mjs'));
  const undeclared = modules.filter((name) => !files.has(name.replace(/\.mjs$/, '.d.mts')));
  const orphans = [...files.keys()].filter((name) => name.endsWith('.d.mts') && !files.has(name.replace(/\.d\.mts$/, '.mjs')));
  if (modules.length === 0 || undeclared.length > 0 || orphans.length > 0) {
    throw new Error(`Starter commit ${commit.slice(0, 9)} has ${modules.length} modules; no declaration for [${undeclared.join(', ')}], no module for [${orphans.join(', ')}]. Nothing was copied.`);
  }
  return files;
}

function localDigests(into, manifest) {
  if (!existsSync(into)) return {};
  return Object.fromEntries(readdirSync(into, { withFileTypes: true })
    .filter((entry) => entry.isFile() && join(into, entry.name) !== manifest)
    .map((entry) => entry.name).sort()
    .map((name) => [name, digest(readFileSync(join(into, name)))]));
}

const mismatches = (expected, actual) => [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
  .sort().filter((name) => expected[name] !== actual[name]);

function write({ into, manifest, script, from, cwd }) {
  const commit = starterHead(from);
  if (!commit) throw new Error(`No vanilla-web-starter Git checkout at ${from}; pass --from <starter>.`);
  const files = committedFiles(from, commit);
  mkdirSync(into, { recursive: true });
  for (const name of Object.keys(localDigests(into, manifest))) if (!files.has(name)) rmSync(join(into, name));
  for (const [name, bytes] of files) writeFileSync(join(into, name), bytes);
  const record = {
    upstream: 'vanilla-web-starter',
    sources: SOURCES.map(({ dir, suffix }) => `${dir}/*${suffix}`),
    commit,
    files: Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)).map(([name, bytes]) => [name, digest(bytes)])),
  };
  if (script) {
    const bytes = gitIn(from)('show', `${commit}:${SELF}`);
    mkdirSync(dirname(script), { recursive: true });
    writeFileSync(script, bytes);
    record.script = { path: relative(cwd, script), sha256: digest(bytes) };
  }
  mkdirSync(dirname(manifest), { recursive: true });
  writeFileSync(manifest, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`${NAME} copied ${files.size} files from vanilla-web-starter ${commit.slice(0, 9)} into ${relative(cwd, into) || '.'}.`);
}

function check({ into, manifest, from, cwd }) {
  if (!existsSync(manifest)) throw new Error(`Missing ${relative(cwd, manifest)}. Run the --write command.`);
  const record = JSON.parse(readFileSync(manifest, 'utf8'));
  const expected = record.files ?? {};
  const actual = localDigests(into, manifest);
  if (Object.keys(expected).length === 0) throw new Error(`${relative(cwd, manifest)} lists no files.`);
  const errors = mismatches(expected, actual).map((name) => `copy: ${name}`);
  if (record.script) {
    const path = resolve(cwd, record.script.path);
    const found = existsSync(path) ? digest(readFileSync(path)) : 'missing';
    if (found !== record.script.sha256) errors.push(`script: ${record.script.path}`);
  }
  if (typeof record.commit !== 'string' || !/^[a-f0-9]{40}$/.test(record.commit)) {
    errors.push('manifest: commit');
  } else if (starterHead(from) && hasCommit(from, record.commit)) {
    const pinned = Object.fromEntries([...committedFiles(from, record.commit)].map(([name, bytes]) => [name, digest(bytes)]));
    errors.push(...mismatches(pinned, expected).map((name) => `pinned commit: ${name}`));
  }
  if (errors.length > 0) {
    throw new Error(`The copy in ${relative(cwd, into)} does not match ${basename(manifest)} (${errors.join(', ')}). Never edit the copy: change the starter, then run --write.`);
  }
  console.log(`${NAME} ${Object.keys(actual).length} files in ${relative(cwd, into)} match vanilla-web-starter ${record.commit.slice(0, 9)}.`);
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.mode === 'write') write(options);
  else check(options);
} catch (error) {
  console.error(`${NAME} ${error.message}`);
  process.exit(1);
}
