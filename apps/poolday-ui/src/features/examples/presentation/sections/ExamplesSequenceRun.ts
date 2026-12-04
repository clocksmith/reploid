import { createSignal, createSlot, nextId, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  createActionList,
  createButton,
  createCard,
  createCodeBlock,
  createDataTable,
  createDisclosure,
  createFacts,
  createSingleChoice,
  createStatusLine,
  createText,
  createTextArea,
  createToggle,
  Disclosure,
  Row,
  Stack,
  Surface,
  Text,
} from '@reploid/poolday-ui';
import type { RunResultView, RunServices, RunSnapshot } from '../../domain/examples';
import { examples as t } from '../../../../l10n/examples';

/** Which contributor tabs were selected, matched, flagged or excluded, under which policy. */
function createContributorEvidence(scope: Scope, initial: NonNullable<RunResultView['contributors']>) {
  const summaryFacts = createFacts(scope, { items: initial.summary });
  const noteSlot = createSlot();
  const routeSlot = createSlot();
  const excludedSlot = createSlot();
  const tableSlot = createSlot();

  let noteText: ReturnType<typeof createText> | null = null;
  let routeFacts: ReturnType<typeof createFacts> | null = null;
  let excludedDisc: ReturnType<typeof createDisclosure> | null = null;
  let table: ReturnType<typeof createDataTable> | null = null;

  const element = Stack({
    gap: 'sm',
    data: { 'data-pool-run-evidence': true },
    children: [summaryFacts.element, noteSlot, routeSlot, excludedSlot, tableSlot],
  });

  const update = (contributors: NonNullable<RunResultView['contributors']>): void => {
    summaryFacts.update({ items: contributors.summary });
    if (contributors.note !== '') {
      if (!noteText) {
        noteText = createText(scope, { variant: 'caption', muted: true, children: contributors.note });
        setChildren(noteSlot, noteText.element);
      } else noteText.update({ variant: 'caption', muted: true, children: contributors.note });
    } else if (noteText) {
      noteText = null;
      setChildren(noteSlot, null);
    }

    if (contributors.route) {
      if (!routeFacts) {
        routeFacts = createFacts(scope, { items: contributors.route });
        setChildren(routeSlot, routeFacts.element);
      } else routeFacts.update({ items: contributors.route });
    } else if (routeFacts) {
      routeFacts = null;
      setChildren(routeSlot, null);
    }

    if (contributors.excluded.length > 0) {
      const items = contributors.excluded.map((line) => Text({ variant: 'small', mono: true, children: line }));
      if (!excludedDisc) {
        excludedDisc = createDisclosure({ summary: t.contributors.excluded, children: items });
        setChildren(excludedSlot, excludedDisc.element);
      } else excludedDisc.update({ summary: t.contributors.excluded, children: items });
    } else if (excludedDisc) {
      excludedDisc = null;
      setChildren(excludedSlot, null);
    }

    if (contributors.rows.length > 0) {
      const rows = contributors.rows.map((row) => [row.provider, row.reason ? `${row.status} · ${row.reason}` : row.status, row.tokens, row.output]);
      if (!table) {
        table = createDataTable({ label: t.contributors.tableLabel, columns: t.contributors.columns, rows });
        setChildren(tableSlot, table.element);
      } else table.update({ label: t.contributors.tableLabel, columns: t.contributors.columns, rows });
    } else if (table) {
      table = null;
      setChildren(tableSlot, null);
    }
  };

  update(initial);
  return { element, update };
}

function createEmbeddingCard(
  scope: Scope,
  initial: NonNullable<RunResultView['embedding']>,
  recordsHref: string,
  onCopy: () => Promise<string>,
) {
  const copyStatus = createSignal('');
  let currentEmb = initial;
  let currentCopy = onCopy;
  let currentHref = recordsHref;

  const meta = createText(scope, { variant: 'caption', muted: true, mono: true, data: { 'data-pool-embedding-meta': true }, children: initial.meta });
  const copyBtn = createButton({
    variant: 'quiet',
    label: t.embedding.copy,
    onPress: initial.permitted ? () => void currentCopy().then((msg) => copyStatus.set(msg)) : undefined,
    data: { 'data-pool-copy-embedding': true },
  });
  const recentBtn = createButton({ variant: 'quiet', label: t.embedding.recentJobs, href: recordsHref });
  const statusLine = createStatusLine({ data: { 'data-pool-embedding-copy-status': true }, children: copyStatus.get() || initial.withheld });

  scope.onCleanup(copyStatus.subscribe((val) => statusLine.update({ data: { 'data-pool-embedding-copy-status': true }, children: val || currentEmb.withheld })));

  const element = Surface({
    variant: 'card',
    data: { 'data-pool-embedding-outcome': true },
    children: createCard(undefined, {
      title: t.embedding.heading,
      status: t.embedding.kicker,
      children: [meta.element, Text({ variant: 'small', children: t.embedding.values }), Text({ variant: 'small', children: t.embedding.notDiagnosis }), Row({ gap: 'sm', children: [copyBtn.element, recentBtn.element] }), statusLine.element],
    }).element,
  });

  const update = (embedding: NonNullable<RunResultView['embedding']>, nextHref: string, nextOnCopy: () => Promise<string>): void => {
    currentEmb = embedding;
    currentHref = nextHref;
    currentCopy = nextOnCopy;
    meta.update({ variant: 'caption', muted: true, mono: true, data: { 'data-pool-embedding-meta': true }, children: embedding.meta });
    copyBtn.update({
      variant: 'quiet',
      label: t.embedding.copy,
      onPress: embedding.permitted ? () => void currentCopy().then((msg) => copyStatus.set(msg)) : undefined,
      data: { 'data-pool-copy-embedding': true },
    });
    recentBtn.update({ variant: 'quiet', label: t.embedding.recentJobs, href: currentHref });
    statusLine.update({ data: { 'data-pool-embedding-copy-status': true }, children: copyStatus.get() || embedding.withheld });
  };

  return { element, update };
}

