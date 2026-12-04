import { keyedList, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  createMenu,
  createSingleChoice,
  createThreadItem,
  EmptyState,
  ListItem,
  Row,
  Stack,
  type ControlHandle,
} from '@reploid/poolday-ui';
import type { ConversationPort, ThreadRowView } from '../domain/conversation';
import { conversation as t } from '../../../l10n/conversation';

export type ThreadsPanelProps = {
  readonly port: ConversationPort;
  readonly onSelected?: () => void;
  readonly onDone?: () => void;
  readonly historyLast?: boolean;
  readonly phoneNavigation?: boolean;
};

function buildThreadMenuProps(
  thread: ThreadRowView,
  archived: boolean,
  getPort: () => ConversationPort,
) {
  return {
    label: t.threads.actions(thread.title),
    items: [
      {
        label: t.threads.rename,
        onPress: () => getPort().openRename(thread.id),
        data: { 'data-rename-thread': true, 'data-thread-id': thread.id },
      },
      {
        label: archived ? t.threads.restore : t.threads.archive,
        onPress: () => getPort().archiveThread(thread.id),
        data: { 'data-archive-thread': true, 'data-thread-id': thread.id },
      },
    ],
  };
}

const timestampTitleCache = new Map<number, string>();

function formatTimestampTitle(timestamp: number): string {
  const cached = timestampTitleCache.get(timestamp);
  if (cached !== undefined) return cached;
  const formatted = new Date(timestamp).toLocaleString();
  if (timestampTitleCache.size >= 256) {
    const oldest = timestampTitleCache.keys().next().value;
    if (oldest !== undefined) timestampTitleCache.delete(oldest);
  }
  timestampTitleCache.set(timestamp, formatted);
  return formatted;
}

function buildThreadItemProps(
  thread: ThreadRowView,
  menuEl: HTMLElement,
  getPort: () => ConversationPort,
  onSelect: () => void,
) {
  return {
    title: thread.title,
    digest: thread.summary,
    monogram: thread.monogram,
    time: thread.time,
    timestamp:
      thread.timestamp === null
        ? null
        : {
            iso: new Date(thread.timestamp).toISOString(),
            title: t.threads.lastActivity(formatTimestampTitle(thread.timestamp)),
          },
    mark: thread.working ? ('working' as const) : thread.unread ? ('unread' as const) : thread.attention ? ('attention' as const) : null,
    activity: thread.working ? ('executing' as const) : ('idle' as const),
    current: thread.current,
    label: `${thread.title}: ${thread.summary}${thread.context ? t.threads.context(thread.context.text) : ''}`,
    onPress: () => {
      getPort().selectThread(thread.id);
      onSelect();
    },
    menu: menuEl,
    data: { 'data-thread-item-id': thread.id },
  };
}

function createThreadRowsList(
  scope: Scope | undefined,
  container: Element,
  getPort: () => ConversationPort,
  getArchived: () => boolean,
  onSelect: () => void,
) {
  const list = keyedList<ThreadRowView>(
    container,
    (thread) => thread.id,
    (thread) => {
      const rowScope = scope?.child();
      const menu = createMenu(rowScope, buildThreadMenuProps(thread, getArchived(), getPort));
      const item = createThreadItem(buildThreadItemProps(thread, menu.element, getPort, onSelect));
      return {
        element: item.element,
        update(nextThread) {
          menu.update(buildThreadMenuProps(nextThread, getArchived(), getPort));
          item.update(buildThreadItemProps(nextThread, menu.element, getPort, onSelect));
        },
        dispose: () => rowScope?.dispose(),
      };
    },
  );
  scope?.onCleanup(() => list.dispose());
  return list;
}

type ThreadsHandles = {
  readonly root: HTMLDivElement;
  readonly threadList: HTMLDivElement;
  readonly historyChoice: ReturnType<typeof createSingleChoice<'active' | 'archived'>>;
  readonly rowsList: ReturnType<typeof createThreadRowsList>;
  topActionEl: HTMLElement | null;
  prevPhoneNav: boolean | undefined;
  emptyEl: HTMLElement | null;
  prevEmptyTitle: string | null;
};

