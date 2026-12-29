/**
 * `reploid split <model> --stage N` and `reploid ask <model>` name a stage, or none, without a host file. For a
 * catalog model whose split is an ordered Doppler plan (the 27B), a stage number alone is not a host
 * configuration: the contributor must also state its own allocation identities and route limits, as
 * `--ordered-config` does. These shortcuts stand for exactly that documented configuration, with the
 * application's limits and identities made for this process.
 */
import { randomUUID } from 'node:crypto';
import { isWorkOrderedModel, snapshotWorkOrderedParticipation } from '../shared/host/work-partition-plan.js';
import orderedPolicy from '../shared/config/ordered-participation.json' with { type: 'json' };
import { requireValue } from './native-host-utils.js';
import { isPartitionIndex } from './native-participant-options.js';
import { withNativePartitionCaps } from './native-partition-limits.js';

/** How long a contributor that chose its own stage keeps it before it may move to a scarcer one, while idle. */
const AUTO_STAGE = Object.freeze({ dwellMs: 60_000 });

function readStageIndex(values, ordered) {
  const index = values['partition-index'];
  if (index === undefined) return null;
  requireValue(isPartitionIndex(index) && values.contribute && !values['connect-only']
    && ordered === null && values['execution-mode'] !== 'whole-model',
  'Use --partition-index NUMBER|auto on a partition contributor without --ordered-config');
  return index === 'auto' ? index : Number(index);
}

/** The participant uses the selected plan's stage count, including for a private model configuration. */
export function nativeStageSelection(selected, values, ordered = null) {
  const stageIndex = readStageIndex(values, ordered);
  const model = selected && withNativePartitionCaps(selected, values);
  if (ordered !== null) ordered = snapshotWorkOrderedParticipation(ordered, values.canonical, model ? [model] : []);
  requireValue(model, 'Model is absent from the application catalog');
  if (ordered || stageIndex === null && !values['connect-only']) return { model, ordered };
  if (!values.canonical && values['execution-mode'] !== 'whole-model') {
    const shortcut = shortcutOrderedParticipation({ model, models: [model], stageIndex });
    if (shortcut) return { model, ordered: shortcut };
  }
  if (stageIndex === null) return { model, ordered: null };
  requireValue(stageIndex !== 'auto', `${model.name} needs a numbered stage; only a model with an ordered plan can choose its own`);
  requireValue(stageIndex < 2, `${model.name} has stages 0 and 1 in this mode`);
  return { model: { ...model, partitionContributionIndexes: [stageIndex] }, ordered: null };
}

/** `stageIndex` is the contributor's stage, 'auto' to let it pick the least supplied one it observes (the only Launch 3
 * mechanism a shortcut turns on; the others need measured limits, so they stay in `--ordered-config`), or null for a
 * weightless requester. Returns null for other models. */
export function shortcutOrderedParticipation({ model, models, stageIndex = null, createId = randomUUID }) {
  if (!isWorkOrderedModel(model)) return null;
  if (stageIndex === 'auto') {
    return snapshotWorkOrderedParticipation({ stage: { modelId: model.id, assignment: 'auto' }, ...orderedPolicy.limits,
      orchestration: { autoStage: { ...AUTO_STAGE } } }, null, models);
  }
  const stage = stageIndex === null ? null
    : { modelId: model.id, index: stageIndex, residentId: 'stage-' + createId(), executionId: 'program-' + createId() };
  return snapshotWorkOrderedParticipation({ stage, ...orderedPolicy.limits }, null, models);
}