function createRecoveryCard(initial: NonNullable<RunResultView['recovery']>, onRecover: (actionId: string) => void) {
  const detailsSlot = createSlot();
  const actions = createActionList({
    actions: initial.actions.map((action) => ({ ...action, data: { 'data-pool-recovery-action': action.id } })),
    onAction: onRecover,
  });
  const bodySlot = createSlot();
  setChildren(bodySlot, detailsSlot, actions.element);
  const card = createCard(undefined, {
    title: initial.title,
    data: { 'data-pool-run-recovery': initial.kind },
    children: bodySlot,
  });

  const update = (recovery: NonNullable<RunResultView['recovery']>, nextRecover: (actionId: string) => void): void => {
    card.update({ title: recovery.title, data: { 'data-pool-run-recovery': recovery.kind }, children: bodySlot });
    setChildren(
      detailsSlot,
      recovery.message !== '' ? Text({ children: recovery.message }) : null,
      recovery.details.map((line) => Text({ variant: 'small', muted: true, children: line })),
    );
    actions.update({
      actions: recovery.actions.map((action) => ({ ...action, data: { 'data-pool-recovery-action': action.id } })),
      onAction: nextRecover,
    });
  };

  update(initial, onRecover);
  return { element: card.element, update };
}

function createVectorSlot(scope: Scope) {
  const slot = createSlot();
  let meta: ReturnType<typeof createText> | null = null;
  let code: ReturnType<typeof createCodeBlock> | null = null;
  let disc: ReturnType<typeof createDisclosure> | null = null;

  const update = (embedding: RunResultView['embedding']): void => {
    if (!embedding?.permitted) {
      if (disc) {
        meta = null;
        code = null;
        disc = null;
        setChildren(slot, null);
      }
      return;
    }
    if (!disc) {
      meta = createText(scope, { variant: 'caption', children: embedding.detailMeta });
      code = createCodeBlock({ label: t.embedding.vectorLabel, data: { 'data-pool-embedding-vector': true }, children: embedding.vector });
      const body = createSlot();
      setChildren(body, meta.element, code.element);
      disc = createDisclosure({ summary: t.embedding.view, data: { 'data-pool-embedding-details': true }, children: body });
      setChildren(slot, disc.element);
    } else {
      meta?.update({ variant: 'caption', children: embedding.detailMeta });
      code?.update({ label: t.embedding.vectorLabel, data: { 'data-pool-embedding-vector': true }, children: embedding.vector });
    }
  };

  return { slot, update };
}

function createSummarySlot(scope: Scope) {
  const slot = createSlot();
  let facts: ReturnType<typeof createFacts> | null = null;
  return {
    slot,
    update(summary: RunResultView['summary']) {
      if (summary.length > 0) {
        if (!facts) {
          facts = createFacts(scope, { items: summary });
          setChildren(slot, Stack({ gap: 'xs', data: { 'data-pool-run-summary': true }, children: facts.element }));
        } else facts.update({ items: summary });
      } else if (facts) {
        facts = null;
        setChildren(slot, null);
      }
    },
  };
}

function syncOptionalSlot<T, H extends { readonly element: HTMLElement }>(
  slot: HTMLElement,
  ref: { current: H | null },
  data: T | null | undefined,
  create: (value: T) => H,
  update: (handle: H, value: T) => void,
): void {
  if (!data) {
    if (ref.current) {
      ref.current = null;
      setChildren(slot, null);
    }
    return;
  }
  if (!ref.current) {
    ref.current = create(data);
    setChildren(slot, ref.current.element);
  } else update(ref.current, data);
}

