// Adapts the Poolday host's computers, pairing, accounts, discovery and contribution to the Computers screens.
// Every line comes from apps/poolday/host/decisions/computers.js, the decisions the vanilla pane used; this
// file only reads host snapshots, calls host commands and hands files to the browser.
import { technicalDetailsPreference } from '../../../../../poolday/host/decisions/display-preferences.js';
import { errorMessage, safeLocalStorage, saveDownloadFile } from '../../../../../poolday/host/decisions/browser-utils.js';
import { formatByteSize } from '../../../../../poolday/host/decisions/byte-size.js';
import { WEB_SETTINGS } from '../../../../../poolday/host/decisions/settings.js';
import * as host$ from '../../../../../poolday/host/decisions/computers.js';
import * as ownerPairingHost from '../../../../../poolday/host/owner-pairing.js';
import { createProjectedStore } from '../../../../../poolday/host/decisions/projected-store.js';
import { createScopedRead } from './scopedRead';
import type {
  ComputersFilter,
  ComputersServices,
  ComputersView,
  CreditActivity,
  DiagnosticPath,
  DiagnosticProgress,
  DiagnosticResult,
  FleetAccountView,
  GuestInvite,
  OperationView,
  PairingTarget,
  PrivateAccount,
  PrivateComputersView,
  WeightSupplyView,
} from '../domain/services';

/** weight-supply-host.js getState: the fields the Contribute view reads. */
type WeightSupplyState = {
  readonly recommendation: {
    readonly offer: { readonly offerId: string; readonly totalDownloadBytes: number; readonly pieces: ReadonlyArray<unknown>; readonly expiresAt: number } | null;
    readonly noOffer: string | null;
  } | null;
  readonly approval: { readonly storageCapBytes: number; readonly expiresAt: number } | null;
  readonly paused: boolean;
  readonly verifiedBytes: number;
  readonly servedBytes: number;
  readonly servedTransfers: number;
  readonly acquisition: { readonly queuedPieces: number; readonly acquiringPieces: number; readonly failedPieces: number; readonly pendingBytes: number };
  readonly transfers?: ReadonlyArray<{ readonly transferId: string; readonly pieceId: string; readonly deliveredBytes: number;
    readonly roles?: { readonly consumer?: { readonly connectionId?: string | null } } }>;
  readonly error: string | null;
};
type State = Record<string, unknown> & {
  readonly network?: {
    readonly computeEnabled?: boolean;
    readonly sharing?: boolean;
    readonly introductionAssistance?: boolean;
    readonly paused?: boolean;
    readonly weightSupply?: WeightSupplyState | null;
  };
};
type Statement = unknown;
type FleetPort = {
  readonly state: () => unknown;
  readonly createAccount: (invite?: string) => Promise<unknown>;
  readonly previewKey?: (raw: string) => Promise<{ readonly keyId: string; readonly fingerprint: string }>;
  readonly exportKey?: () => Promise<unknown>;
  readonly importKey?: (raw: string, options?: { readonly expectedCurrentKeyId?: string | null; readonly allowOverwriteUnknown?: boolean }) => Promise<unknown>;
  readonly startPairing: () => Promise<unknown>;
  readonly confirmPairing: () => Promise<unknown>;
  readonly useThisComputer: () => Promise<unknown>;
  readonly earnWithThisBrowser?: (enabled: boolean) => Promise<unknown>;
  readonly cancelPairing: () => Promise<unknown>;
  readonly closePairing: () => void;
  readonly revoke: (id: string) => Promise<unknown>;
  readonly statement: () => Promise<Statement>;
  readonly reread: () => Promise<unknown>;
  readonly load?: () => Promise<unknown>;
};
type PrivatePort = {
  readonly state: () => { readonly connected?: boolean; readonly requester?: { readonly id?: string } | null; readonly models?: ReadonlyArray<{ readonly id: string; readonly name?: string }> };
  readonly connect: (address: string, secret: string) => Promise<unknown>;
  readonly disconnect: () => Promise<unknown>;
  readonly accounts: () => Promise<unknown>;
  readonly statement?: () => Promise<Statement>;
};
type InviteRow = { inviteId: string; status: string; expiresAt: number; guestPeerId?: string; hostLabel?: string; hostPeerId?: string;
  activeRequests?: number; usedRequests: number; maxRequests: number; queuedRequests?: number | null };
