/**
 * `reploid peers`: one bounded look at who is in the room now.
 *
 * meshRoster is pure: what a connect-only node observed goes in, a summary and one row per connected
 * computer come out. A computer names a whole model in its advertisement. A split stage is named only in the
 * stage description it gives over the partition control channel, so its advertisement reads like a requester's.
 * "Ready to serve" is never a computer's own word alone: it is the route `ask` would use, askableRoute over
 * the catalog projection every requester reads.
 */
import { setTimeout as delay } from 'node:timers/promises';
import partitionPolicy from '../shared/config/partition-policy.json' with { type: 'json' };
import { projectChatCatalog } from '../shared/host/model-providers.js';
import defaultCatalog from '../shared/config/chat-models.json' with { type: 'json' };
import { findCatalogModel, supersededIdentities } from './native-model-names.js';
import { askableRoute } from './native-node-ask.js';
import { incompletePlans, stageGapText, stagePlanId, stageServingState } from './native-node-stages.js';
import { DIGEST_PATTERN, PARTICIPANT_ID_PATTERN, offerAvailability, offersOfPeer } from '../packages/reploid/src/contracts/computer-records.js';

export const PEERS_SCHEMA = 'reploid.peers/v1';
/** The page gives discovery 8 s before it reports that nobody is there (apps/poolday/host/chat-session.js). */
export const PEERS_WAIT_MS = 8000;
export const PEERS_MIN_WAIT_MS = 1000;
/** The transport gives up one connection attempt after 30 s, so a longer wait reaches nobody new. */
export const PEERS_MAX_WAIT_MS = 30000;
/** How long the command may take to start, and again to close, beyond the wait it was given. */
export const PEERS_GRACE_MS = 5000;
// A stage description is asked for on each partition poll; two polls with nothing new is a settled room.
const QUIET_MS = 2 * partitionPolicy.pollMs;

const STATES = ['ready', 'busy', 'loading', 'stage-ready', 'not-usable', 'not-serving', 'files-only', 'connected'];
const READINESS = ['loading', 'ready', 'executing', 'idle', 'failed', 'stopping'];
const STAGE_PHASES = ['idle', 'waiting', 'loading', 'ready', 'stopping', 'failed'];
const PREPARATION = ['downloading', 'receiving', 'cached', 'pipelines', 'loading'];
const CLOSED = ['disconnected', 'failed', 'closed'];
const SHA256 = DIGEST_PATTERN, PARTICIPANT = PARTICIPANT_ID_PATTERN;
// Text from another computer reaches a terminal: printable ASCII only, and bounded.
const plain = (value, limit = 64) => typeof value === 'string' && value ? value.replace(/[^\x20-\x7e]/g, '?').slice(0, limit) : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

/** The catalog entry a computer names. Its manifest hash decides, as it does for a request; the id is used
 * when no hash is given. `earlier` marks a hash or id the catalog lists as replaced (`supersedes`). */
function namedModel(catalog, id, hashes) {
  const current = catalog.find(row => hashes.includes(row.identity));
  if (current) return { entry: current, earlier: false };
  const replaced = catalog.find(row => supersededIdentities(row).some(identity => hashes.includes(identity)));
  if (replaced) return { entry: replaced, earlier: true };
  const named = typeof id === 'string' ? findCatalogModel(catalog, id) : undefined;
  return { entry: named ?? null, earlier: !!named && named.id !== id };
}

/** The whole-model route this one computer gives a requester, or null: the projection `ask` reads, asked
 * about a single advertisement. Without a connection list the projection skips its open-channel test. */
const wholeRoute = (catalog, peer, connections, now) => projectChatCatalog({ models: catalog, peers: [peer], connections, now })
  .find(route => !route.adapters?.length && route.providerIds.length) ?? null;

// Explains a refusal the projection already made; it never decides one.
function whyNotUsable(peer, { entry, earlier }, usableWithoutChannelTest, now) {
  if (usableWithoutChannelTest) return 'no open channel';
  // OWNER: a paused or expired offer also lands here and reads "reports no loaded model"; the text is unchanged.
  if (!offerAvailability({ offers: offersOfPeer(peer) }, 'inference', now).offered) return 'reports no loaded model';
  if (peer.blocked === true) return 'blocked on this computer';
  if (peer.unresponsive === true) return 'not answering';
  if (peer.identityProtocol !== 1 || peer.admissionProtocol !== 2) return 'older protocol';
  if (!entry) return 'model not in this catalog';
  if (earlier) return 'earlier release of the model';
  if (typeof peer.model !== 'string') return 'no model id advertised';
  return 'id or files differ from this catalog';
}

