export { createPeerGenerationMesh } from './peer-generation.js';
export type { PeerGenerationMesh, PeerGenerationMeshPorts } from './peer-generation.js';
export * from './computer-identity.js';
export * from './gpu-signature.js';
export * from './placement-beliefs.js';
export * from './swarm-coordination.js';
export * from './contribution.js';
export * from './partitions/partition-runner.js';
export * from './partitions/partition-step-receiver.js';
export { default as contributionPolicy } from './contribution.js';
export { default as swarmCoordination } from './swarm-coordination.js';
import type { ResolvedConfig, Json } from '../config/index.js';
import type { Authorize, GenerationProvider } from '../index.js';
import type { PeerGenerationMesh } from './peer-generation.js';
export function createIntelligenceMesh(options: { config: ResolvedConfig; ports: {
  authorize: Authorize; local?: GenerationProvider; remote?: PeerGenerationMesh;
} }): GenerationProvider & { connect(): Promise<unknown>; describe(): Json; close(): Promise<void> };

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

export type { PartitionRoute, PartitionRouteStage, RouteAttemptBinding, OrderedPartitionPlan, OrderedPartitionRuntime, PartitionActivationContract } from './partitions/partition-contract.js';
export type { OrderedPartitionOffer, OrderedPartitionCapability, PartitionRouteSelectionLimits } from './partitions/partition-placement.js';
export * from './target-scoring.js';
export * from './operation-envelope.js';
export function signAsParticipant(identity: import('../artifacts/identity.js').SigningIdentity, domain: string, body: unknown): Promise<string>;
export function verifyParticipantSignature(publicJwk: JsonWebKey, domain: string, body: unknown, signature: string): Promise<boolean>;
export { createWebAccessNetwork } from './web-access-network.js';
export { createPartitionPreparationOwner } from './partitions/preparation-owner.js';
export { publicProviderHardware } from './provider-hardware.js';
