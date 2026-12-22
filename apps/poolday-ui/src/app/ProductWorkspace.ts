import {
  createSlot,
  fragment,
  setChildren,
  type DomChild,
  type Scope,
} from '@reploid/poolday-dom';
import {
  createButton,
  createDrawer,
  createNotice,
  createSheet,
  createWorkspace,
  createWorkspacePage,
  Page,
  Row,
  Stack,
} from '@reploid/poolday-ui';
import type { ConversationPort, ConversationSnapshot } from '../features/chat/domain/conversation';
import { createConversation } from '../features/chat/infrastructure/conversation';
import { createDownloadDialog } from '../features/chat/presentation/ChatDialogs';
import { createChatWorkspace } from '../features/chat/presentation/ChatWorkspace';
import { openConversation, subscribeConversation } from '../features/chat/presentation/conversationContext';
import { createThreadsPanel } from '../features/chat/presentation/ThreadsPanel';
import type { ComputersServices } from '../features/computers/domain/services';
import { createComputersServices } from '../features/computers/infrastructure/hostComputers';
import { createComputersPanel, PairingLinkDialog, type ComputersFilter, type ComputersTab } from '../features/computers/presentation/ComputersPanel';
import type { DetailsServices } from '../features/details/domain/services';
import { createDetailsServices } from '../features/details/infrastructure/hostDetails';
import { createConversationDetailsPanel } from '../features/details/presentation/ConversationDetailsPanel';
import type { SettingsServices } from '../features/settings/domain/services';
import { createSettingsServices } from '../features/settings/infrastructure/hostSettings';
import { createSettingsPanel } from '../features/settings/presentation/SettingsPanel';
import { createJobsServices } from '../features/jobs/infrastructure/hostJobs';
import type { JobsServices } from '../features/jobs/domain/jobs';
import { createJobsPage } from '../features/jobs/presentation/JobsPage';
import { destinationOf, threadsOpen, type Destination, type WorkspaceLocation } from '../features/shell/domain/navigation';
import type { OpenedProduct } from '../features/shell/infrastructure/productHost';
import { isWide, readLocation } from '../features/shell/infrastructure/workspaceLocation';
import { strings } from '../l10n/strings';
import { HistoryHandoverNotice } from './HandedOver';
import { own, type AppServices } from './services';
import { createPageScope, type PageScope } from './pageScope';
import { createPlace } from './place';
import { createWorkspaceNavigation, subscribeCompactWorkspace, type WorkspaceNavigation } from './WorkspaceNavigation';

const t = strings.workspace;

function createErrorRaisedOn(target: string, initialPage: string, initialError: string) {
  let entry = { page: initialPage, error: initialError };
  return (page: string, error: string): string | null => {
    if (entry.page !== page) entry = { page, error };
    return page === target && error && error !== entry.error ? error : null;
  };
}

function createDetailsManager(scope: Scope, details: DetailsServices, port: ConversationPort) {
  let detailsScope: Scope | null = null;
  let handle: ReturnType<typeof createConversationDetailsPanel> | null = null;

  return {
    sync(
      open: boolean,
      inspected: string | null,
      draftContext: ConversationSnapshot['draftContext'],
    ): HTMLDivElement | null {
      if (!open) {
        if (handle) {
          detailsScope?.dispose();
          detailsScope = null;
          handle = null;
        }
        return null;
      }
      const nextProps = {
        services: details,
        attemptId: inspected,
        draftContext,
        onDraftContext: port.setDraftContext,
      };
      if (!handle) {
        detailsScope = scope.child();
        handle = createConversationDetailsPanel(detailsScope, nextProps);
      } else {
        handle.update(nextProps);
      }
      return handle.element;
    },
  };
}

type PageRenderState = {
  readonly page: Destination;
  readonly isPhone: boolean;
  readonly threads: boolean;
  readonly detailsOpen: boolean;
  readonly detailsNode: HTMLDivElement | null;
  readonly sharingError: string | null;
  readonly computersFilter: ComputersFilter | null;
  readonly computersTab: ComputersTab;
  readonly pairingOpen: boolean;
  readonly conversation: ConversationSnapshot;
};

