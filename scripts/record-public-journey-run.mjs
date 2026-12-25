#!/usr/bin/env node
/**
 * Recorder and scoreboard generator for the public-page run procedures
 * (skills/public-journeys/journeys.json). Procedures cite catalogue journeys
 * (docs/critical-user-journeys.md); the scoreboard reports every catalogue journey
 * from recorded receipts, and a journey with no eligible pass is unverified.
 *
 * Usage:
 *   node scripts/record-public-journey-run.mjs --list
 *   node scripts/record-public-journey-run.mjs --record path/to/run.json
 *   node scripts/record-public-journey-run.mjs --summary
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOGUE_PATH, EVIDENCE_STATUSES, parseJourneyCatalogue } from './verify-reploid-critical-user-journeys.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_JOURNEYS_PATH = path.join(REPO_ROOT, 'skills/public-journeys/journeys.json');
export const DEFAULT_REPORTS_DIR = path.join(REPO_ROOT, 'reports/public-journeys');

const VALID_STATUSES = new Set(['pass', 'fail', 'blocked', 'skipped']);
// The rung a passing run supports; "not shown" is never a pass.
export const PASS_EVIDENCE_LEVELS = EVIDENCE_STATUSES.filter(level => level !== 'not shown');

export function loadCatalogue(root = REPO_ROOT) {
  return parseJourneyCatalogue(fs.readFileSync(path.join(root, CATALOGUE_PATH), 'utf8'));
}

/** Whether `value` is a recorded commit SHA identifying the tested build (never missing or "unknown"). */
export const isTestedBuildSha = value => typeof value === 'string' && /^[0-9a-f]{7,40}$/i.test(value.trim());

export function loadJourneys(journeysPath = DEFAULT_JOURNEYS_PATH) {
  const raw = JSON.parse(fs.readFileSync(journeysPath, 'utf8'));
  if (!Array.isArray(raw.journeys) || raw.journeys.length === 0) {
    throw new Error(`Invalid journeys file: ${journeysPath}`);
  }
  return raw;
}

function scenarioBudget(spec, scenario) {
  return { ...spec.budgets, ...spec.scenarioBudgets?.[scenario] };
}

function findJourneyIssues(entry, spec) {
  if (!spec.scenarios.includes(entry.scenario)) {
    return ['scenario must be defined for this journey'];
  }
  const issues = [];
  if (entry.status === 'pass') {
    const budgets = scenarioBudget(spec, entry.scenario);
    if (!(Number.isInteger(entry.clicks) && entry.clicks >= 0 && entry.clicks <= budgets.maxClicks)) {
      issues.push(`clicks must be within the scenario budget (0–${budgets.maxClicks})`);
    }
    if (!(Number.isFinite(entry.elapsedMs) && entry.elapsedMs >= 0 && entry.elapsedMs <= budgets.maxElapsedMs)) {
      issues.push(`elapsedMs must be within the scenario budget (0–${budgets.maxElapsedMs})`);
    }
  }
  return issues;
}

// A pass names the build it tested and the evidence rung it supports.
function passAttributionIssues(prefix, hasTestedSha, hasEvidenceLevel) {
  const issues = [];
  if (!hasTestedSha) issues.push(`${prefix}.status "pass" requires a tested build releaseSha (7-40 hex characters).`);
  if (!hasEvidenceLevel) issues.push(`${prefix}.status "pass" requires the run's evidenceLevel (${PASS_EVIDENCE_LEVELS.join(', ')}).`);
  return issues;
}

