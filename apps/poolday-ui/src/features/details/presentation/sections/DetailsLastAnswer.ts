import { preferredDisclosure } from '@reploid/poolday-ui';
import { strings } from '../../../../l10n/strings';
import { createSlot, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  CodeBlock,
  createButton,
  createDisclosure,
  createStatusLine,
  createText,
  Facts,
  IconButton,
  List,
  ListItem,
  Row,
  Section,
  ShareBar,
  Stack,
  Text,
  type ControlHandle,
} from '@reploid/poolday-ui';
import type { DetailsServices, DetailsView } from '../../domain/services';
import { detailsStrings as t } from '../../../../l10n/details';

export type LastAnswerProps = {
  readonly services: DetailsServices;
  readonly view: DetailsView;
  readonly act: (work: () => Promise<unknown>) => void;
};

type ActivityView = NonNullable<DetailsView['activity']>;
type ExecutionView = NonNullable<DetailsView['execution']>;

function buildAnswerFacts(activity: ActivityView): DomChild {
  if (!activity.facts.length && !activity.distribution && !activity.attemptSupply && !activity.adapter) return null;
  return Stack({
    gap: 'sm',
    data: { 'data-inspected-activity': true },
    children: [
      activity.distribution && activity.distributionLabel
        ? ShareBar({ label: activity.distributionLabel, shares: activity.distribution.map((node) => node.share) })
        : null,
      activity.nodes.length > 0
        ? Facts({ items: activity.nodes.map((node) => [node.label, node.gpu ? `${node.value} · ${node.gpu}` : node.value] as const) })
        : null,
      activity.footnote ? Text({ variant: 'caption', muted: true, children: activity.footnote }) : null,
      activity.attemptSupply ? Text({ variant: 'caption', muted: true, data: { 'data-attempt-supply': true }, children: activity.attemptSupply }) : null,
      activity.facts.length > 0 ? Facts({ items: activity.facts }) : null,
    ],
  });
}

function buildExecutionNodes(
  execution: ExecutionView,
  attemptId: string,
  services: DetailsServices,
  act: (work: () => Promise<unknown>) => void,
): DomChild[] {
  return [
    execution.error
      ? Stack({
          gap: 'xs',
          data: { 'data-attempt-error': true },
          children: [
            CodeBlock({ children: execution.error }),
            IconButton({
              label: t.copyError,
              icon: 'copy',
              onPress: () => act(() => services.copyError(attemptId)),
              data: { 'data-copy-error': attemptId },
            }),
          ],
        })
      : null,
    Facts({ items: execution.facts }),
    ...execution.executors.map((node) =>
      Stack({
        gap: 'xs',
        children: [
          Text({ variant: 'small', as: 'strong', children: node.label }),
          Text({ variant: 'caption', mono: true, children: node.id }),
          Facts({ items: node.facts }),
        ],
      }),
    ),
    execution.noExecutor ? Text({ variant: 'small', children: execution.noExecutor }) : null,
    ...execution.notes.map((note) => Text({ variant: 'small', children: note })),
    execution.planId
      ? Text({
          variant: 'small',
          children: [`${t.plan} `, Text({ as: 'code', variant: 'small', mono: true, children: execution.planId })],
        })
      : null,
  ];
}

function createLastAnswerHandles(scope: Scope | undefined, services: DetailsServices) {
  const statusLine = createStatusLine({ muted: false, data: { 'data-inspector-status': true }, children: '' });
  const routeSlot = createSlot();
  const factsSlot = createSlot();
  const executionSlot = createSlot();
  const ribbonFacts = Stack({ gap: 'sm', data: { 'data-ribbon-facts': true } });
  const receiptBtnSlot = createSlot();
  const receiptBtn = createButton({ variant: 'quiet', label: t.saveReceipt, data: { 'data-credit-receipt': true } });
  const receiptStatusSlot = createSlot();
  const receiptStatusText = createText(scope, {
    variant: 'caption',
    muted: true,
    data: { 'data-credit-receipt-status': true },
    children: '',
  });
  const timelineSlot = createSlot();
  const timelineList = List({ data: { 'data-ribbon-timeline': true }, children: [] });
  const timelineDisclosure = createDisclosure({ quiet: true, summary: t.timeline, children: timelineList });
  const executionDisclosure = preferredDisclosure(scope, services.technicalDetails, { quiet: true, summary: strings.common.technicalDetails,
    data: { 'data-attempt-details': true },
    children: [ribbonFacts, timelineSlot],
  });
  const executionList = List({ children: executionDisclosure });
  const section = Section({
    title: t.lastAnswer,
    data: { 'data-last-answer': true },
    children: [
      Row({ gap: 'sm', data: { 'data-inspector-route': true }, children: [statusLine.element, routeSlot] }),
      factsSlot,
      receiptBtnSlot,
      receiptStatusSlot,
      executionSlot,
    ],
  });
  return {
    statusLine,
    routeSlot,
    factsSlot,
    executionSlot,
    ribbonFacts,
    receiptBtnSlot,
    receiptBtn,
    receiptStatusSlot,
    receiptStatusText,
    timelineSlot,
    timelineList,
    timelineDisclosure,
    executionList,
    section,
  };
}

