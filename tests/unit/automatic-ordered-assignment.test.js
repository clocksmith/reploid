import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createAutomaticPartitions } from '../../packages/reploid/src/mesh/partitions/automatic-partitions.js';
import { fixture as stagesFixture } from '../fixtures/ordered-partition-ports.js';
import { assertCacheRoom } from '../../server/native-cache-room.js';

// Injected discovery and numerical stages: proves the contributor's own stage choice, not GPU execution.
const discoveryOwners = vi.hoisted(() => []);
vi.mock('../../packages/reploid/src/mesh/partitions/partition-discovery.js', () => ({
  createPartitionDiscovery(options) {
    const owner = { options, capabilities: [], observe: null,
      getSnapshot: () => structuredClone(owner.capabilities), getModels: () => [],
      // Yields first, so concurrent joiners all enter waiting before any of them observes.
      refresh: vi.fn(async () => { await Promise.resolve(); if (owner.observe) owner.capabilities = owner.observe(); }),
      invalidateModel: vi.fn(), close: vi.fn(async () => {}) };
    discoveryOwners.push(owner); return owner;
  }
}));
const cleanups = [];
afterEach(async () => { await Promise.allSettled(cleanups.splice(0).map(fn => fn())); discoveryOwners.length = 0; vi.useRealTimers(); });

const f = stagesFixture(3);
const model = { id: f.route.modelId, identity: f.route.modelIdentity, name: 'Synthetic', partitionPlanId: f.route.planId, partitionPlan: { stageCount: 3 } };
const policy = { pollMs: 60000, maxPeers: 8, connectTimeoutMs: 1000, grantMs: 60000, maxStageOffersPerPeer: 4,
  limits: f.limits, receiver: { maxAttempts: 32, maxSteps: 10 }, inputChannel: { maxControlBytes: 131072 },
  inputLimits: { maxInputCharacters: 4096, maxOutputCharacters: 128, maxAttempts: 32, maxConcurrentAttempts: 2, descriptorTtlMs: 60000 } };
// A ready stage offer as discovery observes it from another participant.
function offer(participantId, index, at = Date.now()) {
  return { participantId, transportId: 'transport-' + participantId, available: true, observedAt: at, expiresAt: at + 600000,
    description: { schema: 'reploid.partition-capability/v2', participantId, phase: 'ready',
      capacity: { active: 0, availableSlots: 2, closed: false }, models: [{ ...model, index, planId: f.route.planId,
        residentId: 'resident-' + participantId, executionId: 'execution-' + participantId, activation: f.route.activation, availability: 'ready' }] } };
}
const observed = (description, at = Date.now()) => ({ participantId: description.participantId, transportId: 'transport-' + description.participantId,
  available: true, observedAt: at, expiresAt: at + 600000, description: structuredClone(description) });

async function contributor({ dwellMs = 60000, identity, findUnfitStages } = {}) {
  identity ||= await createSigningIdentity({ algorithm: 'ECDSA' });
  const residents = [];
  const loadProgram = vi.fn(async (_model, index, controls) => {
    const stage = controls.ordered.stage, reservations = { active: 0, availableSlots: 2, closed: false };
    const resident = { id: stage.participantId, index, transportId: stage.transportId, residentId: stage.residentId,
      executionId: stage.executionId, reservations, drain: vi.fn(async () => {}), close: vi.fn(async () => {}),
      reserve: vi.fn(), executeStage: vi.fn(), closeAttempt: vi.fn(async () => {}), subscribe: () => () => {},
      getState: () => ({ ready: true, descriptor: { schema: 'doppler.resident-partition/v2', ready: true, index,
        planId: f.route.planId, stageCount: 3 }, reservations: { ...reservations } }) };
    residents.push(resident);
    return { resident, runtime: f.runtime, model, plan: f.plan, planId: f.route.planId };
  });
  const networks = [];
  const createNetwork = vi.fn(options => { const owner = { options, close: vi.fn(async () => {}), retire: vi.fn(async () => {}),
    connect: vi.fn(async () => { throw Error('no route in this control'); }) }; networks.push(owner); return owner; });
  const mesh = createAutomaticPartitions({ identity, meshId: 'mesh', models: [model], policy, peers: () => [], createNetwork, loadProgram, findUnfitStages,
    ordered: { stage: null, maxRouteBytes: 32768, maxRoutes: 4, maxSelectionSteps: 256,
      orchestration: { autoStage: { transportId: 'auto-transport', dwellMs } } } });
  cleanups.push(() => mesh.close());
  return { identity, mesh, loadProgram, residents, networks, discovery: discoveryOwners.at(-1) };
}

