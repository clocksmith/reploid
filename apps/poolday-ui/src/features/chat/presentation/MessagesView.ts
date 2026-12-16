import { setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  createButton,
  createDisclosure,
  createIconButton,
  createListItem,
  createMessageRow,
  createMessageText,
  createProse,
  createRow,
  createText,
  createThinkingDisclosure,
  Disclosure,
  List,
  ListItem,
  Stack,
  Text,
  type ControlHandle,
  type DataAttributes,
} from '@reploid/poolday-ui';
import type { ConversationCommands, MessageView } from '../domain/conversation';
import { conversation as t } from '../../../l10n/conversation';
import { nextActionProps, type NextActionCommands } from './nextAction';

const COPY_CODE = { copy: t.copyCode, copied: t.copied };

export type MessageActions = Pick<ConversationCommands, 'retryAttempt' | 'copyMessage' | 'copyError'> & NextActionCommands & {
  readonly inspect: (attemptId: string) => void;
};

export type MessageProps = {
  readonly message: MessageView;
  readonly actions: MessageActions;
};

type CopyButtonParams = {
  readonly label: string;
  readonly onCopy: () => Promise<void>;
  readonly data: DataAttributes;
};

function createCopyButton(
  scope: Scope | undefined,
  initial: CopyButtonParams,
): ControlHandle<HTMLButtonElement, CopyButtonParams> {
  let current = initial;
  let copied = false;

  const sync = () => {
    btn.update({
      label: copied ? t.copied : current.label,
      icon: copied ? 'check' : 'copy',
      onPress: () => {
        void current.onCopy().then(
          () => {
            if (scope?.disposed) return;
            copied = true;
            sync();
          },
          () => undefined,
        );
      },
      data: current.data,
    });
  };

  const btn = createIconButton({ label: initial.label, icon: 'copy', data: initial.data });
  sync();

  return {
    element: btn.element,
    update(next) {
      current = next;
      sync();
    },
  };
}

function updateDetailRows<T>(
  rows: Array<ReturnType<typeof createListItem>>,
  items: readonly T[],
  propsFor: (item: T) => Parameters<typeof createListItem>[0],
): void {
  items.forEach((item, index) => {
    const props = propsFor(item);
    if (rows[index]) rows[index].update(props);
    else rows[index] = createListItem(props);
  });
  rows.length = items.length;
}

function createAnswerActivity() {
  let open = false;
  let prevHistory: NonNullable<MessageView['activity']>['history'] | undefined;
  let prevDetails: NonNullable<MessageView['activity']>['details'] | undefined;
  let prevDuration: number | null | undefined;
  let prevCompact: boolean | undefined;
  const body = Stack({ gap: 'xs', children: [] });
  const rows: Array<ReturnType<typeof createListItem>> = [];
  const detailRows: Array<ReturnType<typeof createListItem>> = [];
  const list = List({ children: [] });
  const disclosure = createDisclosure({
    quiet: true,
    summary: t.activity,
    open,
    onToggle: (nextOpen) => { open = nextOpen; },
    data: { 'data-answer-activity': true },
    children: body,
  });

  return {
    element: disclosure.element,
    update(activity: MessageView['activity'], compact: boolean, extra: DomChild[] = []): boolean {
      const history = activity?.history ?? [];
      const detailTexts = activity?.details ?? [];
      if (!history.length && !detailTexts.length && !extra.length) return false;
      setChildren(body, list, ...extra);
      if (activity?.history === prevHistory && activity?.details === prevDetails && activity?.durationMs === prevDuration && compact === prevCompact) return true;
      prevCompact = compact;
      prevHistory = activity?.history;
      prevDetails = activity?.details;
      prevDuration = activity?.durationMs;
      updateDetailRows(rows, history, (event) => ({
        title: event.text, status: t.activityTime(event.elapsedMs), data: { 'data-answer-activity-event': true },
      }));
      const time = activity?.durationMs == null ? undefined : t.activityTime(activity.durationMs);
      updateDetailRows(detailRows, compact && time ? [...detailTexts, time] : detailTexts, (title) => ({
        title, data: { 'data-answer-detail': true },
      }));
      setChildren(list, [...rows, ...detailRows].map((row) => row.element));
      disclosure.update({
        quiet: true,
        summary: compact ? t.details : t.activity,
        status: compact ? undefined : time,
        open,
        onToggle: (nextOpen) => { open = nextOpen; },
        data: { 'data-answer-activity': true },
        children: body,
      });
      return true;
    },
  };
}

