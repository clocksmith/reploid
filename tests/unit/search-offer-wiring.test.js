// @vitest-environment node
// A server's search channel listens on the server's own event bus, so a visitor who connects is offered search at once.
import { expect, it, vi } from 'vitest';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
const ports = vi.hoisted(() => ({ eventBus: null, peers: [], sent: [] }));
vi.mock('../../packages/reploid/src/transport/index.js', async original => ({ ...await original(),
  createSwarmTransport: ({ EventBus }) => { ports.eventBus = EventBus; return { onMessage() {}, offMessage() {}, disconnect() {},
    sendToPeer: (peer, type, payload) => { ports.sent.push([peer, type, payload]); return true; }, getConnectedPeers: () => ports.peers }; } }));
vi.mock('../../packages/reploid/src/mesh/index.js', async original => ({ ...await original(),
  createPeerGenerationMesh: ({ ports: input }) => ({ connect: async () => { input.createTransport(); }, close: async () => {}, refreshAdvertisement() {},
    getSwarmSnapshot: () => ({ connectionState: 'connected' }) }),
  createAutomaticPartitions: () => ({ getState: () => ({ phase: 'idle' }), contribute: async () => {}, stop: async () => {}, close: async () => {} }) }));
import { createNativeParticipant } from '../../server/native-participant-runtime.js';

it('offers a server\'s search to a computer when it connects', async () => {
  const participant = await createNativeParticipant({ identity: await createSigningIdentity({ algorithm: 'Ed25519' }), rtc: { RTCPeerConnection() {} }, WebSocket() {},
    model: { id: 'fixture', identity: 'sha256:' + 'a'.repeat(64) }, modelDirectory: '/unused', nativeGpu: async () => {},
    signalingUrl: 'ws://localhost:1', roomId: 'mesh', roomToken: 's'.repeat(32), webWorker: { service: 'bing', version: '1' } });
  try {
    ports.sent.length = 0; ports.peers = [{ id: 'visitor' }];
    ports.eventBus.emit('swarm:peer-connected', { peerId: 'visitor' });
    expect(ports.sent).toEqual([['visitor', 'reploid:web-offer', { service: 'bing', version: '1' }]]);
  } finally { await participant.close(); }
});