describe('autonomous cold stage assignment (opt-in, injected discovery)', () => {
  it('prepares the least-supplied stage from observed ready offers and advertises its own claim', async () => {
    const c = await contributor();
    c.discovery.capabilities = [offer('coordinator', 0), offer('b', 1)];
    await c.mesh.contribute('model', true);
    expect(c.loadProgram).toHaveBeenCalledOnce();
    const [, index, controls] = c.loadProgram.mock.calls[0];
    expect(index).toBe(2);
    expect(controls.ordered.stage).toMatchObject({ index: 2, participantId: c.identity.peerId, transportId: 'auto-transport' });
    expect(controls.ordered.stage.residentId).toMatch(/^auto-[a-f0-9]{32}$/);
    const described = c.discovery.options.describe();
    expect(described.assignment).toEqual({ schema: 'reploid.stage-assignment/v1', modelId: 'model', modelIdentity: model.identity, planId: model.partitionPlanId, index: 2 });
    expect(described.models[0]).toMatchObject({ index: 2, availability: 'ready' });
    expect(c.mesh.getState()).toMatchObject({ phase: 'ready', assignment: { index: 2, reason: 'cold-least-supplied', supply: [1, 1, 0] } });
    await c.mesh.stop();
    expect(c.mesh.getState().assignment).toBeNull();
    expect(c.discovery.options.describe().assignment).toBeUndefined();
  });

  it('spreads simultaneous joiners that observe each other across stages', async () => {
    const one = await contributor(), two = await contributor();
    // Each observes the coordinator and the other's live unassigned claim.
    one.discovery.observe = () => [offer('coordinator', 0), observed(two.discovery.options.describe())];
    two.discovery.observe = () => [offer('coordinator', 0), observed(one.discovery.options.describe())];
    one.discovery.capabilities = one.discovery.observe(); two.discovery.capabilities = two.discovery.observe();
    // Both enter waiting before either observes.
    await Promise.all([one.mesh.contribute('model', true), two.mesh.contribute('model', true)]);
    const chosen = [one, two].map(c => c.loadProgram.mock.calls[0][1]);
    expect(new Set(chosen)).toEqual(new Set([1, 2]));
    const lower = one.identity.peerId < two.identity.peerId ? one : two;
    expect(lower.loadProgram.mock.calls[0][1]).toBe(1);
  });

  it('keeps excess capacity unprepared until a supplier departs, then fills the gap', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = await contributor();
    c.discovery.observe = () => [offer('coordinator', 0), offer('b', 1), offer('d', 2)];
    await c.mesh.contribute('model', true);
    expect(c.loadProgram).not.toHaveBeenCalled();
    expect(c.mesh.getState()).toMatchObject({ phase: 'waiting', assignment: { index: null, reason: 'no-useful-assignment' } });
    expect(c.discovery.options.describe()).toMatchObject({ models: [], assignment: { index: null } });
    c.discovery.observe = () => [offer('coordinator', 0), offer('b', 1)];
    await vi.advanceTimersByTimeAsync(60000);
    expect(c.loadProgram).toHaveBeenCalledOnce();
    expect(c.loadProgram.mock.calls[0][1]).toBe(2);
    expect(c.mesh.getState().phase).toBe('ready');
  });

  it('waits for a complete prospective route and does not start after the owner stops', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = await contributor();
    c.discovery.observe = () => [offer('coordinator', 0)];
    await c.mesh.contribute('model', true);
    expect(c.loadProgram).not.toHaveBeenCalled();
    expect(c.mesh.getState().assignment.reason).toBe('waiting-for-route');
    await c.mesh.stop();
    c.discovery.observe = () => [offer('coordinator', 0), offer('b', 1)];
    await vi.advanceTimersByTimeAsync(60000);
    expect(c.loadProgram).not.toHaveBeenCalled();
    expect(c.mesh.getState()).toMatchObject({ phase: 'idle', offering: false, assignment: null });
  });

  it('never moves an active conversation; moves an idle resident only after dwell and past hysteresis', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = await contributor({ dwellMs: 120000 });
    c.discovery.observe = () => [offer('coordinator', 0), offer('~late', 2)];
    await c.mesh.contribute('model', true);
    expect(c.loadProgram.mock.calls[0][1]).toBe(1);
    // A lower-id contributor joins stage 1; stage 2 departs. This one has the highest id on its stage.
    c.discovery.observe = () => [offer('coordinator', 0), offer('!early', 1)];
    await vi.advanceTimersByTimeAsync(60000);
    expect(c.loadProgram).toHaveBeenCalledOnce(); // dwell not yet elapsed
    c.residents[0].reservations.active = 1;
    await vi.advanceTimersByTimeAsync(120000);
    expect(c.loadProgram).toHaveBeenCalledOnce(); // an admitted attempt pins the stage
    expect(c.residents[0].close).not.toHaveBeenCalled();
    c.residents[0].reservations.active = 0;
    await vi.advanceTimersByTimeAsync(60000);
    expect(c.residents[0].drain).toHaveBeenCalledOnce();
    expect(c.residents[0].close).toHaveBeenCalledOnce();
    expect(c.loadProgram).toHaveBeenCalledTimes(2);
    expect(c.loadProgram.mock.calls[1][1]).toBe(2);
    expect(c.mesh.getState()).toMatchObject({ phase: 'ready', assignment: { reason: 'rebalance', index: 2 } });
    expect(c.loadProgram.mock.calls[1][2].ordered.stage.residentId).not.toBe(c.loadProgram.mock.calls[0][2].ordered.stage.residentId);
  });

  it('waits for resident drain settlement before retiring weights or preparing a new stage', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = await contributor({ dwellMs: 0 });
    c.discovery.observe = () => [offer('coordinator', 0), offer('~late', 2)];
    await c.mesh.contribute('model', true);
    const resident = c.residents[0], drain = Promise.withResolvers();
    resident.drain.mockReturnValue(drain.promise);
    c.discovery.observe = () => [offer('coordinator', 0), offer('!early', 1)];
    await vi.advanceTimersByTimeAsync(60000);
    expect(resident.drain).toHaveBeenCalledOnce();
    expect(c.mesh.getState().phase).toBe('stopping');
    expect(resident.close).not.toHaveBeenCalled();
    expect(c.loadProgram).toHaveBeenCalledOnce();
    drain.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(resident.close).toHaveBeenCalledOnce();
    expect(c.loadProgram).toHaveBeenCalledTimes(2);
    expect(c.loadProgram.mock.calls[1][1]).toBe(2);
  });

  it('keeps failed drain owned and refuses replacement until explicit cleanup settles', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = await contributor({ dwellMs: 0 });
    c.discovery.observe = () => [offer('coordinator', 0), offer('~late', 2)];
    await c.mesh.contribute('model', true);
    const resident = c.residents[0];
    resident.drain.mockRejectedValue(Error('drain settlement unknown'));
    c.discovery.observe = () => [offer('coordinator', 0), offer('!early', 1)];
    await vi.advanceTimersByTimeAsync(60000);
    expect(c.mesh.getState()).toMatchObject({ phase: 'failed', error: 'drain settlement unknown' });
    expect(resident.close).not.toHaveBeenCalled();
    expect(c.loadProgram).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(120000);
    expect(c.loadProgram).toHaveBeenCalledOnce();
    await c.mesh.stop();
    expect(resident.close).toHaveBeenCalledOnce();
    expect(c.mesh.getState()).toMatchObject({ phase: 'idle', offering: false });
  });

  it('settles an allocation failure before choosing a different useful stage', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = await contributor({ dwellMs: 0 }), close = vi.fn(async () => {});
    const prepare = c.loadProgram.getMockImplementation();
    c.loadProgram.mockImplementationOnce(async (_model, index, controls) => {
      expect(index).toBe(1);
      controls.registerCleanup({ close });
      throw Object.assign(Error('stage exceeds device budget'), { code: 'RESOURCE_EXHAUSTED' });
    }).mockImplementation(prepare);
    const joiner = offer('~joiner', 1);
    joiner.description.phase = 'waiting'; joiner.description.models = [];
    joiner.description.assignment = { schema: 'reploid.stage-assignment/v1', modelId: model.id,
      modelIdentity: model.identity, planId: model.partitionPlanId, index: null };
    c.discovery.observe = () => [offer('coordinator', 0), joiner];
    await c.mesh.contribute('model', true);
    expect(close).toHaveBeenCalledOnce();
    expect(c.mesh.getState()).toMatchObject({ phase: 'waiting', stagePreparationFailures: [{ index: 1, code: 'RESOURCE_EXHAUSTED' }] });
    expect(c.discovery.options.describe().assignment).toMatchObject({ index: null, eligibleIndexes: [0, 2] });
    await vi.advanceTimersByTimeAsync(60000);
    expect(c.loadProgram.mock.calls.map(call => call[1])).toEqual([1, 2]);
    expect(c.mesh.getState()).toMatchObject({ phase: 'ready', error: null, assignment: { index: 2 } });
    await c.mesh.stop();
    expect(c.mesh.getState().stagePreparationFailures).toEqual([]);
  });

  it('takes the part that fits when the piece cache is too small for another, and names the limit when none fits', async () => {
    // The check reads the disk, which the fake clock does not wait for: its real refusals are collected first.
    const GIB = 2 ** 30, refusals = maxGiB => Promise.all([2, 9, 4].map(size => assertCacheRoom({ root: '/nonexistent-model', cacheDirectory: '/nonexistent-cache',
      freeBytes: async () => 100 * GIB, pieces: [{ path: 'a.bin', offset: 0, size: size * GIB }],
      cache: { usage: async () => ({ usedBytes: 0, maxBytes: maxGiB * GIB }), holds: async () => false } }).then(() => null, error => error)));
    const [four, one] = [await refusals(4), await refusals(1)];
    vi.useFakeTimers({ now: 1_000_000 });
    const start = async refused => {
      const c = await contributor({ dwellMs: 0 }), prepare = c.loadProgram.getMockImplementation();
      c.loadProgram.mockImplementation(async (selected, index, controls) => { if (refused[index]) throw refused[index]; return prepare(selected, index, controls); });
      const joiner = offer('~joiner', 1);
      joiner.description.phase = 'waiting'; joiner.description.models = [];
      joiner.description.assignment = { schema: 'reploid.stage-assignment/v1', modelId: model.id, modelIdentity: model.identity, planId: model.partitionPlanId, index: null };
      c.discovery.observe = () => [offer('coordinator', 0), joiner];
      await c.mesh.contribute('model', true);
      await vi.advanceTimersByTimeAsync(180000);
      return c;
    };
    const fits = await start(four);
    expect(fits.loadProgram.mock.calls.map(call => call[1])).toEqual([1, 2]);
    expect(fits.mesh.getState()).toMatchObject({ phase: 'ready', error: null, assignment: { index: 2 }, stagePreparationFailures: [{ index: 1, code: 'RESOURCE_EXHAUSTED' }] });
    const none = await start(one);
    expect(none.mesh.getState()).toMatchObject({ phase: 'waiting', error: expect.stringContaining('--cache-limit-gib') });
  });

  it('keeps preparation serialized while failed allocation cleanup is still pending', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = await contributor({ dwellMs: 0 }), entered = Promise.withResolvers(), settled = Promise.withResolvers();
    c.loadProgram.mockImplementation(async (_model, _index, controls) => {
      controls.registerCleanup({ close() { entered.resolve(); return settled.promise; } });
      throw Object.assign(Error('device full'), { code: 'RESOURCE_EXHAUSTED' });
    });
    c.discovery.observe = () => [offer('coordinator', 0), offer('b', 1)];
    const contribution = c.mesh.contribute('model', true);
    try {
      await entered.promise;
      await vi.advanceTimersByTimeAsync(120000);
      expect(c.loadProgram).toHaveBeenCalledOnce();
      expect(c.mesh.getState().unsettledOwners).toBe(1);
    } finally { settled.resolve(); await contribution; }
    expect(c.mesh.getState()).toMatchObject({ phase: 'waiting', unsettledOwners: 0 });
  });

  it('never retries resource preparation while cleanup remains unknown', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = await contributor({ dwellMs: 0 });
    const close = vi.fn().mockRejectedValueOnce(Error('buffer settlement unknown')).mockResolvedValue();
    c.loadProgram.mockImplementation(async (_model, _index, controls) => {
      controls.registerCleanup({ close });
      throw Object.assign(Error('device full'), { code: 'RESOURCE_EXHAUSTED' });
    });
    c.discovery.observe = () => [offer('coordinator', 0), offer('b', 1)];
    await c.mesh.contribute('model', true);
    expect(c.mesh.getState()).toMatchObject({ phase: 'failed', error: 'Ordered capacity recovery cleanup failed', unsettledOwners: 1 });
    await vi.advanceTimersByTimeAsync(120000);
    expect(c.loadProgram).toHaveBeenCalledOnce();
    await c.mesh.stop();
    expect(close).toHaveBeenCalledTimes(2);
    expect(c.mesh.getState()).toMatchObject({ phase: 'idle', unsettledOwners: 0 });
  });

  it('does not reinterpret integrity or authorization failure as another-stage capacity', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = await contributor({ dwellMs: 0 });
    c.loadProgram.mockRejectedValue(Object.assign(Error('model integrity mismatch'), { code: 'INTEGRITY_MISMATCH' }));
    c.discovery.observe = () => [offer('coordinator', 0), offer('b', 1)];
    await c.mesh.contribute('model', true);
    await vi.advanceTimersByTimeAsync(120000);
    expect(c.loadProgram).toHaveBeenCalledOnce();
    expect(c.mesh.getState()).toMatchObject({ phase: 'failed', error: 'model integrity mismatch', stagePreparationFailures: [] });
  });

  it('keeps its stage when only the lower id shares it or the gap is within hysteresis', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = await contributor({ dwellMs: 0 });
    c.discovery.observe = () => [offer('coordinator', 0), offer('~late', 2)];
    await c.mesh.contribute('model', true);
    c.discovery.observe = () => [offer('coordinator', 0), offer('~high', 1)];
    await vi.advanceTimersByTimeAsync(180000);
    c.discovery.observe = () => [offer('coordinator', 0), offer('!early', 1), offer('~late', 2)];
    await vi.advanceTimersByTimeAsync(180000);
    expect(c.loadProgram).toHaveBeenCalledOnce();
    expect(c.mesh.getState().assignment).toMatchObject({ reason: 'retain', index: 1 });
  });

  it('rejects an auto policy without an authenticated transport or alongside an assigned stage', async () => {
    const identity = await createSigningIdentity({ algorithm: 'ECDSA' });
    const base = { identity, meshId: 'mesh', models: [model], policy, peers: () => [], createNetwork: () => ({ close() {} }), loadProgram() {} };
    expect(() => createAutomaticPartitions({ ...base, ordered: { stage: null, maxRouteBytes: 1, maxRoutes: 1, maxSelectionSteps: 1,
      orchestration: { autoStage: { dwellMs: 0 } } } })).toThrow('authenticated transport');
    expect(() => createAutomaticPartitions({ ...base, ordered: { stage: null, maxRouteBytes: 1, maxRoutes: 1, maxSelectionSteps: 1,
      orchestration: { replicate: {} } } })).toThrow('Unknown ordered orchestration policy');
  });
});

