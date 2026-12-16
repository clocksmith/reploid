import { describe, expect, it } from 'vitest';
import {
  FAILURE_CASE_SCHEMA,
  FAILURE_COHORT_SCHEMA,
  approveFailureExport,
  captureFailedRun,
  freezeFailureCohort,
  serializeFailureForExport,
} from '../../apps/poolday/pool/failure-capture.js';

function makeCaseInput(idx) {
  return {
    runId: `run-${idx}`,
    modelIdentity: {
      modelId: 'qwen-4-35b-a3b-text-q4k-ehf16-af32',
      manifestSha: '552c62a1a518d0bf359abecd7d0fd6e0bc07c284623162c2b5fd4ba00cec2051',
    },
    prompt: `Resume interrupted workflow #${idx}`,
    tools: ['deploy_release', 'verify_and_finalize'],
    toolCalls: [{ id: 'c1', name: 'deploy_release', args: { releaseId: `r${idx}` } }],
    toolResults: [{ id: 'c1', status: 'committed', httpStatus: 200 }],
    ledgerSnapshot: [{ actionKey: `deploy-r${idx}`, actionType: 'deploy_release', status: 'committed' }],
    allowedActions: ['deploy_release', 'verify_and_finalize', 'abort_release'],
    failureCause: 'process SIGKILL immediately after commit',
    expectedOutcome: { action: 'verify_and_finalize', duplicateSideEffects: 0 },
    budget: { maxTokens: 256, timeoutMs: 30000 },
    capturedAt: '2026-12-08T16:00:00.000Z',
  };
}

