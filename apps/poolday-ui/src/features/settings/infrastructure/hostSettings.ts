// Adapts the Poolday host to Settings: the chat session's preferences and file sharing, model storage, local data,
// the credits account, web search and the change list. The host decides and stores everything; the wording comes
// from apps/poolday/host/decisions/settings.js, so both shells say the same thing.
import { loadBuildRecord, once } from './buildRecord';
import { saveDownloadFile } from '../../../../../poolday/host/decisions/browser-utils.js';
import * as settings from '../../../../../poolday/host/decisions/settings.js';
import * as localDataModule from '../../../../../poolday/host/local-data.js';
import * as context from '../../../../../poolday/host/product-context.js';
import * as peerRoom from '../../../../../poolday/pool/peer-room.js';
import { createProjectedStore, type ProjectedStore } from '../../../../../poolday/host/decisions/projected-store.js';
import type {
  CreditAccountPort,
  ImportPlan,
  LocalDataPort,
  SettingsServices,
  SettingsSnapshot,
  StoragePort,
  Store,
  WebSearchPort,
  BrowserSearchPort,
} from '../domain/services';

type State = Record<string, unknown> & { readonly network?: unknown };
type Session = {
  readonly getState: () => State;
  readonly subscribe: (listener: (state: State) => void) => () => void;
  readonly getRoutePreference?: () => string | null;
  readonly setRoutePreference?: (value: string) => void;
  readonly setRemoteAnswersEnabled?: (enabled: boolean) => unknown;
  readonly setFileSharing?: (enabled: boolean, modelId: string | null, approved: boolean, controls: unknown) => Promise<unknown>;
  readonly setCachedFileContribution?: (enabled: boolean) => Promise<unknown>;
  readonly setAutomaticDownloads?: (enabled: boolean) => unknown;
  readonly connect?: () => Promise<unknown>;
  readonly exportThreads?: unknown;
  readonly importThreads?: unknown;
};
type ModelStorage = { readonly list: () => Promise<ReadonlyArray<{ id: string; name: string; sizeBytes: number }>>; readonly remove: (id: string) => Promise<unknown> };
type Listener<T> = (state: T) => void;
type Subscribable<T> = { readonly subscribe: (listener: Listener<T>) => () => void };
type WebSearch = Subscribable<WebSearchState> & {
  readonly state: () => WebSearchState;
  readonly setEnabled: (enabled: boolean, options: { builtInProvider: string }) => void;
  readonly configure: (settings: { url: string; tool: string; token?: string }) => void;
  readonly check: () => Promise<unknown>;
};
type WebSearchState = { readonly enabled: boolean; readonly url: string; readonly tool: string; readonly hasToken: boolean; readonly recipient?: string; readonly status: { readonly message?: string } };
type BrowserSearchState = Parameters<typeof settings.projectBrowserSearch>[0];
type BrowserSearch = Subscribable<BrowserSearchState> & { readonly state: () => BrowserSearchState; readonly setEnabled: (enabled: boolean) => void };
type SearchStatus = Subscribable<unknown> & { readonly available: () => boolean; readonly state: () => { readonly message?: string; readonly provider?: string } };
type Earning = {
  readonly flow?: { readonly flow?: string };
  readonly account: Subscribable<Record<string, unknown>> & { signOut: () => Promise<unknown>; setSpendingLimit: (value: string) => void; topUp: (id: string) => Promise<unknown> };
  readonly signIn: Subscribable<Record<string, unknown>> & {
    requestLink?: (email: string) => Promise<unknown>; useSubject?: (name: string) => Promise<unknown>; signOut: () => Promise<unknown>; start?: () => Promise<unknown>;
  };
} | null;
type Host = {
  readonly chat?: Session;
  readonly modelStorage?: ModelStorage | null;
  readonly webSearch?: WebSearch | null;
  readonly search?: SearchStatus | null;
  readonly browserSearchSettings?: BrowserSearch | null;
  readonly computers?: unknown;
  readonly evolution?: { readonly list: () => Promise<ReadonlyArray<{ readonly status: string }>> } | null;
};

const { createLocalData, LOCAL_DATA_MAX_BYTES } = localDataModule as unknown as {
  readonly createLocalData: (options: { chat: Session; computers: unknown }) => {
    readonly export: () => { readonly conversations: ReadonlyArray<unknown> };
    readonly plan: (text: string) => { readonly summary: string; readonly empty: boolean; readonly apply: () => { conversations: number; names: number; blocked: number } };
  };
  readonly LOCAL_DATA_MAX_BYTES: number;
};
const { getPeerRoomId } = context as unknown as { readonly getPeerRoomId: () => string };
const { DEFAULT_PEER_ROOM_ID } = peerRoom as unknown as { readonly DEFAULT_PEER_ROOM_ID: string };

/** The stores these services opened, so disposing the services detaches all of them. */
type Opened = Set<ProjectedStore<unknown>>;

