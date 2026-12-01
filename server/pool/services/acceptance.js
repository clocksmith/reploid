export { compactAgreementForAcceptance } from '../../../shared/vendor/reploid/artifacts/acceptance.js';
/**
 * @fileoverview Requester-acceptance summary construction for verified Pool receipts.
 */

import { acceptanceReceiptHashes, priceAcceptance, recordedEarningsCap } from '../../../shared/pool/acceptance-pricing.js';
import { POOL_CONFIG_HASH, POOL_CONFIG_VERSION } from '../config.js';
import { deriveProviderAdmission } from '../runtime-profile.js';
import { getPolicy } from '../policy-router.js';
import { hashJson } from '../hash.js';

/** The earnings cap of a record's provider under its admission now, null for none. Prices only a record that carries no cap. */
async function currentEarningsCap({ store, job, record }) {
  const provider = await store.getProvider?.(record.providerId);
  const reputation = await store.getReputation?.(record.providerId);
  const admission = deriveProviderAdmission({ provider: provider || {}, reputation: reputation || {}, policy: getPolicy(job?.policyId) || {} });
  return admission?.lane?.earningsCapPerAcceptance ?? null;
}

/**
 * The receipt as a requester is given it. One that carries no cap goes with the cap the coordinator prices it under
 * (`resolvedEarningsCap`, null for none), which a requester cannot derive.
 */
export async function pricedReceiptView({ store, record }) {
  if (recordedEarningsCap(record) !== undefined) return record;
  const job = record.jobId ? await store.getJob(record.jobId) : null;
  return { ...record, resolvedEarningsCap: await currentEarningsCap({ store, job, record }) };
}

export async function buildAcceptanceSummary({ store, job, receiptHash, version = 2 } = {}) {
  const records = [];
  const resolvedCaps = new Map();
  for (const currentReceiptHash of acceptanceReceiptHashes({ job, receiptHash, version })) {
    const record = await store.getReceipt(currentReceiptHash);
    if (!record?.verifierDecision?.accepted) continue;
    records.push(record);
    // Read for every record, priced or not: a settlement captures each provider's reputation revision through it.
    resolvedCaps.set(record.receiptHash, await currentEarningsCap({ store, job, record }));
  }
  const { payload, agreedRecords, multiplier, pointSpend } = priceAcceptance({ job, receiptHash, records, version,
    policyConfigVersion: POOL_CONFIG_VERSION, policyConfigHash: POOL_CONFIG_HASH, resolvedCaps });
  return {
    ...payload,
    receiptHash,
    agreementHash: hashJson(payload),
    agreedRecords,
    multiplier,
    totalProviderPoints: pointSpend
  };
}