type InvitePort = {
  readonly list: () => Promise<ReadonlyArray<InviteRow>>;
  readonly issue: (limits: { expiresAt: number; maxRequests: number; maxOutputTokens: number }) => Promise<{ inviteId: string; link: string }>;
  readonly revoke: (id: string) => Promise<{ revocationPolicy?: string } | undefined>;
};
type OwnerPort = {
  readonly state: () => { readonly transportPath?: string | null };
  readonly pair: (target: PairingTarget & { signal?: AbortSignal }) => Promise<{ hostLabel: string }>;
  readonly unpair: () => void;
  readonly connectionDetails?: () => { path: string | null; introductions: string | null };
  readonly testConnection?: (path: DiagnosticPath, onProgress: (progress: DiagnosticProgress) => void) => Promise<DiagnosticResult>;
  readonly retryRelay?: () => Promise<void>;
};
type Session = {
  readonly getState: () => State;
  readonly subscribe: (listener: (state: State) => void) => () => void;
  readonly connect?: () => Promise<unknown>;
  readonly disconnect?: () => Promise<unknown>;
  readonly setIntroductionAssistance?: (on: boolean) => unknown;
  readonly checkLocalGraphics?: () => Promise<unknown>;
  readonly setComputeContribution?: (on: boolean) => Promise<unknown>;
  readonly setCachedFileContribution?: (on: boolean) => Promise<unknown>;
  readonly setAutomaticDownloads?: (on: boolean) => unknown;
  readonly pauseContribution?: () => Promise<unknown>;
  readonly setSharing?: (on: boolean, selection: string | null, approved: boolean) => Promise<unknown>;
  readonly recommendWeightSupply?: (options: { storageCapBytes: number }) => Promise<unknown>;
  readonly approveWeightSupply?: (options: { offerId: string; storageCapBytes: number }) => Promise<unknown>;
  readonly refreshWeightSupply?: () => Promise<unknown>;
  readonly pauseWeightSupply?: () => Promise<unknown>;
  readonly resumeWeightSupply?: () => Promise<unknown>;
  readonly cancelModelDownload?: () => unknown;
  readonly fleetAccount?: FleetPort | null;
  readonly privateComputers?: PrivatePort | null;
  readonly ownerPairing?: OwnerPort | null;
  readonly circleInvites?: InvitePort | null;
};
type Preferences = {
  readonly getState: () => { readonly names: Record<string, string>; readonly blocked: ReadonlyArray<string> } & Record<string, unknown>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly rename: (id: string, name: string, options: { participantId: string }) => Promise<unknown>;
  readonly block: (id: string, options: { participantId: string | null }) => Promise<unknown>;
  readonly unblock: (id: string, options: { participantId: string | null }) => unknown;
  readonly measure: (options: { consent: true }) => Promise<unknown>;
  readonly cancel: () => void;
  readonly saveBaseline: () => Promise<unknown>;
  readonly clearBaseline: () => Promise<unknown>;
};
type Participation = {
  readonly getState: () => { phase: OperationView['phase']; modelId?: string; error?: string };
  readonly start: (selection: object) => Promise<unknown>;
  readonly stop: () => Promise<unknown>;
  readonly subscribe?: (listener: () => void) => () => void;
};
type Host = {
  readonly chat?: Session;
  readonly computers?: Preferences | null;
  readonly swarm?: { readonly getInviteUrl?: () => string };
  readonly operationSharing?: Participation;
};

