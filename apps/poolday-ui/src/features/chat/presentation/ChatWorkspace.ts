import {
  createSlot,
  keyedList,
  nextId,
  setChildren,
  type DomChild,
  type Scope,
} from '@reploid/poolday-dom';
import {
  ConversationLayout,
  createBadge,
  createChip,
  createNotice,
  createStoreBinding,
  createTranscript,
  Row,
  Stack,
  StatusLine,
  Text,
  type ControlHandle,
} from '@reploid/poolday-ui';
import type { ConversationPort, ConversationSnapshot, MessageView } from '../domain/conversation';
import { conversation as t } from '../../../l10n/conversation';
import { createAnswerOnSheet } from './AnswerOnSheet';
import {
  createCarryForwardDialog,
  createDownloadDialog,
  createPrivacyDialog,
  createRemotePermissionDialog,
  createRenameDialog,
} from './ChatDialogs';
import { createComposerBar } from './ComposerBar';
import { createMessage, type MessageActions } from './MessagesView';

/** Computers narrowed to the ones serving one model, as the composition opens them. */
export type ProvidersFilter = { readonly providerIds: ReadonlyArray<string>; readonly label: string; readonly selectionId?: string };

export type ChatWorkspaceProps = {
  readonly port: ConversationPort;
  readonly header?: DomChild;
  readonly handover?: DomChild;
  readonly onOpenComputers?: (filter?: ProvidersFilter) => void;
  readonly onPairDesktop?: () => void;
  readonly onOpenDetails?: (attemptId?: string) => void;
};

type StarterItem = { readonly text: string; readonly inert: boolean };

function createStarters(scope: Scope | undefined, getPort: () => ConversationPort) {
  const row = Row({ data: { 'data-starting-prompts': true } });
  const list = keyedList<StarterItem>(
    row,
    (item) => item.text,
    (item) => {
      const chip = createChip({
        label: item.text,
        concealed: item.inert,
        onPress: () => getPort().useStartingPrompt(item.text),
        data: { 'data-starting-prompt': true },
      });
      return {
        element: chip.element,
        update(next) {
          chip.update({
            label: next.text,
            concealed: next.inert,
            onPress: () => getPort().useStartingPrompt(next.text),
            data: { 'data-starting-prompt': true },
          });
        },
      };
    },
  );
  scope?.onCleanup(() => list.dispose());
  const intro = Text({ as: 'h1', variant: 'title', data: { 'data-chat-intro': true }, children: t.intro });
  const badge = createBadge({ children: null });
  const availability = StatusLine({ id: nextId('chat-availability'), children: badge.element });
  const footer = Stack({ gap: 'md', children: [Stack({ gap: 'sm', children: [intro, availability] }), row] });
  return { list, intro, badge, availability, footer };
}

function updateAvailability(
  { intro, badge, availability }: ReturnType<typeof createStarters>,
  { chip, status, readyModelCount: count, nextAction, alternative }: ConversationSnapshot['composer'],
  empty: boolean,
): string | undefined {
  intro.hidden = !empty;
  // Only the first wait moves to the live region. Queued sends and recovery notices stay by their actions.
  const discovering = empty && chip.findingFirst && !!status.text && status.text === chip.name && !nextAction && !alternative;
  badge.element.hidden = !empty || (!discovering && count === null);
  if (discovering) {
    badge.update({ tone: 'pending', data: { 'data-model-status': true }, children: status.text });
    return availability.id;
  }
  badge.update({
    tone: count ? 'ready' : 'unavailable',
    data: { 'data-ready-model-count': count ?? undefined },
    children: count === null ? null : t.readyModels(count),
  });
  return undefined;
}

function createWorkspaceDialogs(scope: Scope | undefined, port: ConversationPort, snapshot: ConversationSnapshot) {
  return {
    answerOnSheet: createAnswerOnSheet(scope, {
      sheet: snapshot.sheet,
      commands: port,
      onInspectProviders: () => undefined,
    }),
    privacyDialog: createPrivacyDialog(scope, { privacy: snapshot.privacy, commands: port }),
    downloadDialog: createDownloadDialog(scope, { download: snapshot.download, commands: port }),
    renameDialog: createRenameDialog(scope, { rename: snapshot.rename, commands: port }),
    carryForwardDialog: createCarryForwardDialog(scope, { carry: snapshot.carryForward, commands: port }),
    remotePermissionDialog: createRemotePermissionDialog(scope, {
      permission: snapshot.remotePermission,
      commands: port,
    }),
  };
}

