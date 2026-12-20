/**
 * Zero's and X's connection: the library's client for a page that only asks, joined to the network this browser is set to.
 * Another host of that API (a Node server's createInferenceClient) can take its place.
 */
import { openNetworkInference } from '../../packages/reploid/src/inference/network.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import { resolveSwarmJoin, resolveSwarmSignalingUrl } from '../../shared/capabilities/communication/swarm-join-policy.js';
import { getCurrentReploidStorage } from '../../shared/instance.js';
import policy from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import library from '../../shared/config/reploid-library.json' with { type: 'json' };

/** The code of `connect()` when the person turned the network off in this browser. */
export const NETWORK_OFF = 'REPLOID_NETWORK_OFF';

/** `createMesh`, `createTransport` and `meshConfig` are for tests. */
export function openRequestInference({ location = globalThis.location, storage = getCurrentReploidStorage(), meshConfig = {}, ...ports } = {}) {
  return openNetworkInference({ ...ports, name: 'zero', room() {
    const join = resolveSwarmJoin({ location, storage, policy });
    if (!join.autoConnect) throw Object.assign(new Error('The Reploid mesh is turned off in this browser'), { code: NETWORK_OFF });
    const config = resolveConfig({ profile: library.profile, overrides: {
      mesh: { enabled: true, executeJobs: false, maxInboundJobs: 1, roomId: join.roomId, ...meshConfig },
      webrtc: { signalingUrl: resolveSwarmSignalingUrl({ location, policy, join }), broadcastRoomId: join.roomId, transportOrder: ['webrtc'] } } });
    return { config, roomId: join.roomId, token: join.token };
  } });
}
