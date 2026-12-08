/**
 * The `reploid:peer-advertisement` frame of a whole-model provider: written from a host's state, and read from a peer.
 * Pure: no transport, no host ports, no stored peers. Nothing read here is proof of anything; identity and the computer
 * link are verified by the exchange (peer-generation.js).
 */
import { validateExecutionOffers } from '../../chat/execution-offers.js';
import { snapshotJson } from '../../config/index.js';
import { inferenceOfferFromAdvertisement } from '../../contracts/computer-records.js';
import { normalizeGenerationSettingsCapability } from '../generation-settings.js';
import { supportedMeshOperations } from '../operation-envelope.js';
import { publicPreparationProgress } from '../preparation-progress.js';
import { publicProviderHardware } from '../provider-hardware.js';
import { DELIVERY_PROTOCOL, DELIVERY_PROTOCOLS, PATH_DELIVERY_PROTOCOL, advertisedDeliveryProtocol } from '../request-delivery.js';
import { createPeerAdvertisement } from '../swarm-coordination.js';
import { adapterAvailability, adapterSet, advertisedAdapterSet } from './bindings.js';

export const PEER_ADVERTISEMENT = 'reploid:peer-advertisement';
/** Version of the signed settlement records a provider advertises it produces (settlement/charge.js). */
export const SETTLEMENT_PROTOCOL = 1;

const PHASES = ['idle', 'loading', 'ready', 'executing', 'stopping', 'failed'];
const FAILURE = 'Model preparation or execution failed on this computer.';
const softwareVersion = value => typeof value === 'string' && value.length <= 48
  && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(value) ? value : null;
const safeCount = value => (Number.isSafeInteger(value) ? value : 0);

/**
 * The frame a host sends for its current state. Member order is part of the frame's bytes. An optional member is absent,
 * not null, for a host that does not offer it, so an older peer reads exactly the frame it always did.
 *
 * `execution` is the host's execution state (`phase`, `activity`, `progress`, `modelIdentity`, `supportedOperations`,
 * `hardware`, `adapterIdentities`); `freeSlots` what a new request could take now; `accepting` the owner's policy.
 */
export function encodeAdvertisement({ identity, swarmEnabled, offers, session, sequence, modelId, modelContract, execution, executionOffers, accepting, freeSlots,
  queued, reploidVersion, admitsBeforeDisclosure, signsSettlement, executesJobs, freshPaths, generationSettings, computerLink, updatedAt }) {
  const { phase, activity, modelIdentity, supportedOperations } = execution;
  const advertisement = createPeerAdvertisement({ peerId: identity.peerId, swarmEnabled, offers, capabilities: ['generation'],
    contribution: identity.contribution, updatedAt });
  advertisement.model = modelId;
  advertisement.observationSession = session;
  advertisement.observationSequence = sequence;
  advertisement.readiness = accepting ? phase : 'idle';
  advertisement.activity = activity ? { phase: activity.phase,
    completed: safeCount(activity.completed),
    failure: activity.error ? { phase: activity.phase, message: FAILURE } : null } : null;
  advertisement.preparation = advertisement.readiness === 'loading' ? publicPreparationProgress(execution.progress) : null;
  advertisement.modelIdentity = modelIdentity;
  advertisement.executionOffers = executionOffers;
  // The mesh operations this provider runs besides generation (operation-envelope.js). Absent means generation only.
  if (supportedOperations !== undefined) advertisement.supportedOperations = supportedMeshOperations(supportedOperations);
  advertisement.hardware = publicProviderHardware(execution.hardware);
  const version = softwareVersion(reploidVersion);
  if (version) advertisement.reploidVersion = version;
  advertisement.adapterIdentities = execution.adapterIdentities || [];
  if (execution.adapterAvailability?.length) advertisement.adapterAvailability = adapterAvailability(execution.adapterAvailability);
  if (execution.activeAdapterIdentity) advertisement.activeAdapterIdentity = execution.activeAdapterIdentity;
  advertisement.availableSlots = freeSlots;
  advertisement.queuedJobs = queued;
  advertisement.modelContract = modelContract;
  advertisement.identityProtocol = 1;
  // This provider can decide on a request from its details before the prompt is sent. Advertised only
  // by a host that answers `mesh.admit`, so other advertisements are unchanged.
  if (admitsBeforeDisclosure) advertisement.admissionProtocol = 2;
  // This provider signs the settlement records of a charged request: an acceptance of the requester's signed terms
  // before the prompt is sent, and a closing receipt (settlement/charge.js). Advertised only by a host that can
  // name the account it is paid into, so other advertisements are unchanged.
  if (signsSettlement) advertisement.settlementProtocol = SETTLEMENT_PROTOCOL;
  // This provider acknowledges each request frame on arrival and ignores a repeated one, so a requester
  // may send it again to this same computer. A requester never re-sends to one that does not say so.
  if (executesJobs) advertisement.deliveryProtocol = DELIVERY_PROTOCOL;
  // ...and also answers on a fresh channel of the same connection and accepts an ICE restart of it, so a
  // requester may move a stalled re-send there. Protocol 1 stays in `deliveryProtocol` for older requesters.
  if (executesJobs && freshPaths) advertisement.deliveryProtocols = [...DELIVERY_PROTOCOLS];
  // Advertised only by a host that enforces settings, so other advertisements are unchanged.
  if (generationSettings) advertisement.generationSettings = generationSettings;
  if (computerLink) advertisement.computerLink = computerLink;
  return advertisement;
}

