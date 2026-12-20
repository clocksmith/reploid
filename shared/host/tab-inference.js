/**
 * The client API of a browser tab (`@reploid/core/inference`): one request runs on this computer, on one other computer,
 * or across several holding parts of a model. chat-execution.js places and runs it; this file states the route first.
 *
 * Any caller sends a pin, requirements and messages. A conversation also passes `context: { request, controls }`: its
 * stored request (permissions, adapters, a prepared split) and its observers. A caller with no stored request may pass
 * `contextId`, which keeps its turns together on one computer, and its observers. The executor's own answer and error come
 * back on that context as `raw` and `failure`; the result and receipt are the API's.
 */
import { createInference, executionError } from '../../packages/reploid/src/inference/index.js';
import { createChatExecution } from './chat-execution.js';
import { currentPartitionRoute } from './partition-release.js';
import profile from '../config/work-profile.json' with { type: 'json' };

const adapterIdentitiesOf = model => (model.adapters || []).map(adapter => adapter.identity);
const unavailable = message => executionError('EXECUTION_ROUTE_UNAVAILABLE', `${message} Nothing was sent.`);

/**
 * `held` (held-models.js) lists and opens this browser's own files. A host that tracks them itself passes `isCached` and
 * `resolveLocalSource`. Every other option is createChatExecution's.
 */
export function createTabInference({ swarm = null, partitions = null, models = [], held = null, localExecution = true,
  isCached = model => held?.has(model) === true, getModels = () => [...models, ...(partitions?.getModels() || [])], ...options }) {
  const execution = createChatExecution({ profile, resolveLocalSource: held?.source, ...options, isCached, swarm, partitions, models, getModels, localExecution });

  const whole = () => getModels().filter(model => model.provider === 'doppler' && !model.partition && !model.fleet);
  const split = () => getModels().filter(model => model.partition && currentPartitionRoute(model, getModels()));
  const samePin = (model, pin) => model.id === pin.id && model.identity === pin.identity
    && JSON.stringify(adapterIdentitiesOf(model)) === JSON.stringify(pin.adapterIdentities);
  /** The catalog model a pin names, with the exact adapters it lists. */
  const pinned = (pin, shape) => {
    if (shape === 'split') return split().find(model => samePin(model, pin));
    const model = whole().find(item => item.id === pin.id && item.identity === pin.identity);
    if (!model || samePin(model, pin)) return model;
    const adapters = pin.adapterIdentities.map(identity => model.availableAdapters?.find(adapter => adapter.identity === identity));
    return adapters.every(Boolean) ? { ...model, adapters } : undefined;
  };
  const remoteAvailability = model => {
    const selection = { modelIdentity: model.identity, adapterIdentities: adapterIdentitiesOf(model) };
    if (!swarm?.hasProvider?.(model.id, selection)) return null;
    return swarm.hasProvider(model.id, { ...selection, includeBusy: false }) ? 'ready' : 'busy';
  };
  const onThisComputer = model => {
    const local = execution.getLocalState();
    return localExecution && (isCached(model) || (local?.ready === true && local.modelIdentity === model.identity));
  };

  /** What a conversation would have stored for this request. `route` is the one asked for, or the one already planned. */
  async function requestFor({ pin, policy, route }, signal = null) {
    if (localExecution && (route === 'local' || route === 'auto')) await held?.list();
    if (route === 'split-local-edges') throw unavailable('This tab has no split that keeps the prompt on your own devices.');
    let shape = route;
    if (route === 'auto') {
      const model = pinned(pin, 'whole');
      const remote = model && remoteAvailability(model);
      shape = 'remote';
      if (model && onThisComputer(model)) shape = 'local';
      else if (!remote && pinned(pin, 'split')) shape = 'split';
    }
    const model = pinned(pin, shape);
    if (!model) throw unavailable(shape === 'split' ? 'No split of this model is ready.' : 'This tab does not know this model.');
    if (shape === 'local' && !onThisComputer(model)) throw unavailable('This computer does not hold this model.');
    if (shape === 'remote' && typeof swarm?.generate !== 'function') throw unavailable('No connected participant can execute this model.');
    if (shape === 'remote' && policy.recipients.kind === 'named' && typeof swarm.hasNamedProvider === 'function'
      && !await swarm.hasNamedProvider(model.id, { modelIdentity: model.identity, adapterIdentities: adapterIdentitiesOf(model),
        recipientIds: policy.recipients.ids, signal })) throw unavailable('No named computer serves this model.');
    const here = shape === 'local';
    return { model, privacy: policy, permissions: { executionLocation: here ? 'local' : 'network', sharingScope: here ? 'local' : 'network' } };
  }

  const inference = createInference({
    async listModels() {
      if (localExecution) await held?.list();
      const rows = new Map();
      const add = (model, route, availability) => {
        if (!availability) return;
        const pin = { id: model.id, identity: model.identity, adapterIdentities: adapterIdentitiesOf(model) }, key = JSON.stringify(pin);
        if (!rows.has(key)) rows.set(key, { ...pin, routes: [] });
        const { routes } = rows.get(key);
        if (!routes.some(item => item.route === route)) routes.push({ route, availability });
      };
      for (const model of whole()) {
        add(model, 'local', onThisComputer(model) ? 'ready' : null);
        add(model, 'remote', remoteAvailability(model));
      }
      for (const model of split()) add(model, 'split', model.networkAvailability ?? model.availability);
      return [...rows.values()];
    },
    async resolveRoute(asked, { context, signal } = {}) {
      const request = context?.request ?? await requestFor({ pin: asked.model, policy: asked.policy, route: asked.execution.route }, signal);
      return execution.resolveRoute(request, asked);
    },
    async execute({ plan, policy, request }, controls, context = {}) {
      const { maxOutputTokens } = request.generation;
      try {
        const asked = context.request ?? { ...await requestFor({ pin: plan.route.model, policy, route: plan.route.shape }, controls.signal),
          threadId: context.contextId ?? request.attemptId, attemptId: request.attemptId, participantId: 'local',
          ...(maxOutputTokens === null ? {} : { maxOutputTokens }) };
        const expectedRecipient = context.controls?.expectedRecipient;
        context.raw = await execution.execute({ ...asked, privacy: policy, messages: request.messages },
          { onState() {}, ...controls, ...(expectedRecipient ? { expectedRecipient } : {}) });
        return context.raw;
      } catch (error) { context.failure = error; throw error; }
    }
  });

  return Object.freeze({ inference, execution,
    async close() { try { await execution.close(); } finally { await held?.close(); } } });
}