/** A run's result: its summary, the embedding outcome, the answer text, recovery choices, proof and the raw record. */
function createRunResult(
  scope: Scope,
  initial: RunResultView,
  recordsHref: string,
  onRecover: (actionId: string) => void,
  onCopy: () => Promise<string>,
) {
  const summary = createSummarySlot(scope);
  const embeddingSlot = createSlot();
  const outputCode = createCodeBlock({ label: t.run.output, data: { 'data-pool-run-stream': true }, children: initial.output });
  const recoverySlot = createSlot();
  const proofSlot = createSlot();
  const vector = createVectorSlot(scope);
  const rawCode = createCodeBlock({ label: t.run.raw, data: { 'data-pool-run-raw': true }, children: initial.raw });

  let embeddingHandle: ReturnType<typeof createEmbeddingCard> | null = null;
  let embeddingScope: Scope | null = null;
  const recoveryRef = { current: null as ReturnType<typeof createRecoveryCard> | null };
  const proofRef = { current: null as { readonly element: HTMLElement; readonly inner: ReturnType<typeof createContributorEvidence> } | null };

  const element = Stack({
    gap: 'md',
    children: [
      summary.slot,
      embeddingSlot,
      Stack({ gap: 'xs', children: [Text({ variant: 'small', muted: true, children: t.run.output }), outputCode.element] }),
      recoverySlot,
      proofSlot,
      vector.slot,
      Disclosure({ summary: t.run.raw, children: rawCode.element }),
    ],
  });

  const update = (result: RunResultView, nextHref: string, nextRecover: (id: string) => void, nextCopy: () => Promise<string>): void => {
    summary.update(result.summary);
    if (result.embedding) {
      if (!embeddingHandle) {
        embeddingScope = scope.child();
        embeddingHandle = createEmbeddingCard(embeddingScope, result.embedding, nextHref, nextCopy);
        setChildren(embeddingSlot, embeddingHandle.element);
      } else embeddingHandle.update(result.embedding, nextHref, nextCopy);
    } else if (embeddingHandle) {
      embeddingScope?.dispose();
      embeddingScope = null;
      embeddingHandle = null;
      setChildren(embeddingSlot, null);
    }
    outputCode.update({ label: t.run.output, data: { 'data-pool-run-stream': true }, children: result.output });
    syncOptionalSlot(recoverySlot, recoveryRef, result.recovery, (r) => createRecoveryCard(r, nextRecover), (h, r) => h.update(r, nextRecover));
    syncOptionalSlot(
      proofSlot,
      proofRef,
      result.contributors,
      (c) => {
        const inner = createContributorEvidence(scope, c);
        return { element: Disclosure({ summary: t.run.proof, children: inner.element }), inner };
      },
      (h, c) => h.inner.update(c),
    );
    vector.update(result.embedding);
    rawCode.update({ label: t.run.raw, data: { 'data-pool-run-raw': true }, children: result.raw });
  };

  update(initial, recordsHref, onRecover, onCopy);
  return { element, update };
}

function sequenceFormProps(view: RunSnapshot, getRun: () => RunServices) {
  return {
    model: { label: t.run.model, value: view.modelId, onChange: (v: string) => getRun().setModel(v), disabled: view.busy, options: view.models.map((m) => ({ value: m.value, title: m.label })), data: { 'data-pool-request-model': true } as const },
    sequence: {
      label: t.run.sequence,
      rows: 4,
      value: view.sequence,
      onChange: (v: string) => getRun().setSequence(v),
      placeholder: view.suggestion,
      disabled: view.busy,
      focusSignal: view.focusSequence,
      ...(view.feedback.invalid ? { error: view.feedback.message } : { hint: view.feedback.message }),
      data: { 'data-pool-sequence-input': true, 'data-pool-suggested-prompt': view.suggestion } as const,
    },
    count: { variant: 'small' as const, muted: true, data: { 'data-pool-sequence-count': true } as const, children: view.feedback.count },
    example: { variant: 'quiet' as const, label: t.run.useExample, onPress: view.busy ? undefined : () => getRun().useExample(), data: { 'data-pool-use-example': true } as const },
    policy: { label: t.run.verification, value: view.policyId, onChange: (v: string) => getRun().setPolicy(v), disabled: view.busy, options: view.policies.map((p) => ({ value: p.value, title: p.label, inputData: { 'data-pool-policy': p.value } })), data: { 'data-pool-request-policy': true } as const },
    submit: { variant: 'primary' as const, size: 'action' as const, label: t.run.submit, onPress: () => getRun().submit(), pending: view.busy, data: { 'data-pool-run-submit': true } as const },
    status: { data: { 'data-pool-run-status': true } as const, children: view.visual.message },
  };
}

