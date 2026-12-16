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
  Page,
  Row,
  type ControlHandle,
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
import { close, navigate, restore, threadsOpen, type WorkspaceLocation, type WorkspaceView } from '../features/shell/domain/navigation';
import type { OpenedProduct } from '../features/shell/infrastructure/productHost';
import { hrefFor, isWide, readLocation, subscribeLocation, subscribeWidth, writeLocation } from '../features/shell/infrastructure/workspaceLocation';
import { strings } from '../l10n/strings';
import { HistoryHandoverNotice } from './HandedOver';
import { own, type AppServices } from './services';
import {
  createDrawerDestinations,
  createPhoneHeader,
  createWorkspaceNavigation,
  subscribeCompactWorkspace,
} from './WorkspaceNavigation';

const t = strings.workspace;

type PrimaryDestination = 'chat' | 'computers' | 'settings';
const primaryOf = (view: WorkspaceView): PrimaryDestination => {
  if (view === 'computers') return 'computers';
  if (view === 'settings') return 'settings';
  return 'chat';
};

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
  readonly page: PrimaryDestination;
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

type ChromeActions = {
  readonly hrefOf: (view: WorkspaceView) => string;
  readonly press: (view: WorkspaceView) => void;
  readonly leaveDrawer: (view: WorkspaceView) => void;
  readonly closeDrawer: (drawer: 'threads' | 'end') => void;
  readonly onThreadsDone: () => void;
};

