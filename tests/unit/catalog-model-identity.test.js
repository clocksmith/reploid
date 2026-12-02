// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { LOCAL_DOPPLER_MODELS, findCatalogModel, sameCatalogModel } from '../../shared/config/doppler-local-models.js';
import { generateOnPeer } from '../../apps/poolday/providers/peer-inference.js';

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
