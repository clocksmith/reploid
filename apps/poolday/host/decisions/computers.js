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
import { formatByteSize } from './byte-size.js';
import { fileSharingStatus, WEB_SETTINGS } from './settings.js';
import { projectProduction, modelSupplyText, suggestedModelId } from '../../ui/pool-home/contribution-models.js';
import { fleetAccountText, fleetStarterText } from '../../ui/pool-home/fleet-account-view.js';
import { hasBrowserModelOrigin, modelFamilies, modelVariantLabel, modelVariants } from '../../ui/components/model-select.js';
import { sameModelVariant } from '../../ui/pool-home/model-providers.js';
import { projectProviderEligibility, reachablePeerIds } from '../chat-view.js';
import { automaticSharingModel, modelKey } from './model-state.js';
import { computerRecord, inferenceOffer, isConnectionId, isDigest, isParticipantId, isRecordId, offerAvailability } from '../computer-records.js';

export { creditAccounts, accountText, creditActivity } from '../../ui/pool-home/service-credit-text.js';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : 'Not reported';
const CONNECTION_PATH_LABELS = { relayed: 'Relayed', direct: 'Direct' };

/** The service-credit account (host/fleet-account.js), as Computers › Your account states it. */
export function projectFleetAccount(port) {
  const state = port?.state?.();
  if (!state?.available) return { available: false };
  const account = state.account;
  const pairing = state.pairing;
  return {
    available: true,
    busy: !!state.busy,
    signedIn: !!state.signedIn,
    hasAccount: !!account,
    status: state.busy ? 'Working…' : !state.signedIn ? 'Not signed in' : !account ? 'Signed in · no account yet' : fleetAccountText(account),
    starter: account ? fleetStarterText(account) : '',
    computers: (account?.computers || []).map(row => ({ id: row.participantId, name: row.name || 'Computer',
      status: `${row.fingerprint}${row.revokedAt ? ' · removed' : ''}`, removable: !row.revokedAt })),
    activityKey: account ? `${account.credits.balance}:${account.credits.held}` : '',
    error: state.error || '',
    pairing: pairing ? {
      state: pairing.state,
      code: pairing.code || '····-····',
      command: pairing.command || `npx reploid join ${pairing.code}`,
      computer: pairing.computer?.name || 'Waiting for the computer…',
      fingerprint: pairing.computer?.fingerprint || '—',
      status: state.error ? state.error : ({ open: 'Waiting for the computer…', claimed: 'Check the fingerprint on that computer, then confirm.',
        confirmed: 'Paired. Start its host, then choose Use for answers.', expired: 'This code expired. Close and make a new one.',
        cancelled: 'Cancelled.' }[pairing.state] || ''),
      canConfirm: !state.busy && pairing.state === 'claimed',
      confirmed: pairing.state === 'confirmed'
    } : null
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
  return {
    available: true,
    connected: !!fleet.connected,
    hasRequester: !!fleet.requester,
    status: fleet.connected ? `${fleet.computers.filter(row => row.online).length} online · via ${fleet.requester.name}` : fleet.connecting ? 'Connecting…' : 'Not connected',
    error: fleet.error || '',
    activityKey: JSON.stringify((fleet.computers || []).map(row => [row.id, row.activeRequests ?? 0, row.queuedRequests ?? 0])),
    computers: (fleet.computers || []).map(row => {
      const online = fleet.connected && row.online;
      const queued = row.queuedRequests > 0 ? ` · ${row.queuedRequests} queued` : '';
      const status = !online ? 'Offline' : row.requester && !row.resident ? `Online · requester${queued}`
        : row.activeRequests > 0 ? `Serving${queued}` : row.preparing ? 'Loading'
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

function connectionView(network, peers) {
  const discoveryState = network.introductionState ?? network.consumer?.connectionState;
  const active = network.connecting || ['connected', 'connecting', 'retrying', 'awaiting-introduction'].includes(discoveryState);
  const surviving = !active && network.consumer?.connectionState === 'connected';
  const privateScope = network.discoveryScope === 'private';
  const label = network.connecting || discoveryState === 'connecting' ? 'Connecting…'
    : discoveryState === 'awaiting-introduction' ? privateScope ? 'Needs an invitation' : 'Discovering computers…'
      : discoveryState === 'retrying' ? 'Reconnecting…' : active ? 'Discovery connected' : surviving ? 'Discovery interrupted' : 'Disconnected';
  const detail = network.connecting || discoveryState === 'connecting' ? 'Connection requested. Waiting for network discovery.'
    : discoveryState === 'awaiting-introduction' ? privateScope ? 'Open an invitation from another computer to continue.' : 'Looking for a public computer. You can also review a local model download.'
      : discoveryState === 'retrying' ? 'Discovery interrupted. Retrying; existing computer connections may still work.'
        : surviving ? 'Existing peer connections may still work. Retry discovery to find other computers.'
          : active ? (peers.length ? '' : 'Waiting for other computers to join.')
            : 'Connect to discover computers. Model readiness is reported separately.';
  return { on: typeof network.paused === 'boolean' ? !network.paused : !!active || surviving, label,
    detail: !active && !surviving && network.paused === false ? 'Waiting to reconnect.' : detail, privateScope };
}

// Why the requester does not send the selected model's requests to a computer: one line per reason the catalog's
// admission (chat-view.js providerExclusion) can give. 'no-advertisement' is a connection that has reported no model.
const EXCLUSION_TEXT = {
  blocked: 'Blocked on this device',
  unresponsive: 'Stopped answering on its connection',
  protocol: 'Runs a version this page cannot send requests to',
  unreachable: 'No open connection from this page',
  'no-model': 'Offers no model',
  'other-model': 'Offers a different model',
  'other-build': 'Offers a different build of this model',
  adapter: 'Does not offer this adapter',
  loading: 'Still loading the model',
  'not-loaded': 'Has not loaded the model',
  'no-inference': 'Reports that it cannot run the model now',
  busy: 'Busy: every request slot is in use',
  'capacity-unknown': 'Has not reported a free request slot',
  'no-advertisement': 'Has not reported a model',
  // The catalog admitted the computer, but the session withholds this model's remote route (chat-session.js).
  'route-withheld': 'This page cannot send this model to other computers now'
};

/**
 * Per computer: whether this page has an open connection to it and, for the selected whole model, whether the catalog
 * counts it as a provider and why a request would not go to it now. The answers are the catalog's own
 * (projectProviderEligibility over the inputs chat-session.js gives projectChatCatalog), so they match what Send does.
 */
function selectionFacts(state, selected) {
  const network = state.network || {};
  const connections = network.connections ?? network.consumer?.connections;
  const peers = network.consumer?.peers || [];
  const open = reachablePeerIds({ peers, connections });
  const model = selected ? (state.models || []).find(row => !row.partition && !row.fleet && modelKey(row) === selected) : null;
  const decisions = new Map(model ? projectProviderEligibility({ model, peers, connections }).map(row => [row.peerId, row]) : []);
  const label = model ? modelVariantLabel(model) : '';
  return id => {
    const decision = decisions.get(id);
    const reachable = open.has(id);
    if (!model) return { reachable, eligibility: '', facts: [['Reachable', reachable ? 'Yes' : 'No']] };
    const withheld = decision?.stage === null && Array.isArray(model.reachableProviderIds) && !model.reachableProviderIds.includes(id);
    const reason = withheld ? 'route-withheld' : decision ? decision.reason : reachable ? 'no-advertisement' : 'unreachable';
    const provider = !!decision && (decision.stage === null || decision.stage === 'no-capacity');
    return { reachable, eligibility: reason || 'eligible', facts: [
      ['Reachable', reachable ? 'Yes' : 'No'],
      [`Ready for ${label}`, provider ? 'Yes' : 'No'],
      ...(reason ? [['Why not used', EXCLUSION_TEXT[reason]]] : [])
    ] };
  };
}

/** What a computer offers, with readiness for each: "Compute · Ready / Model files · Sharing", or "Nothing". */
export function offerText({ compute = '', files = '' } = {}) {
  return [compute && 'Compute · ' + compute, files && 'Model files · ' + files].filter(Boolean).join(' / ') || 'Nothing';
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

/** The roster rows, one per computer, filtered to one model's serving computers when a filter is set (network-controls.js renderPeerRows). */
function peerRows(state, filter, names, selected) {
  const selection = selectionFacts(state, selected);
  // Each connection's weight-supply offer is its announced file inventory (custody exchange getState().offers); its
  // inference offer comes from its own advertisement.
  const fileOffers = new Map((state.network?.files?.offers || []).filter(offer => offer?.connectionId).map(offer => [offer.connectionId, offer]));
  const serves = peer => !filter || (peer.executionType === 'whole-model' && !peer.blocked
    && (!filter.model || peer.modelId === filter.model.id && peer.modelIdentity === filter.model.identity) && filter.providers.includes(peer.id));
  const keys = computerKeys(state);
  const groups = new Map();
  for (const peer of projectNetworkPeers(state)) {
    const key = keys.get(peer.id)?.key || 'connection:' + peer.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(peer);
  }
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
    const routable = id => !!choices.get(id).facts.some(([term, value]) => term.startsWith('Ready for') && value === 'Yes');
    // The connection routing considers for the selected model (it serves a model), else the computer's own connection.
    const primary = members.find(peer => routable(peer.id)) || members.find(peer => SERVING.includes(peer.phase))
      || members.find(peer => peer.modelId) || members.find(peer => keys.get(peer.id)?.participantId === key) || members[0];
    // The computer is named by its own connection: the one holding the key every other connection links to.
    const own = members.find(peer => keys.get(peer.id)?.participantId === key) || primary;
    return { key, members, primary, own, choices, record, offers: record?.offers ?? offers, inference };
  }).filter(computer => computer.members.some(serves));
  const byLabel = new Map();
  for (const { own } of computers) {
    const label = computerLabel(state, own.id);
    if (!byLabel.has(label)) byLabel.set(label, []);
    byLabel.get(label).push(own.id);
  }
  const views = computers.map(({ key, members, primary: peer, own, choices, record, offers, inference }) => {
    const label = computerLabel(state, own.id), same = byLabel.get(label);
    let suffix = 6;
    while (suffix < own.id.length && same.some(id => id !== own.id && id.slice(-suffix) === own.id.slice(-suffix))) suffix++;
    const serving = SERVING.includes(peer.phase);
    const identityOf = id => { const participant = state.computerIdentities?.get(id) || ''; return isParticipantId(participant) ? participant : ''; };
    const identity = identityOf(peer.id), ownIdentity = identityOf(own.id);
    const contribution = peer.contribution;
    const chosen = choices.get(peer.id);
    const blocked = members.some(member => member.blocked === true);
    return {
      id: peer.id,
      rosterId: key,
      reachable: chosen.reachable,
      eligibility: chosen.eligibility,
      selection: chosen.facts,
      computer: record,
      // Two facts, kept apart: whether this computer offers compute now, and whether it has capacity for new work.
      inference: offerAvailability({ offers }, 'inference', Date.now()),
      offers: offerText({ compute: members.map(member => computeText(inference.get(member.id))).sort((a, b) => (b === 'Ready') - (a === 'Ready'))[0] || '',
        files: offers.some(offer => offer.kind === 'weight-supply') ? 'Sharing' : '' }),
      name: same.length > 1 ? `${label} · connection ${own.id.slice(-suffix)}` : label,
      status: peer.status,
      tone: ['ready', 'executing'].includes(peer.phase) ? 'ready'
        : ['loading', 'preparing', 'connecting', 'connected', 'waiting'].includes(peer.phase) ? 'pending' : 'unavailable',
      phase: peer.phase || 'connected',
      state: peer.state,
      model: peer.model,
      hardware: hardwareText(peer.hardware),
      detail: serving && peer.phase === 'ready' ? (peer.partitionIndex === null ? '' : peer.detail) : peer.detail,
      progress: peer.progress ? { value: peer.progress.value, max: peer.progress.max } : null,
      quiet: !serving,
      blocked,
      identity,
      // Every connection of this computer, its own first: a block covers each, a name is saved for the first.
      members: [own, ...members.filter(member => member !== own)].map(member => ({ id: member.id, identity: identityOf(member.id) })),
      localName: ownIdentity ? names?.[ownIdentity] ?? '' : '',
      blockNote: !blocked ? 'Stops your requests on this device. It can still see the network.'
        : identity && state.blockedComputers?.has(identity) ? 'Blocked on this device. It can still see the network.'
          : 'This connection only. An unverified computer may reconnect unblocked.',
      connection: [
        ['Connection', CONNECTION_PATH_LABELS[peer.connectionPath] || 'Not observed'],
        ['Identity', peer.authenticated ? 'Authenticated' : 'Not observed'],
        ['Execution', peer.partitionIndex === null ? peer.executionType === 'whole-model' ? 'Whole model' : 'Not reported' : `Stage ${peer.partitionIndex + 1}`]
      ],
      usage: [
        ['Input tokens', count(contribution?.inputTokens)],
        ['Output tokens', count(contribution?.outputTokens)],
        ['Served receipts', count(contribution?.served)],
        ['Consumed receipts', count(contribution?.consumed)]
      ],
      ids: [...members.map(member => [members.length === 1 ? 'Connection ID'
        : 'Connection ID · ' + (computeText(inference.get(member.id)) || member.modelId ? 'compute' : fileOffers.has(member.id) ? 'model files' : 'requests'), member.id]),
        ['Attempt ID', peer.attemptId || 'Not reported'], ['Model ID', peer.modelIdentity || 'Not reported']]
    };
  });
  // Serving computers lead on first display. The mounted roster keeps those positions on later updates.
  return [...views.filter(row => !row.quiet), ...views.filter(row => row.quiet)];
}

function localRosterUsage(state, device) {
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
    ['Output tokens served', device.supplied],
    ['Output tokens received', device.consumed],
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
    phase: contribution.phase || 'idle', state: contribution.phase || 'idle',
    tone: contribution.ready ? 'ready' : contribution.phase === 'loading' ? 'pending' : 'unavailable',
    model: model?.name || modelId || 'None sharing',
    hardware: hardwareText(contribution.hardware || state.localModel?.hardware), detail: '', progress: null,
    quiet: false, blocked: false, reachable: !!connected, eligibility: '', selection: [],
    offers: device.offers, identity: '', members: [], localName: '', blockNote: '',
    connection: [['Connection', connected ? 'Connected' : 'Not connected'], ['Usage window', device.usageScope]],
    usage: localRosterUsage(state, device),
    ids: [['Connection ID', connected || 'Not connected'], ['Model ID', model?.identity || contribution.modelIdentity || 'Not reported']]
  };
}

/** Where local models cannot be stored or run: the short form of state.localDownloadIssue, whose sentence the pane shows once. */
const unavailablePlace = state => state.zeroRequesterWeights ? 'on this device' : 'in this browser';

/** Why an enabled Answer requests switch serves nothing; '' when a downloaded model could be served. */
const answeringBlocked = (state, network, downloaded) => network.paused ? 'Public network is off'
  : state.localDownloadIssue ? 'unavailable ' + unavailablePlace(state) : downloaded.length ? '' : 'no model is downloaded';

/** The Answer requests switch while it is on and serves nothing. A model that is downloaded is not awaited. */
const idleComputeLabel = (state, network, downloaded) => network.paused ? 'Waiting for Public network'
  : state.localDownloadIssue ? 'On · unavailable ' + unavailablePlace(state) : downloaded.length ? 'On · not answering yet' : 'On · waiting for a downloaded model';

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
  const answering = phase === 'loading' || network.sharing ? serving[phase] || `${computeLabel} · ${served}`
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
  if (!computeOn && !filesOn) return 'Answering and file sharing are off. This browser keeps them off until you turn them on.';
  const on = [computeOn && WEB_SETTINGS.answerRequests.label, filesOn && WEB_SETTINGS.shareModelFiles.label, introductions && WEB_SETTINGS.helpPeersConnect.label].filter(Boolean);
  const defaults = network.contributionChosen !== false ? ''
    : `${on.length > 1 ? on.slice(0, -1).join(', ') + ' and ' + on.at(-1) + ' are' : on[0] + ' is'} on by default. `;
  return defaults + 'Answering and file sharing use only models already downloaded here, while this page is open. These switches download nothing. '
    + 'Turn a switch off, or choose Pause all, to opt out. This browser remembers the choice.';
}

/** "This computer": what it shares, what it recorded and how far its preparation got (network-controls.js). */
function deviceView(state, network) {
  const usage = state.computerUsage;
  const cleanupPending = network.contribution?.unsettledOwners > 0;
  const tokenText = value => value && value.available !== false ? `${value.outputTokens.toLocaleString()}${value.unmeasured ? ' + unmeasured' : ''}` : '—';
  const breakdown = usage?.consumedBySource;
  let scope = `Output tokens from up to the latest ${usage?.supplied?.limit ?? 200} recorded requests in each direction.`;
  if (usage?.consumed?.available && breakdown) scope += ` Used here: ${tokenText(breakdown.local)} local · ${tokenText(breakdown.network)} network`
    + (breakdown.unknown.requests ? ` · ${tokenText(breakdown.unknown)} unknown placement.` : '.');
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
  const downloaded = projectProduction(state).local.map(model => model.name || model.id);
  const computeLabel = network.stopping ? 'Stopping' : cleanupPending ? 'Cleanup not confirmed' : network.sharing
    ? (network.contribution?.phase === 'loading' ? preparationStatus(network.contribution.progress).status
      : ({ ready: 'Ready', executing: 'Working', failed: 'Failed', waiting: 'Waiting for another contributor' }[network.contribution?.phase] || 'Sharing'))
    : computeOn ? idleComputeLabel(state, network, downloaded) : 'Not sharing';
  // The same switch Settings shows: the weight-supply offer stands while filesEnabled is on (work-swarm.js).
  const filesOn = network.files?.enabled ?? (!!filesOffer && !filesOffer.paused), filesLabel = fileSharingStatus(network);
  const introductions = network.introductionAssistance ?? network.connectionAssistance?.enabled === true;
  return {
    summary: servingSummary(network, { computeOn, filesOn, computeLabel, blocked: answeringBlocked(state, network, downloaded), sharedName, sharingFiles,
      offerPaused: !!(computeOffer?.paused || filesOffer?.paused), cleanupPending }),
    downloaded: downloaded.length ? `Downloaded here: ${downloaded.join(' · ')}` : 'No model is downloaded here.',
    unavailable: computeOn || filesOn ? state.localDownloadIssue || '' : '',
    disclosure: contributionDisclosure(network, { computeOn, filesOn, introductions }),
    localComputer: [id ? computerLabel(state, id) : null, hardwareText(hardware) ? `Reported GPU: ${hardwareText(hardware)}` : 'GPU not reported'].filter(Boolean).join(' · '),
    supplied: usage?.supplied?.available ? tokenText(usage.supplied) : '—',
    consumed: tokenText(usage?.consumed),
    usageScope: scope,
    usageError: usage?.error || '',
    sharingSummary: summary.join(' / '),
    computeOn,
    computeLabel,
    filesOn,
    filesLabel,
    filesDisabled: !network.files || !!network.files.stopping,
    offers: offerText({ compute: computeOffer && !computeOffer.paused && computeOn ? computeLabel : '', files: filesOffer && !filesOffer.paused && filesOn ? filesLabel : '' }),
    pauseAll: computeOn || filesOn,
    computeDisabled: !!network.stopping || cleanupPending,
    retryStop: cleanupPending,
    retryStopDisabled: !!network.stopping,
    progress: network.contribution?.error || progressText,
    introductions,
    limits: network.limits ? 'Serving limits: ' + network.limits.maxInboundJobs + (network.limits.maxInboundJobs === 1 ? ' request' : ' requests')
      + ' at a time · ' + network.limits.maxOutputTokens + ' output tokens per request' : ''
  };
}

const number = value => Number.isFinite(value) && value >= 0 ? value.toLocaleString() : '—';

/** Whole models (and catalog adapters) this device could share: stored here, or downloadable from their origin. */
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
  const rule = automatic && `${name(automatic)}, the first downloaded model in catalog order.`;
  const first = !automatic ? (models.length && !issue ? 'Choosing a model shows its download size and sharing choices before anything starts.' : '')
    : servedId && servedId !== automatic.id ? `You picked ${name(whole.find(model => model.id === servedId)) || servedId} for this page. After a reload, Reploid starts with ${rule}`
      : (servedId || network.files?.sharing ? 'Chosen automatically: ' : 'With a contribution switch on, Reploid starts with ') + rule
        + ' A model you pick with Change model is used until this page reloads.';
  return { automaticId: automatic?.id ?? null, servedId, observed, suggestion, unavailable: issue && 'Unavailable ' + unavailablePlace(state),
    notes: [first, suggestion ? 'Suggested marks a model no visible computer serves. A suggestion starts nothing until you choose it.' : ''].filter(Boolean) };
}

/** What an active contribution is doing. Files alone are shared without answering: "Waiting for requests" would claim an answering offer that is off. */
const activeWork = (last, network) => last.phase === 'executing' ? 'Working on a request'
  : network?.sharing ? 'Waiting for requests' : 'Sharing model files only. This computer is not answering requests.';

/** One shareable model's line: how it would be chosen, who serves it, and what this device holds of it. */
function shareableStatus(model, selection) {
  const whole = !model.adapters?.length, { observed, unavailable } = selection, suggested = modelKey(model) === selection.suggestion;
  return [whole && model.id === selection.automaticId ? 'Automatic choice' : '',
    suggested ? 'Suggested: no visible computer serves this' : modelSupplyText(model, { observed }),
    whole && model.id === selection.servedId ? 'Answering with this model' : model.localReady ? 'Ready' : model.localCached ? 'Downloaded' : '',
    unavailable].filter(Boolean).join(' · ');
}

/** The production block of "Contribute this computer" (contribution-models.js), with each shareable model's row. */
function productionView(state) {
  const last = projectProduction(state);
  const preparing = ['loading', 'connecting'].includes(last.phase);
  const models = modelFamilies(modelVariants(shareableModels(state))).map(family => family.base.model);
  const issue = state.localDownloadIssue || '';
  const selection = sharingSelection(state, models);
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
    error: last.error || '',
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
    result: view.operation === 'gpu' ? 'Measuring this device…'
      : view.latest?.status === 'unavailable' ? `GPU check unavailable: ${view.latest.reason}`
        : view.baselineFromCurrent ? 'Baseline saved from this measurement. Run another check to compare.'
          : view.latest?.status === 'measured' ? comparison.distance !== null
            ? `Comparison uncertain. Distance ${comparison.distance.toFixed(4)}; observed variability ${comparison.variability.toFixed(4)}. Recognition thresholds have not been established.`
            : 'Measurement complete. Save a baseline to compare a later check. This is not proof of GPU identity.'
          : 'No measurement yet.'
  };
}

