/**
 * The Computers pane as a view record: the account, your computers, the public network and this computer.
 * Framework-free and DOM-free. Every line is composed from the decisions the vanilla pane used
 * (network-controls.js, contribution-models.js, fleet-account-view.js, private-computers-view.js,
 * computer-preferences-view.js, service-credit-text.js), so both interfaces state the same facts.
 * Nothing here grants, admits or changes anything; the host does.
 */
import { projectNetworkPeers } from '../../ui/pool-home/network-controls.js';
import { computerLabel } from '../../ui/pool-home/computer-labels.js';
import { hardwareText } from '../../ui/pool-home/execution-ribbon.js';
import { preparationStatus } from '../../ui/pool-home/model-preparation.js';
import { localOutputTokenUsage, recordedOutputTokenText, reportedOutputTokenUsage } from './computer-token-usage.js';
import { formatByteSize } from '../../../../shared/host/byte-size.js';
import { fileSharingStatus } from './settings.js';
import { projectProduction, modelSupplyText, suggestedModelId } from '../../ui/pool-home/contribution-models.js';
import { creditDetails, creditTiles } from '../../ui/pool-home/fleet-account-view.js';
import { hasBrowserModelOrigin, modelExecutionState, modelFamilies, modelVariantLabel, modelVariants } from '../../ui/components/model-select.js';
import { sameModelVariant } from '../../ui/pool-home/model-providers.js';
import { projectProviderEligibility, reachablePeerIds } from '../chat-view.js';
import { automaticSharingModel, modelKey, localBindingLimitMessage } from './model-state.js';
import { computerRecord, inferenceOffer, isConnectionId, isDigest, isParticipantId, isRecordId, offerAvailability } from '../../../../packages/reploid/src/contracts/computer-records.js';

export { creditDetails, creditTiles };
export { creditAccounts, creditActivity } from '../../ui/pool-home/service-credit-text.js';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : 'Not reported';
const CONNECTION_PATH_LABELS = { relayed: 'Relayed', direct: 'Direct' };

function accountStatus(state) {
  if (state.busy) return 'Working…';
  if (!state.signedIn) return 'Account key unavailable';
  if (state.account) return '';
  return state.keyFingerprint ? `Account key ${state.keyFingerprint}` : 'Account key ready';
}

function modelLabelFor(state, modelId, modelIdentity) {
  const fleetModel = state?.privateComputers?.models?.find(item => item.identity === modelIdentity || item.id === modelId);
  if (fleetModel?.name) return fleetModel.name;
  const catalogModel = (state?.models || []).find(item => (modelIdentity && item.identity === modelIdentity) || (modelId && item.id === modelId));
  return catalogModel?.name || modelId || '';
}

function privateRowStatus(row, state) {
  if (row.preparing) return 'Loading';
  const model = row.resident ? modelLabelFor(state, null, row.resident.modelIdentity) : '';
  if (model) return `Online · ${model}`;
  return row.requester ? 'Connected · requester' : 'Online';
}

function livePrivateComputer(state, participantId) {
  const fleet = state?.privateComputers;
  if (!fleet?.connected) return null;
  // Requester identity is directly observed on the local bridge; never inherit sibling resident models.
  if (fleet.requester?.participantId === participantId) return 'Connected · requester';
  const row = (fleet.computers || []).find(item => item.online && item.observedParticipantId === participantId);
  return row ? privateRowStatus(row, state) : null;
}

function meshPeerLabel(peer, state) {
  const model = peer.model ? modelLabelFor(state, peer.model, peer.modelIdentity) : '';
  if (peer.readiness === 'executing') return model ? `Serving ${model}` : 'Serving';
  if (peer.readiness === 'loading') return model ? `Loading ${model}` : 'Loading';
  return peer.readiness === 'ready' && model ? `Online · ${model}` : 'Online';
}

function liveMeshComputer(state, participantId) {
  const network = state?.network || {};
  const consumerPeers = network.consumer?.peers || [];
  const connections = network.connections ?? network.consumer?.connections;
  const open = reachablePeerIds({ peers: consumerPeers, connections });
  const match = consumerPeers.find(item => item.identityVerified === true
    && open.has(item.peerId)
    && (item.participantId === participantId || item.computerId === participantId));
  return match ? meshPeerLabel(match, state) : null;
}

const EARNING_STATUS = Object.freeze({
  connecting: 'Connecting…',
  earning: 'Earning when this browser answers',
  'uncredited-model': 'The model in this browser earns no credits',
  'other-tab': 'Another tab is earning for this browser'
});

/** The Earn with this browser switch: on only while this browser is a listed computer and its choice is on. */
function projectBrowserEarning(fleetState, state) {
  const network = state?.network?.earning ?? null;
  const enrolled = !!fleetState.browserComputerId
    && (fleetState.account?.computers || []).some(row => row.participantId === fleetState.browserComputerId && row.revokedAt === undefined);
  const enabled = enrolled && network?.enabled === true;
  if (!enabled) return { available: !!network, enabled: false, status: '' };
  const status = network.phase === 'failed' ? network.error || 'Could not connect' : EARNING_STATUS[network.phase] || 'Waiting for a model in this browser';
  return { available: true, enabled: true, status };
}

/** One listed computer's line: what it is doing, or that this browser has not seen it on the network. */
function accountComputerStatus({ live, thisBrowser, observedNetwork, fingerprint }) {
  if (live) return `${live} · ${fingerprint}`;
  if (thisBrowser) return `This browser · ${fingerprint}`;
  return observedNetwork ? `${fingerprint} · Not observed` : fingerprint;
}

function projectAccountComputer(row, state, browserComputerId = '') {
  if (row.revokedAt) {
    return { id: row.participantId, name: row.name || 'Computer', status: `${row.fingerprint} · Removed`, online: false, hasGrant: false, removable: false };
  }
  const thisBrowser = row.participantId === browserComputerId;
  const serving = thisBrowser && state?.network?.earning?.phase === 'earning' ? 'Earning' : null;
  const live = serving || (state ? livePrivateComputer(state, row.participantId) || liveMeshComputer(state, row.participantId) : null);
  const observedNetwork = Boolean(state?.privateComputers?.connected || state?.network?.consumer?.connectionState === 'connected');
  const status = accountComputerStatus({ live, thisBrowser, observedNetwork, fingerprint: row.fingerprint });
  return {
    id: row.participantId,
    name: row.name || 'Computer',
    status,
    online: Boolean(live),
    hasGrant: row.grant?.schema === 'reploid.account-computer-grant/v1',
    removable: true
  };
}

const PAIRING_STATUS_MESSAGES = {
  open: 'Waiting for the computer…',
  claimed: 'Check the fingerprint on that computer, then confirm.',
  confirmed: 'Paired. Start its host, then choose Use for answers.',
  expired: 'This code expired. Close and make a new one.',
  cancelled: 'Cancelled.'
};

