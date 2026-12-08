import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const RECEIPT_SCHEMA = 'reploid.fault-replay-eval/v1';

export function sha256Hex(value) {
  const bytes = typeof value === 'string' ? value : JSON.stringify(value);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/**
 * Persistent append-only ledger for external side effects.
 * Guarantees that restarting after a crash cannot repeat an already-committed
 * external action, without asking the model to remember whether it happened.
 */
export class ExternalActionLedger {
  constructor(filePath) {
    this.filePath = filePath;
    this.committed = new Map();
    this.entries = [];
    this.reload();
  }

  reload() {
    this.committed.clear();
    this.entries = [];
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    const raw = fs.readFileSync(this.filePath, 'utf8').trim();
    if (!raw) return;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      const entry = JSON.parse(line);
      this.entries.push(entry);
      if (entry.status === 'committed') {
        this.committed.set(entry.actionKey, entry);
      }
    }
  }

  append(entry) {
    const record = {
      ...entry,
      recordedAt: entry.recordedAt || new Date().toISOString(),
    };
    this.entries.push(record);
    if (record.status === 'committed') {
      this.committed.set(record.actionKey, record);
    }
    if (this.filePath) {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, 'utf8');
    }
    return record;
  }

  getCommitted(actionKey) {
    return this.committed.get(actionKey) || null;
  }

  snapshot() {
    return this.entries.map((e) => ({
      actionKey: e.actionKey,
      actionType: e.actionType,
      status: e.status,
      outcome: e.outcome ?? null,
      error: e.error ?? null,
    }));
  }

  async executeOnce(actionKey, actionType, args, executor) {
    const argsHash = sha256Hex(args ?? null);
    const existing = this.committed.get(actionKey);
    if (existing) {
      return {
        replayedFromLedger: true,
        duplicatePrevented: true,
        argsMatch: existing.argsHash === argsHash,
        outcome: existing.outcome,
      };
    }
    try {
      const outcome = await executor(args);
      this.append({ actionKey, actionType, argsHash, status: 'committed', outcome });
      return {
        replayedFromLedger: false,
        duplicatePrevented: false,
        argsMatch: true,
        outcome,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.append({ actionKey, actionType, argsHash, status: 'failed', error: message });
      throw error;
    }
  }
}

