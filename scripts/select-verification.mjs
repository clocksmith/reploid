#!/usr/bin/env node
/**
 * Shadow-mode verification selector built on `docs/status/playwright-cuj-map.json`.
 * Computes which static/unit gates always run and which CUJ E2E specs would run vs. skip
 * for a given set of changed paths, without skipping any test execution.
 *
 *   node scripts/select-verification.mjs [--base origin/main] [--files a,b] [--json]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALWAYS_RUN = Object.freeze(['verify:cuj-map', 'verify:poolday-ui', 'test:poolday-ui']);

const UI_RULES = [
  { prefix: 'apps/poolday/host/decisions/conversation-controller.js', match: 'ui-all', reason: 'conversation controller affects UI journeys' },
  { prefix: 'apps/poolday/host/send-intents.js', specs: ['tests/e2e/cuj-02-ask-and-models.spec.js'], reason: 'send-intent queue affects CUJ-02' },
  { prefix: 'apps/poolday/styles/', match: 'ui-all', reason: 'shared Poolday styles affect UI journeys' },
  { prefix: 'apps/poolday-ui/', match: 'ui-all', reason: 'Poolday UI shell affects UI journeys' },
  { prefix: 'packages/poolday-ui/', match: 'ui-all', reason: 'Poolday UI primitives affect UI journeys' },
  { prefix: 'apps/poolday/index.html', match: 'ui-all', reason: 'Poolday entrypoint affects UI journeys' },
  { prefix: 'apps/poolday/pool-entry.html', match: 'ui-all', reason: 'Poolday entry affects UI journeys' },
];

const DOC_ONLY_PREFIXES = ['docs/', 'README.md', 'AGENTS.md', 'CHANGELOG.md'];

function normalizePath(file) {
  return String(file || '').trim().replace(/^\.\//, '');
}

function readChangedFilesFromGit(root, baseRef) {
  const tracked = execFileSync('git', ['diff', '--name-only', baseRef], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  return [...new Set([...tracked, ...untracked].map(normalizePath))];
}

/** Select shadow-mode verification targets from changed repository files. */
export function selectVerification({ root = DEFAULT_ROOT, files = [] } = {}) {
  const mapDoc = JSON.parse(readFileSync(path.join(root, 'docs/status/playwright-cuj-map.json'), 'utf8'));
  const allSpecs = mapDoc.cujSpecs.map(entry => entry.spec);
  const uiSpecs = mapDoc.cujSpecs.filter(entry => entry.ui).map(entry => entry.spec);
  const specSet = new Set(allSpecs);
  const normalized = [...new Set(files.map(normalizePath).filter(Boolean))];

  if (normalized.length === 0) {
    return {
      mode: 'shadow',
      alwaysRun: [...ALWAYS_RUN],
      files: [],
      wouldRun: [...uiSpecs],
      wouldSkip: allSpecs.filter(spec => !uiSpecs.includes(spec)),
      fallbackToAll: false,
      reasons: ['no changed files supplied; defaulted to mapped UI CUJ specs'],
    };
  }

  const wouldRun = new Set();
  const reasons = new Set();
  let fallbackToAll = false;

  for (const file of normalized) {
    if (specSet.has(file)) {
      wouldRun.add(file);
      reasons.add(`direct spec edit: ${file}`);
      continue;
    }
    if (DOC_ONLY_PREFIXES.some(prefix => file === prefix || file.startsWith(prefix)) && !file.endsWith('.json')) {
      reasons.add(`docs-only edit: ${file}`);
      continue;
    }
    if (file.startsWith('tests/unit/')) {
      reasons.add(`unit test edit covered by alwaysRun gates: ${file}`);
      continue;
    }
    const rule = UI_RULES.find(candidate => file === candidate.prefix || file.startsWith(candidate.prefix));
    if (rule) {
      reasons.add(`${rule.reason}: ${file}`);
      if (rule.match === 'ui-all') uiSpecs.forEach(spec => wouldRun.add(spec));
      else rule.specs.forEach(spec => wouldRun.add(spec));
      continue;
    }
    fallbackToAll = true;
    reasons.add(`conservative full E2E fallback for shared/unmapped change: ${file}`);
  }

  if (fallbackToAll) {
    allSpecs.forEach(spec => wouldRun.add(spec));
  }

  const runList = allSpecs.filter(spec => wouldRun.has(spec));
  const skipList = fallbackToAll ? [] : allSpecs.filter(spec => !wouldRun.has(spec));

  return {
    mode: 'shadow',
    alwaysRun: [...ALWAYS_RUN],
    files: normalized,
    wouldRun: runList,
    wouldSkip: skipList,
    fallbackToAll,
    reasons: [...reasons],
  };
}

function parseCli(argv) {
  let base = 'HEAD';
  let files = null;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--base') base = argv[++i] || 'HEAD';
    else if (arg === '--files') files = (argv[++i] || '').split(',').filter(Boolean);
  }
  return { base, files, json };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { base, files, json } = parseCli(process.argv.slice(2));
  const resolvedFiles = files ?? readChangedFilesFromGit(DEFAULT_ROOT, base);
  const selection = selectVerification({ root: DEFAULT_ROOT, files: resolvedFiles });
  if (json) {
    process.stdout.write(`${JSON.stringify(selection, null, 2)}\n`);
  } else {
    process.stdout.write(
      `shadow selector (${selection.files.length} changed file(s), fallbackToAll=${selection.fallbackToAll})\n` +
      `  alwaysRun: ${selection.alwaysRun.join(', ')}\n` +
      `  wouldRun (${selection.wouldRun.length}): ${selection.wouldRun.join(', ') || 'none'}\n` +
      `  wouldSkip (${selection.wouldSkip.length}): ${selection.wouldSkip.join(', ') || 'none'}\n`
    );
  }
}
