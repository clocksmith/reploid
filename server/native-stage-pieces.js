/** Which verified pieces each stage of an ordered plan needs, from the model's own manifest and piece index. */
const unsupported = message => Object.assign(new Error(message), { code: 'STAGE_ASSIGNMENT_UNSUPPORTED' });
const invalid = message => Object.assign(new Error(message), { code: 'STAGE_ASSIGNMENT_INVALID' });

/** The standard untied layout supported without a Doppler ownership resolver. */
function standardOwner(partitions, name, group) {
  const layer = /^layer\.(\d+)$/.exec(group);
  const owners = [];
  partitions.forEach((stage, index) => {
    const owns = layer ? stage.layerRange[0] <= Number(layer[1]) && Number(layer[1]) <= stage.layerRange[1]
      : (group === 'embed' && stage.hasEmbedding) || (group === 'head' && stage.hasLmHead);
    if (owns) owners.push(index);
  });
  if (owners.length !== 1) throw unsupported('Unexpected ownership for tensor ' + name);
  return { owners, residency: 'gpu' };
}

const record = value => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));

function checkStageRequirements(stages, partitions) {
  for (const [index, stage] of partitions.entries()) {
    const row = stages[index];
    if (!record(row) || Object.keys(row).length !== 2 || row.stageIndex !== index
      || typeof row.requiresTokenIds !== 'boolean' || (stage.hasEmbedding && !row.requiresTokenIds)) {
      throw invalid('Invalid token requirement for stage ' + index);
    }
  }
}

function checkTensorOwner(row, partitions, name) {
  const { owners, residency } = row;
  if (Object.keys(row).length !== 2 || !Array.isArray(owners) || !owners.length || new Set(owners).size !== owners.length
    || !['gpu', 'host-range'].includes(residency)) throw invalid('Invalid ownership for tensor ' + name);
  for (const index of owners) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= partitions.length || !partitions[index]) {
      throw invalid('Invalid stage owner for tensor ' + name);
    }
  }
}

function checkTensorTable(tensors, manifest, partitions) {
  const names = Object.keys(manifest.tensors);
  if (Object.keys(tensors).length !== names.length) throw invalid('Tensor ownership does not cover the manifest');
  for (const name of names) {
    const row = tensors[name];
    if (!Object.hasOwn(tensors, name) || !record(row)) throw invalid('Missing ownership for tensor ' + name);
    checkTensorOwner(row, partitions, name);
    if (manifest.inference?.output?.tieWordEmbeddings && manifest.tensors[name].group === 'embed'
      && partitions.some((stage, index) => (stage.hasEmbedding || stage.hasLmHead) && !row.owners.includes(index))) {
      throw invalid('Missing tied embedding owner for tensor ' + name);
    }
  }
}

/** Only the trusted Doppler resolver can supply ownership. A field on the manifest or plan has no authority.
 * Require the complete reply before assigning any pieces. Stage token needs are metadata, never a grant. */
function resolveOwners(manifest, plan, resolvePartitionTensorOwnership) {
  if (resolvePartitionTensorOwnership === undefined) {
    if (manifest.inference?.output?.tieWordEmbeddings !== false) throw unsupported('Tied heads need an explicit shared embedding dependency');
    return null;
  }
  if (typeof resolvePartitionTensorOwnership !== 'function') throw invalid('Expected a Doppler ownership resolver');
  const reply = resolvePartitionTensorOwnership(manifest, plan);
  if (!record(reply) || !record(reply.tensors) || Object.keys(reply).length !== 2
    || !Array.isArray(reply.stages) || reply.stages.length !== plan.partitions.length) {
    throw invalid('Expected complete Doppler tensor and stage ownership');
  }
  checkStageRequirements(reply.stages, plan.partitions);
  checkTensorTable(reply.tensors, manifest, plan.partitions);
  return reply;
}

