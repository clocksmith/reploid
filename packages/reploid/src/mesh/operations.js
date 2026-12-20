/**
 * The operations a computer can offer and the digest of an operation's plan. A page that only asks reads these without
 * loading the operation protocol or the settlement records (operation-envelope.js).
 */
import { hashJson } from '../artifacts/signatures.js';

export const MESH_OPERATION_SCHEMA = 'reploid.mesh-operation/v1';

/**
 * Every operation the envelope carries. `costUnit` is what one charged unit is; `orderedSplit` says whether an
 * ordered split route (stages in sequence) can run it. Only generation streams through stages today.
 *
 * `rerank` is not one of them. Doppler defines it only as a Capsule operation (capsule-operations.json,
 * executeCapsuleRerank): it needs a signed application binding and a target plan, runs on a reranker Pack, and the
 * resident session a whole-model provider holds (DopplerX's scoped session) has no rerank method. Reploid runs it
 * locally, in document search through the Pack executor (shared/pool/pack-operation-adapters.js), and nothing sends it
 * to a provider. Adding it here needs a provider runtime that serves a reranker Capsule first; until then an offer of
 * it would be one no provider can run.
 */
export const MESH_OPERATIONS = Object.freeze({
  generate: Object.freeze({ costUnit: 'output-token', orderedSplit: true }),
  scoreTargetSequence: Object.freeze({ costUnit: 'scored-target-sequence', orderedSplit: false }),
  scoreChoices: Object.freeze({ costUnit: 'scored-choice-set', orderedSplit: false }),
  embed: Object.freeze({ costUnit: 'embedding', orderedSplit: false })
});

/** The operations a peer offers: those it advertises, or generation alone for a peer that predates the list. */
export function supportedMeshOperations(value) {
  if (value === undefined || value === null) return ['generate'];
  if (!Array.isArray(value) || value.length > 16 || !value.every(name => Object.hasOwn(MESH_OPERATIONS, name))) return [];
  return [...new Set(value)];
}

/** What the plan binds: the operation, the model artifact, the requirements and the recipient. */
export const meshOperationPlanDigest = ({ operation, modelId, manifestDigest, execution, recipientGrant }) =>
  hashJson({ schema: MESH_OPERATION_SCHEMA, operation, modelId, manifestDigest,
    execution: { protection: execution?.protection, route: execution?.route }, recipient: recipientGrant?.recipient });

/** The whole-model route of an operation plan: what `planDigest` binds for one named recipient. */
const WHOLE_MODEL_EXECUTION = Object.freeze({ protection: 'plaintext', route: 'remote' });

/** The plan digest of a whole-model operation served by `recipient`, as both sides compute it. */
export const wholeModelOperationPlanDigest = ({ operation, modelId, manifestDigest, recipient }) =>
  meshOperationPlanDigest({ operation, modelId, manifestDigest, execution: WHOLE_MODEL_EXECUTION, recipientGrant: { recipient } });
