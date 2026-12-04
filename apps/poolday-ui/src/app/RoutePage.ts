import { createSlot, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import { Text } from '@reploid/poolday-ui';
import type { PageRoute } from '../features/shell/domain/routes';
import type { OpenedProduct } from '../features/shell/infrastructure/productHost';
import { RouteFrame } from './RouteFrame';
import type { AppServices } from './services';

const ROUTE_LOADERS: Record<PageRoute, (product: OpenedProduct, scope: Scope) => Promise<DomChild>> = {
  improve: (product, scope) => import('./routes/ImproveRoute').then(({ ImproveRoute }) => ImproveRoute({ product }, scope)),
  experiments: (product, scope) =>
    import('./routes/ExperimentsRoute').then(({ ExperimentsRoute }) => ExperimentsRoute({ product }, scope)),
  examples: (product, scope) => import('./routes/ExamplesRoute').then(({ ExamplesRoute }) => ExamplesRoute({ product }, scope)),
  records: (_product, scope) => import('./routes/RecordsRoute').then(({ RecordsRoute }) => RecordsRoute(scope)),
  'room-1': (_product, scope) => import('./routes/RoomRoute').then(({ RoomRoute }) => RoomRoute(scope)),
  ask: (_product, scope) => import('./routes/AskRoute').then(({ AskRoute }) => AskRoute(scope)),
  compute: (_product, scope) => import('./routes/ComputeRoute').then(({ ComputeRoute }) => ComputeRoute(scope)),
};

/**
 * The page for one specialist route, inside the workspace frame. Every PageRoute has an explicit
 * entry so TypeScript catches any route added without a page, loaded lazily so Chat stays lean.
 */
export function RoutePage(
  { route, product, services }: { readonly route: PageRoute; readonly product: OpenedProduct; readonly services: AppServices },
  scope: Scope,
): HTMLDivElement {
  const slot = createSlot();
  void ROUTE_LOADERS[route](product, scope).then(
    (node) => {
      if (!scope.disposed) setChildren(slot, node);
    },
    (error) => {
      if (!scope.disposed) {
        setChildren(
          slot,
          Text({ variant: 'small', muted: true, children: error instanceof Error ? error.message : String(error) }),
        );
      }
    },
  );
  return RouteFrame({ route, product, services, children: slot }, scope);
}
