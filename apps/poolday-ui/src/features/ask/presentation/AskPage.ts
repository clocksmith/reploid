import { createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  createActionList,
  createBadge,
  createButton,
  createCodeBlock,
  createDataTable,
  createDisclosure,
  createFacts,
  createSingleChoice,
  createStats,
  createStatusLine,
  createText,
  createTextArea,
  createToggle,
  Disclosure,
  Page,
  Row,
  Section,
  Stack,
  Surface,
  Text,
} from '@reploid/poolday-ui';
import { askStrings as t } from '../../../l10n/ask';
import type { AskServices, AskSnapshot, ContributionView, RunRecovery, RunResultView } from '../domain/ask';

type Props = { readonly services: AskServices };

function syncOptionalText(
  slot: HTMLElement,
  handleRef: { current: ReturnType<typeof createText> | null },
  value: string,
  variant: 'subheading' | 'small',
): void {
  if (!value) {
    handleRef.current = null;
    setChildren(slot, null);
    return;
  }
  const nextProps = { variant, as: variant === 'subheading' ? ('h3' as const) : ('p' as const), children: value };
  if (!handleRef.current) {
    handleRef.current = createText(undefined, nextProps);
    setChildren(slot, handleRef.current.element);
  } else {
    handleRef.current.update(nextProps);
  }
}

/** The recovery a result asks the person to act on: retry, run here, invite a contributor, or discard. */
function createRecovery(initial: RunRecovery, onAction: (id: string) => void) {
  const titleRef = { current: null as ReturnType<typeof createText> | null };
  const messageRef = { current: null as ReturnType<typeof createText> | null };
  const titleSlot = createSlot();
  const messageSlot = createSlot();
  const detailsSlot = createSlot();
  const actions = createActionList({
    actions: initial.actions.map((action) => ({ ...action, data: { 'data-pool-run-recovery-action': action.id } })),
    onAction,
  });
  const element = Surface({
    variant: 'raised',
    as: 'section',
    data: { 'data-pool-run-result-recovery': true, 'data-pool-run-recovery-kind': initial.kind },
    children: Stack({ gap: 'sm', children: [titleSlot, messageSlot, detailsSlot, actions.element] }),
  });

  const update = (recovery: RunRecovery, nextOnAction: (id: string) => void): void => {
    element.dataset.poolRunRecoveryKind = recovery.kind;
    syncOptionalText(titleSlot, titleRef, recovery.title, 'subheading');
    syncOptionalText(messageSlot, messageRef, recovery.message, 'small');
    setChildren(detailsSlot, recovery.details.map((detail) => Text({ variant: 'small', muted: true, children: detail })));
    actions.update({
      actions: recovery.actions.map((action) => ({ ...action, data: { 'data-pool-run-recovery-action': action.id } })),
      onAction: nextOnAction,
    });
  };

  update(initial, onAction);
  return { element, update };
}

/** Which contributor tabs answered, matched or were excluded, under which policy. */
function createProof(scope: Scope, initial: ContributionView) {
  const summaryFacts = createFacts(scope, { items: initial.summary });
  const routeSlot = createSlot();
  const excludedSlot = createSlot();
  const detailSlot = createSlot();
  const bodySlot = createSlot();
  setChildren(bodySlot, summaryFacts.element, routeSlot, excludedSlot, detailSlot);

  let routeFacts: ReturnType<typeof createFacts> | null = null;
  let excludedDisc: ReturnType<typeof createDisclosure> | null = null;
  let noteText: ReturnType<typeof createText> | null = null;
  let table: ReturnType<typeof createDataTable> | null = null;

  const disclosure = createDisclosure({
    summary: t.proof,
    data: { 'data-pool-run-result-evidence': true },
    children: bodySlot,
  });

  const update = (contribution: ContributionView): void => {
    summaryFacts.update({ items: contribution.summary });
    if (contribution.route) {
      if (!routeFacts) {
        routeFacts = createFacts(scope, { items: contribution.route });
        setChildren(routeSlot, routeFacts.element);
      } else routeFacts.update({ items: contribution.route });
    } else if (routeFacts) {
      routeFacts = null;
      setChildren(routeSlot, null);
    }
    if (contribution.rejected.length > 0) {
      const items = contribution.rejected.map((row) => Text({ variant: 'small', children: `${row.providerId}: ${row.reasons}` }));
      if (!excludedDisc) {
        excludedDisc = createDisclosure({ summary: t.excluded, quiet: true, children: items });
        setChildren(excludedSlot, excludedDisc.element);
      } else excludedDisc.update({ summary: t.excluded, quiet: true, children: items });
    } else if (excludedDisc) {
      excludedDisc = null;
      setChildren(excludedSlot, null);
    }
    if (contribution.local || contribution.rows.length === 0) {
      table = null;
      if (!noteText) {
        noteText = createText(scope, { variant: 'caption', children: contribution.note });
        setChildren(detailSlot, noteText.element);
      } else noteText.update({ variant: 'caption', children: contribution.note });
    } else {
      noteText = null;
      const rows = contribution.rows.map((row) => [row.providerId, row.status, row.tokens, row.output]);
      if (!table) {
        table = createDataTable({ label: t.contributors, columns: t.contributorColumns, rows });
        setChildren(detailSlot, table.element);
      } else table.update({ label: t.contributors, columns: t.contributorColumns, rows });
    }
  };

  update(initial);
  return { element: disclosure.element, update };
}

