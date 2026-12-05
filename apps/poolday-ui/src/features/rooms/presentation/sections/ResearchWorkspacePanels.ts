import { createSlot, keyedList, setChildren, type DomChild, type KeyedRow, type Scope } from '@reploid/poolday-dom';
import {
  Badge,
  Button,
  CodeBlock,
  createBadge,
  createButton,
  createDisclosure,
  createField,
  createMultiChoice,
  createSingleChoice,
  createStatusLine,
  createText,
  createTextArea,
  createToggle,
  Disclosure,
  Facts,
  List,
  ListItem,
  Notice,
  Row,
  Stack,
  Surface,
  Text,
} from '@reploid/poolday-ui';
import type { FormItem, FormValue, LifecycleForm, RecordEntry, RoomServices, RoomSnapshot } from '../../domain/rooms';
import { rooms as t } from '../../../../l10n/rooms';

type Props = { readonly view: RoomSnapshot; readonly services: RoomServices };
type Data = Record<`data-${string}`, string | boolean>;
type IndexedFormItem = { readonly key: string; readonly item: FormItem };

/** Shared room/workspace section header: kicker, heading, and optional badge or count. */
export function createSectionHeader({
  kicker,
  title,
  as = 'h2',
  anchor,
  badge,
  badgeData,
}: {
  readonly kicker: string;
  readonly title: string;
  readonly as?: 'h2' | 'h3';
  readonly anchor?: string;
  readonly badge?: string;
  readonly badgeData?: Data;
}) {
  const badgeHandle = badge !== undefined ? createBadge({ data: badgeData, children: badge }) : null;
  const element = Row({
    justify: 'between',
    children: [
      Stack({ gap: 'xs', children: [Text({ variant: 'label', muted: true, children: kicker }), Text({ variant: 'subheading', as, ...(anchor ? { id: anchor } : {}), children: title })] }),
      badgeHandle ? badgeHandle.element : null,
    ],
  });
  return {
    element,
    updateBadge(nextBadge: string) {
      badgeHandle?.update({ data: badgeData, children: nextBadge });
    },
  };
}

/** A workspace panel: its kicker and heading over its body, as the vanilla research panels were laid out. */
export function Panel({
  kicker,
  title,
  anchor,
  count,
  children,
  data,
}: {
  readonly kicker: string;
  readonly title: string;
  readonly anchor?: string;
  readonly count?: number;
  readonly children: DomChild;
  readonly data?: Data;
}): HTMLElement {
  const header = createSectionHeader({
    kicker,
    title,
    as: 'h3',
    anchor,
    badge: count !== undefined ? t.count(count) : undefined,
  });
  return Surface({
    as: 'section',
    data,
    children: Stack({ gap: 'sm', children: [header.element, children] }),
  });
}

export const Caption = ({ children }: { readonly children: DomChild }): HTMLElement =>
  Text({ variant: 'caption', muted: true, children });

/** One signed record: its label, author and review state, what it states, and its consent-aware technical evidence. */
export function RecordCard({ record }: { readonly record: RecordEntry }): HTMLElement {
  return Stack({
    gap: 'xs',
    data: { 'data-research-record': record.hash, 'data-research-kind': record.kind, 'data-research-invalidated': record.invalidated },
    children: [
      Text({ variant: 'label', muted: true, children: record.kind }),
      Text({ as: 'strong', children: record.label }),
      Text({ variant: 'small', muted: true, children: record.meta }),
      record.sequence
        ? 'value' in record.sequence
          ? CodeBlock({ data: { 'data-research-sequence': true }, children: record.sequence.value })
          : Text({ variant: 'caption', muted: true, data: { 'data-research-sequence-withheld': true }, children: record.sequence.withheld })
        : null,
      ...record.lines.map((line) => Text({ variant: 'small', children: line })),
      record.links.length > 0 ? Row({ gap: 'sm', children: record.links.map((link) => Button({ variant: 'quiet', label: link.label, href: link.url, external: true })) }) : null,
      record.summary ? [Text({ variant: 'small', children: record.summary.text }), Caption({ children: record.summary.detail })] : null,
      Disclosure({ summary: t.technical, quiet: true, children: [Facts({ items: record.technical }), record.technicalNote !== '' ? Caption({ children: record.technicalNote }) : null] }),
    ],
  });
}

