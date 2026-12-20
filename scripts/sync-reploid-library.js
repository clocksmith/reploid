#!/usr/bin/env node
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assetName = /\.(?:js|json)$/;

/** The packages the browser tree serves a copy of: the library, and each package that runs an engine for it. */
const LIBRARY = Object.freeze({ source: 'packages/reploid', output: 'shared/vendor/reploid' });
export const SERVED_PACKAGES = Object.freeze([LIBRARY,
  Object.freeze({ source: 'packages/engine-doppler', output: 'shared/vendor/engine-doppler' })]);

/** A page resolves no package names, so a served copy names the library's entry by its path in the served library copy. */
export function serveLibraryImports(source, { file, output, library }) {
  return source.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])(@reploid\/core(?:\/[^'"\n]+)?)\2/g, (match, lead, quote, name) => {
    const entry = library.exports['.' + name.slice(library.name.length)], target = typeof entry === 'string' ? entry : entry?.import;
    if (!target) throw new Error(`${file} imports ${name}, which the library does not publish`);
    const relative = path.posix.relative(path.posix.dirname(path.posix.join(output, file)), path.posix.join(LIBRARY.output, target.replace(/^\.\/src\//, '')));
    return lead + quote + relative + quote;
  });
}

export async function syncReploidLibrary({ root = repoRoot, check = false } = {}) {
  const library = JSON.parse(await readFile(path.join(root, LIBRARY.source, 'package.json'), 'utf8'));
  let count = 0;
  for (const served of SERVED_PACKAGES) count += await syncPackage({ root, check, library, ...served });
  return count;
}

async function syncPackage({ root, check, library, source, output }) {
  const packageRoot = path.join(root, source);
  const sourceRoot = path.join(packageRoot, 'src');
  const outputRoot = path.join(root, output);
  const manifest = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
  const assets = new Map();
  const records = [];

  async function collect(relative = '') {
    const entries = await readdir(path.join(sourceRoot, relative), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = path.join(relative, entry.name);
      if (entry.isDirectory()) { await collect(name); continue; }
      if (!entry.isFile() || !assetName.test(entry.name)) continue;
      const file = name.split(path.sep).join('/');
      let bytes = await readFile(path.join(sourceRoot, name));
      if (source !== LIBRARY.source && name.endsWith('.js')) bytes = Buffer.from(serveLibraryImports(bytes.toString('utf8'), { file, output, library }));
      assets.set(name, bytes);
      records.push({ path: file, bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex') });
    }
  }
  await collect();
  assets.set('package-assets.json', Buffer.from(JSON.stringify({
    schema: 'reploid.application-library-assets/v1', package: manifest.name,
    version: manifest.version, exports: manifest.exports, files: records
  }, null, 2) + '\n'));

  // The copy carries the two package fields bundlers and Node read, so an unused module is left out of a bundle here too.
  assets.set('package.json', Buffer.from(JSON.stringify({ type: manifest.type, sideEffects: manifest.sideEffects }, null, 2) + '\n'));

  if (check) {
    const differences = [];
    async function inspect(relative = '') {
      let entries;
      try { entries = await readdir(path.join(outputRoot, relative), { withFileTypes: true }); }
      catch (error) { if (error.code === 'ENOENT') return; throw error; }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const name = path.join(relative, entry.name);
        if (entry.isDirectory()) { await inspect(name); continue; }
        if (!assets.has(name)) differences.push(`unexpected: ${name}`);
        else if (!entry.isFile()) differences.push(`not a regular file: ${name}`);
      }
    }
    await inspect();
    for (const [name, expected] of assets) {
      try {
        if (!(await readFile(path.join(outputRoot, name))).equals(expected)) {
          differences.push(`changed: ${name}`);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        differences.push(`missing: ${name}`);
      }
    }
    if (differences.length) {
      throw new Error(`Application library assets are stale:\n${differences.join('\n')}\n`
        + 'Run npm run sync:library; inspect unexpected files before removing them.');
    }
  } else {
    async function prune(relative = '') {
      let entries;
      try { entries = await readdir(path.join(outputRoot, relative), { withFileTypes: true }); }
      catch (error) { if (error.code === 'ENOENT') return; throw error; }
      for (const entry of entries) {
        const name = path.join(relative, entry.name);
        if (entry.isDirectory()) {
          await prune(name);
          const remaining = await readdir(path.join(outputRoot, name));
          if (remaining.length === 0) await rm(path.join(outputRoot, name), { recursive: true, force: true });
        } else if (!assets.has(name)) {
          await rm(path.join(outputRoot, name), { force: true });
        }
      }
    }
    await prune();
    for (const [name, bytes] of assets) {
      const target = path.join(outputRoot, name);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
  }
  return records.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--check')) throw new Error('Usage: sync-reploid-library.js [--check]');
  const check = args.includes('--check');
  const count = await syncReploidLibrary({ check });
  process.stdout.write(`${check ? 'Verified' : 'Generated'} application library assets: ${count} files\n`);
}