function projectFleetPairing(pairing, fleetState) {
  if (!pairing) return null;
  return {
    state: pairing.state,
    code: pairing.code || '····-····',
    command: pairing.command || `npx reploid join ${pairing.code}`,
    computer: pairing.computer?.name || 'Waiting for the computer…',
    fingerprint: pairing.computer?.fingerprint || '—',
    status: fleetState.error || PAIRING_STATUS_MESSAGES[pairing.state] || '',
    canConfirm: !fleetState.busy && pairing.state === 'claimed',
    confirmed: pairing.state === 'confirmed'
  };
}

/** The service-credit account (host/fleet-account.js), as Computers › Your account states it. */
export function projectFleetAccount(port, state = null) {
  const fleetState = port?.state?.();
  if (!fleetState?.available) return fleetState?.loaded === false ? { available: false, loading: true } : { available: false };
  const account = fleetState.account;
  const accountId = account ? String(account.account?.id ?? account.id ?? '') : '';
  return {
    available: true,
    busy: !!fleetState.busy,
    signedIn: !!fleetState.signedIn,
    hasAccount: !!account,
    verified: account ? account.account?.verified === true : false,
    accountId,
    keyId: fleetState.keyId || '',
    keyFingerprint: fleetState.keyFingerprint || '',
    // With an account the numbers speak; the line is only for key status and work in progress.
    status: accountStatus(fleetState),
    balance: creditTiles(account?.credits),
    inviteRequired: fleetState.client?.accountCreation === 'invite',
    balanceDetails: creditDetails(account?.credits),
    computers: (account?.computers || []).map(row => projectAccountComputer(row, state, fleetState.browserComputerId)),
    earning: projectBrowserEarning(fleetState, state),
    activityKey: account ? `${accountId}:${account.credits.balance}:${account.credits.held}` : '',
    error: fleetState.error || '',
    pairing: projectFleetPairing(fleetState.pairing, fleetState)
  };
}

/** The paired desktop's line under "Connect a desktop" (owner-pairing-view.js). */
export function ownerPairingStatus(current) {
  if (!current) return 'Not paired';
  if (current.status === 'pairing') return `Waiting for desktop confirmation on ${current.hostLabel}…`;
  if (current.status === 'online') {
    const path = current.transportPath ? ` · ${current.transportPath}` : '';
    const model = current.readyModel ? ` · ${current.readyModel}` : '';
    return `Paired with ${current.hostLabel} · Online${path}${model}`;
  }
  if (current.status === 'offline') return `${current.hostLabel} · Offline`;
  return 'Not paired';
}

/** Your private computers (host/private-computers.js): one row per enrolled computer with its reported facts. */
export function projectPrivateComputers(fleet) {
  if (!fleet) return { available: false };
  const requesterId = fleet.requester?.id ? String(fleet.requester.id) : '';
  return {
    available: true,
    connected: !!fleet.connected,
    hasRequester: !!fleet.requester,
    requesterId,
    status: fleet.connected ? `${fleet.computers.filter(row => row.online).length} online · via ${fleet.requester.name}` : fleet.connecting ? 'Connecting…' : 'Not connected',
    error: fleet.error || '',
    activityKey: JSON.stringify([requesterId, (fleet.computers || []).map(row => [row.id, row.activeRequests ?? 0, row.queuedRequests ?? 0])]),
    computers: (fleet.computers || []).map(row => {
      const online = fleet.connected && row.online;
      const queued = row.queuedRequests > 0 ? ` · ${row.queuedRequests} queued` : '';
      const status = !online ? 'Offline' : row.requester && !row.resident ? `Online · requester${queued}`
        : row.activeRequests > 0 ? `Active${queued}` : row.preparing ? 'Loading'
          : row.preferences?.enabled === false ? 'Paused' : row.resident ? 'Ready' : row.requester ? 'Online · requester' : 'Online · no model loaded';
      const model = fleet.models?.find(item => item.identity === row.resident?.modelIdentity);
      const facts = [
        ['Model', online && row.resident ? model?.name || row.resident.modelIdentity : 'None reported'],
        ['Role', online && row.resident ? row.resident.mode === 'partition' ? `Split model · stage ${row.resident.stageIndex + 1}` : 'Whole model' : row.requester ? 'Requester' : 'No active role'],
        ['Active work', online ? row.queuedRequests > 0 ? `${row.activeRequests ?? 0} active · ${row.queuedRequests} queued` : String(row.activeRequests ?? 'Not reported') : 'Unknown']
      ];
      if (online && Number.isFinite(row.resident?.gpuBytes)) {
        const threads = Number.isSafeInteger(row.resident?.cachedContexts) && row.resident.cachedContexts > 0
          ? ` · ${row.resident.cachedContexts} cached ${row.resident.cachedContexts === 1 ? 'thread' : 'threads'}` : '';
        facts.push(['Resident GPU use', formatByteSize(row.resident.gpuBytes) + threads]);
      }
      facts.push(['Available GPU budget', online ? formatByteSize(row.freeGpuBytes) : 'Unknown'], ['Available system memory', online ? formatByteSize(row.freeHostBytes) : 'Unknown']);
      return { id: row.id, name: row.name, status, tone: !online ? 'unavailable' : row.preparing || row.preferences?.enabled === false ? 'pending' : 'ready', facts };
    })
  };
}

/**
 * The public network's switch. While discovery is plainly connected its label states readiness, which is what a
 * person needs ("Ready on 2 computers", "No computers ready", "Finding computers…"); the transport's own state
 * stays in `state` for diagnostics and tests, and is worded only when it needs attention.
 */
function connectionView(network, { ready = 0, forModel = false, searching = false } = {}) {
  const discoveryState = network.introductionState ?? network.consumer?.connectionState;
  const active = network.connecting || ['connected', 'connecting', 'retrying', 'awaiting-introduction'].includes(discoveryState);
  const surviving = !active && network.consumer?.connectionState === 'connected';
  const privateScope = network.discoveryScope === 'private';
  const state = network.connecting || discoveryState === 'connecting' ? 'connecting'
    : discoveryState === 'awaiting-introduction' ? 'awaiting-introduction'
      : discoveryState === 'retrying' ? 'retrying' : active ? 'connected' : surviving ? 'interrupted' : 'disconnected';
  const readiness = ready > 0 ? `Ready on ${plural(ready, 'computer')}`
    : searching ? 'Finding computers…' : `No computers ready${forModel ? ' for this model' : ''}`;
  const label = { connecting: 'Connecting…', 'awaiting-introduction': privateScope ? 'Needs an invitation' : 'Finding computers…',
    retrying: 'Reconnecting…', connected: readiness, interrupted: 'Discovery interrupted', disconnected: 'Disconnected' }[state];
  const detail = state === 'connecting' ? 'Connection requested. Waiting for network discovery.'
    : state === 'awaiting-introduction' ? privateScope ? 'Open an invitation from another computer to continue.' : ''
      : state === 'retrying' ? 'Discovery interrupted. Retrying; existing computer connections may still work.'
        : state === 'interrupted' ? 'Existing peer connections may still work. Retry discovery to find other computers.'
          : state === 'connected' ? ''
            : 'Connect to discover computers. Model readiness is reported separately.';
  return { on: typeof network.paused === 'boolean' ? !network.paused : !!active || surviving, label, state, statesReadiness: state === 'connected',
    detail: !active && !surviving && network.paused === false ? 'Waiting to reconnect.' : detail, privateScope };
}

