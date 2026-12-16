import {
  createSlot,
  keyedList,
  nextId,
  setChildren,
  type DomChild,
  type Scope,
} from '@reploid/poolday-dom';
import {
  createButton,
  createIconButton,
  createInputGroup,
  createNotice,
  createProgress,
  createRow,
  createSelectorButton,
  createText,
  createTextArea,
  Icon,
  Row,
  Stack,
  Toolbar,
  type ControlHandle,
} from '@reploid/poolday-ui';
import type { ComposerView, ConversationCommands } from '../domain/conversation';
import { conversation as t } from '../../../l10n/conversation';
import { nextActionProps } from './nextAction';

export type ComposerBarProps = {
  /** Send and Stop share one fixed composer slot. */
  readonly composer: ComposerView;
  /** The empty chat's live availability line already states the initial search. */
  readonly discoveryStatusId?: string;
  readonly draftKey?: string | null;
  readonly commands: ConversationCommands;
  readonly focusSignal: number;
  readonly answerOnFocus: number;
};

type FileEntry = { readonly name: string; readonly index: number };

function createContextHandles(contextId: string, contextDetailId: string, getCurrent: () => ComposerBarProps) {
  const carryBtn = createButton({
    variant: 'quiet',
    label: t.context.carry,
    hasPopup: 'dialog',
    onPress: () => getCurrent().commands.openCarryForward(),
    data: { 'data-carry-open': true },
  });
  const contextText = createText(undefined, {
    as: 'span',
    variant: 'small',
    id: contextId,
    data: { 'data-context-text': true },
    children: '',
  });
  const contextDetail = createText(undefined, {
    variant: 'small',
    muted: true,
    id: contextDetailId,
    data: { 'data-context-detail': true },
    children: '',
  });
  const contextRow = Row({ gap: 'sm', children: [contextText.element] });
  const contextBox = Stack({
    gap: 'xs',
    data: { 'data-context-preview': true },
    children: [contextRow, contextDetail.element],
  });
  return { carryBtn, contextText, contextDetail, contextRow, contextBox };
}

function updateContextAlert(
  h: ReturnType<typeof createComposerHandles>,
  composer: ComposerView,
): NonNullable<ComposerView['context']> | null {
  const alert = composer.context && composer.context.state !== 'ok' && composer.context.text !== '' ? composer.context : null;
  if (!alert) {
    if (h.contextShown) {
      h.contextShown = false;
      setChildren(h.contextSlot, null);
    }
    return null;
  }
  const box = h.contextBox;
  box.dataset.contextState = alert.state;
  box.dataset.contextBasis = alert.basis;
  if (alert.pending) box.dataset.contextPending = '';
  else delete box.dataset.contextPending;
  h.contextText.update({
    as: 'span',
    variant: 'small',
    muted: alert.pending,
    id: h.contextId,
    data: { 'data-context-text': true },
    children: `${t.context.label}: ${alert.text}${t.context.reply(alert.replyTokens, alert.basis === 'estimate')}`,
  });
  setChildren(h.contextRow, h.contextText.element, alert.carryForward ? h.carryBtn.element : null);
  h.contextDetail.update({
    variant: 'small',
    muted: true,
    id: h.contextDetailId,
    data: { 'data-context-detail': true },
    children: alert.detail,
  });
  if (!h.contextShown) {
    h.contextShown = true;
    setChildren(h.contextSlot, box);
  }
  return alert;
}

