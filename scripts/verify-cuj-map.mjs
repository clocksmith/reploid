#!/usr/bin/env node
/**
 * Enforces an exact 1:1 bijection between `docs/status/playwright-cuj-map.json`
 * and `tests/e2e/*.spec.js`, and ensures UI config and CUJ/claim registries
 * only reference canonical CUJ specs that exist on disk.
 *
 *   node scripts/verify-cuj-map.mjs [ROOT]
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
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
