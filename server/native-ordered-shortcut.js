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

/** How long a contributor that chose its own stage keeps it before it may move to a scarcer one, while idle. */
const AUTO_STAGE = Object.freeze({ dwellMs: 60_000 });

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