/** One whole model's provider decisions by connection. They are the catalog's own (projectProviderEligibility). */
function providerDecisions(state, selectionId, { peers, connections }) {
  const model = selectionId ? (state.models || []).find(row => !row.partition && !row.fleet && modelKey(row) === selectionId) : null;
  const decisions = new Map(model ? projectProviderEligibility({ model, peers, connections }).map(row => [row.peerId, row]) : []);
  const provides = id => {
    const decision = decisions.get(id);
    return !!decision && (decision.stage === null || decision.stage === 'no-capacity');
  };
  return { model, decisions, provides };
}

/**
 * Per computer: whether this page has an open connection to it and, for the selected whole model, whether the catalog
 * counts it as a provider, over the inputs chat-session.js gives projectChatCatalog, so it matches what Send does. The
 * reason code remains available for diagnostics. The details name a model's readiness only in a list filtered to that
 * model: beside a computer that serves another model, a "No" for the composer's selection reads as a fault.
 */
function selectionFacts(state, selected, filteredId) {
  const network = state.network || {};
  const connections = network.connections ?? network.consumer?.connections;
  const peers = network.consumer?.peers || [];
  const open = reachablePeerIds({ peers, connections });
  const { model, decisions, provides } = providerDecisions(state, selected, { peers, connections });
  const filtered = providerDecisions(state, filteredId, { peers, connections });
  const reasonFor = (id, reachable) => {
    if (!model) return '';
    const decision = decisions.get(id);
    const withheld = decision?.stage === null && Array.isArray(model.reachableProviderIds) && !model.reachableProviderIds.includes(id);
    return (withheld ? 'route-withheld' : decision ? decision.reason : reachable ? 'no-advertisement' : 'unreachable') || 'eligible';
  };
  return id => {
    const reachable = open.has(id);
    const facts = [['Reachable', reachable ? 'Yes' : 'No']];
    if (filtered.model) facts.push([`Ready for ${modelVariantLabel(filtered.model)}`, filtered.provides(id) ? 'Yes' : 'No']);
    return { reachable, eligibility: reasonFor(id, reachable), provides: provides(id), facts };
  };
}

/** What a computer offers, with readiness for each: "Compute · Ready / Model files · Sharing", or "Nothing". */
export function offerText({ compute = '', files = '' } = {}) {
  return [compute && 'Compute · ' + compute, files && 'Model files · ' + files].filter(Boolean).join(' / ') || 'Nothing';
}

function rosterOffers(offers) {
  return { offers: offerText(offers), sharingFiles: offers.files === 'Sharing' };
}

/**
 * Connections that are one computer, by what each connection proves: its verified signing key, or a verified link
 * from its computer's requester key to that key (peer-identity.js signComputerLink, the snapshot's `computerId`).
 * An advertised name, GPU or unverified field never groups. Unverified connections stay on their own.
 */
function computerKeys(state) {
  const keys = new Map();
  for (const source of [state.network?.consumer, state.network?.supplier]) for (const peer of source?.peers || []) {
    if (peer.identityVerified !== true || !isParticipantId(peer.participantId)) continue;
    const key = isParticipantId(peer.computerId) ? peer.computerId : peer.participantId;
    if (!keys.has(peer.peerId) || key !== peer.participantId) keys.set(peer.peerId, { key, participantId: peer.participantId });
  }
  return keys;
}

const SERVING = ['ready', 'executing', 'busy', 'loading', 'preparing'];

// A roster connection's inference offer (reploid.offer/1), from the phase network-controls.js merges from its
// advertisement and any split-model stage it reports. A connection that has advertised nothing offers nothing.
const ROSTER_READINESS = { ready: 'ready', executing: 'ready', busy: 'busy', loading: 'preparing', preparing: 'preparing', stopping: 'stopping', failed: 'failed' };
const READINESS_RANK = ['ready', 'busy', 'preparing', 'stopping', 'failed', 'unavailable'];
function rosterInferenceOffer(peer) {
  const readiness = peer.executionType ? ROSTER_READINESS[peer.phase] : null;
  if (!readiness) return null;
  const stage = peer.executionType === 'partition';
  return inferenceOffer({ connectionId: isConnectionId(peer.id) ? peer.id : null, readiness,
    modelId: isRecordId(peer.modelId) ? peer.modelId : null, modelIdentities: isDigest(peer.modelIdentity) ? [peer.modelIdentity] : [],
    adapterIdentities: [...new Set((peer.adapterIdentities || []).filter(isDigest))], execution: stage ? 'model-stage' : 'whole-model',
    stageIndex: stage && Number.isSafeInteger(peer.partitionIndex) && peer.partitionIndex >= 0 ? peer.partitionIndex : null });
}
const bestOffer = offers => offers.filter(Boolean).sort((a, b) => READINESS_RANK.indexOf(a.readiness) - READINESS_RANK.indexOf(b.readiness))[0] || null;
/**
 * The compute word of an inference offer. A connection that has advertised no offer has none, so a connection still
 * in its transport 'preparing' phase offers nothing (owner rule): only an advertised offer reads as "Preparing".
 * OWNER: a busy or failed offer still offers compute (the row's `inference.offered`) with no capacity, but its word
 * stays empty ("Nothing"), as it read before these records; the wording is the owner's to change.
 */
const computeText = offer => ({ ready: 'Ready', preparing: 'Preparing' })[offer?.readiness] || '';

/** Only the chat catalog's sendable connections get a shortcut, never an advertised name or a busy provider. */
function readySelections(models, selectionId) {
  const byConnection = new Map();
  for (const model of models || []) {
    if (model.partition || model.fleet || modelExecutionState(model, 'network').status !== 'ready') continue;
    if (selectionId ? modelKey(model) !== selectionId : model.adapters?.length) continue;
    for (const id of model.reachableProviderIds || []) byConnection.set(id, model);
  }
  return byConnection;
}

function rosterGroups(state, keys) {
  const groups = new Map();
  for (const peer of projectNetworkPeers(state)) {
    const key = keys.get(peer.id)?.key || 'connection:' + peer.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(peer);
  }
  return groups;
}

function computerIdsByLabel(computers) {
  const byLabel = new Map();
  for (const { own, label } of computers) {
    if (!byLabel.has(label)) byLabel.set(label, []);
    byLabel.get(label).push(own.id);
  }
  return byLabel;
}

const hasChatCatalog = state => state.models?.some(model => Array.isArray(model.reachableProviderIds));

function readyChatModel(peer, admitted, chosen, blocked) {
  if (blocked || !chosen.reachable || peer.phase !== 'ready' || peer.executionType !== 'whole-model') return null;
  return admitted && admitted.id === peer.modelId && admitted.identity === peer.modelIdentity ? admitted : null;
}

