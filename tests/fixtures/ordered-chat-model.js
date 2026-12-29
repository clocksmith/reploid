/** A live ordered entry with stable participants and process-specific allocation ids. */
export function orderedChatModel({ id = 'model', identity = 'sha256:' + 'a'.repeat(64), tag = 'run',
  ids = ['1', '2', '3'].map(c => 'peer:' + c.repeat(24)), planId = 'sha256:' + 'b'.repeat(64) } = {}) {
  const stages = ids.map((participantId, index) => ({ index, participantId,
    transportId: 't-' + tag + index, residentId: 'stage-' + tag + index, executionId: 'program-' + tag + index }));
  const route = { schema: 'reploid.partition-route/v1', modelId: id, modelIdentity: identity, planId, stages,
    activation: { schema: 'doppler.activation-tensor/v1', dtype: 'f32', hiddenSize: 8, precision: 'f32', components: 1, elementStrideBytes: 4 } };
  return { id, identity, provider: 'doppler', availability: 'ready', adapters: [],
    partition: { schema: 'reploid.partition-selection/v2', planId, coordinatorId: ids[0], route } };
}
