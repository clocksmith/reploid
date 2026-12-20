/**
 * Place Work's whole text requests without changing model identity or disclosure grants.
 *
 * Boundary: only the Doppler network branch is Reploid peer inference, and it runs through `@reploid/core/inference`
 * (peer-inference.js) with its refusals and execution receipt. Local steps on this computer's Doppler runtime and
 * peer execution use separate paths below.
 */
import { validateExecutionPolicy, assertAvailableExecutionPolicy, executionRequirementsFor } from '../../../shared/vendor/reploid/execution/index.js';
import { retainModelStorage } from '../../../shared/infrastructure/model-storage-lock.js';
import { openWorkProvider } from '../../../shared/providers/work-provider.js';
import { createPeerInference } from '../../../shared/providers/peer-inference.js';

import { withWorkDevice } from './work-device.js';
export { withWorkDevice } from './work-device.js';

export function createWorkNetworkProvider(options) {
  const { model, service, scope, signal, swarm, controls, onProgress } = options;
  const privacy = options.privacy ? validateExecutionPolicy(options.privacy) : null;
  // A protected policy (anything but plaintext) is not refused here: the peer inference prepare refuses it with its stable code.
  const protectedRequest = privacy ? executionRequirementsFor(privacy).protection !== 'plaintext' : false;
  if (privacy && !protectedRequest) assertAvailableExecutionPolicy(privacy);
  if (model.provider !== 'doppler') throw Error('This provider has no qualified complete privacy route');
  const peers = createPeerInference({ swarm });
  return Object.freeze({
    async generate(messages, onUpdate, { signal: stepSignal, contextId } = {}) {
      const combined = AbortSignal.any([signal, ...(stepSignal ? [stepSignal] : [])]);
      combined.throwIfAborted();
      // Peer inference: prepared and run through @reploid/core/inference. A protected request never runs on this computer.
      if (protectedRequest || swarm?.generate && privacy?.placement === 'network-allowed' && privacy.recipients.kind !== 'none') {
        return peers.generate({ model, privacy, messages, approve: controls?.approve, record: controls?.record,
          signal: combined, onPartial: onUpdate, contextId, onProgress });
      }
      // Not peer inference: this computer's Doppler runtime.
      if (typeof service.isSupported === 'function' && !service.isSupported({ models: [model] })) {
        throw new Error('This computer cannot execute this model');
      }
      return withWorkDevice(service, combined, async () => {
        const releaseStorage = await retainModelStorage({ signal: combined });
        onProgress?.('Executing on this computer');
        try {
          const provider = await openWorkProvider({ ...options, signal: combined });
          const result = await provider.generate(messages, onUpdate, { signal: combined });
          return result;
        } finally { await service.close(scope); await releaseStorage(); }
      }, onProgress);
    }
  });
}