function updateExecutionDetails(
  h: ReturnType<typeof createLastAnswerHandles>,
  next: LastAnswerProps,
  activity: ActivityView,
  receiptStatus: string | null,
  onSaveReceipt: (requestId: string) => void,
): void {
  const { view, services, act } = next;
  if (!view.execution) {
    setChildren(h.executionSlot);
    return;
  }
  setChildren(h.ribbonFacts, activity.adapter ? Text({ variant: 'caption', muted: true, data: { 'data-recorded-adapter': true }, children: activity.adapter }) : null, ...buildExecutionNodes(view.execution, activity.attemptId, services, act));
  const request = view.creditRequest;
  if (view.receiptAvailable && request) {
    h.receiptBtn.update({
      variant: 'quiet',
      label: t.saveReceipt,
      onPress: () => onSaveReceipt(request),
      data: { 'data-credit-receipt': true },
    });
    if (h.receiptBtn.element.parentElement !== h.receiptBtnSlot) setChildren(h.receiptBtnSlot, h.receiptBtn.element);
  } else {
    setChildren(h.receiptBtnSlot);
  }
  if (receiptStatus) {
    h.receiptStatusText.update({
      variant: 'caption',
      muted: true,
      data: { 'data-credit-receipt-status': true },
      children: receiptStatus,
    });
    if (h.receiptStatusText.element.parentElement !== h.receiptStatusSlot) {
      setChildren(h.receiptStatusSlot, h.receiptStatusText.element);
    }
  } else {
    setChildren(h.receiptStatusSlot);
  }
  if (view.timeline.length > 0) {
    setChildren(
      h.timelineList,
      view.timeline.map((event) => ListItem({ title: event })),
    );
    if (h.timelineDisclosure.element.parentElement !== h.timelineSlot) {
      setChildren(h.timelineSlot, h.timelineDisclosure.element);
    }
  } else {
    setChildren(h.timelineSlot);
  }
  if (h.executionList.parentElement !== h.executionSlot) setChildren(h.executionSlot, h.executionList);
}

/** Creates an updatable LastAnswer handle preserving disclosures and credit receipt lookups across updates. */
export function createLastAnswer(
  scope: Scope | undefined,
  initialProps: LastAnswerProps,
): ControlHandle<HTMLDivElement, LastAnswerProps> {
  let current = initialProps;
  let receiptStatus: string | null = null;
  let lastKey: string | null = null;
  let activeLookupId = 0;

  scope?.onCleanup(() => {
    activeLookupId += 1;
  });

  const slot = createSlot();
  const h = createLastAnswerHandles(scope, initialProps.services);

  const syncLedgerLookup = (next: LastAnswerProps) => {
    const request = next.view.creditRequest;
    const key = `${next.view.activity?.attemptId ?? ''}:${request ?? ''}`;
    if (key === lastKey) return;
    lastKey = key;
    receiptStatus = null;
    activeLookupId += 1;
    if (!request || !next.view.receiptAvailable || !next.view.creditPending) return;
    const lookupId = activeLookupId;
    void next.services.ledgerNow(request).then((text) => {
      if (scope?.disposed || lookupId !== activeLookupId || !text) return;
      receiptStatus = text;
      render(current);
    });
  };

  const onSaveReceipt = (requestId: string) => {
    current.act(async () => {
      const saved = await current.services.saveReceipt(requestId);
      if (scope?.disposed) return;
      receiptStatus = saved;
      render(current);
    });
  };

  let prevView: DetailsView | null = null;
  let prevReceiptStatus: string | null = null;

  const render = (next: LastAnswerProps) => {
    if (next.view === prevView && receiptStatus === prevReceiptStatus) return;
    prevView = next.view;
    prevReceiptStatus = receiptStatus;
    const activity = next.view.activity;
    if (!activity) {
      setChildren(slot);
      return;
    }
    h.statusLine.update({ muted: false, data: { 'data-inspector-status': true }, children: next.view.statusLabel });
    setChildren(h.routeSlot, next.view.route ? Text({ variant: 'small', muted: true, children: next.view.route }) : null);
    setChildren(h.factsSlot, buildAnswerFacts(activity));
    updateExecutionDetails(h, next, activity, receiptStatus, onSaveReceipt);
    if (h.section.parentElement !== slot) setChildren(slot, h.section);
  };

  const apply = (next: LastAnswerProps) => {
    syncLedgerLookup(next);
    render(next);
  };

  apply(initialProps);

  return {
    element: slot,
    update(next) {
      current = next;
      apply(next);
    },
  };
}
