// @vitest-environment node
// One price per acceptance: what the requester signs (shared/pool) and what the coordinator expects (server/pool) are
// the same for every recorded and unrecorded cap. The record the requester prices is the one the receipt route returns.
import { describe, expect, it } from 'vitest';
import express from 'express';
import { createPoolStore } from '../../server/pool/store.js';
import createPoolRouter from '../../server/pool/routes.js';
import { LAUNCH_MODEL } from '../../server/pool/model-contract.js';
import { makePublicProteinJobFields } from '../helpers/pool-sequence-fixture.js';
import { assignJob } from '../../server/pool/scheduler.js';
import { buildAcceptanceSummary as coordinatorSummary } from '../../server/pool/services/acceptance.js';
import { calculateReceiptPoints as coordinatorPoints } from '../../server/pool/points.js';
import { getPolicy } from '../../server/pool/policy-router.js';
import { buildAcceptanceSummary as requesterSummary, calculateReceiptPoints, countersignReceipt, createSigningKeyPair, exportPublicKey } from '../../shared/pool/inference-receipt.js';

const TRUSTED = { acceptedReceipts: 5, rejectedReceipts: 0, timeouts: 0 };
const POLICY = 'fastest_receipt';

/** A job with one accepted receipt whose stored record carries `providerAdmission`, and its provider's reputation now. */
async function fixture({ providerAdmission, reputation = null, policyId = POLICY }) {
  const store = createPoolStore(), keys = await createSigningKeyPair();
  const base = { jobId: 'job', requesterId: 'requester', providerId: 'provider', assignmentAttemptId: 1 };
  await store.registerProvider({ providerId: 'provider' });
  await store.createJob({ jobId: 'job', requesterId: 'requester', requesterPublicKey: await exportPublicKey(keys.publicKey), policyId });
  await store.createAssignment({ assignmentId: 'assignment', ...base, policyId });
  await store.updateAssignment('assignment', { status: 'receipt_verified' });
  await store.saveReceipt('receipt', { ...base, assignmentId: 'assignment', verifierDecision: { accepted: true }, ...(providerAdmission === undefined ? {} : { providerAdmission }),
    receipt: { providerId: 'provider', requesterId: 'requester', tokenCounts: { input: 40, output: 50 } } });
  await store.updateJob('job', { status: 'receipt_verified', receiptHash: 'receipt', receiptHashes: ['receipt'], assignmentIds: ['assignment'], assignmentAttemptId: 1 });
  const priced = reputation ? { ...store, getReputation: async () => reputation } : store;
  return { store: priced, keys, job: await store.getJob('job') };
}

/** The receipt as the coordinator's `GET /receipts/:hash` returns it. */
async function fetchReceipt(store, hash = 'receipt') {
  const app = express();
  app.use('/pool', createPoolRouter({ store, allowUnauthenticatedLocal: true }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => { server.once('listening', resolve); });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/pool/receipts/${hash}`);
    expect(response.status).toBe(200);
    return await response.json();
  } finally { await new Promise(resolve => { server.close(resolve); }); }
}

const CASES = [
  ['a recorded cap', { earningsCapPerAcceptance: 2 }, 2],
  ['a recorded cap above the price', { earningsCapPerAcceptance: 1000 }, 60],
  ['a recorded zero cap', { earningsCapPerAcceptance: 0 }, 0],
  ['a recorded absence of a cap', { earningsCapPerAcceptance: null, earningsCapResolved: true }, 60],
  ['an older null cap', { earningsCapPerAcceptance: null }, 2],
  ['no cap', {}, 2],
  ['no admission', null, 2],
  ['no admission field', undefined, 2]
];

describe('acceptance pricing', () => {
  it.each(CASES)('requester and coordinator price %s alike, for a new provider', async (_name, providerAdmission, points) => {
    const { store, job } = await fixture({ providerAdmission });
    const receipt = await fetchReceipt(store);
    for (const version of [1, 2]) {
      const expected = await coordinatorSummary({ store, job, receiptHash: 'receipt', version });
      const signed = await requesterSummary({ job, receiptHash: 'receipt', receiptRecords: [receipt], version });
      expect(expected.pointSpend).toBe(points);
      expect(signed.providerPoints).toEqual(expected.providerPoints);
      expect(signed.agreementHash).toBe(expected.agreementHash);
    }
  });

  it.each(CASES)('requester and coordinator price %s alike, for a trusted provider', async (_name, providerAdmission) => {
    const { store, job } = await fixture({ providerAdmission, reputation: TRUSTED });
    const receipt = await fetchReceipt(store);
    const expected = await coordinatorSummary({ store, job, receiptHash: 'receipt' });
    const signed = await requesterSummary({ job, receiptHash: 'receipt', receiptRecords: [receipt] });
    expect(expected.pointSpend).toBe(Number.isFinite(providerAdmission?.earningsCapPerAcceptance) ? Math.min(60, providerAdmission.earningsCapPerAcceptance) : 60);
    expect(signed.agreementHash).toBe(expected.agreementHash);
  });

  it('the coordinator settles what the requester signed for a receipt with no recorded cap', async () => {
    const { store, keys, job } = await fixture({ providerAdmission: null });
    const receipt = await fetchReceipt(store);
    const summary = await requesterSummary({ job, receiptHash: 'receipt', receiptRecords: [receipt] });
    const acceptance = await countersignReceipt({ ...summary, receiptHash: 'receipt', requesterId: 'requester', accepted: true }, keys.privateKey);
    await store.settleReceiptAcceptance({ receiptHash: 'receipt', acceptance });
    expect((await store.listLedger('requester')).map(event => event.points).sort()).toEqual([-2, 2]);
    // Nothing derived is written back to the record.
    expect(await store.getReceipt('receipt')).not.toHaveProperty('resolvedEarningsCap');
  });

  it('the receipt route states a resolved cap only for a record that carries none', async () => {
    const recorded = await fixture({ providerAdmission: { earningsCapPerAcceptance: 2 } });
    expect(await fetchReceipt(recorded.store)).not.toHaveProperty('resolvedEarningsCap');
    const unrecorded = await fixture({ providerAdmission: null });
    expect((await fetchReceipt(unrecorded.store)).resolvedEarningsCap).toBe(2);
    const trusted = await fixture({ providerAdmission: null, reputation: TRUSTED });
    expect((await fetchReceipt(trusted.store)).resolvedEarningsCap).toBeNull();
  });

  it('prices points with one formula', () => { expect(coordinatorPoints).toBe(calculateReceiptPoints); });
});

describe('the scheduler records the cap each assignment is priced under', () => {
  it.each([['a new provider', {}, 2], ['a trusted provider', TRUSTED, null]])('%s on a policy without a ring', async (_name, reputation, cap) => {
    const base = createPoolStore(), store = { ...base, getReputation: async () => ({ score: 100, ...reputation }) };
    await store.registerProvider({ providerId: 'provider', models: [{ ...LAUNCH_MODEL }], availability: { acceptedPolicies: [POLICY], maxTokensPerJob: 256 } });
    const job = await store.createJob({ jobId: 'job', requesterId: 'requester', policyId: POLICY, modelRequirements: { ...LAUNCH_MODEL }, ...await makePublicProteinJobFields() });
    const assigned = await assignJob({ store, job, policy: getPolicy(POLICY) });
    expect(assigned).toMatchObject({ ok: true });
    expect(assigned.assignment.providerAdmission).toMatchObject({ earningsCapPerAcceptance: cap, earningsCapResolved: true });
  });
});