function peerTone(phase, sharingFiles) {
  if (['ready', 'executing'].includes(phase)) return 'ready';
  if (['loading', 'preparing', 'connecting', 'connected', 'waiting'].includes(phase)) return 'pending';
  if (phase === 'failed') return 'error';
  // A computer that only shares files is doing its whole job; it must not look like one that cannot be used.
  return sharingFiles && (!phase || ['idle', 'unknown'].includes(phase)) ? 'ready' : 'unavailable';
}

function peerReadiness(peer, { chatModel, catalog, filtered, sharingFiles }) {
  const stageReady = peer.phase === 'ready' && peer.executionType === 'partition';
  const unavailable = catalog && !chatModel && peer.phase === 'ready' && !stageReady;
  const inactive = !SERVING.includes(peer.phase) && !['model-mismatch', 'unknown-model-version'].includes(peer.phase);
  return {
    status: stageReady ? 'Stage ready' : unavailable ? 'Unavailable' : peer.status,
    tone: unavailable ? 'unavailable' : peerTone(peer.phase, sharingFiles),
    model: chatModel ? modelVariantLabel(chatModel) : peer.model,
    chatSelectionId: chatModel ? modelKey(chatModel) : null,
    quiet: inactive && !sharingFiles,
    // One prepared stage cannot answer a whole chat. Keep it with file-only and idle offers.
    folded: !filtered && (stageReady || unavailable || inactive),
  };
}

/** The roster rows, one per computer, filtered to one model's serving computers when a filter is set (network-controls.js renderPeerRows). */
function peerRows(state, filter, names, selected) {
  const selection = selectionFacts(state, selected, filter?.selectionId);
  const ready = readySelections(state.models, filter?.selectionId);
  const catalog = hasChatCatalog(state);
  // Each connection's weight-supply offer is its announced file inventory (custody exchange getState().offers); its
  // inference offer comes from its own advertisement.
  const fileOffers = new Map((state.network?.files?.offers || []).filter(offer => offer?.connectionId).map(offer => [offer.connectionId, offer]));
  const serves = peer => !filter || (peer.executionType === 'whole-model' && !peer.blocked
    && (!filter.model || peer.modelId === filter.model.id && peer.modelIdentity === filter.model.identity) && filter.providers.includes(peer.id));
  const keys = computerKeys(state);
  const groups = rosterGroups(state, keys);
  const computers = [...groups].map(([key, members]) => {
    const inference = new Map(members.map(peer => [peer.id, rosterInferenceOffer(peer)]));
    const offers = [bestOffer([...inference.values()]), members.map(peer => fileOffers.get(peer.id)).find(Boolean) || null].filter(Boolean);
    // A verified computer is a reploid.computer/1 record: its identity, its connections and the keys they proved, and
    // its offers. An unverified connection is no computer record; it keeps its own offers.
    let record = null;
    if (!key.startsWith('connection:')) {
      try {
        record = computerRecord({ computerId: key, offers,
          connections: members.map(peer => ({ connectionId: peer.id, participantId: keys.get(peer.id)?.participantId ?? null })) });
      } catch { record = null; }
    }
    const choices = new Map(members.map(peer => [peer.id, selection(peer.id)]));
    // The connection routing considers for the selected model (it serves a model), else the computer's own connection.
    const primary = members.find(peer => ready.has(peer.id)) || members.find(peer => choices.get(peer.id).provides) || members.find(peer => SERVING.includes(peer.phase))
      || members.find(peer => peer.phase === 'model-mismatch') || members.find(peer => peer.modelId) || members.find(peer => keys.get(peer.id)?.participantId === key) || members[0];
    // The computer is named by its own connection: the one holding the key every other connection links to.
    const own = members.find(peer => keys.get(peer.id)?.participantId === key) || primary;
    return { key, members, primary, own, label: computerLabel(state, keys.get(own.id)?.key || own.id), choices, record, offers: record?.offers ?? offers, inference };
  }).filter(computer => computer.members.some(serves));
  const byLabel = computerIdsByLabel(computers);
  const views = computers.map(({ key, members, primary: peer, own, label, choices, record, offers, inference }) => {
    const same = byLabel.get(label);
    let suffix = 6;
    while (suffix < own.id.length && same.some(id => id !== own.id && id.slice(-suffix) === own.id.slice(-suffix))) suffix++;
    const serving = SERVING.includes(peer.phase);
    const now = Date.now();
    const sharingFiles = offerAvailability({ offers }, 'weight-supply', now).available;
    const identityOf = id => { const participant = keys.get(id)?.participantId || state.computerIdentities?.get(id) || ''; return isParticipantId(participant) ? participant : ''; };
    const identity = isParticipantId(key) ? key : identityOf(peer.id), ownIdentity = identityOf(own.id);
    const contribution = peer.contribution;
    const chosen = choices.get(peer.id);
    const blocked = members.some(member => member.blocked === true);
    const chatModel = readyChatModel(peer, ready.get(peer.id), chosen, blocked);
    return {
      id: peer.id,
      rosterId: key,
      reachable: chosen.reachable,
      eligibility: chosen.eligibility,
      selection: chosen.facts,
      outputTokens: reportedOutputTokenUsage({ providedOutputTokens: contribution?.outputTokens, consumedOutputTokens: contribution?.consumedOutputTokens }),
      computer: record,
      // Two facts, kept apart: whether this computer offers compute now, and whether it has capacity for new work.
      inference: offerAvailability({ offers }, 'inference', now),
      ...rosterOffers({ compute: members.map(member => member.phase === 'model-mismatch' ? member.status : computeText(inference.get(member.id))).sort((a, b) => (b === 'Ready') - (a === 'Ready'))[0] || '',
        files: sharingFiles ? 'Sharing' : '' }),
      name: same.length > 1 ? `${label} · connection ${own.id.slice(-suffix)}` : label,
      ...peerReadiness(peer, { chatModel, catalog, filtered: !!filter, sharingFiles }),
      phase: peer.phase || 'connected',
      state: peer.state,
      hardware: hardwareText(peer.hardware),
      detail: serving && peer.phase === 'ready' ? (peer.partitionIndex === null ? '' : peer.detail) : peer.detail,
      progress: peer.progress ? { value: peer.progress.value, max: peer.progress.max } : null,
      blocked,
      identity,
      // Every connection of this computer, its own first: a block covers each, a name is saved for the first.
      members: [own, ...members.filter(member => member !== own)].map(member => ({ id: member.id, identity: identityOf(member.id) })),
      localName: ownIdentity ? names?.[ownIdentity] ?? '' : '',
      blockNote: !blocked ? 'Stops your requests on this computer. It can still see the network.'
        : identity && state.blockedComputers?.has(identity) ? 'Blocked on this computer. It can still see the network.'
          : 'This connection only. An unverified computer may reconnect unblocked.',
      connection: [
        ['Connection', CONNECTION_PATH_LABELS[peer.connectionPath] || 'Not observed'],
        ['Identity', peer.authenticated ? 'Authenticated' : 'Not observed'],
        ['Execution', peer.partitionIndex === null ? peer.executionType === 'whole-model' ? 'Whole model' : 'Not reported' : `Stage ${peer.partitionIndex + 1}`]
      ],
      usage: [
        ['Input tokens', count(contribution?.inputTokens)],
        ['Served receipts', count(contribution?.served)],
        ['Consumed receipts', count(contribution?.consumed)]
      ],
      ids: [...members.map(member => [members.length === 1 ? 'Connection ID'
        : 'Connection ID · ' + (computeText(inference.get(member.id)) || member.modelId ? 'compute' : fileOffers.has(member.id) ? 'model files' : 'requests'), member.id]),
        ['Attempt ID', peer.attemptId || 'Not reported'], ['Model ID', peer.modelIdentity || 'Not reported']]
    };
  });
  return views.sort((a, b) => Number(!!b.chatSelectionId) - Number(!!a.chatSelectionId) || Number(a.folded) - Number(b.folded));
}