function createFilesList(scope: Scope | undefined, getCurrent: () => ComposerBarProps) {
  const filesSlot = createSlot();
  const filesRow = Row({ gap: 'sm', data: { 'data-attachments-preview': true } });
  const filesList = keyedList<FileEntry>(
    filesRow,
    (entry) => `${entry.name}-${entry.index}`,
    (entry) => {
      let latest = entry;
      const btn = createButton({
        variant: 'quiet',
        icon: 'close',
        label: entry.name,
        accessibleLabel: t.removeFile(entry.name),
        onPress: () => getCurrent().commands.removeFile(latest.index),
        data: { 'data-remove-file': entry.index },
      });
      return {
        element: btn.element,
        update(nextEntry) {
          latest = nextEntry;
          btn.update({
            variant: 'quiet',
            icon: 'close',
            label: nextEntry.name,
            accessibleLabel: t.removeFile(nextEntry.name),
            onPress: () => getCurrent().commands.removeFile(latest.index),
            data: { 'data-remove-file': nextEntry.index },
          });
        },
      };
    },
  );
  scope?.onCleanup(() => filesList.dispose());
  return { filesSlot, filesRow, filesList };
}

function createStatusHandles(scope: Scope | undefined, statusId: string) {
  return {
    statusSlot: createSlot(),
    statusRow: Stack({ gap: 'xs', data: { 'data-composer-status-row': true } }),
    statusNotice: createNotice({ tone: 'neutral' }),
    statusText: createText(scope, { as: 'span', variant: 'small', id: statusId, children: '' }),
    nextActionBtn: createButton({ variant: 'quiet', label: '' }),
    // "Ask another computer" beside Retry while the conversation's computer cannot take the draft.
    alternativeBtn: createButton({ variant: 'quiet', label: '', data: { 'data-ask-another-computer': true } }),
    statusActions: createRow({ gap: 'sm', children: [] }),
    progressBar: createProgress({ label: t.modelDownload }),
  };
}

function createToolbarHandles(getCurrent: () => ComposerBarProps) {
  const modelBtn = createSelectorButton({ label: '', parts: [], onPress: () => getCurrent().commands.openSheet() });
  const privacyBtn = createSelectorButton({ label: '', parts: [], onPress: () => getCurrent().commands.openPrivacy() });
  const stopBtn = createIconButton({
    variant: 'primary',
    label: t.stop,
    icon: 'stop',
    onPress: () => getCurrent().commands.stop(),
    data: { 'data-composer-stop': true },
  });
  const sendBtn = createIconButton({
    variant: 'quiet',
    label: t.send,
    icon: 'send',
    data: { 'data-composer-send': true },
  });
  const actionEl: HTMLButtonElement = sendBtn.element;
  const toolbar = Toolbar({
    compact: true,
    data: { 'data-composer-toolbar': true },
    children: [modelBtn.element, privacyBtn.element, actionEl],
  });
  return { modelBtn, privacyBtn, stopBtn, sendBtn, actionEl, toolbar };
}

