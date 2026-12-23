// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { LOCAL_DOPPLER_MODELS, findCatalogModel, sameCatalogModel } from '../../shared/config/doppler-local-models.js';
import { generateOnPeer } from '../../shared/providers/peer-inference.js';

describe('catalog model identity', () => {
  const pinned = LOCAL_DOPPLER_MODELS[0];
  it('finds the exact pinned artifact by id and identity', () => {
    expect(findCatalogModel({ id: pinned.id, identity: pinned.identity })).toBe(pinned);
  });
  it('does not treat a reissue under the same id, or a missing identity, as the pinned artifact', () => {
    const reissue = { id: pinned.id, identity: 'sha256:' + 'f'.repeat(64) };
    expect(sameCatalogModel(pinned, reissue)).toBe(false);
    expect(findCatalogModel(reissue)).toBeNull();
    expect(findCatalogModel({ id: pinned.id })).toBeNull();
    expect(findCatalogModel(null)).toBeNull();
  });

  it('requires exact identity on dispatch/response when a specific artifact is picked, while allowing ID-only candidate dispatch without one', async () => {
    const signal = new AbortController().signal;
    const baseResult = { model: pinned.id, modelIdentity: pinned.identity, provider: 'doppler', adapterIdentities: [], content: 'ok' };
    const unpinnedSwarm = { generate: vi.fn(async () => baseResult) };
    await expect(generateOnPeer({
      swarm: unpinnedSwarm, model: { id: pinned.id, adapters: [] },
      privacy: null, messages: [{ role: 'user', content: 'hi' }], signal, record: vi.fn()
    })).resolves.toMatchObject({ content: 'ok', model: pinned.id });
    expect(unpinnedSwarm.generate.mock.calls[0][1].modelIdentity).toBeUndefined();

    const mismatchSwarm = {
      generate: vi.fn(async () => ({ ...baseResult, modelIdentity: 'sha256:' + 'e'.repeat(64) }))
    };
    await expect(generateOnPeer({
      swarm: mismatchSwarm, model: { id: pinned.id, identity: pinned.identity, adapters: [] },
      privacy: null, messages: [{ role: 'user', content: 'hi' }], signal, record: vi.fn()
    })).rejects.toThrow('incompatible model identity');
    expect(mismatchSwarm.generate.mock.calls[0][1].modelIdentity).toBe(pinned.identity);
  });
});

// An unsplit prompt holds its temporary GPU memory until it ends. Inkling on 2026-12-23: 207 tokens passed 3.3 GB
// and hit the owner's limit; 1,669 tokens in 64-token parts held about 0.1 GB.
it('splits prompts for every model that needs a large GPU budget', () => {
  const large = LOCAL_DOPPLER_MODELS
    .map(model => ({ id: model.id, ...model.loadOptions?.runtimeConfig }))
    .filter(model => model.shared?.bufferPool?.budget?.maxTotalBytes >= 24 * 2 ** 30);
  expect(large.length).toBeGreaterThan(3);
  expect(large.filter(model => !(model.inference?.session?.prefillTokenChunkSize > 0)).map(model => model.id)).toEqual([]);
});
