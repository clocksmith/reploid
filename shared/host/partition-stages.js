/**
 * Which stages of a split plan are here, and which are not.
 *
 * A split answers only as a complete route. When some stages of a plan are seen and no route is ready, `peers` and
 * `ask` say which stages are missing, not serving or loading. "Missing" means only that no computer seen in the room
 * describes that stage now. Stage counts come from the plans the catalog pins; for any other plan nothing is said.
 * Every index here counts from 0. The page has its own words (apps/poolday/ui/pool-home/stage-gap.js).
 */
export const stagePlanId = stage => stage?.planId ?? stage?.models?.[0]?.planId ?? stage?.assignment?.planId ?? null;

/** What one stage description says about serving: ready, loading or not-serving. */
export function stageServingState(stage) {
  if (stage?.phase === 'ready' && stage.models?.[0]?.availability !== 'unavailable') return 'ready';
  return stage?.phase === 'loading' ? 'loading' : 'not-serving';
}

// The default plan of a catalog row has no name; `partitionPlans` names the others.
const pinnedPlans = row => [[null, row], ...Object.entries(row.partitionPlans ?? {})]
  .map(([plan, pinned]) => ({ plan, planId: pinned.partitionPlanId, stages: (pinned.partitionRequest?.splitLayers?.length ?? 0) + 1 }))
  .filter(pinned => pinned.planId && pinned.stages > 1);

const bestState = stages => ['ready', 'loading', 'not-serving'].find(state => stages.some(stage => stageServingState(stage) === state));

function planStages(pinned, described) {
  const own = described.filter(stage => stagePlanId(stage) === pinned.planId);
  if (!own.some(stage => stage.index < pinned.stages)) return null;
  // A stage names its plan only once it is prepared. Until then its index and model are all it says, so an
  // unfinished stage with that index is reported as it is and never as missing.
  const unnamed = described.filter(stage => stagePlanId(stage) === null && stageServingState(stage) !== 'ready');
  const gap = { ...pinned, ready: [], loading: [], notServing: [], missing: [] };
  const lists = { ready: gap.ready, loading: gap.loading, 'not-serving': gap.notServing };
  for (let index = 0; index < pinned.stages; index += 1) {
    const at = stages => bestState(stages.filter(stage => stage.index === index));
    (lists[at(own) ?? at(unnamed)] ?? gap.missing).push(index);
  }
  return gap;
}

function plansWithoutRoute(observed, routes, catalog, { planId = null } = {}) {
  const complete = new Set((routes || []).filter(route => route?.partition && ['ready', 'busy'].includes(route.availability)).map(route => route.partition.planId));
  const described = (observed || []).filter(seen => seen?.available && Number.isSafeInteger(seen.description?.index) && seen.description.index >= 0)
    .map(seen => seen.description);
  return catalog.flatMap(row => {
    const stages = described.filter(stage => (stage.offer ?? stage.models?.[0])?.identity === row.identity);
    return pinnedPlans(row).filter(pinned => (!planId || pinned.planId === planId) && !complete.has(pinned.planId))
      .map(pinned => planStages(pinned, stages)).filter(Boolean).map(gap => ({ model: row.id, ...gap }));
  });
}

/**
 * The pinned plans of these catalog models of which some stages were seen and not all are ready.
 * `observed` are the stage descriptions partition discovery keeps and `routes` the routes this node could list:
 * a plan with a ready or busy route is complete, whichever descriptions have arrived. `planId` keeps one plan.
 */
export const incompletePlans = (...args) => plansWithoutRoute(...args).filter(gap => gap.ready.length < gap.stages);

/**
 * The pinned plans whose every stage was seen ready while no route is listed, from the same arguments. The first
 * stage's computer still has to connect to the others and this node to hear of it: a few seconds, or longer when
 * those computers cannot reach each other.
 */
export const connectingPlans = (...args) => plansWithoutRoute(...args).filter(gap => gap.ready.length === gap.stages);

/**
 * Which stages of a chosen split route stopped serving while a request ran. `observed` are the stage descriptions kept
 * now and `before` those kept since it was sent. A node sees only computers it is connected to, and never its own
 * stage, so a stage it did not see ready before is left out: nothing is known about it. Null without `before`, while
 * every stage seen still serves, however busy, and when none does: then this node's own view is gone.
 */
export function routeGap(observed, route, before) {
  const stages = route?.partition?.route?.stages;
  if (!Array.isArray(stages) || !Array.isArray(before)) return null;
  const stateIn = (descriptions, { index, participantId }) => bestState((descriptions || [])
    .filter(seen => seen?.available && seen.participantId === participantId && seen.description?.index === index).map(seen => seen.description));
  const gap = { ready: [], loading: [], notServing: [], missing: [] };
  const lists = { ready: gap.ready, loading: gap.loading, 'not-serving': gap.notServing };
  const known = stages.filter(stage => stateIn(before, stage) === 'ready');
  for (const stage of known) (lists[stateIn(observed, stage)] ?? gap.missing).push(stage.index);
  return gap.ready.length && gap.ready.length < known.length ? gap : null;
}

/**
 * Watches one chosen route while a request runs. A route can be listed before every stage's own computer is connected,
 * so the caller looks again at the approval and at the first text. `gap` then says what stopped serving since.
 */
export function watchRoute(route, observe) {
  const seen = [], look = () => { if (route?.partition) seen.push(...(observe() || [])); };
  look();
  return { look, gap: () => route?.partition ? routeGap(observe(), route, seen) : null };
}

function stageList(indexes) {
  if (indexes.length === 1) return `stage ${indexes[0]}`;
  return `stages ${indexes.slice(0, -1).join(', ')} and ${indexes.at(-1)}`;
}

/** For example "stage 2 is missing; stages 0 and 1 are ready". */
export const stageGapText = ({ missing, notServing, loading, ready }) => [[missing, 'missing'], [notServing, 'not serving'], [loading, 'loading'], [ready, 'ready']]
  .filter(([indexes]) => indexes.length).map(([indexes, state]) => `${stageList(indexes)} ${indexes.length === 1 ? 'is' : 'are'} ${state}`).join('; ');