function createComposerHandles(scope: Scope | undefined, getCurrent: () => ComposerBarProps) {
  const statusId = nextId('composer-status');
  const audienceId = nextId('composer-audience');
  const audience = createText(scope, { as: 'span', variant: 'caption', id: audienceId });
  const localIcon = Icon({ name: 'privacy', size: 'sm' });
  const sharedIcon = Icon({ name: 'exposed', size: 'sm' });
  const disclosure = Row({ gap: 'xs', wrap: false, children: [localIcon, sharedIcon, audience.element] });
  const contextId = nextId('composer-context');
  const contextDetailId = nextId('composer-context-detail');
  const status = createStatusHandles(scope, statusId);
  const consentSlot = createSlot();
  const consentNotice = createNotice({ tone: 'neutral', data: { 'data-composer-consent': true } });
  const consentDisclosure = createText(scope, { variant: 'small', data: { 'data-consent-disclosure': true }, children: '' });
  const consentCeiling = createText(scope, { variant: 'small', data: { 'data-consent-ceiling': true }, children: '' });
  const consentDisconnect = createText(scope, { variant: 'small', muted: true, data: { 'data-consent-disconnect': true }, children: '' });
  const consentBody = Stack({ gap: 'xs', children: [consentDisclosure.element, consentCeiling.element, consentDisconnect.element] });
  const contextSlot = createSlot();
  const context = createContextHandles(contextId, contextDetailId, getCurrent);
  const resetSlot = createSlot();
  const resetText = createText(scope, {
    variant: 'small',
    muted: true,
    data: { 'data-execution-settings-reset': true },
    children: t.settingsReset,
  });
  const files = createFilesList(scope, getCurrent);
  const textArea = createTextArea({
    bare: true,
    rows: 1,
    label: t.message,
    labelHidden: true,
    value: '',
    onChange: (value) => getCurrent().commands.setDraft(value),
    onSubmit: () => getCurrent().commands.send(),
    data: { 'data-composer-input': true },
  });
  const bar = createToolbarHandles(getCurrent);
  const inputGroupChildren: readonly DomChild[] = [files.filesSlot, textArea.element, bar.toolbar];
  const inputGroup = createInputGroup({
    activity: 'idle',
    data: { 'data-composer-field': true },
    children: inputGroupChildren,
  });
  const root = Stack({
    gap: 'sm',
    children: [status.statusSlot, consentSlot, contextSlot, resetSlot, inputGroup.element, disclosure],
  });

  return {
    statusId,
    audienceId,
    audience,
    localIcon,
    sharedIcon,
    disclosure,
    contextId,
    contextDetailId,
    ...status,
    consentSlot,
    consentNotice,
    consentDisclosure,
    consentCeiling,
    consentDisconnect,
    consentBody,
    consentShown: false,
    contextSlot,
    ...context,
    contextShown: false,
    resetSlot,
    resetText,
    ...files,
    textArea,
    ...bar,
    inputGroupChildren,
    inputGroup,
    root,
  };
}

function updateStatusNotice(
  h: ReturnType<typeof createComposerHandles>,
  composer: ComposerView,
  statusTextValue: string,
  showProgress: boolean,
  getCommands: () => ConversationCommands,
): DomChild | null {
  if (!statusTextValue && !composer.nextAction && !composer.alternative) return null;
  if (composer.nextAction) {
    h.nextActionBtn.update(nextActionProps(composer.nextAction, composer.nextLabels, getCommands));
  }
  const alternative = composer.alternative ?? null;
  if (alternative) {
    h.alternativeBtn.update({ variant: 'quiet', label: alternative.label, onPress: () => getCommands().askAnotherComputer(),
      data: { 'data-ask-another-computer': true } });
    h.statusActions.update({ gap: 'sm', children: [composer.nextAction ? h.nextActionBtn.element : null, h.alternativeBtn.element] });
  }
  const action = alternative ? h.statusActions.element : composer.nextAction ? h.nextActionBtn.element : undefined;
  if (statusTextValue) {
    h.statusText.update({
      as: 'span',
      variant: 'small',
      id: h.statusId,
      data: composer.status.text ? { 'data-model-status': true } : { 'data-acquisition-status': true },
      children: statusTextValue,
    });
  }
  h.statusNotice.update({
    tone: showProgress ? 'pending' : 'neutral',
    action,
    children: statusTextValue ? h.statusText.element : null,
  });
  return h.statusNotice.element;
}

function updateStatusArea(
  h: ReturnType<typeof createComposerHandles>,
  composer: ComposerView,
  getCommands: () => ConversationCommands,
  discoveryStatusId?: string,
): string | undefined {
  const { acquisition } = composer;
  const statusTextValue = composer.status.text || acquisition.text;
  const showProgress = !composer.status.text && acquisition.progress !== null;
  const showStatus = Boolean(statusTextValue) || showProgress || composer.nextAction !== null || !!composer.alternative;

  if (discoveryStatusId || !showStatus) {
    setChildren(h.statusSlot);
    return discoveryStatusId;
  }

  const rowNodes: DomChild[] = [];
  const noticeNode = updateStatusNotice(h, composer, statusTextValue, showProgress, getCommands);
  if (noticeNode) rowNodes.push(noticeNode);
  if (showProgress && acquisition.progress) {
    h.progressBar.update({
      label: t.modelDownload,
      value: acquisition.progress.value ?? undefined,
      max: acquisition.progress.max ?? undefined,
      data: { 'data-acquisition-progress': true },
    });
    rowNodes.push(h.progressBar.element);
  }
  setChildren(h.statusRow, ...rowNodes);
  if (h.statusRow.parentElement !== h.statusSlot) setChildren(h.statusSlot, h.statusRow);
  return statusTextValue ? h.statusId : undefined;
}

