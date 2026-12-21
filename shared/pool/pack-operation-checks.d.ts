export { snapshotPackOperationData, assertPackOperationRequest, assertPackOperationReceipt, assertPackOperationEvent,
  assessPackOperation, createPackOperationStream } from '../../packages/reploid/src/contracts/pool/pack-operation.js';
export function operationAdapter(registry: import('../../packages/reploid/src/contracts/pool/pack-operation-adapters.js').PackOperationRegistry,
  operation: { readonly name: string; readonly version: string }): import('../../packages/reploid/src/contracts/pool/pack-operation-adapters.js').PackOperationRegistry[string];