/** Local requirements accompany the validated program without changing Doppler's hashed plan or the signed route. */
export function orderedTokenRequirements(manifest, plan, resolvePartitionTensorOwnership, localStage) {
  const stages = resolvePartitionTensorOwnership === undefined ? undefined
    : resolveOwners(manifest, plan, resolvePartitionTensorOwnership).stages;
  // A separately supplied piece reader must not lose a token requirement when the execution module differs.
  if (localStage?.requiresTokenIds === true && !stages?.[localStage.index]?.requiresTokenIds) {
    throw invalid('Stage storage requires token IDs missing from the execution contract');
  }
  return stages ? { stageTokenRequirements: Object.freeze(stages.map(row => row.requiresTokenIds)) } : {};
}

/** Recompute this from trusted ownership on open. It is never read from a directory record. */
export function stageRequirements(assignment) {
  if (assignment?.requiresTokenIds === undefined) return {};
  return { gpuTensorBytes: assignment.gpuTensorBytes, requiresTokenIds: assignment.requiresTokenIds };
}

/** The least GPU memory the weights of one stage can take, or null without Doppler's ownership: a layout alone does not say
 * which tensors stay off the GPU. The engine may store an F32 tensor as F16; it stores no other type smaller. */
export function leastStageGpuBytes({ manifest, plan, stageIndex, resolvePartitionTensorOwnership }) {
  if (resolvePartitionTensorOwnership === undefined) return null;
  const { tensors } = resolveOwners(manifest, plan, resolvePartitionTensorOwnership);
  return Object.entries(manifest.tensors).reduce((bytes, [name, tensor]) => {
    const { owners, residency } = tensors[name];
    if (residency !== 'gpu' || !owners.includes(stageIndex)) return bytes;
    const size = (tensor.spans ?? [tensor]).reduce((sum, span) => sum + span.size, 0);
    return bytes + (/^f32$/i.test(tensor.dtype) ? size / 2 : size);
  }, 0);
}

/** One row per stage. tensorBytes counts all assigned spans, gpuTensorBytes only GPU-resident spans.
 * Disk ranges cover both kinds, one copy of each verified piece per stage in shard order. */
export function assignStagePieces({ manifest, index, plan, resolvePartitionTensorOwnership }) {
  const ownership = resolveOwners(manifest, plan, resolvePartitionTensorOwnership);
  const files = new Map(index.files.map(file => [file.path, file]));
  const stages = plan.partitions.map(stage => ({ stage, pieces: new Set(), tensorBytes: 0, gpuTensorBytes: 0 }));
  for (const [name, tensor] of Object.entries(manifest.tensors)) {
    const { owners, residency } = ownership ? ownership.tensors[name] : standardOwner(plan.partitions, name, tensor.group);
    for (const span of tensor.spans ?? [tensor]) {
      const shard = manifest.shards[span.shardIndex ?? span.shard], file = shard && files.get(shard.filename);
      if (!file || file.size !== shard.size) throw invalid('Piece index does not match the shard of tensor ' + name);
      for (const owner of owners) {
        stages[owner].tensorBytes += span.size;
        if (residency === 'gpu') stages[owner].gpuTensorBytes += span.size;
      }
      let covered = 0;
      for (const piece of file.pieces) {
        const overlap = Math.min(span.offset + span.size, piece.offset + piece.size) - Math.max(span.offset, piece.offset);
        if (overlap <= 0) continue;
        for (const owner of owners) stages[owner].pieces.add(piece);
        covered += overlap;
      }
      if (covered !== span.size) throw invalid('Piece index does not cover a tensor span of ' + name);
    }
  }
  return stages.map(({ stage, pieces, tensorBytes, gpuTensorBytes }, i) => ({ stage, tensorBytes, gpuTensorBytes,
    ...(ownership ? { requiresTokenIds: ownership.stages[i].requiresTokenIds } : {}),
    ranges: manifest.shards.flatMap((shard, position) => (files.get(shard.filename)?.pieces ?? []).filter(piece => pieces.has(piece))
      .map(piece => ({ shardIndex: shard.index ?? position, path: shard.filename, offset: piece.offset, size: piece.size, identity: piece.identity }))) }));
}
