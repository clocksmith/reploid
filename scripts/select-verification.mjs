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
  {
    prefix: 'apps/poolday/host/decisions/conversation-controller.js',
    match: 'ui-all',
    unitTests: [
      'tests/unit/poolday-conversation-controller.test.js',
      'tests/unit/canonical-composer-admission.test.js',
      'tests/unit/chat-dom-ownership.test.js',
      'tests/unit/conversation-attachments.test.js',
    ],
    reason: 'conversation controller affects UI journeys',
  },
  {
    prefix: 'apps/poolday/host/send-intents.js',
    specs: ['tests/e2e/cuj-02-ask-and-models.spec.js'],
    unitTests: ['tests/unit/send-intent.test.js'],
    reason: 'send-intent queue affects CUJ-02',
  },
  { prefix: 'apps/poolday/styles/', match: 'ui-all', unitTests: ['tests/unit/poolday-ui-checks.test.js'], reason: 'shared Poolday styles affect UI journeys' },
  { prefix: 'apps/poolday-ui/', match: 'ui-all', unitTests: ['tests/unit/poolday-ui-checks.test.js'], reason: 'Poolday UI shell affects UI journeys' },
  { prefix: 'packages/poolday-ui/', match: 'ui-all', unitTests: ['tests/unit/poolday-ui-checks.test.js'], reason: 'Poolday UI primitives affect UI journeys' },
  { prefix: 'apps/poolday/index.html', match: 'ui-all', unitTests: ['tests/unit/poolday-ui-checks.test.js'], reason: 'Poolday entrypoint affects UI journeys' },
  { prefix: 'apps/poolday/pool-entry.html', match: 'ui-all', unitTests: ['tests/unit/poolday-ui-checks.test.js'], reason: 'Poolday entry affects UI journeys' },
];

const FAST_PATH_RULES = [
  { prefix: 'extensions/web-search/', unitTests: ['tests/unit/browser-search.test.js'], reason: 'browser-search extension unit tests' },
  { prefix: 'scripts/select-verification.mjs', unitTests: ['tests/unit/select-verification.test.js'], reason: 'verification selector logic' },
  { prefix: 'scripts/run-selected-verification.mjs', unitTests: ['tests/unit/select-verification.test.js'], reason: 'verification runner logic' },
];

const DOC_ONLY_PREFIXES = ['docs/', 'README.md', 'AGENTS.md', 'CHANGELOG.md'];
const UNIT_OR_INTEGRATION_TEST_RE = /^tests\/(unit|integration)\/.+\.test\.(js|ts|mjs)$/;