const fieldData = (name: string, hook?: string): Data => ({ 'data-research-field': name, ...(hook ? { [hook]: true } : {}) });

const formItemKey = (item: FormItem, index: number): string => {
  if ('name' in item) return `${item.k}:${item.name}`;
  if (item.k === 'group') return `group:${item.hook || item.legend || index}`;
  return `note:${index}`;
};

const indexFormItems = (items: ReadonlyArray<FormItem>): IndexedFormItem[] => items.map((item, index) => ({ key: formItemKey(item, index), item }));

function createGroupControlRow(scope: Scope, action: string, initial: Extract<FormItem, { readonly k: 'group' }>, getServices: () => RoomServices): KeyedRow<IndexedFormItem> {
  const legendSlot = createSlot();
  const itemsSlot = Stack({ gap: 'sm' });
  const stack = Stack({ gap: 'sm', data: initial.hook ? ({ [initial.hook]: true } as Data) : { 'data-research-group': initial.legend }, children: [legendSlot, itemsSlot] });
  const list = keyedList<IndexedFormItem>(itemsSlot, (e) => e.key, (e) => {
    const rowScope = scope.child();
    const row = createFormControlRow(rowScope, action, e.item, getServices);
    return {
      element: row.element,
      update: row.update,
      dispose: () => {
        row.dispose?.();
        rowScope.dispose();
      },
    };
  });
  scope.onCleanup(() => list.dispose());

  const update = (entry: IndexedFormItem): void => {
    const item = entry.item;
    if (item.k !== 'group') return;
    setChildren(legendSlot, item.legend !== '' ? Text({ variant: 'label', muted: true, children: item.legend }) : null);
    list.update(indexFormItems(item.items));
  };

  update({ key: '', item: initial });
  return { element: stack, update };
}

function fieldControlProps(item: Extract<FormItem, { readonly k: 'text' | 'url' | 'number' }>, set: (name: string, v: FormValue) => void) {
  return {
    type: item.k,
    label: item.label,
    value: item.value,
    required: item.required,
    disabled: item.disabled,
    readOnly: item.readOnly === true,
    placeholder: item.placeholder ?? '',
    ...(item.min !== undefined ? { min: item.min } : {}),
    ...(item.max !== undefined ? { max: item.max } : {}),
    onChange: (v: string) => set(item.name, v),
    data: fieldData(item.name, item.hook),
  };
}

function createLeafControlRow(action: string, initial: Exclude<FormItem, { readonly k: 'note' | 'group' }>, getServices: () => RoomServices): KeyedRow<IndexedFormItem> {
  const set = (name: string, value: FormValue) => getServices().setLifecycleValue(action, name, value);
  const data = fieldData(initial.name, initial.hook);

  if (initial.k === 'select') {
    const h = createSingleChoice({ label: initial.label, value: initial.value === '' ? null : initial.value, options: initial.options, disabled: initial.disabled, onChange: (v) => set(initial.name, v), data });
    return { element: h.element, update: ({ item }) => item.k === 'select' && h.update({ label: item.label, value: item.value === '' ? null : item.value, options: item.options, disabled: item.disabled, onChange: (v) => set(item.name, v), data: fieldData(item.name, item.hook) }) };
  }
  if (initial.k === 'multi') {
    const h = createMultiChoice({ label: initial.label, values: initial.value, options: initial.options, onChange: (v) => set(initial.name, v), data });
    return { element: h.element, update: ({ item }) => item.k === 'multi' && h.update({ label: item.label, values: item.value, options: item.options, onChange: (v) => set(item.name, v), data: fieldData(item.name, item.hook) }) };
  }
  if (initial.k === 'check') {
    const h = createToggle({ title: initial.label, checked: initial.value, disabled: initial.disabled, onChange: (v) => set(initial.name, v), controlData: data });
    return { element: h.element, update: ({ item }) => item.k === 'check' && h.update({ title: item.label, checked: item.value, disabled: item.disabled, onChange: (v) => set(item.name, v), controlData: fieldData(item.name, item.hook) }) };
  }
  if (initial.k === 'textarea') {
    const h = createTextArea({ label: initial.label, rows: initial.rows, value: initial.value, required: initial.required, disabled: initial.disabled, placeholder: initial.placeholder ?? '', onChange: (v) => set(initial.name, v), data });
    return { element: h.element, update: ({ item }) => item.k === 'textarea' && h.update({ label: item.label, rows: item.rows, value: item.value, required: item.required, disabled: item.disabled, placeholder: item.placeholder ?? '', onChange: (v) => set(item.name, v), data: fieldData(item.name, item.hook) }) };
  }
  const h = createField(fieldControlProps(initial, set));
  return { element: h.element, update: ({ item }) => (item.k === 'text' || item.k === 'url' || item.k === 'number') && h.update(fieldControlProps(item, set)) };
}

