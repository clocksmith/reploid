/** Portable whole-model job agreement. The Bitcoin regtest profile uses indivisible satoshis.
 * Admission also requires the provider's own node to verify the live funding and refund. */
import { isDigest, isParticipantId } from '../../packages/reploid/src/contracts/identifiers.js';
import { hashJson } from '../../packages/reploid/src/artifacts/signatures.js';
import { createPeerIdFromPublicJwk } from '../../packages/reploid/src/artifacts/identity.js';
import { normalizeParticipantPublicKey, signAsParticipant, verifyParticipantSignature } from '../../packages/reploid/src/artifacts/participant-proofs.js';
import { verifyReceipt } from '../../packages/reploid/src/artifacts/receipt.js';

const schema = 'reploid.paid-job/v1';
const exact = (value, fields) => value && Object.getPrototypeOf(value) === Object.prototype
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const positive = value => Number.isSafeInteger(value) && value > 0;
const address = value => typeof value === 'string' && /^bcrt1[ac-hj-np-z02-9]{14,70}$/.test(value);
const escrowKey = value => typeof value === 'string' && /^(02|03)[a-f0-9]{64}$/.test(value);

export async function paidJobDigest(terms) {
  if (!exact(terms, ['schema', 'jobId', 'modelIdentity', 'serviceDigest', 'buyerId', 'providers', 'rail', 'acceptBy'])
    || terms.schema !== schema || typeof terms.jobId !== 'string' || !/^[a-f0-9]{32}$/.test(terms.jobId)
    || !isDigest(terms.modelIdentity) || !isDigest(terms.serviceDigest) || !isParticipantId(terms.buyerId)
    || !positive(terms.acceptBy) || !Array.isArray(terms.providers) || terms.providers.length !== 1) {
    throw new Error('Invalid whole-model paid job');
  }
  const [provider] = terms.providers, rail = terms.rail;
  if (!exact(provider, ['participantId', 'payoutAddress', 'amount']) || !isParticipantId(provider.participantId)
    || provider.participantId === terms.buyerId || !address(provider.payoutAddress) || !positive(provider.amount)) {
    throw new Error('Invalid paid job provider or payout');
  }
  if (!exact(rail, ['network', 'asset', 'escrowAddress', 'refundAddress', 'refundHeight', 'spendFee', 'buyerKey', 'providerKey', 'arbiterKey'])
    || rail.network !== 'bitcoin-regtest' || rail.asset !== 'sat' || !address(rail.escrowAddress) || !address(rail.refundAddress)
    || new Set([rail.escrowAddress, rail.refundAddress, provider.payoutAddress]).size !== 3
    || !positive(rail.refundHeight) || rail.refundHeight >= 500000000 || !positive(rail.spendFee)
    || provider.amount + rail.spendFee > 2100000000000000
    || ![rail.buyerKey, rail.providerKey, rail.arbiterKey].every(escrowKey)
    || new Set([rail.buyerKey, rail.providerKey, rail.arbiterKey]).size !== 3) {
    throw new Error('Invalid regtest escrow terms');
  }
  return (await hashJson(terms)).slice('sha256:'.length);
}

/** Each party signs with the same portable participant identity used by Reploid's execution receipts. */
export async function signPaidJob(terms, identity) {
  const digest = await paidJobDigest(terms);
  const publicJwk = normalizeParticipantPublicKey(identity.publicJwk);
  if (!publicJwk || ![terms.buyerId, terms.providers[0].participantId].includes(await createPeerIdFromPublicJwk(publicJwk))) {
    throw new Error('Signer is not a party to this job');
  }
  return { publicJwk, signature: await signAsParticipant(identity, schema, digest) };
}

/** Supply the current time (UTC seconds) when admitting new work. Historical replay verifies the original agreement. */
export async function verifyPaidJobAgreement({ terms, signatures }, { at } = {}) {
  const digest = await paidJobDigest(terms);
  if (at !== undefined && (!positive(at) || at >= terms.acceptBy)) throw new Error('Paid job offer expired or clock invalid');
  const required = new Set([terms.buyerId, terms.providers[0].participantId]);
  if (!Array.isArray(signatures) || signatures.length !== required.size) throw new Error('Both parties must sign');
  for (const proof of signatures) {
    const publicJwk = normalizeParticipantPublicKey(proof?.publicJwk);
    if (!publicJwk || !required.delete(await createPeerIdFromPublicJwk(publicJwk))
      || !await verifyParticipantSignature(publicJwk, schema, digest, proof.signature)) throw new Error('Invalid paid job signature');
  }
  return digest;
}

/** A buyer countersigns its accepted delivery. The normal execution receipt binds the model and request ID. */
export async function verifyPaidJobDelivery(agreement, receipt) {
  const digest = await verifyPaidJobAgreement(agreement);
  const { terms } = agreement;
  if (![2, 3].includes(receipt?.version) || receipt.jobHash !== 'request:' + digest
    || receipt.modelIdentity !== terms.modelIdentity || receipt.consumer !== terms.buyerId
    || receipt.provider !== terms.providers[0].participantId || receipt.status !== 'completed'
    || !positive(receipt.outputTokens) || receipt.usage !== 'raw-model-tokens/v1') throw new Error('Delivery does not match the paid inference job');
  const { providerValid, consumerValid } = await verifyReceipt(receipt);
  if (!providerValid || !consumerValid) throw new Error('Delivery requires both execution signatures');
  return digest;
}
