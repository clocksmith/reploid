/**
 * One answer from another computer, for Work's steps, its AskPeer tool and the model-imitation study. It is a caller of
 * the tab's client API (shared/host/tab-inference.js), like a conversation: prepare a route, then run it. It never falls
 * back to this computer.
 */
import { executionError, EXECUTION_ERROR_CODES } from '../../../shared/vendor/reploid/inference/index.js';
import { executionRequirementsFor } from '../../../shared/vendor/reploid/execution/index.js';

const refuse = message => { throw executionError('EXECUTION_ROUTE_UNAVAILABLE', `${message} Nothing was sent.`); };

/**
 * `approve(preview, route)` is asked only after the preview's binding matched the plan. `record` receives the network's
 * own record of each stage. Resolves to the answer with who gave it and its execution receipt.
 */
export async function askNetwork(inference, { model, privacy, messages, approve = null, record, signal, onPartial, contextId, onProgress,
  requestId = crypto.randomUUID() }) {
  if (model?.provider !== 'doppler' || model.partition) refuse('Peer inference runs whole Doppler models only.');
  if (!inference) refuse('No connected participant can execute this model.');
  // The stored protection is sent explicitly. Anything but plaintext is refused by the API and never relaxed or made local.
  const requirements = executionRequirementsFor(privacy);
  if (requirements.route === 'local') refuse('Peer inference needs network placement.');
  const context = { contextId, controls: { onProgress, onRecord: record, onDelta: ({ text }) => onPartial?.(text) } };
  const adapterIdentities = (model.adapters || []).map(adapter => adapter.identity);
  const plan = await inference.prepare({ model: { id: model.id, identity: model.identity, adapterIdentities },
    execution: { ...requirements, route: 'remote' } }, { signal, context });
  const run = await inference.run({ planId: plan.id, requestId, input: { messages } }, { signal, approve, context });
  const result = await run.result, { executionReceipt } = result;
  if (result.status === 'completed') {
    const { execution, content } = context.raw;
    return { content, model: context.raw.modelId, modelIdentity: context.raw.modelIdentity, adapterIdentities: context.raw.adapterIdentities || [],
      provider: model.provider, requestedModel: model.id, execution: execution.placement, peerId: execution.peerId ?? null,
      completion: execution.completion ?? null, usage: result.usage ?? null, timing: execution.timing ?? null, executionReceipt };
  }
  // The network's own error stands unless the API refused first.
  if (context.failure && !Object.hasOwn(EXECUTION_ERROR_CODES, result.error.code)) throw Object.assign(context.failure, { executionReceipt });
  throw Object.assign(new Error(result.error.message), { code: result.error.code, executionReceipt });
}
