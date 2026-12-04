import type { Scope } from '@reploid/poolday-dom';
import { createExperimentsServices } from '../../features/experiments/infrastructure/hostExperiments';
import { ExperimentsPage } from '../../features/experiments/presentation/ExperimentsPage';
import type { OpenedProduct } from '../../features/shell/infrastructure/productHost';

/** /experiments: its page over this page's host, created while mounted and disposed with it. */
export function ExperimentsRoute({ product }: { readonly product: OpenedProduct }, scope: Scope): HTMLElement {
  const services = createExperimentsServices(product);
  scope.onCleanup(() => services.dispose());
  return ExperimentsPage({ services }, scope);
}
