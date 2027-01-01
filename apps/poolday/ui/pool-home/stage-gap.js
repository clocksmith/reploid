/**
 * What the page says while a split model lacks some of its stages. This file holds every such sentence, so a computer's
 * row, the chat and a failed answer never disagree. Stages count from 1 here, as everywhere on the page; the records
 * and `reploid peers` count from 0.
 */
import { connectingPlans, incompletePlans, stagePlanId } from '../../../../shared/host/partition-stages.js';
import { releasedPlanIds } from '../../../../shared/host/partition-release.js';

const sameModel = (a, b) => !!a && !!b && a.id === b.id && a.identity === b.identity;

// Discovery never lists this browser's own stage. Until it is prepared it names no plan: `index` is then null.
function ownStage({ partition, phase, modelId, descriptor }, model) {
  if (partition !== true || modelId !== model.id) return null;
  if (!descriptor || descriptor.modelIdentity !== model.identity) return { index: null };
  return { index: descriptor.index, phase, offer: { id: model.id, identity: model.identity }, models: [{ planId: descriptor.planId }] };
}

// A private room may use every plan the catalog pins, a public one only a released plan. Null when several plans fit.
function onlyPlan(plans, state, model) {
  const network = state.network || {}, row = (network.models || []).find(item => sameModel(item, model));
  const own = row && ownStage(network.contribution ?? {}, row);
  if (!row || own?.index === null) return null;
  const observed = [...(network.partitionPeers || []), ...(own ? [{ available: true, description: own }] : [])];
  const planId = model.partition?.planId ?? null, released = network.discoveryScope === 'private' ? null : releasedPlanIds(row);
  const found = plans(observed, state.models, [row], { planId }).filter(gap => !released || released.includes(gap.planId));
  return found.length === 1 ? found[0] : null;
}

/** The one split plan of this model that is partly here. Null too for several: no single stage would complete them. */
export const splitGap = (state, model) => onlyPlan(incompletePlans, state, model);

/** What the page says between the moment every stage of the one split is ready and its first route, or ''. */
export function splitConnectingText(state, model) {
  const plan = onlyPlan(connectingPlans, state, model);
  return plan ? `All ${plan.stages} stages are ready. Waiting for them to connect…` : '';
}

function stageList(indexes, stages) {
  const names = indexes.map(index => index + 1);
  return names.length === 1 ? `stage ${names[0]} of ${stages}` : `stages ${names.slice(0, -1).join(', ')} and ${names.at(-1)} of ${stages}`;
}
const sentence = (indexes, stages, one, many) => {
  const list = stageList(indexes, stages);
  return `${list[0].toUpperCase()}${list.slice(1)} ${indexes.length === 1 ? one : many}`;
};

/** What the split waits for, in one sentence: a stage nobody has comes before one that is on its way. */
export function stageGapSentence(gap, model = '') {
  if (!gap) return '';
  if (gap.missing.length) return `No computer found for ${stageList(gap.missing, gap.stages)}${model && ` of ${model}`}.`;
  if (gap.notServing.length) return sentence(gap.notServing, gap.stages, 'is not ready.', 'are not ready.');
  return gap.loading.length ? sentence(gap.loading, gap.stages, 'is preparing…', 'are preparing…') : '';
}

/** The detail of a computer that holds one stage, which alone answers nothing. Its own stage is not what it waits for. */
export function stageRowDetail(state, { model, stage, index, phase }) {
  const gap = splitGap(state, model), planId = stagePlanId(stage);
  const others = gap && (planId === null || planId === gap.planId)
    ? { ...gap, ...Object.fromEntries(['missing', 'notServing', 'loading'].map(name => [name, gap[name].filter(item => item !== index)])) } : null;
  const waitsFor = stageGapSentence(others);
  if (phase === 'waiting') return waitsFor ? `Waiting for other stages. ${waitsFor}` : 'Connected. Waiting for the other model stages to form a complete route.';
  return waitsFor ? `Stage prepared. ${waitsFor}` : 'Model stage prepared; a complete route is required to answer.';
}

/** Whether a computer prepares a stage of one of these models that can still lead to an answer. */
export const stagePreparing = (state, models) => (state.network?.partitionPeers || []).some(peer => peer.available
  && peer.description?.phase === 'loading' && models.some(model => sameModel(model, peer.description.offer) && !splitGap(state, model)?.missing.length));

/** Which stage ended a split answer (`execution.stageGap`, chat-execution.js), or '' when none is known. */
export function lostStageText(gap) {
  if (gap?.missing?.length) return `Connection to ${stageList(gap.missing, gap.stages)} lost.`;
  const stopped = [...(gap?.notServing ?? []), ...(gap?.loading ?? [])].sort((a, b) => a - b);
  return stopped.length ? sentence(stopped, gap.stages, 'stopped serving.', 'stopped serving.') : '';
}
