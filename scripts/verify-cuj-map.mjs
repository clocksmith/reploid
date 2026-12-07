#!/usr/bin/env node
/**
 * Enforces an exact 1:1 bijection between `docs/status/playwright-cuj-map.json`
 * and `tests/e2e/*.spec.js`, and ensures UI config and CUJ/claim registries
 * only reference canonical CUJ specs that exist on disk. Specs and the public-page runner cite
 * catalogue entries (docs/critical-user-journeys.md) by ID; every journey, shared check and
 * network scenario is covered by a spec or listed in `uncovered` with a reason.
 *
 *   node scripts/verify-cuj-map.mjs [ROOT]
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOGUE_PATH, parseJourneyCatalogue } from './verify-reploid-critical-user-journeys.js';

const SCHEMA = 'reploid/playwright-cuj-map/v1';
const ID_PATTERN = /^CUJ-\d{2}$/;
const SPEC_PATTERN = /^tests\/e2e\/cuj-\d{2}-[a-z0-9-]+\.spec\.js$/;
const LEGACY_SPEC_PATTERN = /tests\/e2e\/[^"'`\s)]+\.spec\.js/g;
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readJson(filePath, label, errors) {
  if (!existsSync(filePath)) {
    errors.push(`Missing ${label}: ${filePath}`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    errors.push(`Invalid JSON in ${label}: ${error.message}`);
    return null;
  }
}

function validateEntry(entry, index, root, seenIds, seenSpecs, errors) {
  if (!entry || typeof entry !== 'object') {
    errors.push(`cujSpecs[${index}] must be an object`);
    return;
  }
  if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
    errors.push(`cujSpecs[${index}].id invalid: ${String(entry.id)}`);
  } else if (seenIds.has(entry.id)) {
    errors.push(`Duplicate CUJ id: ${entry.id}`);
  } else {
    seenIds.add(entry.id);
  }
  if (typeof entry.spec !== 'string' || !SPEC_PATTERN.test(entry.spec)) {
    errors.push(`cujSpecs[${index}].spec invalid: ${String(entry.spec)}`);
  } else if (seenSpecs.has(entry.spec)) {
    errors.push(`Duplicate CUJ spec: ${entry.spec}`);
  } else {
    seenSpecs.add(entry.spec);
    if (!existsSync(path.join(root, entry.spec))) {
      errors.push(`Missing mapped spec on disk: ${entry.spec}`);
    }
  }
  if (typeof entry.title !== 'string' || entry.title.trim().length === 0) {
    errors.push(`cujSpecs[${index}].title must be non-empty`);
  }
  if (typeof entry.ui !== 'boolean') {
    errors.push(`cujSpecs[${index}].ui must be boolean`);
  }
  if (!Array.isArray(entry.covers) || entry.covers.length === 0) {
    errors.push(`cujSpecs[${index}].covers must be non-empty`);
  }
}

// A reference is a current entry ID, optionally with a criterion number: CHAT-01 or CHAT-01#3.
export function checkJourneyReference(reference, catalogue, label) {
  const match = typeof reference === 'string' ? reference.match(/^([A-Z]+-\d{2})(?:#(\d+))?$/) : null;
  if (!match) return [`${label} is not a journey reference: ${String(reference)}`];
  const [, id, criterion] = match;
  const entry = catalogue.entries.get(id);
  if (!entry) {
    const retired = catalogue.retired.get(id);
    return [retired ? `${label} cites retired ${id}; cite ${retired.now}` : `${label} cites unknown journey ${id}`];
  }
  if (entry.kind === 'release') return [`${label} cites the release checklist item ${id}; cite the journeys it covers`];
  if (criterion && (Number(criterion) < 1 || Number(criterion) > entry.criteria)) {
    return [`${label} cites ${id} criterion ${criterion}, but ${id} has ${entry.criteria} criteria`];
  }
  return [];
}

function loadCatalogue(root) {
  const cataloguePath = path.join(root, CATALOGUE_PATH);
  return existsSync(cataloguePath) ? parseJourneyCatalogue(readFileSync(cataloguePath, 'utf8')) : null;
}

function coveredBySpecs(mapDoc, catalogue, errors) {
  const covered = new Set();
  for (const entry of mapDoc.cujSpecs) {
    for (const reference of Array.isArray(entry?.covers) ? entry.covers : []) {
      const problems = checkJourneyReference(reference, catalogue, `${entry.id} covers`);
      errors.push(...problems);
      if (!problems.length) covered.add(reference.split('#')[0]);
    }
  }
  return covered;
}

function listedUncovered(mapDoc, catalogue, covered, errors) {
  const uncovered = new Set();
  for (const [index, row] of (mapDoc.uncovered ?? []).entries()) {
    errors.push(...checkJourneyReference(row?.id, catalogue, `uncovered[${index}]`));
    if (typeof row?.reason !== 'string' || !row.reason.trim()) errors.push(`uncovered[${index}] requires a reason`);
    if (covered.has(row?.id)) errors.push(`uncovered[${index}] ${row.id} is covered by a spec; remove it from uncovered`);
    uncovered.add(row?.id);
  }
  return uncovered;
}

function checkRunnerReferences(root, catalogue, errors) {
  const runnerPath = 'skills/public-journeys/journeys.json';
  if (!existsSync(path.join(root, runnerPath))) return;
  const runner = readJson(path.join(root, runnerPath), runnerPath, errors);
  for (const procedure of runner?.journeys ?? []) {
    if (!procedure.journeys?.length) errors.push(`${runnerPath} ${procedure.id} must cite catalogue journeys`);
    const references = [...(procedure.journeys ?? []), ...(procedure.steps ?? []).flatMap(step => step?.checks ?? [])];
    for (const reference of references) errors.push(...checkJourneyReference(reference, catalogue, `${runnerPath} ${procedure.id}`));
  }
}

function checkCatalogueReferences(root, mapDoc, errors) {
  const catalogue = loadCatalogue(root);
  if (!catalogue) return; // Fixture roots without a catalogue check only the spec mapping.
  const covered = coveredBySpecs(mapDoc, catalogue, errors);
  const uncovered = listedUncovered(mapDoc, catalogue, covered, errors);
  for (const entry of catalogue.entries.values()) {
    if (entry.kind === 'release' || covered.has(entry.id) || uncovered.has(entry.id)) continue;
    errors.push(`${entry.id} is covered by no spec; map it or list it in uncovered with a reason`);
  }
  checkRunnerReferences(root, catalogue, errors);
}

function listDiskSpecs(root, errors) {
  const e2eDir = path.join(root, 'tests/e2e');
  if (!existsSync(e2eDir)) {
    errors.push('Missing tests/e2e directory');
    return new Set();
  }
  const files = readdirSync(e2eDir).filter((name) => name.endsWith('.spec.js')).sort();
  return new Set(files.map((name) => `tests/e2e/${name}`));
}

function checkUiConfig(root, cujSpecs, errors) {
  const uiConfigPath = path.join(root, 'tests/playwright.ui.config.js');
  if (!existsSync(uiConfigPath)) return;
  const text = readFileSync(uiConfigPath, 'utf8');
  const configured = new Set([...text.matchAll(/cuj-\d{2}-[a-z0-9-]+\.spec\.js/g)].map((m) => `tests/e2e/${m[0]}`));
  for (const entry of cujSpecs) {
    const listed = configured.has(entry.spec);
    if (entry.ui && !listed) errors.push(`UI spec missing from tests/playwright.ui.config.js: ${entry.spec}`);
    if (!entry.ui && listed) errors.push(`Non-UI spec listed in tests/playwright.ui.config.js: ${entry.spec}`);
  }
}

function checkPlaywrightConfigs(root, seenSpecs, errors) {
  const testsDir = path.join(root, 'tests');
  if (!existsSync(testsDir)) return;
  const configs = readdirSync(testsDir).filter((name) => /^.*playwright.*\.config\.js$/.test(name)).sort();
  for (const configFile of configs) {
    const text = readFileSync(path.join(testsDir, configFile), 'utf8');
    for (const match of text.matchAll(/['"`](?:tests\/e2e\/)?([a-z0-9-]+\.spec\.js)['"`]/g)) {
      const spec = `tests/e2e/${match[1]}`;
      if (!seenSpecs.has(spec)) errors.push(`Non-CUJ spec reference in tests/${configFile}: ${spec}`);
    }
  }
}

function collectRegistrySpecs(root, relPath, fieldName, errors) {
  const doc = readJson(path.join(root, relPath), relPath, errors);
  if (!doc) return [];
  const rows = doc.journeys ?? doc.entries ?? [];
  const found = [];
  for (const row of rows) {
    const paths = Array.isArray(row?.[fieldName]) ? row[fieldName] : [];
    for (const candidate of paths) {
      if (typeof candidate !== 'string') continue;
      const matches = candidate.match(LEGACY_SPEC_PATTERN) ?? [];
      for (const spec of matches) found.push({ relPath, spec });
    }
  }
  return found;
}

export function validateCujMap(root = DEFAULT_ROOT) {
  const errors = [];
  const mapPath = path.join(root, 'docs/status/playwright-cuj-map.json');
  const mapDoc = readJson(mapPath, 'docs/status/playwright-cuj-map.json', errors);
  if (!mapDoc) return errors;
  if (mapDoc.schema !== SCHEMA) errors.push(`Unexpected schema: ${String(mapDoc.schema)}`);
  if (!Array.isArray(mapDoc.cujSpecs) || mapDoc.cujSpecs.length === 0) {
    errors.push('cujSpecs must be a non-empty array');
    return errors;
  }

  const seenIds = new Set();
  const seenSpecs = new Set();
  mapDoc.cujSpecs.forEach((entry, index) => validateEntry(entry, index, root, seenIds, seenSpecs, errors));

  const diskSpecs = listDiskSpecs(root, errors);
  for (const spec of diskSpecs) {
    if (!seenSpecs.has(spec)) errors.push(`Unmapped spec in tests/e2e: ${spec}`);
  }
  for (const spec of seenSpecs) {
    if (!diskSpecs.has(spec)) errors.push(`Mapped spec missing from tests/e2e: ${spec}`);
  }

  checkCatalogueReferences(root, mapDoc, errors);
  checkUiConfig(root, mapDoc.cujSpecs, errors);
  checkPlaywrightConfigs(root, seenSpecs, errors);

  const refs = [
    ...collectRegistrySpecs(root, 'docs/status/zero-critical-user-journeys.json', 'testPaths', errors),
    ...collectRegistrySpecs(root, 'docs/status/x-critical-user-journeys.json', 'testPaths', errors),
    ...collectRegistrySpecs(root, 'docs/status/surface-claim-index.json', 'evidencePaths', errors),
  ];
  for (const { relPath, spec } of refs) {
    if (!seenSpecs.has(spec)) errors.push(`Non-CUJ spec reference in ${relPath}: ${spec}`);
    else if (!existsSync(path.join(root, spec))) errors.push(`Missing spec referenced in ${relPath}: ${spec}`);
  }
  return errors;
}

const NON_UI_PATH_PREFIXES = ['tests/unit/', 'tests/scripts/', 'experiments/'];
const SHARED_UI_PATH_PREFIXES = [
  'apps/poolday/styles/',
  'packages/poolday-ui/',
  'apps/poolday-ui/src/app/',
  'shared/vendor/reploid/chat/',
  'server/',
];
const SHARED_UI_EXACT_PATHS = new Set([
  'package.json',
  'package-lock.json',
  'tests/playwright.ui.config.js',
  'docs/status/playwright-cuj-map.json',
  'apps/poolday/index.html',
  'apps/poolday/pool-entry.html',
  'apps/poolday/host/chat-session.js',
  'apps/poolday/host/decisions/conversation-controller.js',
]);
const CUJ_PATH_RULES = [
  {
    spec: 'cuj-01-first-visit-and-mesh.spec.js',
    prefixes: [
      'apps/poolday/host/circle-invites',
      'apps/poolday/host/guest-join',
      'apps/poolday/host/owner-pairing',
    ],
  },
  {
    spec: 'cuj-02-ask-and-models.spec.js',
    prefixes: [
      'apps/poolday/host/send-intents',
      'apps/poolday/host/decisions/model-',
      'apps/poolday/host/decisions/privacy-',
      'apps/poolday/host/decisions/prompt-disclosure',
      'apps/poolday-ui/src/features/chat/',
    ],
  },
  {
    spec: 'cuj-03-recovery-and-history.spec.js',
    prefixes: [
      'apps/poolday/host/chat-history',
      'apps/poolday/host/decisions/threads',
      'apps/poolday/host/decisions/context-budget',
      'apps/poolday-ui/src/features/settings/',
    ],
  },
  {
    spec: 'cuj-04-contribute.spec.js',
    prefixes: [
      'apps/poolday/host/decisions/computers',
      'apps/poolday/host/provider-contribution',
      'apps/poolday-ui/src/features/contribute/',
      'apps/poolday-ui/src/features/computers/',
    ],
  },
  {
    spec: 'cuj-07-credits-and-settlement.spec.js',
    prefixes: [
      'apps/poolday/host/fleet-account',
      'apps/poolday/pool/settlement',
      'apps/poolday-ui/src/features/credits/',
    ],
  },
];

function normalizeChangedPath(rawPath) {
  return String(rawPath || '').trim().replaceAll('\\', '/').replace(/^\.\//, '');
}

function classifyUiPath(filePath, bySpecPath) {
  const mapped = bySpecPath.get(filePath);
  if (mapped) {
    return mapped.ui
      ? { specs: [path.basename(mapped.spec)], reason: `direct-spec:${path.basename(mapped.spec)}`, full: false }
      : { specs: [], reason: 'non-ui-spec', full: false };
  }
  if (SHARED_UI_EXACT_PATHS.has(filePath) || SHARED_UI_PATH_PREFIXES.some((prefix) => filePath.startsWith(prefix))) {
    return { specs: [], reason: `shared-surface:${filePath}`, full: true };
  }
  if (filePath.endsWith('.md') || filePath.startsWith('docs/') || NON_UI_PATH_PREFIXES.some((prefix) => filePath.startsWith(prefix))) {
    return { specs: [], reason: 'non-ui', full: false };
  }
  const cujMatch = CUJ_PATH_RULES.filter((rule) => rule.prefixes.some((prefix) => filePath.startsWith(prefix)));
  if (cujMatch.length > 0) {
    return { specs: cujMatch.map((rule) => rule.spec), reason: `cuj-owner:${cujMatch[0].spec}`, full: false };
  }
  return { specs: [], reason: `unclassified:${filePath}`, full: true };
}

/**
 * Shadow diff selector for `REPLOID_UI_E2E_SPECS`: fails open to all UI CUJ
 * specs for shared surfaces or unclassified paths, narrows only for bounded
 * single-CUJ ownership, and skips UI E2E for docs/unit-only changes.
 */
