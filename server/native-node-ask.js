import { randomUUID } from 'node:crypto';
import { availablePartitionRoute, currentPartitionRoute, matchesPartitionDisclosure } from '../shared/host/partition-release.js';
import { compileExecutionRequirements, EXECUTION_BACKENDS, EXECUTION_METADATA, PROTECTIONS,
  PROTECTION_ROUTES, partitionAdapterIdentities } from '../packages/reploid/src/execution/index.js';
import { describeDisclosure } from '../packages/reploid/src/inference/index.js';
import { createParticipantInference } from './participant-inference.js';
import { setTimeout as delay } from 'node:timers/promises';
import { incompletePlans, routeGap, stageGapText } from './native-node-stages.js';
import chatModels from '../shared/config/chat-models.json' with { type: 'json' };
import { sendIntentArtifact, sendIntentPermits, sendIntentRefusal, validateSendIntent } from '../packages/reploid/src/chat/index.js';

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

const gapSentence = gap => {
  const text = gap ? stageGapText(gap) : '';
  return text && ` ${text[0].toUpperCase()}${text.slice(1)}.`;
};

/** When some stages of the asked plan are here and others are not: which ones, as a sentence. Otherwise empty. */
function missingStages(participant, model, routeKind) {
  if (!model?.partitionPlanId || routeKind === 'remote') return '';
  const { capabilities, models } = participant.getState();
  const [gap] = incompletePlans(capabilities, models, [model], { planId: model.partitionPlanId });
  return gapSentence(gap);
}

/** One prompt through `@reploid/core/inference`, the same API the browser and the SDK use. */
export async function askMesh(participant, model, prompt, { signal, report = console.error, discoveryMs = 45000, generationMs = ASK_DEFAULT_TIMEOUT_MS,
  execution = DEFAULT_ASK_EXECUTION, anyModel = false, catalog = null, settleMs = 2000, sendIntent = null, onThinking = null, onText = null } = {}) {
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
      : `No ready provider for ${model.name} in room ${participant.roomId}.${missingStages(participant, model, routeKind)} Check who is ready with reploid peers, or run reploid doctor.`);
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
  // The stages seen so far. The route can be listed before every stage's own computer is connected, so this looks again
  // at the approval and at the first text.
  const seen = [], look = () => { if (route.partition) seen.push(...(participant.getState().capabilities || [])); };
  look();
  const messages = [{ role: 'user', content: prompt }];
  const inference = createParticipantInference({ participant });
  const context = { route, stages, threadId, ...(typeof onThinking === 'function' ? { onThinking } : {}) };
  const runSignal = AbortSignal.any([signal, AbortSignal.timeout(generationMs)]);
  const plan = await inference.prepare({ model: { id: model.id, identity: model.identity, adapterIdentities: partitionAdapterIdentities(route) },
    execution }, { signal: runSignal, context });
  const run = await inference.run({ planId: plan.id, requestId: attemptId, input: { messages } }, { signal: runSignal, context, attemptId,
    approve(preview) {
      look();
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
  // The answer as it is written. Awaited before the result, so no piece arrives after this function returns.
  const shown = typeof onText === 'function';
  let started = false;
  if (shown || route.partition) for await (const event of run.events) if (event.type === 'output.delta') {
    if (!started) { started = true; look(); }
    if (shown) onText({ text: event.text });
  }
  const result = await run.result;
  if (result.status !== 'completed') {
    // A stage of the chosen split that has gone since explains the failure; the code and its text stay as they are.
    const lost = signal.aborted ? '' : gapSentence(routeGap(participant.getState().capabilities, route, seen));
    throw Object.assign(Error(result.error.message + lost), { code: result.error.code });
  }
  return result.output.text;
}
