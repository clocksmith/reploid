import {
  createSlot,
  fragment,
  setAttr,
  setChildren,
  type Scope,
} from '@reploid/poolday-dom';
import {
  BarButton,
  createIconButton,
  WorkspaceBar,
  WorkspaceHeader,
  type ControlHandle,
} from '@reploid/poolday-ui';
import type { WorkspaceView } from '../features/shell/domain/navigation';
import { compactWorkspace, subscribeViewport } from '../features/shell/infrastructure/workspaceLocation';
import { strings } from '../l10n/strings';

const t = strings.workspace;

/** Subscribes to compact (phone) workspace viewport transitions on `scope` and returns the initial state. */
export function subscribeCompactWorkspace(
  scope: Scope,
  onChange: (compact: boolean) => void,
): boolean {
  let current = compactWorkspace();
  scope.subscribe(subscribeViewport, () => {
    const next = compactWorkspace();
    if (next !== current) {
      current = next;
      onChange(next);
    }
  });
  return current;
}

type Destination = Exclude<WorkspaceView, 'conversation'>;
type Page = 'chat' | 'computers' | 'settings';
type Links = {
  readonly hrefOf: (view: Destination) => string;
  readonly press: (view: Destination) => void;
};

export type WorkspaceNavigationProps = Links & {
  readonly phone: boolean;
  readonly current?: Page;
};

export type PhoneHeaderProps = {
  readonly current: Page;
  readonly open: boolean;
  readonly onMenu: () => void;
  readonly onChat: () => void;
};

export type DrawerDestinationsProps = Links & {
  readonly current: Page;
};

function updateDestinationAnchor(
  anchor: HTMLAnchorElement,
  view: Destination,
  current: Page | undefined,
  hrefOf: (view: Destination) => string,
): void {
  setAttr(anchor, 'href', hrefOf(view));
  setAttr(anchor, 'aria-current', view === current ? 'page' : undefined);
}

/** Creates an updatable WorkspaceNavigation handle preserving desktop destination links across page changes. */
export function createWorkspaceNavigation(
  scope: Scope | undefined,
  initialProps: WorkspaceNavigationProps,
): ControlHandle<HTMLElement, WorkspaceNavigationProps> {
  let current = initialProps;
  let barScope: Scope | null = null;
  let chatLink: HTMLAnchorElement | null = null;
  let computersLink: HTMLAnchorElement | null = null;
  let settingsLink: HTMLAnchorElement | null = null;
  let builtPhone: boolean | null = null;
  const slot = createSlot();

  const buildBar = (props: WorkspaceNavigationProps) => {
    barScope?.dispose();
    barScope = scope && !scope.disposed ? scope.child() : null;
    builtPhone = props.phone;
    chatLink = BarButton({
      icon: 'chat',
      label: t.chat,
      href: props.hrefOf('chat'),
      onPress: () => current.press('chat'),
      current: props.current === 'chat',
      data: { 'data-workspace-view': 'chat', 'data-pool-route-link': props.current ? undefined : '/' },
    });
    computersLink = BarButton({
      icon: 'peers',
      label: t.computers,
      href: props.hrefOf('computers'),
      onPress: () => current.press('computers'),
      current: props.current === 'computers',
      data: {
        'data-workspace-view': 'computers',
        'data-inspector-section': props.current ? 'participants' : undefined,
        'data-open-network': props.current ? undefined : true,
      },
    });
    settingsLink = BarButton({
      icon: 'settings',
      label: t.settings,
      href: props.hrefOf('settings'),
      onPress: () => current.press('settings'),
      current: props.current === 'settings',
      data: { 'data-workspace-view': 'settings', 'data-inspector-section': 'settings' },
    });
    const bar = WorkspaceBar(
      {
        label: t.destinations,
        compactLabel: props.phone ? t.menu : undefined,
        data: props.current ? { 'data-thread-sidebar': true, 'data-chat-rail-toolbar': true } : { 'data-app-bar': true },
        lead: [chatLink, computersLink],
        children: settingsLink,
      },
      barScope ?? undefined,
    );
    setChildren(slot, bar);
  };

  buildBar(initialProps);

  return {
    element: slot,
    update(next) {
      const hadCurrent = Boolean(current.current);
      const hasCurrent = Boolean(next.current);
      current = next;
      if (next.phone !== builtPhone || hadCurrent !== hasCurrent) {
        buildBar(next);
        return;
      }
      if (chatLink) updateDestinationAnchor(chatLink, 'chat', next.current, next.hrefOf);
      if (computersLink) updateDestinationAnchor(computersLink, 'computers', next.current, next.hrefOf);
      if (settingsLink) updateDestinationAnchor(settingsLink, 'settings', next.current, next.hrefOf);
    },
  };
}

