/**
 * @fileoverview Whether a signed model may be offered from a Node server, asked before a provider opens anything.
 * Doppler opens a target plan only on a surface its signature qualifies, so a model signed for browsers alone would take
 * each job and fail it. Check the release's verified pins offline before starting the provider. Doppler still checks
 * the signature, the plan and the device each time a job opens the model.
 */
import { resolveDopplerExecutionContract } from '../../shared/config/doppler-execution-contracts.js';
import { validateExecutablePack } from '../../shared/pool/executable-pack.js';

/** Release pins from verified capsules, keyed by target plan digest. Each pin binds the model, signed
 * envelope and plan qualification. Never derive these from an advert or a request. No enabled model has one yet. */
const NODE_PLANS = new Map();

/** Throws unless one of the plans this release accepts for `model` is signed to run its operation on a Node server. */
export function assertRunsOnNode({ modelId, executablePack: binding }, plans = NODE_PLANS) {
  if (typeof modelId === 'string' && modelId && validateExecutablePack(binding).ok
    && resolveDopplerExecutionContract(binding.schema).openMethod === 'openCapsule') {
    for (const digest of binding.acceptedTargetPlanDigests) {
      const pin = plans.get(digest);
      if (pin?.modelId !== modelId || pin.envelopeDigest !== binding.envelopeDigest) continue;
      if (Array.isArray(pin.qualification) && pin.qualification.some(row => row?.surface === 'node-webgpu'
        && row.status === 'passed' && row.operation === binding.requiredOperation)) return;
    }
  }
  throw new Error(`${modelId} cannot run on a Node server: none of its accepted plans is signed for one`);
}
