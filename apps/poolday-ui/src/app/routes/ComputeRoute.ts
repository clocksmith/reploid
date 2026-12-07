import type { Scope } from '@reploid/poolday-dom';
import { createComputeServices } from '../../features/compute/infrastructure/hostCompute';
import { ComputePage } from '../../features/compute/presentation/ComputePage';

/** /compute: "Sequence provider" over this page's one contribution controller; sharing stays active across updates. */
export function ComputeRoute(host: object, scope: Scope): HTMLElement {
  const services = createComputeServices(host);
  return ComputePage({ services }, scope);
}