/** A store over a host subscription, projecting each notification once. */
function store<S, T>(opened: Opened, source: Subscribable<S> | null | undefined, initial: T, project: (state: S) => T): Store<T> {
  let value = initial;
  const projected = createProjectedStore({
    attach: (changed) =>
      source?.subscribe((state) => {
        value = project(state);
        changed();
      }),
    project: () => value,
  });
  opened.add(projected);
  return { getState: () => value, subscribe: projected.subscribe };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The address of another product route in this room (shell-view.js roomHref). */
function roomHref(path: string): string {
  const url = new URL(path, 'https://reploid.invalid');
  const room = getPeerRoomId();
  if (room) url.searchParams.set('room', room);
  const implicit = (window as unknown as { REPLOID_POOL_ROOM_ID?: string }).REPLOID_POOL_ROOM_ID || DEFAULT_PEER_ROOM_ID;
  if (implicit === DEFAULT_PEER_ROOM_ID && url.searchParams.get('room') === DEFAULT_PEER_ROOM_ID) url.searchParams.delete('room');
  return url.pathname + url.search;
}

function snapshotOf(session: Session | undefined, state: State): SettingsSnapshot {
  return {
    defaultFileMode: settings.DEFAULT_FILE_SHARING_MODE,
    routePreference: settings.projectRoutePreference(state, session as Session),
    storageSummary: settings.storageSummary(state),
    automaticDownloads: session?.setAutomaticDownloads && typeof state.automaticDownloads === 'boolean' ? state.automaticDownloads : null,
    remoteAnswers: session?.setRemoteAnswersEnabled ? { enabled: state.remoteAnswersEnabled === true, status: settings.remoteAnswersText(state) } : null,
    fileSharing: (selection) => (session?.setFileSharing && session.setCachedFileContribution ? settings.projectFileSharing(state, selection) : null),
  };
}

function creditAccountPort(opened: Opened, earning: NonNullable<Earning>): CreditAccountPort {
  const { account, signIn } = earning;
  const local = earning.flow?.flow === 'local_test_subject';
  void signIn.start?.().catch(() => undefined);
  const emptyAccount = settings.projectCreditAccount({ phase: 'signed_out', topUps: [], journal: [] });
  return {
    local,
    account: store(opened, account, emptyAccount, settings.projectCreditAccount),
    signIn: store(opened, signIn, settings.projectSignIn({ phase: 'idle' }), settings.projectSignIn),
    localSignedIn: store(opened, signIn, '', (state) => (state.phase === 'signed_in' ? settings.localSignInText(state) : '')),
    requestLink: (email) => signIn.requestLink?.(email) ?? Promise.reject(new Error('Sign-in is not available on this server.')),
    useSubject: (name) => signIn.useSubject?.(name) ?? Promise.reject(new Error('Sign-in is not available on this server.')),
    signOut: () => signIn.signOut(),
    accountSignOut: () => account.signOut(),
    setSpendingLimit: (value) => account.setSpendingLimit(value),
    topUp: (id) => account.topUp(id),
  };
}

function webSearchPort(opened: Opened, webSearch: WebSearch, search: SearchStatus | null | undefined): WebSearchPort {
  const projected = createProjectedStore({
    attach: (changed) => {
      const offSearch = webSearch.subscribe(changed);
      const offStatus = search?.subscribe(changed) ?? (() => undefined);
      return () => {
        offSearch();
        offStatus();
      };
    },
    project: () => settings.projectWebSearch(webSearch.state(), search),
  });
  opened.add(projected);
  const reviewRecipient = (expected: string) => {
    const current = settings.projectWebSearch(webSearch.state(), search);
    if (expected !== current.recipientKey) throw new Error('The search service changed. Review the new recipient.');
    return current;
  };
  return {
    getState: projected.getSnapshot,
    subscribe: projected.subscribe,
    setEnabled(enabled, recipient) {
      webSearch.setEnabled(enabled, { builtInProvider: enabled ? reviewRecipient(recipient).builtInProvider : '' });
    },
    configure: ({ url, tool, token }, recipient) => {
      reviewRecipient(recipient);
      webSearch.configure({ url, tool, ...(token === undefined ? {} : { token }) });
    },
    check(recipient) {
      reviewRecipient(recipient);
      void webSearch.check();
    },
  };
}

/** The search-server setting is read with it: a set server takes the place of the extension. */
function browserSearchPort(opened: Opened, browserSearch: BrowserSearch, webSearch: WebSearch | null | undefined): BrowserSearchPort {
  const projected = createProjectedStore({
    attach: (changed) => {
      const offBrowser = browserSearch.subscribe(changed);
      const offSearch = webSearch?.subscribe(changed) ?? (() => undefined);
      return () => {
        offBrowser();
        offSearch();
      };
    },
    project: () => settings.projectBrowserSearch(browserSearch.state(), webSearch?.state() ?? null),
  });
  opened.add(projected);
  return {
    getState: projected.getSnapshot,
    subscribe: projected.subscribe,
    setEnabled: (enabled) => browserSearch.setEnabled(enabled),
  };
}

function changesStore(opened: Opened, host: Host): Store<number> {
  let count = 0;
  let revision = 0;
  // Read again each time the count gains its first reader; a read finishing after the last one left is dropped.
  const projected = createProjectedStore({
    attach: (changed) => {
      const current = ++revision;
      void host.evolution?.list().then(
        (candidates) => {
          if (current !== revision) return;
          count = settings.changesAwaitingReview(candidates);
          changed();
        },
        (error: unknown) => console.warn('[Reploid] Could not read changes awaiting review', error),
      );
      return () => {
        revision += 1;
      };
    },
    project: () => count,
  });
  opened.add(projected);
  return { getState: projected.getSnapshot, subscribe: projected.subscribe };
}

export function createSettingsServices(product: { readonly host: object; readonly earning?: Promise<unknown> }): SettingsServices {
  const host = product.host as Host;
  const session = host.chat;
  const chat: Subscribable<State> | null = session ?? null;
  const initial = session ? session.getState() : ({} as State);
  const opened: Opened = new Set();
  const snapshot = store<State, SettingsSnapshot>(opened, chat, snapshotOf(session, initial), (state) => {
    return snapshotOf(session, state);
  });
  const storage: StoragePort | null = host.modelStorage
    ? {
        list: async () => (await host.modelStorage!.list()).map((row) => ({ id: row.id, name: row.name, label: settings.storedModelLabel(row) })),
        remove: async (id) => {
          await host.modelStorage!.remove(id);
        },
      }
    : null;
  const localData: LocalDataPort | null =
    session && typeof session.exportThreads === 'function' && typeof session.importThreads === 'function'
      ? (() => {
          const data = createLocalData({ chat: session, computers: host.computers ?? null });
          return {
            exportFile: () => {
              const file = data.export();
              saveDownloadFile({ text: JSON.stringify(file, null, 2), name: 'reploid-data.json', type: 'application/json' });
              return `Exported ${plural(file.conversations.length, 'conversation')}.`;
            },
            plan: async (file: File): Promise<ImportPlan> => {
              if (file.size > LOCAL_DATA_MAX_BYTES) throw new Error('This file is too large to be a Reploid data export.');
              const plan = data.plan(await file.text());
              return {
                summary: plan.summary,
                empty: plan.empty,
                apply: () => {
                  const done = plan.apply();
                  return `Imported ${plural(done.conversations, 'conversation')}, ${plural(done.names, 'computer name')} and ${plural(done.blocked, 'blocked computer')}.`;
                },
              };
            },
          };
        })()
      : null;
  let disposed = false;
  return {
    choices: settings.WEB_SETTINGS,
    dispose() {
      disposed = true;
      for (const each of opened) each.dispose();
    },
    snapshot,
    setRoutePreference: (value) => {
      if (value !== session?.getRoutePreference?.()) session?.setRoutePreference?.(value);
    },
    setRemoteAnswersEnabled: async (enabled) => session?.setRemoteAnswersEnabled?.(enabled),
    setFileSharing: async (enabled) => session?.setCachedFileContribution?.(enabled),
    setAutomaticDownloads: async (enabled) => session?.setAutomaticDownloads?.(enabled),
    downloadFiles: async (approval) => {
      if (!session?.setFileSharing) throw new Error('File downloads are unavailable.');
      const selection = { modelId: approval.modelId, mode: approval.mode, allowance: String(approval.downloadBytes / 1048576) };
      const current = settings.projectFileSharing(session.getState(), selection);
      if (!current.download || current.download.downloadKey !== approval.downloadKey
        || current.download.downloadBytes !== approval.downloadBytes) throw new Error(current.downloadIssue || 'The download changed. Review it again.');
      await session.setFileSharing(true, approval.modelId, true, { mode: approval.mode, downloadBytes: approval.downloadBytes,
        modelIdentity: approval.modelIdentity, downloadKey: approval.downloadKey, requireSharingEnabled: true });
    },
    storage,
    localData,
    creditAccount: Promise.resolve(product.earning ?? null).then(
      (earning) => {
        const ready = earning as Earning;
        return ready?.account && !disposed ? creditAccountPort(opened, ready) : null;
      },
      () => null,
    ),
    webSearch: host.webSearch ? webSearchPort(opened, host.webSearch, host.search) : null,
    browserSearch: host.browserSearchSettings ? browserSearchPort(opened, host.browserSearchSettings, host.webSearch) : null,
    apps: [
      { id: 'models', href: roomHref('/models') },
      { id: 'improve', href: roomHref('/improve') },
      { id: 'examples', href: '/examples' },
      { id: 'experiments', href: '/experiments' },
    ],
    changesAwaiting: changesStore(opened, host),
    build: once(loadBuildRecord),
  };
}
