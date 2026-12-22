/**
 * @fileoverview Whether a signed model may be offered from a Node server, asked before a provider opens anything.
 * Doppler opens a target plan only on a surface its signature qualifies, so a model signed for browsers alone would take
 * each job and fail it. A plan's digest covers its signed qualification, so naming the digest is enough: nothing is
 * fetched, and a plan not named here is refused. Doppler still checks the signature, the plan and the device each time
 * a job opens the model.
 */

/** The operations each target plan is signed to run on `node-webgpu`, by the plan's digest. No enabled model has one yet. */
const NODE_PLANS = new Map();

/** Throws unless one of the plans this release accepts for `model` is signed to run its operation on a Node server. */
export function assertRunsOnNode({ modelId, executablePack: { requiredOperation, acceptedTargetPlanDigests } }, plans = NODE_PLANS) {
  if (acceptedTargetPlanDigests.some(digest => plans.get(digest)?.includes(requiredOperation))) return;
  throw new Error(`${modelId} cannot run on a Node server: none of its accepted plans is signed for one`);
}