function normalizePath(file) {
  return String(file || '').trim().replace(/^\.\//, '');
}

function resolveDiffBase(root, baseRef) {
  if (baseRef && !/^0+$/.test(baseRef)) return baseRef;
  try {
    execFileSync('git', ['rev-parse', '--verify', 'HEAD~1'], { cwd: root, stdio: 'ignore' });
    return 'HEAD~1';
  } catch {
    // Single-commit shallow checkouts have no parent commit; diff against HEAD instead.
    return 'HEAD';
  }
}

/** Return unique repository-relative changed files, excluding untracked local experiments. */
export function readChangedFilesFromGit(root = DEFAULT_ROOT, baseRef = 'HEAD') {
  const target = resolveDiffBase(root, baseRef);
  const tracked = execFileSync('git', ['diff', '--name-only', target], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  return [...new Set([...tracked, ...untracked].map(normalizePath).filter(file => file && !file.startsWith('experiments/')))];
}

function readCujMap(root) {
  const mapDoc = JSON.parse(readFileSync(path.join(root, 'docs/status/playwright-cuj-map.json'), 'utf8'));
  const allSpecs = mapDoc.cujSpecs.map(entry => entry.spec);
  const uiSpecs = mapDoc.cujSpecs.filter(entry => entry.ui).map(entry => entry.spec);
  return { allSpecs, uiSpecs, specSet: new Set(allSpecs) };
}

function classifyChangedFile(file, { specSet, uiSpecs }) {
  if (specSet.has(file)) {
    return { fallbackToAll: false, specs: [file], unitTests: [], reason: `direct spec edit: ${file}` };
  }
  if (DOC_ONLY_PREFIXES.some(prefix => file === prefix || file.startsWith(prefix)) && !file.endsWith('.json')) {
    return { fallbackToAll: false, specs: [], unitTests: [], reason: `docs-only edit: ${file}` };
  }
  if (UNIT_OR_INTEGRATION_TEST_RE.test(file)) {
    return { fallbackToAll: false, specs: [], unitTests: [file], reason: `direct test edit: ${file}` };
  }
  if (file.startsWith('tests/unit/')) {
    return { fallbackToAll: false, specs: [], unitTests: [], reason: `unit test edit covered by alwaysRun gates: ${file}` };
  }
  const fastRule = FAST_PATH_RULES.find(candidate => file === candidate.prefix || file.startsWith(candidate.prefix));
  if (fastRule) {
    return { fallbackToAll: false, specs: [], unitTests: fastRule.unitTests, reason: `${fastRule.reason}: ${file}` };
  }
  const uiRule = UI_RULES.find(candidate => file === candidate.prefix || file.startsWith(candidate.prefix));
  if (uiRule) {
    const specs = uiRule.match === 'ui-all' ? uiSpecs : uiRule.specs;
    return { fallbackToAll: false, specs, unitTests: uiRule.unitTests || [], reason: `${uiRule.reason}: ${file}` };
  }
  return { fallbackToAll: true, specs: [], unitTests: [], reason: `conservative full fallback for shared/unmapped change: ${file}` };
}

/** Select shadow-mode verification targets from changed repository files. */
export function selectVerification({ root = DEFAULT_ROOT, files = [] } = {}) {
  const { allSpecs, uiSpecs, specSet } = readCujMap(root);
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
    if (file.startsWith('tests/unit/')) {
      reasons.add(`unit test edit covered by alwaysRun gates: ${file}`);
      continue;
    }
    const result = classifyChangedFile(file, { specSet, uiSpecs });
    reasons.add(result.reason);
    result.specs.forEach(spec => wouldRun.add(spec));
    if (result.fallbackToAll) fallbackToAll = true;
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

/** Build an executable fast-or-full verification plan from changed repository paths. */
export function buildVerificationPlan({ root = DEFAULT_ROOT, files = [], full = false } = {}) {
  const { uiSpecs, specSet } = readCujMap(root);
  const normalized = [...new Set(files.map(normalizePath).filter(Boolean))];
  if (full) {
    return {
      mode: 'full', fallbackToAll: true, alwaysRun: [...ALWAYS_RUN], files: normalized,
      unitMode: 'all', unitFiles: [], runHeavy: true, e2eSpecs: [...uiSpecs], e2eSkip: [],
      reasons: ['full verification requested'],
    };
  }
  if (normalized.length === 0) {
    return {
      mode: 'full', fallbackToAll: true, alwaysRun: [...ALWAYS_RUN], files: [],
      unitMode: 'all', unitFiles: [], runHeavy: false, e2eSpecs: [...uiSpecs], e2eSkip: [],
      reasons: ['no changed files detected; falling back to full suite'],
    };
  }
  const unitFiles = new Set();
  const e2eSelected = new Set();
  const reasons = new Set();
  let fallbackToAll = false;
  for (const file of normalized) {
    const result = classifyChangedFile(file, { specSet, uiSpecs });
    reasons.add(result.reason);
    result.unitTests.forEach(testFile => unitFiles.add(testFile));
    result.specs.forEach(spec => { if (uiSpecs.includes(spec)) e2eSelected.add(spec); });
    if (result.fallbackToAll) fallbackToAll = true;
  }
  if (fallbackToAll) {
    return {
      mode: 'full', fallbackToAll: true, alwaysRun: [...ALWAYS_RUN], files: normalized,
      unitMode: 'all', unitFiles: [], runHeavy: false, e2eSpecs: [...uiSpecs], e2eSkip: [],
      reasons: [...reasons],
    };
  }
  const sortedUnits = [...unitFiles].sort();
  return {
    mode: 'fast',
    fallbackToAll: false,
    alwaysRun: [...ALWAYS_RUN],
    files: normalized,
    unitMode: sortedUnits.length > 0 ? 'targeted' : 'none',
    unitFiles: sortedUnits,
    runHeavy: false,
    e2eSpecs: uiSpecs.filter(spec => e2eSelected.has(spec)),
    e2eSkip: uiSpecs.filter(spec => !e2eSelected.has(spec)),
    reasons: [...reasons],
  };
}

function parseCli(argv) {
  let base = 'HEAD';
  let files = null;
  let json = false;
  let plan = false;
  let full = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--plan') plan = true;
    else if (arg === '--full') full = true;
    else if (arg === '--base') base = argv[++i] || 'HEAD';
    else if (arg === '--files') files = (argv[++i] || '').split(',').filter(Boolean);
  }
  return { base, files, json, plan, full };
}

function formatHumanSummary(result, isPlan) {
  if (isPlan) {
    return (
      `verification plan (${result.mode}, ${result.files.length} changed file(s), fallbackToAll=${result.fallbackToAll})\n` +
      `  alwaysRun: ${result.alwaysRun.join(', ')}\n` +
      `  unit: ${result.unitMode}${result.unitFiles.length ? ` (${result.unitFiles.join(', ')})` : ''}\n` +
      `  heavy: ${result.runHeavy ? 'yes' : 'no'}\n` +
      `  e2eSpecs (${result.e2eSpecs.length}): ${result.e2eSpecs.join(', ') || 'none'}\n`
    );
  }
  return (
    `shadow selector (${result.files.length} changed file(s), fallbackToAll=${result.fallbackToAll})\n` +
    `  alwaysRun: ${result.alwaysRun.join(', ')}\n` +
    `  wouldRun (${result.wouldRun.length}): ${result.wouldRun.join(', ') || 'none'}\n` +
    `  wouldSkip (${result.wouldSkip.length}): ${result.wouldSkip.join(', ') || 'none'}\n`
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { base, files, json, plan, full } = parseCli(process.argv.slice(2));
  const resolvedFiles = files ?? (full ? [] : readChangedFilesFromGit(DEFAULT_ROOT, base));
  const result = plan
    ? buildVerificationPlan({ root: DEFAULT_ROOT, files: resolvedFiles, full })
    : selectVerification({ root: DEFAULT_ROOT, files: resolvedFiles });
  process.stdout.write(json ? `${JSON.stringify(result, null, 2)}\n` : formatHumanSummary(result, plan));
}
