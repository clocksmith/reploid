import { afterEach, describe, expect, it, vi } from 'vitest';

import { initializeSwarm } from '../../self/boot-helpers/services.js';
import { isSwarmRequested, resolveSwarmJoin } from '../../shared/capabilities/communication/swarm-join-policy.js';
import { memoryStorage } from '../helpers/memory-storage.js';

const policy = { publicRoomId: 'reploid-swarm-public', publicJoinMarker: 'marker', autoConnect: true };
const at = query => ({ href: `https://example.test/x${query}`, search: query });

afterEach(() => vi.unstubAllGlobals());

describe('swarm request', () => {
  it.each([
    ['?swarm=off', {}, false],
    ['?swarm=OFF', {}, false],
    ['?swarm=%20off%20', {}, false],
    ['?swarm=false', {}, false],
    ['?swarm=off', { REPLOID_SWARM_ENABLED: 'true' }, false],
    ['', {}, false],
    ['?swarm=', {}, false],
    ['', { REPLOID_SWARM_ENABLED: 'false' }, false],
    ['', { REPLOID_SWARM_ENABLED: 'true' }, true],
    ['?swarm=true', {}, true],
    ['?swarm=public', {}, true],
    ['?swarm=team', { REPLOID_SWARM_ENABLED: 'false' }, true],
    ['?swarm=true', { REPLOID_NETWORK_ENABLED_V2: 'false' }, false],
    ['', { REPLOID_SWARM_ENABLED: 'true', REPLOID_NETWORK_ENABLED_V2: 'false' }, false]
  ])('%s with %o is %s', async (query, saved, expected) => {
    const storage = memoryStorage(saved), location = at(query);
    expect(isSwarmRequested({ location, storage })).toBe(expected);

    vi.stubGlobal('window', { location });
    vi.stubGlobal('localStorage', storage);
    const transport = { init: vi.fn(async () => true), getTransportType: () => 'webrtc' };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    await initializeSwarm({ resolve: async () => transport }, ['SwarmTransport'], logger);
    expect(transport.init).toHaveBeenCalledTimes(expected ? 1 : 0);
  });

  it('is refused by the page that connects automatically in the same cases', () => {
    for (const [query, saved] of [['?swarm=off', {}], ['?swarm=False', {}], ['', { REPLOID_NETWORK_ENABLED_V2: 'false' }]]) {
      expect(resolveSwarmJoin({ location: at(query), storage: memoryStorage(saved), policy }).autoConnect, query).toBe(false);
    }
    expect(resolveSwarmJoin({ location: at(''), storage: memoryStorage(), policy }).autoConnect).toBe(true);
  });
});
