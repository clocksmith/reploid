import { createSlot, keyedList, setChildren, type KeyedRow, type Scope } from '@reploid/poolday-dom';
import {
  createBadge,
  createDisclosure,
  createField,
  createSingleChoice,
  createStats,
  Disclosure,
  List,
  ListItem,
  Row,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import type { LifecycleSection, RoomServices, RoomSnapshot } from '../domain/rooms';
import { rooms as t } from '../../../l10n/rooms';
import {
  Caption,
  createLifecycleFormView,
  createNextWorkPanel,
  createReviewPanel,
  Panel,
  RecordCard,
} from './sections/ResearchWorkspacePanels';

type Props = { readonly view: RoomSnapshot; readonly services: RoomServices };

function createFormsList(scope: Scope, initial: ReadonlyArray<LifecycleSection>, getServices: () => RoomServices) {
  const slot = createSlot();
  const list = keyedList<LifecycleSection>(
    slot,
    (section) => section.title,
    (section) => createLifecycleSectionRow(scope, section, getServices),
  );
  scope.onCleanup(() => list.dispose());
  list.update(initial);
  return {
    element: slot,
    update: (sections: ReadonlyArray<LifecycleSection>) => list.update(sections),
  };
}

function createLifecycleSectionRow(
  scope: Scope,
  initial: LifecycleSection,
  getServices: () => RoomServices,
): KeyedRow<LifecycleSection> {
  const partsSlot = createSlot();
  const rowScope = scope.child();
  const forms = new Map<string, ReturnType<typeof createLifecycleFormView>>();
  const notes = new Map<number, ReturnType<typeof createSlot>>();

  const element = Panel({
    kicker: initial.kicker,
    title: initial.title,
    anchor: initial.anchor,
    data: initial.anchor ? { 'data-research-section': initial.anchor } : { 'data-research-section': initial.kicker },
    children: partsSlot,
  });

  const update = (section: LifecycleSection): void => {
    const children: HTMLElement[] = [];
    section.parts.forEach((part, index) => {
      if (part.k === 'note') {
        let noteSlot = notes.get(index);
        if (!noteSlot) {
          noteSlot = createSlot();
          notes.set(index, noteSlot);
        }
        setChildren(noteSlot, Caption({ children: part.text }));
        children.push(noteSlot);
        return;
      }
      let formHandle = forms.get(part.action);
      if (!formHandle) {
        formHandle = createLifecycleFormView(rowScope, { form: part, services: getServices() });
        forms.set(part.action, formHandle);
      } else {
        formHandle.update({ form: part, services: getServices() });
      }
      children.push(formHandle.element);
    });
    setChildren(partsSlot, children);
  };

  update(initial);
  return {
    element,
    update,
    dispose: () => rowScope.dispose(),
  };
}

function renderModelEvidence(workspace: RoomSnapshot['workspace']) {
  const items = workspace.modelEvidence.length
    ? workspace.modelEvidence.map((evidence) =>
        Stack({
          gap: 'xs',
          data: { 'data-research-model-evidence-entry': true },
          children: [
            Row({ justify: 'between', children: [Text({ as: 'strong', children: evidence.title }), Caption({ children: evidence.sources })] }),
            evidence.entries.length
              ? List({
                  children: evidence.entries.map((entry) =>
                    ListItem({
                      title: entry.title,
                      status: [entry.counts, entry.identity, entry.residues, entry.boundaries].filter(Boolean).join(' '),
                    }),
                  ),
                })
              : Caption({ children: t.noModelOutput }),
            Text({ variant: 'small', children: t.agreementLine(evidence.agreement) }),
            Text({ variant: 'small', children: t.disagreementLine(evidence.disagreement) }),
            evidence.shared !== '' ? Caption({ children: evidence.shared }) : null,
            Disclosure({
              summary: t.uncertaintyNext,
              quiet: true,
              children: [
                ...evidence.uncertainty.map((line) => Text({ variant: 'small', children: line })),
                Text({ variant: 'small', children: `${evidence.next.kind}: ${evidence.next.reason}` }),
              ],
            }),
          ],
        }),
      )
    : [Caption({ children: t.noModelEvidence })];
  return [...items, Caption({ children: t.modelNote })];
}

function createDiscoveryPanel(initial: Props) {
  let currentServices = initial.services;
  const targetSlot = createSlot();
  let targetChoice: ReturnType<typeof createSingleChoice> | null = null;
  const similarSlot = createSlot();
  const clustersBody = createSlot();
  const clustersDisc = createDisclosure({
    summary: t.clusters(initial.view.workspace.discovery.clusters.length),
    quiet: true,
    children: clustersBody,
  });

  const element = Panel({
    kicker: t.discoverKicker,
    title: t.discoverTitle,
    anchor: 'pool-room-discovery',
    data: { 'data-pool-room-panel-target': 'discovery', 'data-pool-room-discovery': true },
    children: [targetSlot, similarSlot, clustersDisc.element, Caption({ children: t.discoverNote })],
  });

  const update = (next: Props): void => {
    currentServices = next.services;
    const { discovery } = next.view.workspace;
    if (discovery.results.length > 0) {
      const cProps = {
        label: t.similarityTarget,
        value: discovery.target || null,
        options: discovery.results,
        onChange: (value: string) => currentServices.setSimilarityTarget(value),
        data: { 'data-research-similarity-target': true } as const,
      };
      if (!targetChoice) {
        targetChoice = createSingleChoice(cProps);
        setChildren(targetSlot, targetChoice.element);
      } else targetChoice.update(cProps);
    } else if (targetChoice) {
      targetChoice = null;
      setChildren(targetSlot, null);
    }

    setChildren(
      similarSlot,
      discovery.similar.length
        ? List({ children: discovery.similar.map((entry) => ListItem({ title: entry.title, status: `${entry.detail} · ${entry.meta}` })) })
        : Caption({ children: t.noSimilar }),
    );
    clustersDisc.update({ summary: t.clusters(discovery.clusters.length), quiet: true, children: clustersBody });
    setChildren(
      clustersBody,
      discovery.clusters.length
        ? List({ children: discovery.clusters.map((cluster) => ListItem({ title: cluster.title, status: `${cluster.detail} · ${cluster.meta}` })) })
        : Caption({ children: t.noClusters }),
    );
  };

  update(initial);
  return { element, update };
}

function buildWorkspaceHeader(syncBadge: HTMLElement): HTMLElement {
  return Row({
    justify: 'between',
    children: [
      Stack({
        gap: 'xs',
        children: [
          Text({ variant: 'label', muted: true, children: t.network }),
          Text({ variant: 'subheading', as: 'h2', children: t.lifecycle }),
          Text({ variant: 'small', children: t.lifecycleBody }),
        ],
      }),
      syncBadge,
    ],
  });
}

function workspaceSearchProps(query: string, getServices: () => RoomServices) {
  return {
    type: 'search' as const,
    label: t.search,
    value: query,
    placeholder: t.searchPlaceholder,
    onChange: (q: string) => getServices().setQuery(q),
    data: { 'data-research-search': true } as const,
  };
}

/**
 * The evidence-network workspace: its counts, the signed record collection, exact-model evidence, the review form, the
 * lifecycle forms, compatible-sequence discovery, the governed next-work queues and participation quality.
 */
export function createResearchWorkspace(scope: Scope, initial: Props) {
  let currentServices = initial.services;
  const syncBadge = createBadge({ data: { 'data-pool-research-sync': true }, children: initial.view.workspace.sync });
  const stats = createStats({ label: t.stats, items: initial.view.workspace.stats, data: { 'data-research-stats': true } });
  const searchField = createField(workspaceSearchProps(initial.view.workspace.query, () => currentServices));
  const recordsSlot = createSlot();
  const modelEvidenceSlot = createSlot();
  const reviewPanel = createReviewPanel(initial);
  const formsList = createFormsList(scope, initial.view.workspace.forms, () => currentServices);
  const discoveryPanel = createDiscoveryPanel(initial);
  const nextWorkPanel = createNextWorkPanel(initial);
  const rewardsSlot = createSlot();

  const element = Stack({
    gap: 'md',
    data: { 'data-pool-research-workspace': true, 'data-room-id': initial.view.roomId },
    children: [
      buildWorkspaceHeader(syncBadge.element),
      stats.element,
      Panel({ kicker: t.connect, title: t.collection, children: [searchField.element, recordsSlot] }),
      Panel({ kicker: t.modelKicker, title: t.modelTitle, data: { 'data-research-model-evidence': true }, children: modelEvidenceSlot }),
      reviewPanel.element,
      formsList.element,
      discoveryPanel.element,
      nextWorkPanel.element,
      Panel({ kicker: t.qualityKicker, title: t.qualityTitle, children: [rewardsSlot, Caption({ children: t.qualityNote })] }),
    ],
  });

  let prevWorkspace: RoomSnapshot['workspace'] | null = null;
  const update = (next: Props): void => {
    currentServices = next.services;
    const { workspace } = next.view;
    element.dataset.roomId = next.view.roomId;
    syncBadge.update({ data: { 'data-pool-research-sync': true }, children: workspace.sync });
    stats.update({ label: t.stats, items: workspace.stats, data: { 'data-research-stats': true } });
    searchField.update(workspaceSearchProps(workspace.query, () => currentServices));
    if (!prevWorkspace || workspace.records !== prevWorkspace.records) {
      setChildren(recordsSlot, workspace.records.length ? Stack({ gap: 'md', data: { 'data-research-records': true }, children: workspace.records.map((record) => RecordCard({ record })) }) : Caption({ children: t.noEvidence }));
    }
    setChildren(modelEvidenceSlot, renderModelEvidence(workspace));
    reviewPanel.update(next);
    if (!prevWorkspace || workspace.forms !== prevWorkspace.forms) formsList.update(workspace.forms);
    discoveryPanel.update(next);
    nextWorkPanel.update(next);
    if (!prevWorkspace || workspace.rewards !== prevWorkspace.rewards) {
      setChildren(rewardsSlot, workspace.rewards.length ? List({ children: workspace.rewards.map((reward) => ListItem({ title: reward.title, status: reward.detail })) }) : Caption({ children: t.noRewards }));
    }
    prevWorkspace = workspace;
  };

  update(initial);
  return { element, update };
}

/**
 * The evidence-network workspace: its counts, the signed record collection, exact-model evidence, the review form, the
 * lifecycle forms, compatible-sequence discovery, the governed next-work queues and participation quality.
 */
export function ResearchWorkspace(props: Props, scope: Scope): HTMLElement {
  return createResearchWorkspace(scope, props).element;
}