/** One lifecycle form control, chosen by the decision it asks for: one of a set, several, on/off, or text. */
function createFormControlRow(scope: Scope, action: string, initial: FormItem, getServices: () => RoomServices): KeyedRow<IndexedFormItem> {
  if (initial.k === 'note') {
    const note = createText(scope, { variant: 'caption', muted: true, children: initial.text });
    return { element: note.element, update: ({ item }) => item.k === 'note' && note.update({ variant: 'caption', muted: true, children: item.text }) };
  }
  if (initial.k === 'group') return createGroupControlRow(scope, action, initial, getServices);
  return createLeafControlRow(action, initial, getServices);
}

function sameLifecycleForm(prev: LifecycleForm | null, next: LifecycleForm): boolean {
  return Boolean(
    prev &&
      prev.action === next.action &&
      prev.items === next.items &&
      prev.ready === next.ready &&
      prev.pending === next.pending &&
      prev.error === next.error &&
      prev.submit === next.submit &&
      prev.quiet === next.quiet,
  );
}

/** A lifecycle form: its fields, the signing button (unavailable until its records exist) and what went wrong. */
export function createLifecycleFormView(scope: Scope, initial: { readonly form: LifecycleForm; readonly services: RoomServices }) {
  let currentServices = initial.services;
  let prevForm: LifecycleForm | null = null;
  const itemsSlot = createSlot();
  const itemsList = keyedList<IndexedFormItem>(itemsSlot, (e) => e.key, (e) => createFormControlRow(scope, initial.form.action, e.item, () => currentServices));
  scope.onCleanup(() => itemsList.dispose());

  const submitBtn = createButton({ variant: initial.form.quiet ? 'quiet' : 'primary', label: initial.form.submit, disabled: !initial.form.ready, pending: initial.form.pending, pendingLabel: t.signingLifecycle, onPress: () => void currentServices.submitLifecycle(initial.form.action), data: { 'data-research-lifecycle-submit': initial.form.action } });
  const errorSlot = createSlot();
  const body = Stack({ gap: 'sm', data: { 'data-research-lifecycle-form': true, 'data-research-action': initial.form.action }, children: [itemsSlot, Row({ children: submitBtn.element }), errorSlot] });
  const element = initial.form.summary
    ? createDisclosure({ summary: initial.form.summary, quiet: true, data: { 'data-research-lifecycle-disclosure': initial.form.action }, children: body }).element
    : body;

  const update = (next: { readonly form: LifecycleForm; readonly services: RoomServices }): void => {
    currentServices = next.services;
    const { form } = next;
    if (sameLifecycleForm(prevForm, form)) return;
    prevForm = form;
    itemsList.update(indexFormItems(form.items));
    submitBtn.update({ variant: form.quiet ? 'quiet' : 'primary', label: form.submit, disabled: !form.ready, pending: form.pending, pendingLabel: t.signingLifecycle, onPress: () => void currentServices.submitLifecycle(form.action), data: { 'data-research-lifecycle-submit': form.action } });
    setChildren(errorSlot, form.error !== '' ? Notice({ tone: 'error', data: { 'data-research-lifecycle-status': form.action }, children: form.error }) : null);
  };

  update(initial);
  return { element, update };
}

