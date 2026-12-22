import type { DomChild, Scope } from '@reploid/poolday-dom';
import { createWorkspace } from '@reploid/poolday-ui';
import type { Destination } from '../features/shell/domain/navigation';
import type { PageRoute } from '../features/shell/domain/routes';
import { hrefFor } from '../features/shell/infrastructure/workspaceLocation';
import { createWorkspaceNavigation, subscribeCompactWorkspace } from './WorkspaceNavigation';

export type RouteFrameProps = {
  readonly route: PageRoute;
  readonly children: DomChild;
};

/** A specialist page inside the same frame and destinations as the workspace. */
export function RouteFrame({ route, children }: RouteFrameProps, scope: Scope): HTMLDivElement {
  const hrefOf = (view: Destination) => hrefFor({ view, threads: false });
  const nav = createWorkspaceNavigation(scope, { hrefOf, press: (view) => window.location.assign(hrefOf(view)) });
  const props = (phone: boolean) => ({ scroll: true, data: { 'data-route-page': route }, ...nav.parts(phone), children });
  const workspace = createWorkspace(scope, props(subscribeCompactWorkspace(scope, (phone) => workspace.update(props(phone)))));
  return workspace.element;
}