function preparationText(preparation) {
  if (!PREPARATION.includes(preparation?.kind)) return null;
  const { kind, receivedBytes, totalBytes, prepared, total } = preparation;
  if (count(receivedBytes) !== null && count(totalBytes) > 0 && receivedBytes <= totalBytes) return `${kind} ${Math.floor(100 * receivedBytes / totalBytes)}%`;
  if (kind === 'pipelines' && count(prepared) !== null && count(total) > 0 && prepared <= total) return `${kind} ${prepared}/${total}`;
  return kind;
}

function hardwareOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = Object.fromEntries(['device', 'description', 'vendor', 'architecture'].map(key => [key, plain(value[key], 160)]).filter(([, text]) => text));
  return Object.keys(fields).length ? fields : null;
}

const matchesPlan = (stage, planId) => !planId || stagePlanId(stage) === planId;
const routeMembers = partition => Array.isArray(partition.route?.stages)
  ? partition.route.stages.map((stage, fallback) => ({ participantId: stage?.participantId, index: count(stage?.index) ?? fallback }))
  : [partition.participantA, partition.participantB].map((participantId, index) => ({ participantId, index }));

function collectRouteStages(routes, executionClass, planId = null) {
  const readyIds = new Set();
  const byParticipant = new Map();
  for (const route of routes || []) {
    if (!route?.partition || (planId && route.partition.planId !== planId)) continue;
    const ready = askableRoute(route, executionClass);
    for (const member of routeMembers(route.partition)) {
      if (!PARTICIPANT.test(member.participantId)) continue;
      if (ready) readyIds.add(member.participantId);
      const prior = byParticipant.get(member.participantId);
      if (!prior || (!prior.ready && ready)) {
        byParticipant.set(member.participantId, { modelId: route.id, modelIdentity: route.identity, index: member.index, ready });
      }
    }
  }
  return { readyIds, byParticipant };
}

function stageStatus(stage, participantId, readyIds) {
  if (participantId !== null && readyIds.has(participantId)) return { state: 'ready', detail: null };
  const serving = stageServingState(stage), phase = STAGE_PHASES.includes(stage.phase) ? stage.phase : 'unavailable';
  if (serving === 'ready') return { state: 'stage-ready', detail: null };
  if (serving === 'loading') return { state: 'loading', detail: preparationText(stage.preparation) };
  return { state: 'not-serving', detail: phase === 'ready' ? 'unavailable' : phase };
}

function classifyStagePeer(stage, routeStage, participantId, routeInfo, catalog) {
  if (!stage) {
    const stageModel = { id: routeStage.modelId, identity: routeStage.modelIdentity };
    const named = namedModel(catalog, routeStage.modelId, [routeStage.modelIdentity].filter(value => SHA256.test(value)));
    return { named, serves: 'stage', state: routeStage.ready ? 'ready' : 'stage-ready', detail: null,
      freeSlots: null, stageIndex: routeStage.index, stageModel };
  }
  const stageModel = stage.offer ?? stage.models?.[0] ?? {};
  const named = namedModel(catalog, stageModel.id, [stageModel.identity].filter(value => SHA256.test(value)));
  const { state, detail } = stageStatus(stage, participantId, routeInfo.readyIds);
  return { named, serves: 'stage', state, detail, freeSlots: count(stage.capacity?.availableSlots),
    stageIndex: count(stage.index) ?? routeStage?.index ?? null, stageModel };
}

function isRoomSettled(joined, observed, everyone, selfPeerId, changedAt, quietMs, model) {
  if (!joined || everyone.summary.pending || Date.now() - changedAt < quietMs) return false;
  const stages = observed.stages || [];
  if (stages.some(seen => seen && !seen.available && seen.reason === 'unobserved' && typeof seen.transportId === 'string' && seen.transportId !== selfPeerId)) return false;
  if (model && everyone.rows.some(row => row.model === model && row.state === 'ready')) return true;
  const stageChecked = new Set(stages.filter(seen => (seen?.available || seen?.reason === 'description-unavailable') && typeof seen.transportId === 'string').map(seen => seen.transportId));
  return !everyone.rows.some(row => !row.serves && !stageChecked.has(row.peerId));
}