export function validateRun(run, journeysDoc) {
  const errors = [];
  if (!run || typeof run !== 'object') {
    return ['Run payload must be a JSON object.'];
  }
  const byId = new Map(journeysDoc.journeys.map((j) => [j.id, j]));

  for (const field of ['runId', 'recordedAt', 'targetUrl', 'device']) {
    if (typeof run[field] !== 'string' || !run[field].trim()) {
      errors.push(`Missing or empty run field: ${field}`);
    }
  }
  if (!Array.isArray(run.results) || run.results.length === 0) {
    errors.push('Run must include a non-empty results array.');
    return errors;
  }

  const hasTestedSha = isTestedBuildSha(run.releaseSha);
  const hasEvidenceLevel = PASS_EVIDENCE_LEVELS.includes(run.evidenceLevel);
  if (run.evidenceLevel !== undefined && !hasEvidenceLevel) {
    errors.push(`evidenceLevel "${run.evidenceLevel}" must be one of: ${PASS_EVIDENCE_LEVELS.join(', ')}.`);
  }
  run.results.forEach((entry, idx) => {
    const prefix = `results[${idx}]`;
    if (!entry || typeof entry !== 'object') {
      errors.push(`${prefix} must be an object.`);
      return;
    }
    const spec = byId.get(entry.journeyId);
    if (!spec) {
      errors.push(`${prefix}.journeyId "${entry.journeyId}" is not defined in journeys.json.`);
    } else {
      errors.push(...findJourneyIssues(entry, spec).map(issue => `${prefix}.${issue}.`));
    }
    if (!VALID_STATUSES.has(entry.status)) {
      errors.push(`${prefix}.status "${entry.status}" must be one of: ${[...VALID_STATUSES].join(', ')}.`);
    }
    if (entry.status === 'pass') errors.push(...passAttributionIssues(prefix, hasTestedSha, hasEvidenceLevel));
    if (typeof entry.scenario !== 'string' || !entry.scenario.trim()) {
      errors.push(`${prefix}.scenario must be a non-empty string.`);
    }
    if (entry.status === 'fail') {
      if (typeof entry.clicks !== 'number' || !Number.isInteger(entry.clicks) || entry.clicks < 0) {
        errors.push(`${prefix}.clicks must be a non-negative integer for failed results.`);
      }
      if (typeof entry.elapsedMs !== 'number' || !Number.isFinite(entry.elapsedMs) || entry.elapsedMs < 0) {
        errors.push(`${prefix}.elapsedMs must be a non-negative number for failed results.`);
      }
    }
    if (entry.timeToFirstTokenMs !== undefined) {
      if (typeof entry.timeToFirstTokenMs !== 'number' || !Number.isFinite(entry.timeToFirstTokenMs) || entry.timeToFirstTokenMs < 0) {
        errors.push(`${prefix}.timeToFirstTokenMs must be a non-negative number when provided.`);
      }
    }
    if (entry.status === 'blocked' && (!entry.failureReason || !String(entry.failureReason).trim())) {
      errors.push(`${prefix}.failureReason is required when status is "blocked".`);
    }
  });

  return errors;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function formatMs(ms) {
  if (ms === null || ms === undefined) return 'none';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

export function loadRuns(runsPath) {
  if (!fs.existsSync(runsPath)) return [];
  return fs
    .readFileSync(runsPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function collectScoreboardEntries(journeysDoc, runs) {
  const byId = new Map(journeysDoc.journeys.map(j => [j.id, j]));
  const flat = [];
  for (const run of runs) {
    const releaseSha = typeof run.releaseSha === 'string' && run.releaseSha.trim() ? run.releaseSha.trim() : 'unknown';
    const testedBuild = isTestedBuildSha(releaseSha);
    for (const r of run.results || []) {
      const spec = byId.get(r.journeyId);
      const eligible = testedBuild && PASS_EVIDENCE_LEVELS.includes(run.evidenceLevel)
        && spec && findJourneyIssues(r, spec).length === 0;
      flat.push({
        ...r,
        recordedAt: run.recordedAt,
        releaseSha,
        testedBuild,
        effectiveStatus: r.status === 'pass' && !eligible ? 'unverified' : r.status,
        device: run.device || 'unknown',
        evidenceLevel: run.evidenceLevel,
      });
    }
  }
  return flat;
}

const stepChecks = (procedure) => (procedure.steps || []).flatMap(step => step?.checks || []);

// One row per catalogue entry: the latest eligible pass of a procedure citing it, or unverified.
function renderCatalogueRows(journeysDoc, flat, catalogue) {
  const rows = [];
  for (const entry of catalogue.entries.values()) {
    if (entry.kind === 'release') continue;
    const procedures = journeysDoc.journeys.filter(procedure => (procedure.journeys || []).includes(entry.id));
    const passes = flat.filter(result => result.effectiveStatus === 'pass'
      && procedures.some(procedure => procedure.id === result.journeyId));
    const latest = passes.at(-1);
    const criteria = [...new Set(procedures.flatMap(stepChecks).filter(check => check.startsWith(`${entry.id}#`))
      .map(check => check.split('#')[1]))].sort((a, b) => a - b);
    const verified = latest
      ? `${latest.evidenceLevel} · ${latest.releaseSha.slice(0, 9)} · ${latest.device} · ${String(latest.recordedAt).slice(0, 10)} · ${latest.journeyId} ${latest.scenario}`
      : 'unverified';
    rows.push(`| ${entry.id} | ${entry.title} | ${procedures.map(procedure => procedure.id).join(', ') || 'none'} | ${criteria.length ? criteria.map(n => '#' + n).join(' ') : 'none'} | ${verified} |`);
  }
  return rows;
}

export function renderScoreboard(journeysDoc, runs, catalogue = loadCatalogue()) {
  const flat = collectScoreboardEntries(journeysDoc, runs);
  const lines = [
    '# Reploid Public-Page Journeys Scoreboard',
    '',
    'Generated by `node scripts/record-public-journey-run.mjs --summary`; do not edit.',
    `Journeys: [catalogue](../../docs/critical-user-journeys.md) · Procedures: [journeys.json](../../skills/public-journeys/journeys.json) · Run evidence: [runs.jsonl](runs.jsonl) · Total recorded runs: **${runs.length}**`,
    '',
    'A pass counts only with a tested build SHA, an evidence level, a defined scenario and measured results within its budgets. A journey with no such pass is unverified.',
    '',
    '## By catalogue journey',
    '',
    '| Journey | Title | Procedures | Criteria checked | Latest verified pass (evidence · build · device · date · run) |',
    '| --- | --- | --- | --- | --- |',
    ...renderCatalogueRows(journeysDoc, flat, catalogue),
    '',
    '## By procedure',
    '',
    '| ID | Procedure | Latest | Pass / Total | Median Clicks (Default Budget) | Median Elapsed (Default Budget) | Scenarios Covered |',
    '| --- | --- | --- | ---: | ---: | ---: | --- |',
  ];

  for (const j of journeysDoc.journeys) {
    const entries = flat.filter((e) => e.journeyId === j.id);
    const latest = entries.length ? entries[entries.length - 1] : null;
    const passes = entries.filter((e) => e.effectiveStatus === 'pass').length;
    const executed = entries.filter((e) => e.status === 'pass' || e.status === 'fail');
    const medClicks = median(executed.map((e) => e.clicks));
    const medElapsed = median(executed.map((e) => e.elapsedMs));
    const coveredScenarios = [...new Set(entries.filter((e) => e.effectiveStatus === 'pass').map((e) => e.scenario))];
    const totalScenarios = (j.scenarios || []).length;

    const latestBuildLabel = latest && latest.testedBuild ? latest.releaseSha.slice(0, 9) : 'unrecorded build';
    const latestLabel = latest
      ? `${latest.effectiveStatus} (${latest.device}, ${latestBuildLabel})`
      : 'untested';
    const clicksLabel = medClicks === null ? `none (<= ${j.budgets.maxClicks})` : `${medClicks} (<= ${j.budgets.maxClicks})`;
    const elapsedLabel = `${formatMs(medElapsed)} (<= ${formatMs(j.budgets.maxElapsedMs)})`;
    const scenarioLabel = coveredScenarios.length
      ? `${coveredScenarios.length}/${totalScenarios}: ${coveredScenarios.join(', ')}`
      : `0/${totalScenarios}`;

    lines.push(
      `| ${j.id} | ${j.name} | ${latestLabel} | ${passes}/${entries.length} | ${clicksLabel} | ${elapsedLabel} | ${scenarioLabel} |`
    );
  }

  lines.push('');
  return lines.join('\n');
}

export function appendRun(run, { journeysPath = DEFAULT_JOURNEYS_PATH, reportsDir = DEFAULT_REPORTS_DIR } = {}) {
  const journeysDoc = loadJourneys(journeysPath);
  const errors = validateRun(run, journeysDoc);
  if (errors.length > 0) {
    throw new Error(`Invalid journey run:\n- ${errors.join('\n- ')}`);
  }
  fs.mkdirSync(reportsDir, { recursive: true });
  const runsPath = path.join(reportsDir, 'runs.jsonl');
  const scoreboardPath = path.join(reportsDir, 'scoreboard.md');
  fs.appendFileSync(runsPath, `${JSON.stringify(run)}\n`, 'utf8');
  const allRuns = loadRuns(runsPath);
  const md = renderScoreboard(journeysDoc, allRuns);
  fs.writeFileSync(scoreboardPath, md, 'utf8');
  return { runsPath, scoreboardPath, totalRuns: allRuns.length, scoreboard: md };
}

function main() {
  const args = process.argv.slice(2);
  const journeysDoc = loadJourneys();

  if (args.includes('--list')) {
    for (const j of journeysDoc.journeys) {
      console.log(`${j.id}  ${j.name}  (${(j.journeys || []).join(', ')})  [<= ${j.budgets.maxClicks} clicks, <= ${formatMs(j.budgets.maxElapsedMs)}]  scenarios: ${j.scenarios.join(', ')}`);
      for (const scenario of Object.keys(j.scenarioBudgets ?? {})) {
        const budget = scenarioBudget(j, scenario);
        console.log(`  ${scenario}: <= ${budget.maxClicks} clicks, <= ${formatMs(budget.maxElapsedMs)}`);
      }
    }
    return;
  }

  const recordIdx = args.indexOf('--record');
  if (recordIdx !== -1) {
    const filePath = args[recordIdx + 1];
    if (!filePath) {
      console.error('Usage: --record <path-to-run.json>');
      process.exit(1);
    }
    const payload = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const out = appendRun(payload);
    console.log(`Recorded run #${out.totalRuns} -> ${out.runsPath}`);
    console.log(`Updated scoreboard -> ${out.scoreboardPath}`);
    return;
  }

  if (args.includes('--summary')) {
    const runsPath = path.join(DEFAULT_REPORTS_DIR, 'runs.jsonl');
    const scoreboardPath = path.join(DEFAULT_REPORTS_DIR, 'scoreboard.md');
    const runs = loadRuns(runsPath);
    const md = renderScoreboard(journeysDoc, runs);
    fs.mkdirSync(DEFAULT_REPORTS_DIR, { recursive: true });
    fs.writeFileSync(scoreboardPath, md, 'utf8');
    console.log(md);
    return;
  }

  console.error('Usage: node scripts/record-public-journey-run.mjs [--list | --record <run.json> | --summary]');
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
