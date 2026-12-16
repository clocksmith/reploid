import { describe, it, expect, vi } from 'vitest';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createAutomaticPartitions } from '../../packages/reploid/src/mesh/partitions/automatic-partitions.js';
import { createPartitionDiscovery } from '../../packages/reploid/src/mesh/partitions/partition-discovery.js';

it('refreshes an established contributor while another public neighbor is still connecting', async () => {
  const model = { id: 'model', identity: 'sha256:fixture', availability: 'ready' };
  const stalled = Promise.withResolvers();
  let options, now = 0;
  const discovery = createPartitionDiscovery({ identity: { peerId: 'requester' }, catalog: [model],
    policy: { maxPeers: 2, connectTimeoutMs: 30000, inputLimits: { descriptorTtlMs: 1000 } },
    peers: () => [{ id: 'silent', localTransportId: 'requester' }], describe: () => ({}), now: () => now,
    createNetwork(input) {
      options = input;
      return { connect: () => stalled.promise, close: () => stalled.resolve() };
    } });
  options.onPeer('healthy', { participantId: 'healthy', description: null, observedAt: 0, revision: 0,
    endpoint: { async request() { return { participantId: 'healthy', models: [model], index: 0, phase: 'ready' }; } } });
  try {
    await discovery.refresh();
    expect(discovery.getModels()).toEqual([model]);
    now = 1200;
    expect(discovery.getModels()).toEqual([]);
    await discovery.refresh();
    expect(discovery.getModels()).toEqual([model]);
  } finally { await discovery.close(); }
});

describe('authoritative entry unavailability', () => {
  it('withdraws only the rejected model and does not resurrect it from an older in-flight observation', async () => {
    const selected = { id: 'selected', identity: 'sha256:selected', availability: 'ready' };
    const unrelated = { id: 'unrelated', identity: 'sha256:unrelated', availability: 'ready' };
    const description = { participantId: 'input-owner', models: [selected, unrelated], index: 0,
      phase: 'ready', capacity: { availableSlots: 2, active: 0, closed: false } };
    const request = vi.fn(async () => structuredClone(description));
    let networkOptions;
    const changed = vi.fn();
    const discovery = createPartitionDiscovery({ identity: { peerId: 'requester' },
      catalog: [selected, unrelated], policy: { maxPeers: 2, connectTimeoutMs: 100,
        inputLimits: { descriptorTtlMs: 10000 } }, peers: () => [], describe: () => ({}),
      onChange: changed, createNetwork(options) {
        networkOptions = options; return { async close() {} };
      } });
    networkOptions.onPeer('transport-a', { participantId: 'input-owner', description: null,
      observedAt: 0, revision: 0, endpoint: { request } });
    try {
      await discovery.refresh();
      expect(discovery.getModels()).toEqual([selected, unrelated]);
      let finishOldObservation;
      request.mockImplementationOnce(() => new Promise(resolve => { finishOldObservation = resolve; }));
      const pending = discovery.refresh();
      discovery.invalidateModel('transport-a', selected);
      expect(discovery.getModels()).toEqual([unrelated]);
      expect(changed.mock.lastCall[0][0].description.models).toEqual([unrelated]);
      expect(discovery.getSnapshot()[0].description.capacity).toEqual(description.capacity);
      finishOldObservation(structuredClone(description)); await pending;
      expect(discovery.getModels()).toEqual([unrelated]);
      // A subsequent successful observation can offer the model again.
      await discovery.refresh();
      expect(discovery.getModels()).toEqual([selected, unrelated]);
    } finally { await discovery.close(); }
  });
});
it('retries only unsettled discovery transport after a failed close', async () => {
  const close = vi.fn().mockRejectedValueOnce(Error('transport still owned')).mockResolvedValue(undefined);
  const discovery = createPartitionDiscovery({ identity: { peerId: 'owner' }, catalog: [],
    policy: { maxPeers: 2, connectTimeoutMs: 100, inputLimits: { descriptorTtlMs: 1000 } },
    peers: () => [], describe: () => ({}), createNetwork: () => ({ close }) });
  const pending = discovery.close(); expect(discovery.close()).toBe(pending);
  await expect(pending).rejects.toThrow('settlement failed');
  await discovery.close(); await discovery.close(); expect(close).toHaveBeenCalledTimes(2);
});

it('admits explicitly versioned ordered inventories with host bounds, preserving the legacy index guard', async () => {
  let networkOptions;
  const ordered = { schema: 'reploid.partition-capability/v2', participantId: 'contributor', phase: 'ready',
    capacity: { availableSlots: 5, active: 0, closed: false }, models: [0, 6].map(index => ({ id: 'model',
      identity: 'sha256:' + 'a'.repeat(64), availability: 'ready', planId: 'plan', index,
      residentId: 'resident-' + index, executionId: 'execution', activation: {} })) };
  const request = vi.fn(async () => structuredClone(ordered));
  const policy = { maxPeers: 2, maxStageOffersPerPeer: 2, connectTimeoutMs: 100, inputLimits: { descriptorTtlMs: 1000 } };
  const discovery = createPartitionDiscovery({ identity: { peerId: 'requester' }, catalog: [], policy,
    peers: () => [], describe: () => ({}), createNetwork: options => { networkOptions = options; return { async close() {} }; } });
  networkOptions.onPeer('transport', { participantId: 'contributor', description: null, observedAt: 0, revision: 0, endpoint: { request } });
  try {
    await discovery.refresh();
    expect(discovery.getSnapshot()[0].description.models).toHaveLength(2);
    expect(discovery.getModels()).toEqual([]); // Prepared stages alone cannot answer a chat request.
    delete policy.maxStageOffersPerPeer;
    await discovery.refresh(); expect(discovery.getModels()).toEqual([]);
    policy.maxStageOffersPerPeer = 1;
    await discovery.refresh(); expect(discovery.getModels()).toEqual([]);
    policy.maxStageOffersPerPeer = 2;
    request.mockResolvedValue({ ...ordered, participantId: 'impostor' });
    await discovery.refresh(); expect(discovery.getModels()).toEqual([]);
    request.mockResolvedValue({ participantId: 'contributor', phase: 'ready', index: 6, models: [] });
    await discovery.refresh(); expect(discovery.getModels()).toEqual([]);
  } finally { await discovery.close(); }
});