const { parseOwnerPairingUrl } = ownerPairingHost as unknown as { readonly parseOwnerPairingUrl: (value: string) => PairingTarget | null };

const need = <T>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) throw new Error(`${what} is unavailable`);
  return value;
};
const activityRows = (rows: ReadonlyArray<{ at: number; requestId: string; text: string }>): CreditActivity[] =>
  rows.map((row, index) => ({ key: `${row.requestId ?? index}:${index}`, text: row.text, at: Number.isFinite(row.at) ? new Date(row.at).toLocaleString() : null }));

const fleetScopeOf = (view: FleetAccountView): string => (view.available && view.signedIn && view.hasAccount ? `${view.keyId || ''}:${view.accountId || 'account'}` : '');
const privateScopeOf = (view: PrivateComputersView): string => (view.available && view.connected ? view.requesterId || 'connected' : '');

async function readFleetActivity(session: Session): Promise<ReadonlyArray<CreditActivity>> {
  try {
    return activityRows(host$.creditActivity(await need(session.fleetAccount, 'The account').statement()));
  } catch (cause) {
    if ((cause as { code?: string })?.code === 'no_computers') return [];
    throw cause;
  }
}

async function readPrivateAccount(session: Session): Promise<PrivateAccount> {
  const port = need(session.privateComputers, 'Private computers');
  const fleet = port.state();
  const [snapshot, statement] = await Promise.all([
    port.accounts(),
    port.statement?.().catch(() => {
      /* Statement endpoint is optional on older hosts. */
      return null;
    }) ?? null,
  ]);
  const { own, others } = host$.creditAccounts(snapshot, fleet.requester?.id);
  const modelName = (id: string) => fleet.models?.find((model) => model.id === id)?.name || id;
  return {
    balance: own ? host$.creditTiles(own) : null,
    balanceDetails: host$.creditDetails(own),
    activity: statement ? activityRows(host$.creditActivity(statement, { modelName })) : null,
    others: others.map((row) => [row.name, row.balance.toLocaleString()] as const),
    hasStatement: Boolean(statement),
  };
}

/** Saves JSON the person asked for, as a file download. */
function saveJson(value: unknown, name: string) {
  saveDownloadFile({ text: JSON.stringify(value, null, 2), name, type: 'application/json' });
}

/** Weight supply shows only behind this flag until the owner writes its copy: localStorage['reploid.dev.weight-supply'] = '1'. */
export const WEIGHT_SUPPLY_FLAG = 'reploid.dev.weight-supply';
const weightSupplyFlag = () => {
  try {
    return safeLocalStorage()?.getItem(WEIGHT_SUPPLY_FLAG) === '1';
  } catch {
    return false;
  }
};

const MIB = 1024 * 1024;
/** The caps the person may choose on Approve. The largest is only the upper bound sent when asking for an offer. */
export const STORAGE_CAP_OPTIONS: ReadonlyArray<number> = [16 * MIB, 64 * MIB, 256 * MIB, 1024 * MIB];
const QUERY_CAP_BYTES = Math.max(...STORAGE_CAP_OPTIONS);

