import { afterEach, describe, expect, it, vi } from 'vitest';
import { acquisitionProgress, assessLocalMemoryFit, createModelAcquisition, retainedModelSource } from '../../shared/host/model-acquisition.js';

const model = { id: 'fixture', identity: 'sha256:' + 'a'.repeat(64), source: { baseUrl: 'https://models.invalid/fixture' } };
const source = () => ({ manifest: { modelId: model.id }, manifestHash: 'a'.repeat(64), storageContext: { close: vi.fn(async () => {}) } });
const supported = () => ({ gpu: true, storage: true, locks: { request: async (_name, _options, run) => run({}) } });
const owners = [];
function setup(ensure, extra = {}) {
  const acquire = vi.fn(ensure ?? (async () => source()));
  const owner = createModelAcquisition({ capabilities: supported, load: async () => ({ ensureModelCachedSource: acquire }), ...extra });
  owners.push(owner); return { owner, acquire };
}
afterEach(async () => { await Promise.all(owners.splice(0).map(owner => owner.close())); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Local acquisition using the existing Doppler cache API', () => {
  it('checks the adapter once per session without loading Doppler, requesting a device, or getting models', async () => {
    let finish;
    const checkGpu = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const requestDevice = vi.fn(), load = vi.fn(), onChange = vi.fn();
    const { owner } = setup(undefined, { capabilities: () => ({ gpu: true, checkGpu }), load, onChange });
    expect(owner.graphics.snapshot()).toBeNull();
    expect(checkGpu).not.toHaveBeenCalled();
    const first = owner.graphics.check();
    expect(owner.graphics.snapshot().status).toBe('checking');
    expect(owner.graphics.check()).toBe(first);
    await Promise.resolve();
    finish({ requestDevice });
    expect(await first).toMatchObject({ status: 'available', message: expect.stringMatching(/needs enough memory/) });
    expect(await owner.graphics.check()).toEqual(owner.graphics.snapshot());
    expect(checkGpu).toHaveBeenCalledOnce();
    expect(requestDevice).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(owner.getState().phase).toBe('idle');
  });
  it.each([
    ['missing WebGPU', false, async () => { throw Error('unexpected probe'); }, 'unavailable'],
    ['no adapter', true, async () => null, 'unavailable'],
    ['adapter access failed', true, async () => { throw Error('private adapter name'); }, 'unknown'],
  ])('explains %s and preserves network access', async (_reason, gpu, probe, status) => {
    const checkGpu = vi.fn(probe), { owner, acquire } = setup(undefined, { capabilities: () => ({ gpu, checkGpu }) });
    const result = await owner.graphics.check();
    expect(result).toMatchObject({ status, message: expect.stringContaining('ask the network') });
    expect(result.message).not.toContain('private adapter name');
    expect(checkGpu).toHaveBeenCalledTimes(gpu ? 1 : 0);
    expect(acquire).not.toHaveBeenCalled();
  });
  it('requires consent and binds the exact catalog identity without a second downloader', async () => {
    const stored = source(), { owner, acquire } = setup(async () => stored);
    await expect(owner.start(model, false, 100)).rejects.toThrow('Approve'); expect(acquire).not.toHaveBeenCalled();
    expect(await owner.start(model, true, 100)).toEqual({ id: model.id, identity: model.identity });
    expect(acquire).toHaveBeenCalledWith(model.id, model.source.baseUrl, expect.any(Function),
      expect.objectContaining({
        expectedManifestHash: model.identity,
        signal: expect.any(AbortSignal),
        allowAdvisoryQuotaBypass: true,
        maxAuthorizedBytes: 100,
        requestPersistence: true,
      }));
    expect(stored.storageContext.close).toHaveBeenCalledOnce(); expect(owner.getState().phase).toBe('complete');
  });
  it('keeps repeated clicks single flight and rejects another model while downloading', async () => {
    let release;
    const { owner, acquire } = setup(() => new Promise(resolve => { release = resolve; }));
    const first = owner.start(model, true, 100), second = owner.start(model, true, 100);
    expect(second).toBe(first);
    await expect(owner.start({ ...model, identity: 'sha256:' + 'b'.repeat(64) }, true, 100)).rejects.toThrow('Another model');
    await expect(owner.start(model, true, 50)).rejects.toThrow('Another model');
    await expect(owner.start({ ...model, id: 'other' }, true, 100)).rejects.toThrow('Another model');
    await vi.waitFor(() => expect(acquire).toHaveBeenCalledOnce()); release(source()); await first;
  });
  it('cancels through Doppler, ignores late progress, and explicitly retries through its resume API', async () => {
    let report;
    const { owner, acquire } = setup((_id, _url, progress, { signal }) => new Promise((_resolve, reject) => {
      report = progress; signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const first = owner.start(model, true, 100); const rejected = expect(first).rejects.toThrow('cancelled');
    await vi.waitFor(() => expect(report).toBeTypeOf('function'));
    report({ stage: 'downloading', downloadedBytes: 10, totalBytes: 100 }); owner.cancel(); await rejected;
    const terminal = owner.getState(); report({ stage: 'downloading', downloadedBytes: 99, totalBytes: 100 });
    expect(owner.getState()).toEqual(terminal); expect(terminal.phase).toBe('cancelled');
    acquire.mockResolvedValueOnce(source()); await owner.start(model, true, 100); expect(acquire).toHaveBeenCalledTimes(2);
  });
  it('bounds a stalled acquisition and permits explicit retry after it settles', async () => {
    vi.useFakeTimers();
    const { owner } = setup((_id, _url, _progress, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }), { idleMs: 100, deadlineMs: 1000 });
    const result = owner.start(model, true, 100); const failure = expect(result).rejects.toThrow('stopped making progress');
    await vi.advanceTimersByTimeAsync(101); await failure;
    expect(owner.getState().phase).toBe('failed'); expect(owner.getState().error).toContain('Retry');
  });
  it.each([
    [{ gpu: false, storage: true, locks: supported().locks }, 'WebGPU'],
    [{ gpu: true, storage: false, locks: supported().locks }, 'storage'],
    [{ gpu: true, storage: true }, 'Web Locks']
  ])('reports unsupported capabilities before downloading', async (capabilities, message) => {
    const { owner, acquire } = setup(undefined, { capabilities: () => capabilities });
    await expect(owner.start(model, true, 100)).rejects.toThrow(message); expect(acquire).not.toHaveBeenCalled();
    expect(owner.getState().phase).toBe('failed');
  });
  it('does not overlap another tab or exceed the host storage limit', async () => {
    const { owner, acquire } = setup(undefined, { capabilities: () => ({ gpu: true, storage: true,
      locks: { request: async (_name, _options, run) => run(null) } }) });
    await expect(owner.start(model, true, 100)).rejects.toThrow('Another tab');
    await expect(owner.start(model, true, 37 * 1024 ** 3)).rejects.toThrow('storage limit');
    await expect(owner.start(model, true, 4 * 1024 ** 3)).rejects.toThrow('Another tab');
    expect(acquire).not.toHaveBeenCalled();
  });
  it('lets only a download the person approved pass the automatic limit', async () => {
    const automatic = setup(), approved = setup(), size = 4 * 1024 ** 3;
    await expect(automatic.owner.startAutomatic(model, { getSize: async () => size, reserve() {} })).rejects.toThrow('storage limit');
    expect(automatic.acquire).not.toHaveBeenCalled();
    await approved.owner.start(model, true, size);
    expect(approved.acquire).toHaveBeenCalledOnce();
  });
  it.each(['QuotaExceededError: disk full', 'HTTP 503', 'network offline'])('retains %s as a recoverable failure', async message => {
    const { owner } = setup(async () => { throw Error(message); });
    await expect(owner.start(model, true, 100)).rejects.toThrow(message);
    expect(owner.getState()).toMatchObject({ phase: 'failed', error: message });
  });
  it('rejects wrong downloaded and restored identities and closes their storage handles', async () => {
    const wrong = source(); wrong.manifestHash = 'b'.repeat(64);
    const { owner } = setup(async () => wrong);
    await expect(owner.start(model, true, 100)).rejects.toThrow('identity mismatch');
    expect(await retainedModelSource(model, async () => ({ loadPersistentModelSource: async () => wrong }))).toBeNull();
    expect(wrong.storageContext.close).toHaveBeenCalledTimes(2);
  });
  it('never presents phase percentages as measured download progress', () => {
    expect(acquisitionProgress({ stage: 'downloading', percent: 42, downloadedBytes: 12 }).message).not.toContain('%');
    expect(acquisitionProgress({ stage: 'downloading', downloadedBytes: 256, totalBytes: 1024 }).message).toBe('Downloading 256 B of 1 KiB (25%).');
    expect(acquisitionProgress({ stage: 'download-complete', percent: 100 }).message).not.toContain('100%');
  });
});

it('refuses acquisition when WebGPU exists but no adapter is available', async () => {
  const { owner, acquire } = setup(undefined, { capabilities: () => ({ ...supported(), checkGpu: async () => null }) });
  await expect(owner.start(model, true, 100)).rejects.toThrow('No WebGPU adapter');
  expect(acquire).not.toHaveBeenCalled();
});
it('restores a verified source through Doppler without making a new acquisition', async () => {
  const stored = source(), loadPersistentModelSource = vi.fn(async () => stored), ensureModelCachedSource = vi.fn();
  expect(await retainedModelSource(model, async () => ({ loadPersistentModelSource, ensureModelCachedSource }))).toBe(stored);
  expect(ensureModelCachedSource).not.toHaveBeenCalled(); await stored.storageContext.close();
});

it.each(['adapter', 'import'])('bounds a stalled %s setup before any model download starts', async stage => {
  vi.useFakeTimers();
  const ports = stage === 'adapter' ? { capabilities: () => ({ ...supported(), checkGpu: () => new Promise(() => {}) }) }
    : { load: () => new Promise(() => {}) };
  const { owner, acquire } = setup(undefined, { ...ports, idleMs: 100, deadlineMs: 1000 });
  const pending = owner.start(model, true, 100), rejected = expect(pending).rejects.toThrow('stopped making progress');
  await vi.advanceTimersByTimeAsync(101); await rejected;
  expect(owner.getState().phase).toBe('failed'); expect(acquire).not.toHaveBeenCalled();
});

it('adapts catalog directory URLs to Doppler’s base URL contract so tokenizer delivery does not use a double slash', async () => {
  const { owner } = setup(async (_id, base) => {
    // The pinned Doppler downloader appends /tokenizer.json after the shards.
    expect(new URL(base + '/tokenizer.json').pathname).toBe('/fixture/tokenizer.json');
    return source();
  });
  await owner.start({ ...model, source: { baseUrl: model.source.baseUrl + '/' } }, true, 100);
  expect(owner.getState().phase).toBe('complete');
});

it('bypasses low advisory storage.estimate() for authorized automatic downloads and requests persistence', async () => {
  const persist = vi.fn(async () => true);
  vi.stubGlobal('navigator', {
    storage: {
      estimate: vi.fn(async () => ({ quota: 128, usage: 100 })),
      persist,
    },
  });
  const reserve = vi.fn();
  const { owner, acquire } = setup();
  await expect(owner.startAutomatic(model, {
    getSize: async () => 512,
    reserve,
  })).resolves.toEqual({ id: model.id, identity: model.identity });
  expect(persist).toHaveBeenCalledOnce();
  expect(reserve).toHaveBeenCalledWith(512);
  expect(acquire).toHaveBeenCalledWith(model.id, model.source.baseUrl, expect.any(Function),
    expect.objectContaining({
      expectedManifestHash: model.identity,
      allowAdvisoryQuotaBypass: true,
      maxAuthorizedBytes: 512,
      requestPersistence: true,
    }));
});

it('routes local memory fit from WebGPU/device memory budget rather than advisory quota', () => {
  expect(assessLocalMemoryFit({
    modelSizeBytes: 2 * 1024 ** 3,
    deviceMemoryGiB: 2,
  })).toMatchObject({ fits: false, reason: 'exceeds-memory-budget', advisory: false });
  expect(assessLocalMemoryFit({
    modelSizeBytes: 512 * 1024 ** 2,
    maxBufferSize: 1024 ** 3,
    deviceMemoryGiB: 8,
  })).toMatchObject({ fits: true, reason: 'within-memory-budget', advisory: false });
});
