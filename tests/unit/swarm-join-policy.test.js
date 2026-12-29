import { afterEach, expect, it, vi } from 'vitest';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import { createSwarmTransport } from '../../packages/reploid/src/transport/index.js';
import { createLegacyNetworkOptions } from '../../shared/capabilities/communication/library-adapter.js';
import bootstrap from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import { createWorkSwarm } from '../../shared/host/work-swarm.js';
import { memoryStorage } from '../helpers/memory-storage.js';

vi.mock('../../packages/reploid/src/transport/index.js', async importOriginal => ({
  ...await importOriginal(), createSwarmTransport: vi.fn(),
}));

const roomId = 'reploid-swarm-paired-room';
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

// Exercise the public bootstrap and the room switch, stopping before any socket is opened.
async function switchRoom(href, signalingUrl) {
  const location = new URL(href);
  const storage = memoryStorage();
  vi.stubGlobal('window', { location, localStorage: storage });
  const swarm = createWorkSwarm({ storage, service: {}, participantIdentity: async () => ({ peerId: 'fixture' }),
    networkOptions(deps) {
      const options = createLegacyNetworkOptions(deps);
      expect(options.discoveryScope).toBe('public');
      if (!signalingUrl) return options;
      const { value } = options.config;
      return { ...options, config: resolveConfig({ overrides: { ...value, webrtc: { ...value.webrtc, signalingUrl } } }) };
    },
  });
  const stop = new Error('transport captured');
  createSwarmTransport.mockImplementationOnce(() => { throw stop; });
  try {
    await expect(swarm.connect({ roomId })).rejects.toBe(stop);
    expect(createSwarmTransport).toHaveBeenCalledOnce();
    const [options] = createSwarmTransport.mock.calls[0];
    expect(options.discoveryScope).toBe('private');
    expect(options.getRoomCredentials().roomId).toBe(roomId);
    expect(options.config.value.webrtc.broadcastRoomId).toBe(roomId);
    return options.config.value.webrtc.signalingUrl;
  } finally {
    await swarm.close();
  }
}

it.each([
  ['http://127.0.0.1:8311/#pair=fixture', 'ws://127.0.0.1:8311/swarm'],
  ['http://127.0.0.1:8311/#circle=fixture', 'ws://127.0.0.1:8311/swarm'],
  ['http://localhost:8000/#circle=fixture', 'ws://localhost:8000/swarm'],
  ['https://[::1]:9443/#pair=fixture', 'wss://[::1]:9443/swarm'],
  ['https://replo.id/#circle=fixture', bootstrap.signalingUrl],
])('routes a private room switch from %s through its signaling policy', async (href, endpoint) => {
  expect(await switchRoom(href)).toBe(endpoint + '?scope=private&roomId=' + roomId);
});

it.each(['wss://custom.example/socket?region=test', bootstrap.signalingUrl + '?region=test'])(
  'preserves an explicitly configured signaling endpoint %s on loopback', async endpoint => {
    expect(await switchRoom('http://localhost:8000/#pair=fixture', endpoint)).toBe(endpoint + '&scope=private&roomId=' + roomId);
  });