function createWeightSupplyProjector(): (state: WeightSupplyState, busy: boolean, error: string) => WeightSupplyView {
  let cache: { key: string; view: WeightSupplyView } | null = null;
  return (state, busy, error) => {
    const key = JSON.stringify([state, busy, error]);
    if (cache?.key === key) return cache.view;
    const offer = state.recommendation?.offer ?? null;
    const downloadBytes = offer?.totalDownloadBytes ?? 0;
    const view: WeightSupplyView = {
      offer: offer && { offerId: offer.offerId, downloadBytes, download: formatByteSize(downloadBytes), pieces: offer.pieces.length, expiresAt: offer.expiresAt },
      noOffer: state.recommendation?.noOffer ?? null,
      recommended: Boolean(state.recommendation),
      approval: state.approval && { storageCapBytes: state.approval.storageCapBytes, cap: formatByteSize(state.approval.storageCapBytes, { exact: true }), expiresAt: state.approval.expiresAt },
      paused: state.paused,
      capOptions: STORAGE_CAP_OPTIONS.map((bytes) => ({ bytes, label: formatByteSize(bytes, { exact: true }), disabled: !offer || bytes < downloadBytes })),
      queryCapBytes: QUERY_CAP_BYTES,
      verifiedBytes: state.verifiedBytes,
      verified: formatByteSize(state.verifiedBytes),
      transfers: (state.transfers ?? []).map((row) => ({ id: row.transferId, pieceId: row.pieceId, deliveredBytes: row.deliveredBytes,
        delivered: formatByteSize(row.deliveredBytes), consumer: row.roles?.consumer?.connectionId ?? '' })),
      served: formatByteSize(state.servedBytes),
      servedTransfers: state.servedTransfers,
      acquisition: { queuedPieces: state.acquisition.queuedPieces, acquiringPieces: state.acquisition.acquiringPieces,
        failedPieces: state.acquisition.failedPieces, pending: formatByteSize(state.acquisition.pendingBytes) },
      busy,
      error: error || state.error || '',
    };
    cache = { key, view };
    return view;
  };
}

const EMPTY_SESSION: Session ={ getState: () => ({}), subscribe: () => () => undefined };

/** Reads the account while it shows: once at first, then every 5 s, so its balance follows the answers settling. */
function createAccountReads(session: Session) {
  let timer: number | null = null;
  return {
    setShown(shown: boolean) {
      if (shown === (timer !== null)) return;
      if (timer !== null) window.clearInterval(timer);
      timer = null;
      if (!shown) return;
      void session.fleetAccount?.load?.()?.catch?.(() => { /* Account load errors are reported on fleet state. */ });
      timer = window.setInterval(() => {
        if (!document.hidden) void session.fleetAccount?.reread().catch(() => { /* The next read retries. */ });
      }, 5000);
    },
  };
}

