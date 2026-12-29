// @vitest-environment node
import { it } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as native from 'dopplerx/partitions';
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };
import { createWorkPartitionPlan, selectPartitionPlan } from '../../shared/host/work-partition-plan.js';
import { readNativeModelConfiguration } from '../../server/native-model-config.js';
import { withNativePartitionCaps } from '../../server/native-partition-limits.js';
import { DOPPLER_PARTITIONS_MODULE_URL } from '../../shared/engine/doppler-urls.js';
import { resolveServedFile } from '../../server/browser-roots.js';

// The browser copy is the vendored tree the page serves for the pinned Doppler version.
const browser = await import(pathToFileURL(resolveServedFile(DOPPLER_PARTITIONS_MODULE_URL)).href);

const pinned = 'sha256:a000b91dd404ff328a0deaa2f5e3ff89b5c73c9a93001d1870c145df4fdd882c';
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

it('binds the same three-stage 27B plan in the browser and installed runtime with a local prefill cap', async () => {
  const base = catalog.find(model => model.partitionPlanId === pinned);
  const [selected] = selectPartitionPlan([base], base.id, 'three');
  const manifest = JSON.parse(await readFile(new URL('../../shared' +
    base.source.files.find(file => file.role === 'model-manifest').url, import.meta.url)));
  const expected = 'sha256:99d9d8251d33d40407193da668a2aff7e7396ec9e883407fe0dcf7b1ea51c2b9';
  const plan = createWorkPartitionPlan(browser, manifest, selected);
  assert.equal(browser.hashLayerPartitionPlan(plan), expected);
  assert.deepEqual(plan.splitLayers, [14, 45]);
  assert.deepEqual(plan.partitions.map(stage => stage.layerRange), [[0, 13], [14, 44], [45, 63]]);
  assert.deepEqual(selected.partitionRuntime.maxGpuBufferBytes, [8, 8, 7].map(gib => gib * 2 ** 30));
  const capped = withNativePartitionCaps(selected, { contribute: true, 'prefill-token-chunk-size': '4' });
  for (const index of [0, 1, 2]) {
    const local = createWorkPartitionPlan(native, manifest, index === 2 ? capped : selected, index);
    assert.deepEqual(local, plan);
    assert.equal(native.hashLayerPartitionPlan(local), expected);
  }
});

