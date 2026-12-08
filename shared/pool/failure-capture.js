/**
 * @fileoverview Local-first failure-to-replayable-test capture and frozen-holdout
 * cohort sealing for Reploid. Traces stay local by default and fail closed on export
 * until the owner explicitly approves export.
 */

import { hashJson } from '../vendor/reploid/artifacts/signatures.js';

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

/**
 * Captures a failed or interrupted run into a self-contained replayable test case.
 * Local-only by default (exportPolicy.approved = false).
 */
export async function captureFailedRun({
  runId,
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
 * Freezes a deterministic train/holdout split of captured failure cases before any
 * candidate (harness fix or trained adapter) is evaluated.
 */
export async function freezeFailureCohort(cases = [], {
  cohortId,
  holdoutFraction = 0.4,
  seed = 'v1',
  frozenAt = new Date().toISOString(),
} = {}) {
  const cleanId = requireNonEmptyString(cohortId, 'cohortId');
  if (!Array.isArray(cases) || cases.length < 2) {
    throw new TypeError('freezeFailureCohort requires at least 2 failure cases');
  }
  if (!(holdoutFraction > 0 && holdoutFraction < 1)) {
    throw new RangeError('holdoutFraction must be strictly between 0 and 1');
  }

  // Deterministic permutation keyed by (seed, caseSha256) so split is reproducible and tamper-evident.
  const keyed = [];
  for (const item of cases) {
    if (!item || item.schema !== FAILURE_CASE_SCHEMA || !item.caseSha256) {
      throw new TypeError('Every cohort item must be a valid reploid.failure-case/v1');
    }
    const orderKey = await hashJson({ seed, caseSha256: item.caseSha256 });
    keyed.push({ orderKey, item });
  }
  keyed.sort((a, b) => a.orderKey.localeCompare(b.orderKey));

  const holdoutCount = Math.max(1, Math.min(keyed.length - 1, Math.round(keyed.length * holdoutFraction)));
  const holdoutCases = keyed.slice(0, holdoutCount).map((k) => k.item);
  const devCases = keyed.slice(holdoutCount).map((k) => k.item);

  const holdoutSha256 = await hashJson(holdoutCases.map((c) => c.caseSha256));
  const devSha256 = await hashJson(devCases.map((c) => c.caseSha256));
  const body = {
    schema: FAILURE_COHORT_SCHEMA,
    cohortId: cleanId,
    seed: String(seed),
    frozenAt,
    totalCases: keyed.length,
    devCount: devCases.length,
    holdoutCount: holdoutCases.length,
    devSha256,
    holdoutSha256,
    devCaseIds: devCases.map((c) => c.runId),
    holdoutCaseIds: holdoutCases.map((c) => c.runId),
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