function createTranscriptWithMessages(
  scope: Scope | undefined,
  initialSnapshot: ConversationSnapshot,
  getCurrent: () => ChatWorkspaceProps,
) {
  const emptyChildren: readonly DomChild[] = [];
  const actions: MessageActions = {
    retryAttempt: (attemptId, options) => getCurrent().port.retryAttempt(attemptId, options),
    copyMessage: (messageId) => getCurrent().port.copyMessage(messageId),
    copyError: (attemptId) => getCurrent().port.copyError(attemptId),
    inspect: (attemptId) => getCurrent().onOpenDetails?.(attemptId),
    // A failed turn whose Retry cannot run offers the composer's next action in its place.
    joinHost: () => getCurrent().port.joinHost(),
    cancelDownload: () => getCurrent().port.cancelDownload(),
    cancelQueuedSend: () => getCurrent().port.cancelQueuedSend(),
    reviewSharedModel: () => getCurrent().port.reviewSharedModel(),
    reviewNetworkExecution: () => getCurrent().port.reviewNetworkExecution(),
    downloadLocal: () => getCurrent().port.downloadLocal(),
    retryConnection: () => getCurrent().port.retryConnection(),
  };
  const transcript = createTranscript(scope, {
    label: t.messages,
    conversation: initialSnapshot.selectedId,
    logData: { 'data-message-stream': true },
    data: { 'data-chat-transcript': true },
    children: emptyChildren,
  });
  const messagesList = keyedList<MessageView>(
    transcript.log,
    (message) => message.id,
    (message) => {
      const rowScope = scope?.child();
      const handle = createMessage(rowScope, { message, actions });
      return {
        element: handle.element,
        update(nextMessage) {
          handle.update({ message: nextMessage, actions });
        },
        dispose: () => rowScope?.dispose(),
      };
    },
  );
  scope?.onCleanup(() => messagesList.dispose());
  return { emptyChildren, transcript, messagesList };
}

function createWorkspaceHandles(
  scope: Scope | undefined,
  initialProps: ChatWorkspaceProps,
  getCurrent: () => ChatWorkspaceProps,
) {
  const initialSnapshot = initialProps.port.getSnapshot();
  const headerSlot = createSlot();
  const handoverSlot = createSlot();
  const starters = createStarters(scope, () => getCurrent().port);
  const { emptyChildren, transcript, messagesList } = createTranscriptWithMessages(scope, initialSnapshot, getCurrent);
  const errorNotice = createNotice({ tone: 'error', data: { 'data-chat-error': true }, children: null });
  const composerBar = createComposerBar(scope, {
    composer: initialSnapshot.composer,
    draftKey: initialSnapshot.selectedId,
    commands: initialProps.port,
    focusSignal: 0,
    answerOnFocus: 0,
  });
  const layout = ConversationLayout({
    data: { 'data-conversation-area': true },
    composerData: { 'data-composer-area': true },
    transcript: [headerSlot, transcript.element],
    notices: [errorNotice.element, handoverSlot],
    composer: composerBar.element,
  });
  const dialogs = createWorkspaceDialogs(scope, initialProps.port, initialSnapshot);

  const root = createSlot();
  setChildren(
    root,
    layout,
    dialogs.answerOnSheet.element,
    dialogs.privacyDialog.element,
    dialogs.downloadDialog.element,
    dialogs.renameDialog.element,
    dialogs.carryForwardDialog.element,
    dialogs.remotePermissionDialog.element,
  );

  let prevStarter: ConversationSnapshot['composer']['startingPrompt'] | undefined = undefined;
  let starterInitialized = false;

  const syncStarters = (starter: ConversationSnapshot['composer']['startingPrompt']): void => {
    if (starterInitialized && starter === prevStarter) return;
    starterInitialized = true;
    prevStarter = starter;
    starters.list.update(starter ? starter.texts.map((text) => ({ text, inert: starter.inert })) : []);
  };

  return {
    root,
    emptyChildren,
    headerSlot,
    handoverSlot,
    starters,
    syncStarters,
    transcript,
    messagesList,
    errorNotice,
    composerBar,
    ...dialogs,
  };
}

