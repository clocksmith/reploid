/** Request-only Reploid mesh client: it asks other computers for answers and never contributes this one. */
import { createPeerGenerationMesh } from '../../shared/vendor/reploid/mesh/peer-generation.js';
import { createSwarmTransport } from '../../shared/vendor/reploid/transport/room.js';
import { createExecutionPolicy } from '../../shared/vendor/reploid/chat/execution-policy.js';
import { createSigningIdentity } from '../../shared/vendor/reploid/artifacts/identity.js';
import { resolveConfig } from '../../shared/vendor/reploid/config/index.js';
import { resolveSwarmJoin, resolveSwarmSignalingUrl } from '../../shared/capabilities/communication/swarm-join-policy.js';
import { getCurrentReploidStorage } from '../../shared/instance.js';
import policy from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import library from '../../shared/config/reploid-library.json' with { type: 'json' };

// Peers appear one by one: the best model is awaited briefly before another is taken.
const FIND_MS = 45_000, PREFER_MS = 4_000, POLL_MS = 250;
const MAX_PARTS = 6, TAIL = 40;
const continueFrom = tail => `Your reply was cut off after these exact characters: ${tail}
First repeat those characters exactly, then write the rest. Output nothing else.`;

/** Joins a continued answer on the characters it was asked to repeat; without that overlap the seam is unknown. */
export function joinAnswer(content, next) {
  const tail = content.slice(-TAIL), at = next.indexOf(tail);
  if (at < 0) throw new Error('The mesh could not finish its answer. Try again.');
  return content + next.slice(at + tail.length);
}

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

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const abort = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
  signal?.addEventListener('abort', abort, { once: true });
});

export function createZeroMesh({ location = globalThis.location, storage = getCurrentReploidStorage(), createMesh = createPeerGenerationMesh,
  createTransport = createSwarmTransport, findMs = FIND_MS, preferMs = PREFER_MS, onStatus = null } = {}) {
  const requests = new Map();
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const utils = { logger, generateId: prefix => `${prefix}_${crypto.randomUUID()}` };
  let opening = null, mesh = null, closed = false;
  let status = { phase: 'idle', model: null, detail: 'Reploid network' };
  const report = patch => {
    status = { ...status, ...patch };
    try { onStatus?.({ ...status }); } catch { /* status observation cannot affect execution */ }
  };

  async function open() {
    const join = resolveSwarmJoin({ location, storage, policy });
    if (!join.autoConnect) {
      report({ phase: 'opted-out', model: null, detail: 'Reploid mesh is turned off in this browser' });
      throw new Error('The Reploid mesh is turned off in this browser');
    }
    report({ phase: 'connecting', detail: 'Connecting to Reploid network' });
    const config = resolveConfig({ profile: library.profile, overrides: {
      mesh: { enabled: true, executeJobs: false, maxInboundJobs: 1, roomId: join.roomId },
      webrtc: { signalingUrl: resolveSwarmSignalingUrl({ location, policy, join }), broadcastRoomId: join.roomId, transportOrder: ['webrtc'] } } });
    // A signing identity that lives only as long as this page.
    const identity = { ...await createSigningIdentity({ algorithm: 'ECDSA' }), contribution: {} }, eventBus = createEvents();
    mesh = createMesh({ config, ports: {
      instanceId: `zero:${crypto.randomUUID()}`, modelConfig: null, utils, eventBus, events: createEvents(),
      getExecutionState: () => ({ phase: 'idle', modelIdentity: null }),
      identity: { ensure: async () => identity, save: async () => {}, sync: async () => {},
        rotate: async () => { throw new Error('A page identity does not rotate'); } },
      admitsBeforeDisclosure: true,
      // Nothing inbound is ever admitted or executed; only a request this page is making may be sent.
      authorize: async request => request.action === 'mesh.connect'
        || request.action === 'mesh.dispatch' && requests.get(request.requestContext?.id)?.aborted === false,
      generate: async () => { throw new Error('Zero does not answer for others'); },
      createTransport: () => createTransport({ config, Utils: utils, EventBus: eventBus,
        getSessionId: () => identity.peerId, getRoomCredentials: () => ({ roomId: join.roomId, token: join.token }) })
    } });
    if (closed) { await mesh.close(); throw new Error('Zero mesh is closed'); }
    await mesh.connect();
    report({ phase: 'discovering', detail: 'Finding a ready computer' });
    return mesh;
  }

  const connect = () => (opening ||= open().catch(async error => {
    opening = null;
    const failed = mesh;
    mesh = null;
    await failed?.close().catch(() => {});
    throw error;
  }));

  return Object.freeze({
    getStatus: () => ({ ...status }),
    /** One whole request to one computer serving one of `models` (each with its own fitted messages), best first. */
    async generate({ models, signal }) {
      signal?.throwIfAborted();
      const active = await connect();
      report({ phase: 'discovering', detail: 'Finding a ready computer' });
      let model;
      for (const from = Date.now(), until = from + findMs; ;) {
        signal?.throwIfAborted();
        model = (Date.now() - from < preferMs ? models.slice(0, 1) : models).find(row => active.hasAvailableProvider(row.id, { modelIdentity: row.identity }));
        if (model) break;
        if (Date.now() >= until) {
          report({ phase: 'unavailable', model: null, detail: 'No ready computer on the Reploid network' });
          throw new Error('No computer on the Reploid mesh is ready. Nothing was sent. Try again.');
        }
        await pause(POLL_MS, signal);
      }
      report({ phase: 'answering', model: model.id, detail: `Answering with ${model.id}` });
      const id = crypto.randomUUID(), control = signal ?? new AbortController().signal;
      requests.set(id, control);
      try {
        let content = '';
        // A host limits one answer's length. The same model continues its own cut-off answer, a fixed number of times.
        for (let part = 0; part < MAX_PARTS; part++) {
          const messages = part ? [...model.messages, { role: 'assistant', content }, { role: 'user', content: continueFrom(content.slice(-TAIL)) }] : model.messages;
          const result = await active.generate(messages, null, { signal: control, modelId: model.id, modelIdentity: model.identity, adapterIdentities: [],
            privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }), requestContext: { id, contextId: null } });
          control.throwIfAborted();
          if (result?.model !== model.id || result.modelIdentity !== model.identity || result.adapterIdentities?.length
            || typeof result.content !== 'string') throw new Error('The mesh answered with a different model');
          content = part ? joinAnswer(content, result.content) : result.content;
          if (result.completion?.stopReason !== 'max-tokens') {
            report({ phase: 'ready', model: model.id, detail: `Answered by ${model.id}` });
            return { content, model: model.id };
          }
        }
        throw new Error('The answer was too long for the mesh. Ask for something smaller.');
      } finally { requests.delete(id); }
    },
    async close() {
      closed = true;
      await opening?.catch(() => {});
      await mesh?.close();
    }
  });
}
