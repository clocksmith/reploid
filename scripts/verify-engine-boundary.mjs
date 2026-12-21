#!/usr/bin/env node
/**
 * Only an engine adapter may load Doppler (INTENT.md, Nodes). This check fails when
 *   - a file outside ADAPTERS names a `dopplerx` module in an import, import() or resolve(), or
 *   - a file outside ADAPTERS and ADDRESSES reads a browser URL of a Doppler module and is not in the frozen list, or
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
// The engine's address rule and addresses: they may name where Doppler is served, and may not load it.
export const ADDRESSES = Object.freeze(['server/engine/doppler-deployment.js', 'shared/engine/doppler-asset-base.js',
  'shared/engine/doppler-urls.js']);
// Old paths that images saved from reploid@0.2.14 still import by name. Each may forward, by name and without an alias,
// from each listed engine file, and of addresses only those listed; any other use of an address in the file still counts.
export const FORWARDS = Object.freeze({
  'shared/config/doppler-asset-base.js': { '../engine/doppler-asset-base.js': ['DOPPLER_BROWSER_RELEASE_BASE_URL'] },
  'shared/config/doppler-local-models.js': { '../engine/doppler-asset-base.js': [], '../engine/doppler-urls.js': ['DOPPLER_KERNEL_BASE_URL',
    'DOPPLER_MODULE_URL', 'DOPPLER_PARTITIONS_MODULE_URL', 'DOPPLER_STORAGE_TOOLING_URL', 'DOPPLER_TOOLING_URL', 'DOPPLER_TRAINING_URL'] }
});
const FORWARD = /^export\s*\{([^}]*)\}\s*from\s*(['"])([^'"\n]+)\2;?/gm;
// Only the adapters and address owners read the browser address leaves; any other import, re-export or dynamic import of
// one counts, named or whole, except the forwards FORWARDS allows.
const ADDRESS_LEAF = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"`])[^'"`\n]*engine\/doppler-(?:urls|asset-base)\.js\1/;
const MODULE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bresolve\(\s*)(['"])dopplerx(?:\/[^'"\n]*)?\1/;
// Any constant or global that names where Doppler is served, whatever its prefix.
const BROWSER_URL = /DOPPLER_[A-Z_]*(?:URL|BASE_PATH__)(?![A-Za-z0-9_])/;
const SKIPPED = /^shared\/vendor\/|\/react\/|\.d\.ts$/;

/** `text` without the forwarding statements FORWARDS allows `file`. */
export function withoutForwards(file, text) {
  const allowed = FORWARDS[file];
  if (!allowed) return text;
  return text.replace(FORWARD, (statement, list, quote, from) => {
    const names = list.split(',').map(name => name.trim()).filter(Boolean);
    const plain = names.every(name => /^[A-Za-z_$][\w$]*$/.test(name));
    const addresses = Object.hasOwn(allowed, from) ? allowed[from] : null;
    return addresses && plain && names.filter(name => BROWSER_URL.test(name)).every(name => addresses.includes(name)) ? '' : statement;
  });
}

/** `{ modules, browserUrls }`: files outside the adapters that load Doppler, from `[file, text]` pairs. */
export function engineBoundary(files) {
  const outside = files.filter(([file]) => !ADAPTERS.includes(file) && !SKIPPED.test(file));
  const modules = outside.filter(([, text]) => MODULE.test(text)).map(([file]) => file).sort();
  const browserUrls = outside.filter(([file, text]) => !ADDRESSES.includes(file)
    && [BROWSER_URL, ADDRESS_LEAF].some(pattern => pattern.test(withoutForwards(file, text))))
    .map(([file]) => file).sort();
  return { modules, browserUrls };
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
