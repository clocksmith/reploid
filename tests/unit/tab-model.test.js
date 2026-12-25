import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import policy from '../../shared/config/chat-files.json' with { type: 'json' };
import { LOCAL_DOPPLER_MODELS } from '../../shared/config/doppler-local-models.js';
import { createLocalGraphicsCheck, graphicsAccepts, refusalNotice } from '../../shared/host/local-graphics.js';
import { automaticSharingModel } from '../../shared/host/model-selection.js';
import { modelForTab } from '../../shared/host/tab-model.js';

const inkling = LOCAL_DOPPLER_MODELS.find(model => model.id === 'inkling-2-mini-text-bf16-af32');

it('replaces only the runtime settings the catalog states for a tab', () => {
  const { id, identity, loadOptions } = inkling, before = structuredClone(loadOptions), tab = modelForTab({ id, identity, loadOptions });
  expect(loadOptions).toEqual(before);
  expect(tab.loadOptions.runtimeConfig.loading.expertCache.inkling2Pool).toMatchObject({ enabled: true });
  expect(tab.loadOptions.runtimeConfig.inference.session).toEqual({ ...before.runtimeConfig.inference.session, prefillTokenChunkSize: 512 });
  expect(tab.loadOptions.runtimeConfig.shared.bufferPool.budget.maxTotalBytes).toBeLessThan(12 * 2 ** 30);
  const other = LOCAL_DOPPLER_MODELS.find(model => !model.tab);
  expect(modelForTab(other)).toBe(other);
  expect(modelForTab({ id, identity: 'sha256:' + '0'.repeat(64) })).toEqual({ id, identity: 'sha256:' + '0'.repeat(64) });
});

it('keeps every large tab model inside one memory limit, below the download limit, and checked by its own hashes', () => {
  const large = LOCAL_DOPPLER_MODELS.filter(model => model.tab);
  expect(large.map(model => model.name)).toEqual(['Inkling 2 Mini', 'Qwen 4 35B A3B']);
  for (const model of large) {
    const { shared, loading } = modelForTab(model).loadOptions.runtimeConfig, limit = shared.bufferPool.budget.maxTotalBytes;
    expect(limit, model.id).toBeLessThanOrEqual(12 * 2 ** 30);
    const store = loading.expertCache.inkling2Pool ?? loading.expertCache.qwen35Routed;
    expect(store.enabled && store.cacheBytes < limit, model.id).toBe(true);
    expect(policy.retainedModelVerification.identities, model.id).toContain(model.identity);
    const manifest = JSON.parse(readFileSync(`shared/config/model-manifests/${model.identity.slice(7)}.json`));
    expect(manifest.totalSize, model.id).toBeLessThan(policy.maxApprovedModelBytes);
  }
});

it('refuses a large tab model on a computer with too little memory, or whose browser does not say', async () => {
  const check = memoryGiB => createLocalGraphicsCheck(() => ({ gpu: {}, memoryGiB, checkGpu: async () => ({ limits: {} }) }), vi.fn()).check();
  expect(graphicsAccepts(inkling, null)).toBe(null);
  expect(graphicsAccepts(inkling, await check(16))).toBe(true);
  for (const memoryGiB of [8, undefined]) {
    const graphics = await check(memoryGiB);
    expect(graphicsAccepts(inkling, graphics)).toBe(false);
    expect(refusalNotice(inkling, graphics)).toBe('Inkling 2 Mini needs a computer with 16 GB of memory or more. Choose another model or computer.');
  }
});

it('does not offer a large tab model for automatic file sharing', () => {
  const small = LOCAL_DOPPLER_MODELS.find(model => !model.tab);
  expect(automaticSharingModel(LOCAL_DOPPLER_MODELS, [inkling])).toBe(null);
  expect(automaticSharingModel(LOCAL_DOPPLER_MODELS, [inkling, small])).toBe(small);
});
