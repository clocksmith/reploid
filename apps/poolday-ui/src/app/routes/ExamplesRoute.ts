import type { Scope } from '@reploid/poolday-dom';
import { createExamplesServices } from '../../features/examples/infrastructure/hostExamples';
import { ExamplesPage } from '../../features/examples/presentation/ExamplesPage';
import type { OpenedProduct } from '../../features/shell/infrastructure/productHost';

/** /examples: its page over this page's host, created while mounted and disposed with it. */
export function ExamplesRoute({ product }: { readonly product: OpenedProduct }, scope: Scope): HTMLElement {
  const services = createExamplesServices(product);
  scope.onCleanup(() => services.dispose());
  return ExamplesPage({ services }, scope);
}