const SEND_LABELS: Record<'dispatch' | 'queue' | 'choose' | 'none', string> = {
  dispatch: t.send,
  queue: t.sendWhenFound,
  choose: t.chooseWhere,
  none: t.send,
};

// Send and Stop share one slot. Swapping them detaches the pressed button, so carry keyboard focus across.
function swapAction(h: ReturnType<typeof createComposerHandles>, next: HTMLButtonElement): void {
  if (h.actionEl === next) return;
  const hadFocus = h.actionEl.contains(h.actionEl.ownerDocument.activeElement);
  h.actionEl.replaceWith(next);
  h.actionEl = next;
  if (!hadFocus) return;
  // After Stop the draft is usually empty and Send disabled (unfocusable): continue in the message box instead.
  const field = next.closest<HTMLElement>('[data-composer-field]');
  const input = field?.querySelector<HTMLElement>('textarea, [data-composer-input]');
  if (next.disabled && input) input.focus();
  else next.focus();
}

function updateSendStopAction(
  h: ReturnType<typeof createComposerHandles>,
  composer: ComposerView,
  statusId: string | undefined,
  getCommands: () => ConversationCommands,
): void {
  if (composer.stop.visible) {
    h.stopBtn.update({
      variant: 'primary',
      label: t.stop,
      icon: 'stop',
      onPress: () => getCommands().stop(),
      data: { 'data-composer-stop': true },
    });
    swapAction(h, h.stopBtn.element);
    return;
  }
  const sendMode = composer.send.disabled ? 'none' : composer.send.mode;
  h.sendBtn.update({
    variant: sendMode === 'dispatch' ? 'primary' : 'quiet',
    label: SEND_LABELS[sendMode],
    icon: 'send',
    describedBy: statusId,
    onPress: sendMode === 'none' ? undefined : () => getCommands().send(),
    data: { 'data-composer-send': true, 'data-send-mode': sendMode },
  });
  swapAction(h, h.sendBtn.element);
}

function updateComposerToolbar(
  h: ReturnType<typeof createComposerHandles>,
  next: ComposerBarProps,
  statusId: string | undefined,
  getCommands: () => ConversationCommands,
): void {
  const { composer } = next;
  const { chip } = composer;

  // During initial discovery the live status line already describes the wait. The button still opens the picker.
  const model = chip.findingFirst ? '' : chip.name;
  h.modelBtn.update({
    label: model ? chip.label : `${composer.answerOnLabel}, ${t.model}`,
    parts: [{ text: model || t.model }],
    disabled: !chip.visible,
    onPress: () => getCommands().openSheet(),
    describedBy: statusId,
    focusSignal: next.answerOnFocus,
    data: {
      'data-open-model': true,
      'data-composer-model-source': chip.source,
      'data-composer-model-name': model,
      'data-availability': chip.availability,
      ...(model ? { 'data-composer-selected-model': true } : {}),
      ...(chip.computer ? { 'data-composer-computer': chip.computer } : {}),
    },
  });
  h.privacyBtn.update({
    label: `${composer.privacy.label}. ${composer.privacy.caption}. ${composer.disclosure}`,
    parts: [{ text: composer.privacy.caption }],
    disabled: composer.privacy.disabled,
    onPress: () => getCommands().openPrivacy(),
    data: { 'data-open-privacy': true },
  });
  // The full sentence stays readable even on phones. A private pool already shows it in its consent notice.
  h.disclosure.hidden = !!composer.consent || !composer.disclosure;
  h.localIcon.hidden = composer.privacy.exposure !== 'device';
  h.sharedIcon.hidden = composer.privacy.exposure === 'device';
  h.audience.update({
    id: composer.consent ? undefined : h.audienceId,
    variant: 'caption',
    muted: true,
    data: { 'data-composer-audience': !h.disclosure.hidden },
    children: h.disclosure.hidden ? '' : composer.disclosure,
  });
  updateSendStopAction(h, composer, statusId, getCommands);
}