export function createComputersServices(product: { readonly host: object; readonly earning: Promise<unknown>; readonly server?: string | null }): ComputersServices {
  const host = product.host as Host;
  const session = host.chat ?? EMPTY_SESSION;
  const preferences = host.computers ?? null;
  let filter: ComputersFilter | null = null;
  let selected: string | null = null;
  let actionError = '';
  let notice = '';
  let fleetKey = '';
  let weightBusy = false;
  let weightError = '';
  let recommending: Promise<unknown> | null = null;
  let privatePending = false;
  let privateActionError = '';
  let lastPrivateScope = '';
  const projectWeightSupply = createWeightSupplyProjector(), projectOperation = createOperationProjector();
  const fleetActivity = createScopedRead({ read: () => readFleetActivity(session), onChange: () => store.changed() });
  const privateAccount = createScopedRead({ read: () => readPrivateAccount(session), onChange: () => store.changed(), pollMs: 10000 });
  const changed = () => store.changed();
  const accountReads = createAccountReads(session);

  // The participation module is created on first read; read it only once the pane asks for it.
  const participation = () => {
    try {
      return host.operationSharing ?? null;
    } catch {
      return null;
    }
  };

  const syncReads = (state?: State) => {
    const current = state ?? session.getState();
    const fleet = host$.projectFleetAccount(session.fleetAccount, current);
    const priv = host$.projectPrivateComputers(current.privateComputers);
    const privScope = privateScopeOf(priv);
    if (privScope !== lastPrivateScope) {
      lastPrivateScope = privScope;
      privateActionError = '';
    }
    fleetActivity.sync(fleetScopeOf(fleet), fleet.available ? fleet.activityKey : '');
    privateAccount.sync(privScope, priv.available ? priv.activityKey : '');
  };

  const project = (): ComputersView => {
    const prefs = preferences?.getState();
    if (prefs) {
      host$.setComputerNames(session, prefs.names);
      host$.setBlockedComputers(session, prefs.blocked);
    }
    const state = host$.withComputerLabels(session.getState(), session);
    const base = host$.projectComputers(state, { filter, selected, ...(prefs ? { names: prefs.names } : {}) });
    const issue = base.networkIssue || actionError;
    const { networkIssue: _unused, privateComputers: basePrivate, ...rest } = base;
    void _unused;
    const fleetBase = host$.projectFleetAccount(session.fleetAccount, state);
    const fleet: FleetAccountView = fleetBase.available
      ? { ...fleetBase, activity: fleetActivity.snapshotFor(fleetScopeOf(fleetBase)) }
      : fleetBase;
    let privateComputers: PrivateComputersView = basePrivate;
    if (basePrivate.available) {
      const privScope = privateScopeOf(basePrivate);
      const accountSnap = privateAccount.snapshotFor(privScope);
      const scopedError = privScope === lastPrivateScope ? privateActionError : '';
      privateComputers = {
        ...basePrivate,
        pending: privatePending,
        // A host without credits answers with an error: that belongs in Details, not a warning on every pairing.
        error: scopedError || (accountSnap.data ? accountSnap.error : '') || basePrivate.error,
        account: accountSnap,
      };
    }
    return {
      ...rest,
      privateComputers,
      device: {
        ...base.device,
        automaticDownloads: session.setAutomaticDownloads && typeof base.device.automaticDownloads === 'boolean' ? base.device.automaticDownloads : null,
      },
      message: notice || issue || (host$.relayUnavailableReason() ? host$.RELAY_UNAVAILABLE_TEXT : ''),
      fleet,
      circleInvites: Boolean(session.circleInvites),
      diagnostic: host$.projectDiagnostic(prefs ?? null),
      // `in`, not a read: reading the getter starts the participation module.
      specialized: 'operationSharing' in host,
      weightSupply: weightSupplyFlag() && state.network?.weightSupply ? projectWeightSupply(state.network.weightSupply, weightBusy, weightError) : null,
    };
  };

  /** The balance moves as answers settle: re-read when this pool's work changes, and every 5 s while the account shows. */
  const rereadFleet = (state: State) => {
    const fleet = session.fleetAccount;
    if (!fleet) return;
    const key = JSON.stringify(((state.privateComputers as { computers?: Array<{ id: string; activeRequests?: number }> } | undefined)?.computers ?? []).map((row) => [row.id, row.activeRequests ?? 0]));
    if (key !== fleetKey) {
      fleetKey = key;
      void fleet.reread().catch(() => { /* The next read retries. */ });
    }
  };

  const attach = () => {
    let frame: number | null = null;
    const offSession = session.subscribe((state) => {
      rereadFleet(state);
      syncReads(state);
      if (frame !== null) return;
      if (typeof window.requestAnimationFrame !== 'function') { changed(); return; }
      frame = window.requestAnimationFrame(() => { frame = null; changed(); });
    });
    syncReads(session.getState());
    const offPreferences = preferences?.subscribe(changed) ?? (() => undefined);
    window.addEventListener('reploid:relay-state', changed);
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      offSession();
      offPreferences();
      window.removeEventListener('reploid:relay-state', changed);
      fleetActivity.detach();
      privateAccount.detach();
    };
  };
  const store = createProjectedStore({ attach, project });

  /** A network action: its error shows on the pane's network line until the next action. */
  const act = async <T>(work: () => Promise<T> | T): Promise<T | undefined> => {
    actionError = '';
    notice = '';
    changed();
    try {
      return await work();
    } catch (cause) {
      actionError = errorMessage(cause);
      changed();
      return undefined;
    }
  };

  /** A private-computers action: marks pending and projects its error cleanly into PrivateComputersView. */
  const privateAct = async <T>(work: () => Promise<T>): Promise<T> => {
    privatePending = true;
    privateActionError = '';
    changed();
    try {
      return await work();
    } catch (cause) {
      privateActionError = errorMessage(cause);
      changed();
      throw cause;
    } finally {
      privatePending = false;
      changed();
    }
  };

  /** A weight-supply command: busy until it settles; its error shows in the weight-supply block. */
  const weightAct = async (work: () => Promise<unknown>) => {
    weightBusy = true;
    weightError = '';
    changed();
    try {
      return await work();
    } catch (cause) {
      weightError = errorMessage(cause);
      return undefined;
    } finally {
      weightBusy = false;
      changed();
    }
  };
  const weightState = () => (session.getState() as State).network?.weightSupply ?? null;
  /** One request at a time; without `force`, none under an approval or while an unexpired offer is shown. */
  const recommend = (force: boolean) => {
    if (recommending) return recommending;
    const current = weightState();
    if (!current) return Promise.resolve(undefined);
    const offer = current.recommendation?.offer;
    if (!force && (current.approval || (offer && offer.expiresAt > Date.now()))) return Promise.resolve(undefined);
    recommending = weightAct(() => need(session.recommendWeightSupply, 'Weight supply').call(session, { storageCapBytes: QUERY_CAP_BYTES })).finally(() => {
      recommending = null;
    });
    return recommending;
  };

  return {
    // A page asking a Node server (?server=) has no network of its own to connect to or contribute through.
    technicalDetails: technicalDetailsPreference, peerNetwork: !product.server,
    dispose() {
      accountReads.setShown(false);
      fleetActivity.dispose();
      privateAccount.dispose();
      store.dispose();
    },
    subscribe: store.subscribe,
    getView: store.getSnapshot,
    choices: WEB_SETTINGS,
    setFilter(next) {
      if (next === filter || (next && filter && next.label === filter.label && next.providerIds.join('\n') === filter.providerIds.join('\n'))) return;
      filter = next;
      changed();
    },
    setSelectedModel(next) {
      if (next === selected) return;
      selected = next;
      changed();
    },
    network: {
      toggleConnection: () =>
        act(() => {
          const on = projectView().connection.on;
          return on ? need(session.disconnect, 'Peer disconnection').call(session) : need(session.connect, 'Network connection').call(session);
        }),
      copyInvite: async () => {
        await act(async () => {
          const getInviteUrl = host.swarm?.getInviteUrl;
          if (!getInviteUrl) throw new Error('Mesh invitation is unavailable');
          await navigator.clipboard.writeText(getInviteUrl.call(host.swarm));
          notice = 'Invite copied';
          changed();
        });
      },
      setIntroductions: (on) => act(() => need(session.setIntroductionAssistance, 'Introduction assistance').call(session, on)),
    },
    device: {
      checkGraphics: () => {
        const check = session.checkLocalGraphics?.();
        if (check) changed();
        return check;
      },
      setCompute: (on) => act(() => need(session.setComputeContribution, 'Compute contribution').call(session, on)),
      setFiles: (on) => act(() => need(session.setCachedFileContribution, 'File sharing').call(session, on)),
      setAutomaticDownloads: (on) => act(() => need(session.setAutomaticDownloads, 'Automatic model downloads').call(session, on)),
      pauseAll: () => act(() => need(session.pauseContribution, 'Pause all').call(session)),
      retryStop: () => act(() => need(session.setComputeContribution, 'Compute contribution').call(session, false)),
      cancelPreparation: async () => {
        if (host$.preparationCancel(session.getState()) === 'cancel-download') return session.cancelModelDownload?.();
        return need(session.setSharing, 'Sharing').call(session, false, projectView().production.selection, false);
      },
    },
    weightSupply: {
      recommend: (options) => recommend(options?.force === true),
      approve: (offerId, storageCapBytes) => weightAct(() => need(session.approveWeightSupply, 'Weight supply').call(session, { offerId, storageCapBytes })),
      refresh: () => (weightState()?.approval ? weightAct(() => need(session.refreshWeightSupply, 'Weight supply').call(session)) : recommend(true)),
      pause: () => weightAct(() => need(session.pauseWeightSupply, 'Weight supply').call(session)),
      resume: () => weightAct(() => need(session.resumeWeightSupply, 'Weight supply').call(session)),
    },
    fleet: { ...createFleetPort(session, fleetActivity), setShown: accountReads.setShown },
    owner: {
      parseLink: (value) => parseOwnerPairingUrl(value),
      pair: (target, { signal } = {}) => need(session.ownerPairing, 'Desktop pairing').pair({ ...target, ...(signal ? { signal } : {}) }),
      unpair: () => session.ownerPairing?.unpair(),
      transportPath: () => session.ownerPairing?.state().transportPath ?? null,
      connectionDetails: () => ({ path: null, introductions: null, ...session.ownerPairing?.connectionDetails?.(), relayUnavailable: !!host$.relayUnavailableReason() }),
      testConnection: (path, onProgress) => need(session.ownerPairing?.testConnection, 'Connection diagnostics')(path, onProgress),
      retryRelay: async () => { await session.ownerPairing?.retryRelay?.(); changed(); },
      linkTarget: () => (session.ownerPairing ? parseOwnerPairingUrl(window.location.href) : null),
      forgetLink: () => {
        if (parseOwnerPairingUrl(window.location.href)) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      },
    },
    privateComputers: {
      connect: (address, secret) => privateAct(() => need(session.privateComputers, 'Private computers').connect(address, secret)),
      disconnect: () => privateAct(() => need(session.privateComputers, 'Private computers').disconnect()),
      account: () => readPrivateAccount(session),
      setAccountOpen: (open) => {
        const priv = host$.projectPrivateComputers(session.getState().privateComputers);
        privateAccount.setOpen(open, privateScopeOf(priv), priv.available ? priv.activityKey : '');
      },
      saveStatement: () => privateAct(async () => {
        const port = need(session.privateComputers, 'Private computers');
        saveJson(await need(port.statement, 'The statement').call(port), 'reploid-service-statement.json');
      }),
    },
    invites: createInvitesPort(session),
    preferences: {
      rename: (peerId, name, identity) => need(preferences, 'Computer preferences').rename(peerId, name, { participantId: identity }),
      setBlocked: async (peerId, blocked, identity) => {
        const store = need(preferences, 'Computer preferences');
        const participantId = identity || null;
        if (blocked) await store.block(peerId, { participantId });
        else store.unblock(peerId, { participantId });
      },
      measure: () => need(preferences, 'Computer preferences').measure({ consent: true }),
      cancel: () => preferences?.cancel(),
      saveBaseline: () => need(preferences, 'Computer preferences').saveBaseline(),
      clearBaseline: () => need(preferences, 'Computer preferences').clearBaseline(),
    },
    operations: {
      models: () => host$.operationModels().map((model) => ({ id: model.modelId, label: model.label || model.modelId })),
      limits: () => host$.operationLimitsText(),
      getState: () => projectOperation(participation()),
      // The participation module reports changes only to the page that opened it; poll while the pane listens.
      subscribe: (listener) => {
        const own = participation()?.subscribe?.(listener);
        if (own) return own;
        let last = JSON.stringify(projectOperation(participation()));
        const timer = setInterval(() => {
          const next = JSON.stringify(projectOperation(participation()));
          if (next !== last) {
            last = next;
            listener();
          }
        }, 500);
        return () => clearInterval(timer);
      },
      start: async (selection) => {
        const port = need(participation(), 'Specialized model jobs');
        const choice = 'modelId' in selection ? { modelId: selection.modelId } : { file: selection.file };
        return port.start(await host$.operationSelection({ ...choice, approved: selection.approved }));
      },
      stop: () => need(participation(), 'Specialized model jobs').stop(),
    },
  };

  function projectView() {
    return store.getSnapshot();
  }
}

