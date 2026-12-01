#!/usr/bin/env node
/**
 * Counts, per owner, the imports of library modules that are not published entries (packages/reploid/package.json exports):
 * the surface the library cannot change without changing its hosts. The record only shrinks. verify-layers.js refuses a
 * count above it, and one below it until the record is lowered with `node scripts/deep-library-imports.js --write`, which
 * never raises a count. A new importer uses a published entry, or the library publishes one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEEP_IMPORT_OWNERS = Object.freeze(['server', 'apps/poolday', 'self', 'shared']);
const SCHEMA = 'reploid.deep-library-imports/v1', RECORD = 'scripts/deep-library-imports.json', MIRROR = 'shared/vendor/reploid/';

/** A counter over one scan: `add(sourceFile, targetFile)` with repository-relative paths, then `counts()`. */
export function createDeepImportCounter(entries) {
  const published = new Set(entries), found = new Map(DEEP_IMPORT_OWNERS.map(owner => [owner, new Set()]));
  return {
    add(source, target) {
      const owner = DEEP_IMPORT_OWNERS.find(root => source.startsWith(root + '/'));
      if (!owner || source.startsWith(MIRROR) || !target.startsWith(MIRROR) || published.has('src/' + target.slice(MIRROR.length))) return;
      found.get(owner).add(`${source} -> ${target}`);
    },
    counts: () => Object.fromEntries([...found].map(([owner, edges]) => [owner, edges.size]))
  };
}

export const publishedEntries = manifest => Object.values(manifest.exports).map(value => (typeof value === 'string' ? value : value.import))
  .filter(Boolean).map(value => value.replace(/^\.\//, ''));

/** Violations of `record.counts` by `counts`: growth, and shrinkage that the record does not show yet. */
export function findDeepImportViolations(counts, record) {
  if (record?.schema !== SCHEMA || Object.keys(record.counts ?? {}).join() !== DEEP_IMPORT_OWNERS.join()) {
    return [{ source: RECORD, reason: `the record must count ${DEEP_IMPORT_OWNERS.join(', ')} under ${SCHEMA}` }];
  }
  return DEEP_IMPORT_OWNERS.filter(owner => counts[owner] !== record.counts[owner]).map(owner => ({ source: owner, recorded: record.counts[owner], found: counts[owner],
    reason: counts[owner] > record.counts[owner] ? 'imports of unpublished library modules only shrink: use a published entry of packages/reploid'
      : 'fewer imports of unpublished library modules than recorded: run node scripts/deep-library-imports.js --write' }));
}

export const readDeepImportRecord = repoRoot => JSON.parse(fs.readFileSync(path.join(repoRoot, RECORD), 'utf8'));

async function main(args) {
  if (args.some(arg => arg !== '--write')) throw new Error('Usage: deep-library-imports.js [--write]');
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  // verify-layers.js imports this module, so it is loaded here, after both have been evaluated.
  const { countRepositoryDeepImports } = await import('./verify-layers.js');
  const counts = countRepositoryDeepImports(repoRoot), record = readDeepImportRecord(repoRoot);
  if (args.includes('--write')) {
    record.counts = Object.fromEntries(DEEP_IMPORT_OWNERS.map(owner => [owner, Math.min(counts[owner], record.counts[owner])]));
    fs.writeFileSync(path.join(repoRoot, RECORD), JSON.stringify(record, null, 2) + '\n');
  }
  const violations = findDeepImportViolations(counts, record);
  console.log(JSON.stringify({ counts, violations }, null, 2));
  if (violations.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