function routeOnlyStageRows(byParticipant, existingRows, { catalog, shortName, self }) {
  const seen = new Set(existingRows.map(entry => entry.participantId).filter(Boolean));
  const extra = [];
  for (const [participantId, info] of byParticipant) {
    if (!info.ready || seen.has(participantId) || participantId === self.participantId) continue;
    const named = namedModel(catalog, info.modelId, [info.modelIdentity].filter(value => SHA256.test(value)));
    extra.push({ participantId, shortId: participantId.slice(5, 13), identityVerified: false, sameIdentity: false, peerId: null,
      role: 'provider', advertisedRole: null, model: named.entry?.id ?? plain(info.modelId), short: named.entry ? shortName(named.entry.id) : null,
      modelIdentity: SHA256.test(info.modelIdentity) ? info.modelIdentity : null, inCatalog: named.entry !== null, earlierRelease: named.earlier,
      serves: 'stage', stage: info.index, state: 'ready', detail: null, freeSlots: null, queuedJobs: null, sharesFiles: null,
      hardware: null, reploidVersion: null, updatedAt: null, lastSeenMs: null });
  }
  return extra;
}

/**
 * Summary and rows from what one connect-only node observed.
 * `observed.peers` and `observed.connections` are the advertisements and this node's connections to their
 * senders (getNetworkState). `observed.stages` are split-stage descriptions and `observed.routes` the split
 * routes this node could ask (getState().capabilities and its models with a partition). `observed.fileSuppliers`
 * lists connection ids known to offer files; left out, file sharing is unknown and nobody is "files-only".
 * `self.peerId` is this node's own connection, which is never a row; `model` keeps one catalog model's rows.
 */
export function meshRoster(observed = {}, { model = null, planId = null, self = {}, executionClass = 'public-pool', now = Date.now(),
  catalog = defaultCatalog, shortNames = {} } = {}) {
  const connections = Array.isArray(observed.connections) ? observed.connections : undefined;
  const adverts = new Map((observed.peers || []).filter(peer => typeof peer?.peerId === 'string' && peer.peerId !== self.peerId)
    .map(peer => [peer.peerId, peer]));
  const stages = new Map((observed.stages || []).filter(seen => seen?.available && (seen.description?.offer || seen.description?.models?.length)
    && matchesPlan(seen.description, planId) && typeof seen.transportId === 'string' && seen.transportId !== self.peerId).map(seen => [seen.transportId, seen]));
  // A split answers only as a complete route, so a stage is ready to serve when `ask` could use a route it is in.
  const routeInfo = collectRouteStages(observed.routes, executionClass, planId);
  const suppliers = Array.isArray(observed.fileSuppliers) ? new Set(observed.fileSuppliers) : null;
  const observedFiles = Array.isArray(observed.fileObservers) ? new Set(observed.fileObservers) : null;
  const shortName = id => Object.hasOwn(shortNames, id) ? shortNames[id] : null;
  const order = id => { const at = catalog.findIndex(row => row.id === id); return at < 0 ? catalog.length : at; };

  const connectedRows = [...new Set([...adverts.keys(), ...stages.keys()])].map(peerId => {
    const peer = adverts.get(peerId) ?? {}, seen = stages.get(peerId), stage = seen?.description ?? null;
    const hashes = [peer.modelIdentity, ...(Array.isArray(peer.executionOffers) ? peer.executionOffers : []).flatMap(offer => offer?.modelIdentities ?? [])]
      .filter(value => SHA256.test(value));
    const whole = typeof peer.model === 'string' || hashes.length > 0;
    const participantId = [peer.participantId, seen?.participantId].find(value => PARTICIPANT.test(value)) ?? null;
    const routeStage = participantId !== null ? routeInfo.byParticipant.get(participantId) ?? null : null;
    let named = { entry: null, earlier: false }, serves = null, state, detail = null, freeSlots = null, stageIndex = null, stageModel = null;
    if (whole) {
      named = namedModel(catalog, peer.model, hashes); serves = 'whole'; freeSlots = count(peer.availableSlots);
      const route = wholeRoute(catalog, peer, connections, now);
      if (route && askableRoute(route, executionClass)) state = 'ready';
      else if (route) { state = 'busy'; detail = route.capacityUnknown ? 'free slots not reported' : 'no free slot'; }
      else if (peer.readiness === 'ready') {
        state = 'not-usable'; detail = whyNotUsable(peer, named, connections !== undefined && wholeRoute(catalog, peer, undefined, now) !== null, now);
      } else if (peer.readiness === 'loading') { state = 'loading'; detail = preparationText(peer.preparation); }
      else { state = 'not-serving'; detail = READINESS.includes(peer.readiness) ? peer.readiness : 'unavailable'; }
    } else if (stage || routeStage) {
      ({ named, serves, state, detail, freeSlots, stageIndex, stageModel } = classifyStagePeer(stage, routeStage, participantId, routeInfo, catalog));
    } else state = suppliers?.has(peerId) ? 'files-only' : 'connected';
    const updatedAt = [peer.updatedAt, seen?.observedAt].find(value => Number.isFinite(value)) ?? null;
    return { participantId, shortId: participantId?.slice(5, 13) ?? null, identityVerified: participantId !== null,
      sameIdentity: participantId !== null && participantId === self.participantId, peerId,
      role: serves ? 'provider' : 'consumer', advertisedRole: plain(peer.role, 16),
      model: named.entry?.id ?? plain(whole ? peer.model : stageModel?.id), short: named.entry ? shortName(named.entry.id) : null,
      modelIdentity: hashes[0] ?? (SHA256.test(stageModel?.identity) ? stageModel.identity : null),
      inCatalog: named.entry !== null, earlierRelease: named.earlier,
      serves, stage: serves === 'stage' ? stageIndex : null, state, detail, freeSlots, queuedJobs: count(peer.queuedJobs),
      sharesFiles: suppliers?.has(peerId) ? true : suppliers && (!observedFiles || observedFiles.has(peerId)) ? false : null,
      hardware: hardwareOf(peer.hardware), reploidVersion: plain(peer.reploidVersion, 48),
      updatedAt, lastSeenMs: updatedAt === null ? null : Math.max(0, now - updatedAt) };
  });
  const all = [...connectedRows, ...routeOnlyStageRows(routeInfo.byParticipant, connectedRows, { catalog, shortName, self })];

  const key = row => [STATES.indexOf(row.state), order(row.model), row.stage ?? -1];
  const rows = (model ? all.filter(row => row.model === model) : all).sort((a, b) => {
    const left = key(a), right = key(b), at = left.findIndex((value, index) => value !== right[index]);
    return at < 0 ? (a.participantId ?? a.peerId ?? '').localeCompare(b.participantId ?? b.peerId ?? '') : left[at] - right[at];
  });
  // A model asked for by name is counted even when nobody serves it.
  const modelIds = [...new Set([...(model ? [model] : []), ...rows.map(row => row.model).filter(Boolean)])]
    .sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  const listed = new Set(all.map(row => row.peerId).filter(Boolean));
  const gaps = incompletePlans((observed.stages || []).filter(seen => seen?.transportId !== self.peerId), observed.routes, catalog, { planId });
  const gapsOf = id => gaps.filter(gap => gap.model === id).map(({ model: _model, ...gap }) => gap);
  return { schema: PEERS_SCHEMA, capturedAt: new Date(now).toISOString(), model,
    summary: { computers: rows.length, visible: all.length, ready: rows.filter(row => row.state === 'ready').length,
      // Connections that are open or opening and have sent no advertisement yet.
      pending: (connections || []).filter(link => typeof link?.id === 'string' && link.id !== self.peerId
        && !CLOSED.includes(link.phase) && !listed.has(link.id)).length,
      models: modelIds.map(id => ({ model: id, short: shortName(id), computers: rows.filter(row => row.model === id).length,
        ready: rows.filter(row => row.model === id && row.state === 'ready').length,
        // Only while some stages of a split are here and its route is not complete.
        ...(gapsOf(id).length ? { incompletePlans: gapsOf(id) } : {}) })) },
    rows };
}

