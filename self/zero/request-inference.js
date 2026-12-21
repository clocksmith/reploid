/**
 * Zero's and X's connection: the library's client for a page that only asks, joined to the network this browser is set to.
 * A Node server on this computer can take its place: `?server=<origin>` on the page's URL (shared/capabilities/communication/chosen-server.js)
 * asks that server over HTTP (createInferenceClient) instead, through the same client API.
 */
import { openNetworkInference } from '../../packages/reploid/src/inference/network.js';
import { createInferenceClient } from '../../packages/reploid/src/inference/index.js';
import { chosenServer } from '../../shared/capabilities/communication/chosen-server.js';
import { resolveSwarmJoin, resolveSwarmSignalingUrl } from '../../shared/capabilities/communication/swarm-join-policy.js';
import { getCurrentReploidStorage } from '../../shared/instance.js';
import policy from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import library from '../../shared/config/reploid-library.json' with { type: 'json' };

// OWNER COPY PLACEHOLDER: replace before release.
// Zero's and X's status line while `?server=` names the Node server that answers instead of the Reploid network.
// The owner has not supplied this wording; it stays in this one block for review.
export const SERVER_COPY = Object.freeze({
  label: server => `Server at ${server}`,
  connecting: server => `Asking the server at ${server}`,
  unavailable: server => `No ready model on the server at ${server}`
});

/** The Node server `?server=` names on `location`, or null when it names none or one the page refuses (asking then fails with the reason). */
export function namedServer(location = globalThis.location) {
  try { return chosenServer(location); } catch { return null; }
}

/** The code of `connect()` when the person turned the network off in this browser. */
export const NETWORK_OFF = 'REPLOID_NETWORK_OFF';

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