export function selectCujSpecsForPaths(changedPaths, root = DEFAULT_ROOT) {
  const errors = [];
  const mapDoc = readJson(path.join(root, 'docs/status/playwright-cuj-map.json'), 'docs/status/playwright-cuj-map.json', errors);
  if (!mapDoc || !Array.isArray(mapDoc.cujSpecs)) {
    throw new Error(errors[0] || 'Unable to load docs/status/playwright-cuj-map.json');
  }
  const allUiSpecs = mapDoc.cujSpecs.filter((entry) => entry.ui).map((entry) => path.basename(entry.spec));
  const bySpecPath = new Map(mapDoc.cujSpecs.map((entry) => [entry.spec, entry]));
  const normalized = [...new Set((changedPaths || []).map(normalizeChangedPath).filter(Boolean))];
  const selected = new Set();
  const reasons = [];
  let full = false;

  for (const filePath of normalized) {
    const match = classifyUiPath(filePath, bySpecPath);
    for (const spec of match.specs) selected.add(spec);
    if (match.full) full = true;
    reasons.push({ path: filePath, reason: match.reason });
  }

  const specs = full ? allUiSpecs : allUiSpecs.filter((spec) => selected.has(spec));
  const scope = full ? 'full' : specs.length > 0 ? 'targeted' : 'none';
  return {
    scope,
    specs,
    env: specs.length > 0 ? `REPLOID_UI_E2E_SPECS=${specs.join(',')}` : '',
    reasons,
  };
}

