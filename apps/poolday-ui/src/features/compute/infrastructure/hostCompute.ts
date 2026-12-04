// Adapts the host's contribution controller (apps/poolday/host/decisions/compute.js) to "Sequence provider". The
// host's contribution session loads, serves, signs and stops; the wording comes from the decisions the vanilla page used.
import * as controllerModule from '../../../../../poolday/host/decisions/compute.js';
import type { ComputeServices } from '../domain/compute';

type Controller = Omit<ComputeServices, 'enrollPasskey'> & { readonly enrollPasskey: () => Promise<void> };
const { getComputeController } = controllerModule as unknown as { readonly getComputeController: () => Controller };

/** This page's contribution controller; sharing lasts until the person stops or closes the tab. */
export function createComputeServices(): ComputeServices {
  const controller = getComputeController();
  return { ...controller, enrollPasskey: () => void controller.enrollPasskey() };
}