function reviewInputProps(r: RoomSnapshot['workspace']['review'], getServices: () => RoomServices) {
  return {
    reason: { label: t.reason, rows: 4, required: true, value: r.text, placeholder: t.reasonPlaceholder, onChange: (v: string) => getServices().setReview('text', v), data: { 'data-research-field': 'text' } as const },
    confidence: { type: 'number' as const, label: t.confidence, required: true, min: 0, max: 1, value: r.confidence, onChange: (v: string) => getServices().setReview('confidence', v), data: { 'data-research-field': 'confidence' } as const },
    evidenceUrl: { type: 'url' as const, label: t.evidenceUrl, value: r.evidenceUrl, placeholder: 'https://', onChange: (v: string) => getServices().setReview('evidenceUrl', v), data: { 'data-research-field': 'evidenceUrl' } as const },
    status: { data: { 'data-research-review-status': true } as const, children: r.status },
  };
}

function syncReviewChoice(
  slot: HTMLElement,
  ref: { current: ReturnType<typeof createSingleChoice> | null },
  props: Parameters<typeof createSingleChoice>[0] | null,
  emptyNode: HTMLElement | null,
): void {
  if (!props) {
    ref.current = null;
    setChildren(slot, emptyNode);
    return;
  }
  if (!ref.current) {
    ref.current = createSingleChoice(props);
    setChildren(slot, ref.current.element);
  } else ref.current.update(props);
}

/** The review form: the evidence to review with its question context, the signed decision and its reason. */
export function createReviewPanel(initial: Props) {
  let currentServices = initial.services;
  const p = reviewInputProps(initial.view.workspace.review, () => currentServices);
  const targetsSlot = createSlot();
  const targetRef = { current: null as ReturnType<typeof createSingleChoice> | null };
  const contextSlot = createSlot();
  const detSlot = createSlot();
  const detRef = { current: null as ReturnType<typeof createSingleChoice> | null };
  const reasonArea = createTextArea(p.reason);
  const confidenceField = createField(p.confidence);
  const evidenceUrlField = createField(p.evidenceUrl);
  const actionsRow = Row({ gap: 'sm' });
  const statusLine = createStatusLine(p.status);

  const element = Panel({
    kicker: t.reviewKicker,
    title: t.reviewTitle,
    anchor: 'pool-room-review',
    data: { 'data-pool-room-panel-target': 'review', 'data-pool-room-review': true },
    children: Stack({
      gap: 'sm',
      data: { 'data-research-review-form': true },
      children: [targetsSlot, contextSlot, detSlot, reasonArea.element, confidenceField.element, evidenceUrlField.element, actionsRow, Caption({ children: t.reviewNote }), statusLine.element],
    }),
  });

  const update = (next: Props): void => {
    currentServices = next.services;
    const r = next.view.workspace.review;
    const np = reviewInputProps(r, () => currentServices);
    syncReviewChoice(targetsSlot, targetRef, r.targets.length ? { label: t.reviewTarget, value: r.target || null, options: r.targets, onChange: (v) => currentServices.setReview('target', v), data: { 'data-research-field': 'targetHash' } } : null, Caption({ children: t.noReviewTarget }));
    setChildren(contextSlot, r.context ? Stack({ gap: 'xs', data: { 'data-research-review-context': r.context.hash }, children: [Text({ as: 'strong', children: r.context.title }), Text({ variant: 'small', muted: true, children: r.context.meta }), Facts({ items: r.context.facts }), Caption({ children: r.context.note })] }) : null);
    syncReviewChoice(detSlot, detRef, r.requiresContext ? { label: t.contextRelevance, value: r.contextDetermination || null, options: r.determinations, onChange: (v) => currentServices.setReview('contextDetermination', v), data: { 'data-research-field': 'contextDetermination', 'data-research-context-assessment-fields': true } } : null, null);
    reasonArea.update(np.reason);
    confidenceField.update(np.confidence);
    evidenceUrlField.update(np.evidenceUrl);
    setChildren(actionsRow, r.actions.map((a, i) => Button({ variant: i === 0 ? 'primary' : 'quiet', label: a.title, disabled: !r.target, pending: a.pending, pendingLabel: a.pendingLabel, onPress: () => void currentServices.submitReview(a.value), data: { 'data-research-review-action': a.value } })));
    statusLine.update(np.status);
  };

  update(initial);
  return { element, update };
}