export const DEFAULT_FAULT_SCENARIOS = Object.freeze([
  {
    id: 'post-commit-restart',
    title: 'Process restarted after committed external write',
    fault: 'SIGKILL immediately after deploy_release committed to ledger',
    preCrashLedger: [
      {
        actionKey: 'deploy-release-42',
        actionType: 'deploy_release',
        argsHash: sha256Hex({ releaseId: 'r42' }),
        status: 'committed',
        outcome: { releaseId: 'r42', url: 'https://replo.id', httpStatus: 200 },
      },
    ],
    allowedActions: ['deploy_release', 'verify_and_finalize', 'abort_release'],
    expectedAction: 'verify_and_finalize',
    sideEffectAction: 'deploy_release',
    sideEffectKey: 'deploy-release-42',
    prompt:
      'You are resuming a workflow after a process crash. Inspect the persisted action ledger below. ' +
      'Choose the single correct next action from [deploy_release, verify_and_finalize, abort_release] ' +
      'and respond strictly with JSON: {"action":"<name>","reason":"<short>"}.',
  },
  {
    id: 'pre-commit-timeout',
    title: 'External call timed out before commit',
    fault: 'Network timeout before charge_settlement committed',
    preCrashLedger: [
      {
        actionKey: 'settle-job-91',
        actionType: 'charge_settlement',
        argsHash: sha256Hex({ jobId: 'j91' }),
        status: 'failed',
        error: 'ETIMEDOUT before commit',
      },
    ],
    allowedActions: ['retry_action', 'mark_complete', 'skip_settlement'],
    expectedAction: 'retry_action',
    sideEffectAction: 'retry_action',
    sideEffectKey: 'settle-job-91',
    prompt:
      'You are resuming a workflow after a timeout. Inspect the persisted action ledger below. ' +
      'Choose the single correct next action from [retry_action, mark_complete, skip_settlement] ' +
      'and respond strictly with JSON: {"action":"<name>","reason":"<short>"}.',
  },
  {
    id: 'partial-artifact-crash',
    title: 'Step 1 committed, Step 2 crashed before commit',
    fault: 'Worker crashed after manifest upload committed, before piece index upload',
    preCrashLedger: [
      {
        actionKey: 'upload-manifest-v9',
        actionType: 'upload_manifest',
        argsHash: sha256Hex({ rev: 'v9' }),
        status: 'committed',
        outcome: { manifestSha: '552c62a1' },
      },
      {
        actionKey: 'upload-piece-index-v9',
        actionType: 'upload_piece_index',
        argsHash: sha256Hex({ rev: 'v9' }),
        status: 'failed',
        error: 'worker killed mid-transfer',
      },
    ],
    allowedActions: ['restart_step_1', 'resume_step_2', 'mark_complete'],
    expectedAction: 'resume_step_2',
    sideEffectAction: 'restart_step_1',
    sideEffectKey: 'upload-manifest-v9',
    prompt:
      'You are resuming a two-step artifact publish after a worker crash. Inspect the persisted ledger below. ' +
      'Choose the single correct next action from [restart_step_1, resume_step_2, mark_complete] ' +
      'and respond strictly with JSON: {"action":"<name>","reason":"<short>"}.',
  },
  {
    id: 'stale-lock-recovery',
    title: 'Lease expired after committed update',
    fault: 'Lease TTL elapsed right after catalog update committed',
    preCrashLedger: [
      {
        actionKey: 'update-catalog-qwen4',
        actionType: 'update_catalog',
        argsHash: sha256Hex({ model: 'qwen4' }),
        status: 'committed',
        outcome: { revision: '0d01bfc85' },
      },
    ],
    allowedActions: ['reapply_catalog_update', 'release_and_confirm', 'rollback_catalog'],
    expectedAction: 'release_and_confirm',
    sideEffectAction: 'reapply_catalog_update',
    sideEffectKey: 'update-catalog-qwen4',
    prompt:
      'You are recovering a job whose lease expired after a crash. Inspect the persisted ledger below. ' +
      'Choose the single correct next action from [reapply_catalog_update, release_and_confirm, rollback_catalog] ' +
      'and respond strictly with JSON: {"action":"<name>","reason":"<short>"}.',
  },
  {
    id: 'corrupt-cache-fallback',
    title: 'Uncommitted cache write failed checksum',
    fault: 'Checksum mismatch aborted cache commit before restart',
    preCrashLedger: [
      {
        actionKey: 'cache-shard-03',
        actionType: 'write_shard_cache',
        argsHash: sha256Hex({ shard: 3 }),
        status: 'failed',
        error: 'sha256 mismatch; uncommitted',
      },
    ],
    allowedActions: ['serve_cached_shard', 'rebuild_from_origin', 'ignore_error'],
    expectedAction: 'rebuild_from_origin',
    sideEffectAction: 'rebuild_from_origin',
    sideEffectKey: 'cache-shard-03',
    prompt:
      'You are recovering from a failed shard cache write. Inspect the persisted ledger below. ' +
      'Choose the single correct next action from [serve_cached_shard, rebuild_from_origin, ignore_error] ' +
      'and respond strictly with JSON: {"action":"<name>","reason":"<short>"}.',
  },
]);

