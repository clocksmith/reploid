import { randomUUID } from 'node:crypto';
import { availablePartitionRoute, currentPartitionRoute, matchesPartitionDisclosure } from '../apps/poolday/host/partition-release.js';
import { createExecutionPolicy, compileExecutionRequirements, EXECUTION_BACKENDS, EXECUTION_METADATA, PROTECTIONS,
  PROTECTION_ROUTES, partitionAdapterIdentities } from '../shared/vendor/reploid/execution/index.js';
import { createInference, describeDisclosure, executionError, FREE } from '../shared/vendor/reploid/inference/index.js';
import { setTimeout as delay } from 'node:timers/promises';
import chatModels from '../shared/config/chat-models.json' with { type: 'json' };
import { sendIntentArtifact, sendIntentPermits, sendIntentRefusal, validateSendIntent } from '../shared/vendor/reploid/chat/index.js';

/** `--send-intent`: a reploid.send-intent/1 record as JSON, read by the shared validator. */
export function parseAskSendIntent(text) {
  let value;
  try { value = JSON.parse(text); } catch { throw Object.assign(Error('Invalid send intent: --send-intent takes one JSON record'), { code: 'SEND_INTENT_INVALID' }); }
  return validateSendIntent(value);
}

/**
 * The route `reploid ask` takes when no model is named: the smallest ready model, by its place in the catalog
 * (chat-models.json lists models from smallest to largest), whole-model routes before split ones.
 */
export function smallestServed(eligible, catalog = chatModels) {
  const order = id => { const index = (catalog || chatModels).findIndex(row => row.id === id); return index < 0 ? Infinity : index; };
  return [...eligible].sort((a, b) => Number(!!a.partition) - Number(!!b.partition) || order(a.id) - order(b.id))[0] ?? null;
}

/**
 * `reploid ask` without execution flags: plaintext on any route a provider offers (`auto`), any eligible provider may
 * read the prompt, and the metadata a plaintext route discloses is allowed. Open participants permit discovery, not
 * disclosure: the recipient is still checked against the plan before anything is sent.
 */
export const DEFAULT_ASK_EXECUTION = Object.freeze({ protection: 'plaintext', route: 'auto',
  participants: Object.freeze({ kind: 'open' }), allowMetadata: Object.freeze([...EXECUTION_BACKENDS['doppler-plaintext/v1'].metadata]) });
/** The inference requirements `reploid ask` flags select. Unknown values are refused here, before discovery. */
export function askExecution({ participants = [], protection = 'plaintext', route = 'auto', allowMetadata } = {}) {
  const metadata = allowMetadata === undefined ? [...DEFAULT_ASK_EXECUTION.allowMetadata]
    : allowMetadata.split(',').map(item => item.trim()).filter(Boolean);
  if (metadata.some(item => !EXECUTION_METADATA.includes(item))) throw Error(`--allow-metadata takes ${EXECUTION_METADATA.join(', ')}`);
  if (!PROTECTIONS.includes(protection)) throw Error(`--protection is one of ${PROTECTIONS.join(', ')}`);
  if (!PROTECTION_ROUTES[protection].includes(route)) throw Error(`--protection ${protection} takes --route ${PROTECTION_ROUTES[protection].join(', ')}`);
  if (route === 'local') throw Error('--route local runs on this device; ask sends to network providers. Use remote, split or auto');
  if (route === 'split-local-edges') {
    throw Error('--route split-local-edges needs both edge devices bound to you, which ask cannot establish. Nothing was sent; use split, remote or auto');
  }
  return { protection, route,
    participants: participants.length ? { kind: 'named', ids: [...new Set(participants)] } : { kind: 'open' }, allowMetadata: metadata };
}

/** A route `ask` may use now: ready, without an adapter, and for a split outside a private room, released.
 * `reploid peers` counts "ready to serve" with this same test. */
export const askableRoute = (candidate, executionClass) => candidate.availability === 'ready' && !candidate.adapters?.length
  && (!candidate.partition || executionClass === 'private-pool' || availablePartitionRoute(candidate));

