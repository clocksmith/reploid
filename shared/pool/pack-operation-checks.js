/**
 * The checks of a Pack operation's request, events, receipt and comparison, the same wherever they run: Poolday's
 * page for its local execution and for signed remote delivery, and a Node server for its durable jobs. Nothing here
 * loads an engine; a caller that rebuilds an incremental stream passes the engine service that does it.
 */
import { assertPackExecutionEvidence, hashDopplerEvidence } from './executable-pack.js';
import { createPackOperationRegistry } from './pack-operation-adapters.js';
import { assertOperationLimits } from './pack-operation-policy.js';
import { resolveDopplerOperationContract } from '../config/doppler-execution-contracts.js';
import { snapshotPackOperationData } from './pack-operation-data.js';
export { snapshotPackOperationData };

const requireValue = (value, message) => { if (!value) throw new Error(`Pack operation: ${message}`); };
const equal = async (left, right) => await hashDopplerEvidence(left) === await hashDopplerEvidence(right);

export function operationAdapter(registry, operation) {
  requireValue(operation && Object.hasOwn(registry, operation.name) && registry[operation.name].version === operation.version, 'unknown operation or version');
  return registry[operation.name];
}

export async function assertPackOperationReceipt(binding, receipt, { request, output, runtimeVersion }) {
  await assertPackExecutionEvidence(binding, receipt);
  requireValue(receipt.schema === resolveDopplerOperationContract(binding.schema, request.schema).receiptSchema, 'receipt schema mismatch');
  const { receiptDigest, ...payload } = receipt;
  requireValue(receiptDigest === await hashDopplerEvidence(payload), 'receipt digest mismatch');
  requireValue(typeof runtimeVersion === 'string' && runtimeVersion.length > 0 && receipt.runtimeVersion === runtimeVersion, 'runtime version mismatch');
  requireValue(binding.requiredOperation === request.operation.name && await equal(receipt.operation, request.operation), 'receipt operation mismatch');
  requireValue(receipt.requestHash === await hashDopplerEvidence(request), 'request mismatch');
  requireValue(receipt.assignmentHash === (request.assignment === null ? null : await hashDopplerEvidence(request.assignment)), 'assignment mismatch');
  requireValue(receipt.inputHash === await hashDopplerEvidence({ input: request.input, options: request.options }), 'input mismatch');
  requireValue(receipt.outputHash === await hashDopplerEvidence(output), 'output mismatch');
  if (request.adapterSet?.length) {
    requireValue(Array.isArray(receipt.adapterReceipts) && receipt.adapterReceipts.length === request.adapterSet.length, 'adapter execution evidence required');
    for (const [index, entry] of request.adapterSet.entries()) {
      const observed = receipt.adapterReceipts[index];
      requireValue(observed.identity === entry.identity && observed.sourceDigest === entry.artifact.hash
        && observed.requestDigest === await hashDopplerEvidence(entry)
        && observed.runtimeIdentity?.schema === 'doppler.lora-execution-identity/v1'
        && /^sha256:[a-f0-9]{64}$/.test(observed.runtimeIdentity.digest), 'adapter execution identity mismatch');
    }
  } else requireValue(!receipt.adapterReceipts?.length, 'unexpected active adapter');
}

export function assertPackOperationRequest(binding, request, registry = createPackOperationRegistry()) {
  const adapter = operationAdapter(registry, request.operation);
  requireValue(request.schema === resolveDopplerOperationContract(binding.schema, request.schema).requestSchema && binding.requiredOperation === request.operation.name, 'request operation binding mismatch');
  requireValue(Object.keys(request).every((key) => ['schema', 'operation', 'input', 'options', 'assignment', 'limits', 'adapterSet'].includes(key)), 'unknown request field');
  requireValue(request.assignment === null || (request.assignment && typeof request.assignment === 'object' && !Array.isArray(request.assignment)), 'explicit assignment or null required');
  for (const key of ['maxInputBytes', 'maxOutputBytes', 'deadlineAt']) requireValue(Number.isSafeInteger(request.limits?.[key]) && request.limits[key] > 0, `${key} required`);
  assertOperationLimits(request.limits, adapter.definition);
  requireValue(new TextEncoder().encode(JSON.stringify({ input: request.input, options: request.options })).length <= request.limits.maxInputBytes, 'input byte limit exceeded');
  adapter.validateRequest(request);
}

