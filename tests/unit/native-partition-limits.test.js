// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { parseArgs } from 'node:util';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../server/native-participant-cli.js';
import { nativeCommand } from '../../server/native-node-commands.js';
import { nodeArguments } from '../../server/native-node.js';
import { nativeStageSelection } from '../../server/native-ordered-shortcut.js';
import { participantOptions } from '../../server/native-participant-options.js';
import { nativePartitionRuntimeConfig, withNativePartitionCaps } from '../../server/native-partition-limits.js';
import { selectPartitionPlan } from '../../shared/host/work-partition-plan.js';
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };
import policy from '../../shared/config/partition-policy.json' with { type: 'json' };

const base = catalog.find(row => row.partitionPlans?.three);
const [three] = selectPartitionPlan([base], base.id, 'three');
const legacy = catalog.find(row => row.id === 'qwen-3-5-2b-q4k-ef16-af32');
const GiB = 2 ** 30;
const contribution = { contribute: true, 'execution-mode': 'partition' };
const flags = (...args) => parseArgs({ args: nodeArguments(nativeCommand(args).args, { home: '/unused' }).args,
  options: participantOptions }).values;
const stage = (model, index) => nativeStageSelection(model, { ...contribution, 'partition-index': index });

it('forwards the numbered split and applies its caps to this process without changing the catalog', () => {
  const values = flags('split', '27b', '--plan', 'three', '--stage=2', '--prefill-token-chunk-size', '4',
    '--max-gpu-buffer-bytes', String(6 * GiB), '--room-token-file', '/private/token');
  expect(values).toMatchObject({ ...contribution, model: base.id, plan: 'three', 'partition-index': '2',
    'room-token-file': '/private/token' });
  const before = structuredClone(three);
  const { model, ordered } = nativeStageSelection(three, values);
  expect(ordered.stage).toMatchObject({ modelId: base.id, index: 2 });
  const expected = structuredClone(three.partitionRuntime.runtimeConfig);
  expected.inference.session.prefillTokenChunkSize = 4;
  expect(nativePartitionRuntimeConfig(model)).toEqual(expected);
  expect(model.partitionRuntime.maxGpuBufferBytes).toEqual([6, 6, 6].map(value => value * GiB));
  expect(three).toEqual(before);
  expect(model.partitionPlanId).toBe(three.partitionPlanId);
  expect(stage(three, '1').model).toBe(three);
});

it('keeps tighter per-stage limits on reassignment and accepts the long option', () => {
  const values = flags('split', '27b', '--plan=three', '--partition-index', 'auto',
    '--prefill-token-chunk-size=512', '--max-gpu-buffer-bytes=' + 7.5 * GiB);
  const { model, ordered } = nativeStageSelection(three, values);
  expect(ordered.stage.assignment).toBe('auto');
  expect(model.partitionRuntime.maxGpuBufferBytes).toEqual([7.5, 7.5, 7].map(value => value * GiB));
  expect(model.partitionRuntime.runtimeConfig).toEqual(three.partitionRuntime.runtimeConfig);
  expect(nativeStageSelection(three, { 'connect-only': true }).ordered.stage).toBeNull();
  expect(() => stage(three, '3')).toThrow(/Ordered host stage/);
  expect(() => stage(base, '2')).toThrow(/Ordered host stage/);
});

it('supports additional cuts in operator plans and leaves legacy stages bounded', () => {
  const model = { id: 'custom', partitionPlan: { schema: 'doppler.layer-partition-contract/v3', stageCount: 5 } };
  expect(stage(model, '4').ordered.stage.index).toBe(4);
  expect(() => stage(model, '5')).toThrow(/Ordered host stage/);
  expect(stage(legacy, '1').model.partitionContributionIndexes).toEqual([1]);
  expect(() => stage(legacy, '2')).toThrow(/stages 0 and 1/);
  expect(() => stage(legacy, 'auto')).toThrow(/numbered stage/);
  const capped = withNativePartitionCaps(legacy, { ...contribution, 'prefill-token-chunk-size': '8',
    'max-gpu-buffer-bytes': String(8 * GiB) });
  expect(capped.partitionRuntime.runtimeConfig.inference.session).toMatchObject({
    prefillTokenChunkSize: 8, prefillChunkLayers: policy.prefillChunkLayers, kvcache: { maxSeqLen: expect.any(Number) } });
  expect(capped.partitionRuntime.maxGpuBufferBytes).toEqual([policy.maxGpuBufferBytes, policy.maxGpuBufferBytes]);
});

it('refuses ambiguous, negative, fractional and unsafe index or cap values', () => {
  for (const value of ['', '-1', '01', '1.5', '1e2', '+2', ' 2', '9007199254740992']) {
    expect(() => nativeCommand(['split', '27b', '--stage=' + value])).toThrow(/--stage/);
    expect(() => stage(three, value)).toThrow(/--partition-index/);
  }
  for (const key of ['prefill-token-chunk-size', 'max-gpu-buffer-bytes']) {
    for (const value of ['0', '-1', '01', '1.5', 'auto', '1e2', '9007199254740992']) {
      expect(() => withNativePartitionCaps(three, { ...contribution, [key]: value })).toThrow(key);
    }
  }
  expect(() => flags('split', '27b', '--stage', '2', '--partition-index', '1')).toThrow(/in place of/);
  expect(() => nativeStageSelection(three, { ...contribution, 'partition-index': '1' }, {})).toThrow(/--ordered-config/);
});

it('keeps caps out of signed, canonical, whole-model and requester paths', () => {
  const caps = { ...contribution, 'prefill-token-chunk-size': '4' };
  for (const options of [{ 'connect-only': true }, { contribute: false }, { canonical: true }, { 'execution-mode': 'whole-model' }]) {
    expect(() => nativeStageSelection(three, { ...caps, ...options })).toThrow(/partition contributor/);
  }
  expect(() => nativeStageSelection({ ...three, capsule: {} }, caps)).toThrow(/unsigned/);
  expect(() => nativeStageSelection(three, { ...contribution, 'partition-index': '2', 'connect-only': true }))
    .toThrow(/--partition-index/);
});

it('rejects invalid plan indexes and caps in the participant before creating state or loading a provider', async () => {
  const home = await mkdtemp(join(tmpdir(), 'reploid-stage-options-'));
  const request = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network during validation'));
  try {
    for (const [name, index, extra, expected] of [
      ['27b', '3', ['--plan', 'three'], /Ordered host stage/],
      ['27b', '2', ['--plan', 'pooled'], /Ordered host stage/],
      ['2b', '2', [], /stages 0 and 1/],
      ['27b', '2', ['--plan', 'three', '--prefill-token-chunk-size', '0'], /--prefill-token-chunk-size/],
      ['27b', '2', ['--plan', 'three', '--max-gpu-buffer-bytes', '1.5'], /--max-gpu-buffer-bytes/],
    ]) {
      const command = nativeCommand(['split', name, '--stage', index, ...extra, '--gpu-module', join(home, 'unused.js')]);
      await expect(main({ argv: nodeArguments(command.args, { home }).args })).rejects.toThrow(expected);
    }
    expect(await readdir(home)).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  } finally {
    request.mockRestore();
    await rm(home, { recursive: true, force: true });
  }
});
