import { canonicalPartitionJson } from '../contracts/partition.js';
import { retrievalCostEntry, retrievalCostRecord } from '../retrieval/costs.js';
import { isIncompleteLimitStopReason } from './retry-policy.js';
import { SEARCH_RECIPIENTS_CHANGED } from './search-permission.js';

const assert = (ok, message) => { if (!ok) throw new Error(message); };

export const SYNTHESIS_RECOVERY_SCHEMA = 'reploid.search-synthesis-recovery/v1';
const SYNTHESIS_SCOPE_KEYS = Object.freeze(['recipientIdentity', 'modelId', 'modelIdentity', 'adapterIdentities', 'sharingScope',
  'disclosure', 'planId', 'participantA', 'route', 'requesterIdentity', 'policyId', 'routeId']);
const REMOTE_SYNTHESIS_PLACEMENTS = new Set(['peer-whole-request', 'ordered-layer-partition', 'two-device-layer-partition']);
export const sameSynthesisScope = (a, b) => !!a && !!b && SYNTHESIS_SCOPE_KEYS.every(key =>
  canonicalPartitionJson(a[key] ?? null) === canonicalPartitionJson(b[key] ?? null));

function remoteTarget(attempt, permission, placement, currentNetwork) {
  assert(REMOTE_SYNTHESIS_PLACEMENTS.has(placement),
    'Cannot verify the original remote execution placement before disclosing retrieved sources. Start a fresh search.');
  const binding = attempt.privacyBinding;
  assert(binding?.schema === 'reploid.execution-binding/v2'
    && typeof binding.policyId === 'string' && typeof binding.routeId === 'string'
    && Array.isArray(binding.route?.hops) && binding.route.hops.length > 0
    && binding.route.hops.every(hop => hop.placement === 'remote' && typeof hop.recipient === 'string' && hop.recipient),
  'Cannot verify the original execution binding before disclosing retrieved sources. Start a fresh search.');
  const auth = attempt.authorization;
  const expectedAdapters = (attempt.request.model.adapters || []).map(adapter => adapter.identity);
  assert(auth && auth.policyId === binding.policyId && auth.routeId === binding.routeId
    && auth.modelId === attempt.request.model.id && auth.modelIdentity === attempt.request.model.identity
    && canonicalPartitionJson(auth.adapterIdentities ?? []) === canonicalPartitionJson(expectedAdapters)
    && auth.sharingScope === attempt.request.permissions?.sharingScope
    && typeof auth.disclosure === 'string' && auth.disclosure
    && typeof auth.recipientIdentity === 'string' && auth.recipientIdentity,
  'Cannot verify the original execution recipient authorization before disclosing retrieved sources. Start a fresh search.');
  const recipients = binding.route.hops.map(hop => hop.recipient);
  assert(!auth.recipients || canonicalPartitionJson(auth.recipients) === canonicalPartitionJson(recipients),
    'Cannot verify the original execution recipients before disclosing retrieved sources. Start a fresh search.');
  if (permission) {
    assert(recipients.every(recipient => permission.recipients.includes(recipient)), SEARCH_RECIPIENTS_CHANGED);
  }
  const scope = Object.fromEntries(SYNTHESIS_SCOPE_KEYS.map(key => [key, auth[key] ?? null]));
  return { kind: 'remote', placement, policyId: binding.policyId, routeId: binding.routeId,
    recipients, scope, networkId: currentNetwork };
}

