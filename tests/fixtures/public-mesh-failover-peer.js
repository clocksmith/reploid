/** Real public WebRTC and signed generation. The workstation's model output is scripted. */
import { createWorkSwarm } from '../../apps/poolday/host/work-swarm.js';
import { createPeerGenerationMesh } from '../../shared/vendor/reploid/mesh/peer-generation.js';
import { createWebRTCSwarm } from '../../shared/vendor/reploid/transport/swarm.js';
import { createSigningIdentity } from '../../shared/vendor/reploid/artifacts/identity.js';
import { createExecutionPolicy } from '../../shared/vendor/reploid/chat/execution-policy.js';
import { resolveConfig } from '../../shared/vendor/reploid/config/index.js';
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };
import bootstrap from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import EventBus from '../../shared/infrastructure/event-bus.js';
import Utils from '../../shared/core/utils.js';

const model = catalog.at(-1);
const capability = { kind: 'whole-model', modelIdentity: model.identity };
let node, transport, work, serving = false;
const connected = [], queries = [], signals = [], disclosures = [], authorizations = [], calls = [];
let peak = 0;

export async function start(id, prompt) {
  const workstation = id === 'workstation';
  const identity = await createSigningIdentity({ algorithm: 'Ed25519' });
  const utils = Utils.factory({});
  const config = resolveConfig({ overrides: {
    mesh: { enabled: true, executeJobs: workstation, roomId: bootstrap.publicRoomId, generationTimeoutMs: 4000 },
    webrtc: { sessionId: id, signalingUrl: null, transportOrder: ['webrtc'], heartbeatIntervalMs: 500, peerTimeoutMs: 3500 }
  } });
  function observe(bus) {
    return { ...bus, emit(type, event) {
      if (type === 'swarm:peer-connected') connected.push(event.peerId);
      if (type.startsWith('swarm:message:')) {
        const message = type.slice('swarm:message:'.length);
        if (JSON.stringify(event.payload).includes(prompt)) disclosures.push({ from: event.peerId, message });
        if (message === 'reploid:capability-directory') {
          const body = event.payload.body;
          queries.push({ from: event.peerId, type: body?.type });
          if (body?.type === 'signal') signals.push({ from: event.peerId, path: body.path });
        }
        if (message === 'reploid:introduction-signal') {
          signals.push({ from: event.peerId, sender: event.payload.record?.body.from, recipient: event.payload.record?.body.to });
        }
      }
      peak = Math.max(peak, transport?.getStats().totalPeers ?? 0);
      bus.emit(type, event);
    } };
  }
  const options = bus => ({ Utils: utils, EventBus: observe(bus), config, peerId: id, rtcConfig: { iceServers: [] },
    autoConnect: true, discoveryScope: 'public', getInviteUrl: () => location.href,
    WebSocket: class { constructor() { throw new Error('No signaling server in this topology'); } } });
  if (id === 'phone') {
    work = createWorkSwarm({ storage: localStorage, participantIdentity: async () => identity,
      networkOptions: deps => options(deps.EventBus) });
    await work.connect();
    transport = work.getOwnerPairingChannel().transport;
  } else {
    const bus = EventBus.factory({ Utils: utils });
    transport = createWebRTCSwarm({ ...options(bus), introductions: {
      getIdentity: () => identity, authorize: () => true,
      directory: { getLocalCapabilities: () => serving ? [capability] : [] }
    } });
    node = createPeerGenerationMesh({ config, ports: {
      instanceId: id, utils, events: bus, eventBus: bus, createTransport: () => transport,
      modelConfig: workstation ? { id: model.id } : null, admitsBeforeDisclosure: true,
      getExecutionState: () => ({ phase: serving ? 'ready' : 'idle', modelIdentity: serving ? model.identity : null }),
      identity: { ensure: async () => identity, save() {}, sync() {} },
      authorize(request) {
        if (request.action === 'mesh.connect') return true;
        authorizations.push(request.action);
        return serving && ['mesh.admit', 'mesh.execute'].includes(request.action);
      },
      generate(messages, update) {
        calls.push(messages.map(message => message.content));
        update?.('4');
        return { model: model.id, modelIdentity: model.identity, provider: 'scripted-test-executor', content: '4',
          completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 5, generatedTokenCount: 1, stopReason: 'eos-token' } };
      }
    } });
    await node.connect();
  }
  return transport.getIntroductions().exportContact();
}

// Only the original topology edges may use the test's out-of-band invitation channel.
export const pair = contact => transport.getIntroductions().connect(contact, globalThis.deliverInvitation);
export const receive = envelope => transport.getIntroductions().receive(null, 'reploid:introduction-signal', envelope, globalThis.deliverInvitation);
export async function offer() {
  serving = true;
  node.refreshAdvertisement();
  await transport.getIntroductions().refreshCapabilities();
}
export const lookup = () => transport.getIntroductions().lookupCapabilities(capability, { signal: AbortSignal.timeout(5000) });
export const discover = () => work.discoverProvider(model.identity, { signal: AbortSignal.timeout(10000) });
export async function ask({ prompt, participantId, approve }) {
  const previews = [], stages = [];
  try {
    const result = await work.generate([{ role: 'user', content: prompt }], {
      modelId: model.id, modelIdentity: model.identity, signal: AbortSignal.timeout(12000),
      privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [participantId] } }),
      approve(preview) { previews.push({ peer: preview.providerId, identity: preview.recipientIdentity });
        return approve && preview.recipientIdentity === participantId; },
      record(event) { stages.push(event.stage); }
    });
    return { text: result.content, peer: result.peerId, previews, stages };
  } catch (error) { return { error: error.message, previews, stages }; }
}
export function state() {
  return { peers: transport.getConnectedPeers().map(peer => peer.id).sort(),
    attempts: Object.fromEntries(transport.getPeerStates().filter(peer => peer.channelState === 'open').map(peer => [peer.id, peer.attemptId])),
    available: work?.hasProvider(model.id) ?? null, connected, disclosures, queries, signals, calls, authorizations, peak };
}
