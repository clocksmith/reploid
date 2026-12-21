import type { Scope } from '@reploid/poolday-dom';
import { Text } from '@reploid/poolday-ui';
import { createComputeServices } from '../../features/compute/infrastructure/hostCompute';
import { ComputePage } from '../../features/compute/presentation/ComputePage';
import type { OpenedProduct } from '../../features/shell/infrastructure/productHost';
import { chosenServerCopy } from '../../l10n/chosenServer';

/**
 * /compute: "Sequence provider" over this page's one contribution controller; sharing stays active across updates.
 * A page asking a Node server (`?server=`) has no network to contribute through, so it shows no controls.
 */
export function ComputeRoute({ product }: { readonly product: OpenedProduct }, scope: Scope): HTMLElement {
  if (product.server) return Text({ muted: true, data: { 'data-compute-network-only': true }, children: chosenServerCopy.networkOnly });
  const services = createComputeServices(product.host);
  return ComputePage({ services }, scope);
}
