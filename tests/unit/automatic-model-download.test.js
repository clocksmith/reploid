// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChatSession } from '../../apps/poolday/host/chat-session.js';
import { WEB_SETTINGS } from '../../apps/poolday/config/web-settings.js';
import { isDownloadableBaseModel } from '../../apps/poolday/ui/components/model-select.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { openConversation } from '../fixtures/conversation-view.js';
import { createScopedReploidStorage } from '../../shared/instance.js';
import { createLocalGraphicsCheck } from '../../shared/host/local-graphics.js';

const ports = vi.hoisted(() => ({ acquire: vi.fn(), lock: vi.fn(), checkGpu: vi.fn() }));
vi.mock('../../shared/host/model-acquisition.js', async original => {
  const actual = await original();
  return { ...actual, createModelAcquisition: options => actual.createModelAcquisition({ ...options,
    capabilities: () => ({ gpu: true, storage: true, locks: { request: ports.lock }, checkGpu: ports.checkGpu }),
    load: async () => ({ ensureModelCachedSource: ports.acquire }) }) };
});
const id = 'qwen-3-5-0-8b-q4k-ef16-af32-vf16';
const auto = WEB_SETTINGS.automaticDownloads.storageKey;
const sessions = [];
let model, state, storage;

async function installManifest(shardSize = 128, modelId = id) {
  const bytes = new TextEncoder().encode(JSON.stringify({ modelId, shards: [{ size: shardSize }] }));
  const hash = Buffer.from(await webcrypto.subtle.digest('SHA-256', bytes)).toString('hex');
  model = { id: modelId, name: 'Test model', identity: 'sha256:' + hash, contextLength: 4096,
    source: { baseUrl: 'https://models.invalid/weights/', files: [{ role: 'model-manifest', path: 'manifest.json', sizeBytes: bytes.length }] } };
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes.buffer })));
  ports.acquire.mockResolvedValue({ manifest: { modelId }, manifestHash: hash });
}
function open(options = {}) {
  const session = createChatSession({ storage, service: createChatTestService(), models: [model], swarm: { getState: () => state }, ...options });
  sessions.push(session);
  session.refreshNetwork();
  return session;
}
async function settle(session) {
  session.setCachedModels([]);
  await vi.advanceTimersByTimeAsync(8001);
}
beforeEach(async () => {
  vi.useFakeTimers();
  const data = new Map();
  storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  state = { introductionState: 'connected', discoveryScope: 'public' };
  ports.lock.mockImplementation(async (_key, _options, callback) => callback({}));
  ports.checkGpu.mockResolvedValue({ limits: {} });
  await installManifest();
});
afterEach(async () => {
  await Promise.all(sessions.splice(0).map(session => session.close()));
  vi.unstubAllGlobals(); vi.useRealTimers(); vi.resetAllMocks();
});

