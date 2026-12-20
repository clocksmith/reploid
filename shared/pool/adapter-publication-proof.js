import { verifyAdapterPack } from './adapter-pack.js';
import { hashJson, SIGNATURE_DOMAINS, verifyCanonicalSignature } from './inference-receipt.js';
import { isDigest, isParticipantId } from '../../packages/reploid/src/contracts/computer-records.js';

export const ADAPTER_PUBLICATION_SCHEMA = 'reploid.pool.adapter-publication/v2';

export function validAnswerFee(fee, pack) {
  return fee?.schema === 'reploid.adapter-answer-fee/v1' && fee.unit === 'noncash-service-credit'
    && Number.isSafeInteger(fee.amount) && fee.amount > 0 && isParticipantId(fee.payee) && isDigest(fee.adapterIdentity)
    && Object.keys(fee).length === 5 && pack?.distribution?.visibility === 'entitled'
    && pack.distribution.primaryOrigin?.provider === 'gcs' && pack.distribution.preservationMirrors?.length === 0;
}

const withoutFields = (value, fields) => Object.fromEntries(Object.entries(value || {}).filter(([name]) => !fields.includes(name)));

export const adapterPublicationSigningPayload = (publication = {}) => (
  // Revocation is a separately signed registry event. Registry timestamps and
  // current revocation state must not rewrite the immutable publication.
  withoutFields(publication, [
    'publicationHash',
    'publisherSignature',
    'revoked',
    'revocation',
    'updatedAt'
  ])
);

export async function verifyAdapterPublication(publication = {}) {
  const reasons = [];
  if (publication.schema !== ADAPTER_PUBLICATION_SCHEMA) reasons.push('adapter publication schema mismatch');
  const packValidation = await verifyAdapterPack(publication.pack || {}, { requirePromoted: true });
  reasons.push(...packValidation.reasons.map((reason) => `pack: ${reason}`));
  if (publication.packHash !== publication.pack?.packHash) reasons.push('publication pack hash mismatch');
  if (!publication.publisher?.publisherId) reasons.push('publication publisherId is required');
  if (!publication.publisher?.publicKey) reasons.push('publication publisher public key is required');
  if (!['public', 'private', 'entitled'].includes(publication.visibility)) reasons.push('publication visibility is invalid');
  if (publication.visibility !== publication.pack?.distribution?.visibility) reasons.push('publication visibility does not match adapter pack');
  if (Array.isArray(publication.originUrls) && publication.originUrls.length > 0) reasons.push('publication originUrls are forbidden; origin identity belongs to the adapter pack');
  if (publication.answerFee !== undefined && !validAnswerFee(publication.answerFee, publication.pack)) reasons.push('Invalid private adapter answer fee');
  const payload = adapterPublicationSigningPayload(publication);
  const publicationHash = await hashJson(payload);
  if (publication.publicationHash !== publicationHash) reasons.push('publicationHash mismatch');
  if (!publication.publisherSignature) {
    reasons.push('publisherSignature is required');
  } else if (publication.publisher?.publicKey) {
    try {
      const ok = await verifyCanonicalSignature(
        payload,
        publication.publisher.publicKey,
        publication.publisherSignature,
        { domain: SIGNATURE_DOMAINS.adapterPublication }
      );
      if (!ok) reasons.push('publisherSignature invalid');
    } catch (error) {
      reasons.push(`publisherSignature verification failed: ${error.message}`);
    }
  }
  if (publication.revoked === true) reasons.push('adapter publication is revoked');
  return { ok: reasons.length === 0, reasons, publicationHash, packHash: publication.packHash };
}
