export { snapshotPackOperationData, assertPackOperationRequest, assertPackOperationReceipt, assertPackOperationEvent,
  assessPackOperation, createPackOperationStream } from '../../packages/reploid/src/contracts/pool/pack-operation.js';
export function operationAdapter(registry: import('../../packages/reploid/src/contracts/pool/pack-operation-adapters.js').PackOperationRegistry,
  operation: import('../../packages/reploid/src/contracts/pool/pack-operation.js').PackOperationRequest['operation']): import('../../packages/reploid/src/contracts/pool/pack-operation-adapters.js').PackOperationRegistry[string];
