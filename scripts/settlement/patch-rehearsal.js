// One disconnected chain per case. No Reploid host, directory, credentials or payment SDK.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { hashJson } from '../../packages/reploid/src/artifacts/signatures.js';
import { withRegtest } from './bitcoin-regtest-core.js';
import { attest, checkPatchLease, checkPatchResolution, readPatchCase } from './patch-agreement.js';
import { createPatchFixture, depositPatchTests, patchDigest, reviewPatch, runPublicPatch } from './patch-referee.js';
import { fundPatchLease, minePatchHeight, preparePatchEscrow, settlePatchFunding, verifyPatchPayment } from './patch-regtest-funding.js';

const cases = ['working', 'failing', 'missing'];
const format = 'reploid.silent-buyer-patch-regtest/v1';
const identity = () => createSigningIdentity({ algorithm: 'Ed25519' });

async function leaseAndFund(rpc, escrow, privateDir, example, provider, referee, witness) {
  const buyer = await identity();
  const { jobSpec, opening, workingPatch, failingPatch } = createPatchFixture();
  const job = await attest('job', { buyer: buyer.peerId, provider: provider.peerId, witness: witness.peerId,
    referee: referee.peerId, maxLeases: 1, spec: jobSpec }, buyer);
  const jobDigest = await hashJson(job);
  const stored = await depositPatchTests(privateDir, jobSpec, opening);
  const deposit = await attest('test-deposit', { jobDigest, spec: stored, termsDigest: await hashJson(escrow.terms) }, referee);
  const lease = await attest('lease', { jobDigest, deposit, terms: escrow.terms }, provider, buyer);
  const leaseDigest = await checkPatchLease(job, lease);
  const funding = await fundPatchLease(rpc, escrow, leaseDigest.slice(7), privateDir);
  return { job, lease, leaseDigest, funding, patch: { working: workingPatch, failing: failingPatch, missing: null }[example] };
}

async function rehearse(rpc, version, example, privateDir) {
  const [provider, referee, witness] = await Promise.all([identity(), identity(), identity()]);
  const escrow = await preparePatchEscrow(rpc);
  const { job, lease, leaseDigest, funding, patch } = await leaseAndFund(rpc, escrow, privateDir, example, provider, referee, witness);
  // The caller has neither the buyer identity nor its wallet from this point.
  const { terms } = escrow;
  assert.equal(await rpc('getblockcount'), funding.fundingHeight);
  // Exercise the latest permitted delivery, where a premature refund would hurt the provider most.
  const receivedHeight = await minePatchHeight(rpc, escrow, terms.submitHeight);
  const inboxFile = join(privateDir, 'delivery.json');
  if (patch !== null) {
    assert.ok(receivedHeight <= terms.submitHeight && runPublicPatch(job.body.spec, patch).passed);
    const submission = await attest('submission', { leaseDigest, receivedHeight, patch, patchDigest: patchDigest(patch) }, provider, witness);
    await writeFile(inboxFile, JSON.stringify(submission), { mode: 0o600, flag: 'wx' });
  }
  await minePatchHeight(rpc, escrow, terms.verdictHeight + 1);
  const atHeight = await rpc('getblockcount');
  let submission = null;
  try { submission = JSON.parse(await readFile(inboxFile, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const inbox = await attest('inbox-close', { leaseDigest, atHeight, buyerVerdict: null,
    submissionDigest: submission === null ? null : await hashJson(submission) }, witness);
  const records = { job, lease, submission, inbox };
  const { status } = await readPatchCase(records, funding.fundingHeight, atHeight);
  const review = submission === null ? null : await reviewPatch(privateDir, job.body.spec, submission.body.patch);
  let verdict = 'NO_DELIVERY';
  if (review) verdict = review.holdoutPassed ? 'ACCEPTED' : 'REJECTED_HOLDOUT';
  records.resolution = await attest('resolution', { leaseDigest, inboxDigest: await hashJson(inbox), atHeight,
    status, verdict, review }, referee);
  const decision = await checkPatchResolution(records, funding.fundingHeight, atHeight);
  const payment = await settlePatchFunding(rpc, escrow, funding, decision.destination);
  const blocks = [];
  for (let i = 1, tip = await rpc('getblockcount'); i <= tip; i++) {
    blocks.push(await rpc('getblock', [await rpc('getblockhash', [i]), 0]));
  }
  return { example, version, records, payment, blocks };
}

async function replay(rpc, item) {
  assert.deepEqual(await rpc('listwallets'), []);
  for (const block of item.blocks) assert.equal(await rpc('submitblock', [block]), null);
  const tip = await rpc('getblockcount');
  assert.equal(tip, item.blocks.length);
  const { records, payment } = item;
  const decision = await checkPatchResolution(records, payment.fundingHeight, tip);
  const expectedVerdict = { working: 'ACCEPTED', failing: 'REJECTED_HOLDOUT', missing: 'NO_DELIVERY' }[item.example];
  assert.equal(decision.verdict, expectedVerdict);
  const confirmed = await verifyPatchPayment(rpc, records.lease.body.terms, decision.leaseDigest.slice(7), payment, decision.destination);
  assert.ok(payment.confirmedHeight > records.resolution.body.atHeight);
  return { example: item.example, status: decision.status, verdict: decision.verdict, ...confirmed };
}

const [command, file, ...extra] = process.argv.slice(2);
assert.ok(['run', 'replay'].includes(command) && file && !extra.length, 'Usage: node patch-rehearsal.js run|replay FILE');
if (command === 'run') {
  const items = [];
  for (const example of cases) {
    const dir = await mkdtemp(join(tmpdir(), 'reploid-referee-'));
    try { items.push(await withRegtest((rpc, version) => rehearse(rpc, version, example, dir))); }
    finally { await rm(dir, { recursive: true, force: true }); }
  }
  await writeFile(file, JSON.stringify({ format, cases: items }) + '\n', { flag: 'wx' });
} else {
  const receipt = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(receipt.format, format);
  assert.deepEqual(receipt.cases.map(item => item.example), cases);
  const results = [];
  for (const item of receipt.cases) results.push(await withRegtest(rpc => replay(rpc, item)));
  console.log(JSON.stringify(results, null, 2));
}