/**
 * The whole pane from one labelled chat state. `filter` is { model } from Answer on's computer count; `names` are this device's local computer names;
 * `selected` is the selection the composer would send with, which each roster row is judged against.
 */
export function projectComputers(state, { filter = null, names, selected = null } = {}) {
  const network = state.network || {};
  const allPeers = projectNetworkPeers(state);
  // A filter names a model ({ model }: its current providers) or the computers Answer on counted ({ providerIds, label }).
  const current = filter?.model && (state.models || []).find(row => !row.partition && !row.fleet
    && modelKey(row) === modelKey(filter.model) && sameModelVariant(row, filter.model));
  const providers = filter?.model ? current?.providerIds || [] : filter?.providerIds || [];
  const peers = peerRows(state, filter ? { model: filter.model ?? null, providers } : null, names, selected);
  const phase = state => peers.filter(peer => peer.phase === state).length;
  const quiet = peers.filter(peer => peer.quiet).length;
  const device = deviceView(state, network);
  return {
    connection: connectionView(network, allPeers),
    filterLabel: filter ? 'Computers for ' + (filter.model ? modelVariantLabel(filter.model) : filter.label) : '',
    readiness: [`${plural(phase('ready') + phase('executing'), 'computer')} ready`, phase('executing') ? `${phase('executing')} working` : '',
      phase('failed') ? `${phase('failed')} unavailable` : ''].filter(Boolean).join(' · '),
    peers,
    localPeer: localRosterRow(state, network, device),
    empty: peers.length ? '' : filter ? 'No computer offers this model right now. Show all computers to choose another.'
      : 'No computers are connected yet. They appear here as they join.',
    quiet: quiet ? { show: `Show ${plural(quiet, 'other')} (connecting or idle)`, hide: `Hide ${plural(quiet, 'other')}` } : null,
    networkIssue: network.discoveryScope !== 'private' && /invit/i.test(network.error || '') ? 'Public discovery could not connect. Retry the connection.' : network.error || '',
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
