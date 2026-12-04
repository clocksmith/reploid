import { setChildren, type Child, type Scope } from '@reploid/poolday-dom';
import {
  createButton,
  createDisclosure,
  createIconButton,
  createMessageRow,
  createMessageText,
  createProse,
  createReadout,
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

const COPY_CODE = { copy: t.copyCode, copied: t.copied };

export type MessageActions = Pick<ConversationCommands, 'retryAttempt' | 'copyMessage' | 'copyError'> & {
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

function createAnswerActivity() {
  let open = false;
  const list = List({ children: [] });
  const disclosure = createDisclosure({
    quiet: true,
    summary: t.activity,
    open,
    onToggle: (nextOpen) => {
      open = nextOpen;
    },
    data: { 'data-answer-activity': true },
    children: list,
  });

  return {
    element: disclosure.element,
    update(activity: MessageView['activity']): boolean {
      if (!activity?.history?.length) return false;
      setChildren(
        list,
        activity.history.map((event) =>
          ListItem({
            title: event.text,
            status: t.activityTime(event.elapsedMs),
            data: { 'data-answer-activity-event': true },
          }),
        ),
      );
      disclosure.update({
        quiet: true,
        summary: t.activity,
        status: activity.durationMs == null ? undefined : t.activityTime(activity.durationMs),
        open,
        onToggle: (nextOpen) => {
          open = nextOpen;
        },
        data: { 'data-answer-activity': true },
        children: list,
      });
      return true;
    },
  };
}

function createMessageHandles(scope: Scope | undefined, getCurrent: () => MessageProps) {
  const userText = createMessageText({ label: t.yourMessage, children: '' });
  const prose = createProse(scope, { markdown: '', label: t.modelOutput, copyLabels: COPY_CODE });
  const systemText = createText(scope, { variant: 'small', data: { 'data-system-status': true }, children: '' });
  const toolText = createText(scope, { variant: 'small', muted: true, children: '' });
  const prevAttempts = createDisclosure({
    quiet: true,
    summary: '',
    data: { 'data-previous-attempts': true },
    children: [],
  });
  const activityBtn = createButton({ variant: 'quiet', label: '', data: { 'data-execution-trigger': true } });
  const activityRow = createRow({ children: activityBtn.element });
  const answerActivity = createAnswerActivity();
  const readout = createReadout({ items: [] });
  const sourcesList = List({ children: [] });
  const sourcesDisclosure = createDisclosure({ quiet: true, summary: '', children: sourcesList });
  const retryBtn = createButton({ icon: 'retry', label: t.retry });
  const copyMsgBtn = createCopyButton(scope, {
    label: t.copyResponse,
    onCopy: () => getCurrent().actions.copyMessage(getCurrent().message.id),
    data: { 'data-copy-message': true },
  });
  const copyErrBtn = createCopyButton(scope, {
    label: t.copyError,
    onCopy: () => getCurrent().actions.copyError(getCurrent().message.attemptId ?? ''),
    data: { 'data-copy-error': '' },
  });
  let thinkingDisclosure: ReturnType<typeof createThinkingDisclosure> | null = null;
  const updateThinking = (thinking: MessageView['thinking']): Child => {
    if (!thinking) return null;
    const summary = thinking.streaming
      ? t.thinking
      : thinking.durationMs == null
        ? t.showThinking
        : t.thoughtFor(thinking.durationMs);
    const props = {
      summary,
      text: thinking.text,
      streaming: thinking.streaming,
      since: thinking.since ?? undefined,
      status: t.thinkingElapsed,
      data: { 'data-answer-thinking': true } as const,
    };
    if (!thinkingDisclosure) thinkingDisclosure = createThinkingDisclosure(scope, props);
    else thinkingDisclosure.update(props);
    return thinkingDisclosure.element;
  };
  let prevRawTargets: MessageView['markdownTargets'] | undefined;
  let cachedTargetsMap = new Map<string, string>();
  const targetsMapFor = (raw: MessageView['markdownTargets']): ReadonlyMap<string, string> => {
    if (raw !== prevRawTargets) {
      prevRawTargets = raw;
      cachedTargetsMap = new Map(raw);
    }
    return cachedTargetsMap;
  };
  return {
    userText,
    updateThinking,
    prose,
    targetsMapFor,
    systemText,
    toolText,
    prevAttempts,
    activityBtn,
    activityRow,
    answerActivity,
    readout,
    sourcesList,
    sourcesDisclosure,
    retryBtn,
    copyMsgBtn,
    copyErrBtn,
  };
}

function updateUserBody(
  h: ReturnType<typeof createMessageHandles>,
  message: MessageView,
): Child {
  if (message.documents) {
    h.userText.update({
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
    h.userText.update({ label: t.yourMessage, children: message.content });
  }
  return h.userText.element;
}

function updateBodyNodes(
  h: ReturnType<typeof createMessageHandles>,
  message: MessageView,
): Child[] {
  const nodes: Child[] = [];
  if (message.role === 'user') {
    nodes.push(updateUserBody(h, message));
  } else {
    const thinkingNode = h.updateThinking(message.thinking);
    if (thinkingNode) nodes.push(thinkingNode);
    if (message.content !== '') {
      h.prose.update({
        markdown: message.content,
        sources: h.targetsMapFor(message.markdownTargets),
        label: t.modelOutput,
        copyLabels: COPY_CODE,
      });
      nodes.push(h.prose.element);
    }
  }
  if (message.systemText !== '') {
    h.systemText.update({
      variant: 'small',
      data: { 'data-system-status': true },
      children: `System · ${message.systemText}`,
    });
    nodes.push(h.systemText.element);
  }
  if (message.toolActivity) {
    h.toolText.update({
      variant: 'small',
      muted: true,
      data: { 'data-tool-activity-id': message.toolActivity.id },
      children: `${message.toolActivity.summary}${message.toolActivity.reused ? ' · Reused sources' : ''}`,
    });
    nodes.push(h.toolText.element);
  }
  if (message.previousAttempts.length > 0) {
    h.prevAttempts.update({
      quiet: true,
      summary: t.previousAttempts(message.previousAttempts.length),
      data: { 'data-previous-attempts': true },
      children: message.previousAttempts.map((line) => Text({ variant: 'small', muted: true, children: line })),
    });
    nodes.push(h.prevAttempts.element);
  }
  return nodes;
}

function updateActivityFooter(
  h: ReturnType<typeof createMessageHandles>,
  message: MessageView,
  actions: MessageActions,
  nodes: Child[],
): void {
  const { activity } = message;
  if (activity) {
    const label = activity.active
      ? activity.activeText
      : [activity.count ? String(activity.count) : '', activity.readable || t.executionDetails].filter(Boolean).join(' ');
    h.activityBtn.update({
      variant: 'quiet',
      icon: activity.icon ?? undefined,
      label,
      accessibleLabel: activity.label,
      title: activity.title,
      hasPopup: 'dialog',
      onPress: message.attemptId ? () => actions.inspect(message.attemptId as string) : undefined,
      data: { 'data-execution-trigger': true },
    });
    h.activityRow.update({
      data: {
        'data-execution-activity': true,
        'data-active': activity.active,
        ...(activity.active && !activity.stopDisabled && activity.phase ? { 'data-generation-phase': activity.phase } : {}),
      },
      children: h.activityBtn.element,
    });
    nodes.push(h.activityRow.element);
  }
  if (h.answerActivity.update(activity)) nodes.push(h.answerActivity.element);
}

function updateSourcesFooter(
  h: ReturnType<typeof createMessageHandles>,
  sources: MessageView['sources'],
): Child | null {
  if (sources.length === 0) return null;
  setChildren(
    h.sourcesList,
    sources.map((source) =>
      ListItem({
        id: source.anchor,
        title: `[${source.number}] ${source.title}`,
        href: source.url,
        data: { 'data-source': source.anchor },
      }),
    ),
  );
  h.sourcesDisclosure.update({
    quiet: true,
    summary: t.sourcesSearched(sources.length),
    children: h.sourcesList,
  });
  return h.sourcesDisclosure.element;
}

function updateFooterNodes(
  h: ReturnType<typeof createMessageHandles>,
  message: MessageView,
  actions: MessageActions,
): Child[] {
  const nodes: Child[] = [];
  updateActivityFooter(h, message, actions, nodes);
  if (message.measurements && !message.systemOnly) {
    h.readout.update({
      items: message.measurements.map((item) => ({
        icon: item.icon,
        text: item.text,
        title: item.title,
        data: { 'data-metric': item.metric },
      })),
    });
    nodes.push(h.readout.element);
  }
  const sourcesNode = updateSourcesFooter(h, message.sources);
  if (sourcesNode) nodes.push(sourcesNode);
  if (message.retry) {
    const retry = message.retry;
    h.retryBtn.update({
      icon: 'retry',
      label: retry.longAnswer ? t.retryLongAnswer : t.retry,
      accessibleLabel: retry.longAnswer ? t.retryLongAnswer : t.retryResponse,
      title: retry.longAnswer ? t.retryLongAnswerTitle : t.retryTitle,
      onPress: retry.disabled
        ? undefined
        : () => actions.retryAttempt(retry.attemptId, retry.longAnswer ? { longAnswer: true } : undefined),
      data: { 'data-retry-attempt': retry.attemptId },
    });
    nodes.push(h.retryBtn.element);
  }
  if (message.copy) {
    h.copyMsgBtn.update({
      label: message.role === 'user' ? t.copyMessage : t.copyResponse,
      onCopy: () => actions.copyMessage(message.id),
      data: { 'data-copy-message': true },
    });
    nodes.push(h.copyMsgBtn.element);
  }
  if (message.error) {
    h.copyErrBtn.update({
      label: t.copyError,
      onCopy: () => actions.copyError(message.attemptId ?? ''),
      data: { 'data-copy-error': message.attemptId ?? '' },
    });
    nodes.push(h.copyErrBtn.element);
  }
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
