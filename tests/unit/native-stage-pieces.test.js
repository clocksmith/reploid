import { expect, it, vi } from 'vitest';
import { stageDirectoryRecord } from '../../server/native-stage-directory.js';
import { assignStagePieces } from '../../server/native-stage-pieces.js';

// The mixer shares a piece with a layer and spans a second piece. Its name carries no placement semantics.
function fixture() {
  const tensor = (group, offset, size = 4) => ({ group, shard: 0, offset, size });
  const tensors = {
    embedding: tensor('embed', 0),
    middle: tensor('layer.1', 4, 2),
    hyper_connection_mixer: { group: 'other', spans: [{ shard: 0, offset: 6, size: 2 }, { shard: 0, offset: 8, size: 4 }] },
    'layers.1.ple': tensor('ngram_table', 12),
    head: tensor('head', 16),
    'layers.2.ple': tensor('ngram_table', 20)
  };
  const pieces = [0, 4, 8, 12, 16, 20].map(offset => ({ offset, size: 4, identity: 'piece-' + offset }));
  const partitions = [0, 1, 2].map(index => ({ index, layerRange: [index, index], hasEmbedding: index === 0, hasLmHead: index === 2 }));
  const gpu = index => ({ owners: [index], residency: 'gpu' });
  const table = {
    embedding: gpu(0), middle: gpu(1), head: gpu(2), hyper_connection_mixer: gpu(2),
    'layers.1.ple': { owners: [1], residency: 'host-range' },
    'layers.2.ple': { owners: [2], residency: 'host-range' }
  };
  const stages = partitions.map(({ index }) => ({ stageIndex: index, requiresTokenIds: true }));
  const resolvePartitionTensorOwnership = vi.fn(() => ({ tensors: table, stages }));
  const manifest = { inference: { output: { tieWordEmbeddings: false }, hyperConnections: {} }, tensors, shards: [{ filename: 'weights', size: 24 }] };
  const index = { files: [{ path: 'weights', size: 24, pieces }] };
  return { manifest, index, plan: { partitions }, table, stages, resolvePartitionTensorOwnership };
}

const unsupported = expect.objectContaining({ code: 'STAGE_ASSIGNMENT_UNSUPPORTED' });
const invalid = expect.objectContaining({ code: 'STAGE_ASSIGNMENT_INVALID' });

it('keeps the mixer on the final stage and counts host ranges on disk only', () => {
  const f = fixture();
  f.plan.tensorOwners = { hyper_connection_mixer: [0] };
  const rows = assignStagePieces(f);
  expect(f.resolvePartitionTensorOwnership).toHaveBeenCalledExactlyOnceWith(f.manifest, f.plan);
  expect(rows.map(row => row.tensorBytes)).toEqual([4, 6, 14]);
  expect(rows.map(row => row.gpuTensorBytes)).toEqual([4, 2, 10]);
  expect(rows.map(row => row.requiresTokenIds)).toEqual([true, true, true]);
  expect(rows.map(row => row.ranges.map(r => r.offset))).toEqual([[0], [4, 12], [4, 8, 16, 20]]);
  expect(rows.map(({ ranges }, stageIndex) => stageDirectoryRecord({ model: { id: 'fixture' }, stageIndex, ranges }).assignedBytes))
    .toEqual([4, 8, 16]);
});

it('replicates only declared spans and deduplicates shared pieces per stage', () => {
  const f = fixture();
  f.table['layers.2.ple'].owners = [2, 0];
  f.table.hyper_connection_mixer.owners = [1, 2];
  const rows = assignStagePieces(f);
  expect(rows.map(row => row.tensorBytes)).toEqual([8, 12, 14]);
  expect(rows.map(row => row.gpuTensorBytes)).toEqual([4, 8, 10]);
  expect(rows.map(row => row.ranges.map(r => r.offset))).toEqual([[0, 20], [4, 8, 12], [4, 8, 16, 20]]);
});

it('never accepts ownership from model data or a plan field, even for tied heads', () => {
  const { manifest, plan, index, table } = fixture();
  plan.tensorOwners = manifest.tensorOwners = table;
  expect(() => assignStagePieces({ manifest, plan, index })).toThrow(unsupported);
  delete manifest.tensors.hyper_connection_mixer;
  expect(() => assignStagePieces({ manifest, plan, index })).toThrow(unsupported);
  delete manifest.tensors['layers.1.ple'];
  delete manifest.tensors['layers.2.ple'];
  delete manifest.inference.hyperConnections;
  expect(assignStagePieces({ manifest, plan, index }).map(row => row.gpuTensorBytes)).toEqual([4, 2, 4]);
  manifest.inference.output.tieWordEmbeddings = true;
  expect(() => assignStagePieces({ manifest, plan, index })).toThrow(unsupported);
});

it.each([null, {}, 1, [], [0, 0], [-1], [3], [0, 1.5], [0, '1']].map(owners => ({ owners })))(
  'rejects invalid or ambiguous owners $owners', ({ owners }) => {
    const f = fixture();
    f.table.hyper_connection_mixer.owners = owners;
    expect(() => assignStagePieces(f)).toThrow(invalid);
  });

it('rejects incomplete or unknown assignments, invalid residency and malformed resolver replies', () => {
  const f = fixture();
  for (const table of [null, [], f.table, { tensors: { ...f.table, missing: f.table.head }, stages: f.stages }]) {
    expect(() => assignStagePieces({ ...f, resolvePartitionTensorOwnership: () => table })).toThrow(invalid);
  }
  delete f.table.middle;
  expect(() => assignStagePieces(f)).toThrow(invalid);
  f.table.middle = { owners: [1], residency: 'auto' };
  expect(() => assignStagePieces(f)).toThrow(invalid);
});

it('requires a complete ordered list of boolean token requirements', () => {
  const f = fixture();
  for (const stages of [null, [], f.stages.toReversed(), [f.stages[0], , f.stages[2]],
    ...[undefined, 1, 'true'].map(requiresTokenIds => [f.stages[0], { stageIndex: 1, requiresTokenIds }, f.stages[2]])]) {
    expect(() => assignStagePieces({ ...f, resolvePartitionTensorOwnership: () => ({ tensors: f.table, stages }) })).toThrow(invalid);
  }
  f.stages[1].requiresTokenIds = false;
  expect(assignStagePieces(f).map(row => row.requiresTokenIds)).toEqual([true, false, true]);
  f.stages[0].requiresTokenIds = false;
  expect(() => assignStagePieces(f)).toThrow(invalid);
});

it('requires both edge stages for a tied embedding', () => {
  const f = fixture();
  f.manifest.inference.output.tieWordEmbeddings = true;
  delete f.manifest.tensors.head;
  delete f.table.head;
  expect(() => assignStagePieces(f)).toThrow(invalid);
  f.table.embedding.owners.push(2);
  expect(assignStagePieces(f).map(row => row.ranges.some(r => r.offset === 0))).toEqual([true, false, true]);
});

it('rejects a gap in an assigned span before returning any assignment', () => {
  const f = fixture();
  f.index.files[0].pieces.splice(2, 1);
  expect(() => assignStagePieces(f)).toThrow(invalid);
});