it('defaults to one eligible automatic download on a fresh browser profile', async () => {
  const session = open();
  expect(session.getState().automaticDownloads).toBe(true);
  await settle(session);
  await vi.waitFor(() => expect(ports.acquire).toHaveBeenCalledOnce());
});
it('when opted in, waits for connected discovery and cache inventory then verifies and stores one model without a prompt', async () => {
  storage.setItem(auto, 'on');
  const session = open();
  await vi.advanceTimersByTimeAsync(8001);
  expect(fetch).not.toHaveBeenCalled();
  session.setCachedModels([]);
  await vi.waitFor(() => expect(session.getState().models[0].localCached).toBe(true));
  expect(ports.acquire).toHaveBeenCalledOnce();
  expect(ports.acquire.mock.calls[0][3].expectedManifestHash).toBe(model.identity);
  // A second tab with a stale empty inventory, or this tab after eviction, cannot spend the reservation again.
  session.setCachedModels([]);
  await settle(open());
  expect(fetch).toHaveBeenCalledOnce();
  expect(ports.acquire).toHaveBeenCalledOnce();
});
it('announces a completed download after retaining the metadata used by cached file sharing', async () => {
  let finishRetention;
  const retaining = new Promise(resolve => { finishRetention = resolve; });
  const retainModelMetadata = vi.fn(() => retaining);
  const dispatch = vi.fn();
  vi.stubGlobal('dispatchEvent', dispatch);
  const session = open({ swarm: { getState: () => state, retainModelMetadata } });

  try {
    await settle(session);
    await vi.waitFor(() => expect(retainModelMetadata).toHaveBeenCalledWith(expect.objectContaining({ id })));
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    finishRetention(true);
  }
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'reploid:model-cache-changed' })));
});
it('preserves a returning opt-out, and enabling it starts a pending eligible preparation', async () => {
  storage.setItem(auto, 'off');
  const session = open();
  await settle(session);
  expect(session.getState().automaticDownloads).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  session.setAutomaticDownloads(true);
  await vi.waitFor(() => expect(ports.acquire).toHaveBeenCalledOnce());
});
function offerPublicModel() {
  state.consumer = { peers: [{ peerId: 'worker', model: id, modelIdentity: model.identity, readiness: 'ready',
    hasInference: true, availableSlots: 1, identityProtocol: 1, admissionProtocol: 2 }] };
  state.connections = [{ id: 'worker', phase: 'connected', channelState: 'open' }];
}
it.each(['cached', 'ready peer', 'paused', 'pending', 'private room', 'deployed without local weights', 'pinned network route', 'wrong build'])(
  'avoids manifest and weight transfers when %s', async reason => {
    if (reason === 'ready peer') offerPublicModel();
    if (reason === 'paused') state.paused = true;
    if (reason === 'pending') state.introductionState = 'connecting';
    if (reason === 'private room') state.discoveryScope = 'private';
    if (reason === 'pinned network route' || reason === 'wrong build') storage.setItem(WEB_SETTINGS.answerChoice.storageKey,
      JSON.stringify({ selectionId: id, identity: reason === 'wrong build' ? 'sha256:' + '0'.repeat(64) : model.identity,
        route: reason === 'wrong build' ? 'device' : 'contributors', picked: true }));
    const session = open({ zeroRequesterWeights: reason === 'deployed without local weights' });
    if (reason === 'ready peer') expect(session.getState().models[0].reachableProviderIds).toEqual(['worker']);
    session.setCachedModels(reason === 'cached' ? [model] : []);
    await vi.advanceTimersByTimeAsync(8100);
    expect(fetch).not.toHaveBeenCalled();
    expect(ports.acquire).not.toHaveBeenCalled();
  });