function localRosterUsage(state) {
  const network = state.network || {};
  const usage = state.computerUsage;
  const supply = network.weightSupply;
  const inventory = network.files?.inventory || supply?.inventory;
  const offered = (inventory?.files || []).filter(file => inventory.sharing && file.offered);
  const readyAdapters = new Set(network.localOffers?.filter(offer => offer.kind === 'inference' && offer.readiness === 'ready')
    .flatMap(offer => offer.adapterIdentities || []) || []);
  const names = new Map((state.models || []).flatMap(model => [...(model.availableAdapters || []), ...(model.adapters || [])])
    .map(adapter => [adapter.identity, adapter.name || adapter.id]));
  return [
    ['Requests served', usage?.supplied?.available ? count(usage.supplied.requests) : 'Not recorded'],
    ['Requests made', usage?.consumed?.available ? count(usage.consumed.requests) : 'Not recorded'],
    ['Model weight files offered', inventory ? count(offered.filter(file => file.role === 'model-weights').length) : 'Not reported'],
    ['Verified shard pieces stored', supply ? count((supply.pieces || []).filter(piece => piece.state === 'verified').length) : 'Not reported'],
    ['Shard piece transfers served', supply ? count(supply.servedTransfers) : 'Not reported'],
    ['Adapter files offered', inventory ? count(offered.filter(file => file.role === 'adapter').length) : 'Not reported'],
    ['Adapters ready for inference', readyAdapters.size ? [...readyAdapters].map(identity => names.get(identity) || identity).join(', ') : 'None']
  ];
}

function localRosterRow(state, network, device) {
  const contribution = network.contribution || {};
  const modelId = contribution.modelId || contribution.descriptor?.modelId;
  const model = (state.models || []).find(row => row.id === modelId);
  const connected = network.consumer?.peerId || network.supplier?.peerId;
  return {
    id: 'this-computer', name: 'This computer', status: device.summary.replace(/^· /, ''),
    phase: needsModelUpdate(network) ? 'model-mismatch' : contribution.phase || 'idle', state: contribution.phase || 'idle',
    tone: needsModelUpdate(network) ? 'unavailable' : contribution.ready ? 'ready' : contribution.phase === 'loading' ? 'pending' : 'unavailable',
    model: model?.name || modelId || 'No model shared',
    hardware: hardwareText(contribution.hardware || state.localModel?.hardware), detail: '', progress: null,
    quiet: false, blocked: false, reachable: !!connected, eligibility: '', selection: [],
    sharingFiles: device.sharingFiles, offers: device.offers, identity: '', members: [], localName: '', blockNote: '',
    connection: [['Connection', connected ? 'Connected' : 'Not connected'], ['Usage window', device.usageScope]],
    outputTokens: localOutputTokenUsage(state.computerUsage),
    usage: localRosterUsage(state),
    ids: [['Connection ID', connected || 'Not connected'], ['Model ID', model?.identity || contribution.modelIdentity || 'Not reported']]
  };
}

/** Where local models cannot be stored or run: the short form of state.localDownloadIssue, whose sentence the pane shows once. */
const unavailablePlace = state => state.zeroRequesterWeights ? 'on this computer' : 'in this browser';

const needsModelUpdate = network => network.sharing && ['replaced', 'different', 'removed'].includes(network.modelRelease);

/** Why an enabled Answer requests switch serves nothing; '' when a downloaded model could be served. */
const answeringBlocked = (state, network, inventory) => network.paused ? 'Public network is off'
  : inventory.localUnavailable ? 'unavailable ' + unavailablePlace(state)
    : inventory.unavailable ? 'the downloaded model cannot run here' : inventory.hasDownload ? '' : 'no model is downloaded';

/** The Answer requests switch while it is on and serves nothing. A model that is downloaded is not awaited. */
const idleComputeLabel = (state, network, inventory) => network.paused ? 'Waiting for Public network'
  : inventory.localUnavailable ? 'On · unavailable ' + unavailablePlace(state)
    : inventory.hasDownload ? 'On · not answering yet' : 'On · waiting for a downloaded model';

/**
 * What this computer answers with now and, beside it, whose files it shares. A switch that is on without a served
 * model says why nothing is served; file sharing is its own offer and is never folded into answering.
 */
function servingSummary(network, { computeOn, filesOn, computeLabel, blocked, sharedName, sharingFiles, offerPaused, cleanupPending }) {
  if (cleanupPending) return '· Cleanup not confirmed';
  if (network.stopping) return '· Stopping';
  const phase = network.contribution?.phase, served = sharedName || 'the selected model';
  const fileModel = network.files?.model?.name || network.files?.model?.id || '';
  const serving = { loading: `${preparationStatus(network.contribution?.progress).status} · ${served}`, executing: `Answering a request with ${served}`, ready: `Ready to answer with ${served}` };
  const answering = needsModelUpdate(network) ? 'Your computer needs an update to keep answering with this model' : phase === 'loading' || network.sharing ? serving[phase] || `${computeLabel} · ${served}`
    : computeOn ? 'Not answering' + (blocked ? `: ${blocked}` : ' yet') : '';
  const files = !sharingFiles ? '' : answering && fileModel && fileModel === sharedName ? 'sharing its files' : `sharing ${fileModel || 'model'} files`;
  // "Paused" only once an offer this browser chose stands paused.
  const idle = sharingFiles ? 'Not answering' : filesOn ? 'Not answering · no files to share yet' : offerPaused ? 'Paused' : 'Not sharing';
  return '· ' + [answering || idle, files].filter(Boolean).join(' · ');
}

/**
 * The defaults and the way out. The switches are opt-out: only those that are on are named as defaults, and only
 * while the person has not chosen (a saved choice is theirs, not a default).
 */
function contributionDisclosure(network, { computeOn, filesOn, introductions }) {
  if (!computeOn && !filesOn) return 'Sharing stays off until you turn it on.';
  const allOn = computeOn && filesOn && introductions;
  const defaults = network.contributionChosen !== false ? '' : allOn ? 'On by default. ' : 'Some switches start on. ';
  return defaults + 'Uses only downloaded models while this tab is open. Choices are saved.';
}

