#!/usr/bin/env node
/**
 * Generates config/vfs-manifest.json, the files Zero and X hydrate into their VFS: the served browser tree without the
 * Poolday product's own files. Poolday and Zero / X have separate authority, so the agent's VFS never holds product code.
 */

import { promises as fs } from 'fs';
import { pathToFileURL } from 'node:url';
import { toCanonicalBrowserPath } from './browser-tree-paths.js';
import { buildHostingFileSet, resolveBrowserTree } from './hosting-file-set.js';

const OUTPUT_SERVED_PATH = 'config/vfs-manifest.json';
const POOLDAY_ROOT = 'apps/poolday';

/** True for a served file the agent's VFS holds: every served file except the Poolday product's own. */
export const isVfsFile = (tree, served) => tree.owner?.(served) !== POOLDAY_ROOT;

/** Generate or verify `config/vfs-manifest.json` from the active browser tree. */
export async function synchronizeVfsManifest({ tree = null, checkOnly = false } = {}) {
  const activeTree = tree ?? await resolveBrowserTree();
  const files = (await buildHostingFileSet({ tree: activeTree })).filter(name => isVfsFile(activeTree, name));
  const relFiles = files.map(toCanonicalBrowserPath);
  const outputRel = toCanonicalBrowserPath(OUTPUT_SERVED_PATH);
  const outputPath = activeTree.writable(OUTPUT_SERVED_PATH);
  if (!relFiles.includes(outputRel)) {
    relFiles.push(outputRel);
  }
  relFiles.sort();

  const text = JSON.stringify({ version: 1, files: relFiles }, null, 2) + '\n';
  if (checkOnly) {
    if (await fs.readFile(outputPath, 'utf8') !== text) throw new Error('VFS manifest is stale');
    console.log(`[vfs-manifest] ${relFiles.length} served paths are current`);
    return relFiles;
  }
  await fs.writeFile(outputPath, text, 'utf8');
  console.log(`[vfs-manifest] Wrote ${outputPath}`);
  return relFiles;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  synchronizeVfsManifest({ checkOnly: process.argv.includes('--check') }).catch((err) => {
    console.error('[vfs-manifest] Failed to build manifest');
    console.error(err);
    process.exit(1);
  });
}
