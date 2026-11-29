/**
 * Git-diff orchestrator and reporter for the changed-code quality ratchet.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { analyzeSourceFile } from './ast-analysis.js';
import { evaluateFileRatchet } from './matcher.js';
import { classifyPath, DEFAULT_THRESHOLDS, normalizeRepoPath, resolveReferenceDate } from './scope.js';

function gitExec(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function tryGitFileContent(base, repoPath, cwd) {
  try {
    return gitExec(['show', `${base}:${repoPath}`], cwd);
  } catch {
    // Expected when the file did not exist at the base revision (e.g., newly added file).
    return null;
  }
}

export function parseGitNameStatusZ(rawOutput) {
  const parts = String(rawOutput || '').split('\0');
  const entries = [];
  for (let i = 0; i < parts.length; i += 1) {
    const status = parts[i];
    if (!status) continue;
    if (status.startsWith('R') || status.startsWith('C')) {
      const previousPath = parts[i + 1];
      const filePath = parts[i + 2];
      i += 2;
      if (filePath) entries.push({ status: status[0], previousPath, filePath });
    } else {
      const filePath = parts[i + 1];
      i += 1;
      if (filePath) entries.push({ status: status[0], previousPath: status[0] === 'A' ? null : filePath, filePath });
    }
  }
  return entries;
}

export function collectChangedSourceEntries({ base, head = 'HEAD', local = false, cwd = process.cwd() }) {
  const diffArgs = local
    ? ['diff', '--name-status', '-z', '-M', '--diff-filter=ACMRT', base, '--']
    : ['diff', '--name-status', '-z', '-M', '--diff-filter=ACMRT', base, head, '--'];
  const entries = parseGitNameStatusZ(gitExec(diffArgs, cwd));
  if (local) {
    const untrackedRaw = gitExec(['ls-files', '--others', '--exclude-standard', '-z'], cwd);
    for (const filePath of untrackedRaw.split('\0').filter(Boolean)) {
      entries.push({ status: 'A', previousPath: null, filePath });
    }
  }
  const deduped = new Map();
  for (const entry of entries) {
    const normalized = normalizeRepoPath(entry.filePath);
    deduped.set(normalized, {
      status: entry.status,
      previousPath: entry.previousPath ? normalizeRepoPath(entry.previousPath) : null,
      filePath: normalized,
    });
  }
  return [...deduped.values()];
}

export function formatQualityReport(report) {
  const lines = [];
  const header = `[quality-ratchet] mode=${report.mode} base=${report.base} referenceDate=${report.referenceDate} `
    + `files=${report.evaluatedFiles} findings=${report.findings.length}`;
  lines.push(header);
  for (const finding of report.findings) {
    const moved = finding.previousFile ? ` (from ${finding.previousFile})` : '';
    const metric = finding.before !== null || finding.after !== null
      ? ` before=${JSON.stringify(finding.before)} after=${JSON.stringify(finding.after)} threshold=${JSON.stringify(finding.threshold)}`
      : '';
    lines.push(
      `  [${finding.rule}] ${finding.file}:${finding.line}${moved} fn=${finding.function}`
      + ` base=${finding.base}${metric} — ${finding.reason}`
    );
  }
  return lines.join('\n');
}

export function runQualityRatchet({
  base,
  head = 'HEAD',
  local = false,
  cwd = process.cwd(),
  mode = 'report',
  referenceDate = null,
  thresholds = DEFAULT_THRESHOLDS,
} = {}) {
  const resolvedDate = resolveReferenceDate(referenceDate);
  const changed = collectChangedSourceEntries({ base, head, local, cwd });
  const findings = [];
  let evaluatedFiles = 0;

  for (const entry of changed) {
    const classification = classifyPath(entry.filePath);
    if (!classification.included) continue;
    evaluatedFiles += 1;

    const afterSource = local
      ? fs.readFileSync(path.join(cwd, entry.filePath), 'utf8')
      : tryGitFileContent(head, entry.filePath, cwd);
    if (afterSource === null) continue;

    const beforeSource = entry.previousPath ? tryGitFileContent(base, entry.previousPath, cwd) : null;
    const beforeAnalysis = beforeSource !== null ? analyzeSourceFile(beforeSource, entry.previousPath) : null;
    const afterAnalysis = analyzeSourceFile(afterSource, entry.filePath);

    const evaluated = evaluateFileRatchet({
      base,
      filePath: entry.filePath,
      previousFilePath: entry.previousPath,
      beforeAnalysis,
      afterAnalysis,
      isTest: classification.isTest,
      thresholds,
      referenceDate: resolvedDate,
    });
    findings.push(...evaluated.findings);
  }

  return {
    mode,
    base,
    head,
    referenceDate: resolvedDate,
    evaluatedFiles,
    findings,
  };
}