/** A stored model that exceeded a GPU limit has files here but cannot be offered for inference. */
function localInventory(state) {
  const downloaded = projectProduction(state).local.map(model => model.name || model.id);
  const stored = (state.models || []).filter(model => model.localStored && !model.partition && !model.adapters?.length);
  const filesHere = [...new Set([...downloaded, ...stored.map(model => model.name || model.id)])];
  return {
    downloaded: filesHere.length ? `Downloaded here: ${filesHere.join(' · ')}` : 'No model is downloaded here.',
    hasDownload: filesHere.length > 0,
    localUnavailable: !!state.localDownloadIssue || !!state.zeroRequesterWeights || state.localGraphics?.status === 'unavailable',
    unavailable: state.localDownloadIssue || (!downloaded.length && stored[0]?.localLoadError) || '',
  };
}

function contributionActivity(network, { sharingFiles, cleanupPending, usage }) {
  return {
    active: !!(network.sharing || network.stopping || sharingFiles || cleanupPending || network.contribution?.phase === 'loading'),
    hasUsage: [usage?.supplied, usage?.consumed].some(row => row && row.available !== false && (row.outputTokens > 0 || row.unmeasured || row.requests > 0)),
  };
}

/** "This computer": what it shares, what it recorded and how far its preparation got (network-controls.js). */
function deviceView(state, network) {
  const usage = state.computerUsage;
  const cleanupPending = network.contribution?.unsettledOwners > 0;
  const tokens = localOutputTokenUsage(usage);
  const breakdown = usage?.consumedBySource;
  let scope = `Last ${usage?.supplied?.limit ?? 200} requests.`;
  if (usage?.consumed?.available && breakdown) scope += ` Local: ${recordedOutputTokenText(breakdown.local)} · Network: ${recordedOutputTokenText(breakdown.network)}`
    + (breakdown.unknown.requests ? ` · Unplaced: ${recordedOutputTokenText(breakdown.unknown)}.` : '.');
  const hardware = network.contribution?.hardware || state.localModel?.hardware;
  // Its requester connection names it: other peers list a contributor connection under the same computer (peerRows).
  const id = network.consumer?.peerId || network.supplier?.peerId;
  const progress = network.contribution?.progress;
  const progressText = network.contribution?.phase === 'loading' ? preparationStatus(progress).detail
    : typeof progress === 'string' ? progress : progress?.message || progress?.stage || progress?.phase || '';
  const sharingFiles = network.files?.sharing || network.files?.preparing || network.files?.stopping;
  const contribution = network.contribution || {};
  const sharedId = contribution.modelId || contribution.descriptor?.modelId;
  const sharedName = (state.models || []).find(model => model.id === sharedId)?.name || sharedId;
  const summary = [];
  if (network.sharing || network.stopping) summary.push((sharedName || 'Selected model') + (contribution.partition ? ' · partition compute' : ' · compute'));
  if (sharingFiles) summary.push((network.files?.model?.name || network.files?.model?.id || 'Model files') + ' · files');
  // Switches show the saved intent, even with an empty cache. Offers show actual assets and readiness.
  // Pausing one does not affect the other or consuming.
  const own = kind => (Array.isArray(network.localOffers) ? network.localOffers : []).find(offer => offer?.kind === kind) || null;
  const computeOffer = own('inference'), filesOffer = own('weight-supply');
  const computeOn = network.computeEnabled ?? (!!computeOffer && !computeOffer.paused);
  // Four facts the pane keeps apart: the saved choice (the switches), what is downloaded here, what this computer
  // answers with right now, and file sharing. A switch that is on is not a model that is being served.
  const inventory = localInventory(state);
  const computeLabel = network.stopping ? 'Stopping' : cleanupPending ? 'Cleanup not confirmed' : needsModelUpdate(network) ? 'Needs update' : network.sharing
    ? (network.contribution?.phase === 'loading' ? preparationStatus(network.contribution.progress).status
      : ({ ready: 'Ready', executing: 'Working', failed: 'Failed', waiting: 'Waiting for another contributor' }[network.contribution?.phase] || 'Sharing'))
    : computeOn ? idleComputeLabel(state, network, inventory) : 'Not sharing';
  // The same switch Settings shows: the weight-supply offer stands while filesEnabled is on (work-swarm.js).
  const filesOn = network.files?.enabled ?? (!!filesOffer && !filesOffer.paused), filesLabel = fileSharingStatus(network);
  const introductions = network.introductionAssistance ?? network.connectionAssistance?.enabled === true;
  return {
    summary: servingSummary(network, { computeOn, filesOn, computeLabel, blocked: answeringBlocked(state, network, inventory), sharedName, sharingFiles,
      offerPaused: !!(computeOffer?.paused || filesOffer?.paused), cleanupPending }),
    graphics: state.localGraphics?.message || '',
    showChatLink: ['unknown', 'unavailable'].includes(state.localGraphics?.status),
    ...inventory,
    ...contributionActivity(network, { sharingFiles, cleanupPending, usage }),
    disclosure: contributionDisclosure(network, { computeOn, filesOn, introductions }),
    localComputer: [id ? computerLabel(state, id) : null, hardwareText(hardware) ? `Reported GPU: ${hardwareText(hardware)}` : 'GPU not reported'].filter(Boolean).join(' · '),
    supplied: tokens.provided,
    consumed: tokens.consumed,
    usageScope: scope,
    usageError: usage?.error || '',
    sharingSummary: summary.join(' / '),
    computeOn,
    computeLabel,
    filesOn,
    filesLabel,
    filesDisabled: !network.files || !!network.files.stopping,
    automaticDownloads: typeof state.automaticDownloads === 'boolean' ? state.automaticDownloads : null,
    ...rosterOffers({ compute: computeOffer && !computeOffer.paused && computeOn ? computeLabel : '', files: filesOffer && !filesOffer.paused && filesOn ? filesLabel : '' }),
    pauseAll: computeOn || filesOn,
    computeDisabled: !!network.stopping || cleanupPending || (!computeOn && (state.zeroRequesterWeights === true || !!state.localGraphics && state.localGraphics.status !== 'available')),
    retryStop: cleanupPending,
    retryStopDisabled: !!network.stopping,
    progress: localBindingLimitMessage(contribution.error) || contribution.error || (needsModelUpdate(network)
      ? 'Reload Reploid and choose a model from the current catalog.'
      : network.modelRelease === 'unknown' ? 'Could not check the current model version. Reploid will retry.' : progressText),
    introductions,
    limits: network.limits ? 'Serving limits: ' + network.limits.maxInboundJobs + (network.limits.maxInboundJobs === 1 ? ' request' : ' requests')
      + ' at a time · ' + network.limits.maxOutputTokens + ' output tokens per request' : ''
  };
}

const number = value => Number.isFinite(value) && value >= 0 ? value.toLocaleString() : '—';

/** Whole models (and catalog adapters) this computer could share: stored here, or downloadable from their origin. */
export const shareableModels = state => (state.models || []).filter(model => !model.partition && model.provider === 'doppler' && model.source
  && (model.localReady || model.localCached || hasBrowserModelOrigin(model)));

