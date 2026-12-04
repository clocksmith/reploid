import { createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Facts,
  Row,
  Stack,
  Text,
  createButton,
  createDisclosure,
  createFacts,
  createNotice,
  createSingleChoice,
  createStatusLine,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { computers as strings } from '../../../l10n/computers';
import type {
  ComputersServices,
  DiagnosticPath,
  DiagnosticProgress,
  DiagnosticResult,
} from '../domain/services';

const t = strings.diagnostics;
const paths = [
  { value: 'direct', title: t.direct },
  { value: 'relayed', title: t.relayed },
] as const;
const label = (path: string | null): string =>
  paths.find((option) => option.value === path)?.title ?? t.unknown;
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export type ConnectionDiagnosticsProps = {
  readonly owner: ComputersServices['owner'];
  readonly online: boolean;
};

type DiagnosticsState = {
  requested: DiagnosticPath;
  progress: DiagnosticProgress | null;
  result: DiagnosticResult | null;
  busy: boolean;
  retrying: boolean;
  error: string;
  status: string;
};

function renderEchoReceipt(
  progress: DiagnosticProgress | null,
  result: DiagnosticResult | null,
  failed: boolean,
): HTMLElement | null {
  if (!progress && !result) return null;
  const incomplete = failed ? t.no : t.waiting;
  const items: Array<readonly [string, string]> = [
    [t.requestId, result?.requestId ?? progress?.requestId ?? ''],
    [t.sent, t.queued],
    [t.received, result || progress?.stage === 'received' ? t.yes : incomplete],
    [t.reply, result ? t.yes : incomplete],
  ];
  if (result) {
    items.push([t.observed, label(result.path)], [t.elapsed, `${Math.round(result.elapsedMs)} ms`]);
  }
  return Facts({ items });
}

function createOnlineControls(
  onSend: () => void,
  onRetryRelay: () => void,
  onPathChange: (value: DiagnosticPath) => void,
) {
  const choice = createSingleChoice<DiagnosticPath>({
    label: t.transport,
    value: 'direct',
    options: paths,
    disabled: false,
    onChange: (value) => {
      if (value === 'direct' || value === 'relayed') onPathChange(value);
    },
  });
  const actionButton = createButton({ label: t.send, onPress: onSend });
  const pendingNotice = createNotice({ tone: 'pending', children: null });
  const element = Stack({
    gap: 'sm',
    children: [
      choice.element,
      Text({ variant: 'caption', muted: true, children: t.transportHelp }),
      Facts({ items: [[t.messageType, t.echo]] }),
      Row({ children: actionButton.element }),
      pendingNotice.element,
    ],
  });

  const update = (
    requested: DiagnosticPath,
    busy: boolean,
    retrying: boolean,
    relayUnavailable: boolean,
  ): void => {
    choice.update({
      label: t.transport,
      value: requested,
      options: paths,
      disabled: busy,
      onChange: (value) => {
        if (value === 'direct' || value === 'relayed') onPathChange(value);
      },
    });
    actionButton.update(
      relayUnavailable
        ? { label: t.retryRelay, onPress: retrying ? undefined : onRetryRelay }
        : { label: t.send, onPress: busy ? undefined : onSend },
    );
    pendingNotice.update({
      tone: 'pending',
      children: relayUnavailable ? t.relayUnavailable : null,
    });
  };

  return { element, update };
}

async function runEchoTest(
  scope: Scope,
  owner: ComputersServices['owner'],
  state: DiagnosticsState,
  sync: () => void,
): Promise<void> {
  state.error = '';
  state.status = '';
  state.progress = null;
  state.result = null;
  state.busy = true;
  sync();
  try {
    const next = await owner.testConnection(state.requested, (update) => {
      if (scope.disposed) return;
      state.progress = update;
      sync();
    });
    if (scope.disposed) return;
    state.result = next;
    state.status = next.passed ? t.passed : next.path ? t.mismatch : t.unverified;
  } catch (cause) {
    if (!scope.disposed) state.error = errorMessage(cause);
  } finally {
    if (!scope.disposed) {
      state.busy = false;
      sync();
    }
  }
}

async function runRelayRetry(
  scope: Scope,
  owner: ComputersServices['owner'],
  state: DiagnosticsState,
  sync: () => void,
): Promise<void> {
  state.retrying = true;
  state.error = '';
  state.status = '';
  sync();
  try {
    await owner.retryRelay();
    if (scope.disposed) return;
    if (!owner.connectionDetails().relayUnavailable) state.status = t.relayReady;
  } catch (cause) {
    if (!scope.disposed) state.error = errorMessage(cause);
  } finally {
    if (!scope.disposed) {
      state.retrying = false;
      sync();
    }
  }
}

function syncDiagnosticsView(
  props: ConnectionDiagnosticsProps,
  state: DiagnosticsState,
  wasOnline: boolean | null,
  h: {
    readonly onlineSlot: HTMLDivElement;
    readonly onlineControls: ReturnType<typeof createOnlineControls>;
    readonly offlineNode: HTMLElement;
    readonly receiptSlot: HTMLDivElement;
    readonly statusLine: ReturnType<typeof createStatusLine>;
    readonly errorNotice: ReturnType<typeof createNotice>;
    readonly detailsFacts: ReturnType<typeof createFacts>;
  },
): boolean {
  const details = props.owner.connectionDetails();
  const relayUnavailable = state.requested === 'relayed' && details.path !== 'relayed' && details.relayUnavailable;
  if (props.online !== wasOnline) {
    setChildren(h.onlineSlot, props.online ? h.onlineControls.element : h.offlineNode);
  }
  if (props.online) {
    h.onlineControls.update(state.requested, state.busy, state.retrying, relayUnavailable);
  }
  setChildren(h.receiptSlot, renderEchoReceipt(state.progress, state.result, Boolean(state.error)));
  h.statusLine.update({ children: state.status });
  h.errorNotice.update({ tone: 'error', children: state.error || null });
  h.detailsFacts.update({
    items: [[t.observed, label(details.path)], [t.introductions, details.introductions || t.unknown]],
  });
  return props.online;
}

/** Creates an updatable ConnectionDiagnostics handle preserving transport choice and disclosure state. */
export function createConnectionDiagnostics(
  scope: Scope,
  initialProps: ConnectionDiagnosticsProps,
): ControlHandle<HTMLDivElement, ConnectionDiagnosticsProps> {
  let props = initialProps;
  const initialDetails = props.owner.connectionDetails();
  const state: DiagnosticsState = {
    requested: initialDetails.path === 'relayed' ? 'relayed' : 'direct',
    progress: null, result: null, busy: false, retrying: false, error: '', status: '',
  };
  const detailsFacts = createFacts(scope, { items: [[t.observed, label(initialDetails.path)], [t.introductions, initialDetails.introductions || t.unknown]] });
  const connectionDisclosure = createDisclosure({ quiet: true, summary: t.connection, children: detailsFacts.element });
  const onlineControls = createOnlineControls(
    () => void runEchoTest(scope, props.owner, state, sync),
    () => void runRelayRetry(scope, props.owner, state, sync),
    (value) => { state.requested = value; state.status = ''; sync(); },
  );
  const h = {
    onlineSlot: createSlot(), onlineControls, offlineNode: Text({ variant: 'small', children: t.offline }),
    receiptSlot: createSlot(), statusLine: createStatusLine({ children: '' }), errorNotice: createNotice({ tone: 'error', children: null }), detailsFacts,
  };
  let wasOnline: boolean | null = null;
  const sync = (): void => { wasOnline = syncDiagnosticsView(props, state, wasOnline, h); };
  sync();
  const element = Stack({
    gap: 'sm',
    data: { 'data-connection-diagnostics': true },
    children: [Text({ as: 'h3', variant: 'heading', children: t.title }), h.onlineSlot, h.receiptSlot, h.statusLine.element, h.errorNotice.element, connectionDisclosure.element],
  });
  return { element, update(next) { props = next; sync(); } };
}

/** Sends a direct or relayed echo test to the paired desktop and displays transport diagnostics. */
export function ConnectionDiagnostics(
  props: ConnectionDiagnosticsProps,
  scope: Scope,
): HTMLDivElement {
  return createConnectionDiagnostics(scope, props).element;
}