const STATE_TEXT = {
  ready: () => 'ready to serve',
  busy: row => `loaded, ${row.detail}`,
  loading: row => row.detail ? `loading: ${row.detail}` : 'loading',
  'stage-ready': () => 'stage ready, no usable route',
  'not-usable': row => `reports ready, not usable: ${row.detail}`,
  'not-serving': row => `not serving (${row.detail})`,
  'files-only': () => 'sharing files only',
  connected: () => 'connected only',
};
function ago(ms) {
  if (ms === null) return '-';
  if (ms < 1000) return 'now';
  if (ms < 60000) return `${Math.floor(ms / 1000)}s ago`;
  return ms < 3600000 ? `${Math.floor(ms / 60000)}m ago` : `${Math.floor(ms / 3600000)}h ago`;
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// As the page shows it: the device name, else vendor and architecture. A native adapter's description is
// often its driver, so it is used only when nothing else was reported.
function hardwareText(hardware) {
  const reported = text => !!text && text.toLowerCase() !== 'unknown';
  if (!hardware) return null;
  if (reported(hardware.device)) return hardware.device;
  const family = [hardware.vendor, hardware.architecture].filter(reported).join(' ');
  return family || (reported(hardware.description) ? hardware.description : null);
}

const idLabel = row => (row.identityVerified ? row.shortId : row.shortId ? `${row.shortId} (via route)` : '(unproven)')
  + (row.sameIdentity ? ' (yours)' : '');

/** The summary line, then one table row per computer. */
export function peersText({ model, summary, rows }) {
  const label = entry => entry.short ?? entry.model;
  const scope = model ? ` for ${label(summary.models.find(entry => entry.model === model) ?? { model })} (${summary.visible} visible)` : '';
  const perModel = summary.models.map(entry => `${label(entry)} ${entry.ready}`).join(', ');
  const lines = [`${plural(summary.computers, 'computer')}${scope}, ${summary.ready} ready to serve${perModel ? ': ' + perModel : ''}.`];
  for (const entry of summary.models) for (const gap of entry.incompletePlans ?? []) {
    lines.push(`${label(entry)}, ${gap.plan ? `plan ${gap.plan}` : 'default plan'} with ${gap.stages} stages: ${stageGapText(gap)}.`);
  }
  if (summary.pending) lines.push(`${plural(summary.pending, 'more computer')} had not answered when the wait ended. Try a longer --wait-ms.`);
  if (rows.length) {
    const cells = rows.map(row => [row.role, row.short ?? '-', row.model ?? '-', row.serves === 'stage' ? `stage ${row.stage ?? '?'}` : row.serves ?? '-',
      STATE_TEXT[row.state](row), String(row.freeSlots ?? (row.serves ? '?' : '-')), row.sharesFiles === true ? 'Yes' : row.sharesFiles === false ? 'No' : '?',
      row.reploidVersion ?? '-', hardwareText(row.hardware)?.slice(0, 40) ?? '-', ago(row.lastSeenMs), idLabel(row)]);
    cells.unshift(['ROLE', 'SHORT', 'MODEL', 'SERVES', 'STATE', 'FREE', 'FILES', 'REPLOID', 'HARDWARE', 'LAST SEEN', 'ID']);
    const widths = cells[0].map((_, i) => Math.max(...cells.map(row => row[i].length)));
    lines.push('', ...cells.map(row => row.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()));
  }
  const notes = [];
  if (rows.some(row => row.sharesFiles === null)) notes.push('FILES ? means no weight inventory was observed.');
  if (rows.some(row => row.sameIdentity)) notes.push('(yours) uses the same identity file as this command.');
  if (notes.length) lines.push('', ...notes);
  return lines.join('\n');
}

/** Watches a connect-only participant until the room has been quiet for `quietMs` or `waitMs` has passed,
 * then returns its roster. Rejects when signaling was not joined in that time. */
export async function observePeers(participant, { model = null, planId = null, waitMs = PEERS_WAIT_MS, quietMs = QUIET_MS, pollMs = 250,
  signal, shortNames, catalog } = {}) {
  const started = Date.now();
  // This node's own connection id is the custody peer id its identity certifies.
  const certificate = await Promise.resolve(participant.getCustodyCertificate?.()).catch(() => null);
  const options = { planId, self: { peerId: certificate?.custodyPeerId ?? null, participantId: participant.identity },
    executionClass: participant.executionClass, ...(shortNames ? { shortNames } : {}), ...(catalog ? { catalog } : {}) };
  let joined = false, observed, print = null, changedAt = started;
  for (;;) {
    signal?.throwIfAborted();
    const network = participant.getNetworkState(), state = participant.getState(), files = participant.getFileState?.({ includeReceipts: false });
    joined ||= network.connectionState === 'connected';
    observed = { peers: network.peers, connections: network.connections, stages: state.capabilities,
      routes: (state.models || []).filter(route => route?.partition), fileSuppliers: files?.offering, fileObservers: files?.peers };
    const everyone = meshRoster(observed, options);
    // Who is here and what each is doing; a moving load percentage or slot count is not a new arrival.
    const next = JSON.stringify([joined, everyone.rows.map(row => [row.peerId, row.participantId, row.model, row.serves, row.stage, row.state, row.sharesFiles])]);
    if (next !== print) { print = next; changedAt = Date.now(); }
    const elapsed = Date.now() - started;
    if (elapsed >= waitMs || isRoomSettled(joined, observed, everyone, options.self.peerId, changedAt, quietMs, model)) break;
    await delay(Math.min(pollMs, waitMs - elapsed), undefined, { signal }).catch(error => { signal?.throwIfAborted(); throw error; });
  }
  if (!joined) {
    throw Error(`Could not reach signaling for room ${participant.roomId} within ${Math.round(waitMs / 1000)} s. Run reploid doctor to check the connection.`);
  }
  return { ...meshRoster(observed, { ...options, model }), room: participant.roomId, waitedMs: Date.now() - started };
}
