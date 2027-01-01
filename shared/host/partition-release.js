import policy from '../config/partition-releases.json' with { type: 'json' };
import { canonicalPartitionJson, partitionAdapterIdentities, samePartitionSplit } from '../../packages/reploid/src/execution/index.js';
import { selectPartitionPlan } from './work-partition-plan.js';

/** Owner-reviewed public releases, never peer-advertised qualification. An approval
 * binds the exact artifact, adapters and route descriptor (including stage identities).
 * Evidence from diagnostic/test-signing journeys does not approve public service.
 * Empty policy intentionally leaves public partition execution closed. */
export function qualifiedPartitionRoute(model, approvals = policy.approvals) {
  if (!model?.partition || !model.identity) return false;
  const partition = model.partition;
  const ids = partition.route?.schema === 'reploid.partition-route/v1'
    ? Array.isArray(partition.route.stages) && partition.route.stages.map(stage => stage?.participantId)
    : [partition.participantA, partition.participantB];
  if (!ids || ids.length < 2 || ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) return false;
  let adapterIdentities;
  try { adapterIdentities = partitionAdapterIdentities(model); }
  catch { return false; } // Malformed discovery is ineligible, not a catalog outage.
  return Array.isArray(approvals) && approvals.some(approval => approval?.partition && Array.isArray(approval.adapterIdentities) && approval.modelId === model.id && approval.modelIdentity === model.identity
    && typeof approval.evidence === 'string' && approval.evidence.trim()
    && canonicalPartitionJson(approval.adapterIdentities) === canonicalPartitionJson(adapterIdentities)
    && (canonicalPartitionJson(approval.partition) === canonicalPartitionJson(partition) || approvesOrderedRoute(approval.partition, partition)));
}

/** An ordered route's descriptor carries allocation identities each stage process makes at start (transport,
 * resident and execution ids), so no reviewed file can equal it across a restart. Its approval instead names
 * what was reviewed: the plan digest and which participant serves each stage, in stage order. */
function approvesOrderedRoute(approved, partition) {
  const stages = partition.route?.stages;
  return partition.schema === 'reploid.partition-selection/v2' && partition.route?.schema === 'reploid.partition-route/v1'
    && Object.keys(approved).length === 2 && typeof approved.planId === 'string' && Array.isArray(approved.stages)
    && approved.planId === partition.planId && partition.route.planId === partition.planId
    && Array.isArray(stages) && stages.length === approved.stages.length
    && stages.every((stage, index) => stage?.index === index && stage.participantId === approved.stages[index])
    && partition.coordinatorId === approved.stages[0];
}

function orderedParticipants(stages, coordinatorId) {
  if (!Array.isArray(stages) || stages.length < 2 || coordinatorId !== stages[0]?.participantId) return false;
  const participants = new Set();
  for (const [index, stage] of stages.entries()) {
    if (stage?.index !== index || typeof stage.participantId !== 'string' || !stage.participantId
      || participants.has(stage.participantId)) return false;
    participants.add(stage.participantId);
  }
  return true;
}

function matchesOrderedSelection(model, selection, route) {
  return selection?.schema === 'reploid.partition-selection/v2' && route?.schema === 'reploid.partition-route/v1'
    && typeof selection.planId === 'string' && selection.planId.length > 0 && selection.planId === route.planId
    && route.modelId === model.id && route.modelIdentity === model.identity;
}

// Only the host's live discovery scope can opt into private ordered routes. Discovery verifies
// the coordinator and its descriptor. Each attempt still needs its exact disclosure and grants.
function eligiblePartitionRoute(model, approvals, { privateRoom = false } = {}) {
  if (privateRoom !== true) return qualifiedPartitionRoute(model, approvals);
  const selection = model?.partition, route = selection?.route;
  if (typeof model?.id !== 'string' || !model.id || typeof model.identity !== 'string' || !model.identity
    || !matchesOrderedSelection(model, selection, route)) return false;
  try { partitionAdapterIdentities(model); }
  catch { return false; }
  return orderedParticipants(route.stages, selection.coordinatorId);
}

export const availablePartitionRoute = (model, approvals, options) => eligiblePartitionRoute(model, approvals, options)
  && ['ready', 'busy'].includes(model.networkAvailability ?? model.availability);

/** Saved selections must still name the currently admitted route. Never substitute. */
export function currentPartitionRoute(model, models, approvals, options) {
  return eligiblePartitionRoute(model, approvals, options) && models.some(current => availablePartitionRoute(current, approvals, options)
    && current.id === model.id && current.identity === model.identity
    && canonicalPartitionJson(partitionAdapterIdentities(current)) === canonicalPartitionJson(partitionAdapterIdentities(model))
    && canonicalPartitionJson(current.partition) === canonicalPartitionJson(model.partition));
}

/** The offer a new attempt of a saved split continues on when the saved route is gone: the same split after a stage
 * restarted or another computer took it over. Null while the saved route is still offered, or when nothing is.
 * A running attempt never takes it. */
export function renewedPartitionRoute(model, models, approvals, options) {
  if (!model?.partition || currentPartitionRoute(model, models, approvals, options)) return null;
  const offers = models.filter(row => availablePartitionRoute(row, approvals, options) && samePartitionSplit(model, row));
  return offers.find(row => (row.networkAvailability ?? row.availability) === 'ready') ?? offers[0] ?? null;
}

/** Check what the requester is about to disclose against the exact selected stage bindings. */
export function matchesPartitionDisclosure(partition, preview) {
  return typeof partition?.planId === 'string' && !!partition.planId && !!preview && Object.keys(partition).every(key =>
    Object.hasOwn(preview, key) && canonicalPartitionJson(preview[key]) === canonicalPartitionJson(partition[key]));
}

/** The split plans of this catalog row that an owner-reviewed approval names: the only ones a public room may use. */
export const releasedPlanIds = (model, approvals = policy.approvals) => (Array.isArray(approvals) ? approvals : [])
  .filter(approval => approval?.modelId === model.id && approval.modelIdentity === model.identity).map(approval => approval.partition?.planId);

/** The page's catalog for split routes. A row that pins further named plans uses one of them only when an
 * owner-reviewed approval names that plan's digest for the same model; otherwise the row's default plan stands.
 * A requester matches routes by plan digest, so this is where a released pooled plan becomes selectable. */
export function releasedPartitionCatalog(models, approvals = policy.approvals) {
  return models.map(model => {
    const name = Object.keys(model.partitionPlans ?? {}).find(key => Array.isArray(approvals) && approvals.some(approval =>
      approval?.modelId === model.id && approval.modelIdentity === model.identity
      && approval.partition?.planId === model.partitionPlans[key].partitionPlanId));
    return name === undefined ? model : selectPartitionPlan([model], model.id, name)[0];
  });
}