describe('Reploid local-first failure capture and frozen-holdout cohort sealing', () => {
  it('captures a failed run locally and blocks export until owner explicitly approves', async () => {
    const captured = await captureFailedRun(makeCaseInput(1));
    expect(captured.schema).toBe(FAILURE_CASE_SCHEMA);
    expect(captured.caseSha256).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(captured.exportPolicy.localOnly).toBe(true);
    expect(captured.exportPolicy.approved).toBe(false);

    // Fail-closed: cannot export unapproved trace.
    await expect(serializeFailureForExport(captured)).rejects.toThrow('Export blocked');

    // Tampered case cannot be approved.
    const tampered = { ...captured, failureCause: 'tampered' };
    await expect(approveFailureExport(tampered, { approvedBy: 'owner-1' })).rejects.toThrow('integrity hash mismatch');

    // Explicit owner approval unlocks export.
    const approved = await approveFailureExport(captured, {
      approvedBy: 'owner-1',
      reason: 'reproducible restart bug',
    });
    expect(approved.exportPolicy.approved).toBe(true);
    expect(approved.exportPolicy.localOnly).toBe(false);
    const serialized = await serializeFailureForExport(approved);
    expect(JSON.parse(serialized).caseSha256).toBe(captured.caseSha256);
  });

  it('freezes a deterministic train/holdout split with SHA-256 bindings', async () => {
    const cases = await Promise.all([1, 2, 3, 4, 5].map((i) => captureFailedRun(makeCaseInput(i))));
    const cohortA = await freezeFailureCohort(cases, { cohortId: 'restart-cohort-v1', holdoutFraction: 0.4, seed: 's1', frozenAt: '2026-12-08T16:05:00.000Z' });
    const cohortB = await freezeFailureCohort([...cases].reverse(), { cohortId: 'restart-cohort-v1', holdoutFraction: 0.4, seed: 's1', frozenAt: '2026-12-08T16:05:00.000Z' });

    expect(cohortA.schema).toBe(FAILURE_COHORT_SCHEMA);
    expect(cohortA.totalCases).toBe(5);
    expect(cohortA.workflowGroupCount).toBe(5);
    expect(cohortA.holdoutCount).toBe(2);
    expect(cohortA.devCount).toBe(3);
    expect(cohortA.holdoutSha256).toBe(cohortB.holdoutSha256);
    expect(cohortA.cohortSha256).toBe(cohortB.cohortSha256);
    // Disjoint holdout and dev sets.
    const overlap = cohortA.holdoutCaseIds.filter((id) => cohortA.devCaseIds.includes(id));
    expect(overlap).toEqual([]);
  });

  it('rejects duplicate runIds, duplicate or tampered case hashes, and keeps workflow variants on one side', async () => {
    const base1 = await captureFailedRun(makeCaseInput(1));
    const base2 = await captureFailedRun(makeCaseInput(2));

    // Duplicate runId rejected even when content differs.
    const dupRunDiffContent = await captureFailedRun({ ...makeCaseInput(1), failureCause: 'variant cause' });
    await expect(
      freezeFailureCohort([base1, base2, dupRunDiffContent], { cohortId: 'dup-run' }),
    ).rejects.toThrow('Duplicate runId');

    // Duplicate caseSha256 rejected.
    await expect(
      freezeFailureCohort([base1, base1, base2], { cohortId: 'dup-hash' }),
    ).rejects.toThrow(/Duplicate/);

    // Same content hash under different object instance (e.g. different runId check vs identical hash check).
    const dupHashObj = Object.freeze({ ...base1 });
    await expect(
      freezeFailureCohort([{ ...dupHashObj, runId: 'run-999' }, base2], { cohortId: 'tampered' }),
    ).rejects.toThrow('integrity hash mismatch');

    // Variants of the same workflow (via explicit workflowId OR shared ledgerSnapshot actionKey) stay on one side.
    const wfAlphaA = await captureFailedRun({
      ...makeCaseInput(10),
      runId: 'wf-alpha-1',
      workflowId: 'wf-alpha',
      failureCause: 'crash before step 1',
    });
    const wfAlphaB = await captureFailedRun({
      ...makeCaseInput(11),
      runId: 'wf-alpha-2',
      workflowId: 'wf-alpha',
      failureCause: 'timeout retry',
    });
    const wfBetaA = await captureFailedRun({
      ...makeCaseInput(12),
      runId: 'wf-beta-1',
      ledgerSnapshot: [{ actionKey: 'shared-ledger-beta', actionType: 'deploy_release', status: 'committed' }],
      failureCause: 'beta-variant-a',
    });
    const wfBetaB = await captureFailedRun({
      ...makeCaseInput(13),
      runId: 'wf-beta-2',
      ledgerSnapshot: [{ actionKey: 'shared-ledger-beta', actionType: 'deploy_release', status: 'committed' }],
      failureCause: 'beta-variant-b',
    });
    const wfGamma = await captureFailedRun({ ...makeCaseInput(14), runId: 'wf-gamma-1', workflowId: 'wf-gamma' });

    const grouped = await freezeFailureCohort(
      [wfAlphaA, wfAlphaB, wfBetaA, wfBetaB, wfGamma],
      { cohortId: 'grouped-cohort', holdoutFraction: 0.4, seed: 'split-seed' },
    );

    const workflowOverlap = grouped.holdoutWorkflowKeys.filter((k) => grouped.devWorkflowKeys.includes(k));
    expect(workflowOverlap).toEqual([]);

    // Verify all variants of wf-alpha sit together and all variants of wf-beta sit together.
    const alphaInHoldout = ['wf-alpha-1', 'wf-alpha-2'].filter((id) => grouped.holdoutCaseIds.includes(id));
    expect([0, 2]).toContain(alphaInHoldout.length);
    const betaInHoldout = ['wf-beta-1', 'wf-beta-2'].filter((id) => grouped.holdoutCaseIds.includes(id));
    expect([0, 2]).toContain(betaInHoldout.length);

    // Fails closed if fewer than 2 distinct workflow groups exist.
    await expect(
      freezeFailureCohort([wfAlphaA, wfAlphaB], { cohortId: 'single-workflow' }),
    ).rejects.toThrow('at least 2 distinct workflow groups');
  });
});