function createEmbeddingOutcome(initial: NonNullable<RunResultView['embedding']>, snapshot: AskSnapshot, services: AskServices) {
  const outcomeMeta = createText(undefined, { variant: 'caption', muted: true, mono: true, children: initial.outcomeMeta });
  const copyBtn = createButton({
    label: t.copyVector,
    variant: 'quiet',
    onPress: initial.permitted ? services.copyEmbedding : undefined,
    data: { 'data-pool-copy-embedding': true },
  });
  const recordsBtn = createButton({ label: t.recentJobs, variant: 'quiet', href: snapshot.room.recordsHref });
  const copyStatus = createStatusLine({
    data: { 'data-pool-embedding-copy-status': true },
    children: snapshot.copyStatus || initial.withheld,
  });
  const element = Surface({
    variant: 'raised',
    as: 'section',
    data: { 'data-pool-run-result-embedding-outcome': true },
    children: Stack({
      gap: 'sm',
      children: [
        Text({ variant: 'label', muted: true, children: t.embeddingKicker }),
        Text({ variant: 'subheading', as: 'h3', children: t.embeddingReady }),
        outcomeMeta.element,
        Text({ variant: 'small', children: t.embeddingValues }),
        Text({ variant: 'small', children: t.embeddingLimit }),
        Row({ children: [copyBtn.element, recordsBtn.element] }),
        copyStatus.element,
      ],
    }),
  });

  const update = (embedding: NonNullable<RunResultView['embedding']>, nextSnap: AskSnapshot, nextSvc: AskServices): void => {
    outcomeMeta.update({ variant: 'caption', muted: true, mono: true, children: embedding.outcomeMeta });
    copyBtn.update({
      label: t.copyVector,
      variant: 'quiet',
      onPress: embedding.permitted ? nextSvc.copyEmbedding : undefined,
      data: { 'data-pool-copy-embedding': true },
    });
    recordsBtn.update({ label: t.recentJobs, variant: 'quiet', href: nextSnap.room.recordsHref });
    copyStatus.update({ data: { 'data-pool-embedding-copy-status': true }, children: nextSnap.copyStatus || embedding.withheld });
  };

  return { element, update };
}

function createVectorDetailsSlot(scope: Scope) {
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
      meta = createText(scope, { variant: 'caption', children: embedding.meta });
      code = createCodeBlock({ label: t.vectorLabel, data: { 'data-pool-run-result-embedding': true }, children: embedding.vector });
      const body = createSlot();
      setChildren(body, meta.element, code.element);
      disc = createDisclosure({ summary: t.viewVector, data: { 'data-pool-run-result-embedding-details': true }, children: body });
      setChildren(slot, disc.element);
    } else {
      meta?.update({ variant: 'caption', children: embedding.meta });
      code?.update({ label: t.vectorLabel, data: { 'data-pool-run-result-embedding': true }, children: embedding.vector });
    }
  };

  return { slot, update };
}

function createSummaryStatsSlot() {
  const slot = createSlot();
  let stats: ReturnType<typeof createStats> | null = null;
  return {
    slot,
    update(summary: RunResultView['summary']) {
      if (summary.length > 0) {
        if (!stats) {
          stats = createStats({ label: t.result, items: summary, data: { 'data-pool-run-result-summary': true } });
          setChildren(slot, stats.element);
        } else stats.update({ label: t.result, items: summary, data: { 'data-pool-run-result-summary': true } });
      } else if (stats) {
        stats = null;
        setChildren(slot, null);
      }
    },
  };
}