const lazy = <T>(create: () => T): (() => T) => {
  let cached: T | undefined;
  return () => (cached ??= create());
};

function createMessageHandles(scope: Scope | undefined, getCurrent: () => MessageProps) {
  let thinkingDisclosure: ReturnType<typeof createThinkingDisclosure> | null = null;
  let prevRawTargets: MessageView['markdownTargets'] | undefined;
  let cachedTargetsMap = new Map<string, string>();
  const targetsMapFor = (raw: MessageView['markdownTargets']): ReadonlyMap<string, string> => {
    if (raw !== prevRawTargets) {
      prevRawTargets = raw;
      cachedTargetsMap = new Map(raw);
    }
    return cachedTargetsMap;
  };
  const updateThinking = (thinking: MessageView['thinking']): DomChild => {
    if (!thinking) return null;
    const summary = thinking.streaming ? t.thinking : thinking.durationMs == null ? t.showThinking : t.thoughtFor(thinking.durationMs);
    const props = { summary, text: thinking.text, streaming: thinking.streaming, since: thinking.since ?? undefined, status: t.thinkingElapsed, data: { 'data-answer-thinking': true } as const };
    if (!thinkingDisclosure) thinkingDisclosure = createThinkingDisclosure(scope, props);
    else thinkingDisclosure.update(props);
    return thinkingDisclosure.element;
  };
  let prevSources: MessageView['sources'] | undefined;
  const sources = lazy(() => {
    const list = List({ children: [] });
    return { list, disclosure: createDisclosure({ quiet: true, summary: '', children: list }) };
  });
  return {
    userText: lazy(() => createMessageText({ label: t.yourMessage, children: '' })),
    updateThinking,
    prose: lazy(() => createProse(scope, { markdown: '', label: t.modelOutput, copyLabels: COPY_CODE })),
    targetsMapFor,
    systemText: lazy(() => createText(scope, { variant: 'small', data: { 'data-system-status': true }, children: '' })),
    recoveryNote: lazy(() => createText(scope, { variant: 'small', data: { 'data-recovery-note': true }, children: '' })),
    toolText: lazy(() => createText(scope, { variant: 'small', muted: true, children: '' })),
    prevAttempts: lazy(() => createDisclosure({ quiet: true, summary: '', data: { 'data-previous-attempts': true }, children: [] })),
    activityBtn: lazy(() => createButton({ variant: 'quiet', label: '', data: { 'data-execution-trigger': true } })),
    activityRow: lazy(() => createRow({ children: null })),
    answerActivity: lazy(createAnswerActivity),
    updateSources(nextSources: MessageView['sources']): DomChild | null {
      if (nextSources.length === 0) return null;
      const box = sources();
      if (nextSources !== prevSources) {
        prevSources = nextSources;
        setChildren(box.list, nextSources.map((s) => ListItem({ id: s.anchor, title: `[${s.number}] ${s.title}`, href: s.url, data: { 'data-source': s.anchor } })));
        box.disclosure.update({ quiet: true, summary: t.sourcesSearched(nextSources.length), children: box.list });
      }
      return box.disclosure.element;
    },
    retryBtn: lazy(() => createButton({ icon: 'retry', label: t.retry })),
    recoveryBtn: lazy(() => createButton({ variant: 'quiet', label: '' })),
    alternativeBtn: lazy(() => createButton({ variant: 'quiet', label: '', data: { 'data-retry-elsewhere': true } })),
    copyMsgBtn: lazy(() => createCopyButton(scope, { label: t.copyResponse, onCopy: () => getCurrent().actions.copyMessage(getCurrent().message.id), data: { 'data-copy-message': true } })),
    copyErrBtn: lazy(() => createCopyButton(scope, { label: t.copyError, onCopy: () => getCurrent().actions.copyError(getCurrent().message.attemptId ?? ''), data: { 'data-copy-error': '' } })),
  };
}

function updateUserBody(
  h: ReturnType<typeof createMessageHandles>,
  message: MessageView,
): DomChild {
  const userText = h.userText();
  if (message.documents) {
    userText.update({
      label: t.yourMessage,
      children: Stack({
        gap: 'sm',
        children: [
          Text({ children: message.question ?? '' }),
          ...message.documents.map((doc) =>
            Disclosure({
              summary: doc.name,
              children: doc.passages.map((passage) =>
                Text({ variant: 'small', id: passage.anchor, children: `[${passage.id}] ${passage.text}` }),
              ),
            }),
          ),
        ],
      }),
    });
  } else {
    userText.update({ label: t.yourMessage, children: message.content });
  }
  return userText.element;
}

