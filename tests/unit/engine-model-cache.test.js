// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { pathToFileURL } from 'node:url';
import { createModelAcquisition, loadModelCache, retainedModelSource } from '../../shared/host/model-acquisition.js';
import { defineEngine } from '../../packages/reploid/src/engine/index.js';
import { DOPPLER_STORAGE_TOOLING_URL } from '../../shared/config/doppler-local-models.js';
import { resolveServedFile } from '../../server/browser-roots.js';

const hash = 'a'.repeat(64);
const model = { id: 'fixture', identity: 'sha256:' + hash, source: { baseUrl: 'https://models.invalid/fixture' } };
const capabilities = () => ({ gpu: true, storage: true, locks: { request: async (_name, _options, run) => run({}) } });
const served = () => pathToFileURL(resolveServedFile(DOPPLER_STORAGE_TOOLING_URL)).href;
const useStorageModule = source => vi.stubGlobal('REPLOID_DOPPLER_STORAGE_MODULE_URL', 'data:text/javascript,' + source);
const missing = detail => ({ code: 'ENGINE_CAPABILITY_MISSING', message: expect.stringContaining(detail) });
const owners = [];
const acquisition = options => { const owner = createModelAcquisition({ capabilities, ...options }); owners.push(owner); return owner; };
afterEach(async () => { await Promise.all(owners.splice(0).map(owner => owner.close())); vi.unstubAllGlobals(); });

it('downloads and reopens through the storage entry Doppler publishes, or the one the page names', async () => {
  const opened = [];
  vi.stubGlobal('__modelCacheTest', { open: (...values) => { opened.push(values); return { manifest: { modelId: 'fixture' }, manifestHash: 'a'.repeat(64) }; } });
  useStorageModule('export const ensureModelCachedSource = async id => globalThis.__modelCacheTest.open("download", id);'
    + 'export const loadPersistentModelSource = async id => globalThis.__modelCacheTest.open("reopen", id);');
  await acquisition().start(model, true, 100);
  expect(await retainedModelSource(model)).toMatchObject({ manifestHash: hash });
  expect(opened).toEqual([['download', 'fixture'], ['reopen', 'fixture']]);
});

it('refuses an engine without the capability before any transfer', async () => {
  const fetch = vi.fn(), reserve = vi.fn(), bare = defineEngine({ name: 'bare', capabilities: {} });
  vi.stubGlobal('fetch', fetch);
  const load = needs => bare.load('modelCache', needs), owner = acquisition({ load });
  await expect(owner.startAutomatic(model, { getSize: async () => 100, reserve })).rejects.toMatchObject(missing('modelCache'));
  await expect(retainedModelSource(model, load)).rejects.toMatchObject(missing('modelCache'));
  expect(owner.getState().phase).toBe('failed');
  expect(reserve).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
});

it('names the one operation a Doppler build lacks, and still runs the other', async () => {
  const fetch = vi.fn(), reserve = vi.fn();
  vi.stubGlobal('fetch', fetch);
  useStorageModule('export const loadPersistentModelSource = async () => null;');
  const owner = acquisition();
  await expect(owner.startAutomatic(model, { getSize: async () => 100, reserve })).rejects.toMatchObject(missing('modelCache.ensureModelCachedSource'));
  expect(owner.getState().phase).toBe('failed');
  expect(reserve).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  expect(await retainedModelSource(model)).toBeNull();

  useStorageModule('export const ensureModelCachedSource = async () => null;');
  await expect(retainedModelSource(model)).rejects.toMatchObject(missing('modelCache.loadPersistentModelSource'));
  expect(fetch).not.toHaveBeenCalled();
});

it('stops one waiting download without stopping the one before or after it', async () => {
  vi.stubGlobal('REPLOID_DOPPLER_STORAGE_MODULE_URL', served());
  // Doppler runs cache operations one at a time. The first is held where it asks the browser for storage.
  let release; const held = new Promise(resolve => { release = resolve; }), asked = vi.fn();
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => { asked(); await held; throw new DOMException('Not found', 'NotFoundError'); } } });
  vi.stubGlobal('fetch', vi.fn(async () => { throw Error('offline'); }));
  const cache = await loadModelCache(['ensureModelCachedSource', 'loadPersistentModelSource']);
  const stop = new AbortController(), settled = [];
  const track = (name, promise) => promise.then(value => { settled.push(name); return { value }; }, error => { settled.push(name); return { error }; });
  const first = track('first', cache.loadPersistentModelSource('first'));
  const second = track('second', cache.ensureModelCachedSource(model.id, model.source.baseUrl, null, { signal: stop.signal, expectedManifestHash: model.identity }));
  const third = track('third', cache.loadPersistentModelSource('third'));
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  stop.abort();
  release();
  expect((await second).error?.name).toBe('AbortError');
  const others = [await first, await third];
  expect(others.map(row => row.error?.name)).not.toContain('AbortError');
  expect(settled).toEqual(['first', 'second', 'third']);
  expect(fetch).not.toHaveBeenCalled();
});
