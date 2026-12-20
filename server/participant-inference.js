import { createExecutionPolicy, normalizeGenerationSettings, partitionAdapterIdentities } from '../packages/reploid/src/execution/index.js';
import { createInference, executionError, FREE } from '../packages/reploid/src/inference/index.js';

const sameAdapters = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const servedByAnother = model => !model.partition && !model.canonical && ['ready', 'busy'].includes(model.availability);

const unavailable = message => executionError('EXECUTION_ROUTE_UNAVAILABLE', `${message} Nothing was sent.`);

/** The whole model a pin names, if another computer serves it now. */
export const servedWholeModel = (participant, pin) => (participant.getState().models || []).find(candidate => servedByAnother(candidate)
  && candidate.id === pin.id && candidate.identity === pin.identity
  && sameAdapters(partitionAdapterIdentities(candidate), pin.adapterIdentities)) ?? null;

/**
 * The client API of this Node server's mesh participant: a caller prepares, runs, cancels and rejoins a run with it and
 * needs nothing else from this host. A caller that has already chosen a route passes it as `context` ({ route, stages,
 * threadId }), as `ask` does. Without one, only a whole model on one other computer is offered, because the caller of a
 * split checks its stages itself. Charge: the participant's own `chargeCeiling`; one without that port has no credit path
 * and is free. Its optional `narrowPolicy` holds an operator's limits on recipients. `maxRuns` is createInference's.
 */
export function createParticipantInference({ participant, maxRuns }) {
  const limitOf = generation => generation.maxOutputTokens === null ? {}
    : { settings: normalizeGenerationSettings({ maxOutputTokens: generation.maxOutputTokens }) };
  return createInference({ ...(maxRuns === undefined ? {} : { maxRuns }),
    // What resolveRoute can plan without a route from the caller: whole models on other computers.
    listModels: () => (participant.getState().models || []).filter(servedByAnother).map(model => ({ id: model.id, identity: model.identity,
      adapterIdentities: partitionAdapterIdentities(model), routes: [{ route: 'remote', availability: model.availability }] })),
    async resolveRoute({ model, policy, generation }, { signal, context } = {}) {
      const route = context?.route ?? servedWholeModel(participant, model);
      const request = route && { model: structuredClone(route), ...limitOf(generation) }, controls = { ...context?.controls, signal };
      const maxCharge = route && typeof participant.chargeCeiling === 'function' ? await participant.chargeCeiling(request, controls) : FREE;
      if (context?.stages) return { shape: 'split', backend: 'doppler-partition-plaintext/v1', participants: context.stages, selection: 'all',
        planIdentity: route.partition.planId ?? null, maxCharge };
      // Nothing below leaves this process, so a request that must stay on this device has no route here.
      if (policy.placement !== 'network-allowed' || !route) throw unavailable('No ready provider serves this model.');
      // An operator's limits apply to the plan as they do to the run, so a plan never names a computer the run would refuse.
      if (typeof participant.narrowPolicy === 'function') {
        try { policy = await participant.narrowPolicy({ ...request, privacy: policy }, controls); }
        catch (error) { throw error?.status === 403 ? unavailable(`${error.message}.`) : error; }
        if (policy.placement !== 'network-allowed' || policy.recipients.kind === 'none') throw unavailable('This server may not send this request to any computer.');
      }
      if (!context?.route && policy.recipients.kind === 'named' && typeof participant.hasNamedProvider === 'function'
        && !await participant.hasNamedProvider(route.id, { modelIdentity: route.identity, adapterIdentities: partitionAdapterIdentities(route),
          recipientIds: policy.recipients.ids, signal })) throw unavailable('No named computer serves this model.');
      return policy.recipients.kind === 'named'
        ? { shape: 'remote', backend: 'doppler-plaintext/v1', participants: [...policy.recipients.ids], selection: 'one-of', maxCharge }
        : { shape: 'remote', backend: 'doppler-plaintext/v1', selection: 'any-eligible', maxCharge };
    },
    // A split binds its exact stages; the plan already checked they are within the caller's participants.
    execute: ({ plan, policy, request }, controls, context = {}) => participant.generate({ model: context.route ?? servedWholeModel(participant, plan.route.model),
      threadId: context.threadId ?? request.attemptId, attemptId: request.attemptId, messages: request.messages,
      ...(context.stages ? {} : limitOf(request.generation)),
      privacy: context.stages ? createExecutionPolicy({ ...policy, recipients: { kind: 'named', ids: context.stages } }) : policy },
    { ...controls, ...(context.onThinking ? { onThinking: context.onThinking } : {}), onState() {} })
  });
}