it('refuses an oversized pinned manifest before starting Doppler', async () => {
  storage.setItem(auto, 'on');
  await installManifest(WEB_SETTINGS.automaticDownloads.maximum);
  const session = open(); await settle(session);
  await vi.waitFor(() => expect(session.getState().acquisition.error).toContain('storage limit'));
  expect(ports.acquire).not.toHaveBeenCalled();
});
it.each(['same tab', 'other tab', 'paused network', 'ready peer', 'storage write failure'])('stops an active automatic transfer (%s)', async reason => {
  storage.setItem(auto, 'on');
  let transferSignal;
  ports.acquire.mockImplementation((_id, _url, _progress, { signal }) => new Promise((_resolve, reject) => {
    transferSignal = signal;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const session = open(); await settle(session); await vi.waitFor(() => expect(transferSignal).toBeDefined());
  if (reason === 'other tab') {
    storage.setItem(auto, 'off');
    window.dispatchEvent(new StorageEvent('storage', { key: auto }));
  } else if (reason === 'paused network') {
    state.paused = true;
    session.refreshNetwork();
  } else if (reason === 'ready peer') {
    offerPublicModel(); session.refreshNetwork();
  } else if (reason === 'storage write failure') {
    vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw Error('Quota exceeded'); });
    expect(() => session.setAutomaticDownloads(false)).toThrow('Quota exceeded');
    expect(session.getState().automaticDownloads).toBe(false);
  } else session.setAutomaticDownloads(false);
  expect(transferSignal.aborted).toBe(true);
  await vi.waitFor(() => expect(session.getState().acquisition.phase).toBe('cancelled'));
  session.setAutomaticDownloads(true); await settle(open());
  expect(ports.acquire).toHaveBeenCalledOnce();
});
it.each([
  ['both limits', { maxStorageBufferBindingSize: 200, maxBufferSize: 150 }, 150],
  ['the binding limit alone', { maxStorageBufferBindingSize: 200 }, 200],
  ['a buffer limit alone, which says nothing about the binding', { maxBufferSize: 150 }, null],
  ['no limits', undefined, null],
])('reads the largest table this GPU binds from %s', async (_name, limits, expected) => {
  const graphics = createLocalGraphicsCheck(() => ({ gpu: true, checkGpu: async () => ({ limits }) }), () => {});
  expect((await graphics.check()).maxBindingBytes).toBe(expected);
});

describe('the page’s own sharing connection', () => {
  const row = peerId => ({ peerId, model: id, modelIdentity: model.identity, readiness: 'ready', hasInference: true, availableSlots: 1,
    identityProtocol: 1, admissionProtocol: 2 });
  const connected = (peer, own) => { state = { introductionState: 'connected', discoveryScope: 'public', consumer: { peerId: 'page', peers: [peer] },
    connections: [{ id: peer.peerId, phase: 'connected', channelState: 'open' }], ...own }; };
  const seen = session => { const [{ networkAvailability, reachableProviderIds }] = session.getState().models; return [networkAvailability, reachableProviderIds]; };

  it.each([
    ['its transport connection', () => connected(row('sharing-link'), { localConnectionIds: ['page-link', 'sharing-link'] })],
    ['its participant', () => connected(row('sharing'), { supplier: { peerId: 'sharing', peers: [] } })],
    ['a verified identity of its own', () => connected({ ...row('other-link'), identityVerified: true, participantId: 'sharing' }, { supplier: { peerId: 'sharing', peers: [] } })],
  ])('is no computer that could answer or read a prompt (%s)', (_name, arrange) => {
    arrange();
    expect(seen(open())).toEqual(['unavailable', []]);
  });

  it('leaves another computer that serves the same model as it was, also one that only claims this page’s identity', () => {
    connected(row('other'), { localConnectionIds: ['page-link', 'sharing-link'], supplier: { peerId: 'sharing', peers: [] } });
    expect(seen(open())).toEqual(['ready', ['other']]);
    connected({ ...row('claims'), participantId: 'sharing' }, { supplier: { peerId: 'sharing', peers: [] } });
    expect(seen(open())).toEqual(['ready', ['claims']]);
  });
});

describe('a preferred model with a table some GPUs cannot bind', () => {
  // The catalog's own pair: the text model first, today's 0.8B for the GPUs that refuse it.
  const preferred = 'qwen-3-5-0-8b-text-q4k-af32', needed = 143032320, MiB = 1048576;
  const gpu = (binding, buffer = 4096 * MiB) => ({ limits: { maxStorageBufferBindingSize: binding, maxBufferSize: buffer } });
  // Both models are pinned; the fixture's network serves the manifest and files of `served`.
  async function pair(served) {
    const rows = {};
    for (const modelId of served === preferred ? [id, preferred] : [preferred, id]) { await installManifest(128, modelId); rows[modelId] = model; }
    return [{ ...rows[preferred], name: 'Text model', largestBindingBytes: needed }, rows[id]];
  }
  const started = () => ports.acquire.mock.calls.map(call => call[0]);
  const shown = session => session.getState().models.map(row => [row.id, row.localLoadError ?? null]);
  const refusal = 'Text model exceeds this computer’s GPU limit. Choose another model or computer.';

  it.each([
    ['binds it exactly', gpu(needed), preferred],
    ['stops one byte short', gpu(needed - 1), id],
    ['has the 128 MiB default limit', gpu(128 * MiB), id],
    ['has a smaller whole-buffer limit', gpu(1024 * MiB, 128 * MiB), id],
    ['reports no limits', {}, id],
  ])('starts the right download when the GPU %s', async (_reason, adapter, expected) => {
    ports.checkGpu.mockResolvedValue(adapter);
    const session = open({ models: await pair(expected) });
    await settle(session);
    await vi.waitFor(() => expect(session.getState().acquisition.phase).toBe('complete'));
    expect(started()).toEqual([expected]);
  });

  it('waits for the GPU check, then starts one download', async () => {
    let answer;
    ports.checkGpu.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    const session = open({ models: await pair(id) });
    await settle(session);
    expect(session.getState().localGraphics.status).toBe('checking');
    expect(session.getState().acquisition.phase).toBe('idle');
    answer(gpu(128 * MiB));
    await vi.waitFor(() => expect(started()).toEqual([id]));
  });

  it('falls back when the GPU check fails, without calling the model unusable', async () => {
    ports.checkGpu.mockRejectedValueOnce(Error('lost'));
    const session = open({ models: await pair(id) });
    await settle(session);
    await vi.waitFor(() => expect(started()).toEqual([id]));
    expect(shown(session)).toEqual([[preferred, null], [id, null]]);
  });

  it('offers the next model on this computer and says why the first is not offered', async () => {
    ports.checkGpu.mockResolvedValue(gpu(128 * MiB));
    storage.setItem(auto, 'off');
    const session = open({ models: await pair(id) });
    await settle(session);
    expect(session.getState().defaultModel.id).toBe(preferred);
    await session.checkLocalGraphics();
    const current = session.getState();
    expect(shown(session)).toEqual([[preferred, refusal], [id, null]]);
    expect(current.defaultModel.id).toBe(id);
    expect(current.models.map(isDownloadableBaseModel)).toEqual([false, true]);
    // The network can still answer with it.
    expect(current.models[0].networkAvailability).toBe('unavailable');
    expect(started()).toEqual([]);
  });

  it.each([
    ['is already on this computer', { executionLocation: 'local' }, () => {}],
    ['opens where to answer', {}, view => view.controller.openSheet()],
  ])('offers what this GPU runs when the page %s, with automatic downloads off', async (_reason, viewState, act) => {
    ports.checkGpu.mockResolvedValue(gpu(128 * MiB));
    storage.setItem(auto, 'off');
    const session = open({ models: await pair(id) }), view = openConversation(session, { storage: null, viewState });
    try {
      await settle(session);
      act(view);
      await vi.waitFor(() => expect(session.getState().localGraphics?.status).toBe('available'));
      expect(shown(session)).toEqual([[preferred, refusal], [id, null]]);
      expect(session.getState().defaultModel.id).toBe(id);
      if (viewState.executionLocation) expect(view.composer().chip.selectionId).toBe(id);
      expect(started()).toEqual([]);
    } finally { view.dispose(); }
  });

  it('refuses a download the person started before any file is stored', async () => {
    ports.checkGpu.mockResolvedValue(gpu(128 * MiB));
    storage.setItem(auto, 'off');
    const session = open({ models: await pair(preferred) });
    await settle(session);
    const review = await session.getModelDownload(preferred);
    await expect(session.downloadLocalModel(preferred, true, review)).rejects.toThrow(refusal);
    expect(started()).toEqual([]);
  });
});
it('keeps manual downloads available when automatic preparation is off', async () => {
  const session = open();
  session.setAutomaticDownloads(false); await settle(session);
  const review = await session.getModelDownload(model.id);
  await session.downloadLocalModel(model.id, true, review);
  expect(session.getState().models[0].localCached).toBe(true);
  expect(session.getState().acquisition.automatic).toBe(false);
});
it('shares the reservation across named page instances that share device storage', async () => {
  storage.setItem(auto, 'on');
  await settle(open({ storage: createScopedReploidStorage(storage, 'one') }));
  await vi.waitFor(() => expect(ports.acquire).toHaveBeenCalledOnce());
  await settle(open({ storage: createScopedReploidStorage(storage, 'two') }));
  // A storage adapter without a durable backing store cannot reserve a download.
  const denied = open({ storage: createScopedReploidStorage(null, 'unavailable') });
  await settle(denied);
  expect(() => denied.setAutomaticDownloads(false)).toThrow('could not be saved');
  expect(denied.getState().automaticDownloads).toBe(false);
  expect(fetch).toHaveBeenCalledOnce();
  expect(ports.acquire).toHaveBeenCalledOnce();
});
it('applies a profile opt-out to all instances, honors legacy instance opt-outs, and stops active work across instances', async () => {
  const old = createScopedReploidStorage(storage, 'existing'), fresh = createScopedReploidStorage(storage, 'new');
  old.setItem(auto, 'on'); storage.setItem(auto, 'off');
  const first = open({ storage: old }), second = open({ storage: fresh });
  await settle(first); await settle(second);
  expect([first, second].every(tab => !tab.getState().automaticDownloads)).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
  old.setItem(auto, 'off');
  let activeSignal;
  ports.acquire.mockImplementation((_id, _url, _progress, { signal }) => new Promise((_resolve, reject) => {
    activeSignal = signal;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  second.setAutomaticDownloads(true);
  await vi.waitFor(() => expect(activeSignal).toBeDefined());
  expect(first.getState().automaticDownloads).toBe(false);
  fresh.setItem(auto, 'on');
  first.setAutomaticDownloads(false);
  window.dispatchEvent(new StorageEvent('storage', { key: auto }));
  expect(activeSignal.aborted).toBe(true);
  expect(second.getState().automaticDownloads).toBe(false);
});
it('lets only one tab reserve automatic transfer even if two tabs discovered an empty cache together', async () => {
  storage.setItem(auto, 'on');
  let inUse = false;
  const manifest = fetch.getMockImplementation();
  const gate = Promise.withResolvers();
  fetch.mockImplementation(async (...args) => { await gate.promise; return manifest(...args); });
  ports.lock.mockImplementation(async (_key, _options, callback) => {
    if (inUse) return callback(null);
    inUse = true;
    try { return await callback({}); } finally { inUse = false; }
  });
  const left = open(), right = open();
  left.setCachedModels([]); right.setCachedModels([]);
  await vi.advanceTimersByTimeAsync(8001);
  expect(ports.lock).toHaveBeenCalledTimes(2);
  gate.resolve();
  await vi.waitFor(() => expect(ports.acquire).toHaveBeenCalledOnce());
  expect([left, right].map(tab => tab.getState().acquisition.phase).sort()).toEqual(['complete', 'failed']);
});
