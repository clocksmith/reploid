#!/usr/bin/env node
/**
 * Only an engine adapter may load Doppler (INTENT.md, Nodes). This check fails when
 *   - a file outside ADAPTERS names a `dopplerx` module in an import, import() or resolve(), or
 *   - a file outside ADAPTERS reads a browser URL of a Doppler module and is not in the frozen list, or
 *   - the frozen list names a file that no longer does, so the list only shrinks.
 *
 * Usage: node scripts/verify-engine-boundary.mjs [--write]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECORD = 'scripts/engine-boundary.json';
export const ADAPTERS = Object.freeze(['server/engine/doppler.js', 'server/engine/doppler-gpu-needs.js',
  'shared/engine/doppler-loader.js', 'shared/engine/doppler-page.js', 'shared/engine/doppler-pool-loader.js', 'packages/engine-doppler/src/index.js']);
const MODULE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bresolve\(\s*)(['"])dopplerx(?:\/[^'"\n]*)?\1/;
// Any constant or global that names where Doppler is served, whatever its prefix.
const BROWSER_URL = /DOPPLER_[A-Z_]*(?:URL|BASE_PATH__)(?![A-Za-z0-9_])/;
const SKIPPED = /^shared\/vendor\/|\/react\/|\.d\.ts$/;

/** `{ modules, browserUrls }`: files outside the adapters that load Doppler, from `[file, text]` pairs. */
export function engineBoundary(files) {
  const outside = files.filter(([file]) => !ADAPTERS.includes(file) && !SKIPPED.test(file));
  const matching = pattern => outside.filter(([, text]) => pattern.test(text)).map(([file]) => file).sort();
  return { modules: matching(MODULE), browserUrls: matching(BROWSER_URL) };
}

/** Problems between what was found and the frozen browser list; empty when they agree. */
export function compareEngineBoundary({ modules, browserUrls }, frozen) {
  return [
    ...modules.map(file => `${file} loads dopplerx directly; use the engine interface`),
    ...browserUrls.filter(file => !frozen.includes(file)).map(file => `${file} is a new user of a Doppler browser URL; use the engine interface`),
    ...frozen.filter(file => !browserUrls.includes(file)).map(file => `${file} no longer uses a Doppler browser URL; remove it from ${RECORD}`)
  ];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const names = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', 'apps', 'packages/engine-doppler/src', 'packages/reploid/src', 'self', 'server', 'shared'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(name => /\.(?:m?js|ts|html)$/.test(name));
  const read = name => { try { return readFileSync(path.join(ROOT, name), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; } };
  const found = engineBoundary(names.map(name => [name, read(name)]));
  if (process.argv.includes('--write')) {
    writeFileSync(path.join(ROOT, RECORD), JSON.stringify({
      note: 'Files that still name where Doppler is served in the browser instead of using the engine interface. Move one and delete its line; never add one.',
      browserUrls: found.browserUrls
    }, null, 2) + '\n');
    console.log(`[engine-boundary] wrote ${found.browserUrls.length} browser files`);
  } else {
    const problems = compareEngineBoundary(found, JSON.parse(readFileSync(path.join(ROOT, RECORD), 'utf8')).browserUrls);
    if (problems.length) {
      console.error(problems.map(line => `[engine-boundary] ${line}`).join('\n'));
      process.exit(1);
    }
    console.log(`[engine-boundary] no direct dopplerx imports; ${found.browserUrls.length} frozen Doppler URL users`);
  }
}
