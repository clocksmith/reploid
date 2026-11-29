// @vitest-environment node
import { beforeAll, expect, it } from 'vitest';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { hashJson } from '../../packages/reploid/src/artifacts/signatures.js';
import { attest, checkPatchLease, readPatchCase } from '../../scripts/settlement/patch-agreement.js';
import { createPatchFixture, patchDigest } from '../../scripts/settlement/patch-referee.js';

let buyer, provider, referee, witness, fixture, job, lease, leaseDigest;
beforeAll(async () => {
  [buyer, provider, referee, witness] = await Promise.all(
    Array.from({ length: 4 }, () => createSigningIdentity({ algorithm: 'Ed25519' })));
  fixture = createPatchFixture();
  job = await attest('job', { buyer: buyer.peerId, provider: provider.peerId, referee: referee.peerId,
    witness: witness.peerId, maxLeases: 1, spec: fixture.jobSpec }, buyer);
  const jobDigest = await hashJson(job);
  const terms = { network: 'bitcoin-regtest', submitHeight: 114, verdictHeight: 118, refundHeight: 122 };
  const deposit = await attest('test-deposit', { jobDigest, spec: fixture.jobSpec, termsDigest: await hashJson(terms) }, referee);
  lease = await attest('lease', { jobDigest, deposit, terms }, buyer, provider);
  leaseDigest = await checkPatchLease(job, lease);
});

async function delivered(receivedHeight, signer, atHeight = 119) {
  const patch = fixture.workingPatch;
  const submission = await attest('submission', { leaseDigest, receivedHeight, patch, patchDigest: patchDigest(patch) },
    provider, signer);
  const inbox = await attest('inbox-close', { leaseDigest, atHeight, buyerVerdict: null,
    submissionDigest: await hashJson(submission) }, witness);
  return { job, lease, inbox, submission };
}

it('requires the named delivery witness even when the worker and referee agree', async () => {
  await expect(readPatchCase(await delivered(114, referee), 111, 119)).rejects.toThrow(/signer/);
  await expect(readPatchCase(await delivered(114, witness), 111, 119)).resolves.toMatchObject({ status: 'BUYER_DEFAULT' });
});

it('refuses late delivery, premature silence claims and removed submissions', async () => {
  await expect(readPatchCase(await delivered(115, witness), 111, 119)).rejects.toThrow(/delivery/);
  await expect(readPatchCase(await delivered(114, witness, 118), 111, 119)).rejects.toThrow();
  const records = await delivered(114, witness);
  await expect(readPatchCase({ ...records, submission: null }, 111, 119)).rejects.toThrow();
});

it('requires a separate refund window even when both parties sign', async () => {
  const terms = { ...lease.body.terms, refundHeight: 118 };
  const deposit = await attest('test-deposit', { ...lease.body.deposit.body, termsDigest: await hashJson(terms) }, referee);
  const unsafe = await attest('lease', { ...lease.body, deposit, terms }, buyer, provider);
  await expect(checkPatchLease(job, unsafe)).rejects.toThrow(/review and payout/);
});

it('requires the pre-lease test custody acknowledgement from the selected referee', async () => {
  const fake = await attest('test-deposit', lease.body.deposit.body, buyer);
  const uncustodied = await attest('lease', { ...lease.body, deposit: fake }, buyer, provider);
  await expect(checkPatchLease(job, uncustodied)).rejects.toThrow(/signer/);
});