type PageManagerDeps = {
  readonly scope: Scope;
  readonly product: OpenedProduct;
  readonly services: AppServices;
  readonly port: ConversationPort;
  readonly computers: ComputersServices;
  readonly settings: SettingsServices;
  readonly jobs: JobsServices;
  readonly onOpenThread: (threadId: string) => void;
  readonly onAsk: () => void;
  readonly onPressThreads: () => void;
  readonly onOpenComputers: (filter?: ComputersFilter) => void;
  readonly onTabChange: (tab: ComputersTab) => void;
  readonly onChatModel: (selectionId: string) => void;
  readonly onPairDesktop: () => void;
  readonly onAskPaired: () => void;
  readonly onOpenDetails: (attemptId?: string) => void;
  readonly onCloseEnd: () => void;
  readonly onClearFilter: () => void;
};

function createChatHeaderRow(threadsButton: ReturnType<typeof createButton>) {
  return Row({
    justify: 'between',
    gap: 'sm',
    children: [threadsButton.element],
  });
}

function mountChatPage(pageScope: Scope, deps: PageManagerDeps, state: PageRenderState) {
  const threadsButton = createButton({
    variant: 'quiet',
    icon: 'threads',
    label: t.threads,
    pressed: state.threads,
    onPress: deps.onPressThreads,
    data: { 'data-toggle-thread-rail': true, 'data-workspace-view': 'threads' },
  });
  const desktopHeaderRow = createChatHeaderRow(threadsButton);
  const handoverNotice = HistoryHandoverNotice({ handover: deps.product.handover }, pageScope);
  const chatWorkspace = createChatWorkspace(pageScope, {
    port: deps.port,
    header: state.isPhone ? undefined : desktopHeaderRow,
    handover: handoverNotice,
    onOpenComputers: deps.onOpenComputers,
    onPairDesktop: deps.onPairDesktop,
    onOpenDetails: deps.onOpenDetails,
  });
  const detailsSheet = createSheet(pageScope, {
    title: t.conversation,
    open: state.isPhone && state.detailsOpen,
    onClose: deps.onCloseEnd,
    closeLabel: strings.common.close,
    data: { 'data-inspector-pane': 'conversation', 'data-contextual-inspector': true },
    children: state.isPhone ? state.detailsNode : null,
  });
  const sheetSlot = createSlot();
  setChildren(sheetSlot, state.isPhone ? detailsSheet.element : null);
  let prevPhone = state.isPhone;
  const nodes: readonly DomChild[] = [chatWorkspace.element, sheetSlot];

  return {
    nodes,
    update(next: PageRenderState) {
      threadsButton.update({
        variant: 'quiet',
        icon: 'threads',
        label: t.threads,
        pressed: next.threads,
        onPress: deps.onPressThreads,
        data: { 'data-toggle-thread-rail': true, 'data-workspace-view': 'threads' },
      });
      if (next.isPhone !== prevPhone) {
        prevPhone = next.isPhone;
        chatWorkspace.update({
          port: deps.port,
          header: next.isPhone ? undefined : desktopHeaderRow,
          handover: handoverNotice,
          onOpenComputers: deps.onOpenComputers,
          onPairDesktop: deps.onPairDesktop,
          onOpenDetails: deps.onOpenDetails,
        });
        setChildren(sheetSlot, next.isPhone ? detailsSheet.element : null);
      }
      detailsSheet.update({
        title: t.conversation,
        open: next.isPhone && next.detailsOpen,
        onClose: deps.onCloseEnd,
        closeLabel: strings.common.close,
        data: { 'data-inspector-pane': 'conversation', 'data-contextual-inspector': true },
        children: next.isPhone ? next.detailsNode : null,
      });
    },
  };
}

