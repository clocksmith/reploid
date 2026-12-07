// One published adapter, one fixed fee on a countersigned whole-model answer, in the fleet's non-cash unit.
import { verifyAdapterPublication } from '../../shared/pool/adapter-publication-proof.js';
import { signAsParticipant, verifyParticipantSignature } from '../../shared/vendor/reploid/artifacts/participant-proofs.js';
import { assert, same, digest } from './contract.js';

const DOMAIN = 'reploid.fleet-adapter-approval/v1';
export function publicFee(publication) {
  const { publicationHash, packHash, publisher, answerFee } = publication;
  return { ...answerFee, publicationHash, packHash, publisherId: publisher.publisherId };
}

export async function checkPaidPublication(publication) {
  const checked = await verifyAdapterPublication(publication);
  assert(checked.ok && publication.answerFee, 'A signed, promoted, entitled adapter with a private origin and publisher price is required');
}

export function feeForModel(publications, model, mode) {
  const matches = publications.filter(pub => model?.adapterIdentities?.includes(pub.answerFee.adapterIdentity));
  if (!matches.length) return null;
  const publication = matches[0], base = publication.pack.baseModel;
  assert(mode === 'whole-model' && model.adapterIdentities.length === 1 && matches.length === 1
    && base.modelId === model.id && base.manifestHash.replace(/^sha256:/, '') === model.identity?.replace(/^sha256:/, ''),
  'Paid adapter requires its exact base and a single whole-model adapter');
  return publication;
}

// Receipt.jobHash signs the execution ID. Removing the fee from the ledger's copy cannot remove this commitment.
const PREFIX = 'adapterfee1.';
export function feeRequestPrefix(publicationHash) {
  assert(digest(publicationHash), 'The approved adapter publication hash is required');
  return PREFIX + publicationHash.slice('sha256:'.length);
}
export function checkFeeCommitment(executionId, publication) {
  if (!publication) {
    assert(!(typeof executionId === 'string' && executionId.startsWith(PREFIX)), 'Signed execution ID requires its adapter fee publication and approval');
    return;
  }
  const prefix = feeRequestPrefix(publication.publicationHash) + ':';
  assert(typeof executionId === 'string' && executionId.startsWith(prefix) && executionId.length > prefix.length, 'Signed execution ID must commit to the approved adapter publication');
}

const consentBody = (request, quote) => ({
  schema: DOMAIN, reservationId: request.id, executionId: request.executionId, requester: request.consumer,
  providers: request.providers, model: request.model, inputDigest: request.inputDigest, settingsDigest: request.settingsDigest ?? null,
  acceptedQuote: quote
});
export async function signFeeConsent(identity, request) {
  return signAsParticipant(identity, DOMAIN, consentBody(request, request.acceptedQuote));
}

export async function verifyFeeConsent(request, publication, enrollment, quote) {
  checkFeeCommitment(request.executionId, publication);
  assert(request.mode === 'whole-model' && request.operation === undefined && feeForModel([publication], request.model, request.mode)
    && typeof request.adapterConsent === 'string' && request.acceptedQuote && same(request.acceptedQuote, quote) && same(quote.adapterFee, publicFee(publication))
    && await verifyParticipantSignature(enrollment.byPeer.get(request.consumer)?.publicJwk, DOMAIN, consentBody(request, quote), request.adapterConsent),
  'Paid adapter needs the requester’s signed approval of this exact answer price and request');
}
