/**
 * @fileoverview The price of one requester acceptance, for the requester that signs it and the coordinator that checks
 * it (server/pool/services/acceptance.js). Pure: each side loads the records and hashes the payload itself.
 */
import { compactAgreementForAcceptance, canonicalAcceptanceAgreement } from '../../packages/reploid/src/artifacts/index.js';

export function calculateReceiptPoints(receiptRecord, { multiplier = 1 } = {}) {
  const receipt = receiptRecord?.receipt || {};
  const outputTokens = Number(receipt?.tokenCounts?.output || 0);
  const inputTokens = Number(receipt?.tokenCounts?.input || 0);
  const basePoints = Math.max(1, outputTokens + Math.floor(inputTokens / 4));
  return Math.max(1, Math.floor(basePoints * multiplier));
}

/** The receipts one acceptance pays: the accepted agreement's, else the job's (v2), else the one named. v2 sorts them. */
export function acceptanceReceiptHashes({ job, receiptHash, version = 2 } = {}) {
  let selected = [receiptHash];
  if (Array.isArray(job?.agreement?.receiptHashes) && job.agreement.status === 'accepted') selected = job.agreement.receiptHashes;
  else if (version === 2 && Array.isArray(job?.receiptHashes) && job.receiptHashes.length > 0) selected = job.receiptHashes;
  return version === 2 ? [...selected].sort() : selected;
}

/**
 * The earnings cap a receipt record carries from its assignment: a number, or null for "no cap" when the scheduler
 * recorded that it resolved one (`earningsCapResolved`). Undefined means none is recorded, as for records made before
 * the scheduler wrote that marker: a bare null in those does not say whether the provider was uncapped.
 */
export function recordedEarningsCap(record) {
  const admission = record?.providerAdmission;
  const cap = admission?.earningsCapPerAcceptance ?? undefined;
  if (cap !== undefined) return cap;
  return admission?.earningsCapResolved === true ? null : undefined;
}

/** A cap that is not a number is no cap. */
const capped = (points, cap) => (cap !== null && cap !== undefined && Number.isFinite(Number(cap)) ? Math.min(points, Number(cap)) : points);

/** What an acceptance states of its job; the v1 payload is hashed with exactly these members. */
const jobTerms = (job, { policyConfigVersion, policyConfigHash }) => ({
  jobId: job?.jobId || null,
  requesterId: job?.requesterId || null,
  policyId: job?.policyId || null,
  policyConfigVersion: job?.policyConfigVersion || policyConfigVersion,
  policyConfigHash: job?.policyConfigHash || policyConfigHash,
  agreement: compactAgreementForAcceptance(job?.agreement || null)
});

/**
 * `records` are the loaded receipt records. `resolvedCaps` (a Map of receipt hash to cap, null for none) prices the
 * records that carry no cap: the coordinator resolves it from the provider's admission now and returns it with the
 * receipt (`resolvedEarningsCap`), because the requester cannot derive it. Returns the payload both sides hash.
 */
export function priceAcceptance({ job, receiptHash, records = [], version = 2, policyConfigVersion, policyConfigHash, resolvedCaps = new Map() }) {
  const receiptHashes = acceptanceReceiptHashes({ job, receiptHash, version });
  const byHash = new Map(records.map(record => [record.receiptHash, record]));
  const agreedRecords = receiptHashes.map(hash => byHash.get(hash)).filter(record => record?.verifierDecision?.accepted);
  const multiplier = 1 / Math.max(1, receiptHashes.length);
  const providerPoints = agreedRecords.map(record => {
    const recorded = recordedEarningsCap(record);
    return { receiptHash: record.receiptHash, providerId: record.providerId,
      points: capped(calculateReceiptPoints(record, { multiplier }), recorded === undefined ? resolvedCaps.get(record.receiptHash) : recorded) };
  });
  const pointSpend = providerPoints.reduce((sum, entry) => sum + entry.points, 0);
  const terms = { ...jobTerms(job, { policyConfigVersion, policyConfigHash }), receiptHash, receiptHashes, pointSpend, providerPoints };
  const payload = version === 2 ? canonicalAcceptanceAgreement({ ...terms,
    assignmentAttemptId: job?.assignmentAttemptId ?? null, ringAttemptId: job?.ringAttemptId ?? null }) : terms;
  return { payload, agreedRecords, multiplier, pointSpend };
}