/**
 * A received frame as data: null when it is not one. Members only a verifier may set are removed. `link` is the
 * computer link it carries, unverified.
 */
export function readAdvertisement(value) {
  let payload;
  try { payload = snapshotJson(value); } catch { return null; }
  if (!payload || Array.isArray(payload) || typeof payload !== 'object') return null;
  if (!Number.isFinite(payload.updatedAt)) return null;
  const link = payload.computerLink;
  delete payload.computerLink;
  delete payload.computerId;
  delete payload.participantId;
  delete payload.identityVerified;
  try {
    advertisedAdapterSet(payload.adapterIdentities || []);
    if (payload.adapterAvailability !== undefined) adapterAvailability(payload.adapterAvailability);
    if (payload.activeAdapterIdentity !== undefined) adapterSet([payload.activeAdapterIdentity]);
    if (payload.executionOffers !== undefined) payload.executionOffers = validateExecutionOffers(payload.executionOffers);
  } catch { return null; }
  return { payload, link };
}

/** The normalized members of a read advertisement, as a requester keeps them beside the peer's record. */
function advertisedMembers(payload) {
  const readiness = PHASES.includes(payload.readiness) ? payload.readiness : 'unavailable';
  const generationSettings = normalizeGenerationSettingsCapability(payload.generationSettings);
  return {
    activity: payload.activity && PHASES.includes(payload.activity.phase)
      ? { phase: payload.activity.phase, completed: safeCount(payload.activity.completed), failure: payload.activity.failure ? { message: FAILURE } : null } : null,
    model: typeof payload.model === 'string' ? payload.model : null,
    readiness,
    preparation: readiness === 'loading' ? publicPreparationProgress(payload.preparation) : null,
    modelIdentity: payload.modelIdentity || null,
    ...(payload.executionOffers !== undefined ? { executionOffers: payload.executionOffers } : {}),
    ...(payload.supportedOperations !== undefined ? { supportedOperations: supportedMeshOperations(payload.supportedOperations) } : {}),
    hardware: publicProviderHardware(payload.hardware),
    reploidVersion: softwareVersion(payload.reploidVersion),
    adapterIdentities: payload.adapterIdentities || [],
    ...(payload.adapterAvailability ? { adapterAvailability: adapterAvailability(payload.adapterAvailability) } : {}),
    ...(payload.activeAdapterIdentity ? { activeAdapterIdentity: payload.activeAdapterIdentity } : {}),
    // A missing count is unknown, not zero. Placement still sends work only to a computer that reports a free slot.
    availableSlots: Number.isSafeInteger(payload.availableSlots) && payload.availableSlots >= 0 ? payload.availableSlots : null,
    queuedJobs: Number.isSafeInteger(payload.queuedJobs) && payload.queuedJobs > 0 ? payload.queuedJobs : 0,
    modelContract: payload.modelContract || null,
    identityProtocol: payload.identityProtocol === 1 ? 1 : null,
    admissionProtocol: payload.admissionProtocol === 2 ? 2 : null,
    settlementProtocol: payload.settlementProtocol === SETTLEMENT_PROTOCOL ? SETTLEMENT_PROTOCOL : null,
    deliveryProtocol: payload.deliveryProtocol === DELIVERY_PROTOCOL ? DELIVERY_PROTOCOL : null,
    deliveryProtocols: advertisedDeliveryProtocol(payload) === PATH_DELIVERY_PROTOCOL ? [...DELIVERY_PROTOCOLS] : null,
    ...(generationSettings ? { generationSettings } : {})
  };
}

/** Writes a read advertisement's normalized members and offers onto `peer`, the swarm controller's new record of it. */
export function applyAdvertisement(peer, payload, { connectionId }) {
  Object.assign(peer, advertisedMembers(payload));
  // This connection's offers as the canonical records (contracts/computer-records.js), derived from the fields
  // normalized above; a remote advertisement's own `offers` field is never read.
  // An advertisement from before readiness was advertised keeps its offer through the same reader.
  peer.offers = [inferenceOfferFromAdvertisement(payload.readiness === undefined ? { ...peer, readiness: undefined } : peer, { connectionId })].filter(Boolean);
  return peer;
}

/**
 * Whether a frame is newer than what was observed on the same connection attempt: by sequence within one session of the
 * sender, else by its own time. A new attempt's first frame always is.
 */
export function isNewerAdvertisement(payload, previous, attemptId) {
  if (!previous || (previous.attemptId ?? null) !== attemptId) return true;
  const ordered = payload.observationSession === previous.observationSession
    && Number.isSafeInteger(payload.observationSequence) && Number.isSafeInteger(previous.observationSequence);
  return ordered ? payload.observationSequence > previous.observationSequence : payload.updatedAt >= previous.updatedAt;
}
