/**
 * Zero's and X's connection: the library's client for a page that only asks, joined to the network this browser is set to.
 * A Node server on this computer can take its place: `?server=<origin>` on the page's URL asks that server over HTTP
 * (createInferenceClient) instead, through the same client API. The server lists this page's origin in its inference origins.
 * Only a loopback origin or the page's own is taken, because a link could otherwise send the person's goals to any server
 * without a visible choice.
 */
import { openNetworkInference } from '../../packages/reploid/src/inference/network.js';
import { createInferenceClient } from '../../packages/reploid/src/inference/index.js';
import { resolveSwarmJoin, resolveSwarmSignalingUrl } from '../../shared/capabilities/communication/swarm-join-policy.js';
import { getCurrentReploidStorage } from '../../shared/instance.js';
import policy from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import library from '../../shared/config/reploid-library.json' with { type: 'json' };

/** The code of `connect()` when the person turned the network off in this browser. */
export const NETWORK_OFF = 'REPLOID_NETWORK_OFF';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** The loopback or same-origin http(s) origin of the Node server named by `?server=` on `location`, or null when the page asks the network itself. */
export function chosenServer(location = globalThis.location) {
  const named = location?.search ? new URLSearchParams(location.search).get('server') : null;
  if (!named) return null;
  const url = URL.canParse(named) ? new URL(named) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== named.replace(/\/$/, '') || !(LOOPBACK.has(url.hostname) || url.origin === location.origin)) {
    throw new Error('?server= takes the origin of a Reploid Node server on this computer, such as http://127.0.0.1:8000');
  }
  return url.origin;
}

/** Zero's and X's host of the client API: the Node server `?server=` names, otherwise this page's own request-only connection. */
export function openZeroHost({ location = globalThis.location, fetch, ...options } = {}) {
  const server = chosenServer(location);
  if (server) return { server, inference: createInferenceClient({ baseUrl: server, ...(fetch ? { fetch } : {}) }) };
  return openRequestInference({ location, ...options });
}

/** `createMesh`, `createTransport` and `meshConfig` are for tests. */
export function openRequestInference({ location = globalThis.location, storage = getCurrentReploidStorage(), meshConfig = {}, ...ports } = {}) {
  const { roomId, ...limits } = meshConfig;
  return openNetworkInference({ ...ports, name: 'zero', profile: library.profile, mesh: limits, room() {
    const join = resolveSwarmJoin({ location, storage, policy });
    if (!join.autoConnect) throw Object.assign(new Error('The Reploid mesh is turned off in this browser'), { code: NETWORK_OFF });
    return { signalingUrl: resolveSwarmSignalingUrl({ location, policy, join }), roomId: roomId ?? join.roomId, token: join.token };
  } });
}