/**
 * Creates an updatable ComposerBar handle keeping TextArea, InputGroup, and toolbar controls alive in place.
 */
export function createComposerBar(
  scope: Scope | undefined,
  initialProps: ComposerBarProps,
): ControlHandle<HTMLDivElement, ComposerBarProps> {
  let current = initialProps;
  const h = createComposerHandles(scope, () => current);
  let prevReset: boolean | undefined;
  let prevFiles: ComposerBarProps['composer']['files'] | undefined;

  const apply = (next: ComposerBarProps) => {
    const { composer } = next;
    const statusId = updateStatusArea(h, composer, () => current.commands, next.discoveryStatusId);
    if (composer.consent) {
      h.consentDisclosure.update({ id: h.audienceId, variant: 'small', data: { 'data-consent-disclosure': true, 'data-composer-audience': true }, children: composer.consent.disclosure });
      h.consentCeiling.update({ variant: 'small', data: { 'data-consent-ceiling': true }, children: composer.consent.ceiling });
      h.consentDisconnect.update({ variant: 'small', muted: true, data: { 'data-consent-disconnect': true }, children: composer.consent.disconnect });
      h.consentNotice.update({ tone: 'neutral', data: { 'data-composer-consent': true }, children: h.consentBody });
      if (!h.consentShown) {
        h.consentShown = true;
        setChildren(h.consentSlot, h.consentNotice.element);
      }
    } else if (h.consentShown) {
      h.consentShown = false;
      setChildren(h.consentSlot);
    }
    const alert = updateContextAlert(h, composer);
    const contextIds = alert ? [h.contextId, h.contextDetailId] : [];
    if (composer.executionSettingsReset !== prevReset) {
      prevReset = composer.executionSettingsReset;
      setChildren(h.resetSlot, composer.executionSettingsReset ? h.resetText.element : null);
    }
    if (composer.files !== prevFiles) {
      prevFiles = composer.files;
      h.filesList.update(composer.files.map((file, index) => ({ name: file.name, index })));
      setChildren(h.filesSlot, composer.files.length > 0 ? h.filesRow : null);
    }
    h.textArea.update({
      bare: true,
      rows: 1,
      label: t.message,
      labelHidden: true,
      placeholder: composer.placeholder,
      value: composer.draft,
      valueKey: next.draftKey ?? null,
      onChange: (value) => current.commands.setDraft(value),
      onSubmit: () => current.commands.send(),
      focusSignal: next.focusSignal,
      describedBy: [...(statusId ? [statusId] : []), ...contextIds,
        ...(composer.disclosure || composer.consent ? [h.audienceId] : [])].join(' ') || undefined,
      data: { 'data-composer-input': true },
    });
    updateComposerToolbar(h, next, statusId, () => current.commands);
    h.inputGroup.update({
      activity: 'idle',
      data: { 'data-composer-field': true, 'data-execution-source': composer.chip.executionSource },
      children: h.inputGroupChildren,
    });
  };

  apply(initialProps);
  return {
    element: h.root,
    update(next) {
      current = next;
      apply(next);
    },
  };
}

/**
 * The message field with task-specific feedback and its controls below:
 * "Answer on" (where and with which model, and whether it can answer), "Who can read it", and Send or Stop. Every line of status and every
 * action comes from the host's decisions; the status line keeps at most one next action.
 */
export function ComposerBar(props: ComposerBarProps, scope?: Scope): HTMLDivElement {
  return createComposerBar(scope, props).element;
}
