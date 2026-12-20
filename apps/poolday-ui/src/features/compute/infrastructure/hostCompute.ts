// Adapts the host's contribution controller (apps/poolday/host/decisions/compute.js) to "Sequence provider". The
// host's contribution session loads, serves, signs and stops; the wording comes from the decisions the vanilla page used.
import * as controllerModule from '../../../../../poolday/host/decisions/compute.js';
import type { ComputeServices } from '../domain/compute';

type AdapterFile = { readonly hash: string; readonly hashAlgorithm: 'sha256'; readonly role: 'adapter'; readonly sizeBytes: number };
type FileHost = { readonly swarm: null | { acquirePeerAdapter(file: AdapterFile, options: {signal?: AbortSignal}): Promise<{bytes: Uint8Array; sourcePeerId: string}> } };

type Controller = Omit<ComputeServices, 'enrollPasskey'> & { readonly enrollPasskey: () => Promise<void> };
type AcquirePeerAdapter = NonNullable<FileHost['swarm']>['acquirePeerAdapter'];
const { getComputeController } = controllerModule as unknown as { readonly getComputeController: (options: { acquirePeerAdapter: AcquirePeerAdapter }) => Controller };

/** This page's contribution controller; sharing lasts until the person stops or closes the tab. */
export function createComputeServices(host: object): ComputeServices {
  // A page asking a Node server (?server=) has no network of its own to fetch an adapter from.
  const controller = getComputeController({ acquirePeerAdapter: (file, controls) => {
    const swarm = (host as FileHost).swarm;
    return swarm ? swarm.acquirePeerAdapter(file, controls) : Promise.reject(new Error('Peer connection is unavailable'));
  } });
  return { ...controller, enrollPasskey: () => void controller.enrollPasskey() };
}
