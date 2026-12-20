/**
 * What the receipt of a homomorphic or secret-shared run states. createInference writes it for every such run, so a host's
 * execution port never words its own evidence. It loads neither backend: those are `@reploid/core/inference/homomorphic`
 * (protected.js) and `@reploid/core/inference/secret-sharing` (secret-shared.js).
 */
import { SECRET_SHARED_COLLUSION } from '../chat/execution-policy.js';
import { NOT_REVIEWED } from './contract.js';

export const SECRET_SHARED_EXECUTION_KIND = 'reploid.secret-shared-execution/v1';

/** The receipt evidence for a protected run: privacy and integrity kept separate, review status stated. */
export function protectedEvidence({ plan, admitted, evidence, error }) {
  const details = evidence ?? error?.protected ?? null;
  const readBy = plan.disclosure.prompt.readers === 'unknown' ? 'unknown' : { requesterDevice: true, participants: [...plan.route.participants] };
  return {
    privacy: {
      protection: 'homomorphic', routeKind: 'remote',
      contentReadBy: admitted ? readBy : null,
      checks: admitted ? [
        { claim: 'evaluator-session-binding', by: 'requester', method: 'mutually-signed-binding-before-upload', value: admitted.id },
        { claim: 'no-evaluator-requests-answered', by: 'requester', method: 'frame-kind-allowlist' }
      ] : [],
      notVerified: ['protection', 'requester-held-key', 'independent-security-review', 'parameter-security-estimate', 'timing-independence',
        'side-channels', 'selective-failure-leakage', 'recipient-conduct'],
      review: NOT_REVIEWED,
      extensions: { homomorphic: {
        // A target, never a verified property here.
        status: plan.disclosure.extensions.homomorphic.status.protection,
        // Reported by the local key holder, not checked by this client.
        keyHolderReports: admitted ? { keyEpoch: evidence?.keyEpoch ?? null, secretKeySent: false } : null,
        // What left this computer, all of it public evaluation keys or fresh ciphertexts.
        uploaded: details?.uploaded ?? null
      } }
    },
    integrity: {
      checks: evidence ? [
        { claim: 'known-answer-traps', by: 'requester', method: evidence.trapSource === 'oracle'
          ? 'secret-fresh-traps/doppler.protected-trap-batch/v1' : 'public-trap-set/doppler.protected-trapset/v1 (broken: vanishing perturbation)', value: {
          source: evidence.trapSource, batch: evidence.trapBatch, trapSet: evidence.trapSet, publisherKey: evidence.publisherKey,
          lanes: evidence.lanes, trapLanes: evidence.trapLanes,
          checks: evidence.trapChecks, passed: evidence.trapsPassed, maxAbsError: evidence.maxTrapError, tolerance: evidence.tolerance,
          detectionProbabilityPerSession: evidence.detectionProbability } },
        { claim: 'frame-binding', by: 'requester', method: 'binding-digest-sequence-and-signature-per-frame', value: {
          bindingDigest: evidence.bindingDigest, descriptorDigest: evidence.descriptorDigest, framesReceived: evidence.frames.received } },
        { claim: 'model-identity', by: 'requester', method: 'pinned-circuit', value: plan.route.model.identity }
      ] : [],
      providerReceipt: null,
      notVerified: ['correct-computation-of-the-real-lane', 'sub-tolerance-deviation', 'approximation-accuracy-outside-the-trap-distribution',
        'trap-oracle-independence-from-the-evaluator'],
      extensions: { homomorphic: { decryptions: details?.decryptions ?? null } }
    }
  };
}

/** What the requester bound and checked on a secret-shared run. */
export function secretSharedEvidence({ plan, admitted, evidence = null, error = null }) {
  const details = evidence ?? error?.secretShared ?? null;
  const sharesHeldBy = plan.disclosure.extensions.secretSharing.sharesHeldBy;
  return {
    privacy: {
      protection: 'secret-sharing', routeKind: 'split',
      contentReadBy: admitted ? { requesterDevice: true, participants: [] } : null,
      checks: admitted ? [
        { claim: 'share-recipients', by: 'requester', method: 'route-binding-before-release', value: structuredClone(sharesHeldBy) },
        ...(details?.freshness ? [{ claim: 'fresh-shares-every-round', by: 'requester',
          method: 'distinct-share-b-digests-and-strictly-increasing-prg-counters', value: structuredClone(details.freshness) }] : [])
      ] : [],
      notVerified: ['non-collusion', 'independent-security-review', 'recipient-conduct', 'side-channels', 'traffic-analysis', 'transport-endpoint-identity'],
      review: NOT_REVIEWED,
      extensions: { secretSharing: { collusion: SECRET_SHARED_COLLUSION, sharesHeldBy: admitted ? structuredClone(sharesHeldBy) : null,
        transport: details?.transport ?? null } }
    },
    integrity: {
      checks: details ? [{ claim: 'model-identity', by: 'requester', method: 'pinned-plan-tensor-digests', value: plan.route.model.identity }] : [],
      providerReceipt: null,
      notVerified: ['correct-computation', 'operator-returned-shares', 'reported-token-counts'],
      extensions: { secretSharing: { cost: details?.cost ?? null } }
    }
  };
}
