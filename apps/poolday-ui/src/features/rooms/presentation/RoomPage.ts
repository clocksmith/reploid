import { createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import { Page, Stack, Text } from '@reploid/poolday-ui';
import type { RoomServices } from '../domain/rooms';
import { rooms as t } from '../../../l10n/rooms';
import { createResearchRoom } from './sections/ResearchRoom';
import { createResearchWorkspace } from './ResearchWorkspace';
import { createRoomRequest } from './sections/RoomRequest';

type Props = { readonly services: RoomServices };

/** Research Room-1: the request, the active room, any opened review or discovery panel, and the research workspace. */
export function createRoomPage(scope: Scope, props: Props): { readonly element: HTMLElement; update(next: Props): void } {
  let currentServices = props.services;
  const initial = currentServices.getSnapshot();
  const request = createRoomRequest({ view: initial, services: currentServices });
  const room = createResearchRoom({ room: initial.room, view: initial, services: currentServices });
  const contextualSlot = createSlot();
  const workspace = createResearchWorkspace(scope, { view: initial, services: currentServices });
  const workspacePanel = Stack({
    gap: 'md',
    data: { 'data-pool-room-panel': 'research', 'data-pool-room-panel-open': String(initial.panel !== 'overview') },
    children: [Text({ variant: 'heading', as: 'h2', children: t.workspace }), workspace.element],
  });

  const element = Page({
    title: initial.title,
    description: initial.body,
    headingData: { 'data-pool-page-heading': true },
    data: { 'data-route-page-content': 'room-1' },
    children: [request.element, room.element, contextualSlot, workspacePanel],
  });

  const sync = (): void => {
    const view = currentServices.getSnapshot();
    request.update({ view, services: currentServices });
    room.update({ room: view.room, view, services: currentServices });
    setChildren(
      contextualSlot,
      view.contextual
        ? Stack({
            gap: 'xs',
            data: { 'data-pool-room-contextual-panel': view.panel },
            children: [
              Text({ variant: 'subheading', as: 'h2', children: view.contextual.title }),
              Text({ variant: 'small', children: view.contextual.body }),
            ],
          })
        : null,
    );
    workspacePanel.dataset.poolRoomPanelOpen = String(view.panel !== 'overview');
    workspace.update({ view, services: currentServices });
  };

  let unsub = scope.subscribe(currentServices.subscribe, sync);
  sync();

  return {
    element,
    update(next) {
      if (next.services === currentServices) return;
      unsub();
      currentServices = next.services;
      unsub = scope.subscribe(currentServices.subscribe, sync);
      sync();
    },
  };
}

/** Research Room-1: the request, the active room, any opened review or discovery panel, and the research workspace. */
export function RoomPage(props: Props, scope: Scope): HTMLElement {
  return createRoomPage(scope, props).element;
}
