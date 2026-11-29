// @vitest-environment node
// Portable job admission and delivery checks. No wallet or chain is used by these tests.
import { beforeAll, describe, expect, it } from 'vitest';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { countersignReceipt, createReceiptDraft, signReceiptDraft } from '../../packages/reploid/src/artifacts/receipt.js';
import { paidJobDigest, signPaidJob, verifyPaidJobAgreement, verifyPaidJobDelivery } from '../../scripts/settlement/paid-job.js';

const digest = hex => 'sha256:' + hex.repeat(64);
const acceptBy = 1_800_000_000;
let buyer, provider, stranger, terms, agreement, jobHash;

async function signAgreement(job) {
  return { terms: job, signatures: await Promise.all([signPaidJob(job, buyer), signPaidJob(job, provider)]) };
}

async function delivery(fields = {}, signer = provider, recipient = buyer) {
  const draft = await createReceiptDraft({
    version: 2, provider: signer.peerId, consumer: recipient.peerId, jobHash, model: 'test-model',
    modelIdentity: terms.modelIdentity, inputDigest: digest('1'), outputDigest: digest('2'),
    inputTokens: 3, outputTokens: 1, usage: 'raw-model-tokens/v1', status: 'completed',
    stopReason: 'eos', cleanup: 'settled', adapterIdentities: [], ownerPolicyDigest: null,
    timestamp: (acceptBy - 1) * 1000, ...fields
  });
  return countersignReceipt(await signReceiptDraft(draft, signer), recipient);
}

beforeAll(async () => {
  [buyer, provider, stranger] = await Promise.all(['Ed25519', 'ECDSA', 'Ed25519'].map(algorithm => createSigningIdentity({ algorithm })));
  terms = {
    schema: 'reploid.paid-job/v1', jobId: '1'.repeat(32), modelIdentity: digest('a'), serviceDigest: digest('b'),
    buyerId: buyer.peerId, acceptBy, providers: [{ participantId: provider.peerId, amount: 10_000,
      payoutAddress: 'bcrt1qqyqszqgpqyqszqgpqyqszqgpqyqszqgpvxat9t' }],
    rail: { network: 'bitcoin-regtest', asset: 'sat', refundHeight: 250, spendFee: 400,
      escrowAddress: 'bcrt1qqgpqyqszqgpqyqszqgpqyqszqgpqyqszazmwwa', refundAddress: 'bcrt1qqvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcruj60yu',
      buyerKey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
      providerKey: '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
      arbiterKey: '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9' }
  };
  agreement = await signAgreement(terms);
  jobHash = 'request:' + await paidJobDigest(terms);
});

describe('whole-model paid agreement', () => {
  it('admits a jointly signed offer until the exclusive deadline and allows historical verification', async () => {
    const expected = await paidJobDigest(terms);
    await expect(verifyPaidJobAgreement(agreement, { at: acceptBy - 1 })).resolves.toBe(expected);
    await expect(verifyPaidJobAgreement(agreement)).resolves.toBe(expected);
    for (const at of [acceptBy, acceptBy + 1, 0, NaN, acceptBy - 0.5]) {
      await expect(verifyPaidJobAgreement(agreement, { at })).rejects.toThrow(/clock|expired/);
    }
  });

  it('binds the amount, destination, fee, refund height and service to both signatures', async () => {
    for (const changes of [
      { providers: [{ ...terms.providers[0], amount: 11_000 }] },
      { providers: [{ ...terms.providers[0], payoutAddress: 'bcrt1qqszqgpqyqszqgpqyqszqgpqyqszqgpqyuza2rq' }] },
      { rail: { ...terms.rail, spendFee: 401 } },
      { rail: { ...terms.rail, refundHeight: 249 } },
      { serviceDigest: digest('c') }
    ]) {
      await expect(verifyPaidJobAgreement({ ...agreement, terms: { ...terms, ...changes } })).rejects.toThrow(/signature/);
    }
  });

  it('requires one valid signature from each named party', async () => {
    const [buyerProof, providerProof] = agreement.signatures;
    await expect(signPaidJob(terms, stranger)).rejects.toThrow(/not a party/);
    for (const signatures of [
      [buyerProof], [providerProof, providerProof],
      [buyerProof, { ...providerProof, signature: buyerProof.signature }],
      [buyerProof, { ...providerProof, publicJwk: stranger.publicJwk }]
    ]) {
      await expect(verifyPaidJobAgreement({ terms, signatures })).rejects.toThrow();
    }
  });
});

describe('whole-model paid delivery', () => {
  it.each([2, 3])('accepts the countersigned matching version %i receipt', async version => {
    const fields = version === 3 ? { version, settingsDigest: digest('c') } : { version };
    await expect(verifyPaidJobDelivery(agreement, await delivery(fields))).resolves.toBe(await paidJobDigest(terms));
  });

  it('rejects an otherwise valid receipt from a second independently signed job between the same parties', async () => {
    const other = await signAgreement({ ...terms, jobId: '2'.repeat(32) });
    const otherReceipt = await delivery({ jobHash: 'request:' + await paidJobDigest(other.terms) });
    await expect(verifyPaidJobDelivery(other, otherReceipt)).resolves.toBe(await paidJobDigest(other.terms));
    await expect(verifyPaidJobDelivery(agreement, otherReceipt)).rejects.toThrow(/does not match/);
  });

  it('requires measured token output for the specified model, buyer and provider', async () => {
    for (const receipt of [
      await delivery({ outputTokens: 0 }), await delivery({ usage: 'reploid.mesh-operation-units/v1' }),
      await delivery({ modelIdentity: digest('c') }), await delivery({}, stranger), await delivery({}, provider, stranger),
      { ...await delivery(), status: 'cancelled' }
    ]) {
      await expect(verifyPaidJobDelivery(agreement, receipt)).rejects.toThrow(/does not match/);
    }
  });

  it('rejects an incomplete countersignature and any output changed after signing', async () => {
    const receipt = await delivery();
    for (const changes of [{ consumerSignature: null }, { providerSignature: null }, { outputDigest: digest('e') }]) {
      await expect(verifyPaidJobDelivery(agreement, { ...receipt, ...changes })).rejects.toThrow(/execution signatures/);
    }
  });
});