function synthesisTarget(attempt, permission, currentNetwork) {
  const executionPlacement = attempt.execution?.placement ?? null;
  const toolPlacement = attempt.toolCall?.execution?.placement ?? null;
  assert(!executionPlacement || !toolPlacement || executionPlacement === toolPlacement,
    'Cannot verify the original execution placement before disclosing retrieved sources. Start a fresh search.');
  const placement = executionPlacement ?? toolPlacement;
  assert(typeof placement === 'string' && placement,
    'Cannot verify the original execution placement before disclosing retrieved sources. Start a fresh search.');

  const isRemote = !!attempt.authorization
    || !!attempt.privacyBinding?.route?.hops?.some(hop => hop.placement === 'remote')
    || REMOTE_SYNTHESIS_PLACEMENTS.has(placement)
    || (attempt.request.privacy?.placement === 'network-allowed' && placement !== 'local-webgpu');
  if (isRemote) return remoteTarget(attempt, permission, placement, currentNetwork);
  assert(placement === 'local-webgpu',
    'Cannot verify the original local execution placement before disclosing retrieved sources. Start a fresh search.');
  assert(!attempt.searchPermission || attempt.searchPermission.recipients.length === 0,
    'Cannot verify local synthesis recovery against remote search recipients. Start a fresh search.');
  return { kind: 'local', placement, recipients: [], networkId: currentNetwork };
}

/** Whether a failed or interrupted search attempt can resume synthesis from its already-retrieved sources. */
export function canRecoverSynthesis(attempt, messages = null) {
  if (!['failed', 'interrupted'].includes(attempt?.status)) return false;
  if (attempt.retrieval?.outcome !== 'retrieved' || !Array.isArray(attempt.retrieval.sources) || !attempt.retrieval.sources.length) return false;
  if (attempt.toolCall && attempt.toolCall.status !== 'completed') return false;
  if (attempt.retrieval.verification) return false;
  if (isIncompleteLimitStopReason(attempt.execution?.stopReason)) return false;
  if (!Array.isArray(messages)) return true;
  const previousResponse = messages.find(item => item.id === attempt.responseId);
  return typeof previousResponse?.content === 'string' && previousResponse.content.length > 0;
}

export function prepareSynthesisRecovery({ messages, attempt, provider, permission, currentNetwork, refusalOf }) {
  if (!canRecoverSynthesis(attempt, messages)) return null;

  // A dropped or interrupted partial search answer can start a new synthesis on its original source record only
  // when its digest, network, placement, binding and verified recipient identity are all verifiable before disclosure.
  assert(typeof attempt.retrieval.context?.digest === 'string' && /^sha256:[a-f0-9]{64}$/.test(attempt.retrieval.context.digest),
    'Cannot verify the original source-context digest before disclosing retrieved sources. Start a fresh search.');
  if (attempt.authorization?.networkId !== undefined && attempt.authorization.networkId !== null) {
    assert(attempt.authorization.networkId === currentNetwork,
      'Cannot recover synthesis: the network changed after the original answer started. Start a fresh search.');
  }
  if (attempt.searchPermission?.networkId !== undefined && attempt.searchPermission.networkId !== null) {
    assert(attempt.searchPermission.networkId === currentNetwork,
      'Cannot recover synthesis: the network changed after search was allowed. Start a fresh search.');
  }
  const refusal = refusalOf(attempt.execution);
  assert(!refusal, refusal);
  const target = synthesisTarget(attempt, permission, currentNetwork);

  const { progress: _progress, ...originalRetrieval } = structuredClone(attempt.retrieval);
  const retrieval = {
    ...originalRetrieval,
    verification: null,
    costs: retrievalCostRecord({
      retrieval: retrievalCostEntry({
        bearer: provider?.costBearer ?? null,
        service: provider?.searchProvider ?? null,
        meter: { searched: false, usage: null, attempted: 0, documents: 0, failed: 0, bytes: 0, costs: [] }
      })
    })
  };
  const sourceAttemptId = attempt.recovery?.sourceAttemptId ?? attempt.id;
  return {
    sourceAttemptId,
    sourceCallId: `${sourceAttemptId}.search`,
    sourceContextDigest: attempt.retrieval.context.digest,
    retrieval,
    origin: attempt.toolCall?.origin ?? 'request',
    activity: attempt.toolCall?.activity,
    target
  };
}
