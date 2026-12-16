/**
 * @fileoverview Local-first failure-to-replayable-test capture and frozen-holdout
 * cohort sealing for Reploid. Traces stay local by default and fail closed on export
 * until the owner explicitly approves export.
 */

import { hashJson } from '../../../shared/vendor/reploid/artifacts/signatures.js';

export const FAILURE_CASE_SCHEMA = 'reploid.failure-case/v1';
export const FAILURE_COHORT_SCHEMA = 'reploid.failure-cohort/v1';

function requireNonEmptyString(value, label) {
  const s = String(value || '').trim();
  if (!s) throw new TypeError(`${label} is required`);
  return s;
}

function caseHashInput(record) {
  const { caseSha256, exportPolicy, ...identity } = record;
  return identity;
}

function resolveWorkflowKey(item, getWorkflowKey = null) {
  if (typeof getWorkflowKey === 'function') {
    const custom = String(getWorkflowKey(item) || '').trim();
    if (custom) return custom;
  }
  for (const field of ['workflowId', 'workflowGroup', 'scenarioId']) {
    const explicit = String(item?.[field] || '').trim();
    if (explicit) return `workflow:${explicit}`;
  }
  const ledgerKeys = Array.isArray(item?.ledgerSnapshot)
    ? [...new Set(item.ledgerSnapshot.map((e) => String(e?.actionKey || '').trim()).filter(Boolean))].sort()
    : [];
  if (ledgerKeys.length > 0) {
    return `ledger:${ledgerKeys.join('|')}`;
  }
  const promptKey = String(item?.prompt || '').trim().toLowerCase();
  if (promptKey) {
    return `prompt:${promptKey}`;
  }
  return `run:${String(item?.runId || '').trim()}`;
}

/**
 * Captures a failed or interrupted run into a self-contained replayable test case.
 * Local-only by default (exportPolicy.approved = false).
 */
export async function captureFailedRun({
  runId,
  workflowId = null,
  modelIdentity,
  tools = [],
  toolCalls = [],
  toolResults = [],
  ledgerSnapshot = [],
  failureCause,
  expectedOutcome,
  budget,
  prompt = '',
  allowedActions = [],
  capturedAt = new Date().toISOString(),
} = {}) {
  const cleanRunId = requireNonEmptyString(runId, 'runId');
  const cleanCause = requireNonEmptyString(failureCause, 'failureCause');
  const cleanWorkflowId = workflowId != null ? String(workflowId).trim() : '';
  if (!modelIdentity || !String(modelIdentity.modelId || '').trim()) {
    throw new TypeError('modelIdentity.modelId is required');
  }
  if (!expectedOutcome || typeof expectedOutcome !== 'object') {
    throw new TypeError('expectedOutcome object is required');
  }
  if (!budget || !Number.isFinite(Number(budget.maxTokens)) || !Number.isFinite(Number(budget.timeoutMs))) {
    throw new TypeError('budget.{maxTokens, timeoutMs} are required');
  }

  const base = {
    schema: FAILURE_CASE_SCHEMA,
    runId: cleanRunId,
    ...(cleanWorkflowId ? { workflowId: cleanWorkflowId } : {}),
    capturedAt,
    modelIdentity: structuredClone(modelIdentity),
    prompt: String(prompt || ''),
    tools: structuredClone(tools),
    toolCalls: structuredClone(toolCalls),
    toolResults: structuredClone(toolResults),
    ledgerSnapshot: structuredClone(ledgerSnapshot),
    allowedActions: [...allowedActions],
    failureCause: cleanCause,
    expectedOutcome: structuredClone(expectedOutcome),
    budget: {
      maxTokens: Number(budget.maxTokens),
      timeoutMs: Number(budget.timeoutMs),
    },
  };
  const caseSha256 = await hashJson(caseHashInput(base));
  return Object.freeze({
    ...base,
    caseSha256,
    exportPolicy: Object.freeze({
      localOnly: true,
      approved: false,
      approvedBy: null,
      approvedAt: null,
      reason: null,
    }),
  });
}

/**
 * Explicit owner approval required before a captured failure trace may leave the device.
 */
export async function approveFailureExport(failureCase, {
  approvedBy,
  reason = 'owner-approved-replay-export',
  approvedAt = new Date().toISOString(),
} = {}) {
  if (!failureCase || failureCase.schema !== FAILURE_CASE_SCHEMA) {
    throw new TypeError('Valid reploid.failure-case/v1 record is required');
  }
  const owner = requireNonEmptyString(approvedBy, 'approvedBy');
  const computed = await hashJson(caseHashInput(failureCase));
  if (computed !== failureCase.caseSha256) {
    throw new Error('Cannot approve export: failure case integrity hash mismatch');
  }
  return Object.freeze({
    ...failureCase,
    exportPolicy: Object.freeze({
      localOnly: false,
      approved: true,
      approvedBy: owner,
      approvedAt,
      reason: String(reason || '').trim(),
    }),
  });
}

/**
 * Fail-closed serializer for external export. Refuses unapproved or tampered cases.
 */
