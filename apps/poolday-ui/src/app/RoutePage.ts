import { createSlot, type Scope } from '@reploid/poolday-dom';
import { errorMessage, Text } from '@reploid/poolday-ui';
import type { PageRoute } from '../features/shell/domain/routes';
import type { OpenedProduct } from '../features/shell/infrastructure/productHost';
import { RouteFrame } from './RouteFrame';
import type { AppServices } from './services';

const ROUTE_LOADERS: Record<PageRoute, (product: OpenedProduct, scope: Scope) => Promise<HTMLElement>> = {
  models: (product, scope) => import('./routes/ModelsRoute').then(({ ModelsRoute }) => ModelsRoute({ product }, scope)),
  improve: (product, scope) => import('./routes/ImproveRoute').then(({ ImproveRoute }) => ImproveRoute({ product }, scope)),
  experiments: (product, scope) =>
    import('./routes/ExperimentsRoute').then(({ ExperimentsRoute }) => ExperimentsRoute({ product }, scope)),
  examples: (product, scope) => import('./routes/ExamplesRoute').then(({ ExamplesRoute }) => ExamplesRoute({ product }, scope)),
  records: (_product, scope) => import('./routes/RecordsRoute').then(({ RecordsRoute }) => RecordsRoute(scope)),
  ask: (_product, scope) => import('./routes/AskRoute').then(({ AskRoute }) => AskRoute(scope)),
  operator: (product, scope) => import('./routes/OperatorRoute').then(({ OperatorRoute }) => OperatorRoute({ product }, scope)),
  compute: (product, scope) => import('./routes/ComputeRoute').then(({ ComputeRoute }) => ComputeRoute(product.host, scope)),
};

/**
 * The page for one specialist route, inside the workspace frame. Every PageRoute has an explicit
 * entry so TypeScript catches any route added without a page, loaded lazily so Chat stays lean.
 */
export function RoutePage(
  { route, product, services }: { readonly route: PageRoute; readonly product: OpenedProduct; readonly services: AppServices },
  scope: Scope,
): HTMLDivElement {
  const placeholder = createSlot();
  void ROUTE_LOADERS[route](product, scope).then(
    (node) => {
      if (!scope.disposed) placeholder.replaceWith(node);
    },
    (error) => {
      if (!scope.disposed) {
        placeholder.replaceWith(
          Text({ variant: 'small', muted: true, children: errorMessage(error) }),
        );
      }
    },
  );
  return RouteFrame({ route, product, services, children: placeholder }, scope);
}
