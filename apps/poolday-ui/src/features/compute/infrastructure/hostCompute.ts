// Adapts the host's contribution controller (apps/poolday/host/decisions/compute.js) to "Sequence provider". The
// host's contribution session loads, serves, signs and stops; the wording comes from the decisions the vanilla page used.
import * as controllerModule from '../../../../../poolday/host/decisions/compute.js';
import type { ComputeServices } from '../domain/compute';

type AdapterFile = { readonly hash: string; readonly hashAlgorithm: 'sha256'; readonly role: 'adapter'; readonly sizeBytes: number };
type FileHost = { readonly swarm: { acquirePeerAdapter(file: AdapterFile, options: {signal?: AbortSignal}): Promise<{bytes: Uint8Array; sourcePeerId: string}> } };

type Controller = Omit<ComputeServices, 'enrollPasskey'> & { readonly enrollPasskey: () => Promise<void> };
const { getComputeController } = controllerModule as unknown as { readonly getComputeController: (options: { acquirePeerAdapter: FileHost['swarm']['acquirePeerAdapter'] }) => Controller };

/** This page's contribution controller; sharing lasts until the person stops or closes the tab. */
export function createComputeServices(host: object): ComputeServices {
  const controller = getComputeController({ acquirePeerAdapter: (file, controls) => (host as FileHost).swarm.acquirePeerAdapter(file, controls) });
  return { ...controller, enrollPasskey: () => void controller.enrollPasskey() };
}