/** The desktop header, and the menu of a specialist page on phones. Every page shares these destination links. */
export function WorkspaceNavigation(props: WorkspaceNavigationProps, scope?: Scope): HTMLElement {
  const handle = createWorkspaceNavigation(scope, props);
  const child = handle.element.firstElementChild;
  return child instanceof HTMLElement ? child : handle.element;
}

/** Creates an updatable PhoneHeader handle preserving the menu button element for drawer focus restoration. */
export function createPhoneHeader(
  initialProps: PhoneHeaderProps,
): ControlHandle<HTMLElement, PhoneHeaderProps> {
  let current = initialProps;
  const menuButton = createIconButton({
    label: t.menu,
    icon: 'menu',
    variant: 'secondary',
    expanded: initialProps.open,
    controls: 'workspace-threads',
    onPress: () => current.onMenu(),
    data: { 'data-workspace-menu': true, 'data-workspace-view': 'threads', 'data-toggle-thread-rail': true },
  });
  const backButton = createIconButton({
    label: t.chat,
    icon: 'back',
    onPress: () => current.onChat(),
    data: { 'data-workspace-view': 'chat' },
  });
  const backSlot = createSlot();
  setChildren(backSlot, initialProps.current !== 'chat' ? backButton.element : null);

  const nav = WorkspaceHeader({
    label: t.destinations,
    covered: initialProps.open,
    data: { 'data-thread-sidebar': true, 'data-chat-rail-toolbar': true },
    start: [menuButton.element, backSlot],
  });

  return {
    element: nav,
    update(next) {
      current = next;
      menuButton.update({
        label: t.menu,
        icon: 'menu',
        variant: 'secondary',
        expanded: next.open,
        controls: 'workspace-threads',
        onPress: () => current.onMenu(),
        data: { 'data-workspace-menu': true, 'data-workspace-view': 'threads', 'data-toggle-thread-rail': true },
      });
      setChildren(backSlot, next.current !== 'chat' ? backButton.element : null);
      nav.inert = next.open;
      setAttr(nav, 'inert', next.open ? '' : undefined);
    },
  };
}

/** The phone's workspace header: one menu that opens navigation and a way back to the conversation. */
export function PhoneHeader(props: PhoneHeaderProps): HTMLElement {
  return createPhoneHeader(props).element;
}

/** Creates updatable drawer destination links preserving anchor nodes in the drawer footer. */
export function createDrawerDestinations(initialProps: DrawerDestinationsProps): {
  readonly elements: readonly HTMLAnchorElement[];
  update(next: DrawerDestinationsProps): void;
} {
  let current = initialProps;
  const computersLink = BarButton({
    icon: 'peers',
    label: t.computers,
    href: initialProps.hrefOf('computers'),
    onPress: () => current.press('computers'),
    current: initialProps.current === 'computers',
    data: { 'data-workspace-view': 'computers', 'data-inspector-section': 'participants' },
  });
  const settingsLink = BarButton({
    icon: 'settings',
    label: t.settings,
    href: initialProps.hrefOf('settings'),
    onPress: () => current.press('settings'),
    current: initialProps.current === 'settings',
    data: { 'data-workspace-view': 'settings', 'data-inspector-section': 'settings' },
  });

  return {
    elements: [computersLink, settingsLink],
    update(next) {
      current = next;
      updateDestinationAnchor(computersLink, 'computers', next.current, next.hrefOf);
      updateDestinationAnchor(settingsLink, 'settings', next.current, next.hrefOf);
    },
  };
}

/** The other pages, at the end of the phone's drawer. */
export function DrawerDestinations(props: DrawerDestinationsProps): DocumentFragment {
  const { elements } = createDrawerDestinations(props);
  return fragment(...elements);
}
