import { createSlot, keyedList, setChildren, type KeyedRow, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  createBadge,
  createButton,
  createCard,
  createCodeBlock,
  createDisclosure,
  createNotice,
  createText,
  Page,
  Row,
  Section,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import type { AttemptRow, ImproveServices, ImproveSnapshot, ResultView } from '../domain/improve';
import { improve as t } from '../../../l10n/improve';
import { createAttemptResult } from './sections/ImproveAttemptResult';
import { createToolUpdates } from './sections/ImproveToolUpdates';
import { createTrainingPanel } from './sections/ImproveTrainingPanel';

type Props = { readonly services: ImproveServices };

function attemptCardProps(attempt: AttemptRow, getServices: () => ImproveServices, bodySlot: HTMLElement) {
  return {
    card: { status: attempt.meta, data: { 'data-change-card': true, 'data-work-attempt': attempt.id } as const, children: bodySlot },
    select: { variant: 'quiet' as const, label: attempt.goal, pressed: attempt.selected, onPress: () => getServices().select(attempt.id), data: { 'data-work-select': attempt.id } as const },
    revise: { variant: 'quiet' as const, label: t.revise, onPress: attempt.reviseDisabled ? undefined : () => getServices().revise(attempt.id), data: { 'data-work-revise': attempt.id } as const },
  };
}

function createAttemptCardRow(initial: AttemptRow, getServices: () => ImproveServices): KeyedRow<AttemptRow> {
  const bodySlot = createSlot();
  const p = attemptCardProps(initial, getServices, bodySlot);
  const selectBtn = createButton(p.select);
  const badge = createBadge({ children: initial.badge });
  const reviseBtn = createButton(p.revise);
  const errorSlot = createSlot();
  let errorText: ReturnType<typeof createText> | null = null;
  setChildren(bodySlot, Row({ justify: 'between', children: [selectBtn.element, badge.element] }), Row({ children: reviseBtn.element }), errorSlot);
  const card = createCard(undefined, p.card);

  const update = (attempt: AttemptRow): void => {
    const next = attemptCardProps(attempt, getServices, bodySlot);
    card.update(next.card);
    selectBtn.update(next.select);
    badge.update({ children: attempt.badge });
    reviseBtn.update(next.revise);
    if (attempt.error !== '') {
      if (!errorText) {
        errorText = createText(undefined, { variant: 'subheading', children: attempt.error });
        setChildren(errorSlot, errorText.element);
      } else errorText.update({ variant: 'subheading', children: attempt.error });
    } else if (errorText) {
      errorText = null;
      setChildren(errorSlot, null);
    }
  };

  update(initial);
  return { element: card.element, update };
}

function createHistorySection(scope: Scope, getServices: () => ImproveServices) {
  const slot = createSlot();
  let sectionEl: HTMLElement | null = null;
  let historyList: ReturnType<typeof keyedList<AttemptRow>> | null = null;

  const update = (history: ImproveSnapshot['history']): void => {
    if (!history?.visible) {
      if (historyList) {
        historyList.dispose();
        historyList = null;
        sectionEl = null;
        setChildren(slot, null);
      }
      return;
    }
    if (!sectionEl || !historyList) {
      const stack = Stack({ gap: 'md', data: { 'data-work-history': true } });
      historyList = keyedList<AttemptRow>(stack, (a) => a.id, (a) => createAttemptCardRow(a, getServices));
      sectionEl = Section({
        title: t.pastAttempts,
        data: { 'data-work-history-section': true },
        children: [Row({ justify: 'end', children: Button({ variant: 'quiet', label: t.export, onPress: () => getServices().exportRecords(), data: { 'data-work-export': true } }) }), stack],
      });
      setChildren(slot, sectionEl);
    }
    historyList.update(history.records);
  };

  scope.onCleanup(() => historyList?.dispose());
  return { slot, update };
}

function syncComparisonSlot(
  slot: HTMLElement,
  refs: { feedback: ReturnType<typeof createText> | null; output: ReturnType<typeof createCodeBlock> | null },
  comparison: ResultView['comparison'] | undefined,
): void {
  if (!comparison) {
    if (refs.feedback) {
      refs.feedback = null;
      refs.output = null;
      setChildren(slot, null);
    }
    return;
  }
  if (!refs.feedback || !refs.output) {
    refs.feedback = createText(undefined, { data: { 'data-work-parent-feedback': true }, children: comparison.feedback });
    refs.output = createCodeBlock({ data: { 'data-work-parent-output': true }, children: comparison.output });
    setChildren(
      slot,
      Stack({ gap: 'sm', data: { 'data-work-comparison': true }, children: [Text({ variant: 'heading', as: 'h2', children: t.earlierAttempt }), refs.feedback.element, refs.output.element] }),
    );
  } else {
    refs.feedback.update({ data: { 'data-work-parent-feedback': true }, children: comparison.feedback });
    refs.output.update({ data: { 'data-work-parent-output': true }, children: comparison.output });
  }
}

function createInspectionSection(getServices: () => ImproveServices) {
  const slot = createSlot();
  let disc: ReturnType<typeof createDisclosure> | null = null;
  let comparisonSlot: HTMLDivElement | null = null;
  const compRefs = { feedback: null as ReturnType<typeof createText> | null, output: null as ReturnType<typeof createCodeBlock> | null };
  let attemptResult: ReturnType<typeof createAttemptResult> | null = null;

  const update = (inspection: ImproveSnapshot['inspection']): void => {
    if (!inspection.open) {
      if (disc) {
        disc = null;
        comparisonSlot = null;
        compRefs.feedback = null;
        compRefs.output = null;
        attemptResult = null;
        setChildren(slot, null);
      }
      return;
    }
    if (!disc) {
      comparisonSlot = createSlot();
      attemptResult = createAttemptResult({ result: inspection.result, status: inspection.status, services: getServices() });
      const body = createSlot();
      setChildren(body, comparisonSlot, attemptResult.element);
      disc = createDisclosure({ summary: t.selectedAttempt, open: true, onToggle: (o) => getServices().setInspectionOpen(o), data: { 'data-change-inspection': true }, children: body });
      setChildren(slot, disc.element);
    } else {
      disc.update({ summary: t.selectedAttempt, open: true, onToggle: (o) => getServices().setInspectionOpen(o), data: { 'data-change-inspection': true }, children: disc.body.firstChild as HTMLElement });
      attemptResult?.update({ result: inspection.result, status: inspection.status, services: getServices() });
    }
    if (comparisonSlot) syncComparisonSlot(comparisonSlot, compRefs, inspection.result?.comparison);
  };

  return { slot, update };
}

/**
 * The Changes page (/improve): LoRA adapter training, tool updates and their handoff, and past attempts, each of
 * which opens its result on selection. The host runs, evaluates and records; this page shows its decisions and
 * asks for the person's.
 */
export function createImprovePage(scope: Scope, props: Props): { readonly element: HTMLElement; update(next: Props): void } {
  let currentServices = props.services;
  const errorNotice = createNotice({ tone: 'error', data: { 'data-work-error': true }, children: null });
  const trainingSlot = createSlot();
  let trainingHandle: ReturnType<typeof createTrainingPanel> | null = null;
  const toolsSlot = createSlot();
  let toolsHandle: ReturnType<typeof createToolUpdates> | null = null;
  let toolsScope: Scope | null = null;
  const historySection = createHistorySection(scope, () => currentServices);
  const inspectionSection = createInspectionSection(() => currentServices);

  const element = Page({
    title: t.title,
    data: { 'data-work-surface': true, 'data-route-page-content': 'improve' },
    children: [errorNotice.element, trainingSlot, toolsSlot, historySection.slot, inspectionSection.slot],
  });

  const sync = (): void => {
    const view = currentServices.getSnapshot();
    errorNotice.update({ tone: 'error', data: { 'data-work-error': true }, children: view.error || null });
    if (view.training) {
      if (!trainingHandle) {
        trainingHandle = createTrainingPanel({ training: view.training, services: currentServices });
        setChildren(trainingSlot, trainingHandle.element);
      } else trainingHandle.update({ training: view.training, services: currentServices });
    } else if (trainingHandle) {
      trainingHandle = null;
      setChildren(trainingSlot, null);
    }
    if (view.tools) {
      if (!toolsHandle) {
        toolsScope = scope.child();
        toolsHandle = createToolUpdates(toolsScope, { tools: view.tools, services: currentServices });
        setChildren(toolsSlot, toolsHandle.element);
      } else toolsHandle.update({ tools: view.tools, services: currentServices });
    } else if (toolsHandle) {
      toolsScope?.dispose();
      toolsScope = null;
      toolsHandle = null;
      setChildren(toolsSlot, null);
    }
    historySection.update(view.history);
    inspectionSection.update(view.inspection);
  };

  let unsub = scope.subscribe(currentServices.subscribe, sync);
  sync();

  return {
    element,
    update(next) {
      if (next.services === currentServices) return;
      unsub();
      currentServices = next.services;
      unsub = scope.subscribe(currentServices.subscribe, sync);
      sync();
    },
  };
}

/**
 * The Changes page (/improve): LoRA adapter training, tool updates and their handoff, and past attempts, each of
 * which opens its result on selection. The host runs, evaluates and records; this page shows its decisions and
 * asks for the person's.
 */
export function ImprovePage(props: Props, scope: Scope): HTMLElement {
  return createImprovePage(scope, props).element;
}
