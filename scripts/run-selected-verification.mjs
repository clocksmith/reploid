#!/usr/bin/env node
/**
 * Execute targeted or full verification selected from changed repository paths.
 *
 *   node scripts/run-selected-verification.mjs [--base HEAD] [--files a,b] [--e2e] [--full] [--skip-always] [--dry-run] [--json]
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildVerificationPlan, readChangedFilesFromGit } from './select-verification.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const opts = { base: 'HEAD', files: null, e2e: false, full: false, skipAlways: false, dryRun: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--e2e') opts.e2e = true;
    else if (arg === '--full') opts.full = true;
    else if (arg === '--skip-always') opts.skipAlways = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--base') opts.base = argv[++i] || 'HEAD';
    else if (arg === '--files') opts.files = (argv[++i] || '').split(',').filter(Boolean);
  }
  return opts;
}

/** Build the ordered shell command list for a resolved verification plan. */
export function buildCommandsForPlan(plan, { root = DEFAULT_ROOT, e2e = false, skipAlways = false } = {}) {
  const commands = [];
  if (!skipAlways) {
    commands.push(['npm', 'run', 'verify:cuj-map']);
    commands.push(['npm', 'run', 'verify:poolday-ui']);
    commands.push(['npm', 'run', 'test:poolday-ui']);
  }
  if (plan.unitMode === 'all') {
    commands.push(['npx', 'vitest', 'run', '--config', 'tests/vitest.config.js', 'tests/unit']);
  } else if (plan.unitMode === 'targeted') {
    const existingUnits = plan.unitFiles.filter(file => existsSync(path.join(root, file)));
    if (existingUnits.length > 0) {
      commands.push(['npx', 'vitest', 'run', '--config', 'tests/vitest.config.js', ...existingUnits]);
    }
  }
  if (plan.runHeavy) {
    commands.push(['npm', 'run', 'test:heavy']);
  }
  if (e2e && plan.e2eSpecs.length > 0) {
    // Pass targeted spec paths positionally so `grep: /@ui/` stays enabled in tests/playwright.ui.config.js.
    if (plan.fallbackToAll || plan.e2eSkip.length === 0) {
      commands.push(['npm', 'run', 'test:e2e:ui']);
    } else {
      commands.push(['npx', 'playwright', 'test', '--config', 'tests/playwright.ui.config.js', ...plan.e2eSpecs]);
    }
  }
  return commands;
}

function runCommandList(commands, root) {
  for (const [cmd, ...args] of commands) {
    process.stdout.write(`> ${cmd} ${args.join(' ')}\n`);
    const result = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = parseArgs(process.argv.slice(2));
  const files = opts.files ?? (opts.full ? [] : readChangedFilesFromGit(DEFAULT_ROOT, opts.base));
  const plan = buildVerificationPlan({ root: DEFAULT_ROOT, files, full: opts.full });
  const commands = buildCommandsForPlan(plan, { root: DEFAULT_ROOT, e2e: opts.e2e, skipAlways: opts.skipAlways });

  if (opts.dryRun) {
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ plan, commands }, null, 2)}\n`);
    } else {
      process.stdout.write(`mode=${plan.mode} fallbackToAll=${plan.fallbackToAll} files=${plan.files.length}\n`);
      for (const command of commands) process.stdout.write(`  ${command.join(' ')}\n`);
    }
    process.exit(0);
  }

  process.exit(runCommandList(commands, DEFAULT_ROOT));
}