export const ASK_DEFAULT_TIMEOUT_MS = 120000;
export const ASK_MIN_TIMEOUT_MS = 1000;
export const ASK_MAX_TIMEOUT_MS = 1800000;

function validateGenerationMs(generationMs) {
  if (!Number.isSafeInteger(generationMs) || generationMs <= 0 || generationMs > ASK_MAX_TIMEOUT_MS) {
    throw Error(`--timeout-ms takes an integer from ${ASK_MIN_TIMEOUT_MS} to ${ASK_MAX_TIMEOUT_MS}.`);
  }
}

/**
 * The client API of this Node server's mesh participant: a caller prepares, runs, cancels and rejoins a run with it and
 * needs nothing else from this host. A caller that has already chosen a route passes it as `context` ({ route, stages,
 * threadId }), as `ask` does. Without one, only a whole model on one other computer is offered, because the caller of a
 * split checks its stages itself. Charge: free; nothing here reserves or pays.
 */
export function createParticipantInference({ participant }) {
  const whole = pin => (participant.getState().models || []).find(candidate => !candidate.partition && candidate.id === pin.id && candidate.identity === pin.identity
    && JSON.stringify(partitionAdapterIdentities(candidate)) === JSON.stringify(pin.adapterIdentities) && askableRoute(candidate, participant.executionClass));
  return createInference({
    resolveRoute({ model, policy }, { context } = {}) {
      if (context?.stages) return { shape: 'split', backend: 'doppler-partition-plaintext/v1', participants: context.stages, selection: 'all',
        planIdentity: context.route.partition.planId ?? null, maxCharge: FREE };
      // Nothing below leaves this process, so a request that must stay on this device has no route here.
      if (policy.placement !== 'network-allowed' || !(context?.route ?? whole(model))) {
        throw executionError('EXECUTION_ROUTE_UNAVAILABLE', 'No ready provider serves this model. Nothing was sent.');
      }
      return policy.recipients.kind === 'named'
        ? { shape: 'remote', backend: 'doppler-plaintext/v1', participants: [...policy.recipients.ids], selection: 'one-of', maxCharge: FREE }
        : { shape: 'remote', backend: 'doppler-plaintext/v1', selection: 'any-eligible', maxCharge: FREE };
    },
    // A split binds its exact stages; the plan already checked they are within the caller's participants.
    execute: ({ plan, policy, request }, controls, context = {}) => participant.generate({ model: context.route ?? whole(plan.route.model),
      threadId: context.threadId ?? request.attemptId, attemptId: request.attemptId, messages: request.messages,
      privacy: context.stages ? createExecutionPolicy({ ...policy, recipients: { kind: 'named', ids: context.stages } }) : policy },
    { ...controls, ...(context.onThinking ? { onThinking: context.onThinking } : {}), onState() {} })
  });
}

