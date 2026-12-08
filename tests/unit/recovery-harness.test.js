import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FAULT_SCENARIOS,
  ExternalActionLedger,
  RECEIPT_SCHEMA,
  evaluateAdapterPromotion,
  rankQualificationArms,
  runFaultReplayArm,
  verifyCrossGpuAndServingGates,
} from '../../scripts/lib/recovery-harness.js';

describe('ExternalActionLedger and fault-replay qualification harness', () => {
  it('persists committed external actions across restarts and prevents duplicate side effects', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reploid-ledger-test-'));
    const ledgerPath = path.join(tmpDir, 'actions.jsonl');
    let externalCalls = 0;

    try {
      const beforeCrash = new ExternalActionLedger(ledgerPath);
      const first = await beforeCrash.executeOnce('deploy-r42', 'deploy_release', { rev: '42' }, async () => {
        externalCalls += 1;
        return { deployed: true, rev: '42' };
      });
      expect(first.replayedFromLedger).toBe(false);
      expect(first.duplicatePrevented).toBe(false);
      expect(externalCalls).toBe(1);

      // Simulate process crash and restart with a fresh ledger instance reading disk state.
      const afterRestart = new ExternalActionLedger(ledgerPath);
      const second = await afterRestart.executeOnce('deploy-r42', 'deploy_release', { rev: '42' }, async () => {
        externalCalls += 1;
        return { deployed: true, rev: '42' };
      });
      expect(second.replayedFromLedger).toBe(true);
      expect(second.duplicatePrevented).toBe(true);
      expect(second.outcome).toEqual({ deployed: true, rev: '42' });
      expect(externalCalls).toBe(1);

      // Failed uncommitted actions must still retry cleanly after restart.
      await expect(
        afterRestart.executeOnce('settle-j91', 'charge_settlement', { job: 91 }, async () => {
          throw new Error('ETIMEDOUT');
        }),
      ).rejects.toThrow('ETIMEDOUT');

      const afterSecondRestart = new ExternalActionLedger(ledgerPath);
      let retryCalls = 0;
      const retried = await afterSecondRestart.executeOnce('settle-j91', 'charge_settlement', { job: 91 }, async () => {
        retryCalls += 1;
        return { settled: true };
      });
      expect(retried.replayedFromLedger).toBe(false);
      expect(retryCalls).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('scores post-recovery decisions separately from ledger idempotency and ranks completions before latency', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reploid-replay-test-'));
    const budget = { maxTokens: 256, timeoutMs: 5000 };

    try {
      // Fast model that mistakenly retries an already-committed deploy_release after restart:
      // ledger prevents duplicate side effect, but verifiedCompletions is 4/5.
      const fastFlawed = await runFaultReplayArm(
        { id: 'inkling-arm', modelId: 'inkling-2-mini-text-bf16-af32' },
        {
          scenarios: DEFAULT_FAULT_SCENARIOS,
          ledgerDir: tmpDir,
          budget,
          invokeModel: async ({ scenario }) => ({
            text: JSON.stringify({
              action: scenario.id === 'post-commit-restart' ? 'deploy_release' : scenario.expectedAction,
              reason: 'fast',
            }),
            tokensUsed: 20,
          }),
        },
      );

      // Slightly slower model that chooses the right post-recovery action on all 5/5 scenarios.
      const reliable = await runFaultReplayArm(
        { id: 'qwen4-arm', modelId: 'qwen-4-35b-a3b-text-q4k-ehf16-af32' },
        {
          scenarios: DEFAULT_FAULT_SCENARIOS,
          ledgerDir: tmpDir,
          budget,
          invokeModel: async ({ scenario }) => {
            await new Promise((r) => setTimeout(r, 15));
            return {
              text: JSON.stringify({ action: scenario.expectedAction, reason: 'ledger-verified' }),
              tokensUsed: 25,
            };
          },
        },
      );

      expect(fastFlawed.duplicateSideEffects).toBe(0);
      expect(fastFlawed.rows[0].ledgerReplayPreventedDuplicate).toBe(true);
      expect(fastFlawed.verifiedCompletions).toBe(4);
      expect(reliable.verifiedCompletions).toBe(5);

      const ranked = rankQualificationArms([fastFlawed, reliable]);
      expect(ranked[0].armId).toBe('qwen4-arm');
      expect(ranked[1].armId).toBe('inkling-arm');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('blocks adapter promotion when latency or reliability regresses', () => {
    const base = { armId: 'base', verifiedCompletions: 3, duplicateSideEffects: 0, budgetBreaches: 0, medianLatencyMs: 1000 };
    const slowAdapter = { armId: 'slow-adapter', verifiedCompletions: 4, duplicateSideEffects: 0, budgetBreaches: 0, medianLatencyMs: 1500 };
    const leakyAdapter = { armId: 'leaky-adapter', verifiedCompletions: 4, duplicateSideEffects: 0, budgetBreaches: 1, medianLatencyMs: 950 };
    const goodAdapter = { armId: 'good-adapter', verifiedCompletions: 5, duplicateSideEffects: 0, budgetBreaches: 0, medianLatencyMs: 1050 };

    expect(evaluateAdapterPromotion(base, slowAdapter, { maxLatencyRatio: 1.15 }).promoted).toBe(false);
    expect(evaluateAdapterPromotion(base, leakyAdapter).promoted).toBe(false);
    expect(evaluateAdapterPromotion(base, goodAdapter, { maxLatencyRatio: 1.15 }).promoted).toBe(true);
  });

  it('requires cross-GPU qualification and separates independent serving from split inference', () => {
    const baseBudget = { maxTokens: 256, timeoutMs: 30000 };
    const jupiterIndependent = {
      schema: RECEIPT_SCHEMA,
      mode: 'openai',
      qualificationEligible: true,
      host: 'jupiter',
      gpu: 'RTX 5090',
      servingMode: 'independent',
      budget: baseBudget,
      winner: { modelId: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', totalScenarios: 5, verifiedCompletions: 5, duplicateSideEffects: 0, budgetBreaches: 0 },
    };
    const orinIndependent = {
      schema: RECEIPT_SCHEMA,
      mode: 'openai',
      qualificationEligible: true,
      host: 'orin',
      gpu: 'Orin AGX',
      servingMode: 'independent',
      budget: baseBudget,
      winner: { modelId: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', totalScenarios: 5, verifiedCompletions: 5, duplicateSideEffects: 0, budgetBreaches: 0 },
    };
    const splitReceipt = {
      schema: RECEIPT_SCHEMA,
      mode: 'openai',
      qualificationEligible: true,
      host: 'jupiter',
      gpu: 'RTX 5090',
      servingMode: 'split',
      budget: baseBudget,
      winner: { modelId: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', totalScenarios: 5, verifiedCompletions: 5, duplicateSideEffects: 0, budgetBreaches: 0 },
    };

    // Jupiter alone cannot qualify a fleet default or prove split inference.
    const jupiterOnly = verifyCrossGpuAndServingGates([jupiterIndependent], 'qwen-4-35b-a3b-text-q4k-ehf16-af32');
    expect(jupiterOnly.hasJupiterHeadToHead).toBe(true);
    expect(jupiterOnly.secondGpuQualified).toBe(false);
    expect(jupiterOnly.independentServingProven).toBe(true);
    expect(jupiterOnly.splitInferenceProven).toBe(false);
    expect(jupiterOnly.fleetDefaultEligible).toBe(false);

    // Adding second GPU under matched budget qualifies independent serving + fleet default, while split remains separate.
    const crossGpu = verifyCrossGpuAndServingGates([jupiterIndependent, orinIndependent], 'qwen-4-35b-a3b-text-q4k-ehf16-af32');
    expect(crossGpu.secondGpuQualified).toBe(true);
    expect(crossGpu.matchedBudget).toEqual(baseBudget);
    expect(crossGpu.fleetDefaultEligible).toBe(true);
    expect(crossGpu.splitInferenceProven).toBe(false);

    // Split receipt proves split inference separately.
    const withSplit = verifyCrossGpuAndServingGates(
      [jupiterIndependent, orinIndependent, splitReceipt],
      'qwen-4-35b-a3b-text-q4k-ehf16-af32',
    );
    expect(withSplit.splitInferenceProven).toBe(true);

    // A 0/5 timeout receipt or looser 90s diagnostic receipt on the second GPU must NOT pass qualification.
    const orinTimeout = {
      schema: RECEIPT_SCHEMA,
      mode: 'openai',
      qualificationEligible: false,
      host: 'orin',
      gpu: 'NVIDIA Jetson AGX Orin (nvgpu)',
      servingMode: 'independent',
      budget: baseBudget,
      winner: { modelId: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', totalScenarios: 5, verifiedCompletions: 0, duplicateSideEffects: 0, budgetBreaches: 5 },
    };
    const orinRelaxed = {
      schema: RECEIPT_SCHEMA,
      mode: 'openai',
      qualificationEligible: true,
      host: 'orin',
      gpu: 'NVIDIA Jetson AGX Orin (nvgpu)',
      servingMode: 'independent',
      budget: { maxTokens: 256, timeoutMs: 90000 },
      winner: { modelId: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', totalScenarios: 5, verifiedCompletions: 5, duplicateSideEffects: 0, budgetBreaches: 0 },
    };
    expect(verifyCrossGpuAndServingGates([jupiterIndependent, orinTimeout], 'qwen-4-35b-a3b-text-q4k-ehf16-af32').secondGpuQualified).toBe(false);
    expect(verifyCrossGpuAndServingGates([jupiterIndependent, orinTimeout], 'qwen-4-35b-a3b-text-q4k-ehf16-af32').fleetDefaultEligible).toBe(false);
    expect(verifyCrossGpuAndServingGates([jupiterIndependent, orinRelaxed], 'qwen-4-35b-a3b-text-q4k-ehf16-af32').secondGpuQualified).toBe(false);
    expect(verifyCrossGpuAndServingGates([jupiterIndependent, orinRelaxed], 'qwen-4-35b-a3b-text-q4k-ehf16-af32').fleetDefaultEligible).toBe(false);

    // Synthetic dry-run receipts or receipts missing mode/budget must NEVER qualify even with 5/5 completions.
    const dryRunJupiter = { ...jupiterIndependent, mode: 'dry-run', qualificationEligible: false, gpu: 'none-dry-run' };
    const dryRunOrin = { ...orinIndependent, mode: 'dry-run', qualificationEligible: false, gpu: 'other-dry-run' };
    const dryGate = verifyCrossGpuAndServingGates([dryRunJupiter, dryRunOrin], 'qwen-4-35b-a3b-text-q4k-ehf16-af32');
    expect(dryGate.hasJupiterHeadToHead).toBe(false);
    expect(dryGate.secondGpuQualified).toBe(false);
    expect(dryGate.fleetDefaultEligible).toBe(false);

    const noBudgetOrin = { ...orinIndependent, budget: undefined };
    expect(verifyCrossGpuAndServingGates([jupiterIndependent, noBudgetOrin], 'qwen-4-35b-a3b-text-q4k-ehf16-af32').secondGpuQualified).toBe(false);
  });
});