function createFleetPort(
  session: Session,
  fleetActivity: { readonly setOpen: (open: boolean, scope: string, key: string) => void },
): ComputersServices['fleet'] {
  return {
    createAccount: (invite) => need(session.fleetAccount, 'The account').createAccount(invite),
    previewKey: (raw) => need(session.fleetAccount?.previewKey, 'Account key preview').call(session.fleetAccount, raw),
    previewKeyFile: async (file) => {
      const raw = await file.text();
      const preview = await need(session.fleetAccount?.previewKey, 'Account key preview').call(session.fleetAccount, raw);
      return { raw, ...preview };
    },
    exportKey: async () => saveJson(await need(session.fleetAccount?.exportKey, 'Account key export').call(session.fleetAccount), 'reploid-account-key.json'),
    importKey: (raw, options) => need(session.fleetAccount?.importKey, 'Account key restore').call(session.fleetAccount, raw, options),
    importKeyFile: async (file, options) => need(session.fleetAccount?.importKey, 'Account key restore').call(session.fleetAccount, await file.text(), options),
    startPairing: () => need(session.fleetAccount, 'The account').startPairing(),
    confirmPairing: () => need(session.fleetAccount, 'The account').confirmPairing(),
    useThisComputer: () => need(session.fleetAccount, 'The account').useThisComputer(),
    earnWithThisBrowser: (enabled) => need(session.fleetAccount?.earnWithThisBrowser, 'Earning with this browser').call(session.fleetAccount, enabled),
    cancelPairing: () => need(session.fleetAccount, 'The account').cancelPairing(),
    closePairing: () => session.fleetAccount?.closePairing(),
    revoke: (id) => need(session.fleetAccount, 'The account').revoke(id),
    activity: () => readFleetActivity(session),
    setActivityOpen: (open) => {
      const fleet = host$.projectFleetAccount(session.fleetAccount, session.getState());
      fleetActivity.setOpen(open, fleetScopeOf(fleet), fleet.available ? fleet.activityKey : '');
    },
    saveStatement: async () => saveJson(await need(session.fleetAccount, 'The account').statement(), 'reploid-account-statement.json'),
  };
}

