import { createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  createPrism,
  createSingleChoice,
  createStatusLine,
  Page,
  Row,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import type { ExamplesServices, ExamplesWorkflow } from '../domain/examples';
import { examples as t } from '../../../l10n/examples';
import { createDocumentSearch } from './sections/ExamplesDocumentSearch';
import { createPolicyCompare } from './sections/ExamplesPolicyCompare';
import { createSequenceRun } from './sections/ExamplesSequenceRun';

type Workflow = ExamplesWorkflow;
type Props = { readonly services: ExamplesServices };

function createModeSwitcher(
  documents: NonNullable<ExamplesServices['documents']>,
  workflow: Workflow,
  busy: boolean,
) {
  return {
    label: t.chooseExample,
    layout: 'segmented' as const,
    value: workflow,
    onChange: (value: Workflow) => documents.setWorkflow(value, { runBusy: busy }),
    options: (['sequence', 'documents', 'policy'] as const).map((value) => ({
      value,
      title: t.workflows[value],
      inputData: { 'data-pool-workflow': value },
    })),
    data: { 'data-pool-workflow-switcher': true } as const,
  };
}

function createModeContentController(scope: Scope, getServices: () => ExamplesServices) {
  const slot = createSlot();
  let activeMode: Workflow | null = null;
  let modeScope: Scope | null = null;
  let docHandle: ReturnType<typeof createDocumentSearch> | null = null;
  let seqHandle: ReturnType<typeof createSequenceRun> | null = null;
  let policyHandle: ReturnType<typeof createPolicyCompare> | null = null;

  const update = (workflow: Workflow): void => {
    const services = getServices();
    const documents = services.documents;
    const nextMode: Workflow =
      workflow === 'policy'
        ? 'policy'
        : documents && workflow === 'documents'
          ? 'documents'
          : 'sequence';
    if (nextMode !== activeMode) {
      modeScope?.dispose();
      modeScope = scope.child();
      activeMode = nextMode;
      docHandle = null;
      seqHandle = null;
      policyHandle = null;
      if (nextMode === 'policy') {
        policyHandle = createPolicyCompare(modeScope, { readFileText: services.readFileText });
        setChildren(slot, policyHandle.element);
      } else if (nextMode === 'documents' && documents) {
        docHandle = createDocumentSearch(modeScope, { documents, peerNetwork: services.peerNetwork });
        setChildren(slot, docHandle.element);
      } else {
        seqHandle = createSequenceRun(modeScope, { run: services.run, recordsHref: services.recordsHref, onCopy: services.copyVector });
        setChildren(slot, seqHandle.element);
      }
    } else if (nextMode === 'policy') {
      policyHandle?.update({ readFileText: services.readFileText });
    } else if (nextMode === 'documents' && documents) {
      docHandle?.update({ documents });
    } else {
      seqHandle?.update({ run: services.run, recordsHref: services.recordsHref, onCopy: services.copyVector });
    }
  };

  return { slot, update };
}

function buildExamplesFooter(services: ExamplesServices): HTMLElement {
  return Row({
    gap: 'sm',
    data: { 'data-pool-experiments-footer': true },
    children: [
      Text({ variant: 'small', muted: true, children: t.experiments }),
      ...services.copy.experiments.map((surface) =>
        Button({ variant: 'quiet', label: surface.label, href: surface.href, data: { 'data-pool-substrate-route': surface.id } }),
      ),
    ],
  });
}

function subscribeExamplesServices(scope: Scope, services: ExamplesServices, sync: () => void): () => void {
  const unsubRun = scope.subscribe(services.run.subscribe, sync);
  const unsubDocs = services.documents ? scope.subscribe(services.documents.subscribe, sync) : () => {};
  return () => {
    unsubRun();
    unsubDocs();
  };
}

/**
 * The Examples page (/examples): protein-sequence and document-search examples of specific model operations, under
 * the product's name, its promise and a decorative prism, with links to the experimental surfaces.
 */
function createExamplesPage(scope: Scope, props: Props): { readonly element: HTMLElement; update(next: Props): void } {
  let currentServices = props.services;
  const initialRun = currentServices.run.getSnapshot();
  const headerExtraSlot = createSlot();
  let brandStatus: ReturnType<typeof createStatusLine> | null = null;
  const switcherSlot = createSlot();
  let switcher: ReturnType<typeof createSingleChoice<Workflow>> | null = null;
  const content = createModeContentController(scope, () => currentServices);
  const prism = createPrism(scope, { enhance: currentServices.enhancePrism });

  const element = Page({
    title: currentServices.copy.name,
    description: currentServices.copy.body,
    headerExtra: headerExtraSlot,
    trailing: prism.element,
    data: { 'data-route-page-content': 'examples', 'data-pool-run-surface': 'examples', 'data-run-state': initialRun.visual.state, 'data-run-phase': initialRun.visual.phase },
    children: [
      Stack({ gap: 'sm', children: [Text({ variant: 'heading', as: 'h2', children: t.heading }), Text({ variant: 'caption', children: t.intro }), Row({ children: Button({ variant: 'quiet', label: t.startWithGoal, href: '/' }) })] }),
      switcherSlot,
      content.slot,
      buildExamplesFooter(currentServices),
    ],
  });

  const sync = (): void => {
    const run = currentServices.run.getSnapshot();
    const documents = currentServices.documents;
    const workflow: Workflow = documents?.getSnapshot().workflow ?? 'sequence';
    const working = run.visual.state === 'running' || run.visual.state === 'submitting';
    element.dataset.runState = run.visual.state;
    element.dataset.runPhase = run.visual.phase;
    if (working) {
      if (!brandStatus) {
        brandStatus = createStatusLine({ data: { 'data-pool-brand-status': true }, children: run.visual.message });
        setChildren(headerExtraSlot, brandStatus.element);
      } else brandStatus.update({ data: { 'data-pool-brand-status': true }, children: run.visual.message });
    } else if (brandStatus) {
      brandStatus = null;
      setChildren(headerExtraSlot, null);
    }
    if (documents) {
      const sProps = createModeSwitcher(documents, workflow, run.busy);
      if (!switcher) {
        switcher = createSingleChoice<Workflow>(sProps);
        setChildren(switcherSlot, switcher.element);
      } else switcher.update(sProps);
    } else if (switcher) {
      switcher = null;
      setChildren(switcherSlot, null);
    }
    content.update(workflow);
  };

  let unsub = subscribeExamplesServices(scope, currentServices, sync);
  sync();

  return {
    element,
    update(next) {
      if (next.services === currentServices) return;
      unsub();
      currentServices = next.services;
      prism.update({ enhance: currentServices.enhancePrism });
      unsub = subscribeExamplesServices(scope, currentServices, sync);
      sync();
    },
  };
}

/**
 * The Examples page (/examples): protein-sequence and document-search examples of specific model operations, under
 * the product's name, its promise and a decorative prism, with links to the experimental surfaces.
 */
export function ExamplesPage(props: Props, scope: Scope): HTMLElement {
  return createExamplesPage(scope, props).element;
}