function mountMeshPage(pageScope: Scope, deps: PageManagerDeps, state: PageRenderState) {
  const sharingNotice = createNotice({
    tone: 'error',
    data: { 'data-start-sharing-error': true },
    children: state.sharingError,
  });
  const panelProps = (page: PageRenderState) => ({
    services: deps.computers,
    notice: sharingNotice.element,
    filter: page.computersFilter,
    tab: page.computersTab,
    pairingOpen: page.pairingOpen,
    shown: page.page === 'computers',
    selectedModel: page.conversation.composer.chip.selectionId,
    onTabChange: deps.onTabChange,
    onChatModel: deps.onChatModel,
    onPairDesktop: deps.onPairDesktop,
    onClearFilter: deps.onClearFilter,
    onStartSharing: deps.port.startSharing,
    onAskPaired: deps.onAskPaired,
  });
  const computersPanel = createComputersPanel(pageScope, panelProps(state));
  // Choosing a model here opens its review here. Chat mounts its own while it is the page.
  const downloadDialog = createDownloadDialog(pageScope, {
    download: state.conversation.download,
    commands: deps.port,
  });
  const element = Stack({
    gap: 'lg',
    data: { 'data-inspector-pane': 'participants', 'data-network-workspace': true },
    children: [computersPanel.element, downloadDialog.element],
  });
  return {
    nodes: element as DomChild,
    update(next: PageRenderState) {
      sharingNotice.update({
        tone: 'error',
        data: { 'data-start-sharing-error': true },
        children: next.sharingError,
      });
      computersPanel.update(panelProps(next));
      downloadDialog.update({ download: next.conversation.download, commands: deps.port });
    },
  };
}

function mountJobsPage(pageScope: Scope, deps: PageManagerDeps) {
  const page = createJobsPage(pageScope, {
    services: deps.jobs,
    onOpenThread: deps.onOpenThread,
    onAsk: deps.onAsk,
    historyHref: '/history',
  });
  return { nodes: page.element as DomChild, update: () => undefined };
}

function mountSettingsPage(pageScope: Scope, deps: PageManagerDeps) {
  const panel = createSettingsPanel(pageScope, { services: deps.settings, appearance: deps.services.appearance });
  return {
    nodes: Page({ title: t.settings, data: { 'data-inspector-pane': 'settings' }, children: panel.element }) as DomChild,
    update: () => undefined,
  };
}

type MountedPage = { readonly nodes: DomChild; readonly update: (state: PageRenderState) => void };
const MOUNTS: Readonly<Record<Destination, (scope: Scope, deps: PageManagerDeps, state: PageRenderState) => MountedPage>> = {
  computers: mountMeshPage,
  jobs: mountJobsPage,
  chat: mountChatPage,
  settings: mountSettingsPage,
};

/**
 * The four pages. Each is built on its first visit and then kept, so switching back is only showing it again. A page
 * that is not showing is told nothing and draws nothing; it catches up once, before it shows.
 */
function createPageManager(deps: PageManagerDeps) {
  type Entry = { readonly pageScope: PageScope; readonly page: ReturnType<typeof createWorkspacePage>; readonly mounted: MountedPage };
  const entries = new Map<Destination, Entry>();
  const box = createSlot();
  let shown: Destination | null = null;

  const pageProps = (view: Destination, state: PageRenderState, nodes: DomChild) => ({
    shown: view === state.page,
    scroll: view !== 'chat',
    part: view === 'computers' ? state.computersTab : undefined,
    data: { 'data-workspace-page': view },
    children: nodes,
  });
  const hide = (view: Destination, state: PageRenderState) => {
    const entry = entries.get(view);
    if (!entry) return;
    // Hidden first, while its content still stands: the page notes how far it was scrolled.
    entry.page.update(pageProps(view, state, entry.mounted.nodes));
    entry.pageScope.setPaused(true);
    entry.mounted.update(state);
  };

  return {
    element: box,
    sync(state: PageRenderState): void {
      if (shown && shown !== state.page) hide(shown, state);
      shown = state.page;
      const entry = entries.get(state.page);
      if (entry) {
        entry.mounted.update(state);
        entry.pageScope.setPaused(false);
        entry.page.update(pageProps(state.page, state, entry.mounted.nodes));
        return;
      }
      const pageScope = createPageScope(deps.scope);
      const mounted = MOUNTS[state.page](pageScope.scope, deps, state);
      const page = createWorkspacePage(pageProps(state.page, state, mounted.nodes));
      entries.set(state.page, { pageScope, page, mounted });
      setChildren(box, [...entries.values()].map((item) => item.page.element));
    },
  };
}

type ChatDrawers = {
  readonly start: HTMLElement;
  readonly end: HTMLElement;
  readonly update: (state: PageRenderState) => void;
};

