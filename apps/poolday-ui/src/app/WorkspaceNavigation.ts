import { navigationAppsMenu } from './NavigationApps';
import {
  createSlot,
  setAttr,
  setChildren,
  type Scope,
} from '@reploid/poolday-dom';
import {
  BarButton,
  Button,
  createIconButton,
  createWorkspaceBar,
  Wordmark,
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

/** Creates an updatable WorkspaceNavigation handle preserving the `<nav>` element and destination links. */
export function createWorkspaceNavigation(
  scope: Scope | undefined,
  initialProps: WorkspaceNavigationProps,
  host: object = {},
): ControlHandle<HTMLElement, WorkspaceNavigationProps> {
  let current = initialProps;
  let chatLink: HTMLAnchorElement | null = null;
  let computersLink: HTMLAnchorElement | null = null;
  let settingsLink: HTMLAnchorElement | null = null;
  let builtPhone: boolean | null = null;

  const brand = Wordmark({ size: 'sm' });
  const apps = navigationAppsMenu(scope, host);
  const toBarProps = (props: WorkspaceNavigationProps) => ({
    label: t.destinations,
    compactLabel: props.phone ? t.menu : undefined,
    data: props.current ? { 'data-thread-sidebar': true, 'data-chat-rail-toolbar': true } : { 'data-app-bar': true },
    brand,
    lead: [chatLink!, computersLink!],
    children: [apps, settingsLink!],
  });

  const buildLinks = (props: WorkspaceNavigationProps) => {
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
  };

  buildLinks(initialProps);
  const bar = createWorkspaceBar(scope, toBarProps(initialProps));

  return {
    element: bar.element,
    update(next) {
      const hadCurrent = Boolean(current.current);
      const hasCurrent = Boolean(next.current);
      current = next;
      if (next.phone !== builtPhone || hadCurrent !== hasCurrent) {
        buildLinks(next);
        bar.update(toBarProps(next));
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
  return createWorkspaceNavigation(scope, props).element;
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
  const brand = Wordmark({ size: 'sm' });
  const docsLink = Button({
    variant: 'quiet',
    icon: 'docs',
    label: t.docs,
    href: '/docs',
    data: { 'data-open-docs': true },
  });

  const nav = WorkspaceHeader({
    label: t.destinations,
    covered: initialProps.open,
    data: { 'data-thread-sidebar': true, 'data-chat-rail-toolbar': true },
    start: [menuButton.element, backSlot, brand],
    end: docsLink,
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

/** Creates updatable drawer destination links preserving anchor nodes in the drawer footer. */
export function createDrawerDestinations(initialProps: DrawerDestinationsProps, scope?: Scope, host: object = {}): {
  readonly elements: readonly HTMLElement[];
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
  const modelsLink = BarButton({
    icon: 'model',
    label: t.models,
    href: '/models',
    onPress: () => window.location.assign('/models'),
    data: { 'data-open-models': true },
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
    elements: [computersLink, modelsLink, navigationAppsMenu(scope, host), settingsLink],
    update(next) {
      current = next;
      updateDestinationAnchor(computersLink, 'computers', next.current, next.hrefOf);
      updateDestinationAnchor(settingsLink, 'settings', next.current, next.hrefOf);
    },
  };
}
