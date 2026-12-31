// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { engine } from '../../server/engine/index.js';
import { admitStageRanges } from '../../server/native-stage-directory.js';
import { stageModelFillPlan } from '../../server/native-stage-model-fill.js';
import { assignStagePieces, orderedTokenRequirements } from '../../server/native-stage-pieces.js';
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };

const sha = value => createHash('sha256').update(value).digest('hex');
const config = file => readFileSync(new URL('../../shared/config/' + file, import.meta.url));

// Captured from Doppler 177e34276 resolvePartitionTensorOwnership on the pinned manifests, in
// Object.keys(manifest.tensors) order. Each pair gives the exclusive end and single owner of a run.
// The complete reply digest checks the expansion without copying Doppler's tensor naming rules, and the
// installed Doppler has to give the same reply.
const fixtures = [
  {
    id: 'qwen-4-35b-a3b-text-q4k-ehf16-af32-q40ple',
    manifestHash: 'df67273388a99e3e36830d31288bcff8f983c913d96c7ccfac5ad196f2f2a8fe',
    splitLayers: [11, 23, 31], tokens: [true, false, false, false], ngrams: 128, other: 3,
    hostBytes: [11520258048, 0, 0, 0], gpuBytes: [6902253952, 6333783936, 4222522624, 5738752768],
    runs: [[24, 0], [53, 1], [71, 2], [93, 3], [105, 0], [124, 1], [131, 0], [144, 1], [154, 2], [155, 0],
      [157, 2], [196, 3], [203, 0], [204, 3], [225, 0], [294, 1], [296, 0], [325, 1], [382, 2], [388, 0],
      [391, 2], [462, 3], [498, 0], [501, 3], [539, 0], [645, 1], [658, 0], [681, 1], [766, 2], [781, 0],
      [798, 2], [882, 3], [1099, 0]],
    replyHash: 'a7944908c1a66600e4e5a3f9820a218556b90d71e41bfc7d718b50faae1824f8',
  },
  {
    id: 'qwen-3-8-flash-next-177b-text-source-q40-hq80-af32',
    manifestHash: '93d77c81915f85217dc1e4a62637cd7844d3713b6dfa8b32973992d1ecf3358d',
    splitLayers: [1, 16, 32], tokens: [true, true, false, false], ngrams: 1, other: 1209,
    hostBytes: [0, 28800138240, 0, 0], gpuBytes: [2252135296, 24191540864, 23519418880, 24270912000],
    runs: [[3, 3], [4, 1], [29, 0], [407, 1], [810, 2], [1212, 3], [1213, 0], [1220, 1], [1221, 2], [1224, 3]],
    replyHash: '21f610898f7075d92805c280c45810da1aa48352a029b62beb35b856ef6a1a6c',
  },
];

function ownership(manifest, fixture) {
  const tensors = Object.fromEntries(Object.entries(manifest.tensors).map(([name, tensor], index) => {
    const [, owner] = fixture.runs.find(([end]) => index < end);
    return [name, { owners: [owner], residency: tensor.group === 'ngram_table' ? 'host-range' : 'gpu' }];
  }));
  const stages = fixture.tokens.map((requiresTokenIds, stageIndex) => ({ stageIndex, requiresTokenIds }));
  const reply = { tensors, stages };
  expect(sha(JSON.stringify(reply))).toBe(fixture.replyHash);
  return reply;
}

function pieceIndex(model, manifest) {
  const descriptor = model.source.files.find(file => file.role === 'model-piece-index');
  if (descriptor.url.startsWith('/config/')) {
    const bytes = config(descriptor.url.slice('/config/'.length));
    expect(sha(bytes)).toBe(descriptor.hash);
    return JSON.parse(bytes);
  }
  // The 177B index is remote. Exercise offsets only, with synthetic 64 MiB pieces and no model bytes.
  const stride = 64 * 1024 ** 2;
  const files = manifest.shards.map(({ filename: path, size }) => ({ path, size,
    pieces: Array.from({ length: Math.ceil(size / stride) }, (_, i) => ({
      offset: i * stride, size: Math.min(stride, size - i * stride), identity: 'fixture-' + path + '-' + i,
    })) }));
  const index = { manifestIdentity: model.identity, files };
  descriptor.hash = sha(JSON.stringify(index));
  return index;
}

