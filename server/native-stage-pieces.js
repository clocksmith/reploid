/** Which verified pieces each stage of an ordered plan needs, from the model's own manifest and piece index.
 * Supports the standard layout only: untied output head, one owner per tensor, tensors grouped as `embed`, `head` or
 * `layer.<n>`. Anything else is refused by code, never guessed, so a caller can fall back to reading pieces on demand. */
const unsupported = message => Object.assign(new Error(message), { code: 'STAGE_ASSIGNMENT_UNSUPPORTED' });
const invalid = message => Object.assign(new Error(message), { code: 'STAGE_ASSIGNMENT_INVALID' });

/** One row per stage of `plan`: `{ stage, tensorBytes, ranges }`, ranges in shard order as
 * `{ shardIndex, path, offset, size, identity }`. */
export function assignStagePieces({ manifest, index, plan }) {
  if (manifest.inference?.output?.tieWordEmbeddings !== false) throw unsupported('Tied heads need an explicit shared embedding dependency');
  const files = new Map(index.files.map(file => [file.path, file]));
  const stages = plan.partitions.map(stage => ({ stage, pieces: new Set(), tensorBytes: 0 }));
  for (const [name, tensor] of Object.entries(manifest.tensors)) {
    const layer = /^layer\.(\d+)$/.exec(tensor.group);
    const owners = stages.filter(({ stage }) => {
      if (layer) return stage.layerRange[0] <= Number(layer[1]) && Number(layer[1]) <= stage.layerRange[1];
      return tensor.group === 'embed' ? stage.hasEmbedding : tensor.group === 'head' && stage.hasLmHead;
    });
    if (owners.length !== 1) throw unsupported('Unexpected ownership for tensor ' + name);
    for (const span of tensor.spans ?? [tensor]) {
      const shard = manifest.shards[span.shardIndex ?? span.shard], file = shard && files.get(shard.filename);
      if (!file || file.size !== shard.size) throw invalid('Piece index does not match the shard of tensor ' + name);
      owners[0].tensorBytes += span.size;
      let covered = 0;
      for (const piece of file.pieces) {
        const overlap = Math.min(span.offset + span.size, piece.offset + piece.size) - Math.max(span.offset, piece.offset);
        if (overlap <= 0) continue;
        owners[0].pieces.add(piece); covered += overlap;
      }
      if (covered !== span.size) throw invalid('Piece index does not cover a tensor span of ' + name);
    }
  }
  return stages.map(({ stage, pieces, tensorBytes }) => ({ stage, tensorBytes,
    ranges: manifest.shards.flatMap((shard, position) => (files.get(shard.filename)?.pieces ?? []).filter(piece => pieces.has(piece))
      .map(piece => ({ shardIndex: shard.index ?? position, path: shard.filename, offset: piece.offset, size: piece.size, identity: piece.identity }))) }));
}