export async function serializeFailureForExport(failureCase) {
  if (!failureCase || failureCase.schema !== FAILURE_CASE_SCHEMA) {
    throw new TypeError('Valid reploid.failure-case/v1 record is required');
  }
  if (failureCase.exportPolicy?.approved !== true || !failureCase.exportPolicy?.approvedBy) {
    throw new Error('Export blocked: failure trace stays local until owner explicitly approves export');
  }
  const computed = await hashJson(caseHashInput(failureCase));
  if (computed !== failureCase.caseSha256) {
    throw new Error('Export blocked: failure case integrity hash mismatch');
  }
  return JSON.stringify(failureCase, null, 2);
}

/**
 * Freezes a deterministic, leakage-free train/holdout split of captured failure
 * cases before any candidate (harness fix or trained adapter) is evaluated.
 * Rejects duplicate run IDs, duplicate or tampered case hashes, and keeps all
 * variants of the same workflow strictly on one side of the split.
 */
export async function freezeFailureCohort(cases = [], {
  cohortId,
  holdoutFraction = 0.4,
  seed = 'v1',
  frozenAt = new Date().toISOString(),
  getWorkflowKey = null,
} = {}) {
  const cleanId = requireNonEmptyString(cohortId, 'cohortId');
  if (!Array.isArray(cases) || cases.length < 2) {
    throw new TypeError('freezeFailureCohort requires at least 2 failure cases');
  }
  if (!(holdoutFraction > 0 && holdoutFraction < 1)) {
    throw new RangeError('holdoutFraction must be strictly between 0 and 1');
  }

  const seenRunIds = new Set();
  const seenHashes = new Set();
  const groupsByWorkflow = new Map();

  for (const item of cases) {
    if (!item || item.schema !== FAILURE_CASE_SCHEMA || !item.caseSha256) {
      throw new TypeError('Every cohort item must be a valid reploid.failure-case/v1');
    }
    const cleanRunId = requireNonEmptyString(item.runId, 'runId');
    const computed = await hashJson(caseHashInput(item));
    if (computed !== item.caseSha256) {
      throw new Error(`Cannot freeze cohort: integrity hash mismatch for runId "${cleanRunId}"`);
    }
    if (seenRunIds.has(cleanRunId)) {
      throw new Error(`Duplicate runId in failure cohort: ${cleanRunId}`);
    }
    if (seenHashes.has(item.caseSha256)) {
      throw new Error(`Duplicate caseSha256 in failure cohort: ${item.caseSha256}`);
    }
    seenRunIds.add(cleanRunId);
    seenHashes.add(item.caseSha256);

    const workflowKey = resolveWorkflowKey(item, getWorkflowKey);
    if (!groupsByWorkflow.has(workflowKey)) {
      groupsByWorkflow.set(workflowKey, []);
    }
    groupsByWorkflow.get(workflowKey).push(item);
  }

  if (groupsByWorkflow.size < 2) {
    throw new Error('freezeFailureCohort requires at least 2 distinct workflow groups for disjoint dev/holdout splits');
  }

  const keyedGroups = [];
  for (const [workflowKey, groupItems] of groupsByWorkflow.entries()) {
    const sortedItems = [...groupItems].sort((a, b) => a.caseSha256.localeCompare(b.caseSha256));
    const orderKey = await hashJson({ seed: String(seed), workflowKey });
    keyedGroups.push({ orderKey, workflowKey, items: sortedItems });
  }
  keyedGroups.sort((a, b) => a.orderKey.localeCompare(b.orderKey));

  // Keep every workflow group intact on one side, choosing the non-empty prefix
  // whose total case count is closest to targetHoldoutCases.
  const targetHoldoutCases = Math.max(1, Math.min(cases.length - 1, Math.round(cases.length * holdoutFraction)));
  let bestSplitIndex = 1;
  let bestDistance = Number.POSITIVE_INFINITY;
  let runningCount = 0;
  for (let i = 0; i < keyedGroups.length - 1; i += 1) {
    runningCount += keyedGroups[i].items.length;
    const distance = Math.abs(runningCount - targetHoldoutCases);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestSplitIndex = i + 1;
    }
  }

  const holdoutGroups = keyedGroups.slice(0, bestSplitIndex);
  const devGroups = keyedGroups.slice(bestSplitIndex);
  const holdoutCases = holdoutGroups.flatMap((g) => g.items);
  const devCases = devGroups.flatMap((g) => g.items);

  const holdoutSha256 = await hashJson(holdoutCases.map((c) => c.caseSha256));
  const devSha256 = await hashJson(devCases.map((c) => c.caseSha256));
  const body = {
    schema: FAILURE_COHORT_SCHEMA,
    cohortId: cleanId,
    seed: String(seed),
    frozenAt,
    totalCases: cases.length,
    workflowGroupCount: keyedGroups.length,
    devCount: devCases.length,
    holdoutCount: holdoutCases.length,
    devSha256,
    holdoutSha256,
    devCaseIds: devCases.map((c) => c.runId),
    holdoutCaseIds: holdoutCases.map((c) => c.runId),
    devWorkflowKeys: devGroups.map((g) => g.workflowKey),
    holdoutWorkflowKeys: holdoutGroups.map((g) => g.workflowKey),
    devCases,
    holdoutCases,
  };
  const cohortSha256 = await hashJson(body);
  return Object.freeze({ ...body, cohortSha256 });
}

export default {
  FAILURE_CASE_SCHEMA,
  FAILURE_COHORT_SCHEMA,
  captureFailedRun,
  approveFailureExport,
  serializeFailureForExport,
  freezeFailureCohort,
};