it('reconstructs the pinned 27B ordered contract in browser and native and refuses incompatible inputs', async () => {
  const selected = catalog.find(model => model.partitionPlanId === pinned);
  assert.ok(selected);
  assert.equal(selected.partitionPlan, undefined);
  const descriptor = selected.source.files.find(file => file.role === 'model-manifest');
  const bytes = await readFile(new URL('../../shared' + descriptor.url, import.meta.url));
  assert.equal(digest(bytes), selected.identity);
  const manifest = JSON.parse(bytes);
  const browserPlan = createWorkPartitionPlan(browser, manifest, selected, 0);
  const nativePlan = createWorkPartitionPlan(native, manifest, selected, 1);
  assert.deepEqual(nativePlan, browserPlan);
  assert.deepEqual(nativePlan.splitLayers, [1]);
  assert.equal(nativePlan.activationPrecision, 'f32');
  assert.equal(native.hashLayerPartitionPlan(nativePlan), pinned);
  assert.throws(() => createWorkPartitionPlan(native, manifest, { ...selected, partitionPlanId: 'sha256:' + '0'.repeat(64) }), /pinned Doppler plan digest/);
  assert.throws(() => createWorkPartitionPlan({}, manifest, selected), /installed Doppler/);
  assert.throws(() => createWorkPartitionPlan(native, manifest, { ...selected, capsule: {} }), /unsigned model/);
  assert.throws(() => createWorkPartitionPlan(native, manifest, { ...selected, partitionRequest: {
    ...selected.partitionRequest, adapterIdentities: ['sha256:' + '1'.repeat(64)]
  } }), /pinned Doppler plan digest/);

  const directory = await mkdtemp(join(tmpdir(), 'compact-plan-'));
  try {
    const path = join(directory, 'model.json');
    const manifestPath = join(directory, 'manifest.json');
    const options = { modelId: selected.id, modelDirectory: directory, models: [selected] };
    await writeFile(path, JSON.stringify({ schema: 'reploid.native-model/v1', model: selected.id }));
    await writeFile(manifestPath, bytes);
    assert.equal((await readNativeModelConfiguration(path, options)).partitionPlanId, pinned);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, tokenizer: { wrong: true } }));
    await assert.rejects(readNativeModelConfiguration(path, options), /actual manifest/);
    await writeFile(manifestPath, bytes);
    await writeFile(path, JSON.stringify({ schema: 'reploid.native-model/v1', model: selected.id, partition: selected.partitionRequest }));
    await assert.rejects(readNativeModelConfiguration(path, options), /override a pinned compact/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('selects the pinned pooled 27B plan by name: two 32-layer stages of 12 GiB, the default plan untouched', async () => {
  const base = catalog.find(model => model.partitionPlanId === pinned);
  const pooled = 'sha256:f9e955b8dee8ed364bf96e7ff8fc6a33d0a817f4c8efd5d535ff0d74d2055106';
  const models = selectPartitionPlan(catalog, base.id, 'pooled'), selected = models.find(model => model.id === base.id);
  assert.equal(models.length, catalog.length);
  assert.equal(catalog.find(model => model.id === base.id).partitionPlanId, pinned);
  assert.equal(selected.partitionPlanId, pooled);
  assert.equal(selected.partitionPlans, undefined);
  assert.deepEqual(selected.partitionRuntime.maxGpuBufferBytes, [12 * 2 ** 30, 12 * 2 ** 30]);
  assert.deepEqual(selected.partitionRuntime.runtimeConfig, base.partitionRuntime.runtimeConfig);
  const bytes = await readFile(new URL('../../shared' + base.source.files.find(file => file.role === 'model-manifest').url, import.meta.url));
  const manifest = JSON.parse(bytes);
  const browserPlan = createWorkPartitionPlan(browser, manifest, selected, 0), nativePlan = createWorkPartitionPlan(native, manifest, selected, 1);
  assert.deepEqual(nativePlan, browserPlan);
  assert.deepEqual(nativePlan.splitLayers, [32]);
  assert.deepEqual(nativePlan.partitions.map(stage => stage.layerRange), [[0, 31], [32, 63]]);
  assert.equal(native.hashLayerPartitionPlan(nativePlan), pooled);
  // The whole model does not fit one 12 GiB stage budget.
  const index = JSON.parse(await readFile(new URL('../../shared' + base.source.files.find(file => file.role === 'model-piece-index').url, import.meta.url)));
  const total = index.files.reduce((sum, file) => sum + (file.size ?? file.bytes ?? 0), 0);
  assert.ok(total > 12 * 2 ** 30);
  assert.throws(() => selectPartitionPlan(catalog, base.id, 'missing'), /No pinned partition plan "missing"/);
  assert.throws(() => selectPartitionPlan(catalog, base.id, 'constructor'), /No pinned partition plan/);
  assert.throws(() => selectPartitionPlan(catalog, 'inkling-2-mini-text-bf16-af32', 'pooled'), /No pinned partition plan/);
  const wrong = catalog.map(model => model.id === base.id ? { ...model, partitionPlans: { pooled: { ...model.partitionPlans.pooled, maxGpuBufferBytes: [1] } } } : model);
  assert.throws(() => selectPartitionPlan(wrong, base.id, 'pooled'), /one GPU budget per stage/);
  const repinned = catalog.map(model => model.id === base.id ? { ...model, partitionPlans: { pooled: { ...model.partitionPlans.pooled, partitionPlanId: pinned } } } : model);
  assert.throws(() => createWorkPartitionPlan(native, manifest, selectPartitionPlan(repinned, base.id, 'pooled').find(model => model.id === base.id)), /pinned Doppler plan digest/);
});