function updateBodyNodes(
  h: ReturnType<typeof createMessageHandles>,
  message: MessageView,
): DomChild[] {
  const nodes: DomChild[] = [];
  if (message.role === 'user') {
    nodes.push(updateUserBody(h, message));
  } else {
    const thinkingNode = h.updateThinking(message.thinking);
    if (thinkingNode) nodes.push(thinkingNode);
    if (message.content !== '') {
      const prose = h.prose();
      prose.update({
        markdown: message.content,
        sources: h.targetsMapFor(message.markdownTargets),
        label: t.modelOutput,
        copyLabels: COPY_CODE,
      });
      nodes.push(prose.element);
    }
  }
  if (message.systemText !== '') {
    const systemText = h.systemText();
    systemText.update({
      variant: 'small',
      data: { 'data-system-status': true },
      children: message.systemPlain ? message.systemText : `System · ${message.systemText}`,
    });
    nodes.push(systemText.element);
  }
  if (message.recovery?.note) {
    const recoveryNote = h.recoveryNote();
    recoveryNote.update({ variant: 'small', data: { 'data-recovery-note': true }, children: message.recovery.note });
    nodes.push(recoveryNote.element);
  }
  if (message.toolActivity) {
    const toolText = h.toolText();
    toolText.update({
      variant: 'small',
      muted: true,
      data: { 'data-tool-activity-id': message.toolActivity.id },
      children: `${message.toolActivity.summary}${message.toolActivity.reused ? ' · Reused sources' : ''}`,
    });
    nodes.push(toolText.element);
  }
  if (message.previousAttempts.length > 0) {
    const prevAttempts = h.prevAttempts();
    prevAttempts.update({
      quiet: true,
      summary: t.previousAttempts(message.previousAttempts.length),
      data: { 'data-previous-attempts': true },
      children: message.previousAttempts.map((line) => Text({ variant: 'small', muted: true, children: line })),
    });
    nodes.push(prevAttempts.element);
  }
  return nodes;
}

type MessageHandles = ReturnType<typeof createMessageHandles>;

function updateExecutionControl(
  h: MessageHandles, message: MessageView, actions: MessageActions, compact: boolean,
): DomChild {
  const { activity, attemptId } = message;
  if (!activity) return null;
  const label = activity.active ? activity.activeText
    : [activity.count && activity.count > 1 ? String(activity.count) : '', activity.readable || t.executionDetails].filter(Boolean).join(' ');
  const button = h.activityBtn();
  button.update({
    variant: 'quiet', icon: activity.icon ?? undefined, label: compact ? t.executionDetails : label,
    accessibleLabel: activity.label, title: activity.title, hasPopup: 'dialog',
    onPress: attemptId ? () => actions.inspect(attemptId) : undefined,
    data: { 'data-execution-trigger': true },
  });
  const row = h.activityRow();
  row.update({
    data: {
      'data-execution-activity': true, 'data-active': activity.active,
      ...(activity.active && !activity.stopDisabled && activity.phase ? { 'data-generation-phase': activity.phase } : {}),
    },
    children: button.element,
  });
  return row.element;
}

function updateErrorCopy(h: MessageHandles, message: MessageView, actions: MessageActions): DomChild {
  if (!message.error) return null;
  const attemptId = message.attemptId ?? '';
  const copy = h.copyErrBtn();
  copy.update({ label: t.copyError, onCopy: () => actions.copyError(attemptId), data: { 'data-copy-error': attemptId } });
  return copy.element;
}

function updateActivityFooter(h: MessageHandles, message: MessageView, actions: MessageActions, nodes: DomChild[]): void {
  const { activity } = message;
  const compact = message.systemPlain === true;
  const trigger = updateExecutionControl(h, message, actions, compact);
  const extra = compact ? [trigger, updateErrorCopy(h, message, actions)].filter(Boolean) : [];
  if (!compact && trigger) nodes.push(trigger);
  if (activity?.history?.length || activity?.details?.length || extra.length) {
    const details = h.answerActivity();
    if (details.update(activity, compact, extra)) nodes.push(details.element);
  }
}

