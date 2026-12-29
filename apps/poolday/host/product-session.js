import { createBrowserTraining } from './lora-training.js';
import { createDopplerRuntime } from '../pool/doppler-runtime.js';
/** Application lifetime. Detaching a route never stops an owned conversation or document task. */
import { engine } from '../../../shared/engine/browser.js';
import { createModelStorage } from './model-storage.js';
import { watchModelCache } from '../../../shared/host/work-model-cache.js';
import { createWorkModelFiles } from '../../../shared/host/work-model-files.js';
import { createWorkSession } from './work-session.js';
import { createWorkEvolution } from './work-evolution.js';
import { createWorkPeerOffers } from './work-peer-offers.js';
import { openBrowserTab } from '../../../shared/host/browser-tab.js';
import { createWorkPeerJobs } from './work-peer-jobs.js';
import { createChatSession, openCanonicalChatSession, LOCAL_HISTORY_IDENTITY, SEARCH_ROUTE, DEVICE_SEARCH_ROUTE, BROWSER_SEARCH_ROUTE, CONTRIBUTOR_SEARCH_ROUTE } from './chat-session.js';
import { createWebSearch, defaultSearchCovers } from './web-search.js';
import { createContributorSearch } from './contributor-search.js';
import { createServerSearch } from './server-search.js';
import { HOSTED_API_ORIGIN } from '../../../shared/config/hosted-api.js';
import { getPoolAuthToken, createPoolIdentity } from '../../../shared/pool/identity.js';
import { createDeviceSearch } from './device-search.js';
import { acquireChatHistoryOwner, createHistoryHold, refusedChatHistory } from './chat-history.js';
import { createHistoryHandover } from './history-handover.js';
import { metadataDigest } from '../config/doppler-metadata-contract.js';
import orderedPolicy from '../../../shared/config/ordered-participation.json' with { type: 'json' };
import { startSwarmAutoconnect } from './swarm-autoconnect.js';
import swarmPolicy from '../../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import { createOperationParticipation } from '../pool/operation-participation.js';
import { createOperationRoomNetwork } from '../../../shared/pool/operation-room-network.js';
import { createRequesterClient } from '../pool/requester-client.js';
import { createLocalPackExecutor } from '../../../shared/pool/local-pack-executor.js';
import { createDocumentAssistant } from '../pool/document-delegation.js';
import poolConfiguration from '../../../shared/pool/pool-config.json' with { type: 'json' };
import { createComputerPreferences } from './computer-preferences.js';
import { createRoutePreference, rankRoutes, routeObservations } from './route-preference.js';
import { createCoalescedRefresh } from './coalesced-refresh.js';

const HISTORY_OWNED_ELSEWHERE = 'Another tab owns this conversation history';
// Shortest spacing between swarm-driven chat refreshes.
const NETWORK_REFRESH_MS = 100;
/** Nothing here is answering, held to send, comparing, downloading or serving, so a background tab can let history go. */
const historyIdle = chat => {
  const state = chat.getState(), contribution = state.network?.contribution;
  return !state.runningIds?.length && !state.comparisonPhase && !state.storageError && !chat.sendIntents?.state().intent
    && state.acquisition?.phase !== 'downloading' && !state.network?.stopping
    && !['loading', 'executing'].includes(contribution?.phase);
};
const ordinaryReason = cause => `History stays ordinary: ${cause}; ordered answers are not published to requester-owned storage.`;

/** Requester-owned history for ordered sessions. Ordered publication needs only
 * Doppler's metadataDigest; without it, or without Web Locks to keep one history
 * owner per browser profile, history stays ordinary and says so in state. */