it('observes a newly opened peer immediately on onPeer and deduplicates an overlapping refresh', async () => {
  const model = { id: 'model', identity: 'sha256:eager', availability: 'ready' };
  const pending = Promise.withResolvers();
  const request = vi.fn(() => pending.promise);
  const changed = vi.fn();
  let networkOptions;
  const discovery = createPartitionDiscovery({ identity: { peerId: 'requester' }, catalog: [model],
    policy: { maxPeers: 4, connectTimeoutMs: 100, inputLimits: { descriptorTtlMs: 1000 } },
    peers: () => [], describe: () => ({}), onChange: changed,
    createNetwork: options => { networkOptions = options; return { async close() {} }; } });
  networkOptions.onPeer('transport-eager', { participantId: 'stage-0', description: null, observedAt: 0, revision: 0, endpoint: { request } });
  try {
    expect(request).toHaveBeenCalledTimes(1);
    const overlapping = discovery.refresh();
    expect(request).toHaveBeenCalledTimes(1);
    pending.resolve({ participantId: 'stage-0', models: [model], index: 0, phase: 'ready' });
    await overlapping;
    expect(discovery.getModels()).toEqual([model]);
    expect(changed).toHaveBeenCalled();
  } finally { await discovery.close(); }
});

it.each(['sync', 'async'])('rejects null model entries in legacy descriptions and contains %s observer errors on eager onPeer and refresh', async kind => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  process.on('unhandledRejection', onUnhandled);
  let networkOptions;
  const discovery = createPartitionDiscovery({ identity: { peerId: 'requester' }, catalog: [{ id: 'm' }],
    policy: { maxPeers: 4, connectTimeoutMs: 100, inputLimits: { descriptorTtlMs: 1000 } },
    peers: () => [], describe: () => ({}),
    onChange: kind === 'sync' ? () => { throw new Error('observer boom'); } : async () => { throw new Error('observer boom'); },
    createNetwork: options => { networkOptions = options; return { async close() {} }; } });
  const bad = { participantId: 'stage-bad', models: [null], index: 0, phase: 'ready' };
  networkOptions.onPeer('transport-bad', { participantId: 'stage-bad', description: null, observedAt: 0, revision: 0,
    endpoint: { async request() { return bad; } } });
  try {
    await discovery.refresh();
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(discovery.getModels()).toEqual([]);
    expect(discovery.getSnapshot()[0]).toMatchObject({ available: false, reason: 'description-unavailable' });
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    errorSpy.mockRestore();
    await discovery.close();
  }
});

it.each(['legacy', 'ordered'])('contains async observer rejections through createAutomaticPartitions (%s mode) on eager onPeer and poll refresh', async mode => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  process.on('unhandledRejection', onUnhandled);
  const identity = await createSigningIdentity({ algorithm: 'ECDSA' });
  const model = { id: 'model', identity: 'sha256:' + 'a'.repeat(64) };
  let controlNet;
  const owner = createAutomaticPartitions({
    identity, meshId: 'mesh', models: [model],
    ordered: mode === 'ordered' ? { stage: null, maxRouteBytes: 4096, maxSelectionSteps: 8, maxRoutes: 8 } : null,
    policy: { pollMs: 20, maxPeers: 4, maxStageOffersPerPeer: 2, connectTimeoutMs: 100, grantMs: 10000,
      limits: { maxAttempts: 4 }, inputLimits: { descriptorTtlMs: 10000 }, receiver: {} },
    peers: () => [],
    createNetwork: options => {
      if (options.label === 'reploid-partitions-control') controlNet = options;
      return { async close() {}, async connect() { throw new Error('unused'); } };
    },
    loadProgram: async () => { throw new Error('unused'); },
    onChange: async () => { throw new Error('async onChange boom'); },
  });
  const healthy = vi.fn();
  owner.subscribe(async () => { throw new Error('async subscriber boom'); });
  owner.subscribe(healthy);
  controlNet.onPeer('transport-a', {
    participantId: 'peer:' + '1'.repeat(24), description: null, observedAt: 0, revision: 0,
    endpoint: { async request() { return { participantId: 'peer:' + '1'.repeat(24), models: [], index: 0, phase: 'ready' }; } },
  });
  try {
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(healthy).toHaveBeenCalled();
    expect(unhandled).toEqual([]);
  } finally {
    await owner.close();
    process.off('unhandledRejection', onUnhandled);
    errorSpy.mockRestore();
  }
});
