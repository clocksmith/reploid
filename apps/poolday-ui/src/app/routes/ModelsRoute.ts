import type { Scope } from '@reploid/poolday-dom';
import type { OpenedProduct } from '../../features/shell/infrastructure/productHost';
import { modelSlugForPath } from '../../features/shell/domain/routes';
import { createModelsServices } from '../../features/models/infrastructure/hostModels';
import { ModelsPage } from '../../features/models/presentation/ModelsPage';

/** /models and /models/:id: permanent model directory and per-checkpoint discovery pages. */
export function ModelsRoute({ product }: { readonly product: OpenedProduct }, scope: Scope): HTMLElement {
  const services = createModelsServices(product, { readSlug: modelSlugForPath });
  scope.onCleanup(() => services.dispose());
  return ModelsPage({ services }, scope);
}