describe('parts that do not fit every computer (injected sizes)', () => {
  // Parts of 5.3, 6.3 and 4.5 GiB; A holds only the last, L the first and last, I all three. One split is complete.
  const FITS = { A: [2], L: [0, 2], I: [0, 1, 2] }, COMPLETE = { A: 2, L: 0, I: 1 };
  const unfit = fits => [0, 1, 2].filter(index => !fits.includes(index)).map(index => ({ index, reason: 'part ' + index + ' is too large', missingBytes: 10 - index }));
  const sizes = fits => vi.fn(async () => unfit(fits));
  const refuse = (c, fits) => { const prepare = c.loadProgram.getMockImplementation();
    c.loadProgram.mockImplementation(async (selected, index, controls) => {
      if (!fits.includes(index)) throw Object.assign(Error('part does not fit'), { code: 'RESOURCE_EXHAUSTED' });
      return prepare(selected, index, controls); }); };
  // Three computers whose ids sort in the given order; each sees what the others announce at that moment.
  async function computers(order, { ports = () => true } = {}) {
    const ids = (await Promise.all([1, 2, 3].map(() => createSigningIdentity({ algorithm: 'ECDSA' })))).sort((a, b) => a.peerId < b.peerId ? -1 : 1);
    const all = {}, joined = new Set();
    for (const [at, name] of order.entries()) {
      all[name] = await contributor({ dwellMs: 0, identity: ids[at], ...(ports(name) ? { findUnfitStages: sizes(FITS[name]) } : {}) });
      refuse(all[name], FITS[name]);
      all[name].discovery.observe = () => Object.keys(all).filter(other => other !== name && joined.has(other)).map(other => observed(all[other].discovery.options.describe()));
    }
    return { all, join(name) { joined.add(name); return all[name].mesh.contribute('model', true); },
      placed: () => Object.fromEntries(Object.entries(all).map(([name, c]) => [name, c.mesh.getState().phase === 'ready' ? c.mesh.getState().assignment.index : null])),
      tried: () => Object.fromEntries(Object.entries(all).map(([name, c]) => [name, c.loadProgram.mock.calls.map(call => call[1])])) };
  }
  const orders = ['LIA', 'ILA', 'IAL', 'AIL', 'LAI', 'ALI'].map(text => [text]);

  it.each(orders)('finds the one complete split when all join at once, ids in order %s', async text => {
    vi.useFakeTimers({ now: 1_000_000 });
    const mesh = await computers([...text]);
    await Promise.all(['L', 'I', 'A'].map(mesh.join));
    await vi.advanceTimersByTimeAsync(180000);
    expect(mesh.placed()).toEqual(COMPLETE);
    // Nobody downloaded or prepared a part it could not hold, or one it later gave up.
    expect(mesh.tried()).toEqual({ A: [2], L: [0], I: [1] });
  });

  it.each(orders)('finds it when they arrive minutes apart, ids in order %s', async text => {
    for (const [arrivals] of orders) {
      vi.useFakeTimers({ now: 1_000_000 });
      const mesh = await computers([...text]);
      for (const name of arrivals) { await mesh.join(name); await vi.advanceTimersByTimeAsync(120000); }
      await vi.advanceTimersByTimeAsync(180000);
      expect(mesh.placed(), 'arrivals ' + arrivals).toEqual(COMPLETE);
      expect(mesh.tried(), 'arrivals ' + arrivals).toEqual({ A: [2], L: [0], I: [1] });
      vi.useRealTimers();
    }
  });

  it('announces itself only once its sizes are known, and with the parts that fit', async () => {
    let answer; const c = await contributor({ findUnfitStages: () => new Promise(resolve => { answer = resolve; }) });
    const joining = c.mesh.contribute('model', true);
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    expect(c.discovery.options.describe()).toMatchObject({ phase: 'waiting', index: null });
    expect(c.discovery.options.describe().assignment).toBeUndefined();
    answer(unfit([0, 2])); await joining;
    expect(c.discovery.options.describe().assignment).toMatchObject({ index: null, eligibleIndexes: [0, 2] });
    expect(c.loadProgram).not.toHaveBeenCalled();
  });

  it('asks again while the sizes cannot be read, and says why it waits', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const findUnfitStages = vi.fn(async () => unfit([2])).mockRejectedValueOnce(new Error('No authorized peer offers required model metadata'));
    const c = await contributor({ findUnfitStages });
    c.discovery.observe = () => [offer('a', 0), offer('b', 1)];
    await c.mesh.contribute('model', true);
    expect(c.mesh.getState()).toMatchObject({ phase: 'waiting', error: 'No authorized peer offers required model metadata' });
    expect(c.discovery.options.describe().assignment).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60000);
    expect(findUnfitStages).toHaveBeenCalledTimes(2);
    expect(c.mesh.getState()).toMatchObject({ phase: 'ready', error: null, assignment: { index: 2 } });
  });

  it('refuses with the closest part and its reason when none fits, and starts afresh after a stop', async () => {
    const findUnfitStages = vi.fn(async () => unfit([0, 1, 2])).mockResolvedValueOnce(unfit([]));
    const c = await contributor({ findUnfitStages });
    c.discovery.capabilities = [offer('a', 0), offer('b', 1)];
    await c.mesh.contribute('model', true);
    expect(c.mesh.getState()).toMatchObject({ phase: 'failed',
      error: 'None of the 3 parts of this model fits on this computer. Part 3 comes closest: part 2 is too large' });
    expect(c.loadProgram).not.toHaveBeenCalled();
    await c.mesh.stop();
    await c.mesh.contribute('model', true);
    expect(c.mesh.getState()).toMatchObject({ phase: 'ready', error: null, assignment: { index: 2 } });
  });

  it('stops while it still reads sizes, without announcing or preparing anything', async () => {
    const c = await contributor({ findUnfitStages: (_model, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) });
    const joining = c.mesh.contribute('model', true);
    await new Promise(resolve => setTimeout(resolve, 5));
    await c.mesh.stop(); await joining;
    expect(c.mesh.getState()).toMatchObject({ phase: 'idle', error: null });
    expect(c.loadProgram).not.toHaveBeenCalled();
  });

  it('completes beside a peer that names no parts, and falls back when that peer turns out not to hold one', async () => {
    // I sends no list, as an earlier version does; it can hold every part.
    vi.useFakeTimers({ now: 1_000_000 });
    const mesh = await computers(['L', 'I', 'A'], { ports: name => name !== 'I' });
    await Promise.all(['L', 'I', 'A'].map(mesh.join));
    await vi.advanceTimersByTimeAsync(180000);
    expect(mesh.all.I.discovery.options.describe().assignment.eligibleIndexes).toBeUndefined();
    expect(mesh.placed()).toEqual(COMPLETE);
  });
});