function createSequenceForm(scope: Scope, initial: RunSnapshot, getRun: () => RunServices) {
  const heading = nextId('seq-run');
  const p = sequenceFormProps(initial, getRun);
  const modelChoice = createSingleChoice(p.model);
  const sequenceArea = createTextArea(p.sequence);
  const countText = createText(scope, p.count);
  const exampleBtn = createButton(p.example);
  const consentSlot = createSlot();
  let consentToggle: ReturnType<typeof createToggle> | null = null;
  let consentMode: 'saved' | 'toggle' | null = null;
  const packFacts = createFacts(scope, { items: initial.pack });
  const policyChoice = createSingleChoice(p.policy);
  const submitBtn = createButton(p.submit);
  const statusLine = createStatusLine(p.status);

  const element = Surface({
    as: 'section',
    labelledBy: heading,
    data: { 'data-pool-home-ask-form': true },
    children: Stack({
      gap: 'md',
      children: [
        Text({ variant: 'heading', as: 'h2', id: heading, children: t.run.heading }),
        modelChoice.element,
        sequenceArea.element,
        Row({ gap: 'sm', children: [countText.element, exampleBtn.element] }),
        consentSlot,
        Disclosure({ summary: t.run.options, children: [packFacts.element, policyChoice.element] }),
        Row({ gap: 'sm', children: [submitBtn.element, statusLine.element] }),
      ],
    }),
  });

  const update = (view: RunSnapshot): void => {
    const next = sequenceFormProps(view, getRun);
    modelChoice.update(next.model);
    sequenceArea.update(next.sequence);
    countText.update(next.count);
    exampleBtn.update(next.example);
    if (view.consentSaved && view.consent) {
      if (consentMode !== 'saved') {
        consentMode = 'saved';
        consentToggle = null;
        setChildren(consentSlot, Text({ variant: 'small', muted: true, data: { 'data-pool-sequence-consent-saved': true }, children: t.run.saved }));
      }
    } else {
      const cProps = { title: t.run.consent, checked: view.consent, onChange: (on: boolean) => getRun().setConsent(on), disabled: view.busy, controlData: { 'data-pool-sequence-public': true } as const };
      if (consentMode !== 'toggle' || !consentToggle) {
        consentMode = 'toggle';
        consentToggle = createToggle(cProps);
        setChildren(consentSlot, consentToggle.element);
      } else consentToggle.update(cProps);
    }
    packFacts.update({ items: view.pack });
    policyChoice.update(next.policy);
    submitBtn.update(next.submit);
    statusLine.update(next.status);
  };

  update(initial);
  return { element, update };
}

type SequenceRunProps = { readonly run: RunServices; readonly recordsHref: string; readonly onCopy: () => Promise<string> };

/** The protein-sequence run: model, the public sequence and its consent, verification, Run model and the result. */
export function createSequenceRun(scope: Scope, props: SequenceRunProps) {
  let current = props;
  const resultHeading = nextId('seq-result');
  const form = createSequenceForm(scope, current.run.getSnapshot(), () => current.run);
  const resultSlot = createSlot();
  let resultHandle: ReturnType<typeof createRunResult> | null = null;
  let resultScope: Scope | null = null;
  const element = Stack({ gap: 'md', children: [form.element, resultSlot] });

  const sync = (): void => {
    const view = current.run.getSnapshot();
    form.update(view);
    if (view.outputVisible && view.result) {
      if (!resultHandle) {
        resultScope = scope.child();
        resultHandle = createRunResult(resultScope, view.result, current.recordsHref, current.run.recover, current.onCopy);
        setChildren(
          resultSlot,
          Surface({
            as: 'section',
            labelledBy: resultHeading,
            data: { 'data-pool-run-output': true },
            children: Stack({ gap: 'md', children: [Text({ variant: 'subheading', as: 'h2', id: resultHeading, children: t.run.resultLabel }), resultHandle.element] }),
          }),
        );
      } else resultHandle.update(view.result, current.recordsHref, current.run.recover, current.onCopy);
    } else if (resultHandle) {
      resultScope?.dispose();
      resultScope = null;
      resultHandle = null;
      setChildren(resultSlot, null);
    }
  };

  let unsub = scope.subscribe(current.run.subscribe, sync);
  sync();

  return {
    element,
    update(next: SequenceRunProps) {
      const changedRun = next.run !== current.run;
      current = next;
      if (changedRun) {
        unsub();
        unsub = scope.subscribe(current.run.subscribe, sync);
      }
      sync();
    },
  };
}

/** The protein-sequence run: model, the public sequence and its consent, verification, Run model and the result. */
export function SequenceRun(props: SequenceRunProps, scope: Scope): HTMLElement {
  return createSequenceRun(scope, props).element;
}
