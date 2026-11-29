// Portable evidence for the single-provider, silent-buyer regtest rehearsal.
import assert from 'node:assert/strict';
import { hashJson } from '../../packages/reploid/src/artifacts/signatures.js';
import { participantIdFor, isCanonicalParticipantProof, signAsParticipant, verifyParticipantSignature } from '../../packages/reploid/src/artifacts/participant-proofs.js';
import { runPublicPatch, verifyPatchRejection } from './patch-referee.js';

const domain = kind => 'reploid.patch-rehearsal/v1/' + kind;
const height = value => Number.isSafeInteger(value) && value > 0 && value < 500000000;

export async function attest(kind, body, ...parties) {
  const signatures = await Promise.all(parties.map(async identity => ({
    publicJwk: identity.publicJwk, signature: await signAsParticipant(identity, domain(kind), body),
  })));
  return { kind, body, signatures };
}

async function checkRecord(record, kind, ...participants) {
  assert.equal(record.kind, kind);
  const needed = new Set(participants);
  assert.equal(record.signatures.length, needed.size, 'wrong signature count');
  for (const { publicJwk, signature } of record.signatures) {
    assert.ok(isCanonicalParticipantProof(publicJwk, signature));
    assert.ok(needed.delete(await participantIdFor(publicJwk)), 'unexpected or duplicate signer');
    assert.ok(await verifyParticipantSignature(publicJwk, domain(kind), record.body, signature), 'invalid signature');
  }
}

export async function checkPatchLease(job, lease) {
  const { buyer, provider, witness, referee, spec } = job.body;
  assert.equal(new Set([buyer, provider, witness, referee]).size, 4);
  assert.equal(job.body.maxLeases, 1);
  await checkRecord(job, 'job', buyer);
  const { jobDigest, deposit, terms } = lease.body;
  assert.equal(jobDigest, await hashJson(job));
  await checkRecord(deposit, 'test-deposit', referee);
  assert.deepEqual(deposit.body, { jobDigest, spec, termsDigest: await hashJson(terms) });
  await checkRecord(lease, 'lease', buyer, provider);
  assert.equal(terms.network, 'bitcoin-regtest');
  assert.ok([terms.submitHeight, terms.verdictHeight, terms.refundHeight].every(height));
  assert.ok(terms.submitHeight < terms.verdictHeight && terms.refundHeight >= terms.verdictHeight + 3,
    'lease must reserve time for review and payout before refund');
  return hashJson(lease);
}

// The agreed witness acknowledges the delivered bytes and closes its inbox for buyer verdicts.
// This profile derives defaults only after that signed checkpoint, including in historical replay.
export async function readPatchCase({ job, lease, submission, inbox }, fundingHeight, currentHeight) {
  const leaseDigest = await checkPatchLease(job, lease);
  const { witness, provider } = job.body;
  const { terms } = lease.body;
  assert.ok(height(fundingHeight) && fundingHeight <= terms.submitHeight);
  await checkRecord(inbox, 'inbox-close', witness);
  assert.ok(height(currentHeight) && height(inbox.body.atHeight) && currentHeight >= inbox.body.atHeight);
  assert.ok(inbox.body.atHeight > terms.verdictHeight && inbox.body.atHeight < terms.refundHeight);
  assert.equal(inbox.body.leaseDigest, leaseDigest);
  assert.equal(inbox.body.buyerVerdict, null, 'this profile covers buyer silence only');
  assert.equal(inbox.body.submissionDigest, submission === null ? null : await hashJson(submission));
  if (submission === null) return { leaseDigest, status: 'EXPIRED_NO_DELIVERY' };
  await checkRecord(submission, 'submission', provider, witness);
  const { body } = submission;
  assert.equal(body.leaseDigest, leaseDigest);
  assert.ok(height(body.receivedHeight) && body.receivedHeight >= fundingHeight && body.receivedHeight <= terms.submitHeight,
    'delivery outside the funded submission window');
  const result = runPublicPatch(job.body.spec, body.patch);
  assert.equal(result.patchDigest, body.patchDigest);
  assert.ok(result.passed && !result.baselinePassed, 'expected public-passing change');
  return { leaseDigest, status: 'BUYER_DEFAULT' };
}

export async function checkPatchResolution(records, fundingHeight, currentHeight) {
  const state = await readPatchCase(records, fundingHeight, currentHeight);
  const { resolution, job, lease, inbox, submission } = records;
  await checkRecord(resolution, 'resolution', job.body.referee);
  const { body } = resolution;
  assert.equal(body.leaseDigest, state.leaseDigest);
  assert.equal(body.status, state.status);
  assert.equal(body.inboxDigest, await hashJson(inbox));
  assert.ok(height(body.atHeight) && inbox.body.atHeight <= body.atHeight && body.atHeight <= currentHeight
    && body.atHeight <= lease.body.terms.refundHeight - 2, 'referee verdict outside settlement window');
  let verdict = 'NO_DELIVERY';
  if (submission === null) assert.equal(body.review, null);
  else {
    const { spec } = job.body;
    const { patch, patchDigest } = submission.body;
    assert.equal(body.review.patchDigest, patchDigest);
    if (body.review.holdoutPassed === true) {
      assert.deepEqual(body.review, { patchDigest, publicPassed: true, holdoutPassed: true,
        publicResults: runPublicPatch(spec, patch).publicResults });
      verdict = 'ACCEPTED';
    } else {
      assert.deepEqual(body.review, verifyPatchRejection(spec, patch, body.review.holdoutOpening));
      verdict = 'REJECTED_HOLDOUT';
    }
  }
  assert.equal(body.verdict, verdict);
  return { ...state, verdict, destination: verdict === 'ACCEPTED' ? 'provider' : 'buyer' };
}