/**
 * How a model comes to be shared. The swarm starts the first downloaded model in its own catalog order (work-swarm.js
 * shareCachedModels; adapters and partitions are never that choice), a pick lasts for this page, and "Suggested" is
 * a different thing: a model no visible computer serves, which starts nothing.
 */
function sharingSelection(state, models) {
  const network = state.network || {}, issue = state.localDownloadIssue || '';
  // A browser that cannot store or run a model is offered no suggestion: there is nothing it could start.
  const observed = state.discoveryPhase === 'observed', suggestion = issue ? null : suggestedModelId(models, { observed });
  const whole = models.filter(model => !model.adapters?.length);
  const automatic = automaticSharingModel(network.models || [], whole.filter(model => model.localReady || model.localCached));
  const servedId = network.sharing ? network.contribution?.modelId : null;
  const name = model => model?.name || model?.id;
  const rule = automatic && `${name(automatic)}`;
  const pickedName = name(whole.find(model => model.id === servedId)) || servedId;
  const first = !automatic ? (models.length && !issue ? 'Choosing a model shows its download size before anything starts.' : '')
    : servedId && servedId !== automatic.id ? `Using ${pickedName} until reload; then ${rule} starts automatically.`
      : `Auto-selected: ${rule}. Pick another with Change model.`;
  return { automaticId: automatic?.id ?? null, servedId, observed, suggestion, unavailable: issue && 'Unavailable ' + unavailablePlace(state),
    notes: [first, suggestion ? 'Suggested models have no visible computer serving them yet.' : ''].filter(Boolean) };
}

/** What an active contribution is doing. Files alone are shared without answering: "Waiting for requests" would claim an answering offer that is off. */
const activeWork = (last, network) => last.phase === 'executing' ? 'Working on a request'
  : needsModelUpdate(network) ? 'Needs update to answer with the current model.'
  : network?.sharing ? 'Waiting for requests' : 'Sharing model files only. This computer is not answering requests.';

/** One shareable model's line: how it would be chosen, who serves it, and what this computer holds of it. */
function shareableStatus(model, selection) {
  const whole = !model.adapters?.length, { observed, unavailable } = selection, suggested = modelKey(model) === selection.suggestion;
  return [whole && model.id === selection.automaticId ? 'Automatic choice' : '',
    suggested ? 'Suggested: no visible computer serves this' : modelSupplyText(model, { observed }),
    whole && model.id === selection.servedId ? (selection.needsUpdate ? 'Needs update' : 'Answering with this model') : model.localReady ? 'Ready' : model.localCached ? 'Downloaded' : '',
    unavailable].filter(Boolean).join(' · ');
}

/** The request this browser answers for another computer now, or the model it is getting ready to answer with. */
function servedNow(state, last, named) {
  const working = last.phase === 'executing' && !!last.active;
  if (!working && !['loading', 'connecting'].includes(last.phase)) return null;
  const { received, total, message } = last.progress || {};
  return { model: named(state.network?.contribution?.modelId ?? state.acquisition?.modelId ?? ''), working,
    status: working ? activeWork(last, state.network) : message || last.status,
    progress: Number.isFinite(received) && total > 0 ? { value: received, max: total } : null };
}

/** Requests this browser answers for other computers: the one in progress, and those it has saved. */
export function projectServedWork(state) {
  const last = projectProduction(state), named = id => (state.models || []).find(model => model.id === id)?.name || id;
  return {
    running: servedNow(state, last, named),
    served: (last.history.records || []).map(row => ({ id: `${row.modelId}:${row.completedAt}`, model: named(row.modelId),
      at: new Date(row.completedAt).getTime(), tokens: Number.isFinite(row.outputTokens) ? row.outputTokens : null }))
  };
}

/** The production block of "Contribute this computer" (contribution-models.js), with each shareable model's row. */
function productionView(state) {
  const last = projectProduction(state);
  const preparing = ['loading', 'connecting'].includes(last.phase);
  const models = modelFamilies(modelVariants(shareableModels(state))).map(family => family.base.model);
  const issue = state.localDownloadIssue || '';
  const selection = { ...sharingSelection(state, models), needsUpdate: needsModelUpdate(state.network || {}) };
  const rows = models.map(model => {
    const id = modelKey(model);
    return { id, name: model.name || model.id, disabled: !!issue, status: shareableStatus(model, selection),
      label: issue || (model.localReady || model.localCached ? 'Share this model'
        : 'Review download and sharing') };
  });
  const hasOutput = last.completed > 0 || last.outputTokens > 0 || last.suppliedBytes > 0;
  const hasCompute = !!state.network?.sharing || last.completed > 0 || last.outputTokens > 0;
  return {
    attention: preparing || !!last.error || last.cancellationPending,
    error: localBindingLimitMessage(last.error) || last.error || '',
    local: last.phase === 'loading' ? [] : last.local.map(model => `${model.name || model.id} · ${model.localReady || state.network?.contribution?.ready
      && model.id === state.network.contribution.modelId ? 'Prepared' : 'Downloaded'}`),
    work: !last.active || preparing ? '' : activeWork(last, state.network),
    metrics: preparing || !(last.active || hasOutput) ? [] : [
      ...(hasCompute ? [['Tokens produced', number(last.outputTokens)], ['Requests served', number(last.completed)]] : []),
      ...(state.network?.files?.enabled || last.suppliedBytes > 0 ? [['Files sent', formatByteSize(last.suppliedBytes)]] : [])
    ],
    progress: last.progress ? { message: last.progress.message || '', value: Number.isFinite(last.progress.received) && last.progress.total > 0 ? last.progress.received : null,
      max: Number.isFinite(last.progress.received) && last.progress.total > 0 ? last.progress.total : null } : null,
    settlement: !!last.cancellationPending,
    setup: !(last.configured || last.active || preparing),
    changeModel: (last.configured || last.active) && rows.length > 0,
    models: rows,
    selectionNotes: selection.notes,
    empty: rows.length ? '' : issue && !last.configured ? 'Local inference unavailable' : 'No models available',
    emptyTitle: issue && !last.configured ? issue : '',
    selection: last.selection || null,
    history: {
      count: last.history.records.length ? String(last.history.records.length) : '',
      status: last.history.error || (last.history.records.length ? `Latest ${last.history.records.length} saved executions` : 'No saved executions yet'),
      records: last.history.records.map(row => ({ id: `${row.modelId}:${row.completedAt}`, model: (state.models || []).find(model => model.id === row.modelId)?.name || row.modelId,
        at: new Date(row.completedAt).toLocaleString(), tokens: row.outputTokens === null ? 'Token count unavailable' : `${number(row.outputTokens)} tokens` }))
    }
  };
}