function createInvitesPort(session: Session): ComputersServices['invites'] {
  return {
    list: async () => (await need(session.circleInvites, 'Guest links').list()).map(inviteView),
    issue: async ({ hours, maxRequests, maxOutputTokens }) => {
      const invite = await need(session.circleInvites, 'Guest links').issue({ expiresAt: Date.now() + hours * 3600000, maxRequests, maxOutputTokens });
      return { id: invite.inviteId, link: invite.link };
    },
    revoke: async (id) => {
      const result = await need(session.circleInvites, 'Guest links').revoke(id);
      return result?.revocationPolicy === 'stop'
        ? 'Invite revoked. Running answers were stopped with no duplicate settlement.'
        : 'Invite revoked. Answers already running can finish.';
    },
    copy: (link) => navigator.clipboard.writeText(link),
  };
}

function createOperationProjector(): (port: Participation | null) => OperationView {
  let cache: { key: string; view: OperationView } | null = null;
  return (port) => {
    const state = port?.getState() ?? { phase: 'idle' as const };
    const status = host$.operationStatusText(state);
    const key = `${state.phase}\n${status}`;
    if (cache?.key !== key) cache = { key, view: { phase: state.phase, status } };
    return cache.view;
  };
}

function inviteView(row: InviteRow): GuestInvite {
  const host = row.hostLabel && row.hostLabel !== row.hostPeerId ? ` · ${row.hostLabel}` : '';
  const running = row.activeRequests ? ` · ${row.activeRequests} running` : '';
  return {
    id: row.inviteId,
    state: row.status,
    summary: `${row.guestPeerId || 'Waiting for guest'} · ${row.status}${host}`,
    usage: `${row.usedRequests} of ${row.maxRequests} requests used · expires ${new Date(row.expiresAt).toLocaleString()}${running}`,
    queued: row.queuedRequests == null ? '' : `${row.queuedRequests} queued`,
    active: row.status === 'active',
  };
}
