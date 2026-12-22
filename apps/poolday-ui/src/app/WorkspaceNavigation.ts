import { setAttr, type Scope } from '@reploid/poolday-dom';
import {
  BarButton,
  createIconButton,
  createTabBarLink,
  createWorkspaceBar,
  TabBar,
  Wordmark,
  WorkspaceHeader,
  type IconName,
} from '@reploid/poolday-ui';
import { DESTINATIONS, type Destination } from '../features/shell/domain/navigation';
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

const ICONS: Readonly<Record<Destination, IconName>> = { computers: 'peers', jobs: 'activity', chat: 'chat', settings: 'settings' };
const LABELS: Readonly<Record<Destination, string>> = { computers: t.mesh, jobs: t.jobs, chat: t.chat, settings: t.settings };

export type WorkspaceNavigationProps = {
  readonly hrefOf: (view: Destination) => string;
  readonly press: (view: Destination) => void;
  /** The page that shows; none on a specialist page, which belongs to no destination. */
  readonly current?: Destination;
  /** Something is running: Jobs carries a mark. */
  readonly working?: boolean;
  /** Chat's Threads drawer, opened from the phone's header while Chat shows. */
  readonly threads?: { readonly open: boolean; readonly onPress: () => void };
};

const SECTIONS: Partial<Record<Destination, string>> = { computers: 'participants', settings: 'settings' };
const linkData = (view: Destination) => ({ 'data-workspace-view': view, 'data-inspector-section': SECTIONS[view] });

/** The desktop header: the wordmark, then Mesh, Jobs and Chat, with Settings at the far end. */
function createDesktopBar(scope: Scope, getProps: () => WorkspaceNavigationProps) {
  const links = new Map(DESTINATIONS.map((view) => [view, BarButton({
    icon: ICONS[view],
    label: LABELS[view],
    href: getProps().hrefOf(view),
    onPress: () => getProps().press(view),
    data: linkData(view),
  })]));
  const bar = createWorkspaceBar(scope, {
    label: t.destinations,
    data: { 'data-chat-rail-toolbar': true },
    brand: Wordmark({ size: 'sm' }),
    lead: DESTINATIONS.filter((view) => view !== 'settings').map((view) => links.get(view)),
    children: links.get('settings'),
  });
  return {
    element: bar.element,
    sync() {
      const { hrefOf, current } = getProps();
      for (const [view, link] of links) {
        setAttr(link, 'href', hrefOf(view));
        setAttr(link, 'aria-current', view === current ? 'page' : undefined);
      }
    },
  };
}

/** The phone's header: the wordmark and, in Chat, the way to its other threads. */
function createPhoneHeader(getProps: () => WorkspaceNavigationProps) {
  const threadsProps = () => ({
    label: t.threads,
    icon: 'threads' as const,
    expanded: Boolean(getProps().threads?.open),
    controls: 'workspace-threads',
    onPress: () => getProps().threads?.onPress(),
    data: { 'data-workspace-view': 'threads', 'data-toggle-thread-rail': true },
  });
  const threads = createIconButton(threadsProps());
  return {
    element: WorkspaceHeader({ label: t.header, data: { 'data-chat-rail-toolbar': true }, start: Wordmark({ size: 'sm' }), end: threads.element }),
    sync() {
      const { threads: drawer, current } = getProps();
      threads.element.hidden = !drawer || current !== 'chat';
      threads.update(threadsProps());
    },
  };
}

/** The phone's four destinations along the bottom edge. */
function createPhoneTabs(getProps: () => WorkspaceNavigationProps) {
  const propsOf = (view: Destination) => {
    const { hrefOf, current, working } = getProps();
    return {
      icon: ICONS[view],
      label: LABELS[view],
      href: hrefOf(view),
      onPress: () => getProps().press(view),
      current: view === current,
      mark: view === 'jobs' && working ? t.working : null,
      data: linkData(view),
    };
  };
  const tabs = DESTINATIONS.map((view) => ({ view, tab: createTabBarLink(propsOf(view)) }));
  return {
    element: TabBar({ label: t.destinations, data: { 'data-workspace-tabs': true }, children: tabs.map(({ tab }) => tab.element) }),
    sync() {
      for (const { view, tab } of tabs) tab.update(propsOf(view));
    },
  };
}

export type WorkspaceNavigation = {
  /** The frame's top row and, on phones, its bottom row. */
  readonly parts: (phone: boolean) => { readonly bar: HTMLElement; readonly tabs: HTMLElement | undefined };
  readonly update: (next: WorkspaceNavigationProps) => void;
};

/** One set of destinations for every page: a header on desktop, a bottom bar on phones. */
export function createWorkspaceNavigation(scope: Scope, initialProps: WorkspaceNavigationProps): WorkspaceNavigation {
  let props = initialProps;
  const getProps = () => props;
  const desktop = createDesktopBar(scope, getProps);
  const header = createPhoneHeader(getProps);
  const tabs = createPhoneTabs(getProps);
  const sync = () => {
    desktop.sync();
    header.sync();
    tabs.sync();
  };
  sync();
  return {
    parts: (phone) => (phone ? { bar: header.element, tabs: tabs.element } : { bar: desktop.element, tabs: undefined }),
    update(next) {
      props = next;
      sync();
    },
  };
}