/** The run's output: its summary, the embedding outcome, the answer or the recovery card, the proof and the raw record. */
function createRunOutput(scope: Scope, initial: AskSnapshot, services: AskServices) {
  const summaryStats = createSummaryStatsSlot();
  const embeddingSlot = createSlot();
  const answerSlot = createSlot();
  const recoverySlot = createSlot();
  const vectorDetails = createVectorDetailsSlot(scope);
  let embeddingHandle: ReturnType<typeof createEmbeddingOutcome> | null = null;
  const answerCode = createCodeBlock({ label: t.result, data: { 'data-pool-run-result-stream': true }, children: initial.result.output });
  const answerStack = Stack({
    gap: 'xs',
    data: { 'data-pool-run-answer': true },
    children: [Text({ variant: 'label', muted: true, children: t.result }), answerCode.element],
  });
  let answerShown = false;
  let recoveryHandle: ReturnType<typeof createRecovery> | null = null;
  const proof = createProof(scope, initial.result.contribution);
  const rawCode = createCodeBlock({ label: t.rawResult, data: { 'data-pool-run-result-raw': true }, children: initial.result.raw });
  const rawDisc = Disclosure({ summary: t.rawResult, data: { 'data-pool-raw-details': true }, children: rawCode.element });

  const element = Section({
    title: t.output,
    data: { 'data-pool-run-output': true },
    children: Stack({
      gap: 'md',
      children: [summaryStats.slot, embeddingSlot, answerSlot, recoverySlot, proof.element, vectorDetails.slot, rawDisc],
    }),
  });

  const update = (snapshot: AskSnapshot, nextServices: AskServices): void => {
    const { result } = snapshot;
    summaryStats.update(result.summary);
    if (result.embedding) {
      if (!embeddingHandle) {
        embeddingHandle = createEmbeddingOutcome(result.embedding, snapshot, nextServices);
        setChildren(embeddingSlot, embeddingHandle.element);
      } else embeddingHandle.update(result.embedding, snapshot, nextServices);
    } else if (embeddingHandle) {
      embeddingHandle = null;
      setChildren(embeddingSlot, null);
    }
    answerCode.update({ label: t.result, data: { 'data-pool-run-result-stream': true }, children: result.output });
    if (!result.answerHidden && !answerShown) {
      answerShown = true;
      setChildren(answerSlot, answerStack);
    } else if (result.answerHidden && answerShown) {
      answerShown = false;
      setChildren(answerSlot, null);
    }
    if (result.recovery) {
      if (!recoveryHandle) {
        recoveryHandle = createRecovery(result.recovery, nextServices.recover);
        setChildren(recoverySlot, recoveryHandle.element);
      } else recoveryHandle.update(result.recovery, nextServices.recover);
    } else if (recoveryHandle) {
      recoveryHandle = null;
      setChildren(recoverySlot, null);
    }
    proof.update(result.contribution);
    vectorDetails.update(result.embedding);
    rawCode.update({ label: t.rawResult, data: { 'data-pool-run-result-raw': true }, children: result.raw });
  };

  update(initial, services);
  return { element, update };
}

function askFormProps(snapshot: AskSnapshot, getServices: () => AskServices) {
  const { form, run } = snapshot;
  const locked = !snapshot.canRequest;
  return {
    prompt: {
      label: t.sequence,
      labelHidden: true,
      rows: 6,
      value: form.prompt,
      onChange: (value: string) => getServices().setPrompt(value),
      disabled: locked,
      data: { 'data-pool-run-prompt': true } as const,
    },
    model: {
      label: t.model,
      value: form.modelId,
      options: snapshot.models,
      onChange: (value: string) => getServices().setModel(value),
      disabled: locked,
      data: { 'data-pool-run-model': true } as const,
    },
    consent: {
      title: t.sequencePublic,
      checked: form.sequencePublic,
      onChange: (on: boolean) => getServices().setSequencePublic(on),
      disabled: locked,
      controlData: { 'data-pool-run-sequence-public': true } as const,
    },
    policy: {
      label: t.verification,
      value: form.policyId,
      options: snapshot.policies,
      onChange: (value: string) => getServices().setPolicy(value),
      disabled: locked,
      data: { 'data-pool-run-policy': true } as const,
    },
    submit: {
      label: t.run,
      variant: 'primary' as const,
      size: 'action' as const,
      onPress: locked || snapshot.busy ? undefined : () => getServices().run(),
      data: { 'data-pool-run-submit': true } as const,
    },
    status: { data: { 'data-pool-run-status': true } as const, children: run.message },
  };
}

