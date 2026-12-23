

/** The status log's network record. A connection that ended is only counted, and a file offer is written as its totals:
 * the full inventory names every piece, which made one line about 330 KB and one day of logs hundreds of megabytes. */
export function summarizeNativeNetwork(network, files) {
  const connections = network?.connections || [];
  const live = connections.filter(connection => !['disconnected', 'failed'].includes(connection.phase));
  return { ...network, connections: live, endedConnections: connections.length - live.length,
    files: files && { ...files, offers: (files.offers || []).map(({ scope, ...offer }) => ({ ...offer,
      modelIdentities: scope?.modelIdentities || [], fileCount: scope?.files?.length ?? 0,
      sizeBytes: (scope?.files || []).reduce((sum, file) => sum + file.sizeBytes, 0) })) } };
}

/** How long a contributed stage may stay failed. An automatic contributor moves to another stage well within it. */
const FAILED_STAGE_MS = 60_000;

/** Calls `onFailed` once, when a whole model that was answering fails or, on a host that contributes a stage, when that
 * stage stays failed: nothing prepares it again in this process. The runtime is closed by then, but part of its GPU
 * memory returns only when the process ends, so the host stops and its service manager starts a clean one. */
export function createServingWatch(onFailed, { contributing = false } = {}) {
  let served = false, reported = false, failedStage = null;
  const report = message => { reported = true; onFailed(new Error(message)); };
  return state => {
    if (!state || reported) return;
    if (state.mode !== 'whole-model') {
      if (state.phase !== 'failed') { clearTimeout(failedStage); failedStage = null; }
      else if (contributing) (failedStage ??= setTimeout(() => report('The stage failed: ' + (state.error || 'unknown failure')), FAILED_STAGE_MS)).unref?.();
      return;
    }
    if (['ready', 'executing'].includes(state.phase)) served = true;
    else if (served && state.phase === 'failed') report('The model stopped answering: ' + (state.error || 'unknown failure'));
  };
}

/** CLI status only. Detailed receipts remain available through getState(); routine
 * notifications must not serialize signed artifact bodies or conversation text.
 * `at` (ISO 8601, UTC) is when the host observed this state. */
export function summarizeNativePartitionState(state, { at = Date.now() } = {}) {
  const text = (value, limit = 256) => {
    if (typeof value !== 'string') return null;
    return value.length > limit ? value.slice(0, limit) + '…' : value;
  };
  const scalar = value => {
    if (typeof value === 'string') return text(value);
    return typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) ? value : null;
  };
  const pick = (value, keys) => Object.fromEntries(keys.filter(key => value?.[key] !== undefined)
    .map(key => [key, scalar(value[key])]));
  const rows = (values, project) => {
    const entries = Array.isArray(values) ? values : [];
    return { count: entries.length, omitted: Math.max(0, entries.length - 16), records: entries.slice(0, 16).map(project) };
  };
  const placement = Array.isArray(state.placement) ? state.placement : [];
  const acquisition = state.acquisition;
  return { event: 'partition-state', at: new Date(at).toISOString(), phase: text(state.phase), error: text(state.error, 1024),
    offering: state.offering === true, modelId: text(state.modelId), unsettledOwners: scalar(state.unsettledOwners),
    progress: state.progress ? pick(state.progress, ['stage', 'phase', 'message', 'loaded', 'total', 'progress',
      'status', 'prepared', 'key', 'elapsedMs', 'startedAt', 'maxDurationMs', 'outstanding']) : null,
    placement: placement.slice(0, 16).map(value => text(value)), placementOmitted: Math.max(0, placement.length - 16),
    descriptor: state.descriptor ? { ...pick(state.descriptor, ['schema', 'modelId', 'modelIdentity', 'planId', 'index',
      'participantId', 'ready', 'residentWeightBytes', 'generationDigest', 'canonicalGenerationId']),
      layerRange: Array.isArray(state.descriptor.layerRange) ? state.descriptor.layerRange.slice(0, 2).map(scalar) : null } : null,
    reservations: state.reservations ? { ...pick(state.reservations, ['active', 'availableSlots', 'closed']),
      ...rows(state.reservations.records, record => ({ attemptId: text(record.identity?.attemptId),
        ...pick(record, ['phase', 'failure', 'reservedAt', 'settlingAt', 'settledAt']) })) } : null,
    routes: rows(state.models, route => {
      const stages = Array.isArray(route?.partition?.route?.stages)
        ? route.partition.route.stages.slice(0, 16).map(stage => text(stage?.participantId))
        : route?.partition ? [text(route.partition.participantA), text(route.partition.participantB)].filter(Boolean)
          : Array.isArray(route?.providerIds) ? route.providerIds.slice(0, 16).map(value => text(value)) : [];
      return { ...pick(route, ['id', 'identity', 'availability', 'placement']),
        planId: text(route?.partition?.planId ?? null), stages };
    }),
    attempts: rows(state.attempts, record => pick(record, ['attemptId', 'threadId', 'status', 'phase'])),
    acquisition: acquisition ? { openingMode: text(acquisition.openingMode),
      memory: pick(acquisition.memory, ['liveBytes', 'allocatedBytes', 'maxBytes', 'peakBytes', 'allocations', 'rejected', 'lost']),
      preparation: pick(acquisition.preparation, ['openMs', 'acquisitionAndMaterializationMs']) } : null };
}
