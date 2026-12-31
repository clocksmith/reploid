#!/usr/bin/env node
/** Project maintained blueprint declarations; generated output is never authority. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { buildInventory } from './build-module-inventory.js';
import { resolveBrowserTree } from './hosting-file-set.js';
import { writeGeneratedRegistry } from './generated-registry-output.js';
import { toBrowserSourcePath } from './browser-tree-paths.js';

const filename = fileURLToPath(import.meta.url);
const SELF_DIR = path.resolve(path.dirname(filename), '../self');

function parseBlueprint(content, id, file) {
  const record = JSON.parse(content);
  if (record?.schema !== 'reploid.blueprint/v1' || record.id !== id
    || typeof record.title !== 'string' || !record.title.trim() || !Array.isArray(record.sections)) {
    throw new Error(file + ': invalid blueprint schema, title, sections or ID');
  }
  for (const key of ['verified', 'planned', 'files', 'formerPaths']) {
    const items = record[key];
    if (!Array.isArray(items) || items.some(item => typeof item !== 'string' || !item.trim())
      || new Set(items).size !== items.length) {
      throw new Error(file + ': expected unique paths in ' + key);
    }
  }
  return record;
}

function assertStatusMatchesArtifacts(status, verified, planned, file) {
  if (status === 'Implemented' && (!verified.length || planned.length)) {
    throw new Error(file + ': Implemented needs a verified artifact and no planned one');
  }
  if (status === 'In-Progress' && !verified.length) throw new Error(file + ': In-Progress needs a verified artifact');
  if (status === 'Proposed' && verified.length) throw new Error(file + ': Proposed cannot list a verified artifact');
}

export async function buildBlueprintRegistry({ selfDir = SELF_DIR, inventory } = {}) {
  const tree = await resolveBrowserTree(selfDir === SELF_DIR ? {} : { selfDir });
  const source = inventory || await buildInventory({ tree });
  const sourcePaths = new Set(source.modules.map((entry) => entry.path));
  const blueprintDir = path.join(selfDir, 'blueprints');
  const declarations = [];
  const owners = new Map();
  const ids = new Set();
  for (const file of (await fs.readdir(blueprintDir)).sort()) {
    const id = file.match(/^(0x[0-9A-Fa-f]{6})-.*\.json$/)?.[1];
    if (!id) continue;
    if (ids.has(id.toLowerCase())) throw new Error('Duplicate blueprint ID: ' + id);
    ids.add(id.toLowerCase());
    const content = await fs.readFile(path.join(blueprintDir, file), 'utf8');
    const { classification, status, title, files, verified, planned } = parseBlueprint(content, id, file);
    if (classification !== 'Canonical Full Specification') {
      throw new Error(file + ': numbered blueprints must be maintained canonical specifications');
    }
    if (!['Implemented', 'In-Progress', 'Proposed'].includes(status)) throw new Error(file + ': unknown implementation status');
    for (const owned of files) {
      const relative = toBrowserSourcePath(owned);
      if (relative.startsWith('/') || relative.split('/').some((part) => !part || part === '.' || part === '..') || relative.includes('\\')) {
        throw new Error(file + ': invalid owned path: ' + owned);
      }
      const exists = owned.endsWith('.js') ? sourcePaths.has(owned)
        : tree.has(relative);
      if (!exists) throw new Error(file + ': owned source does not exist: ' + owned);
      if (owners.has(owned)) throw new Error('Duplicate owner for ' + owned + ': ' + owners.get(owned) + ' and ' + id);
      owners.set(owned, id);
    }
    for (const artifact of verified) {
      // /self/<path> names the browser file served at <path>, whichever source root holds it.
      const browserPath = artifact.startsWith('/self/') ? artifact.slice('/self/'.length) : null;
      const target = path.join(path.dirname(selfDir), artifact.replace(/^\//, ''));
      if (!(browserPath && tree.has(browserPath)) && !await fs.stat(target).then(() => true, () => false)) {
        throw new Error(file + ': verified artifact does not exist: ' + artifact);
      }
    }
    assertStatusMatchesArtifacts(status, verified, planned, file);
    declarations.push({
      id, file, files: files.sort(), title,
      status,
      verified: verified.length,
      planned: planned.length
    });
  }
  const registry = {
    version: 1,
    features: declarations.filter((entry) => entry.files.some((file) => file.endsWith('.js'))).map((entry) => ({
      id: entry.id,
      name: entry.file.replace(/^0x[0-9A-Fa-f]{6}-/, '').replace(/\.json$/, ''),
      status: 'active',
      blueprints: [{ id: entry.id, path: 'blueprints/' + entry.file }],
      files: entry.files.filter((file) => file.endsWith('.js'))
    }))
  };
  return { registry, declarations };
}

export function renderBlueprintInventory(declarations) {
  const counts = new Map();
  for (const entry of declarations) counts.set(entry.status, (counts.get(entry.status) || 0) + 1);
  return JSON.stringify({
    schema: 'reploid.blueprint-inventory/v1',
    counts: Object.fromEntries(counts),
    entries: declarations.map(({ files, ...record }) => ({ ...record, owned: files.length }))
  }, null, 2) + '\n';
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--check')) throw new Error('Usage: build-blueprint-registry.js [--check]');
  const { registry, declarations } = await buildBlueprintRegistry();
  const registryPath = path.join(SELF_DIR, 'config/blueprint-registry.json');
  const inventoryPath = path.join(SELF_DIR, 'blueprints/canonical-inventory.json');
  const inventory = renderBlueprintInventory(declarations);
  if (args.includes('--check')) {
    const { generatedAt, ...existing } = JSON.parse(await fs.readFile(registryPath, 'utf8'));
    if (!isDeepStrictEqual(existing, registry)) throw new Error('Blueprint registry is stale');
    if (await fs.readFile(inventoryPath, 'utf8') !== inventory) throw new Error('Blueprint inventory is stale');
    console.log('[blueprint-registry] ' + declarations.length + ' declarations and ' + registry.features.length + ' executable owners are current');
    return;
  }
  const changed = await writeGeneratedRegistry(registryPath, registry);
  let previous;
  try { previous = await fs.readFile(inventoryPath, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (previous !== inventory) await fs.writeFile(inventoryPath, inventory, 'utf8');
  console.log('[blueprint-registry] ' + (changed ? 'Wrote' : 'Unchanged') + ' registry: ' + registry.features.length + ' executable owners, ' + declarations.length + ' declarations');
}

if (process.argv[1] && path.resolve(process.argv[1]) === filename) main().catch((error) => {
  console.error('[blueprint-registry]', error.message);
  process.exitCode = 1;
});
