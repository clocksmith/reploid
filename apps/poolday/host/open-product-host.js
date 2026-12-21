/**
 * Opens the Poolday product host the way every shell does: this instance's storage and room, the
 * earning loop beside the session (off unless this page's server publishes it), then the session.
 * The vanilla shell (ui/pool-home/index.js) and the React shell (apps/poolday-ui) both use it.
 */
import { createProductSession } from './product-session.js';
import { openBrowserEarning, deferredEarning } from './credits/browser.js';
import { getPeerRoomId, getPeerRoomBusFactory, getOrderedParticipation } from './product-context.js';
import { getCurrentReploidStorage } from '../../../shared/instance.js';
import { resolveRtcConfig } from '../../../shared/pool/p2p-transport.js';
import { configuredSearchExtension, createBrowserSearch } from './browser-search.js';
import { createBrowserTabSearch } from './browser-tab-search.js';
import { chosenServer } from '../../../shared/capabilities/communication/chosen-server.js';
import { createInferenceClient } from '../../../packages/reploid/src/inference/index.js';
import { createServerSearch } from './server-search.js';

/** This instance's ordered participation; a malformed stage throws here, before any binding. */
export const resolveOrderedParticipation = () => getOrderedParticipation(getCurrentReploidStorage());

export function openProductHost({ operationNetwork = null, canonical = null, ordered, onChanges = () => {}, onDocuments = () => {}, onSharing = () => {} } = {}) {
  const storage = getCurrentReploidStorage();
  // `?server=` names a Node server on this computer whose client API answers instead of this tab's network
  // (shared/capabilities/communication/chosen-server.js); this tab then earns nothing.
  const server = chosenServer(globalThis.location);
  const earningOpening = (globalThis.REPLOID_SWARM_BOOTSTRAP || server ? Promise.resolve(null) : openBrowserEarning({ storage })).catch(error => {
    console.warn('[Reploid] Credits are unavailable', error);
    return null;
  });
  // Use the configured browser extension when present; otherwise offer Search Wikipedia from this tab
  // (explicit opt-in in Settings -> Advanced and per-answer disclosure before Send).
  const extensionId = configuredSearchExtension();
  const webAccess = extensionId
    ? createBrowserSearch({ extensionId, storage, eventTarget: globalThis.window })
    : createBrowserTabSearch({ storage, eventTarget: globalThis.window });
  let host;
  try {
    host = createProductSession({ webAccess, webContribution: globalThis.REPLOID_WEB_CONTRIBUTION ?? null, storage, operationNetwork, canonical,
      ordered: ordered === undefined ? getOrderedParticipation(storage) : ordered, earning: deferredEarning(earningOpening),
      participantIdentity: async () => (await earningOpening)?.identity ?? null,
      networkOptions: () => ({ roomId: getPeerRoomId(), roomBusFactory: getPeerRoomBusFactory(), rtcConfig: resolveRtcConfig() }),
      onChanges, onDocuments, onSharing,
      // The server answers searches too, or says it cannot: nothing goes to the hosted API from this page.
      ...(server ? { inference: createInferenceClient({ baseUrl: server }), search: createServerSearch({ baseUrl: server }) } : {})
    });
  } catch (error) {
    try { webAccess?.close?.(); } catch { /* cleanup */ }
    throw error;
  }
  // `server` tells the screens this page has no network of its own: they leave out what only the network can do.
  return { host, earningOpening, storage, server };
}
