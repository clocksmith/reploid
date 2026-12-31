import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { engine } from '../../server/engine/index.js';
import { resolveServedFile } from '../../server/browser-roots.js';
import { DOPPLER_PARTITIONS_MODULE_URL } from '../../shared/engine/doppler-urls.js';
import { createWorkPartitionPlan } from '../../shared/host/work-partition-plan.js';
import { defineEngine } from '../../packages/reploid/src/engine/index.js';
import dopplerPin from '../../shared/config/doppler-package.json' with { type: 'json' };
import { stageDirectoryRecord } from '../../server/native-stage-directory.js';
import { assignStagePieces, leastStageGpuBytes, orderedTokenRequirements } from '../../server/native-stage-pieces.js';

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

const config = name => JSON.parse(readFileSync(new URL('../../shared/config/' + name, import.meta.url), 'utf8'));
const published = filename => {
  const index = config('model-pieces/' + filename + '.json');
  return { index, manifest: config('model-manifests/' + index.manifestIdentity.slice(7) + '.json') };
};
const f32 = { activationDtype: 'f32', activationPrecision: 'f32' };

it('gives every weight piece of Qwen 4 35B to exactly one of four parts with the installed Doppler', async () => {
  const { version, integrity } = dopplerPin;
  expect(JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url))).packages['node_modules/dopplerx'])
    .toMatchObject({ version, integrity });
  const split = await engine.load('split'), { resolvePartitionTensorOwnership } = await engine.load('pieces');
  const { index, manifest } = published('qwen4-35b-q4k-q40ple-pieces');
  const plan = split.createOrderedLayerPartitionPlanFromManifest(manifest, { splitLayers: [11, 23, 31], ...f32 });
  const rows = assignStagePieces({ manifest, index, plan, resolvePartitionTensorOwnership });
  const key = (path, offset) => path + '#' + offset, shards = new Set(manifest.shards.map(shard => shard.filename));
  const assigned = rows.flatMap(row => row.ranges.map(range => key(range.path, range.offset)));
  expect(new Set(assigned).size).toBe(assigned.length);
  expect(assigned.toSorted()).toEqual(index.files.filter(file => shards.has(file.path))
    .flatMap(file => file.pieces.map(piece => key(file.path, piece.offset))).toSorted());
  expect(rows.map(row => row.requiresTokenIds)).toEqual([true, false, false, false]);
  // The per-layer embeddings of the first part are read from disk and never loaded onto its GPU.
  expect(rows.map(row => row.gpuTensorBytes < row.tensorBytes)).toEqual([true, false, false, false]);
});

it.each([
  ['browser', () => import(pathToFileURL(resolveServedFile(DOPPLER_PARTITIONS_MODULE_URL)).href)], ['Node server', () => engine.load('split')]
])('refuses to split Inkling 2 Mini in the %s, because no part would run its final input', async (_form, load) => {
  const split = await load();
  const chosen = (manifest, splitLayers) => {
    const plan = split.createOrderedLayerPartitionPlanFromManifest(manifest, { splitLayers, ...f32 });
    const base = { id: manifest.modelId, provider: 'doppler', executionModes: ['partition'], adapters: [] };
    return [{ ...base, partitionPlan: plan }, { ...base, partitionRequest: { splitLayers, ...f32 }, partitionPlanId: split.hashLayerPartitionPlan(plan) }];
  };
  const inkling = published('inkling-2-mini-pieces').manifest, qwen = published('qwen4-35b-q4k-q40ple-pieces').manifest;
  for (const selected of chosen(inkling, [10])) expect(() => createWorkPartitionPlan(split, inkling, selected)).toThrow('model.final_input.query');
  for (const selected of chosen(qwen, [11, 23, 31])) expect(createWorkPartitionPlan(split, qwen, selected).partitions).toHaveLength(4);
});

it('keeps a layout closed when Doppler does not say which part owns a tensor', async () => {
  const split = await engine.load('split'), { index, manifest } = published('qwen4-35b-q4k-q40ple-pieces');
  const plan = split.createOrderedLayerPartitionPlanFromManifest(manifest, { splitLayers: [11, 23, 31], ...f32 });
  expect(() => assignStagePieces({ manifest, index, plan })).toThrow(unsupported);
});

it('exposes trusted ownership only on partition views and keeps token requirements separate from the plan', async () => {
  const f = fixture(), load = async () => ({ resolvePartitionTensorOwnership: f.resolvePartitionTensorOwnership });
  const newer = defineEngine({ name: 'fixture', capabilities: { pieces: load, split: load, memory: load } });
  expect((await newer.load('memory')).resolvePartitionTensorOwnership).toBeUndefined();
  expect((await newer.load('pieces')).resolvePartitionTensorOwnership).toBe(f.resolvePartitionTensorOwnership);
  const split = await newer.load('split', ['resolvePartitionTensorOwnership']), plan = structuredClone(f.plan);
  f.stages[2].requiresTokenIds = false;
  expect(orderedTokenRequirements(f.manifest, f.plan, split.resolvePartitionTensorOwnership).stageTokenRequirements).toEqual([true, true, false]);
  expect(f.plan).toEqual(plan);
});

it('refuses to drop a local storage token requirement under a missing or disagreeing split resolver', () => {
  const f = fixture(), local = { index: 1, requiresTokenIds: true };
  f.stages[1].requiresTokenIds = false;
  for (const resolve of [undefined, f.resolvePartitionTensorOwnership]) {
    expect(() => orderedTokenRequirements(f.manifest, f.plan, resolve, local)).toThrow(invalid);
  }
  expect(orderedTokenRequirements(f.manifest, f.plan, undefined)).toEqual({});
});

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

it('counts the least a part can take on the GPU: no host range, and an F32 tensor as F16', () => {
  const f = fixture(), least = () => [0, 1, 2].map(stageIndex => leastStageGpuBytes({ ...f, stageIndex }));
  expect(least()).toEqual([4, 2, 10]);
  f.manifest.tensors.head.dtype = 'F32'; f.manifest.tensors.embedding.dtype = 'Q4_K_M';
  expect(least()).toEqual([4, 2, 8]);
  // Without Doppler's ownership nothing says what stays off the GPU, so nothing is refused for it.
  expect(leastStageGpuBytes({ ...f, stageIndex: 0, resolvePartitionTensorOwnership: undefined })).toBeNull();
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