async function openOrderedRequesterChat({ chatOptions, requesterIdentity, ports, onHold = () => {} }) {
  const { loadRuntime = () => ({ metadataDigest }), locks = globalThis.navigator?.locks, openStore } = ports;
  const ordinary = reason => createChatSession({ ...chatOptions, requesterIdentity,
    history: { mode: 'ordinary', publication: null, reason: ordinaryReason(reason) } });
  let runtime;
  try { runtime = await loadRuntime(); }
  catch (error) { return ordinary(`the Doppler partitions runtime did not load (${error?.message || error})`); }
  if (typeof runtime?.metadataDigest !== 'function') return ordinary('the installed Doppler runtime exposes no metadataDigest');
  if (typeof locks?.request !== 'function') return ordinary('this browser cannot lock one history owner per profile');
  const { database, ...bounds } = orderedPolicy.requesterHistory;
  const release = await acquireChatHistoryOwner({ name: database, locks });
  if (!release) return createChatSession({ ...chatOptions, requesterIdentity,
    canonicalHistory: refusedChatHistory({ ...LOCAL_HISTORY_IDENTITY, reason: HISTORY_OWNED_ELSEWHERE }),
    history: { mode: 'refused', publication: 'ordered', reason: HISTORY_OWNED_ELSEWHERE } });
  const hold = createHistoryHold({ name: database, locks, release });
  onHold(hold);
  // The existing localStorage workspace and drafts migrate once through the legacy import.
  return openCanonicalChatSession({ ...chatOptions, ...LOCAL_HISTORY_IDENTITY, requesterIdentity,
    history: { mode: 'transactional', publication: 'ordered',
      reason: 'Split answers retain verified publication records; whole-model answers retain their own request and response records.' },
    canonical: { name: database, ...bounds, runtime, publication: 'ordered', expectedWriterEpoch: 'stored', release: hold.release,
      ...(openStore ? { openStore } : {}) } });
}

function createSettledCloser() {
  const settled = new Set();
  return entries => Promise.allSettled(entries.map(([key, close]) => {
    if (settled.has(key)) return undefined;
    return Promise.resolve().then(close).then(value => { settled.add(key); return value; });
  }));
}

const ownerCloseEntries = (...owners) => owners.filter(Boolean).map(owner => [owner, () => owner.close?.()]);

async function failProductOpening(closeOwners, getEntries, error) {
  const settled = await closeOwners(getEntries());
  const failures = settled.filter(result => result.status === 'rejected').map(result => result.reason);
  if (failures.length) throw new AggregateError([error, ...failures], 'Canonical application opening failed');
  throw error;
}

/** The contributor search services this page uses, in order of preference. A browser with no saved choice starts
 * with web search on through whichever one is offered. */
const CONTRIBUTOR_SEARCH_SERVICES = Object.freeze(['google-browser', 'bing']);

