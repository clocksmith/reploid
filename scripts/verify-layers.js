#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { browserModuleReferences } from '../server/browser-module-references.js';
import { SURFACE_INTENTS } from '../self/config/surface-intents.js';
import { serverLibraryCopyAllowed, serverLibraryImportAllowed, SERVER_LIBRARY_BOUNDARY, SERVER_LIBRARY_COPY } from './server-library-imports.js';
import { createDeepImportCounter, findDeepImportViolations, publishedEntries, readDeepImportRecord } from './deep-library-imports.js';
import { BROWSER_ROOTS, resolveServedFile, servedPathOf } from '../server/browser-roots.js';
import enginePackage from '../packages/engine-doppler/package.json' with { type: 'json' };

const ENGINE_PACKAGE = 'packages/engine-doppler/src', ENGINE_COPY = 'self/vendor/engine-doppler/';
const SOURCE_ROOTS = ['packages/reploid/src', ENGINE_PACKAGE, 'self/core', 'self/pool', 'self/host', 'self/lab',
  'self/providers', 'self/ui', 'self/config', 'self/infrastructure', 'self/capabilities', 'server', 'self'];
const forbidden = {
  'self/pool': ['self/ui', 'server'], 'self/core': ['self/ui', 'server'],
  'self/ui': ['server'], server: ['self/core', 'self/ui'],
  'self/providers': ['self/ui', 'server']
};
const SETTLEMENT = 'packages/reploid/src/settlement/';
// Paths that keep exporting settlement names for existing importers; everything else uses the package's entry.
const SETTLEMENT_COMPATIBILITY = ['mesh/settlement-terms.js', 'mesh/partitions/partition-attempt-evidence.js', 'mesh/operation-envelope.js']
  .map(name => 'packages/reploid/src/' + name);
const SETTLEMENT_DEPENDENCIES = [SETTLEMENT, 'packages/reploid/src/artifacts/', 'packages/reploid/src/contracts/',
  // K is published in the receiver policy the stages enforce; data only.
  'packages/reploid/src/mesh/partitions/partition-receiver-policy.json'];
/** The checkers an outsider runs. They recompute settlement from the documents, never through the code that signs it. */
export const INDEPENDENT_VERIFIERS = Object.freeze(['independent/replay.js', 'verify-records.js', 'outsider-package-verify.mjs',
  'outsider-records-inputs.mjs', 'outsider-records-verify.mjs', 'outsider-result-compare.mjs'].map(name => 'scripts/settlement/' + name));
const ENGINE_ENTRIES = new Set(publishedEntries(enginePackage).map(entry => entry.slice('src/'.length)));
const posix = value => value.split(path.sep).join('/');
export function classifyLayer(value) {
  const normalized = posix(value).replace(/^\.\//, '');
  return SOURCE_ROOTS.find(root => normalized === root || normalized.startsWith(root + '/')) || null;
}
const walk = (node, visit) => {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(item => walk(item, visit));
    else if (value?.type) walk(value, visit);
  }
};
export function moduleEdges(source) {
  return browserModuleReferences(source).map(reference => ({ specifier: reference.value,
    expression: reference.expression, dynamic: reference.dynamic }));
}
export const extractModuleSpecifiers = source => [...new Set(moduleEdges(source).map(edge => edge.specifier).filter(Boolean))];
const resolveEdge = (root, file, specifier) => {
  if (specifier.startsWith('.')) return path.resolve(path.dirname(file), specifier);
  if (specifier.startsWith('/')) return resolveServedFile(specifier, { repoRoot: root });
  return null;
};
/**
 * Layers are named by browser path: a file in any browser source root is classified
 * as self/<served path>, wherever its root, so owners keep their layer rules.
 */