function createAskFormSection(scope: Scope, initial: AskSnapshot, getServices: () => AskServices) {
  const p = askFormProps(initial, getServices);
  const promptField = createTextArea(p.prompt);
  const modelChoice = createSingleChoice(p.model);
  const workloadBadge = createBadge({ data: { 'data-pool-run-workload': true }, children: initial.workload });
  const facts = createFacts(scope, { items: initial.facts });
  const consentToggle = createToggle(p.consent);
  const policyChoice = createSingleChoice(p.policy);
  const runStatus = createStatusLine(p.status);
  const runButton = createButton(p.submit);

  const element = Section({
    title: t.sequence,
    children: Stack({
      gap: 'md',
      children: [
        promptField.element,
        Row({ children: [modelChoice.element, workloadBadge.element] }),
        Disclosure({ summary: t.modelDetails, data: { 'data-pool-pack-summary': true }, children: facts.element }),
        Stack({
          gap: 'xs',
          children: [Text({ variant: 'small', muted: true, children: t.disclosure }), consentToggle.element, Text({ variant: 'caption', children: t.sequenceNote })],
        }),
        Disclosure({ summary: t.settings, data: { 'data-pool-run-settings': true }, children: policyChoice.element }),
        runStatus.element,
        Row({ children: runButton.element }),
      ],
    }),
  });

  const update = (snapshot: AskSnapshot): void => {
    const next = askFormProps(snapshot, getServices);
    promptField.update(next.prompt);
    modelChoice.update(next.model);
    workloadBadge.update({ data: { 'data-pool-run-workload': true }, children: snapshot.workload });
    facts.update({ items: snapshot.facts });
    consentToggle.update(next.consent);
    policyChoice.update(next.policy);
    runStatus.update(next.status);
    runButton.update(next.submit);
  };

  return { element, update };
}

function identityProps(snapshot: AskSnapshot) {
  return {
    variant: 'caption' as const,
    muted: true,
    mono: true,
    data: {
      'data-pool-participation': true,
      'data-pool-device-identity': true,
      'data-identity-protection': snapshot.identity.protection ?? undefined,
    } as const,
    children: snapshot.identity.label,
  };
}

/**
 * "Run a model": a public protein sequence, a model and a verification policy, then the verified
 * embedding with its proof, or the recovery choices when no contributor can answer.
 */
export function createAskPage(scope: Scope, props: Props): { readonly element: HTMLElement; update(next: Props): void } {
  let currentServices = props.services;
  const initial = currentServices.getSnapshot();
  const identity = createText(scope, identityProps(initial));
  const formSection = createAskFormSection(scope, initial, () => currentServices);
  const outputSlot = createSlot();
  let outputHandle: ReturnType<typeof createRunOutput> | null = null;
  let outputScope: Scope | null = null;

  const element = Page({
    title: t.title,
    description: t.body,
    data: {
      'data-pool-run': true,
      'data-pool-run-surface': 'run',
      'data-run-state': initial.run.state,
      'data-run-phase': initial.run.phase,
      'data-pool-room-id': initial.room.id,
      'data-pool-relay-mode': initial.room.relay,
    },
    children: [identity.element, formSection.element, outputSlot],
  });

  const sync = (): void => {
    const snapshot = currentServices.getSnapshot();
    element.dataset.runState = snapshot.run.state;
    element.dataset.runPhase = snapshot.run.phase;
    element.dataset.poolRoomId = snapshot.room.id;
    element.dataset.poolRelayMode = snapshot.room.relay;
    identity.update(identityProps(snapshot));
    formSection.update(snapshot);
    if (snapshot.outputVisible) {
      if (!outputHandle) {
        outputScope = scope.child();
        outputHandle = createRunOutput(outputScope, snapshot, currentServices);
        setChildren(outputSlot, outputHandle.element);
      } else outputHandle.update(snapshot, currentServices);
    } else if (outputHandle) {
      outputScope?.dispose();
      outputScope = null;
      outputHandle = null;
      setChildren(outputSlot, null);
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
 * "Run a model": a public protein sequence, a model and a verification policy, then the verified
 * embedding with its proof, or the recovery choices when no contributor can answer.
 */
export function AskPage(props: Props, scope: Scope): HTMLElement {
  return createAskPage(scope, props).element;
}