function updateWorkspaceView(
  h: ReturnType<typeof createWorkspaceHandles>,
  props: ChatWorkspaceProps,
  snapshot: ConversationSnapshot,
): void {
  const { port } = props;
  const { focus } = snapshot;
  const starter = snapshot.composer.startingPrompt;
  const empty = snapshot.messages.length === 0;
  h.syncStarters(starter);
  const discoveryStatusId = updateAvailability(h.starters, snapshot.composer, empty);
  h.messagesList.update(snapshot.messages);
  h.transcript.update({
    label: t.messages,
    conversation: snapshot.selectedId,
    logData: { 'data-message-stream': true },
    data: { 'data-chat-transcript': true },
    footer: empty || starter ? h.starters.footer : undefined,
    children: h.emptyChildren,
  });
  h.errorNotice.update({ tone: 'error', data: { 'data-chat-error': true }, children: snapshot.composer.error || null });
  h.composerBar.update({
    composer: snapshot.composer,
    discoveryStatusId,
    draftKey: snapshot.selectedId,
    commands: port,
    focusSignal: focus.target === 'composer' ? focus.seq : 0,
    answerOnFocus: focus.target === 'answer-on' ? focus.seq : 0,
  });
  h.answerOnSheet.update({
    sheet: snapshot.sheet,
    routeAlternatives: snapshot.composer.routeAlternatives,
    localDownloadLabel: snapshot.composer.optionalAction ? snapshot.composer.nextLabels.downloadLocal : undefined,
    commands: port,
    onInspectProviders: (key) => {
      const filter = port.modelProviders(key);
      port.closeSheet();
      if (filter) props.onOpenComputers?.({ ...filter, selectionId: key });
    },
  });
  h.privacyDialog.update({ privacy: snapshot.privacy, commands: port, onPairDesktop: props.onPairDesktop });
  h.downloadDialog.update({ download: snapshot.download, commands: port });
  h.renameDialog.update({ rename: snapshot.rename, commands: port });
  h.carryForwardDialog.update({ carry: snapshot.carryForward, commands: port });
  h.remotePermissionDialog.update({ permission: snapshot.remotePermission, commands: port });
}

/**
 * Creates an updatable ChatWorkspace handle subscribed to `props.port` on `scope`, preserving the
 * transcript, individual message rows, composer input, and open modal dialogs across updates.
 */
export function createChatWorkspace(
  scope: Scope | undefined,
  initialProps: ChatWorkspaceProps,
): ControlHandle<HTMLElement, ChatWorkspaceProps> {
  let current = initialProps;
  let hasMountedSlots = false;
  let prevHeader: DomChild;
  let prevHandover: DomChild;

  const h = createWorkspaceHandles(scope, initialProps, () => current);

  const render = () => {
    if (!hasMountedSlots || current.header !== prevHeader) {
      prevHeader = current.header;
      setChildren(h.headerSlot, current.header);
    }
    if (!hasMountedSlots || current.handover !== prevHandover) {
      prevHandover = current.handover;
      setChildren(h.handoverSlot, current.handover);
    }
    hasMountedSlots = true;
    updateWorkspaceView(h, current, current.port.getSnapshot());
  };

  const bindPort = scope
    ? createStoreBinding(scope, render)
    : (() => { render(); });

  bindPort(initialProps.port);

  return {
    element: h.root,
    update(next) {
      current = next;
      bindPort(next.port);
    },
  };
}

/**
 * The conversation: the transcript of the selected thread, notices, and the composer, with the "Answer on" sheet,
 * "Who can read it", the reviewed download, Rename and the permission prompt. The host executes and records; this
 * screen renders the controller's snapshot and calls its commands.
 */
export function ChatWorkspace(props: ChatWorkspaceProps, scope?: Scope): HTMLElement {
  return createChatWorkspace(scope, props).element;
}
