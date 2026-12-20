/**
 * The client API of a browser tab that only asks: it joins the Reploid network with an identity that lives as long as
 * the page, sends the requests this page makes, and never answers for others. Zero and X use it through
 * `@reploid/core/inference`, so another host of that API (a Node server's createInferenceClient) can take its place.
 */
import { createPeerGenerationMesh } from '../../shared/vendor/reploid/mesh/peer-generation.js';
import { createSwarmTransport } from '../../shared/vendor/reploid/transport/room.js';
import { normalizeGenerationSettings } from '../../shared/vendor/reploid/mesh/generation-settings.js';
import { createInference, executionError } from '../../shared/vendor/reploid/inference/index.js';
import { createSigningIdentity } from '../../shared/vendor/reploid/artifacts/identity.js';
import { resolveConfig } from '../../shared/vendor/reploid/config/index.js';
import { resolveSwarmJoin, resolveSwarmSignalingUrl } from '../../shared/capabilities/communication/swarm-join-policy.js';
import { getCurrentReploidStorage } from '../../shared/instance.js';
import policy from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import library from '../../shared/config/reploid-library.json' with { type: 'json' };

/** The code of `connect()` when the person turned the network off in this browser. */
export const NETWORK_OFF = 'REPLOID_NETWORK_OFF';

function createEvents() {
  const handlers = new Map();
  return {
    emit(event, detail) { for (const handler of [...(handlers.get(event) || [])]) handler(detail); },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event).add(handler);
      return () => handlers.get(event).delete(handler);
    }
  };
}

// A name @reploid/core/inference accepts. A computer that advertises any other is left out, so it cannot fail the whole list.
const isModelName = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && value === value.trim();
const unavailable = message => executionError('EXECUTION_ROUTE_UNAVAILABLE', `${message} Nothing was sent.`);

/**
 * `connect()` joins the network once; every call of `inference` that needs the network joins it first. `createMesh`,
 * `createTransport` and `meshConfig` are for tests.
 */
export function openRequestInference({ location = globalThis.location, storage = getCurrentReploidStorage(), createMesh = createPeerGenerationMesh,
  createTransport = createSwarmTransport, meshConfig = {} } = {}) {
  const requests = new Map();
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const utils = { logger, generateId: prefix => `${prefix}_${crypto.randomUUID()}` };
  let opening = null, mesh = null, closed = false;
  const stopIfClosed = () => { if (closed) throw new Error('The network connection is closed'); };

  async function open() {
    const join = resolveSwarmJoin({ location, storage, policy });
    if (!join.autoConnect) throw Object.assign(new Error('The Reploid mesh is turned off in this browser'), { code: NETWORK_OFF });
    const config = resolveConfig({ profile: library.profile, overrides: {
      mesh: { enabled: true, executeJobs: false, maxInboundJobs: 1, roomId: join.roomId, ...meshConfig },
      webrtc: { signalingUrl: resolveSwarmSignalingUrl({ location, policy, join }), broadcastRoomId: join.roomId, transportOrder: ['webrtc'] } } });
    // A signing identity that lives only as long as this page.
    const identity = { ...await createSigningIdentity({ algorithm: 'ECDSA' }), contribution: {} }, eventBus = createEvents();
    mesh = createMesh({ config, ports: {
      instanceId: `zero:${crypto.randomUUID()}`, modelConfig: null, utils, eventBus, events: createEvents(),
      getExecutionState: () => ({ phase: 'idle', modelIdentity: null }),
      identity: { ensure: async () => identity, save: async () => {}, sync: async () => {},
        rotate: async () => { throw new Error('A page identity does not rotate'); } },
      admitsBeforeDisclosure: true,
      // Nothing inbound is ever admitted or executed. A request leaves only while this page runs it, on the route it planned.
      async authorize(request) {
        if (request.action === 'mesh.connect') return true;
        const controls = request.action === 'mesh.dispatch' ? requests.get(request.requestContext?.id) : null;
        return controls?.signal.aborted === false && await controls.requestApproval({ modelId: request.modelId, modelIdentity: request.modelIdentity,
          adapterIdentities: request.adapterIdentities, recipients: [request.recipientIdentity], privacyBinding: request.privacyBinding,
          input: { messages: request.messages } }) === true && !controls.signal.aborted;
      },
      generate: async () => { throw new Error('This page does not answer for others'); },
      createTransport: () => createTransport({ config, Utils: utils, EventBus: eventBus,
        getSessionId: () => identity.peerId, getRoomCredentials: () => ({ roomId: join.roomId, token: join.token }) })
    } });
    stopIfClosed();
    await mesh.connect();
    stopIfClosed();
    return mesh;
  }
  const openOnce = () => (opening ||= open().catch(async error => {
    opening = null;
    const failed = mesh;
    mesh = null;
    await failed?.close().catch(() => {});
    throw error;
  }));
  const connect = async () => { stopIfClosed(); return openOnce(); };
  const served = (active, model, includeBusy = true) => active.hasAvailableProvider(model.id,
    { modelIdentity: model.identity, adapterIdentities: model.adapterIdentities, includeBusy });

  const inference = createInference({
    async listModels() {
      const active = await connect();
      const named = new Map(active.getSwarmSnapshot().peers.filter(peer => isModelName(peer.model) && peer.modelIdentity)
        .map(peer => [`${peer.model} ${peer.modelIdentity}`, { id: peer.model, identity: peer.modelIdentity, adapterIdentities: [] }]));
      return [...named.values()].filter(model => served(active, model))
        .map(model => ({ ...model, routes: [{ route: 'remote', availability: served(active, model, false) ? 'ready' : 'busy' }] }));
    },
    async resolveRoute({ model, policy: required }) {
      if (required.placement !== 'network-allowed' || required.recipients.kind === 'none') throw unavailable('This page only asks other computers.');
      if (!served(await connect(), model)) throw unavailable('No ready computer serves this model.');
      const route = { shape: 'remote', backend: 'doppler-plaintext/v1', maxCharge: { kind: 'free' } };
      return required.recipients.kind === 'named' ? { ...route, participants: [...required.recipients.ids], selection: 'one-of' }
        : { ...route, selection: 'any-eligible' };
    },
    async execute({ plan, policy: required, request }, controls) {
      const active = await connect(), { model } = plan.route, { maxOutputTokens } = request.generation;
      requests.set(request.attemptId, controls);
      try {
        const result = await active.generate(request.messages, text => controls.onDelta({ text }), { signal: controls.signal,
          modelId: model.id, modelIdentity: model.identity, adapterIdentities: [...model.adapterIdentities], privacy: required,
          onDelivery: controls.onDelivery, requestContext: { id: request.attemptId, contextId: null },
          ...(maxOutputTokens === null ? {} : { settings: normalizeGenerationSettings({ maxOutputTokens }) }) });
        const completion = result.completion ?? null;
        return { content: result.content, model: result.model, modelIdentity: result.modelIdentity, adapterIdentities: result.adapterIdentities ?? [],
          execution: { completion, stopReason: completion?.stopReason ?? null, ...(result.delivery ? { delivery: result.delivery } : {}) } };
      } finally { requests.delete(request.attemptId); }
    }
  });

  return Object.freeze({ inference, connect: async () => { await connect(); }, async close() {
    closed = true;
    // A connection still opening is closed first, which ends its wait; the attempt then fails and clears itself.
    await mesh?.close();
    await opening?.catch(() => {});
  } });
}