// Advance a cursor through each tensor span. A duplicated piece cannot compensate for a missing interval.
function checkCoverage(manifest, tensors, stage, ranges) {
  const byFile = Object.groupBy(ranges, range => range.path);
  let hostBytes = 0;
  for (const [name, tensor] of Object.entries(manifest.tensors)) {
    if (!tensors[name].owners.includes(stage)) continue;
    for (const span of tensor.spans ?? [tensor]) {
      if (tensor.group === 'ngram_table') hostBytes += span.size;
      const shard = manifest.shards[span.shardIndex ?? span.shard];
      let cursor = span.offset;
      for (const range of byFile[shard.filename] ?? []) {
        if (range.offset > cursor) break;
        cursor = Math.max(cursor, range.offset + range.size);
        if (cursor >= span.offset + span.size) break;
      }
      expect(cursor, name).toBeGreaterThanOrEqual(span.offset + span.size);
    }
  }
  return hostBytes;
}

it.each(fixtures)('keeps host ranges and GPU spans separate through fill and reopen for $id', async fixture => {
  const model = structuredClone(catalog.find(row => row.id === fixture.id));
  const bytes = config('model-manifests/' + fixture.manifestHash + '.json');
  expect(sha(bytes)).toBe(fixture.manifestHash);
  const manifest = JSON.parse(bytes), index = pieceIndex(model, manifest);
  expect(index.manifestIdentity).toBe('sha256:' + fixture.manifestHash);
  const groups = Object.groupBy(Object.values(manifest.tensors), tensor => tensor.group);
  expect(groups.ngram_table).toHaveLength(fixture.ngrams);
  expect(groups.other).toHaveLength(fixture.other);
  const split = await engine.load('split'), installed = await engine.load('pieces');
  const plan = split.createOrderedLayerPartitionPlanFromManifest(manifest, {
    splitLayers: fixture.splitLayers, activationDtype: 'f32', activationPrecision: 'f32',
  });
  const original = structuredClone(plan), planId = split.hashLayerPartitionPlan(plan);
  const input = { model, manifest, index, plan, planId };
  expect(() => stageModelFillPlan({ ...input, stageIndex: 0 })).toThrow(expect.objectContaining({ code: 'STAGE_ASSIGNMENT_UNSUPPORTED' }));
  const reply = ownership(manifest, fixture), { resolvePartitionTensorOwnership } = installed;
  expect(resolvePartitionTensorOwnership(manifest, plan)).toEqual(reply);
  const rows = assignStagePieces({ ...input, resolvePartitionTensorOwnership });
  expect(rows.map(row => row.requiresTokenIds)).toEqual(fixture.tokens);
  for (const [stageIndex, row] of rows.entries()) {
    const hostBytes = checkCoverage(manifest, reply.tensors, stageIndex, row.ranges);
    expect(hostBytes).toBe(fixture.hostBytes[stageIndex]);
    expect(row.tensorBytes - row.gpuTensorBytes).toBe(hostBytes);
    const expected = { gpuTensorBytes: fixture.gpuBytes[stageIndex], requiresTokenIds: fixture.tokens[stageIndex] };
    expect(row).toMatchObject(expected);
    const fill = stageModelFillPlan({ ...input, stageIndex, resolvePartitionTensorOwnership });
    expect(fill).toMatchObject(expected);
    const stage = { index: stageIndex, resolvePlan: () => ({ plan, planId }) };
    const admitted = admitStageRanges({ record: fill.record }, { ...input, stage, resolvePartitionTensorOwnership });
    expect(admitted).toMatchObject(expected);
    expect(admitted.pieces).toEqual(fill.pieces);
    for (const range of row.ranges) admitted.assertHeld(range);
    expect(orderedTokenRequirements(manifest, plan, resolvePartitionTensorOwnership, { ...stage, ...admitted })
      .stageTokenRequirements).toEqual(fixture.tokens);
  }
  expect(plan).toEqual(original);
  expect(split.hashLayerPartitionPlan(plan)).toBe(planId);
});
