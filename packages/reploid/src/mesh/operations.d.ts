import type { MeshOperationEnvelope } from './operation-envelope.js';

export type MeshOperationName = 'generate' | 'scoreTargetSequence' | 'scoreChoices' | 'embed';
export const MESH_OPERATION_SCHEMA: 'reploid.mesh-operation/v1';
export const MESH_OPERATIONS: Readonly<Record<MeshOperationName, Readonly<{ costUnit: string; orderedSplit: boolean }>>>;
export function supportedMeshOperations(value: unknown): MeshOperationName[];
export function meshOperationPlanDigest(fields: Pick<MeshOperationEnvelope, 'operation' | 'modelId' | 'manifestDigest' | 'execution' | 'recipientGrant'>): Promise<string>;
export function wholeModelOperationPlanDigest(plan: { operation: MeshOperationName; modelId: string; manifestDigest: string; recipient: string }): Promise<string>;