function parseSelectArgs(argv) {
  let root = DEFAULT_ROOT;
  let files = null;
  let base = null;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--select') continue;
    if (arg === '--json') json = true;
    else if (arg === '--files') {
      const value = argv[++index];
      if (value === undefined) throw new Error('--files requires a comma-separated list');
      files = value.split(',');
    } else if (arg === '--base') {
      const value = argv[++index];
      if (value === undefined) throw new Error('--base requires a git ref');
      base = value;
    } else if (arg === '--root') {
      const value = argv[++index];
      if (value === undefined) throw new Error('--root requires a path');
      root = path.resolve(value);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (files === null) {
    const ref = base || 'HEAD';
    const diffOut = execFileSync('git', ['-C', root, 'diff', '--name-only', ref], { encoding: 'utf8' });
    const untrackedOut = base ? '' : execFileSync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' });
    files = `${diffOut}\n${untrackedOut}`.split(/\r?\n/);
  }
  return { root, files, json };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes('--select')) {
    const { root, files, json } = parseSelectArgs(process.argv.slice(2));
    const selection = selectCujSpecsForPaths(files, root);
    if (json) console.log(JSON.stringify(selection, null, 2));
    else console.log(`[verify:cuj-map:select] scope=${selection.scope} ${selection.env || '(no UI E2E needed)'}`);
  } else {
    const targetRoot = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_ROOT;
    const errors = validateCujMap(targetRoot);
    if (errors.length > 0) {
      console.error(`[verify:cuj-map] FAILED:\n- ${errors.join('\n- ')}`);
      process.exitCode = 1;
    } else {
      const mapDoc = JSON.parse(readFileSync(path.join(targetRoot, 'docs/status/playwright-cuj-map.json'), 'utf8'));
      console.log(`[verify:cuj-map] OK (${mapDoc.cujSpecs.length} CUJ specs 1:1 matched)`);
    }
  }
}
