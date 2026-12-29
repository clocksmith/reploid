export { identifyComputer, participantLabel } from './computer-identity.js';
export { captureGpuSignature, compareGpuSignatures } from './gpu-signature.js';
export { projectPlacementBeliefs, resolvePlacementBeliefPolicy } from './placement-beliefs.js';
export * from './swarm-coordination.js';
export * from './partitions/partition-runner.js';
export * from './partitions/partition-step-receiver.js';
export * from './contribution.js';
export { default as contributionPolicy } from './contribution.js';
export { default as swarmCoordination } from './swarm-coordination.js';
import routing from '../rules/routing.rules.json' with { type: 'json' };
import webAccessPolicy from './web-access-policy.json' with { type: 'json' };
import { requireResolvedConfig, snapshotJson, ConfigurationError } from '../config/index.js';
import { acceptMeshOperationCharge, createAttemptEvidenceSigner } from '../settlement/index.js';
import { createPeerGenerationMesh as openPeerGenerationMesh } from './peer-generation.js';

const acceptCharge = ({ identity, ...charge }) => acceptMeshOperationCharge({ signer: createAttemptEvidenceSigner({ identity }), ...charge });

/** Whole-request generation by authorized peers, for a host that may also take payment for answering. */
export const createPeerGenerationMesh = options => openPeerGenerationMesh({ acceptCharge, ...options });

export function createIntelligenceMesh({ config, ports }) {
  const policy = requireResolvedConfig(config);
  if (typeof ports?.authorize !== 'function') throw new TypeError('Mesh host authorization is required');
  const rule = routing.rules.find(rule => rule.id === policy.mesh.routing);
  if (!rule) throw new ConfigurationError('mesh.routing', 'unknown routing rule');
  const order = rule.order;
  let closed = false;
  return Object.freeze({
    async connect() {
      if (closed || !policy.mesh.enabled) throw new Error('Mesh connection is disabled');
      if (await ports.authorize({ action: 'mesh.connect', roomId: policy.mesh.roomId }) !== true) throw new Error('Host denied mesh connection');
      if (!ports.remote?.connect) throw new Error('A configured protocol adapter is required');
      return ports.remote.connect();
    },
    async generate(messages, onUpdate, { signal } = {}) {
      if (closed) throw new Error('Mesh is closed');
      signal?.throwIfAborted();
      for (const placement of order) {
        const provider = ports[placement];
        if (!provider) continue;
        if (placement === 'remote' && (!policy.mesh.enabled || !provider.hasAvailableProvider?.())) continue;
        if (await ports.authorize({ action: 'mesh.place', placement, contract: policy.models.contract }) !== true) continue;
        // Placement is chosen before execution. Execution failure never silently
        // retries private data on another provider.
        return provider.generate(snapshotJson(messages), onUpdate, { signal });
      }
      throw new Error('No authorized compatible execution placement');
    },
    describe() {
      return snapshotJson({ schema: 'reploid.mesh-state/v1', enabled: policy.mesh.enabled,
        permissions: { executeJobs: policy.mesh.executeJobs, supplyArtifacts: policy.mesh.supplyArtifacts, shareCandidates: policy.mesh.shareCandidates },
        local: !!ports.local, remote: ports.remote?.getSwarmSnapshot?.() || null, modelContract: policy.models.contract,
        publicQualification: null });
    },
    async close() { closed = true; }
  });
}

export * from './partitions/resident-partition.js';
export * from './partitions/partition-grants.js';
export * from './partitions/partition-stage-commit.js';
export * from './partitions/partition-peer.js';
export * from './partitions/partition-network.js';
export * from './partitions/partition-chat.js';
export { partitionFingerprint, PARTITION_ROUTE_SCHEMA, ROUTE_ATTEMPT_SCHEMA, validatePartitionRoute,
  canonicalRouteAttemptBinding, sameRouteAttemptIdentity } from './partitions/partition-contract.js';
export { selectPartitionRoute, validateOrderedPartitionCapability } from './partitions/partition-placement.js';

export * from './partitions/partition-entry.js';
export * from './partitions/partition-attempt-evidence.js';
export * from './partitions/partition-link.js';

export * from './partitions/automatic-partitions.js';
export * from './partitions/signed-resident-factory.js';
export * from './partitions/partition-preparation-progress.js';
export * from './target-scoring.js';
export * from './operation-envelope.js';

export { signAsParticipant, verifyParticipantSignature } from '../artifacts/participant-proofs.js';
export { createWebAccessNetwork } from './web-access-network.js';
export { createPartitionPreparationOwner } from './partitions/preparation-owner.js';
export { publicProviderHardware } from './provider-hardware.js';
export { publicPreparationProgress } from './preparation-progress.js';
export { createGenerationContextCache } from './generation-context-cache.js';
export { ROUTE_ENVELOPE_POLICY } from './partitions/partition-route-envelope.js';
export { INVALID_IDENTITY_PROOF } from './peer-identity.js';
/** The limits and service versions both ends of contributor web access hold to; a copy, so no reader changes the library's. */
export const WEB_ACCESS_POLICY = Object.freeze({ ...webAccessPolicy, services: Object.freeze({ ...webAccessPolicy.services }),
  directoryIdentities: Object.freeze({ ...webAccessPolicy.directoryIdentities }) });
