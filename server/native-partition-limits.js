import { resolvePartitionGeneration } from '../shared/config/partition-generation.js';
import policy from '../shared/config/partition-policy.json' with { type: 'json' };
import { orderedStageCount } from '../shared/host/work-partition-plan.js';
import { requireValue } from './native-host-utils.js';

export function nativePartitionRuntimeConfig(model, generation) {
  return model.partitionRuntime?.runtimeConfig ?? {
    shared: { bufferPool: policy.bufferPool, debug: { profiler: { enabled: policy.profileGpu } } },
    inference: { session: { kvcache: { maxSeqLen: generation.maxSeqLen },
      prefillChunkLayers: policy.prefillChunkLayers, prefillTokenChunkSize: policy.prefillTokenChunkSize } }
  };
}

function readCap(values, key) {
  const text = values[key];
  if (text === undefined) return null;
  requireValue(/^[1-9][0-9]*$/.test(text) && Number.isSafeInteger(Number(text)),
    '--' + key + ' requires a positive whole number');
  return Number(text);
}

function cappedBudgets(model, bytes) {
  const count = orderedStageCount(model) ?? 2;
  const budgets = model.partitionRuntime?.maxGpuBufferBytes;
  if (budgets === undefined) {
    requireValue(Number.isSafeInteger(count) && count >= 2 && count <= policy.maxPeers,
      'Declare GPU buffer budgets for this stage count');
    return Array(count).fill(Math.min(bytes, policy.maxGpuBufferBytes));
  }
  requireValue(Array.isArray(budgets) && budgets.length === count && budgets.every(value => Number.isSafeInteger(value) && value > 0),
    'Expected one positive GPU buffer budget per stage');
  return budgets.map(budget => Math.min(bytes, budget));
}

// Apply to this process's copy before stage assignment, owner admission and shader cache selection.
// A contributor on auto may move to another stage without restarting.
export function withNativePartitionCaps(model, values) {
  const chunk = readCap(values, 'prefill-token-chunk-size');
  const bytes = readCap(values, 'max-gpu-buffer-bytes');
  if (chunk === null && bytes === null) return model;
  requireValue(values.contribute && !values['connect-only'] && values['execution-mode'] !== 'whole-model'
    && !values.canonical && model.capsule === undefined && (!model.executionModes || model.executionModes.includes('partition')),
  'Device caps require an unsigned, noncanonical partition contributor');
  const runtime = { ...model.partitionRuntime };
  if (bytes !== null) runtime.maxGpuBufferBytes = cappedBudgets(model, bytes);
  if (chunk !== null) {
    const config = nativePartitionRuntimeConfig(model, resolvePartitionGeneration(model));
    const session = config.inference?.session;
    const limit = session?.prefillTokenChunkSize ?? policy.prefillTokenChunkSize;
    requireValue(Number.isSafeInteger(limit) && limit > 0, 'Expected a positive prefill token chunk size');
    runtime.runtimeConfig = { ...config, inference: { ...config.inference,
      session: { ...session, prefillTokenChunkSize: Math.min(chunk, limit) } } };
  }
  return { ...model, partitionRuntime: runtime };
}
