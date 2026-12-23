// @vitest-environment node
import { it, expect, vi } from 'vitest';
const observed = vi.hoisted(() => ({ options: null, listed: null }));
vi.mock('../../packages/reploid/src/transport/index.js', async importOriginal => ({
  ...await importOriginal(),
  createSwarmTransport: options => {
    observed.options = options; observed.listed = options.introductions.directory?.getLocalCapabilities() ?? null;
    throw new Error('transport-witness');
  }
}));
import { createNativeParticipant } from '../../server/native-participant-runtime.js';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { WEB_ACCESS_POLICY } from '../../packages/reploid/src/mesh/index.js';
import bootstrap from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
it('forwards the live configuration port to transport without opening a GPU', async () => {
  const getRtcConfig = vi.fn(async () => ({ iceServers: [], iceTransportPolicy: 'relay' }));
  const nativeGpu = vi.fn();
  await expect(createNativeParticipant({ identity: await createSigningIdentity({ algorithm: 'Ed25519' }),
    model: { id: 'test', identity: 'sha256:' + 'a'.repeat(64) }, modelDirectory: '/unused', nativeGpu,
    rtc: { RTCPeerConnection: class {} }, WebSocket: class {}, signalingUrl: bootstrap.signalingUrl,
    roomId: bootstrap.publicRoomId, roomToken: bootstrap.publicJoinMarker, getRtcConfig,
    executionMode: 'whole-model', createWholeModel: () => ({ getExecutionState: () => ({ ready: false }), getState: () => ({ ready: false }), close: async () => {} })
  })).rejects.toThrow('transport-witness');
  expect(observed.options.getRtcConfig).toBe(getRtcConfig);
  expect(await observed.options.getRtcConfig()).toEqual({ iceServers: [], iceTransportPolicy: 'relay' });
  expect(nativeGpu).not.toHaveBeenCalled();
});

it('lists in the public directory only what it serves now', async () => {
  const identity = await createSigningIdentity({ algorithm: 'Ed25519' }), model = { id: 'test', identity: 'sha256:' + 'a'.repeat(64) };
  const listed = async ({ ready = true, accepting = true, ...more } = {}) => {
    await expect(createNativeParticipant({ identity, model, modelDirectory: '/unused', nativeGpu: vi.fn(),
      rtc: { RTCPeerConnection: class {} }, WebSocket: class {}, signalingUrl: bootstrap.signalingUrl,
      roomId: bootstrap.publicRoomId, roomToken: bootstrap.publicJoinMarker, executionMode: 'whole-model',
      upgradeGate: { open: () => accepting }, webWorker: { service: 'bing' },
      createWholeModel: () => ({ getExecutionState: () => ({ ready }), getState: () => ({ ready }), close: async () => {} }), ...more
    })).rejects.toThrow('transport-witness');
    return observed.listed;
  };
  const whole = { kind: 'whole-model', modelIdentity: model.identity };
  const search = { kind: 'web-search', modelIdentity: WEB_ACCESS_POLICY.directoryIdentities.bing };
  expect(await listed()).toEqual([whole, search]);
  expect(await listed({ ready: false })).toEqual([search]);
  expect(await listed({ webWorker: null })).toEqual([whole]);
  expect(await listed({ accepting: false })).toEqual([]);
  // A private room keeps its admission and no directory.
  expect(await listed({ roomId: 'reploid-swarm-private-room', roomToken: 'private-room-token-for-this-test' })).toBeNull();
});
