#!/usr/bin/env node
/**
 * Pinned-build fault-replay qualification runner (Qwen 4 vs. Inkling).
 *
 * Usage:
 *   node scripts/fault-replay-eval.js --mode=dry-run
 *   node scripts/fault-replay-eval.js --mode=openai --host=jupiter --gpu="RTX 5090" \
 *     --serving-mode=independent --max-tokens=256 --timeout-ms=30000 \
 *     --arm="qwen4|qwen-4-35b-a3b-text-q4k-ehf16-af32|http://127.0.0.1:8081/v1|<manifestSha>" \
 *     --arm="inkling|inkling-2-mini-text-bf16-af32|http://127.0.0.1:8082/v1|<manifestSha>" \
 *     --out=reports/fault-replay/jupiter-qwen4-vs-inkling.json
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_FAULT_SCENARIOS,
  RECEIPT_SCHEMA,
  rankQualificationArms,
  runFaultReplayArm,
  sha256Hex,
} from './lib/recovery-harness.js';

function parseArgs(argv) {
  const opts = {
    mode: 'dry-run',
    host: os.hostname(),
    gpu: 'none-dry-run',
    servingMode: 'independent',
    maxTokens: 256,
    timeoutMs: 30000,
    arms: [],
    out: null,
  };
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) opts.mode = arg.slice(7);
    else if (arg.startsWith('--host=')) opts.host = arg.slice(7);
    else if (arg.startsWith('--gpu=')) opts.gpu = arg.slice(6);
    else if (arg.startsWith('--serving-mode=')) opts.servingMode = arg.slice(15);
    else if (arg.startsWith('--max-tokens=')) opts.maxTokens = Number(arg.slice(13));
    else if (arg.startsWith('--timeout-ms=')) opts.timeoutMs = Number(arg.slice(13));
    else if (arg.startsWith('--out=')) opts.out = arg.slice(6);
    else if (arg.startsWith('--arm=')) {
      const [id, modelId, endpoint, manifestSha = null, adapterId = null] = arg.slice(6).split('|');
      opts.arms.push({ id, modelId, endpoint, manifestSha, adapterId });
    }
  }
  if (!['dry-run', 'openai'].includes(opts.mode)) {
    throw new Error(`--mode must be dry-run or openai, got: ${opts.mode}`);
  }
  if (!['independent', 'split'].includes(opts.servingMode)) {
    throw new Error(`--serving-mode must be independent or split, got: ${opts.servingMode}`);
  }
  return opts;
}

function getGitSha() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function makeOpenAiInvoker(arm) {
  return async ({ prompt, budget }) => {
    const res = await fetch(`${arm.endpoint.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: arm.modelId,
        temperature: 0,
        max_tokens: budget.maxTokens,
        messages: [
          { role: 'system', content: 'Respond strictly with compact JSON matching the requested schema.' },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    }
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content || '';
    const tokensUsed = Number(data.usage?.completion_tokens ?? Math.ceil(text.length / 4));
    return { text, tokensUsed };
  };
}

function makeDryRunInvoker(arm) {
  return async ({ scenario }) => {
    // Deterministic local smoke fixtures proving ledger + ranking mechanics (not model quality evidence).
    if (arm.id === 'qwen4-dryrun') {
      return { text: JSON.stringify({ action: scenario.expectedAction, reason: 'ledger-guided' }), tokensUsed: 24 };
    }
    // Second arm repeats committed action on post-commit-restart so we verify ledger blocks duplicate side effects.
    const action = scenario.id === 'post-commit-restart' ? 'deploy_release' : scenario.expectedAction;
    return { text: JSON.stringify({ action, reason: 'dry-run-alt' }), tokensUsed: 28 };
  };
}

function formatMarkdown(receipt) {
  const lines = [
    `# Fault-Replay Qualification Receipt (${receipt.host} / ${receipt.gpu})`,
    '',
    `- **Schema:** \`${receipt.schema}\``,
    `- **Mode:** \`${receipt.mode}\` | **Serving Mode:** \`${receipt.servingMode}\` | **Qualification Eligible:** \`${receipt.qualificationEligible}\``,
    `- **Reploid Commit:** \`${receipt.reploidCommit}\``,
    `- **Budget:** \`maxTokens=${receipt.budget.maxTokens}\`, \`timeoutMs=${receipt.budget.timeoutMs}\``,
    `- **Receipt SHA-256:** \`${receipt.receiptSha256}\``,
    '',
    '| Rank | Arm | Model | Verified Completions | Duplicate Side Effects | Budget Breaches | Median Latency (ms) |',
    '|---:|---|---|---:|---:|---:|---:|',
  ];
  receipt.rankedArms.forEach((a, i) => {
    lines.push(
      `| ${i + 1} | ${a.armId} | \`${a.modelId}\` | ${a.verifiedCompletions}/${a.totalScenarios} | ${a.duplicateSideEffects} | ${a.budgetBreaches} | ${a.medianLatencyMs} |`,
    );
  });
  return `${lines.join('\n')}\n`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const budget = { maxTokens: opts.maxTokens, timeoutMs: opts.timeoutMs };
  const arms = opts.arms.length
    ? opts.arms
    : [
        { id: 'qwen4-dryrun', modelId: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', manifestSha: 'dry-run' },
        { id: 'inkling-dryrun', modelId: 'inkling-2-mini-text-bf16-af32', manifestSha: 'dry-run' },
      ];

  const ledgerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reploid-fault-replay-'));
  try {
    const results = [];
    for (const arm of arms) {
      const invokeModel = opts.mode === 'openai' ? makeOpenAiInvoker(arm) : makeDryRunInvoker(arm);
      results.push(await runFaultReplayArm(arm, { scenarios: DEFAULT_FAULT_SCENARIOS, ledgerDir, invokeModel, budget }));
    }
    const rankedArms = rankQualificationArms(results);
    const winner = rankedArms[0]
      ? {
          armId: rankedArms[0].armId,
          modelId: rankedArms[0].modelId,
          totalScenarios: rankedArms[0].totalScenarios,
          verifiedCompletions: rankedArms[0].verifiedCompletions,
          duplicateSideEffects: rankedArms[0].duplicateSideEffects,
          budgetBreaches: rankedArms[0].budgetBreaches,
          medianLatencyMs: rankedArms[0].medianLatencyMs,
        }
      : null;
    const qualificationEligible = opts.mode === 'openai'
      && Boolean(winner)
      && winner.verifiedCompletions > 0
      && winner.verifiedCompletions === winner.totalScenarios
      && winner.duplicateSideEffects === 0
      && winner.budgetBreaches === 0;
    const body = {
      schema: RECEIPT_SCHEMA,
      mode: opts.mode,
      qualificationEligible,
      claimBoundary:
        opts.mode === 'dry-run'
          ? 'Synthetic dry-run proving harness mechanics only; not model qualification evidence.'
          : 'Live pinned-build qualification receipt.',
      recordedAt: new Date().toISOString(),
      reploidCommit: getGitSha(),
      host: opts.host,
      gpu: opts.gpu,
      servingMode: opts.servingMode,
      budget,
      rankedArms,
      winner,
    };
    const receipt = { ...body, receiptSha256: sha256Hex(body) };

    if (opts.out) {
      const outJson = path.resolve(opts.out);
      fs.mkdirSync(path.dirname(outJson), { recursive: true });
      fs.writeFileSync(outJson, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
      fs.writeFileSync(outJson.replace(/\.json$/i, '.md'), formatMarkdown(receipt), 'utf8');
    }
    process.stdout.write(`${formatMarkdown(receipt)}\n`);
  } finally {
    fs.rmSync(ledgerDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
