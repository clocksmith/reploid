import type { ReactNode } from '@reploid/poolday-dom';
import { Workspace } from '@reploid/poolday-ui';
import type { PageRoute } from '../features/shell/domain/routes';
import type { OpenedProduct } from '../features/shell/infrastructure/productHost';
import { hrefFor } from '../features/shell/infrastructure/workspaceLocation';
import { WorkspaceNavigation, useCompactWorkspace } from './WorkspaceNavigation';
import type { AppServices } from './services';

/**
 * A specialist page inside the same 3-destination frame (Chat, Computers, Settings).
 */
export function RouteFrame({ route, children }: { readonly route: PageRoute; readonly product: OpenedProduct; readonly services: AppServices; readonly children: ReactNode }) {
  const phone = useCompactWorkspace();
  const hrefOf = (view: 'chat' | 'threads' | 'computers' | 'settings') => hrefFor({ view, threads: false });
  return (
    <Workspace
      scroll
      data={{ 'data-route-page': route }}
      bar={<WorkspaceNavigation phone={phone} hrefOf={hrefOf} press={(view) => window.location.assign(hrefOf(view))} />}
    >
      {children}
    </Workspace>
  );
}
