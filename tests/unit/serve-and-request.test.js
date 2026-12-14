// @vitest-environment node
// A credit host earns by serving and spends from the same computer, at the same time (docs/self-serve-credits.md).
import { expect, it, vi } from 'vitest';
import { createSigningIdentity } from '../../shared/vendor/reploid/artifacts/identity.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';

const model = { id: 'fixture', identity: 'sha256:' + 'a'.repeat(64), generation: { maxTokens: 8 } };
const meshGenerate = vi.hoisted(() => vi.fn(async () => { throw Error('asked the mesh'); }));
vi.mock('../../shared/vendor/reploid/transport/index.js', async original => ({ ...await original(),
  createSwarmTransport: () => ({ onMessage() {}, offMessage() {}, getConnectedPeers: () => [], disconnect() {} }) }));
vi.mock('../../shared/vendor/reploid/mesh/index.js', async original => ({ ...await original(),
  createPeerGenerationMesh: ({ ports }) => ({ connect: async () => { ports.createTransport(); }, close: async () => {}, refreshAdvertisement() {}, generate: meshGenerate,
    getSwarmSnapshot: () => ({ peers: [{ peerId: 'connection-1', participantId: 'peer:' + 'd'.repeat(24), identityVerified: true, model: 'fixture',
      modelIdentity: 'sha256:' + 'a'.repeat(64), hasInference: true, readiness: 'ready', availableSlots: 1, identityProtocol: 1, admissionProtocol: 2 }] }),
    verifyPeerIdentity: async () => null, getVerifiedPeerIdentity: () => null }) }));
const { createNativeParticipant } = await import('../../server/native-participant-runtime.js');

const serving = async extra => createNativeParticipant({ identity: await createSigningIdentity({ algorithm: 'Ed25519' }), model, modelDirectory: '/unused',
  nativeGpu: vi.fn(), rtc: { RTCPeerConnection: class {} }, WebSocket: class {}, signalingUrl: 'ws://127.0.0.1:1/signaling', roomId: 'private-room', roomToken: 'x'.repeat(32),
  executionMode: 'whole-model', createWholeModel: () => ({ getState: () => ({ ready: true, modelIdentity: model.identity, adapterIdentities: [] }),
    getExecutionState: () => ({ phase: 'ready' }), supportedOperations: () => ['generate'], stop: async () => {}, close: async () => {} }), ...extra });

it('a serving credit host offers the other computers to its owner and asks only them, never itself', async () => {
  const host = await serving({ requestWhileServing: true });
  try {
    expect(host.getState()).toMatchObject({ ready: true, models: [{ id: 'fixture', availability: 'ready', verifiedProviderIdentities: { 'connection-1': 'peer:' + 'd'.repeat(24) } }] });
    await expect(host.generate({ threadId: 't', attemptId: 'a', model, messages: [{ role: 'user', content: 'hi' }],
      privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) },
    { signal: new AbortController().signal, requestApproval: async () => true })).rejects.toThrow('asked the mesh');
    expect(meshGenerate.mock.calls[0][2]).toMatchObject({ remoteOnly: true });
  } finally { await host.close(); }
});

it('any other whole-model host still serves only', async () => {
  const host = await serving();
  try { expect(host.getState()).not.toHaveProperty('models'); }
  finally { await host.close(); }
});
