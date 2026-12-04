import type { Scope } from '@reploid/poolday-dom';
import { createImproveServices } from '../../features/improve/infrastructure/hostImprove';
import { ImprovePage } from '../../features/improve/presentation/ImprovePage';
import type { OpenedProduct } from '../../features/shell/infrastructure/productHost';

/** /improve: its page over this page's host, created while mounted and disposed with it. */
export function ImproveRoute({ product }: { readonly product: OpenedProduct }, scope: Scope): HTMLElement {
  const services = createImproveServices(product);
  scope.onCleanup(() => services.dispose());
  return ImprovePage({ services }, scope);
}
