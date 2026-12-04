import type { Scope } from '@reploid/poolday-dom';
import { createButton, createNotice, Stack, type NoticeProps } from '@reploid/poolday-ui';
import type { HandoverPort, HandoverState } from '../features/shell/domain/host';
import { strings } from '../l10n/strings';

const t = strings.handover;

function handoverMessage(state: HandoverState): string {
  if (state.state === 'waiting') return t.waiting;
  if (state.failed) return t.failed;
  if (state.state === 'moved') return t.moved;
  return t.elsewhere;
}

function isAway(state: HandoverState | null): state is HandoverState {
  return state !== null && (state.state === 'elsewhere' || state.state === 'moved' || state.state === 'waiting');
}

/** Where this browser's conversation history is, while another tab holds it, and the way to take it back. */
export function HistoryHandoverNotice(
  { handover }: { readonly handover: HandoverPort },
  scope?: Scope,
): HTMLDivElement {
  const takeButton = createButton({
    variant: 'primary',
    label: t.take,
    onPress: handover.request,
    data: { 'data-history-handover-take': true },
  });

  const buildProps = (): NoticeProps => {
    const state = handover.getState();
    if (!isAway(state)) {
      return { data: { 'data-history-handover': true }, children: null };
    }
    const waiting = state.state === 'waiting';
    takeButton.update({
      variant: 'primary',
      label: t.take,
      pending: waiting,
      onPress: waiting ? undefined : handover.request,
      data: { 'data-history-handover-take': true },
    });
    return {
      data: { 'data-history-handover': true },
      action: takeButton.element,
      children: handoverMessage(state),
    };
  };

  const notice = createNotice(buildProps());
  scope?.subscribe(handover.subscribe, () => notice.update(buildProps()));
  return notice.element;
}

/** The page a tab shows after handing its history to another tab. */
export function HandedOver(
  { handover }: { readonly handover: HandoverPort },
  scope?: Scope,
): HTMLDivElement {
  return Stack({
    gap: 'lg',
    data: { 'data-handed-over': true },
    children: HistoryHandoverNotice({ handover }, scope),
  });
}