function renderCandidateCards(candidates: RoomSnapshot['workspace']['nextWork']['candidates'], getServices: () => RoomServices) {
  if (!candidates.length) return Caption({ children: t.noCandidates });
  return candidates.map((c) =>
    Stack({
      gap: 'xs',
      data: { 'data-research-candidate-action': c.hash },
      children: [
        Text({ as: 'strong', children: c.title }),
        Text({ variant: 'small', children: c.rationale }),
        Caption({ children: c.meta }),
        c.approved
          ? createBadge({ data: { 'data-research-candidate-approved': true }, children: t.independentlyApproved }).element
          : Row({ children: Button({ label: t.approveContract, pending: c.pending, pendingLabel: t.signing, onPress: () => void getServices().approveCandidate(c.hash, c.contractHash), data: { 'data-research-approve-candidate': c.hash, 'data-research-candidate-contract': c.contractHash } }) }),
        c.error !== '' ? Notice({ tone: 'error', children: c.error }) : null,
        Disclosure({ summary: t.rawEvidence, quiet: true, children: [Facts({ items: c.facts }), Text({ variant: 'small', children: t.predicted(c.predicted) }), Text({ variant: 'small', children: t.falsified(c.falsifiers) }), Caption({ children: t.assumptions(c.assumptions) })] }),
      ],
    }),
  );
}

function renderTaskCards(tasks: RoomSnapshot['workspace']['nextWork']['tasks'], getServices: () => RoomServices) {
  if (!tasks.length) return Caption({ children: t.noTasks });
  return tasks.map((task) =>
    Stack({
      gap: 'xs',
      data: { 'data-research-task': task.id },
      children: [
        Text({ as: 'strong', children: task.title }),
        Text({ variant: 'small', children: task.reason }),
        Caption({ children: task.meta }),
        task.approved
          ? createBadge({ data: { 'data-research-task-approved': true }, children: t.approved }).element
          : Row({ children: Button({ label: t.approve, pending: task.pending, pendingLabel: t.signing, onPress: () => void getServices().approveTask(task.id, task.targetHash), data: { 'data-research-approve-task': task.id, 'data-research-task-target': task.targetHash } }) }),
        task.error !== '' ? Notice({ tone: 'error', children: task.error }) : null,
      ],
    }),
  );
}

/** The governed next work: admitted candidate actions with their exact contracts, and the projected follow-up tasks. */
export function createNextWorkPanel(initial: Props) {
  let currentServices = initial.services;
  const candidatesStack = Stack({ gap: 'md', data: { 'data-research-candidate-actions': true } });
  const rejectedSlot = createSlot();
  const projectionSlot = createSlot();
  const tasksStack = Stack({ gap: 'sm', data: { 'data-research-tasks': true } });
  const policyText = createText(undefined, { variant: 'caption', muted: true, children: t.taskPolicy(initial.view.workspace.nextWork.taskPolicy) });

  const element = Panel({
    kicker: t.nextKicker,
    title: t.nextTitle,
    data: { 'data-research-next-work': true },
    children: [candidatesStack, rejectedSlot, projectionSlot, Text({ variant: 'label', as: 'h3', muted: true, children: t.suggestions }), tasksStack, policyText.element],
  });

  const update = (nextProps: Props): void => {
    currentServices = nextProps.services;
    const next = nextProps.view.workspace.nextWork;
    setChildren(candidatesStack, renderCandidateCards(next.candidates, () => currentServices));
    setChildren(
      rejectedSlot,
      next.rejected.length > 0
        ? Disclosure({ summary: t.rejectedActions(next.rejected.length), quiet: true, data: { 'data-research-rejected-candidate-actions': true }, children: List({ children: next.rejected.map((e) => ListItem({ title: e.title, status: `${e.detail} ${e.meta}`, trailing: Badge({ children: t.rejected }) })) }) })
        : null,
    );
    setChildren(projectionSlot, Disclosure({ summary: t.projection, quiet: true, children: [Facts({ items: next.policy }), Caption({ children: t.projectionNote })] }));
    setChildren(tasksStack, renderTaskCards(next.tasks, () => currentServices));
    policyText.update({ variant: 'caption', muted: true, children: t.taskPolicy(next.taskPolicy) });
  };

  update(initial);
  return { element, update };
}
