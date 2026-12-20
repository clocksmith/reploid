/**
 * The internal peer binding of a browser tab: one whole request to one other computer over the text swarm. Only the tab's
 * executor (host/chat-execution.js) calls it; an app asks through the client API (host/tab-inference.js).
 */
const adapterIdentitiesOf = model => (model.adapters || []).map(adapter => adapter.identity);

/** `approve` must be an inference port's `requestApproval`, which checks the plan first. */
export async function generateOnPeer({ swarm, model, privacy, messages, signal, approve, record, onPartial, onPhase, onThinking, onDelivery, contextId, onProgress, requiredRecipient = null, settings }) {
  const adapterIdentities = adapterIdentitiesOf(model);
  await swarm.connect?.({ automatic: true });
  signal.throwIfAborted();
  onProgress?.(swarm.hasProvider?.(model.id) ? 'Awaiting peer approval' : 'Waiting for a ready contributor');
  // Once a peer is selected, refusal or failure cannot trigger an undisclosed retry.
  const result = await swarm.generate(messages, { approve, record, modelId: model.id, modelIdentity: model.identity,
    adapterIdentities, signal, onPartial, ...(settings ? { settings } : {}), ...(typeof onPhase === 'function' ? { onPhase } : {}), ...(typeof onThinking === 'function' ? { onThinking } : {}),
    ...(typeof onDelivery === 'function' ? { onDelivery } : {}), ...(requiredRecipient ? { requiredRecipient } : {}), contextId, privacy });
  if (result.model !== model.id || (model.identity && result.modelIdentity !== model.identity) || result.provider !== 'doppler') {
    throw new Error('Peer returned an incompatible model identity');
  }
  if (JSON.stringify(result.adapterIdentities || []) !== JSON.stringify(adapterIdentities)) {
    throw new Error('Peer returned an incompatible adapter identity');
  }
  return result;
}