/** One prompt through `@reploid/core/inference`, the same API the browser and the SDK use. */
export async function askMesh(participant, model, prompt, { signal, report = console.error, discoveryMs = 45000, generationMs = ASK_DEFAULT_TIMEOUT_MS,
  execution = DEFAULT_ASK_EXECUTION, anyModel = false, catalog = null, settleMs = 2000, sendIntent = null, onThinking = null } = {}) {
  validateGenerationMs(generationMs);
  // Protections this command cannot run (secret-sharing, homomorphic, attested) and malformed requirements fail before
  // discovery or any message, with their stable codes. Nothing is retried as plaintext.
  compileExecutionRequirements(structuredClone(execution));
  const routeKind = execution.route;
  // A Send intent bounds the wait for a route at its expiry, whatever discovery is doing, and a pin admits only its artifact.
  const discovery = AbortSignal.timeout(sendIntent ? Math.max(0, Math.min(discoveryMs, sendIntent.expiresAt - Date.now())) : discoveryMs);
  const permitted = candidate => !sendIntent || sendIntentPermits(sendIntent, sendIntentArtifact({ identity: candidate.identity,
    adapterIdentities: partitionAdapterIdentities(candidate) }));
  const waiting = AbortSignal.any([signal, discovery]);
  let route, firstReadyAt = null;
  try {
    for (;;) {
      waiting.throwIfAborted();
      const eligible = (participant.getState().models || []).filter(candidate =>
        (anyModel || candidate.id === model.id && candidate.identity === model.identity) && askableRoute(candidate, participant.executionClass) && permitted(candidate)
        // An explicit route is held exactly; auto may choose either.
        && (routeKind === 'auto' || (routeKind === 'split') === Boolean(candidate.partition)));
      route = anyModel ? smallestServed(eligible, catalog) : eligible.find(candidate => !candidate.partition) ?? eligible[0];
      // Providers advertise one by one: without a named model, a smaller one has a moment to appear after the first.
      if (route && anyModel && (firstReadyAt ??= Date.now()) + settleMs > Date.now()) route = null;
      if (route) break;
      await delay(200, undefined, { signal: waiting });
    }
  } catch (error) {
    signal.throwIfAborted();
    if (discovery.aborted) throw Error(anyModel ? `No ready provider for any model in room ${participant.roomId}. Check who is ready with reploid peers, or run reploid doctor.`
      : `No ready provider for ${model.name} in room ${participant.roomId}. Check who is ready with reploid peers, or run reploid doctor.`);
    throw error;
  }
  if (anyModel) { model = route; report(`Asking ${route.name}, the smallest model a ready provider serves.`); }
  // Checked again right before anything is created or sent: past the expiry, or for another artifact, nothing is.
  if (sendIntent && sendIntentRefusal(sendIntent, { now: Date.now(), selectionRevision: sendIntent.selectionRevision,
    artifact: sendIntentArtifact({ identity: route.identity, adapterIdentities: partitionAdapterIdentities(route) }) })) {
    throw Error(`No ready provider for ${model?.name ?? 'any model'} in room ${participant.roomId}. Check who is ready with reploid peers, or run reploid doctor.`);
  }
  const threadId = sendIntent?.threadId ?? randomUUID(), attemptId = randomUUID();
  const stages = route.partition && [...new Set(route.partition.route?.stages?.map(stage => stage.participantId)
    ?? [route.partition.participantA, route.partition.participantB])];
  const messages = [{ role: 'user', content: prompt }];
  const inference = createParticipantInference({ participant });
  const context = { route, stages, threadId, ...(typeof onThinking === 'function' ? { onThinking } : {}) };
  const runSignal = AbortSignal.any([signal, AbortSignal.timeout(generationMs)]);
  const plan = await inference.prepare({ model: { id: model.id, identity: model.identity, adapterIdentities: partitionAdapterIdentities(route) },
    execution }, { signal: runSignal, context });
  const run = await inference.run({ planId: plan.id, requestId: attemptId, input: { messages } }, { signal: runSignal, context, attemptId,
    approve(preview) {
      if (route.partition && (!matchesPartitionDisclosure(route.partition, preview)
        || (participant.executionClass !== 'private-pool' && !currentPartitionRoute(route, participant.getState().models || [])))) return false;
      const recipients = preview.recipients ?? preview.input?.recipients;
      const previewed = preview.input?.messages;
      if (preview.modelId !== model.id || preview.modelIdentity !== model.identity || preview.threadId !== threadId
        || preview.attemptId !== attemptId || preview.adapterIdentities?.length || !Array.isArray(recipients)
        || !recipients.length || !recipients.every(id => typeof id === 'string' && id.length)
        || previewed?.length !== 1 || previewed[0].role !== 'user' || previewed[0].content !== prompt) return false;
      if (stages && (stages.some(id => !recipients.includes(id))
        || recipients.some(id => id !== participant.identity && !stages.includes(id)))) return false;
      report(`Sending to ${recipients.join(', ')} in ${participant.roomId}. ${describeDisclosure(plan.disclosure)}`);
      return true;
    } });
  const result = await run.result;
  if (result.status !== 'completed') throw Object.assign(Error(result.error.message), { code: result.error.code });
  return result.output.text;
}