function updateFooterNodes(
  h: ReturnType<typeof createMessageHandles>,
  message: MessageView,
  actions: MessageActions,
): DomChild[] {
  const nodes: DomChild[] = [];
  if (!message.systemPlain) updateActivityFooter(h, message, actions, nodes);
  if (message.creditSummary && !message.systemOnly) {
    nodes.push(Text({ variant: 'caption', muted: true, data: { 'data-answer-credit': true }, children: message.creditSummary }));
  }
  // The receipt and measurements (privacy, speed, tokens, time) are listed inside Activity, not beside the answer.
  const sourcesNode = h.updateSources(message.sources);
  if (sourcesNode) nodes.push(sourcesNode);
  // One way on per failed turn: Retry while it can run, otherwise the action that makes an answer possible.
  // A Retry that cannot run is not drawn; the turn's recovery note says why.
  if (message.retry && !message.retry.disabled) {
    const retry = message.retry;
    const retryBtn = h.retryBtn();
    retryBtn.update({
      icon: 'retry',
      label: retry.longAnswer ? t.retryLongAnswer : t.retry,
      accessibleLabel: retry.longAnswer ? t.retryLongAnswer : t.retryResponse,
      title: retry.longAnswer ? t.retryLongAnswerTitle : t.retryTitle,
      onPress: () => actions.retryAttempt(retry.attemptId, retry.longAnswer ? { longAnswer: true } : undefined),
      data: { 'data-retry-attempt': retry.attemptId },
    });
    nodes.push(retryBtn.element);
  } else if (message.recovery?.action) {
    const { kind, label, pending } = message.recovery.action;
    const recoveryBtn = h.recoveryBtn();
    recoveryBtn.update(nextActionProps(kind, { join: '', reviewShared: label, downloadLocal: label, retry: label, retryPending: pending }, () => actions));
    nodes.push(recoveryBtn.element);
  }
  // Another computer answers only when the person asks for it here; Retry never re-routes on its own.
  const alternative = message.recovery?.alternative;
  if (alternative) {
    const alternativeBtn = h.alternativeBtn();
    alternativeBtn.update({
      variant: 'quiet',
      label: alternative.label,
      onPress: () => actions.retryAttempt(alternative.attemptId, { anyComputer: true }),
      data: { 'data-retry-elsewhere': alternative.attemptId },
    });
    nodes.push(alternativeBtn.element);
  } else if (message.recovery?.reviewModelLabel) {
    const alternativeBtn = h.alternativeBtn();
    alternativeBtn.update(nextActionProps('review-shared', { join: '', reviewShared: message.recovery.reviewModelLabel,
      downloadLocal: '', retry: '', retryPending: false }, () => actions));
    nodes.push(alternativeBtn.element);
  }
  if (message.copy) {
    const copyMsgBtn = h.copyMsgBtn();
    copyMsgBtn.update({
      label: message.role === 'user' ? t.copyMessage : t.copyResponse,
      onCopy: () => actions.copyMessage(message.id),
      data: { 'data-copy-message': true },
    });
    nodes.push(copyMsgBtn.element);
  }
  if (message.systemPlain) updateActivityFooter(h, message, actions, nodes);
  else if (message.error) nodes.push(updateErrorCopy(h, message, actions));
  return nodes;
}

/**
 * Creates an updatable Message handle preserving the row, prose, disclosures, and copy state in place.
 * Skips DOM work when the message record and actions references are unchanged.
 */
export function createMessage(
  scope: Scope | undefined,
  initialProps: MessageProps,
): ControlHandle<HTMLElement, MessageProps> {
  let current = initialProps;
  let rendered = false;
  const h = createMessageHandles(scope, () => current);
  const row = createMessageRow({
    role: initialProps.message.role,
    data: {
      'data-message-id': initialProps.message.id,
      'data-message-role': initialProps.message.role,
      'data-system-only': initialProps.message.systemOnly,
    },
  });

  const apply = (next: MessageProps) => {
    if (rendered && next.message === current.message && next.actions === current.actions) return;
    rendered = true;
    current = next;
    const { message, actions } = next;
    const bodyNodes = updateBodyNodes(h, message);
    const footerNodes = updateFooterNodes(h, message, actions);
    row.update({
      role: message.role,
      author: message.authorStatus || undefined,
      footer: footerNodes.length > 0 ? footerNodes : undefined,
      data: {
        'data-message-id': message.id,
        'data-message-role': message.role,
        'data-system-only': message.systemOnly,
        'data-empty-failure': message.systemOnly && message.systemPlain === true && !message.recovery?.note && !message.thinking,
      },
      children: bodyNodes,
    });
  };

  apply(initialProps);

  return {
    element: row.element,
    update(next) {
      apply(next);
    },
  };
}

/**
 * One message of the transcript: keeps its DOM node and updates only when its own record changes.
 */
export const Message = (props: MessageProps, scope?: Scope): HTMLElement =>
  createMessage(scope, props).element;
