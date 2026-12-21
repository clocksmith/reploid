/** Real public WebRTC and signed generation. Scripted workstation by default, with an opt-in local Doppler resident. */
import { createWorkSwarm } from '../../shared/host/work-swarm.js';
import { createPeerGenerationMesh } from '../../packages/reploid/src/mesh/peer-generation.js';
import { createWebRTCSwarm } from '../../packages/reploid/src/transport/swarm.js';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };
import bootstrap from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import EventBus from '../../shared/infrastructure/event-bus.js';
import Utils from '../../shared/core/utils.js';

let model = catalog.at(-1), resident = null, physical = null, generationMs = 4000;
const capability = () => ({ kind: 'whole-model', modelIdentity: model.identity });
let node, transport, work, serving = false;
const connected = [], queries = [], signals = [], disclosures = [], authorizations = [], calls = [];
let peak = 0, lostNegotiations = 0;

async function preparePhysicalResident() {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter || adapter.info.isFallbackAdapter !== false || /swiftshader|llvmpipe/i.test(adapter.info.description)) {
    throw new Error('This test requires physical WebGPU');
  }
  const { createWorkResidentProvider } = await import('../../shared/providers/work-resident-provider.js');
  const { createReploidDopplerRuntimeService } = await import('../../shared/infrastructure/doppler-runtime-service.js');
  const { DOPPLER_PACKAGE_VERSION } = await import('../../shared/config/doppler-local-models.js');
  const { DOPPLER_MODULE_URL } = await import('../../shared/engine/doppler-urls.js');
  const { default: profile } = await import('../../shared/config/work-profile.json', { with: { type: 'json' } });
  const { createHttpArtifactStorageContext } = await import(new URL('./storage/artifact-storage-context.js', new URL(DOPPLER_MODULE_URL, location.href)).href);
  const baseUrl = new URL('/weights/', location.href).href;
  const manifestText = await (await fetch(baseUrl + 'manifest.json')).text(), manifest = JSON.parse(manifestText);
  const storageContext = createHttpArtifactStorageContext(baseUrl, manifest, { verifyHashes: true });
  resident = createWorkResidentProvider({ model, service: createReploidDopplerRuntimeService(),
    source: { manifestText, manifest, manifestHash: model.identity, storageContext, baseUrl },
    generation: { ...profile.generation, maxTokens: 32 }, maxOutcomeCharacters: profile.maxOutcomeCharacters });
  await resident.prepare();
  const state = resident.getState();
  if (!state.ready || state.modelIdentity !== model.identity) throw new Error('Prepared model differs from the catalog');
  physical = { modelId: model.id, modelIdentity: state.modelIdentity, runtime: 'dopplerx', version: DOPPLER_PACKAGE_VERSION,
    vendor: adapter.info.vendor, architecture: adapter.info.architecture, fallbackAdapter: adapter.info.isFallbackAdapter };
}

export async function start(id, prompt, physicalModelId) {
  if (physicalModelId && id === 'laptop') {
    // The failing laptop learns and forwards live capability records but loses its outbound negotiation packet.
    // Drop only that leg; both the backup route and application traffic use unmodified native channels.
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (frame) {
      if (this.label === 'reploid' && typeof frame === 'string') {
        const message = JSON.parse(frame);
        const body = message.payload?.body;
        if (message.type === 'reploid:capability-directory' && body?.type === 'signal'
          && body.path[0] === 'phone' && body.path.at(-1) === 'workstation') {
          lostNegotiations++;
          return;
        }
      }
      return send.call(this, frame);
    };
  }
  if (physicalModelId) {
    model = catalog.find(row => row.id === physicalModelId);
    if (!model) throw new Error('Model absent from the catalog');
    generationMs = 90000;
    if (id === 'workstation') await preparePhysicalResident();
  }
  const workstation = id === 'workstation';
  const identity = await createSigningIdentity({ algorithm: 'Ed25519' });
  const utils = Utils.factory({});
  const config = resolveConfig({ overrides: {
    mesh: { enabled: true, executeJobs: workstation, roomId: bootstrap.publicRoomId, generationTimeoutMs: generationMs },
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
      directory: { getLocalCapabilities: () => serving ? [capability()] : [] }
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
      generate(messages, update, controls) {
        calls.push(messages.map(message => message.content));
        if (resident) return resident.generate(messages, update, controls);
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
export const lookup = () => transport.getIntroductions().lookupCapabilities(capability(), { signal: AbortSignal.timeout(5000) });
export const discover = () => work.discoverProvider(model.identity, { signal: AbortSignal.timeout(10000) });
export async function ask({ prompt, participantId, approve }) {
  const previews = [], stages = [];
  try {
    const result = await work.generate([{ role: 'user', content: prompt }], {
      modelId: model.id, modelIdentity: model.identity, signal: AbortSignal.timeout(Math.max(12000, generationMs)),
      privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [participantId] } }),
      approve(preview) { previews.push({ peer: preview.providerId, identity: preview.recipientIdentity });
        return approve && preview.recipientIdentity === participantId; },
      record(event) { stages.push(event.stage); }
    });
    return { text: result.content, peer: result.peerId, previews, stages, model: result.model, modelIdentity: result.modelIdentity,
      provider: result.provider, hardware: result.hardware, completion: result.completion, receipt: result.executionReceipt };
  } catch (error) { return { error: error.message, previews, stages }; }
}
export function state() {
  return { peers: transport.getConnectedPeers().map(peer => peer.id).sort(),
    paths: Object.fromEntries(transport.getPeerStates().filter(peer => peer.channelState === 'open').map(peer => [peer.id, peer.path])),
    attempts: Object.fromEntries(transport.getPeerStates().filter(peer => peer.channelState === 'open').map(peer => [peer.id, peer.attemptId])),
    available: work?.hasProvider(model.id) ?? null, physical, lostNegotiations, connected, disclosures, queries, signals, calls, authorizations, peak };
}

export async function close() { await resident?.close(); }
