import type { DomChild, Scope } from '@reploid/poolday-dom';
import { Workspace } from '@reploid/poolday-ui';
import type { PageRoute } from '../features/shell/domain/routes';
import type { OpenedProduct } from '../features/shell/infrastructure/productHost';
import { hrefFor } from '../features/shell/infrastructure/workspaceLocation';
import { createWorkspaceNavigation, subscribeCompactWorkspace } from './WorkspaceNavigation';
import type { AppServices } from './services';

export type RouteFrameProps = {
  readonly route: PageRoute;
  readonly product: OpenedProduct;
  readonly services: AppServices;
  readonly children: DomChild;
};

/**
 * A specialist page inside the same 3-destination frame (Chat, Computers, Settings).
 */
export function RouteFrame({ route, product, children }: RouteFrameProps, scope: Scope): HTMLDivElement {
  const hrefOf = (view: 'chat' | 'threads' | 'computers' | 'settings') => hrefFor({ view, threads: false });
  const press = (view: 'chat' | 'threads' | 'computers' | 'settings') => window.location.assign(hrefOf(view));
  const initialPhone = subscribeCompactWorkspace(scope, (nextPhone) => {
    nav.update({ phone: nextPhone, hrefOf, press });
  });
  const nav = createWorkspaceNavigation(scope, { phone: initialPhone, hrefOf, press }, product.host);

  return Workspace(
    {
      scroll: true,
      data: { 'data-route-page': route },
      bar: nav.element,
      children,
    },
    scope,
  );
}