describe('the reason of a failed observation', () => {
  const LOST = 'Signaling connection lost';
  const poll = () => vi.advanceTimersByTimeAsync(policy.pollMs);
  const failOnce = c => c.discovery.refresh.mockRejectedValueOnce(new Error(LOST));
  const joiner = async options => {
    vi.useFakeTimers({ now: 1_000_000 });
    const c = await contributor(options); c.discovery.observe = () => [offer('a', 0), offer('b', 1)]; return c;
  };

  it('is shown until the next observation succeeds', async () => {
    const c = await joiner(); await c.mesh.contribute('model', true);
    failOnce(c); await poll();
    expect(c.mesh.getState()).toMatchObject({ phase: 'ready', error: LOST });
    await poll();
    expect(c.mesh.getState()).toMatchObject({ phase: 'ready', error: null });
    expect(c.loadProgram).toHaveBeenCalledOnce();
  });

  it('neither covers nor ends the reason why no part fits', async () => {
    const c = await joiner({ findUnfitStages: async () => [0, 1, 2].map(index => ({ index, reason: 'too large', missingBytes: 1 })) });
    await c.mesh.contribute('model', true);
    const { error } = c.mesh.getState(); expect(error).toContain('None of the 3 parts');
    failOnce(c); await poll(); expect(c.mesh.getState()).toMatchObject({ phase: 'failed', error });
    await poll(); expect(c.mesh.getState()).toMatchObject({ phase: 'failed', error });
  });

  it('neither covers nor ends the reason why a part failed to load', async () => {
    const c = await joiner(), error = 'Model piece could not be read';
    c.loadProgram.mockRejectedValueOnce(new Error(error)); await c.mesh.contribute('model', true);
    expect(c.mesh.getState()).toMatchObject({ phase: 'failed', error });
    failOnce(c); await poll(); expect(c.mesh.getState()).toMatchObject({ phase: 'failed', error });
    await poll(); expect(c.mesh.getState()).toMatchObject({ phase: 'failed', error });
  });

  it('ends when a part starts to load, not only once it is loaded', async () => {
    const c = await joiner(), load = c.loadProgram.getMockImplementation();
    let finish; const held = new Promise(resolve => { finish = resolve; });
    c.loadProgram.mockImplementationOnce(async (...args) => { await held; return load(...args); });
    failOnce(c); await expect(c.mesh.contribute('model', true)).rejects.toThrow(LOST);
    failOnce(c); await poll(); expect(c.mesh.getState()).toMatchObject({ phase: 'waiting', error: LOST });
    await poll(); expect(c.mesh.getState()).toMatchObject({ phase: 'loading', error: null });
    finish(); await vi.advanceTimersByTimeAsync(0);
    expect(c.mesh.getState()).toMatchObject({ phase: 'ready', error: null });
  });

  it('does not outlive a stop, nor a new start', async () => {
    const c = await joiner(); await c.mesh.contribute('model', true);
    failOnce(c); await poll(); expect(c.mesh.getState().error).toBe(LOST);
    await c.mesh.stop(); expect(c.mesh.getState()).toMatchObject({ phase: 'idle', error: null });
    failOnce(c); await poll(); expect(c.mesh.getState()).toMatchObject({ phase: 'idle', error: LOST });
    const joining = c.mesh.contribute('model', true);
    expect(c.mesh.getState()).toMatchObject({ phase: 'waiting', error: null });
    await joining; expect(c.mesh.getState()).toMatchObject({ phase: 'ready', error: null });
  });
});