function renderThreadsPanel(
  h: ThreadsHandles,
  props: ThreadsPanelProps,
  newThread: () => void,
  setArchived: (archived: boolean) => void,
): void {
  const { threads } = props.port.getSnapshot();
  setArchived(threads.archived);
  const phoneNav = Boolean(props.phoneNavigation);
  if (h.prevPhoneNav !== phoneNav || !h.topActionEl) {
    h.prevPhoneNav = phoneNav;
    h.topActionEl = phoneNav
      ? ListItem({ icon: 'compose', title: t.threads.newChat, onPress: newThread, data: { 'data-new-thread': true } })
      : Row({
          children: Button({
            variant: 'quiet',
            icon: 'plus',
            label: t.threads.newThread,
            onPress: newThread,
            data: { 'data-new-thread': true },
          }),
        });
  }
  h.historyChoice.update({
    layout: 'segmented',
    label: t.threads.history,
    value: threads.archived ? 'archived' : 'active',
    onChange: (view) => props.port.showArchived(view === 'archived'),
    options: [
      { value: 'active', title: t.threads.active, data: { 'data-show-active': true } },
      { value: 'archived', title: t.threads.archived, data: { 'data-show-archived': true } },
    ],
  });
  if (threads.items.length === 0) {
    if (h.prevEmptyTitle !== threads.empty || !h.emptyEl) {
      h.prevEmptyTitle = threads.empty;
      h.emptyEl = EmptyState({ title: threads.empty, data: { 'data-thread-empty': true } });
    }
  } else {
    h.prevEmptyTitle = null;
    h.emptyEl = null;
  }
  h.rowsList.update(threads.items);
  setChildren(
    h.root,
    h.topActionEl,
    props.historyLast ? null : h.historyChoice.element,
    h.emptyEl,
    h.threadList,
    props.historyLast ? h.historyChoice.element : null,
  );
}

/**
 * Creates an updatable ThreadsPanel handle subscribed to `props.port` on `scope`, preserving thread rows and menus.
 */
export function createThreadsPanel(
  scope: Scope | undefined,
  initialProps: ThreadsPanelProps,
): ControlHandle<HTMLDivElement, ThreadsPanelProps> {
  let current = initialProps;
  let unsub: (() => void) | null = null;
  let archivedFlag = initialProps.port.getSnapshot().threads.archived;

  const finish = () => {
    current.onSelected?.();
    current.onDone?.();
  };
  const newThread = () => {
    current.port.newThread();
    finish();
  };

  const threadList = Stack({ gap: 'sm', data: { 'data-thread-list': true } });
  const root = Stack({ gap: 'md', data: { 'data-thread-panel': true } });
  const h: ThreadsHandles = {
    root,
    threadList,
    historyChoice: createSingleChoice<'active' | 'archived'>({
      layout: 'segmented',
      label: t.threads.history,
      value: archivedFlag ? 'archived' : 'active',
      onChange: (view) => current.port.showArchived(view === 'archived'),
      options: [
        { value: 'active', title: t.threads.active, data: { 'data-show-active': true } },
        { value: 'archived', title: t.threads.archived, data: { 'data-show-archived': true } },
      ],
    }),
    rowsList: createThreadRowsList(scope, threadList, () => current.port, () => archivedFlag, finish),
    topActionEl: null,
    prevPhoneNav: undefined,
    emptyEl: null,
    prevEmptyTitle: null,
  };
  let lastThreadsRef: ReturnType<ConversationPort['getSnapshot']>['threads'] | null = null;
  let lastPhoneNav: boolean | undefined;
  let lastHistoryLast: boolean | undefined;

  const render = () => {
    const { threads } = current.port.getSnapshot();
    const phoneNav = Boolean(current.phoneNavigation);
    const historyLast = Boolean(current.historyLast);
    if (threads === lastThreadsRef && phoneNav === lastPhoneNav && historyLast === lastHistoryLast) return;
    lastThreadsRef = threads;
    lastPhoneNav = phoneNav;
    lastHistoryLast = historyLast;
    renderThreadsPanel(h, current, newThread, (archived) => {
      archivedFlag = archived;
    });
  };
  const bindPort = (port: ConversationPort) => {
    unsub?.();
    unsub = scope && !scope.disposed ? scope.subscribe(port.subscribe, render) : null;
  };

  bindPort(initialProps.port);
  render();

  return {
    element: root,
    update(next) {
      const portChanged = next.port !== current.port;
      current = next;
      if (portChanged) bindPort(next.port);
      render();
    },
  };
}

/**
 * The Threads drawer: New thread, active or archived history, one row per conversation with its state and its
 * Rename and Archive actions. Selecting a thread never cancels work in another.
 */
export function ThreadsPanel(props: ThreadsPanelProps, scope?: Scope): HTMLDivElement {
  return createThreadsPanel(scope, props).element;
}
