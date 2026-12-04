import type { DomChild, Scope } from '@reploid/poolday-dom';
import type { PageRoute } from '../features/shell/domain/routes';
import type { OpenedProduct } from '../features/shell/infrastructure/productHost';
import { RouteFrame } from './RouteFrame';
import { AskRoute } from './routes/AskRoute';
import { ComputeRoute } from './routes/ComputeRoute';
import { ExamplesRoute } from './routes/ExamplesRoute';
import { ExperimentsRoute } from './routes/ExperimentsRoute';
import { ImproveRoute } from './routes/ImproveRoute';
import { RecordsRoute } from './routes/RecordsRoute';
import { RoomRoute } from './routes/RoomRoute';
import type { AppServices } from './services';

/**
 * The page for one specialist route, inside the workspace frame. Every PageRoute has an explicit
 * entry so TypeScript catches any route added without a page.
 */
export function RoutePage(
  { route, product, services }: { readonly route: PageRoute; readonly product: OpenedProduct; readonly services: AppServices },
  scope: Scope,
): HTMLDivElement {
  const pages: Record<PageRoute, () => DomChild> = {
    improve: () => ImproveRoute({ product }, scope),
    experiments: () => ExperimentsRoute({ product }, scope),
    examples: () => ExamplesRoute({ product }, scope),
    records: () => RecordsRoute(scope),
    'room-1': () => RoomRoute(scope),
    ask: () => AskRoute(scope),
    compute: () => ComputeRoute(scope),
  };
  return RouteFrame({ route, product, services, children: pages[route]() }, scope);
}
