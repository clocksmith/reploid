#!/usr/bin/env node
/**
 * Generates the deterministic byte manifest for the Firebase-served browser tree.
 */

import { promises as fs } from 'fs';
import { buildProductEntry } from './build-product-entry.js';
import { buildDiscoverability } from './build-discoverability.js';
import { synchronizeInventory } from './build-module-inventory.js';
import { synchronizeVfsManifest } from './build-vfs-manifest.js';
import { buildHostingFileSet, resolveBrowserTree } from './hosting-file-set.js';

import {
  BROWSER_BUNDLE_DESCRIPTOR_PATH,
  buildBrowserBundleManifest,
  validateBrowserBundleManifest
} from '../apps/poolday/pool/browser-release-identity.js';

const checkOnly = process.argv.includes('--check');

async function main() {
  const initialTree = await resolveBrowserTree();
  await buildProductEntry({ checkOnly, tree: initialTree });
  // robots.txt, sitemap.xml and llms.txt describe the stamped pages, so they follow the product entry.
  await buildDiscoverability({ checkOnly, tree: initialTree });
  const tree = checkOnly ? initialTree : await resolveBrowserTree();
  // Hash the emitted product bytes before syncing inventories and hashing the bundle descriptor.
  await synchronizeInventory({ tree, checkOnly });
  await synchronizeVfsManifest({ tree, checkOnly });
  const files = await buildHostingFileSet({ tree });
  const OUTPUT_PATH = tree.writable(BROWSER_BUNDLE_DESCRIPTOR_PATH);
  const entries = await Promise.all(files.filter(file => file !== BROWSER_BUNDLE_DESCRIPTOR_PATH)
    .map(async file => ({ path: file, bytes: new Uint8Array(await tree.read(file)) })));
  if (checkOnly) {
    let existing;
    try {
      existing = JSON.parse(await fs.readFile(OUTPUT_PATH, 'utf8'));
    } catch {
      throw new Error(`browser bundle manifest is missing or invalid: ${OUTPUT_PATH}`);
    }
    const validation = await validateBrowserBundleManifest(existing, { entries });
    if (!validation.ok) {
      throw new Error(`browser bundle manifest is stale: ${validation.reasons.join('; ')}`);
    }
    console.log(`[browser-bundle] ${entries.length} served files match ${existing.bundleHash}`);
    return;
  }
  const manifest = await buildBrowserBundleManifest(entries);
  await fs.writeFile(OUTPUT_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`[browser-bundle] Wrote ${OUTPUT_PATH} with ${entries.length} served files as ${manifest.bundleHash}`);
}

main().catch((error) => {
  console.error(`[browser-bundle] ${error.message}`);
  process.exit(1);
});
