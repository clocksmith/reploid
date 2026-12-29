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
export interface PublicPreparationProgress {
  kind: 'downloading' | 'receiving' | 'cached' | 'pipelines' | 'loading';
  workId?: string; sequence?: number; status?: 'preparing' | 'prepared' | 'cancelling' | 'cancelled' | 'timed-out' | 'failed';
  outstanding?: boolean; receivedBytes?: number; totalBytes?: number; prepared?: number; total?: number;
}
/** Bounded public loading telemetry: never file paths, prompts or raw errors. */
export function publicPreparationProgress(progress: unknown): PublicPreparationProgress | null;
export { ROUTE_ENVELOPE_POLICY } from './partitions/partition-route-envelope.js';
export { createGenerationContextCache } from './generation-context-cache.js';
/** `code` of the error when a computer's identity proof does not hold; asking again on that connection cannot help. */
export const INVALID_IDENTITY_PROOF: 'invalid-identity-proof';
export const WEB_ACCESS_POLICY: Readonly<{
  pollMs: number; timeoutMs: number; maxPending: number; maxInbound: number; maxPeers: number; maxMessageBytes: number;
  maxQueryCharacters: number; maxResults: number; maxSourceCharacters: number; maxSeen: number; resultTtlMs: number;
  services: Readonly<Record<string, string>>;
  /** The `modelIdentity` under which each service's contributors are listed in the capability directory. */
  directoryIdentities: Readonly<Record<string, string>>;
}>;
