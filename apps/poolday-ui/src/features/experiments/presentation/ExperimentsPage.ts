import { createSignal, createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Card,
  Columns,
  createApprovalDialog,
  createButton,
  createDataTable,
  createDisclosure,
  createNotice,
  createRangeField,
  createSingleChoice,
  createText,
  Disclosure,
  Page,
  Row,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import type { ExperimentsServices, ExperimentsSnapshot, Judgment } from '../domain/experiments';
import { experiments as t } from '../../../l10n/experiments';

type Props = { readonly services: ExperimentsServices };
const JUDGMENTS: ReadonlyArray<Judgment> = ['A', 'B', 'same', 'unsure'];

type SetupSnap = Extract<ExperimentsSnapshot, { readonly phase: 'setup' }>;
type CompleteSnap = Extract<ExperimentsSnapshot, { readonly phase: 'complete' }>;
type StoppedSnap = Extract<ExperimentsSnapshot, { readonly phase: 'stopped' }>;
type JudgingSnap = Extract<ExperimentsSnapshot, { readonly phase: 'judging' }>;

function setupProps(view: SetupSnap, getServices: () => ExperimentsServices) {
  return {
    target: { label: t.target, value: view.targetId, onChange: (id: string) => getServices().setTarget(id), options: view.models, data: { 'data-study-target': true } as const },
    imitator: { label: t.imitator, value: view.imitatorId, onChange: (id: string) => getServices().setImitator(id), options: view.models, data: { 'data-study-imitator': true } as const },
    start: { variant: 'primary' as const, label: t.start, onPress: view.canStart ? () => getServices().start() : undefined, data: { 'data-study-start': true } as const },
  };
}

function createSetupPhase(initial: SetupSnap, getServices: () => ExperimentsServices) {
  const p = setupProps(initial, getServices);
  const target = createSingleChoice(p.target);
  const imitator = createSingleChoice(p.imitator);
  const recipientsBody = createSlot();
  const recipientsDisc = createDisclosure({ summary: t.recipients, children: recipientsBody });
  const waitingSlot = createSlot();
  let waitingText: ReturnType<typeof createText> | null = null;
  const startBtn = createButton(p.start);
  const restoreSlot = createSlot();
  let restoreBtn: ReturnType<typeof createButton> | null = null;

  const element = Stack({
    gap: 'md',
    children: [Text({ children: t.question }), Columns({ children: [target.element, imitator.element] }), Text({ muted: true, children: t.protocol }), Text({ variant: 'small', muted: true, children: t.disclosure }), recipientsDisc.element, waitingSlot, Row({ gap: 'sm', children: [startBtn.element, restoreSlot] })],
  });

  const update = (view: SetupSnap): void => {
    const next = setupProps(view, getServices);
    target.update(next.target);
    imitator.update(next.imitator);
    setChildren(recipientsBody, view.recipients.length ? view.recipients.map((line) => Text({ variant: 'small', mono: true, children: line })) : Text({ variant: 'small', muted: true, children: t.noRecipients }));
    if (view.waiting !== '') {
      if (!waitingText) {
        waitingText = createText(undefined, { variant: 'small', data: { 'data-study-waiting': true }, children: view.waiting });
        setChildren(waitingSlot, waitingText.element);
      } else waitingText.update({ variant: 'small', data: { 'data-study-waiting': true }, children: view.waiting });
    } else if (waitingText) {
      waitingText = null;
      setChildren(waitingSlot, null);
    }
    startBtn.update(next.start);
    if (view.canRestore !== null) {
      const rProps = { label: t.restore, onPress: view.canRestore ? () => getServices().restore() : undefined, data: { 'data-study-restore': true } } as const;
      if (!restoreBtn) {
        restoreBtn = createButton(rProps);
        setChildren(restoreSlot, restoreBtn.element);
      } else restoreBtn.update(rProps);
    } else if (restoreBtn) {
      restoreBtn = null;
      setChildren(restoreSlot, null);
    }
  };

  update(initial);
  return { element, update };
}

function judgingProps(view: JudgingSnap, getServices: () => ExperimentsServices) {
  return {
    round: { variant: 'small' as const, muted: true, children: t.round(view.round, view.total) },
    prompt: { variant: 'heading' as const, as: 'h2' as const, children: view.prompt },
    judgment: { label: t.which, value: (view.choice as Judgment | null) ?? null, onChange: (choice: Judgment) => getServices().setJudgment(choice), options: JUDGMENTS.map((value) => ({ value, title: t.choices[value], inputData: { 'data-judgment': value } })), data: { 'data-study-judgment': true } as const },
    confidence: { label: t.confidence, value: view.confidence, min: 0, max: 100, step: 10, format: (value: number) => `${value}%`, onChange: (value: number) => getServices().setConfidence(value), data: { 'data-study-confidence': true } as const },
  };
}

function createJudgingPhase(initial: JudgingSnap, getServices: () => ExperimentsServices) {
  const p = judgingProps(initial, getServices);
  const roundText = createText(undefined, p.round);
  const promptText = createText(undefined, p.prompt);
  const followupSlot = createSlot();
  const answersSlot = createSlot();
  const judgment = createSingleChoice<Judgment>(p.judgment);
  const confidence = createRangeField(p.confidence);
  const judgeBtn = createButton({ variant: 'primary', label: t.judge, onPress: () => getServices().judge(), data: { 'data-study-judge': true } });
  const followupBtnSlot = createSlot();
  let followupBtn: ReturnType<typeof createButton> | null = null;
  let lastAnswers: JudgingSnap['answers'] | undefined;

  const element = Stack({
    gap: 'md',
    children: [roundText.element, promptText.element, followupSlot, answersSlot, judgment.element, confidence.element, Row({ gap: 'sm', children: [judgeBtn.element, followupBtnSlot] })],
  });

  const update = (view: JudgingSnap): void => {
    const next = judgingProps(view, getServices);
    roundText.update(next.round);
    promptText.update(next.prompt);
    setChildren(followupSlot, view.followup !== '' ? Text({ children: t.followupLabel(view.followup) }) : null);
    if (view.answers !== lastAnswers) {
      lastAnswers = view.answers;
      setChildren(
        answersSlot,
        Columns({
          children: view.answers.map((answer) =>
            Card({
              title: answer.side,
              data: { 'data-study-answer': answer.side },
              children: answer.turns.map((turn) => Stack({ gap: 'xs', children: [Text({ variant: 'small', muted: true, children: turn.label }), Text({ children: turn.text })] })),
            }),
          ),
        }),
      );
    }
    judgment.update(next.judgment);
    confidence.update(next.confidence);
    if (view.canFollowup) {
      if (!followupBtn) {
        followupBtn = createButton({ label: t.askFollowup, onPress: () => getServices().followup(), data: { 'data-study-followup': true } });
        setChildren(followupBtnSlot, followupBtn.element);
      }
    } else if (followupBtn) {
      followupBtn = null;
      setChildren(followupBtnSlot, null);
    }
  };

  update(initial);
  return { element, update };
}

function createCompletePhase(initial: CompleteSnap) {
  const identified = createText(undefined, { children: initial.identified });
  const controls = createText(undefined, { children: initial.controls });
  const table = createDataTable({ label: t.resultsLabel, columns: t.columns, rows: initial.rows, data: { 'data-study-results': true } });
  const element = Stack({
    gap: 'md',
    children: [Text({ variant: 'heading', as: 'h2', children: t.complete }), identified.element, controls.element, Text({ muted: true, children: t.pilotNote }), table.element],
  });
  return {
    element,
    update(view: CompleteSnap) {
      identified.update({ children: view.identified });
      controls.update({ children: view.controls });
      table.update({ label: t.resultsLabel, columns: t.columns, rows: view.rows, data: { 'data-study-results': true } });
    },
  };
}

function createStoppedPhase(initial: StoppedSnap) {
  const heading = createText(undefined, { variant: 'heading', as: 'h2', children: t.stopped(initial.status) });
  const element = Stack({ gap: 'sm', children: [heading.element, Text({ children: t.retained })] });
  return {
    element,
    update(view: StoppedSnap) {
      heading.update({ variant: 'heading', as: 'h2', children: t.stopped(view.status) });
    },
  };
}

function createPreparingPhase(getServices: () => ExperimentsServices) {
  const element = Stack({
    gap: 'sm',
    children: [
      Text({ data: { 'data-study-preparing': true }, children: t.preparing }),
      Text({ variant: 'small', muted: true, children: t.preparingNote }),
      Row({ children: createButton({ label: t.stop, onPress: () => getServices().stop(), data: { 'data-study-stop': true } }).element }),
    ],
  });
  return { element, update: () => undefined };
}

function createStudyBody(getServices: () => ExperimentsServices) {
  const slot = createSlot();
  let currentPhase: ExperimentsSnapshot['phase'] | null = null;
  let active: { readonly element: HTMLElement; update(view: never): void } | null = null;

  const update = (view: ExperimentsSnapshot): void => {
    if (view.phase !== currentPhase || !active) {
      currentPhase = view.phase;
      if (view.phase === 'setup') active = createSetupPhase(view, getServices) as typeof active;
      else if (view.phase === 'complete') active = createCompletePhase(view) as typeof active;
      else if (view.phase === 'stopped') active = createStoppedPhase(view) as typeof active;
      else if (view.phase === 'judging') active = createJudgingPhase(view, getServices) as typeof active;
      else active = createPreparingPhase(getServices) as typeof active;
      setChildren(slot, active!.element);
    } else active.update(view as never);
  };

  return { slot, update };
}

function exportDialogProps(open: boolean, onClose: () => void, onExport: () => void) {
  return {
    title: t.confirmTitle,
    open,
    onCancel: onClose,
    closeLabel: t.close,
    cancelLabel: t.cancel,
    confirmLabel: t.confirm,
    onConfirm: () => {
      onClose();
      onExport();
    },
    data: { 'data-study-export-confirm': true } as const,
    children: Text({ children: t.confirmBody }),
  };
}

/**
 * The Experiments page (/experiments): the built-in "Spot the imitation" study. Starting is the consent to send the
 * frozen public prompts to the reviewed recipients; judging stays blind until the study completes.
 */
function createExperimentsPage(scope: Scope, props: Props): { readonly element: HTMLElement; update(next: Props): void } {
  let currentServices = props.services;
  const confirming = createSignal(false);
  const body = createStudyBody(() => currentServices);
  const errorNotice = createNotice({ tone: 'error', data: { 'data-study-error': true }, children: null });
  const footerSlot = createSlot();
  let footerShown = false;

  const exportRecord = () => (currentServices.exportNeedsConfirmation() ? confirming.set(true) : currentServices.exportRecord());
  const footerRow = Row({
    gap: 'sm',
    children: [
      createButton({ label: t.exportRecord, icon: 'download', onPress: exportRecord, data: { 'data-study-export': true } }).element,
      createButton({ label: t.newStudy, onPress: () => currentServices.newStudy(), data: { 'data-study-new': true } }).element,
    ],
  });

  const dialog = createApprovalDialog(scope, exportDialogProps(confirming.get(), () => confirming.set(false), () => currentServices.exportRecord()));
  scope.onCleanup(confirming.subscribe((open) => dialog.update(exportDialogProps(open, () => confirming.set(false), () => currentServices.exportRecord()))));

  const element = Page({
    title: t.title,
    eyebrow: t.eyebrow,
    data: { 'data-plugin-root': true, 'data-route-page-content': 'experiments' },
    children: [body.slot, errorNotice.element, footerSlot, Disclosure({ summary: t.whatTitle, children: Text({ variant: 'small', muted: true, children: t.what }) }), dialog.element],
  });

  const sync = (): void => {
    const view = currentServices.getSnapshot();
    body.update(view);
    errorNotice.update({ tone: 'error', data: { 'data-study-error': true }, children: view.error || null });
    const showFooter = Boolean(view.footer?.visible);
    if (showFooter !== footerShown) {
      footerShown = showFooter;
      setChildren(footerSlot, showFooter ? footerRow : null);
    }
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
 * The Experiments page (/experiments): the built-in "Spot the imitation" study. Starting is the consent to send the
 * frozen public prompts to the reviewed recipients; judging stays blind until the study completes.
 */
export function ExperimentsPage(props: Props, scope: Scope): HTMLElement {
  return createExperimentsPage(scope, props).element;
}
