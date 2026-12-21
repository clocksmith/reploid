/** Local execution/evidence bridge. This module neither sends inputs nor authorizes delegation. */
import { assertPackSession } from '../../../shared/pool/executable-pack.js';
import { createPackOperationRegistry } from '../../../shared/pool/pack-operation-adapters.js';
import { assertDopplerGenerationContract, DopplerRuntimeService } from '../../../shared/infrastructure/doppler-runtime-service.js';
import { dopplerOperationEvents } from '../../../shared/vendor/engine-doppler/session.js';
import { snapshotPackOperationData, assertPackOperationRequest, assertPackOperationEvent, operationAdapter,
  createPackOperationStream as createStream } from '../../../shared/pool/pack-operation-checks.js';
export { snapshotPackOperationData, assertPackOperationReceipt, assertPackOperationRequest, assertPackOperationEvent,
  assessPackOperation } from '../../../shared/pool/pack-operation-checks.js';

const requireValue = (value, message) => { if (!value) throw new Error(`Pack operation: ${message}`); };

/** The page rebuilds an incremental stream with its own engine unless the caller names another. */
export async function createPackOperationStream(binding, request, runtimeVersion, runtimeService = DopplerRuntimeService) {
  return createStream(binding, request, runtimeVersion, runtimeService);
}

export async function runPackOperation({ binding: bindingInput, session, request: requestInput, runtimeVersion,
  registry = createPackOperationRegistry(), signal = null, adapterArtifactStore = null, onPartial = null, beforeExecute = null, assertCurrent = async () => {}, runtimeService = DopplerRuntimeService }) {
  const binding = snapshotPackOperationData(bindingInput);
  const request = snapshotPackOperationData(requestInput);
  assertPackOperationRequest(binding, request, registry);
  const definition = operationAdapter(registry, request.operation).definition;
  requireValue(request.limits.deadlineAt - Date.now() <= definition.maximumLimits.maxJobMs, 'deadline exceeds configured operation limit');
  requireValue(typeof runtimeVersion === 'string' && runtimeVersion.length > 0, 'runtime version required');
  const current = async () => {
    signal?.throwIfAborted();
    requireValue(Date.now() < request.limits.deadlineAt, 'deadline exceeded');
    await assertCurrent();
    signal?.throwIfAborted();
    requireValue(Date.now() < request.limits.deadlineAt, 'deadline exceeded');
  };
  await current();
  await assertPackSession(binding, session);
  if (request.operation.name === 'generate') assertDopplerGenerationContract(session);
  requireValue(typeof session.executeOperation === 'function', 'public executeOperation is required; no legacy operation fallback');
  const streamAccumulator = await createPackOperationStream(binding, request, runtimeVersion, runtimeService);
  await beforeExecute?.();
  await current();
  let previousEventDigest = null;
  let eventCount = 0;
  let streamBytes = 0;
  let completed = null;
  for await (const received of dopplerOperationEvents(session, request, { signal, ...(request.adapterSet?.length ? { adapterArtifactStore } : {}) })) {
    await current();
    requireValue(!completed, 'output after completion');
    const event = snapshotPackOperationData(received);
    streamBytes += new TextEncoder().encode(JSON.stringify(event)).length;
    requireValue(eventCount < definition.maximumLimits.maxEvents && streamBytes <= definition.maximumLimits.maxStreamBytes,
      'configured operation stream limit exceeded');
    await assertPackOperationEvent({ binding, request, runtimeVersion, event, eventIndex: eventCount, previousEventDigest, registry, streamAccumulator });
    await current();
    if (event.status === 'completed') {
      completed = event;
    } else {
      await onPartial?.(event);
    }
    eventCount++;
    previousEventDigest = event.eventDigest;
  }
  // Do not expose completion until iterator cleanup and the current-attempt check finish.
  await current();
  requireValue(completed, 'stream ended without completion');
  streamAccumulator?.finish();
  return Object.freeze({ request, output: completed.output, receipt: completed.receipt, eventCount, finalEventDigest: previousEventDigest, completion: completed });
}
