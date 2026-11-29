#!/usr/bin/env node
/** Lint changed source; new modules inherit cleaned-code rules and changed JS/TS/TSX runs the quality ratchet. */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { formatQualityReport, runQualityRatchet } from './quality-ratchet/index.js';

export function createChangedCodeLinter(newFiles = [], cwd = process.cwd()) {
  return new ESLint({ cwd, overrideConfigFile: path.join(cwd, 'scripts/eslint.config.js'),
    ...(newFiles.length ? { overrideConfig: [{ files: newFiles, rules: {
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-nested-ternary': 'error'
    } }] } : {}) });
}

function resolveGitBase(base, head, local, cwd) {
  const revision = (args) => {
    try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
    catch {
      // Missing base ref (e.g., shallow clone or initial commit) falls back below.
      return '';
    }
  };
  let resolved = base;
  if (!resolved) {
    resolved = (local && revision(['merge-base', 'origin/main', head]))
      || revision(['rev-parse', '--verify', 'HEAD^'])
      || '0000000000000000000000000000000000000000';
  }
  if (/^0+$/.test(resolved)) {
    resolved = execFileSync('git', ['hash-object', '-t', 'tree', '--stdin'], { cwd, input: '', encoding: 'utf8' }).trim();
  }
  return resolved;
}

function listChangedJsFiles(base, head, local, cwd) {
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
    .split('\0').filter(Boolean).filter((file) => /\.m?js$/.test(file));
  const range = local ? [base] : [base, head];
  const untracked = local ? git(['ls-files', '--others', '--exclude-standard', '-z']) : [];
  const changed = [...git(['diff', '--name-only', '-z', '--diff-filter=ACMRT', ...range, '--']), ...untracked];
  const added = [...git(['diff', '--name-only', '-z', '--diff-filter=A', '--no-renames', ...range, '--']), ...untracked];
  return { changed, added };
}

async function runEslintOnChanged({ base, head, local, cwd }) {
  const { changed, added } = listChangedJsFiles(base, head, local, cwd);
  if (!changed.length) return { errors: 0, warnings: 0 };
  const linter = createChangedCodeLinter(added, cwd);
  const files = [];
  for (const file of changed) {
    if (!await linter.isPathIgnored(file)) files.push(file);
  }
  if (!files.length) return { errors: 0, warnings: 0 };
  const results = await linter.lintFiles(files);
  const output = await (await linter.loadFormatter('stylish')).format(results);
  if (output) process.stdout.write(output);
  return results.reduce(
    (total, result) => ({ errors: total.errors + result.errorCount, warnings: total.warnings + result.warningCount }),
    { errors: 0, warnings: 0 }
  );
}

// With a base, lint base..head: what one push or pull request changes (CI). Without one, lint this
// checkout's work against origin/main, uncommitted and untracked files included, so `npm run lint`
// applies the new-module rules before the push instead of CI after it.
export async function lintChangedCode(options = {}) {
  const head = options.head || 'HEAD';
  const cwd = options.cwd || process.cwd();
  const qualityMode = options.qualityMode || 'report';
  const qualityOnly = options.qualityOnly === true;
  const local = options.base === undefined;
  const resolvedBase = resolveGitBase(options.base, head, local, cwd);
  const eslintResult = qualityOnly
    ? { errors: 0, warnings: 0 }
    : await runEslintOnChanged({ base: resolvedBase, head, local, cwd });
  const qualityReport = qualityMode === 'off'
    ? null
    : runQualityRatchet({
      base: resolvedBase,
      head,
      local,
      cwd,
      mode: qualityMode,
      referenceDate: options.referenceDate || null,
    });
  const findings = qualityReport ? qualityReport.findings : [];
  if (qualityReport && (findings.length > 0 || qualityOnly)) {
    process.stdout.write(`${formatQualityReport(qualityReport)}\n`);
  }
  const counts = {
    errors: eslintResult.errors + (qualityMode === 'enforce' ? findings.length : 0),
    warnings: eslintResult.warnings + (qualityMode === 'report' ? findings.length : 0),
  };
  return qualityOnly ? { ...counts, qualityFindings: findings, qualityReport } : counts;
}

export function parseLintChangedArgs(argv) {
  const opts = { base: undefined, head: 'HEAD', qualityMode: 'report', qualityOnly: false, referenceDate: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base') { opts.base = argv[++i]; continue; }
    if (arg === '--head') { opts.head = argv[++i]; continue; }
    if (arg === '--reference-date') { opts.referenceDate = argv[++i]; continue; }
    if (arg === '--quality-only') { opts.qualityOnly = true; continue; }
    if (arg === '--quality-mode') { opts.qualityMode = argv[++i]; continue; }
    if (arg.startsWith('--quality-mode=')) { opts.qualityMode = arg.slice('--quality-mode='.length); continue; }
    throw new Error(
      'Usage: lint-changed-code.js [--base <rev>] [--head <rev>] [--quality-mode report|enforce|off] [--quality-only] [--reference-date YYYY-MM-DD]'
    );
  }
  if (!['report', 'enforce', 'off'].includes(opts.qualityMode)) {
    throw new Error(`Invalid --quality-mode "${opts.qualityMode}". Expected report, enforce, or off.`);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseLintChangedArgs(process.argv.slice(2));
  const result = await lintChangedCode(opts);
  process.exitCode = result.errors ? 1 : 0;
}