/** An incremental stream is rebuilt by the caller's engine service; without one it cannot be checked. */
export async function createPackOperationStream(binding, request, runtimeVersion, runtimeService) {
  if (!resolveDopplerOperationContract(binding.schema, request.schema).incremental) return null;
  requireValue(typeof runtimeService?.createStreamAccumulator === 'function', 'an engine service is required to rebuild this stream');
  return runtimeService.createStreamAccumulator(request, { bindingSchema: binding.schema, runtimeVersion });
}

/** Shared stream verifier for local execution and signed remote delivery. */
export async function assertPackOperationEvent({ binding, request, runtimeVersion, event,
  eventIndex, previousEventDigest, registry = createPackOperationRegistry(), streamAccumulator = null }) {
  const adapter = operationAdapter(registry, request.operation);
  const contract = resolveDopplerOperationContract(binding.schema, request.schema);
  const { eventDigest, ...payload } = event;
  requireValue(event.schema === contract.eventSchema && ['partial', 'completed'].includes(event.status), 'event schema or status mismatch');
  requireValue(event.status !== 'partial' || adapter.definition.streaming.partial, 'operation policy forbids partial output');
  if (contract.incremental) {
    requireValue(streamAccumulator, 'incremental stream reconstruction is required');
    requireValue(event.eventIndex === eventIndex && event.previousEventDigest === previousEventDigest, 'duplicate, missing, or reordered event');
    streamAccumulator.accept(event);
    if (event.status === 'completed') {
      adapter.validateOutput(event.output, request, { completed: true });
      await assertPackOperationReceipt(binding, event.receipt, { request, output: event.output, runtimeVersion });
    }
    return;
  }
  requireValue(eventDigest === await hashDopplerEvidence(payload), 'event digest mismatch');
  requireValue(event.eventIndex === eventIndex && event.previousEventDigest === previousEventDigest, 'duplicate, missing, or reordered event');
  requireValue(event.requestHash === await hashDopplerEvidence(request)
    && event.assignmentHash === (request.assignment === null ? null : await hashDopplerEvidence(request.assignment))
    && await equal(event.operation, request.operation), 'event belongs to another request');
  requireValue(new TextEncoder().encode(JSON.stringify(event.output)).length <= request.limits.maxOutputBytes, 'output byte limit exceeded');
  adapter.validateOutput(event.output, request, { completed: event.status === 'completed' });
  if (event.status === 'completed') await assertPackOperationReceipt(binding, event.receipt, { request, output: event.output, runtimeVersion });
  else requireValue(!Object.hasOwn(event, 'receipt'), 'partial output cannot carry completion evidence');
}

export async function assessPackOperation({ execution, reference: referenceInput, policy: policyInput, registry = createPackOperationRegistry() }) {
  const policy = snapshotPackOperationData(policyInput);
  const reference = snapshotPackOperationData(referenceInput);
  const adapter = operationAdapter(registry, execution.request.operation);
  requireValue(policy.schema === 'poolday.operation-comparison/v1' && await equal(policy.operation, execution.request.operation), 'comparison operation mismatch');
  const policyDigest = await hashDopplerEvidence(policy);
  requireValue(execution.request.assignment?.comparisonPolicyDigest === policyDigest, 'comparison policy was not frozen in the assignment');
  requireValue(policy.referenceDigest === await hashDopplerEvidence(reference), 'reference digest mismatch');
  adapter.validateOutput(reference, execution.request, { completed: true });
  adapter.validateOutput(execution.output, execution.request, { completed: true });
  const accepted = adapter.compare(execution.output, reference, policy);
  requireValue(typeof accepted === 'boolean', 'comparison must return a decision');
  return Object.freeze({ schema: 'poolday.operation-assessment/v1', accepted, policyDigest,
    receiptDigest: execution.receipt.receiptDigest, claim: 'bounded-reference-comparison' });
}