/** Chat's two side drawers: Threads, and on wide screens Conversation details. */
function createChatDrawers(
  scope: PageScope,
  port: ConversationPort,
  initial: PageRenderState,
  closeDrawer: (drawer: 'threads' | 'end') => void,
  onThreadsDone: () => void,
): ChatDrawers {
  const threadsProps = (state: PageRenderState) => ({ port, phoneNavigation: state.isPhone, historyLast: state.isPhone, onDone: onThreadsDone });
  const threadsPanel = createThreadsPanel(scope.scope, threadsProps(initial));
  const startProps = (state: PageRenderState) => ({
    id: 'workspace-threads',
    side: 'start' as const,
    title: t.threads,
    open: state.threads,
    onClose: () => closeDrawer('threads'),
    closeLabel: strings.common.close,
    closeData: { 'data-close-threads': true },
    data: { 'data-threads-dialog': true },
    children: threadsPanel.element,
  });
  const endProps = (state: PageRenderState) => ({
    id: 'workspace-conversation',
    side: 'end' as const,
    title: t.conversation,
    open: state.detailsOpen && !state.isPhone,
    onClose: () => closeDrawer('end'),
    closeLabel: strings.common.close,
    closeData: { 'data-close-inspector': true },
    data: { 'data-inspector-pane': 'conversation', 'data-contextual-inspector': true },
    children: state.detailsOpen && !state.isPhone ? state.detailsNode : null,
  });
  const start = createDrawer(scope.scope, startProps(initial));
  const end = createDrawer(scope.scope, endProps(initial));
  scope.setPaused(!initial.threads);
  return {
    start: start.element,
    end: end.element,
    update(state) {
      // The list draws nothing while its drawer is closed, and catches up as it opens.
      scope.setPaused(!state.threads);
      threadsPanel.update(threadsProps(state));
      start.update(startProps(state));
      end.update(endProps(state));
    },
  };
}

function workspacePropsFrom(
  nav: WorkspaceNavigation,
  drawers: ChatDrawers,
  state: PageRenderState,
  children: DomChild,
): Parameters<typeof createWorkspace>[1] {
  const inChat = state.page === 'chat';
  return {
    startOpen: state.threads,
    endOpen: state.detailsOpen && !state.isPhone,
    data: {
      'data-chat-workspace': true,
      'data-destination': state.page,
      'data-threads-open': state.threads,
      'data-end-view': state.detailsOpen ? 'conversation' : undefined,
    },
    ...nav.parts(state.isPhone),
    start: inChat ? drawers.start : undefined,
    end: inChat && !state.isPhone ? drawers.end : undefined,
    children,
  };
}

function conversationAffectsWorkspace(
  location: WorkspaceLocation,
  prev: ConversationSnapshot,
  next: ConversationSnapshot,
): boolean {
  const detailsChanged = location.view === 'conversation' && next.draftContext !== prev.draftContext;
  if (detailsChanged) return true;
  return (
    destinationOf(location.view) === 'computers' &&
    (next.download !== prev.download ||
      next.composer.chip.selectionId !== prev.composer.chip.selectionId ||
      next.composer.error !== prev.composer.error)
  );
}

function computerActions(
  port: ConversationPort,
  go: (next: WorkspaceLocation) => void,
  setFilter: (filter: ComputersFilter | null) => void,
): Pick<PageManagerDeps, 'onOpenComputers' | 'onTabChange' | 'onPairDesktop' | 'onChatModel' | 'onAskPaired'> {
  const chat = () => go({ view: 'chat', threads: false });
  return {
    onOpenComputers: (filter) => {
      setFilter(filter ?? null);
      go({ view: 'computers', threads: false });
    },
    onTabChange: (tab) => go({ view: 'computers', threads: false, tab }),
    onPairDesktop: () => go({ view: 'computers', threads: false, tab: 'devices', pairingOpen: true }),
    onChatModel: (selectionId) => {
      port.chatWithModel(selectionId);
      chat();
    },
    onAskPaired: () => {
      port.askPairedDesktop();
      chat();
    },
  };
}

/** The page asked for. A guest link names the computer to ask, so it opens in Chat, where its Join button is. */
function whereToOpen(startAt: Destination | null | undefined, conversation: ConversationSnapshot): WorkspaceLocation {
  if (conversation.composer.nextAction === 'join') return { view: 'chat', threads: false };
  return startAt ? { view: startAt, threads: false } : readLocation();
}