type PageManagerDeps = {
  readonly scope: Scope;
  readonly product: OpenedProduct;
  readonly services: AppServices;
  readonly port: ConversationPort;
  readonly computers: ComputersServices;
  readonly settings: SettingsServices;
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

function mountComputersPage(pageScope: Scope, deps: PageManagerDeps, state: PageRenderState) {
  const sharingNotice = createNotice({
    tone: 'error',
    data: { 'data-start-sharing-error': true },
    children: state.sharingError,
  });
  const panelProps = (page: PageRenderState) => ({
    services: deps.computers,
    filter: page.computersFilter,
    tab: page.computersTab,
    pairingOpen: page.pairingOpen,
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
  const element = Page({
    title: t.computers,
    data: { 'data-inspector-pane': 'participants', 'data-network-workspace': true },
    children: [sharingNotice.element, computersPanel.element, downloadDialog.element],
  });
  return {
    element,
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

function createPageManager(deps: PageManagerDeps) {
  let activePage: PrimaryDestination | null = null;
  let pageScope: Scope | null = null;
  let chatHandle: ReturnType<typeof mountChatPage> | null = null;
  let computersHandle: ReturnType<typeof mountComputersPage> | null = null;
  let settingsElement: HTMLDivElement | null = null;

  const resetPage = (nextPage: PrimaryDestination): Scope => {
    pageScope?.dispose();
    pageScope = deps.scope.child();
    activePage = nextPage;
    chatHandle = null;
    computersHandle = null;
    settingsElement = null;
    return pageScope;
  };

  return {
    sync(state: PageRenderState): DomChild {
      if (state.page === 'chat') {
        chatHandle = activePage === 'chat' && chatHandle ? (chatHandle.update(state), chatHandle) : mountChatPage(resetPage('chat'), deps, state);
        return chatHandle.nodes;
      }
      if (state.page === 'computers') {
        computersHandle = activePage === 'computers' && computersHandle ? (computersHandle.update(state), computersHandle) : mountComputersPage(resetPage('computers'), deps, state);
        return computersHandle.element;
      }
      if (activePage !== 'settings' || !settingsElement) {
        const settingsPanel = createSettingsPanel(resetPage('settings'), {
          services: deps.settings,
          appearance: deps.services.appearance,
        });
        settingsElement = Page({ title: t.settings, data: { 'data-inspector-pane': 'settings' }, children: settingsPanel.element });
      }
      return settingsElement;
    },
  };
}

function createWorkspaceChrome(
  scope: Scope,
  port: ConversationPort,
  initialLocation: WorkspaceLocation,
  initialPhone: boolean,
  actions: ChromeActions,
  host: object,
) {
  const initialPage = primaryOf(initialLocation.view);
  const initialInChat = initialPage === 'chat';
  const initialThreads = (initialInChat || initialPhone) && threadsOpen(initialLocation);

  const desktopNav = createWorkspaceNavigation(scope, {
    phone: false,
    current: initialPage,
    hrefOf: actions.hrefOf,
    press: actions.press,
  }, host);
  const phoneHeader = createPhoneHeader({
    current: initialPage,
    open: initialThreads,
    onMenu: () => actions.press('threads'),
    onChat: () => actions.leaveDrawer('chat'),
  });
  const drawerDestinations = createDrawerDestinations({
    current: initialPage,
    hrefOf: actions.hrefOf,
    press: actions.leaveDrawer,
  }, scope, host);
  const threadsPanel = createThreadsPanel(scope, {
    port,
    phoneNavigation: initialPhone,
    historyLast: initialPhone,
    onDone: actions.onThreadsDone,
  });
  const startDrawer = createDrawer(scope, {
    id: 'workspace-threads',
    side: 'start',
    title: initialPhone ? t.menu : t.threads,
    open: initialThreads,
    onClose: () => actions.closeDrawer('threads'),
    closeLabel: strings.common.close,
    closeData: { 'data-close-threads': true },
    data: { 'data-threads-dialog': true, 'data-full-height-navigation': initialPhone || undefined },
    footer: initialPhone ? drawerDestinations.elements : undefined,
    children: threadsPanel.element,
  });
  const endDrawer = createDrawer(scope, {
    id: 'workspace-conversation',
    side: 'end',
    title: t.conversation,
    open: initialInChat && !initialPhone && initialLocation.view === 'conversation',
    onClose: () => actions.closeDrawer('end'),
    closeLabel: strings.common.close,
    closeData: { 'data-close-inspector': true },
    data: { 'data-inspector-pane': 'conversation', 'data-contextual-inspector': true },
    children: null,
  });

  return { desktopNav, phoneHeader, drawerDestinations, threadsPanel, startDrawer, endDrawer };
}

function updateDrawers(
  chrome: ReturnType<typeof createWorkspaceChrome>,
  state: PageRenderState,
  actions: ChromeActions,
  port: ConversationPort,
): void {
  const inChat = state.page === 'chat';
  if (inChat || state.isPhone) {
    chrome.threadsPanel.update({
      port,
      phoneNavigation: state.isPhone,
      historyLast: state.isPhone,
      onDone: actions.onThreadsDone,
    });
    chrome.startDrawer.update({
      id: 'workspace-threads',
      side: 'start',
      title: state.isPhone ? t.menu : t.threads,
      open: state.threads,
      onClose: () => actions.closeDrawer('threads'),
      closeLabel: strings.common.close,
      closeData: { 'data-close-threads': true },
      data: { 'data-threads-dialog': true, 'data-full-height-navigation': state.isPhone || undefined },
      footer: state.isPhone ? chrome.drawerDestinations.elements : undefined,
      children: chrome.threadsPanel.element,
    });
  }
  if (inChat && !state.isPhone) {
    chrome.endDrawer.update({
      id: 'workspace-conversation',
      side: 'end',
      title: t.conversation,
      open: state.detailsOpen,
      onClose: () => actions.closeDrawer('end'),
      closeLabel: strings.common.close,
      closeData: { 'data-close-inspector': true },
      data: { 'data-inspector-pane': 'conversation', 'data-contextual-inspector': true },
      children: state.detailsOpen ? state.detailsNode : null,
    });
  }
}

function updateWorkspaceChrome(
  chrome: ReturnType<typeof createWorkspaceChrome>,
  workspace: ControlHandle<HTMLDivElement, Parameters<typeof createWorkspace>[1]>,
  state: PageRenderState,
  mainChildren: DomChild,
  actions: ChromeActions,
  port: ConversationPort,
): void {
  if (state.isPhone) {
    chrome.phoneHeader.update({
      current: state.page,
      open: state.threads,
      onMenu: () => actions.press('threads'),
      onChat: () => actions.leaveDrawer('chat'),
    });
    chrome.drawerDestinations.update({
      current: state.page,
      hrefOf: actions.hrefOf,
      press: actions.leaveDrawer,
    });
  } else {
    chrome.desktopNav.update({
      phone: false,
      current: state.page,
      hrefOf: actions.hrefOf,
      press: actions.press,
    });
  }
  updateDrawers(chrome, state, actions, port);
  workspace.update(workspacePropsFrom(chrome, state, mainChildren));
}

function workspacePropsFrom(
  chrome: ReturnType<typeof createWorkspaceChrome>,
  state: PageRenderState,
  children: DomChild,
): Parameters<typeof createWorkspace>[1] {
  const inChat = state.page === 'chat';
  return {
    scroll: !inChat,
    startOpen: state.threads,
    endOpen: state.detailsOpen && !state.isPhone,
    data: {
      'data-chat-workspace': true,
      'data-destination': state.page,
      'data-threads-open': state.threads,
      'data-end-view': state.detailsOpen ? 'conversation' : undefined,
    },
    bar: state.isPhone ? chrome.phoneHeader.element : chrome.desktopNav.element,
    start: inChat || state.isPhone ? chrome.startDrawer.element : undefined,
    end: inChat && !state.isPhone ? chrome.endDrawer.element : undefined,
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
    primaryOf(location.view) === 'computers' &&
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

/**
 * The open product: three real full-page destinations (Chat, Computers, Settings) driven by the
 * header on desktop and one drawer on phones, which also holds Threads. Details
 * is a contextual inspector (side pane on desktop, bounded sheet on mobile) that closes whenever
 * the user switches destinations.
 */
export function ProductWorkspace(
  { product, services }: { readonly product: OpenedProduct; readonly services: AppServices },
  scope: Scope,
): DocumentFragment {
  const port = openConversation(scope, () => createConversation(product, services.viewState));
  const computers = own(scope, () => createComputersServices(product));
  const details = own(scope, () => createDetailsServices(product));
  const settings = own(scope, () => createSettingsServices(product));
  // A pairing link is read from the address on first mount, before the workspace rewrites the address.
  // After pairing, "Ask it something" opens a new chat answered by the paired desktop.
  let askPaired = (): void => undefined;
  const pairingDialog = PairingLinkDialog({ services: computers, onAsk: () => askPaired() }, scope);

  let location = restore(readLocation(), isWide());
  let computersFilter: ComputersFilter | null = null;
  let inspected: string | null = null;
  let conversation = port.getSnapshot();
  let isPhone = false;
  const errorRaisedOn = createErrorRaisedOn('computers', primaryOf(location.view), conversation.composer.error);
  writeLocation(location, { replace: true });

  const go = (next: WorkspaceLocation, { replace = false } = {}): void => {
    if (next.view !== 'computers' || (next.tab && next.tab !== 'network')) computersFilter = null;
    writeLocation(next, { replace });
    location = next;
    render();
  };
  const press = (view: WorkspaceView): void => go(navigate(location, view, isWide()));
  const hrefOf = (view: WorkspaceView): string => hrefFor(navigate(location, view, isWide()));
  const leaveDrawer = (view: WorkspaceView): void => {
    go({ view, threads: false }, { replace: (primaryOf(location.view) === 'chat' || isPhone) && threadsOpen(location) });
  };
  const closeDrawer = (drawer: 'threads' | 'end'): void => go(close(location, drawer));
  const onThreadsDone = (): void => {
    if (isPhone) leaveDrawer('chat');
    else if (!isWide()) go(close(location, 'threads'));
  };

  isPhone = subscribeCompactWorkspace(scope, (nextPhone) => {
    isPhone = nextPhone;
    render();
  });

  const openComputer = computerActions(port, go, (filter) => { computersFilter = filter; });
  askPaired = openComputer.onAskPaired;
  const actions: ChromeActions = { hrefOf, press, leaveDrawer, closeDrawer, onThreadsDone };
  const chrome = createWorkspaceChrome(scope, port, location, isPhone, actions, product.host);
  const detailsManager = createDetailsManager(scope, details, port);
  const pageManager = createPageManager({
    scope,
    product,
    services,
    port,
    computers,
    settings,
    onPressThreads: () => press('threads'),
    ...openComputer,
    onOpenDetails: (attemptId) => {
      inspected = attemptId ?? null;
      go(navigate(location, 'conversation', isWide()));
    },
    onCloseEnd: () => closeDrawer('end'),
    onClearFilter: () => {
      computersFilter = null;
      render();
    },
  });

  const buildState = (): PageRenderState => {
    const page = primaryOf(location.view);
    const threads = (page === 'chat' || isPhone) && threadsOpen(location);
    const detailsOpen = page === 'chat' && location.view === 'conversation';
    return {
      page,
      isPhone,
      threads,
      detailsOpen,
      detailsNode: detailsManager.sync(detailsOpen, inspected, conversation.draftContext),
      sharingError: errorRaisedOn(page, conversation.composer.error),
      computersFilter,
      computersTab: location.tab ?? 'network',
      pairingOpen: location.pairingOpen ?? false,
      conversation,
    };
  };

  const initialState = buildState();
  const workspace = createWorkspace(scope, workspacePropsFrom(chrome, initialState, pageManager.sync(initialState)));
  const render = (): void => {
    if (scope.disposed) return;
    const state = buildState();
    updateWorkspaceChrome(chrome, workspace, state, pageManager.sync(state), actions, port);
  };

  subscribeConversation(scope, port, (next) => {
    const prev = conversation;
    conversation = next;
    if (conversationAffectsWorkspace(location, prev, next)) render();
  });
  const bindWidth = (wide: boolean) => {
    const next = restore(location, wide);
    if (next !== location) go(next, { replace: true });
  };
  scope.subscribe(subscribeLocation, () => go(restore(readLocation(), isWide()), { replace: true }));
  scope.onCleanup(subscribeWidth(bindWidth));

  return fragment(pairingDialog, workspace.element);
}
