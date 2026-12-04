import { createSlot, setChildren } from '@reploid/poolday-dom';
import {
  Badge,
  Button,
  createButton,
  createCodeBlock,
  createDisclosure,
  createText,
  List,
  ListItem,
  Row,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import type { ImproveServices, ResultView } from '../../domain/improve';
import { improve as t } from '../../../../l10n/improve';

type Props = { readonly result: ResultView | null; readonly status: string; readonly services: ImproveServices };

function createProgressSection(initial: ResultView['progress']) {
  const teamStack = Stack({ gap: 'xs', data: { 'data-work-team': true } });
  const eventsStack = Stack({ gap: 'xs', data: { 'data-work-events': true } });
  const draftSlot = createSlot();
  let draftCode: ReturnType<typeof createCodeBlock> | null = null;
  const bodySlot = createSlot();
  setChildren(bodySlot, teamStack, eventsStack, draftSlot);

  const disc = createDisclosure({ summary: t.activity, defaultOpen: initial.open, data: { 'data-work-progress': true }, children: bodySlot });

  const update = (progress: ResultView['progress']): void => {
    setChildren(teamStack, progress.team.map((line) => Text({ variant: 'small', children: line.text })));
    setChildren(eventsStack, progress.events.map((line) => Text({ variant: 'small', children: line })));
    if (progress.draft !== '') {
      if (!draftCode) {
        draftCode = createCodeBlock({ data: { 'data-work-draft': true }, children: progress.draft });
        setChildren(draftSlot, draftCode.element);
      } else draftCode.update({ data: { 'data-work-draft': true }, children: progress.draft });
    } else if (draftCode) {
      draftCode = null;
      setChildren(draftSlot, null);
    }
  };

  update(initial);
  return { element: disc.element, update };
}

function createReviewActionsSlot(getServices: () => ImproveServices) {
  const slot = createSlot();
  let acceptBtn: ReturnType<typeof createButton> | null = null;
  let rejectBtn: ReturnType<typeof createButton> | null = null;
  let reviseBtn: ReturnType<typeof createButton> | null = null;
  let rowEl: HTMLDivElement | null = null;

  const update = (result: ResultView | null): void => {
    if (!result?.reviewActions) {
      if (rowEl) {
        rowEl = null;
        acceptBtn = null;
        rejectBtn = null;
        reviseBtn = null;
        setChildren(slot, null);
      }
      return;
    }
    const disabled = result.reviewActions.disabled;
    const onAccept = disabled ? undefined : () => getServices().review(true);
    const onReject = disabled ? undefined : () => getServices().review(false);
    const onRevise = disabled ? undefined : () => getServices().revise(result.id);
    if (!rowEl) {
      acceptBtn = createButton({ variant: 'quiet', label: t.accept, onPress: onAccept, data: { 'data-work-accept': true } });
      rejectBtn = createButton({ variant: 'quiet', label: t.reject, onPress: onReject, data: { 'data-work-reject': true } });
      reviseBtn = createButton({ variant: 'quiet', label: t.reviseSelected, onPress: onRevise, data: { 'data-work-revise-selected': true } });
      rowEl = Row({ gap: 'sm', data: { 'data-work-review-actions': true }, children: [acceptBtn.element, rejectBtn.element, reviseBtn.element] });
      setChildren(slot, rowEl);
    } else {
      acceptBtn?.update({ variant: 'quiet', label: t.accept, onPress: onAccept, data: { 'data-work-accept': true } });
      rejectBtn?.update({ variant: 'quiet', label: t.reject, onPress: onReject, data: { 'data-work-reject': true } });
      reviseBtn?.update({ variant: 'quiet', label: t.reviseSelected, onPress: onRevise, data: { 'data-work-revise-selected': true } });
    }
  };

  return { slot, update };
}

function createDetailsSection(getServices: () => ImproveServices) {
  const slot = createSlot();
  let criteriaSlot: HTMLDivElement | null = null;
  let auditStack: HTMLDivElement | null = null;
  let disc: ReturnType<typeof createDisclosure> | null = null;

  const update = (result: ResultView | null): void => {
    if (!result) {
      if (disc) {
        disc = null;
        criteriaSlot = null;
        auditStack = null;
        setChildren(slot, null);
      }
      return;
    }
    if (!disc) {
      criteriaSlot = createSlot();
      auditStack = Stack({ gap: 'xs', data: { 'data-work-audit-metadata': true } });
      const body = createSlot();
      setChildren(body, Row({ children: Button({ variant: 'quiet', label: t.exportAll, onPress: () => getServices().exportRecords(), data: { 'data-work-export': true } }) }), criteriaSlot, auditStack);
      disc = createDisclosure({ summary: t.resultDetails, data: { 'data-work-details': true }, children: body });
      setChildren(slot, disc.element);
    }
    setChildren(criteriaSlot!, result.criteria !== '' ? Text({ variant: 'caption', data: { 'data-work-result-criteria': true }, children: result.criteria }) : null);
    setChildren(auditStack!, result.audit.map((line) => Text({ variant: 'caption', mono: line.includes('SHA-256'), children: line })));
  };

  return { slot, update };
}

function renderResultHeaderContent(
  titleSlot: HTMLElement,
  tagsRow: HTMLElement,
  reviewStatus: ReturnType<typeof createText>,
  result: ResultView | null,
  status: string,
): void {
  const hasTitle = Boolean(result?.title);
  const tags = result ? result.tags : [];
  const label = result ? result.reviewStatus || status : status;
  setChildren(titleSlot, hasTitle ? Text({ variant: 'heading', as: 'h2', data: { 'data-work-result-title': true }, children: t.results }) : null);
  setChildren(tagsRow, tags.map((tag) => Badge({ children: tag })));
  reviewStatus.update({ as: 'span', variant: 'caption', data: { 'data-work-review-status': true }, children: label });
}

function renderResultArtifacts(slot: HTMLElement, result: ResultView | null, getServices: () => ImproveServices): void {
  if (!result || result.artifacts.length === 0) {
    setChildren(slot, null);
    return;
  }
  setChildren(
    slot,
    List({
      data: { 'data-work-artifacts': true },
      children: result.artifacts.map((a) =>
        ListItem({ icon: 'download', title: a.label, status: a.meta, label: a.title || undefined, onPress: () => getServices().downloadArtifact(a.id), data: { 'data-work-artifact': a.id } }),
      ),
    }),
  );
}

/** The selected attempt's result: deliverables, outcome tags, review, activity and the audit details. */
export function createAttemptResult(initial: Props) {
  let currentServices = initial.services;
  const titleSlot = createSlot();
  const tagsRow = Row({ gap: 'xs', data: { 'data-work-outcome-tags': true } });
  const reviewStatus = createText(undefined, { as: 'span', variant: 'caption', data: { 'data-work-review-status': true }, children: '' });
  const answerSlot = createSlot();
  const errorSlot = createSlot();
  const artifactsSlot = createSlot();
  const progressSlot = createSlot();
  let progressHandle: ReturnType<typeof createProgressSection> | null = null;
  const reviewActions = createReviewActionsSlot(() => currentServices);
  const details = createDetailsSection(() => currentServices);

  const element = Stack({
    gap: 'md',
    data: { 'data-work-output': true },
    children: [Row({ justify: 'between', children: [Stack({ gap: 'xs', children: [titleSlot, tagsRow] }), reviewStatus.element] }), answerSlot, errorSlot, artifactsSlot, progressSlot, reviewActions.slot, details.slot],
  });

  const update = (next: Props): void => {
    currentServices = next.services;
    const { result, status } = next;
    renderResultHeaderContent(titleSlot, tagsRow, reviewStatus, result, status);
    const answer = result ? result.answer : '';
    const error = result ? result.error : '';
    setChildren(answerSlot, answer ? Text({ data: { 'data-work-answer': true }, children: answer }) : null);
    setChildren(errorSlot, error ? Text({ variant: 'subheading', data: { 'data-work-result-error': true }, children: error }) : null);
    renderResultArtifacts(artifactsSlot, result, () => currentServices);
    if (result && result.progress.visible) {
      if (!progressHandle) {
        progressHandle = createProgressSection(result.progress);
        setChildren(progressSlot, progressHandle.element);
      } else progressHandle.update(result.progress);
    } else if (progressHandle) {
      progressHandle = null;
      setChildren(progressSlot, null);
    }
    reviewActions.update(result);
    details.update(result);
  };

  update(initial);
  return { element, update };
}

/** The selected attempt's result: deliverables, outcome tags, review, activity and the audit details. */
export function AttemptResult(props: Props): HTMLElement {
  return createAttemptResult(props).element;
}