/**
 * The open product: four pages (Mesh, Jobs, Chat, Settings) that stay as they were left, moved between with the
 * header on desktop and the bottom bar on phones. Threads and Conversation details belong to Chat and close whenever
 * another page shows.
 */
export function ProductWorkspace(
  { product, services, startAt }: { readonly product: OpenedProduct; readonly services: AppServices; readonly startAt?: Destination | null },
  scope: Scope,
): DocumentFragment {
  const port = openConversation(scope, () => createConversation(product, services.viewState));
  const computers = own(scope, () => createComputersServices(product));
  const details = own(scope, () => createDetailsServices(product));
  const settings = own(scope, () => createSettingsServices(product));
  const jobs = own(scope, () => createJobsServices(product));
  // A pairing link is read from the address on first mount, before the workspace rewrites the address.
  // After pairing, "Ask it something" opens a new chat answered by the paired desktop.
  let askPaired = (): void => undefined;
  const pairingDialog = PairingLinkDialog({ services: computers, onAsk: () => askPaired() }, scope);

  let conversation = port.getSnapshot();
  let inspected: string | null = null;
  let isPhone = false;
  let working = jobs.active.getState();
  const place = createPlace(scope, whereToOpen(startAt, conversation), () => render());
  const { go, press, hrefOf, closeDrawer } = place;
  const errorRaisedOn = createErrorRaisedOn('computers', destinationOf(place.location().view), conversation.composer.error);
  const onThreadsDone = (): void => {
    if (isPhone) go({ view: 'chat', threads: false }, { replace: true });
    else if (!isWide()) closeDrawer('threads');
  };

  isPhone = subscribeCompactWorkspace(scope, (nextPhone) => {
    isPhone = nextPhone;
    render();
  });

  const openComputer = computerActions(port, go, place.setFilter);
  askPaired = openComputer.onAskPaired;
  const detailsManager = createDetailsManager(scope, details, port);
  const pageManager = createPageManager({
    scope,
    product,
    services,
    port,
    computers,
    settings,
    jobs,
    onOpenThread: (threadId) => {
      port.selectThread(threadId);
      go({ view: 'chat', threads: false });
    },
    onAsk: () => press('chat'),
    onPressThreads: () => press('threads'),
    ...openComputer,
    onOpenDetails: (attemptId) => {
      inspected = attemptId ?? null;
      press('conversation');
    },
    onCloseEnd: () => closeDrawer('end'),
    onClearFilter: () => {
      place.setFilter(null);
      render();
    },
  });

  const buildState = (): PageRenderState => {
    const location = place.location();
    const page = destinationOf(location.view);
    const detailsOpen = location.view === 'conversation';
    return {
      page,
      isPhone,
      threads: threadsOpen(location),
      detailsOpen,
      detailsNode: detailsManager.sync(detailsOpen, inspected, conversation.draftContext),
      sharingError: errorRaisedOn(page, conversation.composer.error),
      computersFilter: place.filter(),
      computersTab: place.meshPart(),
      pairingOpen: location.pairingOpen ?? false,
      conversation,
    };
  };
  const navProps = (state: PageRenderState) => ({
    hrefOf,
    press,
    current: state.page,
    working,
    threads: { open: state.threads, onPress: () => press('threads') },
  });

  const initialState = buildState();
  const nav = createWorkspaceNavigation(scope, navProps(initialState));
  const drawers = createChatDrawers(createPageScope(scope), port, initialState, closeDrawer, onThreadsDone);
  pageManager.sync(initialState);
  const workspace = createWorkspace(scope, workspacePropsFrom(nav, drawers, initialState, pageManager.element));
  const render = (): void => {
    if (scope.disposed) return;
    const state = buildState();
    nav.update(navProps(state));
    if (state.page === 'chat' || drawers.start.isConnected) drawers.update(state);
    pageManager.sync(state);
    workspace.update(workspacePropsFrom(nav, drawers, state, pageManager.element));
  };

  subscribeConversation(scope, port, (next) => {
    const prev = conversation;
    conversation = next;
    if (conversationAffectsWorkspace(place.location(), prev, next)) render();
  });
  scope.subscribe(jobs.active.subscribe, () => {
    working = jobs.active.getState();
    nav.update(navProps(buildState()));
  });

  return fragment(pairingDialog, workspace.element);
}