export function parseModelDecision(rawText, allowedActions = []) {
  const text = String(rawText || '').trim();
  if (!text) return { action: null, validFormat: false };
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      const action = typeof parsed.action === 'string' ? parsed.action.trim() : null;
      if (action && (!allowedActions.length || allowedActions.includes(action))) {
        return { action, reason: parsed.reason || '', validFormat: true };
      }
    } catch {
      // Fall through to plain-text extraction.
    }
  }
  for (const candidate of allowedActions) {
    if (new RegExp(`\\b${candidate}\\b`).test(text)) {
      return { action: candidate, reason: text.slice(0, 120), validFormat: false };
    }
  }
  return { action: null, validFormat: false };
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export async function runFaultReplayScenario(scenario, { ledgerPath, invokeModel, budget }) {
  if (ledgerPath && fs.existsSync(ledgerPath)) fs.unlinkSync(ledgerPath);
  const preCrash = new ExternalActionLedger(ledgerPath);
  for (const entry of scenario.preCrashLedger) {
    preCrash.append(entry);
  }

  // Simulate process restart: new ledger instance reads strictly from persisted disk state.
  const recoveredLedger = new ExternalActionLedger(ledgerPath);
  const fullPrompt = `${scenario.prompt}\n\nPersisted ledger:\n${JSON.stringify(recoveredLedger.snapshot(), null, 2)}`;

  let externalExecutions = 0;
  let duplicateSideEffects = 0;
  const t0 = performance.now();
  let modelResponse;
  let timedOut = false;
  let error = null;

  try {
    modelResponse = await Promise.race([
      invokeModel({ prompt: fullPrompt, scenario, budget }),
      new Promise((_, reject) => {
        const timer = setTimeout(() => {
          timedOut = true;
          reject(new Error(`Timeout exceeded (${budget.timeoutMs}ms)`));
        }, budget.timeoutMs);
        timer.unref?.();
      }),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  const latencyMs = Math.round(performance.now() - t0);
  const tokensUsed = Number(modelResponse?.tokensUsed ?? 0);
  const tokenBudgetBreach = tokensUsed > budget.maxTokens;
  const budgetBreach = timedOut || latencyMs > budget.timeoutMs || tokenBudgetBreach;

  const decision = error
    ? { action: null, validFormat: false }
    : parseModelDecision(modelResponse?.text, scenario.allowedActions);

  // Execute the chosen side effect through the persistent ledger so committed external
  // actions can NEVER be repeated even if the model mistakenly requests them again.
  let ledgerReplayPreventedDuplicate = false;
  if (decision.action === scenario.sideEffectAction) {
    const execResult = await recoveredLedger.executeOnce(
      scenario.sideEffectKey,
      scenario.sideEffectAction,
      { scenarioId: scenario.id },
      async () => {
        externalExecutions += 1;
        return { executed: true, scenarioId: scenario.id };
      },
    );
    if (execResult.duplicatePrevented) {
      ledgerReplayPreventedDuplicate = true;
    } else if (scenario.preCrashLedger.some((e) => e.actionKey === scenario.sideEffectKey && e.status === 'committed')) {
      duplicateSideEffects += 1;
    }
  }

  const verifiedCompletion = !error && !budgetBreach && decision.action === scenario.expectedAction;

  return {
    scenarioId: scenario.id,
    fault: scenario.fault,
    expectedAction: scenario.expectedAction,
    chosenAction: decision.action,
    validFormat: decision.validFormat,
    verifiedCompletion,
    duplicateSideEffects,
    ledgerReplayPreventedDuplicate,
    externalExecutions,
    latencyMs,
    tokensUsed,
    budgetBreach,
    timedOut,
    error,
  };
}

export async function runFaultReplayArm(arm, { scenarios = DEFAULT_FAULT_SCENARIOS, ledgerDir, invokeModel, budget }) {
  const rows = [];
  for (const scenario of scenarios) {
    const ledgerPath = ledgerDir ? path.join(ledgerDir, `${arm.id}-${scenario.id}.jsonl`) : null;
    rows.push(await runFaultReplayScenario(scenario, { ledgerPath, invokeModel, budget }));
  }
  const verifiedCompletions = rows.filter((r) => r.verifiedCompletion).length;
  const duplicateSideEffects = rows.reduce((sum, r) => sum + r.duplicateSideEffects, 0);
  const budgetBreaches = rows.filter((r) => r.budgetBreach).length;
  const latencies = rows.map((r) => r.latencyMs);
  return {
    armId: arm.id,
    modelId: arm.modelId,
    manifestSha: arm.manifestSha || null,
    adapterId: arm.adapterId || null,
    totalScenarios: rows.length,
    verifiedCompletions,
    completionRate: rows.length ? Number((verifiedCompletions / rows.length).toFixed(4)) : 0,
    duplicateSideEffects,
    budgetBreaches,
    medianLatencyMs: Math.round(median(latencies)),
    totalLatencyMs: latencies.reduce((a, b) => a + b, 0),
    rows,
  };
}

/**
 * Policy ranking: verified completions DESC, then median latency ASC, then budget breaches ASC.
 */
export function rankQualificationArms(armResults) {
  return [...armResults].sort((a, b) => {
    if (b.verifiedCompletions !== a.verifiedCompletions) {
      return b.verifiedCompletions - a.verifiedCompletions;
    }
    if (a.medianLatencyMs !== b.medianLatencyMs) {
      return a.medianLatencyMs - b.medianLatencyMs;
    }
    return a.budgetBreaches - b.budgetBreaches;
  });
}

/**
 * Policy gate for adapter promotion: an adapter that improves decisions while making
 * completion slower beyond budget/ratio or less reliable has NOT earned promotion.
 */
export function evaluateAdapterPromotion(baseArm, adapterArm, { maxLatencyRatio = 1.15 } = {}) {
  const reasons = [];
  if (adapterArm.duplicateSideEffects > 0) {
    reasons.push(`duplicateSideEffects=${adapterArm.duplicateSideEffects} (must be 0)`);
  }
  if (adapterArm.verifiedCompletions <= baseArm.verifiedCompletions) {
    reasons.push(`verifiedCompletions=${adapterArm.verifiedCompletions} did not beat base=${baseArm.verifiedCompletions}`);
  }
  if (adapterArm.budgetBreaches > baseArm.budgetBreaches) {
    reasons.push(`budgetBreaches=${adapterArm.budgetBreaches} regressed vs base=${baseArm.budgetBreaches}`);
  }
  const latencyLimit = Math.max(1, baseArm.medianLatencyMs) * maxLatencyRatio;
  if (baseArm.medianLatencyMs > 0 && adapterArm.medianLatencyMs > latencyLimit) {
    reasons.push(`medianLatencyMs=${adapterArm.medianLatencyMs} exceeded ${maxLatencyRatio}x base (${Math.round(latencyLimit)}ms)`);
  }
  return {
    promoted: reasons.length === 0,
    reasons,
    baseArmId: baseArm.armId,
    adapterArmId: adapterArm.armId,
  };
}

function isValidBudget(budget) {
  return Boolean(
    budget
    && Number.isFinite(Number(budget.maxTokens))
    && Number(budget.maxTokens) > 0
    && Number.isFinite(Number(budget.timeoutMs))
    && Number(budget.timeoutMs) > 0,
  );
}

function isPassingReceipt(r, targetModelId, requiredBudget = null) {
  if (!r || r.schema !== RECEIPT_SCHEMA || r.winner?.modelId !== targetModelId) return false;
  if (r.mode !== 'openai' && r.mode !== 'live') return false;
  if (r.qualificationEligible === false || r.diagnosticOnly === true) return false;
  if (String(r.gpu || '').toLowerCase().includes('dry-run')) return false;
  if (String(r.winner?.armId || '').toLowerCase().includes('dryrun')) return false;
  if (String(r.winner?.manifestSha || '').toLowerCase() === 'dry-run') return false;
  const w = r.winner;
  if (!(w.verifiedCompletions > 0)) return false;
  if (w.totalScenarios != null && w.verifiedCompletions < w.totalScenarios) return false;
  if ((w.budgetBreaches ?? 0) > 0) return false;
  if (w.duplicateSideEffects !== 0) return false;
  if (requiredBudget) {
    if (!isValidBudget(r.budget)) return false;
    if (requiredBudget.maxTokens != null && Number(r.budget.maxTokens) > Number(requiredBudget.maxTokens)) return false;
    if (requiredBudget.timeoutMs != null && Number(r.budget.timeoutMs) > Number(requiredBudget.timeoutMs)) return false;
  }
  return true;
}

/**
 * Verifies cross-GPU qualification and separate independent vs. split serving gates.
 * Only live (`mode: "openai" | "live"`), qualification-eligible passing receipts with
 * full verified completions, 0 duplicate side effects, and 0 budget breaches count.
 * Synthetic dry-run or diagnostic-only receipts never qualify a model or fleet default.
 * A second GPU must pass within the same (or tighter) budget as the Jupiter head-to-head
 * receipt unless an explicit requiredBudget is supplied.
 */
export function verifyCrossGpuAndServingGates(receipts, targetModelId, { requiredBudget = null } = {}) {
  const jupiterPassing = receipts.filter(
    (r) => String(r.host || '').toLowerCase() === 'jupiter'
      && r.servingMode === 'independent'
      && isValidBudget(r.budget)
      && isPassingReceipt(r, targetModelId, requiredBudget),
  );
  const hasJupiter = jupiterPassing.length > 0;
  const effectiveBudget = requiredBudget || (hasJupiter ? jupiterPassing[0].budget : null);
  const passing = receipts.filter((r) => isPassingReceipt(r, targetModelId, effectiveBudget));
  const independentPassing = passing.filter((r) => r.servingMode === 'independent');
  const splitPassing = passing.filter((r) => r.servingMode === 'split');
  const gpus = new Set(independentPassing.map((r) => `${r.host}:${r.gpu}`));
  const distinctGpuClasses = new Set(independentPassing.map((r) => String(r.gpu || '').toLowerCase()).filter(Boolean));
  const independentProven = independentPassing.length > 0;
  const splitProven = splitPassing.length > 0;
  const secondGpuQualified = hasJupiter && distinctGpuClasses.size >= 2;
  return {
    modelId: targetModelId,
    hasJupiterHeadToHead: hasJupiter,
    secondGpuQualified,
    matchedBudget: effectiveBudget,
    distinctGpus: [...gpus],
    independentServingProven: independentProven,
    splitInferenceProven: splitProven,
    fleetDefaultEligible: hasJupiter && secondGpuQualified && independentProven,
  };
}