export function createProductSession({ storage, networkOptions, swarmNetworkOptions, operationNetwork = null,
  canonical = null, ordered = null, eventTarget = window, onChanges = () => {}, onDocuments = () => {}, onSharing = () => {},
  historyPorts = {}, earning = null, participantIdentity = null, webAccess = null, webContribution = null, getCircleOwnerRequest,
  // A Node server's client API (createInferenceClient) in place of this tab's own network: conversations ask that
  // server, and this tab opens no peer connection, shares no file and contributes nothing.
  inference = null,
  // On a Node server the page's own origin is asked, without a hosted sign-in token; openProductHost names the server.
  search = inference ? createServerSearch() : createServerSearch({ baseUrl: HOSTED_API_ORIGIN, authorization: getPoolAuthToken }) }) {
  let notifySearch = () => {};
  let training, runtime, work, chat, modelCache, documents, operationSharing, closed = false, closing, ownsNetwork = false;
  const service = engine.wholeModel();
  // Local execution uses the same pinned, verified artifacts as contribution.
  // This owner never attaches a transport or offers cached files to peers.
  const localFiles = createWorkModelFiles({ getTransport: () => null, allowOrigin: !globalThis.REPLOID_SWARM_BOOTSTRAP,
    metadataOrigin: globalThis.REPLOID_SWARM_BOOTSTRAP ? eventTarget.location?.origin : null });
  const evolution = createWorkEvolution({ storage, isBusy: () => work?.getState().anyBusy === true, onChange: onChanges });
  // Bootstrap and ICE belong to the swarm host, independently of signed job routing.
  // A host with an earning account requests as its registered participant (credits/browser.js); canonical
  // participation keeps its own configured identity.
  let computers = null;
  const routePreference = createRoutePreference({ storage, eventTarget, onChange: () => chat?.refreshNetwork() });
  // The swarm reports every peer step, advertisement and failure, and each chat refresh copies and re-renders the
  // whole conversation state. In a busy room on a loaded computer that kept the page too busy to answer its peers'
  // pings for minutes, so swarm-driven refreshes are coalesced (coalesced-refresh.js).
  const networkRefresh = createCoalescedRefresh(() => chat?.refreshNetwork(), { minimumMs: NETWORK_REFRESH_MS });
  const { network: swarm } = inference ? { network: null } : openBrowserTab({ storage, eventTarget, openPeerOffers: ports => createWorkPeerOffers({ ...ports, evolution }), service, getBlockedComputers: () => computers?.getBlocked() || [],
    rankProviders: (candidates, route) => rankRoutes(candidates, routePreference.get(), routeObservations(chat?.getState().threads, route?.modelIdentity)), networkOptions: swarmNetworkOptions, canonical, ordered, webWorker: webContribution,
    ...(participantIdentity && !canonical ? { participantIdentity } : {}), onChange: () => { networkRefresh.request(); notifySearch(); } });
  computers = createComputerPreferences({ storage,
    verifyPeer: (id, signal) => swarm ? swarm.verifyPeerIdentity(id, signal) : Promise.resolve(false) });
  // A changed block list changes which models have a computer that can answer.
  let blockedKey = JSON.stringify(computers.getBlocked());
  computers.subscribe(() => {
    const next = JSON.stringify(computers.getBlocked());
    if (next === blockedKey) return;
    blockedKey = next; chat?.refreshNetwork(); notifySearch();
  });
  const getNetwork = () => {
    // A page asking a Node server opens no operation room of its own.
    if (inference && !operationNetwork) throw new Error('Peer connection is unavailable');
    if (!operationNetwork) {
      operationNetwork = createOperationRoomNetwork({ ...networkOptions(),
        requesterClient: createRequesterClient({ sdk: null, identity: createPoolIdentity('requester', {
          localOnly: true, namespace: poolConfiguration.operationNetwork.identityNamespace }) }) });
      ownsNetwork = true;
    }
    return operationNetwork;
  };
  // The person's MCP search server, used only for sends made while web search is on (Settings).
  // Web search starts on through a search contributor: the query leaves this computer for that contributor and the
  // search service, which Settings names and each answer records. A saved off, or a search server the person adds, wins.
  let defaultSearchProvider = () => '';
  const webSearch = createWebSearch({ storage, eventTarget, defaultBuiltInProvider: () => defaultSearchProvider() });
  const deviceSearch = createDeviceSearch({ source: webSearch.provider, enabled: () => webSearch.enabled(),
    server: () => webSearch.state().recipient });
  // A host may supply an attached browser (`webAccess`: { access, server, enabled, searchProvider?, failure?,
  // close? }, as browser-search.js builds it). It is its own route with its own disclosed service, offered only
  // while its host says it is authorized and on and no search server is set. Injecting it enables nothing, never
  // replaces the per-answer permission, and no other route takes over a search it started.
  const browserSearch = webAccess ? createDeviceSearch({ access: webAccess.access, accessServer: webAccess.server,
    ...(webAccess.searchProvider ? { searchProvider: webAccess.searchProvider } : {}),
    ...(webAccess.failure ? { failure: webAccess.failure } : {}),
    enabled: () => typeof webAccess.enabled === 'function' && webAccess.enabled() === true && !webSearch.state().url,
    server: () => webAccess.server }) : null;
  // Google in a contributor's dedicated browser when one offers it, otherwise a contributor's Bing search.
  const contributorSearch = createContributorSearch({ network: () => swarm?.getWebNetwork?.(), service: CONTRIBUTOR_SEARCH_SERVICES });
  // A search contributor first; otherwise the server's own search service when the deployment configures one.
  defaultSearchProvider = () => contributorSearch.qualified() ? contributorSearch.provider.searchProvider
    : search.available() ? search.state().provider || '' : '';
  const searchListeners = new Set();
  const searchStatus = Object.freeze({ ...search,
    available: () => contributorSearch.qualified() || search.available(),
    // A page that asks a Node server has no contributors: once that server has answered, no search comes later.
    mayArrive: () => !!swarm || search.state().state === 'unknown',
    arrivesWithin: contributorSearch.arrivesWithin,
    /** Whether search comes from other computers on the network here, not from this page's own server. */
    fromContributors: !!swarm,
    state: () => contributorSearch.qualified() ? { state: 'ready', provider: contributorSearch.provider.searchProvider, peer: contributorSearch.provider.searchPeer, message: 'A contributor can search the web and read public pages when the model requests it.' } : search.state(),
    subscribe(listener) { searchListeners.add(listener); const stop = search.subscribe(() => listener(searchStatus.state()));
      return () => { stop(); searchListeners.delete(listener); }; }
  });
  notifySearch = () => { for (const listener of searchListeners) listener(searchStatus.state()); };
  // `earning` (earning/attempts.js) is off unless the embedding host composes an explicitly configured client.
  const chatOptions = { service, storage, eventTarget, swarm, routePreference, getCircleOwnerRequest, ...(inference ? { inference } : {}),
    automaticSearchAllowed(route, model = null) {
      const setting = webSearch.state();
      // The default does not cover a model measured to answer wrongly from its sources; a saved on still does.
      if (!defaultSearchCovers(setting, model)) return false;
      if (route === DEVICE_SEARCH_ROUTE) return deviceSearch.qualified();
      if (route === BROWSER_SEARCH_ROUTE) return browserSearch?.qualified() === true;
      if (!setting.enabled || setting.url) return false;
      return route === CONTRIBUTOR_SEARCH_ROUTE
        ? contributorSearch.qualified() && setting.builtInProvider === contributorSearch.provider.searchProvider
        : route === SEARCH_ROUTE && search.available() && setting.builtInProvider === search.state().provider;
    },
    resolveLocalSource: (model, controls) => localFiles.prepareSource(model, { ...controls, cacheOnly: true, trustChecked: true }),
    partitions: swarm?.partitions ?? null, peers: createWorkPeerJobs({ getNetwork }),
    // Search-backed answers use the server's Brave route or the device-side route, each answer under its own
    // per-answer search permission; the device-side route's permission names the person's search server.
    retrieval: { routes: { [CONTRIBUTOR_SEARCH_ROUTE]: { ...contributorSearch, permission: 'search-answer', available: contributorSearch.qualified }, default: { provider: webSearch.provider },
      [SEARCH_ROUTE]: { provider: search.provider, extractor: search.extractor, permission: 'search-answer', available: () => search.available() },
      [DEVICE_SEARCH_ROUTE]: { provider: deviceSearch.provider, extractor: deviceSearch.extractor, permission: 'search-answer',
        available: deviceSearch.qualified },
      ...(browserSearch ? { [BROWSER_SEARCH_ROUTE]: { provider: browserSearch.provider, extractor: browserSearch.extractor,
        permission: 'search-answer', available: browserSearch.qualified } } : {}) } }, earning };
  const closeOwners = createSettledCloser();
  const failOpening = error => failProductOpening(closeOwners, () => ownerCloseEntries(
    modelCache, routePreference, webSearch, webAccess, networkRefresh, computers, swarm, chat, localFiles), error);
  // A Node server keeps its own history of what it answered; this tab keeps ordinary history.
  if (inference) return finish(createChatSession(chatOptions));
  if (canonical) return openCanonicalChatSession({ ...chatOptions, canonical,
    meshId: canonical.meshId, participantId: canonical.participantId }).then(finish).catch(failOpening);
  // Canonical participants are the authenticated swarm peer (work-swarm.js refuses another). Local
  // history keeps its stable owner; ordered disclosure binds the identity the swarm's partition owner uses.
  const requesterIdentity = () => swarm.partitions.requesterIdentity();
  let historyHold = null;
  if (ordered) return openOrderedRequesterChat({ chatOptions, requesterIdentity, ports: historyPorts, onHold: hold => { historyHold = hold; } }).then(finish).catch(failOpening);
  return finish(createChatSession({ ...chatOptions, requesterIdentity }));
  function finish(openedChat) {
    chat = openedChat;
    let cachedModels = [];
    modelCache = !swarm ? null : watchModelCache({ eventTarget, onChange: models => {
      cachedModels = models;
      chat.setCachedModels(globalThis.navigator?.gpu ? models : []);
      void swarm.shareCachedModels(models);
    } });
    const autoconnect = !swarm ? { pause() {}, resume() {}, close() {} } : startSwarmAutoconnect({ connect: async options => { await swarm.connect(options); void swarm.shareCachedModels(cachedModels); },
      enabled: () => swarm.autoConnectEnabled(), isConnected: () => {
        const state = swarm.getState();
        if (swarm.needsBootstrapRecovery()) return false;
        return state.connecting || ['connected', 'connecting', 'retrying'].includes(state.consumer?.connectionState);
      }, policy: swarmPolicy, eventTarget, onWake: networkRefresh.request,
      onError: error => console.warn('[Reploid Swarm] Discovery connection failed', error) });
    const assertOpen = () => { if (closed) throw new Error('Application session is closed'); };
    // Ordered history has one owner tab per profile; the others can ask it to hand over.
    // The handover outlives this session so a tab that handed over can ask for it back.
    const historyMode = chat.getState?.().history?.mode;
    const historyHandover = ordered && ['transactional', 'refused'].includes(historyMode)
      ? createHistoryHandover({ name: orderedPolicy.requesterHistory.database, owner: historyMode === 'transactional',
        release: () => host.close(), isIdle: () => historyIdle(chat), ownership: historyHold && chat.confirmHistoryWriter ? {
          // Saves started before now finish first. True when the tab kept the history after all.
          async suspend({ stillIdle }) {
            await chat.confirmHistoryWriter().catch(() => {});
            if (!stillIdle()) return true;
            chat.setHistoryHeld(false); historyHold.letGo();
            return false;
          },
          async resume() {
            if (!await historyHold.takeBack()) return false;
            try { await chat.confirmHistoryWriter(); } catch { historyHold.letGo(); return false; }
            chat.setHistoryHeld(true);
            return true;
          }
        } : null, ...(historyPorts.locks ? { locks: historyPorts.locks } : {}),
        ...(historyPorts.Channel ? { Channel: historyPorts.Channel } : {}), ...(historyPorts.reload ? { reload: historyPorts.reload } : {}) })
      : null;
    const host = {
      modelStorage: createModelStorage({ getState: () => chat.getState(), unload: () => chat.unloadLocalModel(),
        onRemoved: id => { cachedModels = cachedModels.filter(model => model.id !== id); chat.setCachedModels(cachedModels); } }),
      chat, swarm, computers, evolution, webSearch, search: searchStatus, deviceSearch, contributorSearch, historyHandover,
      // The browser route and, for Settings and the composer, its host's state (state, subscribe, setEnabled).
      browserSearch, browserSearchSettings: typeof webAccess?.setEnabled === 'function' ? webAccess : null,
      get training() { assertOpen(); return training ??= createBrowserTraining({ swarm }); },
      get runtime() { assertOpen(); return runtime ??= globalThis.REPLOID_DOPPLER_RUNTIME || createDopplerRuntime(); },
      get work() { assertOpen(); return work ??= createWorkSession({ service, storage, inference: chat.inference, evolution, peers: createWorkPeerJobs({ getNetwork }) }); },
      get documents() { assertOpen(); return documents ??= createDocumentAssistant({ executor: createLocalPackExecutor(),
        network: inference && !operationNetwork ? null : getNetwork(), onChange: onDocuments }); },
      get operationSharing() { assertOpen(); return operationSharing ??= createOperationParticipation({ networkOptions, onChange: onSharing }); },
      connectOperations(network) { assertOpen(); if (ownsNetwork) void operationNetwork?.close?.(); ownsNetwork = false; operationNetwork = network; documents?.connectNetwork(network); },
      resume() { if (!closed) autoconnect.resume(); },
      async pause() {
        autoconnect.pause(); computers.cancel(); work?.cancelAll(); chat.cancelAll(); chat.cancelModelDownload(); documents?.cancel();
        return Promise.allSettled([training?.disconnect(), swarm?.disconnect({ automatic: true }), operationSharing?.stop()]);
      },
      close() {
        if (closing) return closing;
        closed = true;
        // Requester-owned history must report unsettled cleanup; ordinary history never did.
        const requesterOwned = !!canonical || chat.getState?.().history?.mode === 'transactional';
        const owners = [...ownerCloseEntries(routePreference, webSearch, webAccess, networkRefresh, autoconnect, modelCache,
          computers, training, localFiles, swarm, work, chat, documents, ownsNetwork ? operationNetwork : null),
          ...(operationSharing ? [[operationSharing, () => operationSharing.stop()]] : [])];
        closing = closeOwners(owners).then(results => {
          const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
          if (requesterOwned && failures.length) throw new AggregateError(failures, 'Canonical application cleanup failed');
          return results;
        }).catch(error => { closing = null; throw error; });
        return closing;
      }
    };
    // Sharing specialized operations opens an operation room; a page on a Node server has none, so it offers none.
    if (inference) delete host.operationSharing;
    return host;
  }
}