export const toLayerPath = value => {
  const normalized = posix(value).replace(/^\.\//, '');
  const served = servedPathOf(normalized);
  return served === null || normalized.startsWith('self/') ? normalized : `self/${served}`;
};
export function findLayerViolations({ repoRoot, sourcePath, source, edges = moduleEdges(source) }) {
  const relative = toLayerPath(path.relative(repoRoot, sourcePath)), sourceLayer = classifyLayer(relative);
  if (!sourceLayer) return [];
  return edges.flatMap(({ specifier }) => {
    if (!specifier) return [];
    const resolved = resolveEdge(repoRoot, sourcePath, specifier);
    const target = resolved ? toLayerPath(path.relative(repoRoot, resolved)) : specifier;
    const targetLayer = classifyLayer(target);
    let reason = null;
    if (resolved && posix(path.relative(repoRoot, resolved)).startsWith('tests/')) reason = 'production code does not load tests, their fixtures or helpers';
    if (sourceLayer === 'server' && resolved) {
      const physical = posix(path.relative(repoRoot, resolved));
      if (!serverLibraryImportAllowed(physical)) reason = SERVER_LIBRARY_BOUNDARY;
      if (!serverLibraryCopyAllowed(physical)) reason = SERVER_LIBRARY_COPY;
      if (physical.startsWith('self/') && !physical.startsWith('self/shared/')) {
        reason = 'hosted services consume substrate contracts only through self/shared';
      }
      if (physical.startsWith('apps/poolday/')
        && !/^apps\/poolday\/(config|host|pool|infrastructure)\//.test(physical)) {
        reason = 'hosted services compose Poolday contracts and host adapters, never product presentation';
      }
    }
    if (sourceLayer === 'server' && resolved && posix(path.relative(repoRoot, resolved)).startsWith('shared/providers/')) {
      reason = 'native hosts must use shared execution ports, not the browser tab host\'s providers';
    }
    if (sourceLayer === 'packages/reploid/src' && !(resolved && target.startsWith('packages/reploid/src/'))) {
      reason = 'library must remain independent of engines, host and Node services';
    }
    if (sourceLayer === ENGINE_PACKAGE && (resolved ? !target.startsWith(ENGINE_PACKAGE + '/') : !/^(?:@reploid\/core(?:\/|$)|dopplerx$)/.test(specifier))) {
      reason = 'an engine package uses the published library and its engine, nothing else';
    }
    if (target.startsWith(ENGINE_COPY) && !relative.startsWith(ENGINE_COPY) && !ENGINE_ENTRIES.has(target.slice(ENGINE_COPY.length))) {
      reason = 'an engine package is imported through its published entries';
    }
    if (forbidden[sourceLayer]?.includes(targetLayer)) reason = 'forbidden layer dependency';
    if (/packages\/reploid\/src\/agent\/(task-strategy|lab-strategy(?:-[a-z-]+)?)\.js$/.test(relative)
      && /\/(lifecycle|cancellation|tool-dispatch)\.js$/.test(target)) reason = 'strategies must use the execution engine';
    if (relative.startsWith('packages/reploid/src/transport/') && /\/(adapters|agent|chat|mesh|improvement)\//.test(target)) reason = 'transport cannot own execution or application policy';
    if (relative.startsWith('packages/reploid/src/chat/') && target.startsWith('packages/reploid/src/mesh/')) {
      reason = 'chat consumes shared wire contracts, not mesh execution implementations';
    }
    if (relative.startsWith(SETTLEMENT) && resolved && !SETTLEMENT_DEPENDENCIES.some(allowed => target.startsWith(allowed))) {
      reason = 'settlement depends only on artifacts and contracts';
    }
    if (sourceLayer === 'packages/reploid/src' && !relative.startsWith(SETTLEMENT) && target.startsWith(SETTLEMENT)
      && target !== SETTLEMENT + 'index.js' && !SETTLEMENT_COMPATIBILITY.includes(relative)) {
      reason = 'settlement is imported through its entry, settlement/index.js';
    }
    const partitionRoot = 'packages/reploid/src/mesh/partitions/';
    const partitionDependencies = {
      'partition-discovery.js': [partitionRoot + 'partition-contract.js', 'packages/reploid/src/transport/partition-data-channel.js'],
      'partition-placement.js': [partitionRoot + 'partition-contract.js'],
      'partition-reservations.js': [partitionRoot + 'partition-contract.js']
    };
    const partitionOwner = relative.startsWith(partitionRoot) ? relative.slice(partitionRoot.length) : null;
    if (partitionOwner in partitionDependencies && !partitionDependencies[partitionOwner].includes(target)) {
      reason = 'discovery, placement and reservation owners must remain independent';
    }
    if (relative === 'self/host/chat-session.js' && target.startsWith('self/providers/')) {
      reason = 'chat session must adapt execution through its execution port';
    }
    if (target === 'self/host/chat-execution.js' && !posix(path.relative(repoRoot, sourcePath)).startsWith('shared/host/')) {
      reason = 'an app runs requests through the tab host\'s client API (shared/host/tab-inference.js), not its executor';
    }
    if (['self/host/chat-view.js', 'self/host/readonly-view.js', 'self/host/model-providers.js'].includes(relative)
      && !['self/host/computer-records.js', 'self/host/model-providers.js', 'self/vendor/reploid/contracts/computer-records.js'].includes(target)) {
      reason = 'conversation projections must remain independent of runtime owners';
    }
    if (/^self\/host\/chat-[^/]+\.js$/.test(relative) && target.startsWith('self/vendor/reploid/chat/')
      && target !== 'self/vendor/reploid/chat/index.js') reason = 'chat hosts must use the public chat entry';
    return reason ? [{ source: relative, sourceLayer, specifier, target, targetLayer, reason }] : [];
  });
}
/** An independent verifier imports Node built-ins and other independent verifiers, and nothing else. */
export function findIndependentVerifierViolations(relative, source) {
  if (!INDEPENDENT_VERIFIERS.includes(relative)) return [];
  return extractModuleSpecifiers(source).filter(specifier => !specifier.startsWith('node:')
    && !INDEPENDENT_VERIFIERS.includes(path.posix.join(path.posix.dirname(relative), specifier)))
    .map(specifier => ({ source: relative, specifier, reason: 'an independent settlement verifier imports only Node and other independent verifiers' }));
}
function filesUnder(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.name === 'node_modules' || entry.name === 'vendor') return [];
    return entry.isDirectory() ? filesUnder(file) : entry.isFile() && entry.name.endsWith('.js') ? [file] : [];
  });
}
export function findCycles(graph) {
  const visiting = new Set(), done = new Set(), stack = [], cycles = [];
  const visit = node => {
    if (visiting.has(node)) { cycles.push([...stack.slice(stack.indexOf(node)), node]); return; }
    if (done.has(node)) return;
    visiting.add(node); stack.push(node);
    for (const target of graph.get(node) || []) if (graph.has(target)) visit(target);
    stack.pop(); visiting.delete(node); done.add(node);
  };
  for (const node of graph.keys()) visit(node);
  return cycles;
}
export function findRequiredModuleLeaks(surface, modules) {
  const seen = new Set(), leaks = [];
  const visit = (id, chain) => {
    if (seen.has(id)) return;
    seen.add(id);
    if (surface.absentModules.includes(id)) leaks.push([...chain, id]);
    for (const dependency of modules[id]?.dependencies || []) {
      if (!dependency.optional) visit(dependency.id, [...chain, id]);
    }
  };
  for (const id of surface.requiredModules) visit(id, []);
  return leaks;
}
export function findExecutionOwnerViolations(relative, source) {
  const errors = [];
  const adapter = /packages\/reploid\/src\/agent\/(runtime|legacy-loop)\.js$/.test(relative);
  const strategy = /packages\/reploid\/src\/agent\/(task-strategy|lab-strategy(?:-[a-z-]+)?)\.js$/.test(relative);
  if (!adapter && !strategy) return errors;
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  if (adapter && tree.body.some(node => !['ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) || !node.source)) {
    errors.push({ source: relative, reason: 'compatibility entries must only forward exports' });
  }
  walk(tree, node => {
    if (strategy && node.type === 'CallExpression' && node.callee.type === 'Identifier'
      && ['setTimeout', 'clearTimeout', 'createAttemptLifecycle', 'dispatchTool', 'executeTurns'].includes(node.callee.name)) {
      errors.push({ source: relative, reason: `execution engine owns ${node.callee.name}` });
    }
  });
  return errors;
}
export function validateArchitectureExceptions(exceptions, repoRoot) {
  const violations = [];
  for (const kind of ['loaders', 'cycles']) {
    if (!Array.isArray(exceptions[kind])) {
      violations.push({ source: 'scripts/architecture-exceptions.json', reason: `${kind} must be an array` });
      continue;
    }
    for (const entry of exceptions[kind]) {
      if (!entry || typeof entry !== 'object') {
        violations.push({ source: 'scripts/architecture-exceptions.json', reason: 'exception must be an object' });
        continue;
      }
      const fields = kind === 'loaders' ? ['source', 'expression', 'owner', 'contract', 'removalCondition'] : ['owner', 'contract', 'removalCondition'];
      const missing = fields.filter(field => typeof entry[field] !== 'string' || !entry[field].trim());
      if (missing.length) violations.push({ source: entry.source || 'scripts/architecture-exceptions.json', reason: `exception requires ${missing.join(', ')}` });
      if (typeof entry.owner === 'string' && entry.owner.trim()) {
        const owner = path.resolve(repoRoot, entry.owner.split('#')[0]);
        if (!owner.startsWith(path.resolve(repoRoot) + path.sep) || !fs.existsSync(owner) || !fs.statSync(owner).isFile()) {
          violations.push({ source: entry.source, reason: `exception owner does not exist inside repository: ${entry.owner}` });
        }
      }
      if (kind === 'cycles' && (!Array.isArray(entry.path) || entry.path.length < 2)) {
        violations.push({ source: 'scripts/architecture-exceptions.json', reason: 'cycle exception requires a dependency path' });
      }
    }
  }
  return violations;
}

/** Deep library imports of every production module, by owner (deep-library-imports.js). */
export function countRepositoryDeepImports(repoRoot, sources = null) {
  const counter = createDeepImportCounter(publishedEntries(JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages/reploid/package.json'), 'utf8'))));
  const files = sources ?? [...BROWSER_ROOTS, 'server'].flatMap(root => filesUnder(path.join(repoRoot, root)))
    .filter(file => !toLayerPath(path.relative(repoRoot, file)).startsWith('self/ui/react/'))
    .map(file => ({ file, edges: moduleEdges(fs.readFileSync(file, 'utf8')) }));
  for (const { file, edges } of files) for (const { specifier } of edges) {
    const target = specifier && resolveEdge(repoRoot, file, specifier);
    if (target) counter.add(posix(path.relative(repoRoot, file)), posix(path.relative(repoRoot, target)));
  }
  return counter.counts();
}

export function verifyRepositoryLayers(repoRoot, { checkDelivery: verifyDelivery = true } = {}) {
  const violations = [], graph = new Map(), sources = [];
  const exceptionsFile = path.join(repoRoot, 'scripts/architecture-exceptions.json');
  const exceptions = fs.existsSync(exceptionsFile) ? JSON.parse(fs.readFileSync(exceptionsFile, 'utf8')) : { loaders: [], cycles: [] };
  violations.push(...validateArchitectureExceptions(exceptions, repoRoot));
  for (const sourceRoot of ['packages/reploid/src', ENGINE_PACKAGE, ...BROWSER_ROOTS, 'server']) for (const file of filesUnder(path.join(repoRoot, sourceRoot))) {
    const relative = toLayerPath(path.relative(repoRoot, file));
    // Inspect canonical inputs, not minified copies of their loader expressions. The React
    // entries (ui/react/*.js) are built from apps/poolday-ui, whose sources
    // scripts/check-poolday-ui-boundaries.mjs checks, and from host modules inspected here;
    // the CLI separately rebuilds them in memory and checks their bytes.
    if (relative.startsWith('self/ui/react/')) continue;
    const source = fs.readFileSync(file, 'utf8');
    let edges;
    try {
      edges = moduleEdges(source);
      violations.push(...findExecutionOwnerViolations(relative, source));
      violations.push(...findLayerViolations({ repoRoot, sourcePath: file, source, edges }));
    } catch (error) {
      violations.push({ source: relative, reason: `dependency references could not be parsed: ${error.message}` });
      continue;
    }
    sources.push({ file, edges });
    graph.set(relative, edges.filter(edge => edge.specifier).map(edge => resolveEdge(repoRoot, file, edge.specifier))
      .filter(Boolean).map(target => toLayerPath(path.relative(repoRoot, target))));
    for (const edge of edges.filter(edge => !edge.specifier)) {
      if (!exceptions.loaders.some(entry => entry.source === relative && entry.expression === edge.expression && entry.owner && entry.contract)) {
        violations.push({ source: relative, reason: 'undeclared dynamic loader', expression: edge.expression });
      }
    }
  }
  violations.push(...findDeepImportViolations(countRepositoryDeepImports(repoRoot, sources), readDeepImportRecord(repoRoot)));
  for (const verifier of INDEPENDENT_VERIFIERS) {
    const file = path.join(repoRoot, verifier);
    if (fs.existsSync(file)) violations.push(...findIndependentVerifierViolations(verifier, fs.readFileSync(file, 'utf8')));
  }
  for (const cycle of findCycles(graph)) {
    if (!exceptions.cycles.some(entry => entry.owner && entry.contract && JSON.stringify(entry.path) === JSON.stringify(cycle))) {
      violations.push({ source: cycle[0], reason: 'dependency cycle', cycle });
    }
  }
  const sourceRoot = path.join(repoRoot, 'packages/reploid/src'), deliveryRoot = path.join(repoRoot, 'shared/vendor/reploid');
  const checkDelivery = (directory, relative = '') => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const name = path.join(relative, entry.name), file = path.join(directory, entry.name);
      if (entry.isDirectory()) checkDelivery(file, name);
      else if (/\.(js|json)$/.test(entry.name)) {
        const delivery = path.join(deliveryRoot, name);
        if (!fs.existsSync(delivery) || !fs.readFileSync(file).equals(fs.readFileSync(delivery))) {
          violations.push({ source: posix(path.relative(repoRoot, delivery)), reason: 'generated delivery differs from canonical source' });
        }
      }
    }
  };
  if (verifyDelivery) checkDelivery(sourceRoot);
  const checkOrphans = (directory, relative = '') => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const name = path.join(relative, entry.name), file = path.join(directory, entry.name);
      if (entry.isDirectory()) checkOrphans(file, name);
      else if (/\.(js|json|ts)$/.test(entry.name) && !['package-assets.json', 'package.json'].includes(name)
        && (!/\.(js|json)$/.test(entry.name) || !fs.existsSync(path.join(sourceRoot, name)))) {
        violations.push({ source: posix(path.relative(repoRoot, file)), reason: 'generated delivery has no canonical source' });
      }
    }
  };
  if (verifyDelivery) checkOrphans(deliveryRoot);
  return violations;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--source-only')) throw Error('Usage: verify-layers.js [--source-only]');
  const sourceOnly = args.includes('--source-only');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const violations = verifyRepositoryLayers(root, { checkDelivery: !sourceOnly });
  try {
    if (!sourceOnly) {
      const { buildProductEntry } = await import('./build-product-entry.js');
      await buildProductEntry({ checkOnly: true });
    }
  }
  catch (error) { violations.push({ source: 'self/ui/react/app.js', reason: error.message }); }
  const { findBoundaryViolations } = await import('./verify-browser-boundaries.js');
  violations.push(...await findBoundaryViolations({ repoRoot: root }));
  const registry = JSON.parse(fs.readFileSync(resolveServedFile('config/module-registry.json'), 'utf8'));
  for (const chain of findRequiredModuleLeaks(SURFACE_INTENTS.zero, registry.modules)) {
    violations.push({ source: 'self/config/module-registry.json', reason: 'optional X capability is required by Zero', chain });
  }
  if (violations.length) { console.error(JSON.stringify(violations, null, 2)); process.exitCode = 1; }
  else console.log(sourceOnly ? 'Source layer, ownership boundary, loader and cycle verification passed.'
    : 'Layer, ownership boundary, loader, cycle and canonical delivery verification passed.');
}
