import { createSlot, setChildren, type Child, type Scope } from '@reploid/poolday-dom';
import {
  createButton,
  createCodeBlock,
  createDataTable,
  createDisclosure,
  createFacts,
  createField,
  createNotice,
  createSingleChoice,
  createStats,
  createStatusLine,
  createText,
  createToggle,
  Disclosure,
  Page,
  Row,
  Section,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import { computeStrings as t } from '../../../l10n/compute';
import type { ComputeServices, ComputeSnapshot, HealthRow, LimitKey } from '../domain/compute';

type Props = { readonly services: ComputeServices };

const LIMITS: ReadonlyArray<LimitKey> = ['maxConcurrentJobs', 'maxTokensPerJob', 'storageBudgetMiB', 'bandwidthBudgetMbps'];
const healthFacts = (rows: ReadonlyArray<HealthRow>) => rows.map(([label, value]) => [label, value] as const);

/** One sharing limit: the draft shows what is typed, and only a value inside its bounds is saved. */
function createLimitField(
  name: LimitKey,
  initialValue: number,
  initialBounds: { readonly min: number; readonly max: number },
  onCommit: (value: number) => void,
) {
  let draft: string | null = null;
  let currentValue = initialValue;
  let currentBounds = initialBounds;

  const propsFor = () => ({
    type: 'number' as const,
    label: t[name],
    value: draft ?? String(currentValue),
    min: currentBounds.min,
    max: currentBounds.max,
    onChange: (next: string) => {
      draft = next;
      const number = Number(next);
      if (next.trim() !== '' && Number.isFinite(number) && number >= currentBounds.min && number <= currentBounds.max) {
        onCommit(number);
      }
    },
    data: { 'data-pool-limit': name } as const,
  });

  const field = createField(propsFor());

  return {
    element: field.element,
    update(value: number, bounds: { readonly min: number; readonly max: number }) {
      currentValue = value;
      currentBounds = bounds;
      field.update(propsFor());
    },
  };
}

/** The Debug event box: the session's last event as a sentence, its fields, and the full record. */
function createDebugEvent(initial: ComputeSnapshot['result']) {
  const summarySlot = createSlot();
  const recoverySlot = createSlot();
  let summaryStats: ReturnType<typeof createStats> | null = null;
  const messageText = createText(undefined, {
    variant: 'small',
    data: { 'data-pool-provider-result': true },
    children: initial.message || t.noActivity,
  });
  const rawCode = createCodeBlock({ label: t.fullEvent, data: { 'data-pool-provider-result-raw': true }, children: initial.raw });
  const fullEvent = Disclosure({ summary: t.fullEvent, data: { 'data-pool-raw-details': true }, children: rawCode.element });
  const bodySlot = createSlot();
  setChildren(bodySlot, summarySlot, messageText.element, recoverySlot, fullEvent);
  const disclosure = createDisclosure({ summary: t.debugEvent, children: bodySlot });

  const update = (result: ComputeSnapshot['result']): void => {
    if (result.summary.length > 0) {
      if (!summaryStats) {
        summaryStats = createStats({ label: t.debugEvent, items: result.summary, data: { 'data-pool-provider-result-summary': true } });
        setChildren(summarySlot, summaryStats.element);
      } else summaryStats.update({ label: t.debugEvent, items: result.summary, data: { 'data-pool-provider-result-summary': true } });
    } else if (summaryStats) {
      summaryStats = null;
      setChildren(summarySlot, null);
    }
    messageText.update({ variant: 'small', data: { 'data-pool-provider-result': true }, children: result.message || t.noActivity });
    setChildren(
      recoverySlot,
      result.recovery
        ? Stack({
            gap: 'xs',
            data: { 'data-pool-provider-result-recovery': true },
            children: [
              result.recovery.title ? Text({ variant: 'subheading', as: 'h3', children: result.recovery.title }) : null,
              result.recovery.message ? Text({ variant: 'small', children: result.recovery.message }) : null,
            ],
          })
        : null,
    );
    rawCode.update({ label: t.fullEvent, data: { 'data-pool-provider-result-raw': true }, children: result.raw });
  };

  update(initial);
  return { element: disclosure.element, update };
}

function limitsProps(snapshot: ComputeSnapshot, getServices: () => ComputeServices) {
  return {
    relay: {
      title: t.relayArtifacts,
      checked: snapshot.permissions.relayArtifacts,
      onChange: (on: boolean) => getServices().setPermission('relayArtifacts', on),
      controlData: { 'data-pool-permission': 'relayArtifacts' } as const,
    },
    verify: {
      title: t.verifyResults,
      checked: snapshot.permissions.verifyResults,
      onChange: (on: boolean) => getServices().setPermission('verifyResults', on),
      controlData: { 'data-pool-permission': 'verifyResults' } as const,
    },
    passkey: {
      label: snapshot.passkey.label,
      variant: 'quiet' as const,
      onPress: snapshot.passkey.disabled ? undefined : () => getServices().enrollPasskey(),
      data: { 'data-pool-passkey': true } as const,
    },
  };
}

function createSharingLimitsDisclosure(initial: ComputeSnapshot, getServices: () => ComputeServices) {
  const p = limitsProps(initial, getServices);
  const relayToggle = createToggle(p.relay);
  const verifyToggle = createToggle(p.verify);
  const limitFields = LIMITS.map((name) =>
    createLimitField(name, initial.limits[name], initial.limitBounds[name], (value) => getServices().setLimit(name, value)),
  );
  const passkeyButton = createButton(p.passkey);
  const passkeyStatusSlot = createSlot();
  let passkeyStatus: ReturnType<typeof createStatusLine> | null = null;
  const bodySlot = createSlot();
  setChildren(
    bodySlot,
    relayToggle.element,
    verifyToggle.element,
    ...limitFields.map((field) => field.element),
    Row({ children: passkeyButton.element }),
    passkeyStatusSlot,
  );
  const element = Disclosure({ summary: t.sharingLimits, data: { 'data-pool-sharing-limits': true }, children: bodySlot });

  const update = (snapshot: ComputeSnapshot): void => {
    const next = limitsProps(snapshot, getServices);
    relayToggle.update(next.relay);
    verifyToggle.update(next.verify);
    LIMITS.forEach((name, idx) => limitFields[idx]!.update(snapshot.limits[name], snapshot.limitBounds[name]));
    passkeyButton.update(next.passkey);
    if (snapshot.passkey.status) {
      if (!passkeyStatus) {
        passkeyStatus = createStatusLine({ data: { 'data-pool-passkey-status': true }, children: snapshot.passkey.status });
        setChildren(passkeyStatusSlot, passkeyStatus.element);
      } else passkeyStatus.update({ data: { 'data-pool-passkey-status': true }, children: snapshot.passkey.status });
    } else if (passkeyStatus) {
      passkeyStatus = null;
      setChildren(passkeyStatusSlot, null);
    }
  };

  update(initial);
  return { element, update };
}

function modelSectionProps(snapshot: ComputeSnapshot, getServices: () => ComputeServices) {
  const toggleLabel = snapshot.starting ? t.starting : snapshot.active ? t.stop : t.start;
  return {
    status: { variant: 'label' as const, data: { 'data-pool-provider-status': true, 'data-provider-state': snapshot.state } as const, children: snapshot.status },
    model: {
      label: t.model,
      labelHidden: true,
      value: snapshot.modelId,
      options: snapshot.models,
      onChange: (value: string) => getServices().setModel(value),
      disabled: snapshot.modelLocked,
      data: { 'data-pool-provider-model': true } as const,
    },
    toggle: {
      label: toggleLabel,
      variant: (snapshot.active ? 'quiet' : 'primary') as 'quiet' | 'primary',
      pressed: snapshot.active,
      onPress: snapshot.starting || snapshot.stopping ? undefined : () => getServices().toggle(),
      data: { 'data-pool-provider-worker-toggle': true, 'data-contribution-action': snapshot.active ? 'stop' : 'start' } as const,
    },
  };
}

function syncComputeNotice(slot: HTMLElement, ref: { current: ReturnType<typeof createNotice> | null }, notice: ComputeSnapshot['notice']): void {
  if (!notice) {
    if (ref.current) {
      ref.current = null;
      setChildren(slot, null);
    }
    return;
  }
  const nProps = {
    tone: (notice.state === 'error' ? 'error' : 'neutral') as 'error' | 'neutral',
    data: { 'data-pool-provider-notice': true, 'data-notice-state': notice.state } as const,
    children: `${notice.title} ${notice.message}`,
  };
  if (!ref.current) {
    ref.current = createNotice(nProps);
    setChildren(slot, ref.current.element);
  } else ref.current.update(nProps);
}

function createModelSection(scope: Scope, initial: ComputeSnapshot, getServices: () => ComputeServices) {
  const p = modelSectionProps(initial, getServices);
  const statusText = createText(scope, p.status);
  const nodeStatsSlot = createSlot();
  let nodeStats: ReturnType<typeof createStats> | null = null;
  const modelChoice = createSingleChoice(p.model);
  const facts = createFacts(scope, { items: initial.facts });
  const boundarySlot = createSlot();
  const limitsDisc = createSharingLimitsDisclosure(initial, getServices);
  const noticeSlot = createSlot();
  const noticeRef = { current: null as ReturnType<typeof createNotice> | null };
  const toggleBtn = createButton(p.toggle);

  const element = Section({
    title: t.model,
    children: Stack({
      gap: 'md',
      children: [
        statusText.element,
        nodeStatsSlot,
        modelChoice.element,
        Disclosure({ summary: t.modelDetails, data: { 'data-pool-pack-summary': true }, children: facts.element }),
        Stack({ gap: 'xs', data: { 'data-pool-sharing-boundary': true }, children: [Text({ variant: 'subheading', as: 'h2', children: t.beforeYouShare }), boundarySlot] }),
        limitsDisc.element,
        noticeSlot,
        Row({ children: toggleBtn.element }),
      ],
    }),
  });

  const update = (snapshot: ComputeSnapshot): void => {
    const next = modelSectionProps(snapshot, getServices);
    statusText.update(next.status);
    if (snapshot.contribution.optedIn) {
      if (!nodeStats) {
        nodeStats = createStats({ label: t.thisTab, items: snapshot.contribution.stats, data: { 'data-pool-provider-node-stats': true } });
        setChildren(nodeStatsSlot, nodeStats.element);
      } else nodeStats.update({ label: t.thisTab, items: snapshot.contribution.stats, data: { 'data-pool-provider-node-stats': true } });
    } else if (nodeStats) {
      nodeStats = null;
      setChildren(nodeStatsSlot, null);
    }
    modelChoice.update(next.model);
    facts.update({ items: snapshot.facts });
    const boundaryLines: Child[] = snapshot.boundary.map((line) =>
      Text({ variant: 'small', children: line.strong ? [Text({ as: 'strong', variant: 'small', children: line.strong }), line.text] : line.text }),
    );
    setChildren(boundarySlot, boundaryLines);
    limitsDisc.update(snapshot);
    syncComputeNotice(noticeSlot, noticeRef, snapshot.notice);
    toggleBtn.update(next.toggle);
  };

  update(initial);
  return { element, update };
}

function createAdvancedDetails(scope: Scope, initial: ComputeSnapshot) {
  const identity = createText(scope, {
    variant: 'caption',
    muted: true,
    mono: true,
    data: { 'data-pool-participation': true, 'data-pool-device-identity': true, 'data-identity-protection': initial.identity.protection ?? undefined },
    children: initial.identity.label,
  });
  const primaryStats = createStats({ label: t.readinessLabel, items: healthFacts(initial.health.primary) });
  const detailStats = createStats({ label: t.deviceDetailsLabel, items: healthFacts(initial.health.details) });
  const debugEvent = createDebugEvent(initial.result);
  const bodySlot = createSlot();
  setChildren(
    bodySlot,
    identity.element,
    Section({
      title: t.readiness,
      data: { 'data-pool-provider-health': true },
      children: [primaryStats.element, Disclosure({ summary: t.deviceDetails, children: detailStats.element })],
    }),
    debugEvent.element,
  );
  const element = Disclosure({ summary: t.advanced, data: { 'data-pool-provider-details': true }, children: bodySlot });

  const update = (snapshot: ComputeSnapshot): void => {
    identity.update({
      variant: 'caption',
      muted: true,
      mono: true,
      data: { 'data-pool-participation': true, 'data-pool-device-identity': true, 'data-identity-protection': snapshot.identity.protection ?? undefined },
      children: snapshot.identity.label,
    });
    primaryStats.update({ label: t.readinessLabel, items: healthFacts(snapshot.health.primary) });
    detailStats.update({ label: t.deviceDetailsLabel, items: healthFacts(snapshot.health.details) });
    debugEvent.update(snapshot.result);
  };

  return { element, update };
}

/**
 * "Sequence provider": share this tab's browser for public protein sequence work within limits the
 * person sets, see its readiness and recent receipts, and stop at any time.
 */
export function createComputePage(scope: Scope, props: Props): { readonly element: HTMLElement; update(next: Props): void } {
  let currentServices = props.services;
  const initial = currentServices.getSnapshot();
  const modelSection = createModelSection(scope, initial, () => currentServices);
  const recentSlot = createSlot();
  let recentTable: ReturnType<typeof createDataTable> | null = null;
  const advanced = createAdvancedDetails(scope, initial);

  const element = Page({
    title: t.title,
    description: t.body,
    data: { 'data-pool-provider': true, 'data-pool-room-id': initial.room.id, 'data-pool-relay-mode': initial.room.relay },
    children: [modelSection.element, recentSlot, advanced.element],
  });

  const sync = (): void => {
    const snapshot = currentServices.getSnapshot();
    element.dataset.poolRoomId = snapshot.room.id;
    element.dataset.poolRelayMode = snapshot.room.relay;
    modelSection.update(snapshot);
    const rows = snapshot.contribution.recent.map((row) => [row.answer, row.model, row.tokens, row.room]);
    if (rows.length > 0) {
      if (!recentTable) {
        recentTable = createDataTable({ label: t.recentWork, columns: t.receiptColumns, rows });
        setChildren(recentSlot, Section({ title: t.recentReceipts, data: { 'data-pool-contribution-history': true }, children: recentTable.element }));
      } else recentTable.update({ label: t.recentWork, columns: t.receiptColumns, rows });
    } else if (recentTable) {
      recentTable = null;
      setChildren(recentSlot, null);
    }
    advanced.update(snapshot);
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
 * "Sequence provider": share this tab's browser for public protein sequence work within limits the
 * person sets, see its readiness and recent receipts, and stop at any time.
 */
export function ComputePage(props: Props, scope: Scope): HTMLElement {
  return createComputePage(scope, props).element;
}