/** The GPU check (host/computer-preferences.js), as computer-preferences-view.js words it. */
export function projectDiagnostic(view) {
  if (!view) return { available: false };
  const comparison = view.comparison;
  const hardware = hardwareText(view.latest?.hardware);
  return {
    available: true,
    busy: !!view.busy,
    measuring: view.operation === 'gpu',
    canSave: !view.busy && !!view.canSave,
    baselineStored: !!view.baselineStored,
    error: view.error || '',
    baseline: view.baselineAt ? `Baseline saved: ${view.baselineAt}`
      : view.baselineStored ? 'Saved baseline could not be validated. Clear it or replace it after a new check.' : 'No baseline saved.',
    hardware: hardware ? `Reported GPU for this check: ${hardware}` : '',
    result: view.operation === 'gpu' ? 'Measuring this computer…'
      : view.latest?.status === 'unavailable' ? `GPU check unavailable: ${view.latest.reason}`
        : view.baselineFromCurrent ? 'Baseline saved from this measurement. Run another check to compare.'
          : view.latest?.status === 'measured' ? comparison.distance !== null
            ? `Comparison uncertain. Distance ${comparison.distance.toFixed(4)}; observed variability ${comparison.variability.toFixed(4)}. Recognition thresholds have not been established.`
            : 'Measurement complete. Save a baseline to compare a later check. This is not proof of GPU identity.'
          : 'No measurement yet.'
  };
}

/** A filter names a model or the computers Answer on counted for a particular selection. */
function rosterFilter(state, filter) {
  if (!filter) return null;
  const current = filter.model && (state.models || []).find(row => !row.partition && !row.fleet
    && modelKey(row) === modelKey(filter.model) && sameModelVariant(row, filter.model));
  return {
    model: filter.model ?? null,
    providers: filter.model ? current?.providerIds || [] : filter.providerIds || [],
    selectionId: filter.selectionId ?? modelKey(filter.model),
  };
}

/**
 * The whole pane from one labelled chat state. `names` are this computer's local computer names.
 * `selected` is the selection the composer would send with, which each roster row is judged against.
 */
export function projectComputers(state, { filter = null, names, selected = null } = {}) {
  const network = state.network || {};
  const peers = peerRows(state, rosterFilter(state, filter), names, selected);
  const phase = state => peers.filter(peer => peer.phase === state).length;
  const quiet = peers.filter(peer => peer.folded).length;
  const device = deviceView(state, network);
  // A raw swarm snapshot has no catalog. The product has one, and counts only its ready connections.
  const ready = hasChatCatalog(state)
    ? peers.filter(peer => peer.chatSelectionId).length : phase('ready') + phase('executing');
  const connection = connectionView(network, { ready, forModel: !!filter, searching: state.discoveryPhase === 'searching' });
  return {
    connection,
    filterLabel: filter ? 'Computers for ' + (filter.model ? modelVariantLabel(filter.model) : filter.label) : '',
    readiness: [`${plural(ready, 'computer')} ready`, phase('executing') ? `${phase('executing')} working` : '',
      phase('failed') ? `${phase('failed')} unavailable` : ''].filter(Boolean).join(' · '),
    // The line under the switch. While connected the switch already gives the ready count, so this adds only the rest.
    readinessDetail: [connection.statesReadiness ? '' : `${plural(ready, 'computer')} ready`, phase('executing') ? `${phase('executing')} working` : '',
      phase('failed') ? `${phase('failed')} unavailable` : ''].filter(Boolean).join(' · '),
    peers,
    localPeer: localRosterRow(state, network, device),
    empty: peers.length ? '' : filter ? 'No computer offers this model right now. Show all computers to choose another.'
      : 'No computers are connected yet. They appear here as they join.',
    quiet: quiet ? { show: `Show ${plural(quiet, 'other computer')}`, hide: `Hide ${plural(quiet, 'other computer')}` } : null,
    // An error kept from before discovery came up is not shown beside a switch that reports a working connection.
    networkIssue: network.discoveryScope !== 'private' && /invit/i.test(network.error || '')
      ? (connection.statesReadiness ? '' : 'Public discovery could not connect. Retry the connection.') : network.error || '',
    privateComputers: projectPrivateComputers(state.privateComputers),
    ownerPairing: state.ownerPairing ? { status: ownerPairingStatus(state.ownerPairing), paired: !!state.ownerPairing.paired, busy: state.ownerPairing.status === 'pairing',
      hostLabel: state.ownerPairing.hostLabel || null, online: state.ownerPairing.status === 'online', error: state.ownerPairing.error || '' } : null,
    device,
    production: productionView(state)
  };
}

/** The network line under the pane: a discovery error, else whether the relay is unreachable. */
export { relayUnavailableReason } from '../../../../shared/capabilities/communication/library-adapter.js';
export const RELAY_UNAVAILABLE_TEXT = 'The relay service is unreachable. New connections are direct only, so some computers may not be reachable.';

/** Local names and blocks for verified computers, applied to the labels every view uses (computer-labels.js). */
export { withComputerLabels, setComputerNames, setBlockedComputers } from '../../ui/pool-home/computer-labels.js';

/** Specialized model jobs (operation-sharing.js): the approved models, the declared limits and the status line. */
import poolConfig from '../../../../shared/pool/pool-config.json' with { type: 'json' };
import { listPoolModels } from '../../../../shared/pool/model-contract.js';
import { validateOperationModel } from '../../../../shared/pool/operation-model.js';

export const operationModels = () => listPoolModels({ enabledOnly: true }).filter(model => validateOperationModel(model).ok);
export const operationLimitsText = () => {
  const { operationParticipation: config } = poolConfig;
  return `Declared limits: ${config.resources.concurrency} simultaneous job; ${formatByteSize(config.resources.gpuBudgetBytes, { exact: true })} GPU allowance; `
    + `${formatByteSize(config.maxModelArtifactBytes, { exact: true })} maximum model download.`;
};
export const operationStatusText = state => state.error || ({
  idle: 'Not sharing', starting: 'Preparing the operation offer',
  sharing: 'Offering ' + state.modelId + '. Jobs load the exact model when needed.',
  stopping: 'Stopping participation and releasing owned work'
})[state.phase];
export const OPERATION_APPROVAL_REQUIRED = 'Approve the publisher and public-input execution first';
/**
 * The participation request for an approved model or an imported descriptor file's text. `approved` is the
 * person's own approval of this exact choice; nothing is offered without it, and the request carries it as given.
 */
export async function operationSelection({ modelId = '', file = null, approved = false } = {}) {
  if (approved !== true) throw new Error(OPERATION_APPROVAL_REQUIRED);
  if (modelId) {
    const model = operationModels().find(item => item.modelId === modelId);
    if (!model) throw new Error('This capability is no longer admitted');
    return { model, approved };
  }
  if (!file || file.size > poolConfig.operationParticipation.maxConfigurationBytes) throw new Error('Choose a smaller model descriptor');
  const value = JSON.parse(await file.text());
  return { ...(value.schema === 'reploid.document-models/v1' ? { configuration: value } : { model: value }), approved };
}

/** What cancelling "Contribute this computer"'s preparation does: stop a running download, or stop sharing. */
export const preparationCancel = state => state?.acquisition?.phase === 'downloading' ? 'cancel-download' : 'stop-sharing';
